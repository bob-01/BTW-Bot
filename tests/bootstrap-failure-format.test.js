'use strict';

// index.js is a side-effect monolith (starts the bot), so it is not requireable
// offline. This test extracts the real formatBootstrapAnswer source and runs it
// with stubbed closure variables: behavior is pinned, not just text presence.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function loadFormatBootstrapAnswer() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const start = src.indexOf('const formatBootstrapAnswer = (started) => {');
  assert.ok(start >= 0, 'formatBootstrapAnswer found in index.js');
  const end = src.indexOf('const runBootstrapOnce', start);
  assert.ok(end > start, 'formatBootstrapAnswer is bounded before runBootstrapOnce');
  const fnSrc = src.slice(start, end);
  const logs = [];
  const factory = new Function(
    'log', 'safePoint', 'bootstrapHomeExists', 'forage', 'foragePhase',
    `${fnSrc}; return formatBootstrapAnswer;`,
  );
  const format = factory(
    (line) => logs.push(String(line)), // normal log() sink (watch output)
    null,
    () => false,
    false,
    'off',
  );
  return { logs, format };
}

test('!start bootstrap_failed: chat answer carries the message, full stack goes only to log()', () => {
  const { logs, format } = loadFormatBootstrapAnswer();
  const stack = 'Error: boom\n    at collectShaftsFromLog (C:\\Games\\BTW-BOT\\skills\\bootstrap.js:1460:11)\n    at runBootstrap (C:\\Games\\BTW-BOT\\skills\\bootstrap.js:1858:9)';
  const answer = format({ ok: false, reason: 'bootstrap_failed', data: { message: 'boom', stack } });

  assert.ok(answer.includes('bootstrap_failed'), answer);
  assert.ok(answer.includes('boom'), `message missing: ${answer}`); // cause is visible in chat
  assert.ok(answer.startsWith('BOOTSTRAP: не завершён — bootstrap_failed: boom'), answer); // short, no stack
  assert.ok(!answer.includes('    at '), 'stack must not be pasted into chat');
  assert.equal(logs.length, 1);
  assert.ok(logs[0].includes(stack), 'full stack emitted through log()');
});

test('!start bootstrap_failed without message/stack keeps the old answer and logs nothing', () => {
  const { logs, format } = loadFormatBootstrapAnswer();
  const answer = format({ ok: false, reason: 'bootstrap_failed', data: {} });
  assert.equal(answer, 'BOOTSTRAP: не завершён — bootstrap_failed. Живая проверка в мире не выполнена.');
  assert.equal(logs.length, 0);
});

test('!start other failure reasons are unchanged; their stack is never logged', () => {
  const { logs, format } = loadFormatBootstrapAnswer();
  const plain = format({ ok: false, reason: 'hand_not_empty', data: { message: 'x', stack: 'Error: x' } });
  assert.equal(plain, 'BOOTSTRAP: не завершён — hand_not_empty. Живая проверка в мире не выполнена.');

  const withBlocker = format({ ok: false, reason: 'no_verified_log_tool', data: { blocker: 'sticks_min_2' } });
  assert.equal(withBlocker, 'BOOTSTRAP: не завершён — no_verified_log_tool; blocker=sticks_min_2. Живая проверка в мире не выполнена.');

  const craftBlocker = format({ ok: false, reason: 'craft_not_confirmed', data: { craft: { data: { blocker: 'grid_busy' } } } });
  assert.equal(craftBlocker, 'BOOTSTRAP: не завершён — craft_not_confirmed; blocker=grid_busy. Живая проверка в мире не выполнена.');

  assert.equal(logs.length, 0);
});

test('!start shafts_not_collected stays a one-liner; summary/history are not dumped into chat', () => {
  const { logs, format } = loadFormatBootstrapAnswer();
  const answer = format({
    ok: false, reason: 'shafts_not_collected',
    data: {
      summary: 'shafts_not_collected: kind=no_block_change hits=2 changed=0 air=0 shafts=0',
      history: [{ logHits: [{ blockBefore: { type: 17 }, blockAfter: { type: 17 } }, {}] }],
    },
  });
  assert.equal(answer, 'BOOTSTRAP: не завершён — shafts_not_collected. Живая проверка в мире не выполнена.');
  assert.ok(!answer.includes('kind=') && !answer.includes('blockBefore'), answer);
  assert.equal(logs.length, 0);
});
