const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Vec3 = require('vec3').Vec3;

test('patch50: tempSafePoint is Vec3 (source scan)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  assert.match(src, /const tempSafePoint = new Vec3\(/);
  assert.ok(!/const tempSafePoint = \{\s*x:\s*tempX/.test(src), 'no plain object tempSafePoint');
  assert.match(src, /startAuto\('shelter', tempSafePoint,/);
});

test('patch50: plain object is not a Vec3, Vec3 has floored', () => {
  const pPlain = { x: 1, y: 64, z: 1 };
  assert.equal(typeof pPlain.floored, 'undefined');
  const p = new Vec3(1, 64, 1);
  assert.equal(typeof p.floored, 'function');
});
