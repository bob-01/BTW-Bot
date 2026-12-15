'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Vec3 = require('vec3').Vec3;
const melon = require('../skills/melon');
const blocks = require('../skills/blocks');
const inventory = require('../skills/inventory');

function contract(result) {
  assert.equal(typeof result, 'object');
  assert.equal(typeof result.ok, 'boolean');
  if (result.ok === false) assert.equal(typeof result.reason, 'string');
  if (result.ok === true) assert.equal(typeof result.data, 'object');
  return result;
}

// Минимальный бот: мир по ID, инвентарь, client.write и clipboard-controls.
function makeBot(world, position, items, defaultAir) {
  const writes = [];
  const controls = [];
  const list = items.slice();
  const slots = Array.from({ length: 45 }, () => null);
  list.forEach((it) => { if (it.slot != null) slots[it.slot] = it; });
  return {
    entity: { id: 7, position: position || { x: 0, y: 70, z: 0 } },
    client: { write(id, params) { writes.push({ id, params }); } },
    inventory: { items: () => list.slice(), slots },
    heldItem: list.find((it) => it.slot === 36) || null,
    lookAt() {},
    setControlState(name, value) { controls.push([name, value]); },
    clickWindow(slot, button, mode, cb) { cb(null); },
    blockAt(p) {
      // Реальный bot.blockAt() (mineflayer/lib/plugins/blocks.js:100-101 →
      // new Location → location.js:7 absoluteVector.floored()) требует Vec3.
      // Plain-объект здесь должен ловиться как баг.
      if (!p || typeof p.floored !== 'function') {
        throw new TypeError('blockAt: нужна Vec3 (absoluteVector.floored)');
      }
      const b = world.get(`${p.x},${p.y},${p.z}`);
      if (b) return Object.assign({ position: p }, b);
      if (defaultAir) {
        // Твёрдый пол под ногами: A* требует physical block на y-1
        // (mineflayer-navigate/index.js:252-257).
        if (p.y < 70) return { type: 2, boundingBox: 'block', position: p };
        return { type: 0, boundingBox: 'empty', position: p };
      }
      return null;
    },
    writes,
    controls,
    list,
  };
}

/**
 * Асинхронная навигация: goTo только ЗАПУСКАЕТ движение и возвращает ok,
 * позиция бота меняется позже — когда навык вызвал waitFor (как в реальном
 * index.js, где goTo не дожидается прибытия).
 */
