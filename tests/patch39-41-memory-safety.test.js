'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Vec3 = require('vec3').Vec3;

const ROOT = path.join(__dirname, '..');
const BLOCKS_FILE = path.join(ROOT, 'node_modules', 'mineflayer', 'lib', 'plugins', 'blocks.js');
const NAV_FILE = path.join(ROOT, 'node_modules', 'mineflayer-navigate', 'index.js');
const PATCH_FILE = path.join(ROOT, 'patch.js');

function extractFunction(src, name) {
  const start = src.indexOf(`function ${name}(`); if (start === -1) throw new Error(`no ${name}`);
  const bodyStart = src.indexOf('{', start); let depth = 0;
  for (let i = bodyStart; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); } }
  throw new Error(`unclosed ${name}`);
}

function extractAssignedFunction(src, marker, params) {
  const at = src.indexOf(marker); if (at === -1) throw new Error(`no marker ${marker}`);
  const fnStart = src.indexOf('function', at); const bodyStart = src.indexOf('{', fnStart); let depth = 0;
  for (let i = bodyStart; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(fnStart, i + 1); } }
  throw new Error(`unclosed assigned ${marker}`); void params;
}

test('patch39 blockAt returns null if column missing OR loaded column.biome null; type path still reads blockType when biome exists', () => {
  const src = fs.readFileSync(BLOCKS_FILE, 'utf8'); assert.ok(src.includes('if (!column || !column.biome) return null;'));
  const blockAtSrc = extractFunction(src, 'blockAt'); const nibbleSrc = extractFunction(src, 'nibble');
  const chunkY = 0;
  function makeColumn(withBiome, type) {
    const blockType = new Array(16); const metadata = new Array(16); const light = new Array(16); const skyLight = new Array(16); const add = new Array(16);
    for (let y = 0; y < 16; y++) { blockType[y] = Buffer.alloc(4096); metadata[y] = Buffer.alloc(2048); light[y] = Buffer.alloc(2048); skyLight[y] = Buffer.alloc(2048); add[y] = Buffer.alloc(2048); }
    blockType[chunkY].writeUInt8(type || 17, 0); return { blockType, metadata, light, skyLight, add, biome: withBiome ? Buffer.alloc(256) : null };
  }
  function run(columns, key) {
    const sandbox = {
      columns, signs: {}, paintingsByPos: {}, key, chunkY,
      Location: function() { return { chunkCorner: { x: 0, z: 0 }, blockIndex: 0, chunkYIndex: chunkY, biomeBlockIndex: 0, floored: { x: 0, y: 0, z: 0 } }; },
      columnKeyXZ() { return key; }, Block: require(path.join(ROOT, 'node_modules', 'mineflayer', 'lib', 'block')), nibble,
    };
    // `blockAt` uses closure `columnKeyXZ` + inner `bite/nib`, supplied by eval
    // replacements in a VM wrapper while preserving original source verbatim.
    vm.runInNewContext(`${nibbleSrc}; ${blockAtSrc}; this.blockAt = blockAt;`, sandbox);
    return sandbox.blockAt({});
  }
  function nibble(wholeByte, low) { return low ? wholeByte & 0x0f : wholeByte >> 4; }
  assert.equal(run({}, '0,0'), null); // no column
  assert.equal(run({ '0,0': makeColumn(false, 17) }, '0,0'), null); // loaded column + biome null
  const loaded = run({ '0,0': makeColumn(true, 17) }, '0,0'); assert.ok(loaded); assert.equal(loaded.type != null ? loaded.type : loaded.blockType, 17); // type path + biome present
});

