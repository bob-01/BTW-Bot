'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const protocol = require('../node_modules/minecraft-protocol/lib/protocol');
const Client = require('../node_modules/minecraft-protocol/lib/client');
const Vec3 = require('../node_modules/vec3').Vec3;
const injectBlocks = require('../node_modules/mineflayer/lib/plugins/blocks');

const ROOT = path.join(__dirname, '..');
const PATCHED_CLIENT = path.join(ROOT, 'node_modules', 'minecraft-protocol', 'lib', 'client.js');
const GUARD_MARKER = 'BTW PATCH: respawn guard (0x09)';

// Точная копия мусорного пакета из bigpackets.log:17 (60339 байт).
// createPacketBuffer не даёт levelType длиннее 240 символов, поэтому строим
// wire-формат вручную: id, int dimension, byte difficulty, byte gameMode,
// short worldHeight, short strlen, strlen*2 UTF-16-символов.
function junkRespawn() {
  const levelLength = 30164;
  const buf = Buffer.alloc(1 + 4 + 1 + 1 + 2 + 2 + levelLength * 2);
  let o = 0;
  buf.writeUInt8(0x09, o++);
  buf.writeInt32BE(0x7d8850c7, o); o += 4;
  buf.writeInt8(0, o++);
  buf.writeInt8(0, o++);
  buf.writeInt16BE(30611, o); o += 2;
  buf.writeInt16BE(levelLength, o); o += 2;
  buf.fill(0x78, o);
  return buf;
}

function validRespawn() {
  return protocol.createPacketBuffer(0x09, {
    dimension: 0, difficulty: 0, gameMode: 0, worldHeight: 256, levelType: 'default',
  }, false);
}

// sane() приватная: выполняем тот же исходник в vm и экспортируем её для теста.
function loadSane(source, protocolImpl) {
  const protocolToUse = protocolImpl || protocol;
  const sandbox = {
    module: { exports: {} },
    exports: {},
    require: (name) => {
      if (name === './protocol') return protocolToUse;
      if (['net', 'events', 'util', 'dns', 'fs'].indexOf(name) !== -1) return require(name);
      throw new Error('unexpected require: ' + name);
    },
    Buffer, process, Date, console,
  };
  vm.runInNewContext(
    source + '\nmodule.exports.sane = sane;\nmodule.exports.plausible = plausible;\n',
    sandbox, { filename: 'client-patched.js' });
  return sandbox.module.exports;
}

function makeClient() {
  const client = new Client(false);
  const socket = new EventEmitter();
  socket.write = () => {};
  socket.end = () => {};
  client.setSocket(socket);
  return { client, socket };
}

async function loadChunk(bot) {
  const types = Buffer.alloc(4096);
  types[0] = 12;
  const data = Buffer.concat([
    types,
    Buffer.alloc(2048), Buffer.alloc(2048), Buffer.alloc(2048),
    Buffer.alloc(2048), Buffer.alloc(256),
  ]);
  const loaded = new Promise((resolve) => bot.once('chunkColumnLoad', resolve));
  bot.client.emit(0x33, {
    x: 0, z: 0, bitMap: 1, addBitMap: 1, groundUp: true,
    compressedChunkData: zlib.deflateSync(data),
  });
  await loaded;
}

test('(A) мусорный 0x09: sane() отклоняет, клиент не эмитирует, columns не чистятся', async () => {
  const saneModule = loadSane(fs.readFileSync(path.join(ROOT, 'client-patched.js'), 'utf8'));
  const buf = junkRespawn();
  assert.equal(buf.length, 60339);
  const parsed = protocol.parsePacket(buf, false);
  assert.equal(parsed.results.id, 0x09);
  assert.equal(parsed.size, 60339);
  assert.equal(parsed.results.dimension, 0x7d8850c7);
  assert.equal(parsed.results.worldHeight, 30611);
  assert.equal(parsed.results.levelType.length, 30164);
  // Раньше это проходило оба фильтра и доходило до mineflayer blocks.js.
  assert.equal(saneModule.plausible(0x09, parsed.size), true);
  assert.equal(saneModule.sane(parsed.results), false);

  const bot = new EventEmitter();
  const { client, socket } = makeClient();
  bot.client = client;
  injectBlocks(bot);
  await loadChunk(bot);
  bot.client.emit(0x01, { dimension: 0 });
  assert.ok(bot.blockAt(new Vec3(0, 0, 0))); // чанк реально загружен

  const emitted = [];
  bot.client.on('packet', (p) => emitted.push(p.id));
  bot.client.on(0x09, () => emitted.push('respawn'));
  socket.emit('data', buf);

  assert.deepEqual(emitted, [], 'мусорный 0x09 и фальшивые пакеты из него не эмитируются');
  assert.ok(bot.blockAt(new Vec3(0, 0, 0)), 'columns = {} не выполнялся, бот видит блок');
});

test('(B) валидный 0x09 dimension=0/worldHeight=256/levelType=default проходит', () => {
  const saneModule = loadSane(fs.readFileSync(PATCHED_CLIENT, 'utf8'));
  const buf = validRespawn();
  const parsed = protocol.parsePacket(buf, false);
  assert.equal(parsed.size, 25);
  assert.equal(saneModule.sane(parsed.results), true);

  const { client, socket } = makeClient();
  let seen = null;
  client.on(0x09, (p) => { seen = p; });
  socket.emit('data', buf);
  assert.ok(seen, 'нормальный respawn не должен отфильтровываться');
  assert.equal(seen.dimension, 0);
  assert.equal(seen.worldHeight, 256);
  assert.equal(seen.levelType, 'default');
});

