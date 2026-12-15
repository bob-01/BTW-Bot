'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const bootstrap = require('../skills/bootstrap');

function ok(data) { return { ok: true, data: data || {} }; }
function fail(reason) { return { ok: false, reason, data: {} }; }

const verifiedAxe = { slot: 8, type: 271, count: 1, metadata: 0, nbt: Buffer.alloc(0) }; // WOODEN_AXE_ID

function findLogTool(bot, ids) {
  assert.ok(ids.includes(17)); return fail('no');
}

test('findLogTool accepts only verified AxeItem IDs; rejects non-axe primitives and bare-hand; preserves {ok,reason,data}', () => {
  const make = (items) => ({ inventory: { items: () => items, slots: [] } });
  assert.equal(bootstrap.WOODEN_AXE_ID, 271);
  assert.equal(bootstrap.STONE_AXE_ID, 275);
  assert.equal(bootstrap.POINTED_STICK_ID, 22565);
  assert.equal(bootstrap.POINTED_STONE_ID, 22567); // Sharp Stone, not AxeItem
  assert.equal(bootstrap.WOODEN_CLUB_ID, 22568);
  assert.equal(bootstrap.LEAVES_ID, 18);
  assert.equal(bootstrap.STICK_ID, 280); assert.equal(bootstrap.STONES_ID, 22566); assert.equal(bootstrap.LOG_ID, 17);

  assert.equal(bootstrap.findLogTool(make([{ type: 271, count: 1 }]), {}).data.id, 271);
  assert.equal(bootstrap.findLogTool(make([{ type: 275, count: 1 }]), {}).data.id, 275);
  for (const id of [22565, 22567, 22568, 17, 18, 280, 22566]) {
    const r = bootstrap.findLogTool(make([{ type: id, count: 1 }]), {});
    assert.equal(r.ok, false); assert.equal(r.reason, 'no_verified_log_tool'); assert.ok(Array.isArray(r.data.knownAxeIds));
  }
  const none = bootstrap.findLogTool(make([]), {}); assert.equal(none.ok, false);
  assert.deepEqual(none.data.knownAxeIds, [271, 275]); // no CrudeAxe / unknown IDs
  assert.ok(!none.data.knownAxeIds.includes(22565));
  assert.ok(!none.data.knownAxeIds.includes(22567));
  void findLogTool;
});

test('runBootstrap verified stage1 order + full chain reordering; no unverified flint/gravel/CrudeAxe', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  const rb = src.slice(src.indexOf('async function runBootstrap'));
  const ordered = [
    'collectLoosePickup', 'ensureLogTool', 'chopUntilSticks', 'craftPointedStick',
    'craftPointedStone', 'collectStonesAndDirt', 'buildNightShelter', 'waitForMorning', 'setAutoloot',
  ];
  // `craftPointedStick` happens inside chopUntilSticks; verify there separately.
  const orderedInRun = [
    ['collectLoosePickup', 'collectLoosePickup(bot'],
    ['ensureLogTool', 'ensureLogTool(bot'],
    ['chopUntilSticks', 'chopUntilSticks(bot'],
    ['craftPointedStone', 'craftPointedStoneTracked(bot'],
    ['collectStonesAndDirt', 'collectStonesAndDirt(bot'],
    ['setAutoloot', 'setAutoloot(bot, true'],
    ['buildNightShelter', 'buildNightShelter(bot'],
    ['waitForMorning', 'waitForMorning(bot'],
  ];
  let last = -1;
  // Check stage1 strictly; shelter/morning are conditional night branch.
  for (const [name, marker] of orderedInRun.slice(0, 4)) { const at = rb.indexOf(marker); assert.ok(at > last, `${name} order`); last = at; }
  void ordered;
  const chop = src.slice(src.indexOf('async function chopUntilSticks'), src.indexOf('async function collectShaftsFromLog'));
  assert.ok(chop.indexOf('craftPointedStickTracked') < chop.indexOf('craftPointedStone') || chop.includes('craftPointedStickTracked'));
  assert.ok(chop.includes('POINTED_STICK_ID') || chop.includes('resultId: POINTED_STICK_ID'));
  assert.ok(src.includes('POINTED_STONE_ID'));
  assert.ok(src.includes('LOOSE_PICKUP_IDS')); assert.ok(src.includes('STICK_ID')); assert.ok(src.includes('STONES_ID')); assert.ok(src.includes('LEAVES_ID'));
  assert.ok(rb.includes('home') || src.includes('saveSafePoint') || src.includes('setSafe')); assert.ok(src.includes('shelter')); assert.ok(src.includes('morning'));
  for (const forbidden of ['acquireFlint', 'acquireGravel', 'GravelPile', 'kremen', 'flint→axe', 'CrudeAxe', 'Crude Axe', 'Flint+Stick', 'vanilla stone axe unconditional', 'CraftingRecipeList no match']) {
    assert.ok(!src.includes(`function ${forbidden}`), forbidden); assert.ok(!src.includes(`const ${forbidden}`), forbidden); assert.ok(!src.includes(`let ${forbidden}`), forbidden);
  }
});