function makeNavigator(bot) {
  const events = [];
  let target = null;
  let moving = false;
  let forcedDestination = null; // для теста «приехали на клетку пилы»
  return {
    events,
    goTo(b, point) {
      target = { x: point.x, y: point.y, z: point.z };
      moving = true;
      events.push(`goTo:${point.x},${point.z}`);
      return { ok: true, data: { started: true } }; // позиция НЕ обновляется
    },
    waitFor(predicate, ms) {
      events.push(`wait:${ms}`);
      if (moving && target) {
        const dest = forcedDestination || target;
        bot.entity.position = { x: dest.x, y: dest.y, z: dest.z };
        moving = false;
        events.push(`arrive:${dest.x},${dest.z}`);
      }
      return !!predicate();
    },
    arriveAt(point) { forcedDestination = Object.assign({}, point); },
    get target() { return target; },
    get moving() { return moving; },
    arrivals() { return events.filter((e) => e.startsWith('arrive:')); },
  };
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const sameCell = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;

test('melon: контракт { ok, reason?, data? } у всех функций', async () => {
  contract(melon.findMelonBlock(null, null));
  contract(melon.melonApproachPoint(null, null));
  contract(melon.sawStandOffPoint(null, null));
  contract(await melon.harvestMelon(null));
  contract(await melon.sawMelonToSlices(null, null));
  contract(await melon.feedOrForageMelon(null));
  assert.equal(melon.MELON_BLOCK_ID, 103);
  assert.equal(melon.MELON_SLICE_ID, 360);
});

test('melon: есть еда — сразу eatBestFood, без огорода и без пилы', async () => {
  // 360 хардкодится в skills/inventory.js FOOD_IDS: isFood его Recognize.
  const bot = makeBot(new Map(), null, [{ slot: 36, type: 360, count: 2, metadata: 0 }]);
  const calls = [];
  const r = contract(await melon.feedOrForageMelon(bot, {
    // Пила намеренно НЕ задана: ветка «есть еда» не должна к ней обращаться.
    eatBestFood: (b, opts) => {
      assert.equal(b, bot);
      assert.equal(typeof opts, 'object');
      calls.push('eat');
      return { ok: true, data: { type: 360 } };
    },
    goTo: () => { calls.push('goTo'); return { ok: true, data: {} }; },
    sleep: async () => { calls.push('sleep'); },
  }));
  assert.equal(r.ok, true);
  assert.equal(r.data.path, 'eat');
  assert.deepEqual(calls, ['eat']);
  assert.equal(bot.writes.length, 0);
});

test('melon: только токсичная еда #367 — isFood-фильтр в deps исключает её и идём к арбузу', async () => {
  // Точный фильтр из index.js (melonDeps.isFood = isSafeFood).
  const isSafeFood = (item) => !inventory.TOXIC_FOOD_IDS.has(Number(item.type)) &&
    !!inventory.isFood(item).data.food;
  assert.equal(isSafeFood({ type: 367 }), false, '#367 не считается едой в арбузном цикле');
  assert.equal(isSafeFood({ type: 360 }), true);

  const saw = new Vec3(12, 70, 12); // как saw.json грузится в index.js
  const world = new Map([['2,70,2', { type: 103, metadata: 0, boundingBox: 'block' }]]);
  // В руке арбуз #103 (для пилы), в инвентаре — только гнилая плоть #367.
  const bot = makeBot(world, { x: 0, y: 70, z: 0 },
    [{ slot: 36, type: 103, count: 1, metadata: 0 },
     { slot: 37, type: 367, count: 16, metadata: 0 }], true);
  const nav = makeNavigator(bot);
  const calls = [];
  let eatenType = null;
  const r = contract(await melon.feedOrForageMelon(bot, {
    center: { x: 0, y: 70, z: 0 },
    radius: 4,
    sawTargetPos: saw,
    isFood: isSafeFood,
    goTo: nav.goTo,
    waitFor: (predicate, ms) => nav.waitFor(predicate, ms),
    setTimeout: (fn) => { fn(); return 0; },
    sleep: async () => {},
    digBlockOnce: (b, pos, opts) => {
      calls.push('dig');
      return blocks.digBlockOnce(b, pos, Object.assign({ setTimeout: (fn) => fn() }, opts));
    },
    useBlock: (b, pos, face, opts) => {
      calls.push('use');
      return blocks.useBlock(b, pos, face, opts);
    },
    collectLootOnce: async (b, radius, opts) => {
      if (!calls.includes('slice')) {
        b.list.push({ slot: 38, type: 360, count: 1, metadata: 0 });
        b.inventory.slots[38] = b.list[b.list.length - 1];
        calls.push('slice');
      }
      return { ok: true, data: { pickedUp: true, radius } };
    },
    // Как melonDeps в index.js: eatBestFood получает тот же безопасный фильтр.
    eatBestFood: (b, opts) => {
      const chosen = b.inventory.items().find(opts.isFood);
      eatenType = chosen && chosen.type;
      calls.push('eat');
      return { ok: true, data: { type: eatenType } };
    },
  }));

  assert.equal(r.ok, true, r.reason || '');
  assert.equal(r.data.path, 'harvest-saw-eat', '#367 не должен съедаться сразу');
  assert.ok(calls.includes('dig') && calls.includes('use'), 'сработал арбузный цикл');
  assert.equal(eatenType, 360, 'съедена долька #360, а не гнилая плоть #367');
  assert.equal(calls[calls.length - 1], 'eat', 'поедание — последний шаг');
  assert.equal(bot.writes.some((w) => w.params && w.params.heldItem && w.params.heldItem.id === 367), false,
    'токсичная еда #367 никогда не экипируется/не отправляется в 0x0f');
});

test('melon: нет еды → огород → пила → подбор → еда, только client.write и без jump', async () => {
  const saw = { x: 12, y: 70, z: 12 };
  const world = new Map([['2,70,2', { type: 103, metadata: 0, boundingBox: 'block' }]]);
  // Старт дальше 4.2 бл. от арбуза: подход ОБЯЗАТЕЛЬНО вызывает goTo.
  const bot = makeBot(world, { x: -3, y: 70, z: -3 },
    [{ slot: 36, type: 103, count: 1, metadata: 0 }], true);
  const nav = makeNavigator(bot);
  const calls = [];
  let sliceAdded = false;
  const r = contract(await melon.feedOrForageMelon(bot, {
    center: { x: 0, y: 70, z: 0 },
    radius: 4,
    sawTargetPos: saw,
    goTo: nav.goTo,
    waitFor: (predicate, ms) => {
      calls.push(`wait:${ms}`);
      return nav.waitFor(predicate, ms);
    },
    setTimeout: (fn) => { fn(); return 0; },
    sleep: async (ms) => { calls.push(`sleep:${ms}`); },
    digBlockOnce: (b, pos, opts) => {
      // Копка обязана идти ПОСЛЕ прибытия к арбузу, а не сразу после goTo.
      assert.equal(nav.moving, false, 'копка до окончания навигации');
      assert.ok(nav.arrivals().length >= 1, 'копка без события прибытия');
      assert.ok(dist(b.entity.position, pos) <= blocks.MAX_REACH, 'копка вне радиуса');
      calls.push('dig');
      return blocks.digBlockOnce(b, pos, Object.assign({ setTimeout: (fn) => fn() }, opts));
    },
    useBlock: (b, pos, face, opts) => {
      // ПКМ по пиле — тоже только после второго прибытия (stand-off).
      assert.equal(nav.moving, false, 'ПКМ до окончания навигации');
      assert.ok(nav.arrivals().length >= 2, 'ПКМ без второго прибытия');
      assert.ok(dist(b.entity.position, pos) >= 2.0 && dist(b.entity.position, pos) <= 3.5,
        `ПКМ с небезопасной дистанции ${dist(b.entity.position, pos)}`);
      calls.push('use');
      return blocks.useBlock(b, pos, face, opts);
    },
    collectLootOnce: async (b, radius, opts) => {
      calls.push(`collect:${opts.center.x},${opts.center.z}`);
      if (!sliceAdded) {
        b.list.push({ slot: 37, type: 360, count: 1, metadata: 0 });
        b.inventory.slots[37] = b.list[b.list.length - 1];
        sliceAdded = true;
      }
      return { ok: true, data: { pickedUp: true, radius } };
    },
    eatBestFood: () => { calls.push('eat'); return { ok: true, data: { type: 360 } }; },
  }));

  assert.equal(r.ok, true, r.reason || '');
  assert.equal(r.data.path, 'harvest-saw-eat');
  assert.equal(nav.events.filter((e) => e.startsWith('goTo:')).length, 2,
    'один подход к арбузу и один подход к пиле');
  assert.equal(nav.arrivals().length, 2, 'два ожидания прибытия');
  assert.equal(calls.filter((c) => c === 'wait:7000').length, 2,
    'ожидание прибытия с таймаутом 7 с и для арбуза, и для пилы');
  assert.ok(calls.indexOf('wait:7000') < calls.indexOf('dig'), 'ждём прибытия до копки');
  assert.ok(calls.indexOf('dig') < calls.indexOf('use'), 'копка раньше пилы');
  assert.ok(calls.includes('sleep:1200'), 'ждём 1.2 с после ПКМ по пиле');
  assert.equal(calls.filter((c) => c.startsWith('collect:')).length, 2,
    'подбор после копки и подбор после пилы');
  assert.equal(calls[calls.length - 1], 'eat', 'поедание — последний шаг');

  // Stand-off: фактическая позиция после движения на 2.0–3.5 бл. от пилы.
  const actual = bot.entity.position;
  assert.ok(dist(actual, saw) >= 2.0 && dist(actual, saw) <= 3.5,
    `stand-off=${dist(actual, saw)}`);
  assert.equal(sameCell(actual, saw), false, 'не встаём на клетку перед лезвием');

  // Пакеты — только bot.client.write, курсор 6 байт (патч №25), прыжка нет.
  assert.equal(typeof bot.writeRaw, 'undefined');
  const ids = bot.writes.map((w) => w.id);
  assert.ok(ids.includes(0x0e), 'копка арбуза: 0x0e start/stop');
  assert.ok(ids.includes(0x10), 'экипировка арбуза #103: 0x10');
  assert.ok(ids.includes(0x0f), 'ПКМ по пиле: 0x0f');
  const use = bot.writes.find((w) => w.id === 0x0f && w.params.x === saw.x);
  assert.ok(use, '0x0f уходит именно по координатам пилы');
  assert.equal(use.params.direction, 1);
  assert.equal(use.params.cursorX, 8);
  assert.equal(use.params.cursorY, 8);
  assert.equal(use.params.cursorZ, 8);
  assert.equal(use.params.heldItem.id, 103, 'в руке арбуз #103');
  assert.equal(bot.controls.length, 0, 'никаких control state / jump');
});

test('melon: отказ без пилы и без арбузов уходит в navBlacklist на 60 с без зависания', async () => {
  let slept = false;
  let waited = false;
  const danger = () => { throw new Error('не должно вызываться'); };

  // Нет saw.json: отказ сразу, без навигации и без таймеров.
  {
    const bot = makeBot(new Map(), null, [], true);
    let blocked = null;
    const r = contract(await melon.feedOrForageMelon(bot, {
      center: { x: 0, y: 70, z: 0 },
      sawTargetPos: null,
      blockNavGoal: (p, ms) => { blocked = { p, ms }; },
      goTo: danger,
      waitFor: () => { waited = true; return true; },
      sleep: async () => { slept = true; },
    }));
    assert.equal(r.ok, false);
    assert.match(r.reason, /пила|огород/);
    assert.equal(blocked.ms, 60000);
    assert.equal(bot.writes.length, 0);
  }

  // Есть пила, но арбузов на огороде нет.
  {
    const bot = makeBot(new Map(), null, [], true);
    let blocked = null;
    const r = contract(await melon.feedOrForageMelon(bot, {
      center: { x: 0, y: 70, z: 0 },
      radius: 3,
      sawTargetPos: { x: 12, y: 70, z: 12 },
      blockNavGoal: (p, ms) => { blocked = { p, ms }; },
      goTo: danger,
      waitFor: () => { waited = true; return true; },
      sleep: async () => { slept = true; },
    }));
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'арбузов на огороде нет');
    assert.equal(blocked.ms, 60000);
    assert.equal(bot.writes.length, 0);
  }

  // Уже в navBlacklist — ничего не делаем даже при заданной пиле.
  {
    const bot = makeBot(new Map(), null, [], true);
    const r = contract(await melon.feedOrForageMelon(bot, {
      center: { x: 0, y: 70, z: 0 },
      sawTargetPos: { x: 12, y: 70, z: 12 },
      isNavGoalBlocked: () => true,
      goTo: danger,
      waitFor: () => { waited = true; return true; },
      sleep: async () => { slept = true; },
    }));
    assert.equal(r.ok, false);
    assert.match(r.reason, /navBlacklist/);
  }

  assert.equal(slept, false, 'отказы не ждут 1.2 с и не висят');
  assert.equal(waited, false, 'при отсутствии пилы/арбузов waitFor не вызывается');
});

