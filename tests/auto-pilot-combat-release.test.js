'use strict';

// Патч C: buildCtx нормализует threat→boolean + release-поля
// (hostileWithin12/hostileNear boolean default false; threats []|array),
// чтобы scheduler.outsideRelease() мог отпустить combat.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const autoPilot = require('../auto-pilot');
const scheduler = require('../scheduler');

function mkFakeBot() {
  return { time: { day: 6000 }, food: 20, health: 20 };
}

test('buildCtx: threat=false; hostileWithin*=false; threats=[] по умолчанию', () => {
  const ctx = autoPilot.buildCtx(mkFakeBot(), {}, {});
  assert.equal(ctx.threat, false);
  assert.equal(ctx.hostileWithin6, false);
  assert.equal(ctx.hostileWithin12, false);
  assert.equal(ctx.hostileNear, false);
  assert.ok(Array.isArray(ctx.threats));
  assert.equal(ctx.threats.length, 0);
});

test('buildCtx: null/object/undefined threat нормализуется в boolean', () => {
  assert.equal(autoPilot.buildCtx(mkFakeBot(), {}, { threat: null }).threat, false);
  assert.equal(autoPilot.buildCtx(mkFakeBot(), { threat: { id: 1 } }, {}).threat, true); // st.threat object → true
  assert.equal(autoPilot.buildCtx(mkFakeBot(), {}, { threat: { id: 1 } }).threat, true);
  assert.equal(autoPilot.buildCtx(mkFakeBot(), {}, { threat: 0 }).threat, false);
  assert.equal(autoPilot.buildCtx(mkFakeBot(), {}, { threat: 'x' }).threat, true);
});

test('buildCtx: hostileWithin6/hostileWithin12/hostileNear boolean, default false; из ex/st прокидываются', () => {
  assert.equal(autoPilot.buildCtx(mkFakeBot(), {}, { hostileWithin6: true }).hostileWithin6, true);
  assert.equal(autoPilot.buildCtx(mkFakeBot(), { hostileWithin6: true }, {}).hostileWithin6, true);
  assert.equal(autoPilot.buildCtx(mkFakeBot(), {}, { hostileWithin6: null }).hostileWithin6, false);
  assert.equal(autoPilot.buildCtx(mkFakeBot(), {}, { hostileWithin12: true }).hostileWithin12, true);
  assert.equal(autoPilot.buildCtx(mkFakeBot(), { hostileWithin12: true }, {}).hostileWithin12, true);
  assert.equal(autoPilot.buildCtx(mkFakeBot(), {}, { hostileWithin12: null }).hostileWithin12, false);
  assert.equal(autoPilot.buildCtx(mkFakeBot(), {}, { hostileNear: true }).hostileNear, true);
  assert.equal(autoPilot.buildCtx(mkFakeBot(), { hostileNear: true }, {}).hostileNear, true);
  assert.equal(autoPilot.buildCtx(mkFakeBot(), {}, { hostileNear: null }).hostileNear, false);
});

test('buildCtx: hostileWithin6 truthy нормализуется; ex=false перекрывает st=true', () => {
  assert.equal(autoPilot.buildCtx(mkFakeBot(), {}, { hostileWithin6: 1 }).hostileWithin6, true);
  assert.equal(autoPilot.buildCtx(mkFakeBot(), {}, { hostileWithin6: 'x' }).hostileWithin6, true);
  assert.equal(autoPilot.buildCtx(mkFakeBot(), { hostileWithin6: true }, { hostileWithin6: false }).hostileWithin6, false);
});

test('buildCtx: threats — массив из ex/st прокидывается; иначе []; прочие поля не сломаны', () => {
  const arr = [{ id: 1 }];
  assert.equal(autoPilot.buildCtx(mkFakeBot(), {}, { threats: arr }).threats, arr);
  const stArr = [{ id: 2 }];
  assert.equal(autoPilot.buildCtx(mkFakeBot(), { threats: stArr }, {}).threats, stArr);
  assert.deepEqual(autoPilot.buildCtx(mkFakeBot(), {}, { threats: 'x' }).threats, []);
  assert.deepEqual(autoPilot.buildCtx(mkFakeBot(), { threats: {} }, {}).threats, []);
  assert.deepEqual(autoPilot.buildCtx(mkFakeBot(), {}, { threats: null }).threats, []);

  const ctx = autoPilot.buildCtx(mkFakeBot(), {}, { day: true, safe: true, food: 20 });
  assert.equal(ctx.day, true);
  assert.equal(ctx.safe, true);
  assert.equal(ctx.food, 20);
  assert.equal(ctx.health, 20);
  assert.equal(ctx.timeOfDay, 6000);
});

