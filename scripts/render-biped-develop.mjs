// Rolls the developmental policy out on the CPU solver with the mean action, prints what it achieved, and
// draws the body's real flesh capsules (side view and front view) to an mp4 and a contact sheet.
//   node scripts/render-biped-develop.mjs <task> [--seed=1] [--level=0.5] [--sex=male] [--seconds=8] [--out=captures/dev_<task>]
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as sim from '../js/biped-torque-sim.js';
import {
  DEV_TASK_NAMES, DEV_OBS_DIM, DEV_ACT_DIM, DEV_ACT_BRACE, packDevObservations, evaluateDevPolicy, devJointTarget, devCoreBrace,
} from '../js/biped-develop-policy.js';
import { devStartEpisode, devStepEnv, devReward, devEpisodeResult } from './biped-develop-tasks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (f, d) => { const h = args.find((a) => a.startsWith(f + '=')); return h ? h.split('=')[1] : d; };
const taskName = args.find((a) => !a.startsWith('--')) || 'drag';
const task = DEV_TASK_NAMES.indexOf(taskName);
if (task < 0) throw new Error(`unknown task ${taskName}; one of ${DEV_TASK_NAMES.join(', ')}`);
const seed = Number(opt('--seed', 1)), level = Number(opt('--level', 0.5)), seconds = Number(opt('--seconds', 8));
const outBase = path.resolve(ROOT, opt('--out', `captures/dev_${taskName}`));
fs.mkdirSync(path.dirname(outBase), { recursive: true });
const { HUMAN_BIPED_DEVELOP_WEIGHTS: W } = await import(`${pathToFileURL(path.join(ROOT, 'js/models/human-biped-develop-weights.js')).href}?t=${Date.now()}`);

let s0 = seed >>> 0;
const rng = { rand: () => { s0 = (s0 + 0x6D2B79F5) >>> 0; let t = s0; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; } };
const model = sim.buildBipedTorqueModel({ sex: opt('--sex', 'male') });
const st = sim.createBipedTorqueState(model);
const ep = devStartEpisode(st, rng, task, level);
ep.maxSteps = Math.round(seconds / sim.BIPED_CONTROL_DT);

// Fixed camera frame: u along the starting direction of travel, w across it.
const fwd = (() => { const up = st.R_w[4]; const fx = up > 0.6 ? st.R_w[2] : st.R_w[1], fz = up > 0.6 ? st.R_w[8] : st.R_w[7]; const n = Math.hypot(fx, fz) || 1; return [fx / n, fz / n]; })();
const x0 = st.pos[0], z0 = st.pos[2];
const Wd = 960, Hd = 540, SIDE_W = 640, PPM = 230, GROUND_PX = 470;
const frame = Buffer.alloc(Wd * Hd * 3);
const depth = new Float32Array(Wd * Hd);
const caps = model.selfCollision.capsules;
const colorOf = (bi) => (bi >= 10 && bi <= 16 ? [70, 130, 220] : bi >= 17 && bi <= 23 ? [220, 120, 60] : bi >= 24 && bi <= 32 ? [110, 170, 240] : bi >= 33 ? [240, 160, 100] : bi >= 7 && bi <= 9 ? [225, 200, 170] : [150, 150, 158]);
function disc(cx, cy, r, d, col, x0c, x1c) {
  const xa = Math.max(x0c, Math.floor(cx - r)), xb = Math.min(x1c - 1, Math.ceil(cx + r));
  const ya = Math.max(0, Math.floor(cy - r)), yb = Math.min(Hd - 1, Math.ceil(cy + r));
  for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
    const dx = x - cx, dy = y - cy, rr = dx * dx + dy * dy;
    if (rr > r * r) continue;
    const dd = d - Math.sqrt(r * r - rr) / PPM, k = y * Wd + x;
    if (dd >= depth[k]) continue;
    depth[k] = dd;
    const sh = 0.55 + 0.45 * Math.sqrt(1 - rr / (r * r));
    frame[k * 3] = col[0] * sh; frame[k * 3 + 1] = col[1] * sh; frame[k * 3 + 2] = col[2] * sh;
  }
}
function drawFrame(camU) {
  for (let y = 0; y < Hd; y++) for (let x = 0; x < Wd; x++) {
    const k = (y * Wd + x) * 3, sky = y < GROUND_PX;
    const side = x < SIDE_W;
    let c = sky ? 236 - y * 0.05 : 196;
    if (!sky && side) { const u = camU + (x - SIDE_W / 2) / PPM; c = (Math.floor(u * 2) & 1) ? 186 : 204; }
    if (x === SIDE_W || x === SIDE_W + 1) c = 90;
    frame[k] = c; frame[k + 1] = c; frame[k + 2] = sky ? c + 6 : c - 6;
  }
  depth.fill(1e9);
  if (ep.goalX != null) {
    const gu = (ep.goalX - x0) * fwd[0] + (ep.goalZ - z0) * fwd[1];
    const px = SIDE_W / 2 + (gu - camU) * PPM;
    if (px > 2 && px < SIDE_W - 2) for (let y = GROUND_PX - 60; y < GROUND_PX; y++) for (let x = Math.floor(px) - 1; x <= Math.floor(px) + 1; x++) { const k = (y * Wd + x) * 3; frame[k] = 200; frame[k + 1] = 40; frame[k + 2] = 40; }
  }
  if (ep.hasRail) {
    const ru = (ep.railX - x0) * fwd[0] + (ep.railZ - z0) * fwd[1];
    disc(SIDE_W / 2 + (ru - camU) * PPM, GROUND_PX - ep.railY * PPM, 0.022 * PPM, -5, [60, 60, 60], 0, SIDE_W);
  }
  const cw = st.capWorld;
  for (let i = 0; i < caps.length; i++) {
    const c = caps[i], col = colorOf(c.bodyIdx), n = 14;
    for (let s = 0; s <= n; s++) {
      const f = s / n;
      const wx = cw[i * 6] + (cw[i * 6 + 3] - cw[i * 6]) * f - x0, wy = cw[i * 6 + 1] + (cw[i * 6 + 4] - cw[i * 6 + 1]) * f, wz = cw[i * 6 + 2] + (cw[i * 6 + 5] - cw[i * 6 + 2]) * f - z0;
      const u = wx * fwd[0] + wz * fwd[1], w = wx * fwd[1] - wz * fwd[0];
      disc(SIDE_W / 2 + (u - camU) * PPM, GROUND_PX - wy * PPM, c.r * PPM, w, col, 0, SIDE_W);
      const wc = (st.pos[0] - x0) * fwd[1] - (st.pos[2] - z0) * fwd[0];
      disc(SIDE_W + (Wd - SIDE_W) / 2 + (w - wc) * PPM * 0.72, GROUND_PX - wy * PPM * 0.72, c.r * PPM * 0.72, -u, col, SIDE_W + 2, Wd);
    }
  }
}