test('melon: stand-off 2.0–3.5 бл.; stand-on-cell проверяется по позиции ПОСЛЕ движения', async () => {
  const saw = new Vec3(10, 70, 10);
  const bot = makeBot(new Map(), { x: 14, y: 70, z: 10 },
    [{ slot: 36, type: 103, count: 1 }], true);
  const stand = contract(melon.sawStandOffPoint(bot, saw));
  assert.equal(stand.ok, true);
  assert.ok(dist(stand.data.point, saw) >= 2.0 && dist(stand.data.point, saw) <= 3.5);
  assert.equal(sameCell(stand.data.point, saw), false);
  contract(melon.sawStandOffPoint(bot, null));

  // Навигация «довела» бота на клетку пилы: goTo вернул ok, позиция
  // обновилась в waitFor, поэтому проверяем факт, а не целевую точку.
  const bot2 = makeBot(new Map(), { x: 14, y: 70, z: 10 },
    [{ slot: 36, type: 103, count: 1 }], true);
  const nav = makeNavigator(bot2);
  nav.arriveAt(saw);
  let used = false;
  let blocked = null;
  const r = contract(await melon.sawMelonToSlices(bot2, saw, {
    goTo: nav.goTo,
    waitFor: nav.waitFor,
    blockNavGoal: (p, ms) => { blocked = { p, ms }; },
    useBlock: () => { used = true; return { ok: true, data: {} }; },
  }));
  assert.equal(r.ok, false);
  assert.match(r.reason, /небезопасная позиция у пилы/);
  assert.equal(sameCell(bot2.entity.position, saw), true, 'проверка по реальной позиции');
  assert.equal(blocked.ms, 60000, 'небезопасная позиция уходит в blacklist');
  assert.equal(used, false, 'не кликаем пилу, стоя на её клетке');
  assert.equal(bot2.writes.length, 0);
});

