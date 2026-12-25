// Rolls the motor policy out on the CPU solver of the musculoskeletal body (mean action; the pose teacher fires the
// muscles) and draws it: bones as dark lines joint to joint, every muscle line coloured by how hard it is firing
// (grey at rest to red at full), the skin contact spheres the physics collides with, side view and front view. Prints what it achieved.
//   node scripts/render-human.mjs <drag|crawl|stand> [--seed=1] [--seconds=8] [--out=captures/human_<task>] [--weights=<file>]
//   node scripts/render-human.mjs pose [--trial=140_01] [--from=0] [--gap=5]   start and goal from the pose library;
//     the goal pose is drawn as a blue ghost at the pelvis; --chain=N then follows the next N goals of the clip in the capture's own time.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildHumanBody, HB_LS, HB_PS, HB_CS, HB_XS } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';
import { createMuscleTeacher, stepHumanControlTeacher } from '../js/human-muscle-teacher.js';
import { packHumanPoseLibrary, humanPoseStride } from '../js/human-pose-library.js';
import { HUMAN_LIFT_POSE } from '../js/human-policy.js';
import { humanPolicySpec, packHumanObservation, evaluateHumanPolicy, humanJointTarget, humanStiffness, humanMuscleExcitation, HUMAN_TASK_NAMES } from '../js/human-policy.js';
import { solveHumanRisePoses, humanRiseWaypoint, advanceHumanRiseStage, RISE_STAGE_NAMES } from '../js/human-rise-poses.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), opt = (f, d) => (args.find((a) => a.startsWith(f + '=')) || '').split('=')[1] || d;
const taskName = args.find((a) => !a.startsWith('--')) || 'drag', task = HUMAN_TASK_NAMES.indexOf(taskName);
const seconds = Number(opt('--seconds', 8)), outBase = path.resolve(ROOT, opt('--out', `captures/human_${taskName}`));
const body = sim.calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json')))));
const wMod = await import(`${pathToFileURL(path.resolve(ROOT, opt('--weights', 'js/models/human-motor-weights.js'))).href}?t=${Date.now()}`);
const W = wMod.HUMAN_MOTOR_WEIGHTS;
const mSpecNew = humanPolicySpec(body, { directMuscle: true, withSensors: true });
const mSpecOld = humanPolicySpec(body, { directMuscle: true, withSensors: false });
const pSpecOld = humanPolicySpec(body, { directMuscle: false, withSensors: false });
const directMuscle = !!wMod.HUMAN_MOTOR_DIRECT_MUSCLE || W.length === mSpecNew.WEIGHTS || W.length === mSpecOld.WEIGHTS;
const withSensors = directMuscle ? W.length !== mSpecOld.WEIGHTS : W.length !== pSpecOld.WEIGHTS;
const teacher = createMuscleTeacher(body), spec = humanPolicySpec(body, { directMuscle, withSensors }), L = body.layout, M = body.data;
let s0 = Number(opt('--seed', 1)) >>> 0;
const rnd = () => { s0 = (s0 + 0x6D2B79F5) >>> 0; let t = s0; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const J = (n) => body.jointIndex(n), q = Float64Array.from(body.anatomicalPose);
const both = (n, v) => { q[J(n.replace('*', 'l'))] = v; q[J(n.replace('*', 'r'))] = v; };
let pitch = 0;
let risePack = null, riseStage = 1, riseLead = 1, riseStartIdx = 0;
const riseCleared = [];
// Start poses as the gym's (js/wgsl/human-gym.js).
if (task === 0) { q.fill(0); pitch = 1.48; both('upperarm_*.abduct', 1.1); both('upperarm_*.forward', 0.25); both('lowerarm_*.flex', 0.8); both('radius_*.pronate', 0); both('hand_*.flex', -0.4); }
else if (taskName === 'rise') {
  // --start=quad (default) | tucked | kneel | half | split; --lead=l (default) | r
  risePack = solveHumanRisePoses(body);
  const sName = opt('--start', 'quad');
  riseStartIdx = Math.max(0, Math.min(4, RISE_STAGE_NAMES.indexOf(sName)));
  riseLead = opt('--lead', 'l').toLowerCase() === 'r' ? -1 : 1;
  const p0 = riseLead < 0 ? risePack.stagesR[riseStartIdx] : risePack.stages[riseStartIdx];
  q.set(p0.q); pitch = p0.pitch;
  riseStage = riseStartIdx + 1;
} else if (taskName === 'standup') {
  // --start=crouch | squat | sitting | crawl | prone | back: matches js/wgsl/human-gym.js T_STANDUP starts.
  const start = opt('--start', 'crawl'), crouch = (d) => { both('calf_*.flex', 0.10 + d * 1.95); both('thigh_*.flex', 0.05 + d * 1.75); both('foot_*.dorsiflex', Math.min(0.42, 0.05 + d * 0.45)); q[J('spine_01.flex')] = d * 0.12; q[J('spine_02.flex')] = d * 0.12; both('upperarm_*.forward', d * 0.9); };
  if (start === 'crouch') { crouch(0.4); pitch = 0.27 * (0.4 - 0.35) / 0.30; }
  else if (start === 'squat') { crouch(0.85); pitch = 0.27; }
  else if (start === 'sitting') {
    q.fill(0); pitch = -0.22;
    both('thigh_*.flex', 1.85); both('thigh_*.abduct', -0.24); both('thigh_*.twist', 0.20);
    both('calf_*.flex', 1.25); both('foot_*.dorsiflex', 0.15);
    q[J('spine_01.flex')] = 0.14; q[J('spine_02.flex')] = 0.12; q[J('spine_03.flex')] = 0.08;
    both('upperarm_*.abduct', -1.10); both('upperarm_*.forward', -0.10);
    both('lowerarm_*.flex', 0.25); both('radius_*.pronate', 0.25); both('hand_*.flex', -1.00);
  } else if (start === 'prone') {
    q.fill(0); pitch = 1.54;
    both('thigh_*.twist', 0.18); both('thigh_*.abduct', -0.05);
    both('calf_*.flex', 0.08); both('foot_*.dorsiflex', -0.40);
    both('upperarm_*.abduct', -0.75); both('upperarm_*.forward', 0.45); both('upperarm_*.twist', -0.15);
    both('lowerarm_*.flex', 1.35); both('radius_*.pronate', 0.45); both('hand_*.flex', -0.90);
  } else if (start === 'back' || start === 'supine') {
    q.fill(0); pitch = -1.52;
    both('thigh_*.twist', 0.18); both('thigh_*.abduct', -0.08);
    both('calf_*.flex', 0.20); both('foot_*.dorsiflex', -0.15);
    both('clavicle_*.protract', 0.08);
    both('upperarm_*.abduct', -1.25); both('upperarm_*.forward', -0.06); both('upperarm_*.twist', 0.12);
    both('lowerarm_*.flex', 0.20); both('radius_*.pronate', 0.35); both('hand_*.flex', 0.0);
  } else {
    q.fill(0); pitch = 1.72; both('thigh_*.flex', 1.31); both('calf_*.flex', 1.67); both('foot_*.dorsiflex', -0.6); both('upperarm_*.abduct', 0); both('upperarm_*.forward', 1.20); both('lowerarm_*.flex', 0.05); both('radius_*.pronate', -0.41); both('hand_*.flex', -1.5);
  }
} else if (task === 1) { q.fill(0); pitch = 1.72; both('thigh_*.flex', 1.31); both('calf_*.flex', 1.67); both('foot_*.dorsiflex', -0.6); both('upperarm_*.abduct', 0); both('upperarm_*.forward', 1.20); both('lowerarm_*.flex', 0.05); both('radius_*.pronate', -0.41); both('hand_*.flex', -1.5); }
const st = sim.createHumanState(body), ghost = sim.createHumanState(body);
const TASK_POSE = HUMAN_TASK_NAMES.indexOf('pose');
let lib = null, poseAt = 0, gap = Number(opt('--gap', 5)), chain = Number(opt('--chain', 0)), goal = null, deadline = 0;
const upOf = (g) => [2 * (g[0] * g[1] + g[3] * g[2]), 1 - 2 * (g[0] * g[0] + g[2] * g[2]), 2 * (g[1] * g[2] - g[3] * g[0])];
const setGoal = (i) => { const o = i * lib.stride; goal = { q: Float64Array.from(lib.data.subarray(o, o + L.NJ)), quat: Array.from(lib.data.subarray(o + L.NJ, o + L.NJ + 4)), h: lib.data[o + 2 * L.NJ + 10], vel: Array.from(lib.data.subarray(o + 2 * L.NJ + 7, o + 2 * L.NJ + 10)) }; goal.up = upOf(goal.quat); };
if (task === TASK_POSE) {
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/mocap/human-pose-library.json'), 'utf8'));
  const raw = fs.readFileSync(path.join(ROOT, 'assets/mocap/human-pose-library.bin'));
  lib = { stride: humanPoseStride(L.NJ), data: packHumanPoseLibrary(meta, new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4), L.NJ).data, meta: meta.poses };
  const trial = opt('--trial', '140_01'), first = lib.meta.findIndex((m) => m.trial === trial);
  if (first < 0) throw new Error(`no trial ${trial} in the pose library`);
  poseAt = first + Number(opt('--from', 0));
  const o = poseAt * lib.stride;
  sim.resetHumanState(st, { q: Float64Array.from(lib.data.subarray(o, o + L.NJ)), quat: Array.from(lib.data.subarray(o + L.NJ, o + L.NJ + 4)) });
  // Moving as the person was (as the gym starts it).
  for (let j = 0; j < L.NJ; j++) st.qd[j] = Math.max(-12, Math.min(12, lib.data[o + L.NJ + 4 + j]));
  for (let k = 0; k < 6; k++) st.v0[k] = lib.data[o + 2 * L.NJ + 4 + k];
  setGoal(poseAt + gap); deadline = gap * 10;
} else sim.resetHumanState(st, { q, pitch, yaw: (rnd() - 0.5) * 0.3 });
const up0 = st.R_w[4], fwd = (() => { const fx = up0 > 0.6 ? st.R_w[2] : st.R_w[1], fz = up0 > 0.6 ? st.R_w[8] : st.R_w[7], n = Math.hypot(fx, fz) || 1; return [fx / n, fz / n]; })();
const hasGoal = task === 0 || task === 1 || task === 6;
// --turn=<deg>: the goal lies that far round to one side of where the body faces (it has to turn to it).
const turn = Number(opt('--turn', 0)) * Math.PI / 180, gdir = [fwd[0] * Math.cos(turn) - fwd[1] * Math.sin(turn), fwd[0] * Math.sin(turn) + fwd[1] * Math.cos(turn)];
const goalDist = task === 6 ? 30 : 5;
const turnAt = Number(opt('--turn-at', -1)), turn2 = Number(opt('--turn2', 0)) * Math.PI / 180;
const cmd = { task, goalX: hasGoal ? gdir[0] * goalDist : null, goalZ: hasGoal ? gdir[1] * goalDist : null, speed: task === 0 ? 0.3 : (task === 1 ? 0.2 + 0.3 * Number(opt('--level', 0)) : (task === 6 ? Number(opt('--speed', 1.0)) : 0)) };

