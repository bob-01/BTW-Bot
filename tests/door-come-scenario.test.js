'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('door come scenario (source scan): !come flow keeps doorOpenedByUs and close gets extra', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

  // closed door -> !come -> open, pass, close: ensureDoorOpen must not reset doorOpenedByUs
  const edoIdx = src.indexOf('const ensureDoorOpen = async () =>');
  assert.notEqual(edoIdx, -1);
  const edoEnd = src.indexOf('\n  const ensureDoorClosed', edoIdx);
  assert.notEqual(edoEnd, -1);
  const edoBlock = src.slice(edoIdx, edoEnd);
  assert.ok(!edoBlock.includes('doorOpenedByUs = false'), 'ensureDoorOpen must not reset doorOpenedByUs on already-open branch');
  assert.ok(edoBlock.includes('return true;'), 'ensureDoorOpen returns true when already open');

  // closeDoorWhenClear wrapper passes extra through
  assert.ok(src.includes("closeDoorWhenClear: (reason, extra) => closeDoorWhenClear(reason, extra)"), 'closeDoorWhenClear wrapper must forward extra');

  // external close while stale assumed=true -> next !come opens: reconcile branch in blockUpdate
  const buIdx = src.indexOf("bot.on('blockUpdate'");
  assert.notEqual(buIdx, -1);
  const buEnd = src.indexOf('\n  const doorClick', buIdx);
  assert.notEqual(buEnd, -1);
  const buBlock = src.slice(buIdx, buEnd);
  assert.ok(buBlock.includes('shouldReconcileStaleMeta'), 'blockUpdate has reconcile for stale meta (external close/update)');
  assert.ok(buBlock.includes('doorState.observe(lowerMeta)'), 'blockUpdate observes lowerMeta on reconcile');

  // doorClick uses doorState.isOpen and shouldSendIntent
  const dcIdx = src.indexOf('const doorClick');
  assert.notEqual(dcIdx, -1);
  const dcEnd = src.indexOf('\n  const ensureDoorOpen', dcIdx);
  assert.notEqual(dcEnd, -1);
  const dcBlock = src.slice(dcIdx, dcEnd);
  assert.ok(dcBlock.includes('doorState.isOpen'), 'doorClick consults doorState.isOpen');
  assert.ok(dcBlock.includes('shouldSendIntent'), 'doorClick uses shouldSendIntent before activate');
});
