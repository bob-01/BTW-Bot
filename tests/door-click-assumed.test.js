'use strict';

// doorClick — единственный источник истины doorAssumedOpen (план A, B).
// index.js — монолит с сайд-эффектами, фиксируем контракт по исходнику
// (как в protocol-resync.test.js / forage.test.js:721), не поднимая бот.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const DC = SRC.slice(SRC.indexOf('const doorClick = (intent, opts = {}) => {'));
const DC_BLOCK = DC.slice(0, DC.indexOf('\n  const ensureDoorOpen'));

test('doorClick: doorAssumedOpen — единственный источник истины (plan A)', () => {
  // инициализация трекера из реального meta при первом прикосновении к двери
  assert.ok(DC_BLOCK.includes('doorInitAssumedOpenIfAbsent(lk, lowerNow'),
    'doorClick должен инициализировать assumed через doorInitAssumedOpenIfAbsent');
  assert.ok(DC_BLOCK.includes('const assumed = '),
    'doorClick должен читать assumed из трекера');

  // open при assumed===true — клик НЕ отправляется (даже force), activateBlock не достигается
  const openGuardIdx = DC_BLOCK.indexOf("intent === 'open' && assumed === true");
  assert.notEqual(openGuardIdx, -1, 'doorClick блокирует открытие при assumed===true');
  const sendIdx = DC_BLOCK.indexOf('bot.activateBlock(forageDoor)');
  assert.notEqual(sendIdx, -1);
  assert.ok(openGuardIdx < sendIdx, 'guard assumed===true для open должен быть ДО activateBlock');
  assert.ok(DC_BLOCK.slice(openGuardIdx, openGuardIdx + 220).includes('даже force') ||
    DC_BLOCK.slice(openGuardIdx, openGuardIdx + 220).includes('doorAssumedOpen=true'),
    'лог блокировки open при assumed=true');

  // close при assumed===false — клик НЕ отправляется
  const closeGuardIdx = DC_BLOCK.indexOf("intent === 'close' && assumed === false");
  assert.notEqual(closeGuardIdx, -1, 'doorClick блокирует закрытие при assumed===false');
  assert.ok(closeGuardIdx < sendIdx, 'guard assumed===false для close должен быть ДО activateBlock');

  // инверсия трекера сохранена только при реальной отправке (после gate)
  const markIdx = DC_BLOCK.indexOf('doorClickGate.mark(intent, now)');
  const invertIdx = DC_BLOCK.indexOf('doorInvertAssumedOpen(lk)');
  assert.notEqual(markIdx, -1);
  assert.notEqual(invertIdx, -1);
  assert.ok(markIdx < invertIdx, 'инверсия — после отметки кулдауна, при отправке');
  assert.ok(invertIdx < sendIdx, 'инверсия — до activateBlock');
});

test('doorClick: open при assumed===false отправляет ровно один клик и ставит трекер в true (plan A)', () => {
  // при assumed===false нет блокировки open через assumed — выполнение доходит до activateBlock
  assert.notEqual(DC_BLOCK.indexOf("intent === 'close' && assumed === false"), -1);
  assert.equal(DC_BLOCK.indexOf("intent === 'open' && assumed === false"), -1,
    'open не блокируется assumed===false — только assumed===true');
  // инверсия на отправку — трекер станет true
  assert.ok(DC_BLOCK.includes('doorInvertAssumedOpen(lk)'), 'при отправке открытия трекер инвертируется в true');
});

test('doorClick: shouldSendIntent больше не gate (plan A)', () => {
  // shouldSendIntent вычисляется только для диагностики, не блокирует отправку
  assert.ok(DC_BLOCK.includes('const willSendByIntent = skillDoorState.shouldSendIntent'),
    'shouldSendIntent всё ещё вычисляется (след)');
  // нет раннего return на базе !willSendByIntent до activateBlock
  const preSend = DC_BLOCK.slice(0, DC_BLOCK.indexOf('bot.activateBlock(forageDoor)'));
  assert.ok(!/!\s*opts\.force\s*&&\s*!willSendByIntent/.test(preSend),
    'shouldSendIntent не должен блокировать отправку до activateBlock');
});

