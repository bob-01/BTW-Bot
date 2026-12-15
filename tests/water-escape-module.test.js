'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const waterEscape = require('../skills/water-escape');

function ctx(overrides) {
  return Object.assign({
    key: '2095,62,1018',
    feetType: 9,
    underType: 12,
    deltaY: 0,
    velocityY: 0,
    stuck: false,
    targetUpOne: true,
    onGround: false,
    now: 1000,
    navTarget: true,
    transitActive: false,
    manualActive: false,
  }, overrides || {});
}

test.beforeEach(() => waterEscape.resetAll());

test('replay incident: feet=air under=water deltaY=-2.01 velocityY=-1.51 stuck=false targetUpOne=false -> escape', () => {
  const result = waterEscape.assessWaterEscape(ctx({
    feetType: 0,
    underType: 9,
    deltaY: -2.01,
    velocityY: -1.51,
    stuck: false,
    targetUpOne: false,
  }));

  assert.equal(result.decision, 'escape');
  assert.equal(result.attemptNum, 1);
  assert.equal(result.maxAttempts, waterEscape.MAX_ATTEMPTS);
  assert.equal(result.maxAttempts, 3);
});

test('feetType=9 targetUpOne=true -> escape; feetType=9 targetUpOne=false -> skip patch48 preserved', () => {
  const insideWater = waterEscape.assessWaterEscape(ctx({ feetType: 9, targetUpOne: true }));
  assert.equal(insideWater.decision, 'escape');

  waterEscape.resetAll();
  const notRising = waterEscape.assessWaterEscape(ctx({
    feetType: 9,
    targetUpOne: false,
    stuck: false,
    underType: 12,
  }));
  assert.equal(notRising.decision, 'skip');
  assert.equal(notRising.reason, 'not_water');
});

test('feetType=8 feetType=9 water ids; non-water feet does not escape', () => {
  assert.equal(waterEscape.assessWaterEscape(ctx({ feetType: 8 })).decision, 'escape');
  waterEscape.resetAll();
  assert.equal(waterEscape.assessWaterEscape(ctx({ feetType: 9 })).decision, 'escape');
  waterEscape.resetAll();
  assert.equal(waterEscape.assessWaterEscape(ctx({ feetType: 12 })).decision, 'skip');
});

test('manualActive / transitActive -> skip with reasons', () => {
  const manual = waterEscape.assessWaterEscape(ctx({ manualActive: true, transitActive: true }));
  assert.deepEqual(manual, { decision: 'skip', reason: 'manual' });

  const transit = waterEscape.assessWaterEscape(ctx({ transitActive: true }));
  assert.deepEqual(transit, { decision: 'skip', reason: 'door_transit' });
});

test('airOverWater requires feet=0 under=8/9 and falling; feetWater does not require falling when targetUpOne', () => {
  assert.equal(waterEscape.assessWaterEscape(ctx({
    feetType: 0, underType: 9, deltaY: -2.01, velocityY: 0, targetUpOne: false,
  })).decision, 'escape');
  waterEscape.resetAll();
  assert.equal(waterEscape.assessWaterEscape(ctx({
    feetType: 0, underType: 9, deltaY: -0.1, velocityY: 0, targetUpOne: false,
  })).decision, 'skip');
  waterEscape.resetAll();
  assert.equal(waterEscape.assessWaterEscape(ctx({
    feetType: 0, underType: 12, deltaY: -2.01, velocityY: -1.51, targetUpOne: false,
  })).decision, 'skip');
  waterEscape.resetAll();
  assert.equal(waterEscape.assessWaterEscape(ctx({
    feetType: 9, targetUpOne: true, deltaY: 0, velocityY: 0,
  })).decision, 'escape');
});

test('isWaterUnder(0,9)=true; isWaterUnder(12,9)=false; feet=0 + under=8 ok; feet=12 + under=9 no', () => {
  assert.equal(waterEscape.isWaterUnder(0, 9), true);
  assert.equal(waterEscape.isWaterUnder(12, 9), false);
  assert.equal(waterEscape.isWaterUnder(0, 8), true);
  assert.equal(waterEscape.isWaterUnder(0, 12), false);
  assert.equal(waterEscape.isWaterUnder(12, 9), false);
});

