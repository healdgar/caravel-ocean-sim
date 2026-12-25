// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// GPU reset-time compute pass `musculoMorphBody`: evaluates the EXACT shared Layer-1 Osteology +
// Layer-2 Soft Tissue deformation field imported directly from js/wgsl/human-morph.js (zero hardcoded
// per-part multipliers, zero per-substep morph cost!) and bakes one complete per-actor morphed-body
// record MB[e] (<= 4 storage buffers) used identically by human-body-physics.js & human-body-physics-live.js.
import { HB_BS, HB_JS, HB_CS, HB_LS, HB_PS, HB_CAPS, HB_SEGS, HB_CAPM } from '../human-body.js';
import { HUMAN_MORPH_WGSL } from './human-morph.js';
import { humanBodyGpuLayout } from './human-body-physics.js';
import {
  HUMAN_BIO_STRIDE,
  HUMAN_BIO_PAD_OFF,
  HUMAN_MORPH_OBS_DIM,
  HUMAN_FEMALE_CANON_SCALE,
  MB_H,
  humanMorphedBodyLayout,
} from '../human-body-morph.js';

const hbmFArr = (a) => `array<f32, ${a.length}>(${Array.from(a, (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v))).join(', ')})`;

/**
 * Generates the `musculoMorphBody` WGSL compute shader (64 lanes per actor, runs only when S_FRESH > 0.5).
 * When `epBioLayout` is provided (for human-gym.js), BIO is read from `EP[e * epStride + epBioOff]` and
 * `MB_HEAD[0..7]` + `MB_OBS[0..22]` are mirrored into `EP[e * epStride + epMbHeadOff]` so `score`/`observe`
 * need ZERO extra storage buffers!
 */
