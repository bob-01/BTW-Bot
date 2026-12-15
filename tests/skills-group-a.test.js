'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const protocol = require('../node_modules/minecraft-protocol/lib/protocol');

const skillSurvival = require('../skills/survival');
const skillInventory = require('../skills/inventory');
const skillBlocks = require('../skills/blocks');
const skillChest = require('../skills/chest');

function contract(result) {
  assert.equal(typeof result, 'object');
  assert.equal(typeof result.ok, 'boolean');
  if (result.ok === false) assert.equal(typeof result.reason, 'string');
  if (result.ok === true) assert.equal(typeof result.data, 'object');
  return result;
}

function fakeClient() {
  return {
    writes: [],
    write(id, params) { this.writes.push({ id, params }); },
  };
}

test('контракт { ok, reason?, data? } у всех функций Группы А', () => {
  contract(skillSurvival.scanThreats({ entity: { position: { x: 0, y: 0, z: 0 } }, entities: {} }));
  contract(skillSurvival.isHostileMob(null));
  contract(skillInventory.isFood({ type: 361 }));
  contract(skillInventory.hasFreeSlots({ inventory: { slots: [] } }, 1));
  contract(skillBlocks.findNearestBlock({ blockAt: () => null }, [1], 1));
  contract(skillChest.readChestSlots(null));
});

test('survival: житель #120 profession 0..4 без оружия мирный, одержимый — враг', () => {
  const deps = {
    passives: new Set([120]),
    itemNames: { 350: { name: 'fish' } },
    approach: new Map(),
  };
  const peaceful = { id: 1, type: 'mob', mobTypeId: 120, metadata: { 16: 2 },
    heldItem: { id: -1 }, position: { x: 1, y: 0, z: 0 } };
  const armed = Object.assign({}, peaceful, { id: 2, heldItem: { id: 276 } });
  const possessed = Object.assign({}, peaceful, { id: 3, metadata: { 16: 5 } });

  assert.equal(skillSurvival.isHostileMob(peaceful, deps).data.hostile, false);
  assert.equal(skillSurvival.isHostileMob(armed, deps).data.hostile, true);
  assert.equal(skillSurvival.isHostileMob(possessed, deps).data.hostile, true);

  const approaching = Object.assign({}, peaceful, { id: 4, velocity: { x: 0.4, z: 0 } });
  const approach = new Map([[4, 2]]);
  const scan = contract(skillSurvival.scanThreats({
    entity: { position: { x: 0, y: 0, z: 0 } },
    entities: { 4: approaching },
  }, { approach, trackApproach: false, radius: 12, dy: 4, deps }));
  assert.equal(scan.data.threats, 1);
  assert.equal(scan.data.nearest.entityType, 120);

  const noThreat = skillSurvival.scanThreats({
    entity: { position: { x: 0, y: 0, z: 0 } },
    entities: { 5: peaceful },
  }, { radius: 12, dy: 4, passives: new Set([120]), itemNames: deps.itemNames, approach: new Map() });
  assert.equal(noThreat.data.threats, 0);
});

test('survival: счётчик сближения жителя ведётся только при trackApproach', () => {
  const e = { id: 9, type: 'mob', mobTypeId: 120, metadata: { 16: 1 }, heldItem: { id: -1 },
    position: { x: 3, y: 0, z: 0 }, velocity: { x: 0.2, z: 0 } };
  const bot = { entity: { position: { x: 0, y: 0, z: 0 } }, entities: { 9: e } };
  const approach = new Map();
  const lastDist = new Map([[9, 3.2]]);
  const deps = { passives: new Set([120]), itemNames: {}, approach };

  skillSurvival.scanThreats(bot, { center: bot.entity.position, trackApproach: false,
    approach, lastDist, ...deps });
  assert.equal(approach.has(9), false);

  skillSurvival.scanThreats(bot, { center: bot.entity.position, trackApproach: true,
    approach, lastDist, ...deps });
  assert.equal(approach.get(9), 1);
});