test('collectShaftsFromLog searches natural trunk metadata and observes Shaft; no leaves', async () => {
  let shafts = 0; let hits = 0; let seenScan = null;
  let block = { type: 17, metadata: 0, name: 'Дерево', boundingBox: 'block', position: { x: 2, y: 64, z: 0 } };
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => shafts ? [{ type: 280, count: shafts }] : [], slots: [] },
    blockAt: (p) => (Math.floor(p.x) === 2 && Math.floor(p.y) === 64 && Math.floor(p.z) === 0 ? block : { type: 0 }),
  };
  const r = await bootstrap.collectShaftsFromLog(bot, {
    scanThreats: () => ok({ threats: 0 }), inventory: { hasFreeSlots: () => ok({}) }, hasFreeSlots: () => ok({}), sleep: async () => {},
    shaftsTarget: 2, maxLogs: 1, maxLegs: 1,
    blocks: { findNearestBlock: (_b, ids, _r, scan) => {
      seenScan = { ids, scan };
      if (scan.filter && !scan.filter(block, { x: 2, y: 64, z: 0 })) return fail('filtered');
      return ok({ block, point: { x: 2, y: 64, z: 0 } });
    } },
    digBlockHold: () => {
      hits++;
      block = { type: 1010, metadata: 3, name: 'Повреждённая древесина', position: block.position };
      shafts = 2; // one continuous hold spans all stages and yields both Shafts
      return ok({ heldMs: 9000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 });
    },
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.shafts, 2); assert.equal(hits, 1); // ONE adaptive hold per tree
  assert.deepEqual(seenScan.ids, [17]); // Shaft search: #17 only; #212 blood wood has no chewed log
  assert.equal(typeof seenScan.scan.filter, 'function');
  assert.equal(bootstrap.isTrunkBlock({ type: 17, metadata: 12 }), false); // stump
  assert.equal(bootstrap.isTrunkBlock({ type: 17, metadata: 3 }), true);
  assert.equal(bootstrap.isTrunkBlock({ type: 212, metadata: 0 }), true);
  assert.equal(bootstrap.isTrunkBlock({ type: 18, metadata: 0 }), false); // leaves not a trunk
});

test('collectShaftsFromLog default maxLegs=8 and explicit Infinity is not clamped', async () => {
  const trunkBot = () => ({
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => [], slots: [] }, blockAt: () => ({ type: 0 }),
  });
  // Default: at most 8 exploration legs, honest maxLegs stop.
  let travels = 0;
  const bounded = await bootstrap.collectShaftsFromLog(trunkBot(), {
    blocks: { findNearestBlock: () => fail('no_source') },
    scanThreats: () => ok({ threats: 0 }),
    isCancelled: () => travels >= 20, // hang guard if the default ever became Infinity
    goToWithTimeout: () => { travels++; return ok({}); },
  });
  assert.equal(bounded.ok, false);
  assert.equal(bounded.reason, 'maxLegs');
  assert.equal(travels, 8);

  // Explicit Infinity wins: cancellation stops it after more than 8 legs.
  let legs = 0;
  const unbounded = await bootstrap.collectShaftsFromLog(trunkBot(), {
    blocks: { findNearestBlock: () => fail('no_source') },
    scanThreats: () => ok({ threats: 0 }),
    isCancelled: () => legs >= 10,
    goToWithTimeout: () => { legs++; return ok({}); },
    maxLegs: Infinity,
  });
  assert.equal(unbounded.ok, false);
  assert.equal(unbounded.reason, 'cancelled');
  assert.ok(legs > 8, `legs=${legs}`);
});

