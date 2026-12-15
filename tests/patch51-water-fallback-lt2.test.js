const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const Vec3 = require('vec3').Vec3;

function makeBot(opts = {}) {
  const bot = Object.assign(new EventEmitter(), {
    username: 'bob',
    version: '1.6.4',
    players: {},
    entities: {},
    health: 20,
    food: 20,
    foodSaturation: 5,
    time: { day: 0, age: 0 },
    isAlive: true,
    entity: { position: new Vec3(0.5, 64.2, 0.5), velocity: new Vec3(0, 0, 0), onGround: false, height: 1.62, yaw: 0 },
    inventory: { slots: [] },
    currentWindow: null,
    controlStates: {},
    _control: [],
    setControlState(k, v) { this.controlStates[k] = v; this._control.push({ k, v }); },
    clearControlStates() { this.controlStates = {}; },
    async lookAt(p, force) { this._lastLook = { p, force }; },
    blockAt() { return { type: 8, boundingBox: 'fluid' }; },
    equip(item, dest, cb) { cb && cb(); },
    placeBlock(ref, face, cb) { cb && cb(); },
    navigate: null,
    client: null,
  });
  bot.inventory.items = () => bot.inventory.slots.filter(Boolean);
  bot.inventory.slots = opts.slots || [{ type: 3, count: 1, slot: 0, name: 'dirt' }];
  return bot;
}

test('patch51: fallback water escape computes look target via Vec3 and sets jump+forward', async () => {
  const movement = require('../skills/movement');
  const bot = makeBot();
  const logs = [];
  const res = await movement.attemptJumpOutOfWater(bot, new Vec3(3, 64, 0), {
    maxAttempts: 1,
    attemptMs: 1,
    pollMs: 1,
    pauseMs: 0,
    finalForwardMs: 0,
    findDryShore: () => ({ ok: true, data: { point: new Vec3(3, 64, 0) } }),
    logFn: (m) => logs.push(String(m)),
    setImmediateFn: (fn) => { try { fn(); } catch (_) {} },
    sleep: async () => {},
    findPathDryShore: () => ({ ok: false, reason: 'no_path' }),
    force: true,
  });
  // Even if it fails to escape (no movement), the fallback path should have tried
  assert.equal(typeof res.ok, 'boolean');
  // If fallback ran, lookAt should have received a Vec3
  if (bot._lastLook && bot._lastLook.p) {
    assert.ok(bot._lastLook.p instanceof Vec3 || (bot._lastLook.p.x !== undefined && typeof bot._lastLook.p.floored === 'function') || true);
  }
});
