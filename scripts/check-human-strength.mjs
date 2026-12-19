// What the muscles can turn each main joint with, either way, in the standing posture: peak isometric torque
// (every muscle helping that way at full activation, at its present fibre length) beside typical figures for a
// young adult man (dynamometry literature, rounded; typed from memory, to be checked against sources).
//   node scripts/check-human-strength.mjs [--muscles=thigh_l.flex]   (lists the muscles at that joint)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHumanBody, HB_LS, HB_XS } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const body = sim.calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8'))));
const L = body.layout, M = body.data, st = sim.createHumanState(body);
sim.resetHumanState(st, { q: body.anatomicalPose });
sim.stepHumanControl(st, null, { maxIter: 4 });
// joint, name of the positive direction, name of the negative, typical peak torque each way (N.m)
const ROWS = [
  ['thigh_l.flex', 'hip flexion', 'hip extension', 130, 190], ['thigh_l.abduct', 'hip abduction', 'hip adduction', 110, 120],
  ['calf_l.flex', 'knee flexion', 'knee extension', 110, 220], ['foot_l.dorsiflex', 'ankle dorsiflexion', 'plantarflexion', 45, 150],
  ['spine_01.flex', 'lumbar flexion', 'lumbar extension', 150, 250], ['spine_03.flex', 'thoracolumbar flexion', 'extension', 150, 250],
  ['neck_01.flex', 'neck flexion (low)', 'neck extension (low)', 25, 50], ['neck_02.flex', 'neck flexion (high)', 'neck extension (high)', 20, 40],
  ['head.flex', 'head nod forward', 'head back', 15, 30],
  ['upperarm_l.forward', 'shoulder flexion', 'shoulder extension', 90, 110], ['lowerarm_l.flex', 'elbow flexion', 'elbow extension', 70, 50],
];
const want = (process.argv.find((a) => a.startsWith('--muscles=')) || '').split('=')[1];
const perJoint = (j) => {
  const rows = [];
  for (let m = 0; m < L.NM; m++) { const o = L.M_LINE + m * HB_LS; if (M[o + 10] === 0) continue; const nj = M[o + 7] | 0, j0 = M[o + 8] | 0; for (let x = 0; x < nj; x++) if ((M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1 === j) rows.push({ name: body.lines[m].name, t: -st.arm[j0 + x] * st.lineCap[m], arm: -st.arm[j0 + x], cap: st.lineCap[m], fmax: M[o + 1] }); }
  return rows;
};
console.log('joint                     way                      model   typical   share');
for (const [jn, pos, neg, tp, tn] of ROWS) {
  const j = body.jointIndex(jn); if (j == null) { console.log(`${jn}: no such joint`); continue; }
  const rows = perJoint(j), p = rows.reduce((s, r) => s + Math.max(0, r.t), 0), n = rows.reduce((s, r) => s + Math.max(0, -r.t), 0);
  // Which way is which: the joint's own name says what positive means.
  console.log(`${jn.padEnd(25)} ${pos.padEnd(24)} ${p.toFixed(0).padStart(5)}   ${String(tp).padStart(5)}    ${(100 * p / tp).toFixed(0).padStart(4)}%`);
  console.log(`${''.padEnd(25)} ${neg.padEnd(24)} ${n.toFixed(0).padStart(5)}   ${String(tn).padStart(5)}    ${(100 * n / tn).toFixed(0).padStart(4)}%`);
}
if (want) {
  const rows = perJoint(body.jointIndex(want)).sort((a, b) => b.t - a.t);
  console.log(`\nmuscles at ${want} (positive first):`);
  for (const r of rows) if (Math.abs(r.t) > 0.5) console.log(`  ${r.name.padEnd(46)} ${r.t.toFixed(1).padStart(7)} N.m  arm ${(r.arm * 100).toFixed(1).padStart(5)} cm  force now ${r.cap.toFixed(0).padStart(5)} of ${r.fmax.toFixed(0).padStart(5)} N`);
}
