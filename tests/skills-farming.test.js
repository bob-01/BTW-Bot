'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const farming = require('../skills/farming');
const movement = require('../skills/movement');

const TEST_WEED_ID = 987654; // синтетический ID: подтверждённых ID сорняков в реестре НЕТ

function contract(result) {
  assert.equal(typeof result, 'object');
  assert.equal(typeof result.ok, 'boolean');
  if (result.ok === false) assert.equal(typeof result.reason, 'string');
  if (result.ok === true) assert.equal(typeof result.data, 'object');
  return result;
}

function worldBot(world, position) {
  const writes = [];
  const controls = [];
  const goToCalls = [];
  const blockCalls = [];
  const bot = {
    entity: { id: 7, position: position || { x: 0, y: 0, z: 0 } },
    goToCalls,
    // Счётчик + мгновенное «прибытие»: goTo из index.js тоже синхронно
    // запускает навигацию, а waitFor подтверждает прибытие в реальном боте.
    goTo(b, point) {
      assert.equal(b, bot);
      assert.equal(typeof point.floored, 'function', 'goal подхода — Vec3');
      goToCalls.push({ x: point.x, y: point.y, z: point.z });
      bot.entity.position = { x: point.x, y: point.y, z: point.z };
      return { ok: true, data: { started: true } };
    },
    client: { write(id, params) { writes.push({ id, params }); } },
    inventory: {
      items: () => [{ slot: 36, type: 362, count: 4 }],
      slots: Array.from({ length: 45 }, (_, i) => (i === 36 ? { type: 362, count: 4 } : null)),
    },
    heldItem: { type: 362, count: 4, metadata: 0, nbt: Buffer.alloc(0) },
    lookAt() {},
    setControlState(name, value) { controls.push([name, value]); },
    clickWindow(slot, button, mode, cb) { cb(null); },
    blockAt(p) {
      // Реальный bot.blockAt(): new Location(p) → p.floored(). Plain ловим.
      if (!p || typeof p.floored !== 'function') {
        throw new TypeError('blockAt: нужна Vec3 (absoluteVector.floored)');
      }
      blockCalls.push({ x: p.x, y: p.y, z: p.z });
      const b = world.get(`${p.x},${p.y},${p.z}`);
      return b ? Object.assign({ position: p }, b) : null;
    },
    writes,
    controls,
    blockCalls,
    listeners: {},
    on(name, fn) {
      if (!this.listeners[name]) this.listeners[name] = [];
      this.listeners[name].push(fn);
    },
    removeListener(name, fn) {
      this.listeners[name] = (this.listeners[name] || []).filter((f) => f !== fn);
    },
    emit(name, ...args) {
      (this.listeners[name] || []).slice().forEach((fn) => fn(...args));
    },
  };
  return bot;
}

const plain = (p) => ({ x: p.x, y: p.y, z: p.z });

const cell = (type, metadata, boundingBox) => {
  const b = { type };
  if (metadata != null) b.metadata = metadata;
  if (boundingBox) b.boundingBox = boundingBox;
  return b;
};

const tick = { setTimeout: (fn) => { fn(); return 0; } };

