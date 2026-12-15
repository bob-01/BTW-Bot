'use strict';

// shafts_not_collected classification: compact failureKind + counters in data,
// one-line summary via log(); full history stays in data and never in chat.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const bootstrap = require('../skills/bootstrap');

const ok = (data) => ({ ok: true, data: data || {} });

async function runShafts(opts) {
  const state = opts.state;
  const logs = [];
  const logger = (line) => logs.push(line);
  const items = () => (state.shafts ? [{ type: 280, count: state.shafts }] : []);
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items, slots: [] },
    blockAt: () => state.block,
  };
  const deps = {
    blocks: { findNearestBlock: () => ok({ block: state.block, point: { x: 2, y: 64, z: 0 } }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    digBlockHold: () => { if (opts.onDig) opts.onDig(state); return ok({}); },
    sleep: async () => {}, shaftHitWaitMs: 0,
    maxLogs: 1, maxLegs: 1,
    shaftsTarget: opts.target == null ? 4 : opts.target,
    forage: { collectLootOnce: async () => ok({}) },
  };
  if (opts.logViaSkillDeps) deps.skillDeps = { log: logger }; else deps.log = logger;
  const r = await bootstrap.collectShaftsFromLog(bot, deps);
  return { r, logs };
}

test('unchanged block and no shaft -> failureKind no_shafts; summary logged once', async () => {
  const state = { block: { type: 17, metadata: 0, name: 'Дерево' }, shafts: 0 };
  const { r, logs } = await runShafts({ state, logViaSkillDeps: true }); // real index.js path: skillDeps.log
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'shafts_not_collected');
  assert.equal(r.data.failureKind, 'no_shafts');
  assert.deepEqual(r.data.failureKinds, ['no_shafts']);
  assert.equal(r.data.hits, 1); // one long hold; unchanged trunk is not retried
  assert.equal(r.data.blockChangedHits, 0);
  assert.equal(r.data.becameAirHits, 0);
  assert.equal(r.data.unchangedHits, 1);
  assert.equal(r.data.shaftsGained, 0);
  assert.equal(r.data.history.length, 1); // full history kept
  assert.equal(r.data.history[0].logHits.length, 1);
  assert.equal(r.data.history[0].outcome, 'no_shafts');
  assert.equal(logs.length, 2); // per-hold line + summary, not the whole history
  assert.match(logs[0], /^collectShaftsFromLog hold: log=1 block=17:0->17:0 /);
  assert.equal(logs[logs.length - 1], 'shafts_not_collected: kind=no_shafts hits=1 changed=0 air=0 shafts=0');
});

test('changed block but no shaft -> failureKind no_shafts (drops none)', async () => {
  let meta = 0;
  const state = { block: { type: 17, metadata: 0 }, shafts: 0 };
  const { r, logs } = await runShafts({ state, onDig: (s) => { s.block = { type: 17, metadata: ++meta }; } });
  assert.equal(r.reason, 'shafts_not_collected');
  assert.equal(r.data.failureKind, 'no_shafts');
  assert.equal(r.data.blockChangedHits, 1); // one adaptive hold per tree
  assert.equal(r.data.becameAirHits, 0);
  assert.equal(r.data.shaftsGained, 0);
  assert.equal(logs.length, 2); // hold line + summary
  assert.equal(logs[logs.length - 1], 'shafts_not_collected: kind=no_shafts hits=1 changed=1 air=0 shafts=0');
});

test('block became air but no shaft -> failureKind exhausted', async () => {
  const state = { block: { type: 17, metadata: 0 }, shafts: 0 };
  const { r } = await runShafts({ state, onDig: (s) => { s.block = { type: 0 }; } });
  assert.equal(r.reason, 'shafts_not_collected');
  assert.equal(r.data.failureKind, 'exhausted');
  assert.deepEqual(r.data.failureKinds, ['exhausted']);
  assert.equal(r.data.hits, 1); // loop breaks on air
  assert.equal(r.data.becameAirHits, 1);
  assert.equal(r.data.blockChangedHits, 0);
  assert.equal(r.data.shaftsGained, 0);
});

test('some shaft gained but below target -> failureKind one_shaft_only', async () => {
  const state = { block: { type: 17, metadata: 0 }, shafts: 0 };
  const { r, logs } = await runShafts({ state, target: 4, onDig: (s) => { s.shafts++; } });
  assert.equal(r.reason, 'shafts_not_collected');
  assert.equal(r.data.failureKind, 'one_shaft_only');
  assert.equal(r.data.shafts, 1);
  assert.equal(r.data.shaftsGained, 1);
  assert.equal(r.data.unchangedHits, 1);
  assert.equal(logs.length, 2);
  assert.match(logs[0], /shafts=0->1/); // per-hold line shows the shaft gain
  assert.equal(logs[logs.length - 1], 'shafts_not_collected: kind=one_shaft_only hits=1 changed=0 air=0 shafts=1');
});
