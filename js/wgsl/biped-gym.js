// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// GPU side of the motor-learning gym for js/biped-develop-policy.js: the policy acts for every body in one pass,
// and the PPO learner (forward, backward, Adam) runs as two passes a minibatch. Physics is js/wgsl/biped-physics.js.
import { BIPED_JOINT_SPECS } from '../biped-torque-sim.js';
import {
  DEV_OBS_DIM, DEV_H1, DEV_H2, DEV_ACT_DIM, DEV_OBS_GOAL,
  DEV_OFF_MEAN, DEV_OFF_INVSTD, DEV_OFF_W1, DEV_OFF_B1, DEV_OFF_W2, DEV_OFF_B2, DEV_OFF_W3, DEV_OFF_B3, DEV_WEIGHT_FLOATS,
  DEV_OBS_MIRROR_IDX, DEV_OBS_MIRROR_SIGN, DEV_ACT_MIRROR_IDX, DEV_ACT_MIRROR_SIGN,
} from '../biped-develop-policy.js';
import { BPG } from './biped-physics.js';

export const GYM = Object.freeze((() => {
  const OBS = DEV_OBS_DIM, H1 = DEV_H1, H2 = DEV_H2, ACT = DEV_ACT_DIM, NJ = ACT - 1;
  const RAW = OBS + 1; // raw observation + "episode just started" flag
  const P_LOGSTD = DEV_WEIGHT_FLOATS;
  const P_VW1 = P_LOGSTD + ACT, P_VB1 = P_VW1 + OBS * H1, P_VW2 = P_VB1 + H1, P_VB2 = P_VW2 + H1 * H2, P_VW3 = P_VB2 + H2, P_VB3 = P_VW3 + H2;
  const P_TOTAL = P_VB3 + 1;
  const TRAIN0 = DEV_OFF_W1, TRAIN = P_TOTAL - TRAIN0;
  // Learner scratch rows (each row holds one value a minibatch sample).
  const AR = 2 * H1 + 2 * H2 + ACT;
  const R_X = 0, R_A0 = OBS, R_C = R_A0 + 2 * AR, R_GLS = R_C + 2 * H1 + 2 * H2 + 2, R_KL = R_GLS + ACT, R_CLIP = R_KL + 1, ROWS = R_CLIP + 1;
  return { OBS, H1, H2, ACT, NJ, RAW, P_LOGSTD, P_VW1, P_VB1, P_VW2, P_VB2, P_VW3, P_VB3, P_TOTAL, TRAIN0, TRAIN, AR, R_X, R_A0, R_C, R_GLS, R_KL, R_CLIP, ROWS };
})());

const G = GYM;
const iArr = (a) => `array<i32, ${a.length}>(${Array.from(a).join(', ')})`;
const fArr = (a) => `array<f32, ${a.length}>(${Array.from(a, (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v))).join(', ')})`;

export const GYM_COMMON_WGSL = /* wgsl */`
const OBS: i32 = ${G.OBS}; const H1: i32 = ${G.H1}; const H2: i32 = ${G.H2}; const ACT: i32 = ${G.ACT}; const NJ: i32 = ${G.NJ}; const RAW: i32 = ${G.RAW};
const P_MEAN: i32 = ${DEV_OFF_MEAN}; const P_INVSTD: i32 = ${DEV_OFF_INVSTD};
const P_W1: i32 = ${DEV_OFF_W1}; const P_B1: i32 = ${DEV_OFF_B1}; const P_W2: i32 = ${DEV_OFF_W2}; const P_B2: i32 = ${DEV_OFF_B2};
const P_W3: i32 = ${DEV_OFF_W3}; const P_B3: i32 = ${DEV_OFF_B3}; const P_LOGSTD: i32 = ${G.P_LOGSTD};
const P_VW1: i32 = ${G.P_VW1}; const P_VB1: i32 = ${G.P_VB1}; const P_VW2: i32 = ${G.P_VW2}; const P_VB2: i32 = ${G.P_VB2};
const P_VW3: i32 = ${G.P_VW3}; const P_VB3: i32 = ${G.P_VB3};
const TRAIN0: i32 = ${G.TRAIN0}; const TRAIN: i32 = ${G.TRAIN};
const OBS_MIDX = ${iArr(DEV_OBS_MIRROR_IDX)};
const OBS_MSGN = ${fArr(DEV_OBS_MIRROR_SIGN)};
const ACT_MIDX = ${iArr(DEV_ACT_MIRROR_IDX)};
const ACT_MSGN = ${fArr(DEV_ACT_MIRROR_SIGN)};
struct GP {
  count: u32, tick: u32, seed: u32, mode: u32,
  mbStart: u32, B: u32, T: u32, adamOn: u32,
  lrA: f32, lrC: f32, b1c: f32, b2c: f32,
  clipEps: f32, entCoef: f32, minLs: f32, maxLs: f32,
  advMean: f32, advInv: f32, pad0: f32, pad1: f32,
};
`;

