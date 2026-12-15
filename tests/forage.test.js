'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Vec3 } = require('../node_modules/vec3');
const {
  doorGeometry, fallbackDoorGeometry, sideOfDoor, isAtStaging, hasCrossed,
  forageExit, createDoorTransit, DOOR_OPEN_REACH,
} = require('../door-controller');
const { shouldSendDoorClick, closeDoorWhenClear } = require('../skills/door-close');

const DOOR = { position: new Vec3(706, 65, -2648) };
const HOME = new Vec3(704, 65, -2651);

function trenchBot(position) {
  return {
    entity: { position: position.clone() },
    // Стенки X=705/707 — камень #1; ось траншеи X=706 — воздух #0.
    blockAt(p) {
      if (p.x === 705 || p.x === 707) return { type: 1, boundingBox: 'block' };
      if (p.x === 706 && p.z >= -2649 && p.z <= -2645) return { type: 0, boundingBox: 'empty' };
      return { type: 1, boundingBox: 'block' };
    },
  };
}

function makeTransit(bot, drive, logs, moveOnStaging = true) {
  return createDoorTransit({
    bot,
    log: (line) => logs.push(line),
    sleep: async () => {},
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    navigateToOriginal: (point, params) => {
      logs.push(`A*: ${point.x},${point.y},${point.z}`);
      if (moveOnStaging) bot.entity.position = new Vec3(point.x, point.y, point.z);
      params.onArrived();
    },
    stop: () => {},
    clearControls: () => {},
    setActive: () => {},
    ensureDoorOpen: async () => { logs.push('open'); },
    ensureDoorClosed: async () => { logs.push('close'); },
    doorClick: async () => 1,
    rememberOpenMeta: () => {},
    drive,
  });
}

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

test('ось прохода — по центру 1-блочной траншеи, а не диагональ home→door', () => {
  const geom = doorGeometry(trenchBot(new Vec3(710, 68, -2652)), DOOR, HOME);
  assert.equal(geom.axis, 'z');
  assert.equal(geom.center.x, 706.5);
  assert.equal(geom.outside.x, 706.5);
  assert.equal(geom.inside.x, 706.5);
  assert.equal(geom.outside.z, -2645.5);
  assert.equal(geom.inside.z, -2649.5);
  assert.ok(Math.hypot(geom.outside.x - HOME.x, geom.outside.z - HOME.z) >
    Math.hypot(geom.inside.x - HOME.x, geom.inside.z - HOME.z));
});

test('опорная точка требует спуска до уровня проёма: Y=65.94 не принимается', () => {
  const staging = new Vec3(706.5, 65, -2645.5);
  // watch-doorfix-live.log 17:16:46: разница 0.94 бл. больше нового допуска —
  // cross() не должен стартовать, пока бот не сошёл в траншею.
  assert.equal(isAtStaging(new Vec3(706.5, 65.94, -2645.5), staging), false);
  assert.equal(isAtStaging(new Vec3(706.5, 67, -2645.5), staging), false);
  assert.equal(isAtStaging(new Vec3(706.5, 65, -2645.5), staging), true); // Y=65 сохранён
  assert.equal(isAtStaging(new Vec3(710, 68, -2652), staging), false);
  // Явный старый допуск оставлен в сигнатуре для легаси-вызовов.
  assert.equal(isAtStaging(new Vec3(706.5, 67, -2645.5), staging, 1.5), false);
  assert.equal(isAtStaging(new Vec3(706.5, 67, -2645.5), staging, 3.5), true);
});

test('пересечение порога входом и выходом', () => {
  assert.equal(hasCrossed(new Vec3(706.5, 65, -2649.5), HOME, true), true);
  assert.equal(hasCrossed(new Vec3(706.4, 65, -2646), HOME, true), false);
  assert.equal(hasCrossed(new Vec3(706.5, 65, -2645.5), HOME, false), true);
  assert.equal(hasCrossed(new Vec3(706.4, 65, -2648), HOME, false), false);
});

test('forage leaving -> outside по осевой точке, без диагонали в стену', () => {
  const bot = trenchBot(new Vec3(706.5, 65, -2649.5)); // внутри укрытия
  const exit = forageExit(bot, DOOR, HOME);
  assert.ok(exit);
  assert.equal(exit.outsidePoint.x, 706.5);
  assert.equal(exit.outsidePoint.z, -2645.5);
  // Пока в проёме — фаза leaving не завершается, даже если dHome > 4.2.
  assert.equal(exit.isOutside(new Vec3(706.5, 65, -2649.5)), false);
  assert.equal(exit.isOutside(new Vec3(706.5, 65, -2647)), false);
  // За порогом и дальше чем 1.2 бл. от двери — outside.
  assert.equal(exit.isOutside(new Vec3(706.5, 65, -2645.5)), true);
});

test('вход: сначала A* к опоре, затем осевой проход через центр двери', async () => {
  const bot = trenchBot(new Vec3(710, 68, -2652));
  const calls = [];
  const logs = [];
  let done = false;
  const drive = (pt) => {
    calls.push(`${pt.x},${pt.z}`);
    bot.entity.position = new Vec3(pt.x, pt.y, pt.z);
  };
  makeTransit(bot, drive, logs)(
    new Vec3(HOME.x, HOME.y, HOME.z),
    () => { done = true; });
  await flush();
  assert.ok(logs.some((l) => l.startsWith('A*: 706.5,65,-2645.5')));
  assert.ok(calls.includes('706.5,-2647.5'), 'должен пройти через центр проёма');
  assert.ok(calls.includes('706.5,-2649.5'), 'должен выйти внутрь укрытия');
  assert.equal(done, true);
});

test('выход: опора внутри, проход наружу через ту же ось X=706.5', async () => {
  const bot = trenchBot(new Vec3(706.5, 65, -2649.5));
  const calls = [];
  const logs = [];
  let done = false;
  const drive = (pt) => {
    calls.push(`${pt.x},${pt.z}`);
    bot.entity.position = new Vec3(pt.x, pt.y, pt.z);
  };
  makeTransit(bot, drive, logs)(new Vec3(710, 68, -2652), () => { done = true; });
  await flush();
  assert.ok(logs.some((l) => l.includes('опора 706.5,65,-2649.5')));
  assert.ok(calls.includes('706.5,-2647.5'));
  assert.ok(calls.includes('706.5,-2645.5'));
  assert.equal(done, true);
});

test('при недостигнутой опоре A* через дверь не запускается', async () => {
  const bot = trenchBot(new Vec3(710, 68, -2652)); // остался далеко
  const logs = [];
  const calls = [];
  let done = false;
  makeTransit(bot, (pt) => { calls.push(pt); }, logs, false)(
    new Vec3(HOME.x, HOME.y, HOME.z), () => { done = true; });
  await flush();
  assert.equal(done, false);
  assert.equal(calls.length, 0);
  assert.ok(!logs.some((l) => l.includes('активный спуск')),
    'далеко от опоры активный спуск не запускается');
  assert.ok(logs.some((l) => l.includes('A* через дверь запрещён')));
});

test('старт на Y=65.94 над опорой: drive(staging) до входа в проём, затем cross продолжается', async () => {
  // watch-doorfix-live.log 17:16:46: A* «прибыл» по XZ, но Y остался 65.9.
  // Старый допуск 3.5 пускал cross() сразу — бот колотился в борт траншеи.
  const start = new Vec3(706.5, 65.94, -2645.5);
  const staging = new Vec3(706.5, 65, -2645.5);
  const bot = trenchBot(start.clone());
  const order = [];
  const logs = [];
  let done = false;
  createDoorTransit({
    bot,
    log: (line) => logs.push(line),
    sleep: async () => { order.push('sleep'); },
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    // A* сообщил о прибытии, физически опуститься сам не смог.
    navigateToOriginal: (point, params) => {
      order.push(`A*:${point.z}`);
      params.onArrived();
    },
    stop: () => {},
    clearControls: () => {},
    setActive: () => {},
    isDoorAlreadyOpen: () => false,
    ensureDoorOpen: async () => { order.push('open'); return true; },
    ensureDoorClosed: async () => { order.push('close'); },
    doorClick: async () => { order.push('click'); return 3; },
    rememberOpenMeta: () => { order.push('meta'); },
    drive: (pt, ms) => {
      order.push(`drive:${pt.z}:${ms}`);
      // Активный спуск к опоре физически снимает бота с борта на y=65.
      if (pt.x === staging.x && pt.z === staging.z) {
        bot.entity.position = new Vec3(pt.x, staging.y, pt.z);
      } else {
        bot.entity.position = pt.clone();
      }
    },
  })(new Vec3(HOME.x, HOME.y, HOME.z), () => { done = true; });
  await flush();
  assert.equal(order[0], 'A*:-2645.5');
  assert.ok(order.indexOf('click') < order.indexOf('drive:-2645.5:1000'),
    'широкий ранний клик до активного спуска');
  assert.ok(order.findIndex((x) => x.startsWith('drive:-2647.5')) >
    order.indexOf('drive:-2645.5:1000'),
  'центр проёма только после активного спуска');
  assert.ok(logs.some((l) => l.includes('активный спуск')), 'спуск залогирован');
  assert.ok(logs.some((l) => l.includes('у опоры X=706.5, Y=65.0')),
    'после спуска atStaging=true и cross() продолжается');
  assert.equal(done, true, 'проход завершён без fall back / fail');
});

