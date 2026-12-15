'use strict';

/*
 * melon — арбузный цикл «собрать → распилить → съесть» для BTW CE 3.1.1.
 * Контракт всех функций: { ok: boolean, reason?: string, data?: any }.
 *
 * ID из рантайм-реестра (dumps/registry-dump.txt), НЕ из JAR:
 *   блок/предмет арбуза 103 (:946 / :105), долька «Арбуз» 360 (:351),
 *   семена 362 (:353, garden-seeds.json), пила 226 (:1058), опилки 532.
 * 360 хардкодится в skills/inventory.js FOOD_IDS — isFood/eatBestFood его видят.
 *
 * ГИПОТЕЗЫ (не применятся как факт):
 *   - рецепт «арбуз 103 → дольки 360 на пиле 226» (в btw-food-ids.json нет
 *     ни 360, ни 22600; 22600 — «арбузное пюре», рецепт не подтверждён);
 *   - стадия зрелости арбуза по metadata (farming.MATURE_META пуст) — поэтому
 *     блок 103 копается по ID, а не через harvestMatureCrop().
 *
 * Пакеты только через bot.client.write() внутри skills/blocks.js и
 * skills/inventory.js (патч №25: курсор 6 байт). Прыжков нет.
 */

const Vec3 = require('vec3').Vec3;
const skillBlocks = require('./blocks');
const skillForage = require('./forage');
const skillInventory = require('./inventory');
const skillMovement = require('./movement');

const MELON_BLOCK_ID = 103;
const MELON_SLICE_ID = 360;
const STAND_OFF_MIN = 2.0;
const STAND_OFF_MAX = 3.5;
const NAV_BLACKLIST_TTL_MS = 60000;
const SAW_WAIT_MS = 1200;
const LOOT_RADIUS = 5;

const ok = (data) => ({ ok: true, data });
const fail = (reason, data) => ({ ok: false, reason, data });
const distXZ = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
// bot.blockAt() (mineflayer/lib/plugins/blocks.js:101 → Location.floored) и
// bot.navigate.to() (mineflayer-navigate/index.js:50 → end.floored()) принимают
// ТОЛЬКО Vec3. Plain-объекты здесь не годятся — отсюда «absoluteVector.floored
// is not a function» в watch-melon-live.log. Plain-объекты остаются только
// для ключей navBlacklist и строк логов.
const vec3 = (p) => new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
const floorPos = vec3;
const sameCell = (a, b) => !!a && !!b &&
  Math.floor(a.x) === Math.floor(b.x) &&
  Math.floor(a.y) === Math.floor(b.y) &&
  Math.floor(a.z) === Math.floor(b.z);
const withinStandOff = (a, b) => {
  const d = distXZ(a, b);
  return d >= STAND_OFF_MIN - 1e-9 && d <= STAND_OFF_MAX + 1e-9;
};
// Радиус «прибытия» к целевой точке подхода. Остановка в ~0.9 бл. — норма:
// навигация завершается рядом с узлом, а не в его центре.
const DEFAULT_ARRIVAL_RADIUS = 1.0;
const arrivalRadius = (o) => {
  const r = Number(o && o.arrivalRadius);
  return Number.isFinite(r) && r > 0 ? r : DEFAULT_ARRIVAL_RADIUS;
};
const nearApproach = (actual, point, o) => !!actual && distXZ(actual, point) <= arrivalRadius(o);

function blockGoal(o, point) {
  if (point && typeof o.blockNavGoal === 'function') {
    o.blockNavGoal(point, Number(o.navTtlMs) > 0 ? Number(o.navTtlMs) : NAV_BLACKLIST_TTL_MS);
  }
}

function isBlocked(o, point) {
  return typeof o.isNavGoalBlocked === 'function' && !!o.isNavGoalBlocked(point);
}

function passable(bot, point) {
  if (typeof bot.blockAt !== 'function') return true; // тестовый бот без мира
  const b = bot.blockAt(vec3(point));
  if (!b) return false; // чанк не загружен
  return Number(b.type) === 0 || b.boundingBox === 'empty';
}

/**
 * goTo() только ЗАПУСКАЕТ навигацию — он возвращает ok до прибытия. Дожидаемся
 * факта: дистанции до целевой точки (deps.waitFor из index.js, как в eatFood
 * и collectLootOnce) либо события arrived, переданного через deps.
 * Таймер создаётся ТОЛЬКО здесь, после того как цель (арбуз/пила) найдена.
 */
