'use strict';

/*
 * blocks — поиск блоков и одиночные действия ПКМ/ЛКМ по блоку.
 * Контракт всех функций: { ok: boolean, reason?: string, data?: any }.
 * 0x0f отправляется строго через bot.client.write(): патч №25 задаёт
 * cursorX/Y/Z = short / 32000 (6 байт), отправка writeRaw() запрещена.
 */

const Vec3 = require('vec3').Vec3;
const telemetry = require('../telemetry');

const MAX_REACH = 4.5;
const ok = (data) => ({ ok: true, data });
const fail = (reason, data) => ({ ok: false, reason, data });

const pointCtx = (p) => (p && p.x != null
  ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }
  : null);

const distXZ = (a, b) => Math.sqrt((a.x - b.x) ** 2 + (a.z - b.z) ** 2);
// Minecraft 1.6.4 0x0e face convention:
// 0=-Y (bottom), 1=+Y (top), 2=-Z (north), 3=+Z (south), 4=-X (west), 5=+X (east).
// Returns the block side approached from entityPosition: the horizontal axis
// with the largest delta wins; 1/0 only when the vertical delta dominates.
function faceToward(blockPoint, entityPosition) {
  if (!blockPoint || !entityPosition) return 1; // mineflayer default (top)
  const dx = Number(entityPosition.x) - Number(blockPoint.x);
  const dy = Number(entityPosition.y) - Number(blockPoint.y);
  const dz = Number(entityPosition.z) - Number(blockPoint.z);
  if (![dx, dy, dz].every(Number.isFinite)) return 1;
  const horizontal = Math.max(Math.abs(dx), Math.abs(dz));
  if (horizontal === 0) return dy >= 0 ? 1 : 0;
  // Bias to a horizontal side when |dy| < 1.0 (standing beside, not above).
  if (Math.abs(dy) >= 1.0 && Math.abs(dy) > horizontal) return dy >= 0 ? 1 : 0; // vertical dominates
  if (Math.abs(dx) >= Math.abs(dz)) return dx > 0 ? 5 : 4; // bot east -> block east side
  return dz > 0 ? 3 : 2; // bot south -> block south side
}
// Последний рубеж: bot.blockAt() требует Vec3 (.floored()), поэтому даже
// plain-координаты от вызывающих нормализуются до обращения к миру.
const vec3 = (p) => new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));

// HeldItem в 0x0f: либо готовые поля пакета ({ id, ... }), либо item-объект
// инвентаря ({ type, count, metadata, nbt }). null всегда означает пустую руку.
function toPacketHeldItem(item) {
  if (!item) return { id: -1 };
  if (item.id != null) return Object.assign({}, item);
  if (item.type == null || item.type === -1) return { id: -1 };
  return {
    id: Number(item.type),
    itemCount: item.count,
    itemDamage: item.metadata || 0,
    nbtData: item.nbt || Buffer.alloc(0),
  };
}

function toIdSet(ids) {
  if (ids == null) return new Set();
  if (ids instanceof Set) return new Set(Array.from(ids).map(Number));
  const list = Array.isArray(ids) ? ids : [ids];
  return new Set(list.map(Number));
}

function findNearestBlock(bot, ids, radius, options) {
  const o = options || {};
  if (!bot || typeof bot.blockAt !== 'function') return fail('нет доступа к миру');
  const center = o.center || (bot.entity && bot.entity.position);
  if (!center) return fail('нет позиции бота');
  const wanted = toIdSet(ids);
  if (!wanted.size) return fail('список ID пуст');

  const cx = Math.floor(center.x);
  const cy = Math.floor(center.y);
  const cz = Math.floor(center.z);
  const r = Number.isFinite(Number(radius)) ? Number(radius) : 8;
  const dyMin = Number.isFinite(Number(o.dyMin)) ? Number(o.dyMin) : -3;
  const dyMax = Number.isFinite(Number(o.dyMax)) ? Number(o.dyMax) : 3;
  let best = null;
  let bestDist = r;
  let bestPoint = null;

  for (let dy = dyMin; dy <= dyMax; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        const point = new Vec3(cx + dx, cy + dy, cz + dz);
        const block = bot.blockAt(point);
        if (!block || !wanted.has(block.type)) continue;
        // Optional caller filter (e.g. only LOG #17 metadata 0-3, not stumps).
        // Default unchanged: no filter means every wanted type is accepted.
        if (typeof o.filter === 'function' && !o.filter(block, point)) continue;
        const d = distXZ(center, point);
        if (d < bestDist) {
          bestDist = d;
          best = block;
          bestPoint = point;
        }
      }
    }
  }
  if (!best) return fail('блок не найден', { block: null, dist: Infinity, radius: r });
  return ok({ block: best, point: bestPoint || best.position, dist: bestDist, radius: r });
}

