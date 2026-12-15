'use strict';

/*
 * survival — классификация сущностей и сканирование угроз BTW CE 3.1.1.
 * Контракт всех функций: { ok: boolean, reason?: string, data?: any }.
 * Общие гонки (eating, lastWarn.eat, lastHurtAt, manualUntil,
 * survivalEvacUntil) остаются в index.js и передаются через deps.
 */

const ok = (data) => ({ ok: true, data });
const fail = (reason, data) => ({ ok: false, reason, data });

const distXZ = (a, b) => Math.sqrt((a.x - b.x) ** 2 + (a.z - b.z) ** 2);
const WEAPON_NAME_RE = /seed|wheat|bread|carrot|potato|apple/i;

function classify(entity, deps) {
  const d = deps || {};
  if (!entity || entity.type !== 'mob') return ok({ hostile: false, kind: 'not-mob' });
  const id = entity.mobTypeId;
  if (id === 0) return ok({ hostile: false, kind: 'spawn-stub', entityType: id });
  if (id === 240) {
    return ok({
      hostile: true, kind: 'jungle-spider', entityType: id,
      reason: 'Jungle Spider: poison/hunger; daytime does not make it safe',
    });
  }

  if (id === 95) {
    const meta = entity.metadata && entity.metadata[16];
    const hostile = !!(meta && (meta & 0x02));
    return ok({ hostile, kind: 'wolf', entityType: id, reason: hostile ? 'агрессивный волк' : undefined });
  }
  if (id === 94) {
    const inWater = d.inWater != null
      ? !!d.inWater
      : !!(d.bot && d.bot.physics && d.bot.physics.inWater);
    return ok({ hostile: inWater, kind: 'squid', entityType: id, reason: inWater ? 'спрут в воде' : undefined });
  }
  if (id === 120) {
    const prof = entity.metadata && entity.metadata[16];
    if (prof == null || prof < 0 || prof > 4) {
      return ok({ hostile: true, kind: 'possessed-villager', entityType: id,
        reason: `одержимый житель, profession=${prof == null ? '?' : prof}` });
    }
    const held = entity.heldItem;
    if (held && held.id >= 0) {
      const names = d.itemNames || {};
      const name = (names[held.id] && names[held.id].name) || '';
      if (!WEAPON_NAME_RE.test(String(name))) {
        return ok({ hostile: true, kind: 'possessed-villager', entityType: id,
          reason: `житель с оружием #${held.id}` });
      }
    }
    const approach = (d.approach && d.approach.get(entity.id)) || 0;
    if (approach >= 2) {
      return ok({ hostile: true, kind: 'possessed-villager', entityType: id,
        reason: `житель сближается (${approach})` });
    }
    return ok({ hostile: false, kind: 'villager', entityType: id });
  }

  if (id != null) {
    const passives = d.passives;
    const hostiles = d.hostiles;
    if (passives && passives.has(id)) return ok({ hostile: false, kind: 'passive-id', entityType: id });
    if (hostiles && hostiles.has(id)) return ok({ hostile: true, kind: 'hostile-id', entityType: id });
    if (d.unknown && !d.unknown.has(id)) {
      d.unknown.add(id);
      if (typeof d.log === 'function') d.log(`[SURVIVAL] Unknown mob entityType=${id} name=${entity.mobType || '?'}`);
    }
    return ok({ hostile: true, kind: 'unknown-id', entityType: id });
  }
  if (entity.mobType) {
    const hostileNames = d.hostileNames;
    const passiveNames = d.passiveNames;
    const hostile = !!(hostileNames && hostileNames.has(entity.mobType)) ||
      !(passiveNames && passiveNames.has(entity.mobType));
    return ok({ hostile, kind: 'mob-name', mobType: entity.mobType });
  }
  return ok({ hostile: true, kind: 'unknown' });
}

function isHostileMob(entity, deps) {
  const result = classify(entity, deps);
  if (!result.ok) return fail(result.reason, result.data);
  return ok(Object.assign({}, result.data, { hostile: !!result.data.hostile }));
}

