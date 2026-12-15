'use strict';

// ONE adaptive continuous hold per tree: the observer resets a no-progress
// timer on ANY block/Shaft change, and the hold never restarts between stages
// (exactly one status 0 ... one terminal status 2). User-verified drops are
// bark -> sawdust -> Shaft (or sawdust(es) -> Shaft); one tree can give 2 Shafts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const bootstrap = require('../skills/bootstrap');

const ok = (data) => ({ ok: true, data: data || {} });

function makeDropBot(counts, getBlock) {
  return {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: {
      items: () => {
        const items = [];
        if (counts.bark) items.push({ type: bootstrap.BARK_ID, count: counts.bark });
        if (counts.sawdust) items.push({ type: bootstrap.SAWDUST_ID, count: counts.sawdust });
        if (counts.shafts) items.push({ type: bootstrap.STICK_ID, count: counts.shafts });
        if (counts.chisel) items.push({ type: bootstrap.POINTED_STONE_ID, count: counts.chisel, metadata: 0 });
        return items;
      },
      slots: [],
    },
    blockAt: () => getBlock(),
  };
}

// Real digBlockHold with a deterministic clock; `events` mutate world/inventory
// at absolute hold time: { at, block: [type, metadata], bark, sawdust, shaft }.
async function runTimeline(events, opts) {
  const cfg = opts || {};
  let block = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  const counts = Object.assign({ bark: 0, sawdust: 0, shafts: 0 }, cfg.counts || {});
  let t = 0;
  let cursor = 0;
  const logs = [];
  const writes = [];
  const bot = makeDropBot(counts, () => block);
  bot.client = { write: (id, params) => { if (id === 0x0e) writes.push(params.status); } };
  const digDeps = Object.assign({
    now: () => t,
    sleep: async (ms) => {
      t += ms;
      while (cursor < events.length && t >= events[cursor].at) {
        const e = events[cursor++];
        if (e.block) block = { type: e.block[0], metadata: e.block[1], name: 'stage', position: block.position };
        if (e.bark) counts.bark += e.bark;
        if (e.sawdust) counts.sawdust += e.sawdust;
        if (e.shaft) counts.shafts += e.shaft;
      }
    },
    pollMs: 100,
    holdMs: 60000,
  }, cfg.digDeps || {});
  const deps = Object.assign({
    blocks: { findNearestBlock: () => ok({ block, point: { x: 2, y: 64, z: 0 } }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    sleep: async () => {},
    log: (line) => logs.push(line),
    shaftsTarget: 2, maxLogs: 1, maxLegs: 1,
    digDeps,
    forage: { collectLootOnce: async () => ok({}) },
  }, cfg.deps || {});
  const r = await bootstrap.collectShaftsFromLog(bot, deps);
  return { r, logs, writes, counts };
}

test('metadata change after 25 s keeps the hold alive past the old 20 s bound (30 s default)', async () => {
  const { r, logs } = await runTimeline([
    { at: 25000, block: [1010, 0] },
    { at: 32000, block: [0, 0] },
  ]);
  const hold = r.data.history[0].logHits[0];
  assert.equal(hold.heldMs, 32000); // > old 20 s bound
  assert.deepEqual(hold.statuses, [0, 2]); // no status 2 between stages
  assert.equal(hold.stopReason, 'air');
  assert.ok(logs.some((l) => l.includes('stage:') && l.includes('17:0->1010:0')));
});

test('no change for 30 s stops the hold (noProgressMs default)', async () => {
  const { r } = await runTimeline([]);
  const hold = r.data.history[0].logHits[0];
  assert.equal(hold.heldMs, 30000);
  assert.equal(hold.stopReason, 'no_progress');
  assert.deepEqual(hold.statuses, [0, 2]);
  assert.equal(r.reason, 'shafts_not_collected');
  assert.equal(r.data.history[0].stopReason, 'no_progress');
});

test('explicit noProgressMs wins over the 30 s default', async () => {
  const { r } = await runTimeline([], { deps: { noProgressMs: 10000 } });
  const hold = r.data.history[0].logHits[0];
  assert.equal(hold.heldMs, 10000);
  assert.equal(hold.stopReason, 'no_progress');
});

test('a bark drop does not end the hold: active at 13 s, stops only at the 30 s no-progress window', async () => {
  // User-verified: after BARK drops you keep holding ~12 s on the barkless tree.
  const { r, counts } = await runTimeline([{ at: 0, bark: 1 }], { digDeps: { holdMs: 120000 } });
  const hold = r.data.history[0].logHits[0];
  assert.equal(counts.bark, 1);
  assert.equal(r.data.history[0].drops.bark, 1);
  assert.ok(hold.heldMs > 13000, `hold ended at ${hold.heldMs}, must survive 13 s after bark`);
  assert.equal(hold.heldMs, 30000); // only the configured no-progress window stops it
  assert.equal(hold.stopReason, 'no_progress');
  assert.deepEqual(hold.statuses, [0, 2]); // one continuous hold, one terminal status
});

test('hard hold cap stops the hold and still sends the terminal packet', async () => {
  const { r } = await runTimeline([], { digDeps: { holdMs: 5000 } });
  const hold = r.data.history[0].logHits[0];
  assert.equal(hold.heldMs, 5000);
  assert.equal(hold.stoppedBy, 'timeout');
  assert.deepEqual(hold.statuses, [0, 2]);
});

test('Shaft target stops the hold early', async () => {
  const { r, writes } = await runTimeline([{ at: 500, shaft: 1 }], { deps: { shaftsTarget: 1 } });
  assert.equal(r.ok, true, JSON.stringify(r));
  const hold = r.data.history[0].logHits[0];
  assert.equal(hold.heldMs, 500);
  assert.equal(hold.stopReason, 'target');
  assert.deepEqual(writes, [0, 2]);
});

test('air stops the hold early', async () => {
  const { r, writes } = await runTimeline([{ at: 700, block: [0, 0] }]);
  const hold = r.data.history[0].logHits[0];
  assert.equal(hold.heldMs, 700);
  assert.equal(hold.stopReason, 'air');
  assert.deepEqual(writes, [0, 2]);
});

test('full sequence WITH bark: bark -> sawdust -> Shaft -> second Shaft in ONE hold', async () => {
  const { r, logs, writes } = await runTimeline([
    { at: 3000, block: [1010, 0], bark: 1 },
    { at: 6000, block: [1010, 1], sawdust: 1, shaft: 1 },
    { at: 9000, block: [1010, 3], shaft: 1 },
  ]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(writes, [0, 2]); // one hold, one terminal packet
  const tree = r.data.history[0];
  assert.equal(tree.logHits.length, 1);
  assert.equal(tree.outcome, 'two_shafts');
  assert.deepEqual(tree.drops, { bark: 1, sawdust: 1, shafts: 2 });
  assert.ok(logs.some((l) => l.includes('drops=bark:1')));
  assert.ok(logs.some((l) => l.includes('drops=bark:1,sawdust:1,shaft:2')));
});

test('full sequence WITHOUT bark: sawdust(es) -> Shaft -> second Shaft in ONE hold', async () => {
  const { r, logs, writes } = await runTimeline([
    { at: 3000, block: [1010, 0], sawdust: 1 },
    { at: 6000, block: [1010, 1], sawdust: 1, shaft: 1 },
    { at: 9000, block: [1010, 3], shaft: 1 },
  ]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(writes, [0, 2]);
  const tree = r.data.history[0];
  assert.equal(tree.outcome, 'two_shafts');
  assert.deepEqual(tree.drops, { bark: 0, sawdust: 2, shafts: 2 });
  assert.ok(!logs.some((l) => l.includes('drops=bark')));
});

test('loot pickup failure is retried after the hold and does not abort', async () => {
  let attempts = 0;
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => [], slots: [] },
    blockAt: () => ({ type: 17, metadata: 0 }),
  };
  const logs = [];
  const r = await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block: { type: 17, metadata: 0, position: { x: 2, y: 64, z: 0 } }, point: { x: 2, y: 64, z: 0 } }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    digBlockHold: () => ok({ heldMs: 1000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 }),
    sleep: async () => {}, shaftHitWaitMs: 0,
    log: (line) => logs.push(line),
    maxLogs: 1, maxLegs: 1,
    forage: {
      collectLootOnce: async () => {
        attempts++;
        return attempts === 1 ? { ok: false, reason: 'pickup_failed', data: { stage: 'pickup' } } : ok({});
      },
    },
  });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'shafts_not_collected'); // loot error did not abort
  const hold = r.data.history[0].logHits[0];
  assert.equal(hold.lootError.reason, 'pickup_failed');
  assert.deepEqual(hold.lootAttempts.map((a) => a.ok), [false, true, true]); // retried up to the bound
  // Pickup failures are logged separately from block-stage lines.
  assert.ok(logs.some((l) => l.startsWith('collectShaftsFromLog loot:')));
  assert.ok(logs.some((l) => l.startsWith('collectShaftsFromLog hold:')));
});



