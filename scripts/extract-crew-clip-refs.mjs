// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Extracts cyclic 32-phase musculoskeletal joint references (Walk, Run, Idle, Brace) directly from the
// game's existing 93-joint kinematic animations (assets/crew/continuum/captain/body.glb + ensureCrewRunClip)
// onto assets/crew/human-body/body-male.json's 104 physiological DOFs.
//
// Used ONLY as a soft training-time reference prior / RSI in js/wgsl/human-gym.js (pure 299-muscle C_MODE=0;
// zero runtime pinning, zero runtime springs). Left and right halves of Walk/Run are mirrored-averaged so the
// cyclic gait prior is 100% bilaterally symmetric by construction.
//
// Usage: node scripts/extract-crew-clip-refs.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHumanBody } from '../js/human-body.js';
import { calibrateHumanBody, createHumanState, resetHumanState } from '../js/human-body-sim.js';
import { readGLB, createSkinAnimator } from '../js/gltf.js';
import { ensureCrewRunClip } from '../js/crew-physics.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BODY_PATH = path.join(ROOT, 'assets/crew/human-body/body-male.json');
const GLB_PATH = path.join(ROOT, 'assets/crew/continuum/captain/body.glb');
const OUT_PATH = path.join(ROOT, 'assets/crew/human-body/kinematic-refs.json');
const PHASES = 32;
const D2R = Math.PI / 180;

const I3 = () => [1, 0, 0, 0, 1, 0, 0, 0, 1];
const mul = (a, b) => {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
};
const tr = (a) => [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
const app = (a, v) => [a[0] * v[0] + a[1] * v[1] + a[2] * v[2], a[3] * v[0] + a[4] * v[1] + a[5] * v[2], a[6] * v[0] + a[7] * v[1] + a[8] * v[2]];
const axisRot = (ax, ang) => {
  const [x, y, z] = ax, c = Math.cos(ang), s = Math.sin(ang), t = 1 - c;
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c];
};
const logR = (m) => {
  const c = Math.max(-1, Math.min(1, (m[0] + m[4] + m[8] - 1) / 2));
  const a = Math.acos(c);
  const k = a < 1e-6 ? 0.5 : a / (2 * Math.sin(a));
  return [(m[7] - m[5]) * k, (m[2] - m[6]) * k, (m[3] - m[1]) * k];
};
const mat3OfWorld = (m4) => {
  const c0 = Math.hypot(m4[0], m4[1], m4[2]) || 1;
  const c1 = Math.hypot(m4[4], m4[5], m4[6]) || 1;
  const c2 = Math.hypot(m4[8], m4[9], m4[10]) || 1;
  return [m4[0] / c0, m4[4] / c1, m4[8] / c2, m4[1] / c0, m4[5] / c1, m4[9] / c2, m4[2] / c0, m4[6] / c1, m4[10] / c2];
};

const body = calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(BODY_PATH, 'utf8'))));
const segs = body.json.segments;
const NJ = body.layout.NJ;
const segIdx = Object.fromEntries(segs.map((s, i) => [s.name, i]));
const firstJoint = [];
{ let j = 0; segs.forEach((s, i) => { firstJoint[i] = j; if (i > 0) j += s.dofs.length; }); }

const glbBuf = fs.readFileSync(GLB_PATH);
const anim = createSkinAnimator(readGLB(glbBuf.buffer.slice(glbBuf.byteOffset, glbBuf.byteOffset + glbBuf.byteLength)));
ensureCrewRunClip(anim);

// Measure rest world rotation matrices in GLB T-pose.
anim.update();
const nodeByName = new Map();
anim.names.forEach((n, i) => { if (n) nodeByName.set(n, i); });
const glbSegName = (segName) => (segName === 'radius_l' ? 'lowerarm_twist_01_l' : (segName === 'radius_r' ? 'lowerarm_twist_01_r' : segName));
const quatToMat3 = (q) => {
  const [x, y, z, w] = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ];
};
const restR = new Map();
const physRestR = new Map();
for (const s of segs) {
  const ni = nodeByName.get(glbSegName(s.name));
  if (ni != null) {
    const rG = mat3OfWorld(anim.world[ni]);
    restR.set(s.name, rG);
    physRestR.set(s.name, s.glbToPhys ? mul(quatToMat3(s.glbToPhys), rG) : rG);
  }
}

const restDir = (a, b) => {
  const p = segs[segIdx[a]].centre, c = segs[segIdx[b]].centre;
  const d = [c[0] - p[0], c[1] - p[1], c[2] - p[2]], n = Math.hypot(...d) || 1;
  return d.map((v) => v / n);
};

