'use strict';

// Патч №46: вода #8/#9 у бортика. Старое определение inWater смотрело только
// блок тела (floor(pos.y + 0.5)): при подъёме из воды у берега тело выходит в
// воздух y=63, подъём vel.y = 2.0 прекращался и бот упирался в бортик высотой
// 1 блок (heartbeat pos.y ~62.49, xzSpeed 0.000). Новое определение учитывает
// блок на уровне ног (floor(pos.y)), поэтому подъём держится, пока ноги в воде.
//
// Тест исполняет РЕАЛЬНЫЙ nextFrame() из node_modules/mineflayer/lib/plugins/
// physics.js (после node patch.js) в VM с настоящим blockAt-миром: вода #8 в
// клетке ног, песок #12 на дне и на берегу. Никаких заглушек на ID блоков.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');
const Vec3 = require('vec3').Vec3;

const ROOT = path.join(__dirname, '..');
const PHYS_FILE = path.join(ROOT, 'node_modules', 'mineflayer', 'lib', 'plugins', 'physics.js');
const WATER_SPRING = 8;
const WATER_FLOWING = 9;
const SAND = 12;

// nextFrame() — внутренняя функция inject(); достаём её, добавляя экспорт
// ровно в одной точке реального файла (bot.physics = physics;), тело физики
// не меняется.
function loadPhysics(source) {
  const marker = 'bot.physics = physics;';
  assert.ok(source.includes(marker), 'physics.js: нет точки установки bot.physics');
  const instrumented = source.replace(marker,
    `${marker} bot.__test = { nextFrame: nextFrame, physics: physics };`);
  const m = new Module(PHYS_FILE, null);
  m.filename = PHYS_FILE;
  m.paths = Module._nodeModulePaths(path.dirname(PHYS_FILE));
  m._compile(instrumented, PHYS_FILE);
  return m.exports;
}

// x = 0 — столб воды: дно песок y=61, вода y=62, выше воздух.
// x = 1..8 — берег: песок y=61..62, верх берега ровно y=63.0.
function makeWorld() {
  const solid = new Set(['0,61,0']);
  for (let x = 1; x <= 8; x++) { solid.add(`${x},61,0`); solid.add(`${x},62,0`); }
  const water = new Set(['0,62,0']);
  return function blockAt(v) {
    const x = Math.floor(v.x), y = Math.floor(v.y), z = Math.floor(v.z);
    const key = `${x},${y},${z}`;
    if (solid.has(key)) return { type: SAND, boundingBox: 'block', height: 1 };
    if (water.has(key)) return { type: WATER_SPRING, boundingBox: 'none', height: 1 };
    return { type: 0, boundingBox: 'empty', height: 0 };
  };
}

function makeBot(blockAt, startY) {
  return {
    entity: {
      id: 1, position: new Vec3(0.5, startY, 0.5), velocity: new Vec3(0, 0, 0),
      yaw: -Math.PI / 2, pitch: 0, height: 1.62, onGround: true,
    },
    health: 20, food: 20,
    blockAt,
    client: { on() {}, write() {} },
    on() {}, emit() {},
  };
}

function runFrames(source, opts) {
  const inject = loadPhysics(source);
  const blockAt = makeWorld();
  const bot = makeBot(blockAt, opts.startY);
  inject(bot);
  bot.setControlState('forward', true);
  const frames = [];
  let maxY = bot.entity.position.y;
  for (let i = 0; i < opts.frames; i++) {
    bot.__test.nextFrame(opts.dt);
    const pos = bot.entity.position;
    maxY = Math.max(maxY, pos.y);
    frames.push({
      x: pos.x, y: pos.y, vy: bot.entity.velocity.y,
      inWater: bot.physics.inWater,
      feet: blockAt(new Vec3(pos.x, pos.y, pos.z)).type,
      body: blockAt(new Vec3(pos.x, pos.y + 0.5, pos.z)).type,
    });
  }
  return { bot, frames, maxY };
}

test('patch46: у бортика inWater считается по ногам — подъём vel.y=2.0 не обрывается на y=63', () => {
  const source = fs.readFileSync(PHYS_FILE, 'utf8');
  assert.match(source, /var feetBlock = bot\.blockAt\(new Vec3\(Math\.floor\(pos\.x\), Math\.floor\(pos\.y\), Math\.floor\(pos\.z\)\)\)/);
  assert.match(source, /BTW patch 46: inWater учитывает блок на уровне ног/);

  const { frames } = runFrames(source, { startY: 62.0, frames: 60, dt: 0.02 });

  // Ключевой кадр бага: ноги ещё в воде y=62, тело уже в воздухе y=63.
  const critical = frames.filter((f) => f.y > 62.5 && f.y < 63.0 && f.feet === WATER_SPRING);
  assert.ok(critical.length > 0, 'не достигли критической высоты 62.5..63.0 (подъём из воды сломан)');
  for (const f of critical) {
    // Тело (floor(y+0.5)) в этот момент НЕ вода — именно это ломало старое условие.
    assert.ok(f.body !== WATER_SPRING && f.body !== WATER_FLOWING,
      `на y=${f.y.toFixed(3)} блок тела должен быть не водой, иначе кейс не воспроизводит баг`);
    assert.equal(f.inWater, true, `inWater=false на y=${f.y.toFixed(3)} при ногах в воде #${WATER_SPRING}`);
    assert.ok(f.vy >= 2.0 - 1e-9, `подъём оборван: vel.y=${f.vy} на y=${f.y.toFixed(3)}`);
  }

  // Старое условие (только тело) на том же мире даёт false — доказательство причины.
  const probeWorld = makeWorld();
  const criticalY = critical[0].y;
  const bodyType = probeWorld(new Vec3(0.68, criticalY + 0.5, 0.5)).type;
  assert.equal(bodyType === WATER_SPRING || bodyType === WATER_FLOWING, false);
  const feetType = probeWorld(new Vec3(0.68, criticalY, 0.5)).type;
  assert.equal(feetType, WATER_SPRING);
});

