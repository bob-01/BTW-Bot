'use strict';

// Persistent cells that have actually been walked. Keys are "x,floor(y),z".
const fs = require('fs');
const path = require('path');

const DEFAULT_FILE = path.join(__dirname, 'trails.json');
const SAVE_EVERY_MS = 5000;
const MAX_POINTS = 50000;

let trailsPath = DEFAULT_FILE;
let sharedTrails = Object.create(null);
let dirty = false;
let lastSave = 0;

function floorInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.floor(n) : 0;
}

function key(x, y, z) {
  return `${floorInt(x)},${floorInt(y)},${floorInt(z)}`;
}

function keyFromPosition(pos) {
  if (!pos) return null;
  return key(pos.x, pos.y, pos.z);
}

function cellFromKey(k) {
  const parts = String(k).split(',').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return [floorInt(parts[0]), floorInt(parts[1]), floorInt(parts[2])];
}

function readPoints(file, out) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return; }
  if (!raw) return;

  if (Array.isArray(raw)) {
    for (const p of raw) addPoint(out, p);
    return;
  }

  const points = raw.points || raw.cells || raw;
  if (Array.isArray(points)) {
    for (const p of points) addPoint(out, p);
  } else if (points && typeof points === 'object') {
    for (const k of Object.keys(points)) {
      const cell = cellFromKey(k);
      if (cell) out[key(cell[0], cell[1], cell[2])] = 1;
    }
  }
}

function addPoint(out, p) {
  if (Array.isArray(p)) {
    if (p.length >= 3) out[key(p[0], p[1], p[2])] = 1;
    return;
  }
  const k = keyFromPosition(p);
  if (k) out[k] = 1;
}

function attach(bot, file) {
  trailsPath = file || DEFAULT_FILE;
  sharedTrails = Object.create(null);
  if (bot && bot.navigate) bot.navigate.trails = sharedTrails;
  readPoints(trailsPath, sharedTrails);
  dirty = false;
  lastSave = Date.now();
  return sharedTrails;
}

function recordPosition(pos) {
  const k = keyFromPosition(pos);
  if (!k) return false;
  if (sharedTrails[k]) return false;
  sharedTrails[k] = 1;
  if (Object.keys(sharedTrails).length > MAX_POINTS) {
    // Keep memory bounded; old saved cells remain on disk if already flushed.
    const keys = Object.keys(sharedTrails);
    for (let i = 0; i < keys.length - MAX_POINTS; i++) delete sharedTrails[keys[i]];
  }
  dirty = true;
  return true;
}

function scanBot(bot) {
  if (!bot || !bot.entity || !bot.entity.position) return;
  recordPosition(bot.entity.position);
  const entities = bot.entities || {};
  for (const id of Object.keys(entities)) {
    const e = entities[id];
    if (!e || !e.position || e === bot.entity) continue;
    const type = String(e.type || '').toLowerCase();
    if (type !== 'mob' && type !== 'animal') continue; // not players/items/drops
    recordPosition(e.position);
  }
  persist();
}

function persist(force) {
  if (!dirty && !force) return false;
  const now = Date.now();
  if (!force && now - lastSave < SAVE_EVERY_MS) return false;
  if (!sharedTrails) return false;
  const points = Object.keys(sharedTrails)
    .map(cellFromKey)
    .filter(Boolean)
    .slice(-MAX_POINTS);

  try {
    fs.mkdirSync(path.dirname(trailsPath), { recursive: true });
    const tmp = `${trailsPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, points }, null, 0));
    fs.renameSync(tmp, trailsPath);
    dirty = false;
    lastSave = now;
    return true;
  } catch (err) {
    // Try a plain overwrite for filesystems where rename-over-existing fails.
    try {
      fs.writeFileSync(trailsPath, JSON.stringify({ version: 1, points }));
      dirty = false;
      lastSave = now;
      return true;
    } catch (_) {
      return false;
    }
  }
}

function reset(file) {
  trailsPath = file || DEFAULT_FILE;
  sharedTrails = Object.create(null);
  dirty = false;
  lastSave = 0;
}

/*
 * clear — cancel cached trails for a new life. Unlike reset(), this keeps the
 * current file path. No home/safePoint data is touched. Persistence is optional:
 * respawn must not let old-life trail discounts influence A* in memory; writing
 * an empty cache keeps a later process restart from reviving stale cells.
 */
function clear(options) {
  const o = options || {};
  const attachedTrails = sharedTrails;
  for (const k of Object.keys(attachedTrails)) delete attachedTrails[k];
  // clearResourceCaches may pass a separate navigate.trails object in tests or
  // by an embedder; clear it too when it is not sharedTrails.
  if (o.trails && o.trails !== attachedTrails) {
    for (const k of Object.keys(o.trails)) delete o.trails[k];
  }
  dirty = o.persist === false ? false : true;
  if (o.persist === false) return true;
  // persist(force) would write current (empty) cells; use it directly. Failure
  // is swallowed by persist(), matching trails' existing non-fatal contract.
  persist(true);
  return true;
}

module.exports = {
  attach, scanBot, recordPosition, persist, reset, clear, key, keyFromPosition,
  cellFromKey, DEFAULT_FILE,
};
