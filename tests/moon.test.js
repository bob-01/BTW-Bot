'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const moon = require('../skills/moon');

const {
  DEFAULT_OFFSET,
  longToNumber,
  feedTimePacket,
  resetMoonState,
  resolveDayIndex,
  moonPhase,
  moonStatus,
  getLastRawTime,
  getLastRawAge,
  isFrozen,
} = moon;

const SRC = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

beforeEach(() => resetMoonState());

// ---------- longToNumber ----------

test('longToNumber: Minecraft [high, low], unsigned low, number/bigint/null', () => {
  assert.equal(longToNumber([0, 12302000]), 12302000);
  assert.equal(longToNumber([0, -2147483648]), 2147483648);
  assert.equal(longToNumber([1, 0]), 4294967296);
  assert.equal(longToNumber([-1, -1]), -1);
  assert.equal(longToNumber(12302000), 12302000);
  assert.equal(longToNumber(12302000n), 12302000);
  assert.equal(longToNumber(2n ** 63n - 1n), Number(2n ** 63n - 1n));
  assert.equal(longToNumber(Infinity), null);
  assert.equal(longToNumber(-Infinity), null);
  assert.equal(longToNumber(NaN), null);
  assert.equal(longToNumber(null), null);
  assert.equal(longToNumber(undefined), null);
  assert.equal(longToNumber('12302000'), null);
  assert.equal(longToNumber({}), null);
  assert.equal(longToNumber([]), null);
  assert.equal(longToNumber([0]), null);
});

// ---------- feedTimePacket + resolveDayIndex ----------

test('feedTimePacket + resolveDayIndex: [0,12302000] → dayIndex 512 / time', () => {
  feedTimePacket([0, 12302000], [0, 12302000]);
  const src = resolveDayIndex();
  assert.equal(src.dayIndex, 512);
  assert.equal(src.source, 'time');
  assert.equal(src.rawTime, 12302000);
  assert.equal(getLastRawTime(), 12302000);
  assert.equal(getLastRawAge(), 12302000);
  assert.equal(isFrozen(), false);
});

test('feedTimePacket + resolveDayIndex: unsigned low word [0,-2147483648] → dayIndex 89478', () => {
  feedTimePacket([0, -2147483648], [0, 0]);
  const src = resolveDayIndex();
  assert.equal(src.dayIndex, 89478);
  assert.equal(src.source, 'time');
  assert.equal(src.rawTime, 2147483648);
});

test('feedTimePacket + resolveDayIndex: [1,0] → dayIndex 178956', () => {
  feedTimePacket([1, 0], [0, 0]);
  const src = resolveDayIndex();
  assert.equal(src.dayIndex, 178956);
  assert.equal(src.source, 'time');
  assert.equal(src.rawTime, 4294967296);
});

test('Sentinel [-1,-1]: lastRawTime не затирается, lastFrozen=true, source=last', () => {
  feedTimePacket([0, 12302000], [0, 12302000]);
  const result = feedTimePacket([-1, -1], [0, 12302000]);
  assert.equal(result.rawTime, -1);
  assert.equal(result.frozen, true);
  assert.equal(getLastRawTime(), 12302000);
  assert.equal(isFrozen(), true);
  const src = resolveDayIndex();
  assert.equal(src.dayIndex, 512);
  assert.equal(src.source, 'last');
  assert.equal(src.rawTime, 12302000);
});

test('Sentinel first packet + packet.age=[0,12302000] → source=age, dayIndex 512', () => {
  feedTimePacket([-1, -1], [0, 12302000]);
  assert.equal(getLastRawTime(), null);
  assert.equal(isFrozen(), true);
  assert.equal(getLastRawAge(), 12302000);
  const src = resolveDayIndex();
  assert.equal(src.dayIndex, 512);
  assert.equal(src.source, 'age');
  assert.equal(src.rawTime, null);
});

test('resolveDayIndex(null) → null; ageFallback number; invalid age → null', () => {
  assert.equal(resolveDayIndex(null), null);
  resetMoonState();
  assert.equal(resolveDayIndex(undefined), null);
  assert.equal(resolveDayIndex(NaN), null);
  assert.equal(resolveDayIndex(Infinity), null);
  assert.equal(resolveDayIndex(-1), null);
  assert.equal(resolveDayIndex('12302000'), null);
  const src = resolveDayIndex(12302000);
  assert.deepEqual(src, { dayIndex: 512, source: 'age', rawTime: null });
});

test('resetMoonState(): очищает lastRawTime, lastRawAge, lastFrozen', () => {
  feedTimePacket([0, 12302000], [0, 12302000]);
  feedTimePacket([-1, -1], [0, 12302000]);
  assert.notEqual(getLastRawTime(), null);
  assert.notEqual(getLastRawAge(), null);
  assert.equal(isFrozen(), true);
  resetMoonState();
  assert.equal(getLastRawTime(), null);
  assert.equal(getLastRawAge(), null);
  assert.equal(isFrozen(), false);
  assert.equal(resolveDayIndex(), null);
});

