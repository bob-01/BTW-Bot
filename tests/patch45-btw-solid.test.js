'use strict';

// patch45: unknown BTW IDs used to get boundingBox="empty" (vanilla blocks.json
// ends at 158), which made A* route through chests/workbenches/sparse grass and
// forced per-ID whack-a-mole in index.js. The default for the verified BTW ID
// ranges is now FULL, with explicit exception sets.
// Precedence: NEVER_SOLID (empty) > HALF (block + height 0.5) > PASS (empty)
// > default FULL.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const Block = require(path.join(ROOT, 'node_modules', 'mineflayer', 'lib', 'block.js'));
const BLOCK_JS = fs.readFileSync(path.join(ROOT, 'node_modules', 'mineflayer', 'lib', 'block.js'), 'utf8');
const mk = (type) => new Block(type, 1);
const count = (text, needle) => text.split(needle).length - 1;

test('patch45: unknown BTW blocks default to FULL', () => {
  assert.equal(mk(249).boundingBox, 'block'); // turntable (was empty)
  assert.equal(mk(1066).boundingBox, 'block'); // iron spike
  // The original whack-a-mole IDs now come from the default policy.
  assert.equal(mk(1035).boundingBox, 'block'); // chest
  assert.equal(mk(1034).boundingBox, 'block'); // workbench
  assert.equal(mk(1163).boundingBox, 'block'); // sparse loose grass (FallingFullBlock)
});

test('patch45: BTW_PASS stays non-solid (empty)', () => {
  for (const type of [1093 /* sugar cane */, 241 /* hemp */, 1158 /* sapling */, 1046 /* ash */]) {
    assert.equal(mk(type).boundingBox, 'empty', `BTW_PASS #${type} must stay empty`);
  }
});

test('patch45: BTW_NEVER_SOLID stays non-solid (empty), door #1036 included', () => {
  for (const type of [1036 /* door */, 1037 /* web */, 1051 /* ladder */, 1177 /* bed */, 245 /* rope */, 247 /* axle */]) {
    assert.equal(mk(type).boundingBox, 'empty', `BTW_NEVER_SOLID #${type} must stay empty`);
  }
  assert.ok(mk(1051).height == null, 'ladder keeps no 0.5 height');
});

test('patch45: BTW_HALF declares block + height 0.5', () => {
  for (const type of [231 /* moulding regression */, 208 /* enchanter */, 1031 /* wicker basket */, 1200 /* bark box */]) {
    const b = mk(type);
    assert.equal(b.boundingBox, 'block', `HALF #${type} boundingBox`);
    assert.equal(b.height, 0.5, `HALF #${type} height`);
  }
});

test('patch45: the policy does not leak outside BTW ID ranges', () => {
  assert.equal(mk(160).boundingBox, 'empty'); // unknown non-BTW ID stays empty
  assert.equal(mk(17).boundingBox, 'block'); // vanilla log from blocks.json
});

test('patch45: source has exactly one ranges constant and one policy branch', () => {
  assert.equal(count(BLOCK_JS, 'var BTW_DEFAULT_FULL_RANGES'), 1);
  assert.equal(count(BLOCK_JS, 'BTW_NEVER_SOLID.has(type)'), 1);
});