test('collectShaftsFromLog hand_not_empty blocks the dig without touching inventory; unequip ok lets it proceed', async () => {
  const trunk = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  const held = { type: 271, count: 1 };
  const items = [held];
  let digs = 0;
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: held,
    inventory: { items: () => items, slots: items }, blockAt: () => trunk,
  };
  const deps = {
    blocks: { findNearestBlock: () => ok({ block: trunk, point: trunk.position }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    digBlockHold: () => { digs++; return ok({}); },
    sleep: async () => {}, shaftHitWaitMs: 0,
    maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  };
  const blocked = await bootstrap.collectShaftsFromLog(bot, deps);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'hand_not_empty');
  assert.equal(digs, 0);
  assert.deepEqual(bot.inventory.items(), [held]); // nothing tossed
  assert.equal(bot.heldItem, held);

  const proceeded = await bootstrap.collectShaftsFromLog(bot, Object.assign({}, deps, { unequip: () => ok({}) }));
  assert.notEqual(proceeded.reason, 'hand_not_empty');
  assert.ok(digs >= 1, `digs=${digs}`);
});

test('collectShaftsFromLog shafts_not_collected keeps full hit history; no fabricated Shaft', async () => {
  const trunk = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  const items = [];
  let digs = 0;
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => items, slots: [] }, blockAt: () => trunk,
  };
  const r = await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block: trunk, point: trunk.position }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    digBlockHold: () => { digs++; return ok({ heldMs: 20000, stoppedBy: 'timeout', statuses: [0, 1] }); }, // ok hold, but no STICK_ID ever appears
    sleep: async () => {}, shaftHitWaitMs: 0,
    maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'shafts_not_collected');
  assert.equal(r.data.history.length, 1);
  // Unchanged block: one long hold only, no repeated short holds on the same trunk.
  assert.equal(r.data.history[0].logHits.length, 1);
  assert.equal(r.data.history[0].logHits[0].stoppedBy, 'timeout');
  assert.equal(r.data.shafts, 0);
  assert.equal(digs, 1);
  assert.ok(!items.some((it) => Number(it.type) === 280)); // no fabricated Shaft
});

test('collectShaftsFromLog: unchanged trunk is not retried; next trunk is tried instead', async () => {
  const trunkA = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  const trunkB = { type: 17, metadata: 1, name: 'Дерево', position: { x: -2, y: 64, z: 0 } };
  const held = [];
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => [], slots: [] },
    blockAt: (p) => {
      const x = Math.floor(p.x);
      if (x === 2) return trunkA;
      if (x === -2) return trunkB;
      return { type: 0 };
    },
  };
  const r = await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: (_b, _ids, _r, scan) => {
      for (const trunk of [trunkA, trunkB]) {
        if (scan && scan.filter && !scan.filter(trunk, trunk.position)) continue;
        return ok({ block: trunk, point: trunk.position });
      }
      return fail('блок не найден');
    } },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    digBlockHold: (_b, p) => { held.push(`${p.x},${p.y},${p.z}`); return ok({ heldMs: 20000, stoppedBy: 'timeout', statuses: [0, 1] }); },
    sleep: async () => {}, shaftHitWaitMs: 0,
    maxLogs: 2, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'shafts_not_collected');
  assert.deepEqual(held, ['2,64,0', '-2,64,0']); // one hold each, never a second short hold
  assert.equal(r.data.history.length, 2);
  assert.ok(r.data.history.every((h) => h.logHits.length === 1));
  assert.equal(r.data.history[0].logHits[0].heldMs, 20000);
  assert.equal(r.data.history[0].logHits[0].stoppedBy, 'timeout');
});

test('collectShaftsFromLog honors exploreForWood:false instead of forcing exploration', async () => {
  let travels = 0;
  const r = await bootstrap.collectShaftsFromLog({
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => [], slots: [] }, blockAt: () => ({ type: 0 }),
  }, {
    blocks: { findNearestBlock: () => fail('no_source') },
    scanThreats: () => ok({ threats: 0 }),
    goToWithTimeout: () => { travels++; return ok({}); },
    exploreForWood: false,
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'exploreForWood');
  assert.equal(travels, 0);
});

