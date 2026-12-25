// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Workgroup-parallel (64 lanes per live actor) WebGPU musculoskeletal physics solver for real-time gameplay
// (js/human-musculo-gpu.js). Runs the exact same 65-segment, 104-DOF, 803-muscle, volumetric self-collision ABA
// physics as js/wgsl/human-body-physics.js (same bind group; model buffer appends compact static tables via
// humanBodyLiveModelData(model)), with:
//   - Automatic maximal-chain decomposition of the articulated tree (3 stages: 10 finger chains -> 3 upper limb/neck
//     chains -> 3 trunk/leg chains) so kinematics, backward ABA, and forward ABA execute in 3 syncs instead of 312
//     barriers, with zero global XA copies (XA holds only active contact impedance for the few touching bodies).
//   - Spline-only vs polyline-only muscle passes (797 spline lines run zero-spill register B-splines with zero warp
//     divergence; the 6 polyline lines run in a dedicated 6-lane helper).
//   - Compact group-joint sparse matrix B_jg (1,489 entries vs 4,141 line-joint entries, 4x lower max joint degree)
//     + De Pierro separable Hessian majorizer + exact over-relaxed line search for fast, accurate 64-lane poseTeacher.
import { HB_BS, HB_JS, HB_CS, HB_LS, HB_PS, HB_XS, HB_GS, HB_CAPS, HB_PAIRS, HB_CAPM, HB_MAX_POINTS } from '../human-body.js';
import { HB_ACCAP, HB_TAU_ACT, HB_TAU_DEACT, HB_VMAX, HB_FL_WIDTH, HB_ACT_MIN } from '../human-body-sim.js';
import { humanBodyGpuLayout, HB_MAX_LINE_JOINTS } from './human-body-physics.js';
import { humanMorphedBodyLayout, MB_H } from '../human-body-morph.js';

function buildLiveTables(model) {
  const L = humanBodyGpuLayout(model);
  const M = model.data;

  // 1. Separate spline lines (nr > 0) from polyline lines (nr == 0) to eliminate warp divergence & stack spills.
  const splineLines = [];
  const polyLines = [];
  for (let m = 0; m < L.NM; m++) {
    const nr = M[L.M_LINE + m * HB_LS + 13] | 0;
    if (nr > 0) splineLines.push(m); else polyLines.push(m);
  }

  // 2. Joint -> (line, lx) CSR for parallel torque & passive residual accumulation.
  const lineBuckets = Array.from({ length: L.NJ }, () => []);
  for (let m = 0; m < L.NM; m++) {
    const o = L.M_LINE + m * HB_LS, nj = M[o + 7] | 0, j0 = M[o + 8] | 0;
    for (let x = 0; x < nj; x++) {
      const lx = j0 + x;
      const j = (M[L.M_LJ + lx * HB_XS] | 0) - 1;
      lineBuckets[j].push(m * 8192 + lx);
    }
  }
  const jOff = new Float32Array(L.NJ + 1);
  const jCsr = new Float32Array(L.NX);
  let cur = 0;
  for (let j = 0; j < L.NJ; j++) {
    jOff[j] = cur;
    for (const packed of lineBuckets[j]) jCsr[cur++] = packed;
  }
  jOff[L.NJ] = cur;

  // 3. Compact group -> joint sparse matrix B_jg (1,489 entries vs 4,141 line entries; max joint degree 46 vs 184!).
  const gOff = new Float32Array(L.NG + 1);
  const gJ = [];
  const jgBuckets = Array.from({ length: L.NJ }, () => []);
  const lxToGe = new Float32Array(L.NX);
  lxToGe.fill(-1);
  for (let g = 0; g < L.NG; g++) {
    gOff[g] = gJ.length;
    const m0 = M[L.M_GRP + g] | 0, m1 = M[L.M_GRP + g + 1] | 0;
    const jMap = new Map();
    for (let m = m0; m < m1; m++) {
      const o = L.M_LINE + m * HB_LS;
      if (M[o + 10] <= 0.5) continue;
      const nj = M[o + 7] | 0, j0 = M[o + 8] | 0;
      for (let x = 0; x < nj; x++) {
        const lx = j0 + x;
        const j = (M[L.M_LJ + lx * HB_XS] | 0) - 1;
        let ge = jMap.get(j);
        if (ge == null) {
          ge = gJ.length;
          jMap.set(j, ge);
          gJ.push(j);
          // Pack (g, ge) as exact f32 integer: g * 4096 + ge (< 1.3M << 2^24).
          jgBuckets[j].push(g * 4096 + ge);
        }
        lxToGe[lx] = ge;
      }
    }
  }
  gOff[L.NG] = gJ.length;
  const nGe = gJ.length;
  if (nGe > L.NX || nGe >= 4096) throw new Error(`compact B_jg size ${nGe} exceeds capacity`);

  const jgOff = new Float32Array(L.NJ + 1);
  const jgCsr = new Float32Array(nGe);
  let jc = 0;
  for (let j = 0; j < L.NJ; j++) {
    jgOff[j] = jc;
    for (const packed of jgBuckets[j]) jgCsr[jc++] = packed;
  }
  jgOff[L.NJ] = jc;

  const base = M.length;
  const mJOff = base;
  const mJCsr = mJOff + jOff.length;
  const mGOff = mJCsr + jCsr.length;
  const mGJ = mGOff + gOff.length;
  const mJGOff = mGJ + nGe;
  const mJGCsr = mJGOff + jgOff.length;
  const mLxGe = mJGCsr + jgCsr.length;
  const mSpline = mLxGe + lxToGe.length;
  const mPoly = mSpline + splineLines.length;
  const totalLen = mPoly + Math.max(1, polyLines.length);

  return {
    nGe, nSpline: splineLines.length, nPoly: polyLines.length,
    mJOff, mJCsr, mGOff, mGJ, mJGOff, mJGCsr, mLxGe, mSpline, mPoly, totalLen,
    jOff, jCsr, gOff, gJ, jgOff, jgCsr, lxToGe, splineLines, polyLines,
  };
}

/** Builds the live GPU model buffer: canonical model.data + compact CSR & group-joint tables. */
export function humanBodyLiveModelData(model) {
  const t = buildLiveTables(model);
  const out = new Float32Array(t.totalLen);
  out.set(model.data, 0);
  out.set(t.jOff, t.mJOff);
  out.set(t.jCsr, t.mJCsr);
  out.set(t.gOff, t.mGOff);
  for (let i = 0; i < t.nGe; i++) out[t.mGJ + i] = t.gJ[i];
  out.set(t.jgOff, t.mJGOff);
  out.set(t.jgCsr, t.mJGCsr);
  out.set(t.lxToGe, t.mLxGe);
  for (let i = 0; i < t.nSpline; i++) out[t.mSpline + i] = t.splineLines[i];
  for (let i = 0; i < t.nPoly; i++) out[t.mPoly + i] = t.polyLines[i];
  return { data: out, tables: t };
}

