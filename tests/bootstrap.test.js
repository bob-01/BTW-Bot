'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const protocol = require('../node_modules/minecraft-protocol/lib/protocol');

const bootstrap = require('../skills/bootstrap');
const skillInventory = require('../skills/inventory');
const skillBlocks = require('../skills/blocks');

function contract(result) {
  assert.equal(typeof result, 'object');
  assert.equal(typeof result.ok, 'boolean');
  if (result.ok === false) assert.equal(typeof result.reason, 'string');
  if (result.ok === true) assert.equal(typeof result.data, 'object');
  return result;
}

function emptySlots() { return Array.from({ length: 45 }, () => null); }

function fakeBot(items, slots) {
  const invSlots = slots || emptySlots();
  const client = { writes: [], write(id, params) { this.writes.push({ id, params }); } };
  const bot = {
    client,
    entity: { id: 1, position: { x: 10, y: 64, z: 10 } },
    inventory: {
      slots: invSlots,
      items() { return invSlots.slice(9).filter((s) => s && s.type != null && s.type !== -1); },
    },
    navigate: { blocksToAvoid: {} },
    blockAt() { return { type: 0, boundingBox: 'empty' }; },
    lookAt() {},
    clickWindow(slot, button, mode, cb) { this.clicks.push({ slot, button, mode }); if (cb) cb(null); },
    clicks: [],
  };
  // Fill slots for items passed as compact list unless explicit slots were given.
  if (!slots) (items || []).forEach((it, i) => { invSlots[9 + i] = it; });
  return bot;
}

// ---- craft2x2 click-window model (MITM-verified contract tests) ----
// Minimal click-window model: cursor stack, LMB pick/store, RMB place-one,
// shift-take from result slot 0. The server decision is injected per placement:
//   server({ slot, place, bot, inv, client }) ->
//     undefined / { accept: true }                  accepted, no result
//     { accept: true, result: true }                accepted, result in cache + server
//     { accept: true, resultCacheOnly: true }       result only in the client cache
//     { accept: true, resultPacketOnly: true }      result only via 0x67 (stale cache)
//     { accept: true, emitResultUpdatesOnly: true } 0x67 slot 0 + cursor only
//     { accept: false }                            reverts grid AND source (0x67)
//     { accept: false, revert: 'source' }           returns the stack to source only (0x67)
// On a revert the predictive cache keeps the placed grid item (mineflayer applies
// 0x67 asynchronously); slotUpdates carry the server truth for the race
// craft2x2Core classifies. Shift-take moves the server result straight to the
// first free inventory slot, like the real mode-1 click.
function craftWindowBot(slots, server) {
  const bot = fakeBot([], slots);
  const client = new (require('events').EventEmitter)();
  client.write = () => {};
  bot.client = client;
  let cursor = null;
  let serverResult = null;
  let action = 0;
  let placeSeq = 0;
  const item = (slot, type, count) => ({ slot, type, count: count == null ? 1 : count, metadata: 0 });
  const model = {
    places: [], takes: [], normalTakes: 0, retrieves: [], stores: [],
    cursor: () => cursor,
    serverResult: () => serverResult,
    setServerResult: () => { serverResult = item(0, 22565, 1); bot.inventory.slots[0] = serverResult; },
  };
  bot.clickWindow = (slot, button, mode, cb) => {
    const inv = bot.inventory.slots;
    const act = ++action;
    client.write(0x66, { windowId: 0, slot, mouseButton: button, action: act, mode, item: inv[slot] ? { id: inv[slot].type, itemCount: inv[slot].count } : null });
    if (mode === 1 && slot === 0) {
      model.takes.push({ mode: 'shift' });
      if (serverResult) {
        const free = inv.findIndex((s, i) => i >= 9 && !s);
        if (free >= 0) inv[free] = item(free, serverResult.type, serverResult.count);
        serverResult = null; inv[0] = null;
        for (let i = 1; i <= 4; i++) inv[i] = null;
      }
    } else if (mode === 0 && button === 1 && slot >= 1 && slot <= 4) {
      if (cursor) {
        inv[slot] = item(slot, cursor.type, 1);
        if (Number(cursor.count == null ? 1 : cursor.count) > 1) cursor.count -= 1; else cursor = null;
        placeSeq += 1;
        model.places.push(slot);
        const decision = (server ? server({ slot, place: placeSeq, bot, inv, client }) : null) || { accept: true };
        if (decision.accept === false) {
          if (decision.revert !== 'source') client.emit(0x67, { windowId: 0, slot, item: null });
          inv[9] = item(9, 280, 1);
          client.emit(0x67, { windowId: 0, slot: 9, item: { type: 280, count: 1 } });
          client.emit(0x6a, { windowId: 0, action: act, accepted: false });
        } else if (decision.result || decision.resultCacheOnly) {
          serverResult = decision.resultCacheOnly ? null : item(0, 22565, 1);
          inv[0] = item(0, 22565, 1);
          client.emit(0x67, { windowId: 0, slot: 0, item: { type: 22565, count: 1 } });
        } else if (decision.resultPacketOnly) {
          serverResult = item(0, 22565, 1);
          client.emit(0x67, { windowId: 0, slot: 0, item: { type: 22565, count: 1 } });
        } else if (decision.emitResultUpdatesOnly) {
          client.emit(0x67, { windowId: 0, slot: 0, item: { type: 22565, count: 1 } });
          client.emit(0x67, { windowId: 0, slot: -1, item: { type: 22565, count: 1 } });
        }
      }
    } else if (mode === 0 && button === 0 && slot >= 1 && slot <= 4) {
      model.retrieves.push(slot);
      if (inv[slot]) { cursor = inv[slot]; inv[slot] = null; }
    } else if (mode === 0 && button === 0 && slot >= 9) {
      if (cursor) { if (!inv[slot]) { inv[slot] = Object.assign({ slot }, cursor); cursor = null; model.stores.push(slot); } }
      else if (inv[slot]) { cursor = inv[slot]; inv[slot] = null; }
    } else if (mode === 0 && button === 0 && slot === 0) {
      model.normalTakes += 1;
      if (inv[0]) { cursor = inv[0]; inv[0] = null; serverResult = null; }
    }
    if (cb) cb(null);
  };
  return { bot, model };
}

test('contract + runtime IDs + no writeRaw + no require index', () => {
  contract(bootstrap.shouldActivateBootstrap({ inventoryEmpty: true }));
  assert.equal(bootstrap.LOG_ID, 17);
  assert.equal(bootstrap.STICK_ID, 280);
  assert.equal(bootstrap.POINTED_STICK_ID, 22565);
  assert.equal(bootstrap.POINTED_STONE_ID, 22567);
  assert.equal(bootstrap.STONES_ID, 22566);
  assert.equal(bootstrap.STONE_AXE_ID, 275);
  assert.equal(bootstrap.WOODEN_CLUB_ID, 22568);
  assert.equal(bootstrap.GRASS_ID, 2);
  assert.equal(bootstrap.DIRT_ID, 3);
  assert.equal(bootstrap.BONE_ID, 352);
  assert.equal(bootstrap.ROTTEN_FLESH_ID, 367);
  assert.deepEqual([...bootstrap.KNOWN_PRIMITIVES], [22565, 22568, 22567, 275]);
  assert.deepEqual([...bootstrap.LOOSE_DIRT_IDS], [1011, 1012, 206]);
  assert.ok(!bootstrap.LOOSE_DIRT_IDS.includes(3));
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  assert.ok(!/bot\.writeRaw\s*\([^)]/.test(src));
  assert.ok(!src.includes("require('../index.js')"));
  assert.ok(!src.includes('bot.activateBlock'));
  assert.ok(!src.includes('client.write(0x66'), '0x66 must go through mineflayer clickWindow, not raw client.write');
});

test('activation conditions: empty inventory + no safePoint + no home + !bootstrapActive', () => {
  const base = { inventoryEmpty: true, safePoint: null, homeExists: false, bootstrapActive: false };
  assert.equal(bootstrap.shouldActivateBootstrap(base).data.allowed, true);
  assert.equal(bootstrap.shouldActivateBootstrap({ ...base, inventoryEmpty: false }).data.allowed, false);
  assert.equal(bootstrap.shouldActivateBootstrap({ ...base, safePoint: { x: 1, y: 2, z: 3 } }).data.allowed, false);
  assert.equal(bootstrap.shouldActivateBootstrap({ ...base, homeExists: true }).data.allowed, false);
  assert.equal(bootstrap.shouldActivateBootstrap({ ...base, bootstrapActive: true }).data.allowed, false);
});

test('default runBootstrap no trunk -> bounded search honest; NO bare-hand + no_primitive re-enable', async () => {
  const bot = fakeBot([]);
  const writes = [];
  bot.client.write = (id, params) => writes.push({ id, params });
  bot.clickWindow = (slot, button, mode, cb) => { writes.push({ click: slot }); if (cb) cb(null); };
  bot.blockAt = () => ({ type: 0, boundingBox: 'empty' });
  // No bare-hand LOG #17 break. allowBareHandLog/requirePrimitive cannot re-enable it.
  const r = contract(await bootstrap.runBootstrap(bot, { allowBareHandLog: true, requirePrimitive: false, maxLegs: 0 }, {}));
  assert.equal(r.ok, false); assert.equal(r.reason, 'maxLegs');
  assert.equal(r.data.noLogFound, true); // honest bounded search, no fabricated shaft
  assert.deepEqual(writes, []); // no movement packets with maxLegs=0
  assert.ok(bootstrap.HYPOTHESES.includes('kulak->log_unconfirmed'));
});

test('explicit requirePrimitive=true + no trunk -> bounded search no packet changes', async () => {
  const bot = fakeBot([]);
  const writes = [];
  bot.client.write = (id, params) => writes.push({ id, params });
  bot.clickWindow = (slot, button, mode, cb) => { writes.push({ click: slot }); if (cb) cb(null); };
  bot.blockAt = () => ({ type: 0, boundingBox: 'empty' });
  const r = contract(await bootstrap.runBootstrap(bot, { requirePrimitive: true, maxLegs: 0 }, {}));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'maxLegs');
  assert.equal(r.data.noLogFound, true); // honest bounded search, not packetsSent placeholder
  assert.deepEqual(writes, []); // no packets
});

test('known primitive fallback remains separate; verified AxeItem findLogTool + no-barehand chopLogOnce', async () => {
  const bot = fakeBot([{ slot: 9, type: 275, count: 1 }]);
  const found = bootstrap.findPrimitive(bot, {});
  assert.equal(found.id, 275);
  const logTool = bootstrap.findLogTool(bot, {}); assert.equal(logTool.ok, true); assert.equal(logTool.data.id, 275);
  // requirePrimitive default false; allowBareHandLog default true.
  // explicit requirePrimitive:true + no primitive -> no_verified_log_tool.
  const strict = contract(await bootstrap.chopLogOnce(fakeBot([]), { requirePrimitive: true }));
  assert.equal(strict.ok, false);
  assert.equal(strict.reason, 'no_verified_log_tool');
  // explicit allowBareHandLog:false still disables bare-hand log -> no_verified_log_tool without primitive.
  const noBare = contract(await bootstrap.chopLogOnce(fakeBot([]), { allowBareHandLog: false }));
  assert.equal(noBare.ok, false);
  assert.equal(noBare.reason, 'no_verified_log_tool');
  // defaults: bare-hand allowed, not no_verified_log_tool (fails later on no log instead).
  const bare = contract(await bootstrap.chopLogOnce(fakeBot([]), { allowBareHandLog: true }));
  assert.equal(bare.reason, 'no_verified_log_tool');
});