function scanThreats(bot, options) {
  const o = options || {};
  const center = o.center || (bot && bot.entity && bot.entity.position);
  if (!center) return fail('нет позиции бота');
  if (!bot || !bot.entities) return ok({ threats: 0, nearest: null, nearestDist: null, entities: [] });

  const radius = Number.isFinite(Number(o.radius)) ? Number(o.radius) : 12;
  const dyLimit = Number.isFinite(Number(o.dy)) ? Number(o.dy) : 4;
  const approachRadius = Number.isFinite(Number(o.approachRadius)) ? Number(o.approachRadius) : 7;
  const approach = o.approach || new Map();
  const lastDist = o.lastDist || new Map();
  const deps = Object.assign({}, o, { bot, approach, lastDist });

  let threats = 0;
  let nearest = null;
  let nearestDist = Infinity;
  const scanned = [];

  Object.keys(bot.entities).forEach((id) => {
    const e = bot.entities[id];
    if (!e || e.type !== 'mob' || !e.position) return;
    const d = distXZ(center, e.position);

    // Поведенческий детектор одержимого жителя: целенаправленное сближение
    // два цикла подряд. Ведём счётчик только в том скане, который явно
    // запросил отслеживание (survivalTimer), иначе счётчик удваивается в monitor.
    if (o.trackApproach && e.mobTypeId === 120 && d < approachRadius) {
      const prev = lastDist.get(e.id);
      if (prev != null && d < prev - 0.05 &&
          e.velocity && Math.hypot(e.velocity.x || 0, e.velocity.z || 0) > 0.05) {
        approach.set(e.id, (approach.get(e.id) || 0) + 1);
      }
      lastDist.set(e.id, d);
    }

    const cls = classify(e, deps);
    const hostile = !!(cls.ok && cls.data.hostile);
    const dy = Math.abs(e.position.y - center.y);
    if (!hostile || d > radius || dy > dyLimit) return;

    threats++;
    scanned.push({ id: e.id, entityType: e.mobTypeId, mobType: e.mobType, dist: d,
      reason: cls.data.reason || null });
    if (d < nearestDist) {
      nearestDist = d;
      nearest = {
        mobType: e.mobType || (e.mobTypeId === 120 ? 'одержимый житель' : 'неизвестный моб'),
        label: e.mobType || `#${e.mobTypeId == null ? '?' : e.mobTypeId}`,
        dist: d,
        x: e.position.x,
        y: e.position.y,
        z: e.position.z,
        entityType: e.mobTypeId,
        reason: cls.data.reason || null,
      };
    }
  });

  return ok({
    threats,
    nearest,
    nearestDist: isFinite(nearestDist) ? nearestDist : null,
    entities: scanned,
    radius,
    dyLimit,
    approach,
    lastDist,
  });
}

// --- Чистые правила тревоги/эвакуации (вызываются из index.js в таймерах) ---

const THREAT_NOTIFY_COOLDOWN_MS = 12000;
const EVAC_CLEAR_MS = 3000;

/**
 * Размах руки — анимация, а не урон, даже если это собственный entity бота.
 * entityHurt из mineflayer@1.0.0 приходит для ЛЮБОГО entity — принимаем только
 * собственный. hpDrop — реальное снижение HP.
 */
function classifyDamageEvent(input) {
  const o = input || {};
  const self = !!(o.entity && o.botEntity &&
    (o.entity === o.botEntity || o.entity.id === o.botEntity.id));
  const source = String(o.source || '');
  const damage = source === 'entityHurt' ? self
    : source === 'hpDrop' ? !!o.hpDropped : false;
  return ok({ damage, self, source });
}