function waitForArrival(bot, point, o) {
  const radius = arrivalRadius(o);
  const predicate = () => {
    const p = bot && bot.entity && bot.entity.position;
    return !!p && distXZ(p, point) <= radius;
  };
  const timeoutMs = Number(o.arrivalTimeoutMs) > 0 ? Number(o.arrivalTimeoutMs) : 7000;
  if (typeof o.waitFor === 'function') return Promise.resolve(o.waitFor(predicate, timeoutMs));
  const timer = o.setTimeout || setTimeout;
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const poll = () => {
      if (predicate()) return resolve(true);
      if (Date.now() >= deadline) return resolve(false);
      timer(poll, 100);
    };
    poll();
  });
}

/** Ближайший блок арбуза #103 в окне ±radius по XZ вокруг центра огорода. */
function findMelonBlock(bot, center, radius, options) {
  const o = options || {};
  if (!bot || typeof bot.blockAt !== 'function') return fail('нет доступа к миру');
  if (!center || center.x == null || center.y == null || center.z == null) {
    return fail('нет центра огорода');
  }
  const raw = Number(radius);
  const r = Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 8;
  const cx = Math.floor(center.x);
  const cy = Math.floor(center.y);
  const cz = Math.floor(center.z);
  let best = null;
  let bestDist = Infinity;
  let scanned = 0;
  for (let dy = -2; dy <= 3; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        const point = new Vec3(cx + dx, cy + dy, cz + dz);
        const block = bot.blockAt(point);
        if (!block || Number(block.type) !== MELON_BLOCK_ID) continue;
        scanned++;
        if (isBlocked(o, point)) continue;
        const d = distXZ(center, point);
        if (d < bestDist) {
          bestDist = d;
          best = { point, block, dist: d };
        }
      }
    }
  }
  if (!best) return fail('арбузов на огороде нет', { center: floorPos(center), radius: r, scanned });
  return ok(best);
}

/** Соседняя проходимая клетка, с которой можно копать арбуз (без прыжка). */
function melonApproachPoint(bot, melonPos, options) {
  const o = options || {};
  if (!melonPos || melonPos.x == null || melonPos.y == null || melonPos.z == null) {
    return fail('нет координат арбуза');
  }
  const p = floorPos(melonPos);
  const candidates = [
    new Vec3(p.x + 1, p.y, p.z), new Vec3(p.x - 1, p.y, p.z),
    new Vec3(p.x, p.y, p.z + 1), new Vec3(p.x, p.y, p.z - 1),
  ].filter((pt) => !isBlocked(o, pt) && passable(bot, pt));
  if (!candidates.length && bot.entity && bot.entity.position) {
    candidates.push(floorPos(bot.entity.position));
  }
  if (!candidates.length) return fail('нет подхода к арбузу', { melon: p });
  const from = (bot.entity && bot.entity.position) || p;
  candidates.sort((a, b) => distXZ(from, a) - distXZ(from, b));
  return ok({ point: candidates[0], melon: p, candidates: candidates.length });
}

/**
 * Точка подхода к пиле: 2.0–3.5 бл. от клетки перед лезвием и НИКОГДА не на
 * самой клетке. Клетки проверяются по блоку и по navBlacklist.
 */
function sawStandOffPoint(bot, sawTargetPos, options) {
  const o = options || {};
  if (!sawTargetPos || sawTargetPos.x == null || sawTargetPos.y == null || sawTargetPos.z == null) {
    return fail('нет координат точки перед лезвием');
  }
  const base = floorPos(sawTargetPos);
  const offsets = [
    [3, 0], [0, 3], [-3, 0], [0, -3],
    [2, 2], [-2, 2], [2, -2], [-2, -2],
    [2, 0], [0, 2], [-2, 0], [0, -2],
  ];
  const from = (bot && bot.entity && bot.entity.position) || base;
  const candidates = [];
  for (const [dx, dz] of offsets) {
    const point = new Vec3(base.x + dx, base.y, base.z + dz);
    if (sameCell(point, base) || !withinStandOff(point, base)) continue;
    if (isBlocked(o, point)) continue;
    if (bot && !passable(bot, point)) continue;
    // Под ногами должна быть твёрдая опора: A* не создаёт узел в «дырке»
    // (mineflayer-navigate/index.js:252-257 требует physical block на y-1).
    if (bot && typeof bot.blockAt === 'function' &&
        !skillMovement.hasSolidSupport(bot, point, o)) continue;
    candidates.push({ point, dist: distXZ(point, base) });
  }
  if (!candidates.length) return fail('нет безопасной точки подхода к пиле', { saw: base });
  candidates.sort((a, b) => distXZ(from, a.point) - distXZ(from, b.point));
  return ok({ point: candidates[0].point, dist: candidates[0].dist, saw: base, candidates: candidates.length });
}