function solveSegDofs(s, want) {
  const n = s.dofs.length;
  const a = new Float64Array(n);
  if (n === 0) return a;
  const local = () => { let r = I3(); for (let k = 0; k < n; k++) r = mul(r, axisRot(s.dofs[k].axis, a[k])); return r; };
  for (let it = 0; it < 14; it++) {
    const cur = local(), e = logR(mul(want, tr(cur)));
    const Jc = []; let pre = I3();
    for (let k = 0; k < n; k++) { Jc.push(app(pre, s.dofs[k].axis)); pre = mul(pre, axisRot(s.dofs[k].axis, a[k])); }
    const A = Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => Jc[r][0] * Jc[c][0] + Jc[r][1] * Jc[c][1] + Jc[r][2] * Jc[c][2] + (r === c ? 1e-4 : 0)));
    const bv = Jc.map((j) => j[0] * e[0] + j[1] * e[1] + j[2] * e[2]);
    for (let c = 0; c < n; c++) for (let r = c + 1; r < n; r++) { const f = A[r][c] / A[c][c]; for (let k = c; k < n; k++) A[r][k] -= f * A[c][k]; bv[r] -= f * bv[c]; }
    const d = new Array(n);
    for (let r = n - 1; r >= 0; r--) { let v = bv[r]; for (let k = r + 1; k < n; k++) v -= A[r][k] * d[k]; d[r] = v / A[r][r]; }
    for (let k = 0; k < n; k++) a[k] += d[k];
  }
  for (let k = 0; k < n; k++) a[k] = Math.max(s.dofs[k].min, Math.min(s.dofs[k].max, a[k]));
  return a;
}

const CHECK_LIMBS = [
  ['thigh_l', 'calf_l'], ['calf_l', 'foot_l'], ['upperarm_l', 'lowerarm_l'], ['lowerarm_l', 'hand_l'],
  ['thigh_r', 'calf_r'], ['calf_r', 'foot_r'], ['upperarm_r', 'lowerarm_r'], ['lowerarm_r', 'hand_r'],
];

function retargetFrame(clipName, sec) {
  anim.sample(clipName, sec);
  const q = new Float64Array(NJ);
  const achieved = new Array(segs.length);
  const targets = new Array(segs.length);
  const getDeltaR = (segName) => {
    const ni = nodeByName.get(glbSegName(segName));
    if (ni == null || !physRestR.has(segName)) return null;
    return mul(mat3OfWorld(anim.world[ni]), tr(physRestR.get(segName)));
  };
  achieved[0] = getDeltaR('pelvis') || I3();
  targets[0] = achieved[0];
  for (let si = 1; si < segs.length; si++) {
    const s = segs[si], parentR = achieved[s.parent];
    const target = getDeltaR(s.name);
    targets[si] = target;
    const want = target ? mul(tr(parentR), target) : I3();
    const a = target ? solveSegDofs(s, want) : new Float64Array(s.dofs.length);
    for (let k = 0; k < s.dofs.length; k++) q[firstJoint[si] + k] = a[k];
    let loc = I3();
    for (let k = 0; k < s.dofs.length; k++) loc = mul(loc, axisRot(s.dofs[k].axis, a[k]));
    achieved[si] = mul(parentR, loc);
  }
  // Refine thigh/upperarm axial twist + child hinge (calf/lowerarm) so distal limb vector matches the clip cleanly!
  const refinePair = (pName, cName, gName) => {
    const pi = segIdx[pName], ci = segIdx[cName];
    const sP = segs[pi], sC = segs[ci];
    if (!targets[pi] || !targets[ci] || sP.dofs.length < 3 || sC.dofs.length !== 1) return;
    const parentR = achieved[sP.parent];
    const uDir = restDir(pName, cName), lDir = restDir(cName, gName);
    const wantU = app(targets[pi], uDir), wantL = app(targets[ci], lDir);
    const jP0 = firstJoint[pi], jC0 = firstJoint[ci];
    const best = [q[jP0], q[jP0 + 1], q[jP0 + 2], q[jC0]];
    const evalErr = (p0, p1, p2, c0) => {
      const rP = mul(parentR, mul(axisRot(sP.dofs[0].axis, p0), mul(axisRot(sP.dofs[1].axis, p1), axisRot(sP.dofs[2].axis, p2))));
      const rC = mul(rP, axisRot(sC.dofs[0].axis, c0));
      const gU = app(rP, uDir), gL = app(rC, lDir);
      const dU = 1 - (gU[0] * wantU[0] + gU[1] * wantU[1] + gU[2] * wantU[2]);
      const dL = 1 - (gL[0] * wantL[0] + gL[1] * wantL[1] + gL[2] * wantL[2]);
      return dU * 1.5 + dL * 2.5 + 0.015 * (p2 - best[2]) * (p2 - best[2]);
    };
    let bestE = evalErr(...best);
    // Coordinate polish over axial twist (dof 2) + hinge (dof c0)
    for (const step of [0.16, 0.06, 0.02, 0.006]) {
      for (let it = 0; it < 4; it++) {
        for (const [idx, minV, maxV] of [[2, sP.dofs[2].min, sP.dofs[2].max], [3, sC.dofs[0].min, sC.dofs[0].max]]) {
          for (const dir of [-1, 1]) {
            const cand = best.slice();
            cand[idx] = Math.max(minV, Math.min(maxV, cand[idx] + dir * step));
            const e = evalErr(...cand);
            if (e < bestE) { bestE = e; best[idx] = cand[idx]; }
          }
        }
      }
    }
    q[jP0 + 2] = best[2]; q[jC0] = best[3];
    // Recompute achieved for parent & child subtree
    const rP = mul(parentR, mul(axisRot(sP.dofs[0].axis, best[0]), mul(axisRot(sP.dofs[1].axis, best[1]), axisRot(sP.dofs[2].axis, best[2]))));
    achieved[pi] = rP;
    achieved[ci] = mul(rP, axisRot(sC.dofs[0].axis, best[3]));
  };
  for (const sd of ['l', 'r']) {
    refinePair(`upperarm_${sd}`, `lowerarm_${sd}`, `hand_${sd}`);
  }
  let dirErrSum = 0;
  for (const [sa, sb] of CHECK_LIMBS) {
    const dir = restDir(sa, sb);
    const w = app(targets[segIdx[sa]], dir), g = app(achieved[segIdx[sa]], dir);
    dirErrSum += Math.acos(Math.max(-1, Math.min(1, w[0] * g[0] + w[1] * g[1] + w[2] * g[2]))) / D2R;
  }
  return { q, pelvR: achieved[0], meanDirErrDeg: dirErrSum / CHECK_LIMBS.length };
}

