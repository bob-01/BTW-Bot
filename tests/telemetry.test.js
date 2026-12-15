'use strict';

/*
 * Телеметрия: JSONL-запись, ротация, STATE_DIFF, безопасность fs и обёртки.
 * Реальный бот не запускается: файлы пишутся в os.tmpdir(), боевой
 * logs/telemetry.jsonl тесты не трогают (модуль выключен без sessionStart).
 */

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const telemetry = require('../telemetry');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'btw-telemetry-'));
let fileCounter = 0;

function tempFile(tag) {
  fileCounter++;
  return path.join(tmpRoot, `${tag || 'telemetry'}-${fileCounter}.jsonl`);
}

function readLines(file) {
  return fs.readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

function fakeBot(overrides) {
  const bot = {
    entity: { position: { x: 10.5, y: 64, z: -3.25 } },
    inventory: {
      items: () => [
        { slot: 9, type: 1, count: 5, metadata: 0 },
        { slot: 10, type: 5, count: 2, metadata: 0 },
      ],
    },
    food: 14,
    foodSaturation: 2.5,
    health: 19,
    time: { day: 1000 },
    entities: {},
  };
  return Object.assign(bot, overrides || {});
}

after(() => {
  telemetry.disable();
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
});

test('ACTION_START/ACTION_RESULT пишутся в temp-файл с ok/reason/duration/stateDiff', () => {
  const file = tempFile('actions');
  const started = telemetry.sessionStart({
    path: file, session: 's-actions', rotate: false, itemName: (id) => `item-${id}`,
  });
  assert.equal(started.ok, true);
  assert.equal(started.data.session, 's-actions');

  const bot = fakeBot();
  const demo = telemetry.wrap('demo', (b, n) => ({ ok: true, reason: null, data: { n } }), {
    ctx: (args) => ({ n: args[1] }),
    resultCtx: (r) => ({ resultN: r.data.n }),
  });
  const result = demo(bot, 7);
  assert.equal(result.ok, true);
  assert.equal(result.data.n, 7);

  const lines = readLines(file);
  assert.equal(lines.length, 2);

  assert.equal(lines[0].type, 'ACTION_START');
  assert.equal(lines[0].action, 'demo');
  assert.equal(lines[0].session, 's-actions');
  assert.ok(lines[0].ts > 0);
  assert.equal(lines[0].stateDiff, null);
  assert.deepEqual(lines[0].ctx, { n: 7 });

  assert.equal(lines[1].type, 'ACTION_RESULT');
  assert.equal(lines[1].action, 'demo');
  assert.equal(lines[1].ok, true);
  assert.equal(lines[1].reason, null);
  assert.equal(typeof lines[1].durationMs, 'number');
  assert.ok(lines[1].durationMs >= 0);
  assert.deepEqual(lines[1].ctx, { n: 7, resultN: 7 });
  // snapshot в ACTION_RESULT: еда, насыщение (bot.foodSaturation) и инвентарь.
  assert.ok(lines[1].state, 'state snapshot в ACTION_RESULT');
  assert.equal(lines[1].state.food, 14);
  assert.equal(lines[1].state.saturation, 2.5);
  assert.equal(lines[1].state.health, 19);
  assert.equal(lines[1].state.inventory.length, 2);
  assert.equal(lines[1].state.inventory[0].name, 'item-1');
  // Ничего не изменилось — STATE_DIFF пуст, а не весь инвентарь.
  assert.deepEqual(lines[1].stateDiff, { empty: true });
  telemetry.disable();
});

test('sessionStart ротирует прошлый лог в telemetry_prev.jsonl (перезапись)', () => {
  const file = tempFile('rotate');
  const prev = path.join(path.dirname(file), 'telemetry_prev.jsonl');
  telemetry.sessionStart({ path: file, session: 'first', rotate: false });
  telemetry.record('probe', { n: 1 });
  assert.equal(readLines(file).length, 1);

  const second = telemetry.sessionStart({ path: file, session: 'second' });
  assert.equal(second.ok, true);
  assert.equal(second.data.rotated, true);
  assert.equal(second.data.session, 'second');
  assert.equal(readLines(prev)[0].session, 'first');
  assert.equal(fs.existsSync(file), true);
  assert.equal(fs.readFileSync(file, 'utf8'), '', 'новый файл начинается пустым');

  telemetry.record('probe', { n: 2 });
  const lines = readLines(file);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].session, 'second');
  assert.equal(lines[0].type, 'EVENT');
  assert.equal(lines[0].action, 'probe');
  assert.deepEqual(lines[0].ctx, { n: 2 });
  telemetry.disable();
});

