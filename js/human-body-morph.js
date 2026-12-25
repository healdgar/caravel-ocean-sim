// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Genome-driven full-body physical morphology engine (CPU reference + shared MB layout & garment-pad lookup).
// Evaluates the EXACT same Layer-1 Osteology + Layer-2 Soft Tissue continuous 3D deformation field as
// js/wgsl/human-morph.js (zero hardcoded per-part scaling multipliers!) to bake a per-actor physical body
// record MB (offsets, tissue-weighted masses, exact continuum-mechanics SPD inertia tensors, skin contacts,
// two-layer flesh+garment collision capsules, morphed muscle rest lengths & adiposity-decoupled PCSA fmax,
// actor-specific standPelvisY/standHeadY, collision-free standing arm abduction delta, and 23-float O_MORPH).
import { HB_BS, HB_JS, HB_CS, HB_LS, HB_PS, HB_CAPS, HB_SEGS, HB_CAPM } from './human-body.js';

const HBM_GRAV = 9.80665;
export const HUMAN_BIO_STRIDE = 56;     // p0..p7 (32) + [sexXY, childness, elderness, ageYears] (4) + garmentPad[18] (18) + pad (2)
export const HUMAN_BIO_PAD_OFF = 36;    // start of measured per-capsule garment pads inside BIO record
export const HUMAN_BIO_MAX_CAPS = 18;   // canonical capsule count in body-male.json
export const HUMAN_MORPH_OBS_DIM = 23;  // 13 postcranial/soft-tissue + 5 dev/craniofacial + 2 mass/strength + 3 torso/hip/arm garment
export const HUMAN_FEMALE_CANON_SCALE = 0.955;

export const MB_HEAD_FLOATS = 8; // totalMass, weight, standPelvisY, standHeadY, statureScale, massRatio, strengthRatio, standArmAbdDelta
export const MB_H = Object.freeze({
  MASS: 0, WEIGHT: 1, STAND_Y: 2, STAND_HEAD: 3, STATURE: 4, MASS_RATIO: 5, STRENGTH_RATIO: 6, ARM_ABD_DELTA: 7,
});

/** Shared flat per-actor baked morphed-body layout used identically by CPU, GPU gym, and live 64-lane GPU. */
export function humanMorphedBodyLayout(model) {
  const { NB, NJ, NC, NM, NCAP, NSEG, NPOLY_PT } = model.layout;
  const nPoly = Math.max(1, NPOLY_PT || 0);
  const MB_HEAD = 0;
  const MB_OFF = MB_HEAD + MB_HEAD_FLOATS;                 // NB * 3
  const MB_MCOM = MB_OFF + NB * 3;                         // NB * 4: [mass, comX, comY, comZ]
  const MB_I6 = MB_MCOM + NB * 4;                          // NSEG * 36: SPD 6x6 spatial inertia per segment
  const MB_JOINT = MB_I6 + NSEG * 36;                      // NJ * 4: [stop, disc, damping, armature]
  const MB_CT = MB_JOINT + NJ * 4;                         // NC * 10: [lx, ly, lz, radius, ks, kb, hs, cn, kt, ctD]
  const MB_CAP = MB_CT + NC * 10;                          // NCAP * 8: [ax, ay, az, bx, by, bz, rFlesh, clothPad]
  const MB_LINE = MB_CAP + NCAP * 8;                       // NM * 4: [fmax, fibre, tendon, lenScale]
  const MB_POLY = MB_LINE + NM * 4;                        // nPoly * 3: morphed local polyline points
  const MB_TEACH = MB_POLY + nPoly * 3;                    // NJ * 3: [kp, kd, cap]
  const MB_OBS = MB_TEACH + NJ * 3;                        // HUMAN_MORPH_OBS_DIM (23)
  const MBS = MB_OBS + HUMAN_MORPH_OBS_DIM;
  return {
    NB, NJ, NC, NM, NCAP, NSEG, NPOLY_PT: nPoly,
    MB_HEAD, MB_OFF, MB_MCOM, MB_I6, MB_JOINT, MB_CT, MB_CAP, MB_LINE, MB_POLY, MB_TEACH, MB_OBS, MBS,
  };
}

