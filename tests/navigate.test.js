'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Vec3 = require('../node_modules/vec3').Vec3;
const injectNavigate = require('../node_modules/mineflayer-navigate')();

function makeBot(start, cells) {
  const bot = {
    entity: {
      position: new Vec3(start[0], start[1], start[2]),
      height: 1.8,
      onGround: true,
      velocity: { y: 0 },
    },
    blockAt(p) {
      const air = cells.has(`${p.x},${p.y},${p.z}`);
      return { type: air ? 0 : 1, boundingBox: air ? 'empty' : 'block' };
    },
  };
  injectNavigate(bot);
  return bot;
}

// Вырезаем проходимую ячейку узла и воздух над головой; всё остальное — стена.
function carve(cells, x, y, z) {
  cells.add(`${x},${y},${z}`);
  cells.add(`${x},${y + 1},${z}`);
  cells.add(`${x},${y + 2},${z}`); // getNeighbors проверяет isSafeA на +2
}

function find(bot, end) {
  return bot.navigate.findPathSync(new Vec3(end[0], end[1], end[2]), {});
}

function maxDrop(result) {
  let drop = 0;
  const path = result.path || [];
  for (let i = 1; i < path.length; i++) {
    const d = path[i - 1].y - path[i].y;
    if (d > drop) drop = d;
  }
  return drop;
}

function points(result) {
  return result.path || [];
}

test('ступени вверх и вниз строятся без обрыва', () => {
  const up = new Set();
  [[0, 70], [1, 71], [2, 72], [3, 73]].forEach(([x, y]) => carve(up, x, y, 0));
  const upResult = find(makeBot([0, 70, 0], up), [3, 73, 0]);
  assert.equal(upResult.status, 'success');
  assert.ok(points(upResult).length >= 4);
  assert.equal(maxDrop(upResult), 0);

  const down = new Set();
  [[0, 73], [1, 72], [2, 71], [3, 70]].forEach(([x, y]) => carve(down, x, y, 0));
  const downResult = find(makeBot([0, 73, 0], down), [3, 70, 0]);
  assert.equal(downResult.status, 'success');
  assert.equal(maxDrop(downResult), 1);
});

test('обрыв 3 блока: A* строит обходной путь с спуском <= 1', () => {
  const cells = new Set();
  carve(cells, 0, 70, 0); // старт
  // прямая шахта: спуск на 3 блока теперь не является ребром графа
  [[1, 69], [1, 68], [1, 67], [2, 67], [3, 67]].forEach(([x, y]) => carve(cells, x, y, 0));
  // обходная тропинка сбоку: три ступеньки по 1 блоку
  [[0, 70], [1, 69], [2, 68], [3, 67]].forEach(([x, y]) => carve(cells, x, y, 1));

  const result = find(makeBot([0, 70, 0], cells), [3, 67, 0]);
  assert.equal(result.status, 'success');
  assert.ok(maxDrop(result) <= 1);
  const pts = points(result);
  assert.ok(pts.some((p) => Math.round(p.z) === 1), 'A* должен пойти в обход');
  assert.ok(!pts.some((p) => Math.round(p.x) === 1 && Math.round(p.z) === 0),
    'путь не должен проходить через шахту');
});

test('тупиковая яма 1x1: A* не ведёт вниз без обратного выхода', () => {
  const cells = new Set();
  carve(cells, 0, 70, 0);
  carve(cells, 1, 70, 0);
  carve(cells, 2, 70, 0); // цель на том же уровне, в обход ямы
  carve(cells, 1, 69, 0); // дно ямы, вокруг стены >= 1 блока

  const result = find(makeBot([0, 70, 0], cells), [2, 70, 0]);
  assert.equal(result.status, 'success');
  assert.ok(!points(result).some((p) => Math.round(p.x) === 1 && Math.round(p.y) === 69 && Math.round(p.z) === 0));
});

test('подземное укрытие: финальная цель принимает перепад Y <= 1.5', () => {
  const cells = new Set();
  carve(cells, 0, 70, 0);
  carve(cells, 1, 70, 0);
  carve(cells, 2, 69, 0); // цель на 1 блок ниже
  carve(cells, 3, 69, 0); // выход из точки спуска

  const result = find(makeBot([0, 70, 0], cells), [2, 69, 0]);
  assert.equal(result.status, 'success');
  assert.equal(maxDrop(result), 1);
});

