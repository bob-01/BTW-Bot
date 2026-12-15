'use strict';

// Minimal auto-pilot scaffold (S2). No heavy logic duplication; helpers are injected.
function buildCtx(bot, state, extra) {
  const b = bot || {};
  const st = state || {};
  const ex = extra || {};
  const timeOfDay = b.time && (b.time.timeOfDay != null ? b.time.timeOfDay : b.time.day);
  const food = (b.food != null ? b.food : st.food);
  const health = (b.health != null ? b.health : st.health);
  const ctx = {
    timeOfDay: timeOfDay,
    food: food,
    health: health,
    inShelter: ex.inShelter != null ? ex.inShelter : st.inShelter,
    shelterBuilt: ex.shelterBuilt != null ? ex.shelterBuilt : st.shelterBuilt,
    paused: ex.paused != null ? ex.paused : st.paused,
    manual: ex.manual != null ? ex.manual : st.manual,
    manualUntil: ex.manualUntil != null ? ex.manualUntil : st.manualUntil,
    // threat/hostile* нормализуем в boolean, чтобы scheduler мог отпустить combat:
    // null/object не равны false, а outsideRelease() требует явного false/[].
    threat: ex.threat != null ? !!ex.threat : (st.threat != null ? !!st.threat : false),
    hostileWithin6:
      ex.hostileWithin6 != null ? !!ex.hostileWithin6
        : (st.hostileWithin6 != null ? !!st.hostileWithin6 : false),
    hostileWithin12: ex.hostileWithin12 != null ? !!ex.hostileWithin12 : (st.hostileWithin12 != null ? !!st.hostileWithin12 : false),
    hostileNear: ex.hostileNear != null ? !!ex.hostileNear : (st.hostileNear != null ? !!st.hostileNear : false),
    threats: Array.isArray(ex.threats) ? ex.threats : (Array.isArray(st.threats) ? st.threats : []),
    nearestHostileDistance: ex.nearestHostileDistance != null ? ex.nearestHostileDistance : st.nearestHostileDistance,
    canEat: ex.canEat != null ? ex.canEat : st.canEat,
    day: ex.day != null ? ex.day : st.day,
    safe: ex.safe != null ? ex.safe : st.safe,
    // allow arbitrary extra overrides
  };
  if (ex.ctx && typeof ex.ctx === 'object') Object.assign(ctx, ex.ctx);
  return ctx;
}

function applyTask(task, bot, skillsOrDeps, helpers) {
  // Scaffold only: do not duplicate full index logic here.
  const t = task && task.name ? String(task.name) : null;
  const h = helpers || {};
  switch (t) {
    case 'combat':
    case 'flee':
    case 'shelter_up':
    case 'shelter':
    case 'sleeping':
    case 'eat':
    case 'forage_food':
    case 'chop_shafts':
    case 'craft_pointed_stick':
    case 'collect_stones':
    case 'craft_sharp_stone':
    case 'explore':
    case 'idle':
      if (typeof h.log === 'function') h.log(`[auto-pilot] applyTask scaffold: ${t}`);
      // Intentionally not executing navigation/actions in this scaffold step.
      return { ok: true, reason: 'scaffold_noop', data: { task: t } };
    default:
      if (typeof h.log === 'function') h.log(`[auto-pilot] applyTask unknown: ${t}`);
      return { ok: false, reason: 'unknown_task', data: { task: t } };
  }
}

module.exports = { buildCtx, applyTask };
