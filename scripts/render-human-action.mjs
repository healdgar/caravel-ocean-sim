// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Noise-free CPU verification & MP4/contact-sheet renderer for Waterworld's physical GPU musculoskeletal actions:
//   node scripts/render-human-action.mjs <brace|emote|carry|haul|tiller|sword|rise_chain>
//     [--sub=deck|rail|mast] [--emote=wave|bow|salute|cheer|clap|point|shrug|facepalm|laugh|dance_jig|showcase]
//     [--seconds=8] [--speed=1.0] [--load=180] [--tension=180] [--roll=0.22] [--weights=...] [--out=...]
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildHumanBody, HB_LS, HB_PS, HB_CS } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';
import { createMuscleTeacher, stepHumanControlTeacher } from '../js/human-muscle-teacher.js';
import { humanPolicySpec, packHumanObservation, evaluateHumanPolicy, humanJointTarget, humanStiffness, humanMuscleExcitation, HUMAN_TASK } from '../js/human-policy.js';
import { buildHumanActionPoses } from '../js/human-action-poses.js';
import { solveHumanRisePoses, humanRiseWaypoint, advanceHumanRiseStage, RISE_STAGE_NAMES } from '../js/human-rise-poses.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (f, d) => (args.find((a) => a.startsWith(f + '=')) || '').split('=')[1] || d;
const mode = args.find((a) => !a.startsWith('--')) || 'brace';
const seconds = Number(opt('--seconds', 8));
const outBase = path.resolve(ROOT, opt('--out', `captures/human_action_${mode}`));
const body = sim.calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8'))));
const teacher = createMuscleTeacher(body), L = body.layout, M = body.data;
const actionPack = buildHumanActionPoses(body);
const upperMask = Float32Array.from(body.joints, (j, idx) => (M[L.M_TEACH + idx * 3] > 0 && !/^(ball|hand)_/.test(j.name) && /^(spine|neck|head|clavicle|upperarm|lowerarm|radius|hand)_/.test(j.name) ? 1 : 0));
const loadW = async (p) => (await import(`${pathToFileURL(path.resolve(ROOT, p)).href}?t=${Date.now()}`)).HUMAN_MOTOR_WEIGHTS;
const W = mode === 'rise_chain' ? null : await loadW(opt('--weights', `js/models/human-motor-${mode}-weights.js`));
const W_RISE = mode === 'rise_chain' ? await loadW(opt('--rise-weights', 'js/models/human-motor-rise-weights.js')) : null;
const W_STANDUP = mode === 'rise_chain' ? await loadW(opt('--standup-weights', 'js/models/human-motor-standup-weights.js')) : null;
const W_STAND = mode === 'rise_chain' ? await loadW(opt('--stand-weights', 'js/models/human-motor-stand-weights.js')) : null;
const sampleW = W ?? W_STAND;
const directMuscle = sampleW.length === humanPolicySpec(body, { directMuscle: true }).WEIGHTS;
const spec = humanPolicySpec(body, { directMuscle });

const seg = (n) => body.segBody[body.json.segments.findIndex((s) => s.name === n)];
const bHandL = seg('hand_l'), bHandR = seg('hand_r'), bHead = seg('head');
const bFootL = seg('foot_l'), bFootR = seg('foot_r'), bBallL = seg('ball_l'), bBallR = seg('ball_r');
const st = sim.createHumanState(body);
const q0 = Float64Array.from(body.anatomicalPose);
let pitch0 = 0, roll0 = 0;

const sub = opt('--sub', 'rail');
const emoteName = opt('--emote', 'showcase');
const EMOTE_SPECS = {
  wave: [0, 1, 0.16], dance_jig: [2, 3, 0.14], bow: [4, 4, 0], cheer: [5, 5, 0],
  clap: [6, 7, 0.18], salute: [8, 8, 0], laugh: [9, 9, 0], point: [10, 10, 0],
  shrug: [11, 11, 0], facepalm: [12, 12, 0],
};
const SHOWCASE_ORDER = ['wave', 'salute', 'bow', 'cheer', 'clap', 'point', 'shrug', 'facepalm'];
let risePack = null, riseStage = 1, riseLead = 1, chainPhase = 'rise', crouchHold = 0, standHold = 0;

