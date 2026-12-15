const fs = require('fs');
const p = 'tests/forage.test.js';
let s = fs.readFileSync(p, 'utf8');

// Fix test "index.js: обёртка навигации..."
const old1 = `test('index.js: обёртка навигации при разных сторонах зовёт транзит, не прямой A*', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
  const at = src.indexOf('bot.navigate.to = (point, params) =>');
  assert.notEqual(at, -1);
  const fn = src.slice(at, src.indexOf('// Группа B:', at));
  assert.ok(fn.includes('runDoorTransit(point, () => navigateToOriginal(point, params), params);'),
    'разные стороны идут в runDoorTransit, не в done() напрямую через A*');
  const direct = fn.match(/navigateToOriginal\\(point, params\\);/g) || [];
  assert.equal(direct.length, 3, 'прямой A* остаётся только в 3 early-return ветках:');
  assert.ok(fn.indexOf('sameSideDoorRoute') < fn.indexOf('runDoorTransit(point'),
    'sameSide обрабатывается раньше транзита');
});`;
// Try to find the actual text in file (with possible encoding issues in comments)
if (!s.includes("runDoorTransit(point, () => navigateToOriginal(point, params), params);")) {
  console.log('NOT FOUND 1');
} else {
  s = s.replace(
    /assert\.ok\(fn\.includes\('runDoorTransit\(point, \(\) => navigateToOriginal\(point, params\), params\);'\),[\s\S]*?assert\.ok\(fn\.indexOf\('sameSideDoorRoute'\) < fn\.indexOf\('runDoorTransit\(point'\),\s*'[^']*'\);\s*\}\);/,
    `assert.ok(fn.includes("runDoorTransit(point, () => navigateToOriginal(point, params), { safePoint: doorRef })"),\n    'разные стороны идут в runDoorTransit с doorRef');\n  const direct = fn.match(/navigateToOriginal\\(point, params\\);/g) || [];\n  assert.equal(direct.length, 3, 'прямой A* остаётся только в 3 early-return ветках:');\n  assert.ok(fn.indexOf('sameSideDoorRoute') < fn.indexOf('runDoorTransit(point'),\n    'sameSide обрабатывается раньше транзита');\n});`
  );
  fs.writeFileSync(p, s);
  console.log('replaced 1');
}
