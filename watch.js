'use strict';

// Ждёт появления LAN-сервера и сам запускает бота с актуальным портом.
// Порт меняется при каждом открытии LAN-мира, поэтому гонка «проверил —
// открыл заново» больше не страшна: как только сервер отвечает, бот стартует.

const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const mc = require('minecraft-protocol');
const cfg = require('./config');
const { detectLanPort } = require('./lan-port');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Интегрированный сервер на паузе принимает TCP, но не отвечает на пинг.
// Это частая причина «бот не подключается» — показываем её явно.
function serverPaused(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, cfg.host);
    let connected = false;
    const finish = (value) => {
      try { socket.destroy(); } catch (_) {}
      resolve(value);
    };
    socket.setTimeout(1200);
    socket.on('connect', () => { connected = true; });
    socket.on('data', () => finish(false));
    socket.on('timeout', () => finish(connected));
    socket.on('error', () => finish(false));
  });
}

function ping(port) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
    setTimeout(() => finish(false), 1500);
    try {
      mc.ping({ host: cfg.host, port }, (err, result) => {
        finish(!err && result && result.protocol === 78);
      });
    } catch (err) {
      finish(false);
    }
  });
}

const HEARTBEAT_FILE = path.join(__dirname, 'bot-heartbeat.json');

function readHeartbeat() {
  try {
    const hb = JSON.parse(fs.readFileSync(HEARTBEAT_FILE, 'utf8'));
    return hb && typeof hb.time === 'number' ? hb : null;
  } catch (_) {
    return null;
  }
}

async function runBot(port, pausedStart) {
  // pausedStart — мир открыт, но на паузе: подключаем бота заранее, чтобы он
  // оказался в игре сразу после снятия паузы, и не убиваем его watchdog-ом.
  // Бот мог выйти на ночь — ждём до указанного времени, не дёргая сервер.
  const flagPath = path.join(__dirname, 'night-logout.json');
  try {
    if (fs.existsSync(flagPath)) {
      const until = JSON.parse(fs.readFileSync(flagPath, 'utf8')).until || 0;
      const waitMs = until - Date.now();
      if (waitMs > 0) {
        console.log(`[watch] ночной перерыв ${Math.ceil(waitMs / 1000)} сек...`);
        await sleep(Math.min(waitMs, 10 * 60 * 1000));
      }
      fs.unlinkSync(flagPath);
    }
  } catch (err) {
    console.log('[watch] не удалось прочитать night-logout.json:', err.message);
  }

  // Убираем heartbeat прошлого запуска, чтобы не принять его за живой.
  try { fs.unlinkSync(HEARTBEAT_FILE); } catch (_) {}

  console.log(`[watch] ${pausedStart ? 'сервер на паузе, подключаю бота заранее' : `сервер отвечает на ${port}, запускаю бота`}...`);
  const startedAt = Date.now();
  const child = spawn(process.execPath, ['index.js'], {
    cwd: __dirname,
    // Переподключение контролирует watcher: иначе ребёнок застрянет на старом порту.
    env: Object.assign({}, process.env, {
      BOT_PORT: String(port),
      BOT_NO_RECONNECT: '1',
    }),
    stdio: 'inherit',
  });
  // Если сервер исчез, а ребёнок «завис» в мёртвом TCP-сокете — прибиваем его.
  let failures = 0;
  const watchdog = setInterval(async () => {
    if (child.exitCode !== null) return;
    const serverOk = await ping(port);
    // Если мир на паузе, сервер не шлёт пакеты — это не «висящий» бот.
    const paused = serverOk ? false : await serverPaused(port);
    const hb = readHeartbeat();
    const now = Date.now();
    if (paused) {
      failures = 0;
      return;
    }

    // В паузе сервер не шлёт пакеты, но соединение живо. Не перезапускаем
    // бота, пока не увидим первый реальный пакет (lastPacketAt начнёт обновляться).
    if (pausedStart) {
      if (!hb || hb.time - hb.lastPacketAt > 6000) return;
      pausedStart = false;
    }

    let ok = serverOk;

    if (serverOk) {
      if (!hb) {
        // Бот ещё не успел создать heartbeat (загрузка мира).
        ok = now - startedAt < 90000;
      } else {
        // lastPacketAt — когда реально приходил последний пакет от сервера.
        // Пока мир на паузе, пакетов нет; это не повод перезапускать.
        const lag = now - (hb.lastPacketAt || hb.time);
        ok = hb.spawned ? lag < 45000 : lag < 300000;
        if (!ok) {
          console.log(`[watch] бот молчит ${Math.round(lag / 1000)} сек., перезапускаю...`);
        }
      }
    }

    failures = ok ? 0 : failures + 1;
    if (failures >= 2) {
      console.log('[watch] бот не отвечает, перезапускаю...');
      try { child.kill(); } catch (_) {}
    }
  }, 30000);

  await new Promise((resolve) => child.once('exit', resolve));
  clearInterval(watchdog);
  console.log('[watch] бот завершился, снова жду сервер...');
}

(async () => {
  console.log('[watch] жду LAN-сервер...');
  let pausedNotified = false;
  for (;;) {
    const port = detectLanPort();
    if (port && await ping(port)) {
      pausedNotified = false;
      await runBot(port, false);
    } else if (port && await serverPaused(port)) {
      if (!pausedNotified) {
        console.log('[watch] сервер на паузе — подключаю бота заранее. Снимите паузу (Esc → «Вернуться в игру»).');
        pausedNotified = true;
      }
      await runBot(port, true);
    } else {
      if (!port) pausedNotified = false;
      await sleep(2000);
    }
  }
})();
