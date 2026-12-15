'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Vec3 = require('vec3').Vec3;
const { findDryShore } = require('../skills/movement.js');

const PX = 0;
const PY = 62;
const PZ = 0;
const FX = 1;
const FZ = 0;
const SHORE_PY = PY + 1;

const key = (x, y, z) => `${x},${y},${z}`;
const block = (type, boundingBox) => ({ type, boundingBox });
const EMPTY = () => block(0, 'empty');

function makeBot(entries) {
  const cells = new Map();
  for (const [x, y, z, value] of entries || []) cells.set(key(x, y, z), value);
  return {
    entity: { position: new Vec3(0.5, PY, 0.5) },
    blockAt(pos) {
      return cells.get(key(pos.x, pos.y, pos.z)) || EMPTY();
    },
  };
}

function shorePyPlusOneBot(shoreTopType = 0) {
  return makeBot([
    [0, PY, 0, block(9, 'empty')],
    [1, PY, 0, block(12, 'block')],
    [1, SHORE_PY, 0, block(shoreTopType, 'empty')],
    [1, SHORE_PY + 1, 0, block(0, 'empty')],
  ]);
}

function assertPatch47ShorePoint(res) {
  assert.equal(res.ok, true, res.reason);
  assert.ok(res.data, 'result.data');
  assert.ok(res.data.point instanceof Vec3, 'point must be Vec3');
  assert.equal(res.data.point.x, FX + 0.5);
  assert.equal(res.data.point.y, SHORE_PY);
  assert.equal(res.data.point.z, FZ + 0.5);
  assert.equal(res.data.fx, FX);
  assert.equal(res.data.fz, FZ);
  assert.equal(res.data.py, PY);
}

test('patch47 findDryShore: shorePy=py+1 accepts type=0 shore top; Vec3 point.y=shorePy; output fields kept', () => {
  const res = findDryShore(shorePyPlusOneBot(0));
  assertPatch47ShorePoint(res);
  assert.equal(res.reason, undefined);
});

test('patch47 findDryShore: key geometry accepts type=1057 on shore top when boundingBox=empty', () => {
  const res = findDryShore(shorePyPlusOneBot(1057));
  assertPatch47ShorePoint(res);
});

test('patch47 findDryShore: #1057 / #1033 on shore top accepted if boundingBox=empty', () => {
  for (const shoreTopType of [1057, 1033]) {
    const res = findDryShore(shorePyPlusOneBot(shoreTopType));
    assertPatch47ShorePoint(res);
  }
});

test('patch47 findDryShore: shorePy=py wins if both py and py+1', () => {
  // A cell can produce both shorePy=py and shorePy=py+1 if its contents change
  // between the two checks. With identical keys, numeric shorePy tiebreak picks py.
  const cells = new Map([
    [key(1, PY - 1, 0), block(1, 'block')],
    [key(1, PY + 1, 0), EMPTY()],
    [key(1, PY + 2, 0), EMPTY()],
    [key(1, PY, 0), EMPTY()],
  ]);
  const targetKey = key(1, PY, 0);
  let targetReads = 0;
  const bot = {
    entity: { position: new Vec3(PX + 0.5, PY, PZ + 0.5) },
    blockAt(pos) {
      const k = key(pos.x, pos.y, pos.z);
      if (k === targetKey) {
        targetReads++;
        return targetReads === 1 ? EMPTY() : block(12, 'block');
      }
      return cells.get(k) || EMPTY();
    },
  };
  const res = findDryShore(bot);
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.data.point.y, PY);
  assert.equal(res.data.point.x, 1.5);
  assert.equal(res.data.point.z, 0.5);
  assert.equal(res.data.fx, 1);
  assert.equal(res.data.fz, 0);
});

test('patch47 findDryShore: existing shorePy=py ordering unchanged (dist/fx/fz)', () => {
  const bot = makeBot([
    [1, PY - 1, 0, block(1, 'block')],
    [1, PY, 0, EMPTY()],
    [1, PY + 1, 0, EMPTY()],
    [-1, PY - 1, 0, block(1, 'block')],
    [-1, PY, 0, EMPTY()],
    [-1, PY + 1, 0, EMPTY()],
    [2, PY - 1, 0, block(1, 'block')],
    [2, PY, 0, EMPTY()],
    [2, PY + 1, 0, EMPTY()],
  ]);
  const res = findDryShore(bot);
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.data.point.y, PY);
  assert.equal(res.data.fx, -1);
  assert.equal(res.data.fz, 0);
});

