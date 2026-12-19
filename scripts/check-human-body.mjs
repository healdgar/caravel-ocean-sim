// Checks of the musculoskeletal body (js/human-body.js, js/human-body-sim.js): muscle fibre state at rest, settling under
// gravity with no neural drive, and which way single muscles turn their joints. Usage: node scripts/check-human-body.mjs
import fs from 'node:fs';
const R = new URL('..', import.meta.url).pathname;
const { buildHumanBody } = await import(R + 'js/human-body.js');
const sim = await import(R + 'js/human-body-sim.js');
const body = buildHumanBody(JSON.parse(fs.readFileSync(R + 'assets/crew/human-body/body-male.json')));
sim.calibrateHumanBody(body);
console.log('fibres shortened to fit their line:', body.calibration.shortened);
const L = body.layout, M = body.data;
const st = sim.createHumanState(body);
// 1. Muscle state in the rest pose (T-pose): normalised fibre lengths and passive tension.
sim.resetHumanState(st, {});
sim.stepHumanSubstep(st, null, { gravity: [0, 0, 0], dt: 1e-6 });
const nf = [], pass = [];
for (let m = 0; m < L.NM; m++) { const o = L.M_LINE + m * 12; const n = (st.lineLength[m] - M[o + 3]) / (M[o + 4] * M[o + 2]); nf.push(n); pass.push(st.lineForce[m]); }
const q = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(p * (a.length - 1))];
console.log(`rest pose fibre length / optimal: 5% ${q(nf, .05).toFixed(2)}  median ${q(nf, .5).toFixed(2)}  95% ${q(nf, .95).toFixed(2)}; lines beyond 1.4: ${nf.filter((x) => x > 1.4).length}, below 0.6: ${nf.filter((x) => x < 0.6).length} of ${L.NM}; passive tension total ${(pass.reduce((a, b) => a + b, 0) / 1000).toFixed(1)} kN`);
const worst = body.lines.map((l, i) => [nf[i], l.name]).sort((a, b) => b[0] - a[0]).slice(0, 8).map(([n, name]) => `${name} ${n.toFixed(2)}`);
console.log('  most stretched:', worst.join('; '));
// 2. Stand in the rest pose under gravity with no neural drive: it should fold and settle without blowing up.
sim.resetHumanState(st, {});
let maxSpeed = 0, t0 = performance.now();
for (let k = 0; k < 150; k++) {
  sim.stepHumanControl(st, null, {});
  maxSpeed = Math.max(maxSpeed, Math.hypot(...st.comVelWorld));
  if (k % 25 === 24 || k < 2) console.log(`  t=${((k + 1) * 0.02).toFixed(2)}s pelvis y ${st.pos[1].toFixed(3)} com y ${st.comWorld[1].toFixed(3)} |v| ${Math.hypot(...st.comVelWorld).toFixed(2)} ground force ${(st.contactForce / body.weight).toFixed(2)} x weight (feet ${((st.footForceL + st.footForceR) / body.weight).toFixed(2)}) clamps ${st.clampCount} finite ${Number.isFinite(st.pos[1])}`);
}
console.log(`  150 ticks in ${(performance.now() - t0).toFixed(0)} ms (${((performance.now() - t0) / 600).toFixed(2)} ms per physics step); peak com speed ${maxSpeed.toFixed(2)} m/s`);
// 3. Weightless, one muscle driven at a time: which joints move, and which way.
const drive = (name, joints, ticks = 15) => {
  sim.resetHumanState(st, { y: 2 });
  const e = new Float32Array(L.NG); const g = body.groupIndex(name);
  if (g == null) return console.log(`  ${name}: not in the body`);
  e[g] = 1;
  for (let k = 0; k < ticks; k++) sim.stepHumanControl(st, e, { gravity: [0, 0, 0] });
  console.log(`  ${name} (${body.groups[g].fmax.toFixed(0)} N): ` + joints.map((j) => `${j} ${(st.q[body.jointIndex(j)] * 57.3).toFixed(1)} deg`).join(', '));
};
drive('left vastus lateralis', ['calf_l.flex', 'thigh_l.flex']);
drive('long head of left biceps femoris', ['calf_l.flex', 'thigh_l.flex']);
drive('left soleus', ['foot_l.dorsiflex', 'calf_l.flex']);
drive('left tibialis anterior', ['foot_l.dorsiflex']);
drive('left gluteus maximus', ['thigh_l.flex', 'thigh_l.abduct']);
drive('left iliacus', ['thigh_l.flex']);
drive('left brachialis', ['lowerarm_l.flex']);
drive('long head of left triceps brachii', ['lowerarm_l.flex', 'upperarm_l.forward']);
drive('acromial part of left deltoid', ['upperarm_l.abduct']);
drive('left flexor digitorum profundus', ['index_01_l.flex', 'ring_01_l.flex', 'hand_l.flex']);