export function humanBodyMorphWgsl(model, epBioLayout = null) {
  const L = humanBodyGpuLayout(model);
  const B = humanMorphedBodyLayout(model);
  const bHead = model.segBody[model.json.segments.findIndex((s) => s.name === 'head')];
  const jAbdL = model.jointIndex('upperarm_l.abduct');
  const jAbdR = model.jointIndex('upperarm_r.abduct');
  const inStride = epBioLayout ? epBioLayout.epStride : HUMAN_BIO_STRIDE;
  const inOff = epBioLayout ? epBioLayout.epBioOff : 0;
  const writeEpHead = Boolean(epBioLayout);
  const epMbHeadOff = epBioLayout ? epBioLayout.epMbHeadOff : 0;
  const epMbObsOff = epBioLayout ? epBioLayout.epMbObsOff : 0;

  return /* wgsl */`
${HUMAN_MORPH_WGSL}

struct MorphParams { count: u32, forceAll: u32, pad0: u32, pad1: u32 };
@group(0) @binding(0) var<uniform> mp: MorphParams;
@group(0) @binding(1) var<storage, read> M: array<f32>;
@group(0) @binding(2) var<storage, read_write> BIO_BUF: array<f32>;
@group(0) @binding(3) var<storage, read> S: array<f32>;
@group(0) @binding(4) var<storage, read_write> MB: array<f32>;

const NB: i32 = ${L.NB}; const NJ: i32 = ${L.NJ}; const NC: i32 = ${L.NC}; const NM: i32 = ${L.NM};
const NCAP: i32 = ${L.NCAP}; const NPAIR: i32 = ${L.NPAIR}; const NSEG: i32 = ${L.NSEG};
const ST: i32 = ${L.ST}; const S_FRESH: i32 = ${L.S_FRESH};
const M_BODY: i32 = ${L.M_BODY}; const M_JOINT: i32 = ${L.M_JOINT}; const M_CT: i32 = ${L.M_CT};
const M_LINE: i32 = ${L.M_LINE}; const M_PT: i32 = ${L.M_PT}; const M_TEACH: i32 = ${L.M_TEACH};
const M_CAP: i32 = ${L.M_CAP}; const M_PAIR: i32 = ${L.M_PAIR};
const M_SEG: i32 = ${L.M_SEG}; const M_CAPM: i32 = ${L.M_CAPM}; const M_POLYMAP: i32 = ${L.M_POLYMAP};
const BS: i32 = ${HB_BS}; const JS: i32 = ${HB_JS}; const CS: i32 = ${HB_CS}; const LS: i32 = ${HB_LS};
const PS: i32 = ${HB_PS}; const CAPS: i32 = ${HB_CAPS}; const SEGS: i32 = ${HB_SEGS}; const CAPM: i32 = ${HB_CAPM};

const MB_HEAD: i32 = ${B.MB_HEAD}; const MB_OFF: i32 = ${B.MB_OFF}; const MB_MCOM: i32 = ${B.MB_MCOM};
const MB_I6: i32 = ${B.MB_I6}; const MB_JOINT: i32 = ${B.MB_JOINT}; const MB_CT: i32 = ${B.MB_CT};
const MB_CAP: i32 = ${B.MB_CAP}; const MB_LINE: i32 = ${B.MB_LINE}; const MB_POLY: i32 = ${B.MB_POLY};
const MB_TEACH: i32 = ${B.MB_TEACH}; const MB_OBS: i32 = ${B.MB_OBS}; const MBS: i32 = ${B.MBS};
const BIO_IN_STRIDE: i32 = ${inStride}; const BIO_IN_OFF: i32 = ${inOff};
const BIO_PAD_OFF: i32 = ${HUMAN_BIO_PAD_OFF};
const MORPH_OBS_DIM: i32 = ${HUMAN_MORPH_OBS_DIM};
const FEMALE_SCALE: f32 = ${HUMAN_FEMALE_CANON_SCALE};
const CANON_STAND_HEAD: f32 = ${Number(model.standHeadY || 1.5649).toFixed(6)};
const B_HEAD_SEG: i32 = ${bHead};
const J_ABD_L: i32 = ${jAbdL}; const J_ABD_R: i32 = ${jAbdR};
const Q_ANAT = ${hbmFArr(Float32Array.from(model.anatomicalPose))};

// Workgroup SRAM (~5.5 KB, strictly within WebGPU 16 KB minimum).
var<workgroup> wgRun: u32;
var<workgroup> wgBio: array<f32, ${HUMAN_BIO_STRIDE}>;
var<workgroup> wgCenW: array<vec3f, ${L.NSEG}>;
var<workgroup> wgCenM: array<vec3f, ${L.NSEG}>;
var<workgroup> wgDetB: array<f32, ${L.NSEG}>;
var<workgroup> wgDetS: array<f32, ${L.NSEG}>;
var<workgroup> wgMScale: array<f32, ${L.NSEG}>;
var<workgroup> wgMassSum: array<f32, 64>;
var<workgroup> wgFmax0: array<f32, 64>;
var<workgroup> wgFmaxM: array<f32, 64>;
var<workgroup> wgTotMass: f32;
var<workgroup> wgMassRatio: f32;
var<workgroup> wgStrengthRatio: f32;

fn makeBioStruct() -> HumanBiometricsGPU {
  return HumanBiometricsGPU(
    vec4f(wgBio[0], wgBio[1], wgBio[2], wgBio[3]),
    vec4f(wgBio[4], wgBio[5], wgBio[6], wgBio[7]),
    vec4f(wgBio[8], wgBio[9], wgBio[10], wgBio[11]),
    vec4f(wgBio[12], wgBio[13], wgBio[14], wgBio[15]),
    vec4f(wgBio[16], wgBio[17], wgBio[18], wgBio[19]),
    vec4f(wgBio[20], wgBio[21], wgBio[22], wgBio[23]),
    vec4f(wgBio[24], wgBio[25], wgBio[26], wgBio[27]),
    vec4f(wgBio[28], wgBio[29], wgBio[30], wgBio[31]),
    vec4f(0.0), vec4f(0.0), vec4f(0.0),
    vec4f(0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0)
  );
}

fn canonDimorph(p: vec3f, female: bool) -> vec3f {
  if (!female) { return p; }
  var q = p * FEMALE_SCALE;
  let armZone = humanMorphS5(0.03, 0.16, abs(p.x)) * humanMorphS5(1.18, 1.32, p.y);
  q.x -= sign(p.x) * 0.015 * armZone;
  return q;
}

fn evalBoneM(p: vec3f, female: bool, sZ: u32, sW: u32, bio: HumanBiometricsGPU, stScale: f32) -> vec3f {
  let p0 = canonDimorph(p, female);
  return humanOsteologyMorphPoint(p0, sZ, sW, bio) * stScale;
}

fn evalSkinM(p: vec3f, female: bool, sZ: u32, sW: u32, bio: HumanBiometricsGPU, stScale: f32) -> vec3f {
  let p0 = canonDimorph(p, female);
  let qb = humanOsteologyMorphPoint(p0, sZ, sW, bio);
  return humanSoftTissueMorphPoint(qb, p0, sZ, sW, bio) * stScale;
}

fn cbrtPos(x: f32) -> f32 { return pow(max(x, 1e-6), 0.33333334); }

fn det3f(c0: vec3f, c1: vec3f, c2: vec3f) -> f32 {
  return dot(c0, cross(c1, c2));
}

fn segSegDist(a0: vec3f, a1: vec3f, b0: vec3f, b1: vec3f) -> f32 {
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
  return length((a0 + s * u) - (b0 + t * v));
}

@compute @workgroup_size(64) fn musculoMorphBody(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) lid: u32) {
  if (wid.x >= mp.count) { return; }
  let e = i32(wid.x);
  let lane = i32(lid);
  if (lane == 0) {
    let need = mp.forceAll != 0u || S[e * ST + S_FRESH] > 0.5;
    wgRun = select(0u, 1u, need);
  }
  if (workgroupUniformLoad(&wgRun) == 0u) { return; }

  let bioBase = e * BIO_IN_STRIDE + BIO_IN_OFF;
  if (lane < ${HUMAN_BIO_STRIDE}) { wgBio[lane] = BIO_BUF[bioBase + lane]; }
  workgroupBarrier();

  let mb0 = e * MBS;
  let stScale = clamp(select(1.0, wgBio[0], wgBio[0] > 0.01), 0.45, 1.35);
  let female = wgBio[32] < 0.5;
  let childness = clamp(wgBio[33], 0.0, 1.0);
  let elderness = clamp(wgBio[34], 0.0, 1.0);
  let muscleMass = wgBio[10];
  let sZ = humanMorphPackZ(0u, female);
  let sW = humanMorphPackW(childness, elderness, false);
  let bio = makeBioStruct();
  let muscleBio = clamp(select(1.0, 0.86, female) * (1.0 + 0.24 * muscleMass - 0.18 * elderness), 0.45, 1.60);
  let pcsaBio = clamp(select(1.0, 0.78, female) * (1.0 + 0.30 * muscleMass - 0.20 * elderness - 0.14 * childness), 0.30, 1.85);
  let effStature = stScale * select(1.0, FEMALE_SCALE, female);

  // Zero MB_OFF and MB_MCOM across all NB bodies first (intermediate DOF bodies stay zero).
  for (var k = lane; k < NB * 3; k += 64) { MB[mb0 + MB_OFF + k] = 0.0; }
  for (var k = lane; k < NB * 4; k += 64) { MB[mb0 + MB_MCOM + k] = 0.0; }

  // 1a. Morphed rest centres for all 65 segments.
  for (var si = lane; si < NSEG; si += 64) {
    let so = M_SEG + si * SEGS;
    let cw = vec3f(M[so], M[so + 1], M[so + 2]);
    wgCenW[si] = cw;
    wgCenM[si] = evalBoneM(cw, female, sZ, sW, bio, stScale);
  }
  workgroupBarrier();

  // 1b. Per-segment offsets, deformation Jacobians, tissue-weighted masses, CoM, and SPD 6x6 I6.
  var localMass = 0.0;
  let eps = 0.008;
  let inv2e = 0.5 / eps;
  for (var si = lane; si < NSEG; si += 64) {
    let so = M_SEG + si * SEGS;
    let fBone = M[so + 3]; let fMuscle = M[so + 4]; let fFat = M[so + 5];
    let firstB = i32(M[so + 6]); let segB = i32(M[so + 7]); let pSeg = i32(M[so + 8]);
    let cenW = wgCenW[si]; let cenM = wgCenM[si];
    if (pSeg >= 0) {
      let off = cenM - wgCenM[pSeg];
      let oo = mb0 + MB_OFF + firstB * 3;
      MB[oo] = off.x; MB[oo + 1] = off.y; MB[oo + 2] = off.z;
    }
    let bo = M_BODY + segB * BS;
    let m0 = M[bo + 7];
    let c0 = vec3f(M[bo + 8], M[bo + 9], M[bo + 10]);
    let comW = cenW + c0;

    let jb0 = (evalBoneM(comW + vec3f(eps, 0.0, 0.0), female, sZ, sW, bio, stScale) - evalBoneM(comW - vec3f(eps, 0.0, 0.0), female, sZ, sW, bio, stScale)) * inv2e;
    let jb1 = (evalBoneM(comW + vec3f(0.0, eps, 0.0), female, sZ, sW, bio, stScale) - evalBoneM(comW - vec3f(0.0, eps, 0.0), female, sZ, sW, bio, stScale)) * inv2e;
    let jb2 = (evalBoneM(comW + vec3f(0.0, 0.0, eps), female, sZ, sW, bio, stScale) - evalBoneM(comW - vec3f(0.0, 0.0, eps), female, sZ, sW, bio, stScale)) * inv2e;
    let js0 = (evalSkinM(comW + vec3f(eps, 0.0, 0.0), female, sZ, sW, bio, stScale) - evalSkinM(comW - vec3f(eps, 0.0, 0.0), female, sZ, sW, bio, stScale)) * inv2e;
    let js1 = (evalSkinM(comW + vec3f(0.0, eps, 0.0), female, sZ, sW, bio, stScale) - evalSkinM(comW - vec3f(0.0, eps, 0.0), female, sZ, sW, bio, stScale)) * inv2e;
    let js2 = (evalSkinM(comW + vec3f(0.0, 0.0, eps), female, sZ, sW, bio, stScale) - evalSkinM(comW - vec3f(0.0, 0.0, eps), female, sZ, sW, bio, stScale)) * inv2e;

    let dB = clamp(abs(det3f(jb0, jb1, jb2)), 0.08, 4.0);
    let dS = clamp(abs(det3f(js0, js1, js2)), 0.08, 4.5);
    wgDetB[si] = dB; wgDetS[si] = dS;

    let bonePart = fBone * dB;
    let musclePart = fMuscle * dB * muscleBio;
    let fatPart = fFat * max(0.35 * dB, dS + 0.35 * max(0.0, dS - dB));
    let mScale = clamp(bonePart + musclePart + fatPart, 0.10, 3.20);
    wgMScale[si] = mScale;
    let mass = m0 * mScale;
    localMass += mass;

    let comLoc = evalSkinM(comW, female, sZ, sW, bio, stScale) - cenM;
    let mco = mb0 + MB_MCOM + segB * 4;
    MB[mco] = mass; MB[mco + 1] = comLoc.x; MB[mco + 2] = comLoc.y; MB[mco + 3] = comLoc.z;

    let I60 = bo + 12;
    let cc0 = dot(c0, c0);
    let i00 = M[I60] - m0 * (cc0 - c0.x * c0.x);     let i01 = M[I60 + 1] + m0 * c0.x * c0.y;     let i02 = M[I60 + 2] + m0 * c0.x * c0.z;
    let i10 = M[I60 + 6] + m0 * c0.y * c0.x;         let i11 = M[I60 + 7] - m0 * (cc0 - c0.y * c0.y); let i12 = M[I60 + 8] + m0 * c0.y * c0.z;
    let i20 = M[I60 + 12] + m0 * c0.z * c0.x;        let i21 = M[I60 + 13] + m0 * c0.z * c0.y;    let i22 = M[I60 + 14] - m0 * (cc0 - c0.z * c0.z);
    let trI0 = 0.5 * (i00 + i11 + i22);
    let C0 = mat3x3<f32>(
      vec3f(max(1e-12, trI0 - i00), -i10, -i20),
      vec3f(-i01, max(1e-12, trI0 - i11), -i21),
      vec3f(-i02, -i12, max(1e-12, trI0 - i22))
    );
    let Js = mat3x3<f32>(js0, js1, js2);
    let Cm = mScale * (Js * C0 * transpose(Js));
    let trCm = Cm[0][0] + Cm[1][1] + Cm[2][2];
    let Im = mat3x3<f32>(
      vec3f(trCm - Cm[0][0], -Cm[0][1], -Cm[0][2]),
      vec3f(-Cm[1][0], trCm - Cm[1][1], -Cm[1][2]),
      vec3f(-Cm[2][0], -Cm[2][1], trCm - Cm[2][2])
    );
    let io = mb0 + MB_I6 + si * 36;
    let cc = dot(comLoc, comLoc);
    // Note: Im[c][r] is row r, col c in WGSL column-major mat3x3.
    MB[io + 0] = Im[0][0] + mass * (cc - comLoc.x * comLoc.x);
    MB[io + 1] = Im[1][0] - mass * comLoc.x * comLoc.y;
    MB[io + 2] = Im[2][0] - mass * comLoc.x * comLoc.z;
    MB[io + 6] = Im[0][1] - mass * comLoc.y * comLoc.x;
    MB[io + 7] = Im[1][1] + mass * (cc - comLoc.y * comLoc.y);
    MB[io + 8] = Im[2][1] - mass * comLoc.y * comLoc.z;
    MB[io + 12] = Im[0][2] - mass * comLoc.z * comLoc.x;
    MB[io + 13] = Im[1][2] - mass * comLoc.z * comLoc.y;
    MB[io + 14] = Im[2][2] + mass * (cc - comLoc.z * comLoc.z);
    // Upper-right m*skew(comLoc), lower-left -m*skew(comLoc), lower-right m*I.
    MB[io + 3] = 0.0;              MB[io + 4] = -mass * comLoc.z; MB[io + 5] = mass * comLoc.y;
    MB[io + 9] = mass * comLoc.z;  MB[io + 10] = 0.0;             MB[io + 11] = -mass * comLoc.x;
    MB[io + 15] = -mass * comLoc.y; MB[io + 16] = mass * comLoc.x; MB[io + 17] = 0.0;
    MB[io + 18] = 0.0;             MB[io + 19] = mass * comLoc.z; MB[io + 20] = -mass * comLoc.y;
    MB[io + 24] = -mass * comLoc.z; MB[io + 25] = 0.0;            MB[io + 26] = mass * comLoc.x;
    MB[io + 30] = mass * comLoc.y; MB[io + 31] = -mass * comLoc.x; MB[io + 32] = 0.0;
    MB[io + 21] = mass; MB[io + 22] = 0.0;  MB[io + 23] = 0.0;
    MB[io + 27] = 0.0;  MB[io + 28] = mass; MB[io + 29] = 0.0;
    MB[io + 33] = 0.0;  MB[io + 34] = 0.0;  MB[io + 35] = mass;
  }
  wgMassSum[lane] = localMass;
  workgroupBarrier();
  if (lane == 0) {
    var tot = 0.0;
    for (var k = 0; k < 64; k++) { tot += wgMassSum[k]; }
    wgTotMass = tot;
    wgMassRatio = tot / max(M[0], 1e-4);
  }
  workgroupBarrier();

  let massRatio = wgMassRatio;

  // 2. All 270 ground/skin contacts in parallel.
  for (var ci = lane; ci < NC; ci += 64) {
    let o = M_CT + ci * CS;
    let bi = i32(M[o]);
    let si = i32(M[M_BODY + bi * BS + 11]);
    let pw = wgCenW[si] + vec3f(M[o + 1], M[o + 2], M[o + 3]);
    let pm = evalSkinM(pw, female, sZ, sW, bio, stScale);
    let linS = cbrtPos(wgDetS[si]);
    let kScale = clamp(0.5 * massRatio + 0.5 * wgMScale[si], 0.16, 2.60);
    let dst = mb0 + MB_CT + ci * 10;
    let loc = pm - wgCenM[si];
    MB[dst] = loc.x; MB[dst + 1] = loc.y; MB[dst + 2] = loc.z;
    MB[dst + 3] = M[o + 4] * linS;
    MB[dst + 4] = M[o + 5] * kScale;
    MB[dst + 5] = M[o + 6] * kScale;
    MB[dst + 6] = M[o + 7] * linS;
    MB[dst + 7] = M[o + 8] * kScale;
    MB[dst + 8] = M[o + 9] * kScale;
    MB[dst + 9] = M[o + 10] * kScale;
  }

  // 3. All 18 volumetric flesh + measured garment capsules in parallel.
  for (var ci = lane; ci < NCAP; ci += 64) {
    let o = M_CAP + ci * CAPS;
    let mo = M_CAPM + ci * CAPM;
    let si = i32(M[mo]);
    let r0 = M[o + 7];
    let cenW = wgCenW[si]; let cenM = wgCenM[si];
    let aW = cenW + vec3f(M[o + 1], M[o + 2], M[o + 3]);
    let bW = cenW + vec3f(M[o + 4], M[o + 5], M[o + 6]);
    let dW = bW - aW; let dl = length(dW);
    let u = select(vec3f(0.0, 1.0, 0.0), dW / dl, dl > 1e-6);
    let h = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(u.y) < 0.9);
    let e1 = normalize(cross(u, h));
    let e2 = cross(u, e1);
    let tipA = evalSkinM(aW - r0 * u, female, sZ, sW, bio, stScale);
    let tipB = evalSkinM(bW + r0 * u, female, sZ, sW, bio, stScale);
    let midM = 0.5 * (tipA + tipB);
    let td = tipB - tipA; let tl = length(td);
    let halfSpanM = 0.5 * tl;
    let uM = select(u, td / tl, tl > 1e-6);
    let midW = 0.5 * (aW + bW);
    let p1p = evalSkinM(midW + r0 * e1, female, sZ, sW, bio, stScale) - midM;
    let p1m = evalSkinM(midW - r0 * e1, female, sZ, sW, bio, stScale) - midM;
    let p2p = evalSkinM(midW + r0 * e2, female, sZ, sW, bio, stScale) - midM;
    let p2m = evalSkinM(midW - r0 * e2, female, sZ, sW, bio, stScale) - midM;
    let d1 = length(p1p - dot(p1p, uM) * uM);
    let d2 = length(p1m - dot(p1m, uM) * uM);
    let d3 = length(p2p - dot(p2p, uM) * uM);
    let d4 = length(p2m - dot(p2m, uM) * uM);
    let rFlesh = clamp(0.25 * (d1 + d2 + d3 + d4), 0.008, 0.35);
    let halfSeg = max(0.004, halfSpanM - rFlesh);
    let aLoc = (midM - halfSeg * uM) - cenM;
    let bLoc = (midM + halfSeg * uM) - cenM;
    let clothPad = max(0.0, wgBio[BIO_PAD_OFF + ci]) * effStature;
    let dst = mb0 + MB_CAP + ci * 8;
    MB[dst] = aLoc.x; MB[dst + 1] = aLoc.y; MB[dst + 2] = aLoc.z;
    MB[dst + 3] = bLoc.x; MB[dst + 4] = bLoc.y; MB[dst + 5] = bLoc.z;
    MB[dst + 6] = rFlesh; MB[dst + 7] = clothPad;
  }

  // 4. All 807 muscle lines in parallel.
  var f0Sum = 0.0; var fmSum = 0.0;
  for (var m = lane; m < NM; m += 64) {
    let o = M_LINE + m * LS;
    let np = i32(M[o + 5]); let p0 = i32(M[o + 6]);
    let polyOff = i32(M[M_POLYMAP + m]);
    var len0 = 0.0; var lenM = 0.0;
    var segFirst = 0; var segLast = 0;
    var prevW = vec3f(0.0); var prevM = vec3f(0.0);
    for (var i = 0; i < np; i++) {
      let po = M_PT + (p0 + i) * PS;
      let bi = i32(M[po]);
      let si = i32(M[M_BODY + bi * BS + 11]);
      if (i == 0) { segFirst = si; }
      segLast = si;
      let pW = wgCenW[si] + vec3f(M[po + 1], M[po + 2], M[po + 3]);
      let pM = evalBoneM(pW, female, sZ, sW, bio, stScale);
      if (polyOff >= 0) {
        let lp = pM - wgCenM[si];
        let dstP = mb0 + MB_POLY + (polyOff + i) * 3;
        MB[dstP] = lp.x; MB[dstP + 1] = lp.y; MB[dstP + 2] = lp.z;
      }
      if (i > 0) { len0 += length(pW - prevW); lenM += length(pM - prevM); }
      prevW = pW; prevM = pM;
    }
    let lenScale = clamp(select(stScale, lenM / len0, len0 > 1e-5), 0.35, 1.85);
    let detBm = 0.5 * (wgDetB[segFirst] + wgDetB[segLast]);
    let areaBone = detBm / max(lenScale, 0.25);
    let isMuscle = M[o + 10] > 0.5;
    let fScale = select(clamp(areaBone, 0.10, 2.50), clamp(areaBone * pcsaBio, 0.10, 2.50), isMuscle);
    let fmaxM = M[o + 1] * fScale;
    if (isMuscle) { f0Sum += M[o + 1]; fmSum += fmaxM; }
    let dst = mb0 + MB_LINE + m * 4;
    MB[dst] = fmaxM;
    MB[dst + 1] = M[o + 2] * lenScale;
    MB[dst + 2] = M[o + 3] * lenScale;
    MB[dst + 3] = lenScale;
  }
  wgFmax0[lane] = f0Sum; wgFmaxM[lane] = fmSum;
  workgroupBarrier();
  if (lane == 0) {
    var s0 = 0.0; var sM = 0.0;
    for (var k = 0; k < 64; k++) { s0 += wgFmax0[k]; sM += wgFmaxM[k]; }
    wgStrengthRatio = select(1.0, sM / s0, s0 > 1e-4);
  }
  workgroupBarrier();

  let strengthRatio = wgStrengthRatio;

  // 5. All 104 joint passive tissue & pose-teacher gains in parallel.
  let capScale = clamp(strengthRatio * effStature, 0.10, 2.80);
  for (var j = lane; j < NJ; j += 64) {
    let o = M_JOINT + j * JS;
    let si = i32(M[o + 6]);
    let lS = cbrtPos(wgDetB[si]);
    let iScale = clamp(wgMScale[si] * lS * lS, 0.08, 3.80);
    let dst = mb0 + MB_JOINT + j * 4;
    MB[dst] = M[o + 2] * iScale;
    MB[dst + 1] = M[o + 4] * iScale;
    MB[dst + 2] = M[o + 5] * iScale;
    MB[dst + 3] = M[o + 3] * iScale;
    let to = M_TEACH + j * 3;
    let tDst = mb0 + MB_TEACH + j * 3;
    MB[tDst] = M[to] * iScale;
    MB[tDst + 1] = M[to + 1] * iScale;
    MB[tDst + 2] = M[to + 2] * capScale;
  }
  workgroupBarrier();

  // 6. Lane 0: exact morphed anatomicalPose standPelvisY, standHeadY, collision-free standArmAbdDelta, and MB_OBS!
  if (lane == 0) {
    var Rw: array<mat3x3<f32>, ${L.NB}>;
    var Pw: array<vec3f, ${L.NB}>;
    Rw[0] = mat3x3<f32>(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    Pw[0] = vec3f(0.0);
    var armAbdDelta = 0.0;
    var standPelvisY = 0.9534;
    var standHeadY = CANON_STAND_HEAD;

    for (var it = 0; it < 4; it++) {
      for (var i = 1; i < NB; i++) {
        let b = M_BODY + i * BS;
        let p = i32(M[b]);
        let oo = mb0 + MB_OFF + i * 3;
        let off = vec3f(MB[oo], MB[oo + 1], MB[oo + 2]);
        let ax = vec3f(M[b + 4], M[b + 5], M[b + 6]);
        var qj = Q_ANAT[i - 1];
        if (i - 1 == J_ABD_L || i - 1 == J_ABD_R) { qj += armAbdDelta; }
        let c = cos(qj); let s = sin(qj); let t = 1.0 - c;
        // Row-major R_local_from_parent E, transposed to get parent_from_local R_rel = E^T.
        let rRel = mat3x3<f32>(
          vec3f(t * ax.x * ax.x + c, t * ax.x * ax.y + s * ax.z, t * ax.x * ax.z - s * ax.y),
          vec3f(t * ax.x * ax.y - s * ax.z, t * ax.y * ax.y + c, t * ax.y * ax.z + s * ax.x),
          vec3f(t * ax.x * ax.z + s * ax.y, t * ax.y * ax.z - s * ax.x, t * ax.z * ax.z + c)
        );
        Rw[i] = Rw[p] * rRel;
        Pw[i] = Pw[p] + Rw[p] * off;
      }
      if (it == 0) {
        var low = 1e9;
        for (var ci = 0; ci < NC; ci++) {
          let bi = i32(M[M_CT + ci * CS]);
          let cd = mb0 + MB_CT + ci * 10;
          let wp = Pw[bi] + Rw[bi] * vec3f(MB[cd], MB[cd + 1], MB[cd + 2]);
          low = min(low, wp.y - MB[cd + 3]);
        }
        standPelvisY = 0.0005 - low;
        standHeadY = Pw[B_HEAD_SEG].y + standPelvisY;
      }
      var maxPen = 0.0;
      for (var pi = 0; pi < NPAIR; pi++) {
        let iA = i32(M[M_PAIR + pi * 2]); let iB = i32(M[M_PAIR + pi * 2 + 1]);
        let rA = i32(M[M_CAPM + iA * CAPM + 1]); let rB = i32(M[M_CAPM + iB * CAPM + 1]);
        if (!((rA == 1 && (rB == 2 || rB == 3)) || (rB == 1 && (rA == 2 || rA == 3)))) { continue; }
        let bA = i32(M[M_CAP + iA * CAPS]); let bB = i32(M[M_CAP + iB * CAPS]);
        let coA = mb0 + MB_CAP + iA * 8; let coB = mb0 + MB_CAP + iB * 8;
        let a0 = Pw[bA] + Rw[bA] * vec3f(MB[coA], MB[coA + 1], MB[coA + 2]);
        let a1 = Pw[bA] + Rw[bA] * vec3f(MB[coA + 3], MB[coA + 4], MB[coA + 5]);
        let b0 = Pw[bB] + Rw[bB] * vec3f(MB[coB], MB[coB + 1], MB[coB + 2]);
        let b1 = Pw[bB] + Rw[bB] * vec3f(MB[coB + 3], MB[coB + 4], MB[coB + 5]);
        let radSum = (MB[coA + 6] + 0.50 * MB[coA + 7]) + (MB[coB + 6] + 0.50 * MB[coB + 7]);
        let pen = radSum - segSegDist(a0, a1, b0, b1);
        maxPen = max(maxPen, pen);
      }
      if (maxPen <= 0.002) { break; }
      armAbdDelta = clamp(armAbdDelta + atan2(maxPen + 0.005, 0.34 * effStature), 0.0, 0.32);
    }

    var padTorso = 0.0; var padHip = 0.0; var padArm = 0.0;
    for (var ci = 0; ci < NCAP; ci++) {
      let mo = M_CAPM + ci * CAPM;
      let si = i32(M[mo]); let reg = i32(M[mo + 1]);
      let cp = MB[mb0 + MB_CAP + ci * 8 + 7];
      if (reg == 2) {
        if (si == 0) { padHip = max(padHip, cp); } else { padTorso = max(padTorso, cp); }
      } else if (reg == 3) {
        padHip = max(padHip, cp);
      } else if (reg == 1) {
        padArm = max(padArm, cp);
      }
    }

    let statureObs = standHeadY / max(CANON_STAND_HEAD, 0.5);
    MB[mb0 + MB_HEAD + ${MB_H.MASS}] = wgTotMass;
    MB[mb0 + MB_HEAD + ${MB_H.WEIGHT}] = wgTotMass * 9.80665;
    MB[mb0 + MB_HEAD + ${MB_H.STAND_Y}] = standPelvisY;
    MB[mb0 + MB_HEAD + ${MB_H.STAND_HEAD}] = standHeadY;
    MB[mb0 + MB_HEAD + ${MB_H.STATURE}] = statureObs;
    MB[mb0 + MB_HEAD + ${MB_H.MASS_RATIO}] = massRatio;
    MB[mb0 + MB_HEAD + ${MB_H.STRENGTH_RATIO}] = strengthRatio;
    MB[mb0 + MB_HEAD + ${MB_H.ARM_ABD_DELTA}] = armAbdDelta;

    let ob = mb0 + MB_OBS;
    MB[ob + 0] = clamp((statureObs - 1.0) / 0.5, -1.5, 1.5);
    for (var k = 1; k <= 12; k++) { MB[ob + k] = clamp(wgBio[k], -1.5, 1.5); }
    MB[ob + 13] = select(1.0, -1.0, female);
    MB[ob + 14] = childness;
    MB[ob + 15] = elderness;
    MB[ob + 16] = clamp(wgBio[14], -1.5, 1.5);
    MB[ob + 17] = clamp(wgBio[15], -1.5, 1.5);
    MB[ob + 18] = clamp((massRatio - 1.0) / 0.6, -1.5, 1.5);
    MB[ob + 19] = clamp((strengthRatio - 1.0) / 0.6, -1.5, 1.5);
    MB[ob + 20] = clamp(padTorso / 0.08, 0.0, 1.5);
    MB[ob + 21] = clamp(padHip / 0.09, 0.0, 1.5);
    MB[ob + 22] = clamp(padArm / 0.06, 0.0, 1.5);

    ${writeEpHead ? `
    let epBase = e * BIO_IN_STRIDE;
    for (var k = 0; k < 8; k++) { BIO_BUF[epBase + ${epMbHeadOff} + k] = MB[mb0 + MB_HEAD + k]; }
    for (var k = 0; k < MORPH_OBS_DIM; k++) { BIO_BUF[epBase + ${epMbObsOff} + k] = MB[ob + k]; }
    ` : ''}
  }
}
`;
}