if (mode === 'brace') {
  const pInit = actionPack.poses[`brace_${sub}`] ?? actionPack.poses.brace_deck;
  for (let j = 0; j < L.NJ; j++) q0[j] = 0.5 * (body.anatomicalPose[j] + pInit.q[j]);
  pitch0 = sub === 'rail' ? 0.14 : 0.06;
} else if (mode === 'carry') {
  for (let j = 0; j < L.NJ; j++) {
    if (/^(spine|neck|head|clavicle|upperarm|lowerarm|radius)_/.test(body.joints[j].name)) q0[j] = actionPack.poses.carry_crate.q[j];
  }
} else if (mode === 'haul') {
  for (let j = 0; j < L.NJ; j++) q0[j] = 0.4 * body.anatomicalPose[j] + 0.6 * actionPack.poses.haul_reach.q[j];
  pitch0 = -0.05;
} else if (mode === 'tiller') {
  for (let j = 0; j < L.NJ; j++) q0[j] = 0.4 * body.anatomicalPose[j] + 0.6 * actionPack.poses.tiller_port.q[j];
  pitch0 = 0.06;
} else if (mode === 'sword') {
  for (let j = 0; j < L.NJ; j++) q0[j] = 0.3 * body.anatomicalPose[j] + 0.7 * actionPack.poses.sword_guard.q[j];
  pitch0 = 0.07;
} else if (mode === 'rise_chain') {
  risePack = solveHumanRisePoses(body);
  const sIdx = Math.max(0, Math.min(4, RISE_STAGE_NAMES.indexOf(opt('--start', 'quad'))));
  q0.set(risePack.stages[sIdx].q);
  pitch0 = risePack.stages[sIdx].pitch;
  riseStage = sIdx + 1;
}

sim.resetHumanState(st, { q: q0, pitch: pitch0, roll: roll0, yaw: 0 });
sim.kinematics(st);
const x0 = st.pos[0], z0 = st.pos[2];

const Wd = 960, Hd = 540, SIDE = 620, S = 250, GY = 470;
const frame = Buffer.alloc(Wd * Hd * 3);
const px = (x, y, c) => { if (x >= 0 && x < Wd && y >= 0 && y < Hd) { const k = (y * Wd + x) * 3; frame[k] = c[0]; frame[k + 1] = c[1]; frame[k + 2] = c[2]; } };
const line = (x0, y0, x1, y1, c, w, lo, hi) => { const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0))); for (let i = 0; i <= n; i++) { const x = Math.round(x0 + (x1 - x0) * i / n), y = Math.round(y0 + (y1 - y0) * i / n); for (let dy = -w; dy <= w; dy++) for (let dx = -w; dx <= w; dx++) if (dx * dx + dy * dy <= w * w && x + dx >= lo && x + dx < hi) px(x + dx, y + dy, c); } };
const pw = new Float64Array(3);
const world = (b, lx, ly, lz) => { const R = st.R_w, r = b * 9; pw[0] = st.p_w[b * 3] + R[r] * lx + R[r + 1] * ly + R[r + 2] * lz; pw[1] = st.p_w[b * 3 + 1] + R[r + 3] * lx + R[r + 4] * ly + R[r + 5] * lz; pw[2] = st.p_w[b * 3 + 2] + R[r + 6] * lx + R[r + 7] * ly + R[r + 8] * lz; return pw; };