test('ранний doorClick до спуска: dist<=4.5, ровно один клик до первого drive', async () => {
  const staging = new Vec3(706.5, 65, -2645.5);
  const start = new Vec3(706.5, 65.92, -2644.6); // dist до двери 3.44 <= 4.5
  const bot = trenchBot(start.clone());
  const order = [];
  const logs = [];
  let clicks = 0;
  createDoorTransit({
    bot,
    log: (line) => logs.push(line),
    sleep: async () => {},
    waitFor: async (predicate) => { bot.entity.onGround = true; return predicate(); },
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    navigateToOriginal: (point, params) => { order.push('A*'); params.onArrived(); },
    stop: () => {},
    clearControls: () => {},
    setActive: () => {},
    isDoorAlreadyOpen: () => false,
    ensureDoorOpen: async () => { order.push('open'); return true; },
    ensureDoorClosed: async () => {},
    doorClick: async (intent) => { clicks++; order.push(`click:${intent}`); return 3; },
    rememberOpenMeta: () => {},
    drive: (pt, ms) => {
      order.push(`drive:${pt.z}:${ms}`);
      bot.entity.position = new Vec3(pt.x, staging.y, pt.z);
    },
  })(new Vec3(HOME.x, HOME.y, HOME.z), () => {});
  await flush();
  assert.equal(clicks, 1, 'один клик на радиусе 4.5, без дубля на опоре');
  assert.equal(order.indexOf('click:open') < order.findIndex((x) => x.startsWith('drive:')), true,
    'клик до первого drive');
  assert.ok(logs.some((l) => l.includes('ранний клик до спуска')), 'широкий ранний клик залогирован');
});

test('спуск при onGround=false: ожидание, stepBack после первого drive и повтор к центру', async () => {
  for (const lands of [false, true]) {
    const staging = new Vec3(706.5, 65, -2645.5);
    const bot = trenchBot(new Vec3(706.5, 65.92, -2644.32));
    bot.entity.onGround = false;
    const order = [];
    const logs = [];
    createDoorTransit({
      bot,
      log: (line) => logs.push(line),
      sleep: async () => { order.push('sleep'); },
      waitFor: async (predicate, ms) => {
        order.push(`wait:${ms}`);
        if (lands) { bot.entity.onGround = true; return predicate(); }
        return false; // 800 мс прошли, бот так и висит над краем
      },
      getDoor: () => DOOR,
      getSafePoint: () => HOME,
      navigateToOriginal: (point, params) => {
        order.push('A*');
        params.onArrived();
      },
      stop: () => {},
      clearControls: () => { order.push('clear'); },
      stepBack: (b, ms) => { order.push(`stepBack:${ms}`); return { ok: true }; },
      setActive: () => {},
      isDoorAlreadyOpen: () => false,
      ensureDoorOpen: async () => true,
      ensureDoorClosed: async () => {},
      doorClick: async () => 3,
      rememberOpenMeta: () => {},
      drive: (pt, ms) => {
        order.push(`drive:${pt.z}:${ms}`);
        if (lands) {
          bot.entity.position = new Vec3(pt.x, staging.y, pt.z);
        } else {
          // Сдвинулся на 0.2 бл. — moved>0.05, но до опоры не дошёл.
          bot.entity.position = new Vec3(pt.x, bot.entity.position.y,
            bot.entity.position.z + (pt.z < bot.entity.position.z ? -0.2 : 0.2));
        }
      },
    })(new Vec3(HOME.x, HOME.y, HOME.z), () => {});
    await flush();
    assert.equal(order.filter((x) => x === 'wait:800').length, 1,
      'короткое ожидание onGround перед спуском');
    assert.ok(order.indexOf('wait:800') < order.indexOf('drive:-2645.5:1000'),
      'drive идёт после ожидания, но не зависит от его результата');
    assert.equal(logs.filter((l) => l.includes('карта блоков 3x3')).length, 1,
      'карта блоков логируется один раз за проход');
    if (!lands) {
      assert.ok(logs.some((l) => l.includes('спуск при onGround=false')),
        'падение залогировано');
      assert.ok(order.includes('clear'), 'control сброшен перед повтором');
      assert.ok(logs.some((l) => l.includes('moved=0.2')), 'сдвиг был, но условия moved<0.05 нет');
      assert.ok(order.includes('stepBack:200'), 'stepBack после первого drive при moved>0.05');
      assert.ok(order.includes('drive:-2647.5:700'), 'повторный drive идёт к центру проёма');
    } else {
      assert.ok(logs.some((l) => l.includes('активный спуск к опоре')));
      assert.ok(!order.includes('stepBack:200'), 'без застоя back не нужен');
    }
  }
});

test('при провале прохода done() не вызывается', async () => {
  const bot = trenchBot(new Vec3(706.5, 65, -2645.5));
  const logs = [];
  let done = false;
  makeTransit(bot, () => {}, logs)(
    new Vec3(HOME.x, HOME.y, HOME.z), () => { done = true; });
  await flush();
  assert.equal(done, false);
  assert.ok(logs.some((l) => l.includes('порог не пересечён после 2 попыток, A* не запускаю')));
});

test('сторона двери по плоскости проёма: точка в проёме однозначна', () => {
  const geom = doorGeometry(trenchBot(new Vec3(706.5, 65, -2648.3)), DOOR, HOME);
  assert.ok(geom);
  const homeSide = sideOfDoor(HOME, DOOR, HOME, geom);
  assert.equal(homeSide, 'inside');
  assert.equal(sideOfDoor(new Vec3(706.5, 65, -2648.3), DOOR, HOME, geom), homeSide);
  // Две опорные точки лежат по разные стороны плоскости z = door.z + 0.5.
  assert.equal(sideOfDoor(new Vec3(706.5, 65, -2645.5), DOOR, HOME, geom), 'outside');
  assert.equal(sideOfDoor(new Vec3(706.5, 65, -2649.5), DOOR, HOME, geom), 'inside');
  assert.equal(sideOfDoor(null, DOOR, HOME, geom), null);
});

test('из проёма -2648.3: !come наружу и !shelter внутрь через fallback', async () => {
  const scenarios = [
    { name: '!come', target: new Vec3(705, 67, -2637), farZ: -2645.5 },
    { name: '!shelter', target: new Vec3(HOME.x, HOME.y, HOME.z), farZ: -2649.5 },
  ];
  for (const scenario of scenarios) {
    const bot = trenchBot(new Vec3(706.5, 65, -2648.3));
    const calls = [];
    const logs = [];
    let done = false;
    const drive = (pt) => {
      calls.push(`${pt.z}`);
      bot.entity.position = pt.clone();
    };
    // Как в логе: A* до опоры упирается в створку, бот остаётся в проёме.
    makeTransit(bot, drive, logs, false)(scenario.target, () => { done = true; });
    await flush();
    assert.ok(logs.includes('open'), `${scenario.name}: дверь должна быть открыта`);
    assert.ok(calls.includes('-2647.5'), `${scenario.name}: проход через центр`);
    assert.ok(calls.includes(`${scenario.farZ}`), `${scenario.name}: выход на нужную сторону`);
    assert.equal(done, true, `${scenario.name}: команда должна завершиться`);
    assert.equal(logs.some((l) => l.includes('A* через дверь запрещён')), false,
      `${scenario.name}: запрет A* насквозь не должен срабатывать`);
  }
});

