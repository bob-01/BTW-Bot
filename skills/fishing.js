'use strict';

/*
 * fishing — разовая рыбалка BTW CE 3.1.1 (только диагностическая команда).
 * Контракт всех функций: { ok: boolean, reason?: string, data?: any }.
 *
 * ID из рантайм-реестра (dumps/registry-dump.txt), НЕ из JAR:
 *   346 удочка, 22541 «удочка с наживкой», 8/9 вода (блоки).
 *   Отдельного bait-предмета реестр НЕ подтверждает: options.baitRodId —
 *   ГИПОТЕЗА и по умолчанию НЕ включается (по умолчанию идёт 346).
 *
 * Пакеты: 0x10 + 0x0f курсор short/32000 (ровно 6 байт, патч №25) строго
 * через bot.client.write(). Поплавок: 0x17 type===90 ИЛИ
 * entity.objectType === 'fishingFloat' (строка). Velocity: 0x1c raw short
 * ×5/32000 (mineflayer/lib/conversions.js:8).
 *
 * ГИПОТЕЗА (подсечка): в ЭТОМ стеке bot.useOn()/mount() = useEntity(target,
 * false), а bot.attack() = useEntity(target, true)
 * (mineflayer/lib/plugins/entities.js:345-348 и :367-372). То есть
 * leftClick:true — АТАКА, а не правый клик. Семантика подсечки в BTW НЕ
 * подтверждена: ни сам факт, что это 0x07, ни значение leftClick. По умолчанию
 * оставляем true как отправную точку; переопределяется options.hookLeftClick.
 * Живая проверка (!рыбалка) обязательна — НЕ считать выбранное значение фактом.
 *
 * ГИПОТЕЗА: «резкий рывок» по |velY| >= порогу. Безопасный дефолт 0.05
 * бл./тик выбран как заведомо выше обычного дрейфа поплавка; порог
 * переопределяется options.biteVelocityThreshold. Живая проверка не проводилась.
 */

const Vec3 = require('vec3').Vec3;
const skillForage = require('./forage');
const skillInventory = require('./inventory');
const skillMovement = require('./movement');
const telemetry = require('../telemetry');
const { waitForArrival } = require('./hunting');

const FISHING_ROD_ID = 346;
const BAITED_ROD_ID = 22541; // ГИПОТЕЗА наживки — по умолчанию НЕ используется
const WATER_IDS = new Set([8, 9]);
const FLOAT_SPAWN_TYPE = 90;
const FLOAT_OBJECT_TYPE = 'fishingFloat';
const VELOCITY_SCALE = 5 / 32000;
const DEFAULT_BITE_VELOCITY_THRESHOLD = 0.05; // ГИПОТЕЗА (см. заголовок)
const FLOAT_TIMEOUT_MS = 35000;
const LOOT_RADIUS = 6;

const ok = (data) => ({ ok: true, data });
const fail = (reason, data) => ({ ok: false, reason, data });
const distXZ = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const floorPos = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
// bot.blockAt()/goTo() требуют Vec3 (.floored()); floorPos выше — только для
// ключей, логов и data-полей, в мир/навигацию уходит vec3().
const vec3 = (p) => new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));

function toIdSet(ids) {
  if (ids instanceof Set) return new Set(Array.from(ids).map(Number));
  const list = Array.isArray(ids) ? ids : [ids];
  return new Set(list.map(Number));
}

/** Сырой short 0x1c → velocity в блоках/тик (конверсия mineflayer 5/32000). */
function fromNotchVelocityY(raw) {
  const n = Number(raw);
  return Number.isFinite(n) ? n * VELOCITY_SCALE : 0;
}

/** Эвристика рывка (ГИПОТЕЗА): модуль вертикальной скорости больше порога. */
function isBiteJerk(velY, threshold) {
  const raw = Number(threshold);
  const limit = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_BITE_VELOCITY_THRESHOLD;
  return Math.abs(Number(velY) || 0) >= limit;
}

/** Вода 8/9 рядом с точкой stand-off. Без воды таймеры/подписки не создаются. */
function findNearbyWater(bot, point, radius, options) {
  const o = options || {};
  if (!bot || typeof bot.blockAt !== 'function') return fail('нет доступа к миру');
  if (!point || point.x == null || point.y == null || point.z == null) {
    return fail('нет координат точки у воды');
  }
  const wanted = o.waterIds ? toIdSet(o.waterIds) : WATER_IDS;
  const raw = Number(radius);
  const r = Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 5;
  const center = vec3(point);
  let best = null;
  let bestDist = Infinity;
  let scanned = 0;
  for (let dy = -2; dy <= 1; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        const p = new Vec3(center.x + dx, center.y + dy, center.z + dz);
        const block = bot.blockAt(p);
        if (!block || !wanted.has(Number(block.type))) continue;
        scanned++;
        const d = distXZ(point, p);
        if (d < bestDist) {
          bestDist = d;
          best = p;
        }
      }
    }
  }
  if (!best) return fail('вода рядом не найдена', { center, radius: r, scanned });
  return ok({ point: best, dist: distXZ(point, best), scanned });
}

