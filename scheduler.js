'use strict';

// Pure utility scheduler. No mineflayer, packets, world access, or integration.
// Side effects on preemption/pause/reset are injected through opts.deps.

const PRIORITIES = Object.freeze({
  combat: 120, flee: 120, shelter_up: 120, shelter: 100,
  food: 80, progression: 50, idle: 10, explore: 10,
});
const COMBAT_PRIORITY = 120;
const SHELTER_PRIORITY = 100;
const FOOD_PRIORITY = 80;
const PROGRESSION_PRIORITY = 50;
const IDLE_PRIORITY = 10;
const COMBAT_NAMES = Object.freeze(['combat', 'flee', 'shelter_up']);

const SCHEDULER_TICK_MS = 1500;
const FAST_COMBAT_TICK_MS = 200;
const PHYSICS_TICK_MS = 50;
const schedulerTickMs = SCHEDULER_TICK_MS;
const fastTickMs = FAST_COMBAT_TICK_MS;
const physicsCheckMs = PHYSICS_TICK_MS;
const EMERGENCY_THREAT_RADIUS = 6;
const RELEASE_THREAT_RADIUS = 12;
const HYSTERESIS_MS = 5000;
const HYSTERESIS_AFTER_THREAT_MS = 3000;
const TRIGGER_RADIUS = EMERGENCY_THREAT_RADIUS;
const RELEASE_RADIUS = RELEASE_THREAT_RADIUS;
const MIN_HOLD_MS = HYSTERESIS_MS;
const SHELTER_START = 10500;
const SHELTER_END = 23500;
const FOOD_CRITICAL = 12;

// Verified runtime registry IDs; no invented IDs.
const STICK_ID = 280;             // Shaft
const POINTED_STICK_ID = 22565;   // Pointed Stick
const LOOSE_ROCK_ID = 22566;      // loose rock
const POINTED_STONE_ID = 22567;   // Sharp Stone; real skill craftPointedStone
const WHITE_STONE_ID = 22613;     // verified extra loose-rock check
const ROUGH_STONE_ID = 1027;      // verified registry source, not Sharp Stone input
const SMOOTH_STONE_ID = 1;        // verified registry block, not Sharp Stone input
const WOODEN_AXE_ID = 271;
const STONE_AXE_ID = 275;
const VERIFIED_WEAPON_IDS = Object.freeze([POINTED_STICK_ID, POINTED_STONE_ID, WOODEN_AXE_ID, STONE_AXE_ID]);
const INVALID_WEAPON_IDS = Object.freeze([22321, 22322, 22323, 2295]);
const WEAPON_NAME_RE = /pointed[ _-]?stick|pointed[ _-]?stone|sharp[ _-]?stone|wooden[ _-]?axe|stone[ _-]?axe|pointedstick|pointedstone|woodenaxe|stoneaxe/i;

