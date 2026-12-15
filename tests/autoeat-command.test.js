'use strict';

// !autoeat [1|0]: без toggle. !autoeat — статус, !autoeat 1 — включить,
// !autoeat 0 — выключить; любой другой аргумент — подсказка без изменений.
// index.js — side-effect монолит (не requireable offline): handler пиннится
// source-проверками, чистая логика — skills/autoeat.autoEatCommand.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { autoEatCommand } = require('../skills/autoeat');
const skillHelp = require('../skills/help');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

function handlerBlock() {
  const start = SRC.indexOf("cmd === '!autoeat'");
  assert.ok(start >= 0, '!autoeat handler present');
  const end = SRC.indexOf("cmd === '!честдамп'", start);
  assert.ok(end > start, '!autoeat handler block found');
  return SRC.slice(start, end);
}

const ON_TEXT = 'Авто-поедание включено';
const OFF_TEXT = 'Авто-поедание выключено';
const USAGE = '!autoeat [1|0]';

// ---------- чистая логика: запрос статуса ----------

test('!autoeat (no arg): показывает текущее состояние, НЕ меняет; порог и usage', () => {
  const on = autoEatCommand([], true, 45);
  assert.equal(on.enabled, true);
  assert.equal(on.changed, false);
  assert.ok(on.answer.includes(ON_TEXT), on.answer);
  assert.ok(!on.answer.includes(OFF_TEXT), on.answer);
  assert.ok(on.answer.includes('порог 45'), on.answer);
  assert.ok(on.answer.includes('!autoeat 1'), on.answer);
  assert.ok(on.answer.includes('!autoeat 0'), on.answer);

  const off = autoEatCommand([], false, 45);
  assert.equal(off.enabled, false);
  assert.equal(off.changed, false);
  assert.ok(off.answer.includes(OFF_TEXT), off.answer);
  assert.ok(!off.answer.includes(ON_TEXT), off.answer);
  assert.ok(off.answer.includes('порог 45'), off.answer);
  assert.ok(off.answer.includes('!autoeat 1'), off.answer);
  assert.ok(off.answer.includes('!autoeat 0'), off.answer);
});

test('!autoeat 1: включить; !autoeat 0: выключить; !autoeat 1 идемпотентно', () => {
  const turnOn = autoEatCommand(['1'], false, 45);
  assert.equal(turnOn.enabled, true);
  assert.equal(turnOn.changed, true);
  assert.ok(turnOn.answer.includes(ON_TEXT), turnOn.answer);
  assert.ok(turnOn.answer.includes('порог 45'), turnOn.answer);

  const turnOnAgain = autoEatCommand(['1'], true, 45);
  assert.equal(turnOnAgain.enabled, true);
  assert.equal(turnOnAgain.changed, false);
  assert.ok(turnOnAgain.answer.includes(ON_TEXT), turnOnAgain.answer);

  const turnOff = autoEatCommand(['0'], true, 45);
  assert.equal(turnOff.enabled, false);
  assert.equal(turnOff.changed, true);
  assert.ok(turnOff.answer.includes(OFF_TEXT), turnOff.answer);
  assert.ok(turnOff.answer.includes('порог 45'), turnOff.answer);
});

test('!autoeat 0 при выключенном — остаётся выключенным; !autoeat 1 при включённом — остаётся включённым', () => {
  const offStaysOff = autoEatCommand(['0'], false, 45);
  assert.equal(offStaysOff.enabled, false);
  assert.equal(offStaysOff.changed, false);
  assert.ok(offStaysOff.answer.includes(OFF_TEXT), offStaysOff.answer);

  const onStaysOn = autoEatCommand(['1'], true, 45);
  assert.equal(onStaysOn.enabled, true);
  assert.equal(onStaysOn.changed, false);
  assert.ok(onStaysOn.answer.includes(ON_TEXT), onStaysOn.answer);
});

// ---------- чистая логика: любой другой аргумент ----------

const INVALID_ARGS = [
  ['true'], ['false'], ['on'], ['off'], ['вкл'], ['выкл'], ['да'], ['нет'],
  ['2'], ['-1'], ['1x'], ['x1'], ['01'], ['+1'], ['1.'], ['.1'], ['1e0'],
  ['foo'], ['yes'], ['no'], ['enable'], ['disable'], ['TRUE'], ['ON'],
  ['1', '1'], ['1', 'x'], ['0', 'x'], ['0', '0'], ['1', '0'], ['1', '1', '1'],
  [' '], ['\t'], ['1x1'], ['x'], ['01x'],
];

