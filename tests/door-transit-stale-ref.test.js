'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

test('door transit: hasCrossed prefers doorCrossedFlag and preserves ref when pending', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  // hasCrossed must short-circuit on doorCrossedFlag
  assert.match(
    src,
    /if\s*\(doorCrossedFlag\)\s*return\s*true\s*;/,
    'hasCrossed should return true immediately when doorCrossedFlag is set'
  );
  // setActive(false) keeps context when close is pending (watchdog needs it)
  assert.match(
    src,
    /setActive:\s*\(value\)\s*=>\s*\{[\s\S]*?if\s*\(value\s*===\s*true\)[\s\S]*?\}\s*else\s*\{[\s\S]*?doorClosePending[\s\S]*?doorTransitRef[\s\S]*?doorTransitEntering[\s\S]*?\}/,
    'setActive(false) should preserve doorTransitRef/doorTransitEntering when doorClosePending is true'
  );
  // setPending(false) clears stale transit context
  assert.match(
    src,
    /setPending:\s*\(value\)\s*=>\s*\{[\s\S]*?doorClosePending\s*=\s*value[\s\S]*?if\s*\(!value\)[\s\S]*?doorTransitRef\s*=\s*null[\s\S]*?doorTransitEntering\s*=\s*true[\s\S]*?\}/,
    'setPending(false) should clear doorTransitRef and doorTransitEntering'
  );
});