function useBlock(bot, pos, face, deps) {
  const d = deps || {};
  if (!bot || !bot.client || typeof bot.client.write !== 'function') return fail('нет клиента');
  if (!pos || pos.x == null || pos.y == null || pos.z == null) return fail('нет координат блока');
  const blockPos = vec3(pos);
  const p = bot.entity && bot.entity.position;
  if (!p) return fail('нет позиции бота');
  const block = typeof bot.blockAt === 'function' ? bot.blockAt(blockPos) : null;
  if (!block) return fail('блок не загружен', { dist: null });
  const dist = distXZ(p, blockPos);
  if (dist > MAX_REACH) return fail(`слишком далеко (${dist.toFixed(1)} бл.)`, { dist, max: MAX_REACH });

  // emptyHand: пустая рука — сорняки убираются ПКМ, а не ЛКМ (fact от игрока).
  // direction=1 и короткий курсор 6 байт сохраняются без изменений (патч №25).
  const direction = d.emptyHand ? 1 : (face == null ? 1 : Number(face));
  const target = blockPos.offset(0.5, 0.5, 0.5);
  if (d.lookAt !== false && typeof bot.lookAt === 'function') {
    try { bot.lookAt(target, true); } catch (_) {}
  }
  if (bot.entity && bot.entity.id != null) {
    bot.client.write(0x12, { entityId: bot.entity.id, animation: 1 });
  }
  const held = d.emptyHand
    ? { id: -1 }
    : toPacketHeldItem(d.heldItemOverride != null ? d.heldItemOverride : bot.heldItem);
  const params = {
    x: blockPos.x, y: blockPos.y, z: blockPos.z,
    direction,
    heldItem: held,
    // short/32000: сериализатор патча №25 пишет ровно 6 байт курсора.
    cursorX: 8, cursorY: 8, cursorZ: 8,
  };
  bot.client.write(0x0f, params);
  return ok({ block, dist, packetId: 0x0f, params, cursorBytes: 6, max: MAX_REACH });
}

function digBlockOnce(bot, pos, deps) {
  const d = deps || {};
  if (!bot || !bot.client || typeof bot.client.write !== 'function') return fail('нет клиента');
  if (!pos || pos.x == null || pos.y == null || pos.z == null) return fail('нет координат блока');
  const blockPos = vec3(pos);
  const p = bot.entity && bot.entity.position;
  if (!p) return fail('нет позиции бота');
  const dist = distXZ(p, blockPos);
  if (dist > MAX_REACH) return fail(`слишком далеко (${dist.toFixed(1)} бл.)`, { dist, max: MAX_REACH });

  const base = { x: blockPos.x, y: blockPos.y, z: blockPos.z, face: 1 };
  bot.client.write(0x0e, Object.assign({ status: 0 }, base));
  const timer = d.setTimeout || setTimeout;
  timer(() => {
    try { bot.client.write(0x0e, Object.assign({ status: 1 }, base)); } catch (_) {}
    if (typeof d.onDone === 'function') d.onDone(null, { start: base, stop: base });
  }, Number(d.digMs) || 120);
  return ok({ start: base, pending: true, dist, max: MAX_REACH });
}

