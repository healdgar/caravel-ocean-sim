// Pose library for the musculoskeletal body from the CMU Graphics Lab Motion Capture Database
// (mocap.cs.cmu.edu; "may be copied, modified, or redistributed without permission").
//
// Each captured frame gives every CMU bone's rotation from that skeleton's zero pose, which like the game's rest
// pose is arms straight out and legs down. Each of the body's segments is turned to the rotation of the CMU bone
// it corresponds to, by solving that segment's own joint angles (1 to 3 hinges on the body's measured axes) against
// the rotation it needs relative to its parent, then clamping to the joint's range. Nothing is copied bone-for-bone:
// the two skeletons differ, so the check printed at the end compares limb directions before and after.
//
//   node scripts/build-human-pose-library.mjs [--subjects=140,77,...] [--every=24] [--out=assets/mocap/human-pose-library]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildHumanBody } from '../js/human-body.js';
import { calibrateHumanBody, createHumanState, resetHumanState } from '../js/human-body-sim.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ZIP = path.join(ROOT, '.cache/cmu-mocap/allasfamc.zip');
const opt = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
// Default set: floor work and getting up, rolling, acrobatics, martial arts, climbing, everyday and plain locomotion.
const SUBJECTS = opt('subjects', '140,77,114,111,42,75,127,128,49,85,87,88,89,90,12,74,135,1,39,133,28,29,13,14,79,106,141,143,7,9,16,35,69,91').split(',').map(Number);
const EVERY = Number(opt('every', 24)); // CMU is captured at 120 Hz; one pose every 0.2 s
const OUT = path.resolve(ROOT, opt('out', 'assets/mocap/human-pose-library'));

// ---- small rotation algebra (row-major 3x3) ---------------------------------------------------------------------
const I3 = () => [1, 0, 0, 0, 1, 0, 0, 0, 1];
const mul = (a, b) => { const o = new Array(9); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]; return o; };
const tr = (a) => [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
const app = (a, v) => [a[0] * v[0] + a[1] * v[1] + a[2] * v[2], a[3] * v[0] + a[4] * v[1] + a[5] * v[2], a[6] * v[0] + a[7] * v[1] + a[8] * v[2]];
const axisRot = (ax, ang) => { const [x, y, z] = ax, c = Math.cos(ang), s = Math.sin(ang), t = 1 - c; return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c]; };
const rx = (a) => axisRot([1, 0, 0], a), ry = (a) => axisRot([0, 1, 0], a), rz = (a) => axisRot([0, 0, 1], a);
const D2R = Math.PI / 180;
const euler = (order, vals) => { let m = I3(); for (let i = 0; i < order.length; i++) { const r = order[i] === 'rx' ? rx(vals[i] * D2R) : (order[i] === 'ry' ? ry(vals[i] * D2R) : rz(vals[i] * D2R)); m = mul(r, m); } return m; };
// Rotation vector of a (small-to-moderate) rotation matrix.
const logR = (m) => { const c = Math.max(-1, Math.min(1, (m[0] + m[4] + m[8] - 1) / 2)), a = Math.acos(c); const k = a < 1e-6 ? 0.5 : a / (2 * Math.sin(a)); return [(m[7] - m[5]) * k, (m[2] - m[6]) * k, (m[3] - m[1]) * k]; };
const quatOf = (m) => { const t = m[0] + m[4] + m[8]; let q; if (t > 0) { const s = Math.sqrt(t + 1) * 2; q = [(m[7] - m[5]) / s, (m[2] - m[6]) / s, (m[3] - m[1]) / s, s / 4]; } else if (m[0] > m[4] && m[0] > m[8]) { const s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2; q = [s / 4, (m[1] + m[3]) / s, (m[2] + m[6]) / s, (m[7] - m[5]) / s]; } else if (m[4] > m[8]) { const s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2; q = [(m[1] + m[3]) / s, s / 4, (m[5] + m[7]) / s, (m[2] - m[6]) / s]; } else { const s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2; q = [(m[2] + m[6]) / s, (m[5] + m[7]) / s, s / 4, (m[3] - m[1]) / s]; } return q; };

