'use strict';

// Durability-aware material chain: Pointy Stick (2 uses) and Sharp Stone
// (8 uses) from ChiselItemWood.java:16 / ChiselItemStone.java:22. The TOOLS wear
// out (damage lives in 1.6.4 item metadata); Shafts are plain sticks.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const bootstrap = require('../skills/bootstrap');

const ok = (data) => ({ ok: true, data: data || {} });
const fail = (reason, data) => ({ ok: false, reason, data: data || {} });

function makeBot(counts, damage) {
  const bot = {
    counts, damage: damage || {},
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: {
      items: () => Object.keys(bot.counts)
        .filter((id) => bot.counts[id] > 0)
        .map((id) => ({ type: Number(id), count: bot.counts[id], metadata: bot.damage[id] || 0 })),
      slots: [],
    },
    blockAt: (p) => ({ type: 1027, metadata: 0, position: { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } }),
  };
  return bot;
}

// Common deps: stone found after one exploration leg, crafting mocks that keep
// inventory honest, chisel action that wears the tool by one use.
function makeDeps(bot, over) {
  const o = Object.assign({
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    equipById: () => ok({}),
    sleep: async () => {},
    log: () => {},
    blocks: {
      findNearestBlock: (b, ids, radius, scan) => {
        if (scan && scan.center) return fail('блок не найден', { local: true }); // anchor scan is tested separately
        if (scan && scan.filter && !scan.filter({ type: 1027, metadata: 0 }, { x: 2, y: 64, z: 0 })) return fail('filtered');
        return radius === 32 ? ok({ block: { type: 1027, metadata: 0 }, point: { x: 2, y: 64, z: 0 } }) : fail('блок не найден', { radius });
      },
    },
    goToWithTimeout: () => ok({}),
    collectShafts: async (b, od) => {
      b.counts[280] = Math.max(b.counts[280] || 0, Number(od.shaftsTarget));
      return ok({ shafts: b.counts[280] });
    },
    craftPointedStick: async (b) => {
      b.counts[280] = (b.counts[280] || 0) - 1;
      b.counts[22565] = (b.counts[22565] || 0) + 1;
      b.damage[22565] = 0;
      return ok({ id: 22565 });
    },
    craftPointedStone: async (b) => {
      b.counts[22566] = (b.counts[22566] || 0) - 1;
      b.counts[22567] = (b.counts[22567] || 0) + 1;
      b.damage[22567] = 0;
      return ok({ id: 22567 });
    },
    chiselAction: async (b, point, toolId) => {
      b.damage[toolId] = (b.damage[toolId] || 0) + 1;
      if (b.damage[toolId] >= bootstrap.TOOL_MAX_USES[toolId]) delete b.counts[toolId]; // server removes broken tool
      b.counts[22566] = (b.counts[22566] || 0) + 1;
      return ok({ toolId });
    },
  }, over || {});
  return o;
}

test('one Shaft is enough: craft called, stone search explores 8->16->32, 2 loose stones collected, bounded', async () => {
  const bot = makeBot({ 4: 1 }, {}); // vanilla cobblestone present: log only
  const logs = [];
  const shaftTargets = [];
  let travels = 0;
  const radii = [];
  const deps = makeDeps(bot, {
    log: (line) => logs.push(line),
    collectShafts: async (b, od) => { shaftTargets.push(od.shaftsTarget); b.counts[280] = Math.max(b.counts[280] || 0, Number(od.shaftsTarget)); return ok({}); },
    blocks: {
      findNearestBlock: (_b, ids, radius, scan) => {
        radii.push(radius);
        if (scan && scan.filter && !scan.filter({ type: 1027, metadata: 0 }, { x: 2, y: 64, z: 0 })) return fail('filtered');
        if (radius === 32 && travels > 0) return ok({ block: { type: 1027, metadata: 0 }, point: { x: 2, y: 64, z: 0 } });
        return fail('блок не найден', { radius });
      },
    },
    goToWithTimeout: () => { travels++; return ok({}); },
  });
  const r = await bootstrap.gatherStoneAxeMaterials(bot, deps);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(shaftTargets[0], 1); // stops at ONE Shaft, never waits for a second
  assert.ok(radii.includes(8) && radii.includes(16) && radii.includes(32), `radii=${radii}`);
  assert.ok(travels >= 1, 'exploration happened');
  assert.equal(bot.counts[22566] >= 2, true);
  assert.equal(r.data.shafts >= 8, true);
  assert.equal(r.data.stones >= 2, true);
  assert.ok(r.data.crafts >= 2); // Pointy Stick + Sharp Stone
  assert.ok(r.data.steps <= 32, 'bounded');
  assert.ok(logs.some((l) => l.includes('cobblestone #4') && l.includes('22566')), 'vanilla cobble logged, not used');
  assert.ok(logs.some((l) => l.includes('uses=')), 'durability logged');
});

