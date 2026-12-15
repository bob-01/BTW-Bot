'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Vec3 } = require('../node_modules/vec3');
const skillDoorClose = require('../skills/door-close');

const DOOR = { position: new Vec3(706, 65, -2648) };
const HOME = new Vec3(704, 65, -2651);

function contract(result) {
  assert.equal(typeof result, 'object');
  assert.equal(typeof result.ok, 'boolean');
  if (result.ok === false) assert.equal(typeof result.reason, 'string');
  if (result.ok === true) assert.equal(typeof result.data, 'object');
  return result;
}

function baseCloseDeps(overrides) {
  return Object.assign({
    bot: { entity: { position: { x: 706, y: 65, z: -2650 } } },
    door: DOOR,
    isTransitActive: () => false,
    isDoorAlreadyOpen: () => true,
    getDoorWasInitiallyClosed: () => false,
    getDoorOpenedByUs: () => false,
    ensureDoorClosed: async () => true,
    setPending: () => {},
    getLastCloseSentAt: () => 0,
    setLastCloseSentAt: () => {},
    hasCrossed: () => true,
    waitFor: async (predicate) => predicate(),
    log: () => {},
  }, overrides || {});
}

// --------------------------------------------------------------------------
// 1. source-scan index.js: поиск двери у бота при цели не около safePoint
// --------------------------------------------------------------------------
test('index.js: поиск двери у бота, когда цель не около safePoint', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const at = src.indexOf('bot.navigate.to = (point, params) =>');
  assert.notEqual(at, -1);
  const end = src.indexOf('// Телеметрия запуска навигации', at);
  assert.notEqual(end, -1);
  const fn = src.slice(at, end);

  assert.ok(!fn.includes('!point || !bot.entity || !safePoint || doorTransitActive'),
    'safePoint не должен блокировать ранний return при локальной навигации');
  assert.ok(/(?:const|let)\s+doorRef\s*=/.test(fn) &&
      fn.includes('nearHome ? safePoint : (bot.entity.position ? bot.entity.position.clone() : null)'),
    'doorRef: у укрытия safePoint, иначе позиция бота (инициализация)');
  assert.ok(fn.includes('distXZ(point, safePoint) <= 8'),
    'порог nearHome 8 блоков');
  assert.ok(fn.includes('lastDoorCenter'), 'есть кэш lastDoorCenter');
  assert.ok(fn.includes('findDoorNear(doorCenter, 5)'),
    'поиск двери радиусом 5 от doorCenter');
  assert.ok(fn.includes('doorGeometryForTransit(forageDoor, doorRef)'),
    'геометрия через doorRef');
  assert.ok(fn.includes('doorTransitRef = doorRef'),
    'doorTransitRef фиксируется на проход');
  assert.ok(fn.includes('sideOfDoor(bot.entity.position, forageDoor, doorRef, geom)'),
    'fromSide вычисляется через doorRef');
  assert.ok(fn.includes('sideOfDoor(point, forageDoor, doorRef, geom)'),
    'toSide вычисляется через doorRef');
  assert.ok(fn.includes('safePoint: doorRef'), 'runDoorTransit получает doorRef');
});

// --------------------------------------------------------------------------
// 2. закрыта → открыли мы → пересекли (dist>1.2) → закрываем 1 раз
// --------------------------------------------------------------------------
test('door-restore: закрыта до бота, открыли мы, пересекли → закрываем 1 раз', async () => {
  let closed = 0;
  let pending = null;
  const deps = baseCloseDeps({
    isDoorAlreadyOpen: () => true,
    getDoorWasInitiallyClosed: () => true,
    getDoorOpenedByUs: () => true,
    getDoorAssumedOpenByKey: () => true,
    ensureDoorClosed: async () => { closed++; return true; },
    setPending: (v) => { pending = v; },
  });
  const r = contract(await skillDoorClose.closeDoorWhenClear('crossed', deps));
  assert.equal(r.ok, true);
  assert.equal(r.data.closed, true);
  assert.equal(closed, 1);
  assert.equal(pending, false);
});

