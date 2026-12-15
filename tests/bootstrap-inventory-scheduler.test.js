'use strict';

// Stage-3 opt-in inventory scheduler. Legacy runBootstrap remains unchanged
// when BOT_INVENTORY_SCHEDULER / inventoryScheduler / useInventoryScheduler is
// not enabled. No packet, patch, digBlockOnce, or protected command changes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const bootstrap = require('../skills/bootstrap');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');

const SHAFT = 280;
const POINTY_STICK = 22565;
const SHARP_STONE = 22567;
const STONE_AXE = 275;
const WOODEN_AXE = 271;
const LOOSE_STONE = 22566;
const WHITE_STONE = 22613;
const SMOOTH_STONE = 1;
const ROUGH_STONE = 1027;
const CAMPFIRE = 1013;
const FIRE_PLOUGH = 22569;
const OVEN = 1023;
const WORKBENCH = 58;
const WORKBENCH_BTW = 1034;
const LOG = 17;
const STRING = 287;
const SINew = 22606;
const HEMP_FIBER = 486;
const BARK = 22547;
const SAWDUST = 532;
const CHEWED_LOGS = [1010, 3206, 3207, 3208];
const SAFE_POINT = { x: 1, y: 64, z: 1 };

function makeBot(items, extras) {
  const itemList = (items || []).map((x) => (typeof x === 'number' ? { type: x, count: 1, metadata: 0 } : x));
  return Object.assign({
    inventory: { items: () => itemList.slice(), slots: itemList.slice() },
    entity: { position: { x: 0, y: 64, z: 0 } },
    time: { day: 0 },
    blockAt: () => ({ type: 0, boundingBox: 'empty' }),
  }, extras || {});
}

function stage(plan, id) {
  const found = plan.find((s) => s.id === id);
  assert.ok(found, `missing scheduler stage ${id}`);
  return found;
}

function hasRequiredFields(s) {
  for (const field of ['id', 'name', 'runIf', 'provides', 'run', 'blockedBy', 'reason', 'inventoryHas', 'worldState']) {
    assert.ok(Object.prototype.hasOwnProperty.call(s, field), `stage ${s.id} missing ${field}`);
  }
  assert.equal(typeof s.run, 'function');
  assert.ok(Array.isArray(s.blockedBy));
}

test('planBootstrapStages returns per-stage scheduler fields in current repo order', () => {
  const plan = bootstrap.planBootstrapStages(makeBot([]), { night: false });
  assert.ok(Array.isArray(plan));
  for (const s of plan) hasRequiredFields(s);
  const ids = plan.map((s) => s.id);
  // Preserve actual legacy order; no unsupported campfire/oven/base execution.
  for (const id of ['preflight', 'loose_pickup', 'log_tool', 'pointy_stick', 'loose_stone', 'sharp_stone', 'stones_dirt', 'night_shelter', 'morning', 'autoloot']) {
    assert.ok(ids.includes(id), id);
  }
  const legacyOrder = ['loose_pickup', 'log_tool', 'pointy_stick', 'loose_stone', 'sharp_stone', 'stones_dirt', 'night_shelter', 'morning', 'autoloot'];
  let last = -1;
  for (const id of legacyOrder) {
    if (id === 'night_shelter' || id === 'morning') continue; // conditional night branch
    const at = ids.indexOf(id); assert.ok(at > last, `${id} order`); last = at;
  }
});

