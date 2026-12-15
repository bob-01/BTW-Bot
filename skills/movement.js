'use strict';

/*
 * movement — единая точка входа для перемещения бота BTW CE 3.1.1.
 * Контракт всех функций: { ok: boolean, reason?: string, data?: any }.
 *
 * Модуль НЕ хранит состояние и НЕ кэширует navigateToOriginal/doorTransitActive:
 * всё приходит через options из замыкания startBot() в index.js. Подменённый
 * bot.navigate.to никогда не вызывается повторно — только исходная ссылка
 * options.navigateToOriginal (либо bot.navigate.to, если original не передан).
 *
 * Запреты который module соблюдает:
 *   - дверь #1036 проходится только по оси прохода door-controller;
 *   - A* "насквозь" через закрытый проём не запускается (done() transit'а
 *     вызывается только после физического пересечения плоскости);
 *   - прыжок при отходе назад не включается никогда.
 */

const Vec3 = require('vec3').Vec3;
const { doorGeometry, sideOfDoor, doorCrossState, DOOR_OPEN_REACH } = require('../door-controller');

const ok = (data) => ({ ok: true, data });
const fail = (reason, data) => ({ ok: false, reason, data });

// Тайминги (задержки транзита) остаются в index.js; пороги прохода двери —
// CROSS_MARGIN/DOOR_OPEN_REACH в door-controller.js и SAME_SIDE_HOME_MIN здесь.
const distXZ = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// Точки подхода для ручных действий (арбуз/огород). bot.blockAt() и
// bot.navigate.to() требуют Vec3 (mineflayer/lib/plugins/blocks.js:101 →
// new Location(absolutePoint) → .floored(); mineflayer-navigate/index.js:50 →
// end.floored()), поэтому все кандидаты создаются как Vec3, а не {}.
const APPROACH_MIN_DIST = 1.2;
const APPROACH_MAX_DIST = 3.8;
// Запас от skills/blocks.js MAX_REACH = 4.5: навигация останавливается
// примерно в 0.9 бл. до узла, поэтому цель подхода не дальше 4.2 бл.
const APPROACH_TARGET_MAX_DIST = 4.2;
const WATER_IDS = new Set([8, 9]);
const LAVA_IDS = new Set([10, 11]);
// Пашня и культуры: farming.js:26-32 (ID из рантайм-реестра, не из JAR).
const FARMLAND_IDS = new Set([60, 204, 1087, 1088]);
const CROP_IDS = new Set([
  59, 1089, 1090, 241, 1173, 141, 1095, 1096, 142,
  103, 105, 86, 1006, 1171, 104, 83, 1093, 1094, 1092,
]);

const vec3Of = (p) => p && p.x != null && p.y != null && p.z != null
  ? new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
  : null;
const sameCell = (a, b) => !!a && !!b &&
  Math.floor(a.x) === Math.floor(b.x) && Math.floor(a.y) === Math.floor(b.y) &&
  Math.floor(a.z) === Math.floor(b.z);
const finiteOr = (value, fallback) => Number.isFinite(Number(value)) && Number(value) > 0
  ? Number(value) : fallback;

function forbiddenType(type, bot, o) {
  const id = Number(type);
  if (WATER_IDS.has(id) || FARMLAND_IDS.has(id) || CROP_IDS.has(id)) return true;
  if (o.blocksToAvoid && o.blocksToAvoid[id]) return true;
  const avoid = bot && bot.navigate && bot.navigate.blocksToAvoid;
  return !!(avoid && avoid[id]);
}

/** Опора под ногами: обязательно bbox 'block', но НЕ вода/пашня/культуры. */
function supportBlock(bot, point, o) {
  if (!bot || typeof bot.blockAt !== 'function') return null;
  const p = vec3Of(point);
  if (!p) return null;
  const below = new Vec3(p.x, p.y - 1, p.z);
  const block = bot.blockAt(below);
  if (!block || block.boundingBox !== 'block' || forbiddenType(block.type, bot, o || {})) return null;
  return { block, point: below };
}

function hasSolidSupport(bot, point, options) {
  return !!supportBlock(bot, point, options);
}

/** Клетка ног + голова: empty bbox, без воды/пашни/культур и без blocksToAvoid. */
function safeFootCell(bot, point, o) {
  const p = vec3Of(point);
  if (!p) return false;
  if (typeof o.isNavGoalBlocked === 'function' && o.isNavGoalBlocked(p)) return false;
  const feet = bot.blockAt(p);
  if (!feet || feet.boundingBox !== 'empty' || forbiddenType(feet.type, bot, o)) return false;
  const head = bot.blockAt(new Vec3(p.x, p.y + 1, p.z));
  if (head && (head.boundingBox === 'block' || forbiddenType(head.type, bot, o))) return false;
  return hasSolidSupport(bot, p, o);
}

