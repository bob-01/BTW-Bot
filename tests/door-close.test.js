'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('../node_modules/vec3');
const skillDoorClose = require('../skills/door-close');
const { createDoorTransit } = require('../door-controller');

const DOOR = { position: new Vec3(706, 65, -2648) };
const HOME = new Vec3(704, 65, -2651);

function contract(result) {
  assert.equal(typeof result, 'object');
  assert.equal(typeof result.ok, 'boolean');
  if (result.ok === false) assert.equal(typeof result.reason, 'string');
  if (result.ok === true) assert.equal(typeof result.data, 'object');
  return result;
}

function baseDeps(position, overrides) {
  return Object.assign({
    bot: { entity: { position: Object.assign({}, position) } },
    door: DOOR,
    isTransitActive: () => false,
    // true = дверь открыта и её нужно закрыть; false = уже закрыта.
    isDoorAlreadyOpen: () => true,
    ensureDoorClosed: async () => true,
    setPending: () => {},
  }, overrides || {});
}

function trenchBot(position) {
  return {
    entity: { position: position.clone() },
    blockAt(p) {
      if (p.x === 705 || p.x === 707) return { type: 1, boundingBox: 'block' };
      if (p.x === 706 && p.z >= -2649 && p.z <= -2645) return { type: 0, boundingBox: 'empty' };
      return { type: 1, boundingBox: 'block' };
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r));
};

test('door-close: Rule 4 — stale meta=2 (закрыта), но дверь открыта нами → закрываем', async () => {
  let closedCalls = 0;
  let pending = null;
  const deps = baseDeps({ x: 706.5, y: 65, z: -2649.5 }, {
    hasCrossed: () => true,
    getDoorOpenedByUs: () => true,
    getDoorAssumedOpenByKey: () => true,
    isDoorAlreadyOpen: () => false, // stale meta=2, закрыта по модели
    waitFor: async () => true,
    ensureDoorClosed: async () => { closedCalls++; return true; },
    setPending: (v) => { pending = v; },
  });
  const r = contract(await skillDoorClose.closeDoorWhenClear('crossed', deps));
  assert.equal(r.ok, true);
  assert.equal(r.data.closed, true);
  assert.equal(closedCalls, 1, 'ensureDoorClosed вызван ровно 1 раз');
  assert.equal(pending, false);
});

test('door-close: дверь не наша / уже закрыта трекером → skip без клика', async () => {
  let mdcCalls = 0;
  let edcCalls = 0;
  let pending = null;
  const deps = baseDeps({ x: 706.5, y: 65, z: -2649.5 }, {
    hasCrossed: () => true,
    getDoorOpenedByUs: () => false,
    getDoorAssumedOpenByKey: () => false,
    isDoorAlreadyOpen: () => false,
    markDoorClosedByUs: () => { mdcCalls++; },
    ensureDoorClosed: async () => { edcCalls++; return true; },
    setPending: (v) => { pending = v; },
    waitFor: async () => true,
  });
  const r = contract(await skillDoorClose.closeDoorWhenClear('crossed', deps));
  assert.equal(r.ok, true);
  assert.equal(r.data.skipped, true);
  assert.equal(mdcCalls, 0, 'markDoorClosedByUs не вызван в skip-блоке');
  assert.equal(edcCalls, 0, 'ensureDoorClosed не вызван в skip-блоке');
  assert.equal(pending, false);
});

test('door-close: crossed на dist=1.2 → ждём выхода и закрываем (без stepBack)', async () => {
  const deps = baseDeps({ x: 706, y: 65, z: -2649 }, {
    hasCrossed: () => true,
    getDoorOpenedByUs: () => true,
    getDoorAssumedOpenByKey: () => true,
    isDoorAlreadyOpen: () => true,
  });
  const waits = [];
  let closed = 0;
  let stepped = 0;
  let pending = null;
  deps.waitFor = async (predicate, ms) => {
    waits.push(ms);
    // Через ~100 мс бот вышел из проёма, проверка станет истинной.
    deps.bot.entity.position = { x: 706, y: 65, z: -2650.2 };
    return !!predicate();
  };
  deps.stepBack = () => { stepped++; return { ok: true, data: { control: 'back' } }; };
  deps.ensureDoorClosed = async () => { closed++; return true; };
  deps.setPending = (v) => { pending = v; };

  const r = contract(await skillDoorClose.closeDoorWhenClear('crossed', deps));
  assert.equal(r.ok, true);
  assert.equal(r.data.closed, true);
  assert.equal(waits.length, 1);
  assert.ok(waits[0] >= 1500 && waits[0] <= 2000, `ожидание ${waits[0]} мс`);
  assert.equal(stepped, 0);
  assert.equal(closed, 1);
  assert.equal(pending, false);
});