/*
 * digBlockFull — полный dig блока (статус 0 start + статус 2 finish), НЕ меняет digBlockOnce.
 * Контракт: { ok, reason?, data }. Пакеты только через bot.client.write(); raw socket writes НЕ используются.
 * Предпочитает mineflayer bot.dig(block, cb): mineflayer сам шлёт 0x0e status 0/1 + status 2 через
 * bot.client.write (node_modules/mineflayer/lib/plugins/digging.js finishDigging status:2).
 * Если bot.dig недоступен — fallback: 0x0e status 0 затем 0x0e status 2 вручную через bot.client.write.
 * Reach: distXZ <= MAX_REACH=4.5. НЕ навигирует (navigation — на вызывающем, bootstrap.ensureWithinReach).
 */
async function digBlockFull(bot, pos, deps) {
  const d = deps || {};
  if (!bot || !bot.client || typeof bot.client.write !== 'function') return fail('нет клиента');
  if (!pos || pos.x == null || pos.y == null || pos.z == null) return fail('нет координат блока');
  const blockPos = vec3(pos);
  const p = bot.entity && bot.entity.position;
  if (!p) return fail('нет позиции бота');
  const dist = distXZ(p, blockPos);
  if (dist > MAX_REACH) return fail(`слишком далеко (${dist.toFixed(1)} бл.)`, { dist, max: MAX_REACH });

  // Предпочитаем mineflayer bot.dig(block, cb) (0x0e status 0/1 + status 2 внутри mineflayer).
  if (typeof bot.dig === 'function') {
    const block = typeof bot.blockAt === 'function' ? bot.blockAt(blockPos) : null;
    if (!block) return fail('блок не загружен', { dist, max: MAX_REACH });
    try {
      await new Promise((resolve, reject) => {
        let settled = false;
        bot.dig(block, (err) => {
          if (settled) return;
          settled = true;
          if (err) reject(err); else resolve();
        });
      });
      // bot.dig may finish LOCALLY through mineflayer's timeout path
      // (digging.js:75-90 injects local air and calls cb) while the server never
      // broke the block. Re-read the world after a short wait: local
      // `_updateBlock` can mask the real server state.
      const waitRaw = Number(d.confirmWaitMs == null ? 250 : d.confirmWaitMs);
      const waitMs = Number.isFinite(waitRaw) && waitRaw >= 0 ? waitRaw : 250;
      if (waitMs > 0) await new Promise((resolve) => (d.setTimeout || setTimeout)(resolve, waitMs));
      const blockAfter = typeof bot.blockAt === 'function' ? bot.blockAt(blockPos) : null;
      const typeBefore = Number(block.type);
      const typeAfter = blockAfter ? Number(blockAfter.type) : null;
      if (typeAfter === typeBefore) {
        return fail('dig_not_confirmed', {
          message: 'block type unchanged after bot.dig callback (local _updateBlock can mask server state)',
          blockBefore: { type: typeBefore, metadata: block.metadata == null ? 0 : Number(block.metadata) },
          blockAfter: blockAfter ? { type: typeAfter, metadata: blockAfter.metadata == null ? 0 : Number(blockAfter.metadata) } : null,
          dist, max: MAX_REACH, method: 'bot.dig',
        });
      }
      return ok({ block, dist, max: MAX_REACH, method: 'bot.dig', packetId: 0x0e, status: [0, 2], finishDigging: true });
    } catch (err) {
      return fail('dig_failed', { message: err && err.message, dist, max: MAX_REACH, method: 'bot.dig' });
    }
  }

  // Fallback (bot.dig недоступен): 0x0e status 0 (start) затем 0x0e status 2 (finishDigging).
  const base = { x: blockPos.x, y: blockPos.y, z: blockPos.z, face: 1 };
  try {
    bot.client.write(0x0e, Object.assign({ status: 0 }, base));
    bot.client.write(0x0e, Object.assign({ status: 2 }, base));
  } catch (err) { return fail('dig_failed', { message: err && err.message, dist, max: MAX_REACH, method: '0x0e' }); }
  return ok({ dist, max: MAX_REACH, method: '0x0e', packetId: 0x0e, status: [0, 2], finishDigging: true });
}