test('Pointy Stick breaks after 2 uses: replacement is crafted from a spare Shaft', async () => {
  const bot = makeBot({ 280: 2 }, {}); // one Shaft for the first stick + one spare
  let stickCrafts = 0;
  let stickChisels = 0;
  const deps = makeDeps(bot, {
    craftPointedStick: async (b) => {
      stickCrafts++;
      b.counts[280] = (b.counts[280] || 0) - 1;
      b.counts[22565] = (b.counts[22565] || 0) + 1;
      b.damage[22565] = 0;
      return ok({ id: 22565 });
    },
    chiselAction: async (b, point, toolId) => {
      b.damage[toolId] = (b.damage[toolId] || 0) + 1;
      if (b.damage[toolId] >= bootstrap.TOOL_MAX_USES[toolId]) delete b.counts[toolId];
      // No stone on the first two (stick) uses, then one: forces the recraft.
      if (toolId === 22565) stickChisels++;
      if (toolId !== 22565 || stickChisels > 2) b.counts[22566] = (b.counts[22566] || 0) + 1;
      return ok({ toolId });
    },
  });
  const r = await bootstrap.gatherStoneAxeMaterials(bot, deps);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(stickCrafts, 2); // initial + replacement after the break
  assert.ok(r.data.history.some((h) => h.type === 'recraft' && h.toolId === 22565));
});

test('no spare material -> honest tool_broken_no_spare, no infinite loop', async () => {
  const bot = makeBot({ 280: 1 }, {});
  const deps = makeDeps(bot, {
    chiselAction: async (b, point, toolId) => {
      b.damage[toolId] = (b.damage[toolId] || 0) + 1;
      if (b.damage[toolId] >= bootstrap.TOOL_MAX_USES[toolId]) delete b.counts[toolId];
      return ok({ toolId }); // never yields a stone
    },
  });
  const r = await bootstrap.gatherStoneAxeMaterials(bot, deps);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'tool_broken_no_spare');
  assert.equal(bot.counts[280] || 0, 0); // the only Shaft was consumed by the first stick
});

test('Sharp Stone wears after 8 uses: replacement from a spare loose stone, totals reached', async () => {
  const bot = makeBot({ 280: 8, 22565: 1, 22566: 2 }, { 22565: 0 });
  let stoneCrafts = 0;
  let sharpChisels = 0;
  const deps = makeDeps(bot, {
    craftPointedStone: async (b) => {
      stoneCrafts++;
      b.counts[22566] = (b.counts[22566] || 0) - 1;
      b.counts[22567] = (b.counts[22567] || 0) + 1;
      b.damage[22567] = 0;
      return ok({ id: 22567 });
    },
    chiselAction: async (b, point, toolId) => {
      b.damage[toolId] = (b.damage[toolId] || 0) + 1;
      if (b.damage[toolId] >= bootstrap.TOOL_MAX_USES[toolId]) delete b.counts[toolId];
      if (toolId === 22567) sharpChisels++;
      if (toolId === 22567 && sharpChisels > 8) b.counts[22566] = (b.counts[22566] || 0) + 1;
      return ok({ toolId });
    },
  });
  const r = await bootstrap.gatherStoneAxeMaterials(bot, deps);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(stoneCrafts, 2); // initial Sharp Stone + replacement after 8 uses
  assert.ok(r.data.stones >= 2);
  assert.ok(r.data.history.some((h) => h.type === 'recraft' && h.toolId === 22567));
});

