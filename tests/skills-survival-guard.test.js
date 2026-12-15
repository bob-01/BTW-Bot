'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const skillSurvival = require('../skills/survival');
const skillInventory = require('../skills/inventory');

function contract(result) {
  assert.equal(typeof result, 'object');
  assert.equal(typeof result.ok, 'boolean');
  if (result.ok === false) assert.equal(typeof result.reason, 'string');
  if (result.ok === true) assert.equal(typeof result.data, 'object');
  return result;
}

// Минимальная модель цикла Survival Guard из index.js: все решения принимают
// РЕАЛЬНЫЕ функции skills/survival.js, а не regex по исходнику.
function makeGuardSim() {
  let now = 100000;
  const lastWarn = { threat: 0 };
  let lastReason = null;
  let evacActive = false;
  let evacReason = null;
  let evacClearSince = 0;
  const counters = { chats: 0, starts: 0, stops: 0 };
  return {
    counters,
    tick(options) {
      const o = options || {};
      now += 400;
      let reason = o.reason || null;
      // index.js использует стабильный ключ, а не текст с дистанцией.
      let reasonKey = o.reasonKey || reason;
      const eat = contract(skillSurvival.shouldPrioritizeEating({ food: o.food, inShelter: o.inShelter }));
      if (reason && eat.data.prioritize) {
        reason = null;
        reasonKey = null;
      }
      if (reason) {
        const start = contract(skillSurvival.shouldStartEvacuation({
          now, evacActive, evacReason, reason: reasonKey,
        }));
        if (start.data.start) {
          evacActive = true;
          evacReason = reasonKey;
          evacClearSince = 0;
          counters.stops++;
          counters.starts++;
          // Как в index.js: подтверждение — новый HP-drop или первое
          // обнаружение моба в эпизоде, но НЕ каждый тик его присутствия.
          const confirmedHit = !!o.confirmedHit || o.hpDropped === true ||
            (!!o.threatFromMob && start.data.start);
          const notify = contract(skillSurvival.shouldNotifyThreat({
            now, lastWarnAt: lastWarn.threat, reason: reasonKey,
            lastReason, confirmedHit,
          }));
          if (notify.data.notify) {
            counters.chats++;
            lastWarn.threat = now;
            lastReason = reason;
          }
        }
      } else if (evacActive) {
        if (!evacClearSince) evacClearSince = now;
        const done = contract(skillSurvival.shouldEndEvacuation({
          now, clearSince: evacClearSince,
          inShelter: !!o.inShelter, hasShelterGoal: !!o.hasShelterGoal,
        }));
        if (done.data.end) {
          evacActive = false;
          evacReason = null;
          evacClearSince = 0;
        }
      }
      return Object.assign({}, counters);
    },
  };
}

test('survival-guard: контракт { ok, reason?, data? } у новых правил', () => {
  contract(skillSurvival.classifyDamageEvent(null));
  contract(skillSurvival.shouldNotifyThreat(null));
  contract(skillSurvival.shouldStartEvacuation(null));
  contract(skillSurvival.shouldEndEvacuation(null));
  contract(skillSurvival.shouldPrioritizeEating(null));
  contract(skillSurvival.shouldForceToxicFood(null));
  assert.equal(skillSurvival.THREAT_NOTIFY_COOLDOWN_MS, 12000);
  assert.equal(skillSurvival.EVAC_CLEAR_MS, 3000);
});

test('survival-guard: swing arm своего entity НЕ урон, entityHurt — только свой', () => {
  const botEntity = { id: 7, type: 'player' };
  const ownSwing = contract(skillSurvival.classifyDamageEvent({
    source: 'entitySwingArm', entity: botEntity, botEntity,
  }));
  assert.equal(ownSwing.data.self, true);
  assert.equal(ownSwing.data.damage, false, 'размах руки не взводит lastHurtAt');

  const ownHurt = contract(skillSurvival.classifyDamageEvent({
    source: 'entityHurt', entity: { id: 7 }, botEntity,
  }));
  assert.equal(ownHurt.data.damage, true);
  const otherHurt = contract(skillSurvival.classifyDamageEvent({
    source: 'entityHurt', entity: { id: 55 }, botEntity,
  }));
  assert.equal(otherHurt.data.damage, false);
  assert.equal(contract(skillSurvival.classifyDamageEvent({ source: 'hpDrop', hpDropped: true })).data.damage, true);
  assert.equal(contract(skillSurvival.classifyDamageEvent({ source: 'hpDrop', hpDropped: false })).data.damage, false);
});