test('TELEMETRY_PATH задаёт файл, если путь не передан явно', () => {
  const file = tempFile('env');
  const previous = process.env.TELEMETRY_PATH;
  process.env.TELEMETRY_PATH = file;
  try {
    const started = telemetry.sessionStart({ session: 'env-session', rotate: false });
    assert.equal(started.data.path, file);
  } finally {
    if (previous === undefined) delete process.env.TELEMETRY_PATH;
    else process.env.TELEMETRY_PATH = previous;
  }
  telemetry.record('env', { ok: true });
  const lines = readLines(file);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].session, 'env-session');
  telemetry.disable();
});

test('STATE_DIFF: добавление/удаление/±count и еда, без полного инвентаря', () => {
  const before = {
    inventory: [{ id: 1, count: 5, name: 'A' }, { id: 2, count: 1, name: 'B' }],
    food: 10, saturation: 2, health: 20,
  };
  const after = {
    inventory: [{ id: 1, count: 3, name: 'A' }, { id: 3, count: 4, name: 'C' }],
    food: 14, saturation: 1.5, health: 18,
  };
  const diff = telemetry.diffSnapshots(before, after);
  assert.deepEqual(diff.added, [{ id: 3, count: 4, name: 'C' }]);
  assert.deepEqual(diff.removed, [{ id: 2, count: 1, name: 'B' }]);
  assert.deepEqual(diff.changed, [{ id: 1, name: 'A', from: 5, to: 3, delta: -2 }]);
  assert.deepEqual(diff.food, { from: 10, to: 14, delta: 4 });
  assert.deepEqual(diff.saturation, { from: 2, to: 1.5, delta: -0.5 });
  assert.deepEqual(diff.health, { from: 20, to: 18, delta: -2 });
  assert.equal(diff.empty, undefined);

  // Без изменений — только маркер empty, а не копия инвентаря.
  assert.deepEqual(telemetry.diffSnapshots(before, before), { empty: true });
  // Нет снапшотов — нет диффа.
  assert.equal(telemetry.diffSnapshots(null, after), null);
  assert.equal(telemetry.diffSnapshots(before, null), null);

  // Стеки одного id складываются до сравнения count.
  const stacked = telemetry.diffSnapshots(
    { inventory: [{ id: 4, count: 2, name: 'D' }, { id: 4, count: 3, name: 'D' }] },
    { inventory: [{ id: 4, count: 5, name: 'D' }] },
  );
  assert.deepEqual(stacked, { empty: true });
});

test('ошибка fs не роняет: init/record/endAction деградируют, console.warn один раз', () => {
  // Родитель пути — обычный файл: mkdir/append гарантированно падают.
  const blocker = path.join(tmpRoot, 'blocker-file');
  fs.writeFileSync(blocker, 'not a directory');
  const broken = path.join(blocker, 'telemetry.jsonl');

  const warned = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warned.push(args.join(' ')); };
  try {
    const started = telemetry.sessionStart({ path: broken, session: 'broken', rotate: false });
    assert.equal(started.ok, false);
    assert.equal(typeof started.reason, 'string');

    assert.doesNotThrow(() => telemetry.record('broken', { x: 1 }));
    assert.doesNotThrow(() => {
      const token = telemetry.startAction('broken-action', null, { bot: fakeBot() });
      telemetry.endAction(token, { ok: false, reason: 'nope' });
    });
    // Обёртка тоже не бросает своих ошибок и возвращает результат функции.
    const wrapped = telemetry.wrap('broken-wrap', (b) => ({ ok: true, data: b ? 1 : 0 }));
    assert.deepEqual(wrapped(fakeBot()), { ok: true, data: 1 });
  } finally {
    console.warn = originalWarn;
    telemetry.disable();
  }
  assert.equal(warned.length, 1, 'предупреждение о fs выводится ровно один раз');
});

test('обёртка сохраняет {ok,reason,data} и пробрасывает throw', () => {
  const file = tempFile('wrap');
  telemetry.sessionStart({ path: file, session: 'wrap', rotate: false });
  const bot = fakeBot();

  const payload = { ok: false, reason: 'nope', data: { x: 1 } };
  const syncFn = telemetry.wrap('sync-op', () => payload);
  const result = syncFn(bot);
  assert.equal(result, payload, 'возвращается тот же объект, не копия');

  const boom = new Error('boom');
  const throwing = telemetry.wrap('throw-op', () => { throw boom; });
  assert.throws(() => throwing(bot), /boom/);

  const results = readLines(file).filter((line) => line.type === 'ACTION_RESULT');
  assert.equal(results.length, 2);
  assert.equal(results[0].action, 'sync-op');
  assert.equal(results[0].ok, false);
  assert.equal(results[0].reason, 'nope');
  assert.equal(results[1].action, 'throw-op');
  assert.equal(results[1].ok, false);
  assert.equal(results[1].reason, 'boom');
  telemetry.disable();
});

