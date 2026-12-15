'use strict';

// Rule 3 корректирующего клика — поведенчески (plan C, E3, E4).
// createDoorTransit чистая логика; депо мокаем, реальные вызовы doorClick
// считаем через мок. index.js не поднимаем (он стартует бота при require).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('vec3');
const { createDoorTransit } = require('../door-controller');

const DOOR = { position: new Vec3(706, 65, -2648) };
const HOME = new Vec3(704, 65, -2651);

function trenchBot(position) {
  return {
    entity: { position: position.clone(), onGround: true, yaw: 0 },
    lookAt() {},
    setControlState() {},
    clearControlStates() {},
    navigate: { stop() {} },
    blockAt(p) {
      if (p.x === 705 || p.x === 707) return { type: 1, boundingBox: 'block' };
      if (p.x === 706 && p.z >= -2649 && p.z <= -2645) return { type: 0, boundingBox: 'empty' };
      return { type: 1, boundingBox: 'block' };
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r));
};

function makeDeps(overrides) {
  const bot = trenchBot(HOME);
  let assumedOpen = false;
  const clicks = [];
  const logs = [];
  let correctiveDoneCalls = 0;
  let markPendingCalls = 0;
  let failedCalls = 0;
  const doorClick = async (intent) => {
    const now = Date.now();
    // анти-дребезг мока: повторный тот же интент в течение 1500 мс не шлём
    if (doorClick._lastAt > 0 && now - doorClick._lastAt < 1500) return false;
    doorClick._lastAt = now;
    clicks.push(intent);
    if (intent === 'open') assumedOpen = true; // инверсия трекера при отправке
    return null;
  };
  doorClick._lastAt = 0;
  const deps = Object.assign({
    bot,
    log: (m) => logs.push(m),
    sleep: async () => {},
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    navigateToOriginal: (pt, params) => {
      bot.entity.position = pt.clone();
      params.onArrived();
    },
    stop: () => {},
    clearControls: () => {},
    setActive: () => {},
    setCrossed: () => {},
    setEntering: () => {},
    ensureDoorOpen: async () => {},
    ensureDoorClosed: async () => {},
    doorClick,
    rememberOpenMeta: () => {},
    closeDoorWhenClear: async () => {},
    markDoorClosePending: () => { markPendingCalls++; },
    onFailed: () => { failedCalls++; },
    drive: (pt, ms, cb) => { if (typeof cb === 'function') cb(); },
    alignAxis: async () => true,
    lookAt: () => {},
    jumpPulse: () => {},
    stepBack: () => {},
    isDoorAlreadyOpen: () => false,
    isDoorAssumedOpen: () => assumedOpen,
    onCorrectiveClickDone: () => { correctiveDoneCalls++; },
  }, overrides || {});
  return { deps, bot, clicks, logs, assumed: () => assumedOpen,
    correctiveDoneCalls: () => correctiveDoneCalls,
    markPendingCalls: () => markPendingCalls,
    failedCalls: () => failedCalls };
};

test('Rule 3: assumed=true (дверь открыта нами) → корректирующий клик ЗАПРЕЩЁН, activateBlock 1 раз (ранний)', async () => {
  const { deps, clicks, logs } = makeDeps({
    isDoorAlreadyOpen: () => false, // ранний doorClick сработает
  });
  let done = false;
  createDoorTransit(deps)(new Vec3(HOME.x, HOME.y, HOME.z), () => { done = true; });
  await flush();
  const joined = logs.join(' | ');
  assert.equal(clicks.length, 1, 'должен быть только ранний клик открытия, корректирующего нет');
  assert.equal(clicks[0], 'open');
  assert.ok(joined.includes('запрещён'), 'в логе должен быть отказ корректирующего клика: ' + joined);
});

test('Rule 3: assumed=false, сдвиг<0.15 → ровно 1 корректирующий клик, onCorrectiveClickDone без повторной инверсии (E4)', async () => {
  const { deps, clicks, logs, correctiveDoneCalls } = makeDeps({
    isDoorAlreadyOpen: () => true, // ранний клик заблокирован, assumed=false
  });
  let done = false;
  createDoorTransit(deps)(new Vec3(HOME.x, HOME.y, HOME.z), () => { done = true; });
  await flush();
  const joined = logs.join(' | ');
  assert.equal(clicks.length, 1, 'должен быть ровно один корректирующий клик открытия: ' + JSON.stringify(clicks));
  assert.equal(clicks[0], 'open');
  assert.equal(correctiveDoneCalls(), 1, 'onCorrectiveClickDone вызван ровно один раз');
  assert.ok(!joined.includes('запрещён'), 'корректирующий клик не должен быть запрещён: ' + joined);
});
