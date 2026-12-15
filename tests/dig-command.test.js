'use strict';

// !dig x y z - manual escape command (break one exact block). index.js is a
// side-effect monolith (not requireable offline), so the contract is pinned by
// source ordering/structure.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('!dig: exact Vec3 block, digBlockFull once, bounded timeout, honest messages, no raw writes', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const start = src.indexOf("cmd === '!dig'");
  assert.ok(start >= 0, '!dig handler present');
  const block = src.slice(start, src.indexOf("cmd.startsWith('!slot ')", start));

  assert.ok(/new Vec3\(Number\(m\[1\]\), Number\(m\[2\]\), Number\(m\[3\]\)\)/.test(block), 'parses x y z into Vec3');
  assert.ok(block.includes('bot.blockAt(point)'), 'reads the exact block');
  assert.equal(block.split('skillBlocks.digBlockFull(').length - 1, 1, 'digBlockFull called exactly once');
  assert.ok(block.includes('skillBlocks.MAX_REACH'), 'reach check uses the shared MAX_REACH');
  assert.ok(block.includes('dig_timeout'), 'bounded timeout reason');
  assert.ok(block.includes('15000'), 'timeout is 15 s');
  assert.ok(block.includes('не найден'), 'block missing -> honest message');
  assert.ok(block.includes('слишком далеко'), 'out of reach -> honest message');
  assert.ok(block.includes('beforeInfo') && block.includes('afterInfo'), 'logs block type:metadata before/after');
  assert.ok(!/bot\.writeRaw|writeRaw\s*\(/.test(block), 'no raw writes');
  assert.ok(!/client\.write\(/.test(block), 'no new packet schemas');
});