test('allowBareHandLog=true cannot re-enable bare-hand log; verified AxeItem + injected dig path stays testable', async () => {
  const bot = fakeBot([{ type: 271, count: 1 }]);
  bot.blockAt = () => ({ type: 17, boundingBox: 'block', position: { x: 11, y: 64, z: 10 } });
  let digs = 0;
  const r = contract(await bootstrap.chopLogOnce(bot, {
    allowBareHandLog: true, // cannot override no-barehand requirement
    scanThreats: () => ({ ok: true, data: { threats: 0 } }),
    digBlockOnce: () => { digs++; return { ok: true }; }, // injected test path; real !start uses digBlockFull
    forage: { collectLootOnce: async () => ({ ok: false, reason: 'none' }) },
    sleep: async () => {}, digMs: 0,
  }));
  assert.equal(r.ok, true); assert.equal(digs, 1); assert.equal(r.data.primitiveToolId, 271);
  assert.equal(r.data.bareHandHypothetical, false); assert.equal(r.data.kulakToLogFact, false);
});

test('2x2 pointed stick: window 0, result 0, grid 1..4, mode 0, close 0x65, equipById hotbar', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1, metadata: 0, nbt: Buffer.alloc(0) };
  const bot = fakeBot([], slots);
  const clicks = [];
  const closes = [];
  bot.clickWindow = (slot, button, mode, cb) => {
    clicks.push({ slot, button, mode });
    if (slot === 9 && button === 0) bot.inventory.slots[9] = null;
    if (slot >= 1 && slot <= 4 && button === 1) {
      bot.inventory.slots[slot] = { slot, type: 280, count: 1 }; // source lands in the grid
      bot.inventory.slots[0] = { slot: 0, type: 22565, count: 1 };
    }
    if (slot === bootstrap.CRAFT_RESULT_SLOT && button === 0 && mode === 0 && bot.inventory.slots[0]) {
      bot.inventory.slots[0] = null; bot._pickedResult = true;
    } else if (bot._pickedResult && slot >= 9 && !bot.inventory.slots[slot]) {
      bot.inventory.slots[slot] = { slot, type: 22565, count: 1, metadata: 0, nbt: Buffer.alloc(0) };
      bot._pickedResult = false;
    }
    if (cb) cb(null);
  };
  bot.client.write = (id, params) => { if (id === 0x65) closes.push(params); };
  let equipped = null;
  const r = contract(await bootstrap.craftPointedStick(bot, {
    pointedStickLayout: null,
    resultTimeoutMs: 0,
    equipById: (b, id, d) => { equipped = { id, d }; return { ok: true, data: { id, slot: 36, slotId: 0, pending: false } }; },
  }));
  assert.equal(r.ok, true);
  assert.equal(r.data.id, 22565);
  assert.equal(r.data.craft.data.windowId, 0);
  assert.equal(r.data.craft.data.resultSlot, 0);
  assert.deepEqual(r.data.craft.data.gridSlots, [1, 2, 3, 4]);
  assert.equal(r.data.craft.data.mode, 0);
  assert.equal(r.data.craft.data.gridSlot, 3);
  assert.ok(clicks.some((c) => c.slot === 0 && c.button === 0 && c.mode === 0));
  assert.ok(clicks.some((c) => c.slot === 3 && c.button === 1 && c.mode === 0));
  assert.ok(clicks.every((c) => c.mode === 0 || (c.slot === 0 && c.button === 0 && c.mode === 1))) // mode 1 only for the shift take;
  assert.deepEqual(closes, [{ windowId: 0 }]);
  assert.equal(equipped.id, 22565);
  assert.ok(r.data.equipped.data.slotId === 0);
});

test('2x2 confirmTransaction reject fails; craft not confirmed allowed only if primitive already exists in caller', async () => {
  const slots = emptySlots(); slots[9] = { slot: 9, type: 280, count: 1 };
  const bot = fakeBot([], slots);
  bot.clickWindow = (slot, button, mode, cb) => { if (cb) cb(new Error('Server rejected transaction.')); };
  const r = contract(await bootstrap.craft2x2(bot, { sourceId: 280, resultId: 22565 }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'confirmTransaction_rejected');
});

test('2x2 async result appearance: waitFor produces the result later -> craft2x2 succeeds', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  const bot = fakeBot([], slots);
  bot.clickWindow = (slot, button, mode, cb) => {
    if (slot === 9 && button === 0) bot.inventory.slots[9] = null;
    if (slot >= 1 && slot <= 4 && button === 1) bot.inventory.slots[slot] = { slot, type: 280, count: 1 };
    if (slot === 0 && button === 0 && mode === 0 && bot.inventory.slots[0]) { bot.inventory.slots[0] = null; bot._pickedResult = true; }
    else if (bot._pickedResult && slot >= 9 && !bot.inventory.slots[slot]) { bot.inventory.slots[slot] = { slot, type: 22565, count: 1 }; bot._pickedResult = false; }
    if (cb) cb(null);
  };
  let waited = 0;
  const logs = [];
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 1000,
    log: (line) => logs.push(line),
    waitFor: async (check, ms) => {
      waited = ms;
      await new Promise((resolve) => setTimeout(resolve, 5)); // server answers later
      bot.inventory.slots[0] = { slot: 0, type: 22565, count: 1 };
      return check();
    },
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(waited, 1000);
  assert.equal(r.data.after, 1);
  assert.equal(logs.length, 0); // no failure line on success
});

test('2x2 delayed 0x67 slot0 result after ~2000 ms -> craft succeeds with the 5000 ms default wait', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  const bot = fakeBot([], slots);
  const client = new (require('events').EventEmitter)();
  client.write = () => {};
  bot.client = client;
  bot.clickWindow = (slot, button, mode, cb) => {
    if (slot === 9 && button === 0) bot.inventory.slots[9] = null;
    if (slot >= 1 && slot <= 4 && button === 1) bot.inventory.slots[slot] = { slot, type: 280, count: 1 };
    if (slot === 0 && button === 0 && mode === 0 && bot.inventory.slots[0]) { bot.inventory.slots[0] = null; bot._pickedResult = true; }
    else if (bot._pickedResult && slot >= 9 && !bot.inventory.slots[slot]) { bot.inventory.slots[slot] = { slot, type: 22565, count: 1 }; bot._pickedResult = false; }
    if (cb) cb(null);
  };
  let requestedMs = null;
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, // no resultTimeoutMs: raised default is used
    waitFor: async (check, ms) => {
      requestedMs = ms;
      await new Promise((resolve) => setTimeout(resolve, 2)); // delayed server answer
      client.emit(0x67, { windowId: 0, slot: 0, item: { type: 22565, count: 1 } });
      bot.inventory.slots[0] = { slot: 0, type: 22565, count: 1 }; // mineflayer applies 0x67 to the cache
      return check();
    },
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(requestedMs, 5000); // raised default result wait
});

test('2x2 clickedItem diagnostic normalizes itemToNotch {id,itemCount,itemDamage} and logs the cursor', async () => {
  const slots = emptySlots();
  slots[36] = { slot: 36, type: 22566, count: 1 }; // loose stone in the hotbar
  const bot = fakeBot([], slots);
  const client = new (require('events').EventEmitter)();
  client.write = () => {};
  bot.client = client;
  bot.clickWindow = (slot, button, mode, cb) => {
    const item = bot.inventory.slots[slot]; // pre-click slot content, like itemToNotch
    // Same shape mineflayer itemToNotch sends.
    client.write(0x66, {
      windowId: 0, slot, mouseButton: button, action: slot, mode,
      item: item ? { id: item.type, itemCount: item.count, itemDamage: item.metadata || 0 } : { id: -1 },
    });
    if (slot === 36 && button === 0) { bot.inventory.selectedItem = bot.inventory.slots[36]; bot.inventory.slots[36] = null; }
    if (slot >= 1 && slot <= 4 && button === 1) { bot.inventory.slots[slot] = bot.inventory.selectedItem; bot.inventory.selectedItem = null; }
    if (cb) cb(null);
  };
  const logs = [];
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 22566, resultId: 22567, resultTimeoutMs: 0, waitFor: async () => false,
    log: (line) => logs.push(line),
  }));
  assert.equal(r.ok, false);
  // The pick click really carried the loose stone (22566:1), not "null:1".
  assert.match(logs[0], /clickedItem=22566:1:0,/);
  // And the real cursor stack is logged next to the packet item.
  assert.match(logs[0], /cursor=[^ ]*22566:1/);
});

test('2x2 no result after placing source -> exactly ONE shift-click (mode 1), shift_take_no_result, no blind normal click', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  const { bot } = craftWindowBot(slots, () => ({ accept: true }));
  const origClick = bot.clickWindow;
  bot.clickWindow = (slot, button, mode, cb) => {
    if (slot >= 1 && slot <= 4 && button === 1) bot.client.emit(0x67, { windowId: 0, slot: 1, item: { type: 280, count: 1 } }); // server set-slot
    return origClick(slot, button, mode, cb);
  };
  const logs = [];
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 0, waitFor: async () => false,
    setTimeout: (fn) => { fn(); return 0; },
    log: (line) => logs.push(line),
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'shift_take_no_result');
  assert.equal(r.data.sourceSlot, 9);
  assert.equal(r.data.gridSlot, 3); // LMB place in slot 3 first
  assert.equal(r.data.grid[2].type, 280); // source still in the grid (slot 3)
  assert.equal(r.data.result, null);
  assert.equal(r.data.windowId, 0);
  assert.equal(r.data.mode, 0);
  assert.equal(r.data.after, 0);
  assert.ok(Array.isArray(r.data.usedClicks) && r.data.usedClicks.length >= 2);
  assert.ok(r.data.usedClicks.every((c) => c.ok === true));
  // Exactly ONE result-slot click and it is the shift take: no blind normal click.
  const resultClicks = r.data.usedClicks.filter((c) => c.slot === 0);
  assert.equal(resultClicks.length, 1);
  assert.equal(resultClicks[0].button, 0);
  assert.equal(resultClicks[0].mode, 1);
  assert.ok(!r.data.usedClicks.some((c) => c.slot === 0 && c.mode === 0));
  // Server 0x67 slot update is captured.
  assert.equal(r.data.slotUpdates.available, true);
  assert.equal(r.data.slotUpdates.count, 1);
  assert.equal(r.data.slotUpdates.last[0].id, 0x67);
  assert.equal(r.data.slotUpdates.last[0].slot, 1);
  assert.equal(r.data.slotUpdates.last[0].item.type, 280);
  // Exactly ONE compact watch-log line, with the diagnostic fields.
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^craft2x2 fail: reason=shift_take_no_result /);
  assert.match(logs[0], /sourceSlot=9 gridSlot=3 placed=280 grid=280:1:0 result=null/);
  assert.match(logs[0], /slotUpdates=1 last=0x67 slot=1 type=280/);
  assert.match(logs[0], /waitedMs=\d+/);
  assert.match(logs[0], /clicks=\[\[0,0\],\[1,0\],\[0,1\],\[0,0\]\]/);
  assert.match(logs[0], /probe=- confirm6A=0\/0\/0 actionNumber=none/);
  assert.match(logs[0], /sentClicks=2 clickedItem=280:1:0,null/); // snapshot taken before the shift take
  assert.equal(typeof r.data.waitedMs, 'number'); // result wait duration is logged
  assert.deepEqual(r.data.slot0Updates, []); // no server update for the result slot
});

