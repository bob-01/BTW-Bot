'use strict';

// Чистая логика прохода двери #1036: осевые опорные точки, проверка порога
// и порядок движения. Используется index.js и тестами tests/forage.test.js.
const { Vec3 } = require('vec3');

// Радиус «вплотную» к двери: общий для мгновенного открытия в проходе и
// для guard'а ensureDoorOpen() в index.js, чтобы пороги не разошлись.
const DOOR_OPEN_REACH = 2.2;
// Запас пересечения порога: общий для createDoorTransit() и внешней проверки
// (doorCrossState), чтобы «серой зоны» у плоскости не было в двух местах.
const CROSS_MARGIN = 0.3;

function distXZ(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function doorGeometry(bot, door, safePoint) {
  if (!door || !bot || typeof bot.blockAt !== 'function' || !safePoint || !door.position) return null;
  const d = door.position;
  const free = (x, y, z) => {
    const b = bot.blockAt(new Vec3(x, y, z));
    return !!b && (b.type === 0 || b.boundingBox === 'empty');
  };
  const center = new Vec3(d.x + 0.5, d.y, d.z + 0.5);
  const pick = (plus, minus) => {
    const outside = distXZ(plus, safePoint) >= distXZ(minus, safePoint) ? plus : minus;
    return { center, outside, inside: outside === plus ? minus : plus };
  };
  // Z-ось: траншея 1x1 по X=door.x, по бокам — каменные стены.
  if (free(d.x, d.y, d.z + 1) && free(d.x, d.y, d.z + 2) && free(d.x, d.y, d.z - 1)) {
    return Object.assign({ axis: 'z' },
      pick(new Vec3(d.x + 0.5, d.y, d.z + 2.5), new Vec3(d.x + 0.5, d.y, d.z - 1.5)));
  }
  if (free(d.x + 1, d.y, d.z) && free(d.x + 2, d.y, d.z) && free(d.x - 1, d.y, d.z)) {
    return Object.assign({ axis: 'x' },
      pick(new Vec3(d.x + 2.5, d.y, d.z + 0.5), new Vec3(d.x - 1.5, d.y, d.z + 0.5)));
  }
  return null;
}

// Резервная ось прохода, когда blockAt ещё не вернул блоки траншеи (после
// рестарта) и doorGeometry() дал null. Блоки не читаем, A* «насквозь» не
// включаем: транзит всё равно открывает дверь и идёт по осевым опорам.
function fallbackDoorGeometry(door, safePoint) {
  if (!door || !door.position || !safePoint) return null;
  const d = door.position;
  const center = new Vec3(d.x + 0.5, d.y, d.z + 0.5);
  const useX = Math.abs(safePoint.x - center.x) > Math.abs(safePoint.z - center.z);
  const plus = useX ? new Vec3(d.x + 2.5, d.y, d.z + 0.5)
    : new Vec3(d.x + 0.5, d.y, d.z + 2.5);
  const minus = useX ? new Vec3(d.x - 1.5, d.y, d.z + 0.5)
    : new Vec3(d.x + 0.5, d.y, d.z - 1.5);
  const outside = distXZ(plus, safePoint) >= distXZ(minus, safePoint) ? plus : minus;
  return Object.assign({ axis: useX ? 'x' : 'z' },
    { center, outside, inside: outside === plus ? minus : plus });
}

// Сторона проёма по плоскости двери из doorGeometry(): знак координаты
// вдоль оси прохода. Сторона safePoint (home.json) считается 'inside'.
// Точка в проёме однозначно попадает на одну из сторон — серой зоны нет.
function sideOfDoor(point, door, safePoint, geom) {
  if (!point || !door || !door.position || !safePoint || !geom) return null;
  const axis = geom.axis === 'x' ? 'x' : geom.axis === 'z' ? 'z' : null;
  if (!axis) return null;
  const plane = door.position[axis] + 0.5;
  const sign = (value) => value < plane;
  return sign(point[axis]) === sign(safePoint[axis]) ? 'inside' : 'outside';
}

// Внешняя проверка состояния порога для навигации: сколько бот уже прошёл
// вдоль оси проёма в сторону inside (знак от safePoint) и хватило ли запаса.
// entering=false инвертирует знак для выхода из укрытия — как в транзите.
function doorCrossState(position, door, safePoint, geom, entering = true) {
  const side = sideOfDoor(position, door, safePoint, geom);
  if (!side || !position || !door || !door.position || !safePoint || !geom) {
    return { ok: false, reason: 'нет состояния проёма', data: null };
  }
  const axis = geom.axis === 'x' ? 'x' : 'z';
  const crossPlane = door.position[axis] + 0.5;
  const toInside = safePoint[axis] < crossPlane ? -1 : 1;
  const signedPast = (position[axis] - crossPlane) * toInside;
  const into = entering !== false;
  return {
    ok: true,
    reason: 'ok',
    data: {
      side,
      entering: into,
      signedPast,
      crossed: into ? signedPast > CROSS_MARGIN : signedPast < -CROSS_MARGIN,
      pastPlane: into ? signedPast > 0 : signedPast < 0,
      margin: CROSS_MARGIN,
    },
  };
}

// Допуск по Y ужесточён: бот обязан сойти на уровень проёма до старта cross().
// watch-doorfix-live.log 17:16:46: Y=65.9 при staging.y=65 (разница 0.94)
// считался «у опоры» при старом maxY=3.5 — бот упирался в борт траншеи.
// Явный аргумент maxY сохранён для легаси-вызовов/тестов.
function isAtStaging(position, staging, maxY = 0.6) {
  return !!position && distXZ(position, staging) <= 1.2 &&
    Math.abs(position.y - staging.y) <= maxY;
}

// Легаси-сигнатура (3 аргумента) сохранена для старых тестов. Новая логика
// передаёт door/geom и определяет пересечение строго по плоскости двери.
function hasCrossed(position, safePoint, entering, door, geom) {
  if (!position || !safePoint) return false;
  if (door && geom) {
    return sideOfDoor(position, door, safePoint, geom) === (entering ? 'inside' : 'outside');
  }
  const d = distXZ(position, safePoint);
  return entering ? d < 3.2 : d > 4.2;
}

// Выход из укрытия в фазе leaving: опорная точка — ось траншеи, а не диагональ.
function forageExit(bot, door, safePoint) {
  const geom = doorGeometry(bot, door, safePoint);
  if (!geom) return null;
  return {
    outsidePoint: geom.outside,
    isOutside(position) {
      return sideOfDoor(position, door, safePoint, geom) === 'outside' &&
        distXZ(position, door.position) > 1.2;
    },
  };
}

function createDoorTransit(deps) {
  const log = deps.log || (() => {});
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const clickDistance = deps.clickDistance || 1.8;

  return function runDoorTransit(target, done, params) {
    const bot = deps.bot;
    const door = deps.getDoor();
    const safe = (params && params.safePoint) || deps.getSafePoint();
    if (!bot || !bot.entity || !door || !safe) { done(); return; }
    const geom = doorGeometry(bot, door, safe) ||
      (typeof deps.fallbackGeometry === 'function'
        ? deps.fallbackGeometry(door, safe) : null);
    if (!geom) { log('дверь: ось прохода не определена'); done(); return; }

    const doorDist = distXZ(door.position, safe);
    const entering = distXZ(target, safe) < doorDist;
    if (typeof deps.setEntering === 'function') deps.setEntering(entering);
    const staging = entering ? geom.outside : geom.inside;
    const farSide = entering ? geom.inside : geom.outside;
    const atStaging = () => isAtStaging(bot.entity.position, staging);
    // Успех — физическое пересечение плоскости проёма, а не подтверждение 0x35:
    // BTW CE 3.1.1 не шлёт blockUpdate инициатору клика. Запас CROSS_MARGIN
    // уводит от «серой зоны» ровно на плоскости (sideOfDoor без серой зоны).
    // Один и тот же helper используют транзит и внешняя проверка навигации.
    const crossState = () => doorCrossState(
      bot.entity && bot.entity.position, door, safe, geom, entering);
    // crossed() — с запасом, pastPlane() — строго по плоскости (для запрета отката).
    const crossed = () => { const s = crossState(); return s.ok && s.data.crossed; };
    const pastPlane = () => { const s = crossState(); return s.ok && s.data.pastPlane; };
    // Аварийное завершение без A* «насквозь» через закрытую дверь.
    // Дверь закрываем только если порог реально пересечён; иначе ставим
    // pending для watchdog'а и НЕ кликаем вслепую (эпизоды C/D doordiag).
    const fail = (message) => {
      deps.clearControls();
      deps.setActive(false);
      log(message);
      const crossedNow = crossed();
      if (typeof deps.setCrossed === 'function') deps.setCrossed(crossedNow);
      if (typeof deps.closeDoorWhenClear === 'function') {
        if (crossedNow) {
          Promise.resolve(deps.closeDoorWhenClear('failed', { hasCrossed: crossed })).catch((err) =>
            log(`дверь: ошибка закрытия после fail: ${err && err.message}`));
        } else if (typeof deps.markDoorClosePending === 'function') {
          // pastPlane() без запаса CROSS_MARGIN — НЕ пересечение: дверь не трогаем.
          deps.markDoorClosePending();
        }
      }
      if (typeof deps.onFailed === 'function') deps.onFailed();
    };
    const finishCrossed = async () => {
      // Транзит завершён ДО закрытия: иначе общий guard closeDoorWhenClear
      // счёл бы проход активным и отложил закрытие без watchdog'а.
      deps.setActive(false);
      if (typeof deps.setCrossed === 'function') deps.setCrossed(true);
      // Раньше при dist <= 1.2 (эпизод B) закрытие пропускалось вообще.
      // guard ожидания/отхода живёт в closeDoorWhenClear, здесь её вызываем
      // всегда; старый путь сохранён для совместимости со старыми тестами.
      if (typeof deps.closeDoorWhenClear === 'function') {
        await deps.closeDoorWhenClear('crossed', { hasCrossed: crossed });
      } else if (distXZ(bot.entity.position, door.position) > 1.2) {
        await deps.ensureDoorClosed();
      }
      log('дверь: порог пересечён, запускаю A*');
      done();
    };

    // Бот уже вплотную к проёму (<= 2.2 бл.): открываем дверь сразу, до
    // цикла drive к опоре и до ожидания упирания/таймаута staging.
    let earlyOpen = null;
    let openClicksSent = 0; // C: бюджет кликов открытия за транзит (ранний + корректирующий)
    const openImmediately = () => {
      if (earlyOpen) return earlyOpen;
      earlyOpen = Promise.resolve(deps.ensureDoorOpen()).then((meta) => {
        // В боте ensureDoorOpen возвращает boolean и запоминает meta сам —
        // передаём дальше только настоящее значение метаданных 0x35.
        if (meta == null) log('дверь: 0x35 не пришёл, проверяем пересечение');
        else if (typeof meta !== 'boolean' && deps.rememberOpenMeta) {
          deps.rememberOpenMeta(meta);
        }
      });
      return earlyOpen;
    };
    const openIfNear = () => {
      if (bot.entity && distXZ(bot.entity.position, door.position) <= DOOR_OPEN_REACH) {
        return openImmediately();
      }
      return null;
    };
    // Живой эпизод 17:40:44: дверь не открылась вообще, пока бот не дошёл до
    // опоры. ПКМ имеет радиус 4.5 бл. — кликаем сразу в начале прохода, не
    // дожидаясь спуска. Глобальный анти-дребезг и earlyOpen исключают дубль.
    const openEarlyWide = () => {
      if (earlyOpen || !bot.entity || distXZ(bot.entity.position, door.position) > 4.5 ||
          (typeof deps.isDoorAlreadyOpen === 'function' && deps.isDoorAlreadyOpen())) {
        return null;
      }
      log('дверь: ранний клик до спуска (dist<=4.5)');
      earlyOpen = Promise.resolve(deps.doorClick('open')).then((meta) => {
        if (meta != null && meta !== false && deps.rememberOpenMeta) deps.rememberOpenMeta(meta);
        else log('дверь: 0x35 не пришёл, проверяем пересечение');
      });
      openClicksSent++;
      return earlyOpen;
    };

    // 17:33:44: active-drive стартовал на velY=-0.62 / onGround=false и только
    // раскачивал бота между плитами. Перед КАЖДЫМ drive к опоре ждём приземления.
    // У моков без onGround поле отсутствует — считаем их стоящими (легаси-тесты).
    const waitOnGround = async (timeoutMs = 1500) => {
      const grounded = () => !bot.entity || bot.entity.onGround === undefined ||
        bot.entity.onGround === true || !!(bot.physics && bot.physics.onGround);
      if (typeof deps.waitFor === 'function') {
        return !!(await deps.waitFor(grounded, timeoutMs));
      }
      for (let i = 0; i < Math.ceil(timeoutMs / 150) && !grounded(); i++) await sleep(150);
      return grounded();
    };

    // Один раз за проход: карта 3×3 на y-1/y/y+1 покажет, где именно лежит
    // полублок #1022 (h=0.5) и где уходит проход в траншею. Только blockAt.
    let blockMapLogged = false;
    const logBlockMapOnce = () => {
      if (blockMapLogged || typeof bot.blockAt !== 'function') return;
      blockMapLogged = true;
      const p = bot.entity && bot.entity.position;
      if (!p) return;
      const bx = Math.floor(p.x), by = Math.floor(p.y), bz = Math.floor(p.z);
      const cell = (x, y, z) => {
        try {
          const b = bot.blockAt(new Vec3(x, y, z));
          if (!b) return '?';
          const h = typeof b.height === 'number' ? b.height.toFixed(2) : '?';
          return `${b.type}(${b.boundingBox || '?'},h=${h})`;
        } catch (_) { return '?'; }
      };
      const cells = [];
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -2; dx <= 1; dx++) {
          cells.push(`${dx},${dz}:` +
            `${cell(bx + dx, by - 1, bz + dz)}/` +
            `${cell(bx + dx, by, bz + dz)}/` +
            `${cell(bx + dx, by + 1, bz + dz)}`);
        }
      }
      log(`дверь: карта блоков 3x3 y-1/y/y+1 у ${bx},${by},${bz}: ${cells.join(' ')}`);
    };

    const descentOnSlow = () => log('дверь: упирание при активном спуске');
    const stepBackDrive = (ms) => {
      const fn = typeof deps.stepBack === 'function' ? deps.stepBack
        : (typeof deps.stepBackbot === 'function' ? deps.stepBackbot : null);
      if (!fn) return false;
      try { fn(bot, ms); return true; }
      catch (err) { log(`дверь: ошибка stepBack: ${err && err.message}`); return false; }
    };
    // Полублок #1022 (h=0.5) прямо по пути к опоре — по нему бот взбирается
    // на Y=66.3 и висит. Проверяем по height, без выдуманных ID.
    const halfBlockAhead = () => {
      const p = bot.entity && bot.entity.position;
      if (!p || typeof bot.blockAt !== 'function') return false;
      const sz = Math.sign(staging.z - p.z) || -1;
      for (let n = 1; n <= 2; n++) {
        try {
          const b = bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y),
            Math.floor(p.z) + sz * n));
          if (b && b.boundingBox === 'block' && b.height === 0.5) return true;
        } catch (_) {}
      }
      return false;
    };

    // Курс в проёме строго по оси траншеи: поперечная координата всех drive
    // берётся из geom.center (X=706.5 в живом проходе), включая повторы после
    // stepBack. Никаких диагоналей к целевой точке команды.
    const onAxis = (point) => {
      if (!point) return point;
      return new Vec3(
        geom.axis === 'x' ? point.x : geom.center.x,
        point.y,
        geom.axis === 'z' ? point.z : geom.center.z);
    };
    // Полублок спереди именно по направлению текущего drive (а не к опоре,
    // которая уже позади в фазе прохода). ID не выдумываем: только
    // boundingBox=='block' и height≈0.5, как в диагностике driveThroughDoor;
    // плита может лежать на блок ниже бота (Y=65 при боте Y≈66).
    const halfBlockAheadToward = (target) => {
      const p = bot.entity && bot.entity.position;
      if (!p || !target || typeof bot.blockAt !== 'function') return false;
      const along = geom.axis === 'x' ? 'x' : 'z';
      const step = Math.sign(target[along] - p[along]);
      if (!step) return false;
      const base = Math.floor(p[along]);
      // При движении в минус первый блок по пути — текущая колонка (дробная
      // координата бота), в плюс — следующая. Старый диапазон из двух колонок
      // сохраняем и продолжаем шаг ±1 до целевой ВКЛЮЧИТЕЛЬНО: при выходе из
      // укрытия плита #1022 стоит в 3–4 колонках впереди (z≈-2646 при старте
      // z≈-2649.1), старый лимит n<=2 её не видел и импульс не срабатывал.
      const firstCol = step > 0 ? base + 1 : base;
      const targetCol = Math.floor(target[along]);
      const lastCol = step > 0 ? Math.max(targetCol, base + 2)
        : Math.min(targetCol, base - 1);
      // Поперечная координата — строго центр оси из geom, не позиция бота.
      const cx = along === 'z' ? Math.floor(geom.center.x) : null;
      const cz = along === 'x' ? Math.floor(geom.center.z) : null;
      for (let col = firstCol;
           step > 0 ? col <= lastCol : col >= lastCol;
           col += step) {
        for (const dy of [-1, 0, 1]) {
          try {
            const b = bot.blockAt(new Vec3(
              along === 'x' ? col : cx,
              Math.floor(p.y) + dy,
              along === 'z' ? col : cz));
            if (b && b.boundingBox === 'block' && typeof b.height === 'number' &&
                Math.abs(b.height - 0.5) < 0.05) return true;
          } catch (_) {}
        }
      }
      return false;
    };
    // Один прыжок на весь проход. Если застой detection сработал в drive,
    // импульс уходит сразу (forward держится), затем обычный drive продолжается.
    let jumpPulsed = false;
    const pulseJumpOnce = (target, reason) => {
      if (jumpPulsed || typeof deps.jumpPulse !== 'function' ||
          !halfBlockAheadToward(target)) return;
      jumpPulsed = true;
      log(`дверь: ${reason} — jumpPulse(150): полублок спереди`);
      try { deps.jumpPulse(150); }
      catch (err) { log(`дверь: ошибка jumpPulse: ${err && err.message}`); }
    };
    // Перед КАЖДЫМ drive (и на подходе к опоре, и в проходе) выравниваем
    // поперечную координату по центру оси (geom.center.x = 706.5 в живом
    // проходе): бот шёл x≈704.9 и цеплял блок #1035 ещё до входа в проём.
    // Неудача выравнивания НЕ прерывает проход — лог остаётся для диагностики.
    let alignBackedOff = false; // C: один отход назад на транзит при неудачном выравнивании
    const alignCrossAxis = async () => {
      if (typeof deps.alignAxis !== 'function') return;
      const xBefore = bot.entity && bot.entity.position
        ? bot.entity.position.x : null;
      let xAfter = xBefore;
      let tries = 0;
      // Один импульс под sneak может не сойтись: повторяем до 3 попыток.
      // После трёх неудач НЕ валим проход — идём обычным drive, лог остаётся.
      for (; tries < 3; tries++) {
        let ok = false;
        try { ok = !!await deps.alignAxis(geom.center.x); }
        catch (err) { log(`дверь: ошибка выравнивания по оси: ${err && err.message}`); }
        xAfter = bot.entity && bot.entity.position
          ? bot.entity.position.x : null;
        if (ok && Number.isFinite(xAfter) &&
            Math.abs(xAfter - geom.center.x) <= 0.1) break;
      }
      const fmt = (x) => Number.isFinite(x) ? x.toFixed(2) : '?';
      log(`дверь: выравнивание по оси: x=${fmt(xBefore)} → ${fmt(xAfter)}`);
      const offset = Number.isFinite(xAfter) ? Math.abs(xAfter - geom.center.x) : Infinity;
      if (tries >= 3 && offset > 0.3) {
        if (!alignBackedOff && typeof deps.stepBack === 'function') {
          alignBackedOff = true;
          log(`дверь: выравнивание не сошлось (offset=${offset.toFixed(2)}>0.3) — отход назад 0.7 бл. и повторный заезд по центру`);
          try { deps.stepBack(bot, 700); } catch (err) { log(`дверь: ошибка stepBack: ${err && err.message}`); }
        } else {
          log(`дверь: выравнивание не сошлось после 3 попыток — x=${fmt(xAfter)} ` +
            `при центре ${fmt(geom.center.x)}, продолжаем drive`);
        }
      } else if (tries >= 3) {
        log(`дверь: выравнивание не сошлось после 3 попыток — x=${fmt(xAfter)} ` +
          `при центре ${fmt(geom.center.x)}, продолжаем drive`);
      }
    };
    const driveCross = async (point, ms, onSlow) => {
      await alignCrossAxis();
      // alignAxis оставляет бот повёрнутым по мировой оси X: без поворота
      // следующий drive идёт «по x» в стенку. Строгий порядок: align → lookAt → drive.
      if (deps.lookAt) deps.lookAt(point);
      if (deps.clearControls) deps.clearControls();
      const before = bot.entity && bot.entity.position
        ? bot.entity.position.clone() : null;
      // onSlow в driveThroughDoor приходит на первом же тике moved<0.08 —
      // импульс уходит сразу, не дожидаясь 5-секундного таймаута drive.
      const cb = typeof deps.jumpPulse === 'function'
        ? () => { pulseJumpOnce(point, 'застой в проёме'); if (typeof onSlow === 'function') onSlow(); }
        : onSlow;
      await deps.drive(point, ms, cb);
      if (!before || jumpPulsed || !bot.entity || !bot.entity.position) return;
      // net-сдвиг за весь drive при плите #1022 бывает 0.3–0.5 бл.: старый
      // порог 0.08 не видел такой застой и прыжок не срабатывал вообще.
      const moved = distXZ(before, bot.entity.position);
      if (moved < 0.5 && halfBlockAheadToward(point)) {
        pulseJumpOnce(point, `застой moved=${moved.toFixed(3)}`);
      }
    };

    // Ручной drive застревает на полублоке #1022 (17:44:15: bot на Y=66.3).
    // Если дверь подтверждённо открыта, обычный A* через неё проходил раньше
    // (watch-foodids-live.log:339-344). Неподтверждённую дверь так НЕ трогаем.
    const tryOpenDoorAStar = async () => {
      if (typeof deps.navigateToOriginal !== 'function' ||
          typeof deps.isDoorOpenConfirmed !== 'function' || !deps.isDoorOpenConfirmed()) {
        return false;
      }
      log('дверь: A* через открытую дверь после неудачного ручного спуска');
      let arrived = false;
      deps.navigateToOriginal(target, Object.assign({}, params || {}, {
        onArrived: () => { arrived = true; },
      }));
      for (let i = 0; i < 40 && !arrived && !crossed(); i++) await sleep(100);
      if (crossed()) { await finishCrossed(); return true; }
      fail('дверь: ОШИБКА — A* через открытую дверь не пересек порог');
      return true;
    };

    deps.setActive(true);
    deps.stop();
    deps.clearControls();
    log(`дверь: осевой проход ${entering ? 'вход' : 'выход'} по ${geom.axis}, ` +
      `опора ${staging.x},${staging.y},${staging.z}`);

    const cross = async () => {
      logBlockMapOnce();
      // Открываем дверь на максимальном радиусе ПКМ ещё до спуска/ожиданий.
      await Promise.resolve(openEarlyWide()).catch((err) =>
        log(`дверь: ошибка раннего клика до спуска: ${err && err.message}`));
      // Если бот уже у двери — открываем мгновенно, до всех циклов и ожиданий.
      await Promise.resolve(openIfNear()).catch((err) =>
        log(`дверь: ошибка раннего открытия: ${err && err.message}`));
      // Бот может «прибыть» к опоре по XZ, но остаться на 1 блок выше проёма
      // (17:16:46: Y=65.9 при staging.y=65). Пассивное ожидание его не спускает:
      // lookAt+forward колотится в борт траншеи. Подтягиваем к опоре активно,
      // затем повторно проверяем atStaging — и только после этого fallback.
      // Когда бот далеко от опоры, ждём как раньше (A* ещё доводит).
      if (!atStaging()) {
        if (distXZ(bot.entity.position, staging) <= 2.0) {
          // Перед спуском откатываемся от плиты: bot висит на краю (onGround=false)
          // либо прямо спереди полублок #1022 h=0.5. Без отката forward качается.
          const nearLip = Math.abs(bot.entity.position.z - (staging.z + 0.5)) <= 1.5;
          if (nearLip && (bot.entity.onGround === false || halfBlockAhead())) {
            log('дверь: откат от плиты перед спуском (stepBack, без jump)');
            deps.clearControls();
            stepBackDrive(800);
          }
          // Короткое ожидание приземления, но НЕ отказ от движения: бот может
          // висеть над краем (17:37:31: velY=-0.95) и не приземлиться за 1.5 с.
          const landed = await waitOnGround(800);
          log(landed
            ? `дверь: активный спуск к опоре с Y=${bot.entity.position.y.toFixed(1)}`
            : `дверь: спуск при onGround=false с Y=${bot.entity.position.y.toFixed(1)}`);
          const before = bot.entity.position.clone();
          await alignCrossAxis(); // до контакта с #1035, не только в проёме
          await deps.drive(staging, 1000, descentOnSlow);
          if (!atStaging()) {
            // Сначала A* через открытую дверь — он не взбирается на плиту.
            if (await tryOpenDoorAStar()) return;
            // Последний resort, когда A* недоступен/дверь не подтверждена.
            // Карта 17:40:44: спереди полублок #1022 h=0.5, бот висит над плитой.
            // stepHeight=0.5 (патч №31) сам пронесёт — нужен свежий forward после
            // сброса контроля и короткого back. Не зависим от величины moved.
            const moved = distXZ(before, bot.entity.position);
            log(`дверь: повторный спуск после clearControls ` +
              `(moved=${moved.toFixed(3)}, без jump)`);
            deps.clearControls();
            stepBackDrive(200);
            // Не к опоре (там та же плита), а к центру проёма — мимо плиты.
            await alignCrossAxis();
            await deps.drive(geom.center, 700, descentOnSlow);
          }
        } else {
          for (let i = 0; i < 8 && !atStaging(); i++) await sleep(150);
        }
      }
      if (!atStaging()) {
        const p = bot.entity.position;
        const coords = `(${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)})`;
        // Бот уже в проёме: A* до опоры упирается в створку. Открываем дверь
        // и проталкиваем по оси, не запуская A* «насквозь».
        if (distXZ(p, door.position) <= 1.8) {
          log(`дверь: fallback — опора недостигнута, бот в проёме ${coords}`);
          await deps.ensureDoorOpen();
          await alignCrossAxis();
          await deps.drive(geom.center, 700);
          await alignCrossAxis();
          await deps.drive(farSide, 5000);
          if (crossed()) { await finishCrossed(); return; }
        }
        fail(`дверь: ОШИБКА — не дошёл до опорной точки ${coords}, ` +
          `A* через дверь запрещён`);
        return;
      }
      log(`дверь: у опоры X=${staging.x}, Y=${bot.entity.position.y.toFixed(1)}`);
      // Вход: опорная точка в 2.55 бл. от проёма — вне DOOR_OPEN_REACH (2.2),
      // но внутри радиуса самого doorClick (4.5 бл. в index.js). Открываем
      // сразу, не дожидаясь 4×700 мс подтягивания и повторного ensureDoorOpen.
      // Выход (!come) эту ветку не заходит: у него staging внутри и клик уже был.
      const distToDoor = distXZ(bot.entity.position, door.position);
      const alreadyOpen = typeof deps.isDoorAlreadyOpen === 'function' &&
        !!deps.isDoorAlreadyOpen();
      log(`дверь: ранняя диагностика entering=${entering} crossed=${crossed()} ` +
        `earlyOpen=${!!earlyOpen} dist=${distToDoor.toFixed(2)} ` +
        `alreadyOpen=${alreadyOpen}`);
      if (entering && !crossed() && !earlyOpen) {
        // Дверь может быть уже открыта (в т.ч. без 0x35) — прямой toggle тогда
        // ЗАКРЫЛ бы её. Проверка та же, что guard в index.js + флаг отправленного клика.
        if (alreadyOpen) {
          log('дверь: уже открыта (meta совпадает), ранний клик пропущен');
          earlyOpen = Promise.resolve(true);
        } else {
          log('дверь: ранний клик на входе у опоры, до цикла drive');
          earlyOpen = Promise.resolve(deps.doorClick('open')).then((meta) => {
            if (meta != null && meta !== false && deps.rememberOpenMeta) deps.rememberOpenMeta(meta);
            else log('дверь: 0x35 не пришёл, проверяем пересечение');
          });
          await earlyOpen.catch((err) =>
            log(`дверь: ошибка раннего клика: ${err && err.message}`));
        }
      }
      let correctiveActionDone = false; // Rule 3: 0 or 1 corrective click per transit
      const onSlow = () => {
        if (correctiveActionDone) return;
        // C: корректирующий клик только если дверь считается ЗАКРЫТОЙ.
        if (deps.isDoorAssumedOpen && deps.isDoorAssumedOpen()) {
          log('дверь: Rule3: дверь открыта нами — корректирующий клик запрещён, только выравнивание');
          correctiveActionDone = true;
          return;
        }
        // C: бюджет — максимум 2 клика открытия за транзит.
        if (openClicksSent >= 2) {
          log('дверь: Rule3: лимит кликов открытия исчерпан — корректирующий клик запрещён');
          correctiveActionDone = true;
          return;
        }
        correctiveActionDone = true;
        (async () => {
          try {
            const axis = geom.axis === 'x' ? 'x' : 'z';
            // C: сдвиг измеряем строго после клика открытия + паузы 300 мс;
            // p0 берём после паузы, затем 700 мс движения (align), потом p1.
            await sleep(300);
            const p0 = bot.entity && bot.entity.position ? bot.entity.position[axis] : null;
            log('дверь: упор — 700мс выравнивание по оси проёма без клика (Rule 3)');
            try { await alignCrossAxis(); } catch (e) { log(`дверь: ошибка align при Rule3: ${e && e.message}`); }
            await sleep(700);
            const p1 = bot.entity && bot.entity.position ? bot.entity.position[axis] : null;
            let delta = 0;
            if (typeof p0 === 'number' && typeof p1 === 'number') delta = Math.abs(p1 - p0);
            log(`дверь: Rule3 сдвиг по оси ${axis}: ${delta.toFixed(3)} (за 700мс)`);
            if (delta >= 0.15) {
              log('дверь: касание края при сдвиге>=0.15 за 700мс — 0 force-кликов');
              return;
            }
            log('дверь: Rule3 — один корректирующий клик (сдвиг<0.15)');
            const meta = await Promise.resolve(deps.doorClick('open')).catch((err) => {
              log(`дверь: ошибка корректирующего клика: ${err && err.message}`);
              return null;
            });
            openClicksSent++;
            if (meta != null && meta !== false && deps.rememberOpenMeta) deps.rememberOpenMeta(meta);
            else if (meta == null) log('дверь: 0x35 не пришёл после корректирующего клика');
            if (typeof deps.onCorrectiveClickDone === 'function') {
              try { deps.onCorrectiveClickDone(); } catch (e) { log(`дверь: ошибка onCorrectiveClickDone: ${e && e.message}`); }
            }
          } catch (e) {
            log(`дверь: Rule3 ошибка: ${e && e.message}`);
          }
        })();
      };
      for (let attempt = 0; attempt < 2 && !crossed(); attempt++) {
        for (let i = 0; i < 4 && !crossed() &&
             distXZ(bot.entity.position, door.position) > clickDistance; i++) {
          await driveCross(onAxis(attempt === 0 ? staging : geom.center), 700, onSlow);
        }
        if (distXZ(bot.entity.position, door.position) <= clickDistance) {
          await deps.ensureDoorOpen();
        }
        await driveCross(onAxis(geom.center), 2200, onSlow);
        await driveCross(onAxis(farSide), 5000, onSlow);
        // Выравнивание только если бот ещё НЕ за плоскостью: иначе он уже
        // пересёк проём (с запасом 0.3) и откат к staging увёл бы его назад.
        if (!crossed() && !pastPlane() && attempt === 0) {
          log('дверь: порог не пересечён — выравнивание по центру проёма (без отката)');
          await driveCross(onAxis(geom.center), 1200, onSlow);
          if (distXZ(bot.entity.position, door.position) <= clickDistance) {
            await deps.ensureDoorOpen();
          }
        }
      }
      if (!crossed()) {
        fail('дверь: ОШИБКА — порог не пересечён после 2 попыток, A* не запускаю');
        return;
      }
      await finishCrossed();
    };

    // Старт прохода: открываем до A* к опоре, если бот уже в радиусе 2.2 бл.
    Promise.resolve(openIfNear()).catch((err) =>
      log(`дверь: ошибка раннего открытия: ${err && err.message}`));
    if (atStaging()) { cross(); return; }
    log(`дверь: A* до опорной точки ${staging.x},${staging.y},${staging.z}`);
    deps.navigateToOriginal(staging, { onArrived: cross });
  };
}

module.exports = {
  doorGeometry, fallbackDoorGeometry, sideOfDoor, doorCrossState, isAtStaging,
  hasCrossed, forageExit, createDoorTransit, distXZ, DOOR_OPEN_REACH, CROSS_MARGIN,
};