test('patch47 findDryShore: head block rejects', () => {
  const bot = makeBot([
    [1, PY, 0, block(12, 'block')],
    [1, PY + 1, 0, EMPTY()],
    [1, PY + 2, 0, block(1, 'block')],
  ]);
  const res = findDryShore(bot);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'no_dry_shore');
});

test('patch47 findDryShore: feet block rejects', () => {
  const bot = makeBot([
    [1, PY, 0, block(12, 'block')],
    [1, PY + 1, 0, block(1, 'block')],
    [1, PY + 2, 0, EMPTY()],
  ]);
  const res = findDryShore(bot);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'no_dry_shore');
});

test('patch47 findDryShore: head block rejects at shorePy=py', () => {
  const bot = makeBot([
    [1, PY - 1, 0, block(1, 'block')],
    [1, PY, 0, EMPTY()],
    [1, PY + 1, 0, block(1, 'block')],
  ]);
  const res = findDryShore(bot);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'no_dry_shore');
});

test('patch47 findDryShore: feet block rejects at shorePy=py', () => {
  const bot = makeBot([
    [1, PY - 1, 0, block(1, 'block')],
    [1, PY, 0, block(1, 'block')],
    [1, PY + 2, 0, block(1, 'block')], // prevent shorePy=py+1 rescue; head checks still reject
  ]);
  const res = findDryShore(bot);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'no_dry_shore');
});

test('patch47 findDryShore: below accepted types #12/#1/#3/#4/#2 if boundingBox=block', () => {
  for (const belowType of [12, 1, 3, 4, 2]) {
    const bot = makeBot([
      [1, PY, 0, block(belowType, 'block')],
      [1, PY + 1, 0, EMPTY()],
      [1, PY + 2, 0, EMPTY()],
    ]);
    const res = findDryShore(bot);
    assert.equal(res.ok, true, `below type ${belowType}: ${res.reason}`);
    assert.equal(res.data.point.y, SHORE_PY);
    assert.equal(res.data.point.x, 1.5);
    assert.equal(res.data.point.z, 0.5);
    assert.equal(res.data.fx, 1);
    assert.equal(res.data.fz, 0);
  }
});

test('patch47 findDryShore: below rejected types #0/#8/#9/#10/#11/#1057/#1033 if boundingBox=empty', () => {
  for (const belowType of [0, 8, 9, 10, 11, 1057, 1033]) {
    const bot = makeBot([
      [1, PY, 0, block(belowType, 'empty')],
      [1, PY + 1, 0, EMPTY()],
      [1, PY + 2, 0, EMPTY()],
    ]);
    const res = findDryShore(bot);
    assert.equal(res.ok, false, `below type ${belowType}`);
    assert.equal(res.reason, 'no_dry_shore');
  }
});

test('patch47 findDryShore: scan r=1..4 ring unchanged for shorePy=py+1; no dy=-1', () => {
  const atR4 = makeBot([
    [4, PY, 0, block(12, 'block')],
    [4, PY + 1, 0, EMPTY()],
    [4, PY + 2, 0, EMPTY()],
  ]);
  const r4 = findDryShore(atR4);
  assert.equal(r4.ok, true, r4.reason);
  assert.equal(r4.data.point.y, SHORE_PY);
  assert.equal(r4.data.fx, 4);

  const atR5 = makeBot([
    [5, PY, 0, block(12, 'block')],
    [5, PY + 1, 0, EMPTY()],
    [5, PY + 2, 0, EMPTY()],
  ]);
  const r5 = findDryShore(atR5);
  assert.equal(r5.ok, false);
  assert.equal(r5.reason, 'no_dry_shore');

  // No extra shorePy=py-1 scan: support one cell lower does not create a candidate.
  const dyMinusOneProbe = makeBot([
    [1, PY - 2, 0, block(12, 'block')],
    [1, PY - 1, 0, EMPTY()],
    [1, PY, 0, EMPTY()],
    [1, PY + 1, 0, EMPTY()],
  ]);
  const dyRes = findDryShore(dyMinusOneProbe);
  assert.equal(dyRes.ok, false);
});

test('patch47 findDryShore: no_dry_shore preserved', () => {
  const res = findDryShore(makeBot([[0, PY, 0, block(9, 'empty')]]));
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'no_dry_shore');
  assert.equal(Object.prototype.hasOwnProperty.call(res, 'data'), true);
  assert.equal(res.data, undefined);
});

test('patch47 findDryShore: no_bot_or_position preserved', () => {
  const res = findDryShore(null);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'no_bot_or_position');
  assert.equal(Object.prototype.hasOwnProperty.call(res, 'reason'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(res, 'data'), true);
});
