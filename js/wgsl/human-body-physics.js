// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The musculoskeletal human body solver (js/human-body-sim.js) as one compute program, one invocation a body, for the
// training gym and for crowds. Table-driven: every count and offset comes from the body's layout (js/human-body.js),
// so the shader is generated for the body it is given. Same steps in the same order as the CPU solver, in 32-bit floats.
import { HB_BS, HB_JS, HB_CS, HB_LS, HB_PS, HB_XS, HB_GS, HB_CAPS, HB_PAIRS, HB_CAPM, HB_MAX_POINTS } from '../human-body.js';
import { HB_ACCAP, HB_TAU_ACT, HB_TAU_DEACT, HB_VMAX, HB_FL_WIDTH, HB_ACT_MIN, HB_SUBSTEP_DT } from '../human-body-sim.js';
import { humanMorphedBodyLayout, MB_H } from '../human-body-morph.js';

export const HB_MAX_LINE_JOINTS = 24;

/** Buffer layouts for one body's state, control, output and scratch records. */
export function humanBodyGpuLayout(model) {
  const { NB, NJ, NC, NG } = model.layout;
  const S_POS = 0, S_QUAT = 3, S_V0 = 7, S_TIME = 13, S_FRESH = 14, S_Q = 16, S_QD = S_Q + NJ, S_ACT = S_QD + NJ, S_CSTK = S_ACT + NG, S_CDEF = S_CSTK + NC;
  // S_TEXC: the pose teacher's last excitations (its warm start), one a muscle group.
  const S_TEXC = S_CDEF + NC * 3;
  const ST = S_TEXC + NG;
  // Control: C_EXC holds excitations (one a muscle), or, when C_MODE is 1, target joint angles for the pose teacher
  // (the first NJ entries) with C_STIFF scaling its joint springs. C_FLOOR_Y is the ground-plane intercept (0 in gym).
  // C_HANDFL/R: optional external world forces [fx,fy,fz] on hand_l/hand_r (crate carry, rope tension, tiller, sword).
  // C_RAIL: optional physical rail/counter (mode=1) or vertical mast/shroud (mode=2): [mode, rx, ry, rz, rnx, rnz].
  const C_EXC = 0, C_GRAV = NG, C_EXTF = NG + 3, C_MU = NG + 6, C_SLOPE = NG + 7, C_MODE = NG + 9, C_STIFF = NG + 10, C_FLOOR_Y = NG + 11;
  const C_HANDFL = NG + 12, C_HANDFR = NG + 15, C_RAIL = NG + 18, CT = NG + 24;
  const O_POS = 0, O_R = 3, O_V0 = 12, O_Q = 18, O_QD = O_Q + NJ, O_TAU = O_QD + NJ, O_F = O_TAU + NJ, O_FLAGS = O_F + 7, O_COM = O_FLAGS + 4, O_COMV = O_COM + 3, O_CLAMP = O_COMV + 3, O_PW = O_CLAMP + 1;
  // O_HR: head world 3x3 rotation matrix (9); O_HW: head angular vel in head frame (3); O_SLIP: foot L/R ground slip speed (2); O_SELF_ARM: arm-vs-torso/hip self-collision normal force (1).
  const O_HR = O_PW + NB * 3, O_HW = O_HR + 9, O_SLIP = O_HW + 3, O_SELF_ARM = O_SLIP + 2;
  const OU = O_SELF_ARM + 1;
  const XAS = NB * 36 * 2;
  const B_RW = 0, B_PW = B_RW + NB * 9, B_V = B_PW + NB * 3, B_A = B_V + NB * 6, B_RIP = B_A + NB * 6, B_CB = B_RIP + NB * 9, B_FEXT = B_CB + NB * 6;
  const B_PA = B_FEXT + NB * 6, B_PAB = B_PA + NB * 6, B_U = B_PAB + NB * 6, B_D = B_U + NB * 6, B_UU = B_D + NB, B_J = B_UU + NB, B_AC = B_J + 9 * NJ, NACF = 30;
  // Muscle geometry of the current pose: moment arms (one a line-joint), six values a line, the teacher's matrix.
  const B_ARM = B_AC + NACF * HB_ACCAP, B_LN = B_ARM + model.layout.NX, B_TB = B_LN + 6 * model.layout.NM;
  const XBS = B_TB + model.layout.NX;
  return { ...model.layout, S_POS, S_QUAT, S_V0, S_TIME, S_FRESH, S_Q, S_QD, S_ACT, S_CSTK, S_CDEF, S_TEXC, ST, C_EXC, C_GRAV, C_EXTF, C_MU, C_SLOPE, C_MODE, C_STIFF, C_FLOOR_Y, C_HANDFL, C_HANDFR, C_RAIL, CT,
    O_POS, O_R, O_V0, O_Q, O_QD, O_TAU, O_F, O_FLAGS, O_COM, O_COMV, O_CLAMP, O_PW, O_HR, O_HW, O_SLIP, O_SELF_ARM, OU, XAS, B_RW, B_PW, B_V, B_A, B_RIP, B_CB, B_FEXT, B_PA, B_PAB, B_U, B_D, B_UU, B_J, B_AC, NACF, B_ARM, B_LN, B_TB, XBS };
}

