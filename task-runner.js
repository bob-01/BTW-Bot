'use strict';

/**
 * TaskRunner — single active task + AbortSignal cancellation + preemption.
 *
 * Result shape: { status:'ok'|'fail'|'preempted', reason?, data? }.
 * Existing skills keep { ok, reason?, data? }; use `toSkill` to adapt.
 * Preemption never throws, never sends raw packets, never calls bot.toss,
 * never kicks the server, never calls process.exit. `stopActive` (bot wiring)
 * is injected; default `makeBotStopActive(bot)` uses verified existing APIs:
 * bot.navigate.stop('preempted'), bot.clearControlStates, bot.deactivateItem.
 */

class TaskRunner {
  constructor(options = {}) {
    this.activeTask = null;
    this._stopActive = typeof options.stopActive === 'function' ? options.stopActive : null;
    this._makeController = options.makeController || (() => new AbortController());
    this._nextToken = 1;
  }

  isBusy(name) {
    if (!this.activeTask) return false;
    return name == null ? true : this.activeTask.name === name;
  }

  acquire(name, options = {}) {
    const taskName = String(name || 'task');
    if (this.activeTask) return { status: 'fail', reason: 'busy', data: { activeTask: this._taskInfo(this.activeTask) } };
    const controller = this._makeController();
    const token = { id: this._nextToken++, name: taskName, controller };
    const active = {
      name: taskName,
      token,
      controller,
      signal: controller.signal,
      startedAt: Date.now(),
      lifeEpoch: options.lifeEpoch,
      preemptedBy: null,
      reason: null,
    };
    this.activeTask = active;
    return { status: 'ok', name: taskName, token, controller, signal: controller.signal };
  }

  release(token) {
    if (!token) return false;
    const current = this.activeTask;
    if (!current || current.token !== token) return false;
    this.activeTask = null;
    return true;
  }

  async start(name, runFn, options = {}) {
    const taskName = String(name || 'task');
    const runner = this;
    const o = options || {};
    let pending = null;

    if (this.activeTask && o.preempt === true) {
      await this.preempt(taskName, o.reason || 'preempted');
    } else if (this.activeTask) {
      return { status: 'fail', reason: 'busy', data: { activeTask: this._taskInfo(this.activeTask) } };
    }

    const acquired = this.acquire(taskName, o);
    if (acquired.status !== 'ok') return acquired;
    const active = this.activeTask;
    const { controller, token, signal } = acquired;
    let externalOnAbort = null;
    let externalSignal = null;

    if (o.signal) {
      externalSignal = o.signal;
      if (externalSignal.aborted) controller.abort(externalSignal.reason || 'preempted');
      externalOnAbort = () => controller.abort(externalSignal.reason || 'preempted');
      if (typeof externalSignal.addEventListener === 'function') externalSignal.addEventListener('abort', externalOnAbort, { once: true });
    }

    const preemptedResult = (reason, data) => ({ status: 'preempted', reason: reason || active.reason || 'preempted', data });
    const failedResult = (reason, data) => ({ status: 'fail', reason: reason || 'fail', data });
    const checkStale = (stage) => {
      if (signal.aborted) return preemptedResult(active.reason || 'preempted', { stage });
      if (o.lifeEpoch != null) {
        let current = null;
        try { current = typeof o.getLifeEpoch === 'function' ? Number(o.getLifeEpoch()) : Number(o.lifeEpoch); } catch (_) { current = -1; }
        if (current != null && Number(current) !== Number(o.lifeEpoch)) return { status: 'fail', reason: 'stale_life', data: { stage, epoch: Number(o.lifeEpoch), currentEpoch: current } };
      }
      try { if (typeof o.isCancelled === 'function' && o.isCancelled(stage)) return { status: 'preempted', reason: 'cancelled', data: { stage } }; } catch (_) { return { status: 'fail', reason: 'stale_life', data: { stage } }; }
      return null;
    };

    const toRunner = (result) => {
      if (result == null) return { status: 'ok' };
      if (result.status === 'ok' || result.status === 'fail' || result.status === 'preempted') return result;
      if (result.ok === true) return { status: 'ok', ...(result.data !== undefined ? { data: result.data } : {}) };
      if (result.ok === false) {
        if (result.reason === 'preempted') return preemptedResult(active.reason || result.reason, result.data);
        if (result.reason === 'cancelled' && signal.aborted) return preemptedResult(active.reason || 'preempted', result.data);
        if (result.reason === 'cancelled' && active.reason) return preemptedResult(active.reason, result.data);
        return failedResult(result.reason || 'fail', result.data);
      }
      return { status: 'ok', data: result };
    };

    const promise = (async () => {
      try {
        const result = await runFn({
          name: taskName,
          token,
          controller,
          signal,
          checkStale,
          sleep: (ms) => runner.sleep(ms, signal),
        });
        const normalized = toRunner(result);
        if (signal.aborted && normalized.status !== 'preempted') {
          return preemptedResult(active.reason || 'preempted', normalized.data);
        }
        return normalized;
      } catch (err) {
        if (signal.aborted) return preemptedResult(active.reason || 'preempted', { message: err && err.message });
        return failedResult(err && err.message ? err.message : 'error', { error: err && err.message ? err.message : String(err) });
      } finally {
        if (externalSignal && externalOnAbort && typeof externalSignal.removeEventListener === 'function') {
          externalSignal.removeEventListener('abort', externalOnAbort);
        }
        runner.release(token);
      }
    })();

    pending = promise;
    active.promise = pending;
    // The caller receives `promise`; internal cleanup never leaves a rejected
    // promise (all runFn rejections are converted above). No separate `.catch`
    // is required, but swallow stray rejections defensively.
    promise.catch(() => {});
    return promise;
  }

