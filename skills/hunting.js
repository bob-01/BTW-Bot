'use strict';

/*
 * hunting — разовая охота на мирных животных BTW CE 3.1.1.
 * Контракт всех функций: { ok: boolean, reason?: string, data?: any }.
 *
 * Тип моба берётся из мутабельного e.mobTypeId, который index.js проставляет
 * из пакета 0x18. Живого entityType в BTW нет.
 *
 * ВАЖНО (атрибуция): числа 90 pig, 91 sheep, 92 cow, 93 chicken (и 95 wolf,
 * 120 villager) — ВАНИЛЬНЫЕ типы из mineflayer/lib/plugins/entities.js:67-70,
 * а НЕ ID из рантайм-реестра: dumps/registry-dump.txt содержит предметы/блоки,
 * а mob-types.json не задаёт типов мобов. Живым пакетом в BTW они НЕ подтверждены.
 * ГИПОТЕЗА: проверить !mobs / !near в игре и сверить mobTypeId с этим списком.
 * Враги 50/51/52/54 и др. приходят из конфига index.js — тоже нуждаются
 * в живой проверке; окончательно их отсекает scanThreats/isHostileMob.
 *
 * Удары — только bot.client.write(0x07), без raw socket writes и без прыжков.
 * Подбор дропов — через skills/forage.js.
 */

const skillForage = require('./forage');
const skillInventory = require('./inventory');
const skillMovement = require('./movement');

// ГИПОТЕЗА: ванильные типы из entities.js:67-70, в BTW живо не проверены.
const PREY_IDS = new Set([90, 91, 92, 93]);
const EXCLUDED_IDS = new Set([95, 120]); // волк и житель — тоже ГИПОТЕЗА (entities.js)
const DEFAULT_WEAPON_IDS = [283, 276, 272, 268, 267];
const HIT_INTERVAL_MS = 550;
const MAX_HITS = 8;
const THREAT_REASON = 'угроза';
const ARRIVAL_RADIUS = 2.5;
const ARRIVAL_TIMEOUT_MS = 7000;
const MAX_REACH = 4.5;
const LOOT_RADIUS = 8;
const THREAT_RADIUS = 12;
const THREAT_DY = 4;

const ok = (data) => ({ ok: true, data });
const fail = (reason, data) => ({ ok: false, reason, data });
const distXZ = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const floorPos = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });

/**
 * goTo только запускает навигацию — прибытие подтверждаем позицией через
 * deps.waitFor (как в melon.js). Таймер создаётся только после того, как
 * цель найдена; при отсутствии добычи этот модуль таймеров не создаёт.
 */
function waitForArrival(bot, point, o) {
  const opts = o || {};
  const rawRadius = Number(opts.arrivalRadius);
  const radius = Number.isFinite(rawRadius) && rawRadius > 0 ? rawRadius : ARRIVAL_RADIUS;
  const predicate = () => {
    const p = bot && bot.entity && bot.entity.position;
    return !!p && distXZ(p, point) <= radius;
  };
  const rawTimeout = Number(opts.arrivalTimeoutMs);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : ARRIVAL_TIMEOUT_MS;
  if (typeof opts.waitFor === 'function') return Promise.resolve(opts.waitFor(predicate, timeoutMs));
  const timer = opts.setTimeout || setTimeout;
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const poll = () => {
      if (predicate()) return resolve(true);
      if (Date.now() >= deadline) return resolve(false);
      timer(poll, 100);
    };
    poll();
  });
}

function hasItem(bot, id) {
  if (!bot || !bot.inventory || typeof bot.inventory.items !== 'function') return false;
  return bot.inventory.items().some((it) => it && Number(it.type) === Number(id));
}

