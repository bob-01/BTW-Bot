'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const skillSurvival = require('../skills/survival');

// Патч B: чистое правило «укрытие слишком далеко» + cooldown.
// shouldSkipEvacuationFar({ dist, maxDist, now, skipUntil, cooldownMs? })
//   → { ok: true, data: { skip, nextSkipUntil } }
// skip=true ⟺ dist != null && dist > maxDist && now >= (skipUntil||0)
// nextSkipUntil = skip ? now + cooldownMs : (skipUntil||0); cooldownMs по умолчанию 5000.

function contract(result) {
  assert.equal(typeof result, 'object');
  assert.equal(result.ok, true);
  assert.equal(typeof result.data, 'object');
  return result;
}

test('survival evac far: skip=true при dist>50 и now>=skipUntil; nextSkipUntil=now+5000', () => {
  const r = contract(skillSurvival.shouldSkipEvacuationFar({
    dist: 3941, maxDist: 50, now: 100000, skipUntil: 50000,
  }));
  assert.equal(r.data.skip, true);
  assert.equal(r.data.nextSkipUntil, 105000); // now + 5000 (cooldownMs по умолчанию)

  // Граница: dist ровно maxDist+ε, now ровно skipUntil.
  const edge = contract(skillSurvival.shouldSkipEvacuationFar({
    dist: 50.1, maxDist: 50, now: 100000, skipUntil: 100000,
  }));
  assert.equal(edge.data.skip, true);
  assert.equal(edge.data.nextSkipUntil, 105000);
});

test('survival evac far: skip=false при dist<=50', () => {
  const r = contract(skillSurvival.shouldSkipEvacuationFar({
    dist: 50, maxDist: 50, now: 100000, skipUntil: 0,
  }));
  assert.equal(r.data.skip, false);
  assert.equal(r.data.nextSkipUntil, 0); // (skipUntil||0)

  const close = contract(skillSurvival.shouldSkipEvacuationFar({
    dist: 10, maxDist: 50, now: 100000, skipUntil: 12345,
  }));
  assert.equal(close.data.skip, false);
  assert.equal(close.data.nextSkipUntil, 12345); // skipUntil не трогаем
});

test('survival evac far: skip=false при now<skipUntil (cooldown); nextSkipUntil=skipUntil', () => {
  const r = contract(skillSurvival.shouldSkipEvacuationFar({
    dist: 100, maxDist: 50, now: 1000, skipUntil: 2000,
  }));
  assert.equal(r.data.skip, false);
  assert.equal(r.data.nextSkipUntil, 2000); // (skipUntil||0)
});

test('survival evac far: dist=null (safePoint==null) → skip=false', () => {
  const r = contract(skillSurvival.shouldSkipEvacuationFar({
    dist: null, maxDist: 50, now: 100000, skipUntil: 0,
  }));
  assert.equal(r.data.skip, false);
  assert.equal(r.data.nextSkipUntil, 0);
});

test('survival evac far: cooldownMs параметр; maxDist параметр', () => {
  const r = contract(skillSurvival.shouldSkipEvacuationFar({
    dist: 60, maxDist: 50, now: 1000, skipUntil: 0, cooldownMs: 3000,
  }));
  assert.equal(r.data.skip, true);
  assert.equal(r.data.nextSkipUntil, 4000);

  const notSkip = contract(skillSurvival.shouldSkipEvacuationFar({
    dist: 40, maxDist: 50, now: 1000, skipUntil: 0, cooldownMs: 3000,
  }));
  assert.equal(notSkip.data.skip, false);
});

test('survival evac far: null/edge inputs без throw; контракт { ok, reason?, data }', () => {
  const r = contract(skillSurvival.shouldSkipEvacuationFar(null));
  assert.equal(r.data.skip, false);
  assert.equal(r.data.nextSkipUntil, 0);
  contract(skillSurvival.shouldSkipEvacuationFar({}));
});

// --- applyEvacTooFarSkip: реальный апдейтер ветки index.js (4184–4199) ---

