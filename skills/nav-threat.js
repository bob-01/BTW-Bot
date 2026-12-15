'use strict';

/*
 * nav-threat — общие вычисления для угроз в навигации BTW CE 3.1.1.
 * Контракт всех функций: { ok: boolean, reason?: string, data?: any }.
 *
 * Состояние (autoGoal, navTarget, bot.navigate.threatPoints, debounce) живёт
 * в index.js; сюда передаются только зависимости и снимки сущностей.
 * Никаких таймеров и кэшей: каждый вызов пересчитывает результат заново.
 */

const ok = (data) => ({ ok: true, data });
const fail = (reason, data) => ({ ok: false, reason, data });

const THREAT_RADIUS = 8;
const SCAN_RADIUS = 12;
const SCAN_DY = 4;
const DEBOUNCE_MS = 1500;

const dist = (a, b) => Math.hypot(
  (a && a.x || 0) - (b && b.x || 0),
  (a && a.y || 0) - (b && b.y || 0),
  (a && a.z || 0) - (b && b.z || 0),
);
const distXZ = (a, b) => Math.hypot((a && a.x || 0) - (b && b.x || 0),
  (a && a.z || 0) - (b && b.z || 0));
const finite = (v, fallback) => Number.isFinite(Number(v)) ? Number(v) : fallback;

/**
 * Позиции враждебных мобов вокруг центра — то, что кладётся в
 * bot.navigate.threatPoints. Классификатор передаётся из index.js
 * (skillSurvival.isHostileMob через mobDeps): неизвестный ID = hostile.
 */
function collectThreatPoints(bot, options) {
  const o = options || {};
  if (!bot || !bot.entities) return fail('нет bot.entities');
  const center = o.center || (bot.entity && bot.entity.position);
  if (!center) return fail('нет позиции центра');
  if (typeof o.isHostileMob !== 'function') return fail('нет isHostileMob');

  const radius = finite(o.radius, SCAN_RADIUS);
  const dyLimit = finite(o.dy, SCAN_DY);
  const ids = Object.keys(bot.entities);
  const points = [];

  ids.forEach((id) => {
    const e = bot.entities[id];
    if (!e || e.type !== 'mob' || !e.position) return;
    if (distXZ(center, e.position) > radius) return;
    if (Math.abs(e.position.y - center.y) > dyLimit) return;
    const cls = o.isHostileMob(e);
    if (!(cls && cls.ok && cls.data.hostile)) return;
    points.push({ x: e.position.x, y: e.position.y, z: e.position.z, id: e.id });
  });

  return ok({ points, radius, dyLimit, scanned: ids.length });
}

/**
 * Безопасен ли дроп для подбора: рядом нет враждебного моба в радиусе 8.
 * Вызывается на каждом isSafe из lootDeps — кэша нет, пересчёт на вызов.
 */
function isLootSafe(bot, entity, options) {
  if (!entity || !entity.position) return fail('нет позиции дропа');
  const o = options || {};
  const radius = finite(o.nearRadius, THREAT_RADIUS);
  const scan = collectThreatPoints(bot, Object.assign({}, o, {
    center: entity.position,
    radius,
    dy: finite(o.dy, radius),
  }));
  if (!scan.ok) return fail(scan.reason, scan.data);
  return ok({ safe: scan.data.points.length === 0, threats: scan.data.points, radius });
}

/**
 * Нужно ли перестроить путь: враждебный моб в 8 бл. от цели маршрута
 * или от любого узла текущего пути. Debounce живёт в index.js — сюда
 * приходит lastRerouteAt/now, чтобы решение было чистым и тестируемым.
 */
function planReroute(options) {
  const o = options || {};
  if (!o.target) return ok({ reroute: false, reason: 'нет цели навигации' });
  const points = Array.isArray(o.threatPoints) ? o.threatPoints : [];
  if (!points.length) return ok({ reroute: false, reason: 'угроз нет' });

  const now = finite(o.now, Date.now());
  const debounceMs = finite(o.debounceMs, DEBOUNCE_MS);
  if (now - finite(o.lastRerouteAt, 0) < debounceMs) {
    return ok({ reroute: false, reason: 'debounce', debounceMs });
  }

  const radius = finite(o.radius, THREAT_RADIUS);
  const route = Array.isArray(o.route) ? o.route : [];
  for (let i = 0; i < points.length; i++) {
    const threat = points[i];
    if (!threat || typeof threat.x !== 'number') continue;
    if (dist(threat, o.target) <= radius) {
      return ok({ reroute: true, threat, at: 'target', key: o.key,
        target: o.target, ttlMs: o.ttlMs,
        reason: 'Враждебный моб у цели — перестраиваю путь' });
    }
    for (let j = 0; j < route.length; j++) {
      if (route[j] && dist(threat, route[j]) <= radius) {
        return ok({ reroute: true, threat, at: 'route', key: o.key,
          target: o.target, ttlMs: o.ttlMs,
          reason: 'Враждебный моб у маршрута — перестраиваю путь' });
      }
    }
  }
  return ok({ reroute: false, reason: 'угрозы рядом с маршрутом нет' });
}

module.exports = {
  collectThreatPoints,
  isLootSafe,
  planReroute,
  THREAT_RADIUS,
  SCAN_RADIUS,
  DEBOUNCE_MS,
};