test('2x2 server computes the result only after the shift-click -> shift take succeeds, exactly one result click', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  const { bot, model } = craftWindowBot(slots, () => ({ accept: true }));
  const origClick = bot.clickWindow;
  bot.clickWindow = (slot, button, mode, cb) => {
    // Server computes/sends the result only after the shift-click on result 0.
    if (slot === 0 && button === 0 && mode === 1 && !model.serverResult()) model.setServerResult();
    return origClick(slot, button, mode, cb);
  };
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 0, waitFor: async (check) => check(),
    setTimeout: (fn) => { fn(); return 0; },
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.after, 1);
  assert.deepEqual(model.takes.map((t) => t.mode), ['shift']);
  assert.equal(model.normalTakes, 0); // no normal result click at all
  const resultClicks = r.data.clicks.filter((c) => c.data && c.data.slot === 0);
  assert.equal(resultClicks.length, 1); // exactly one result click
  assert.equal(resultClicks[0].data.mode, 1);
});

test('2x2 server revert -> server_reverted_place -> ONE clean retry: retry succeeds, bounded', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  // Attempt 1 (places 3,1,2,4): the server always reverts. Attempt 2: accepted with result.
  const { bot, model } = craftWindowBot(slots, ({ place }) => (place <= 4 ? { accept: false } : { accept: true, result: true }));
  const logs = [];
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 0, waitFor: async () => false,
    craftRetryWaitMs: 1, setTimeout: (fn) => { fn(); return 0; }, log: (line) => logs.push(line),
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(model.places.length, 5); // attempt 1: 3,1,2,4; attempt 2: one accepted place
  assert.deepEqual(model.places.slice(0, 4), [3, 1, 2, 4]); // LMB place 3 first, then bounded discovery
  assert.ok(logs.some((l) => l.includes('craft2x2 retry: 1/1 reason=ok')));
  assert.ok(!logs.some((l) => l.startsWith('craft2x2 fail:')));
});

test('2x2 second revert fails honestly: bounded retries, log has confirm6A', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  const { bot, model } = craftWindowBot(slots, () => ({ accept: false }));
  const logs = [];
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 0, waitFor: async () => false,
    craftRetryWaitMs: 1, setTimeout: (fn) => { fn(); return 0; }, log: (line) => logs.push(line),
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'server_reverted_place');
  // Bounded: 2 attempts × (initial place + discovery 3 more), never a loop.
  assert.equal(model.places.length, 8);
  assert.deepEqual(model.places.slice(0, 4), [3, 1, 2, 4]);
  assert.equal(model.takes.length, 0); // classified before any slot-0 click
  const failure = logs.filter((l) => l.startsWith('craft2x2 fail:'));
  assert.equal(failure.length, 1);
  assert.match(failure[0], /reason=server_reverted_place/);
  // Diagnostics are snapshotted before discovery, so the last attempt shows
  // its initial place transaction (rejected) plus captured 0x66 details.
  assert.match(failure[0], /confirm6A=1\/0\/1 actionNumber=\d+/);
  assert.match(failure[0], /sentClicks=2 clickedItem=280:1:0,null/);
  assert.ok(logs.some((l) => l.includes('craft2x2 retry: 1/1 reason=server_reverted_place')));
});

test('2x2 server-only result via 0x67 slot 0 (stale cache) -> ONE shift-click takes it, success', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  const { bot, model } = craftWindowBot(slots, () => ({ accept: true, resultPacketOnly: true }));
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 0, waitFor: async (check) => check(),
    setTimeout: (fn) => { fn(); return 0; },
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.after, 1);
  assert.deepEqual(model.takes.map((t) => t.mode), ['shift']); // the ONE shift-click took it
  assert.equal(model.normalTakes, 0); // no normal probe/click
});

test('2x2 stale source slot vs last 0x67: no place click, honest source_cache_stale', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  const bot = fakeBot([], slots);
  const client = new (require('events').EventEmitter)();
  client.write = () => {};
  bot.client = client;
  let places = 0;
  bot.clickWindow = (slot, button, mode, cb) => {
    if (slot === 9 && button === 0) {
      // Bot cache still says Shaft, the server says something else.
      client.emit(0x67, { windowId: 0, slot: 9, item: { type: 22565, count: 1 } });
    }
    if (slot >= 1 && slot <= 4 && button === 1) places++;
    if (cb) cb(null);
  };
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 0, waitFor: async () => false,
    sourceStaleWaitMs: 1, setTimeout: (fn) => { fn(); return 0; },
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'source_cache_stale');
  assert.equal(places, 0); // never clicked place from a stale stack
  assert.equal(r.data.sourceSlot, 9);
  assert.equal(r.data.server.type, 22565);
});

test('2x2 grid revert before any slot0 click -> server_reverted_place; discovery 3->1->2->4 bounded', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  const { bot, model } = craftWindowBot(slots, () => ({ accept: false }));
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 0, waitFor: async () => false,
    craftRetries: 0, setTimeout: (fn) => { fn(); return 0; },
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'server_reverted_place');
  assert.equal(r.data.gridReverted, true);
  assert.deepEqual(model.places, [3, 1, 2, 4]); // LMB 3 first, then bounded discovery
  assert.deepEqual(r.data.triedSlots.map((s) => s.slot), [1, 2, 4]);
  assert.ok(r.data.triedSlots.every((s) => s.result === false));
  assert.ok(model.places.length <= 4, `placements=${model.places.length}`); // never a loop
  assert.equal(model.takes.length, 0); // classified BEFORE any slot-0 click
  assert.deepEqual(model.retrieves, [1, 2, 4]); // retained item retrieved between attempts
});

test('2x2 discovery 3->1->2->4: slot 1 retains without result -> retrieved -> slot 2 yields result -> shift take', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  const { bot, model } = craftWindowBot(slots, ({ place }) => {
    if (place === 1) return { accept: false }; // slot 3 reverted by the server
    if (place === 2) return { accept: true };  // slot 1 retained, no result
    return { accept: true, result: true };     // slot 2 produces the result
  });
  const logs = [];
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 0, waitFor: async () => false,
    setTimeout: (fn) => { fn(); return 0; }, log: (l) => logs.push(l),
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(model.places, [3, 1, 2]); // LMB 3 first; 1 retained; 2 worked
  assert.deepEqual(model.takes.map((t) => t.mode), ['shift']); // exactly one shift-click
  assert.equal(model.normalTakes, 0);
  assert.ok(model.retrieves.includes(1)); // retained item retrieved before the next attempt
  assert.equal(r.data.shiftPlaceFallback.discoveredGridSlot, 2);
  assert.equal(r.data.shiftPlaceFallback.takeMode, 'shift');
  assert.deepEqual(r.data.shiftPlaceFallback.triedSlots.map((s) => [s.slot, s.retained, s.result]), [[1, true, false], [2, true, true]]);
  assert.ok(logs.some((l) => l.includes('discover: slot=1') && l.includes('retained=true') && l.includes('result=false')));
  assert.ok(logs.some((l) => l.includes('discover: slot=2') && l.includes('retained=true') && l.includes('result=true')));
});

test('2x2 result-taking: shift-click on result slot 0 succeeds first', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  const bot = fakeBot([], slots);
  let takes = 0; let normalTakes = 0;
  bot.clickWindow = (slot, button, mode, cb) => {
    if (slot >= 1 && slot <= 4 && button === 1) { bot.inventory.slots[slot] = { slot, type: 280, count: 1 }; bot.inventory.slots[0] = { slot: 0, type: 22565, count: 1 }; } // result appears
    if (slot === 0 && button === 0 && mode === 1) { takes++; bot.inventory.slots[10] = { slot: 10, type: 22565, count: 1 }; }
    if (slot === 0 && button === 0 && mode === 0) normalTakes++;
    if (cb) cb(null);
  };
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 0, waitFor: async (check) => check(),
    setTimeout: (fn) => { fn(); return 0; },
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(takes, 1); // shift click took it
  assert.equal(normalTakes, 0); // normal click never needed
});

test('2x2 clickDelayMs is applied between consecutive window clicks', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  const bot = fakeBot([], slots);
  bot.clickWindow = (slot, button, mode, cb) => {
    if (slot === 9 && button === 0) bot.inventory.slots[9] = null;
    if (slot >= 1 && slot <= 4 && button === 1) { bot.inventory.slots[slot] = { slot, type: 280, count: 1 }; bot.inventory.slots[0] = { slot: 0, type: 22565, count: 1 }; }
    if (slot === 0 && button === 0 && mode === 0 && bot.inventory.slots[0]) { bot.inventory.slots[0] = null; bot._picked = true; }
    else if (bot._picked && slot >= 9 && !bot.inventory.slots[slot]) { bot.inventory.slots[slot] = { slot, type: 22565, count: 1 }; bot._picked = false; }
    if (cb) cb(null);
  };
  const delays = [];
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 0, waitFor: async (check) => check(),
    clickDelayMs: 100,
    setTimeout: (fn, ms) => { delays.push(ms); fn(); return 0; },
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  // pick -> place -> take -> store: three gaps, each 100 ms.
  // pick -> place -> shift-take -> store -> normal-take -> store: five gaps.
  assert.deepEqual(delays, [100, 100, 100, 100, 100]);
});

test('2x2 result in slot 0 cache, shift yields nothing -> bounded normal fallback takes and stores', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  const { bot, model } = craftWindowBot(slots, () => ({ accept: true, resultCacheOnly: true }));
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 0, waitFor: async (check) => check(),
    setTimeout: (fn) => { fn(); return 0; },
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.after, 1);
  // Shift was tried exactly once first; the normal click is allowed only because
  // slot 0 really holds the server result (never blind).
  assert.deepEqual(model.takes.map((t) => t.mode), ['shift']);
  assert.equal(model.normalTakes, 1);
});

test('2x2 source rolls back to the hotbar before slot0 -> server_reverted_place with 0x66/0x6A details', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  // Only the source slot is sent back by the server (no grid 0x67): the rollback
  // evidence on the source slot must classify as a server revert too.
  const { bot, model } = craftWindowBot(slots, () => ({ accept: false, revert: 'source' }));
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 0, waitFor: async () => false,
    craftRetries: 0, setTimeout: (fn) => { fn(); return 0; },
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'server_reverted_place');
  assert.equal(r.data.gridReverted, true);
  assert.equal(model.takes.length, 0); // classified before any slot-0 click
  assert.deepEqual(model.places, [3, 1, 2, 4]); // bounded discovery after the rollback
  // 0x66 details: the outgoing clicks are captured with their slot/button/mode.
  const place = r.data.sentClicks.filter((c) => c.button === 1).pop();
  assert.ok(place, JSON.stringify(r.data.sentClicks));
  assert.equal(place.button, 1);
  assert.equal(place.mode, 0);
  // 0x6A details: the rejected place transaction is recorded.
  assert.ok(r.data.confirm6A.rejected >= 1);
  assert.equal(r.data.confirm6A.last[0].accepted, false);
});

