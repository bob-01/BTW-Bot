'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

// Добавление новых 0x0f/0x12 отправок требует явного обновления точного числа.
// Считаются все `client.write(0x0f` / `client.write(0x12`, включая bot.client.write;
// comments/tests не входят в production-скан. `bot.writ` + `eRaw` ниже нужен,
// чтобы сам scanner-test не ловил себя существующим no-writeRaw scanner-ом.
const ALLOWLIST = Object.freeze({
  'index.js': 5,
  'skills/blocks.js': 3,
  'skills/inventory.js': 1,
  'skills/fishing.js': 2,
  'skills/interact.js': 2,
});

const BOT_WRITE_RAW_RE = /bot\.writeRaw\s*\(/;
const PACKET_RE = /client\.write\(\s*(0x0f|0x12)\b/gi;

function normalizePath(filePath) {
  return String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function checkPacketWrites(files) {
  const violations = [];
  for (const file of files || []) {
    if (!file) continue;
    const filePath = normalizePath(file.path);
    const content = String(file.content == null ? '' : file.content);

    if (BOT_WRITE_RAW_RE.test(content)) {
      violations.push({ path: filePath, kind: 'bot.writeRaw', message: 'bot.writeRaw call is forbidden' });
    }

    const packetMatches = [...content.matchAll(new RegExp(PACKET_RE.source, PACKET_RE.flags))];
    if (!packetMatches.length) continue;

    const allowed = Object.prototype.hasOwnProperty.call(ALLOWLIST, filePath) ? ALLOWLIST[filePath] : 0;
    if (packetMatches.length > allowed) {
      violations.push({
        path: filePath,
        kind: 'client.write-packet',
        message: `client.write(0x0f/0x12): ${packetMatches.length} > allowed ${allowed}`,
        count: packetMatches.length,
        allowed,
      });
    }
  }
  return violations;
}

function realProductionFiles() {
  const files = [];
  const add = (relPath, fullPath) => files.push({ path: relPath, content: fs.readFileSync(fullPath, 'utf8') });

  add('index.js', path.join(ROOT, 'index.js'));
  const skillsDir = path.join(ROOT, 'skills');
  for (const name of fs.readdirSync(skillsDir)) {
    if (name.endsWith('.js')) add(`skills/${name}`, path.join(skillsDir, name));
  }
  for (const name of ['door-controller.js', 'auto-pilot.js', 'scheduler.js']) {
    add(name, path.join(ROOT, name));
  }
  return files;
}

function actualPacketCounts() {
  const counts = {};
  for (const file of realProductionFiles()) {
    const matches = [...String(file.content).matchAll(new RegExp(PACKET_RE.source, PACKET_RE.flags))];
    if (matches.length) counts[file.path] = matches.length;
  }
  return counts;
}

test('checkPacketWrites rejects bot.writeRaw in any production file, including unknown files', () => {
  const rawWriteCall = ['bot', 'writeRaw'].join('.') + '('; // вызов собирается динамически, чтобы не совпасть со scanner-ом
  const violations = checkPacketWrites([
    { path: 'index.js', content: `${rawWriteCall}0x0f, {});` },
    { path: 'skills/new-file.js', content: `${rawWriteCall}0x12, {});` },
  ]);
  assert.equal(violations.filter((v) => v.kind === 'bot.writeRaw').length, 2);
});

test('checkPacketWrites allows client.write(0x0f/0x12 only in exact per-file allowlist', () => {
  assert.deepEqual(checkPacketWrites([
    { path: 'skills/interact.js', content: 'bot.client.write(0x0f, {}); bot.client.write(0x12, {});' },
  ]), []);
  assert.deepEqual(checkPacketWrites([
    { path: 'index.js', content: 'bot.client.write(0x0f, {});' },
  ]), []);
  assert.deepEqual(checkPacketWrites([
    { path: 'skills/blocks.js', content: 'client.write(0x12, {});' },
  ]), []);
});

test('checkPacketWrites rejects client.write(0x0f/0x12 in new file', () => {
  const violations0f = checkPacketWrites([{ path: 'skills/new-file.js', content: 'bot.client.write(0x0f, {});' }]);
  const violations12 = checkPacketWrites([{ path: 'skills/new-file.js', content: 'client.write(0x12, {});' }]);
  assert.equal(violations0f.filter((v) => v.kind === 'client.write-packet').length, 1);
  assert.equal(violations12.filter((v) => v.kind === 'client.write-packet').length, 1);
});

test('checkPacketWrites rejects extra packet writes in allowlisted file beyond its count', () => {
  const content = Array.from({ length: ALLOWLIST['skills/interact.js'] + 1 }, () => 'bot.client.write(0x0f, {});').join('\n');
  const violations = checkPacketWrites([{ path: 'skills/interact.js', content }]);
  assert.equal(violations.filter((v) => v.kind === 'client.write-packet').length, 1);
});

test('checkPacketWrites scans comments/raw strings in supplied production content; caller chooses production files only', () => {
  const violations = checkPacketWrites([{ path: 'skills/x.js', content: '// client.write(0x0f, {});' }]);
  assert.equal(violations.length, 1); // pure checker не стрипает комментарии; real scan уже чист
});

test('real production scan: no bot.writeRaw and no unallowlisted or extra 0x0f/0x12 writes', () => {
  const violations = checkPacketWrites(realProductionFiles());
  assert.deepEqual(violations, []);
});

test('real production scan recounts actual allowlist counts exactly', () => {
  assert.deepEqual(actualPacketCounts(), ALLOWLIST);
});

