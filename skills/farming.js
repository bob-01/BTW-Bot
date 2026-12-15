'use strict';

/*
 * farming — атомарные операции с грядками BTW CE 3.1.1.
 * Контракт всех функций: { ok: boolean, reason?: string, data?: any }.
 *
 * Источник ID — рантайм-реестр (dumps/registry-dump.txt, btw-block-names.json),
 * НЕ JAR и не догадки по именам. Модовая пашня видна mineflayer как
 * boundingBox:'empty', поэтому пашня определяется ТОЛЬКО по ID.
 *
 * Стадия зрелости по metadata — НЕПОДТВЕРЖДЁННАЯ ГИПОТЕЗА. MATURE_META
 * по умолчанию пуст: неизвестную стадию считаем growing и НЕ трогаем.
 * Подтверждённых ID сорняков в реестре нет: weedIds по умолчанию пуст,
 * #31/#32 НЕ используются как факт (могут быть переданы options).
 *
 * Пакеты отправляются только через bot.client.write() внутри skills/blocks.js
 * и skills/inventory.js; writeRaw() здесь не вызывается.
 */

const fs = require('fs');
const path = require('path');
const Vec3 = require('vec3').Vec3;
const { MAX_REACH, digBlockOnce, useBlock } = require('./blocks');
const { equipById } = require('./inventory');

// Пашня: все четыре ID из реестра; фильтруем строго по ID.
const FARMLAND_IDS = [60, 204, 1087, 1088];
// Культуры: пшеница, конопля, морковь, картофель, арбуз/тыква (плоды и стебли),
// тростник, горшок. Стебли и плоды не являются пашней.
const CROP_IDS = [
  59, 1089, 1090, 241, 1173, 141, 1095, 1096, 142,
  103, 105, 86, 1006, 1171, 104, 83, 1093, 1094, 1092,
];
const STEM_IDS = [104, 105];
const FRUIT_IDS = [103, 86, 1006, 1171];
// Пусто: ни одна metadata не объявлена зрелой без подтверждения в мире.
const MATURE_META = [];
const SCAN_FILE = path.join(__dirname, '..', 'bot-garden-scan.txt');

const ok = (data) => ({ ok: true, data });
const fail = (reason, data) => ({ ok: false, reason, data });
const distXZ = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
// bot.blockAt() и bot.navigate.to() требуют Vec3 (.floored()), plain-объект
//даёт TypeError absoluteVector.floored is not a function. Все точки,
// которые уходят в мир/навигацию, нормализуются здесь.
const vec3 = (p) => new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
const posOf = vec3;
const keyOf = (p) => `${p.x},${p.y},${p.z}`;
const samePos = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z;

/**
 * Подход перед действием — ТОЛЬКО если переданы deps.goTo и
 * deps.findApproachPos. Без них сохраняется старый контракт: действие в
 * пределах MAX_REACH=4.5 с текущей позиции, без навигации.
 * findApproachPos возвращает Vec3-точку, goTo запускает навигацию через
 * skills/movement.goTo (обёртка двери #1036 не обходится).
 */
function beginApproach(bot, pos, o) {
  if (typeof o.findApproachPos !== 'function' || typeof o.goTo !== 'function') return null;
  const found = o.findApproachPos(bot, pos, o.minApproachDist, o.maxApproachDist, o);
  if (found && typeof found.then === 'function') {
    return found.then((f) => continueApproach(bot, pos, f, o));
  }
  return continueApproach(bot, pos, found, o);
}

function continueApproach(bot, pos, found, o) {
  if (!found || !found.ok) return found || fail('нет точки подхода');
  if (found.data && found.data.alreadyThere) {
    return ok({ skipped: true, approach: found.data, point: found.data.point });
  }
  const moved = o.goTo(bot, found.data.point, o);
  if (moved && typeof moved.then === 'function') {
    return moved.then((m) => finishApproach(bot, pos, found, m, o));
  }
  return finishApproach(bot, pos, found, moved, o);
}

