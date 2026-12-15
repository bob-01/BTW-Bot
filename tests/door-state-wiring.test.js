'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('door-state wiring in index.js (source scan)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

  // In setActive(true) there is NO doorState.reset / doorAssumedOpen = null
  const setActiveIdx = src.indexOf('setActive: (value) =>');
  assert.notEqual(setActiveIdx, -1);
  const setActiveEnd = src.indexOf('\n    },\n    setCrossed', setActiveIdx);
  assert.notEqual(setActiveEnd, -1);
  const setActiveBlock = src.slice(setActiveIdx, setActiveEnd);
  assert.ok(!setActiveBlock.includes('doorState.reset'), 'setActive(true) must not call doorState.reset');
  assert.ok(!setActiveBlock.includes('doorAssumedOpen = null'), 'setActive(true) must not reset doorAssumedOpen');

  // blockUpdate calls observe from fresh newBlock.metadata with open-bit guard
  const buIdx = src.indexOf("bot.on('blockUpdate'");
  assert.notEqual(buIdx, -1);
  const buEnd = src.indexOf('\n  const doorClick', buIdx);
  assert.notEqual(buEnd, -1);
  const buBlock = src.slice(buIdx, buEnd);
  assert.ok(buBlock.includes('skillDoorState.shouldObserveMeta') || buBlock.includes('shouldObserveMeta'), 'blockUpdate must guard with shouldObserveMeta');
  assert.ok(buBlock.includes('doorState.observe'), 'blockUpdate handler must call doorState.observe');
  assert.ok(buBlock.includes('newBlock.metadata'), 'blockUpdate must observe fresh newBlock.metadata (not only doorObservedMeta)');
  assert.ok(buBlock.includes('shouldReconcileStaleMeta'), 'blockUpdate must use shouldReconcileStaleMeta');
  assert.ok(buBlock.includes("doorClickGate.lastAt('open')") || buBlock.includes('doorClickGate.lastAt("open")'), 'blockUpdate must read doorClickGate.lastAt for open');
  assert.ok(buBlock.includes("doorClickGate.lastAt('close')") || buBlock.includes('doorClickGate.lastAt("close")'), 'blockUpdate must read doorClickGate.lastAt for close');

  // isDoorAlreadyOpen uses trusted meta (plan C)
  const idaIdx = src.indexOf('const isDoorAlreadyOpen = () =>');
  assert.notEqual(idaIdx, -1);
  const idaEnd = src.indexOf('\n  const isDoorConfirmedOpen', idaIdx);
  assert.notEqual(idaEnd, -1);
  const idaBlock = src.slice(idaIdx, idaEnd);
  assert.ok(idaBlock.includes('skillDoorState.isOpenMeta'), 'isDoorAlreadyOpen must use skillDoorState.isOpenMeta when meta present');
  assert.ok(idaBlock.includes('doorState.observe'), 'isDoorAlreadyOpen should observe meta when present');

  // doorClick contains guard shouldSendIntent BEFORE bot.activateBlock and calls afterClick after
  const dcIdx = src.indexOf('const doorClick');
  assert.notEqual(dcIdx, -1);
  const dcEnd = src.indexOf('\n  const ensureDoorOpen', dcIdx);
  assert.notEqual(dcEnd, -1);
  const dcBlock = src.slice(dcIdx, dcEnd);
  assert.ok(dcBlock.includes('shouldSendIntent'), 'doorClick must check shouldSendIntent');
  const ssiPos = dcBlock.indexOf('shouldSendIntent');
  const actPos = dcBlock.indexOf('bot.activateBlock');
  assert.ok(ssiPos !== -1 && actPos !== -1 && ssiPos < actPos, 'shouldSendIntent guard must appear before bot.activateBlock');
  assert.ok(dcBlock.includes("doorState.afterClick('open')") || dcBlock.includes('doorState.afterClick("open")'), 'doorClick must call doorState.afterClick for open');
  assert.ok(dcBlock.includes("doorState.afterClick('close')") || dcBlock.includes('doorState.afterClick("close")'), 'doorClick must call doorState.afterClick for close');

  // ensureDoorClosed does NOT contain metaUnchanged && noBlockUpdate
  const edcIdx = src.indexOf('const ensureDoorClosed = async () =>');
  assert.notEqual(edcIdx, -1);
  const edcEnd = src.indexOf('\n  const isDoorAlreadyOpen', edcIdx);
  assert.notEqual(edcEnd, -1);
  const edcBlock = src.slice(edcIdx, edcEnd);
  assert.ok(!edcBlock.includes('metaUnchanged && noBlockUpdate'), 'ensureDoorClosed must not contain metaUnchanged && noBlockUpdate');
  assert.ok(edcBlock.includes('return !isDoorAlreadyOpen()'), 'ensureDoorClosed must return !isDoorAlreadyOpen()');

  // ensureDoorOpen: no old 3s window, no unconditional "считаем открытой", returns by model
  const edoIdx = src.indexOf('const ensureDoorOpen = async () =>');
  assert.notEqual(edoIdx, -1);
  const edoEnd = src.indexOf('\n  const ensureDoorClosed', edoIdx);
  assert.notEqual(edoEnd, -1);
  const edoBlock = src.slice(edoIdx, edoEnd);
  assert.ok(!edoBlock.includes('окно пересечения'), 'ensureDoorOpen must not contain old window "окно пересечения"');
  assert.ok(!edoBlock.includes('считаем открытой'), 'ensureDoorOpen must not claim "считаем открытой" unconditionally');
  assert.ok(edoBlock.includes('return isDoorAlreadyOpen()'), 'ensureDoorOpen must return isDoorAlreadyOpen()');
  assert.ok(!edoBlock.includes('doorOpenedByUs = false'), 'ensureDoorOpen must not reset doorOpenedByUs');
  assert.ok(edoBlock.includes('return true;'), 'ensureDoorOpen must still return true when already open');

  // dedup by intent (gate.shouldSend(intent), gate.mark(intent), without a single lastDoorClickAt in doorClick)
  assert.ok(dcBlock.includes('doorClickGate.shouldSend'), 'doorClick must use doorClickGate.shouldSend(intent,...)');
  assert.ok(dcBlock.includes('doorClickGate.mark'), 'doorClick must use doorClickGate.mark(intent,...)');
  assert.ok(!dcBlock.includes('lastDoorClickAt'), 'doorClick must not use lastDoorClickAt');

  // wrapper closeDoorWhenClear passes reason and extra
  assert.ok(src.includes("closeDoorWhenClear: (reason, extra) => closeDoorWhenClear(reason, extra)"), 'closeDoorWhenClear wrapper must pass (reason, extra)');
});
