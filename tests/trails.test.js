'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const trails = require('../trails');

function tmpFile(name) {
  const root = process.env.OPENCODE_TEMP ||
    (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode') : require('os').tmpdir());
  fs.mkdirSync(root, { recursive: true });
  return path.join(root, `${name}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
}

test('trails: координаты x,floor(y),z; запись, сохранение и чтение JSON', () => {
  const file = tmpFile('trails');
  trails.reset(file);
  const shared = trails.attach({ navigate: {} }, file);

  assert.equal(trails.recordPosition({ x: 4.9, y: 63.1, z: -7.2 }), true);
  assert.equal(shared[trails.key(4, 63, -8)], 1);
  assert.equal(shared[trails.key(4, 63, -8)], shared['4,63,-8']);
  assert.equal(trails.recordPosition({ x: 4.1, y: 63.9, z: -7.8 }), false, 'та же клетка');

  assert.equal(trails.persist(true), true);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.points, [[4, 63, -8]]);

  const shared2 = trails.attach({ navigate: {} }, file);
  assert.equal(shared2['4,63,-8'], 1);
});

test('trails: scanBot пишет бота и мобов/животных', () => {
  const file = tmpFile('trails-scan');
  trails.reset(file);
  const shared = trails.attach({ navigate: {} }, file);
  const bot = {
    entity: { position: { x: 0.4, y: 64.8, z: 0.6 } },
    entities: {
      1: { type: 'animal', mobType: 'Cow', position: { x: 1.5, y: 64, z: 1.5 } },
      2: { type: 'mob', mobType: 'Gloom', position: { x: 2.5, y: 64, z: 2.5 } },
      3: { type: 'player', position: { x: 3.5, y: 64, z: 3.5 } },
      4: { type: 'item', position: { x: 4.5, y: 64, z: 4.5 } },
      5: { type: 'empty' },
    },
  };

  trails.scanBot(bot);
  assert.equal(shared[trails.key(0, 64, 0)], 1);
  assert.equal(shared[trails.key(1, 64, 1)], 1);
  assert.equal(shared[trails.key(2, 64, 2)], 1);
  assert.equal(shared[trails.key(3, 64, 3)], undefined, 'другие игроки не пишутся');
  assert.equal(shared[trails.key(4, 64, 4)], undefined, 'предметы не пишутся');
  assert.equal(trails.persist(true), true);
});

test('trails: битый JSON и ошибки fs не роняют бота', () => {
  const file = tmpFile('trails-bad');
  fs.writeFileSync(file, '{bad json');
  trails.reset(file);
  const shared = trails.attach({ navigate: {} }, file);
  assert.deepEqual(Object.keys(shared), []);
});