test('границы 2.2 бл.: мгновенный клик на 2.2 и в полосе 1.8–2.2, обычный путь на 2.21', async () => {
  // Поведенческий тест: порядок вызовов в моках, без проверки текста логов.
  // ensureDoorOpen эмулирует РЕАЛЬНЫЙ guard из index.js: дальше DOOR_OPEN_REACH
  // возвращает false и клика нет. Если пороги разойдутся — клик исчезнет и тест упадёт.
  function transitAt(start) {
    const bot = trenchBot(start.clone());
    const order = [];
    let completed = false;
    const transit = createDoorTransit({
      bot,
      log: () => {},
      sleep: async () => { order.push('sleep'); },
      getDoor: () => DOOR,
      getSafePoint: () => HOME,
      navigateToOriginal: (point, params) => {
        order.push('A*');
        bot.entity.position = new Vec3(point.x, point.y, point.z);
        params.onArrived();
      },
      stop: () => {},
      clearControls: () => {},
      setActive: () => {},
      ensureDoorOpen: async () => {
        const p = bot.entity.position;
        if (Math.hypot(p.x - DOOR.position.x, p.z - DOOR.position.z) > DOOR_OPEN_REACH) {
          return false;
        }
        order.push('open');
        return 1;
      },
      ensureDoorClosed: async () => { order.push('close'); },
      doorClick: async () => 1,
      rememberOpenMeta: () => { order.push('meta'); },
      drive: (pt) => {
        order.push('drive');
        const cur = bot.entity.position;
        bot.entity.position = new Vec3(
          cur.x + Math.sign(pt.x - cur.x), cur.y,
          cur.z + Math.sign(pt.z - cur.z));
      },
    });
    transit(new Vec3(HOME.x, HOME.y, HOME.z), () => { completed = true; });
    return { order, completed: () => completed };
  }
  // Точка внутри укрытия на точном расстоянии d по оси Z от двери.
  const insideAt = (d) => new Vec3(DOOR.position.x, DOOR.position.y, DOOR.position.z - d);

  // Ровно 2.2: мгновенный клик до A* и до первого drive.
  {
    const { order } = transitAt(insideAt(2.2));
    await flush();
    assert.equal(order[0], 'open', 'dist=2.2: клик должен быть мгновенным');
    assert.ok(order.indexOf('open') < order.indexOf('A*'), 'клик до A* к опоре');
    assert.ok(order.indexOf('open') < order.indexOf('drive'), 'клик до первого drive');
    assert.ok(order.includes('meta'), 'openMeta запоминается после клика');
  }

  // Полоса 1.8–2.2 (2.06): реальный guard не должен отсекать клик.
  {
    const { order } = transitAt(insideAt(2.06));
    await flush();
    assert.equal(order[0], 'open', 'dist=2.06: guard не должен отсекать клик');
    assert.ok(order.indexOf('open') < order.indexOf('drive'), 'клик до первого drive');
    assert.ok(order.includes('meta'), 'openMeta запоминается после клика');
  }

  // Чуть дальше 2.2: мгновенного клика нет, первым остаётся A*.
  {
    const { order } = transitAt(insideAt(2.21));
    await flush();
    assert.equal(order[0], 'A*', 'dist=2.21: первым остаётся A* к опоре');
    assert.ok(order.indexOf('drive') !== -1, 'обычный путь через drive сохранён');
    assert.ok(order.indexOf('open') > order.indexOf('drive'),
      'dist=2.21: клик только после прохода через drive');
  }

  // Дальний старт: поведение через staging-опору не изменилось.
  {
    const { order } = transitAt(new Vec3(710, 68, -2652));
    await flush();
    assert.equal(order[0], 'A*');
    assert.ok(order.indexOf('drive') !== -1);
    assert.ok(order.indexOf('open') > order.indexOf('drive'));
  }
});

test('вход из outside=2.55 бл.: doorClick до первого drive(700) и без повтора', async () => {
  // Поведенческий тест эпизода 10:54:53→10:54:57 / 12:33:30→12:33:35.
  // Опора outside (706.5,65,-2645.5) дальше DOOR_OPEN_REACH=2.2, поэтому
  // ensureDoorOpen() из-за guard в index.js клик не даст — открытие должно
  // прийти прямым doorClick() до цикла drive к staging.
  const start = new Vec3(706.5, 65, -2645.5);
  const expectedDist = Math.hypot(start.x - DOOR.position.x, start.z - DOOR.position.z);
  assert.ok(expectedDist > DOOR_OPEN_REACH && expectedDist < 4.5); // 2.55 бл.
  const bot = trenchBot(start.clone());
  const order = [];
  const clickDists = [];
  let done = false;
  createDoorTransit({
    bot,
    log: () => {},
    sleep: async () => { order.push('sleep'); },
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    navigateToOriginal: (point, params) => {
      order.push('A*');
      bot.entity.position = new Vec3(point.x, point.y, point.z);
      params.onArrived();
    },
    stop: () => {},
    clearControls: () => {},
    setActive: () => {},
    // Дверь закрыта: уже открытой не считаем (как guard index.js:714-715).
    isDoorAlreadyOpen: () => false,
    // Реальный guard: на 2.55 бл. возвращает false, клика НЕТ.
    ensureDoorOpen: async () => { order.push('open'); return false; },
    ensureDoorClosed: async () => { order.push('close'); },
    doorClick: async () => {
      const p = bot.entity.position;
      const d = Math.hypot(p.x - DOOR.position.x, p.z - DOOR.position.z);
      if (d > 4.5) return null; // реальный лимит doorClick из index.js:689-691
      clickDists.push(d);
      order.push('click');
      return 3;
    },
    rememberOpenMeta: () => { order.push('meta'); },
    drive: (pt, ms) => {
      order.push(`drive${ms}`);
      bot.entity.position = new Vec3(pt.x, pt.y, pt.z);
    },
  })(new Vec3(HOME.x, HOME.y, HOME.z), () => { done = true; });
  await flush();
  assert.equal(done, true);
  assert.equal(order.indexOf('click'), 0, 'ранний клик должен быть первым действием');
  assert.ok(order.indexOf('click') < order.indexOf('drive700'),
    'doorClick обязан произойти до первого drive(...,700)');
  assert.equal(order.filter((x) => x === 'click').length, 1,
    'earlyOpen не должен допустить повторного клика');
  assert.equal(clickDists.length, 1, 'дистанция 2.55 попадает в лимит 4.5 бл.');
  assert.equal(clickDists[0], expectedDist, 'клик выполнен с опоры на 2.55 бл.');
  assert.ok(order.indexOf('meta') > order.indexOf('click'), 'meta запоминается после клика');
});

test('выход из inside=1.58 бл.: новый ранний клик не дублирует открытие', async () => {
  // На выходе !come опора внутри уже в радиусе 2.2: открытие идёт через
  // ensureDoorOpen() в старте, и entering=false не должен добавить второй клик.
  const start = new Vec3(706.5, 65, -2649.5);
  const d = Math.hypot(start.x - DOOR.position.x, start.z - DOOR.position.z);
  assert.ok(d <= DOOR_OPEN_REACH); // 1.58 бл.
  const bot = trenchBot(start.clone());
  const order = [];
  let clicks = 0;
  let remembered = null;
  const doorClickImpl = async () => {
    const p = bot.entity.position;
    if (Math.hypot(p.x - DOOR.position.x, p.z - DOOR.position.z) > 4.5) return null;
    clicks++;
    order.push('click');
    return 5;
  };
  let done = false;
  createDoorTransit({
    bot,
    log: () => {},
    sleep: async () => { order.push('sleep'); },
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    navigateToOriginal: (point, params) => {
      order.push('A*');
      bot.entity.position = new Vec3(point.x, point.y, point.z);
      params.onArrived();
    },
    stop: () => {},
    clearControls: () => {},
    setActive: () => {},
    isDoorAlreadyOpen: () => false,
    // Эмуляция ensureDoorOpen из index.js: один клик + запоминание meta.
    ensureDoorOpen: async () => {
      if (remembered != null) return true;
      order.push('open');
      const meta = await doorClickImpl();
      if (meta != null) remembered = meta;
      return true;
    },
    ensureDoorClosed: async () => { order.push('close'); },
    doorClick: doorClickImpl,
    rememberOpenMeta: (meta) => { remembered = meta; order.push('meta'); },
    drive: (pt, ms) => {
      order.push(`drive${ms}`);
      bot.entity.position = new Vec3(pt.x, pt.y, pt.z);
    },
  })(new Vec3(710, 68, -2652), () => { done = true; });
  await flush();
  assert.equal(done, true);
  assert.equal(clicks, 1, 'ровно один клик: старое открытие, без дубля на входе');
  assert.equal(order.filter((x) => x === 'open').length, 1, 'открытие не дублируется');
  assert.ok(order.indexOf('click') < order.indexOf('drive700') ||
    !order.includes('drive700'), 'клик не откладывается до цикла drive');
});