function finishApproach(bot, pos, found, moved, o) {
  if (!moved || !moved.ok) {
    return fail(moved && moved.reason ? moved.reason : 'не удалось подойти к грядке',
      { target: posOf(pos), approach: found.data });
  }
  const predicate = () => {
    const p = bot.entity && bot.entity.position;
    return !!p && distXZ(p, pos) <= MAX_REACH;
  };
  const raw = typeof o.waitFor === 'function'
    ? o.waitFor(predicate, Number(o.arrivalTimeoutMs) > 0 ? Number(o.arrivalTimeoutMs) : 7000)
    : true;
  if (raw && typeof raw.then === 'function') {
    return raw.then((arrived) => arrived
      ? approached(bot, pos, found, moved)
      : fail('не дошёл до грядки', { target: posOf(pos), approach: found.data }));
  }
  const arrived = raw === undefined ? predicate() : !!raw;
  return arrived ? approached(bot, pos, found, moved)
    : fail('не дошёл до грядки', { target: posOf(pos), approach: found.data });
}

function approached(bot, pos, found, moved) {
  const p = bot.entity && bot.entity.position;
  const dist = p ? distXZ(p, pos) : Infinity;
  if (dist > MAX_REACH) {
    return fail('слишком далеко после подхода', {
      dist, max: MAX_REACH, target: posOf(pos), approach: found.data,
    });
  }
  return ok({ skipped: false, dist, approach: found.data, moved: moved.data });
}

// Подписка на 0x35 для конкретной позиции. deps.onBlockUpdate(pos, handler)
// может вернуть функцию отписки; иначе используем bot.on/removeListener.
function subscribeBlockUpdate(bot, pos, handler, deps) {
  const d = deps || {};
  if (typeof d.onBlockUpdate === 'function') {
    const off = d.onBlockUpdate(pos, handler);
    return typeof off === 'function' ? off : () => {};
  }
  if (bot && typeof bot.on === 'function' && typeof bot.removeListener === 'function') {
    bot.on('blockUpdate', handler);
    return () => { try { bot.removeListener('blockUpdate', handler); } catch (_) {} };
  }
  return () => {};
}

// Пустая рука: 0x10 на свободный слот панели. Если свободного слота нет,
// пакет 0x0f всё равно несёт heldItem { id: -1 }.
function selectEmptyHand(bot, deps) {
  const d = deps || {};
  if (!bot || !bot.client || typeof bot.client.write !== 'function') return null;
  const slots = bot.inventory && Array.isArray(bot.inventory.slots) ? bot.inventory.slots : [];
  for (let i = 36; i <= 44; i++) {
    const s = slots[i];
    if (s && s.type != null && s.type !== -1) continue;
    bot.client.write(0x10, { slotId: i - 36 });
    if (typeof bot.setQuickBarSlot === 'function') {
      try { bot.setQuickBarSlot(i - 36); } catch (_) {}
    }
    return i;
  }
  return null;
}

function defaultWaitFor(deps) {
  const d = deps || {};
  const timer = d.setTimeout || ((fn, ms) => setTimeout(fn, ms));
  return (check, ms) => {
    if (check()) return Promise.resolve(true);
    const deadline = Date.now() + (Number.isFinite(Number(ms)) ? Number(ms) : 3000);
    return new Promise((resolve) => {
      const poll = () => {
        if (check()) return resolve(true);
        if (Date.now() >= deadline) return resolve(false);
        timer(poll, 25);
      };
      timer(poll, 25);
    });
  };
}

function toSet(ids) {
  if (ids == null) return new Set();
  if (ids instanceof Set) return new Set(Array.from(ids).map(Number));
  const list = Array.isArray(ids) ? ids : [ids];
  return new Set(list.map(Number).filter((n) => Number.isFinite(n)));
}

// matureMeta: массив/set значений metadata или объект { [id]: [...] , '*': [...] }.
function metaSetFor(matureMeta, type) {
  let src = matureMeta;
  if (src && typeof src === 'object' && !Array.isArray(src) && !(src instanceof Set)) {
    src = src[type] != null ? src[type] : src['*'];
  }
  return toSet(src);
}

function classifyCrop(block, matureMeta) {
  return metaSetFor(matureMeta, Number(block.type)).has(Number(block.metadata)) ? 'mature' : 'growing';
}

// «Пусто над пашней»: воздух или empty-бокс. Модовые культуры тоже имеют
// boundingBox:'empty' — поэтому их исключаем явно по ID.
function isAirLike(block, farmland) {
  if (!block) return false;
  const type = Number(block.type);
  if (type === 0 || type === -1) return true;
  if (block.boundingBox !== 'empty') return false;
  return !CROP_IDS.includes(type) && !farmland.has(type);
}

