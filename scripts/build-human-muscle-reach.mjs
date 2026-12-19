// Range of movement of every muscle line: the longest each line of assets/crew/human-body/body-male.json gets across
// the captured human poses of assets/mocap/human-pose-library (99th percentile over a spread sample, so a few bad
// retargeted frames do not set it). Written into the body file as `reach` (metres) on each muscle line; the solver's
// calibration (calibrateHumanBody) uses it to set tendon slack so that no muscle binds in a posture people take.
// Run after scripts/build-human-body.py and scripts/build-human-pose-library.mjs.
//   node scripts/build-human-muscle-reach.mjs [--sample=4000]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHumanBody } from '../js/human-body.js';
import { calibrateHumanBody, createHumanState, resetHumanState, humanLineLength } from '../js/human-body-sim.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLE = Number((process.argv.find((a) => a.startsWith('--sample=')) || '').split('=')[1] || 4000);
const file = path.join(ROOT, 'assets/crew/human-body/body-male.json');
const json = JSON.parse(fs.readFileSync(file, 'utf8'));
for (const m of json.muscles) delete m.reach;
const body = calibrateHumanBody(buildHumanBody(json)), L = body.layout, NJ = L.NJ;
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/mocap/human-pose-library.json'), 'utf8'));
const raw = fs.readFileSync(path.join(ROOT, 'assets/mocap/human-pose-library.bin')), lib = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
const n = meta.poses.length, step = Math.max(1, Math.floor(n / SAMPLE)), st = createHumanState(body);
const lens = Array.from({ length: L.NM }, () => []);
for (let i = 0; i < n; i += step) {
  resetHumanState(st, { q: Float64Array.from(lib.subarray(i * meta.stride, i * meta.stride + NJ)), y: 1 });
  for (let m = 0; m < L.NM; m++) lens[m].push(humanLineLength(st, m));
}
let eased = 0;
for (let m = 0; m < L.NM; m++) {
  if (body.lines[m].ligament) continue;
  const a = lens[m].sort((x, y) => x - y), reach = a[Math.floor(0.99 * (a.length - 1))];
  json.muscles[body.lines[m].source].reach = Math.round(reach * 1e5) / 1e5;
  if (reach > body.lines[m].refLength * 1.0001) eased++;
}
fs.writeFileSync(file, JSON.stringify(json));
console.log(`${lens[0].length} poses sampled; reach written for ${L.NM - body.lines.filter((l) => l.ligament).length} muscle lines (${eased} get longer than at the neutral posture) -> ${path.relative(ROOT, file)}`);