test('async-функция остаётся async; rejection пробрасывается и логируется', async () => {
  const file = tempFile('async');
  telemetry.sessionStart({ path: file, session: 'async', rotate: false });
  const bot = fakeBot();

  const asyncFn = telemetry.wrap('async-op', async () => ({ ok: true, data: { n: 1 } }));
  const promise = asyncFn(bot);
  assert.equal(typeof promise.then, 'function', 'вернулся Promise');
  const value = await promise;
  assert.equal(value.ok, true);
  assert.equal(value.data.n, 1);

  const rejecting = telemetry.wrap('async-fail', async () => { throw new Error('reject-me'); });
  await assert.rejects(() => rejecting(bot), /reject-me/);

  const results = readLines(file).filter((line) => line.type === 'ACTION_RESULT');
  assert.equal(results[0].action, 'async-op');
  assert.equal(results[0].ok, true);
  assert.equal(results[1].action, 'async-fail');
  assert.equal(results[1].ok, false);
  assert.equal(results[1].reason, 'reject-me');

  // Синхронная функция не превращается в Promise.
  const syncFn = telemetry.wrap('sync-return', () => 42);
  assert.equal(syncFn(bot), 42);
  telemetry.disable();
});

test('snapshot: food/foodSaturation, время суток, мобы в 15 бл. с именем и дистанцией', () => {
  telemetry.disable(); // snapshot не пишет в файл и работает без сессии
  const bot = fakeBot({
    foodSaturation: 3.5,
    saturation: 999, // такого поля в mineflayer@1.0.0 нет — не должно попасть в снимок
    entities: {
      1: { id: 1, type: 'mob', mobType: 'zombie', position: { x: 12.5, y: 64, z: -3.25 } }, // ровно 2 бл.
      2: { id: 2, type: 'mob', mobTypeId: 50, position: { x: 40, y: 64, z: 0 } }, // далеко
      3: { id: 3, objectType: 'itemStack', position: { x: 11, y: 64, z: -3 } }, // не моб
    },
  });
  const snap = telemetry.snapshot(bot);
  assert.equal(snap.food, 14);
  assert.equal(snap.saturation, 3.5);
  assert.equal(snap.health, 19);
  assert.deepEqual(snap.position, { x: 10.5, y: 64, z: -3.25 });
  assert.equal(snap.timeOfDay, 1000);
  assert.equal(snap.night, false);
  assert.equal(snap.threats.length, 1);
  assert.equal(snap.threats[0].name, 'zombie');
  assert.equal(snap.threats[0].distance, 2);
  assert.deepEqual(snap.threats[0], { name: 'zombie', distance: 2, x: 12.5, y: 64, z: -3.25 });
  assert.deepEqual(
    Object.keys(snap).sort(),
    ['food', 'health', 'inventory', 'night', 'position', 'saturation', 'threats', 'timeOfDay'],
  );

  const night = telemetry.snapshot(fakeBot({ time: { day: 15000 } }));
  assert.equal(night.night, true);
  const earlyMorning = telemetry.snapshot(fakeBot({ time: { day: -700 } }));
  assert.equal(earlyMorning.night, true, 'время < dawn трактуется как ночь (как в index.js)');

  // Без bot/inventory snapshot не бросает и возвращает null/пустые поля.
  assert.equal(telemetry.snapshot(null), null);
  const bare = telemetry.snapshot({});
  assert.deepEqual(bare.inventory, []);
  assert.equal(bare.food, null);
  assert.deepEqual(bare.threats, []);
});

test('recent(): ring buffer последних 10 завершённых действий', () => {
  telemetry.sessionStart({ path: tempFile('ring'), session: 'ring', rotate: false });
  const bot = fakeBot();
  for (let i = 0; i < 12; i++) {
    const token = telemetry.startAction(`a${i}`, null, { bot });
    telemetry.endAction(token, { ok: true, before: null, after: null, stateDiff: null });
  }
  const last = telemetry.recent(10);
  assert.equal(last.length, 10);
  assert.equal(last[0].action, 'a2');
  assert.equal(last[9].action, 'a11');
  assert.equal(last[9].ok, true);
  telemetry.disable();
});