test('melon: dig/use не вызываются, пока waitFor не подтвердил прибытие', async () => {
  const saw = { x: 12, y: 70, z: 12 };
  const world = new Map([['2,70,2', { type: 103, metadata: 0, boundingBox: 'block' }]]);
  const bot = makeBot(world, { x: -3, y: 70, z: -3 },
    [{ slot: 36, type: 103, count: 1 }], true);
  const nav = makeNavigator(bot);
  // Навигация «ещё в пути»: waitFor честно сообщает, что цель не достигнута.
  const harvest = contract(await melon.harvestMelon(bot, {
    center: { x: 0, y: 70, z: 0 }, radius: 4,
    goTo: nav.goTo, waitFor: () => false,
    digBlockOnce: () => { throw new Error('копка до прибытия'); },
  }));
  assert.equal(harvest.ok, false);
  assert.match(harvest.reason, /не дошёл|слишком далеко/);
  assert.equal(bot.writes.length, 0, 'никаких пакетов без прибытия');

  const sliced = contract(await melon.sawMelonToSlices(bot, saw, {
    goTo: nav.goTo, waitFor: () => false,
    useBlock: () => { throw new Error('ПКМ до прибытия'); },
  }));
  assert.equal(sliced.ok, false);
  assert.match(sliced.reason, /небезопасная позиция|не дошёл/);
  assert.equal(bot.writes.length, 0, 'никаких пакетов без прибытия');
});