export function humanBodyPhysicsLiveWgsl(model) {
  const L = humanBodyGpuLayout(model);
  const B = humanMorphedBodyLayout(model);
  if (Math.max(...model.lines.map((l) => l.nJoints)) > HB_MAX_LINE_JOINTS) {
    throw new Error('a muscle line spans more joints than the shader allows');
  }
  const T = buildLiveTables(model);

  // Automatic maximal-chain decomposition of the articulated body tree.
  const NB = L.NB;
  const children = Array.from({ length: NB }, () => []);
  for (let i = 1; i < NB; i++) children[model.bodies[i].parent].push(i);
  const chains = [];
  const rootChildChains = [];
  const buildChain = (start, stage, parentChain) => {
    const bodies = [start];
    let c = start;
    while (children[c].length === 1) { c = children[c][0]; bodies.push(c); }
    const id = chains.length;
    chains.push({ id, stage, bodies, childChains: [] });
    if (parentChain >= 0) chains[parentChain].childChains.push(id);
    else rootChildChains.push(id);
    for (const ch of children[c]) buildChain(ch, stage + 1, id);
  };
  for (const ch of children[0]) buildChain(ch, 0, -1);

  const nChains = chains.length;
  const maxStage = chains.reduce((a, c) => Math.max(a, c.stage), 0);
  const stgOff = new Int32Array(maxStage + 2);
  const stgCh = new Int32Array(nChains);
  let sc = 0;
  for (let s = 0; s <= maxStage; s++) {
    stgOff[s] = sc;
    for (const c of chains) if (c.stage === s) stgCh[sc++] = c.id;
  }
  stgOff[maxStage + 1] = sc;
  if (Math.max(...Array.from({ length: maxStage + 1 }, (_, s) => stgOff[s + 1] - stgOff[s])) > 64) {
    throw new Error('tree stage exceeds 64 parallel chains');
  }

  const chBOff = new Int32Array(nChains + 1);
  const chBody = new Int32Array(NB - 1);
  const chCOff = new Int32Array(nChains + 1);
  const chChildList = [];
  let bc = 0;
  for (let c = 0; c < nChains; c++) {
    chBOff[c] = bc;
    for (const bi of chains[c].bodies) chBody[bc++] = bi;
    chCOff[c] = chChildList.length;
    for (const ch of chains[c].childChains) chChildList.push(ch);
  }
  chBOff[nChains] = bc;
  chCOff[nChains] = chChildList.length;
  if (chChildList.length === 0) chChildList.push(0);

  const consts = Object.entries(L).map(([k, v]) => `const ${k}: i32 = ${v};`).join('\n');
  const f = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));
  const iArr = (a) => `array<i32, ${a.length}>(${Array.from(a).join(',')})`;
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
const M_JOFF: i32 = ${T.mJOff}; const M_JCSR: i32 = ${T.mJCsr};
const M_GOFF: i32 = ${T.mGOff}; const M_GJ: i32 = ${T.mGJ};
const M_JGOFF: i32 = ${T.mJGOff}; const M_JGCSR: i32 = ${T.mJGCsr};
const M_LXGE: i32 = ${T.mLxGe};
const M_SPLINE: i32 = ${T.mSpline}; const NSPLINE: i32 = ${T.nSpline};
const M_POLY: i32 = ${T.mPoly}; const NPOLY: i32 = ${T.nPoly};
const NGE: i32 = ${T.nGe};
const BS: i32 = ${HB_BS}; const JS: i32 = ${HB_JS}; const CS: i32 = ${HB_CS}; const LS: i32 = ${HB_LS}; const PS: i32 = ${HB_PS}; const XS: i32 = ${HB_XS};
const CAPS: i32 = ${HB_CAPS}; const PAIRS: i32 = ${HB_PAIRS}; const CAPM: i32 = ${HB_CAPM};
const ACCAP: i32 = ${HB_ACCAP}; const MAXP: i32 = ${HB_MAX_POINTS}; const GS: i32 = ${HB_GS};
const JR_PASSR: i32 = 0; const JR_PASSI: i32 = 1; const JR_ROMR: i32 = 2; const JR_ROMI: i32 = 3; const JR_ROMS: i32 = 4; const JR_QDD: i32 = 5; const JR_TAU: i32 = 6; const JR_RES: i32 = 7; const JR_TPAS: i32 = 8;
const AF_BODY: i32 = 0; const AF_CT: i32 = 1; const AF_MODE: i32 = 2; const AF_SLIM: i32 = 3; const AF_SDEN: i32 = 4;
const AF_L: i32 = 5; const AF_N: i32 = 8; const AF_NB: i32 = 11; const AF_VW: i32 = 14; const AF_CW: i32 = 17; const AF_DEFL: i32 = 20;
const AF_FNRHS: i32 = 23; const AF_MN: i32 = 24; const AF_FT: i32 = 25; const AF_MT: i32 = 28; const AF_KT: i32 = 29;
const TAU_ACT: f32 = ${f(HB_TAU_ACT)}; const TAU_DEACT: f32 = ${f(HB_TAU_DEACT)}; const VMAX: f32 = ${f(HB_VMAX)}; const FL_WIDTH: f32 = ${f(HB_FL_WIDTH)}; const ACT_MIN: f32 = ${f(HB_ACT_MIN)};
const PE_DEN: f32 = 53.598150033144236;
const NCH: i32 = ${nChains};
const MAX_STAGE: i32 = ${maxStage};
const ROOT_CH_COUNT: i32 = ${rootChildChains.length};
const STG_OFF = ${iArr(stgOff)};
const STG_CH = ${iArr(stgCh)};
const CH_BOFF = ${iArr(chBOff)};
const CH_BODY = ${iArr(chBody)};
const CH_COFF = ${iArr(chCOff)};
const CH_CHILD = ${iArr(chChildList)};
const ROOT_CH = ${iArr(rootChildChains)};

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

// Workgroup SRAM (~12.0 KB total, strictly within WebGPU 16 KB guaranteed minimum).
var<workgroup> wgNAc: atomic<u32>;
var<workgroup> wgChanged: atomic<u32>;
var<workgroup> wgNSelf: atomic<u32>;
var<workgroup> wgSelfB: array<vec2<i32>, 32>;
var<workgroup> wgSelfFA: array<vec3f, 32>;
var<workgroup> wgSelfTA: array<vec3f, 32>;
var<workgroup> wgSelfFB: array<vec3f, 32>;
var<workgroup> wgSelfTB: array<vec3f, 32>;
var<workgroup> wgSelfArmFn: array<f32, 32>;
var<workgroup> wgAcMu: array<f32, ${HB_ACCAP}>;
var<workgroup> wgAcCtd: array<f32, ${HB_ACCAP}>;
var<workgroup> wgHasCt: array<u32, ${L.NB}>;
var<workgroup> wgPropI: array<f32, ${nChains * 36}>;
var<workgroup> wgPropP: array<f32, ${nChains * 6}>;
var<workgroup> wgRes: array<f32, ${L.NJ}>;
var<workgroup> wgRowL1: array<f32, ${L.NJ}>;
var<workgroup> wgBd: array<f32, ${L.NJ}>;
var<workgroup> wgMaj: array<f32, ${L.NG}>;
var<workgroup> wgStep: array<f32, ${L.NG}>;
var<workgroup> wgRed: array<vec2f, 64>;
var<workgroup> wgAlpha: f32;
var<workgroup> wgComS: array<vec4f, 64>;
var<workgroup> wgComV: array<vec4f, 64>;
var<workgroup> wgComW: vec3f;
var<workgroup> wgComVel: vec3f;
var<workgroup> wgClamp: f32;
var<workgroup> wgSelfArmAcc: f32;
var<workgroup> wgF: array<f32, 7>;
var<workgroup> wgFlags: vec4f;
var<workgroup> wgCond: u32;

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

fn kinChain(chId: i32) {
  let b0 = CH_BOFF[chId]; let b1 = CH_BOFF[chId + 1];
  for (var idx = b0; idx < b1; idx++) {
    let i = CH_BODY[idx];
    let b = bodyOff(i);
    let p = i32(M[b]);
    let off = mbld3(eMB + MB_OFF + i * 3); let ax = mld3(b + 4);
    let qj = S[eS + S_Q + i - 1]; let qdj = S[eS + S_QD + i - 1];
    let c = cos(qj); let s = sin(qj); let t = 1.0 - c;
    let e0 = t * ax.x * ax.x + c;            let e1 = t * ax.x * ax.y + s * ax.z; let e2 = t * ax.x * ax.z - s * ax.y;
    let e3 = t * ax.x * ax.y - s * ax.z;     let e4 = t * ax.y * ax.y + c;        let e5 = t * ax.y * ax.z + s * ax.x;
    let e6 = t * ax.x * ax.z + s * ax.y;     let e7 = t * ax.y * ax.z - s * ax.x; let e8 = t * ax.z * ax.z + c;
    let e = eB + B_RIP + i * 9;
    X[e] = e0; X[e + 1] = e1; X[e + 2] = e2; X[e + 3] = e3; X[e + 4] = e4; X[e + 5] = e5; X[e + 6] = e6; X[e + 7] = e7; X[e + 8] = e8;
    let rp = eB + B_RW + p * 9; let rc = eB + B_RW + i * 9;
    let p0 = X[rp]; let p1 = X[rp + 1]; let p2 = X[rp + 2];
    let p3 = X[rp + 3]; let p4 = X[rp + 4]; let p5 = X[rp + 5];
    let p6 = X[rp + 6]; let p7 = X[rp + 7]; let p8 = X[rp + 8];
    X[rc]     = p0 * e0 + p1 * e1 + p2 * e2; X[rc + 1] = p0 * e3 + p1 * e4 + p2 * e5; X[rc + 2] = p0 * e6 + p1 * e7 + p2 * e8;
    X[rc + 3] = p3 * e0 + p4 * e1 + p5 * e2; X[rc + 4] = p3 * e3 + p4 * e4 + p5 * e5; X[rc + 5] = p3 * e6 + p4 * e7 + p5 * e8;
    X[rc + 6] = p6 * e0 + p7 * e1 + p8 * e2; X[rc + 7] = p6 * e3 + p7 * e4 + p8 * e5; X[rc + 8] = p6 * e6 + p7 * e7 + p8 * e8;
    let pwOff = vec3f(p0 * off.x + p1 * off.y + p2 * off.z, p3 * off.x + p4 * off.y + p5 * off.z, p6 * off.x + p7 * off.y + p8 * off.z);
    st3(eB + B_PW + i * 3, ld3(eB + B_PW + p * 3) + pwOff);
    let pw = ld3(eB + B_V + p * 6); let pv = ld3(eB + B_V + p * 6 + 3);
    let sl = pv + cross(pw, off);
    let jw = ax * qdj;
    let cw = vec3f(e0 * pw.x + e1 * pw.y + e2 * pw.z, e3 * pw.x + e4 * pw.y + e5 * pw.z, e6 * pw.x + e7 * pw.y + e8 * pw.z) + jw;
    let cv = vec3f(e0 * sl.x + e1 * sl.y + e2 * sl.z, e3 * sl.x + e4 * sl.y + e5 * sl.z, e6 * sl.x + e7 * sl.y + e8 * sl.z);
    st3(eB + B_V + i * 6, cw); st3(eB + B_V + i * 6 + 3, cv);
    st3(eB + B_CB + i * 6, cross(cw, jw)); st3(eB + B_CB + i * 6 + 3, cross(cv, jw));
  }
}