const quiet = args.includes('--no-video');
const ff = quiet ? null : spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${Wd}x${Hd}`, '-r', '50', '-i', '-', '-pix_fmt', 'yuv420p', '-r', '25', `${outBase}.mp4`], { stdio: ['pipe', 'inherit', 'inherit'] });
const obs = new Float32Array(DEV_OBS_DIM), act = new Float32Array(DEV_ACT_DIM), fa = new Float32Array(DEV_ACT_DIM), prev = new Float32Array(DEV_ACT_DIM);
const tq = new Float64Array(sim.BIPED_NUM_JOINTS), env = { coreBrace: 0.5, maxIter: Number(opt('--max-iter', 12)) }, cmd = { task, groundY: 0, goalX: ep.goalX, goalZ: ep.goalZ, speed: ep.speed };
let fell = false, ret = 0, camU = 0, minPelv = 9, maxPelv = 0, maxHead = 0, braceSum = 0, n = 0;
const track = [];
for (let k = 0; k < ep.maxSteps; k++) {
  packDevObservations(st, cmd, obs);
  evaluateDevPolicy(obs, W, act);
  prev.set(fa);
  for (let j = 0; j < DEV_ACT_DIM; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act[j])) + 0.35 * fa[j];
  for (let j = 0; j < sim.BIPED_NUM_JOINTS; j++) tq[j] = devJointTarget(j, fa[j]);
  env.coreBrace = devCoreBrace(fa[DEV_ACT_BRACE]);
  devStepEnv(ep, rng, env);
  sim.stepBipedTorqueControl(st, tq, env, sim.BIPED_CONTROL_DT);
  const res = devReward(st, ep, fa, prev);
  ret += res.r; n++;
  minPelv = Math.min(minPelv, st.pos[1]); maxPelv = Math.max(maxPelv, st.pos[1]); maxHead = Math.max(maxHead, st.p_w[sim.BIPED_BODY.HEAD * 3 + 1]); braceSum += env.coreBrace;
  const u = (st.pos[0] - x0) * fwd[0] + (st.pos[2] - z0) * fwd[1];
  camU += (u - camU) * 0.08;
  if (k % 25 === 0) track.push(`${(k * sim.BIPED_CONTROL_DT).toFixed(1)}s u=${u.toFixed(2)} y=${st.pos[1].toFixed(2)} head=${st.p_w[sim.BIPED_BODY.HEAD * 3 + 1].toFixed(2)} up=${st.R_w[4].toFixed(2)} face=${(-st.R_w[5]).toFixed(2)} palms=${st.palmContactL ? 'L' : '-'}${st.palmContactR ? 'R' : '-'} feet=${st.footContactL ? 'L' : '-'}${st.footContactR ? 'R' : '-'} other=${Math.max(0, st.nonFootContactForce - st.handContactForce).toFixed(0)}N`);
  if (ff) { drawFrame(camU); if (!ff.stdin.write(frame)) await new Promise((r) => ff.stdin.once('drain', r)); }
  if (res.fell) { fell = true; break; }
}
if (ff) { ff.stdin.end(); await new Promise((r) => ff.on('close', r)); }
const er = devEpisodeResult(st, ep, fell);
const cols = 4, rows = 3, every = Math.max(1, Math.floor(n / 2 / (cols * rows)));
if (ff) execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', `${outBase}.mp4`, '-vf', `select='not(mod(n\\,${every}))',scale=480:-1,tile=${cols}x${rows}`, '-frames:v', '1', `${outBase}_sheet.png`]);
console.log(`${taskName} seed ${seed} level ${level}: ${n * sim.BIPED_CONTROL_DT}s, success ${er.success}, metric ${er.metric.toFixed(3)}, progress ${ep.progress.toFixed(2)} m, mean reward ${(ret / n).toFixed(3)}, pelvis height ${minPelv.toFixed(2)}..${maxPelv.toFixed(2)} m, head max ${maxHead.toFixed(2)} m, mean brace ${(braceSum / n).toFixed(2)}${fell ? ', FELL' : ''}`);
if (ff) { console.log(track.join('\n')); console.log(`wrote ${outBase}.mp4 and ${outBase}_sheet.png`); }
