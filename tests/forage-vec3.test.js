'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const forage = require('../skills/forage');

test('forage.collectLootOnce converts plain floorPoint output to Vec3 before navigateTo', async () => {
  const bot = {
    entity: { id: 999, position: { x: 0, y: 64, z: 0 } },
    entities: {
      1: { id: 1, objectType: 'itemStack', position: { x: 1.5, y: 64.2, z: 1.5 } },
    },
  };
  let navPoint = null;
  let called = false;

  const result = await forage.collectLootOnce(bot, 4, {
    center: bot.entity.position,
    navigateToOriginal: (end) => {
      called = true;
      navPoint = end;
      assert.equal(typeof end.floored, 'function', 'mineflayer-navigate requires Vec3.floored');
      return { ok: true };
    },
    waitFor: async () => true,
    isPickedUp: () => true,
  });

  assert.equal(called, true);
  assert.equal(result.ok, true);
  assert.deepEqual({ x: navPoint.x, y: navPoint.y, z: navPoint.z }, { x: 1, y: 64, z: 1 });
  assert.deepEqual(navPoint.floored().x, 1);
});