/** Сканирование угроз через deps — перед каждым ударом и при выборе цели. */
function scanForThreats(bot, o, center) {
  if (typeof o.scanThreats !== 'function') return null;
  const rawRadius = Number(o.threatRadius);
  const rawDy = Number(o.threatDy);
  return o.scanThreats(bot, Object.assign({}, o, {
    center: center || (bot && bot.entity && bot.entity.position),
    radius: Number.isFinite(rawRadius) && rawRadius > 0 ? rawRadius : THREAT_RADIUS,
    dy: Number.isFinite(rawDy) && rawDy > 0 ? rawDy : THREAT_DY,
  }));
}

/**
 * Ближайшее «мирное животное» с mobTypeId из ГИПОТЕЗЫ 90..93 в радиусе от
 * homePos. Волки 95, жители 120 и всё, что scanThreats/isHostileMob помечает
 * враждебным, пропускаются (типы тоже из той же гипотезы, см. заголовок).
 * Проверяем e.type === 'mob', мутабельный mobTypeId из 0x18, XZ и dy.
 */
function findPrey(bot, radius, homePos, options) {
  const o = options || {};
  if (!bot || !bot.entities || !homePos) return fail('нет бота, сущностей или дома');
  if (homePos.x == null || homePos.y == null || homePos.z == null) return fail('нет координат дома');

  const raw = Number(radius);
  const limit = Number.isFinite(raw) && raw >= 0 ? raw : 24;
  const rawDy = Number(o.preyDy);
  const dyLimit = Number.isFinite(rawDy) && rawDy >= 0 ? rawDy : 4;

  const scan = scanForThreats(bot, o, homePos);
  const hostileIds = new Set();
  if (scan && scan.ok && scan.data && Array.isArray(scan.data.entities)) {
    scan.data.entities.forEach((t) => hostileIds.add(t.id));
  }

  let best = null;
  let bestDist = Infinity;
  let scanned = 0;
  Object.keys(bot.entities).forEach((id) => {
    const e = bot.entities[id];
    if (!e || e.type !== 'mob' || !e.position) return;
    const mobTypeId = Number(e.mobTypeId);
    if (!PREY_IDS.has(mobTypeId) || EXCLUDED_IDS.has(mobTypeId)) return;
    scanned++;
    const d = distXZ(homePos, e.position);
    if (!(d <= limit) || d >= bestDist) return;
    if (Math.abs(e.position.y - homePos.y) > dyLimit) return;
    if (hostileIds.has(e.id)) return;
    if (typeof o.isHostileMob === 'function' && o.isHostileMob(e)) return;
    bestDist = d;
    best = { entity: e, id: mobTypeId, dist: d, point: floorPos(e.position) };
  });

  if (!best) {
    return fail('добыча в радиусе не найдена', {
      center: floorPos(homePos), radius: limit, dyLimit, scanned,
    });
  }
  return ok(best);
}

/**
 * Один цикл охоты: найти/принять цель → подойти → экипировать оружие →
 * до 8 ударов 0x07 с интервалом 550 мс → поднять мясо/кожу. Перед КАЖДЫМ
 * ударом сканируем угрозы: при угрозе возвращаем { ok:false, reason:'угроза' }.
 */
