// What the finger muscles can do. For each finger joint: the peak torque the muscles can give each way with the
// hand open and flat (fingers straight) and with it half closed; then, with the pose teacher steering the fingers
// (weightless), whether the hand opens flat from a fist and closes from flat.
//   node scripts/check-human-fingers.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHumanBody, HB_LS, HB_XS } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';
import { createMuscleTeacher, stepHumanControlTeacher } from '../js/human-muscle-teacher.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const body = sim.calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8'))));
const L = body.layout, M = body.data, J = (n) => body.jointIndex(n), st = sim.createHumanState(body);
const FJ = body.joints.map((j, i) => [j.name, i]).filter(([n]) => /^(index|middle|ring|pinky|thumb)_.*_l\./.test(n));
const cap = (q) => {
  sim.resetHumanState(st, { q, y: 2 }); sim.stepHumanControl(st, null, { gravity: [0, 0, 0] });
  const pos = new Float64Array(L.NJ), neg = new Float64Array(L.NJ), pas = new Float64Array(L.NJ);
  for (let m = 0; m < L.NM; m++) { const o = L.M_LINE + m * HB_LS, nj = M[o + 7] | 0, j0 = M[o + 8] | 0; for (let x = 0; x < nj; x++) { const j = (M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1, v = -st.arm[j0 + x] * st.lineCap[m] * (M[o + 10] > 0 ? 1 : 0); if (v > 0) pos[j] += v; else neg[j] -= v; pas[j] += -st.arm[j0 + x] * st.linePassive[m]; } }
  return { pos, neg, pas };
};
const pose = (flex) => { const q = Float64Array.from(body.anatomicalPose); for (const [n, i] of FJ) if (/\.flex$/.test(n) && !/metacarpal/.test(n)) { q[i] = flex; q[body.jointMirror[i]] = flex; } return q; };
const open = cap(pose(0)), half = cap(pose(0.8));
console.log('joint                     hand open: flex / extend / passive      half closed: flex / extend / passive   (N.m; + is flexion)');
for (const [n, i] of FJ) if (/\.flex$/.test(n)) console.log(`${n.padEnd(24)}  ${open.pos[i].toFixed(2).padStart(6)} / ${open.neg[i].toFixed(2).padStart(5)} / ${open.pas[i].toFixed(2).padStart(6)}            ${half.pos[i].toFixed(2).padStart(6)} / ${half.neg[i].toFixed(2).padStart(5)} / ${half.pas[i].toFixed(2).padStart(6)}`);
// Teacher steering the fingers.
const teacher = createMuscleTeacher(body);
const steered = FJ.filter(([, i]) => teacher.kp[i] > 0).length;
console.log(`\nfinger joints the teacher steers: ${steered} of ${FJ.length} (left hand)`);
for (const [from, to, label] of [[1.2, 0, 'fist -> open flat'], [0, 1.2, 'open -> fist'], [0.5, 0.5, 'hold half closed']]) {
  sim.resetHumanState(st, { q: pose(from), y: 2 }); sim.stepHumanControl(st, null, { gravity: [0, 0, 0] });
  const tgt = pose(to);
  for (let k = 0; k < 100; k++) stepHumanControlTeacher(teacher, st, tgt, {}, { gravity: [0, 0, 0] });
  const got = ['index_01_l.flex', 'index_02_l.flex', 'index_03_l.flex', 'middle_01_l.flex', 'pinky_01_l.flex', 'thumb_02_l.flex'].map((n) => `${n.split('_l')[0]} ${(st.q[J(n)] * 57.3).toFixed(0)}`).join(', ');
  console.log(`${label.padEnd(20)} asked ${(to * 57.3).toFixed(0)} deg everywhere; after 2 s: ${got}; wrist ${(st.q[J('hand_l.flex')] * 57.3).toFixed(0)} deg (asked 0)`);
}