test('door-close: из проёма stepBack (только back) и повтор ожидания', async () => {
  const deps = baseDeps({ x: 706, y: 65, z: -2648 }, {
    hasCrossed: () => true,
    getDoorOpenedByUs: () => true,
    getDoorAssumedOpenByKey: () => true,
    isDoorAlreadyOpen: () => true,
    ensureDoorClosed: async () => true,
  });
  const steps = [];
  const waits = [];
  let n = 0;
  deps.waitFor = async (predicate, ms) => {
    waits.push(ms);
    if (n++ === 0) return false; // первый опрос — бот ещё в проёме
    deps.bot.entity.position = { x: 706, y: 65, z: -2650 };
    return !!predicate();
  };
  deps.stepBack = (bot, ms) => {
    steps.push({ ms, jump: false });
    return { ok: true, data: { control: 'back', ms, jump: false } };
  };
  const r = contract(await skillDoorClose.closeDoorWhenClear('watchdog', deps));
  assert.equal(r.ok, true);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].jump, false);
  assert.equal(waits.length, 2);
  assert.equal(r.data.closed, true);
});

test('door-close: бот остался в проёме → fail + pending, клика нет', async () => {
  const deps = baseDeps({ x: 706, y: 65, z: -2648 }, {
    hasCrossed: () => true,
    getDoorOpenedByUs: () => true,
    getDoorAssumedOpenByKey: () => true,
    isDoorAlreadyOpen: () => true,
  });
  let closed = 0;
  let pending = null;
  deps.waitFor = async () => false;
  deps.stepBack = () => ({ ok: true, data: { control: 'back' } });
  deps.ensureDoorClosed = async () => { closed++; return true; };
  deps.setPending = (v) => { pending = v; };

  const r = contract(await skillDoorClose.closeDoorWhenClear('watchdog', deps));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'не отошёл');
  assert.equal(pending, true);
  assert.equal(closed, 0, 'вслепую дверь не трогаем');
});

test('door-close: без 0x35 закрытие не дублируется', async () => {
  const deps = baseDeps({ x: 706, y: 65, z: -2650 }, {
    hasCrossed: () => true,
    getDoorOpenedByUs: () => true,
    getDoorAssumedOpenByKey: () => true,
    isDoorAlreadyOpen: () => true,
  });
  let factoryTime = 5000;
  let closed = 0;
  deps.now = () => factoryTime;
  let sentAt = 0;
  deps.getLastCloseSentAt = () => sentAt;
  deps.setLastCloseSentAt = (t) => { sentAt = t; };
  deps.ensureDoorClosed = async () => { closed++; return false; }; // 0x35 не пришёл

  const one = contract(await skillDoorClose.closeDoorWhenClear('crossed', deps));
  assert.equal(one.ok, true);
  assert.equal(one.data.noMeta, true);
  factoryTime += 500;
  const two = contract(await skillDoorClose.closeDoorWhenClear('watchdog', deps));
  assert.equal(two.ok, true);
  assert.equal(two.data.skipped, true);
  assert.equal(closed, 1, 'один клик на закрытие, даже без подтверждения 0x35');
});

test('door-close: watchdog срабатывает только при pending и вне транзита/окна', () => {
  const args = { pending: false, transit: false, window: null };
  const d = {
    getPending: () => args.pending,
    isTransitActive: () => args.transit,
    get currentWindow() { return args.window; },
  };
  assert.equal(skillDoorClose.shouldRunWatchdog(d), false);
  args.pending = true;
  assert.equal(skillDoorClose.shouldRunWatchdog(d), true);
  args.transit = true;
  assert.equal(skillDoorClose.shouldRunWatchdog(d), false);
  args.transit = false;
  args.window = { id: 1 };
  assert.equal(skillDoorClose.shouldRunWatchdog(d), false);
  args.window = { id: 0 }; // инвентарь игрока — не блок, как в авто-поедании
  assert.equal(skillDoorClose.shouldRunWatchdog(d), true);
});

test('door-close: сбой ensureDoorClosed не роняет закрытие', async () => {
  const deps = baseDeps({ x: 706, y: 65, z: -2650 }, {
    hasCrossed: () => true,
    getDoorOpenedByUs: () => true,
    getDoorAssumedOpenByKey: () => true,
    isDoorAlreadyOpen: () => true,
    ensureDoorClosed: async () => { throw new Error('socket dead'); },
  });
  const r = contract(await skillDoorClose.closeDoorWhenClear('watchdog', deps));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'ошибка закрытия');
});

