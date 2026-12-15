'use strict';
require('dotenv').config();

/*
 * Минимальный бот: только подключение к локальному LAN-миру BTW CE 3.1.1
 * (Minecraft 1.6.4, protocol 78). Ни добычи, ни выживания, ни команд.
 * watch.js отвечает за переподключение и актуальный порт.
 */

const fs = require('fs');
const path = require('path');
const mf = require('mineflayer');
const navigatePlugin = require('mineflayer-navigate')(mf);
const ITEMS = mf.items || {};
let BLOCKS = {};
try { BLOCKS = require('mineflayer/lib/enums/blocks.json'); } catch (_) {}
const Vec3 = require('vec3').Vec3;
const cfg = require('./config');
const { LOG_DIR } = require('./lan-port');
const {
  createDoorTransit: makeDoorTransit, forageExit: makeForageExit,
  doorGeometry: makeDoorGeometry, fallbackDoorGeometry: makeFallbackDoorGeometry,
  doorCrossState, sideOfDoor, DOOR_OPEN_REACH,
} = require('./door-controller');
// Атомарные навыки Группы А. Общие гонки остаются здесь и передаются в deps.
const skillSurvival = require('./skills/survival');
const skillInventory = require('./skills/inventory');
const skillBlocks = require('./skills/blocks');
const skillChest = require('./skills/chest');
// Атомарные навыки Группы B: перемещение и сбор лута. Состояние и подмена
// bot.navigate.to остаются в замыкании startBot(), а не в модулях.
const skillMovement = require('./skills/movement');
const skillForage = require('./skills/forage');
const skillFarming = require('./skills/farming');
const skillMelon = require('./skills/melon');
const skillDoorClose = require('./skills/door-close');
const skillDoorState = require('./skills/door-state');
const skillNavThreat = require('./skills/nav-threat');
// Water-escape decisions: pure bounded attempts; effects stay in index.js.
const waterEscape = require('./skills/water-escape');
// Охота и рыбалка: только диагностические команды, авто-ветку НЕ включаем.
const skillHunting = require('./skills/hunting');
const skillFishing = require('./skills/fishing');
// Консервативный first-run bootstrap. Гипотезы BTW не считаются фактами.
const skillBootstrap = require('./skills/bootstrap');
// Постраничный !help: одно сообщение ≤99 символов вместо 13 пакетов подряд.
const skillHelp = require('./skills/help');
// !autoeat [1|0]: чистая логика статус/включить/выключить без toggle.
const skillAutoEat = require('./skills/autoeat');
// Фаза луны по полному worldTime из пакетов 0x04.
const moon = require('./skills/moon');
// Auto-pilot (BOT_PILOT=1, scaffold) + scheduler thresholds wiring.
const scheduler = require('./scheduler');
const autoPilot = require('./auto-pilot');
// JSONL-телеметрия действий: logs/telemetry.jsonl (ротация при старте сессии).
// Модуль выключен, пока startBot() не вызовет sessionStart() — юнит-тесты
// скиллов не пишут в боевой лог.
const telemetry = require('./telemetry');
// Пройденные клетки бота/мобов: persistent trails.json, стоимость A* ×0.3.
const trails = require('./trails');

const HEARTBEAT_FILE = path.join(__dirname, 'bot-heartbeat.json');
const SAFE_FILE = path.join(__dirname, 'home.json'); // безопасная точка (убежище)
const GARDEN_FILE = path.join(__dirname, 'garden.json'); // центр огорода для прополки
const GARDEN_SEEDS_FILE = path.join(__dirname, 'garden-seeds.json'); // ID семян/мотыги из сундука
const SAW_FILE = path.join(__dirname, 'saw.json'); // точка перед лезвием пилы #226
const CONTAINER_FILE = path.join(__dirname, 'container-blocks.json'); // ID контейнеров
// Сундуки/корзины ванили и BTW CE (1031 корзинка, 1035 сундук, 1054 большая корзина,
// 95 запертый сундук) — иначе !containers и !честдамп их не видят.
const VANILLA_CONTAINERS = new Set([54, 146, 130, 138, 149, 150, 154, 95, 1031, 1035, 1054]);
// Имена BTW CE, вытащенные из BTWItems.class + lang. Полный список ID еды
// теперь грузит skills/inventory.js из btw-food-ids.json.
let BTW_ITEM_NAMES = {};
try { BTW_ITEM_NAMES = JSON.parse(fs.readFileSync(path.join(__dirname, 'btw-item-names.json'), 'utf8')); } catch (_) {}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Координаты для ctx телеметрии: без Vec3/дробей, чтобы строки были короткими.
const pointCtx = (p) => (p && p.x != null && p.y != null && p.z != null
  ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }
  : null);

// For !come: if player stands in water (8/9), pick a nearby dry standable point (radius 3-4).
function findDryShoreNearPlayer(bot, playerPos) {
  if (!bot || !playerPos) return null;
  const px = Math.floor(playerPos.x), py = Math.floor(playerPos.y), pz = Math.floor(playerPos.z);
  const feet = bot.blockAt(new Vec3(px, py, pz));
  const below = bot.blockAt(new Vec3(px, py - 1, pz));
  const inWater = (feet && (feet.type === 8 || feet.type === 9)) || (below && (below.type === 8 || below.type === 9));
  if (!inWater) return null;
  for (let r = 1; r <= 4; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue; // ring
        for (let dy = -1; dy <= 1; dy++) {
          const x = px + dx, y = py + dy, z = pz + dz;
          const f = bot.blockAt(new Vec3(x, y, z));
          const b = bot.blockAt(new Vec3(x, y - 1, z));
          const h = bot.blockAt(new Vec3(x, y + 1, z));
          if (!b || b.type === 8 || b.type === 9 || b.type === 10 || b.type === 11) continue;
          if (b.boundingBox !== 'block') continue;
          if (!f || f.type !== 0) continue; // feet must be air (dry)
          if (h && h.boundingBox !== 'empty' && h.type !== 0) continue;
          return new Vec3(x, y, z);
        }
      }
    }
  }
  return null;
}

// Настройки авто-поведения. Всё можно переопределить переменными окружения.
const DANGER_RADIUS = Number(process.env.BOT_DANGER_RADIUS || 10);
const SHELTER_DUSK = Number(process.env.BOT_SHELTER_DUSK || 12000);
// Packets 0x04 могут приходить с отрицательным time (например -275 = 05:43
// по циферблату), поэтому рассвет не ждём строго до нуля.
const SHELTER_DAWN = Number(process.env.BOT_SHELTER_DAWN || -600);
const SHELTER_MAX_DIST = Number(process.env.BOT_SHELTER_MAX_DIST || 256);
// Дневной обход укрытия: выйти, собрать разбросанный лут, вернуться до темна.
// BOT_FORAGE=0 выключает режим, BOT_FORAGE_RADIUS задаёт радиус обхода.
const FORAGE = process.env.BOT_FORAGE !== '0';
const FORAGE_RADIUS = Number(process.env.BOT_FORAGE_RADIUS || 30);
const FORAGE_RETURN_TICK = Number(process.env.BOT_FORAGE_RETURN || 11000);
const FORAGE_OUTSIDE_MS = Number(process.env.BOT_FORAGE_OUTSIDE_MS || 180000);
// BTW режет скорость при низких HP/сытости — не выходим голодными/ранеными.
const FORAGE_MIN_HP = Number(process.env.BOT_FORAGE_MIN_HP || 10);
const FORAGE_MIN_FOOD = Number(process.env.BOT_FORAGE_MIN_FOOD || 25);
const BOT_PILOT = process.env.BOT_PILOT === '1';
const GARDEN_RADIUS = Number(process.env.BOT_GARDEN_RADIUS || 8);
// Классификация модовых мобов по числовому типу из 0x18. Неизвестные типы
// считаем нейтральными, чтобы не эвакуироваться из-за мирных BTW-мобов.
let MOB_HOSTILE_IDS = new Set([50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 66]);
// 94 (спрут) и 95 (волк) и 120 (житель) проверяются отдельно в isHostileMob().
let MOB_PASSIVE_IDS = new Set([65, 90, 91, 92, 93, 96, 97, 98, 99, 100, 120]);
try {
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, 'mob-types.json'), 'utf8'));
  if (Array.isArray(m.hostile)) MOB_HOSTILE_IDS = new Set(m.hostile.map(Number));
  if (Array.isArray(m.passive)) MOB_PASSIVE_IDS = new Set(m.passive.map(Number));
} catch (_) {}
// Авто-поедание по умолчанию выключено: на этом стеке 0x0f с едой кикает
// клиента без BTW-хандшейка. Включается только явным BOT_AUTO_EAT=1.
let AUTO_EAT = process.env.BOT_AUTO_EAT === '1';
// Режим выживания: приоритет HP/еды/угроз ночью над обходом и огородом.
let survival = process.env.BOT_SURVIVAL !== '0';
const SURVIVAL_EAT_FOOD = Number(process.env.SURVIVAL_EAT_FOOD || 16);
const SURVIVAL_THREAT_RADIUS = Number(process.env.SURVIVAL_THREAT_RADIUS || 12);
const SURVIVAL_MIN_HP = Number(process.env.SURVIVAL_MIN_HP || 12);
const SURVIVAL_MIN_FOOD = Number(process.env.SURVIVAL_MIN_FOOD || 12);
const SURVIVAL_LEAVE_HP = Number(process.env.SURVIVAL_LEAVE_HP || 16);
const SURVIVAL_LEAVE_FOOD = Number(process.env.SURVIVAL_LEAVE_FOOD || 16);
const MOB_TYPES_FILE = path.join(__dirname, 'mob-types.json');
let MOD_MOB_TYPES = {};
try { MOD_MOB_TYPES = JSON.parse(fs.readFileSync(MOB_TYPES_FILE, 'utf8')); } catch (_) {}
const HOSTILE_MOBS = new Set([
  'creeper', 'skeleton', 'spider', 'giantZombie', 'zombie', 'slime', 'ghast',
  'zombiePigman', 'enderman', 'caveSpider', 'silverfish', 'blaze', 'magmaCube',
  'enderDragon', 'wither', 'witch',
]);
// Всё, что не перечислено здесь, считаем потенциально опасным — у BTW есть
// свои мобы, которых старый mineflayer не знает (mobType === undefined).
const PASSIVE_MOBS = new Set([
  'pig', 'sheep', 'cow', 'chicken', 'squid', 'wolf', 'mooshroom', 'snowman',
  'ocelot', 'ironGolem', 'villager', 'bat',
]);

// Срез состояния для heartbeat и логов.
const state = {
  health: null, food: null, saturation: null, position: null,
  threats: 0, threat: null, night: false, mode: 'idle', safePoint: null,
  forageEnabled: true, foragePhase: 'off', garden: null, saw: null,
  survival: true, survivalState: 'idle', threatReason: null, canLeaveShelter: false,
  noChunkMs: 0, // >10 c без блока под ногами = расхождение потока, бот «слеп»
};

function loadSafePoint() {
  try {
    const p = JSON.parse(fs.readFileSync(SAFE_FILE, 'utf8'));
    if (p && isFinite(p.x) && isFinite(p.y) && isFinite(p.z)) {
      return new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
    }
  } catch (_) {}
  return null;
}

function saveSafePoint(point) {
  fs.writeFileSync(SAFE_FILE, JSON.stringify({
    x: point.x, y: point.y, z: point.z,
  }));
}

function loadGarden() {
  try {
    const g = JSON.parse(fs.readFileSync(GARDEN_FILE, 'utf8'));
    if (g && isFinite(g.x) && isFinite(g.y) && isFinite(g.z)) {
      return {
        center: new Vec3(Math.floor(g.x), Math.floor(g.y), Math.floor(g.z)),
        radius: Number.isFinite(g.radius) && g.radius > 0 ? g.radius : GARDEN_RADIUS,
      };
    }
  } catch (_) {}
  return null;
}

function saveGarden(g) {
  fs.writeFileSync(GARDEN_FILE, JSON.stringify({
    x: g.center.x, y: g.center.y, z: g.center.z, radius: g.radius,
  }));
}

// Пила #226: задаём ТОЧКУ ПЕРЕД ЛЕЗВИЕМ, а не сам блок пилы. Бот встаёт
// на 2.0–3.5 бл. от неё (skills/melon.js) и не становится на эту клетку.
function loadSaw() {
  try {
    const s = JSON.parse(fs.readFileSync(SAW_FILE, 'utf8'));
    if (s && isFinite(s.x) && isFinite(s.y) && isFinite(s.z)) {
      return new Vec3(Math.floor(s.x), Math.floor(s.y), Math.floor(s.z));
    }
  } catch (_) {}
  return null;
}

function saveSaw(point) {
  fs.writeFileSync(SAW_FILE, JSON.stringify({
    x: point.x, y: point.y, z: point.z,
  }));
}

// ID семян/инструментов берём из рантайм-дампа сундука, не из JAR.
const parseIdList = (value) => new Set(String(value == null ? '' : value)
  .split(/[\s,;]+/).map(Number)
  .filter((n) => Number.isFinite(n) && n >= 0));
let GARDEN_SEED_IDS = new Set();
let GARDEN_TOOL_IDS = new Set();
let GARDEN_WEED_IDS = new Set();
try {
  const seeds = JSON.parse(fs.readFileSync(GARDEN_SEEDS_FILE, 'utf8'));
  (Array.isArray(seeds.seeds) ? seeds.seeds : []).forEach((s) => {
    if (s && s.id != null) GARDEN_SEED_IDS.add(Number(s.id));
  });
  (Array.isArray(seeds.tools) ? seeds.tools : []).forEach((s) => {
    if (s && s.id != null) GARDEN_TOOL_IDS.add(Number(s.id));
  });
  // Если в дампе появятся подтверждённые ID сорняков — они попадут сюда.
  (Array.isArray(seeds.weeds) ? seeds.weeds : []).forEach((s) => {
    if (s && s.id != null) GARDEN_WEED_IDS.add(Number(s.id));
  });
} catch (_) {}
// Подтверждённых ID сорняков в реестре НЕТ: #31/#32 — лишь гипотеза,
// поэтому дефолт пустой, а ID задаются явно через BOT_GARDEN_WEED_IDS.
if (process.env.BOT_GARDEN_WEED_IDS) GARDEN_WEED_IDS = parseIdList(process.env.BOT_GARDEN_WEED_IDS);
// Зрелость по metadata тоже гипотеза: дефолт пустой → всё неизвестное growing.
const GARDEN_MATURE_META = parseIdList(process.env.BOT_GARDEN_MATURE_META);
const gardenOptions = () => ({
  weedIds: new Set(GARDEN_WEED_IDS),
  matureMeta: new Set(GARDEN_MATURE_META),
  farmlandIds: skillFarming.FARMLAND_IDS,
  log,
});

function loadContainerIds() {
  const ids = new Set(VANILLA_CONTAINERS);
  try {
    const list = JSON.parse(fs.readFileSync(CONTAINER_FILE, 'utf8'));
    (Array.isArray(list) ? list : []).forEach((id) => {
      if (Number.isFinite(Number(id))) ids.add(Number(id));
    });
  } catch (_) {}
  return ids;
}

function saveContainerIds(ids) {
  fs.writeFileSync(CONTAINER_FILE, JSON.stringify(Array.from(ids).sort((a, b) => a - b)));
}

// Имена BTW-предметов: сгенерированы из btwce-3.1.1.jar и ru_RU.lang.
let BTW_NAMES = {};
try {
  BTW_NAMES = JSON.parse(fs.readFileSync(path.join(__dirname, 'btw-item-names.json'), 'utf8'));
} catch (_) {}
BTW_NAMES[2295] = 'Шерсть [fcItemWool]';

let BTW_BLOCK_NAMES = {};
try {
  BTW_BLOCK_NAMES = JSON.parse(fs.readFileSync(path.join(__dirname, 'btw-block-names.json'), 'utf8'));
} catch (_) {}
const BLOCK_NAME_OVERRIDES = {
  1036: 'Деревянная дверь (низ)',
  1037: 'Деревянная дверь (верх)',
};
const blockName = (id) => {
  if (BLOCK_NAME_OVERRIDES[id]) return BLOCK_NAME_OVERRIDES[id];
  if (BTW_BLOCK_NAMES[id]) return BTW_BLOCK_NAMES[id];
  const b = BLOCKS[id];
  return b && b.name ? b.name : `блок #${id}`;
};

function itemName(id, metadata) {
  // Ванильный «краситель» 351 с damage 15 — это костная мука (удобрение BTW).
  if (id === 351 && metadata === 15) return 'Костная мука';
  if (BTW_NAMES[id]) return BTW_NAMES[id];
  const vanilla = ITEMS[id];
  if (vanilla && vanilla.name && !String(vanilla.name).startsWith('modded_')) {
    return `${vanilla.name}${vanilla.displayName ? ` (${vanilla.displayName})` : ''}`;
  }
  return `мод-предмет #${id}`;
}

let bot = null;
let lastPacketAt = Date.now();
let reconnectTimer = null;
let heartbeatTimer = null;
let lookTimer = null;
// Таймеры цикла бота: очищаются в bot.on('end') ДО нового startBot(),
// иначе после reconnect работает старый survivalTimer и чат идёт пачками.
let monitorTimer = null;
let survivalTimer = null;
let recoveryTimer = null;
let logCommandTimer = null;
let moonTimer = null;
let pilotFastTimer = null;
let pilotSlowTimer = null;
// Ротация telemetry.jsonl выполняется один раз на процесс (не на reconnect),
// иначе после каждого обрыва прошлая сессия уезжала бы в telemetry_prev.
let telemetryStarted = false;

function log(message) {
  const time = new Date().toTimeString().slice(0, 8);
  console.log(`[${time}] ${message}`);
}

function writeHeartbeat() {
  try {
    fs.writeFileSync(HEARTBEAT_FILE, JSON.stringify({
      time: Date.now(),
      lastPacketAt,
      spawned: !!(bot && bot.entity && bot.entity.position),
      alive: !!(bot && bot.isAlive),
      health: state.health,
      food: state.food,
      position: state.position,
      threats: state.threats,
      tick: bot.time && bot.time.day,
      night: state.night,
      mode: state.mode,
      forage: state.forageEnabled,
      foragePhase: state.foragePhase,
      safePoint: state.safePoint,
      garden: state.garden,
      saw: state.saw,
      survival: state.survival,
      survivalEnabled: state.survival,
      survivalState: state.survivalState,
      threatReason: state.threatReason,
      canLeaveShelter: state.canLeaveShelter,
      noChunkMs: state.noChunkMs,
    }));
  } catch (_) {}
}