test('explicit postShaftNoProgressMs wins over the 60 s default', async () => {
  const { r } = await runTimeline([{ at: 5000, shaft: 1 }], {
    deps: { postShaftNoProgressMs: 10000 }, digDeps: { holdMs: 120000 },
  });
  assert.equal(r.data.history[0].logHits[0].heldMs, 15000);
});

test('2-Shaft per-tree cap stops the hold even when the global target is higher', async () => {
  const { r } = await runTimeline([
    { at: 5000, block: [1010, 1], shaft: 1 },
    { at: 10000, block: [1010, 3], shaft: 1 },
  ], { deps: { shaftsTarget: 4 }, digDeps: { holdMs: 120000 } });
  const hold = r.data.history[0].logHits[0];
  assert.equal(hold.heldMs, 10000);
  assert.equal(hold.stopReason, 'tree_cap');
  assert.equal(r.data.history[0].outcome, 'two_shafts');
});

test('chewed log + Sharp Stone: metadata advances 0->1->3 and two Shafts are collected', async () => {
  let block = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  let shafts = 0;
  let holds = 0;
  const equipped = [];
  const logs = [];
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: {
      items: () => {
        const items = [];
        if (shafts) items.push({ type: 280, count: shafts });
        items.push({ type: 22567, count: 1, metadata: holds > 1 ? 1 : 0 }); // Sharp Stone wears by 1
        return items;
      },
      slots: [],
    },
    blockAt: () => block,
  };
  const r = await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block, point: { x: 2, y: 64, z: 0 } }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    equipById: (_b, id) => { equipped.push(id); return ok({}); },
    digBlockHold: () => {
      holds++;
      if (holds === 1) { block = { type: 1010, metadata: 0, name: 'Повреждённая древесина', position: block.position }; return ok({ heldMs: 1000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 }); }
      block = { type: 1010, metadata: 3, name: 'Повреждённая древесина', position: block.position }; shafts = 2;
      return ok({ heldMs: 20000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 });
    },
    sleep: async () => {}, shaftHitWaitMs: 0,
    log: (l) => logs.push(l),
    shaftsTarget: 2, maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.shafts, 2);
  assert.deepEqual(equipped, [22567]); // Sharp Stone preferred
  assert.ok(logs.some((l) => l.includes('tool=22567 usesBefore=8')));
  assert.ok(logs.some((l) => l.includes('uses=8->7'))); // durability tracked before/after
});

