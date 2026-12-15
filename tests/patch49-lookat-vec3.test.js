'use strict';

// Patch 49: attemptJumpOutOfWater passes real Vec3 points to mineflayer.bot.lookAt.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const Vec3 = require('vec3').Vec3;
const injectPhysics = require('mineflayer/lib/plugins/physics');
const { attemptJumpOutOfWater } = require('../skills/movement.js');

const POS = () => new Vec3(0.5, 62, 0.5);

function makeRealLookAtBot() {
  const bot = new EventEmitter();
  bot.client = new EventEmitter();
  bot.client.write = () => {};
  bot.entity = {
    position: POS(),
    velocity: new Vec3(0, 0, 0),
    onGround: false,
    height: 1.62,
    yaw: 0.3,
    pitch: 0.1,
  };
  bot.blockAt = () => ({ type: 9, boundingBox: 'fluid' }); // water #9
  bot.inventory = { items: [] };
  bot.navigate = new EventEmitter();
  bot.navigate.stop = () => {};

  injectPhysics(bot); // real mineflayer.bot.lookAt / bot.look / bot.setControlState
  return bot;
}

async function runScenario(options) {
  const bot = makeRealLookAtBot();
  const originalPosition = new Vec3(bot.entity.position.x, bot.entity.position.y, bot.entity.position.z);
  const originalYaw = bot.entity.yaw;
  const originalPitch = bot.entity.pitch;
  const receivedPoints = [];
  const lookCalls = [];
  const controls = [];
  const logs = [];
  const clientWrites = [];
  const writeRawCalls = [];
  const lookAtErrors = [];

  // Instrument transport and outputs; DO NOT replace real injected bot.lookAt.
  bot.client.write = (id, packet) => { clientWrites.push({ id, packet }); };
  bot.writeRaw = (...args) => { writeRawCalls.push(args); };

  const realLookAt = bot.lookAt;
  bot.lookAt = (point, force) => {
    receivedPoints.push({ point, force });
    try {
      return realLookAt.call(bot, point, force);
    } catch (err) {
      lookAtErrors.push(err);
      throw err; // attemptJumpOutOfWater has its own try/catch; test still records cause
    }
  };

  const realLook = bot.look;
  bot.look = (yaw, pitch, force) => {
    lookCalls.push({ yaw, pitch, force });
    return realLook.call(bot, yaw, pitch, force);
  };

  const realSetControlState = bot.setControlState;
  bot.setControlState = (key, value) => {
    controls.push({ key, value });
    return realSetControlState.call(bot, key, value);
  };

  const result = await attemptJumpOutOfWater(bot, Object.assign({
    sleep: async () => {},
    maxAttempts: 1,
    attemptMs: 1,
    pauseMs: 0,
    finalForwardMs: 0,
    log: (message) => { logs.push(String(message)); },
    shoreCenter: null,
    navTarget: null,
  }, options || {}));

  return {
    bot,
    result,
    originalPosition,
    originalYaw,
    originalPitch,
    receivedPoints,
    lookCalls,
    controls,
    logs,
    clientWrites,
    writeRawCalls,
    lookAtErrors,
  };
}

function assertVec3Point(point, x, y, z, label) {
  assert.ok(point instanceof Vec3, `${label}: expected real Vec3, got ${point && point.constructor && point.constructor.name}`);
  assert.equal(typeof point.minus, 'function', `${label}: point.minus must be a function`);
  assert.equal(point.x, x, `${label}.x`);
  assert.equal(point.y, y, `${label}.y`);
  assert.equal(point.z, z, `${label}.z`);
}

