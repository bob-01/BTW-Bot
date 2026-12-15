'use strict';

/*
 * bootstrap — консервативный BTW CE 3.1.1 first-run bootstrap.
 *
 * Контракт всех функций: { ok: boolean, reason?: string, data?: any }.
 * Пакеты только через bot.client.write() (0x65 close) и mineflayer clickWindow()
 * (0x66 inside mineflayer). 0x0f используется только через blocks.useBlock(),
 * с 6-байтным курсором patch #25. НЕ используется raw socket writes.
 *
 * ГИПОТЕЗЫ (НЕ факты BTW; не превращать в инварианты без !near/EMI/live):
 * - kulak->log: пользователь утверждает, что кулаком дерево рубить нельзя;
 *   repo это не доказывает. Strict default requirePrimitive=true и
 *   allowBareHandLog=false; allowBareHandLog=true выполняет ГИПОТЕТИЧЕСКОЕ
 *   поведение голой рукой, но не делает kulak->log фактом.
 * - log->stick: пользователь говорит "до 4 палок #280"; точный BTW recipe
 *   layout здесь НЕ выдумывается и НЕ проверяется.
 * - pointedStick: #22565 verified shapeless 1xSTICK_ID(#280)->1; any one
 *   free grid cell slots 1..4; confirmTransaction reject => fail; craft
 *   confirmation checked; no invented layout. craft_not_confirmed /
 *   confirmTransaction_rejected return honestly; no pretend.
 * - pointedStone: #22567 verified shapeless 1xSTONES_ID(#22566 loose rock)->1;
 *   one free grid cell; confirmTransaction reject => fail; craft confirmation
 *   checked; no invented layout. STONE_AXE_ID=275 is NOT gate/unconditional.
 * - dropStonesWithPointedStick: #22566 >=4 при добыче grass/dirt держа #22565
 *   неподтверждено live; реализовано conservative gate.
 * - looseDirtDropIds: #3 dirt NOT counted as loose-dirt drop by default;
 *   optional includeDirtAsLooseDirt=true; default loose ids #1011/#1012/#206.
 * - shelterShape: 1x2x3 with side offset OR 3-deep pit — гипотеза размера,
 *   shelterStyle option; exact safe-shelter geometry not live-verified.
 * - gloomSlit: 1-block slit at eye level — гипотеза Gloom; slitForGloom=true.
 * - nightThreshold: timeOfDay>=10500 + env dusk fallback; repo also uses
 *   SHELTER_DUSK=12000/dawn=-600 in index.js; not promoted to fact here.
 * - morning/bone: bone #352 not food; rotten flesh #367 food+TOXIC in
 *   skills/inventory.js; we COLLECT it, never eat it. autoloot is not filtered.
 */

const skillBlocks = require('./blocks');
const skillInventory = require('./inventory');
const skillForage = require('./forage');
const skillMovement = require('./movement');
const skillSurvival = require('./survival');
const telemetry = require('../telemetry');
const Vec3 = require('vec3').Vec3;

const ok = (data) => ({ ok: true, data: data || {} });
const fail = (reason, data) => ({ ok: false, reason, data: data || {} });

// IDs are read from runtime registry sources in this repo:
// btw-item-names.json / btw-block-names.json / dumps/registry-dump.txt.
const LOG_ID = 17;                 // vanilla log / BTW Дерево
const LEAVES_ID = 18;              // vanilla leaves / BTW Листва; not a start-chain target
const BLOOD_WOOD_LOG_ID = 212;     // BTW Кровавое дерево (BTWTags.logs)
const STICK_ID = 280;              // BTW Древко (Shaft)
const BARK_ID = 22547;             // BTW Кора (bark), runtime registry
const SAWDUST_ID = 532;            // BTW Опилки (sawdust), runtime registry
const POINTED_STICK_ID = 22565;    // BTW Кол
const WOODEN_CLUB_ID = 22568;      // BTW Деревянная дубина
const POINTED_STONE_ID = 22567;    // BTW Резец (Sharp Stone; NOT AxeItem)
const STONE_AXE_ID = 275;          // BTW Каменный топор / stone_axe
const WOODEN_AXE_ID = 271;         // BTW Деревянный топор / wooden_axe
const STONES_ID = 22566;           // BTW Камень (loose rocks; metadata 0/1/2 verified)
const SMOOTH_STONE_ID = 1;         // registry «Гладкий камень»
const ROUGH_STONE_ID = 1027;       // registry «Грубый камень» (secondary verified target)
const GRAVEL_BLOCK_ID = 13;        // registry «Гравий» (RoughStoneBlock metadata 12/15 stage)
const COBBLESTONE_ID = 4;          // registry «Булыжник»; NOT a Stone Axe ingredient
// Verified chisel durability: ChiselItemWood.java:16 = 2 uses,
// ChiselItemStone.java:22 = 8 uses. Shafts are plain sticks (no durability);
// the TOOLS carry it. 1.6.4 item damage lives in `metadata`.
const TOOL_MAX_USES = Object.freeze({ [POINTED_STICK_ID]: 2, [POINTED_STONE_ID]: 8 });
const WHITE_STONE_ID = 22613;      // BTWItems.whiteStone; verified loose rock; metadata 0
// Verified loose-rock metadata (BTWTags.looseRocks): #22566 0-2, whiteStone #22613 0.
const VERIFIED_LOOSE_ROCKS = Object.freeze({ [STONES_ID]: Object.freeze([0, 1, 2]), [WHITE_STONE_ID]: Object.freeze([0]) });
const verifiedLooseStone = (item) => {
  const allowed = VERIFIED_LOOSE_ROCKS[Number(item && item.type)];
  return !!allowed && allowed.includes(Number(item && item.metadata == null ? 0 : item.metadata));
};
const GRASS_ID = 2;                // BTW Блок травы
const DIRT_ID = 3;                 // BTW Dirt; NOT automatically loose-dirt drop
const BONE_ID = 352;               // BTW Кость, NOT food
const ROTTEN_FLESH_ID = 367;       // BTW Гнилая плоть, food+TOXIC, NOT eaten here

// Known primitive fallback order requested. Only inventory-present tools count.
// POINTED_STICK/POINTED_STONE/WOODEN_CLUB are NOT verified log-tool axes.
const KNOWN_PRIMITIVES = Object.freeze([POINTED_STICK_ID, WOODEN_CLUB_ID, POINTED_STONE_ID, STONE_AXE_ID]);
// Only verified AxeItem IDs are listed. No guessed tool IDs, unverified tools,
// or vanilla-stone-axe unconditional paths are added.
const LOG_TOOL_IDS = Object.freeze([WOODEN_AXE_ID, STONE_AXE_ID]);
const OPTIONAL_STRING_IDS = Object.freeze([287, 22606, 486]); // verified vanilla string / BTW sinew / hemp
const LOOSE_ROCK_IDS = Object.freeze([STONES_ID, WHITE_STONE_ID]); // verified loose rocks for Stone Axe
const STONE_AXE_LOW_QUALITY_HANDLES = Object.freeze([STICK_ID]);
const LOOSE_PICKUP_IDS = Object.freeze([
  LOG_ID, STICK_ID, STONES_ID, POINTED_STICK_ID, POINTED_STONE_ID,
  WOODEN_AXE_ID, STONE_AXE_ID, WOODEN_CLUB_ID,
]);
// Natural trunks only: #17 metadata 0-3 (12-15 are stumps) and blood wood #212.
const TRUNK_IDS = Object.freeze([LOG_ID, BLOOD_WOOD_LOG_ID]);
const TRUNK_METADATA = Object.freeze({ [LOG_ID]: Object.freeze([0, 1, 2, 3]), [BLOOD_WOOD_LOG_ID]: Object.freeze([0]) });
// Chewed logs: damage metadata 0 -> 1 -> 3; Shaft ejects at damage 1 and 3
// (btwdec ChewedLogBlock.java:157-159). Names from the runtime registry dump.
const CHEWED_LOG_IDS = Object.freeze([1010, 3206, 3207, 3208]); // oak/spruce/birch/jungle
const isChewedLog = (block) => !!block && CHEWED_LOG_IDS.includes(Number(block.type));

const SAFE_DIG_IDS = Object.freeze([GRASS_ID, DIRT_ID]);
const WATER_IDS = Object.freeze([8, 9]);       // runtime registry water ids
const LAVA_IDS = Object.freeze([10, 11]);      // runtime registry lava ids
const FARMLAND_IDS = Object.freeze([60, 204, 1087, 1088]);
const CROP_IDS = Object.freeze([
  59, 1089, 1090, 241, 1173, 141, 1095, 1096, 142,
  103, 105, 86, 1006, 1171, 104, 83, 1093, 1094, 1092,
]);
const LOOSE_DIRT_IDS = Object.freeze([1011, 1012, 206]); // #3 NOT included by default
const CLOSING_DIRT_IDS = Object.freeze([DIRT_ID, 1011, 1012, 206]);
const DEFAULT_NIGHT_DUSK = 10500; // HYPOTHESIS in this skill; env/opts can override
const DEFAULT_NIGHT_DAWN = 0;     // no dusk fact promoted; repo uses -600 in index.js

const CRAFT_WINDOW_ID = 0;
const CRAFT_RESULT_SLOT = 0;
const CRAFT_GRID_SLOTS = Object.freeze([1, 2, 3, 4]);
const CRAFT_MODE = 0;
const WINDOW_CLOSE = 0x65;

const HYPOTHESES = Object.freeze([
  'kulak->log_unconfirmed',
  'log->stick_up_to_4_unconfirmed',
  'pointedStick2x2Layout_unverified',
  'pointedStone2x2Layout_unverified',
  'dropStonesWithPointedStick_unverified',
  'looseDirtDropIds_3_optional_not_default',
  'shelterShape_1x2x3_side_or_3deepPit_unverified',
  'gloomSlit_1block_eyeLevel_unverified',
  'nightThreshold_10500_envDuskFallback_unverified',
  'rottenFlesh_toxic_notEaten',
  'bone_notFood',
]);

const clampInt = (n, fallback) => Number.isFinite(Number(n)) ? Math.floor(Number(n)) : fallback;
const posFloor = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
// mineflayer@1.0.0 bot.blockAt expects a Vec3 (Location calls floored()); a plain
// {x,y,z} throws. Floor into a real Vec3 at call sites that feed blockAt.
const posFloorVec3 = (p) => new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
const add = (p, dx, dy, dz) => ({ x: p.x + dx, y: p.y + dy, z: p.z + dz });
const sleepDefault = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getSleep(deps) { return typeof deps.sleep === 'function' ? deps.sleep : sleepDefault; }
function getNow(deps) { return typeof deps.now === 'function' ? deps.now : () => Date.now(); }
function getEnv(deps) { return deps.env || process.env; }

function inventoryItems(bot) {
  const inv = bot && bot.inventory;
  if (!inv || typeof inv.items !== 'function') return [];
  try { return inv.items() || []; } catch (_) { return []; }
}

function inventorySlots(bot) {
  const slots = bot && bot.inventory && bot.inventory.slots;
  if (Array.isArray(slots)) return slots;
  return inventoryItems(bot);
}

function isEmptySlot(slot) { return !slot || slot.type == null || slot.type === -1; }

function inventoryEmpty(bot) {
  const slots = inventorySlots(bot);
  const items = inventoryItems(bot);
  const source = items.length ? items : slots;
  return !source.some((it) => it && it.type != null && it.type !== -1 && Number(it.count == null ? 1 : it.count) > 0);
}

function itemCount(bot, id) {
  const wanted = Number(id);
  return inventoryItems(bot).reduce((sum, it) => {
    if (!it || Number(it.type) !== wanted) return sum;
    return sum + Number(it.count == null ? 1 : it.count || 0);
  }, 0);
}

function hasItem(bot, id) { return itemCount(bot, id) > 0; }

// Uses left for a verified chisel tool, read from mineflayer item data (1.6.4
// damage = metadata). 0 = broken/absent; null = not a known durable tool.
function toolUsesLeft(bot, toolId) {
  const max = TOOL_MAX_USES[Number(toolId)];
  if (max == null) return null;
  const item = inventoryItems(bot).find((it) => it && Number(it.type) === Number(toolId) && Number(it.count == null ? 1 : it.count) > 0);
  if (!item) return 0;
  const damage = Number(item.metadata == null ? (item.damage == null ? 0 : item.damage) : item.metadata) || 0;
  const left = max - Math.max(0, damage);
  return left > 0 ? left : 0;
}

function hasItemInHotbar(bot, id) {
  const wanted = Number(id);
  return inventorySlots(bot).some((it, index) => {
    const slot = it && it.slot != null ? Number(it.slot) : index;
    return !!it && Number(it.type) === wanted && slot >= 36 && slot <= 44;
  });
}

function normalizeIds(ids, fallback) {
  const list = ids == null ? fallback : ids;
  const arr = Array.isArray(list) ? list : [list];
  return arr.map(Number).filter(Number.isFinite);
}

function findPrimitive(bot, deps) {
  const o = deps || {};
  const order = normalizeIds(o.primitiveToolIds || o.knownPrimitives, KNOWN_PRIMITIVES);
  const items = inventoryItems(bot);
  for (const id of order) {
    const found = items.find((it) => it && Number(it.type) === id && Number(it.count == null ? 1 : it.count) > 0);
    if (found) return { id, item: found };
  }
  return null;
}

/*
 * findLogTool — verified log-breaking tool only. WOODEN_AXE_ID=271 and
 * STONE_AXE_ID=275 are verified AxeItem IDs. Pointed stick (#22565), pointed
 * stone/sharp stone (#22567), wooden club (#22568), unverified tools and
 * unknown AxeItem IDs are NOT log tools. `axeIds`/`logToolIds` may inject
 * additional verified AxeItem IDs; nothing is guessed.
 * Contract: { ok, reason?, data? }.
 */
function findLogTool(bot, deps) {
  const o = deps || {};
  const order = normalizeIds(o.axeIds || o.logToolIds || o.verifiedAxeIds, LOG_TOOL_IDS);
  // Real mineflayer exposes all hotbar/inventory slots; some tests/embedders
  // expose only items(). Scan verified item records in both places; no unknown
  // tool classes or IDs are inferred.
  const items = inventoryItems(bot).concat(inventorySlots(bot).filter(Boolean));
  for (const id of order) {
    const found = items.find((it) => it && Number(it.type) === id && Number(it.count == null ? 1 : it.count) > 0);
    if (found) return ok({ id, item: found, verifiedAxeItem: true, knownAxeIds: LOG_TOOL_IDS.slice() });
  }
  return fail('no_verified_log_tool', {
    knownAxeIds: LOG_TOOL_IDS.slice(),
    checkedIds: order,
    rejectedNonAxeIds: KNOWN_PRIMITIVES.filter((id) => !LOG_TOOL_IDS.includes(id)),
    noBareHandLog: true,
    noGuessedAxe: true,
    packetsSent: false,
  });
}

function freshnessDeps(o) {
  const opts = o || {};
  return {
    isStaleLife: opts.isStaleLife,
    isStale: opts.isStale,
    isCancelled: opts.isCancelled,
    cancelled: opts.cancelled,
    signal: opts.signal,
    cancellation: opts.cancellation,
    lifeEpoch: opts.lifeEpoch,
    epoch: opts.epoch,
    getLifeEpoch: opts.getLifeEpoch,
    currentLifeEpoch: opts.currentLifeEpoch,
  };
}

function checkStale(o, stage) {
  const opts = o || {};
  try {
    const epoch = opts.lifeEpoch == null ? opts.epoch : opts.lifeEpoch;
    if (epoch != null && typeof opts.getLifeEpoch === 'function' && Number(opts.getLifeEpoch()) !== Number(epoch)) {
      return fail('stale_life', { stage, epoch, currentEpoch: Number(opts.getLifeEpoch()) });
    }
    if (typeof opts.isStaleLife === 'function' && opts.isStaleLife(stage)) return fail('stale_life', { stage });
    if (typeof opts.isStale === 'function' && opts.isStale(stage)) return fail('stale_life', { stage });
    if (opts.lifeEpoch != null && typeof opts.currentLifeEpoch === 'number' && Number(opts.currentLifeEpoch) !== Number(opts.lifeEpoch)) {
      return fail('stale_life', { stage, epoch: opts.lifeEpoch, currentEpoch: opts.currentLifeEpoch });
    }
    if (typeof opts.isCancelled === 'function' && opts.isCancelled(stage)) return fail('cancelled', { stage });
    if (typeof opts.cancelled === 'function' && opts.cancelled(stage)) return fail('cancelled', { stage });
    if (opts.cancelled === true) return fail('cancelled', { stage });
    if (opts.signal && opts.signal.aborted) return fail('cancelled', { stage });
    if (opts.cancellation && typeof opts.cancellation.isCancelled === 'function' && opts.cancellation.isCancelled()) return fail('cancelled', { stage });
    if (opts.cancellation && typeof opts.cancellation.cancelled === 'function' && opts.cancellation.cancelled()) return fail('cancelled', { stage });
  } catch (_) { return fail('stale_life', { stage, message: 'freshness_check_failed' }); }
  return null;
}

function isBlockedType(type, bot, o) {
  const id = Number(type);
  const avoid = (o && o.blocksToAvoid) || (bot && bot.navigate && bot.navigate.blocksToAvoid) || {};
  if (Array.isArray(avoid)) return avoid.map(Number).includes(id);
  if (avoid instanceof Set) return avoid.has(id) || avoid.has(String(id));
  if (typeof avoid === 'object' && avoid) return !!(avoid[id] || avoid[String(id)]);
  return false;
}

function isWaterOrLava(type) {
  const id = Number(type);
  return WATER_IDS.includes(id) || LAVA_IDS.includes(id);
}

function isTrunkBlock(block) {
  if (!block) return false;
  const type = Number(block.type);
  const metadata = Number(block.metadata == null ? 0 : block.metadata);
  const allowed = TRUNK_METADATA[type];
  return !!allowed && allowed.includes(metadata);
}

function isSafeDigBlock(block, bot, o) {
  if (!block || !SAFE_DIG_IDS.includes(Number(block.type))) return false;
  const id = Number(block.type);
  if (isWaterOrLava(id) || FARMLAND_IDS.includes(id) || CROP_IDS.includes(id)) return false;
  if (isBlockedType(id, bot, o)) return false;
  return true;
}

function scanThreats(bot, deps, options) {
  const o = deps || {};
  const scanner = o.scanThreats || skillSurvival.scanThreats;
  try {
    const r = scanner(bot, Object.assign({}, o.scanThreatsOptions || {}, options || {}));
    return r && r.ok ? r : fail(r && r.reason ? r.reason : 'threat_scan_failed', r && r.data);
  } catch (err) { return fail('threat_scan_failed', { message: err && err.message }); }
}

function requireCleanThreats(bot, deps, options) {
  const scan = scanThreats(bot, deps, options);
  if (!scan.ok) return fail('threat_scan_failed', scan.data);
  if (Number(scan.data.threats || 0) > 0) return fail('threat_detected', scan.data);
  return ok({ scan: scan.data });
}

function hasFreeSlots(bot, deps, minFree) {
  const inv = (deps && deps.inventory) || skillInventory;
  const r = inv.hasFreeSlots(bot, minFree == null ? 1 : minFree, deps && deps.hasFreeSlotsDeps);
  return r && r.ok ? r : fail('no_free_slots', r && r.data);
}

async function defaultWaitFor(predicate, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (predicate()) return true;
    await sleepDefault(100);
  }
  return !!predicate();
}

async function equipItem(bot, id, deps) {
  const o = deps || {};
  const equip = o.equipById || skillInventory.equipById;
  const staleBefore = checkStale(o, 'equipItem'); if (staleBefore) return staleBefore;
  let transactionDone = false;
  let transactionError = null;
  const equipDeps = Object.assign({}, o.equipDeps, {
    onDone: (err) => { transactionDone = true; transactionError = err || null; },
  });
  try {
    const r = await Promise.resolve(equip(bot, id, equipDeps));
    const staleAfter = checkStale(o, 'equipItemResult'); if (staleAfter) return staleAfter;
    if (!r || r.ok === false) return fail('equip_failed', { id, result: r || null });
    if (r.data && r.data.pending) {
      const waitFor = o.waitFor || defaultWaitFor;
      const confirmed = await waitFor(() => checkStale(o, 'equipWait') == null && (transactionDone || hasItemInHotbar(bot, id)), Number(o.equipTimeoutMs || 3000));
      const staleWait = checkStale(o, 'equipWaitResult'); if (staleWait) return staleWait;
      if (transactionError) return fail('confirmTransaction_rejected', { id, message: transactionError.message || String(transactionError) });
      if (!confirmed) return fail('equip_not_confirmed', { id });
    }
    return ok(Object.assign({ id }, r.data || {}));
  } catch (err) { return fail('equip_failed', { id, message: err && err.message }); }
}

async function digBlock(bot, pos, deps) {
  const o = deps || {};
  const blocks = o.blocks || skillBlocks;
  const point = posFloor(pos); // point=posFloor
  try {
    const staleStart = checkStale(o, 'digBlock'); if (staleStart) return staleStart;
    // requirement C: ensureWithinReach before digging; digBlockFull itself does NOT navigate.
    const reach = await ensureWithinReach(bot, point, o); if (!reach.ok) return reach;
    const staleReach = checkStale(o, 'digBlockReach'); if (staleReach) return staleReach;
    const digDeps = Object.assign({}, o.digDeps, { setTimeout: o.setTimeout });
    // selection order: injected o.digBlockOnce (tests) -> blocks.digBlockFull -> blocks.digBlockOnce fallback.
    let r = null;
    if (typeof o.digBlockOnce === 'function') {
      r = await Promise.resolve(o.digBlockOnce(bot, point, digDeps));
    } else if (typeof blocks.digBlockFull === 'function') {
      r = await Promise.resolve(blocks.digBlockFull(bot, point, digDeps));
    } else if (typeof blocks.digBlockOnce === 'function') {
      r = blocks.digBlockOnce(bot, point, digDeps);
    }
    if (!r || r.ok === false) return fail(r && r.reason ? r.reason : 'dig_failed', r && r.data);
    const staleDig = checkStale(o, 'digBlockResult'); if (staleDig) return staleDig;
    await getSleep(o)(Number(o.digMs || o.digDeps && o.digDeps.digMs || 120)); // digMs + getSleep kept
    const staleSleep = checkStale(o, 'digBlockSleep'); if (staleSleep) return staleSleep;
    return r;
  } catch (err) { return fail('dig_failed', { message: err && err.message }); }
}

async function collectLootOnce(bot, deps, radius, center) {
  const o = deps || {};
  const forage = o.forage || skillForage;
  const lootCenter = center || (bot.entity && bot.entity.position);
  const staleStart = checkStale(o, 'collectLootOnce'); if (staleStart) return staleStart;
  try {
    const r = await Promise.resolve(forage.collectLootOnce(bot, Number(radius == null ? 4 : radius), Object.assign({}, o.forageDeps, freshnessDeps(o), {
      center: lootCenter,
      key: o.lootKey || 'bootstrap',
    })));
    const staleResult = checkStale(o, 'collectLootOnceResult'); if (staleResult) return staleResult;
    // No loot is not fatal: caller re-counts inventory. Pickup/move failures are reported.
    if (!r || r.ok === false) return ok({ collected: false, reason: r && r.reason, result: r || null });
    return ok(Object.assign({ collected: true }, r.data || {}));
  } catch (err) { return ok({ collected: false, reason: 'collectLootOnce_failed', message: err && err.message }); }
}

function findNearestBlock(bot, ids, radius, options, deps) {
  const o = deps || {};
  const blocks = o.blocks || skillBlocks;
  try { return blocks.findNearestBlock(bot, ids, radius, options); }
  catch (err) { return fail('block_scan_failed', { message: err && err.message }); }
}

// Reach metric identical to skills/blocks.js digBlockOnce: horizontal XZ distance to floored target.
function reachXZ(bot, target) {
  const p = bot && bot.entity && bot.entity.position;
  if (!p || !target) return Infinity;
  const tx = Math.floor(target.x); const tz = Math.floor(target.z);
  return Math.sqrt((p.x - tx) ** 2 + (p.z - tz) ** 2);
}

/*
 * ensureWithinReach — гарантировать distXZ <= MAX_REACH=4.5 ДО копания.
 * no-op если уже в зоне. Иначе goTo + findApproachPos (существующие skillMovement.* /
 * provided deps.findApproachPos + deps.goTo), НЕ трогает match.js + A* / fall-guard / дверь.
 * После навигации re-check reach<=4.5; fail out_of_reach / no_navigation.
 * НЕ навигирует сам digBlockFull; навигация только здесь (bootstrap).
 * SKIP если test injected o.digBlockOnce и нет goTo/findApproachPos в deps (offline unit tests).
 */
async function ensureWithinReach(bot, target, deps) {
  const o = deps || {};
  const staleStart = checkStale(o, 'ensureWithinReach'); if (staleStart) return staleStart;
  const blocks = o.blocks || skillBlocks;
  const movement = o.movement || skillMovement;
  const maxReach = Number(o.maxReach == null ? (blocks.MAX_REACH || 4.5) : o.maxReach);
  const point = posFloor(target);

  const injectedDig = typeof o.digBlockOnce === 'function';
  const hasGoTo = typeof o.goTo === 'function';
  const hasFindApproach = typeof o.findApproachPos === 'function';
  if (injectedDig && !hasGoTo && !hasFindApproach) {
    return ok({ skipped: true, reach: null, maxReach, navigated: false, reasonSkipped: 'test_injected_digBlockOnce' });
  }

  if (!bot || !bot.entity || !bot.entity.position) return fail('no_position', { maxReach, point });

  const reach = reachXZ(bot, point);
  if (reach <= maxReach) return ok({ reach, maxReach, noop: true, navigated: false });

  const findApproachPos = o.findApproachPos || (movement && movement.findApproachPos);
  const goTo = o.goTo || ((p, opts) => movement.goTo(bot, p, Object.assign({}, o.skillDeps, opts || {})));
  if (typeof findApproachPos !== 'function' || typeof goTo !== 'function') {
    return fail('no_navigation', { reach, maxReach, point });
  }

  let approach;
  try {
    approach = await Promise.resolve(findApproachPos(bot, point, o.approachMinDist, o.approachMaxDist,
      Object.assign({}, o.approachOptions || {})));
  } catch (err) { return fail('no_navigation', { reach, maxReach, point, message: err && err.message }); }
  const staleApproach = checkStale(o, 'ensureWithinReachApproach'); if (staleApproach) return staleApproach;
  if (!approach || approach.ok === false || !approach.data || !approach.data.point) {
    return fail('no_navigation', { reach, maxReach, point, approach: approach || null });
  }

  let nav;
  try { nav = await Promise.resolve(goTo(approach.data.point, o.lifeEpoch == null ? {} : { lifeEpoch: o.lifeEpoch }, {})); }
  catch (err) { return fail('no_navigation', { reach, maxReach, point, message: err && err.message }); }
  const staleNav = checkStale(o, 'ensureWithinReachNav'); if (staleNav) return staleNav;
  if (nav && nav.ok === false) {
    if (nav.reason === 'stale_life' || nav.reason === 'cancelled') return nav;
    return fail('no_navigation', { reach, maxReach, point, nav });
  }

  // movement.goTo launches navigation; it does not await arrived/obstructed.
  // Wait for real reach, not for a synchronous ok from navigate.to.
  const sleepFn = typeof o.sleep === 'function'
    ? o.sleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const timeoutMs = Number(o.reachTimeoutMs == null ? 15000 : o.reachTimeoutMs);
  const pollMs = Number(o.reachPollMs == null ? 100 : o.reachPollMs);
  const reachStartedAt = Date.now();
  let reachAfter = reachXZ(bot, point);
  while (reachAfter > maxReach && Date.now() - reachStartedAt < timeoutMs) {
    const staleWait = checkStale(o, 'ensureWithinReachWait'); if (staleWait) return staleWait;
    await Promise.resolve(sleepFn(Math.max(1, pollMs)));
    const staleSlept = checkStale(o, 'ensureWithinReachSlept'); if (staleSlept) return staleSlept;
    reachAfter = reachXZ(bot, point);
  }
  const staleResult = checkStale(o, 'ensureWithinReachResult'); if (staleResult) return staleResult;
  if (reachAfter > maxReach) return fail('out_of_reach', { reach: reachAfter, maxReach, point, navigated: true, waitedMs: Date.now() - reachStartedAt });
  return ok({ reach: reachAfter, maxReach, point, navigated: true, approach: approach.data });
}

// ---------- pure activation / counts / night helpers ----------

function shouldActivateBootstrap(input) {
  const o = input || {};
  const inventoryIsEmpty = o.inventoryEmpty != null ? !!o.inventoryEmpty : !!o.emptyInventory;
  const homeExists = !!o.homeExists;
  const hasSafePoint = o.safePoint != null && o.safePoint !== false || !!o.hasSafePoint;
  const active = !!o.bootstrapActive;
  const allowed = inventoryIsEmpty && !hasSafePoint && !homeExists && !active;
  return ok({ allowed, inventoryEmpty: inventoryIsEmpty, safePoint: !hasSafePoint ? null : o.safePoint,
    homeExists, bootstrapActive: active });
}

function targetsReached(bot, options) {
  const o = options || {};
  const stoneTarget = Number(o.stoneTarget == null ? o.stonesTarget == null ? 4 : o.stonesTarget : o.stoneTarget);
  const looseDirtTarget = Number(o.looseDirtTarget == null ? 8 : o.looseDirtTarget);
  const looseDirtIds = normalizeIds(o.looseDirtIds, LOOSE_DIRT_IDS.concat(o.includeDirtAsLooseDirt ? [DIRT_ID] : []));
  const stones = itemCount(bot, o.stonesId == null ? STONES_ID : o.stonesId);
  const looseDirt = looseDirtIds.reduce((sum, id) => sum + itemCount(bot, id), 0);
  return ok({ reached: stones >= stoneTarget && looseDirt >= looseDirtTarget,
    stones, looseDirt, stoneTarget, looseDirtTarget, looseDirtIds });
}

function timeOfDay(bot) {
  const t = bot && bot.time;
  if (!t) return null;
  const value = t.day != null ? t.day : t.timeOfDay != null ? t.timeOfDay : t.time != null ? t.time : null;
  return value == null || !Number.isFinite(Number(value)) ? null : Number(value);
}