test('index.js/skills: обёртки стоят на реальных функциях, события и ротация подключены', () => {
  const root = path.join(__dirname, '..');
  const indexSrc = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
  const telemetrySrc = fs.readFileSync(path.join(root, 'telemetry.js'), 'utf8');
  const blocksSrc = fs.readFileSync(path.join(root, 'skills', 'blocks.js'), 'utf8');
  const bootstrapSrc = fs.readFileSync(path.join(root, 'skills', 'bootstrap.js'), 'utf8');
  const inventorySrc = fs.readFileSync(path.join(root, 'skills', 'inventory.js'), 'utf8');
  const forageSrc = fs.readFileSync(path.join(root, 'skills', 'forage.js'), 'utf8');
  const fishingSrc = fs.readFileSync(path.join(root, 'skills', 'fishing.js'), 'utf8');

  // Старт сессии и ротация — один раз на процесс, до createBot.
  assert.match(indexSrc, /telemetry\.sessionStart\(\{ itemName \}\)/);
  assert.match(indexSrc, /let telemetryStarted = false;/);

  // EVENT-подписки рядом с существующими обработчиками.
  ['death', 'kicked', 'error', 'end'].forEach((event) => {
    assert.match(indexSrc, new RegExp(`telemetry\\.record\\('${event}'`), `${event} EVENT`);
  });
  assert.match(indexSrc, /recentActions: telemetry\.recent\(10\)/);
  assert.match(indexSrc, /threats: snap\.threats \|\| \[\]/);

  // Обёртки на уровне вызова из index.js (node_modules не патчатся).
  assert.match(indexSrc, /telemetry\.wrap\('goTo'/);
  assert.match(indexSrc, /telemetry\.wrap\('navigate\.to'/);
  assert.match(indexSrc, /telemetry\.wrap\('findApproachPos'/);
  assert.match(indexSrc, /telemetry\.wrap\('digBlockOnce'/);
  assert.match(indexSrc, /telemetry\.startAction\('eat'/);

  // Обёртки на экспортах реальных функций навыков.
  assert.match(blocksSrc, /digBlockFull: telemetry\.wrap\('digBlockFull'/);
  assert.match(bootstrapSrc, /telemetry\.wrap\('craft2x2'/);
  assert.match(bootstrapSrc, /telemetry\.wrap\('craftPointedStick'/);
  assert.match(bootstrapSrc, /telemetry\.wrap\('craftPointedStone'/);
  assert.match(inventorySrc, /equipById: telemetry\.wrap\('equipById'/);
  assert.match(forageSrc, /collectLootOnce: telemetry\.wrap\('collectLootOnce'/);
  assert.match(fishingSrc, /fishOnce: telemetry\.wrap\('fishOnce'/);

  // snapshot: источник насыщения — именно bot.foodSaturation (bot.saturation
  // в mineflayer@1.0.0 не существует; упоминание допустимо только в комментарии).
  assert.match(telemetrySrc, /saturation: numOrNull\(bot\.foodSaturation\)/);
  // Никаких игровых пакетов из телеметрии — только fs.
  assert.ok(!/bot\.writeRaw|client\.write/.test(telemetrySrc));
});

test('sessionStart: ensureFile failure returns honest error and leaves telemetry inactive; no throw', () => {
  const file = tempFile('ensure-file-failure');
  const prev = path.join(path.dirname(file), `ensure-prev-${fileCounter}.jsonl`);
  telemetry.disable();

  const originalOpenSync = fs.openSync;
  fs.openSync = () => { throw new Error('open blocked'); };
  try {
    let result;
    assert.doesNotThrow(() => {
      result = telemetry.sessionStart({ path: file, prevPath: prev, session: 'ensure-file-failure' });
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /open blocked/);
    assert.equal(result.data.active, false);
    assert.equal(telemetry.isActive(), false);
    telemetry.record('session_start'); // no append while inactive
    assert.equal(fs.existsSync(file), false);
  } finally {
    fs.openSync = originalOpenSync;
    telemetry.disable();
  }
});

test('rotation failure preserves current log, returns honest error, never truncates; fs errors do not throw', () => {
  const file = tempFile('rotation-failure');
  const prev = path.join(path.dirname(file), `rotation-prev-${fileCounter}.jsonl`);
  fs.writeFileSync(file, 'CURRENT\n');
  fs.writeFileSync(prev, 'PREVIOUS\n');
  telemetry.disable();

  const originalRename = fs.renameSync;
  const originalUnlink = fs.unlinkSync;
  const originalTruncate = fs.truncateSync;
  let truncateCalled = false;
  fs.renameSync = () => { throw new Error('rename blocked'); };
  fs.unlinkSync = () => { throw new Error('unlink blocked'); };
  fs.truncateSync = () => { truncateCalled = true; };
  try {
    let result;
    assert.doesNotThrow(() => {
      result = telemetry.sessionStart({ path: file, prevPath: prev, session: 'rotation-failure' });
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /rename blocked/);
    assert.equal(result.data.active, false);
    assert.equal(fs.readFileSync(file, 'utf8'), 'CURRENT\n');
    assert.equal(fs.readFileSync(prev, 'utf8'), 'PREVIOUS\n');
    assert.equal(truncateCalled, false);
  } finally {
    fs.renameSync = originalRename;
    fs.unlinkSync = originalUnlink;
    fs.truncateSync = originalTruncate;
    telemetry.disable();
  }
});