test('!autoeat <любой другой аргумент>: без изменения + честная подсказка !autoeat [1|0]', () => {
  for (const args of INVALID_ARGS) {
    const fromOn = autoEatCommand(args, true, 45);
    assert.equal(fromOn.enabled, true, `args=${JSON.stringify(args)} current=on`);
    assert.equal(fromOn.changed, false, `args=${JSON.stringify(args)} current=on`);
    assert.ok(fromOn.answer.includes(USAGE), `args=${JSON.stringify(args)} usage: ${fromOn.answer}`);
    assert.ok(fromOn.answer.includes(ON_TEXT), `args=${JSON.stringify(args)} state on: ${fromOn.answer}`);
    assert.ok(fromOn.answer.includes('порог 45'), `args=${JSON.stringify(args)} threshold`);

    const fromOff = autoEatCommand(args, false, 45);
    assert.equal(fromOff.enabled, false, `args=${JSON.stringify(args)} current=off`);
    assert.equal(fromOff.changed, false, `args=${JSON.stringify(args)} current=off`);
    assert.ok(fromOff.answer.includes(USAGE), `args=${JSON.stringify(args)} usage`);
    assert.ok(fromOff.answer.includes(OFF_TEXT), `args=${JSON.stringify(args)} state off`);
  }
});

test('!autoeat: args не массив / пусто / мусор — без изменения, статус + usage', () => {
  // [] = запрос статуса, всё остальное — usage-ошибка либо запрос; состояние не меняется.
  assert.equal(autoEatCommand(undefined, true, 45).enabled, true);
  assert.equal(autoEatCommand(undefined, true, 45).changed, false);
  assert.equal(autoEatCommand(undefined, false, 45).enabled, false);
  assert.equal(autoEatCommand(null, true, 45).enabled, true);
});

// ---------- порог ----------

test('порог показывается из envThreshold (BOT_EAT_FOOD) или по умолчанию 45', () => {
  assert.ok(autoEatCommand([], true, '45').answer.includes('порог 45'));
  assert.ok(autoEatCommand([], true, '30').answer.includes('порог 30'));
  assert.ok(autoEatCommand([], true, 60).answer.includes('порог 60'));
  assert.ok(autoEatCommand([], true, undefined).answer.includes('порог 45'));
  assert.ok(autoEatCommand([], true, '').answer.includes('порог 45'));
  assert.ok(autoEatCommand([], true, null).answer.includes('порог 45'));
  assert.ok(autoEatCommand([], true, 0).answer.includes('порог 45'));
  // handler передаёт process.env.BOT_EAT_FOOD || 45
  assert.ok(SRC.includes('process.env.BOT_EAT_FOOD || 45'));
  // реальный порог авто-поедания не тронут
  assert.ok(SRC.includes('const eatThreshold = Number(process.env.BOT_EAT_FOOD || 45);'));
});

// ---------- env-инициализация ----------

test('BOT_AUTO_EAT=1 env initialization unchanged; BOT_EAT_FOOD untouched', () => {
  assert.ok(SRC.includes("let AUTO_EAT = process.env.BOT_AUTO_EAT === '1';"));
  // Запрещённое: ничего, кроме команды, не меняет AUTO_EAT (BOT_AUTO_EAT и
  // комментарии BOT_AUTO_EAT=1 не в счёт; `===` не считается присваиванием).
  const assignments = SRC.match(/(?<![A-Z_])AUTO_EAT\s*=\s*[^=]/g) || [];
  assert.deepEqual(assignments.sort(), ['AUTO_EAT = p', 'AUTO_EAT = r']); // process.env... / result.enabled
});

// ---------- dispatch handler (source checks, onCommand замкнут в startBot) ----------

test('handler матчит ровно !autoeat / !autoeat <arg>; !autoeat1 / !autoeat_1 / !autoeat01 не матчатся', () => {
  const block = handlerBlock();
  assert.ok(block.includes("cmd === '!autoeat' || cmd.startsWith('!autoeat ')"), 'matching');
  // Команда уже normalized: raw trimmed + lowercased.
  assert.ok(SRC.includes('const raw = String(message).trim();'));
  assert.ok(SRC.includes('const cmd = raw.toLowerCase();'));
  // !autoeat1, !autoeat_1, !autoeat01, !autoeat1x, !autoeatx — нет.
  assert.ok(!SRC.includes("'!autoeat1'"));
  assert.ok(!SRC.includes("'!autoeat_1'"));
  assert.ok(!SRC.includes("'!autoeat01'"));
  assert.ok(!SRC.includes("'!autoeat1x'"));
  assert.ok(!SRC.includes("'!autoeatx'"));
});

