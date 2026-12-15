'use strict';

/*
 * telemetry — JSONL-журнал действий бота (logs/telemetry.jsonl).
 *
 * Формат строки:
 *   { "ts", "session", "type": "ACTION_START"|"ACTION_RESULT"|"EVENT",
 *     "action", "ok", "reason", "durationMs", "stateDiff", "ctx" }
 * ACTION_RESULT дополнительно несёт "state" (после-снапшот).
 *
 * Правила:
 *   - append-only JSON Lines; при старте сессии прошлый файл ротируется в
 *     logs/telemetry_prev.jsonl (перезапись);
 *   - модуль стартует ВЫКЛЮЧЕННЫМ и пишет только после init()/sessionStart().
 *     Поэтому юнит-тесты скиллов, которые дергают обёрнутые функции, не
 *     трогают боевой лог;
 *   - любая ошибка fs глушится (console.warn один раз): телеметрия не имеет
 *     права ронять бота;
 *   - STATE_DIFF — только реальные изменения инвентаря/еды, не весь инвентарь;
 *   - пакеты не отправляются: модуль ничего не знает о протоколе.
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_PATH = path.join(__dirname, 'logs', 'telemetry.jsonl');
const PREV_NAME = 'telemetry_prev.jsonl';
const MAX_RING = 10; // ring buffer последних действий для EVENT-контекста
const THREAT_RADIUS = 15; // мобы в этом радиусе попадают в snapshot.threats
const MAX_THREATS = 16; // cap на длину строки лога

const state = {
  active: false,
  path: DEFAULT_PATH,
  prevPath: path.join(__dirname, 'logs', PREV_NAME),
  session: null,
  itemName: null,
  ring: [],
  warned: false,
};

const now = () => Date.now();
const round2 = (v) => Math.round(Number(v) * 100) / 100;

function numOrNull(value) {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function errorText(err) {
  if (err == null) return null;
  return String(err && err.message ? err.message : err);
}

/** console.warn ровно один раз за процесс: телеметрия не спамит консоль. */
function warnOnce(err) {
  if (state.warned) return;
  state.warned = true;
  try {
    console.warn(`[telemetry] запись отключена: ${errorText(err) || 'unknown error'}`);
  } catch (_) {}
}

function newSessionId() {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '');
  return `${stamp}-${process.pid}`;
}

function resolvePath(explicit) {
  if (explicit) return explicit;
  if (process.env.TELEMETRY_PATH) return process.env.TELEMETRY_PATH;
  return DEFAULT_PATH;
}

function ensureDir(file) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return { ok: true };
  } catch (err) {
    warnOnce(err);
    return { ok: false, reason: errorText(err) };
  }
}

/** Создать пустой файл, если его нет (append не обрезает существующий). */
function ensureFile() {
  const dir = ensureDir(state.path);
  if (!dir.ok) return dir;
  try {
    fs.closeSync(fs.openSync(state.path, 'a'));
    return { ok: true };
  } catch (err) {
    warnOnce(err);
    return { ok: false, reason: errorText(err) };
  }
}

/**
 * Ротация: logs/telemetry.jsonl → logs/telemetry_prev.jsonl (перезапись).
 * На Windows rename не перезаписывает цель, поэтому сначала unlink.
 * Если предыдущий лог не удалось сохранить — текущий НЕ обнуляем и не смешиваем.
 */
function rotate() {
  try {
    if (!fs.existsSync(state.path)) return { ok: true, rotated: false };
    try { fs.unlinkSync(state.prevPath); } catch (_) {}
    try {
      fs.renameSync(state.path, state.prevPath);
      return { ok: true, rotated: true };
    } catch (renameErr) {
      warnOnce(renameErr);
      return { ok: false, reason: errorText(renameErr), rotated: false };
    }
  } catch (err) {
    warnOnce(err);
    return { ok: false, reason: errorText(err), rotated: false };
  }
}

function writeLine(record) {
  if (!state.active) return false;
  let line;
  try {
    line = JSON.stringify(record);
  } catch (err) {
    warnOnce(err);
    return false;
  }
  try {
    fs.appendFileSync(state.path, `${line}\n`, 'utf8');
    return true;
  } catch (err) {
    warnOnce(err);
    return false;
  }
}

function baseRecord(type, action) {
  return {
    ts: now(),
    session: state.session,
    type,
    action: action == null ? null : String(action),
    ok: null,
    reason: null,
    durationMs: null,
    stateDiff: null,
    ctx: null,
  };
}