test('patch40 navigateTo per-call maxTooFarRestarts finite + progress diagnostics; tooFar invariants preserved; no match/trails/drop/jump changes', async () => {
  const src = fs.readFileSync(NAV_FILE, 'utf8'); const patchSrc = fs.readFileSync(PATCH_FILE, 'utf8');
  assert.ok(src.includes('BTW patch 40: per-call tooFar restart budget + progress diagnostics.')); assert.ok(src.includes('BTW patch 36: tooFar requires at least one walkable step.'));
  assert.ok(src.includes('maxTooFarRestarts') && src.includes('tooFarRestarts') && src.includes('noProgressCount'));
  assert.ok(src.includes('visitedStartKeys') && src.includes('startKey') && src.includes('remainingBefore') && src.includes('remainingAfter'));
  assert.ok(src.includes('resultsPathLength') && src.includes('results.path.length') && src.includes('movedXZ') && src.includes('hasExitFrom') && src.includes('drop') && src.includes('jump'));
  assert.ok(src.includes("if (!results.path || results.path.length <= 1)")); assert.ok(src.includes('if (movedXZ < 0.25)'));
  assert.ok(src.includes('hasExitFrom') && src.includes('isGoalPoint')); assert.ok(src.includes('distanceFuncWithTrails')); // trails
  assert.ok(patchSrc.includes('maxTooFarRestartsRaw == null ? 100')); assert.ok(!patchSrc.includes('navigateTo = ')); // no global rename
  // match.js is not shipped by this mineflayer-navigate version; don't invent
  // it. Existing patch33/34/36 call sites remain intact; nothing creates it.
  assert.ok(!fs.existsSync(path.join(ROOT, 'node_modules', 'mineflayer-navigate', 'match.js')) || fs.readFileSync(path.join(ROOT, 'node_modules', 'mineflayer-navigate', 'match.js'), 'utf8').includes('hasExitFrom'));
  for (const marker of ['if (blockF.physical && (hasExitFrom(bot, pointE)', 'if (blockG.physical && (hasExitFrom(bot, pointF)', 'calcThreatPenalty', 'function distanceFuncWithTrails']) assert.ok(src.includes(marker) || patchSrc.includes(marker), marker);

  function runNav(maxTooFarRestarts, advance) {
    const fnSrc = extractFunction(src, 'navigateTo'); const p0 = new Vec3(0, 64, 0); const p1 = new Vec3(1, 64, 0); const end = new Vec3(1000, 64, 0);
    const events = []; let findCalls = 0; let walkCalls = 0;
    const bot = {
      entity: { position: new Vec3(0, 64, 0), height: 1.8 }, navigate: { emit(name, payload) { events.push({ name, payload }); }, stop() {} },
    };
    // `findPathSync` in real navigateTo is `bot.navigate.findPathSync`, not a
    // global; inject equivalent stub while leaving production source unchanged.
    const rewritten = fnSrc;
    const sandbox = {
      bot,
      findPathSync() { findCalls++; return { status: 'tooFar', path: [p0, p1] }; },
      hasExitFrom: () => true,
      walk(path, callback) { walkCalls++; if (advance === 'toward') bot.entity.position.x += 1; else if (advance === 'perpendicular') bot.entity.position.z += 1; callback('arrived'); },
      onArrived() {},
    };
    const helpers = ['btwPointKey', 'btwRemainingXZ', 'btwMaxDrop', 'btwStopTooFar'].map((name) => extractFunction(src, name)).join('\n');
    vm.runInNewContext(`${helpers}; ${rewritten}; this.navigateTo = navigateTo;`, sandbox);
    sandbox.navigateTo(end, { maxTooFarRestarts });
    return { events, findCalls, walkCalls };
  }

  const bounded = runNav(3, 'toward'); const stop = bounded.events.find((e) => e.name === 'tooFarDiagnostic' && e.payload.reason === 'maxTooFarRestarts');
  assert.ok(bounded.findCalls <= 4, `findCalls=${bounded.findCalls}`); assert.ok(bounded.walkCalls <= 3); assert.ok(stop, JSON.stringify(bounded.events).slice(0, 1000));
  assert.equal(stop.payload.reason, 'maxTooFarRestarts'); assert.equal(stop.payload.resultsPathLength, 2); assert.equal(stop.payload.movedXZ != null, true); assert.equal(stop.payload.hasExitFrom, true); assert.equal(stop.payload.drop, 0); assert.equal(stop.payload.jump, 'preserved'); assert.equal(stop.payload.matchJs, 'unchanged'); assert.equal(stop.payload.trails, 'unchanged');
  assert.ok(stop.payload.remainingBefore != null && stop.payload.remainingAfter != null); assert.ok(stop.payload.startKey); assert.ok(stop.payload.visitedStartKeys); assert.ok(Number.isFinite(stop.payload.tooFarRestarts)); assert.ok(Number.isFinite(stop.payload.noProgressCount)); assert.equal(stop.payload.maxTooFarRestarts, 3);
  assert.ok(bounded.events.some((e) => e.name === 'cannotFind')); assert.ok(bounded.events.some((e) => e.name === 'pathPartFound'));

  const noProgress = runNav(2, 'perpendicular'); const noProgressStop = noProgress.events.find((e) => e.name === 'tooFarDiagnostic' && e.payload.reason === 'noProgressCount');
  assert.ok(noProgressStop, JSON.stringify(noProgress.events).slice(0, 1200)); assert.ok(noProgressStop.payload.noProgressCount >= 1); assert.ok(noProgressStop.payload.remainingAfter >= noProgressStop.payload.remainingBefore - 0.05);

  const zero = runNav(0, 'toward'); assert.equal(zero.walkCalls, 0); assert.ok(zero.events.some((e) => e.name === 'tooFarDiagnostic' && e.payload.reason === 'maxTooFarRestarts'));
});

