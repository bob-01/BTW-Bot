'use strict';

/*
 * forage — поиск разбросанного лута (EntityItem) и один цикл его подбора.
 * Контракт всех функций: { ok: boolean, reason?: string, data?: any }.
 *
 * Состояние (navBlacklist, forageIgnore, forageTargetEntity, autoGoal и т.д.)
 * остаётся в index.js. Сюда передаются только зависимости и колбэки:
 *   center / getSafePoint — центр поиска (по умолчанию home.json),
 *   ignore / isBlocked / isNavGoalBlocked — проверка чёрных списков,
 *   navigateToOriginal / runDoorTransit / getDoor — перемещение через movement,
 *   blockNavGoal / onIgnore — колбэки занесения в чёрный список,
 *   waitFor / isPickedUp — ожидание факта подбора предмета.
 *
 * objectType дропа проверяется СТРОКОЙ 'itemStack' (рантайм-реестр BTW),
 * а не числовым кодом 2.
 */

const skillMovement = require('./movement');
const telemetry = require('../telemetry');
const Vec3 = require('vec3').Vec3;

const ok = (data) => ({ ok: true, data });
const fail = (reason, data) => ({ ok: false, reason, data });
const pointCtx = (p) => (p && p.x != null
  ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }
  : null);

// TTL сохранены из index.js: 45 с — navBlacklist, 60 с — forageIgnore,
// 15 с — ожидание подбора цели (старый TTL команды !loot).
const NAV_BLACKLIST_TTL_MS = 45000;
const FORAGE_IGNORE_TTL_MS = 60000;
const LOOT_PICKUP_TTL_MS = 15000;

const distXZ = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const floorPoint = (p) => ({
  x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z),
});

/**
 * Ближайший безопасный EntityItem типа 'itemStack' в радиусе от дома.
 * blacklist — Map/id→expiry либо объект зависимостей (см. заголовок).
 */
function checkStale(o, stage) {
  try {
    if (o.lifeEpoch != null && typeof o.getLifeEpoch === 'function' && Number(o.getLifeEpoch()) !== Number(o.lifeEpoch)) {
      return { ok: false, reason: 'stale_life', data: { stage } };
    }
    if (typeof o.isStaleLife === 'function' && o.isStaleLife(stage)) return { ok: false, reason: 'stale_life', data: { stage } };
    if (typeof o.isStale === 'function' && o.isStale(stage)) return { ok: false, reason: 'stale_life', data: { stage } };
    if (typeof o.isCancelled === 'function' && o.isCancelled(stage)) return { ok: false, reason: 'cancelled', data: { stage } };
  } catch (_) { return { ok: false, reason: 'stale_life', data: { stage } }; }
  return null;
}

function entityItemId(entity) {
  if (!entity) return null;
  // EntityItem implementations differ across mineflayer/BTW versions. Only read
  // an already-exposed item stack; never invent a wire packet layout.
  const item = entity.item || entity.itemStack || entity.heldItem || null;
  if (!item) return null;
  const id = item.id != null ? item.id : (item.type != null ? item.type : item.blockId);
  return id == null ? null : Number(id);
}

function findNearestLoot(bot, radius, blacklist) {
  const o = blacklist || {};
  if (!bot || !bot.entities || !bot.entity) return fail('нет бота или сущностей');

  const center = o.center ||
    (typeof o.getSafePoint === 'function' ? o.getSafePoint() : null) || o.safePoint;
  if (!center) return fail('нет точки дома для поиска лута');

  const limit = Number(radius);
  const maxDist = Number.isFinite(limit) && limit >= 0 ? limit : 30;
  const now = Date.now();
  const ignored = (o.ignore instanceof Map)
    ? o.ignore
    : (o.blacklist instanceof Map ? o.blacklist : null);

  const blocked = (entity, point) => {
    if (typeof o.isBlocked === 'function' && o.isBlocked(entity, point)) return true;
    if (ignored && Number(ignored.get(entity.id) || 0) > now) return true;
    // Номер EntityItem и заблокированная цель A* — разные списки; проверяем оба.
    if (typeof o.isNavGoalBlocked === 'function' && o.isNavGoalBlocked(point)) return true;
    return false;
  };

  let best = null;
  let bestDist = maxDist;
  let scanned = 0;
  Object.keys(bot.entities).forEach((id) => {
    const e = bot.entities[id];
    if (!e || e.objectType !== 'itemStack' || !e.position) return;
    scanned++;
    const onlyIds = o.onlyIds || o.ids || o.allowedIds || o.targetIds;
    if (onlyIds != null) {
      const wanted = new Set((Array.isArray(onlyIds) ? onlyIds : [onlyIds]).map(Number).filter(Number.isFinite));
      const itemId = entityItemId(e);
      // Exact-ID pickup: unknown/non-target drops are left alone. Real EntityItem
      // implementations that do not expose an item field are not harvested by a
      // filtered call; unfiltered loose pickup remains available.
      if (itemId == null || !wanted.has(itemId)) return;
    }
    const d = distXZ(center, e.position);
    if (!(d < bestDist)) return;
    const point = floorPoint(e.position);
    if (blocked(e, point)) return;
    if (typeof o.isSafe === 'function' && !o.isSafe(e)) return;
    bestDist = d;
    best = { entity: e, dist: d, point };
  });

  if (!best) return fail('лут в радиусе не найден', { center, radius: maxDist, scanned });
  return ok(best);
}

