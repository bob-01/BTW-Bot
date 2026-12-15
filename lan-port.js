'use strict';

// Ищет последний порт LAN-мира в логах интегрированного сервера UltimMC/BTW.
// Ротация логов делает сортировку по mtime ненадёжной, поэтому берём самую
// позднюю по времени запись «Started on <port>» из всех логов.

const fs = require('fs');
const path = require('path');

// Пусковая установка UltimMC за время работы переехала, поэтому перебираем
// оба известных пути и берём тот, где реально есть логи.
const LOG_DIRS = [
  path.join('C:', 'Games', 'UltimMC', 'instances', 'BTW3.1.1', '.minecraft'),
  path.join('C:', 'Games', 'UltimMC-Launcher-Win32', 'UltimMC', 'instances', 'BTW3.1.1', '.minecraft'),
  // Инстанс позже переехал на диск D:.
  path.join('D:', 'Games', 'UltimMC', 'instances', 'BTW3.1.1', '.minecraft'),
].filter((dir) => {
  try {
    return fs.readdirSync(dir).some((name) => /^output-server\.log(\.\d+)?$/.test(name));
  } catch (err) {
    return false;
  }
});

const LOG_DIR = LOG_DIRS[0] || LOG_DIRS[1] || null;

function detectLanPort() {
  let bestTime = -1;
  let bestPort = null;

  if (!LOG_DIR) return null;

  let names;
  try {
    names = fs.readdirSync(LOG_DIR);
  } catch (err) {
    return null;
  }

  names.filter((name) => /^output-server\.log(\.\d+)?$/.test(name)).forEach((name) => {
    let text;
    try {
      text = fs.readFileSync(path.join(LOG_DIR, name), 'utf8');
    } catch (err) {
      return;
    }
    text.split(/\r?\n/).forEach((line) => {
      const match = line.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}).*Started on (\d{2,5})/);
      if (!match) return;
      const stamp = Number(
        new Date(
          Number(match[1]), Number(match[2]) - 1, Number(match[3]),
          Number(match[4]), Number(match[5]), Number(match[6]),
        ).getTime(),
      );
      if (stamp > bestTime) {
        bestTime = stamp;
        bestPort = Number(match[7]);
      }
    });
  });

  return bestPort;
}

module.exports = { detectLanPort, LOG_DIR };