test('зависший doorOpenMeta: уже открытая дверь не захлопывается ранним кликом', async () => {
  // Регрессия замечания @reviewer: после прошлого fail() дверь открыта и
  // doorOpenMeta совпадает с meta блока. Прямой doorClick закрыл бы её и
  // отравил doorOpenMeta meta закрытия → следующий ensureDoorOpen не кликнет.
  const start = new Vec3(706.5, 65, -2645.5);
  const bot = trenchBot(start.clone());
  const order = [];
  const logs = [];
  let clicks = 0;
  let storedMeta = null;
  let done = false;
  const alreadyOpen = true;
  const doorClickImpl = async () => {
    const p = bot.entity.position;
    if (Math.hypot(p.x - DOOR.position.x, p.z - DOOR.position.z) > 4.5) return null;
    clicks++;
    order.push('click');
    return 9; // meta закрытия: попав в doorOpenMeta, сломал бы проход дальше
  };
  createDoorTransit({
    bot,
    log: (line) => logs.push(line),
    sleep: async () => { order.push('sleep'); },
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    navigateToOriginal: (point, params) => {
      order.push('A*');
      bot.entity.position = new Vec3(point.x, point.y, point.z);
      params.onArrived();
    },
    stop: () => {},
    clearControls: () => {},
    setActive: () => {},
    isDoorAlreadyOpen: () => alreadyOpen,
    // Реальный guard index.js:715: если уже открыта — клика нет.
    ensureDoorOpen: async () => {
      if (alreadyOpen) return true;
      order.push('open');
      await doorClickImpl();
      return true;
    },
    ensureDoorClosed: async () => { order.push('close'); },
    doorClick: doorClickImpl,
    rememberOpenMeta: (meta) => { storedMeta = meta; order.push('meta'); },
    drive: (pt, ms) => {
      order.push(`drive${ms}`);
      bot.entity.position = new Vec3(pt.x, pt.y, pt.z);
    },
  })(new Vec3(HOME.x, HOME.y, HOME.z), () => { done = true; });
  await flush();
  assert.equal(done, true, 'проход продолжается без клика');
  assert.equal(clicks, 0, 'ранний клик не должен захлопнуть уже открытую дверь');
  assert.equal(storedMeta, null, 'meta закрытия не должна попасть в doorOpenMeta');
  assert.ok(order.includes('close'), 'закрытие после crossing сохранено');
  assert.ok(logs.some((line) => line.includes('уже открыта')), 'пропуск клика залогирован');
});

test('без 0x35: вход на z=-2648.0 считается пересечением, отката к staging нет', async () => {
  // Сценарий watch-forageexit.log 13:16:19–13:16:26: клик отправлен, но BTW
  // не шлёт 0x35 инициатору; бот дошёл до -2648.0 и должен идти в farSide.
  const start = new Vec3(706.5, 65, -2645.5); // outside, 2.55 бл. до двери
  const bot = trenchBot(start.clone());
  const order = [];
  const logs = [];
  const drives = [];
  let clicks = 0;
  let done = false;
  const doorClickImpl = async (intent) => {
    const p = bot.entity.position;
    if (Math.hypot(p.x - DOOR.position.x, p.z - DOOR.position.z) > 4.5) return null;
    clicks++;
    order.push(`click:${intent}`);
    return null; // 0x35 НЕ пришёл — клик всё равно отправлен
  };
  createDoorTransit({
    bot,
    log: (line) => logs.push(line),
    sleep: async () => {},
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    navigateToOriginal: (point, params) => {
      order.push('A*');
      bot.entity.position = new Vec3(point.x, point.y, point.z);
      params.onArrived();
    },
    stop: () => {},
    clearControls: () => {},
    setActive: () => {},
    isDoorAlreadyOpen: () => false,
    ensureDoorOpen: async () => { order.push('open'); return true; },
    ensureDoorClosed: async () => { order.push('close'); },
    doorClick: doorClickImpl,
    rememberOpenMeta: () => { order.push('meta'); },
    drive: (pt, ms) => {
      drives.push({ z: pt.z, ms });
      order.push(`drive${ms}`);
      // Как в логе: проход через центр заканчивается на z=-2648.0.
      bot.entity.position = new Vec3(pt.x, pt.y,
        pt.z === DOOR.position.z + 0.5 ? DOOR.position.z : pt.z);
    },
  })(new Vec3(HOME.x, HOME.y, HOME.z), () => { done = true; });
  await flush();
  assert.equal(done, true, 'пересечение должно завершить проход без fail()');
  assert.equal(clicks, 1, 'один клик без 0x35, без повторного toggle');
  assert.equal(order[0], 'click:open', 'ранний клик до первого drive');
  assert.ok(logs.some((line) => line.includes('ранняя диагностика')),
    'диагностика входа видна в логе');
  assert.ok(logs.some((line) => line.includes('0x35 не пришёл')),
    'отсутствие 0x35 не считается провалом');
  const atPlane = drives.findIndex((d) => d.z === DOOR.position.z + 0.5);
  assert.notEqual(atPlane, -1, 'был проход через центр проёма');
  assert.equal(drives[atPlane + 1].z, -2649.5, 'следующий drive — только в farSide');
  assert.ok(drives.slice(atPlane + 1).every((d) => d.z !== -2645.5),
    'после пересечения плоскости нет отката к staging');
  assert.equal(bot.entity.position.z, -2649.5);
});

test('анти-дребезг 0x0f: повтор <1500 мс подавлен, на 1500 мс снова можно', () => {
  const first = shouldSendDoorClick({ now: 1000, lastAt: 0 });
  assert.equal(first.ok, true);
  assert.equal(first.data.send, true, 'первый клик разрешён');

  const suppressed = shouldSendDoorClick({ now: 2499, lastAt: 1000 });
  assert.equal(suppressed.ok, true);
  assert.equal(suppressed.data.send, false, 'второй ПКМ в ту же секунду подавлен');
  assert.equal(suppressed.data.sinceMs, 1499);

  const allowed = shouldSendDoorClick({ now: 2500, lastAt: 1000 });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.data.send, true, 'ровно 1500 мс — дверь снова кликабельна');
  assert.equal(allowed.data.sinceMs, 1500);
});

test('закрытие без пересечения порога: hasCrossed=false блокирует, true разрешает', async () => {
  const base = {
    bot: { entity: { position: new Vec3(706, 65, -2650) } }, // вне проёма, ждать не нужно
    door: DOOR,
    isTransitActive: () => false,
    isDoorAlreadyOpen: () => true,
    getDoorOpenedByUs: () => true,
    getDoorAssumedOpenByKey: () => true,
    waitFor: async (predicate) => predicate(),
    log: () => {},
  };

  let closedNoCross = 0;
  let pendingNoCross = null;
  const blocked = await closeDoorWhenClear('watchdog', Object.assign({}, base, {
    hasCrossed: () => false,
    ensureDoorClosed: async () => { closedNoCross++; return true; },
    setPending: (v) => { pendingNoCross = v; },
  }));
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'не пересекли');
  assert.equal(blocked.data.crossed, false);
  assert.equal(closedNoCross, 0, 'ensureDoorClosed не должен вызываться вслепую');
  assert.equal(pendingNoCross, false, 'pending сброшен в false при не-пересечении (останов спама watchdog)');

  let closedCross = 0;
  let pendingCross = null;
  const allowed = await closeDoorWhenClear('watchdog', Object.assign({}, base, {
    hasCrossed: () => true,
    ensureDoorClosed: async () => { closedCross++; return true; },
    setPending: (v) => { pendingCross = v; },
  }));
  assert.equal(allowed.ok, true);
  assert.equal(allowed.data.closed, true);
  assert.equal(closedCross, 1, 'после пересечения дверь закрывается');
  assert.equal(pendingCross, false);
});

test('index.js: все авто-клики двери через doorClick; подавленный не меняет состояние', () => {
  // index.js — монолит с сайд-эффектами, поэтому фиксируем контракт по исходнику
  // (как в protocol-resync.test.js:156), не поднимая весь бот в тесте.
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

  const stuckAt = src.indexOf('навигация: дверь #');
  assert.notEqual(stuckAt, -1);
  const stuck = src.slice(stuckAt, stuckAt + 900);
  assert.ok(stuck.includes("doorClick('open')"), 'stuck-watchdog идёт через doorClick');
  assert.ok(!stuck.includes('bot.activateBlock'), 'прямого 0x0f из stuck-watchdog больше нет');
  assert.ok(stuck.includes('meta === false'), 'подавленный клик обработан');

  const toggleAt = src.indexOf('const toggleForageDoor');
  assert.notEqual(toggleAt, -1);
  const toggle = src.slice(toggleAt, toggleAt + 1300);
  assert.ok(toggle.includes('meta === false'), 'forage логирует подавление');
  assert.ok(toggle.includes('meta != null && meta !== false'),
    'false не пишется в doorOpenMeta');

  const clickAt = src.indexOf('const doorClick');
  assert.notEqual(clickAt, -1);
  const click = src.slice(clickAt, clickAt + 6000);
  const gateAt = click.indexOf('doorClickGate.shouldSend');
  const stampAt = click.indexOf('doorClickGate.mark');
  const sendAt = click.indexOf('bot.activateBlock(forageDoor)');
  assert.ok(gateAt !== -1 && stampAt !== -1 && sendAt !== -1 &&
    gateAt < stampAt && stampAt < sendAt,
  'кулдаун (gate) выставляется только прямо перед реальной отправкой 0x0f');
});