test('patch46: бот выходит из воды на берег (верх y=63) и не «висит» на суше', () => {
  const source = fs.readFileSync(PHYS_FILE, 'utf8');
  const { bot, maxY } = runFrames(source, { startY: 62.0, frames: 120, dt: 0.02 });
  assert.ok(maxY >= 63.0, `максимальный подъём ${maxY.toFixed(3)} < 63.0 (застрял у бортика)`);
  assert.ok(bot.entity.position.x > 1.3, `бот не зашёл на берег: x=${bot.entity.position.x.toFixed(3)}`);
  assert.ok(bot.entity.position.y >= 62.99, `бот не стоит на берегу: y=${bot.entity.position.y.toFixed(3)}`);
  assert.equal(bot.physics.inWater, false, 'на суше y=63 inWater должен быть false');
  assert.equal(bot.entity.onGround, true);

  // Вода #9 (текущая) тоже считается водой на уровне ног.
  const fill = fs.readFileSync(PHYS_FILE, 'utf8');
  const inject = loadPhysics(fill);
  const blockAt = (v) => {
    const y = Math.floor(v.y);
    if (y === 62) return { type: WATER_FLOWING, boundingBox: 'none', height: 1 };
    if (y === 61) return { type: SAND, boundingBox: 'block', height: 1 };
    return { type: 0, boundingBox: 'empty', height: 0 };
  };
  const bot2 = makeBot(blockAt, 62.6);
  inject(bot2);
  bot2.setControlState('forward', true);
  bot2.__test.nextFrame(0.02);
  assert.equal(bot2.physics.inWater, true);
  assert.ok(bot2.entity.velocity.y >= 2.0 - 1e-9);
});

test('patch46: на суше без воды inWater=false и гравитация работает', () => {
  const source = fs.readFileSync(PHYS_FILE, 'utf8');
  const inject = loadPhysics(source);
  const blockAt = (v) => {
    const y = Math.floor(v.y);
    if (y === 62) return { type: SAND, boundingBox: 'block', height: 1 };
    return { type: 0, boundingBox: 'empty', height: 0 };
  };
  const bot = makeBot(blockAt, 63.0);
  inject(bot);
  bot.setControlState('forward', true);
  bot.entity.velocity.y = 0;
  bot.__test.nextFrame(0.02);
  assert.equal(bot.physics.inWater, false, 'на суше бот не должен считаться в воде');
  assert.ok(bot.entity.position.y <= 63.001 + 1e-9,
    `на суше бот поднялся (всплыл): y=${bot.entity.position.y}`);
  assert.ok(bot.entity.velocity.y <= 0, `гравитация не применилась: vy=${bot.entity.velocity.y}`);

  // В воздухе над сушей гравитация явно тянет вниз (нет ложного всплытия).
  const botAir = makeBot(blockAt, 64.0);
  inject(botAir);
  botAir.setControlState('forward', true);
  botAir.__test.nextFrame(0.02);
  assert.equal(botAir.physics.inWater, false);
  assert.ok(botAir.entity.velocity.y < 0, `гравитация не применилась: vy=${botAir.entity.velocity.y}`);
});

test('patch46: node patch.js идемпотентен — один маркер и один feetBlock', () => {
  const before = fs.readFileSync(PHYS_FILE, 'utf8');
  execFileSync(process.execPath, ['patch.js'], { cwd: ROOT, stdio: 'ignore' });
  const after = fs.readFileSync(PHYS_FILE, 'utf8');
  assert.equal(after, before, 'повторный node patch.js изменил physics.js');

  const count = (text, needle) => text.split(needle).length - 1;
  assert.equal(count(after, 'BTW patch 46: inWater учитывает блок на уровне ног'), 1);
  assert.equal(count(after, 'var feetBlock ='), 1);
  assert.equal(count(after, 'var inWater = !!(bodyBlock'), 1);
  // Патчи 31/38 не откатываются.
  assert.equal(count(after, 'BTW patch: water ledge assist (tick)'), 1);
  assert.equal(count(after, 'stepHeight: 0.5'), 1);
  assert.equal(count(after, 'if (controlState.forward || controlState.jump) vel.y = Math.max(vel.y, 2.0);'), 1);
  assert.ok(fs.readFileSync(path.join(ROOT, 'patch.js'), 'utf8').includes('// --- 46. physics.js: inWater по блоку ног'));
});
