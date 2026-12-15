'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const Vec3 = require('vec3').Vec3;
const movement = require('../skills/movement');

function makeBot() {
  const navigate = new EventEmitter();
  navigate.stopReasons = [];
  navigate.stop = (reason) => { navigate.stopReasons.push(reason); navigate.emit('stop', reason); };
  navigate.to = () => {};
  return { entity: { position: new Vec3(0, 64, 0) }, navigate, clearControlStates() { this.cleared = (this.cleared || 0) + 1; } };
}

test('goToWithTimeout ignores launch stop(interrupted), requires actual stop(arrived), handles obstructed/interrupted/cannotFind/noPath/no_navigation', async () => {
  const bot = makeBot();
  const p = movement.goToWithTimeout(bot, new Vec3(1, 64, 0), 1000, {
    goTo: () => { bot.navigate.emit('stop', 'interrupted'); return { ok: true }; },
  });
  bot.navigate.emit('stop', 'arrived');
  const arrived = await p;
  assert.equal(arrived.ok, true);
  assert.equal(arrived.reason, undefined);

  for (const reason of ['obstructed', 'interrupted', 'cannotFind', 'noPath', 'no_navigation', 'timeout']) {
    const b = makeBot();
    const promise = movement.goToWithTimeout(b, new Vec3(1, 64, 0), 1000, { goTo: () => ({ ok: true }) });
    b.navigate.emit('stop', reason);
    b.navigate.emit('arrived'); // mineflayer-navigate emits arrived after ANY stop; don't trust it
    const result = await promise;
    assert.equal(result.ok, false, reason);
    assert.equal(result.reason, reason, reason);
  }
});

test('goToWithTimeout CANNOTFIND/noPath events, launch failure, timeout, cancellation, stale_life', async () => {
  for (const eventName of ['cannotFind', 'noPath', 'no_navigation']) {
    const b = makeBot();
    const p = movement.goToWithTimeout(b, new Vec3(1, 64, 0), 1000, { goTo: () => ({ ok: true }) });
    b.navigate.emit(eventName, []);
    const r = await p;
    assert.equal(r.ok, false); assert.equal(r.reason, eventName);
  }

  const launchFail = makeBot();
  const launchResult = await movement.goToWithTimeout(launchFail, new Vec3(1, 64, 0), 1000, { goTo: () => ({ ok: false, reason: 'no_navigation' }) });
  assert.equal(launchResult.reason, 'no_navigation');

  const timed = makeBot();
  const timedResult = await movement.goToWithTimeout(timed, new Vec3(1, 64, 0), 5, { goTo: () => ({ ok: true }) });
  assert.equal(timedResult.reason, 'timeout');
  assert.ok(timed.navigate.stopReasons.includes('timeout'));
  assert.ok(!timed.navigate.stopReasons.includes('interrupted')); // launch interrupted belongs to navigateTo, not this helper

  const cancelled = makeBot();
  let cancellation = false;
  const cancelledPromise = movement.goToWithTimeout(cancelled, new Vec3(1, 64, 0), 1000, {
    goTo: () => ({ ok: true }), isCancelled: () => cancellation,
  });
  cancellation = true;
  cancelled.navigate.emit('stop', 'arrived');
  const cancelledResult = await cancelledPromise;
  assert.equal(cancelledResult.reason, 'cancelled');

  const stale = makeBot();
  let epoch = 1;
  const stalePromise = movement.goToWithTimeout(stale, new Vec3(1, 64, 0), 1000, {
    goTo: () => ({ ok: true }), lifeEpoch: 1, getLifeEpoch: () => epoch,
  });
  epoch = 2;
  stale.navigate.emit('stop', 'arrived'); // spurious old-life arrived
  const staleResult = await stalePromise;
  assert.equal(staleResult.reason, 'stale_life');
});
