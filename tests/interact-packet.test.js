'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Vec3 = require('vec3').Vec3;
const { useBlock, computeFace } = require('../skills/interact');
const { toPacketHeldItem } = require('../skills/blocks');

const pos = { x: 2081, y: 68, z: 1048 };

function makeBot() {
  const writes = [];
  const blockAtCalls = [];
  const lookAtCalls = [];
  const block = { type: 1036, metadata: 0, position: new Vec3(pos.x, pos.y, pos.z) };
  const bot = {
    entity: { id: 77, position: { x: 2082.2, y: 68, z: 1048.4 } },
    heldItem: { type: 264, count: 1, metadata: 0, nbt: null },
    client: {
      write(id, params) { writes.push({ id, params }); },
    },
    blockAt(point) { blockAtCalls.push(point); return block; },
    lookAt(point, instant) { lookAtCalls.push({ point, instant }); },
  };
  return { bot, writes, blockAtCalls, lookAtCalls, block };
}

test('success sends real 0x12 then 0x0f packet fields; direction=1 by default; heldItem uses toPacketHeldItem', () => {
  const { bot, writes, blockAtCalls, lookAtCalls, block } = makeBot();
  const result = useBlock(bot, pos);

  assert.equal(typeof bot.writeRaw, 'undefined');

  assert.equal(result.ok, true, result.reason);
  assert.equal(writes.length, 2);
  assert.equal(writes[0].id, 0x12);
  assert.deepEqual(writes[0].params, { entityId: 77, animation: 1 });

  assert.equal(writes[1].id, 0x0f);
  const packet = writes[1].params;
  assert.equal(packet.x, pos.x);
  assert.equal(packet.y, pos.y);
  assert.equal(packet.z, pos.z);
  assert.equal(packet.direction, 1);
  assert.equal(packet.cursorX, 8);
  assert.equal(packet.cursorY, 8);
  assert.equal(packet.cursorZ, 8);
  assert.deepEqual(Object.keys(packet.heldItem).sort(), ['id', 'itemCount', 'itemDamage', 'nbtData'].sort());
  assert.equal(packet.heldItem.id, 264);
  assert.equal(packet.heldItem.itemCount, 1);
  assert.equal(packet.heldItem.itemDamage, 0);
  assert.ok(Buffer.isBuffer(packet.heldItem.nbtData));
  assert.equal(packet.heldItem.nbtData.length, 0);
  assert.deepEqual(packet.heldItem, toPacketHeldItem({ type: 264, count: 1, metadata: 0, nbt: null }));

  assert.equal(blockAtCalls.length, 1);
  assert.ok(blockAtCalls[0] instanceof Vec3);
  assert.deepEqual({ x: blockAtCalls[0].x, y: blockAtCalls[0].y, z: blockAtCalls[0].z }, pos);

  assert.equal(lookAtCalls.length, 1);
  assert.ok(lookAtCalls[0].point instanceof Vec3); // patch49: plain {x,y,z} ломает point.minus
  assert.deepEqual(
    { x: lookAtCalls[0].point.x, y: lookAtCalls[0].point.y, z: lookAtCalls[0].point.z },
    { x: pos.x + 0.5, y: pos.y + 0.5, z: pos.z + 0.5 },
  );
  assert.equal(lookAtCalls[0].instant, true);

  assert.deepEqual(Object.keys(result.data).sort(), [
    'block', 'cursorBytes', 'direction', 'dist', 'face', 'packetId',
  ].sort());
  assert.equal(result.data.block, block);
  assert.equal(result.data.face, 1);
  assert.equal(result.data.direction, 1);
  assert.equal(result.data.packetId, 0x0f);
  assert.equal(result.data.cursorBytes, 6);
  assert.equal(typeof result.data.dist, 'number');
  assert.ok(Math.abs(result.data.dist - Math.hypot(2082.2 - pos.x, 1048.4 - pos.z)) < 1e-12);
});

test('opts.face=5 overrides direction explicitly; opts.lookAt=false skips lookAt', () => {
  const { bot, writes, lookAtCalls } = makeBot();
  const result = useBlock(bot, pos, { face: 5, lookAt: false });
  assert.equal(result.ok, true, result.reason);
  const packet = writes.find((w) => w.id === 0x0f).params;
  assert.equal(packet.direction, 5);
  assert.equal(result.data.face, 5);
  assert.equal(result.data.direction, 5);
  assert.equal(lookAtCalls.length, 0);
});

test('opts.face=0 is preserved; no automatic computeFace is applied', () => {
  const { bot, writes } = makeBot();
  const result = useBlock(bot, pos, { face: 0 });
  assert.equal(result.ok, true, result.reason);
  assert.equal(writes.find((w) => w.id === 0x0f).params.direction, 0);
});

test('bot.heldItem=null sends strictly empty hand {id:-1}; cursor=8,8,8; direction=1', () => {
  const { bot, writes } = makeBot();
  bot.heldItem = null;
  let result;
  assert.doesNotThrow(() => { result = useBlock(bot, pos); });
  assert.equal(result.ok, true, result.reason);

  const packets0f = writes.filter((w) => w.id === 0x0f);
  assert.equal(packets0f.length, 1);
  const packet = packets0f[0].params;
  assert.deepEqual(packet.heldItem, { id: -1 });
  assert.equal(packet.cursorX, 8);
  assert.equal(packet.cursorY, 8);
  assert.equal(packet.cursorZ, 8);
  assert.equal(packet.direction, 1);
});