test('scheduler verified `provides` targets skip when already in inventory; matching stages are alreadyHave', () => {
  const numericCases = [
    [SHAFT, 'shafts'],
    [POINTY_STICK, 'pointy_stick'],
    [SHARP_STONE, 'sharp_stone'],
    [STONE_AXE, 'log_tool'],
    [WOODEN_AXE, 'log_tool'],
    [LOOSE_STONE, 'loose_stone'],
    [WHITE_STONE, 'loose_stone'],
    [SMOOTH_STONE, 'stone_chisel'],
    [ROUGH_STONE, 'stone_chisel'],
    [CAMPFIRE, 'campfire'],
    [FIRE_PLOUGH, 'campfire'],
    [OVEN, 'oven'],
    [WORKBENCH, 'base'],
    [WORKBENCH_BTW, 'base'],
    [LOG, 'loose_pickup'],
    [STRING, null], [SINew, null], [HEMP_FIBER, null], [BARK, null], [SAWDUST, null], // verified registry ids; no invented stage
    ...CHEWED_LOGS.map((id) => [id, null]),
  ];
  for (const [id, matchingStage] of numericCases) {
    const plan = bootstrap.planBootstrapStages(makeBot([id]), { night: false });
    if (matchingStage) {
      const s = stage(plan, matchingStage);
      assert.ok(s.provides.includes(id), `${matchingStage}.provides includes #${id}`);
      assert.equal(s.alreadyHave, true, `#${id} alreadyHave`);
      assert.equal(s.runIf, false, `#${id} runIf`);
      assert.equal(s.reason, 'alreadyHave', `#${id} reason`);
      assert.equal(s.blockedBy.length, 0, `#${id} blockedBy`);
    }
  }
  const shaftPlan = bootstrap.planBootstrapStages(makeBot([SHAFT]), { night: false });
  assert.equal(stage(shaftPlan, 'shafts').inventoryCounts[SHAFT], 1);
});

test('provides absent runs only when blockedBy=[]; provides present skips', () => {
  const absent = bootstrap.planBootstrapStages(makeBot([]), { night: false });
  const runnableAbsent = absent.filter((s) => s.runIf);
  assert.ok(runnableAbsent.length > 0);
  for (const s of runnableAbsent) assert.deepEqual(s.blockedBy, [], `${s.id} runIf with blockers`);
  for (const s of absent.filter((s) => !s.runIf && !s.alreadyHave && s.reason === 'ready')) {
    assert.fail(`${s.id} not ready but no reason`);
  }
  // Empty inventory: matching `provides` outputs are absent, not alreadyHave.
  for (const id of ['shafts', 'pointy_stick', 'sharp_stone', 'log_tool', 'loose_stone', 'stones_dirt']) {
    const s = stage(absent, id);
    assert.equal(s.alreadyHave, false, id);
  }
  // Specific target checks from scout-verified ids.
  const shaftPresent = stage(bootstrap.planBootstrapStages(makeBot([SHAFT]), { night: false }), 'shafts');
  assert.equal(shaftPresent.runIf, false);
  assert.equal(shaftPresent.reason, 'alreadyHave');
});

test('SafePoint / home / #1036 / workbench world checks match verified ids and SafePoint', () => {
  const bot = makeBot([]);
  const plan = bootstrap.planBootstrapStages(bot, {
    night: true,
    safePoint: SAFE_POINT,
    worldState: { door1036: true, workbenchPresent: true, id58: true, id1034: true, '#1036': true },
  });
  assert.equal(stage(plan, 'night_shelter').reason, 'alreadyHave');
  assert.equal(stage(plan, 'night_shelter').runIf, false);
  assert.equal(stage(plan, 'base').reason, 'alreadyHave');
  assert.equal(stage(plan, 'base').provides.includes('#1036'), true);
  assert.equal(stage(plan, 'base').provides.includes(58), true);
  assert.equal(stage(plan, 'base').provides.includes(1034), true);
  assert.equal(stage(plan, 'base').provides.includes('SafePoint'), true);
});

test('materialChain reads o.materialChain / o.useMaterialChain and BOT_MATERIAL_CHAIN without changing default', () => {
  const bot = makeBot([]);
  assert.equal(stage(bootstrap.planBootstrapStages(bot, { night: false }), 'autoloot').worldState.materialChain, false);
  assert.equal(stage(bootstrap.planBootstrapStages(bot, { night: false, materialChain: true }), 'autoloot').worldState.materialChain, true);
  assert.equal(stage(bootstrap.planBootstrapStages(bot, { night: false, useMaterialChain: true }), 'autoloot').worldState.materialChain, true);
  assert.equal(stage(bootstrap.planBootstrapStages(bot, { night: false }, { env: { BOT_MATERIAL_CHAIN: '1' } }), 'autoloot').worldState.materialChain, true);
  // Runner dispatch accepts the explicitly requested scheduler aliases + env.
  assert.match(SRC, /o\.inventoryScheduler === true/);
  assert.match(SRC, /o\.useInventoryScheduler === true/);
  assert.match(SRC, /BOT_INVENTORY_SCHEDULER/);
});