test('survival-guard: «Угроза» не чаще 12 с на ту же причину, удар и новая причина — сразу', () => {
  const base = { now: 100000, lastWarnAt: 100000, reason: 'получен урон', lastReason: 'получен урон' };
  assert.equal(contract(skillSurvival.shouldNotifyThreat(Object.assign({}, base, { now: 100400 }))).data.notify, false);
  assert.equal(contract(skillSurvival.shouldNotifyThreat(Object.assign({}, base, { now: 111999 }))).data.notify, false);
  assert.equal(contract(skillSurvival.shouldNotifyThreat(Object.assign({}, base, { now: 112000 }))).data.notify, true);
  // Первый подтверждённый удар моба — без ожидания кулдауна.
  assert.equal(contract(skillSurvival.shouldNotifyThreat(Object.assign({}, base, {
    now: 100400, confirmedHit: true,
  }))).data.notify, true);
  // Сменилась причина (появился моб) — тоже сразу.
  assert.equal(contract(skillSurvival.shouldNotifyThreat(Object.assign({}, base, {
    now: 100400, reason: 'моб #54 в 3.2 бл.',
  }))).data.notify, true);
  assert.equal(contract(skillSurvival.shouldNotifyThreat({ now: 100000 })).data.notify, false);
});

test('survival-guard: идемпотентный старт и выход из эпизода', () => {
  assert.equal(contract(skillSurvival.shouldStartEvacuation({
    now: 1, reason: 'сумерки', evacActive: true, evacReason: 'сумерки',
  })).data.start, false);
  assert.equal(contract(skillSurvival.shouldStartEvacuation({
    now: 1, reason: 'моб #54 в 3 бл.', evacActive: true, evacReason: 'сумерки',
  })).data.start, true);
  assert.equal(contract(skillSurvival.shouldStartEvacuation({ now: 1 })).data.start, false);

  assert.equal(contract(skillSurvival.shouldEndEvacuation({
    now: 13000, clearSince: 12000, evacActive: true, inShelter: true,
  })).data.end, false, 'причина снята менее 3 с');
  assert.equal(contract(skillSurvival.shouldEndEvacuation({
    now: 16000, clearSince: 12000, evacActive: true, inShelter: false, hasShelterGoal: false,
  })).data.end, false, 'вне укрытия и без цели');
  assert.equal(contract(skillSurvival.shouldEndEvacuation({
    now: 14999, clearSince: 12000, evacActive: true, inShelter: true,
  })).data.end, false, 'граница 2999 мс — ещё в эпизоде');
  assert.equal(contract(skillSurvival.shouldEndEvacuation({
    now: 15000, clearSince: 12000, evacActive: true, inShelter: true,
  })).data.end, true, 'граница 3000 мс — выход');
  assert.equal(contract(skillSurvival.shouldEndEvacuation({
    now: 16000, clearSince: 12000, evacActive: true, hasShelterGoal: true,
  })).data.end, true);
  assert.equal(contract(skillSurvival.shouldEndEvacuation({ now: 1 })).data.end, false);
});

test('survival-guard: food=0 в укрытии подавляет «Угроза» в пользу поедания', () => {
  assert.equal(contract(skillSurvival.shouldPrioritizeEating({ food: 0, inShelter: true })).data.prioritize, true);
  assert.equal(contract(skillSurvival.shouldPrioritizeEating({ food: 0, inShelter: false })).data.prioritize, false);
  assert.equal(contract(skillSurvival.shouldPrioritizeEating({ food: 5, inShelter: true })).data.prioritize, false);
});

