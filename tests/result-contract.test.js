'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  ok,
  fail,
  isRetryable,
  CODE_TABLE,
  RETRYABLE_BY_CODE,
} = require('../skills/result');

const REQUIRED_CODES = [
  'DOOR_NOT_FOUND',
  'DOOR_CLICK_NO_EFFECT',
  'DOOR_TIMEOUT',
  'DOOR_ALREADY_OPEN',
  'WATER_NO_SHORE',
  'WATER_ESCAPE_FAILED',
  'PATH_OBSTRUCTED',
  'OUT_OF_REACH',
  'STALE_LIFE',
  'NO_NAVIGATION',
  'PACKET_INVALID',
  'NO_CLIENT',
  'NO_BOT_POSITION',
  'BLOCK_NOT_LOADED',
];

const REQUIRED_RETRYABLE = {
  DOOR_NOT_FOUND: false,
  DOOR_CLICK_NO_EFFECT: true,
  DOOR_TIMEOUT: true,
  DOOR_ALREADY_OPEN: false,
  WATER_NO_SHORE: false,
  WATER_ESCAPE_FAILED: true,
  PATH_OBSTRUCTED: true,
  OUT_OF_REACH: false,
  STALE_LIFE: false,
  NO_NAVIGATION: false,
  PACKET_INVALID: false,
  NO_CLIENT: false,
  NO_BOT_POSITION: false,
  BLOCK_NOT_LOADED: false,
};

test('ok(data) returns { ok:true,data } without adding reason or reason:null', () => {
  const data = { value: 42 };
  const result = ok(data);
  assert.deepEqual(result, { ok: true, data });
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'reason'), false);
});

test("ok(data,'x') adds reason only when passed", () => {
  assert.deepEqual(ok({ a: 1 }, 'x'), { ok: true, data: { a: 1 }, reason: 'x' });
  assert.deepEqual(ok(null, ''), { ok: true, data: null, reason: '' });
  assert.equal(Object.prototype.hasOwnProperty.call(ok(1, null), 'reason'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(ok(1, undefined), 'reason'), false);
});

test('CODE_TABLE and RETRYABLE_BY_CODE contain exactly the required 14 known codes', () => {
  assert.equal(REQUIRED_CODES.length, 14);
  assert.deepEqual(Object.keys(RETRYABLE_BY_CODE).sort(), [...REQUIRED_CODES].sort());
  assert.deepEqual(RETRYABLE_BY_CODE, REQUIRED_RETRYABLE);
  assert.deepEqual(Object.keys(CODE_TABLE).sort(), [...REQUIRED_CODES].sort());
  for (const code of REQUIRED_CODES) {
    assert.equal(CODE_TABLE[code].retryable, REQUIRED_RETRYABLE[code], code);
    assert.equal(RETRYABLE_BY_CODE[code], REQUIRED_RETRYABLE[code], code);
  }
});

test('fail() returns code/reason/retryable/data and retryable comes only from table', () => {
  const data = { detail: 'x' };
  for (const code of REQUIRED_CODES) {
    let result;
    assert.doesNotThrow(() => { result = fail(code, `reason:${code}`, data); }, code);
    assert.equal(result.ok, false, code);
    assert.equal(result.code, code, code);
    assert.equal(result.reason, `reason:${code}`, code);
    assert.equal(typeof result.retryable, 'boolean', code);
    assert.equal(result.retryable, REQUIRED_RETRYABLE[code], code);
    assert.equal(result.retryable, isRetryable(code), code);
    assert.equal(result.data, data, code);
  }
});

test('fail(PACKET_INVALID,...) never throws on known code; unknown code throws result.fail unknown code', () => {
  assert.doesNotThrow(() => fail('PACKET_INVALID', 'invalid packet', { x: null }));
  assert.throws(() => fail('UNKNOWN_CODE', 'x', {}), /unknown code/);
  assert.throws(() => fail('UNKNOWN_CODE', 'x', {}), /result\.fail: unknown code/);
  assert.throws(() => fail('UNKNOWN_CODE', 'x', {}), /UNKNOWN_CODE/);
});

test('isRetryable returns true/false for known codes and false for unknown', () => {
  assert.equal(isRetryable('DOOR_CLICK_NO_EFFECT'), true);
  assert.equal(isRetryable('DOOR_TIMEOUT'), true);
  assert.equal(isRetryable('PATH_OBSTRUCTED'), true);
  assert.equal(isRetryable('WATER_ESCAPE_FAILED'), true);
  assert.equal(isRetryable('DOOR_NOT_FOUND'), false);
  assert.equal(isRetryable('OUT_OF_REACH'), false);
  assert.equal(isRetryable('PACKET_INVALID'), false);
  assert.equal(isRetryable('UNKNOWN_CODE'), false);
  assert.equal(isRetryable(''), false);
  assert.equal(isRetryable(null), false);
  assert.equal(isRetryable(undefined), false);
  assert.equal(isRetryable('toString'), false);
});