function readDusk(options, env) {
  const o = options || {};
  const e = env || {};
  const candidates = [o.dusk, o.nightDusk, o.timeOfDayDusk, e.BOT_BOOTSTRAP_DUSK, e.BOT_SHELTER_DUSK];
  for (const c of candidates) if (c != null && c !== '' && Number.isFinite(Number(c))) return Number(c);
  return DEFAULT_NIGHT_DUSK;
}

function isNightForShelter(botOrTime, options) {
  const o = options || {};
  const env = o.env || (typeof process !== 'undefined' ? process.env : {});
  let t;
  if (typeof botOrTime === 'number') t = botOrTime;
  else t = timeOfDay(botOrTime);
  if (o.timeOfDay != null && Number.isFinite(Number(o.timeOfDay))) t = Number(o.timeOfDay);
  if (o.night != null && t == null) return ok({ night: !!o.night, timeOfDay: null, dusk: readDusk(o, env), dawn: o.dawn == null ? DEFAULT_NIGHT_DAWN : Number(o.dawn), hypothesis: 'nightThreshold' });
  if (t == null) return ok({ night: false, timeOfDay: null, dusk: readDusk(o, env), dawn: o.dawn == null ? DEFAULT_NIGHT_DAWN : Number(o.dawn), hypothesis: 'nightThreshold' });
  const dusk = readDusk(o, env);
  const dawn = Number.isFinite(Number(o.dawn)) ? Number(o.dawn) : DEFAULT_NIGHT_DAWN;
  const night = t >= dusk || t < dawn;
  return ok({ night, timeOfDay: t, dusk, dawn, hypothesis: 'nightThreshold_10500_envDuskFallback' });
}

// ---------- 2x2 inventory crafting ----------

function readSlot(bot, slot) { return inventorySlots(bot)[slot] || null; }

function findSourceSlot(bot, sourceId) {
  const wanted = Number(sourceId);
  const slots = inventorySlots(bot);
  for (let i = 9; i < slots.length; i++) {
    const it = slots[i];
    if (it && Number(it.type) === wanted && Number(it.count == null ? 1 : it.count) > 0) return { slot: i, item: it };
  }
  const items = inventoryItems(bot);
  const found = items.find((it) => it && Number(it.type) === wanted && Number(it.slot == null ? -1 : it.slot) >= 9);
  return found ? { slot: Number(found.slot), item: found } : null;
}

function findFreeInventorySlot(bot, exclude) {
  const slots = inventorySlots(bot);
  const excluded = new Set((exclude || []).map(Number));
  for (let i = 9; i <= 44; i++) {
    if (excluded.has(i)) continue;
    if (isEmptySlot(slots[i])) return i;
  }
  for (let i = 9; i < slots.length; i++) {
    if (excluded.has(i)) continue;
    if (isEmptySlot(slots[i])) return i;
  }
  return null;
}

function resolveGridSlot(layout, bot, gridSlots) {
  const slots = gridSlots || readSlot;
  const isOccupied = (slot) => {
    if (typeof slots === 'function') return !isEmptySlot(slots(bot, slot));
    return !!slots[slot - 1] || !isEmptySlot(readSlot(bot, slot));
  };
  const firstFree = CRAFT_GRID_SLOTS.find((slot) => !isOccupied(slot));
  if (layout == null) return firstFree == null ? null : firstFree;
  let slot = null;
  if (typeof layout === 'number') slot = layout;
  else if (typeof layout === 'string' && /^[1-4]$/.test(layout)) slot = Number(layout);
  else if (Array.isArray(layout)) {
    if (layout.length === 1 && Number.isFinite(Number(layout[0]))) slot = Number(layout[0]);
    else if (layout.length === 4) {
      const chosen = [];
      layout.forEach((v, i) => { if (v === true || v === 1 || v === '1') chosen.push(i + 1); });
      if (chosen.length === 1) slot = chosen[0];
    }
  } else if (typeof layout === 'object' && layout.slot != null) slot = Number(layout.slot);
  if (!Number.isFinite(slot) || !CRAFT_GRID_SLOTS.includes(slot)) return null;
  // A configured slot is allowed only if empty; never overwrite another grid item.
  if (isOccupied(slot)) return null;
  return slot;
}

async function clickWindow(bot, slot, button, mode) {
  const clickMode = mode == null ? CRAFT_MODE : Number(mode);
  if (!bot || typeof bot.clickWindow !== 'function') return fail('no_clickWindow', { slot, button });
  try {
    await new Promise((resolve) => {
      let called = false;
      bot.clickWindow(slot, button || 0, clickMode, (err) => { called = true; resolve(err || null); });
      if (!called) { /* callback is normally async; Promise waits */ }
    }).then((err) => { if (err) throw err; });
    return ok({ slot, button: button || 0, mode: clickMode });
  } catch (err) { return fail('confirmTransaction_rejected', { slot, button, mode: clickMode, message: err && err.message || String(err) }); }
}

function closeWindow(bot, windowId) {
  const id = windowId == null ? CRAFT_WINDOW_ID : windowId;
  try { if (bot && bot.client && typeof bot.client.write === 'function') bot.client.write(WINDOW_CLOSE, { windowId: id }); }
  catch (_) {}
  if (bot && id === CRAFT_WINDOW_ID && bot.currentWindow && bot.currentWindow.id === CRAFT_WINDOW_ID) bot.currentWindow = null;
  return ok({ windowId: id, packetId: WINDOW_CLOSE });
}

async function waitForResult(bot, resultId, timeoutMs, deps) {
  const wanted = Number(resultId);
  const check = () => {
    if (checkStale(deps || {}, 'waitForResult')) return false; // caller rechecks stale_life
    const slot = readSlot(bot, CRAFT_RESULT_SLOT);
    return !!slot && Number(slot.type) === wanted;
  };
  if (check()) return true;
  const waitFor = (deps && deps.waitFor) || defaultWaitFor;
  return !!await waitFor(check, Number(timeoutMs == null ? 5000 : timeoutMs));
}

/*
 * Minimal 2x2 call. Window id=0; result slot=0; grid slots=1..4; mode=0.
 * Only one source item is placed, in one free grid cell. pointedStickLayout /
 * pointedStoneLayout / layout can choose slot 1..4 or [slot]; no ingredients invented.
 */
function getSelectedItem(bot) {
  return bot && bot.inventory && bot.inventory.selectedItem != null ? bot.inventory.selectedItem : null;
}

function snapshotItem(item) {
  if (!item) return null;
  return {
    type: item.type == null ? null : Number(item.type),
    count: Number(item.count == null ? 1 : item.count || 0),
    metadata: item.metadata == null ? 0 : Number(item.metadata),
    slot: item.slot == null ? null : Number(item.slot),
  };
}

function inventorySnapshot(bot) {
  return inventorySlots(bot).map((item) => snapshotItem(item));
}

function itemFingerprint(item) { return JSON.stringify(snapshotItem(item)); }

function requirementIds(req) {
  const list = req.ids || req.alternativeIds || req.sourceIds || [req.id || req.sourceId];
  return list.map(Number).filter(Number.isFinite);
}

function requirementCount(req) { return Math.max(1, Math.floor(Number(req.count == null ? req.amount == null ? 1 : req.amount : req.count) || 1)); }

function requirementMetadataMatches(item, req) {
  if (!item || req.metadata == null) return true;
  const metadata = Number(item.metadata == null ? 0 : item.metadata);
  if (Array.isArray(req.metadata)) return req.metadata.map(Number).includes(metadata);
  return metadata === Number(req.metadata);
}

/* Find source units without consuming/overwriting anything. Repeated ids may be
 * satisfied by ONE source with count=N or N sources with count=1; source slots
 * are inventory slots >=9. `metadata`, when specified, must match; otherwise
 * existing metadata is left untouched. Shapeless recipes need no slot layout.
 */
function findSourceSlotsForRequirements(bot, requirements) {
  const slots = inventorySlots(bot);
  const remaining = slots.map((item) => item && Number(item.type) != null && Number(item.type) !== -1 ? Number(item.count == null ? 1 : item.count || 0) : 0);
  const sourcePlan = [];

  for (const req of requirements || []) {
    const ids = requirementIds(req);
    const count = requirementCount(req);
    if (!ids.length) return null;
    let satisfied = false;

    // One source stack with enough count.
    for (let i = 9; i < slots.length; i++) {
      const item = slots[i];
      if (!item || !ids.includes(Number(item.type)) || !requirementMetadataMatches(item, req)) continue;
      if (Number(remaining[i] || 0) < count) continue;
      for (let k = 0; k < count; k++) sourcePlan.push({ sourceSlot: i, id: Number(item.type), metadata: item.metadata == null ? 0 : Number(item.metadata), sourceItemCount: Number(item.count == null ? 1 : item.count || 1) });
      remaining[i] -= count;
      satisfied = true; break;
    }
    if (satisfied) continue;

    // Multiple one-count source slots.
    const picked = [];
    for (let i = 9; i < slots.length && picked.length < count; i++) {
      const item = slots[i];
      if (!item || !ids.includes(Number(item.type)) || !requirementMetadataMatches(item, req)) continue;
      if (Number(remaining[i] || 0) < 1) continue;
      picked.push({ sourceSlot: i, id: Number(item.type), metadata: item.metadata == null ? 0 : Number(item.metadata), sourceItemCount: Number(item.count == null ? 1 : item.count || 1) });
      remaining[i] -= 1;
    }
    if (picked.length !== count) return null;
    sourcePlan.push(...picked);
  }
  return sourcePlan;
}

async function restorationCheck(bot, snapshotBefore, o, stage, snapshotSelectedBefore) {
  // `checkRestoration` may implement server/plugin-specific verification. We
  // only require a boolean; we never mutate inventory or send restore packets.
  if (typeof o.checkRestoration === 'function') {
    const value = await Promise.resolve(o.checkRestoration(bot, snapshotBefore, { stage, snapshotSelectedBefore }));
    return value === true ? { restored: true, selectedItemEmpty: isEmptySlot(getSelectedItem(bot)), source: 'checkRestoration' } : { restored: false, source: 'checkRestoration', value: value || null };
  }
  if (typeof o.restorationCheck === 'function') return restorationCheck(bot, snapshotBefore, Object.assign({}, o, { checkRestoration: o.restorationCheck, restorationCheck: undefined }), stage, snapshotSelectedBefore);
  const after = inventorySnapshot(bot);
  const snapshotMatches = JSON.stringify(after) === JSON.stringify(snapshotBefore);
  const selectedItemEmpty = isEmptySlot(getSelectedItem(bot));
  return {
    restored: snapshotMatches && selectedItemEmpty,
    snapshotMatches, selectedItemEmpty,
    selectedItem: snapshotItem(getSelectedItem(bot)),
    source: 'inventorySnapshot',
  };
}

/*
 * craftShapelessMixed2x2 — shapeless MIXED recipe in any CRAFT_GRID_SLOTS.
 * `ingredients`: [{ id | ids, count, metadata? }...]; `resultId`/`outputId`;
 * output amount is confirmed by itemCount +1, not invented. Window=0; result=0;
 * grid=1..4; mode=0; close=0x65. No overwrite; selectedItem empty at start;
 * result slot empty; source slots >=9; counts/metadata checked + preserved.
 * Click sequence per source unit: pickSource 0 -> placeOne 1 ->
 * returnRemainder iff selectedItem!=null -> takes result 0 -> storeResult.
 * `waitForResult` checks resultId. On normal failure close + check restoration;
 * NEVER restore after stale_life/cancelled. No raw packets; clickWindow +
 * closeWindow only. No invented recipes/layouts; caller supplies verified ones.
 */
async function craftShapelessMixed2x2(bot, options) {
  const o = options || {};
  const resultId = Number(o.resultId != null ? o.resultId : o.outputId);
  const ingredients = Array.isArray(o.ingredients)
    ? o.ingredients
    : (Array.isArray(o.sources) ? o.sources : (Array.isArray(o.sourceIds) ? o.sourceIds.map((id) => ({ id })) : []));
  if (!Number.isFinite(resultId) || !ingredients.length) return fail('bad_2x2_ids', { resultId: o.resultId || o.outputId, ingredients });
  if (!bot || !bot.inventory || typeof bot.clickWindow !== 'function') return fail('no_clickWindow', { resultId });
  if (!bot.client || typeof bot.client.write !== 'function') return fail('no_client', { resultId });
  if (bot.currentWindow && Number(bot.currentWindow.id) !== CRAFT_WINDOW_ID) return fail('window_busy', { windowId: bot.currentWindow.id });
  const staleStart = checkStale(o, 'craftShapelessMixed2x2'); if (staleStart) return staleStart;

  const snapshotBefore = inventorySnapshot(bot);
  const snapshotSelectedBefore = snapshotItem(getSelectedItem(bot));
  if (!isEmptySlot(getSelectedItem(bot))) return fail('selected_item_not_empty', { resultId, selectedItem: snapshotSelectedBefore });
  if (!isEmptySlot(readSlot(bot, CRAFT_RESULT_SLOT))) return fail('result_slot_not_empty', { resultId, resultSlot: CRAFT_RESULT_SLOT, existing: snapshotItem(readSlot(bot, CRAFT_RESULT_SLOT)) });
  for (const gridSlot of CRAFT_GRID_SLOTS) if (!isEmptySlot(readSlot(bot, gridSlot))) return fail('no_overwrite', { resultId, gridSlot, existing: snapshotItem(readSlot(bot, gridSlot)) });

  const sourcePlan = findSourceSlotsForRequirements(bot, ingredients);
  if (!sourcePlan || !sourcePlan.length) return fail('no_source', { resultId, ingredients });
  const totalIngredients = ingredients.reduce((sum, req) => sum + requirementCount(req), 0);
  if (sourcePlan.length !== totalIngredients) return fail('no_source', { resultId, ingredients });
  const gridSlots = CRAFT_GRID_SLOTS.filter((slot) => isEmptySlot(readSlot(bot, slot))).slice(0, sourcePlan.length);
  if (gridSlots.length !== sourcePlan.length) return fail('no_free_grid_cell', { slots: CRAFT_GRID_SLOTS, required: sourcePlan.length });
  const sourceSlots = sourcePlan.map((s) => s.sourceSlot);

  const before = itemCount(bot, resultId);
  const usedClicks = [];
  let rejection = null;

  async function clickChecked(slot, button, stage) { return clickWindowChecked(bot, slot, button, stage, o); }
  function reject(r, reason, extra) { return fail((r && r.reason) || reason || 'craft_not_confirmed', Object.assign({}, r && r.data, extra || {})); }

  try {
    for (let i = 0; i < sourcePlan.length; i++) {
      const sourceSlot = sourcePlan[i].sourceSlot;
      const gridSlot = gridSlots[i];
      let r = await clickChecked(sourceSlot, 0, 'pickSource'); usedClicks.push(r); if (!r.ok) { rejection = r; break; }
      r = await clickChecked(gridSlot, 1, 'placeOne'); usedClicks.push(r); if (!r.ok) { rejection = r; break; }
      if (getSelectedItem(bot) != null) {
        r = await clickChecked(sourceSlot, 0, 'returnRemainder'); usedClicks.push(r); if (!r.ok) { rejection = r; break; }
      }
    }

    if (!rejection) {
      const hasResult = await waitForResult(bot, resultId, o.resultTimeoutMs, o);
      const staleAfterWait = checkStale(o, 'craftShapelessMixed2x2Result'); if (staleAfterWait) rejection = staleAfterWait;
      else if (!hasResult) rejection = fail('craft_not_confirmed', { resultId, resultSlot: CRAFT_RESULT_SLOT, reason: 'waitForResult' });
      else {
        const freeSlot = findFreeInventorySlot(bot, [...sourceSlots, CRAFT_RESULT_SLOT, ...CRAFT_GRID_SLOTS]);
        if (freeSlot == null) rejection = fail('no_free_slot', { resultId });
        else {
          let r = await clickChecked(CRAFT_RESULT_SLOT, 0, 'takeResult'); usedClicks.push(r); if (!r.ok) rejection = r;
          if (!rejection) {
            r = await clickChecked(freeSlot, 0, 'storeResult'); usedClicks.push(r); if (!r.ok) rejection = r;
          }
          if (!rejection) {
            const after = itemCount(bot, resultId);
            if (!(after >= before + 1)) rejection = fail('craft_not_confirmed', { resultId, before, after });
          }
        }
      }
    }
  } catch (err) {
    const staleCatch = checkStale(o, 'craftShapelessMixed2x2Exception'); if (staleCatch) rejection = staleCatch;
    else rejection = fail('confirmTransaction_rejected', { message: err && err.message || String(err) });
  }

  // Once any rejection is known, classify cancellation. We never close/restore
  // after stale_life/cancelled; normal failures close + check restoration.
  const isCancelled = !!rejection && (rejection.reason === 'stale_life' || rejection.reason === 'cancelled');
  if (isCancelled) return rejection;

  const staleClose = checkStale(o, 'craftShapelessMixed2x2Close'); if (staleClose) return staleClose;
  closeWindow(bot, CRAFT_WINDOW_ID);

  if (rejection) {
    let restoration;
    try { restoration = await restorationCheck(bot, snapshotBefore, o, 'failureRestoreCheck', snapshotSelectedBefore); }
    catch (err) { restoration = { restored: false, message: err && err.message || String(err), source: 'restorationCheck' }; }
    const staleAfterRestore = checkStale(o, 'craftShapelessMixed2x2RestoreResult'); if (staleAfterRestore) return staleAfterRestore;
    rejection = reject(rejection, rejection.reason || 'craft_not_confirmed', Object.assign({}, rejection.data || {}, { restoration }));
    if (!rejection.data) rejection.data = { restoration };
    return rejection;
  }

  const staleResult = checkStale(o, 'craftShapelessMixed2x2Final'); if (staleResult) return staleResult;
  const after = itemCount(bot, resultId);
  if (!(after >= before + 1)) return fail('craft_not_confirmed', { resultId, before, after });
  return ok({
    resultId, outputId: resultId, windowId: CRAFT_WINDOW_ID, resultSlot: CRAFT_RESULT_SLOT,
    gridSlots: CRAFT_GRID_SLOTS, usedGridSlots: gridSlots, gridSlot: gridSlots[0],
    mode: CRAFT_MODE, closePacket: WINDOW_CLOSE, sourceSlots, sourcePlan,
    ingredients, shapeless: true, sourceSlot: sourceSlots[0], freeSlot: usedClicks.length ? usedClicks[usedClicks.length - 1].data && usedClicks[usedClicks.length - 1].data.slot : null,
    before, after, confirmed: true, clicks: usedClicks,
  });
}

async function clickWindowChecked(bot, slot, button, stage, o, mode) {
  const staleBefore = checkStale(o || {}, `${stage}Before`); if (staleBefore) return staleBefore;
  const r = await clickWindow(bot, slot, button, mode);
  const staleAfter = checkStale(o || {}, `${stage}After`); if (staleAfter) return staleAfter;
  return r;
}

async function craft2x2Core(bot, options) {
  const o = options || {};
  const staleStart = checkStale(o, 'craft2x2'); if (staleStart) return staleStart;
  const sourceId = Number(o.sourceId);
  const resultId = Number(o.resultId);
  const layout = o.layout == null ? o.pointedStickLayout == null ? o.pointedStoneLayout : o.pointedStickLayout : o.layout;
  if (!Number.isFinite(sourceId) || !Number.isFinite(resultId)) return fail('bad_2x2_ids', { sourceId: o.sourceId, resultId: o.resultId });
  if (!bot || !bot.inventory || typeof bot.clickWindow !== 'function') return fail('no_clickWindow', { sourceId, resultId });
  if (!bot.client || typeof bot.client.write !== 'function') return fail('no_client', { sourceId, resultId });
  if (bot.currentWindow && Number(bot.currentWindow.id) !== CRAFT_WINDOW_ID) {
    try { closeWindow(bot, bot.currentWindow.id); } catch (_) {}
    await new Promise((r) => (o.setTimeout || setTimeout)(r, Number(o.windowBusyWaitMs == null ? 200 : o.windowBusyWaitMs)));
    if (bot.currentWindow && Number(bot.currentWindow.id) !== CRAFT_WINDOW_ID) {
      return fail('window_busy', { windowId: bot.currentWindow.id });
    }
  }
  const source = findSourceSlot(bot, sourceId);
  if (!source || !source.item) return fail('no_source', { sourceId });
  const sourceSlot = Number(source.slot);
  const sourceCount = Number(source.item.count == null ? 1 : source.item.count || 1);
  if (!Number.isFinite(sourceSlot) || sourceSlot < 9 || sourceCount < 1) return fail('no_source', { sourceId, sourceSlot });

  const before = itemCount(bot, resultId);
  const resolvedGridSlot = resolveGridSlot(layout, bot);
  if (resolvedGridSlot == null) return fail('no_free_grid_cell', { slots: CRAFT_GRID_SLOTS, layout });
  // Bottom-left slot 3 is the slot that works in the manual client (screenshots
  // for both Pointy Stick and Sharp Stone): try it FIRST, then 1, 2, 4 only if
  // it reverts. An explicit layout keeps its own slot.
  const gridSlot = layout == null && isEmptySlot(readSlot(bot, 3)) ? 3 : resolvedGridSlot;
  const usedClicks = [];
  let crafted = false;
  let rejection = null;

  const clickSummary = (clicks) => (clicks || []).map((c) => ({
    ok: !(c && c.ok === false),
    slot: c && c.data && c.data.slot != null ? Number(c.data.slot) : null,
    button: c && c.data && c.data.button != null ? Number(c.data.button) : null,
    mode: c && c.data && c.data.mode != null ? Number(c.data.mode) : null,
    reason: c && c.ok === false ? c.reason || null : null,
  }));

  // Capture server slot updates during the attempt: 0x67 Set Slot / 0x68
  // Window Items. Short summary only; listeners are removed in finally.
  const slotUpdates = [];
  const canWatchSlots = !!(bot.client && typeof bot.client.on === 'function' && typeof bot.client.removeListener === 'function');
  const onSetSlot = (packet) => {
    const q = packet || {};
    slotUpdates.push({ id: 0x67, windowId: q.windowId, slot: q.slot, item: snapshotItem(q.item) });
  };
  const onWindowItems = (packet) => {
    const q = packet || {};
    const items = Array.isArray(q.items) ? q.items : null;
    slotUpdates.push({ id: 0x68, windowId: q.windowId, slots: items ? items.length : null, source: items ? snapshotItem(items[sourceSlot]) : undefined });
  };
  if (canWatchSlots) { bot.client.on(0x67, onSetSlot); bot.client.on(0x68, onWindowItems); }

  // 0x6A Confirm Transaction from the server: action number + accepted.
  const confirmations = [];
  const onConfirm = (packet) => {
    const q = packet || {};
    confirmations.push({ action: q.action, accepted: !!q.accepted });
  };
  if (canWatchSlots) bot.client.on(0x6a, onConfirm);

  // Outgoing 0x66 Click Window details (clickedItem/actionNumber) for the
  // failure log. Observed only; the original write is restored in finally.
  // mineflayer itemToNotch sends { id, itemCount, itemDamage, nbtData }, so the
  // diagnostic normalizes BOTH shapes (id/type, itemCount/count, itemDamage/
  // metadata) and records the real cursor stack next to it for comparison.
  const rawItemInfo = (item) => {
    if (!item) return null;
    const id = item.id != null ? item.id : (item.type != null ? item.type : null);
    const count = item.itemCount != null ? item.itemCount : (item.count != null ? item.count : 1);
    const damage = item.itemDamage != null ? item.itemDamage : (item.metadata != null ? item.metadata : (item.damage != null ? item.damage : 0));
    return { id: id == null ? null : Number(id), type: id == null ? null : Number(id), count: Number(count), damage: Number(damage), metadata: Number(damage) };
  };
  const sentClicks = [];
  let restoreWrite = null;
  try {
    const origWrite = bot.client.write;
    if (typeof origWrite === 'function') {
      restoreWrite = () => { bot.client.write = origWrite; };
      bot.client.write = function (id, params) {
        if (id === 0x66) {
          sentClicks.push({
            slot: params && params.slot, button: params && params.mouseButton != null ? params.mouseButton : (params && params.button),
            action: params && params.action, mode: params && params.mode,
            item: rawItemInfo(params && params.item),
            cursor: rawItemInfo(getSelectedItem(bot)),
          });
        }
        return origWrite.apply(this, arguments);
      };
    }
  } catch (_) { restoreWrite = null; }
  const slotFilter = (want) => slotUpdates.filter((u) => u.id === 0x67 && Number(u.slot) === want).slice(-5);
  const craftLog = (line) => {
    const sink = typeof o.log === 'function' ? o.log : (o.skillDeps && typeof o.skillDeps.log === 'function' ? o.skillDeps.log : null);
    if (sink) sink(line);
  };
  const gridText = () => CRAFT_GRID_SLOTS.map((s) => {
    const it = readSlot(bot, s);
    return `${s}:${it ? `${it.type}:${it.count}` : 'null'}`;
  }).join(',');
  let probeInfo = null; // last bounded probe, surfaced on success if it recovered
  let shiftInfo = null;
  let discoveredGridSlot = null;   // set when bounded discovery found a working slot
  let discoveryTriedSlots = null;  // discovery attempts, surfaced in shiftInfo
  let restoreAccept = null;
  const clickDelayRaw = Number(o.clickDelayMs == null ? 250 : o.clickDelayMs);
  const clickDelayMs = Number.isFinite(clickDelayRaw) && clickDelayRaw >= 0 ? clickDelayRaw : 250;
  let clicksSent = 0;
  // Every window click goes through here: clickDelayMs between consecutive
  // clicks (pick -> place -> result) and exactly one usedClicks entry.
  const click = async (slot, button, stage, mode) => {
    if (clicksSent > 0 && clickDelayMs > 0) {
      await new Promise((resolve) => (o.setTimeout || setTimeout)(resolve, clickDelayMs));
    }
    const res = await clickWindowChecked(bot, slot, button, stage, o, mode);
    clicksSent++;
    usedClicks.push(res);
    return res;
  };
  // Per-click 0x6A mapping: each sent click with its own accepted/rejected.
  const clickConfirm = () => sentClicks.map((c) => {
    const found = c.action == null ? null : confirmations.slice().reverse().find((q) => Number(q.action) === Number(c.action));
    return { slot: c.slot, action: c.action == null ? null : c.action, accepted: found ? !!found.accepted : null };
  });
  // Result-taking experiment: shift-click FIRST (mode 1), then normal (mode 0);
  // at most 2 takes. mineflayer 1.0.0 cannot emulate mode 1 locally
  // (windows.js asserts), so its acceptClick is swallowed for shift clicks and
  // the server is authoritative (restored in finally).
  const takeResultBounded = async () => {
    const win = bot.inventory;
    const origAccept = win && win.acceptClick;
    if (win && typeof origAccept === 'function') {
      win.acceptClick = function (clickArgs) {
        if (clickArgs && Number(clickArgs.mode) === 1) return;
        return origAccept.apply(this, arguments);
      };
      restoreAccept = () => { win.acceptClick = origAccept; };
    }
    const takes = [];
    for (const mode of [{ button: 0, mode: 1, label: 'shift' }, { button: 0, mode: 0, label: 'normal' }]) {
      if (takes.length >= 2) break;
      const take = await click(CRAFT_RESULT_SLOT, mode.button, `take_${mode.label}`, mode.mode);
      takes.push({ mode: mode.label, ok: take.ok !== false, slot0: snapshotItem(readSlot(bot, CRAFT_RESULT_SLOT)), cursor: snapshotItem(getSelectedItem(bot)) });
      if (!take.ok) continue;
      // Store whatever ended up on the cursor (shift may have moved it already).
      const freeSlot = findFreeInventorySlot(bot, [sourceSlot, CRAFT_RESULT_SLOT, ...CRAFT_GRID_SLOTS]);
      if (freeSlot != null) await click(freeSlot, 0, 'storeTaken');
      if (itemCount(bot, resultId) > before) return ok({ takes, mode: mode.label });
    }
    return fail('take_failed', { takes });
  };

  try {
    let r = await click(sourceSlot, 0, 'pickSource');
    if (!r.ok) { rejection = r; return rejection; }
    // Compare the bot's source slot with the last server 0x67/0x68 value:
    // never place from a stale stack. Wait once, re-read, then fail honestly.
    const serverSource = () => {
      for (let i = slotUpdates.length - 1; i >= 0; i--) {
        const u = slotUpdates[i];
        if (u.id === 0x67 && Number(u.slot) === sourceSlot) return u.item;
        if (u.id === 0x68 && u.source !== undefined) return u.source;
      }
      return undefined; // no server evidence yet: nothing to compare
    };
    const sameStack = (a, b) => {
      const norm = (it) => (it ? `${Number(it.type)}:${Number(it.count == null ? 1 : it.count)}:${Number(it.metadata == null ? 0 : it.metadata)}` : 'null');
      return norm(a) === norm(b);
    };
    const serverBefore = serverSource();
    if (serverBefore !== undefined && !sameStack(serverBefore, readSlot(bot, sourceSlot))) {
      const staleWaitRaw = Number(o.sourceStaleWaitMs == null ? 250 : o.sourceStaleWaitMs);
      const staleWaitMs = Number.isFinite(staleWaitRaw) && staleWaitRaw >= 0 ? staleWaitRaw : 250;
      if (staleWaitMs > 0) await new Promise((resolve) => (o.setTimeout || setTimeout)(resolve, staleWaitMs));
      const serverRetry = serverSource();
      if (serverRetry !== undefined && !sameStack(serverRetry, readSlot(bot, sourceSlot))) {
        return fail('source_cache_stale', {
          sourceSlot, bot: snapshotItem(readSlot(bot, sourceSlot)), server: snapshotItem(serverRetry),
          windowId: CRAFT_WINDOW_ID, usedClicks: clickSummary(usedClicks),
        });
      }
    }
    const updatesBeforePlace = slotUpdates.length;
    r = await click(gridSlot, 1, 'placeSource'); // button 1 = place ONE (windows.js acceptSwapAreaRightClick)
    if (!r.ok) { rejection = r; return rejection; }
    // Read back the grid: the source stack must actually land in the grid slot.
    const placed = readSlot(bot, gridSlot);
    if (!placed || Number(placed.type) !== sourceId) {
      return fail('craft_not_confirmed', {
        stage: 'placeSourceReadback', sourceId, resultId, sourceSlot, gridSlot,
        placed: snapshotItem(placed),
        grid: CRAFT_GRID_SLOTS.map((s) => snapshotItem(readSlot(bot, s))),
        result: snapshotItem(readSlot(bot, CRAFT_RESULT_SLOT)),
        windowId: CRAFT_WINDOW_ID, mode: CRAFT_MODE,
        usedClicks: clickSummary(usedClicks),
        slotUpdates: { available: canWatchSlots, count: slotUpdates.length, last: slotUpdates.slice(-3) },
      });
    }
    // A source-slot 0x67 carrying the stack back is the same server revert as a
    // cleared grid slot: the placement was rejected. Snapshot BEFORE
    // returnRemainder (its source-slot click is not a revert).
    const sourceRolledBack = slotUpdates.slice(updatesBeforePlace).some((u) =>
      u.id === 0x67 && Number(u.slot) === sourceSlot && u.item && Number(u.item.type) === sourceId);
    if (sourceCount > 1) {
      r = await click(sourceSlot, 0, 'returnRemainder'); // return remainder
      if (!r.ok) { rejection = r; return rejection; }
    }
    const waitStartedAt = Date.now();
    const hasResult = await waitForResult(bot, resultId, o.resultTimeoutMs, o);
    const waitedMs = Date.now() - waitStartedAt;
    const staleAfterWait = checkStale(o, 'craft2x2Result'); if (staleAfterWait) { rejection = staleAfterWait; return rejection; }
    if (!hasResult) {
      // Compact diagnostics: no giant dumps, just the craft state at failure.
      const grid = CRAFT_GRID_SLOTS.map((s) => snapshotItem(readSlot(bot, s)));
      const result = snapshotItem(readSlot(bot, CRAFT_RESULT_SLOT));
      const sourceInGrid = grid.some((item) => item && Number(item.type) === sourceId);
      // Server reverted the placement (grid cleared OR source stack returned)
      // BEFORE any slot-0 click: classify it.
      const gridReverted = sourceRolledBack || slotUpdates.slice(updatesBeforePlace).some((u) => u.id === 0x67 && Number(u.slot) === gridSlot && (!u.item || Number(u.item.type) !== sourceId));
      const baseData = {
        sourceId, resultId, resultSlot: CRAFT_RESULT_SLOT, hypothesis: o.hypothesis || '2x2Layout_unverified',
        sourceSlot, gridSlot, before, after: itemCount(bot, resultId), grid, result,
        placed: snapshotItem(readSlot(bot, gridSlot)),
        windowId: CRAFT_WINDOW_ID, mode: CRAFT_MODE, usedClicks: clickSummary(usedClicks), waitedMs,
        slotUpdates: { available: canWatchSlots, count: slotUpdates.length, last: slotUpdates.slice(-3) },
        slot0Updates: slotFilter(CRAFT_RESULT_SLOT), cursorUpdates: slotFilter(-1),
        sentClicks: sentClicks.slice(-5), clickConfirm: clickConfirm(),
        confirm6A: { count: confirmations.length, accepted: confirmations.filter((c) => c.accepted).length, rejected: confirmations.filter((c) => !c.accepted).length, last: confirmations.slice(-3) },
      };
      if (gridReverted) {
        // Bounded grid discovery 3 -> 1 -> 2 -> 4 (slot 3 was already tried
        // first). Retrieve a retained item before trying the next slot.
        const triedSlots = [];
        let workingSlot = null;
        for (const candidate of [3, 1, 2, 4]) {
          if (candidate === gridSlot) continue;
          if (triedSlots.length >= 4) break;
          const srcNow = findSourceSlot(bot, sourceId);
          if (!srcNow) break;
          const pick = await click(srcNow.slot, 0, 'discPick' + candidate);
          if (!pick.ok) break;
          const place = await click(candidate, 1, 'discPlace' + candidate);
          const retainedItem = readSlot(bot, candidate);
          const retained = !!retainedItem && Number(retainedItem.type) === sourceId;
          const resultNow = !isEmptySlot(readSlot(bot, CRAFT_RESULT_SLOT)) || slotFilter(CRAFT_RESULT_SLOT).some((u) => u.item && Number(u.item.type) === resultId);
          triedSlots.push({ slot: candidate, retained, result: resultNow });
          craftLog('craft2x2 discover: slot=' + candidate + ' retained=' + retained + ' result=' + resultNow);
          if (place.ok && retained && resultNow) { workingSlot = candidate; break; }
          if (retained) {
            await click(candidate, 0, 'discRetrieve' + candidate);
            const freeNow = findFreeInventorySlot(bot, [sourceSlot, CRAFT_RESULT_SLOT].concat(CRAFT_GRID_SLOTS));
            if (freeNow != null) await click(freeNow, 0, 'discStore' + candidate);
          }
        }
        if (workingSlot == null) return fail('server_reverted_place', Object.assign({ gridReverted, triedSlots }, baseData));
        discoveredGridSlot = workingSlot;
        discoveryTriedSlots = triedSlots;
      }
      // Exactly ONE shift-click on result slot 0 (button 0, mode 1): allowed
      // even when the client result cache is null (the manual client does it).
      const shiftDelayRaw = Number(o.shiftTakeDelayMs == null ? 500 : o.shiftTakeDelayMs);
      const shiftDelayMs = Number.isFinite(shiftDelayRaw) && shiftDelayRaw >= 0 ? shiftDelayRaw : 500;
      if (shiftDelayMs > 0) await new Promise((resolve) => (o.setTimeout || setTimeout)(resolve, shiftDelayMs));
      const shiftTake = await click(CRAFT_RESULT_SLOT, 0, 'shiftTakeResult', 1);
      const shiftWaitRaw = Number(o.shiftTakeWaitMs == null ? 250 : o.shiftTakeWaitMs);
      if (shiftWaitRaw > 0) await new Promise((resolve) => (o.setTimeout || setTimeout)(resolve, shiftWaitRaw));
      const cursorNow = snapshotItem(getSelectedItem(bot));
      const slot0Now = snapshotItem(readSlot(bot, CRAFT_RESULT_SLOT));
      const resultFromUpdates = slotFilter(CRAFT_RESULT_SLOT).some((u) => u.item && Number(u.item.type) === resultId);
      let stored = null;
      // Store whatever the take left behind (shift may have moved it already).
      const freeSlotNow = findFreeInventorySlot(bot, [sourceSlot, CRAFT_RESULT_SLOT, ...CRAFT_GRID_SLOTS]);
      if (freeSlotNow != null) stored = await click(freeSlotNow, 0, 'storeShiftTaken');
      if (itemCount(bot, resultId) > before) {
        crafted = true;
        shiftInfo = { discoveredGridSlot, takeMode: 'shift', triedSlots: discoveryTriedSlots || [] };
      } else if (!isEmptySlot(readSlot(bot, CRAFT_RESULT_SLOT))) {
        // Server has the result in slot 0 (not a blind click): bounded fallback.
        const take2 = await click(CRAFT_RESULT_SLOT, 0, 'takeResultFallback', 0);
        if (take2.ok && !isEmptySlot(getSelectedItem(bot))) {
          const free2 = findFreeInventorySlot(bot, [sourceSlot, CRAFT_RESULT_SLOT].concat(CRAFT_GRID_SLOTS));
          if (free2 != null) await click(free2, 0, 'storeResultFallback');
        }
        if (itemCount(bot, resultId) > before) {
          crafted = true;
          shiftInfo = { discoveredGridSlot, takeMode: 'normal', triedSlots: discoveryTriedSlots || [] };
        } else return fail('shift_take_no_result', Object.assign({ normalFallback: true }, baseData, { usedClicks: clickSummary(usedClicks) }));
      }
      else {
        return fail('shift_take_no_result', Object.assign({
          shiftTakeOk: shiftTake.ok !== false, cursor: cursorNow, slot0: slot0Now,
          resultFromUpdates, storedOk: stored ? stored.ok !== false : null,
        }, baseData, { usedClicks: clickSummary(usedClicks) }));
      }
    } else {
      const taken = await takeResultBounded();
      if (!taken.ok) { rejection = taken; return rejection; }
      crafted = true;
    }
  } catch (err) {
    const staleCatch = checkStale(o, 'craft2x2Exception'); if (staleCatch) rejection = staleCatch;
    else rejection = fail('confirmTransaction_rejected', { message: err && err.message || String(err) });
  } finally {
    if (canWatchSlots) { bot.client.removeListener(0x67, onSetSlot); bot.client.removeListener(0x68, onWindowItems); bot.client.removeListener(0x6a, onConfirm); }
    if (restoreWrite) { try { restoreWrite(); } catch (_) {} }
    if (restoreAccept) { try { restoreAccept(); } catch (_) {} }
    // Never send cleanup/craft packets after respawn/stale_life. On normal
    // failures close 0x65 and return honestly.
    if (checkStale(o, 'craft2x2Close') == null) closeWindow(bot, CRAFT_WINDOW_ID);
  }

  if (rejection) return rejection;
  const staleResult = checkStale(o, 'craft2x2Final'); if (staleResult) return staleResult;
  const after = itemCount(bot, resultId);
  const confirmed = crafted && after >= before + 1;
  if (!confirmed) return fail('craft_not_confirmed', { sourceId, resultId, before, after });
  return ok({
    sourceId, resultId, windowId: CRAFT_WINDOW_ID, resultSlot: CRAFT_RESULT_SLOT,
    gridSlots: CRAFT_GRID_SLOTS, gridSlot, mode: CRAFT_MODE, closePacket: WINDOW_CLOSE,
    sourceSlot, freeSlot: usedClicks.length ? usedClicks[usedClicks.length - 1].data && usedClicks[usedClicks.length - 1].data.slot : null,
    before, after, confirmed: true, hypothesis: '2x2Layout_unverified', clicks: usedClicks,
    resultProbe: probeInfo,
    probeTookResult: !!(probeInfo && probeInfo.recovered),
    shiftPlaceFallback: shiftInfo,
  });
}

