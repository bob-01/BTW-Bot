'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const survival = require('../skills/survival');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Vec3 = require('vec3').Vec3;

const SRC = fs.readFileSync(
  path.join(__dirname, '..', 'node_modules', 'mineflayer-navigate', 'index.js'),
  'utf8'
);

test('patch37 source: JungleSpider id240 + Jungle/JungleHills penalties are costs, not hard blocks', () => {
  assert.match(SRC, /var BTW_JUNGLE_PENALTY = 12;/);
  assert.match(SRC, /var BTW_POISON_SPIDER_PENALTY = 24;/);
  assert.match(SRC, /var BTW_POISON_SPIDER_RADIUS = 12;/);
  assert.match(SRC, /Number\(entity\.mobTypeId\) === 240/);
  assert.match(SRC, /name === 'fcjunglespider' \|\| name === 'junglespider'/);
  assert.match(SRC, /compact\.indexOf\('jungle'\) !== -1/);
  assert.match(SRC, /\/jungle\|tropic\//);
  assert.doesNotMatch(SRC, /btwIsJunglePoint.*return false.*blocksToAvoid.*240/s);
});

test('patch37 runtime: safe < Jungle < Jungle + JungleSpider; non-jungle unaffected', () => {
  const start = SRC.indexOf('function btwTrailKey(pt) {');
  const end = SRC.indexOf('function distanceFunc(nodeA, nodeB) {', start);
  assert.ok(start !== -1 && end !== -1);
  const helperSource = SRC.slice(start, end);
  const sandbox = { currentBot: null };
  vm.runInNewContext(`${helperSource}; this.distanceFuncWithTrails = distanceFuncWithTrails;`, sandbox);

  const nodeA = { point: new Vec3(0, 64, 0) };
  nodeA.point.distanceTo = () => 4;
  const point = new Vec3(1, 64, 1);
  const nodeB = { point, threatPenalty: 0 };

  function cost({ biome = 'Plains', spider = false, pointName = null } = {}) {
    sandbox.currentBot = {
      navigate: { trails: {} },
      blockAt() { return { type: 1, boundingBox: 'block', biome: { name: biome } }; },
      entities: spider ? {
        240: { type: 'mob', mobTypeId: 240, mobType: pointName, position: { x: 1, y: 64, z: 1 } },
      } : {},
    };
    return sandbox.distanceFuncWithTrails(nodeA, nodeB);
  }

  assert.equal(cost(), 4);
  assert.equal(cost({ biome: 'Jungle' }), 16);
  assert.equal(cost({ biome: 'JungleHills' }), 16);
  assert.equal(cost({ biome: 'Jungle', spider: true }), 40);
  assert.equal(cost({ biome: 'Plains', spider: true }), 28);
});

test('patch37: JungleSpider id240 always classified hostile, even if passive sets are supplied', () => {
  const result = survival.isHostileMob(
    { type: 'mob', mobTypeId: 240, mobType: 'fcJungleSpider', position: { x: 0, y: 64, z: 0 } },
    { passives: new Set([240]), hostiles: new Set(), passiveNames: new Set(['fcJungleSpider']) }
  );
  assert.equal(result.ok, true);
  assert.equal(result.data.hostile, true);
  assert.equal(result.data.kind, 'jungle-spider');
});