  async preempt(name, reason = 'preempted', data) {
    const current = this.activeTask;
    if (!current) return { status: 'preempted', reason: 'no_active_task', data };
    current.preemptedBy = name || null;
    current.reason = reason || 'preempted';
    try { current.controller.abort(reason || 'preempted'); } catch (_) {}
    if (this._stopActive) {
      try { await this._stopActive(current); } catch (_) {}
    } else {
      // no bot injected; caller preemption is signal-only
    }
    const settlement = current.promise ? current.promise.catch(() => {}) : Promise.resolve();
    return settlement.then(() => ({ status: 'preempted', reason: current.reason || 'preempted', data: Object.assign({ preemptedBy: current.preemptedBy }, data || {}) }));
  }

  async stop(reason = 'stop', data) {
    return this.preempt('stop', reason, data);
  }

  sleep(ms, signal) {
    return signalSleep(ms, signal);
  }

  _taskInfo(task) {
    return task ? { name: task.name, startedAt: task.startedAt, lifeEpoch: task.lifeEpoch, preemptedBy: task.preemptedBy, reason: task.reason } : null;
  }
}

function signalSleep(ms, signal) {
  const delay = Number.isFinite(Number(ms)) && Number(ms) > 0 ? Number(ms) : 0;
  if (signal && signal.aborted) return Promise.resolve(false);
  if (delay === 0) return Promise.resolve(!signal || !signal.aborted);
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (value) => { if (done) return; done = true; if (timer) clearTimeout(timer); if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort); resolve(value); };
    const onAbort = () => finish(false);
    timer = setTimeout(() => finish(!signal || !signal.aborted), delay);
    if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function waitFor(predicate, timeoutMs, signal) {
  const end = Date.now() + (Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 1000);
  for (;;) {
    if (signal && signal.aborted) return 'preempted';
    let ok = false;
    try { ok = await predicate(); } catch (_) { ok = false; }
    if (signal && signal.aborted) return 'preempted';
    if (ok) return true;
    if (Date.now() >= end) return false;
    await signalSleep(Math.min(100, Math.max(0, end - Date.now())), signal);
  }
}

function toSkill(result) {
  if (!result) return { ok: true };
  if (result.status === 'ok') return Object.assign({ ok: true }, result.data !== undefined ? { data: result.data } : {}, result);
  if (result.ok === true || result.ok === false) return result;
  return {
    ok: false,
    reason: result.reason || (result.status === 'preempted' ? 'preempted' : 'fail'),
    ...(result.data !== undefined ? { data: result.data } : {}),
  };
}

function makeBotStopActive(bot) {
  return async function stopActive() {
    try { if (bot && bot.navigate && typeof bot.navigate.stop === 'function') bot.navigate.stop('preempted'); } catch (_) {}
    try { if (bot && typeof bot.clearControlStates === 'function') bot.clearControlStates(); } catch (_) {}
    try { if (bot && typeof bot.deactivateItem === 'function') bot.deactivateItem(); } catch (_) {}
  };
}

module.exports = {
  TaskRunner,
  signalSleep,
  waitFor,
  toSkill,
  makeBotStopActive,
};
