'use strict';

/**
 * Персистентное предполагаемое состояние двери #1036 (lower.metadata, бит 0x04).
 * Сброс только снаружи через reset() (invalidateLife). Не хранит ссылку на bot.
 */

function isOpenMeta(meta) {
  return meta != null && (meta & 0x04) !== 0;
}

function shouldObserveMeta(oldMeta, newMeta) {
  if (newMeta == null) return false;
  if (oldMeta == null) return true;
  return isOpenMeta(oldMeta) !== isOpenMeta(newMeta);
}

function shouldReconcileStaleMeta(oldMeta, newMeta, opts) {
  if (newMeta == null) return false;
  if (oldMeta == null) return false; // handled by shouldObserveMeta
  if (isOpenMeta(oldMeta) !== isOpenMeta(newMeta)) return false; // bit change goes via shouldObserveMeta
  const o = opts || {};
  const lastClickAt = Number(o.lastClickAt) || 0;
  const now = Number.isFinite(o.now) ? Number(o.now) : Date.now();
  const graceMs = Number.isFinite(o.graceMs) ? Number(o.graceMs) : 2000;
  // true only outside grace window after our click; inside grace treated as echo/no-op
  return !(lastClickAt > 0 && now - lastClickAt < graceMs);
}

function createDoorState() {
  let assumed = null; // true=open, false=closed, null=unknown

  return {
    reset() {
      assumed = null;
    },
    get assumed() {
      return assumed;
    },
    isOpen(meta) {
      if (assumed === null) {
        if (meta != null) assumed = isOpenMeta(meta);
      }
      return assumed === true;
    },
    observe(meta) {
      if (meta == null) return;
      assumed = isOpenMeta(meta);
    },
    afterClick(intent) {
      if (intent === 'open') assumed = true;
      else if (intent === 'close') assumed = false;
    },
  };
}

function createClickGate(minMs) {
  const interval = Number(minMs) > 0 ? Number(minMs) : 1500;
  const last = { open: 0, close: 0 };
  return {
    shouldSend(intent, at) {
      const now = Number(at) || 0;
      const key = intent === 'close' ? 'close' : 'open';
      const lastAt = last[key] || 0;
      const sinceMs = lastAt > 0 ? now - lastAt : Number.POSITIVE_INFINITY;
      if (sinceMs < interval) return false;
      return true;
    },
    mark(intent, at) {
      const now = Number(at) || 0;
      const key = intent === 'close' ? 'close' : 'open';
      last[key] = now;
    },
    lastAt(intent) {
      const key = intent === 'close' ? 'close' : 'open';
      return last[key] || 0;
    },
  };
}

/**
 * intent='open' блокирует клик если уже открыта (openNow===true).
 * intent='close' блокирует клик если уже закрыта (openNow===false).
 */
function shouldSendIntent(intent, openNow) {
  if (intent === 'open' && openNow === true) return false;
  if (intent === 'close' && openNow === false) return false;
  return true;
}

module.exports = {
  isOpenMeta,
  shouldObserveMeta,
  shouldReconcileStaleMeta,
  createDoorState,
  createClickGate,
  shouldSendIntent,
};