test('inventory: ID еды из btw-food-ids.json и формат .type', () => {
  const r = contract(skillInventory.isFood({ type: 361, count: 2 }));
  assert.equal(r.data.food, true);
  assert.equal(skillInventory.isFood({ type: 1 }).data.food, false);
  assert.equal(skillInventory.FOOD_IDS.has(361), true);
});

test('inventory: TOXIC_FOOD_IDS — подтверждённые яды и исключения', () => {
  [367, 375, 394, 365, 501, 22518, 22499, 376].forEach((id) => {
    assert.equal(skillInventory.TOXIC_FOOD_IDS.has(id), true, `#${id} должен быть в списке ядов`);
  });
  // Безопасная еда (в т.ч. арбуз и похлёбка) в список НЕ входит.
  // Сырой/жареный кебаб (#22509/#22510) тоже НЕ яд: доказательств отравления нет.
  [360, 22512, 363, 319, 349, 22509, 22510].forEach((id) => {
    assert.equal(skillInventory.TOXIC_FOOD_IDS.has(id), false, `#${id} не должен быть ядом`);
  });
});

test('inventory: hasFreeSlots считает пустые слоты и проверяет минимум', () => {
  const slots = Array.from({ length: 45 }, (_, i) => (i === 36 || i === 40 ? null : { type: i + 1 }));
  const good = contract(skillInventory.hasFreeSlots({ inventory: { slots } }, 2));
  assert.equal(good.ok, true);
  assert.deepEqual(good.data.slots, [36, 40]);
  const bad = contract(skillInventory.hasFreeSlots({ inventory: { slots } }, 3));
  assert.equal(bad.ok, false);
  assert.equal(bad.data.free, 2);
});

test('inventory: equipById пишет 0x10 и не трогает writeRaw', () => {
  const client = fakeClient();
  const bot = {
    client,
    inventory: { items: () => [{ slot: 37, type: 361, count: 3 }], slots: [] },
  };
  const r = contract(skillInventory.equipById(bot, 361));
  assert.equal(r.ok, true);
  assert.equal(r.data.slotId, 1);
  assert.deepEqual(client.writes, [{ id: 0x10, params: { slotId: 1 } }]);
  assert.equal(skillInventory.equipById(bot, 999).ok, false);
});

test('inventory: eatBestFood отправляет 0x10 и 0x0f через client.write (6 байт курсора)', () => {
  const client = fakeClient();
  let eating = false;
  const bot = {
    client,
    quickBarSlot: 0,
    inventory: {
      items: () => [{ slot: 36, type: 361, count: 4 }],
      slots: Array.from({ length: 45 }, () => null),
    },
  };
  let done = null;
  const r = contract(skillInventory.eatBestFood(bot, {
    isEating: () => eating,
    setEating: (v) => { eating = v; },
    onDone: (err, food) => { done = { err, food }; },
    setTimeout: (fn) => { fn(); return 0; },
    holdMs: 1,
  }));
  assert.equal(r.ok, true);
  assert.deepEqual(client.writes.map((w) => w.id), [0x10, 0x0f]);
  assert.deepEqual(client.writes[0].params, { slotId: 0 });
  const place = client.writes[1].params;
  assert.equal(place.heldItem.id, 361);
  assert.equal(place.cursorX, 0);

  const buf = protocol.createPacketBuffer(0x0f, place, false);
  assert.equal(buf.length, 24);
  assert.equal(buf.readInt16BE(buf.length - 6), 0);
  assert.equal(buf.readInt16BE(buf.length - 4), 0);
  assert.equal(buf.readInt16BE(buf.length - 2), 0);
  assert.equal(done.err, null);
  assert.equal(done.food.type, 361);
  assert.equal(eating, false);
});