/** «Угроза: …» не чаще 12 с на ту же причину; первый удар/новая причина — сразу. */
function shouldNotifyThreat(input) {
  const o = input || {};
  const now = Number(o.now) > 0 ? Number(o.now) : Date.now();
  const lastAt = Number(o.lastWarnAt) > 0 ? Number(o.lastWarnAt) : 0;
  if (!o.reason) return ok({ notify: false, reason: 'нет причины' });
  if (o.confirmedHit) return ok({ notify: true, reason: 'подтверждённый удар' });
  if (o.reason !== o.lastReason) return ok({ notify: true, reason: 'новая причина' });
  if (now - lastAt >= THREAT_NOTIFY_COOLDOWN_MS) return ok({ notify: true, reason: 'кулдаун прошёл' });
  return ok({ notify: false, reason: 'кулдаун 12 с' });
}

/** Пока причина та же и эвакуация идёт — повторного старта НЕ делаем. */
function shouldStartEvacuation(input) {
  const o = input || {};
  if (!o.reason) return ok({ start: false, reason: 'нет причины' });
  if (o.evacActive && o.evacReason === o.reason) {
    return ok({ start: false, reason: 'та же причина, эвакуация уже идёт' });
  }
  return ok({ start: true, reason: 'новая эвакуация' });
}

/**
 * Слишком далеко до укрытия: пропуск эвакуации + cooldown.
 * skip=true, если dist != null && dist > maxDist и now >= (skipUntil||0)
 * (защита `now < skipUntil` в caller остаётся первым барьером).
 * nextSkipUntil = skip ? now + cooldownMs : (skipUntil||0); cooldownMs по
 * умолчанию 5000. Чистая функция, без side effects.
 */
function shouldSkipEvacuationFar(input) {
  const o = input || {};
  const dist = o.dist;
  const maxDist = Number(o.maxDist);
  const now = Number(o.now) || 0;
  const skipUntil = Number(o.skipUntil) || 0;
  const cooldownMs = o.cooldownMs == null
    ? 5000
    : (Number.isFinite(Number(o.cooldownMs)) ? Number(o.cooldownMs) : 5000);
  const skip = dist != null && dist > maxDist && now >= (skipUntil || 0);
  const nextSkipUntil = skip ? now + cooldownMs : (o.skipUntil || 0);
  return ok({ skip, nextSkipUntil });
}

/**
 * Апдейтер ветки «укрытие слишком далеко» для index.js.
 * Никаких side effects: навигация/autoGoal/navTarget/pendingOpen не трогаются,
 * state.mode не сбрасывается. При !skip возвращаются исходные поля.
 */
function applyEvacTooFarSkip(input) {
  const o = input || {};
  const state = o.state || {};
  const now = Number(o.now) || 0;
  const skipUntil = Number(o.skipUntil) || 0;
  const logAt = Number(o.logAt) || 0;
  const evacReason = o.evacReason;
  const evacClearSince = o.evacClearSince;
  const evacActive = !!o.evacActive;
  const survivalState = state.survivalState;
  const base = {
    nextSkipUntil: o.skipUntil || 0,
    evacActive,
    evacReason,
    evacClearSince,
    survivalState,
    shouldLog: false,
    logAt,
  };

  // Тот же первый барьер, что в index.js: в cooldown ничего не трогаем.
  if (now < skipUntil) return ok(Object.assign({ skip: false }, base, { nextSkipUntil: o.skipUntil || 0 }));

  const tooFar = shouldSkipEvacuationFar({
    dist: o.dist,
    maxDist: o.maxDist,
    now,
    skipUntil,
  });
  if (!tooFar.ok || !tooFar.data.skip) {
    return ok(Object.assign({ skip: false }, base, { nextSkipUntil: tooFar.ok ? tooFar.data.nextSkipUntil : (o.skipUntil || 0) }));
  }

  const shouldLog = now - logAt >= 5000;
  return ok({
    skip: true,
    nextSkipUntil: tooFar.data.nextSkipUntil,
    evacActive: false,
    evacReason: null,
    evacClearSince: 0,
    survivalState: 'idle',
    shouldLog,
    logAt: shouldLog ? now : logAt,
  });
}