test('stone chisel hold: metadata 0->2->4->6->8 yields 4 stones, then 12 gravel, 15 finish; no digBlockFull', async () => {
  const counts = { 280: 1, 22565: 1, 22566: 0 };
  const bot = makeBot(counts, { 22565: 0 });
  bot.client = { write: () => {} };
  let meta = 0; let t = 0;
  const logs = []; const fullDigs = [];
  bot.blockAt = () => ({ type: 1, metadata: meta, position: { x: 2, y: 64, z: 0 } });
  const r = await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    chiselAction: null, // use the real sustained-hold chisel path
    log: (l) => logs.push(l),
    digBlockFull: () => { fullDigs.push(1); return ok({}); }, // must never break the stone
    digDeps: {
      now: () => t,
      sleep: async (ms) => {
        t += ms;
        if (t % 1000 !== 0) return;
        if (meta < 8) { meta += 2; counts[22566] = (counts[22566] || 0) + 1; } // 2,4,6,8 -> 4 stones
        else if (meta === 8) meta = 12; // gravel
        else if (meta === 12) meta = 15; // gravel + finish
      },
      pollMs: 100, holdMs: 120000,
    },
    stonesPerBlock: 99, targetStones: 5, // observe the whole sequence, not just the 4-stone target
    maxSteps: 1,
  }));
  assert.equal(r.reason, 'no_shaft'); // bounded: one chisel step only
  assert.equal(fullDigs.length, 0); // no full break of the stone
  const entry = r.data.history.find((h) => h.type === 'chisel');
  assert.equal(entry.action.data.stonesAfter, 4);
  assert.equal(entry.action.data.gravelSeen, true);
  assert.equal(entry.action.data.stageAfter, '1:15');
  assert.deepEqual(entry.action.data.statuses, [0, 2]); // one continuous hold
  assert.ok(logs.some((l) => l.includes('stage:') && l.includes('->1:12')));
  assert.ok(logs.some((l) => l.includes('gravel:')));
});

test('chisel hold with no block change -> chisel_no_progress with full diagnostics', async () => {
  const counts = { 280: 1, 22565: 1 };
  const bot = makeBot(counts, { 22565: 0 });
  bot.client = { write: () => {} };
  let holds = 0;
  const r = await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    chiselAction: null,
    digBlockHold: () => { holds++; return ok({ heldMs: 10000, stoppedBy: 'timeout', statuses: [0, 2], terminalStatus: 2 }); },
    maxSteps: 8,
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'stone_no_conversion'); // bounded probe: block never changed
  assert.equal(r.data.failureKind, 'chisel_no_progress');
  assert.equal(holds, 1); // the unchanged block is never dug again
  // Enriched diagnostics.
  assert.equal(r.data.point, '2,64,0');
  assert.equal(r.data.blockBefore, '1027:0');
  assert.equal(r.data.blockAfter, '1027:0');
  assert.equal(typeof r.data.reachXZ, 'number');
  assert.equal(r.data.toolId, 22565);
  assert.equal(r.data.usesBefore, 2);
  assert.equal(r.data.usesAfter, 2);
  assert.equal(r.data.hold.heldMs, 10000);
  assert.equal(r.data.hold.stoppedBy, 'timeout');
  assert.deepEqual(r.data.hold.statuses, [0, 2]);
  assert.equal(r.data.hold.ok, true);
});

