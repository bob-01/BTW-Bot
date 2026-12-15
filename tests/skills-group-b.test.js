'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('../node_modules/vec3');
const { doorGeometry, sideOfDoor } = require('../door-controller');
const skillMovement = require('../skills/movement');
const skillForage = require('../skills/forage');
const skillSurvival = require('../skills/survival');
const skillNavThreat = require('../skills/nav-threat');

const DOOR = { position: new Vec3(706, 65, -2648) };
const HOME = new Vec3(704, 65, -2651);
const OUTSIDE = new Vec3(706.5, 65, -2645.5);
const INSIDE = new Vec3(706.5, 65, -2649.5);

function contract(result) {
  assert.equal(typeof result, 'object');
  assert.equal(typeof result.ok, 'boolean');
  if (result.ok === false) assert.equal(typeof result.reason, 'string');
  if (result.ok === true) assert.equal(typeof result.data, 'object');
  return result;
}

// Та же траншея 1×1 по X=706, что и в tests/forage.test.js: ось прохода — Z.
function trenchBot(position) {
  return {
    entity: { position: position.clone() },
    blockAt(p) {
      if (p.x === 705 || p.x === 707) return { type: 1, boundingBox: 'block' };
      if (p.x === 706 && p.z >= -2649 && p.z <= -2645) return { type: 0, boundingBox: 'empty' };
      return { type: 1, boundingBox: 'block' };
    },
  };
}

test('контракт { ok, reason?, data? } у всех функций Группы B', async () => {
  contract(skillMovement.goTo(null, null));
  contract(skillMovement.passDoor(null, null, 'in'));
  contract(skillMovement.stepBack(null, 100));
  contract(skillForage.findNearestLoot(null, 10));
  contract(await skillForage.collectLootOnce(null, 10));

  const bot = trenchBot(INSIDE);
  contract(skillMovement.goTo(bot, HOME, { navigateToOriginal: () => {} }));
  contract(skillMovement.stepBack(bot, 100, { setTimeout: (fn) => fn() }));
  contract(skillForage.findNearestLoot(bot, 10, { center: HOME }));
});

test('goTo: переход через границу укрытия — осевой проход, затем одна исходная навигация', () => {
  const bot = trenchBot(INSIDE);
  // Подменённая навигация не должна вызываться повторно внутри модуля.
  bot.navigate = { to: () => { throw new Error('вызвана подменённая navigate.to'); } };

  const order = [];
  const navigated = [];
  const transitTargets = [];
  let transitDone = null;
  const result = contract(skillMovement.goTo(bot, OUTSIDE, {
    navigateToOriginal: (p, params) => {
      order.push('navigate');
      navigated.push({ p, params });
    },
    getSafePoint: () => HOME,
    getDoor: () => DOOR,
    doorGeometry,
    sideOfDoor,
    runDoorTransit: (target, done) => {
      order.push('transit');
      transitTargets.push(target);
      transitDone = done;
    },
  }));

  assert.equal(result.ok, true);
  assert.equal(result.data.path, 'door');
  assert.equal(result.data.fromSide, 'inside');
  assert.equal(result.data.toSide, 'outside');
  assert.equal(result.data.axis, 'z');
  assert.deepEqual(order, ['transit']);
  assert.equal(transitTargets.length, 1);
  assert.equal(transitTargets[0].z, OUTSIDE.z);
  assert.equal(typeof transitDone, 'function');

  transitDone(); // пересечение плоскости двери
  assert.deepEqual(order, ['transit', 'navigate']);
  assert.equal(navigated.length, 1);
  assert.equal(navigated[0].p.x, OUTSIDE.x);
  assert.equal(navigated[0].p.z, OUTSIDE.z);
});

test('goTo: в пределах одной стороны идёт исходная навигация без прохода двери', () => {
  const bot = trenchBot(INSIDE);
  const order = [];
  const result = contract(skillMovement.goTo(bot, new Vec3(700, 65, -2650), {
    navigateToOriginal: () => { order.push('navigate'); },
    getSafePoint: () => HOME,
    getDoor: () => DOOR,
    doorGeometry,
    sideOfDoor,
    runDoorTransit: () => { order.push('transit'); },
  }));
  assert.equal(result.ok, true);
  assert.equal(result.data.path, 'direct');
  assert.equal(result.data.side, 'inside');
  assert.deepEqual(order, ['navigate']);
});

