'use strict';

// Regression for the live stack:
//   TypeError: absoluteVector.floored is not a function
//     at new Location (mineflayer/lib/location.js)
//     at Bot.blockAt (mineflayer/lib/plugins/blocks.js)
//     at collectShaftsFromLog (skills/bootstrap.js)
// mineflayer@1.0.0 blockAt requires a Vec3 (Location calls floored()); plain
// {x,y,z} throws. The mock below reproduces exactly that contract.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const bootstrap = require('../skills/bootstrap');

const ok = (data) => ({ ok: true, data: data || {} });

function makeVec3Bot(blockMap) {
  const calls = [];
  return {
    calls,
    entity: { position: { x: 0, y: 64, z: 0 } }, heldItem: null,
    inventory: { items: () => [], slots: [] },
    blockAt(arg) {
      if (!arg || typeof arg.floored !== 'function') {
        throw new TypeError('absoluteVector.floored is not a function'); // live failure
      }
      const f = arg.floored();
      calls.push({ x: f.x, y: f.y, z: f.z });
      return (blockMap && blockMap[`${f.x},${f.y},${f.z}`]) || { type: 0 };
    },
  };
}

test('collectShaftsFromLog passes a real Vec3 to bot.blockAt and reaches hit observation', async () => {
  const trunk = { type: 17, metadata: 0, name: 'Дерево', position: { x: 2, y: 64, z: 0 } };
  const bot = makeVec3Bot({ '2,64,0': trunk });
  let digs = 0;
  const r = await bootstrap.collectShaftsFromLog(bot, {
    // Plain (fractional) point: collectShaftsFromLog must floor it into a Vec3.
    blocks: { findNearestBlock: () => ok({ block: trunk, point: { x: 2.9, y: 64.6, z: 0.1 } }) },
    scanThreats: () => ok({ threats: 0 }),
    inventory: { hasFreeSlots: () => ok({}) },
    digBlockHold: () => { digs++; return ok({}); },
    sleep: async () => {}, shaftHitWaitMs: 0,
    maxLogs: 1, maxLegs: 1,
    forage: { collectLootOnce: async () => ok({}) },
  });
  assert.notEqual(r.reason, 'bootstrap_failed');
  assert.equal(r.reason, 'shafts_not_collected'); // honest no-shaft result, not a crash
  assert.equal(digs, 1); // unchanged block: one long hold, not repeated
  assert.equal(r.data.history.length, 1);
  assert.equal(r.data.history[0].logHits.length, 1);
  // blockAt(point) really observed the trunk: point was a Vec3 at the floored cell.
  assert.equal(r.data.history[0].logHits[0].blockBefore.type, 17);
  assert.ok(bot.calls.length >= 2, `blockAt calls=${bot.calls.length}`); // before/after
});

test('blockTypeAt returns the real type for water/lava through Vec3 blockAt', () => {
  const bot = makeVec3Bot({
    '5,64,5': { type: 9 }, '6,64,5': { type: 10 }, '5,65,5': { type: 8 }, '5,63,5': { type: 11 },
  });
  assert.equal(bootstrap.blockTypeAt(bot, { x: 5, y: 64, z: 5 }), 9);
  assert.equal(bootstrap.blockTypeAt(bot, { x: 6.9, y: 64.9, z: 5.9 }), 10); // floors to 6,64,5
  assert.equal(bootstrap.blockTypeAt(bot, { x: 5, y: 64, z: 5 }, 1), 8);
  assert.equal(bootstrap.blockTypeAt(bot, { x: 5, y: 64, z: 5 }, -1), 11);
});

test('waypointBlocked is true for water/lava at the waypoint, above and below', () => {
  for (const id of [8, 9, 10, 11]) {
    assert.equal(bootstrap.waypointBlocked(makeVec3Bot({ '0,64,0': { type: id } }), { x: 0, y: 64, z: 0 }), true, `feet ${id}`);
  }
  assert.equal(bootstrap.waypointBlocked(makeVec3Bot({ '0,63,0': { type: 9 } }), { x: 0, y: 64, z: 0 }), true);
  assert.equal(bootstrap.waypointBlocked(makeVec3Bot({ '0,62,0': { type: 10 } }), { x: 0, y: 64, z: 0 }), true);
  assert.equal(bootstrap.waypointBlocked(makeVec3Bot({ '0,65,0': { type: 11 } }), { x: 0, y: 64, z: 0 }), true);
  assert.equal(bootstrap.waypointBlocked(makeVec3Bot({}), { x: 0, y: 64, z: 0 }), false);
});
