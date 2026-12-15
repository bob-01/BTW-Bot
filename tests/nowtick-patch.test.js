'use strict';

// Регрессионный тест патча №35: `var nowTick = Date.now();` внутри
// monitorMovement (mineflayer-navigate). Без него патч №30 вставляет
// `if (nowTick - lastNodeTime > nodeTimeout)`, а `nowTick` не объявлен →
// ReferenceError внутри setInterval(monitorMovement) → краш/кик после !come.
//
// Изолированный прогон: копируем patch.js + node_modules + нужные файлы во
// временный sandbox и запускаем ТАМ `node patch.js`, чтобы не гонка с другими
// тестами, которые тоже зовут `node patch.js` на реальном node_modules.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PATCH_FILE = path.join(ROOT, 'patch.js');
const REAL_NAV = path.join(ROOT, 'node_modules', 'mineflayer-navigate', 'index.js');

const MONITOR_SIGNATURE = 'function monitorMovement() {';
const DECL = 'var nowTick = Date.now();';
const TIMEOUT_CHECK = 'nowTick - lastNodeTime > nodeTimeout';

// Тело функции по сигнатуре: сбалансированные фигурные скобки.
function extractBody(src, signature) {
  const idx = src.indexOf(signature);
  if (idx === -1) return null;
  let depth = 1;
  let i = idx + signature.length;
  const start = i;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') { depth++; } else if (ch === '}') { depth--; if (depth === 0) return src.slice(start, i); }
  }
  return null;
}

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeSandbox() {
  const tmpRoot = path.join(os.tmpdir(), 'opencode');
  fs.mkdirSync(tmpRoot, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(tmpRoot, 'nowtick-'));
  fs.copyFileSync(PATCH_FILE, path.join(tmp, 'patch.js'));
  for (const f of ['client-patched.js', 'btw-block-names.json']) {
    const src = path.join(ROOT, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmp, f));
  }
  fs.cpSync(path.join(ROOT, 'node_modules'), path.join(tmp, 'node_modules'), { recursive: true });
  return tmp;
}

function runPatch(cwd) {
  execFileSync(process.execPath, ['patch.js'], { cwd, stdio: 'ignore' });
}

function sandboxNav(tmp) {
  return path.join(tmp, 'node_modules', 'mineflayer-navigate', 'index.js');
}

test('патч 35: после node patch.js monitorMovement объявляет nowTick и сохраняет проверку таймаута', () => {
  const tmp = makeSandbox();
  try {
    const nav = sandboxNav(tmp);
    // Симулируем состояние без объявления (как у @reviewer): убираем строку,
    // чтобы тест проверял именно вставку патча №35, а не готовый файл.
    const before = fs.readFileSync(nav, 'utf8');
    fs.writeFileSync(nav, before.replace(/^[ \t]*var nowTick = Date\.now\(\);\r?\n/m, ''));

    runPatch(tmp);
    const src = fs.readFileSync(nav, 'utf8');
    const body = extractBody(src, MONITOR_SIGNATURE);
    assert.ok(body !== null, 'monitorMovement не найдена в mineflayer-navigate/index.js');

    // `var nowTick = Date.now();` объявлен внутри function monitorMovement() {
    assert.ok(body.includes(DECL), `внутри monitorMovement нет '${DECL}'`);
    // объявление идёт раньше использования
    assert.ok(
      body.indexOf(DECL) < body.indexOf(TIMEOUT_CHECK),
      'объявление nowTick должно идти раньше проверки таймаута',
    );

    // Контракт патча №30 сохранён: nowTick - lastNodeTime > nodeTimeout
    assert.ok(body.includes(TIMEOUT_CHECK), `нет проверки '${TIMEOUT_CHECK}'`);
    // nodeTimeout по-прежнему = 2500 / max(0.25, surface) (патч №30)
    assert.match(body, /nodeTimeout\s*=\s*2500\s*\/\s*Math\.max\(0\.25,\s*surface\)/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('патч 35: идемпотентность — повторный node patch.js не дублирует объявление nowTick', () => {
  const tmp = makeSandbox();
  try {
    const nav = sandboxNav(tmp);
    runPatch(tmp);
    const first = fs.readFileSync(nav, 'utf8');
    const firstBody = extractBody(first, MONITOR_SIGNATURE);
    assert.equal(countOccurrences(firstBody, DECL), 1);
    assert.equal(countOccurrences(first, DECL), 1);

    runPatch(tmp); // второй прогон подряд
    const second = fs.readFileSync(nav, 'utf8');
    const secondBody = extractBody(second, MONITOR_SIGNATURE);
    assert.equal(countOccurrences(secondBody, DECL), 1, 'повторный patch.js дублирует nowTick');
    assert.equal(countOccurrences(second, DECL), 1, 'повторный patch.js добавляет лишние вставки');
    assert.equal(second, first, 'повторный patch.js изменяет файл навигации');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('патч 35: monitorMovement оффлайн не бросает ReferenceError (nowTick определён)', async () => {
  const tmp = makeSandbox();
  try {
    const nav = sandboxNav(tmp);
    runPatch(tmp);

    const Vec3 = require(path.join(tmp, 'node_modules', 'vec3')).Vec3;
    const injectNavigate = require(nav); // require mineflayer-navigate/index.js (patched)

    const inject = injectNavigate();
    const bot = {
      entity: { position: new Vec3(0, 0, 0), height: 1.8, onGround: true, velocity: { y: 0 } },
      physics: { surfaceSpeed: 1 },
      blockAt() { return { type: 0, boundingBox: 'empty' }; },
      lookAt() {},
      setControlState() {},
      clearControlStates() {},
    };
    inject(bot);

    const errors = [];
    const onUncaught = (err) => { errors.push(err); };
    process.on('uncaughtException', onUncaught);
    try {
      // непустой маршрут, чтобы monitorMovement реально отработал хотя бы тик
      bot.navigate.walk([new Vec3(1, 0, 1)], () => {});
      await sleep(100); // MONITOR_INTERVAL = 40 мс → несколько тиков
      bot.navigate.stop('test');
      await sleep(0);
    } finally {
      process.removeListener('uncaughtException', onUncaught);
    }

    const nowTickErrors = errors.filter((e) => /nowTick/.test(String(e && e.message ? e.message : e)));
    assert.equal(nowTickErrors.length, 0, `ReferenceError nowTick: ${nowTickErrors.map(String).join('; ')}`);
    // В частности, ни одного ReferenceError 'X is not defined'
    const notDefined = errors.filter((e) => e instanceof ReferenceError || /not defined/.test(String(e)));
    assert.equal(notDefined.length, 0, `ReferenceError: ${notDefined.map(String).join('; ')}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('патч 35: реальный node_modules после node patch.js содержит единственный nowTick в monitorMovement', () => {
  // npm test запускает `node patch.js` перед тестами; здесь проверяем результат.
  const src = fs.readFileSync(REAL_NAV, 'utf8');
  const body = extractBody(src, MONITOR_SIGNATURE);
  assert.ok(body !== null, 'monitorMovement не найдена');
  assert.ok(body.includes(DECL), `внутри monitorMovement нет '${DECL}'`);
  assert.ok(body.includes(TIMEOUT_CHECK), `нет проверки '${TIMEOUT_CHECK}'`);
  assert.equal(countOccurrences(body, DECL), 1);
});