test('stone chisel: out of reach -> out_of_reach, no hold', async () => {
  const counts = { 280: 1, 22565: 1 };
  const bot = makeBot(counts, { 22565: 0 });
  bot.entity.position = { x: 100, y: 64, z: 100 };
  bot.client = { write: () => {} };
  let holds = 0;
  const r = await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    chiselAction: null,
    digBlockHold: () => { holds++; return ok({}); }, maxUnreachableTargets: 3,
    findApproachPos: () => ok({ point: { x: 2, y: 64, z: 0 } }),
    goTo: () => ({ ok: false, reason: 'noPath' }), // navigation cannot arrive
    maxSteps: 4,
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'out_of_reach');
  assert.equal(holds, 0);
  assert.ok(r.data.reachXZ > 4.5);
  assert.equal(r.data.cause, 'no_navigation');
});

test('stone chisel: non-convertible block -> stone_not_convertible, no hold', async () => {
  const counts = { 280: 1, 22565: 1 };
  const bot = makeBot(counts, { 22565: 0 });
  bot.blockAt = () => ({ type: 5, metadata: 0, position: { x: 2, y: 64, z: 0 } });
  bot.client = { write: () => {} };
  let holds = 0;
  const r = await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    chiselAction: null,
    digBlockHold: () => { holds++; return ok({}); }, maxUnreachableTargets: 3,
    maxSteps: 4,
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'stone_not_convertible');
  assert.equal(holds, 0);
  assert.equal(r.data.block, '5:0');
  assert.deepEqual(r.data.convertibleIds, [1, 1027]);
});

test('stone chisel: convertible stone with metadata change continues', async () => {
  const counts = { 280: 1, 22565: 1 };
  const bot = makeBot(counts, { 22565: 0 });
  let meta = 0;
  bot.blockAt = () => ({ type: 1, metadata: meta, position: { x: 2, y: 64, z: 0 } });
  bot.client = { write: () => {} };
  const r = await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    chiselAction: null,
    digBlockHold: () => { meta = 2; counts[22566] = (counts[22566] || 0) + 1; return ok({ heldMs: 1000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 }); },
    maxSteps: 1,
  }));
  assert.notEqual(r.reason, 'chisel_no_progress');
  const entry = (r.data && r.data.history || []).find((h) => h.type === 'chisel');
  assert.ok(entry, JSON.stringify(r));
  assert.equal(entry.action.data.stageBefore, '1:0');
  assert.equal(entry.action.data.stageAfter, '1:2');
});

test('chisel prefers Sharp Stone; falls back to Pointy Stick when Sharp Stone has 0 uses', async () => {
  const runOnce = async (damage) => {
    const counts = { 280: 1, 22565: 1, 22567: 1 };
    const bot = makeBot(counts, Object.assign({ 22565: 0 }, damage));
    const tools = [];
    await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
      chiselAction: async (b, p, toolId) => { tools.push(toolId); return ok({}); },
      targetStones: 1, maxSteps: 1,
    }));
    return tools;
  };
  assert.deepEqual(await runOnce({ 22567: 0 }), [22567]); // Sharp Stone preferred
  assert.deepEqual(await runOnce({ 22567: 8 }), [22565]); // 0-use Sharp Stone never used
});

test('Sharp Stone source requires verified loose-stone metadata (22566 0/1/2)', async () => {
  const runWith = async (metadata) => {
    const counts = { 280: 1, 22565: 1, 22566: 1 };
    const bot = makeBot(counts, { 22565: 0 });
    bot.damage[22566] = metadata;
    return bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, { chiselAction: async () => ok({}), maxSteps: 1 }));
  };
  for (const meta of [0, 1, 2]) {
    const r = await runWith(meta);
    assert.notEqual(r.reason, 'loose_stone_metadata_unverified', `metadata ${meta} must be accepted`);
  }
  const bad = await runWith(3);
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, 'loose_stone_metadata_unverified');
  assert.deepEqual(bad.data.observed, ['22566:3']);
  assert.equal(bad.data.attemptedRecipe, false); // recipe was NOT attempted
});

