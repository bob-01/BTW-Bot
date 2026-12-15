'use strict';

/*
 * Аддитивный результат для новых атомарных навыков.
 * Старые навыки продолжают возвращать свой прежний контракт.
 */

const CODE_TABLE = Object.freeze({
  DOOR_NOT_FOUND: Object.freeze({ retryable: false }),
  DOOR_CLICK_NO_EFFECT: Object.freeze({ retryable: true }),
  DOOR_TIMEOUT: Object.freeze({ retryable: true }),
  DOOR_ALREADY_OPEN: Object.freeze({ retryable: false }),

  WATER_NO_SHORE: Object.freeze({ retryable: false }),
  WATER_ESCAPE_FAILED: Object.freeze({ retryable: true }),

  PATH_OBSTRUCTED: Object.freeze({ retryable: true }),
  OUT_OF_REACH: Object.freeze({ retryable: false }),
  STALE_LIFE: Object.freeze({ retryable: false }),
  NO_NAVIGATION: Object.freeze({ retryable: false }),

  PACKET_INVALID: Object.freeze({ retryable: false }),
  NO_CLIENT: Object.freeze({ retryable: false }),
  NO_BOT_POSITION: Object.freeze({ retryable: false }),
  BLOCK_NOT_LOADED: Object.freeze({ retryable: false }),
});

const RETRYABLE_BY_CODE = Object.freeze(Object.keys(CODE_TABLE).reduce((acc, code) => {
  acc[code] = CODE_TABLE[code].retryable;
  return acc;
}, {}));

function ok(data, reason) {
  const result = { ok: true, data };
  if (reason !== undefined && reason !== null) result.reason = reason;
  return result;
}

function fail(code, reason, data) {
  if (!Object.prototype.hasOwnProperty.call(RETRYABLE_BY_CODE, code)) {
    throw new Error(`result.fail: unknown code ${String(code)}`);
  }
  return {
    ok: false,
    code,
    reason,
    retryable: RETRYABLE_BY_CODE[code],
    data,
  };
}

function isRetryable(code) {
  if (code == null) return false;
  return Object.prototype.hasOwnProperty.call(RETRYABLE_BY_CODE, code) && RETRYABLE_BY_CODE[code] === true;
}

module.exports = {
  ok,
  fail,
  isRetryable,
  CODE_TABLE,
  RETRYABLE_BY_CODE,
};
