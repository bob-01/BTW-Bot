'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('../node_modules/vec3');
const {
  createDoorTransit,
  doorGeometry,
  doorCrossState,
  sideOfDoor,
} = require('../door-controller');
const skillDoorClose = require('../skills/door-close');

const DOOR = { position: new Vec3(2081, 68, 1048) };
const SAFE = new Vec3(2078, 69, 1048);
const WEST5 = new Vec3(2076.5, 68, 1048.5);
const EAST5 = new Vec3(2086.5, 68, 1048.5);
const CENTER_Y = 68;
const DOOR_CENTER_X = 2081.5;
const DOOR_CENTER_Z = 1048.5;

function distXZ(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function axisXTrenchBot(position) {
  return {
    entity: {
      position: position.clone(),
      onGround: true,
    },
    blockAt(p) {
      if (p.z === 1047 || p.z === 1049) return { type: 1, boundingBox: 'block' };
      if (p.z === 1048 && p.x >= 2078 && p.x <= 2085) {
        return { type: 0, boundingBox: 'empty' };
      }
      return { type: 1, boundingBox: 'block' };
    },
    lookAt: async () => {},
    setControlState: () => {},
    clearControlStates: () => {},
    navigate: { stop: () => {} },
    onGround: true,
    yaw: 0,
  };
}

async function flush() {
  for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r));
}

function statefulDeps(bot, overrides) {
  const state = {
    assumedOpen: false,
    openedByUs: false,
    closeSentAt: 0,
    pending: false,
    transitActive: false,
    crossedFlag: false,
    entering: false,
    fakeNow: 1_000_000,
  };
  const clicks = [];
  const logs = [];

  const deps = {};

  deps.doorClick = (intent) => {
    if (intent === 'open' && state.assumedOpen === true) return true;
    if (intent === 'close' && state.assumedOpen === false) return true;
    clicks.push({ intent });
    if (intent === 'open') {
      state.assumedOpen = true;
      state.openedByUs = true;
    }
    if (intent === 'close') {
      state.assumedOpen = false;
      // openedByUs сбросит markDoorClosedByUs при успехе closeDoorWhenClear
    }
    return null; // BTW meta не пришла
  };

  deps.ensureDoorOpen = async () => {
    if (!bot.entity || distXZ(bot.entity.position, DOOR.position) > 2.2) return false;
    if (state.assumedOpen) return true;
    deps.doorClick('open');
    return true;
  };

  deps.ensureDoorClosed = async () => {
    deps.doorClick('close');
    return true; // закрытие подтверждено по нашей модели
  };

  // waitFor для транзита
  deps.waitFor = async (pred) => !!pred();

  // waitFor для closeDoorWhenClear (отдельное имя в структуре, но closeDoorWhenClear читает deps.waitFor)
  deps.closeWaitFor = async (pred) => {
    if (pred()) return true;
    // отодвинуть бота на 2 блока от двери по текущей стороне от центра
    const side = bot.entity.position.x < DOOR_CENTER_X ? -1 : 1;
    bot.entity.position = new Vec3(DOOR_CENTER_X + side * 3.0, CENTER_Y, DOOR_CENTER_Z);
    return !!pred();
  };

  deps.navigateToOriginal = (point, params) => {
    bot.entity.position = new Vec3(point.x, point.y, point.z);
    if (params && params.onArrived) params.onArrived();
  };

  deps.drive = async (pt) => {
    bot.entity.position = new Vec3(pt.x, pt.y, pt.z);
    return true;
  };

  deps.closeDoorWhenClear = (reason, extra) => skillDoorClose.closeDoorWhenClear(reason, Object.assign({
    bot,
    getDoor: () => DOOR,
    isTransitActive: () => state.transitActive,
    isDoorAlreadyOpen: () => state.assumedOpen,
    getDoorOpenedByUs: () => state.openedByUs,
    getDoorAssumedOpenByKey: () => state.assumedOpen,
    ensureDoorClosed: deps.ensureDoorClosed,
    markDoorClosedByUs: () => { state.assumedOpen = false; state.openedByUs = false; },
    setPending: (v) => { state.pending = !!v; },
    getLastCloseSentAt: () => state.closeSentAt,
    setLastCloseSentAt: (v) => { state.closeSentAt = v; },
    now: () => state.fakeNow,
    waitFor: deps.closeWaitFor,
    stepBack: () => ({ ok: true, data: { moved: true } }),
    log: (m) => logs.push(String(m)),
  }, extra || {}));

  // Прочие deps для createDoorTransit
  deps.bot = bot;
  deps.getDoor = () => DOOR;
  deps.getSafePoint = () => SAFE.clone();
  deps.stop = () => {};
  deps.clearControls = () => {};
  deps.setActive = (v) => { state.transitActive = !!v; };
  deps.setCrossed = (v) => { state.crossedFlag = !!v; };
  deps.setEntering = (v) => { state.entering = !!v; };
  deps.markDoorClosePending = () => { state.pending = true; };
  deps.rememberOpenMeta = () => {};
  deps.onFailed = () => {};
  deps.isDoorAlreadyOpen = () => state.assumedOpen;
  deps.isDoorAssumedOpen = () => state.assumedOpen;
  deps.sleep = async () => {};
  deps.alignAxis = async () => true;
  deps.lookAt = async () => {};
  deps.jumpPulse = () => {};
  deps.stepBack = () => ({ ok: true });
  deps.log = (m) => logs.push(String(m));

  if (overrides && typeof overrides === 'object') {
    Object.assign(deps, overrides);
  }

  return { deps, state, clicks, logs };
}