function assertRealLookAtRun(h, label) {
  assert.ok(h.receivedPoints.length > 0, `${label}: real bot.lookAt called`);
  for (let i = 0; i < h.receivedPoints.length; i++) {
    const call = h.receivedPoints[i];
    assert.ok(call.point instanceof Vec3, `${label}: receivedPoints[${i}] instanceof Vec3`);
    assert.equal(typeof call.point.minus, 'function', `${label}: receivedPoints[${i}].minus`);
    assert.equal(call.force, true, `${label}: force===true`);
  }

  assert.ok(h.controls.some((c) => c.key === 'jump' && c.value === true), `${label}: jump=true`);
  assert.ok(h.controls.some((c) => c.key === 'forward' && c.value === true), `${label}: forward=true`);

  assert.ok(h.lookCalls.length > 0, `${label}: real bot.look called`);
  for (let i = 0; i < h.lookCalls.length; i++) {
    const call = h.lookCalls[i];
    assert.ok(Number.isFinite(call.yaw), `${label}: bot.look yaw finite`);
    assert.ok(Number.isFinite(call.pitch), `${label}: bot.look pitch finite`);
    assert.equal(call.force, true, `${label}: bot.look force===true`);
  }
  assert.ok(Number.isFinite(h.bot.entity.yaw), `${label}: entity.yaw finite`);
  assert.ok(Number.isFinite(h.bot.entity.pitch), `${label}: entity.pitch finite`);

  const errorMessages = h.lookAtErrors.map((err) => (err && err.message ? err.message : String(err)));
  assert.equal(h.lookAtErrors.length, 0, `${label}: no lookAt errors: ${errorMessages.join('\n')}`);
  assert.ok(!errorMessages.some((m) => m.includes('point.minus is not a function')), `${label}: no point.minus is not a function`);
  assert.ok(!h.logs.some((m) => m.includes('point.minus is not a function')), `${label}: no point.minus log`);
  assert.ok(!h.logs.some((m) => m.includes('UNCATCHED')), `${label}: no UNCATCHED log`);

  // Transport contract: real mineflayer uses bot.client.write(0x0d, ...), never bot.writeRaw.
  assert.equal(typeof h.bot.client.write, 'function', `${label}: bot.client.write instrumented`);
  assert.ok(!h.clientWrites.some((c) => c.id !== 0x0d), `${label}: client.write ids are 0x0d only`);
  assert.equal(h.writeRawCalls.length, 0, `${label}: bot.writeRaw not called`);
}

test('patch49 shoreCenter + navTarget: real bot.lookAt receives Vec3; shoreCenter wins; jump+forward; no point.minus; no bot.writeRaw', async () => {
  const shoreCenter = new Vec3(3, 62, 4);
  const navTarget = new Vec3(9, 63, 9);
  const shoreSnapshot = new Vec3(shoreCenter.x, shoreCenter.y, shoreCenter.z);
  const navSnapshot = new Vec3(navTarget.x, navTarget.y, navTarget.z);

  const h = await runScenario({ shoreCenter, navTarget });

  assertRealLookAtRun(h, 'shoreCenter+navTarget');
  assertVec3Point(
    h.receivedPoints[0].point,
    shoreCenter.x,
    shoreCenter.y + 0.8,
    shoreCenter.z,
    'shoreCenter'
  );
  assert.equal(shoreCenter.x, shoreSnapshot.x, 'shoreCenter.x preserved');
  assert.equal(shoreCenter.y, shoreSnapshot.y, 'shoreCenter.y preserved');
  assert.equal(shoreCenter.z, shoreSnapshot.z, 'shoreCenter.z preserved');
  assert.equal(navTarget.x, navSnapshot.x, 'navTarget.x preserved');
  assert.equal(navTarget.y, navSnapshot.y, 'navTarget.y preserved');
  assert.equal(navTarget.z, navSnapshot.z, 'navTarget.z preserved');
});

test('patch49 navTarget: shoreCenter=null uses navTarget Vec3 output x/y+0.8/z; real bot.lookAt type; no UNCATCHED', async () => {
  const navTarget = new Vec3(5, 64, 5);
  const navSnapshot = new Vec3(navTarget.x, navTarget.y, navTarget.z);

  const h = await runScenario({ shoreCenter: null, navTarget });

  assertRealLookAtRun(h, 'navTarget');
  assertVec3Point(
    h.receivedPoints[0].point,
    navTarget.x,
    navTarget.y + 0.8,
    navTarget.z,
    'navTarget'
  );
  assert.equal(navTarget.x, navSnapshot.x, 'navTarget.x preserved');
  assert.equal(navTarget.y, navSnapshot.y, 'navTarget.y preserved');
  assert.equal(navTarget.z, navSnapshot.z, 'navTarget.z preserved');
});

test('patch49 no-shore: shoreCenter=null navTarget=null uses p/fx/fz + yaw formula unchanged; real Vec3; no point.minus', async () => {
  const h = await runScenario({ shoreCenter: null, navTarget: null });
  const p = h.originalPosition;
  const fx = p.x - Math.sin(h.originalYaw) * 3;
  const fz = p.z - Math.cos(h.originalYaw) * 3;

  assertRealLookAtRun(h, 'no-shore');
  assertVec3Point(
    h.receivedPoints[0].point,
    fx,
    p.y + 0.5,
    fz,
    'no-shore'
  );
  assert.equal(h.bot.entity.position.x, p.x, 'position.x preserved');
  assert.equal(h.bot.entity.position.y, p.y, 'position.y preserved');
  assert.equal(h.bot.entity.position.z, p.z, 'position.z preserved');
  assert.ok(Number.isFinite(h.originalYaw), 'originalYaw read');
  assert.ok(Number.isFinite(h.originalPitch), 'original pitch finite');
});