test('isFalling thresholds are strict: -0.5 boundary not falling; < -0.5 in deltaY or velocityY', () => {
  assert.equal(waterEscape.isFalling(-2.01, 0), true);
  assert.equal(waterEscape.isFalling(0, -1.51), true);
  assert.equal(waterEscape.isFalling(-0.1, 0), false);
  assert.equal(waterEscape.isFalling(-0.5, 0), false);
  assert.equal(waterEscape.isFalling(0, -0.5), false);
  assert.equal(waterEscape.isFalling(0, 0), false);
  assert.equal(waterEscape.isFalling(null, null), false);
  assert.equal(waterEscape.isFalling(undefined, undefined), false);
  assert.equal(waterEscape.FALL_DELTA_Y, -0.5);
  assert.equal(waterEscape.FALL_VELOCITY_Y, -0.5);
});

test('cooldown -> wait; attemptsLeft tracks remaining; escape attemptNum increments', () => {
  const key = 'p';
  const t0 = 10_000;
  const first = waterEscape.assessWaterEscape(ctx({ key, now: t0 }));
  assert.equal(first.decision, 'escape');
  assert.equal(first.attemptNum, 1);

  waterEscape.recordAttempt(key, false, t0);
  assert.equal(waterEscape.isOnCooldown(key, t0 + 1), true);
  assert.equal(waterEscape.attemptsLeft(key), waterEscape.MAX_ATTEMPTS - 1);

  const duringCooldown = waterEscape.assessWaterEscape(ctx({ key, now: t0 + 1 }));
  assert.equal(duringCooldown.decision, 'wait');
  assert.equal(duringCooldown.reason, 'cooldown');
  assert.equal(duringCooldown.cooldownUntil, t0 + waterEscape.COOLDOWN_MS);
  assert.equal(waterEscape.COOLDOWN_MS, 8000);

  const afterCooldown = waterEscape.assessWaterEscape(ctx({ key, now: t0 + waterEscape.COOLDOWN_MS }));
  assert.equal(afterCooldown.decision, 'escape');
  assert.equal(afterCooldown.attemptNum, 2);
});

test('3 failed attempts -> abort; max attempts per key; other keys independent', () => {
  const key = 'stuck';
  const t0 = 50_000;

  waterEscape.recordAttempt(key, false, t0);
  waterEscape.recordAttempt(key, false, t0 + 1);
  waterEscape.recordAttempt(key, false, t0 + 2);
  assert.equal(waterEscape.attemptsLeft(key), 0);

  const result = waterEscape.assessWaterEscape(ctx({
    key,
    now: t0 + 2 + waterEscape.COOLDOWN_MS,
  }));
  assert.equal(result.decision, 'abort');
  assert.equal(result.reason, 'max_attempts');
  assert.equal(result.attemptNum, waterEscape.MAX_ATTEMPTS);
  assert.equal(result.maxAttempts, waterEscape.MAX_ATTEMPTS);

  const other = waterEscape.assessWaterEscape(ctx({ key: 'other', now: t0 + 3 }));
  assert.equal(other.decision, 'escape');
});

test('recordAttempt(key,true) resets point; resetPoint resets one key; resetAll resets all', () => {
  const key = 'p';
  waterEscape.recordAttempt(key, false, 1);
  waterEscape.recordAttempt(key, false, 2);
  assert.equal(waterEscape.attemptsLeft(key), waterEscape.MAX_ATTEMPTS - 2);

  waterEscape.recordAttempt(key, true, 3);
  assert.equal(waterEscape.attemptsLeft(key), waterEscape.MAX_ATTEMPTS);
  assert.equal(waterEscape.isOnCooldown(key, 3), false);
  assert.equal(waterEscape.assessWaterEscape(ctx({ key, now: 3 })).attemptNum, 1);

  waterEscape.recordAttempt(key, false, 4);
  waterEscape.recordAttempt('other', false, 4);
  waterEscape.resetPoint(key);
  assert.equal(waterEscape.attemptsLeft(key), waterEscape.MAX_ATTEMPTS);
  assert.equal(waterEscape.attemptsLeft('other'), waterEscape.MAX_ATTEMPTS - 1);

  waterEscape.resetAll();
  assert.equal(waterEscape.attemptsLeft('other'), waterEscape.MAX_ATTEMPTS);
  assert.equal(waterEscape.isOnCooldown('other', 5), false);
});