test('интеграция scheduler: combat отпускается после hysteresis к progression', () => {
  let fakeNow = 100000;
  const sched = scheduler.createScheduler({
    paused: false,
    shelterStart: 12000,
    shelterEnd: -600,
    foodCritical: 12,
    now: () => fakeNow,
  });
  const ctx = autoPilot.buildCtx(mkFakeBot(), {}, { day: true, safe: true, food: 20 });

  let goal = sched.tick(ctx);
  assert.equal(goal.name, 'chop_shafts');

  sched.triggerEmergency('hurt');
  assert.equal(sched.current().name, 'combat');

  goal = sched.tick(ctx); // tick → combat (hysteresis hold)
  assert.ok(['combat', 'flee', 'shelter_up'].includes(goal.name));
  assert.equal(sched.current().name, 'combat');
  const COMBAT_NAMES = scheduler.COMBAT_NAMES;
  assert.ok(COMBAT_NAMES.includes(sched.current().name));

  fakeNow += 10000;
  goal = sched.tick(ctx); // тот же ctx; release-поля позволяют outsideRelease
  assert.notEqual(goal.name, 'combat');
  assert.notEqual(goal.name, 'flee');
  assert.notEqual(goal.name, 'shelter_up');
  assert.equal(goal.name, 'chop_shafts'); // вернулись к progression
  assert.equal(sched.current().name, 'chop_shafts');
  assert.notEqual(sched.current().name, 'combat');
});

test('buildCtx: ex.threat=true → ctx.threat===true; combat остаётся', () => {
  const ctx = autoPilot.buildCtx(mkFakeBot(), {}, { threat: true });
  assert.equal(ctx.threat, true);

  let fakeNow = 100000;
  const sched = scheduler.createScheduler({
    paused: false, shelterStart: 12000, shelterEnd: -600, foodCritical: 12, now: () => fakeNow,
  });
  const goal = sched.tick(ctx); // immediate → combat
  assert.ok(scheduler.COMBAT_NAMES.includes(goal.name));
  fakeNow += 10000;
  const stillCombat = sched.tick(ctx); // причина всё ещё активна — combat не отпускаем
  assert.ok(scheduler.COMBAT_NAMES.includes(stillCombat.name));
});

test('интеграция scheduler: hostileWithin6=true держит combat; hostileWithin6=false отпускает', () => {
  function mkSched(getNow) {
    return scheduler.createScheduler({
      paused: false, shelterStart: 12000, shelterEnd: -600, foodCritical: 12, now: getNow,
    });
  }

  // hostileWithin6=true — враждебный моб в 6 бл.; combat не отпускаем.
  let fakeNowOn = 100000;
  const schedOn = mkSched(() => fakeNowOn);
  const ctxOn = autoPilot.buildCtx(mkFakeBot(), {}, { day: true, safe: true, food: 20, hostileWithin6: true });
  assert.equal(ctxOn.hostileWithin6, true);
  assert.ok(scheduler.COMBAT_NAMES.includes(schedOn.tick(ctxOn).name));
  fakeNowOn += 10000;
  const onAfter = schedOn.tick(ctxOn);
  assert.ok(scheduler.COMBAT_NAMES.includes(onAfter.name));
  assert.ok(scheduler.COMBAT_NAMES.includes(schedOn.current().name));

  // hostileWithin6=false — release-поля позволяют outsideRelease после hysteresis.
  let fakeNowOff = 100000;
  const schedOff = mkSched(() => fakeNowOff);
  const ctxOff = autoPilot.buildCtx(mkFakeBot(), {}, { day: true, safe: true, food: 20, hostileWithin6: false });
  assert.equal(ctxOff.hostileWithin6, false);
  assert.ok(scheduler.COMBAT_NAMES.includes(schedOff.triggerEmergency('hurt').name));
  fakeNowOff += 10000;
  const offAfter = schedOff.tick(ctxOff);
  assert.ok(!scheduler.COMBAT_NAMES.includes(offAfter.name));
  assert.ok(!scheduler.COMBAT_NAMES.includes(schedOff.current().name));
  assert.equal(schedOff.current().name, 'chop_shafts');
});