test('door-transit 5+5: WEST5(2076.5)->EAST5(2086.5), закрытая дверь — 1 open, 1 close, трекер сброшен', async () => {
  const bot = axisXTrenchBot(WEST5.clone());
  const { deps, state, clicks, logs } = statefulDeps(bot);

  const geom = doorGeometry(bot, DOOR, SAFE);
  assert.equal(geom.axis, 'x', 'fixture: axis must be x');

  let done = false;
  const run = createDoorTransit(deps);
  run(EAST5.clone(), () => { done = true; });
  await flush();

  assert.equal(done, true, `transit should complete; logs=${JSON.stringify(logs)}`);
  assert.equal(clicks.filter((c) => c.intent === 'open').length, 1, `open clicks=${JSON.stringify(clicks)}`);
  assert.equal(clicks.filter((c) => c.intent === 'close').length, 1, `close clicks=${JSON.stringify(clicks)}`);
  assert.deepEqual(clicks.map((c) => c.intent), ['open', 'close']);
  assert.equal(state.assumedOpen, false);
  assert.equal(state.openedByUs, false);
  assert.equal(state.pending, false);

  const geom2 = doorGeometry(bot, DOOR, SAFE);
  assert.equal(sideOfDoor(bot.entity.position, DOOR, SAFE, geom2), 'outside');
  // Контроллер доводит до farSide (staging за дверью), а не до произвольной цели.
  // Для axis=X farSide(outside)=2083.5 — это корректная сторона, за плоскостью двери.
  assert.ok(bot.entity.position.x > DOOR_CENTER_X + 1.5,
    `bot should be on east side past door plane, got x=${bot.entity.position.x}`);
  assert.equal(bot.entity.position.x, geom2.outside.x);
  assert.equal(bot.entity.position.z, geom2.outside.z);
});

test('door-transit 5+5: обратно EAST5(2086.5)->WEST5(2076.5), дверь закрыта после теста 1 — 1 open, 1 close', async () => {
  const bot = axisXTrenchBot(EAST5.clone());
  const { deps, state, clicks, logs } = statefulDeps(bot);
  // стартовое состояние: assumedOpen=false/openedByUs=false (как после теста 1)
  state.assumedOpen = false;
  state.openedByUs = false;

  let done = false;
  const run = createDoorTransit(deps);
  run(WEST5.clone(), () => { done = true; });
  await flush();

  assert.equal(done, true, `transit should complete; logs=${JSON.stringify(logs)}`);
  assert.deepEqual(clicks.map((c) => c.intent), ['open', 'close']);
  assert.equal(state.assumedOpen, false);
  assert.equal(state.openedByUs, false);
  assert.equal(state.pending, false);

  const geom = doorGeometry(bot, DOOR, SAFE);
  assert.equal(sideOfDoor(bot.entity.position, DOOR, SAFE, geom), 'inside');
  // Контроллер доводит до farSide (staging за дверью), а не до произвольной цели.
  // Для axis=X farSide(inside)=2079.5 — это корректная сторона, за плоскостью двери.
  assert.ok(bot.entity.position.x < DOOR_CENTER_X - 1.5,
    `bot should be on west side past door plane, got x=${bot.entity.position.x}`);
  assert.equal(bot.entity.position.x, geom.inside.x);
  assert.equal(bot.entity.position.z, geom.inside.z);
});

test('door-close 5+5: stale meta=closed (isDoorAlreadyOpen=false), но assumedOpen/openedByUs=true — Rule 4 закрывает по трекеру', async () => {
  const bot = axisXTrenchBot(EAST5.clone());
  const state = {
    assumedOpen: true,
    openedByUs: true,
    pending: true,
    closeSentAt: 0,
    fakeNow: 1000000,
  };
  const clicks = [];
  const logs = [];

  const r = await skillDoorClose.closeDoorWhenClear('crossed', {
    bot,
    door: DOOR,
    isTransitActive: () => false,
    isDoorAlreadyOpen: () => false, // stale meta closed
    getDoorOpenedByUs: () => state.openedByUs,
    getDoorAssumedOpenByKey: () => state.assumedOpen,
    ensureDoorClosed: async () => { clicks.push('close'); state.assumedOpen = false; return true; },
    markDoorClosedByUs: () => { state.assumedOpen = false; state.openedByUs = false; },
    setPending: (v) => { state.pending = !!v; },
    getLastCloseSentAt: () => state.closeSentAt,
    setLastCloseSentAt: (v) => { state.closeSentAt = v; },
    now: () => state.fakeNow,
    waitFor: async (pred) => !!pred(),
    stepBack: () => ({ ok: true }),
    hasCrossed: () => true,
    log: (m) => logs.push(String(m)),
  });

  assert.equal(r.ok, true);
  assert.equal(r.data.closed, true);
  assert.deepEqual(clicks, ['close']);
  assert.equal(state.assumedOpen, false);
  assert.equal(state.openedByUs, false);
  assert.equal(state.pending, false);
});

test('doorClick guard: assumedOpen=true при stale meta=2 — повторный open не отправляется (0 лишних кликов)', async () => {
  const bot = axisXTrenchBot(WEST5.clone());
  const { deps, state, clicks } = statefulDeps(bot);
  state.assumedOpen = true;
  state.openedByUs = true;

  const r1 = deps.doorClick('open');
  const r2 = deps.doorClick('open');

  assert.equal(r1, true);
  assert.equal(r2, true);
  assert.equal(clicks.filter((c) => c.intent === 'open').length, 0);
  assert.equal(state.assumedOpen, true);
  assert.equal(state.openedByUs, true);
});