function classifyAbove(block, options) {
  if (!block) return null; // чанк не загружен — не трогаем
  const type = Number(block.type);
  if (options.weeds.has(type)) return 'weeds';
  if (CROP_IDS.includes(type)) return classifyCrop(block, options.matureMeta);
  if (isAirLike(block, options.farmland)) return 'emptyFarmland';
  return 'growing'; // неизвестный блок над пашней: только наблюдение
}

/**
 * Обход окна ±radius по XZ и -3..3 по Y с группировкой грядок.
 * options: { farmlandIds, weedIds, matureMeta, writeFile, maxRadius }
 */
function scanGarden(bot, center, radius, options) {
  const o = options || {};
  if (!bot || typeof bot.blockAt !== 'function') return fail('нет доступа к миру');
  if (!center || center.x == null || center.y == null || center.z == null) return fail('нет центра огорода');
  const rawR = Number(radius);
  const r = Number.isFinite(rawR) && rawR >= 0 ? Math.floor(rawR) : 8;
  const farmland = toSet(o.farmlandIds != null ? o.farmlandIds : FARMLAND_IDS);
  const weeds = toSet(o.weedIds); // подтверждённых ID в реестре нет — пусто
  const matureMeta = o.matureMeta != null ? o.matureMeta : MATURE_META;
  const groups = { weeds: [], mature: [], emptyFarmland: [], growing: [] };
  const seen = new Set();
  const cx = Math.floor(center.x);
  const cy = Math.floor(center.y);
  const cz = Math.floor(center.z);

  const push = (category, p, block) => {
    groups[category].push({
      pos: posOf(p),
      type: Number(block.type),
      metadata: block.metadata == null ? null : block.metadata,
    });
  };

  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        const p = new Vec3(cx + dx, cy + dy, cz + dz);
        const block = bot.blockAt(p);
        if (!block) continue;
        const type = Number(block.type);
        if (farmland.has(type)) {
          // Пашня сама по себе не культура: смотрим блок НАД ней.
          const above = new Vec3(p.x, p.y + 1, p.z);
          const ab = bot.blockAt(above);
          if (!ab) continue;
          seen.add(keyOf(above));
          const category = classifyAbove(ab, { farmland, weeds, matureMeta });
          if (category) push(category, above, ab);
          continue;
        }
        if (seen.has(keyOf(p))) continue;
        if (weeds.has(type)) {
          push('weeds', p, block);
        } else if (CROP_IDS.includes(type)) {
          push(classifyCrop(block, matureMeta), p, block);
        }
      }
    }
  }

  const counts = {
    weeds: groups.weeds.length,
    mature: groups.mature.length,
    emptyFarmland: groups.emptyFarmland.length,
    growing: groups.growing.length,
  };
  const lines = [
    `Огород: скан ${new Date().toISOString()}`,
    `центр ${cx},${cy},${cz}, радиус ${r}`,
    `сорняков=${counts.weeds} спелых=${counts.mature} пустой пашни=${counts.emptyFarmland} растущих=${counts.growing}`,
    '',
    ...groups.weeds.map((v) => `weeds #${v.type} @${v.pos.x},${v.pos.y},${v.pos.z} meta=${v.metadata}`),
    ...groups.mature.map((v) => `mature #${v.type} @${v.pos.x},${v.pos.y},${v.pos.z} meta=${v.metadata}`),
    ...groups.emptyFarmland.map((v) => `emptyFarmland @${v.pos.x},${v.pos.y},${v.pos.z}`),
    ...groups.growing.map((v) => `growing #${v.type} @${v.pos.x},${v.pos.y},${v.pos.z} meta=${v.metadata}`),
  ];
  if (o.writeFile !== false) {
    const write = typeof o.writeFile === 'function'
      ? o.writeFile
      : (text) => fs.writeFileSync(SCAN_FILE, text, 'utf8');
    try { write(lines.join('\n') + '\n'); } catch (_) {}
  }

  return ok({
    center: new Vec3(cx, cy, cz), radius: r, groups, counts,
    weedIds: Array.from(weeds), matureMetaConfigured: Array.from(metaSetFor(matureMeta, '*')),
  });
}

/**
 * Прополка: ПКМ (0x0f, пустая рука), НЕ ЛКМ — иначе можно срубить росток.
 * Асинхронна: ждём 0x35 не дольше 600 мс, но его отсутствие не провал
 * (BTW CE 3.1.1 не шлёт blockUpdate инициатору клика). Решение по факту —
 * после перечитывания блока; повторного клика НЕТ.
 */