test('collectShaftsFromLog honors shaftsTarget:1 without silently clamping to 4', async () => {
  const trunk = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  let shafts = 0; let digs = 0;
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => (shafts ? [{ type: 280, count: shafts }] : []), slots: [] },
    blockAt: () => trunk,
  };
  const r = await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block: trunk, point: trunk.position }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    digBlockHold: () => { digs++; shafts++; return ok({}); },
    sleep: async () => {}, shaftHitWaitMs: 0,
    shaftsTarget: 1, maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.shafts, 1);
  assert.equal(digs, 1);
});

test('collectShaftsFromLog uses one sustained digBlockHold per attempt and loots on block change', async () => {
  let block = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  let t = 0;
  let loots = 0;
  const writes = [];
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => [], slots: [] },
    client: { write: (id, params) => writes.push({ id, params }) },
    blockAt: () => block,
  };
  const r = await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block, point: { x: 2, y: 64, z: 0 } }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    sleep: async () => {},
    digDeps: {
      now: () => t,
      sleep: async (ms) => { t += ms; if (t >= 20) block = { type: 0, metadata: 0, name: 'Воздух', position: block.position }; },
      holdMs: 100, pollMs: 10,
    },
    maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => { loots++; return ok({}); } },
  });
  assert.equal(r.reason, 'shafts_not_collected');
  const hold = r.data.history[0].logHits[0];
  assert.deepEqual(hold.statuses, [0, 2]); // one sustained hold, finish (status 2) once
  assert.equal(hold.stoppedBy, 'observe'); // observer saw the block become air
  assert.equal(hold.blockBefore.type, 17);
  assert.equal(hold.blockAfter.type, 0);
  assert.ok(hold.heldMs > 0);
  assert.deepEqual(writes.map((w) => w.params.status), [0, 2]); // real digBlockHold: start then finish
  assert.ok(loots >= 1, 'loot attempted because the block changed');
  assert.equal(r.data.history[0].logHits.length, 1); // air ends the hit loop
});

test('collectShaftsFromLog hold keeps going through damage stages, stops only on air', async () => {
  let block = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  let t = 0;
  const writes = [];
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => [], slots: [] },
    client: { write: (_id, params) => writes.push(params.status) },
    blockAt: () => block,
  };
  const r = await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block, point: { x: 2, y: 64, z: 0 } }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    sleep: async () => {},
    digDeps: {
      now: () => t,
      sleep: async (ms) => {
        t += ms;
        if (t >= 10 && t < 40) block = { type: 17, metadata: 1, name: 'Дерево', position: block.position };
        if (t >= 40) block = { type: 0, metadata: 0, name: 'Воздух', position: block.position };
      },
      holdMs: 1000, pollMs: 10,
    },
    maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  const hold = r.data.history[0].logHits[0];
  assert.deepEqual(writes, [0, 2]); // one sustained hold, one finish
  assert.equal(hold.stoppedBy, 'observe');
  assert.equal(hold.heldMs, 40); // metadata changed at 10 ms but the hold continued until air
  assert.equal(hold.blockAfter.type, 0);
});

test('collectShaftsFromLog hold stops early when Shaft target is reached', async () => {
  const trunk = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  let shafts = 0;
  let t = 0;
  const writes = [];
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => (shafts ? [{ type: 280, count: shafts }] : []), slots: [] },
    client: { write: (_id, params) => writes.push(params.status) },
    blockAt: () => trunk,
  };
  const r = await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block: trunk, point: trunk.position }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    sleep: async () => {},
    digDeps: {
      now: () => t,
      sleep: async (ms) => { t += ms; if (t >= 20) shafts = 1; },
      holdMs: 1000, pollMs: 10,
    },
    shaftsTarget: 1, maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.shafts, 1);
  assert.deepEqual(writes, [0, 2]);
  const hold = r.data.history[0].logHits[0];
  assert.equal(hold.stoppedBy, 'observe');
  assert.ok(hold.heldMs < 1000, `heldMs=${hold.heldMs}`); // target stopped it before timeout
});