test('rough stone #1027 is searched first and metadata advance yields loose stones', async () => {
  const counts = { 280: 1, 22565: 1, 22566: 0 };
  const bot = makeBot(counts, { 22565: 0 });
  let meta = 0;
  bot.blockAt = () => ({ type: 1027, metadata: meta, position: { x: 2, y: 64, z: 0 } });
  bot.client = { write: () => {} };
  const idsSeen = [];
  const r = await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    chiselAction: null,
    blocks: { findNearestBlock: (_b, ids) => { idsSeen.push(ids.join(',')); return ok({ block: { type: 1027, metadata: 0 }, point: { x: 2, y: 64, z: 0 } }); } },
    digBlockHold: () => { meta = 2; counts[22566] = (counts[22566] || 0) + 1; return ok({ heldMs: 8000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 }); },
    maxSteps: 1,
  }));
  assert.equal(idsSeen[0], '1027'); // verified convertBlock target first
  const entry = r.data.history.find((h) => h.type === 'chisel');
  assert.equal(entry.action.data.stageBefore, '1027:0');
  assert.equal(entry.action.data.stageAfter, '1027:2');
});

test('no fallback to #1: gatherStoneAxeMaterials does not search for smooth stone #1', async () => {
  const counts = { 280: 1, 22565: 1 };
  const bot = makeBot(counts, { 22565: 0 });
  bot.client = { write: () => {} };
  const searchedIds = [];
  const r = await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    blocks: {
      findNearestBlock: (_b, ids, radius, scan) => {
        if (scan && scan.center) return { ok: false, reason: 'блок не найден', data: { local: true } };
        searchedIds.push(...(Array.isArray(ids) ? ids.map(Number) : [Number(ids)]));
        return { ok: false, reason: 'блок не найден', data: { radius } };
      },
    },
  }));
  assert.equal(r.ok, false);
  assert.ok(!searchedIds.includes(1), `should not search for #1, searched=${JSON.stringify(searchedIds)}`);
  assert.ok(searchedIds.includes(1027), `should search for #1027, searched=${JSON.stringify(searchedIds)}`);
});

test('unreachable stone is logged and blacklisted; next stone is converted', async () => {
  const counts = { 280: 1, 22565: 1 };
  const bot = makeBot(counts, { 22565: 0 });
  bot.client = { write: () => {} };
  const logs = [];
  let holds = 0;
  const r = await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    chiselAction: null,
    log: (l) => logs.push(l),
    blocks: {
      findNearestBlock: (_b, _ids, _r, scan) => {
        const far = { type: 1027, metadata: 0 };
        if (!scan || !scan.filter || scan.filter(far, { x: 20, y: 64, z: 0 })) return ok({ block: far, point: { x: 20, y: 64, z: 0 } });
        return ok({ block: { type: 1027, metadata: 0 }, point: { x: 2, y: 64, z: 0 } });
      },
    },
    findApproachPos: () => ok({ point: { x: 19, y: 64, z: 0 } }),
    goTo: () => ({ ok: false, reason: 'noPath' }),
    digBlockHold: () => { holds++; counts[22566] = (counts[22566] || 0) + 1; return ok({ heldMs: 5000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 }); },
    maxSteps: 4,
  }));
  assert.ok(logs.some((l) => l.includes('out_of_reach:') && l.includes('reachXZ=') && l.includes('cause=') && l.includes('navReason=')), JSON.stringify(logs));
  assert.equal(holds, 1); // only the reachable second stone was held
  assert.notEqual(r.reason, 'out_of_reach');
});

test('all bounded stone targets unreachable -> honest out_of_reach, no infinite loop', async () => {
  const counts = { 280: 1, 22565: 1 };
  const bot = makeBot(counts, { 22565: 0 });
  bot.client = { write: () => {} };
  let holds = 0; let scans = 0;
  const r = await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    chiselAction: null,
    blocks: {
      findNearestBlock: (_b, _ids, _r, scan) => {
        scans++;
        const far = { type: 1027, metadata: 0 };
        if (scan && scan.filter && !scan.filter(far, { x: 20, y: 64, z: 0 })) return { ok: false, reason: 'блок не найден', data: {} };
        return ok({ block: far, point: { x: 20, y: 64, z: 0 } });
      },
    },
    findApproachPos: () => ok({ point: { x: 19, y: 64, z: 0 } }),
    goTo: () => ({ ok: false, reason: 'noPath' }),
    digBlockHold: () => { holds++; return ok({}); }, maxUnreachableTargets: 3,
    maxSteps: 16,
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'out_of_reach');
  assert.equal(holds, 0);
  assert.ok(scans < 100, `bounded scans=${scans}`); // no infinite search loop
});

