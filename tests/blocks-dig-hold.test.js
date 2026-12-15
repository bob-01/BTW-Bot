'use strict';

// digBlockHold: sustained LMB (0x0e status 0 once ... status 1 once in finally).
// digBlockOnce stays byte-for-byte unchanged (also pinned in bootstrap.test.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Vec3 = require('../node_modules/vec3').Vec3;
const skillBlocks = require('../skills/blocks');

function makeBot(block) {
  const writes = [];
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } },
    heldItem: null,
    writes,
    client: { write: (id, params) => writes.push({ id, params: Object.assign({}, params) }) },
    blockAt: () => block,
  };
  return bot;
}

function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}

const pos = { x: 2, y: 64, z: 0 };

test('faceToward: 1.6.4 side convention for all four horizontal directions + top/bottom', () => {
  const block = { x: 10, y: 64, z: 10 };
  assert.equal(skillBlocks.faceToward(block, { x: 15, y: 64, z: 10 }), 5); // bot east -> +X
  assert.equal(skillBlocks.faceToward(block, { x: 5, y: 64, z: 10 }), 4);  // bot west -> -X
  assert.equal(skillBlocks.faceToward(block, { x: 10, y: 64, z: 15 }), 3); // bot south -> +Z
  assert.equal(skillBlocks.faceToward(block, { x: 10, y: 64, z: 5 }), 2);  // bot north -> -Z
  assert.equal(skillBlocks.faceToward(block, { x: 10, y: 70, z: 10 }), 1); // above -> top (+Y)
  assert.equal(skillBlocks.faceToward(block, { x: 10, y: 58, z: 10 }), 0); // below -> bottom (-Y)
  // Vertical dominates only when |dy| >= 1.0 is the largest delta.
  assert.equal(skillBlocks.faceToward(block, { x: 12, y: 72, z: 10 }), 1);
  // |dy| < 1.0 is biased to a horizontal side even if |dy| > horizontal delta.
  assert.equal(skillBlocks.faceToward(block, { x: 10.3, y: 64.9, z: 10 }), 5);
  assert.equal(skillBlocks.faceToward(block, { x: 15, y: 64, z: 12 }), 5); // largest horizontal delta on X
  assert.equal(skillBlocks.faceToward(block, { x: 12, y: 64, z: 15 }), 3); // largest horizontal delta on Z
  assert.equal(skillBlocks.faceToward(block, null), 1); // no position -> mineflayer default
});

test('digBlockHold: exactly one status 0, timeout, then exactly one status 1 (via client.write only)', async () => {
  const block = { type: 17, metadata: 0 };
  const bot = makeBot(block);
  let raw = 0; bot.writeRaw = () => { raw++; };
  const c = clock();
  const r = await skillBlocks.digBlockHold(bot, pos, { now: c.now, sleep: c.sleep, holdMs: 100, pollMs: 25 });

  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(bot.writes.map((w) => w.params.status), [0, 1]); // 0 first, 1 last, once each
  assert.ok(bot.writes.every((w) => w.id === 0x0e));
  assert.deepEqual(bot.writes[0].params, { status: 0, x: 2, y: 64, z: 0, face: 1 });
  assert.deepEqual(bot.writes[1].params, { status: 1, x: 2, y: 64, z: 0, face: 1 });
  assert.equal(raw, 0); // no raw socket writes
  assert.equal(r.data.stoppedBy, 'timeout');
  assert.equal(r.data.heldMs, 100);
  assert.equal(r.data.released, true);
  assert.deepEqual(r.data.statuses, [0, 1]);
  assert.deepEqual(r.data.blockBefore, block);
  assert.deepEqual(r.data.blockAfter, block);
});

test('digBlockHold: default hold duration is 20000 ms, pollMs 150; release on timeout', async () => {
  const bot = makeBot({ type: 17, metadata: 0 });
  const c = clock();
  const r = await skillBlocks.digBlockHold(bot, pos, { now: c.now, sleep: c.sleep });
  assert.equal(r.ok, true);
  assert.equal(r.data.holdMs, 20000);
  assert.equal(r.data.heldMs, 20000);
  assert.equal(r.data.pollMs, 150);
  assert.equal(r.data.stoppedBy, 'timeout');
  assert.deepEqual(bot.writes.map((w) => w.params.status), [0, 1]);
});

