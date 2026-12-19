// Can the pose teacher (js/human-muscle-teacher.js) hold and reach poses with muscles alone?
// Usage: node scripts/check-human-teacher.mjs
import fs from 'node:fs';
const R = new URL('..', import.meta.url).pathname;
const { buildHumanBody } = await import(R + 'js/human-body.js');
const sim = await import(R + 'js/human-body-sim.js');
const { createMuscleTeacher, muscleTeacherStep } = await import(R + 'js/human-muscle-teacher.js');
const body = sim.calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(R + 'assets/crew/human-body/body-male.json'))));
const L = body.layout, J = (n) => body.jointIndex(n);
const pose = (o, base = body.anatomicalPose) => { const q = Float64Array.from(base); for (const k in o) for (const s of k.includes('*') ? ['l', 'r'] : ['']) q[J(k.replace('*', s))] = o[k]; return q; };
const rmsDeg = (st, tgt, filt = () => true) => { let s = 0, n = 0; body.joints.forEach((j, i) => { if (filt(j.name)) { s += (st.q[i] - tgt[i]) ** 2; n++; } }); return Math.sqrt(s / n) * 57.3; };
const big = (n) => /^(thigh|calf|foot|upperarm|lowerarm|spine|neck|head|clavicle|radius|hand)_?/.test(n) && !/^hand_.\.deviate/.test(n);
const run = (label, start, target, opt = {}) => {
  const st = sim.createHumanState(body), teacher = createMuscleTeacher(body);
  sim.resetHumanState(st, start);
  sim.stepHumanControl(st, null, opt.env);
  const t0 = performance.now();
  let meanExc = 0, n = 0, maxSpeed = 0;
  const marks = [];
  for (let k = 1; k <= (opt.ticks ?? 150); k++) {
    const e = muscleTeacherStep(teacher, st, target);
    sim.stepHumanControl(st, e, opt.env);
    let m = 0; for (let g = 0; g < L.NG; g++) m += e[g]; meanExc += m / L.NG; n++;
    maxSpeed = Math.max(maxSpeed, Math.hypot(...st.comVelWorld));
    if (k % 50 === 0) marks.push(`${(k * 0.02).toFixed(0)}s: large joints ${rmsDeg(st, target, big).toFixed(1)} deg off, all joints ${rmsDeg(st, target).toFixed(1)}, pelvis y ${st.pos[1].toFixed(2)}, up ${st.R_w[4].toFixed(2)}`);
  }
  console.log(`${label}\n  ${marks.join('\n  ')}\n  mean excitation ${(meanExc / n).toFixed(3)}, peak body speed ${maxSpeed.toFixed(2)} m/s, clamps ${st.clampCount}, ${((performance.now() - t0) / n).toFixed(1)} ms per tick`);
};
const zero = { env: { gravity: [0, 0, 0] } };
run('weightless: hold the anatomical pose', { y: 2, q: body.anatomicalPose }, body.anatomicalPose, zero);
run('weightless: from anatomical to elbows 90, knees 60, hips 40', { y: 2, q: body.anatomicalPose }, pose({ 'lowerarm_*.flex': 1.57, 'calf_*.flex': 1.05, 'thigh_*.flex': 0.7 }), zero);
run('weightless: from anatomical to arms overhead, fists closed', { y: 2, q: body.anatomicalPose }, pose({ 'upperarm_*.abduct': 1.2, 'index_01_*.flex': 1.2, 'middle_01_*.flex': 1.2, 'ring_01_*.flex': 1.2, 'pinky_01_*.flex': 1.2, 'index_02_*.flex': 1.4, 'middle_02_*.flex': 1.4 }), zero);
run('gravity: lying on the back, raise both knees and bend the elbows', { pitch: -1.5, q: body.anatomicalPose }, pose({ 'thigh_*.flex': 1.0, 'calf_*.flex': 1.3, 'lowerarm_*.flex': 1.4 }));
run('gravity: stand in the anatomical pose (no balance sense, only posture)', { q: body.anatomicalPose }, body.anatomicalPose);
run('gravity: prone, push the arms straight under the shoulders', { pitch: 1.5, q: pose({ 'upperarm_*.forward': 1.3, 'lowerarm_*.flex': 1.6, 'hand_*.flex': -1.1 }) }, pose({ 'upperarm_*.forward': 1.5, 'lowerarm_*.flex': 0.1, 'hand_*.flex': -1.1 }));