async function weedFarmBlock(bot, pos, options) {
  const o = options || {};
  const log = typeof o.log === 'function' ? o.log : (() => {});
  if (!bot || !bot.entity || !bot.entity.position) return fail('нет позиции бота');
  if (!pos || pos.x == null || pos.y == null || pos.z == null) return fail('нет координат блока');
  pos = vec3(pos); // groups.weeds[].pos из scanGarden может быть plain
  if (o.category != null && o.category !== 'weeds') return fail('не сорняк');
  if (typeof bot.blockAt !== 'function') return fail('нет доступа к миру');
  const approach = await Promise.resolve(beginApproach(bot, pos, o));
  if (approach && !approach.ok) return approach;
  const dist = distXZ(bot.entity.position, pos);
  if (dist > MAX_REACH) return fail('слишком далеко', { dist, max: MAX_REACH });

  // Всегда перепроверяем type+metadata под кликом, в т.ч. для category:'weeds'.
  const before = bot.blockAt(pos);
  if (!before) return fail('блок не загружен', { dist });
  const type = Number(before.type);
  const metadata = before.metadata == null ? null : Number(before.metadata);
  const expectedType = o.expectedType == null ? null : Number(o.expectedType);
  const expectedMeta = o.expectedMeta == null ? null : Number(o.expectedMeta);
  if ((expectedType != null && type !== expectedType) ||
      (expectedMeta != null && metadata !== expectedMeta)) {
    return fail('сорняк изменился', { dist, type, metadata, expectedType, expectedMeta });
  }
  if (o.category == null && !toSet(o.weedIds).has(type)) return fail('не сорняк', { dist, type });
  if (expectedType == null || expectedMeta == null) {
    log(`garden: прополка @${keyOf(pos)} без подтверждённых type/meta — ` +
      `ПКМ разрешён, исход проверяем перечитыванием блока`);
  }

  let observed = null;
  let notify = null;
  const handler = (oldBlock, newBlock) => {
    const b = newBlock || oldBlock;
    if (!b || !samePos(b.position, pos)) return;
    observed = b;
    if (notify) { const fn = notify; notify = null; fn(); }
  };
  // Подписка ДО клика, чтобы не потерять быстрый 0x35.
  const unsubscribe = subscribeBlockUpdate(bot, pos, handler, o);
  let emptySlot = null;
  try {
    emptySlot = selectEmptyHand(bot, o);
    const placed = useBlock(bot, pos, 1, Object.assign({}, o, { emptyHand: true }));
    if (!placed.ok) return placed;

    const timer = o.setTimeout || setTimeout;
    const clearTimer = o.clearTimeout || clearTimeout;
    const waitMs = Number.isFinite(Number(o.blockUpdateMs)) ? Number(o.blockUpdateMs) : 600;
    await new Promise((resolve) => {
      let handle = null;
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (handle != null) clearTimer(handle);
        notify = null;
        resolve();
      };
      notify = finish;
      handle = timer(finish, waitMs);
      if (observed) finish();
    });
  } finally {
    unsubscribe();
  }

  const after = bot.blockAt(pos);
  const afterType = after ? Number(after.type) : null;
  const afterMeta = after ? (after.metadata == null ? null : Number(after.metadata)) : null;
  const changed = !!observed || (after != null && (afterType !== type || afterMeta !== metadata));
  return ok({
    category: 'weeds', jump: false, clicked: true, confirmed: changed,
    type, metadata, afterType, afterMeta, dist, emptySlot,
  });
}

/** Сбор урожая: только mature; growing/unknown НЕ трогаем вообще. */
function harvestMatureCrop(bot, pos, options) {
  const o = options || {};
  if (o.category != null && o.category !== 'mature') return fail('незрелая культура');
  if (!bot || !bot.entity || !bot.entity.position || typeof bot.blockAt !== 'function') {
    return fail('нет доступа к миру');
  }
  if (!pos || pos.x == null || pos.y == null || pos.z == null) return fail('нет координат блока');
  pos = vec3(pos);
  // Без deps.goTo функция остаётся синхронной (старый контракт вызовов).
  const approach = beginApproach(bot, pos, o);
  if (approach && typeof approach.then === 'function') {
    return approach.then((ready) => ready && !ready.ok ? ready : digMature(bot, pos, o));
  }
  if (approach && !approach.ok) return approach;
  return digMature(bot, pos, o);
}