// Телеметрия крафта: обёртки используются и внутри bootstrap (runBootstrap),
// и в экспорте модуля. Контракт { ok, reason, data } и async сохраняются.
// Одна компактная строка в watch log на любой failure (никогда на успех).
function craft2x2LogLine(result) {
  const r = result || {};
  const d = r.data || {};
  const idCount = (item) => (item ? `${item.type}:${item.count}:${item.metadata == null ? 0 : item.metadata}` : null);
  const grid = Array.isArray(d.grid) ? d.grid.map(idCount).filter(Boolean).join(',') : '-';
  const last = d.slotUpdates && Array.isArray(d.slotUpdates.last) && d.slotUpdates.last.length
    ? d.slotUpdates.last[d.slotUpdates.last.length - 1]
    : null;
  const lastText = last
    ? `${last.id === 0x67 ? '0x67' : '0x68'}${last.slot != null ? ` slot=${last.slot}` : ''}${last.item ? ` type=${last.item.type}` : ''}`
    : 'none';
  const clicks = Array.isArray(d.usedClicks)
    ? d.usedClicks.map((c) => `[${c.button == null ? '?' : c.button},${c.mode == null ? '?' : c.mode}]`).join(',')
    : '-';
  const probe = d.resultProbe
    ? `${d.resultProbe.evidence}:slot0=${d.resultProbe.slot0 ? d.resultProbe.slot0.type : 'null'}:cursor=${d.resultProbe.cursor ? d.resultProbe.cursor.type : 'null'}:recovered=${d.resultProbe.recovered}`
    : '-';
  const confirm = d.confirm6A
    ? `confirm6A=${d.confirm6A.count}/${d.confirm6A.accepted}/${d.confirm6A.rejected} actionNumber=${d.confirm6A.last && d.confirm6A.last.length ? d.confirm6A.last[d.confirm6A.last.length - 1].action : 'none'}`
    : 'confirm6A=-';
  const sent = Array.isArray(d.sentClicks)
    ? `sentClicks=${d.sentClicks.length} clickedItem=${d.sentClicks.map((c) => (c.item ? `${c.item.type}:${c.item.count}:${c.item.metadata == null ? 0 : c.item.metadata}` : 'null')).join(',')} cursor=${d.sentClicks.map((c) => (c.cursor ? `${c.cursor.type}:${c.cursor.count}:${c.cursor.metadata == null ? 0 : c.cursor.metadata}` : 'null')).join(',')}`
    : 'sentClicks=-';
  const clickConfirms = Array.isArray(d.clickConfirm)
    ? `clickConfirm=${d.clickConfirm.map((c) => `${c.slot == null ? '?' : c.slot}/${c.action == null ? '?' : c.action}:${c.accepted === true ? 'accepted' : c.accepted === false ? 'rejected' : 'none'}`).join(',')}`
    : 'clickConfirm=-';
  return `craft2x2 fail: reason=${r.reason || 'unknown'} stage=${d.stage || '-'} sourceSlot=${d.sourceSlot == null ? '-' : d.sourceSlot} gridSlot=${d.gridSlot == null ? '-' : d.gridSlot} placed=${d.placed ? d.placed.type : 'null'} grid=${grid} result=${d.result ? `${d.result.type}:${d.result.count}` : 'null'} slotUpdates=${d.slotUpdates ? d.slotUpdates.count : '-'} last=${lastText} waitedMs=${d.waitedMs == null ? '-' : d.waitedMs} lastSlot0=${d.lastSlot0Update ? `${d.lastSlot0Update.item ? d.lastSlot0Update.item.type : 'null'}` : 'none'} clicks=${clicks === '-' ? '-' : `[${clicks}]`} probe=${probe} ${confirm} ${sent} ${clickConfirms}`;
}

async function craft2x2(bot, options) {
  const o = options || {};
  let result = await craft2x2Core(bot, o);
  // ONE clean retry after a server revert: craft2x2Core already closed the
  // window (0x65) in finally, so the next attempt starts from fresh window
  // state. The short wait lets a pending 0x6A Confirm Transaction arrive first
  // (stale actionNumber is a hypothesis, not proven from source).
  const retriesRaw = Number(o.craftRetries == null ? 1 : o.craftRetries);
  const maxRetries = Number.isFinite(retriesRaw) && retriesRaw >= 0 ? Math.floor(retriesRaw) : 1;
  const sink = typeof o.log === 'function' ? o.log : (o.skillDeps && typeof o.skillDeps.log === 'function' ? o.skillDeps.log : null);
  for (let retry = 1; retry <= maxRetries && result && (result.reason === 'server_reverted_place' || result.reason === 'window_busy'); retry++) {
    const waitRaw = Number(o.craftRetryWaitMs == null ? 500 : o.craftRetryWaitMs);
    const waitMs = Number.isFinite(waitRaw) && waitRaw >= 0 ? waitRaw : 500;
    if (waitMs > 0) await new Promise((resolve) => (o.setTimeout || setTimeout)(resolve, waitMs));
    result = await craft2x2Core(bot, o);
    if (sink) sink(`craft2x2 retry: ${retry}/${maxRetries} reason=${result && result.reason ? result.reason : 'ok'} (after ${result && result.reason ? result.reason : 'unknown'})`);
  }
  if (result && result.ok === false && sink) sink(craft2x2LogLine(result));
  return result;
}

const craft2x2Tracked = telemetry.wrap('craft2x2', craft2x2, {
  ctx: (args) => ({
    sourceId: args[1] ? Number(args[1].sourceId) : null,
    resultId: args[1] ? Number(args[1].resultId) : null,
  }),
  resultCtx: (r) => (r && r.data
    ? { gridSlot: r.data.gridSlot != null ? r.data.gridSlot : null, before: r.data.before, after: r.data.after }
    : null),
});

/*
 * manualRepeatClickCraft — адаптация ручного паттерна, который пользователь
 * подтвердил в игре: ЛКМ взять весь стак исходника -> ЛКМ в слот 3 сетки 2x2 ->
 * серия ЛКМ по слоту результата 0 (по умолчанию 5) -> вернуть курсор ->
 * убрать остаток из слота 3. Это НЕ эвристика «успех по клику»: результат
 * подтверждается реальным приростом resultId, а исходник — отсутствием потери.
 * Вызывается ТОЛЬКО как fallback после честного shift_take_no_result в craft2x2.
 * ID приходят из runtime-реестра; клики идут через bot.clickWindow (0x66 внутри
 * mineflayer), закрытие окна — через bot.client.write(0x65). Никакого writeRaw.
 * Для тестов допустима инъекция sleep/clickWindow, но модель обязана реально
 * двигать слоты/ID, иначе тест ничего не фиксирует.
 */
async function manualRepeatClickCraft(bot, options) {
  const o = options || {};
  const sourceId = Number(o.sourceId);
  const resultId = Number(o.resultId);
  const gridSlot = CRAFT_GRID_SLOTS.includes(Number(o.gridSlot)) ? Number(o.gridSlot) : 3;
  const rawClicks = Number(o.resultClicks == null ? 5 : o.resultClicks);
  const resultClicks = Number.isFinite(rawClicks) ? Math.max(1, Math.min(10, Math.floor(rawClicks))) : 5;
  const delayMs = (key, fallback) => {
    const raw = Number(o[key] == null ? fallback : o[key]);
    return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
  };
  const wait = (key, fallback) => {
    const ms = delayMs(key, fallback);
    if (!(ms > 0)) return Promise.resolve();
    return typeof o.sleep === 'function' ? o.sleep(ms) : sleepDefault(ms);
  };
  const staleStart = checkStale(o, 'manualRepeatClickCraft'); if (staleStart) return staleStart;
  if (!Number.isFinite(sourceId) || !Number.isFinite(resultId)) return fail('bad_2x2_ids', { sourceId: o.sourceId, resultId: o.resultId });
  const hasClick = typeof o.clickWindow === 'function' || (bot && typeof bot.clickWindow === 'function');
  if (!bot || !bot.inventory || !hasClick) return fail('no_clickWindow', { sourceId, resultId });
  if (!bot.client || typeof bot.client.write !== 'function') return fail('no_client', { sourceId, resultId });
  if (bot.currentWindow && Number(bot.currentWindow.id) !== CRAFT_WINDOW_ID) return fail('window_busy', { windowId: bot.currentWindow.id });
  if (!isEmptySlot(getSelectedItem(bot))) return fail('selected_item_not_empty', { sourceId, resultId, selectedItem: snapshotItem(getSelectedItem(bot)) });
  // A failed craft2x2 closes its window; let server grid restoration and the
  // source-slot update settle before finding the source and starting LMB.
  await wait('beforePickMs', 150);
  const staleBeforePick = checkStale(o, 'manualRepeatClickCraftBeforePick'); if (staleBeforePick) return staleBeforePick;
  const source = findSourceSlot(bot, sourceId);
  if (!source || !source.item) return fail('no_source', { sourceId, resultId });

  const sourceSlot = Number(source.slot);
  const before = itemCount(bot, resultId);
  const sourceBefore = itemCount(bot, sourceId);
  const snapshotBefore = inventorySnapshot(bot);
  const snapshotSelectedBefore = snapshotItem(getSelectedItem(bot));
  const usedClicks = [];
  const craftLog = (line) => {
    const sink = typeof o.log === 'function' ? o.log : (o.skillDeps && typeof o.skillDeps.log === 'function' ? o.skillDeps.log : null);
    if (sink) sink(line);
  };
  // mineflayer@1.0.0 applies result clicks optimistically before server
  // confirmation. A rejected progress click can otherwise leave selectedItem
  // set when a later accepted output click reaches acceptCraftingClick's
  // selectedItem===null assertion. Guard only result-slot reconciliation;
  // actual output is still confirmed by resultId inventory count below.
  const inventory = bot.inventory;
  const origAcceptClick = inventory && inventory.acceptClick;
  let restoreAcceptClick = null;
  if (typeof origAcceptClick === 'function') {
    inventory.acceptClick = function (click) {
      try { return origAcceptClick.apply(this, arguments); }
      catch (err) {
        const isResultCursorAssertion = click && Number(click.slot) === CRAFT_RESULT_SLOT &&
          err && err.code === 'ERR_ASSERTION' && err.operator === '==' && err.expected === null;
        if (isResultCursorAssertion) return;
        throw err;
      }
    };
    restoreAcceptClick = () => { inventory.acceptClick = origAcceptClick; };
  }
  const click = async (slot, button, stage) => {
    const staleBefore = checkStale(o, `${stage}Before`); if (staleBefore) return staleBefore;
    let r;
    if (typeof o.clickWindow === 'function') {
      try {
        await new Promise((resolve, reject) => {
          let settled = false;
          const done = (err) => { if (!settled) { settled = true; if (err) reject(err); else resolve(); } };
          const maybe = o.clickWindow(slot, button, CRAFT_MODE, done);
          if (maybe && typeof maybe.then === 'function') maybe.then(() => done(null), done);
        });
        r = ok({ slot, button, mode: CRAFT_MODE });
      } catch (err) {
        r = fail('confirmTransaction_rejected', { slot, button, mode: CRAFT_MODE, message: err && err.message || String(err) });
      }
    } else {
      r = await clickWindow(bot, slot, button, CRAFT_MODE);
    }
    usedClicks.push(Object.assign({ stage }, r));
    if (!r.ok) craftLog(`manual craft: ${stage} rejected: ${r.reason || 'unknown'} ${JSON.stringify(r.data || {})}`);
    const staleAfter = checkStale(o, `${stage}After`); if (staleAfter) return staleAfter;
    return r;
  };

  let rejection = null;
  let resultClickErrors = 0;
  try {
    let r = await click(sourceSlot, 0, 'manualPickSource');
    if (!r.ok) rejection = r;
    await wait('afterPickMs', 150);
    if (!rejection) {
      r = await click(gridSlot, 0, 'manualPlaceGrid');
      if (!r.ok) rejection = r;
      await wait('afterPlaceMs', 200);
      // The whole stack must really land in the grid; a reverted placement is
      // an honest failure, never a reason to click the result slot blindly.
      if (!rejection && isEmptySlot(readSlot(bot, gridSlot)) && !isEmptySlot(getSelectedItem(bot))) {
        rejection = fail('manual_place_reverted', {
          sourceId, resultId, sourceSlot, gridSlot,
          grid: CRAFT_GRID_SLOTS.map((s) => snapshotItem(readSlot(bot, s))),
          cursor: snapshotItem(getSelectedItem(bot)),
        });
      }
    }
    if (!rejection) {
      for (let i = 1; i <= resultClicks; i++) {
        const staleLoop = checkStale(o, `manualResultClick${i}`); if (staleLoop) { rejection = staleLoop; break; }
        const take = await click(CRAFT_RESULT_SLOT, 0, `manualResultClick${i}`);
        if (!take.ok) resultClickErrors++;
        await wait('afterResultMs', 350);
      }
    }
    if (!rejection) {
      const selected = getSelectedItem(bot);
      if (!isEmptySlot(selected)) {
        // A result on the cursor goes to a free inventory slot; a source
        // remainder goes back to the slot it came from (the user's pattern).
        let returnSlot = sourceSlot;
        if (Number(selected.type) === resultId) {
          const free = findFreeInventorySlot(bot, [sourceSlot, CRAFT_RESULT_SLOT, gridSlot]);
          if (free != null) returnSlot = free;
        }
        r = await click(returnSlot, 0, 'manualReturnCursor');
        if (!r.ok) rejection = r;
        await wait('afterReturnMs', 150);
      }
      const leftover = readSlot(bot, gridSlot);
      if (!rejection && !isEmptySlot(leftover)) {
        r = await click(gridSlot, 0, 'manualPickLeftover');
        if (!r.ok) rejection = r;
        await wait('afterLeftoverMs', 150);
        if (!rejection && !isEmptySlot(getSelectedItem(bot))) {
          const free = findFreeInventorySlot(bot, [gridSlot, CRAFT_RESULT_SLOT]);
          // Never swap a displaced source stack into an occupied inventory slot.
          r = await click(free == null ? gridSlot : free, 0, 'manualStoreLeftover');
          if (!r.ok) rejection = r;
          await wait('afterLeftoverStoreMs', 150);
        }
      }
    }
  } catch (err) {
    const staleCatch = checkStale(o, 'manualRepeatClickCraftException');
    rejection = staleCatch || fail('confirmTransaction_rejected', { message: err && err.message || String(err) });
  } finally {
    if (restoreAcceptClick) { try { restoreAcceptClick(); } catch (_) {} }
    if (checkStale(o, 'manualRepeatClickCraftClose') == null) closeWindow(bot, CRAFT_WINDOW_ID);
  }

  const after = itemCount(bot, resultId);
  const sourceAfter = itemCount(bot, sourceId);
  const common = {
    sourceId, resultId, sourceSlot, gridSlot, sourceBefore, sourceAfter,
    before, after, resultClicks, resultClickErrors,
    windowId: CRAFT_WINDOW_ID, resultSlot: CRAFT_RESULT_SLOT, mode: CRAFT_MODE,
    previousReason: o.previousReason || null,
    clicks: usedClicks.map((c) => ({ stage: c.stage, ok: c.ok === true, reason: c.ok === false ? c.reason || null : null, ...(c.data || {}) })),
  };
  const isCancelled = !!rejection && (rejection.reason === 'stale_life' || rejection.reason === 'cancelled');
  if (isCancelled) return rejection;
  if (rejection) {
    let restoration = null;
    try { restoration = await restorationCheck(bot, snapshotBefore, o, 'manualRestoreCheck', snapshotSelectedBefore); }
    catch (err) { restoration = { restored: false, message: err && err.message || String(err), source: 'restorationCheck' }; }
    return fail(rejection.reason, Object.assign({}, common, rejection.data || {}, { restoration }));
  }
  const staleFinal = checkStale(o, 'manualRepeatClickCraftFinal'); if (staleFinal) return staleFinal;
  // Source+result inventory may not lose relevant units. One source unit is
  // consumed only when one result unit was actually added.
  if (sourceAfter + after < sourceBefore + before) return fail('manual_craft_item_loss', common);
  if (!(after >= before + 1)) return fail('manual_craft_no_result', common);
  return ok(Object.assign({}, common, { confirmed: true, pattern: 'manualRepeatLMB' }));
}

const manualRepeatClickCraftTracked = telemetry.wrap('manualRepeatClickCraft', manualRepeatClickCraft, {
  ctx: (args) => ({
    sourceId: args[1] ? Number(args[1].sourceId) : null,
    resultId: args[1] ? Number(args[1].resultId) : null,
  }),
  resultCtx: (r) => (r && r.data
    ? { sourceSlot: r.data.sourceSlot, gridSlot: r.data.gridSlot, before: r.data.before, after: r.data.after }
    : null),
});

async function craftStoneAxe(bot, deps) {
  const o = deps || {};
  const staleStart = checkStale(o, 'craftStoneAxe'); if (staleStart) return staleStart;
  const already = findLogTool(bot, o); if (already.ok) return ok(Object.assign({ alreadyHave: true }, already.data));
  const sticks = itemCount(bot, STICK_ID);
  const stones = itemCount(bot, STONES_ID);
  const whiteStone = itemCount(bot, WHITE_STONE_ID);
  const rocks = stones + whiteStone;

  // Verified BTW recipe from scout/registry source (NOT claiming the runtime
  // server value of CanMakeEasyStoneTools in this environment):
  // output Stone Axe id275 = class_1069.field_4363.
  // CanMakeEasyStoneTools=true:
  //   shapeless [lowQualityToolHandles id280 x1, looseRocks x2] -> 275
  // CanMakeEasyStoneTools=false:
  //   + optional strings ids [287 vanilla string,22606 BTW sinew,486 hemp] x1
  // looseRocks verified: BTWItems.stone id22566 metadata0/1/2;
  //   BTWItems.whiteStone id22613 metadata0; STONES_ID=22566 preserved.
  // lowQualityToolHandles verified tag contents include id280; here recipe needs
  // id280 handle. Nothing else is invented. Conditional server value UNKNOWN.
  const verifiedConditionalRecipe = {
    outputId: STONE_AXE_ID,
    verifiedOutputName: 'Stone Axe',
    verifiedOutputSource: 'class_1069.field_4363',
    onlyVerifiedAxeItem: true,
    shapeless: true,
    lowQualityToolHandles: [STICK_ID], // id280
    looseRocks: [
      { id: STONES_ID, metadata: [0, 1, 2] }, // BTWItems.stone id22566 metadata0/1/2
      { id: WHITE_STONE_ID, metadata: [0] },   // BTWItems.whiteStone id22613 metadata0
    ],
    looseRocksRequired: 2,
    optionalStrings: [287, 22606, 486], // NOT lowQualityToolHandles; separate +1 when strings required
    optionalStringsRequired: 1,
    canMakeEasyStoneTools: 'server_setting_unknown',
    serverSetting: 'CanMakeEasyStoneTools',
    recipes: {
      canMakeEasyStoneToolsTrue: {
        shapeless: true,
        ingredients: [{ id: STICK_ID, count: 1 }, { ids: LOOSE_ROCK_IDS, count: 2 }],
        resultId: STONE_AXE_ID,
      },
      canMakeEasyStoneToolsFalse: {
        shapeless: true,
        ingredients: [{ id: STICK_ID, count: 1 }, { ids: LOOSE_ROCK_IDS, count: 2 }, { ids: OPTIONAL_STRING_IDS, count: 1 }],
        resultId: STONE_AXE_ID,
      },
    },
  };

  const rocksRequiredId = stones >= 1 ? STONES_ID : (whiteStone >= 1 ? WHITE_STONE_ID : STONES_ID); // output hint; sourcePlan has actual sources
  if (sticks < 1 || rocks < 2) {
    return fail('no_verified_log_tool', { blocker: 'stone_axe_ingredients_missing', sticks, rocks, rocksRequiredId, STONES_ID, WHITE_STONE_ID, verifiedConditionalRecipe });
  }

  const noStringIngredients = [
    { id: STICK_ID, count: 1 },
    { ids: LOOSE_ROCK_IDS, count: 2 },
  ];
  const optionalStringIngredients = noStringIngredients.concat([{ ids: OPTIONAL_STRING_IDS, count: 1 }]);

  async function attempt(ingredients, mode) {
    const stale = checkStale(o, `craftStoneAxe:${mode}`); if (stale) return stale;
    const craft = await craftShapelessMixed2x2(bot, Object.assign({}, o, {
      resultId: STONE_AXE_ID,
      outputId: STONE_AXE_ID,
      ingredients,
      shapeless: true,
      mode: CRAFT_MODE, // inventory click mode; recipe itself is shapeless
      hypothesis: 'verifiedStoneAxeConditionalRecipe_serverSettingUnknown',
    }));
    if (!craft.ok) return craft;
    return ok(Object.assign({}, craft.data || {}, {
      id: STONE_AXE_ID, resultId: STONE_AXE_ID, outputId: STONE_AXE_ID,
      recipeMode: mode, shapeless: true, verifiedConditionalRecipe,
      canMakeEasyStoneToolsClaimed: false, serverSettingUnknown: true,
      rocksRequiredId, STONES_ID, WHITE_STONE_ID, optionalStrings: [287, 22606, 486],
    }));
  }

  const commonFailure = (r) => r.reason === 'stale_life' || r.reason === 'cancelled' || r.reason === 'no_clickWindow' || r.reason === 'no_client' || r.reason === 'window_busy';
  const confirmationFailure = (r) => r.reason === 'craft_not_confirmed' || r.reason === 'confirmTransaction_rejected' || r.reason === 'restore_failed' || r.reason === 'no_free_slot';

  if (o.canMakeEasyStoneTools === true) return attempt(noStringIngredients, 'canMakeEasyStoneTools=true_no_string');
  if (o.canMakeEasyStoneTools === false) return attempt(optionalStringIngredients, 'canMakeEasyStoneTools=false_optional_string');

  // Server value unknown. First attempt the verified no-string recipe; optional
  // string retry is allowed ONLY when explicitly requested/tested AND
  // restoration + source + empty grid/result + selectedItem are verified.
  const noString = await attempt(noStringIngredients, 'unknown_try_no_string');
  if (noString.ok) return noString;
  if (commonFailure(noString)) return noString;
  if (!confirmationFailure(noString)) return noString;

  const retryRequested = o.retryOptionalString === true || o.tryOptionalStringRetry === true || o.optionalStringRetry === true;
  if (!retryRequested) return noString;
  const staleRetry = checkStale(o, 'craftStoneAxeOptionalStringRetry'); if (staleRetry) return staleRetry;
  const restoration = noString.data && noString.data.restoration;
  if (!restoration || restoration.restored !== true) return noString; // check restoration before retry
  if (restoration.selectedItemEmpty === false) return noString;
  // inventorySnapshot restoration + source verification. We re-check source
  // availability and empties immediately before retry; no stale snapshot reuse.
  if (!findSourceSlotsForRequirements(bot, optionalStringIngredients)) return noString;
  if (!isEmptySlot(getSelectedItem(bot)) || !isEmptySlot(readSlot(bot, CRAFT_RESULT_SLOT))) return noString;
  for (const gridSlot of CRAFT_GRID_SLOTS) if (!isEmptySlot(readSlot(bot, gridSlot))) return noString;
  return attempt(optionalStringIngredients, 'unknown_retry_optional_string');
}

