'use strict';

/*
 * inventory — атомарные операции с предметами BTW CE 3.1.1.
 * Контракт всех функций: { ok: boolean, reason?: string, data?: any }.
 * Источник ID еды — btw-food-ids.json (рантайм-реестр), не JAR.
 * Отправка пакетов — только bot.client.write().
 */

const fs = require('fs');
const path = require('path');
const telemetry = require('../telemetry');

const FOOD_IDS = new Set([
  260, 296, 297, 319, 320, 322, 323, 332, 333, 349, 350, 354, 357,
  360, 361, 363, 364, 365, 366, 367, 391, 392, 393, 396,
  22325, 22328, 22334, 22341, 22353, 22354,
]);
try {
  const ids = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'btw-food-ids.json'), 'utf8'));
  if (Array.isArray(ids)) ids.forEach((id) => FOOD_IDS.add(Number(id)));
} catch (_) {}

// Еда, от которой бот отравляется (подтверждено логом watch-huntfish-live.log:
// #367 «Гнилая плоть» съедена ×16 → HP 16→13→5, сытость 5→0).
// Подтверждённые ID из рантайм-реестра: 367 плоть, 375 глаз, 394 картофель,
// 365 «Курятина» (сырая курица). НЕ включаем 360 (арбуз), 22512 (похлёбка),
// 363/319/349 (сырые говядина/свинина/рыба — ванильно съедобны).
// Это ЗАПРЕТ при распознавании еды, а не «резервная еда»: #375/#501/#376
// сейчас НЕ распознаются как еда, но если их имя/ID всё же пройдёт фильтр,
// поедание обязано быть заблокировано. ГИПОТЕЗА (не проверена в игре):
// 501 «Испорченная еда», 22518 «Сырое загадочное мясо»,
// 22499 «Сырая баранина», 376 «Ядовитая железа».
const TOXIC_FOOD_IDS = new Set([367, 375, 394, 365, 501, 22518, 22499, 376]);

const FOOD_NAME_RE = /рыб|fish|хлеб|bread|мясо|meat|морков|carrot|яблок|apple|картоф|potato|пирог|pie|печень|cookie|дын|melon|зерн|grain|кукуруз|corn|похл|суп|stew|chowder|soup/i;

const ok = (data) => ({ ok: true, data });
const fail = (reason, data) => ({ ok: false, reason, data });

function isFood(item, options) {
  if (!item || item.type == null || item.type === -1) return ok({ food: false });
  const ids = (options && options.foodIds) || FOOD_IDS;
  const id = Number(item.type);
  if (ids.has(id)) return ok({ food: true, id, source: 'id' });
  const name = options && typeof options.itemName === 'function'
    ? String(options.itemName(item.type, item.metadata) || '') : '';
  if (FOOD_NAME_RE.test(name)) return ok({ food: true, id, source: 'name' });
  return ok({ food: false, id });
}

function quickBarSlotOf(inventory) {
  if (!inventory || !Array.isArray(inventory.slots)) return null;
  for (let i = 36; i <= 44; i++) {
    const s = inventory.slots[i];
    if (!s || s.type == null || s.type === -1) return i;
  }
  return null;
}

function equipById(bot, itemId, deps) {
  const d = deps || {};
  if (!bot || !bot.inventory || typeof bot.inventory.items !== 'function') return fail('нет инвентаря');
  const id = Number(itemId);
  const candidates = bot.inventory.items().filter((it) => it && Number(it.type) === id);
  if (!candidates.length) return fail(`предмет #${itemId} не найден`, { id });

  const inBar = candidates.find((it) => it.slot >= 36 && it.slot <= 44);
  let target = inBar ? inBar.slot : null;
  if (target == null) {
    target = d.emptySlot != null ? Number(d.emptySlot) : quickBarSlotOf(bot.inventory);
    if (target == null || target < 36 || target > 44) return fail('нет свободного слота на панели', { id });
    if (typeof bot.clickWindow !== 'function') return fail('нет clickWindow для переноса', { id, target });
    const chosen = candidates[0];
    bot.clickWindow(chosen.slot, 0, 0, (err) => {
      if (err) { if (typeof d.onDone === 'function') d.onDone(err); return; }
      bot.clickWindow(target, 0, 0, (err2) => {
        if (!err2) bot.client.write(0x10, { slotId: target - 36 });
        if (typeof d.onDone === 'function') d.onDone(err2 || null, { id, slot: target });
      });
    });
    return ok({ id, slot: target, from: chosen.slot, pending: true });
  }

  bot.client.write(0x10, { slotId: target - 36 });
  if (typeof d.onDone === 'function') d.onDone(null, { id, slot: target });
  return ok({ id, slot: target, slotId: target - 36, pending: false });
}

// Hotbar slot mapping for !slot: hotbar window slots are 36-44 (index 0-8);
// a direct index 0-8 is accepted too. Anything else returns null (never passed
// to mineflayer setQuickBarSlot, which asserts 0 <= slot < 9).
function quickBarIndex(value) {
  if (value == null || value === '') return null; // Number(null) would be 0
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (n >= 36 && n <= 44) return n - 36;
  if (n >= 0 && n <= 8) return n;
  return null;
}