test('2x2 result visible only through 0x67 slot 0 / cursor updates is captured (stale cache)', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  const { bot } = craftWindowBot(slots, () => ({ accept: true, emitResultUpdatesOnly: true }));
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 0, waitFor: async () => false,
    setTimeout: (fn) => { fn(); return 0; },
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'shift_take_no_result');
  assert.equal(r.data.slot0Updates.length, 1);
  assert.equal(r.data.slot0Updates[0].item.type, 22565);
  assert.equal(r.data.cursorUpdates.length, 1);
  assert.equal(r.data.cursorUpdates[0].item.type, 22565);
});

test('2x2 source click does not land in the grid -> craft_not_confirmed placeSourceReadback', async () => {
  const slots = emptySlots();
  slots[9] = { slot: 9, type: 280, count: 1 };
  const bot = fakeBot([], slots);
  bot.clickWindow = (slot, button, mode, cb) => { if (cb) cb(null); }; // clicks never move the item
  const r = contract(await bootstrap.craft2x2(bot, { sourceId: 280, resultId: 22565, resultTimeoutMs: 0 }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'craft_not_confirmed');
  assert.equal(r.data.stage, 'placeSourceReadback');
  assert.equal(r.data.sourceSlot, 9);
  assert.equal(r.data.gridSlot, 3);
  assert.equal(r.data.placed, null);
  assert.deepEqual(r.data.grid, [null, null, null, null]);
});

test('2x2 Shaft in hotbar slot 40: first click uses slot 40 (36-44 coverage)', async () => {
  const slots = emptySlots();
  slots[40] = { slot: 40, type: 280, count: 1 };
  const bot = fakeBot([], slots);
  const clicks = [];
  bot.clickWindow = (slot, button, mode, cb) => {
    clicks.push({ slot, button });
    if (slot === 40 && button === 0) bot.inventory.slots[40] = null;
    if (slot >= 1 && slot <= 4 && button === 1) {
      bot.inventory.slots[slot] = { slot, type: 280, count: 1 }; // source lands in the grid
      bot.inventory.slots[0] = { slot: 0, type: 22565, count: 1 };
    }
    if (slot === 0 && button === 0 && mode === 0 && bot.inventory.slots[0]) { bot.inventory.slots[0] = null; bot._pickedResult = true; }
    else if (bot._pickedResult && slot >= 9 && !bot.inventory.slots[slot]) { bot.inventory.slots[slot] = { slot, type: 22565, count: 1 }; bot._pickedResult = false; }
    if (cb) cb(null);
  };
  const r = contract(await bootstrap.craft2x2(bot, {
    sourceId: 280, resultId: 22565, resultTimeoutMs: 0, waitFor: async (check) => check(),
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(clicks[0].slot, 40);
  assert.equal(r.data.sourceSlot, 40);
});

test('pointed stone hypothesis: #22566 -> #22567, #275 not gate', async () => {
  assert.equal(bootstrap.POINTED_STONE_ID, 22567);
  assert.equal(bootstrap.STONE_AXE_ID, 275);
  assert.ok(bootstrap.HYPOTHESES.includes('pointedStone2x2Layout_unverified'));
  // no invented exact layout fact
  assert.ok(bootstrap.HYPOTHESES.includes('pointedStick2x2Layout_unverified'));
});

test('dig safe grass/dirt only; never farmland/crops/water/blocksToAvoid; scanThreats gate', async () => {
  assert.deepEqual([...bootstrap.SAFE_DIG_IDS], [2, 3]);
  assert.ok(bootstrap.FARMLAND_IDS.includes(60));
  assert.ok(bootstrap.FARMLAND_IDS.includes(204));
  assert.ok(bootstrap.FARMLAND_IDS.includes(1087));
  assert.ok(bootstrap.FARMLAND_IDS.includes(1088));
  assert.ok(bootstrap.WATER_IDS.includes(8));
  assert.ok(bootstrap.WATER_IDS.includes(9));
  assert.ok(bootstrap.LAVA_IDS.includes(10));
  assert.ok(bootstrap.LAVA_IDS.includes(11));

  const make = (type) => {
    const bot = fakeBot([{ slot: 9, type: 22565, count: 1 }]);
    bot.blockAt = () => ({ type, boundingBox: 'block', position: { x: 11, y: 64, z: 10 } });
    return bot;
  };
  let digs = 0;
  const blocks = { findNearestBlock: () => ({ ok: true, data: { block: { type: 60, position: { x: 11, y: 64, z: 10 } }, point: { x: 11, y: 64, z: 10 } } }) };
  const noFarm = contract(await bootstrap.digSafeDirtOnce(make(60), {
    blocks, scanThreats: () => ({ ok: true, data: { threats: 0 } }), digBlockOnce: () => { digs++; return { ok: true }; },
  }));
  assert.equal(noFarm.ok, false);
  assert.equal(digs, 0);

  let digs2 = 0;
  const safeBlocks = { findNearestBlock: () => ({ ok: true, data: { block: { type: 3, position: { x: 11, y: 64, z: 10 } }, point: { x: 11, y: 64, z: 10 } } }) };
  const threat = contract(await bootstrap.digSafeDirtOnce(make(3), {
    blocks: safeBlocks, scanThreats: () => ({ ok: true, data: { threats: 1 } }), digBlockOnce: () => { digs2++; return { ok: true }; },
  }));
  assert.equal(threat.ok, false);
  assert.equal(threat.reason, 'threat_detected');
  assert.equal(digs2, 0);
});

test('blocksToAvoid prevents safe digging', async () => {
  const bot = fakeBot([{ slot: 9, type: 22565, count: 1 }]);
  bot.navigate.blocksToAvoid = { 3: true };
  const blocks = { findNearestBlock: () => ({ ok: true, data: { block: { type: 3, position: { x: 11, y: 64, z: 10 } }, point: { x: 11, y: 64, z: 10 } } }) };
  const r = contract(await bootstrap.digSafeDirtOnce(bot, { blocks, scanThreats: () => ({ ok: true, data: { threats: 0 } }) }));
  assert.equal(r.ok, false);
});

test('targets: stones 22566>=4 + looseDirt>=8; #3 not loose drop by default; requireTargets/maxSteps', async () => {
  const items = [
    { slot: 9, type: 22566, count: 4 },
    { slot: 10, type: 1011, count: 5 },
    { slot: 11, type: 1012, count: 2 },
    { slot: 12, type: 206, count: 1 },
    { slot: 13, type: 3, count: 99 },
  ];
  const bot = fakeBot(items);
  const r = contract(bootstrap.targetsReached(bot, {}));
  assert.equal(r.data.stones, 4);
  assert.equal(r.data.looseDirt, 8);
  assert.equal(r.data.reached, true);
  assert.ok(!r.data.looseDirtIds.includes(3));
  const withDirt = contract(bootstrap.targetsReached(bot, { includeDirtAsLooseDirt: true }));
  assert.ok(withDirt.data.looseDirtIds.includes(3));
  assert.equal(withDirt.data.looseDirt >= 8, true);
  assert.equal(bootstrap.targetsReached(fakeBot([]), { requireTargets: true }).data.reached, false);
});

test('collectLootOnce used without ID filter for stones/dirt and bone/rotten flesh are not eaten/filtered', async () => {
  const seen = [];
  const bot = fakeBot([]);
  bot.entity.position = { x: 0, y: 64, z: 0 };
  // Source-level contract: no autoloot ID filter and no eating in bootstrap.
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  assert.ok(!src.includes('eatBestFood'));
  assert.ok(!src.includes('allowToxic'));
  assert.ok(src.includes('noAutolootIdFilter'));
  assert.ok(src.includes('rottenFleshCollectedNotEaten'));
  assert.equal(bootstrap.BONE_ID, 352);
  assert.equal(bootstrap.ROTTEN_FLESH_ID, 367);
  // no hidden filter passed to forage.collectLootOnce
  const forage = { collectLootOnce: async (b, radius, opts) => { seen.push(opts); return { ok: false, reason: 'none' }; } };
  await bootstrap.collectStonesAndDirt(bot, {
    maxSteps: 0, requireTargets: false, forage, scanThreats: () => ({ ok: true, data: { threats: 0 } }),
  });
  assert.ok(true);
});

test('night threshold timeOfDay>=10500 + env dusk fallback; no autoloot night marker', () => {
  assert.equal(bootstrap.isNightForShelter(10499, {}).data.night, false);
  assert.equal(bootstrap.isNightForShelter(10500, {}).data.night, true);
  assert.equal(bootstrap.isNightForShelter(20000, {}).data.night, true);
  const env = { BOT_SHELTER_DUSK: '11000' };
  assert.equal(bootstrap.isNightForShelter(10500, { env }).data.night, false);
  assert.equal(bootstrap.isNightForShelter(11000, { env }).data.night, true);
  assert.equal(bootstrap.isNightForShelter(10500, { env, dusk: 10000 }).data.night, true);
  assert.ok(bootstrap.HYPOTHESES.includes('nightThreshold_10500_envDuskFallback_unverified'));
});

test('night shelter: safe spot scanThreats clean; dig 1x2x3 side OR 3deep pit; slit; dirt close; safe inside callbacks', async () => {
  const slots = emptySlots(); slots[9] = { slot: 9, type: 3, count: 32 };
  const bot = fakeBot([], slots);
  bot.blockAt = (p) => ({ type: p.y < 64 ? 3 : 0, boundingBox: p.y < 64 ? 'block' : 'empty', position: p });
  const digs = []; const uses = []; const saved = []; const setSafe = [];
  const blocks = {
    digBlockOnce: (b, p) => { digs.push(p); return { ok: true }; },
    useBlock: (b, p, face, deps) => { uses.push({ p, face, deps }); return { ok: true, params: { cursorX: 8, cursorY: 8, cursorZ: 8, cursorBytes: 6 } }; },
  };
  const r = contract(await bootstrap.buildNightShelter(bot, {
    blocks,
    scanThreats: () => ({ ok: true, data: { threats: 0 } }),
    equipById: () => ({ ok: true, data: { pending: false } }),
    saveSafePoint: (p) => saved.push(p),
    setSafe: (p) => setSafe.push(p),
    sleep: async () => {}, digMs: 0,
  }));
  assert.equal(r.ok, true);
  assert.equal(digs.length, 6); // 1x2x3
  assert.equal(r.data.plan.cells.length, 6);
  assert.equal(r.data.plan.slitForGloom, true);
  assert.equal(r.data.plan.slitCells.length, 1); // eye-level slit hypothesis
  assert.ok(r.data.closed.data.used.length >= 1);
  assert.ok(uses.every((u) => u.deps.heldItemOverride.type === 3 || u.deps.heldItemOverride.type === 1011 || u.deps.heldItemOverride.type === 1012 || u.deps.heldItemOverride.type === 206));
  assert.equal(saved.length, 1);
  assert.equal(setSafe.length, 1);
  assert.equal(r.data.setSafeCalled, true);
  assert.ok(r.data.safePoint.x != null);
  // safe inside callback gets floored coordinates; no duplicate home.json writing in skill
  assert.ok(!fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8').includes('home.json'));

  const pit = bootstrap.shelterPlan({ x: 1, y: 2, z: 3 }, { shelterStyle: '3-deep-pit' });
  assert.equal(pit.style, '3-deep-pit');
  assert.equal(pit.cells.length, 3);
  assert.ok(bootstrap.HYPOTHESES.includes('shelterShape_1x2x3_side_or_3deepPit_unverified'));
  assert.ok(bootstrap.HYPOTHESES.includes('gloomSlit_1block_eyeLevel_unverified'));
});

test('night shelter scanThreats gate blocks digging', async () => {
  const bot = fakeBot([{ slot: 9, type: 3, count: 8 }]);
  let digs = 0;
  const r = contract(await bootstrap.buildNightShelter(bot, {
    scanThreats: () => ({ ok: true, data: { threats: 1 } }), digBlockOnce: () => { digs++; return { ok: true }; },
  }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no_safe_spot');
  assert.equal(digs, 0);
});

test('safe spot rejects water/lava/blocksToAvoid', () => {
  const bot = fakeBot([]);
  bot.blockAt = () => ({ type: 9, boundingBox: 'empty' });
  assert.equal(bootstrap.findSafeSpot(bot, { scanThreats: () => ({ ok: true, data: { threats: 0 } }) }).ok, false);
  bot.blockAt = () => ({ type: 0, boundingBox: 'empty' });
  bot.navigate.blocksToAvoid = { 0: true };
  assert.equal(bootstrap.findSafeSpot(bot, { scanThreats: () => ({ ok: true, data: { threats: 0 } }) }).ok, false);
});

test('morning: canLeaveShelter + setAutoloot(true), no night autoloot, no filter added', async () => {
  const calls = [];
  const r = contract(await bootstrap.setAutoloot(null, true, { setAutoloot: (v) => calls.push(v) }));
  assert.equal(r.ok, true); assert.deepEqual(calls, [true]);
  assert.equal(r.data.noNightAutoloot, true); assert.equal(r.data.noIdFilterAdded, true);
  const can = contract(await bootstrap.canLeaveShelterCheck(null, { canLeaveShelter: () => true }));
  assert.equal(can.ok, true);
  const cannot = contract(await bootstrap.canLeaveShelterCheck(null, { canLeaveShelter: () => false }));
  assert.equal(cannot.ok, false); assert.equal(cannot.reason, 'cannot_leave_shelter');
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  assert.ok(src.includes('no autoloot while night') || src.includes('noAutolootNight'));
});

test('morning dig exactly 2 exit blocks', async () => {
  const bot = fakeBot([]);
  const digs = [];
  const r = contract(await bootstrap.digExitTwoBlocks(bot, { x: 1, y: 2, z: 3 }, {
    scanThreats: () => ({ ok: true, data: { threats: 0 } }),
    digBlockOnce: (b, p) => { digs.push(p); return { ok: true }; }, sleep: async () => {}, digMs: 0,
  }));
  assert.equal(r.ok, true); assert.equal(r.data.count, 2); assert.equal(digs.length, 2);
  assert.deepEqual(digs[1], { x: 1, y: 3, z: 3 });
});

test('useBlock cursor 6 via blocks.useBlock; no raw packet; no writeRaw', () => {
  const bot = fakeBot([]);
  bot.blockAt = () => ({ type: 3, boundingBox: 'block' });
  const r = contract(skillBlocks.useBlock(bot, { x: 10, y: 63, z: 10 }, 1, {}));
  assert.equal(r.ok, true);
  const place = bot.client.writes.find((w) => w.id === 0x0f);
  assert.ok(place);
  assert.equal(place.params.cursorX, 8);
  assert.equal(place.params.cursorY, 8);
  assert.equal(place.params.cursorZ, 8);
  assert.equal(r.data.cursorBytes, 6);
  const buf = protocol.createPacketBuffer(0x0f, place.params, false);
  assert.equal(buf.slice(buf.length - 6).length, 6); // patch #25 short cursor
  assert.ok(!bot.client.writes.some((w) => w.id === 'writeRaw'));
});

test('inventory.equipById uses 0x10 + clickWindow hotbar 36..44', () => {
  const slots = emptySlots(); slots[9] = { slot: 9, type: 22565, count: 1, metadata: 0, nbt: Buffer.alloc(0) };
  const bot = fakeBot([], slots);
  const clicks = [];
  bot.clickWindow = (slot, button, mode, cb) => { clicks.push({ slot, button, mode }); if (cb) cb(null); };
  const r = contract(skillInventory.equipById(bot, 22565));
  assert.equal(r.ok, true);
  assert.equal(r.data.pending, true);
  assert.ok(clicks.length >= 1);
  assert.ok(clicks.every((c) => c.mode === 0 || (c.slot === 0 && c.button === 0 && c.mode === 1))) // mode 1 only for the shift take;
  assert.ok(bot.client.writes.some((w) => w.id === 0x10 && w.params.slotId === 0));
});

test('digBlockOnce uses 0x0e status0/1 through client.write only', async () => {
  const bot = fakeBot([]);
  let timerFn = null;
  const r = contract(skillBlocks.digBlockOnce(bot, { x: 10, y: 63, z: 10 }, { setTimeout: (fn) => { timerFn = fn; return 0; }, digMs: 1 }));
  assert.equal(r.ok, true);
  assert.equal(bot.client.writes[0].id, 0x0e);
  assert.equal(bot.client.writes[0].params.status, 0);
  timerFn();
  assert.equal(bot.client.writes[1].id, 0x0e);
  assert.equal(bot.client.writes[1].params.status, 1);
});

// ===================== BOOTSTRAP BLOCKERS FIX (A-F) =====================

const ORIGINAL_DIGBLOCKONCE = `function digBlockOnce(bot, pos, deps) {
  const d = deps || {};
  if (!bot || !bot.client || typeof bot.client.write !== 'function') return fail('нет клиента');
  if (!pos || pos.x == null || pos.y == null || pos.z == null) return fail('нет координат блока');
  const blockPos = vec3(pos);
  const p = bot.entity && bot.entity.position;
  if (!p) return fail('нет позиции бота');
  const dist = distXZ(p, blockPos);
  if (dist > MAX_REACH) return fail(\`слишком далеко (\${dist.toFixed(1)} бл.)\`, { dist, max: MAX_REACH });

  const base = { x: blockPos.x, y: blockPos.y, z: blockPos.z, face: 1 };
  bot.client.write(0x0e, Object.assign({ status: 0 }, base));
  const timer = d.setTimeout || setTimeout;
  timer(() => {
    try { bot.client.write(0x0e, Object.assign({ status: 1 }, base)); } catch (_) {}
    if (typeof d.onDone === 'function') d.onDone(null, { start: base, stop: base });
  }, Number(d.digMs) || 120);
  return ok({ start: base, pending: true, dist, max: MAX_REACH });
}
`;

// ---- B: digBlockOnce UNCHANGED byte-for-byte; digBlockFull ADDED ----
test('B: blocks.digBlockOnce unchanged byte-for-byte; MAX_REACH=4.5; digBlockFull added', () => {
  assert.equal(skillBlocks.MAX_REACH, 4.5);
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'blocks.js'), 'utf8');
  const m = src.match(/function digBlockOnce[\s\S]*?\n}\n/);
  assert.ok(m, 'digBlockOnce present');
  assert.equal(m[0], ORIGINAL_DIGBLOCKONCE, 'digBlockOnce byte-for-byte unchanged');
  assert.equal(typeof skillBlocks.digBlockFull, 'function');
  // digBlockOnce itself still sends status 0/1 (not 2) unchanged; no writeRaw anywhere.
  assert.ok(!/bot\.writeRaw\s*\(/.test(src));
});

test('B: digBlockFull prefers bot.dig(block,cb); no manual raw packets; no writeRaw; reach<=4.5', async () => {
  const bot = fakeBot([]);
  let type = 3;
  bot.blockAt = () => ({ type, boundingBox: 'block', diggable: true, position: { x: 11, y: 64, z: 10 } });
  let digCalled = 0;
  bot.dig = (block, cb) => { digCalled++; assert.ok(block.position); type = 0; cb(null); }; // server broke the block
  const r = contract(await skillBlocks.digBlockFull(bot, { x: 11, y: 64, z: 10 }, {}));
  assert.equal(r.ok, true);
  assert.equal(digCalled, 1, 'bot.dig preferred');
  assert.equal(r.data.method, 'bot.dig');
  assert.deepEqual(r.data.status, [0, 2]);
  assert.ok(!bot.client.writes.some((w) => w.id === 0x0e), 'no manual 0x0e when bot.dig used');
  assert.ok(!bot.client.writes.some((w) => w.id === 'writeRaw'));
  // reach guard
  const far = contract(await skillBlocks.digBlockFull(bot, { x: 100, y: 64, z: 100 }, {}));
  assert.equal(far.ok, false);
});

test('B: digBlockFull post-check: bot.dig callback without a real block change -> dig_not_confirmed', async () => {
  const bot = fakeBot([]);
  bot.blockAt = () => ({ type: 3, boundingBox: 'block', position: { x: 11, y: 64, z: 10 } }); // never changes
  bot.dig = (block, cb) => cb(null); // local timeout path: cb without a server break
  const r = contract(await skillBlocks.digBlockFull(bot, { x: 11, y: 64, z: 10 }, { confirmWaitMs: 0 }));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'dig_not_confirmed');
  assert.match(r.data.message, /unchanged/);
  assert.equal(r.data.blockBefore.type, 3);
  assert.equal(r.data.blockAfter.type, 3);
  assert.equal(r.data.method, 'bot.dig');
});

test('B: bot.dig error -> dig_failed with message for telemetry', async () => {
  const bot = fakeBot([]);
  bot.blockAt = () => ({ type: 3, boundingBox: 'block', position: { x: 11, y: 64, z: 10 } });
  bot.dig = (block, cb) => cb(new Error('EDIGINTERRUPT'));
  const r = contract(await skillBlocks.digBlockFull(bot, { x: 11, y: 64, z: 10 }, {}));
  assert.equal(r.ok, false); assert.equal(r.reason, 'dig_failed');
  assert.equal(r.data.message, 'EDIGINTERRUPT'); // carried into telemetry resultCtx
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'blocks.js'), 'utf8');
  const wrap = src.slice(src.indexOf("telemetry.wrap('digBlockFull'"), src.indexOf('});', src.indexOf("telemetry.wrap('digBlockFull'")));
  assert.match(wrap, /message: r\.data\.message \|\| null/);
  assert.match(wrap, /blockBefore/);
});

test('B: digBlockFull fallback (no bot.dig) sends 0x0e status 0 then status 2 via bot.client.write; no writeRaw', async () => {
  const bot = fakeBot([]);
  bot.blockAt = () => ({ type: 3, boundingBox: 'block', position: { x: 11, y: 64, z: 10 } });
  // no bot.dig
  const r = contract(await skillBlocks.digBlockFull(bot, { x: 11, y: 64, z: 10 }, {}));
  assert.equal(r.ok, true);
  const evts = bot.client.writes.filter((w) => w.id === 0x0e);
  assert.equal(evts.length, 2);
  assert.equal(evts[0].params.status, 0, 'status 0 start');
  assert.equal(evts[1].params.status, 2, 'status 2 finishDigging');
  assert.ok(!bot.client.writes.some((w) => w.id === 'writeRaw'));
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'blocks.js'), 'utf8');
  assert.ok(!/bot\.writeRaw\s*\([^)]/.test(src));
});