test('door-controller: finishCrossed закрывает даже на dist=1.2', async () => {
  const bot = trenchBot(new Vec3(706.5, 65, -2645.5)); // outside, 2.55 бл.
  const reasons = [];
  const extras = [];
  const active = [];
  let activeAtClose = null;
  let done = false;
  createDoorTransit({
    bot,
    log: () => {},
    sleep: async () => {},
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    navigateToOriginal: (point, params) => {
      bot.entity.position = new Vec3(point.x, point.y, point.z);
      params.onArrived();
    },
    stop: () => {},
    clearControls: () => {},
    setActive: (value) => { active.push(value); },
    ensureDoorOpen: async () => {},
    ensureDoorClosed: async () => { throw new Error('старый guard не должен сработать'); },
    doorClick: async () => 1,
    rememberOpenMeta: () => {},
    closeDoorWhenClear: async (reason, extra) => {
      reasons.push(reason);
      extras.push(extra);
      activeAtClose = active[active.length - 1];
    },
    drive: (pt) => {
      // Останавливаемся ровно в 1.2 бл. от двери — старый guard >1.2 тут молчал.
      bot.entity.position = pt.z === -2649.5
        ? new Vec3(706, pt.y, -2649.2) : new Vec3(pt.x, pt.y, pt.z);
    },
  })(new Vec3(HOME.x, HOME.y, HOME.z), () => { done = true; });
  await flush();
  assert.equal(done, true);
  assert.deepEqual(reasons, ['crossed'], 'closeDoorWhenClear вызван вместо dist>1.2');
  assert.ok(extras[0] && typeof extras[0].hasCrossed === 'function',
    'finishCrossed передаёт свежий hasCrossed как extra');
  assert.equal(extras[0].hasCrossed(), true, "closeDoorWhenClear('crossed', { hasCrossed: true })");
  assert.equal(activeAtClose, false, 'транзит снят до закрытия, иначе guard отложил бы его');
});

test('door-controller: fail без crossing → pending, без клика', async () => {
  const bot = trenchBot(new Vec3(706.5, 65, -2645.5));
  const reasons = [];
  let pending = 0;
  let failed = 0;
  let done = false;
  createDoorTransit({
    bot,
    log: () => {},
    sleep: async () => {},
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    navigateToOriginal: (point, params) => {
      bot.entity.position = new Vec3(point.x, point.y, point.z);
      params.onArrived();
    },
    stop: () => {},
    clearControls: () => {},
    setActive: () => {},
    ensureDoorOpen: async () => {},
    ensureDoorClosed: async () => { throw new Error('порог не пересечён — клик запрещён'); },
    doorClick: async () => null, // 0x35 не пришёл
    rememberOpenMeta: () => {},
    closeDoorWhenClear: async (reason) => { reasons.push(reason); },
    markDoorClosePending: () => { pending++; },
    onFailed: () => { failed++; },
    drive: () => {}, // бот не сдвинулся — порог не пересечён
  })(new Vec3(HOME.x, HOME.y, HOME.z), () => { done = true; });
  await flush();
  assert.equal(done, false);
  assert.deepEqual(reasons, []);
  assert.equal(pending, 1);
  assert.equal(failed, 1);
});

test('door-controller: fail после плоскости без запаса (pastPlane only) закрытия НЕ вызывает', async () => {
  const bot = trenchBot(new Vec3(706.5, 65, -2645.5));
  const reasons = [];
  let pending = 0;
  createDoorTransit({
    bot,
    log: () => {},
    sleep: async () => {},
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    navigateToOriginal: (point, params) => {
      bot.entity.position = new Vec3(point.x, point.y, point.z);
      params.onArrived();
    },
    stop: () => {},
    clearControls: () => {},
    setActive: () => {},
    ensureDoorOpen: async () => {},
    ensureDoorClosed: async () => {},
    doorClick: async () => null,
    rememberOpenMeta: () => {},
    closeDoorWhenClear: async (reason) => { reasons.push(reason); },
    markDoorClosePending: () => { pending++; },
    onFailed: () => {},
    // Бот за плоскостью, но без запаса CROSS_MARGIN: crossed=false, pastPlane=true.
    drive: () => { bot.entity.position = new Vec3(706, 65, -2647.6); },
  })(new Vec3(HOME.x, HOME.y, HOME.z), () => {});
  await flush();
  assert.deepEqual(reasons, [], 'pastPlane без пересечения не разрешает закрытие');
  assert.equal(pending, 1, 'только отложенное закрытие');
});