test('lastRawAge fallback when lastRawTime absent; recorded rawAge has priority over ageFallback', () => {
  feedTimePacket(null, [0, 12302000]);
  assert.deepEqual(resolveDayIndex(999999), { dayIndex: 512, source: 'age', rawTime: null });
  feedTimePacket([-1, -1], [0, 999 * 24000]);
  // lastRawTime есть (валидный прошлый packet.time?) — здесь его нет, source=age из packet.age
  assert.equal(resolveDayIndex(0).source, 'age');
});

test('откат времени: feed 14000*24000, затем 100*24000 → dayIndex 100 без залипания', () => {
  feedTimePacket([0, 14000 * 24000], [0, 0]);
  assert.equal(resolveDayIndex().dayIndex, 14000);
  feedTimePacket([0, 100 * 24000], [0, 0]);
  const src = resolveDayIndex();
  assert.equal(src.dayIndex, 100);
  assert.equal(src.source, 'time');
  assert.equal(src.rawTime, 100 * 24000);
});

// ---------- phase / status ----------

test('moonPhase: cycle 0..7, offset normalized', () => {
  assert.equal(DEFAULT_OFFSET, 0);
  assert.equal(moonPhase(0, 0), 0);
  assert.equal(moonPhase(1, 0), 1);
  assert.equal(moonPhase(7, 0), 7);
  assert.equal(moonPhase(8, 0), 0);
  assert.equal(moonPhase(0, -1), 1); // not 7
  assert.equal(moonPhase(512, -1), 1);
});

test('moonStatus(512,0): day 512, night 513, phase 0, fullMoon', () => {
  assert.deepEqual(moonStatus(512, 0), {
    dayIndex: 512,
    night: 513,
    phase: 0,
    fullMoon: true,
  });
});

test('moonStatus(512,-1): night 513, phase 1 (not 7)', () => {
  const st = moonStatus(512, -1);
  assert.equal(st.night, 513);
  assert.equal(st.phase, 1);
  assert.equal(st.fullMoon, false);
});

// ---------- source-scan: integration in index.js ----------

function blockBetween(startMarker, endMarker, from = 0) {
  const start = SRC.indexOf(startMarker, from);
  assert.ok(start >= 0, `start marker present: ${startMarker}`);
  const end = SRC.indexOf(endMarker, start);
  assert.ok(end > start, `end marker after start: ${endMarker}`);
  return SRC.slice(start, end);
}

test('source-scan !moon: moon.resolveDayIndex + moon.moonStatus; no Math.floor(bot.time.age / 24000)', () => {
  const block = blockBetween("else if (cmd === '!moon')", "else if (cmd === '!pos'");
  assert.ok(block.includes('moon.resolveDayIndex'), '!moon uses moon.resolveDayIndex');
  assert.ok(block.includes('moon.moonStatus'), '!moon uses moon.moonStatus');
  assert.ok(!block.includes('Math.floor(bot.time.age / 24000)'), '!moon no bot.time.age day calc');
  assert.ok(block.includes('BOT_MOON_OFFSET=${moonOffset}'));
  assert.ok(block.includes('фаза 0'));
});

test('source-scan moonTimer: moon calls; no Math.floor(bot.time.age / 24000); interval 30000', () => {
  const block = blockBetween('moonTimer = setInterval', 'if (moonTimer.unref)');
  assert.ok(block.includes('moon.resolveDayIndex'), 'moonTimer uses moon.resolveDayIndex');
  assert.ok(block.includes('moon.moonStatus'), 'moonTimer uses moon.moonStatus');
  assert.ok(!block.includes('Math.floor(bot.time.age / 24000)'), 'moonTimer no bot.time.age day calc');
  assert.ok(block.includes('fullMoonWarnedDay === st.dayIndex'));
  assert.ok(block.includes('}, 30000);'));
});

test('source-scan 0x04: moon.feedTimePacket before sentinel; sentinel preserved; diag raw', () => {
  const block = blockBetween('bot.client.on(0x04, (p) => {', 'bot.client.on(0x18');
  const feedPos = block.indexOf('moon.feedTimePacket(p.time, p.age);');
  const sentinelPos = block.indexOf('if (p.time && p.time[0] === -1');
  assert.ok(feedPos >= 0, '0x04 calls moon.feedTimePacket(p.time, p.age)');
  assert.ok(sentinelPos >= 0, 'sentinel check preserved');
  assert.ok(feedPos < sentinelPos, 'feed called BEFORE sentinel check');
  assert.ok(block.includes('p.time[1] === -1'), 'sentinel checks both words');
  assert.ok(block.includes('if (bot.time) bot.time.day = null; return;') ||
    (block.includes('if (bot.time) bot.time.day = null;') && block.includes('return;')));
  assert.ok(block.includes('BOT_DIAG_TIME'));
});

test('source-scan moonOffset: Number.isFinite + moon.DEFAULT_OFFSET; no ": -1"', () => {
  const block = blockBetween('const moonOffset = process.env.BOT_MOON_OFFSET', 'let fullMoonWarnedDay');
  assert.ok(block.includes('Number.isFinite'));
  assert.ok(block.includes('moon.DEFAULT_OFFSET'));
  assert.ok(!block.includes(': -1'), 'no legacy -1 default');
});

test('source-scan require: skills/moon loaded next to other skills', () => {
  assert.ok(SRC.includes("require('./skills/moon')"));
});