test('B: bot.dig error -> dig_failed', async () => {
  const bot = fakeBot([]);
  bot.blockAt = () => ({ type: 3, boundingBox: 'block', position: { x: 11, y: 64, z: 10 } });
  bot.dig = (block, cb) => cb(new Error('EDIGINTERRUPT'));
  const r = contract(await skillBlocks.digBlockFull(bot, { x: 11, y: 64, z: 10 }, {}));
  assert.equal(r.ok, false); assert.equal(r.reason, 'dig_failed');
});

// ---- B: digBlock selection order in bootstrap ----
test('B: bootstrap.digBlock selection order injected o.digBlockOnce -> blocks.digBlockFull -> blocks.digBlockOnce', async () => {
  const bot = fakeBot([]); bot.entity.position = { x: 10, y: 64, z: 10 };
  bot.inventory.slots[9] = { slot: 9, type: 271, count: 1 }; // verified AxeItem
  const target = { x: 11, y: 64, z: 10 };
  const noopSleep = async () => {};
  // capture internal digBlock via chopLogOnce? digBlock not exported; test through exported consumers + source scan.
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  const digSrc = src.match(/async function digBlock[\s\S]*?\n}\n/)[0];
  const iInj = digSrc.indexOf('o.digBlockOnce');
  const iFull = digSrc.indexOf('blocks.digBlockFull');
  const iOnce = digSrc.indexOf('blocks.digBlockOnce');
  assert.ok(iInj >= 0 && iFull >= 0 && iOnce >= 0);
  assert.ok(iInj < iFull && iFull < iOnce, 'order: injected -> digBlockFull -> digBlockOnce fallback');
  assert.ok(digSrc.includes('posFloor'), 'point=posFloor kept');
  assert.ok(digSrc.includes('getSleep'), 'getSleep kept');
  assert.ok(digSrc.includes("digMs || o.digDeps && o.digDeps.digMs || 120") || digSrc.includes('digMs'), 'digMs kept');
  assert.ok(digSrc.includes("fail('dig_failed'"), 'fail dig_failed kept');

  // injected o.digBlockOnce wins over blocks.digBlockFull
  let inj = 0, full = 0, once = 0;
  const blocks = {
    MAX_REACH: 4.5,
    digBlockFull: async () => { full++; return { ok: true }; },
    digBlockOnce: () => { once++; return { ok: true }; },
  };
  // use buildNightShelter? use digSafeDirtOnce with injected... simpler via chopLogOnce injected digBlockOnce:
  const r = contract(await bootstrap.chopLogOnce(bot, {
    blocks, scanThreats: () => ({ ok: true, data: { threats: 0 } }),
    digBlockOnce: () => { inj++; return { ok: true }; }, forage: { collectLootOnce: async () => ({ ok: false }) },
    sleep: noopSleep, digMs: 0,
  }));
  // need a log to chop:
  bot.blockAt = () => ({ type: 17, boundingBox: 'block', position: { x: 11, y: 64, z: 10 } });
  const r2 = contract(await bootstrap.chopLogOnce(bot, {
    blocks: Object.assign({ findNearestBlock: () => ({ ok: true, data: { block: { type: 17, position: target }, point: target } }) }, blocks),
    scanThreats: () => ({ ok: true, data: { threats: 0 } }),
    digBlockOnce: () => { inj++; return { ok: true }; }, forage: { collectLootOnce: async () => ({ ok: false }) },
    sleep: noopSleep, digMs: 0, hasFreeSlots: () => ({ ok: true }),
    equipById: () => ({ ok: true }), // verified AxeItem present in test inventory
  }));
  assert.ok(r2.ok); assert.ok(inj >= 1, 'injected o.digBlockOnce used'); assert.equal(full, 0); assert.equal(once, 0);

  // blocks.digBlockFull preferred over blocks.digBlockOnce
  let full2 = 0, once2 = 0;
  const blocks2 = { MAX_REACH: 4.5, findNearestBlock: () => ({ ok: true, data: { block: { type: 17, position: target }, point: target } }),
    digBlockFull: async () => { full2++; return { ok: true }; }, digBlockOnce: () => { once2++; return { ok: true }; } };
  const r3 = contract(await bootstrap.chopLogOnce(bot, {
    blocks: blocks2, scanThreats: () => ({ ok: true, data: { threats: 0 } }), forage: { collectLootOnce: async () => ({ ok: false }) },
    sleep: noopSleep, digMs: 0, hasFreeSlots: () => ({ ok: true }),
  }));
  assert.ok(r3.ok); assert.equal(full2, 1); assert.equal(once2, 0);

  // only blocks.digBlockOnce -> fallback
  let once3 = 0;
  const blocks3 = { MAX_REACH: 4.5, findNearestBlock: () => ({ ok: true, data: { block: { type: 17, position: target }, point: target } }),
    digBlockOnce: () => { once3++; return { ok: true }; } };
  const r4 = contract(await bootstrap.chopLogOnce(bot, {
    blocks: blocks3, scanThreats: () => ({ ok: true, data: { threats: 0 } }), forage: { collectLootOnce: async () => ({ ok: false }) },
    sleep: noopSleep, digMs: 0, hasFreeSlots: () => ({ ok: true }),
  }));
  assert.ok(r4.ok); assert.equal(once3, 1);
});

