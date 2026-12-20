// Does the CPU path the clips are drawn with (scripts/render-human.mjs: observation, policy, pose teacher, solver) follow
// the GPU gym tick for tick? One gym body is run with mean actions; its starting state is given to the CPU solver and
// both are stepped side by side. Prints, per tick, the largest difference in observation, joint targets and joint angles.
//   node scripts/check-human-gym-parity.mjs [crawl] [--ticks=120]
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
import { buildHumanBody } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';
import { humanBodyGpuLayout } from '../js/wgsl/human-body-physics.js';
import { createMuscleTeacher, stepHumanControlTeacher } from '../js/human-muscle-teacher.js';
import { humanPolicySpec, packHumanObservation, evaluateHumanPolicy, humanJointTarget, humanStiffness, HUMAN_TASK_NAMES } from '../js/human-policy.js';
import { solveHumanRisePoses, humanRiseWaypoint, advanceHumanRiseStage } from '../js/human-rise-poses.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), opt = (f, d) => (args.find((a) => a.startsWith(f + '=')) || '').split('=')[1] || d;
const taskName = args.find((a) => !a.startsWith('--')) || 'crawl', task = HUMAN_TASK_NAMES.indexOf(taskName);
const TICKS = Number(opt('--ticks', 120));
const ckPath = path.resolve(ROOT, opt('--ckpt', 'js/models/.human-motor-ckpt.json'));
const wPath = path.resolve(ROOT, opt('--weights', 'js/models/human-motor-weights.js'));
const ck = JSON.parse(fs.readFileSync(ckPath, 'utf8'));
const levelOverride = args.find((a) => a.startsWith('--level=')) ? Number(opt('--level', 0)) : ck.levels[task];
const server = createDevServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog'] });
let gpu;
try {
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text().slice(0, 400)); });
  await page.route('**/__parity', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`http://127.0.0.1:${server.address().port}/__parity`);
  gpu = await page.evaluate(async ({ params, task, TICKS, level }) => {
    const { requestBipedPhysicsDevice } = await import('/js/biped-physics-gpu.js');
    const { buildHumanBody } = await import('/js/human-body.js');
    const { calibrateHumanBody } = await import('/js/human-body-sim.js');
    const { createMuscleTeacher } = await import('/js/human-muscle-teacher.js');
    const { humanPolicySpec } = await import('/js/human-policy.js');
    const { createHumanGymGpu } = await import('/js/human-gym-gpu.js');
    const device = await requestBipedPhysicsDevice();
    const errs = []; device.addEventListener('uncapturederror', (e) => errs.push(String(e.error?.message ?? e.error).slice(0, 300)));
    const model = calibrateHumanBody(buildHumanBody(await (await fetch('/assets/crew/human-body/body-male.json')).json()));
    createMuscleTeacher(model);
    const spec = humanPolicySpec(model), N = 64;
    const gym = createHumanGymGpu(device, model, spec, { count: N, horizon: 1, minibatch: N });
    const L = gym.physLayout, E = gym.episode, G = gym.layout;
    const bytes = Uint8Array.from(atob(params), (c) => c.charCodeAt(0)); gym.writeParams(new Float32Array(bytes.buffer));
    gym.task.cdf.fill(2); for (let k = task; k < 8; k++) gym.task.cdf[k] = 1; for (let k = 0; k < task; k++) gym.task.cdf[k] = 0;
    gym.task.levels[task] = level;
    gym.restartAll();
    await gym.sync();
    const ep = await gym.readBuffer('ep', N * E.STRIDE);
    let b = 0; for (let i = 0; i < N; i++) if (ep[i * E.STRIDE + E.MAXSTEPS] > ep[b * E.STRIDE + E.MAXSTEPS]) b = i;
    const out = { errs, b, maxSteps: ep[b * E.STRIDE + E.MAXSTEPS], ep0: Array.from(ep.subarray(b * E.STRIDE, b * E.STRIDE + 28)), ticks: [] };
    const one = async (name, stride) => Array.from((await gym.readBuffer(name, N * stride)).subarray(b * stride, (b + 1) * stride));
    out.state0 = await one('state', L.ST);
    for (let t = 0; t < TICKS; t++) {
      const obs = await one('obsRaw', G.RAW);
      await gym.rollout(2); await gym.sync();
      const ctrl = await one('control', L.CT), st = await one('state', L.ST);
      out.ticks.push({ obs, target: ctrl.slice(L.C_EXC, L.C_EXC + L.NJ), stiff: ctrl[L.C_STIFF], q: st.slice(L.S_Q, L.S_Q + L.NJ), pos: st.slice(L.S_POS, L.S_POS + 3) });
    }
    return out;
  }, { params: ck.params, task, TICKS, level: levelOverride });
} finally { await browser.close(); server.close(); }
if (gpu.errs.length) { console.log('GPU errors:', gpu.errs.slice(0, 3)); }