/*
 * digBlockHold — удержание ЛКМ по блоку: 0x0e status 0 ОДИН раз, затем polling
 * observe()/shouldStop() каждые pollMs (150) до holdMs (20000), и РОВНО ОДИН
 * терминальный пакет в finally: status 2 при deps.finish === true, иначе status 1
 * (cancel); никогда оба. deps.release === false отключает терминальный пакет.
 * digBlockOnce не меняется. Пакеты только через bot.client.write().
 * deps.swing === true шлёт 0x12 { entityId: bot.entity.id, animation: 1 }
 * каждые ~350 мс (точные поля из mineflayer/lib/plugins/digging.js:27-32);
 * если bot.entity.id нет — swing пропускается (swingSkipped='no_entity_id').
 * deps.face (default 1, как hard-coded face в digging.js:22) уходит в 0x0e.
 * observe/shouldStop получают { heldMs, block }; вернули true -> stoppedBy
 * 'observe', строку 'released' -> stoppedBy 'released', иначе по таймауту
 * 'timeout'. Возврат { ok, data }: data = { heldMs, stoppedBy, statuses,
 * terminalStatus, finish, swingCount, swingSkipped, blockBefore, blockAfter,
 * released, dist, max }. Не бросает unhandled.
 * Для тестов инжектируются deps.now / deps.sleep (детерминированное время).
 */
