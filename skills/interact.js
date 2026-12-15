'use strict';

/*
 * interact.useBlock — одиночное ПКМ по блоку (Minecraft 1.6.4 / Protocol 78).
 *
 * Пакеты строго через bot.client.write():
 *   0x12 { entityId, animation: 1 }  (swing)
 *   0x0f { x,y,z, direction, heldItem, cursorX:8,cursorY:8,cursorZ:8 }
 * Курсор 8,8,8 — ровно 6 байт short благодаря патчу №25; raw-записи нет.
 * По умолчанию direction=1. opts.face (0..5) — только явный override;
 * opts.lookAt=false отключает поворот. Отдельный computeFace НЕ вызывается
 * автоматически и не влияет на direction, если opts.face не передан.
 */

const Vec3 = require('vec3').Vec3;
const { ok, fail } = require('./result');
const { MAX_REACH, faceToward, toPacketHeldItem } = require('./blocks');

const DEFAULT_DIRECTION = 1;
const CURSOR_X = 8;
const CURSOR_Y = 8;
const CURSOR_Z = 8;
const REACH_XZ = MAX_REACH == null ? 4.5 : MAX_REACH;

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function hasBlockPos(pos) {
  return !!pos && isFiniteNumber(pos.x) && isFiniteNumber(pos.y) && isFiniteNumber(pos.z);
}

function hasBotPosition(bot) {
  return !!bot && !!bot.entity && !!bot.entity.position
    && isFiniteNumber(bot.entity.position.x)
    && isFiniteNumber(bot.entity.position.y)
    && isFiniteNumber(bot.entity.position.z);
}

function distXZ(a, b) {
  return Math.sqrt((a.x - b.x) ** 2 + (a.z - b.z) ** 2);
}

function rejected(code, reason, data) {
  return fail(code, reason, data || {});
}

function packetInvalid(reason, data) {
  return rejected('PACKET_INVALID', reason, data);
}

/*
 * computeFace(blockPos, botPos):
 *   faceToward возвращает грань БЛОКА, в которую кликают, а не направление
 *   взгляда игрока. Бот восточнее двери → dx>0 → face 5 (+X / east).
 *   «West (4)» со скриншота может означать взгляд игрока на запад, но это
 *   не значение packet.direction для клика по грани. Face 4 (-X / west) —
 *   отдельный случай бота западнее блока, а не «West» взгляда.
 * Вызывается faceToward(blockCenter, botPos). Fallback 4 используется ТОЛЬКО
 * при полном вырождении dx=dz=dy=0; иначе faceToward сохраняется.
 */
function computeFace(blockPos, botPos) {
  const baseX = blockPos ? Number(blockPos.x) : NaN;
  const baseY = blockPos ? Number(blockPos.y) : NaN;
  const baseZ = blockPos ? Number(blockPos.z) : NaN;

  const blockCenter = {
    x: baseX + 0.5,
    y: baseY + 0.5,
    z: baseZ + 0.5,
  };

  let dx = NaN;
  let dy = NaN;
  let dz = NaN;
  if (botPos) {
    dx = Number(botPos.x) - blockCenter.x;
    dy = Number(botPos.y) - blockCenter.y;
    dz = Number(botPos.z) - blockCenter.z;
  }

  const toward = faceToward(blockCenter, botPos);
  if (dx === 0 && dz === 0 && dy === 0) return 4; // только полная вырожденность
  return toward;
}

function useBlock(bot, pos, opts) {
  const options = opts || {};

  if (!bot || !bot.client || typeof bot.client.write !== 'function') {
    return rejected('NO_CLIENT', 'нет bot.client.write', { pos });
  }
  if (!hasBlockPos(pos)) {
    return packetInvalid('pos должен содержать конечные x/y/z', { pos });
  }
  if (!bot.entity || !bot.entity.position) {
    return rejected('NO_BOT_POSITION', 'нет bot.entity.position', { pos });
  }
  if (!hasBotPosition(bot)) {
    return rejected('NO_BOT_POSITION', 'bot.entity.position должен содержать конечные x/y/z', { pos });
  }

  let direction = DEFAULT_DIRECTION;
  if (options.face !== undefined) {
    if (!Number.isInteger(options.face) || options.face < 0 || options.face > 5) {
      return packetInvalid('opts.face должен быть целым числом 0..5', { face: options.face });
    }
    direction = options.face;
  }

  const px = Math.floor(pos.x);
  const py = Math.floor(pos.y);
  const pz = Math.floor(pos.z);

  const blockAtPoint = new Vec3(px, py, pz);
  let block = null;
  if (typeof bot.blockAt !== 'function') {
    return rejected('BLOCK_NOT_LOADED', 'bot.blockAt недоступен', { pos: { x: px, y: py, z: pz } });
  }
  try {
    block = bot.blockAt(blockAtPoint);
  } catch (err) {
    return rejected('BLOCK_NOT_LOADED', 'bot.blockAt ошибка', { message: err && err.message });
  }
  if (!block) {
    return rejected('BLOCK_NOT_LOADED', 'блок не загружен', { pos: { x: px, y: py, z: pz } });
  }

  const entityPosition = bot.entity.position;
  const packetDistanceXZ = distXZ(entityPosition, { x: px, y: py, z: pz });
  if (packetDistanceXZ > REACH_XZ) {
    return rejected('OUT_OF_REACH', 'слишком далеко', { dist: packetDistanceXZ, max: REACH_XZ });
  }

  const cx = px + 0.5;
  const cy = py + 0.5;
  const cz = pz + 0.5;

  if (options.lookAt !== false) {
    try { bot.lookAt(new Vec3(cx, cy, cz), true); } catch (_) {}
  }

  let heldItem;
  try { heldItem = toPacketHeldItem(bot.heldItem); } catch (_) { heldItem = { id: -1 }; }

  const params = {
    x: px,
    y: py,
    z: pz,
    direction,
    heldItem,
    cursorX: CURSOR_X,
    cursorY: CURSOR_Y,
    cursorZ: CURSOR_Z,
  };

  try {
    bot.client.write(0x12, { entityId: bot.entity.id, animation: 1 });
    bot.client.write(0x0f, params);
  } catch (err) {
    return packetInvalid('ошибка сериализации/отправки пакета', { message: err && err.message });
  }

  return ok({
    block,
    face: direction,
    direction,
    dist: packetDistanceXZ,
    packetId: 0x0f,
    cursorBytes: 6,
  });
}

module.exports = {
  useBlock,
  computeFace,
};
