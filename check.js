'use strict';

// Быстрая проверка: отвечает ли сервер и какая у него версия.
//   node check.js [host] [port]

const mc = require('minecraft-protocol');
const cfg = require('./config');
const { detectLanPort } = require('./lan-port');

const host = process.argv[2] || cfg.host;
const port = Number(process.argv[3] || cfg.port);

console.log(`Пингуем ${host}:${port}...`);
if (!process.argv[3]) {
  const detected = detectLanPort();
  if (detected && detected !== port) {
    console.log(`(порт из лога LAN-мира: ${detected}; current=${port})`);
  }
}

mc.ping({ host, port }, (err, result) => {
  if (err) {
    console.error(`Не удалось получить ответ: ${err.message}`);
    console.error('Проверьте IP/порт, брандмауэр и что LAN-мир открыт.');
    process.exit(1);
  }

  console.log('Ответ сервера:');
  console.log(`  версия:     ${result.version}`);
  console.log(`  протокол:   ${result.protocol}`);
  console.log(`  MOTD:       ${result.motd}`);
  console.log(`  игроки:     ${result.playerCount}/${result.maxPlayers}`);
  console.log(`  пинг:       ${result.latency} мс`);

  if (result.protocol !== 78) {
    console.error(`\n⚠ Это не Minecraft 1.6.4 (ожидался protocol 78, получен ${result.protocol}).`);
    console.error('Бот рассчитан на BTW CE 3.1.1 / MC 1.6.4 и не подключится к другой версии.');
    process.exit(2);
  }

  console.log('\n✓ Сервер подходит: Minecraft 1.6.4. Можно запускать `npm start`.');
});
