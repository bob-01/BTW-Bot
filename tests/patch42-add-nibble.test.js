'use strict';

// patch42: 0x35 Block Change must REPLACE the target Add nibble, not OR the old
// one. Live: chewed oak #1010 (add 3) + server type=17 (add 0) returned #785.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const zlib = require('zlib');
const Vec3 = require('../node_modules/vec3').Vec3;
const injectBlocks = require('../node_modules/mineflayer/lib/plugins/blocks');

function makeBot() {
  const bot = new EventEmitter();
  bot.client = new EventEmitter();
  injectBlocks(bot);
  return bot;
}

async function loadChunk(bot) {
  const types = Buffer.alloc(4096);
  const metadata = Buffer.alloc(2048);
  const light = Buffer.alloc(2048);
  const skyLight = Buffer.alloc(2048);
  const add = Buffer.alloc(2048); // all Add nibbles zero
  const biome = Buffer.alloc(256);
  const data = Buffer.concat([types, metadata, light, skyLight, add, biome]);
  const loaded = new Promise((resolve) => bot.once('chunkColumnLoad', resolve));
  bot.client.emit(0x33, {
    x: 0, z: 0, bitMap: 1, addBitMap: 1, groundUp: true,
    compressedChunkData: zlib.deflateSync(data),
  });
  await loaded;
}

const at = (bot, p) => bot.blockAt(new Vec3(p.x, p.y, p.z));

test('Add nibble is replaced, not OR-ed: old add=3 then type=17/add=0 -> type 17, add 0 (never 785)', async () => {
  const bot = makeBot();
  await loadChunk(bot);
  const p = { x: 0, y: 0, z: 0 }; // even blockIndex -> low nibble
  // Seed the live old state: add=3 -> #785 = 0x311 = 17 | (3 << 8).
  bot._updateBlock(new Vec3(p.x, p.y, p.z), 17 | (3 << 8), 0);
  assert.equal(at(bot, p).type, 785);
  assert.equal(at(bot, p).add, 3);
  // Server 0x35 Block Change: type=17 (Add nibble 0).
  bot._updateBlock(new Vec3(p.x, p.y, p.z), 17, 0);
  const block = at(bot, p);
  assert.equal(block.type, 17, `expected 17, got ${block.type}`);
  assert.notEqual(block.type, 785);
  assert.equal(block.add, 0);
});

test('Add nibble replace preserves the neighboring nibble for both parities', async () => {
  const bot = makeBot();
  await loadChunk(bot);
  const low = { x: 0, y: 0, z: 0 };  // even -> low nibble
  const high = { x: 1, y: 0, z: 0 }; // odd -> high nibble of the same byte
  bot._updateBlock(new Vec3(high.x, high.y, high.z), 17 | (5 << 8), 0);
  assert.equal(at(bot, high).add, 5);
  bot._updateBlock(new Vec3(low.x, low.y, low.z), 17 | (3 << 8), 0);
  assert.equal(at(bot, low).add, 3);

  // Replace the LOW nibble: the HIGH neighbor keeps 5.
  bot._updateBlock(new Vec3(low.x, low.y, low.z), 17, 0);
  assert.equal(at(bot, low).add, 0);
  assert.equal(at(bot, high).add, 5);

  // Replace the HIGH nibble: the LOW neighbor keeps 3.
  bot._updateBlock(new Vec3(low.x, low.y, low.z), 17 | (3 << 8), 0);
  bot._updateBlock(new Vec3(high.x, high.y, high.z), 17, 0);
  assert.equal(at(bot, high).add, 0);
  assert.equal(at(bot, low).add, 3);
});