/** Найти арбуз на огороде → подойти → скопать → поднять дроп. */
async function harvestMelon(bot, options) {
  const o = options || {};
  const center = o.center || o.gardenCenter || (bot && bot.entity && bot.entity.position);
  const found = findMelonBlock(bot, center, o.radius, o);
  if (!found.ok) return fail(found.reason, found.data);
  // Единая проверка опоры/головы/культур — skills/movement.findApproachPos.
  // melonApproachPoint остаётся для прямых вызовов и обратной совместимости.
  const findApproach = typeof o.findApproachPos === 'function' ? o.findApproachPos
    : (b, target, minD, maxD, opts) => skillMovement.findApproachPos(b, target, minD, maxD, opts);
  const approach = await Promise.resolve(findApproach(bot, found.data.point, undefined, undefined, o));
  if (!approach || !approach.ok) {
    return fail(approach && approach.reason ? approach.reason : 'нет подхода к арбузу',
      approach && approach.data ? approach.data : { melon: found.data });
  }

  const goTo = typeof o.goTo === 'function' ? o.goTo
    : (b, point, deps) => skillMovement.goTo(b, point, deps);
  let moved;
  if (approach.data.alreadyThere) {
    // Уже стоим на твёрдой опоре в радиусе копки — навигацию не запускаем.
    moved = { ok: true, data: { skipped: true, point: approach.data.point } };
  } else {
    moved = await Promise.resolve(goTo(bot, approach.data.point, o));
    if (!moved || !moved.ok) {
      return fail(moved && moved.reason ? moved.reason : 'не удалось подойти к арбузу',
        { melon: found.data, approach: approach.data });
    }
  }
  const arrived = await waitForArrival(bot, approach.data.point, o);
  const actual = bot.entity && bot.entity.position;
  const reach = actual ? distXZ(actual, found.data.point) : Infinity;
  if (!(reach <= skillBlocks.MAX_REACH)) {
    blockGoal(o, actual ? floorPos(actual) : approach.data.point);
    return fail('слишком далеко до арбуза после подхода', {
      melon: found.data.point, approach: approach.data.point,
      position: actual && floorPos(actual), dist: reach, max: skillBlocks.MAX_REACH,
    });
  }
  // waitFor может не поймать момент остановки в ~0.9 бл. от узла: если бот
  // реально рядом с точкой подхода и в радиусе копки — прибытие состоялось.
  if (!arrived && !nearApproach(actual, approach.data.point, o)) {
    return fail('не дошёл до арбуза', {
      melon: found.data.point, approach: approach.data.point,
      position: actual && floorPos(actual),
    });
  }
  const dig = typeof o.digBlockOnce === 'function' ? o.digBlockOnce : skillBlocks.digBlockOnce;
  const dug = dig(bot, found.data.point, o);
  if (!dug || !dug.ok) return fail(dug && dug.reason ? dug.reason : 'копка арбуза не удалась',
    { melon: found.data, approach: approach.data });

  const collect = typeof o.collectLootOnce === 'function' ? o.collectLootOnce : skillForage.collectLootOnce;
  const loot = await Promise.resolve(collect(bot, Number(o.lootRadius) || LOOT_RADIUS,
    Object.assign({}, o, { center: found.data.point })));
  if (!loot || !loot.ok) {
    return fail(loot && loot.reason ? loot.reason : 'дроп арбуза не поднят',
      { melon: found.data, approach: approach.data, dug: dug.data, loot: loot && loot.data });
  }
  return ok({ melon: found.data, approach: approach.data, moved: moved.data,
    dug: dug.data, loot: loot.data });
}

