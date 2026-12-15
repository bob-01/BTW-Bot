'use strict';

/*
 * door-close — логика закрытия двери #1036 после прохода.
 * Контракт: { ok: boolean, reason?: string, data?: any }.
 *
 * Rule 4: close decision only by doorOpenedByUs === true && doorAssumedOpen(key) === true.
 * After closing click: set tracker closed, doorOpenedByUs false, clear pending via setPending(false).
 * Do not reset doorTransitRef/doorTransitEntering earlier than watchdog hasCrossed handling (caller side).
 */

const skillMovement = require('./movement');

const CLEAR_DIST = 1.2;
const WAIT_MS = 1800;
const POLL_MS = 100;
const STEP_BACK_MS = 250;
const CLOSE_DEDUPE_MS = 2000;
const CLICK_DEDUPE_MS = 1500;

const ok = (data) => ({ ok: true, data });
const fail = (reason, data) => ({ ok: false, reason, data });
const distXZ = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function waitForClear(deps, predicate, ms) {
  if (typeof deps.waitFor === 'function') return Promise.resolve(deps.waitFor(predicate, ms));
  const timer = deps.setTimeout || setTimeout;
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const deadline = now() + (Number(ms) || WAIT_MS);
  return new Promise((resolve) => {
    const poll = () => {
      if (predicate()) return resolve(true);
      if (now() >= deadline) return resolve(false);
      timer(poll, POLL_MS);
    };
    poll();
  });
}

function setPending(deps, value) {
  if (typeof deps.setPending === 'function') deps.setPending(value);
}

function shouldSendDoorClick(opts) {
  const o = opts || {};
  const now = Number(o.now) || 0;
  const lastAt = Number(o.lastAt) || 0;
  const minMs = Number(o.minMs) > 0 ? Number(o.minMs) : CLICK_DEDUPE_MS;
  const sinceMs = lastAt > 0 ? now - lastAt : Number.POSITIVE_INFINITY;
  return { ok: true, data: { send: sinceMs >= minMs, sinceMs } };
}

async function closeDoorWhenClear(reason, deps) {
  const d = deps || {};
  const log = typeof d.log === 'function' ? d.log : () => {};
  const bot = d.bot;
  const door = typeof d.getDoor === 'function' ? d.getDoor() : d.door;
  if (!bot || !bot.entity || !bot.entity.position || !door || !door.position) {
    return fail('нет двери/бота', { reason });
  }
  if (typeof d.isTransitActive === 'function' && !!d.isTransitActive()) {
    return ok({ deferred: true, source: reason });
  }
  if (typeof d.hasCrossed === 'function' && !d.hasCrossed()) {
    setPending(d, false);
    log('дверь: порог не пересечён — pending снят, закрытие отменено (без спама watchdog)');
    return fail('не пересекли', { reason, crossed: false });
  }

  const alreadyOpen = typeof d.isDoorAlreadyOpen === 'function' && !!d.isDoorAlreadyOpen();
  const openedByUs = typeof d.getDoorOpenedByUs === 'function' && !!d.getDoorOpenedByUs();
  const assumedOpen = typeof d.getDoorAssumedOpenByKey === 'function' ? d.getDoorAssumedOpenByKey() : undefined;

  // Rule 4: close only if openedByUs === true && doorAssumedOpen.get(key) === true
  let skip = false;
  if (!openedByUs || assumedOpen !== true) {
    skip = true;
  }
  // Also if door is not open according to tracker/assumed, skip
  if (!alreadyOpen && assumedOpen !== true) {
    skip = true;
  }

  if (skip) {
    setPending(d, false);
    return ok({ skipped: true, source: reason, why: 'not opened by us / assumed closed' });
  }

  const dist = () => distXZ(bot.entity.position, door.position);
  const clear = () => dist() > CLEAR_DIST;
  const waitMs = Number(d.waitMs) > 0 ? Number(d.waitMs) : WAIT_MS;
  let outside = await waitForClear(d, clear, waitMs);
  if (!outside) {
    const step = typeof d.stepBack === 'function'
      ? d.stepBack(bot, STEP_BACK_MS)
      : skillMovement.stepBack(bot, STEP_BACK_MS);
    if (!step || !step.ok) {
      setPending(d, true);
      return fail('не отошёл', { reason, dist: dist(), step: step && step.data });
    }
    outside = await waitForClear(d, clear, waitMs);
  }
  if (!outside) {
    setPending(d, true);
    log('дверь: не отошёл (' + reason + ') dist=' + dist().toFixed(2) + ', retry later');
    return fail('не отошёл', { reason, dist: dist(), pending: true });
  }
  setPending(d, false);

  const now = typeof d.now === 'function' ? d.now : Date.now;
  const last = typeof d.getLastCloseSentAt === 'function' ? Number(d.getLastCloseSentAt()) || 0 : 0;
  if (now() - last < CLOSE_DEDUPE_MS) {
    return ok({ skipped: true, source: reason, why: 'close deduped', sinceMs: now() - last });
  }
  if (typeof d.setLastCloseSentAt === 'function') d.setLastCloseSentAt(now());

  let closed = false;
  try {
    closed = await Promise.resolve(d.ensureDoorClosed ? d.ensureDoorClosed() : false);
  } catch (err) {
    log('дверь: ensureDoorClosed error: ' + (err && err.message));
    return fail('ошибка закрытия', { reason, message: err && err.message });
  }
  // Rule 4: после клика закрытия помечаем закрытой только при реальном успехе.
  if (closed === true) {
    if (typeof d.markDoorClosedByUs === 'function') {
      try { d.markDoorClosedByUs(); } catch (_) {}
    }
  } else {
    log('дверь: закрытие не подтверждено — трекер оставлен открытым');
  }
  setPending(d, false);
  return ok({ closed: !!closed, noMeta: closed !== true, source: reason, dist: dist() });
}

function shouldRunWatchdog(deps) {
  const d = deps || {};
  const pending = typeof d.getPending === 'function' && !!d.getPending();
  const transit = typeof d.isTransitActive === 'function' && !!d.isTransitActive();
  const windowBusy = !!d.currentWindow && d.currentWindow.id !== 0;
  return pending && !transit && !windowBusy;
}

module.exports = {
  closeDoorWhenClear, shouldRunWatchdog, shouldSendDoorClick,
  CLEAR_DIST, WAIT_MS, POLL_MS, CLICK_DEDUPE_MS,
};
