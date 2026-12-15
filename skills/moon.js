'use strict';

/*
 * Фаза луны по полному worldTime из пакета 0x04.
 *
 * Mineflayer считает bot.time.age от старта мира и делает signed longToNumber;
 * для полнолуния нужен исходный packet.time. Здесь хранится только последнее
 * валидное время; модуль не создаёт таймеров и не меняет bot.time.
 */

const DEFAULT_OFFSET = 0;
const TICKS_PER_DAY = 24000;
const MOON_CYCLE_DAYS = 8;
const UINT32_RANGE = 4294967296;

let lastRawTime = null; // последний валидный packet.time (worldTime)
let lastRawAge = null;  // последний валидный packet.age
let lastFrozen = false; // последний packet.time был отрицательным

function longToNumber(value) {
  if (Array.isArray(value)) {
    if (value.length < 2) return null;

    const high = Number(value[0]);
    const low = Number(value[1]);
    if (!Number.isFinite(high) || !Number.isFinite(low)) return null;

    // Minecraft long [high, low]: unsigned low word + signed high word.
    const result = (low >>> 0) + UINT32_RANGE * high;
    return Number.isFinite(result) ? result : null;
  }

  if (typeof value === 'number') {
    const result = Number(value);
    return Number.isFinite(result) ? result : null;
  }

  if (typeof value === 'bigint') {
    const result = Number(value);
    return Number.isFinite(result) ? result : null;
  }

  return null;
}

function feedTimePacket(timeArr, ageArr) {
  const rawTime = longToNumber(timeArr);
  const rawAge = longToNumber(ageArr);

  if (rawTime != null && rawTime >= 0) {
    lastRawTime = rawTime;
    lastFrozen = false;
  } else if (rawTime != null && rawTime < 0) {
    lastFrozen = true; // lastRawTime НЕ затирать
  }

  if (rawAge != null && rawAge >= 0) {
    lastRawAge = rawAge;
  }

  return { rawTime, rawAge, frozen: lastFrozen };
}

function resetMoonState() {
  lastRawTime = null;
  lastRawAge = null;
  lastFrozen = false;
}

function resolveDayIndex(ageFallback) {
  if (lastRawTime != null) {
    return {
      dayIndex: Math.floor(lastRawTime / TICKS_PER_DAY),
      source: lastFrozen ? 'last' : 'time',
      rawTime: lastRawTime,
    };
  }

  if (lastRawAge != null) {
    return {
      dayIndex: Math.floor(lastRawAge / TICKS_PER_DAY),
      source: 'age',
      rawTime: null,
    };
  }

  if (Number.isFinite(ageFallback) && ageFallback >= 0) {
    return {
      dayIndex: Math.floor(ageFallback / TICKS_PER_DAY),
      source: 'age',
      rawTime: null,
    };
  }

  return null;
}

function moonPhase(dayIndex, offset = DEFAULT_OFFSET) {
  return (((dayIndex - offset) % MOON_CYCLE_DAYS) + MOON_CYCLE_DAYS) % MOON_CYCLE_DAYS;
}

function moonStatus(dayIndex, offset = DEFAULT_OFFSET) {
  const phase = moonPhase(dayIndex, offset);
  return { dayIndex, night: dayIndex + 1, phase, fullMoon: phase === 0 };
}

function getLastRawTime() { return lastRawTime; }
function getLastRawAge() { return lastRawAge; }
function isFrozen() { return lastFrozen; }

module.exports = {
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
};