export const gymNetsWgsl = (P) => /* wgsl */`
fn actorFwd(x: ptr<function, array<f32, ${G.OBS}>>, h1: ptr<function, array<f32, ${G.H1}>>, h2: ptr<function, array<f32, ${G.H2}>>, m: ptr<function, array<f32, ${G.ACT}>>) {
  for (var j = 0; j < H1; j++) {
    var s = ${P}[P_B1 + j];
    let row = P_W1 + j * OBS;
    for (var i = 0; i < OBS; i++) { s += ${P}[row + i] * (*x)[i]; }
    (*h1)[j] = tanh(s);
  }
  for (var j = 0; j < H2; j++) {
    var s = ${P}[P_B2 + j];
    let row = P_W2 + j * H1;
    for (var i = 0; i < H1; i++) { s += ${P}[row + i] * (*h1)[i]; }
    (*h2)[j] = tanh(s);
  }
  for (var k = 0; k < ACT; k++) {
    var s = ${P}[P_B3 + k];
    let row = P_W3 + k * H2;
    for (var j = 0; j < H2; j++) { s += ${P}[row + j] * (*h2)[j]; }
    (*m)[k] = tanh(s);
  }
}
fn criticFwd(x: ptr<function, array<f32, ${G.OBS}>>, h1: ptr<function, array<f32, ${G.H1}>>, h2: ptr<function, array<f32, ${G.H2}>>) -> f32 {
  for (var j = 0; j < H1; j++) {
    var s = ${P}[P_VB1 + j];
    let row = P_VW1 + j * OBS;
    for (var i = 0; i < OBS; i++) { s += ${P}[row + i] * (*x)[i]; }
    (*h1)[j] = tanh(s);
  }
  for (var j = 0; j < H2; j++) {
    var s = ${P}[P_VB2 + j];
    let row = P_VW2 + j * H1;
    for (var i = 0; i < H1; i++) { s += ${P}[row + i] * (*h1)[i]; }
    (*h2)[j] = tanh(s);
  }
  var v = ${P}[P_VB3];
  for (var j = 0; j < H2; j++) { v += ${P}[P_VW3 + j] * (*h2)[j]; }
  return v;
}
`;

const specArr = (k) => fArr(Float32Array.from(BIPED_JOINT_SPECS, (s) => s[k]));