test('goTo: цель из navBlacklist не запускает навигацию и проход двери', () => {
  const bot = trenchBot(INSIDE);
  let calls = 0;
  const result = contract(skillMovement.goTo(bot, OUTSIDE, {
    navigateToOriginal: () => { calls++; },
    isNavGoalBlocked: (p) => p.z === OUTSIDE.z,
    getSafePoint: () => HOME,
    getDoor: () => DOOR,
    runDoorTransit: () => { calls++; },
  }));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'цель в navBlacklist');
  assert.equal(calls, 0);
});

test('passDoor: наличие двери, сторона по плоскости и запуск runDoorTransit через deps', () => {
  const deps = {
    safePoint: HOME,
    getDoor: () => DOOR,
    doorGeometry,
    sideOfDoor,
    runDoorTransit: (target, done) => { deps.last = { target, done }; },
  };
  const fromInside = contract(skillMovement.passDoor(trenchBot(INSIDE), DOOR.position, 'out', deps));
  assert.equal(fromInside.ok, true);
  assert.equal(fromInside.data.started, true);
  assert.equal(fromInside.data.fromSide, 'inside');
  assert.equal(fromInside.data.toSide, 'outside');
  assert.equal(deps.last.target.z, OUTSIDE.z);
  assert.equal(typeof deps.last.done, 'function');

  const alreadyOut = contract(skillMovement.passDoor(trenchBot(OUTSIDE), DOOR.position, 'out', deps));
  assert.equal(alreadyOut.ok, true);
  assert.equal(alreadyOut.data.skipped, true);
  assert.equal(deps.last.target.z, OUTSIDE.z, 'повторного transit не было');

  const noDoor = contract(skillMovement.passDoor(trenchBot(INSIDE), DOOR.position, 'out', {
    safePoint: HOME, getDoor: () => null,
  }));
  assert.equal(noDoor.ok, false);
  assert.equal(noDoor.reason, 'дверь не найдена');

  const badDirection = contract(skillMovement.passDoor(trenchBot(INSIDE), DOOR.position, 'sideways', deps));
  assert.equal(badDirection.ok, false);
  assert.equal(badDirection.reason, 'неверное направление прохода');
});

test('stepBack: отход на один шаг только control back, без jump и forward', () => {
  const calls = [];
  const timers = [];
  const bot = {
    entity: { position: new Vec3(0, 0, 0) },
    setControlState: (control, value) => { calls.push([control, value]); },
  };
  const result = contract(skillMovement.stepBack(bot, 250, {
    setTimeout: (fn, ms) => { timers.push(ms); fn(); },
  }));
  assert.equal(result.ok, true);
  assert.equal(result.data.control, 'back');
  assert.equal(result.data.jump, false);
  assert.equal(result.data.ms, 250);
  assert.deepEqual(calls, [['back', true], ['back', false]]);
  assert.deepEqual(timers, [250]);
  assert.equal(calls.some(([control]) => control === 'jump' || control === 'forward'), false);
});

test('findNearestLoot: заблокированные и дальные EntityItem пропускаются', () => {
  const home = new Vec3(0, 0, 0);
  const bot = {
    entity: { position: new Vec3(0, 0, 0) },
    entities: {
      1: { id: 1, objectType: 'itemStack', position: new Vec3(2, 0, 0) },
      2: { id: 2, objectType: 'itemStack', position: new Vec3(3, 0, 0) }, // в ignore
      3: { id: 3, objectType: 'itemStack', position: new Vec3(1, 0, 0) }, // в navBlacklist
      4: { id: 4, objectType: 'itemStack', position: new Vec3(40, 0, 0) }, // вне радиуса
      5: { id: 5, objectType: 2, position: new Vec3(0.5, 0, 0) }, // не 'itemStack'
    },
  };
  const ignore = new Map([[2, Date.now() + 60000]]);
  const result = contract(skillForage.findNearestLoot(bot, 10, {
    center: home,
    ignore,
    isNavGoalBlocked: (point) => point.x === 1 && point.z === 0,
  }));
  assert.equal(result.ok, true);
  assert.equal(result.data.entity.id, 1);
  assert.equal(result.data.dist, 2);
  assert.equal(result.data.point.x, 2);
  assert.equal(ignore.get(2) > Date.now(), true);
});

