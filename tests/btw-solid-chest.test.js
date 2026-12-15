'use strict';

// BTW blocks missing from mineflayer's vanilla table look like air. Chest
// #1035 and workbench #1034 are verified SOLID (non-hazard): mark boundingBox
// only, never hide the block, so container discovery by type keeps working.
// Door #1036 is handled specially and must NOT be marked here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const INDEX = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

test('chest #1035, workbench #1034 and sparse grass #1163 are marked solid; door #1036 is not', () => {
  const start = INDEX.indexOf('const BTW_SOLID_HAZARDS = new Set([');
  assert.ok(start >= 0);
  const setSrc = INDEX.slice(start, INDEX.indexOf(']);', start));
  assert.match(setSrc, /\b1035\b/); // chest
  assert.match(setSrc, /\b1034\b/); // workbench
  assert.match(setSrc, /\b1163\b/); // Sparse Loose Grass Block (FallingFullBlock)
  assert.doesNotMatch(setSrc, /\b1036\b/); // door handled specially
});

test('solid marking only sets boundingBox: the chest stays discoverable by type', () => {
  const start = INDEX.indexOf('bot.blockAt = (point) => {');
  assert.ok(start >= 0);
  const wrapper = INDEX.slice(start, INDEX.indexOf('};', start) + 2);
  assert.match(wrapper, /block\.boundingBox = 'block'/);
  assert.match(wrapper, /return block;/); // same block/type reaches callers (!open, !containers)
  assert.ok(!/delete\s+block|block\s*=\s*null|block\.type\s*=/.test(wrapper), 'must not hide or retype the chest');
});