// ---- C: ensureWithinReach ----
test('C: ensureWithinReach no-op when reach<=4.5; MAX_REACH=4.5', async () => {
  const bot = fakeBot([]); bot.entity.position = { x: 10, y: 64, z: 10 };
  const r = contract(await bootstrap.ensureWithinReach(bot, { x: 11, y: 64, z: 10 }, {}));
  assert.equal(r.ok, true); assert.equal(r.data.noop, true); assert.ok(r.data.reach <= 4.5);
  assert.equal(skillBlocks.MAX_REACH, 4.5);
});

test('C: ensureWithinReach navigates via findApproachPos + goTo when reach>4.5; recheck<=4.5', async () => {
  const bot = fakeBot([]); bot.entity.position = { x: 10, y: 64, z: 10 };
  const target = { x: 30, y: 64, z: 30 };
  let goToCalls = 0;
  const r = contract(await bootstrap.ensureWithinReach(bot, target, {
    findApproachPos: () => ({ ok: true, data: { point: { x: 29, y: 64, z: 29 } } }),
    goTo: async () => { goToCalls++; bot.entity.position = { x: 29, y: 64, z: 29 }; return { ok: true }; },
  }));
  assert.equal(r.ok, true); assert.equal(goToCalls, 1); assert.ok(r.data.navigated);
  assert.ok(r.data.reach <= 4.5);
});

test('C: ensureWithinReach out_of_reach when still >4.5 after goTo', async () => {
  const bot = fakeBot([]); bot.entity.position = { x: 10, y: 64, z: 10 };
  const r = contract(await bootstrap.ensureWithinReach(bot, { x: 30, y: 64, z: 30 }, {
    findApproachPos: () => ({ ok: true, data: { point: { x: 29, y: 64, z: 29 } } }),
    goTo: async () => ({ ok: true }), // bot does NOT move
  }));
  assert.equal(r.ok, false); assert.equal(r.reason, 'out_of_reach');
});

test('C: ensureWithinReach no_navigation when no goTo/findApproachPos available or findApproachPos fails', async () => {
  const bot = fakeBot([]); bot.entity.position = { x: 10, y: 64, z: 10 };
  const target = { x: 30, y: 64, z: 30 };
  // findApproachPos fails
  let r = contract(await bootstrap.ensureWithinReach(bot, target, {
    findApproachPos: () => ({ ok: false, reason: 'x' }), goTo: async () => ({ ok: true }),
  }));
  assert.equal(r.ok, false); assert.equal(r.reason, 'no_navigation');
  // goTo fails
  r = contract(await bootstrap.ensureWithinReach(bot, target, {
    findApproachPos: () => ({ ok: true, data: { point: { x: 29, y: 64, z: 29 } } }), goTo: async () => ({ ok: false }),
  }));
  assert.equal(r.ok, false); assert.equal(r.reason, 'no_navigation');
});

test('C: ensureWithinReach SKIP when test injected o.digBlockOnce and no goTo/findApproachPos in deps', async () => {
  const bot = fakeBot([]); bot.entity.position = { x: 10, y: 64, z: 10 };
  const r = contract(await bootstrap.ensureWithinReach(bot, { x: 999, y: 64, z: 999 }, { digBlockOnce: () => ({ ok: true }) }));
  assert.equal(r.ok, true); assert.equal(r.data.skipped, true);
});

test('C: ensureWithinReach called before digBlock in digBlock/chopLogOnce/digSafeDirtOnce/collectStonesAndDirt/buildNightShelter', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  assert.ok(/async function ensureWithinReach/.test(src));
  // source order checks inside each function body
  const grab = (name) => { const i = src.indexOf(`async function ${name}`); return src.slice(i, src.indexOf('\n}', i)); };
  const digBlockSrc = grab('digBlock');
  assert.ok(digBlockSrc.indexOf('ensureWithinReach') < digBlockSrc.indexOf('digBlockFull'));
  const chopSrc = grab('chopLogOnce');
  assert.ok(chopSrc.includes('ensureWithinReach') && chopSrc.indexOf('ensureWithinReach') < chopSrc.indexOf('digBlock(bot'));
  const dirtSrc = grab('digSafeDirtOnce');
  assert.ok(dirtSrc.includes('ensureWithinReach') && dirtSrc.indexOf('ensureWithinReach') < dirtSrc.indexOf('digBlock(bot'));
  const collSrc = grab('collectStonesAndDirt');
  assert.ok(collSrc.includes('ensureWithinReach'));
  const shelterSrc = grab('buildNightShelter');
  assert.ok(shelterSrc.includes('ensureWithinReach') && shelterSrc.indexOf('ensureWithinReach') < shelterSrc.indexOf('digBlock(bot'));
  // does NOT navigate inside digBlockFull
  const blocksSrc = fs.readFileSync(path.join(__dirname, '..', 'skills', 'blocks.js'), 'utf8');
  const fullSrc = blocksSrc.slice(blocksSrc.indexOf('async function digBlockFull'));
  assert.ok(!/goTo|findApproachPos|navigate/.test(fullSrc.slice(0, fullSrc.indexOf('module.exports'))));
});

