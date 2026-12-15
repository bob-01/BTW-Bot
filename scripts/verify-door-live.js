'use strict';

/*
 * scripts/verify-door-live.js — живая проверка двери #1036 (2081,68,1048).
 *
 * НЕ запускает watch.js/index.js. Работает с уже запущенным ботом.
 * Шлёт команды через bot-command.txt (уникальный хвост пробелов), читает
 * логи watch-*.log и bot-heartbeat.json.
 *
 * Выход: 0 — оба прохода PASS, 1 — любой FAIL, 2 — бот оффлайн.
 * Отчёт пишется в logs/verify-door-live-report.txt (append, UTF-8) и
 * дублируется в консоль.
 *
 * Чистые функции evaluateTransit / countDoorPackets / countOpenSent
 * экспортируются при require.main !== module для тестирования без бота.
 */

const fs = require('fs');
const path = require('path');

const ROOT = process.cwd();
const LOGS_DIR = path.join(ROOT, 'logs');
const HEARTBEAT_PATH = path.join(ROOT, 'bot-heartbeat.json');
const COMMAND_PATH = path.join(ROOT, 'bot-command.txt');
const REPORT_PATH = path.join(LOGS_DIR, 'verify-door-live-report.txt');

const DOOR_X = 2081;
const DOOR_Z = 1048;
const DOOR_CENTER_X = 2081.5;
const INSIDE_POINT = { x: 2087, y: 67, z: 1044 }; // x > 2081.5 (сторона укрытия)
const OUTSIDE_POINT = { x: 2074, y: 69, z: 1052 }; // x < 2081.5 (улица)
const START_RADIUS = 6; // бот должен быть в 6 бл. от своей стартовой точки

const FRESHNESS_MS = 5 * 60 * 1000; // лог не старше 5 мин
const HEARTBEAT_MAX_AGE_MS = 10 * 1000; // heartbeat не старше 10 с
const WAIT_THRESHOLD_MS = 60 * 1000; // ждать порог/прибытие до 60 с
const WAIT_POSITION_MS = 20 * 1000; // ждать позиции у цели до 20 с
const POLL_MS = 500;

let commandCounter = 0;

function now() { return Date.now(); }

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

let reportLines = [];

function consoleOut(msg) {
  process.stdout.write(msg + '\n');
  reportLines.push(msg);
}

function flushReport() {
  try {
    fs.appendFileSync(REPORT_PATH, reportLines.join('\n') + '\n', { encoding: 'utf8' });
  } catch (_) {
    // отчёт неcritical
  }
  reportLines = [];
}

// ---------- чистые функции для тестирования ----------

function countOpenSent(segment) {
  if (typeof segment !== 'string') return 0;
  const lines = segment.split(/\r?\n/);
  let n = 0;
  for (const line of lines) {
    if (/SENT intent=open/.test(line)) n++;
  }
  return n;
}

function countDoorPackets(segment) {
  if (typeof segment !== 'string') return 0;
  const lines = segment.split(/\r?\n/);
  let n = 0;
  for (const line of lines) {
    if (
      /\[intercept\] client\.write 0xf/.test(line) &&
      /"x":2081/.test(line) &&
      /"z":1048/.test(line)
    ) {
      n++;
    }
  }
  return n;
}