test('20 s without stone change stops the probe (default stoneProbeMs)', async () => {
  const counts = { 280: 1, 22565: 1 };
  const bot = makeBot(counts, { 22565: 0 });
  bot.client = { write: () => {} };
  bot.blockAt = () => ({ type: 1, metadata: 0, position: { x: 2, y: 64, z: 0 } });
  let t = 0;
  const r = await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    chiselAction: null,
    digDeps: { now: () => t, sleep: async (ms) => { t += ms; }, pollMs: 100, holdMs: 120000 },
    maxSteps: 1,
  }));
  assert.equal(r.reason, 'stone_no_conversion');
  assert.equal(r.data.hold.heldMs, 20000); // LONG probe, then release
});

test('stone metadata change at 10 s keeps the long hold alive past 20 s', async () => {
  const counts = { 280: 1, 22565: 1 };
  const bot = makeBot(counts, { 22565: 0 });
  bot.client = { write: () => {} };
  let meta = 0; let t = 0;
  bot.blockAt = () => ({ type: 1, metadata: meta, position: { x: 2, y: 64, z: 0 } });
  const r = await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    chiselAction: null,
    digDeps: { now: () => t, sleep: async (ms) => { t += ms; if (t >= 10000) meta = 2; }, pollMs: 100, holdMs: 120000 },
    maxSteps: 1,
  }));
  const entry = r.data.history.find((h) => h.type === 'chisel');
  assert.ok(entry, JSON.stringify(r));
  assert.equal(entry.action.data.heldMs, 30000); // 20 s after the 10 s change, not at 20 s total
});

test('at most 3 stone targets are tried, then an honest bounded summary', async () => {
  const counts = { 280: 1, 22565: 1 };
  const bot = makeBot(counts, { 22565: 0 });
  bot.client = { write: () => {} };
  bot.blockAt = (p) => ({ type: 1027, metadata: 0, position: p }); // never converts
  let t = 0;
  const logs = [];
  const r = await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    chiselAction: null,
    log: (l) => logs.push(l),
    blocks: {
      findNearestBlock: (_b, ids, _r, scan) => {
        for (let x = 2; x < 10; x++) {
          const pt = { x, y: 64, z: 0 };
          if (scan && scan.filter && !scan.filter({ type: ids.includes(1027) ? 1027 : 1 }, pt)) continue;
          return ok({ block: { type: ids.includes(1027) ? 1027 : 1, metadata: 0 }, point: pt });
        }
        return { ok: false, reason: 'блок не найден', data: {} };
      },
    },
    digDeps: { now: () => t, sleep: async (ms) => { t += ms; }, pollMs: 100, holdMs: 120000 },
    maxSteps: 16,
  }));
  assert.equal(r.reason, 'stone_no_conversion');
  assert.equal(r.data.bounded, true);
  assert.equal(r.data.maxStoneTargets, 3);
  assert.ok(r.data.tried.length <= 3 && r.data.tried.length >= 1, JSON.stringify(r.data.tried)); // capped, no 23-step spam
});