/** Выход из эпизода: причина снята >=3 с И (в укрытии ИЛИ цель shelter жива). */
function shouldEndEvacuation(input) {
  const o = input || {};
  if (!o.evacActive) return ok({ end: false, reason: 'эвакуации нет' });
  const now = Number(o.now) > 0 ? Number(o.now) : Date.now();
  const since = Number(o.clearSince) > 0 ? Number(o.clearSince) : 0;
  if (!since || now - since < EVAC_CLEAR_MS) {
    return ok({ end: false, reason: 'причина снята менее 3 с' });
  }
  if (o.inShelter || o.hasShelterGoal) {
    return ok({ end: true, reason: o.inShelter ? 'в укрытии' : 'цель shelter ещё жива' });
  }
  return ok({ end: false, reason: 'вне укрытия, цель не задана' });
}

/** food=0 в укрытии: угрозу gag'им и даём ветке поедания приоритет. */
function shouldPrioritizeEating(input) {
  const o = input || {};
  const prioritize = o.food === 0 && !!o.inShelter;
  return ok({ prioritize, reason: prioritize ? 'food=0 в укрытии' : 'не голод в укрытии' });
}

/**
 * Критический ночной случай: безопасной еды НЕТ, токсичная есть, голод/HP
 * низкие и уже ночь (то же условие, что в index.js: t>=dusk || t<dawn).
 * Только здесь index.js включает allowToxic=true — иначе ранний отказ
 * eatBestFood ('only_toxic_food') увёл бы в «сумерки» без поедания.
 *
 * Приоритет выживания ВЫШЕ: реальная угроза (HP<=min, урон, моб) не даёт
 * токсичной ветке заглушить эвакуацию — подавляется только причина «сумерки».
 * После maxAttempts неудач ветка тоже отключается и обычная эвакуация
 * возобновляется, даже если токсичный предмет всё ещё в инвентаре.
 */
function shouldForceToxicFood(input) {
  const o = input || {};
  const tick = o.tickNow == null ? null : Number(o.tickNow);
  const dusk = Number(o.dusk);
  const dawn = Number(o.dawn);
  const night = tick != null && (
    (Number.isFinite(dusk) && tick >= dusk) || (Number.isFinite(dawn) && tick < dawn)
  );
  const food = o.food == null ? null : Number(o.food);
  const hp = o.hp == null ? null : Number(o.hp);
  const minFood = Number(o.minFood);
  const minHp = Number(o.minHp);
  const lowFood = food != null && Number.isFinite(minFood) && food <= minFood;
  const lowHp = hp != null && Number.isFinite(minHp) && hp <= minHp;
  // HP<=min — всегда эвакуация, даже если caller не передал reason.
  // «сумерки» — единственная причина, которую токсичная ветка вправе снять.
  const blockedByThreat = lowHp || (!!o.reason && o.reason !== 'сумерки');
  const maxAttempts = Number(o.maxAttempts);
  const attempts = Number(o.failedAttempts);
  const attemptsLeft = !Number.isFinite(maxAttempts) || !Number.isFinite(attempts) || attempts < maxAttempts;
  // lowHp сюда НЕ пускаем: при HP<=min сначала эвакуация, потом еда.
  const force = night && lowFood && !o.hasSafeFood && !!o.hasToxicFood &&
    !blockedByThreat && attemptsLeft;
  return ok({ force, night, lowFood, lowHp, blockedByThreat, attemptsLeft,
    reason: force ? 'ночь: только токсичная еда'
      : blockedByThreat ? 'угроза: эвакуация важнее поедания'
        : !attemptsLeft ? 'лимит неудачных попыток исчерпан'
          : 'не критический ночной случай' });
}