async function craftPointedStick(bot, deps) {
  const o = deps || {};
  const staleStart = checkStale(o, 'craftPointedStick'); if (staleStart) return staleStart;
  const beforePrimitive = findPrimitive(bot, o);
  if (hasItem(bot, POINTED_STICK_ID)) return ok({ alreadyHave: true, id: POINTED_STICK_ID });
  let craft = await craft2x2Tracked(bot, Object.assign(freshnessDeps(o), {
    sourceId: STICK_ID, resultId: POINTED_STICK_ID, layout: o.pointedStickLayout,
    resultTimeoutMs: o.craftResultTimeoutMs, hypothesis: 'pointedStick2x2_unverified',
    log: o.log, skillDeps: o.skillDeps, // keep the watch-log sink through the freshness merge
    // Test-only injections keep the real slot/ID model; production uses defaults.
    waitFor: o.waitFor, setTimeout: o.setTimeout, clickDelayMs: o.clickDelayMs,
    shiftTakeDelayMs: o.shiftTakeDelayMs, shiftTakeWaitMs: o.shiftTakeWaitMs,
  }));
  // Fallback to the user-confirmed manual LMB pattern ONLY after an honest
  // shift_take_no_result; craft2x2's own contract (single shift take) stays
  // unchanged. The original reason is preserved in data when fallback fails.
  if (!craft.ok && craft.reason === 'shift_take_no_result' && o.manualFallback !== false) {
    const staleFallback = checkStale(o, 'craftPointedStickManualFallback'); if (staleFallback) return staleFallback;
    const sink = typeof o.log === 'function' ? o.log : (o.skillDeps && typeof o.skillDeps.log === 'function' ? o.skillDeps.log : null);
    if (sink) sink(`craftPointedStick: shift_take_no_result -> manual fallback (${STICK_ID}->${POINTED_STICK_ID})`);
    craft = await manualRepeatClickCraftTracked(bot, Object.assign(freshnessDeps(o), {
      sourceId: STICK_ID, resultId: POINTED_STICK_ID, gridSlot: 3,
      resultClicks: o.manualResultClicks, previousReason: 'shift_take_no_result',
      sleep: o.sleep, clickWindow: o.clickWindow,
      log: o.log, skillDeps: o.skillDeps,
    }));
    if (sink) sink(`craftPointedStick: manual fallback ok=${craft.ok} reason=${craft.reason || '-'}`);
  }
  if (!craft.ok) return craft;
  const staleAfterCraft = checkStale(o, 'craftPointedStickResult'); if (staleAfterCraft) return staleAfterCraft;
  const equipped = await equipItem(bot, POINTED_STICK_ID, o);
  if (!equipped.ok) return equipped;
  return ok({ id: POINTED_STICK_ID, craft, equipped, alreadyHave: false,
    primitiveFallback: !!beforePrimitive, hypothesis: 'pointedStick2x2_unverified' });
}

const craftPointedStickTracked = telemetry.wrap('craftPointedStick', craftPointedStick, {
  ctx: () => ({ resultId: POINTED_STICK_ID }),
});

async function craftPointedStone(bot, deps) {
  const o = deps || {};
  const staleStart = checkStale(o, 'craftPointedStone'); if (staleStart) return staleStart;
  if (hasItem(bot, POINTED_STONE_ID)) return ok({ alreadyHave: true, id: POINTED_STONE_ID });
  if (itemCount(bot, STONES_ID) < 1) return fail('no_source', { sourceId: STONES_ID });
  let craft = await craft2x2Tracked(bot, Object.assign(freshnessDeps(o), {
    sourceId: STONES_ID, resultId: POINTED_STONE_ID, layout: o.pointedStoneLayout,
    resultTimeoutMs: o.craftResultTimeoutMs, hypothesis: 'pointedStone2x2_unverified',
    log: o.log, skillDeps: o.skillDeps, // keep the watch-log sink through the freshness merge
    // Test-only injections keep the real slot/ID model; production uses defaults.
    waitFor: o.waitFor, setTimeout: o.setTimeout, clickDelayMs: o.clickDelayMs,
    shiftTakeDelayMs: o.shiftTakeDelayMs, shiftTakeWaitMs: o.shiftTakeWaitMs,
  }));
  // Same confirmed LMB pattern for #22566 -> #22567, only after an honest
  // shift_take_no_result; craft2x2's contract is untouched.
  if (!craft.ok && craft.reason === 'shift_take_no_result' && o.manualFallback !== false) {
    const staleFallback = checkStale(o, 'craftPointedStoneManualFallback'); if (staleFallback) return staleFallback;
    const sink = typeof o.log === 'function' ? o.log : (o.skillDeps && typeof o.skillDeps.log === 'function' ? o.skillDeps.log : null);
    if (sink) sink(`craftPointedStone: shift_take_no_result -> manual fallback (${STONES_ID}->${POINTED_STONE_ID})`);
    craft = await manualRepeatClickCraftTracked(bot, Object.assign(freshnessDeps(o), {
      sourceId: STONES_ID, resultId: POINTED_STONE_ID, gridSlot: 3,
      resultClicks: o.manualResultClicks, previousReason: 'shift_take_no_result',
      sleep: o.sleep, clickWindow: o.clickWindow,
      log: o.log, skillDeps: o.skillDeps,
    }));
    if (sink) sink(`craftPointedStone: manual fallback ok=${craft.ok} reason=${craft.reason || '-'}`);
  }
  if (!craft.ok) return craft;
  const staleAfterCraft = checkStale(o, 'craftPointedStoneResult'); if (staleAfterCraft) return staleAfterCraft;
  const equipped = await equipItem(bot, POINTED_STONE_ID, o);
  if (!equipped.ok) return equipped;
  return ok({ id: POINTED_STONE_ID, craft, equipped, alreadyHave: false,
    stoneAxeAvailable: hasItem(bot, STONE_AXE_ID), stoneAxeRequired: false,
    hypothesis: 'pointedStone2x2_unverified' });
}

const craftPointedStoneTracked = telemetry.wrap('craftPointedStone', craftPointedStone, {
  ctx: () => ({ resultId: POINTED_STONE_ID }),
});

// ---------- safe digging ----------

function scanResourceOnce(bot, ids, radius, scanOptions, o) {
  const stale = checkStale(o || {}, 'scanResourceOnce'); if (stale) return stale;
  try {
    const found = findNearestBlock(bot, ids, radius, scanOptions, o);
    const staleResult = checkStale(o || {}, 'scanResourceOnceResult'); if (staleResult) return staleResult;
    if (!found || !found.ok) return fail(found && found.reason ? found.reason : 'no_source', found && found.data);
    const block = found.data && found.data.block;
    const wanted = (ids || []).map(Number);
    if (!block || !wanted.includes(Number(block.type))) return fail('no_source', { block: block || null }); // correct type; any metadata accepted
    return found;
  } catch (err) { return fail('block_scan_failed', { message: err && err.message }); }
}

function pointKey(p) { return `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`; }

function blockTypeAt(bot, p, dy) {
  try {
    // Vec3, not a plain {x,y,z}: mineflayer blockAt -> Location.floored().
    const block = bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y) + (dy || 0), Math.floor(p.z)));
    return block ? Number(block.type) : -1;
  } catch (_) { return -1; }
}

function waypointBlocked(bot, p, o) {
  const id = blockTypeAt(bot, p, 0);
  if (isWaterOrLava(id) || isBlockedType(id, bot, o)) return true;
  // Deep water/lava and known dangerous cells are not destinations. Unknown
  // cells are left to A* + rescan; no claim is made that they are safe.
  if (isWaterOrLava(blockTypeAt(bot, p, -1)) || isWaterOrLava(blockTypeAt(bot, p, -2))) return true;
  if (isWaterOrLava(blockTypeAt(bot, p, 1))) return true;
  if (isBlockedType(blockTypeAt(bot, p, 1), bot, o)) return true;
  return false;
}

function makeSearchWaypoint(origin, leg, perpAdjust) {
  const angle = leg * Math.PI / 4;
  const totalDistance = 45 + (leg % 16);       // horizontal 45–60 per leg
  const basePerpShift = (leg % 2 === 0 ? -1 : 1) * (20 + (leg % 11)); // perpendicular 20–30
  const perpShiftSigned = basePerpShift + (perpAdjust || 0);
  const perpSign = perpShiftSigned < 0 ? -1 : 1;
  const perpMagnitude = Math.max(20, Math.min(30, Math.abs(perpShiftSigned) || 20));
  const perpendicular = perpSign * perpMagnitude;
  const forwardDistance = Math.sqrt(Math.max(1, totalDistance * totalDistance - perpendicular * perpendicular));
  const forwardX = Math.cos(angle); const forwardZ = Math.sin(angle);
  const perpX = -forwardZ; const perpZ = forwardX;
  return new Vec3(
    origin.x + Math.round(forwardX * forwardDistance + perpX * perpendicular),
    origin.y,
    origin.z + Math.round(forwardZ * forwardDistance + perpZ * perpendicular),
  );
}

/*
 * searchResource — verified resource search. Initial scans are 8>16>32 (unless
 * logRadius/radius explicitly disables expansion). No-loaded-log then travels
 * expanding spiral legs of horizontal 45–60 blocks, with perpendicular retries
 * 20–30 blocks, per-leg goToWithTimeout 15–20 s (default 15 s). ALWAYS rescan
 * after arrived/timeout/obstructed/interrupted/cannotFind/noPath/no_navigation/
 * failed route; repeat until found. Only explicit maxLegs/maxWoodExploreLegs,
 * maxSteps (caller), logRadius, exploreForWood=false, maxTime, cancellation,
 * stale_life, safety, no_free_slots, verified-tooling, threat, craft, inventory
 * or dig failures may stop; recoverable `no_source`, `timeout`, `no_navigation`,
 * `out_of_reach`, `dig_failed`, `block_scan_failed`, `noPath`, `cannotFind`,
 * `obstructed`, `interrupted`, `craft_not_confirmed`, `блок не найден` are not
 * leaked as no-log outcomes. IDs match on type only; metadata is not filtered.
 */
async function searchResource(bot, deps, ids, scanOptions, resourceOptions) {
  const o = deps || {};
  const wantedIds = (ids || [LOG_ID]).map(Number).filter(Number.isFinite);
  const scan = scanOptions || {};
  const opts = resourceOptions || {};
  const explicitRadius = opts.radius != null ? opts.radius : (o.logRadius != null ? o.logRadius : (o.logRadius === null ? null : null));
  const explicitLogRadius = o.logRadius != null || opts.radius != null;
  const radius = explicitRadius != null ? Number(explicitRadius) : (Number.isFinite(Number(o.logRadius)) ? Number(o.logRadius) : 8);
  const safeRadius = Number.isFinite(radius) && radius >= 0 ? radius : 8;
  const staleBefore = checkStale(o, 'searchResource'); if (staleBefore) return staleBefore;

  // Re-scan loaded chunks at 8>16>32 before travel. `logRadius` explicitly
  // selects one radius and disables expansion, matching existing contracts.
  const initialRadii = explicitLogRadius ? [safeRadius] : [8, 16, 32];
  let found = null;
  for (const r of initialRadii) {
    const staleScan = checkStale(o, `scan${r}`); if (staleScan) return staleScan;
    found = scanResourceOnce(bot, wantedIds, r, scan, o);
    if (found.ok) return found;
    if (found.reason === 'stale_life' || found.reason === 'cancelled') return found;
    // Recoverable scan misses/failures do not leak; continue wider/explore.
  }

  const canExplore = !explicitLogRadius && opts.explore !== false && o.exploreForWood !== false;
  if (!canExplore) return fail(o.logRadius != null ? 'no_log' : 'exploreForWood', { attemptedRadii: initialRadii, found: false });

  const maxLegsRaw = o.maxLegs == null ? (o.maxWoodExploreLegs == null ? Infinity : Number(o.maxWoodExploreLegs)) : Number(o.maxLegs);
  const maxLegs = maxLegsRaw === Infinity ? Infinity : (Number.isFinite(maxLegsRaw) && maxLegsRaw >= 0 ? Math.floor(maxLegsRaw) : Infinity);
  const maxTimeRaw = o.maxTime == null ? (o.maxWoodExploreMaxTimeMs == null ? Infinity : Number(o.maxWoodExploreMaxTimeMs)) : Number(o.maxTime);
  const maxTime = maxTimeRaw === Infinity ? Infinity : (Number.isFinite(maxTimeRaw) && maxTimeRaw >= 0 ? maxTimeRaw : Infinity);
  const legMsRaw = Number(o.legMs == null ? (o.legTimeoutMs == null ? (o.woodExploreLegMs == null ? 15000 : o.woodExploreLegMs) : o.legTimeoutMs) : o.legMs);
  const legMs = Number.isFinite(legMsRaw) && legMsRaw >= 0 ? legMsRaw : 15000;
  const searchStartedAt = Date.now();

  // `unreachable`, `triedWaypoints`, `origin`, `point`, `block`, `found`,
  // `approach`, `lastWaypoint`, `failedCurrentTarget` are per-call scan caches;
  // clearResourceCaches on respawn drops any shared copy. None can survive life.
  let unreachable = new Set();
  let triedWaypoints = [];
  let origin = null;
  let point = null;
  let block = null;
  let approach = null;
  let lastWaypoint = null;
  let failedCurrentTarget = null;

  let leg = 0;
  while (leg < maxLegs) {
    const staleLeg = checkStale(o, `leg${leg}`); if (staleLeg) return staleLeg;
    if (maxTime !== Infinity && Date.now() - searchStartedAt >= maxTime) return fail('maxTime', { leg, maxTime, attemptedRadii: initialRadii });
    const safety = checkStale(o, 'safety'); if (safety) return safety;
    const currentPos = bot.entity && bot.entity.position;
    const searchOrigin = currentPos
      ? { x: Math.floor(currentPos.x), y: Math.floor(currentPos.y), z: Math.floor(currentPos.z) }
      : { x: 0, y: 64, z: 0 };
    if (!origin) origin = Object.assign({}, searchOrigin); // per-call only, never respawn-retained
    const waypointOrigin = currentPos
      ? { x: currentPos.x, y: Math.floor(currentPos.y), z: currentPos.z }
      : searchOrigin;
    let waypoint = makeSearchWaypoint(waypointOrigin, leg, 0);
    if (waypointBlocked(bot, waypoint, o)) waypoint = makeSearchWaypoint(waypointOrigin, leg, leg % 2 === 0 ? 30 : -30);
    const k = pointKey(waypoint);
    if (unreachable.has(k)) { leg++; continue; } // try perpendicular/other angle next spiral leg
    triedWaypoints.push(waypoint.clone ? waypoint.clone() : new Vec3(waypoint.x, waypoint.y, waypoint.z));
    lastWaypoint = waypoint.clone ? waypoint.clone() : new Vec3(waypoint.x, waypoint.y, waypoint.z);
    point = { x: waypoint.x, y: waypoint.y, z: waypoint.z };
    failedCurrentTarget = null;

    // Before any movement, re-scan; another leg/event may already have loaded it.
    found = scanResourceOnce(bot, wantedIds, 32, scan, o); if (found.ok) return found;
    if (found.reason === 'stale_life' || found.reason === 'cancelled') return found;

    // Cancellation / safety immediately before movement. No stale async run may
    // launch a movement after respawn.
    const staleBeforeMove = checkStale(o, 'beforeMove'); if (staleBeforeMove) return staleBeforeMove;
    const cleanBeforeMove = requireCleanThreats(bot, o, { center: bot.entity && bot.entity.position }); if (!cleanBeforeMove.ok) return cleanBeforeMove;
    let nav = null;
    try {
      const goToWithTimeout = o.goToWithTimeout ||
        ((p, timeoutMs, extra) => {
          if (!skillMovement.goToWithTimeout) return Promise.resolve(fail('no_navigation', { p }));
          return skillMovement.goToWithTimeout(bot, p, timeoutMs, Object.assign({}, o.skillDeps, freshnessDeps(o), {
            key: 'searchResource', params: o.lifeEpoch == null ? {} : { lifeEpoch: o.lifeEpoch },
          }, extra || {}));
        });
      nav = await Promise.resolve(goToWithTimeout(waypoint, legMs, {
        key: 'searchResource', timeoutMs: legMs, lifeEpoch: o.lifeEpoch, params: {},
      }));
    } catch (_) { nav = { ok: false, reason: 'no_navigation' }; }
    // `arrived`, `timeout`, `obstructed`, `interrupted`, `cannotFind`, `noPath`,
    // `no_navigation`, launch stop('interrupted'), spurious arrived and ANY other
    // failed route all rescan. We never `continue` on nav.ok===false without scan.
    const staleAfterNav = checkStale(o, 'afterNav'); if (staleAfterNav) return staleAfterNav;
    if (!nav || nav.ok === false) { unreachable.add(k); failedCurrentTarget = waypoint; }
    // no trust in nav.ok===true without an actual rescan
    found = scanResourceOnce(bot, wantedIds, 32, scan, o); if (found.ok) return found;
    if (found.reason === 'stale_life' || found.reason === 'cancelled') return found;
    // Only explicit `unreachable` entries affect later choice; they never turn a
    // failed route into no_source/no_navigation/dig_failed leaks.
    leg++;
  }

  return fail(maxLegs === 0 ? 'maxLegs' : 'maxLegs', {
    maxLegs, maxTime, exploredLegs: leg, triedWaypoints: triedWaypoints.length, unreachable: unreachable.size,
    origin, point, block, found, approach, lastWaypoint, failedCurrentTarget,
    attemptedRadii: initialRadii, noLogFound: true, noSafeLogLeak: true,
  });
}

function findSafeDigBlock(bot, deps, ids, radius, options) {
  const found = findNearestBlock(bot, ids, radius, options, deps);
  if (!found.ok) return found;
  const block = found.data && found.data.block;
  if (!isSafeDigBlock(block, bot, deps || {})) return fail('no_safe_dig_block', { block: block || null, ids });
  return ok(Object.assign({}, found.data, { safe: true }));
}

async function ensureLogTool(bot, deps) {
  const o = deps || {};
  const staleStart = checkStale(o, 'ensureLogTool'); if (staleStart) return staleStart;

  const existing = findLogTool(bot, o);
  if (existing.ok) { const eq = await equipItem(bot, existing.data.id, o); if (!eq.ok) return eq; return ok(Object.assign({ alreadyHave: true }, existing.data, { equipped: eq.data })); }

  // Stage 1 order: loose pickup -> Shaft from a natural trunk (#17 meta0-3 /
  // #212) -> rocks -> pointy stick/sharp stone -> conditional Stone Axe.
  // LEAVES #18 is NOT a start-chain target: no verified Leaves->Shaft path.
  const collectShafts = typeof o.collectShafts === 'function' ? o.collectShafts : collectShaftsFromLog;
  if (itemCount(bot, STICK_ID) < 1) {
    const shafts = await collectShafts(bot, Object.assign({}, o, { shaftsTarget: 1 }));
    if (!shafts.ok) return shafts;
  }
  const sticks = itemCount(bot, STICK_ID);
  if (sticks < 1) return fail('no_verified_log_tool', { blocker: 'sticks_min_1', sticks, required: 1 });
  const rocks = itemCount(bot, STONES_ID) + itemCount(bot, WHITE_STONE_ID);
  if (rocks < 2) {
    const chainFn = typeof o.materialChain === 'function' ? o.materialChain : gatherStoneAxeMaterials;
    const chain = await chainFn(bot, Object.assign({}, o, { targetShafts: 2, targetStones: 2 }));
    if (!chain || chain.ok === false) return fail('no_verified_log_tool',
      { blocker: 'rocks_verified_required', rocks, required: 2, STONES_ID, WHITE_STONE_ID, chain: chain || null });
  }
  const staleBeforeCraft = checkStale(o, 'ensureLogToolCraft'); if (staleBeforeCraft) return staleBeforeCraft;
  const crafted = await craftStoneAxe(bot, o); if (crafted.ok) return crafted;
  return Object.assign({}, crafted || fail('no_verified_log_tool'), { data: Object.assign({ sticks, rocks: itemCount(bot, STONES_ID) + itemCount(bot, WHITE_STONE_ID) }, (crafted && crafted.data) || {}, { craft: crafted || null }) });
}

async function chopLogOnce(bot, deps) {
  const o = deps || {};
  const staleStart = checkStale(o, 'chopLogOnce'); if (staleStart) return staleStart;
  // BTW #17 can NEVER be broken bare-hand. Only verified AxeItem log tools
  // (WOODEN_AXE_ID=271, STONE_AXE_ID=275, other verified AxeItem injected by
  // caller); POINTED_STICK/POINTED_STONE/WOODEN_CLUB are not log tools.
  const requirePrimitive = true;
  const allowBareHandLog = false; // explicit true cannot re-enable bare hands
  const logToolRequired = true;
  let primitive = null;
  {
    const logTool = findLogTool(bot, o); if (!logTool.ok) return logTool;
    primitive = { id: logTool.data.id, item: logTool.data.item };
  }
  const found = findNearestBlock(bot, [LOG_ID], Number(o.logRadius == null ? 8 : o.logRadius),
    { dyMin: Number(o.logDyMin == null ? -2 : o.logDyMin), dyMax: Number(o.logDyMax == null ? 4 : o.logDyMax) }, o);
  if (!found.ok) return found;
  const block = found.data.block;
  const point = found.data.point || block.position;
  if (isBlockedType(block.type, bot, o) || isWaterOrLava(block.type)) return fail('no_safe_log', { block });
  const clean = requireCleanThreats(bot, o, { center: bot.entity && bot.entity.position });
  if (!clean.ok) return clean;
  const free = hasFreeSlots(bot, o, 1); if (!free.ok) return free;

  if (primitive) { const eq = await equipItem(bot, primitive.id, o); if (!eq.ok) return eq; }
  const cleanBeforeDig = requireCleanThreats(bot, o, { center: bot.entity && bot.entity.position }); if (!cleanBeforeDig.ok) return cleanBeforeDig;
  const sticksBefore = itemCount(bot, STICK_ID);
  const reach = await ensureWithinReach(bot, point, o); if (!reach.ok) return reach; // C: before digBlock
  const staleBeforeDig = checkStale(o, 'chopLogOnceDig'); if (staleBeforeDig) return staleBeforeDig;
  const dig = await digBlock(bot, point, o); if (!dig.ok) return dig;
  const loot = await collectLootOnce(bot, o, Number(o.lootRadius == null ? 4 : o.lootRadius), point);
  const sticksAfter = itemCount(bot, STICK_ID);
  return ok({ block, point, sticksBefore, sticksAfter, sticksGained: sticksAfter - sticksBefore,
    primitiveToolId: primitive ? primitive.id : null, bareHandHypothetical: !primitive && allowBareHandLog,
    kulakToLogFact: false, hypothesis: 'kulak->log_unconfirmed', loot });
}

/*
 * chopUntilSticks — рубить логи #17 пока itemCount(STICK_ID=280) < targetSticks.
 * targetSticks default 4 (#280 target); sticksTarget alias; maxSteps default Infinity.
 * Requires verified AxeItem `findLogTool`; NO bare-hand LOG#17; allowBareHandLog
 * cannot re-enable it; logToolRequired propagated from !start/runBootstrap.
 * Каждый шаг: searchResource LOG_ID=17 any metadata radius 8>16>32 + verified
 * exploration; digBlockFull in real !start; injected tests may use digBlockOnce;
 * explicit logRadius disables expansion; ensureWithinReach -> digBlock ->
 * collectLootOnce -> re-count; explicit search bounds/failures stop honestly;
 * explicit requirePrimitive/logToolRequired + no verified tooling -> no_verified_log_tool.
 * Затем craftPointedStick/craft2x2 sourceId=STICK_ID(280) resultId=POINTED_STICK_ID(22565) 2x2.
 * НЕ выдумывает layout; confirmTransaction reject => fail; craft_not_confirmed per craft2x2; close 0x65.
 */
async function chopUntilSticks(bot, deps) {
  const o = deps || {};
  const target = clampInt(o.targetSticks == null ? (o.sticksTarget == null ? 4 : o.sticksTarget) : o.targetSticks, 4);
  const maxStepsInput = Number(o.maxSteps == null ? Infinity : o.maxSteps);
  const maxSteps = maxStepsInput === Infinity ? Infinity : (Number.isFinite(maxStepsInput) && maxStepsInput >= 0 ? Math.floor(maxStepsInput) : Infinity);
  const requirePrimitive = true; // BTW #17 cannot be broken bare-hand
  const allowBareHandLog = false; // no bare-hand log; explicit true cannot re-enable it
  const logToolRequired = o.logToolRequired == null ? true : !!o.logToolRequired; // passthrough; cannot re-enable bare-hand

  let primitive = null;
  {
    const logTool = findLogTool(bot, o);
    if (!logTool.ok) return logTool; // verified AxeItem required; no unverified tools/POINTED_STONE/POINTED_STICK substitute
    primitive = { id: logTool.data.id, item: logTool.data.item };
  }
  { const eq = await equipItem(bot, primitive.id, o); if (!eq.ok) return eq; }

  const history = [];
  let steps = 0;
  while (itemCount(bot, STICK_ID) < target && steps < maxSteps) {
    const staleBeforeSearch = checkStale(o, 'chopUntilSticksSearch'); if (staleBeforeSearch) return staleBeforeSearch;
    steps++;
    const verticalScan = { dyMin: Number(o.logDyMin == null ? -2 : o.logDyMin), dyMax: Number(o.logDyMax == null ? 4 : o.logDyMax) };
    const found = await searchResource(bot, o, [LOG_ID], verticalScan, { exploreForWood: o.exploreForWood });
    if (!found.ok) {
      // Recoverable no-log failures are converted by searchResource only when an
      // explicit search bound was chosen; recoverable `no_source`, `timeout`,
      // `no_navigation`, `out_of_reach`, `dig_failed`, `block_scan_failed`,
      // `craft_not_confirmed`, `блок не найден`, `noLog`, `noSafeLog` are NOT
      // emitted for unbounded recoverable search.
      return found;
    }
    const block = found.data.block;
    const point = posFloor(found.data.point || block.position);
    if (Number(block.type) !== LOG_ID || isBlockedType(block.type, bot, o) || isWaterOrLava(block.type)) return fail('no_safe_log', { block, steps }); // safety
    const clean = requireCleanThreats(bot, o, { center: bot.entity && bot.entity.position }); if (!clean.ok) return clean;
    const staleBeforeDig = checkStale(o, 'chopUntilSticksDig'); if (staleBeforeDig) return staleBeforeDig;
    const reach = await ensureWithinReach(bot, point, o); if (!reach.ok) return reach; // ensureWithinReach before digBlock
    const dig = await digBlock(bot, point, o); if (!dig.ok) return dig; // digBlockFull in real !start; injected only in tests
    const loot = await collectLootOnce(bot, o, Number(o.lootRadius == null ? 4 : o.lootRadius), point); // collectLootOnce
    const staleAfterLoot = checkStale(o, 'chopUntilSticksLoot'); if (staleAfterLoot) return staleAfterLoot;
    history.push({ point, dig, loot });
    // re-count next condition check (itemCount STICK_ID)
  }

  const sticks = itemCount(bot, STICK_ID);
  if (sticks < target && steps >= maxSteps) return fail('maxSteps', { steps, maxSteps, sticks, target });
  const chop = { steps, sticks, target, maxSteps, history, sticksTarget: target, logToolRequired, allowBareHandLog, requirePrimitive };

  // Then chop LOG #17 + loot + craft POINTED_STICK; runBootstrap separately
  // orders POINTED_STONE/STONES/DIRT etc. No unverified tools or invented recipe.
  const staleBeforeCraft = checkStale(o, 'chopUntilSticksCraft'); if (staleBeforeCraft) return staleBeforeCraft;
  const craft = await craftPointedStickTracked(bot, Object.assign({}, o, { allowBareHandLog, requirePrimitive, logToolRequired }));
  if (!craft.ok) return fail(craft.reason || 'craft_not_confirmed', Object.assign({}, craft.data || {}, { chop })); // craft confirmation terminal
  return ok(Object.assign({}, chop, { craft, pointedStickId: POINTED_STICK_ID, sourceId: STICK_ID, resultId: POINTED_STICK_ID }));
}