test('index.js: диагностика хода включает blockId под ногами и спереди по оси', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const at = src.indexOf('const driveThroughDoor =');
  assert.notEqual(at, -1);
  const fn = src.slice(at, at + 3000);
  assert.ok(fn.includes('bot.blockAt(new Vec3('), 'блоки читаются через bot.blockAt');
  assert.ok(fn.includes('fy - 1'), 'блок под ногами — floor(y)-1');
  assert.ok(fn.includes('спереди='), 'диагностика блоков спереди есть в логе');
  assert.ok(fn.includes('ahead(2, 0)'), 'смотрим на 1 и 2 блока вперёд');
  assert.ok(fn.includes('b.boundingBox'), 'в логе есть boundingBox блока спереди');
  assert.ok(fn.includes('b.height'), 'в логе есть height — полублок #1022 виден');
  assert.ok(!fn.includes("setControlState('jump'"), 'диагностика без прыжка');
});

test('forageDoor есть, outside→inside: ось из fallback, транзит вместо прямого A*', () => {
  // Реальный живой провал: blockAt ещё не отдал траншею, doorGeometry() = null,
  // обёртка уходила в прямой A* и ни разу не логировала «дверь:».
  const bot = trenchBot(new Vec3(706.5, 65.92, -2644.32));
  bot.blockAt = () => null; // чанки не загружены
  assert.equal(doorGeometry(bot, DOOR, HOME), null);
  const geom = fallbackDoorGeometry(DOOR, HOME);
  assert.ok(geom);
  assert.equal(geom.axis, 'z');
  assert.equal(geom.outside.z, -2645.5);
  assert.equal(geom.inside.z, -2649.5);
  assert.equal(sideOfDoor(bot.entity.position, DOOR, HOME, geom), 'outside');
  assert.equal(sideOfDoor(new Vec3(HOME.x, HOME.y, HOME.z), DOOR, HOME, geom), 'inside');
  // Транзит теперь получает ту же ось даже без блоков траншеи.
  const logs = [];
  const drives = [];
  const transit = createDoorTransit({
    bot,
    log: (line) => logs.push(line),
    sleep: async () => {},
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    fallbackGeometry: (door, safe) => fallbackDoorGeometry(door, safe),
    // A* к опоре внутри транзита — норма; прямой A* обёртки проверяется другим тестом.
    navigateToOriginal: (pt, params) => {
      bot.entity.position = pt.clone();
      params.onArrived();
    },
    stop: () => {},
    clearControls: () => {},
    setActive: () => {},
    ensureDoorOpen: async () => true,
    ensureDoorClosed: async () => {},
    doorClick: async () => 3,
    rememberOpenMeta: () => {},
    drive: (pt) => { drives.push(pt.z); bot.entity.position = pt.clone(); },
  });
  transit(new Vec3(HOME.x, HOME.y, HOME.z), () => {});
  assert.ok(!logs.includes('дверь: ось прохода не определена'), 'ось взята из fallback');
  assert.ok(logs.some((l) => l.startsWith('дверь: осевой проход вход по z')),
    'транзит реально стартовал');
});

test('index.js: обёртка навигации при разных сторонах зовёт транзит, не прямой A*', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const at = src.indexOf('bot.navigate.to = (point, params) =>');
  assert.notEqual(at, -1);
  const fn = src.slice(at, src.indexOf('// Группа B:', at));
  assert.ok(fn.includes("runDoorTransit(point, () => navigateToOriginal(point, params), { safePoint: doorRef })"),
    'разные стороны идут в runDoorTransit с doorRef');
  const direct = fn.match(/navigateToOriginal\(point, params\);/g) || [];
  assert.equal(direct.length, 3, 'прямой A* остаётся только в 3 early-return ветках:');
  assert.ok(fn.indexOf('sameSideDoorRoute') < fn.indexOf('runDoorTransit(point'),
    'sameSide обрабатывается раньше транзита');
});

test('index.js: все early-return навигации логируют причину, геометрия с fallback', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const at = src.indexOf('bot.navigate.to = (point, params) =>');
  const fn = src.slice(at, src.indexOf('// Группа B:', at));
  assert.ok(fn.includes('навигация: прямой A* (нет точки/бота/убежища'), 'первый early-return');
  assert.ok(fn.includes('навигация: дверь не найдена, прямой A*'), 'нет forageDoor');
  assert.ok(fn.includes('навигация: геометрия двери не определена, прямой A*'), 'нет geom');
  assert.ok(fn.includes('p=${forageDoor.position.x}'), 'в логе координаты двери');
  assert.ok(fn.includes('ref=') && fn.includes('doorRef'), 'в логе есть ref точки');
  assert.ok(fn.includes('навигация: стороны from=${fromSide} to=${toSide}'),
    'логируются обе стороны и решение');
  assert.ok(fn.includes('sameSideDoorRoute') && fn.includes('transit через дверь'));
  assert.ok(fn.includes('doorGeometryForTransit(forageDoor, doorRef)'),
    'в обёртке используется геометрия с fallback');
  const depsAt = src.indexOf('const skillDeps =');
  const deps = src.slice(depsAt, depsAt + 1300);
  assert.ok(deps.includes('doorGeometry: doorGeometryForTransit'),
    'тот же fallback и для goTo()/авто-эвакуации');
});

test('index.js: onSlow на первом тике moved<0.08, без накопления slowMs', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const at = src.indexOf('const driveThroughDoor =');
  const fn = src.slice(at, at + 3000);
  assert.ok(fn.includes("if (moved < 0.08 && typeof onSlow === 'function')"),
    'реакция на первый же тик <0.08, guard на переданный onSlow сохранён');
  assert.ok(!fn.includes('slowMs'), 'накопления 4 тиков больше нет');
  assert.ok(fn.includes('Date.now() - diagAt >= 500'), 'диагностика раз в 500 мс осталась');
  const ctrl = fs.readFileSync(path.join(__dirname, '..', 'door-controller.js'), 'utf8');
  assert.ok(ctrl.includes('await deps.drive(staging, 1000, descentOnSlow);'),
    'активный спуск зовёт drive с onSlow — guard обязателен');
});

test('дверь открыта: после неудачного drive A* через дверь и finishCrossed', async () => {
  const staging = new Vec3(706.5, 65, -2645.5);
  const bot = trenchBot(new Vec3(staging.x, 65.92, staging.z));
  const order = [];
  const logs = [];
  const navCalls = [];
  let done = false;
  createDoorTransit({
    bot,
    log: (line) => logs.push(line),
    sleep: async () => {},
    waitFor: async (predicate) => predicate(),
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    navigateToOriginal: (point, navParams) => {
      navCalls.push(point.z);
      if (point.z === HOME.z) {
        bot.entity.position = new Vec3(706.5, 65, -2649.5); // пересекли порог
      }
      if (navParams && typeof navParams.onArrived === 'function') navParams.onArrived();
    },
    stop: () => {},
    clearControls: () => { order.push('clear'); },
    stepBack: () => { order.push('stepBack'); return { ok: true }; },
    setActive: () => {},
    isDoorAlreadyOpen: () => true,
    isDoorOpenConfirmed: () => true, // 0x35 подтверждён
    ensureDoorOpen: async () => true,
    ensureDoorClosed: async () => { order.push('close'); },
    doorClick: async () => { order.push('click'); return 3; },
    rememberOpenMeta: () => {},
    drive: (pt, ms) => { order.push(`drive:${pt.z}:${ms}`); },
  })(new Vec3(HOME.x, HOME.y, HOME.z), () => { done = true; });
  await flush();
  assert.ok(navCalls.includes(HOME.z), 'A* через открытую дверь вызван');
  assert.ok(!order.includes('stepBack'), 'stepBack не нужен при доступном A*');
  assert.ok(logs.some((l) => l.includes('A* через открытую дверь')));
  assert.ok(logs.some((l) => l.includes('порог пересечён')), 'finishCrossed выполнен');
  assert.equal(done, true);
  assert.ok(order.includes('close'), 'дверь закрыта после пересечения');
  assert.ok(logs.some((l) => l.includes('-1,0:')), 'карта включает левый столбец dx=-1');
});