test('survival-guard: allowToxic включается ТОЛЬКО ночью при критическом голоде и отсутствии безопасной еды', () => {
  const critical = {
    food: 5, hp: 16, tickNow: 13000, dusk: 12000, dawn: 0,
    minFood: 12, minHp: 12, hasSafeFood: false, hasToxicFood: true,
  };
  assert.equal(contract(skillSurvival.shouldForceToxicFood(critical)).data.force, true);
  // Утро до рассвета — та же ночь (условие index.js: t>=dusk || t<dawn).
  assert.equal(contract(skillSurvival.shouldForceToxicFood(Object.assign({}, critical,
    { tickNow: 3000, dawn: 6000 }))).data.force, true);
  // HP<=min блокирует токсичную ветку ДАЖЕ без явной причины (пример reviewer:
  // {food:0, hp:12, tickNow:13000}force===false) — сначала эвакуация.
  assert.equal(contract(skillSurvival.shouldForceToxicFood(Object.assign({}, critical,
    { food: 0, hp: 12, reason: undefined }))).data.force, false);
  assert.equal(contract(skillSurvival.shouldForceToxicFood(Object.assign({}, critical,
    { food: 30, hp: 10, reason: 'HP<=12' }))).data.force, false);
  // Сумерки — единственная причина, которую ветка вправе снять.
  assert.equal(contract(skillSurvival.shouldForceToxicFood(Object.assign({}, critical,
    { reason: 'сумерки' }))).data.force, true);
  assert.equal(contract(skillSurvival.shouldForceToxicFood(Object.assign({}, critical,
    { reason: 'моб #54 в 3 бл.' }))).data.force, false);
  // Лимит неудач: после 2 попыток токсичная ветка отключается.
  assert.equal(contract(skillSurvival.shouldForceToxicFood(Object.assign({}, critical,
    { failedAttempts: 2, maxAttempts: 2 }))).data.force, false);
  // День: токсичное НЕ разрешено.
  assert.equal(contract(skillSurvival.shouldForceToxicFood(Object.assign({}, critical,
    { tickNow: 6000 }))).data.force, false);
  // Сытость/HP в норме: токсичное НЕ разрешено.
  assert.equal(contract(skillSurvival.shouldForceToxicFood(Object.assign({}, critical,
    { food: 30, hp: 19 }))).data.force, false);
  // Есть безопасная еда — токсичную не трогаем.
  assert.equal(contract(skillSurvival.shouldForceToxicFood(Object.assign({}, critical,
    { hasSafeFood: true }))).data.force, false);
  // Нет времени (time=[-1,-1] → day обнулен) — ночью не считаем.
  assert.equal(contract(skillSurvival.shouldForceToxicFood(Object.assign({}, critical,
    { tickNow: null }))).data.force, false);
  // Токсичной еды нет — нечего разрешать.
  assert.equal(contract(skillSurvival.shouldForceToxicFood(Object.assign({}, critical,
    { hasToxicFood: false }))).data.force, false);
});