const HOTBAR_SLOT_START = 36; // player inventory window: hotbar slots 36–44
const HOTBAR_SLOT_END = 45;

function heldItemInfo(held) {
  return { id: Number(held.type == null ? held.id : held.type), count: Number(held.count == null ? 1 : held.count) };
}

// Provably empty destination for unequip. mineflayer's equipEmpty() calls
// bot.tossStack(bot.heldItem) when neither a hotbar slot nor an inventory slot
// is empty, so this MUST be checked before bot.unequip('hand').
function findEmptyUnequipSlot(bot) {
  const inv = bot && bot.inventory;
  if (!inv) return null;
  const slots = Array.isArray(inv.slots) ? inv.slots : [];
  for (let slot = HOTBAR_SLOT_START; slot < HOTBAR_SLOT_END; slot++) if (!slots[slot]) return { kind: 'hotbar', slot };
  if (typeof inv.firstEmptyInventorySlot === 'function') {
    try { const slot = inv.firstEmptyInventorySlot(); if (slot != null) return { kind: 'inventory', slot }; }
    catch (_) { return null; }
  }
  return null;
}

/*
 * ensureEmptyHand — пустая рука перед сбором Shaft, НИКОГДА без выброса предметов.
 * Порядок: рука пуста -> ok; инжектированный o.unequip(bot) -> как раньше (тесты);
 * иначе нужен bot.unequip + доказуемо пустой слот назначения (hotbar 36–44 или
 * inventory.firstEmptyInventorySlot()). Нет слота -> no_empty_slot_for_unequip,
 * unequip НЕ вызывается (иначе старый mineflayer выбросит held stack).
 * bot.unequip('hand', cb) оборачивается в Promise с таймаутом (o.unequipTimeoutMs,
 * o.setTimeout для тестов); после успеха heldItem обязан стать null, иначе
 * unequip_not_confirmed. tossStack/toss не вызываются никогда.
 */
async function ensureEmptyHand(bot, deps) {
  const o = deps || {};
  const held = bot && bot.heldItem;
  if (!held) return ok({ empty: true });
  if (typeof o.unequip === 'function') {
    const r = await Promise.resolve(o.unequip(bot));
    if (r && r.ok === false) return r;
    return ok({ unequipped: true });
  }
  if (!bot || typeof bot.unequip !== 'function') {
    return fail('hand_not_empty', {
      heldItem: heldItemInfo(held),
      hint: 'unequip the hand into a safe empty slot before shaft collection',
    });
  }
  const destination = findEmptyUnequipSlot(bot);
  if (!destination) return fail('no_empty_slot_for_unequip', { heldItem: heldItemInfo(held), noToss: true });

  const timeoutRaw = Number(o.unequipTimeoutMs == null ? 3000 : o.unequipTimeoutMs);
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw >= 0 ? timeoutRaw : 3000;
  const setTimer = typeof o.setTimeout === 'function' ? o.setTimeout : setTimeout;
  const unequipped = await new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (reason, message) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(reason ? fail(reason, { message: message || reason }) : ok({}));
    };
    timer = setTimer(() => finish('unequip_timeout'), timeoutMs);
    try { bot.unequip('hand', (err) => finish(err ? 'unequip_failed' : null, err && (err.message || String(err)))); }
    catch (err) { finish('unequip_failed', err && (err.message || String(err))); }
  });
  if (!unequipped.ok) return unequipped;
  if (bot.heldItem) return fail('unequip_not_confirmed', { heldItem: heldItemInfo(bot.heldItem), destination });
  return ok({ unequipped: true, destination });
}

// Stops an in-flight digging session without raw writes: bot.stopDigging when
// available, else the protocol cancel packet 0x0e status 1 via bot.client.write.
function stopDigging(bot, point, face) {
  try {
    if (bot && typeof bot.stopDigging === 'function') { bot.stopDigging(); return 'stopDigging'; }
  } catch (_) {}
  try {
    if (bot && bot.client && typeof bot.client.write === 'function') {
      const p = point ? posFloor(point) : { x: 0, y: 0, z: 0 };
      bot.client.write(0x0e, { status: 1, x: p.x, y: p.y, z: p.z, face: face == null ? 1 : Number(face) });
      return 'status1';
    }
  } catch (_) {}
  return null;
}

// Bounded await: never hangs. Resolves the wrapped value, or an honest
// chewed_dig_timeout result after onTimeout() stopped the digging.
function withTimeout(promise, timeoutMs, onTimeout, setTimer) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (value) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); resolve(value); };
    const schedule = typeof setTimer === 'function' ? setTimer : setTimeout;
    timer = schedule(() => {
      const stopped = typeof onTimeout === 'function' ? onTimeout() : null;
      finish({ ok: false, reason: 'chewed_dig_timeout', data: { timeoutMs: Number(timeoutMs), stopped: stopped || null } });
    }, Number(timeoutMs));
    Promise.resolve(promise).then(
      (value) => finish(value),
      (err) => finish(fail('dig_failed', { message: err && err.message })),
    );
  });
}

/*
 * collectShaftsFromLog — first Shaft (#280) acquisition from a natural trunk.
 * Search #17 metadata 0-3 only (never stumps 12-15). #212 blood wood is NOT
 * searched here: Shaft only ejects from ChewedLogBlock.convertBlock at damage
 * 1/3, and blood wood has no chewed log, so it can never give Shaft;
 * BLOOD_WOOD_LOG_ID stays exported for other uses. Explore 45-60 when absent,
 * approach, hold left mouse with an EMPTY hand via digBlockHold (one sustained
 * 0x0e status 0 ... exactly one terminal status 2 (finish) or 1 (cancel) per
 * hold; BTW does nothing on a tap), then OBSERVE block metadata and inventory:
 * ChewedLogBlock ejects 1 shaft at damage levels 1 and 3 (btwdec ChewedLogBlock.java:157-159).
 * Whether a normal #17 converts to chewed log is not proven in btwdec; EMI
 * lists HAND among log chisels (BTWPlugin.java:548-558). If no shaft appears,
 * fail honestly with the full hit history. No fabricated Shaft, no leaves, no
 * axe claim.
 *
 * Options: shaftsTarget >= 1 is honored exactly (default 4; never silently
 * clamped to 4). ONE adaptive continuous hold per tree (no status 2 between
 * stages): holdMs hard cap defaults to 120 s (digDeps.holdMs wins),
 * noProgressMs defaults to 30 s without any block/Shaft change, and lootRetries
 * defaults to 3 after the hold. The observer keeps the SAME point through the
 * user-verified bark -> sawdust -> Shaft stages (two Shafts per tree possible)
 * and stops only on target, air, 2-Shaft tree cap, no progress or hard cap.
 * maxLegs defaults to 8 per search attempt; an explicit maxLegs/
 * maxWoodExploreLegs (including Infinity) wins. An explicit logRadius selects
 * one radius and disables exploration (searchResource contract), and
 * exploreForWood:false is honored instead of being overridden. The hold packet
 * sequence is configurable through digDeps: finish (terminal status 2 default,
 * 1 = cancel), swing (0x12 animation), face, lookAt, holdMs, pollMs. After the
 * hold, a chewed log is worked with mineflayer's own lifecycle (digBlockFull),
 * bounded by chewedDigAttempts (3) and chewedDigTimeoutMs (20 s); on timeout
 * digging is stopped and chewed_dig_timeout is returned.
 *
 * On shafts_not_collected the data carries failureKind (one_shaft_only /
 * stopped_after_sawdust / stopped_after_bark / exhausted / no_shafts, or
 * shaft_gained_below_target), failureKinds (all tree outcomes), barkSeen /
 * sawdustSeen, blockChangedHits / becameAirHits / unchangedHits / shaftsGained
 * and a one-line `summary` that is also emitted via log(). The full `history`
 * is kept in data for diagnostics but is never dumped wholesale into chat.
 */
async function collectShaftsFromLog(bot, deps) {
  const o = deps || {};
  const staleStart = checkStale(o, 'collectShaftsFromLog'); if (staleStart) return staleStart;
  const targetRaw = Number(o.shaftsTarget == null ? 4 : o.shaftsTarget);
  const target = Number.isFinite(targetRaw) && targetRaw >= 1 ? Math.floor(targetRaw) : 4;
  const maxLogsRaw = Number(o.maxLogs == null ? 4 : o.maxLogs);
  const maxLogs = Number.isFinite(maxLogsRaw) && maxLogsRaw >= 1 ? Math.floor(maxLogsRaw) : 4;
  const waitMsRaw = Number(o.shaftHitWaitMs == null ? 350 : o.shaftHitWaitMs);
  const waitMs = Number.isFinite(waitMsRaw) && waitMsRaw >= 0 ? waitMsRaw : 350;
  const sleep = getSleep(o);
  // Watch-log sink: o.log directly or index.js skillDeps.log. Only short lines
  // are emitted here, never the whole hit history.
  const logSink = typeof o.log === 'function' ? o.log : (o.skillDeps && typeof o.skillDeps.log === 'function' ? o.skillDeps.log : null);
  const logLine = (line) => { if (logSink) logSink(line); };
  const history = [];
  const tried = new Set();
  let hits = 0;
  let logs = 0;

  while (itemCount(bot, STICK_ID) < target && logs < maxLogs) {
    const staleSearch = checkStale(o, 'collectShaftsFromLogSearch'); if (staleSearch) return staleSearch;
    logs++;
    let found;
    try {
      found = await searchResource(bot, Object.assign({}, o, {
        exploreForWood: o.exploreForWood !== false,
        // Bounded per search attempt (default 8 legs). Explicit maxLegs /
        // maxWoodExploreLegs (including Infinity) still wins; no clamp to 8.
        maxLegs: o.maxLegs == null ? (o.maxWoodExploreLegs == null ? 8 : o.maxWoodExploreLegs) : o.maxLegs,
        maxTime: o.maxTime == null ? (o.maxWoodExploreMaxTimeMs == null ? Infinity : o.maxWoodExploreMaxTimeMs) : o.maxTime,
      }), [LOG_ID], {
        dyMin: Number(o.logDyMin == null ? -2 : o.logDyMin),
        dyMax: Number(o.logDyMax == null ? 4 : o.logDyMax),
        filter: (block, point) => isTrunkBlock(block) && !tried.has(pointKey(point)),
      }, { explore: true });
    } catch (_) { return fail('block_scan_failed'); }
    if (!found.ok) {
      const staleFailure = checkStale(o, 'collectShaftsFromLogSearchResult'); if (staleFailure) return staleFailure;
      return found; // honest search failure, no fabricated shaft
    }
    const block = found.data.block;
    // Real Vec3: bot.blockAt/ensureWithinReach/dig/loot/pointKey all use it.
    const point = posFloorVec3(found.data.point || block.position);
    if (!isTrunkBlock(block)) return fail('no_safe_log', { block, metadata: block && block.metadata, reason: 'not_trunk_metadata' });
    if (isWaterOrLava(block.type)) return fail('no_safe_log', { block });
    const clean = requireCleanThreats(bot, o, { center: bot.entity && bot.entity.position }); if (!clean.ok) return clean;
    const free = hasFreeSlots(bot, o, 1); if (!free.ok) return free;
    const hand = await ensureEmptyHand(bot, o); if (!hand.ok) return hand;
    const reach = await ensureWithinReach(bot, point, o); if (!reach.ok) return reach;

    const logHits = [];
    // ONE adaptive continuous hold per tree: the user holds LMB continuously,
    // so there is no status 2 between stages (a terminal packet ends the dig
    // session). The observer resets a no-progress timer on ANY block
    // type/metadata change or Shaft increase, and stops only on Shaft target,
    // air, the 2-Shaft tree cap, noProgressMs without change, or the hard cap.
    const before = itemCount(bot, STICK_ID);
    const barkBefore = itemCount(bot, BARK_ID);
    const sawdustBefore = itemCount(bot, SAWDUST_ID);
    const blockBefore = typeof bot.blockAt === 'function' ? bot.blockAt(point) : null;
    const treeStartShafts = before;
    let lastObservedStage = blockBefore ? `${Number(blockBefore.type)}:${Number(blockBefore.metadata == null ? 0 : blockBefore.metadata)}` : 'none';
    let lastObservedShafts = before;
    let lastChangeMs = 0;
    let lastShaftMs = null;
    let stopReason = null;
    const noProgressRaw = Number(o.noProgressMs == null ? 30000 : o.noProgressMs);
    const noProgressMs = Number.isFinite(noProgressRaw) && noProgressRaw >= 0 ? noProgressRaw : 30000;
    // After the first Shaft the same chewed log gets a longer window: one Shaft
    // is never "tree complete", a second one comes from the same block.
    const postShaftRaw = Number(o.postShaftNoProgressMs == null ? 60000 : o.postShaftNoProgressMs);
    const postShaftNoProgressMs = Number.isFinite(postShaftRaw) && postShaftRaw >= 0 ? postShaftRaw : 60000;
    const holdFn = typeof o.digBlockHold === 'function' ? o.digBlockHold : skillBlocks.digBlockHold;
    if (typeof holdFn !== 'function') return fail('no_dig');
    let hold;
    try {
      // finish:true -> exactly ONE terminal status 2 at the very end.
      // holdMs is the hard cap: 120 s default, digDeps.holdMs wins.
      // swing:true mirrors the manual client (0x12 every ~350 ms); digBlockHold
      // reports swingSkipped='no_entity_id' when bot.entity.id is unavailable.
      hold = await Promise.resolve(holdFn(bot, point, Object.assign({ finish: true, holdMs: 120000, swing: true }, o.digDeps, {
        setTimeout: o.setTimeout,
        // FACE experiment: the side actually approached (bot west -> 4, etc.),
        // not the hard-coded top (1) from mineflayer digging.js.
        face: skillBlocks.faceToward(point, bot.entity && bot.entity.position),
        observe: (snapshot) => {
          try {
            const heldMs = snapshot && snapshot.heldMs != null ? Number(snapshot.heldMs) : 0;
            const nowBlock = typeof bot.blockAt === 'function' ? bot.blockAt(point) : null;
            const stage = nowBlock ? `${Number(nowBlock.type)}:${Number(nowBlock.metadata == null ? 0 : nowBlock.metadata)}` : 'none';
            const shaftsNow = itemCount(bot, STICK_ID);
            // ANY block or Shaft change resets the no-progress timer.
            if (stage !== lastObservedStage || shaftsNow !== lastObservedShafts) {
              logLine(`collectShaftsFromLog stage: log=${logs} block=${lastObservedStage}->${stage} heldMs=${heldMs} shafts=${shaftsNow}`);
              if (shaftsNow > lastObservedShafts) lastShaftMs = heldMs;
              lastObservedStage = stage; lastObservedShafts = shaftsNow; lastChangeMs = heldMs;
            }
            if (!nowBlock || Number(nowBlock.type) === 0) { stopReason = 'air'; return true; }
            if (shaftsNow >= target) { stopReason = 'target'; return true; }
            if (shaftsNow - treeStartShafts >= 2) { stopReason = 'tree_cap'; return true; } // 2 Shafts per tree
            // CHEWED-READY: a chewed log is waiting; stop the empty-hand hold
            // immediately and let the chisel phase take over instead of
            // waiting out the no-progress window (~30 s) by hand.
            if (isChewedLog(nowBlock) &&
                (toolUsesLeft(bot, POINTED_STONE_ID) > 0 || toolUsesLeft(bot, POINTED_STICK_ID) > 0)) {
              stopReason = 'chewed_ready'; return true;
            }
            const noProgressWindow = lastShaftMs != null ? postShaftNoProgressMs : noProgressMs;
            if (heldMs - lastChangeMs >= noProgressWindow) { stopReason = 'no_progress'; return true; }
            return false;
          } catch (_) { return false; }
        },
      })));
    } catch (err) { hold = fail('dig_failed', { message: err && err.message }); }
    if (!hold || hold.ok === false) return hold || fail('dig_failed');
    const holdData = hold.data || {};
    if (!stopReason) stopReason = holdData.stoppedBy === 'timeout' ? 'timeout' : (holdData.stoppedBy || 'ended');
    await sleep(waitMs);
    const blockAfter = typeof bot.blockAt === 'function' ? bot.blockAt(point) : null;
    const afterIsAir = !blockAfter || Number(blockAfter.type) === 0;

    // Bounded loot around a point: Shaft-only first, then fallback. Pickup/stage
    // errors are recorded and retried; stale_life/cancelled/full inventory are
    // returned as `terminal` for the caller to stop honestly.
    const retriesRaw = Number(o.lootRetries == null ? 3 : o.lootRetries);
    const lootRetries = Number.isFinite(retriesRaw) && retriesRaw >= 1 ? Math.floor(retriesRaw) : 3;
    const lootRadius = Number(o.lootRadius == null ? 4 : o.lootRadius);
    const shaftLootRadius = Number(o.shaftLootRadius == null ? 8 : o.shaftLootRadius);
    const lootTriesRaw = Number(o.lootTries == null ? 2 : o.lootTries);
    const lootTries = Number.isFinite(lootTriesRaw) && lootTriesRaw >= 1 ? Math.floor(lootTriesRaw) : 2;
    const lootNavTimeoutMs = Number(o.lootNavTimeoutMs == null ? 8000 : o.lootNavTimeoutMs);
    const lootPickupTimeoutMs = Number(o.lootPickupTimeoutMs == null ? 3000 : o.lootPickupTimeoutMs);
    const lootForage = o.forage || skillForage;
    const lootIgnore = new Map(); // blacklist ONLY after the bounded retries
    const lootItemInfo = (entity) => {
      const item = entity && (entity.item || entity.itemStack || entity.heldItem);
      if (!item) return null;
      const id = item.id != null ? item.id : (item.type != null ? item.type : item.blockId);
      return id == null ? null : { id: Number(id), count: Number(item.count == null ? 1 : item.count) };
    };
    const isPickedUp = typeof o.isPickedUp === 'function' ? o.isPickedUp : (e) => !bot.entities || !bot.entities[e.id];

    // Arrival-checked Shaft pickup: find from BOTH the block point and the bot
    // position (radius 8), navigate with goToWithTimeout, wait for pickup.
    // A navigation failure is retried from the current position before any
    // blacklist entry is written.
    const pickupShaftBounded = async (lootPoint) => {
      const attempts = [];
      const centers = [lootPoint, bot.entity && bot.entity.position].filter(Boolean);
      for (let tryIndex = 1; tryIndex <= lootTries; tryIndex++) {
        let found = null;
        for (const center of centers) {
          const scan = lootForage.findNearestLoot(bot, shaftLootRadius, {
            center, onlyIds: [STICK_ID], ids: [STICK_ID], targetIds: [STICK_ID], ignore: lootIgnore,
          });
          if (scan.ok) { found = scan; break; }
        }
        if (!found) { attempts.push({ tryIndex, ok: false, reason: 'no_shaft_loot' }); break; }
        const entity = found.data.entity;
        const targetPoint = found.data.point;
        const item = lootItemInfo(entity);
        logLine(`collectShaftsFromLog loot target: id=${entity.id} pos=${targetPoint.x},${targetPoint.y},${targetPoint.z} objectType=${entity.objectType} item=${item ? `${item.id}:${item.count}` : '?'} try=${tryIndex}`);
        const goTo = typeof o.goToWithTimeout === 'function'
          ? o.goToWithTimeout
          : (skillMovement.goToWithTimeout
            ? (p, ms, extra) => skillMovement.goToWithTimeout(bot, p, ms, Object.assign({}, o.skillDeps || {}, extra || {}))
            : null);
        if (!goTo) { attempts.push({ tryIndex, ok: false, reason: 'no_navigation', entityId: entity.id }); break; }
        // Arrival-checked navigation (same contract as !loot), not fire-and-forget goTo.
        const nav = await Promise.resolve(goTo(targetPoint, lootNavTimeoutMs, { key: 'shaft_loot', lifeEpoch: o.lifeEpoch }));
        if (nav && (nav.reason === 'stale_life' || nav.reason === 'cancelled')) return nav;
        let picked = false;
        if (nav && nav.ok !== false) {
          const waitFor = o.waitFor || defaultWaitFor;
          picked = await waitFor(() => isPickedUp(entity), lootPickupTimeoutMs);
        }
        attempts.push({ tryIndex, ok: picked, entityId: entity.id, reason: picked ? null : (nav && nav.ok === false ? nav.reason : 'loot_not_picked') });
        if (picked) return ok({ attempts, entityId: entity.id, item, point: targetPoint });
        // NO blacklist between tries: retry from the bot's current position.
      }
      const last = attempts.length ? attempts[attempts.length - 1] : null;
      if (last && last.entityId != null) lootIgnore.set(last.entityId, Date.now() + 60000); // honest blacklist after bound
      return fail('no_shaft_loot', { attempts, blacklisted: last && last.entityId != null ? last.entityId : null, radius: shaftLootRadius });
    };

    const lootAround = async (lootPoint) => {
      const out = { loot: null, fallbackLoot: null, lootError: null, lootAttempts: [], shaftLoot: null, terminal: null };
      // Preferred Shaft pickup only when the forage scanner is available.
      if (lootForage && typeof lootForage.findNearestLoot === 'function') {
        const shaftLoot = await pickupShaftBounded(lootPoint);
        out.shaftLoot = shaftLoot.ok
          ? { ok: true, entityId: shaftLoot.data.entityId, item: shaftLoot.data.item, attempts: shaftLoot.data.attempts }
          : { ok: false, reason: shaftLoot.reason, data: shaftLoot.data || null };
        if (shaftLoot.ok) return out;
        if (shaftLoot.reason === 'stale_life' || shaftLoot.reason === 'cancelled') { out.terminal = shaftLoot; return out; }
      }
      for (let attempt = 1; attempt <= lootRetries; attempt++) {
        const beforeLoot = itemCount(bot, STICK_ID);
        const lootAttempt = await collectLoosePickup(bot, o, [STICK_ID], lootRadius, lootPoint);
        if (!lootAttempt.ok) {
          if (lootAttempt.reason === 'stale_life' || lootAttempt.reason === 'cancelled') { out.terminal = lootAttempt; return out; }
          const freeAfterLootError = hasFreeSlots(bot, o, 1);
          if (!freeAfterLootError.ok) { out.terminal = freeAfterLootError; return out; } // inventory full
          out.lootError = { attempt, reason: lootAttempt.reason, data: lootAttempt.data || null };
          out.lootAttempts.push({ attempt, ok: false, reason: lootAttempt.reason });
          // Pickup failure is logged separately from block-stage failures.
          logLine(`collectShaftsFromLog loot: log=${logs} attempt=${attempt} error=${lootAttempt.reason} retry=${attempt < lootRetries}`);
          continue;
        }
        if (attempt === 1) out.loot = lootAttempt;
        const pick = await collectLootOnce(bot, o, lootRadius, lootPoint);
        if (attempt === 1) out.fallbackLoot = pick;
        const gotShaft = itemCount(bot, STICK_ID) > beforeLoot;
        const gotAnything = gotShaft || (pick && pick.data && pick.data.collected === true) || (lootAttempt.data && lootAttempt.data.collected === true);
        out.lootAttempts.push({ attempt, ok: true, gotShaft, gotAnything });
        if (gotShaft || !gotAnything) break; // Shaft gained or nothing left in radius
      }
      return out;
    };
    const lootOutcome = await lootAround(point);
    if (lootOutcome.terminal) return lootOutcome.terminal;
    const { loot, fallbackLoot, lootError, lootAttempts } = lootOutcome;

    const after = itemCount(bot, STICK_ID);
    const barkGained = Math.max(0, itemCount(bot, BARK_ID) - barkBefore);
    const sawdustGained = Math.max(0, itemCount(bot, SAWDUST_ID) - sawdustBefore);
    hits++;
    logHits.push({
      hit: 1, point,
      blockBefore: blockBefore ? { type: Number(blockBefore.type), metadata: Number(blockBefore.metadata == null ? 0 : blockBefore.metadata), name: blockBefore.name } : null,
      blockAfter: blockAfter ? { type: Number(blockAfter.type), metadata: Number(blockAfter.metadata == null ? 0 : blockAfter.metadata), name: blockAfter.name } : null,
      shaftsBefore: before, shaftsAfter: after, shaftsGained: after - before,
      drops: { bark: barkGained, sawdust: sawdustGained, shaft: after - before },
      heldMs: holdData.heldMs == null ? null : Number(holdData.heldMs),
      stoppedBy: holdData.stoppedBy || null,
      terminalStatus: holdData.terminalStatus == null ? null : Number(holdData.terminalStatus),
      statuses: Array.isArray(holdData.statuses) ? holdData.statuses.slice() : [],
      stopReason, hold, loot, fallbackLoot, lootError, lootAttempts,
      shaftLoot: lootOutcome.shaftLoot,
    });
    // One short line per hold (never the whole history): block before/after
    // type+metadata, hold duration, terminal 0x0e status, shaft counts, which
    // drop appeared when observable and why the hold stopped.
    const beforeInfo = blockBefore ? `${Number(blockBefore.type)}:${Number(blockBefore.metadata == null ? 0 : blockBefore.metadata)}` : 'none';
    const afterInfo = blockAfter ? `${Number(blockAfter.type)}:${Number(blockAfter.metadata == null ? 0 : blockAfter.metadata)}` : 'none';
    const appeared = [];
    if (barkGained) appeared.push(`bark:${barkGained}`);
    if (sawdustGained) appeared.push(`sawdust:${sawdustGained}`);
    if (after > before) appeared.push(`shaft:${after - before}`);
    logLine(`collectShaftsFromLog hold: log=${logs} block=${beforeInfo}->${afterInfo} heldMs=${holdData.heldMs == null ? '?' : Number(holdData.heldMs)} terminal=${holdData.terminalStatus == null ? '?' : holdData.terminalStatus} shafts=${before}->${after} drops=${appeared.length ? appeared.join(',') : 'none'} stop=${stopReason}${lootError ? ` lootError=${lootError.reason}` : ''}`);
    // CHEWED LOG PHASE: bounded attempts on the SAME point. Each attempt is ONE
    // continuous hold with the best chisel (Sharp Stone 8 uses > Pointy Stick
    // 2 uses > empty hand; a 0-use tool is never equipped). Continue while a
    // Shaft was gained or the block metadata advanced; after the first Shaft the
    // no-progress window is postShaftNoProgressMs (60 s), else noProgressMs.
    let chewedDigs = 0;
    let chewedBlock = blockAfter;
    let lastChewedTool = null;
    const chewedAttemptsRaw = Number(o.chewedDigAttempts == null ? 3 : o.chewedDigAttempts);
    const maxChewedAttempts = Number.isFinite(chewedAttemptsRaw) && chewedAttemptsRaw >= 1 ? Math.floor(chewedAttemptsRaw) : 3;
    for (let chewedAttempt = 1;
      chewedAttempt <= maxChewedAttempts && chewedBlock && Number(chewedBlock.type) !== 0 && isChewedLog(chewedBlock) && itemCount(bot, STICK_ID) < target;
      chewedAttempt++) {
      const chewedTool = [POINTED_STONE_ID, POINTED_STICK_ID].find((id) => toolUsesLeft(bot, id) > 0) || null;
      if (chewedTool != null && chewedTool !== lastChewedTool) {
        const eq = await equipItem(bot, chewedTool, o);
        if (!eq.ok) return eq;
      }
      lastChewedTool = chewedTool;
      const chewedUsesBefore = chewedTool == null ? null : toolUsesLeft(bot, chewedTool);
      logLine(`collectShaftsFromLog chisel: attempt=${chewedAttempt} tool=${chewedTool == null ? 'empty_hand' : chewedTool} usesBefore=${chewedUsesBefore == null ? '-' : chewedUsesBefore}`);
      const shaftsBeforeHold = itemCount(bot, STICK_ID);
      let lastStageC = `${Number(chewedBlock.type)}:${Number(chewedBlock.metadata == null ? 0 : chewedBlock.metadata)}`;
      let lastShaftsC = shaftsBeforeHold;
      let lastChangeC = 0;
      let lastShaftMs = shaftsBeforeHold > treeStartShafts ? 0 : null; // second shaft gets the long window
      const holdFnC = typeof o.digBlockHold === 'function' ? o.digBlockHold : skillBlocks.digBlockHold;
      if (typeof holdFnC !== 'function') break;
      let chewedHold;
      try {
        chewedHold = await Promise.resolve(holdFnC(bot, point, Object.assign({ finish: true, holdMs: 120000, swing: true }, o.digDeps, {
          setTimeout: o.setTimeout,
          face: skillBlocks.faceToward(point, bot.entity && bot.entity.position),
          observe: (snapshot) => {
            try {
              const heldMs = snapshot && snapshot.heldMs != null ? Number(snapshot.heldMs) : 0;
              const nowBlock = typeof bot.blockAt === 'function' ? bot.blockAt(point) : null;
              const stage = nowBlock ? `${Number(nowBlock.type)}:${Number(nowBlock.metadata == null ? 0 : nowBlock.metadata)}` : 'none';
              const shaftsNow = itemCount(bot, STICK_ID);
              if (stage !== lastStageC || shaftsNow !== lastShaftsC) {
                logLine(`collectShaftsFromLog chisel stage: block=${lastStageC}->${stage} heldMs=${heldMs} shafts=${shaftsNow}`);
                if (shaftsNow > lastShaftsC) lastShaftMs = heldMs;
                lastStageC = stage; lastShaftsC = shaftsNow; lastChangeC = heldMs;
              }
              if (!nowBlock || Number(nowBlock.type) === 0) return true;
              if (shaftsNow >= target) return true;
              if (shaftsNow - treeStartShafts >= 2) return true;
              const noProgressWindow = lastShaftMs != null ? postShaftNoProgressMs : noProgressMs;
              if (heldMs - lastChangeC >= noProgressWindow) return true;
              return false;
            } catch (_) { return false; }
          },
        })));
      } catch (err) { chewedHold = fail('dig_failed', { message: err && err.message }); }
      chewedDigs++;
      const chewedUsesAfter = chewedTool == null ? null : toolUsesLeft(bot, chewedTool);
      logLine(`collectShaftsFromLog chisel: attempt=${chewedAttempt} tool=${chewedTool == null ? 'empty_hand' : chewedTool} uses=${chewedUsesBefore == null ? '-' : chewedUsesBefore}->${chewedUsesAfter == null ? '-' : chewedUsesAfter}`);
      if (!chewedHold || chewedHold.ok === false) return chewedHold || fail('dig_failed');
      await sleep(waitMs);
      const chewedLoot = await lootAround(point);
      if (chewedLoot.terminal) return chewedLoot.terminal;
      const chewedAfter = typeof bot.blockAt === 'function' ? bot.blockAt(point) : null;
      const shaftsAfterHold = itemCount(bot, STICK_ID);
      const gainedShaft = shaftsAfterHold > shaftsBeforeHold;
      const beforeInfoC = `${Number(chewedBlock.type)}:${Number(chewedBlock.metadata == null ? 0 : chewedBlock.metadata)}`;
      const afterInfoC = chewedAfter ? `${Number(chewedAfter.type)}:${Number(chewedAfter.metadata == null ? 0 : chewedAfter.metadata)}` : 'none';
      const advanced = afterInfoC !== beforeInfoC;
      const holdDataC = chewedHold.data || {};
      logHits.push({
        hit: 'chewed', via: 'chisel_hold', point, tool: chewedTool, attempt: chewedAttempt,
        usesBefore: chewedUsesBefore, usesAfter: chewedUsesAfter,
        blockBefore: { type: Number(chewedBlock.type), metadata: Number(chewedBlock.metadata == null ? 0 : chewedBlock.metadata), name: chewedBlock.name },
        blockAfter: chewedAfter ? { type: Number(chewedAfter.type), metadata: Number(chewedAfter.metadata == null ? 0 : chewedAfter.metadata), name: chewedAfter.name } : null,
        shaftsBefore: shaftsBeforeHold, shaftsAfter: shaftsAfterHold, shaftsGained: shaftsAfterHold - shaftsBeforeHold,
        heldMs: holdDataC.heldMs == null ? null : Number(holdDataC.heldMs),
        stoppedBy: holdDataC.stoppedBy || null,
        terminalStatus: holdDataC.terminalStatus == null ? null : Number(holdDataC.terminalStatus),
        statuses: Array.isArray(holdDataC.statuses) ? holdDataC.statuses.slice() : [],
        hold: chewedHold, loot: chewedLoot.loot, fallbackLoot: chewedLoot.fallbackLoot,
        lootError: chewedLoot.lootError, lootAttempts: chewedLoot.lootAttempts,
      });
      logLine(`collectShaftsFromLog chewed: attempt=${chewedAttempt} tool=${chewedTool == null ? 'empty_hand' : chewedTool} block=${beforeInfoC}->${afterInfoC} shafts=${shaftsBeforeHold}->${shaftsAfterHold} progress=${gainedShaft || advanced} terminal=${holdDataC.terminalStatus == null ? '?' : holdDataC.terminalStatus}`);
      chewedBlock = chewedAfter;
      if (itemCount(bot, STICK_ID) >= target) break;
      if (!chewedBlock || Number(chewedBlock.type) === 0) break;
      // No further Shaft and no metadata advance: stop; the point is blacklisted below.
      if (!gainedShaft && !advanced) break;
    }

    const finalBlock = typeof bot.blockAt === 'function' ? bot.blockAt(point) : null;
    const finalIsAir = !finalBlock || Number(finalBlock.type) === 0;
    const finalShafts = Math.max(0, itemCount(bot, STICK_ID) - treeStartShafts);
    const finalBark = Math.max(0, itemCount(bot, BARK_ID) - barkBefore);
    const finalSawdust = Math.max(0, itemCount(bot, SAWDUST_ID) - sawdustBefore);
    const outcome = finalShafts >= 2 ? 'two_shafts'
      : finalShafts === 1 ? 'one_shaft_only'
        : finalIsAir ? 'exhausted'
          : finalSawdust > 0 ? 'stopped_after_sawdust'
            : finalBark > 0 ? 'stopped_after_bark'
              : 'no_shafts';
    history.push({ log: logs, point, block: { type: Number(block.type), metadata: Number(block.metadata == null ? 0 : block.metadata), name: block.name }, logHits, shafts: itemCount(bot, STICK_ID),
      outcome, drops: { bark: finalBark, sawdust: finalSawdust, shafts: finalShafts }, exhausted: finalIsAir, stopReason, chewedDigs });
    tried.add(pointKey(point));
    // Hard cap on a still-workable chewed log: do not re-search a new trunk.
    if (stopReason === 'timeout' && isChewedLog(finalBlock) && itemCount(bot, STICK_ID) < target) break;
  }

  const shafts = itemCount(bot, STICK_ID);
  if (shafts < target) {
    // Compact classification of the full hit history. `history` stays in data
    // for diagnostics, but only this one-line summary is surfaced via log().
    let blockChangedHits = 0; let becameAirHits = 0; let unchangedHits = 0; let shaftsGained = 0;
    for (const logEntry of history) {
      for (const hit of logEntry.logHits) {
        shaftsGained += Number(hit.shaftsGained || 0);
        const before = hit.blockBefore; const after = hit.blockAfter;
        if (!after || Number(after.type) === 0) { becameAirHits++; continue; }
        if (before && Number(before.type) === Number(after.type) && Number(before.metadata) === Number(after.metadata)) unchangedHits++;
        else blockChangedHits++;
      }
    }
    const barkSeen = history.reduce((n, h) => n + Number((h.drops && h.drops.bark) || 0), 0);
    const sawdustSeen = history.reduce((n, h) => n + Number((h.drops && h.drops.sawdust) || 0), 0);
    const treeOutcomes = history.map((h) => h.outcome).filter((x) => x && x !== 'two_shafts');
    const anyExhausted = history.some((h) => h.exhausted);
    const failureKind = hits === 0 ? 'no_hits'
      : shaftsGained === 1 ? 'one_shaft_only'
        : shaftsGained > 1 ? 'shaft_gained_below_target'
          : sawdustSeen > 0 ? 'stopped_after_sawdust'
            : barkSeen > 0 ? 'stopped_after_bark'
              : anyExhausted ? 'exhausted'
                : 'no_shafts';
    const failureKinds = Array.from(new Set([failureKind].concat(treeOutcomes)));
    const summary = `shafts_not_collected: kind=${failureKind} hits=${hits} changed=${blockChangedHits} air=${becameAirHits} shafts=${shaftsGained}`;
    logLine(summary);
    return fail('shafts_not_collected', { shafts, target, logs, hits, history, tried: tried.size, noFabricatedShafts: true,
      blockChangedHits, becameAirHits, unchangedHits, shaftsGained, failureKind, failureKinds, summary,
      barkSeen, sawdustSeen, treeOutcomes });
  }
  return ok({ shafts, target, logs, hits, history });
}

