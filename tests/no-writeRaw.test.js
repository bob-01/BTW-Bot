'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

function jsFiles(dir, out) {
  const list = out || [];
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'logs' || name === 'dumps') continue;
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) jsFiles(full, list);
    else if (name.endsWith('.js')) list.push(full);
  }
  return list;
}

test('hard line: no bot.writeRaw calls anywhere; game packets use bot.client.write', () => {
  const root = path.join(__dirname, '..');
  const offenders = [];
  for (const file of jsFiles(root)) {
    const src = fs.readFileSync(file, 'utf8');
    if (/bot\.writeRaw\s*\(/.test(src)) offenders.push(file);
  }
  assert.deepEqual(offenders, []);
});