fn kinematicsWg(lane: i32) {
  if (lane == 0) {
    quatToRoot();
    X[eB + B_PW] = S[eS + S_POS]; X[eB + B_PW + 1] = S[eS + S_POS + 1]; X[eB + B_PW + 2] = S[eS + S_POS + 2];
    for (var k = 0; k < 6; k++) { X[eB + B_V + k] = S[eS + S_V0 + k]; }
  }
  workgroupBarrier();
  for (var stg = 0; stg <= MAX_STAGE; stg++) {
    let s0 = STG_OFF[stg]; let s1 = STG_OFF[stg + 1];
    if (lane < s1 - s0) { kinChain(STG_CH[s0 + lane]); }
    workgroupBarrier();
  }
  var cs = vec3f(0.0); var cvs = vec3f(0.0);
  for (var i = lane; i < NB; i += 64) {
    let mco = eMB + MB_MCOM + i * 4;
    let mass = MB[mco];
    if (mass <= 0.0) { continue; }
    let lc = mbld3(mco + 1);
    cs += mass * (ld3(eB + B_PW + i * 3) + rotW(i, lc));
    let w = ld3(eB + B_V + i * 6); let vl = ld3(eB + B_V + i * 6 + 3);
    cvs += mass * rotW(i, vl + cross(w, lc));
  }
  wgComS[lane] = vec4f(cs, 0.0); wgComV[lane] = vec4f(cvs, 0.0);
  workgroupBarrier();
  if (lane < 32) { wgComS[lane] += wgComS[lane + 32]; wgComV[lane] += wgComV[lane + 32]; }
  workgroupBarrier();
  if (lane < 16) { wgComS[lane] += wgComS[lane + 16]; wgComV[lane] += wgComV[lane + 16]; }
  workgroupBarrier();
  if (lane == 0) {
    var ts = vec3f(0.0); var tv = vec3f(0.0);
    for (var k = 0; k < 16; k++) { ts += wgComS[k].xyz; tv += wgComV[k].xyz; }
    let invTotM = 1.0 / max(MB[eMB + MB_HEAD + MB_H_MASS], 1e-4);
    wgComW = ts * invTotM; wgComVel = tv * invTotM;
  }
  workgroupBarrier();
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

fn selfCollisionsWg(lane: i32) {
  if (lane == 0) { atomicStore(&wgNSelf, 0u); }
  workgroupBarrier();
  for (var pi = lane; pi < NPAIR; pi += 64) {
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
    let isArmBody = (regA == 1 && (regB == 2 || regB == 3)) || (regB == 1 && (regA == 2 || regA == 3));
    let vt = rv - vn * sn; let vtMag = length(vt);
    let cTang = 38.0 * mEff * min(1.0, min(pen, 0.05) / 0.004);
    let ftMag = min(cTang * vtMag, 0.25 * fnSelf);
    let fts = select(0.0, -ftMag / vtMag, vtMag > 1e-5);
    let fw = fnSelf * sn + fts * vt;
    let fAb = rotWT(bA, fw); let tAb = cross(lA, fAb);
    let fBb = rotWT(bB, -fw); let tBb = cross(lB, fBb);
    let idx = atomicAdd(&wgNSelf, 1u);
    if (idx < 32u) {
      wgSelfB[idx] = vec2<i32>(bA, bB);
      wgSelfFA[idx] = fAb; wgSelfTA[idx] = tAb;
      wgSelfFB[idx] = fBb; wgSelfTB[idx] = tBb;
      wgSelfArmFn[idx] = select(0.0, fnSelf, isArmBody);
    }
  }
  workgroupBarrier();
  if (lane == 0) {
    let nS = min(atomicLoad(&wgNSelf), 32u);
    for (var k = 0u; k < nS; k++) {
      let bA = wgSelfB[k].x; let bB = wgSelfB[k].y;
      let poA = eB + B_PAB + bA * 6;
      X[poA] -= wgSelfTA[k].x; X[poA + 1] -= wgSelfTA[k].y; X[poA + 2] -= wgSelfTA[k].z;
      X[poA + 3] -= wgSelfFA[k].x; X[poA + 4] -= wgSelfFA[k].y; X[poA + 5] -= wgSelfFA[k].z;
      let poB = eB + B_PAB + bB * 6;
      X[poB] -= wgSelfTB[k].x; X[poB + 1] -= wgSelfTB[k].y; X[poB + 2] -= wgSelfTB[k].z;
      X[poB + 3] -= wgSelfFB[k].x; X[poB + 4] -= wgSelfFB[k].y; X[poB + 5] -= wgSelfFB[k].z;
      wgSelfArmAcc += wgSelfArmFn[k];
    }
  }
  workgroupBarrier();
}

fn collectContactsWg(lane: i32, dt: f32) {
  if (lane == 0) { atomicStore(&wgNAc, 0u); }
  workgroupBarrier();
  let sx = C[eC + C_SLOPE]; let sz = C[eC + C_SLOPE + 1]; let fy = C[eC + C_FLOOR_Y];
  let n = normalize(vec3f(-sx, 1.0, -sz));
  let gmu = C[eC + C_MU];
  for (var ci = lane; ci < NC; ci += 64) {
    let ct = M_CT + ci * CS;
    let bi = i32(M[ct]);
    let co = eMB + MB_CT + ci * 10;
    let locC = mbld3(co);
    let wp = ld3(eB + B_PW + bi * 3) + rotW(bi, locC);
    let radius = MB[co + 3];
    let pen = radius + n.y * ((fy + sx * wp.x + sz * wp.z) - wp.y);
    if (pen <= 0.0) { S[eS + S_CSTK + ci] = 0.0; continue; }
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
    let ku = atomicAdd(&wgNAc, 1u);
    if (ku >= u32(ACCAP)) { continue; }
    let k = i32(ku);
    let effMu = select(gmu, gmu * 0.28, M[ct + 15] > 0.5 && M[ct + 13] < 0.5);
    var s = vec3f(0.0);
    if (S[eS + S_CSTK + ci] != 0.0) {
      s = vec3f(S[eS + S_CDEF + ci * 3], S[eS + S_CDEF + ci * 3 + 1], S[eS + S_CDEF + ci * 3 + 2]);
      s -= dot(s, n) * n;
    } else {
      S[eS + S_CSTK + ci] = 1.0;
      S[eS + S_CDEF + ci * 3] = 0.0; S[eS + S_CDEF + ci * 3 + 1] = 0.0; S[eS + S_CDEF + ci * 3 + 2] = 0.0;
    }
    X[af(AF_BODY, k)] = f32(bi); X[af(AF_CT, k)] = f32(ci); X[af(AF_MODE, k)] = 1.0; X[af(AF_SLIM, k)] = effMu * fnRhs; X[af(AF_SDEN, k)] = 0.0;
    X[af(AF_L, k)] = ls.x; X[af(AF_L + 1, k)] = ls.y; X[af(AF_L + 2, k)] = ls.z;
    X[af(AF_N, k)] = n.x; X[af(AF_N + 1, k)] = n.y; X[af(AF_N + 2, k)] = n.z;
    X[af(AF_NB, k)] = nb.x; X[af(AF_NB + 1, k)] = nb.y; X[af(AF_NB + 2, k)] = nb.z;
    X[af(AF_VW, k)] = vw.x; X[af(AF_VW + 1, k)] = vw.y; X[af(AF_VW + 2, k)] = vw.z;
    X[af(AF_CW, k)] = cw.x; X[af(AF_CW + 1, k)] = cw.y; X[af(AF_CW + 2, k)] = cw.z;
    X[af(AF_DEFL, k)] = s.x; X[af(AF_DEFL + 1, k)] = s.y; X[af(AF_DEFL + 2, k)] = s.z;
    X[af(AF_FNRHS, k)] = fnRhs; X[af(AF_MN, k)] = mn; X[af(AF_KT, k)] = MB[co + 8];
    wgAcMu[k] = effMu; wgAcCtd[k] = MB[co + 9];
  }
  workgroupBarrier();
}

fn jointTissueWg(lane: i32, dt: f32) {
  for (var j = lane; j < NJ; j += 64) {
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
  workgroupBarrier();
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
struct Spline1D { idx: vec3<i32>, w: vec3f, dw: vec3f };
fn splineAxis(tkRaw: f32, n: i32) -> Spline1D {
  let top = n - 1;
  let tk = clamp(tkRaw, 0.0, f32(top));
  let i = min(top, i32(floor(tk + 0.5)));
  let f = tk - f32(i);
  var w = vec3f(0.5 * (0.5 - f) * (0.5 - f), 0.75 - f * f, 0.5 * (0.5 + f) * (0.5 + f));
  var dw = vec3f(f - 0.5, -2.0 * f, f + 0.5);
  if (i == 0) { w.z -= w.x; w.x *= 2.0; dw.z -= dw.x; dw.x *= 2.0; }
  if (i == top) { w.x -= w.z; w.z *= 2.0; dw.x -= dw.z; dw.z *= 2.0; }
  return Spline1D(vec3<i32>(max(0, i - 1), i, min(top, i + 1)), w, dw);
}
fn routeSpline(off: i32, nd: i32, n: vec3<i32>, t: vec3f) -> vec4f {
  let a0 = splineAxis(t.x, n.x);
  if (nd == 1) {
    let y = vec3f(M[off + a0.idx.x], M[off + a0.idx.y], M[off + a0.idx.z]);
    return vec4f(dot(y, a0.dw), 0.0, 0.0, dot(y, a0.w));
  }
  let a1 = splineAxis(t.y, n.y);
  let n1 = n.y;
  if (nd == 2) {
    var out = vec4f(0.0);
    for (var a = 0; a < 3; a++) {
      let row = off + a0.idx[a] * n1;
      let y = vec3f(M[row + a1.idx.x], M[row + a1.idx.y], M[row + a1.idx.z]);
      let sw = dot(y, a1.w); let sdw = dot(y, a1.dw);
      out += vec4f(a0.dw[a] * sw, a0.w[a] * sdw, 0.0, a0.w[a] * sw);
    }
    return out;
  }
  let a2 = splineAxis(t.z, n.z);
  let n2 = n.z;
  var out = vec4f(0.0);
  for (var a = 0; a < 3; a++) {
    let wa = a0.w[a]; let dwa = a0.dw[a]; let ia = a0.idx[a] * n1;
    for (var b = 0; b < 3; b++) {
      let wb = a1.w[b]; let dwb = a1.dw[b]; let base = off + (ia + a1.idx[b]) * n2;
      let y = vec3f(M[base + a2.idx.x], M[base + a2.idx.y], M[base + a2.idx.z]);
      let sw = dot(y, a2.w); let sdw = dot(y, a2.dw);
      out += vec4f(dwa * wb * sw, wa * dwb * sw, wa * wb * sdw, wa * wb * sw);
    }
  }
  return out;
}

fn finishLineHill(m: i32, o: i32, len: f32, lenDot: f32, armSum: f32) {
  let loM = eMB + MB_LINE + m * 4;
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
  X[ln] = isMuscle * fmax * fl * muscleFV(vf) * cosP;
  X[ln + 1] = fmax * fp * cosP;
  X[ln + 2] = isMuscle * share * fmax * fl * muscleFVSlope(vf) / (lopt * VMAX);
  X[ln + 3] = share * fmax * fpS / lopt;
  X[ln + 4] = lenDot; X[ln + 5] = armSum;
}

fn evalPolyLine(m: i32) {
  var pt: array<vec3f, ${HB_MAX_POINTS}>; var su: array<vec3f, ${HB_MAX_POINTS}>;
  let o = M_LINE + m * LS;
  let np = i32(M[o + 5]); let p0 = i32(M[o + 6]); let nj = i32(M[o + 7]); let j0 = i32(M[o + 8]);
  let polyOff = i32(M[M_POLYMAP + m]);
  var len = 0.0; var lenDot = 0.0; var armSum = 0.0;
  for (var i = 0; i < np; i++) {
    let po = M_PT + (p0 + i) * PS; let b = i32(M[po]);
    let lp = select(mld3(po + 1), mbld3(eMB + MB_POLY + (polyOff + i) * 3), polyOff >= 0);
    pt[i] = ld3(eB + B_PW + b * 3) + rotW(b, lp);
  }
  for (var i = 0; i + 1 < np; i++) {
    let d = pt[i + 1] - pt[i]; let dl = max(length(d), 1e-9);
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
  finishLineHill(m, o, len, lenDot, armSum);
}

fn musclesWg(lane: i32, dt: f32) {
  // 1a. All 797 B-spline muscle lines in pure register mode (zero polyline stack spill, zero warp divergence!).
  for (var si = lane; si < NSPLINE; si += 64) {
    let m = i32(M[M_SPLINE + si]);
    let o = M_LINE + m * LS;
    let lenScale = MB[eMB + MB_LINE + m * 4 + 3];
    let nj = i32(M[o + 7]); let j0 = i32(M[o + 8]);
    var len = M[o + 11]; var lenDot = 0.0; var armSum = 0.0;
    let r0 = i32(M[o + 12]); let nr = i32(M[o + 13]);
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
    finishLineHill(m, o, len, lenDot, armSum);
  }
  // 1b. The 6 polyline lines in a dedicated branch isolated from the 797 spline lines.
  for (var pi = lane; pi < NPOLY; pi += 64) { evalPolyLine(i32(M[M_POLY + pi])); }
  workgroupBarrier();

  // 2. Compact group-joint poseTeacher (1,489 entries vs 4,141; max joint degree 46 vs 184) + De Pierro majorizer!
  if (lane == 0) { wgCond = select(0u, 1u, C[eC + C_MODE] > 0.5); }
  let teach = workgroupUniformLoad(&wgCond) != 0u;
  if (teach) {
    let stiff = C[eC + C_STIFF];
    let effort = 0.002;
    // Build compact B_jg into X[eB + B_TB + 0..NGE-1] (one contiguous pass per group, zero atomics!).
    for (var g = lane; g < NG; g += 64) {
      let ge0 = i32(M[M_GOFF + g]); let ge1 = i32(M[M_GOFF + g + 1]);
      for (var ge = ge0; ge < ge1; ge++) { X[eB + B_TB + ge] = 0.0; }
      let m0 = i32(M[M_GRP + g]); let m1 = i32(M[M_GRP + g + 1]);
      for (var m = m0; m < m1; m++) {
        let o = M_LINE + m * LS;
        if (M[o + 10] <= 0.5) { continue; }
        let capLine = X[eB + B_LN + m * 6];
        let nj = i32(M[o + 7]); let j0 = i32(M[o + 8]);
        for (var x = 0; x < nj; x++) {
          let lx = j0 + x;
          let ge = i32(M[M_LXGE + lx]);
          let j = i32(M[M_LJ + lx * XS]) - 1;
          X[eB + B_TB + ge] += -X[eB + B_ARM + lx] * capLine / MB[eMB + MB_TEACH + j * 3 + 2];
        }
      }
    }
    workgroupBarrier();

    // Compute initial residual wgRes[j] (with passive lines + current S_TEXC) and row L1 norm wgRowL1[j] in parallel.
    for (var j = lane; j < NJ; j += 64) {
      let t = eMB + MB_TEACH + j * 3;
      let cap = MB[t + 2];
      let want = stiff * MB[t] * (C[eC + C_EXC + j] - S[eS + S_Q + j]) - sqrt(max(0.05, stiff)) * MB[t + 1] * S[eS + S_QD + j];
      var rv = -want / cap;
      let e0 = i32(M[M_JOFF + j]); let e1 = i32(M[M_JOFF + j + 1]);
      for (var k = e0; k < e1; k++) {
        let pk = i32(M[M_JCSR + k]);
        let m = pk >> 13; let lx = pk & 8191;
        rv += (-X[eB + B_ARM + lx] * X[eB + B_LN + m * 6 + 1]) / cap;
      }
      var l1 = 0.0;
      let je0 = i32(M[M_JGOFF + j]); let je1 = i32(M[M_JGOFF + j + 1]);
      for (var k = je0; k < je1; k++) {
        let pk = i32(M[M_JGCSR + k]);
        let g = pk >> 12; let ge = pk & 4095;
        let b = X[eB + B_TB + ge];
        rv += b * S[eS + S_TEXC + g];
        l1 += abs(b);
      }
      wgRes[j] = rv;
      wgRowL1[j] = l1;
    }
    workgroupBarrier();

    // Precompute tightened De Pierro majorizer wgMaj[g] = 0.25 * sum_j |B_jg| * rowL1[j] + 0.75 * sum_j B_jg^2 + effort.
    for (var g = lane; g < NG; g += 64) {
      let ge0 = i32(M[M_GOFF + g]); let ge1 = i32(M[M_GOFF + g + 1]);
      var maj = 0.0; var col = 0.0;
      for (var ge = ge0; ge < ge1; ge++) {
        let b = X[eB + B_TB + ge];
        let j = i32(M[M_GJ + ge]);
        maj += abs(b) * wgRowL1[j];
        col += b * b;
      }
      wgMaj[g] = 0.25 * maj + 0.75 * col + effort + 1e-12;
    }
    workgroupBarrier();

    // 12 iterations of preconditioned projected gradient with exact optimal line search.
    for (var it = 0; it < 12; it++) {
      var num = 0.0; var den = 0.0;
      for (var g = lane; g < NG; g += 64) {
        let ge0 = i32(M[M_GOFF + g]); let ge1 = i32(M[M_GOFF + g + 1]);
        var gr = 0.0;
        for (var ge = ge0; ge < ge1; ge++) {
          gr += X[eB + B_TB + ge] * wgRes[i32(M[M_GJ + ge])];
        }
        let old = S[eS + S_TEXC + g];
        let targetA = clamp(old - (gr + effort * old) / wgMaj[g], ACT_MIN, 1.0);
        let d = targetA - old;
        wgStep[g] = d;
        num -= effort * old * d;
        den += effort * d * d;
      }
      workgroupBarrier();
      for (var j = lane; j < NJ; j += 64) {
        var bd = 0.0;
        let je0 = i32(M[M_JGOFF + j]); let je1 = i32(M[M_JGOFF + j + 1]);
        for (var k = je0; k < je1; k++) {
          let pk = i32(M[M_JGCSR + k]);
          bd += X[eB + B_TB + (pk & 4095)] * wgStep[pk >> 12];
        }
        wgBd[j] = bd;
        num -= wgRes[j] * bd;
        den += bd * bd;
      }
      wgRed[lane] = vec2f(num, den);
      workgroupBarrier();
      if (lane < 32) { wgRed[lane] += wgRed[lane + 32]; }
      workgroupBarrier();
      if (lane < 16) { wgRed[lane] += wgRed[lane + 16]; }
      workgroupBarrier();
      if (lane == 0) {
        var tot = vec2f(0.0);
        for (var k = 0; k < 16; k++) { tot += wgRed[k]; }
        wgAlpha = select(0.0, clamp(tot.x / tot.y, 0.0, 1.0), tot.y > 1e-12);
      }
      workgroupBarrier();
      let alpha = wgAlpha;
      if (alpha > 0.0) {
        for (var g = lane; g < NG; g += 64) { S[eS + S_TEXC + g] = clamp(S[eS + S_TEXC + g] + alpha * wgStep[g], ACT_MIN, 1.0); }
        for (var j = lane; j < NJ; j += 64) { wgRes[j] += alpha * wgBd[j]; }
      }
      workgroupBarrier();
    }
  }

  // 3. Activation update + joint torque accumulation in 64-lane parallel.
  let aRise = 1.0 - exp(-dt / TAU_ACT); let aFall = 1.0 - exp(-dt / TAU_DEACT);
  for (var g = lane; g < NG; g += 64) {
    var e = C[eC + C_EXC + g];
    if (teach) { e = S[eS + S_TEXC + g]; }
    e = clamp(e, ACT_MIN, 1.0);
    let a = S[eS + S_ACT + g];
    S[eS + S_ACT + g] = a + (e - a) * select(aFall, aRise, e > a);
  }
  workgroupBarrier();
  for (var j = lane; j < NJ; j += 64) {
    var pr = X[jr(JR_PASSR, j)];
    var tau = X[jr(JR_TAU, j)];
    var pi = X[jr(JR_PASSI, j)];
    let e0 = i32(M[M_JOFF + j]); let e1 = i32(M[M_JOFF + j + 1]);
    for (var k = e0; k < e1; k++) {
      let pk = i32(M[M_JCSR + k]);
      let m = pk >> 13; let lx = pk & 8191;
      let o = M_LINE + m * LS;
      let ln = eB + B_LN + m * 6;
      let act = S[eS + S_ACT + i32(M[o])];
      let force = act * X[ln] + X[ln + 1];
      let cDamp = act * X[ln + 2]; let kPass = X[ln + 3]; let lenDot = X[ln + 4]; let armSum = X[ln + 5];
      let r = X[eB + B_ARM + lx];
      pr += -r * force - dt * kPass * r * lenDot;
      tau += -r * force;
      pi += (dt * cDamp + dt * dt * kPass) * abs(r) * armSum;
    }
    X[jr(JR_PASSR, j)] = pr;
    X[jr(JR_TAU, j)] = tau;
    X[jr(JR_PASSI, j)] = pi;
  }
  workgroupBarrier();
}

fn contactAccel(k: i32) -> vec3f {
  let bi = i32(X[af(AF_BODY, k)]);
  let ls = afv(AF_L, k);
  return rotW(bi, ld3(eB + B_A + bi * 6 + 3) + cross(ld3(eB + B_A + bi * 6), ls));
}

fn backChain(chId: i32) {
  var Ia: array<f32, 36>;
  var pa: array<f32, 6>;
  for (var k = 0; k < 36; k++) { Ia[k] = 0.0; }
  for (var k = 0; k < 6; k++) { pa[k] = 0.0; }
  let c0 = CH_COFF[chId]; let c1 = CH_COFF[chId + 1];
  for (var ck = c0; ck < c1; ck++) {
    let ch = CH_CHILD[ck];
    let iOff = ch * 36; let pOff = ch * 6;
    for (var k = 0; k < 36; k++) { Ia[k] += wgPropI[iOff + k]; }
    for (var k = 0; k < 6; k++) { pa[k] += wgPropP[pOff + k]; }
  }
  let b0 = CH_BOFF[chId]; let b1 = CH_BOFF[chId + 1];
  for (var idx = b1 - 1; idx >= b0; idx--) {
    let i = CH_BODY[idx];
    let b = bodyOff(i);
    let ax = mld3(b + 4); let off = mbld3(eMB + MB_OFF + i * 3);
    let j = i - 1;
    if (MB[eMB + MB_MCOM + i * 4] > 0.0) {
      let ioM = eMB + MB_I6 + i32(M[b + 11]) * 36;
      for (var k = 0; k < 36; k++) { Ia[k] += MB[ioM + k]; }
    }
    if (wgHasCt[i] != 0u) {
      let io = eA + i * 36;
      for (var k = 0; k < 36; k++) { Ia[k] += XA[io + k]; }
    }
    let vo = eB + B_PA + i * 6;
    for (var k = 0; k < 6; k++) { pa[k] += X[vo + k]; }

    var u: array<f32, 6>;
    let uo = eB + B_U + i * 6;
    for (var r = 0; r < 6; r++) {
      let r6 = r * 6;
      let ur = Ia[r6] * ax.x + Ia[r6 + 1] * ax.y + Ia[r6 + 2] * ax.z;
      u[r] = ur; X[uo + r] = ur;
    }
    let Di = ax.x * u[0] + ax.y * u[1] + ax.z * u[2] + MB[eMB + MB_JOINT + j * 4 + 3] + X[jr(JR_PASSI, j)] + X[jr(JR_ROMI, j)];
    X[eB + B_D + i] = Di;
    let invD = 1.0 / Di;
    let ui = (X[jr(JR_PASSR, j)] + X[jr(JR_ROMR, j)]) - (ax.x * pa[0] + ax.y * pa[1] + ax.z * pa[2]);
    X[eB + B_UU + i] = ui;
    let uOverD = ui * invD;

    var tmp: array<f32, 36>;
    for (var r = 0; r < 6; r++) {
      let urInv = u[r] * invD;
      let r6 = r * 6;
      for (var c = 0; c < 6; c++) { tmp[r6 + c] = Ia[r6 + c] - urInv * u[c]; }
    }
    let cbo = eB + B_CB + i * 6;
    var cb: array<f32, 6>;
    for (var k = 0; k < 6; k++) { cb[k] = X[cbo + k]; }
    var pe: array<f32, 6>;
    for (var r = 0; r < 6; r++) {
      let r6 = r * 6;
      pe[r] = pa[r] + u[r] * uOverD + tmp[r6] * cb[0] + tmp[r6 + 1] * cb[1] + tmp[r6 + 2] * cb[2] + tmp[r6 + 3] * cb[3] + tmp[r6 + 4] * cb[4] + tmp[r6 + 5] * cb[5];
    }

    let e = eB + B_RIP + i * 9;
    let e0 = X[e]; let e1 = X[e + 1]; let e2 = X[e + 2]; let e3 = X[e + 3]; let e4 = X[e + 4]; let e5 = X[e + 5]; let e6 = X[e + 6]; let e7 = X[e + 7]; let e8 = X[e + 8];
    let fp = vec3f(e0 * pe[3] + e3 * pe[4] + e6 * pe[5], e1 * pe[3] + e4 * pe[4] + e7 * pe[5], e2 * pe[3] + e5 * pe[4] + e8 * pe[5]);
    let ta = vec3f(e0 * pe[0] + e3 * pe[1] + e6 * pe[2], e1 * pe[0] + e4 * pe[1] + e7 * pe[2], e2 * pe[0] + e5 * pe[1] + e8 * pe[2]) + cross(off, fp);
    pa[0] = ta.x; pa[1] = ta.y; pa[2] = ta.z; pa[3] = fp.x; pa[4] = fp.y; pa[5] = fp.z;

    for (var col = 0; col < 6; col++) {
      var ma = vec3f(0.0); var ml = vec3f(0.0);
      if (col < 3) {
        if (col == 0) { ma = vec3f(e0, e3, e6); } else if (col == 1) { ma = vec3f(e1, e4, e7); } else { ma = vec3f(e2, e5, e8); }
        var ea = vec3f(0.0); ea[col] = 1.0;
        let rv = cross(ea, off);
        ml = vec3f(e0 * rv.x + e1 * rv.y + e2 * rv.z, e3 * rv.x + e4 * rv.y + e5 * rv.z, e6 * rv.x + e7 * rv.y + e8 * rv.z);
      } else {
        if (col == 3) { ml = vec3f(e0, e3, e6); } else if (col == 4) { ml = vec3f(e1, e4, e7); } else { ml = vec3f(e2, e5, e8); }
      }
      var w: array<f32, 6>;
      for (var r = 0; r < 6; r++) {
        let r6 = r * 6;
        w[r] = tmp[r6] * ma.x + tmp[r6 + 1] * ma.y + tmp[r6 + 2] * ma.z + tmp[r6 + 3] * ml.x + tmp[r6 + 4] * ml.y + tmp[r6 + 5] * ml.z;
      }
      let fl = vec3f(e0 * w[3] + e3 * w[4] + e6 * w[5], e1 * w[3] + e4 * w[4] + e7 * w[5], e2 * w[3] + e5 * w[4] + e8 * w[5]);
      let fa = vec3f(e0 * w[0] + e3 * w[1] + e6 * w[2], e1 * w[0] + e4 * w[1] + e7 * w[2], e2 * w[0] + e5 * w[1] + e8 * w[2]) + cross(off, fl);
      Ia[col] = fa.x; Ia[6 + col] = fa.y; Ia[12 + col] = fa.z;
      Ia[18 + col] = fl.x; Ia[24 + col] = fl.y; Ia[30 + col] = fl.z;
    }
  }
  let outI = chId * 36; let outP = chId * 6;
  for (var k = 0; k < 36; k++) { wgPropI[outI + k] = Ia[k]; }
  for (var k = 0; k < 6; k++) { wgPropP[outP + k] = pa[k]; }
}

fn fwdChain(chId: i32) {
  let b0 = CH_BOFF[chId]; let b1 = CH_BOFF[chId + 1];
  for (var idx = b0; idx < b1; idx++) {
    let i = CH_BODY[idx];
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
}

fn solveWg(lane: i32, dt: f32) {
  let maxIter = i32(params.maxIter);
  let nAc = min(i32(atomicLoad(&wgNAc)), ACCAP);
  for (var iter = 0; iter < maxIter; iter++) {
    for (var i = lane; i < NB; i += 64) { wgHasCt[i] = 0u; }
    for (var k = lane; k < NB * 6; k += 64) { X[eB + B_PA + k] = X[eB + B_PAB + k]; }
    workgroupBarrier();
    if (lane == 0) {
      for (var k = 0; k < nAc; k++) {
        let mode = X[af(AF_MODE, k)];
        if (mode == 0.0) { continue; }
        let bi = i32(X[af(AF_BODY, k)]);
        let n = afv(AF_N, k); let vw = afv(AF_VW, k); let cw = afv(AF_CW, k); let defl = afv(AF_DEFL, k);
        let vn = dot(vw, n); let vt = vw - vn * n;
        let cn = dot(cw, n); let ctv = cw - cn * n;
        var ft: vec3f; var mt: f32;
        if (mode == 1.0) {
          let kt = X[af(AF_KT, k)]; let ctD = wgAcCtd[k];
          mt = dt * ctD + dt * dt * kt;
          ft = -kt * (defl + dt * vt) - ctD * vt - mt * ctv;
        } else {
          let maxFt = max(0.0, X[af(AF_SLIM, k)]);
          let vtMag = length(vt);
          let sden = X[af(AF_SDEN, k)];
          let denom = max(max(sden, vtMag), 0.04);
          if (vtMag > 1e-4 || sden > 0.0) {
            let cSlide = maxFt / denom; mt = dt * cSlide; ft = -cSlide * vt - mt * ctv;
          } else {
            let sMag = length(defl); mt = dt * wgAcCtd[k];
            if (sMag > 1e-8) { ft = (-maxFt / sMag) * defl - mt * ctv; } else { ft = -wgAcCtd[k] * vt; }
          }
        }
        X[af(AF_FT, k)] = ft.x; X[af(AF_FT + 1, k)] = ft.y; X[af(AF_FT + 2, k)] = ft.z; X[af(AF_MT, k)] = mt;
        let fb = rotWT(bi, X[af(AF_FNRHS, k)] * n + ft);
        let ls = afv(AF_L, k);
        let tq = cross(ls, fb);
        let fo = eB + B_PA + bi * 6;
        X[fo] -= tq.x; X[fo + 1] -= tq.y; X[fo + 2] -= tq.z; X[fo + 3] -= fb.x; X[fo + 4] -= fb.y; X[fo + 5] -= fb.z;
        let io = eA + bi * 36;
        if (wgHasCt[bi] == 0u) {
          for (var z = 0; z < 36; z++) { XA[io + z] = 0.0; }
          wgHasCt[bi] = 1u;
        }
        addContactImpedance(io, ls, afv(AF_NB, k), X[af(AF_MN, k)], mt);
      }
    }
    workgroupBarrier();

    for (var stg = MAX_STAGE; stg >= 0; stg--) {
      let s0 = STG_OFF[stg]; let s1 = STG_OFF[stg + 1];
      if (lane < s1 - s0) { backChain(STG_CH[s0 + lane]); }
      workgroupBarrier();
    }

    if (lane == 0) {
      var Ia: array<f32, 36>; var pa: array<f32, 6>;
      let io0 = eMB + MB_I6 + i32(M[bodyOff(0) + 11]) * 36;
      for (var k = 0; k < 36; k++) { Ia[k] = MB[io0 + k]; }
      if (wgHasCt[0] != 0u) { for (var k = 0; k < 36; k++) { Ia[k] += XA[eA + k]; } }
      for (var k = 0; k < 6; k++) { pa[k] = X[eB + B_PA + k]; }
      for (var rk = 0; rk < ROOT_CH_COUNT; rk++) {
        let ch = ROOT_CH[rk];
        let iOff = ch * 36; let pOff = ch * 6;
        for (var k = 0; k < 36; k++) { Ia[k] += wgPropI[iOff + k]; }
        for (var k = 0; k < 6; k++) { pa[k] += wgPropP[pOff + k]; }
      }
      var L0: array<f32, 36>;
      for (var i = 0; i < 6; i++) {
        for (var j = 0; j <= i; j++) {
          var sum = Ia[i * 6 + j];
          for (var k = 0; k < j; k++) { sum -= L0[i * 6 + k] * L0[j * 6 + k]; }
          if (i == j) { L0[i * 6 + j] = sqrt(max(sum, 1e-12)); } else { L0[i * 6 + j] = sum / L0[j * 6 + j]; }
        }
      }
      var y: array<f32, 6>; var xs: array<f32, 6>;
      for (var i = 0; i < 6; i++) {
        var sum = -pa[i];
        for (var k = 0; k < i; k++) { sum -= L0[i * 6 + k] * y[k]; }
        y[i] = sum / L0[i * 6 + i];
      }
      for (var i = 5; i >= 0; i--) {
        var sum = y[i];
        for (var k = i + 1; k < 6; k++) { sum -= L0[k * 6 + i] * xs[k]; }
        xs[i] = sum / L0[i * 6 + i];
      }
      for (var k = 0; k < 6; k++) { X[eB + B_A + k] = xs[k]; }
      atomicStore(&wgChanged, 0u);
    }
    workgroupBarrier();

    for (var stg = 0; stg <= MAX_STAGE; stg++) {
      let s0 = STG_OFF[stg]; let s1 = STG_OFF[stg + 1];
      if (lane < s1 - s0) { fwdChain(STG_CH[s0 + lane]); }
      workgroupBarrier();
    }
    if (iter == maxIter - 1) { break; }

    for (var k = lane; k < nAc; k += 64) {
      let mode = X[af(AF_MODE, k)];
      if (mode == 0.0) { continue; }
      let aw = contactAccel(k);
      let n = afv(AF_N, k);
      let an = dot(aw, n);
      let fnPost = X[af(AF_FNRHS, k)] - X[af(AF_MN, k)] * an;
      if (fnPost < -1e-3) { X[af(AF_MODE, k)] = 0.0; atomicStore(&wgChanged, 1u); continue; }
      let ftP = afv(AF_FT, k) - X[af(AF_MT, k)] * (aw - an * n);
      let ftMag = length(ftP);
      let coneLim = wgAcMu[k] * max(0.0, fnPost);
      let vp = afv(AF_VW, k) + dt * (aw + afv(AF_CW, k));
      let vtPostMag = length(vp - dot(vp, n) * n);
      if (mode == 1.0) {
        if (ftMag > coneLim + 1e-2) { X[af(AF_MODE, k)] = 2.0; X[af(AF_SLIM, k)] = coneLim; X[af(AF_SDEN, k)] = max(vtPostMag, 0.04); atomicStore(&wgChanged, 1u); }
      } else {
        let nextDenom = max(vtPostMag, 0.04);
        let slim = X[af(AF_SLIM, k)]; let sden = X[af(AF_SDEN, k)];
        if (ftMag > coneLim + 0.05 || abs(slim - coneLim) > max(0.25, 0.01 * coneLim) || abs(sden - nextDenom) > 0.02 * nextDenom) {
          if (iter >= 5) { X[af(AF_SLIM, k)] = min(coneLim, 0.5 * (slim + coneLim)); X[af(AF_SDEN, k)] = max(sden, nextDenom); }
          else { X[af(AF_SLIM, k)] = coneLim; X[af(AF_SDEN, k)] = nextDenom; }
          atomicStore(&wgChanged, 1u);
        }
      }
    }
    for (var j = lane; j < NJ; j += 64) {
      let rs = X[jr(JR_ROMS, j)];
      if (rs == 0.0) { continue; }
      if ((X[jr(JR_ROMR, j)] - X[jr(JR_ROMI, j)] * X[jr(JR_QDD, j)]) * rs < -1e-3) {
        X[jr(JR_ROMR, j)] = 0.0; X[jr(JR_ROMI, j)] = 0.0; X[jr(JR_ROMS, j)] = 0.0;
        atomicStore(&wgChanged, 1u);
      }
    }
    workgroupBarrier();
    if (lane == 0) { wgCond = atomicLoad(&wgChanged); }
    if (workgroupUniformLoad(&wgCond) == 0u) { break; }
  }
}

fn finishSubstepWg(lane: i32, dt: f32) {
  let gmu = C[eC + C_MU];
  let nAc = min(i32(atomicLoad(&wgNAc)), ACCAP);
  if (lane == 0) {
    var fFootL = 0.0; var fFootR = 0.0; var fPalmL = 0.0; var fPalmR = 0.0; var fBack = 0.0; var fOther = 0.0; var fTotal = 0.0;
    for (var k = 0; k < nAc; k++) {
      let ci = i32(X[af(AF_CT, k)]);
      if (X[af(AF_MODE, k)] == 0.0) { S[eS + S_CSTK + ci] = 0.0; continue; }
      let aw = contactAccel(k);
      let n = afv(AF_N, k);
      let fnPos = max(0.0, X[af(AF_FNRHS, k)] - X[af(AF_MN, k)] * dot(aw, n));
      let vp = afv(AF_VW, k) + dt * (aw + afv(AF_CW, k));
      var s = afv(AF_DEFL, k) + dt * (vp - dot(vp, n) * n);
      s -= dot(s, n) * n;
      let maxS = (wgAcMu[k] * fnPos) / max(1.0, X[af(AF_KT, k)]);
      let sMag = length(s);
      if (sMag > maxS && sMag > 1e-12) { s *= maxS / sMag; }
      S[eS + S_CDEF + ci * 3] = s.x; S[eS + S_CDEF + ci * 3 + 1] = s.y; S[eS + S_CDEF + ci * 3 + 2] = s.z;
      let ct = M_CT + ci * CS;
      let left = M[ct + 14] > 0.0;
      fTotal += fnPos;
      if (M[ct + 11] > 0.5) { if (left) { fFootL += fnPos; } else { fFootR += fnPos; } }
      else if (M[ct + 13] > 0.5) { if (left) { fPalmL += fnPos; } else { fPalmR += fnPos; } }
      else if (wgAcMu[k] < gmu * 0.5) { fBack += fnPos; }
      else { fOther += fnPos; }
    }
    let mRatio = MB[eMB + MB_HEAD + MB_H_MASS_RATIO];
    let fThr = 15.0 * mRatio; let pThr = 8.0 * mRatio;
    wgF[0] += fFootL; wgF[1] += fFootR; wgF[2] += fPalmL; wgF[3] += fPalmR; wgF[4] += fBack; wgF[5] += fOther; wgF[6] += fTotal;
    wgFlags = max(wgFlags, vec4f(select(0.0, 1.0, fFootL > fThr), select(0.0, 1.0, fFootR > fThr), select(0.0, 1.0, fPalmL > pThr), select(0.0, 1.0, fPalmR > pThr)));

    let w0 = vec3f(S[eS + S_V0], S[eS + S_V0 + 1], S[eS + S_V0 + 2]);
    let vb0 = vec3f(S[eS + S_V0 + 3], S[eS + S_V0 + 4], S[eS + S_V0 + 5]);
    var al: array<f32, 6>;
    for (var k = 0; k < 6; k++) {
      al[k] = X[eB + B_A + k];
      if (abs(al[k]) > 2500.0) { wgClamp += 1.0; al[k] = clamp(al[k], -2500.0, 2500.0); }
    }
    let vw0 = rotW(0, vb0);
    let awRoot = rotW(0, vec3f(al[3], al[4], al[5]) + cross(w0, vb0));
    var vw1 = vw0 + awRoot * dt;
    let vLin = length(vw1);
    if (vLin > 30.0) { wgClamp += 1.0; vw1 *= 30.0 / vLin; }
    let np = vec3f(S[eS + S_POS], S[eS + S_POS + 1], S[eS + S_POS + 2]) + 0.5 * (vw0 + vw1) * dt;
    S[eS + S_POS] = np.x; S[eS + S_POS + 1] = np.y; S[eS + S_POS + 2] = np.z;
    var w1 = w0 + vec3f(al[0], al[1], al[2]) * dt;
    let wSpd = length(w1);
    if (wSpd > 40.0) { wgClamp += 1.0; w1 *= 40.0 / wSpd; }
    let wm = 0.5 * (w0 + w1);
    let wmMag = length(wm);
    let halfAng = 0.5 * wmMag * dt;
    let dqw = cos(halfAng);
    let dqS = select(0.5 * dt, sin(halfAng) / wmMag, wmMag > 1e-10);
    let dq = wm * dqS;
    let qx = S[eS + S_QUAT]; let qy = S[eS + S_QUAT + 1]; let qz = S[eS + S_QUAT + 2]; let qw = S[eS + S_QUAT + 3];
    var nq = vec4f(qw * dq.x + qx * dqw + qy * dq.z - qz * dq.y, qw * dq.y - qx * dq.z + qy * dqw + qz * dq.x, qw * dq.z + qx * dq.y - qy * dq.x + qz * dqw, qw * dqw - qx * dq.x - qy * dq.y - qz * dq.z);
    let qn = length(nq);
    if (qn > 0.0) { nq /= qn; }
    S[eS + S_QUAT] = nq.x; S[eS + S_QUAT + 1] = nq.y; S[eS + S_QUAT + 2] = nq.z; S[eS + S_QUAT + 3] = nq.w;
    quatToRoot();
    let vbN = rotWT(0, vw1);
    S[eS + S_V0] = w1.x; S[eS + S_V0 + 1] = w1.y; S[eS + S_V0 + 2] = w1.z; S[eS + S_V0 + 3] = vbN.x; S[eS + S_V0 + 4] = vbN.y; S[eS + S_V0 + 5] = vbN.z;
    S[eS + S_TIME] += dt;
  }
  for (var j = lane; j < NJ; j += 64) {
    var qdd = X[jr(JR_QDD, j)];
    if (abs(qdd) > 6000.0) { qdd = clamp(qdd, -6000.0, 6000.0); }
    var qdn = S[eS + S_QD + j] + qdd * dt;
    if (abs(qdn) > 42.0) { qdn = clamp(qdn, -42.0, 42.0); }
    S[eS + S_QD + j] = qdn;
    S[eS + S_Q + j] += qdn * dt;
  }
  workgroupBarrier();
}

fn substepWg(lane: i32, dt: f32) {
  kinematicsWg(lane);
  let g = vec3f(C[eC + C_GRAV], C[eC + C_GRAV + 1], C[eC + C_GRAV + 2]);
  for (var i = lane; i < NB; i += 64) {
    let b = bodyOff(i);
    let vo = eB + B_V + i * 6; let po = eB + B_PAB + i * 6;
    let mco = eMB + MB_MCOM + i * 4;
    let mass = MB[mco];
    if (mass > 0.0) {
      let ioM = eMB + MB_I6 + i32(M[b + 11]) * 36;
      let f = mass * rotWT(i, g);
      let tq = cross(mbld3(mco + 1), f);
      var h: array<f32, 6>;
      for (var r = 0; r < 6; r++) {
        let r6 = ioM + r * 6;
        h[r] = MB[r6] * X[vo] + MB[r6 + 1] * X[vo + 1] + MB[r6 + 2] * X[vo + 2] + MB[r6 + 3] * X[vo + 3] + MB[r6 + 4] * X[vo + 4] + MB[r6 + 5] * X[vo + 5];
      }
      let w = ld3(vo); let vl = ld3(vo + 3);
      let ha = vec3f(h[0], h[1], h[2]); let hl = vec3f(h[3], h[4], h[5]);
      st3(po, cross(w, ha) + cross(vl, hl) - tq); st3(po + 3, cross(w, hl) - f);
    } else {
      for (var k = 0; k < 6; k++) { X[po + k] = 0.0; }
    }
  }
  workgroupBarrier();
  if (lane == 0) {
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
  }
  workgroupBarrier();
  selfCollisionsWg(lane);
  collectContactsWg(lane, dt);
  jointTissueWg(lane, dt);
  musclesWg(lane, dt);
  solveWg(lane, dt);
  finishSubstepWg(lane, dt);
}

fn writeOutWg(lane: i32, invSub: f32) {
  kinematicsWg(lane);
  if (lane == 0) {
    for (var k = 0; k < 3; k++) { O[eO + O_POS + k] = S[eS + S_POS + k]; }
    for (var k = 0; k < 9; k++) { O[eO + O_R + k] = X[eB + B_RW + k]; }
    for (var k = 0; k < 6; k++) { O[eO + O_V0 + k] = S[eS + S_V0 + k]; }
    for (var k = 0; k < 7; k++) { O[eO + O_F + k] = wgF[k] * invSub; }
    O[eO + O_FLAGS] = wgFlags.x; O[eO + O_FLAGS + 1] = wgFlags.y; O[eO + O_FLAGS + 2] = wgFlags.z; O[eO + O_FLAGS + 3] = wgFlags.w;
    O[eO + O_COM] = wgComW.x; O[eO + O_COM + 1] = wgComW.y; O[eO + O_COM + 2] = wgComW.z;
    O[eO + O_COMV] = wgComVel.x; O[eO + O_COMV + 1] = wgComVel.y; O[eO + O_COMV + 2] = wgComVel.z;
    for (var k = 0; k < 9; k++) { O[eO + O_HR + k] = X[eB + B_RW + B_HEAD * 9 + k]; }
    for (var k = 0; k < 3; k++) { O[eO + O_HW + k] = X[eB + B_V + B_HEAD * 6 + k]; }
    let vfL = vec3f(X[eB + B_V + B_FOOT_L * 6 + 3], X[eB + B_V + B_FOOT_L * 6 + 4], X[eB + B_V + B_FOOT_L * 6 + 5]);
    let vfR = vec3f(X[eB + B_V + B_FOOT_R * 6 + 3], X[eB + B_V + B_FOOT_R * 6 + 4], X[eB + B_V + B_FOOT_R * 6 + 5]);
    O[eO + O_SLIP] = select(0.0, clamp(length(vfL) / 1.5, 0.0, 1.0), wgFlags.x > 0.5);
    O[eO + O_SLIP + 1] = select(0.0, clamp(length(vfR) / 1.5, 0.0, 1.0), wgFlags.y > 0.5);
    O[eO + O_SELF_ARM] = wgSelfArmAcc * invSub;
    O[eO + O_CLAMP] = wgClamp;
  }
  for (var j = lane; j < NJ; j += 64) {
    O[eO + O_Q + j] = S[eS + S_Q + j]; O[eO + O_QD + j] = S[eS + S_QD + j]; O[eO + O_TAU + j] = X[jr(JR_TAU, j)];
  }
  for (var k = lane; k < NB * 3; k += 64) { O[eO + O_PW + k] = X[eB + B_PW + k]; }
  workgroupBarrier();
}

@compute @workgroup_size(64) fn step(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) lid: u32) {
  if (wid.x >= params.count) { return; }
  let e = i32(wid.x);
  let lane = i32(lid);
  eS = e * ST; eC = e * CT; eO = e * OU; eA = e * XAS; eB = e * XBS; eMB = e * MBS;
  if (lane == 0) { wgCond = select(0u, 1u, C[eC + C_MU] < 0.0); }
  if (workgroupUniformLoad(&wgCond) != 0u) { return; }
  let nSub = i32(params.nSub);
  if (lane == 0) {
    for (var k = 0; k < 7; k++) { wgF[k] = 0.0; }
    wgFlags = vec4f(0.0);
    wgClamp = 0.0;
    wgSelfArmAcc = 0.0;
  }
  workgroupBarrier();
  for (var s = 0; s < nSub; s++) {
    substepWg(lane, params.dt);
  }
  writeOutWg(lane, 1.0 / f32(nSub));
}

@compute @workgroup_size(64) fn refresh(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) lid: u32) {
  if (wid.x >= params.count) { return; }
  let e = i32(wid.x);
  let lane = i32(lid);
  eS = e * ST; eC = e * CT; eO = e * OU; eA = e * XAS; eB = e * XBS; eMB = e * MBS;
  if (lane == 0) { wgCond = select(0u, 1u, S[eS + S_FRESH] < 0.5); }
  if (workgroupUniformLoad(&wgCond) != 0u) { return; }
  kinematicsWg(lane);
  if (lane == 0) {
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
    for (var k = 0; k < 7; k++) { wgF[k] = 0.0; }
    wgFlags = vec4f(0.0);
    wgClamp = 0.0;
    wgSelfArmAcc = 0.0;
  }
  workgroupBarrier();
  kinematicsWg(lane);
  for (var j = lane; j < NJ; j += 64) { X[jr(JR_TAU, j)] = 0.0; }
  workgroupBarrier();
  writeOutWg(lane, 1.0);
}
`;
}