test('inventory: жареный кебаб #22510 — безопасная еда из рантайм-реестра', () => {
  const r = contract(skillInventory.isFood({ type: 22510, count: 1 }));
  assert.equal(r.data.food, true);
  assert.equal(r.data.source, 'id');
  assert.equal(skillInventory.FOOD_IDS.has(22510), true);

  const client = fakeClient();
  let eating = false;
  let done = null;
  const bot = {
    client,
    quickBarSlot: 0,
    inventory: {
      items: () => [{ slot: 36, type: 22510, count: 1 }],
      slots: Array.from({ length: 45 }, () => null),
    },
  };
  const res = contract(skillInventory.eatBestFood(bot, {
    isEating: () => eating,
    setEating: (v) => { eating = v; },
    onDone: (err, food) => { done = { err, food }; },
    setTimeout: (fn) => { fn(); return 0; },
    holdMs: 1,
  }));
  assert.equal(res.ok, true);
  assert.deepEqual(client.writes.map((w) => w.id), [0x10, 0x0f]);
  assert.deepEqual(client.writes[0].params, { slotId: 0 });
  assert.equal(client.writes[1].params.heldItem.id, 22510);
  assert.equal(done.err, null);
  assert.equal(done.food.type, 22510);
  assert.equal(eating, false);
});

test('inventory: только токсичная еда #367 → only_toxic_food без пакетов и без setEating', () => {
  const client = fakeClient();
  let eating = false;
  let done = null;
  const r = contract(skillInventory.eatBestFood({
    client,
    inventory: {
      items: () => [{ slot: 36, type: 367, count: 16, metadata: 0 }],
      slots: Array.from({ length: 45 }, () => null),
    },
  }, {
    isEating: () => eating,
    setEating: (v) => { eating = v; },
    onDone: (err, food) => { done = { err, food }; },
    setTimeout: (fn) => { fn(); return 0; },
  }));
  assert.equal(r.ok, false, 'токсичная еда отклоняется');
  assert.equal(r.reason, 'only_toxic_food');
  assert.deepEqual(r.data.toxic, [367]);
  assert.deepEqual(client.writes, [], 'до earlyFail никаких 0x10/0x0f');
  assert.equal(eating, false, 'setEating(true) не вызывался');
  assert.equal(done.err && done.err.message, 'only_toxic_food');
  assert.equal(done.food, undefined);
});

test('inventory: #367 + безопасный арбуз #360 → выбран #360, пакеты 0x10 и 0x0f', () => {
  const client = fakeClient();
  let eating = false;
  let done = null;
  const r = contract(skillInventory.eatBestFood({
    client,
    quickBarSlot: 0,
    inventory: {
      items: () => [
        { slot: 36, type: 367, count: 16, metadata: 0 },
        { slot: 37, type: 360, count: 2, metadata: 0 },
      ],
      slots: Array.from({ length: 45 }, () => null),
    },
  }, {
    isEating: () => eating,
    setEating: (v) => { eating = v; },
    onDone: (err, food) => { done = { err, food }; },
    setTimeout: (fn) => { fn(); return 0; },
    holdMs: 1,
  }));
  assert.equal(r.ok, true);
  assert.deepEqual(client.writes.map((w) => w.id), [0x10, 0x0f]);
  assert.deepEqual(client.writes[0].params, { slotId: 1 });
  assert.equal(client.writes[1].params.heldItem.id, 360);
  assert.equal(done.err, null);
  assert.equal(done.food.type, 360);
});

test('inventory: allowToxic:true сохраняет старое поведение и ест #367', () => {
  const client = fakeClient();
  let eating = false;
  let done = null;
  const r = contract(skillInventory.eatBestFood({
    client,
    quickBarSlot: 0,
    inventory: {
      items: () => [{ slot: 36, type: 367, count: 16, metadata: 0 }],
      slots: Array.from({ length: 45 }, () => null),
    },
  }, {
    allowToxic: true,
    isEating: () => eating,
    setEating: (v) => { eating = v; },
    onDone: (err, food) => { done = { err, food }; },
    setTimeout: (fn) => { fn(); return 0; },
    holdMs: 1,
  }));
  assert.equal(r.ok, true);
  assert.deepEqual(client.writes.map((w) => w.id), [0x10, 0x0f]);
  assert.equal(client.writes[1].params.heldItem.id, 367);
  assert.equal(done.err, null);
  assert.equal(done.food.type, 367);
  assert.equal(eating, false);
});

