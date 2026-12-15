'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const bootstrap = require('../skills/bootstrap');

const STICK = 280;
const POINTY_STICK = 22565;
const STONE = 22566;
const POINTY_STONE = 22567;
const GRID_SLOT = 3;
const RESULT_SLOT = 0;
const SOURCE_SLOT = 9;

/*
 * Stateful 2x2 model. Every click really moves slot stacks/cursor and records
 * slot+button+mode; a result appears only after N real LMB clicks on slot 0.
 * No "success mock": an invented result or a skipped slot makes tests fail.
 */
function manualCraftBot({ sourceId, resultId, sourceCount = 3, resultAfter = 3, produceResult = true }) {
  const slots = Array.from({ length: 45 }, () => null);
  slots[SOURCE_SLOT] = { slot: SOURCE_SLOT, type: sourceId, count: sourceCount, metadata: 0 };
  const clicks = [];
  const writes = [];
  const client = new EventEmitter();
  client.write = (id, params) => { writes.push({ id, params }); };
  let cursor = null;
  let resultClicks = 0;
  let resultGiven = false;
  const stack = (slot) => (slots[slot] ? { ...slots[slot] } : null);

  const click = (slot, button, mode, cb) => {
    clicks.push({ slot, button, mode });
    if (mode !== 0) { // shift-take from craft2x2: no result in this model
      if (cb) cb(null);
      return;
    }
    if (slot === SOURCE_SLOT) {
      if (!cursor && slots[slot]) { cursor = stack(slot); slots[slot] = null; }
      else if (cursor && !slots[slot]) { slots[slot] = { ...cursor, slot }; cursor = null; }
      else if (cursor && slots[slot].type === cursor.type) { slots[slot].count += cursor.count; cursor = null; }
      else if (cursor && slots[slot].type !== cursor.type) { const old = slots[slot]; slots[slot] = { ...cursor, slot }; cursor = old; }
    } else if (slot >= 1 && slot <= 4 && button === 1) { // place ONE (craft2x2)
      if (cursor) {
        slots[slot] = slots[slot] ? { ...slots[slot], count: slots[slot].count + 1 } : { slot, type: cursor.type, count: 1, metadata: 0 };
        if (cursor.count > 1) cursor.count -= 1; else cursor = null;
      }
    } else if (slot >= 1 && slot <= 4 && button === 0) { // place whole stack / pick leftover
      if (cursor && (!slots[slot] || slots[slot].type === cursor.type)) {
        slots[slot] = { ...cursor, slot, count: cursor.count + (slots[slot] ? slots[slot].count : 0) };
        cursor = null;
      } else if (!cursor && slots[slot]) { cursor = stack(slot); slots[slot] = null; }
    } else if (slot === RESULT_SLOT && button === 0) {
      resultClicks += 1;
      if (produceResult && !resultGiven && resultClicks >= resultAfter) {
        cursor = { slot: -1, type: resultId, count: 1, metadata: 0 };
        resultGiven = true;
      }
    } else if (slot >= 9) {
      if (cursor && (!slots[slot] || slots[slot].type === cursor.type)) {
        slots[slot] = { ...cursor, slot, count: cursor.count + (slots[slot] ? slots[slot].count : 0) };
        cursor = null;
      } else if (!cursor && slots[slot]) { cursor = stack(slot); slots[slot] = null; }
    }
    bot.inventory.selectedItem = cursor;
    if (cb) cb(null);
  };

  const bot = {
    client,
    currentWindow: null,
    inventory: {
      slots,
      selectedItem: null,
      items() { return slots.slice(9).filter((s) => s && s.type != null && s.type !== -1); },
    },
    clickWindow: click,
  };
  const count = (id) => slots.reduce((sum, s) => sum + (s && s.type === id ? Number(s.count || 0) : 0), 0);
  return { bot, clicks, writes, model: { click, count, cursor: () => cursor, resultClicks: () => resultClicks } };
}

function assertContract(r) {
  assert.equal(typeof r, 'object');
  assert.equal(typeof r.ok, 'boolean');
  if (r.ok) assert.equal(typeof r.data, 'object');
  else assert.equal(typeof r.reason, 'string');
  return r;
}