test('farming: контракт { ok, reason?, data? } у всех функций', async () => {
  contract(farming.scanGarden(null, { x: 0, y: 0, z: 0 }, 1));
  contract(farming.scanGarden(worldBot(new Map(), { x: 0, y: 0, z: 0 }), null, 1));
  contract(await farming.weedFarmBlock(worldBot(new Map()), null));
  contract(farming.harvestMatureCrop(worldBot(new Map()), null));
  contract(await farming.plantSeed(worldBot(new Map()), null, 362));
  const r = contract(farming.scanGarden(worldBot(new Map()), { x: 0, y: 0, z: 0 }, 1, { writeFile: false }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.data.counts, { weeds: 0, mature: 0, emptyFarmland: 0, growing: 0 });
});

test('farming: scanGarden разделяет пустую пашню, спелую/растущую культуру и сорняки', () => {
  const world = new Map([
    ['0,0,0', cell(60)],
    ['0,1,0', cell(0)],
    ['1,0,0', cell(204)],
    ['1,1,0', cell(59, 7)],
    ['-1,0,0', cell(1087)],
    ['-1,1,0', cell(241, 2)],
    ['0,0,1', cell(TEST_WEED_ID, 0)],
    ['0,0,-1', cell(1088)],
    ['0,1,-1', cell(12345, 1)], // неизвестный блок: только growing, не трогаем
  ]);
  const bot = worldBot(world);
  let text = null;
  const r = contract(farming.scanGarden(bot, { x: 0, y: 0, z: 0 }, 1, {
    weedIds: [TEST_WEED_ID],
    matureMeta: [7],
    writeFile: (s) => { text = s; },
  }));

  assert.equal(r.ok, true);
  assert.deepEqual(r.data.counts, { weeds: 1, mature: 1, emptyFarmland: 1, growing: 2 });
  assert.deepEqual(r.data.groups.weeds.map((v) => plain(v.pos)), [{ x: 0, y: 0, z: 1 }]);
  assert.deepEqual(r.data.groups.mature.map((v) => plain(v.pos)), [{ x: 1, y: 1, z: 0 }]);
  assert.deepEqual(r.data.groups.emptyFarmland.map((v) => plain(v.pos)), [{ x: 0, y: 1, z: 0 }]);
  assert.deepEqual(r.data.groups.growing.map((v) => plain(v.pos)), [
    { x: -1, y: 1, z: 0 }, { x: 0, y: 1, z: -1 },
  ]);
  assert.ok(bot.blockCalls.length > 0, 'скан ходит в мир');
  assert.ok(r.data.groups.weeds.every((v) => typeof v.pos.floored === 'function'),
    'weeds[].pos — Vec3, а не plain');
  assert.ok(text.includes('спелых=1'));
  assert.equal(bot.writes.length, 0);
  assert.equal(bot.controls.length, 0);
  assert.equal(typeof bot.writeRaw, 'undefined');
});

test('farming: без подтверждённой metadata всё неизвестное считается growing и не зреет', () => {
  const world = new Map([
    ['0,0,0', cell(60)],
    ['0,1,0', cell(59, 7)],
  ]);
  const bot = worldBot(world);
  const r = contract(farming.scanGarden(bot, { x: 0, y: 0, z: 0 }, 0, { writeFile: false }));
  assert.equal(r.data.counts.mature, 0);
  assert.equal(r.data.counts.growing, 1);
  assert.deepEqual(farming.MATURE_META, []);

  const harvested = contract(farming.harvestMatureCrop(bot, { x: 0, y: 1, z: 0 }, tick));
  assert.equal(harvested.ok, false);
  assert.equal(harvested.reason, 'незрелая культура');
  assert.equal(bot.writes.length, 0);
});

test('farming: harvestMatureCrop роет только спелую культуру, не пашню', () => {
  const world = new Map([
    ['0,0,0', cell(60)],
    ['0,1,0', cell(59, 2)],
  ]);
  const bot = worldBot(world);
  const growing = contract(farming.harvestMatureCrop(bot, { x: 0, y: 1, z: 0 }, {
    matureMeta: [7], ...tick,
  }));
  assert.equal(growing.ok, false);
  assert.equal(growing.reason, 'незрелая культура');
  assert.equal(bot.writes.length, 0);

  world.set('0,1,0', cell(59, 7));
  const mature = contract(farming.harvestMatureCrop(bot, { x: 0, y: 1, z: 0 }, {
    matureMeta: [7], ...tick,
  }));
  assert.equal(mature.ok, true);
  assert.deepEqual(bot.writes.map((w) => [w.id, w.params.status, w.params.y]), [
    [0x0e, 0, 1], [0x0e, 1, 1],
  ]);
  assert.equal(bot.writes.some((w) => w.params.y === 0), false);
  assert.equal(bot.controls.length, 0);
  assert.equal(typeof bot.writeRaw, 'undefined');
});

test('farming: plantSeed требует пустоту над пашней и ПКМ в верх грядки', async () => {
  const world = new Map([
    ['0,0,0', cell(60)],
    ['0,1,0', cell(0)],
    ['1,0,0', cell(204)],
    ['1,1,0', cell(1089, 7, 'empty')], // модовая культура тоже empty-бокс
  ]);
  const bot = worldBot(world);
  const planted = contract(await farming.plantSeed(bot, { x: 0, y: 0, z: 0 }, 362, tick));
  assert.equal(planted.ok, true);
  assert.deepEqual(bot.writes.map((w) => w.id), [0x10, 0x12, 0x0f]);
  const place = bot.writes.find((w) => w.id === 0x0f).params;
  assert.deepEqual([place.x, place.y, place.z, place.direction], [0, 0, 0, 1]);
  assert.equal(bot.controls.length, 0);

  const occupied = worldBot(world);
  const refused = contract(await farming.plantSeed(occupied, { x: 1, y: 0, z: 0 }, 362, tick));
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'над пашней не пусто');
  assert.equal(occupied.writes.length, 0);

  const notSoil = contract(await farming.plantSeed(worldBot(world), { x: 5, y: 0, z: 5 }, 362, tick));
  assert.equal(notSoil.ok, false);
  assert.equal(notSoil.reason, 'не пашня');
});