test('дверь НЕ открыта: A* через дверь не запускается, fail как раньше', async () => {
  const staging = new Vec3(706.5, 65, -2645.5);
  const bot = trenchBot(new Vec3(staging.x, 65.92, staging.z));
  const order = [];
  const logs = [];
  const navCalls = [];
  let done = false;
  createDoorTransit({
    bot,
    log: (line) => logs.push(line),
    sleep: async () => {},
    waitFor: async (predicate) => predicate(),
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    navigateToOriginal: (point, navParams) => {
      navCalls.push(point.z);
      if (navParams && typeof navParams.onArrived === 'function') navParams.onArrived();
    },
    stop: () => {},
    clearControls: () => { order.push('clear'); },
    stepBack: () => { order.push('stepBack'); return { ok: true }; },
    setActive: () => {},
    // Недавний toggle без 0x35: isDoorAlreadyOpen=true, но подтверждения нет.
    isDoorAlreadyOpen: () => true,
    isDoorOpenConfirmed: () => false,
    ensureDoorOpen: async () => true,
    ensureDoorClosed: async () => {},
    doorClick: async () => { order.push('click'); return 3; },
    rememberOpenMeta: () => {},
    drive: (pt, ms) => { order.push(`drive:${pt.z}:${ms}`); },
  })(new Vec3(HOME.x, HOME.y, HOME.z), () => { done = true; });
  await flush();
  assert.ok(!navCalls.includes(HOME.z), 'через неподтверждённую дверь A* запрещён');
  assert.ok(order.includes('stepBack'), 'stepBack — последний resort без A*');
  assert.ok(logs.some((l) => l.includes('A* через дверь запрещён')), 'fail как раньше');
  assert.equal(done, false);
});

test('полублок #1022 спереди + onGround=false: stepBack(800) до первого drive', async () => {
  const staging = new Vec3(706.5, 65, -2645.5);
  const bot = trenchBot(new Vec3(706.5, 65.9, -2644.6));
  bot.entity.onGround = false;
  const baseBlockAt = bot.blockAt.bind(bot);
  bot.blockAt = (p) => (p.x === 706 && p.y === 65 && p.z === -2646)
    ? { type: 1022, boundingBox: 'block', height: 0.5 }
    : baseBlockAt(p);
  const order = [];
  const logs = [];
  createDoorTransit({
    bot,
    log: (line) => logs.push(line),
    sleep: async () => {},
    waitFor: async (predicate) => { bot.entity.onGround = true; return predicate(); },
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    fallbackGeometry: (door, safe) => fallbackDoorGeometry(door, safe),
    navigateToOriginal: (pt, params) => { params.onArrived(); },
    stop: () => {},
    clearControls: () => { order.push('clear'); },
    stepBack: (b, ms) => { order.push(`stepBack:${ms}`); return { ok: true }; },
    setActive: () => {},
    isDoorAlreadyOpen: () => false,
    isDoorOpenConfirmed: () => false,
    ensureDoorOpen: async () => true,
    ensureDoorClosed: async () => {},
    doorClick: async () => 3,
    rememberOpenMeta: () => {},
    drive: (pt, ms) => {
      order.push(`drive:${pt.z}:${ms}`);
      bot.entity.position = new Vec3(pt.x, 65, pt.z);
    },
  })(new Vec3(HOME.x, HOME.y, HOME.z), () => {});
  await flush();
  assert.ok(order.indexOf('stepBack:800') < order.indexOf('drive:-2645.5:1000'),
    'откат от плиты сделан до active-drive');
  assert.ok(logs.some((l) => l.includes('откат от плиты перед спуском')));
  assert.ok(!order.includes('stepBack:200'), 'спуск после отката сразу дошёл до опоры');
});

// Живой провал (reviewer, exit 1): бот Y≈66 висит над плитой #1022 (block,
// h=0.50) на Y=65, moved за тик 0.022/0.051/…/0.244 — старый порог 0.008 с
// накоплением 4 тиков прыжок не давал. Ось z.
const TICK_MOVES = [0.022, 0.051, 0.053, 0.073, 0.087, 0.096, 0.105,
  0.112, 0.116, 0.125, 0.132, 0.184, 0.244];
function stalledInPass({ halfBlock = true, netMove = null } = {}) {
  const bot = trenchBot(new Vec3(706.5, 65, -2645.5)); // снаружи, входим
  if (halfBlock) {
    const base = bot.blockAt.bind(bot);
    bot.blockAt = (p) => (p.x === 706 && p.y === 65 && p.z === -2647)
      ? { type: 1022, boundingBox: 'block', height: 0.5 }
      : base(p);
  }
  const logs = [];
  const drives = [];
  const jumps = [];
  const events = [];
  createDoorTransit({
    bot,
    log: (line) => logs.push(line),
    sleep: async () => {},
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    fallbackGeometry: (door, safe) => fallbackDoorGeometry(door, safe),
    navigateToOriginal: (pt, params) => {
      bot.entity.position = pt.clone();
      params.onArrived();
    },
    stop: () => {},
    clearControls: () => {},
    setActive: () => {},
    isDoorAlreadyOpen: () => false,
    ensureDoorOpen: async () => true,
    ensureDoorClosed: async () => {},
    doorClick: async () => 3,
    rememberOpenMeta: () => {},
    jumpPulse: (ms) => { jumps.push(ms); events.push(`jump:${ms}`); },
    drive: (pt, ms, onSlow) => {
      drives.push({ x: pt.x, z: pt.z, ms });
      if (pt.z === -2647.5) {
        // Плита на блок ниже оставила бота на Y≈66. Эмулируем живой ряд moved
        // за тик: index.js зовёт onSlow на первом же тике <0.08.
        if (netMove != null) {
          bot.entity.position = new Vec3(pt.x, 66.3, -2645.5 - netMove);
        } else {
          let z = -2645.5;
          for (const m of TICK_MOVES) {
            z -= m;
            bot.entity.position = new Vec3(pt.x, 66.3, z);
            if (m < 0.08 && typeof onSlow === 'function') {
              events.push(`slow:${m}`);
              onSlow();
            }
          }
        }
      } else if (typeof onSlow === 'function') {
        onSlow();
      }
    },
  })(new Vec3(HOME.x, HOME.y, HOME.z), () => {});
  return { logs, drives, jumps, events };
}

test('застой moved<0.08 в 1.5 бл. от двери, плита Y=65 при боте Y≈66: один jumpPulse(150)', async () => {
  const { logs, drives, jumps, events } = stalledInPass({ halfBlock: true });
  await flush();
  assert.equal(jumps.length, 1, 'импульс прыжка — один за проход');
  assert.equal(jumps[0], 150);
  assert.equal(events[0], 'slow:0.022', 'первый же медленный тик 0.022');
  assert.equal(events[1], 'jump:150', 'прыжок ушёл сразу после первого тика <0.08');
  assert.ok(logs.some((l) => l.includes('jumpPulse(150): полублок спереди')),
    'живой лог явно показывает причину прыжка');
  assert.equal(drives.filter((d) => d.z === -2649.5).length, 2,
    'после прыжка обычный drive к дальней опоре повторился');
  assert.equal(jumps.length, 1, 'повторного прыжка на втором drive нет');
  assert.ok(drives.every((d) => d.x === 706.5), 'курс остался по центру оси');
});

test('net-сдвиг 0.35 за drive при плите впереди: прыжок по пост-проверке <0.5', async () => {
  const { logs, jumps, events } = stalledInPass({ netMove: 0.35 });
  await flush();
  assert.equal(jumps.length, 1, 'застой за весь drive тоже даёт импульс');
  assert.ok(events.includes('jump:150'));
  assert.ok(logs.some((l) => l.includes('застой moved=0.350') &&
    l.includes('jumpPulse(150): полублок спереди')),
  'лог показывает и net-сдвиг, и причину прыжка');
});

test('застой без плиты h=0.5: onSlow есть, jumpPulse не вызывается', async () => {
  const { logs, drives, jumps } = stalledInPass({ halfBlock: false });
  await flush();
  assert.equal(drives.filter((d) => d.z === -2649.5).length, 2, 'застой воспроизведён');
  assert.equal(jumps.length, 0, 'без блока h=0.5 прыжка нет');
  assert.ok(!logs.some((l) => l.includes('jumpPulse(150)')));
});

