'use strict';
require('dotenv').config();

const { detectLanPort } = require('./lan-port');

// Только подключение: всё остальное вынесено из бота.
//   BOT_HOST=127.0.0.1 BOT_PORT=25566 BOT_USERNAME=BTW_Bot node index.js

module.exports = {
  host: process.env.BOT_HOST || '127.0.0.1',
  port: Number(process.env.BOT_PORT || detectLanPort() || 25565),
  username: process.env.BOT_USERNAME || 'BTWBot',

  // Для запуска без watch.js. При запуске через watch используется BOT_NO_RECONNECT=1.
  autoReconnect: process.env.BOT_NO_RECONNECT !== '1',
  reconnectDelayMs: 5000,
};