function drawFrame(camZ, env, extraDraw) {
  const sx = env.slope ? env.slope[0] : 0, sz = env.slope ? env.slope[1] : 0;
  for (let y = 0; y < Hd; y++) {
    for (let x = 0; x < Wd; x++) {
      let gyPx = GY;
      if (x < SIDE) {
        const zW = camZ + (x - SIDE / 2) / S;
        gyPx = GY - (sz * zW) * S;
      } else {
        const xW = st.pos[0] + (x - (SIDE + (Wd - SIDE) / 2)) / (S * 0.7);
        gyPx = GY - (sx * xW) * S * 0.7;
      }
      const sky = y < gyPx;
      let c = sky ? 240 : 200;
      if (!sky && x < SIDE) { const u = camZ + (x - SIDE / 2) / S; c = (Math.floor(u * 2) & 1) ? 190 : 208; }
      if (x === SIDE || x === SIDE + 1) c = 110;
      px(x, y, [c, c, sky ? c + 4 : c - 8]);
    }
  }
  const proj = (p, view) => view === 0
    ? [SIDE / 2 + (p[2] - camZ) * S, GY - p[1] * S]
    : [SIDE + (Wd - SIDE) / 2 + (p[0] - st.pos[0]) * S * 0.7, GY - p[1] * S * 0.7];

  for (const view of [0, 1]) {
    const lo = view === 0 ? 0 : SIDE + 2, hi = view === 0 ? SIDE : Wd;
    // Draw physical props behind/with body!
    if (extraDraw) extraDraw(view, proj, lo, hi);
    for (let m = 0; m < L.NM; m++) {
      const o = L.M_LINE + m * HB_LS, np = M[o + 5] | 0, p0 = M[o + 6] | 0, lig = M[o + 10] === 0, a = lig ? 0 : st.act[M[o] | 0];
      const col = lig ? [60, 150, 90] : [150 + 100 * a, 150 - 120 * a, 150 - 120 * a];
      if (!lig && a < 0.04 && (m % 3)) continue;
      let prev = null;
      for (let i = 0; i < np; i++) { const po = L.M_PT + (p0 + i) * HB_PS, p = proj(world(M[po] | 0, M[po + 1], M[po + 2], M[po + 3]), view); if (prev) line(prev[0], prev[1], p[0], p[1], col, a > 0.3 ? 1 : 0, lo, hi); prev = p; }
    }
    body.json.segments.forEach((sg, si) => {
      if (si === 0) return;
      const a = proj(world(body.segBody[sg.parent], 0, 0, 0), view), b = proj(world(body.segBody[si], 0, 0, 0), view);
      line(a[0], a[1], b[0], b[1], [30, 30, 36], /^(thigh|calf|upperarm|lowerarm|spine|neck|head|foot)/.test(sg.name) ? 2 : 1, lo, hi);
    });
    const sc = S * (view ? 0.7 : 1);
    for (let ci = 0; ci < L.NC; ci++) {
      const ct = L.M_CT + ci * HB_CS, c = proj(world(M[ct] | 0, M[ct + 1], M[ct + 2], M[ct + 3]), view), r = M[ct + 4] * sc, n = Math.max(8, Math.ceil(r * 1.5));
      for (let t = 0; t < n; t++) { const a0 = t / n * 6.283, a1 = (t + 1) / n * 6.283; line(c[0] + Math.cos(a0) * r, c[1] + Math.sin(a0) * r, c[0] + Math.cos(a1) * r, c[1] + Math.sin(a1) * r, [120, 110, 100], 0, lo, hi); }
    }
  }
}

