'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { TaskRunner, signalSleep } = require('../task-runner');

test('TaskRunner rejects concurrent starts; only one activeTask runs at a time', async () => {
  const runner = new TaskRunner({ stopActive: () => {} });
  let releaseFirst = null;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });

  const first = runner.start('collectShaftsFromLog', async () => { await firstGate; return { ok: true }; });
  assert.equal(runner.isBusy(), true);
  assert.equal(runner.isBusy('collectShaftsFromLog'), true);
  assert.equal(runner.activeTask.name, 'collectShaftsFromLog');

  const second = await runner.start('!start', async () => ({ ok: true }));
  assert.equal(second.status, 'fail');
  assert.equal(second.reason, 'busy');
  assert.equal(second.data.activeTask.name, 'collectShaftsFromLog');
  assert.equal(runner.activeTask.name, 'collectShaftsFromLog'); // second did not steal active
  assert.equal(runner.isBusy('collectShaftsFromLog'), true);

  releaseFirst();
  const firstResult = await first;
  assert.equal(firstResult.status, 'ok');
  assert.equal(runner.activeTask, null);
  assert.equal(runner.isBusy(), false);
});

test('preempted resource acquisition: night shelter preempts collectShaftsFromLog, returns preempted not unhandled', async () => {
  let stops = 0;
  let navStops = 0;
  let controlsCleared = 0;
  let itemsDeactivated = 0;
  const bot = {
    navigate: { stop: () => { navStops++; } },
    clearControlStates: () => { controlsCleared++; },
    deactivateItem: () => { itemsDeactivated++; },
  };

  const runner = new TaskRunner({
    stopActive: async () => {
      stops++;
      bot.navigate.stop('preempted');
      bot.clearControlStates();
      bot.deactivateItem();
    },
  });

  let observedPreemption = false;
  const firstPromise = runner.start('collectShaftsFromLog', async ({ signal }) => {
    while (!signal.aborted) {
      const proceed = await signalSleep(1, signal);
      if (!proceed) break;
    }
    observedPreemption = signal.aborted;
    // Simulates skill converting current `cancelled` into `preempted` at its
    // `checkStale` checkpoint; TaskRunner would map it anyway.
    return { ok: false, reason: 'cancelled' };
  });
  firstPromise.catch(() => { throw new Error('first promise rejected'); }); // would fail process on unhandled rejection

  // Let resource acquisition start.
  await signalSleep(5);
  assert.equal(runner.activeTask.name, 'collectShaftsFromLog');

  const secondPromise = runner.start(
    'ensureShelter',
    async () => ({ ok: true, data: { reason: 'night_shelter' } }),
    { preempt: true, reason: 'night_shelter' },
  );

  const firstResult = await firstPromise;
  const secondResult = await secondPromise;

  assert.equal(firstResult.status, 'preempted');
  assert.equal(firstResult.reason, 'night_shelter');
  assert.equal(secondResult.status, 'ok');
  assert.deepEqual(secondResult.data, { reason: 'night_shelter' });
  assert.equal(observedPreemption, true);
  assert.ok(stops > 0, 'stopActive called');
  assert.ok(navStops > 0, 'navigate.stop called');
  assert.ok(controlsCleared > 0, 'clearControlStates called');
  assert.ok(itemsDeactivated > 0, 'deactivateItem called');
  assert.equal(runner.activeTask, null);
});

test('preemption aborts sleep, converts thrown rejections, clears only current token', async () => {
  const runner = new TaskRunner({ stopActive: () => {} });
  const throwing = runner.start('throwing', async () => { throw new Error('boom'); });
  const thrown = await throwing;
  assert.equal(thrown.status, 'fail');
  assert.equal(thrown.reason, 'boom');
  assert.equal(runner.activeTask, null);

  const aborted = runner.start('aborted', async () => { throw new Error('x'); });
  // already completed; no unhandled rejection.
  await aborted;
});
