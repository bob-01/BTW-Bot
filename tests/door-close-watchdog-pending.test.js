'use strict';

// E5: после провала транзита (не пересекли) pending снимается один раз,
// чтобы watchdog не спамил «не пересекли» каждые 2 с.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const skillDoorClose = require('../skills/door-close');

const DOOR = { position: { x: 706, y: 65, z: -2648 } };

function baseDeps(overrides) {
  return Object.assign({
    bot: { entity: { position: { x: 706, y: 65, z: -2648 } } },
    door: DOOR,
    isTransitActive: () => false,
    isDoorAlreadyOpen: () => true,
    getDoorOpenedByUs: () => true,
    getDoorAssumedOpenByKey: () => true,
    ensureDoorClosed: async () => true,
    setPending: () => {},
    getLastCloseSentAt: () => 0,
    setLastCloseSentAt: () => {},
    hasCrossed: () => true,
    waitFor: async (predicate) => predicate(),
    log: () => {},
  }, overrides || {});
}

test('door-close: hasCrossed=false → pending снимается один раз, fail «не пересекли», без клика', async () => {
  let pending = null;
  let closed = 0;
  let logs = [];
  const deps = baseDeps({
    hasCrossed: () => false, // порог не пересечён
    isDoorAlreadyOpen: () => true,
    getDoorOpenedByUs: () => true,
    getDoorAssumedOpenByKey: () => true,
    ensureDoorClosed: async () => { closed++; return true; },
    setPending: (v) => { pending = v; },
    log: (m) => logs.push(m),
  });
  const r = await skillDoorClose.closeDoorWhenClear('watchdog', deps);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'не пересекли');
  assert.equal(r.data.crossed, false);
  assert.equal(pending, false, 'pending должен быть снят один раз');
  assert.equal(closed, 0, 'дверь не закрываем вслепую при не-пересечении');
  assert.ok(logs.some((l) => /pending снят/.test(l)), 'лог о снятии pending: ' + logs.join(' | '));
});

test('door-close-watchdog: hasCrossed=true + ensureDoorClosed→true → close один раз, markDoorClosedByUs один раз, pending=false', async () => {
  let edcCalls = 0;
  let mdcCalls = 0;
  let pending = null;
  let logs = [];
  const deps = baseDeps({
    hasCrossed: () => true,
    isDoorAlreadyOpen: () => true,
    ensureDoorClosed: async () => { edcCalls++; return true; },
    markDoorClosedByUs: () => { mdcCalls++; },
    setPending: (v) => { pending = v; },
    waitFor: async () => true, // уже в зоне очистки
    log: (m) => logs.push(m),
  });
  const r = await skillDoorClose.closeDoorWhenClear('watchdog', deps);
  assert.equal(r.ok, true);
  assert.equal(r.data.closed, true);
  assert.equal(edcCalls, 1, 'ensureDoorClosed вызван 1 раз');
  assert.equal(mdcCalls, 1, 'markDoorClosedByUs вызван 1 раз');
  assert.equal(pending, false, 'pending сброшен');
});

test('door-close-watchdog: hasCrossed=true + ensureDoorClosed→false → markDoorClosedByUs НЕ вызван, pending=false, лог «не подтверждено»', async () => {
  let edcCalls = 0;
  let mdcCalls = 0;
  let pending = null;
  let logs = [];
  const deps = baseDeps({
    hasCrossed: () => true,
    isDoorAlreadyOpen: () => true,
    ensureDoorClosed: async () => { edcCalls++; return false; },
    markDoorClosedByUs: () => { mdcCalls++; },
    setPending: (v) => { pending = v; },
    waitFor: async () => true,
    log: (m) => logs.push(m),
  });
  const r = await skillDoorClose.closeDoorWhenClear('watchdog', deps);
  assert.equal(r.ok, true);
  assert.equal(r.data.closed, false);
  assert.equal(edcCalls, 1, 'ensureDoorClosed вызван 1 раз');
  assert.equal(mdcCalls, 0, 'markDoorClosedByUs НЕ вызван при closed !== true');
  assert.equal(pending, false, 'pending сброшен (нет спама watchdog)');
  assert.ok(logs.some((l) => /не подтверждено/.test(l)), 'лог о не-подтверждении: ' + logs.join(' | '));
});

test('door-close-watchdog: shouldRunWatchdog — нет спама после сброса pending', () => {
  let pending = false;
  const d = {
    getPending: () => pending,
    isTransitActive: () => false,
  };
  pending = true; // до сброса: pending=true, не транзит, нет окна → true
  assert.equal(skillDoorClose.shouldRunWatchdog(d), true, 'watchdog разрешён при pending и вне транзита');
  pending = false; // после сброса → false
  assert.equal(skillDoorClose.shouldRunWatchdog(d), false, 'watchdog запрещён после сброса pending');
});

test('door-close-watchdog: source-scan — порог > 4.5 и ранний return false до doorClick; markDoorClosedByUs только при closed===true', () => {
  const fs = require('fs');
  const path = require('path');
  const idx = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const edcStart = idx.indexOf('const ensureDoorClosed = async () =>');
  const edcNext = idx.indexOf('\n  const ', edcStart + 1);
  const edcEnd = edcNext === -1 ? edcStart + 3000 : edcNext;
  const edcBlock = idx.slice(edcStart, edcEnd);
  const radiusIdx = edcBlock.indexOf('dist > 4.5');
  const doorClickIdx = edcBlock.indexOf("doorClick('close')");
  const returnFalseIdx = edcBlock.indexOf('return false;');
  assert.ok(radiusIdx !== -1 && radiusIdx < doorClickIdx, 'index.js ensureDoorClosed содержит проверку dist > 4.5 ДО doorClick(\'close\')');
  assert.ok(doorClickIdx !== -1, 'index.js ensureDoorClosed содержит doorClick(\'close\')');
  assert.ok(returnFalseIdx !== -1 && returnFalseIdx < doorClickIdx,
    'ранний return false (вне радиуса) стоит ДО doorClick(\'close\')');
  assert.ok(edcBlock.includes('дверь: закрытие не отправлено — вне радиуса'), 'лог «вне радиуса» присутствует');

  const dc = fs.readFileSync(path.join(__dirname, '..', 'skills', 'door-close.js'), 'utf8');
  const closedTrueIdx = dc.indexOf('if (closed === true)');
  const mdcIdx = dc.indexOf('markDoorClosedByUs', closedTrueIdx); // в close-пути
  const elseLogIdx = dc.indexOf('дверь: закрытие не подтверждено — трекер оставлен открытым');
  const setPendingAfter = dc.indexOf('setPending(d, false);', closedTrueIdx);
  assert.ok(closedTrueIdx !== -1, 'door-close.js содержит ветку if (closed === true)');
  assert.ok(mdcIdx !== -1 && mdcIdx > closedTrueIdx,
    'markDoorClosedByUs вызывается внутри ветки closed === true');
  assert.ok(elseLogIdx !== -1 && elseLogIdx > closedTrueIdx,
    'else-ветка с логом «не подтверждено» присутствует при closed !== true');
  // else-ветка (closed !== true) не вызывает markDoorClosedByUs (только лог + setPending)
  const elseStart = dc.indexOf('} else {', closedTrueIdx);
  const elseEnd = dc.indexOf('\n  }', elseStart);
  const elseBlock = dc.slice(elseStart, elseEnd === -1 ? dc.length : elseEnd);
  assert.ok(elseStart !== -1, 'есть else-ветка');
  assert.ok(!elseBlock.includes('markDoorClosedByUs'),
    'else-ветка (closed !== true) не вызывает markDoorClosedByUs');
});