for (const [label, face] of [
  ['face=-1', -1],
  ['face=1.5', 1.5],
  ['face=NaN', NaN],
  ["face='1'", '1'],
  ['face=null', null],
]) {
  test(`invalid opts.${label} returns PACKET_INVALID; client.write is not called`, () => {
    const { bot, writes } = makeBot();
    let result;
    assert.doesNotThrow(() => { result = useBlock(bot, pos, { face }); });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'PACKET_INVALID');
    assert.equal(writes.length, 0);
  });
}

test('validations return fail(code,...), never throw, and client.write is not called', () => {
  const cases = [
    { name: 'no bot', code: 'NO_CLIENT', make: () => null, pos },
    { name: 'no client', code: 'NO_CLIENT', make: () => { const x = makeBot(); x.bot.client = undefined; return x; }, pos },
    { name: 'no client.write', code: 'NO_CLIENT', make: () => { const x = makeBot(); x.bot.client = {}; return x; }, pos },
    { name: 'no pos', code: 'PACKET_INVALID', make: makeBot, pos: undefined },
    { name: 'partial pos x', code: 'PACKET_INVALID', make: makeBot, pos: { x: 1, y: 2 } },
    { name: 'partial pos y', code: 'PACKET_INVALID', make: makeBot, pos: { x: 1, y: 2, z: undefined } },
    { name: 'partial pos z', code: 'PACKET_INVALID', make: makeBot, pos: { x: 1, z: 2 } },
    { name: 'non-number pos', code: 'PACKET_INVALID', make: makeBot, pos: { x: 1, y: 2, z: '3' } },
    { name: 'invalid face', code: 'PACKET_INVALID', make: makeBot, pos, opts: { face: 6 } },
    { name: 'no entity', code: 'NO_BOT_POSITION', make: () => { const x = makeBot(); x.bot.entity = undefined; return x; }, pos },
    { name: 'no entity.position', code: 'NO_BOT_POSITION', make: () => { const x = makeBot(); x.bot.entity.position = undefined; return x; }, pos },
    { name: 'blockAt null', code: 'BLOCK_NOT_LOADED', make: () => { const x = makeBot(); x.bot.blockAt = () => null; return x; }, pos },
    { name: 'blockAt unavailable', code: 'BLOCK_NOT_LOADED', make: () => { const x = makeBot(); x.bot.blockAt = undefined; return x; }, pos },
    { name: 'blockAt throws', code: 'BLOCK_NOT_LOADED', make: () => { const x = makeBot(); x.bot.blockAt = () => { throw new Error('no_chunk'); }; return x; }, pos },
    { name: 'out of reach', code: 'OUT_OF_REACH', make: () => { const x = makeBot(); x.bot.entity.position.x = pos.x + 4.6; return x; }, pos },
  ];

  for (const testCase of cases) {
    let writes = [];
    let bot = null;
    let result;
    assert.doesNotThrow(() => {
      const made = testCase.make();
      bot = made && made.bot ? made.bot : made;
      writes = made && made.writes ? made.writes : [];
      result = useBlock(bot, testCase.pos, testCase.opts);
    }, testCase.name);
    assert.equal(result.ok, false, testCase.name);
    assert.equal(result.code, testCase.code, testCase.name);
    assert.equal(typeof result.reason, 'string', testCase.name);
    assert.equal(typeof result.retryable, 'boolean', testCase.name);
    assert.equal(Object.prototype.hasOwnProperty.call(result, 'data'), true, testCase.name);
    assert.equal(writes.length, 0, `${testCase.name}: client.write не вызывался`);
  }
});

test('reach check uses XZ distance and MAX_REACH=4.5 inclusive', () => {
  const { bot, writes } = makeBot();
  bot.entity.position = { x: pos.x + 4.5, y: pos.y + 100, z: pos.z };
  const result = useBlock(bot, pos);
  assert.equal(result.ok, true, result.reason);
  assert.equal(writes.filter((w) => w.id === 0x0f).length, 1);
});

test('computeFace calls faceToward convention: bot east of door returns 5 (east), not 4 (west)', () => {
  const blockPos = { x: 2081, y: 68, z: 1048 };
  const botPos = { x: 2082.2, y: 68, z: 1048.4 };
  assert.equal(computeFace(blockPos, botPos), 5); // бот восточнее двери → +X/east
  assert.notEqual(computeFace(blockPos, botPos), 4); // «West (4)» скриншота — взгляд игрока, не packet.direction
});

test('computeFace falls back to 4 only when dx=dz=dy=0; no default auto-face in useBlock', () => {
  const blockPos = { x: 10, y: 64, z: -3 };
  const blockCenter = { x: 10.5, y: 64.5, z: -2.5 };
  assert.equal(computeFace(blockPos, blockCenter), 4);

  const { bot, writes } = makeBot();
  bot.entity.position = { ...blockCenter }; // не используется для авто-face
  // Достаточно проверить: useBlock без opts.face не вызывает computeFace и остаётся direction=1.
  const safePos = { x: Math.floor(bot.entity.position.x), y: Math.floor(bot.entity.position.y), z: Math.floor(bot.entity.position.z) };
  const result = useBlock(bot, safePos);
  if (result.ok) assert.equal(writes.find((w) => w.id === 0x0f).params.direction, 1);
});