test('inventory: eatBestFood не начинает повтор, пока идёт приём пищи', () => {
  const r = contract(skillInventory.eatBestFood({ client: fakeClient(), inventory: { items: () => [] } }, {
    isEating: () => true,
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'уже ем');
});

test('blocks: findNearestBlock ищет ближайший ID в радиусе', () => {
  const world = new Map([
    ['1,0,0', { type: 1035, position: { x: 1, y: 0, z: 0 } }],
    ['5,0,0', { type: 1035, position: { x: 5, y: 0, z: 0 } }],
    ['2,0,0', { type: 58, position: { x: 2, y: 0, z: 0 } }],
  ]);
  const bot = {
    entity: { position: { x: 0, y: 0, z: 0 } },
    blockAt: (p) => world.get(`${p.x},${p.y},${p.z}`) || null,
  };
  const found = contract(skillBlocks.findNearestBlock(bot, [1035], 8, { dyMin: 0, dyMax: 0 }));
  assert.equal(found.data.block.type, 1035);
  assert.equal(found.data.point.x, 1);
  assert.equal(found.data.dist, 1);
  assert.equal(skillBlocks.findNearestBlock(bot, [999], 8).ok, false);
});

test('blocks: useBlock ограничивает дистанцию 4.5 и шлёт 0x0f с short-курсором', () => {
  const client = fakeClient();
  const pos = { x: 4, y: 0, z: 0, offset: (x, y, z) => ({ x: pos.x + x, y: pos.y + y, z: pos.z + z }) };
  const bot = {
    client,
    entity: { id: 7, position: { x: 0, y: 0, z: 0 } },
    blockAt: (p) => ({ type: 1035, position: p }),
    lookAt() {},
    heldItem: { type: 350, count: 1, metadata: 0, nbt: Buffer.alloc(0) },
  };
  const near = contract(skillBlocks.useBlock(bot, pos, 1));
  assert.equal(near.ok, true);
  assert.equal(near.data.cursorBytes, 6);
  assert.equal(near.data.max, 4.5);
  const place = client.writes.find((w) => w.id === 0x0f);
  const buf = protocol.createPacketBuffer(0x0f, place.params, false);
  assert.equal(buf.length, 24);
  assert.deepEqual([
    buf.readInt16BE(buf.length - 6),
    buf.readInt16BE(buf.length - 4),
    buf.readInt16BE(buf.length - 2),
  ], [8, 8, 8]);
  assert.equal(client.writes.some((w) => w.id === 0x12), true);

  const far = contract(skillBlocks.useBlock(bot, { x: 5, y: 0, z: 0 }, 1));
  assert.equal(far.ok, false);
  assert.equal(far.data.dist, 5);
  assert.equal(client.writes.filter((w) => w.id === 0x0f).length, 1);
});

test('blocks: useBlock emptyHand даёт heldItem.id=-1, direction=1, курсор 6 байт', () => {
  const client = fakeClient();
  const pos = { x: 1, y: 0, z: 0 };
  const bot = {
    client,
    entity: { id: 7, position: { x: 0, y: 0, z: 0 } },
    blockAt: (p) => ({ type: 1035, position: p }),
    lookAt() {},
    heldItem: { type: 362, count: 4, metadata: 0, nbt: Buffer.alloc(0) },
  };
  const r = contract(skillBlocks.useBlock(bot, pos, 6, { emptyHand: true }));
  assert.equal(r.ok, true);
  const place = client.writes.find((w) => w.id === 0x0f).params;
  assert.equal(place.heldItem.id, -1);
  assert.equal(place.direction, 1);
  const buf = protocol.createPacketBuffer(0x0f, place, false);
  assert.deepEqual([
    buf.readInt16BE(buf.length - 6),
    buf.readInt16BE(buf.length - 4),
    buf.readInt16BE(buf.length - 2),
  ], [8, 8, 8]);
  assert.equal(client.writes.some((w) => w.id === 0x0e), false);

  const override = contract(skillBlocks.useBlock(bot, pos, 1, {
    heldItemOverride: { id: 999, itemCount: 1, itemDamage: 0, nbtData: Buffer.alloc(0) },
  }));
  assert.equal(override.ok, true);
  assert.equal(client.writes.filter((w) => w.id === 0x0f)[1].params.heldItem.id, 999);
});

test('blocks: digBlockOnce отправляет 0x0e start/stop', () => {
  const client = fakeClient();
  const pos = { x: 1, y: 0, z: 0 };
  const bot = { client, entity: { position: { x: 0, y: 0, z: 0 } } };
  const r = contract(skillBlocks.digBlockOnce(bot, pos, { setTimeout: (fn) => { fn(); return 0; } }));
  assert.equal(r.ok, true);
  assert.deepEqual(client.writes.map((w) => [w.id, w.params.status]), [[0x0e, 0], [0x0e, 1]]);
  assert.equal(skillBlocks.digBlockOnce(bot, { x: 6, y: 0, z: 0 }).ok, false);
});

test('chest: readChestSlots читает .type в слотах 0..26 и 36..44', () => {
  const slots = Array.from({ length: 45 }, () => null);
  slots[0] = { id: 111, type: 361, count: 2 };
  slots[26] = { id: 222, type: 22325, count: 1 };
  slots[27] = { id: 333, type: 999, count: 1 };
  slots[36] = { id: 444, type: 350, count: 5 };
  slots[44] = { id: 555, type: 260, count: 1 };
  const r = contract(skillChest.readChestSlots({ id: 2, slots }));
  assert.equal(r.ok, true);
  assert.equal(r.data.chest.length, 27);
  assert.equal(r.data.inventory.length, 9);
  assert.equal(r.data.chest[0].type, 361);
  assert.equal(r.data.chest[26].type, 22325);
  assert.equal(r.data.inventory[0].type, 350);
  assert.equal(r.data.inventory[8].type, 260);
  assert.equal(r.data.inventory[0].item.id, 444); // .type — источник истины, .id — нет
  assert.equal(r.data.chest[5].empty, true);
});

test('chest: storeItems требует #1035 и переносит всё, кроме keepItemIds', () => {
  const slots = Array.from({ length: 45 }, () => null);
  slots[0] = { type: 350, count: 1 };
  slots[36] = { type: 361, count: 4 };
  slots[37] = { type: 260, count: 1 };
  const moves = [];
  const bot = {
    inventory: {},
    entity: { position: { x: 0, y: 0, z: 0 } },
    blockAt: () => ({ type: skillChest.CHEST_ID }),
    currentWindow: { id: 2, inventorySlotStart: 36, slots },
    clickWindow: (slot, button, mode, cb) => { moves.push(slot); cb(null); },
  };
  assert.equal(skillChest.CHEST_ID, 1035);
  const r = contract(skillChest.storeItems(bot, { x: 1, y: 0, z: 0 }, [361], {
    onDone: () => {},
  }));
  assert.equal(r.ok, true);
  assert.deepEqual(moves, [37, 1]);
  assert.equal(r.data.stored.length, 1);
  assert.equal(r.data.stored[0].type, 260);

  const bad = contract(skillChest.storeItems({ blockAt: () => ({ type: 1 }) },
    { x: 1, y: 0, z: 0 }, []));
  assert.equal(bad.ok, false);
});
