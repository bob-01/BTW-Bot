'use strict';

// index.js is a side-effect monolith (not requireable offline), so the !start
// overlap contract is pinned by source ordering.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('!start is non-overlapping: busy check precedes invalidateLife; active hold is not aborted', () => {
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const block = idx.slice(idx.indexOf("else if (cmd === '!start')"), idx.indexOf("else if (cmd === '!knit')"));
  const busyAt = block.indexOf('bootstrapActive');
  const invalidateAt = block.indexOf("invalidateLife('start')");
  assert.ok(busyAt >= 0, 'bootstrapActive check present in !start');
  assert.ok(invalidateAt > busyAt, 'busy check precedes invalidateLife (no stale_life abort of the active hold)');
  const beforeInvalidate = block.slice(0, invalidateAt);
  assert.ok(beforeInvalidate.includes('bootstrap_busy'));
  assert.ok(beforeInvalidate.includes('return'), 'early return skips stopAuto/clearResourceCaches');
  // runBootstrapOnce itself also refuses to start an overlapping run.
  assert.ok(idx.includes("if (bootstrapActive) return { ok: false, reason: 'bootstrap_active', data: { trigger } };"));
});