test('farming: все действия ограничиваются радиусом 4.5 и не прыгают', async () => {
  const weedAt = (x) => new Map([[`${x},0,0`, cell(TEST_WEED_ID)]]);
  const nearBot = worldBot(weedAt(4));
  const near = contract(await farming.weedFarmBlock(nearBot, { x: 4, y: 0, z: 0 }, {
    weedIds: [TEST_WEED_ID], ...tick,
  }));
  assert.equal(near.ok, true);
  assert.equal(near.data.jump, false);

  const farBot = worldBot(weedAt(5));
  const far = contract(await farming.weedFarmBlock(farBot, { x: 5, y: 0, z: 0 }, {
    weedIds: [TEST_WEED_ID], ...tick,
  }));
  assert.equal(far.ok, false);
  assert.equal(far.reason, 'слишком далеко');
  assert.equal(far.data.dist, 5);
  assert.equal(farBot.writes.length, 0);

  const cropWorld = new Map([['4,0,0', cell(59, 7)]]);
  const cropBot = worldBot(cropWorld);
  assert.equal(farming.harvestMatureCrop(cropBot, { x: 4, y: 0, z: 0 }, {
    matureMeta: [7], ...tick,
  }).ok, true);
  assert.equal(farming.harvestMatureCrop(cropBot, { x: 5, y: 0, z: 0 }, {
    matureMeta: [7], ...tick,
  }).reason, 'слишком далеко');

  const wrongCategory = contract(await farming.weedFarmBlock(nearBot, { x: 4, y: 0, z: 0 }, {
    category: 'mature', weedIds: [TEST_WEED_ID], ...tick,
  }));
  assert.equal(wrongCategory.ok, false);
  assert.equal(wrongCategory.reason, 'не сорняк');
  assert.deepEqual(farming.MAX_REACH, 4.5);
  assert.equal(nearBot.controls.length, 0);
  assert.equal(cropBot.controls.length, 0);
});

test('farming: прополка шлёт 0x10/0x12/0x0f пустой рукой и НЕ шлёт 0x0e', async () => {
  const pos = { x: 1, y: 0, z: 0 };
  const world = new Map([['1,0,0', cell(TEST_WEED_ID, 3)]]);
  const bot = worldBot(world);
  const r = contract(await farming.weedFarmBlock(bot, pos, {
    category: 'weeds', expectedType: TEST_WEED_ID, expectedMeta: 3, ...tick,
  }));

  assert.equal(r.ok, true);
  assert.deepEqual(bot.writes.map((w) => w.id), [0x10, 0x12, 0x0f]);
  assert.equal(bot.writes.find((w) => w.id === 0x10).params.slotId, 1);
  const place = bot.writes.find((w) => w.id === 0x0f).params;
  assert.equal(place.heldItem.id, -1);
  assert.equal(place.direction, 1);
  assert.deepEqual([place.cursorX, place.cursorY, place.cursorZ], [8, 8, 8]);
  assert.equal(bot.writes.some((w) => w.id === 0x0e), false);
  assert.deepEqual([r.data.clicked, r.data.type, r.data.metadata], [true, TEST_WEED_ID, 3]);
  assert.equal(typeof r.data.confirmed, 'boolean');
  assert.equal((bot.listeners.blockUpdate || []).length, 0); // отписка после клика
});

test('farming: расхождение type/meta с ожидаемыми отменяет клик даже для category=weeds', async () => {
  const pos = { x: 1, y: 0, z: 0 };
  const world = new Map([['1,0,0', cell(TEST_WEED_ID, 3)]]);
  const cases = [
    { expectedType: 999, expectedMeta: 3 },
    { expectedType: TEST_WEED_ID, expectedMeta: 4 },
  ];
  for (const expected of cases) {
    const bot = worldBot(world);
    const r = contract(await farming.weedFarmBlock(bot, pos, Object.assign({
      category: 'weeds', ...tick,
    }, expected)));
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'сорняк изменился');
    assert.equal(bot.writes.length, 0);
  }
});

