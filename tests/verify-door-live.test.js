'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { countOpenSent, countDoorPackets, evaluateTransit } = require('../scripts/verify-door-live');

// Реальный фрагмент хорошего прохода из logs/watch-rule3-live5.log (10:41:06–10:41:10),
// проход 1 (внутри → снаружи): !go 2074 69 1052, дверь закрыта, один клик, 2 пакета 0xf.
const GOOD_SEGMENT = [
  '[10:41:06] команда из файла: !go 2074 69 1052',
  '[10:41:06] навигация: стороны from=inside to=outside — transit через дверь',
  '[10:41:06] дверь: осевой проход выход по x, опора 2083.5,68,1048.5',
  '[10:41:06] дверь click(diag): SENT intent=open beforeMeta=2 lowerNow=2 openNow=false force=false pos=(2082.25,68.00,1048.67)',
  '[10:41:06] [intercept] client.write 0xf: {"x":2081,"y":68,"z":1048,"direction":1,"heldItem":{"id":22510,"itemCount":13,"itemDamage":0,"nbtData":{"type":"Buffer","data":[]}},"cursorX":8,"cursorY":8,"cursorZ":8}',
  '[10:41:06] [intercept] socket.write 0x0f raw: 0fc64b80c1a816c2ec906e3c2a7279763cc6b4ab7e793432',
  '[10:41:06] дверь: A* до опорной точки 2083.5,68,1048.5',
  '[10:41:06] путь найден: 2 шагов, до цели 8.9, макс. спуск 0 бл.',
  '[10:41:06] Иду к console (к позиции игрока, не домой) (2074,69,1052)',
  '[10:41:06] дверь: 0x35 не пришёл, meta=2 — состояние по модели клика',
  '[10:41:06] навигация остановлена: arrived',
  '[10:41:07] дверь: ход 2081.6,1048.5 до цели 2.1 moved=0.457 блоки под=2(block,h=?) спереди=0(empty,h=?),0(empty,h=?)',
  '[10:41:07] [intercept] client.write 0xf: {"x":2081,"y":68,"z":1048,"direction":1,"heldItem":{"id":22510,"itemCount":13,"itemDamage":0,"nbtData":{"type":"Buffer","data":[]}},"cursorX":8,"cursorY":8,"cursorZ":8}',
  '[10:41:08] дверь: закрыта (0x35), meta=2',
  '[10:41:08] дверь: порог пересечён, запускаю A*',
  '[10:41:08] путь найден: 7 шагов, до цели 6.7, макс. спуск 0 бл.',
  '[10:41:10] навигация остановлена: arrived',
  '[10:41:10] навигация завершилась, до цели 0.6 блоков, dY=1.0',
].join('\n');

// Фрагмент с 2× SENT intent=open → должно падать с конкретной причиной.
const DOUBLE_OPEN_SEGMENT = GOOD_SEGMENT.replace(
  'SENT intent=open beforeMeta=2',
  'SENT intent=open beforeMeta=2\n[10:41:06] дверь click(diag): SENT intent=open beforeMeta=2 lowerNow=2 openNow=false force=false pos=(2082.25,68.00,1048.67)'
);

// Фрагмент с watchdog — не пересекли → должно падать с конкретной причиной.
const WATCHDOG_SEGMENT = GOOD_SEGMENT + '\n[10:41:08] watchdog — не пересекли, повтор через 2 с';

test('verify-door-live: evaluateTransit хорошего фрагмента → ok', () => {
  const res = evaluateTransit(GOOD_SEGMENT);
  assert.equal(res.ok, true, 'хороший фрагмент должен пройти: ' + (res.reason || ''));
  assert.equal(res.openClicks, 1);
  assert.equal(res.doorPackets, 2);
});

test('verify-door-live: countOpenSent считает корректно', () => {
  assert.equal(countOpenSent(GOOD_SEGMENT), 1);
  assert.equal(countOpenSent(DOUBLE_OPEN_SEGMENT), 2);
});

test('verify-door-live: countDoorPackets считает корректно', () => {
  assert.equal(countDoorPackets(GOOD_SEGMENT), 2);
  // без client.write 0xf → 0
  assert.equal(countDoorPackets('нет пакетов двери здесь'), 0);
});

test('verify-door-live: 2× SENT intent=open → fail с причиной', () => {
  const res = evaluateTransit(DOUBLE_OPEN_SEGMENT);
  assert.equal(res.ok, false, 'два SENT intent=open должно быть fail');
  assert.equal(res.openClicks, 2);
  assert.match(res.reason || '', /SENT intent=open=2/);
});

test('verify-door-live: watchdog — не пересекли → fail с причиной', () => {
  const res = evaluateTransit(WATCHDOG_SEGMENT);
  assert.equal(res.ok, false, 'watchdog — не пересекли должно быть fail');
  assert.match(res.reason || '', /запрещённый паттерн/);
});

test('verify-door-live: без порога пересечён → fail', () => {
  const noThreshold = GOOD_SEGMENT.replace(/дверь: порог пересечён.*\n/, '');
  const res = evaluateTransit(noThreshold);
  assert.equal(res.ok, false, 'нет порога пересечён → fail');
  assert.match(res.reason || '', /порог пересечён/);
});

test('verify-door-live: без закрытия двери → fail', () => {
  const noClosed = GOOD_SEGMENT
    .replace(/дверь: закрыта \(0x35\).*/, '')
    .replace(/дверь: 0x35 не пришёл, считаем закрытой.*/, '');
  const res = evaluateTransit(noClosed);
  assert.equal(res.ok, false, 'нет подтверждения закрытия → fail');
  assert.match(res.reason || '', /подтверждения закрытия/);
});

test('verify-door-live: закрытие не подтверждено → fail', () => {
  const bad = GOOD_SEGMENT + '\n[10:41:08] дверь: закрытие не подтверждено — трекер оставлен открытым';
  const res = evaluateTransit(bad);
  assert.equal(res.ok, false, 'закрытие не подтверждено → fail');
  assert.match(res.reason || '', /запрещённый паттерн/);
});