const ff = args.includes('--no-video') ? null : spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${Wd}x${Hd}`, '-r', '50', '-i', '-', '-pix_fmt', 'yuv420p', '-r', '25', `${outBase}.mp4`], { stdio: ['pipe', 'inherit', 'inherit'] });
const obs = new Float32Array(spec.OBS), act = new Float32Array(spec.ACT), fa = new Float32Array(spec.ACT), target = new Float64Array(L.NJ);
const blendQ = new Float32Array(L.NJ);
const blendUp = [0, 1, 0];
const setBlendPose = (pA, pB, t) => {
  for (let j = 0; j < L.NJ; j++) blendQ[j] = pA.q[j] + (pB.q[j] - pA.q[j]) * t;
  const ux = pA.up[0] + (pB.up[0] - pA.up[0]) * t, uy = pA.up[1] + (pB.up[1] - pA.up[1]) * t, uz = pA.up[2] + (pB.up[2] - pA.up[2]) * t;
  const ul = Math.hypot(ux, uy, uz) || 1;
  blendUp[0] = ux / ul; blendUp[1] = uy / ul; blendUp[2] = uz / ul;
};

const steps = Math.round(seconds / sim.HB_CONTROL_DT);
const rollAmp = Number(opt('--roll', mode === 'brace' ? 0.22 : (mode === 'tiller' ? 0.14 : (mode === 'sword' ? 0.12 : (mode === 'haul' ? 0.10 : 0)))));
const loadN = Number(opt('--load', mode === 'carry' ? 180 : 140));
const tensionN = Number(opt('--tension', 190));
const clashN = Number(opt('--clash', 140));
const railY = Number(opt('--rail-y', 0.98));
const mastR = Number(opt('--mast-r', 0.13));
const speedCmd = Number(opt('--speed', 1.0));
let camZ = z0, fellAt = -1, poseScoreSum = 0, poseScoreN = 0, minPelv = 9, maxSpd = 0;
const swordSeq = [0, 1, 0, 2, 0, 3, 0, 5, 0, 4];
let swIdx = 0, swPrev = 0, swBlend = 1;
const track = [];

for (let k = 0; k < steps; k++) {
  const tSec = k * 0.02;
  const cmd = { task: HUMAN_TASK.STAND, goalX: null, goalZ: null, speed: 0, pose: null };
  const env = { maxIter: 4, mu: 0.85 };
  let activeW = W;
  let extraDraw = null;

  if (mode === 'brace') {
    const subIdx = sub === 'rail' ? 1 : (sub === 'mast' ? 2 : 0);
    cmd.speed = subIdx;
    const pT = actionPack.work[subIdx];
    setBlendPose(pT, pT, 0);
    cmd.pose = { q: blendQ, up: blendUp, stepsLeft: 0 };
    const sx = Math.sin(tSec * 1.4) * rollAmp, sz = Math.cos(tSec * 1.0) * (rollAmp * 0.65);
    env.slope = [sx, sz];
    if (subIdx === 1) {
      cmd.goalX = x0; cmd.goalZ = z0 + 0.34;
      env.rail = [1, x0, railY, z0 + 0.34, 0, -1];
      extraDraw = (view, proj, lo, hi) => {
        if (view === 0) {
          const a = proj([x0, railY, z0 + 0.34], 0), b = proj([x0, railY, z0 + 0.65], 0), g = proj([x0, 0, z0 + 0.34], 0);
          line(a[0], a[1], b[0], b[1], [135, 85, 40], 5, lo, hi);
          line(a[0], a[1], g[0], g[1], [110, 70, 35], 3, lo, hi);
        } else {
          const a = proj([x0 - 0.65, railY, z0 + 0.34], 1), b = proj([x0 + 0.65, railY, z0 + 0.34], 1);
          line(a[0], a[1], b[0], b[1], [135, 85, 40], 4, lo, hi);
        }
      };
    } else if (subIdx === 2) {
      cmd.goalX = x0 + 0.08; cmd.goalZ = z0 + 0.30;
      env.rail = [2, x0 + 0.08, mastR, z0 + 0.30, 0, -1];
      extraDraw = (view, proj, lo, hi) => {
        const a = proj([x0 + 0.08, 0, z0 + 0.30], view), b = proj([x0 + 0.08, 2.0, z0 + 0.30], view);
        line(a[0], a[1], b[0], b[1], [120, 78, 38], view === 0 ? 14 : 10, lo, hi);
      };
    }
    // Wave surge shove at t=2.5s and t=5.5s
    if ((k >= 125 && k < 135) || (k >= 275 && k < 285)) {
      env.externalForcePelvis = [k < 200 ? 145 : -145, 0, 50];
    }
  } else if (mode === 'emote') {
    const activeEmote = emoteName === 'showcase'
      ? SHOWCASE_ORDER[Math.min(SHOWCASE_ORDER.length - 1, Math.floor(tSec / (seconds / SHOWCASE_ORDER.length)))]
      : emoteName;
    const [ia, ib, freq] = EMOTE_SPECS[activeEmote] ?? EMOTE_SPECS.wave;
    const bt = freq > 0 ? 0.5 - 0.5 * Math.cos(k * freq) : 0;
    setBlendPose(actionPack.emotes[ia], actionPack.emotes[ib], bt);
    cmd.pose = { q: blendQ, up: blendUp, stepsLeft: 0 };
  } else if (mode === 'carry') {
    cmd.task = HUMAN_TASK.WALK;
    cmd.speed = speedCmd;
    cmd.goalX = x0; cmd.goalZ = z0 + 30;
    setBlendPose(actionPack.poses.carry_crate, actionPack.poses.carry_crate, 0);
    cmd.pose = { q: blendQ, up: blendUp, stepsLeft: 0 };
    env.handForceL = [0, -0.5 * loadN, 0];
    env.handForceR = [0, -0.5 * loadN, 0];
    extraDraw = (view, proj, lo, hi) => {
      const pL = [st.p_w[bHandL * 3], st.p_w[bHandL * 3 + 1], st.p_w[bHandL * 3 + 2]];
      const pR = [st.p_w[bHandR * 3], st.p_w[bHandR * 3 + 1], st.p_w[bHandR * 3 + 2]];
      const mid = [0.5 * (pL[0] + pR[0]), 0.5 * (pL[1] + pR[1]), 0.5 * (pL[2] + pR[2]) + 0.06];
      const c0 = proj([mid[0] - 0.17, mid[1] - 0.12, mid[2] - 0.14], view);
      const c1 = proj([mid[0] + 0.17, mid[1] + 0.16, mid[2] + 0.14], view);
      line(c0[0], c0[1], c1[0], c0[1], [150, 100, 48], 3, lo, hi);
      line(c1[0], c0[1], c1[0], c1[1], [150, 100, 48], 3, lo, hi);
      line(c1[0], c1[1], c0[0], c1[1], [150, 100, 48], 3, lo, hi);
      line(c0[0], c1[1], c0[0], c0[1], [150, 100, 48], 3, lo, hi);
    };
  } else if (mode === 'haul') {
    const bt = 0.5 - 0.5 * Math.cos(k * 0.095);
    setBlendPose(actionPack.poses.haul_reach, actionPack.poses.haul_pull, bt);
    cmd.goalX = x0; cmd.goalZ = z0 + 4.0;
    cmd.pose = { q: blendQ, up: blendUp, stepsLeft: bt * 100 };
    env.slope = [Math.sin(tSec * 1.3) * rollAmp, 0];
    const wL = 0.30 + 0.40 * bt, wR = 1 - wL;
    const rn = Math.hypot(0, 0.35, 1);
    env.handForceL = [0, (0.35 / rn) * tensionN * wL, (1 / rn) * tensionN * wL];
    env.handForceR = [0, (0.35 / rn) * tensionN * wR, (1 / rn) * tensionN * wR];
    extraDraw = (view, proj, lo, hi) => {
      const pL = proj([st.p_w[bHandL * 3], st.p_w[bHandL * 3 + 1], st.p_w[bHandL * 3 + 2]], view);
      const pR = proj([st.p_w[bHandR * 3], st.p_w[bHandR * 3 + 1], st.p_w[bHandR * 3 + 2]], view);
      const anc = proj([x0, 2.05, z0 + 2.2], view);
      line(pL[0], pL[1], anc[0], anc[1], [165, 130, 75], 2, lo, hi);
      line(pR[0], pR[1], anc[0], anc[1], [165, 130, 75], 2, lo, hi);
    };
  } else if (mode === 'tiller') {
    const helm = 0.85 * Math.sin(tSec * 1.1);
    setBlendPose(actionPack.poses.tiller_port, actionPack.poses.tiller_stbd, 0.5 + 0.5 * helm);
    cmd.lift = helm; // places helm into OB_GOAL[0]
    cmd.pose = { q: blendQ, up: blendUp, stepsLeft: 0 };
    env.slope = [Math.sin(tSec * 1.2) * rollAmp, 0];
    const fLat = -helm * loadN * 0.5;
    env.handForceL = [fLat, 0, 0];
    env.handForceR = [fLat, 0, 0];
    extraDraw = (view, proj, lo, hi) => {
      const pMid = proj([0.5 * (st.p_w[bHandL * 3] + st.p_w[bHandR * 3]), 0.5 * (st.p_w[bHandL * 3 + 1] + st.p_w[bHandR * 3 + 1]), 0.5 * (st.p_w[bHandL * 3 + 2] + st.p_w[bHandR * 3 + 2])], view);
      const piv = proj([x0, 1.05, z0 + 1.15], view);
      line(pMid[0], pMid[1], piv[0], piv[1], [130, 82, 38], 4, lo, hi);
    };
  } else if (mode === 'sword') {
    if (k > 0 && k % 50 === 0) { swPrev = swordSeq[swIdx]; swIdx = (swIdx + 1) % swordSeq.length; swBlend = 0; }
    swBlend = Math.min(1, swBlend + 0.08);
    setBlendPose(actionPack.sword[swPrev], actionPack.sword[swordSeq[swIdx]], swBlend);
    cmd.pose = { q: blendQ, up: blendUp, stepsLeft: swBlend * 100 };
    env.slope = [Math.sin(tSec * 1.3) * rollAmp, 0];
    const clashOn = (k % 85) >= 58 && (k % 85) < 62;
    env.handForceR = [clashOn ? clashN * 0.7 : 0, -10.0, clashOn ? -clashN * 0.7 : 0];
    env.handForceL = [0, -8.0, 0];
    extraDraw = (view, proj, lo, hi) => {
      const hR = [st.p_w[bHandR * 3], st.p_w[bHandR * 3 + 1], st.p_w[bHandR * 3 + 2]];
      const tip = world(bHandR, 0, 0.72, 0.14);
      const p0 = proj(hR, view), p1 = proj([tip[0], tip[1], tip[2]], view);
      line(p0[0], p0[1], p1[0], p1[1], clashOn ? [255, 165, 20] : [75, 90, 115], 3, lo, hi);
      const hL = proj([st.p_w[bHandL * 3], st.p_w[bHandL * 3 + 1], st.p_w[bHandL * 3 + 2]], view);
      const rB = Math.round(0.18 * S * (view ? 0.7 : 1));
      for (let t = 0; t < 16; t++) {
        const a0 = t / 16 * 6.283, a1 = (t + 1) / 16 * 6.283;
        line(hL[0] + Math.cos(a0) * rB, hL[1] + Math.sin(a0) * rB, hL[0] + Math.cos(a1) * rB, hL[1] + Math.sin(a1) * rB, [145, 95, 40], 2, lo, hi);
      }
    };
  } else if (mode === 'rise_chain') {
    const footF = st.footForceL + st.footForceR, palmF = st.palmForceL + st.palmForceR;
    const supX = 0.25 * (st.p_w[bFootL * 3] + st.p_w[bFootR * 3] + st.p_w[bBallL * 3] + st.p_w[bBallR * 3]);
    const supZ = 0.25 * (st.p_w[bFootL * 3 + 2] + st.p_w[bFootR * 3 + 2] + st.p_w[bBallL * 3 + 2] + st.p_w[bBallR * 3 + 2]);
    const off = Math.hypot(st.comWorld[0] - supX, st.comWorld[2] - supZ);
    if (chainPhase === 'rise') {
      riseStage = advanceHumanRiseStage(body, risePack, st, riseStage, riseLead);
      if (riseStage >= 3 && footF > 0.65 * body.weight && (st.otherForce + palmF) < 0.08 * body.weight && st.R_w[4] > 0.72 && st.pos[1] > 0.42 && off < 0.22) crouchHold++;
      else crouchHold = 0;
      if (crouchHold >= 10) { chainPhase = 'standup'; track.push(`>>> HANDOFF rise -> standup at ${tSec.toFixed(2)}s (pelvis ${st.pos[1].toFixed(2)}m, up ${st.R_w[4].toFixed(2)})`); }
    } else if (chainPhase === 'standup') {
      if (st.pos[1] > 0.88 * body.standPelvisY && st.R_w[4] > 0.92 && (st.otherForce + palmF) < 0.05 * body.weight) standHold++;
      else standHold = 0;
      if (standHold >= 12) { chainPhase = 'stand'; track.push(`>>> HANDOFF standup -> stand at ${tSec.toFixed(2)}s (pelvis ${st.pos[1].toFixed(2)}m, up ${st.R_w[4].toFixed(2)})`); }
    }
    if (chainPhase === 'rise') {
      activeW = W_RISE;
      cmd.task = HUMAN_TASK.RISE;
      const wp = humanRiseWaypoint(risePack, riseStage, riseLead);
      cmd.pose = { q: wp.q, up: wp.up, stepsLeft: 0 };
    } else if (chainPhase === 'standup') {
      activeW = W_STANDUP;
      cmd.task = HUMAN_TASK.STANDUP;
      cmd.pose = { q: Array.from(spec.ref), up: [0, 1, 0], stepsLeft: 0 };
    } else {
      activeW = W_STAND;
      cmd.task = HUMAN_TASK.STAND;
    }
  }

  packHumanObservation(spec, st, cmd, obs);
  evaluateHumanPolicy(spec, obs, activeW, act);
  for (let j = 0; j < spec.ACT; j++) {
    const ac = Math.max(-1.15, Math.min(1.15, act[j]));
    fa[j] = 0.65 * ac + 0.35 * (k === 0 && directMuscle ? ac : fa[j]);
  }
  if (directMuscle) {
    const excVec = new Float32Array(L.NG);
    for (let g = 0; g < L.NG; g++) excVec[g] = humanMuscleExcitation(fa[g]);
    sim.stepHumanControl(st, excVec, env);
  } else {
    const useActionGoal = mode !== 'rise_chain' && Boolean(cmd.pose);
    for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(spec, j, Math.max(-1, Math.min(1, fa[j])), (useActionGoal && upperMask[j] > 0.5) ? cmd.pose.q : null);
    stepHumanControlTeacher(teacher, st, target, { stiffness: humanStiffness(fa[spec.ACT_STIFF]) }, env);
  }

  const spd = Math.hypot(st.comVelWorld[0], st.comVelWorld[2]);
  maxSpd = Math.max(maxSpd, spd);
  minPelv = Math.min(minPelv, st.pos[1]);
  if (mode !== 'rise_chain' && fellAt < 0 && (st.pos[1] < 0.52 * body.standPelvisY || st.R_w[4] < 0.48)) fellAt = tSec;
  if (cmd.pose && mode !== 'rise_chain') {
    let se = 0, sw = 0;
    for (let j = 0; j < L.NJ; j++) if (/^(clavicle|upperarm|lowerarm|radius|hand)_/.test(body.joints[j].name)) { const d = cmd.pose.q[j] - st.q[j]; se += d * d; sw++; }
    poseScoreSum += Math.exp(-10.0 * se / Math.max(1, sw)); poseScoreN++;
  }
  camZ += (st.pos[2] - camZ) * 0.08;
  if (k % 50 === 0) {
    track.push(`${tSec.toFixed(1)}s: pelvis=${st.pos[1].toFixed(2)}m up=${st.R_w[4].toFixed(2)} spd=${spd.toFixed(2)}m/s feet=${((st.footForceL + st.footForceR) / body.weight).toFixed(2)}W handL.y=${st.p_w[bHandL * 3 + 1].toFixed(2)} handR.y=${st.p_w[bHandR * 3 + 1].toFixed(2)}`);
  }
  if (ff) { drawFrame(camZ, env, extraDraw); if (!ff.stdin.write(frame)) await new Promise((r) => ff.stdin.once('drain', r)); }
}
if (ff) {
  ff.stdin.end(); await new Promise((r) => ff.on('close', r));
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', `${outBase}.mp4`, '-vf', `select='not(mod(n\\,${Math.max(1, Math.floor(steps / 2 / 12))}))',scale=480:-1,tile=4x3`, '-frames:v', '1', `${outBase}_sheet.png`]);
}
const dist = Math.hypot(st.pos[0] - x0, st.pos[2] - z0);
console.log(`action ${mode}${mode === 'brace' ? ` (${sub})` : mode === 'emote' ? ` (${emoteName})` : ''}: ${seconds}s, ${fellAt >= 0 ? `FELL at ${fellAt.toFixed(1)}s` : 'NO FALL'}, moved=${dist.toFixed(2)}m, minPelv=${minPelv.toFixed(2)}m, endPelv=${st.pos[1].toFixed(2)}m, endUp=${st.R_w[4].toFixed(2)}${poseScoreN ? `, upperPoseMatch=${(100 * poseScoreSum / poseScoreN).toFixed(0)}%` : ''}`);
console.log(track.join('\n'));
if (ff) console.log(`wrote ${outBase}.mp4 and ${outBase}_sheet.png`);