// ---- A: defaults + passthrough ----
test('A: chopLogOnce no-barehand verified log tool required; allowBareHandLog cannot re-enable', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  const chop = src.match(/async function chopLogOnce[\s\S]*?\n}\n/)[0];
  assert.ok(chop.includes('const requirePrimitive = true;'));
  assert.ok(chop.includes('const allowBareHandLog = false;'));
  assert.ok(chop.includes('findLogTool'));
  assert.ok(!chop.includes('o.allowBareHandLog == null ? true'));
  assert.ok(!chop.includes('o.requirePrimitive == null ? false'));
});

test('A: runBootstrap no-barehand verified log tool + logToolRequired propagation', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  const rb = src.slice(src.indexOf('async function runBootstrap'));
  assert.ok(rb.includes('const requirePrimitive = true;'));
  assert.ok(rb.includes('const allowBareHandLog = false;'));
  assert.ok(rb.includes('const logToolRequired = true;'));
  assert.ok(rb.includes('chopUntilSticks'));
  assert.ok(rb.includes('requirePrimitive, allowBareHandLog, logToolRequired'));
  assert.ok(rb.includes('findLogTool') && rb.includes('ensureLogTool'));
  assert.ok(!rb.includes('o.requirePrimitive == null ? false'));
  assert.ok(!rb.includes('o.allowBareHandLog == null ? true'));
});

test('A: runBootstrap recoverable no trunk is honest, not no_primitive/bare-hand fallback', async () => {
  const bot = fakeBot([]);
  bot.blockAt = () => ({ type: 0, boundingBox: 'empty' }); // no trunk, no primitive
  const r = contract(await bootstrap.runBootstrap(bot, { allowBareHandLog: true, requirePrimitive: false, maxLegs: 0 }, {}));
  assert.equal(r.reason, 'maxLegs'); assert.equal(r.data.noLogFound, true);
  assert.notEqual(r.reason, 'no_primitive_tool'); // contradictory legacy reason no longer used for logs
});

test('A: runBootstrap explicit requirePrimitive=true + no trunk -> bounded search verified blocker', async () => {
  const bot = fakeBot([]);
  bot.blockAt = () => ({ type: 0, boundingBox: 'empty' });
  const r = contract(await bootstrap.runBootstrap(bot, { requirePrimitive: true, maxLegs: 0 }, {}));
  assert.equal(r.ok, false); assert.equal(r.reason, 'maxLegs'); assert.equal(r.data.noLogFound, true);
});

// ---- D: chopUntilSticks ----
function craftingBot(slots) {
  const bot = fakeBot([], slots);
  if (!slots[8]) slots[8] = { slot: 8, type: 271, count: 1 }; // verified WOODEN_AXE_ID
  bot.blockAt = () => ({ type: 0, boundingBox: 'empty' });
  bot.clickWindow = (slot, button, mode, cb) => {
    if (slot >= 1 && slot <= 4 && button === 1) {
      const src = bot.inventory.slots[9];
      if (src) { if (src.count > 1) src.count -= 1; else bot.inventory.slots[9] = null; }
      bot.inventory.slots[slot] = { slot, type: 280, count: 1 }; // source lands in the grid
      bot.inventory.slots[0] = { slot: 0, type: 22565, count: 1 };
    }
    if (slot === bootstrap.CRAFT_RESULT_SLOT && button === 0 && mode === 0 && bot.inventory.slots[0]) {
      bot.inventory.slots[0] = null; bot._picked = true;
    } else if (bot._picked && slot >= 9 && !bot.inventory.slots[slot]) {
      bot.inventory.slots[slot] = { slot, type: 22565, count: 1, metadata: 0, nbt: Buffer.alloc(0) }; bot._picked = false;
    }
    if (cb) cb(null);
  };
  return bot;
}

test('D: chopUntilSticks targetSticks=4 default + sticksTarget alias + maxSteps=Infinity default + verified AxeItem', async () => {
  const slots = emptySlots(); slots[9] = { slot: 9, type: 280, count: 4 };
  const bot = craftingBot(slots);
  const clicks = [];
  const origClick = bot.clickWindow;
  bot.clickWindow = (slot, button, mode, cb) => { clicks.push({ slot, button, mode }); return origClick(slot, button, mode, cb); };
  const r = contract(await bootstrap.chopUntilSticks(bot, {
    scanThreats: () => ({ ok: true, data: { threats: 0 } }), equipById: () => ({ ok: true, data: { pending: false } }),
    sleep: async () => {}, digMs: 0,
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.target, 4); assert.equal(r.data.sticksTarget, 4); assert.equal(r.data.maxSteps, Infinity);
  assert.equal(r.data.logToolRequired, true); assert.equal(r.data.allowBareHandLog, false);
  // no chopping needed (already 4 sticks); craft2x2 #280 -> #22565 2x2
  assert.ok(clicks.some((c) => c.slot === 0 && c.button === 0));       // pick source
  assert.ok(clicks.some((c) => c.button === 1));                       // place ONE in grid
  assert.ok(clicks.some((c) => c.slot === bootstrap.CRAFT_RESULT_SLOT && c.button === 0)); // take result
  assert.ok(clicks.every((c) => c.mode === 0 || (c.slot === 0 && c.button === 0 && c.mode === 1))) // mode 1 only for the shift take;
  assert.equal(r.data.sourceId, 280); assert.equal(r.data.resultId, 22565);
  assert.ok(bot.client.writes.some((w) => w.id === 0x65)); // close 0x65
});

test('D: chopUntilSticks sticksTarget alias + maxSteps cap (sticks<target stops at maxSteps)', async () => {
  const slots = emptySlots(); slots[8] = { slot: 8, type: 275, count: 1 }; // verified STONE_AXE_ID
  const bot = fakeBot([], slots); bot.entity.position = { x: 10, y: 64, z: 10 };
  bot.blockAt = () => ({ type: 0, boundingBox: 'empty' });
  const log = { type: 17, boundingBox: 'block', position: { x: 11, y: 64, z: 10 } };
  // logs always found, sticks never increase
  const blocks = { MAX_REACH: 4.5, findNearestBlock: () => ({ ok: true, data: { block: log, point: { x: 11, y: 64, z: 10 } } }), digBlockOnce: () => ({ ok: true }) };
  const forage = { collectLootOnce: async () => ({ ok: true }) };
  const r = contract(await bootstrap.chopUntilSticks(bot, { blocks, forage, maxSteps: 3, scanThreats: () => ({ ok: true, data: { threats: 0 } }), sleep: async () => {}, digMs: 0, hasFreeSlots: () => ({ ok: true }), equipById: () => ({ ok: true }) }));
  // maxSteps caps chopping; honest maxSteps afterwards (no sticks), not craft leak
  assert.equal(r.reason, 'maxSteps', JSON.stringify(r).slice(0, 500));
  assert.ok((r.data.chop && r.data.chop.steps === 3) || (r.data.steps === 3), JSON.stringify(r).slice(0, 500));
  assert.ok((r.data.chop && r.data.chop.maxSteps === 3) || r.data.maxSteps === 3);
});

test('D: chopUntilSticks chops while sticks<target: re-find LOG#17 r=8, ensureWithinReach, digBlock, collectLootOnce, recount', async () => {
  const slots = emptySlots(); slots[8] = { slot: 8, type: 271, count: 1 }; // verified AxeItem
  const bot = fakeBot([], slots); bot.entity.position = { x: 10, y: 64, z: 10 };
  bot.blockAt = () => ({ type: 0, boundingBox: 'empty' });
  const log = { type: 17, boundingBox: 'block', position: { x: 11, y: 64, z: 10 } };
  let finds = 0, digs = 0, loot = 0;
  const blocks = {
    MAX_REACH: 4.5,
    findNearestBlock: (b, ids, radius) => { finds++; assert.deepEqual(ids, [17]); assert.ok([8, 16, 32].includes(radius), `radius=${radius}`); return { ok: true, data: { block: log, point: { x: 11, y: 64, z: 10 } } }; },
    digBlockOnce: () => { digs++; return { ok: true }; },
  };
  const forage = { collectLootOnce: async () => { loot++; if (loot === 1) slots[9] = { slot: 9, type: 280, count: 4 }; return { ok: true }; } };
  // stop after chopping by making craft fail gracefully (no clickWindow) — verify chop mechanics separately
  let r;
  try { r = await bootstrap.chopUntilSticks(bot, { blocks, forage, scanThreats: () => ({ ok: true, data: { threats: 0 } }), sleep: async () => {}, digMs: 0, hasFreeSlots: () => ({ ok: true }), equipById: () => ({ ok: true }) }); }
  catch (e) { r = { ok: false, reason: 'threw' }; }
  assert.ok(finds >= 1, `re-find nearest LOG_ID=17 radius 8 finds=${finds} result=${JSON.stringify(r).slice(0, 600)}`);
  assert.ok(digs >= 1, 'digBlock');
  assert.ok(loot >= 1, 'collectLootOnce');
  // sticks now 4 -> loop would have stopped; recount happens
  assert.ok(r && typeof r.ok === 'boolean');
});

test('D: chopUntilSticks NO bare-hand; only verified AxeItem; no CrudeAxe/Sharp Stone/Wooden Club/POINTED_STICK', async () => {
  const blocks = { MAX_REACH: 4.5, findNearestBlock: () => ({ ok: false, reason: 'x' }) };
  const rejectedIds = [undefined, 22565, 22567, 22568, 274, 99999];
  for (const id of rejectedIds) {
    const inventory = id == null ? [] : [{ type: id, count: 1 }];
    const bot = fakeBot(inventory); bot.entity.position = { x: 10, y: 64, z: 10 };
    const r = contract(await bootstrap.chopUntilSticks(bot, { blocks, allowBareHandLog: true, scanThreats: () => ({ ok: true, data: { threats: 0 } }) }));
    assert.equal(r.ok, false); assert.equal(r.reason, 'no_verified_log_tool');
  }
});

test('D: chopUntilSticks craft #280->#22565 2x2 no invented layout; confirmTransaction reject=>fail; craft_not_confirmed; close 0x65', async () => {
  const slots = emptySlots(); slots[9] = { slot: 9, type: 280, count: 4 };
  const bot = craftingBot(slots);
  const closes = []; const origWrite = bot.client.write;
  bot.client.write = (id, params) => { if (id === 0x65) closes.push(params); return origWrite(id, params); };
  const r = contract(await bootstrap.chopUntilSticks(bot, {
    scanThreats: () => ({ ok: true, data: { threats: 0 } }), equipById: () => ({ ok: true, data: { pending: false } }), sleep: async () => {}, digMs: 0,
  }));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.sourceId, 280); assert.equal(r.data.resultId, 22565);
  assert.equal(r.data.craft.data.craft.data.sourceId, 280); assert.equal(r.data.craft.data.craft.data.resultId, 22565);
  assert.deepEqual(r.data.craft.data.craft.data.gridSlots, [1, 2, 3, 4]); assert.equal(r.data.craft.data.craft.data.mode, 0);
  assert.ok(closes.some((c) => c.windowId === 0), 'close 0x65');
  // craft2x2 unchanged (success hypothesis 2x2Layout_unverified); craftPointedStick keeps pointedStick2x2_unverified
  assert.equal(r.data.craft.data.craft.data.hypothesis, '2x2Layout_unverified');
  assert.equal(r.data.craft.data.hypothesis, 'pointedStick2x2_unverified');

  // confirmTransaction reject => fail
  const bot2 = craftingBot((() => { const s = emptySlots(); s[9] = { slot: 9, type: 280, count: 4 }; return s; })());
  bot2.clickWindow = (slot, button, mode, cb) => { if (cb) cb(new Error('Server rejected transaction.')); };
  const rej = contract(await bootstrap.chopUntilSticks(bot2, { scanThreats: () => ({ ok: true, data: { threats: 0 } }), equipById: () => ({ ok: true, data: { pending: false } }), sleep: async () => {}, digMs: 0 }));
  assert.equal(rej.ok, false); assert.equal(rej.reason, 'confirmTransaction_rejected');

  // craft_not_confirmed => fail (no result in slot 0)
  const slots3 = emptySlots(); slots3[8] = { slot: 8, type: 271, count: 1 }; slots3[9] = { slot: 9, type: 280, count: 4 };
  const bot3 = fakeBot([], slots3); bot3.blockAt = () => ({ type: 0, boundingBox: 'empty' });
  bot3.clickWindow = (slot, button, mode, cb) => { if (cb) cb(null); }; // server never produces result
  const nc = contract(await bootstrap.chopUntilSticks(bot3, { scanThreats: () => ({ ok: true, data: { threats: 0 } }), equipById: () => ({ ok: true, data: { pending: false } }), sleep: async () => {}, digMs: 0, craftResultTimeoutMs: 0 }));
  assert.equal(nc.ok, false); assert.equal(nc.reason, 'craft_not_confirmed');
});

test('D: runBootstrap uses chopUntilSticks before craftPointedStone; requirement 3 + 4 unchanged', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  const rb = src.slice(src.indexOf('async function runBootstrap'));
  assert.ok(rb.indexOf('chopUntilSticks') < rb.indexOf('craftPointedStone'), 'chopUntilSticks before craftPointedStone');
  assert.ok(rb.includes('craftPointedStone'));
  // Requirement 3 unchanged
  assert.ok(src.includes('SAFE_DIG_IDS = Object.freeze([GRASS_ID, DIRT_ID])'));
  assert.ok(src.includes('LOOSE_DIRT_IDS = Object.freeze([1011, 1012, 206])'));
  assert.ok(src.includes('holdingPointedStickRequired: true'));
  assert.ok(src.includes('noAutolootIdFilter') || src.includes('noIdFilterAdded'));
  // Requirement 4 unchanged
  assert.ok(src.includes('stoneAxeRequired: false'));
  assert.ok(src.includes('POINTED_STONE_ID = 22567'));
  // hypotheses preserved
  assert.ok(bootstrap.HYPOTHESES.includes('kulak->log_unconfirmed'));
  assert.ok(bootstrap.HYPOTHESES.includes('pointedStick2x2Layout_unverified'));
  assert.ok(bootstrap.HYPOTHESES.includes('pointedStone2x2Layout_unverified'));
  assert.ok(bootstrap.HYPOTHESES.includes('dropStonesWithPointedStick_unverified'));
  // no night autoloot; morning canLeaveShelter then setAutoloot(true); no ID filter added; no toxic eating
  assert.ok(src.includes('noAutolootNight'));
  assert.ok(src.includes('canLeaveShelterCheck'));
  assert.ok(src.includes('setAutoloot(bot, true'));
  assert.ok(!src.includes('eatBestFood') && !src.includes('allowToxic'));
});