// Pass 1 of a control tick: observe, act, and hand the joint targets to the physics pass.
export const GYM_POLICY_WGSL = /* wgsl */`
${GYM_COMMON_WGSL}
const C_STRIDE: i32 = ${BPG.CT}; const C_TQ: i32 = ${BPG.C_TQ}; const C_BRACE: i32 = ${BPG.C_BRACE};
const Q_MIN = ${specArr('min')};
const Q_MAX = ${specArr('max')};
const Q_DEF = ${specArr('def')};
@group(0) @binding(0) var<uniform> gp: GP;
@group(0) @binding(1) var<storage, read> P: array<f32>;
@group(0) @binding(2) var<storage, read> OBSRAW: array<f32>;
@group(0) @binding(3) var<storage, read_write> OBSN: array<f32>;
@group(0) @binding(4) var<storage, read_write> ACTS: array<f32>;
@group(0) @binding(5) var<storage, read_write> LOGPVAL: array<f32>;
@group(0) @binding(6) var<storage, read_write> FA: array<f32>;
@group(0) @binding(7) var<storage, read_write> C: array<f32>;
${gymNetsWgsl('P')}
fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn randn(e: u32, k: u32) -> f32 {
  let a = pcg(pcg(pcg(gp.seed ^ (gp.tick * 0x9E3779B9u)) ^ e) ^ (k * 2u));
  let b = pcg(a ^ 0x85EBCA6Bu);
  let u1 = (f32(a >> 8u) + 1.0) / 16777217.0;
  let u2 = f32(b >> 8u) / 16777216.0;
  return sqrt(-2.0 * log(u1)) * cos(6.283185307 * u2);
}
@compute @workgroup_size(64) fn act(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= gp.count) { return; }
  let e = i32(gid.x);
  let N = i32(gp.count);
  let slot = i32(gp.tick) * N + e;
  var x: array<f32, ${G.OBS}>; var xM: array<f32, ${G.OBS}>;
  for (var i = 0; i < OBS; i++) {
    x[i] = clamp((OBSRAW[e * RAW + i] - P[P_MEAN + i]) * P[P_INVSTD + i], -5.0, 5.0);
  }
  for (var i = 0; i < OBS; i++) { xM[i] = x[OBS_MIDX[i]] * OBS_MSGN[i]; }
  var h1: array<f32, ${G.H1}>; var h2: array<f32, ${G.H2}>;
  let val = 0.5 * (criticFwd(&x, &h1, &h2) + criticFwd(&xM, &h1, &h2));
  LOGPVAL[slot * 2 + 1] = val;
  if (gp.mode == 1u) { return; }
  for (var i = 0; i < OBS; i++) { OBSN[slot * OBS + i] = x[i]; }
  var m1: array<f32, ${G.ACT}>; var m2: array<f32, ${G.ACT}>;
  actorFwd(&x, &h1, &h2, &m1);
  actorFwd(&xM, &h1, &h2, &m2);
  let fresh = OBSRAW[e * RAW + OBS] > 0.5;
  var lp = 0.0;
  for (var k = 0; k < ACT; k++) {
    let mean = 0.5 * (m1[k] + ACT_MSGN[k] * m2[ACT_MIDX[k]]);
    let ls = P[P_LOGSTD + k];
    let noise = select(randn(u32(e), u32(k)), 0.0, gp.mode == 2u);
    let a = mean + exp(ls) * noise;
    ACTS[slot * ACT + k] = a;
    lp -= 0.5 * noise * noise + ls + 0.9189385332;
    let prev = select(FA[e * ACT + k], 0.0, fresh);
    let fa = 0.65 * clamp(a, -1.15, 1.15) + 0.35 * prev;
    FA[e * ACT + k] = fa;
    if (k < NJ) {
      let q = Q_DEF[k] + select(fa * (Q_DEF[k] - Q_MIN[k]), fa * (Q_MAX[k] - Q_DEF[k]), fa >= 0.0);
      C[e * C_STRIDE + C_TQ + k] = clamp(q, Q_MIN[k] - 0.10, Q_MAX[k] + 0.10);
    } else {
      C[e * C_STRIDE + C_BRACE] = clamp(0.5 + 0.5 * fa, 0.0, 1.0);
    }
  }
  LOGPVAL[slot * 2] = lp;
}
`;

const ROWC = /* wgsl */`
const AR: i32 = ${G.AR}; const R_X: i32 = ${G.R_X}; const R_A0: i32 = ${G.R_A0}; const R_C: i32 = ${G.R_C};
const R_GLS: i32 = ${G.R_GLS}; const R_KL: i32 = ${G.R_KL}; const R_CLIP: i32 = ${G.R_CLIP};
`;