test('checkStale, stale_life, cancelled, lifeEpoch and cancellation are preserved per stage', () => {
  const stale = bootstrap.planBootstrapStages(makeBot([]), { night: false, lifeEpoch: 4, getLifeEpoch: () => 5 });
  assert.equal(stage(stale, 'loose_pickup').reason, 'stale_life');
  assert.equal(stage(stale, 'loose_pickup').runIf, false);
  assert.ok(stage(stale, 'loose_pickup').blockedBy.includes('stale_life'));

  const cancelled = bootstrap.planBootstrapStages(makeBot([]), { night: false, cancelled: () => true });
  assert.equal(stage(cancelled, 'loose_pickup').reason, 'cancelled');
  assert.ok(stage(cancelled, 'loose_pickup').blockedBy.includes('cancelled'));

  const signal = new AbortController(); signal.abort();
  const aborted = bootstrap.planBootstrapStages(makeBot([]), { night: false, signal: signal.signal });
  assert.equal(stage(aborted, 'preflight').reason, 'cancelled');

  // checkStale implementation itself remains untouched.
  const original = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  assert.ok(original.includes('function checkStale(o, stage)'));
  assert.ok(original.includes('stale_life'));
});

test('flag off keeps legacy path; flag on routes to runBootstrapInventoryDriven only', () => {
  const dispatchAt = SRC.indexOf('async function runBootstrap(');
  const dispatch = SRC.slice(dispatchAt, dispatchAt + 6000);
  assert.match(dispatch, /if \(inventoryScheduler\) return runBootstrapInventoryDriven\(bot, options, deps\);/);
  // Original linear verified contract remains in runBootstrap legacy body.
  for (const marker of ['collectLoosePickup', 'ensureLogTool', 'chopUntilSticks', 'craftPointedStickTracked', 'craftPointedStoneTracked', 'collectStonesAndDirt', 'buildNightShelter', 'waitForMorning', 'setAutoloot']) {
    assert.ok(SRC.includes(marker), marker);
  }
  assert.ok(dispatch.includes('formatBootstrapAnswer') === false); // formatter lives index.js; runner keeps result shape
  // Separate unchanged-entry helper.
  assert.equal(typeof bootstrap.runBootstrapLegacy, 'function');
  assert.equal(typeof bootstrap.runBootstrapInventoryDriven, 'function');
});

test('runBootstrapInventoryDriven preserves result shape, checkStale cancellation and no_inventory; does not call protected APIs', async () => {
  assert.equal(typeof bootstrap.runBootstrapInventoryDriven, 'function');
  const noInventory = await bootstrap.runBootstrapInventoryDriven(null, { inventoryScheduler: true }, {});
  assert.equal(noInventory.ok, false); assert.equal(noInventory.reason, 'no_inventory'); assert.ok(noInventory.data);
  const cancelled = await bootstrap.runBootstrapInventoryDriven(makeBot([]), { inventoryScheduler: true, cancelled: true }, {});
  assert.equal(cancelled.ok, false); assert.equal(cancelled.reason, 'cancelled'); assert.ok(cancelled.data);
  assert.equal(cancelled.reason === 'stale_life', false);

  // No protected packets / commands / digBlockOnce in scheduler implementation.
  const schedulerSrc = SRC.slice(SRC.indexOf('async function runBootstrapInventoryDriven'), SRC.indexOf('async function runBootstrapLegacy'));
  assert.ok(!schedulerSrc.includes('digBlockOnce'));
  assert.ok(!schedulerSrc.includes('bot.writeRaw'));
  assert.ok(!schedulerSrc.includes('bot.client.write')); // existing verified helpers only
  assert.ok(!schedulerSrc.includes('!knit'));
  assert.ok(!schedulerSrc.includes('!eat'));
});

test('disallowed legacy surfaces are untouched: digBlockOnce, patch, protected ids/flags, checkStale semantics', () => {
  // Source-level regression guard for this atomic stage.
  assert.ok(SRC.includes('function checkStale(o, stage)'));
  assert.ok(!SRC.includes('BOT_AUTO_EAT ='));
  const digSource = fs.readFileSync(path.join(__dirname, '..', 'skills', 'blocks.js'), 'utf8');
  assert.ok(digSource.includes('async function digBlockOnce') || digSource.includes('function digBlockOnce'));
});