/**
 * Ближайшая безопасная клетка ног рядом с целью ручного действия.
 * Кандидат — Vec3 (для bot.blockAt/bot.navigate.to), цель — координаты блока.
 * Отвергаются вода #8/#9, пашня #60/#1088/#1087/#204, культуры/плоды,
 * blocksToAvoid из navigate, занятая голова и отсутствие жёсткой опоры.
 * Если бот уже в зоне <= 4.2 бл. и стоит на опоре, goTo вызывать не нужно.
 * options: { blocksToAvoid, isNavGoalBlocked } (по желанию).
 */
function findApproachPos(bot, targetPos, minDist, maxDist, options) {
  const o = options || {};
  if (!bot || !bot.entity || !bot.entity.position || typeof bot.blockAt !== 'function') {
    return fail('нет позиции бота или доступа к миру');
  }
  const target = vec3Of(targetPos);
  if (!target) return fail('нет координат цели');

  const min = finiteOr(minDist, APPROACH_MIN_DIST);
  const max = finiteOr(maxDist, APPROACH_MAX_DIST);
  const self = vec3Of(bot.entity.position);
  const selfDist = distXZ(self, target);
  const selfSupport = supportBlock(bot, self, o);
  if (selfDist <= APPROACH_TARGET_MAX_DIST && selfSupport && safeFootCell(bot, self, o)) {
    return ok({
      point: self, dist: selfDist, target, alreadyThere: true,
      support: { type: Number(selfSupport.block.type), point: selfSupport.point },
      candidates: 1, minDist: min, maxDist: max,
    });
  }

  const candidates = [];
  const span = Math.ceil(max);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -span; dx <= span; dx++) {
      for (let dz = -span; dz <= span; dz++) {
        const dist = Math.hypot(dx, dz);
        if (dist < min - 1e-9 || dist > max + 1e-9) continue;
        if (dist > APPROACH_TARGET_MAX_DIST + 1e-9) continue;
        const point = new Vec3(target.x + dx, target.y + dy, target.z + dz);
        if (sameCell(point, target) || !safeFootCell(bot, point, o)) continue;
        const support = supportBlock(bot, point, o);
        candidates.push({
          point, dist, support,
          from: distXZ(self, point),
          dy: Math.abs(self.y - point.y),
        });
      }
    }
  }
  if (!candidates.length) {
    return fail('нет безопасной точки подхода', {
      target, minDist: min, maxDist: max, maxTargetDist: APPROACH_TARGET_MAX_DIST,
    });
  }
  candidates.sort((a, b) => a.from - b.from || a.dy - b.dy ||
    a.dist - b.dist || a.point.x - b.point.x || a.point.z - b.point.z);
  const best = candidates[0];
  return ok({
    point: best.point, dist: best.dist, target, alreadyThere: false,
    support: { type: Number(best.support.block.type), point: best.support.point },
    candidates: candidates.length, minDist: min, maxDist: max, from: best.from,
  });
}

/**
 * Найти сухой берег рядом с ботом (выход из воды при stuck).
 * py = floor(bot.y), кольца r=1..4 по XZ, shorePy = py или py+1. Кандидат: below —
 * твёрдая сухая опора (не вода/лава/воздух, boundingBox==='block'), feet не вода/лава
 * и не твёрдый блок, head не вода/лава и не твёрдый блок. Порядок dist→fx→fz→shorePy;
 * при равных dist/fx/fz shorePy=py выигрывает. shorePy=py не заменяется py+1.
 * Центр Vec3(fx+0.5, shorePy, fz+0.5).
 */
function findDryShore(bot, options) {
  const o = options || {};
  if (!bot || !bot.entity || !bot.entity.position || typeof bot.blockAt !== 'function') {
    return fail('no_bot_or_position');
  }
  const px = Math.floor(bot.entity.position.x);
  const py = Math.floor(bot.entity.position.y);
  const pz = Math.floor(bot.entity.position.z);
  const candidates = [];
  for (let r = 1; r <= 4; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue; // ring
        const fx = px + dx, fz = pz + dz;
        for (let shorePy = py; shorePy <= py + 1; shorePy++) {
          const below = bot.blockAt(new Vec3(fx, shorePy - 1, fz));
          const feet = bot.blockAt(new Vec3(fx, shorePy, fz));
          const head = bot.blockAt(new Vec3(fx, shorePy + 1, fz));
          const belowType = below ? below.type : 0;
          const feetType = feet ? feet.type : 0;
          const headType = head ? head.type : 0;
          if (belowType === 0 || WATER_IDS.has(belowType) || LAVA_IDS.has(belowType)) continue;
          if (!below || below.boundingBox !== 'block') continue;
          if (WATER_IDS.has(feetType) || LAVA_IDS.has(feetType)) continue;
          if (feet && feet.boundingBox === 'block') continue;
          if (WATER_IDS.has(headType) || LAVA_IDS.has(headType)) continue;
          if (head && head.boundingBox === 'block') continue;
          const dist = Math.hypot(dx, dz);
          candidates.push({ fx, fz, shorePy, dist, belowType, feetType, headType });
        }
      }
    }
  }
  if (!candidates.length) return fail('no_dry_shore');
  candidates.sort((a, b) => a.dist - b.dist || a.fx - b.fx || a.fz - b.fz || a.shorePy - b.shorePy);
  const best = candidates[0];
  return ok({ point: new Vec3(best.fx + 0.5, best.shorePy, best.fz + 0.5), fx: best.fx, fz: best.fz, py });
}

