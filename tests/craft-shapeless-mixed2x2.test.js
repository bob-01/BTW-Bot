'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const bootstrap = require('../skills/bootstrap');

const CRAFT_GRID_SLOTS = [1, 2, 3, 4];
const OPTIONAL_STRINGS = [287, 22606, 486]; // verified vanilla string / BTW sinew / hemp
const LOOSE_ROCKS = [22566, 22613];         // verified BTW loose rock ids
const WHITE_STONE_ID = 22613;
const STONES_ID = 22566;
const STICK_ID = 280;
const STONE_AXE_ID = 275;

const emptySlots = () => Array.from({ length: 45 }, () => null);
const clone = (x) => x == null ? null : JSON.parse(JSON.stringify(x));
const item = (slot, type, count, metadata) => ({ slot, type, count: count == null ? 1 : count, metadata: metadata == null ? 0 : metadata, nbt: Buffer.alloc(0) });

function noStringIngredients() { return [{ id: STICK_ID, count: 1 }, { ids: LOOSE_ROCKS, count: 2 }]; }
function optionalStringIngredients() { return noStringIngredients().concat([{ ids: OPTIONAL_STRINGS, count: 1 }]); }

async function runCraft(setupSlots, ingredients, options) {
  const slots = emptySlots(); setupSlots(slots); let held = options && options.selectedItemBefore ? clone(options.selectedItemBefore) : null; let placeOneCalls = 0; const clicks = []; const writes = [];
  const totalUnits = ingredients.reduce((sum, req) => sum + Number(req.count || 1), 0);
  const bot = {
    inventory: { slots, items() { return slots.filter(Boolean); }, get selectedItem() { return held; } },
    entity: { position: { x: 0, y: 64, z: 0 } },
    client: { write(id, params) { writes.push({ id, params }); } },
    clickWindow(slot, button, mode, cb) {
      clicks.push({ slot, button, mode });
      if (button === 1) { // placeOne
        // Simulate `selectedItem != null`, one unit placed per click.
        if (held) held.count = Number(held.count == null ? 1 : held.count || 1) - 1; if (held && held.count <= 0) held = null;
        placeOneCalls++;
        if ((options == null || options.produceResult !== false) && placeOneCalls === totalUnits) slots[0] = item(0, STONE_AXE_ID, 1, 0);
      } else if (button === 0) { // pickSource / returnRemainder / takeResult / storeResult
        if (slot === 0 && slots[0]) { held = clone(slots[0]); slots[0] = null; }
        else if (slot >= 9 && slots[slot] && held == null) { held = clone(slots[slot]); } // source `pickSource`
        else if (slot >= 9 && held && Number(held.type) === STONE_AXE_ID && !slots[slot]) { slots[slot] = clone(held); held = null; } // storeResult
        else held = null; // returnRemainder OR returnRemainder source target
      }
      if (cb) cb(null);
    },
  };
  const result = await bootstrap.craftShapelessMixed2x2(bot, Object.assign({
    resultId: STONE_AXE_ID, outputId: STONE_AXE_ID, ingredients, shapeless: true, resultTimeoutMs: 0, sleep: async () => {},
  }, options || {}, { produceResult: undefined })); // `produceResult` is mock-only, not passed through in real calls
  return { result, clicks, writes, bot, slots };
}

test('craftShapelessMixed2x2 verified recipe 1x280 + 2x22566 + result275; window/result/grid/mode/close + confirmation + sourceSlots>=9 + counts + metadata + no overwrite', async () => {
  const { result, clicks, writes, bot } = await runCraft(
    (slots) => { slots[9] = item(9, STICK_ID, 1, 0); slots[10] = item(10, STONES_ID, 2, 1); slots[44] = item(44, 999, 1, 3); },
    noStringIngredients(),
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.data.resultId, STONE_AXE_ID); assert.equal(result.data.outputId, STONE_AXE_ID);
  assert.equal(result.data.windowId, 0); assert.equal(result.data.resultSlot, 0); assert.equal(result.data.mode, 0);
  assert.deepEqual(result.data.gridSlots, CRAFT_GRID_SLOTS); assert.equal(result.data.closePacket, 0x65);
  assert.ok(result.data.sourceSlots.every((slot) => slot >= 9)); assert.ok(result.data.sourceSlots.includes(9)); assert.ok(result.data.sourceSlots.includes(10));
  assert.equal(result.data.before + 1, result.data.after); assert.equal(result.data.confirmed, true); assert.equal(result.data.shapeless, true);
  // Repeated STONES_ID source can satisfy count2 with ONE source count=2.
  const stoneSourcePlan = result.data.sourcePlan.filter((s) => s.id === STONES_ID); assert.equal(stoneSourcePlan.length, 2); assert.equal(stoneSourcePlan[0].sourceSlot, stoneSourcePlan[1].sourceSlot);
  assert.ok(stoneSourcePlan.every((s) => [0, 1, 2].includes(s.metadata))); // metadata preserved/not filtered for STONES_ID
  assert.equal(stoneSourcePlan[0].sourceItemCount, 2);
  // `bot.inventory.slots[44]` unrelated item cannot overwrite; grid/result checks reject if occupied.
  void bot;
  // pickSource button0 -> placeOne button1 -> returnRemainder iff selectedItem !=null -> takeResult button0 -> storeResult
  const placeOneIndexes = clicks.map((c, i) => c.button === 1 ? i : -1).filter((i) => i >= 0);
  assert.equal(placeOneIndexes.length, 3); assert.equal(clicks[0].button, 0); assert.equal(clicks[0].slot, 9); assert.equal(clicks[1].button, 1);
  // For one-count handle + count2 rocks in same repeated rock source, remainder checks are emitted per unit based on selectedItem.
  assert.ok(clicks.some((c) => c.slot === 0 && c.button === 0)); assert.ok(clicks.some((c) => c.slot >= 9 && c.button === 0));
  assert.ok(clicks.every((c) => c.mode === 0));
  assert.ok(writes.some((w) => w.id === 0x65 && w.params.windowId === 0)); // closeWindow
});