function pushRing(record) {
  state.ring.push({
    ts: record.ts,
    action: record.action,
    ok: record.ok,
    reason: record.reason,
    durationMs: record.durationMs,
  });
  while (state.ring.length > MAX_RING) state.ring.shift();
}

/** Последние N завершённых действий — для контекста EVENT/death/kicked. */
function recent(count) {
  const n = Number.isFinite(Number(count)) ? Math.max(0, Number(count)) : MAX_RING;
  return state.ring.slice(Math.max(0, state.ring.length - n));
}

// --- snapshot -------------------------------------------------------------

function inventoryItems(bot) {
  const inv = bot && bot.inventory;
  if (!inv) return [];
  if (typeof inv.items === 'function') {
    try {
      const items = inv.items();
      return Array.isArray(items) ? items : [];
    } catch (_) { return []; }
  }
  if (Array.isArray(inv.slots)) {
    return inv.slots.filter((s) => s && s.type != null && s.type !== -1);
  }
  return [];
}

function inventoryEntries(bot, nameOf) {
  const out = [];
  inventoryItems(bot).forEach((item) => {
    if (!item || item.type == null || item.type === -1) return;
    const id = Number(item.type);
    if (!Number.isFinite(id)) return;
    const count = Number(item.count) || 0;
    out.push({ id, count, name: nameOf ? nameOf(id, item.metadata) : `#${id}` });
  });
  out.sort((a, b) => a.id - b.id || b.count - a.count);
  return out;
}

function mobName(entity) {
  if (!entity) return 'mob';
  if (entity.mobType) return String(entity.mobType);
  if (entity.displayName) return String(entity.displayName);
  if (entity.name) return String(entity.name);
  if (entity.mobTypeId != null) return `mob#${entity.mobTypeId}`;
  return `mob#${entity.id}`;
}