test('(C) idempotence: повторный node patch.js оставляет проверку 0x09 ровно в одном экземпляре', () => {
  execFileSync(process.execPath, ['patch.js'], { cwd: ROOT, stdio: 'pipe' });
  execFileSync(process.execPath, ['patch.js'], { cwd: ROOT, stdio: 'pipe' });

  const original = fs.readFileSync(path.join(ROOT, 'client-patched.js'), 'utf8');
  const installed = fs.readFileSync(PATCHED_CLIENT, 'utf8');
  // Патч №13 копирует файл целиком — вставка в node_modules не делается.
  assert.equal(installed, original);
  assert.equal(original.split(GUARD_MARKER).length - 1, 1);
  assert.equal(installed.split(GUARD_MARKER).length - 1, 1);
  assert.equal(installed.split('if (packet.id === 0x09)').length - 1, 1);
  assert.match(fs.readFileSync(path.join(ROOT, 'patch.js'), 'utf8'),
    /current !== wanted \|\| countRespawnGuards\(current\) !== 1/);

  // И скопированный клиент тоже продолжает отвергать мусор.
  const saneModule = loadSane(installed);
  assert.equal(saneModule.sane(protocol.parsePacket(junkRespawn(), false).results), false);
  assert.equal(saneModule.sane(protocol.parsePacket(validRespawn(), false).results), true);
});

test('(D) index.js: сброс chunkCount только на валидном respawn/end и диагностика >10 с', () => {
  const source = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
  assert.match(source, /bot\.client\.on\(0x09, \(packet\) => \{[\s\S]{0,260}chunkCount = 0;/);
  assert.match(source, /bot\.on\('end', \(reason\) => \{[\s\S]{0,220}chunkCount = 0;/);
  assert.match(source, /noChunkMs: state\.noChunkMs/);
  assert.match(source, /stuckMs > 10000 && !noChunkWarned/);
  assert.match(source, /if \(!badWorldSince\) badWorldSince = Date\.now\(\);/);
});

test('(E) мусорный 0x08 Update Health дропается без resync; валидный проходит; 0x09/0x0b/0x0d не тронуты', () => {
  const source = fs.readFileSync(path.join(ROOT, 'client-patched.js'), 'utf8');

  const saneModule = loadSane(source);
  assert.equal(saneModule.sane({ id: 0x08, health: 20, food: 20, foodSaturation: 5 }), true);
  assert.equal(saneModule.sane({ id: 0x08, health: 0, food: 0, foodSaturation: 0 }), true); // bounds inclusive
  // Live garbage after respawn: HP 1.6e-42 alone (denormal below the 1e-6
  // minimum) and impossible food.
  assert.equal(saneModule.sane({ id: 0x08, health: 1.6e-42, food: 20, foodSaturation: 5 }), false);
  assert.equal(saneModule.sane({ id: 0x08, health: 1.6e-42, food: 32767, foodSaturation: 0 }), false);
  assert.equal(saneModule.sane({ id: 0x08, health: NaN, food: 20, foodSaturation: 5 }), false);
  assert.equal(saneModule.sane({ id: 0x08, health: 20.1, food: 20, foodSaturation: 5 }), false);
  assert.equal(saneModule.sane({ id: 0x08, health: 20, food: -1, foodSaturation: 5 }), false);
  assert.equal(saneModule.sane({ id: 0x08, health: 20, food: 61, foodSaturation: 5 }), false);
  assert.equal(saneModule.sane({ id: 0x08, health: 20, food: 20, foodSaturation: Infinity }), false);

  // Existing checks preserved.
  assert.equal(saneModule.sane({ id: 0x09, dimension: 0, worldHeight: 256, levelType: 'default' }), true);
  assert.equal(saneModule.sane({ id: 0x09, dimension: 99, worldHeight: 256, levelType: 'default' }), false);
  assert.equal(saneModule.sane({ id: 0x0b, x: 1, y: 2, z: 3, stance: 4 }), true);
  assert.equal(saneModule.sane({ id: 0x0d, x: Infinity, y: 2, z: 3 }), false);

  // End-to-end: garbage 0x08 followed by a valid one in ONE chunk. The garbage
  // packet has valid framing and must be dropped in place (no byte-shift resync).
  const parseCalls = [];
  const spyProtocol = Object.create(protocol);
  spyProtocol.parsePacket = (buffer, isServer) => { parseCalls.push(buffer.length); return protocol.parsePacket(buffer, isServer); };
  const PatchedClient = loadSane(source, spyProtocol);
  const client = new PatchedClient(false);
  const socket = new EventEmitter();
  socket.write = () => {}; socket.end = () => {};
  client.setSocket(socket);

  const garbage = protocol.createPacketBuffer(0x08, { health: 1.6e-42, food: 20, foodSaturation: 5 }, false);
  const good = protocol.createPacketBuffer(0x08, { health: 20, food: 20, foodSaturation: 5 }, false);
  const seen = [];
  const other = [];
  client.on(0x08, (p) => seen.push(p));
  client.on('packet', (p) => { if (p.id !== 0x08) other.push(p.id); });
  socket.emit('data', Buffer.concat([garbage, good]));

  assert.equal(seen.length, 1, 'garbage dropped, valid emitted');
  assert.equal(seen[0].health, 20);
  assert.equal(seen[0].food, 20);
  assert.deepEqual(other, []);
  // Drop path: parse garbage, parse valid, parse empty. A byte-shift resync
  // would probe the buffer byte by byte (many more parsePacket calls).
  assert.ok(parseCalls.length <= 4, `parse calls=${parseCalls.length}`);
});