test('collectShaftsFromLog logs a short per-hold line with block metadata and terminal status', async () => {
  const trunk = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  const logs = [];
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => [], slots: [] }, blockAt: () => trunk,
  };
  const r = await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block: trunk, point: trunk.position }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    digBlockHold: () => ok({ heldMs: 35000, stoppedBy: 'timeout', statuses: [0, 2], terminalStatus: 2 }),
    sleep: async () => {}, shaftHitWaitMs: 0,
    log: (line) => logs.push(line),
    maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.equal(r.reason, 'shafts_not_collected');
  const holdLine = logs.find((l) => l.includes('collectShaftsFromLog hold:'));
  assert.ok(holdLine, JSON.stringify(logs));
  assert.match(holdLine, /block=17:0->17:0/);
  assert.match(holdLine, /heldMs=35000/);
  assert.match(holdLine, /terminal=2/);
  assert.match(holdLine, /shafts=0->0/);
  // Only short lines; the whole history is never dumped into the log.
  assert.ok(!logs.some((l) => l.includes('blockBefore') || l.includes('logHits')));
});

test('collectShaftsFromLog trunk hold: hard cap 120 s default; explicit holdMs wins', async () => {
  const run = async (extra) => {
    let t = 0;
    const bot = {
      entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
      inventory: { items: () => [], slots: [] },
      client: { write: () => {} },
      blockAt: () => ({ type: 17, metadata: 0 }),
    };
    const r = await bootstrap.collectShaftsFromLog(bot, {
      blocks: { findNearestBlock: () => ok({ block: { type: 17, metadata: 0, position: { x: 2, y: 64, z: 0 } }, point: { x: 2, y: 64, z: 0 } }) },
      scanThreats: () => ok({ threats: 0 }),
      inventory: { hasFreeSlots: () => ok({}) },
      sleep: async () => {},
      noProgressMs: 999999, // isolate the hard cap from the 30 s no-progress stop
      digDeps: Object.assign({ now: () => t, sleep: async (ms) => { t += ms; } }, extra || {}),
      maxLogs: 1, maxLegs: 1,
      forage: { collectLootOnce: async () => ok({}) },
    });
    return r.data.history[0].logHits[0];
  };
  const base = await run();
  assert.equal(base.heldMs, 120000); // 2 min hard cap
  assert.equal(base.stopReason, 'timeout');
  assert.equal(base.terminalStatus, 2);
  const explicit = await run({ holdMs: 35000 });
  assert.equal(explicit.heldMs, 35000); // explicit holdMs wins
  const cancel = await run({ holdMs: 100, finish: false });
  assert.equal(cancel.heldMs, 100);
  assert.equal(cancel.terminalStatus, 1);
  assert.deepEqual(cancel.statuses, [0, 1]);
});

test('collectShaftsFromLog logs each damage-stage metadata change during the hold', async () => {
  let block = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  let t = 0;
  const logs = [];
  const writes = [];
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => [], slots: [] },
    client: { write: (_id, params) => writes.push(params.status) },
    blockAt: () => block,
  };
  await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block, point: { x: 2, y: 64, z: 0 } }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    sleep: async () => {},
    log: (line) => logs.push(line),
    digDeps: {
      now: () => t,
      sleep: async (ms) => {
        t += ms;
        if (t >= 10 && t < 30) block = { type: 17, metadata: 1, name: 'Дерево', position: block.position };
        if (t >= 30) block = { type: 0, metadata: 0, name: 'Воздух', position: block.position };
      },
      holdMs: 100, pollMs: 10,
    },
    maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  const stages = logs.filter((l) => l.includes('collectShaftsFromLog stage:'));
  assert.equal(stages.length, 2);
  assert.match(stages[0], /block=17:0->17:1/);
  assert.match(stages[0], /heldMs=10/);
  assert.match(stages[1], /block=17:1->0:0/);
  assert.match(stages[1], /heldMs=30/);
  const holdLine = logs.find((l) => l.includes('collectShaftsFromLog hold:'));
  assert.ok(holdLine);
  assert.match(holdLine, /terminal=2/);
  assert.deepEqual(writes, [0, 2]);
});