test('chewed log without tools falls back to empty hand', async () => {
  let block = { type: 17, metadata: 0, position: { x: 2, y: 64, z: 0 } };
  let holds = 0;
  const equipped = [];
  const logs = [];
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => [], slots: [] },
    blockAt: () => block,
  };
  await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block, point: { x: 2, y: 64, z: 0 } }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    equipById: (_b, id) => { equipped.push(id); return ok({}); },
    digBlockHold: () => {
      holds++;
      block = { type: 1010, metadata: holds, position: block.position };
      return ok({ heldMs: 1000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 });
    },
    sleep: async () => {}, shaftHitWaitMs: 0,
    log: (l) => logs.push(l),
    maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.deepEqual(equipped, []); // nothing to equip
  assert.ok(logs.some((l) => l.includes('tool=empty_hand')));
});

test('0-use Sharp Stone is not equipped; Pointy Stick with uses is used', async () => {
  let block = { type: 17, metadata: 0, position: { x: 2, y: 64, z: 0 } };
  let holds = 0;
  const equipped = [];
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: {
      items: () => [
        { type: 22567, count: 1, metadata: 8 }, // Sharp Stone: 0 uses left
        { type: 22565, count: 1, metadata: 0 }, // Pointy Stick: 2 uses
      ],
      slots: [],
    },
    blockAt: () => block,
  };
  await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block, point: { x: 2, y: 64, z: 0 } }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    equipById: (_b, id) => { equipped.push(id); return ok({}); },
    digBlockHold: () => {
      holds++;
      block = { type: 1010, metadata: holds, position: block.position };
      return ok({ heldMs: 1000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 });
    },
    sleep: async () => {}, shaftHitWaitMs: 0,
    maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.deepEqual(equipped, [22565]); // never the 0-use tool
});

test('chewed holds continue on the SAME point: Shaft #1 then Shaft #2, exactly 2 chewed holds', async () => {
  let block = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  let shafts = 0;
  let calls = 0;
  const points = [];
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => (shafts ? [{ type: 280, count: shafts }] : []), slots: [] },
    blockAt: () => block,
  };
  const r = await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block, point: { x: 2, y: 64, z: 0 } }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    digBlockHold: (_b, p) => {
      calls++; points.push(`${p.x},${p.y},${p.z}`);
      if (calls === 1) { block = { type: 1010, metadata: 0, name: 'chewed', position: block.position }; return ok({ heldMs: 1000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 }); }
      if (calls === 2) { block = { type: 1010, metadata: 1, name: 'chewed', position: block.position }; shafts = 1; return ok({ heldMs: 12000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 }); }
      block = { type: 1010, metadata: 3, name: 'chewed', position: block.position }; shafts = 2;
      return ok({ heldMs: 12000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 });
    },
    sleep: async () => {}, shaftHitWaitMs: 0,
    shaftsTarget: 2, maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(calls, 3); // 1 trunk hold + exactly 2 chewed holds
  assert.equal(r.data.history[0].logHits.filter((h) => h.via === 'chisel_hold').length, 2);
  assert.ok(points.every((p) => p === points[0]), 'never switched point');
});