test('после stepBack и прыжка все drive идут строго по центру оси X=706.5', async () => {
  const bot = trenchBot(new Vec3(706.5, 65.92, -2645.5));
  bot.entity.onGround = false;
  const order = [];
  const drives = [];
  const jumps = [];
  createDoorTransit({
    bot,
    log: () => {},
    sleep: async () => {},
    waitFor: async (predicate) => { bot.entity.onGround = true; return predicate(); },
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    navigateToOriginal: (pt, params) => { params.onArrived(); },
    stop: () => {},
    clearControls: () => { order.push('clear'); },
    stepBack: (b, ms) => { order.push(`stepBack:${ms}`); return { ok: true }; },
    setActive: () => {},
    isDoorAlreadyOpen: () => false,
    ensureDoorOpen: async () => true,
    ensureDoorClosed: async () => {},
    doorClick: async () => 3,
    rememberOpenMeta: () => {},
    jumpPulse: (ms) => { jumps.push(ms); },
    drive: (pt, ms) => {
      drives.push({ x: pt.x, z: pt.z, ms });
      if (pt.z === -2645.5) bot.entity.position = new Vec3(pt.x, 65, pt.z);
      else bot.entity.position = new Vec3(pt.x, 65, -2649.5);
    },
  })(new Vec3(HOME.x, HOME.y, HOME.z), () => {});
  await flush();
  assert.ok(order.includes('stepBack:800'), 'откат перед спуском был');
  assert.equal(drives[0].ms, 1000);
  assert.ok(drives.every((d) => d.x === 706.5), 'все drive — по центру geom.center.x');
  assert.equal(jumps.length, 0, 'без полублока прыжок не нужен');
});

// Живой провал: бот идёт по x=706.3/706.4/706.5 в 1-блочной траншее (каменная
// стенка #1 справа на x=707), цепляет край и не проходит. Мок повторяет
// импульсный контракт alignAxis из index.js: один lookAt по мировой оси X,
// sneak + короткие импульсы forward (~70 мс ≈ 0.25 бл., больше окна допуска),
// выход по сходимости или по смене знака dx без обратной корректировки.
function passWithAlign(startX, opts = {}) {
  const bot = trenchBot(new Vec3(startX, opts.startY || 65, -2645.5));
  const logs = [];
  const drives = [];
  const controls = [];
  const looks = [];
  const alignCalls = [];
  const depLooks = [];
  const pulses = [];
  const order = [];
  let forward = false;
  let alignTarget = null;
  const stepForward = () => {
    if (!forward || alignTarget == null) return; // дверь не трогаем без курса
    const from = bot.entity.position.x;
    const dx = alignTarget - from;
    bot.entity.position.x += Math.sign(dx) * (opts.step || 0.25);
    pulses.push({ from, to: bot.entity.position.x });
  };
  bot.setControlState = (key, value) => {
    controls.push(`${key}=${value}`);
    order.push(`${key}=${value}`);
    if (key === 'forward') forward = value === true;
  };
  bot.lookAt = (point, instant) => {
    looks.push({ x: point.x, y: point.y, z: point.z, instant });
    order.push('lookAt');
    if (!opts.stallAlign) alignTarget = point.x;
  };
  createDoorTransit({
    bot,
    log: (line) => logs.push(line),
    sleep: async () => {},
    waitFor: async (predicate) => predicate(),
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    navigateToOriginal: (pt, params) => { params.onArrived(); },
    stop: () => {},
    clearControls: () => {},
    setActive: () => {},
    // deps.lookAt из index.js: записываем целевую точку, не меняя моковый yaw.
    lookAt: (point) => {
      depLooks.push({ x: point.x, y: point.y, z: point.z });
      order.push('depLookAt');
    },
    isDoorAlreadyOpen: () => false,
    ensureDoorOpen: async () => true,
    ensureDoorClosed: async () => {},
    doorClick: async () => 3,
    rememberOpenMeta: () => {},
    alignAxis: async (targetX, tolerance) => {
      alignCalls.push(targetX);
      order.push('align');
      const tol = Number.isFinite(tolerance) ? tolerance : 0.1;
      const p0 = bot.entity.position;
      if (!Number.isFinite(p0.x) || Math.abs(targetX - p0.x) <= tol) return true;
      bot.lookAt(new Vec3(targetX, p0.y, p0.z), true);
      bot.setControlState('sneak', true);
      const sign0 = Math.sign(targetX - p0.x);
      let ok = false;
      for (let i = 0; i < 12; i++) {
        bot.setControlState('forward', true);
        stepForward(); // 70 мс клавиши ≈ 0.25 бл. под sneak (больше допуска)
        bot.setControlState('forward', false);
        const dx = targetX - bot.entity.position.x;
        if (Math.abs(dx) <= tol) { ok = true; break; }
        if (Math.sign(dx) !== sign0) break; // перелёт — назад не корректируем
      }
      bot.setControlState('sneak', false);
      return ok;
    },
    drive: (pt, ms) => {
      drives.push({ x: pt.x, z: pt.z, ms, fromX: bot.entity.position.x });
      order.push('drive');
      bot.entity.position = new Vec3(pt.x, 65, pt.z);
    },
  })(new Vec3(HOME.x, HOME.y, HOME.z), () => {});
  return { logs, drives, controls, looks, alignCalls, depLooks, pulses, order, bot };
}

test('импульсное выравнивание: x=706.0 → lookAt(706.5), sneak + forward, без перелёта', async () => {
  const { logs, drives, controls, looks, alignCalls, order, bot, pulses } = passWithAlign(706.0);
  await flush();
  assert.equal(alignCalls[0], 706.5, 'выравнивание запрошено по центру оси');
  assert.ok(order.indexOf('align') < order.indexOf('drive'),
    'выравнивание сделано до первого drive');
  assert.equal(looks[0].x, 706.5, 'смотрим строго на мировую ось X');
  assert.equal(looks[0].instant, true);
  assert.equal(controls[0], 'sneak=true', 'замедление на время выравнивания');
  assert.ok(controls.includes('forward=true') && controls.includes('forward=false'),
    'импульс forward поднимается и снимается');
  assert.equal(controls[controls.length - 1], 'sneak=false', 'sneak обязательно снят');
  assert.ok(pulses.length >= 2 && pulses.every((p) =>
    Math.abs(p.to - 706.5) <= Math.abs(p.from - 706.5)), 'шаги идут к центру, без перелёта');
  assert.ok(Math.abs(bot.entity.position.x - 706.5) <= 0.1, 'x сошёлся в окне допуска 0.1');
  assert.ok(logs.some((l) => l.includes('выравнивание по оси: x=706.00 → 706.50')),
    'лог выравнивания остаётся для живой диагностики');
  assert.ok(drives.length > 0);
  // Контракт реальной функции в index.js фиксируем по исходнику (монолит с сайд-эффектами).
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const at = src.indexOf('alignAxis: async (targetX, tolerance) =>');
  assert.notEqual(at, -1);
  const fn = src.slice(at, at + 1800);
  assert.ok(fn.includes('Math.abs(targetX - p0.x) <= tol'), 'уже на центре — без действий');
  assert.ok(fn.includes('? tolerance : 0.1'), 'допуск затянут до 0.1: x=706.3 не «на центре»');
  assert.ok(fn.includes('yaw ${yawBefore} → ${yawOf()}'), 'лог: yaw до/после lookAt');
  assert.ok(fn.includes('forward 70мс (sneak=true)') &&
    fn.includes('dx ${dxBefore.toFixed(3)} → ${dx.toFixed(3)}'),
  'лог: control forward/sneak и dx до/после каждого импульса');
  assert.ok(fn.includes('bot.lookAt(new Vec3(targetX, p0.y, p0.z), true)'),
    'один взгляд вдоль мировой оси X');
  assert.ok(fn.includes("setControlState('sneak', true)") &&
    fn.includes("setControlState('sneak', false)"), 'sneak включается и снимается');
  assert.ok(fn.includes("setControlState('forward', true)") &&
    fn.includes("setControlState('forward', false)"), 'forward импульс и сброс');
  assert.ok(/i < 12/.test(fn) && fn.includes('await sleep(70)'),
    'до 12 коротких импульсов по 70 мс через уже существующий sleep');
  assert.ok(fn.includes('Math.sign(dx) !== sign0'),
    'смена знака dx — выход без обратной корректировки');
  assert.ok(!fn.includes("'right'") && !fn.includes("'left'"),
    'никакого камера-относительного стрейфа');
});

test('уже на центре оси x=706.5: lookAt и control не вызываются', async () => {
  const { controls, looks, alignCalls, logs } = passWithAlign(706.5);
  await flush();
  assert.ok(alignCalls.length > 0, 'выравнивание всё равно запрошено');
  assert.deepEqual(controls, [], 'при dx=0 control не трогаем');
  assert.deepEqual(looks, [], 'при dx=0 lookAt не трогаем');
  assert.ok(logs.some((l) => l.includes('выравнивание по оси: x=706.50 → 706.50')));
});

