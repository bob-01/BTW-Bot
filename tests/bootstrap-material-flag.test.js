'use strict';

// Feature flag for the material chain in runBootstrap/!start: OFF by default
// (old ensureLogTool/chopUntilSticks path), ON via o.useMaterialChain or
// BOT_MATERIAL_CHAIN=1. No real bot.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const bootstrap = require('../skills/bootstrap');

function makeBot() {
  return {
    entity: { position: { x: 0, y: 64, z: 0 } },
    inventory: { items: () => [], slots: [] },
    blockAt: () => ({ type: 0, boundingBox: 'empty' }),
    client: { write: () => {} },
    clickWindow: (slot, button, mode, cb) => { if (cb) cb(null); },
  };
}

test('material chain flag OFF: old tool-acquisition path unchanged', async () => {
  let chainCalls = 0;
  const r = await bootstrap.runBootstrap(makeBot(), {
    maxLegs: 0, // old ensureLogTool/searchResource stops honestly and fast
    materialChain: async () => { chainCalls++; return { ok: true, data: {} }; },
  }, {});
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'maxLegs'); // old path ran
  assert.equal(chainCalls, 0); // chain not called
});

test('material chain flag ON (option): chain called once, old tool block skipped, failure propagates', async () => {
  let chainCalls = 0;
  const r = await bootstrap.runBootstrap(makeBot(), {
    useMaterialChain: true,
    maxLegs: 0, // would make the old path stop with maxLegs if it ran
    materialChain: async () => { chainCalls++; return { ok: false, reason: 'no_stone', data: {} }; },
  }, {});
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_stone'); // honest chain failure, not maxLegs
  assert.equal(chainCalls, 1);
});

test('material chain flag ON (BOT_MATERIAL_CHAIN=1 env): same replacement path', async () => {
  let chainCalls = 0;
  const r = await bootstrap.runBootstrap(makeBot(), {
    maxLegs: 0,
    materialChain: async () => { chainCalls++; return { ok: false, reason: 'no_shaft', data: {} }; },
  }, { env: { BOT_MATERIAL_CHAIN: '1' } });
  assert.equal(r.reason, 'no_shaft');
  assert.equal(chainCalls, 1);
});

test('runBootstrap keeps the pointed-stone skip for an already crafted Sharp Stone (source contract)', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  const rb = src.slice(src.indexOf('async function runBootstrap'));
  assert.ok(rb.includes('useMaterialChain && hasItem(bot, POINTED_STONE_ID)'));
  assert.ok(rb.includes("skipped: 'material_chain_already_crafted'"));
  // The old tool block is preserved verbatim inside the else branch.
  assert.ok(rb.includes('ensureLogTool(bot, baseDeps)'));
  assert.ok(rb.includes('chopUntilSticks(bot, Object.assign({}, baseDeps, {'));
  // No raw writes added by the chain wiring.
  assert.ok(!/bot\.writeRaw\s*\([^)]/.test(rb));
});
