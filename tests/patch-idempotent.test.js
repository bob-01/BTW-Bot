'use strict';

// Idempotency regression: the old greedy regex for readForgeModList swallowed
// readEntityProperties44/readBTWDebugInfo, and the guards re-added them plus
// their type-table lines on every run (hundreds of duplicates in protocol.js).
// Runs patch.js in an isolated sandbox so other tests' patch runs cannot race.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

function makeSandbox() {
  const tmpRoot = path.join(os.tmpdir(), 'opencode');
  fs.mkdirSync(tmpRoot, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(tmpRoot, 'patch-idem-'));
  fs.copyFileSync(path.join(ROOT, 'patch.js'), path.join(tmp, 'patch.js'));
  for (const f of ['client-patched.js', 'btw-block-names.json']) {
    const src = path.join(ROOT, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmp, f));
  }
  fs.cpSync(path.join(ROOT, 'node_modules'), path.join(tmp, 'node_modules'), { recursive: true });
  return tmp;
}

const runPatch = (cwd) => execFileSync(process.execPath, ['patch.js'], { cwd, stdio: 'ignore' });
const count = (text, needle) => text.split(needle).length - 1;

test('patch.js идемпотентен: второй прогон не меняет protocol.js, type-строки по одной', () => {
  const tmp = makeSandbox();
  try {
    const proto = path.join(tmp, 'node_modules', 'minecraft-protocol', 'lib', 'protocol.js');
    const blockJs = path.join(tmp, 'node_modules', 'mineflayer', 'lib', 'block.js');
    runPatch(tmp);
    const first = fs.readFileSync(proto, 'utf8');
    const firstBlock = fs.readFileSync(blockJs, 'utf8');
    runPatch(tmp); // второй прогон подряд
    const second = fs.readFileSync(proto, 'utf8');
    const secondBlock = fs.readFileSync(blockJs, 'utf8');

    assert.equal(second, first, 'второй node patch.js изменил protocol.js');
    assert.equal(secondBlock, firstBlock, 'второй node patch.js изменил block.js');
    assert.equal(count(secondBlock, 'var BTW_DEFAULT_FULL_RANGES'), 1);
    assert.equal(count(secondBlock, 'BTW_NEVER_SOLID.has(type)'), 1);
    assert.equal(count(second, "'btwDebugInfo': [readBTWDebugInfo"), 1);
    assert.equal(count(second, "'entityProperties44': [readEntityProperties44"), 1);
    assert.equal(count(second, "'forgeModList': [readForgeModList"), 1);
    assert.equal(count(second, 'function readForgeModList'), 1);
    assert.equal(count(second, 'function readEntityProperties44'), 1);
    assert.equal(count(second, 'function readBTWDebugInfo'), 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
