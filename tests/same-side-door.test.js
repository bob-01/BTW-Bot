'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('../node_modules/vec3');
const {
  doorGeometry, doorCrossState, sideOfDoor, DOOR_OPEN_REACH, CROSS_MARGIN,
} = require('../door-controller');
const skillMovement = require('../skills/movement');

const DOOR = { position: new Vec3(706, 65, -2648) };
const HOME = new Vec3(704, 65, -2651);
// watch-forageexit.log 18:25:27–18:32:49: бот в проёме, знак already inside,
// но до порога с запасом CROSS_MARGIN не дошёл (dHome ≈ 4.25).
const STUCK = new Vec3(706.4928, 65, -2647.5573);

function trenchBot(position) {
  return {
    entity: { position: position.clone() },
    blockAt(p) {
      if (p.x === 705 || p.x === 707) return { type: 1, boundingBox: 'block' };
      if (p.x === 706 && p.z >= -2649 && p.z <= -2645) {
        return { type: 0, boundingBox: 'empty' };
      }
      return { type: 1, boundingBox: 'block' };
    },
  };
}

function contract(result) {
  assert.equal(typeof result, 'object');
  assert.equal(typeof result.ok, 'boolean');
  if (result.ok === true) assert.equal(typeof result.data, 'object');
  if (result.ok === false) assert.equal(typeof result.reason, 'string');
  return result;
}

test('порог в проёме: side=inside, но crossed=false из-за запаса 0.3', () => {
  const bot = trenchBot(STUCK);
  const geom = doorGeometry(bot, DOOR, HOME);
  assert.ok(geom);

  const state = contract(doorCrossState(STUCK, DOOR, HOME, geom, true));
  assert.equal(state.ok, true);
  assert.equal(state.data.side, 'inside');
  assert.equal(state.data.entering, true);
  assert.equal(state.data.pastPlane, true);
  assert.equal(state.data.crossed, false);
  assert.equal(state.data.margin, CROSS_MARGIN);
  assert.ok(Math.abs(state.data.signedPast - 0.0573) < 1e-6);
  assert.ok(state.data.signedPast <= CROSS_MARGIN);

  const deep = doorCrossState(new Vec3(706.5, 65, -2649.5), DOOR, HOME, geom, true);
  assert.equal(deep.data.crossed, true);
  const outside = doorCrossState(new Vec3(706.5, 65, -2645.5), DOOR, HOME, geom, false);
  assert.equal(outside.data.crossed, true);
  assert.equal(doorCrossState(null, DOOR, HOME, geom, true).ok, false);
});

test('bot в проёме с same-side целью: транзит, навигация только из done', () => {
  const bot = trenchBot(STUCK);
  const geom = doorGeometry(bot, DOOR, HOME);
  const params = { key: 'forage_return' };
  const order = [];
  const transitTargets = [];
  const navigated = [];
  let transitDone = null;

  const result = contract(skillMovement.sameSideDoorRoute(bot, HOME, {
    door: DOOR,
    safePoint: HOME,
    geometry: geom,
    params,
    runDoorTransit: (target, done) => {
      order.push('transit');
      transitTargets.push(target);
      transitDone = done;
    },
    navigateToOriginal: (target, originalParams) => {
      order.push('navigate');
      navigated.push({ target, originalParams });
    },
  }));

  assert.equal(result.ok, true);
  assert.equal(result.data.path, 'door');
  assert.equal(result.data.started, true);
  assert.equal(result.data.fromSide, 'inside');
  assert.equal(result.data.toSide, 'inside');
  assert.ok(result.data.distToDoor <= DOOR_OPEN_REACH);
  assert.ok(result.data.dHome > 2.5);
  assert.equal(result.data.signedPast < CROSS_MARGIN, true);
  assert.equal(transitTargets.length, 1);
  assert.equal(transitTargets[0], HOME);
  assert.equal(typeof transitDone, 'function');
  assert.deepEqual(order, ['transit'], 'до done() навигации быть не должно');
  transitDone();
  assert.deepEqual(order, ['transit', 'navigate']);
  assert.equal(navigated.length, 1);
  assert.equal(navigated[0].target, HOME);
  assert.equal(navigated[0].originalParams, params);
});