function evaluateTransit(segment) {
  if (typeof segment !== 'string') {
    return { ok: false, reason: 'segment не строка', openClicks: 0, doorPackets: 0 };
  }
  const openClicks = countOpenSent(segment);
  const doorPackets = countDoorPackets(segment);
  const lines = segment.split(/\r?\n/);
  const hasThreshold = lines.some((l) => /порог пересечён/.test(l));
  const hasClosed =
    lines.some((l) => /дверь: закрыта \(0x35\)/.test(l)) ||
    lines.some((l) => /дверь: 0x35 не пришёл, считаем закрытой/.test(l));
  const hasBad = lines.some(
    (l) =>
      /дверь: закрытие не отправлено — вне радиуса/.test(l) ||
      /дверь: закрытие не подтверждено/.test(l) ||
      /watchdog — не пересекли/.test(l) ||
      /Rule3 — один корректирующий клик/.test(l) ||
      /ОШИБКА — порог не пересечён/.test(l)
  );
  const result = { ok: true, openClicks, doorPackets, reason: null };
  if (openClicks !== 1) {
    result.ok = false;
    result.reason = `SENT intent=open=${openClicks}, ожидалось 1`;
  }
  if (result.ok && doorPackets !== 2) {
    result.ok = false;
    result.reason = `client.write 0xf (x=2081,z=1048)=${doorPackets}, ожидалось 2`;
  }
  if (result.ok && !hasThreshold) {
    result.ok = false;
    result.reason = 'нет «порог пересечён»';
  }
  if (result.ok && !hasClosed) {
    result.ok = false;
    result.reason = 'нет подтверждения закрытия двери (0x35 / считаем закрытой)';
  }
  if (result.ok && hasBad) {
    result.ok = false;
    result.reason = 'обнаружен запрещённый паттерн в логе';
  }
  return result;
}

// ---------- работа с файлами / ботом ----------

function listWatchLogs() {
  try {
    return fs.readdirSync(LOGS_DIR)
      .filter((name) => /^watch-.*\.log$/.test(name))
      .map((name) => {
        const full = path.join(LOGS_DIR, name);
        const stat = fs.statSync(full);
        return { name, full, mtime: stat.mtimeMs, size: stat.size };
      });
  } catch (_) {
    return [];
  }
}

function freshestWatchLog() {
  const logs = listWatchLogs();
  if (logs.length === 0) return null;
  logs.sort((a, b) => b.mtime - a.mtime);
  const fresh = logs[0];
  if (now() - fresh.mtime > FRESHNESS_MS) return null;
  return fresh.full;
}

function readHeartbeat() {
  try {
    return JSON.parse(fs.readFileSync(HEARTBEAT_PATH, 'utf8'));
  } catch (_) {
    return null;
  }
}

function sendCommand(cmd) {
  commandCounter += 1;
  const tail = ' '.repeat(commandCounter);
  const text = cmd + tail + '\n';
  fs.writeFileSync(COMMAND_PATH, text, { encoding: 'utf8' });
  return text;
}

function getLineCount(filePath) {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    return content.split(/\r?\n/).length;
  } catch (_) {
    return 0;
  }
}

function readNewSegment(filePath, fromLine) {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split(/\r?\n/);
    // fromLine — 1-based количество строк до начала; slice от fromLine-1
    const newLines = lines.slice(Math.max(0, fromLine - 1));
    return newLines.join('\n');
  } catch (_) {
    return '';
  }
}

async function waitForPattern(logPath, fromLine, patterns, timeoutMs) {
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    await sleep(POLL_MS);
    const segment = readNewSegment(logPath, fromLine);
    for (const p of patterns) {
      if (p.test(segment)) return { found: true, segment };
    }
  }
  return { found: false, segment: readNewSegment(logPath, fromLine) };
}

async function waitForPosition(hbPath, target, timeoutMs) {
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    await sleep(POLL_MS);
    const hb = readHeartbeat();
    if (!hb || !hb.position) continue;
    const dx = hb.position.x - target.x;
    const dz = hb.position.z - target.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= 3) return { ok: true, dist, pos: hb.position };
  }
  const hb = readHeartbeat();
  const dist = hb && hb.position
    ? Math.hypot(hb.position.x - target.x, hb.position.z - target.z)
    : null;
  return { ok: false, dist, pos: hb && hb.position ? hb.position : null };
}

function parseMetaFromAt(segment) {
  const m = segment.match(/meta=(\d+)/);
  return m ? Number(m[1]) : null;
}

// ---------- основной сценарий ----------