test('a chewed hold with no Shaft and no metadata advance blacklists the point and moves on', async () => {
  const trunkA = { type: 17, metadata: 0, name: 'A', position: { x: 2, y: 64, z: 0 } };
  const trunkB = { type: 17, metadata: 0, name: 'B', position: { x: 4, y: 64, z: 0 } };
  const blocks = { [2]: { type: 17, metadata: 0 }, [4]: { type: 17, metadata: 0 } };
  let calls = 0;
  const points = [];
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => [], slots: [] },
    blockAt: (p) => blocks[Math.floor(p.x)] || { type: 0 },
  };
  const r = await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: (_b, _ids, _r, scan) => {
      for (const t of [trunkA, trunkB]) {
        if (scan && scan.filter && !scan.filter(t, t.position)) continue;
        return ok({ block: t, point: t.position });
      }
      return fail('блок не найден');
    } },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    digBlockHold: (_b, p) => {
      calls++; points.push(`${p.x}`);
      const x = Math.floor(p.x);
      if (calls === 1 || calls === 3) blocks[x] = { type: 1010, metadata: 0 }; // trunk -> chewed
      return ok({ heldMs: 30000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 }); // then no progress
    },
    sleep: async () => {}, shaftHitWaitMs: 0,
    maxLogs: 2, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.equal(r.ok, false);
  assert.equal(calls, 4); // A: trunk + chewed, then B: trunk + chewed (A blacklisted)
  assert.deepEqual(points, ['2', '2', '4', '4']);
  assert.equal(r.data.history.length, 2);
});

test('chewed attempts are bounded by chewedDigAttempts', async () => {
  let block = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  let calls = 0;
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => [], slots: [] },
    blockAt: () => block,
  };
  const r = await bootstrap.collectShaftsFromLog(bot, {
    blocks: { findNearestBlock: () => ok({ block, point: { x: 2, y: 64, z: 0 } }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    digBlockHold: () => {
      calls++;
      const meta = calls === 1 ? 0 : calls - 1; // trunk -> 0, then 1,2,3: keeps advancing
      block = { type: calls === 1 ? 1010 : 1010, metadata: meta, name: 'chewed', position: block.position };
      return ok({ heldMs: 5000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 });
    },
    sleep: async () => {}, shaftHitWaitMs: 0,
    shaftsTarget: 4, maxLogs: 1, maxLegs: 1, chewedDigAttempts: 3,
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.equal(r.ok, false);
  assert.equal(calls, 4); // trunk hold + exactly 3 chewed attempts
  assert.equal(r.data.history[0].logHits.filter((h) => h.via === 'chisel_hold').length, 3);
});
test('chewed log + chisel stops hold immediately (chewed_ready); without chisel it waits no_progress', async () => {
  const extra = { deps: { equipById: async () => ok({}), waitFor: async () => true, equipDeps: {} } };
  // Chisel available: empty-hand hold stops at conversion, no ~30 s no-progress.
  const withChisel = await runTimeline([{ at: 5000, block: [1010, 0] }], Object.assign({ counts: { chisel: 1 } }, extra));
  assert.ok(withChisel.r.data && Array.isArray(withChisel.r.data.history) && withChisel.r.data.history.length, `history empty, reason=${withChisel.r.reason}`);
  const holdWith = withChisel.r.data.history[0].logHits[0];
  assert.equal(holdWith.stopReason, 'chewed_ready');
  assert.equal(holdWith.heldMs, 5000); // stops at conversion, not at 30 s
  assert.ok(withChisel.logs.some((l) => l.includes('stage:') && l.includes('17:0->1010:0')));

  // Control: no chisel in inventory -> full no-progress window (30 s) on the
  // chewed log before any hand phase.
  const noChisel = await runTimeline([{ at: 5000, block: [1010, 0] }], extra);
  assert.ok(noChisel.r.data && Array.isArray(noChisel.r.data.history) && noChisel.r.data.history.length, `history empty, reason=${noChisel.r.reason}`);
  const holdNo = noChisel.r.data.history[0].logHits[0];
  assert.equal(holdNo.stopReason, 'no_progress');
  assert.notEqual(holdNo.heldMs, 5000); // did NOT stop at conversion
});