async function digBlockHold(bot, pos, deps) {
  const d = deps || {};
  if (!bot || !bot.client || typeof bot.client.write !== 'function') return fail('нет клиента');
  if (!pos || pos.x == null || pos.y == null || pos.z == null) return fail('нет координат блока');
  const blockPos = vec3(pos);
  const p = bot.entity && bot.entity.position;
  if (!p) return fail('нет позиции бота');
  const dist = distXZ(p, blockPos);
  if (dist > MAX_REACH) return fail(`слишком далеко (${dist.toFixed(1)} бл.)`, { dist, max: MAX_REACH });

  const now = typeof d.now === 'function' ? d.now : Date.now;
  const sleep = typeof d.sleep === 'function' ? d.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const holdRaw = Number(d.holdMs == null ? 20000 : d.holdMs);
  const holdMs = Number.isFinite(holdRaw) && holdRaw >= 0 ? holdRaw : 20000;
  const pollRaw = Number(d.pollMs == null ? 150 : d.pollMs);
  const pollMs = Number.isFinite(pollRaw) && pollRaw >= 0 ? pollRaw : 150;
  const finish = d.finish === true; // terminal status 2 (finish) instead of 1 (cancel)
  const swing = d.swing === true;
  const swingRaw = Number(d.swingMs == null ? 350 : d.swingMs);
  const swingMs = Number.isFinite(swingRaw) && swingRaw > 0 ? swingRaw : 350;
  const canSwing = swing && !!(bot.entity && bot.entity.id != null);
  const swingSkipped = swing && !canSwing ? 'no_entity_id' : null;
  let swingCount = 0;
  let lastSwingAt = 0;
  const sendSwing = () => {
    if (!canSwing) return;
    try { bot.client.write(0x12, { entityId: bot.entity.id, animation: 1 }); swingCount++; } catch (_) {}
  };
  const blockAt = (pnt) => (typeof bot.blockAt === 'function' ? bot.blockAt(pnt) : null);
  const blockBefore = blockAt(blockPos);
  const signal = d.signal || null;
  const aborted = () => !!(signal && signal.aborted);
  let preempted = false;
  let statusSent = false;
  let onAbort = null;
  const sleepWithSignal = (ms) => {
    if (aborted()) return Promise.resolve(false);
    if (!signal || typeof signal.addEventListener !== 'function') return Promise.resolve(sleep(ms)).then(() => !aborted()).catch(() => false);
    return new Promise((resolve) => {
      let done = false;
      const finishSleep = (value) => {
        if (done) return; done = true;
        if (typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onSleepAbort);
        resolve(value);
      };
      const onSleepAbort = () => finishSleep(false);
      Promise.resolve(sleep(ms)).then(() => finishSleep(!aborted())).catch(() => finishSleep(false));
      signal.addEventListener('abort', onSleepAbort, { once: true });
      if (aborted()) finishSleep(false);
    });
  };

  // Сервер может требовать взгляд на блок; ошибки lookAt не фатальны.
  if (d.lookAt !== false && typeof bot.lookAt === 'function') {
    try { bot.lookAt(blockPos.offset(0.5, 0.5, 0.5), true); } catch (_) {}
  }

  const faceRaw = Number(d.face == null ? 1 : d.face);
  const face = Number.isFinite(faceRaw) ? faceRaw : 1;
  const base = { x: blockPos.x, y: blockPos.y, z: blockPos.z, face };
  const statuses = [];
  let heldMs = 0;
  let stoppedBy = 'timeout';
  const startedAt = now();
  try {
    if (aborted()) return fail('preempted', { statuses, heldMs, blockBefore, stoppedBy: 'preempted' });
    bot.client.write(0x0e, Object.assign({ status: 0 }, base)); // start held, exactly once
    statusSent = true;
    statuses.push(0);
    sendSwing();
    if (signal && typeof signal.addEventListener === 'function') {
      onAbort = () => { preempted = true; stoppedBy = 'preempted'; };
      signal.addEventListener('abort', onAbort, { once: true });
      if (aborted()) { preempted = true; stoppedBy = 'preempted'; }
    }
    for (;;) {
      heldMs = now() - startedAt;
      if (aborted() || preempted) { preempted = true; stoppedBy = 'preempted'; break; }
      if (heldMs >= holdMs) { stoppedBy = 'timeout'; break; }
      await sleepWithSignal(Math.min(pollMs, holdMs - heldMs));
      heldMs = now() - startedAt;
      if (aborted() || preempted) { preempted = true; stoppedBy = 'preempted'; break; }
      if (canSwing && heldMs - lastSwingAt >= swingMs) { sendSwing(); lastSwingAt = heldMs; }
      const snapshot = { heldMs, block: blockAt(blockPos) };
      let stop = null;
      if (typeof d.observe === 'function') { try { stop = d.observe(snapshot); } catch (_) { stop = null; } }
      if (!stop && typeof d.shouldStop === 'function') { try { stop = d.shouldStop(snapshot); } catch (_) { stop = null; } }
      if (stop) { stoppedBy = stop === 'released' ? 'released' : 'observe'; break; }
    }
  } catch (err) {
    return fail('dig_failed', { message: err && err.message, dist, max: MAX_REACH, statuses, heldMs, blockBefore });
  } finally {
    // Exactly one terminal 0x0e packet, even on timeout/early stop/exception.
    if (signal && onAbort && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
    if (statusSent && d.release !== false) {
      const terminal = (aborted() || preempted) ? 1 : (finish ? 2 : 1);
      try { bot.client.write(0x0e, Object.assign({ status: terminal }, base)); statuses.push(terminal); } catch (_) {}
    }
  }
  const terminalStatus = statuses.length > 1 ? statuses[statuses.length - 1] : null;
  return ok({ heldMs, stoppedBy, statuses, terminalStatus, finish, swingCount, swingSkipped,
    blockBefore, blockAfter: blockAt(blockPos), released: statuses.includes(1), preempted,
    dist, max: MAX_REACH, holdMs, pollMs });
}

module.exports = {
  MAX_REACH, findNearestBlock, useBlock, digBlockOnce, digBlockHold, faceToward, toPacketHeldItem,
  // Телеметрия: ACTION_START/ACTION_RESULT по факту dig. Сама digBlockFull и
  // digBlockOnce не меняются (digBlockOnce обязан остаться байт-в-байт).
  digBlockFull: telemetry.wrap('digBlockFull', digBlockFull, {
    ctx: (args) => ({ pos: pointCtx(args[1]) }),
    resultCtx: (r) => (r && r.data
      ? {
        method: r.data.method || null,
        dist: r.data.dist != null ? r.data.dist : null,
        message: r.data.message || null,
        blockBefore: r.data.blockBefore
          || (r.data.block ? { type: r.data.block.type, metadata: r.data.block.metadata == null ? 0 : Number(r.data.block.metadata) } : null),
      }
      : null),
  }),
};
