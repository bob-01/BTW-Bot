'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Vec3 = require('../node_modules/vec3').Vec3;
const injectNavigate = require('../node_modules/mineflayer-navigate')();

const NAV_SOURCE = fs.readFileSync(
  path.join(__dirname, '..', 'node_modules', 'mineflayer-navigate', 'index.js'),
  'utf8'
);

const PASSABLE = [31, 37, 38, 39, 40, 6, 78, 50, 106, 111, 1033, 1057];

function key(p) { return `${p.x},${p.y},${p.z}`; }
function block(type, boundingBox) { return { type, boundingBox }; }
function emptyBlock() { return block(0, 'empty'); }
function solidBlock(type) { return block(type || 1, 'block'); }

function physicalWorld(physical, specialEmptyCells) {
  const physicalKeys = new Set(physical.map((p) => key(p))); // cells with solid floor/blocks
  const special = new Map((specialEmptyCells || []).map(([p, b]) => [key(p), b]));
  return (p) => {
    const k = key(p);
    if (special.has(k)) return special.get(k);
    if (physicalKeys.has(k)) return solidBlock(1);
    return emptyBlock();
  };
}

function makeBot(physical, start, specialEmptyCells) {
  const bot = {
    entity: { position: new Vec3(start[0], start[1], start[2]), height: 1.8, onGround: true },
    blockAt: physicalWorld(physical, specialEmptyCells),
    clearControlStates() {},
    setControlState() {},
    lookAt() {},
  };
  injectNavigate(bot);
  return bot;
}

function outputCell(result, x, y, z) {
  return (result.path || []).some((p) =>
    Math.floor(p.x) === x && Math.floor(p.y) === y && Math.floor(p.z) === z);
}

function firstMoveIsCell(result, x, y, z) {
  const p = (result.path || [])[1];
  return !!p && Math.floor(p.x) === x && Math.floor(p.y) === y && Math.floor(p.z) === z;
}

test('patch36: все вставки присутствуют ровно один раз', () => {
  const markers = [
    'BTW patch 36: визуальные блоки без коллизии.',
    'BTW patch 36: conditional jump for +1 target or bot stuck.',
    'BTW patch 36: diagonal moves require both orthogonal cells free.',
    'function distanceFuncWithTrails(nodeA, nodeB) {',
    'distance: distanceFuncWithTrails,',
    'if (btwTrails && btwTrails[btwTrailKey(nodeB.point)]) btwDistance *= 0.3;',
    'BTW patch 36: tooFar requires at least one walkable step.',
    'if (!results.path || results.path.length <= 1) {',
    'bot.navigate.emit("cannotFind", results.path || []);',
    "if (reason !== 'arrived') return;",
    'currentPosition.x - partialStartPosition.x,',
    'if (movedXZ < 0.25) {',
  ];
  for (const marker of markers) {
    assert.equal(NAV_SOURCE.split(marker).length - 1, 1, `маркер не один: ${marker}`);
  }
});

test('patch36: все проходимые ID перечислены; blocksToAvoid не отключается', () => {
  const match = NAV_SOURCE.match(/var BTW_PASSABLE_IDS = \{([\s\S]*?)\};/);
  assert.ok(match, 'нет BTW_PASSABLE_IDS');
  for (const id of PASSABLE) {
    assert.match(match[1], new RegExp(`(^|[,\\s])${id}: true`), `ID ${id}`);
  }
  assert.match(NAV_SOURCE, /if \(!block \|\| bot\.navigate\.blocksToAvoid\[block\.type\]\) return false;/);
});

test('patch36: снег #78 считается проходимым даже при boundingBox=block', () => {
  const physical = [new Vec3(0, 63, 0), new Vec3(1, 63, 0)];
  const bot = makeBot(physical, [0, 64, 0], []);
  const oldBlockAt = bot.blockAt;
  bot.blockAt = (p) => {
    if (p.x === 1 && p.y === 64 && p.z === 0) return solidBlock(78);
    return oldBlockAt(p);
  };
  const result = bot.navigate.findPathSync(new Vec3(1, 64, 0), {});
  assert.equal(result.status, 'success');
  assert.ok(outputCell(result, 1, 64, 0));
});

test('patch36: диагональ разрешена только если оба ортогональных блока свободны', () => {
  function run(blockedCorner) {
    const physical = [new Vec3(0, 63, 0), new Vec3(1, 63, 1)];
    if (blockedCorner === 'x') physical.push(new Vec3(1, 64, 0)); // orthX
    if (blockedCorner === 'z') physical.push(new Vec3(0, 64, 1)); // orthZ
    const bot = makeBot(physical, [0, 64, 0], []);
    return bot.navigate.findPathSync(new Vec3(1, 64, 1), {});
  }

  const ok = run(null);
  assert.ok(firstMoveIsCell(ok, 1, 64, 1), 'диагональ со свободными ортогональными блоками');
  assert.ok(!firstMoveIsCell(run('x'), 1, 64, 1), 'занятый orthX запрещает диагональ');
  assert.ok(!firstMoveIsCell(run('z'), 1, 64, 1), 'занятый orthZ запрещает диагональ');
});

