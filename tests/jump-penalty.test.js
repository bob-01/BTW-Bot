'use strict';

// patch44: a real +1 jump costs BTW_JUMP_PENALTY more than a flat detour
// (jumping consumes hunger). Half-block floors are auto-steps (no penalty),
// descent/flat are free, water/lava 10000 stays, and the heuristic is untouched.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Vec3 = require('../node_modules/vec3').Vec3;

const NAV = fs.readFileSync(path.join(__dirname, '..', 'node_modules', 'mineflayer-navigate', 'index.js'), 'utf8');

function loadDistance(opts) {
  const o = opts || {};
  const start = NAV.indexOf('function distanceFuncWithTrails');
  const end = NAV.indexOf('function distanceFunc(', start);
  assert.ok(start >= 0 && end > start, 'distanceFuncWithTrails present');
  const fnSrc = NAV.slice(start, end);
  const factory = new Function(
    'currentBot', 'btwTrailKey', 'btwPointTouchesWaterOrLava', 'btwIsJunglePoint', 'btwPoisonousSpiderNear',
    'BTW_JUNGLE_PENALTY', 'BTW_POISON_SPIDER_RADIUS', 'BTW_POISON_SPIDER_PENALTY', 'BTW_JUMP_PENALTY',
    `${fnSrc}; return distanceFuncWithTrails;`,
  );
  const heights = o.heights || {};
  const key = (p) => `${p.x},${p.y},${p.z}`;
  const bot = {
    navigate: { trails: o.trails || {} },
    blockAt: (p) => ({ height: heights[key(p)] == null ? 1 : heights[key(p)] }),
  };
  return factory(
    bot,
    key,
    (p) => !!(o.water && o.water.has(key(p))),
    () => !!o.jungle,
    () => !!o.spider,
    12, 12, 24, 1.0,
  );
}

const node = (x, y, z) => ({ point: new Vec3(x, y, z), threatPenalty: 0 });
const S = Math.SQRT2;

test('+1 jump costs sqrt(2) + 1.0 (full block floor)', () => {
  assert.equal(loadDistance({})(node(0, 0, 0), node(1, 1, 0)), S + 1.0);
});

test('descent and flat moves carry no jump penalty', () => {
  const dist = loadDistance({});
  assert.equal(dist(node(0, 1, 0), node(1, 0, 0)), S); // descent
  assert.equal(dist(node(0, 0, 0), node(1, 0, 0)), 1); // flat
});

test('half-block step (height 0.5) is an auto-step: no penalty', () => {
  const dist = loadDistance({ heights: { '1,1,0': 0.5 } });
  assert.equal(dist(node(0, 0, 0), node(1, 1, 0)), S);
});

test('trails discount applies only to the base distance, then the jump penalty is added', () => {
  const dist = loadDistance({ trails: { '1,1,0': true } });
  assert.equal(dist(node(0, 0, 0), node(1, 1, 0)), S * 0.3 + 1.0);
});

test('a 2-block flat detour is cheaper than a +1 jump onto a chest', () => {
  const dist = loadDistance({});
  const jump = dist(node(0, 0, 0), node(1, 1, 0)); // sqrt2 + 1 ~ 2.414
  const detour = dist(node(0, 0, 0), node(1, 0, 0)) + dist(node(1, 0, 0), node(2, 0, 0)); // 2
  assert.ok(detour < jump, `detour ${detour} must beat jump ${jump}`);
});

test('water/lava 10000 is never increased by the jump penalty', () => {
  const dist = loadDistance({ water: new Set(['1,1,0']) });
  assert.equal(dist(node(0, 0, 0), node(1, 1, 0)), 10000);
});

test('the heuristic (distanceFunc) is not penalized', () => {
  const start = NAV.indexOf('function distanceFunc(nodeA, nodeB)');
  const heuristic = NAV.slice(start, NAV.indexOf('function nodeCenterOffset', start));
  assert.ok(!heuristic.includes('BTW_JUMP_PENALTY'));
});
