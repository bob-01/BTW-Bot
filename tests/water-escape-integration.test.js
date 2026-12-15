'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');
const Vec3 = require('vec3').Vec3;

const waterEscape = require('../skills/water-escape');

const ROOT = path.join(__dirname, '..');
const INDEX_SRC = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
const MODULE_SRC = fs.readFileSync(path.join(ROOT, 'skills', 'water-escape.js'), 'utf8');

const OBSTRUCTED_START = "bot.navigate.on('obstructed', (info) => {";
const OBSTRUCTED_END = "\n  });\n  bot.navigate.on('cannotFind'";

function extractObstructedRegistration() {
  const start = INDEX_SRC.indexOf(OBSTRUCTED_START);
  assert.ok(start !== -1, 'real obstructed registration not found in index.js');
  const end = INDEX_SRC.indexOf(OBSTRUCTED_END, start);
  assert.ok(end !== -1, 'real obstructed handler end not found in index.js');
  return INDEX_SRC.slice(start, end + '\n  });'.length);
}

function extractMonitorBlock() {
  const anchor = INDEX_SRC.indexOf('Быстрая обратная связь по движению');
  assert.ok(anchor !== -1, 'monitor comment not found');
  const start = INDEX_SRC.indexOf('setInterval(() => {', anchor);
  assert.ok(start !== -1, 'monitor setInterval not found');
  const end = INDEX_SRC.indexOf('}, 200);', start);
  assert.ok(end !== -1, 'monitor setInterval end not found');
  return INDEX_SRC.slice(start, end + '}, 200);'.length);
}

function extractStartWaterEscape() {
  const start = INDEX_SRC.indexOf('async function startWaterEscape');
  assert.ok(start !== -1, 'startWaterEscape helper not found');
  const end = INDEX_SRC.indexOf('\n  }\n\n  bot.navigate.on', start);
  assert.ok(end !== -1, 'startWaterEscape helper end not found');
  return INDEX_SRC.slice(start, end + '\n  }'.length);
}

function waterBranchSource() {
  const obstructed = extractObstructedRegistration();
  const start = obstructed.indexOf('if (feetIsWater || airOverWater)');
  assert.ok(start !== -1, 'water branch start not found');
  const end = obstructed.indexOf('\n      } else {\n        if (obstructedEscape === stuckKey)', start);
  assert.ok(end !== -1, 'water branch end not found');
  return obstructed.slice(start, end);
}

