'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const protocol = require('../node_modules/minecraft-protocol/lib/protocol');
const hunting = require('../skills/hunting');
const fishing = require('../skills/fishing');

function contract(result) {
  assert.equal(typeof result, 'object');
  assert.equal(typeof result.ok, 'boolean');
  if (result.ok === false) assert.equal(typeof result.reason, 'string');
  if (result.ok === true) assert.equal(typeof result.data, 'object');
  return result;
}

function makeHuntBot(entities, items, position) {
  const writes = [];
  const slots = Array.from({ length: 45 }, () => null);
  const list = items.slice();
  list.forEach((it) => { if (it.slot != null) slots[it.slot] = it; });
  return {
    entity: { id: 7, position: position || { x: 0, y: 70, z: 0 } },
    client: { write(id, params) { writes.push({ id, params }); } },
    entities,
    inventory: { items: () => list.slice(), slots },
    writes,
    list,
  };
}

class FakeClient extends EventEmitter {
  constructor() { super(); this.writes = []; }
  write(id, params) { this.writes.push({ id, params, at: Date.now() }); }
}

function makeFishBot(hasRod) {
  const client = new FakeClient();
  const slots = Array.from({ length: 45 }, () => null);
  if (hasRod) slots[36] = { slot: 36, type: 346, count: 1, metadata: 0 };
  const blockCalls = [];
  return {
    entity: { id: 7, position: { x: 10, y: 70, z: 10 } },
    client,
    entities: {},
    inventory: {
      items: () => slots.filter(Boolean).slice(),
      slots,
    },
    blockAt(p) {
      // Реальный bot.blockAt(): new Location(p) → p.floored(). Plain ловим.
      if (!p || typeof p.floored !== 'function') {
        throw new TypeError('blockAt: нужна Vec3 (absoluteVector.floored)');
      }
      blockCalls.push({ x: p.x, y: p.y, z: p.z });
      return { type: 0, boundingBox: 'empty' };
    },
    blockCalls,
    writes: client.writes,
  };
}

