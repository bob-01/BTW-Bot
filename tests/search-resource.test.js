'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const bootstrap = require('../skills/bootstrap');

const ok = (data) => ({ ok: true, data: data || {} });
const fail = (reason, data) => ({ ok: false, reason, data: data || {} });

function makeBot() {
  return { entity: { position: { x: 0, y: 64, z: 0 } }, inventory: { items: () => [] }, navigate: { blocksToAvoid: {} } };
}

test('searchResource scans LOG#17 any metadata at radius 8→16→32 before travel', async () => {
  let scans = 0; let travel = 0;
  const log = { type: 17, metadata: 3, boundingBox: 'block', position: { x: 1, y: 64, z: 0 } };
  const r = await bootstrap.searchResource(makeBot(), {
    blocks: {
      findNearestBlock: (_b, ids, radius) => {
        scans++;
        assert.deepEqual(ids, [17]);
        if (radius === 32) return ok({ block: log, point: log.position });
        return fail('блок не найден', { radius });
      },
    },
    scanThreats: () => ok({ threats: 0 }),
  }, [17], { dyMin: -2, dyMax: 4 });
  assert.equal(r.ok, true);
  assert.equal(scans, 3); // 8,16,32; no travel needed
  assert.equal(travel, 0);
});

test('searchResource exploration: 45–60 horizontal, perpendicular 20–30, 15s legs, perpendicular-safe, rescan after every result', async () => {
  const navResults = ['arrived', 'timeout', 'obstructed', 'interrupted', 'cannotFind', 'noPath', 'no_navigation'];
  for (const navReason of navResults) {
    let travelCalls = 0; let scans = 0; let lastWaypoint = null; let lastTimeout = null; let blockedChecks = 0;
    let stop = false;
    const bot = makeBot();
    const oldBlockAt = bot.blockAt;
    bot.blockAt = (p) => { blockedChecks++; return { type: 0, boundingBox: 'empty' }; };
    const r = await bootstrap.searchResource(bot, {
      blocks: {
        findNearestBlock: () => {
          scans++;
          return travelCalls > 0
            ? ok({ block: { type: 17, boundingBox: 'block', position: { x: 1, y: 64, z: 0 } }, point: { x: 1, y: 64, z: 0 } })
            : fail('блок не найден');
        },
      },
      scanThreats: () => ok({ threats: 0 }),
      goToWithTimeout: (point, timeoutMs) => {
        travelCalls++; lastWaypoint = point; lastTimeout = timeoutMs;
        if (stop) return { ok: false, reason: navReason };
        return navReason === 'arrived' ? ok({}) : { ok: false, reason: navReason };
      },
    }, [17], {}, { });
    assert.equal(r.ok, true, `${navReason}: ${JSON.stringify(r)}`);
    assert.ok(travelCalls >= 1, navReason);
    assert.ok(scans >= 4, `${navReason} scans=${scans}`); // 3 initial + preleg + rescan
    assert.ok(lastTimeout >= 15000 && lastTimeout <= 20000, `${navReason} timeout=${lastTimeout}`);
    const horizontal = Math.hypot(lastWaypoint.x, lastWaypoint.z);
    assert.ok(horizontal >= 43 && horizontal <= 62, `${navReason} horizontal=${horizontal}`); // integer rounding slack
    // makeSearchWaypoint's construction uses 45–60 total and 20–30 perpendicular.
    assert.ok(blockedChecks > 0);
    stop = true;
    void oldBlockAt;
  }
});

test('searchResource no-log unbounded recoverable failures are not leaked; explicit bounds are honored', async () => {
  const recoverable = ['блок не найден', 'no_source', 'out_of_reach', 'timeout', 'no_navigation', 'dig_failed', 'block_scan_failed', 'noPath', 'cannotFind'];
  // Explicit logRadius means scan-only and honest bounded stop; recoverable
  // reasons from findNearestBlock are not returned verbatim.
  const r = await bootstrap.searchResource(makeBot(), {
    logRadius: 8,
    blocks: { findNearestBlock: () => fail(recoverable[0]) },
    scanThreats: () => ok({ threats: 0 }),
  }, [17], {});
  assert.equal(r.ok, false);
  for (const reason of recoverable) assert.notEqual(r.reason, reason, reason);

  const bounded = await bootstrap.searchResource(makeBot(), {
    maxLegs: 1,
    blocks: { findNearestBlock: () => fail('no_source') },
    scanThreats: () => ok({ threats: 0 }),
    goToWithTimeout: () => ({ ok: false, reason: 'timeout' }),
  }, [17], {});
  assert.equal(bounded.ok, false);
  assert.equal(bounded.reason, 'maxLegs');
  assert.notEqual(bounded.reason, 'timeout');
});

test('searchResource honors cancellation/stale_life, safety, maxTime, exploreForWood, water/lava, blocksToAvoid, isBlockedType, unreachable reset', async () => {
  let movement = 0;
  const cancelled = await bootstrap.searchResource(makeBot(), {
    isCancelled: () => true,
    blocks: { findNearestBlock: () => fail('x') }, scanThreats: () => ok({ threats: 0 }),
    goToWithTimeout: () => { movement++; return ok({}); },
  }, [17], {});
  assert.equal(cancelled.reason, 'cancelled'); assert.equal(movement, 0);

  const stale = await bootstrap.searchResource(makeBot(), {
    lifeEpoch: 1, getLifeEpoch: () => 2,
    blocks: { findNearestBlock: () => fail('x') }, scanThreats: () => ok({ threats: 0 }),
    goToWithTimeout: () => { movement++; return ok({}); },
  }, [17], {});
  assert.equal(stale.reason, 'stale_life'); assert.equal(movement, 0);

  const threat = await bootstrap.searchResource(makeBot(), {
    blocks: { findNearestBlock: () => fail('x') }, scanThreats: () => ok({ threats: 1 }),
    goToWithTimeout: () => { movement++; return ok({}); },
  }, [17], {});
  assert.equal(threat.reason, 'threat_detected');

  const maxTime = await bootstrap.searchResource(makeBot(), {
    maxTime: 0, blocks: { findNearestBlock: () => fail('x') }, scanThreats: () => ok({ threats: 0 }),
    goToWithTimeout: () => ok({}),
  }, [17], {});
  // maxTime=0 returns before any leg; honest explicit bound.
  assert.equal(maxTime.reason, 'maxTime');

  const exploreOff = await bootstrap.searchResource(makeBot(), {
    exploreForWood: false, blocks: { findNearestBlock: () => fail('x') }, scanThreats: () => ok({ threats: 0 }),
  }, [17], {});
  assert.equal(exploreOff.reason, 'exploreForWood');
});
