'use strict';

// Патч A: wrap-aware ночное окно pickGoal.
// shelterStart > shelterEnd → окно переходит через полночь:
// t >= shelterStart || t < shelterEnd. При shelterStart <= shelterEnd —
// обычный интервал [shelterStart, shelterEnd). Дефолты не меняются.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const s = require('../scheduler');

const base = (x = {}) => Object.assign({
  day: true, safe: true, food: 20, timeOfDay: 1000,
  inShelter: false, shelterBuilt: false, threat: false, inventory: [], canEat: true,
}, x);

const wrapOv = { shelterStart: 12000, shelterEnd: -600 };

test('night window wrap-aware shelterStart=12000 shelterEnd=-600: shelter + границы', () => {
  // Основные точки из задания.
  assert.equal(s.pickGoal(base({ timeOfDay: 15000 }), wrapOv).name, 'shelter');
  assert.equal(s.pickGoal(base({ timeOfDay: 23500 }), wrapOv).name, 'shelter');
  assert.notEqual(s.pickGoal(base({ timeOfDay: 1000 }), wrapOv).name, 'shelter');

  // Границы wrap-окна.
  assert.equal(s.pickGoal(base({ timeOfDay: 12000 }), wrapOv).name, 'shelter');
  assert.notEqual(s.pickGoal(base({ timeOfDay: 11999 }), wrapOv).name, 'shelter');
  assert.notEqual(s.pickGoal(base({ timeOfDay: 0 }), wrapOv).name, 'shelter');
  assert.notEqual(s.pickGoal(base({ timeOfDay: -600 }), wrapOv).name, 'shelter');
  assert.notEqual(s.pickGoal(base({ timeOfDay: -600 }), wrapOv).name, 'sleeping');
});

test('shelterStart < shelterEnd — поведение без wrap без изменений', () => {
  const ov = { shelterStart: 12000, shelterEnd: 23500 };
  assert.equal(s.pickGoal(base({ timeOfDay: 12000 }), ov).name, 'shelter');
  assert.equal(s.pickGoal(base({ timeOfDay: 23499 }), ov).name, 'shelter');
  assert.notEqual(s.pickGoal(base({ timeOfDay: 23500 }), ov).name, 'shelter');
  assert.notEqual(s.pickGoal(base({ timeOfDay: 1000 }), ov).name, 'shelter');
});

test('createScheduler shelterDusk/shelterDawn + foodCritical plumbing; evaluate + tick wrap-окно; override ≠ defaults', () => {
  // foodCritical=20 (не дефолт 12); shelterDusk/shelterDawn отличаются от
  // дефолтного scheduler-окна [10500,23500).
  const opts = { paused: false, shelterDusk: 12000, shelterDawn: -600, foodCritical: 20 };
  const evaluateAt = (timeOfDay, food = 20) => s.createScheduler(opts)
    .evaluate(base({ timeOfDay, food })).name;
  const tickAt = (timeOfDay, food = 20) => s.createScheduler(opts)
    .tick(base({ timeOfDay, food })).name;

  // shelterDusk→shelterStart, shelterDawn→shelterEnd; evaluate(ctx).
  assert.notEqual(evaluateAt(11000), 'shelter'); // ДЕФОЛТ 10500 дал бы shelter; override [12000,-600) — нет.
  assert.notEqual(evaluateAt(11000), 'sleeping');
  assert.equal(evaluateAt(12000), 'shelter');
  assert.equal(evaluateAt(15000), 'shelter');
  assert.equal(evaluateAt(23500), 'shelter');
  assert.notEqual(evaluateAt(0), 'shelter'); // wrap-окно [12000,-600) не ловит 0
  assert.notEqual(evaluateAt(0), 'sleeping');
  assert.notEqual(evaluateAt(-600), 'shelter'); // shelterEnd исключающий
  assert.notEqual(evaluateAt(-600), 'sleeping');
  assert.notEqual(evaluateAt(11999), 'shelter');
  assert.notEqual(evaluateAt(11999), 'sleeping');
  assert.notEqual(evaluateAt(1000), 'shelter');
  assert.notEqual(evaluateAt(1000), 'sleeping');

  // tick(ctx): тот же mapping, свежий scheduler на каждую проверку.
  assert.notEqual(tickAt(11000), 'shelter'); // дефолт 10500 дал бы shelter
  assert.notEqual(tickAt(11000), 'sleeping');
  assert.equal(tickAt(12000), 'shelter');
  assert.equal(tickAt(15000), 'shelter');
  assert.notEqual(tickAt(0), 'shelter');
  assert.notEqual(tickAt(0), 'sleeping');
  assert.notEqual(tickAt(-600), 'shelter');
  assert.notEqual(tickAt(-600), 'sleeping');
  assert.notEqual(tickAt(11999), 'shelter');
  assert.notEqual(tickAt(11999), 'sleeping');

  // foodCritical=20; дефолт 12 НЕ дал бы eat при food=15.
  // Код pickGoal: food <= foodCritical; food=15 при foodCritical=20 → eat.
  const atNoon = (food) => s.createScheduler(opts).evaluate(base({ timeOfDay: 1000, food })).name;
  assert.equal(atNoon(15), 'eat'); // при дефолте 12 было бы не eat; override 20 — eat
  assert.equal(atNoon(20), 'eat'); // граница food <= foodCritical
  assert.equal(atNoon(19), 'eat');
  assert.notEqual(atNoon(21), 'eat'); // выше foodCritical
});