function num(v) { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
function nonEmpty(v) {
  try {
    if (!v) return false;
    if (Array.isArray(v)) return v.length > 0;
    if (v instanceof Set || v instanceof Map) return v.size > 0;
    if (typeof v === 'object') return Object.keys(v).length > 0;
    if (typeof v === 'number') return v > 0;
    return true;
  } catch (_) { return false; }
}
function idOf(it) { if (!it) return null; const raw = it.type != null ? it.type : it.id != null ? it.id : it.itemId; const n = Number(raw); return Number.isFinite(n) ? n : null; }
function countOf(it) { if (!it) return 0; if (it.count == null) return 1; const n = Number(it.count || 0); return Number.isFinite(n) && n > 0 ? n : 0; }
function lists(ctx) {
  const c = ctx || {}; const inv = c.inventory; const out = [];
  if (Array.isArray(inv)) out.push(['items', inv]);
  if (Array.isArray(c.items)) out.push(['items', c.items]);
  if (Array.isArray(c.inventoryItems)) out.push(['items', c.inventoryItems]);
  if (inv && !Array.isArray(inv)) {
    if (typeof inv.items === 'function') { try { out.push(['items', inv.items() || []]); } catch (_) { out.push(['items', []]); } }
    if (Array.isArray(inv.slots)) out.push(['slots', inv.slots]);
    if (Array.isArray(inv.inventory)) out.push(['items', inv.inventory]);
  }
  return out;
}
function allItems(ctx) { const out = []; for (const [, list] of lists(ctx)) for (const it of list || []) if (it) out.push(it); return out; }
function inList(list, id) { return Array.isArray(list) ? list.reduce((sum, it) => (idOf(it) === id ? sum + countOf(it) : sum), 0) : 0; }
function countId(ctx, id) {
  let items = 0; let slots = 0;
  for (const [kind, list] of lists(ctx)) { const n = inList(list, id); if (kind === 'slots') slots = Math.max(slots, n); else items = Math.max(items, n); }
  const counts = ctx && (ctx.inventoryCounts || ctx.inventory_counts) || {};
  let extra = Number(counts[String(id)] || counts[id] || 0); if (!Number.isFinite(extra) || extra < 0) extra = 0;
  return Math.max(items, slots, extra); // items()+slots are duplicate views; don't sum
}
function hasId(ctx, id) { return countId(ctx, id) > 0; }

function verifiedWeapon(ctx) {
  const c = ctx || {};
  if (c.hasWeapon === true || c.hasVerifiedWeapon === true || c.weaponVerified === true ||
      c.hasPointedStick === true || c.hasPointedStone === true || c.hasSharpStone === true ||
      c.hasWoodenAxe === true || c.hasStoneAxe === true) return true;
  const held = [c.heldItem, c.held, c.itemInHand, c.selectedItem].filter(Boolean);
  for (const it of held.concat(allItems(c))) {
    const id = idOf(it); if (id != null && VERIFIED_WEAPON_IDS.includes(id)) return true;
    const name = String(it.name || it.displayName || it.humanName || '').toLowerCase(); if (name && WEAPON_NAME_RE.test(name)) return true;
  }
  const ids = [c.heldItemId, c.heldItemType, c.heldItem && c.heldItem.type, c.heldItem && c.heldItem.id, c.heldItem && c.heldItem.itemId].map(Number).filter(Number.isFinite);
  return ids.some((id) => VERIFIED_WEAPON_IDS.includes(id));
}
function enemyClose(ctx) {
  const c = ctx || {};
  if (c.threat === true || c.hostileWithin6 === true || c.hostileNear === true || c.aggressive === true || c.hurt === true || nonEmpty(c.threats)) return true;
  if (c.hostileWithin12 === true && c.nearestHostileDistance == null) return true;
  const d = num(c.nearestHostileDistance); return d != null && d <= TRIGGER_RADIUS;
}
function chooseResponse(ctx) {
  try {
    const c = ctx || {};
    if (verifiedWeapon(c) && enemyClose(c)) return 'fight';
    if (c.canPillarUp === true || c.clearAbove === true) return 'pillar_up';
    if (c.canShelter === true || c.shelterBuilt === true || c.hasShelter === true || c.inShelter === true) return 'shelter';
    return 'flee';
  } catch (_) { return 'flee'; }
}
function combatName(ctx) { const r = chooseResponse(ctx); if (r === 'fight') return 'combat'; if (r === 'pillar_up' || r === 'shelter') return 'shelter_up'; return 'flee'; }
function immediate(ctx) {
  const c = ctx || {};
  if (c.threat === true || c.hurt === true || c.hostileWithin6 === true || nonEmpty(c.threats) || c.hostileNear === true || c.emergency === true || c.forceCombat === true) return true;
  const d = num(c.nearestHostileDistance); return d != null && d <= TRIGGER_RADIUS;
}
function combat(ctx, reason, extra) { return { name: combatName(ctx), priority: COMBAT_PRIORITY, reason: reason || 'combat_threat', ctx: ctx || null, data: Object.assign({ response: chooseResponse(ctx), triggerRadius: TRIGGER_RADIUS, releaseRadius: RELEASE_RADIUS }, extra || {}) }; }
function idle(ctx, reason, blocked, extra) { const out = { name: 'idle', priority: IDLE_PRIORITY, reason: reason || 'idle', ctx: ctx || null }; if (blocked) out.blocked = blocked; if (extra) out.data = extra; return out; }
function blocked(ctx, now) {
  const c = ctx || {};
  if (c.paused === true) return 'paused';
  if (c.manual === true || c.manualUntil === true) return 'manual';
  if (num(c.manualUntil) != null && num(c.manualUntil) > (now == null ? Date.now() : now)) return 'manual';
  if (c.bootstrapActive === true) return 'bootstrapActive';
  if (c.doorTransitActive === true) return 'doorTransitActive';
  if (c.evacActive === true) return 'evacActive';
  if (c.eating === true) return 'eating';
  return null;
}

function progression(ctx) {
  const c = ctx || {};
  const shafts = Math.max(countId(c, STICK_ID), num(c.shafts) || 0, num(c.shaftsCount) || 0, num(c.sticks) || 0, num(c.stickCount) || 0);
  const hasShaft = shafts >= 1 || c.hasShaft === true;
  const pointed = hasId(c, POINTED_STICK_ID) || c.hasPointedStick === true;
  const rocks = Math.max(countId(c, LOOSE_ROCK_ID), num(c.looseRocks) || 0, num(c.rocks) || 0, num(c.stones) || 0, num(c.looseStones) || 0);
  const looseRock = rocks >= 1 || c.hasLooseRock === true;
  const sharp = hasId(c, POINTED_STONE_ID) || c.hasSharpStone === true || c.hasPointedStone === true;
  // Real bootstrap: craftPointedStick 280->22565; craftPointedStone 22566->22567.
  // NOT craftSharpStone. Real bootstrap targets can be higher in full pipeline.
  if (!pointed) {
    if (hasShaft || shafts >= 1) return { name: 'craft_pointed_stick', priority: PROGRESSION_PRIORITY, reason: 'shaft_present_no_pointed_stick', ctx: c, data: { shafts, shaftId: STICK_ID, pointedStickId: POINTED_STICK_ID, shaftsTarget: 4 } };
    return { name: 'chop_shafts', priority: PROGRESSION_PRIORITY, reason: 'shafts_missing_no_pointed_stick', ctx: c, data: { shafts, shaftId: STICK_ID, pointedStickId: POINTED_STICK_ID, shaftsTarget: 4 } };
  }
  if (!sharp) {
    if (looseRock || rocks >= 1) return { name: 'craft_sharp_stone', priority: PROGRESSION_PRIORITY, reason: 'pointed_stick_loose_rock_no_sharp_stone', ctx: c, data: { looseRocks: rocks, looseRockId: LOOSE_ROCK_ID, pointedStickId: POINTED_STICK_ID, sharpStoneId: POINTED_STONE_ID, whiteStoneId: WHITE_STONE_ID, roughStoneId: ROUGH_STONE_ID, smoothStoneId: SMOOTH_STONE_ID, realSkill: 'craftPointedStone' } };
    return { name: 'collect_stones', priority: PROGRESSION_PRIORITY, reason: 'pointed_stick_no_loose_rocks', ctx: c, data: { looseRocks: rocks, looseRockId: LOOSE_ROCK_ID, pointedStickId: POINTED_STICK_ID, sharpStoneId: POINTED_STONE_ID, whiteStoneId: WHITE_STONE_ID, roughStoneId: ROUGH_STONE_ID, smoothStoneId: SMOOTH_STONE_ID } };
  }
  return null;
}

function explore(ctx, reason) {
  const c = ctx || {}; const shift = num(c.shiftMeters);
  return { name: 'explore', priority: IDLE_PRIORITY, reason: reason || 'no_resource_in_radius_32', ctx: c, data: { shiftMeters: shift && shift > 0 ? shift : 45, maxDropDown: 3, onlySurface: ['grass', 'grass_block', 'dirt', 'plain', 'plains', 'turf'], canShift: c.canShift === true, shiftTargetOk: c.shiftTargetOk === true, hypothesis: c.canShift === true || c.shiftTargetOk === true ? 'shift_target_verified_by_caller' : 'shift_target_ok_unverified' } };
}

function pickGoal(ctx, overrides) {
  try {
    // overrides: optional thresholds { shelterStart, shelterEnd, foodCritical }
    const ov = overrides || {};
    const shelterStart = num(ov.shelterStart) != null ? num(ov.shelterStart) : SHELTER_START;
    const shelterEnd = num(ov.shelterEnd) != null ? num(ov.shelterEnd) : SHELTER_END;
    const foodCritical = num(ov.foodCritical) != null ? num(ov.foodCritical) : FOOD_CRITICAL;
    const c = ctx || {}; const b = blocked(c, Date.now()); if (b) return idle(c, `blocked_${b}`, b);
    if (immediate(c)) {
      const reason = c.hurt === true ? 'hurt' : c.threat === true ? 'threat' : c.hostileWithin6 === true ? 'hostile_within_6' : nonEmpty(c.threats) ? 'threats' : c.hostileNear === true ? 'hostile_near' : num(c.nearestHostileDistance) != null && num(c.nearestHostileDistance) <= TRIGGER_RADIUS ? 'nearest_hostile_distance' : 'emergency';
      return combat(c, reason);
    }
    if (c.combatActive === true || c.combatHold === true || (num(c.combatUntil) != null && num(c.combatUntil) > Date.now())) return combat(c, 'combat_hysteresis_hold');
    const t = num(c.timeOfDay); const timeValid = t != null && t >= 0;
    // Ночное окно wrap-aware: при shelterStart <= shelterEnd — обычный интервал
    // [shelterStart, shelterEnd); при shelterStart > shelterEnd окно переходит
    // через полночь (t >= shelterStart || t < shelterEnd). Значения из index.js
    // (SHELTER_DUSK/SHELTER_DAWN) передаются как есть; дефолты не меняются.
    // index.js mapping: night = (t >= SHELTER_DUSK || t < SHELTER_DAWN).
    const inNightWindow = shelterStart <= shelterEnd
      ? (t >= shelterStart && t < shelterEnd)
      : (t >= shelterStart || t < shelterEnd);
    if (timeValid && inNightWindow) {
      if (c.inShelter === true) return { name: 'sleeping', priority: SHELTER_PRIORITY, reason: 'in_shelter_until_dawn', ctx: c, data: { shelterBuilt: c.shelterBuilt === true, shelterStart, shelterEnd } };
      return { name: 'shelter', priority: SHELTER_PRIORITY, reason: 'night_shelter', ctx: c, data: { shelterBuilt: c.shelterBuilt === true, shelterStart, shelterEnd } };
    }
    const food = num(c.food); const foodValid = food != null && food >= 0;
    if (foodValid && food <= foodCritical) return { name: c.canEat === true ? 'eat' : 'forage_food', priority: FOOD_PRIORITY, reason: c.canEat === true ? 'food_critical_can_eat' : 'food_critical_forage', ctx: c, data: { food, foodCritical, canEat: c.canEat === true } };
    if (c.day === true && c.safe === true && !c.threat && foodValid && food >= foodCritical) { const p = progression(c); if (p) return p; }
    if (c.noResourceInRadius32 === true || c.resourceScan === 'none') { if (c.canShift === false || c.shiftTargetOk === false) return idle(c, 'shift_target_not_ok', 'shiftTargetNotOk'); return explore(c, c.resourceScan === 'none' ? 'resource_scan_none' : 'no_resource_in_radius_32'); }
    return idle(c, 'idle');
  } catch (_) { return idle(ctx, 'idle_safe_fallback'); }
}

function safeCall(fn, args) { if (typeof fn !== 'function') return false; try { const r = fn.apply(null, args || []); if (r && typeof r.catch === 'function') r.catch(() => {}); return true; } catch (_) { return false; } }
function safeAbort(controller, reason) { if (!controller || typeof controller.abort !== 'function') return false; try { controller.abort(reason || 'preempted'); return true; } catch (_) { return false; } }
function newController(factory) { try { if (typeof factory === 'function') return factory() || null; if (typeof AbortController === 'function') return new AbortController(); } catch (_) {} return null; }
function out(goal, extra) { if (!goal) return null; const o = { name: goal.name, priority: goal.priority, reason: goal.reason }; if (goal.ctx != null) o.ctx = goal.ctx; if (goal.data != null) o.data = goal.data; if (extra) Object.assign(o, extra); return o; }
function currentOut(task, extra) { if (!task) return null; const o = { name: task.name, priority: task.priority, reason: task.reason || 'running' }; if (extra) Object.assign(o, extra); return o; }
function clearBlacklist(blacklist) { if (!blacklist) return; try { if (typeof blacklist.clear === 'function') { blacklist.clear(); return; } if (Array.isArray(blacklist)) { blacklist.length = 0; return; } if (typeof blacklist === 'object') for (const k of Object.keys(blacklist)) delete blacklist[k]; } catch (_) {} }
function respawnReset(state) { const s = state || {}; return Object.assign({}, s, { currentTask: null, shelterBuilt: false, inShelter: false, combatUntil: 0, hysteresis: 0, combatActive: false, enteredAt: 0, lastThreatAt: 0, releasedAt: 0, blacklist: new Set(), paused: !!s.paused }); }
function shouldPreempt(current, next, state) { if (state && state.paused) return false; if (!next) return false; if (!current) return true; return (num(next.priority) || 0) > (num(current.priority) || 0); }

function createScheduler(opts) {
  const o = opts || {}; const deps = o.deps || {};
  const nowFn = typeof o.now === 'function' ? o.now : typeof o.clock === 'function' ? o.clock : () => Date.now();
  const factory = o.makeController || o.createController || o.controllerFactory || null;
  const hysteresisMs = num(o.hysteresisMs) != null ? num(o.hysteresisMs) : HYSTERESIS_AFTER_THREAT_MS;
  const minHoldMs = num(o.minHoldMs) != null ? num(o.minHoldMs) : num(o.hysteresisMs) != null ? num(o.hysteresisMs) : MIN_HOLD_MS;
  const releaseRadius = num(o.releaseRadius) != null ? num(o.releaseRadius) : RELEASE_RADIUS;
  // Optional thresholds (S1): keep defaults = SHELTER_START/SHELTER_END/FOOD_CRITICAL.
  const shelterStartOpt = num(o.shelterStart) != null ? num(o.shelterStart) : (num(o.shelterDusk) != null ? num(o.shelterDusk) : null);
  const shelterEndOpt = num(o.shelterEnd) != null ? num(o.shelterEnd) : (num(o.shelterDawn) != null ? num(o.shelterDawn) : null);
  const foodCriticalOpt = num(o.foodCritical) != null ? num(o.foodCritical) : null;
  const goalOverrides = {
    shelterStart: shelterStartOpt != null ? shelterStartOpt : SHELTER_START,
    shelterEnd: shelterEndOpt != null ? shelterEndOpt : SHELTER_END,
    foodCritical: foodCriticalOpt != null ? foodCriticalOpt : FOOD_CRITICAL,
  };
  const blacklist = o.blacklist || new Set();
  let currentTask = null; let paused = o.paused == null ? true : !!o.paused;
  let shelterBuilt = !!o.shelterBuilt; let inShelter = !!o.inShelter;
  let combatUntil = 0; let combatActive = false; let enteredAt = 0; let lastThreatAt = 0; let releasedAt = 0;

  const now = () => { const n = num(nowFn()); return n == null ? Date.now() : n; };
  function navStop(reason) { const fn = deps.navigateStop || deps.stopNavigate || (deps.navigate && typeof deps.navigate.stop === 'function' ? (x) => deps.navigate.stop(x) : null); return safeCall(fn, [reason || 'scheduler']); }
  function clear() { return safeCall(deps.clearControlStates, []); }
  function digStop(reason) { return safeCall(deps.digStop || deps.stopDigging, [reason || 'scheduler']); }
  function release(task, reason) { if (!task) return; safeAbort(task.controller, reason || 'preempted'); navStop(reason || 'preempted'); clear(); digStop(reason || 'preempted'); }
  function start(goal, preempted) { currentTask = { name: goal.name, priority: num(goal.priority) || 0, controller: newController(factory), startedAt: now(), data: goal.data || {}, reason: goal.reason || 'scheduler', running: true }; return out(goal, preempted ? { preempted } : null); }

  function preemptCheck(goal) {
    if (paused) return { preempt: false, reason: 'paused' }; if (!goal) return { preempt: false, reason: 'no_goal' }; if (!currentTask) return { preempt: false, reason: 'no_current_task' };
    const cur = num(currentTask.priority) || 0; const next = num(goal.priority) || 0;
    if (cur === COMBAT_PRIORITY && next === COMBAT_PRIORITY) return { preempt: false, reason: 'no_duplicate_combat_priority_120' };
    if (currentTask.name === goal.name && cur === next) return { preempt: false, reason: 'already_running' };
    if (next > cur) return { preempt: true, reason: 'higher_priority' };
    return { preempt: false, reason: 'priority_not_higher' };
  }
  function outsideRelease(ctx) {
    const c = ctx || {}; if (c.threat === true || c.hostileWithin6 === true || c.hostileWithin12 === true || c.hostileNear === true || nonEmpty(c.threats)) return false;
    const d = num(c.nearestHostileDistance); if (d != null) return d > releaseRadius;
    if (c.hostileOutsideReleaseRadius === true || c.outsideReleaseRadius === true || c.hostileWithin12 === false) return true;
    if (c.threat === false && c.hostileWithin6 === false && !nonEmpty(c.threats) && c.hostileNear !== true) return true; return false;
  }
  function updateCombat(ctx, n) {
    if (immediate(ctx)) { if (!combatActive) { combatActive = true; enteredAt = n; } lastThreatAt = n; releasedAt = 0; combatUntil = Math.max(combatUntil || 0, enteredAt + minHoldMs, lastThreatAt + hysteresisMs); return true; }
    if (!combatActive) return false; if (releasedAt == null || releasedAt === 0 || releasedAt < lastThreatAt) releasedAt = n;
    const minDone = n - enteredAt >= minHoldMs; const lastDone = n - lastThreatAt >= hysteresisMs;
    if (minDone && lastDone && releasedAt != null && outsideRelease(ctx)) { combatActive = false; combatUntil = 0; return false; } return true;
  }
  function evaluate(ctx) { return pickGoal(ctx || {}, goalOverrides); }
  function tick(ctx) {
    if (paused) return null; const original = ctx || {}; const n = now();
    if (original.shelterBuilt != null) shelterBuilt = !!original.shelterBuilt; if (original.inShelter != null) inShelter = !!original.inShelter;
    const b = blocked(original, n); if (b) return out(idle(original, `blocked_${b}`, b));
    let goal;
    if (immediate(original)) { updateCombat(original, n); goal = pickGoal(original, goalOverrides); }
    else if (combatActive) { const remain = updateCombat(original, n); goal = remain ? combat(original, 'combat_hysteresis_hold', { combatUntil, enteredAt, lastThreatAt, releasedAt }) : pickGoal(original, goalOverrides); }
    else { const effective = Object.assign({}, original, { shelterBuilt: original.shelterBuilt != null ? original.shelterBuilt : shelterBuilt, inShelter: original.inShelter != null ? original.inShelter : inShelter }); goal = pickGoal(effective, goalOverrides); }
    if (!goal) goal = idle(original, 'idle');
    if (currentTask && currentTask.name === goal.name && (num(currentTask.priority) || 0) === (num(goal.priority) || 0)) return currentOut(currentTask);
    const pc = preemptCheck(goal);
    if (pc.preempt && currentTask) { const prev = currentOut(currentTask); release(currentTask, pc.reason || 'higher_priority'); currentTask = null; return start(goal, prev); }
    if (currentTask && !pc.preempt) { const combatCurrent = COMBAT_NAMES.includes(currentTask.name) && (num(currentTask.priority) || 0) === COMBAT_PRIORITY; if (combatCurrent && !combatActive && !immediate(original)) { release(currentTask, 'combat_release'); currentTask = null; return start(goal); } return currentOut(currentTask); }
    return start(goal);
  }
  function triggerEmergency(reason) {
    if (paused) return null; if (currentTask && (num(currentTask.priority) || 0) === COMBAT_PRIORITY) return currentOut(currentTask, { duplicate: true });
    const emergencyReason = reason == null || reason === '' ? 'emergency' : String(reason); const n = now(); if (!combatActive) { combatActive = true; enteredAt = n; } lastThreatAt = n; releasedAt = 0; combatUntil = n + minHoldMs;
    const goal = { name: 'combat', priority: COMBAT_PRIORITY, reason: emergencyReason, ctx: null, data: { emergency: true } };
    if (currentTask) { const prev = currentOut(currentTask); release(currentTask, emergencyReason); currentTask = null; return start(goal, prev); } return start(goal);
  }
  function pause() { paused = true; if (currentTask) { release(currentTask, 'paused'); currentTask = null; } } // !stop -> pause(); navigateStop(); no auto-resume
  function resume() { paused = false; } function isPaused() { return paused; } function current() { return currentTask; }
  function reset() { if (currentTask) { release(currentTask, 'reset'); currentTask = null; } shelterBuilt = false; inShelter = false; combatUntil = 0; combatActive = false; enteredAt = 0; lastThreatAt = 0; releasedAt = 0; clearBlacklist(blacklist); /* paused preserved */ }
  return { tick, evaluate, triggerEmergency, current, pause, resume, isPaused, reset, preemptCheck };
}

function hysteresis(state, threat, nowValue, options) {
  const s = state || {}; const n = num(nowValue) != null ? num(nowValue) : Date.now(); const opts = options || {};
  const hysteresisMs = num(opts.hysteresisMs) != null ? num(opts.hysteresisMs) : HYSTERESIS_AFTER_THREAT_MS;
  const minHoldMs = num(opts.minHoldMs) != null ? num(opts.minHoldMs) : MIN_HOLD_MS;
  const triggerRadius = num(opts.triggerRadius) != null ? num(opts.triggerRadius) : TRIGGER_RADIUS;
  const releaseRadius = num(opts.releaseRadius) != null ? num(opts.releaseRadius) : RELEASE_RADIUS;
  const ctx = typeof threat === 'object' && threat != null ? threat : { threat: !!threat };
  const immediateThreat = immediate(ctx); const active = !!(s.combatActive || s.active || s.combat || (num(s.combatUntil) != null && num(s.combatUntil) > n));
  if (immediateThreat) return { active: true, combat: true, combatActive: true, enteredAt: num(s.enteredAt) || n, lastThreatAt: n, releasedAt: 0, combatUntil: Math.max(num(s.combatUntil) || 0, n + minHoldMs, n + hysteresisMs), hysteresisMs, minHoldMs, triggerRadius, releaseRadius };
  if (!active) return { active: false, combat: false, combatActive: false, enteredAt: 0, lastThreatAt: 0, releasedAt: 0, combatUntil: 0, hysteresisMs, minHoldMs, triggerRadius, releaseRadius };
  const enteredAt = num(s.enteredAt) || 0; const lastThreatAt = num(s.lastThreatAt) || enteredAt; const releasedAt = num(s.releasedAt) != null ? num(s.releasedAt) : n; const combatUntil = num(s.combatUntil) || enteredAt + minHoldMs;
  const minDone = n - enteredAt >= minHoldMs; const lastDone = n - lastThreatAt >= hysteresisMs; let outside = false;
  if (ctx.hostileOutsideReleaseRadius === true || ctx.outsideReleaseRadius === true || ctx.hostileWithin12 === false) outside = true;
  const d = num(ctx.nearestHostileDistance); if (d != null) outside = d > releaseRadius; else if (ctx.threat === false && ctx.hostileWithin6 === false && !nonEmpty(ctx.threats)) outside = true;
  if (ctx.threat === true || ctx.hostileWithin6 === true || ctx.hostileWithin12 === true || ctx.hostileNear === true || nonEmpty(ctx.threats)) outside = false;
  const remain = !(minDone && lastDone && releasedAt != null && outside);
  return { active: remain, combat: remain, combatActive: remain, enteredAt, lastThreatAt, releasedAt, combatUntil: remain ? combatUntil : 0, hysteresisMs, minHoldMs, triggerRadius, releaseRadius };
}

module.exports = {
  createScheduler, pickGoal, chooseResponse, shouldPreempt, hysteresis, respawnReset,
  PRIORITIES, COMBAT_PRIORITY, SHELTER_PRIORITY, FOOD_PRIORITY, PROGRESSION_PRIORITY, IDLE_PRIORITY, COMBAT_NAMES,
  SCHEDULER_TICK_MS, FAST_COMBAT_TICK_MS, PHYSICS_TICK_MS, schedulerTickMs, fastTickMs, physicsCheckMs,
  EMERGENCY_THREAT_RADIUS, RELEASE_THREAT_RADIUS, HYSTERESIS_MS, TRIGGER_RADIUS, RELEASE_RADIUS, MIN_HOLD_MS, HYSTERESIS_AFTER_THREAT_MS,
  SHELTER_START, SHELTER_END, FOOD_CRITICAL, STICK_ID, SHAFT_ID: STICK_ID, POINTED_STICK_ID, LOOSE_ROCK_ID, STONES_ID: LOOSE_ROCK_ID,
  POINTED_STONE_ID, SHARP_STONE_ID: POINTED_STONE_ID, WHITE_STONE_ID, ROUGH_STONE_ID, SMOOTH_STONE_ID, WOODEN_AXE_ID, STONE_AXE_ID,
  VERIFIED_WEAPON_IDS, INVALID_WEAPON_IDS,
};
