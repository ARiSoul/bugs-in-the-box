// CPU inside time windows of a saved profile: node win.mjs <file.cpuprofile> <offset ms> <from,to> [<from,to> ...]
import { readFileSync } from 'node:fs';
import { summarize } from './cdp.mjs';
const prof = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const off = Number(process.argv[3]);
for (const w of process.argv.slice(4)) {
  const [a, b] = w.split(',').map(Number);
  console.log(`#### ${a}..${b} ms`);
  console.log(summarize(prof, { from: off + a, to: off + b, top: 8, topIncl: 30 }));
}