test('createScheduler также принимает shelterStart/shelterEnd (как index.js pilot); foodCritical применён', () => {
  const sched = s.createScheduler({
    paused: false, shelterStart: 12000, shelterEnd: -600, foodCritical: 12,
  });
  assert.equal(sched.evaluate(base({ timeOfDay: 15000, food: 20 })).name, 'shelter');

  // foodCritical=12, не shelter-окно: food=12 → eat/forage, food=13 → не eat.
  const foodSched = s.createScheduler({
    paused: false, shelterStart: 12000, shelterEnd: -600, foodCritical: 12,
  });
  const eat = foodSched.evaluate(base({ timeOfDay: 1000, food: 12 }));
  assert.ok(eat.name === 'eat' || eat.name === 'forage_food');
  const noEat = s.createScheduler({
    paused: false, shelterStart: 12000, shelterEnd: -600, foodCritical: 12,
  });
  const r = noEat.evaluate(base({ timeOfDay: 1000, food: 13 }));
  assert.notEqual(r.name, 'eat');
  assert.notEqual(r.name, 'forage_food');
});

test('дефолты SHELTER_START/SHELTER_END не изменились; границы по умолчанию', () => {
  assert.equal(s.SHELTER_START, 10500);
  assert.equal(s.SHELTER_END, 23500);
  assert.equal(s.FOOD_CRITICAL, 12);
  assert.equal(s.pickGoal(base({ timeOfDay: 10500 })).name, 'shelter');
  assert.notEqual(s.pickGoal(base({ timeOfDay: 10499 })).name, 'shelter');
  assert.equal(s.pickGoal(base({ timeOfDay: 23499 })).name, 'shelter');
  assert.notEqual(s.pickGoal(base({ timeOfDay: 23500 })).name, 'shelter');
});

test('timeOfDay=11000 discriminates real createScheduler default 10500 from shelterDusk/shelterDawn override', () => {
  const ctx = base({ timeOfDay: 11000 });

  // Реальный дефолт: без overrides shelterStart=10500, shelterEnd=23500.
  assert.equal(s.createScheduler().evaluate(ctx).name, 'shelter');

  // Явный override [12000,-600) при t=11000 не должен давать shelter.
  const overridden = s.createScheduler({ shelterDusk: 12000, shelterDawn: -600 });
  assert.notEqual(overridden.evaluate(ctx).name, 'shelter');
});
