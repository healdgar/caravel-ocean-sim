// How well can muscles alone realise captured poses? For a sample of the pose library, the teacher starts the weightless
// body in the anatomical posture and drives it to the pose for 2.5 s; reports the remaining error by body region.
// Usage: node scripts/check-human-teacher-poses.mjs [--poses=40]
import fs from 'node:fs';
const R = new URL('..', import.meta.url).pathname;
const { buildHumanBody } = await import(R + 'js/human-body.js');
const sim = await import(R + 'js/human-body-sim.js');
const { createMuscleTeacher, muscleTeacherStep } = await import(R + 'js/human-muscle-teacher.js');
const body = sim.calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(R + 'assets/crew/human-body/body-male.json'))));
const lib = JSON.parse(fs.readFileSync(R + 'assets/mocap/human-pose-library.json'));
const data = new Float32Array(fs.readFileSync(R + 'assets/mocap/human-pose-library.bin').buffer.slice(0));
const NJ = body.layout.NJ, N = Number((process.argv.find((a) => a.startsWith('--poses=')) || '').split('=')[1] || 40);
const regions = { 'spine and neck': /^(spine|neck|head)/, 'shoulder girdle and shoulder': /^(clavicle|upperarm)/, 'elbow and forearm': /^(lowerarm|radius)/, wrist: /^hand_/, 'hip': /^thigh/, knee: /^calf/, 'ankle and toes': /^(foot|ball)/ };
const sum = Object.fromEntries(Object.keys(regions).map((k) => [k, [0, 0]]));
let exc = 0, worst = [];
const st = sim.createHumanState(body);
for (let n = 0; n < N; n++) {
  const pi = Math.floor((n + 0.5) / N * lib.poses.length), tgt = Float64Array.from(data.subarray(pi * lib.stride, pi * lib.stride + NJ));
  const teacher = createMuscleTeacher(body);
  sim.resetHumanState(st, { y: 2, q: body.anatomicalPose });
  sim.stepHumanControl(st, null, { gravity: [0, 0, 0] });
  let e = null;
  for (let k = 0; k < 125; k++) { e = muscleTeacherStep(teacher, st, tgt); sim.stepHumanControl(st, e, { gravity: [0, 0, 0] }); }
  let m = 0; for (let g = 0; g < body.layout.NG; g++) m += e[g]; exc += m / body.layout.NG;
  let big = 0, bn = 0;
  body.joints.forEach((j, i) => { for (const [k, re] of Object.entries(regions)) if (re.test(j.name)) { const d = (st.q[i] - tgt[i]) * 57.3; sum[k][0] += d * d; sum[k][1]++; big += d * d; bn++; } });
  worst.push([Math.sqrt(big / bn), `${lib.poses[pi].trial} frame ${lib.poses[pi].frame}`]);
}
console.log(`${N} captured poses, weightless, 2.5 s each; mean muscle excitation at the end ${(exc / N).toFixed(2)}`);
for (const [k, [s, c]] of Object.entries(sum)) console.log(`  ${k.padEnd(30)} ${Math.sqrt(s / c).toFixed(1).padStart(5)} deg rms off`);
worst.sort((a, b) => b[0] - a[0]);
console.log('  hardest poses: ' + worst.slice(0, 4).map(([e, n]) => `${n} (${e.toFixed(0)} deg)`).join(', ') + `; easiest: ${worst[worst.length - 1][1]} (${worst[worst.length - 1][0].toFixed(0)} deg)`);
