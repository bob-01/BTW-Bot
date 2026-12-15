'use strict';

// !slot must never pass >=9 to mineflayer setQuickBarSlot (asserts 0..8).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const inventory = require('../skills/inventory');

test('quickBarIndex: hotbar 36-44 maps to 0-8; 0-8 accepted; others rejected', () => {
  for (let i = 0; i <= 8; i++) {
    assert.equal(inventory.quickBarIndex(36 + i), i, `36+${i}`);
    assert.equal(inventory.quickBarIndex(i), i, `index ${i}`);
  }
  for (const bad of [9, 35, 45, 100, -1, NaN, null, undefined, 'x']) {
    assert.equal(inventory.quickBarIndex(bad), null, String(bad));
  }
});

test('!slot handler only calls setQuickBarSlot with the validated 0-8 index', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const block = src.slice(src.indexOf("else if (cmd.startsWith('!slot '))"), src.indexOf("else if (cmd === '!airquiet')"));
  assert.ok(block.includes('skillInventory.quickBarIndex('), 'uses the pure mapping');
  assert.ok(block.includes('bot.setQuickBarSlot(index)'), 'passes the validated index');
  assert.ok(!block.includes('bot.setQuickBarSlot(n)'), 'never passes the raw slot');
  assert.ok(!/setQuickBarSlot\((?!index\))/.test(block), 'no other argument reaches setQuickBarSlot');
  assert.ok(block.includes('отклонён'), 'invalid slot is rejected with a chat answer');
});