test('same-side цель вдалеке от двери: транзит не запускается', () => {
  const bot = trenchBot(new Vec3(700, 65, -2651)); // внутри, dHome=4, door≈6.4 бл.
  const geom = doorGeometry(bot, DOOR, HOME);
  const order = [];
  const result = contract(skillMovement.sameSideDoorRoute(bot, new Vec3(698, 65, -2651), {
    door: DOOR,
    safePoint: HOME,
    geometry: geom,
    runDoorTransit: () => { order.push('transit'); },
    navigateToOriginal: () => { order.push('navigate'); },
  }));
  assert.equal(result.ok, true);
  assert.equal(result.data.path, 'direct');
  assert.equal(result.data.toSide, 'inside');
  assert.deepEqual(order, ['navigate']);
});

test('уже за порогом и внутри укрытия: повторный транзит не запускается', () => {
  const geom = doorGeometry(trenchBot(STUCK), DOOR, HOME);
  const cases = [
    { name: 'за порогом', position: new Vec3(706.5, 65, -2649.5) },
    { name: 'у home', position: new Vec3(704, 65, -2651) },
  ];
  for (const item of cases) {
    const bot = trenchBot(item.position);
    const order = [];
    const result = contract(skillMovement.sameSideDoorRoute(bot, HOME, {
      door: DOOR,
      safePoint: HOME,
      geometry: geom,
      runDoorTransit: () => { order.push('transit'); },
      navigateToOriginal: () => { order.push('navigate'); },
    }));
    assert.equal(result.ok, true, item.name);
    assert.equal(result.data.path, 'direct', item.name);
    assert.deepEqual(order, ['navigate'], item.name);
  }
});

test('автономный возврат: goTo из проёма → транзит → одна навигация в home', () => {
  // index.js:970 goTo(point, {}, key) — мимо обёртки bot.navigate.to.
  const bot = trenchBot(STUCK);
  const params = { key: 'forage_return' };
  const order = [];
  const transitTargets = [];
  const navigated = [];
  let transitDone = null;

  const result = contract(skillMovement.goTo(bot, HOME, {
    params,
    getSafePoint: () => HOME,
    getDoor: () => DOOR,
    doorGeometry,
    sideOfDoor,
    runDoorTransit: (target, done) => {
      order.push('transit');
      transitTargets.push(target);
      transitDone = done;
    },
    navigateToOriginal: (target, originalParams) => {
      order.push('navigate');
      navigated.push({ target, originalParams });
    },
  }));

  assert.equal(result.ok, true);
  assert.equal(result.data.path, 'door');
  assert.equal(result.data.side, 'inside');
  assert.equal(result.data.sameSide.started, true);
  assert.ok(result.data.sameSide.distToDoor <= DOOR_OPEN_REACH);
  assert.ok(result.data.sameSide.dHome > 2.5);
  assert.equal(transitTargets.length, 1);
  assert.equal(transitTargets[0], HOME);
  assert.equal(typeof transitDone, 'function');
  assert.deepEqual(order, ['transit']);
  transitDone();
  assert.deepEqual(order, ['transit', 'navigate']);
  assert.equal(navigated.length, 1);
  assert.equal(navigated[0].target, HOME);
  assert.equal(navigated[0].originalParams, params);
});

test('goTo: same-side цель вдалеке от двери идёт прямо и сохраняет params', () => {
  const bot = trenchBot(new Vec3(700, 65, -2651));
  const order = [];
  let gotParams = 'не вызывался';
  const result = contract(skillMovement.goTo(bot, new Vec3(698, 65, -2651), {
    getSafePoint: () => HOME,
    getDoor: () => DOOR,
    doorGeometry,
    sideOfDoor,
    runDoorTransit: () => { order.push('transit'); },
    navigateToOriginal: (target, params) => {
      order.push('navigate');
      gotParams = params;
    },
  }));
  assert.equal(result.ok, true);
  assert.equal(result.data.path, 'direct');
  assert.deepEqual(order, ['navigate']);
  assert.equal(gotParams, undefined, 'undefined не подменяется на {}');
});