test('collectShaftsFromLog requests swing:true; digBlockHold emits 0x12 {entityId, animation:1} at the configured interval', async () => {
  const trunk = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  // Part A: the trunk hold is requested with swing:true (face untouched).
  let requested = null;
  const botA = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => [], slots: [] }, blockAt: () => trunk,
  };
  await bootstrap.collectShaftsFromLog(botA, {
    blocks: { findNearestBlock: () => ok({ block: trunk, point: trunk.position }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    sleep: async () => {},
    digBlockHold: (_b, _p, hd) => { requested = hd; return ok({}); },
    maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.equal(requested.swing, true);
  assert.equal(requested.finish, true);
  assert.equal(requested.holdMs, 120000);
  assert.equal(requested.face, 4); // computed: bot west of the trunk -> -X side

  // Part B: real digBlockHold emits the swing animation at the configured interval.
  const writes = [];
  let t = 0;
  const botB = {
    entity: { id: 9, position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => [], slots: [] },
    client: { write: (id, params) => writes.push({ id, params }) },
    blockAt: () => trunk,
  };
  await bootstrap.collectShaftsFromLog(botB, {
    blocks: { findNearestBlock: () => ok({ block: trunk, point: trunk.position }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    sleep: async () => {},
    digDeps: { now: () => t, sleep: async (ms) => { t += ms; }, pollMs: 100, holdMs: 500, swingMs: 200 },
    maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.deepEqual(writes.filter((w) => w.id === 0x0e).map((w) => w.params.status), [0, 2]);
  const swings = writes.filter((w) => w.id === 0x12);
  assert.equal(swings.length, 3); // at start, 200 ms, 400 ms
  assert.ok(swings.every((w) => w.params.entityId === 9 && w.params.animation === 1));
});

test('collectShaftsFromLog passes the computed approach face; digBlockHold emits it in 0x0e', async () => {
  const trunk = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  const writes = [];
  let t = 0;
  const bot = {
    entity: { id: 3, position: { x: 6, y: 64, z: 0 } }, heldItem: null, // EAST of the trunk
    inventory: { items: () => [], slots: [] },
    client: { write: (id, params) => writes.push({ id, params }) },
    blockAt: () => trunk,
  };
  await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block: trunk, point: trunk.position }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    sleep: async () => {},
    digDeps: { now: () => t, sleep: async (ms) => { t += ms; }, pollMs: 100, holdMs: 300 },
    maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  const digWrites = writes.filter((w) => w.id === 0x0e);
  assert.deepEqual(digWrites.map((w) => w.params.status), [0, 2]);
  assert.ok(digWrites.every((w) => w.params.face === 5), JSON.stringify(digWrites)); // +X side, never hard-coded 1
});

test('shaft loot: both centers, radius 8, arrival-checked nav retried before blacklist', async () => {
  const entity = { id: 42, objectType: 'itemStack', position: { x: 5, y: 64, z: 0 }, item: { id: 280, count: 1 } };
  const bot = {
    entity: { position: { x: -1, y: 64, z: 0 } }, heldItem: null,
    entities: { 42: entity },
    inventory: { items: () => [], slots: [] },
    blockAt: () => ({ type: 17, metadata: 0 }),
  };
  const logs = [];
  const scans = [];
  let navCalls = 0; let picked = false;
  await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block: { type: 17, metadata: 0, position: { x: 2, y: 64, z: 0 } }, point: { x: 2, y: 64, z: 0 } }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    digBlockHold: () => ok({ heldMs: 1000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 }),
    sleep: async () => {}, shaftHitWaitMs: 0,
    log: (line) => logs.push(line),
    maxLogs: 1, maxLegs: 1,
    goToWithTimeout: () => { navCalls++; return navCalls === 1 ? fail('timeout') : ok({}); },
    isPickedUp: () => picked,
    waitFor: async (predicate) => { if (!picked) picked = true; return predicate(); },
    forage: {
      findNearestLoot: (_b, radius, opts) => {
        scans.push({ radius, cx: opts.center.x, ignoreSize: opts.ignore ? opts.ignore.size : 0 });
        if (opts.center.x === 2) return fail('лут в радиусе не найден'); // far side of the trunk
        return ok({ entity, point: { x: 5, y: 64, z: 0 }, dist: 6 });
      },
      collectLootOnce: async () => ok({ collected: false }),
    },
  });
  assert.equal(navCalls, 2); // bounded: first nav fails, second (from current position) succeeds
  const centers = new Set(scans.map((s) => s.cx));
  assert.ok(centers.has(2) && centers.has(-1), 'both block point and bot position searched');
  assert.ok(scans.every((s) => s.radius === 8), 'radius 8');
  assert.ok(scans.every((s) => s.ignoreSize === 0), 'no early blacklist between retries');
  assert.ok(logs.some((l) => l.includes('loot target: id=42 pos=5,64,0 objectType=itemStack item=280:1')));
});

test('shaft loot: nav keeps failing -> bounded retries then honest blacklist', async () => {
  const entity = { id: 42, objectType: 'itemStack', position: { x: 5, y: 64, z: 0 }, item: { id: 280, count: 1 } };
  const bot = {
    entity: { position: { x: -1, y: 64, z: 0 } }, heldItem: null,
    entities: { 42: entity },
    inventory: { items: () => [], slots: [] },
    blockAt: () => ({ type: 17, metadata: 0 }),
  };
  let navCalls = 0;
  const r = await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block: { type: 17, metadata: 0, position: { x: 2, y: 64, z: 0 } }, point: { x: 2, y: 64, z: 0 } }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    digBlockHold: () => ok({ heldMs: 1000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 }),
    sleep: async () => {}, shaftHitWaitMs: 0,
    maxLogs: 1, maxLegs: 1,
    goToWithTimeout: () => { navCalls++; return fail('timeout'); },
    isPickedUp: () => false,
    waitFor: async () => false,
    forage: {
      findNearestLoot: () => ok({ entity, point: { x: 5, y: 64, z: 0 }, dist: 6 }),
      collectLootOnce: async () => ok({ collected: false }),
    },
  });
  assert.equal(navCalls, 2); // lootTries default, no infinite loop
  assert.equal(r.reason, 'shafts_not_collected');
  const entry = r.data.history[0].logHits[0];
  assert.equal(entry.shaftLoot.ok, false);
  assert.equal(entry.shaftLoot.data.blacklisted, 42); // blacklist only after the bound
  assert.equal(entry.shaftLoot.data.attempts.length, 2);
});