test('recordAttempt(false) increments attempts and sets cooldownUntil=now+COOLDOWN_MS; success reset shorthand', () => {
  const key = 'p';
  const now = 123_456;
  waterEscape.recordAttempt(key, false, now);

  const during = waterEscape.assessWaterEscape(ctx({ key, now: now + waterEscape.COOLDOWN_MS - 1 }));
  assert.equal(during.decision, 'wait');
  assert.equal(during.cooldownUntil, now + waterEscape.COOLDOWN_MS);

  const next = waterEscape.assessWaterEscape(ctx({ key, now: now + waterEscape.COOLDOWN_MS }));
  assert.equal(next.decision, 'escape');

  waterEscape.recordAttempt(key, false, now + waterEscape.COOLDOWN_MS);
  waterEscape.recordAttempt(key, true);
  assert.equal(waterEscape.attemptsLeft(key), waterEscape.MAX_ATTEMPTS);
});

test('keys are string keys; null/undefined key normalized but does not throw; resetAll for tests', () => {
  waterEscape.recordAttempt('1', false, 0);
  assert.equal(waterEscape.attemptsLeft('1'), waterEscape.MAX_ATTEMPTS - 1);
  waterEscape.recordAttempt(1, false, 0); // JS Map key type normalized by module; string key contract
  waterEscape.resetAll();
  assert.equal(waterEscape.attemptsLeft(1), waterEscape.MAX_ATTEMPTS);
  assert.doesNotThrow(() => waterEscape.recordAttempt(null, false, 0));
  waterEscape.resetAll();
});

// ---------------- Passive Water Stagnation ----------------

test('isPassiveWater: feet ids 8/9; air(0)/non-water/null are not; pure check', () => {
  assert.equal(waterEscape.isPassiveWater(8), true);
  assert.equal(waterEscape.isPassiveWater(9), true);
  assert.equal(waterEscape.isPassiveWater(0), false);
  assert.equal(waterEscape.isPassiveWater(12), false);
  assert.equal(waterEscape.isPassiveWater(null), false);
  assert.equal(waterEscape.isPassiveWater(undefined), false);
});

test('PASSIVE constants: ~1.5-3s threshold at 200ms tick; reset distance ~3-4 blocks; ticks consistent', () => {
  assert.equal(waterEscape.PASSIVE_TICK_MS, 200);
  assert.ok(waterEscape.PASSIVE_STAGNATION_MS >= 1500 && waterEscape.PASSIVE_STAGNATION_MS <= 3000,
    `PASSIVE_STAGNATION_MS=${waterEscape.PASSIVE_STAGNATION_MS}`);
  assert.equal(waterEscape.PASSIVE_STAGNATION_TICKS,
    Math.round(waterEscape.PASSIVE_STAGNATION_MS / waterEscape.PASSIVE_TICK_MS));
  assert.equal(waterEscape.PASSIVE_STAGNATION_MS, waterEscape.PASSIVE_TICK_MS * waterEscape.PASSIVE_STAGNATION_TICKS);
  assert.ok(waterEscape.PASSIVE_RESET_DISTANCE >= 3 && waterEscape.PASSIVE_RESET_DISTANCE <= 4,
    `PASSIVE_RESET_DISTANCE=${waterEscape.PASSIVE_RESET_DISTANCE}`);
});

test('passive stagnation triggers exactly at PASSIVE_STAGNATION_TICKS consecutive ticks in water; not before; re-accumulates after trigger', () => {
  const key = '1,1,1';
  const T = waterEscape.PASSIVE_STAGNATION_TICKS;
  const base = { key, feetType: 9, x: 1.2, y: 1, z: 1.2 };
  for (let i = 0; i < T - 1; i++) {
    assert.equal(waterEscape.updatePassiveStagnation(Object.assign({}, base, { nowMs: 1000 + i * 200 })), false, `tick ${i}`);
  }
  assert.equal(waterEscape.updatePassiveStagnation(Object.assign({}, base, { nowMs: 1000 + (T - 1) * 200 })), true, `tick ${T - 1}`);
  // tracker reset on trigger; accumulates again from scratch
  assert.equal(waterEscape.updatePassiveStagnation(Object.assign({}, base, { nowMs: 1000 + T * 200 })), false);
});