/*
 * gatherStoneAxeMaterials -- durability-aware atomic chain for Stone Axe
 * materials, reusing only verified primitives:
 *   0) >=1 Shaft (#280) from a natural trunk: ONE is enough, stop at 1;
 *   1) Pointy Stick (#22565) via craftPointedStick (craft confirmation);
 *   2) find stone #1 «Гладкий камень» (8->16->32 then explore 45-60); #1027
 *      «Грубый камень» only as a secondary verified target, no invented IDs;
 *   3) chisel stone holding the Pointy Stick until 1 loose stone #22566;
 *   4) craft Sharp Stone (#22567) from that loose stone;
 *   5) with Sharp Stone: gather Shafts to targetShafts (8) through the verified
 *      trunk path and chisel stones to targetStones (2).
 * Durability is read from mineflayer item data before/after every chisel
 * (ChiselItemWood 2 uses, ChiselItemStone 8 uses); a broken tool is re-crafted
 * from a spare Shaft/loose stone, else tool_broken_no_spare. Every loop is
 * bounded (maxSteps/maxCrafts). Honest failures: no_shaft, craft_not_confirmed,
 * no_stone, no_loose_stone, tool_broken_no_spare. Vanilla cobblestone #4 is NOT
 * the Stone Axe ingredient (#22566 is) and is only logged if it appears.
 */
async function gatherStoneAxeMaterials(bot, deps) {
  const o = deps || {};
  const staleStart = checkStale(o, 'gatherStoneAxeMaterials'); if (staleStart) return staleStart;
  const logLine = (line) => {
    const sink = typeof o.log === 'function' ? o.log : (o.skillDeps && typeof o.skillDeps.log === 'function' ? o.skillDeps.log : null);
    if (sink) sink(line);
  };
  const history = [];
  const collectShafts = typeof o.collectShafts === 'function' ? o.collectShafts : collectShaftsFromLog;
  const makeStick = typeof o.craftPointedStick === 'function' ? o.craftPointedStick : craftPointedStick;
  const makeStone = typeof o.craftPointedStone === 'function' ? o.craftPointedStone : craftPointedStone;
  const chiselAction = typeof o.chiselAction === 'function' ? o.chiselAction : null; // tests only; default = sustained hold
  const bounds = (value, fallback) => {
    const n = Number(value == null ? fallback : value);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
  };
  const maxSteps = bounds(o.maxSteps, 32);
  const maxCrafts = bounds(o.maxCrafts, 8);
  const targetShafts = bounds(o.targetShafts, 8);
  const targetStones = bounds(o.targetStones, 2);
  const stonesPerBlock = bounds(o.stonesPerBlock, 4); // user-verified: ~4 stones from one stone block
  const noProgressRaw = Number(o.noProgressMs == null ? 10000 : o.noProgressMs);
  const noProgressMs = Number.isFinite(noProgressRaw) && noProgressRaw >= 0 ? noProgressRaw : 10000;
  const sleepFn = getSleep(o);
  let steps = 0;
  let crafts = 0;
  let previousChisel = null; // { pointKey, stage, usesAfter }

  const craftFor = async (toolId) => {
    if (crafts >= maxCrafts) return fail('tool_broken_no_spare', { toolId, reason: 'maxCrafts', crafts, maxCrafts, history });
    const sourceId = toolId === POINTED_STICK_ID ? STICK_ID : STONES_ID;
    if (itemCount(bot, sourceId) < 1) return fail('tool_broken_no_spare', { toolId, sourceId, spare: 0, history });
    // Sharp Stone recipe: only verified loose-rock metadata (#22566 0-2 or
    // whiteStone #22613 0). Unverified metadata means the recipe will not match.
    if (toolId === POINTED_STONE_ID) {
      const rocks = inventoryItems(bot).filter((it) => it && (Number(it.type) === STONES_ID || Number(it.type) === WHITE_STONE_ID));
      if (rocks.length) {
        const observed = rocks.map((it) => `${Number(it.type)}:${Number(it.metadata == null ? 0 : it.metadata)}`);
        if (!rocks.some(verifiedLooseStone)) {
          return fail('loose_stone_metadata_unverified', {
            observed, verifiedMetadata: { [STONES_ID]: [0, 1, 2], [WHITE_STONE_ID]: [0] },
            attemptedRecipe: false, history,
          });
        }
      }
    }
    let craft = toolId === POINTED_STICK_ID ? await makeStick(bot, o) : await makeStone(bot, o);
    crafts++;
    if (craft && craft.ok === false && craft.reason === 'window_busy') {
      // Brief retry once for transient window_busy before giving up
      try { await new Promise((r) => (o.setTimeout || setTimeout)(r, Number(o.windowBusyWaitMs == null ? 250 : o.windowBusyWaitMs))); } catch (_) {}
      craft = toolId === POINTED_STICK_ID ? await makeStick(bot, o) : await makeStone(bot, o);
      crafts++;
    }
    if (!craft || craft.ok === false) {
      return fail('craft_not_confirmed', {
        toolId,
        craft: craft || null,
        reasonDetail: craft && craft.reason ? craft.reason : null,
        history,
      });
    }
    const usesLeft = toolUsesLeft(bot, toolId);
    logLine(`gatherStoneAxeMaterials recraft: tool=${toolId} source=${sourceId} usesLeft=${usesLeft == null ? '?' : usesLeft}`);
    history.push({ type: 'recraft', toolId, sourceId, usesLeft, craft });
    if (!usesLeft) return fail('tool_broken_no_spare', { toolId, sourceId, spare: itemCount(bot, sourceId), reason: 'craft_did_not_yield_usable_tool', history });
    return ok({ toolId, usesLeft, recrafted: true, craft });
  };

  const ensureTool = async (toolId) => {
    const usesLeft = toolUsesLeft(bot, toolId);
    if (usesLeft > 0) {
      const equipped = await equipItem(bot, toolId, o);
      if (!equipped.ok) return equipped;
      logLine(`gatherStoneAxeMaterials tool: id=${toolId} usesLeft=${usesLeft}`);
      return ok({ toolId, usesLeft });
    }
    const crafted = await craftFor(toolId);
    if (!crafted.ok) return crafted;
    const equipped = await equipItem(bot, toolId, o);
    if (!equipped.ok) return equipped;
    return crafted;
  };

  // One sustained hold on the SAME stone point (no digBlockFull break). The
  // observer tracks block type:metadata and loose-stone count: metadata 0->2->
  // 4->6->8 ejects stones, 12 = gravel, 15 = finish (RoughStoneBlock.java:73-107).
  const chiselHold = async (point, toolId, lootIds) => {
    const wanted = normalizeIds(lootIds, [STONES_ID]);
    const blockBefore = typeof bot.blockAt === 'function' ? bot.blockAt(point) : null;
    const stageBefore = blockBefore ? `${Number(blockBefore.type)}:${Number(blockBefore.metadata == null ? 0 : blockBefore.metadata)}` : 'none';
    const stonesBefore = itemCount(bot, STONES_ID);
    const usesLeftBefore = toolUsesLeft(bot, toolId);
    // Target must be within reach BEFORE holding; navigate or fail honestly.
    const reach = reachXZ(bot, point);
    if (reach > Number(skillBlocks.MAX_REACH || 4.5)) {
      // Arrival-checked navigation (ensureWithinReach re-checks reachXZ after goTo).
      const within = await ensureWithinReach(bot, point, o);
      if (!within.ok) {
        const nav = within.data || {};
        const navInner = nav.nav || null;
        const compactNav = {
          reason: within.reason || null,
          navReason: navInner ? navInner.reason || null : null,
          reach: nav.reach == null ? null : Number(nav.reach),
          maxReach: nav.maxReach == null ? null : Number(nav.maxReach),
          point: nav.point || null,
        };
        const blockInfo = blockBefore ? `${Number(blockBefore.type)}:${Number(blockBefore.metadata == null ? 0 : blockBefore.metadata)}` : 'none';
        logLine(`gatherStoneAxeMaterials out_of_reach: point=${pointKey(point)} block=${blockInfo} reachXZ=${reach.toFixed(1)} cause=${within.reason || '?'} navReason=${compactNav.navReason || '-'} nav=${JSON.stringify(compactNav)}`);
        return fail('out_of_reach', { point: pointKey(point), reachXZ: reach, cause: within.reason || null, navReason: compactNav.navReason, within: nav, history });
      }
    }
    // Only convertible stone (#1 smooth / #1027 rough), never a chewed log or other block.
    if (![SMOOTH_STONE_ID, ROUGH_STONE_ID].includes(Number(blockBefore && blockBefore.type))) {
      return fail('stone_not_convertible', {
        point: pointKey(point),
        block: blockBefore ? `${Number(blockBefore.type)}:${Number(blockBefore.metadata == null ? 0 : blockBefore.metadata)}` : 'none',
        convertibleIds: [SMOOTH_STONE_ID, ROUGH_STONE_ID], history,
      });
    }
    let lastStage = stageBefore;
    let lastChangeMs = 0;
    let gravelSeen = false;
    let stopReason = null;
    // Bounded probe: an unchanged stone block must not burn a whole tool.
    // The user's stone chisel needs a LONG hold, so the default is 20 s.
    const probeRaw = Number(o.stoneProbeMs == null ? 20000 : o.stoneProbeMs);
    const stoneProbeMs = Number.isFinite(probeRaw) && probeRaw >= 0 ? probeRaw : 20000;
    const probePollsRaw = Number(o.stoneProbePolls == null ? 2 : o.stoneProbePolls);
    const stoneProbePolls = Number.isFinite(probePollsRaw) && probePollsRaw >= 1 ? Math.floor(probePollsRaw) : 2;
    let pollsWithoutChange = 0;
    const holdFn = typeof o.digBlockHold === 'function' ? o.digBlockHold : skillBlocks.digBlockHold;
    if (typeof holdFn !== 'function') return fail('no_dig');
    let hold;
    try {
      hold = await Promise.resolve(holdFn(bot, point, Object.assign({ finish: true, holdMs: 120000 }, o.digDeps, {
        setTimeout: o.setTimeout,
        face: skillBlocks.faceToward(point, bot.entity && bot.entity.position),
        observe: (snapshot) => {
          try {
            const heldMs = snapshot && snapshot.heldMs != null ? Number(snapshot.heldMs) : 0;
            const nowBlock = typeof bot.blockAt === 'function' ? bot.blockAt(point) : null;
            const stage = nowBlock ? `${Number(nowBlock.type)}:${Number(nowBlock.metadata == null ? 0 : nowBlock.metadata)}` : 'none';
            const stonesNow = itemCount(bot, STONES_ID);
            if (stage !== lastStage) {
              logLine(`gatherStoneAxeMaterials stage: block=${lastStage}->${stage} heldMs=${heldMs} stones=${stonesNow}`);
              lastStage = stage; lastChangeMs = heldMs; pollsWithoutChange = 0;
              const meta = nowBlock ? Number(nowBlock.metadata == null ? 0 : nowBlock.metadata) : 0;
              if ((nowBlock && Number(nowBlock.type) === GRAVEL_BLOCK_ID) || meta >= 12) {
                gravelSeen = true;
                logLine(`gatherStoneAxeMaterials gravel: block=${stage} heldMs=${heldMs}`);
              }
            } else {
              pollsWithoutChange++;
            }
            if (stonesNow >= targetStones || stonesNow - stonesBefore >= stonesPerBlock) { stopReason = 'target'; return true; }
            if (!nowBlock || Number(nowBlock.type) === 0) { stopReason = 'exhausted'; return true; }
            if (Number(nowBlock.metadata == null ? 0 : nowBlock.metadata) >= 15) { stopReason = 'exhausted'; return true; }
            // No type/metadata change after a bounded probe: release and move
            // to another stone block instead of holding until the tool breaks.
            if (pollsWithoutChange >= stoneProbePolls && heldMs - lastChangeMs >= stoneProbeMs) { stopReason = 'stone_no_conversion'; return true; }
            return false;
          } catch (_) { return false; }
        },
      })));
    } catch (err) { hold = fail('dig_failed', { message: err && err.message }); }
    if (!hold || hold.ok === false) return hold || fail('dig_failed');
    const holdData = hold.data || {};
    if (!stopReason) stopReason = holdData.stoppedBy === 'timeout' ? 'timeout' : (holdData.stoppedBy || 'ended');
    // Loot after metadata changes: bounded retries, then fallback.
    let lootError = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const lootAttempt = await collectLoosePickup(bot, o, wanted, Number(o.lootRadius == null ? 4 : o.lootRadius), point);
      if (!lootAttempt.ok) {
        if (lootAttempt.reason === 'stale_life' || lootAttempt.reason === 'cancelled') return lootAttempt;
        lootError = { attempt, reason: lootAttempt.reason };
        logLine(`gatherStoneAxeMaterials loot: attempt=${attempt} error=${lootAttempt.reason}`);
        continue;
      }
      break;
    }
    await collectLootOnce(bot, o, Number(o.lootRadius == null ? 4 : o.lootRadius), point);
    // Short settle: local _updateBlock can mask the server state.
    await sleepFn(Number(o.chiselConfirmMs == null ? 250 : o.chiselConfirmMs));
    const blockAfter = typeof bot.blockAt === 'function' ? bot.blockAt(point) : null;
    const stageAfter = blockAfter ? `${Number(blockAfter.type)}:${Number(blockAfter.metadata == null ? 0 : blockAfter.metadata)}` : 'none';
    const stonesAfter = itemCount(bot, STONES_ID);
    if (stageAfter === stageBefore && stonesAfter === stonesBefore) {
      const holdStatuses = Array.isArray(holdData.statuses) ? holdData.statuses.slice() : [];
      const data = {
        point: pointKey(point),
        blockBefore: stageBefore, blockAfter: stageAfter,
        reachXZ: reachXZ(bot, point),
        toolId,
        usesBefore: usesLeftBefore,
        usesAfter: toolUsesLeft(bot, toolId),
        hold: {
          ok: hold.ok !== false,
          heldMs: holdData.heldMs == null ? null : Number(holdData.heldMs),
          stoppedBy: holdData.stoppedBy || null,
          terminalStatus: holdData.terminalStatus == null ? null : Number(holdData.terminalStatus),
          statuses: holdStatuses,
          reason: hold.ok === false ? hold.reason || null : null,
        },
        stonesBefore, stonesAfter,
        probe: { stoneProbeMs, stoneProbePolls, pollsWithoutChange },
        stopReason, history, bounded: true,
      };
      logLine(`gatherStoneAxeMaterials stone_no_conversion: point=${data.point} block=${stageBefore}->${stageAfter} reachXZ=${Number(data.reachXZ).toFixed(1)} tool=${toolId} uses=${data.usesBefore}->${data.usesAfter == null ? '?' : data.usesAfter} heldMs=${data.hold.heldMs == null ? '?' : data.hold.heldMs} stoppedBy=${data.hold.stoppedBy || '?'} statuses=[${holdStatuses.join(',')}] dig=${data.hold.ok ? 'ok' : (data.hold.reason || 'fail')}`);
      return fail('stone_no_conversion', Object.assign({ failureKind: 'chisel_no_progress' }, data));
    }
    return ok({ stageBefore, stageAfter, stonesBefore, stonesAfter, stopReason, gravelSeen,
      heldMs: holdData.heldMs == null ? null : Number(holdData.heldMs),
      stoppedBy: holdData.stoppedBy || null,
      terminalStatus: holdData.terminalStatus == null ? null : Number(holdData.terminalStatus),
      statuses: Array.isArray(holdData.statuses) ? holdData.statuses.slice() : [], lootError, hold });
  };

  // Sharp Stone (#22567, 8 uses) is the better chisel once present; Pointy
  // Stick (2 uses) is the fallback. Never use a tool with 0 uses.
  const chooseTool = async () => {
    if (toolUsesLeft(bot, POINTED_STONE_ID) > 0) return ok({ toolId: POINTED_STONE_ID, preferred: true });
    if (hasItem(bot, POINTED_STONE_ID) || itemCount(bot, STONES_ID) >= 1) {
      const renewed = await ensureTool(POINTED_STONE_ID); // re-craft from a loose stone
      if (renewed.ok) return ok({ toolId: POINTED_STONE_ID, preferred: true, renewed: true });
    }
    if (toolUsesLeft(bot, POINTED_STICK_ID) > 0) return ok({ toolId: POINTED_STICK_ID, preferred: false });
    const renewedStick = await ensureTool(POINTED_STICK_ID); // spare Shaft
    if (renewedStick.ok) return ok({ toolId: POINTED_STICK_ID, preferred: false, renewed: true });
    return fail('tool_broken_no_spare', {
      sharpUses: toolUsesLeft(bot, POINTED_STONE_ID), pointyUses: toolUsesLeft(bot, POINTED_STICK_ID),
      spareStones: itemCount(bot, STONES_ID), spareShafts: itemCount(bot, STICK_ID), history,
    });
  };

  const chisel = async (point, lootIds) => {
    if (steps >= maxSteps) return fail('maxSteps', { steps, maxSteps, history, bounded: true });
    const pointKeyNow = pointKey(point);
    const blockNow = typeof bot.blockAt === 'function' ? bot.blockAt(point) : null;
    const stageNow = blockNow ? `${Number(blockNow.type)}:${Number(blockNow.metadata == null ? 0 : blockNow.metadata)}` : 'none';
    // Same point and still the same stage since the previous HOLD: never dig
    // again (short holds reset server progress) -> honest chisel_no_progress.
    if (!chiselAction && previousChisel && previousChisel.pointKey === pointKeyNow && previousChisel.stage === stageNow) {
      return fail('chisel_no_progress', { point: pointKeyNow, stage: stageNow, previous: previousChisel, history, bounded: true });
    }
    const chosen = await chooseTool();
    if (!chosen.ok) return chosen;
    const toolId = chosen.data.toolId;
    const usesBefore = toolUsesLeft(bot, toolId);
    if (usesBefore == null || usesBefore < 1) return fail('tool_broken_no_spare', { toolId, usesBefore, history }); // never 0 uses
    logLine(`gatherStoneAxeMaterials toolChoice: tool=${toolId} preferred=${chosen.data.preferred} usesLeft=${usesBefore}`);
    const stale = checkStale(o, 'gatherStoneAxeMaterialsChisel'); if (stale) return stale;
    const action = chiselAction
      ? await chiselAction(bot, point, toolId, normalizeIds(lootIds, [STONES_ID]), o)
      : await chiselHold(point, toolId, lootIds);
    steps++;
    const usesAfter = toolUsesLeft(bot, toolId);
    logLine(`gatherStoneAxeMaterials chisel: tool=${toolId} uses=${usesBefore}->${usesAfter == null ? '?' : usesAfter} step=${steps}`);
    history.push({ type: 'chisel', toolId, usesBefore, usesAfter, action });
    if (!action || action.ok === false) return action || fail('dig_failed');
    if (!chiselAction) {
      const blockAfter = typeof bot.blockAt === 'function' ? bot.blockAt(point) : null;
      const stageAfter = blockAfter ? `${Number(blockAfter.type)}:${Number(blockAfter.metadata == null ? 0 : blockAfter.metadata)}` : 'none';
      previousChisel = { pointKey: pointKeyNow, stage: stageAfter, usesAfter };
    }
    return ok({ toolId, usesBefore, usesAfter, action });
  };

  const stoneTried = new Set();
  // Anchor for local stone search: the tree/Shaft point when known, else the
  // bot position at chain start. The search must not wander away from a
  // stone-rich area just because the nearest scanned hit is unreachable.
  const chainStartPos = bot.entity && bot.entity.position ? { x: Math.floor(bot.entity.position.x), y: Math.floor(bot.entity.position.y), z: Math.floor(bot.entity.position.z) } : null;
  let woodAnchor = chainStartPos;
  const maxStoneTargetsRaw = Number(o.maxStoneTargets == null ? 3 : o.maxStoneTargets);
  const maxStoneTargets = Number.isFinite(maxStoneTargetsRaw) && maxStoneTargetsRaw >= 1 ? Math.floor(maxStoneTargetsRaw) : 3;
  let stoneTargetsTried = 0;
  const maxUnreachableRaw = Number(o.maxUnreachableTargets == null ? 8 : o.maxUnreachableTargets);
  const maxUnreachableTargets = Number.isFinite(maxUnreachableRaw) && maxUnreachableRaw >= 1 ? Math.floor(maxUnreachableRaw) : 8;
  let unreachableTried = 0;
  const stoneLogged = new Set();
  let stoneFallbackLogged = false;
  const findStone = async () => {
    // #1027 Rough Stone is the source-verified convertBlock target. Fallback to
    // #1 Smooth Stone is disabled in this chain (EMI-only suggestion, no verified
    // conversion) — do not use it as a loose-rock source.
    const primary = normalizeIds(o.stoneIds, [ROUGH_STONE_ID]);
    const secondary = normalizeIds(o.secondaryStoneIds, []);
    for (const ids of [primary, secondary]) {
      if (!ids.length) continue;
      if (ids === secondary && !stoneFallbackLogged) {
        stoneFallbackLogged = true;
        logLine('gatherStoneAxeMaterials stone search: fallback to #1 (disabled; no verified conversion)');
      }
      const found = await searchResource(bot, Object.assign({}, o, {
        exploreForWood: true,
        maxLegs: o.maxLegs == null ? 8 : o.maxLegs,
      }), ids, {
        dyMin: Number(o.stoneDyMin == null ? -2 : o.stoneDyMin),
        dyMax: Number(o.stoneDyMax == null ? 4 : o.stoneDyMax),
        filter: (block, point) => !stoneTried.has(pointKey(point)),
      }, { explore: true });
      if (found.ok) {
        const targetPoint = posFloorVec3(found.data.point || found.data.block.position);
        const targetKey = pointKey(targetPoint);
        if (!stoneLogged.has(targetKey)) { // log each target once
          stoneLogged.add(targetKey);
          logLine(`gatherStoneAxeMaterials stone target: point=${targetKey} ids=${ids.join(',')}`);
        }
        return ok({ point: targetPoint, block: found.data.block, ids });
      }
      if (found.reason === 'stale_life' || found.reason === 'cancelled') return found;
    }
    return fail('no_stone', { searchedIds: primary.concat(secondary), noInventedIds: true });
  };
  // A stone that did not convert is never held again: move to another block.
  const abandonStone = async (point) => {
    stoneTried.add(pointKey(point));
    const nextStone = await findStone();
    return nextStone.ok ? nextStone : nextStone;
  };

  // Local scan around the anchor BEFORE outward exploration: radius 8/16/32,
  // #1027 first then #1. If a stone is there but not in reach, navigate back to
  // the anchor area with arrival-checked goToWithTimeout.
  const findLocalStone = async (anchor) => {
    if (!anchor) return fail('no_anchor');
    for (const ids of [[ROUGH_STONE_ID], [SMOOTH_STONE_ID]]) {
      for (const radius of [8, 16, 32]) {
        const found = findNearestBlock(bot, ids, radius, {
          center: anchor,
          dyMin: Number(o.stoneDyMin == null ? -2 : o.stoneDyMin),
          dyMax: Number(o.stoneDyMax == null ? 4 : o.stoneDyMax),
          filter: (block, point) => !stoneTried.has(pointKey(point)),
        }, o);
        if (!found.ok) continue;
        const localBlock = found.data.block;
        if (!ids.map(Number).includes(Number(localBlock && localBlock.type))) continue; // real ids only
        const point = posFloorVec3(found.data.point || found.data.block.position);
        const reach = reachXZ(bot, point);
        let nav = null;
        if (reach > Number(skillBlocks.MAX_REACH || 4.5)) {
          const goTo = typeof o.goToWithTimeout === 'function'
            ? o.goToWithTimeout
            : (skillMovement.goToWithTimeout
              ? (p, ms, extra) => skillMovement.goToWithTimeout(bot, p, ms, Object.assign({}, o.skillDeps || {}, extra || {}))
              : null);
          if (!goTo) continue;
          nav = await Promise.resolve(goTo(point, Number(o.anchorNavTimeoutMs == null ? 15000 : o.anchorNavTimeoutMs), { key: 'anchor_stone', lifeEpoch: o.lifeEpoch }));
          if (!nav || nav.ok === false) continue; // try the next radius/type
        }
        const reachAfter = reachXZ(bot, point);
        if (reachAfter > Number(skillBlocks.MAX_REACH || 4.5)) continue;
        logLine(`gatherStoneAxeMaterials anchor stone: point=${pointKey(point)} ids=${ids.join(',')} radius=${radius} reachXZ=${reachAfter.toFixed(1)} navigated=${!!nav}`);
        return ok({ point, block: found.data.block, ids, fromAnchor: true });
      }
    }
    return fail('no_anchor_stone', { anchor: pointKey(anchor), tried: Array.from(stoneTried) });
  };

  // Phase 0: ONE Shaft is enough to start (stop at 1, never wait for a second).
  if (itemCount(bot, STICK_ID) < 1) {
    const shafts = await collectShafts(bot, Object.assign({}, o, { shaftsTarget: 1 }));
    if (!shafts || shafts.ok === false || itemCount(bot, STICK_ID) < 1) return fail('no_shaft', { shafts: shafts || null });
    // Remember the last Shaft/tree point as the local-search anchor when given.
    const sd = shafts.data || {};
    const lastHistory = Array.isArray(sd.history) && sd.history.length ? sd.history[sd.history.length - 1] : null;
    const anchorPoint = sd.point || (lastHistory && lastHistory.point) || null;
    if (anchorPoint) woodAnchor = anchorPoint;
  }
  logLine(`gatherStoneAxeMaterials shaft: count=${itemCount(bot, STICK_ID)} (one is enough)`);

  // Phase 1: Pointy Stick (craft confirmation required).
  const stick = await ensureTool(POINTED_STICK_ID);
  if (!stick.ok) return stick;

  // Phase 2: find a stone block and chisel ONE loose stone with the Pointy Stick.
  // The anchor local scan matters only when the bot actually drifted away
  // (anchorMinDist, default 8); otherwise the normal search covers the area.
  const anchorDist = woodAnchor && bot.entity && bot.entity.position
    ? Math.hypot(Number(bot.entity.position.x) - Number(woodAnchor.x), Number(bot.entity.position.z) - Number(woodAnchor.z))
    : 0;
  const anchorScan = !!woodAnchor && anchorDist > Number(o.anchorMinDist == null ? 8 : o.anchorMinDist);
  const localStone = anchorScan ? await findLocalStone(woodAnchor) : fail('near_anchor', { anchorDist });
  const stone = localStone.ok ? localStone : await findStone();
  if (!stone.ok) return stone;
  let stonePoint = stone.data.point;
  while (itemCount(bot, STONES_ID) < 1 && steps < maxSteps) {
    const current = typeof bot.blockAt === 'function' ? bot.blockAt(stonePoint) : null;
    if (!current || Number(current.type) === 0) {
      const nextStone = await findStone(); if (!nextStone.ok) return nextStone;
      stonePoint = nextStone.data.point;
    }
    const chiseled = await chisel(stonePoint, [STONES_ID]);
    if (!chiseled.ok) {
      if (chiseled.reason === 'out_of_reach') {
        // Unreachable is NOT fatal: record, keep exploring (searchResource has
        // bounded legs/time) and only fail when the exploration budget is out.
        unreachableTried++;
        if (unreachableTried >= maxUnreachableTargets) return chiseled;
        const nextStone = await abandonStone(stonePoint);
        if (!nextStone.ok) return (nextStone.reason === 'stale_life' || nextStone.reason === 'cancelled') ? nextStone : chiseled;
        stonePoint = nextStone.data.point;
        continue;
      }
      if (chiseled.reason === 'stone_no_conversion') {
        stoneTargetsTried++;
        if (stoneTargetsTried >= maxStoneTargets) {
          // Every bounded target was tried: honest summary instead of spam.
          return fail('stone_no_conversion', {
            bounded: true, maxStoneTargets, tried: Array.from(stoneTried),
            lastReason: chiseled.reason || null, last: chiseled.data || null, history,
          });
        }
        const nextStone = await abandonStone(stonePoint);
        if (!nextStone.ok) return (nextStone.reason === 'stale_life' || nextStone.reason === 'cancelled') ? nextStone : chiseled; // keep the honest diagnostics
        stonePoint = nextStone.data.point;
        continue;
      }
      return chiseled;
    }
  }
  if (itemCount(bot, STONES_ID) < 1) return fail('no_loose_stone', { looseStones: itemCount(bot, STONES_ID), required: 1, history });

  // Phase 3: Sharp Stone (#22567) from that loose stone.
  const sharp = await ensureTool(POINTED_STONE_ID);
  if (!sharp.ok) return sharp;

  // Phase 4a: gather Shafts to target through the verified trunk path.
  let shaftFailure = null;
  let shaftRuns = 0;
  while (itemCount(bot, STICK_ID) < targetShafts && steps < maxSteps && shaftRuns < maxSteps) {
    shaftRuns++;
    const got = await collectShafts(bot, Object.assign({}, o, { shaftsTarget: targetShafts }));
    if (!got || got.ok === false) {
      if (got && (got.reason === 'stale_life' || got.reason === 'cancelled')) return got;
      shaftFailure = got || null;
      break;
    }
    steps++;
  }

  // Phase 4b: chisel stones with the Sharp Stone (durability-aware).
  let stoneSearches = 0;
  while (itemCount(bot, STONES_ID) < targetStones && steps < maxSteps) {
    const current = typeof bot.blockAt === 'function' ? bot.blockAt(stonePoint) : null;
    if (!current || Number(current.type) === 0) {
      if (stoneSearches >= maxSteps) break;
      stoneSearches++;
      const nextStone = await findStone(); if (!nextStone.ok) return nextStone;
      stonePoint = nextStone.data.point;
    }
    const chiseled = await chisel(stonePoint, [STONES_ID]);
    if (!chiseled.ok) {
      if (chiseled.reason === 'out_of_reach') {
        // Unreachable is NOT fatal: record, keep exploring (searchResource has
        // bounded legs/time) and only fail when the exploration budget is out.
        unreachableTried++;
        if (unreachableTried >= maxUnreachableTargets) return chiseled;
        const nextStone = await abandonStone(stonePoint);
        if (!nextStone.ok) return (nextStone.reason === 'stale_life' || nextStone.reason === 'cancelled') ? nextStone : chiseled;
        stonePoint = nextStone.data.point;
        continue;
      }
      if (chiseled.reason === 'stone_no_conversion') {
        stoneTargetsTried++;
        if (stoneTargetsTried >= maxStoneTargets) {
          // Every bounded target was tried: honest summary instead of spam.
          return fail('stone_no_conversion', {
            bounded: true, maxStoneTargets, tried: Array.from(stoneTried),
            lastReason: chiseled.reason || null, last: chiseled.data || null, history,
          });
        }
        const nextStone = await abandonStone(stonePoint);
        if (!nextStone.ok) return (nextStone.reason === 'stale_life' || nextStone.reason === 'cancelled') ? nextStone : chiseled; // keep the honest diagnostics
        stonePoint = nextStone.data.point;
        continue;
      }
      return chiseled;
    }
  }

  // Vanilla cobblestone is not the verified Stone Axe ingredient.
  if (itemCount(bot, COBBLESTONE_ID) > 0) {
    logLine(`gatherStoneAxeMaterials: vanilla cobblestone #${COBBLESTONE_ID} observed; Stone Axe ingredient is loose rock #${STONES_ID}`);
  }

  const shafts = itemCount(bot, STICK_ID);
  const stones = itemCount(bot, STONES_ID);
  if (shafts < targetShafts) return fail('no_shaft', { shafts, targetShafts, search: shaftFailure, steps, crafts, history, bounded: true });
  if (stones < targetStones) return fail('no_loose_stone', { stones, targetStones, steps, crafts, history, bounded: true });
  return ok({
    shafts, stones, targetShafts, targetStones, steps, crafts,
    pointyStickUses: toolUsesLeft(bot, POINTED_STICK_ID),
    sharpStoneUses: toolUsesLeft(bot, POINTED_STONE_ID),
    history, noFabricatedTotals: true,
  });
}

