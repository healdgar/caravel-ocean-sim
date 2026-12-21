// What the muscles can deliver at each main joint across its bend (N.m: sum over lines of leverage x the force the
// line can make at that length), and the leverage of the chief muscles there (mm), from the solved routes.
//   node scripts/check-human-leverage.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHumanBody, HB_LS, HB_XS } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8'));
const body = sim.calibrateHumanBody(buildHumanBody(json)), L = body.layout, M = body.data, st = sim.createHumanState(body), J = (n) => body.jointIndex(n);
// joint, angles (deg), the two directions' names (negative-turning first), chief muscles to list
const ROWS = [
  ['thigh_l.flex', [-20, 0, 30, 60, 90, 120], ['extend', 'flex'], ['gluteus maximus', 'long head of biceps femoris', 'psoas major', 'rectus femoris']],
  ['thigh_l.abduct', [-20, 0, 20, 40], ['adduct', 'abduct'], ['gluteus medius', 'adductor magnus']],
  ['calf_l.flex', [0, 30, 60, 90, 120, 140], ['extend', 'flex'], ['vastus lateralis', 'rectus femoris', 'semitendinosus', 'long head of biceps femoris', 'lateral head of gastrocnemius']],
  ['foot_l.dorsiflex', [-40, -20, 0, 20], ['plantarflex', 'dorsiflex'], ['soleus', 'medial head of gastrocnemius', 'tibialis anterior']],
  ['upperarm_l.abduct', [-80, -40, 0, 40], ['adduct', 'abduct'], ['acromial part of deltoid', 'supraspinatus', 'latissimus dorsi']],
  ['upperarm_l.forward', [-40, 0, 45, 90], ['extend', 'flex'], ['clavicular part of deltoid', 'spinal part of deltoid', 'latissimus dorsi']],
  ['lowerarm_l.flex', [0, 30, 60, 90, 120, 145], ['extend', 'flex'], ['long head of biceps brachii', 'brachialis', 'brachioradialis', 'long head of triceps brachii']],
  ['radius_l.pronate', [-80, -40, 0, 40, 80], ['supinate', 'pronate'], ['pronator quadratus', 'humeral head of pronator teres', 'supinator', 'long head of biceps brachii', 'flexor carpi radialis']],
  ['hand_l.flex', [-60, -30, 0, 30, 60], ['extend', 'flex'], ['flexor carpi radialis', 'extensor carpi radialis longus']],
  ['hand_l.deviate', [-15, 0, 15, 25], ['radial', 'ulnar'], ['extensor carpi radialis longus', 'flexor carpi radialis', 'extensor carpi ulnaris', 'humeral head of flexor carpi ulnaris']],
  ['spine_01.flex', [-10, 0, 10], ['extend', 'flex'], ['rectus abdominis', 'iliocostalis']],
];
for (const [jn, degs, [neg, pos], chief] of ROWS) {
  const j = J(jn); console.log(`\n${jn}`);
  for (const deg of degs) {
    const q = Float64Array.from(body.anatomicalPose); q[j] = deg / 57.2958;
    sim.resetHumanState(st, { q, y: 2 }); sim.kinematics(st); sim.stepHumanSubstep(st, null, { gravity: [0, 0, 0], dt: 1e-6 });
    let a = 0, b = 0; const arms = new Map();
    for (let m = 0; m < L.NM; m++) {
      const o = L.M_LINE + m * HB_LS, nj = M[o + 7] | 0, j0 = M[o + 8] | 0; if (M[o + 10] === 0) continue;
      for (let x = 0; x < nj; x++) if (((M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1) === j) {
        const v = -st.arm[j0 + x] * st.lineCap[m]; if (v < 0) a -= v; else b += v;
        const n = body.lines[m].name; if (/\bleft /.test(n) || !/\bright /.test(n)) { const k = chief.find((c) => n.replace(/\bleft /, '') === c); if (k) { const e = arms.get(k) || [0, 0]; e[0] += -st.arm[j0 + x] * M[o + 1]; e[1] += M[o + 1]; arms.set(k, e); } }
      }
    }
    console.log(`  ${String(deg).padStart(4)} deg: can ${neg} ${a.toFixed(0).padStart(4)} N.m, ${pos} ${b.toFixed(0).padStart(4)} N.m | leverage mm (+ ${pos}s): ${chief.filter((c) => arms.has(c)).map((c) => `${c.replace(/ part of| head of/, '')} ${(arms.get(c)[0] / arms.get(c)[1] * 1000).toFixed(0)}`).join(', ')}`);
  }
}