// Learner pass A: one invocation a minibatch sample. Forward both mirror branches, PPO surrogate gradient,
// backward to every layer's pre-activation, all stored one row a quantity for the per-weight pass.
export const GYM_BACKWARD_WGSL = /* wgsl */`
${GYM_COMMON_WGSL}
${ROWC}
@group(0) @binding(0) var<uniform> gp: GP;
@group(0) @binding(1) var<storage, read> P: array<f32>;
@group(0) @binding(2) var<storage, read> OBSN: array<f32>;
@group(0) @binding(3) var<storage, read> ACTS: array<f32>;
@group(0) @binding(4) var<storage, read> LOGPVAL: array<f32>;
@group(0) @binding(5) var<storage, read> ADVRET: array<f32>;
@group(0) @binding(6) var<storage, read> PERM: array<u32>;
@group(0) @binding(7) var<storage, read_write> SCR: array<f32>;
${gymNetsWgsl('P')}
var<private> Bn: i32; var<private> sb: i32;
fn put(row: i32, v: f32) { SCR[row * Bn + sb] = v; }
fn backActor(base: i32, h1: ptr<function, array<f32, ${G.H1}>>, h2: ptr<function, array<f32, ${G.H2}>>, m: ptr<function, array<f32, ${G.ACT}>>, d: ptr<function, array<f32, ${G.ACT}>>) {
  var dz3: array<f32, ${G.ACT}>;
  for (var k = 0; k < ACT; k++) { dz3[k] = (*d)[k] * (1.0 - (*m)[k] * (*m)[k]); put(base + 2 * H1 + 2 * H2 + k, dz3[k]); }
  var dz2: array<f32, ${G.H2}>;
  for (var j = 0; j < H2; j++) {
    var s = 0.0;
    for (var k = 0; k < ACT; k++) { s += dz3[k] * P[P_W3 + k * H2 + j]; }
    dz2[j] = s * (1.0 - (*h2)[j] * (*h2)[j]);
    put(base + 2 * H1 + H2 + j, dz2[j]); put(base + H1 + j, (*h2)[j]);
  }
  for (var i = 0; i < H1; i++) {
    var s = 0.0;
    for (var j = 0; j < H2; j++) { s += dz2[j] * P[P_W2 + j * H1 + i]; }
    put(base + H1 + H2 + i, s * (1.0 - (*h1)[i] * (*h1)[i])); put(base + i, (*h1)[i]);
  }
}
@compute @workgroup_size(64) fn backward(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= gp.B) { return; }
  Bn = i32(gp.B); sb = i32(gid.x);
  let s = i32(PERM[gp.mbStart + gid.x]);
  let invB = 1.0 / f32(gp.B);
  var x: array<f32, ${G.OBS}>; var xM: array<f32, ${G.OBS}>;
  for (var i = 0; i < OBS; i++) { x[i] = OBSN[s * OBS + i]; put(R_X + i, x[i]); }
  for (var i = 0; i < OBS; i++) { xM[i] = x[OBS_MIDX[i]] * OBS_MSGN[i]; }
  var h1a: array<f32, ${G.H1}>; var h2a: array<f32, ${G.H2}>; var m1: array<f32, ${G.ACT}>;
  var h1b: array<f32, ${G.H1}>; var h2b: array<f32, ${G.H2}>; var m2: array<f32, ${G.ACT}>;
  actorFwd(&x, &h1a, &h2a, &m1);
  actorFwd(&xM, &h1b, &h2b, &m2);
  var diff: array<f32, ${G.ACT}>; var invVar: array<f32, ${G.ACT}>;
  var newLp = 0.0;
  for (var k = 0; k < ACT; k++) {
    let mean = 0.5 * (m1[k] + ACT_MSGN[k] * m2[ACT_MIDX[k]]);
    let ls = P[P_LOGSTD + k];
    invVar[k] = exp(-2.0 * ls);
    diff[k] = ACTS[s * ACT + k] - mean;
    newLp -= 0.5 * diff[k] * diff[k] * invVar[k] + ls + 0.9189385332;
  }
  let logRatio = newLp - LOGPVAL[s * 2];
  let ratio = exp(clamp(logRatio, -6.0, 6.0));
  put(R_KL, (ratio - 1.0) - logRatio);
  put(R_CLIP, select(0.0, 1.0, abs(ratio - 1.0) > gp.clipEps));
  let adv = (ADVRET[s * 2] - gp.advMean) * gp.advInv;
  let clipped = clamp(ratio, 1.0 - gp.clipEps, 1.0 + gp.clipEps);
  var dL = 0.0;
  if (ratio * adv <= clipped * adv) { dL = -ratio * adv * invB; }
  var gSym: array<f32, ${G.ACT}>;
  for (var k = 0; k < ACT; k++) {
    gSym[k] = dL * diff[k] * invVar[k];
    put(R_GLS + k, dL * (diff[k] * diff[k] * invVar[k] - 1.0) - gp.entCoef * invB);
  }
  var d1: array<f32, ${G.ACT}>; var d2: array<f32, ${G.ACT}>;
  for (var k = 0; k < ACT; k++) { d1[k] = 0.5 * gSym[k]; d2[k] = 0.5 * ACT_MSGN[k] * gSym[ACT_MIDX[k]]; }
  backActor(R_A0, &h1a, &h2a, &m1, &d1);
  backActor(R_A0 + AR, &h1b, &h2b, &m2, &d2);

  // Critic: mean squared error against the return, alternating the plain and the mirrored observation.
  let useM = (gid.x & 1u) == 1u;
  var pred: f32;
  if (useM) { pred = criticFwd(&xM, &h1a, &h2a); } else { pred = criticFwd(&x, &h1a, &h2a); }
  let dv = (pred - ADVRET[s * 2 + 1]) * invB;
  put(R_C + 2 * H1 + 2 * H2, dv); put(R_C + 2 * H1 + 2 * H2 + 1, select(0.0, 1.0, useM));
  var dz2: array<f32, ${G.H2}>;
  for (var j = 0; j < H2; j++) {
    dz2[j] = dv * P[P_VW3 + j] * (1.0 - h2a[j] * h2a[j]);
    put(R_C + H1 + H2 + H1 + j, dz2[j]); put(R_C + H1 + j, h2a[j]);
  }
  for (var i = 0; i < H1; i++) {
    var sm = 0.0;
    for (var j = 0; j < H2; j++) { sm += dz2[j] * P[P_VW2 + j * H1 + i]; }
    put(R_C + H1 + H2 + i, sm * (1.0 - h1a[i] * h1a[i])); put(R_C + i, h1a[i]);
  }
}
`;