// Интеграционная модель ночного тика index.js: РЕАЛЬНЫЕ shouldForceToxicFood,
// shouldStartEvacuation, scanThreats и eatBestFood (включая earlyFail).
function makeToxicNightSim(items, options) {
  const o = options || {};
  const writes = [];
  const slots = Array.from({ length: 45 }, () => null);
  items.forEach((it) => { slots[it.slot] = it; });
  const bot = {
    quickBarSlot: 0,
    client: { write(id, params) { writes.push({ id, params }); } },
    entity: { position: { x: 0, y: 70, z: 0 } },
    entities: o.mobs || {},
    inventory: { items: () => items.slice(), slots },
  };
  if (!o.noClickWindow) bot.clickWindow = (slot, button, mode, cb) => cb(null);

  const sim = {
    bot, writes,
    eating: false, fails: 0, eaten: 0, evacStarts: 0, sawForce: false,
    now: 100000, evacActive: false, evacReason: null,
    tick(input) {
      const i = input || {};
      sim.now += 400;
      const hp = i.hp;
      const food = i.food;
      const tickNow = i.tickNow;
      let reason = null;
      let reasonKey = null;
      if (hp != null && hp <= 12) { reason = 'HP<=12'; reasonKey = reason; }
      const scan = contract(skillSurvival.scanThreats(bot, {
        center: bot.entity.position, radius: 12, dy: 4,
        passives: new Set(), hostileNames: new Set(), passiveNames: new Set(),
        itemNames: {}, approach: new Map(),
      }));
      if (!reason && scan.data.nearest) {
        reason = `моб ${scan.data.nearest.label} в 3 бл.`;
        reasonKey = `моб ${scan.data.nearest.label}`;
      }
      if (!reason && tickNow != null && tickNow >= 12000) {
        reason = 'сумерки';
        reasonKey = reason;
      }
      const rawReason = reason; // как в index.js — до gag'а food=0 в укрытии
      const eatFirst = contract(skillSurvival.shouldPrioritizeEating({ food, inShelter: !!i.inShelter }));
      if (reason && eatFirst.data.prioritize) { reason = null; reasonKey = null; }

      const toxic = (it) => skillInventory.TOXIC_FOOD_IDS.has(Number(it.type));
      const edible = (it) => !!skillInventory.isFood(it).data.food;
      const force = contract(skillSurvival.shouldForceToxicFood({
        food, hp, tickNow, dusk: 12000, dawn: 0, minFood: 12, minHp: 12,
        reason: rawReason, failedAttempts: sim.fails, maxAttempts: 2,
        hasSafeFood: items.some((it) => edible(it) && !toxic(it)),
        hasToxicFood: items.some((it) => edible(it) && toxic(it)),
      }));
      sim.sawForce = force.data.force;

      if (force.data.force && !sim.eating) {
        contract(skillInventory.eatBestFood(bot, {
          allowToxic: true,
          isEating: () => sim.eating,
          setEating: (v) => { sim.eating = v; },
          // Намеренно НЕ сбрасываем eating в callback: проверяем, что сам
          // eatBestFood снял флаг при earlyFail после setEating(true).
          onDone: (err) => {
            if (err) sim.fails++;
            else { sim.eaten++; sim.fails = 0; }
          },
          setTimeout: (fn) => { fn(); return 0; },
          holdMs: 1,
        }));
      }
      if (force.data.force && reason === 'сумерки') { reason = null; reasonKey = null; }

      if (reason) {
        const decision = contract(skillSurvival.shouldStartEvacuation({
          now: sim.now, evacActive: sim.evacActive, evacReason: sim.evacReason, reason: reasonKey,
        }));
        if (decision.data.start) {
          sim.evacActive = true;
          sim.evacReason = reasonKey;
          sim.evacStarts++;
        }
      }
      return sim;
    },
  };
  return sim;
}

test('survival-guard: ночь + только #367 + моб/HP<=12 → эвакуация вместо токсичного поедания', () => {
  const mob = { id: 12, type: 'mob', mobTypeId: 54,
    position: { x: 2, y: 70, z: 0 }, heldItem: { id: -1 } };
  const withMob = makeToxicNightSim([{ slot: 36, type: 367, count: 16 }], { mobs: { 12: mob } });
  withMob.tick({ hp: 16, food: 5, tickNow: 13000 });
  assert.equal(withMob.sawForce, false, 'моб блокирует токсичную ветку');
  assert.equal(withMob.evacStarts, 1, 'эвакуация стартует');
  assert.equal(withMob.eaten, 0);
  assert.deepEqual(withMob.writes, [], 'пакеты поедания не уходят');

  const lowHp = makeToxicNightSim([{ slot: 36, type: 367, count: 16 }]);
  lowHp.tick({ hp: 12, food: 5, tickNow: 13000 });
  assert.equal(lowHp.sawForce, false, 'HP<=12 блокирует токсичную ветку');
  assert.equal(lowHp.evacStarts, 1);
  assert.equal(lowHp.eaten, 0);
  assert.deepEqual(lowHp.writes, []);
});

test('survival-guard: ночь + 2 неудачных eatBestFood → эвакуация возобновляется', () => {
  // Еда не в панели и нет clickWindow → реальный earlyFail ПОСЛЕ setEating(true).
  const sim = makeToxicNightSim([{ slot: 5, type: 367, count: 16 }], { noClickWindow: true });
  for (let n = 0; n < 2; n++) {
    sim.tick({ hp: 16, food: 5, tickNow: 13000 });
    assert.equal(sim.fails, n + 1);
    assert.equal(sim.eating, false, 'earlyFail снимает eating=false');
    assert.equal(sim.evacStarts, 0);
  }
  sim.tick({ hp: 16, food: 5, tickNow: 13000 });
  assert.equal(sim.sawForce, false, 'лимит попыток исчерпан');
  assert.equal(sim.evacStarts, 1, 'обычная эвакуация возобновлена');
  assert.deepEqual(sim.writes, [], 'ни одной отправки 0x10/0x0f');
});