async function until(fn, tries) {
  for (let i = 0; i < (tries || 50); i++) {
    if (fn()) return true;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return false;
}

function fishDeps(extra) {
  return Object.assign({
    waterPos: { x: 10, y: 70, z: 11 },
    goTo: (b, point) => {
      assert.equal(typeof point.floored, 'function', 'goTo получает Vec3');
      return { ok: true, data: { started: true } };
    },
    waitFor: (predicate) => predicate(),
    equipById: (b, id) => ({ ok: true, data: { slot: 36, id } }),
    collectLootOnce: async () => ({ ok: true, data: { pickedUp: true } }),
    setTimeout: () => 1, // таймер НИКОГДА не срабатывает в тестах
    clearTimeout: () => {},
  }, extra || {});
}

test('hunt/fish: контракт { ok, reason?, data? } и константы реестра', async () => {
  contract(hunting.findPrey(null, null, null));
  contract(hunting.findPrey({}, 10, { x: 0, y: 70, z: 0 }));
  contract(await hunting.huntOnce(null));
  contract(fishing.findNearbyWater(null, null));
  contract(await fishing.fishOnce(null, null));

  assert.equal(hunting.HIT_INTERVAL_MS, 550);
  assert.equal(hunting.MAX_HITS, 8);
  assert.equal(hunting.THREAT_REASON, 'угроза');
  for (const id of [90, 91, 92, 93]) assert.equal(hunting.PREY_IDS.has(id), true);
  for (const id of [95, 120, 50, 54]) assert.equal(hunting.PREY_IDS.has(id), false);
  assert.equal(fishing.FISHING_ROD_ID, 346);
  assert.equal(fishing.BAITED_ROD_ID, 22541);
  assert.equal(fishing.FLOAT_SPAWN_TYPE, 90);
  assert.equal(fishing.FLOAT_OBJECT_TYPE, 'fishingFloat');
  assert.equal(fishing.FLOAT_TIMEOUT_MS, 35000);
  assert.equal(fishing.VELOCITY_SCALE, 5 / 32000);
});

test('hunting.findPrey: только 90..93, не 95/120/враги; XZ, dy и угрозы', () => {
  const entities = {
    1: { id: 1, type: 'mob', mobTypeId: 90, position: { x: 3, y: 70, z: 0 } },
    2: { id: 2, type: 'mob', mobTypeId: 91, position: { x: 2, y: 70, z: 0 } },
    3: { id: 3, type: 'mob', mobTypeId: 95, position: { x: 1, y: 70, z: 0 } }, // волк
    4: { id: 4, type: 'mob', mobTypeId: 50, position: { x: 0.5, y: 70, z: 0 } },
    5: { id: 5, type: 'mob', mobTypeId: 54, position: { x: 0.2, y: 70, z: 0 } },
    6: { id: 6, type: 'mob', mobTypeId: 120, position: { x: 0.9, y: 70, z: 0 } },
    7: { id: 7, type: 'mob', mobTypeId: 92, position: { x: 10, y: 70, z: 0 } }, // вне радиуса
    8: { id: 8, type: 'mob', mobTypeId: 93, position: { x: 5, y: 74, z: 0 } }, // dy=4
    9: { id: 9, type: 'mob', mobTypeId: 92, position: { x: 6, y: 65, z: 0 } }, // dy=-5
    10: { id: 10, type: 'mob', mobTypeId: 90, position: { x: 1.5, y: 70, z: 0 } }, // угроза
    11: { id: 11, type: 'object', mobTypeId: 90, position: { x: 1.1, y: 70, z: 0 } },
  };
  const bot = makeHuntBot(entities, [], { x: 0, y: 70, z: 0 });
  const scanned = [];
  const deps = {
    scanThreats: (b, opts) => {
      scanned.push(opts);
      return { ok: true, data: { threats: 1, entities: [{ id: 10 }], nearest: null } };
    },
    isHostileMob: (e) => e.mobTypeId === 120,
  };
  const r = contract(hunting.findPrey(bot, 8, { x: 0, y: 70, z: 0 }, deps));
  assert.equal(r.ok, true, r.reason || '');
  assert.equal(r.data.id, 91, 'ближайшая не-угроза — овца #91 на 2 бл.');
  assert.equal(r.data.entity.id, 2);
  assert.equal(r.data.dist, 2);
  assert.equal(scanned.length, 1);
  assert.deepEqual(scanned[0].center, { x: 0, y: 70, z: 0 });

  // isHostileMob тоже отсекает кандидатов: остаётся свинья #90 на 3 бл.
  const r2 = contract(hunting.findPrey(bot, 8, { x: 0, y: 70, z: 0 }, {
    isHostileMob: (e) => e.id === 2 || e.id === 10,
  }));
  assert.equal(r2.ok, true);
  assert.equal(r2.data.entity.id, 1);

  // dy > 4 и радиус от homePos отсекают даже мирных.
  const r3 = contract(hunting.findPrey(bot, 1.2, { x: 0, y: 70, z: 0 }));
  assert.equal(r3.ok, false);
  assert.match(r3.reason, /добыча/);
});

test('hunting.huntOnce: 0x07 {user,target,leftClick:true} и интервал 550 мс', async () => {
  const prey = { id: 101, type: 'mob', mobTypeId: 92, position: { x: 2, y: 70, z: 0 } };
  const bot = makeHuntBot({ 101: prey }, [{ slot: 36, type: 268, count: 1 }]);
  const events = [];
  const r = contract(await hunting.huntOnce(bot, {
    prey,
    maxHits: 3,
    weaponId: 268,
    goTo: () => { events.push('goTo'); return { ok: true, data: { started: true } }; },
    waitFor: (predicate, ms) => {
      events.push(`wait:${ms}`);
      bot.entity.position = { x: 2, y: 70, z: 0 };
      return predicate();
    },
    equipById: (b, id) => { events.push(`equip:${id}`); return { ok: true, data: { slot: 36 } }; },
    scanThreats: () => { events.push('scan'); return { ok: true, data: { threats: 0, entities: [] } }; },
    sleep: async (ms) => { events.push(`sleep:${ms}`); },
    collectLootOnce: async () => { events.push('collect'); return { ok: true, data: { pickedUp: true } }; },
  }));

  assert.equal(r.ok, true, r.reason || '');
  assert.equal(r.data.attacks.length, 3);
  assert.equal(bot.writes.length, 3);
  for (const w of bot.writes) {
    assert.equal(w.id, 0x07);
    assert.deepEqual(w.params, { user: 7, target: 101, leftClick: true });
  }
  assert.equal(events.filter((e) => e === 'scan').length, 3, 'сканирование перед каждым ударом');
  assert.equal(events.filter((e) => e === 'sleep:550').length, 2, 'интервал только между ударами');
  assert.equal(r.data.hitIntervalMs, 550);
  assert.ok(events.indexOf('equip:268') < events.indexOf('scan'), 'экипировка до ударов');
  assert.equal(events[events.length - 1], 'collect');
  assert.equal(typeof bot.writeRaw, 'undefined', 'только bot.client.write()');
});

test('hunting.huntOnce: угроза перед ударом → ok:false reason "угроза", без подбора', async () => {
  const prey = { id: 101, type: 'mob', mobTypeId: 92, position: { x: 1, y: 70, z: 0 } };
  const bot = makeHuntBot({ 101: prey }, [{ slot: 36, type: 268, count: 1 }]);
  let scans = 0;
  let collected = false;
  const r = contract(await hunting.huntOnce(bot, {
    prey, maxHits: 4, weaponId: 268,
    goTo: () => ({ ok: true, data: {} }),
    waitFor: (predicate) => { bot.entity.position = { x: 1, y: 70, z: 0 }; return predicate(); },
    equipById: () => ({ ok: true, data: { slot: 36 } }),
    scanThreats: () => {
      scans++;
      return { ok: true, data: {
        threats: scans >= 2 ? 1 : 0,
        entities: scans >= 2 ? [{ id: 55, entityType: 54, dist: 3 }] : [],
        nearest: scans >= 2 ? { label: '#54', dist: 3 } : null,
      } };
    },
    sleep: async () => {},
    collectLootOnce: async () => { collected = true; return { ok: true, data: {} }; },
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'угроза');
  assert.equal(bot.writes.length, 1, 'прервали после первого удара');
  assert.equal(r.data.interruptedAt, 1);
  assert.equal(collected, false, 'при угрозе дроп не подбираем');
});

test('hunting.huntOnce: нет добычи — отказ без таймеров и без пакетов', async () => {
  const bot = makeHuntBot({}, [], { x: 0, y: 70, z: 0 });
  let timers = 0;
  let sleeps = 0;
  const r = contract(await hunting.huntOnce(bot, {
    radius: 5,
    homePos: { x: 0, y: 70, z: 0 },
    setTimeout: () => { timers++; },
    sleep: () => { sleeps++; },
    goTo: () => { throw new Error('не должно быть goTo'); },
  }));
  assert.equal(r.ok, false);
  assert.match(r.reason, /добыча/);
  assert.equal(timers, 0);
  assert.equal(sleeps, 0);
  assert.equal(bot.writes.length, 0);
});

test('fishing: 0x17 type=90 → поплавок, 0x1c raw → velY×5/32000, подсечка 0x07, dispose', async () => {
  const bot = makeFishBot(true);
  const timers = [];
  const cleared = [];
  const o = fishDeps({
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: (id) => cleared.push(id),
  });
  const promise = fishing.fishOnce(bot, bot.entity.position, o);
  assert.equal(await until(() => bot.client.listenerCount(0x17) === 1), true,
    'подписка на 0x17 установлена до заброса');

  bot.client.emit(0x17, { entityId: 55, type: 90, objectData: { intField: 0 } });
  bot.client.emit(0x1c, { entityId: 55, velocityY: -400 }); // -400 × 5/32000 = -0.0625

  const r = contract(await promise);
  assert.equal(r.ok, true, r.reason || '');
  assert.equal(r.data.bite.floatId, 55);
  assert.equal(r.data.bite.source, '0x1c');
  assert.ok(Math.abs(r.data.bite.velY - (-0.0625)) < 1e-9);
  assert.equal(r.data.bite.rawVelocityY, -400);
  assert.equal(r.data.hookMode, 'useEntity');
  assert.equal(r.data.disposed, true);

  // Заброс 0x10 + 0x0f и подсечка 0x07 — только через client.write().
  const ids = bot.writes.map((w) => w.id);
  assert.deepEqual(ids, [0x10, 0x0f, 0x07]);
  assert.deepEqual(bot.writes[1].params, {
    x: -1, y: 255, z: -1, direction: -1,
    heldItem: { id: 346, itemCount: 1, itemDamage: 0, nbtData: Buffer.alloc(0) },
    cursorX: 0, cursorY: 0, cursorZ: 0,
  });
  // Проверяем ФОРМУ пакета и то, что флаг берётся из параметра/дефолта.
  // Семантика подсечки в BTW (и сам 0x07, и leftClick) — ГИПОТЕЗА:
  // в entities.js useOn()=-false, attack()=-true; здесь не утверждаем выбор.
  const hook = bot.writes[2].params;
  assert.deepEqual(Object.keys(hook).sort(), ['leftClick', 'target', 'user']);
  assert.equal(hook.user, 7);
  assert.equal(hook.target, 55);
  assert.equal(typeof hook.leftClick, 'boolean');
  assert.equal(hook.leftClick, r.data.hookLeftClick, 'флаг = параметр/дефолт, не факт');

  // Подписки и таймер сняты.
  assert.equal(bot.client.listenerCount(0x17), 0);
  assert.equal(bot.client.listenerCount(0x1c), 0);
  assert.equal(cleared.length, 1);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 35000);
  assert.equal(typeof bot.writeRaw, 'undefined');
});

test('hunting/roadmap: атрибуция mobTypeId и статус гипотезы честные', () => {
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '..');
  const hunt = fs.readFileSync(path.join(root, 'skills', 'hunting.js'), 'utf8');
  const fish = fs.readFileSync(path.join(root, 'skills', 'fishing.js'), 'utf8');
  const doc = fs.readFileSync(path.join(root, 'SKILLS_ROADMAP.md'), 'utf8');

  // mobTypeId 90..93 — ванильные значения из entities.js, не ID реестра.
  assert.match(hunt, /entities\.js:67-70/);
  assert.match(hunt, /ГИПОТЕЗА: проверить !mobs \/ !near в игре/);
  assert.doesNotMatch(hunt, /\*\.ID из рантайм-реестра/);
  assert.match(doc, /entities\.js:67-70/);
  assert.match(doc, /проверить `!mobs` \/ `!near` в игре/);

  // Подсечка: в этом стеке true=attack, false=useOn; BTW-семантика не доказана.
  assert.match(fish, /leftClick:true — АТАКА/);
  assert.match(fish, /Семантика подсечки в BTW НЕ/);
  assert.match(doc, /ни сам факт, что это `0x07`, ни значение `leftClick` в BTW не доказаны/);
});

test('fishing: leftClick подсечки настраивается параметром (семантика — гипотеза)', async () => {
  const bot = makeFishBot(true);
  const promise = fishing.fishOnce(bot, bot.entity.position,
    fishDeps({ hookLeftClick: false }));
  assert.equal(await until(() => bot.client.listenerCount(0x17) === 1), true);
  bot.client.emit(0x17, { entityId: 55, type: 90 });
  bot.client.emit(0x1c, { entityId: 55, velocityY: -400 });

  const r = contract(await promise);
  assert.equal(r.ok, true, r.reason || '');
  assert.equal(r.data.hookLeftClick, false, 'parameter wins over default');
  const hook = bot.writes.find((w) => w.id === 0x07);
  assert.ok(hook, 'пакет 0x07 сформирован');
  assert.deepEqual(Object.keys(hook.params).sort(), ['leftClick', 'target', 'user']);
  assert.equal(hook.params.user, 7);
  assert.equal(hook.params.target, 55);
  assert.equal(typeof hook.params.leftClick, 'boolean');
  assert.equal(hook.params.leftClick, false);
  // Ни true, ни false не выдаётся за подтверждённую семантику BTW.
  assert.equal(bot.client.listenerCount(0x1c), 0);
});

test('fishing: неподтверждённое прибытие → отказ без заброса, подписок и таймера', async () => {
  const bot = makeFishBot(true);
  let timers = 0;
  const r = contract(await fishing.fishOnce(bot, bot.entity.position, fishDeps({
    waitFor: () => false,
    setTimeout: () => { timers++; },
  })));
  assert.equal(r.ok, false);
  assert.match(r.reason, /не дошёл/);
  assert.equal(timers, 0);
  assert.equal(bot.writes.length, 0);
  assert.equal(bot.client.listenerCount(0x17), 0);
  assert.equal(bot.client.listenerCount(0x1c), 0);
});

test('fishing: 0x0F курсор short/32000 — ровно 6 байт, конверсия и порог', () => {
  const params = {
    x: -1, y: 255, z: -1, direction: -1,
    heldItem: { id: 346, itemCount: 1, itemDamage: 0, nbtData: Buffer.alloc(0) },
    cursorX: 0, cursorY: 0, cursorZ: 0,
  };
  const buf = protocol.createPacketBuffer(0x0f, params, false);
  assert.equal(buf.length, 24);
  assert.equal(buf.readInt16BE(buf.length - 6), 0);
  assert.equal(buf.readInt16BE(buf.length - 4), 0);
  assert.equal(buf.readInt16BE(buf.length - 2), 0);
  assert.equal(buf.readInt8(10), -1); // direction=-1 перед 6 байтами курсора

  assert.equal(fishing.fromNotchVelocityY(32000), 5);
  assert.ok(Math.abs(fishing.fromNotchVelocityY(-400) - (-0.0625)) < 1e-12);
  assert.equal(fishing.isBiteJerk(-0.06, 0.05), true);
  assert.equal(fishing.isBiteJerk(-0.01, 0.05), false);
  assert.equal(fishing.isBiteJerk(-0.01), false, 'безопасный дефолт 0.05');
});

test('fishing: objectType "fishingFloat" и hookMode "useItem" без 0x07', async () => {
  const bot = makeFishBot(true);
  bot.entities[55] = { id: 55, objectType: 'fishingFloat', position: { x: 10, y: 69, z: 11 } };
  const promise = fishing.fishOnce(bot, bot.entity.position,
    fishDeps({ hookMode: 'useItem' }));
  assert.equal(await until(() => bot.client.listenerCount(0x17) === 1), true);
  // type НЕ 90 — поплавок узнаётся по строковому objectType из 0x17.
  bot.client.emit(0x17, { entityId: 55, type: 1 });
  bot.client.emit(0x1c, { entityId: 55, velocityY: 500 });

  const r = contract(await promise);
  assert.equal(r.ok, true, r.reason || '');
  assert.equal(r.data.bite.floatId, 55);
  assert.ok(Math.abs(r.data.bite.velY - (500 * 5 / 32000)) < 1e-9);
  assert.equal(r.data.hookMode, 'useItem');
  assert.deepEqual(bot.writes.map((w) => w.id), [0x10, 0x0f, 0x0f],
    'подсечка через повторный 0x0f, без 0x07');
  assert.equal(bot.client.listenerCount(0x1c), 0);
});

test('fishing: таймаут 35 с возвращает ok:false и не зависает', async () => {
  const bot = makeFishBot(true);
  let cleared = 0;
  const captured = [];
  const promise = fishing.fishOnce(bot, bot.entity.position, fishDeps({
    setTimeout: (fn, ms) => { captured.push({ fn, ms }); return 42; },
    clearTimeout: () => { cleared++; },
  }));
  assert.equal(await until(() => bot.client.listenerCount(0x1c) === 1), true);
  // Поплавок есть, рывка НЕТ: имитируем срабатывание 35-секундного таймера.
  bot.client.emit(0x17, { entityId: 77, type: 90 });
  assert.equal(captured.length, 1);
  captured[0].fn();
  const r = contract(await promise);
  assert.equal(r.ok, false);
  assert.match(r.reason, /35 с/);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].ms, 35000);
  assert.equal(cleared, 1);
  assert.equal(bot.client.listenerCount(0x17), 0);
  assert.equal(bot.client.listenerCount(0x1c), 0);
  assert.deepEqual(bot.writes.map((w) => w.id), [0x10, 0x0f], 'подсечки по таймауту нет');
});

