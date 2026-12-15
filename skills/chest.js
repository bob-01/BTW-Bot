'use strict';

/*
 * chest — чтение и наполнение окна сундука BTW CE (#1035).
 * Контракт всех функций: { ok: boolean, reason?: string, data?: any }.
 * mineflayer@1.0.0 отдаёт слоты окна с полем .type (не .id).
 * По умолчанию 0..26 — сундук, 36..44 — инвентарь игрока.
 */

const CHEST_ID = 1035;
const ok = (data) => ({ ok: true, data });
const fail = (reason, data) => ({ ok: false, reason, data });

function readChestSlots(window, options) {
  const o = options || {};
  if (!window || !Array.isArray(window.slots)) return fail('нет окна со слотами');
  const chestStart = Number.isFinite(Number(o.chestStart)) ? Number(o.chestStart) : 0;
  const chestEnd = Number.isFinite(Number(o.chestEnd)) ? Number(o.chestEnd) : 27;
  const invStart = Number.isFinite(Number(o.inventoryStart)) ? Number(o.inventoryStart) : 36;
  const invEnd = Number.isFinite(Number(o.inventoryEnd)) ? Number(o.inventoryEnd) : 45;

  const read = (i) => {
    const item = window.slots[i];
    if (!item || item.type == null || item.type === -1) {
      return { slot: i, item: item || null, type: null, count: 0, empty: true };
    }
    return {
      slot: i,
      item,
      type: item.type,
      count: item.count == null ? 0 : item.count,
      metadata: item.metadata,
      empty: false,
    };
  };
  const range = (from, to) => {
    const out = [];
    for (let i = from; i < to && i < window.slots.length; i++) out.push(read(i));
    return out;
  };

  return ok({
    windowId: window.id,
    inventorySlotStart: invStart,
    chest: range(chestStart, chestEnd),
    inventory: range(invStart, invEnd),
  });
}

function storeItems(bot, chestPos, keepItemIds, deps) {
  const d = deps || {};
  if (!bot || !bot.inventory) return fail('нет бота');
  const block = chestPos && typeof bot.blockAt === 'function' ? bot.blockAt(chestPos) : null;
  const allowed = d.allowedIds instanceof Set
    ? d.allowedIds
    : new Set((d.allowedIds || [CHEST_ID, 54]).map(Number));
  if (!block || !allowed.has(Number(block.type))) {
    return fail(`нужен сундук #${CHEST_ID}`, { type: block ? block.type : null, allowed: Array.from(allowed) });
  }

  const w = bot.currentWindow;
  if (!w || w.id === 0 || !Array.isArray(w.slots)) return fail('окно сундука не открыто');
  const start = Number.isFinite(Number(w.inventorySlotStart)) ? Number(w.inventorySlotStart) : 36;
  const slots = readChestSlots(w, { inventoryStart: start, inventoryEnd: start + 27 });
  if (!slots.ok) return fail(slots.reason, slots.data);

  const keep = new Set((Array.isArray(keepItemIds) ? keepItemIds : [keepItemIds])
    .filter((v) => v != null && Number.isFinite(Number(v))).map(Number));
  const sources = slots.data.inventory.filter((s) => !s.empty && !keep.has(Number(s.type)));
  const targets = slots.data.chest.filter((s) => s.empty);
  const click = d.click || ((slot, cb) => bot.clickWindow(slot, 0, 0, cb));
  const stored = [];
  const planned = sources.map((s) => ({ slot: s.slot, type: s.type, count: s.count }));

  const finish = (err) => {
    if (typeof d.onDone === 'function') d.onDone(err || null, stored);
  };
  if (!sources.length) {
    finish(null);
    return ok({ windowId: w.id, chestType: block.type, planned, stored, moved: 0 });
  }
  if (!targets.length) return fail('в сундуке нет свободных слотов', { planned, stored });

  let index = 0;
  const step = () => {
    if (index >= sources.length || index >= targets.length) return finish(null);
    const from = sources[index];
    const to = targets[index];
    click(from.slot, (err) => {
      if (err) return finish(err);
      click(to.slot, (err2) => {
        if (err2) return finish(err2);
        stored.push({ from: from.slot, to: to.slot, type: from.type, count: from.count });
        index++;
        step();
      });
    });
  };
  step();
  return ok({ windowId: w.id, chestType: block.type, planned, stored, pending: true });
}

module.exports = { CHEST_ID, readChestSlots, storeItems };