test('index.js: onCorrectiveClickDone не инвертирует трекер повторно (plan B)', () => {
  const ocdIdx = SRC.indexOf('onCorrectiveClickDone: () => {');
  assert.notEqual(ocdIdx, -1);
  const ocdEnd = SRC.indexOf('\n    },', ocdIdx);
  assert.notEqual(ocdEnd, -1);
  const ocdBlock = SRC.slice(ocdIdx, ocdEnd);
  assert.ok(!ocdBlock.includes('doorInvertAssumedOpen'),
    'onCorrectiveClickDone не должен вызывать doorInvertAssumedOpen (двойная инверсия убрана)');
  assert.ok(ocdBlock.includes('doorOpenedByUs = doorGetAssumedOpen(k) === true'),
    'onCorrectiveClickDone только синхронизирует doorOpenedByUs с assumed');
});

test('index.js: makeDoorTransit предоставляет isDoorAssumedOpen dep (plan C)', () => {
  const mtIdx = SRC.indexOf('const runDoorTransit = makeDoorTransit({');
  assert.notEqual(mtIdx, -1);
  const mtEnd = SRC.indexOf('\n  });\n', mtIdx);
  assert.notEqual(mtEnd, -1);
  const mtBlock = SRC.slice(mtIdx, mtEnd);
  assert.ok(mtBlock.includes('isDoorAssumedOpen: () =>'),
    'makeDoorTransit должен предоставлять isDoorAssumedOpen');
  assert.ok(mtBlock.includes('doorGetAssumedOpen(k) === true'),
    'isDoorAssumedOpen должен читать doorAssumedOpen (трекер), а не meta');
});

test('door-controller: Rule 3 корректирующего клика — assumed-гейт, бюджет, пауза, stepBack (plan C)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'door-controller.js'), 'utf8');
  const onSlowIdx = src.indexOf('const onSlow = () => {');
  assert.notEqual(onSlowIdx, -1);
  // onSlow невелик (~40 строк); берём надёжный срез после его начала
  const onSlowBlock = src.slice(onSlowIdx, onSlowIdx + 6000);

  // корректирующий клик только если дверь считается закрытой
  assert.ok(onSlowBlock.includes('deps.isDoorAssumedOpen && deps.isDoorAssumedOpen()'),
    'Rule 3 должен консультировать isDoorAssumedOpen перед корректирующим кликом');
  assert.ok(onSlowBlock.includes('корректирующий клик запрещён'),
    'Rule 3 должен логировать отказ при assumed open');
  // бюджет кликов открытия за транзит
  assert.ok(onSlowBlock.includes('openClicksSent >= 2'),
    'Rule 3 должен ограничивать бюджет кликов открытия (max 2 за транзит)');
  // сдвиг измеряется после паузы 300 мс, p0 после паузы
  assert.ok(onSlowBlock.includes('await sleep(300)'),
    'Rule 3 должен выдерживать паузу 300 мс после клика открытия перед измерением');
  assert.ok(onSlowBlock.indexOf('await sleep(300)') < onSlowBlock.indexOf('const p0 ='),
    'p0 должен браться после паузы 300 мс');
  // 700 мс движения после p0
  assert.ok(onSlowBlock.indexOf('const p0 =') < onSlowBlock.indexOf('await sleep(700)'),
    '700 мс движения должны быть после p0');

  // alignCrossAxis: при неудачном выравнивании (offset>0.3) — отход назад, а не drive без отката
  const alignBackedIdx = src.indexOf('let alignBackedOff = false');
  assert.notEqual(alignBackedIdx, -1, 'должен быть флаг alignBackedOff');
  const alignIdx = src.indexOf('const alignCrossAxis = async () => {', alignBackedIdx);
  assert.notEqual(alignIdx, -1);
  const alignBlock = src.slice(alignBackedIdx, alignBackedIdx + 4000);
  assert.ok(alignBlock.includes('let alignBackedOff = false'),
    'alignCrossAxis должен иметь флаг одного отхода назад на транзит');
  assert.ok(alignBlock.includes('offset > 0.3'),
    'alignCrossAxis должен проверять офсет > 0.3 при неудаче');
  assert.ok(alignBlock.includes('deps.stepBack(bot, 700)'),
    'alignCrossAxis должен делать stepBack при неудачном выравнивании');
  assert.ok(!alignBlock.includes('без отката'),
    'alignCrossAxis не должен продолжать drive без отката при офсете > 0.3');
});