// Learner pass B: one invocation a trainable weight. Sum its gradient over the minibatch rows, then Adam.
export const GYM_APPLY_WGSL = /* wgsl */`
${GYM_COMMON_WGSL}
${ROWC}
@group(0) @binding(0) var<uniform> gp: GP;
@group(0) @binding(1) var<storage, read_write> P: array<f32>;
@group(0) @binding(2) var<storage, read_write> ADAM: array<f32>;
@group(0) @binding(3) var<storage, read> SCR: array<f32>;
var<private> Bn: i32;
fn dotRows(a: i32, b: i32) -> f32 {
  var s = 0.0;
  let ao = a * Bn; let bo = b * Bn;
  for (var i = 0; i < Bn; i++) { s += SCR[ao + i] * SCR[bo + i]; }
  return s;
}
fn sumRow(a: i32) -> f32 {
  var s = 0.0;
  let ao = a * Bn;
  for (var i = 0; i < Bn; i++) { s += SCR[ao + i]; }
  return s;
}
@compute @workgroup_size(64) fn apply(@builtin(global_invocation_id) gid: vec3u) {
  if (i32(gid.x) >= TRAIN) { return; }
  Bn = i32(gp.B);
  let w = i32(gid.x);
  let p = TRAIN0 + w;
  var g = 0.0;
  var critic = false;
  let aDZ1 = R_A0 + H1 + H2; let aDZ2 = R_A0 + 2 * H1 + H2; let aDZ3 = R_A0 + 2 * H1 + 2 * H2;
  let cDZ1 = R_C + H1 + H2; let cDZ2 = R_C + 2 * H1 + H2; let cDV = R_C + 2 * H1 + 2 * H2;
  if (p < P_B1) {
    let j = (p - P_W1) / OBS; let i = (p - P_W1) % OBS;
    g = dotRows(aDZ1 + j, R_X + i) + OBS_MSGN[i] * dotRows(aDZ1 + AR + j, R_X + OBS_MIDX[i]);
  } else if (p < P_W2) {
    let j = p - P_B1;
    g = sumRow(aDZ1 + j) + sumRow(aDZ1 + AR + j);
  } else if (p < P_B2) {
    let j = (p - P_W2) / H1; let i = (p - P_W2) % H1;
    g = dotRows(aDZ2 + j, R_A0 + i) + dotRows(aDZ2 + AR + j, R_A0 + AR + i);
  } else if (p < P_W3) {
    let j = p - P_B2;
    g = sumRow(aDZ2 + j) + sumRow(aDZ2 + AR + j);
  } else if (p < P_B3) {
    let k = (p - P_W3) / H2; let j = (p - P_W3) % H2;
    g = dotRows(aDZ3 + k, R_A0 + H1 + j) + dotRows(aDZ3 + AR + k, R_A0 + AR + H1 + j);
  } else if (p < P_LOGSTD) {
    let k = p - P_B3;
    g = sumRow(aDZ3 + k) + sumRow(aDZ3 + AR + k);
  } else if (p < P_VW1) {
    g = sumRow(R_GLS + (p - P_LOGSTD));
  } else {
    critic = true;
    if (p < P_VB1) {
      let j = (p - P_VW1) / OBS; let i = (p - P_VW1) % OBS;
      // The critic saw the mirrored observation on odd samples.
      let ao = (cDZ1 + j) * Bn; let xo = (R_X + i) * Bn; let xm = (R_X + OBS_MIDX[i]) * Bn; let so = (cDV + 1) * Bn;
      let sg = OBS_MSGN[i];
      for (var s = 0; s < Bn; s++) {
        g += SCR[ao + s] * select(SCR[xo + s], sg * SCR[xm + s], SCR[so + s] > 0.5);
      }
    } else if (p < P_VW2) {
      g = sumRow(cDZ1 + (p - P_VB1));
    } else if (p < P_VB2) {
      let j = (p - P_VW2) / H1; let i = (p - P_VW2) % H1;
      g = dotRows(cDZ2 + j, R_C + i);
    } else if (p < P_VW3) {
      g = sumRow(cDZ2 + (p - P_VB2));
    } else if (p < P_VB3) {
      g = dotRows(cDV, R_C + H1 + (p - P_VW3));
    } else {
      g = sumRow(cDV);
    }
  }
  ADAM[2 * TRAIN + w] = g;
  if (gp.adamOn == 0u) { return; }
  let lr = select(gp.lrA, gp.lrC, critic);
  if (lr <= 0.0) { return; }
  let m = 0.9 * ADAM[w] + 0.1 * g;
  let v = 0.999 * ADAM[TRAIN + w] + 0.001 * g * g;
  ADAM[w] = m; ADAM[TRAIN + w] = v;
  var np = P[p] - lr * (m / gp.b1c) / (sqrt(v / gp.b2c) + 1e-8);
  if (p >= P_LOGSTD && p < P_VW1) { np = clamp(np, gp.minLs, gp.maxLs); }
  P[p] = np;
}
`;
