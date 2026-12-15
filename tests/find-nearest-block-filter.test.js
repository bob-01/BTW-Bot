'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const skillBlocks = require('../skills/blocks');

function worldBot() {
  // x=1: stump #17 meta12, x=2: trunk #17 meta0. Both at y=64,z=0.
  const at = (p) => {
    if (Math.floor(p.y) !== 64 || Math.floor(p.z) !== 0) return { type: 0 };
    if (Math.floor(p.x) === 1) return { type: 17, metadata: 12, name: 'Дерево', boundingBox: 'block' };
    if (Math.floor(p.x) === 2) return { type: 17, metadata: 0, name: 'Дерево', boundingBox: 'block' };
    return { type: 0 };
  };
  return { entity: { position: { x: 0, y: 64, z: 0 } }, blockAt: at };
}

test('findNearestBlock optional filter selects natural trunk and preserves default nearest behavior', () => {
  const bot = worldBot();
  const nearest = skillBlocks.findNearestBlock(bot, [17], 8, { dyMin: 0, dyMax: 0 });
  assert.equal(nearest.ok, true);
  assert.equal(nearest.data.point.x, 1); // default: nearest #17, even a stump

  const filtered = skillBlocks.findNearestBlock(bot, [17], 8, {
    dyMin: 0, dyMax: 0,
    filter: (block) => Number(block.metadata) <= 3, // trunk, not stump 12-15
  });
  assert.equal(filtered.ok, true);
  assert.equal(filtered.data.point.x, 2);
  assert.equal(filtered.data.block.metadata, 0);
});
