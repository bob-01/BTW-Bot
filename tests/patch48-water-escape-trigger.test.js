'use strict';

// Patch 48: water + targetUpOne can trigger escape even when navigate.stuck=false.
// Runs the REAL `bot.navigate.on('obstructed')` handler extracted from index.js
// on a real EventEmitter. Block IDs checked: water #8/#9, sand #12, air #0.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');
const Vec3 = require('vec3').Vec3;

const ROOT = path.join(__dirname, '..');
const INDEX_SRC = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');

const START_MARKER = "bot.navigate.on('obstructed', (info) => {";
const END_MARKER = "\n  });\n  bot.navigate.on('cannotFind'";

function extractObstructedRegistration() {
  const start = INDEX_SRC.indexOf(START_MARKER);
  assert.ok(start !== -1, 'real obstructed registration not found in index.js');
  const end = INDEX_SRC.indexOf(END_MARKER, start);
  assert.ok(end !== -1, 'real obstructed handler end not found in index.js');
  return INDEX_SRC.slice(start, end + '\n  });'.length);
}

function obstructedInfo(overrides) {
  return Object.assign({
    nextPoint: new Vec3(2095.5, 63, 1018.5),
    deltaY: 1,
    horizontalDelta: 1,
    pressJump: false,
    gottaJump: false,
    targetUpOne: true,
    stuck: false,
    jumpPulse: 0,
    onGround: false,
    xzSpeed: 0,
    velocity: new Vec3(0, 0, 0),
  }, overrides || {});
}

async function flushAsync() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

