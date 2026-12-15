'use strict';

// ensureEmptyHand must never toss the held stack. mineflayer equipEmpty()
// calls bot.tossStack(bot.heldItem) when no empty destination exists, so the
// destination must be proven empty BEFORE bot.unequip('hand') is called.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const bootstrap = require('../skills/bootstrap');

function makeBot(overrides) {
  return Object.assign({
    heldItem: { type: 271, count: 1 },
    quickBarSlot: 0,
    inventory: { slots: Array(45).fill(null), firstEmptyInventorySlot: () => null },
  }, overrides || {});
}

test('held item + empty hotbar slot -> unequip hand called, hand empty, no toss', async () => {
  const calls = []; let tosses = 0;
  const bot = makeBot({
    unequip: (destination, cb) => { calls.push(destination); bot.heldItem = null; cb(); },
    tossStack: () => { tosses++; }, toss: () => { tosses++; },
  });
  const r = await bootstrap.ensureEmptyHand(bot, {});
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(calls, ['hand']);
  assert.equal(bot.heldItem, null);
  assert.equal(tosses, 0);
});

test('held item + no empty destination -> no_empty_slot_for_unequip; unequip and toss NOT called', async () => {
  const slots = Array.from({ length: 45 }, (_, i) => ({ type: i < 36 ? 1 : 22565, count: 1 })); // hotbar full
  let unequipCalls = 0; let tossCalls = 0;
  const bot = makeBot({
    inventory: { slots, firstEmptyInventorySlot: () => null },
    unequip: () => { unequipCalls++; },
    tossStack: () => { tossCalls++; }, toss: () => { tossCalls++; },
  });
  const r = await bootstrap.ensureEmptyHand(bot, {});
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_empty_slot_for_unequip');
  assert.equal(unequipCalls, 0);
  assert.equal(tossCalls, 0);
  assert.notEqual(bot.heldItem, null); // stack untouched
});

test('hotbar full but firstEmptyInventorySlot exists -> unequip allowed', async () => {
  const slots = Array.from({ length: 45 }, (_, i) => (i >= 36 ? { type: 22565, count: 1 } : null));
  let calls = 0;
  const bot = makeBot({
    inventory: { slots, firstEmptyInventorySlot: () => 9 },
    unequip: (destination, cb) => { calls++; bot.heldItem = null; cb(); },
  });
  const r = await bootstrap.ensureEmptyHand(bot, {});
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(calls, 1);
  assert.equal(r.data.destination.kind, 'inventory');
});

test('unequip callback error -> honest unequip_failed; no toss', async () => {
  let tosses = 0;
  const bot = makeBot({
    unequip: (destination, cb) => cb(new Error('server said no')),
    tossStack: () => { tosses++; }, toss: () => { tosses++; },
  });
  const r = await bootstrap.ensureEmptyHand(bot, {});
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'unequip_failed');
  assert.equal(r.data.message, 'server said no');
  assert.equal(tosses, 0);
});

test('unequip timeout -> honest unequip_timeout; no real waiting', async () => {
  let unequipCalls = 0;
  const bot = makeBot({ unequip: () => { unequipCalls++; } }); // callback never comes
  const r = await bootstrap.ensureEmptyHand(bot, {
    unequipTimeoutMs: 50,
    setTimeout: (fn) => { queueMicrotask(fn); return 0; },
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'unequip_timeout');
  assert.equal(unequipCalls, 1);
});

test('unequip resolved but heldItem still set -> unequip_not_confirmed', async () => {
  const bot = makeBot({ unequip: (destination, cb) => cb() }); // hand not actually cleared
  const r = await bootstrap.ensureEmptyHand(bot, {});
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'unequip_not_confirmed');
});

test('empty hand -> ok without calling unequip', async () => {
  let calls = 0;
  const bot = makeBot({ heldItem: null, unequip: () => { calls++; } });
  const r = await bootstrap.ensureEmptyHand(bot, {});
  assert.equal(r.ok, true);
  assert.equal(calls, 0);
});