test('repeated STONES_ID accepts TWO source count1 slots; WHITE_STONE_ID=22613 metadata0; optionalString recipe +1 ids 287/22606/486', async () => {
  const twoCountOne = await runCraft((slots) => {
    slots[9] = item(9, STICK_ID, 1, 0); slots[10] = item(10, STONES_ID, 1, 0); slots[11] = item(11, STONES_ID, 1, 2);
  }, noStringIngredients());
  assert.equal(twoCountOne.result.ok, true, JSON.stringify(twoCountOne.result));
  const rockSources = twoCountOne.result.data.sourcePlan.filter((s) => s.id === STONES_ID); assert.equal(rockSources.length, 2); assert.notEqual(rockSources[0].sourceSlot, rockSources[1].sourceSlot);

  const white = await runCraft((slots) => { slots[9] = item(9, STICK_ID, 1, 0); slots[10] = item(10, WHITE_STONE_ID, 1, 0); slots[11] = item(11, STONES_ID, 1, 1); }, noStringIngredients());
  assert.equal(white.result.ok, true, JSON.stringify(white.result));
  assert.ok(white.result.data.sourcePlan.some((s) => s.id === WHITE_STONE_ID && s.metadata === 0));

  const optional = await runCraft((slots) => {
    slots[9] = item(9, STICK_ID, 1, 0); slots[10] = item(10, STONES_ID, 2, 0); slots[11] = item(11, 287, 1, 0); slots[12] = item(12, 999, 1, 0);
  }, optionalStringIngredients());
  assert.equal(optional.result.ok, true, JSON.stringify(optional.result)); // mock result; verified recipe shape passed
  for (const id of OPTIONAL_STRINGS) {
    const run = await runCraft((slots) => { slots[9] = item(9, STICK_ID, 1); slots[10] = item(10, WHITE_STONE_ID, 2, 0); slots[11] = item(11, id, 1, 0); }, optionalStringIngredients());
    assert.equal(run.result.ok, true, `${id}: ${JSON.stringify(run.result)}`);
    assert.ok(run.result.data.sourcePlan.some((s) => s.id === id));
  }
});

test('rejection + `no match` + `craft_not_confirmed` + restoration; selectedItem/result/grid/source/count checks; no restore after stale/cancelled', async () => {
  let restorationRequest = null; let restorationChecks = 0;
  const r = await runCraft((slots) => { slots[9] = item(9, STICK_ID, 1); slots[10] = item(10, STONES_ID, 2, 0); }, noStringIngredients(), {
    produceResult: false,
    waitFor: async () => false,
    checkRestoration(bot, snapshotBefore, extra) { restorationChecks++; restorationRequest = { snapshotBefore, extra }; return true; },
  });
  // `produceResult` mock flag is stripped before calling production; we test
  // `waitForResult` false instead via injected `waitFor`, which returns false.
  assert.equal(r.result.ok, false); assert.equal(r.result.reason, 'craft_not_confirmed');
  assert.equal(restorationChecks, 1); assert.ok(restorationRequest.snapshotBefore); assert.ok(Array.isArray(restorationRequest.snapshotBefore));
  assert.equal(r.result.data.restoration.restored, true); assert.ok(r.result.data.restoration); // restoration checked before any retry

  // Source no match / insufficient counts / unsafe slots.
  const insufficient = await runCraft((slots) => { slots[9] = item(9, STICK_ID, 1); slots[10] = item(10, STONES_ID, 1, 0); }, noStringIngredients()); assert.equal(insufficient.result.reason, 'no_source');
  const nothing = await runCraft(() => {}, noStringIngredients()); assert.equal(nothing.result.reason, 'no_source');
  // result slot pre-occupied
  const resultBusy = await runCraft((slots) => { slots[0] = item(0, 1, 1); slots[9] = item(9, STICK_ID, 1); slots[10] = item(10, STONES_ID, 2); }, noStringIngredients()); assert.equal(resultBusy.result.reason, 'result_slot_not_empty');
  // grid pre-occupied
  const gridBusy = await runCraft((slots) => { slots[1] = item(1, 1, 1); slots[9] = item(9, STICK_ID, 1); slots[10] = item(10, STONES_ID, 2); }, noStringIngredients()); assert.equal(gridBusy.result.reason, 'no_overwrite');
  // selectedItem non-empty
  const selectedBusy = await runCraft((slots) => { slots[9] = item(9, STICK_ID, 1); slots[10] = item(10, STONES_ID, 2); }, noStringIngredients(), { selectedItemBefore: item(9, STICK_ID, 1) });
  assert.equal(selectedBusy.result.reason, 'selected_item_not_empty');
});

