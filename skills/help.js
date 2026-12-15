'use strict';

/*
 * help — постраничный список команд вместо одного 1225-символьного HELP.
 * Причина: mineflayer@1.0.0 chat.js режет bot.chat() на куски по 100 символов
 * и пишет 13 пакетов 0x03 в одном тике — сервер кикает за disconnect.spam.
 * Каждая страница = одно сообщение ≤99 символов (включая префикс), без \n.
 * Контракт: { ok, reason?, data }. formatHelpPage(n) возвращает готовую строку
 * для bot.chat(), helpPage(n) — тот же результат с контрактом и номером страницы.
 */

// Границы страниц по смысловым группам команд; все алиасы старого HELP сохранены.
const HELP_PAGES = [
  'Стр. 1/4: !day !time !pos !where !moon !bedroll !knit !inv !food !status !help !commands',
  'Стр. 2/4: !go x y z !come !stop !walk !setsafe !safe !shelter !flee !away !eat !autoeat !autoloot',
  'Стр. 3/4: !loot !охота !hunt !рыбалка !fish !мобы !open !containers !addcontainer !take !put !close',
  'Стр. 4/4: !огород !garden !пила !saw !честдамп !chestdump !survival !pilot !вкл !выкл',
];

function clampPageNumber(n) {
  const value = Number.parseInt(n, 10);
  if (!Number.isFinite(value)) return 1;
  return Math.min(Math.max(value, 1), HELP_PAGES.length);
}

/** helpPage(n) → { ok: true, data: { page, total, text } }; номер clamp'ится в 1..N. */
function helpPage(n) {
  const page = clampPageNumber(n);
  return { ok: true, data: { page, total: HELP_PAGES.length, text: HELP_PAGES[page - 1] } };
}

/** formatHelpPage(n) → строка одной страницы для bot.chat(). */
function formatHelpPage(n) {
  return helpPage(n).data.text;
}

module.exports = { HELP_PAGES, helpPage, formatHelpPage, clampPageNumber };