// Proactive return before dusk (task B). Conservative defaults: real walking ~4.3 blocks/sec ≈ 4.6 ticks/block.
// Env overrides (optional): BOT_PROACTIVE_SPEED_TPB (ticks per block), BOT_PROACTIVE_BUFFER_TICKS.
const PROACTIVE_SPEED_TICKS_PER_BLOCK = Number.isFinite(Number(process.env.BOT_PROACTIVE_SPEED_TPB))
  ? Number(process.env.BOT_PROACTIVE_SPEED_TPB)
  : 4.6; // ~4.3 blocks/sec real walking ≈ 4.6 ticks/block (conservative)
const PROACTIVE_BUFFER_TICKS = Number.isFinite(Number(process.env.BOT_PROACTIVE_BUFFER_TICKS))
  ? Number(process.env.BOT_PROACTIVE_BUFFER_TICKS)
  : 1500; // buffer ticks before dusk

function shouldStartProactiveReturn(input) {
  const o = input || {};
  const timeOfDay = o.timeOfDay;
  const duskTick = Number.isFinite(Number(o.duskTick)) ? Number(o.duskTick) : 12000;
  const dawnTick = Number.isFinite(Number(o.dawnTick)) ? Number(o.dawnTick) : -600;
  const shelterMaxDist = Number.isFinite(Number(o.shelterMaxDist)) ? Number(o.shelterMaxDist) : 256;
  const distToHome = o.distToHome;
  const speedTicksPerBlock = Number.isFinite(Number(o.speedTicksPerBlock)) ? Number(o.speedTicksPerBlock) : PROACTIVE_SPEED_TICKS_PER_BLOCK;
  const bufferTicks = Number.isFinite(Number(o.bufferTicks)) ? Number(o.bufferTicks) : PROACTIVE_BUFFER_TICKS;
  const alreadyAtShelter = o.alreadyAtShelter === true || (typeof distToHome === 'number' && Number.isFinite(distToHome) && distToHome <= 2.5);
  const alreadyReturning = o.alreadyReturning === true;
  const evacActive = o.evacActive === true;
  const survivalEvacuating = o.survivalState === 'evacuating';

  // Night-like by same rules as index.js: null or in night window
  const tNum = (timeOfDay == null || !Number.isFinite(Number(timeOfDay))) ? null : Number(timeOfDay);
  const isNightLike = tNum == null || (tNum >= duskTick || tNum < dawnTick);
  if (isNightLike) {
    return ok({ start: false, reason: tNum == null ? 'time_unknown' : 'night' });
  }
  if (evacActive || survivalEvacuating) {
    return ok({ start: false, reason: 'evac_active' });
  }
  if (alreadyReturning) {
    return ok({ start: false, reason: 'already_returning' });
  }
  if (alreadyAtShelter) {
    return ok({ start: false, reason: 'already_home' });
  }
  if (distToHome == null || !Number.isFinite(Number(distToHome))) {
    return ok({ start: false, reason: 'no_distance' });
  }
  const dist = Number(distToHome);
  if (dist > shelterMaxDist) {
    return ok({ start: false, reason: 'too_far_for_proactive' });
  }
  // ticksToDusk: in day window (not night), next dusk is at duskTick today
  const ticksToDusk = duskTick - tNum;
  if (ticksToDusk <= 0) {
    return ok({ start: false, reason: 'night_or_past_dusk' });
  }
  const etaTicks = dist * speedTicksPerBlock;
  const start = (etaTicks + bufferTicks) >= ticksToDusk;
  return ok({
    start,
    reason: start ? 'proactive_return' : 'time_ok',
    ticksToDusk,
    etaTicks,
    distToHome: dist,
  });
}

module.exports = {
  classify, isHostileMob, scanThreats,
  classifyDamageEvent, shouldNotifyThreat, shouldStartEvacuation,
  shouldSkipEvacuationFar, applyEvacTooFarSkip,
  shouldEndEvacuation, shouldPrioritizeEating, shouldForceToxicFood,
  shouldStartProactiveReturn,
  THREAT_NOTIFY_COOLDOWN_MS, EVAC_CLEAR_MS,
  PROACTIVE_SPEED_TICKS_PER_BLOCK, PROACTIVE_BUFFER_TICKS,
};