const manualSequence = [SOURCE_SLOT, GRID_SLOT, RESULT_SLOT, RESULT_SLOT, RESULT_SLOT, RESULT_SLOT, RESULT_SLOT, 10, GRID_SLOT, SOURCE_SLOT];
const manualStages = [
  'manualPickSource', 'manualPlaceGrid',
  'manualResultClick1', 'manualResultClick2', 'manualResultClick3', 'manualResultClick4', 'manualResultClick5',
  'manualReturnCursor', 'manualPickLeftover', 'manualStoreLeftover',
];

test('runtime IDs: 280 Древко -> 22565 Кол, 22566 Камень -> 22567 Резец; хелпер экспортирован и телеметрирован', () => {
  const names = require('../btw-item-names.json');
  assert.equal(names[String(STICK)], 'Древко');
  assert.equal(names[String(POINTY_STICK)], 'Кол');
  assert.equal(names[String(STONE)], 'Камень');
  assert.equal(names[String(POINTY_STONE)], 'Резец');
  assert.equal(bootstrap.STICK_ID, STICK);
  assert.equal(bootstrap.POINTED_STICK_ID, POINTY_STICK);
  assert.equal(bootstrap.STONES_ID, STONE);
  assert.equal(bootstrap.POINTED_STONE_ID, POINTY_STONE);
  assert.equal(typeof bootstrap.manualRepeatClickCraft, 'function');
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  const body = src.slice(src.indexOf('async function manualRepeatClickCraft'), src.indexOf('const manualRepeatClickCraftTracked'));
  assert.match(src, /telemetry\.wrap\('manualRepeatClickCraft'/);
  assert.ok(!/writeRaw|socket\.write/.test(body), 'no raw packets in the manual helper');
  assert.ok(body.includes('clickWindow(bot,'), 'production clicks go through bot.clickWindow');
  assert.ok(body.includes('o.clickWindow'), 'only click injection is test-only');
});

test('manual LMB pattern: 280 -> 22565 with exact source -> 3 -> 5x result -> cursor -> leftover clicks, no item loss', async () => {
  const { bot, clicks, writes, model } = manualCraftBot({ sourceId: STICK, resultId: POINTY_STICK });
  const r = assertContract(await bootstrap.manualRepeatClickCraft(bot, {
    sourceId: STICK, resultId: POINTY_STICK, gridSlot: GRID_SLOT,
    sleep: async () => {}, clickWindow: model.click, // injected but stateful
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.resultId, POINTY_STICK);
  assert.equal(r.data.sourceId, STICK);
  assert.equal(r.data.resultClicks, 5);
  assert.equal(r.data.confirmed, true);
  assert.deepEqual(r.data.clicks.map((c) => c.slot), manualSequence);
  assert.deepEqual(r.data.clicks.map((c) => c.stage), manualStages);
  assert.ok(r.data.clicks.every((c) => c.button === 0 && c.mode === 0));
  assert.deepEqual(clicks.map((c) => c.slot), manualSequence);
  assert.equal(model.count(POINTY_STICK), 1);
  assert.equal(model.count(STICK), 3); // source returned, not lost
  assert.equal(model.cursor(), null);
  assert.deepEqual(writes.map((w) => w.id), [0x65]); // 0x65 only, no raw packet
});

test('manual LMB pattern: 22566 -> 22567 with the same verified slot/click sequence', async () => {
  const { bot, model } = manualCraftBot({ sourceId: STONE, resultId: POINTY_STONE, sourceCount: 2 });
  const r = assertContract(await bootstrap.manualRepeatClickCraft(bot, {
    sourceId: STONE, resultId: POINTY_STONE,
    sleep: async () => {}, clickWindow: model.click,
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.resultId, POINTY_STONE);
  assert.deepEqual(r.data.clicks.map((c) => c.slot), manualSequence);
  assert.equal(model.count(POINTY_STONE), 1);
  assert.equal(model.count(STONE), 2);
  assert.equal(model.cursor(), null);
});

test('manual LMB pattern: no source -> honest no_source, zero clicks, no invented result', async () => {
  const { bot, clicks, writes } = manualCraftBot({ sourceId: STICK, resultId: POINTY_STICK });
  bot.inventory.slots[SOURCE_SLOT] = null;
  const r = assertContract(await bootstrap.manualRepeatClickCraft(bot, {
    sourceId: STICK, resultId: POINTY_STICK, sleep: async () => {},
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_source');
  assert.equal(clicks.length, 0);
  assert.equal(writes.length, 0);
});

test('manual LMB pattern: no result after five real clicks -> honest fail, source stack preserved', async () => {
  const { bot, model, clicks } = manualCraftBot({ sourceId: STICK, resultId: POINTY_STICK, produceResult: false });
  const r = assertContract(await bootstrap.manualRepeatClickCraft(bot, {
    sourceId: STICK, resultId: POINTY_STICK,
    sleep: async () => {}, clickWindow: model.click,
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'manual_craft_no_result');
  assert.equal(r.data.after, 0);
  assert.equal(r.data.sourceAfter, 3);
  // No result -> nothing on the cursor -> no "return cursor" click at all.
  assert.deepEqual(clicks.map((c) => c.slot), [SOURCE_SLOT, GRID_SLOT, RESULT_SLOT, RESULT_SLOT, RESULT_SLOT, RESULT_SLOT, RESULT_SLOT, GRID_SLOT, SOURCE_SLOT]);
  assert.equal(model.count(STICK), 3); // no item loss on honest failure
  assert.equal(model.count(POINTY_STICK), 0);
  assert.equal(model.cursor(), null);
});

test('extra source consumption without matching result -> manual_craft_item_loss, not a false success', async () => {
  const { bot, model } = manualCraftBot({ sourceId: STICK, resultId: POINTY_STICK, sourceCount: 4, resultAfter: 1 });
  let resultClicks = 0;
  const injected = (slot, button, mode, cb) => {
    if (slot === RESULT_SLOT && resultClicks++ === 0) {
      const grid = bot.inventory.slots[GRID_SLOT];
      if (grid) grid.count -= 3; // output + source check must catch unmatched source loss
    }
    model.click(slot, button, mode, cb);
  };
  const r = assertContract(await bootstrap.manualRepeatClickCraft(bot, {
    sourceId: STICK, resultId: POINTY_STICK,
    sleep: async () => {}, clickWindow: injected,
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'manual_craft_item_loss');
  assert.equal(r.data.sourceBefore, 4);
  assert.equal(r.data.sourceAfter + r.data.after < r.data.sourceBefore + r.data.before, true);
});

test('mineflayer rejected progress click cannot crash result reconciliation; hook restored, failure stays honest', async () => {
  const { bot, model } = manualCraftBot({ sourceId: STICK, resultId: POINTY_STICK, produceResult: false });
  const inventory = bot.inventory;
  const originalAcceptClick = function (click) {
    if (click.slot === RESULT_SLOT && this.selectedItem != null) {
      const err = new Error(`${this.selectedItem.type || 'Item'} == null`);
      err.code = 'ERR_ASSERTION';
      err.operator = '==';
      err.expected = null;
      err.actual = this.selectedItem;
      throw err;
    }
  };
  inventory.acceptClick = originalAcceptClick;
  inventory.selectedItem = { type: POINTY_STICK, count: 1, metadata: 0 };
  assert.throws(() => originalAcceptClick.call(inventory, { slot: RESULT_SLOT, mouseButton: 0, mode: 0 }), (err) =>
    err.code === 'ERR_ASSERTION' && err.operator === '==' && err.expected === null);
  inventory.selectedItem = null;

  let resultClicks = 0;
  const injected = (slot, button, mode, cb) => {
    if (slot === RESULT_SLOT) {
      resultClicks++;
      if (resultClicks === 1) {
        inventory.selectedItem = { type: POINTY_STICK, count: 1, metadata: 0 };
        inventory.acceptClick({ slot: RESULT_SLOT, mouseButton: 0, mode: 0 }); // patched only inside helper
      }
    }
    model.click(slot, button, mode, cb);
  };
  const r = assertContract(await bootstrap.manualRepeatClickCraft(bot, {
    sourceId: STICK, resultId: POINTY_STICK,
    sleep: async () => {}, clickWindow: injected,
  }));
  assert.equal(r.ok, false); // honest no-result failure, not a process crash / fake success
  assert.equal(r.reason, 'manual_craft_no_result');
  assert.equal(inventory.acceptClick, originalAcceptClick); // restored in finally
  assert.equal(model.count(STICK), 3); // rejected progress clicks did not lose source
  assert.equal(model.count(POINTY_STICK), 0); // no invented result
  assert.equal(model.cursor(), null);
});

test('craftPointedStick: shift_take_no_result falls back to the manual pattern, then equips #22565', async () => {
  const { bot, clicks, writes, model } = manualCraftBot({ sourceId: STICK, resultId: POINTY_STICK });
  const logs = [];
  let equipped = null;
  const r = assertContract(await bootstrap.craftPointedStick(bot, {
    lifeEpoch: 1, getLifeEpoch: () => 1,
    equipById: (b, id) => { equipped = id; return Promise.resolve({ ok: true, data: { id, slot: 36, slotId: 0, pending: false } }); },
    waitFor: async () => false, // craft2x2 truly finds no result on its shift take
    clickDelayMs: 0, shiftTakeDelayMs: 0, shiftTakeWaitMs: 0,
    setTimeout: (fn) => { fn(); return 0; }, sleep: async () => {},
    log: (line) => logs.push(line),
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(equipped, POINTY_STICK);
  assert.equal(model.count(POINTY_STICK), 1);
  assert.equal(model.count(STICK), 3);
  assert.ok(logs.some((l) => l.startsWith('craft2x2 fail: reason=shift_take_no_result ')), logs.join('\n'));
  assert.ok(logs.some((l) => l.includes('craftPointedStick: shift_take_no_result -> manual fallback')));
  assert.ok(logs.some((l) => l.includes('craftPointedStick: manual fallback ok=true')));
  const manualClicks = r.data.craft.data.clicks.filter((c) => String(c.stage || '').startsWith('manual'));
  assert.deepEqual(manualClicks.map((c) => c.slot), manualSequence);
  assert.equal(manualClicks.filter((c) => c.slot === RESULT_SLOT).length, 5);
  // craft2x2's own contract stays: exactly one mode-1 shift take before fallback.
  const shiftClick = clicks.find((c) => c.mode === 1 && c.slot === RESULT_SLOT);
  assert.ok(shiftClick, 'craft2x2 still issued its single shift take');
  assert.equal(clicks.filter((c) => c.mode === 1 && c.slot === RESULT_SLOT).length, 1);
  assert.ok(writes.every((w) => w.id === 0x65), 'close-window packets only');
});

test('craftPointedStone: shift_take_no_result falls back to the manual pattern, then equips #22567', async () => {
  const { bot, model } = manualCraftBot({ sourceId: STONE, resultId: POINTY_STONE });
  const lines = [];
  let equipped = null;
  const r = assertContract(await bootstrap.craftPointedStone(bot, {
    lifeEpoch: 1, getLifeEpoch: () => 1,
    equipById: (b, id) => { equipped = id; return Promise.resolve({ ok: true, data: { id, slot: 37, slotId: 1, pending: false } }); },
    waitFor: async () => false,
    clickDelayMs: 0, shiftTakeDelayMs: 0, shiftTakeWaitMs: 0,
    setTimeout: (fn) => { fn(); return 0; }, sleep: async () => {},
    log: (line) => lines.push(line),
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(equipped, POINTY_STONE);
  assert.equal(model.count(POINTY_STONE), 1);
  assert.equal(model.count(STONE), 3);
  assert.ok(lines.some((l) => l.includes('craftPointedStone: manual fallback ok=true')));
  assert.ok(lines.some((l) => l.startsWith('craft2x2 fail: reason=shift_take_no_result ')));
});

test('index.js: !craftstick contract kept, !craftstone added next to it with lifeEpoch and common answer', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const stickIdx = src.indexOf("cmd === '!craftstick' || cmd === '!craftpointedstick'");
  const stoneIdx = src.indexOf("cmd === '!craftstone' || cmd === '!craftpointedstone'");
  const campIdx = src.indexOf("cmd === '!campfire'");
  assert.ok(stickIdx > 0 && stoneIdx > stickIdx && campIdx > stoneIdx);
  const stickBlock = src.slice(stickIdx, stoneIdx);
  const stoneBlock = src.slice(stoneIdx, campIdx);
  assert.ok(stickBlock.includes('skillBootstrap.craftPointedStick(bot,'));
  assert.ok(stoneBlock.includes('skillBootstrap.craftPointedStone(bot,'));
  assert.ok(stoneBlock.includes('lifeEpoch: commandEpoch'));
  assert.ok(stoneBlock.includes('22566'));
  assert.ok(stoneBlock.includes('22567'));
  assert.ok(src.includes('if (answer) bot.chat(answer);'));
  assert.ok(!stoneBlock.includes('writeRaw'));
});