async function runPass(logPath, fromLine, goCmd, targetPoint, passName) {
  consoleOut(`\n=== ${passName}: !go ${goCmd} ===`);

  //.send !go
  sendCommand(goCmd);

  // ждать порог пересечён, затем прибытие
  const threshold = await waitForPattern(
    logPath,
    fromLine,
    [/порог пересечён/],
    WAIT_THRESHOLD_MS
  );
  if (!threshold.found) {
    consoleOut(`FAIL ${passName}: «порог пересечён» не появился за ${WAIT_THRESHOLD_MS / 1000} с`);
    return { pass: passName, ok: false, reason: 'порог не появился', openClicks: 0, doorPackets: 0 };
  }
  consoleOut(`OK ${passName}: «порог пересечён» найден`);

  const arrival = await waitForPattern(
    logPath,
    fromLine,
    [/навигация остановлена: arrived/, /навигация завершилась/],
    WAIT_THRESHOLD_MS
  );
  if (!arrival.found) {
    consoleOut(`FAIL ${passName}: «навигация остановлена/завершилась» не появилась за ${WAIT_THRESHOLD_MS / 1000} с`);
    return { pass: passName, ok: false, reason: 'нет прибытия', openClicks: 0, doorPackets: 0 };
  }
  consoleOut(`OK ${passName}: прибытие подтверждено`);

  // ждать позиции у цели (heartbeat ±3 бл., до 20 с)
  const pos = await waitForPosition(HEARTBEAT_PATH, targetPoint, WAIT_POSITION_MS);
  if (!pos.ok) {
    consoleOut(`WARN ${passName}: бот не дошёл до цели ±3 бл. (dist=${pos.dist})`);
  } else {
    consoleOut(`OK ${passName}: бот у цели, dist=${pos.dist.toFixed(2)}`);
  }

  // оценить сегмент только этого прохода
  const res = evaluateTransit(arrival.segment);
  if (res.ok) {
    consoleOut(`PASS ${passName}: openClicks=${res.openClicks}, doorPackets=${res.doorPackets}`);
  } else {
    consoleOut(`FAIL ${passName}: ${res.reason} (openClicks=${res.openClicks}, doorPackets=${res.doorPackets})`);
  }
  return { pass: passName, ok: res.ok, reason: res.reason, openClicks: res.openClicks, doorPackets: res.doorPackets };
}

