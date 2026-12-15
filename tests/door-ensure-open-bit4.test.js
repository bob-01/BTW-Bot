'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

function isDoorLowerOpen(meta) {
  return meta != null && (meta & 0x04) !== 0;
}

test('door bit4: open when (meta & 0x04) !== 0, closed otherwise', () => {
  assert.equal(isDoorLowerOpen(0x04), true);
  assert.equal(isDoorLowerOpen(0x05), true);
  assert.equal(isDoorLowerOpen(0x0C), true);
  assert.equal(isDoorLowerOpen(0x00), false);
  assert.equal(isDoorLowerOpen(0x01), false);
  assert.equal(isDoorLowerOpen(0x08), false);
  assert.equal(isDoorLowerOpen(null), false);
  assert.equal(isDoorLowerOpen(undefined), false);
});

test('door ensureOpen contract: no click if already open by bit4', () => {
  const lowerMetaOpen = 0x04;
  const shouldClick = !isDoorLowerOpen(lowerMetaOpen);
  assert.equal(shouldClick, false);
  const lowerMetaClosed = 0x00;
  const shouldClick2 = !isDoorLowerOpen(lowerMetaClosed);
  assert.equal(shouldClick2, true);
});