async function digSafeDirtOnce(bot, deps) {
  const o = deps || {};
  const staleStart = checkStale(o, 'digSafeDirtOnce'); if (staleStart) return staleStart;
  const primitive = findPrimitive(bot, o);
  if (o.requirePrimitive == null ? true : !!o.requirePrimitive) {
    if (!primitive) return fail('no_primitive_tool', { knownPrimitives: KNOWN_PRIMITIVES, packetsSent: false });
  }
  const safeIds = normalizeIds(o.safeDigIds, SAFE_DIG_IDS).filter((id) => SAFE_DIG_IDS.includes(id));
  const found = findSafeDigBlock(bot, o, safeIds, Number(o.digRadius == null ? 4 : o.digRadius),
    { dyMin: Number(o.digDyMin == null ? -1 : o.digDyMin), dyMax: Number(o.digDyMax == null ? 1 : o.digDyMax) });
  if (!found.ok) return found;
  const point = found.data.point || found.data.block.position;
  const clean = requireCleanThreats(bot, o, { center: bot.entity && bot.entity.position, radius: Number(o.threatRadius == null ? 8 : o.threatRadius) });
  if (!clean.ok) return clean;
  const free = hasFreeSlots(bot, o, 1); if (!free.ok) return free;
  if (primitive) { const eq = await equipItem(bot, primitive.id, o); if (!eq.ok) return eq; }
  const cleanBeforeDig = requireCleanThreats(bot, o, { center: bot.entity && bot.entity.position, radius: Number(o.threatRadius == null ? 8 : o.threatRadius) }); if (!cleanBeforeDig.ok) return cleanBeforeDig;

  const stonesBefore = itemCount(bot, STONES_ID);
  const reach = await ensureWithinReach(bot, point, o); if (!reach.ok) return reach; // C: before digBlock
  const staleBeforeDig = checkStale(o, 'digSafeDirtOnceDig'); if (staleBeforeDig) return staleBeforeDig;
  const dig = await digBlock(bot, point, o); if (!dig.ok) return dig;
  const loot = await collectLootOnce(bot, o, Number(o.lootRadius == null ? 4 : o.lootRadius), point);
  const stonesAfter = itemCount(bot, STONES_ID);
  return ok({ point, block: found.data.block, stonesBefore, stonesAfter, stonesGained: stonesAfter - stonesBefore,
    primitiveToolId: primitive ? primitive.id : null, safeDigIds: safeIds,
    excludedFarmlandIds: FARMLAND_IDS, excludedWaterIds: WATER_IDS, excludedCropIds: CROP_IDS,
    holdingPointedStickRequired: true, hypothesis: 'dropStonesWithPointedStick_unverified', loot });
}

async function collectLoosePickup(bot, deps, ids, radius, center) {
  const o = deps || {};
  const forage = o.forage || skillForage;
  const wantedIds = normalizeIds(ids, LOOSE_PICKUP_IDS);
  const lootCenter = center || (bot.entity && bot.entity.position);
  const staleStart = checkStale(o, 'collectLoosePickup'); if (staleStart) return staleStart;
  if (!wantedIds.length) return ok({ collected: false, ids: wantedIds });
  try {
    const r = await Promise.resolve(forage.collectLootOnce(bot, Number(radius == null ? 4 : radius), Object.assign(
      {}, o.forageDeps, freshnessDeps(o), {
        center: lootCenter,
        key: o.lootKey || 'bootstrap_loose_pickup',
        onlyIds: wantedIds, ids: wantedIds, targetIds: wantedIds,
      },
    )));
    const staleResult = checkStale(o, 'collectLoosePickupResult'); if (staleResult) return staleResult;
    if (!r || !r.ok) {
      const data = (r && r.data) || {};
      if (r && (r.reason === 'stale_life' || r.reason === 'cancelled')) return r;
      if (data.stage) return fail(r.reason || 'collectLootOnce_failed', data); // inventory/pickup failures are not silently lost
      return ok({ collected: false, ids: wantedIds, reason: r && r.reason, result: r || null });
    }
    return ok(Object.assign({ collected: true, ids: wantedIds }, r.data || {}));
  } catch (err) { return fail('collectLootOnce_failed', { message: err && err.message, ids: wantedIds }); }
}

async function collectStonesAndDirt(bot, deps) {
  const o = deps || {};
  const staleStart = checkStale(o, 'collectStonesAndDirt'); if (staleStart) return staleStart;
  const maxSteps = clampInt(o.maxSteps == null ? 32 : o.maxSteps, 32);
  const requireTargets = o.requireTargets == null ? true : !!o.requireTargets;
  const history = [];
  let steps = 0;
  // Always re-equip known pointed stick when present; fallback handled by digSafeDirtOnce.
  if (hasItem(bot, POINTED_STICK_ID)) { const eq = await equipItem(bot, POINTED_STICK_ID, o); if (!eq.ok) return eq; }

  while (steps < maxSteps) {
    const before = targetsReached(bot, o);
    if (before.data.reached) return ok({ reached: true, steps, history, targets: before.data });
    steps++;
    // C: ensureWithinReach before digBlock (digSafeDirtOnce re-finds + re-checks; no-op if already in reach).
    const safeIds = normalizeIds(o.safeDigIds, SAFE_DIG_IDS).filter((id) => SAFE_DIG_IDS.includes(id));
    const preFound = findSafeDigBlock(bot, o, safeIds, Number(o.digRadius == null ? 4 : o.digRadius),
      { dyMin: Number(o.digDyMin == null ? -1 : o.digDyMin), dyMax: Number(o.digDyMax == null ? 1 : o.digDyMax) });
    if (preFound.ok) {
      const preReach = await ensureWithinReach(bot, preFound.data.point || preFound.data.block.position, o);
      if (!preReach.ok) { history.push(preReach); return preReach; } // honest out_of_reach/no_navigation
    }
    const dig = await digSafeDirtOnce(bot, o);
    history.push(dig);
    if (!dig.ok) {
      const after = targetsReached(bot, o);
      if (after.data.reached) return ok({ reached: true, steps, history, targets: after.data });
      break;
    }
    // no ID filter here: collectLootOnce picks any dropped EntityItem.
  }
  const after = targetsReached(bot, o);
  if (after.data.reached) return ok({ reached: true, steps, history, targets: after.data });
  if (!requireTargets) return ok({ reached: false, steps, history, targets: after.data, requireTargets: false });
  return fail('targets_not_reached', { steps, maxSteps, targets: after.data, history });
}

// ---------- night shelter ----------

function isSafeSpotCell(bot, point, o) {
  if (!bot || typeof bot.blockAt !== 'function') return false;
  const p = { x: Math.floor(point.x), y: Math.floor(point.y), z: Math.floor(point.z) };
  const feet = bot.blockAt(p);
  const head = bot.blockAt(add(p, 0, 1, 0));
  const below = bot.blockAt(add(p, 0, -1, 0));
  if (isWaterOrLava(feet && feet.type) || isWaterOrLava(head && head.type) || isWaterOrLava(below && below.type)) return false;
  if (isBlockedType(feet && feet.type, bot, o) || isBlockedType(head && head.type, bot, o) || isBlockedType(below && below.type, bot, o)) return false;
  if (FARMLAND_IDS.includes(Number(feet && feet.type)) || CROP_IDS.includes(Number(feet && feet.type))) return false;
  return true;
}

function findSafeSpot(bot, deps) {
  const o = deps || {};
  if (!bot || !bot.entity || !bot.entity.position) return fail('no_position');
  const explicit = o.safeSpot || o.safePoint;
  const center = explicit ? posFloor(explicit) : posFloor(bot.entity.position);
  const candidates = [center];
  const offsets = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
  for (const [dx,dz] of offsets) candidates.push(add(center, dx, 0, dz));
  for (const point of candidates) {
    if (!isSafeSpotCell(bot, point, o)) continue;
    const clean = requireCleanThreats(bot, o, { center: point, radius: Number(o.threatRadius == null ? 8 : o.threatRadius) });
    if (!clean.ok) continue;
    return ok({ point, scan: clean.data.scan });
  }
  return fail('no_safe_spot', { center });
}

function shelterPlan(origin, options) {
  const o = options || {};
  const p = posFloor(origin);
  const style = o.shelterStyle || o.style || '1x2x3-side';
  const forward = o.forward || [0, 1];
  const side = o.sideOffset || o.side || [1, 0];
  const slit = o.slitForGloom == null ? true : !!o.slitForGloom;
  if (style === '3-deep-pit' || style === 'pit' || o.pit === true) {
    const cells = [add(p, 0, -1, 0), add(p, 0, -2, 0), add(p, 0, -3, 0)];
    return { style: '3-deep-pit', cells, entrance: p, inside: cells[cells.length - 1],
      closeCells: [p], slitCells: [], slitForGloom: slit, hypothesis: 'shelterShape_1x2x3_side_or_3deepPit_unverified' };
  }
  const originSide = add(p, side[0], 0, side[1]);
  const cells = [];
  for (let i = 0; i < 3; i++) {
    const base = add(originSide, forward[0] * i, 0, forward[1] * i);
    cells.push(base, add(base, 0, 1, 0));
  }
  const entrance = cells[0];
  const eye = add(entrance, 0, 1, 0);
  const inside = add(entrance, forward[0] * 2, 0, forward[1] * 2);
  return {
    style: '1x2x3-side', cells, entrance, inside, outside: p,
    closeCells: slit ? [entrance] : [entrance, eye], slitCells: slit ? [eye] : [],
    slitForGloom: slit, hypothesis: 'shelterShape_1x2x3_side_or_3deepPit_unverified',
  };
}

function findClosingDirt(bot, ids) {
  const wanted = normalizeIds(ids, CLOSING_DIRT_IDS);
  const items = inventoryItems(bot);
  for (const id of wanted) { const found = items.find((it) => it && Number(it.type) === id); if (found) return { id, item: found }; }
  return null;
}

async function closePassageWithDirt(bot, cells, deps) {
  const o = deps || {};
  const staleStart = checkStale(o, 'closePassageWithDirt'); if (staleStart) return staleStart;
  const dirt = findClosingDirt(bot, o.closingDirtIds);
  if (!dirt) return fail('no_closing_dirt', { closingDirtIds: CLOSING_DIRT_IDS });
  const eq = await equipItem(bot, dirt.id, o); if (!eq.ok) return eq;
  const blocks = o.blocks || skillBlocks;
  const used = [];
  for (const cell of cells) {
    const p = posFloor(cell);
    const clean = requireCleanThreats(bot, o, { center: p }); if (!clean.ok) return clean;
    const staleBeforeUse = checkStale(o, 'closePassageWithDirtUse'); if (staleBeforeUse) return staleBeforeUse;
    try {
      const r = blocks.useBlock(bot, p, 1, { emptyHand: false, heldItemOverride: dirt.item });
      used.push(r);
      if (!r || r.ok === false) return fail(r && r.reason ? r.reason : 'useBlock_failed', r && r.data);
      // 0x0f cursor is 6 bytes through blocks.useBlock; no raw writes here.
    } catch (err) { return fail('useBlock_failed', { message: err && err.message }); }
  }
  return ok({ used, dirtId: dirt.id, closed: cells.map(posFloor) });
}

async function saveSafeInside(bot, inside, deps) {
  const o = deps || {};
  const point = posFloor(inside);
  const staleStart = checkStale(o, 'saveSafeInside'); if (staleStart) return staleStart;
  try { if (typeof o.saveSafePoint === 'function') await Promise.resolve(o.saveSafePoint(point)); }
  catch (err) { return fail('saveSafePoint_failed', { message: err && err.message }); }
  const staleAfterSave = checkStale(o, 'saveSafeInsideSaved'); if (staleAfterSave) return staleAfterSave;
  try { if (typeof o.setSafe === 'function') await Promise.resolve(o.setSafe(point)); }
  catch (err) { return fail('setSafe_failed', { message: err && err.message }); }
  const staleAfterSet = checkStale(o, 'saveSafeInsideSet'); if (staleAfterSet) return staleAfterSet;
  return ok({ safePoint: point, inside: true, savedViaCallback: typeof o.saveSafePoint === 'function', setSafeCalled: typeof o.setSafe === 'function' });
}

async function buildNightShelter(bot, deps) {
  const o = deps || {};
  const staleStart = checkStale(o, 'buildNightShelter'); if (staleStart) return staleStart;
  const spot = findSafeSpot(bot, o); if (!spot.ok) return spot;
  const plan = shelterPlan(spot.data.point, o);
  const blocks = o.blocks || skillBlocks;
  const dug = [];
  // scanThreats gate immediately before EVERY digging packet.
  for (const cell of plan.cells) {
    const staleBeforeCell = checkStale(o, 'buildNightShelterCell'); if (staleBeforeCell) return staleBeforeCell;
    const clean = requireCleanThreats(bot, o, { center: cell }); if (!clean.ok) return clean;
    const reach = await ensureWithinReach(bot, cell, o); if (!reach.ok) return reach; // C: before digBlock (cells)
    const staleBeforeDig = checkStale(o, 'buildNightShelterDig'); if (staleBeforeDig) return staleBeforeDig;
    const d = await digBlock(bot, cell, o); dug.push(d); if (!d.ok) return d;
  }
  const closed = await closePassageWithDirt(bot, plan.closeCells, o); if (!closed.ok) return closed;
  const saved = await saveSafeInside(bot, plan.inside, o); if (!saved.ok) return saved;
  return ok({ plan, dug, closed, saved, safePoint: saved.data.safePoint, setSafeCalled: saved.data.setSafeCalled });
}

async function digExitTwoBlocks(bot, entrance, deps) {
  const o = deps || {};
  const p = posFloor(entrance);
  const cells = [p, add(p, 0, 1, 0)];
  const dug = [];
  for (const cell of cells) {
    const staleBeforeCell = checkStale(o, 'digExitTwoBlocks'); if (staleBeforeCell) return staleBeforeCell;
    const clean = requireCleanThreats(bot, o, { center: cell }); if (!clean.ok) return clean;
    const d = await digBlock(bot, cell, o); dug.push(d); if (!d.ok) return d;
  }
  return ok({ dug, exitCells: cells, count: 2 });
}

async function waitForMorning(bot, deps) {
  const o = deps || {};
  if (!isNightForShelter(bot, Object.assign({}, o, { env: getEnv(o) })).data.night) return ok({ morning: true });
  if (typeof o.waitForMorning === 'function') {
    try { const r = await Promise.resolve(o.waitForMorning(bot)); return r && r.ok !== undefined ? r : ok({ morning: !!r }); }
    catch (err) { return fail('waitForMorning_failed', { message: err && err.message }); }
  }
  const sleep = getSleep(o); const now = getNow(o);
  const maxWaitMs = o.maxNightWaitMs == null ? 600000 : Number(o.maxNightWaitMs);
  const pollMs = Number(o.nightPollMs == null ? 1000 : o.nightPollMs);
  const start = now();
  while (isNightForShelter(bot, Object.assign({}, o, { env: getEnv(o) })).data.night) {
    if (maxWaitMs >= 0 && now() - start >= maxWaitMs) return fail('night_wait_timeout', { maxWaitMs });
    // no autoloot while night; caller must recheck !night before enabling.
    await sleep(pollMs);
  }
  return ok({ morning: true });
}

async function canLeaveShelterCheck(bot, deps) {
  const o = deps || {};
  if (typeof o.canLeaveShelter !== 'function' && o.canLeaveShelter == null) return fail('canLeaveShelter_unavailable');
  try {
    const value = typeof o.canLeaveShelter === 'function' ? await Promise.resolve(o.canLeaveShelter(bot)) : !!o.canLeaveShelter;
    return value ? ok({ canLeaveShelter: true }) : fail('cannot_leave_shelter', { canLeaveShelter: false });
  } catch (err) { return fail('canLeaveShelter_failed', { message: err && err.message }); }
}

async function setAutoloot(bot, value, deps) {
  const o = deps || {};
  try { if (typeof o.setAutoloot === 'function') await Promise.resolve(o.setAutoloot(value)); }
  catch (err) { return fail('setAutoloot_failed', { message: err && err.message }); }
  return ok({ autoloot: value, noNightAutoloot: true, noIdFilterAdded: true });
}

// ---------- main atomic bootstrap ----------

async function runBootstrap(bot, options, deps) {
  const o = options || {};
  const d = deps || o.deps || {};
  const schedulerEnv = getEnv(d);
  const inventoryScheduler = o.inventoryScheduler === true
    || o.useInventoryScheduler === true
    || o.inventoryScheduler == null && o.useInventoryScheduler == null && String(schedulerEnv.BOT_INVENTORY_SCHEDULER || '') === '1';
  if (inventoryScheduler) return runBootstrapInventoryDriven(bot, options, deps);
  try {
    if (!bot || !bot.inventory) return fail('no_inventory');
    const env = getEnv(d);
    // Explicit feature flag: the material chain is OFF by default until it is
    // live-tested. o.useMaterialChain wins over BOT_MATERIAL_CHAIN=1.
    const useMaterialChain = o.useMaterialChain != null
      ? !!o.useMaterialChain
      : String(env.BOT_MATERIAL_CHAIN || '') === '1';
    const materialChainFn = typeof o.materialChain === 'function' ? o.materialChain : gatherStoneAxeMaterials;
    // !start / runBootstrap: NO bare-hand LOG #17. Only verified log tools.
    const requirePrimitive = true; // verified tooling required
    const allowBareHandLog = false; // no-barehand propagation; cannot re-enable
    const logToolRequired = true;
    const baseDeps = Object.assign({}, d, o, { requirePrimitive, allowBareHandLog, logToolRequired });
    const checkFresh = (stage) => checkStale(baseDeps, stage);
    const initialCheck = checkFresh('runBootstrap'); if (initialCheck) return initialCheck;
    const initialPrimitive = findLogTool(bot, baseDeps).ok ? findLogTool(bot, baseDeps).data : null;

    const steps = [];
    let primitive = initialPrimitive ? { id: initialPrimitive.id, item: initialPrimitive.item } : null;

    // Verified Stage 1 order before breaking LOG #17:
    // 1) collect loose pickup for exact verified IDs; 2) sticks min2 (ensureLogTool
    //    collects Shaft #280 from a natural trunk #17/#212 if needed); 3) verified rocks; 4) verified
    //    AxeItem `findLogTool` / `ensureLogTool` (+ craftStoneAxe only if truly
    //    supported); 5) chop LOG #17 + loot; 6) POINTED_STICK + POINTED_STONE
    //    + stones/dirt + home/shelter/morning + autoloot. No unverified rock acquisition,
    //    no unverified tools, no bare-hand logs, no invented recipes.
    const loosePickup = await collectLoosePickup(bot, baseDeps, LOOSE_PICKUP_IDS, Number(o.loosePickupRadius == null ? 4 : o.loosePickupRadius), bot.entity && bot.entity.position);
    steps.push(loosePickup); if (!loosePickup.ok) return loosePickup;
    let fresh = checkFresh('loosePickup'); if (fresh) return fresh;

    if (useMaterialChain) {
      // Material chain replaces the old tool-acquisition block: no duplicate
      // ensureLogTool/chopUntilSticks/craftPointedStick. Honest failure wins.
      const materialChain = await materialChainFn(bot, baseDeps);
      steps.push(materialChain);
      if (!materialChain || materialChain.ok === false) return materialChain || fail('material_chain_failed');
      fresh = checkFresh('materialChain'); if (fresh) return fresh;
    } else {
      if (!hasItem(bot, POINTED_STICK_ID)) {
        const ensuredLogTool = await ensureLogTool(bot, baseDeps); steps.push(ensuredLogTool); if (!ensuredLogTool.ok) return ensuredLogTool;
        fresh = checkFresh('ensureLogTool'); if (fresh) return fresh;
      }

      if (!hasItem(bot, POINTED_STICK_ID)) {
        const chopped = await chopUntilSticks(bot, Object.assign({}, baseDeps, {
          requirePrimitive, allowBareHandLog, logToolRequired,
        }));
        steps.push(chopped); if (!chopped.ok) return chopped;
        fresh = checkFresh('chopUntilSticks'); if (fresh) return fresh;
      }
      if (!hasItem(bot, POINTED_STICK_ID)) {
        const crafted = await craftPointedStickTracked(bot, baseDeps); steps.push(crafted); if (!crafted.ok) return crafted; // craft confirmation
        fresh = checkFresh('craftPointedStick'); if (fresh) return fresh;
      }
    }
    primitive = findPrimitive(bot, baseDeps) || initialPrimitive;
    if (hasItem(bot, POINTED_STICK_ID)) { const eq = await equipItem(bot, POINTED_STICK_ID, baseDeps); if (!eq.ok) return eq; }
    else if (primitive) { const eq = await equipItem(bot, primitive.id, baseDeps); if (!eq.ok) return eq; }

    // Requirement 3: holding pointed stick preferred; dig ONLY grass #2 / dirt #3.
    const gathered = await collectStonesAndDirt(bot, Object.assign({}, baseDeps, { allowBareHandLog }));
    steps.push(gathered); if (!gathered.ok) return gathered;
    fresh = checkFresh('collectStonesAndDirt'); if (fresh) return fresh;

    // Requirement 4: verified 2x2 #22566 -> #22567 when craft confirmation is
    // available; verified blockers are honest, never unverified tools / unconditional axe.
    fresh = checkFresh('craftPointedStone'); if (fresh) return fresh;
    // The material chain may already have crafted the Sharp Stone: do not repeat it.
    const pointedStone = useMaterialChain && hasItem(bot, POINTED_STONE_ID)
      ? ok({ skipped: 'material_chain_already_crafted', id: POINTED_STONE_ID })
      : await craftPointedStoneTracked(bot, baseDeps);
    steps.push(pointedStone);
    if (!pointedStone.ok && !findPrimitive(bot, d)) return pointedStone; // conservative fallback
    // No false done: report confirmation only from actual verified inventory,
    // not merely from a craft helper return. Unconfirmed craft + no verified
    // known primitive returned failure above.
    const pointedStoneConfirmed = hasItem(bot, POINTED_STONE_ID);
    fresh = checkFresh('pointedStoneResult'); if (fresh) return fresh;

    // Requirement 5: night shelter. Hypothetical shapes/Gloom slit are options, not facts.
    const night = isNightForShelter(bot, Object.assign({}, o, { env })).data.night;
    let shelter = null; let morning = null; let exited = null;
    if (night) {
      // home/shelter/morning. no autoloot night; explicitly disable through caller.
      fresh = checkFresh('shelterStart'); if (fresh) return fresh;
      const noNightAutoloot = await setAutoloot(bot, false, d); steps.push(noNightAutoloot); if (!noNightAutoloot.ok) return noNightAutoloot;
      shelter = await buildNightShelter(bot, baseDeps); steps.push(shelter); if (!shelter.ok) return shelter; // shelter
      fresh = checkFresh('shelterBuilt'); if (fresh) return fresh;
      const morningResult = await waitForMorning(bot, baseDeps); steps.push(morningResult); if (!morningResult.ok) return morningResult; // morning
      morning = morningResult.data;
      // no setAutoloot(true) while night; re-check !night before morning actions.
      if (isNightForShelter(bot, Object.assign({}, o, { env })).data.night) return fail('still_night', { noAutolootNight: true });
      fresh = checkFresh('morning'); if (fresh) return fresh;
      exited = await digExitTwoBlocks(bot, shelter.data.plan.entrance, baseDeps); steps.push(exited); if (!exited.ok) return exited;
      const movement = d.movement || skillMovement;
      const goTo = d.goTo || ((point, opts) => movement.goTo(bot, point, Object.assign({}, d.skillDeps, opts)));
      fresh = checkFresh('morningExit'); if (fresh) return fresh;
      const moved = await Promise.resolve(goTo(shelter.data.plan.outside || shelter.data.plan.entrance, {}, {})); steps.push(moved && moved.ok !== undefined ? moved : ok({ result: moved }));
    }

    // Requirement 6: morning canLeaveShelter, autoloot, no toxic eating, no extra ID filter.
    fresh = checkFresh('morningAutoloot'); if (fresh) return fresh;
    const clean = requireCleanThreats(bot, d, { center: bot.entity && bot.entity.position }); if (!clean.ok) return clean;
    const canLeave = await canLeaveShelterCheck(bot, d); steps.push(canLeave); if (!canLeave.ok) return canLeave;
    const autoloot = await setAutoloot(bot, true, d); steps.push(autoloot); if (!autoloot.ok) return autoloot; // setAutoloot
    fresh = checkFresh('autoloot'); if (fresh) return fresh;
    const morningLoot = await collectLootOnce(bot, baseDeps, Number(o.morningLootRadius == null ? 8 : o.morningLootRadius)); steps.push(morningLoot);
    fresh = checkFresh('morningLoot'); if (fresh) return fresh;

    return ok({
      steps, safePoint: shelter ? shelter.data.safePoint : null,
      night, morning, shelter, exited, canLeaveShelter: canLeave.data.canLeaveShelter,
      autoloot: true, noAutolootNight: true, noAutolootIdFilter: true,
      boneCollectedNotFiltered: true, rottenFleshCollectedNotEaten: true,
      boneId: BONE_ID, rottenFleshId: ROTTEN_FLESH_ID, toxicRottenFleshNotEaten: true,
      targets: gathered.data.targets, pointedStickId: POINTED_STICK_ID, pointedStoneId: POINTED_STONE_ID,
      pointedStoneConfirmed, stoneAxeId: STONE_AXE_ID, stoneAxeRequired: false,
      hypotheses: HYPOTHESES, hardcoreNoSleep: true,
    });
  } catch (err) { return fail('bootstrap_failed', { message: err && err.message, stack: err && err.stack }); }
}