test('handler: args парсятся split(/\\s+/), лишние токены доходят до helper (usage, без изменения)', () => {
  const block = handlerBlock();
  assert.ok(block.includes('cmd.split(/\\s+/).slice(1)'), 'args parsing');
  assert.ok(block.includes('skillAutoEat.autoEatCommand('));
  assert.ok(block.includes('AUTO_EAT,'), 'current state passed');
  assert.ok(block.includes('AUTO_EAT = result.enabled;'), 'applies .enabled');
  assert.ok(block.includes('answer = result.answer;'), 'answer через answer');
});

test('старый toggle удалён: нет AUTO_EAT = !AUTO_EAT; нет прочих AUTO_EAT= вне init/handler', () => {
  assert.doesNotMatch(SRC, /AUTO_EAT\s*=\s*!AUTO_EAT/);
  const block = handlerBlock();
  assert.doesNotMatch(block, /AUTO_EAT\s*=\s*!AUTO_EAT/);
});

test('!autoeat 1 не вызывает eatFood; !eat не изменён; соседние команды целы', () => {
  const block = handlerBlock();
  assert.doesNotMatch(block, /eatFood/);
  assert.doesNotMatch(block, /bot\.chat\(/); // без двойного ответа; финальный if (answer) bot.chat(answer)
  assert.doesNotMatch(block, /bot\.writeRaw|writeRaw\s*\(/);

  // !eat отдельной командой не тронут.
  const eatStart = SRC.indexOf("cmd === '!eat'");
  assert.ok(eatStart >= 0);
  const eatBlock = SRC.slice(eatStart, SRC.indexOf('else if', eatStart + 10));
  assert.ok(eatBlock.includes('eatFood('), '!eat still uses eatFood');
  assert.ok(eatBlock.includes("answer = 'Пробую поесть из инвентаря.'"), '!eat answer intact');
  // Внутренности авто-поедания не тронуты.
  assert.ok(SRC.includes('if (AUTO_EAT && state.food != null && state.food <= eatThreshold)'));
  assert.ok(SRC.includes('const food = bot.inventory.items().find(isSafeFood);'));
  // Прочие команды.
  assert.ok(SRC.includes("cmd === '!stop'"));
  assert.ok(SRC.includes("cmd === '!craftstick' || cmd === '!craftpointedstick'"));
  assert.ok(SRC.includes("cmd === '!craftstone' || cmd === '!craftpointedstone'"));
  // Финальная отправка answer одна, log с финальным answer уже есть.
  assert.ok(SRC.includes('if (answer) bot.chat(answer);'));
  assert.ok(SRC.includes('log(`${username}: ${cmd} → ${answer}`);'));
});

// ---------- полная последовательность ----------

test('последовательность !autoeat 1 → !autoeat → !autoeat 0 → !autoeat', () => {
  let current = false;

  let r = autoEatCommand(['1'], current, 45);
  current = r.enabled; // !autoeat 1
  assert.equal(current, true);
  assert.ok(r.answer.includes(ON_TEXT), r.answer);
  assert.ok(r.answer.includes('порог 45'), r.answer);

  r = autoEatCommand([], current, 45); // !autoeat
  assert.equal(current, true); // не изменилось запросом
  current = r.enabled;
  assert.equal(current, true);
  assert.ok(r.answer.includes(ON_TEXT), r.answer);
  assert.ok(!r.answer.includes(OFF_TEXT), r.answer);
  assert.ok(r.answer.includes('!autoeat 1') && r.answer.includes('!autoeat 0'), r.answer);

  r = autoEatCommand(['0'], current, 45); // !autoeat 0
  current = r.enabled;
  assert.equal(current, false);
  assert.ok(r.answer.includes(OFF_TEXT), r.answer);
  assert.ok(!r.answer.includes(ON_TEXT), r.answer);

  r = autoEatCommand([], current, 45); // !autoeat
  current = r.enabled;
  assert.equal(current, false);
  assert.ok(r.answer.includes(OFF_TEXT), r.answer);
  assert.ok(!r.answer.includes(ON_TEXT), r.answer);
});

// ---------- help ----------

test('help: !autoeat сохранён на стр.2; лимиты страниц не нарушены', () => {
  const joined = skillHelp.HELP_PAGES.join(' ');
  assert.ok(joined.includes('!autoeat'), '!autoeat in !help');
  const hits = skillHelp.HELP_PAGES.filter((page) => page.includes('!autoeat')).length;
  assert.equal(hits, 1, '!autoeat ровно один раз');
  // Если бы меняли подсказку, это было бы !autoeat [1|0]; сейчас просто !autoeat.
  skillHelp.HELP_PAGES.forEach((page, i) => {
    assert.ok(page.length <= 99, `страница ${i + 1}: ${page.length}`);
    assert.ok(!page.includes('\n'));
  });
});