test('melon: прибытие вплотную 0.0..0.9 бл. → ok:true, ПКМ и поедание без blacklist', async () => {
  // Точка подхода (13,70,10) находится в 3.0 бл. от пилы (10,70,10).
  // Бот останавливается ближе на gap — дистанция до пилы остаётся в полосе
  // 2.0–3.5, stand-on-cell запрещён, ПКМ по пиле и поедание долек идут.
  for (const gap of [0, 0.5, 0.9]) {
    const saw = { x: 10, y: 70, z: 10 };
    const bot = makeBot(new Map(), { x: 14, y: 70, z: 10 },
      [{ slot: 36, type: 103, count: 1, metadata: 0 }], true);
    const nav = makeNavigator(bot);
    nav.arriveAt({ x: 13 - gap, y: 70, z: 10 });
    let used = 0;
    let eaten = 0;
    let blocked = 0;
    const r = contract(await melon.sawMelonToSlices(bot, saw, {
      goTo: nav.goTo,
      // transient: waitFor НЕ подтвердил прибытие, но позиция уже верная.
      waitFor: (predicate, ms) => { nav.waitFor(predicate, ms); return false; },
      equipById: () => ({ ok: true, data: { slot: 36 } }),
      useBlock: (b, pos, face, opts) => {
        used++;
        assert.equal(opts.heldItemOverride.id, 103);
        return { ok: true, data: { pos } };
      },
      collectLootOnce: async () => ({ ok: true, data: { pickedUp: true } }),
      eatBestFood: () => { eaten++; return { ok: true, data: { type: 360 } }; },
      sleep: async () => {},
      blockNavGoal: () => { blocked++; },
    }));
    assert.equal(r.ok, true, `gap=${gap}: ${r.reason || ''}`);
    assert.equal(used, 1, `gap=${gap}: ПКМ по пиле`);
    assert.equal(eaten, 1, `gap=${gap}: поедание долек`);
    assert.equal(blocked, 0, `gap=${gap}: transient не уходит в blacklist`);
    assert.ok(dist(bot.entity.position, saw) >= 2.0 && dist(bot.entity.position, saw) <= 3.5,
      `gap=${gap}: stand-off сохранён`);
    assert.equal(sameCell(bot.entity.position, saw), false, `gap=${gap}: не на клетке пилы`);
    assert.ok(!/XZ -1\.0/.test(JSON.stringify(r)), 'отрицательной дистанции нет');
  }
});