test('fishing: нет удочки или воды — отказ без таймеров, подписок и пакетов', async () => {
  // Удочки нет: экипировка отказывается до подписок и таймера.
  {
    const bot = makeFishBot(false);
    let timers = 0;
    const r = contract(await fishing.fishOnce(bot, bot.entity.position, fishDeps({
      equipById: (b, id) => ({ ok: false, reason: 'предмет #346 не найден' }),
      setTimeout: () => { timers++; },
    })));
    assert.equal(r.ok, false);
    assert.match(r.reason, /удочк|346/);
    assert.equal(timers, 0);
    assert.equal(bot.client.listenerCount(0x17), 0);
    assert.equal(bot.client.listenerCount(0x1c), 0);
    assert.equal(bot.writes.length, 0);
  }

  // Воды нет: отказ ещё до goTo/экипировки.
  {
    const bot = makeFishBot(true);
    let timers = 0;
    const r = contract(await fishing.fishOnce(bot, bot.entity.position, fishDeps({
      waterPos: null,
      waterRadius: 0,
      setTimeout: () => { timers++; },
      goTo: () => { throw new Error('не должно быть goTo без воды'); },
    })));
    assert.equal(r.ok, false);
    assert.match(r.reason, /вода/);
    assert.equal(timers, 0);
    assert.equal(bot.client.listenerCount(0x17), 0);
    assert.equal(bot.writes.length, 0);
  }
});