// «Вне проёма» по dHome из index.js:2524/2535 (дистанция бота до укрытия).
const SAME_SIDE_HOME_MIN = 2.5;
// Допуски события 'arrived' (патч №26: финальная цель учитывает Y с допуском 1.5).
const ARRIVAL_RADIUS_XZ = 2.5;
const ARRIVAL_DY_MAX = 1.5;

/**
 * Отчёт о завершении навигации. Чужой goTo (арбузный цикл и другие навыки)
 * запускает исходную навигацию мимо обёртки bot.navigate.to и НЕ ставит
 * navTarget. В этом случае дистанция неизвестна: в чат/лог уходит 0.0, а не
 * sentinel -1, и вызывающий не должен сбрасывать чужой autoGoal.
 * Контракт: { ok: true, data: { hasTarget, xz, dy, reallyArrived, chat, log } }.
 */
function arrivalReport(input) {
  const o = input || {};
  const hasTarget = !!(o.navTarget && o.entity && o.entity.position);
  const xz = hasTarget
    ? Math.max(0, distXZ(o.entity.position, o.navTarget))
    : 0;
  const dy = hasTarget ? o.entity.position.y - o.navTarget.y : 0;
  const reallyArrived = hasTarget && xz <= ARRIVAL_RADIUS_XZ && Math.abs(dy) <= ARRIVAL_DY_MAX;
  const chat = hasTarget
    ? (reallyArrived ? 'Прибыл.'
      : `Не дошёл — XZ ${xz.toFixed(1)} бл., по высоте ${dy.toFixed(1)} бл.`)
    : null;
  return ok({
    hasTarget, xz, dy, reallyArrived, chat,
    log: `навигация завершилась, до цели ${xz.toFixed(1)} блоков, dY=${dy.toFixed(1)}` +
      (hasTarget ? '' : ', авто-цели нет'),
  });
}

/**
 * Проход границы укрытия. Тонкая обёртка над door-controller.js:
 * наличие двери, сторона по плоскости проёма и runDoorTransit через deps.
 *
 * direction: 'in'/'enter'/'inside' → внутрь (к safePoint),
 *            'out'/'exit'/'outside' → наружу.
 * options: { door, safePoint, geometry, getDoor, getSafePoint, findDoorNear,
 *            doorGeometry, sideOfDoor, runDoorTransit, target, done }
 */
function passDoor(bot, doorPos, direction, options) {
  const o = options || {};
  if (!bot || !bot.entity || !doorPos) return fail('нет позиции бота или двери', { doorPos });

  const safe = o.safePoint || (typeof o.getSafePoint === 'function' ? o.getSafePoint() : null);
  if (!safe) return fail('нет точки укрытия');

  const door = o.door || (typeof o.getDoor === 'function' ? o.getDoor() : null) ||
    (typeof o.findDoorNear === 'function' ? o.findDoorNear(safe, 5) : null) ||
    (doorPos.position ? { position: doorPos } : null);
  if (!door || !door.position) return fail('дверь не найдена', { safe });

  const geometry = o.geometry ||
    (o.doorGeometry || doorGeometry)(bot, door, safe);
  if (!geometry) return fail('ось прохода двери не определена');

  const sideFn = o.sideOfDoor || sideOfDoor;
  const fromSide = sideFn(bot.entity.position, door, safe, geometry);
  const dir = String(direction || '').toLowerCase();
  const toSide = (dir === 'in' || dir === 'enter' || dir === 'inside') ? 'inside'
    : (dir === 'out' || dir === 'exit' || dir === 'outside') ? 'outside' : null;
  if (!toSide) return fail('неверное направление прохода', { direction });
  if (!fromSide) return fail('сторона бота у двери не определена');
  if (fromSide === toSide) {
    return ok({ skipped: true, side: fromSide, axis: geometry.axis, door });
  }
  if (typeof o.runDoorTransit !== 'function') return fail('нет runDoorTransit');

  const target = o.target || (toSide === 'inside' ? geometry.inside : geometry.outside);
  const done = typeof o.done === 'function' ? o.done : () => {};
  o.runDoorTransit(target, done);
  return ok({ started: true, fromSide, toSide, axis: geometry.axis, target, door });
}

/**
 * Обычная цель на ТОЙ ЖЕ стороне проёма. Бот может застрять в проёме: по знаку
 * он уже inside, но до порога с запасом CROSS_MARGIN не дошёл — тогда A* упирается
 * в закрытую модовую дверь. В этом случае запускаем осевой проход, и только в
 * его done() вызываем исходную навигацию. Вне радиуса двери путь не меняется.
 *
 * options: { door, safePoint, geometry, params, runDoorTransit, navigateToOriginal }
 */