// ---- CMU ASF skeleton and AMC motion -----------------------------------------------------------------------------
const unzipText = (p) => execFileSync('unzip', ['-p', ZIP, p], { maxBuffer: 1 << 30 }).toString('utf8');
function parseAsf(text) {
  const bones = { root: { name: 'root', dof: [], C: I3(), Cinv: I3(), dir: [0, 0, 0], length: 0, children: [], parent: null } };
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  let i = lines.indexOf(':root');
  let rootOrder = ['tx', 'ty', 'tz', 'rx', 'ry', 'rz'];
  for (; i < lines.length && lines[i] !== ':bonedata'; i++) if (lines[i].startsWith('order')) rootOrder = lines[i].split(/\s+/).slice(1).map((s) => s.toLowerCase());
  for (i++; i < lines.length && lines[i] !== ':hierarchy'; i++) {
    if (lines[i] !== 'begin') continue;
    const b = { dof: [], children: [], parent: null, C: I3(), Cinv: I3() };
    for (i++; lines[i] !== 'end'; i++) {
      const t = lines[i].split(/\s+/);
      if (t[0] === 'name') b.name = t[1];
      else if (t[0] === 'direction') b.dir = t.slice(1, 4).map(Number);
      else if (t[0] === 'length') b.length = Number(t[1]);
      else if (t[0] === 'axis') { b.C = mul(rz(Number(t[3]) * D2R), mul(ry(Number(t[2]) * D2R), rx(Number(t[1]) * D2R))); b.Cinv = tr(b.C); }
      else if (t[0] === 'dof') b.dof = t.slice(1);
    }
    bones[b.name] = b;
  }
  for (i++; i < lines.length; i++) {
    const t = lines[i].split(/\s+/);
    if (t[0] === 'begin' || t[0] === 'end' || !bones[t[0]]) continue;
    for (const c of t.slice(1)) { bones[t[0]].children.push(c); bones[c].parent = t[0]; }
  }
  return { bones, rootOrder };
}
function parseAmc(text) {
  const frames = []; let cur = null;
  for (const l of text.split(/\r?\n/)) {
    const t = l.trim().split(/\s+/);
    if (t.length === 1 && /^\d+$/.test(t[0])) { cur = {}; frames.push(cur); } else if (cur && t.length > 1 && !t[0].startsWith(':') && !t[0].startsWith('#')) cur[t[0]] = t.slice(1).map(Number);
  }
  return frames;
}
// Global rotation of every CMU bone in one frame (identity for all in the zero pose), and the root's height.
function cmuPose(asf, frame) {
  const R = {};
  const rv = frame.root || [0, 0, 0, 0, 0, 0], ord = asf.rootOrder;
  R.root = euler(ord.filter((o) => o[0] === 'r'), ord.map((o, k) => [o, rv[k]]).filter(([o]) => o[0] === 'r').map(([, v]) => v));
  const walk = (name) => {
    const b = asf.bones[name];
    for (const c of b.children) {
      const cb = asf.bones[c], v = frame[c] || [];
      R[c] = mul(R[name], mul(cb.C, mul(euler(cb.dof, v), cb.Cinv)));
      walk(c);
    }
  };
  walk('root');
  return { R, rootY: rv[ord.indexOf('ty')], rootT: [rv[ord.indexOf('tx')], rv[ord.indexOf('ty')], rv[ord.indexOf('tz')]] };
}