// --------------------------------------------------------------------------
// 3. закрыта, но не мы открывали → не закрываем
// --------------------------------------------------------------------------
test('door-restore: закрыта, но не мы открывали → не закрываем после прохода', async () => {
  let closed = 0;
  const deps = baseCloseDeps({
    isDoorAlreadyOpen: () => true,
    getDoorWasInitiallyClosed: () => true,
    getDoorOpenedByUs: () => false,
    ensureDoorClosed: async () => { closed++; return true; },
  });
  const r = contract(await skillDoorClose.closeDoorWhenClear('crossed', deps));
  assert.equal(r.ok, true);
  assert.equal(r.data.skipped, true);
  assert.equal(closed, 0);
});

// --------------------------------------------------------------------------
// 4. открыта до бота → не закрываем
// --------------------------------------------------------------------------
test('door-restore: открыта до бота, не мы открывали → не закрываем после прохода', async () => {
  let closed = 0;
  const deps = baseCloseDeps({
    isDoorAlreadyOpen: () => true,
    getDoorWasInitiallyClosed: () => false,
    getDoorOpenedByUs: () => false,
    ensureDoorClosed: async () => { closed++; return true; },
  });
  const r = contract(await skillDoorClose.closeDoorWhenClear('crossed', deps));
  assert.equal(r.ok, true);
  assert.equal(r.data.skipped, true);
  assert.equal(closed, 0);
});

// --------------------------------------------------------------------------
// 5. бот в проёме (dist<=1.2) → pending, клик не отправлен
// --------------------------------------------------------------------------
test('door-restore: бот в проёме (перешёл, но dist<=1.2) → закрытие отложено, клик не отправлен', async () => {
  let closed = 0;
  let pending = null;
  const deps = baseCloseDeps({
    isDoorAlreadyOpen: () => true,
    getDoorWasInitiallyClosed: () => true,
    getDoorOpenedByUs: () => true,
    getDoorAssumedOpenByKey: () => true,
    hasCrossed: () => true,
    waitFor: async () => false,
    stepBack: () => { return { ok: true, data: { control: 'back' } }; },
    ensureDoorClosed: async () => { closed++; return true; },
    setPending: (v) => { pending = v; },
  });
  const r = contract(await skillDoorClose.closeDoorWhenClear('crossed', deps));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'не отошёл');
  assert.equal(r.data.pending, true);
  assert.equal(closed, 0);
  assert.equal(pending, true);
});

// --------------------------------------------------------------------------
// 6. уже закрыта (не мы) → пропуск
// --------------------------------------------------------------------------
test('door-restore: уже закрыта, не мы открывали → пропуск без клика', async () => {
  let closed = 0;
  const deps = baseCloseDeps({
    isDoorAlreadyOpen: () => false,
    getDoorWasInitiallyClosed: () => false,
    getDoorOpenedByUs: () => false,
    ensureDoorClosed: async () => { closed++; return true; },
  });
  const r = contract(await skillDoorClose.closeDoorWhenClear('crossed', deps));
  assert.equal(r.ok, true);
  assert.equal(r.data.skipped, true);
  assert.equal(closed, 0);
});

// --------------------------------------------------------------------------
// 7. source-scan: blockUpdate принимает верхнюю половину двери (y === d.y || y === d.y+1)
// --------------------------------------------------------------------------
test('index.js: blockUpdate принимает обновления нижней и верхней половины двери', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const at = src.indexOf("bot.on('blockUpdate'");
  assert.notEqual(at, -1, 'blockUpdate handler должен существовать');
  const end = src.indexOf("const doorClick", at);
  assert.notEqual(end, -1);
  const handler = src.slice(at, end);
  assert.ok(handler.includes('nb.y === d.y || nb.y === d.y + 1') || handler.includes('nb.y === d.y || nb.y === d.y+1'),
    'handler должен учитывать y нижней и верхней половины (d.y и d.y+1)');
  assert.ok(handler.includes('doorBlockUpdateAt = Date.now()'), 'должен обновлять doorBlockUpdateAt');
  assert.ok(handler.includes('getDoorLowerBlock()'), 'должен нормализовать через getDoorLowerBlock() при возможности');
});