// Compute pelvis pitch/roll and mirror-symmetrize cyclic gaits (Walk, Run) so L/R half-cycles match cleanly.
const probe = createHumanState(body);
const bFootL = body.segBody[segIdx.foot_l];
const bFootR = body.segBody[segIdx.foot_r];
const bHandL = body.segBody[segIdx.hand_l];
const bHandR = body.segBody[segIdx.hand_r];

function extractClip(clipName, symmetricCycle = false) {
  const clip = anim.clips.get(clipName);
  if (!clip) return null;
  const dur = clip.duration;
  const frames = [];
  let errSum = 0;
  for (let i = 0; i < PHASES; i++) {
    const f = retargetFrame(clipName, (i / PHASES) * dur);
    frames.push(f);
    errSum += f.meanDirErrDeg;
  }
  // Enforce exact bilateral symmetry for cyclic gaits: q_sym(phi) = 0.5 * (q(phi) + mirror(q(phi + 0.5))).
  const qs = frames.map((f) => Float32Array.from(f.q));
  // Align forearm pronation and wrist flexion/deviation medians to body.anatomicalPose (thumbs-forward relaxed
  // hands) while keeping lower-limb angles faithfully retargeted on the straight anatomical legs (zero forced
  // thigh.twist compensation!).
  const anchorJoints = [
    'radius_l.pronate', 'radius_r.pronate',
    'hand_l.flex', 'hand_r.flex', 'hand_l.deviate', 'hand_r.deviate',
  ];
  for (const jn of anchorJoints) {
    const j = body.jointIndex(jn);
    if (j == null) continue;
    const mean = qs.reduce((s, arr) => s + arr[j], 0) / qs.length;
    const home = body.anatomicalPose[j];
    const lo = body.joints[j].min, hi = body.joints[j].max;
    for (const arr of qs) arr[j] = Math.max(lo, Math.min(hi, home + (arr[j] - mean)));
  }
  if (symmetricCycle) {
    const half = PHASES >> 1;
    const sym = [];
    for (let i = 0; i < PHASES; i++) {
      const a = qs[i], b = qs[(i + half) % PHASES];
      const out = new Float32Array(NJ);
      for (let j = 0; j < NJ; j++) {
        out[j] = 0.5 * (a[j] + body.jointMirrorSign[j] * b[body.jointMirror[j]]);
      }
      sym.push(out);
    }
    for (let i = 0; i < PHASES; i++) qs[i] = sym[i];
  }
  // Measure foot lead, hand lead, and world toe-out angle per phase via forward kinematics on body-male.json!
  const footLead = new Array(PHASES);
  const handLead = new Array(PHASES);
  const pelvisPitch = new Array(PHASES);
  const footToeOutDeg = new Array(PHASES);
  for (let i = 0; i < PHASES; i++) {
    resetHumanState(probe, { q: qs[i] });
    footLead[i] = +(probe.p_w[bFootL * 3 + 2] - probe.p_w[bFootR * 3 + 2]).toFixed(4);
    handLead[i] = +(probe.p_w[bHandL * 3 + 2] - probe.p_w[bHandR * 3 + 2]).toFixed(4);
    const R = frames[i].pelvR;
    pelvisPitch[i] = +Math.asin(Math.max(-1, Math.min(1, R[5]))).toFixed(4);
    // Horizontal heading of foot_l forward axis (col 2 of R_w[bFootL]) in world XZ:
    const fOff = bFootL * 9;
    footToeOutDeg[i] = +(Math.atan2(probe.R_w[fOff + 2], probe.R_w[fOff + 8]) / D2R).toFixed(1);
  }
  // Phase-shift cyclic gaits so phase 0 is peak right-heel-strike / max footLead crossing (canonical phase zero).
  let shift = 0;
  if (symmetricCycle) {
    let bestI = 0;
    for (let i = 0; i < PHASES; i++) if (footLead[i] > footLead[bestI]) bestI = i;
    shift = bestI;
  }
  const rot = (arr) => arr.map((_, i) => arr[(i + shift) % PHASES]);
  const qRot = rot(qs);
  const dt = dur / PHASES;
  const qdRot = qRot.map((_, i) => {
    const prev = qRot[(i - 1 + PHASES) % PHASES], next = qRot[(i + 1) % PHASES];
    return Array.from(next, (v, j) => +((v - prev[j]) / (2 * dt)).toFixed(4));
  });
  return {
    duration: +dur.toFixed(4),
    phases: PHASES,
    meanLimbDirErrDeg: +(errSum / PHASES).toFixed(2),
    footToeOutDeg: rot(footToeOutDeg),
    footLead: rot(footLead),
    handLead: rot(handLead),
    pelvisPitch: rot(pelvisPitch),
    q: qRot.map((arr) => Array.from(arr, (v) => +v.toFixed(4))),
    qd: qdRot,
  };
}

