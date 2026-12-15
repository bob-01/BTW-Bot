'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const skillSurvival = require('../skills/survival');

function contract(result) {
  assert.equal(typeof result, 'object');
  assert.equal(result.ok, true);
  assert.equal(typeof result.data, 'object');
  return result;
}

test('proactive return: already home (dist<=2.5) -> start false', () => {
  const r = contract(skillSurvival.shouldStartProactiveReturn({
    timeOfDay: 6000,
    duskTick: 12000,
    dawnTick: -600,
    distToHome: 2.0,
    shelterMaxDist: 256,
  }));
  assert.equal(r.data.start, false);
  assert.equal(r.data.reason, 'already_home');
});

test('proactive return: far away but plenty of time -> start false', () => {
  // dist 80, speed 1.5 => eta 120, buffer 1500 => need eta+buffer>=ticksToDusk; ticksToDusk=12000-6000=6000 => 1620>=6000 false
  const r = contract(skillSurvival.shouldStartProactiveReturn({
    timeOfDay: 6000,
    duskTick: 12000,
    dawnTick: -600,
    distToHome: 80,
    shelterMaxDist: 256,
    speedTicksPerBlock: 1.5,
    bufferTicks: 1500,
  }));
  assert.equal(r.data.start, false);
  assert.equal(r.data.reason, 'time_ok');
});

test('proactive return: far away but little time to dusk (eta+buffer>=ticksToDusk) -> start true', () => {
  // ticksToDusk = 12000-11800 = 200; dist 50, speed 1.5 => eta 75, buffer 1500 => 1575>=200 true
  const r = contract(skillSurvival.shouldStartProactiveReturn({
    timeOfDay: 11800,
    duskTick: 12000,
    dawnTick: -600,
    distToHome: 50,
    shelterMaxDist: 256,
    speedTicksPerBlock: 1.5,
    bufferTicks: 1500,
  }));
  assert.equal(r.data.start, true);
  assert.equal(r.data.reason, 'proactive_return');
  assert.equal(typeof r.data.ticksToDusk, 'number');
  assert.equal(typeof r.data.etaTicks, 'number');
});

test('proactive return: timeOfDay null or night -> start false', () => {
  const rNull = contract(skillSurvival.shouldStartProactiveReturn({
    timeOfDay: null,
    duskTick: 12000,
    dawnTick: -600,
    distToHome: 50,
  }));
  assert.equal(rNull.data.start, false);
  assert.equal(rNull.data.reason, 'time_unknown');

  const rNight = contract(skillSurvival.shouldStartProactiveReturn({
    timeOfDay: 13000,
    duskTick: 12000,
    dawnTick: -600,
    distToHome: 50,
  }));
  assert.equal(rNight.data.start, false);
  assert.equal(rNight.data.reason, 'night');
});

test('proactive return: distToHome > shelterMaxDist -> start false reason too_far_for_proactive', () => {
  const r = contract(skillSurvival.shouldStartProactiveReturn({
    timeOfDay: 8000,
    duskTick: 12000,
    dawnTick: -600,
    distToHome: 300,
    shelterMaxDist: 256,
  }));
  assert.equal(r.data.start, false);
  assert.equal(r.data.reason, 'too_far_for_proactive');
});

test('proactive return: alreadyReturning or evacActive -> start false', () => {
  const r1 = contract(skillSurvival.shouldStartProactiveReturn({
    timeOfDay: 8000,
    duskTick: 12000,
    dawnTick: -600,
    distToHome: 50,
    alreadyReturning: true,
  }));
  assert.equal(r1.data.start, false);
  assert.equal(r1.data.reason, 'already_returning');

  const r2 = contract(skillSurvival.shouldStartProactiveReturn({
    timeOfDay: 8000,
    duskTick: 12000,
    dawnTick: -600,
    distToHome: 50,
    evacActive: true,
  }));
  assert.equal(r2.data.start, false);
  assert.equal(r2.data.reason, 'evac_active');

  const r3 = contract(skillSurvival.shouldStartProactiveReturn({
    timeOfDay: 8000,
    duskTick: 12000,
    dawnTick: -600,
    distToHome: 50,
    survivalState: 'evacuating',
  }));
  assert.equal(r3.data.start, false);
  assert.equal(r3.data.reason, 'evac_active');
});

test('proactive return: wrap dusk behavior (timeOfDay near 23999, dusk 12000) -> treated as night', () => {
  // timeOfDay 23999: night rule is t>=12000 || t<-600 => true, so should be night -> start false
  const r = contract(skillSurvival.shouldStartProactiveReturn({
    timeOfDay: 23999,
    duskTick: 12000,
    dawnTick: -600,
    distToHome: 10,
  }));
  assert.equal(r.data.start, false);
  assert.equal(r.data.reason, 'night');
});

test('proactive return: default speed ~4.6 ticks/block triggers return before dusk', () => {
  // Константа по умолчанию: реальная ходьба ~4.3 бл/с ≈ 4.6 тиков/блок (env override сохранить).
  assert.ok(Number.isFinite(skillSurvival.PROACTIVE_SPEED_TICKS_PER_BLOCK));
  assert.ok(skillSurvival.PROACTIVE_SPEED_TICKS_PER_BLOCK >= 4);
  assert.ok(skillSurvival.PROACTIVE_SPEED_TICKS_PER_BLOCK <= 6);

  // dist=200, timeOfDay=10000, dusk=12000, dawn=-600 => ticksToDusk=2000.
  // Старый дефолт 1.5: eta=300, eta+buffer=1800 < 2000 -> time_ok (start:false).
  // Новый дефолт 4.6: eta=920, eta+buffer=2420 >= 2000 -> start:true, proactive_return.
  const r = contract(skillSurvival.shouldStartProactiveReturn({
    timeOfDay: 10000,
    duskTick: 12000,
    dawnTick: -600,
    distToHome: 200,
    shelterMaxDist: 256,
  }));
  assert.equal(r.data.start, true);
  assert.equal(r.data.reason, 'proactive_return');
  assert.equal(r.data.ticksToDusk, 2000);
  assert.ok(Math.abs(r.data.etaTicks - 920) < 1, `etaTicks≈920, actual ${r.data.etaTicks}`);
});