function sameSideDoorRoute(bot, target, options) {
  const o = options || {};
  const navigate = typeof o.navigateToOriginal === 'function' ? o.navigateToOriginal : null;
  if (!bot || !bot.entity || !target || !navigate) {
    return fail('нет позиции, цели или навигации', { target });
  }
  const launch = () => navigate(target, o.params);
  const door = o.door || null;
  const safe = o.safePoint || null;
  const geom = o.geometry || null;
  if (!door || !door.position || !safe || !geom) {
    launch();
    return ok({ path: 'direct', fromSide: null, toSide: null, reason: 'нет двери или геометрии' });
  }

  const sideFn = o.sideOfDoor || sideOfDoor;
  const fromSide = sideFn(bot.entity.position, door, safe, geom);
  const toSide = sideFn(target, door, safe, geom);
  const distToDoor = distXZ(bot.entity.position, door.position);
  const dHome = distXZ(bot.entity.position, safe);
  // Same-side цель — значит переход не нужен, но бот может стоять в проёме.
  // Направление берём по стороне бота: inside → вход, outside → выход.
  const entering = fromSide === 'inside';
  const cross = doorCrossState(bot.entity.position, door, safe, geom, entering);
  const notCrossed = cross.ok && !cross.data.crossed;
  const canTransit = typeof o.runDoorTransit === 'function';

  if (fromSide && toSide && fromSide === toSide && canTransit &&
      distToDoor <= DOOR_OPEN_REACH && dHome > SAME_SIDE_HOME_MIN && notCrossed) {
    o.runDoorTransit(target, launch);
    return ok({ path: 'door', started: true, fromSide, toSide, entering,
      distToDoor, dHome, signedPast: cross.data.signedPast, margin: cross.data.margin });
  }
  launch();
  return ok({ path: 'direct', fromSide, toSide, entering, distToDoor, dHome,
    signedPast: cross.ok ? cross.data.signedPast : null,
    crossed: cross.ok ? cross.data.crossed : null });
}

/**
 * Единая точка входа для перемещения.
 * options: { navigateToOriginal, params, isNavGoalBlocked, getDoor, getSafePoint,
 *            findDoorNear, doorGeometry, sideOfDoor, runDoorTransit,
 *            isTransitActive, log, done }
 *
 * При пересечении границы укрытия запускается осевой проход через passDoor(),
 * и исходная навигация вызывается РОВНО ОДИН раз — из done() транзита.
 * В остальных случаях исходная навигация вызывается напрямую.
 */
function goTo(bot, pos, options) {
  const o = options || {};
  if (!bot || !bot.entity || !pos) return fail('нет позиции бота или цели', { pos });
  if (o.signal && o.signal.aborted) return fail('preempted', { pos });
  if (typeof o.isNavGoalBlocked === 'function' && o.isNavGoalBlocked(pos)) {
    return fail('цель в navBlacklist', { pos });
  }

  const navigate = typeof o.navigateToOriginal === 'function'
    ? o.navigateToOriginal
    : (bot.navigate && typeof bot.navigate.to === 'function'
      ? bot.navigate.to.bind(bot.navigate)
      : null);
  if (!navigate) return fail('нет исходной навигации');
  const params = o.params;
  const launch = () => navigate(pos, params);

  const transitBusy = typeof o.isTransitActive === 'function' && !!o.isTransitActive();
  if (!transitBusy && typeof o.getSafePoint === 'function') {
    const safe = o.getSafePoint();
    let door = typeof o.getDoor === 'function' ? o.getDoor() : null;
    if (!door && safe && typeof o.findDoorNear === 'function') {
      door = o.findDoorNear(safe, 5);
    }
    if (door && door.position && safe) {
      const geometry = (o.doorGeometry || doorGeometry)(bot, door, safe);
      if (geometry) {
        const sideFn = o.sideOfDoor || sideOfDoor;
        const fromSide = sideFn(bot.entity.position, door, safe, geometry);
        const toSide = sideFn(pos, door, safe, geometry);
        if (fromSide && toSide && fromSide !== toSide) {
          const pass = passDoor(bot, door.position, toSide, Object.assign({}, o, {
            door, safePoint: safe, geometry, target: pos, done: launch,
          }));
          if (!pass.ok) return fail(pass.reason, Object.assign({ pos }, pass.data));
          return ok({
            path: 'door', fromSide, toSide, axis: geometry.axis,
            target: pos, started: !!pass.data.started, skipped: !!pass.data.skipped,
          });
        }
        // forge_return/shelter/flee приходят через goTo(), а не через обёртку
        // bot.navigate.to. Same-side цель тоже может быть застрявшим в проёме:
        // порог ещё не пересечён, прямой A* упирается в закрытый #1036.
        const same = sameSideDoorRoute(bot, pos, Object.assign({}, o, {
          door, safePoint: safe, geometry,
          navigateToOriginal: navigate, params,
        }));
        if (!same.ok) return fail(same.reason, Object.assign({ pos }, same.data));
        return ok({
          path: same.data.path, pos, side: toSide, sameSide: same.data,
        });
      }
    }
  }

  launch();
  return ok({ path: 'direct', pos, side: null });
}

/**
 * Безопасный отход на один шаг назад: только control 'back', без прыжка.
 * options.setTimeout позволяет подменить таймер в тестах.
 */