/**
 * Один цикл: найти лут → goTo → дождаться подбора. При неудаче цель уходит
 * в navBlacklist на 45 с и в forageIgnore на 60 с. TTL не масштабируются.
 */
async function collectLootOnce(bot, radius, options) {
  const o = options || {};
  const found = findNearestLoot(bot, radius, o);
  if (!found.ok) return fail(found.reason, found.data);

  const { entity, point, dist } = found.data;
  const key = o.key || 'loot';
  const staleAfterFind = checkStale(o, 'findNearestLootResult'); if (staleAfterFind) return staleAfterFind;
  const navTtl = Number(o.navTtlMs) > 0 ? Number(o.navTtlMs) : NAV_BLACKLIST_TTL_MS;
  const ignoreTtl = Number(o.ignoreTtlMs) > 0 ? Number(o.ignoreTtlMs) : FORAGE_IGNORE_TTL_MS;
  const pickupTtl = Number(o.pickupTtlMs) > 0 ? Number(o.pickupTtlMs) : LOOT_PICKUP_TTL_MS;

  const blockFailure = (reason, extra) => {
    const staleFailure = checkStale(o, 'blockFailure'); if (staleFailure) return staleFailure;
    if (typeof o.blockNavGoal === 'function') o.blockNavGoal(key, point, navTtl);
    else if (o.navBlacklist instanceof Map) {
      o.navBlacklist.set(`${key}:${point.x},${point.y},${point.z}`, Date.now() + navTtl);
    }
    const until = Date.now() + ignoreTtl;
    if (typeof o.onIgnore === 'function') o.onIgnore(entity.id, until);
    else if (o.ignore instanceof Map) o.ignore.set(entity.id, until);
    return fail(reason, Object.assign({ entityId: entity.id, point, navTtl, ignoreTtl }, extra));
  };

  const navPoint = typeof point.floored === 'function'
    ? point
    : new Vec3(Math.floor(point.x), Math.floor(point.y), Math.floor(point.z));
  const staleBeforeMove = checkStale(o, 'beforeMove'); if (staleBeforeMove) return staleBeforeMove;
  const moved = skillMovement.goTo(bot, navPoint, o);
  const staleAfterMove = checkStale(o, 'afterMove'); if (staleAfterMove) return staleAfterMove;
  if (!moved.ok) return blockFailure(moved.reason, { stage: 'goTo' });

  const waitFor = typeof o.waitFor === 'function' ? o.waitFor
    : (predicate, ms) => new Promise((resolve) => {
      const t0 = Date.now();
      const check = () => {
        if (checkStale(o, 'waitFor')) return resolve(false); // caller re-checks stale_life
        if (predicate()) return resolve(true);
        if (Date.now() - t0 >= ms) return resolve(false);
        setTimeout(check, 100);
      };
      check();
    });
  const isPickedUp = typeof o.isPickedUp === 'function' ? o.isPickedUp
    : (e) => !bot.entities || !bot.entities[e.id];

  const picked = await waitFor(() => checkStale(o, 'pickupPredicate') == null && isPickedUp(entity), pickupTtl);
  const staleAfterPickup = checkStale(o, 'pickupResult'); if (staleAfterPickup) return staleAfterPickup;
  if (picked) return ok({ entity, point, dist, pickedUp: true });
  return blockFailure('лут не поднят', { stage: 'pickup', pickedUp: false });
}

module.exports = {
  findNearestLoot,
  // Телеметрия лута: ok/reason/stateDiff одного цикла подбора; контракт и
  // async-поведение сохраняются.
  collectLootOnce: telemetry.wrap('collectLootOnce', collectLootOnce, {
    ctx: (args) => ({ radius: args[1], key: args[2] && args[2].key }),
    resultCtx: (r) => (r && r.data
      ? {
        pickedUp: !!r.data.pickedUp,
        point: pointCtx(r.data.point),
        stage: r.data.stage || null,
      }
      : null),
  }),
  NAV_BLACKLIST_TTL_MS, FORAGE_IGNORE_TTL_MS, LOOT_PICKUP_TTL_MS,
};