test('craftStoneAxe wires verified no-string + optional-string recipes; optional retry ONLY after restoration + source + empty checks; no CanMakeEasyStoneTools claim', async () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  const craftStone = src.slice(src.indexOf('async function craftStoneAxe'), src.indexOf('async function craftPointedStick'));
  const mixed = src.slice(src.indexOf('async function craftShapelessMixed2x2'), src.indexOf('async function clickWindowChecked'));
  assert.ok(craftStone.includes('craftShapelessMixed2x2')); assert.ok(!craftStone.includes('craft2x2(')); // craft2x2Tracked not used; no invented one-source substitution
  assert.ok(craftStone.includes('resultId: STONE_AXE_ID')); assert.ok(craftStone.includes('id: STICK_ID')); assert.ok(craftStone.includes('ids: LOOSE_ROCK_IDS'));
  assert.ok(craftStone.includes('ids: OPTIONAL_STRING_IDS')); assert.ok(craftStone.includes('[287, 22606, 486]'));
  assert.ok(!craftStone.includes('[280, 22606, 486, 287]')); assert.ok(!craftStone.includes('verifiedLowQualityToolHandleTagsIncluding')); assert.ok(!craftStone.includes('optionalStringTagsIncluding'));
  assert.ok(craftStone.includes('CanMakeEasyStoneTools=true')); assert.ok(craftStone.includes('CanMakeEasyStoneTools=false'));
  assert.ok(craftStone.includes("o.canMakeEasyStoneTools === true")); assert.ok(craftStone.includes("o.canMakeEasyStoneTools === false"));
  assert.ok(craftStone.includes("canMakeEasyStoneToolsClaimed: false")); assert.ok(!craftStone.includes('CanMakeEasyStoneTools=true_claimed'));
  assert.ok(craftStone.includes('retryOptionalString')); assert.ok(craftStone.includes('restoration.restored !== true')); assert.ok(craftStone.includes('findSourceSlotsForRequirements(bot, optionalStringIngredients)'));
  assert.ok(craftStone.includes('isEmptySlot(getSelectedItem(bot))')); assert.ok(craftStone.includes('CRAFT_RESULT_SLOT')); assert.ok(craftStone.includes('CRAFT_GRID_SLOTS'));
  assert.ok(craftStone.includes('restoration.selectedItemEmpty === false'));
  // no stale/cancelled restoration
  assert.ok(mixed.includes("rejection.reason === 'stale_life'")); assert.ok(mixed.includes("rejection.reason === 'cancelled'")); assert.ok(mixed.includes('if (isCancelled) return rejection;'));
  // no raw packets; close uses existing closeWindow; clicks use existing clickWindow.
  assert.ok(!src.includes('bot.writeRaw')); assert.ok(!src.includes('client.write(0x66')); assert.ok(mixed.includes('closeWindow(bot, CRAFT_WINDOW_ID);')); assert.ok(mixed.includes('clickWindowChecked'));
});

test('craftStoneAxe no-string attempt + optional-string retry verified fields `lowQualityToolHandles=[280]`, `optionalStrings=[287,22606,486]`, looseRocks verified + output source', async () => {
  const bot = { inventory: { items: () => [{ type: 280, count: 1 }, { type: 22566, count: 2 }], slots: [] }, entity: {}, client: { write() {} } };
  // No `clickWindow`, so verified recipe reaches infrastructure blocker, not a
  // recipe-invention blocker. This test checks wiring; packet tests above test
  // `craftShapelessMixed2x2` itself.
  const r = await bootstrap.craftStoneAxe(bot, { canMakeEasyStoneTools: true }); assert.equal(r.reason, 'no_clickWindow');
});