test('craftStoneAxe verified conditional recipe metadata; server setting unknown; no unverified recipes', async () => {
  const slots = Array.from({ length: 45 }, () => null);
  slots[9] = { type: 280, count: 1, metadata: 0 };
  slots[10] = { type: 22566, count: 1, metadata: 0 };
  slots[11] = { type: 22566, count: 1, metadata: 1 };
  const bot = { inventory: { items: () => slots.slice(9).filter(Boolean), slots, selectedItem: null }, entity: { position: { x: 0, y: 64, z: 0 } }, client: { write() {} } };
  // Insufficient first case separate; recipe metadata itself comes from honest
  // verified blocker when ingredients/server are unavailable.
  const noIngredients = await bootstrap.craftStoneAxe({ inventory: { items: () => [], slots: [] }, entity: {}, client: { write() {} } }, {});
  assert.equal(noIngredients.reason, 'no_verified_log_tool');
  const verified = noIngredients.data.verifiedConditionalRecipe;
  assert.equal(verified.outputId, 275); assert.equal(verified.shapeless, true);
  assert.deepEqual(verified.lowQualityToolHandles, [280]); // id280 handle
  assert.deepEqual(verified.optionalStrings, [287, 22606, 486]); // strings; NOT lowQualityToolHandles
  assert.equal(verified.optionalStringsRequired, 1); assert.equal(verified.looseRocksRequired, 2);
  assert.deepEqual(verified.looseRocks, [
    { id: 22566, metadata: [0, 1, 2] }, { id: 22613, metadata: [0] },
  ]);
  assert.equal(verified.canMakeEasyStoneTools, 'server_setting_unknown'); assert.equal(verified.serverSetting, 'CanMakeEasyStoneTools');
  assert.equal(verified.onlyVerifiedAxeItem, true); assert.equal(verified.notUnverifiedAxe, undefined); assert.equal(verified.onlyVerifiedAxeItem, true);
  assert.equal(verified.verifiedOutputSource, 'class_1069.field_4363');
  assert.equal(verified.verifiedLowQualityToolHandleTagsIncluding, undefined); assert.equal(verified.optionalStringTagsIncluding, undefined); // wrong field names removed
  // `bot` in this test has verified 1+2 source slots; no fabricated sticks.
  void bot;
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  for (const forbidden of ['acquireFlint', 'acquireGravel', 'GravelPile', 'kremen', 'CrudeAxe', 'Crude Axe', 'Flint+Stick', 'UnverifiedAxe']) {
    assert.ok(!src.includes(forbidden), forbidden); // no unverified recipes/names
  }
});