test('fishing.findNearbyWater: вода 8/9 рядом со stand-off', () => {
  const bot = makeFishBot(false);
  bot.blockAt = (p) => {
    assert.equal(typeof p.floored, 'function', 'findNearbyWater: blockAt только с Vec3');
    bot.blockCalls.push({ x: p.x, y: p.y, z: p.z });
    return (p.x === 11 && p.y === 70 && p.z === 10
      ? { type: 9, boundingBox: 'block' }
      : { type: 0, boundingBox: 'empty' });
  };
  const r = contract(fishing.findNearbyWater(bot, { x: 10, y: 70, z: 10 }, 3));
  assert.equal(r.ok, true);
  assert.equal(typeof r.data.point.floored, 'function', 'найденная вода — Vec3');
  assert.deepEqual([r.data.point.x, r.data.point.y, r.data.point.z], [11, 70, 10]);
  assert.equal(r.data.dist, 1);
  assert.ok(bot.blockCalls.length > 0);
  const none = contract(fishing.findNearbyWater(bot, { x: 40, y: 70, z: 40 }, 0));
  assert.equal(none.ok, false);
  assert.match(none.reason, /вода/);
});

test('fishing: дефолтный findNearbyWater и goTo получают Vec3 даже при plain stand', async () => {
  const bot = makeFishBot(true);
  bot.blockAt = (p) => {
    assert.equal(typeof p.floored, 'function', 'blockAt только с Vec3');
    bot.blockCalls.push({ x: p.x, y: p.y, z: p.z });
    return (p.x === 11 && p.y === 70 && p.z === 10
      ? { type: 9, boundingBox: 'empty' }
      : { type: 0, boundingBox: 'empty' });
  };
  let goToPoint = null;
  const deps = fishDeps({
    waterPos: null, // как fishingDeps в index.js: waterPos/findWater не переданы
    waterRadius: 3,
    goTo: (b, point) => {
      assert.equal(typeof point.floored, 'function', 'goTo: нужна Vec3');
      goToPoint = point;
      return { ok: true, data: { started: true } };
    },
  });
  const promise = fishing.fishOnce(bot, { x: 10, y: 70, z: 10 }, deps);
  assert.equal(await until(() => bot.client.listenerCount(0x17) === 1), true);
  bot.client.emit(0x17, { entityId: 55, type: 90 });
  bot.client.emit(0x1c, { entityId: 55, velocityY: -400 });
  const r = contract(await promise);
  assert.equal(r.ok, true, r.reason || '');
  assert.ok(bot.blockCalls.length > 0, 'дефолтный поиск воды ходил в мир');
  assert.equal(typeof goToPoint.floored, 'function');
  assert.deepEqual([goToPoint.x, goToPoint.y, goToPoint.z], [10, 70, 10]);
  assert.ok(bot.writes.some((w) => w.id === 0x0f));
});