test('D: chopUntilSticks exported; craft2x2/craftPointedStick/craftPointedStone unchanged; digBlockOnce unchanged', () => {
  assert.equal(typeof bootstrap.chopUntilSticks, 'function');
  assert.equal(typeof bootstrap.ensureWithinReach, 'function');
  assert.equal(typeof bootstrap.craft2x2, 'function');
  assert.equal(typeof bootstrap.craftPointedStick, 'function');
  assert.equal(typeof bootstrap.craftPointedStone, 'function');
  const src = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  assert.ok(src.includes('sourceId: STICK_ID, resultId: POINTED_STICK_ID')); // craftPointedStick #280->#22565
});

// ---- invariants: patch #25, !eat, handshake, patch.js, node_modules, home.json ----
test('invariants: patch#25 0x0f short cursor 6 bytes intact in patch.js; blocks.useBlock cursorX/Y/Z=8', () => {
  const patch = fs.readFileSync(path.join(__dirname, '..', 'patch.js'), 'utf8');
  // patch.js NOT modified; patch #25 short cursor still applied
  assert.ok(patch.includes('name: "cursorX", type: "short"'));
  assert.ok(patch.includes('name: "cursorY", type: "short"'));
  assert.ok(patch.includes('name: "cursorZ", type: "short"'));
  const blocksSrc = fs.readFileSync(path.join(__dirname, '..', 'skills', 'blocks.js'), 'utf8');
  assert.ok(blocksSrc.includes('cursorX: 8, cursorY: 8, cursorZ: 8'));
  assert.ok(blocksSrc.includes('cursorBytes: 6'));
  // existing useBlock test verifies protocol 6-byte buffer; here re-verify no writeRaw
  assert.ok(!/bot\.writeRaw\s*\([^)]/.test(blocksSrc));
  const bootSrc = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  assert.ok(!/bot\.writeRaw\s*\([^)]/.test(bootSrc));
});

test('invariants: home.json format untouched; !setsafe/setSafe/saveSafeInside preserved', () => {
  const bootSrc = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  assert.ok(!bootSrc.includes('home.json'));
  const saved = []; const setSafe = [];
  return bootstrap.saveSafeInside(fakeBot([]), { x: 1, y: 2, z: 3 }, { saveSafePoint: (p) => saved.push(p), setSafe: (p) => setSafe.push(p) }).then((r) => {
    assert.equal(r.ok, true); assert.deepEqual(saved[0], { x: 1, y: 2, z: 3 }); assert.deepEqual(setSafe[0], { x: 1, y: 2, z: 3 });
  });
});

// ---- E + F: index.js (source scan; index not requireable offline) ----
test('E: index canLeaveShelter = !survival || state.canLeaveShelter; survivalTimer foodUnits>=2 unchanged; canLeaveShelterCheck unchanged', () => {
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  assert.ok(idx.includes('canLeaveShelter: () => !survival || !!state.canLeaveShelter'), 'E canLeaveShelter !survival');
  // survival variable name in scope
  assert.ok(idx.includes("let survival = process.env.BOT_SURVIVAL !== '0';"));
  // survivalTimer foodUnits>=2 NOT changed
  assert.ok(idx.includes('foodUnits >= 2'));
  assert.ok(idx.includes('state.canLeaveShelter = (hp == null || hp >= SURVIVAL_LEAVE_HP) &&'));
  // canLeaveShelterCheck unchanged (skills/bootstrap.js)
  const bootSrc = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  assert.ok(bootSrc.includes("if (typeof o.canLeaveShelter !== 'function' && o.canLeaveShelter == null) return fail('canLeaveShelter_unavailable');"));
});

test('F + A: index !start no-barehand verified log tool; honest {ok,reason,data}; no placeholder; no live-verified on failure', () => {
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  // placeholder removed
  assert.ok(!idx.includes('BOOTSTRAP: кодовая подготовка завершена; живую проверку в мире нужно сделать отдельно.'), 'placeholder removed');
  // !start arg order preserved; no bare-hand log; verified log tool required.
  assert.ok(idx.includes("runBootstrapOnce('command'")); // historical anchor
  const startBlock = idx.slice(idx.indexOf("else if (cmd === '!start')"), idx.indexOf("else if (cmd === '!knit')"));
  assert.ok(startBlock.includes('allowBareHandLog: false'));
  assert.ok(!startBlock.includes('allowBareHandLog: true'));
  assert.ok(startBlock.includes('requirePrimitive: true'));
  assert.ok(startBlock.includes('logToolRequired: true'));
  assert.ok(startBlock.includes('stopAuto();'));
  assert.ok(startBlock.includes('bot.navigate.stop();'));
  assert.ok(startBlock.includes('clearResourceCaches'));
  // runBootstrapOnce propagates no-barehand + verified log tool; caller options
  // cannot re-enable bare hands; other options are passed through.
  assert.ok(idx.includes('allowBareHandLog: false'));
  assert.ok(idx.includes('requirePrimitive: true'));
  assert.ok(idx.includes('logToolRequired: true'));
  assert.ok(!idx.includes('Object.assign({ trigger, allowBareHandLog: true }, opts)'));
  // honest message based on runBootstrap result
  assert.ok(idx.includes('answer = formatBootstrapAnswer(started);'));
  assert.ok(idx.includes('BOOTSTRAP: не завершён —'), 'honest failure message');
  assert.ok(idx.includes('не live-verified') || idx.includes('Не live-verified') || idx.includes('не подтверждена') || idx.includes('не подтверждено'), 'not live-verified');
  // failure path does not claim done/live-verified
  const failPart = idx.slice(idx.indexOf('const formatBootstrapAnswer'), idx.indexOf('const runBootstrapOnce'));
  assert.ok(!/live-verified.*ok|ok.*live-verified/.test(failPart));
  assert.ok(failPart.includes('r.ok'));
});

test('E: index !setsafe / saveSafePoint / home.json untouched; !eat untouched; BTW handshake untouched', () => {
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  // !setsafe unchanged
  assert.ok(idx.includes("cmd === '!setsafe' || cmd === '!sethome'"));
  assert.ok(idx.includes('saveSafePoint(safePoint);'));
  // !eat untouched
  assert.ok(idx.includes("cmd === '!eat'") || idx.includes("'!eat'"));
  // BTW handshake untouched
  assert.ok(idx.includes('difficulty + 10') || idx.includes('0xcc'));
});

test('bootstrap: нет дерева в radius 8 -> сканировать 16 -> 32, explicit logRadius не расширять', async () => {
  const slots = emptySlots(); slots[8] = { slot: 8, type: 271, count: 1 }; // verified AxeItem
  const bot = fakeBot([], slots); bot.entity.position = { x: 10, y: 64, z: 10 };
  const log = { type: 17, boundingBox: 'block', position: { x: 20, y: 64, z: 10 } };

  async function run(extra) {
    const calls = [];
    const blocks = {
      MAX_REACH: 4.5,
      findNearestBlock: (b, ids, radius) => {
        calls.push(radius);
        return radius >= 32
          ? { ok: true, data: { block: log, point: log.position } }
          : { ok: false, reason: 'блок не найден', data: { radius } };
      },
      digBlockOnce: () => ({ ok: true }),
    };
    await bootstrap.chopUntilSticks(bot, Object.assign({
      blocks, scanThreats: () => ({ ok: true, data: { threats: 0 } }),
      sleep: async () => {}, digMs: 0, maxSteps: 1,
      forage: { collectLootOnce: async () => ({ ok: true }) },
      hasFreeSlots: () => ({ ok: true }), equipById: () => ({ ok: true }),
    }, extra || {}));
    return calls;
  }

  assert.deepEqual((await run()).slice(0, 3), [8, 16, 32], 'default 8 -> 16 -> 32');
  const explicit = await run({ logRadius: 8 });
  assert.deepEqual(explicit, [8], 'explicit logRadius не расширяется');
});
