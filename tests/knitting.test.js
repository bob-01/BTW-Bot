'use strict';

// Regression: `!knit` used BTW SOURCE ids (22321/22322/22323/2295); the bot
// must scan the runtime registry ids instead. Runtime `btw-item-names.json` is
// source of truth. Live report: player gave Вязальные спицы + Шерсть, `!knit`
// answered "ничего нет". Source-verified against btwdec KnittingRecipe /
// KnittingItem / BTWItems + runtime registry; no in-game run here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const NAMES = require('../btw-item-names.json');

test('knitting: runtime registry has the real ids; BTW source ids are not runtime', () => {
  assert.equal(NAMES['22577'], 'Вязальные спицы');
  assert.equal(NAMES['22578'], 'Вязание');
  assert.equal(NAMES['22579'], 'Шерстяная ткань');
  assert.equal(NAMES['2551'], 'Шерсть');
  assert.equal(NAMES['22321'], undefined);
  assert.equal(NAMES['22322'], undefined);
  assert.equal(NAMES['22323'], undefined);
  assert.equal(NAMES['2295'], undefined);
});

test('knitting: `!knit` + `craftKnitting` + `doKnit` use runtime ids, not BTW source ids', () => {
  const knitStart = SRC.indexOf('const KNITTING_NEEDLES_ID');
  assert.ok(knitStart > 0, 'knitting constants exist');
  const knitEnd = SRC.indexOf("cmd === '!knit'", knitStart);
  const knittingBlock = SRC.slice(knitStart, knitEnd > knitStart ? knitEnd : undefined);

  assert.match(knittingBlock, /const KNITTING_NEEDLES_ID = 22577;/);
  assert.match(knittingBlock, /const KNITTING_ID = 22578;/);
  assert.match(knittingBlock, /const WOOL_KNIT_ID = 22579;/);
  assert.match(knittingBlock, /const WOOL_ID = 2551;/);

  // Ingredient checks scan inventory for the real ids.
  assert.match(knittingBlock, /i\.type === KNITTING_NEEDLES_ID/);
  assert.match(knittingBlock, /i\.type === WOOL_ID/);
  assert.match(knittingBlock, /i\.type === KNITTING_ID/);

  // Window scan + result check use runtime ids.
  assert.match(knittingBlock, /findSlot\(KNITTING_NEEDLES_ID\)/);
  assert.match(knittingBlock, /findSlot\(WOOL_ID\)/);
  assert.match(knittingBlock, /countItem\(KNITTING_ID\) > 0/);
  assert.match(knittingBlock, /countItem\(WOOL_KNIT_ID\)/);

  // Stale BTW source ids must not return in the knitting path.
  assert.doesNotMatch(knittingBlock, /\b22321\b/);
  assert.doesNotMatch(knittingBlock, /\b22322\b/);
  assert.doesNotMatch(knittingBlock, /\b22323\b/);
  assert.doesNotMatch(knittingBlock, /find\([^\n]*\b2295\b/);
  assert.doesNotMatch(knittingBlock, /findSlot\(2295\)/);
});

test('knitting: recipe placement for btw:knitting (1 needles + 2 wool in 3x3; result slot 0; PKM hold)', () => {
  const knitStart = SRC.indexOf('const KNITTING_NEEDLES_ID');
  const knittingBlock = SRC.slice(knitStart, SRC.indexOf("cmd === '!knit'", knitStart));
  // 3x3 workbench: result 0; grid slots incl. 1..3; inventory 10+ (in-code copy).
  assert.match(knittingBlock, /findSlot\(KNITTING_NEEDLES_ID\)/);
  assert.match(knittingBlock, /await click\(needleSlot, 0\);[^\n]*\n\s*await click\(1, 0\);/);
  assert.match(knittingBlock, /await click\(2, 1\);[^\n]*\n\s*await click\(3, 1\);/);
  assert.match(knittingBlock, /const resultSlot = 0;/);
  assert.match(knittingBlock, /findNearestBlock\(bot, \[58\], 12/); // workbench
  // Window close packet id verified in minecraft-protocol protocol.js `0x65`.
  assert.match(knittingBlock, /bot\.client\.write\(0x65, \{ windowId: win\.id \}\);/);
  const proto = fs.readFileSync(path.join(__dirname, '..', 'node_modules', 'minecraft-protocol', 'lib', 'protocol.js'), 'utf8');
  assert.ok(proto.includes('0x65:'), 'protocol.js has client packet 0x65 (Close Window)');
  // ProgressiveCraftingItem: hold PKM until WOOL_KNIT_ID count rises.
  assert.match(knittingBlock, /bot\.activateItem\(\);/);
  assert.match(knittingBlock, /bot\.deactivateItem\(\);/);
});

test('knitting: BTW source KnittingRecipe verifies runtime ids + required ingredients + result', () => {
  const recipe = fs.readFileSync(
    path.join(__dirname, '..', 'dumps', 'btwdec', 'btw', 'crafting', 'recipe', 'types', 'customcrafting', 'KnittingRecipe.java'),
    'utf8');
  // Result item.
  assert.match(recipe, /new class_1071\(BTWItems\.knitting\.field_4308, 1, 599\)/);
  // `checkForIngredients` requires exactly knittingNeedles + wool + wool in any grid slots.
  assert.match(recipe, /BTWItems\.knittingNeedles\.field_4308/);
  // Wool requirement uses BTW wool (fcItemWool), not vanilla wool; TWO wools.
  assert.ok(recipe.match(/BTWItems\.wool\.field_4308/g).length >= 1, 'BTW wool required');
  assert.match(recipe, /stackWool2/);
  // Scans the whole grid; result slot is not part of `InventoryCrafting`.
  assert.match(recipe, /inventory\.method_2388\(\)/);
  assert.match(recipe, /inventory\.method_2381\(iTempSlot\)/);
  // `KnittingItem` output: woolKnit + knittingNeedles returned; woolKnit emitted.
  const knittingItem = fs.readFileSync(
    path.join(__dirname, '..', 'dumps', 'btwdec', 'btw', 'item', 'items', 'KnittingItem.java'), 'utf8');
  assert.match(knittingItem, /new class_1071\(BTWItems\.woolKnit, 1, iColorIndex\)/);
  assert.match(knittingItem, /new class_1071\(BTWItems\.knittingNeedles\)/);
  // BTW `knitting` source id 22322 maps to runtime registry id 22578; `woolKnit` 22323→22579.
  assert.equal(NAMES['22578'], 'Вязание');
  assert.equal(NAMES['22579'], 'Шерстяная ткань');
});
