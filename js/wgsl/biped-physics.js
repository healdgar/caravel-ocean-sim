// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The 47-DOF human body solver of js/biped-torque-sim.js as one compute program, one invocation a body, so that
// thousands of bodies step at once (training gym, and crowds of crew). Same equations in the same order:
// forward kinematics, gravity, flesh self-collision, ground and obstacle contact candidates, muscle and ligament
// torques, then the converged active-set articulated-body solve and the integration. 32-bit floats throughout.
//
// Not carried here yet: carried payload masses, age scaling, and forces on hands and thorax (all zero in the gym).

export const BPG = Object.freeze((() => {
  const NB = 42, NJ = 41, NC = 55, NCAP = 23, NP = 61, ACCAP = 79;
  // Model buffer (one record a sex).
  const M_HEAD = 0, M_BODY = 16, BS = 48;
  const M_SPEC = M_BODY + NB * BS, SS = 20;
  const M_CT = M_SPEC + NJ * SS, CS = 16;
  const M_CAP = M_CT + NC * CS, CAPS = 8;
  const M_PAIR = M_CAP + NCAP * CAPS, PS = 12;
  const MS = M_PAIR + NP * PS;
  // Persistent state, one record a body.
  const S_POS = 0, S_QUAT = 3, S_V0 = 7, S_TIME = 13, S_FALLEN = 14, S_FALLT = 15;
  const S_Q = 16, S_QD = S_Q + NJ, S_ACTP = S_QD + NJ, S_ACTN = S_ACTP + NJ;
  const S_CSTK = S_ACTN + NJ, S_CDEF = S_CSTK + NC, S_OSTK = S_CDEF + NC * 3, S_ODEF = S_OSTK + NC;
  const S_FRESH = S_ODEF + NC * 3;
  const ST = S_FRESH + 4;
  // Control, one record a body, written once a control tick.
  const C_TQ = 0, C_BRACE = 41, C_GRAV = 42, C_EXTF = 45, C_PASSIVE = 48, C_RECOV = 49, C_SEX = 50, C_MU = 51;
  const C_RAIL = 52, C_RAILP = 53, C_RAILN = 56, C_RAILR = 58, C_RAILMU = 59, C_SLOPE = 60, CT = 64;
  // Output, one record a body, valid after a control tick.
  const O_POS = 0, O_R = 3, O_V0 = 12, O_Q = 18, O_QD = O_Q + NJ, O_TAU = O_QD + NJ;
  const O_FOOTF = O_TAU + NJ, O_FLAGS = O_FOOTF + 2, O_NONFOOT = O_FLAGS + 8, O_HANDF = O_NONFOOT + 1, O_SCPEAK = O_HANDF + 1;
  const O_COM = O_SCPEAK + 1, O_COMV = O_COM + 3, O_FOOTL = O_COMV + 3, O_FOOTR = O_FOOTL + 3, O_HANDL = O_FOOTR + 3, O_HANDR = O_HANDL + 3;
  const O_HEADH = O_HANDR + 3, O_FALLEN = O_HEADH + 1, O_TIME = O_FALLEN + 1, O_CLAMP = O_TIME + 1, O_PW = O_CLAMP + 1;
  const OU = O_PW + NB * 3 + 2;
  // Scratch A (articulated inertias) and scratch B (everything else), one record a body.
  const XAS = NB * 36 * 2;
  const B_RW = 0, B_PW = B_RW + NB * 9, B_V = B_PW + NB * 3, B_A = B_V + NB * 6, B_RIP = B_A + NB * 6, B_CB = B_RIP + NB * 9;
  const B_FEXT = B_CB + NB * 6, B_PA = B_FEXT + NB * 6, B_PAB = B_PA + NB * 6, B_U = B_PAB + NB * 6, B_D = B_U + NB * 6, B_UU = B_D + NB;
  const B_CAPW = B_UU + NB, B_J = B_CAPW + NCAP * 6, B_AC = B_J + 12 * NJ, NACF = 34;
  const XBS = B_AC + NACF * ACCAP + 2;
  return {
    NB, NJ, NC, NCAP, NP, ACCAP, M_HEAD, M_BODY, BS, M_SPEC, SS, M_CT, CS, M_CAP, CAPS, M_PAIR, PS, MS,
    S_POS, S_QUAT, S_V0, S_TIME, S_FALLEN, S_FALLT, S_Q, S_QD, S_ACTP, S_ACTN, S_CSTK, S_CDEF, S_OSTK, S_ODEF, S_FRESH, ST,
    C_TQ, C_BRACE, C_GRAV, C_EXTF, C_PASSIVE, C_RECOV, C_SEX, C_MU, C_RAIL, C_RAILP, C_RAILN, C_RAILR, C_RAILMU, C_SLOPE, CT,
    O_POS, O_R, O_V0, O_Q, O_QD, O_TAU, O_FOOTF, O_FLAGS, O_NONFOOT, O_HANDF, O_SCPEAK, O_COM, O_COMV, O_FOOTL, O_FOOTR, O_HANDL, O_HANDR,
    O_HEADH, O_FALLEN, O_TIME, O_CLAMP, O_PW, OU,
    XAS, B_RW, B_PW, B_V, B_A, B_RIP, B_CB, B_FEXT, B_PA, B_PAB, B_U, B_D, B_UU, B_CAPW, B_J, B_AC, NACF, XBS,
  };
})());

const consts = Object.entries(BPG).map(([k, v]) => `const ${k}: i32 = ${v};`).join('\n');