test('nearest stone unreachable -> exploration finds a reachable one -> hold proceeds', async () => {
  const counts = { 280: 1, 22565: 1 };
  const bot = makeBot(counts, { 22565: 0 });
  bot.client = { write: () => {} };
  let explored = false;
  let holds = 0;
  const r = await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    chiselAction: null,
    blocks: {
      findNearestBlock: (_b, _ids, _radius, scan) => {
        const far = { type: 1027, metadata: 0 };
        if (!scan || !scan.filter || scan.filter(far, { x: 20, y: 64, z: 0 })) return ok({ block: far, point: { x: 20, y: 64, z: 0 } });
        if (explored) return ok({ block: { type: 1027, metadata: 0 }, point: { x: 2, y: 64, z: 0 } });
        return { ok: false, reason: 'блок не найден', data: {} };
      },
    },
    goToWithTimeout: () => { explored = true; return ok({}); }, // exploration leg moves us
    findApproachPos: () => ok({ point: { x: 19, y: 64, z: 0 } }),
    goTo: () => ({ ok: false, reason: 'noPath' }),
    digBlockHold: () => { holds++; counts[22566] = (counts[22566] || 0) + 1; return ok({ heldMs: 5000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 }); },
    maxSteps: 4,
  }));
  assert.equal(explored, true); // searchResource explored instead of giving up
  assert.equal(holds, 1); // only the reachable stone was held
  assert.notEqual(r.reason, 'out_of_reach');
});

test('anchor local scan: bot 20 blocks away, stone near the anchor -> navigate back and hold', async () => {
  const counts = { 280: 0, 22565: 1 };
  const bot = makeBot(counts, { 22565: 0 });
  bot.entity.position = { x: 20, y: 64, z: 0 };
  bot.client = { write: () => {} };
  const navPoints = [];
  let holds = 0;
  const r = await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    chiselAction: null,
    collectShafts: async (b) => { b.counts[280] = 1; return ok({ point: { x: 0, y: 64, z: 0 } }); }, // tree anchor
    blocks: {
      findNearestBlock: (_b, ids, _r, scan) => {
        if (scan && scan.center) {
          if (ids.includes(1027)) return ok({ block: { type: 1027, metadata: 0 }, point: { x: 1, y: 64, z: 0 } });
          return fail('блок не найден', {});
        }
        return fail('блок не найден', {}); // no outward exploration needed
      },
    },
    goToWithTimeout: (p) => { navPoints.push(`${p.x},${p.y},${p.z}`); bot.entity.position = { x: 2, y: 64, z: 0 }; return ok({}); },
    digBlockHold: () => { holds++; counts[22566] = (counts[22566] || 0) + 1; return ok({ heldMs: 5000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 }); },
    maxSteps: 2,
  }));
  assert.deepEqual(navPoints, ['1,64,0']); // navigated back to the anchor area
  assert.equal(holds, 1);
  assert.notEqual(r.reason, 'out_of_reach');
});

test('anchor local scan: no stone near the anchor -> bounded outward exploration', async () => {
  const counts = { 280: 0, 22565: 1 };
  const bot = makeBot(counts, { 22565: 0 });
  bot.entity.position = { x: 20, y: 64, z: 0 };
  bot.client = { write: () => {} };
  let explored = 0;
  let holds = 0;
  await bootstrap.gatherStoneAxeMaterials(bot, makeDeps(bot, {
    chiselAction: null,
    collectShafts: async (b) => { b.counts[280] = 1; return ok({ point: { x: 0, y: 64, z: 0 } }); },
    blocks: {
      findNearestBlock: (_b, ids, _r, scan) => {
        if (scan && scan.center) return fail('блок не найден', {}); // anchor area empty
        return ids.includes(1027) ? ok({ block: { type: 1027, metadata: 0 }, point: { x: 20, y: 64, z: 2 } }) : fail('блок не найден', {}); // reachable from the bot
      },
    },
    goToWithTimeout: () => { explored++; bot.entity.position = { x: 2, y: 64, z: 0 }; return ok({}); },
    digBlockHold: () => { holds++; counts[22566] = (counts[22566] || 0) + 1; return ok({ heldMs: 5000, stoppedBy: 'observe', statuses: [0, 2], terminalStatus: 2 }); },
    maxSteps: 2,
  }));
  assert.equal(holds, 1); // outward search found a stone
  assert.equal(explored, 0); // stone found by scans before any exploration leg
});