function stuckKeyFor(pos) {
  return `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
}

async function flushAsync() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function obstructedInfo(overrides) {
  return Object.assign({
    nextPoint: new Vec3(2095.5, 63, 1018.5),
    deltaY: 0,
    horizontalDelta: 1,
    pressJump: false,
    gottaJump: false,
    targetUpOne: false,
    stuck: false,
    jumpPulse: 0,
    onGround: false,
    xzSpeed: 0,
    velocity: new Vec3(0, 0, 0),
  }, overrides || {});
}

function makeHarness(options) {
  const opts = options || {};
  const pos = opts.position || new Vec3(2095.5, 62, 1017.5);
  const feetType = Object.prototype.hasOwnProperty.call(opts, 'feetType') ? opts.feetType : 0;
  const underType = Object.prototype.hasOwnProperty.call(opts, 'underType') ? opts.underType : 9;
  const calls = { startWaterEscape: [], stepBack: [], goTo: [], stop: [], chat: [], logs: [] };

  const bot = new EventEmitter();
  bot.entity = { position: pos, yaw: 0, pitch: 0, onGround: false, velocity: new Vec3(0, 0, 0) };
  bot.navigate = new EventEmitter();
  bot.navigate.stop = (reason) => { calls.stop.push(reason); };
  bot.chat = (message) => { calls.chat.push(String(message)); };
  bot.clearControlStates = () => {};
  bot.setControlState = () => {};
  bot.lookAt = () => {};
  bot.blockAt = (point) => {
    const x = Math.floor(point.x), y = Math.floor(point.y), z = Math.floor(point.z);
    const fx = Math.floor(pos.x), fy = Math.floor(pos.y), fz = Math.floor(pos.z);
    if (x === fx && y === fy && z === fz) return { type: feetType, boundingBox: feetType === 0 ? 'empty' : 'fluid' };
    if (x === fx && y === fy - 1 && z === fz) return { type: underType, boundingBox: underType === 0 ? 'empty' : 'block' };
    if (x === fx && y === fy + 1 && z === fz) return { type: 0, boundingBox: 'empty' };
    return { type: 0, boundingBox: 'empty' };
  };

  const sandbox = {
    bot, Vec3, navRoute: [],
    navTarget: Object.prototype.hasOwnProperty.call(opts, 'navTarget') ? opts.navTarget : new Vec3(2095.5, 63, 1018.5),
    autoGoal: opts.autoGoal || null,
    obstructedEscape: opts.obstructedEscape == null ? null : opts.obstructedEscape,
    waterEscapeBusy: !!opts.waterEscapeBusy,
    manualUntil: opts.manualUntil || 0,
    doorTransitActive: !!opts.doorTransitActive,
    forageIgnore: new Map(), forageTargetEntity: null,
    distToTarget: () => 1,
    goTo(point, goOptions, reason) { calls.goTo.push({ point, options: goOptions, reason }); return { ok: true }; },
    sleep: async () => {}, log(message) { calls.logs.push(String(message)); },
    waterEscape,
    startWaterEscape(reason, key) { calls.startWaterEscape.push({ reason, key }); return Promise.resolve(true); },
    reportTrappedNoExit(key, feetIsWater, reason) {
      calls.logs.push(`trapped_no_exit ${key} ${reason || ''}`);
      calls.chat.push(feetIsWater ? 'Застрял в воде: выхода нет.' : 'Застрял: выхода нет.');
      calls.stop.push('trapped_no_exit');
      sandbox.navTarget = null;
      sandbox.autoGoal = null;
      sandbox.navRoute = [];
    },
    skillMovement: {
      findDryShore() { return { ok: false, reason: 'no_dry_shore' }; },
      async attemptJumpOutOfWater() { return { ok: false, reason: 'water_escape_failed', data: null }; },
      stepBack(botArg, ms) { calls.stepBack.push({ bot: botArg, ms }); },
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(extractObstructedRegistration(), sandbox, { filename: 'index.js#obstructed' });

  async function emit(info) {
    bot.navigate.emit('obstructed', info || obstructedInfo());
    await flushAsync();
  }

  return { bot, calls, sandbox, emit, key: stuckKeyFor(pos) };
}

test('source-scan: waterEscape module is pure and index requires it', () => {
  assert.ok(INDEX_SRC.includes("require('./skills/water-escape')"));
  assert.ok(!MODULE_SRC.includes('bot.writeRaw'));
  assert.ok(!MODULE_SRC.includes('bot.client.write'));
  assert.ok(!MODULE_SRC.includes('bot.setControlState'));
  assert.ok(!MODULE_SRC.includes('findDryShore('));
  assert.ok(!MODULE_SRC.includes('attemptJumpOutOfWater('));
  assert.ok(MODULE_SRC.includes('function isWaterUnder'));
});

test('source-scan W1: water assessment runs BEFORE navTarget guard, works when navTarget=null', () => {
  const monitor = extractMonitorBlock();
  const w1Pos = monitor.indexOf('waterEscape.assessWaterEscape');
  const navGuardPos = monitor.indexOf('if (!navTarget || !bot.entity) return;');
  const botGuardPos = monitor.indexOf('if (!bot || !bot.entity) return;');
  assert.ok(botGuardPos !== -1, 'bot guard');
  assert.ok(w1Pos !== -1, 'W1 waterEscape.assessWaterEscape call');
  assert.ok(navGuardPos !== -1, 'existing navTarget guard');
  assert.ok(w1Pos < navGuardPos, 'W1 call must be before navTarget guard');
  assert.ok(botGuardPos < w1Pos, 'bot guard first');
  assert.ok(monitor.includes("wd.decision === 'escape'") && monitor.includes("startWaterEscape('watchdog')"));
  assert.ok(monitor.includes('waterEscapeBusy'));
  assert.ok(monitor.includes('Date.now() < manualUntil'));
  assert.ok(monitor.includes('doorTransitActive'));
  assert.ok(monitor.includes('deltaY: null'));
  assert.ok(monitor.includes('feetType: feet ? feet.type : null'));
  assert.ok(monitor.includes('underType: under ? under.type : null'));
});

test('source-scan W2: obstructed water-branch uses waterEscape.assessWaterEscape + startWaterEscape; patch48 waterRiskNow preserved', () => {
  const obstructed = extractObstructedRegistration();
  const water = waterBranchSource();

  for (const needle of [
    'airOverWater', 'waterRiskNow', 'info.deltaY', 'waterEscape.assessWaterEscape',
    'startWaterEscape', 'feetIsWater', 'info.targetUpOne', 'info.velocity.y',
    'info.stuck', 'info.onGround', 'doorTransitActive',
  ]) assert.ok(obstructed.includes(needle), `missing ${needle}`);

  assert.ok(obstructed.includes('const waterRiskNow = (feetIsWater && !!(info && info.targetUpOne)) || airOverWater;'));
  assert.ok(obstructed.includes('feetIsWater &&'));
  assert.ok(obstructed.includes('info.targetUpOne'));
  assert.ok(!obstructed.includes('const waterRiskNow = feetIsWater ||'));
  assert.ok(!obstructed.includes('const waterRiskNow = feetIsWater;'));
  assert.ok(obstructed.includes('feet.type === 8 || feet.type === 9'));
  assert.ok(obstructed.includes('info.stuck || waterRiskNow'));
  assert.ok(!/skillMovement\.stepBack\s*\(/.test(water), 'water branch must not call stepBack');
});

test('source-scan W2: assessWaterEscape receives real info.deltaY, velocity, stuck, targetUpOne, onGround, key, transit, manual, now', () => {
  const obstructed = extractObstructedRegistration();
  for (const needle of [
    'key: stuckKey', 'feetType: feet ? feet.type : null', 'underType: under ? under.type : null',
    'deltaY: info ? info.deltaY : null', 'velocityY', 'stuck: !!info.stuck',
    'targetUpOne: !!info.targetUpOne', 'onGround: !!info.onGround', 'now',
    'navTarget: !!navTarget', 'transitActive: !!doorTransitActive', 'manualActive: Date.now() < manualUntil',
  ]) assert.ok(obstructed.includes(needle), `missing waterCtx ${needle}`);
  assert.ok(obstructed.includes('info.velocity ? info.velocity.y : 0'));
  assert.ok(!obstructed.includes('info.dY'));
});

test('source-scan W2: decision routing escape->startWaterEscape; abort->trapped_no_exit; wait/skip no stepBack', () => {
  const water = waterBranchSource();
  assert.ok(water.includes("if (wd.decision === 'escape')"));
  assert.ok(water.includes("startWaterEscape('obstructed', stuckKey);"));
  assert.ok(water.includes("} else if (wd.decision === 'abort') {"));
  assert.ok(water.includes("reportTrappedNoExit(stuckKey, true, wd.reason || 'max_attempts');"));
  assert.ok(!/skillMovement\.stepBack\s*\(/.test(water));
});

test('source-scan startWaterEscape: findDryShore -> attemptJumpOutOfWater; finally resets waterEscapeBusy + recordAttempt', () => {
  const helper = extractStartWaterEscape();
  const findPos = helper.indexOf('skillMovement.findDryShore(bot);');
  const attemptPos = helper.indexOf('skillMovement.attemptJumpOutOfWater(bot,');
  assert.ok(findPos !== -1, 'findDryShore called');
  assert.ok(attemptPos !== -1, 'attemptJumpOutOfWater called');
  assert.ok(findPos < attemptPos, 'findDryShore before attemptJumpOutOfWater');
  assert.ok(helper.includes('shoreCenter,'));
  assert.ok(helper.includes('navTarget: navTargetSnapshot,'));
  assert.ok(helper.includes('sleep: (ms) => sleep(ms),'));
  assert.ok(helper.includes('log: (m) => log(m),'));
  assert.ok(helper.includes('if (waterEscapeBusy) return false;'));
  assert.ok(helper.includes('waterEscapeBusy = true;'));

  const finallyPos = helper.indexOf('finally {');
  assert.ok(finallyPos !== -1, 'finally block');
  assert.ok(helper.indexOf('waterEscapeBusy = false;', finallyPos) !== -1, 'waterEscapeBusy reset in finally');
  assert.ok(helper.indexOf('waterEscape.recordAttempt(', finallyPos) !== -1, 'recordAttempt in finally');
  assert.ok(helper.includes('waterEscape.recordAttempt(attemptKey, escapeOk, Date.now());'));
  assert.ok(helper.includes('const resumeTarget = navTarget || shoreCenter || safePoint || null;'));
  assert.ok(helper.includes("goTo(resumeTarget, {}, 'obstructed_escape_water');"));
  assert.ok(!helper.includes('distToTarget()'));
});

test('source-scan forbidden scope: no writeRaw; protected route/door/home/eat/handshake markers untouched in water stage', () => {
  assert.ok(!INDEX_SRC.includes('bot.writeRaw'));
  assert.ok(!MODULE_SRC.includes('bot.writeRaw'));
  const helper = extractStartWaterEscape();
  const water = waterBranchSource();
  for (const protectedMarker of ['forageDoor', 'doorClick', '#1036', '#231', 'home.json', '!eat', 'MC|Brand', '0xcc']) {
    assert.ok(!helper.includes(protectedMarker), `helper must not touch ${protectedMarker}`);
    assert.ok(!water.includes(protectedMarker), `water branch must not touch ${protectedMarker}`);
  }
  assert.ok(!helper.includes('runDoorTransit'));
});

test('VM W2 incident replay: feet=0 under=water deltaY=-2.01 velocityY=-1.51 stuck=false targetUpOne=false -> startWaterEscape; no stepBack', async () => {
  waterEscape.resetAll();
  const h = makeHarness({ feetType: 0, underType: 9 });
  await h.emit(obstructedInfo({
    deltaY: -2.01, velocity: new Vec3(0, -1.51, 0),
    stuck: false, targetUpOne: false, onGround: false,
  }));

  assert.equal(h.calls.startWaterEscape.length, 1);
  assert.equal(h.calls.startWaterEscape[0].reason, 'obstructed');
  assert.equal(h.calls.startWaterEscape[0].key, h.key);
  assert.equal(h.calls.stepBack.length, 0);
});

test('VM W2 patch48 feet=#9 targetUpOne=true -> startWaterEscape; feet=#9 targetUpOne=false stuck=false -> no trigger; no bare feet-water', async () => {
  waterEscape.resetAll();
  const triggered = makeHarness({ feetType: 9, underType: 12 });
  await triggered.emit(obstructedInfo({ stuck: false, targetUpOne: true }));
  assert.equal(triggered.calls.startWaterEscape.length, 1);
  assert.equal(triggered.calls.stepBack.length, 0);

  waterEscape.resetAll();
  const notTriggered = makeHarness({ feetType: 9, underType: 12, obstructedEscape: 'old-key' });
  await notTriggered.emit(obstructedInfo({ stuck: false, targetUpOne: false }));
  assert.equal(notTriggered.calls.startWaterEscape.length, 0);
  assert.equal(notTriggered.calls.stepBack.length, 0);
  assert.equal(notTriggered.sandbox.obstructedEscape, null);
});

test('VM W2 patch48 feet=#9 stuck=true targetUpOne=false -> water, not stepBack; feet=#12 stuck=true -> stepBack', async () => {
  waterEscape.resetAll();
  const water = makeHarness({ feetType: 9, underType: 12 });
  await water.emit(obstructedInfo({ stuck: true, targetUpOne: false }));
  assert.equal(water.calls.startWaterEscape.length, 1);
  assert.equal(water.calls.stepBack.length, 0);

  waterEscape.resetAll();
  const nonWater = makeHarness({ feetType: 12, underType: 12 });
  await nonWater.emit(obstructedInfo({ stuck: true, targetUpOne: false }));
  assert.equal(nonWater.calls.startWaterEscape.length, 0);
  assert.equal(nonWater.calls.stepBack.length, 1);
});

test('VM W2 manual / door transit / cooldown / wait skip: no startWaterEscape, no stepBack, no trapped', async () => {
  waterEscape.resetAll();
  const manual = makeHarness({ feetType: 9, manualUntil: Date.now() + 60_000 });
  await manual.emit(obstructedInfo({ targetUpOne: true }));
  assert.equal(manual.calls.startWaterEscape.length, 0);
  assert.equal(manual.calls.stepBack.length, 0);
  assert.equal(manual.calls.stop.includes('trapped_no_exit'), false);

  waterEscape.resetAll();
  const door = makeHarness({ feetType: 9, doorTransitActive: true });
  await door.emit(obstructedInfo({ targetUpOne: true }));
  assert.equal(door.calls.startWaterEscape.length, 0);
  assert.equal(door.calls.stepBack.length, 0);

  waterEscape.resetAll();
  const keyPoint = new Vec3(2095.5, 62, 1017.5);
  const cooldownKey = stuckKeyFor(keyPoint);
  waterEscape.recordAttempt(cooldownKey, false, Date.now());
  const cooldown = makeHarness({ feetType: 9, position: keyPoint });
  await cooldown.emit(obstructedInfo({ targetUpOne: true }));
  assert.equal(cooldown.calls.startWaterEscape.length, 0);
  assert.equal(cooldown.calls.stepBack.length, 0);
  assert.equal(cooldown.calls.stop.includes('trapped_no_exit'), false);
});

test('VM W2 second obstructed while waterEscapeBusy does not recurse and does not produce trapped_no_exit', async () => {
  waterEscape.resetAll();
  const h = makeHarness({ feetType: 9, waterEscapeBusy: true });
  await h.emit(obstructedInfo({ targetUpOne: true }));
  await h.emit(obstructedInfo({ targetUpOne: true }));

  assert.equal(h.calls.startWaterEscape.length, 0);
  assert.equal(h.calls.stepBack.length, 0);
  assert.equal(h.calls.stop.includes('trapped_no_exit'), false);
  assert.equal(h.sandbox.navTarget != null, true);
});

test('VM W2 abort after MAX_ATTEMPTS failed attempts -> trapped_no_exit; clears nav/auto/route; no stepBack', async () => {
  waterEscape.resetAll();
  const keyPoint = new Vec3(2095.5, 62, 1017.5);
  const key = stuckKeyFor(keyPoint);
  const old = Date.now() - waterEscape.COOLDOWN_MS - 1;
  waterEscape.recordAttempt(key, false, old);
  waterEscape.recordAttempt(key, false, old + 1);
  waterEscape.recordAttempt(key, false, old + 2);

  const h = makeHarness({
    feetType: 9, position: keyPoint,
    navTarget: new Vec3(2095.5, 63, 1018.5), autoGoal: { key: 'goal' },
  });
  await h.emit(obstructedInfo({ targetUpOne: true }));

  assert.equal(h.calls.startWaterEscape.length, 0);
  assert.equal(h.calls.stepBack.length, 0);
  assert.ok(h.calls.stop.includes('trapped_no_exit'));
  assert.ok(h.calls.chat.some((m) => m.includes('Застрял в воде')), h.calls.chat.join('\n'));
  assert.ok(h.calls.logs.some((m) => m.includes('trapped_no_exit') && m.includes('max_attempts')), h.calls.logs.join('\n'));
  assert.equal(h.sandbox.autoGoal, null);
  assert.equal(h.sandbox.navTarget, null);
  assert.deepEqual(Array.from(h.sandbox.navRoute), []);
});

// ---------------- Passive Water Stagnation (W1 monitor VM) ----------------

function makeMonitorHarness(options) {
  const opts = options || {};
  const calls = { startWaterEscape: [], logs: [] };
  let captured = null;
  let nowMs = opts.nowMs || 100_000;

  const pos = opts.position || new Vec3(1.5, 1, 1.5);
  let feetType = opts.feetType != null ? opts.feetType : 9;
  let underType = opts.underType != null ? opts.underType : 12;

  const bot = {
    entity: { position: pos, velocity: new Vec3(0, 0, 0), onGround: false },
    blockAt(point) {
      const x = Math.floor(point.x), y = Math.floor(point.y), z = Math.floor(point.z);
      const fx = Math.floor(pos.x), fy = Math.floor(pos.y), fz = Math.floor(pos.z);
      if (x === fx && y === fy && z === fz) return { type: feetType };
      if (x === fx && y === fy - 1 && z === fz) return { type: underType };
      return { type: 0 };
    },
  };

  const sandbox = {
    bot, Vec3,
    navTarget: null, autoGoal: null, navRoute: [], obstructedEscape: null,
    waterEscapeBusy: !!opts.waterEscapeBusy,
    manualUntil: opts.manualUntil || 0,
    doorTransitActive: !!opts.doorTransitActive,
    waterEscape,
    startWaterEscape(reason, key) { calls.startWaterEscape.push({ reason, key }); return Promise.resolve(true); },
    log(message) { calls.logs.push(String(message)); },
    distToTarget: () => 1,
    goTo() { return { ok: true }; },
    findDoorNear() { return null; },
    doorClick() { return Promise.resolve(); },
    process: { env: {} },
    setInterval(cb) { captured = cb; return 0; },
    Date: { now: () => nowMs },   // monitor only uses Date.now
    lastMoveAt: 0, lastStuckLogAt: 0, lastStuckDoorAt: 0, lastWaterVitalsLogAt: 0,
  };

  vm.createContext(sandbox);
  vm.runInContext(extractMonitorBlock(), sandbox, { filename: 'index.js#monitor' });

  function tick(times, advanceMs) {
    const n = times || 1;
    const step = advanceMs == null ? 200 : advanceMs;
    for (let i = 0; i < n; i++) { captured(); nowMs += step; }
  }

  return {
    bot, calls, sandbox, pos, tick,
    key: stuckKeyFor(pos),
    getNow: () => nowMs,
    setFeetType(v) { feetType = v; },
    setUnderType(v) { underType = v; },
  };
}

test('source-scan Passive Water Stagnation: W1 gated on skip/not_water inside existing guards; triggers startWaterEscape(passive_stagnation, key); resetPassive hooked in startWaterEscape', () => {
  const monitor = extractMonitorBlock();

  const guardPos = monitor.indexOf('if (!waterEscapeBusy && !(Date.now() < manualUntil) && !doorTransitActive)');
  assert.ok(guardPos !== -1, 'existing W1 guards intact');
  assert.ok(monitor.includes('waterEscapeBusy'));
  assert.ok(monitor.includes('Date.now() < manualUntil'));
  assert.ok(monitor.includes('doorTransitActive'));

  for (const needle of [
    'waterEscape.updatePassiveStagnation',
    "wd.decision === 'skip'",
    "wd.reason === 'not_water'",
    "wd.decision === 'escape'",
    "startWaterEscape('watchdog')",
    "startWaterEscape('passive_stagnation', key)",
    'feetType: feet ? feet.type : null',
    'x: p.x, y: p.y, z: p.z',
  ]) assert.ok(monitor.includes(needle), `missing ${needle}`);

  const helper = extractStartWaterEscape();
  assert.ok(helper.includes('if (waterEscapeBusy) return false;'));
  assert.ok(helper.includes('waterEscapeBusy = true;'));
  assert.ok(helper.includes('waterEscape.resetPassive'));
  assert.ok(helper.includes('waterEscape.recordAttempt(attemptKey, escapeOk, Date.now());'));
});

test('source-scan oxygen diagnostic: optional rate-limited log in W1; checks oxygenLevel/oxygen/breath/health/food presence; NO trigger', () => {
  const monitor = extractMonitorBlock();
  const diagStart = monitor.indexOf('BOT_DEBUG_WATER_VITALS');
  assert.ok(diagStart !== -1, 'diagnostic flag');
  const diagEnd = monitor.indexOf('// W1 watchdog', diagStart);
  assert.ok(diagEnd !== -1, 'diagnostic block before W1');
  const diagBlock = monitor.slice(diagStart, diagEnd);

  for (const field of ['oxygenLevel', 'oxygen', 'breath', 'health', 'food']) {
    assert.ok(diagBlock.includes(`'${field}'`) || diagBlock.includes(`"${field}"`), `field ${field}`);
  }
  assert.ok(diagBlock.includes('feetType === 8 || feetType === 9'), 'feet in water check');
  assert.ok(diagBlock.includes('lastWaterVitalsLogAt'), 'rate limit');
  assert.ok(!diagBlock.includes('startWaterEscape'), 'diagnostic must not trigger escape');
  assert.ok(!diagBlock.includes('recordAttempt'), 'diagnostic must not affect attempts');
});

test('VM W1 Passive Water Stagnation replay: feet=9 targetUpOne=false velocityY=0 deltaY=null-like, guards false, under!=water -> passive_stagnation after N ticks; not before', () => {
  waterEscape.resetAll();
  const h = makeMonitorHarness({ feetType: 9, underType: 12 });
  const T = waterEscape.PASSIVE_STAGNATION_TICKS;

  h.tick(T - 1);
  assert.equal(h.calls.startWaterEscape.length, 0, 'not before threshold');

  h.tick(1);
  assert.equal(h.calls.startWaterEscape.length, 1);
  assert.equal(h.calls.startWaterEscape[0].reason, 'passive_stagnation');
  assert.equal(h.calls.startWaterEscape[0].key, h.key);
});

test('VM W1 Passive Water Stagnation also triggers for feet=8 flowing water', () => {
  waterEscape.resetAll();
  const h = makeMonitorHarness({ feetType: 8, underType: 12 });
  h.tick(waterEscape.PASSIVE_STAGNATION_TICKS);
  assert.equal(h.calls.startWaterEscape.length, 1);
  assert.equal(h.calls.startWaterEscape[0].reason, 'passive_stagnation');
});

test('VM W1 Passive Water Stagnation reset when feet leave water mid-accumulation', () => {
  waterEscape.resetAll();
  const h = makeMonitorHarness({ feetType: 9, underType: 12 });
  const T = waterEscape.PASSIVE_STAGNATION_TICKS;

  h.tick(T - 1);
  assert.equal(h.calls.startWaterEscape.length, 0);
  h.setFeetType(0); h.tick(1);   // leave water one tick
  h.setFeetType(9);
  h.tick(T - 1);
  assert.equal(h.calls.startWaterEscape.length, 0, 'partial accumulation was discarded');
  h.tick(1);
  assert.equal(h.calls.startWaterEscape.length, 1);
});

test('VM W1 Passive Water Stagnation guards: waterEscapeBusy / manualUntil / doorTransitActive block trigger + accumulation', () => {
  const T = waterEscape.PASSIVE_STAGNATION_TICKS;

  waterEscape.resetAll();
  const busy = makeMonitorHarness({ feetType: 9, underType: 12, waterEscapeBusy: true });
  busy.tick(T + 2);
  assert.equal(busy.calls.startWaterEscape.length, 0);

  waterEscape.resetAll();
  const manual = makeMonitorHarness({ feetType: 9, underType: 12 });
  manual.sandbox.manualUntil = manual.getNow() + 60_000;
  manual.tick(T + 2);
  assert.equal(manual.calls.startWaterEscape.length, 0);

  waterEscape.resetAll();
  const transit = makeMonitorHarness({ feetType: 9, underType: 12, doorTransitActive: true });
  transit.tick(T + 2);
  assert.equal(transit.calls.startWaterEscape.length, 0);
});

test('VM W1 Passive Water Stagnation non-water feet never trigger; does not regress airOverWater/Patch48 paths in W1', () => {
  waterEscape.resetAll();
  const h = makeMonitorHarness({ feetType: 12, underType: 12 });
  h.tick(waterEscape.PASSIVE_STAGNATION_TICKS + 2);
  assert.equal(h.calls.startWaterEscape.length, 0);
});