/**
 * Встать на 2.0–3.5 бл. от пилы (не на клетку лезвия), экипировать арбуз #103,
 * ПКМ по точке перед лезвием, ждать 1.2 с, поднять дроп и съесть #360.
 */
async function sawMelonToSlices(bot, sawTargetPos, options) {
  const o = options || {};
  if (!bot || !bot.entity) return fail('нет позиции бота');
  const stand = typeof o.standOffPoint === 'function'
    ? o.standOffPoint(bot, sawTargetPos, o)
    : sawStandOffPoint(bot, sawTargetPos, o);
  if (!stand || !stand.ok) return fail(stand && stand.reason ? stand.reason : 'нет точки у пилы',
    stand && stand.data);
  const sawPoint = vec3(sawTargetPos); // цель ПКМ — тоже Vec3 для bot.blockAt
  const point = stand.data.point;
  if (!withinStandOff(point, sawPoint) || sameCell(point, sawPoint)) {
    return fail('точка подхода вне диапазона 2.0–3.5 бл.', { point, saw: sawPoint });
  }

  const goTo = typeof o.goTo === 'function' ? o.goTo
    : (b, p, deps) => skillMovement.goTo(b, p, deps);
  const moved = await Promise.resolve(goTo(bot, point, o));
  if (!moved || !moved.ok) return fail(moved && moved.reason ? moved.reason : 'не удалось подойти к пиле',
    { standOff: stand.data });
  // goTo() вернул ok при СТАРТЕ навигации — position ещё не обновилась.
  // Ждём прибытия и только потом проверяем безопасность реальной позиции.
  const arrived = await waitForArrival(bot, point, o);
  const actual = bot.entity && bot.entity.position;
  const actualDist = actual ? distXZ(actual, sawPoint) : Infinity;
  // Прибытие подтверждаем ФАКТИЧЕСКОЙ позицией: навигация останавливается
  // в ~0.9 бл. от целевой точки, а waitFor может не поймать этот момент.
  // Бот в полосе 2.0–3.5 бл. и не на клетке пилы → ставим арбуз, без
  // transient-отказа и без блокировки цикла на 60 с.
  const hasSupport = !!actual && typeof bot.blockAt === 'function' &&
    skillMovement.hasSolidSupport(bot, actual, o);
  const safeSpot = !!actual && withinStandOff(actual, sawPoint) &&
    !sameCell(actual, sawPoint) && hasSupport;
  if (!safeSpot) {
    const badPoint = actual ? floorPos(actual) : floorPos(point);
    blockGoal(o, badPoint);
    return fail('небезопасная позиция у пилы', {
      position: badPoint, saw: sawPoint, dist: actualDist,
      target: point, arrived,
    });
  }

  const equip = typeof o.equipById === 'function' ? o.equipById : skillInventory.equipById;
  const equipped = equip(bot, MELON_BLOCK_ID, o);
  if (!equipped || !equipped.ok) {
    return fail(equipped && equipped.reason ? equipped.reason : 'арбуз #103 не экипирован',
      { standOff: stand.data });
  }
  const slot = equipped.data && equipped.data.slot;
  if (equipped.data && equipped.data.pending && slot != null) {
    const check = () => {
      const s = bot.inventory && Array.isArray(bot.inventory.slots) ? bot.inventory.slots[slot] : null;
      return !!(s && Number(s.type) === MELON_BLOCK_ID);
    };
    const timer = o.setTimeout || setTimeout;
    const waitFor = typeof o.waitFor === 'function' ? o.waitFor : (predicate, ms) => {
      const deadline = Date.now() + (Number(ms) || 3000);
      return new Promise((resolve) => {
        const poll = () => {
          if (predicate()) return resolve(true);
          if (Date.now() >= deadline) return resolve(false);
          timer(poll, 50);
        };
        poll();
      });
    };
    const ready = await Promise.resolve(waitFor(check, Number(o.equipWaitMs) || 3000));
    if (!ready) return fail('экипировка арбуза не подтверждена', { slot, standOff: stand.data });
  }
  const item = slot != null && bot.inventory && Array.isArray(bot.inventory.slots)
    ? bot.inventory.slots[slot] : null;
  const heldItemOverride = {
    id: MELON_BLOCK_ID,
    itemCount: item && item.count ? item.count : 1,
    itemDamage: item && item.metadata ? item.metadata : 0,
    nbtData: (item && item.nbt) || Buffer.alloc(0),
  };

  const useBlock = typeof o.useBlock === 'function' ? o.useBlock : skillBlocks.useBlock;
  const placed = useBlock(bot, sawPoint, 1,
    Object.assign({}, o, { heldItemOverride, lookAt: o.lookAt !== false }));
  if (!placed || !placed.ok) {
    return fail(placed && placed.reason ? placed.reason : 'ПКМ по пиле не удался',
      { standOff: stand.data, equipped: equipped.data });
  }

  const sleep = typeof o.sleep === 'function'
    ? o.sleep
    : (ms) => new Promise((resolve) => (o.setTimeout || setTimeout)(resolve, ms));
  await Promise.resolve(sleep(Number(o.sawWaitMs) || SAW_WAIT_MS));

  const collect = typeof o.collectLootOnce === 'function' ? o.collectLootOnce : skillForage.collectLootOnce;
  const loot = await Promise.resolve(collect(bot, Number(o.lootRadius) || LOOT_RADIUS,
    Object.assign({}, o, { center: sawPoint, key: 'melon_slices' })));

  const eatBestFood = typeof o.eatBestFood === 'function' ? o.eatBestFood : skillInventory.eatBestFood;
  const eaten = eatBestFood(bot, o);
  const eatenResult = await Promise.resolve(eaten);
  if (!eatenResult || !eatenResult.ok) {
    return fail(eatenResult && eatenResult.reason ? eatenResult.reason : 'дольки не съедены',
      { standOff: stand.data, equipped: equipped.data, placed: placed.data,
        loot: loot && loot.data, lootReason: loot && loot.reason });
  }
  return ok({ standOff: stand.data, moved: moved.data, equipped: equipped.data,
    placed: placed.data, loot: loot && loot.data, eaten: eatenResult.data });
}

