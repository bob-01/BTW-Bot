'use strict';

/*
 * Water-escape decisions: pure logic only.
 *
 * No bot access, no movement, no packets. Caller finds dry shore and runs
 * skills/movement.attemptJumpOutOfWater; this module only tracks bounded
 * attempts per stuck point and decides escape / wait / abort / skip.
 */

const WATER_IDS = new Set([8, 9]);
const MAX_ATTEMPTS = 3;
const COOLDOWN_MS = 8000;
const FALL_DELTA_Y = -0.5;
const FALL_VELOCITY_Y = -0.5;

// ---------------- Passive Water Stagnation ----------------
// Feet stay in water (ids 8 flowing / 9 still) with no other escape trigger
// (no targetUpOne, no obstructed-stuck, no falling airOverWater). If we simply
// sit in water for a while, still request evacuation. One current tracker is
// kept (not per-block): stream drift across adjacent cells must not reset it.
// Reset only when feet leave WATER_IDS, when a single update jumps farther
// than PASSIVE_RESET_DISTANCE (teleport / relocation heuristic), or when an
// escape attempt starts / succeeds. Keys fx,fy,fz remain the reporting /
// attempts-context key (startWaterEscape / recordAttempt); the timer itself
// is not bound to a single block.
const PASSIVE_TICK_MS = 200;        // W1 monitor period in index.js
const PASSIVE_STAGNATION_MS = 2000; // ~4 W1 ticks; skips splashes, still evacuates promptly
const PASSIVE_STAGNATION_TICKS = Math.max(1, Math.round(PASSIVE_STAGNATION_MS / PASSIVE_TICK_MS));
const PASSIVE_RESET_DISTANCE = 4;   // blocks; per-update jump heuristic, NOT adjacent drift

// single active tracker: { ticks, key, lastX, lastY, lastZ }
let passiveTracker = null;

// key (floor x,floor y,floor z string) -> { attempts, cooldownUntil }
const points = new Map();