async function huntOnce(bot, options) {
  const o = options || {};
  if (!bot || !bot.entity || !bot.client || typeof bot.client.write !== 'function') {
    return fail('нет бота или клиента');
  }

  const selected = o.prey || o.target;
  let found;
  if (selected && selected.position) {
    found = ok({
      entity: selected,
      id: Number(selected.mobTypeId),
      dist: distXZ(bot.entity.position, selected.position),
      point: floorPos(selected.position),
    });
  } else {
    const home = o.homePos ||
      (typeof o.getSafePoint === 'function' ? o.getSafePoint() : null) ||
      o.center || bot.entity.position;
    found = findPrey(bot, o.radius, home, o);
  }
  if (!found.ok) return fail(found.reason, found.data);

  const { entity, point } = found.data;
  const goTo = typeof o.goTo === 'function'
    ? o.goTo
    : (b, p, deps) => skillMovement.goTo(b, p, deps);
  const moved = await Promise.resolve(goTo(bot, point, o));
  if (!moved || !moved.ok) {
    return fail(moved && moved.reason ? moved.reason : 'не удалось подойти к добыче',
      { prey: found.data });
  }
  const arrived = await waitForArrival(bot, point, o);
  const actual = bot.entity.position;
  const reach = actual ? distXZ(actual, entity.position) : Infinity;
  const rawReach = Number(o.maxReach);
  const reachLimit = Number.isFinite(rawReach) && rawReach > 0 ? rawReach : MAX_REACH;
  if (!(reach <= reachLimit)) {
    return fail('слишком далеко до добычи', {
      prey: found.data, position: actual && floorPos(actual), dist: reach, max: reachLimit,
    });
  }

  const equip = typeof o.equipById === 'function' ? o.equipById : skillInventory.equipById;
  const weaponIds = Array.isArray(o.weaponIds) && o.weaponIds.length ? o.weaponIds : DEFAULT_WEAPON_IDS;
  const directWeapon = Number(o.weaponId);
  const weaponId = Number.isFinite(directWeapon) && o.weaponId != null
    ? directWeapon
    : weaponIds.find((id) => hasItem(bot, id));
  if (weaponId == null) return fail('нет оружия для охоты', { prey: found.data, weaponIds });
  const equipped = await Promise.resolve(equip(bot, weaponId, o));
  if (!equipped || !equipped.ok) {
    return fail(equipped && equipped.reason ? equipped.reason : 'оружие не экипировано',
      { prey: found.data, weaponId });
  }

  const sleep = o.sleep || o.delay ||
    ((ms) => new Promise((resolve) => (o.setTimeout || setTimeout)(resolve, ms)));
  const rawInterval = Number(o.hitIntervalMs);
  const interval = Number.isFinite(rawInterval) && rawInterval > 0 ? rawInterval : HIT_INTERVAL_MS;
  const rawMax = Number(o.maxHits);
  const maxHits = Number.isFinite(rawMax) && rawMax > 0 ? Math.floor(rawMax) : MAX_HITS;
  const attacks = [];

  for (let i = 0; i < maxHits; i++) {
    if (i > 0) await Promise.resolve(sleep(interval));
    if (!bot.entities || !bot.entities[entity.id]) break; // цель уже мертва
    const scan = scanForThreats(bot, o, actual);
    if (scan && scan.ok && scan.data && Number(scan.data.threats) > 0) {
      return fail(THREAT_REASON, {
        prey: found.data, attacks, threats: scan.data.threats,
        nearest: scan.data.nearest || null, interruptedAt: i,
      });
    }
    const params = { user: bot.entity.id, target: entity.id, leftClick: true };
    bot.client.write(0x07, params);
    attacks.push(params);
  }

  const collect = typeof o.collectLootOnce === 'function'
    ? o.collectLootOnce : skillForage.collectLootOnce;
  const rawLootRadius = Number(o.lootRadius);
  const lootRadius = Number.isFinite(rawLootRadius) && rawLootRadius > 0 ? rawLootRadius : LOOT_RADIUS;
  const loot = await Promise.resolve(collect(bot, lootRadius,
    Object.assign({}, o, { center: point, key: 'hunt_loot' })));
  if (!loot || !loot.ok) {
    return fail(loot && loot.reason ? loot.reason : 'дроп не поднят',
      { prey: found.data, attacks, loot: loot && loot.data });
  }

  return ok({
    prey: found.data, moved: moved.data, arrived, equipped: equipped.data,
    attacks, hitIntervalMs: interval, loot: loot.data,
  });
}

module.exports = {
  PREY_IDS, EXCLUDED_IDS, DEFAULT_WEAPON_IDS,
  HIT_INTERVAL_MS, MAX_HITS, THREAT_REASON, MAX_REACH,
  waitForArrival, findPrey, huntOnce,
};
