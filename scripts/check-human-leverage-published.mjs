// The body's muscle leverage against published measurements on people and cadavers.
// Each row: a muscle (all its lines on the left side, weighted by force), a joint angle, the way it should turn the
// joint, and the measured leverage. A row passes when the model has the right direction and lies within the measured
// range widened by 30% either way (people differ about that much, and this body has its own bone sizes).
// Angles are the model's joint coordinates. Sources are given per row; none of these numbers is used to build the body.
//   node scripts/check-human-leverage-published.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHumanBody, HB_LS, HB_XS } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8'));
const body = sim.calibrateHumanBody(buildHumanBody(json)), L = body.layout, M = body.data, st = sim.createHumanState(body);
const W96 = 'Wretenberg 1996 (MRI), ~45 mm', B97 = 'Spoor & van Leeuwen 1992: 21 mm at 60; Buford 1997: 30 mm at 55', HR = 'Herzog & Read 1993, as quoted by Kellis & Baltzopoulos 2000: ~37 mm at 90',
  M00 = 'Maganaris 2000 (MRI, at rest): 44 mm at 15 dorsiflexed rising to 55 mm at 30 plantarflexed', M99 = 'Maganaris 1999 (MRI, at rest): 45 mm at 15 dorsiflexed falling to 30 mm at 30 plantarflexed',
  MU = 'Murray 1995, 2000, 2002 (cadaver)', D86 = 'Dostal 1986 via Neumann 2010 (anatomical position)', V90 = 'Dostal 1986: 54 mm; Visser 1990: 71 mm', A08 = 'Ackland 2008/2010 (cadaver, tendon excursion)';
// [muscle pattern, joint, model angle deg, direction (+1 turns the joint positive), measured low, high (mm), source]
const ROWS = [
  [/^(vastus (lateralis|medialis|intermedius)|rectus femoris)$/, 'calf_l.flex', 0, -1, 40, 50, W96], [/^(vastus (lateralis|medialis|intermedius)|rectus femoris)$/, 'calf_l.flex', 25, -1, 40, 50, 'Arnold 2010 model, within measured data: peak 47 mm at 25'],
  [/^(vastus (lateralis|medialis|intermedius)|rectus femoris)$/, 'calf_l.flex', 60, -1, 35, 50, W96],
  [/^long head of biceps femoris$/, 'calf_l.flex', 57, 1, 21, 30, B97],
  [/^(semitendinosus|semimembranosus|long head of biceps femoris)$/, 'calf_l.flex', 90, 1, 25, 40, HR],
  [/^(soleus|(lateral|medial) head of gastrocnemius)$/, 'foot_l.dorsiflex', 15, -1, 41, 47, M00], [/^(soleus|(lateral|medial) head of gastrocnemius)$/, 'foot_l.dorsiflex', 0, -1, 45, 52, M00], [/^(soleus|(lateral|medial) head of gastrocnemius)$/, 'foot_l.dorsiflex', -30, -1, 52, 58, M00],
  [/^tibialis anterior$/, 'foot_l.dorsiflex', 15, 1, 42, 48, M99], [/^tibialis anterior$/, 'foot_l.dorsiflex', -30, 1, 27, 33, M99],
  [/^(long|short) head of biceps brachii$/, 'lowerarm_l.flex', 90, 1, 35, 50, MU + ': peak 35-50 mm near 90'], [/^brachioradialis$/, 'lowerarm_l.flex', 110, 1, 40, 80, MU + ': peak 40-80 mm (mean 77) at 100-120'],
  [/^(long|lateral|medial) head of triceps brachii$/, 'lowerarm_l.flex', 60, -1, 20, 26, MU + ': 23 mm'],
  [/^gluteus maximus$/, 'thigh_l.flex', 0, -1, 40, 52, D86 + ': 46 mm'], [/^gluteus medius$/, 'thigh_l.abduct', 0, 1, 43, 67, D86 + ': 43-67 mm by part'],
  [/^rectus femoris$/, 'thigh_l.flex', 0, 1, 38, 48, D86 + ': 43 mm'], [/^long head of biceps femoris$/, 'thigh_l.flex', 0, -1, 54, 71, V90],
  [/^acromial part of deltoid$/, 'upperarm_l.abduct', -78, 1, 5, 12, A08 + ': 8 mm with the arm down'], [/^acromial part of deltoid$/, 'upperarm_l.abduct', -35, 1, 22, 34, A08 + ': 22-34 mm through mid elevation'],
  [/^clavicular part of deltoid$/, 'upperarm_l.forward', 0, 1, 20, 36, A08 + ': ~28 mm anterior flexion at rest'], [/^clavicular part of deltoid$/, 'upperarm_l.abduct', -35, 1, 15, 28, A08 + ': 15-28 mm abduction at mid elevation'],
  [/^spinal part of deltoid$/, 'upperarm_l.forward', 0, -1, 20, 38, A08 + ': ~29 mm posterior extension at rest'],
  [/^supraspinatus$/, 'upperarm_l.abduct', -78, 1, 16, 26, A08 + ': ~21 mm abduction at rest'],
  [/^long head of biceps brachii$/, 'upperarm_l.abduct', -78, 1, 5, 16, 'Kuechle 1997 / Ackland 2008: 5-16 mm superior humeral-head abduction via bicipital groove'],
];
let pass = 0;
console.log('muscle                                   joint               angle   model   measured   verdict   source');
for (const [re, jn, deg, dir, lo, hi, src] of ROWS) {
  const j = body.jointIndex(jn), q = Float64Array.from(body.anatomicalPose); q[j] = deg / 57.2958;
  sim.resetHumanState(st, { q, y: 2 }); sim.kinematics(st); sim.stepHumanSubstep(st, null, { gravity: [0, 0, 0], dt: 1e-6 });
  let num = 0, den = 0;
  for (let m = 0; m < L.NM; m++) {
    const o = L.M_LINE + m * HB_LS, n = body.lines[m].name; if (M[o + 10] === 0 || /\bright /.test(n) || !re.test(n.replace(/\bleft /, ''))) continue;
    const nj = M[o + 7] | 0, j0 = M[o + 8] | 0;
    for (let x = 0; x < nj; x++) if (((M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1) === j) { num += -st.arm[j0 + x] * M[o + 1]; den += M[o + 1]; }
  }
  const v = den ? dir * num / den * 1000 : NaN, ok = v >= 0.7 * lo && v <= 1.3 * hi; if (ok) pass++;
  console.log(`${String(re).replace(/[\\^$/()]/g, '').slice(0, 40).padEnd(40)} ${jn.padEnd(19)} ${String(deg).padStart(5)}  ${v.toFixed(0).padStart(5)}   ${`${lo}-${hi}`.padEnd(9)}  ${ok ? 'ok   ' : v < 0 ? 'WRONG WAY' : v < 0.7 * lo ? 'LOW  ' : 'HIGH '}    ${src}`);
}
console.log(`\n${pass} of ${ROWS.length} within 30% of the measured range`);