function distance3(a, b) {
  const dx = Number(a.x) - Number(b.x);
  const dy = Number(a.y) - Number(b.y);
  const dz = Number(a.z) - Number(b.z);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Мобы в радиусе: name, distance, coords (отсортированы по дистанции). */
function scanMobs(bot, radius, center) {
  const c = center || (bot && bot.entity && bot.entity.position);
  if (!c) return [];
  const entities = (bot && bot.entities) || {};
  const out = [];
  Object.keys(entities).forEach((key) => {
    const e = entities[key];
    if (!e || e.type !== 'mob' || !e.position) return;
    const d = distance3(c, e.position);
    if (!(d <= radius)) return;
    out.push({
      name: mobName(e),
      distance: round2(d),
      x: round2(e.position.x),
      y: round2(e.position.y),
      z: round2(e.position.z),
    });
  });
  out.sort((a, b) => a.distance - b.distance);
  return out.slice(0, MAX_THREATS);
}

/**
 * Снимок состояния для STATE_DIFF и контекста событий.
 * food — bot.food, saturation — ИМЕННО bot.foodSaturation (bot.saturation
 * в mineflayer@1.0.0 не существует).
 */
function snapshot(bot, options) {
  if (!bot) return null;
  try {
    const o = options || {};
    const nameOf = typeof o.itemName === 'function' ? o.itemName : state.itemName;
    const position = bot.entity && bot.entity.position
      ? {
        x: round2(bot.entity.position.x),
        y: round2(bot.entity.position.y),
        z: round2(bot.entity.position.z),
      }
      : null;
    const timeOfDay = numOrNull(bot.time && bot.time.day);
    const dusk = numOrNull(o.dusk != null ? o.dusk : process.env.BOT_SHELTER_DUSK);
    const dawn = numOrNull(o.dawn != null ? o.dawn : process.env.BOT_SHELTER_DAWN);
    const night = timeOfDay == null
      ? null
      : (timeOfDay >= (dusk == null ? 12000 : dusk) || timeOfDay < (dawn == null ? -600 : dawn));
    const radius = Number.isFinite(Number(o.threatRadius)) ? Number(o.threatRadius) : THREAT_RADIUS;
    return {
      inventory: inventoryEntries(bot, nameOf),
      food: numOrNull(bot.food),
      saturation: numOrNull(bot.foodSaturation),
      health: numOrNull(bot.health),
      position,
      timeOfDay,
      night,
      threats: scanMobs(bot, radius, position),
    };
  } catch (_) {
    return null;
  }
}

// --- STATE_DIFF -----------------------------------------------------------

function inventoryTotals(list) {
  const totals = new Map();
  (Array.isArray(list) ? list : []).forEach((item) => {
    const id = Number(item && item.id);
    if (!Number.isFinite(id)) return;
    const prev = totals.get(id) || { id, count: 0, name: item.name || `#${id}` };
    prev.count += Number(item.count) || 0;
    if (!prev.name && item.name) prev.name = item.name;
    totals.set(id, prev);
  });
  return totals;
}

/**
 * Разница снапшотов: только added/removed/changed по инвентарю и
 * food/saturation/health. Если изменений нет — { empty: true }.
 */
function diffSnapshots(before, after) {
  if (!before || !after) return null;
  try {
    const out = {};
    const b = inventoryTotals(before.inventory);
    const a = inventoryTotals(after.inventory);
    const added = [];
    const removed = [];
    const changed = [];
    a.forEach((item, id) => {
      const prev = b.get(id);
      if (!prev) {
        added.push({ id, count: item.count, name: item.name });
      } else if (prev.count !== item.count) {
        changed.push({
          id,
          name: item.name || prev.name,
          from: prev.count,
          to: item.count,
          delta: item.count - prev.count,
        });
      }
    });
    b.forEach((item, id) => {
      if (!a.has(id)) removed.push({ id, count: item.count, name: item.name });
    });
    if (added.length) out.added = added;
    if (removed.length) out.removed = removed;
    if (changed.length) out.changed = changed;
    ['food', 'saturation', 'health'].forEach((key) => {
      const from = numOrNull(before[key]);
      const to = numOrNull(after[key]);
      if (from != null && to != null && from !== to) out[key] = { from, to, delta: round2(to - from) };
    });
    if (!Object.keys(out).length) out.empty = true;
    return out;
  } catch (_) {
    return null;
  }
}

// --- публичное API --------------------------------------------------------

/**
 * Настроить путь/сессию без ротации. Возврат: { ok, reason?, data }.
 * fs-ошибки не бросают исключение.
 */
function init(options) {
  const o = options || {};
  const file = resolvePath(o.path);
  state.path = file;
  state.prevPath = o.prevPath || path.join(path.dirname(file), PREV_NAME);
  if (typeof o.itemName === 'function') state.itemName = o.itemName;
  if (o.session) state.session = String(o.session);
  if (!state.session) state.session = newSessionId();
  if (o.active !== false) state.active = true;
  const ensured = ensureFile();
  return {
    ok: ensured.ok,
    reason: ensured.reason,
    data: {
      path: state.path,
      prevPath: state.prevPath,
      session: state.session,
      active: state.active,
    },
  };
}

/**
 * Старт сессии: ротация прошлого лога (по умолчанию) + новый session id.
 * Возврат: { ok, reason?, data: { path, prevPath, session, rotated } }.
 */
function sessionStart(options) {
  const o = options || {};
  const file = resolvePath(o.path);
  state.path = file;
  state.prevPath = o.prevPath || path.join(path.dirname(file), PREV_NAME);
  if (typeof o.itemName === 'function') state.itemName = o.itemName;
  state.active = o.active !== false;
  const rotation = o.rotate === false ? { ok: true, rotated: false } : rotate();
  state.session = o.session ? String(o.session) : newSessionId();
  state.ring = [];
  state.active = state.active && rotation.ok;
  const ensured = rotation.ok ? ensureFile() : { ok: false, reason: rotation.reason };
  state.active = state.active && ensured.ok;
  return {
    ok: ensured.ok && rotation.ok,
    reason: ensured.reason || rotation.reason,
    data: {
      path: state.path,
      prevPath: state.prevPath,
      session: state.session,
      rotated: !!rotation.rotated,
      active: state.active,
    },
  };
}

/** Выключить запись (используется тестами и не прерывает работу бота). */
function disable() {
  state.active = false;
  return { ok: true, data: { active: false } };
}

/**
 * Начать действие. Возврат — токен для endAction.
 * options: { bot, before, snapshotOptions }
 */
function startAction(name, ctx, options) {
  const o = options || {};
  const before = o.before !== undefined
    ? o.before
    : (state.active && o.bot ? snapshot(o.bot, o.snapshotOptions) : null);
  const token = {
    action: name == null ? null : String(name),
    start: now(),
    before: before || null,
    ctx: ctx || null,
  };
  if (state.active) {
    const record = baseRecord('ACTION_START', token.action);
    record.ts = token.start;
    record.ctx = token.ctx;
    writeLine(record);
  }
  return token;
}

/**
 * Завершить действие (токен от startAction либо имя + объект).
 * result: { ok, reason, durationMs, before, after, stateDiff, ctx }
 */
function endAction(nameOrToken, result) {
  const r = result || {};
  const token = nameOrToken && typeof nameOrToken === 'object' ? nameOrToken : null;
  const name = token ? token.action : (nameOrToken == null ? null : String(nameOrToken));
  const before = r.before !== undefined ? r.before : (token ? token.before : null);
  const after = r.after !== undefined ? r.after : null;
  const durationMs = r.durationMs != null
    ? Number(r.durationMs)
    : (token ? now() - token.start : null);
  const record = baseRecord('ACTION_RESULT', name);
  record.ok = r.ok === undefined ? null : !!r.ok;
  record.reason = r.reason == null ? null : String(r.reason);
  record.durationMs = Number.isFinite(durationMs) ? durationMs : null;
  record.stateDiff = r.stateDiff !== undefined ? r.stateDiff : diffSnapshots(before, after);
  record.ctx = r.ctx !== undefined ? r.ctx : (token ? token.ctx : null);
  record.state = after || null;
  if (state.active) {
    writeLine(record);
    pushRing(record);
  }
  return record;
}

/** Событие (death/kicked/error/end/...): action = имя события, данные в ctx. */
function record(event, data) {
  const payload = baseRecord('EVENT', event);
  payload.ctx = data === undefined ? null : data;
  if (state.active) writeLine(payload);
  return payload;
}

function resultOk(result) {
  if (result && typeof result === 'object' && Object.prototype.hasOwnProperty.call(result, 'ok')) {
    return !!result.ok;
  }
  return true;
}

function resultReason(result) {
  if (result && typeof result === 'object' && result.reason != null) return String(result.reason);
  return null;
}

function safeCtx(fn, args) {
  try { return fn.apply(null, args); } catch (_) { return null; }
}

function callCtx(fn, args) {
  try { return fn(args); } catch (_) { return null; }
}

/**
 * Тонкая обёртка: сохраняет возврат/throw/async/callback-поведение исходной
 * функции и пишет ACTION_START/ACTION_RESULT. Promise не подменяется на
 * «свой» результат: возвращается исходный value, ошибка пробрасывается.
 *
 * options:
 *   getBot(args) — как достать bot (по умолчанию args[0]);
 *   ctx(args) — контекст старта;
 *   resultCtx(result, args) — доп. контекст результата;
 *   snapshotOptions — параметры snapshot().
 */
function wrap(name, fn, options) {
  if (typeof fn !== 'function') return fn;
  const o = options || {};
  const wrapped = function () {
    const args = Array.prototype.slice.call(arguments);
    if (!state.active) return fn.apply(this, args);
    const bot = typeof o.getBot === 'function' ? o.getBot(args) : args[0];
    const ctx = typeof o.ctx === 'function' ? callCtx(o.ctx, args) : (o.ctx || null);
    const token = startAction(name, ctx, { bot, snapshotOptions: o.snapshotOptions });
    const finish = (result, err) => {
      let endCtx = token.ctx;
      if (!err && typeof o.resultCtx === 'function') {
        const extra = safeCtx(o.resultCtx, [result, args]);
        if (extra) endCtx = Object.assign({}, endCtx || {}, extra);
      }
      endAction(token, {
        ok: err ? false : resultOk(result),
        reason: err ? errorText(err) : resultReason(result),
        before: token.before,
        after: snapshot(bot, o.snapshotOptions),
        ctx: endCtx,
      });
    };
    let result;
    try {
      result = fn.apply(this, args);
    } catch (err) {
      finish(null, err);
      throw err;
    }
    if (result && typeof result.then === 'function') {
      return result.then(
        (value) => { finish(value, null); return value; },
        (err) => { finish(null, err); throw err; },
      );
    }
    finish(result, null);
    return result;
  };
  try {
    Object.defineProperty(wrapped, 'name', { value: fn.name || name, configurable: true });
  } catch (_) {}
  return wrapped;
}

function isActive() {
  return !!state.active;
}

module.exports = {
  // конфигурация
  init, sessionStart, disable, isActive,
  // записи
  startAction, endAction, record, wrap,
  // снимки/диагностика
  snapshot, diffSnapshots, recent,
  MAX_RING, THREAT_RADIUS, DEFAULT_PATH,
};