async function flushMicrotasks() {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

function makeHarness(options) {
  const opts = options || {};
  const shorePoint = opts.shorePoint || new Vec3(2095.5, 63, 1018.5);
  const shoreRes = Object.prototype.hasOwnProperty.call(opts, 'shoreRes')
    ? opts.shoreRes
    : { ok: true, reason: null, data: { point: shorePoint } };
  const attemptRes = Object.prototype.hasOwnProperty.call(opts, 'attemptRes')
    ? opts.attemptRes
    : { ok: true, reason: null, data: null };
  const feetType = Object.prototype.hasOwnProperty.call(opts, 'feetType') ? opts.feetType : 0;
  const pos = opts.position || new Vec3(2095.5, 62, 1017.5);
  const calls = {
    findDryShore: [],
    attemptJumpOutOfWater: [],
    stepBack: [],
    goTo: [],
    stop: [],
    chat: [],
    logs: [],
    lookAt: [],
    clearControlStates: 0,
    controls: [],
    kicked: [],
  };

  const bot = new EventEmitter();
  bot.entity = { position: pos, yaw: 0, pitch: 0, onGround: false, velocity: new Vec3(0, 0, 0) };
  bot.navigate = new EventEmitter();
  bot.navigate.stop = (reason) => { calls.stop.push(reason); };
  bot.chat = (message) => { calls.chat.push(String(message)); };
  bot.clearControlStates = () => { calls.clearControlStates++; };
  bot.setControlState = (key, value) => { calls.controls.push([key, value]); };
  bot.lookAt = (target, force) => { calls.lookAt.push({ target, force }); };
  bot.on('kicked', (reason) => calls.kicked.push(reason));
  bot.blockAt = (p) => {
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    const fx = Math.floor(pos.x);
    const fy = Math.floor(pos.y);
    const fz = Math.floor(pos.z);
    if (x === fx && y === fy && z === fz) {
      return { type: feetType, boundingBox: feetType === 8 || feetType === 9 ? 'fluid' : (feetType === 0 ? 'empty' : 'block') };
    }
    if (x === fx && y === fy - 1 && z === fz) return { type: 12, boundingBox: 'block' };
    if (x === fx && y === fy + 1 && z === fz) return { type: 0, boundingBox: 'empty' };
    return { type: 0, boundingBox: 'empty' };
  };

  const sandbox = {
    bot,
    Vec3,
    navRoute: [],
    navTarget: Object.prototype.hasOwnProperty.call(opts, 'navTarget')
      ? opts.navTarget
      : new Vec3(2095.5, 63, 1018.5),
    autoGoal: opts.autoGoal || null,
    obstructedEscape: Object.prototype.hasOwnProperty.call(opts, 'obstructedEscape') ? opts.obstructedEscape : null,
    forageIgnore: new Map(),
    forageTargetEntity: null,
    distToTarget: () => 1,
    goTo(point, goOptions, reason) {
      calls.goTo.push({ point, options: goOptions, reason });
      return { ok: true, reason: null, data: null };
    },
    sleep: async () => {},
    log(message) { calls.logs.push(String(message)); },
    skillMovement: {
      findDryShore(botArg) {
        calls.findDryShore.push({ bot: botArg });
        return shoreRes;
      },
      async attemptJumpOutOfWater(botArg, params) {
        calls.attemptJumpOutOfWater.push({ bot: botArg, params });
        return attemptRes;
      },
      stepBack(botArg, ms) { calls.stepBack.push({ bot: botArg, ms }); },
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(extractObstructedRegistration(), sandbox, { filename: 'index.js#obstructed' });

  async function emit(info) {
    bot.navigate.emit('obstructed', info || obstructedInfo());
    await flushAsync();
  }

  return { bot, calls, sandbox, shorePoint, emit };
}

function stuckKeyFor(pos) {
  return `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
}

function assertVec3(v, x, y, z, label) {
  assert.ok(v instanceof Vec3, `${label}: expected Vec3`);
  assert.equal(v.x, x, `${label}.x`);
  assert.equal(v.y, y, `${label}.y`);
  assert.equal(v.z, z, `${label}.z`);
}

function assertShoreCenter(params, label) {
  assert.ok(params, `${label}: params`);
  assertVec3(params.shoreCenter, 2095.5, 63, 1018.5, `${label}.shoreCenter`);
}

function noWaterStop(calls) {
  return !calls.stop.some((reason) => reason === 'water_escape' || reason === 'water_escape_force' || reason === 'water_escape_fallback');
}

test('patch48 case1: feet=#9 stuck=false targetUpOne=true enters water escape; stepBack NOT called; shoreCenter=Vec3(2095.5,63,1018.5)', async () => {
  const h = makeHarness({ feetType: 9 });
  await h.emit(obstructedInfo({
    stuck: false,
    targetUpOne: true,
    nextPoint: new Vec3(2095.5, 63, 1018.5),
    deltaY: 1,
    horizontalDelta: 1,
  }));

  assert.equal(h.calls.findDryShore.length, 1);
  assert.equal(h.calls.findDryShore[0].bot, h.bot);
  assert.equal(h.calls.attemptJumpOutOfWater.length, 1);
  assertShoreCenter(h.calls.attemptJumpOutOfWater[0].params, 'attempt');
  assert.equal(h.calls.stepBack.length, 0);
  assert.ok(h.calls.stop.includes('water_escape'));
});

test('patch48 case2: feet=#8 stuck=false targetUpOne=true enters water escape; stepBack NOT called; same shoreCenter', async () => {
  const h = makeHarness({ feetType: 8 });
  await h.emit(obstructedInfo({ stuck: false, targetUpOne: true }));

  assert.equal(h.calls.findDryShore.length, 1);
  assert.equal(h.calls.attemptJumpOutOfWater.length, 1);
  assertShoreCenter(h.calls.attemptJumpOutOfWater[0].params, 'attempt');
  assert.equal(h.calls.stepBack.length, 0);
});

test('patch48 case3: findDryShore ok=false reason=no_dry_shore -> attemptJumpOutOfWater(shoreCenter=null); honest no_dry_shore', async () => {
  const h = makeHarness({
    feetType: 9,
    shoreRes: { ok: false, reason: 'no_dry_shore', data: undefined },
    attemptRes: { ok: false, reason: 'no_dry_shore', data: null },
  });
  await h.emit(obstructedInfo({ stuck: false, targetUpOne: true }));

  assert.equal(h.calls.findDryShore.length, 1);
  assert.equal(h.calls.attemptJumpOutOfWater.length, 1);
  assert.equal(h.calls.attemptJumpOutOfWater[0].params.shoreCenter, null);
  assert.ok(h.calls.logs.some((m) => m.includes('берег не найден')), h.calls.logs.join('\n'));
  assert.ok(h.calls.logs.some((m) => m.includes('no_dry_shore')), h.calls.logs.join('\n'));
  assert.equal(h.calls.stepBack.length, 0);
});

test('patch48 case4: feet=#9 stuck=false targetUpOne=false -> no findDryShore, no attempt, no stepBack; obstructedEscape=null', async () => {
  const h = makeHarness({ feetType: 9, obstructedEscape: 'old-key' });
  await h.emit(obstructedInfo({ stuck: false, targetUpOne: false }));

  assert.equal(h.calls.findDryShore.length, 0);
  assert.equal(h.calls.attemptJumpOutOfWater.length, 0);
  assert.equal(h.calls.stepBack.length, 0);
  assert.equal(h.sandbox.obstructedEscape, null);
  assert.equal(noWaterStop(h.calls), true);
});

test('patch48 case5: feet=#12/#0 stuck=false targetUpOne=true -> no water_escape', async () => {
  for (const feetType of [12, 0]) {
    const h = makeHarness({ feetType });
    await h.emit(obstructedInfo({ stuck: false, targetUpOne: true }));

    assert.equal(h.calls.findDryShore.length, 0, `feet=${feetType} findDryShore`);
    assert.equal(h.calls.attemptJumpOutOfWater.length, 0, `feet=${feetType} attempt`);
    assert.equal(h.calls.stepBack.length, 0, `feet=${feetType} stepBack`);
    assert.equal(noWaterStop(h.calls), true, `feet=${feetType} water_escape stop`);
    assert.equal(h.sandbox.obstructedEscape, null, `feet=${feetType} obstructedEscape reset`);
  }
});

test('patch48 case6: feet=#9 stuck=true targetUpOne=false -> waterEscape called; stepBack NOT called', async () => {
  const h = makeHarness({ feetType: 9 });
  await h.emit(obstructedInfo({ stuck: true, targetUpOne: false }));

  assert.equal(h.calls.findDryShore.length, 1);
  assert.equal(h.calls.attemptJumpOutOfWater.length, 1);
  assertShoreCenter(h.calls.attemptJumpOutOfWater[0].params, 'attempt');
  assert.equal(h.calls.stepBack.length, 0);
});

test('patch48 case7: feet=#12 stuck=true targetUpOne=false -> stepBack; no findDryShore', async () => {
  const h = makeHarness({ feetType: 12 });
  await h.emit(obstructedInfo({ stuck: true, targetUpOne: false }));

  assert.equal(h.calls.stepBack.length, 1);
  assert.equal(h.calls.stepBack[0].bot, h.bot);
  assert.equal(h.calls.stepBack[0].ms, 250);
  assert.equal(h.calls.findDryShore.length, 0);
  assert.equal(h.calls.attemptJumpOutOfWater.length, 0);
  assert.equal(noWaterStop(h.calls), true);
});

test('patch48 case8: feet=#0 stuck=true targetUpOne=true -> no waterEscape; stepBack only for non-water stuck', async () => {
  const h = makeHarness({ feetType: 0 });
  await h.emit(obstructedInfo({ stuck: true, targetUpOne: true }));

  assert.equal(h.calls.findDryShore.length, 0);
  assert.equal(h.calls.attemptJumpOutOfWater.length, 0);
  assert.equal(noWaterStop(h.calls), true);
  assert.equal(h.calls.stepBack.length, 1, 'non-water stuck uses stepBack');
});

test('patch48 case9: obstructedEscape resets only when trigger false; remains when trigger true', async () => {
  const pos = new Vec3(2095.5, 62, 1017.5);
  const key = stuckKeyFor(pos);

  const resetHarness = makeHarness({ feetType: 9, obstructedEscape: key });
  await resetHarness.emit(obstructedInfo({ stuck: false, targetUpOne: false }));
  assert.equal(resetHarness.sandbox.obstructedEscape, null, 'trigger=false resets');

  const resetNonWater = makeHarness({ feetType: 12, obstructedEscape: key });
  await resetNonWater.emit(obstructedInfo({ stuck: false, targetUpOne: true }));
  assert.equal(resetNonWater.sandbox.obstructedEscape, null, 'stuck=false + !water trigger=false resets');

  // trigger=true would short-circuit on repeated key as trapped_no_exit, so use
  // a fresh key value that differs from current stuckKey; cases1/6 prove setting.
  const keepHarness = makeHarness({ feetType: 9, obstructedEscape: null });
  await keepHarness.emit(obstructedInfo({ stuck: false, targetUpOne: true }));
  assert.equal(keepHarness.sandbox.obstructedEscape, key, 'trigger=true sets key');
});

test('patch48 case10: stuck=true repeated same key -> trapped_no_exit; feetIsWater honest; no kick', async () => {
  const pos = new Vec3(2095.5, 62, 1017.5);
  const key = stuckKeyFor(pos);
  const h = makeHarness({ feetType: 9, obstructedEscape: key });
  await h.emit(obstructedInfo({ stuck: true, targetUpOne: false }));

  assert.ok(h.calls.stop.includes('trapped_no_exit'));
  assert.equal(h.calls.findDryShore.length, 0, 'repeated same key returns before findDryShore');
  assert.equal(h.calls.attemptJumpOutOfWater.length, 0);
  assert.equal(h.calls.stepBack.length, 0);
  assert.equal(h.sandbox.obstructedEscape, key);
  assert.equal(h.sandbox.autoGoal, null);
  assert.equal(h.sandbox.navTarget, null);
  assert.deepEqual(Array.from(h.sandbox.navRoute), []);
  assert.ok(h.calls.chat.some((m) => m.includes('Застрял в воде')), h.calls.chat.join('\n'));
  assert.ok(
    h.calls.logs.some((m) => m.includes('trapped_no_exit') && m.includes('вода в ногах') && m.includes('feet #9')),
    h.calls.logs.join('\n')
  );
  assert.ok(!h.calls.chat.some((m) => m.includes('kicked')));
  assert.ok(!h.calls.logs.some((m) => m.includes('kicked')));
  assert.equal(h.calls.kicked.length, 0);
});

test('patch48 reentrancy: async water escape in progress + another stuck=false + water + targetUpOne=true -> no recursive findDryShore/attempt', async () => {
  const pos = new Vec3(2095.5, 62, 1017.5);
  const key = stuckKeyFor(pos);
  const h = makeHarness({ feetType: 9 });
  let attemptCalls = 0;
  let resolveFirst;
  h.sandbox.skillMovement.attemptJumpOutOfWater = (botArg, params) => {
    attemptCalls++;
    h.calls.attemptJumpOutOfWater.push({ bot: botArg, params });
    return new Promise((resolve) => { resolveFirst = resolve; });
  };

  h.bot.navigate.emit('obstructed', obstructedInfo({ stuck: false, targetUpOne: true }));
  await flushMicrotasks();
  assert.equal(attemptCalls, 1);
  assert.equal(h.calls.findDryShore.length, 1);

  h.bot.navigate.emit('obstructed', obstructedInfo({ stuck: false, targetUpOne: true }));
  await flushMicrotasks();
  assert.equal(attemptCalls, 1, 'no recursive attemptJumpOutOfWater');
  assert.equal(h.calls.findDryShore.length, 1, 'no recursive findDryShore');
  assert.ok(h.calls.stop.includes('trapped_no_exit'));
  assert.equal(h.sandbox.obstructedEscape, key);
  assert.ok(h.calls.chat.some((m) => m.includes('Застрял в воде')), h.calls.chat.join('\n'));
  assert.equal(h.calls.kicked.length, 0);

  resolveFirst({ ok: true, reason: null, data: null });
  await flushAsync();
  assert.equal(attemptCalls, 1);
});

test('patch48 case11a: attemptJumpOutOfWater ok=true -> goTo(shoreCenter, {}, obstructed_escape_water)', async () => {
  const h = makeHarness({ feetType: 9, attemptRes: { ok: true, reason: null, data: null } });
  await h.emit(obstructedInfo({ stuck: false, targetUpOne: true }));

  const shoreGo = h.calls.goTo.filter((c) => c.reason === 'obstructed_escape_water');
  assert.equal(shoreGo.length, 1);
  assertVec3(shoreGo[0].point, 2095.5, 63, 1018.5, 'goTo point');
  assert.equal(shoreGo[0].point, h.calls.attemptJumpOutOfWater[0].params.shoreCenter);
  assert.equal(Object.keys(shoreGo[0].options).length, 0);
  assert.equal(h.calls.goTo.some((c) => c.reason === 'obstructed_escape'), false);
  assert.equal(h.sandbox.navTarget, null);
  assert.ok(h.calls.logs.some((m) => m.includes('вышел из воды, иду к берегу')), h.calls.logs.join('\n'));
});

test('patch48 case11b: attemptJumpOutOfWater ok=false -> honest obstructed_escape fallback, not obstructed_escape_water', async () => {
  const originalTarget = new Vec3(2096, 63, 1019);
  const h = makeHarness({
    feetType: 9,
    navTarget: originalTarget,
    attemptRes: { ok: false, reason: 'water_escape_failed', data: null },
  });
  await h.emit(obstructedInfo({ stuck: false, targetUpOne: true }));

  const fallback = h.calls.goTo.filter((c) => c.reason === 'obstructed_escape');
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].point, originalTarget);
  assert.equal(Object.keys(fallback[0].options).length, 0);
  assert.equal(h.calls.goTo.some((c) => c.reason === 'obstructed_escape_water'), false);
  assert.equal(h.sandbox.navTarget, null);
  assert.ok(h.calls.logs.some((m) => m.includes('не удалось выбраться из воды') && m.includes('water_escape_failed')), h.calls.logs.join('\n'));
});

test('patch48 case11c: no_dry_shore attemptJumpOutOfWater(shoreCenter=null); honest reason; no obstructed_escape_water', async () => {
  const h = makeHarness({
    feetType: 9,
    shoreRes: { ok: false, reason: 'no_dry_shore', data: undefined },
    attemptRes: { ok: false, reason: 'no_dry_shore', data: null },
  });
  await h.emit(obstructedInfo({ stuck: false, targetUpOne: true }));

  assert.equal(h.calls.attemptJumpOutOfWater.length, 1);
  assert.equal(h.calls.attemptJumpOutOfWater[0].params.shoreCenter, null);
  assert.equal(h.calls.goTo.some((c) => c.reason === 'obstructed_escape_water'), false);
  assert.ok(h.calls.logs.some((m) => m.includes('no_dry_shore')), h.calls.logs.join('\n'));
});

test('patch48: patch46 + patch47 test files remain present for separate regression runs', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'tests', 'patch46-water-feet.test.js')));
  assert.ok(fs.existsSync(path.join(ROOT, 'tests', 'patch47-find-dry-shore-plus-one.test.js')));
});