test('melon: arrived без navTarget не шлёт «Не дошёл -1.0» в чат', () => {
  const fs = require('fs');
  const path = require('path');
  const movement = require('../skills/movement');
  const indexSource = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  // Обработчик index.js использует атомарный отчёт и отдельно гасит чат,
  // если авто-цели нет (арбузный цикл идёт мимо обёртки bot.navigate.to).
  assert.match(indexSource, /skillMovement\.arrivalReport\(\{ navTarget, entity: bot\.entity \}\)/);
  assert.match(indexSource, /if \(!navTarget \|\| !bot\.entity\) \{[\s\S]{0,400}return;/);
  assert.match(indexSource, /const distForLog = \(\) => Math\.max\(0, distToTarget\(\)\);/);

  const chats = [];
  const bot = { entity: { position: { x: 704, y: 65, z: -2651 } }, chat: (m) => chats.push(m) };
  const noTarget = contract(movement.arrivalReport({ navTarget: null, entity: bot.entity }));
  assert.equal(noTarget.data.hasTarget, false);
  assert.equal(noTarget.data.chat, null);
  assert.equal(noTarget.data.xz, 0, 'остаток дистанции не уходит в минус');
  assert.ok(!/XZ -1\.0/.test(noTarget.data.log));
  // Эмуляция обработчика: при отсутствии авто-цели чат не отправляется.
  if (noTarget.data.chat) bot.chat(noTarget.data.chat);
  assert.deepEqual(chats, []);
  contract(movement.arrivalReport({ entity: null }));

  const near = contract(movement.arrivalReport({
    navTarget: { x: 704, y: 65, z: -2651 }, entity: bot.entity,
  }));
  assert.equal(near.data.reallyArrived, true, 'dist <= arrivalRadius → ok');
  assert.equal(near.data.chat, 'Прибыл.');

  const far = contract(movement.arrivalReport({
    navTarget: { x: 714, y: 66, z: -2645 }, entity: bot.entity,
  }));
  assert.equal(far.data.reallyArrived, false);
  assert.match(far.data.chat, /^Не дошёл — XZ \d+\.\d бл\./);
  assert.ok(far.data.xz >= 0);
});

test('melon: все точки для blockAt/goTo — Vec3 с floored(), а не plain-объект', () => {
  const saw = { x: 10, y: 70, z: 10 };
  const world = new Map([['2,70,2', { type: 103, metadata: 0, boundingBox: 'block' }]]);
  const bot = makeBot(world, { x: -3, y: 70, z: -3 }, [], true);
  // makeBot.blockAt() бросает TypeError на plain-объект — регрессия
  // «absoluteVector.floored is not a function» ловится уже на этапе поиска.
  const found = contract(melon.findMelonBlock(bot, { x: 0, y: 70, z: 0 }, 4));
  assert.equal(found.ok, true);
  assert.equal(typeof found.data.point.floored, 'function');
  const approach = contract(melon.melonApproachPoint(bot, found.data.point));
  assert.equal(approach.ok, true);
  assert.equal(typeof approach.data.point.floored, 'function');
  const stand = contract(melon.sawStandOffPoint(bot, saw));
  assert.equal(stand.ok, true);
  assert.equal(typeof stand.data.point.floored, 'function');
  assert.equal(typeof stand.data.saw.floored, 'function');

  // Без жёсткой опоры под ногами stand-off не предлагается.
  const noFloor = {
    entity: { position: { x: 14, y: 70, z: 10 } },
    blockAt(p) {
      if (!p || typeof p.floored !== 'function') throw new TypeError('нужна Vec3');
      return { type: 0, boundingBox: 'empty', position: p };
    },
  };
  const refused = contract(melon.sawStandOffPoint(noFloor, saw));
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /опоры|точки подхода/);
});

