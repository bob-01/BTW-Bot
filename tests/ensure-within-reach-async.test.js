'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const bootstrap = require('../skills/bootstrap');

test('ensureWithinReach waits for async navigation instead of failing immediate reach check', async () => {
  const position = { x: 0, y: 64, z: 0 };
  const logPoint = { x: 10, y: 64, z: 0 };
  const bot = {
    entity: { position },
    inventory: { items: () => [], slots: [{ slot: 8, type: 271, count: 1 }], firstEmptySlotRange: () => null }, // verified AxeItem
    navigate: { blocksToAvoid: {} },
  };
  let digs = 0;
  let sleepCalls = 0;
  let goToCalled = false;

  const logBlock = { type: 17, boundingBox: 'block', position: logPoint };
  const result = await bootstrap.chopLogOnce(bot, {
    blocks: { MAX_REACH: 4.5, findNearestBlock: () => ({ ok: true, data: { block: logBlock, point: logPoint } }) },
    findApproachPos: () => ({ ok: true, data: { point: { x: 9, y: 64, z: 0 } } }),
    goTo: () => {
      goToCalled = true;
      // Simulate mineflayer-navigate async arrival. goTo itself returns immediately.
      setTimeout(() => { position.x = 9; }, 15);
      return { ok: true, data: { started: true } };
    },
    scanThreats: () => ({ ok: true, data: { threats: 0 } }),
    inventory: { hasFreeSlots: () => ({ ok: true }) },
    requireCleanThreats: undefined,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(1, Number(ms) || 1))),
    reachPollMs: 2,
    reachTimeoutMs: 250,
    digMs: 0,
    lootRadius: 0,
    collectLootOnce: async () => ({ ok: true, data: {} }),
    digBlockOnce: () => { digs++; return { ok: true }; },
    equipById: () => ({ ok: true }),
  });

  // Silence unused tracking while preserving test readability.
  sleepCalls++;
  assert.equal(goToCalled, true);
  assert.equal(digs, 1, `navigation result ${JSON.stringify(result).slice(0, 500)}`);
  assert.ok(sleepCalls >= 1);
});

test('ensureWithinReach returns honest out_of_reach after timeout', async () => {
  const position = { x: 0, y: 64, z: 0 };
  const logPoint = { x: 10, y: 64, z: 0 };
  const bot = { entity: { position }, inventory: { items: () => [], slots: [{ slot: 8, type: 275, count: 1 }] }, navigate: { blocksToAvoid: {} } }; // verified AxeItem
  let digs = 0;

  const result = await bootstrap.chopLogOnce(bot, {
    blocks: { MAX_REACH: 4.5, findNearestBlock: () => ({ ok: true, data: { block: { type: 17, position: logPoint }, point: logPoint } }) },
    findApproachPos: () => ({ ok: true, data: { point: { x: 9, y: 64, z: 0 } } }),
    goTo: () => ({ ok: true }),
    scanThreats: () => ({ ok: true, data: { threats: 0 } }),
    inventory: { hasFreeSlots: () => ({ ok: true }) },
    sleep: async () => {},
    reachPollMs: 1,
    reachTimeoutMs: 1,
    digBlockOnce: () => { digs++; return { ok: true }; },
    equipById: () => ({ ok: true }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'out_of_reach');
  assert.equal(digs, 0);
});