const Wd = 960, Hd = 540, SIDE = 620, S = 250, GY = 470;
const frame = Buffer.alloc(Wd * Hd * 3);
const px = (x, y, c) => { if (x >= 0 && x < Wd && y >= 0 && y < Hd) { const k = (y * Wd + x) * 3; frame[k] = c[0]; frame[k + 1] = c[1]; frame[k + 2] = c[2]; } };
const line = (x0, y0, x1, y1, c, w, lo, hi) => { const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0))); for (let i = 0; i <= n; i++) { const x = Math.round(x0 + (x1 - x0) * i / n), y = Math.round(y0 + (y1 - y0) * i / n); for (let dy = -w; dy <= w; dy++) for (let dx = -w; dx <= w; dx++) if (dx * dx + dy * dy <= w * w && x + dx >= lo && x + dx < hi) px(x + dx, y + dy, c); } };
const pw = new Float64Array(3);
const world = (b, lx, ly, lz) => { const R = st.R_w, r = b * 9; pw[0] = st.p_w[b * 3] + R[r] * lx + R[r + 1] * ly + R[r + 2] * lz; pw[1] = st.p_w[b * 3 + 1] + R[r + 3] * lx + R[r + 4] * ly + R[r + 5] * lz; pw[2] = st.p_w[b * 3 + 2] + R[r + 6] * lx + R[r + 7] * ly + R[r + 8] * lz; return pw; };
// One body (bones, head, muscle lines) in one view. tint null: the physics body, muscles reddening as they fire;
// tint set: the goal pose, the same body drawn whole in that colour.
function drawFigure(S_, view, proj, lo, hi, tint) {
  const keepP = st.p_w, keepR = st.R_w; st.p_w = S_.p_w; st.R_w = S_.R_w;
  const bone = tint ?? [30, 30, 36];
  for (let m = 0; m < L.NM; m++) {
    const o = L.M_LINE + m * HB_LS, np = M[o + 5] | 0, p0 = M[o + 6] | 0, lig = M[o + 10] === 0, a = lig || tint ? 0 : S_.act[M[o] | 0];
    const col = tint ? [tint[0] + 90, tint[1] + 70, tint[2] + 20] : (lig ? [60, 150, 90] : [150 + 100 * a, 150 - 120 * a, 150 - 120 * a]);
    if (!lig && a < 0.04 && (m % 3)) continue;   // thin out resting muscles so firing ones read
    let prev = null;
    for (let i = 0; i < np; i++) { const po = L.M_PT + (p0 + i) * HB_PS, p = proj(world(M[po] | 0, M[po + 1], M[po + 2], M[po + 3]), view); if (prev) line(prev[0], prev[1], p[0], p[1], col, a > 0.3 ? 1 : 0, lo, hi); prev = p; }
  }
  body.json.segments.forEach((sg, si) => { if (si === 0) return; const a = proj(world(body.segBody[sg.parent], 0, 0, 0), view), b = proj(world(body.segBody[si], 0, 0, 0), view); line(a[0], a[1], b[0], b[1], bone, /^(thigh|calf|upperarm|lowerarm|spine|neck|head|foot)/.test(sg.name) ? 2 : 1, lo, hi); });
  // The skin the physics collides with: every contact sphere of the body table, at its true place and radius
  // (sampled from the scanned skin; this, with the scan's mass, is the body shape the training sees).
  const skin = tint ? [tint[0] + 60, tint[1] + 50, tint[2]] : [120, 110, 100], sc = S * (view ? 0.7 : 1);
  for (let ci = 0; ci < L.NC; ci++) {
    const ct = L.M_CT + ci * HB_CS, c = proj(world(M[ct] | 0, M[ct + 1], M[ct + 2], M[ct + 3]), view), r = M[ct + 4] * sc, n = Math.max(8, Math.ceil(r * 1.5));
    for (let t = 0; t < n; t++) { const a0 = t / n * 6.283, a1 = (t + 1) / n * 6.283; line(c[0] + Math.cos(a0) * r, c[1] + Math.sin(a0) * r, c[0] + Math.cos(a1) * r, c[1] + Math.sin(a1) * r, skin, 0, lo, hi); }
  }
  st.p_w = keepP; st.R_w = keepR;
}
function draw(camU) {
  for (let y = 0; y < Hd; y++) for (let x = 0; x < Wd; x++) { const sky = y < GY; let c = sky ? 240 : 205; if (!sky && x < SIDE) { const u = camU + (x - SIDE / 2) / S; c = (Math.floor(u * 2) & 1) ? 196 : 212; } if (x === SIDE || x === SIDE + 1) c = 110; px(x, y, [c, c, sky ? c + 4 : c - 6]); }
  const proj = (p, view) => { const u = p[0] * fwd[0] + p[2] * fwd[1], w = p[0] * fwd[1] - p[2] * fwd[0]; return view === 0 ? [SIDE / 2 + (u - camU) * S, GY - p[1] * S] : [SIDE + (Wd - SIDE) / 2 + (w - (st.pos[0] * fwd[1] - st.pos[2] * fwd[0])) * S * 0.7, GY - p[1] * S * 0.7]; };
  for (const view of [0, 1]) {
    const lo = view === 0 ? 0 : SIDE + 2, hi = view === 0 ? SIDE : Wd;
    if (goal || risePack) drawFigure(ghost, view, proj, lo, hi, [50, 95, 215]);
    drawFigure(st, view, proj, lo, hi, null);
  }
  if (cmd.goalX != null) { const x = Math.round(SIDE / 2 + (5 - camU) * S); if (x > 2 && x < SIDE - 2) line(x, GY - 60, x, GY, [200, 40, 40], 1, 0, SIDE); }
}