test('applyEvacTooFarSkip: skip=true — evac-поля сброшены; nav/autoGoal/navTarget/pendingOpen не входят; state.mode не сбрасывается', () => {
  const state = {
    mode: 'shelter_temp',
    survivalState: 'evacuating',
    threatReason: 'сумерки',
    autoGoal: { key: 'shelter' },
  };
  const r = contract(skillSurvival.applyEvacTooFarSkip({
    now: 10000,
    skipUntil: 9000,
    dist: 3941,
    maxDist: 50,
    evacActive: true,
    evacReason: 'сумерки',
    evacClearSince: 12345,
    state,
    logAt: 5000,
  }));

  assert.equal(r.data.skip, true);
  assert.equal(r.data.nextSkipUntil, 15000); // now + 5000
  assert.equal(r.data.evacActive, false);
  assert.equal(r.data.evacReason, null);
  assert.equal(r.data.evacClearSince, 0);
  assert.equal(r.data.survivalState, 'idle');
  assert.equal(r.data.shouldLog, true); // now - logAt >= 5000
  assert.equal(r.data.logAt, 10000);

  // Чистая функция ничего не мутирует; caller меняет только перечисленные поля.
  assert.equal(state.mode, 'shelter_temp'); // state.mode НЕ сбрасывается
  assert.equal(state.survivalState, 'evacuating'); // caller применит output
  // Нет output/действий stopAuto, navigate.stop, clearControlStates,
  // autoGoal=null, navTarget=null, pendingOpen=null, state.mode='idle'.
});

test('applyEvacTooFarSkip: лог shelter too far не чаще 5 с', () => {
  const baseInput = {
    dist: 100, maxDist: 50, now: 10000, skipUntil: 0,
    evacActive: false, evacReason: null, evacClearSince: 0, state: {}, logAt: 6001,
  };
  const recent = contract(skillSurvival.applyEvacTooFarSkip(baseInput));
  assert.equal(recent.data.skip, true);
  assert.equal(recent.data.shouldLog, false); // 10000 - 6001 < 5000
  assert.equal(recent.data.logAt, 6001);

  const boundary = contract(skillSurvival.applyEvacTooFarSkip(Object.assign({}, baseInput, { logAt: 5000 })));
  assert.equal(boundary.data.shouldLog, true); // 10000 - 5000 >= 5000
  assert.equal(boundary.data.logAt, 10000);
});

test('applyEvacTooFarSkip: dist <= maxDist → skip=false, ничего не сбрасывается', () => {
  const r = contract(skillSurvival.applyEvacTooFarSkip({
    now: 10000,
    skipUntil: 0,
    dist: 50,
    maxDist: 50,
    evacActive: true,
    evacReason: 'HP<=12',
    evacClearSince: 12345,
    state: { mode: 'shelter_temp', survivalState: 'evacuating' },
    logAt: 1,
  }));
  assert.equal(r.data.skip, false);
  assert.equal(r.data.evacActive, true);
  assert.equal(r.data.evacReason, 'HP<=12');
  assert.equal(r.data.evacClearSince, 12345);
  assert.equal(r.data.survivalState, 'evacuating');
  assert.equal(r.data.shouldLog, false);
});

test('applyEvacTooFarSkip: dist=null → skip=false, ничего не сбрасывается', () => {
  const r = contract(skillSurvival.applyEvacTooFarSkip({
    now: 10000, skipUntil: 0, dist: null, maxDist: 50,
    evacActive: true, evacReason: 'x', evacClearSince: 123, state: { survivalState: 'evacuating' }, logAt: 0,
  }));
  assert.equal(r.data.skip, false);
  assert.equal(r.data.evacActive, true);
  assert.equal(r.data.evacReason, 'x');
  assert.equal(r.data.evacClearSince, 123);
  assert.equal(r.data.survivalState, 'evacuating');
});

test('applyEvacTooFarSkip: now < skipUntil (guard) → skip=false, поля не трогаются', () => {
  const r = contract(skillSurvival.applyEvacTooFarSkip({
    now: 1000,
    skipUntil: 2000,
    dist: 100,
    maxDist: 50,
    evacActive: true,
    evacReason: 'x',
    evacClearSince: 123,
    state: { mode: 'shelter_temp', survivalState: 'evacuating' },
    logAt: 0,
  }));
  assert.equal(r.data.skip, false);
  assert.equal(r.data.nextSkipUntil, 2000);
  assert.equal(r.data.evacActive, true);
  assert.equal(r.data.evacReason, 'x');
  assert.equal(r.data.evacClearSince, 123);
  assert.equal(r.data.survivalState, 'evacuating');
  assert.equal(r.data.shouldLog, false);
});