// ---------- inventory-driven stage scheduler (opt-in) ----------

const schedulerSkip = (id, reason, extra) => ok(Object.assign({ skipped: reason, reason, id }, extra || {}));

function schedulerInventoryList(bot) {
  const inv = bot && bot.inventory;
  let fromItems = [];
  if (inv && typeof inv.items === 'function') {
    try { fromItems = inv.items() || []; } catch (_) { fromItems = []; }
  }
  const fromSlots = inventorySlots(bot) || [];
  return fromItems.concat(fromSlots.filter(Boolean)).filter((it) => it && Number(it.type) !== -1 && it.type != null
    && Number(it.count == null ? 1 : it.count || 0) > 0);
}

function schedulerItemCount(bot, id) {
  const wanted = Number(id);
  const inv = bot && bot.inventory;
  let fromItems = [];
  if (inv && typeof inv.items === 'function') {
    try { fromItems = inv.items() || []; } catch (_) { fromItems = []; }
  }
  const fromSlots = inventorySlots(bot) || [];
  let viaItemCount = 0;
  try { viaItemCount = itemCount(bot, wanted); } catch (_) { viaItemCount = 0; }
  const countIn = (list) => (list || []).filter(Boolean).reduce((sum, it) => (
    Number(it.type) === wanted ? sum + Number(it.count == null ? 1 : it.count || 0) : sum
  ), 0);
  // inventory.items() and inventory.slots usually expose the same inventory.
  // Read both sources, but take the larger per-source count, never their sum.
  return Math.max(viaItemCount, countIn(fromItems), countIn(fromSlots));
}

function schedulerHas(bot, id) { return hasItem(bot, id) || schedulerItemCount(bot, id) > 0; }

function schedulerHasLooseStone(bot) {
  return schedulerHas(bot, STONES_ID) || schedulerHas(bot, WHITE_STONE_ID)
    || schedulerInventoryList(bot).some(verifiedLooseStone);
}

function schedulerSafePointPresent(bot, options) {
  const o = options || {};
  const w = o.worldState || {};
  return !!(o.safePoint || o.home || o.hasSafePoint || o.homeExists || w.safePoint || w.home || w.hasSafePoint || w.homeExists)
    || (bot && !!(bot.safePoint || bot.home));
}

function schedulerWorldBlock(bot, type, options) {
  const o = options || {};
  const w = o.worldState || {};
  if (w[`id${type}`] || w[`type${type}`] || o[`id${type}`] || w[`id${type}`] === true) return true;
  if (typeof bot === 'undefined' || !bot || typeof bot.blockAt !== 'function' || !bot.entity || !bot.entity.position) return false;
  try {
    const p = bot.entity.position;
    for (let dx = -4; dx <= 4; dx++) {
      for (let dy = -1; dy <= 3; dy++) {
        for (let dz = -4; dz <= 4; dz++) {
          const block = bot.blockAt(new Vec3(Math.floor(p.x) + dx, Math.floor(p.y) + dy, Math.floor(p.z) + dz));
          if (block && Number(block.type) === type) return true;
        }
      }
    }
  } catch (_) {}
  return false;
}

function schedulerStage(bot, baseDeps, worldState, id, name, provides, alreadyHave, extra) {
  const opts = extra || {};
  const numericProvides = (provides || []).filter((x) => typeof x === 'number' && Number.isFinite(x)).map(Number);
  const inventoryDetected = numericProvides.length ? numericProvides.some((pid) => schedulerHas(bot, pid)) : !!alreadyHave;
  const inventoryHas = opts.inventoryHas == null ? inventoryDetected : opts.inventoryHas;
  const blockedBy = Array.isArray(opts.blockedBy) ? opts.blockedBy.slice() : [];
  let stale = null;
  try { stale = checkStale(baseDeps, id); } catch (_) { stale = fail('stale_life', { stage: id }); }
  if (stale && !blockedBy.includes(stale.reason)) blockedBy.push(stale.reason);
  const supported = opts.supported !== false;
  const allowed = opts.runIf == null ? true : !!opts.runIf;
  if (!alreadyHave && !supported && !blockedBy.includes('no_verified_repo_skill')) blockedBy.push('no_verified_repo_skill');
  const runIf = !alreadyHave && blockedBy.length === 0 && supported && allowed;
  let reason = 'ready';
  if (alreadyHave) reason = 'alreadyHave';
  else if (stale) reason = stale.reason;
  else if (!supported) reason = 'unsupported_stage';
  else if (blockedBy.length) reason = blockedBy[0] || 'blocked';
  else if (!allowed) reason = opts.reason || opts.notApplicableReason || 'not_applicable';
  else if (opts.reason) reason = opts.reason;
  return {
    id, name, provides: provides || [], runIf, blockedBy, reason,
    inventoryHas, inventoryCounts: opts.inventoryCounts || {}, worldState,
    alreadyHave: !!alreadyHave, stale, supported,
    run: opts.run || (async () => fail('unsupported_stage', { stage: id, reason })),
  };
}

function planBootstrapStages(bot, options, deps) {
  const o = options || {};
  const d = deps || o.deps || {};
  const baseDeps = Object.assign({}, d, o, { requirePrimitive: true, allowBareHandLog: false, logToolRequired: true });
  const env = getEnv(d);
  const nightInfo = isNightForShelter(bot, Object.assign({}, o, { env })).data;
  const night = o.night != null ? !!o.night : !!nightInfo.night;
  const useMaterialChain = o.useMaterialChain != null
    ? !!o.useMaterialChain
    : (o.materialChain != null ? !!o.materialChain : String(env.BOT_MATERIAL_CHAIN || '') === '1');
  const safePointPresent = schedulerSafePointPresent(bot, o);
  const workbenchPresent = schedulerHas(bot, 58) || schedulerHas(bot, 1034)
    || schedulerWorldBlock(bot, 58, o) || schedulerWorldBlock(bot, 1034, o)
    || !!((o.worldState || {}).workbench || o.workbench);
  const campfirePresent = schedulerHas(bot, 1013) || !!((o.worldState || {}).campfire || o.campfire)
    || schedulerWorldBlock(bot, 1013, o);
  const ovenPresent = schedulerHas(bot, 1023) || !!((o.worldState || {}).oven || o.oven)
    || schedulerWorldBlock(bot, 1023, o);
  const firePloughPresent = schedulerHas(bot, 22569) || !!((o.worldState || {}).firePlough || o.firePlough);
  const door1036Present = schedulerWorldBlock(bot, 1036, o) || !!((o.worldState || {}).door1036 || o.door1036
    || (o.worldState || {})['#1036'] || o['#1036']);
  const logTool = findLogTool(bot, baseDeps);
  let detectedThreat = o.threat || o.threats || (o.worldState && (o.worldState.threat || o.worldState.threats)) || null;
  if (detectedThreat == null) {
    const scan = scanThreats(bot, d, { center: bot && bot.entity && bot.entity.position });
    detectedThreat = scan.ok ? scan.data : { scanError: scan.reason || 'threat_scan_failed', data: scan.data || {} };
  }
  const verifiedCountIds = [
    STICK_ID, POINTED_STICK_ID, POINTED_STONE_ID, STONE_AXE_ID, WOODEN_AXE_ID, STONES_ID, SMOOTH_STONE_ID,
    ROUGH_STONE_ID, WHITE_STONE_ID, LOG_ID, CHEWED_LOG_IDS[0], CHEWED_LOG_IDS[1], CHEWED_LOG_IDS[2], CHEWED_LOG_IDS[3],
    OPTIONAL_STRING_IDS[0], OPTIONAL_STRING_IDS[1], OPTIONAL_STRING_IDS[2], BARK_ID, SAWDUST_ID,
    1013, 22569, 1023, 58, 1034,
  ];
  const inventoryCounts = {};
  for (const id of verifiedCountIds) inventoryCounts[id] = schedulerItemCount(bot, id);
  const worldState = Object.assign({
    night, timeOfDay: nightInfo.timeOfDay == null ? timeOfDay(bot) : nightInfo.timeOfDay,
    safePoint: o.safePoint || o.home || (o.worldState && (o.worldState.safePoint || o.worldState.home)) || null,
    safePointPresent, home: !!o.home, homeExists: !!(o.homeExists || (o.worldState && o.worldState.homeExists)),
    threat: detectedThreat,
    materialChain: useMaterialChain, BOT_MATERIAL_CHAIN: String(env.BOT_MATERIAL_CHAIN || '') === '1',
    workbenchPresent, campfirePresent, ovenPresent, firePloughPresent, door1036Present,
    logTool: logTool.ok ? logTool.data : null,
    primitive: findPrimitive(bot, baseDeps) || null,
    toolUsesLeft: {
      [POINTED_STICK_ID]: toolUsesLeft(bot, POINTED_STICK_ID),
      [POINTED_STONE_ID]: toolUsesLeft(bot, POINTED_STONE_ID),
      [WOODEN_AXE_ID]: toolUsesLeft(bot, WOODEN_AXE_ID), // null unless verified durable tool tracking supplies it
      [STONE_AXE_ID]: toolUsesLeft(bot, STONE_AXE_ID), // null unless verified durable tool tracking supplies it
    },
  }, o.worldState || {});
  const S = (id, name, provides, alreadyHave, extra) => schedulerStage(
    bot, baseDeps, worldState, id, name, provides, alreadyHave, Object.assign({ inventoryCounts }, extra || {}));

  const loosePickupPresent = LOOSE_PICKUP_IDS.some((id) => schedulerHas(bot, id));
  const stages = [
    S('preflight', 'Preflight', [], false, { inventoryHas: true }),
    S('loose_pickup', 'Loose pickup', LOOSE_PICKUP_IDS.slice(), loosePickupPresent, {
      inventoryHas: loosePickupPresent,
      runIf: !loosePickupPresent,
      run: async () => collectLoosePickup(bot, baseDeps, LOOSE_PICKUP_IDS, Number(o.loosePickupRadius == null ? 4 : o.loosePickupRadius), bot.entity && bot.entity.position),
    }),
    S('log_tool', 'Verified log tool', [WOODEN_AXE_ID, STONE_AXE_ID], logTool.ok, {
      inventoryHas: logTool.ok, runIf: !logTool.ok, run: async () => ensureLogTool(bot, baseDeps),
    }),
    S('shafts', 'Shafts', [STICK_ID], schedulerHas(bot, STICK_ID), {
      inventoryHas: schedulerHas(bot, STICK_ID), runIf: !schedulerHas(bot, STICK_ID),
      run: async () => chopUntilSticks(bot, baseDeps),
    }),
    S('pointy_stick', 'Pointy Stick', [POINTED_STICK_ID], schedulerHas(bot, POINTED_STICK_ID), {
      inventoryHas: schedulerHas(bot, POINTED_STICK_ID), runIf: !schedulerHas(bot, POINTED_STICK_ID),
      run: async () => craftPointedStickTracked(bot, baseDeps),
    }),
    S('loose_stone', 'Loose Stone', [STONES_ID, WHITE_STONE_ID], schedulerHasLooseStone(bot), {
      inventoryHas: schedulerHasLooseStone(bot), runIf: !schedulerHasLooseStone(bot),
      run: async () => collectStonesAndDirt(bot, Object.assign({}, baseDeps, { allowBareHandLog: false })),
    }),
    S('sharp_stone', 'Sharp Stone', [POINTED_STONE_ID], schedulerHas(bot, POINTED_STONE_ID), {
      inventoryHas: schedulerHas(bot, POINTED_STONE_ID), runIf: !schedulerHas(bot, POINTED_STONE_ID),
      run: async () => craftPointedStoneTracked(bot, baseDeps),
    }),
    S('stones_dirt', 'Stones and dirt', [STONES_ID, WHITE_STONE_ID], targetsReached(bot, o).data.reached, {
      inventoryHas: inventoryCounts, runIf: !targetsReached(bot, o).data.reached,
      run: async () => collectStonesAndDirt(bot, Object.assign({}, baseDeps, { allowBareHandLog: false })),
    }),
    S('stone_chisel', 'Smooth/Rough Stone source', [SMOOTH_STONE_ID, ROUGH_STONE_ID], schedulerHas(bot, SMOOTH_STONE_ID) || schedulerHas(bot, ROUGH_STONE_ID), {
      inventoryHas: schedulerHas(bot, SMOOTH_STONE_ID) || schedulerHas(bot, ROUGH_STONE_ID),
      runIf: false, supported: false, // matching verified conversion input; actual chisel is materialChain
    }),
    S('night_shelter', 'Night shelter', ['SafePoint'], safePointPresent, {
      inventoryHas: safePointPresent, runIf: night && !safePointPresent,
      reason: night ? undefined : 'not_required_day', notApplicableReason: 'not_required_day',
      run: async () => buildNightShelter(bot, baseDeps),
    }),
    S('morning', 'Morning', [], false, {
      inventoryHas: inventoryCounts, runIf: night, reason: night ? undefined : 'not_required_day', notApplicableReason: 'not_required_day',
      run: async () => waitForMorning(bot, baseDeps),
    }),
    S('autoloot', 'Autoloot', [], false, { inventoryHas: inventoryCounts, runIf: true, run: async () => setAutoloot(bot, true, d) }),
    // Verified registry/world IDs only. No verified repo skill scheduler exists
    // for these stages; they are reported honestly and are never called.
    S('campfire', 'Campfire', [1013, 22569], campfirePresent || firePloughPresent, { inventoryHas: campfirePresent || firePloughPresent, runIf: false, supported: false }),
    S('oven', 'Oven', [1023], ovenPresent, { inventoryHas: ovenPresent, runIf: false, supported: false }),
    S('base', 'Base', ['SafePoint', '#1036', 58, 1034], safePointPresent || workbenchPresent || door1036Present, {
      inventoryHas: safePointPresent || workbenchPresent || door1036Present, runIf: false, supported: false,
      inventoryCounts: Object.assign({}, inventoryCounts, { safePointPresent, workbenchPresent, door1036Present, firePloughPresent }),
    }),
    S('stone_axe', 'Stone Axe / Wooden Axe', [STONE_AXE_ID, WOODEN_AXE_ID], logTool.ok, {
      inventoryHas: logTool.ok, runIf: false, supported: false, // actual verified acquisition is log_tool/ensureLogTool
    }),
  ];
  return stages;
}

async function runBootstrapInventoryDriven(bot, options, deps) {
  const o = options || {};
  const d = deps || o.deps || {};
  try {
    if (!bot || !bot.inventory) return fail('no_inventory');
    const env = getEnv(d);
    // Explicit feature flag: the material chain is OFF by default until it is
    // live-tested. o.useMaterialChain wins over BOT_MATERIAL_CHAIN=1.
    const useMaterialChain = o.useMaterialChain != null
      ? !!o.useMaterialChain
      : (o.materialChain != null ? !!o.materialChain : String(env.BOT_MATERIAL_CHAIN || '') === '1');
    const materialChainFn = typeof o.materialChain === 'function' ? o.materialChain : gatherStoneAxeMaterials;
    // !start / runBootstrap: NO bare-hand LOG #17. Only verified log tools.
    const requirePrimitive = true; // verified tooling required
    const allowBareHandLog = false; // no-barehand propagation; cannot re-enable
    const logToolRequired = true;
    const baseDeps = Object.assign({}, d, o, { requirePrimitive, allowBareHandLog, logToolRequired });
    const checkFresh = (stage) => checkStale(baseDeps, stage);
    const initialCheck = checkFresh('runBootstrapInventoryDriven'); if (initialCheck) return initialCheck;
    const initialPrimitive = findLogTool(bot, baseDeps).ok ? findLogTool(bot, baseDeps).data : null;

    const steps = [];
    let primitive = initialPrimitive ? { id: initialPrimitive.id, item: initialPrimitive.item } : null;

    // Verified Stage 1 order before breaking LOG #17:
    // 1) collect loose pickup for exact verified IDs; 2) sticks min2 (ensureLogTool
    //    collects Shaft #280 from a natural trunk #17/#212 if needed); 3) verified rocks; 4) verified
    //    AxeItem `findLogTool` / `ensureLogTool` (+ craftStoneAxe only if truly
    //    supported); 5) chop LOG #17 + loot; 6) POINTED_STICK + POINTED_STONE
    //    + stones/dirt + home/shelter/morning + autoloot. No unverified rock acquisition,
    //    no unverified tools, no bare-hand logs, no invented recipes.
    let fresh = checkFresh('loosePickup'); if (fresh) return fresh;
    const loosePickupPresent = LOOSE_PICKUP_IDS.some((id) => schedulerHas(bot, id));
    if (loosePickupPresent) {
      steps.push(schedulerSkip('loose_pickup', 'alreadyHave', { provides: LOOSE_PICKUP_IDS.slice() }));
    } else {
      const loosePickup = await collectLoosePickup(bot, baseDeps, LOOSE_PICKUP_IDS, Number(o.loosePickupRadius == null ? 4 : o.loosePickupRadius), bot.entity && bot.entity.position);
      steps.push(loosePickup); if (!loosePickup.ok) return loosePickup;
    }
    fresh = checkFresh('loosePickup'); if (fresh) return fresh;

    if (useMaterialChain) {
      // Material chain replaces the old tool-acquisition block. Inventory-driven
      // scheduling skips only when findLogTool already verifies a log tool;
      // gatherStoneAxeMaterials checks all remaining prerequisites honestly.
      if (findLogTool(bot, baseDeps).ok) {
        steps.push(schedulerSkip('materialChain', 'alreadyHave', { provides: [WOODEN_AXE_ID, STONE_AXE_ID] }));
      } else {
        const materialChain = await materialChainFn(bot, baseDeps);
        steps.push(materialChain);
        if (!materialChain || materialChain.ok === false) return materialChain || fail('material_chain_failed');
      }
      fresh = checkFresh('materialChain'); if (fresh) return fresh;
    } else {
      if (findLogTool(bot, baseDeps).ok) { // log_tool
        steps.push(schedulerSkip('log_tool', 'alreadyHave', { provides: [WOODEN_AXE_ID, STONE_AXE_ID] }));
      } else {
        const ensuredLogTool = await ensureLogTool(bot, baseDeps); steps.push(ensuredLogTool); if (!ensuredLogTool.ok) return ensuredLogTool;
      }
      fresh = checkFresh('ensureLogTool'); if (fresh) return fresh;

      if (schedulerHas(bot, STICK_ID)) { // shafts
        steps.push(schedulerSkip('shafts', 'alreadyHave', { provides: [STICK_ID], targetId: STICK_ID }));
      } else {
        const chopped = await chopUntilSticks(bot, Object.assign({}, baseDeps, { requirePrimitive, allowBareHandLog, logToolRequired })); // chopUntilSticks
        steps.push(chopped); if (!chopped.ok) return chopped;
      }
      fresh = checkFresh('chopUntilSticks'); if (fresh) return fresh;

      if (schedulerHas(bot, POINTED_STICK_ID)) { // pointy_stick
        steps.push(schedulerSkip('pointy_stick', 'alreadyHave', { provides: [POINTED_STICK_ID], targetId: POINTED_STICK_ID }));
      } else {
        const crafted = await craftPointedStickTracked(bot, baseDeps); steps.push(crafted); if (!crafted.ok) return crafted; // craft confirmation
      }
      fresh = checkFresh('craftPointedStick'); if (fresh) return fresh;
    }
    primitive = findPrimitive(bot, baseDeps) || initialPrimitive;
    if (schedulerHas(bot, POINTED_STICK_ID)) { const eq = await equipItem(bot, POINTED_STICK_ID, baseDeps); if (!eq.ok) return eq; }
    else if (primitive) { const eq = await equipItem(bot, primitive.id, baseDeps); if (!eq.ok) return eq; }

    // Requirement 3: holding pointed stick preferred; dig ONLY grass #2 / dirt #3.
    const gathered = await collectStonesAndDirt(bot, Object.assign({}, baseDeps, { allowBareHandLog }));
    steps.push(gathered); if (!gathered.ok) return gathered;
    fresh = checkFresh('collectStonesAndDirt'); if (fresh) return fresh;

    // Requirement 4: verified 2x2 #22566 -> #22567 when craft confirmation is
    // available; verified blockers are honest, never unverified tools / unconditional axe.
    fresh = checkFresh('craftPointedStone'); if (fresh) return fresh;
    // The material chain may already have crafted the Sharp Stone: do not repeat it.
    const pointedStone = schedulerHas(bot, POINTED_STONE_ID) // sharp_stone
      ? schedulerSkip('sharp_stone', 'alreadyHave', { provides: [POINTED_STONE_ID], targetId: POINTED_STONE_ID })
      : (useMaterialChain && hasItem(bot, POINTED_STONE_ID)
        ? ok({ skipped: 'material_chain_already_crafted', id: POINTED_STONE_ID })
        : await craftPointedStoneTracked(bot, baseDeps));
    steps.push(pointedStone);
    if (!pointedStone.ok && !findPrimitive(bot, d)) return pointedStone; // conservative fallback
    // No false done: report confirmation only from actual verified inventory,
    // not merely from a craft helper return. Unconfirmed craft + no verified
    // known primitive returned failure above.
    const pointedStoneConfirmed = schedulerHas(bot, POINTED_STONE_ID);
    fresh = checkFresh('pointedStoneResult'); if (fresh) return fresh;

    // Requirement 5: night shelter. Hypothetical shapes/Gloom slit are options, not facts.
    const night = isNightForShelter(bot, Object.assign({}, o, { env })).data.night;
    let shelter = null; let morning = null; let exited = null;
    if (night) {
      // home/shelter/morning. no autoloot night; explicitly disable through caller.
      fresh = checkFresh('shelterStart'); if (fresh) return fresh;
      const noNightAutoloot = await setAutoloot(bot, false, d); steps.push(noNightAutoloot); if (!noNightAutoloot.ok) return noNightAutoloot;
      shelter = await buildNightShelter(bot, baseDeps); steps.push(shelter); if (!shelter.ok) return shelter; // shelter
      fresh = checkFresh('shelterBuilt'); if (fresh) return fresh;
      const morningResult = await waitForMorning(bot, baseDeps); steps.push(morningResult); if (!morningResult.ok) return morningResult; // morning
      morning = morningResult.data;
      // no setAutoloot(true) while night; re-check !night before morning actions.
      if (isNightForShelter(bot, Object.assign({}, o, { env })).data.night) return fail('still_night', { noAutolootNight: true });
      fresh = checkFresh('morning'); if (fresh) return fresh;
      exited = await digExitTwoBlocks(bot, shelter.data.plan.entrance, baseDeps); steps.push(exited); if (!exited.ok) return exited;
      const movement = d.movement || skillMovement;
      const goTo = d.goTo || ((point, opts) => movement.goTo(bot, point, Object.assign({}, d.skillDeps, opts)));
      fresh = checkFresh('morningExit'); if (fresh) return fresh;
      const moved = await Promise.resolve(goTo(shelter.data.plan.outside || shelter.data.plan.entrance, {}, {})); steps.push(moved && moved.ok !== undefined ? moved : ok({ result: moved }));
    }

    // Requirement 6: morning canLeaveShelter, autoloot, no toxic eating, no extra ID filter.
    fresh = checkFresh('morningAutoloot'); if (fresh) return fresh;
    const clean = requireCleanThreats(bot, d, { center: bot.entity && bot.entity.position }); if (!clean.ok) return clean;
    const canLeave = await canLeaveShelterCheck(bot, d); steps.push(canLeave); if (!canLeave.ok) return canLeave;
    const autoloot = await setAutoloot(bot, true, d); steps.push(autoloot); if (!autoloot.ok) return autoloot; // setAutoloot
    fresh = checkFresh('autoloot'); if (fresh) return fresh;
    const morningLoot = await collectLootOnce(bot, baseDeps, Number(o.morningLootRadius == null ? 8 : o.morningLootRadius)); steps.push(morningLoot);
    fresh = checkFresh('morningLoot'); if (fresh) return fresh;

    return ok({
      inventoryScheduler: true,
      steps, safePoint: shelter ? shelter.data.safePoint : null,
      night, morning, shelter, exited, canLeaveShelter: canLeave.data.canLeaveShelter,
      autoloot: true, noAutolootNight: true, noAutolootIdFilter: true,
      boneCollectedNotFiltered: true, rottenFleshCollectedNotEaten: true,
      boneId: BONE_ID, rottenFleshId: ROTTEN_FLESH_ID, toxicRottenFleshNotEaten: true,
      targets: gathered.data.targets, pointedStickId: POINTED_STICK_ID, pointedStoneId: POINTED_STONE_ID,
      pointedStoneConfirmed, stoneAxeId: STONE_AXE_ID, stoneAxeRequired: false,
      hypotheses: HYPOTHESES, hardcoreNoSleep: true,
    });
  } catch (err) { return fail('bootstrap_failed', { message: err && err.message, stack: err && err.stack }); }
}

async function runBootstrapLegacy(bot, options, deps) {
  const o = Object.assign({}, options || {}, { inventoryScheduler: false, useInventoryScheduler: false });
  return runBootstrap(bot, o, deps);
}

module.exports = {
  // constants
  LOG_ID, LEAVES_ID, BLOOD_WOOD_LOG_ID, TRUNK_IDS, TRUNK_METADATA, STICK_ID, BARK_ID, SAWDUST_ID, CHEWED_LOG_IDS, POINTED_STICK_ID, WOODEN_CLUB_ID, POINTED_STONE_ID, STONE_AXE_ID, WOODEN_AXE_ID,
  STONES_ID, SMOOTH_STONE_ID, ROUGH_STONE_ID, COBBLESTONE_ID, TOOL_MAX_USES, WHITE_STONE_ID, GRASS_ID, DIRT_ID, BONE_ID, ROTTEN_FLESH_ID,
  KNOWN_PRIMITIVES, LOG_TOOL_IDS, LOOSE_PICKUP_IDS, SAFE_DIG_IDS, WATER_IDS, LAVA_IDS, FARMLAND_IDS, CROP_IDS,
  OPTIONAL_STRING_IDS, LOOSE_ROCK_IDS, STONE_AXE_LOW_QUALITY_HANDLES,
  LOOSE_DIRT_IDS, CLOSING_DIRT_IDS, DEFAULT_NIGHT_DUSK, DEFAULT_NIGHT_DAWN,
  CRAFT_WINDOW_ID, CRAFT_RESULT_SLOT, CRAFT_GRID_SLOTS, CRAFT_MODE, WINDOW_CLOSE,
  HYPOTHESES,
  // atomic helpers
  ok, fail, inventoryEmpty, itemCount, findPrimitive, findLogTool, ensureLogTool, craftStoneAxe,
  searchResource, collectLoosePickup, collectShaftsFromLog, isTrunkBlock, ensureEmptyHand, isSafeDigBlock,
  blockTypeAt, waypointBlocked,
  shouldActivateBootstrap, targetsReached, isNightForShelter, timeOfDay,
  craft2x2: craft2x2Tracked, craftShapelessMixed2x2, craftPointedStick: craftPointedStickTracked,
  craftPointedStone: craftPointedStoneTracked,
  manualRepeatClickCraft: manualRepeatClickCraftTracked,
  chopLogOnce, chopUntilSticks, ensureWithinReach, digSafeDirtOnce, collectStonesAndDirt,
  gatherStoneAxeMaterials, toolUsesLeft,
  findSafeSpot, shelterPlan, closePassageWithDirt, saveSafeInside, buildNightShelter,
  digExitTwoBlocks, waitForMorning, canLeaveShelterCheck, setAutoloot,
  runBootstrap, runBootstrapLegacy, runBootstrapInventoryDriven, planBootstrapStages,
};