// ---- the body ------------------------------------------------------------------------------------------------------
const body = calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8'))));
const segs = body.json.segments, NJ = body.layout.NJ;
const segIndex = Object.fromEntries(segs.map((s, i) => [s.name, i]));
const firstJoint = []; { let j = 0; segs.forEach((s, i) => { firstJoint[i] = j; if (i > 0) j += s.dofs.length; }); }
// Which CMU bone's rotation each body segment takes. Spine joints between two CMU bones take the rotation half way.
const half = (a, b) => ({ half: [a, b] });
const MAP = {
  pelvis: 'root', spine_01: half('root', 'lowerback'), spine_02: 'lowerback', spine_03: half('lowerback', 'upperback'), spine_04: 'upperback', spine_05: 'thorax',
  neck_01: 'lowerneck', neck_02: 'upperneck', head: 'head',
};
for (const [s, c] of [['l', 'l'], ['r', 'r']]) Object.assign(MAP, {
  [`clavicle_${s}`]: `${c}clavicle`, [`upperarm_${s}`]: `${c}humerus`, [`lowerarm_${s}`]: `${c}radius`, [`radius_${s}`]: `${c}wrist`, [`hand_${s}`]: `${c}hand`,
  [`thigh_${s}`]: `${c}femur`, [`calf_${s}`]: `${c}tibia`, [`foot_${s}`]: `${c}foot`, [`ball_${s}`]: `${c}toes`,
  [`thumb_01_${s}`]: `${c}thumb`, [`thumb_02_${s}`]: `${c}thumb`,
});
for (const s of ['l', 'r']) for (const f of ['index', 'middle', 'ring', 'pinky']) { MAP[`${f}_01_${s}`] = `${s}fingers`; MAP[`${f}_02_${s}`] = `${s}fingers`; MAP[`${f}_03_${s}`] = `${s}fingers`; }

// Limb directions used for the check: CMU bone and the body segment whose long axis should point the same way.
const CHECK = [['lfemur', 'thigh_l', 'calf_l'], ['ltibia', 'calf_l', 'foot_l'], ['lhumerus', 'upperarm_l', 'lowerarm_l'], ['lradius', 'lowerarm_l', 'hand_l'], ['rfemur', 'thigh_r', 'calf_r'], ['rtibia', 'calf_r', 'foot_r'], ['rhumerus', 'upperarm_r', 'lowerarm_r'], ['rradius', 'lowerarm_r', 'hand_r']];
const restDir = (a, b) => { const p = segs[segIndex[a]].centre, c = segs[segIndex[b]].centre, d = [c[0] - p[0], c[1] - p[1], c[2] - p[2]], n = Math.hypot(...d); return d.map((x) => x / n); };

const slerpHalf = (a, b) => { const d = mul(tr(a), b), w = logR(d), ang = Math.hypot(...w); return ang < 1e-9 ? a : mul(a, axisRot(w.map((x) => x / ang), ang / 2)); };
/** Joint angles (and pelvis rotation) that turn each mapped segment to its CMU bone's rotation. */
// The body's limbs do not lie along exactly the same lines at rest as a CMU skeleton's do in its zero pose, so each
// limb segment's target is the CMU bone's rotation after first turning the body's rest direction onto CMU's.
function restAlignment(asf) {
  const Q = {};
  for (const [cb, sa, sb] of CHECK) {
    const from = restDir(sa, sb), to = asf.bones[cb].dir, n = Math.hypot(...to), t = to.map((x) => x / n);
    const ax = [from[1] * t[2] - from[2] * t[1], from[2] * t[0] - from[0] * t[2], from[0] * t[1] - from[1] * t[0]], sn = Math.hypot(...ax), cs = from[0] * t[0] + from[1] * t[1] + from[2] * t[2];
    Q[sa] = sn < 1e-6 ? I3() : axisRot(ax.map((x) => x / sn), Math.atan2(sn, cs));
  }
  return Q;
}
function retarget(pose, Q = {}) {
  const q = new Float64Array(NJ), achieved = new Array(segs.length);
  achieved[0] = pose.R.root;
  for (let si = 1; si < segs.length; si++) {
    const s = segs[si], parentR = achieved[s.parent], m = MAP[s.name];
    let target = null;
    if (m) target = m.half ? slerpHalf(pose.R[m.half[0]] ?? I3(), pose.R[m.half[1]] ?? I3()) : pose.R[m];
    if (target && Q[s.name]) target = mul(target, Q[s.name]);
    const want = target ? mul(tr(parentR), target) : I3();
    // Solve this joint's hinge angles so their product best matches the wanted local rotation (Gauss-Newton on the rotation error).
    const n = s.dofs.length, a = new Float64Array(n);
    const local = () => { let r = I3(); for (let k = 0; k < n; k++) r = mul(r, axisRot(s.dofs[k].axis, a[k])); return r; };
    if (target && n > 0) {
      for (let it = 0; it < 12; it++) {
        const cur = local(), e = logR(mul(want, tr(cur)));        // rotation still missing, in the parent's frame
        const Jc = []; let pre = I3();
        for (let k = 0; k < n; k++) { Jc.push(app(pre, s.dofs[k].axis)); pre = mul(pre, axisRot(s.dofs[k].axis, a[k])); }
        // Normal equations (n <= 3), lightly damped.
        const A = Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => Jc[r][0] * Jc[c][0] + Jc[r][1] * Jc[c][1] + Jc[r][2] * Jc[c][2] + (r === c ? 1e-4 : 0)));
        const bvec = Jc.map((j) => j[0] * e[0] + j[1] * e[1] + j[2] * e[2]);
        for (let c = 0; c < n; c++) { for (let r = c + 1; r < n; r++) { const f = A[r][c] / A[c][c]; for (let k = c; k < n; k++) A[r][k] -= f * A[c][k]; bvec[r] -= f * bvec[c]; } }
        const d = new Array(n);
        for (let r = n - 1; r >= 0; r--) { let v = bvec[r]; for (let k = r + 1; k < n; k++) v -= A[r][k] * d[k]; d[r] = v / A[r][r]; }
        for (let k = 0; k < n; k++) a[k] += d[k];
      }
      for (let k = 0; k < n; k++) a[k] = Math.max(s.dofs[k].min, Math.min(s.dofs[k].max, a[k]));
    }
    for (let k = 0; k < n; k++) q[firstJoint[si] + k] = a[k];
    achieved[si] = mul(parentR, local());
  }
  return { q, achieved };
}