test('патч 34: threatPoints при inject инициализированы пустым массивом', () => {
  const bot = makeBot([0, 70, 0], new Set());
  assert.deepEqual(bot.navigate.threatPoints, []);
});

test('патч 34: моб рядом с прямым коридором заставляет A* выбрать обход', () => {
  // Два коридора одинаковой ширины: прямой z=0 (20 шагов) и обход z=9
  // с выходами только по краям (38 шагов). Без моба A* берёт прямой.
  const cells = new Set();
  for (let x = 0; x <= 20; x++) {
    carve(cells, x, 70, 0);
    carve(cells, x, 70, 9);
  }
  for (let z = 0; z <= 9; z++) {
    carve(cells, 0, 70, z);
    carve(cells, 20, 70, z);
  }

  const plain = find(makeBot([0, 70, 0], cells), [20, 70, 0]);
  assert.equal(plain.status, 'success');
  // nodeCenterOffset сдвигает узел на +0.5 по X/Z — сравниваем по cell.
  assert.ok(plain.path.some((p) => Math.floor(p.x) === 10 && Math.floor(p.z) === 0),
    'без угроз идём прямо');
  assert.ok(!plain.path.some((p) => Math.floor(p.z) === 9), 'без угроз обход не используется');

  const bot = makeBot([0, 70, 0], cells);
  bot.navigate.threatPoints = [{ x: 10, y: 70, z: 0 }]; // враждебный моб в середине
  const avoided = find(bot, [20, 70, 0]);
  assert.equal(avoided.status, 'success');
  assert.ok(avoided.path.some((p) => Math.floor(p.z) === 9), 'A* должен уйти в обходный коридор');
  assert.ok(!avoided.path.some((p) => {
    const x = Math.floor(p.x);
    return x > 0 && x < 20 && Math.floor(p.z) === 0;
  }), 'прямой коридор рядом с мобом должен быть проигнорирован');
  // Штраф влияет только на цену ребра: hash узла (toString) не меняется.
  assert.equal(String(avoided.path[0]), String(plain.path[0]));
});

test('патч 34: все вставки присутствуют ровно один раз (идемпотентность)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'node_modules',
    'mineflayer-navigate', 'index.js'), 'utf8');
  const markers = [
    'bot.navigate.threatPoints = bot.navigate.threatPoints || [];',
    'function calcThreatPenalty(points, pt) {',
    'function Node(point, water, threatPenalty) {',
    'this.threatPenalty = threatPenalty || 0;',
    'return nodeA.point.distanceTo(nodeB.point) + (nodeB.threatPenalty || 0);',
    'var threatPenalty = calcThreatPenalty(bot.navigate.threatPoints, point);',
  ];
  markers.forEach((marker) => {
    assert.equal(src.split(marker).length - 1, 1, `маркер не один: ${marker}`);
  });
  // Инвариант патча 33: рёбра с drop >= 2 и hasExitFrom/isGoalPoint нетронуты.
  assert.match(src, /hasExitFrom\(bot, pointD\) \|\| isGoalPoint\(bot, pointD\)/);
  assert.match(src, /function hasExitFrom\(bot, pt\)/);
  assert.match(src, /function isGoalPoint\(bot, pt\)/);
});

test('patch43: jump is pulsed 150 ms ON / 400 ms OFF, never continuous', () => {
  const fs = require('fs');
  const path = require('path');
  const assert = require('assert');
  const src = fs.readFileSync(path.join(__dirname, '..', 'node_modules', 'mineflayer-navigate', 'index.js'), 'utf8');
  assert.ok(src.includes('var jumpNextAt = 0; // patch43'));
  assert.ok(src.includes('jumpPulseUntil = nowTick + 150;'));
  assert.ok(src.includes('jumpNextAt = nowTick + 150 + 400;'));
  assert.ok(src.includes('var pressJump = btwWantJump && nowTick < jumpPulseUntil;'));
  assert.ok(!/var pressJump = btwTargetUpOne \|\| btwStuck;\s*\n\s*bot\.setControlState\('jump', pressJump\);/.test(src), 'continuous jump removed');
});