const out = {
  source: 'assets/crew/continuum/captain/body.glb + js/crew-physics.js ensureCrewRunClip',
  body: 'assets/crew/human-body/body-male.json',
  joints: body.joints.map((j) => j.name),
  clips: {
    walk: extractClip('Walk', true),
    run: extractClip('Run', true),
    idle: extractClip('Idle', false),
    brace: extractClip('Brace', false),
  },
};
fs.writeFileSync(OUT_PATH, JSON.stringify(out));
const kb = (fs.statSync(OUT_PATH).size / 1024).toFixed(1);
console.log(`Extracted kinematic refs -> ${path.relative(ROOT, OUT_PATH)} (${kb} KB)`);
for (const [k, c] of Object.entries(out.clips)) {
  const jFlex = body.jointIndex('thigh_l.flex'), jKnee = body.jointIndex('calf_l.flex'), jAnk = body.jointIndex('foot_l.dorsiflex'), jArm = body.jointIndex('upperarm_l.forward'), jElb = body.jointIndex('lowerarm_l.flex'), jTw = body.jointIndex('thigh_l.twist');
  const rng = (j) => {
    const vs = c.q.map((f) => f[j] / D2R);
    return `[${Math.min(...vs).toFixed(0)}..${Math.max(...vs).toFixed(0)}°]`;
  };
  const toeMean = (c.footToeOutDeg.reduce((a, b) => a + b, 0) / c.footToeOutDeg.length).toFixed(1);
  console.log(`  ${k.padEnd(6)} dur=${c.duration.toFixed(2)}s limbDirErr=${c.meanLimbDirErrDeg}° | hip=${rng(jFlex)} knee=${rng(jKnee)} ank=${rng(jAnk)} twist=${rng(jTw)} toeYaw=${toeMean}° | arm=${rng(jArm)} elb=${rng(jElb)} | footLead=[${Math.min(...c.footLead).toFixed(2)}..${Math.max(...c.footLead).toFixed(2)}m]`);
}
