'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Vec3 } = require('../node_modules/vec3');
const skillNavThreat = require('../skills/nav-threat');
const skillSurvival = require('../skills/survival');

function contract(result) {
  assert.equal(typeof result, 'object');
  assert.equal(typeof result.ok, 'boolean');
  if (result.ok === false) assert.equal(typeof result.reason, 'string');
  if (result.ok === true) assert.equal(typeof result.data, 'object');
  return result;
}

// Та же классификация, что в index.js через mobDeps(): неизвестный ID = враг.
const isHostileMob = (e) => skillSurvival.isHostileMob(e, {
  hostiles: new Set([50, 55]),
  passives: new Set([90]),
  hostileNames: new Set(),
  passiveNames: new Set(),
});

test('nav-threat: контракт { ok, reason?, data? } у всех функций', () => {
  contract(skillNavThreat.collectThreatPoints(null, { isHostileMob }));
  contract(skillNavThreat.isLootSafe(null, null, { isHostileMob }));
  contract(skillNavThreat.planReroute(null));
});

test('monitor: threatPoints собираются из враждебных мобов, мирные и далние игнорируются', () => {
  const bot = {
    entity: { position: new Vec3(0, 0, 0) },
    entities: {
      1: { id: 1, type: 'mob', mobTypeId: 50, position: new Vec3(5, 0, 0) },
      2: { id: 2, type: 'mob', mobTypeId: 90, position: new Vec3(6, 0, 0) }, // свинья
      3: { id: 3, type: 'mob', mobTypeId: 55, position: new Vec3(20, 0, 0) }, // далеко
      4: { id: 4, objectType: 'itemStack', position: new Vec3(1, 0, 0) },
    },
  };
  const r = contract(skillNavThreat.collectThreatPoints(bot, { isHostileMob }));
  assert.equal(r.ok, true);
  assert.equal(r.data.points.length, 1);
  assert.equal(r.data.points[0].id, 1);
  assert.equal(r.data.points[0].x, 5);

  // Нет сущностей — пустой массив, без устаревших точек.
  const empty = contract(skillNavThreat.collectThreatPoints({ entity: bot.entity, entities: {} }, { isHostileMob }));
  assert.deepEqual(empty.data.points, []);
});

test('entityMoved/entitySpawn: ре-роут при мобе у цели или у узла маршрута, debounce 1500 мс', () => {
  const target = new Vec3(10, 70, 0);
  const route = [new Vec3(2, 70, 0), new Vec3(6, 70, 0), target];
  const base = {
    target, route, key: 'forage_loot', ttlMs: 20000, now: 5000, lastRerouteAt: 0,
  };

  const atTarget = contract(skillNavThreat.planReroute(Object.assign({}, base, {
    threatPoints: [{ x: 11, y: 70, z: 0 }], // entityMoved на 1 бл. от цели
  })));
  assert.equal(atTarget.data.reroute, true);
  assert.equal(atTarget.data.at, 'target');
  assert.equal(atTarget.data.key, 'forage_loot', 'key сохраняется для startAuto');
  assert.deepEqual(atTarget.data.target, target, 'цель сохраняется для startAuto');
  assert.equal(atTarget.data.ttlMs, 20000, 'TTL сохраняется для startAuto');

  const debounced = contract(skillNavThreat.planReroute(Object.assign({}, base, {
    now: 6000, lastRerouteAt: 5000, threatPoints: [{ x: 11, y: 70, z: 0 }],
  })));
  assert.equal(debounced.data.reroute, false);
  assert.equal(debounced.data.reason, 'debounce');

  const onRoute = contract(skillNavThreat.planReroute(Object.assign({}, base, {
    now: 10000, threatPoints: [{ x: 2, y: 70, z: 1 }],
  })));
  assert.equal(onRoute.data.reroute, true);
  assert.equal(onRoute.data.at, 'route');

  const far = contract(skillNavThreat.planReroute(Object.assign({}, base, {
    now: 10000, threatPoints: [{ x: 30, y: 70, z: 0 }],
  })));
  assert.equal(far.data.reroute, false);

  const noThreat = contract(skillNavThreat.planReroute(Object.assign({}, base, {
    now: 10000, threatPoints: [],
  })));
  assert.equal(noThreat.data.reroute, false);
});

test('index.js: подписки на entityMoved/entitySpawn и ре-старт с сохранёнными key/target', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  assert.match(src, /bot\.on\('entityMoved', rerouteOnMob\)/);
  assert.match(src, /bot\.on\('entitySpawn', rerouteOnMob\)/);
  assert.match(src, /stopAuto\(\);\s*\n\s*startAuto\(key, target, ttlMs/);
  assert.match(src, /bot\.navigate\.threatPoints = threatScan\.ok/);
  assert.match(src, /isSafe: \(e\) => \{/);
  // Ручные/аварийные флаги не трогаем.
  assert.doesNotMatch(src, /rerouteOnMob[\s\S]{0,1200}manualUntil\s*=/);
  assert.doesNotMatch(src, /rerouteOnMob[\s\S]{0,1200}evacActive\s*=/);
});