function startBot() {
  // Телеметрия: один раз на процесс — ротация logs/telemetry.jsonl в
  // logs/telemetry_prev.jsonl и старт новой сессии. Ошибки fs глушит сам модуль.
  if (!telemetryStarted) {
    telemetryStarted = true;
    try {
      const started = telemetry.sessionStart({ itemName });
      log(`телеметрия: ${started.ok ? 'пишу в' : 'fs-ошибка,'} ` +
        `${started.data && started.data.path} (session ${started.data && started.data.session})`);
      telemetry.record('session_start', {
        host: cfg.host, port: cfg.port, username: cfg.username,
        protocol: 'MC 1.6.4 / protocol 78 (BTW CE 3.1.1)',
      });
    } catch (err) {
      log(`телеметрия: не стартовала (${err && err.message})`);
    }
  }
  log(`Подключаюсь к ${cfg.host}:${cfg.port} как ${cfg.username} (Minecraft 1.6.4 / protocol 78)`);

  bot = mf.createBot({
    host: cfg.host,
    port: cfg.port,
    username: cfg.username,
  });

  // --- Fix 1: Перехватчики ошибок с выводом стектрейса ---
  // Чтобы бот не падал молча при crash/ disconnect, а логировал причину
  process.on('uncaughtException', (err) => {
    log(`UNCATCHED EXCEPTION: ${err.message}\n${err.stack}`);
  });
  bot.on('error', (err) => {
    log(`BOT ERROR (session resume/nav/etc): ${err.message}\n${err.stack}`);
  });

  // В старом mineflayer клиент доступен как bot.client; алиас _client — для
  // совместимости со способами отправки сырых пакетов.
  bot.client.on(0x04, (p) => {
    moon.feedTimePacket(p.time, p.age);
    // Сервер шлёт time = [−1,−1] (long -1) как «время не задано/цикл выключен».
    // mineflayer считает из него -23297 и бот ошибочно живёт в «ночи».
    if (p.time && p.time[0] === -1 && p.time[1] === -1) {
      if (bot.time) bot.time.day = null;
      return;
    }
    if (process.env.BOT_DIAG_TIME === '1') {
      log(`time packet: age=${JSON.stringify(p.age)} time=${JSON.stringify(p.time)} day=${bot.time && bot.time.day} raw=${moon.getLastRawTime()}`);
    }
  });
  // mineflayer 1.0.0 знает только ванильные типы мобов; для BTW запоминаем
  // числовой тип из 0x18, чтобы различать модовых мобов без правки node_modules.
  bot.client.on(0x18, (p) => {
    const e = bot.entities && bot.entities[p.entityId];
    if (e) e.mobTypeId = p.type;
  });
  bot.on('entitySwingArm', (e) => {
    // Размах руки — анимация, а НЕ урон. Раньше сюда ставился lastHurtAt,
    // из-за чего ветка 'получен урон' срабатывала постоянно и scanThreats
    // никогда не выполнялся. Только диагностика, не чаще 1 раза в секунду.
    const event = skillSurvival.classifyDamageEvent({
      source: 'entitySwingArm', entity: e, botEntity: bot.entity,
    });
    if (process.env.BOT_DIAG_SWING !== '1' || event.data.damage) return;
    const now = Date.now();
    if (now - lastSwingLogAt < 1000) return;
    lastSwingLogAt = now;
    log(`[SURVIVAL] swing arm entityType=${e && e.mobTypeId != null ? e.mobTypeId : '?'} ` +
      `self=${event.data.self}`);
  });
  bot.on('entityHurt', (e) => {
    // mineflayer@1.0.0 шлёт entityHurt для ЛЮБОГО entity (0x12/0x14).
    // Подтверждаем урон только по собственному entity бота.
    const event = skillSurvival.classifyDamageEvent({
      source: 'entityHurt', entity: e, botEntity: bot.entity,
    });
    if (event.data.damage) {
      lastHurtAt = Date.now();
      hurtEventAt = lastHurtAt; // новое подтверждение удара, не «хвост» 3 c
      try {
        if (typeof BOT_PILOT !== 'undefined' && BOT_PILOT && typeof pilotScheduler !== 'undefined' && pilotScheduler && typeof pilotScheduler.triggerEmergency === 'function') {
          pilotScheduler.triggerEmergency('hurt');
        }
      } catch (_) {}
    }
  });
  bot._client = bot.client;
  bot.client.on(0x38, (p) => {
    if (process.env.BOT_DIAG_CHUNK !== '1') return;
    const meta = p.data && p.data.meta;
    if (meta) log(`chunk bulk addBitMap=${meta.map((m) => m.addBitMap).join(',')} bitMap=${meta.map((m) => m.bitMap).join(',')}`);
  });
  // Raw socket writes are forbidden. Game packets must use bot.client.write(id, params)
  // with a verified serializer schema. `!send` / `!pkm` diagnostic raw modes are disabled.
  // No raw socket write or raw packet mode is installed.

  // BTW CE проверяет версию мода кастомными пакетами 0xfa/0xa9:
  //   канал <modid>|VC     — сервер шлёт writeUTF(serverVersion)
  //   канал <modid>|VC_Ack — клиент отвечает writeUTF(localVersion)
  // Отвечаем только на реальный запрос и только один раз на канал.
  const vcAnswered = new Set();
  const onPluginMessage = (p, packetId) => {
    if (!p) return;
    let ch = '';
    if (typeof p.channel === 'string') ch = p.channel;
    else if (Buffer.isBuffer(p.channel)) {
      const raw = p.channel;
      // 0xa9 несёт канал как byteArray16 в UTF-16BE; 0xfa — как string.
      const swapped = Buffer.from(raw);
      for (let i = 0; i + 1 < swapped.length; i += 2) {
        const t = swapped[i]; swapped[i] = swapped[i + 1]; swapped[i + 1] = t;
      }
      const utf16 = swapped.toString('utf16le').replace(/\0/g, '');
      const utf8 = raw.toString('utf8').replace(/\0/g, '');
      ch = /[a-z]/i.test(utf16) && utf16.length < utf8.length ? utf16 : utf8;
      ch = ch.replace(/\0/g, '');
    }
    if (!ch) return;
    if (!/\|VC$/i.test(ch) || vcAnswered.has(ch)) return;
    vcAnswered.add(ch);
    let version = '3.1.1';
    if (Buffer.isBuffer(p.data) && p.data.length >= 2) {
      const len = p.data.readInt16BE(0);
      if (len > 0 && len + 2 <= p.data.length) version = p.data.slice(2, 2 + len).toString('utf8');
    }
    const v = Buffer.from(version, 'utf8');
    const data = Buffer.concat([Buffer.from([(v.length >> 8) & 0xff, v.length & 0xff]), v]);
    try {
      const ackCh = ch.replace(/VC$/i, 'VC_Ack');
      if (packetId === 0xa9) {
        const cb = Buffer.alloc(ackCh.length * 2);
        for (let i = 0; i < ackCh.length; i++) cb.writeUInt16BE(ackCh.charCodeAt(i), i * 2);
        bot._client.write(0xa9, { channel: cb, data });
      } else {
        bot._client.write(0xfa, { channel: ackCh, data });
      }
      log(`BTW handshake: отвечаю на ${ch} через 0x${packetId.toString(16)}, версия ${version}`);
    } catch (err) {
      log(`BTW handshake error: ${err.message}`);
    }
  };
  bot.client.on(0xfa, (p) => onPluginMessage(p, 0xfa));
  bot.client.on(0xa9, (p) => onPluginMessage(p, 0xa9));

  const buildUseItem = (food) => {
    const slot = food
      ? [
        (food.type >> 8) & 0xff, food.type & 0xff,
        food.count & 0xff,
        ((food.metadata || 0) >> 8) & 0xff, (food.metadata || 0) & 0xff,
        0xff, 0xff,
      ]
      : [0xff, 0xff];
    return Buffer.from([
      0x0f,
      0xff, 0xff, 0xff, 0xff, // x = -1 (int)
      0xff,                   // y = 255 (ubyte)
      0xff, 0xff, 0xff, 0xff, // z = -1 (int)
      0xff,                   // direction = -1 (byte)
      ...slot,
      // BTW/1.6.4 читает курсор как short/32000 — 6 байт, а не 3.
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    ]);
  };

  // Шаг 1: перехват исходящего block_place (0x0f). Подмена задаётся
  // функцией bot.setBlockPlaceOverride(fn), где fn(params | Buffer) возвращает
  // либо {id, params}, либо готовый Buffer (сырые байты), либо null — тогда
  // пакет дропается. По умолчанию пакет проходит без изменений.
  let blockPlaceOverride = null;
  let originalSocketWrite = null;
  const originalClientWrite = bot.client.write.bind(bot.client);
  bot.client.write = (packetId, params) => {
    // BTW CE кодирует факт установки мода в байте difficulty пакета 0xCC:
    // клиентский конструктор делает difficulty += 10, а сервер проверяет
    // cz.isBTWInstalled() -> difficulty >= 10 (и вычитает 10 обратно).
    // Ванильный бот шлёт 0..2 и получает «logged in without BTW installed»,
    // после чего сервер кикает любое действие 0x0F.
    if (packetId === 0xcc && params && typeof params.difficulty === 'number') {
      const vanillaDifficulty = params.difficulty;
      params = Object.assign({}, params, {
        locale: 'ru_RU',
        viewDistance: 0,
        chatFlags: 8,
        difficulty: vanillaDifficulty + 10,
        showCape: true,
      });
      log(`BTW handshake: 0xCC difficulty ${vanillaDifficulty} → ${params.difficulty} (BTW installed)`);
    }
    if (packetId === 0x10) {
      log(`[intercept] client.write 0x10 (slot): ${JSON.stringify(params)}`);
    }
    if (packetId === 0x0f || packetId === 0x0e) {
      log(`[intercept] client.write 0x${packetId.toString(16)}: ${JSON.stringify(params)}`);
      if (blockPlaceOverride) {
        const rep = blockPlaceOverride(params, packetId);
        if (Buffer.isBuffer(rep)) {
          return originalSocketWrite
            ? originalSocketWrite(rep)
            : originalClientWrite(rep[0], {});
        }
        if (rep && rep.id != null) return originalClientWrite(rep.id, rep.params);
        if (rep === null) return;
      }
    }
    return originalClientWrite(packetId, params);
  };
  bot.on('connect', () => {
    if (!bot.client.socket || bot.client.socket.__bpWrapped) return;
    const socket = bot.client.socket;
    originalSocketWrite = socket.write.bind(socket);
    socket.write = (data, ...rest) => {
      if (Buffer.isBuffer(data) && data[0] === 0x0f) {
        log(`[intercept] socket.write 0x0f raw: ${data.toString('hex')}`);
        if (blockPlaceOverride) {
          const rep = blockPlaceOverride(data);
          if (Buffer.isBuffer(rep)) return originalSocketWrite(rep, ...rest);
          if (rep && rep.raw) return originalSocketWrite(rep.raw, ...rest);
          if (rep === null) return;
        }
      }
      return originalSocketWrite(data, ...rest);
    };
    socket.__bpWrapped = true;
  });
  bot.setBlockPlaceOverride = (fn) => { blockPlaceOverride = fn; };

  lastPacketAt = Date.now();
  bot.client.on('packet', () => { lastPacketAt = Date.now(); });

  if (!heartbeatTimer) {
    heartbeatTimer = setInterval(writeHeartbeat, 5000);
    if (heartbeatTimer.unref) heartbeatTimer.unref();
  }
  writeHeartbeat();

  // Навигация: mineflayer-pathfinder требует mineflayer >=2, поэтому для
  // 1.6.4 используется совместимый mineflayer-navigate (A*).
  navigatePlugin(bot);
  trails.attach(bot, path.join(__dirname, 'trails.json'));
  [
    10, 11, 51,      // лава, огонь
    81,              // кактус
    30,              // паутина
    1013, 1014, 1015, 1016, // костры BTW
    251,             // разожжённый костёр
    1066,            // железные шипы
    1032, 3031, 3032, 3033, // бревенчатые шипы
  ].forEach((id) => { bot.navigate.blocksToAvoid[id] = true; });
  // BTW patch: не строить путь по верхушкам листвы (там бот падает).
  // Молдинги/сайдинги НЕ запрещаем — они есть в проёме двери, иначе A*
  // не находит путь к укрытию.
  Object.entries(BTW_BLOCK_NAMES).forEach(([id, name]) => {
    if (/листв|лист|leaf/i.test(name)) {
      bot.navigate.blocksToAvoid[Number(id)] = true;
    }
  });

  // BTW-блоки отсутствуют в ванильной таблице mineflayer 1.0.0, поэтому
  // выглядят как воздух. Опасные из них помечаем твёрдыми: тогда физика не
  // даст провалиться внутрь костра/шипов, а навигация обойдёт их.
  const BTW_SOLID_HAZARDS = new Set([
    251, 1013, 1014, 1015, 1016, // разожжённый костёр, костры
    1032, 3031, 3032, 3033,       // бревенчатые шипы
    1066,                          // железные шипы
    1035, 1034,                    // сундук и верстак: твёрдые, не опасные (дверь обрабатывается отдельно)
    1163,                          // Sparse Loose Grass Block (FallingFullBlock) — не планировать сквозь
  ]);
  const blockAtOriginal = bot.blockAt.bind(bot);
  bot.blockAt = (point) => {
    const block = blockAtOriginal(point);
    if (block && BTW_SOLID_HAZARDS.has(block.type)) block.boundingBox = 'block';
    return block;
  };

  let navTarget = null;
  let navRoute = []; // последний путь от pathFound — нужен для проверки угроз рядом с маршрутом
  // mineflayer-navigate вызывает callback() даже при stop('obstructed'), поэтому
  // событие 'arrived' приходит после ЛЮБОЙ остановки. Запоминаем причину, чтобы
  // не слать в чат ложное «Не дошёл», и не штурмовать одну цель по кругу.
  let lastNavStopReason = null;
  const navBlacklist = new Map();
  const navGoalKey = (key, p) => `${key || 'goal'}:${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
  const blockNavGoal = (key, p, ms = 45000) => {
    if (!p) return;
    navBlacklist.set(navGoalKey(key, p), Date.now() + ms);
    log(`навигация: цель ${navGoalKey(key, p)} заблокирована на ${Math.round(ms / 1000)} с`);
  };
  const isNavGoalBlocked = (key, p) => {
    if (!p) return false;
    return (navBlacklist.get(navGoalKey(key, p)) || 0) > Date.now();
  };
  const distToTarget = () => {
    if (!navTarget || !bot.entity) return -1; // внутренний sentinel «цели нет»
    const p = bot.entity.position;
    return Math.sqrt((p.x - navTarget.x) ** 2 + (p.z - navTarget.z) ** 2);
  };
  // В логах/чате остаток дистанции НЕ может уйти в минус (-1.0 из sentinel).
  const distForLog = () => Math.max(0, distToTarget());

  // Авто-поведение (мобы, ночь) не должно мешать ручным !go / !come.
  let manualUntil = 0;
  let survivalPaused = false; // Fix 3: флаг паузы survival-монитора при !stop
  let autoGoal = null;
  let safePoint = loadSafePoint();
  state.safePoint = safePoint;
  let garden = loadGarden();
  state.garden = garden;
  let saw = loadSaw();
  state.saw = saw;
  let gardenTrip = false;
  state.survival = survival;
  const containerIds = loadContainerIds();
  const tileEntities = new Map(); // позиции 0x84 — так находится плетёная корзина
  let autoLoot = false;
  let forage = FORAGE;
  state.forageEnabled = forage;
  let forageDoor = null;
  let forageDoorOpen = false;
  let foragePhase = 'off';
  let forageWalking = false;
  let forageDoorToggled = false;
  let forageDoorRetries = 0;
  const forageIgnore = new Map(); // id дропа → время, до которого не ходим
  // Bootstrap state lives here; skill remains stateless and receives callbacks.
  let bootstrapActive = false;
  let bootstrapAutoTimer = null;
  let forageTargetEntity = null;
  let pilotScheduler = null;
  let pilotSlowTickCount = 0;
  let forageNextAt = 0;
  let forageOutsideSince = 0;
  let forageLastDay = null;
  let pendingOpen = null;

  // Resource caches are valid only inside one life. Death/respawn increments
  // lifeEpoch; async work captures an epoch and returns stale_life instead of
  // acting on coordinates, drops, containers or trees from an older life.
  let lifeEpoch = 0;
  let bootstrapRunToken = null;

  // Transient scan caches. These are deliberately reset by clearResourceCaches;
  // persistent home/safePoint/home.json, verified containerIds and safety blocks
  // are NOT touched. (Some scans keep these only locally; resetting here makes
  // no stale value survive a life boundary.)
  let unreachable = new Set();
  let triedWaypoints = [];
  let origin = null;
  let point = null;
  let block = null;
  let found = null;
  let approach = null;
  let lastWaypoint = null;
  let failedCurrentTarget = null;

  const clearResourceCaches = (reason) => {
    const keepSafePoint = safePoint;
    const keepHomeFile = (() => { try { return fs.existsSync(SAFE_FILE); } catch (_) { return false; } })();

    navBlacklist.clear();
    forageIgnore.clear();
    forageDoor = null;
    forageDoorOpen = false;
    forageDoorToggled = false;
    forageDoorRetries = 0;
    tileEntities.clear();

    saw = null;
    state.saw = null;
    garden = null;
    state.garden = null;
    gardenTrip = false;

    navTarget = null;
    navRoute = [];
    lastNavStopReason = null;
    autoGoal = null;
    forageTargetEntity = null;
    pendingOpen = null;
    forageNextAt = 0;
    forageOutsideSince = 0;
    forageLastDay = null;
    forageWalking = false;
    foragePhase = 'off';
    state.foragePhase = 'off';

    villagerApproach.clear();
    villagerLastDist.clear();
    logUnknownMob.clear();

    unreachable.clear();
    triedWaypoints.length = 0;
    origin = null;
    point = null;
    block = null;
    found = null;
    approach = null;
    lastWaypoint = null;
    failedCurrentTarget = null;

    try {
      const navTrails = bot.navigate && bot.navigate.trails;
      if (trails.clear) trails.clear({ trails: navTrails });
      else if (navTrails) for (const k of Object.keys(navTrails)) delete navTrails[k];
    } catch (_) {}

    try { if (bot.navigate && bot.navigate._goalPoint != null) bot.navigate._goalPoint = null; } catch (_) {}

    // Verified container type IDs (`containerIds`), BTW safety blocks
    // (`BTW_SOLID_HAZARDS`), navigate.blocksToAvoid, persistent `safePoint`,
    // persistent `home`, `state.safePoint`, home.json and saw.json are preserved.
    safePoint = keepSafePoint; // no-op assignment documents the boundary; never clear home
    return { ok: true, data: { reason: reason || 'reset', lifeEpoch, homePreserved: !!safePoint || keepHomeFile } };
  };

  const staleLife = (epoch, stage) => ({ ok: false, reason: 'stale_life', data: { epoch, currentEpoch: lifeEpoch, stage: stage || null } });

  // Пакеты 0x84 приходят для любых tile entity. Запоминаем координаты и тип
  // блока — так контейнеры BTW discovering без хардкода ID.
  bot.client.on(0x84, (p) => {
    if (!bot.entity || Math.abs(p.x - bot.entity.position.x) > 64) return;
    const point = new Vec3(p.x, p.y, p.z);
    const block = bot.blockAt(point);
    if (block) tileEntities.set(`${p.x},${p.y},${p.z}`, { point, type: block.type });
  });

  const itemMatches = (item, query) => {
    if (!item || !query) return false;
    const q = String(query).toLowerCase();
    if (Number.isFinite(Number(query)) && item.type === Number(query)) return true;
    const name = itemName(item.type).toLowerCase();
    const vanilla = ITEMS[item.type];
    const raw = vanilla && vanilla.name ? String(vanilla.name).toLowerCase() : '';
    return name.includes(q) || raw.includes(q);
  };

  // Алиасы сохранены в области видимости onCommand; сама логика вынесена
  // в атомарные навыки. Общие гонки (eating и т.д.) остаются в index.js.
  const isFood = (item) => {
    const r = skillInventory.isFood(item, { itemName });
    return !!(r.ok && r.data.food);
  };
  // isFood остаётся «включающим» (allowToxic:true должен найти #367/#365).
  // Безопасный фильтр — отдельно: авто-поедание и арбузный цикл не берут
  // токсичные ID, даже если они распознаются как еда.
  const isToxicFood = (item) => skillInventory.TOXIC_FOOD_IDS.has(Number(item && item.type));
  const isSafeFood = (item) => isFood(item) && !isToxicFood(item);

  const logUnknownMob = new Set();
  const villagerApproach = new Map();
  const villagerLastDist = new Map();
  const mobDeps = () => ({
    hostiles: MOB_HOSTILE_IDS,
    passives: MOB_PASSIVE_IDS,
    hostileNames: HOSTILE_MOBS,
    passiveNames: PASSIVE_MOBS,
    itemNames: ITEMS,
    approach: villagerApproach,
    lastDist: villagerLastDist,
    unknown: logUnknownMob,
    log,
  });
  const isHostileMob = (e) => {
    const r = skillSurvival.isHostileMob(e, mobDeps());
    return !!(r.ok && r.data.hostile);
  };

  let eating = false;
  // Токсичное поедание — последняя мера: не более 2 неудач за ночь, иначе
  // возвращаемся к обычной логике и эвакуации (иначе return висел бы вечно).
  const TOXIC_EAT_MAX_FAILS = 2;
  let toxicEatFails = 0;
  const EAT_HOLD_MS = Number(process.env.BOT_EAT_HOLD_MS || 3000);

  const eatDeps = (extra) => Object.assign({
    isFood,
    itemName,
    log,
    isEating: () => eating,
    setEating: (value) => { eating = value; },
    waitFor: (predicate, ms) => waitFor(predicate, ms),
    holdMs: EAT_HOLD_MS,
  }, extra || {});
  // Телеметрия еды: поведение eatFood не меняется (тот же возврат и cb).
  // ACTION_RESULT пишется по факту onDone(err, food), т.к. 0x0f-поедание
  // асинхронное и синхронный ok() ещё не значит «съел».
  const eatFood = (cb, opts) => {
    const options = opts || {};
    const token = telemetry.startAction('eat', { allowToxic: !!options.allowToxic }, { bot });
    let settled = false;
    const done = (err, food) => {
      if (!settled) {
        settled = true;
        telemetry.endAction(token, {
          ok: !err,
          reason: err ? String(err.message || err) : null,
          before: token.before,
          after: telemetry.isActive() ? telemetry.snapshot(bot) : null,
          ctx: {
            allowToxic: !!options.allowToxic,
            food: food
              ? { id: food.type, count: food.count, name: itemName(food.type, food.metadata) }
              : null,
          },
        });
      }
      if (typeof cb === 'function') cb(err, food);
    };
    try {
      return skillInventory.eatBestFood(bot, eatDeps(Object.assign({ onDone: done }, options)));
    } catch (err) {
      // Колбэк уже мог быть вызван внутри (earlyFail) — не дублируем его.
      if (!settled) {
        settled = true;
        telemetry.endAction(token, {
          ok: false,
          reason: String(err && err.message || err),
          before: token.before,
          after: telemetry.isActive() ? telemetry.snapshot(bot) : null,
        });
      }
      throw err;
    }
  };

  const moveSlots = (from, to, cb) => {
    bot.clickWindow(from, 0, 0, (err) => {
      if (err) return cb(err);
      bot.clickWindow(to, 0, 0, cb);
    });
  };

  // Группа B: фильтр 'itemStack' и чёрные списки живут в skills/forage.js.
  // Для ручного !loot центр — позиция бота (как и раньше), для обхода — home.
  const lootDeps = (key, center) => ({
    center: center || (bot.entity && bot.entity.position),
    ignore: forageIgnore,
    key,
    isNavGoalBlocked: (point) => isNavGoalBlocked(key, point),
    // skills/forage.js:73 уже проверяет isSafe. Пересчёт на вызов, без кэша:
    // моб мог подойти к лоту после прошлого сканирования.
    isSafe: (e) => {
      const r = skillNavThreat.isLootSafe(bot, e, { isHostileMob });
      return !!(r.ok && r.data.safe);
    },
  });
  const nearestLoot = (maxDist) => {
    const r = skillForage.findNearestLoot(bot, maxDist, lootDeps('loot'));
    return r.ok ? r.data : null;
  };

  const findDoorNear = (center, radius) => {
    if (!center || !bot.entity) return null;
    let best = null;
    let bestDist = radius;
    for (let dy = -1; dy <= 2; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          const b = bot.blockAt(new Vec3(center.x + dx, center.y + dy, center.z + dz));
          if (!b || !(b.type === 64 || b.type === 71 || b.type === 1036 || b.type === 1037)) continue;
          const d = distXZ(b.position, center);
          if (d < bestDist) { bestDist = d; best = b; }
        }
      }
    }
    return best;
  };

  // --- Единый контроллер прохода двери #1036 -----------------------------
  // Успех — физическое пересечение плоскости проёма, а не 0x35: BTW CE 3.1.1
  // не шлёт blockUpdate инициатору клика. Отправленный toggle помечаем, чтобы
  // не дёргать дверь повторно только из-за отсутствия подтверждения.
  let doorTransitActive = false;
  let doorOpenMeta = null; // нормализованная meta нижней половины (для isOpen = (meta&0x04)!=0)
  let doorClosedMeta = null;
  let doorObservedMeta = null;
  let doorBlockUpdateAt = 0;

  const getDoorLowerBlock = () => {
    if (!forageDoor || !bot.blockAt) return null;
    const b = bot.blockAt(forageDoor.position);
    if (!b || (b.type !== 64 && b.type !== 71 && b.type !== 1036 && b.type !== 1037)) return null;
    if ((b.metadata & 0x08) !== 0) {
      const below = bot.blockAt(new Vec3(b.position.x, b.position.y - 1, b.position.z));
      return below && (below.type === 64 || below.type === 71 || below.type === 1036 || below.type === 1037) ? below : null;
    }
    return b;
  };
  const isDoorLowerOpen = (meta) => meta != null && (meta & 0x04) !== 0;
  // Rule 1: local tracker by lower door key "x,y,z"
  const doorAssumedOpen = new Map();
  const doorAssumedMeta = new Map();
  const doorLowerKey = (lb) => (lb && lb.position) ? `${Math.floor(lb.position.x)},${Math.floor(lb.position.y)},${Math.floor(lb.position.z)}` : null;
  const doorGetAssumedOpen = (key) => {
    if (!key) return null;
    return doorAssumedOpen.has(key) ? doorAssumedOpen.get(key) : null;
  };
  const doorInitAssumedOpenIfAbsent = (key, meta) => {
    if (!key) return null;
    if (doorAssumedOpen.has(key)) return doorAssumedOpen.get(key);
    const open = (meta != null && (meta & 0x04) !== 0);
    doorAssumedOpen.set(key, open);
    if (meta != null) doorAssumedMeta.set(key, meta);
    return open;
  };
  const doorSetAssumedOpen = (key, open) => { if (!key) return; doorAssumedOpen.set(key, !!open); };
  const doorInvertAssumedOpen = (key) => {
    if (!key) return null;
    const cur = doorAssumedOpen.has(key) ? doorAssumedOpen.get(key) : false;
    const next = !cur;
    doorAssumedOpen.set(key, next);
    return next;
  };
  const DOOR_AWAIT_CROSS_MS = 3000;
  let doorToggleSentAt = 0;
  // Глобальный анти-дребезг ПКМ: 0x0f не должен дёргать створку дважды в секунду.
  const DOOR_CLICK_DEDUPE_MS = 1500;
  let doorAwaitCross = false;
  // Фактическое пересечение порога текущим транзитом — общий guard watchdog'а.
  let doorCrossedFlag = false;
  let doorTransitEntering = true;
  // Отложенное закрытие: watchdog 2-с цикла добирает дверь, если проход
  // закончился в проёме или навигация дала ложный arrived.
  let doorClosePending = false;
  let doorCloseSentAt = 0;
  // Исходное состояние двери в рамках текущего прохода: была ли закрыта до
  // нашего первого клика «открыть» и открывали ли мы её mismas. Нужно, чтобы
  // вернуть дверь в исходное состояние после прохода и не закрывать чужую
  // уже открытую дверь. Сбрасывается в начале каждого транзита (setActive(true)).
  let doorWasInitiallyClosed = false;
  let doorOpenedByUs = false;
  // meta двери до первого клика «открыть» в текущем проходе (для защиты от
  // toggle-ловушки: если open не сработал, close не должен открыть дверь снова).
  let doorInitialMeta = null;
  // Время отправки toggle «открыть» (doorClick), для сравнения с doorBlockUpdateAt.
  let doorOpenAttemptAt = 0;
  // Последний центр, около которого искали дверь (координаты, т.к.
  // bot.entity.position мутирует в месте). Позволяет не перехватывать дверь
  // у далёкого safePoint при локальной навигации и наоборот.
  let lastDoorCenter = null;
  // ref-точка (safePoint или позиция бота), с которой started текущий транзит.
  // Используется в hasCrossed closeDoorWhenClear, чтобы считать пересечение
  // по той же точке, что и геометрия прохода.
  let doorTransitRef = null;
  try { if (!forageDoor && safePoint) forageDoor = findDoorNear(safePoint, 5); } catch (_) {}
  const doorState = skillDoorState.createDoorState();
  const doorClickGate = skillDoorState.createClickGate(DOOR_CLICK_DEDUPE_MS);

  bot.on('blockUpdate', (oldBlock, newBlock) => {
    if (!forageDoor || !newBlock || !newBlock.position) return;
    const d = forageDoor.position;
    const nb = newBlock.position;
    if (nb.x === d.x && nb.z === d.z && (nb.y === d.y || nb.y === d.y + 1)) {
      const t = newBlock.type;
      if (t === 64 || t === 71 || t === 1036 || t === 1037) {
        doorBlockUpdateAt = Date.now();
        const lower = getDoorLowerBlock();
        if (lower && lower.metadata != null) {
          doorObservedMeta = lower.metadata;
        } else if (newBlock.metadata != null) {
          if (nb.y === d.y + 1 || (newBlock.metadata & 0x08)) {
            const lowerPos = new Vec3(nb.x, nb.y - 1, nb.z);
            try {
              const lb = bot.blockAt ? bot.blockAt(lowerPos) : null;
              if (lb && lb.metadata != null && (lb.type === 64 || lb.type === 71 || lb.type === 1036 || lb.type === 1037)) {
                doorObservedMeta = lb.metadata;
              } else {
                doorObservedMeta = newBlock.metadata & ~0x08;
              }
            } catch (_) {
              doorObservedMeta = newBlock.metadata & ~0x08;
            }
          } else if (nb.y === d.y) {
            doorObservedMeta = newBlock.metadata;
          } else {
            doorObservedMeta = (newBlock.metadata & 0x08) ? (newBlock.metadata & ~0x08) : newBlock.metadata;
          }
        }
        const freshMeta = newBlock.metadata != null ? newBlock.metadata : doorObservedMeta;
        const oldMeta = oldBlock && oldBlock.metadata != null ? oldBlock.metadata : null;
        if (skillDoorState.shouldObserveMeta(oldMeta, freshMeta)) {
          doorState.observe(freshMeta);
        } else {
          const lower = getDoorLowerBlock();
          const lowerMeta = lower ? lower.metadata : null;
          const lastClickAt = Math.max(doorClickGate.lastAt('open'), doorClickGate.lastAt('close'));
          if (lowerMeta != null && skillDoorState.shouldReconcileStaleMeta(oldMeta, lowerMeta, { lastClickAt })) {
            doorState.observe(lowerMeta);
            log('дверь: blockUpdate без смены open-бита (y=' + nb.y + ', old=' + oldMeta + ', new=' + freshMeta + ') — сверка с нижней створкой meta=' + lowerMeta);
          } else {
            log('дверь: blockUpdate без смены open-бита (y=' + nb.y + ', old=' + oldMeta + ', new=' + freshMeta + ') — пропуск');
          }
        }
      }
    }
  });

  const doorClick = (intent, opts = {}) => {
    if (!forageDoor || !bot.entity) return Promise.resolve(null);
    const dist = distXZ(bot.entity.position, forageDoor.position);
    if (dist > 4.5) return Promise.resolve(null);
    const lowerNow = getDoorLowerBlock();
    const lk = doorLowerKey(lowerNow);
    const curMetaDbg = lowerNow ? lowerNow.metadata : null;
    // A: единственный источник истины — persistent tracker doorAssumedOpen.
    // openNow/meta — только диагностика и init, не решение о клике.
    const openNow = doorState.isOpen(lowerNow ? lowerNow.metadata : null);
    const assumed = lk ? doorInitAssumedOpenIfAbsent(lk, lowerNow ? lowerNow.metadata : null) : null;
    // shouldSendIntent сохранён как диагностический след (ранее был gate);
    // решение о клике принимается только по doorAssumedOpen.
    const willSendByIntent = skillDoorState.shouldSendIntent(intent, openNow);

    // A: дверь открыта нами — не открываем повторно, даже force.
    if (intent === 'open' && assumed === true) {
      log(`дверь: ПКМ открытия не нужен — уже открыта (doorAssumedOpen=true, meta=${curMetaDbg})`);
      return Promise.resolve(curMetaDbg != null ? curMetaDbg : true);
    }
    // A: дверь закрыта — не закрываем повторно.
    if (intent === 'close' && assumed === false) {
      log(`дверь: ПКМ закрытия не нужен — уже закрыта (doorAssumedOpen=false, meta=${curMetaDbg})`);
      return Promise.resolve(curMetaDbg != null ? curMetaDbg : true);
    }
    const now = Date.now();
    if (!doorClickGate.shouldSend(intent, now)) {
      if (intent === 'open') log(`дверь click(diag): intent=open gate blocked (dedupe)`);
      return Promise.resolve(false);
    }
    doorClickGate.mark(intent, now);
    try {
      const lk = doorLowerKey(getDoorLowerBlock());
      if (lk) doorInvertAssumedOpen(lk);
    } catch (_) {}
    let before = bot.blockAt ? bot.blockAt(forageDoor.position) : null;
    if (before && (before.metadata & 0x08) !== 0) {
      const below = bot.blockAt(new Vec3(before.position.x, before.position.y - 1, before.position.z));
      if (below && (below.type === before.type)) before = below;
    }
    const beforeMeta = before ? before.metadata : null;
    const seenAt = doorBlockUpdateAt;
    if (intent === 'open') {
      doorToggleSentAt = now;
      doorAwaitCross = true;
      if (beforeMeta == null || !skillDoorState.isOpenMeta(beforeMeta)) {
        doorOpenedByUs = true;
      } else {
        doorOpenedByUs = false;
      }
      doorOpenAttemptAt = now;
      if (doorInitialMeta == null && forageDoor && bot.entity && bot.blockAt) {
        const lower = getDoorLowerBlock();
        if (lower) doorInitialMeta = lower.metadata;
      }
      log(`дверь click(diag): SENT intent=open beforeMeta=${beforeMeta} lowerNow=${curMetaDbg} openNow=${openNow} force=${!!opts.force} pos=(${bot.entity.position.x.toFixed(2)},${bot.entity.position.y.toFixed(2)},${bot.entity.position.z.toFixed(2)})`);
    }
    bot.activateBlock(forageDoor);
    if (intent === 'open') doorState.afterClick('open');
    else doorState.afterClick('close');
    return new Promise((resolve) => {
      const t0 = Date.now();
      const check = () => {
        let cur = bot.blockAt ? bot.blockAt(forageDoor.position) : null;
        if (cur && (cur.metadata & 0x08) !== 0) {
          const below = bot.blockAt(new Vec3(cur.position.x, cur.position.y - 1, cur.position.z));
          if (below && (below.type === cur.type)) cur = below;
        }
        if (doorBlockUpdateAt > seenAt || (cur && cur.metadata !== beforeMeta)) {
          const meta = cur && cur.metadata != null ? cur.metadata : doorObservedMeta;
          resolve(meta != null ? meta : beforeMeta);
        } else if (Date.now() - t0 >= 500) resolve(null);
        else setTimeout(check, 50);
      };
      check();
    });
  };

  const ensureDoorOpen = async () => {
    if (!forageDoor || !bot.entity) return false;
    if (distXZ(bot.entity.position, forageDoor.position) > DOOR_OPEN_REACH) return false;
    if (isDoorAlreadyOpen()) {
      // Do not reset doorOpenedByUs here: if we opened in this transit it must be preserved.
      // Foreign/externally-opened doors are protected by wasInitiallyClosed=false in close-skip logic.
      return true;
    }
    const meta = await doorClick('open');
    if (meta != null && meta !== false) {
      if (skillDoorState.isOpenMeta(meta)) {
        doorOpenMeta = meta;
        log('дверь: открыта (meta=' + meta + ')');
      } else {
        doorOpenMeta = null;
        log('дверь: 0x35 не пришёл, meta=' + meta + ' — состояние по модели клика');
      }
    } else {
      doorOpenMeta = null;
      log('дверь: 0x35 не пришёл, meta=' + meta + ' — состояние по модели клика');
    }
    return isDoorAlreadyOpen();
  };

  const ensureDoorClosed = async () => {
    if (!forageDoor || !bot.entity) return false;
    const dist = distXZ(bot.entity.position, forageDoor.position);
    if (dist <= 1.2) return false;
    if (dist > 4.5) {
      log('дверь: закрытие не отправлено — вне радиуса (dist=' + dist.toFixed(2) + ')');
      return false;
    }

    const meta = await doorClick('close');
    doorAwaitCross = false;
    doorOpenedByUs = false;
    doorWasInitiallyClosed = false;
    doorInitialMeta = null;
    doorOpenAttemptAt = 0;
    if (meta != null && meta !== false) {
      if (!skillDoorState.isOpenMeta(meta)) {
        doorClosedMeta = meta;
        if (doorOpenMeta === meta) doorOpenMeta = null;
        log('дверь: закрыта (0x35), meta=' + meta);
      } else {
        log('дверь: 0x35 не пришёл/состояние не подтверждено (meta=' + meta + ')');
      }
    } else {
      log('дверь: 0x35 не пришёл, считаем закрытой');
    }
    return !isDoorAlreadyOpen();
  };

  // Общий guard для раннего открытия и для отложенного закрытия: либо meta
  // совпала, либо toggle уже отправлен, а 0x35 инициатору не приходит по BTW.
  const isDoorAlreadyOpen = () => {
    if (!forageDoor || !bot.entity) return false;
    const lower = getDoorLowerBlock();
    const meta = lower ? lower.metadata : null;
    if (meta != null) {
      doorState.observe(meta);
      return skillDoorState.isOpenMeta(meta);
    }
    if (doorState.assumed == null) {
      return doorAwaitCross && Date.now() - doorToggleSentAt < DOOR_AWAIT_CROSS_MS;
    }
    return doorState.assumed === true;
  };
  const isDoorConfirmedOpen = () => {
    if (!forageDoor || !bot.entity || doorOpenMeta == null) return false;
    const lower = getDoorLowerBlock();
    if (!lower || lower.metadata == null) return false;
    return isDoorLowerOpen(lower.metadata) === isDoorLowerOpen(doorOpenMeta) && lower.metadata === doorOpenMeta;
  };

  // Закрытие после реального выхода из проёма. Логика вынесена в
  // skills/door-close.js; здесь только состояние замыкания (pending/transit).
  const closeDoorWhenClear = (reason, extra) => skillDoorClose.closeDoorWhenClear(reason,
    Object.assign({
      bot,
      getDoor: () => forageDoor,
      isTransitActive: () => doorTransitActive,
      isDoorAlreadyOpen,
      getDoorWasInitiallyClosed: () => doorWasInitiallyClosed,
      getDoorOpenedByUs: () => doorOpenedByUs,
      getDoorLowerKey: () => doorLowerKey(getDoorLowerBlock()),
      getDoorAssumedOpenByKey: () => {
        const k = doorLowerKey(getDoorLowerBlock());
        return k ? (doorAssumedOpen.has(k) ? doorAssumedOpen.get(k) : undefined) : undefined;
      },
      markDoorClosedByUs: () => {
        const k = doorLowerKey(getDoorLowerBlock());
        if (k) doorAssumedOpen.set(k, false);
        doorOpenedByUs = false;
      },
      // Watchdog пересчитывает пересечение в момент вызова: флаг из fail()
      // мог устареть, если бот дошёл до проёма уже после провала транзита.
      // doorTransitRef — точка текущего транзита (doorRef из navigate.to),
      // fallback на safePoint для вызовов вне транзита (watchdog).
      hasCrossed: () => {
        if (doorCrossedFlag) return true;
        const ref = doorTransitRef || safePoint;
        if (!forageDoor || !bot.entity || !ref) return doorCrossedFlag;
        const geom = makeDoorGeometry(bot, forageDoor, ref);
        if (!geom) return doorCrossedFlag;
        const state = doorCrossState(
          bot.entity.position, forageDoor, ref, geom, doorTransitEntering);
        return !!(state.ok && state.data.crossed);
      },
      ensureDoorClosed,
      getPending: () => doorClosePending,
      setPending: (value) => {
        doorClosePending = value;
        if (!value) {
          // Pending cleared (closed/skipped/aborted flow ended): clear stale transit context.
          doorTransitRef = null;
          doorTransitEntering = true;
        }
      },
      getLastCloseSentAt: () => doorCloseSentAt,
      setLastCloseSentAt: (value) => { doorCloseSentAt = value; },
      log,
    }, extra || {}));

  // Прямое движение с детектором упирания в створку.
  const driveThroughDoor = (pt, timeoutMs, onSlow) => new Promise((resolve) => {
    const t0 = Date.now();
    let last = bot.entity.position.clone();
    // Точки уже заданы центрами блоков (+0.5) — ещё один сдвиг увёл бы в стену.
    bot.lookAt(pt, true);
    bot.setControlState('forward', true);
    log(`дверь: движение к ${pt.x},${pt.y},${pt.z}, старт ` +
      `${bot.entity.position.x.toFixed(1)},${bot.entity.position.z.toFixed(1)}`);
    let diagAt = 0;
    const iv = setInterval(() => {
      const cur = bot.entity.position;
      const moved = distXZ(cur, last);
      last = cur.clone();
      // Плита #1022 даёт moved за тик 0.022…0.244 — старый порог 0.008 и
      // накопление 4 тиков пропускали застой. Реагируем на ПЕРВЫЙ же тик <0.08,
      // без накопления. Активный спуск зовёт drive без onSlow — guard обязателен.
      if (moved < 0.08 && typeof onSlow === 'function') {
        onSlow();
      }
      if (Date.now() - diagAt >= 500) {
        diagAt = Date.now();
        // Диагностика застревания: что под ногами и по оси движения на 1–2 блока.
        // Только чтение blockAt — новых пакетов и прыжка нет.
        const fx = Math.floor(cur.x), fy = Math.floor(cur.y), fz = Math.floor(cur.z);
        const bId = (x, y, z) => {
          try {
            const b = bot.blockAt(new Vec3(x, y, z));
            if (!b) return '?';
            // #1022 (полублок) и #3 (полный) имеют разный height/boundingBox —
            // это видно прямо в логе хода, без догадок про ID.
            const bb = b.boundingBox || '?';
            const h = typeof b.height === 'number' ? b.height.toFixed(2) : '?';
            return `${b.type}(${bb},h=${h})`;
          } catch (_) { return '?'; }
        };
        const axis = Math.abs(pt.x - cur.x) >= Math.abs(pt.z - cur.z) ? 'x' : 'z';
        const step = axis === 'x'
          ? (Math.sign(pt.x - cur.x) || 1) : (Math.sign(pt.z - cur.z) || 1);
        const ahead = (n, dy) => axis === 'x'
          ? bId(fx + step * n, fy + dy, fz) : bId(fx, fy + dy, fz + step * n);
        log(`дверь: ход ${cur.x.toFixed(1)},${cur.z.toFixed(1)} ` +
          `до цели ${distXZ(cur, pt).toFixed(1)} moved=${moved.toFixed(3)} ` +
          `блоки под=${bId(fx, fy - 1, fz)} ` +
          `спереди=${ahead(1, 0)},${ahead(2, 0)} ` +
          `низ=${ahead(1, -1)},${ahead(2, -1)} по ${axis}`);
      }
      const arrived = distXZ(cur, pt) <= 0.7;
      if (arrived || Date.now() - t0 > timeoutMs) {
        clearInterval(iv);
        bot.setControlState('forward', false);
        resolve(cur);
      }
    }, 100);
  });

  // Если блоки траншеи ещё не загружены, doorGeometry() даёт null и прямой A*
  // уходит в обрыв. Резервная ось по связке door/safePoint сохраняет транзит.
  const doorGeometryForTransit = (door, safe) => {
    const ref = safe || (bot.entity && bot.entity.position);
    return makeDoorGeometry(bot, door, ref) || makeFallbackDoorGeometry(door, ref);
  };

  // Один проход двери для ВСЕХ команд навигации: !go, !come, !shelter,
  // огород и авто-обход — все они вызывают bot.navigate.to().
  const navigateToOriginal = bot.navigate.to.bind(bot.navigate);
  const runDoorTransit = makeDoorTransit({
    bot,
    log,
    sleep,
    getDoor: () => forageDoor,
    getSafePoint: () => safePoint,
    // Замыкание (waitFor объявлен ниже в startBot): ожидание onGround перед
    // активным спуском — без него drive стартует во время падения.
    waitFor: (predicate, ms) => waitFor(predicate, ms),
    stepBack: (b, ms) => skillMovement.stepBack(b, ms),
    getDoorKeyForTransit: () => doorLowerKey(getDoorLowerBlock()),
    onCorrectiveClickDone: () => {
      const k = doorLowerKey(getDoorLowerBlock());
      if (k) {
        // doorClick уже инвертировал трекер при отправке клика — повторная
        // инверсия здесь расходила бы трекер с реальностью (баг двойной инверсии).
        doorOpenedByUs = doorGetAssumedOpen(k) === true;
      }
    },
    // Только для прохода двери: короткий jump снимает застой о полублок
    // #1022 (h=0.5), не трогая forward/lookAt из driveThroughDoor и не
    // влияя на огород/грядки/общий A*.
    jumpPulse: (ms) => {
      try {
        bot.setControlState('jump', true);
        setTimeout(() => {
          try { bot.setControlState('jump', false); } catch (_) {}
        }, ms);
      } catch (_) {}
    },
    // Выравнивание по поперечной оси 1-блочной траншеи (X=706.5 в живом
    // проходе) перед каждым drive в проёме. right/left — камера-относительный
    // стрейф и уводил бота к x≈704; смотрим строго вдоль мировой оси X.
    // Непрерывный forward перелетал центр (706.24→708.68): держим его только
    // короткими импульсами под sneak, после каждого снимаем и читаем новую
    // позицию; при смене знака dx-stop — без корректировки в обратную сторону.
    // Следующий driveCross сам сделает lookAt на опору и вернёт курс.
    alignAxis: async (targetX, tolerance) => {
      if (!bot.entity || !bot.entity.position || !Number.isFinite(targetX)) return false;
      const tol = Number.isFinite(tolerance) ? tolerance : 0.1;
      const p0 = bot.entity.position;
      if (!Number.isFinite(p0.x) || Math.abs(targetX - p0.x) <= tol) return true;
      const yawOf = () => Number.isFinite(bot.entity && bot.entity.yaw)
        ? bot.entity.yaw.toFixed(3) : '?';
      const yawBefore = yawOf();
      try {
        bot.lookAt(new Vec3(targetX, p0.y, p0.z), true);
      } catch (_) { return false; }
      log(`дверь: выравнивание: yaw ${yawBefore} → ${yawOf()}, x=${p0.x.toFixed(3)} ` +
        `→ ${targetX}, dx=${(targetX - p0.x).toFixed(3)}, sneak=true, forward=импульсы`);
      const sign0 = Math.sign(targetX - p0.x);
      let ok = false;
      try {
        if (typeof bot.setControlState === 'function') bot.setControlState('sneak', true);
        for (let i = 0; i < 12; i++) {
          const dxBefore = targetX - bot.entity.position.x;
          bot.setControlState('forward', true);
          await sleep(70);
          bot.setControlState('forward', false);
          const p = bot.entity && bot.entity.position;
          if (!p || !Number.isFinite(p.x)) return false;
          const dx = targetX - p.x;
          log(`дверь: выравнивание: импульс #${i + 1} forward 70мс (sneak=true), ` +
            `dx ${dxBefore.toFixed(3)} → ${dx.toFixed(3)}, x=${p.x.toFixed(3)}`);
          if (Math.abs(dx) <= tol) { ok = true; break; }
          if (Math.sign(dx) !== sign0) break; // перелёт центра — дальше не идём
        }
      } catch (_) {
        return false;
      } finally {
        try { bot.setControlState('forward', false); } catch (_) {}
        try { bot.setControlState('sneak', false); } catch (_) {}
      }
      return ok;
    },
    // Только для транзита: мгновенный поворот на опорную точку проёма после
    // выравнивания по X (иначе бот остаётся повёрнутым по оси и идёт «по x»).
    lookAt: (point) => {
      try { bot.lookAt(point, true); } catch (_) {}
    },
    fallbackGeometry: (door, safe) => makeFallbackDoorGeometry(door, safe),
    navigateToOriginal: (point, params) => navigateToOriginal(point, params),
    stop: () => { try { bot.navigate.stop(); } catch (_) {} },
    clearControls: () => bot.clearControlStates(),
    setActive: (value) => {
      doorTransitActive = value;
      if (value === true) {
        doorCrossedFlag = false;
        doorAwaitCross = false;
        doorOpenedByUs = false;
        doorInitialMeta = null;
        doorOpenAttemptAt = 0;
        doorTransitRef = null;
        doorTransitEntering = true;
        const lower = getDoorLowerBlock();
        const meta = lower ? lower.metadata : null;
        const lk = lower ? doorLowerKey(lower) : null;
        if (lk && meta != null) {
          doorInitAssumedOpenIfAbsent(lk, meta);
          doorInitialMeta = meta;
          doorState.observe(meta);
          const assumed = doorGetAssumedOpen(lk);
          if (assumed === true) {
            doorWasInitiallyClosed = false;
            doorOpenedByUs = false;
          } else {
            doorWasInitiallyClosed = true;
            doorOpenedByUs = false;
          }
        } else if (meta != null) {
          doorInitialMeta = meta;
          doorState.observe(meta);
          doorWasInitiallyClosed = !skillDoorState.isOpenMeta(meta);
        } else {
          doorInitialMeta = null;
          doorWasInitiallyClosed = true;
          doorOpenedByUs = false;
          if (lk) doorInitAssumedOpenIfAbsent(lk, null);
        }
      } else {
        if (!doorClosePending) {
          doorTransitRef = null;
          doorTransitEntering = true;
        }
      }
    },
    setCrossed: (value) => { doorCrossedFlag = value; },
    setEntering: (value) => { doorTransitEntering = value; },
    ensureDoorOpen,
    ensureDoorClosed,
    doorClick,
    // Единый источник истины для Rule 3 в door-controller: считает ли бот
    // дверь открытой своими силами (doorAssumedOpen), а не по заरेженному meta.
    isDoorAssumedOpen: () => {
      const k = doorLowerKey(getDoorLowerBlock());
      return k ? doorGetAssumedOpen(k) === true : false;
    },
    rememberOpenMeta: (meta) => { doorOpenMeta = meta; },
    // Ранний клик не должен захлопнуть уже открытую дверь (guard см. выше).
    isDoorAlreadyOpen,
    getDoorWasInitiallyClosed: () => doorWasInitiallyClosed,
    // A* через дверь пускаем только при подтверждённом 0x35 открытии.
    isDoorOpenConfirmed: () => isDoorConfirmedOpen(),
    closeDoorWhenClear: (reason, extra) => closeDoorWhenClear(reason, extra),
    markDoorClosePending: () => { doorClosePending = true; },
    drive: (point, ms, onSlow) => driveThroughDoor(point, ms, onSlow),
    // При провале прохода завершаем команду без A* через закрытую дверь.
    onFailed: () => {
      // Пересечения не состоялось — следующий проход может кликнуть снова.
      doorAwaitCross = false;
      navTarget = null;
      log('дверь: команда завершена без A* через дверь');
    },
  });
  bot.navigate.to = (point, params) => {
    if (!point || !bot.entity || doorTransitActive) {
      log('навигация: прямой A* (нет точки/бота/убежища или транзит активен)');
      navigateToOriginal(point, params);
      return;
    }
    // Дверь выбирается по контексту цели: убежище — у safePoint,
    // иначе — дверь у бота, независимо от safePoint. Дверь у далёкого
    // safePoint не перехватывает локальную навигацию.
    const nearHome = safePoint && distXZ(point, safePoint) <= 8;
    // doorRef — опорная точка для этого прохода: safePoint у укрытия,
    // позиция бота при локальной навигации (без safePoint).
    let doorRef = nearHome ? safePoint : (bot.entity.position ? bot.entity.position.clone() : null);
    let doorCenter = doorRef;
    let needSearch = !forageDoor || !lastDoorCenter ||
      (doorCenter && (Math.abs(doorCenter.x - lastDoorCenter.x) > 0.5 ||
        Math.abs(doorCenter.z - lastDoorCenter.z) > 0.5));
    if (needSearch && doorCenter) {
      forageDoor = findDoorNear(doorCenter, 5);
      lastDoorCenter = { x: doorCenter.x, z: doorCenter.z };
    }
    // Для локального поиска у бота: если не нашли radius 5, пробуем radius 8 (дверь может быть dx=-6).
    if (!forageDoor && !nearHome && doorCenter) {
      forageDoor = findDoorNear(doorCenter, 8);
      if (forageDoor) {
        lastDoorCenter = { x: doorCenter.x, z: doorCenter.z };
      }
    }
    // Если при локальной навигации дверь не найдена у бота — пробуем у цели (point) радиус 8.
    if (!forageDoor && !nearHome && point) {
      const pCenter = { x: point.x, z: point.z };
      const doorAtGoal = findDoorNear(pCenter, 9);
      if (doorAtGoal) {
        forageDoor = doorAtGoal;
        lastDoorCenter = { x: pCenter.x, z: pCenter.z };
        doorRef = bot.entity.position ? bot.entity.position.clone() : doorRef;
        doorCenter = doorRef;
      }
    }
    // Дополнительный retry с radius 12 у бота
    if (!forageDoor && !nearHome && doorCenter) {
      forageDoor = findDoorNear(doorCenter, 12);
      if (forageDoor) lastDoorCenter = { x: doorCenter.x, z: doorCenter.z };
    }
    // Последний резерв: явная проверка известной двери #1036 (2081,68,1048)
    if (!forageDoor && bot && bot.blockAt) {
      const known = new Vec3(2081, 68, 1048);
      const kb = bot.blockAt(known);
      if (kb && (kb.type === 1036 || kb.type === 1037)) {
        forageDoor = kb;
        lastDoorCenter = { x: known.x, z: known.z };
        if (doorRef == null && bot.entity && bot.entity.position) doorRef = bot.entity.position.clone();
        doorCenter = doorRef || new Vec3(known.x, 0, known.z);
      } else {
        const kb2 = bot.blockAt(new Vec3(2081, 67, 1048));
        if (kb2 && (kb2.type === 1036 || kb2.type === 1037)) {
          forageDoor = kb2;
          lastDoorCenter = { x: kb2.position.x, z: kb2.position.z };
          if (doorRef == null && bot.entity && bot.entity.position) doorRef = bot.entity.position.clone();
          doorCenter = doorRef || new Vec3(kb2.position.x, 0, kb2.position.z);
        }
      }
    }

    // Fallback: if no door found near bot/target context, try near safePoint (home door),
    // so !come/!go to distant points still trigger transit when crossing home door.
    if (!forageDoor && !nearHome && safePoint) {
      const spCenter = { x: safePoint.x, z: safePoint.z };
      const spNeedSearch = !lastDoorCenter ||
        Math.abs(spCenter.x - lastDoorCenter.x) > 0.5 ||
        Math.abs(spCenter.z - lastDoorCenter.z) > 0.5;
      if (spNeedSearch || !forageDoor) {
        forageDoor = findDoorNear(safePoint, 6);
        if (forageDoor) {
          lastDoorCenter = { x: safePoint.x, z: safePoint.z };
        }
      }
      if (forageDoor) {
        doorRef = safePoint;
        doorCenter = safePoint;
      }
    }
    if (!forageDoor) {
      log('навигация: дверь не найдена, прямой A*');
      navigateToOriginal(point, params);
      return;
    }
    const geom = doorGeometryForTransit(forageDoor, doorRef);
    if (!geom) {
      log(`навигация: геометрия двери не определена, прямой A* ` +
        `p=${forageDoor.position.x},${forageDoor.position.y},${forageDoor.position.z} ` +
        `ref=${doorRef ? `${doorRef.x},${doorRef.y},${doorRef.z}` : 'null'}`);
      navigateToOriginal(point, params);
      return;
    }
    // doorTransitRef нужен hasCrossed в closeDoorWhenClear (watchdog/finishCrossed).
    doorTransitRef = doorRef;
    // Сторона по плоскости прохода: точка в проёме тоже имеет одну сторону.
    const fromSide = sideOfDoor(bot.entity.position, forageDoor, doorRef, geom);
    const toSide = sideOfDoor(point, forageDoor, doorRef, geom);
    if (!fromSide || !toSide || fromSide === toSide) {
      // Бот в проёме по знаку уже inside, но порог с запасом ещё не пересечён:
      // A* в закрытую дверь упирается. Такая same-side цель идёт через транзит.
      log(`навигация: стороны from=${fromSide} to=${toSide} — ` +
        `${fromSide && toSide ? 'sameSide' : 'сторона не определена'}, sameSideDoorRoute`);
      skillMovement.sameSideDoorRoute(bot, point, {
        door: forageDoor,
        safePoint: doorRef,
        geometry: geom,
        params,
        runDoorTransit: (target, done) => runDoorTransit(target, done, { safePoint: doorRef }),
        navigateToOriginal: (target, originalParams) => navigateToOriginal(target, originalParams),
      });
      return;
    }
    log(`навигация: стороны from=${fromSide} to=${toSide} — transit через дверь`);
    runDoorTransit(point, () => navigateToOriginal(point, params), { safePoint: doorRef });
  };
  // Телеметрия запуска навигации (в т.ч. ручные !go/!come, идущие мимо goTo):
  // оборачиваем уже собранную функцию — тело выше и node_modules не меняются.
  // ACTION_RESULT здесь фиксирует факт запуска/throw, а не прибытие: прибытие
  // видно по последующим goTo/collectLoot ACTION_RESULT и watch-логу.
  const navigateWithDoor = bot.navigate.to;
  bot.navigate.to = telemetry.wrap('navigate.to', navigateWithDoor, {
    getBot: () => bot,
    ctx: (args) => ({ point: pointCtx(args[0]) }),
  });

  // Группа B: dependencies для skills/movement.js и skills/forage.js.
  // Исходная ссылка на навигацию НЕ кэшируется в модуле — передаётся каждый раз.
  // Мутации doorTransitActive/navBlacklist/forageIgnore остаются здесь.
  const skillDeps = (key) => ({
    navigateToOriginal: (point, params) => navigateToOriginal(point, params),
    getDoor: () => forageDoor,
    getSafePoint: () => safePoint,
    findDoorNear: (center, radius) => findDoorNear(center, radius),
    doorGeometry: doorGeometryForTransit,
    sideOfDoor,
    runDoorTransit: (target, done) => runDoorTransit(target, done),
    isTransitActive: () => doorTransitActive,
    isNavGoalBlocked: (point) => isNavGoalBlocked(key || 'goal', point),
    log,
  });
  // Единая точка входа для авто-навигации: внутри модуля подменённый
  // bot.navigate.to не вызывается — только navigateToOriginal из skillDeps.
  const goToImpl = (point, params, key) => {
    const p = params || {};
    if (p.lifeEpoch != null && Number(p.lifeEpoch) !== lifeEpoch) {
      return staleLife(p.lifeEpoch, 'goTo');
    }
    const r = skillMovement.goTo(bot, point, Object.assign(skillDeps(key), { params: p }));
    if (!r.ok) log(`навигация: ${r.reason}`);
    return r;
  };
  // Телеметрия движения: ACTION_START/RESULT на уровне index.js (node_modules
  // не патчится). Контракт { ok, reason, data } возвращается как есть.
  const goTo = telemetry.wrap('goTo', goToImpl, {
    getBot: () => bot,
    ctx: (args) => ({ point: pointCtx(args[0]), key: args[2] || null }),
    resultCtx: (r) => (r && r.data
      ? { path: r.data.path || null, side: r.data.side || null }
      : null),
  });

  const goToWithTimeout = (point, timeoutMs, options) => {
    const o = options || {};
    const runEpoch = o.lifeEpoch == null ? lifeEpoch : Number(o.lifeEpoch);
    return skillMovement.goToWithTimeout(bot, point, timeoutMs, Object.assign({
      key: 'goToWithTimeout',
      lifeEpoch: runEpoch,
      getLifeEpoch: () => lifeEpoch,
    }, o, {
      goTo: (p, params, key) => goTo(p, Object.assign({ lifeEpoch: runEpoch }, params || {}), key || o.key || 'goToWithTimeout'),
    }));
  };

  const bootstrapSafePoint = (point) => new Vec3(
    Math.floor(Number(point.x)), Math.floor(Number(point.y)), Math.floor(Number(point.z)));
  const bootstrapHomeExists = () => {
    try { return fs.existsSync(SAFE_FILE); } catch (_) { return false; }
  };
  // F: honest !start message from runBootstrap {ok,reason,data}. Never claims live-verified/done on failure.
  const formatBootstrapAnswer = (started) => {
    const r = started || { ok: false, reason: 'unknown', data: {} };
    if (!r.ok) {
      const reason = r.reason || 'unknown';
      const d = r.data || {};
      const blocker = d.blocker || (d.craft && d.craft.data && d.craft.data.blocker) || null;
      // bootstrap_failed: keep the chat answer short but show the original
      // message; the full stack goes to the watch log only, never to chat.
      const detail = reason === 'bootstrap_failed' && d.message ? `: ${d.message}` : '';
      if (reason === 'bootstrap_failed' && d.stack) log(`bootstrap_failed stack:\n${d.stack}`);
      return `BOOTSTRAP: не завершён — ${reason}${detail}${blocker ? `; blocker=${blocker}` : ''}. Живая проверка в мире не выполнена.`;
    }
    const d = r.data || {};
    const t = d.targets || {};
    const sp = d.safePoint || safePoint;
    const homeExists = bootstrapHomeExists();
    const shelterSummary = d.night
      ? (d.shelter && d.shelter.ok === false ? 'failed' : 'confirmed')
      : 'not_required_day';
    const morningSummary = d.night ? (d.morning ? 'confirmed' : 'pending') : 'not_required_day';
    const parts = [
      'кодовая подготовка завершена; no bare-hand; verified log tool; LOG#17 scan',
      `findLogTool=checked`, `chop=LOG#17`, `craft=POINTED_STICK+POINTED_STONE`,
      `#22566=${t.stones != null ? t.stones : '?'}/${t.stoneTarget != null ? t.stoneTarget : 4}`,
      `looseDirt=${t.looseDirt != null ? t.looseDirt : '?'}/${t.looseDirtTarget != null ? t.looseDirtTarget : 8}`,
      `pointedStone=${d.pointedStoneConfirmed ? 'confirmed' : 'unconfirmed'}`,
      `survival=on`, `forage=${forage ? 'on' : 'off'}`, `autoLoot=${d.autoloot === true ? 'on' : 'off'}`,
      `foragePhase=${foragePhase}`, `home=${homeExists ? 'preserved' : 'unset'}`,
      `safePoint=${sp ? `${sp.x},${sp.y},${sp.z}` : 'none'}`,
      `shelter=${shelterSummary}`, `morning=${morningSummary}`,
      'не live-verified; живая проверка в мире отдельно',
    ];
    return `BOOTSTRAP: ${parts.join('; ')}`;
  };

  const runBootstrapOnce = async (trigger, options) => {
    const opts = options || {};
    if (bootstrapActive) return { ok: false, reason: 'bootstrap_active', data: { trigger } };
    if (opts.lifeEpoch != null && Number(opts.lifeEpoch) !== lifeEpoch) {
      return staleLife(opts.lifeEpoch, 'runBootstrapOnce');
    }

    const runEpoch = lifeEpoch;
    const runToken = { trigger, lifeEpoch: runEpoch, startedAt: Date.now() };
    bootstrapActive = true;
    bootstrapRunToken = runToken;

    const stale = (stage) => staleLife(runEpoch, stage);
    const lifeCheck = (stage) => (runEpoch === lifeEpoch ? null : stale(stage));
    const cancellationCheck = (stage) => {
      try {
        if (typeof opts.isCancelled === 'function' && opts.isCancelled()) return { ok: false, reason: 'cancelled', data: { stage } };
        if (opts.signal && opts.signal.aborted) return { ok: false, reason: 'cancelled', data: { stage } };
      } catch (_) { return { ok: false, reason: 'cancelled', data: { stage } }; }
      return null;
    };
    const isStaleLife = (stage) => !!lifeCheck(stage);
    const isCancelled = () => !!cancellationCheck('async');

    try {
      // stopAuto optional; !start passes stopAuto=true, auto activation passes through.
      if (opts.stopAuto === true && typeof stopAuto === 'function') stopAuto();
      if (runEpoch !== lifeEpoch) return stale('stopAuto');
      if (bootstrapRunToken === runToken && opts.resetCaches !== false) clearResourceCaches(trigger || 'runBootstrap');
      if (runEpoch !== lifeEpoch) return stale('clearResourceCaches');

      const result = await skillBootstrap.runBootstrap(bot, Object.assign({
        trigger,
        allowBareHandLog: false, // no bare-hand #17
        requirePrimitive: true,  // verified log tool required
        logToolRequired: true,   // verified AxeItem required
        lifeEpoch: runEpoch,
      }, opts, { allowBareHandLog: false, requirePrimitive: true, logToolRequired: true }), {
        trigger,
        lifeEpoch: runEpoch,
        getLifeEpoch: () => lifeEpoch,
        isStaleLife,
        isCancelled,
        cancellation: opts.cancellation,
        // manualUntil is handled in index.js; skill does not touch auto/manual state.
        stopAuto: opts.stopAuto === true ? stopAuto : undefined,
        saveSafePoint: (point) => {
          if (runEpoch !== lifeEpoch || bootstrapRunToken !== runToken) return;
          // Reuse existing home.json writer; do NOT duplicate its format here.
          saveSafePoint(bootstrapSafePoint(point));
        },
        setSafe: (point) => {
          if (runEpoch !== lifeEpoch || bootstrapRunToken !== runToken) return;
          safePoint = bootstrapSafePoint(point);
          state.safePoint = safePoint;
        },
        // E: when survival guard is off, canLeaveShelter always true; otherwise use computed state.
        canLeaveShelter: () => !survival || !!state.canLeaveShelter,
        setAutoloot: (value) => { if (runEpoch === lifeEpoch && bootstrapRunToken === runToken) autoLoot = !!value; },
        scanThreats: (b, scanOpts) => skillSurvival.scanThreats(b, Object.assign({}, mobDeps(), scanOpts)),
        // skillBootstrap calls forage.collectLootOnce directly; full movement/loot deps are below.
        forageDeps: Object.assign(skillDeps('bootstrap'), lootDeps('bootstrap', bot.entity && bot.entity.position), {
          blockNavGoal: (k, point, ms) => { if (runEpoch === lifeEpoch) blockNavGoal(k, point, ms); },
          onIgnore: (id, until) => { if (runEpoch === lifeEpoch) forageIgnore.set(id, until); },
          isPickedUp: (e) => !bot.entities || !bot.entities[e.id],
          waitFor: async (predicate, ms) => {
            if (runEpoch !== lifeEpoch) return false;
            const value = await waitFor(predicate, ms);
            return runEpoch === lifeEpoch && value;
          },
          pickupTtlMs: 15000,
        }),
        goTo: (point, params, extra) => {
          if (runEpoch !== lifeEpoch) return stale('goTo');
          return goTo(point, Object.assign({ lifeEpoch: runEpoch }, params || {}), 'bootstrap');
        },
        goToWithTimeout: (point, timeoutMs, extra) => {
          if (runEpoch !== lifeEpoch) return Promise.resolve(stale('goToWithTimeout'));
          return goToWithTimeout(point, timeoutMs, Object.assign({ lifeEpoch: runEpoch }, extra || {}));
        },
        skillDeps: skillDeps('bootstrap'),
        blocks: skillBlocks,
        inventory: skillInventory,
        forage: skillForage,
        movement: skillMovement,
        survival: skillSurvival,
        sleep: async (ms) => {
          if (runEpoch !== lifeEpoch) return;
          await sleep(ms);
        },
        env: process.env,
      });
      if (runEpoch !== lifeEpoch) return stale('runBootstrapResult');
      log(`bootstrap: ${result.ok ? 'ok' : 'fail ' + result.reason}`);
      return result;
    } catch (err) {
      if (runEpoch !== lifeEpoch) return stale('exception');
      log(`bootstrap: error ${err && err.message}`);
      return { ok: false, reason: 'bootstrap_failed', data: { message: err && err.message } };
    } finally {
      if (bootstrapRunToken === runToken) {
        bootstrapRunToken = null;
        bootstrapActive = false;
      }
    }
  };

  const scheduleBootstrapAuto = (reason) => {
    if (bootstrapActive) return;
    // Reset every old-life resource cache BEFORE scheduling. Persistent
    // safePoint/home.json and verified safety/container state are preserved.
    clearResourceCaches(reason || 'schedule');
    if (bootstrapAutoTimer) clearTimeout(bootstrapAutoTimer);
    const scheduledEpoch = lifeEpoch;
    bootstrapAutoTimer = setTimeout(() => {
      bootstrapAutoTimer = null;
      if (scheduledEpoch !== lifeEpoch) return; // stale_life scheduled run
      if (!bot || !bot.entity || !bot.inventory) return;
      if (Date.now() < manualUntil) return;
      // Auto condition: empty inventory AND no safePoint AND no home.json AND not active.
      const decision = skillBootstrap.shouldActivateBootstrap({
        inventoryEmpty: skillBootstrap.inventoryEmpty(bot),
        safePoint,
        homeExists: bootstrapHomeExists(),
        bootstrapActive,
      });
      if (!decision.ok || !decision.data.allowed) return;
      runBootstrapOnce('auto', {
        trigger: reason, stopAuto: true, lifeEpoch: scheduledEpoch,
        allowBareHandLog: false, requirePrimitive: true, logToolRequired: true,
      }).catch((err) => log(`bootstrap auto: ${err && err.message}`));
    }, Number(process.env.BOT_BOOTSTRAP_SETTLE_MS || 1500)); // inventory settled
    if (bootstrapAutoTimer.unref) bootstrapAutoTimer.unref();
  };

  // farming: подход к целевой грядке только для ручных команд (!огород ...).
  // Авто-прополка/посев НЕ включаются: состояние остаётся здесь, в скилл
  // передаём только зависимости, как и для арбузного цикла.
  // Телеметрия: обёртка нужна один раз, а не на каждый вызов farmingDeps().
  const findApproachPosTracked = telemetry.wrap('findApproachPos', (b, target, minD, maxD, opts) =>
    skillMovement.findApproachPos(b, target, minD, maxD, opts), {
    ctx: (args) => ({ target: pointCtx(args[1]), minDist: args[2], maxDist: args[3] }),
  });
  const farmingDeps = (extra) => Object.assign({
    goTo: (b, point, opts) => goTo(point, opts && opts.params, 'garden'),
    findApproachPos: (b, target, minD, maxD, opts) =>
      findApproachPosTracked(b, target, minD, maxD, opts),
    waitFor: (predicate, ms) => waitFor(predicate, ms),
    arrivalTimeoutMs: 7000,
  }, extra || {});
  const collectLoot = (radius, key, center) => skillForage.collectLootOnce(bot, radius,
    Object.assign(skillDeps(key), lootDeps(key, center), {
      key,
      center: center || (bot.entity && bot.entity.position),
      blockNavGoal: (k, point, ms) => blockNavGoal(k, point, ms),
      onIgnore: (id, until) => { forageIgnore.set(id, until); },
      isPickedUp: (e) => !bot.entities || !bot.entities[e.id],
      waitFor: (predicate, ms) => waitFor(predicate, ms),
      pickupTtlMs: 15000,
    }));

  // Арбузный цикл: состояние (eating, navBlacklist, transit, дверь) остаётся
  // здесь, в skills/melon.js передаём только зависимости и колбэки.
  // digBlockOnce не меняем: телеметрия — тонкая обёртка на уровне вызова.
  const digBlockOnceTracked = telemetry.wrap('digBlockOnce', skillBlocks.digBlockOnce, {
    ctx: (args) => ({ pos: pointCtx(args[1]) }),
    resultCtx: (r) => (r && r.data ? { pending: !!r.data.pending, dist: r.data.dist } : null),
  });
  const melonDeps = (extra) => Object.assign({
    center: garden && garden.center,
    radius: garden ? garden.radius : GARDEN_RADIUS,
    sawTargetPos: saw,
    isFood: isSafeFood,
    log,
    goTo: (b, point, opts) => goTo(point, opts && opts.params, 'melon'),
    digBlockOnce: digBlockOnceTracked,
    collectLootOnce: (b, radius, opts) => collectLoot(radius, 'melon_loot',
      opts && opts.center ? opts.center : (garden && garden.center)),
    equipById: skillInventory.equipById,
    useBlock: skillBlocks.useBlock,
    eatBestFood: (b, opts) => skillInventory.eatBestFood(b, eatDeps(opts)),
    isNavGoalBlocked: (point) => isNavGoalBlocked('melon', point),
    blockNavGoal: (point, ms) => blockNavGoal('melon', point, ms),
    waitFor: (predicate, ms) => waitFor(predicate, ms),
  }, extra || {});
  let melonNextAt = 0;
  const feedOrForageMelon = () => Promise.resolve(skillMelon.feedOrForageMelon(bot, melonDeps()))
    .then((r) => {
      if (!r.ok) log(`melon: ${r.reason}`);
      else log(`melon: цикл завершён (${r.data.path})`);
      return r;
    })
    .catch((err) => {
      log(`melon: ошибка цикла ${err && err.message}`);
      return { ok: false, reason: 'ошибка арбузного цикла' };
    });

  // Охота: состояние (navBlacklist, forageIgnore, transit) остаётся здесь,
  // в skills/hunting.js передаём только зависимости. Авто-ветки НЕТ.
  const huntDeps = (extra) => Object.assign({
    radius: 24,
    homePos: safePoint || (bot.entity && bot.entity.position),
    weaponIds: [283, 276, 272, 268, 267],
    goTo: (b, point, opts) => goTo(point, opts && opts.params, 'hunt'),
    equipById: skillInventory.equipById,
    scanThreats: (b, opts) => skillSurvival.scanThreats(b, Object.assign({}, mobDeps(), opts, {
      center: (opts && opts.center) || (b.entity && b.entity.position),
    })),
    isHostileMob: (e) => isHostileMob(e),
    waitFor: (predicate, ms) => waitFor(predicate, ms),
    sleep: (ms) => sleep(ms),
    collectLootOnce: (b, radius, opts) => collectLoot(radius, 'hunt_loot',
      opts && opts.center ? opts.center : (safePoint || (bot.entity && bot.entity.position))),
    log,
  }, extra || {});

  // Рыбалка: удочка #346 по умолчанию; baitRodId (#22541) — ГИПОТЕЗА и
  // включается только явным вызовом. Никаких фоновых таймеров и подписок.
  const fishingDeps = (extra) => Object.assign({
    rodId: skillFishing.FISHING_ROD_ID,
    hookMode: 'useEntity',
    goTo: (b, point, opts) => goTo(point, opts && opts.params, 'fish'),
    equipById: skillInventory.equipById,
    waitFor: (predicate, ms) => waitFor(predicate, ms),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    collectLootOnce: (b, radius, opts) => collectLoot(radius, 'fish_loot',
      opts && opts.center ? opts.center : (safePoint || (bot.entity && bot.entity.position))),
    log,
  }, extra || {});

  // Дверь BTW открывается/закрывается тем же ПКМ (0x0f) — пакет теперь
  // сериализуется правильно, поэтому bot.activateBlock работает надёжно.
  const toggleForageDoor = (open) => {
    if (!forageDoor || !bot.entity) return false;
    if (distXZ(bot.entity.position, forageDoor.position) > 4.5) return false;
    doorClick(open ? 'open' : 'close').then((meta) => {
      // false = клик подавлен кулдауном: пакета не было, состояние не трогаем.
      if (meta === false) {
        log('forage: ПКМ подавлен анти-дребезгом — состояние двери не меняю');
        return;
      }
      log(`forage: обратная связь — дверь meta=${meta != null ? meta : '?'} после ` +
        `${open ? 'открытия' : 'закрытия'} (флаг=${forageDoorOpen})`);
      if (meta != null && meta !== false) {
        if (open) doorOpenMeta = meta;
        else if (doorOpenMeta === meta) doorOpenMeta = null;
      }
      // При закрытии через forage сбрасываем флаги прохода, чтобы следующий
      // транзит снова захватил исходное состояние двери.
      if (!open) {
        doorOpenedByUs = false;
        doorWasInitiallyClosed = false;
        doorInitialMeta = null;
        doorOpenAttemptAt = 0;
      }
      try { bot.deactivateItem(); } catch (_) {}
      forageDoorOpen = open;
      log(`дверь укрытия ${open ? 'открыта' : 'закрыта'} (#${forageDoor.type} в ` +
        `${forageDoor.position.x},${forageDoor.position.y},${forageDoor.position.z})`);
    });
    return true;
  };

  // A* старого mineflayer-navigate не строит путь сквозь модовую дверь,
  // поэтому через неё идём просто «вперёд» после открытия.
  const walkToward = (point, ms, cb) => {
    if (!bot.entity || !point) return;
    const start = bot.entity.position.clone();
    forageWalking = true;
    bot.lookAt(point, true);
    bot.setControlState('forward', true);
    log(`forage: иду прямо к ${point.x},${point.y},${point.z} (${ms} мс)`);
    setTimeout(() => {
      try { bot.setControlState('forward', false); } catch (_) {}
      forageWalking = false;
      const moved = distXZ(start, bot.entity.position);
      // Дверь трогаем только если она реально помешала пройти.
      // Дверь только открываем: закрыть её на выходе — значит застрять в проёме.
      if (moved < 0.5 && forageDoor && !forageDoorOpen && forageDoorRetries < 1 &&
          distXZ(bot.entity.position, forageDoor.position) <= 5) {
        forageDoorRetries++;
        log(`forage: проход заблокирован (сдвинулся на ${moved.toFixed(2)}) — открываю дверь`);
        toggleForageDoor(true);
        forageDoorToggled = true;
        walkToward(point, ms, cb);
        return;
      }
      forageDoorRetries = 0;
      if (cb) cb();
    }, ms);
  };

  // Разбросанный лут (EntityItem) в радиусе обхода — от home.json.
  const lootNear = (center, radius) => {
    if (!center) return null;
    const r = skillForage.findNearestLoot(bot, radius, lootDeps('forage_loot', center));
    return r.ok ? r.data : null;
  };

  // Случайная проходимая точка в радиусе обхода.
  const randomForagePoint = () => {
    if (!safePoint) return null;
    for (let i = 0; i < 12; i++) {
      const ang = Math.random() * Math.PI * 2;
      const r = 4 + Math.random() * Math.max(1, FORAGE_RADIUS - 4);
      const pt = new Vec3(
        Math.floor(safePoint.x + Math.cos(ang) * r),
        safePoint.y,
        Math.floor(safePoint.z + Math.sin(ang) * r),
      );
      const b = bot.blockAt(pt);
      if (isNavGoalBlocked('forage_wander', pt)) continue;
      if (b && !bot.navigate.blocksToAvoid[b.type] &&
          (b.boundingBox === 'empty' || /grass|snow|air/i.test(b.name || ''))) return pt;
    }
    return null;
  };

  // Первый этап: выйти через дверь и встать в паре блоков снаружи.
  // Точка берётся по направлению от укрытия к двери — иначе A* упирается в стену.
  const forageOutsidePoint = () => {
    if (!safePoint) return null;
    const candidates = [];
    if (forageDoor) {
      // Сначала осевая точка из единого контроллера двери — она ведёт вдоль
      // траншеи; старая диагональ упиралась в каменную стену X=707.
      const exit = makeForageExit(bot, forageDoor, safePoint);
      if (exit) candidates.push(exit.outsidePoint);
      const d = forageDoor.position;
      candidates.push(
        new Vec3(d.x + 1, d.y, d.z), new Vec3(d.x - 1, d.y, d.z),
        new Vec3(d.x, d.y, d.z + 1), new Vec3(d.x, d.y, d.z - 1),
      );
    }
    const r = Math.min(FORAGE_RADIUS, 6);
    candidates.push(
      new Vec3(safePoint.x, safePoint.y, safePoint.z - r),
      new Vec3(safePoint.x + r, safePoint.y, safePoint.z),
      new Vec3(safePoint.x, safePoint.y, safePoint.z + r),
      new Vec3(safePoint.x - r, safePoint.y, safePoint.z),
    );
    for (const pt of candidates) {
      const b = bot.blockAt(pt);
      if (b && (b.boundingBox === 'empty' || /grass|air|snow|flower|web/i.test(b.name || ''))) return pt;
    }
    return candidates[0];
  };

  const stopAuto = () => {
    // Stop unconditionally: a respawn/!start may need to cancel navigation even
    // when autoGoal is already null or navTarget was set by manual !go.
    autoGoal = null;
    try { if (bot.navigate && typeof bot.navigate.stop === 'function') bot.navigate.stop(); } catch (_) {}
    try { if (bot.clearControlStates) bot.clearControlStates(); } catch (_) {}
    navTarget = null;
    navRoute = [];
    state.mode = 'idle';
    return { ok: true };
  };

  const invalidateLife = (reason) => {
    // Increment first: any async run holding an older epoch is permanently
    // cancelled and must not launch another movement/dig/craft action.
    lifeEpoch++;
    if (bootstrapAutoTimer) { clearTimeout(bootstrapAutoTimer); bootstrapAutoTimer = null; }
    bootstrapActive = false;
    bootstrapRunToken = null;
    stopAuto();
    clearResourceCaches(reason || 'respawn');

    // Cancel in-flight door/async transitions without touching persistent home
    // or verified safety configuration. Stale async callbacks see lifeEpoch.
    doorTransitActive = false;
    doorClosePending = false;
    doorAwaitCross = false;
    doorCrossedFlag = false;
    doorOpenMeta = null;
    doorState.reset();
    if (typeof doorAssumedOpen !== 'undefined') doorAssumedOpen.clear();
    if (typeof doorAssumedMeta !== 'undefined') doorAssumedMeta.clear();
    try { bot.navigate.stop('interrupted'); } catch (_) {}
    try { bot.clearControlStates(); } catch (_) {}
    return { ok: true, data: { reason, lifeEpoch } };
  };

  const startAuto = (key, point, ttlMs, reason) => {
    if (!point || !bot.entity) return;
    if (/^forage/.test(key) || key === 'loot') {
      if (isNavGoalBlocked(key, point)) {
        log(`навигация: цель ${navGoalKey(key, point)} в blacklist, пропускаю`);
        return;
      }
    }
    if (autoGoal && autoGoal.key === key && Date.now() < autoGoal.until) return;
    autoGoal = { key, point, until: Date.now() + ttlMs };
    navTarget = point;
    const r = goTo(point, {}, key);
    if (!r.ok) {
      autoGoal = null;
      navTarget = null;
      return;
    }
    log(`${reason}: ${point.x},${point.y},${point.z}`);
  };

  bot.navigate.on('pathPartFound', (path) => {
    navRoute = path || [];
    log(`путь (далёкая цель): ${path ? path.length : 0} шагов, до цели ${distForLog().toFixed(1)}`);
  });
  bot.navigate.on('pathFound', (path) => {
    navRoute = path || [];
    let maxDrop = 0;
    if (path && path.length > 1) {
      for (let i = 1; i < path.length; i++) {
        const drop = path[i - 1].y - path[i].y;
        if (drop > maxDrop) maxDrop = drop;
      }
    }
    log(`путь найден: ${path ? path.length : 0} шагов, до цели ${distForLog().toFixed(1)}, ` +
      `макс. спуск ${maxDrop} бл.`);
    // Повторные pathFound при перестроении маршрута не должны спамить чат.
    if (Date.now() - lastWarn.pathFound > 8000) {
      lastWarn.pathFound = Date.now();
      bot.chat(`Путь найден: ${path ? path.length : 0} шагов. Иду.`);
    }
  });
  let obstructedEscape = null; // one stepBack+replan per stuck point, then trapped_no_exit
  let waterEscapeBusy = false; // water attempts are tracked per point in skills/water-escape

  const reportTrappedNoExit = (key, feetIsWater, reason) => {
    log(`навигация: trapped_no_exit на ${key} (${reason || 'max_attempts'})${feetIsWater ? ', вода в ногах' : ''}`);
    bot.chat(feetIsWater
      ? 'Застрял в воде: выхода нет. Попробуй подойти ближе или используй !go к другой точке.'
      : 'Застрял: выхода нет.');
    autoGoal = null;
    navTarget = null;
    navRoute = [];
    try { bot.navigate.stop('trapped_no_exit'); } catch (_) {}
  };

  async function startWaterEscape(reason, keyArg) {
    if (waterEscapeBusy) return false;
    waterEscapeBusy = true;
    // Passive Water Stagnation: any evacuation attempt restarts the tracker;
    // success also resets it via recordAttempt(attemptKey, true) in finally.
    if (typeof waterEscape.resetPassive === 'function') waterEscape.resetPassive();
    let attemptKey = keyArg || null;
    if (!attemptKey) {
      const p = bot.entity && bot.entity.position;
      attemptKey = p ? `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}` : '?';
    }
    let escapeOk = false;
    try {
      log(`water_escape (${reason || 'obstructed'}): попытка выбраться из воды`);
      try { bot.navigate.stop('water_escape'); } catch (_) {}
      try { bot.clearControlStates && bot.clearControlStates(); } catch (_) {
        try { bot.setControlState('jump', false); bot.setControlState('forward', false); bot.setControlState('back', false); } catch (_) {}
      }

      const shoreRes = skillMovement.findDryShore(bot);
      let shoreCenter = null;
      if (shoreRes && shoreRes.ok && shoreRes.data && shoreRes.data.point) shoreCenter = shoreRes.data.point;
      if (!shoreCenter) {
        log('берег не найден, попытка эвакуации без привязки к берегу (' + (shoreRes && shoreRes.reason ? shoreRes.reason : 'no_dry_shore') + ')');
      } else {
        log('water_escape: берег найден ' + Math.floor(shoreCenter.x) + ',' + Math.floor(shoreCenter.y) + ',' + Math.floor(shoreCenter.z));
        try { bot.lookAt(shoreCenter, true); } catch (_) {}
      }

      const navTargetSnapshot = navTarget || null;
      const attRes = await skillMovement.attemptJumpOutOfWater(bot, {
        shoreCenter,
        navTarget: navTargetSnapshot,
        sleep: (ms) => sleep(ms),
        log: (m) => log(m),
      });

      if (attRes && attRes.ok) {
        escapeOk = true;
        log('water_escape: вышел из воды');
        const resumeTarget = navTarget || shoreCenter || safePoint || null;
        if (resumeTarget) {
          try { goTo(resumeTarget, {}, 'obstructed_escape_water'); } catch (_) {}
        } else {
          log('water_escape: вышел из воды; безопасная точка для возврата не найдена');
        }
      } else {
        log('water_escape: не удалось выбраться из воды (' + (attRes && attRes.reason ? attRes.reason : 'fail') + ')');
        if (navTarget) {
          try { goTo(navTarget, {}, 'obstructed_escape'); } catch (_) {}
        }
      }
    } catch (e) {
      log('water_escape: ошибка ' + (e && e.message ? e.message : String(e)));
      try { bot.setControlState('jump', false); bot.setControlState('forward', false); } catch (_) {}
    } finally {
      waterEscapeBusy = false;
      waterEscape.recordAttempt(attemptKey, escapeOk, Date.now());
    }
    return escapeOk;
  }

  bot.navigate.on('obstructed', (info) => {
    const p = bot.entity && bot.entity.position;
    const under = p ? bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y) - 1, Math.floor(p.z))) : null;
    const feet = p ? bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) : null;
    const head = p ? bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y) + 1, Math.floor(p.z))) : null;
    const next2 = Array.isArray(navRoute) && navRoute.length
      ? navRoute.slice(0, 2).map((n) => {
        const nb = bot.blockAt(n);
        return `${Math.floor(n.x)},${Math.floor(n.y)},${Math.floor(n.z)}#${nb ? nb.type : '?'}`;
      }).join('->')
      : '?';
    let detail = '';
    if (info && info.nextPoint) {
      const b = bot.blockAt(info.nextPoint);
      const above = bot.blockAt(info.nextPoint.offset(0, 1, 0));
      detail = `, узел ${info.nextPoint.x},${info.nextPoint.y},${info.nextPoint.z} ` +
        `блок #${b ? b.type : '?'} над ним #${above ? above.type : '?'} ` +
        `dY=${info.deltaY.toFixed(2)} dXZ=${info.horizontalDelta.toFixed(2)} ` +
        `jump=${info.pressJump} gotta=${info.gottaJump} ` +
        `up1=${info.targetUpOne} stuck=${info.stuck} pulse=${info.jumpPulse != null ? info.jumpPulse : '?'} ` +
        `onGround=${info.onGround} ` +
        `xzSpeed=${info.xzSpeed != null ? info.xzSpeed.toFixed(3) : '?'} ` +
        `velY=${info.velocity ? info.velocity.y.toFixed(2) : '?'}`;
    }
    log(`навигация: obstructed на ${p ? `${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}` : '?'}, ` +
      `до цели ${distToTarget().toFixed(1)}, под ногами #${under ? under.type : '?'} ноги #${feet ? feet.type : '?'} голова #${head ? head.type : '?'} далее ${next2}${detail}`);

    // Bounded escape: non-water uses one stepBack + replan; water has a
    // separate per-point attempts/cooldown policy in skills/water-escape.
    const feetIsWater = !!(feet && (feet.type === 8 || feet.type === 9));
    const underIsWater = !!(under && (under.type === 8 || under.type === 9));
    const velocityY = info && info.velocity ? info.velocity.y : 0;
    const hasWaterEscapeModule = typeof waterEscape !== 'undefined' && waterEscape &&
      typeof waterEscape.assessWaterEscape === 'function';
    let isFallingNow = false;
    if (info) {
      if (hasWaterEscapeModule && typeof waterEscape.isFalling === 'function') {
        isFallingNow = waterEscape.isFalling(info.deltaY, velocityY);
      } else {
        isFallingNow = (Number.isFinite(info.deltaY) && info.deltaY < -0.5) ||
          (Number.isFinite(velocityY) && velocityY < -0.5);
      }
    }
    const airOverWater = !!(feet && feet.type === 0 && underIsWater && isFallingNow);
    const waterRiskNow = (feetIsWater && !!(info && info.targetUpOne)) || airOverWater;

    if (info && (info.stuck || waterRiskNow)) {
      const stuckKey = p ? `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}` : '?';
      if (feetIsWater || airOverWater) {
        // Water-branch: no shared stuck-key marker, no backward step.
        // waterEscapeBusy guards re-entry; attempts/cooldown/abort live in waterEscape.
        if (hasWaterEscapeModule) {
          if (waterEscapeBusy) {
            // Another water escape is already running for this bot; a repeated
            // obstructed must not recurse or convert itself to trapped_no_exit.
          } else {
            const now = Date.now();
            const waterCtx = {
              key: stuckKey,
              feetType: feet ? feet.type : null,
              underType: under ? under.type : null,
              deltaY: info ? info.deltaY : null,
              velocityY,
              stuck: !!info.stuck,
              targetUpOne: !!info.targetUpOne,
              onGround: !!info.onGround,
              now,
              navTarget: !!navTarget,
              transitActive: !!doorTransitActive,
              manualActive: Date.now() < manualUntil,
            };
            let wd = waterEscape.assessWaterEscape(waterCtx);
            // Patch48: stuck + feet water can escape even when targetUpOne=false.
            if (wd.decision === 'skip' && wd.reason === 'not_water' && info.stuck && feetIsWater) {
              wd = waterEscape.assessWaterEscape(Object.assign({}, waterCtx, { targetUpOne: true }));
            }
            if (wd.decision === 'escape') {
              startWaterEscape('obstructed', stuckKey);
            } else if (wd.decision === 'abort') {
              reportTrappedNoExit(stuckKey, true, wd.reason || 'max_attempts');
            }
            // decision='wait' / 'skip': do nothing; no backward-step fallback.
          }
        } else {
          // Legacy patch48 path for embedders that loaded only the obstructed
          // handler without the waterEscape module (unit VMs); real index.js
          // always has waterEscape required at top.
          if (obstructedEscape === stuckKey) {
            log(`навигация: trapped_no_exit на ${stuckKey} (попытка уже была)${feetIsWater ? ', вода в ногах (feet #' + (feet ? feet.type : '?') + ')' : ''}`);
            bot.chat(feetIsWater
              ? 'Застрял в воде: выхода нет. Попробуй подойти ближе или используй !go к другой точке.'
              : 'Застрял: выхода нет.');
            autoGoal = null;
            navTarget = null;
            navRoute = [];
            try { bot.navigate.stop('trapped_no_exit'); } catch (_) {}
            return;
          }
          obstructedEscape = stuckKey;
          log('obstructed: ноги в воде, попытка выбраться (jump+forward) и найти берег');
          (async () => {
            try {
              try { bot.navigate.stop('water_escape'); } catch (_) {}
              try { bot.clearControlStates && bot.clearControlStates(); } catch (_) {
                try { bot.setControlState('jump', false); bot.setControlState('forward', false); bot.setControlState('back', false); } catch (_) {}
              }
              const shoreRes = skillMovement.findDryShore(bot);
              if (!shoreRes || !shoreRes.ok || !shoreRes.data || !shoreRes.data.point) {
                log('берег не найден, попытка эвакуации без привязки к берегу');
                const attRes2 = await skillMovement.attemptJumpOutOfWater(bot, {
                  shoreCenter: null,
                  navTarget: navTarget || null,
                  sleep: (ms) => sleep(ms),
                  log: (m) => log(m),
                });
                if (attRes2 && attRes2.ok) {
                  log('obstructed: вышел из воды без привязки к берегу');
                  const curP = bot.entity && bot.entity.position;
                  if (navTarget) {
                    try { goTo(navTarget, {}, 'obstructed_escape'); } catch (_) {}
                  } else if (curP) {
                    const yaw = (bot.entity && bot.entity.yaw) || 0;
                    const fx = curP.x - Math.sin(yaw) * 2;
                    const fz = curP.z - Math.cos(yaw) * 2;
                    try { goTo(new Vec3(fx, Math.floor(curP.y), fz), {}, 'obstructed_escape'); } catch (_) {}
                  }
                } else {
                  log('obstructed: не удалось выбраться из воды без берега (' + (attRes2 && attRes2.reason ? attRes2.reason : 'fail') + ')');
                  if (navTarget) {
                    const escapeTarget = navTarget;
                    navTarget = null;
                    try { goTo(escapeTarget, {}, 'obstructed_escape'); } catch (_) {}
                  }
                }
                return;
              }
              const shoreCenter = shoreRes.data.point;
              log('obstructed: берег найден ' + Math.floor(shoreCenter.x) + ',' + Math.floor(shoreCenter.y) + ',' + Math.floor(shoreCenter.z));
              try { bot.lookAt(shoreCenter, true); } catch (_) {}
              const attRes = await skillMovement.attemptJumpOutOfWater(bot, {
                shoreCenter,
                navTarget: navTarget || null,
                sleep: (ms) => sleep(ms),
                log: (m) => log(m),
              });
              if (attRes && attRes.ok) {
                log('obstructed: вышел из воды, иду к берегу');
                navTarget = null;
                try { goTo(shoreCenter, {}, 'obstructed_escape_water'); } catch (_) {}
              } else {
                log('obstructed: не удалось выбраться из воды (' + (attRes && attRes.reason ? attRes.reason : 'fail') + ')');
                if (navTarget) {
                  const escapeTarget = navTarget;
                  navTarget = null;
                  try { goTo(escapeTarget, {}, 'obstructed_escape'); } catch (_) {}
                }
              }
            } catch (e) {
              log('obstructed: ошибка water escape: ' + (e && e.message ? e.message : String(e)));
              try { bot.setControlState('jump', false); bot.setControlState('forward', false); } catch (_) {}
            }
          })();
        }
      } else {
        if (obstructedEscape === stuckKey) {
          log(`навигация: trapped_no_exit на ${stuckKey} (stepBack уже был)`);
          bot.chat('Застрял: выхода нет.');
          autoGoal = null;
          navTarget = null;
          navRoute = [];
          try { bot.navigate.stop('trapped_no_exit'); } catch (_) {}
          return;
        }
        obstructedEscape = stuckKey;
        try { skillMovement.stepBack(bot, 250); } catch (_) {}
        if (navTarget) {
          const escapeTarget = navTarget;
          navTarget = null;
          try { goTo(escapeTarget, {}, 'obstructed_escape'); } catch (_) {}
        }
      }
    } else {
      obstructedEscape = null;
    }

    // Недостижимый дроп помечаем и не ходим к нему 60 с.
    if (autoGoal && autoGoal.key === 'forage_loot' && forageTargetEntity != null) {
      forageIgnore.set(forageTargetEntity, Date.now() + 60000);
      log(`forage: дроп #${forageTargetEntity} недостижим, игнор 60 с`);
      autoGoal = null;
      forageTargetEntity = null;
    }

    // Patch 36: авто-шаг сохранён; jump включается только для +1/stuck.
    // Непрерывный jump не используется; остальные obstructed пересматриваются A*.
  });
  bot.navigate.on('cannotFind', () => {
    log(`путь не найден, до цели ${distToTarget().toFixed(1)}`);
    bot.chat('Путь не нашёл.');
  });
  bot.navigate.on('arrived', () => {
    // callback() в mineflayer-navigate вызывается и при obstructed/interrupted —
    // иначе каждое застревание даёт в чат «Не дошёл» и новый путь в цикле.
    if (lastNavStopReason !== 'arrived') {
      log(`навигация: ложный arrived после '${lastNavStopReason || '?'}', чат подавлен`);
      if (lastNavStopReason === 'obstructed' && autoGoal && navTarget &&
          (/^forage/.test(autoGoal.key) || autoGoal.key === 'loot')) {
        blockNavGoal(autoGoal.key, navTarget, 45000);
      }
      // Чужое прибытие без авто-цели (арбузный цикл и др.) не должно
      // сбрасывать autoGoal другой навигации.
      if (navTarget) autoGoal = null;
      navTarget = null;
      navRoute = [];
      return;
    }
    if (!navTarget || !bot.entity) {
      // goTo из навыков идёт мимо обёртки bot.navigate.to и не ставит
      // navTarget: это чужое прибытие. Логируем нейтрально, НЕ шлём в чат
      // ложное «Не дошёл — XZ -1.0» и не трогаем чужой autoGoal.
      const report = skillMovement.arrivalReport({ navTarget, entity: bot.entity });
      log(report.data.log);
      return;
    }
    if (pendingOpen && bot.entity) {
      const opened = skillBlocks.useBlock(bot, pendingOpen, 1, { log });
      if (opened.ok) {
        bot.chat('Подошёл, открываю контейнер.');
        pendingOpen = null;
      }
    }
    const goalKey = autoGoal && autoGoal.key;
    // Вернулись домой (в том числе ночью/при угрозе) — закрываем дверь.
    if (goalKey && safePoint && bot.entity && forageDoorToggled &&
        (goalKey === 'forage_return' || goalKey === 'shelter' || goalKey === 'flee') &&
        distXZ(bot.entity.position, safePoint) <= 3) {
      toggleForageDoor(!forageDoorOpen);
      forageDoorToggled = false;
    }
    if (goalKey && goalKey.indexOf('forage') === 0) {
      autoGoal = null; // следующая цель выбирается заново
    }
    // Пришли на огород — ищем контейнеры вокруг него и открываем ближайший.
    if (gardenTrip && garden && bot.entity) {
      gardenTrip = false;
      const center = garden.center;
      const radius = Math.min(32, garden.radius + 8);
      const found = [];
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          for (let dy0 = -3; dy0 <= 3; dy0++) {
            const pt = new Vec3(Math.floor(center.x) + dx, Math.floor(center.y) + dy0, Math.floor(center.z) + dz);
            const b = bot.blockAt(pt);
            if (b && containerIds.has(b.type)) found.push({ point: pt, type: b.type, dist: distXZ(pt, bot.entity.position) });
          }
        }
      }
      found.sort((a, b) => a.dist - b.dist);
      const lines = [
        `Контейнеры у огорода, ${new Date().toISOString()}`,
        `центр ${center.x},${center.y},${center.z}, радиус поиска ${radius}`,
        `найдено: ${found.length}`,
        '',
        ...found.map((v) => `#${v.type} @${v.point.x},${v.point.y},${v.point.z} (${v.dist.toFixed(1)} бл.)`),
      ];
      try { fs.writeFileSync(path.join(__dirname, 'bot-garden-containers.txt'), lines.join('\n'), 'utf8'); } catch (_) {}
      log(`garden: найдено контейнеров ${found.length}: ` +
        found.map((v) => `#${v.type}@${v.point.x},${v.point.y},${v.point.z}`).join(' '));
      bot.chat(`У огорода нашёл контейнеров: ${found.length}.`);
      if (found.length) {
        const onGardenWindow = (window) => {
          // Сервер шлёт windowOpen и для обычного инвентаря (id 0) — это НЕ сундук.
          if (!window || window.id === 0) return;
          bot.removeListener('windowOpen', onGardenWindow);
          const invStart = window.inventorySlotStart != null ? window.inventorySlotStart : 36;
          const parsed = skillChest.readChestSlots(window, {
            chestEnd: invStart,
            inventoryStart: invStart,
            inventoryEnd: invStart + 27,
          });
          const items = parsed.ok
            ? parsed.data.chest.concat(parsed.data.inventory).filter((s) => !s.empty).map((s) => s.item)
            : window.items();
          const dump = [
            `Контейнер у огорода, ${new Date().toISOString()}, windowId=${window.id}`,
            ...items.map((it) => `слот ${it.slot}: id=${it.type} x${it.count} — ${itemName(it.type, it.metadata)}`),
          ];
          try { fs.writeFileSync(path.join(__dirname, 'bot-container.txt'), dump.join('\n'), 'utf8'); } catch (_) {}
          log(`garden: дамп сундука записан, стаков ${items.length}`);
          try { bot.client.write(0x65, { windowId: window.id }); bot.currentWindow = null; } catch (_) {}
        };
        bot.on('windowOpen', onGardenWindow);
        setTimeout(() => bot.removeListener('windowOpen', onGardenWindow), 10000);
        const target = found[0].point;
        skillBlocks.useBlock(bot, target, 1, { log });
      }
    }
    const report = skillMovement.arrivalReport({ navTarget, entity: bot.entity });
    log(report.data.log);
    bot.chat(report.data.chat);
    navTarget = null;
    navRoute = [];
  });
  // ВАЖНО: 'stop' приходит и в начале каждого navigateTo (interrupted),
  // поэтому здесь нельзя чистить navTarget — иначе 'arrived' пишет «Прибыл»
  // и отключается watchdog. Чистим только в 'arrived' и stopAuto().
  bot.navigate.on('stop', (reason) => {
    lastNavStopReason = reason || '?';
    navRoute = [];
    log(`навигация остановлена: ${lastNavStopReason}`);
  });

  // Мобы приходят в 0x0c/0x18 между тиками monitor-цикла. Ре-роут только если
  // враждебный моб реально рядом с целью/маршрутом; дебаунс 1.5 с, без таймеров.
  let lastThreatRerouteAt = 0;
  const rerouteOnMob = (entity) => {
    if (!autoGoal || !navTarget || !bot.navigate) return;
    if (Date.now() - lastThreatRerouteAt < skillNavThreat.DEBOUNCE_MS) return;
    const extra = entity && entity.type === 'mob' && entity.position && isHostileMob(entity)
      ? [{ x: entity.position.x, y: entity.position.y, z: entity.position.z }] : [];
    const threatPoints = (bot.navigate.threatPoints || []).concat(extra);
    const plan = skillNavThreat.planReroute({
      target: navTarget, route: navRoute, threatPoints,
      key: autoGoal.key, ttlMs: Math.max(1000, autoGoal.until - Date.now()),
      now: Date.now(), lastRerouteAt: lastThreatRerouteAt,
      debounceMs: skillNavThreat.DEBOUNCE_MS,
    });
    if (!(plan.ok && plan.data.reroute)) return;
    const { key, target, ttlMs } = plan.data;
    lastThreatRerouteAt = Date.now();
    log(`навигация: ${plan.data.reason}, ${key} → ${target.x},${target.y},${target.z}`);
    // stopAuto() чистит navTarget/autoGoal, а bot.navigate.to внутри startAuto
    // шлёт stop('interrupted') — поэтому key и цель сохраняем ДО остановки.
    stopAuto();
    startAuto(key, target, ttlMs, 'Моб у маршрута — путь перестроен');
  };
  bot.on('entityMoved', rerouteOnMob);
  bot.on('entitySpawn', rerouteOnMob);

  // Быстрая обратная связь по движению: 200 мс опрос, 700 мс без сдвига.
  // Раз в секунду проверять слишком медленно — ступенька проходится быстрее.
  let lastMoveAt = Date.now();
  let lastStuckLogAt = 0;
  let lastStuckDoorAt = 0;
  let lastWaterVitalsLogAt = 0;
  bot.on('move', () => { lastMoveAt = Date.now(); });
  setInterval(() => {
    if (!bot || !bot.entity) return;

    // Optional water vitals diagnostic ONLY (no trigger): which breath/oxygen
    // fields actually exist on bot in this mineflayer 1.0.0 / Minecraft 1.6.4
    // build, plus health/food context. Rate-limited; BOT_DEBUG_WATER_VITALS=1.
    if (process.env.BOT_DEBUG_WATER_VITALS === '1' && Date.now() - lastWaterVitalsLogAt > 5000) {
      const p = bot.entity.position;
      const feet = bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)));
      const feetType = feet ? feet.type : null;
      if (feetType === 8 || feetType === 9) {
        lastWaterVitalsLogAt = Date.now();
        const has = (name) => Object.prototype.hasOwnProperty.call(bot, name);
        const show = (name) => (has(name) ? String(bot[name]) : '(absent)');
        log(`water diag: oxygenLevel=${show('oxygenLevel')} oxygen=${show('oxygen')} ` +
          `breath=${show('breath')} health=${show('health')} food=${show('food')}`);
      }
    }

    // W1 watchdog: water checks run even when navTarget=null (false arrived).
    if (!waterEscapeBusy && !(Date.now() < manualUntil) && !doorTransitActive) {
      const p = bot.entity.position;
      const feet = bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)));
      const under = bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y) - 1, Math.floor(p.z)));
      const velocityY = bot.entity.velocity ? bot.entity.velocity.y : 0;
      const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
      const wd = waterEscape.assessWaterEscape({
        key,
        feetType: feet ? feet.type : null,
        underType: under ? under.type : null,
        deltaY: null,
        velocityY,
        stuck: false,
        targetUpOne: false,
        onGround: bot.entity.onGround,
        now: Date.now(),
        navTarget: !!navTarget,
        transitActive: doorTransitActive,
        manualActive: false,
      });
      if (wd.decision === 'escape') {
        startWaterEscape('watchdog');
      } else if (wd.decision === 'skip' && wd.reason === 'not_water' &&
                 waterEscape.updatePassiveStagnation({
                   key,
                   feetType: feet ? feet.type : null,
                   x: p.x, y: p.y, z: p.z,
                   nowMs: Date.now(),
                 })) {
        startWaterEscape('passive_stagnation', key);   // Passive Water Stagnation
      }
    }

    if (!navTarget || !bot.entity) return;   // existing guard — AFTER W1
    if (Date.now() - lastMoveAt < 700) return;
    const d = distToTarget();
    if (d < 1) return;
    const p = bot.entity.position;
    if (Date.now() - lastStuckLogAt > 3000) {
      lastStuckLogAt = Date.now();
      const under = bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y) - 1, Math.floor(p.z)));
      log(`навигация: застрял в ${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}, ` +
        `до цели ${d.toFixed(1)} бл., под ногами #${under ? under.type : '?'}`);
      bot.chat(`Застрял в ${Math.floor(p.x)},${Math.floor(p.z)} — до цели ${d.toFixed(1)} бл.`);
    }
    // Дверь трогаем только если она реально мешает идти.
    if (Date.now() - lastStuckDoorAt > 3000) {
      const door = findDoorNear(p, 3);
      if (door) {
        lastStuckDoorAt = Date.now();
        log(`навигация: дверь #${door.type} рядом, пробую ПКМ`);
        // Все клики по двери идут через doorClick — его 1500-мс кулдаун
        // защищает и от этого триггера, а не только от прохода/forage.
        Promise.resolve(doorClick('open')).then((meta) => {
          if (meta === false) {
            log('навигация: ПКМ по двери подавлен анти-дребезгом');
            return;
          }
          try { bot.deactivateItem(); } catch (_) {}
        }).catch((err) => log(`навигация: ошибка клика по двери: ${err && err.message}`));
      }
    }
  }, 200);

  // Команды урезанной версии. Время берём из пакета 0x04 (тот же тик,
  // что рисует игровой циферблат), остальное — из инвентаря.
  const formatDay = () => {
    if (!bot.time || bot.time.day == null) return 'Время неизвестно — сервер не шлёт пакеты времени.';
    const t = bot.time.day;
    const minutes = ((t + 6000) % 24000) / 1000 * 60;
    const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
    const mm = String(Math.floor(minutes % 60)).padStart(2, '0');
    const phase = (t >= 13000 || t < 1000) ? 'ночь' : 'день';
    return `Время: ${hh}:${mm} (тик ${t}) — ${phase}.`;
  };

  const formatBedroll = () => {
    const items = bot.inventory.items();
    const count = (id) => items.filter((i) => i.type === id)
      .reduce((sum, i) => sum + i.count, 0);
    if (count(22345) > 0) return 'Спальник уже есть — могу спать.';

    const missing = [];
    const knit = count(22579);
    if (knit < 2) missing.push(`${2 - knit}× Шерстяная ткань (fcItemWoolKnit / woolKnit)`);
    const strings = count(287) + items.filter((i) =>
      /string|sinew|fiber|нить|волокн/i.test(String(i.name || '')))
      .reduce((sum, i) => sum + i.count, 0);
    if (strings < 1) missing.push('1× string (нить) / fcItemSinew / fcItemFibersHemp');
    if (count(22577) < 1) missing.push('Вязальные спицы (fcItemKnittingNeedles)');
    if (count(22578) < 1) missing.push('Вязание (fcItemKnitting, спицы с надетой шерстью)');
    if (!missing.length) return 'Все детали для спальника есть, но сам крафт я пока не умею.';
    return `Для спальника не хватает: ${missing.join(', ')}.`;
  };

  const countItem = (id) => bot.inventory.items()
    .filter((i) => i.type === id).reduce((sum, i) => sum + i.count, 0);

  const waitFor = async (predicate, timeoutMs) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (predicate()) return true;
      await sleep(150);
    }
    return false;
  };

  const click = (slot, button) => new Promise((resolve, reject) => {
    bot.clickWindow(slot, button || 0, 0, (err) => (err ? reject(err) : resolve()));
  });

  // Кастомный рецепт btw:knitting — 1 спица + 2 шерсти BTW в 3×3.
  // Рантайм-ID (не source-ID BTW): спицы #22577, шерсть #2551,
  // спицы-с-шерстью #22578, выход #22579. Source-ID BTW (22321/22322/22323/2295)
  // не совпадают с рантайм-реестром.
  const KNITTING_NEEDLES_ID = 22577;
  const KNITTING_ID = 22578;
  const WOOL_KNIT_ID = 22579;
  const WOOL_ID = 2551;
  const craftKnitting = async () => {
    const needles = bot.inventory.items().find((i) => i.type === KNITTING_NEEDLES_ID);
    const wool = bot.inventory.items().find((i) => i.type === WOOL_ID);
    if (!needles || !wool || wool.count < 2) {
      bot.chat(`Для вязания нужно: 1× Вязальные спицы (#22577), 2× Шерсть (#2551). Спицы: ${needles ? needles.count : 0}, шерсть: ${wool ? wool.count : 0}.`);
      log('вязание: не хватает ингредиентов');
      return false;
    }

    // Ищем верстак рядом через атомарный поиск блоков.
    const foundTable = skillBlocks.findNearestBlock(bot, [58], 12, { dyMin: -2, dyMax: 2 });
    if (!foundTable.ok) {
      bot.chat('Не нашёл верстак в радиусе 12 блоков — поставь его ближе.');
      log('вязание: нет верстака');
      return false;
    }
    const table = foundTable.data.point;
    const dist = foundTable.data.dist;
    if (dist > 4.5) {
      bot.chat(`Верстак в ${dist.toFixed(1)} блоках — я не умею пока к нему ходить. Поставь его рядом.`);
      log(`вязание: верстак далеко (${dist.toFixed(1)})`);
      return false;
    }

    try {
      const activated = skillBlocks.useBlock(bot, table, 1, { log });
      if (!activated.ok) throw new Error(activated.reason);
      if (!await waitFor(() => bot.currentWindow && bot.currentWindow.slots, 4000)) throw new Error('окно верстака не открылось');
      const win = bot.currentWindow;
      const findSlot = (type) => win.slots.findIndex((s) => s && s.type === type);
      const needleSlot = findSlot(KNITTING_NEEDLES_ID);
      const woolSlot = findSlot(WOOL_ID);
      if (needleSlot < 0 || woolSlot < 0) throw new Error('ингредиенты не видны в окне');

      await click(needleSlot, 0);       // взять спицы
      await click(1, 0);               // положить в слот 3×3
      await click(woolSlot, 0);        // взять шерсть
      await click(2, 1);               // одна шерсть
      await click(3, 1);               // вторая шерсть
      await click(woolSlot, 0);        // остаток обратно
      await sleep(500);

      const resultSlot = 0;
      await click(resultSlot, 0);      // взять результат
      const free = win.slots.findIndex((s, i) => i >= 10 && i < 46 && !s);
      if (free >= 0) await click(free, 0);
      await sleep(300);
      bot.client.write(0x65, { windowId: win.id });
      bot.currentWindow = null;
      log('вязание: рецепт btw:knitting выполнен');
      return countItem(KNITTING_ID) > 0;
    } catch (err) {
      log(`вязание: крафт не удался: ${err.message}`);
      try { bot.client.write(0x65, { windowId: bot.currentWindow ? bot.currentWindow.id : 0 }); bot.currentWindow = null; } catch (_) {}
      return false;
    }
  };

  // Вязание: держим ПКМ предметом fcItemKnitting (спицы с надетой шерстью).
  const doKnit = async () => {
    let knitting = bot.inventory.items().find((i) => i.type === KNITTING_ID);
    if (!knitting) {
      if (!await craftKnitting()) return;
      knitting = bot.inventory.items().find((i) => i.type === KNITTING_ID);
      if (!knitting) {
        bot.chat('Рецепт выполнил, но предмет вязания не появился.');
        return;
      }
    }
    try {
      await new Promise((resolve, reject) => bot.equip(knitting, 'hand', (e) => (e ? reject(e) : resolve())));
    } catch (err) {
      log(`вязание: не взять в руку: ${err.message}`);
      return;
    }

    const before = countItem(WOOL_KNIT_ID);
    bot.chat('Начинаю вязать — держу ПКМ.');
    log('вязание: держу ПКМ');
    bot.activateItem();
    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      await sleep(1000);
      if (countItem(WOOL_KNIT_ID) > before) break;
    }
    bot.deactivateItem();
    const got = countItem(WOOL_KNIT_ID) - before;
    if (got > 0) {
      bot.chat(`Связал вязаную шерсть (x${got})!`);
      log(`вязание: получено ${got}`);
    } else {
      bot.chat('Не связал за 3 минуты — похоже, нужно держать дольше или не тот предмет.');
      log('вязание: таймаут');
    }
  };

  const HELP = skillHelp.formatHelpPage(1);

  let lastCmd = { text: '', time: 0 };
  let lastHelpAt = 0; // анти-спам: все каналы !help делят один 2-с guard
  let lastFileCmd = '';
  setInterval(() => {
    try {
      const text = fs.readFileSync(path.join(__dirname, 'bot-command.txt'), 'utf8').trim();
      if (text && text !== lastFileCmd) {
        lastFileCmd = text;
        log(`команда из файла: ${text}`);
        onCommand('console', text);
      }
    } catch (_) {}
  }, 1000);

  const onCommand = async (username, message) => {
    if (!username || username === bot.username) return;
    const raw = String(message).trim();
    const cmd = raw.toLowerCase();
    if (!cmd.startsWith('!')) return;
    const now = Date.now();
    if (cmd === lastCmd.text && now - lastCmd.time < 1500) return;
    lastCmd = { text: cmd, time: now };

    let answer;
    if (cmd === '!day' || cmd === '!time') answer = formatDay();
    else if (cmd === '!bedroll') answer = formatBedroll();
    else if (cmd === '!block') {
      const q = bot.entity.position;
      const below = new Vec3(Math.floor(q.x), Math.floor(q.y) - 1, Math.floor(q.z));
      const at = new Vec3(Math.floor(q.x), Math.floor(q.y), Math.floor(q.z));
      answer = `чанков ${chunkCount}; под ногами ${blockInfo(below)}; в ногах ${blockInfo(at)}; y=${q.y.toFixed(2)}.`;
    }
    else if (cmd === '!scan') {
      const q = bot.entity.position;
      const counts = {};
      for (let dx = -8; dx <= 8; dx++) {
        for (let dz = -8; dz <= 8; dz++) {
          for (let dy = -3; dy <= 3; dy++) {
            const b = bot.blockAt(new Vec3(Math.floor(q.x) + dx, Math.floor(q.y) + dy, Math.floor(q.z) + dz));
            if (!b || !b.type) continue;
            counts[b.type] = (counts[b.type] || 0) + 1;
          }
        }
      }
      const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 12)
        .map(([id, c]) => {
          const b = BLOCKS[id];
          const n = b && b.name ? b.name : `блок #${id}`;
          return `${n}×${c}`;
        }).join(', ');
      answer = `вокруг: ${top || 'только воздух'}.`;
    }
    else if (cmd === '!walk') {
      manualUntil = Date.now() + 5000;
      stopAuto();
      if (!bot.entity || (bot.entity.position.x === 0 && bot.entity.position.y === 0 && bot.entity.position.z === 0)) {
        answer = 'Ещё не получил позицию от сервера — подожди пару секунд и повтори.';
      } else {
        // ВАЖНО: position — мутируемый Vec3, поэтому копируем его, иначе
        // «до» и «после» указывают на один объект и расстояние всегда 0.
        const before = bot.entity.position.clone();
        log(`тест движения: старт x=${before.x.toFixed(2)} y=${before.y.toFixed(2)} z=${before.z.toFixed(2)}, onGround=${bot.entity.onGround}, vel=${bot.entity.velocity.x.toFixed(2)},${bot.entity.velocity.y.toFixed(2)},${bot.entity.velocity.z.toFixed(2)}`);
        bot.setControlState('forward', true);
        setTimeout(() => {
          bot.setControlState('forward', false);
          const after = bot.entity.position.clone();
          const d = Math.sqrt((after.x - before.x) ** 2 + (after.z - before.z) ** 2);
          log(`тест движения: прошло ${d.toFixed(2)} блока; финал x=${after.x.toFixed(2)} y=${after.y.toFixed(2)} z=${after.z.toFixed(2)}, onGround=${bot.entity.onGround}, vel=${bot.entity.velocity.x.toFixed(2)},${bot.entity.velocity.y.toFixed(2)},${bot.entity.velocity.z.toFixed(2)}`);
          bot.chat(`Тест движения: ${d.toFixed(2)} блока (${before.x.toFixed(1)},${before.z.toFixed(1)} → ${after.x.toFixed(1)},${after.z.toFixed(1)}).`);
        }, 2000);
        answer = 'Пробую идти вперёд 2 секунды.';
      }
    }
    else if (cmd.startsWith('!go')) {
      const nums = cmd.slice(3).trim().split(/[\s,]+/).filter(Boolean).map(Number);
      if (nums.length < 3 || nums.some((n) => !isFinite(n))) {
        answer = 'Формат: !go x y z';
      } else {
        const commandEpoch = lifeEpoch;
        if (commandEpoch !== lifeEpoch) { answer = 'stale_life'; }
        else {
          manualUntil = Date.now() + 60000;
          stopAuto();
          if (commandEpoch !== lifeEpoch) { answer = 'stale_life'; return; }
          navTarget = new Vec3(Math.floor(nums[0]), Math.floor(nums[1]), Math.floor(nums[2]));
          // navigate.to() может синхронно вызвать onArrived и обнулить navTarget —
          // лог берём из локальной копии, чтобы не было TypeError на .x.
          const target = navTarget;
          if (commandEpoch !== lifeEpoch) { answer = 'stale_life'; return; }
          bot.navigate.to(target);
          log(`Иду к ${username} (к позиции игрока, не домой) (${target.x},${target.y},${target.z})`);
          return;
        }
      }
    }
    else if (cmd === '!come') {
      const player = bot.players[username];
      if (!player || !player.entity) {
        answer = 'Пинг игрока не виден (entity нет). Используй !go x y z или F3.';
      } else {
        manualUntil = Date.now() + 60000;
        stopAuto();
        const t = player.entity.position;
        let goalPos = new Vec3(Math.floor(t.x), Math.floor(t.y), Math.floor(t.z));
        const dry = findDryShoreNearPlayer(bot, t);
        if (dry) {
          goalPos = dry;
          log(`!come: игрок в воде, цель смещена на сухой берег (${goalPos.x},${goalPos.y},${goalPos.z})`);
        }
        navTarget = goalPos;
        const target = navTarget; // см. !go: arrived обнуляет navTarget синхронно
        bot.navigate.to(target);
        log(`Иду к ${username} (к позиции игрока, не домой) (${target.x},${target.y},${target.z})`);
        return;
      }
    }
    else if (cmd === '!stop') {
      manualUntil = Date.now() + 30000;
      survivalPaused = true; // Fix 3: ставим survival-монитор на паузу
      stopAuto();
      try { bot.navigate.stop(); } catch (_) {}
      navTarget = null;
      answer = 'Останавливаюсь.';
    }
    else if (cmd === '!food' || cmd === '!status') {
      const f = bot.food == null ? '?' : bot.food;
      const h = bot.health == null ? '?' : bot.health;
      const s = bot.foodSaturation == null ? '?' : Number(bot.foodSaturation).toFixed(1);
      const maxFood = f !== '?' && Number(f) > 20 ? 60 : 20;
      const p = bot.entity.position;
      const threat = state.threat
        ? `; моб рядом: ${state.threat.mobType} ${state.threat.dist.toFixed(1)} бл.`
        : '; мобов рядом нет';
      answer = `Здоровье ${h}/20, сытость ${f}/${maxFood}, насыщение ${s}. ` +
        `Позиция ${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}. ` +
        `${state.night ? 'Ночь' : 'День'}, режим ${state.mode}${threat}.`;
    }
    else if (cmd === '!garden' || cmd.startsWith('!garden ') ||
             cmd === '!огород' || cmd.startsWith('!огород ')) {
      const arg = (cmd.split(/\s+/)[1] || '').toLowerCase();
      if (arg === 'статус' || arg === 'status') {
        answer = garden
          ? `Огород: ${garden.center.x},${garden.center.y},${garden.center.z}, радиус ${garden.radius}.`
          : 'Огород не задан — встань на грядку и напиши !огород.';
      } else if (arg === 'скан' || arg === 'scan') {
        // Только наблюдение: ничего не копаем и не переставляем.
        if (!garden) { answer = 'Огород не задан.'; }
        else {
          const r = skillFarming.scanGarden(bot, garden.center, garden.radius,
            Object.assign(gardenOptions(), farmingDeps()));
          if (!r.ok) { answer = `Скан огорода не удался: ${r.reason}.`; }
          else {
            const c = r.data.counts;
            answer = `Скан огорода: сорняков ${c.weeds}, спелых ${c.mature}, ` +
              `пустой пашни ${c.emptyFarmland}, растущих ${c.growing}. Записано в bot-garden-scan.txt.`;
            log(`garden: скан — сорняков=${c.weeds} спелых=${c.mature} ` +
              `пусто=${c.emptyFarmland} растущих=${c.growing}; ` +
              `семена из garden-seeds.json: ${Array.from(GARDEN_SEED_IDS).join(',') || 'нет'}, ` +
              `мотыга: ${Array.from(GARDEN_TOOL_IDS).join(',') || 'нет'}`);
          }
        }
      } else if (arg === 'прополка' || arg === 'weed' || arg === 'weeds') {
        if (!garden) { answer = 'Огород не задан.'; }
        else if (!GARDEN_WEED_IDS.size) {
          // В реестре подтверждённых ID сорняков нет — гипотезу не применяем.
          answer = 'ID сорняков не подтверждены реестром. Задай BOT_GARDEN_WEED_IDS=ID,ID ' +
            'или добавь weeds в garden-seeds.json — после этого прополка заработает.';
        } else {
          const deps = Object.assign(gardenOptions(), farmingDeps());
          const r = skillFarming.scanGarden(bot, garden.center, garden.radius, deps);
          if (!r.ok) { answer = `Скан огорода не удался: ${r.reason}.`; }
          else {
            let dug = 0;
            let skipped = 0;
            for (const w of r.data.groups.weeds) {
              const res = await skillFarming.weedFarmBlock(bot, w.pos,
                Object.assign({}, deps, {
                  category: 'weeds', expectedType: w.type, expectedMeta: w.metadata,
                }));
              if (res.ok) dug++; else skipped++;
            }
            answer = `Прополка ПКМ за один проход: обработано ${dug}, пропущено ${skipped} ` +
              `(с подходом к грядке, радиус действия 4.5 бл.).`;
            log(`garden: прополка ПКМ — обработано=${dug} пропущено=${skipped}`);
          }
        }
      } else if (arg === 'иди' || arg === 'go') {
        if (!garden) { answer = 'Огород не задан.'; }
        else {
          manualUntil = Date.now() + 60000;
          stopAuto();
          gardenTrip = true;
          navTarget = garden.center;
          bot.navigate.to(garden.center);
          answer = `Иду к огороду ${garden.center.x},${garden.center.y},${garden.center.z}, по прибытии поищу сундук.`;
        }
      } else if (arg === 'сброс' || arg === 'clear' || arg === 'убрать') {
        garden = null;
        state.garden = null;
        try { fs.unlinkSync(GARDEN_FILE); } catch (_) {}
        answer = 'Точка огорода удалена.';
      } else if ((cmd.match(/-?\d+/g) || []).length >= 3) {
        const nums = cmd.match(/-?\d+/g).map(Number);
        garden = {
          center: new Vec3(Math.floor(nums[0]), Math.floor(nums[1]), Math.floor(nums[2])),
          radius: garden ? garden.radius : GARDEN_RADIUS,
        };
        saveGarden(garden);
        state.garden = garden;
        answer = `Огород задан по координатам: ${garden.center.x},${garden.center.y},${garden.center.z}, радиус ${garden.radius}.`;
        log(`garden: ${answer}`);
      } else if (/^\d+$/.test(arg)) {
        if (!garden) { answer = 'Сначала задай центр: !огород x y z.'; }
        else {
          garden.radius = Math.min(64, Math.max(2, Number(arg)));
          saveGarden(garden);
          answer = `Радиус огорода: ${garden.radius}.`;
        }
      } else {
        // Точку ставит ИГРОК, поэтому берём его позицию, а не позицию бота.
        const player = bot.players[username];
        const p0 = player && player.entity && player.entity.position
          ? player.entity.position
          : (bot.entity && bot.entity.position);
        if (!p0) { answer = 'Не вижу позицию — подойди к грядкам и повтори.'; }
        else {
          garden = { center: new Vec3(Math.floor(p0.x), Math.floor(p0.y), Math.floor(p0.z)), radius: GARDEN_RADIUS };
          saveGarden(garden);
          state.garden = garden;
          answer = `Огород задан в позиции бота: ${garden.center.x},${garden.center.y},${garden.center.z}. ` +
            `Если это не грядки — напиши !огород x y z с координатами из F3.`;
          log(`garden: ${answer}`);
        }
      }
    }
    else if (cmd === '!saw' || cmd.startsWith('!saw ') ||
             cmd === '!пила' || cmd.startsWith('!пила ')) {
      const arg = (cmd.split(/\s+/)[1] || '').toLowerCase();
      if (arg === 'статус' || arg === 'status') {
        answer = saw
          ? `Пила: точка перед лезвием ${saw.x},${saw.y},${saw.z}.`
          : 'Пила не задана — встань перед лезвием и напиши !пила.';
      } else if (arg === 'иди' || arg === 'go') {
        if (!saw) { answer = 'Пила не задана.'; }
        else {
          // Не встаём на клетку перед лезвием: только безопасный stand-off.
          const stand = skillMelon.sawStandOffPoint(bot, saw, {
            isNavGoalBlocked: (point) => isNavGoalBlocked('melon', point),
          });
          if (!stand.ok) { answer = `К пиле нет подхода: ${stand.reason}.`; }
          else {
            manualUntil = Date.now() + 60000;
            stopAuto();
            navTarget = stand.data.point;
            bot.navigate.to(stand.data.point);
            answer = `Иду к пиле: встаю в ${stand.data.point.x},${stand.data.point.y},` +
              `${stand.data.point.z} (${stand.data.dist.toFixed(1)} бл. от лезвия).`;
          }
        }
      } else if (arg === 'сброс' || arg === 'clear' || arg === 'убрать') {
        saw = null;
        state.saw = null;
        try { fs.unlinkSync(SAW_FILE); } catch (_) {}
        answer = 'Точка пилы удалена.';
      } else if ((cmd.match(/-?\d+/g) || []).length >= 3) {
        const nums = cmd.match(/-?\d+/g).map(Number);
        saw = new Vec3(Math.floor(nums[0]), Math.floor(nums[1]), Math.floor(nums[2]));
        saveSaw(saw);
        state.saw = saw;
        answer = `Пила задана по координатам: ${saw.x},${saw.y},${saw.z}.`;
        log(`melon: ${answer}`);
      } else {
        const player = bot.players[username];
        const p0 = player && player.entity && player.entity.position
          ? player.entity.position
          : (bot.entity && bot.entity.position);
        if (!p0) { answer = 'Не вижу позицию — встань перед лезвием и повтори.'; }
        else {
          saw = new Vec3(Math.floor(p0.x), Math.floor(p0.y), Math.floor(p0.z));
          saveSaw(saw);
          state.saw = saw;
          answer = `Пила задана в позиции: ${saw.x},${saw.y},${saw.z} — это точка перед лезвием.`;
          log(`melon: ${answer}`);
        }
      }
    }
    else if (cmd === '!setsafe' || cmd === '!sethome' ||
             cmd.startsWith('!setsafe ') || cmd === '!safe' ||
             cmd.startsWith('!safe ') || cmd === '!shelter') {
      const nums = cmd.match(/-?\d+/g);
      if (cmd === '!shelter') {
        if (!safePoint) {
          answer = 'Безопасная точка не задана — напиши !setsafe у убежища.';
        } else {
          manualUntil = Date.now() + 60000;
          stopAuto();
          navTarget = safePoint;
          bot.navigate.to(navTarget);
          answer = `Иду в убежище ${safePoint.x},${safePoint.y},${safePoint.z}.`;
        }
      } else if (nums && nums.length >= 3) {
        safePoint = new Vec3(Math.floor(Number(nums[0])), Math.floor(Number(nums[1])), Math.floor(Number(nums[2])));
        saveSafePoint(safePoint);
        state.safePoint = safePoint;
        answer = `Безопасная точка: ${safePoint.x},${safePoint.y},${safePoint.z}.`;
      } else if (cmd === '!safe') {
        const p = bot.entity.position;
        answer = safePoint
          ? `Убежище: ${safePoint.x},${safePoint.y},${safePoint.z}; я на ${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}.`
          : 'Безопасная точка не задана — напиши !setsafe у убежища.';
      } else {
        const p = bot.entity.position;
        safePoint = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
        saveSafePoint(safePoint);
        state.safePoint = safePoint;
        answer = `Запомнил убежище: ${safePoint.x},${safePoint.y},${safePoint.z}.`;
      }
    }
    else if (cmd === '!flee') {
      manualUntil = Date.now() + 30000;
      stopAuto();
      if (state.threat) {
        const p = bot.entity.position;
        const m = state.threat;
        const dx = p.x - m.x;
        const dz = p.z - m.z;
        const len = Math.sqrt(dx * dx + dz * dz) || 1;
        navTarget = new Vec3(Math.floor(p.x + dx / len * 8), Math.floor(p.y), Math.floor(p.z + dz / len * 8));
        const target = navTarget; // см. !go: arrived обнуляет navTarget синхронно
        bot.navigate.to(target);
        answer = `Убегаю от ${m.mobType} к ${target.x},${target.z}.`;
      } else {
        answer = 'Мобов рядом не вижу — не от кого убегать.';
      }
    }
    else if (cmd.startsWith('!send ')) {
      answer = '!send отключён: raw packets запрещены; используйте bot.client.write(id, params) с проверенной схемой.';
      log(`send: ${answer}`);
    }
    else if (cmd.startsWith('!setraw ')) {
      answer = '!setraw отключён: raw packet mode запрещён; raw-буфер не отправляется.';
      log(`raw ПКМ: ${answer}`);
    }
    else if (cmd.startsWith('!at ')) {
      const nums = cmd.match(/-?\d+/g);
      if (!nums || nums.length < 3) { answer = 'Формат: !at x y z'; }
      else {
        const b = bot.blockAt(new Vec3(Number(nums[0]), Number(nums[1]), Number(nums[2])));
        answer = b ? `блок #${b.type} (${blockName(b.type)}, meta=${b.metadata}, ${b.boundingBox})` : 'blockAt вернул null';
        log(`at ${nums.join(',')}: ${answer}`);
      }
    }
    else if (cmd === '!мобы' || cmd === '!mobs') {
      const p = bot.entity.position;
      const list = Object.keys(bot.entities || {}).map((id) => bot.entities[id])
        .filter((e) => e && e.type === 'mob' && e.position && distXZ(p, e.position) <= 20)
        .sort((a, b) => distXZ(p, a.position) - distXZ(p, b.position))
        .map((e) => `#${e.mobTypeId != null ? e.mobTypeId : '?'} ${e.mobType || 'мод'} ` +
          `${distXZ(p, e.position).toFixed(1)}бл. ${isHostileMob(e) ? 'ВРАГ' : 'нейтрал'}`);
      answer = list.length ? list.join('; ') : 'Мобов в 20 блоках нет.';
      log(`mobs: ${answer}`);
    }
    else if (cmd === '!near' || cmd.startsWith('!near ')) {
      const p = bot.entity.position;
      const radius = Math.min(16, Number((cmd.match(/!near\s+(\d+)/) || [])[1]) || 3);
      const counts = {};
      const samples = {}; // type -> first seen block: bbox/height survey for the BTW solidity policy
      for (let dy = -1; dy <= 3; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          for (let dz = -radius; dz <= radius; dz++) {
            const b = bot.blockAt(new Vec3(Math.floor(p.x) + dx, Math.floor(p.y) + dy, Math.floor(p.z) + dz));
            if (b && b.type) {
              counts[b.type] = (counts[b.type] || 0) + 1;
              if (!samples[b.type]) samples[b.type] = b;
            }
          }
        }
      }
      const blocks = Object.entries(counts).sort((a, b) => b[1] - a[1])
        .map(([id, c]) => {
          const s = samples[id] || {};
          const bbox = s.boundingBox == null ? '?' : s.boundingBox;
          const h = s.height == null ? '?' : s.height;
          return `#${id}(${blockName(Number(id))}) x${c} bbox=${bbox} h=${h}`;
        }).join(' ');
      const entities = Object.keys(bot.entities || {}).map((id) => bot.entities[id])
        .filter((e) => e && e.position && distXZ(p, e.position) <= Math.min(radius, 15))
        .sort((a, b) => distXZ(p, a.position) - distXZ(p, b.position))
        .map((e) => `[${e.id}] type=${e.type} entityType=${e.mobTypeId != null ? e.mobTypeId : '?'} ` +
          `mobType=${e.mobType || '?'} meta16=${e.metadata && e.metadata[16] != null ? e.metadata[16] : '-'} ` +
          `dist=${distXZ(p, e.position).toFixed(1)}${e.type === 'mob' ? ` ${isHostileMob(e) ? 'ВРАГ' : 'мирный'}` : ''}`);
      answer = `${blocks} | сущности: ${entities.length ? entities.join('; ') : 'нет'}`;
      log(`near: ${answer}`);
    }
    else if (cmd === '!door' || cmd.startsWith('!door ')) {
      const p = bot.entity.position;
      const radius = Number((cmd.match(/!door\s+(\d+)/) || [])[1]) || 16;
      let door = null;
      for (let dy = -2; dy <= 2 && !door; dy++) {
        for (let dx = -radius; dx <= radius && !door; dx++) {
          for (let dz = -radius; dz <= radius && !door; dz++) {
            const b = bot.blockAt(new Vec3(Math.floor(p.x) + dx, Math.floor(p.y) + dy, Math.floor(p.z) + dz));
            if (b && (b.type === 64 || b.type === 71 || b.type === 1036 || b.type === 1037 ||
              /door|дверь/i.test(b.name || ''))) door = b;
          }
        }
      }
      if (!door) {
        answer = `Дверь в радиусе ${radius} блоков не найдена.`;
      } else {
        bot.activateBlock(door);
        setTimeout(() => { try { bot.deactivateItem(); } catch (_) {} }, 250);
        answer = `Нажимаю на дверь #${door.type} в ${door.position.x},${door.position.y},${door.position.z}`;
        log(`door: ${answer}`);
      }
    }
    else if (cmd === '!hook' || cmd.startsWith('!hook ')) {
      const arg = (cmd.split(/\s+/)[1] || 'status').toLowerCase();
      if (arg === 'drop' || arg === 'drop0f' || arg === 'drop0e') {
        bot.setBlockPlaceOverride((params, id) => {
          if (arg === 'drop') return Buffer.alloc(0);
          if (arg === 'drop0f' && id === 0x0f) return Buffer.alloc(0);
          if (arg === 'drop0e' && id === 0x0e) return Buffer.alloc(0);
          return undefined;
        });
        answer = `Перехват включён: ${arg}.`;
      } else if (arg === 'off') {
        bot.setBlockPlaceOverride(null);
        answer = 'Перехват 0x0f выключен, пакеты идут как есть.';
      } else {
        answer = '!hook drop | !hook off';
      }
      log(`hook: ${answer}`);
    }
    else if (cmd === '!lkm' || cmd.startsWith('!lkm ')) {
      const sec = Math.min(10, Math.max(1, Number((cmd.match(/!lkm\s+(\d+)/) || [])[1]) || 3));
      const p = bot.entity.position;
      const target = new Vec3(Math.floor(p.x), Math.floor(p.y) - 1, Math.floor(p.z));
      bot.client.write(0x0e, { status: 0, x: target.x, y: target.y, z: target.z, face: 1 });
      const anim = setInterval(() => {
        try { bot.client.write(0x12, { entityId: bot.entity.id, animation: 1 }); } catch (_) {}
      }, 350);
      log(`ЛКМ: зажал на ${sec} сек., блок ${target.x},${target.y},${target.z}`);
      setTimeout(() => {
        clearInterval(anim);
        try { bot.client.write(0x0e, { status: 1, x: target.x, y: target.y, z: target.z, face: 1 }); } catch (_) {}
        log('ЛКМ: отпустил');
      }, sec * 1000);
      answer = `Зажимаю ЛКМ ${sec} сек.`;
    }
    else if (cmd === '!pkm' || cmd.startsWith('!pkm ')) {
      answer = '!pkm отключён: raw writeRaw запрещён; используйте !eat или bot.client.write(id, params).';
      log(`ПКМ: ${answer}`);
    }
    else if (cmd === '!eat') {
      eatFood((err, food) => {
        if (err) {
          bot.chat(`Не могу поесть: ${err.message}`);
        } else {
          bot.chat(`Съел ${itemName(food.type)} ×${food.count}.`);
        }
      });
      answer = 'Пробую поесть из инвентаря.';
    }
    else if (cmd === '!loot') {
      const loot = nearestLoot(24);
      if (!loot) {
        answer = 'Лута рядом не вижу.';
      } else {
        manualUntil = Date.now() + 30000;
        stopAuto();
        const e = loot.entity.position;
        navTarget = new Vec3(Math.floor(e.x), Math.floor(e.y), Math.floor(e.z));
        // Группа B: один цикл «найти → goTo → ждать подбора». Чёрные списки
        // и ожидание остаются в index.js, модуль только вызывает колбэки.
        Promise.resolve(collectLoot(24, 'loot')).then((r) => {
          if (r.ok) log(`!loot: лут #${r.data.entity.id} поднят`);
          else log(`!loot: ${r.reason}`);
        });
        answer = `Иду поднимать лут (${loot.dist.toFixed(1)} бл.) → ${navTarget.x},${navTarget.z}.`;
      }
    }
    else if (cmd === '!autoloot') {
      autoLoot = !autoLoot;
      answer = autoLoot ? 'Авто-подбор лута включён.' : 'Авто-подбор лута выключен.';
    }
    else if (cmd === '!охота' || cmd.startsWith('!охота ') ||
             cmd === '!hunt' || cmd.startsWith('!hunt ')) {
      // Диагностическая команда: авто-ветка охоты НЕ запускается.
      const home = safePoint || (bot.entity && bot.entity.position);
      const found = skillHunting.findPrey(bot, 24, home, huntDeps());
      if (!found.ok) {
        answer = `Добычи рядом не вижу: ${found.reason}.`;
      } else {
        manualUntil = Date.now() + 30000;
        stopAuto();
        const e = found.data.entity.position;
        navTarget = new Vec3(Math.floor(e.x), Math.floor(e.y), Math.floor(e.z));
        answer = `Охота: #${found.data.id} в ${found.data.dist.toFixed(1)} бл., иду к ${navTarget.x},${navTarget.z}.`;
        Promise.resolve(skillHunting.huntOnce(bot, huntDeps({ prey: found.data.entity })))
          .then((r) => {
            if (r.ok) log(`!hunt: добыча #${r.data.prey.id}, ударов ${r.data.attacks.length}`);
            else log(`!hunt: ${r.reason}`);
          })
          .catch((err) => log(`!hunt: ошибка ${err && err.message}`));
      }
    }
    else if (cmd === '!рыбалка' || cmd.startsWith('!рыбалка ') ||
             cmd === '!fish' || cmd.startsWith('!fish ')) {
      // stand-off у воды: координаты аргументом или текущая позиция игрока/бота.
      const nums = cmd.match(/-?\d+/g);
      const stand = nums && nums.length >= 3
        ? new Vec3(Math.floor(Number(nums[0])), Math.floor(Number(nums[1])), Math.floor(Number(nums[2])))
        : (bot.entity && bot.entity.position);
      if (!stand) {
        answer = 'Не вижу позицию — встань у воды или дай !рыбалка x y z.';
      } else {
        manualUntil = Date.now() + 35000;
        stopAuto();
        navTarget = new Vec3(Math.floor(stand.x), Math.floor(stand.y), Math.floor(stand.z));
        answer = `Забрасываем удочку у ${navTarget.x},${navTarget.y},${navTarget.z} (до 35 с).`;
        Promise.resolve(skillFishing.fishOnce(bot, stand, fishingDeps()))
          .then((r) => {
            if (r.ok) {
              log(`!fish: улов поднят, поплавок #${r.data.bite.floatId}, velY=${r.data.bite.velY.toFixed(3)}`);
            } else log(`!fish: ${r.reason}`);
          })
          .catch((err) => log(`!fish: ошибка ${err && err.message}`));
      }
    }
    else if (cmd === '!выживание' || cmd.startsWith('!выживание ') ||
             cmd === '!survival' || cmd.startsWith('!survival ')) {
      const arg = (cmd.split(/\s+/)[1] || '').toLowerCase();
      const on = arg === 'вкл' || arg === 'on' || arg === '1' ? true
        : arg === 'выкл' || arg === 'off' || arg === '0' ? false
          : !survival;
      if (arg === 'статус' || arg === 'status') {
        answer = `Режим выживания: ${survival ? 'включён' : 'выключен'}, ` +
          `состояние ${state.survivalState}, причина ${state.threatReason || 'нет'}.`;
      } else {
        survival = on;
        state.survival = on;
        if (!on) { state.survivalState = 'idle'; state.threatReason = null; }
        answer = survival
          ? 'Режим выживания включён: еда при низкой сытости, укрытие при угрозе/ночью.'
          : 'Режим выживания выключен.';
        log(`survival: ${answer}`);
      }
    }
    else if (cmd === '!forage' || cmd.startsWith('!forage ') ||
             cmd === '!обход' || cmd.startsWith('!обход ') ||
             cmd === '!выход' || cmd.startsWith('!выход ') ||
             cmd === '!вкл' || cmd === '!выкл') {
      const arg = cmd === '!вкл' ? 'вкл' : cmd === '!выкл' ? 'выкл'
        : (cmd.split(/\s+/)[1] || '').toLowerCase();
      const on = arg === 'вкл' || arg === 'on' || arg === '1' || arg === 'true' ? true
        : arg === 'выкл' || arg === 'off' || arg === '0' || arg === 'false' ? false
          : !forage;
      if (arg === 'статус' || arg === 'status') {
        answer = `Выход из укрытия: ${forage ? 'включён' : 'выключен'}, фаза ${foragePhase}, ` +
          `сейчас ${state.night ? 'ночь' : 'день'}.`;
      } else {
        forage = on;
        state.forageEnabled = forage;
        // Явное включение пользователем отменяет «один выход в день».
        if (forage) forageLastDay = null;
        if (!forage) {
          foragePhase = 'off';
          state.foragePhase = 'off';
          if (forageDoorToggled) {
            toggleForageDoor(!forageDoorOpen);
            forageDoorToggled = false;
          }
          stopAuto();
        }
        answer = forage
          ? `Выход из укрытия включён (радиус ${FORAGE_RADIUS}, возврат на тике ${FORAGE_RETURN_TICK}).`
          : 'Выход из укрытия выключен, дверь закрыта.';
      }
      log(`forage: ${answer}`);
    }
    else if (cmd === '!pilot' || cmd.startsWith('!pilot ')) {
      const arg = (cmd.split(/\s+/)[1] || '').toLowerCase();
      if (arg === '' || arg === 'статус' || arg === 'status') {
        const on = typeof pilotScheduler !== 'undefined' && pilotScheduler;
        answer = 'Pilot: ' + (on ? 'вкл (runtime)' : 'выкл') + ' (BOT_PILOT=' + (BOT_PILOT ? '1' : '0') + ')';
      } else {
        answer = 'pilot: только статус (!pilot). Вкл требует BOT_PILOT=1 и перезапуск.';
      }
    }
    else if (cmd === '!autoeat' || cmd.startsWith('!autoeat ')) {
      // !autoeat [1|0]: без аргумента — статус, 1 — включить, 0 — выключить.
      // Любой другой аргумент — подсказка; AUTO_EAT не меняется.
      const args = cmd.split(/\s+/).slice(1);
      const result = skillAutoEat.autoEatCommand(
        args,
        AUTO_EAT,
        process.env.BOT_EAT_FOOD || 45,
      );
      AUTO_EAT = result.enabled;
      answer = result.answer;
    }
    else if (cmd === '!честдамп' || cmd.startsWith('!честдамп ') ||
             cmd === '!chestdump' || cmd.startsWith('!chestdump ')) {
      const closeWindowNow = (window) => {
        try {
          bot.client.write(0x65, { windowId: window.id });
          bot.currentWindow = null;
          bot.emit('windowClose', window);
        } catch (_) {}
      };
      const dumpWindow = (window) => {
        if (!window || window.id === 0) return; // инвентарь игрока — не сундук
        bot.removeListener('windowOpen', dumpWindow);
        const parsed = skillChest.readChestSlots(window, {
          inventoryStart: window.inventorySlotStart != null ? window.inventorySlotStart : 36,
        });
        const items = parsed.ok
          ? parsed.data.chest.concat(parsed.data.inventory).filter((s) => !s.empty).map((s) => s.item)
          : window.items();
        const lines = [
          `Контейнер, ${new Date().toISOString()}, windowId=${window.id}`,
          `слотов: ${items.length}`,
          '',
          ...items.map((it) => `слот ${it.slot}: id=${it.type} x${it.count} — ${itemName(it.type, it.metadata)}`),
        ];
        try { fs.writeFileSync(path.join(__dirname, 'bot-container.txt'), lines.join('\n'), 'utf8'); } catch (_) {}
        log(`chestdump: записано ${items.length} стаков в bot-container.txt`);
        answer = `Записал ${items.length} стаков из контейнера в bot-container.txt.`;
        setTimeout(() => closeWindowNow(window), 300);
      };
      if (bot.currentWindow && bot.currentWindow.id !== 0) {
        dumpWindow(bot.currentWindow);
      } else {
        // Явно заданные координаты сундука имеют приоритет.
        const nums = cmd.match(/-?\d+/g);
        let explicit = null;
        if (nums && nums.length >= 3) {
          explicit = new Vec3(Math.floor(Number(nums[0])), Math.floor(Number(nums[1])), Math.floor(Number(nums[2])));
        }
        // Ищем сундук вокруг точки огорода, а не вокруг текущей позиции.
        const center = garden ? garden.center : bot.entity.position;
        const radius = garden ? garden.radius + 4 : 10;
        const p = bot.entity.position;
        let target = explicit;
        let bestDist = Infinity;
        if (!target) tileEntities.forEach((v) => {
          const d = distXZ(v.point, center);
          if (d <= radius && containerIds.has(v.type) && d < bestDist) { bestDist = d; target = v.point; }
        });
        if (!target) {
          const found = skillBlocks.findNearestBlock(bot, containerIds, radius, {
            center, dyMin: -2, dyMax: 2,
          });
          if (found.ok) target = found.data.point;
        }
        if (!target) { answer = `В радиусе огорода (${radius}) сундука не нашёл.`; }
        else {
          manualUntil = Date.now() + 60000;
          bot.on('windowOpen', dumpWindow);
          setTimeout(() => bot.removeListener('windowOpen', dumpWindow), 10000);
          if (distXZ(p, target) > 4) {
            stopAuto();
            pendingOpen = target;
            navTarget = target;
            bot.navigate.to(target);
            answer = `Иду к сундуку в ${target.x},${target.y},${target.z}.`;
          } else {
            const opened = skillBlocks.useBlock(bot, target, 1, { log });
            answer = opened.ok
              ? `Открываю сундук в ${target.x},${target.y},${target.z}.`
              : `Не смог открыть сундук: ${opened.reason}`;
          }
        }
      }
    }
    else if (cmd === '!containers' || cmd.startsWith('!containers ')) {
      const p = bot.entity.position;
      const radius = Math.min(48, Math.max(8, Number((cmd.match(/\d+/) || [])[1]) || 16));
      // Ищем от центра огорода, если он задан: сундук с семенами стоит у грядок,
      // а не в укрытии, где бот стоит сейчас.
      const center = garden ? garden.center : p;
      const blocksFound = [];
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          for (let dy = -4; dy <= 4; dy++) {
            const point = new Vec3(Math.floor(center.x) + dx, Math.floor(center.y) + dy, Math.floor(center.z) + dz);
            const block = bot.blockAt(point);
            if (block && containerIds.has(block.type)) blocksFound.push({ point, type: block.type });
          }
        }
      }
      const byBlocks = blocksFound
        .map((v) => ({ ...v, d: distXZ(v.point, center) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, 20)
        .map((v) => `#${v.type} @${v.point.x},${v.point.y},${v.point.z} (${v.d.toFixed(1)} бл.)`);
      const near = Array.from(tileEntities.values())
        .map((v) => ({ ...v, d: distXZ(v.point, center) }))
        .filter((v) => v.d < radius + 8)
        .sort((a, b) => a.d - b.d)
        .slice(0, 20)
        .map((v) => `#${v.type} @${v.point.x},${v.point.y},${v.point.z} (${v.d.toFixed(1)} бл.)`);
      answer = byBlocks.length
        ? `контейнеры рядом: ${byBlocks.join(', ')}.`
        : (near.length ? `tile entity рядом: ${near.join(', ')}.` : 'Контейнеров рядом не нашёл — подойди ближе или задай ID через !addcontainer.');
    }
    else if (cmd === '!addcontainer' || cmd.startsWith('!addcontainer ')) {
      const arg = cmd.match(/-?\d+/);
      if (arg) {
        const id = Number(arg[0]);
        containerIds.add(id);
        saveContainerIds(containerIds);
        answer = `Тип блока #${id} добавлен в контейнеры.`;
        return;
      }
      const p = bot.entity.position;
      let best = null;
      let bestDist = 8;
      tileEntities.forEach((v) => {
        const d = Math.sqrt((v.point.x - p.x) ** 2 + (v.point.z - p.z) ** 2);
        if (d < bestDist) { bestDist = d; best = v; }
      });
      if (!best) {
        answer = 'Рядом нет известного tile entity — подойди к корзине/сундуку.';
      } else {
        containerIds.add(best.type);
        saveContainerIds(containerIds);
        answer = `Тип блока #${best.type} добавлен в контейнеры.`;
      }
    }
    else if (cmd === '!open') {
      const nums = cmd.match(/-?\d+/g);
      let target = null;
      if (nums && nums.length >= 3) {
        target = new Vec3(Math.floor(Number(nums[0])), Math.floor(Number(nums[1])), Math.floor(Number(nums[2])));
      } else {
        const p = bot.entity.position;
        let bestDist = 6;
        tileEntities.forEach((v) => {
          const d = Math.sqrt((v.point.x - p.x) ** 2 + (v.point.z - p.z) ** 2);
          if (d < bestDist && containerIds.has(v.type)) { bestDist = d; target = v.point; }
        });
        if (!target) {
          const found = skillBlocks.findNearestBlock(bot, containerIds, 16, { dyMin: -4, dyMax: 4 });
          if (found.ok) target = found.data.point;
        }
      }
      if (!target) {
        answer = 'Контейнер рядом не нашёл. Подойди ближе или укажи !open x y z.';
      } else {
        const block = bot.blockAt(target);
        const p = bot.entity.position;
        const d = Math.sqrt((target.x - p.x) ** 2 + (target.z - p.z) ** 2);
        if (d > 4.5) {
          pendingOpen = target;
          manualUntil = Date.now() + 60000;
          stopAuto();
          navTarget = target;
          bot.navigate.to(navTarget);
          answer = `Контейнер в ${d.toFixed(1)} бл. — иду к нему, открою по прибытии.`;
        } else if (!block) {
          answer = 'Чанк с контейнером ещё не загружен.';
        } else {
          const opened = skillBlocks.useBlock(bot, target, 1, { log });
          answer = opened.ok
            ? `Открываю ${itemName(block.type)} (ID ${block.type}) в ${target.x},${target.y},${target.z}.`
            : `Не смог открыть контейнер: ${opened.reason}`;
        }
      }
    }
    else if (cmd === '!close') {
      if (!bot.currentWindow || bot.currentWindow.id === 0) {
        answer = 'Нет открытого окна.';
      } else {
        const id = bot.currentWindow.id;
        try { bot.client.write(0x65, { windowId: id }); } catch (_) {}
        bot.currentWindow = null;
        answer = 'Закрыл окно.';
      }
    }
    else if (cmd.startsWith('!take ') || cmd.startsWith('!put ')) {
      const query = raw.slice(raw.indexOf(' ') + 1).trim();
      const w = bot.currentWindow;
      if (!w || w.id === 0 || w.inventorySlotStart == null) {
        answer = 'Сначала открой контейнер командой !open.';
      } else if (!query) {
        answer = 'Формат: !take id|название  или  !put id|название';
      } else {
        const invStart = w.inventorySlotStart;
        const fromContainer = cmd.startsWith('!take');
        // Слоты окна читаем через skills/chest.js: .type, сундук 0..26,
        // инвентарь начинается с inventorySlotStart (у сундука — 27).
        const parsed = skillChest.readChestSlots(w, {
          chestEnd: invStart,
          inventoryStart: invStart,
          inventoryEnd: invStart + 27,
        });
        const chestSlots = parsed.ok ? parsed.data.chest : [];
        const invSlots = parsed.ok ? parsed.data.inventory : [];
        const source = fromContainer ? chestSlots : invSlots;
        const targetSlots = fromContainer ? invSlots : chestSlots;
        let found = null;
        for (const entry of source) {
          if (itemMatches(entry.item, query)) { found = { item: entry.item, slot: entry.slot }; break; }
        }
        if (!found) {
          answer = `Не нашёл «${query}» ${fromContainer ? 'в контейнере' : 'в инвентаре'}.`;
        } else {
          const freeSlot = targetSlots.find((entry) => entry.empty);
          const dest = freeSlot ? freeSlot.slot : null;
          if (dest == null) {
            answer = 'Нет свободного слота для перекладывания.';
          } else {
            moveSlots(found.slot, dest, (err) => {
              if (err) {
                log(`перекладывание: ${err.message}`);
                bot.chat(`Не получилось переложить: ${err.message}`);
              } else {
                bot.chat(`Переложил ${itemName(found.item.type)} ×${found.item.count}.`);
              }
            });
            answer = `Клацаю ${itemName(found.item.type)} ×${found.item.count} → слот ${dest}.`;
          }
        }
      }
    }
    else if (cmd === '!away' || cmd.startsWith('!away ') ||
             cmd === '!logout' || cmd === '!break') {
      const m = cmd.match(/^!(?:away|logout|break)(?:\s+(\d+))?$/);
      const seconds = Math.min(3600, Math.max(5, Number(m && m[1]) || 60));
      const until = Date.now() + seconds * 1000;
      fs.writeFileSync(path.join(__dirname, 'night-logout.json'), JSON.stringify({ until }));
      log(`выход по команде на ${seconds} сек.`);
      bot.chat(`Выходу на ${seconds} сек., вернусь сам.`);
      setTimeout(() => {
        try { bot.end(); } catch (_) {}
        setTimeout(() => process.exit(0), 300);
      }, 400);
      return;
    }
    else if (cmd === '!moon') {
      const src = moon.resolveDayIndex(bot.time && bot.time.age);
      if (!src) {
        answer = 'Нет данных о времени — сервер не шлёт пакеты.';
      } else {
        const st = moon.moonStatus(src.dayIndex, moonOffset);
        answer = `Игровой день ${st.dayIndex}, ночь ${st.night}, фаза ${st.phase}/7.` +
          (src.source === 'age' ? ' (приблизительно: возраст мира)' : '') +
          (src.source === 'last' ? ' (время заморожено, последнее валидное)' : '') +
          ` Предупреждение придёт утром дня, где фаза 0 (сдвиг BOT_MOON_OFFSET=${moonOffset}).`;
      }
    }
    else if (cmd === '!pos' || cmd === '!where') {
      const p = bot.entity.position;
      answer = `Я на ${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}.`;
    }
    else if (cmd === '!dig' || cmd.startsWith('!dig ')) {
      // Manual escape: break ONE exact block (e.g. trapped in a pit).
      const m = cmd.match(/^!dig\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)$/);
      if (!m) answer = 'Формат: !dig x y z';
      else {
        const point = new Vec3(Number(m[1]), Number(m[2]), Number(m[3]));
        const block = bot.blockAt(point);
        if (!block || Number(block.type) === 0) {
          answer = `!dig: блок ${point.x},${point.y},${point.z} не найден`;
        } else {
          const reach = Math.hypot(Number(bot.entity.position.x) - point.x, Number(bot.entity.position.z) - point.z);
          if (reach > skillBlocks.MAX_REACH) {
            answer = `!dig: слишком далеко (${reach.toFixed(1)} > ${skillBlocks.MAX_REACH})`;
          } else {
            const beforeInfo = `${Number(block.type)}:${Number(block.metadata == null ? 0 : block.metadata)}`;
            const timeoutMs = 15000; // bounded: never hang the command
            let timer = null;
            const dig = Promise.resolve(skillBlocks.digBlockFull(bot, point, {}))
              .catch((err) => ({ ok: false, reason: 'dig_failed', data: { message: err && err.message } }));
            const bounded = await Promise.race([
              dig,
              new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, reason: 'dig_timeout' }), timeoutMs); }),
            ]);
            if (timer) clearTimeout(timer);
            const afterBlock = bot.blockAt(point);
            const afterInfo = afterBlock ? `${Number(afterBlock.type)}:${Number(afterBlock.metadata == null ? 0 : afterBlock.metadata)}` : 'none';
            const reason = bounded && bounded.ok ? 'ok' : ((bounded && bounded.reason) || 'fail');
            answer = `!dig ${beforeInfo}->${afterInfo}: ${reason}`;
            log(`!dig: ${beforeInfo}->${afterInfo} result=${reason}`);
          }
        }
      }
    }
    else if (cmd.startsWith('!slot ')) {
      const raw = Number((cmd.match(/!slot\s+(-?\d+)/) || [])[1]);
      // Never pass >=9 to setQuickBarSlot (mineflayer asserts 0..8): hotbar
      // window slots 36-44 map to index 0-8, and 0-8 is a direct index.
      const index = skillInventory.quickBarIndex(raw);
      if (index == null) {
        answer = `Слот ${Number.isFinite(raw) ? raw : '?'} отклонён: укажи hotbar 36-44 или индекс 0-8.`;
      } else {
        bot.setQuickBarSlot(index);
        answer = `выбран слот ${index}${index !== raw ? ` (hotbar ${raw})` : ''}, heldItem=${bot.heldItem ? bot.heldItem.type : 'null'}`;
      }
      log(`slot: ${answer}`);
    }
    else if (cmd === '!airquiet') {
      bot.client.write(0x0f, {
        x: -1, y: 255, z: -1, direction: -1,
        heldItem: { id: -1 }, cursorX: 0, cursorY: 0, cursorZ: 0,
      });
      answer = '';
      log('airquiet: отправлен 0x0F без ответа в чат');
    }
    else if (cmd === '!airnull') {
      bot.client.write(0x0f, {
        x: -1, y: 255, z: -1, direction: -1,
        heldItem: { id: -1 }, cursorX: 0, cursorY: 0, cursorZ: 0,
      });
      answer = 'отправлен 0x0F (use item in air, empty hand) через client.write';
      log(`airnull: ${answer}`);
    }
    else if (cmd === '!air') {
      const held = { id: 350, itemCount: 1, itemDamage: 0, nbtData: Buffer.alloc(0) };
      bot.client.write(0x0f, {
        x: -1, y: 255, z: -1, direction: -1,
        heldItem: held, cursorX: 0, cursorY: 0, cursorZ: 0,
      });
      answer = 'отправлен 0x0F (use item in air, id=350) через client.write';
      log(`air: ${answer}`);
    }
    else if (cmd.startsWith('!clickraw ')) {
      const nums = cmd.match(/-?\d+/g);
      if (!nums || nums.length < 3) { answer = 'Формат: !clickraw x y z'; }
      else {
        const [x, y, z] = nums.map(Number);
        const dir = nums.length > 3 ? nums[3] : 2;
        bot.client.write(0x0f, {
          x, y, z, direction: dir,
          heldItem: { id: -1 }, cursorX: 0, cursorY: 0, cursorZ: 0,
        });
        const onRawWindow = (window) => {
          if (!window || window.id === 0) return;
          bot.removeListener('windowOpen', onRawWindow);
          const dump = [
            `Контейнер (clickraw), ${new Date().toISOString()}, windowId=${window.id}`,
            ...window.slots.map((it, idx) => {
              const id = it ? (it.type != null ? it.type : it.id) : -1;
              return id == null || id === -1
                ? `слот ${idx}: пусто`
                : `слот ${idx}: id=${id} x${(it.count != null ? it.count : it.itemCount)} — ` +
                  `${itemName(id, it.metadata != null ? it.metadata : it.itemDamage)}`;
            }),
          ];
          try { fs.writeFileSync(path.join(__dirname, 'bot-container.txt'), dump.join('\n'), 'utf8'); } catch (_) {}
          log(`clickraw: дамп контейнера записан`);
        };
        bot.on('windowOpen', onRawWindow);
        setTimeout(() => bot.removeListener('windowOpen', onRawWindow), 8000);
        answer = `ПКМ #${x},${y},${z} dir=${dir} через client.write`;
        log(`clickraw: ${answer}`);
      }
    }
    else if (cmd.startsWith('!click ')) {
      const nums = cmd.match(/-?\d+/g);
      if (!nums || nums.length < 3) { answer = 'Формат: !click x y z'; }
      else {
        const b = bot.blockAt(new Vec3(Number(nums[0]), Number(nums[1]), Number(nums[2])));
        if (!b) { answer = 'блок не загружен'; }
        else {
          bot.activateBlock(b);
          answer = `ПКМ по #${b.type} (${blockName(b.type)}) в ${b.position}, heldItem=${bot.heldItem ? bot.heldItem.type : 'null'}`;
          log(`click: ${answer}`);
        }
      }
    }
    else if (cmd === '!inv' || cmd.startsWith('!inv ')) {
      if (/!inv\s+held/.test(cmd)) {
        answer = `quickBarSlot=${bot.quickBarSlot}, heldItem=${bot.heldItem ? `#${bot.heldItem.type} x${bot.heldItem.count}` : 'null'}, slots=${bot.inventory.items().map((i) => `${i.slot}:#${i.type}x${i.count}`).join(' ')}`;
        log(`held diag: ${answer}`);
      } else {
        const list = bot.inventory.items()
          .map((i) => `${itemName(i.type, i.metadata)} ×${i.count}`).join(', ');
        answer = list || 'Инвентарь пуст';
      }
    }
    else if (cmd === '!invdump' || cmd === '!инв' || cmd.startsWith('!invdump ')) {
      // Не спамим чат — пишем полный дамп в файл рядом с ботом.
      const items = bot.inventory.items();
      const lines = [
        `Инвентарь BTWBot, ${new Date().toISOString()}`,
        `quickBarSlot=${bot.quickBarSlot}, heldItem=${bot.heldItem ? `#${bot.heldItem.type} x${bot.heldItem.count}` : 'null'}`,
        `стаков: ${items.length}`,
        '',
        ...items.map((it, idx) => `#${idx + 1} слот ${it.slot}: id=${it.type} x${it.count} — ` +
          `${itemName(it.type, it.metadata)}${isFood(it) ? ' [ЕДА]' : ''}`),
      ];
      try {
        fs.writeFileSync(path.join(__dirname, 'bot-inventory.txt'), lines.join('\n'), 'utf8');
        fs.writeFileSync(path.join(__dirname, 'bot-inventory.json'), JSON.stringify({
          time: Date.now(),
          quickBarSlot: bot.quickBarSlot,
          heldItem: bot.heldItem ? { id: bot.heldItem.type, count: bot.heldItem.count } : null,
          items: items.map((it) => ({
            slot: it.slot, id: it.type, count: it.count,
            name: itemName(it.type, it.metadata), food: isFood(it),
          })),
        }, null, 1), 'utf8');
      } catch (err) {
        log(`invdump: ошибка записи файла: ${err.message}`);
      }
      log(`invdump: ${items.map((i) => `${i.slot}:#${i.type}x${i.count}`).join(' ')}`);
      answer = ''; // в чат ничего не пишем
    }
    else if (cmd === '!help' || cmd === '!commands' || cmd === '!?' ||
             /^!help\s+\d+$/.test(cmd)) {
      // Дубли приходят из bot.on('chat'), bot.on('message') и файлового канала.
      // Общий guard на 2 с: !help + !help 1 больше не дают 13 пакетов 0x03.
      if (now - lastHelpAt < 2000) return;
      lastHelpAt = now;
      const requested = Number((cmd.match(/\d+/) || [])[0] || 1);
      const page = skillHelp.helpPage(requested).data.page;
      answer = page === 1 ? HELP : skillHelp.formatHelpPage(page);
      log(`help: показана страница ${page}`);
    }
    else if (cmd === '!start') {
      // A second !start must never invalidate an active run: invalidateLife()
      // bumps lifeEpoch and aborts the live hold with stale_life. Reject honestly.
      if (bootstrapActive) {
        answer = 'BOOTSTRAP: не завершён — bootstrap_busy: уже выполняется. Живая проверка в мире не выполнена.';
        log(`${username}: ${cmd} → ${answer}`);
        bot.chat(answer);
        return;
      }
      // Full fresh-life bootstrap. Cancel any older async run, clear every
      // resource/container/tree cache, then start verified no-bare-hand stage 1.
      manualUntil = Date.now() + 60000;
      invalidateLife('start');
      if (typeof stopAuto === 'function') stopAuto();
      try { if (bot.navigate && typeof bot.navigate.stop === 'function') bot.navigate.stop(); } catch (_) {}
      clearResourceCaches('start');

      // !start enables survival + forage infrastructure but does not erase
      // persistent home/safePoint/home.json or verified safety/container IDs.
      survival = true; state.survival = true;
      forage = true; state.forageEnabled = true;
      autoLoot = false;
      foragePhase = 'off'; state.foragePhase = 'off';

      const startedEpoch = lifeEpoch;
      const started = await runBootstrapOnce('command', {
        stopAuto: false,
        resetCaches: false,
        trigger: username,
        lifeEpoch: startedEpoch,
        allowBareHandLog: false, // no bare-hand #17
        requirePrimitive: true,  // verified log tool required
        logToolRequired: true,   // verified AxeItem required
      });
      if (startedEpoch === lifeEpoch) {
        foragePhase = started.ok ? (forage ? 'ready' : 'off') : 'off'; // output/telemetry; scheduler accepts off
        state.foragePhase = foragePhase;
        autoLoot = started.ok && started.data && started.data.autoloot === true;
      }
      answer = formatBootstrapAnswer(started);
    }
    else if (cmd === '!craftstick' || cmd === '!craftpointedstick') {
      // Кол (#22565) из древка (#280) в 2x2: реальный крафт + экипировка в хотбар.
      const shafts = countItem(280);
      const commandEpoch = lifeEpoch;
      const crafted = await skillBootstrap.craftPointedStick(bot, {
        lifeEpoch: commandEpoch,
        getLifeEpoch: () => lifeEpoch,
        log,
        skillDeps: { log },
      });
      if (commandEpoch !== lifeEpoch) {
        answer = 'Крафт кола отменён: жизнь сменилась, команду нужно повторить.';
      } else if (crafted.ok) {
        answer = crafted.data && crafted.data.alreadyHave
          ? 'Кол уже есть в инвентаре.'
          : 'Кол скрафтен (#22565) и экипирован.';
      } else if (crafted.reason === 'stale_life') {
        answer = 'Крафт кола отменён: жизнь сменилась, команду нужно повторить.';
      } else {
        answer = `Крафт кола не выполнен: ${crafted.reason || 'unknown'}`;
      }
      log(`craftstick: shafts=${shafts} ok=${crafted.ok} reason=${crafted.reason || '-'}`);
    }
    else if (cmd === '!craftstone' || cmd === '!craftpointedstone') {
      // Резец (#22567) из камня (#22566): тот же проверенный 2x2/ручной паттерн.
      const stones = countItem(22566);
      const commandEpoch = lifeEpoch;
      const crafted = await skillBootstrap.craftPointedStone(bot, {
        lifeEpoch: commandEpoch,
        getLifeEpoch: () => lifeEpoch,
        log,
        skillDeps: { log },
      });
      if (commandEpoch !== lifeEpoch) {
        answer = 'Крафт резца отменён: жизнь сменилась, команду нужно повторить.';
      } else if (crafted.ok) {
        answer = crafted.data && crafted.data.alreadyHave
          ? 'Резец уже есть в инвентаре.'
          : 'Резец скрафчен (#22567) и экипирован.';
      } else if (crafted.reason === 'stale_life') {
        answer = 'Крафт резца отменён: жизнь сменилась, команду нужно повторить.';
      } else if (crafted.reason === 'no_source') {
        answer = 'Нет камня (#22566) в инвентаре — крафт резца не начат.';
      } else {
        answer = `Крафт резца не выполнен: ${crafted.reason || 'unknown'}`;
      }
      log(`craftstone: stones=${stones} ok=${crafted.ok} reason=${crafted.reason || '-'}`);
    }
    else if (cmd === '!campfire') {
      // Проверка материалов: 4 шaft (ID 280) для крафта костра
      const hasShafts = countItem(280) >= 4;
      if (hasShafts) {
        const result = await skillBootstrap.craftShapelessMixed2x2(bot, {
          resultId: 1013, // unlit campfire
          ingredients: [{ id: 280, count: 4 }],
        });
        if (result.ok) {
          bot.chat('Костер скрафтан и помещен в слот 0');
        } else {
          bot.chat('Крафт отменен: ' + result.reason);
        }
      } else {
        bot.chat('⚠️ Нужно 4 палки (шaft, ID 280) для костра. ' +
                 'Положите их в инвентарь или введите !shafts');
      }
      return;
    }
    else if (cmd === '!getshaft') {
      // Древко (#280): сначала лут с земли, иначе рубим ближайший ствол.
      const currentShafts = countItem(280);
      if (currentShafts >= 4) {
        answer = `У бота уже ${currentShafts} древка (#280) — достаточно для начала работы.`;
      } else {
        try {
          await forage.collectLootOnce(bot, 8, { key: 'getshaft' });
          let total = countItem(280);
          if (total > currentShafts) {
            answer = `Подобрано ${total - currentShafts} древко (#280): всего ${total}.`;
          } else {
            const foundLog = skillBlocks.findNearestBlock(bot, [17], 16, { dyMin: -4, dyMax: 6 });
            if (!foundLog.ok) {
              answer = 'Не удалось добыть древко: ни лута на земле, ни стволов дерева рядом.';
            } else {
              const dug = await skillBlocks.digBlockFull(bot, foundLog.data.point, { digTimeoutMs: 15000 });
              if (dug.ok) await forage.collectLootOnce(bot, 8, { key: 'getshaft_after_chop' });
              total = countItem(280);
              const gained = total - currentShafts;
              answer = gained > 0
                ? `Добыто и подобрано ${gained} древко (#280): всего ${total}.`
                : `Ствол найден, но древко не выпало${dug.ok ? '' : ': ' + dug.reason}.`;
            }
          }
        } catch (err) {
          answer = `Ошибка при добыче древка: ${err.message || err}`;
        }
      }
      log(`getshaft: shafts=${countItem(280)}`);
    }
    else if (cmd === '!knit') {
      log(`${username}: !knit`);
      bot.chat('Пробую вязать.');
      doKnit().catch((err) => log(`вязание: ${err.message}`));
      return;
    } else answer = `Не знаю команду ${cmd}. Напиши !help — покажу список.`;

    log(`${username}: ${cmd} → ${answer}`);
    if (answer) bot.chat(answer);
  };

  // Bootstrap auto activation AFTER inventory settled; existing respawn/0x09/0xcd
  // handlers untouched. Every life boundary invalidates old async runs, clears
  // resource caches, and only THEN schedules bootstrap. Persistent home is kept.
  const resetAndScheduleBootstrap = (reason) => {
    invalidateLife(reason);
    scheduleBootstrapAuto(reason);
  };
  bot.on('spawn', () => resetAndScheduleBootstrap('spawn'));
  bot.on('respawn', () => resetAndScheduleBootstrap('respawn'));
  bot.on('end', () => {
    lifeEpoch++; // cancel stale async work; do not touch persistent home
    if (bootstrapAutoTimer) clearTimeout(bootstrapAutoTimer);
    bootstrapAutoTimer = null;
    bootstrapActive = false;
    bootstrapRunToken = null;
    try { if (bot.navigate && bot.navigate.stop) bot.navigate.stop(); } catch (_) {}
    try { if (bot.clearControlStates) bot.clearControlStates(); } catch (_) {}
  });

  bot.on('chat', onCommand);
  bot.on('message', (json) => {
    if (process.env.BOT_DEBUG_CHAT === '1') {
      log(`RAW CHAT: ${JSON.stringify(json).slice(0, 400)}`);
    }
    if (!json || typeof json !== 'object') return;
    let name = null;
    let text = '';
    if (json.translate && Array.isArray(json.using) && json.using.length > 1) {
      name = String(json.using[0]).replace(/§./g, '');
      text = String(json.using[1]);
    } else if (typeof json.text === 'string') {
      const m = json.text.match(/^<([^>]+)>\s*(.*)$/);
      if (m) { name = m[1]; text = m[2]; } else text = json.text;
    }
    if (text.trim().startsWith('!')) onCommand(name || 'bob', text);
  });

  // Запасный канал: читаем команды прямо из лога интегрированного сервера.
  // Пакеты чата иногда не доходят, когда мир стоит на паузе, а лог пишется всегда.
  let cmdLogFile = null;
  let cmdLogPos = 0;
  logCommandTimer = setInterval(() => {
    // Резервный канал из output-server.log по умолчанию выключен: он
    // дублирует команды, уже пришедшие через bot.on('chat').
    if (process.env.BOT_LOG_COMMAND_CHANNEL !== '1') return;
    if (!LOG_DIR || !bot || !bot.entity) return;
    try {
      const names = fs.readdirSync(LOG_DIR)
        .filter((n) => /^output-server\.log(\.\d+)?$/.test(n));
      if (!names.length) return;
      names.sort((a, b) => fs.statSync(path.join(LOG_DIR, b)).mtimeMs -
        fs.statSync(path.join(LOG_DIR, a)).mtimeMs);
      const file = path.join(LOG_DIR, names[0]);
      const size = fs.statSync(file).size;
      if (file !== cmdLogFile) {
        cmdLogFile = file;
        cmdLogPos = size; // не разбираем старые команды из прошлых сессий
        return;
      }
      if (size < cmdLogPos) cmdLogPos = 0;
      if (size === cmdLogPos) return;
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(size - cmdLogPos);
      fs.readSync(fd, buf, 0, buf.length, cmdLogPos);
      fs.closeSync(fd);
      cmdLogPos = size;
      // output-server.log пишется в windows-1251; UTF-8 даёт «!??????»
      // и бот отвечает «Не знаю команду». Читаем правильной кодировкой
      // и игнорируем собственные сообщения бота/испорченные строки.
      const text = new TextDecoder('windows-1251').decode(buf);
      text.split(/\r?\n/).forEach((line) => {
        const m = line.match(/<([^>]+)>\s*(![^\s].*?)\s*$/);
        if (!m) return;
        if (m[1] === bot.username || /\?{2,}|\uFFFD/.test(m[2])) return;
        onCommand(m[1], m[2]);
      });
    } catch (_) {}
  }, 1000);
  if (logCommandTimer.unref) logCommandTimer.unref();

  // Полнолуние по полному worldTime; предупреждаем утром того же дня.
  const moonOffset = process.env.BOT_MOON_OFFSET != null
    && Number.isFinite(Number(process.env.BOT_MOON_OFFSET))
    ? Number(process.env.BOT_MOON_OFFSET) : moon.DEFAULT_OFFSET;
  let fullMoonWarnedDay = -1;
  moonTimer = setInterval(() => {
    if (!bot || !bot.time || bot.time.day == null) return;
    const t = bot.time.day;
    if (t >= 6000) return; // только начало дня
    const src = moon.resolveDayIndex(bot.time.age); if (!src) return;
    const st = moon.moonStatus(src.dayIndex, moonOffset); if (!st.fullMoon) return;
    if (fullMoonWarnedDay === st.dayIndex) return;
    fullMoonWarnedDay = st.dayIndex;
    bot.chat('Сегодня вечером будет полнолуние — хорошая ночь для рыбалки!');
    log('предупреждение: сегодня полнолуние');
  }, 30000);
  if (moonTimer.unref) moonTimer.unref();

  bot.on('connect', () => log('TCP-соединение установлено.'));
  bot.on('login', () => {
    log('Авторизация на сервере прошла.');
    // Реальный клиент BTW CE шлёт ровно «vanilla» (проверено MITM-дампом).
    // Признак BTW передаётся не брендом, а байтом difficulty в пакете 0xCC (см. ниже).
    try {
      // byteArray16 сам пишет длину — добавлять её вручную нельзя
      // (иначе получается «0009 0007vanilla» вместо «0007 vanilla»).
      const data = Buffer.from(process.env.BOT_BRAND || 'vanilla', 'utf8');
      bot._client.write(0xfa, { channel: 'MC|Brand', data });
      log(`BTW handshake: MC|Brand = ${data.toString('utf8')}`);
    } catch (err) {
      log(`MC|Brand error: ${err.message}`);
    }
  });
  const keepLevelLook = () => {
    if (bot && bot.entity) bot.look(bot.entity.yaw, 0, true);
  };

  let chunkCount = 0;
  let spawnDiagDone = false;
  let badWorldSince = 0;
  let noChunkWarned = false;
  // Мусорный 0x09 отсекается sane() в client-patched.js; проверяем здесь ещё раз,
  // чтобы фальшивый respawn не обнулял счётчик и диагностику.
  const isValidRespawn = (p) => !!p
    && (p.dimension === -1 || p.dimension === 0 || p.dimension === 1)
    && (p.worldHeight === 256 || p.worldHeight === 128)
    && typeof p.levelType === 'string' && p.levelType.length >= 1 && p.levelType.length <= 20;
  bot.client.on(0x09, (packet) => {
    if (!isValidRespawn(packet)) return;
    chunkCount = 0;
    badWorldSince = 0;
    noChunkWarned = false;
    state.noChunkMs = 0;
  });
  bot.on('chunkColumnLoad', (corner) => {
    chunkCount++;
    if (chunkCount <= 3) log(`чанк загружен: ${corner.x},${corner.z} (всего ${chunkCount})`);
  });

  const blockInfo = (p) => {
    const b = bot.blockAt(p);
    if (!b) return 'null';
    return `${b.type} (${b.name || '?'}, ${b.boundingBox})`;
  };

  bot.on('spawn', () => {
    const p = bot.entity.position;
    // mineflayer 1.0.0 ставит height=0, если сервер не прислал 0x0D,
    // и тогда stance == y — сервер кикает «Illegal stance».
    if (!bot.entity.height || bot.entity.height <= 0) bot.entity.height = 1.62;
    log(`Заспавнился на ${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}.`);
    // Старые режимы добычи крутили камеру к блокам; держим взгляд горизонтально.
    keepLevelLook();
    if (spawnDiagDone) return;
    spawnDiagDone = true;
    setTimeout(() => {
      if (!bot.entity) return;
      const q = bot.entity.position;
      log(`блоки после спавна (чанков ${chunkCount}): под ногами ${blockInfo(new Vec3(Math.floor(q.x), Math.floor(q.y) - 1, Math.floor(q.z)))}, в ногах ${blockInfo(new Vec3(Math.floor(q.x), Math.floor(q.y), Math.floor(q.z)))}`);
    }, 3000);
  });

  if (!lookTimer) {
    lookTimer = setInterval(keepLevelLook, 10000);
    if (lookTimer.unref) lookTimer.unref();
  }

  // Если из-за расхождения потока чанки очистились, бот падает в пустоту и
  // «зависает». Не лечим это локально, а спокойно переподключаемся — сервер
  // хранит последнюю нормальную позицию.
  recoveryTimer = setInterval(() => {
    if (!bot || !bot.entity || !bot.entity.position) return;
    const p = bot.entity.position;
    const noChunk = !bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)));
    const outOfWorld = p.y < -50 || p.y > 500;
    if (outOfWorld) {
      state.noChunkMs = 0;
      noChunkWarned = false;
      if (!badWorldSince) badWorldSince = Date.now();
      if (Date.now() - badWorldSince > 6000) {
        log('позиция вне мира — переподключаюсь');
        try { bot.end(); } catch (_) {}
      }
    } else if (noChunk) {
      // Рассинхронизация потока BTW: чанки «пустые», но соединение живо.
      // Раньше здесь был bot.end() через 6 сек — это давало бесконечный цикл
      // «подключился → чанков нет → отключился». Просто ждём восстановления потока.
      if (!badWorldSince) badWorldSince = Date.now();
      const stuckMs = Date.now() - badWorldSince;
      state.noChunkMs = stuckMs; // видно в bot-heartbeat.json
      if (stuckMs > 10000 && !noChunkWarned) {
        noChunkWarned = true;
        log(`чанки не загружены >10 с (расхождение потока, чанков ${chunkCount}) — под ногами #?`);
      }
      if (stuckMs > 30000) {
        log('чанки не загружены (расхождение потока) — остаюсь в игре');
        badWorldSince = Date.now();
        noChunkWarned = false;
      }
    } else {
      badWorldSince = 0;
      noChunkWarned = false;
      state.noChunkMs = 0;
    }
  }, 2000);
  if (recoveryTimer.unref) recoveryTimer.unref();

  // Контроль состояния: здоровье, сытость, позиция, мобы рядом и время суток.
  const distXZ = (a, b) => Math.sqrt((a.x - b.x) ** 2 + (a.z - b.z) ** 2);
  let lastStatusLog = 0;
  const lastWarn = { health: 0, food: 0, far: 0, eat: 0, forage: 0, forageDiag: 0,
    threat: 0, pathFound: 0 };
  let lastThreatReason = null; // стабильный КЛЮЧ причины, без меняющейся дистанции
  let lastHurtAt = 0;
  let hurtEventAt = 0;
  let hurtEventSeen = 0;
  let lastSwingLogAt = 0;
  let lastHealthSeen = null;
  let survivalEvacUntil = 0;
  // Эвакуация идемпотентна: пока причина та же, не останавливаем навигацию
  // и не шлём повторные сообщения/задачи каждые 400 мс.
  let evacActive = false;
  let evacReason = null;
  let evacClearSince = 0;
  let evacTooFarUntil = 0; // cooldown: укрытие дальше maxDist — не рвать навигацию
  let evacTooFarLogAt = 0; // не спамить «shelter too far» чаще раза в 5 с
  let farSafeWarnedDay = null;
  let deadSince = 0;
  let respawnRetries = 0;
  let lastRespawnTry = 0;

  // Контекст EVENT-строк телеметрии: последние 10 действий (ring buffer),
  // координаты, HP/еда/насыщение, время суток, мобы в 15 бл., режим, safePoint.
  // Вызывается только из редких обработчиков (death/kicked/error/end).
  const telemetryContext = (extra) => {
    const snap = telemetry.snapshot(bot) || {};
    const goal = autoGoal;
    return Object.assign({
      position: snap.position || state.position,
      health: snap.health != null ? snap.health : state.health,
      food: snap.food != null ? snap.food : state.food,
      saturation: snap.saturation != null ? snap.saturation : state.saturation,
      timeOfDay: snap.timeOfDay != null
        ? snap.timeOfDay : (bot && bot.time ? bot.time.day : null),
      night: snap.night != null ? snap.night : state.night,
      threats: snap.threats || [],
      mode: state.mode,
      survivalEnabled: !!survival,
      survivalState: state.survivalState,
      foragePhase: state.foragePhase,
      safePoint: state.safePoint,
      autoGoal: goal ? { key: goal.key, point: pointCtx(goal.point), until: goal.until } : null,
      recentActions: telemetry.recent(10),
    }, extra || {});
  };

  bot.on('death', () => {
    telemetry.record('death', telemetryContext({ respawnRetries }));
    log('умер — отправляю запрос на возрождение');
    deadSince = Date.now();
    respawnRetries = 0;
  });
  // Registered after telemetry so death telemetry sees the old life; caches
  // are invalidated immediately afterwards, then bootstrap is scheduled.
  bot.on('death', () => resetAndScheduleBootstrap('death'));

  const fleeFrom = (mob) => {
    const p = bot.entity.position;
    const dx = p.x - mob.x;
    const dz = p.z - mob.z;
    const len = Math.sqrt(dx * dx + dz * dz) || 1;
    const point = new Vec3(
      Math.floor(p.x + dx / len * 8),
      Math.floor(p.y),
      Math.floor(p.z + dz / len * 8),
    );
    startAuto('flee', point, 8000, `Убегаю от ${mob.mobType}`);
  };

  monitorTimer = setInterval(() => {
    if (!bot || !bot.entity || !bot.entity.position) return;
    try { trails.scanBot(bot); } catch (_) {}
    const p = bot.entity.position;
    state.health = bot.health == null ? null : bot.health;
    state.food = bot.food == null ? null : bot.food;
    state.saturation = bot.foodSaturation == null ? null : bot.foodSaturation;
    state.position = { x: p.x, y: p.y, z: p.z };

    // Возрождение: health.js уже шлёт 0xcd, но на старом стеке пакет иногда
    // теряется. Повторяем запрос и в крайнем случае переподключаемся.
    if (state.health != null && state.health <= 0) {
      if (!deadSince) deadSince = Date.now();
      const deadMs = Date.now() - deadSince;
      if (respawnRetries < 3 && deadMs - lastRespawnTry > 1500) {
        lastRespawnTry = deadMs;
        respawnRetries++;
        try {
          bot.client.write(0xcd, { payload: 1 });
          log(`запрос на возрождение #${respawnRetries}`);
        } catch (err) {
          log(`не смог отправить возрождение: ${err.message}`);
        }
      }
      if (deadMs > 12000) {
        log('сервер не воскресил бота за 12 секунд — переподключаюсь');
        try { bot.end(); } catch (_) {}
      }
      return;
    }
    if (deadSince) {
      log(`воскрес с HP ${state.health}/20`);
      deadSince = 0;
      respawnRetries = 0;
    }

    const t = bot.time && bot.time.day;
    state.night = t != null && (t >= SHELTER_DUSK || t < SHELTER_DAWN);
    writeHeartbeat(); // живое состояние, а не снимок на момент запуска

    // Сканирование угроз вынесено в skills/survival.js; счётчик сближения
    // жителя здесь НЕ обновляем — его ведёт только survivalTimer.
    const threatScan = skillSurvival.scanThreats(bot, Object.assign({}, mobDeps(), {
      center: p, radius: Math.max(DANGER_RADIUS, skillNavThreat.THREAT_RADIUS),
      dy: 10, trackApproach: false,
    }));
    // Патч 34: цена ребра A* читает bot.navigate.threatPoints. Обновляем один
    // раз за тик из уже посчитанного scanThreats (угрозы там от isHostileMob);
    // когда угроз нет — пустой массив, старые точки не остаются.
    if (bot.navigate) {
      bot.navigate.threatPoints = threatScan.ok
        ? threatScan.data.entities
          .map((t) => bot.entities[t.id] && bot.entities[t.id].position)
          .filter(Boolean)
          .map((pos) => new Vec3(pos.x, pos.y, pos.z))
        : [];
    }
    let nearest = null;
    let nearestDist = Infinity;
    if (threatScan.ok) {
      state.threats = threatScan.data.threats;
      state.threat = threatScan.data.nearest;
      nearest = threatScan.data.nearest;
      if (threatScan.data.nearestDist != null) nearestDist = threatScan.data.nearestDist;
    } else {
      state.threats = 0;
      state.threat = null;
    }

    if (Date.now() - lastStatusLog >= 30000) {
      lastStatusLog = Date.now();
      const mobText = nearest
        ? `${nearest.mobType} в ${nearestDist.toFixed(1)} бл.`
        : 'нет';
      log(`состояние: HP ${state.health == null ? '?' : state.health}/20, ` +
        `сытость ${state.food == null ? '?' : state.food}/${state.food != null && state.food > 20 ? 60 : 20}, ` +
        `насыщение ${state.saturation == null ? '?' : Number(state.saturation).toFixed(1)}, ` +
        `позиция ${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}, ` +
        `${state.night ? 'ночь' : 'день'}, мобы: ${mobText}, режим ${state.mode}`);
    }

    // Watchdog закрытия: проход мог закончиться в проёме (dist=1.2) или
    // навигация дала ложный arrived — дверь обязана закрыться в 2-с цикле.
    if (skillDoorClose.shouldRunWatchdog({
      getPending: () => doorClosePending,
      isTransitActive: () => doorTransitActive,
      currentWindow: bot.currentWindow,
    })) {
      Promise.resolve(closeDoorWhenClear('watchdog')).then((r) => {
        if (!r.ok) log(`дверь: watchdog — ${r.reason}`);
      }).catch((err) => {
        log(`дверь: watchdog прерван: ${err && err.message}`);
      });
    }

    if (state.health != null && state.health <= 6 && Date.now() - lastWarn.health > 60000) {
      lastWarn.health = Date.now();
      bot.chat('Здоровье низкое — ухожу в убежище, если оно задано.');
    }
    if (state.food != null && state.food <= 4 && Date.now() - lastWarn.food > 60000) {
      lastWarn.food = Date.now();
      bot.chat('Я голоден — пора поесть.');
    }

    // В BTW шкала сытости расширена (до ~60), поэтому порог 20 слишком низкий.
    // Авто-поедание выключено по умолчанию; BOT_AUTO_EAT=1 включает его.
    const eatThreshold = Number(process.env.BOT_EAT_FOOD || 45);

    if (AUTO_EAT && state.food != null && state.food <= eatThreshold) {
      const eatCooldownOk = Date.now() - lastWarn.eat > 10000;
      const notEating = !eating;
      const win = bot.currentWindow;
      const winOk = (!win || win.id === 0);
      if (eatCooldownOk && notEating && winOk) {
        const food = bot.inventory.items().find(isSafeFood);
        if (food) {
          lastWarn.eat = Date.now();
          log(`авто-поедание: сытость ${state.food}, ем ${itemName(food.type)} из слота ${food.slot}`);
          eatFood((err, eaten) => {
            if (err) {
              log(`авто-поедание не удалось: ${err.message}`);
            } else {
              log(`авто-поедание: съел ${itemName(eaten.type)} x${eaten.count}, сытость была ${state.food}`);
              bot.chat(`Съел ${itemName(eaten.type)} — сытость была ${state.food}.`);
            }
          });
        } else {
          if (Date.now() >= melonNextAt && !doorTransitActive) {
            melonNextAt = Date.now() + 8000;
            log(`авто-поедание: еды нет, пробую арбузный заход (сытость ${state.food})`);
            feedOrForageMelon();
          }
        }
      }
    }

    if (Date.now() < manualUntil) return;

    // Пока идёт эвакуация, маршрут ведёт survivalTimer (shelter). Monitor
    // продолжает вести статус/heartbeat, но не должен перепланировать выход
    // на огород/лут и сбивать state.mode='flee'.
    if (evacActive) return;

    if (nearest) {
      if (state.mode !== 'flee') {
        log(`угроза: ${nearest.mobType} в ${nearestDist.toFixed(1)} блоках — убегаю`);
      }
      state.mode = 'flee';
      if (safePoint && distXZ(p, safePoint) <= SHELTER_MAX_DIST) {
        startAuto('flee', safePoint, 30000, 'Убегаю в убежище');
      } else {
        fleeFrom(nearest);
      }
      return;
    }

    if (state.night && safePoint) {
      const d = distXZ(p, safePoint);
      // Если укрытие далеко — находим временное укрытие на ночь ближе к боту,
      // а затем по утрам возвращаемся к настоящему home.json.
      if (d > SHELTER_MAX_DIST) {
        // Генерация временной точки безопасности: отходим от текущей позиции
        // на SHELTER_MAX_DIST в сторону дома (но не до конца, чтобы был запас).
        let tempX = p.x;
        let tempZ = p.z;
        if (safePoint) {
          const dx = safePoint.x - p.x;
          const dz = safePoint.z - p.z;
          const dist = Math.sqrt(dx * dx + dz * dz);
          if (dist > 0) {
            // Ставим точку на расстоянии SHELTER_MAX_DIST в сторону дома
            const step = SHELTER_MAX_DIST / dist;
            tempX = p.x + dx * step;
            tempZ = p.z + dz * step;
          }
        } else {
          // Если safePoint нет — просто отходим от текущей позиции
          tempX = p.x + SHELTER_MAX_DIST;
          tempZ = p.z;
        }
        const tempSafePoint = new Vec3(Math.floor(tempX), 64, Math.floor(tempZ));
        const tempDist = distXZ(p, tempSafePoint);
        // Гарантируем, что tempDist <= SHELTER_MAX_DIST (с небольшим запасом)
        if (tempDist > SHELTER_MAX_DIST + 10) {
          // Фallback: просто ставим точку на западе от бота
          tempSafePoint.x = p.x - SHELTER_MAX_DIST;
          tempSafePoint.z = p.z;
        }
        // Навигация во временное укрытие
        state.mode = 'shelter_temp';
        state.tempSafePoint = tempSafePoint; // запомним для рассвета
        state.tempHomeKey = bot.time && bot.time.age != null ? Math.floor(bot.time.age / 24000) : '?';
        if (tempDist > 2.5) startAuto('shelter', tempSafePoint, 180000, 'Ночь — иду во временное укрытие');
        return;
      }
      state.mode = 'shelter';
      if (d > 2.5) startAuto('shelter', safePoint, 180000, 'Ночь — иду в убежище');
      return;
    }

    // Если ночью бот был во временном укрытии — рассвет: возвращаемся к настоящему home.json
    if (state.mode === 'shelter_temp' && safePoint) {
      const isDay = bot.time == null || !(bot.time.day != null && (bot.time.day >= SHELTER_DUSK || bot.time.day < SHELTER_DAWN));
      if (isDay) {
        log('Утро: выходим из временного укрытия и идем к настоящему дому');
        state.mode = 'shelter';
        state.tempSafePoint = null;
        state.tempHomeKey = null;
        // Возвращаемся к настоящему safePoint (home.json)
        const d2 = distXZ(p, safePoint);
        if (d2 > SHELTER_MAX_DIST) {
          // Ещё далековато — но теперь можно идти полным ходом, подстраховка есть
          startAuto('shelter', safePoint, 300000, 'Утро — домой');
        } else if (d2 > 2.5) {
          startAuto('shelter', safePoint, 180000, 'Утро — иду в убежище');
        }
        return;
      }
    }

    // Proactive return before dusk (task B): during day, if dusk is near, go home early.
    // Avoid conflicts: manualUntil already checked above (returns earlier), door/water busy,
    // evac/survival evacuating, already returning to shelter/forage_return, already home.
    // Forage: if foragePhase is 'outside' and existing mustReturn logic will trigger soon
    // (FORAGE_RETURN_TICK / timeouts), we still allow proactive return to be safe (earlier is fine).
    if (!state.night && safePoint && bot && bot.entity && p && typeof p.x === 'number'
        && !doorTransitActive && !waterEscapeBusy
        && !evacActive && state.survivalState !== 'evacuating') {
      const dHomeNow = distXZ(p, safePoint);
      const alreadyReturningGoal = autoGoal && (autoGoal.key === 'shelter' || autoGoal.key === 'forage_return');
      if (!alreadyReturningGoal && dHomeNow > 2.5) {
        const tNow = bot.time && bot.time.day != null ? bot.time.day : null;
        const proactive = skillSurvival.shouldStartProactiveReturn({
          timeOfDay: tNow,
          duskTick: SHELTER_DUSK,
          dawnTick: SHELTER_DAWN,
          distToHome: dHomeNow,
          shelterMaxDist: SHELTER_MAX_DIST,
          alreadyAtShelter: dHomeNow <= 2.5,
          alreadyReturning: !!alreadyReturningGoal,
          evacActive: !!evacActive,
          survivalState: state.survivalState,
        });
        if (proactive.ok && proactive.data && proactive.data.start) {
          // If forage is actively going out/collecting outside, prefer existing forage return flow
          // when it's about to return anyway? But task says "can skip or be careful; describe choice in report."
          // Choice: if foragePhase === 'outside' and forage logic will set mustReturn soon by FORAGE_RETURN_TICK,
          // we skip proactive to avoid double-start conflicts; otherwise start proactive shelter return.
          const tickNowForForage = tNow;
          const forageWillReturnByTick = forage && foragePhase === 'outside' && tickNowForForage != null && tickNowForForage >= FORAGE_RETURN_TICK;
          if (forageWillReturnByTick) {
            // let existing forage return logic handle it
          } else {
            log(`proactive return: dusk in ~${Math.round(proactive.data.ticksToDusk)} ticks, eta~${Math.round(proactive.data.etaTicks)} ticks, dHome=${dHomeNow.toFixed(1)} -> start shelter`);
            startAuto('shelter', safePoint, 180000, 'Проактивный возврат до сумерек');
          }
        }
      }
    }

    // Этап 1: днём выйти из укрытия (открыть дверь), постоять снаружи,
    // вернуться до сумерек и закрыть дверь. Сбор лута будет следующим этапом.
    // Ушёл дальше радиуса обхода — возвращаемся домой, а не «забываем» режим.
    if (forage && safePoint && p && typeof p.x === 'number' && !state.night && foragePhase === 'outside' &&
        distXZ(p, safePoint) > FORAGE_RADIUS) {
      foragePhase = 'return';
      log('forage: вне радиуса обхода — возвращаюсь');
    }
    const forageAllowed = forage && safePoint && !state.night &&
      (!survival || state.canLeaveShelter) &&
      distXZ(p, safePoint) <= FORAGE_RADIUS + 8 &&
      (state.health == null || state.health > FORAGE_MIN_HP) &&
      (state.food == null || state.food > FORAGE_MIN_FOOD);
    if (forage && !forageAllowed && Date.now() - lastWarn.forage > 10000) {
      lastWarn.forage = Date.now();
      const dHomeLog = (p && typeof p.x === 'number' && safePoint && typeof safePoint.x === 'number') ? distXZ(p, safePoint).toFixed(1) : 'n/a';
      log(`forage: не выхожу — день=${!state.night} HP=${state.health} food=${state.food} ` +
        `дистанция=${dHomeLog} ` +
        `фаза=${foragePhase} последнийДень=${forageLastDay}`);
    }
    if (forageAllowed && Date.now() - lastWarn.forageDiag > 10000) {
      lastWarn.forageDiag = Date.now();
      const out = forageOutsidePoint();
      const dHomeLog2 = (p && typeof p.x === 'number' && safePoint && typeof safePoint.x === 'number') ? distXZ(p, safePoint).toFixed(1) : 'n/a';
      log(`forageDiag: фаза=${foragePhase} walking=${forageWalking} dHome=${dHomeLog2} ` +
        `outside=${out ? `${out.x},${out.y},${out.z}` : 'null'} door=${forageDoor ? 'есть' : 'нет'}`);
    }
    if (forageAllowed && foragePhase === 'outside' && forageOutsideSince === 0) {
      forageOutsideSince = Date.now();
      log('forage: таймер возврата запущен (уже снаружи)');
    }
    if (forageAllowed && p && typeof p.x === 'number' && safePoint && typeof safePoint.x === 'number') {
      const dHome = distXZ(p, safePoint);
      const tick = bot.time && bot.time.day != null ? bot.time.day : null;
      const mustReturn = (tick != null && tick >= FORAGE_RETURN_TICK) ||
        (forageOutsideSince > 0 && Date.now() - forageOutsideSince >= FORAGE_OUTSIDE_MS) ||
        (state.health != null && state.health <= FORAGE_MIN_HP) ||
        (state.food != null && state.food <= FORAGE_MIN_FOOD);

      if (mustReturn || foragePhase === 'return') {
        foragePhase = 'return';
        state.mode = 'return';
        state.foragePhase = 'return';
        if (dHome > 2.5) {
          if (!forageWalking && forageDoor && distXZ(p, forageDoor.position) <= 5) {
            walkToward(safePoint, 1600);
          } else {
            startAuto('forage_return', safePoint, 180000, 'Возвращаюсь в убежище до темна');
          }
        } else {
          if (forageDoorToggled) {
            toggleForageDoor(!forageDoorOpen);
            forageDoorToggled = false;
          }
          foragePhase = 'off';
          state.foragePhase = 'off';
          forageOutsideSince = 0;
          state.mode = 'idle';
          stopAuto();
        }
        return;
      }

      // Если режим включили, пока бот снаружи — сначала возвращаем его домой.
      if (foragePhase === 'off' && dHome > 2.5) foragePhase = 'return';

      // Один выход на игровой день: после возврата ждём следующего утра.
      const dayKey = bot.time && bot.time.age != null
        ? Math.floor(bot.time.age / 24000) : 0;
      if (foragePhase === 'off' && forageLastDay === dayKey) {
        state.mode = 'idle';
        state.foragePhase = 'off';
        return;
      }
      if (foragePhase === 'off') forageLastDay = dayKey;

      // Дверь ищется один раз и кэшируется возле укрытия. Сами её не трогаем —
      // walkToward взаимодействует с ней, только если проход реально заблокирован.
      if (!forageDoor) forageDoor = findDoorNear(safePoint, 5);

      // Пока идём через дверь — ничего не перепланируем.
      if (forageWalking) {
        state.mode = 'forage';
        state.foragePhase = 'leaving';
        return;
      }

      // Выход через дверь идёт единым контроллером: он сам открывает #1036
      // вплотную и не пускает A* внутрь закрытого проёма.
      if (foragePhase !== 'outside') {
        const outside = forageOutsidePoint();
        if (outside && dHome < 4.2) {
          const finish = () => {
            const exit = forageDoor ? makeForageExit(bot, forageDoor, safePoint) : null;
            if (!exit || !exit.isOutside(bot.entity.position)) {
              log(`forage: ещё в проёме (dHome=${distXZ(bot.entity.position, safePoint).toFixed(1)}), ` +
                'повторяю выход');
              foragePhase = 'leaving';
              return;
            }
            foragePhase = 'outside';
            state.foragePhase = 'outside';
            forageOutsideSince = Date.now();
            log('forage: вышел из укрытия, жду возврата');
          };
          bot.navigate.to(outside, { onArrived: finish });
          state.mode = 'forage';
          state.foragePhase = 'leaving';
          return;
        }
        foragePhase = 'outside';
        if (forageOutsideSince === 0) forageOutsideSince = Date.now();
      }
      state.mode = 'forage';
      state.foragePhase = 'outside';

      // Этап 2: обход окрестностей. Сначала идём к ближайшему дропу,
      // потом к случайным проходимым точкам в радиусе FORAGE_RADIUS.
      if (Date.now() >= forageNextAt || !autoGoal) {
        forageNextAt = Date.now() + 4000;
        const loot = lootNear(safePoint, FORAGE_RADIUS);
        let target = null;
        let key = 'forage_wander';
        let reason = 'Обхожу окрестности';
        if (loot) {
          const e = loot.entity.position;
          target = new Vec3(Math.floor(e.x), Math.floor(e.y), Math.floor(e.z));
          key = 'forage_loot';
          reason = `Иду за лутом (${loot.dist.toFixed(1)} бл.)`;
          forageTargetEntity = loot.entity.id;
        } else {
          forageTargetEntity = null;
          target = randomForagePoint();
        }
        if (target) startAuto(key, target, 25000, reason);
      }
      return;
    }
    state.foragePhase = foragePhase === 'return' ? 'return' : 'off';

    if (autoLoot && !state.night) {
      const loot = nearestLoot(24);
      if (loot) {
        state.mode = 'loot';
        const e = loot.entity.position;
        startAuto('loot', new Vec3(Math.floor(e.x), Math.floor(e.y), Math.floor(e.z)),
          15000, `Иду за лутом (${loot.dist.toFixed(1)} бл.)`);
        return;
      }
    }

    // Пока идёт эвакуация (mode='flee'), guard НЕ должен снимать задачу
    // startAuto('shelter') — иначе бот остаётся на месте без маршрута.
    if (!evacActive && (state.mode === 'flee' || state.mode === 'shelter' ||
        state.mode === 'loot' || state.mode === 'forage' || state.mode === 'return')) {
      stopAuto();
      log('угроза прошла, рассвело или лут собран — обычный режим');
    }
  }, 2000);
  if (monitorTimer.unref) monitorTimer.unref();

  // Survival Guard: работает каждые 400 мс поверх любых авто-задач.
  // Уступает только ручному управлению (manualUntil) и команде !stop.
  survivalTimer = setInterval(() => {
    // Fix 3: автоматический размониторинг через 30 с после !stop
    if (Date.now() >= manualUntil) survivalPaused = false;
    if (!survival || !bot || !bot.entity || Date.now() < manualUntil || survivalPaused) return;
    const p = bot.entity.position;
    const hp = bot.health != null ? bot.health : state.health;
    const food = bot.food != null ? bot.food : state.food;
    const invItems = bot.inventory.items();
    const foodItems = invItems.filter(isFood);
    const foodUnits = foodItems.reduce((n, i) => n + (i.count || 1), 0);
    // lastHurtAt ставим ТОЛЬКО по реальному снижению HP (или по entityHurt
    // собственного entity) — swing arm урон НЕ подтверждает.
    const hpDropped = lastHealthSeen != null && hp != null && hp < lastHealthSeen;
    if (hpDropped) lastHurtAt = Date.now();
    if (hp != null) lastHealthSeen = hp;

    let reason = null;
    // Ключ стабилен: дистанция до моба меняется каждый тик и НЕ может
    // использоваться для идемпотентности/кулдауна.
    let reasonKey = null;
    let threatFromMob = false;
    if (hp != null && hp <= SURVIVAL_MIN_HP) {
      reason = `HP<=${SURVIVAL_MIN_HP}`;
      reasonKey = reason;
    } else if (food != null && food <= SURVIVAL_MIN_FOOD && foodUnits === 0) {
      reason = `food<=${SURVIVAL_MIN_FOOD} без еды`;
      reasonKey = reason;
    } else if (Date.now() - lastHurtAt < 3000) {
      reason = 'получен урон';
      reasonKey = reason;
    } else {
      // skills/survival.js обновляет счётчик сближения жителя только здесь —
      // monitor-цикл читает уже посчитанное значение, не удваивая его.
      const guardScan = skillSurvival.scanThreats(bot, Object.assign({}, mobDeps(), {
        center: p, radius: SURVIVAL_THREAT_RADIUS, dy: 4,
        trackApproach: true, approachRadius: 7,
      }));
      if (guardScan.ok && guardScan.data.nearest) {
        const threat = guardScan.data.nearest;
        reason = `моб ${threat.label} в ${threat.dist.toFixed(1)} бл.`;
        reasonKey = `моб ${threat.label}`; // без «в N.N бл.»
        threatFromMob = true;
      }
    }
    // Gag «food=0 в укрытии» меняет reason, но угрозу для токсичной ветки
    // берём ДО него: HP/урон/моб всегда важнее ночного поедания.
    const rawReason = reason;
    // Защита от time=[-1,-1] уже обнуляет bot.time.day — сумерки не считаем.
    const tickNow = bot.time && bot.time.day != null ? bot.time.day : null;
    const nightNow = tickNow != null && (tickNow >= SHELTER_DUSK || tickNow < SHELTER_DAWN);
    if (!nightNow) toxicEatFails = 0; // новая ночь/день — счётчик неудач сбрасываем
    if (!reason && tickNow != null && tickNow >= SHELTER_DUSK) {
      reason = 'сумерки';
      reasonKey = reason;
    }

    state.canLeaveShelter = (hp == null || hp >= SURVIVAL_LEAVE_HP) &&
      (food == null || food >= SURVIVAL_LEAVE_FOOD) && foodUnits >= 2;

    const inShelter = !!(safePoint && distXZ(p, safePoint) <= 2.5);
    // Нулевая сытость в укрытии: приоритет ветке поедания, «Угроза» не шлём.
    const eatFirst = skillSurvival.shouldPrioritizeEating({ food, inShelter });
    if (reason && eatFirst.ok && eatFirst.data.prioritize) {
      log(`survival: угроза (${reason}) при food=0 в укрытии — приоритет поеданию`);
      reason = null;
      reasonKey = null;
    }

    // Критический ночной случай: безопасной еды нет, токсичная есть и голод/
    // HP низкие. Только здесь разрешаем allowToxic=true. Приоритет выживания
    // выше: реальные угрозы НЕ подавляются, снимаем только «сумерки».
    const toxicNight = skillSurvival.shouldForceToxicFood({
      food, hp, tickNow, dusk: SHELTER_DUSK, dawn: SHELTER_DAWN,
      minFood: SURVIVAL_MIN_FOOD, minHp: SURVIVAL_MIN_HP,
      reason: rawReason,
      failedAttempts: toxicEatFails, maxAttempts: TOXIC_EAT_MAX_FAILS,
      hasSafeFood: invItems.some(isSafeFood),
      // Только распознаваемая как еда токсичная пища: иначе eatFood всё равно
      // откажет и мы зря потратим попытки вместо эвакуации.
      hasToxicFood: invItems.some((item) => isToxicFood(item) && isFood(item)),
    });
    if (toxicNight.ok && toxicNight.data.force) {
      if (!eating && Date.now() - lastWarn.eat > 5000) {
        lastWarn.eat = Date.now();
        state.survivalState = 'eating';
        log(`survival: ночь, только токсичная еда (food=${food}, HP=${hp}) — ем с allowToxic`);
        eatFood((err, eaten) => {
          if (err) {
            eating = false;
            toxicEatFails++;
            log(`survival: поедание токсичной еды не удалось (${toxicEatFails}/${TOXIC_EAT_MAX_FAILS}): ${err.message}`);
          } else {
            toxicEatFails = 0;
            log(`survival: съел ${itemName(eaten.type)} ×${eaten.count} (токсично, ночь)`);
          }
        }, { allowToxic: true });
      }
      // Снимаем ТОЛЬКО «сумерки»; HP/урон/моб уходят в обычную эвакуацию ниже.
      if (reason === 'сумерки') { reason = null; reasonKey = null; }
    }

    if (reason) {
      const now = Date.now();
      const spDist = safePoint ? distXZ(p, safePoint) : null;
      // Слишком далеко до укрытия: пропуск эвакуации с cooldown. Навигацию
      // (tempSafePoint/shelter от monitor) НЕ рвём; state.mode не сбрасываем.
      if (now < evacTooFarUntil) return; // тихо: без лога и остановки навигации
      const tooFar = skillSurvival.applyEvacTooFarSkip({
        dist: spDist, maxDist: SHELTER_MAX_DIST, now, skipUntil: evacTooFarUntil,
        evacActive, evacReason, evacClearSince, state, logAt: evacTooFarLogAt,
      });
      if (tooFar.ok && tooFar.data.skip) {
        evacTooFarUntil = tooFar.data.nextSkipUntil;
        evacActive = tooFar.data.evacActive;
        evacReason = tooFar.data.evacReason;
        evacClearSince = tooFar.data.evacClearSince;
        state.survivalState = tooFar.data.survivalState;
        state.threatReason = null; // не оставлять stale-причину в too-far skip
        if (tooFar.data.shouldLog) {
          evacTooFarLogAt = tooFar.data.logAt;
          log(`survival: shelter too far (${Math.round(spDist)} blocks XZ), skipping evacuation, staying put. food=${food}`);
        }
        // state.mode НЕ сбрасываем: monitor сам держит shelter_temp/shelter.
        return;
      }
      state.threatReason = reason;
      state.survivalState = 'evacuating';
      // Идемпотентность и кулдаун — по стабильному ключу, а не по тексту
      // с дистанцией (иначе каждый 400-мс тик выглядит как новая причина).
      const decision = skillSurvival.shouldStartEvacuation({
        now, evacActive, evacReason, reason: reasonKey,
      });
      if (decision.ok && decision.data.start) {
        // Один старт на эпизод: повторные тики не останавливают навигацию
        // и не шлют чат/задачу заново.
        evacActive = true;
        evacReason = reasonKey;
        evacClearSince = 0;
        survivalEvacUntil = now + 5000;
        state.mode = 'flee';
        state.foragePhase = 'off';
        foragePhase = 'off';
        try { bot.navigate.stop(); } catch (_) {}
        bot.clearControlStates();
        stopAuto();
        autoGoal = null;
        navTarget = null;
        pendingOpen = null;
        log(`survival: эвакуация (${reason})`);
        // Подтверждение — только НОВЫЙ удар (HP-drop / entityHurt своего
        // entity) или первое обнаружение моба в этом эпизоде. Простое
        // присутствие моба с меняющейся дистанцией подтверждением НЕ было.
        const freshHurt = hpDropped || hurtEventAt > hurtEventSeen;
        if (freshHurt) hurtEventSeen = Date.now();
        const confirmedHit = freshHurt || (threatFromMob && decision.ok && decision.data.start);
        const notify = skillSurvival.shouldNotifyThreat({
          now, lastWarnAt: lastWarn.threat, reason: reasonKey,
          lastReason: lastThreatReason, confirmedHit,
        });
        if (notify.ok && notify.data.notify) {
          bot.chat(`Угроза: ${reason} — возвращаюсь в укрытие.`);
          lastWarn.threat = now;
          lastThreatReason = reasonKey;
        }
        // Слишком далеко (spDist > 50) уже отсеяно выше; здесь spDist <= 50.
        if (safePoint && spDist > 2.5) {
          startAuto('shelter', safePoint, 180000, `Survival: ${reason}`);
        }
      }
      // Дверь трогаем только на повторных тиках той же причины (флаг сбрасывается
      // один раз), не в момент старта эвакуации — пакеты #1036 не дублируем.
      if (forageDoorToggled && decision.ok && !decision.data.start) {
        toggleForageDoor(!forageDoorOpen);
        forageDoorToggled = false;
      }
      return;
    }

    // Причина снята: не выходим из эпизода, пока бот не в укрытии и не
    // закончилась задача shelter (минимум 3 с без причины).
    if (evacActive) {
      const now = Date.now();
      if (!evacClearSince) evacClearSince = now;
      const hasShelterGoal = !!(autoGoal && autoGoal.key === 'shelter' && now < autoGoal.until);
      const done = skillSurvival.shouldEndEvacuation({
        now, clearSince: evacClearSince, inShelter, hasShelterGoal,
      });
      if (done.ok && done.data.end) {
        evacActive = false;
        evacReason = null;
        evacClearSince = 0;
        log(`survival: эвакуация завершена (${done.data.reason})`);
      }
    }
    state.threatReason = null;
    if (food != null && (food <= SURVIVAL_EAT_FOOD || (hp != null && hp < 18)) &&
        !eating && Date.now() - lastWarn.eat > 5000 &&
        (!bot.currentWindow || bot.currentWindow.id === 0)) {
      state.survivalState = 'eating';
      try { bot.navigate.stop(); } catch (_) {}
      bot.clearControlStates();
      lastWarn.eat = Date.now();
      if (foodItems.some(isSafeFood)) {
        eatFood((err, eaten) => {
          if (err) log(`survival: поедание не удалось: ${err.message}`);
          else log(`survival: съел ${itemName(eaten.type)} ×${eaten.count}`);
        });
      } else if (Date.now() >= melonNextAt && !doorTransitActive) {
        // Голод без еды: добыча арбуза через огород и пилу вместо пустого ожидания.
        melonNextAt = Date.now() + 8000;
        log('survival: еды нет — пробую арбузный цикл');
        feedOrForageMelon();
      }
      return;
    }

    // В укрытии в режиме ожидания не делаем лишних движений/прыжков.
    // Токсичное поедание уже поставило 'eating' — не затираем его здесь.
    if (!eating) {
      state.survivalState = safePoint && distXZ(p, safePoint) <= 2.5 && !navTarget
        ? 'shelter_idle' : 'idle';
    }
  }, 400);
  if (survivalTimer.unref) survivalTimer.unref();

  if (BOT_PILOT) {
    try {
      // Semantics note: index uses night = (t >= SHELTER_DUSK || t < SHELTER_DAWN).
      // Scheduler default window is [SHELTER_START, SHELTER_END)=[10500,23500).
      // Map explicitly: shelterStart=SHELTER_DUSK, shelterEnd=SHELTER_DAWN (see scheduler comment in pickGoal).
      pilotScheduler = scheduler.createScheduler({
        paused: false,
        shelterStart: SHELTER_DUSK,
        shelterEnd: SHELTER_DAWN,
        foodCritical: SURVIVAL_MIN_FOOD,
        deps: {
          navigateStop: () => { try { if (bot && bot.navigate && bot.navigate.stop) bot.navigate.stop(); } catch (_) {} },
          clearControlStates: () => { try { if (bot) bot.clearControlStates(); } catch (_) {} },
          digStop: () => { try { if (bot && bot.stopDigging) bot.stopDigging(); } catch (_) {} },
        },
        now: () => Date.now(),
      });
      pilotFastTimer = setInterval(() => {
        // scaffold: fast tick does nothing heavy yet
      }, 200);
      if (pilotFastTimer.unref) pilotFastTimer.unref();
      pilotSlowTimer = setInterval(() => {
        try {
          if (!bot || !bot.entity || !bot.entity.position) return;
          pilotSlowTickCount++;
          const ctx = autoPilot.buildCtx(bot, state, {
            inShelter: state.mode === 'shelter' || state.survivalState === 'shelter_idle',
            shelterBuilt: !!safePoint,
            paused: false,
            manual: Date.now() < manualUntil,
            manualUntil,
            threat: state.threat,
            hostileWithin6: (state.threats || 0) > 0 && state.threat != null,
            nearestHostileDistance: null,
            canEat: Array.isArray(bot.inventory && bot.inventory.items) ? bot.inventory.items().some(isFood) : false,
            day: !state.night,
            safe: !!safePoint,
          });
          const goal = pilotScheduler.tick(ctx);
          if (pilotSlowTickCount % 5 === 0) {
            log(`[auto-pilot] slow tick goal=${goal ? goal.name : 'null'} reason=${goal ? goal.reason : ''}`);
          }
          // Do NOT execute applyTask navigation/actions here (avoid conflict with monitor/survival).
        } catch (e) {
          log(`[auto-pilot] slow tick error: ${e && e.message}`);
        }
      }, 1500);
      if (pilotSlowTimer.unref) pilotSlowTimer.unref();
      log('[auto-pilot] BOT_PILOT=1: pilot timers started (fast 200ms, slow 1500ms), monitor/survival unchanged');
    } catch (e) {
      log(`[auto-pilot] failed to start: ${e && e.message}`);
    }
  }

  bot.on('kicked', (reason) => {
    telemetry.record('kicked', telemetryContext({ reason: String(reason).slice(0, 500) }));
    log(`Кикнут с сервера: ${String(reason).slice(0, 200)}`);
  });
  bot.on('error', (err) => {
    telemetry.record('error', telemetryContext({
      message: err && err.message,
      stack: err && err.stack ? String(err.stack).slice(0, 800) : null,
    }));
    log(`Ошибка: ${err.message}`);
  });

  bot.on('end', (reason) => {
    telemetry.record('end', telemetryContext({ reason: reason == null ? null : String(reason) }));
    log(`Отключился: ${reason || 'без причины'}`);
    eating = false;
    chunkCount = 0;
    badWorldSince = 0;
    noChunkWarned = false;
    state.noChunkMs = 0;
    // ВСЕ интервалы снимаем до переподключения, иначе старый survivalTimer
    // продолжает спамить чат вместе с новым → disconnect.spam.
    for (const timer of [heartbeatTimer, lookTimer, monitorTimer, survivalTimer,
      recoveryTimer, logCommandTimer, moonTimer, pilotFastTimer, pilotSlowTimer]) {
      if (timer) clearInterval(timer);
    }
    heartbeatTimer = null;
    lookTimer = null;
    monitorTimer = null;
    survivalTimer = null;
    recoveryTimer = null;
    logCommandTimer = null;
    moonTimer = null;
    pilotFastTimer = null;
    pilotSlowTimer = null;
    pilotScheduler = null;
    evacActive = false;
    evacReason = null;
    evacClearSince = 0;
    if (cfg.autoReconnect) {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(startBot, cfg.reconnectDelayMs);
      return;
    }
    setTimeout(() => process.exit(0), 200);
  });
}

process.on('SIGINT', () => {
  cfg.autoReconnect = false;
  if (bot) bot.end();
  log('Выход.');
  setTimeout(() => process.exit(0), 200);
});

startBot();
