'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('door foreign open (source scan): initially open door is not treated as ours', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

  // setActive(true) uses trusted meta from getDoorLowerBlock
  const setActiveIdx = src.indexOf('setActive: (value) =>');
  assert.notEqual(setActiveIdx, -1);
  const setActiveEnd = src.indexOf('\n    },\n    setCrossed', setActiveIdx);
  assert.notEqual(setActiveEnd, -1);
  const setActiveBlock = src.slice(setActiveIdx, setActiveEnd);
  assert.ok(setActiveBlock.includes('getDoorLowerBlock'), 'setActive should read trusted lower meta');
  assert.ok(setActiveBlock.includes('skillDoorState.isOpenMeta(meta)'), 'setActive sets doorWasInitiallyClosed from meta');
  assert.ok(setActiveBlock.includes('doorWasInitiallyClosed = false'), 'setActive sets doorWasInitiallyClosed false when meta null or open');

  // doorClick: do not mark openedByUs if door was open before click
  const dcIdx = src.indexOf('const doorClick');
  assert.notEqual(dcIdx, -1);
  const dcEnd = src.indexOf('\n  const ensureDoorOpen', dcIdx);
  assert.notEqual(dcEnd, -1);
  const dcBlock = src.slice(dcIdx, dcEnd);
  assert.ok(dcBlock.includes('doorOpenedByUs = false'), 'doorClick clears doorOpenedByUs when door was open before click');
  assert.ok(dcBlock.includes('isOpenMeta(beforeMeta)'), 'doorClick checks beforeMeta for open state');

  // door-controller: early opens behavior (current implementation)
  const dcSrc = fs.readFileSync(path.join(__dirname, '..', 'door-controller.js'), 'utf8');
  assert.ok(/const\s+openEarlyWide\b/.test(dcSrc) || /function\s+openEarlyWide\b/.test(dcSrc), 'door-controller defines openEarlyWide (current behavior)');
});
