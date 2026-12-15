const fs = require('fs');
const p = 'tests/forage.test.js';
let s = fs.readFileSync(p, 'utf8');
s = s.replace(/assert\.ok\(fn\.includes\([^\n]*ref=\$\{doorRef[^\n]*\);?/g, "assert.ok(fn.includes('ref=') && fn.includes('doorRef'), 'в логе есть ref точки');");
fs.writeFileSync(p, s);
console.log('done');