export const BIPED_PHYSICS_WGSL = /* wgsl */`
${consts}
// Joint and body indices used by name (js/biped-torque-sim.js BIPED_J / BIPED_BODY).
const J_LUMBAR_PITCH: i32 = 0; const J_THORAX_PITCH: i32 = 3; const J_THORAX_YAW: i32 = 5;
const J_NECK_PITCH: i32 = 6; const J_NECK_YAW: i32 = 8;
const J_HIP_L_PITCH: i32 = 9; const J_HIP_R_PITCH: i32 = 16;
const J_KNEE_L: i32 = 12; const J_KNEE_R: i32 = 19; const J_ANKLE_L_PITCH: i32 = 13; const J_ANKLE_R_PITCH: i32 = 20;
const J_CLAV_L: i32 = 23; const J_WRIST_L_ROLL: i32 = 31; const J_ELBOW_L: i32 = 28; const J_ELBOW_R: i32 = 37;
const BD_HEAD: i32 = 9; const BD_FOOT_L: i32 = 15; const BD_FOOT_R: i32 = 22; const BD_HAND_L: i32 = 32; const BD_HAND_R: i32 = 41;
// Per-joint scratch rows.
const JR_SAT: i32 = 0; const JR_TRHS: i32 = 1; const JR_IMPM: i32 = 2; const JR_LOM: i32 = 3; const JR_HIM: i32 = 4;
const JR_ROMR: i32 = 5; const JR_ROMI: i32 = 6; const JR_ROMS: i32 = 7; const JR_PASSR: i32 = 8; const JR_PASSI: i32 = 9;
const JR_QDD: i32 = 10; const JR_TAU: i32 = 11;
// Active-contact scratch rows.
const AF_BODY: i32 = 0; const AF_CT: i32 = 1; const AF_OBS: i32 = 2; const AF_MODE: i32 = 3; const AF_SLIM: i32 = 4; const AF_SDEN: i32 = 5;
const AF_L: i32 = 6; const AF_N: i32 = 9; const AF_NB: i32 = 12; const AF_VW: i32 = 15; const AF_CW: i32 = 18; const AF_DEFL: i32 = 21;
const AF_FNRHS: i32 = 24; const AF_MN: i32 = 25; const AF_FT: i32 = 26; const AF_MT: i32 = 29; const AF_KT: i32 = 30; const AF_CTD: i32 = 31;
const AF_MU: i32 = 32; const AF_FNPOST: i32 = 33;

struct Params { count: u32, nSub: u32, dt: f32, controlDt: f32, maxIter: u32, pad0: u32, pad1: u32, pad2: u32 };
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> M: array<f32>;
@group(0) @binding(2) var<storage, read_write> S: array<f32>;
@group(0) @binding(3) var<storage, read> C: array<f32>;
@group(0) @binding(4) var<storage, read_write> O: array<f32>;
@group(0) @binding(5) var<storage, read_write> XA: array<f32>;
@group(0) @binding(6) var<storage, read_write> X: array<f32>;

var<private> eS: i32; var<private> eC: i32; var<private> eO: i32; var<private> eA: i32; var<private> eB: i32; var<private> mo: i32;
var<private> nAc: i32;
var<private> handContactSum: f32;
var<private> L0: array<f32, 36>;
var<private> comW: vec3f; var<private> comV: vec3f;
var<private> clampCount: f32;
// One substep's contact summary.
var<private> footFL: f32; var<private> footFR: f32; var<private> heelFL: f32; var<private> heelFR: f32;
var<private> foreFL: f32; var<private> foreFR: f32; var<private> palmFL: f32; var<private> palmFR: f32;
var<private> nonFootF: f32; var<private> selfColSum: f32;

fn ld3(i: i32) -> vec3f { return vec3f(X[i], X[i + 1], X[i + 2]); }
fn st3(i: i32, v: vec3f) { X[i] = v.x; X[i + 1] = v.y; X[i + 2] = v.z; }
fn mld3(i: i32) -> vec3f { return vec3f(M[i], M[i + 1], M[i + 2]); }
// Body to world, and world to body, for body bi.
fn rotW(bi: i32, v: vec3f) -> vec3f {
  let r = eB + B_RW + bi * 9;
  return vec3f(X[r] * v.x + X[r + 1] * v.y + X[r + 2] * v.z, X[r + 3] * v.x + X[r + 4] * v.y + X[r + 5] * v.z, X[r + 6] * v.x + X[r + 7] * v.y + X[r + 8] * v.z);
}
fn rotWT(bi: i32, v: vec3f) -> vec3f {
  let r = eB + B_RW + bi * 9;
  return vec3f(X[r] * v.x + X[r + 3] * v.y + X[r + 6] * v.z, X[r + 1] * v.x + X[r + 4] * v.y + X[r + 7] * v.z, X[r + 2] * v.x + X[r + 5] * v.y + X[r + 8] * v.z);
}
// Parent frame to child frame (E), and back (E transposed), for body i's joint.
fn rotE(i: i32, v: vec3f) -> vec3f {
  let r = eB + B_RIP + i * 9;
  return vec3f(X[r] * v.x + X[r + 1] * v.y + X[r + 2] * v.z, X[r + 3] * v.x + X[r + 4] * v.y + X[r + 5] * v.z, X[r + 6] * v.x + X[r + 7] * v.y + X[r + 8] * v.z);
}
fn rotET(i: i32, v: vec3f) -> vec3f {
  let r = eB + B_RIP + i * 9;
  return vec3f(X[r] * v.x + X[r + 3] * v.y + X[r + 6] * v.z, X[r + 1] * v.x + X[r + 4] * v.y + X[r + 7] * v.z, X[r + 2] * v.x + X[r + 5] * v.y + X[r + 8] * v.z);
}
fn jr(row: i32, j: i32) -> i32 { return eB + B_J + row * NJ + j; }
fn af(field: i32, k: i32) -> i32 { return eB + B_AC + field * ACCAP + k; }
fn bodyOff(i: i32) -> i32 { return mo + M_BODY + i * BS; }
fn specOff(j: i32) -> i32 { return mo + M_SPEC + j * SS; }

fn hillFV(vRel: f32) -> f32 {
  if (vRel >= 1.0) { return 0.0; }
  if (vRel >= 0.0) { return (1.0 - vRel) / (1.0 + 2.2 * vRel); }
  let ve = -vRel;
  return 1.0 + 0.35 * ve / (0.25 + ve);
}
fn forceLen(q: f32, qOpt: f32, w: f32) -> f32 { let u = (q - qOpt) / w; return max(0.25, exp(-u * u)); }
const PASS_S_LIN: f32 = 2.2;
const PASS_E_LIN: f32 = 9.025013499434122;
fn softExpVal(s: f32) -> f32 {
  if (s <= -6.0) { return 0.0; }
  if (s <= PASS_S_LIN) { return exp(s); }
  return PASS_E_LIN * (1.0 + (s - PASS_S_LIN));
}
fn softExpDeriv(s: f32) -> f32 {
  if (s <= -6.0) { return 0.0; }
  if (s <= PASS_S_LIN) { return exp(s); }
  return PASS_E_LIN;
}

fn quatToRoot() {
  let x = S[eS + S_QUAT]; let y = S[eS + S_QUAT + 1]; let z = S[eS + S_QUAT + 2]; let w = S[eS + S_QUAT + 3];
  let r = eB + B_RW;
  X[r] = 1.0 - 2.0 * (y * y + z * z); X[r + 1] = 2.0 * (x * y - w * z); X[r + 2] = 2.0 * (x * z + w * y);
  X[r + 3] = 2.0 * (x * y + w * z); X[r + 4] = 1.0 - 2.0 * (x * x + z * z); X[r + 5] = 2.0 * (y * z - w * x);
  X[r + 6] = 2.0 * (x * z - w * y); X[r + 7] = 2.0 * (y * z + w * x); X[r + 8] = 1.0 - 2.0 * (x * x + y * y);
}

// Forward kinematics, spatial velocities and velocity-product bias for all bodies, and the centre of mass.
fn kinematics() {
  quatToRoot();
  X[eB + B_PW] = S[eS + S_POS]; X[eB + B_PW + 1] = S[eS + S_POS + 1]; X[eB + B_PW + 2] = S[eS + S_POS + 2];
  for (var k = 0; k < 6; k++) { X[eB + B_V + k] = S[eS + S_V0 + k]; }
  for (var i = 1; i < NB; i++) {
    let b = bodyOff(i);
    let p = i32(M[b]);
    let off = mld3(b + 1); let ax = mld3(b + 4);
    let qj = S[eS + S_Q + i - 1]; let qdj = S[eS + S_QD + i - 1];
    let c = cos(qj); let s = sin(qj); let t = 1.0 - c;
    let e = eB + B_RIP + i * 9;
    X[e] = t * ax.x * ax.x + c;        X[e + 1] = t * ax.x * ax.y + s * ax.z; X[e + 2] = t * ax.x * ax.z - s * ax.y;
    X[e + 3] = t * ax.x * ax.y - s * ax.z; X[e + 4] = t * ax.y * ax.y + c;        X[e + 5] = t * ax.y * ax.z + s * ax.x;
    X[e + 6] = t * ax.x * ax.z + s * ax.y; X[e + 7] = t * ax.y * ax.z - s * ax.x; X[e + 8] = t * ax.z * ax.z + c;
    let rp = eB + B_RW + p * 9; let rc = eB + B_RW + i * 9;
    for (var r = 0; r < 3; r++) {
      for (var cc = 0; cc < 3; cc++) {
        X[rc + r * 3 + cc] = X[rp + r * 3] * X[e + cc * 3] + X[rp + r * 3 + 1] * X[e + cc * 3 + 1] + X[rp + r * 3 + 2] * X[e + cc * 3 + 2];
      }
    }
    st3(eB + B_PW + i * 3, ld3(eB + B_PW + p * 3) + rotW(p, off));
    let pw = ld3(eB + B_V + p * 6); let pv = ld3(eB + B_V + p * 6 + 3);
    let sl = pv + cross(pw, off);
    let jw = ax * qdj;
    let cw = rotE(i, pw) + jw;
    let cv = rotE(i, sl);
    st3(eB + B_V + i * 6, cw); st3(eB + B_V + i * 6 + 3, cv);
    st3(eB + B_CB + i * 6, cross(cw, jw)); st3(eB + B_CB + i * 6 + 3, cross(cv, jw));
  }
  var cs = vec3f(0.0); var cvs = vec3f(0.0);
  for (var i = 0; i < NB; i++) {
    let b = bodyOff(i);
    let mass = M[b + 7];
    if (mass <= 0.0) { continue; }
    let lc = mld3(b + 8);
    cs += mass * (ld3(eB + B_PW + i * 3) + rotW(i, lc));
    let w = ld3(eB + B_V + i * 6); let vl = ld3(eB + B_V + i * 6 + 3);
    cvs += mass * rotW(i, vl + cross(w, lc));
  }
  let invM = 1.0 / M[mo + M_HEAD];
  comW = cs * invM; comV = cvs * invM;
}

fn addWorldForce(bi: i32, fw: vec3f, l: vec3f) {
  let fb = rotWT(bi, fw);
  let f = eB + B_FEXT + bi * 6;
  let tq = cross(l, fb);
  X[f] += tq.x; X[f + 1] += tq.y; X[f + 2] += tq.z; X[f + 3] += fb.x; X[f + 4] += fb.y; X[f + 5] += fb.z;
}

// Propagate body i's articulated inertia (minus the joint's share) to its parent. tmp holds Ia - U U^T / D.
fn propagateInertia(i: i32, p: i32, tmp: ptr<function, array<f32, 36>>) {
  let e = eB + B_RIP + i * 9;
  let e0 = X[e]; let e1 = X[e + 1]; let e2 = X[e + 2]; let e3 = X[e + 3]; let e4 = X[e + 4]; let e5 = X[e + 5]; let e6 = X[e + 6]; let e7 = X[e + 7]; let e8 = X[e + 8];
  let off = mld3(bodyOff(i) + 1);
  let pio = eA + p * 36;
  for (var col = 0; col < 6; col++) {
    var ma = vec3f(0.0); var ml = vec3f(0.0);
    if (col < 3) {
      if (col == 0) { ma = vec3f(e0, e3, e6); } else if (col == 1) { ma = vec3f(e1, e4, e7); } else { ma = vec3f(e2, e5, e8); }
      var ea = vec3f(0.0); ea[col] = 1.0;
      let r = cross(ea, off);
      ml = vec3f(e0 * r.x + e1 * r.y + e2 * r.z, e3 * r.x + e4 * r.y + e5 * r.z, e6 * r.x + e7 * r.y + e8 * r.z);
    } else {
      if (col == 3) { ml = vec3f(e0, e3, e6); } else if (col == 4) { ml = vec3f(e1, e4, e7); } else { ml = vec3f(e2, e5, e8); }
    }
    var w: array<f32, 6>;
    for (var r = 0; r < 6; r++) {
      let rr = r * 6;
      w[r] = (*tmp)[rr] * ma.x + (*tmp)[rr + 1] * ma.y + (*tmp)[rr + 2] * ma.z + (*tmp)[rr + 3] * ml.x + (*tmp)[rr + 4] * ml.y + (*tmp)[rr + 5] * ml.z;
    }
    let fl = vec3f(e0 * w[3] + e3 * w[4] + e6 * w[5], e1 * w[3] + e4 * w[4] + e7 * w[5], e2 * w[3] + e5 * w[4] + e8 * w[5]);
    let fa = vec3f(e0 * w[0] + e3 * w[1] + e6 * w[2], e1 * w[0] + e4 * w[1] + e7 * w[2], e2 * w[0] + e5 * w[1] + e8 * w[2]) + cross(off, fl);
    XA[pio + col] += fa.x; XA[pio + 6 + col] += fa.y; XA[pio + 12 + col] += fa.z;
    XA[pio + 18 + col] += fl.x; XA[pio + 24 + col] += fl.y; XA[pio + 30 + col] += fl.z;
  }
}

fn cholesky6(io: i32) {
  for (var i = 0; i < 6; i++) {
    for (var j = 0; j <= i; j++) {
      var sum = XA[io + i * 6 + j];
      for (var k = 0; k < j; k++) { sum -= L0[i * 6 + k] * L0[j * 6 + k]; }
      if (i == j) { L0[i * 6 + j] = sqrt(max(sum, 1e-12)); } else { L0[i * 6 + j] = sum / L0[j * 6 + j]; }
    }
  }
}
// Solve (L0 L0^T) x = b into the root acceleration.
fn cholSolveToRootA(b: array<f32, 6>) {
  var y: array<f32, 6>; var x: array<f32, 6>;
  for (var i = 0; i < 6; i++) {
    var sum = b[i];
    for (var k = 0; k < i; k++) { sum -= L0[i * 6 + k] * y[k]; }
    y[i] = sum / L0[i * 6 + i];
  }
  for (var i = 5; i >= 0; i--) {
    var sum = y[i];
    for (var k = i + 1; k < 6; k++) { sum -= L0[k * 6 + i] * x[k]; }
    x[i] = sum / L0[i * 6 + i];
  }
  for (var k = 0; k < 6; k++) { X[eB + B_A + k] = x[k]; }
}

// Inverse-mass factorisation of the bare rigid bodies (no contacts, no joint impedance), for self-collision.
fn factorPure() {
  for (var k = 0; k < NB * 36; k++) { XA[eA + k] = XA[eA + NB * 36 + k]; }
  for (var i = NB - 1; i >= 1; i--) {
    let b = bodyOff(i); let p = i32(M[b]); let ax = mld3(b + 4);
    let io = eA + i * 36; let vo = eB + B_U + i * 6;
    var u: array<f32, 6>;
    for (var r = 0; r < 6; r++) { u[r] = XA[io + r * 6] * ax.x + XA[io + r * 6 + 1] * ax.y + XA[io + r * 6 + 2] * ax.z; X[vo + r] = u[r]; }
    let Di = ax.x * u[0] + ax.y * u[1] + ax.z * u[2] + M[specOff(i - 1) + 6];
    X[eB + B_D + i] = Di;
    let invD = 1.0 / Di;
    var tmp: array<f32, 36>;
    for (var r = 0; r < 6; r++) { for (var c = 0; c < 6; c++) { tmp[r * 6 + c] = XA[io + r * 6 + c] - u[r] * invD * u[c]; } }
    propagateInertia(i, p, &tmp);
  }
  cholesky6(eA);
}

// w = J M^-1 J^T for a unit equal-and-opposite impulse (+dir on bB, -dir on bA).
fn pairInvMass(bA: i32, lA: vec3f, bB: i32, lB: vec3f, dir: vec3f) -> f32 {
  for (var k = 0; k < NB * 6; k++) { X[eB + B_PA + k] = 0.0; }
  // addWorldForceToBody into pA instead of f_ext.
  {
    let fb = rotWT(bB, -dir); let f = eB + B_PA + bB * 6; let tq = cross(lB, fb);
    X[f] += tq.x; X[f + 1] += tq.y; X[f + 2] += tq.z; X[f + 3] += fb.x; X[f + 4] += fb.y; X[f + 5] += fb.z;
  }
  {
    let fb = rotWT(bA, dir); let f = eB + B_PA + bA * 6; let tq = cross(lA, fb);
    X[f] += tq.x; X[f + 1] += tq.y; X[f + 2] += tq.z; X[f + 3] += fb.x; X[f + 4] += fb.y; X[f + 5] += fb.z;
  }
  for (var i = NB - 1; i >= 1; i--) {
    let b = bodyOff(i); let p = i32(M[b]); let ax = mld3(b + 4); let off = mld3(b + 1);
    let vo = eB + B_PA + i * 6; let uo = eB + B_U + i * 6;
    let ui = -(ax.x * X[vo] + ax.y * X[vo + 1] + ax.z * X[vo + 2]);
    X[eB + B_UU + i] = ui;
    let uOverD = ui / X[eB + B_D + i];
    let paA = vec3f(X[vo] + X[uo] * uOverD, X[vo + 1] + X[uo + 1] * uOverD, X[vo + 2] + X[uo + 2] * uOverD);
    let paL = vec3f(X[vo + 3] + X[uo + 3] * uOverD, X[vo + 4] + X[uo + 4] * uOverD, X[vo + 5] + X[uo + 5] * uOverD);
    let fp = rotET(i, paL);
    let ta = rotET(i, paA) + cross(off, fp);
    let pv = eB + B_PA + p * 6;
    X[pv] += ta.x; X[pv + 1] += ta.y; X[pv + 2] += ta.z; X[pv + 3] += fp.x; X[pv + 4] += fp.y; X[pv + 5] += fp.z;
  }
  var rhs: array<f32, 6>;
  for (var k = 0; k < 6; k++) { rhs[k] = -X[eB + B_PA + k]; }
  cholSolveToRootA(rhs);
  for (var i = 1; i < NB; i++) {
    let b = bodyOff(i); let p = i32(M[b]); let ax = mld3(b + 4); let off = mld3(b + 1);
    let paw = ld3(eB + B_A + p * 6);
    let pal = ld3(eB + B_A + p * 6 + 3) + cross(paw, off);
    let apA = rotE(i, paw); let apL = rotE(i, pal);
    let uo = eB + B_U + i * 6;
    let qddj = (X[eB + B_UU + i] - (X[uo] * apA.x + X[uo + 1] * apA.y + X[uo + 2] * apA.z + X[uo + 3] * apL.x + X[uo + 4] * apL.y + X[uo + 5] * apL.z)) / X[eB + B_D + i];
    st3(eB + B_A + i * 6, apA + ax * qddj); st3(eB + B_A + i * 6 + 3, apL);
  }
  let aB = rotW(bB, ld3(eB + B_A + bB * 6 + 3) + cross(ld3(eB + B_A + bB * 6), lB));
  let aAw = rotW(bA, ld3(eB + B_A + bA * 6 + 3) + cross(ld3(eB + B_A + bA * 6), lA));
  return max(1e-6, dot(aB - aAw, dir));
}

fn closestSegSeg(p1: vec3f, q1: vec3f, p2: vec3f, q2: vec3f, cA: ptr<function, vec3f>, cB: ptr<function, vec3f>) {
  let d1 = q1 - p1; let d2 = q2 - p2; let r = p1 - p2;
  let a = dot(d1, d1); let e = dot(d2, d2); let f = dot(d2, r);
  let EPS = 1e-10;
  var s = 0.0; var t = 0.0;
  if (a <= EPS && e <= EPS) {
    s = 0.0; t = 0.0;
  } else if (a <= EPS) {
    s = 0.0; t = clamp(f / e, 0.0, 1.0);
  } else {
    let c = dot(d1, r);
    if (e <= EPS) {
      t = 0.0; s = clamp(-c / a, 0.0, 1.0);
    } else {
      let b = dot(d1, d2);
      let denom = a * e - b * b;
      if (denom > EPS) { s = clamp((b * f - c * e) / denom, 0.0, 1.0); } else { s = 0.0; }
      t = (b * s + f) / e;
      if (t < 0.0) { t = 0.0; s = clamp(-c / a, 0.0, 1.0); }
      else if (t > 1.0) { t = 1.0; s = clamp((b - c) / a, 0.0, 1.0); }
    }
  }
  *cA = p1 + d1 * s; *cB = p2 + d2 * t;
}

fn selfCollision(dt: f32) {
  for (var i = 0; i < NCAP; i++) {
    let c = mo + M_CAP + i * CAPS; let bi = i32(M[c]);
    let pb = ld3(eB + B_PW + bi * 3);
    st3(eB + B_CAPW + i * 6, pb + rotW(bi, mld3(c + 1)));
    st3(eB + B_CAPW + i * 6 + 3, pb + rotW(bi, mld3(c + 4)));
  }
  var factored = false;
  selfColSum = 0.0;
  for (var p = 0; p < NP; p++) {
    let po = mo + M_PAIR + p * PS;
    let iA = i32(M[po]); let iB = i32(M[po + 1]);
    let cAo = mo + M_CAP + iA * CAPS; let cBo = mo + M_CAP + iB * CAPS;
    let rA = M[cAo + 7]; let rB = M[cBo + 7];
    var cA: vec3f; var cB: vec3f;
    closestSegSeg(ld3(eB + B_CAPW + iA * 6), ld3(eB + B_CAPW + iA * 6 + 3), ld3(eB + B_CAPW + iB * 6), ld3(eB + B_CAPW + iB * 6 + 3), &cA, &cB);
    let dv = cB - cA;
    let clothT = M[po + 7];
    let rs = rA + rB + clothT - M[po + 9];
    let d2 = dot(dv, dv);
    if (d2 >= rs * rs) { continue; }
    if (!factored) { factorPure(); factored = true; }
    let d = sqrt(d2);
    var n: vec3f;
    if (d > 1e-8) { n = dv / d; } else { n = vec3f(X[eB + B_RW], X[eB + B_RW + 3], X[eB + B_RW + 6]); }
    let pen = rs - d;
    let pt = cA + n * (rA - 0.5 * min(pen, rA));
    let bA = i32(M[cAo]); let bB = i32(M[cBo]);
    let lA = rotWT(bA, pt - ld3(eB + B_PW + bA * 3));
    let vwA = rotW(bA, ld3(eB + B_V + bA * 6 + 3) + cross(ld3(eB + B_V + bA * 6), lA));
    let lB = rotWT(bB, pt - ld3(eB + B_PW + bB * 3));
    let vwB = rotW(bB, ld3(eB + B_V + bB * 6 + 3) + cross(ld3(eB + B_V + bB * 6), lB));
    let rv = vwB - vwA;
    let vn = dot(rv, n);
    let hs = M[po + 6]; let pK = M[po + 2]; let pKb = M[po + 3]; let pKC = M[po + 8];
    var fEl: f32; var kEff: f32;
    if (clothT > 0.0 && pen <= clothT) {
      fEl = pKC * pen; kEff = pKC;
    } else {
      let penFlesh = pen - clothT;
      let penBone = max(0.0, penFlesh - hs);
      fEl = pKC * clothT + pK * penFlesh + pKb * penBone * penBone;
      kEff = pK + 2.0 * pKb * penBone;
    }
    let wN = pairInvMass(bA, lA, bB, lB, n);
    let mEff = 1.0 / wN;
    let cCrit = 2.0 * sqrt(kEff * mEff);
    let cEff = max(M[po + 4] * min(1.0, pen / 0.004), 0.90 * cCrit);
    let fnNum = fEl - (cEff + dt * kEff) * vn;
    if (fnNum <= 0.0) { continue; }
    let fn_ = fnNum / (1.0 + (dt * cEff + dt * dt * kEff) * wN);
    let vt = rv - vn * n;
    let vtMag = length(vt);
    var ft = vec3f(0.0);
    if (vtMag > 1e-6) {
      let tdir = vt / vtMag;
      let wT = pairInvMass(bA, lA, bB, lB, tdir);
      let ftMag = min(M[po + 5] * fn_, vtMag / (dt * wT));
      ft = -ftMag * tdir;
    }
    let F = fn_ * n + ft;
    addWorldForce(bB, F, lB);
    addWorldForce(bA, -F, lA);
    selfColSum += fn_;
  }
}

fn pushCandidate(ci: i32, isObs: bool, pen: f32, n: vec3f, mu: f32, dt: f32) {
  let stk = select(S_CSTK, S_OSTK, isObs); let dfl = select(S_CDEF, S_ODEF, isObs);
  if (nAc >= ACCAP) { return; }
  let ct = mo + M_CT + ci * CS;
  let bi = i32(M[ct]);
  let nb = rotWT(bi, n);
  var effMu = mu; var handPadScale = 1.0;
  let isHand = bi == BD_HAND_L || bi == BD_HAND_R;
  if (isHand) {
    let palmDot = select(-nb.x, nb.x, bi == BD_HAND_L);
    if (palmDot < 0.25) {
      let dorsalFrac = min(1.0, (0.25 - palmDot) / 0.85);
      effMu = mu * (1.0 - 0.72 * dorsalFrac);
      handPadScale = 1.0 - 0.55 * dorsalFrac;
    }
  }
  let radius = M[ct + 4];
  let ls = mld3(ct + 1) - radius * nb;
  let w = ld3(eB + B_V + bi * 6);
  let vb = ld3(eB + B_V + bi * 6 + 3) + cross(w, ls);
  let vw = rotW(bi, vb);
  let cw = rotW(bi, cross(w, vb));
  let vn = dot(vw, n); let convN = dot(cw, n);
  let penC = min(pen, 0.08);
  let hsC = M[ct + 7];
  let penBone = max(0.0, penC - hsC);
  let fEl = (M[ct + 5] * penC + M[ct + 6] * penBone * penBone) * handPadScale;
  let kEff = (M[ct + 5] + 2.0 * M[ct + 6] * penBone) * handPadScale;
  let cnEff = M[ct + 8] * min(1.0, penC / 0.004) * handPadScale;
  let mn = dt * cnEff + dt * dt * kEff;
  let fnRhs = fEl - (cnEff + dt * kEff) * vn - mn * convN;
  if (fnRhs <= 0.0) { S[eS + stk + ci] = 0.0; return; }
  if (isHand) { handContactSum += fnRhs; }
  var s = vec3f(0.0);
  if (S[eS + stk + ci] != 0.0) {
    s = vec3f(S[eS + dfl + ci * 3], S[eS + dfl + ci * 3 + 1], S[eS + dfl + ci * 3 + 2]);
    s -= dot(s, n) * n;
  } else {
    S[eS + stk + ci] = 1.0;
    S[eS + dfl + ci * 3] = 0.0; S[eS + dfl + ci * 3 + 1] = 0.0; S[eS + dfl + ci * 3 + 2] = 0.0;
  }
  let k = nAc; nAc++;
  X[af(AF_BODY, k)] = f32(bi); X[af(AF_CT, k)] = f32(ci); X[af(AF_OBS, k)] = select(0.0, 1.0, isObs);
  X[af(AF_MODE, k)] = 1.0; X[af(AF_SLIM, k)] = effMu * fnRhs; X[af(AF_SDEN, k)] = 0.0;
  X[af(AF_L, k)] = ls.x; X[af(AF_L + 1, k)] = ls.y; X[af(AF_L + 2, k)] = ls.z;
  X[af(AF_N, k)] = n.x; X[af(AF_N + 1, k)] = n.y; X[af(AF_N + 2, k)] = n.z;
  X[af(AF_NB, k)] = nb.x; X[af(AF_NB + 1, k)] = nb.y; X[af(AF_NB + 2, k)] = nb.z;
  X[af(AF_VW, k)] = vw.x; X[af(AF_VW + 1, k)] = vw.y; X[af(AF_VW + 2, k)] = vw.z;
  X[af(AF_CW, k)] = cw.x; X[af(AF_CW + 1, k)] = cw.y; X[af(AF_CW + 2, k)] = cw.z;
  X[af(AF_DEFL, k)] = s.x; X[af(AF_DEFL + 1, k)] = s.y; X[af(AF_DEFL + 2, k)] = s.z;
  X[af(AF_FNRHS, k)] = fnRhs; X[af(AF_MN, k)] = mn;
  X[af(AF_KT, k)] = M[ct + 9]; X[af(AF_CTD, k)] = M[ct + 10]; X[af(AF_MU, k)] = effMu; X[af(AF_FNPOST, k)] = fnRhs;
}

fn afv(field: i32, k: i32) -> vec3f { return vec3f(X[af(field, k)], X[af(field + 1, k)], X[af(field + 2, k)]); }

fn collectContacts(dt: f32) {
  nAc = 0; handContactSum = 0.0;
  let sx = C[eC + C_SLOPE]; let sz = C[eC + C_SLOPE + 1];
  let gn = normalize(vec3f(-sx, 1.0, -sz));
  let gmu = C[eC + C_MU];
  let hasRail = C[eC + C_RAIL] > 0.5;
  let railP = vec3f(C[eC + C_RAILP], C[eC + C_RAILP + 1], C[eC + C_RAILP + 2]);
  let railN = vec2f(C[eC + C_RAILN], C[eC + C_RAILN + 1]);
  for (var ci = 0; ci < NC; ci++) {
    let ct = mo + M_CT + ci * CS;
    let bi = i32(M[ct]);
    let wp = ld3(eB + B_PW + bi * 3) + rotW(bi, mld3(ct + 1));
    let radius = M[ct + 4];
    let pen = radius + gn.y * ((sx * wp.x + sz * wp.z) - wp.y);
    if (pen > 0.0) { pushCandidate(ci, false, pen, gn, gmu, dt); } else { S[eS + S_CSTK + ci] = 0.0; }
    var hit = false;
    if (hasRail) {
      let along = (wp.x - railP.x) * railN.x + (wp.z - railP.z) * railN.y;
      let dy = wp.y - railP.y;
      let d = length(vec2f(along, dy));
      let rpen = radius + C[eC + C_RAILR] - d;
      if (rpen > 0.0 && d >= 1e-6) {
        hit = true;
        pushCandidate(ci, true, rpen, vec3f(along / d * railN.x, dy / d, along / d * railN.y), C[eC + C_RAILMU], dt);
      }
    }
    if (!hit) { S[eS + S_OSTK + ci] = 0.0; }
  }
}

fn passAdd(j: i32, rhs: f32, imp: f32) { X[jr(JR_PASSR, j)] += rhs; X[jr(JR_PASSI, j)] += imp; }

fn passSpinePitch(j: i32, q0: f32, kDisc: f32, qAllLo: f32, qFlexHi: f32, isNeck: bool, ps: f32, dt: f32) {
  let qS = S[eS + S_Q + j]; let qdS = S[eS + S_QD + j];
  let kD = ps * kDisc;
  passAdd(j, -kD * (qS - q0) - dt * kD * qdS, dt * dt * kD);
  let allGain = select(1.40, 0.45, isNeck); let tlGain = select(1.00, 0.45, isNeck);
  let sAll = -8.5 * (qS - qAllLo);
  let eAll = ps * allGain * softExpVal(sAll); let kAll = ps * allGain * 8.5 * softExpDeriv(sAll);
  passAdd(j, eAll - dt * kAll * qdS, dt * dt * kAll);
  let sTl = 6.0 * (qS - qFlexHi);
  let eTl = ps * tlGain * softExpVal(sTl); let kTl = ps * tlGain * 6.0 * softExpDeriv(sTl);
  passAdd(j, -(eTl + dt * kTl * qdS), dt * dt * kTl);
}
fn passDisc(j: i32, kDisc: f32, ps: f32, dt: f32) {
  let kD = ps * kDisc;
  passAdd(j, -kD * S[eS + S_Q + j] - dt * kD * S[eS + S_QD + j], dt * dt * kD);
}
fn passLeg(jH: i32, ps: f32, dt: f32) {
  let jHR = jH + 1; let jK = jH + 3; let jA = jH + 4; let jT = jH + 6;
  let qH = S[eS + S_Q + jH]; let qHR = S[eS + S_Q + jHR]; let qK = S[eS + S_Q + jK]; let qA = S[eS + S_Q + jA]; let qT = S[eS + S_Q + jT];
  let qdH = S[eS + S_QD + jH]; let qdHR = S[eS + S_QD + jHR]; let qdK = S[eS + S_QD + jK]; let qdA = S[eS + S_QD + jA]; let qdT = S[eS + S_QD + jT];
  let qLumP = S[eS + S_Q + J_LUMBAR_PITCH]; let qdLumP = S[eS + S_QD + J_LUMBAR_PITCH];
  let dd = dt * dt;
  let sHam = 5.1 * (qH - 0.538) - 3.9 * qK;
  let eHam = ps * 0.65 * softExpVal(sHam); let kHam = ps * 0.65 * softExpDeriv(sHam);
  let tHam = eHam + dt * kHam * (5.1 * qdH - 3.9 * qdK);
  passAdd(jH, -tHam, dd * kHam * 5.1); passAdd(jK, tHam * (3.9 / 5.1), dd * kHam * (3.9 * 3.9 / 5.1));
  let sRF = -3.1 * (qH + 0.426) + 1.9 * (qK - 0.65);
  let eRF = ps * 0.55 * softExpVal(sRF); let kRF = ps * 0.55 * softExpDeriv(sRF);
  let tRF = eRF + dt * kRF * (-3.1 * qdH + 1.9 * qdK);
  passAdd(jH, tRF, dd * kRF * 3.1); passAdd(jK, -tRF * (1.9 / 3.1), dd * kRF * (1.9 * 1.9 / 3.1));
  let sGas = 4.5 * (qA - 0.14) - 2.2 * qK;
  let eGas = ps * 0.60 * softExpVal(sGas); let kGas = ps * 0.60 * softExpDeriv(sGas);
  let tGas = eGas + dt * kGas * (4.5 * qdA - 2.2 * qdK);
  passAdd(jA, -tGas, dd * kGas * 4.5); passAdd(jK, tGas * (2.2 / 4.5), dd * kGas * (2.2 * 2.2 / 4.5));
  let sWind = 3.5 * (qT - 0.24) + 2.2 * (qA - 0.24);
  let eWind = ps * 0.28 * softExpVal(sWind); let kWind = ps * 0.28 * softExpDeriv(sWind);
  let tWind = eWind + dt * kWind * (3.5 * qdT + 2.2 * qdA);
  passAdd(jT, -tWind, dd * kWind * 3.5); passAdd(jA, -tWind * (2.2 / 3.5), dd * kWind * (2.2 * 2.2 / 3.5));
  let sAch = 4.2 * (qA - 0.34);
  let eAch = ps * 0.45 * softExpVal(sAch); let kAch = ps * 0.45 * 4.2 * softExpDeriv(sAch);
  passAdd(jA, -(eAch + dt * kAch * qdA), dd * kAch);
  let sPs = -3.8 * (qLumP + 0.04) - 2.4 * (qH + 0.10);
  let ePs = ps * 0.50 * softExpVal(sPs); let kPs = ps * 0.50 * softExpDeriv(sPs);
  let tPs = ePs + dt * kPs * (-3.8 * qdLumP - 2.4 * qdH);
  passAdd(J_LUMBAR_PITCH, tPs, dd * kPs * 3.8); passAdd(jH, tPs * (2.4 / 3.8), dd * kPs * (2.4 * 2.4 / 3.8));
  let sHF = -5.1 * (qH + 0.24);
  let eHF = ps * 0.65 * softExpVal(sHF); let kHF = ps * 0.65 * 5.1 * softExpDeriv(sHF);
  passAdd(jH, eHF - dt * kHF * qdH, dd * kHF);
  let sITB = -6.0 * (qHR + 0.18);
  let eITB = ps * 0.55 * softExpVal(sITB); let kITB = ps * 0.55 * 6.0 * softExpDeriv(sITB);
  passAdd(jHR, eITB - dt * kITB * qdHR, dd * kITB);
  let sKE = 3.5 * (qK - 1.92);
  let eKE = ps * 0.45 * softExpVal(sKE); let kKE = ps * 0.45 * 3.5 * softExpDeriv(sKE);
  passAdd(jK, -(eKE + dt * kKE * qdK), dd * kKE);
}

fn muscles(dt: f32) {
  let musScale = M[mo + M_HEAD + 7]; let ligScale = M[mo + M_HEAD + 8];
  let passive = C[eC + C_PASSIVE] > 0.5; let recovering = C[eC + C_RECOV] > 0.5;
  for (var j = 0; j < NJ; j++) { X[jr(JR_PASSR, j)] = 0.0; X[jr(JR_PASSI, j)] = 0.0; }
  let ps = ligScale;
  passSpinePitch(0, 0.04, 12.0, -0.08, 0.46, false, ps, dt);
  passSpinePitch(3, 0.04, 10.0, -0.02, 0.36, false, ps, dt);
  passSpinePitch(6, 0.00, 5.5, -0.26, 0.36, true, ps, dt);
  passDisc(1, 6.0, ps, dt); passDisc(4, 5.0, ps, dt); passDisc(7, 4.0, ps, dt);
  passDisc(2, 4.5, ps, dt); passDisc(5, 4.0, ps, dt); passDisc(8, 2.5, ps, dt);
  passLeg(J_HIP_L_PITCH, ps, dt);
  passLeg(J_HIP_R_PITCH, ps, dt);
  let coreBrace = select(clamp(C[eC + C_BRACE], 0.0, 1.0), 0.0, passive);
  for (var j = 0; j < NJ; j++) {
    let sp = specOff(j);
    let qj = S[eS + S_Q + j]; let qdj = S[eS + S_QD + j];
    let kdPass = max(0.18, M[sp + 3] * 0.06 * ligScale);
    passAdd(j, -kdPass * qdj, dt * kdPass);
    let basePos = M[sp + 4] * musScale; let baseNeg = M[sp + 5] * musScale;
    let flPos = forceLen(qj, M[sp + 10], M[sp + 11]);
    var flNeg = forceLen(qj, M[sp + 12], M[sp + 13]);
    if (j == J_ANKLE_L_PITCH) { flNeg *= (1.0 - 0.25 * min(1.0, S[eS + S_Q + J_KNEE_L] / 1.57)); }
    else if (j == J_ANKLE_R_PITCH) { flNeg *= (1.0 - 0.25 * min(1.0, S[eS + S_Q + J_KNEE_R] / 1.57)); }
    let maxPosIso = basePos * flPos; let maxNegIso = baseNeg * flNeg;
    let aRise = M[sp + 16]; let aDecay = M[sp + 17];
    var actP = S[eS + S_ACTP + j]; var actN = S[eS + S_ACTN + j];
    if (!passive) {
      let gainScale = M[sp + 18] * musScale;
      let isCorePitch = j == J_LUMBAR_PITCH || j == J_THORAX_PITCH;
      let isCoreLat = j <= J_THORAX_YAW && !isCorePitch;
      let isNeck = j >= J_NECK_PITCH && j <= J_NECK_YAW;
      let isElbow = j == J_ELBOW_L || j == J_ELBOW_R;
      let isShld = (j >= 25 && j <= 27) || (j >= 34 && j <= 36);
      let armLoaded = recovering || handContactSum > 6.0;
      var armKp = 1.0; var armKd = 1.0;
      if (!armLoaded) {
        if (isElbow) { armKp = 0.28; armKd = 0.16; } else if (isShld) { armKp = 0.52; armKd = 0.36; }
      }
      var coreKpAdd = 0.0; var coreKdAdd = 0.0;
      if (isCorePitch) { coreKpAdd = 1.35 * coreBrace; coreKdAdd = 1.15 * coreBrace; }
      else if (isCoreLat) { coreKpAdd = select(0.35, 1.15, recovering) * coreBrace; coreKdAdd = select(0.30, 0.95, recovering) * coreBrace; }
      else if (isNeck) { coreKpAdd = 0.55 * coreBrace; coreKdAdd = 0.55 * coreBrace; }
      let kpJ = M[sp + 2] * gainScale * (1.0 + coreKpAdd) * armKp;
      let kdJ = M[sp + 3] * gainScale * (1.0 + coreKdAdd) * armKd;
      let qDes = clamp(C[eC + C_TQ + j], M[sp] - 0.60, M[sp + 1] + 0.60);
      let tRhs = kpJ * (qDes - qj - dt * qdj) - kdJ * qdj;
      let capPos = maxPosIso * hillFV(qdj / M[sp + 8]);
      let capNeg = maxNegIso * hillFV(-qdj / M[sp + 9]);
      var ePos = 0.0; var eNeg = 0.0;
      if (tRhs > 0.0) { ePos = min(1.0, tRhs / max(1.0, maxPosIso)); }
      if (tRhs < 0.0) { eNeg = min(1.0, -tRhs / max(1.0, maxNegIso)); }
      actP += (ePos - actP) * select(aDecay, aRise, ePos > actP);
      actN += (eNeg - actN) * select(aDecay, aRise, eNeg > actN);
      var srs = M[sp + 15];
      if (isCorePitch || (isCoreLat && recovering)) { srs += 0.50 * coreBrace; } else if (isCoreLat) { srs += 0.18 * coreBrace; }
      let hi = min(capPos, (actP + srs) * capPos);
      let lo = -min(capNeg, (actN + srs) * capNeg);
      X[jr(JR_TRHS, j)] = tRhs; X[jr(JR_IMPM, j)] = dt * kdJ + dt * dt * kpJ; X[jr(JR_HIM, j)] = hi; X[jr(JR_LOM, j)] = lo;
      var sat = 0.0;
      if (tRhs >= hi) { sat = 1.0; } else if (tRhs <= lo) { sat = -1.0; }
      X[jr(JR_SAT, j)] = sat;
    } else {
      actP += (0.0 - actP) * aDecay; actN += (0.0 - actN) * aDecay;
      X[jr(JR_TRHS, j)] = 0.0; X[jr(JR_IMPM, j)] = 0.0; X[jr(JR_HIM, j)] = 0.0; X[jr(JR_LOM, j)] = 0.0; X[jr(JR_SAT, j)] = 0.0;
    }
    S[eS + S_ACTP + j] = actP; S[eS + S_ACTN + j] = actN;

    let qPred = qj + dt * qdj;
    let k0 = M[sp + 14] * ligScale;
    let c0 = sqrt(k0 * max(0.02, M[sp + 6] + 0.04)) * 1.1;
    let qmin = M[sp]; let qmax = M[sp + 1];
    var rr = 0.0; var ri = 0.0; var rsg = 0.0;
    if (qj < qmin || qPred < qmin) {
      let penL = max(0.0, qmin - qj);
      let kE = k0 * (1.0 + 2.0 * penL / 0.05);
      let tauEl = k0 * penL * (1.0 + penL / 0.05);
      let tRom = tauEl + kE * max(0.0, qmin - qPred - penL) - kE * dt * qdj - c0 * qdj;
      if (tRom > 0.0) { rr = tRom; ri = dt * c0 + dt * dt * kE; rsg = 1.0; }
    } else if (qj > qmax || qPred > qmax) {
      let penH = max(0.0, qj - qmax);
      let kE = k0 * (1.0 + 2.0 * penH / 0.05);
      let tauEl = k0 * penH * (1.0 + penH / 0.05);
      let tRom = -tauEl - kE * max(0.0, qPred - qmax - penH) - kE * dt * qdj - c0 * qdj;
      if (tRom < 0.0) { rr = tRom; ri = dt * c0 + dt * dt * kE; rsg = -1.0; }
    }
    X[jr(JR_ROMR, j)] = rr; X[jr(JR_ROMI, j)] = ri; X[jr(JR_ROMS, j)] = rsg;
  }
}

fn addContactImpedance(io: i32, l: vec3f, nb: vec3f, mn: f32, mt: f32) {
  let dm = mn - mt;
  let M00 = mt + dm * nb.x * nb.x; let M01 = dm * nb.x * nb.y; let M02 = dm * nb.x * nb.z;
  let M11 = mt + dm * nb.y * nb.y; let M12 = dm * nb.y * nb.z; let M22 = mt + dm * nb.z * nb.z;
  let L00 = l.y * M02 - l.z * M01; let L10 = l.z * M00 - l.x * M02; let L20 = l.x * M01 - l.y * M00;
  let L01 = l.y * M12 - l.z * M11; let L11 = l.z * M01 - l.x * M12; let L21 = l.x * M11 - l.y * M01;
  let L02 = l.y * M22 - l.z * M12; let L12 = l.z * M02 - l.x * M22; let L22 = l.x * M12 - l.y * M02;
  let A00 = -L01 * l.z + L02 * l.y; let A01 = L00 * l.z - L02 * l.x; let A02 = -L00 * l.y + L01 * l.x;
  let A11 = L10 * l.z - L12 * l.x; let A12 = -L10 * l.y + L11 * l.x; let A22 = -L20 * l.y + L21 * l.x;
  XA[io] += A00; XA[io + 1] += A01; XA[io + 2] += A02;
  XA[io + 6] += A01; XA[io + 7] += A11; XA[io + 8] += A12;
  XA[io + 12] += A02; XA[io + 13] += A12; XA[io + 14] += A22;
  XA[io + 3] += L00; XA[io + 4] += L01; XA[io + 5] += L02;
  XA[io + 9] += L10; XA[io + 10] += L11; XA[io + 11] += L12;
  XA[io + 15] += L20; XA[io + 16] += L21; XA[io + 17] += L22;
  XA[io + 18] += L00; XA[io + 19] += L10; XA[io + 20] += L20;
  XA[io + 24] += L01; XA[io + 25] += L11; XA[io + 26] += L21;
  XA[io + 30] += L02; XA[io + 31] += L12; XA[io + 32] += L22;
  XA[io + 21] += M00; XA[io + 22] += M01; XA[io + 23] += M02;
  XA[io + 27] += M01; XA[io + 28] += M11; XA[io + 29] += M12;
  XA[io + 33] += M02; XA[io + 34] += M12; XA[io + 35] += M22;
}

// World-frame acceleration of an active contact point from the solved body accelerations.
fn contactAccel(k: i32) -> vec3f {
  let bi = i32(X[af(AF_BODY, k)]);
  let ls = afv(AF_L, k);
  return rotW(bi, ld3(eB + B_A + bi * 6 + 3) + cross(ld3(eB + B_A + bi * 6), ls));
}

fn solve(dt: f32) {
  let passive = C[eC + C_PASSIVE] > 0.5;
  let maxIter = i32(params.maxIter);
  for (var iter = 0; iter < maxIter; iter++) {
    for (var k = 0; k < NB * 36; k++) { XA[eA + k] = XA[eA + NB * 36 + k]; }
    for (var k = 0; k < NB * 6; k++) { X[eB + B_PA + k] = X[eB + B_PAB + k]; }
    for (var k = 0; k < nAc; k++) {
      let mode = X[af(AF_MODE, k)];
      if (mode == 0.0) { continue; }
      let bi = i32(X[af(AF_BODY, k)]);
      let n = afv(AF_N, k); let vw = afv(AF_VW, k); let cw = afv(AF_CW, k); let defl = afv(AF_DEFL, k);
      let vn = dot(vw, n); let vt = vw - vn * n;
      let cn = dot(cw, n); let ctv = cw - cn * n;
      var ft: vec3f; var mt: f32;
      if (mode == 1.0) {
        let kt = X[af(AF_KT, k)]; let ctD = X[af(AF_CTD, k)];
        mt = dt * ctD + dt * dt * kt;
        ft = -kt * (defl + dt * vt) - ctD * vt - mt * ctv;
      } else {
        let maxFt = max(0.0, X[af(AF_SLIM, k)]);
        let vtMag = length(vt);
        let sden = X[af(AF_SDEN, k)];
        let denom = max(max(sden, vtMag), 0.04);
        if (vtMag > 1e-4 || sden > 0.0) {
          let cSlide = maxFt / denom;
          mt = dt * cSlide;
          ft = -cSlide * vt - mt * ctv;
        } else {
          let sMag = length(defl);
          mt = dt * X[af(AF_CTD, k)];
          if (sMag > 1e-8) { ft = (-maxFt / sMag) * defl - mt * ctv; } else { ft = -X[af(AF_CTD, k)] * vt; }
        }
      }
      X[af(AF_FT, k)] = ft.x; X[af(AF_FT + 1, k)] = ft.y; X[af(AF_FT + 2, k)] = ft.z; X[af(AF_MT, k)] = mt;
      let fw = X[af(AF_FNRHS, k)] * n + ft;
      let fb = rotWT(bi, fw);
      let ls = afv(AF_L, k);
      let tq = cross(ls, fb);
      let fo = eB + B_PA + bi * 6;
      X[fo] -= tq.x; X[fo + 1] -= tq.y; X[fo + 2] -= tq.z; X[fo + 3] -= fb.x; X[fo + 4] -= fb.y; X[fo + 5] -= fb.z;
      addContactImpedance(eA + bi * 36, ls, afv(AF_NB, k), X[af(AF_MN, k)], mt);
    }

    for (var i = NB - 1; i >= 1; i--) {
      let b = bodyOff(i); let p = i32(M[b]); let ax = mld3(b + 4); let off = mld3(b + 1);
      let j = i - 1;
      let io = eA + i * 36; let vo = eB + B_PA + i * 6; let uo = eB + B_U + i * 6; let cbo = eB + B_CB + i * 6;
      var u: array<f32, 6>;
      for (var r = 0; r < 6; r++) { u[r] = XA[io + r * 6] * ax.x + XA[io + r * 6 + 1] * ax.y + XA[io + r * 6 + 2] * ax.z; X[uo + r] = u[r]; }
      let sJ = X[jr(JR_SAT, j)];
      var motTau = X[jr(JR_TRHS, j)]; var motImp = X[jr(JR_IMPM, j)];
      if (sJ > 0.0) { motTau = X[jr(JR_HIM, j)]; motImp = 0.0; } else if (sJ < 0.0) { motTau = X[jr(JR_LOM, j)]; motImp = 0.0; }
      let Di = ax.x * u[0] + ax.y * u[1] + ax.z * u[2] + M[specOff(j) + 6] + motImp + X[jr(JR_PASSI, j)] + X[jr(JR_ROMI, j)];
      X[eB + B_D + i] = Di;
      let invD = 1.0 / Di;
      let ui = (motTau + X[jr(JR_PASSR, j)] + X[jr(JR_ROMR, j)]) - (ax.x * X[vo] + ax.y * X[vo + 1] + ax.z * X[vo + 2]);
      X[eB + B_UU + i] = ui;
      var tmp: array<f32, 36>;
      for (var r = 0; r < 6; r++) { for (var c = 0; c < 6; c++) { tmp[r * 6 + c] = XA[io + r * 6 + c] - u[r] * invD * u[c]; } }
      let uOverD = ui * invD;
      var pa: array<f32, 6>;
      for (var r = 0; r < 6; r++) {
        var s = X[vo + r] + u[r] * uOverD;
        for (var c = 0; c < 6; c++) { s += tmp[r * 6 + c] * X[cbo + c]; }
        pa[r] = s;
      }
      let fp = rotET(i, vec3f(pa[3], pa[4], pa[5]));
      let ta = rotET(i, vec3f(pa[0], pa[1], pa[2])) + cross(off, fp);
      let pv = eB + B_PA + p * 6;
      X[pv] += ta.x; X[pv + 1] += ta.y; X[pv + 2] += ta.z; X[pv + 3] += fp.x; X[pv + 4] += fp.y; X[pv + 5] += fp.z;
      propagateInertia(i, p, &tmp);
    }

    cholesky6(eA);
    var rhs: array<f32, 6>;
    for (var k = 0; k < 6; k++) { rhs[k] = -X[eB + B_PA + k]; }
    cholSolveToRootA(rhs);

    for (var i = 1; i < NB; i++) {
      let b = bodyOff(i); let p = i32(M[b]); let ax = mld3(b + 4); let off = mld3(b + 1);
      let paw = ld3(eB + B_A + p * 6);
      let pal = ld3(eB + B_A + p * 6 + 3) + cross(paw, off);
      let apA = rotE(i, paw) + ld3(eB + B_CB + i * 6);
      let apL = rotE(i, pal) + ld3(eB + B_CB + i * 6 + 3);
      let uo = eB + B_U + i * 6;
      let qddj = (X[eB + B_UU + i] - (X[uo] * apA.x + X[uo + 1] * apA.y + X[uo + 2] * apA.z + X[uo + 3] * apL.x + X[uo + 4] * apL.y + X[uo + 5] * apL.z)) / X[eB + B_D + i];
      X[jr(JR_QDD, i - 1)] = qddj;
      st3(eB + B_A + i * 6, apA + ax * qddj); st3(eB + B_A + i * 6 + 3, apL);
    }

    if (iter == maxIter - 1) { break; }
    var changed = false;
    for (var k = 0; k < nAc; k++) {
      let mode = X[af(AF_MODE, k)];
      if (mode == 0.0) { continue; }
      let aw = contactAccel(k);
      let n = afv(AF_N, k);
      let an = dot(aw, n);
      let fnPost = X[af(AF_FNRHS, k)] - X[af(AF_MN, k)] * an;
      X[af(AF_FNPOST, k)] = fnPost;
      if (fnPost < -1e-3) { X[af(AF_MODE, k)] = 0.0; changed = true; continue; }
      let at = aw - an * n;
      let ftP = afv(AF_FT, k) - X[af(AF_MT, k)] * at;
      let ftMag = length(ftP);
      let coneLim = X[af(AF_MU, k)] * max(0.0, fnPost);
      let vp = afv(AF_VW, k) + dt * (aw + afv(AF_CW, k));
      let vtPostMag = length(vp - dot(vp, n) * n);
      if (mode == 1.0) {
        if (ftMag > coneLim + 1e-2) {
          X[af(AF_MODE, k)] = 2.0; X[af(AF_SLIM, k)] = coneLim; X[af(AF_SDEN, k)] = max(vtPostMag, 0.04);
          changed = true;
        }
      } else {
        let nextDenom = max(vtPostMag, 0.04);
        let slim = X[af(AF_SLIM, k)]; let sden = X[af(AF_SDEN, k)];
        if (ftMag > coneLim + 0.05 || abs(slim - coneLim) > max(0.25, 0.01 * coneLim) || abs(sden - nextDenom) > 0.02 * nextDenom) {
          if (iter >= 5) { X[af(AF_SLIM, k)] = min(coneLim, 0.5 * (slim + coneLim)); X[af(AF_SDEN, k)] = max(sden, nextDenom); }
          else { X[af(AF_SLIM, k)] = coneLim; X[af(AF_SDEN, k)] = nextDenom; }
          changed = true;
        }
      }
    }
    if (!passive) {
      for (var j = 0; j < NJ; j++) {
        let tPost = X[jr(JR_TRHS, j)] - X[jr(JR_IMPM, j)] * X[jr(JR_QDD, j)];
        let sJ = X[jr(JR_SAT, j)];
        if (sJ == 0.0) {
          if (tPost > X[jr(JR_HIM, j)] + 1e-4) { X[jr(JR_SAT, j)] = 1.0; changed = true; }
          else if (tPost < X[jr(JR_LOM, j)] - 1e-4) { X[jr(JR_SAT, j)] = -1.0; changed = true; }
        } else if (sJ == 1.0) {
          if (tPost < X[jr(JR_HIM, j)] - 1e-3) { X[jr(JR_SAT, j)] = 0.0; changed = true; }
        } else {
          if (tPost > X[jr(JR_LOM, j)] + 1e-3) { X[jr(JR_SAT, j)] = 0.0; changed = true; }
        }
      }
    }
    for (var j = 0; j < NJ; j++) {
      let rs = X[jr(JR_ROMS, j)];
      if (rs == 0.0) { continue; }
      let tRomP = X[jr(JR_ROMR, j)] - X[jr(JR_ROMI, j)] * X[jr(JR_QDD, j)];
      if (tRomP * rs < -1e-3) { X[jr(JR_ROMR, j)] = 0.0; X[jr(JR_ROMI, j)] = 0.0; X[jr(JR_ROMS, j)] = 0.0; changed = true; }
    }
    if (!changed) { break; }
  }
}

fn finishSubstep(dt: f32) {
  let passive = C[eC + C_PASSIVE] > 0.5;
  for (var j = 0; j < NJ; j++) {
    var tAct = 0.0;
    if (!passive) {
      let sJ = X[jr(JR_SAT, j)];
      if (sJ == 1.0) { tAct = X[jr(JR_HIM, j)]; } else if (sJ == -1.0) { tAct = X[jr(JR_LOM, j)]; }
      else { tAct = X[jr(JR_TRHS, j)] - X[jr(JR_IMPM, j)] * X[jr(JR_QDD, j)]; }
    }
    X[jr(JR_TAU, j)] = tAct;
  }
  footFL = 0.0; footFR = 0.0; heelFL = 0.0; heelFR = 0.0; foreFL = 0.0; foreFR = 0.0; palmFL = 0.0; palmFR = 0.0; nonFootF = 0.0;
  for (var k = 0; k < nAc; k++) {
    let mode = X[af(AF_MODE, k)];
    let ci = i32(X[af(AF_CT, k)]); let isObs = X[af(AF_OBS, k)] != 0.0;
    let stk = select(S_CSTK, S_OSTK, isObs); let dfl = select(S_CDEF, S_ODEF, isObs);
    if (mode == 0.0) { S[eS + stk + ci] = 0.0; continue; }
    let ct = mo + M_CT + ci * CS;
    let aw = contactAccel(k);
    let n = afv(AF_N, k);
    let an = dot(aw, n);
    let fnPos = max(0.0, X[af(AF_FNRHS, k)] - X[af(AF_MN, k)] * an);
    let vp = afv(AF_VW, k) + dt * (aw + afv(AF_CW, k));
    var s = afv(AF_DEFL, k) + dt * (vp - dot(vp, n) * n);
    s -= dot(s, n) * n;
    let maxS = (X[af(AF_MU, k)] * fnPos) / max(1.0, X[af(AF_KT, k)]);
    let sMag = length(s);
    if (sMag > maxS && sMag > 1e-12) { s *= maxS / sMag; }
    S[eS + dfl + ci * 3] = s.x; S[eS + dfl + ci * 3 + 1] = s.y; S[eS + dfl + ci * 3 + 2] = s.z;
    if (M[ct + 11] > 0.5 && !isObs) {
      let left = M[ct + 15] > 0.0;
      if (left) { footFL += fnPos; } else { footFR += fnPos; }
      if (M[ct + 12] > 0.5) { if (left) { heelFL += fnPos; } else { heelFR += fnPos; } }
      else { if (left) { foreFL += fnPos; } else { foreFR += fnPos; } }
    } else {
      nonFootF += fnPos;
      if (M[ct + 14] > 0.5) { if (M[ct + 15] > 0.0) { palmFL += fnPos; } else { palmFR += fnPos; } }
    }
  }

  // Root: world-frame velocity and midpoint exponential-map orientation update.
  let w0 = vec3f(S[eS + S_V0], S[eS + S_V0 + 1], S[eS + S_V0 + 2]);
  let vb0 = vec3f(S[eS + S_V0 + 3], S[eS + S_V0 + 4], S[eS + S_V0 + 5]);
  var al: array<f32, 6>;
  for (var k = 0; k < 6; k++) {
    al[k] = X[eB + B_A + k];
    if (abs(al[k]) > 2500.0) { clampCount += 1.0; al[k] = clamp(al[k], -2500.0, 2500.0); }
  }
  let vw0 = rotW(0, vb0);
  let awRoot = rotW(0, vec3f(al[3], al[4], al[5]) + cross(w0, vb0));
  var vw1 = vw0 + awRoot * dt;
  let vLin = length(vw1);
  if (vLin > 30.0) { clampCount += 1.0; vw1 *= 30.0 / vLin; }
  let np = vec3f(S[eS + S_POS], S[eS + S_POS + 1], S[eS + S_POS + 2]) + 0.5 * (vw0 + vw1) * dt;
  S[eS + S_POS] = np.x; S[eS + S_POS + 1] = np.y; S[eS + S_POS + 2] = np.z;
  var w1 = w0 + vec3f(al[0], al[1], al[2]) * dt;
  let wSpd = length(w1);
  if (wSpd > 40.0) { clampCount += 1.0; w1 *= 40.0 / wSpd; }
  let wm = 0.5 * (w0 + w1);
  let wmMag = length(wm);
  let halfAng = 0.5 * wmMag * dt;
  let dqw = cos(halfAng);
  var dqS = 0.5 * dt;
  if (wmMag > 1e-10) { dqS = sin(halfAng) / wmMag; }
  let dq = wm * dqS;
  let qx = S[eS + S_QUAT]; let qy = S[eS + S_QUAT + 1]; let qz = S[eS + S_QUAT + 2]; let qw = S[eS + S_QUAT + 3];
  var nq = vec4f(
    qw * dq.x + qx * dqw + qy * dq.z - qz * dq.y,
    qw * dq.y - qx * dq.z + qy * dqw + qz * dq.x,
    qw * dq.z + qx * dq.y - qy * dq.x + qz * dqw,
    qw * dqw - qx * dq.x - qy * dq.y - qz * dq.z);
  let qn = length(nq);
  if (qn > 0.0) { nq /= qn; }
  S[eS + S_QUAT] = nq.x; S[eS + S_QUAT + 1] = nq.y; S[eS + S_QUAT + 2] = nq.z; S[eS + S_QUAT + 3] = nq.w;
  quatToRoot();
  let vbN = rotWT(0, vw1);
  S[eS + S_V0] = w1.x; S[eS + S_V0 + 1] = w1.y; S[eS + S_V0 + 2] = w1.z;
  S[eS + S_V0 + 3] = vbN.x; S[eS + S_V0 + 4] = vbN.y; S[eS + S_V0 + 5] = vbN.z;
  for (var j = 0; j < NJ; j++) {
    var qdd = X[jr(JR_QDD, j)];
    if (abs(qdd) > 6000.0) { clampCount += 1.0; qdd = clamp(qdd, -6000.0, 6000.0); }
    var qdn = S[eS + S_QD + j] + qdd * dt;
    if (abs(qdn) > 42.0) { clampCount += 1.0; qdn = clamp(qdn, -42.0, 42.0); }
    S[eS + S_QD + j] = qdn;
    S[eS + S_Q + j] += qdn * dt;
  }
  S[eS + S_TIME] += dt;
  let sx = C[eC + C_SLOPE]; let sz = C[eC + C_SLOPE + 1];
  let pelvClear = S[eS + S_POS + 1] - (sx * S[eS + S_POS] + sz * S[eS + S_POS + 2]);
  let upY = X[eB + B_RW + 4];
  if (pelvClear < 0.46 || upY < 0.45) {
    S[eS + S_FALLEN] = 1.0; S[eS + S_FALLT] += dt;
  } else if (S[eS + S_FALLEN] > 0.5 && C[eC + C_RECOV] < 0.5 && pelvClear > 0.72 && upY > 0.78) {
    S[eS + S_FALLEN] = 0.0; S[eS + S_FALLT] = 0.0;
  }
}

fn substep(dt: f32) {
  kinematics();
  let g = vec3f(C[eC + C_GRAV], C[eC + C_GRAV + 1], C[eC + C_GRAV + 2]);
  for (var k = 0; k < NB * 6; k++) { X[eB + B_FEXT + k] = 0.0; }
  for (var i = 0; i < NB; i++) {
    let b = bodyOff(i);
    let mass = M[b + 7];
    if (mass <= 0.0) { continue; }
    let f = mass * rotWT(i, g);
    let tq = cross(mld3(b + 8), f);
    let fo = eB + B_FEXT + i * 6;
    X[fo] = tq.x; X[fo + 1] = tq.y; X[fo + 2] = tq.z; X[fo + 3] = f.x; X[fo + 4] = f.y; X[fo + 5] = f.z;
  }
  let ef = vec3f(C[eC + C_EXTF], C[eC + C_EXTF + 1], C[eC + C_EXTF + 2]);
  if (dot(ef, ef) > 0.0) { addWorldForce(0, ef, vec3f(0.0)); }
  for (var i = 0; i < NB; i++) {
    let b = bodyOff(i);
    let io = eA + NB * 36 + i * 36;
    for (var k = 0; k < 36; k++) { XA[io + k] = M[b + 12 + k]; }
    let vo = eB + B_V + i * 6; let po = eB + B_PAB + i * 6;
    if (M[b + 7] > 0.0) {
      var h: array<f32, 6>;
      for (var r = 0; r < 6; r++) {
        var s = 0.0;
        for (var c = 0; c < 6; c++) { s += XA[io + r * 6 + c] * X[vo + c]; }
        h[r] = s;
      }
      let w = ld3(vo); let vl = ld3(vo + 3);
      let ha = vec3f(h[0], h[1], h[2]); let hl = vec3f(h[3], h[4], h[5]);
      st3(po, cross(w, ha) + cross(vl, hl)); st3(po + 3, cross(w, hl));
    } else {
      for (var k = 0; k < 6; k++) { X[po + k] = 0.0; }
    }
  }
  selfCollision(dt);
  for (var k = 0; k < NB * 6; k++) { X[eB + B_PAB + k] -= X[eB + B_FEXT + k]; }
  collectContacts(dt);
  muscles(dt);
  solve(dt);
  finishSubstep(dt);
}

// Kinematics of the current state, then the body's output record.
fn writeOut(impL: f32, impR: f32, impNF: f32, peakSC: f32, anyFL: bool, anyFR: bool, anyPL: bool, anyPR: bool) {
  kinematics();
  let cdt = params.controlDt;
  for (var k = 0; k < 3; k++) { O[eO + O_POS + k] = S[eS + S_POS + k]; }
  for (var k = 0; k < 9; k++) { O[eO + O_R + k] = X[eB + B_RW + k]; }
  for (var k = 0; k < 6; k++) { O[eO + O_V0 + k] = S[eS + S_V0 + k]; }
  for (var j = 0; j < NJ; j++) {
    O[eO + O_Q + j] = S[eS + S_Q + j]; O[eO + O_QD + j] = S[eS + S_QD + j]; O[eO + O_TAU + j] = X[jr(JR_TAU, j)];
  }
  O[eO + O_FOOTF] = impL / cdt; O[eO + O_FOOTF + 1] = impR / cdt;
  O[eO + O_FLAGS] = select(0.0, 1.0, anyFL); O[eO + O_FLAGS + 1] = select(0.0, 1.0, anyFR);
  O[eO + O_FLAGS + 2] = select(0.0, 1.0, heelFL > 12.0); O[eO + O_FLAGS + 3] = select(0.0, 1.0, heelFR > 12.0);
  O[eO + O_FLAGS + 4] = select(0.0, 1.0, foreFL > 12.0); O[eO + O_FLAGS + 5] = select(0.0, 1.0, foreFR > 12.0);
  O[eO + O_FLAGS + 6] = select(0.0, 1.0, anyPL); O[eO + O_FLAGS + 7] = select(0.0, 1.0, anyPR);
  O[eO + O_NONFOOT] = impNF / cdt; O[eO + O_HANDF] = handContactSum; O[eO + O_SCPEAK] = peakSC;
  O[eO + O_COM] = comW.x; O[eO + O_COM + 1] = comW.y; O[eO + O_COM + 2] = comW.z;
  O[eO + O_COMV] = comV.x; O[eO + O_COMV + 1] = comV.y; O[eO + O_COMV + 2] = comV.z;
  let ankleH = M[mo + M_HEAD + 4]; let footFwd = M[mo + M_HEAD + 5]; let handLen = M[mo + M_HEAD + 1]; let neckLen = M[mo + M_HEAD + 3];
  let fL = ld3(eB + B_PW + BD_FOOT_L * 3) + rotW(BD_FOOT_L, vec3f(0.0, -ankleH, footFwd * 0.35));
  let fR = ld3(eB + B_PW + BD_FOOT_R * 3) + rotW(BD_FOOT_R, vec3f(0.0, -ankleH, footFwd * 0.35));
  let hL = ld3(eB + B_PW + BD_HAND_L * 3) + rotW(BD_HAND_L, vec3f(0.0, -handLen * 0.55, 0.0));
  let hR = ld3(eB + B_PW + BD_HAND_R * 3) + rotW(BD_HAND_R, vec3f(0.0, -handLen * 0.55, 0.0));
  O[eO + O_FOOTL] = fL.x; O[eO + O_FOOTL + 1] = fL.y; O[eO + O_FOOTL + 2] = fL.z;
  O[eO + O_FOOTR] = fR.x; O[eO + O_FOOTR + 1] = fR.y; O[eO + O_FOOTR + 2] = fR.z;
  O[eO + O_HANDL] = hL.x; O[eO + O_HANDL + 1] = hL.y; O[eO + O_HANDL + 2] = hL.z;
  O[eO + O_HANDR] = hR.x; O[eO + O_HANDR + 1] = hR.y; O[eO + O_HANDR + 2] = hR.z;
  O[eO + O_HEADH] = (ld3(eB + B_PW + BD_HEAD * 3) + rotW(BD_HEAD, vec3f(0.0, neckLen + 0.165, 0.008))).y;
  O[eO + O_FALLEN] = S[eS + S_FALLEN]; O[eO + O_TIME] = S[eS + S_TIME]; O[eO + O_CLAMP] = clampCount;
  for (var k = 0; k < NB * 3; k++) { O[eO + O_PW + k] = X[eB + B_PW + k]; }
}

@compute @workgroup_size(64) fn step(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.count) { return; }
  let e = i32(gid.x);
  eS = e * ST; eC = e * CT; eO = e * OU; eA = e * XAS; eB = e * XBS;
  mo = i32(C[eC + C_SEX]) * MS;
  let nSub = i32(params.nSub);
  let dt = params.dt;
  var impL = 0.0; var impR = 0.0; var impNF = 0.0; var peakSC = 0.0;
  var anyFL = false; var anyFR = false; var anyPL = false; var anyPR = false;
  clampCount = 0.0;
  for (var s = 0; s < nSub; s++) {
    substep(dt);
    impL += footFL * dt; impR += footFR * dt; impNF += nonFootF * dt;
    peakSC = max(peakSC, selfColSum);
    anyFL = anyFL || footFL > 15.0; anyFR = anyFR || footFR > 15.0;
    anyPL = anyPL || palmFL > 8.0; anyPR = anyPR || palmFR > 8.0;
  }
  writeOut(impL, impR, impNF, peakSC, anyFL, anyFR, anyPL, anyPR);
}

// A body whose state was just rewritten for a new episode: stand it on the ground (lowest contact pad touching)
// and publish its output record without stepping.
@compute @workgroup_size(64) fn refresh(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.count) { return; }
  let e = i32(gid.x);
  eS = e * ST; eC = e * CT; eO = e * OU; eA = e * XAS; eB = e * XBS;
  if (S[eS + S_FRESH] < 0.5) { return; }
  mo = i32(C[eC + C_SEX]) * MS;
  kinematics();
  let sx = C[eC + C_SLOPE]; let sz = C[eC + C_SLOPE + 1];
  var minClear = 1e9;
  for (var ci = 0; ci < NC; ci++) {
    let ct = mo + M_CT + ci * CS;
    let bi = i32(M[ct]);
    let wp = ld3(eB + B_PW + bi * 3) + rotW(bi, mld3(ct + 1));
    minClear = min(minClear, wp.y - M[ct + 4] - (sx * wp.x + sz * wp.z));
  }
  S[eS + S_POS + 1] += 0.0005 - minClear;
  S[eS + S_FRESH] = 0.0;
  clampCount = 0.0; handContactSum = 0.0; heelFL = 0.0; heelFR = 0.0; foreFL = 0.0; foreFR = 0.0;
  for (var j = 0; j < NJ; j++) { X[jr(JR_TAU, j)] = 0.0; }
  writeOut(0.0, 0.0, 0.0, 0.0, false, false, false, false);
}

`;