test('findNearestLoot: отказ при выходе лута за радиус от дома, даже если он рядом с ботом', () => {
  const bot = {
    entity: { position: new Vec3(40, 0, 0) },
    entities: { 9: { id: 9, objectType: 'itemStack', position: new Vec3(45, 0, 0) } },
  };
  const result = contract(skillForage.findNearestLoot(bot, 10, { center: new Vec3(0, 0, 0) }));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'лут в радиусе не найден');
  assert.equal(result.data.scanned, 1);
  assert.equal(result.data.radius, 10);
});

test('findNearestLoot: isSafe пропускает дроп в 3 бл. от моба и берёт в 9 бл.', () => {
  // Тот же isSafe, что передаёт lootDeps в index.js: пересчёт на вызов через
  // skillSurvival.isHostileMob (неизвестный ID = hostile).
  const isHostileMob = (e) => skillSurvival.isHostileMob(e, {
    hostiles: new Set([50]), passives: new Set(),
    hostileNames: new Set(), passiveNames: new Set(),
  });
  const bot = {
    entity: { position: new Vec3(0, 0, 0) },
    entities: {
      1: { id: 1, type: 'mob', mobTypeId: 50, position: new Vec3(0, 0, 0) },
      2: { id: 2, objectType: 'itemStack', position: new Vec3(3, 0, 0) }, // рядом с мобом
      3: { id: 3, objectType: 'itemStack', position: new Vec3(9, 0, 0) }, // дальше 8 бл.
    },
  };
  const isSafe = (e) => {
    const r = skillNavThreat.isLootSafe(bot, e, { isHostileMob });
    return !!(r.ok && r.data.safe);
  };
  assert.equal(isSafe(bot.entities[2]), false, 'дроп в 3 бл. от врага опасен');
  assert.equal(isSafe(bot.entities[3]), true, 'дроп в 9 бл. безопасен');

  const result = contract(skillForage.findNearestLoot(bot, 12, {
    center: new Vec3(0, 0, 0), isSafe,
  }));
  assert.equal(result.ok, true);
  assert.equal(result.data.entity.id, 3, 'ближний дроп у моба должен быть пропущен');
});

test('collectLootOnce: успех — goTo затем ожидание подбора', async () => {
  const home = new Vec3(0, 0, 0);
  const e = { id: 7, objectType: 'itemStack', position: new Vec3(2, 0, 0) };
  const bot = trenchBot(home);
  bot.entities = { 7: e };
  const order = [];
  const result = contract(await skillForage.collectLootOnce(bot, 10, {
    center: home,
    navigateToOriginal: (point) => {
      order.push('goTo');
      assert.equal(point.x, 2);
      assert.equal(point.z, 0);
    },
    waitFor: (predicate, ms) => {
      order.push(`wait:${ms}`);
      delete bot.entities[7];
      return Promise.resolve(predicate());
    },
  }));
  assert.equal(result.ok, true);
  assert.equal(result.data.pickedUp, true);
  assert.equal(result.data.entity.id, 7);
  assert.deepEqual(order, ['goTo', 'wait:15000']);
});

test('collectLootOnce: неудача заносит цель в navBlacklist 45 с и forageIgnore 60 с', async () => {
  const home = new Vec3(0, 0, 0);
  const bot = trenchBot(home);
  bot.entities = { 8: { id: 8, objectType: 'itemStack', position: new Vec3(3, 0, 0) } };
  const navBlacklist = new Map();
  const ignore = new Map();
  const before = Date.now();
  const result = contract(await skillForage.collectLootOnce(bot, 10, {
    center: home,
    key: 'loot',
    navBlacklist,
    ignore,
    navigateToOriginal: () => {},
    waitFor: () => Promise.resolve(false),
  }));
  assert.equal(result.ok, false);
  assert.equal(result.data.stage, 'pickup');
  assert.equal(result.data.navTtl, 45000);
  assert.equal(result.data.ignoreTtl, 60000);
  assert.equal(navBlacklist.get('loot:3,0,0') > before + 44000, true);
  assert.equal(ignore.get(8) > before + 59000, true);
});