if (!fs.existsSync(ZIP)) { console.error(`missing ${ZIP}`); process.exit(1); }
const listing = execFileSync('unzip', ['-Z1', ZIP], { maxBuffer: 1 << 28 }).toString().split('\n');
const poses = [], index = [];
const AIRBORNE = 0.12; // m
const STRIDE = NJ + 7, probe = createHumanState(body);
const segC = (n) => segs.find((sg) => sg.name === n).centre, dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const bodyLeg = dist3(segC('thigh_l'), segC('calf_l')) + dist3(segC('calf_l'), segC('foot_l'));
let errSum = 0, errN = 0, clampSum = 0;
const legCmu = (asf) => asf.bones.lfemur.length + asf.bones.ltibia.length;
for (const sub of SUBJECTS) {
  const id = String(sub).padStart(2, '0');
  const asfPath = listing.find((l) => new RegExp(`/${id}/${id}\\.asf$`).test(l));
  if (!asfPath) { console.log(`subject ${sub}: not in the archive`); continue; }
  const asf = parseAsf(unzipText(asfPath));
  const Q = restAlignment(asf);
  const trials = listing.filter((l) => new RegExp(`/${id}/${id}_\\d+\\.amc$`).test(l)).sort();
  // CMU Vicon placed only a single dorsal marker on each hand, creating a per-subject constant 15-35 deg wrist
  // cocking bias even in relaxed standing/walking. Measure each subject's median local hand rotation relative to
  // the forearm across all their frames and align it to our body's straight 0-deg home wrist while preserving
  // real dynamic wrist flexion/extension (e.g. floor push-ups, handstands).
  const handHome = { lhand: I3(), rhand: I3() };
  {
    const logs = { lhand: [[], [], []], rhand: [[], [], []] };
    for (const t of trials) {
      const frames = parseAmc(unzipText(t));
      for (let f = 0; f < frames.length; f += EVERY * 2) {
        const pose = cmuPose(asf, frames[f]);
        for (const [h, w] of [['lhand', 'lwrist'], ['rhand', 'rwrist']]) {
          if (!pose.R[h] || !pose.R[w]) continue;
          const v = logR(mul(tr(pose.R[w]), pose.R[h]));
          logs[h][0].push(v[0]); logs[h][1].push(v[1]); logs[h][2].push(v[2]);
        }
      }
    }
    const med = (a) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
    for (const h of ['lhand', 'rhand']) {
      const v = [med(logs[h][0]), med(logs[h][1]), med(logs[h][2])];
      const ang = Math.hypot(...v);
      if (ang > 1e-4) handHome[h] = axisRot(v.map((x) => x / ang), -ang);
    }
  }
  Q.hand_l = handHome.lhand;
  Q.hand_r = handHome.rhand;
  let n = 0;
  // CMU lengths to this body's metres: by leg length (thigh + shank).
  const toBody = bodyLeg / legCmu(asf);
  for (const t of trials) {
    const frames = parseAmc(unzipText(t));
    const trialStart = poses.length / STRIDE, lift = [];
    for (let f = 0; f < frames.length; f += EVERY) {
      const pose = cmuPose(asf, frames[f]);
      const { q, achieved } = retarget(pose, Q);
      for (const [cb, sa, sb] of CHECK) {
        const b = asf.bones[cb], want = app(pose.R[cb], app(I3(), b.dir)), got = app(achieved[segIndex[sa]], restDir(sa, sb));
        // CMU bone directions are given in its zero pose, where each limb bone lies along the same line as the body's at rest.
        const d = Math.max(-1, Math.min(1, want[0] * got[0] + want[1] * got[1] + want[2] * got[2]));
        errSum += Math.acos(d) / D2R; errN++;
      }
      const quat = quatOf(pose.R.root);
      // Pelvis position: the capture's root track at this body's size. Its height is then shifted, one shift per
      // clip, so that the clip's poses rest on the ground where the body's own skin would (median over the clip),
      // which keeps jumps airborne. Only a pose that the shifted track holds clearly above the ground
      // (AIRBORNE) keeps that height; every other pose rests on the ground on its own skin, since the track's
      // height is not good to centimetres after retargeting and a grounded goal must be reachable exactly.
      const pos = pose.rootT.map((v) => v * toBody);
      resetHumanState(probe, { q, quat });
      lift.push(probe.pos[1] - pos[1]);
      poses.push(...q, ...quat, ...pos);
      index.push({ subject: sub, trial: path.basename(t, '.amc'), frame: f });
      n++;
    }
    if (lift.length) { const m = lift.slice().sort((a, b) => a - b)[lift.length >> 1]; for (let i = trialStart; i < poses.length / STRIDE; i++) poses[i * STRIDE + NJ + 5] += m - lift[i - trialStart] < AIRBORNE ? lift[i - trialStart] : m; }
  }
  console.log(`subject ${String(sub).padStart(3)}: ${trials.length} trials, ${n} poses`);
}
void clampSum;
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(`${OUT}.bin`, Buffer.from(new Float32Array(poses).buffer));
fs.writeFileSync(`${OUT}.json`, JSON.stringify({ source: 'CMU Graphics Lab Motion Capture Database (mocap.cs.cmu.edu), funded by NSF EIA-0196217', body: 'assets/crew/human-body/body-male.json', stride: STRIDE, layout: `${NJ} joint angles (rad), pelvis quaternion x y z w, pelvis position x y z (m, body-sized, height grounded per clip)`, every: EVERY, poses: index }));
for (const jn of ['upperarm_l.twist', 'upperarm_r.twist', 'radius_l.pronate', 'radius_r.pronate', 'hand_l.flex', 'hand_r.flex', 'hand_l.deviate', 'hand_r.deviate']) {
  const j = body.jointIndex(jn), arr = [];
  for (let i = 0; i < index.length; i++) arr.push(poses[i * STRIDE + j] / D2R);
  arr.sort((a, b) => a - b);
  console.log(`  audit ${jn.padEnd(20)} p05=${arr[Math.floor(0.05 * arr.length)].toFixed(1).padStart(6)} p50=${arr[arr.length >> 1].toFixed(1).padStart(6)} p95=${arr[Math.floor(0.95 * arr.length)].toFixed(1).padStart(6)} deg`);
}
console.log(`${index.length} poses -> ${OUT}.bin (${(poses.length * 4 / 1e6).toFixed(1)} MB); mean angle between captured and retargeted limb directions ${(errSum / errN).toFixed(1)} deg over ${errN} limb checks`);