test('patch36: water/lava max penalty #8/#9/#10/#11 в клетке, над ней и под ней', () => {
  const vm = require('vm');
  const start = NAV_SOURCE.indexOf('function btwTrailKey(pt) {');
  const end = NAV_SOURCE.indexOf('function distanceFunc(', start);
  assert.ok(start !== -1 && end !== -1, 'нет distance helpers');
  const helperSource = NAV_SOURCE.slice(start, end);
  const sandbox = { currentBot: null };
  vm.runInNewContext(`${helperSource}; this.distanceFuncWithTrails = distanceFuncWithTrails;`, sandbox);
  const point = new Vec3(1, 64, 1);
  const nodeAPoint = new Vec3(0, 64, 0);
  nodeAPoint.distanceTo = () => 4;
  const nodeA = { point: nodeAPoint };
  const nodeB = { point, threatPenalty: 0 };

  for (const id of [8, 9, 10, 11]) {
    for (const where of ['cell', 'above', 'below']) {
      sandbox.currentBot = {
        navigate: { trails: {} },
        blockAt(p) {
          const inCell = p.x === 1 && p.y === 64 && p.z === 1;
          const inAbove = p.x === 1 && p.y === 65 && p.z === 1;
          const inBelow = p.x === 1 && p.y === 63 && p.z === 1;
          const wanted = where === 'cell' ? inCell : where === 'above' ? inAbove : inBelow;
          return wanted ? { type: id, boundingBox: 'empty' } : { type: 0, boundingBox: 'empty' };
        },
      };
      assert.equal(sandbox.distanceFuncWithTrails(nodeA, nodeB), 10000, `ID ${id} ${where}`);
    }
  }

  sandbox.currentBot = { navigate: { trails: { '1,64,1': 1 } }, blockAt: () => ({ type: 0 }) };
  assert.equal(sandbox.distanceFuncWithTrails(nodeA, nodeB), 1.2, 'trail discount on clean cell');
});

test('patch36: safe descent 2–3 открыт, drop>=4 остаётся запрещён', () => {
  assert.match(NAV_SOURCE, /if \(blockF\.physical && \(hasExitFrom\(bot, pointE\) \|\| isGoalPoint\(bot, pointE\)\)\)/);
  assert.match(NAV_SOURCE, /if \(blockG\.physical && \(hasExitFrom\(bot, pointF\) \|\| isGoalPoint\(bot, pointF\)\)\)/);
  assert.match(NAV_SOURCE, /canPushDiagonalDy\(-2, true\)/);
  assert.match(NAV_SOURCE, /canPushDiagonalDy\(-3, true\)/);
  assert.doesNotMatch(NAV_SOURCE, /canPushDiagonalDy\(-4/);
  assert.doesNotMatch(NAV_SOURCE, /if \(false && blockG\.physical\)/);
  assert.doesNotMatch(NAV_SOURCE, /if \(false && blockF\.physical\)/);
});

async function jumpForTargetHeight(deltaY) {
  const calls = [];
  const bot = makeBot([], [0, 64, 0]);
  bot.setControlState = (name, value) => { if (name === 'jump') calls.push(!!value); };
  // Current XZ center is 0.5,0.5; target XZ is one cell east.
  bot.entity.position.x = 0.5; bot.entity.position.y = 64; bot.entity.position.z = 0.5;
  const target = new Vec3(1.5, 64 + deltaY, 0.5);
  bot.navigate.walk([target], () => {});
  await new Promise((resolve) => setTimeout(resolve, 80)); // before 250ms stuck sample
  bot.navigate.stop('interrupted');
  return calls.some(Boolean);
}

test('patch36: jump-порог +1 срабатывает, +0.5/другие высоты не срабатывают', async () => {
  assert.equal(await jumpForTargetHeight(0), false);
  assert.equal(await jumpForTargetHeight(0.5), false, 'авто-шаг +0.5 не требует jump');
  assert.equal(await jumpForTargetHeight(1), true, 'цель +1 включает jump');
  assert.equal(await jumpForTargetHeight(1.1), false, 'цель +1.1 не считается +1');
  assert.equal(await jumpForTargetHeight(-1), false, 'спуск не включает jump');
});

test('patch36: jump только для +1/stuck, непрерывный jump заменён пульсом (patch43)', () => {
  assert.doesNotMatch(NAV_SOURCE, /bot\.setControlState\('jump', false\);/);
  assert.doesNotMatch(NAV_SOURCE, /bot\.setControlState\('jump', true\);/);
  assert.match(NAV_SOURCE, /var btwTargetUpOne = \(nextPoint\.y - Math\.floor\(currentPosition\.y\) === 1\) && btwHorizontalDist < 1\.9;/);
  assert.match(NAV_SOURCE, /var btwStuck = lastSpeedCheckValid && btwHorizontalDist > 0\.1 && lastXZSpeed < 0\.05;/);
  assert.match(NAV_SOURCE, /var btwWantJump = btwTargetUpOne \|\| btwStuck;/); // same condition, pulse-gated
  assert.match(NAV_SOURCE, /jumpPulseUntil = nowTick \+ 150;/); // 150 ms ON
  assert.match(NAV_SOURCE, /jumpNextAt = nowTick \+ 150 \+ 400;/); // then 400 ms OFF
  assert.match(NAV_SOURCE, /var pressJump = btwWantJump && nowTick < jumpPulseUntil;/);
  assert.match(NAV_SOURCE, /bot\.setControlState\('jump', pressJump\);/);
});