function keyOf(key) {
  return String(key == null ? '' : key);
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function timestamp(value, fallback) {
  if (finiteNumber(value)) return value;
  if (fallback !== undefined && finiteNumber(fallback)) return fallback;
  return Date.now();
}

function stateFor(key) {
  return points.get(keyOf(key)) || { attempts: 0, cooldownUntil: 0 };
}

function attemptsOf(key) {
  const n = Number(stateFor(key).attempts || 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function isWaterUnder(feetType, underType) {
  return feetType === 0 && WATER_IDS.has(underType);
}

// "Passive water": feet inside water (8 flowing / 9 still). Pure check.
// airOverWater (feet==0 over water while falling) is a separate trigger and
// cannot co-occur with feet-in-water; targetUpOne scenarios are already
// handled by assessWaterEscape before this check runs.
function isPassiveWater(feetType) {
  return WATER_IDS.has(feetType);
}

function resetPassive() {
  passiveTracker = null;
}

function updatePassiveStagnation(ctx) {
  const c = ctx || {};
  const key = keyOf(c.key);
  const feetType = c.feetType;

  if (!isPassiveWater(feetType)) { resetPassive(); return false; }

  const nowMs = timestamp(c.nowMs != null ? c.nowMs : c.now, Date.now());
  const hasPos = finiteNumber(c.x) && finiteNumber(c.y) && finiteNumber(c.z);
  const px = hasPos ? c.x : null;
  const py = hasPos ? c.y : null;
  const pz = hasPos ? c.z : null;

  if (!passiveTracker) {
    passiveTracker = { ticks: 1, key, lastX: px, lastY: py, lastZ: pz };
    return false;
  }

  // Sudden relocation check (per-update jump, not slow drift across cells):
  // reset accumulation only when one update lands > PASSIVE_RESET_DISTANCE
  // blocks away from where the previous update was.
  if (hasPos &&
      passiveTracker.lastX != null && passiveTracker.lastY != null && passiveTracker.lastZ != null) {
    const dist = Math.hypot(px - passiveTracker.lastX, py - passiveTracker.lastY, pz - passiveTracker.lastZ);
    if (dist > PASSIVE_RESET_DISTANCE) {
      passiveTracker = { ticks: 1, key, lastX: px, lastY: py, lastZ: pz };
      return false;
    }
  }

  passiveTracker.ticks += 1;
  passiveTracker.key = key;   // current fx,fy,fz for reporting; does NOT reset the timer
  if (hasPos) { passiveTracker.lastX = px; passiveTracker.lastY = py; passiveTracker.lastZ = pz; }

  if (passiveTracker.ticks < PASSIVE_STAGNATION_TICKS) return false;

  // Threshold reached; respect the existing per-point attempts/cooldown policy.
  if (isOnCooldown(key, nowMs)) return false;
  if (attemptsOf(key) >= MAX_ATTEMPTS) return false;

  resetPassive();   // reset on evacuation start; recordAttempt(key,true) resets on success
  return true;
}

function isFalling(deltaY, velocityY) {
  return (finiteNumber(deltaY) && deltaY < FALL_DELTA_Y) ||
    (finiteNumber(velocityY) && velocityY < FALL_VELOCITY_Y);
}

function isOnCooldown(key, now) {
  const until = Number(stateFor(key).cooldownUntil || 0);
  if (!Number.isFinite(until) || until <= 0) return false;
  return until > timestamp(now, Date.now());
}

function attemptsLeft(key) {
  return Math.max(0, MAX_ATTEMPTS - attemptsOf(key));
}

function resetPoint(key) {
  points.delete(keyOf(key));
  resetPassive();
}

function resetAll() {
  points.clear();
  resetPassive();
}

function recordAttempt(key, ok, now) {
  const k = keyOf(key);
  if (ok === true) {
    resetPoint(k);
    return attemptsLeft(k);
  }
  const t = timestamp(now, Date.now());
  const attempts = attemptsOf(k) + 1;
  const cooldownUntil = t + COOLDOWN_MS;
  points.set(k, { attempts, cooldownUntil });
  return attemptsLeft(k);
}

function skip(reason) {
  return { decision: 'skip', reason };
}

function assessWaterEscape(ctx) {
  const c = ctx || {};
  const key = keyOf(c.key);
  const now = timestamp(c.now, Date.now());

  if (c.manualActive) return skip('manual');
  if (c.transitActive) return skip('door_transit');

  const feetWater = WATER_IDS.has(c.feetType);
  const airOverWater = c.feetType === 0 && WATER_IDS.has(c.underType) &&
    isFalling(c.deltaY, c.velocityY);
  const waterRisk = (feetWater && !!c.targetUpOne) || airOverWater;

  if (!waterRisk) return skip('not_water');

  const state = stateFor(key);
  const attemptsUsed = attemptsOf(key);
  const cooldownUntil = Number(state.cooldownUntil || 0) || 0;

  if (isOnCooldown(key, now)) {
    return {
      decision: 'wait',
      reason: 'cooldown',
      attemptNum: attemptsUsed,
      maxAttempts: MAX_ATTEMPTS,
      cooldownUntil,
      attemptsLeft: attemptsLeft(key),
      cooldownRemainingMs: Math.max(0, cooldownUntil - now),
    };
  }

  if (attemptsUsed >= MAX_ATTEMPTS) {
    return {
      decision: 'abort',
      reason: 'max_attempts',
      attemptNum: attemptsUsed,
      maxAttempts: MAX_ATTEMPTS,
      cooldownUntil,
      attemptsLeft: 0,
    };
  }

  return {
    decision: 'escape',
    attemptNum: attemptsUsed + 1,
    maxAttempts: MAX_ATTEMPTS,
    cooldownUntil,
    attemptsLeft: Math.max(0, MAX_ATTEMPTS - attemptsUsed - 1),
  };
}

module.exports = {
  WATER_IDS,
  MAX_ATTEMPTS,
  COOLDOWN_MS,
  FALL_DELTA_Y,
  FALL_VELOCITY_Y,
  PASSIVE_TICK_MS,
  PASSIVE_STAGNATION_MS,
  PASSIVE_STAGNATION_TICKS,
  PASSIVE_RESET_DISTANCE,
  assessWaterEscape,
  recordAttempt,
  isOnCooldown,
  attemptsLeft,
  resetPoint,
  resetAll,
  isWaterUnder,
  isFalling,
  isPassiveWater,
  updatePassiveStagnation,
  resetPassive,
};
