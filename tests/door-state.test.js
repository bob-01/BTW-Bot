'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isOpenMeta, shouldObserveMeta, shouldReconcileStaleMeta, createDoorState, createClickGate, shouldSendIntent } = require('../skills/door-state');

test('door-state: isOpenMeta', () => {
  assert.equal(isOpenMeta(0x02), false);
  assert.equal(isOpenMeta(0x04), true);
  assert.equal(isOpenMeta(0x06), true);
  assert.equal(isOpenMeta(null), false);
});

test('door-state: createDoorState behavior', () => {
  const st = createDoorState();
  // isOpen(0x02)=false (meta says closed) and sets assumed=false
  assert.equal(st.isOpen(0x02), false);
  // afterClick('open') — stale meta 0x02 не переопределяет assumed=true
  st.afterClick('open');
  assert.equal(st.isOpen(0x02), true);
  // afterClick('close') — stale meta 0x04 не переопределяет assumed=false
  st.afterClick('close');
  assert.equal(st.isOpen(0x04), false);
  // observe(0x04) => assumed=true, isOpen(0x02) игнорирует stale meta
  st.observe(0x04);
  assert.equal(st.isOpen(0x02), true);
  // reset → assumed null, читает meta снова
  st.reset();
  assert.equal(st.assumed, null);
  assert.equal(st.isOpen(0x02), false);
  // afterClick('open'), meta null => assumed true
  st.afterClick('open');
  assert.equal(st.isOpen(2), true);
  // observe(2) => assumed=false
  st.observe(2);
  assert.equal(st.isOpen(2), false);
});

test('door-state: click gate and shouldSendIntent', () => {
  const gate = createClickGate(1500);
  gate.mark('open', 1000);
  assert.equal(gate.shouldSend('close', 1100), true);
  assert.equal(gate.shouldSend('open', 1200), false);
  assert.equal(shouldSendIntent('open', true), false);
  assert.equal(shouldSendIntent('close', true), true);
  assert.equal(shouldSendIntent('close', false), false);
});

test('door-state: shouldObserveMeta', () => {
  assert.equal(shouldObserveMeta(2, 2), false);
  assert.equal(shouldObserveMeta(8, 8), false);
  assert.equal(shouldObserveMeta(2, 6), true);
  assert.equal(shouldObserveMeta(6, 2), true);
  assert.equal(shouldObserveMeta(8, 12), true);
  assert.equal(shouldObserveMeta(null, 2), true);
  assert.equal(shouldObserveMeta(2, null), false);
});

test('door-state: shouldReconcileStaleMeta', () => {
  assert.equal(shouldReconcileStaleMeta(2, 2, { lastClickAt: 0, now: 5000, graceMs: 2000 }), true);
  assert.equal(shouldReconcileStaleMeta(2, 2, { lastClickAt: 4000, now: 5000, graceMs: 2000 }), false);
  assert.equal(shouldReconcileStaleMeta(2, 2, { lastClickAt: 3000, now: 5000, graceMs: 2000 }), true);
  assert.equal(shouldReconcileStaleMeta(2, 6, { lastClickAt: 0, now: 5000, graceMs: 2000 }), false);
  assert.equal(shouldReconcileStaleMeta(6, 2, { lastClickAt: 0, now: 5000, graceMs: 2000 }), false);
  assert.equal(shouldReconcileStaleMeta(null, 2, { lastClickAt: 0, now: 5000, graceMs: 2000 }), false);
  assert.equal(shouldReconcileStaleMeta(2, null, { lastClickAt: 0, now: 5000, graceMs: 2000 }), false);
});