export function humanBodyPhysicsWgsl(model) {
  const L = humanBodyGpuLayout(model);
  const B = humanMorphedBodyLayout(model);
  if (Math.max(...model.lines.map((l) => l.nJoints)) > HB_MAX_LINE_JOINTS) throw new Error('a muscle line spans more joints than the shader allows');
  const consts = Object.entries(L).map(([k, v]) => `const ${k}: i32 = ${v};`).join('\n');
  const f = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
  const segB = (n) => model.segBody[model.json.segments.findIndex((s) => s.name === n)];
  return /* wgsl */`
${consts}
const MB_HEAD: i32 = ${B.MB_HEAD}; const MB_OFF: i32 = ${B.MB_OFF}; const MB_MCOM: i32 = ${B.MB_MCOM};
const MB_I6: i32 = ${B.MB_I6}; const MB_JOINT: i32 = ${B.MB_JOINT}; const MB_CT: i32 = ${B.MB_CT};
const MB_CAP: i32 = ${B.MB_CAP}; const MB_LINE: i32 = ${B.MB_LINE}; const MB_POLY: i32 = ${B.MB_POLY};
const MB_TEACH: i32 = ${B.MB_TEACH}; const MBS: i32 = ${B.MBS};
const MB_H_MASS: i32 = ${MB_H.MASS}; const MB_H_MASS_RATIO: i32 = ${MB_H.MASS_RATIO};
const B_HAND_L: i32 = ${segB('hand_l')}; const B_HAND_R: i32 = ${segB('hand_r')};
const B_ELBOW_L: i32 = ${segB('lowerarm_l')}; const B_ELBOW_R: i32 = ${segB('lowerarm_r')};
const B_HEAD: i32 = ${segB('head')};
const B_FOOT_L: i32 = ${segB('foot_l')}; const B_FOOT_R: i32 = ${segB('foot_r')};
const BS: i32 = ${HB_BS}; const JS: i32 = ${HB_JS}; const CS: i32 = ${HB_CS}; const LS: i32 = ${HB_LS}; const PS: i32 = ${HB_PS}; const XS: i32 = ${HB_XS};
const CAPS: i32 = ${HB_CAPS}; const PAIRS: i32 = ${HB_PAIRS}; const CAPM: i32 = ${HB_CAPM};
const ACCAP: i32 = ${HB_ACCAP}; const MAXP: i32 = ${HB_MAX_POINTS}; const GS: i32 = ${HB_GS};
const JR_PASSR: i32 = 0; const JR_PASSI: i32 = 1; const JR_ROMR: i32 = 2; const JR_ROMI: i32 = 3; const JR_ROMS: i32 = 4; const JR_QDD: i32 = 5; const JR_TAU: i32 = 6; const JR_RES: i32 = 7; const JR_TPAS: i32 = 8;
const AF_BODY: i32 = 0; const AF_CT: i32 = 1; const AF_MODE: i32 = 2; const AF_SLIM: i32 = 3; const AF_SDEN: i32 = 4;
const AF_L: i32 = 5; const AF_N: i32 = 8; const AF_NB: i32 = 11; const AF_VW: i32 = 14; const AF_CW: i32 = 17; const AF_DEFL: i32 = 20;
const AF_FNRHS: i32 = 23; const AF_MN: i32 = 24; const AF_FT: i32 = 25; const AF_MT: i32 = 28; const AF_KT: i32 = 29;
// The contact's damping and friction ride in the model table; only what the active set changes is kept per contact.
const TAU_ACT: f32 = ${f(HB_TAU_ACT)}; const TAU_DEACT: f32 = ${f(HB_TAU_DEACT)}; const VMAX: f32 = ${f(HB_VMAX)}; const FL_WIDTH: f32 = ${f(HB_FL_WIDTH)}; const ACT_MIN: f32 = ${f(HB_ACT_MIN)};

struct Params { count: u32, nSub: u32, dt: f32, controlDt: f32, maxIter: u32, pad0: u32, pad1: u32, pad2: u32 };
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> M: array<f32>;
@group(0) @binding(2) var<storage, read_write> S: array<f32>;
@group(0) @binding(3) var<storage, read> C: array<f32>;
@group(0) @binding(4) var<storage, read_write> O: array<f32>;
@group(0) @binding(5) var<storage, read_write> XA: array<f32>;
@group(0) @binding(6) var<storage, read_write> X: array<f32>;
@group(0) @binding(7) var<storage, read> MB: array<f32>;

var<private> eS: i32; var<private> eC: i32; var<private> eO: i32; var<private> eA: i32; var<private> eB: i32; var<private> eMB: i32;
var<private> nAc: i32;
var<private> L0: array<f32, 36>;
var<private> comW: vec3f; var<private> comV: vec3f; var<private> clampCount: f32;
var<private> fFootL: f32; var<private> fFootR: f32; var<private> fPalmL: f32; var<private> fPalmR: f32; var<private> fBack: f32; var<private> fOther: f32; var<private> fTotal: f32; var<private> fSelfArm: f32;
var<private> acMu: array<f32, ${HB_ACCAP}>; var<private> acCtd: array<f32, ${HB_ACCAP}>;

fn ld3(i: i32) -> vec3f { return vec3f(X[i], X[i + 1], X[i + 2]); }
fn st3(i: i32, v: vec3f) { X[i] = v.x; X[i + 1] = v.y; X[i + 2] = v.z; }
fn mld3(i: i32) -> vec3f { return vec3f(M[i], M[i + 1], M[i + 2]); }
fn mbld3(i: i32) -> vec3f { return vec3f(MB[i], MB[i + 1], MB[i + 2]); }
fn rotW(bi: i32, v: vec3f) -> vec3f {
  let r = eB + B_RW + bi * 9;
  return vec3f(X[r] * v.x + X[r + 1] * v.y + X[r + 2] * v.z, X[r + 3] * v.x + X[r + 4] * v.y + X[r + 5] * v.z, X[r + 6] * v.x + X[r + 7] * v.y + X[r + 8] * v.z);
}
fn rotWT(bi: i32, v: vec3f) -> vec3f {
  let r = eB + B_RW + bi * 9;
  return vec3f(X[r] * v.x + X[r + 3] * v.y + X[r + 6] * v.z, X[r + 1] * v.x + X[r + 4] * v.y + X[r + 7] * v.z, X[r + 2] * v.x + X[r + 5] * v.y + X[r + 8] * v.z);
}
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
fn afv(field: i32, k: i32) -> vec3f { return vec3f(X[af(field, k)], X[af(field + 1, k)], X[af(field + 2, k)]); }
fn bodyOff(i: i32) -> i32 { return M_BODY + i * BS; }

fn quatToRoot() {
  let x = S[eS + S_QUAT]; let y = S[eS + S_QUAT + 1]; let z = S[eS + S_QUAT + 2]; let w = S[eS + S_QUAT + 3];
  let r = eB + B_RW;
  X[r] = 1.0 - 2.0 * (y * y + z * z); X[r + 1] = 2.0 * (x * y - w * z); X[r + 2] = 2.0 * (x * z + w * y);
  X[r + 3] = 2.0 * (x * y + w * z); X[r + 4] = 1.0 - 2.0 * (x * x + z * z); X[r + 5] = 2.0 * (y * z - w * x);
  X[r + 6] = 2.0 * (x * z - w * y); X[r + 7] = 2.0 * (y * z + w * x); X[r + 8] = 1.0 - 2.0 * (x * x + y * y);
}

fn kinematics() {
  quatToRoot();
  X[eB + B_PW] = S[eS + S_POS]; X[eB + B_PW + 1] = S[eS + S_POS + 1]; X[eB + B_PW + 2] = S[eS + S_POS + 2];
  for (var k = 0; k < 6; k++) { X[eB + B_V + k] = S[eS + S_V0 + k]; }
  for (var i = 1; i < NB; i++) {
    let b = bodyOff(i);
    let p = i32(M[b]);
    let off = mbld3(eMB + MB_OFF + i * 3); let ax = mld3(b + 4);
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
    let mco = eMB + MB_MCOM + i * 4;
    let mass = MB[mco];
    if (mass <= 0.0) { continue; }
    let lc = mbld3(mco + 1);
    cs += mass * (ld3(eB + B_PW + i * 3) + rotW(i, lc));
    let w = ld3(eB + B_V + i * 6); let vl = ld3(eB + B_V + i * 6 + 3);
    cvs += mass * rotW(i, vl + cross(w, lc));
  }
  let invTotM = 1.0 / max(MB[eMB + MB_HEAD + MB_H_MASS], 1e-4);
  comW = cs * invTotM; comV = cvs * invTotM;
}

fn propagateInertia(i: i32, p: i32, tmp: ptr<function, array<f32, 36>>) {
  let e = eB + B_RIP + i * 9;
  let e0 = X[e]; let e1 = X[e + 1]; let e2 = X[e + 2]; let e3 = X[e + 3]; let e4 = X[e + 4]; let e5 = X[e + 5]; let e6 = X[e + 6]; let e7 = X[e + 7]; let e8 = X[e + 8];
  let off = mbld3(eMB + MB_OFF + i * 3);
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

fn addContactImpedance(io: i32, l: vec3f, nb: vec3f, mn: f32, mt: f32) {
  let dm = mn - mt;
  let M00 = mt + dm * nb.x * nb.x; let M01 = dm * nb.x * nb.y; let M02 = dm * nb.x * nb.z;
  let M11 = mt + dm * nb.y * nb.y; let M12 = dm * nb.y * nb.z; let M22 = mt + dm * nb.z * nb.z;
  let L00 = l.y * M02 - l.z * M01; let L10 = l.z * M00 - l.x * M02; let L20 = l.x * M01 - l.y * M00;
  let L01 = l.y * M12 - l.z * M11; let L11 = l.z * M01 - l.x * M12; let L21 = l.x * M11 - l.y * M01;
  let L02 = l.y * M22 - l.z * M12; let L12 = l.z * M02 - l.x * M22; let L22 = l.x * M12 - l.y * M02;
  let A00 = -L01 * l.z + L02 * l.y; let A01 = L00 * l.z - L02 * l.x; let A02 = -L00 * l.y + L01 * l.x;
  let A11 = L10 * l.z - L12 * l.x; let A12 = -L10 * l.y + L11 * l.x; let A22 = -L20 * l.y + L21 * l.x;
  XA[io] += A00; XA[io + 1] += A01; XA[io + 2] += A02; XA[io + 6] += A01; XA[io + 7] += A11; XA[io + 8] += A12; XA[io + 12] += A02; XA[io + 13] += A12; XA[io + 14] += A22;
  XA[io + 3] += L00; XA[io + 4] += L01; XA[io + 5] += L02; XA[io + 9] += L10; XA[io + 10] += L11; XA[io + 11] += L12; XA[io + 15] += L20; XA[io + 16] += L21; XA[io + 17] += L22;
  XA[io + 18] += L00; XA[io + 19] += L10; XA[io + 20] += L20; XA[io + 24] += L01; XA[io + 25] += L11; XA[io + 26] += L21; XA[io + 30] += L02; XA[io + 31] += L12; XA[io + 32] += L22;
  XA[io + 21] += M00; XA[io + 22] += M01; XA[io + 23] += M02; XA[io + 27] += M01; XA[io + 28] += M11; XA[io + 29] += M12; XA[io + 33] += M02; XA[io + 34] += M12; XA[io + 35] += M22;
}

// Volumetric two-zone flesh + measured garment capsule-vs-capsule self-collision (exact parity with js/human-body-sim.js).
fn selfCollisions() {
  fSelfArm = 0.0;
  for (var pi = 0; pi < NPAIR; pi++) {
    let po = M_PAIR + pi * PAIRS;
    let iA = i32(M[po]); let iB = i32(M[po + 1]);
    let bA = i32(M[M_CAP + iA * CAPS]); let bB = i32(M[M_CAP + iB * CAPS]);
    let regA = i32(M[M_CAPM + iA * CAPM + 1]); let regB = i32(M[M_CAPM + iB * CAPM + 1]);
    let coA = eMB + MB_CAP + iA * 8; let coB = eMB + MB_CAP + iB * 8;
    let rFleshA = MB[coA + 6]; let rFleshB = MB[coB + 6];
    let legPair = regA == 3 && regB == 3;
    let padA = select(MB[coA + 7], min(MB[coA + 7], 0.006), legPair);
    let padB = select(MB[coB + 7], min(MB[coB + 7], 0.006), legPair);
    let clothPad = padA + padB;
    let rA = rFleshA + padA; let rB = rFleshB + padB;
    let pAw = ld3(eB + B_PW + bA * 3); let pBw = ld3(eB + B_PW + bB * 3);
    let a0 = pAw + rotW(bA, mbld3(coA)); let a1 = pAw + rotW(bA, mbld3(coA + 3));
    let b0 = pBw + rotW(bB, mbld3(coB)); let b1 = pBw + rotW(bB, mbld3(coB + 3));
    let u = a1 - a0; let v = b1 - b0; let w = a0 - b0;
    let ca = dot(u, u); let cb = dot(u, v); let cc = dot(v, v);
    let cd = dot(u, w); let ce = dot(v, w); let cD = ca * cc - cb * cb;
    var s = 0.0; var t = 0.0;
    if (cD < 1e-12) {
      s = 0.0; t = select(0.0, clamp(ce / cc, 0.0, 1.0), cc > 1e-12);
    } else {
      s = clamp((cb * ce - cc * cd) / cD, 0.0, 1.0);
      t = select(0.0, (cb * s + ce) / cc, cc > 1e-12);
      if (t < 0.0) { t = 0.0; s = select(0.0, clamp(-cd / ca, 0.0, 1.0), ca > 1e-12); }
      else if (t > 1.0) { t = 1.0; s = select(0.0, clamp((cb - cd) / ca, 0.0, 1.0), ca > 1e-12); }
    }
    let pA = a0 + s * u; let pB = b0 + t * v;
    let diff = pA - pB; let dist = length(diff);
    let pen = (rA + rB) - dist;
    if (pen <= 0.0) { continue; }
    var sn: vec3f;
    if (dist > 1e-6) { sn = diff / dist; }
    else {
      let mid = 0.5 * ((a0 + a1) - (b0 + b1)); let ml = length(mid);
      sn = select(vec3f(1.0, 0.0, 0.0), mid / ml, ml > 1e-6);
    }
    let pMid = 0.5 * ((pA - rA * sn) + (pB + rB * sn));
    let lA = rotWT(bA, pMid - pAw); let lB = rotWT(bB, pMid - pBw);
    let voA = eB + B_V + bA * 6; let voB = eB + B_V + bB * 6;
    let vA = rotW(bA, ld3(voA + 3) + cross(ld3(voA), lA));
    let vB = rotW(bB, ld3(voB + 3) + cross(ld3(voB), lB));
    let rv = vA - vB;
    let vn = dot(rv, sn);
    let mA = max(0.08, MB[eMB + MB_MCOM + bA * 4]); let mB = max(0.08, MB[eMB + MB_MCOM + bB * 4]);
    let mEff = (mA * mB) / (mA + mB);
    let kSoft = 5200.0 * mEff;
    let penCloth = min(pen, clothPad);
    let penFlesh = min(max(0.0, pen - clothPad), 0.05);
    let penDeep = max(0.0, penFlesh - 0.008);
    let fEl = (0.05 * kSoft) * penCloth + kSoft * (penFlesh + 45.0 * penDeep * penDeep);
    let cCloth = 0.25 * 128.0 * mEff * min(1.0, penCloth / 0.004);
    let cFlesh = 128.0 * mEff * min(1.0, penFlesh / 0.004);
    let cSoft = max(cCloth, cFlesh);
    let fnSelf = fEl - cSoft * vn;
    if (fnSelf <= 0.0) { continue; }
    if ((regA == 1 && (regB == 2 || regB == 3)) || (regB == 1 && (regA == 2 || regA == 3))) { fSelfArm += fnSelf; }
    let vt = rv - vn * sn; let vtMag = length(vt);
    let cTang = 38.0 * mEff * min(1.0, min(pen, 0.05) / 0.004);
    let ftMag = min(cTang * vtMag, 0.25 * fnSelf);
    let fts = select(0.0, -ftMag / vtMag, vtMag > 1e-5);
    let fw = fnSelf * sn + fts * vt;
    let fAb = rotWT(bA, fw); let tAb = cross(lA, fAb);
    let poA = eB + B_PAB + bA * 6;
    X[poA] -= tAb.x; X[poA + 1] -= tAb.y; X[poA + 2] -= tAb.z;
    X[poA + 3] -= fAb.x; X[poA + 4] -= fAb.y; X[poA + 5] -= fAb.z;
    let fBb = rotWT(bB, -fw); let tBb = cross(lB, fBb);
    let poB = eB + B_PAB + bB * 6;
    X[poB] -= tBb.x; X[poB + 1] -= tBb.y; X[poB + 2] -= tBb.z;
    X[poB + 3] -= fBb.x; X[poB + 4] -= fBb.y; X[poB + 5] -= fBb.z;
  }
}

fn collectContacts(dt: f32) {
  nAc = 0;
  let sx = C[eC + C_SLOPE]; let sz = C[eC + C_SLOPE + 1]; let fy = C[eC + C_FLOOR_Y];
  let n = normalize(vec3f(-sx, 1.0, -sz));
  let gmu = C[eC + C_MU];
  for (var ci = 0; ci < NC; ci++) {
    let ct = M_CT + ci * CS;
    let bi = i32(M[ct]);
    let co = eMB + MB_CT + ci * 10;
    let locC = mbld3(co);
    let wp = ld3(eB + B_PW + bi * 3) + rotW(bi, locC);
    let radius = MB[co + 3];
    let pen = radius + n.y * ((fy + sx * wp.x + sz * wp.z) - wp.y);
    if (pen <= 0.0) { S[eS + S_CSTK + ci] = 0.0; continue; }
    if (nAc >= ACCAP) { continue; }
    let nb = rotWT(bi, n);
    let ls = locC - radius * nb;
    let w = ld3(eB + B_V + bi * 6);
    let vb = ld3(eB + B_V + bi * 6 + 3) + cross(w, ls);
    let vw = rotW(bi, vb);
    let cw = rotW(bi, cross(w, vb));
    let vn = dot(vw, n); let convN = dot(cw, n);
    let penC = min(pen, 0.08);
    let penBone = max(0.0, penC - MB[co + 6]);
    let fEl = MB[co + 4] * penC + MB[co + 5] * penBone * penBone;
    let kEff = MB[co + 4] + 2.0 * MB[co + 5] * penBone;
    let cnEff = MB[co + 7] * min(1.0, penC / 0.004);
    let mn = dt * cnEff + dt * dt * kEff;
    let fnRhs = fEl - (cnEff + dt * kEff) * vn - mn * convN;
    if (fnRhs <= 0.0) { S[eS + S_CSTK + ci] = 0.0; continue; }
    // The back of a hand is bony and slippery; the palm side is padded and grips.
    let effMu = select(gmu, gmu * 0.28, M[ct + 15] > 0.5 && M[ct + 13] < 0.5);
    var s = vec3f(0.0);
    if (S[eS + S_CSTK + ci] != 0.0) {
      s = vec3f(S[eS + S_CDEF + ci * 3], S[eS + S_CDEF + ci * 3 + 1], S[eS + S_CDEF + ci * 3 + 2]);
      s -= dot(s, n) * n;
    } else {
      S[eS + S_CSTK + ci] = 1.0;
      S[eS + S_CDEF + ci * 3] = 0.0; S[eS + S_CDEF + ci * 3 + 1] = 0.0; S[eS + S_CDEF + ci * 3 + 2] = 0.0;
    }
    let k = nAc; nAc++;
    X[af(AF_BODY, k)] = f32(bi); X[af(AF_CT, k)] = f32(ci); X[af(AF_MODE, k)] = 1.0; X[af(AF_SLIM, k)] = effMu * fnRhs; X[af(AF_SDEN, k)] = 0.0;
    X[af(AF_L, k)] = ls.x; X[af(AF_L + 1, k)] = ls.y; X[af(AF_L + 2, k)] = ls.z;
    X[af(AF_N, k)] = n.x; X[af(AF_N + 1, k)] = n.y; X[af(AF_N + 2, k)] = n.z;
    X[af(AF_NB, k)] = nb.x; X[af(AF_NB + 1, k)] = nb.y; X[af(AF_NB + 2, k)] = nb.z;
    X[af(AF_VW, k)] = vw.x; X[af(AF_VW + 1, k)] = vw.y; X[af(AF_VW + 2, k)] = vw.z;
    X[af(AF_CW, k)] = cw.x; X[af(AF_CW + 1, k)] = cw.y; X[af(AF_CW + 2, k)] = cw.z;
    X[af(AF_DEFL, k)] = s.x; X[af(AF_DEFL + 1, k)] = s.y; X[af(AF_DEFL + 2, k)] = s.z;
    X[af(AF_FNRHS, k)] = fnRhs; X[af(AF_MN, k)] = mn; X[af(AF_KT, k)] = MB[co + 8];
    acMu[k] = effMu; acCtd[k] = MB[co + 9];
  }
}

// Joint tissue: viscosity, disc spring, and capsule-and-ligament end stops.
fn jointTissue(dt: f32) {
  for (var j = 0; j < NJ; j++) {
    let o = M_JOINT + j * JS;
    let jo = eMB + MB_JOINT + j * 4;
    let qj = S[eS + S_Q + j]; let qdj = S[eS + S_QD + j];
    let kd = MB[jo + 2]; let kDisc = MB[jo + 1];
    X[jr(JR_PASSR, j)] = -kd * qdj - kDisc * qj - dt * kDisc * qdj;
    X[jr(JR_PASSI, j)] = dt * kd + dt * dt * kDisc;
    let qmin = M[o]; let qmax = M[o + 1]; let k0 = MB[jo];
    let c0 = sqrt(k0 * max(0.0005, MB[jo + 3] * 20.0)) * 1.1;
    let qPred = qj + dt * qdj;
    var rr = 0.0; var ri = 0.0; var rs = 0.0;
    if (qj < qmin || qPred < qmin) {
      let pen = max(0.0, qmin - qj); let kE = k0 * (1.0 + 2.0 * pen / 0.05);
      let tRom = k0 * pen * (1.0 + pen / 0.05) + kE * max(0.0, qmin - qPred - pen) - kE * dt * qdj - c0 * qdj;
      if (tRom > 0.0) { rr = tRom; ri = dt * c0 + dt * dt * kE; rs = 1.0; }
    } else if (qj > qmax || qPred > qmax) {
      let pen = max(0.0, qj - qmax); let kE = k0 * (1.0 + 2.0 * pen / 0.05);
      let tRom = -k0 * pen * (1.0 + pen / 0.05) - kE * max(0.0, qPred - qmax - pen) - kE * dt * qdj - c0 * qdj;
      if (tRom < 0.0) { rr = tRom; ri = dt * c0 + dt * dt * kE; rs = -1.0; }
    }
    X[jr(JR_ROMR, j)] = rr; X[jr(JR_ROMI, j)] = ri; X[jr(JR_ROMS, j)] = rs;
    X[jr(JR_TAU, j)] = 0.0;
  }
}

fn muscleFV(v: f32) -> f32 {
  if (v <= -1.0) { return 0.0; }
  if (v < 0.0) { return (1.0 + v) / (1.0 - v / 0.25); }
  return 1.0 + 0.4 * v / (v + 0.1);
}
fn muscleFVSlope(v: f32) -> f32 {
  if (v <= -1.0) { return 0.0; }
  if (v < 0.0) { let d = 1.0 - v / 0.25; return (d + (1.0 + v) / 0.25) / (d * d); }
  return 0.04 / ((v + 0.1) * (v + 0.1));
}
const PE_DEN: f32 = 53.598150033144236; // exp(4) - 1

// Muscle geometry in the current pose: each line's length, its moment arm at every joint it spans, and its Hill terms.
// A routed line's length over one joint: quadratic B-spline through a lattice of n.x * n.y * n.z control values at
// M[off], over the joint's nd angles (lattice coordinates t, clamped to the range). Returns the slope per lattice unit
// of each angle in xyz and the value in w. The same arithmetic as humanRouteSpline in js/human-body.js.
fn routeSpline(off: i32, nd: i32, n: vec3<i32>, t: vec3f) -> vec4f {
  var idx: array<i32, 9>; var w: array<f32, 9>; var dw: array<f32, 9>;
  for (var k = 0; k < 3; k++) {
    if (k >= nd) { idx[k * 3] = 0; idx[k * 3 + 1] = 0; idx[k * 3 + 2] = 0; w[k * 3] = 1.0; w[k * 3 + 1] = 0.0; w[k * 3 + 2] = 0.0; dw[k * 3] = 0.0; dw[k * 3 + 1] = 0.0; dw[k * 3 + 2] = 0.0; continue; }
    let top = n[k] - 1;
    let tk = clamp(t[k], 0.0, f32(top)); let i = min(top, i32(floor(tk + 0.5))); let f = tk - f32(i);
    idx[k * 3] = max(0, i - 1); idx[k * 3 + 1] = i; idx[k * 3 + 2] = min(top, i + 1);
    w[k * 3] = 0.5 * (0.5 - f) * (0.5 - f); w[k * 3 + 1] = 0.75 - f * f; w[k * 3 + 2] = 0.5 * (0.5 + f) * (0.5 + f);
    dw[k * 3] = f - 0.5; dw[k * 3 + 1] = -2.0 * f; dw[k * 3 + 2] = f + 0.5;
    // Ends of the range: the lattice is carried on in a straight line, so the slope there is the true one.
    if (i == 0) { w[k * 3 + 2] -= w[k * 3]; w[k * 3] *= 2.0; dw[k * 3 + 2] -= dw[k * 3]; dw[k * 3] *= 2.0; }
    if (i == top) { w[k * 3] -= w[k * 3 + 2]; w[k * 3 + 2] *= 2.0; dw[k * 3] -= dw[k * 3 + 2]; dw[k * 3 + 2] *= 2.0; }
  }
  let n1 = select(1, n.y, nd > 1); let n2 = select(1, n.z, nd > 2);
  let e1 = select(1, 3, nd > 1); let e2 = select(1, 3, nd > 2);
  var out = vec4f(0.0);
  for (var a = 0; a < 3; a++) { for (var b = 0; b < e1; b++) { for (var c = 0; c < e2; c++) {
    let y = M[off + (idx[a] * n1 + idx[3 + b]) * n2 + idx[6 + c]];
    let wa = w[a]; let wb = w[3 + b]; let wc = w[6 + c];
    out += y * vec4f(dw[a] * wb * wc, wa * dw[3 + b] * wc, wa * wb * dw[6 + c], wa * wb * wc);
  } } }
  return out;
}

fn muscleGeometry() {
  var pt: array<vec3f, ${HB_MAX_POINTS}>; var su: array<vec3f, ${HB_MAX_POINTS}>;
  for (var m = 0; m < NM; m++) {
    let o = M_LINE + m * LS;
    let loM = eMB + MB_LINE + m * 4;
    let lenScale = MB[loM + 3];
    let np = i32(M[o + 5]); let p0 = i32(M[o + 6]); let nj = i32(M[o + 7]); let j0 = i32(M[o + 8]);
    var len = 0.0; var lenDot = 0.0; var armSum = 0.0;
    let nr = i32(M[o + 13]);
    if (nr > 0) {
      // Routed line: length and leverage from its solved route round the bones, scaled cleanly by morphed lenScale.
      len = M[o + 11];
      let r0 = i32(M[o + 12]);
      for (var x = 0; x < nj; x++) { X[eB + B_ARM + j0 + x] = 0.0; }
      for (var g = 0; g < nr; g++) {
        let ro = M_RJ + (r0 + g) * GS; let nd = i32(M[ro]);
        let n = vec3<i32>(i32(M[ro + 4]), i32(M[ro + 5]), i32(M[ro + 6]));
        var t = vec3f(0.0); var sc = vec3f(0.0); var xi = vec3<i32>(0);
        for (var k = 0; k < nd; k++) {
          let x = i32(M[ro + 1 + k]); let j = i32(M[M_LJ + (j0 + x) * XS]) - 1;
          let lo = M[M_JOINT + j * JS]; let hi = M[M_JOINT + j * JS + 1];
          sc[k] = f32(n[k] - 1) / (hi - lo); t[k] = (S[eS + S_Q + j] - lo) * sc[k]; xi[k] = x;
        }
        let v = routeSpline(i32(M[ro + 7]), nd, n, t);
        len += v.w;
        for (var k = 0; k < nd; k++) { X[eB + B_ARM + j0 + xi[k]] = v[k] * sc[k] * lenScale; }
      }
      len *= lenScale;
      for (var x = 0; x < nj; x++) {
        let jb = i32(M[M_LJ + (j0 + x) * XS]); let r = X[eB + B_ARM + j0 + x];
        lenDot += r * S[eS + S_QD + jb - 1]; armSum += abs(r);
      }
    } else {
      let polyOff = i32(M[M_POLYMAP + m]);
      for (var i = 0; i < np; i++) {
        let po = M_PT + (p0 + i) * PS; let b = i32(M[po]);
        let lp = select(mld3(po + 1), mbld3(eMB + MB_POLY + (polyOff + i) * 3), polyOff >= 0);
        pt[i] = ld3(eB + B_PW + b * 3) + rotW(b, lp);
      }
      for (var i = 0; i + 1 < np; i++) {
        let d = pt[i + 1] - pt[i];
        let dl = max(length(d), 1e-9);
        su[i] = d / dl; len += dl;
      }
      for (var x = 0; x < nj; x++) {
        let xo = M_LJ + (j0 + x) * XS; let jb = i32(M[xo]); let mask = u32(M[xo + 1]);
        let axW = rotW(jb, mld3(bodyOff(jb) + 4));
        let org = ld3(eB + B_PW + jb * 3);
        var r = 0.0;
        for (var i = 0; i + 1 < np; i++) {
          let a = (mask >> u32(i)) & 1u; let b = (mask >> u32(i + 1)) & 1u;
          if (a == b) { continue; }
          let k = select(i, i + 1, b == 1u);
          r += select(-1.0, 1.0, b == 1u) * dot(su[i], cross(axW, pt[k] - org));
        }
        X[eB + B_ARM + j0 + x] = r; lenDot += r * S[eS + S_QD + jb - 1]; armSum += abs(r);
      }
    }
    let fmax = MB[loM]; let lopt = MB[loM + 1]; let tendon = MB[loM + 2]; let cosP = M[o + 4];
    let share = M[o + 9]; let isMuscle = M[o + 10];
    let nf = max(0.05, 1.0 + ((len - tendon) / (cosP * lopt) - 1.0) * share);
    let vf = share * lenDot / (cosP * lopt * VMAX);
    let u = (nf - 1.0) / FL_WIDTH;
    let fl = exp(-u * u);
    var fp = 0.0; var fpS = 0.0;
    if (nf > 1.0) {
      let ex = exp(4.0 * (nf - 1.0) / 0.6);
      fp = min(2.0, (ex - 1.0) / PE_DEN);
      if (fp < 2.0) { fpS = (4.0 / 0.6) * ex / PE_DEN; }
    }
    let ln = eB + B_LN + m * 6;
    X[ln] = isMuscle * fmax * fl * muscleFV(vf) * cosP;                              // tension per unit activation
    X[ln + 1] = fmax * fp * cosP;                                                     // passive tension
    X[ln + 2] = isMuscle * share * fmax * fl * muscleFVSlope(vf) / (lopt * VMAX);     // damping per unit activation
    X[ln + 3] = share * fmax * fpS / lopt;                                            // passive stiffness
    X[ln + 4] = lenDot; X[ln + 5] = armSum;
  }
}

// Pose teacher (js/human-muscle-teacher.js): the least-effort excitations whose pulls give each joint the torque of
// a spring and damper toward its target angle, by coordinate descent from the last answer.
fn poseTeacher() {
  let stiff = C[eC + C_STIFF];
  for (var j = 0; j < NJ; j++) {
    let t = eMB + MB_TEACH + j * 3;
    let want = stiff * MB[t] * (C[eC + C_EXC + j] - S[eS + S_Q + j]) - sqrt(max(0.05, stiff)) * MB[t + 1] * S[eS + S_QD + j];
    X[jr(JR_RES, j)] = -want / MB[t + 2]; X[jr(JR_TPAS, j)] = 0.0;
  }
  for (var m = 0; m < NM; m++) {
    let o = M_LINE + m * LS; let nj = i32(M[o + 7]); let j0 = i32(M[o + 8]);
    let ln = eB + B_LN + m * 6;
    let isMuscle = M[o + 10] > 0.5;
    var a = 0.0;
    if (isMuscle) { a = S[eS + S_TEXC + i32(M[o])]; }
    for (var x = 0; x < nj; x++) {
      let j = i32(M[M_LJ + (j0 + x) * XS]) - 1;
      let r = X[eB + B_ARM + j0 + x]; let cap = MB[eMB + MB_TEACH + j * 3 + 2];
      let b = -r * X[ln] / cap;
      X[eB + B_TB + j0 + x] = b;
      X[jr(JR_RES, j)] += b * a + (-r * X[ln + 1]) / cap;       // muscles as they are, plus the passive pull
    }
  }
  let effort = 0.002;
  for (var it = 0; it < 6; it++) {
    for (var g = 0; g < NG; g++) {
      let m0 = i32(M[M_GRP + g]); let m1 = i32(M[M_GRP + g + 1]);
      var gr = 0.0; var col = 0.0;
      for (var m = m0; m < m1; m++) {
        let o = M_LINE + m * LS; let nj = i32(M[o + 7]); let j0 = i32(M[o + 8]);
        for (var x = 0; x < nj; x++) { let b = X[eB + B_TB + j0 + x]; gr += b * X[jr(JR_RES, i32(M[M_LJ + (j0 + x) * XS]) - 1)]; col += b * b; }
      }
      let old = S[eS + S_TEXC + g];
      let a = clamp(old - (gr + effort * old) / (col + effort + 1e-12), ACT_MIN, 1.0);
      let d = a - old;
      if (d == 0.0) { continue; }
      S[eS + S_TEXC + g] = a;
      for (var m = m0; m < m1; m++) {
        let o = M_LINE + m * LS; let nj = i32(M[o + 7]); let j0 = i32(M[o + 8]);
        for (var x = 0; x < nj; x++) { X[jr(JR_RES, i32(M[M_LJ + (j0 + x) * XS]) - 1)] += X[eB + B_TB + j0 + x] * d; }
      }
    }
  }
}

// Activation dynamics, then every line's tension onto the joints it spans.
fn muscles(dt: f32, firstSub: bool) {
  muscleGeometry();
  let teach = C[eC + C_MODE] > 0.5;
  // The teacher answers at the physics rate. At the control rate (50 Hz) its damper is unstable on light segments:
  // commands chattered between off and full and feet sat 20 degrees from where they were asked to be.
  if (teach) { poseTeacher(); }
  let aRise = 1.0 - exp(-dt / TAU_ACT); let aFall = 1.0 - exp(-dt / TAU_DEACT);
  for (var g = 0; g < NG; g++) {
    var e = C[eC + C_EXC + g];
    if (teach) { e = S[eS + S_TEXC + g]; }
    e = clamp(e, ACT_MIN, 1.0);
    let a = S[eS + S_ACT + g];
    S[eS + S_ACT + g] = a + (e - a) * select(aFall, aRise, e > a);
  }
  for (var m = 0; m < NM; m++) {
    let o = M_LINE + m * LS; let nj = i32(M[o + 7]); let j0 = i32(M[o + 8]);
    let ln = eB + B_LN + m * 6;
    let act = S[eS + S_ACT + i32(M[o])];
    let force = act * X[ln] + X[ln + 1];
    let cDamp = act * X[ln + 2]; let kPass = X[ln + 3]; let lenDot = X[ln + 4]; let armSum = X[ln + 5];
    for (var x = 0; x < nj; x++) {
      let j = i32(M[M_LJ + (j0 + x) * XS]) - 1;
      let r = X[eB + B_ARM + j0 + x];
      X[jr(JR_PASSR, j)] += -r * force - dt * kPass * r * lenDot;
      X[jr(JR_TAU, j)] += -r * force;
      X[jr(JR_PASSI, j)] += (dt * cDamp + dt * dt * kPass) * abs(r) * armSum;
    }
  }
}

fn contactAccel(k: i32) -> vec3f {
  let bi = i32(X[af(AF_BODY, k)]);
  let ls = afv(AF_L, k);
  return rotW(bi, ld3(eB + B_A + bi * 6 + 3) + cross(ld3(eB + B_A + bi * 6), ls));
}

fn solve(dt: f32) {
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
        let kt = X[af(AF_KT, k)]; let ctD = acCtd[k];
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
          mt = dt * acCtd[k];
          if (sMag > 1e-8) { ft = (-maxFt / sMag) * defl - mt * ctv; } else { ft = -acCtd[k] * vt; }
        }
      }
      X[af(AF_FT, k)] = ft.x; X[af(AF_FT + 1, k)] = ft.y; X[af(AF_FT + 2, k)] = ft.z; X[af(AF_MT, k)] = mt;
      let fb = rotWT(bi, X[af(AF_FNRHS, k)] * n + ft);
      let ls = afv(AF_L, k);
      let tq = cross(ls, fb);
      let fo = eB + B_PA + bi * 6;
      X[fo] -= tq.x; X[fo + 1] -= tq.y; X[fo + 2] -= tq.z; X[fo + 3] -= fb.x; X[fo + 4] -= fb.y; X[fo + 5] -= fb.z;
      addContactImpedance(eA + bi * 36, ls, afv(AF_NB, k), X[af(AF_MN, k)], mt);
    }
    for (var i = NB - 1; i >= 1; i--) {
      let b = bodyOff(i); let p = i32(M[b]); let ax = mld3(b + 4); let off = mbld3(eMB + MB_OFF + i * 3);
      let j = i - 1;
      let io = eA + i * 36; let vo = eB + B_PA + i * 6; let uo = eB + B_U + i * 6; let cbo = eB + B_CB + i * 6;
      var u: array<f32, 6>;
      for (var r = 0; r < 6; r++) { u[r] = XA[io + r * 6] * ax.x + XA[io + r * 6 + 1] * ax.y + XA[io + r * 6 + 2] * ax.z; X[uo + r] = u[r]; }
      let Di = ax.x * u[0] + ax.y * u[1] + ax.z * u[2] + MB[eMB + MB_JOINT + j * 4 + 3] + X[jr(JR_PASSI, j)] + X[jr(JR_ROMI, j)];
      X[eB + B_D + i] = Di;
      let invD = 1.0 / Di;
      let ui = (X[jr(JR_PASSR, j)] + X[jr(JR_ROMR, j)]) - (ax.x * X[vo] + ax.y * X[vo + 1] + ax.z * X[vo + 2]);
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
    for (var i = 0; i < 6; i++) {
      for (var j = 0; j <= i; j++) {
        var sum = XA[eA + i * 6 + j];
        for (var k = 0; k < j; k++) { sum -= L0[i * 6 + k] * L0[j * 6 + k]; }
        if (i == j) { L0[i * 6 + j] = sqrt(max(sum, 1e-12)); } else { L0[i * 6 + j] = sum / L0[j * 6 + j]; }
      }
    }
    var y: array<f32, 6>; var xs: array<f32, 6>;
    for (var i = 0; i < 6; i++) {
      var sum = -X[eB + B_PA + i];
      for (var k = 0; k < i; k++) { sum -= L0[i * 6 + k] * y[k]; }
      y[i] = sum / L0[i * 6 + i];
    }
    for (var i = 5; i >= 0; i--) {
      var sum = y[i];
      for (var k = i + 1; k < 6; k++) { sum -= L0[k * 6 + i] * xs[k]; }
      xs[i] = sum / L0[i * 6 + i];
    }
    for (var k = 0; k < 6; k++) { X[eB + B_A + k] = xs[k]; }
    for (var i = 1; i < NB; i++) {
      let b = bodyOff(i); let p = i32(M[b]); let ax = mld3(b + 4); let off = mbld3(eMB + MB_OFF + i * 3);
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
      if (fnPost < -1e-3) { X[af(AF_MODE, k)] = 0.0; changed = true; continue; }
      let ftP = afv(AF_FT, k) - X[af(AF_MT, k)] * (aw - an * n);
      let ftMag = length(ftP);
      let coneLim = acMu[k] * max(0.0, fnPost);
      let vp = afv(AF_VW, k) + dt * (aw + afv(AF_CW, k));
      let vtPostMag = length(vp - dot(vp, n) * n);
      if (mode == 1.0) {
        if (ftMag > coneLim + 1e-2) { X[af(AF_MODE, k)] = 2.0; X[af(AF_SLIM, k)] = coneLim; X[af(AF_SDEN, k)] = max(vtPostMag, 0.04); changed = true; }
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
    for (var j = 0; j < NJ; j++) {
      let rs = X[jr(JR_ROMS, j)];
      if (rs == 0.0) { continue; }
      if ((X[jr(JR_ROMR, j)] - X[jr(JR_ROMI, j)] * X[jr(JR_QDD, j)]) * rs < -1e-3) { X[jr(JR_ROMR, j)] = 0.0; X[jr(JR_ROMI, j)] = 0.0; X[jr(JR_ROMS, j)] = 0.0; changed = true; }
    }
    if (!changed) { break; }
  }
}

fn finishSubstep(dt: f32) {
  let gmu = C[eC + C_MU];
  fFootL = 0.0; fFootR = 0.0; fPalmL = 0.0; fPalmR = 0.0; fBack = 0.0; fOther = 0.0; fTotal = 0.0;
  for (var k = 0; k < nAc; k++) {
    let ci = i32(X[af(AF_CT, k)]);
    if (X[af(AF_MODE, k)] == 0.0) { S[eS + S_CSTK + ci] = 0.0; continue; }
    let aw = contactAccel(k);
    let n = afv(AF_N, k);
    let fnPos = max(0.0, X[af(AF_FNRHS, k)] - X[af(AF_MN, k)] * dot(aw, n));
    let vp = afv(AF_VW, k) + dt * (aw + afv(AF_CW, k));
    var s = afv(AF_DEFL, k) + dt * (vp - dot(vp, n) * n);
    s -= dot(s, n) * n;
    let maxS = (acMu[k] * fnPos) / max(1.0, X[af(AF_KT, k)]);
    let sMag = length(s);
    if (sMag > maxS && sMag > 1e-12) { s *= maxS / sMag; }
    S[eS + S_CDEF + ci * 3] = s.x; S[eS + S_CDEF + ci * 3 + 1] = s.y; S[eS + S_CDEF + ci * 3 + 2] = s.z;
    let ct = M_CT + ci * CS;
    let left = M[ct + 14] > 0.0;
    fTotal += fnPos;
    if (M[ct + 11] > 0.5) { if (left) { fFootL += fnPos; } else { fFootR += fnPos; } }
    else if (M[ct + 13] > 0.5) { if (left) { fPalmL += fnPos; } else { fPalmR += fnPos; } }
    else if (acMu[k] < gmu * 0.5) { fBack += fnPos; }
    else { fOther += fnPos; }
  }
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
  var nq = vec4f(qw * dq.x + qx * dqw + qy * dq.z - qz * dq.y, qw * dq.y - qx * dq.z + qy * dqw + qz * dq.x, qw * dq.z + qx * dq.y - qy * dq.x + qz * dqw, qw * dqw - qx * dq.x - qy * dq.y - qz * dq.z);
  let qn = length(nq);
  if (qn > 0.0) { nq /= qn; }
  S[eS + S_QUAT] = nq.x; S[eS + S_QUAT + 1] = nq.y; S[eS + S_QUAT + 2] = nq.z; S[eS + S_QUAT + 3] = nq.w;
  quatToRoot();
  let vbN = rotWT(0, vw1);
  S[eS + S_V0] = w1.x; S[eS + S_V0 + 1] = w1.y; S[eS + S_V0 + 2] = w1.z; S[eS + S_V0 + 3] = vbN.x; S[eS + S_V0 + 4] = vbN.y; S[eS + S_V0 + 5] = vbN.z;
  for (var j = 0; j < NJ; j++) {
    var qdd = X[jr(JR_QDD, j)];
    if (abs(qdd) > 6000.0) { clampCount += 1.0; qdd = clamp(qdd, -6000.0, 6000.0); }
    var qdn = S[eS + S_QD + j] + qdd * dt;
    if (abs(qdn) > 42.0) { clampCount += 1.0; qdn = clamp(qdn, -42.0, 42.0); }
    S[eS + S_QD + j] = qdn;
    S[eS + S_Q + j] += qdn * dt;
  }
  S[eS + S_TIME] += dt;
}

fn substep(dt: f32, firstSub: bool) {
  kinematics();
  let g = vec3f(C[eC + C_GRAV], C[eC + C_GRAV + 1], C[eC + C_GRAV + 2]);
  for (var i = 0; i < NB; i++) {
    let b = bodyOff(i);
    let io = eA + NB * 36 + i * 36;
    let vo = eB + B_V + i * 6; let po = eB + B_PAB + i * 6;
    let mco = eMB + MB_MCOM + i * 4;
    let mass = MB[mco];
    if (mass > 0.0) {
      let iOff = eMB + MB_I6 + i32(M[b + 11]) * 36;
      for (var k = 0; k < 36; k++) { XA[io + k] = MB[iOff + k]; }
      let f = mass * rotWT(i, g);
      let tq = cross(mbld3(mco + 1), f);
      var h: array<f32, 6>;
      for (var r = 0; r < 6; r++) {
        var s = 0.0;
        for (var c = 0; c < 6; c++) { s += XA[io + r * 6 + c] * X[vo + c]; }
        h[r] = s;
      }
      let w = ld3(vo); let vl = ld3(vo + 3);
      let ha = vec3f(h[0], h[1], h[2]); let hl = vec3f(h[3], h[4], h[5]);
      st3(po, cross(w, ha) + cross(vl, hl) - tq); st3(po + 3, cross(w, hl) - f);
    } else {
      for (var k = 0; k < 36; k++) { XA[io + k] = 0.0; }
      for (var k = 0; k < 6; k++) { X[po + k] = 0.0; }
    }
  }
  let ef = vec3f(C[eC + C_EXTF], C[eC + C_EXTF + 1], C[eC + C_EXTF + 2]);
  if (dot(ef, ef) > 0.0) { let fb = rotWT(0, ef); X[eB + B_PAB + 3] -= fb.x; X[eB + B_PAB + 4] -= fb.y; X[eB + B_PAB + 5] -= fb.z; }
  let hfl = vec3f(C[eC + C_HANDFL], C[eC + C_HANDFL + 1], C[eC + C_HANDFL + 2]);
  if (dot(hfl, hfl) > 0.0) { let fb = rotWT(B_HAND_L, hfl); let po = eB + B_PAB + B_HAND_L * 6; X[po + 3] -= fb.x; X[po + 4] -= fb.y; X[po + 5] -= fb.z; }
  let hfr = vec3f(C[eC + C_HANDFR], C[eC + C_HANDFR + 1], C[eC + C_HANDFR + 2]);
  if (dot(hfr, hfr) > 0.0) { let fb = rotWT(B_HAND_R, hfr); let po = eB + B_PAB + B_HAND_R * 6; X[po + 3] -= fb.x; X[po + 4] -= fb.y; X[po + 5] -= fb.z; }
  let rmode = C[eC + C_RAIL];
  if (rmode > 0.5) {
    let rx = C[eC + C_RAIL + 1]; let ry = C[eC + C_RAIL + 2]; let rz = C[eC + C_RAIL + 3];
    let rnx = C[eC + C_RAIL + 4]; let rnz = C[eC + C_RAIL + 5];
    let limbs = array<i32, 4>(B_HAND_L, B_HAND_R, B_ELBOW_L, B_ELBOW_R);
    for (var li = 0; li < 4; li++) {
      let bi = limbs[li];
      let pw = ld3(eB + B_PW + bi * 3);
      let vw = rotW(bi, ld3(eB + B_V + bi * 6 + 3));
      var fw = vec3f(0.0);
      if (rmode < 1.5) {
        let dN = (pw.x - rx) * rnx + (pw.z - rz) * rnz;
        let dY = pw.y - ry;
        let qN = max(0.0, dN); let qY = max(0.0, dY);
        let dist = sqrt(qN * qN + qY * qY);
        let pen = 0.055 - dist;
        if (pen > 0.0 && dN > -0.45 && dY > -0.35) {
          var n = vec3f(0.0, 1.0, 0.0);
          if (dist > 1e-5) { n = vec3f((qN / dist) * rnx, qY / dist, (qN / dist) * rnz); }
          else if (dN > dY) { n = vec3f(rnx, 0.0, rnz); }
          let vn = dot(vw, n);
          let fn_ = clamp(4200.0 * min(pen, 0.06) - 160.0 * vn, 0.0, 260.0);
          if (fn_ > 0.0) {
            let vt = vw - vn * n; let vtm = length(vt);
            let ftm = min(90.0 * vtm, 0.85 * fn_);
            let fts = select(0.0, -ftm / vtm, vtm > 1e-5);
            fw = fn_ * n + fts * vt;
          }
        }
      } else {
        let dx = pw.x - rx; let dz = pw.z - rz;
        let rDist = sqrt(dx * dx + dz * dz);
        let rMast = max(0.03, ry);
        let ux = select(1.0, dx / rDist, rDist > 1e-5); let uz = select(0.0, dz / rDist, rDist > 1e-5);
        let pen = (rMast + 0.045) - rDist;
        if (pen > 0.0) {
          let vn = vw.x * ux + vw.z * uz;
          let fn_ = clamp(4200.0 * min(pen, 0.06) - 160.0 * vn, 0.0, 260.0);
          fw += vec3f(fn_ * ux, 0.0, fn_ * uz);
        }
        if (li < 2 && rDist < rMast + 0.16 && pw.y > 0.70) {
          let gap = max(0.0, rDist - (rMast + 0.04));
          let gf = vec3f(-900.0 * gap * ux - 90.0 * vw.x, -90.0 * vw.y, -900.0 * gap * uz - 90.0 * vw.z);
          let gm = length(gf);
          fw += gf * select(1.0, 260.0 / gm, gm > 260.0);
        }
      }
      if (dot(fw, fw) > 0.0) {
        let fb = rotWT(bi, fw);
        let po = eB + B_PAB + bi * 6;
        X[po + 3] -= fb.x; X[po + 4] -= fb.y; X[po + 5] -= fb.z;
      }
    }
  }
  selfCollisions();
  collectContacts(dt);
  jointTissue(dt);
  muscles(dt, firstSub);
  solve(dt);
  finishSubstep(dt);
}

fn writeOut(f: array<f32, 7>, flags: vec4f, selfArmAvg: f32) {
  kinematics();
  for (var k = 0; k < 3; k++) { O[eO + O_POS + k] = S[eS + S_POS + k]; }
  for (var k = 0; k < 9; k++) { O[eO + O_R + k] = X[eB + B_RW + k]; }
  for (var k = 0; k < 6; k++) { O[eO + O_V0 + k] = S[eS + S_V0 + k]; }
  for (var j = 0; j < NJ; j++) { O[eO + O_Q + j] = S[eS + S_Q + j]; O[eO + O_QD + j] = S[eS + S_QD + j]; O[eO + O_TAU + j] = X[jr(JR_TAU, j)]; }
  for (var k = 0; k < 7; k++) { O[eO + O_F + k] = f[k]; }
  O[eO + O_FLAGS] = flags.x; O[eO + O_FLAGS + 1] = flags.y; O[eO + O_FLAGS + 2] = flags.z; O[eO + O_FLAGS + 3] = flags.w;
  O[eO + O_COM] = comW.x; O[eO + O_COM + 1] = comW.y; O[eO + O_COM + 2] = comW.z;
  O[eO + O_COMV] = comV.x; O[eO + O_COMV + 1] = comV.y; O[eO + O_COMV + 2] = comV.z;
  O[eO + O_CLAMP] = clampCount;
  for (var k = 0; k < NB * 3; k++) { O[eO + O_PW + k] = X[eB + B_PW + k]; }
  for (var k = 0; k < 9; k++) { O[eO + O_HR + k] = X[eB + B_RW + B_HEAD * 9 + k]; }
  for (var k = 0; k < 3; k++) { O[eO + O_HW + k] = X[eB + B_V + B_HEAD * 6 + k]; }
  let vfL = vec3f(X[eB + B_V + B_FOOT_L * 6 + 3], X[eB + B_V + B_FOOT_L * 6 + 4], X[eB + B_V + B_FOOT_L * 6 + 5]);
  let vfR = vec3f(X[eB + B_V + B_FOOT_R * 6 + 3], X[eB + B_V + B_FOOT_R * 6 + 4], X[eB + B_V + B_FOOT_R * 6 + 5]);
  O[eO + O_SLIP] = select(0.0, clamp(length(vfL) / 1.5, 0.0, 1.0), flags.x > 0.5);
  O[eO + O_SLIP + 1] = select(0.0, clamp(length(vfR) / 1.5, 0.0, 1.0), flags.y > 0.5);
  O[eO + O_SELF_ARM] = selfArmAvg;
}

@compute @workgroup_size(64) fn step(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.count) { return; }
  let e = i32(gid.x);
  eS = e * ST; eC = e * CT; eO = e * OU; eA = e * XAS; eB = e * XBS; eMB = e * MBS;
  if (C[eC + C_MU] < 0.0) { return; }
  let nSub = i32(params.nSub);
  let mRatio = MB[eMB + MB_HEAD + MB_H_MASS_RATIO];
  let fThr = 15.0 * mRatio; let pThr = 8.0 * mRatio;
  var f: array<f32, 7>;
  var flags = vec4f(0.0);
  var selfArmAcc = 0.0;
  clampCount = 0.0;
  for (var s = 0; s < nSub; s++) {
    substep(params.dt, s == 0);
    f[0] += fFootL; f[1] += fFootR; f[2] += fPalmL; f[3] += fPalmR; f[4] += fBack; f[5] += fOther; f[6] += fTotal;
    selfArmAcc += fSelfArm;
    flags = max(flags, vec4f(select(0.0, 1.0, fFootL > fThr), select(0.0, 1.0, fFootR > fThr), select(0.0, 1.0, fPalmL > pThr), select(0.0, 1.0, fPalmR > pThr)));
  }
  for (var k = 0; k < 7; k++) { f[k] /= f32(nSub); }
  writeOut(f, flags, selfArmAcc / f32(nSub));
}

// A body whose state was just rewritten: stand it on the ground (lowest skin point touching) and publish it.
@compute @workgroup_size(64) fn refresh(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= params.count) { return; }
  let e = i32(gid.x);
  eS = e * ST; eC = e * CT; eO = e * OU; eA = e * XAS; eB = e * XBS; eMB = e * MBS;
  if (S[eS + S_FRESH] < 0.5) { return; }
  kinematics();
  let sx = C[eC + C_SLOPE]; let sz = C[eC + C_SLOPE + 1]; let fy = C[eC + C_FLOOR_Y];
  var low = 1e9;
  for (var ci = 0; ci < NC; ci++) {
    let ct = M_CT + ci * CS; let bi = i32(M[ct]);
    let co = eMB + MB_CT + ci * 10;
    let wp = ld3(eB + B_PW + bi * 3) + rotW(bi, mbld3(co));
    low = min(low, wp.y - MB[co + 3] - (fy + sx * wp.x + sz * wp.z));
  }
  S[eS + S_POS + 1] += 0.0005 - low;
  S[eS + S_FRESH] = 0.0;
  kinematics();
  clampCount = 0.0;
  for (var j = 0; j < NJ; j++) { X[jr(JR_TAU, j)] = 0.0; }
  var f: array<f32, 7>;
  writeOut(f, vec4f(0.0), 0.0);
}
`;
}

export const HB_GPU_DEFAULT_DT = HB_SUBSTEP_DT;