const ff = args.includes('--no-video') ? null : spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${Wd}x${Hd}`, '-r', '50', '-i', '-', '-pix_fmt', 'yuv420p', '-r', '25', `${outBase}.mp4`], { stdio: ['pipe', 'inherit', 'inherit'] });
const liftCentre = (lift) => { if (!lift) return null; const c = Array.from(spec.ref), sd = lift > 0 ? 'l' : 'r'; c[J(`thigh_${sd}.flex`)] = HUMAN_LIFT_POSE.thigh; c[J(`calf_${sd}.flex`)] = HUMAN_LIFT_POSE.calf; return c; };
let oneN = 0, oneOk = 0;
const stood = { run: 0, at: -1, held: 0, offMax: 0, offSum: 0, offN: 0, backMax: 0 };
const walkG = { ticks: 0, steps: 0, altSteps: 0, lastFoot: 0, airL: 0, airR: 0, peakKneeL: 0, peakKneeR: 0, peakClrL: 0, peakClrR: 0, knees: [], clrs: [], airs: [], armAntiSum: 0, backMax: 0, elbSum: 0, flight: 0, headUpSum: 0, headLookSum: 0, hyoidSum: 0, turned: false, fellAt: -1 };
const hyoidGroups = [...new Set(body.lines.filter((ln) => /hyoid/i.test(body.json.muscles[ln.source].name)).map((ln) => ln.group))];
const gait = { ticks: 0, bothUp: 0, changes: 0, diagonal: 0, sign: 0, handSum: 0, kneeSum: 0, hands: [0, 0, 0, 0], knees: [0, 0, 0, 0], diagStep: 0, sameStep: 0, bout: [null, null], steps: [], prev: null };
const obs = new Float32Array(spec.OBS), act = new Float32Array(spec.ACT), fa = new Float32Array(spec.ACT), target = new Float64Array(L.NJ);
const x0 = st.pos[0], z0 = st.pos[2];
let camU = 0, exc = 0, backF = 0, palmF = 0, n = 0, maxPelv = 0, maxHead = 0;
const track = [];
sim.kinematics(st);   // as the gym starts a body: placed, not yet stepped (a first tick with no muscles let it sag, which training never sees)
let goalsLeft = chain, steps = Math.round(seconds / sim.HB_CONTROL_DT), since = 0, best = 9, err0 = 0;
const poseErr = () => { let se = 0, sw = 0; for (let j = 0; j < L.NJ; j++) if (M[L.M_TEACH + j * 3] > 0 && !/^(ball|hand)_/.test(body.joints[j].name)) { const d = goal.q[j] - st.q[j]; se += d * d; sw++; } const u = st.R_w[3] * goal.up[0] + st.R_w[4] * goal.up[1] + st.R_w[5] * goal.up[2]; return Math.sqrt(se / sw) + 0.5 * (1 - Math.max(-1, Math.min(1, u))) + Math.abs(st.pos[1] - goal.h) + 0.3 * Math.min(3, Math.hypot(st.v0[3] - goal.vel[0], st.v0[4] - goal.vel[1], st.v0[5] - goal.vel[2])); };
const placeGhost = () => { sim.resetHumanState(ghost, { q: goal.q, quat: goal.quat, y: goal.h }); const dx = st.pos[0] - ghost.pos[0], dz = st.pos[2] - ghost.pos[2]; for (let b = 0; b < L.NB; b++) { ghost.p_w[b * 3] += dx; ghost.p_w[b * 3 + 2] += dz; } };
if (goal) { steps = deadline * (1 + chain) + 50; err0 = poseErr(); }
for (let k = 0; k < steps; k++) {
  // One-foot task: both feet for 0.8 s, then lift left 2 s, both 0.5 s, lift right 2 s, and round again.
  if (taskName === 'onefoot') { const t = (k * 0.02 - 0.8) % 5; cmd.lift = k * 0.02 < 0.8 ? 0 : (t < 2 ? 1 : (t < 2.5 ? 0 : (t < 4.5 ? -1 : 0))); }
  if (taskName === 'standup') cmd.pose = { q: Array.from(spec.ref), up: [0, 1, 0], stepsLeft: 0 };   // the standing posture, shown only
  if (taskName === 'rise') {
    const wp = humanRiseWaypoint(risePack, riseStage, riseLead);
    cmd.pose = { q: wp.q, up: wp.up, stepsLeft: 0 };   // current rising waypoint, shown only (action 0 stays plain standing)
    const yawNow = Math.atan2(fwd[0], fwd[1]);
    sim.resetHumanState(ghost, { q: Float64Array.from(wp.q), pitch: wp.pitch, yaw: yawNow });
    const dx = st.pos[0] - ghost.pos[0], dz = st.pos[2] - ghost.pos[2];
    for (let b = 0; b < L.NB; b++) { ghost.p_w[b * 3] += dx; ghost.p_w[b * 3 + 2] += dz; }
  }
  if (taskName === 'crawl') cmd.pose = { q, up: [0, Math.cos(1.72), -Math.sin(1.72)], stepsLeft: 0 };   // the hands-and-knees posture, shown only
  if (taskName === 'onefoot') cmd.pose = { q: liftCentre(cmd.lift) ?? Array.from(spec.ref), up: [0, 1, 0], stepsLeft: 50 };   // the end result, shown only
  if (goal) { cmd.pose = { q: goal.q, up: goal.up, stepsLeft: steps - k, vel: goal.vel }; placeGhost(); }
  packHumanObservation(spec, st, cmd, obs);
  if (args.includes('--zero')) act.fill(0); else evaluateHumanPolicy(spec, obs, W, act);   // --zero: no policy, the pose teacher alone
  for (let j = 0; j < spec.ACT; j++) {
    const ac = Math.max(-1.15, Math.min(1.15, act[j]));
    fa[j] = directMuscle ? ac : (0.65 * ac + 0.35 * fa[j]);
  }
  if (args.includes('--pinned') && (k === 5 || k === 50 || k === 150)) { let p = 0, big = 0; for (let j = 0; j < spec.ACT; j++) { if (Math.abs(act[j]) > 0.97) p++; if (Math.abs(act[j]) > 0.8) big++; } console.log(`tick ${k}: ${p} of ${spec.ACT} action outputs pinned at their limit (|a| > 0.97), ${big} above 0.8`); }
  // One-foot task: the brace of the gym at --level (a hold on the pelvis that is gone at level 0.6).
  const hold = taskName === 'onefoot' ? 900 * Math.max(0, 1 - Number(opt('--level', 0)) / 0.6) : 0;
  const env = hold > 0 ? { maxIter: 4, externalForcePelvis: [-hold * (st.pos[0] - x0) - 0.1 * hold * st.comVelWorld[0], Math.max(0, 3 * hold * (body.standPelvisY - st.pos[1]) - 0.3 * hold * st.comVelWorld[1]), -hold * (st.pos[2] - z0) - 0.1 * hold * st.comVelWorld[2]] } : { maxIter: 4 };
  if (taskName === 'walk' && turnAt > 0 && !walkG.turned && k * 0.02 >= turnAt) {
    walkG.turned = true;
    const gx0 = cmd.goalX - st.pos[0], gz0 = cmd.goalZ - st.pos[2], gn = Math.hypot(gx0, gz0) || 1;
    const ux = gx0 / gn, uz = gz0 / gn;
    const nx = ux * Math.cos(turn2) - uz * Math.sin(turn2), nz = ux * Math.sin(turn2) + uz * Math.cos(turn2);
    cmd.goalX = st.pos[0] + nx * 30; cmd.goalZ = st.pos[2] + nz * 30;
  }
  let e;
  if (directMuscle && !args.includes('--hold')) {
    const excVec = new Float32Array(L.NG);
    for (let g = 0; g < L.NG; g++) excVec[g] = humanMuscleExcitation(fa[g]);
    sim.stepHumanControl(st, excVec, env);
    e = excVec;
  } else {
    if (args.includes('--hold')) { target.set(q); } else {
      const centre = (goal ? Array.from(goal.q, (g, i) => Math.max(-3, Math.min(3, g - st.q[i])) + st.q[i]) : (taskName === 'crawl' ? q : null));
      for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(spec, j, Math.max(-1, Math.min(1, fa[j])), centre);
    }
    e = stepHumanControlTeacher(teacher, st, target, { stiffness: humanStiffness(fa[spec.ACT_STIFF]) }, env);
  }
  if (taskName === 'walk') {
    const seg = (nm) => body.segBody[body.json.segments.findIndex((x) => x.name === nm)];
    const bFL = seg('foot_l'), bFR = seg('foot_r'), bHL = seg('hand_l'), bHR = seg('hand_r');
    const fx = st.R_w[2], fz_ = st.R_w[8], fn = Math.hypot(fx, fz_) || 1, fux = fx / fn, fuz = fz_ / fn;
    const fL = st.footForceL > 5, fR = st.footForceR > 5;
    if (!fL && !fR) walkG.flight++;
    if (fL) {
      if (walkG.airL >= 4) { walkG.steps++; if (walkG.lastFoot <= 0) walkG.altSteps++; walkG.lastFoot = 1; walkG.airs.push(walkG.airL * 0.02); walkG.knees.push(walkG.peakKneeL * 57.3); walkG.clrs.push(walkG.peakClrL * 100); }
      walkG.airL = 0; walkG.peakKneeL = 0; walkG.peakClrL = 0;
    } else { walkG.airL++; walkG.peakKneeL = Math.max(walkG.peakKneeL, st.q[J('calf_l.flex')]); walkG.peakClrL = Math.max(walkG.peakClrL, st.p_w[bFL * 3 + 1] - st.p_w[bFR * 3 + 1]); }
    if (fR) {
      if (walkG.airR >= 4) { walkG.steps++; if (walkG.lastFoot >= 0) walkG.altSteps++; walkG.lastFoot = -1; walkG.airs.push(walkG.airR * 0.02); walkG.knees.push(walkG.peakKneeR * 57.3); walkG.clrs.push(walkG.peakClrR * 100); }
      walkG.airR = 0; walkG.peakKneeR = 0; walkG.peakClrR = 0;
    } else { walkG.airR++; walkG.peakKneeR = Math.max(walkG.peakKneeR, st.q[J('calf_r.flex')]); walkG.peakClrR = Math.max(walkG.peakClrR, st.p_w[bFR * 3 + 1] - st.p_w[bFL * 3 + 1]); }
    const footLead = (st.p_w[bFL * 3] - st.p_w[bFR * 3]) * fux + (st.p_w[bFL * 3 + 2] - st.p_w[bFR * 3 + 2]) * fuz;
    const handLead = (st.p_w[bHL * 3] - st.p_w[bHR * 3]) * fux + (st.p_w[bHL * 3 + 2] - st.p_w[bHR * 3 + 2]) * fuz;
    if (Math.abs(footLead) > 0.05 && handLead * footLead < 0) walkG.armAntiSum++;
    const backBend = ['spine_01', 'spine_02', 'spine_03', 'spine_04', 'spine_05', 'neck_01', 'neck_02', 'head'].reduce((t, nm) => t + Math.max(0, -st.q[J(nm + '.flex')]), 0) * 57.3;
    walkG.backMax = Math.max(walkG.backMax, backBend);
    walkG.elbSum += 0.5 * (st.q[J('lowerarm_l.flex')] + st.q[J('lowerarm_r.flex')]) * 57.3;
    const hr = spec.key.head * 9;
    walkG.headUpSum += st.R_w[hr + 4];
    const hfx = st.R_w[hr + 2], hfz = st.R_w[hr + 8], hfn = Math.hypot(hfx, hfz) || 1;
    const gxW = cmd.goalX - st.pos[0], gzW = cmd.goalZ - st.pos[2], gnW = Math.hypot(gxW, gzW) || 1;
    walkG.headLookSum += Math.max(0, (hfx * gxW + hfz * gzW) / (hfn * gnW));
    if (hyoidGroups.length) walkG.hyoidSum += hyoidGroups.reduce((t, g) => t + st.act[g], 0) / hyoidGroups.length;
    walkG.ticks++;
    if (walkG.fellAt < 0 && (st.pos[1] < 0.60 * body.standPelvisY || st.R_w[4] < 0.55)) walkG.fellAt = k * 0.02;
  }
  if (taskName === 'crawl') {
    // Gait: changes of leading hand, how many came with the knees the other way round, time with both hands up.
    const seg = (nm) => body.segBody[body.json.segments.findIndex((x) => x.name === nm)], P = (nm) => [st.p_w[seg(nm) * 3], st.p_w[seg(nm) * 3 + 2]];
    const hx = st.R_w[1], hz = st.R_w[7], hn = Math.hypot(hx, hz) || 1, lead = (a, b) => ((P(a)[0] - P(b)[0]) * hx + (P(a)[1] - P(b)[1]) * hz) / hn;
    const hand = lead('hand_l', 'hand_r'), knee = lead('calf_l', 'calf_r');
    // Stepping: a hand is stepping while it travels forward over the ground faster than 0.15 m/s, planted otherwise.
    const hL = P('hand_l'), hR = P('hand_r'), kL = P('calf_l'), kR = P('calf_r');
    if (gait.prev) {
      const v = (a, b) => ((a[0] - b[0]) * hx + (a[1] - b[1]) * hz) / hn / sim.HB_CONTROL_DT;
      const mv = [v(hL, gait.prev[0]) > 0.15, v(hR, gait.prev[1]) > 0.15, v(kL, gait.prev[2]) > 0.15, v(kR, gait.prev[3]) > 0.15];
      gait.hands[(mv[0] ? 1 : 0) + (mv[1] ? 2 : 0)]++; gait.knees[(mv[2] ? 1 : 0) + (mv[3] ? 2 : 0)]++;
      if (mv[0] && mv[3]) gait.diagStep++; if (mv[1] && mv[2]) gait.diagStep++; if (mv[0] && mv[2]) gait.sameStep++; if (mv[1] && mv[3]) gait.sameStep++;
      for (const [i, pt] of [[0, hL], [1, hR]]) {   // a step: one unbroken bout of stepping; its length over the ground
        if (mv[i]) { if (!gait.bout[i]) gait.bout[i] = { from: pt.slice(), ticks: 0 }; gait.bout[i].ticks++; }
        else if (gait.bout[i]) { const b = gait.bout[i]; if (b.ticks >= 3) gait.steps.push([Math.hypot(pt[0] - b.from[0], pt[1] - b.from[1]), b.ticks * sim.HB_CONTROL_DT]); gait.bout[i] = null; }
      }
    }
    gait.prev = [hL.slice(), hR.slice(), kL.slice(), kR.slice()];
    gait.ticks++; if (st.palmForceL < 1 && st.palmForceR < 1) gait.bothUp++; gait.handSum += hand; gait.kneeSum += knee;
    if (Math.abs(hand) > 0.04 && Math.sign(hand) !== gait.sign) { if (gait.sign) { gait.changes++; if (hand * knee < 0) gait.diagonal++; } gait.sign = Math.sign(hand); }
  }
  if (args.includes('--muscles') && [5, 15, 30, 60].includes(k)) {
    // Which muscles are working, and what the hips, knees and low back are asked for against what they get.
    const actOf = (re) => { let a = 0, f = 0; for (let m2 = 0; m2 < L.NM; m2++) { const o = L.M_LINE + m2 * HB_LS; if (M[o + 10] > 0 && re.test(body.lines[m2].name)) { a += st.act[M[o] | 0] * M[o + 1]; f += M[o + 1]; } } return f ? (100 * a / f).toFixed(0) : '-'; };
    const tq = (jn) => { const j = J(jn); let got = 0, pos = 0, neg = 0; for (let m2 = 0; m2 < L.NM; m2++) { const o = L.M_LINE + m2 * HB_LS, nj = M[o + 7] | 0, j0 = M[o + 8] | 0; for (let x = 0; x < nj; x++) if ((M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1 === j) { const v = -st.arm[j0 + x] * st.lineCap[m2] * (M[o + 10] > 0 ? 1 : 0); got += v * st.act[M[o] | 0] - st.arm[j0 + x] * st.linePassive[m2]; if (v > 0) pos += v; else neg -= v; } } return `${jn.replace('_l', '')}: at ${(st.q[j] * 57.3).toFixed(0)} deg, target ${(target[j] * 57.3).toFixed(0)}, muscles give ${got.toFixed(0)} N.m (could give +${pos.toFixed(0)} / -${neg.toFixed(0)})`; };
    console.log(`t=${(k * 0.02).toFixed(1)}s pelvis ${st.pos[1].toFixed(2)} m, trunk upright ${st.R_w[4].toFixed(2)}, feet ${((st.footForceL + st.footForceR) / body.weight).toFixed(2)} x weight`);
    console.log(`   activation %: gluteus maximus ${actOf(/gluteus maximus/)}, hamstrings ${actOf(/biceps femoris|semimembranosus|semitendinosus/)}, vasti ${actOf(/vastus/)}, rectus femoris ${actOf(/rectus femoris/)}, calf ${actOf(/soleus|gastrocnemius/)}, shin ${actOf(/tibialis anterior/)}, back extensors ${actOf(/longissimus thoracis|iliocostalis lumborum|multifidus/)}, abdominals ${actOf(/rectus abdominis|external oblique|internal oblique/)}, hip flexors ${actOf(/iliacus|psoas/)}`);
    console.log(`   ${tq('thigh_l.flex')}; ${tq('calf_l.flex')}; ${tq('foot_l.dorsiflex')}; ${tq('spine_01.flex')}`);
  }
  let m = 0; for (let g = 0; g < L.NG; g++) m += e[g]; exc += m / L.NG; n++;
  backF += st.handBackForce; palmF += st.palmForceL + st.palmForceR;
  maxPelv = Math.max(maxPelv, st.pos[1]); maxHead = Math.max(maxHead, st.p_w[spec.key.head * 3 + 1]);
  const u = (st.pos[0] - x0) * fwd[0] + (st.pos[2] - z0) * fwd[1];
  camU += (u - camU) * 0.08;
  if (goal) {
    since++; const er = poseErr();
    if (goalsLeft === 0 && since >= gap * 10) best = Math.min(best, er);
    if (k % 25 === 0) track.push(`${(k * 0.02).toFixed(1)}s: travelled ${Math.hypot(st.pos[0] - x0, st.pos[2] - z0).toFixed(2)} m at ${Math.hypot(st.comVelWorld[0], st.comVelWorld[2]).toFixed(2)} m/s (goal ${Math.hypot(goal.vel[0], goal.vel[2]).toFixed(2)}), pose error ${er.toFixed(2)}, pelvis ${st.pos[1].toFixed(2)} m (goal ${ghost.pos[1].toFixed(2)}), feet ${((st.footForceL + st.footForceR) / body.weight).toFixed(2)} palms ${((st.palmForceL + st.palmForceR) / body.weight).toFixed(2)} other ${(st.otherForce / body.weight).toFixed(2)} x weight`);
    if (since >= deadline && goalsLeft > 0) { goalsLeft--; track.push(`   goal ${poseAt + gap}: started ${err0.toFixed(2)} away, now ${er.toFixed(2)} away as the next goal takes over`); poseAt += gap; setGoal(poseAt + gap); since = 0; best = 9; err0 = poseErr(); }
  } else if (taskName === 'standup' || taskName === 'rise') {
    if (taskName === 'rise') {
      const nextStage = advanceHumanRiseStage(body, risePack, st, riseStage, riseLead);
      if (nextStage > riseStage) {
        riseCleared.push(`${RISE_STAGE_NAMES[riseStage]}@${(k * 0.02).toFixed(2)}s`);
        riseStage = nextStage;
      }
    }
    const sp = Math.hypot(st.comVelWorld[0], st.comVelWorld[2]), isUp = st.pos[1] > 0.10 + 0.88 * (body.standPelvisY * 0.97 - 0.10) && st.R_w[4] > 0.9;
    const okRise = taskName !== 'rise' || (riseStage === 5 && (st.otherForce + st.palmForceL + st.palmForceR) < 0.05 * body.weight);
    if (isUp && sp < 0.35 && okRise) { stood.run++; if (stood.run === 25 && stood.at < 0) stood.at = k * 0.02; stood.held = Math.max(stood.held, stood.run); } else stood.run = 0;
    const segB = (nm) => body.segBody[body.json.segments.findIndex((x) => x.name === nm)], sup = ['foot_l', 'foot_r', 'ball_l', 'ball_r'].reduce((t, nm) => [t[0] + st.p_w[segB(nm) * 3] / 4, t[1] + st.p_w[segB(nm) * 3 + 2] / 4], [0, 0]);
    const comOff = Math.hypot(st.comWorld[0] - sup[0], st.comWorld[2] - sup[1]);
    const backBend = ['spine_01', 'spine_02', 'spine_03', 'spine_04', 'spine_05', 'neck_01', 'neck_02', 'head'].reduce((t, nm) => t + Math.max(0, -st.q[J(nm + '.flex')]), 0) * 57.3;
    if (st.footForceL + st.footForceR > 0.6 * body.weight) { stood.offMax = Math.max(stood.offMax, comOff); stood.offSum += comOff; stood.offN++; }
    stood.backMax = Math.max(stood.backMax, backBend);
    if (k % 25 === 0) track.push(`${(k * 0.02).toFixed(1)}s${taskName === 'rise' ? ` [->${RISE_STAGE_NAMES[riseStage]}]` : ''}: weight ${(100 * comOff).toFixed(0)} cm from over the feet, back and neck bent back ${backBend.toFixed(0)} deg; pelvis ${st.pos[1].toFixed(2)} m, head ${st.p_w[spec.key.head * 3 + 1].toFixed(2)} m, trunk upright ${st.R_w[4].toFixed(2)}; carried by feet ${((st.footForceL + st.footForceR) / body.weight).toFixed(2)}, palms ${((st.palmForceL + st.palmForceR) / body.weight).toFixed(2)}, knees and the rest ${(st.otherForce / body.weight).toFixed(2)} x weight`);
  } else if (taskName === 'onefoot') {
    const lf = cmd.lift > 0 ? st.footForceL : st.footForceR, sf = cmd.lift > 0 ? st.footForceR : st.footForceL;
    if (cmd.lift) { oneN++; if (lf < 0.02 * body.weight && sf > 0.2 * body.weight) oneOk++; }
    if (k % 25 === 0) track.push(`${(k * 0.02).toFixed(1)}s: ${cmd.lift > 0 ? 'lift LEFT ' : (cmd.lift < 0 ? 'lift RIGHT' : 'both down ')} left foot ${(st.footForceL / body.weight).toFixed(2)} right foot ${(st.footForceR / body.weight).toFixed(2)} x weight, pelvis ${st.pos[1].toFixed(2)} m, upright ${st.R_w[4].toFixed(2)}`);
  } else if (taskName === 'crawl' && args.includes('--hands') && k % 50 === 25) {
    // Where the hand and fingers are: wrist and finger angles, heights above the ground, and what carries the load.
    const seg = (n) => body.segBody[body.json.segments.findIndex((x) => x.name === n)], y = (n) => st.p_w[seg(n) * 3 + 1], d = (n) => (st.q[J(n)] * 57.3).toFixed(0);
    let fHand = 0, fFing = 0;
    for (let ci = 0; ci < L.NC; ci++) { const ct = L.M_CT + ci * HB_CS, nm = body.json.segments[body.segBody.indexOf(M[ct] | 0)].name; if (/_l$/.test(nm)) { if (/^hand_/.test(nm)) fHand += st.contactNormalForce?.[ci] ?? 0; else if (/^(index|middle|ring|pinky|thumb)_/.test(nm)) fFing += st.contactNormalForce?.[ci] ?? 0; } }
    track.push(`${(k * 0.02).toFixed(1)}s left hand: wrist ${d('hand_l.flex')} deg, elbow ${d('lowerarm_l.flex')}, shoulder forward ${d('upperarm_l.forward')}; middle finger joints ${d('middle_01_l.flex')}/${d('middle_02_l.flex')}/${d('middle_03_l.flex')} deg; heights: wrist ${y('hand_l').toFixed(3)} knuckle ${y('middle_01_l').toFixed(3)} fingertip joint ${y('middle_03_l').toFixed(3)} m; palm side force ${(st.palmForceL / body.weight).toFixed(2)} x weight`);
  } else if (taskName === 'crawl' && !args.includes('--hands') && k % 50 === 0) {
    const hx = st.R_w[1], hz = st.R_w[7], hn = Math.hypot(hx, hz) || 1, gx = cmd.goalX - st.pos[0], gz = cmd.goalZ - st.pos[2], gn = Math.hypot(gx, gz) || 1;
    const off = Math.acos(Math.max(-1, Math.min(1, (hx * gx + hz * gz) / (hn * gn)))) * 57.3, vx = st.comVelWorld[0], vz = st.comVelWorld[2];
    track.push(`${(k * 0.02).toFixed(0)}s: ${(5 - gn).toFixed(2)} m closer to the goal, facing ${off.toFixed(0)} deg off it, speed head-first ${((vx * hx + vz * hz) / hn).toFixed(2)} sideways ${Math.abs((vx * hz - vz * hx) / hn).toFixed(2)} m/s, pelvis ${st.pos[1].toFixed(2)} m, head ${st.p_w[spec.key.head * 3 + 1].toFixed(2)} m, palms ${((st.palmForceL + st.palmForceR) / body.weight).toFixed(2)} x weight`);
  } else if (taskName === 'walk' && k % 50 === 0) {
    const fx = st.R_w[2], fz_ = st.R_w[8], fn = Math.hypot(fx, fz_) || 1;
    const gx = cmd.goalX - st.pos[0], gz = cmd.goalZ - st.pos[2], gn = Math.hypot(gx, gz) || 1;
    const off = Math.acos(Math.max(-1, Math.min(1, (fx * gx + fz_ * gz) / (fn * gn)))) * 57.3;
    const vx = st.comVelWorld[0], vz = st.comVelWorld[2];
    const spdG = (vx * gx + vz * gz) / gn;
    track.push(`${(k * 0.02).toFixed(0)}s: dist ${Math.hypot(st.pos[0] - x0, st.pos[2] - z0).toFixed(2)} m, spd->goal ${spdG.toFixed(2)} (cmd ${cmd.speed.toFixed(2)}) m/s, facing ${off.toFixed(0)} deg off, pelvis ${st.pos[1].toFixed(2)} m, up ${st.R_w[4].toFixed(2)}, feet L/R ${(st.footForceL / body.weight).toFixed(2)}/${(st.footForceR / body.weight).toFixed(2)} W`);
  } else if (k % 50 === 0) track.push(`${(k * 0.02).toFixed(0)}s: moved ${u.toFixed(2)} m, pelvis ${st.pos[1].toFixed(2)} m, head ${st.p_w[spec.key.head * 3 + 1].toFixed(2)} m, face-down ${(-st.R_w[5]).toFixed(2)}, palms ${((st.palmForceL + st.palmForceR) / body.weight).toFixed(2)} backs of hands ${(st.handBackForce / body.weight).toFixed(2)} feet ${((st.footForceL + st.footForceR) / body.weight).toFixed(2)} x weight`);
  if (ff) { draw(camU); if (!ff.stdin.write(frame)) await new Promise((r) => ff.stdin.once('drain', r)); }
}
if (ff) { ff.stdin.end(); await new Promise((r) => ff.on('close', r)); execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', `${outBase}.mp4`, '-vf', `select='not(mod(n\\,${Math.max(1, Math.floor(n / 2 / 12))}))',scale=480:-1,tile=4x3`, '-frames:v', '1', `${outBase}_sheet.png`]); }
const moved = (st.pos[0] - x0) * fwd[0] + (st.pos[2] - z0) * fwd[1];
if (goal) console.log(`pose ${opt('--trial', '140_01')}: last goal started ${err0.toFixed(2)} away (rad of joint error + pelvis tilt + metres of height), came within ${best.toFixed(2)} (pass under ${(0.20 + 0.3 * err0).toFixed(2)}); mean muscle excitation ${(exc / n).toFixed(2)}`);
else if (taskName === 'standup' || taskName === 'rise') console.log(`${taskName} from ${opt('--start', taskName === 'rise' ? 'quad' : 'crawl')}${taskName === 'rise' ? ` (${riseLead > 0 ? 'L' : 'R'} lead, cleared: ${riseCleared.join(' -> ') || 'none'}, ended at ->${RISE_STAGE_NAMES[riseStage]})` : ''}: ${stood.at >= 0 ? `stood (hips at standing height, upright, nearly still for half a second) at ${stood.at.toFixed(1)} s and held it ${(stood.held * 0.02).toFixed(1)} s` : 'did not reach a held stand'}; pelvis ended at ${st.pos[1].toFixed(2)} m (standing is ${body.standPelvisY.toFixed(2)}), upright ${st.R_w[4].toFixed(2)}; while on its feet the weight was on average ${(100 * stood.offSum / Math.max(1, stood.offN)).toFixed(0)} cm from over them (at most ${(100 * stood.offMax).toFixed(0)} cm); back and neck bent back at most ${stood.backMax.toFixed(0)} deg; mean backs-of-hands ${(backF / n / body.weight).toFixed(3)} x weight`);
else if (taskName === 'onefoot') console.log(`onefoot: ${seconds} s; on the commanded single foot ${(100 * oneOk / Math.max(1, oneN)).toFixed(0)}% of the lift time; pelvis ended at ${st.pos[1].toFixed(2)} m, upright ${st.R_w[4].toFixed(2)}`);
else if (taskName === 'walk') {
  const med = (a) => (a.length ? a.slice().sort((x, y) => x - y)[a.length >> 1] : 0);
  const dist = Math.hypot(st.pos[0] - x0, st.pos[2] - z0);
  console.log(`walk (cmd ${cmd.speed.toFixed(2)} m/s, turn ${opt('--turn', 0)} deg): ${seconds} s, travelled ${dist.toFixed(2)} m (${(dist / seconds).toFixed(2)} m/s), ${walkG.fellAt >= 0 ? `FELL at ${walkG.fellAt.toFixed(1)} s` : 'NO FALL'}, steps ${walkG.steps} (${walkG.altSteps} alternating), med swing ${med(walkG.airs).toFixed(2)} s, med swing knee ${med(walkG.knees).toFixed(0)} deg, med clearance ${med(walkG.clrs).toFixed(1)} cm, opposite arm swing ${(100 * walkG.armAntiSum / Math.max(1, walkG.ticks)).toFixed(0)}%, mean elbow ${(walkG.elbSum / Math.max(1, walkG.ticks)).toFixed(0)} deg, max back arch ${walkG.backMax.toFixed(0)} deg, flight ${(100 * walkG.flight / Math.max(1, walkG.ticks)).toFixed(0)}%, headUp ${(walkG.headUpSum / Math.max(1, walkG.ticks)).toFixed(3)}, gaze ${(100 * walkG.headLookSum / Math.max(1, walkG.ticks)).toFixed(0)}%, hyoid ${(100 * walkG.hyoidSum / Math.max(1, walkG.ticks)).toFixed(0)}%`);
}
else console.log(`${taskName}: ${seconds} s, moved ${moved.toFixed(2)} m toward the goal (${(moved / seconds).toFixed(2)} m/s), mean muscle excitation ${(exc / n).toFixed(2)}, mean weight on palms ${(palmF / n / body.weight).toFixed(2)} and on backs of hands ${(backF / n / body.weight).toFixed(2)} x body weight, pelvis up to ${maxPelv.toFixed(2)} m, head up to ${maxHead.toFixed(2)} m, clamps ${st.clampCount}`);
if (taskName === 'crawl') console.log(`gait: the leading hand changed ${gait.changes} times (${(gait.changes / seconds).toFixed(1)} a second), ${gait.diagonal} of them with the opposite knee leading; both hands off the floor ${(100 * gait.bothUp / gait.ticks).toFixed(0)}% of the time; on average the left hand is ${(100 * gait.handSum / gait.ticks).toFixed(0)} cm ahead of the right and the left knee ${(100 * gait.kneeSum / gait.ticks).toFixed(0)} cm ahead of the right`);
if (taskName === 'crawl') {
  const pc = (x) => `${(100 * x / Math.max(1, gait.ticks - 1)).toFixed(0)}%`, med = (a) => (a.length ? a.slice().sort((x, y) => x - y)[a.length >> 1] : 0);
  console.log(`hands: both planted ${pc(gait.hands[0])} of the time, one stepping alone ${pc(gait.hands[1] + gait.hands[2])} (left ${pc(gait.hands[1])}, right ${pc(gait.hands[2])}), both stepping together ${pc(gait.hands[3])}; ${gait.steps.length} hand steps, typical step ${(100 * med(gait.steps.map((x) => x[0]))).toFixed(0)} cm in ${med(gait.steps.map((x) => x[1])).toFixed(2)} s`);
  console.log(`knees: both planted ${pc(gait.knees[0])}, one stepping alone ${pc(gait.knees[1] + gait.knees[2])}, both together ${pc(gait.knees[3])}; a hand stepping with the opposite knee ${pc(gait.diagStep)} of the time, with the same-side knee ${pc(gait.sameStep)}`);
}
console.log(track.join('\n'));
if (ff) console.log(`wrote ${outBase}.mp4 and ${outBase}_sheet.png`);