const hbmCl = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));
const hbmS5 = (a, b, x) => {
  const t = hbmCl((x - a) / Math.max(b - a, 1e-5), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};
const hbmMix = (a, b, t) => a + (b - a) * t;
const hbmSgn = (x) => (x > 0 ? 1 : (x < 0 ? -1 : 0));

/** Exact JS mirror of humanAgeToElderness in js/wgsl/human-morph.js. */
export function humanAgeToEldernessJs(age) {
  if (age <= 34.0) return 0.0;
  if (age <= 53.0) return hbmCl((age - 34.0) * (0.24 / 19.0), 0.0, 0.24);
  return 0.24 + hbmCl((age - 53.0) * (0.76 / 31.0), 0.0, 0.76);
}
function humanAgeFromEldernessJs(el) {
  if (el <= 0.002) return 24.0;
  if (el <= 0.24) return hbmMix(34.0, 53.0, el * (1.0 / 0.24));
  return hbmMix(53.0, 84.0, hbmCl((el - 0.24) * (1.0 / 0.76), 0.0, 1.0));
}
export function humanMorphPackZJs(identity, female) {
  return (((identity & 0x3fffffff) << 2) | (female ? 2 : 0) | 1) >>> 0;
}
export function humanMorphPackWJs(childness, elderness, isRider = false) {
  const cb = Math.round(hbmCl(childness * 255.0, 0.0, 255.0)) & 255;
  const eb = Math.round(hbmCl(elderness * 255.0, 0.0, 255.0)) & 255;
  return (cb | (eb << 8) | (isRider ? (1 << 16) : 0)) >>> 0;
}

/** Neutral canonical adult male BIO record (matches unscaled body-male.json to < 1e-6). */
export function neutralHumanBioInput(out = new Float32Array(HUMAN_BIO_STRIDE)) {
  out.fill(0);
  out[0] = 1.0;   // statureScale
  out[31] = 0.85; // facialMuscleTone
  out[32] = 1.0;  // sexXY = male
  out[35] = 28.0; // ageYears
  return out;
}

/** Packs an evaluated expressHumanPhenotype() result + measured float[18] garment pads into a 56-float BIO record. */
export function packHumanBioInput(pheno, garmentPads = null, out = new Float32Array(HUMAN_BIO_STRIDE)) {
  neutralHumanBioInput(out);
  if (pheno) {
    const age = Number.isFinite(pheno.ageYears) ? hbmCl(pheno.ageYears, 1.0, 95.0) : 28.0;
    const childness = Number.isFinite(pheno.childness) ? hbmCl(pheno.childness, 0.0, 1.0) : hbmCl((15.5 - age) / 10.5, 0.0, 1.0);
    const elderness = humanAgeToEldernessJs(age);
    out[0] = hbmCl(Number.isFinite(pheno.statureScale) ? pheno.statureScale : 1.0, 0.45, 1.35);
    out[1] = pheno.limbRatio ?? 0;
    out[2] = pheno.brachialIndex ?? 0;
    out[3] = pheno.cruralIndex ?? 0;
    out[4] = pheno.claviculaWidth ?? 0;
    out[5] = pheno.thoracicDepth ?? 0;
    out[6] = pheno.pelvisWidth ?? 0;
    out[7] = pheno.robusticity ?? 0;
    out[8] = pheno.cervicalLength ?? 0;
    out[9] = pheno.acralScale ?? 0;
    out[10] = pheno.muscleMass ?? 0;
    out[11] = pheno.adiposity ?? 0;
    out[12] = pheno.gynoidAndroid ?? 0;
    out[13] = pheno.buccalFat ?? 0;
    out[14] = pheno.cephalicIndex ?? 0;
    out[15] = pheno.faceHeight ?? 0;
    out[16] = pheno.frontalBossing ?? 0;
    out[17] = pheno.browRidge ?? 0;
    out[18] = pheno.eyeSpacing ?? 0;
    out[19] = pheno.palpebralHeight ?? 0;
    out[20] = pheno.canthalEpicanthus ?? 0;
    out[21] = pheno.noseBridgeHeight ?? 0;
    out[22] = pheno.noseDorsumProfile ?? 0;
    out[23] = pheno.noseTipProjection ?? 0;
    out[24] = pheno.noseAlaeWidth ?? 0;
    out[25] = pheno.zygomaProminence ?? 0;
    out[26] = pheno.maxillaPrognathism ?? 0;
    out[27] = pheno.mandibleBreadth ?? 0;
    out[28] = pheno.chinProjection ?? 0;
    out[29] = pheno.lipFullness ?? 0;
    out[30] = pheno.auriculaScale ?? 0;
    out[31] = pheno.facialMuscleTone ?? 0.85;
    out[32] = pheno.sexXY === false ? 0.0 : 1.0;
    out[33] = childness;
    out[34] = elderness;
    out[35] = age;
  }
  if (garmentPads && garmentPads.length) {
    const n = Math.min(HUMAN_BIO_MAX_CAPS, garmentPads.length);
    for (let i = 0; i < n; i++) out[HUMAN_BIO_PAD_OFF + i] = Math.max(0, garmentPads[i] || 0);
  }
  return out;
}

/** Resolves the measured rig outfit id in assets/crew/human-body/garment-pads.json for a live character record. */
export function resolveActorOutfitId(actor) {
  if (!actor) return 'sailor-male';
  if (actor.outfitId) return actor.outfitId;
  const female = actor.sex === 'female' || actor.sex === 'f' || actor.biometrics?.sexXY === false;
  if (actor.bare || actor.swimming) return 'bare';
  if (actor.indigenous && actor.cultureId) {
    const c = String(actor.cultureId).toLowerCase();
    const s = female ? 'female' : 'male';
    if (c === 'algonquian' || c === 'andean' || c === 'caribbean' || c === 'maya') return `${c}-${s}`;
  }
  const sk = String(actor.stationKind ?? '').toLowerCase();
  const role = String(actor.role ?? '').toLowerCase();
  if (sk === 'captain' || role === 'captain') return female ? 'captain-female' : 'captain';
  if (actor.garrison && sk !== 'mate' && sk !== 'captain' && !female && (sk === 'soldier' || role.includes('soldier') || role.includes('guard') || role.includes('musket'))) {
    return 'soldier';
  }
  // European shipboard deckhands wear Authentic 1550 mariner attire (sailor-male shirts & breeches), not long village skirts.
  if (actor.company && !actor.garrison) return 'sailor-male';
  return female ? 'villager-female' : 'sailor-male';
}

/** Canonical male -> female pre-map matching skelCanonFit in js/wgsl/human-skeleton-206.js. */
export function canonDimorphPointJs(px, py, pz, female, out) {
  if (!female) { out[0] = px; out[1] = py; out[2] = pz; return out; }
  let qx = px * HUMAN_FEMALE_CANON_SCALE;
  const qy = py * HUMAN_FEMALE_CANON_SCALE;
  const qz = pz * HUMAN_FEMALE_CANON_SCALE;
  const armZone = hbmS5(0.03, 0.16, Math.abs(px)) * hbmS5(1.18, 1.32, py);
  qx -= hbmSgn(px) * 0.015 * armZone;
  out[0] = qx; out[1] = qy; out[2] = qz;
  return out;
}

/** Exact JS mirror of Layer-1 humanOsteologyMorphPoint in js/wgsl/human-morph.js (zero soft-tissue bleed!). */
export function humanOsteologyMorphPointJs(px, py, pz, spareZ, spareW, bio, out) {
  if ((spareZ & 1) === 0) { out[0] = px; out[1] = py; out[2] = pz; return out; }
  const isSkel = (spareW & (1 << 20)) !== 0;
  const female = ((spareZ & 2) !== 0) && !isSkel;
  const childness = (spareW & 255) * (1.0 / 255.0);
  const elderness = ((spareW >>> 8) & 255) * (1.0 / 255.0);
  const cCurve = childness > 0.001 ? Math.pow(childness, 0.84) : 0.0;
  const approxAge = childness > 0.01 ? hbmMix(16.0, 6.0, childness) : humanAgeFromEldernessJs(elderness);
  const elderCurve = hbmS5(50.0, 82.0, approxAge) * (1.0 - cCurve);

  const ecx = 0.0, ecy = female ? 1.5738 : 1.6480, ecz = female ? 0.0688 : 0.0720;
  const ipdHalf = hbmCl(female ? 0.0330 : 0.0379, 0.026, 0.044);
  const pelvisY = female ? 0.962 : 0.960;
  const shY = female ? 1.375 : 1.419;
  const neckY = ecy - 0.170;
  const spineZ = ecz - 0.145;
  const hcx = ecx, hcy = ecy - 0.005, hcz = ecz - 0.085;

  const limbRatio = bio[1], brachialIdx = bio[2], cruralIdx = bio[3];
  const clavW = bio[4], thorD = bio[5], pelvW = bio[6], robust = bio[7];
  const cervLen = bio[8], acral = bio[9];

  const cF = 1.0 - 0.68 * cCurve;
  const cFace = 1.0 - 0.80 * cCurve;
  let qx = px, qy = py, qz = pz;

  const footLock = hbmS5(0.06, 0.18, py);
  const armMask = 1.0 - hbmS5(0.18, 0.34, Math.abs(px));
  const belowNeck = 1.0 - hbmS5(neckY - 0.04, neckY + 0.05, py);
  const torsoMask = hbmS5(0.68, 0.88, py) * belowNeck * armMask;
  const shU = (py - shY) / 0.13;
  const chestU = (py - (shY - 0.12)) / 0.15;
  const hipU = (py - (pelvisY - 0.06)) / 0.16;
  const shBand = Math.exp(-(shU * shU)) * belowNeck * armMask;
  const chestBand = Math.exp(-(chestU * chestU)) * belowNeck * armMask;
  const hipBand = Math.exp(-(hipU * hipU)) * armMask;
  const legBand = hbmS5(0.14, 0.35, py) * (1.0 - hbmS5(0.76, 0.92, py));
  const relZ = pz - spineZ;

  const boneXZ = ((robust * 0.024) * cF - 0.115 * cCurve - 0.016 * elderCurve) * torsoMask
    + ((robust * 0.022) * cF - 0.075 * cCurve - 0.020 * elderCurve) * legBand;
  const shX = (clavW * 0.095 * cF - 0.195 * cCurve - 0.032 * elderCurve) * shBand;
  const hipXZ = (pelvW * 0.086 * cF - 0.115 * cCurve - 0.010 * elderCurve) * hipBand;
  const chestZ = (thorD * 0.082 * cF - 0.115 * cCurve - 0.016 * elderCurve) * chestBand;

  qx += px * (boneXZ + shX + hipXZ) * footLock;
  qz += relZ * (boneXZ + chestZ + hipXZ * 0.72) * footLock;
  if (elderCurve > 0.005) {
    qy -= 0.007 * elderCurve * shBand * hbmS5(0.09, 0.22, Math.abs(px)) * footLock;
  }
  if (cCurve > 0.005) {
    const neckBand = hbmS5(shY - 0.01, shY + 0.045, py) * (1.0 - hbmS5(neckY + 0.04, neckY + 0.11, py)) * (1.0 - hbmS5(0.068, 0.120, Math.abs(px - ecx)));
    const neckMidZ = ecz - 0.115;
    qx -= (px - ecx) * (0.20 * cCurve) * neckBand;
    qz -= (pz - neckMidZ) * (0.16 * cCurve) * neckBand;
  }
  const legUp = hbmS5(0.14, 0.88, py);
  const cruralPeak = Math.exp(-((py - 0.50) / 0.22) * ((py - 0.50) / 0.22));
  qy += (limbRatio * 0.018 * legUp + cruralIdx * 0.015 * cruralPeak) * cF * footLock;
  const neckUp = hbmS5(shY + 0.01, neckY + 0.06, py);
  qy += cervLen * 0.014 * cF * neckUp;

  const armSide = hbmS5(0.16, 0.26, Math.abs(px)) * hbmS5(1.16, 1.28, py);
  if (armSide > 0.001) {
    const sg = hbmSgn(px);
    const foreT = hbmS5(0.38, 0.62, Math.abs(px));
    const handT = hbmS5(0.60, 0.72, Math.abs(px));
    qx += sg * (clavW * 0.030 * cF - 0.020 * cCurve + (limbRatio * 0.015 + brachialIdx * 0.024) * foreT * cF) * armSide;
    const armY = female ? 1.368 : 1.405;
    const armZ = female ? -0.056 : -0.045;
    const boneGirth = ((robust * 0.028) * cF - 0.125 * cCurve - 0.025 * elderCurve) * (1.0 - handT) + (acral * 0.050 * cF - 0.06 * cCurve) * handT;
    qy += (py - armY) * boneGirth * armSide - 0.005 * elderCurve * (1.0 - foreT) * armSide;
    qz += (pz - armZ) * boneGirth * armSide;
    qx += sg * (Math.abs(px) - 0.64) * (acral * 0.058 * cF - 0.05 * cCurve) * handT;
  }
  const footZone = 1.0 - hbmS5(0.08, 0.16, py);
  if (footZone > 0.001) {
    qz += (pz + 0.03) * (acral * 0.058 * cF) * footZone;
  }
  if (elderCurve > 0.005) {
    const stoopMask = hbmS5(pelvisY + 0.04, shY + 0.06, py);
    const spineArc = Math.exp(-((py - (shY - 0.06)) / 0.22) * ((py - (shY - 0.06)) / 0.22)) * armMask;
    const backArch = 1.0 - hbmS5(-0.06, 0.04, relZ);
    qz += (0.018 * stoopMask - 0.009 * spineArc * backArch) * elderCurve * footLock;
    qy -= 0.022 * elderCurve * hbmS5(0.20, shY + 0.06, py) * footLock;
  }

  const headBlend = hbmS5(neckY - 0.035, neckY + 0.055, py);
  if (headBlend > 0.0005) {
    const dpx = px - ecx, dpy = py - ecy, dpz = pz - ecz;
    const adx = Math.abs(dpx), sgnX = dpx >= 0.0 ? 1.0 : -1.0;
    const cephIdx = bio[14], faceH = bio[15], frontBoss = bio[16], browRidge = bio[17];
    const eyeSpace = bio[18], palpH = bio[19], canthal = bio[20], noseBridge = bio[21];
    const noseDors = bio[22], zygProm = bio[25], maxProg = bio[26], mandW = bio[27], chinProj = bio[28];

    const dEye = Math.min(Math.hypot(dpx - ipdHalf, dpy, dpz), Math.hypot(dpx + ipdHalf, dpy, dpz));
    const eyeSafe = hbmS5(0.017, 0.031, dEye);
    const inOrbit = 1.0 - hbmS5(0.015, 0.029, dEye);
    const fMask = headBlend * eyeSafe;
    const hrx = px - hcx, hry = py - hcy, hrz = pz - hcz;

    qx += sgnX * (eyeSpace * 0.0054 * cF) * inOrbit * headBlend;
    const nearEyeX = ecx + sgnX * ipdHalf;
    const hrrX = hbmMix(px, nearEyeX, inOrbit) - hcx;
    const hrrY = hbmMix(py, ecy, inOrbit) - hcy;
    const hrrZ = hbmMix(pz, ecz, inOrbit) - hcz;
    qx += hrrX * (cephIdx * 0.064 * cFace) * headBlend;
    qz += hrrZ * (-cephIdx * 0.052 * cFace) * headBlend;
    qy += hrrY * (faceH * 0.064 * cFace) * headBlend;

    if (cCurve > 0.005) {
      const vaultT = hbmS5(0.014, 0.072, dpy) * headBlend;
      qx += hrx * (0.048 * cCurve) * vaultT;
      qy += Math.max(0.0, dpy - 0.014) * (0.095 * cCurve) * vaultT;
      qz += hrz * (0.045 * cCurve) * vaultT;
    }
    const dFore = Math.hypot(dpx * 0.78, dpy - 0.054, dpz - 0.019);
    const wFore = Math.exp(-dFore * dFore / (2.0 * 0.038 * 0.038)) * fMask;
    qz += (frontBoss * 0.0064 * cFace + 0.0105 * cCurve) * wFore;
    qy += (frontBoss * 0.0048 * cFace + 0.0095 * cCurve) * wFore;

    const dBrow = Math.hypot(Math.max(0.0, adx - 0.018), dpy - 0.023, dpz - 0.029);
    const wBrow = Math.exp(-dBrow * dBrow / (2.0 * 0.022 * 0.022)) * fMask;
    qz += (browRidge * 0.0066 * cFace - 0.0090 * cCurve) * wBrow;
    qy += (0.0042 * cCurve) * wBrow;

    const dLatOrb = Math.hypot(adx - 0.044, dpy - 0.006, dpz + 0.004);
    const wLatOrb = Math.exp(-dLatOrb * dLatOrb / (2.0 * 0.016 * 0.016)) * fMask;
    qy += (canthal * 0.0028 * cFace) * wLatOrb;
    qz += (-palpH * 0.0024 * cFace) * wLatOrb;

    if (cCurve > 0.005) {
      const lowerY = 1.0 - hbmS5(-0.112, -0.014, dpy);
      const lowerFront = hbmS5(-0.095, -0.015, dpz);
      const lowerMask = lowerY * lowerFront * fMask;
      qy += (0.0190 * cCurve) * lowerMask;
      qz -= (0.0068 * cCurve) * lowerMask;
    }

    const dBridge = Math.hypot(dpx, dpy + 0.006, dpz - 0.030);
    const wBridge = Math.exp(-dBridge * dBridge / (2.0 * 0.018 * 0.018)) * fMask;
    qz += (noseBridge * 0.0068 * cFace - 0.0095 * cCurve) * wBridge;
    qx -= dpx * (0.15 * cCurve) * wBridge;

    const dDors = Math.hypot(dpx, dpy + 0.022, dpz - 0.041);
    const wDors = Math.exp(-dDors * dDors / (2.0 * 0.017 * 0.017)) * fMask;
    qz += (noseDors * 0.0064 * cFace - 0.0095 * cCurve) * wDors;
    qx -= dpx * (0.16 * cCurve) * wDors;

    const dCheek = Math.hypot(adx - 0.046, dpy + 0.036, dpz - 0.006);
    const wCheek = Math.exp(-dCheek * dCheek / (2.0 * 0.026 * 0.026)) * fMask;
    qx += sgnX * (zygProm * 0.0086 * cFace) * wCheek;
    qz += (zygProm * 0.0066 * cFace) * wCheek;

    const dMax = Math.hypot(dpx, dpy + 0.056, dpz - 0.020);
    const wMax = Math.exp(-dMax * dMax / (2.0 * 0.026 * 0.026)) * fMask;
    qz += (maxProg * 0.0058 * cFace) * wMax;

    const dJaw = Math.hypot(adx - 0.057, dpy + 0.078, dpz + 0.033);
    const wJaw = Math.exp(-dJaw * dJaw / (2.0 * 0.034 * 0.034)) * fMask;
    qx += sgnX * (mandW * 0.0095 * cFace - 0.0130 * cCurve) * wJaw;
    qz -= (0.0052 * cCurve) * wJaw;

    const dChin = Math.hypot(dpx, dpy + 0.103, dpz - 0.022);
    const wChin = Math.exp(-dChin * dChin / (2.0 * 0.028 * 0.028)) * fMask;
    qz += (chinProj * 0.0082 * cFace - 0.0115 * cCurve) * wChin;
    qy += (-chinProj * 0.0052 * cFace + 0.0065 * cCurve) * wChin;
    qx -= dpx * (0.24 * cCurve) * wChin;

    if (cCurve > 0.005) {
      const pivX = ecx, pivY = neckY + 0.015, pivZ = hcz;
      const k = 0.15 * cCurve * headBlend;
      qx += (qx - pivX) * k; qy += (qy - pivY) * k; qz += (qz - pivZ) * k;
    }
  }
  out[0] = qx; out[1] = qy; out[2] = qz;
  return out;
}

/** Exact JS mirror of Layer-2 humanSoftTissueMorphPoint in js/wgsl/human-morph.js (rest state: m0..m3=0, auA=auB=0). */
export function humanSoftTissueMorphPointJs(qbx, qby, qbz, px, py, pz, spareZ, spareW, bio, out) {
  const female = (spareZ & 2) !== 0;
  const childness = (spareW & 255) * (1.0 / 255.0);
  const elderness = ((spareW >>> 8) & 255) * (1.0 / 255.0);
  const cCurve = childness > 0.001 ? Math.pow(childness, 0.84) : 0.0;
  const approxAge = childness > 0.01 ? hbmMix(16.0, 6.0, childness) : humanAgeFromEldernessJs(elderness);
  const midCurve = hbmS5(34.0, 58.0, approxAge) * (1.0 - cCurve);
  const elderCurve = hbmS5(50.0, 82.0, approxAge) * (1.0 - cCurve);

  const ecx = 0.0, ecy = female ? 1.5738 : 1.6480, ecz = female ? 0.0688 : 0.0720;
  const ipdHalf = hbmCl(female ? 0.0330 : 0.0379, 0.026, 0.044);
  const pelvisY = female ? 0.962 : 0.960;
  const shY = female ? 1.375 : 1.419;
  const neckY = ecy - 0.170;
  const spineZ = ecz - 0.145;
  const hcx = ecx, hcy = ecy - 0.005, hcz = ecz - 0.085;

  const muscle = bio[10], adip = bio[11], gynAnd = bio[12], buccal = bio[13];
  const cF = 1.0 - 0.68 * cCurve;
  const cFace = 1.0 - 0.80 * cCurve;
  let qx = qbx, qy = qby, qz = qbz;

  const footLock = hbmS5(0.06, 0.18, py);
  const armMask = 1.0 - hbmS5(0.18, 0.34, Math.abs(px));
  const belowNeck = 1.0 - hbmS5(neckY - 0.04, neckY + 0.05, py);
  const torsoMask = hbmS5(0.68, 0.88, py) * belowNeck * armMask;
  const shU = (py - shY) / 0.13;
  const chestU = (py - (shY - 0.12)) / 0.15;
  const hipU = (py - (pelvisY - 0.06)) / 0.16;
  const waistU = (py - (pelvisY + 0.07)) / 0.15;
  const shBand = Math.exp(-(shU * shU)) * belowNeck * armMask;
  const chestBand = Math.exp(-(chestU * chestU)) * belowNeck * armMask;
  const hipBand = Math.exp(-(hipU * hipU)) * armMask;
  const waistBand = Math.exp(-(waistU * waistU)) * armMask;
  const legBand = hbmS5(0.14, 0.35, py) * (1.0 - hbmS5(0.76, 0.92, py));
  const relZ = pz - spineZ;

  const midLean = midCurve * (1.0 - 0.55 * elderCurve);
  const softXZ = ((adip * 0.044 + muscle * 0.028) * cF - 0.020 * cCurve + 0.014 * midLean - 0.014 * elderCurve) * torsoMask
    + ((adip * 0.032 + muscle * 0.030 - gynAnd * 0.016) * cF - 0.013 * cCurve + 0.008 * midLean - 0.028 * elderCurve) * legBand;
  const shSoft = (muscle * 0.022 * cF - 0.010 * elderCurve) * shBand;
  const hipSoft = (-gynAnd * 0.024 * cF + 0.012 * midLean - 0.004 * elderCurve) * hipBand;
  const waistSoft = ((adip * 0.028 + gynAnd * 0.028 - muscle * 0.018) * cF + 0.028 * midLean - 0.008 * elderCurve) * waistBand;
  const chestSoft = (muscle * 0.022 * cF + 0.012 * midLean - 0.006 * elderCurve) * chestBand;

  qx += px * (softXZ + shSoft + hipSoft + waistSoft) * footLock;
  qz += relZ * (softXZ + chestSoft + hipSoft * 0.72 + waistSoft) * footLock;

  const frontW = hbmS5(-0.02, 0.08, relZ);
  const youngBelly = 0.0075 * hbmS5(0.42, 0.92, childness);
  const bellyAmt = Math.max(-0.012, (adip * 0.016 + Math.max(0.0, gynAnd) * 0.010 + 0.017 * midLean + 0.006 * elderCurve) * (1.0 - 0.90 * cCurve) + youngBelly);
  qz += bellyAmt * waistBand * frontW * footLock;

  const armSide = hbmS5(0.16, 0.26, Math.abs(px)) * hbmS5(1.16, 1.28, py);
  if (armSide > 0.001) {
    const handT = hbmS5(0.60, 0.72, Math.abs(px));
    const foreT = hbmS5(0.38, 0.62, Math.abs(px));
    const armY = female ? 1.368 : 1.405;
    const armZ = female ? -0.056 : -0.045;
    const softArm = ((muscle * 0.052 + adip * 0.028) * cF - 0.020 * cCurve + 0.012 * midLean - 0.043 * elderCurve) * (1.0 - handT);
    qy += (py - armY) * softArm * armSide - 0.002 * elderCurve * (1.0 - foreT) * armSide;
    qz += (pz - armZ) * softArm * armSide;
  }

  const headBlend = hbmS5(neckY - 0.035, neckY + 0.055, py);
  if (headBlend > 0.0005) {
    const dpx = px - ecx, dpy = py - ecy, dpz = pz - ecz;
    const adx = Math.abs(dpx), sgnX = dpx >= 0.0 ? 1.0 : -1.0;
    const hrx = px - hcx;
    const noseTip = bio[23], noseAlae = bio[24], lipFull = bio[29], earScale = bio[30];
    const dEye = Math.min(Math.hypot(dpx - ipdHalf, dpy, dpz), Math.hypot(dpx + ipdHalf, dpy, dpz));
    const eyeSafe = hbmS5(0.017, 0.031, dEye);
    const fMask = headBlend * eyeSafe;
    const cHeadScale = 1.0 + 0.15 * cCurve * headBlend;
    let dsx = 0, dsy = 0, dsz = 0;

    dsx += hrx * (adip * 0.015 * cF) * fMask;
    const dTip = Math.hypot(dpx, dpy + 0.039, dpz - 0.050);
    const wTip = Math.exp(-dTip * dTip / (2.0 * 0.021 * 0.021)) * fMask;
    dsz += (noseTip * 0.0058 * cFace - 0.0135 * cCurve) * wTip;
    dsy += (-noseTip * 0.0030 * cFace + 0.0078 * cCurve) * wTip;
    dsx += dpx * (noseAlae * 0.21 * cFace - 0.27 * cCurve) * wTip;

    const dCheek = Math.hypot(adx - 0.046, dpy + 0.036, dpz - 0.006);
    const wCheek = Math.exp(-dCheek * dCheek / (2.0 * 0.026 * 0.026)) * fMask;
    dsx += sgnX * (buccal * 0.0030 * cF + adip * 0.0018 * cF + 0.0035 * cCurve) * wCheek;
    dsz += (buccal * 0.0028 * cF + 0.0048 * cCurve) * wCheek;

    if (cCurve > 0.005) {
      const dBucc = Math.hypot(adx - 0.042, dpy + 0.055, dpz - 0.010);
      const wBucc = Math.exp(-dBucc * dBucc / (2.0 * 0.031 * 0.031)) * fMask;
      dsx += sgnX * (0.0128 * cCurve) * wBucc;
      dsz += (0.0112 * cCurve) * wBucc;
      dsy -= (0.0022 * cCurve) * wBucc;
    }

    const dJaw = Math.hypot(adx - 0.057, dpy + 0.078, dpz + 0.033);
    const wJaw = Math.exp(-dJaw * dJaw / (2.0 * 0.034 * 0.034)) * fMask;
    dsx += sgnX * (adip * 0.0024 * cF) * wJaw;

    const mouthRelY = -0.073;
    const slitGuard = hbmS5(0.0032, 0.0085, Math.abs(dpy - mouthRelY));
    const dLip = Math.hypot(dpx * 0.75, dpy - mouthRelY, dpz - 0.021);
    const wLip = Math.exp(-dLip * dLip / (2.0 * 0.018 * 0.018)) * fMask * slitGuard;
    dsz += (lipFull * 0.0036 * cF + 0.0016 * cCurve) * wLip;
    dsy += hbmSgn(dpy - mouthRelY) * (lipFull * 0.0024 * cF + 0.0008 * cCurve) * wLip;
    if (cCurve > 0.005) {
      const wMouthW = Math.exp(-dLip * dLip / (2.0 * 0.026 * 0.026)) * fMask;
      dsx -= dpx * (0.13 * cCurve) * wMouthW;
    }

    const dEar = Math.hypot(adx - 0.092, dpy + 0.009, dpz + 0.105);
    const wEar = Math.exp(-dEar * dEar / (2.0 * 0.029 * 0.029)) * fMask;
    dsx += sgnX * (earScale * 0.0036 * cFace - 0.0060 * cCurve) * wEar;
    dsy += (dpy + 0.009) * (earScale * 0.10 * cFace - 0.28 * cCurve) * wEar;
    dsz += (dpz + 0.105) * (earScale * 0.08 * cFace - 0.25 * cCurve) * wEar;

    if (midCurve > 0.005 || elderCurve > 0.005) {
      const dTemp = Math.hypot(adx - 0.056, dpy - 0.028, dpz + 0.026);
      const wTemp = Math.exp(-dTemp * dTemp / (2.0 * 0.021 * 0.021)) * fMask;
      dsx -= sgnX * (0.0014 * midCurve + 0.0038 * elderCurve) * wTemp;
      dsz -= (0.0008 * midCurve + 0.0020 * elderCurve) * wTemp;

      const dSubMal = Math.hypot(adx - 0.048, dpy + 0.050, dpz - 0.006);
      const wSubMal = Math.exp(-dSubMal * dSubMal / (2.0 * 0.022 * 0.022)) * fMask;
      dsx -= sgnX * (0.0012 * midCurve + 0.0038 * elderCurve) * wSubMal;
      dsz -= (0.0010 * midCurve + 0.0032 * elderCurve) * wSubMal;

      const dTear = Math.hypot(adx - 0.028, dpy + 0.022, dpz - 0.016);
      const wTear = Math.exp(-dTear * dTear / (2.0 * 0.013 * 0.013)) * fMask;
      dsz -= (0.0009 * midCurve + 0.0024 * elderCurve) * wTear;
      dsy -= (0.0005 * midCurve + 0.0014 * elderCurve) * wTear;

      const dHood = Math.hypot(adx - 0.036, dpy - 0.016, dpz - 0.020);
      const wHood = Math.exp(-dHood * dHood / (2.0 * 0.014 * 0.014)) * fMask;
      dsy -= (0.0008 * midCurve + 0.0026 * elderCurve) * wHood;
      dsz += (0.0006 * midCurve + 0.0018 * elderCurve) * wHood;

      const nlU = hbmCl((-dpy - 0.038) / 0.044, 0.0, 1.0);
      const nlAxisX = hbmMix(0.020, 0.037, nlU);
      const nlSpan = hbmS5(-0.088, -0.074, dpy) * (1.0 - hbmS5(-0.044, -0.030, dpy)) * hbmS5(-0.015, 0.018, dpz);
      const nlDx = adx - nlAxisX;
      const nlGroove = Math.exp(-(nlDx * nlDx) / (2.0 * 0.0055 * 0.0055)) * nlSpan * fMask * slitGuard;
      const nlRoll = Math.exp(-((nlDx - 0.009) * (nlDx - 0.009)) / (2.0 * 0.0085 * 0.0085)) * nlSpan * fMask * slitGuard;
      dsz -= (0.0009 * midCurve + 0.0026 * elderCurve) * nlGroove;
      dsz += (0.0008 * midCurve + 0.0020 * elderCurve) * nlRoll;
      dsy -= (0.0006 * midCurve + 0.0016 * elderCurve) * nlRoll;

      const dMar = Math.hypot(adx - 0.031, dpy + 0.092, dpz - 0.016);
      const wMar = Math.exp(-dMar * dMar / (2.0 * 0.012 * 0.012)) * fMask * slitGuard;
      dsz -= (0.0006 * midCurve + 0.0020 * elderCurve) * wMar;
      dsy -= (0.0005 * midCurve + 0.0015 * elderCurve) * wMar;

      const dJowl = Math.hypot(adx - 0.046, dpy + 0.092, dpz + 0.008);
      const wJowl = Math.exp(-dJowl * dJowl / (2.0 * 0.022 * 0.022)) * fMask;
      dsy -= (0.0014 * midCurve + 0.0044 * elderCurve) * wJowl;
      dsx += sgnX * (0.0010 * midCurve + 0.0032 * elderCurve) * wJowl;
      dsz += (0.0008 * midCurve + 0.0022 * elderCurve) * wJowl;

      dsz -= (0.0005 * midCurve + 0.0018 * elderCurve) * wLip;
      dsy -= hbmSgn(dpy - mouthRelY) * (0.0004 * midCurve + 0.0013 * elderCurve) * wLip;

      dsy -= (0.0007 * midCurve + 0.0026 * elderCurve) * wTip;
      dsz += (0.0005 * midCurve + 0.0015 * elderCurve) * wTip;

      const dLobe = Math.hypot(adx - 0.091, dpy + 0.028, dpz + 0.103);
      const wLobe = Math.exp(-dLobe * dLobe / (2.0 * 0.017 * 0.017)) * fMask;
      dsy -= (0.0008 * midCurve + 0.0034 * elderCurve) * wLobe;
      dsx += sgnX * (0.0004 * midCurve + 0.0014 * elderCurve) * wLobe;

      const dSubMent = Math.hypot(dpx * 0.82, dpy + 0.132, dpz + 0.018);
      const wSubMent = Math.exp(-dSubMent * dSubMent / (2.0 * 0.026 * 0.026)) * fMask;
      dsz += (0.0010 * midCurve + 0.0038 * elderCurve) * wSubMent;
      dsy -= (0.0007 * midCurve + 0.0024 * elderCurve) * wSubMent;
    }
    qx += dsx * cHeadScale; qy += dsy * cHeadScale; qz += dsz * cHeadScale;
  }
  out[0] = qx; out[1] = qy; out[2] = qz;
  return out;
}

function hbmDet3(c0, c1, c2) {
  return c0[0] * (c1[1] * c2[2] - c1[2] * c2[1])
    - c1[0] * (c0[1] * c2[2] - c0[2] * c2[1])
    + c2[0] * (c0[1] * c1[2] - c0[2] * c1[1]);
}

function hbmSegSegDist3(a0, a1, b0, b1) {
  const ux = a1[0] - a0[0], uy = a1[1] - a0[1], uz = a1[2] - a0[2];
  const vx = b1[0] - b0[0], vy = b1[1] - b0[1], vz = b1[2] - b0[2];
  const wx = a0[0] - b0[0], wy = a0[1] - b0[1], wz = a0[2] - b0[2];
  const a = ux * ux + uy * uy + uz * uz, b = ux * vx + uy * vy + uz * vz, c = vx * vx + vy * vy + vz * vz;
  const d = ux * wx + uy * wy + uz * wz, e = vx * wx + vy * wy + vz * wz, D = a * c - b * b;
  let s = 0, t = 0;
  if (D < 1e-12) {
    t = c > 1e-12 ? hbmCl(e / c, 0, 1) : 0;
  } else {
    s = hbmCl((b * e - c * d) / D, 0, 1);
    t = c > 1e-12 ? (b * s + e) / c : 0;
    if (t < 0) { t = 0; s = a > 1e-12 ? hbmCl(-d / a, 0, 1) : 0; }
    else if (t > 1) { t = 1; s = a > 1e-12 ? hbmCl((b - d) / a, 0, 1) : 0; }
  }
  return Math.hypot(a0[0] + s * ux - (b0[0] + t * vx), a0[1] + s * uy - (b0[1] + t * vy), a0[2] + s * uz - (b0[2] + t * vz));
}

/**
 * CPU reference implementation of `musculoMorphBody`: produces bit-matching Float32Array(MBS) to the
 * GPU reset pass js/wgsl/human-body-morph.js from the shared Layer-1 + Layer-2 continuous morph field.
 */
export function bakeHumanMorphedBody(model, bioIn = null, out = null) {
  const L = model.layout, M = model.data;
  const B = humanMorphedBodyLayout(model);
  const MB = out && out.length >= B.MBS ? out : new Float32Array(B.MBS);
  const bio = bioIn ?? neutralHumanBioInput();

  const statureScale = hbmCl(bio[0] > 0.01 ? bio[0] : 1.0, 0.45, 1.35);
  const female = bio[32] < 0.5;
  const childness = hbmCl(bio[33], 0.0, 1.0);
  const elderness = hbmCl(bio[34], 0.0, 1.0);
  const muscleMass = bio[10];
  const spareZ = humanMorphPackZJs(0, female);
  const spareW = humanMorphPackWJs(childness, elderness, false);

  const pTmp = [0, 0, 0], qTmp = [0, 0, 0];
  const evalBone = (px, py, pz, dst) => {
    canonDimorphPointJs(px, py, pz, female, pTmp);
    humanOsteologyMorphPointJs(pTmp[0], pTmp[1], pTmp[2], spareZ, spareW, bio, dst);
    dst[0] *= statureScale; dst[1] *= statureScale; dst[2] *= statureScale;
    return dst;
  };
  const evalSkin = (px, py, pz, dst) => {
    canonDimorphPointJs(px, py, pz, female, pTmp);
    humanOsteologyMorphPointJs(pTmp[0], pTmp[1], pTmp[2], spareZ, spareW, bio, qTmp);
    humanSoftTissueMorphPointJs(qTmp[0], qTmp[1], qTmp[2], pTmp[0], pTmp[1], pTmp[2], spareZ, spareW, bio, dst);
    dst[0] *= statureScale; dst[1] *= statureScale; dst[2] *= statureScale;
    return dst;
  };

  // 1. Evaluate all 65 morphed segment centres, Jacobians, tissue-weighted masses, CoMs, and SPD I6 tensors.
  const NSEG = L.NSEG, NB = L.NB, NJ = L.NJ;
  const cenW = new Float32Array(NSEG * 3);
  const cenM = new Float32Array(NSEG * 3);
  const segDetB = new Float32Array(NSEG);
  const segDetS = new Float32Array(NSEG);
  const segMScale = new Float32Array(NSEG);
  MB.fill(0, B.MB_OFF, B.MB_OFF + NB * 3);
  MB.fill(0, B.MB_MCOM, B.MB_MCOM + NB * 4);

  const muscleBio = hbmCl((female ? 0.86 : 1.0) * (1.0 + 0.24 * muscleMass - 0.18 * elderness), 0.45, 1.60);
  const eps = 0.008;
  const inv2e = 0.5 / eps;
  const pp = [0, 0, 0], pm = [0, 0, 0], comM = [0, 0, 0];
  let totalMass = 0;

  for (let si = 0; si < NSEG; si++) {
    const so = L.M_SEG + si * HB_SEGS;
    const cx = M[so], cy = M[so + 1], cz = M[so + 2];
    cenW[si * 3] = cx; cenW[si * 3 + 1] = cy; cenW[si * 3 + 2] = cz;
    evalBone(cx, cy, cz, pp);
    cenM[si * 3] = pp[0]; cenM[si * 3 + 1] = pp[1]; cenM[si * 3 + 2] = pp[2];
  }

  for (let si = 0; si < NSEG; si++) {
    const so = L.M_SEG + si * HB_SEGS;
    const cx = cenW[si * 3], cy = cenW[si * 3 + 1], cz = cenW[si * 3 + 2];
    const fBone = M[so + 3], fMuscle = M[so + 4], fFat = M[so + 5];
    const firstB = M[so + 6] | 0, segB = M[so + 7] | 0, pSeg = M[so + 8] | 0;
    if (pSeg >= 0) {
      MB[B.MB_OFF + firstB * 3] = cenM[si * 3] - cenM[pSeg * 3];
      MB[B.MB_OFF + firstB * 3 + 1] = cenM[si * 3 + 1] - cenM[pSeg * 3 + 1];
      MB[B.MB_OFF + firstB * 3 + 2] = cenM[si * 3 + 2] - cenM[pSeg * 3 + 2];
    }
    const bo = L.M_BODY + segB * HB_BS;
    const m0 = M[bo + 7];
    const c0x = M[bo + 8], c0y = M[bo + 9], c0z = M[bo + 10];
    const cwX = cx + c0x, cwY = cy + c0y, cwZ = cz + c0z;

    // Centered finite-difference deformation gradients J_bone & J_skin at segment CoM.
    const jb = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const js = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let k = 0; k < 3; k++) {
      const dx = k === 0 ? eps : 0, dy = k === 1 ? eps : 0, dz = k === 2 ? eps : 0;
      evalBone(cwX + dx, cwY + dy, cwZ + dz, pp);
      evalBone(cwX - dx, cwY - dy, cwZ - dz, pm);
      jb[k][0] = (pp[0] - pm[0]) * inv2e; jb[k][1] = (pp[1] - pm[1]) * inv2e; jb[k][2] = (pp[2] - pm[2]) * inv2e;
      evalSkin(cwX + dx, cwY + dy, cwZ + dz, pp);
      evalSkin(cwX - dx, cwY - dy, cwZ - dz, pm);
      js[k][0] = (pp[0] - pm[0]) * inv2e; js[k][1] = (pp[1] - pm[1]) * inv2e; js[k][2] = (pp[2] - pm[2]) * inv2e;
    }
    const dB = hbmCl(Math.abs(hbmDet3(jb[0], jb[1], jb[2])), 0.08, 4.0);
    const dS = hbmCl(Math.abs(hbmDet3(js[0], js[1], js[2])), 0.08, 4.5);
    segDetB[si] = dB; segDetS[si] = dS;

    const bonePart = fBone * dB;
    const musclePart = fMuscle * dB * muscleBio;
    const fatPart = fFat * Math.max(0.35 * dB, dS + 0.35 * Math.max(0.0, dS - dB));
    const mScale = hbmCl(bonePart + musclePart + fatPart, 0.10, 3.20);
    segMScale[si] = mScale;
    const mass = m0 * mScale;
    totalMass += mass;

    evalSkin(cwX, cwY, cwZ, comM);
    const clx = comM[0] - cenM[si * 3], cly = comM[1] - cenM[si * 3 + 1], clz = comM[2] - cenM[si * 3 + 2];
    const mco = B.MB_MCOM + segB * 4;
    MB[mco] = mass; MB[mco + 1] = clx; MB[mco + 2] = cly; MB[mco + 3] = clz;

    // Exact continuum-mechanics SPD inertia tensor transform: I_com0 -> C0 -> C' = mScale * Js * C0 * Js^T -> I' -> I6.
    const I60 = bo + 12;
    const cc0 = c0x * c0x + c0y * c0y + c0z * c0z;
    const I0 = [
      M[I60] - m0 * (cc0 - c0x * c0x), M[I60 + 1] + m0 * c0x * c0y, M[I60 + 2] + m0 * c0x * c0z,
      M[I60 + 6] + m0 * c0y * c0x, M[I60 + 7] - m0 * (cc0 - c0y * c0y), M[I60 + 8] + m0 * c0y * c0z,
      M[I60 + 12] + m0 * c0z * c0x, M[I60 + 13] + m0 * c0z * c0y, M[I60 + 14] - m0 * (cc0 - c0z * c0z),
    ];
    const trI0 = 0.5 * (I0[0] + I0[4] + I0[8]);
    const C0 = [
      Math.max(1e-12, trI0 - I0[0]), -I0[1], -I0[2],
      -I0[3], Math.max(1e-12, trI0 - I0[4]), -I0[5],
      -I0[6], -I0[7], Math.max(1e-12, trI0 - I0[8]),
    ];
    // Js is stored by columns js[col][row]: J_rc = js[c][r].
    // T = Js * C0, then Cm = mScale * T * Js^T.
    const T = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      T[r * 3 + c] = js[0][r] * C0[c] + js[1][r] * C0[3 + c] + js[2][r] * C0[6 + c];
    }
    const Cm = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      Cm[r * 3 + c] = mScale * (T[r * 3] * js[0][c] + T[r * 3 + 1] * js[1][c] + T[r * 3 + 2] * js[2][c]);
    }
    const trCm = Cm[0] + Cm[4] + Cm[8];
    const Im = [
      trCm - Cm[0], -Cm[1], -Cm[2],
      -Cm[3], trCm - Cm[4], -Cm[5],
      -Cm[6], -Cm[7], trCm - Cm[8],
    ];
    const io = B.MB_I6 + si * 36;
    const cc = clx * clx + cly * cly + clz * clz;
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const cv = (r === 0 ? clx : (r === 1 ? cly : clz)) * (c === 0 ? clx : (c === 1 ? cly : clz));
      MB[io + r * 6 + c] = Im[r * 3 + c] + mass * ((r === c ? cc : 0) - cv);
    }
    const sk = [[0, -clz, cly], [clz, 0, -clx], [-cly, clx, 0]];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      MB[io + r * 6 + 3 + c] = mass * sk[r][c];
      MB[io + (3 + r) * 6 + c] = mass * sk[c][r];
      MB[io + (3 + r) * 6 + 3 + c] = r === c ? mass : 0;
    }
  }

  const massRatio = totalMass / Math.max(M[0], 1e-4);

  // 2. All 270 ground/skin contacts: morphed position, stretched radius/depth, effective-mass-scaled compliance.
  for (let ci = 0; ci < L.NC; ci++) {
    const o = L.M_CT + ci * HB_CS;
    const bi = M[o] | 0;
    const si = M[L.M_BODY + bi * HB_BS + 11] | 0;
    const pwX = cenW[si * 3] + M[o + 1], pwY = cenW[si * 3 + 1] + M[o + 2], pwZ = cenW[si * 3 + 2] + M[o + 3];
    evalSkin(pwX, pwY, pwZ, pp);
    const linS = Math.cbrt(segDetS[si]);
    const kScale = hbmCl(0.5 * massRatio + 0.5 * segMScale[si], 0.16, 2.60);
    const dst = B.MB_CT + ci * 10;
    MB[dst] = pp[0] - cenM[si * 3];
    MB[dst + 1] = pp[1] - cenM[si * 3 + 1];
    MB[dst + 2] = pp[2] - cenM[si * 3 + 2];
    MB[dst + 3] = M[o + 4] * linS;
    MB[dst + 4] = M[o + 5] * kScale;
    MB[dst + 5] = M[o + 6] * kScale;
    MB[dst + 6] = M[o + 7] * linS;
    MB[dst + 7] = M[o + 8] * kScale;
    MB[dst + 8] = M[o + 9] * kScale;
    MB[dst + 9] = M[o + 10] * kScale;
  }

  // 3. All 18 volumetric flesh + measured garment self-collision capsules (refitted directly from M_skin probes!).
  const capOut = B.MB_CAP;
  const gScale = statureScale * (female ? HUMAN_FEMALE_CANON_SCALE : 1.0);
  let padTorso = 0, padHip = 0, padArm = 0;
  for (let ci = 0; ci < L.NCAP; ci++) {
    const o = L.M_CAP + ci * HB_CAPS;
    const mo = L.M_CAPM + ci * HB_CAPM;
    const si = M[mo] | 0;
    const r0 = M[o + 7];
    const axW = cenW[si * 3] + M[o + 1], ayW = cenW[si * 3 + 1] + M[o + 2], azW = cenW[si * 3 + 2] + M[o + 3];
    const bxW = cenW[si * 3] + M[o + 4], byW = cenW[si * 3 + 1] + M[o + 5], bzW = cenW[si * 3 + 2] + M[o + 6];
    let ux = bxW - axW, uy = byW - ayW, uz = bzW - azW;
    const ul = Math.hypot(ux, uy, uz);
    if (ul > 1e-6) { ux /= ul; uy /= ul; uz /= ul; } else { ux = 0; uy = 1; uz = 0; }
    // Deterministic orthonormal basis (e1, e2) perpendicular to capsule axis u.
    let hx = Math.abs(uy) < 0.9 ? 0 : 1, hy = Math.abs(uy) < 0.9 ? 1 : 0, hz = 0;
    let e1x = uy * hz - uz * hy, e1y = uz * hx - ux * hz, e1z = ux * hy - uy * hx;
    const e1l = Math.hypot(e1x, e1y, e1z) || 1; e1x /= e1l; e1y /= e1l; e1z /= e1l;
    const e2x = uy * e1z - uz * e1y, e2y = uz * e1x - ux * e1z, e2z = ux * e1y - uy * e1x;

    // Outer tip probes (aW - r0*u, bW + r0*u) + 4 orthogonal radial probes at midpoint -> zero-assumption refit!
    const tipA = [0, 0, 0], tipB = [0, 0, 0];
    evalSkin(axW - r0 * ux, ayW - r0 * uy, azW - r0 * uz, tipA);
    evalSkin(bxW + r0 * ux, byW + r0 * uy, bzW + r0 * uz, tipB);
    const midMx = 0.5 * (tipA[0] + tipB[0]), midMy = 0.5 * (tipA[1] + tipB[1]), midMz = 0.5 * (tipA[2] + tipB[2]);
    const halfSpanM = 0.5 * Math.hypot(tipB[0] - tipA[0], tipB[1] - tipA[1], tipB[2] - tipA[2]);
    let uMx = tipB[0] - tipA[0], uMy = tipB[1] - tipA[1], uMz = tipB[2] - tipA[2];
    const uMl = Math.hypot(uMx, uMy, uMz);
    if (uMl > 1e-6) { uMx /= uMl; uMy /= uMl; uMz /= uMl; } else { uMx = ux; uMy = uy; uMz = uz; }

    const midWx = 0.5 * (axW + bxW), midWy = 0.5 * (ayW + byW), midWz = 0.5 * (azW + bzW);
    const p1p = [0, 0, 0], p1m = [0, 0, 0], p2p = [0, 0, 0], p2m = [0, 0, 0];
    evalSkin(midWx + r0 * e1x, midWy + r0 * e1y, midWz + r0 * e1z, p1p);
    evalSkin(midWx - r0 * e1x, midWy - r0 * e1y, midWz - r0 * e1z, p1m);
    evalSkin(midWx + r0 * e2x, midWy + r0 * e2y, midWz + r0 * e2z, p2p);
    evalSkin(midWx - r0 * e2x, midWy - r0 * e2y, midWz - r0 * e2z, p2m);
    const perpD = (pt) => {
      const rx = pt[0] - midMx, ry = pt[1] - midMy, rz = pt[2] - midMz;
      const proj = rx * uMx + ry * uMy + rz * uMz;
      return Math.hypot(rx - proj * uMx, ry - proj * uMy, rz - proj * uMz);
    };
    const rFlesh = hbmCl(0.25 * (perpD(p1p) + perpD(p1m) + perpD(p2p) + perpD(p2m)), 0.008, 0.35);
    const halfSeg = Math.max(0.004, halfSpanM - rFlesh);
    const clothPad = Math.max(0, bio[HUMAN_BIO_PAD_OFF + ci] || 0) * gScale;
    const dst = capOut + ci * 8;
    MB[dst] = midMx - halfSeg * uMx - cenM[si * 3];
    MB[dst + 1] = midMy - halfSeg * uMy - cenM[si * 3 + 1];
    MB[dst + 2] = midMz - halfSeg * uMz - cenM[si * 3 + 2];
    MB[dst + 3] = midMx + halfSeg * uMx - cenM[si * 3];
    MB[dst + 4] = midMy + halfSeg * uMy - cenM[si * 3 + 1];
    MB[dst + 5] = midMz + halfSeg * uMz - cenM[si * 3 + 2];
    MB[dst + 6] = rFlesh;
    MB[dst + 7] = clothPad;

    const reg = M[mo + 1] | 0;
    if (reg === 2) {
      if (si === 0) padHip = Math.max(padHip, clothPad);
      else padTorso = Math.max(padTorso, clothPad);
    } else if (reg === 3 && clothPad > padHip) {
      padHip = Math.max(padHip, clothPad);
    } else if (reg === 1) {
      padArm = Math.max(padArm, clothPad);
    }
  }

  // 4. All 807 muscle lines: morphed rest length ratio & adiposity-decoupled PCSA fmax (zero spline rebake!).
  const pcsaBio = hbmCl((female ? 0.78 : 1.0) * (1.0 + 0.30 * muscleMass - 0.20 * elderness - 0.14 * childness), 0.30, 1.85);
  let fmaxSum0 = 0, fmaxSumM = 0;
  const pPrevW = [0, 0, 0], pPrevM = [0, 0, 0], pCurM = [0, 0, 0];
  for (let m = 0; m < L.NM; m++) {
    const o = L.M_LINE + m * HB_LS;
    const np = M[o + 5] | 0, p0 = M[o + 6] | 0;
    const polyOff = M[L.M_POLYMAP + m] | 0;
    let len0 = 0, lenM = 0;
    let segFirst = 0, segLast = 0;
    for (let i = 0; i < np; i++) {
      const po = L.M_PT + (p0 + i) * HB_PS;
      const bi = M[po] | 0;
      const si = M[L.M_BODY + bi * HB_BS + 11] | 0;
      if (i === 0) segFirst = si;
      segLast = si;
      const wx = cenW[si * 3] + M[po + 1], wy = cenW[si * 3 + 1] + M[po + 2], wz = cenW[si * 3 + 2] + M[po + 3];
      evalBone(wx, wy, wz, pCurM);
      if (polyOff >= 0) {
        const dstP = B.MB_POLY + (polyOff + i) * 3;
        MB[dstP] = pCurM[0] - cenM[si * 3];
        MB[dstP + 1] = pCurM[1] - cenM[si * 3 + 1];
        MB[dstP + 2] = pCurM[2] - cenM[si * 3 + 2];
      }
      if (i > 0) {
        len0 += Math.hypot(wx - pPrevW[0], wy - pPrevW[1], wz - pPrevW[2]);
        lenM += Math.hypot(pCurM[0] - pPrevM[0], pCurM[1] - pPrevM[1], pCurM[2] - pPrevM[2]);
      }
      pPrevW[0] = wx; pPrevW[1] = wy; pPrevW[2] = wz;
      pPrevM[0] = pCurM[0]; pPrevM[1] = pCurM[1]; pPrevM[2] = pCurM[2];
    }
    const lenScale = hbmCl(len0 > 1e-5 ? lenM / len0 : statureScale, 0.35, 1.85);
    const detBm = 0.5 * (segDetB[segFirst] + segDetB[segLast]);
    const areaBone = detBm / Math.max(lenScale, 0.25);
    const isMuscle = M[o + 10] > 0.5;
    const fScale = isMuscle ? hbmCl(areaBone * pcsaBio, 0.10, 2.50) : hbmCl(areaBone, 0.10, 2.50);
    const fmaxM = M[o + 1] * fScale;
    if (isMuscle) { fmaxSum0 += M[o + 1]; fmaxSumM += fmaxM; }
    const dst = B.MB_LINE + m * 4;
    MB[dst] = fmaxM;
    MB[dst + 1] = M[o + 2] * lenScale;
    MB[dst + 2] = M[o + 3] * lenScale;
    MB[dst + 3] = lenScale;
  }
  const strengthRatio = fmaxSum0 > 1e-4 ? fmaxSumM / fmaxSum0 : 1.0;

  // 5. All 104 joint passive tissue & pose-teacher gains scaled by local segment rotational inertia & strength.
  const effStature = statureScale * (female ? HUMAN_FEMALE_CANON_SCALE : 1.0);
  for (let j = 0; j < NJ; j++) {
    const o = L.M_JOINT + j * HB_JS;
    const si = M[o + 6] | 0;
    const lS = Math.cbrt(segDetB[si]);
    const iScale = hbmCl(segMScale[si] * lS * lS, 0.08, 3.80);
    const dst = B.MB_JOINT + j * 4;
    MB[dst] = M[o + 2] * iScale;     // stop
    MB[dst + 1] = M[o + 4] * iScale; // disc
    MB[dst + 2] = M[o + 5] * iScale; // damping
    MB[dst + 3] = M[o + 3] * iScale; // armature

    const to = L.M_TEACH + j * 3;
    const tDst = B.MB_TEACH + j * 3;
    const capScale = hbmCl(strengthRatio * effStature, 0.10, 2.80);
    MB[tDst] = M[to] * iScale;
    MB[tDst + 1] = M[to + 1] * iScale;
    MB[tDst + 2] = M[to + 2] * capScale;
  }

  // 6. Exact actor standPelvisY, standHeadY, and collision-free standing arm abduction delta (evaluated in anatomicalPose!).
  // Forward kinematics of the morphed skeleton in anatomicalPose (pure tree walk, zero allocations).
  const Rw = new Float64Array(NB * 9);
  const Pw = new Float64Array(NB * 3);
  Rw[0] = 1; Rw[4] = 1; Rw[8] = 1;
  const qAnat = model.anatomicalPose;
  const jAbdL = model.jointIndex('upperarm_l.abduct');
  const jAbdR = model.jointIndex('upperarm_r.abduct');
  const evalAnatFK = (abdDelta) => {
    Pw[0] = 0; Pw[1] = 0; Pw[2] = 0;
    for (let i = 1; i < NB; i++) {
      const b = L.M_BODY + i * HB_BS, p = M[b] | 0;
      const ox = MB[B.MB_OFF + i * 3], oy = MB[B.MB_OFF + i * 3 + 1], oz = MB[B.MB_OFF + i * 3 + 2];
      const ax = M[b + 4], ay = M[b + 5], az = M[b + 6];
      let qj = qAnat ? qAnat[i - 1] : 0;
      if (i - 1 === jAbdL || i - 1 === jAbdR) qj += abdDelta;
      const c = Math.cos(qj), s = Math.sin(qj), t = 1 - c;
      const e0 = t * ax * ax + c, e1 = t * ax * ay + s * az, e2 = t * ax * az - s * ay;
      const e3 = t * ax * ay - s * az, e4 = t * ay * ay + c, e5 = t * ay * az + s * ax;
      const e6 = t * ax * az + s * ay, e7 = t * ay * az - s * ax, e8 = t * az * az + c;
      const rp = p * 9, rc = i * 9;
      Rw[rc] = Rw[rp] * e0 + Rw[rp + 1] * e1 + Rw[rp + 2] * e2;
      Rw[rc + 1] = Rw[rp] * e3 + Rw[rp + 1] * e4 + Rw[rp + 2] * e5;
      Rw[rc + 2] = Rw[rp] * e6 + Rw[rp + 1] * e7 + Rw[rp + 2] * e8;
      Rw[rc + 3] = Rw[rp + 3] * e0 + Rw[rp + 4] * e1 + Rw[rp + 5] * e2;
      Rw[rc + 4] = Rw[rp + 3] * e3 + Rw[rp + 4] * e4 + Rw[rp + 5] * e5;
      Rw[rc + 5] = Rw[rp + 3] * e6 + Rw[rp + 4] * e7 + Rw[rp + 5] * e8;
      Rw[rc + 6] = Rw[rp + 6] * e0 + Rw[rp + 7] * e1 + Rw[rp + 8] * e2;
      Rw[rc + 7] = Rw[rp + 6] * e3 + Rw[rp + 7] * e4 + Rw[rp + 8] * e5;
      Rw[rc + 8] = Rw[rp + 6] * e6 + Rw[rp + 7] * e7 + Rw[rp + 8] * e8;
      Pw[i * 3] = Pw[p * 3] + Rw[rp] * ox + Rw[rp + 1] * oy + Rw[rp + 2] * oz;
      Pw[i * 3 + 1] = Pw[p * 3 + 1] + Rw[rp + 3] * ox + Rw[rp + 4] * oy + Rw[rp + 5] * oz;
      Pw[i * 3 + 2] = Pw[p * 3 + 2] + Rw[rp + 6] * ox + Rw[rp + 7] * oy + Rw[rp + 8] * oz;
    }
  };

  evalAnatFK(0.0);
  let low = Infinity;
  for (let ci = 0; ci < L.NC; ci++) {
    const bi = M[L.M_CT + ci * HB_CS] | 0;
    const dst = B.MB_CT + ci * 10;
    const r = bi * 9;
    const wy = Pw[bi * 3 + 1] + Rw[r + 3] * MB[dst] + Rw[r + 4] * MB[dst + 1] + Rw[r + 5] * MB[dst + 2] - MB[dst + 3];
    if (wy < low) low = wy;
  }
  const standPelvisY = 0.0005 - low;
  const bHead = model.segBody[model.json.segments.findIndex((s) => s.name === 'head')];
  const standHeadY = Pw[bHead * 3 + 1] + standPelvisY;

  // Compute exact minimum outward shoulder abduction delta from THIS actor's morphed arm vs torso/hip flesh+garment capsules!
  const capW = (ci, aOut, bOut) => {
    const bi = M[L.M_CAP + ci * HB_CAPS] | 0;
    const co = capOut + ci * 8;
    const r = bi * 9, p = bi * 3;
    aOut[0] = Pw[p] + Rw[r] * MB[co] + Rw[r + 1] * MB[co + 1] + Rw[r + 2] * MB[co + 2];
    aOut[1] = Pw[p + 1] + Rw[r + 3] * MB[co] + Rw[r + 4] * MB[co + 1] + Rw[r + 5] * MB[co + 2];
    aOut[2] = Pw[p + 2] + Rw[r + 6] * MB[co] + Rw[r + 7] * MB[co + 1] + Rw[r + 8] * MB[co + 2];
    bOut[0] = Pw[p] + Rw[r] * MB[co + 3] + Rw[r + 1] * MB[co + 4] + Rw[r + 2] * MB[co + 5];
    bOut[1] = Pw[p + 1] + Rw[r + 3] * MB[co + 3] + Rw[r + 4] * MB[co + 4] + Rw[r + 5] * MB[co + 5];
    bOut[2] = Pw[p + 2] + Rw[r + 6] * MB[co + 3] + Rw[r + 7] * MB[co + 4] + Rw[r + 8] * MB[co + 5];
    return MB[co + 6] + 0.50 * MB[co + 7];
  };
  let armAbdDelta = 0.0;
  const ca0 = [0, 0, 0], ca1 = [0, 0, 0], cb0 = [0, 0, 0], cb1 = [0, 0, 0];
  for (let it = 0; it < 4; it++) {
    if (it > 0) evalAnatFK(armAbdDelta);
    let maxPen = 0.0;
    for (let pi = 0; pi < L.NPAIR; pi++) {
      const iA = M[L.M_PAIR + pi * 2] | 0, iB = M[L.M_PAIR + pi * 2 + 1] | 0;
      const rA = M[L.M_CAPM + iA * HB_CAPM + 1] | 0, rB = M[L.M_CAPM + iB * HB_CAPM + 1] | 0;
      if (!((rA === 1 && (rB === 2 || rB === 3)) || (rB === 1 && (rA === 2 || rA === 3)))) continue;
      const radA = capW(iA, ca0, ca1), radB = capW(iB, cb0, cb1);
      const pen = (radA + radB) - hbmSegSegDist3(ca0, ca1, cb0, cb1);
      if (pen > maxPen) maxPen = pen;
    }
    if (maxPen <= 0.002) break;
    armAbdDelta = hbmCl(armAbdDelta + Math.atan2(maxPen + 0.005, 0.34 * effStature), 0.0, 0.32);
  }

  // 7. Write MB_HEAD and 23-float L<->R symmetric MB_OBS.
  const statureObs = standHeadY / Math.max(model.standHeadY || 1.565, 0.5);
  MB[B.MB_HEAD + MB_H.MASS] = totalMass;
  MB[B.MB_HEAD + MB_H.WEIGHT] = totalMass * HBM_GRAV;
  MB[B.MB_HEAD + MB_H.STAND_Y] = standPelvisY;
  MB[B.MB_HEAD + MB_H.STAND_HEAD] = standHeadY;
  MB[B.MB_HEAD + MB_H.STATURE] = statureObs;
  MB[B.MB_HEAD + MB_H.MASS_RATIO] = massRatio;
  MB[B.MB_HEAD + MB_H.STRENGTH_RATIO] = strengthRatio;
  MB[B.MB_HEAD + MB_H.ARM_ABD_DELTA] = armAbdDelta;

  const ob = B.MB_OBS;
  MB[ob + 0] = hbmCl((statureObs - 1.0) / 0.5, -1.5, 1.5);
  for (let k = 1; k <= 12; k++) MB[ob + k] = hbmCl(bio[k], -1.5, 1.5);
  MB[ob + 13] = female ? -1.0 : 1.0;
  MB[ob + 14] = childness;
  MB[ob + 15] = elderness;
  MB[ob + 16] = hbmCl(bio[14], -1.5, 1.5); // cephalicIndex
  MB[ob + 17] = hbmCl(bio[15], -1.5, 1.5); // faceHeight
  MB[ob + 18] = hbmCl((massRatio - 1.0) / 0.6, -1.5, 1.5);
  MB[ob + 19] = hbmCl((strengthRatio - 1.0) / 0.6, -1.5, 1.5);
  MB[ob + 20] = hbmCl(padTorso / 0.08, 0.0, 1.5);
  MB[ob + 21] = hbmCl(padHip / 0.09, 0.0, 1.5);
  MB[ob + 22] = hbmCl(padArm / 0.06, 0.0, 1.5);
  return MB;
}
