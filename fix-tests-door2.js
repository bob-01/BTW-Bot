const fs = require('fs');
const p = 'tests/forage.test.js';
let s = fs.readFileSync(p, 'utf8');

// Replace in the second test
let changed = false;
if (s.includes("doorGeometryForTransit(forageDoor, safePoint)")) {
  s = s.replace(/doorGeometryForTransit\(forageDoor, safePoint\)/g, 'doorGeometryForTransit(forageDoor, doorRef)');
  changed = true;
}
if (s.includes("safe=${safePoint.x}")) {
  s = s.replace(/safe=\$\{safePoint\.x\}/g, "ref=${doorRef ? `${doorRef.x},${doorRef.y},${doorRef.z}` : 'null'}");
  changed = true;
}
if (s.includes('safe=${safePoint.x}')) {
  s = s.replace(/safe=\$\{safePoint\.x\}/g, "ref=${doorRef ? `${doorRef.x},${doorRef.y},${doorRef.z}` : 'null'}");
  changed = true;
}
if (changed) {
  fs.writeFileSync(p, s);
  console.log('ok');
} else {
  console.log('no changes');
}