test('melon: подход к арбузу — не на #103/пашне, dist<=4.2 и без goTo если уже в зоне', async () => {
  const movement = require('../skills/movement');
  const target = { x: 2, y: 70, z: 2 };
  const world = new Map([
    ['2,70,2', { type: 103, metadata: 0, boundingBox: 'block' }],
    // Пашня на клетках ног рядом с арбузом — такие кандидаты отвергаются.
    ['1,70,1', { type: 60, boundingBox: 'empty' }],
    ['1,70,0', { type: 60, boundingBox: 'empty' }],
    ['0,70,1', { type: 1088, boundingBox: 'empty' }],
  ]);
  const farBot = makeBot(world, { x: -4, y: 70, z: -4 }, [], true);
  const found = contract(movement.findApproachPos(farBot, target));
  assert.equal(found.ok, true, found.reason || '');
  assert.equal(typeof found.data.point.floored, 'function');
  assert.ok(found.data.dist <= 4.2, `dist=${found.data.dist}`);
  assert.equal(found.data.alreadyThere, false);
  const at = farBot.blockAt(found.data.point);
  assert.ok(![103, 60, 1088].includes(Number(at.type)), 'не стоим на арбузе/пашне');
  assert.equal(found.data.support.type, 2, 'опора — твёрдый грунт');

  const goToPoints = [];
  let dug = 0;
  const harvested = contract(await melon.harvestMelon(farBot, {
    center: { x: 0, y: 70, z: 0 }, radius: 4,
    goTo: (b, point) => {
      goToPoints.push(point);
      b.entity.position = { x: point.x, y: point.y, z: point.z };
      return { ok: true, data: {} };
    },
    waitFor: (predicate) => predicate(),
    digBlockOnce: () => { dug++; return { ok: true, data: {} }; },
    collectLootOnce: async () => ({ ok: true, data: {} }),
  }));
  assert.equal(harvested.ok, true, harvested.reason || '');
  assert.equal(goToPoints.length, 1, 'один подход к найденной точке');
  assert.equal(typeof goToPoints[0].floored, 'function', 'в goTo уходит Vec3');
  assert.ok(dist(goToPoints[0], target) <= 4.2);
  assert.equal(dug, 1);

  // Уже в зоне копки на твёрдой опоре: goTo НЕ вызывается вообще.
  const nearBot = makeBot(world, { x: 0, y: 70, z: 0 }, [], true);
  const ready = contract(movement.findApproachPos(nearBot, target));
  assert.equal(ready.ok, true, ready.reason || '');
  assert.equal(ready.data.alreadyThere, true);
  let calledGoTo = false;
  const fromPlace = contract(await melon.harvestMelon(nearBot, {
    center: { x: 0, y: 70, z: 0 }, radius: 4,
    goTo: () => { calledGoTo = true; throw new Error('goTo не нужен'); },
    waitFor: (predicate) => predicate(),
    digBlockOnce: () => ({ ok: true, data: {} }),
    collectLootOnce: async () => ({ ok: true, data: {} }),
  }));
  assert.equal(fromPlace.ok, true, fromPlace.reason || '');
  assert.equal(calledGoTo, false);
});