function hasFreeSlots(bot, minFree, deps) {
  const d = deps || {};
  const slots = bot && bot.inventory && Array.isArray(bot.inventory.slots) ? bot.inventory.slots : [];
  const from = d.from != null ? Number(d.from) : 0;
  const to = d.to != null ? Number(d.to) : slots.length;
  const free = [];
  for (let i = from; i < to && i < slots.length; i++) {
    const s = slots[i];
    if (!s || s.type == null || s.type === -1) free.push(i);
  }
  const need = Number.isFinite(Number(minFree)) ? Number(minFree) : 1;
  const data = { free: free.length, need, slots: free, enough: free.length >= need };
  return data.enough ? ok(data) : fail('мало свободных слотов', data);
}

function eatBestFood(bot, deps) {
  const d = deps || {};
  const timer = d.setTimeout || setTimeout;
  const isEating = d.isEating || (() => false);
  const setEating = d.setEating || (() => {});
  const log = d.log || (() => {});
  const itemName = d.itemName || ((id) => `#${id}`);
  const foodCheck = d.isFood || ((item) => !!isFood(item).data.food);
  // По умолчанию едим ТОЛЬКО безопасную еду. Явный allowToxic:true сохраняет
  // старое поведение («любая еда») для критического ночного случая из index.js.
  const isToxic = (item) => !!item && item.type != null && TOXIC_FOOD_IDS.has(Number(item.type));
  const allowToxic = d.allowToxic === true;
  const done = (err, food) => {
    if (typeof d.onDone === 'function') d.onDone(err || null, food);
  };
  const earlyFail = (reason, data) => {
    done(new Error(reason));
    return fail(reason, data);
  };

  if (isEating()) return earlyFail('уже ем');
  if (!bot || !bot.client || typeof bot.client.write !== 'function') return earlyFail('нет клиента');
  const items = bot.inventory && typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
  let food;
  if (allowToxic) {
    food = items.find(foodCheck);
  } else {
    food = items.find((item) => !isToxic(item) && foodCheck(item));
    if (!food) {
      const toxic = items.filter(isToxic).map((item) => Number(item.type));
      if (toxic.length) return earlyFail('only_toxic_food', { toxic });
    }
  }
  if (!food) return earlyFail('в инвентаре нет еды');

  setEating(true);
  log(`eat: найдено ${itemName(food.type)} ×${food.count} в слоте ${food.slot}, quickBar=${bot.quickBarSlot}`);
  const finish = (err) => {
    setEating(false);
    done(err || null, food);
  };
  const target = food.slot >= 36 && food.slot <= 44
    ? food.slot
    : 36 + (bot.quickBarSlot == null ? 0 : bot.quickBarSlot);

  const hold = () => {
    try {
      // 0x10 + 0x0f строго через client.write(): сериализатор патча №25
      // пишет cursorX/Y/Z как short (6 байт) и шифрует пакет.
      bot.client.write(0x10, { slotId: target - 36 });
      log(`eat: HeldItemChange -> ${target - 36}`);
      timer(() => {
        try {
          const held = {
            id: food.type,
            itemCount: food.count,
            itemDamage: food.metadata || 0,
            nbtData: food.nbt || Buffer.alloc(0),
          };
          bot.client.write(0x0f, {
            x: -1, y: 255, z: -1, direction: -1, heldItem: held,
            cursorX: 0, cursorY: 0, cursorZ: 0,
          });
          log(`eat: 0x0f через client.write, item #${food.type} x${food.count}`);
          timer(() => {
            try { if (typeof bot.deactivateItem === 'function') bot.deactivateItem(); } catch (_) {}
            timer(() => finish(null), 700);
          }, Number(d.holdMs) || 3000);
        } catch (err) { finish(err); }
      }, 150);
    } catch (err) { finish(err); }
  };

  if (food.slot === target) {
    hold();
    return ok({ food, target, pending: true });
  }
  // setEating(true) уже вызван: при раннем отказе флаг ОБЯЗАТЕЛЬНО снимаем,
  // иначе последующие тики Survival Guard будут думать, что бот ещё ест.
  if (typeof bot.clickWindow !== 'function') {
    setEating(false);
    return earlyFail('нет clickWindow для переноса еды', { food });
  }
  bot.clickWindow(food.slot, 0, 0, (err) => {
    if (err) return finish(err);
    bot.clickWindow(target, 0, 0, (err2) => {
      if (err2) return finish(err2);
      const confirm = d.waitFor || (() => Promise.resolve(true));
      Promise.resolve(confirm(() => {
        const s = bot.inventory.slots[target];
        return !!(s && s.type === food.type);
      }, 3000)).then((confirmed) => {
        if (!confirmed) return finish(new Error('сервер не подтвердил перенос еды в выбранный слот'));
        hold();
      });
    });
  });
  return ok({ food, target, pending: true });
}

module.exports = {
  FOOD_IDS,
  TOXIC_FOOD_IDS,
  isFood,
  // Телеметрия: возврат/onDone исходной функции не меняются (pending:true
  // означает лишь, что перенос в хотбар поставлен в очередь кликов).
  equipById: telemetry.wrap('equipById', equipById, {
    ctx: (args) => ({ id: Number(args[1]) }),
    resultCtx: (r) => (r && r.data
      ? { slot: r.data.slot != null ? r.data.slot : null, pending: !!r.data.pending }
      : null),
  }),
  hasFreeSlots,
  quickBarIndex,
  eatBestFood,
};