function controlledTimer() {
  const timers = [];
  return {
    timers,
    setTimeout: (fn, ms) => { timers.push({ fn, ms, cancelled: false }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].cancelled = true; },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('farming: нет 0x35 за 600 мс — не провал и без второго ПКМ', async () => {
  const pos = { x: 1, y: 0, z: 0 };
  const world = new Map([['1,0,0', cell(TEST_WEED_ID, 3)]]);
  const bot = worldBot(world);
  const clock = controlledTimer();
  const p = farming.weedFarmBlock(bot, pos, Object.assign({
    category: 'weeds', expectedType: TEST_WEED_ID, expectedMeta: 3,
  }, clock));
  await flush();

  assert.equal(bot.writes.filter((w) => w.id === 0x0f).length, 1);
  assert.equal(clock.timers.length, 1);
  assert.equal(clock.timers[0].ms, 600);

  clock.timers[0].fn(); // таймаут, 0x35 так и не пришёл
  const unchanged = contract(await p);
  assert.equal(unchanged.ok, true);
  assert.equal(unchanged.data.confirmed, false); // блок тот же — по факту не подтверждено
  assert.equal(bot.writes.filter((w) => w.id === 0x0f).length, 1);
  assert.equal(bot.writes.some((w) => w.id === 0x0e), false);

  // Если за время ожидания блок реально изменился — confirmed=true, без повторного клика.
  const bot2 = worldBot(new Map([['1,0,0', cell(TEST_WEED_ID, 3)]]));
  const clock2 = controlledTimer();
  const p2 = farming.weedFarmBlock(bot2, pos, Object.assign({
    category: 'weeds', expectedType: TEST_WEED_ID, expectedMeta: 3,
  }, clock2));
  await flush();
  bot2.blockAt = () => ({ type: 0, metadata: 0, position: pos });
  clock2.timers[0].fn();
  const changed = contract(await p2);
  assert.equal(changed.ok, true);
  assert.equal(changed.data.confirmed, true);
  assert.equal(bot2.writes.filter((w) => w.id === 0x0f).length, 1);
});

test('farming: 0x35 по позиции приходит до таймаута и снимает подписку', async () => {
  const pos = { x: 1, y: 0, z: 0 };
  const bot = worldBot(new Map([['1,0,0', cell(TEST_WEED_ID, 3)]]));
  const clock = controlledTimer();
  const p = farming.weedFarmBlock(bot, pos, Object.assign({
    category: 'weeds', expectedType: TEST_WEED_ID, expectedMeta: 3,
  }, clock));
  await flush();

  bot.emit('blockUpdate',
    { type: TEST_WEED_ID, metadata: 3, position: { ...pos } },
    { type: 0, metadata: 0, position: { ...pos } });
  const r = contract(await p);
  assert.equal(r.ok, true);
  assert.equal(r.data.confirmed, true);
  assert.equal(clock.timers[0].cancelled, true);
  assert.equal((bot.listeners.blockUpdate || []).length, 0);
  assert.equal(bot.writes.filter((w) => w.id === 0x0f).length, 1);
});

test('farming: plantSeed не шлёт 0x0f, пока equipById не подтверждён', async () => {
  const world = new Map([['0,0,0', cell(60)], ['0,1,0', cell(0)]]);
  const bot = worldBot(world);
  bot.inventory.slots[36] = null;
  bot.inventory.slots[50] = { type: 362, count: 4 };
  bot.inventory.items = () => [{ slot: 50, type: 362, count: 4 }];

  let release = null;
  const waitFor = () => new Promise((resolve) => { release = () => resolve(true); });
  const p = farming.plantSeed(bot, { x: 0, y: 0, z: 0 }, 362, { waitFor });
  await flush();

  assert.deepEqual(bot.writes.map((w) => w.id), [0x10]); // 0x10 переноса, но ещё нет 0x0f
  assert.equal(bot.writes.some((w) => w.id === 0x0f), false);
  bot.inventory.slots[36] = { type: 362, count: 4 };
  release();

  const r = contract(await p);
  assert.equal(r.ok, true);
  assert.deepEqual(bot.writes.map((w) => w.id), [0x10, 0x12, 0x0f]);
  const place = bot.writes.find((w) => w.id === 0x0f).params;
  assert.equal(place.heldItem.id, 362); // семена заданы явно, не bot.heldItem
});

test('farming: plantSeed не шлёт 0x0f, если слот не подтверждён сервером', async () => {
  const world = new Map([['0,0,0', cell(60)], ['0,1,0', cell(0)]]);
  const bot = worldBot(world);
  bot.inventory.slots[36] = null;
  bot.inventory.slots[50] = { type: 362, count: 4 };
  bot.inventory.items = () => [{ slot: 50, type: 362, count: 4 }];
  const r = contract(await farming.plantSeed(bot, { x: 0, y: 0, z: 0 }, 362, {
    waitFor: () => Promise.resolve(false),
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'экипировка не подтверждена');
  assert.equal(bot.writes.some((w) => w.id === 0x0f), false);
});

const approachDeps = (bot) => ({
  findApproachPos: movement.findApproachPos,
  goTo: bot.goTo,
});

test('farming: цель на культуре → подход на approachPos, не на пашне, затем dig', () => {
  const world = new Map([
    ['4,0,0', cell(60)],
    ['4,1,0', cell(59, 7)],
    ['3,0,0', cell(2, null, 'block')],
    ['3,1,0', cell(60, null, 'empty')], // пашня как клетка ног — отвергается
    ['3,2,0', cell(0, null, 'empty')],
    ['2,0,0', cell(2, null, 'block')],
    ['2,1,0', cell(0, null, 'empty')],
    ['2,2,0', cell(0, null, 'empty')],
  ]);
  const bot = worldBot(world, { x: -3, y: 1, z: 0 });
  const r = contract(farming.harvestMatureCrop(bot, { x: 4, y: 1, z: 0 }, Object.assign({
    matureMeta: [7],
  }, approachDeps(bot), tick)));

  assert.equal(r.ok, true, r.reason || '');
  assert.deepEqual(bot.goToCalls, [{ x: 2, y: 1, z: 0 }], 'подошли не на пашню');
  assert.ok(Math.hypot(2 - 4, 0) <= farming.MAX_REACH);
  assert.ok(bot.writes.some((w) => w.id === 0x0e), 'копка после подхода');
  assert.equal(bot.controls.length, 0);
});

test('farming: #1088 как опора отвергается; твёрдый грунт принимается', () => {
  const target = { x: 4, y: 1, z: 0 };
  const world = new Map([
    ['3,0,0', cell(1088, null, 'block')],
    ['3,1,0', cell(0, null, 'empty')],
    ['3,2,0', cell(0, null, 'empty')],
  ]);
  const bot = worldBot(world, { x: -3, y: 1, z: 0 });
  const bad = contract(movement.findApproachPos(bot, target));
  assert.equal(bad.ok, false, 'пашня #1088 не является опорой');
  assert.match(bad.reason, /точки подхода/);

  // Кандидат на XZ-дистанции 2 бл. (1 бл. < minDist=1.2 не рассматривается).
  world.set('6,0,0', cell(2, null, 'block'));
  world.set('6,1,0', cell(0, null, 'empty'));
  world.set('6,2,0', cell(0, null, 'empty'));
  const good = contract(movement.findApproachPos(bot, target));
  assert.equal(good.ok, true, good.reason || '');
  assert.equal(typeof good.data.point.floored, 'function');
  assert.deepEqual(
    [good.data.point.x, good.data.point.y, good.data.point.z], [6, 1, 0]);
  assert.equal(good.data.support.type, 2);
  assert.equal(bot.goToCalls.length, 0, 'поиск точки сам не двигает бота');
});

test('farming: dist>4.2 → goTo ровно 1 раз, затем useBlock/dig', async () => {
  // Прополка: ПКМ только после подхода.
  {
    const bot = worldBot(new Map([
      ['6,1,0', cell(TEST_WEED_ID, 3, 'empty')],
      ['4,0,0', cell(2, null, 'block')],
      ['4,1,0', cell(0, null, 'empty')],
      ['4,2,0', cell(0, null, 'empty')],
    ]), { x: 0, y: 1, z: 0 });
    const r = contract(await farming.weedFarmBlock(bot, { x: 6, y: 1, z: 0 }, Object.assign({
      category: 'weeds', expectedType: TEST_WEED_ID, expectedMeta: 3,
    }, approachDeps(bot), tick)));
    assert.equal(r.ok, true, r.reason || '');
    assert.deepEqual(bot.goToCalls, [{ x: 4, y: 1, z: 0 }]);
    assert.equal(bot.writes.filter((w) => w.id === 0x0f).length, 1);
    assert.equal(bot.writes.some((w) => w.id === 0x0e), false, 'сорняк не копается');
  }

  // Спелая культура: ЛКМ только после подхода.
  {
    const bot = worldBot(new Map([
      ['6,1,0', cell(59, 7)],
      ['4,0,0', cell(2, null, 'block')],
      ['4,1,0', cell(0, null, 'empty')],
      ['4,2,0', cell(0, null, 'empty')],
    ]), { x: 0, y: 1, z: 0 });
    const r = contract(farming.harvestMatureCrop(bot, { x: 6, y: 1, z: 0 }, Object.assign({
      matureMeta: [7],
    }, approachDeps(bot), tick)));
    assert.equal(r.ok, true, r.reason || '');
    assert.deepEqual(bot.goToCalls, [{ x: 4, y: 1, z: 0 }]);
    assert.ok(bot.writes.some((w) => w.id === 0x0e));
  }

  // Посев: ПКМ по пашне только после подхода.
  {
    const bot = worldBot(new Map([
      ['6,0,0', cell(60)],
      ['6,1,0', cell(0, null, 'empty')],
      ['4,-1,0', cell(2, null, 'block')],
      ['4,0,0', cell(0, null, 'empty')],
      ['4,1,0', cell(0, null, 'empty')],
    ]), { x: 0, y: 0, z: 0 });
    const r = contract(await farming.plantSeed(bot, { x: 6, y: 0, z: 0 }, 362,
      Object.assign({}, approachDeps(bot), tick)));
    assert.equal(r.ok, true, r.reason || '');
    assert.deepEqual(bot.goToCalls, [{ x: 4, y: 0, z: 0 }]);
    assert.equal(bot.writes.filter((w) => w.id === 0x0f).length, 1);
  }
});

test('farming: scanGarden и действия передают Vec3 в blockAt/useBlock/dig/goTo', async () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'farming.js'), 'utf8');
  assert.match(src, /const vec3 = \(p\) => new Vec3/);
  assert.match(src, /const p = new Vec3\(cx \+ dx/);
  assert.match(src, /const above = new Vec3\(p\.x, p\.y \+ 1/);
  assert.ok((src.match(/pos = vec3\(pos\)/g) || []).length >= 3,
    'прополка/копка/посев нормализуют входную координату');
  const blocksSrc = fs.readFileSync(path.join(__dirname, '..', 'skills', 'blocks.js'), 'utf8');
  assert.ok((blocksSrc.match(/blockPos = vec3\(pos\)/g) || []).length >= 2,
    'useBlock/digBlockOnce — последний рубеж нормализации');
  assert.match(blocksSrc, /cursorX: 8, cursorY: 8, cursorZ: 8/);

  // Скан с plain-центром: строгий мок упадёт на любом plain p/above.
  const world = new Map([
    ['0,0,0', cell(60)],
    ['0,1,0', cell(0, null, 'empty')],
    ['1,1,0', cell(59, 7)],
    ['0,0,1', cell(TEST_WEED_ID)],
  ]);
  const bot = worldBot(world, { x: 0, y: 1, z: 0 });
  const scanned = contract(farming.scanGarden(bot, plain({ x: 0, y: 0, z: 0 }), 1, {
    weedIds: [TEST_WEED_ID], matureMeta: [7], writeFile: false,
  }));
  assert.equal(scanned.ok, true);
  assert.ok(bot.blockCalls.length > 0);
  assert.ok(scanned.data.groups.weeds.every((v) => typeof v.pos.floored === 'function'));

  // Прополка получает plain pos из групп скана — векторизуется на входе.
  const weedPos = plain({ x: 0, y: 0, z: 1 });
  const weeder = worldBot(world, { x: 0, y: 1, z: 0 });
  const weeded = contract(await farming.weedFarmBlock(weeder, weedPos, Object.assign({
    category: 'weeds', expectedType: TEST_WEED_ID, weedIds: [TEST_WEED_ID],
  }, tick)));
  assert.equal(weeded.ok, true, weeded.reason || '');
  assert.ok(weeder.blockCalls.length > 0, 'blockAt вызывался');
  assert.ok(weeder.writes.some((w) => w.id === 0x0f), 'useBlock получил Vec3');
});
