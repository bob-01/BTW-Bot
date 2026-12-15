'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const trails = require('../trails');

function indexSource() { return fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8'); }

test('clearResourceCaches resets every old-life resource cache; persistent home + verified safety/container type IDs are preserved', () => {
  const idx = indexSource();
  const start = idx.indexOf('const clearResourceCaches');
  const end = idx.indexOf('const staleLife', start);
  assert.ok(start !== -1 && end !== -1);
  const block = idx.slice(start, end);

  const resetChecks = [
    ['navBlacklist', 'navBlacklist.clear();'],
    ['forageIgnore', 'forageIgnore.clear();'],
    ['forageDoor', 'forageDoor = null;'],
    ['tileEntities', 'tileEntities.clear();'],
    ['saw', 'saw = null;'],
    ['garden', 'garden = null;'],
    ['trails', 'trails.clear'],
    ['navTarget', 'navTarget = null;'],
    ['autoGoal', 'autoGoal = null;'],
    ['forageTargetEntity', 'forageTargetEntity = null;'],
    ['pendingOpen', 'pendingOpen = null;'],
    ['unreachable', 'unreachable.clear();'],
    ['triedWaypoints', 'triedWaypoints.length = 0;'],
    ['origin', 'origin = null;'],
    ['point', 'point = null;'],
    ['block', 'block = null;'],
    ['found', 'found = null;'],
    ['approach', 'approach = null;'],
    ['lastWaypoint', 'lastWaypoint = null;'],
    ['failedCurrentTarget', 'failedCurrentTarget = null;'],
  ];
  for (const [name, marker] of resetChecks) assert.ok(block.includes(marker), `${name}: ${marker}`);

  assert.ok(block.includes('safePoint = keepSafePoint;')); // restored, never cleared
  assert.ok(!block.includes('safePoint = null'));
  assert.ok(!block.includes('state.safePoint = null'));
  assert.ok(!block.includes('saveSafePoint(')); // no home.json rewrite/erase
  assert.ok(!block.includes('fs.unlinkSync(SAFE_FILE'));
  assert.ok(!block.includes('containerIds.clear()')); // verified container type IDs preserved
  assert.ok(!block.includes('BTW_SOLID_HAZARDS.clear()')); // safety blocks preserved
  assert.ok(!block.includes('blocksToAvoid = {}')); // navigation safety preserved
});

test('lifeEpoch invalidates stale async; death/respawn/spawn clear before scheduling; stale_life; !go checks epoch', () => {
  const idx = indexSource();
  assert.ok(idx.includes('let lifeEpoch = 0;'));
  assert.ok(idx.includes("reason: 'stale_life'")); assert.ok(idx.includes('stale_life'));
  assert.ok(idx.includes('const invalidateLife'));
  assert.ok(idx.includes('lifeEpoch++;'));
  assert.ok(idx.includes('bootstrapRunToken = null;'));
  assert.ok(idx.includes('stopAuto();'));
  assert.ok(idx.includes('clearResourceCaches(reason ||'));

  const schedule = idx.slice(idx.indexOf('const scheduleBootstrapAuto'), idx.indexOf('// farming:'));
  assert.ok(schedule.indexOf('clearResourceCaches') < schedule.indexOf('setTimeout'), 'caches reset before scheduling');
  assert.ok(schedule.includes('const scheduledEpoch = lifeEpoch;'));
  assert.ok(schedule.includes('if (scheduledEpoch !== lifeEpoch) return; // stale_life'));
  assert.ok(schedule.includes('allowBareHandLog: false'));
  assert.ok(schedule.includes('requirePrimitive: true'));
  assert.ok(schedule.includes('logToolRequired: true'));

  const resetSchedule = idx.slice(idx.indexOf('const resetAndScheduleBootstrap'), idx.indexOf("bot.on('spawn'"));
  assert.ok(resetSchedule.includes('invalidateLife(reason);'));
  assert.ok(resetSchedule.includes('scheduleBootstrapAuto(reason);'));
  assert.ok(idx.includes("bot.on('respawn', () => resetAndScheduleBootstrap('respawn'));"));
  assert.ok(idx.includes("bot.on('death', () => resetAndScheduleBootstrap('death'));"));
  assert.ok(idx.includes("bot.on('spawn', () => resetAndScheduleBootstrap('spawn'));"));

  const runOnce = idx.slice(idx.indexOf('const runBootstrapOnce'), idx.indexOf('const scheduleBootstrapAuto'));
  assert.ok(runOnce.includes('const runEpoch = lifeEpoch;'));
  assert.ok(runOnce.includes('if (runEpoch !== lifeEpoch) return stale('));
  assert.ok(runOnce.includes('checkStale') === false); // index uses explicit epoch checks
  for (const stage of ['goTo', 'dig', 'craft', 'movement']) void stage;
});

test('!go and all movement/digging/crafting old async are epoch-gated in index/bootstrap; no respawn resets persistent home', () => {
  const idx = indexSource();
  const go = idx.slice(idx.indexOf("else if (cmd.startsWith('!go'))"), idx.indexOf("else if (cmd === '!come')"));
  assert.ok(go.includes('const commandEpoch = lifeEpoch;'));
  assert.ok(go.includes("answer = 'stale_life'; return;"));
  assert.ok(go.includes('if (commandEpoch !== lifeEpoch) { answer = \'stale_life\'; return; }'));
  assert.ok(go.includes('bot.navigate.to(target);'));
  assert.ok(go.includes('if (commandEpoch !== lifeEpoch)'));

  const bootSrc = fs.readFileSync(path.join(__dirname, '..', 'skills', 'bootstrap.js'), 'utf8');
  for (const fn of ['digBlock', 'ensureWithinReach', 'craft2x2', 'craftPointedStick', 'craftPointedStone', 'craftStoneAxe', 'collectLootOnce', 'buildNightShelter', 'digExitTwoBlocks']) {
    const at = bootSrc.indexOf(`async function ${fn}`);
    assert.ok(at !== -1, fn);
    const next = bootSrc.indexOf('\nasync function', at + 5);
    const fnBlock = bootSrc.slice(at, next === -1 ? at + 5000 : next);
    assert.ok(fnBlock.includes('checkStale(o') || fnBlock.includes('checkStale(baseDeps') || fnBlock.includes('checkFresh'), `${fn} stale check`);
  }
});

test('trails.clear clears in-memory + persisted old-life cells but not home/safePoint', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trails-life-'));
  const file = path.join(dir, 'trails.json');
  const homeFile = path.join(dir, 'home.json'); fs.writeFileSync(homeFile, '{"x":1,"y":2,"z":3}');
  const homeBefore = fs.readFileSync(homeFile, 'utf8');
  const bot = { entity: { position: { x: 1, y: 64, z: 1 } }, navigate: {} };
  const shared = trails.attach(bot, file);
  trails.recordPosition({ x: 999, y: 64, z: 999 }); trails.persist(true);
  shared['5,5,5'] = 1;
  trails.clear({ trails: shared });
  assert.equal(Object.keys(shared).length, 0);
  assert.equal(Object.keys(bot.navigate.trails).length, 0);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')); assert.deepEqual(saved.points, []);
  assert.equal(fs.readFileSync(homeFile, 'utf8'), homeBefore); // persistent home not touched
});
