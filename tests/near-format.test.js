'use strict';

// !near survey format: #id(name) xCount bbox=<boundingBox> h=<height>.
// index.js is a side-effect monolith (not requireable offline): source contract.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('!near prints bbox/height per type and preserves counts', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const start = src.indexOf("cmd === '!near'");
  assert.ok(start >= 0, '!near handler present');
  const block = src.slice(start, src.indexOf("cmd === '!door'", start));

  // A sample block is kept per counted type (needed for bbox/height).
  assert.match(block, /samples\[b\.type\] = b/);
  // Counts are preserved and the diagnostic fields are printed.
  assert.match(block, /counts\[b\.type\] = \(counts\[b\.type\] \|\| 0\) \+ 1/);
  assert.match(block, /x\$\{c\}/);
  assert.ok(block.includes('bbox='));
  assert.ok(block.includes('h='));
  assert.match(block, /#\$\{id\}\(\$\{blockName\(Number\(id\)\)\}\)/);
});
