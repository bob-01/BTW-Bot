'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const skillHelp = require('../skills/help');

// Все команды, которые были в монолитном HELP (основные + алиасы).
const HELPPresent = [
  '!day', '!time', '!pos', '!where', '!moon', '!bedroll', '!knit', '!inv',
  '!food', '!status', '!go', '!come', '!stop', '!walk', '!setsafe', '!safe',
  '!shelter', '!flee', '!eat', '!autoeat', '!loot', '!autoloot', '!охота',
  '!hunt', '!рыбалка', '!fish', '!open', '!containers', '!addcontainer',
  '!take', '!put', '!close', '!away', '!вкл', '!выкл', '!огород', '!garden',
  '!пила', '!saw', '!честдамп', '!chestdump', '!survival', '!pilot',
  '!мобы', '!help', '!commands',
];

function contract(result) {
  assert.equal(typeof result, 'object');
  assert.equal(typeof result.ok, 'boolean');
  if (result.ok === true) assert.equal(typeof result.data, 'object');
  if (result.ok === false) assert.equal(typeof result.reason, 'string');
  return result;
}

test('help: 3–4 страницы, каждая ≤99 символов с префиксом и без перевода строки', () => {
  const pages = skillHelp.HELP_PAGES;
  assert.ok(pages.length >= 3 && pages.length <= 4, `страниц: ${pages.length}`);
  pages.forEach((page, i) => {
    assert.equal(typeof page, 'string');
    assert.equal(page.includes('\n'), false, `страница ${i + 1} содержит \\n`);
    assert.ok(page.length <= 99, `страница ${i + 1}: ${page.length} символов`);
    assert.ok(page.startsWith(`Стр. ${i + 1}/${pages.length}: `),
      `страница ${i + 1}: неверный префикс`);
  });
  // Одно сообщение = один пакет 0x03: лимит chat.js — 100 символов.
  assert.ok(Math.max(...pages.map((p) => p.length)) < 100);
});

test('help: все команды старого HELP распределены по страницам ровно один раз', () => {
  const joined = skillHelp.HELP_PAGES.join(' ');
  const missing = HELPPresent.filter((cmd) => !joined.includes(cmd));
  assert.deepEqual(missing, [], `потерянные команды: ${missing.join(', ')}`);
  HELPPresent.forEach((cmd) => {
    const hits = skillHelp.HELP_PAGES.filter((page) => page.includes(cmd)).length;
    assert.equal(hits, 1, `команда ${cmd} встречается на ${hits} страницах`);
  });
});

test('help: formatHelpPage клампит 0 / -1 / 99 / NaN в диапазон 1..N', () => {
  const pages = skillHelp.HELP_PAGES;
  assert.equal(skillHelp.formatHelpPage(0), pages[0]);
  assert.equal(skillHelp.formatHelpPage(-1), pages[0]);
  assert.equal(skillHelp.formatHelpPage(1), pages[0]);
  assert.equal(skillHelp.formatHelpPage(2), pages[1]);
  assert.equal(skillHelp.formatHelpPage(99), pages[pages.length - 1]);
  assert.equal(skillHelp.formatHelpPage(NaN), pages[0]);
  assert.equal(skillHelp.formatHelpPage('3'), pages[2]);
  assert.equal(skillHelp.helpPage(99).data.page, pages.length);
});

test('help: helpPage соблюдает контракт { ok, reason, data }', () => {
  const r = contract(skillHelp.helpPage(2));
  assert.equal(r.ok, true);
  assert.equal(r.data.page, 2);
  assert.equal(r.data.total, skillHelp.HELP_PAGES.length);
  assert.equal(r.data.text, skillHelp.formatHelpPage(2));
});

test('help: index.js — общий 2000 мс guard, страницы и bot.chat без изменений', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  assert.match(src, /const skillHelp = require\('\.\/skills\/help'\);/);
  assert.match(src, /const HELP = skillHelp\.formatHelpPage\(1\);/);
  assert.doesNotMatch(src, /const HELP = 'Команды:/, 'монолит HELP ещё на месте');
  assert.match(src, /let lastHelpAt = 0;/);
  assert.match(src, /if \(now - lastHelpAt < 2000\) return;/);
  assert.match(src, /lastHelpAt = now;/);
  assert.match(src, /help: показана страница \$\{page\}/);
  assert.match(src, /bot\.chat\(answer\);/);
  assert.match(src, /skillHelp\.formatHelpPage\(page\)/);
  // Guard должен стоять до отправки страницы в чат.
  assert.ok(src.indexOf('lastHelpAt = now;') < src.indexOf('bot.chat(answer);'));
  // Никаких setTimeout-цепочек в новой ветке help.
  const branch = src.slice(src.indexOf("cmd === '!help'"), src.indexOf('log(`${username}: ${cmd}'));
  assert.doesNotMatch(branch, /setTimeout/);
});