test('replay passive W1 context: feet=9 under!=water targetUpOne=false velocityY=0 deltaY=null -> escape signal after N ticks', () => {
  const key = '2095,62,1018';
  // W1 assessWaterEscape in W1 hardcodes deltaY=null targetUpOne=false stuck=false; feet in water w/o trigger -> skip not_water
  const w1 = {
    key, feetType: 9, underType: 12, deltaY: null, velocityY: 0,
    stuck: false, targetUpOne: false, onGround: false, navTarget: false,
    transitActive: false, manualActive: false, now: 1000,
  };
  assert.deepEqual(waterEscape.assessWaterEscape(w1), { decision: 'skip', reason: 'not_water' });

  const T = waterEscape.PASSIVE_STAGNATION_TICKS;
  let triggered = false;
  for (let i = 0; i < T; i++) {
    triggered = waterEscape.updatePassiveStagnation({
      key, feetType: 9, x: 2095.5, y: 62, z: 1018.5, nowMs: 1000 + i * 200,
    });
    if (i < T - 1) assert.equal(triggered, false, `tick ${i}`);
  }
  assert.equal(triggered, true);
});

test('both water ids 8/9 accumulate; switching between them (and key change) does not reset', () => {
  const key = 'k';
  const T = waterEscape.PASSIVE_STAGNATION_TICKS;
  // accumulate T-1 in still water, switch to flowing water, finish
  for (let i = 0; i < T - 1; i++) {
    assert.equal(waterEscape.updatePassiveStagnation({ key, feetType: 9 }), false);
  }
  // key change + water id change 9->8 do not reset by themselves; need T-1 +1 since tracker has T-1 ticks
  assert.equal(waterEscape.updatePassiveStagnation({ key: 'k2', feetType: 8 }), true);   // T-th consecutive in-water tick
});

test('reset when feet leave WATER_IDS: partial accumulation discarded; re-enter needs full N ticks', () => {
  const key = 'k';
  const T = waterEscape.PASSIVE_STAGNATION_TICKS;
  for (let i = 0; i < T - 1; i++) {
    assert.equal(waterEscape.updatePassiveStagnation({ key, feetType: 9 }), false);
  }
  assert.equal(waterEscape.updatePassiveStagnation({ key, feetType: 0 }), false);   // feet=air resets
  assert.equal(waterEscape.updatePassiveStagnation({ key, feetType: 12 }), false);  // stays reset
  for (let i = 0; i < T - 1; i++) {
    assert.equal(waterEscape.updatePassiveStagnation({ key, feetType: 9 }), false, `re-enter tick ${i}`);
  }
  assert.equal(waterEscape.updatePassiveStagnation({ key, feetType: 9 }), true);
});

test('key change across adjacent drift does NOT reset; sudden jump > PASSIVE_RESET_DISTANCE resets', () => {
  const T = waterEscape.PASSIVE_STAGNATION_TICKS;
  // slow drift across cells: per-update displacement small; key changes; still triggers at T
  let triggeredAt = -1;
  for (let i = 0; i < T; i++) {
    const x = 1.0 + i * 0.3;
    const key = `${Math.floor(x)},1,1`;
    if (waterEscape.updatePassiveStagnation({ key, feetType: 9, x, y: 1, z: 1, nowMs: i * 200 })) {
      triggeredAt = i;
      break;
    }
  }
  assert.equal(triggeredAt, T - 1);

  waterEscape.resetAll();
  // accumulate T-1, then teleport-scale jump resets accumulation
  for (let i = 0; i < T - 1; i++) {
    assert.equal(waterEscape.updatePassiveStagnation({ key: 'k', feetType: 9, x: 1, y: 1, z: 1 }), false);
  }
  assert.equal(waterEscape.updatePassiveStagnation({ key: 'k', feetType: 9, x: 100, y: 1, z: 1 }), false);   // jump resets; current tick counts as first
  for (let i = 0; i < T - 2; i++) {   // T-1 total ticks after reset incl. the jump tick; need T
    assert.equal(waterEscape.updatePassiveStagnation({ key: 'k', feetType: 9, x: 100, y: 1, z: 1 }), false, `after jump ${i}`);
  }
  assert.equal(waterEscape.updatePassiveStagnation({ key: 'k', feetType: 9, x: 100, y: 1, z: 1 }), true);
});