const body = sim.calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8'))));
const teacher = createMuscleTeacher(body), spec = humanPolicySpec(body), L = humanBodyGpuLayout(body), NJ = L.NJ;
const { HUMAN_MOTOR_WEIGHTS: W } = await import(`${pathToFileURL(wPath).href}?t=${Date.now()}`);
const st = sim.createHumanState(body), S0 = gpu.state0;
sim.resetHumanState(st, { q: Float64Array.from(S0.slice(L.S_Q, L.S_Q + NJ)), quat: S0.slice(L.S_QUAT, L.S_QUAT + 4), x: S0[L.S_POS], y: S0[L.S_POS + 1], z: S0[L.S_POS + 2] });
for (let j = 0; j < NJ; j++) st.qd[j] = S0[L.S_QD + j]; for (let k = 0; k < 6; k++) st.v0[k] = S0[L.S_V0 + k];
sim.kinematics(st);
const ep0 = gpu.ep0, cmd = { task, goalX: ep0[8] > 0.5 ? ep0[4] : null, goalZ: ep0[8] > 0.5 ? ep0[5] : null, speed: ep0[6] };
if (taskName === 'crawl') { const q = Float64Array.from(body.anatomicalPose); for (const sd of ['l', 'r']) for (const [n, v] of [['thigh', 'flex', 1.31], ['calf', 'flex', 1.67], ['foot', 'dorsiflex', -0.6], ['upperarm', 'abduct', 0], ['upperarm', 'forward', 1.0], ['lowerarm', 'flex', 0.05], ['radius', 'pronate', -0.41], ['hand', 'flex', -1.5]].map(([a, b, c]) => [`${a}_${sd}.${b}`, c])) q[body.jointIndex(n)] = v; cmd.pose = { q, up: [0, Math.cos(1.75), -Math.sin(1.75)], stepsLeft: 0 }; }
const risePack = taskName === 'rise' ? solveHumanRisePoses(body) : null;
let riseLead = ep0[4], riseStage = Math.round(ep0[5]);
if (taskName === 'standup') cmd.pose = { q: Array.from(spec.ref), up: [0, 1, 0], stepsLeft: 0 };
if (taskName === 'onefoot') { cmd.lift = ep0[4]; cmd.pose = { q: Array.from(spec.ref), up: [0, 1, 0], stepsLeft: ep0[5] }; }
const obs = new Float32Array(spec.OBS), act = new Float32Array(spec.ACT), fa = new Float32Array(spec.ACT), target = new Float64Array(NJ);
console.log(`${taskName}: gym body ${gpu.b} (episode of ${gpu.maxSteps} ticks) against the CPU path; weights file and checkpoint must be the same update`);
const name = (i) => (i >= spec.O_Q && i < spec.O_Q + NJ ? `q ${body.joints[i - spec.O_Q].name}` : i >= spec.O_QD && i < spec.O_QD + NJ ? `qd ${body.joints[i - spec.O_QD].name}` : i >= spec.O_POSE && i < spec.O_POSE + NJ ? `pose ${body.joints[i - spec.O_POSE].name}` : i >= spec.O_F && i < spec.O_F + 6 ? `force ${['footL', 'footR', 'palmL', 'palmR', 'handBack', 'other'][i - spec.O_F]}` : i >= spec.O_KEY && i < spec.O_KEY + 15 ? `key point ${i - spec.O_KEY}` : i >= spec.O_GOAL && i < spec.O_GOAL + 3 ? `goal ${i - spec.O_GOAL}` : i === spec.O_SPEED ? 'speed' : i >= spec.O_TASK && i < spec.O_TASK + 8 ? `task ${i - spec.O_TASK}` : i >= spec.O_POSEUP ? `pose-up/time ${i - spec.O_POSEUP}` : `root ${i}`);
for (let t = 0; t < gpu.ticks.length; t++) {
  const g = gpu.ticks[t];
  if (risePack) { const wp = humanRiseWaypoint(risePack, riseStage, riseLead); cmd.pose = { q: wp.q, up: wp.up, stepsLeft: 0 }; }
  packHumanObservation(spec, st, cmd, obs);
  let dObs = 0, iObs = 0; for (let i = 0; i < spec.OBS; i++) { const d = Math.abs(obs[i] - g.obs[i]); if (d > dObs) { dObs = d; iObs = i; } }
  evaluateHumanPolicy(spec, obs, W, act);
  for (let j = 0; j < spec.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act[j])) + 0.35 * fa[j];
  for (let j = 0; j < NJ; j++) target[j] = humanJointTarget(spec, j, Math.max(-1, Math.min(1, fa[j])));
  let dT = 0, iT = 0; for (let j = 0; j < NJ; j++) { const d = Math.abs(target[j] - g.target[j]); if (d > dT) { dT = d; iT = j; } }
  stepHumanControlTeacher(teacher, st, target, { stiffness: humanStiffness(fa[spec.ACT_STIFF]) }, { maxIter: 4 });
  if (risePack) riseStage = advanceHumanRiseStage(body, risePack, st, riseStage, riseLead);
  let dQ = 0, iQ = 0; for (let j = 0; j < NJ; j++) { const d = Math.abs(st.q[j] - g.q[j]); if (d > dQ) { dQ = d; iQ = j; } }
  if (t < 6 || t % 10 === 0) console.log(`tick ${String(t).padStart(3)}: observation differs by ${dObs.toFixed(4)} (${name(iObs)}: cpu ${obs[iObs].toFixed(3)} gpu ${g.obs[iObs].toFixed(3)}) | target by ${dT.toFixed(4)} rad (${body.joints[iT].name}) | after the step joints by ${dQ.toFixed(4)} rad (${body.joints[iQ].name}); pelvis height cpu ${st.pos[1].toFixed(3)} gpu ${g.pos[1].toFixed(3)}`);
}