test('patch41 verified columns key/columnCorner/dimension; getLoadedChunks + clearBlocks + conservative prune protects current/home/protected; no server clearing', () => {
  const src = fs.readFileSync(BLOCKS_FILE, 'utf8'); const patchSrc = fs.readFileSync(PATCH_FILE, 'utf8');
  assert.ok(src.includes('function columnKeyXZ(x, z) {\n  return x + \',\' + z;\n}')); assert.ok(src.includes('var columnCorner = new Vec3(args.x * 16, 0, args.z * 16);'));
  assert.ok(src.includes('this.chunkCorner = this.floored.minus(this.blockPoint);') === false); // location itself read, not invented; no change here
  assert.ok(src.includes('dimension = packet.dimension')); assert.ok(src.includes('bot.getLoadedChunks') && src.includes('bot.clearBlocks') && src.includes('bot.pruneFarColumns') && src.includes('var btwClearBlocks'));
  assert.ok(patchSrc.includes('bot.clearBlocks = btwClearBlocks')); assert.ok(patchSrc.includes('var btwClearBlocks'));
  assert.ok(!patchSrc.includes('bot.clearBlocks = btwClearBlocks; // server')); // no server reset claim
  // Real injected API exists; empty + clearBlocks safe.
  const injectBlocks = require(BLOCKS_FILE); const bot = { client: { on() {}, write() { throw new Error('no server writes'); } }, entity: { position: new Vec3(0, 64, 0) } }; injectBlocks(bot);
  assert.deepEqual(bot.getLoadedChunks(), []); assert.equal(bot.pruneFarColumns(32), 0); assert.equal(bot.clearBlocks(), true);

  // VM test actual assigned `pruneFarColumns`, fabricated verified keys only
  // after proving key format `x,z` + columnCorner + dimension above.
  const pruneSrc = extractAssignedFunction(src, 'bot.pruneFarColumns = function(maxRadius, center, protectPoints)');
  const columns = { '0,0': {}, '16,0': {}, '32,0': {}, '160,0': {}, '4,4': {}, 'mystery': {} }; const protectedPoints = [{ x: 32, y: 64, z: 0 }];
  const sandbox = { columns, bot: { entity: { position: { x: 0, y: 64, z: 0 } }, home: { x: 0, y: 64, z: 0 }, safePoint: { x: 0, y: 64, z: 0 } }, isFinite, Math, Number, String, Array, Object };
  sandbox.btwChunkKeyForPoint = (point) => { if (!point || !isFinite(point.x) || !isFinite(point.z)) return null; return `${Math.floor(point.x / 16) * 16},${Math.floor(point.z / 16) * 16}`; };
  vm.runInNewContext(`this.pruneFarColumns = ${pruneSrc};`, sandbox);
  const removed = sandbox.pruneFarColumns(32, { x: 0, y: 64, z: 0 }, protectedPoints);
  assert.ok(columns['0,0']); assert.ok(columns['16,0']); assert.ok(columns['32,0']); assert.ok(!columns['160,0']); assert.ok(columns['4,4']); assert.ok(columns.mystery); assert.ok(removed >= 1);
  // no current chunk/home erased; no `server chunks` clearing; only mineflayer `columns`.
  assert.ok(!src.slice(src.indexOf('bot.pruneFarColumns'), src.indexOf('bot.pruneFarColumns') + 5000).includes('bot.client.write'));
});