test('resetPoint resets stagnation; resetAll resets stagnation; recordAttempt(key,true) resets stagnation; resetPassive resets', () => {
  const key = 'p';
  const T = waterEscape.PASSIVE_STAGNATION_TICKS;

  const fill = () => { for (let i = 0; i < T - 1; i++) waterEscape.updatePassiveStagnation({ key, feetType: 9 }); };
  const restToTrigger = () => {
    for (let i = 0; i < T - 1; i++) {
      assert.equal(waterEscape.updatePassiveStagnation({ key, feetType: 9 }), false, `rest ${i}`);
    }
    assert.equal(waterEscape.updatePassiveStagnation({ key, feetType: 9 }), true);
  };

  fill(); waterEscape.resetPoint(key); restToTrigger();
  waterEscape.resetAll();   // trigger left tracker null anyway; reset again mid-way
  fill(); waterEscape.resetAll(); restToTrigger();
  waterEscape.resetAll(); fill(); waterEscape.recordAttempt(key, true, 5); restToTrigger();
  waterEscape.resetAll(); fill(); waterEscape.resetPassive(); restToTrigger();
});

test('passive stagnation respects per-point cooldown; not triggered while on cooldown, triggers after it clears', () => {
  const key = 'p';
  const T = waterEscape.PASSIVE_STAGNATION_TICKS;
  const t0 = 100_000;
  waterEscape.recordAttempt(key, false, t0);   // attempts=1, cooldownUntil=t0+COOLDOWN_MS

  for (let i = 0; i < T - 1; i++) {
    assert.equal(waterEscape.updatePassiveStagnation({ key, feetType: 9, nowMs: t0 + i * 200 }), false);
  }
  // T-th accumulation would trigger, but per-point cooldown is active
  assert.equal(waterEscape.updatePassiveStagnation({ key, feetType: 9, nowMs: t0 + (T - 1) * 200 }), false);
  assert.equal(waterEscape.isOnCooldown(key, t0 + (T - 1) * 200), true);
  // cooldown cleared; accumulated stagnation already past threshold -> trigger
  assert.equal(waterEscape.updatePassiveStagnation({ key, feetType: 9, nowMs: t0 + waterEscape.COOLDOWN_MS + 1 }), true);
});

test('passive stagnation respects MAX_ATTEMPTS per key; does not trigger after attempts exhausted', () => {
  const key = 'p';
  const T = waterEscape.PASSIVE_STAGNATION_TICKS;
  waterEscape.recordAttempt(key, false, 1);
  waterEscape.recordAttempt(key, false, 2);
  waterEscape.recordAttempt(key, false, 3);   // attempts=MAX_ATTEMPTS; cooldown expired checked vs high nowMs

  for (let i = 0; i < T - 1; i++) {
    assert.equal(waterEscape.updatePassiveStagnation({ key, feetType: 9, nowMs: 100_000 + i * 200 }), false);
  }
  assert.equal(waterEscape.updatePassiveStagnation({ key, feetType: 9, nowMs: 100_000 + (T - 1) * 200 }), false);
  assert.equal(waterEscape.attemptsLeft(key), 0);
});

test('on trigger, returns current key context; tracker key does not hold per-block attempts', () => {
  const T = waterEscape.PASSIVE_STAGNATION_TICKS;
  for (let i = 0; i < T - 1; i++) {
    waterEscape.updatePassiveStagnation({ key: '1,1,1', feetType: 9 });
  }
  assert.equal(waterEscape.updatePassiveStagnation({ key: '1,1,1', feetType: 9 }), true);
  // attempts checked/keyed per current key by caller (startWaterEscape); module points untouched here
  assert.equal(waterEscape.attemptsLeft('1,1,1'), waterEscape.MAX_ATTEMPTS);
});