// Source-scan caller test (конвенция tests/patch48...): не вакуальный поиск
// одного имени — каждый обязательный шаг caller'а и каждый запрет проверяем отдельно.
function extractEvacTooFarBlock() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const startMarker = 'if (now < evacTooFarUntil) return;';
  const start = src.indexOf(startMarker);
  assert.ok(start !== -1, 'не найден guard `if (now < evacTooFarUntil) return;`');
  assert.equal(src.indexOf(startMarker, start + 1), -1, 'guard должен быть уникальным');
  const endMarker = 'state.threatReason = reason;'; // конец too-far блока, начало обычной evacuation
  const end = src.indexOf(endMarker, start);
  assert.ok(end !== -1, 'не найден конец too-far блока');
  return src.slice(start, end);
}

test('caller index.js: ветка applyEvacTooFarSkip применяет result, без nav reset; log rate; early return', () => {
  const block = extractEvacTooFarBlock();

  // Guard стоит ДО вызова applyEvacTooFarSkip.
  const guardAt = block.indexOf('if (now < evacTooFarUntil) return;');
  const callAt = block.indexOf('skillSurvival.applyEvacTooFarSkip');
  assert.ok(guardAt === 0, 'guard `if (now < evacTooFarUntil) return;`');
  assert.ok(callAt !== -1, 'caller реально вызывает skillSurvival.applyEvacTooFarSkip');
  assert.ok(guardAt < callAt, 'guard стоит ДО вызова applyEvacTooFarSkip');

  // Ветка выполняется только при ok+skip; все outputs caller применяет.
  assert.ok(block.includes('if (tooFar.ok && tooFar.data.skip) {'), 'if (tooFar.ok && tooFar.data.skip)');
  assert.ok(block.includes('evacTooFarUntil = tooFar.data.nextSkipUntil;'), 'evacTooFarUntil = ...nextSkipUntil');
  assert.ok(block.includes('evacActive = tooFar.data.evacActive;'), 'evacActive = ...evacActive');
  assert.ok(block.includes('evacReason = tooFar.data.evacReason;'), 'evacReason = ...evacReason');
  assert.ok(block.includes('evacClearSince = tooFar.data.evacClearSince;'), 'evacClearSince = ...evacClearSince');
  assert.ok(block.includes('state.survivalState = tooFar.data.survivalState;'), 'state.survivalState = ...survivalState');
  assert.ok(block.includes('state.threatReason = null;'), 'state.threatReason = null');

  // Лог только при shouldLog; logAt берётся из pure result.
  assert.ok(block.includes('if (tooFar.data.shouldLog) {'), 'if (tooFar.data.shouldLog)');
  assert.ok(block.includes('evacTooFarLogAt = tooFar.data.logAt;'), 'evacTooFarLogAt = ...logAt');
  assert.ok(block.includes('log(`survival: shelter too far '), 'survival: shelter too far log');

  // Too-far ветка возвращается ДО обычной evacuation.
  const returnAt = block.lastIndexOf('return;');
  assert.ok(returnAt > callAt, 'ранний return; после too-far outputs');
  assert.ok(returnAt > block.indexOf('if (tooFar.data.shouldLog) {'));
  assert.ok(returnAt > block.indexOf('state.threatReason = null;'));

  // В этом блоке НЕТ stopAuto / navigate stop / clear / autoGoal/navTarget/pendingOpen / state.mode reset.
  assert.ok(!block.includes('stopAuto('), 'нет stopAuto(');
  assert.ok(!block.includes('bot.navigate.stop('), 'нет bot.navigate.stop(');
  assert.ok(!block.includes('bot.clearControlStates('), 'нет bot.clearControlStates(');
  assert.ok(!/\bautoGoal\s*=\s*null\b/.test(block), 'нет autoGoal = null');
  assert.ok(!/\bnavTarget\s*=\s*null\b/.test(block), 'нет navTarget = null');
  assert.ok(!/\bpendingOpen\s*=\s*null\b/.test(block), 'нет pendingOpen = null');
  assert.ok(!/\bstate\.mode\s*=/.test(block), 'нет присваивания state.mode');
});