test('digBlockHold: finish:true sends status 2 as the only terminal packet (never 1)', async () => {
  const bot = makeBot({ type: 17, metadata: 0 });
  const c = clock();
  const rescued = await skillBlocks.digBlockHold(bot, pos, { now: c.now, sleep: c.sleep, holdMs: 30, pollMs: 10, finish: true });
  assert.equal(rescued.ok, true);
  assert.equal(rescued.data.stoppedBy, 'timeout'); // timeout still terminates
  assert.deepEqual(bot.writes.map((w) => w.params.status), [0, 2]);
  assert.equal(bot.writes.some((w) => w.params.status === 1), false); // never both
  assert.equal(rescued.data.terminalStatus, 2);
  assert.equal(rescued.data.finish, true);
});

test('digBlockHold: release:false skips the terminal packet even with finish:true', async () => {
  const bot = makeBot({ type: 17, metadata: 0 });
  const c = clock();
  const r = await skillBlocks.digBlockHold(bot, pos, { now: c.now, sleep: c.sleep, holdMs: 10, pollMs: 5, finish: true, release: false });
  assert.equal(r.ok, true);
  assert.deepEqual(bot.writes.map((w) => w.params.status), [0]);
  assert.equal(r.data.terminalStatus, null);
});

test('digBlockHold: swing sends 0x12 { entityId, animation: 1 } every ~350 ms while holding', async () => {
  const bot = makeBot({ type: 17, metadata: 0 });
  bot.entity.id = 7;
  const c = clock();
  const r = await skillBlocks.digBlockHold(bot, pos, { now: c.now, sleep: c.sleep, holdMs: 1000, pollMs: 100, swing: true });
  const swings = bot.writes.filter((w) => w.id === 0x12);
  assert.equal(swings.length, 3); // at start, ~400 ms, ~800 ms
  assert.ok(swings.every((w) => w.params.entityId === 7 && w.params.animation === 1));
  assert.equal(r.data.swingCount, 3);
  assert.equal(r.data.swingSkipped, null);
});

test('digBlockHold: swing is skipped with a reason when bot.entity.id is absent', async () => {
  const bot = makeBot({ type: 17, metadata: 0 });
  const c = clock();
  const r = await skillBlocks.digBlockHold(bot, pos, { now: c.now, sleep: c.sleep, holdMs: 10, pollMs: 5, swing: true });
  assert.equal(r.data.swingCount, 0);
  assert.equal(r.data.swingSkipped, 'no_entity_id');
  assert.equal(bot.writes.some((w) => w.id === 0x12), false);
});

test('digBlockHold: face option goes into 0x0e; lookAt:false skips looking', async () => {
  const bot = makeBot({ type: 17, metadata: 0 });
  let looks = 0; bot.lookAt = () => { looks++; };
  const c = clock();
  const r = await skillBlocks.digBlockHold(bot, pos, { now: c.now, sleep: c.sleep, holdMs: 10, pollMs: 5, face: 0, lookAt: false });
  assert.equal(r.ok, true);
  assert.equal(looks, 0);
  assert.deepEqual(bot.writes.map((w) => w.params), [
    { status: 0, x: 2, y: 64, z: 0, face: 0 },
    { status: 1, x: 2, y: 64, z: 0, face: 0 },
  ]);
});

test('digBlockHold: observer stops early and status 1 is still sent', async () => {
  const bot = makeBot({ type: 17, metadata: 0 });
  const c = clock();
  let polls = 0;
  const r = await skillBlocks.digBlockHold(bot, pos, {
    now: c.now, sleep: c.sleep, holdMs: 1000, pollMs: 10,
    observe: () => { polls++; return polls >= 2; },
  });
  assert.equal(r.ok, true);
  assert.equal(r.data.stoppedBy, 'observe');
  assert.ok(r.data.heldMs < 1000);
  assert.deepEqual(bot.writes.map((w) => w.params.status), [0, 1]);
});