/**
 * Есть еда — едим сразу. Нет еды — огород → пила → подбор → поедание.
 * Отказ без пилы/арбузов уходит в navBlacklist на 60 с (без зависания).
 */
async function feedOrForageMelon(bot, options) {
  const o = options || {};
  if (!bot || !bot.entity) return fail('нет позиции бота');
  const selfPoint = bot.entity.position ? floorPos(bot.entity.position) : null;
  if (isBlocked(o, selfPoint)) return fail('арбузный цикл в navBlacklist', { point: selfPoint });

  const items = bot.inventory && typeof bot.inventory.items === 'function' ? bot.inventory.items() : [];
  const check = typeof o.isFood === 'function'
    ? o.isFood
    : (item) => {
      const r = skillInventory.isFood(item);
      return !!(r.ok && r.data && r.data.food);
    };
  const food = items.find(check);
  if (food) {
    const eatBestFood = typeof o.eatBestFood === 'function' ? o.eatBestFood : skillInventory.eatBestFood;
    const eaten = await Promise.resolve(eatBestFood(bot, o));
    if (!eaten || !eaten.ok) return fail(eaten && eaten.reason ? eaten.reason : 'поедание не удалось',
      eaten && eaten.data);
    return ok({ path: 'eat', eaten: eaten.data });
  }

  const gardenCenter = o.center || o.gardenCenter;
  if (!gardenCenter || !o.sawTargetPos) {
    blockGoal(o, selfPoint);
    return fail('не задан огород или пила', { garden: !!gardenCenter, saw: !!o.sawTargetPos,
      blacklisted: true });
  }
  const harvested = await harvestMelon(bot, o);
  if (!harvested.ok) {
    blockGoal(o, selfPoint);
    return fail(harvested.reason, Object.assign({ blacklisted: true }, harvested.data));
  }
  const sawed = await sawMelonToSlices(bot, o.sawTargetPos, o);
  if (!sawed.ok) {
    blockGoal(o, selfPoint);
    return fail(sawed.reason, Object.assign({ blacklisted: true }, sawed.data));
  }
  return ok({ path: 'harvest-saw-eat', harvest: harvested.data, saw: sawed.data });
}

module.exports = {
  MELON_BLOCK_ID, MELON_SLICE_ID, STAND_OFF_MIN, STAND_OFF_MAX, NAV_BLACKLIST_TTL_MS,
  findMelonBlock, melonApproachPoint, sawStandOffPoint,
  harvestMelon, sawMelonToSlices, feedOrForageMelon,
};