async function main() {
  let exitCode = 0;

  // 1. Найти актуальный лог
  const logPath = process.env.BOT_LOG || freshestWatchLog();
  if (!logPath) {
    const msg = 'Бот оффлайн: не найден свежий лог logs/watch-*.log (< 5 мин). Укажите BOT_LOG или запустите бота.';
    consoleOut(msg);
    flushReport();
    process.exit(2);
  }
  consoleOut(`Лог: ${logPath}`);

  // 2. Проверить heartbeat
  const hb = readHeartbeat();
  if (!hb) {
    const msg = 'Бот оффлайн: не прочитать bot-heartbeat.json';
    consoleOut(msg);
    flushReport();
    process.exit(2);
  }
  if (hb.spawned !== true || hb.alive !== true) {
    const msg = 'Бот оффлайн: heartbeat spawned/alive не true';
    consoleOut(msg);
    flushReport();
    process.exit(2);
  }
  const hbAge = now() - Number(hb.time || 0);
  if (!Number.isFinite(hb.time) || hbAge > HEARTBEAT_MAX_AGE_MS) {
    const msg = `Бот оффлайн: heartbeat устарел на ${hbAge} мс`;
    consoleOut(msg);
    flushReport();
    process.exit(2);
  }
  consoleOut(`Heartbeat OK: spawned=${hb.spawned}, alive=${hb.alive}, возраст=${hbAge} мс`);

  // 3. !at 2081 68 1048 — проверить meta двери
  const atLineCount = getLineCount(logPath);
  sendCommand('!at 2081 68 1048');
  const atResp = await waitForPattern(logPath, atLineCount, [/at 2081,68,1048:/, /блок #1036/, /meta=(\d+)/], WAIT_THRESHOLD_MS);
  const meta = parseMetaFromAt(atResp.segment);
  if (meta === null) {
    const msg = 'Не удалось прочитать meta двери из лога после !at';
    consoleOut(`FAIL: ${msg}`);
    flushReport();
    process.exit(1);
  }
  consoleOut(`!at 2081 68 1048 → meta=${meta}`);
  if ((meta & 0x04) !== 0) {
    const msg = `Дверь открыта (meta=${meta}, бит 0x04). Закройте дверь в игре и перезапустите бота (свежий чанк). Скрипт не чинит дверь сам.`;
    consoleOut(`FAIL: ${msg}`);
    flushReport();
    process.exit(1);
  }
  consoleOut('Дверь закрыта (bit 0x04 не установлен) — можно продолжать');

  // 4. Сторона бота по heartbeat x относительно 2081.5
  const botX = Number(hb.position && hb.position.x);
  const onRight = Number.isFinite(botX) && botX > DOOR_CENTER_X;
  const startPoint = onRight ? INSIDE_POINT : OUTSIDE_POINT;
  const targetPoint = onRight ? OUTSIDE_POINT : INSIDE_POINT;
  const sideName = onRight ? 'внутри (x>2081.5)' : 'снаружи (x<2081.5)';
  consoleOut(`Бот сбоку ${sideName}, x=${botX}`);

  // бот должен быть в 6 бл. от своей стартовой точки
  const startDist = Math.hypot(botX - startPoint.x, Number(hb.position.z) - startPoint.z);
  if (!Number.isFinite(botX) || startDist > START_RADIUS) {
    const msg = `Бот не у стартовой точки своей стороны (${startPoint.x},${startPoint.y},${startPoint.z}), dist=${startDist.toFixed(2)}. Подойдите к двери со своей стороны и запустите снова.`;
    consoleOut(`FAIL: ${msg}`);
    flushReport();
    process.exit(1);
  }
  consoleOut(`Бот у стартовой точки своей стороны, dist=${startDist.toFixed(2)}`);

  // 5. Проход 1: startPoint → targetPoint
  const fromLine1 = getLineCount(logPath);
  const goCmd1 = `!go ${targetPoint.x} ${targetPoint.y} ${targetPoint.z}`;
  const pass1 = await runPass(logPath, fromLine1, goCmd1, targetPoint, 'проход 1');
  if (!pass1.ok) exitCode = 1;

  // 6. Проход 2: targetPoint → startPoint (обратно, дверь снова закрыта)
  const fromLine2 = getLineCount(logPath);
  const goCmd2 = `!go ${startPoint.x} ${startPoint.y} ${startPoint.z}`;
  const pass2 = await runPass(logPath, fromLine2, goCmd2, startPoint, 'проход 2');
  if (!pass2.ok) exitCode = 1;

  // Итог
  const bothOk = pass1.ok && pass2.ok;
  const verdict = bothOk ? 'PASS' : 'FAIL';
  consoleOut(`\n=== ИТОГ: ${verdict} ===`);
  consoleOut(`Проход 1: ${pass1.ok ? 'PASS' : 'FAIL'} (openClicks=${pass1.openClicks}, doorPackets=${pass1.doorPackets})${pass1.reason ? ' — ' + pass1.reason : ''}`);
  consoleOut(`Проход 2: ${pass2.ok ? 'PASS' : 'FAIL'} (openClicks=${pass2.openClicks}, doorPackets=${pass2.doorPackets})${pass2.reason ? ' — ' + pass2.reason : ''}`);

  flushReport();
  process.exit(bothOk ? 0 : 1);
}

if (require.main === module) {
  main().catch((err) => {
    consoleOut(`Фатальная ошибка: ${err && err.message ? err.message : String(err)}`);
    flushReport();
    process.exit(2);
  });
}

module.exports = {
  countOpenSent,
  countDoorPackets,
  evaluateTransit,
  readHeartbeat,
  freshestWatchLog,
  sendCommand,
  parseMetaFromAt,
};