/** HeldItem для 0x0f: как в skills/blocks.js — item-объект инвентаря или готовый пакет. */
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

/**
 * Заброс у воды: goTo к waterStandPos → экипировать удочку 346 → 0x10 + 0x0f
 * (курсор 6 байт) → ждать поплавок 0x17 и рывок 0x1c не дольше 35 с →
 * подсечка → подбор улова. Подписки и таймер снимаются в dispose() во ВСЕХ
 * путях, включая отказы и таймаут.
 */
async function fishOnce(bot, waterStandPos, options) {
  const o = options || {};
  if (!bot || !bot.entity || !bot.client || typeof bot.client.write !== 'function') {
    return fail('нет бота или клиента');
  }
  if (!waterStandPos || waterStandPos.x == null ||
      waterStandPos.y == null || waterStandPos.z == null) {
    return fail('нет координат точки у воды');
  }
  const stand = vec3(waterStandPos); // в bot.blockAt/goTo уходит только Vec3

  const hookMode = o.hookMode || 'useEntity';
  if (hookMode !== 'useEntity' && hookMode !== 'useItem') {
    return fail('неизвестный hookMode', { hookMode });
  }
  // ГИПОТЕЗА: true = attack, false = useOn в entities.js:345-348/367-372.
  // Значение НЕ доказано для BTW — отдано в options, дефолт true лишь отправная точка.
  const hookLeftClick = typeof o.hookLeftClick === 'boolean' ? o.hookLeftClick : true;
  // baitRodId — ГИПОТЕЗА, включается только явным вызовом. По умолчанию #346.
  const rodSource = o.baitRodId != null ? o.baitRodId
    : (o.rodId != null ? o.rodId : FISHING_ROD_ID);
  const rodId = Number(rodSource);
  if (!Number.isFinite(rodId)) return fail('неверный ID удочки', { rodId: rodSource });

  const water = o.waterPos
    ? ok({ point: vec3(o.waterPos), dist: distXZ(stand, o.waterPos) })
    : (typeof o.findWater === 'function'
      ? o.findWater(bot, stand, o)
      : findNearbyWater(bot, stand, o.waterRadius, o));
  if (!water || !water.ok) {
    return fail(water && water.reason ? water.reason : 'вода не найдена',
      { stand: floorPos(stand), rodId });
  }

  const goTo = typeof o.goTo === 'function'
    ? o.goTo
    : (b, p, deps) => skillMovement.goTo(b, p, deps);
  const moved = await Promise.resolve(goTo(bot, stand, o));
  if (!moved || !moved.ok) {
    return fail(moved && moved.reason ? moved.reason : 'не удалось подойти к воде',
      { stand: floorPos(stand), water: water.data });
  }
  const arrived = await waitForArrival(bot, stand, o);
  if (!arrived) {
    // Как в hunting.js: без подтверждённого прибытия заброс НЕ уходит.
    const p = bot.entity.position;
    return fail('не дошёл до воды', {
      stand: floorPos(stand),
      position: p && floorPos(p),
      dist: p ? distXZ(p, stand) : Infinity,
    });
  }

  const equip = typeof o.equipById === 'function' ? o.equipById : skillInventory.equipById;
  const equipped = await Promise.resolve(equip(bot, rodId, o));
  if (!equipped || !equipped.ok) {
    // Удочки нет — выходим ДО создания таймера и подписок.
    return fail(equipped && equipped.reason ? equipped.reason : 'удочка не найдена',
      { rodId, stand: floorPos(stand) });
  }

  const slot = equipped.data && Number.isFinite(Number(equipped.data.slot))
    ? Number(equipped.data.slot)
    : 36 + (Number(bot.quickBarSlot) || 0);
  const item = bot.inventory && Array.isArray(bot.inventory.slots)
    ? bot.inventory.slots[slot] : null;
  const held = (equipped.data && equipped.data.heldItem)
    ? equipped.data.heldItem
    : toPacketHeldItem(item);
  if (held.id == null || held.id === -1) {
    return fail('нет удочки в руке', { rodId, slot });
  }

  // 0x0f по шаблону skills/inventory.js:128-146. cursorX/Y/Z — short, 6 байт.
  const castParams = {
    x: -1, y: 255, z: -1, direction: -1,
    heldItem: held,
    cursorX: 0, cursorY: 0, cursorZ: 0,
  };

  let floatId = null;
  let settled = false;
  let disposed = false;
  let timer = null;
  let finish = () => {};
  const listeners = [];
  const on = (id, fn) => {
    if (typeof bot.client.on !== 'function') return;
    bot.client.on(id, fn);
    listeners.push([id, fn]);
  };
  const dispose = () => {
    for (const [id, fn] of listeners.splice(0)) {
      try {
        if (typeof bot.client.removeListener === 'function') bot.client.removeListener(id, fn);
        else if (typeof bot.client.off === 'function') bot.client.off(id, fn);
      } catch (_) {}
    }
    if (timer != null) {
      try { (o.clearTimeout || clearTimeout)(timer); } catch (_) {}
      timer = null;
    }
    disposed = true;
  };

  const rawTimeout = Number(o.timeoutMs);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : FLOAT_TIMEOUT_MS;
  const threshold = o.biteVelocityThreshold;
  const waitPromise = new Promise((resolve) => {
    finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    timer = (o.setTimeout || setTimeout)(() => {
      finish(fail(`поплавок не клюнул за ${Math.round(timeoutMs / 1000)} с`,
        { timeoutMs, floatId, hookMode }));
    }, timeoutMs);
  });

  const onSpawn = (p) => {
    if (!p || settled) return;
    const ent = bot.entities && bot.entities[p.entityId];
    const isFloat = Number(p.type) === FLOAT_SPAWN_TYPE ||
      !!(ent && ent.objectType === FLOAT_OBJECT_TYPE);
    if (!isFloat) return;
    floatId = p.entityId;
  };
  const onVelocity = (p) => {
    if (!p || settled || floatId == null) return;
    if (Number(p.entityId) !== Number(floatId)) return;
    const velY = fromNotchVelocityY(p.velocityY);
    if (isBiteJerk(velY, threshold)) {
      finish(ok({ floatId, velY, rawVelocityY: Number(p.velocityY), source: '0x1c' }));
    }
  };

  let result = null;
  try {
    on(0x17, onSpawn);
    on(0x1c, onVelocity);
    try {
      bot.client.write(0x10, { slotId: slot - 36 });
      bot.client.write(0x0f, castParams);
    } catch (err) {
      finish(fail('заброс не удался', { message: err && err.message }));
    }
    const bite = await waitPromise;
    if (!bite.ok) {
      result = fail(bite.reason, bite.data);
    } else {
      if (hookMode === 'useEntity') {
        // ГИПОТЕЗА: сам 0x07 и значение leftClick в BTW живо не проверены.
        bot.client.write(0x07, {
          user: bot.entity.id, target: bite.data.floatId,
          leftClick: hookLeftClick,
        });
      } else {
        // Альтернативный путь (ПКМ/use item) — оставлен параметром, не дефолт.
        bot.client.write(0x0f, castParams);
      }
      const collect = typeof o.collectLootOnce === 'function'
        ? o.collectLootOnce : skillForage.collectLootOnce;
      const floater = bot.entities && bot.entities[bite.data.floatId];
      const center = (floater && floater.position) || stand;
      const rawLootRadius = Number(o.lootRadius);
      const lootRadius = Number.isFinite(rawLootRadius) && rawLootRadius > 0
        ? rawLootRadius : LOOT_RADIUS;
      const loot = await Promise.resolve(collect(bot, lootRadius,
        Object.assign({}, o, { center, key: 'fish_loot' })));
      if (!loot || !loot.ok) {
        result = fail(loot && loot.reason ? loot.reason : 'улов не поднят',
          { bite: bite.data, hookMode, hookLeftClick, loot: loot && loot.data });
      } else {
        result = ok({
          rodId, water: water.data, moved: moved.data, arrived,
          equipped: equipped.data, castParams, bite: bite.data,
          hookMode, hookLeftClick, loot: loot.data,
        });
      }
    }
  } catch (err) {
    result = fail('рыбалка прервана', { message: err && err.message });
  } finally {
    dispose();
  }
  if (result.data) result.data.disposed = disposed;
  return result;
}

module.exports = {
  FISHING_ROD_ID, BAITED_ROD_ID, WATER_IDS, FLOAT_SPAWN_TYPE, FLOAT_OBJECT_TYPE,
  VELOCITY_SCALE, DEFAULT_BITE_VELOCITY_THRESHOLD, FLOAT_TIMEOUT_MS,
  fromNotchVelocityY, isBiteJerk, findNearbyWater,
  // Телеметрия: один заброс = ACTION_START/ACTION_RESULT; async-контракт и
  // возврат { ok, reason, data } сохраняются.
  fishOnce: telemetry.wrap('fishOnce', fishOnce, {
    ctx: (args) => ({
      stand: args[1] && args[1].x != null
        ? { x: Math.floor(args[1].x), y: Math.floor(args[1].y), z: Math.floor(args[1].z) }
        : null,
    }),
    resultCtx: (r) => (r && r.data
      ? {
        floatId: r.data.bite ? r.data.bite.floatId : null,
        hookMode: r.data.hookMode || null,
      }
      : null),
  }),
};