function digMature(bot, pos, o) {
  const dist = distXZ(bot.entity.position, pos);
  if (dist > MAX_REACH) return fail('слишком далеко', { dist, max: MAX_REACH });
  const block = bot.blockAt(pos);
  // Пашня и сорняки NEVER попадают под ЛКМ здесь — только ID культур.
  if (!block || !CROP_IDS.includes(Number(block.type))) return fail('незрелая культура', { dist });
  if (classifyCrop(block, o.matureMeta != null ? o.matureMeta : MATURE_META) !== 'mature') {
    return fail('незрелая культура', {
      dist, type: Number(block.type), metadata: block.metadata == null ? null : block.metadata,
    });
  }
  const r = digBlockOnce(bot, pos, {
    setTimeout: o.setTimeout, digMs: o.digMs, onDone: o.onDone,
  });
  if (!r.ok) return r;
  return ok(Object.assign({ category: 'mature', jump: false }, r.data));
}

/**
 * Посев: только по пустой пашне; ПКМ в верх грядки, без прыжка.
 * Асинхронна: 0x0f уходит только после подтверждения экипировки семян
 * (слот инвентаря == seedItemId), чтобы не посеять пустой рукой.
 */
async function plantSeed(bot, pos, seedItemId, options) {
  const o = options || {};
  if (!bot || !bot.entity || !bot.entity.position || typeof bot.blockAt !== 'function') {
    return fail('нет доступа к миру');
  }
  if (!pos || pos.x == null || pos.y == null || pos.z == null) return fail('нет координат блока');
  pos = vec3(pos);
  const farmland = toSet(o.farmlandIds != null ? o.farmlandIds : FARMLAND_IDS);
  const soil = bot.blockAt(pos);
  if (!soil || !farmland.has(Number(soil.type))) return fail('не пашня');
  const above = new Vec3(pos.x, pos.y + 1, pos.z);
  const ab = bot.blockAt(above);
  if (!ab) return fail('блок над пашней не загружен', { above });
  if (!isAirLike(ab, farmland)) return fail('над пашней не пусто', { above, type: Number(ab.type) });
  const approach = await Promise.resolve(beginApproach(bot, pos, o));
  if (approach && !approach.ok) return approach;
  const dist = distXZ(bot.entity.position, pos);
  if (dist > MAX_REACH) return fail('слишком далеко', { dist, max: MAX_REACH });

  const id = Number(seedItemId);
  const equipped = equipById(bot, id, Object.assign({}, o, {
    onDone: (err, data) => {
      if (typeof o.onDone === 'function') o.onDone(err, data);
    },
  }));
  if (!equipped.ok) return fail(equipped.reason, equipped.data);

  const slot = equipped.data.slot;
  const check = () => {
    const s = bot.inventory.slots ? bot.inventory.slots[slot] : null;
    return !!(s && Number(s.type) === id);
  };
  const waitFor = o.waitFor || defaultWaitFor(o);
  const confirmed = await Promise.resolve(waitFor(check, Number(o.equipWaitMs) || 3000));
  if (!confirmed) return fail('экипировка не подтверждена', { id, slot });

  const item = bot.inventory.slots[slot];
  // heldItem бота может ещё не обновиться после clickWindow — задаём явно.
  const heldItemOverride = {
    id,
    itemCount: item.count,
    itemDamage: item.metadata || 0,
    nbtData: item.nbt || Buffer.alloc(0),
  };
  if (slot >= 36 && slot <= 44 && typeof bot.setQuickBarSlot === 'function') {
    try { bot.setQuickBarSlot(slot - 36); } catch (_) {}
  }
  const placed = useBlock(bot, pos, 1, Object.assign({}, o, { heldItemOverride }));
  if (!placed.ok) return fail(placed.reason, placed.data);
  return ok({
    soil: posOf(pos), above, seedItemId: id,
    equipped: equipped.data, placed: placed.data, jump: false,
  });
}

module.exports = {
  FARMLAND_IDS, CROP_IDS, STEM_IDS, FRUIT_IDS, MATURE_META, MAX_REACH,
  scanGarden, weedFarmBlock, harvestMatureCrop, plantSeed,
};