function goToWithTimeout(bot, pos, timeoutMs, options) {
  const o = options || {};
  const target = vec3Of(pos);
  if (!bot || !bot.entity || !target) return Promise.resolve(fail('no_position', { pos }));
  if (!bot.navigate || typeof bot.navigate.to !== 'function') return Promise.resolve(fail('no_navigation', { pos }));

  const ms = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 15000;
  const startedAt = Date.now();
  const snapshotEpoch = o.lifeEpoch == null ? null : Number(o.lifeEpoch);
  const currentEpoch = () => {
    try {
      if (typeof o.getLifeEpoch === 'function') return Number(o.getLifeEpoch());
      if (snapshotEpoch != null) return snapshotEpoch;
    } catch (_) { return -1; }
    return snapshotEpoch;
  };
  const stale = (stage) => {
    const current = currentEpoch();
    const epochMismatch = snapshotEpoch != null && current != null && current !== snapshotEpoch;
    let requestedStale = false;
    try {
      if (typeof o.isStaleLife === 'function') requestedStale = !!o.isStaleLife(stage);
      else if (typeof o.isStale === 'function') requestedStale = !!o.isStale(stage);
    } catch (_) { requestedStale = true; }
    return epochMismatch || requestedStale;
  };
  const aborted = (stage) => {
    try { return !!(o.signal && o.signal.aborted); } catch (_) { return true; }
  };
  const cancelled = (stage) => {
    try {
      if (typeof o.isCancelled === 'function') return !!o.isCancelled(stage);
      if (typeof o.cancel === 'function') return !!o.cancel(stage);
      if (o.cancelled === true) return true;
      if (o.cancellation && typeof o.cancellation.isCancelled === 'function') return !!o.cancellation.isCancelled();
      if (o.cancellation && typeof o.cancellation.cancelled === 'function') return !!o.cancellation.cancelled();
    } catch (_) { return true; }
    return false;
  };
  const staleResult = (stage) => ({ ok: false, reason: 'stale_life', data: { stage, epoch: snapshotEpoch, currentEpoch: currentEpoch() } });
  const cancelledResult = (stage) => ({ ok: false, reason: 'cancelled', data: { stage } });
  const preemptedResult = (stage) => ({ ok: false, reason: 'preempted', data: { stage } });
  const failed = (reason, extra) => ({ ok: false, reason: reason || 'no_navigation', data: Object.assign({ target, elapsedMs: Date.now() - startedAt }, extra || {}) });
  const succeeded = (extra) => ({ ok: true, data: Object.assign({ target, elapsedMs: Date.now() - startedAt }, extra || {}) });

  return new Promise((resolve) => {
    let settled = false;
    let launching = true;
    let timer = null;
    let lastStopReason = null;

    const remove = (name, handler) => {
      try { if (bot.navigate.removeListener) bot.navigate.removeListener(name, handler); else if (bot.navigate.off) bot.navigate.off(name, handler); } catch (_) {}
    };
    const listen = (name, handler) => { try { if (bot.navigate.on) bot.navigate.on(name, handler); } catch (_) {} };
    const cleanup = () => {
      if (timer) clearTimeout(timer); timer = null;
      remove('stop', onStop); remove('arrived', onArrived); remove('obstructed', onObstructed);
      remove('cannotFind', onCannotFind); remove('noPath', onNoPath); remove('no_navigation', onNoNavigation);
      if (o.signal && typeof o.signal.removeEventListener === 'function' && onAbort) o.signal.removeEventListener('abort', onAbort);
    };
    const finish = (result) => { if (settled) return; settled = true; cleanup(); resolve(result); };
    const preempted = (stage) => {
      if (!aborted(stage)) return false;
      try { if (typeof bot.navigate.stop === 'function') bot.navigate.stop('preempted'); } catch (_) {}
      try { if (typeof bot.clearControlStates === 'function') bot.clearControlStates(); } catch (_) {}
      finish(preemptedResult(stage));
      return true;
    };
    const freshOrStale = (stage) => {
      if (preempted(stage)) return false;
      if (stale(stage)) { finish(staleResult(stage)); return false; }
      if (cancelled(stage)) { finish(cancelledResult(stage)); return false; }
      return true;
    };
    const stopNavigation = (reason) => {
      if (reason !== 'preempted' && stale(reason)) return;
      try { if (typeof bot.navigate.stop === 'function') bot.navigate.stop(reason); } catch (_) {}
      try { if (typeof bot.clearControlStates === 'function') bot.clearControlStates(); } catch (_) {}
    };
    function onAbort() {
      try { if (typeof bot.navigate.stop === 'function') bot.navigate.stop('preempted'); } catch (_) {}
      try { if (typeof bot.clearControlStates === 'function') bot.clearControlStates(); } catch (_) {}
      finish(preemptedResult('abort'));
    }
    const failEvent = (reason, extra) => {
      if (!freshOrStale(reason)) return;
      stopNavigation(reason);
      finish(failed(reason, extra));
    };
    function onStop(reason) {
      const stopReason = reason || 'interrupted';
      lastStopReason = stopReason;
      // mineflayer-navigate emits stop('interrupted') at launch, and walk()
      // emits it again while replacing a previous walk. Neither is a failure
      // of THIS leg; only interrupted after launch cancels THIS leg.
      if (launching && stopReason === 'interrupted') return;
      if (stopReason === 'preempted' || aborted('stop')) { finish(preemptedResult('stop')); return; }
      if (stale('stop')) { finish(staleResult('stop')); return; }
      if (cancelled('stop')) { finish(cancelledResult('stop')); return; }
      if (stopReason === 'arrived') { finish(succeeded({ stopReason, lastStopReason })); return; }
      finish(failed(stopReason, { stopReason }));
    }
    function onArrived() {
      // mineflayer-navigate emits arrived after EVERY stop. Trust only an
      // actual stop('arrived'); spurious arrived after obstructed/interrupted
      // must not report success.
      if (lastStopReason !== 'arrived') return;
      if (aborted('arrived')) { finish(preemptedResult('arrived')); return; }
      if (!settled) finish(succeeded({ stopReason: 'arrived' }));
    }
    function onObstructed(info) { failEvent('obstructed', { obstructed: info || null }); }
    function onCannotFind(info) { failEvent('cannotFind', { cannotFind: info || null }); }
    function onNoPath(info) { failEvent('noPath', { noPath: info || null }); }
    function onNoNavigation(info) { failEvent('no_navigation', { noNavigation: info || null }); }

    listen('stop', onStop); listen('arrived', onArrived); listen('obstructed', onObstructed);
    listen('cannotFind', onCannotFind); listen('noPath', onNoPath); listen('no_navigation', onNoNavigation);
    if (o.signal && typeof o.signal.addEventListener === 'function') {
      if (o.signal.aborted) { finish(preemptedResult('already_aborted')); return; }
      o.signal.addEventListener('abort', onAbort, { once: true });
    }

    timer = setTimeout(() => {
      if (settled) return;
      if (aborted('timeout')) { finish(preemptedResult('timeout')); return; }
      if (stale('timeout')) { finish(staleResult('timeout')); return; }
      if (cancelled('timeout')) { finish(cancelledResult('timeout')); return; }
      stopNavigation('timeout');
      finish(failed('timeout'));
    }, ms);
    try {
      let launchResult;
      if (typeof o.goTo === 'function') launchResult = o.goTo(target, o.params || {}, o.key || 'goToWithTimeout');
      else if (typeof o.launch === 'function') launchResult = o.launch(target);
      else launchResult = goTo(bot, target, Object.assign({}, o, {
        params: Object.assign({}, o.params || {}, o.lifeEpoch == null ? {} : { lifeEpoch: o.lifeEpoch }),
      }));
      launching = false;

      Promise.resolve(launchResult).then((result) => {
        if (settled) return;
        if (stale('launchResult')) { finish(staleResult('launchResult')); return; }
        if (result && result.ok === false) {
          const reason = result.reason === 'stale_life' ? 'stale_life'
            : result.reason === 'cancelled' ? 'cancelled'
              : result.reason === 'preempted' ? 'preempted'
                : result.reason === 'timeout' ? 'timeout' : (result.reason || 'no_navigation');
          if (reason === 'stale_life') { finish(staleResult('launchResult')); return; }
          if (reason === 'cancelled') { finish(cancelledResult('launchResult')); return; }
          if (reason === 'preempted') { finish(preemptedResult('launchResult')); return; }
          stopNavigation(reason);
          finish(failed(reason, { launchResult: result }));
        }
      }).catch(() => { if (!settled) failEvent('no_navigation', { launchRejected: true }); });
    } catch (err) {
      launching = false;
      failEvent('no_navigation', { message: err && err.message });
    }
  });
}