test('три неудачных выравнивания: лог после 3 попыток, drive всё равно продолжается', async () => {
  const { logs, drives, alignCalls } = passWithAlign(706.0, { stallAlign: true });
  await flush();
  assert.ok(alignCalls.length >= 3, 'выравнивание повторено до 3 попыток');
  assert.ok(logs.some((l) => l.includes('выравнивание не сошлось после 3 попыток')),
    'расхождение зафиксировано только после трёх попыток');
  assert.ok(logs.some((l) => l.includes('выравнивание по оси: x=706.00 → 706.00')));
  assert.ok(drives.length > 0, 'проход продолжен обычным drive, без fail и отката');
});

test('перелёт знака → выход без корректировки в обратную сторону', async () => {
  const { logs, controls, looks, pulses } = passWithAlign(706.0, { step: 0.9 });
  await flush();
  assert.ok(pulses.length > 0 && pulses[0].to > 706.5, 'первый импульс перелетел центр');
  assert.ok(looks.length >= 1, 'на попытку — один lookAt');
  assert.equal(controls.filter((c) => c === 'forward=true').length, looks.length,
    'в попытке ровно один импульс: после смены знака назад не идём');
  assert.ok(logs.some((l) => l.includes('выравнивание не сошлось после 3 попыток')));
});

test('подход к опоре: x=706.3 не early-return — выравнивание до активного спуска', async () => {
  // Живой провал: бот цеплял #1035 на x≈704.9 ещё до входа в проём.
  const { logs, drives, looks, alignCalls, pulses } = passWithAlign(706.3, { startY: 65.9 });
  await flush();
  assert.equal(alignCalls[0], 706.5, 'выравнивание запрошено уже на подходе');
  assert.ok(pulses.length >= 1 && looks.length >= 1,
    '|x-центр| = 0.2 > допуска 0.1 — early-return не сработал');
  assert.equal(drives[0].ms, 1000, 'первый drive — активный спуск к опоре');
  assert.ok(Math.abs(drives[0].fromX - 706.5) <= 0.1,
    'к спуску бот уже на центре оси, до контакта с #1035');
  assert.ok(logs.some((l) => l.includes('активный спуск к опоре')));
  assert.ok(logs.some((l) => l.includes('выравнивание по оси: x=706.30 →')));
  const ctrl = fs.readFileSync(path.join(__dirname, '..', 'door-controller.js'), 'utf8');
  const atDrive = ctrl.indexOf('await deps.drive(staging, 1000, descentOnSlow);');
  assert.notEqual(atDrive, -1);
  assert.ok(ctrl.slice(atDrive - 180, atDrive).includes('await alignCrossAxis();'),
    'выравнивание вынесено до активного спуска');
  assert.ok(ctrl.includes('Math.abs(xAfter - geom.center.x) <= 0.1'),
    'проверка сходимости в door-controller затянута до 0.1');
});

test('driveCross: порядок align → lookAt(target) → drive, курс на точку drive', async () => {
  const { order, depLooks, drives } = passWithAlign(706.0);
  await flush();
  const a = order.indexOf('align');
  const l = order.indexOf('depLookAt');
  const d = order.indexOf('drive');
  assert.ok(a !== -1 && l !== -1 && d !== -1, 'все три шага зафиксированы');
  assert.ok(a < l && l < d, `порядок align(${a}) → lookAt(${l}) → drive(${d})`);
  assert.ok(depLooks.length > 0 && drives.length > 0);
  assert.equal(depLooks[0].x, drives[0].x, 'x курса совпадает с x drive');
  assert.equal(depLooks[0].z, drives[0].z, 'z курса совпадает с z drive');
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const deps = src.slice(src.indexOf('const runDoorTransit = makeDoorTransit({'),
    src.indexOf('bot.navigate.to = (point, params)'));
  assert.ok(deps.includes('lookAt: (point) =>') && deps.includes('bot.lookAt(point, true)'),
    'транзит получил отдельный deps.lookAt с мгновенным поворотом');
  const dv = src.indexOf('const driveThroughDoor =');
  const fn = src.slice(dv, dv + 500);
  assert.ok(fn.indexOf('bot.lookAt(pt, true)') <
    fn.indexOf("bot.setControlState('forward', true)"),
  'в driveThroughDoor поворот ДО включения forward');
  const ctrl = fs.readFileSync(path.join(__dirname, '..', 'door-controller.js'), 'utf8');
  const dc = ctrl.indexOf('const driveCross = async');
  const body = ctrl.slice(dc, dc + 900);
  assert.ok(body.indexOf('await alignCrossAxis();') < body.indexOf('deps.lookAt(point)') &&
    body.indexOf('deps.lookAt(point)') < body.indexOf('deps.drive(point'),
  'в driveCross строго align → lookAt → drive');
});

test('после выравнивания все drive в проходе идут по x=706.5', async () => {
  const { drives, alignCalls, order } = passWithAlign(706.3);
  await flush();
  assert.ok(drives.length > 0);
  assert.ok(drives.every((d) => d.x === 706.5), 'курс строго по центру оси');
  assert.equal(alignCalls.length, drives.length,
    'перед каждым drive был вызов выравнивания');
  for (let i = 0; i < order.length; i++) {
    if (order[i] === 'drive') {
      assert.ok(order.slice(0, i).includes('align'), 'drive не без выравнивания');
    }
  }
});

// Живой провал 18:13: бот выходит изнутри z≈-2649.1 к -2645.5, плита #1022
// стоит на z≈-2646 (3–4 колонки вперёд). Старый лимит n<=2 её не видел.
test('выход: плита #1022 в 3–4 колонках впереди — ровно один jumpPulse(150)', async () => {
  const bot = trenchBot(new Vec3(706.5, 65, -2649.1));
  const baseBlockAt = bot.blockAt.bind(bot);
  bot.blockAt = (p) => (p.x === 706 && p.y === 65 && p.z === -2646)
    ? { type: 1022, boundingBox: 'block', height: 0.5 }
    : baseBlockAt(p);
  const logs = [];
  const drives = [];
  const jumps = [];
  createDoorTransit({
    bot,
    log: (line) => logs.push(line),
    sleep: async () => {},
    getDoor: () => DOOR,
    getSafePoint: () => HOME,
    // Плита перекрывает doorGeometry — как в живом логине берём ось из fallback.
    fallbackGeometry: (door, safe) => fallbackDoorGeometry(door, safe),
    navigateToOriginal: (pt, params) => { params.onArrived(); },
    stop: () => {},
    clearControls: () => {},
    setActive: () => {},
    isDoorAlreadyOpen: () => false,
    ensureDoorOpen: async () => true,
    ensureDoorClosed: async () => {},
    doorClick: async () => 3,
    rememberOpenMeta: () => {},
    jumpPulse: (ms) => { jumps.push(ms); },
    drive: (pt, ms, onSlow) => {
      drives.push({ x: pt.x, z: pt.z, ms, fromZ: bot.entity.position.z });
      // Бот застрял у входа: drive к центру его НЕ сдвинул, поэтому следующий
      // drive к -2645.5 начинается с z≈-2649.1 и плита в 3–4 колонках впереди.
      if (typeof onSlow === 'function') onSlow();
    },
  })(new Vec3(710, 65, -2640), () => {}); // цель дальше от HOME, чем дверь → выход
  await flush();
  const toFar = drives.find((d) => d.z === -2645.5);
  assert.ok(toFar && toFar.fromZ < -2648.5, 'старт к дальней опоре — с застрявшего входа');
  assert.equal(jumps.length, 1, 'импульс подан ровно один раз за проход');
  assert.equal(jumps[0], 150);
  assert.ok(logs.some((l) => l.includes('jumpPulse(150): полублок спереди')),
    'лог явно показывает причину импульса');
  assert.ok(drives.some((d) => d.z === -2647.5), 'центр проёма пройден');
});

test('index.js: !go/!come/!flee не читают navTarget после синхронного navigate.to', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  for (const marker of [
    "else if (cmd.startsWith('!go'))",
    "else if (cmd === '!come')",
    "else if (cmd === '!flee')",
  ]) {
    const at = src.indexOf(marker);
    assert.notEqual(at, -1, marker);
    const next = src.indexOf('else if (cmd', at + 10);
    const block = src.slice(at, next === -1 ? at + 900 : next);
    assert.ok(block.includes('const target = navTarget;'), `${marker}: копия до вызова`);
    const nav = block.indexOf('bot.navigate.to(target);');
    assert.notEqual(nav, -1, `${marker}: navigate.to берёт локальную копию`);
    assert.ok(!/navTarget\.[xyz]/.test(block.slice(nav)),
      `${marker}: после вызова navTarget не читается`);
    assert.ok(/\$\{target\.x\}/.test(block.slice(nav)),
      `${marker}: лог/ответ через локальную копию`);
  }
});
