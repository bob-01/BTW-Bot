'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const Vec3 = require('../node_modules/vec3').Vec3;
const injectBlocks = require('../node_modules/mineflayer/lib/plugins/blocks');
const Block = require('../node_modules/mineflayer/lib/block');

const itemNames = require('../btw-item-names.json');
const blockNames = require('../btw-block-names.json');
const foodIds = require('../btw-food-ids.json');

function makeBot() {
  const bot = new EventEmitter();
  bot.client = new EventEmitter();
  injectBlocks(bot);
  return bot;
}

async function loadChunk(bot) {
  const types = Buffer.alloc(4096);
  types[0] = 12; // младший байт дверного ID 1036
  const metadata = Buffer.alloc(2048);
  metadata[0] = 0xa4; // младший полубайт = 4, старший полубайт = 10
  const light = Buffer.alloc(2048);
  const skyLight = Buffer.alloc(2048);
  const add = Buffer.alloc(2048);
  add[0] = 0x04; // старший байт ID 1036 в младшем полубайте
  const biome = Buffer.alloc(256);
  const data = Buffer.concat([types, metadata, light, skyLight, add, biome]);

  const loaded = new Promise((resolve) => bot.once('chunkColumnLoad', resolve));
  bot.client.emit(0x33, {
    x: 0,
    z: 0,
    bitMap: 1,
    addBitMap: 1,
    groundUp: true,
    compressedChunkData: zlib.deflateSync(data),
  });
  await loaded;
}

test('полубайты чанка: модовая дверь читается как #1036, а не #12', async () => {
  const bot = makeBot();
  await loadChunk(bot);

  const door = bot.blockAt(new Vec3(0, 0, 0));
  assert.equal(door.type, 1036);
  assert.equal(door.metadata, 4);

  const neighbour = bot.blockAt(new Vec3(1, 0, 0));
  assert.equal(neighbour.type, 0);
  assert.equal(neighbour.metadata, 10);
});

test('ступени и молдинг #231 проходимы шагом (height = 0.5)', () => {
  const moulding = new Block(231, 1);
  assert.equal(moulding.boundingBox, 'block');
  assert.equal(moulding.height, 0.5);

  const physicsSource = fs.readFileSync(
    path.join(__dirname, '..', 'node_modules', 'mineflayer', 'lib', 'plugins', 'physics.js'), 'utf8');
  assert.match(physicsSource, /stepHeight: 0\.5/);
});

test('патч №30: vitals — штраф скорости при низких HP/сытости', () => {
  const physicsSource = fs.readFileSync(
    path.join(__dirname, '..', 'node_modules', 'mineflayer', 'lib', 'plugins', 'physics.js'), 'utf8');
  const navSource = fs.readFileSync(
    path.join(__dirname, '..', 'node_modules', 'mineflayer-navigate', 'index.js'), 'utf8');
  assert.match(physicsSource, /bot\.health <= 6\)\s*surfaceMult \*= 0\.5/);
  assert.match(physicsSource, /bot\.food <= 20\)\s*surfaceMult \*= 0\.7/);
  assert.match(navSource, /nodeTimeout/);
});

test('рантайм-карты ID BTW загружаются и содержат известные значения', () => {
  assert.equal(Object.keys(itemNames).length, 839);
  assert.equal(Object.keys(blockNames).length, 463);
  assert.equal(Object.keys(foodIds).length, 106);
  assert.equal(itemNames['22512'], 'Рыбная похлёбка');
  assert.equal(blockNames['231'], 'Старый молдинг');
  assert.ok(foodIds.includes(361)); // тыквенные семечки
});