/**
 * Безопасный отход на один шаг назад: только control 'back', без прыжка.
 * options.setTimeout позволяет подменить таймер в тестах.
 */
function stepBack(bot, ms, options) {
  const o = options || {};
  if (!bot || !bot.entity || typeof bot.setControlState !== 'function') {
    return fail('нет управления движением');
  }
  const raw = Number(ms);
  const duration = Number.isFinite(raw) && raw > 0 ? raw : 400;
  try {
    bot.setControlState('back', true);
  } catch (err) {
    return fail('не удалось включить back', { message: err && err.message });
  }
  const finish = () => {
    try { bot.setControlState('back', false); } catch (_) {}
  };
  const timer = typeof o.setTimeout === 'function' ? o.setTimeout : setTimeout;
  timer(finish, duration);
  return ok({ control: 'back', ms: duration, jump: false });
}

/**
 * Попытки выпрыгнуть из воды: до 3 попыток. Для каждой: jump+forward, опрос каждые pollMs до attemptMs.
 * Успех: onGround===true и блок ног не вода (#8,#9) (и не лава). В конце всегда: jump off, forward 200ms, forward off.
 * options: { sleep (async ms), maxAttempts, attemptMs, pollMs, pauseMs, finalForwardMs, log }
 */
async function attemptJumpOutOfWater(bot, options) {
  const o = options || {};
  const sleepFn = typeof o.sleep === 'function' ? o.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const maxAttempts = Number.isFinite(o.maxAttempts) ? o.maxAttempts : 3;
  const attemptMs = Number.isFinite(o.attemptMs) ? o.attemptMs : 1500;
  const pollMs = Number.isFinite(o.pollMs) ? o.pollMs : 75; // reassert more often to beat navigate
  const pauseMs = Number.isFinite(o.pauseMs) ? o.pauseMs : 150;
  const finalForwardMs = Number.isFinite(o.finalForwardMs) ? o.finalForwardMs : 200;
  const logFn = typeof o.log === 'function' ? o.log : () => {};
  const shoreCenter = o.shoreCenter || null;
  const navTarget = o.navTarget || o.lookTarget || null;

  if (!bot || !bot.entity || typeof bot.setControlState !== 'function') {
    return fail('no_bot_controls');
  }

  const feetIsDry = () => {
    try {
      const p = bot.entity && bot.entity.position;
      if (!p) return false;
      const feet = bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)));
      const fType = feet ? feet.type : 0;
      if (WATER_IDS.has(fType) || LAVA_IDS.has(fType)) return false;
      return bot.entity.onGround === true;
    } catch (_) {
      return false;
    }
  };

  const computeLookTarget = () => {
    try {
      const p = bot.entity && bot.entity.position;
      if (!p) return null;
      let lt = null;
      if (shoreCenter && shoreCenter.x != null) {
        lt = { x: shoreCenter.x, y: shoreCenter.y + 0.8, z: shoreCenter.z };
      } else if (navTarget && navTarget.x != null && navTarget.y != null && navTarget.z != null) {
        lt = { x: navTarget.x, y: navTarget.y + 0.8, z: navTarget.z };
      } else {
        const yaw = (bot.entity && typeof bot.entity.yaw === 'number') ? bot.entity.yaw : 0;
        const fx = p.x - Math.sin(yaw) * 3;
        const fz = p.z - Math.cos(yaw) * 3;
        lt = { x: fx, y: p.y + 0.5, z: fz };
      }
      if (lt && bot.entity) {
        const dx = lt.x - p.x;
        const dz = lt.z - p.z;
        const dy = lt.y - (p.y + (bot.entity.height ? bot.entity.height * 0.5 : 0.8));
        bot.entity.yaw = Math.atan2(-dx, -dz);
        const distXZ = Math.hypot(dx, dz);
        bot.entity.pitch = Math.atan2(-dy, (distXZ || 0.001));
      }
      return new Vec3(lt.x, lt.y, lt.z);
    } catch (_) {
      return null;
    }
  };

  // Ensure navigate is fully stopped so it can't overwrite control states
  try { if (bot.navigate && typeof bot.navigate.stop === 'function') bot.navigate.stop('water_escape_force'); } catch (_) {}
  try { if (typeof bot.clearControlStates === 'function') bot.clearControlStates(); } catch (_) {}

  let attemptsUsed = 0;
  for (let a = 0; a < maxAttempts; a++) {
    attemptsUsed = a + 1;
    logFn(`waterEscape: попытка ${attemptsUsed}/${maxAttempts} jump+forward (force)`);
    const t0 = Date.now();
    let succeeded = false;
    let lastDiagAt = 0;
    while (Date.now() - t0 < attemptMs) {
      // Continuously reassert controls to beat navigate physics tick overrides
      try {
        if (bot.navigate && typeof bot.navigate.stop === 'function') bot.navigate.stop('water_escape_force');
        const lt = computeLookTarget();
        if (lt && typeof bot.lookAt === 'function') {
          bot.lookAt(lt, true);
        }
        bot.setControlState('jump', true);
        bot.setControlState('forward', true);
      } catch (_) {}
      await sleepFn(pollMs);
      const now = Date.now();
      if (now - lastDiagAt >= 500) {
        lastDiagAt = now;
        try {
          const p = bot.entity && bot.entity.position;
          const vel = bot.entity && bot.entity.velocity;
          const xzSpeed = vel ? Math.hypot(vel.x || 0, vel.z || 0) : null;
          const yaw = bot.entity && Number.isFinite(bot.entity.yaw) ? bot.entity.yaw : null;
          let frontInfo = '';
          try {
            if (yaw != null && p) {
              const fx1 = p.x - Math.sin(yaw) * 1;
              const fz1 = p.z - Math.cos(yaw) * 1;
              const f1f = bot.blockAt(new Vec3(Math.floor(fx1), Math.floor(p.y), Math.floor(fz1)));
              const f1h = bot.blockAt(new Vec3(Math.floor(fx1), Math.floor(p.y) + 1, Math.floor(fz1)));
              const f1b = bot.blockAt(new Vec3(Math.floor(fx1), Math.floor(p.y) - 1, Math.floor(fz1)));
              frontInfo = ` f1:feet#${f1f ? f1f.type : '?'} head#${f1h ? f1h.type : '?'} below#${f1b ? f1b.type : '?'}`;
            }
          } catch (_) {}
          logFn(`waterEscape diag: pos=${p ? (Math.floor(p.x) + ',' + Math.floor(p.y) + ',' + Math.floor(p.z)) : '?'} yaw=${yaw != null ? yaw.toFixed(3) : '?'} onGround=${bot.entity ? bot.entity.onGround : '?'} velY=${vel ? (vel.y != null ? vel.y.toFixed(3) : '?') : '?'} xzSpeed=${xzSpeed != null ? xzSpeed.toFixed(3) : '?'}${frontInfo}`);
        } catch (_) {}
      }
      if (feetIsDry()) { succeeded = true; break; }
    }
    try { bot.setControlState('jump', false); } catch (_) {}
    try { bot.setControlState('forward', false); } catch (_) {}
    if (succeeded) {
      logFn(`waterEscape: успешно выбрался на попытке ${attemptsUsed}`);
      break;
    }
    logFn(`waterEscape: попытка ${attemptsUsed} не удалась`);
    if (a < maxAttempts - 1) await sleepFn(pauseMs);
  }
  // always finalize: jump off, forward 200ms, forward off
  try { bot.setControlState('jump', false); } catch (_) {}
  try {
    if (bot.navigate && typeof bot.navigate.stop === 'function') bot.navigate.stop('water_escape_force');
    const lt2 = computeLookTarget();
    if (lt2 && typeof bot.lookAt === 'function') {
      bot.lookAt(lt2, true);
    }
    bot.setControlState('forward', true);
  } catch (_) {}
  await sleepFn(finalForwardMs);
  try { bot.setControlState('forward', false); } catch (_) {}

  let okExit = feetIsDry();
  if (okExit) return ok({ attemptsUsed, succeeded: true });

  // Fallback: if still in water and almost no horizontal progress, try placing a solid block under feet
  try {
    const pnow = bot.entity && bot.entity.position;
    const velNow = bot.entity && bot.entity.velocity;
    const xzNow = velNow ? Math.hypot(velNow.x || 0, velNow.z || 0) : 999;
    const feetBlock = pnow ? bot.blockAt(new Vec3(Math.floor(pnow.x), Math.floor(pnow.y), Math.floor(pnow.z))) : null;
    const inWaterNow = feetBlock && (feetBlock.type === 8 || feetBlock.type === 9);
    if (inWaterNow && xzNow < 0.05) {
      logFn('waterEscape: fallback — попытка поставить блок под собой (земля/дёрн/булыжник/песок)');
      const solidIds = new Set([3, 2, 4, 12]); // dirt, grass, cobblestone, sand
      const items = (bot.inventory && typeof bot.inventory.items === 'function') ? bot.inventory.items() : [];
      const blockItem = items.find((it) => it && solidIds.has(it.type));
      if (blockItem && typeof bot.equip === 'function') {
        await new Promise((resolve) => { try { bot.equip(blockItem, 'hand', () => resolve()); } catch (_) { resolve(); } });
        const ref = bot.blockAt(new Vec3(Math.floor(pnow.x), Math.floor(pnow.y) - 1, Math.floor(pnow.z)));
        if (ref && typeof bot.placeBlock === 'function') {
          await new Promise((resolve) => {
            try { bot.placeBlock(ref, new Vec3(0, 1, 0), () => resolve()); } catch (_) { resolve(); }
          });
        } else if (ref && typeof bot._client === 'object' && bot._client) {
          // Fallback: try to activate/place via look down + right click is not trivial; skip
          logFn('waterEscape: fallback — нет placeBlock API, пропуск установки блока');
        } else {
          logFn('waterEscape: fallback — нет опоры для установки блока');
        }
        // try a short jump+forward burst again
        try {
          if (bot.navigate && typeof bot.navigate.stop === 'function') bot.navigate.stop('water_escape_fallback');
          const ltFb = computeLookTarget();
          if (ltFb && typeof bot.lookAt === 'function') bot.lookAt(ltFb, true);
          bot.setControlState('jump', true);
          bot.setControlState('forward', true);
          logFn('waterEscape: fallback — jump+forward burst (Vec3 look)');
        } catch (_) {}
        await sleepFn(600);
        try { bot.setControlState('jump', false); bot.setControlState('forward', false); } catch (_) {}
        okExit = feetIsDry();
        if (okExit) return ok({ attemptsUsed, succeeded: true, fallbackPlaced: true });
      } else {
        logFn('waterEscape: fallback — нет подходящих блоков в инвентаре (#3,#2,#4,#12)');
      }
    }
  } catch (e) {
    logFn('waterEscape: fallback ошибка: ' + (e && e.message ? e.message : String(e)));
  }

  return fail('water_escape_failed', { attemptsUsed });
}

module.exports = {
  goTo, goToWithTimeout, passDoor, sameSideDoorRoute, stepBack, arrivalReport,
  findApproachPos, findDryShore, attemptJumpOutOfWater, hasSolidSupport,
  // Экспорт для тестов/интеграции — модуль не хранит эти значения в себе.
  doorGeometry, sideOfDoor, ARRIVAL_RADIUS_XZ, ARRIVAL_DY_MAX,
  APPROACH_MIN_DIST, APPROACH_MAX_DIST, APPROACH_TARGET_MAX_DIST,
};