test('survival-guard: ночь + только #367 без угрозы → токсичное съедается', () => {
  const sim = makeToxicNightSim([{ slot: 36, type: 367, count: 16 }]);
  sim.tick({ hp: 16, food: 5, tickNow: 13000 });
  assert.equal(sim.sawForce, true);
  assert.equal(sim.eaten, 1);
  assert.equal(sim.eating, false);
  assert.equal(sim.fails, 0);
  assert.equal(sim.evacStarts, 0, '«сумерки» сняты только при успешном поедании');
  assert.deepEqual(sim.writes.map((w) => w.id), [0x10, 0x0f]);
  assert.equal(sim.writes[1].params.heldItem.id, 367);
});

test('survival-guard: 30 тиков одной причины → ровно 1 chat и 1 startAuto', () => {
  const sim = makeGuardSim();
  for (let i = 0; i < 30; i++) {
    sim.tick({ reason: 'получен урон', inShelter: false, hasShelterGoal: true, food: 30 });
  }
  assert.deepEqual(sim.counters, { chats: 1, starts: 1, stops: 1 });
  // Причина снята ≥3 с и бот в укрытии — эпизод закрыт, новая причина снова
  // даёт один старт и мгновенный чат.
  for (let i = 0; i < 10; i++) {
    sim.tick({ inShelter: true, hasShelterGoal: true, food: 30 });
  }
  sim.tick({ reason: 'моб #54 в 3.2 бл.', inShelter: true, confirmedHit: true, food: 30 });
  assert.deepEqual(sim.counters, { chats: 2, starts: 2, stops: 2 });
});

test('survival-guard: swing arm собственного entity не взводит тревогу за 30 тиков', () => {
  const sim = makeGuardSim();
  const botEntity = { id: 7, type: 'player' };
  for (let i = 0; i < 30; i++) {
    const swing = contract(skillSurvival.classifyDamageEvent({
      source: 'entitySwingArm', entity: i % 2 ? botEntity : { id: 7 }, botEntity,
    }));
    assert.equal(swing.data.damage, false);
    // В index.js причина «получен урон» ставится только если lastHurtAt
    // выставлен реальным уроном; swing его НЕ трогает.
    sim.tick({ reason: swing.data.damage ? 'получен урон' : null,
      inShelter: true, hasShelterGoal: false, food: 30 });
  }
  assert.deepEqual(sim.counters, { chats: 0, starts: 0, stops: 0 });
});

test('survival-guard: моб с меняющейся дистанцией — 1 чат/1 старт; новый тип и hpDrop — сразу', () => {
  // Дистанция 12→9→6→3 меняется каждый 400-мс тик, но ключ причины тот же.
  const sim = makeGuardSim();
  for (const d of [12, 9, 6, 3]) {
    sim.tick({
      reason: `моб #54 в ${d.toFixed(1)} бл.`,
      reasonKey: 'моб #54',
      threatFromMob: true,
      inShelter: false, hasShelterGoal: true, food: 30,
    });
  }
  assert.deepEqual(sim.counters, { chats: 1, starts: 1, stops: 1 },
    'повторные тики того же моба НЕ перезапускают навигацию и не спамят чат');

  // Моб другого типа — новый ключ, новый эпизод и мгновенный чат.
  sim.tick({
    reason: 'моб #55 в 4.0 бл.', reasonKey: 'моб #55', threatFromMob: true,
    inShelter: false, hasShelterGoal: true, food: 30,
  });
  assert.deepEqual(sim.counters, { chats: 2, starts: 2, stops: 2 });

  // Первый реальный HP-drop даёт мгновенный чат и старт shelter.
  const hitSim = makeGuardSim();
  hitSim.tick({
    reason: 'получен урон', reasonKey: 'получен урон', hpDropped: true,
    inShelter: false, hasShelterGoal: true, food: 30,
  });
  assert.deepEqual(hitSim.counters, { chats: 1, starts: 1, stops: 1 });
});