test('digBlockHold: shouldStop can stop early; "released" is reported honestly', async () => {
  const bot = makeBot({ type: 17, metadata: 0 });
  const c = clock();
  const r = await skillBlocks.digBlockHold(bot, pos, {
    now: c.now, sleep: c.sleep, holdMs: 1000, pollMs: 10,
    shouldStop: () => 'released',
  });
  assert.equal(r.data.stoppedBy, 'released');
  assert.deepEqual(bot.writes.map((w) => w.params.status), [0, 1]);
});

test('digBlockHold: hold timeout always releases even when observe never stops', async () => {
  const bot = makeBot({ type: 17, metadata: 0 });
  const c = clock();
  const r = await skillBlocks.digBlockHold(bot, pos, {
    now: c.now, sleep: c.sleep, holdMs: 30, pollMs: 10, observe: () => false,
  });
  assert.equal(r.data.stoppedBy, 'timeout');
  assert.deepEqual(bot.writes.map((w) => w.params.status), [0, 1]);
  assert.equal(r.data.statuses.filter((s) => s === 1).length, 1);
});

test('digBlockHold: release:false skips status 1 (explicit deps exception)', async () => {
  const bot = makeBot({ type: 17, metadata: 0 });
  const c = clock();
  const r = await skillBlocks.digBlockHold(bot, pos, { now: c.now, sleep: c.sleep, holdMs: 10, pollMs: 5, release: false });
  assert.equal(r.ok, true);
  assert.deepEqual(bot.writes.map((w) => w.params.status), [0]);
  assert.equal(r.data.released, false);
});

test('digBlockHold: looks at block center first when bot.lookAt exists', async () => {
  const bot = makeBot({ type: 17, metadata: 0 });
  const looked = [];
  bot.lookAt = (target, force) => looked.push({ target, force });
  const c = clock();
  await skillBlocks.digBlockHold(bot, pos, { now: c.now, sleep: c.sleep, holdMs: 5, pollMs: 5 });
  assert.equal(looked.length, 1);
  assert.deepEqual(looked[0].target, new Vec3(2.5, 64.5, 0.5));
  assert.equal(looked[0].force, true);
});

test('digBlockHold validates client/pos/reach before any write', async () => {
  const noClient = await skillBlocks.digBlockHold({}, pos, {});
  assert.equal(noClient.ok, false);
  assert.equal(noClient.reason, 'нет клиента');

  const bot = makeBot({ type: 17, metadata: 0 });
  const noPos = await skillBlocks.digBlockHold(bot, null, {});
  assert.equal(noPos.ok, false);
  assert.equal(noPos.reason, 'нет координат блока');

  const far = await skillBlocks.digBlockHold(bot, { x: 100, y: 64, z: 0 }, {});
  assert.equal(far.ok, false);
  assert.match(far.reason, /далеко/);
  assert.equal(bot.writes.length, 0); // no status packets for rejected calls
});

test('digBlockOnce is unchanged: separate function, still status 0 then status 1', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'blocks.js'), 'utf8');
  const once = src.slice(src.indexOf('function digBlockOnce'), src.indexOf('/*', src.indexOf('function digBlockOnce')));
  assert.ok(!once.includes('digBlockHold'), 'digBlockOnce must not delegate to digBlockHold');
  assert.ok(once.includes('status: 0') && once.includes('status: 1'));

  const bot = makeBot({ type: 17, metadata: 0 });
  let timerFn = null;
  const r = skillBlocks.digBlockOnce(bot, pos, { setTimeout: (fn) => { timerFn = fn; return 0; }, digMs: 1 });
  assert.equal(r.ok, true);
  assert.deepEqual(bot.writes.map((w) => w.params.status), [0]); // status 1 after the timer
  timerFn();
  assert.deepEqual(bot.writes.map((w) => w.params.status), [0, 1]);
});
