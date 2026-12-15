'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Vec3 = require('vec3').Vec3;
const { findDryShore, attemptJumpOutOfWater } = require('../skills/movement');

test('findDryShore: находит берег в r=1', () => {
  const bot = {
    entity: { position: new Vec3(0.5, 64.2, 0.5) },
    blockAt(pos) {
      const x = pos.x, y = pos.y, z = pos.z;
      // shore candidate at (1,64,0): below (1,63) solid, feet (1,64) air, head (1,65) air
      if (x === 1 && y === 63 && z === 0) return { type: 1, boundingBox: 'block' };
      if (x === 1 && y === 64 && z === 0) return { type: 0, boundingBox: 'empty' };
      if (x === 1 && y === 65 && z === 0) return { type: 0, boundingBox: 'empty' };
      // everything else: water below-ish not needed; make others air but below not solid -> bad
      return { type: 0, boundingBox: 'empty' };
    }
  };
  const res = findDryShore(bot);
  assert.equal(res.ok, true);
  assert.ok(res.data && res.data.point);
  assert.equal(Math.floor(res.data.point.x), 1);
  assert.equal(Math.floor(res.data.point.z), 0);
  assert.equal(res.data.point.y, 64);
});

test('findDryShore: не найдено когда вокруг вода/пусто', () => {
  const bot = {
    entity: { position: new Vec3(0.5, 64.2, 0.5) },
    blockAt(pos) {
      // all water
      return { type: 8, boundingBox: 'fluid' };
    }
  };
  const res = findDryShore(bot);
  assert.equal(res.ok, false);
});

test('findDryShore: отвергает воду/лаву в ногах или голове и твёрдый блок в ногах/голове', () => {
  const bot = {
    entity: { position: new Vec3(0.5, 64.2, 0.5) },
    blockAt(pos) {
      const x = pos.x, y = pos.y, z = pos.z;
      // candidate (1,64,0): below ok
      if (x === 1 && y === 63 && z === 0) return { type: 1, boundingBox: 'block' };
      // feet is water -> reject
      if (x === 1 && y === 64 && z === 0) return { type: 8, boundingBox: 'fluid' };
      if (x === 1 && y === 65 && z === 0) return { type: 0, boundingBox: 'empty' };
      return { type: 0, boundingBox: 'empty' };
    }
  };
  const res = findDryShore(bot);
  assert.equal(res.ok, false);
});

test('findDryShore: выбирает ближайший по XZ', () => {
  const bot = {
    entity: { position: new Vec3(0.5, 64.2, 0.5) },
    blockAt(pos) {
      const x = pos.x, y = pos.y, z = pos.z;
      // r=2 gives (2,0): closer in our ring check? distances: r=1 cells dist 1, r=2 dist 2
      if (x === 2 && y === 63 && z === 0) return { type: 1, boundingBox: 'block' };
      if (x === 2 && y === 64 && z === 0) return { type: 0, boundingBox: 'empty' };
      if (x === 2 && y === 65 && z === 0) return { type: 0, boundingBox: 'empty' };
      // also make ( -1,0 ) available at r=1
      if (x === -1 && y === 63 && z === 0) return { type: 1, boundingBox: 'block' };
      if (x === -1 && y === 64 && z === 0) return { type: 0, boundingBox: 'empty' };
      if (x === -1 && y === 65 && z === 0) return { type: 0, boundingBox: 'empty' };
      return { type: 0, boundingBox: 'empty' };
    }
  };
  const res = findDryShore(bot);
  assert.equal(res.ok, true);
  // closest by XZ among candidates: (-1,0) dist 1, (2,0) dist 2 => (-1,0)
  assert.equal(Math.floor(res.data.point.x), -1);
  assert.equal(Math.floor(res.data.point.z), 0);
});

test('attemptJumpOutOfWater: успех на N-й проверке, финальные вызовы', async () => {
  const calls = [];
  let tick = 0;
  const bot = {
    entity: {
      position: new Vec3(0.5, 64.2, 0.5),
      onGround: false,
    },
    setControlState(k, v) { calls.push(['set', k, v]); },
    blockAt(pos) {
      // feet at (0,64,0) initially water, then after some ticks becomes air+onGround
      const x = pos.x, y = pos.y, z = pos.z;
      if (x === 0 && y === 64 && z === 0) {
        // after 2 polls (tick >=2) say dry
        return { type: tick >= 2 ? 0 : 8, boundingBox: tick >= 2 ? 'empty' : 'fluid' };
      }
      if (y === 63 && x === 0 && z === 0) return { type: 1, boundingBox: 'block' };
      return { type: 0, boundingBox: 'empty' };
    }
  };
  // simulate: each sleep advances tick and sets onGround when dry
  const sleep = async (ms) => {
    tick++;
    if (tick >= 2) bot.entity.onGround = true;
  };
  const res = await attemptJumpOutOfWater(bot, { sleep, maxAttempts: 3, attemptMs: 1500, pollMs: 150, pauseMs: 10, finalForwardMs: 10 });
  assert.equal(res.ok, true);
  // should have set jump true/false and forward true/false sequence including final
  assert.ok(calls.some(c => c[0] === 'set' && c[1] === 'jump' && c[2] === true));
  assert.ok(calls.some(c => c[0] === 'set' && c[1] === 'jump' && c[2] === false));
  assert.ok(calls.some(c => c[0] === 'set' && c[1] === 'forward' && c[2] === true));
  assert.ok(calls.some(c => c[0] === 'set' && c[1] === 'forward' && c[2] === false));
});

test('attemptJumpOutOfWater: shoreCenter null + navTarget задаёт lookAt к navTarget', async () => {
  const calls = [];
  const looks = [];
  let tick = 0;
  const bot = {
    entity: {
      position: new Vec3(0.5, 64.2, 0.5),
      yaw: 0,
      onGround: false,
    },
    setControlState(k, v) { calls.push(['set', k, v]); },
    lookAt(target, force) { looks.push({ target, force }); },
    blockAt(pos) {
      const x = pos.x, y = pos.y, z = pos.z;
      if (x === 0 && y === 64 && z === 0) {
        return { type: tick >= 1 ? 0 : 8, boundingBox: tick >= 1 ? 'empty' : 'fluid' };
      }
      if (y === 63 && x === 0 && z === 0) return { type: 1, boundingBox: 'block' };
      return { type: 0, boundingBox: 'empty' };
    }
  };
  const sleep = async (ms) => {
    tick++;
    if (tick >= 1) bot.entity.onGround = true;
  };
  const navTarget = new Vec3(5, 64, 5);
  const res = await attemptJumpOutOfWater(bot, { sleep, maxAttempts: 1, attemptMs: 1500, pollMs: 50, pauseMs: 10, finalForwardMs: 10, shoreCenter: null, navTarget });
  assert.equal(res.ok, true);
  assert.ok(looks.length > 0, 'lookAt should be called when navTarget provided and shoreCenter null');
  // Look should be toward navTarget with y+0.8
  const lastLook = looks[looks.length - 1];
  assert.equal(lastLook.target.x, navTarget.x);
  assert.equal(lastLook.target.y, navTarget.y + 0.8);
  assert.equal(lastLook.target.z, navTarget.z);
});
