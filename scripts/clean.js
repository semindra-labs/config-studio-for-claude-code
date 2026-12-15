// Deletes one build folder of this project, e.g. `node scripts/clean.js out-test`.
const fs = require('fs');
const path = require('path');

const allowed = ['out-test', 'dist'];
const name = process.argv[2];
if (!allowed.includes(name)) throw new Error(`clean.js only deletes: ${allowed.join(', ')}`);
fs.rmSync(path.join(__dirname, '..', name), { recursive: true, force: true });
