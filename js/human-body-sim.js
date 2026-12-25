// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// CPU solver for the musculoskeletal human body (js/human-body.js): the reference for the GPU solver
// (js/wgsl/human-body-physics.js), and the one used for single roll-outs and clips. Same articulated-body method and
// contact law as js/biped-torque-sim.js, written over the body table so it serves any body laid out that way.
//
// What moves the body here is muscle: each line of action has a length measured along its points on the bones, its
// tension comes from a Hill model (activation, force-length, force-velocity, passive stretch) and acts on every joint
// it spans through the moment arm its path really has there. Joints resist with discs, ligament end stops and
// viscosity. There are no joint motors.
import { HB_BS, HB_JS, HB_CS, HB_LS, HB_PS, HB_XS, HB_GS, HB_CAPS, HB_PAIRS, HB_CAPM, HB_MAX_POINTS, humanRouteSpline } from './human-body.js';
import { humanMorphedBodyLayout, neutralHumanBioInput, bakeHumanMorphedBody, MB_H } from './human-body-morph.js';

export const HB_SUBSTEP_DT = 0.005;
export const HB_CONTROL_DT = 0.020;
export const HB_ACCAP = 96;
const HBS_GRAV = 9.80665;
// Hill muscle constants (Millard et al. 2013 / Thelen 2003 shapes).
export const HB_TAU_ACT = 0.015, HB_TAU_DEACT = 0.050, HB_VMAX = 10.0, HB_FL_WIDTH = 0.45, HB_ACT_MIN = 0.01;

export function muscleForceLength(n) { const u = (n - 1) / HB_FL_WIDTH; return Math.exp(-u * u); }
/** Longest a muscle's fibres get, as a fraction of optimal, at its line's reach across human movement (passive pull there: 12% of peak). */
export const HB_REACH_FIBRE = 1.3;
export function musclePassive(n) { return n <= 1 ? 0 : Math.min(2.0, (Math.exp(4.0 * (n - 1) / 0.6) - 1) / (Math.exp(4.0) - 1)); }
export function musclePassiveSlope(n) { return n <= 1 || musclePassive(n) >= 2.0 ? 0 : (4.0 / 0.6) * Math.exp(4.0 * (n - 1) / 0.6) / (Math.exp(4.0) - 1); }
// v: fibre velocity in optimal lengths per second / HB_VMAX; negative while shortening.
export function muscleForceVelocity(v) {
  if (v <= -1) return 0;
  if (v < 0) return (1 + v) / (1 - v / 0.25);
  return 1 + 0.4 * v / (v + 0.1);
}
export function muscleForceVelocitySlope(v) {
  if (v <= -1) return 0;
  if (v < 0) { const d = 1 - v / 0.25; return (d + (1 + v) / 0.25) / (d * d); }
  return 0.4 * 0.1 / ((v + 0.1) * (v + 0.1));
}

export function createHumanState(model, bioIn = null, { skipMorph = false } = {}) {
  const L = model.layout, NB = L.NB;
  const f = (n) => new Float64Array(n);
  const mbLayout = humanMorphedBodyLayout(model);
  const bio = bioIn ? Float32Array.from(bioIn) : neutralHumanBioInput();
  const useMorph = !skipMorph && Boolean(model.anatomicalPose);
  const mb = useMorph ? bakeHumanMorphedBody(model, bio) : null;
  const st = {
    model, mbLayout, bio, mb,
    pos: f(3), quat: f(4), v0: f(6), q: f(L.NJ), qd: f(L.NJ), act: f(L.NG), cStuck: new Uint8Array(L.NC), cDefl: f(L.NC * 3), time: 0,
    R_w: f(NB * 9), p_w: f(NB * 3), v: f(NB * 6), a: f(NB * 6), R_ip: f(NB * 9), cb: f(NB * 6), fext: f(NB * 6),
    IA: f(NB * 36), IAb: f(NB * 36), pA: f(NB * 6), pAb: f(NB * 6), U: f(NB * 6), D: f(NB), u: f(NB),
    passR: f(L.NJ), passI: f(L.NJ), romR: f(L.NJ), romI: f(L.NJ), romS: f(L.NJ), qdd: f(L.NJ), tauMuscle: f(L.NJ),
    lineLength: f(L.NM), lineForce: f(L.NM), lineCap: f(L.NM), linePassive: f(L.NM), arm: f(L.NX),
    ac: { n: 0, body: new Int32Array(HB_ACCAP), ct: new Int32Array(HB_ACCAP), mode: new Int8Array(HB_ACCAP), slim: f(HB_ACCAP), sden: f(HB_ACCAP), l: f(HB_ACCAP * 3), n3: f(HB_ACCAP * 3), nb: f(HB_ACCAP * 3), vw: f(HB_ACCAP * 3), cw: f(HB_ACCAP * 3), defl: f(HB_ACCAP * 3), fnRhs: f(HB_ACCAP), mn: f(HB_ACCAP), ft: f(HB_ACCAP * 3), mt: f(HB_ACCAP), kt: f(HB_ACCAP), ctD: f(HB_ACCAP), mu: f(HB_ACCAP) },
    comWorld: f(3), comVelWorld: f(3),
    footForceL: 0, footForceR: 0, palmForceL: 0, palmForceR: 0, handBackForce: 0, otherForce: 0, contactForce: 0, selfArmForce: 0,
    footContactL: false, footContactR: false, palmContactL: false, palmContactR: false, clampCount: 0,
  };
  resetHumanState(st);
  return st;
}

/** Updates an existing CPU human state's 56-float biometrics+garment input and rebakes its MB table in place. */
export function setHumanStateBio(st, bioIn) {
  if (bioIn) st.bio.set(bioIn.subarray ? bioIn.subarray(0, st.bio.length) : bioIn);
  else neutralHumanBioInput(st.bio);
  st.mb = bakeHumanMorphedBody(st.model, st.bio, st.mb);
  return st;
}

/** Place the body: joint angles q (rest pose when omitted), root orientation, and (y null) lowest skin point on the ground. */
export function resetHumanState(st, { x = 0, y = null, z = 0, yaw = 0, pitch = 0, roll = 0, q = null, groundY = 0, quat = null } = {}) {
  const L = st.model.layout, B = st.mbLayout, MB = st.mb;
  st.q.fill(0); if (q) st.q.set(q);
  st.qd.fill(0); st.v0.fill(0); st.act.fill(HB_ACT_MIN); st.cStuck.fill(0); st.cDefl.fill(0); st.tauMuscle.fill(0);
  st.time = 0; st.clampCount = 0; st.selfArmForce = 0;
  st.footForceL = 0; st.footForceR = 0; st.palmForceL = 0; st.palmForceR = 0; st.handBackForce = 0; st.otherForce = 0; st.contactForce = 0;
  st.footContactL = false; st.footContactR = false; st.palmContactL = false; st.palmContactR = false;
  const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2), cr = Math.cos(roll / 2), sr = Math.sin(roll / 2);
  const qq = quat ?? [cy * sp * cr + sy * cp * sr, sy * cp * cr - cy * sp * sr, cy * cp * sr - sy * sp * cr, cy * cp * cr + sy * sp * sr];
  const n = Math.hypot(...qq) || 1;
  for (let k = 0; k < 4; k++) st.quat[k] = qq[k] / n;
  st.pos[0] = x; st.pos[1] = y ?? (MB ? MB[B.MB_HEAD + MB_H.STAND_Y] : st.model.standHeight); st.pos[2] = z;
  kinematics(st);
  if (y == null) {
    const M = st.model.data;
    let low = Infinity;
    for (let c = 0; c < L.NC; c++) {
      const o = L.M_CT + c * HB_CS, b = M[o] | 0;
      const co = MB ? B.MB_CT + c * 10 : o + 1;
      const src = MB ?? M;
      const wy = st.p_w[b * 3 + 1] + st.R_w[b * 9 + 3] * src[co] + st.R_w[b * 9 + 4] * src[co + 1] + st.R_w[b * 9 + 5] * src[co + 2] - src[co + 3];
      if (wy < low) low = wy;
    }
    st.pos[1] += groundY + 0.0005 - low;
    kinematics(st);
  }
  return st;
}

const rotW = (R, b, x, y, z, o, k) => { const r = b * 9; o[k] = R[r] * x + R[r + 1] * y + R[r + 2] * z; o[k + 1] = R[r + 3] * x + R[r + 4] * y + R[r + 5] * z; o[k + 2] = R[r + 6] * x + R[r + 7] * y + R[r + 8] * z; };
const rotWT = (R, b, x, y, z, o, k) => { const r = b * 9; o[k] = R[r] * x + R[r + 3] * y + R[r + 6] * z; o[k + 1] = R[r + 1] * x + R[r + 4] * y + R[r + 7] * z; o[k + 2] = R[r + 2] * x + R[r + 5] * y + R[r + 8] * z; };
const t3 = new Float64Array(3), t3b = new Float64Array(3), t3c = new Float64Array(3);

export function kinematics(st) {
  const L = st.model.layout, M = st.model.data, NB = L.NB, B = st.mbLayout, MB = st.mb;
  const R = st.R_w, P = st.p_w, V = st.v, E = st.R_ip, CB = st.cb;
  const x = st.quat[0], y = st.quat[1], z = st.quat[2], w = st.quat[3];
  R[0] = 1 - 2 * (y * y + z * z); R[1] = 2 * (x * y - w * z); R[2] = 2 * (x * z + w * y);
  R[3] = 2 * (x * y + w * z); R[4] = 1 - 2 * (x * x + z * z); R[5] = 2 * (y * z - w * x);
  R[6] = 2 * (x * z - w * y); R[7] = 2 * (y * z + w * x); R[8] = 1 - 2 * (x * x + y * y);
  P[0] = st.pos[0]; P[1] = st.pos[1]; P[2] = st.pos[2];
  for (let k = 0; k < 6; k++) V[k] = st.v0[k];
  for (let i = 1; i < NB; i++) {
    const b = L.M_BODY + i * HB_BS, p = M[b] | 0;
    const ox = MB ? MB[B.MB_OFF + i * 3] : M[b + 1], oy = MB ? MB[B.MB_OFF + i * 3 + 1] : M[b + 2], oz = MB ? MB[B.MB_OFF + i * 3 + 2] : M[b + 3];
    const ax = M[b + 4], ay = M[b + 5], az = M[b + 6];
    const qj = st.q[i - 1], qdj = st.qd[i - 1];
    const c = Math.cos(qj), s = Math.sin(qj), t = 1 - c, e = i * 9;
    E[e] = t * ax * ax + c; E[e + 1] = t * ax * ay + s * az; E[e + 2] = t * ax * az - s * ay;
    E[e + 3] = t * ax * ay - s * az; E[e + 4] = t * ay * ay + c; E[e + 5] = t * ay * az + s * ax;
    E[e + 6] = t * ax * az + s * ay; E[e + 7] = t * ay * az - s * ax; E[e + 8] = t * az * az + c;
    const rp = p * 9, rc = i * 9;
    for (let r = 0; r < 3; r++) for (let cc = 0; cc < 3; cc++) R[rc + r * 3 + cc] = R[rp + r * 3] * E[e + cc * 3] + R[rp + r * 3 + 1] * E[e + cc * 3 + 1] + R[rp + r * 3 + 2] * E[e + cc * 3 + 2];
    rotW(R, p, ox, oy, oz, t3, 0);
    P[i * 3] = P[p * 3] + t3[0]; P[i * 3 + 1] = P[p * 3 + 1] + t3[1]; P[i * 3 + 2] = P[p * 3 + 2] + t3[2];
    const pwx = V[p * 6], pwy = V[p * 6 + 1], pwz = V[p * 6 + 2];
    const slx = V[p * 6 + 3] + (pwy * oz - pwz * oy), sly = V[p * 6 + 4] + (pwz * ox - pwx * oz), slz = V[p * 6 + 5] + (pwx * oy - pwy * ox);
    const jwx = ax * qdj, jwy = ay * qdj, jwz = az * qdj;
    const cwx = E[e] * pwx + E[e + 1] * pwy + E[e + 2] * pwz + jwx, cwy = E[e + 3] * pwx + E[e + 4] * pwy + E[e + 5] * pwz + jwy, cwz = E[e + 6] * pwx + E[e + 7] * pwy + E[e + 8] * pwz + jwz;
    const cvx = E[e] * slx + E[e + 1] * sly + E[e + 2] * slz, cvy = E[e + 3] * slx + E[e + 4] * sly + E[e + 5] * slz, cvz = E[e + 6] * slx + E[e + 7] * sly + E[e + 8] * slz;
    const vo = i * 6;
    V[vo] = cwx; V[vo + 1] = cwy; V[vo + 2] = cwz; V[vo + 3] = cvx; V[vo + 4] = cvy; V[vo + 5] = cvz;
    CB[vo] = cwy * jwz - cwz * jwy; CB[vo + 1] = cwz * jwx - cwx * jwz; CB[vo + 2] = cwx * jwy - cwy * jwx;
    CB[vo + 3] = cvy * jwz - cvz * jwy; CB[vo + 4] = cvz * jwx - cvx * jwz; CB[vo + 5] = cvx * jwy - cvy * jwx;
  }
  let cx = 0, cyy = 0, cz = 0, vx = 0, vy = 0, vz = 0;
  for (let i = 0; i < NB; i++) {
    const b = L.M_BODY + i * HB_BS, m = MB ? MB[B.MB_MCOM + i * 4] : M[b + 7];
    if (m <= 0) continue;
    const lx = MB ? MB[B.MB_MCOM + i * 4 + 1] : M[b + 8], ly = MB ? MB[B.MB_MCOM + i * 4 + 2] : M[b + 9], lz = MB ? MB[B.MB_MCOM + i * 4 + 3] : M[b + 10];
    rotW(R, i, lx, ly, lz, t3, 0);
    cx += m * (P[i * 3] + t3[0]); cyy += m * (P[i * 3 + 1] + t3[1]); cz += m * (P[i * 3 + 2] + t3[2]);
    const vo = i * 6;
    rotW(R, i, V[vo + 3] + (V[vo + 1] * lz - V[vo + 2] * ly), V[vo + 4] + (V[vo + 2] * lx - V[vo] * lz), V[vo + 5] + (V[vo] * ly - V[vo + 1] * lx), t3, 0);
    vx += m * t3[0]; vy += m * t3[1]; vz += m * t3[2];
  }
  const im = 1 / (MB ? MB[B.MB_HEAD + MB_H.MASS] : M[0]);
  st.comWorld[0] = cx * im; st.comWorld[1] = cyy * im; st.comWorld[2] = cz * im;
  st.comVelWorld[0] = vx * im; st.comVelWorld[1] = vy * im; st.comVelWorld[2] = vz * im;
}

const tmp36 = new Float64Array(36), w6 = new Float64Array(6), u6 = new Float64Array(6), pa6 = new Float64Array(6), L0 = new Float64Array(36), y6 = new Float64Array(6);
const ptW = new Float64Array(HB_MAX_POINTS * 3), segU = new Float64Array(HB_MAX_POINTS * 3), armOf = new Float64Array(32);
const rtN = [1, 1, 1], rtT = [0, 0, 0], rtD = [0, 0, 0];

/**
 * Length of a routed muscle line at joint angles q, from its solved route: the length at rest plus, for each joint it
 * crosses, that joint's lattice (js/human-body.js humanRouteSpline). Writes the length's slope at each of the line's
 * joints (its leverage there, metres per radian) into arm[armAt ...].
 */
function routeLength(model, q, m, arm, armAt) {
  const L = model.layout, M = model.data, o = L.M_LINE + m * HB_LS, j0 = M[o + 8] | 0, r0 = M[o + 12] | 0, nr = M[o + 13] | 0;
  let len = M[o + 11];
  for (let g = 0; g < nr; g++) {
    const ro = L.M_RJ + (r0 + g) * HB_GS, nd = M[ro] | 0;
    for (let k = 0; k < nd; k++) {
      const j = (M[L.M_LJ + (j0 + (M[ro + 1 + k] | 0)) * HB_XS] | 0) - 1, lo = M[L.M_JOINT + j * HB_JS], hi = M[L.M_JOINT + j * HB_JS + 1];
      rtN[k] = M[ro + 4 + k] | 0; rtT[k] = (q[j] - lo) / (hi - lo) * (rtN[k] - 1);
    }
    len += humanRouteSpline(M, M[ro + 7] | 0, nd, rtN, rtT, rtD);
    for (let k = 0; k < nd; k++) {
      const x = M[ro + 1 + k] | 0, j = (M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1, lo = M[L.M_JOINT + j * HB_JS], hi = M[L.M_JOINT + j * HB_JS + 1];
      arm[armAt + x] = rtD[k] * (rtN[k] - 1) / (hi - lo);
    }
  }
  return len;
}

function addContactImpedance(IA, io, lx, ly, lz, nbx, nby, nbz, mn, mt) {
  const dm = mn - mt;
  const M00 = mt + dm * nbx * nbx, M01 = dm * nbx * nby, M02 = dm * nbx * nbz, M11 = mt + dm * nby * nby, M12 = dm * nby * nbz, M22 = mt + dm * nbz * nbz;
  const L00 = ly * M02 - lz * M01, L10 = lz * M00 - lx * M02, L20 = lx * M01 - ly * M00;
  const L01 = ly * M12 - lz * M11, L11 = lz * M01 - lx * M12, L21 = lx * M11 - ly * M01;
  const L02 = ly * M22 - lz * M12, L12 = lz * M02 - lx * M22, L22 = lx * M12 - ly * M02;
  const A00 = -L01 * lz + L02 * ly, A01 = L00 * lz - L02 * lx, A02 = -L00 * ly + L01 * lx, A11 = L10 * lz - L12 * lx, A12 = -L10 * ly + L11 * lx, A22 = -L20 * ly + L21 * lx;
  IA[io] += A00; IA[io + 1] += A01; IA[io + 2] += A02; IA[io + 6] += A01; IA[io + 7] += A11; IA[io + 8] += A12; IA[io + 12] += A02; IA[io + 13] += A12; IA[io + 14] += A22;
  IA[io + 3] += L00; IA[io + 4] += L01; IA[io + 5] += L02; IA[io + 9] += L10; IA[io + 10] += L11; IA[io + 11] += L12; IA[io + 15] += L20; IA[io + 16] += L21; IA[io + 17] += L22;
  IA[io + 18] += L00; IA[io + 19] += L10; IA[io + 20] += L20; IA[io + 24] += L01; IA[io + 25] += L11; IA[io + 26] += L21; IA[io + 30] += L02; IA[io + 31] += L12; IA[io + 32] += L22;
  IA[io + 21] += M00; IA[io + 22] += M01; IA[io + 23] += M02; IA[io + 27] += M01; IA[io + 28] += M11; IA[io + 29] += M12; IA[io + 33] += M02; IA[io + 34] += M12; IA[io + 35] += M22;
}

/**
 * One physics step. `excitation` holds one value in [0, 1] a muscle group (null = no neural drive).
 * env: { gravity [3], mu, slope [sx, sz], externalForcePelvis [3], maxIter, dt }.
 */
export function stepHumanSubstep(st, excitation, env = null) {
  const model = st.model, L = model.layout, M = model.data, NB = L.NB, NJ = L.NJ, B = st.mbLayout, MB = st.mb;
  const dt = env?.dt ?? HB_SUBSTEP_DT;
  const grav = env?.gravity, gx = grav ? grav[0] : 0, gy = grav ? grav[1] : -HBS_GRAV, gz = grav ? grav[2] : 0;
  const R = st.R_w, P = st.p_w, V = st.v, A = st.a, E = st.R_ip, CB = st.cb, F = st.fext, IA = st.IA, IAb = st.IAb, pA = st.pA, pAb = st.pAb, U = st.U, Dd = st.D, uu = st.u;
  kinematics(st);

  // Gravity, bare inertias and the velocity-product bias.
  F.fill(0);
  for (let i = 0; i < NB; i++) {
    const b = L.M_BODY + i * HB_BS, m = MB ? MB[B.MB_MCOM + i * 4] : M[b + 7], io = i * 36, vo = i * 6;
    if (m > 0) {
      const iSrc = MB ? MB : M;
      const iOff = MB ? B.MB_I6 + (M[b + 11] | 0) * 36 : b + 12;
      for (let k = 0; k < 36; k++) IAb[io + k] = iSrc[iOff + k];
    } else {
      for (let k = 0; k < 36; k++) IAb[io + k] = 0;
      for (let k = 0; k < 6; k++) pAb[vo + k] = 0;
      continue;
    }
    rotWT(R, i, gx * m, gy * m, gz * m, t3, 0);
    const cx = MB ? MB[B.MB_MCOM + i * 4 + 1] : M[b + 8], cy = MB ? MB[B.MB_MCOM + i * 4 + 2] : M[b + 9], cz = MB ? MB[B.MB_MCOM + i * 4 + 3] : M[b + 10];
    F[vo] = cy * t3[2] - cz * t3[1]; F[vo + 1] = cz * t3[0] - cx * t3[2]; F[vo + 2] = cx * t3[1] - cy * t3[0]; F[vo + 3] = t3[0]; F[vo + 4] = t3[1]; F[vo + 5] = t3[2];
    for (let r = 0; r < 6; r++) { let s = 0; for (let c = 0; c < 6; c++) s += IAb[io + r * 6 + c] * V[vo + c]; w6[r] = s; }
    const v0 = V[vo], v1 = V[vo + 1], v2 = V[vo + 2], v3 = V[vo + 3], v4 = V[vo + 4], v5 = V[vo + 5];
    pAb[vo] = (v1 * w6[2] - v2 * w6[1]) + (v4 * w6[5] - v5 * w6[4]); pAb[vo + 1] = (v2 * w6[0] - v0 * w6[2]) + (v5 * w6[3] - v3 * w6[5]); pAb[vo + 2] = (v0 * w6[1] - v1 * w6[0]) + (v3 * w6[4] - v4 * w6[3]);
    pAb[vo + 3] = v1 * w6[5] - v2 * w6[4]; pAb[vo + 4] = v2 * w6[3] - v0 * w6[5]; pAb[vo + 5] = v0 * w6[4] - v1 * w6[3];
  }
  if (env?.externalForcePelvis) { const ef = env.externalForcePelvis; rotWT(R, 0, ef[0], ef[1], ef[2], t3, 0); F[3] += t3[0]; F[4] += t3[1]; F[5] += t3[2]; }
  const bHandL = model._bHandL ?? (model._bHandL = model.segBody[model.json.segments.findIndex((s) => s.name === 'hand_l')]);
  const bHandR = model._bHandR ?? (model._bHandR = model.segBody[model.json.segments.findIndex((s) => s.name === 'hand_r')]);
  const bElbL = model._bElbL ?? (model._bElbL = model.segBody[model.json.segments.findIndex((s) => s.name === 'lowerarm_l')]);
  const bElbR = model._bElbR ?? (model._bElbR = model.segBody[model.json.segments.findIndex((s) => s.name === 'lowerarm_r')]);
  if (env?.handForceL) { const fl = env.handForceL; rotWT(R, bHandL, fl[0], fl[1], fl[2], t3, 0); F[bHandL * 6 + 3] += t3[0]; F[bHandL * 6 + 4] += t3[1]; F[bHandL * 6 + 5] += t3[2]; }
  if (env?.handForceR) { const fr = env.handForceR; rotWT(R, bHandR, fr[0], fr[1], fr[2], t3, 0); F[bHandR * 6 + 3] += t3[0]; F[bHandR * 6 + 4] += t3[1]; F[bHandR * 6 + 5] += t3[2]; }
  if (env?.rail && env.rail[0] > 0.5) {
    const [rmode, rx, ry, rz, rnx, rnz] = env.rail;
    const limbs = [bHandL, bHandR, bElbL, bElbR];
    for (let li = 0; li < 4; li++) {
      const bi = limbs[li], pwx = P[bi * 3], pwy = P[bi * 3 + 1], pwz = P[bi * 3 + 2];
      const vo = bi * 6;
      rotW(R, bi, V[vo + 3], V[vo + 4], V[vo + 5], t3b, 0);
      const vx = t3b[0], vy = t3b[1], vz = t3b[2];
      let fwx = 0, fwy = 0, fwz = 0;
      if (rmode < 1.5) {
        const dN = (pwx - rx) * rnx + (pwz - rz) * rnz, dY = pwy - ry;
        const qN = Math.max(0, dN), qY = Math.max(0, dY);
        const dist = Math.hypot(qN, qY), pen = 0.055 - dist;
        if (pen > 0 && dN > -0.45 && dY > -0.35) {
          let nx = 0, ny = 1, nz = 0;
          if (dist > 1e-5) { nx = (qN / dist) * rnx; ny = qY / dist; nz = (qN / dist) * rnz; }
          else if (dN > dY) { nx = rnx; ny = 0; nz = rnz; }
          const vn = vx * nx + vy * ny + vz * nz;
          const fn = Math.max(0, Math.min(260, 4200 * Math.min(pen, 0.06) - 160 * vn));
          if (fn > 0) {
            const vtx = vx - vn * nx, vty = vy - vn * ny, vtz = vz - vn * nz, vtm = Math.hypot(vtx, vty, vtz);
            const ftm = Math.min(90 * vtm, 0.85 * fn), fts = vtm > 1e-5 ? -ftm / vtm : 0;
            fwx = fn * nx + fts * vtx; fwy = fn * ny + fts * vty; fwz = fn * nz + fts * vtz;
          }
        }
      } else {
        const dx = pwx - rx, dz = pwz - rz, rDist = Math.hypot(dx, dz), rMast = Math.max(0.03, ry);
        const ux = rDist > 1e-5 ? dx / rDist : 1, uz = rDist > 1e-5 ? dz / rDist : 0;
        const pen = (rMast + 0.045) - rDist;
        if (pen > 0) {
          const vn = vx * ux + vz * uz;
          const fn = Math.max(0, Math.min(260, 4200 * Math.min(pen, 0.06) - 160 * vn));
          fwx += fn * ux; fwz += fn * uz;
        }
        if (li < 2 && rDist < rMast + 0.16 && pwy > 0.70) {
          const gap = Math.max(0, rDist - (rMast + 0.04));
          const gx = -900 * gap * ux - 90 * vx, gy = -90 * vy, gz = -900 * gap * uz - 90 * vz;
          const gm = Math.hypot(gx, gy, gz), sc = gm > 260 ? 260 / gm : 1;
          fwx += gx * sc; fwy += gy * sc; fwz += gz * sc;
        }
      }
      if (fwx || fwy || fwz) {
        rotWT(R, bi, fwx, fwy, fwz, t3, 0);
        F[bi * 6 + 3] += t3[0]; F[bi * 6 + 4] += t3[1]; F[bi * 6 + 5] += t3[2];
      }
    }
  }
  for (let k = 0; k < NB * 6; k++) pAb[k] -= F[k];

  // Volumetric two-zone flesh + measured garment capsule-vs-capsule self-collision (exact Newton's 3rd law at shared
  // world midpoint, scaled by reduced segment mass mEff so every pair from child hands to adult thighs has uniform
  // soft-tissue & garment compliance; leg-vs-leg inner cloth crushes flat so full skirts never wedge knees apart).
  let fSelfArm = 0;
  for (let pi = 0; pi < L.NPAIR; pi++) {
    const po = L.M_PAIR + pi * HB_PAIRS;
    const iA = M[po] | 0, iB = M[po + 1] | 0;
    const oA = L.M_CAP + iA * HB_CAPS, oB = L.M_CAP + iB * HB_CAPS;
    const bA = M[oA] | 0, bB = M[oB] | 0;
    const regA = M[L.M_CAPM + iA * HB_CAPM + 1] | 0, regB = M[L.M_CAPM + iB * HB_CAPM + 1] | 0;
    const coA = MB ? B.MB_CAP + iA * 8 : oA + 1, coB = MB ? B.MB_CAP + iB * 8 : oB + 1;
    const cSrc = MB ?? M;
    const rFleshA = cSrc[coA + 6], rFleshB = cSrc[coB + 6];
    const padARaw = MB ? MB[coA + 7] : 0, padBRaw = MB ? MB[coB + 7] : 0;
    const legPair = regA === 3 && regB === 3;
    const padA = legPair ? Math.min(padARaw, 0.006) : padARaw;
    const padB = legPair ? Math.min(padBRaw, 0.006) : padBRaw;
    const clothPad = padA + padB;
    const rA = rFleshA + padA, rB = rFleshB + padB;
    rotW(R, bA, cSrc[coA], cSrc[coA + 1], cSrc[coA + 2], t3, 0);
    const a0x = P[bA * 3] + t3[0], a0y = P[bA * 3 + 1] + t3[1], a0z = P[bA * 3 + 2] + t3[2];
    rotW(R, bA, cSrc[coA + 3], cSrc[coA + 4], cSrc[coA + 5], t3, 0);
    const a1x = P[bA * 3] + t3[0], a1y = P[bA * 3 + 1] + t3[1], a1z = P[bA * 3 + 2] + t3[2];
    rotW(R, bB, cSrc[coB], cSrc[coB + 1], cSrc[coB + 2], t3, 0);
    const b0x = P[bB * 3] + t3[0], b0y = P[bB * 3 + 1] + t3[1], b0z = P[bB * 3 + 2] + t3[2];
    rotW(R, bB, cSrc[coB + 3], cSrc[coB + 4], cSrc[coB + 5], t3, 0);
    const b1x = P[bB * 3] + t3[0], b1y = P[bB * 3 + 1] + t3[1], b1z = P[bB * 3 + 2] + t3[2];
    const ux = a1x - a0x, uy = a1y - a0y, uz = a1z - a0z;
    const vx = b1x - b0x, vy = b1y - b0y, vz = b1z - b0z;
    const wx = a0x - b0x, wy = a0y - b0y, wz = a0z - b0z;
    const ca = ux * ux + uy * uy + uz * uz, cb = ux * vx + uy * vy + uz * vz, cc = vx * vx + vy * vy + vz * vz;
    const cd = ux * wx + uy * wy + uz * wz, ce = vx * wx + vy * wy + vz * wz, cD = ca * cc - cb * cb;
    let s = 0, t = 0;
    if (cD < 1e-12) {
      s = 0; t = cc > 1e-12 ? Math.max(0, Math.min(1, ce / cc)) : 0;
    } else {
      s = Math.max(0, Math.min(1, (cb * ce - cc * cd) / cD));
      t = cc > 1e-12 ? (cb * s + ce) / cc : 0;
      if (t < 0) { t = 0; s = ca > 1e-12 ? Math.max(0, Math.min(1, -cd / ca)) : 0; }
      else if (t > 1) { t = 1; s = ca > 1e-12 ? Math.max(0, Math.min(1, (cb - cd) / ca)) : 0; }
    }
    const pAx = a0x + s * ux, pAy = a0y + s * uy, pAz = a0z + s * uz;
    const pBx = b0x + t * vx, pBy = b0y + t * vy, pBz = b0z + t * vz;
    const dx = pAx - pBx, dy = pAy - pBy, dz = pAz - pBz;
    const dist = Math.hypot(dx, dy, dz);
    const pen = (rA + rB) - dist;
    if (pen <= 0) continue;
    let snx, sny, snz;
    if (dist > 1e-6) { const id = 1 / dist; snx = dx * id; sny = dy * id; snz = dz * id; }
    else {
      const mx = 0.5 * (a0x + a1x - b0x - b1x), my = 0.5 * (a0y + a1y - b0y - b1y), mz = 0.5 * (a0z + a1z - b0z - b1z), ml = Math.hypot(mx, my, mz);
      if (ml > 1e-6) { snx = mx / ml; sny = my / ml; snz = mz / ml; } else { snx = 1; sny = 0; snz = 0; }
    }
    const pmx = 0.5 * ((pAx - rA * snx) + (pBx + rB * snx));
    const pmy = 0.5 * ((pAy - rA * sny) + (pBy + rB * sny));
    const pmz = 0.5 * ((pAz - rA * snz) + (pBz + rB * snz));
    rotWT(R, bA, pmx - P[bA * 3], pmy - P[bA * 3 + 1], pmz - P[bA * 3 + 2], t3, 0);
    const lAx = t3[0], lAy = t3[1], lAz = t3[2];
    rotWT(R, bB, pmx - P[bB * 3], pmy - P[bB * 3 + 1], pmz - P[bB * 3 + 2], t3b, 0);
    const lBx = t3b[0], lBy = t3b[1], lBz = t3b[2];
    const voA = bA * 6, voB = bB * 6;
    rotW(R, bA, V[voA + 3] + (V[voA + 1] * lAz - V[voA + 2] * lAy), V[voA + 4] + (V[voA + 2] * lAx - V[voA] * lAz), V[voA + 5] + (V[voA] * lAy - V[voA + 1] * lAx), t3, 0);
    rotW(R, bB, V[voB + 3] + (V[voB + 1] * lBz - V[voB + 2] * lBy), V[voB + 4] + (V[voB + 2] * lBx - V[voB] * lBz), V[voB + 5] + (V[voB] * lBy - V[voB + 1] * lBx), t3b, 0);
    const rvx = t3[0] - t3b[0], rvy = t3[1] - t3b[1], rvz = t3[2] - t3b[2];
    const vn = rvx * snx + rvy * sny + rvz * snz;
    const mA = Math.max(0.08, MB ? MB[B.MB_MCOM + bA * 4] : M[L.M_BODY + bA * HB_BS + 7]);
    const mB = Math.max(0.08, MB ? MB[B.MB_MCOM + bB * 4] : M[L.M_BODY + bB * HB_BS + 7]);
    const mEff = (mA * mB) / (mA + mB);
    const kSoft = 5200 * mEff;
    const penCloth = Math.min(pen, clothPad);
    const penFlesh = Math.min(Math.max(0, pen - clothPad), 0.05);
    const penDeep = Math.max(0, penFlesh - 0.008);
    const fEl = (0.05 * kSoft) * penCloth + kSoft * (penFlesh + 45 * penDeep * penDeep);
    const cCloth = 0.25 * 128 * mEff * Math.min(1, penCloth / 0.004);
    const cFlesh = 128 * mEff * Math.min(1, penFlesh / 0.004);
    const cSoft = Math.max(cCloth, cFlesh);
    const fn = fEl - cSoft * vn;
    if (fn <= 0) continue;
    if ((regA === 1 && (regB === 2 || regB === 3)) || (regB === 1 && (regA === 2 || regA === 3))) fSelfArm += fn;
    const vtx = rvx - vn * snx, vty = rvy - vn * sny, vtz = rvz - vn * snz;
    const vtMag = Math.hypot(vtx, vty, vtz);
    const cTang = 38 * mEff * Math.min(1, Math.min(pen, 0.05) / 0.004);
    const ftMag = Math.min(cTang * vtMag, 0.25 * fn);
    const fts = vtMag > 1e-5 ? -ftMag / vtMag : 0;
    const fwx = fn * snx + fts * vtx, fwy = fn * sny + fts * vty, fwz = fn * snz + fts * vtz;
    rotWT(R, bA, fwx, fwy, fwz, t3, 0);
    pAb[voA] -= lAy * t3[2] - lAz * t3[1]; pAb[voA + 1] -= lAz * t3[0] - lAx * t3[2]; pAb[voA + 2] -= lAx * t3[1] - lAy * t3[0];
    pAb[voA + 3] -= t3[0]; pAb[voA + 4] -= t3[1]; pAb[voA + 5] -= t3[2];
    rotWT(R, bB, -fwx, -fwy, -fwz, t3b, 0);
    pAb[voB] -= lBy * t3b[2] - lBz * t3b[1]; pAb[voB + 1] -= lBz * t3b[0] - lBx * t3b[2]; pAb[voB + 2] -= lBx * t3b[1] - lBy * t3b[0];
    pAb[voB + 3] -= t3b[0]; pAb[voB + 4] -= t3b[1]; pAb[voB + 5] -= t3b[2];
  }
  st.selfArmForce = fSelfArm;

  // Skin contacts with the ground: candidates in stick mode; the active set below releases and slides them.
  const ac = st.ac;
  ac.n = 0;
  const sx = env?.slope ? env.slope[0] : 0, sz = env?.slope ? env.slope[1] : 0, fy = env?.floorY ?? 0, gl = Math.hypot(sx, 1, sz);
  const nx = -sx / gl, ny = 1 / gl, nz = -sz / gl, gmu = env?.mu ?? 0.85;
  for (let ci = 0; ci < L.NC; ci++) {
    const o = L.M_CT + ci * HB_CS, bi = M[o] | 0;
    const co = MB ? B.MB_CT + ci * 10 : o + 1, cSrc = MB ?? M;
    rotW(R, bi, cSrc[co], cSrc[co + 1], cSrc[co + 2], t3, 0);
    const wx = P[bi * 3] + t3[0], wy = P[bi * 3 + 1] + t3[1], wz = P[bi * 3 + 2] + t3[2];
    const radius = cSrc[co + 3];
    const pen = radius + ny * ((fy + sx * wx + sz * wz) - wy);
    if (pen <= 0 || ac.n >= HB_ACCAP) { if (pen <= 0) st.cStuck[ci] = 0; continue; }
    rotWT(R, bi, nx, ny, nz, t3b, 0);
    const nbx = t3b[0], nby = t3b[1], nbz = t3b[2];
    const lsx = cSrc[co] - radius * nbx, lsy = cSrc[co + 1] - radius * nby, lsz = cSrc[co + 2] - radius * nbz;
    const vo = bi * 6, wxB = V[vo], wyB = V[vo + 1], wzB = V[vo + 2];
    const vbx = V[vo + 3] + (wyB * lsz - wzB * lsy), vby = V[vo + 4] + (wzB * lsx - wxB * lsz), vbz = V[vo + 5] + (wxB * lsy - wyB * lsx);
    rotW(R, bi, vbx, vby, vbz, t3, 0); const vwx = t3[0], vwy = t3[1], vwz = t3[2];
    rotW(R, bi, wyB * vbz - wzB * vby, wzB * vbx - wxB * vbz, wxB * vby - wyB * vbx, t3, 0); const cwx = t3[0], cwy = t3[1], cwz = t3[2];
    const vn = vwx * nx + vwy * ny + vwz * nz, convN = cwx * nx + cwy * ny + cwz * nz;
    const penC = Math.min(pen, 0.08), penBone = Math.max(0, penC - cSrc[co + 6]);
    const fEl = cSrc[co + 4] * penC + cSrc[co + 5] * penBone * penBone, kEff = cSrc[co + 4] + 2 * cSrc[co + 5] * penBone;
    const cnEff = cSrc[co + 7] * Math.min(1, penC / 0.004);
    const mn = dt * cnEff + dt * dt * kEff;
    const fnRhs = fEl - (cnEff + dt * kEff) * vn - mn * convN;
    if (fnRhs <= 0) { st.cStuck[ci] = 0; continue; }
    // The back of a hand is bony and slippery; the palm side is padded and grips.
    const effMu = M[o + 15] > 0.5 && M[o + 13] < 0.5 ? gmu * 0.28 : gmu;
    let dx = 0, dy = 0, dz = 0;
    if (st.cStuck[ci]) { dx = st.cDefl[ci * 3]; dy = st.cDefl[ci * 3 + 1]; dz = st.cDefl[ci * 3 + 2]; const sn = dx * nx + dy * ny + dz * nz; dx -= sn * nx; dy -= sn * ny; dz -= sn * nz; } else { st.cStuck[ci] = 1; st.cDefl[ci * 3] = 0; st.cDefl[ci * 3 + 1] = 0; st.cDefl[ci * 3 + 2] = 0; }
    const k = ac.n++, k3 = k * 3;
    ac.body[k] = bi; ac.ct[k] = ci; ac.mode[k] = 1; ac.slim[k] = effMu * fnRhs; ac.sden[k] = 0;
    ac.l[k3] = lsx; ac.l[k3 + 1] = lsy; ac.l[k3 + 2] = lsz; ac.n3[k3] = nx; ac.n3[k3 + 1] = ny; ac.n3[k3 + 2] = nz; ac.nb[k3] = nbx; ac.nb[k3 + 1] = nby; ac.nb[k3 + 2] = nbz;
    ac.vw[k3] = vwx; ac.vw[k3 + 1] = vwy; ac.vw[k3 + 2] = vwz; ac.cw[k3] = cwx; ac.cw[k3 + 1] = cwy; ac.cw[k3 + 2] = cwz; ac.defl[k3] = dx; ac.defl[k3 + 1] = dy; ac.defl[k3 + 2] = dz;
    ac.fnRhs[k] = fnRhs; ac.mn[k] = mn; ac.kt[k] = cSrc[co + 8]; ac.ctD[k] = cSrc[co + 9]; ac.mu[k] = effMu;
  }

  // Joint tissue: viscosity, disc spring, and capsule-and-ligament end stops.
  const passR = st.passR, passI = st.passI, romR = st.romR, romI = st.romI, romS = st.romS;
  for (let j = 0; j < NJ; j++) {
    const o = L.M_JOINT + j * HB_JS, qj = st.q[j], qdj = st.qd[j];
    const jo = MB ? B.MB_JOINT + j * 4 : -1;
    const kd = MB ? MB[jo + 2] : M[o + 5], kDisc = MB ? MB[jo + 1] : M[o + 4];
    passR[j] = -kd * qdj - kDisc * qj - dt * kDisc * qdj;
    passI[j] = dt * kd + dt * dt * kDisc;
    const qmin = M[o], qmax = M[o + 1], k0 = MB ? MB[jo] : M[o + 2], armJ = MB ? MB[jo + 3] : M[o + 3];
    const c0 = Math.sqrt(k0 * Math.max(0.0005, armJ * 20)) * 1.1, qPred = qj + dt * qdj;
    romR[j] = 0; romI[j] = 0; romS[j] = 0;
    if (qj < qmin || qPred < qmin) {
      const pen = Math.max(0, qmin - qj), kE = k0 * (1 + 2 * pen / 0.05);
      const tRom = k0 * pen * (1 + pen / 0.05) + kE * Math.max(0, qmin - qPred - pen) - kE * dt * qdj - c0 * qdj;
      if (tRom > 0) { romR[j] = tRom; romI[j] = dt * c0 + dt * dt * kE; romS[j] = 1; }
    } else if (qj > qmax || qPred > qmax) {
      const pen = Math.max(0, qj - qmax), kE = k0 * (1 + 2 * pen / 0.05);
      const tRom = -k0 * pen * (1 + pen / 0.05) - kE * Math.max(0, qPred - qmax - pen) - kE * dt * qdj - c0 * qdj;
      if (tRom < 0) { romR[j] = tRom; romI[j] = dt * c0 + dt * dt * kE; romS[j] = -1; }
    }
    st.tauMuscle[j] = 0;
  }

  // Muscles: activation dynamics, then each line's length, moment arms and Hill tension.
  for (let g = 0; g < L.NG; g++) {
    const e = excitation ? Math.max(HB_ACT_MIN, Math.min(1, excitation[g])) : HB_ACT_MIN;
    st.act[g] += (e - st.act[g]) * (e > st.act[g] ? 1 - Math.exp(-dt / HB_TAU_ACT) : 1 - Math.exp(-dt / HB_TAU_DEACT));
  }
  for (let m = 0; m < L.NM; m++) {
    const o = L.M_LINE + m * HB_LS, np = M[o + 5] | 0, p0 = M[o + 6] | 0, nj = M[o + 7] | 0, j0 = M[o + 8] | 0;
    const loM = MB ? B.MB_LINE + m * 4 : -1;
    const lenScale = MB ? MB[loM + 3] : 1.0;
    let len = 0, lenDot = 0, armSum = 0;
    if (M[o + 13] > 0) {
      // Routed line: length and leverage from its solved route round the bones, scaled cleanly by morphed lenScale.
      len = routeLength(st.model, st.q, m, armOf, 0) * lenScale;
      for (let x = 0; x < nj; x++) {
        const jb = M[L.M_LJ + (j0 + x) * HB_XS] | 0, r = armOf[x] * lenScale;
        armOf[x] = r; st.arm[j0 + x] = r; lenDot += r * st.qd[jb - 1]; armSum += Math.abs(r);
      }
    } else {
      const polyOff = MB ? (M[L.M_POLYMAP + m] | 0) : -1;
      for (let i = 0; i < np; i++) {
        const po = L.M_PT + (p0 + i) * HB_PS, b = M[po] | 0;
        if (polyOff >= 0) rotW(R, b, MB[B.MB_POLY + (polyOff + i) * 3], MB[B.MB_POLY + (polyOff + i) * 3 + 1], MB[B.MB_POLY + (polyOff + i) * 3 + 2], t3, 0);
        else rotW(R, b, M[po + 1], M[po + 2], M[po + 3], t3, 0);
        ptW[i * 3] = P[b * 3] + t3[0]; ptW[i * 3 + 1] = P[b * 3 + 1] + t3[1]; ptW[i * 3 + 2] = P[b * 3 + 2] + t3[2];
      }
      for (let i = 0; i + 1 < np; i++) {
        const dx = ptW[i * 3 + 3] - ptW[i * 3], dy = ptW[i * 3 + 4] - ptW[i * 3 + 1], dz = ptW[i * 3 + 5] - ptW[i * 3 + 2], d = Math.hypot(dx, dy, dz) || 1e-9;
        segU[i * 3] = dx / d; segU[i * 3 + 1] = dy / d; segU[i * 3 + 2] = dz / d; len += d;
      }
      // Moment arm at each spanned joint: how fast the line lengthens per radian there.
      for (let x = 0; x < nj; x++) {
        const xo = L.M_LJ + (j0 + x) * HB_XS, jb = M[xo] | 0, mask = M[xo + 1] | 0;
        const bo = L.M_BODY + jb * HB_BS;
        rotW(R, jb, M[bo + 4], M[bo + 5], M[bo + 6], t3, 0);
        const ox = P[jb * 3], oy = P[jb * 3 + 1], oz = P[jb * 3 + 2];
        let r = 0;
        for (let i = 0; i + 1 < np; i++) {
          const a = (mask >> i) & 1, b = (mask >> (i + 1)) & 1;
          if (a === b) continue;
          const k = b ? i + 1 : i, sg = b ? 1 : -1;
          const rx = ptW[k * 3] - ox, ry = ptW[k * 3 + 1] - oy, rz = ptW[k * 3 + 2] - oz;
          r += sg * (segU[i * 3] * (t3[1] * rz - t3[2] * ry) + segU[i * 3 + 1] * (t3[2] * rx - t3[0] * rz) + segU[i * 3 + 2] * (t3[0] * ry - t3[1] * rx));
        }
        armOf[x] = r; st.arm[j0 + x] = r; lenDot += r * st.qd[jb - 1]; armSum += Math.abs(r);
      }
    }
    const fmax = MB ? MB[loM] : M[o + 1], lopt = MB ? MB[loM + 1] : M[o + 2], tendon = MB ? MB[loM + 2] : M[o + 3], cosP = M[o + 4], act = st.act[M[o] | 0];
    // The tendon is elastic and takes its share of every change in length (M[o + 9] is the fibres' share).
    const share = M[o + 9];
    const nf = Math.max(0.05, 1 + ((len - tendon) / (cosP * lopt) - 1) * share), vf = share * lenDot / (cosP * lopt * HB_VMAX);
    const fl = muscleForceLength(nf), fv = muscleForceVelocity(vf), fp = musclePassive(nf);
    const active = M[o + 10]; // 0 for a ligament: only the passive stretch term
    const force = fmax * (active * act * fl * fv + fp) * cosP;
    const cDamp = active * share * fmax * act * fl * muscleForceVelocitySlope(vf) / (lopt * HB_VMAX);
    const kPass = share * fmax * musclePassiveSlope(nf) / lopt;
    st.lineLength[m] = len; st.lineForce[m] = force; st.lineCap[m] = active * fmax * fl * fv * cosP; st.linePassive[m] = fmax * fp * cosP;
    for (let x = 0; x < nj; x++) {
      const j = (M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1, r = armOf[x];
      const tq = -r * force - dt * kPass * r * lenDot;
      passR[j] += tq; st.tauMuscle[j] += -r * force;
      // Diagonal bound on the line's implicit damping and stiffness across the joints it couples.
      passI[j] += (dt * cDamp + dt * dt * kPass) * Math.abs(r) * armSum;
    }
  }

  const maxIter = env?.maxIter ?? 12;
  for (let iter = 0; iter < maxIter; iter++) {
    IA.set(IAb); pA.set(pAb);
    for (let k = 0; k < ac.n; k++) {
      const mode = ac.mode[k]; if (mode === 0) continue;
      const k3 = k * 3, bi = ac.body[k];
      const cnx = ac.n3[k3], cny = ac.n3[k3 + 1], cnz = ac.n3[k3 + 2];
      const vwx = ac.vw[k3], vwy = ac.vw[k3 + 1], vwz = ac.vw[k3 + 2], vn = vwx * cnx + vwy * cny + vwz * cnz;
      const vtx = vwx - vn * cnx, vty = vwy - vn * cny, vtz = vwz - vn * cnz;
      const cn = ac.cw[k3] * cnx + ac.cw[k3 + 1] * cny + ac.cw[k3 + 2] * cnz;
      const ctx = ac.cw[k3] - cn * cnx, cty = ac.cw[k3 + 1] - cn * cny, ctz = ac.cw[k3 + 2] - cn * cnz;
      let ftx, fty, ftz, mt;
      if (mode === 1) {
        const kt = ac.kt[k], ctD = ac.ctD[k]; mt = dt * ctD + dt * dt * kt;
        ftx = -kt * (ac.defl[k3] + dt * vtx) - ctD * vtx - mt * ctx; fty = -kt * (ac.defl[k3 + 1] + dt * vty) - ctD * vty - mt * cty; ftz = -kt * (ac.defl[k3 + 2] + dt * vtz) - ctD * vtz - mt * ctz;
      } else {
        const maxFt = Math.max(0, ac.slim[k]), vtMag = Math.hypot(vtx, vty, vtz), denom = Math.max(ac.sden[k], vtMag, 0.04);
        if (vtMag > 1e-4 || ac.sden[k] > 0) { const cS = maxFt / denom; mt = dt * cS; ftx = -cS * vtx - mt * ctx; fty = -cS * vty - mt * cty; ftz = -cS * vtz - mt * ctz; }
        else {
          const sMag = Math.hypot(ac.defl[k3], ac.defl[k3 + 1], ac.defl[k3 + 2]); mt = dt * ac.ctD[k];
          if (sMag > 1e-8) { const sc = -maxFt / sMag; ftx = sc * ac.defl[k3] - mt * ctx; fty = sc * ac.defl[k3 + 1] - mt * cty; ftz = sc * ac.defl[k3 + 2] - mt * ctz; }
          else { ftx = -ac.ctD[k] * vtx; fty = -ac.ctD[k] * vty; ftz = -ac.ctD[k] * vtz; }
        }
      }
      ac.ft[k3] = ftx; ac.ft[k3 + 1] = fty; ac.ft[k3 + 2] = ftz; ac.mt[k] = mt;
      rotWT(R, bi, ac.fnRhs[k] * cnx + ftx, ac.fnRhs[k] * cny + fty, ac.fnRhs[k] * cnz + ftz, t3, 0);
      const lx = ac.l[k3], ly = ac.l[k3 + 1], lz = ac.l[k3 + 2], fo = bi * 6;
      pA[fo] -= ly * t3[2] - lz * t3[1]; pA[fo + 1] -= lz * t3[0] - lx * t3[2]; pA[fo + 2] -= lx * t3[1] - ly * t3[0]; pA[fo + 3] -= t3[0]; pA[fo + 4] -= t3[1]; pA[fo + 5] -= t3[2];
      addContactImpedance(IA, bi * 36, lx, ly, lz, ac.nb[k3], ac.nb[k3 + 1], ac.nb[k3 + 2], ac.mn[k], mt);
    }
    for (let i = NB - 1; i >= 1; i--) {
      const b = L.M_BODY + i * HB_BS, p = M[b] | 0;
      const ox = MB ? MB[B.MB_OFF + i * 3] : M[b + 1], oy = MB ? MB[B.MB_OFF + i * 3 + 1] : M[b + 2], oz = MB ? MB[B.MB_OFF + i * 3 + 2] : M[b + 3];
      const ax = M[b + 4], ay = M[b + 5], az = M[b + 6], j = i - 1;
      const io = i * 36, vo = i * 6, e = i * 9;
      for (let r = 0; r < 6; r++) { u6[r] = IA[io + r * 6] * ax + IA[io + r * 6 + 1] * ay + IA[io + r * 6 + 2] * az; U[vo + r] = u6[r]; }
      const Di = ax * u6[0] + ay * u6[1] + az * u6[2] + (MB ? MB[B.MB_JOINT + j * 4 + 3] : M[L.M_JOINT + j * HB_JS + 3]) + passI[j] + romI[j];
      Dd[i] = Di;
      const invD = 1 / Di, ui = (passR[j] + romR[j]) - (ax * pA[vo] + ay * pA[vo + 1] + az * pA[vo + 2]);
      uu[i] = ui;
      for (let r = 0; r < 6; r++) for (let c = 0; c < 6; c++) tmp36[r * 6 + c] = IA[io + r * 6 + c] - u6[r] * invD * u6[c];
      const uOverD = ui * invD;
      for (let r = 0; r < 6; r++) { let s = pA[vo + r] + u6[r] * uOverD; for (let c = 0; c < 6; c++) s += tmp36[r * 6 + c] * CB[vo + c]; pa6[r] = s; }
      const e0 = E[e], e1 = E[e + 1], e2 = E[e + 2], e3 = E[e + 3], e4 = E[e + 4], e5 = E[e + 5], e6 = E[e + 6], e7 = E[e + 7], e8 = E[e + 8];
      const fpX = e0 * pa6[3] + e3 * pa6[4] + e6 * pa6[5], fpY = e1 * pa6[3] + e4 * pa6[4] + e7 * pa6[5], fpZ = e2 * pa6[3] + e5 * pa6[4] + e8 * pa6[5];
      const pv = p * 6;
      pA[pv] += (e0 * pa6[0] + e3 * pa6[1] + e6 * pa6[2]) + (oy * fpZ - oz * fpY); pA[pv + 1] += (e1 * pa6[0] + e4 * pa6[1] + e7 * pa6[2]) + (oz * fpX - ox * fpZ); pA[pv + 2] += (e2 * pa6[0] + e5 * pa6[1] + e8 * pa6[2]) + (ox * fpY - oy * fpX);
      pA[pv + 3] += fpX; pA[pv + 4] += fpY; pA[pv + 5] += fpZ;
      const pio = p * 36;
      for (let col = 0; col < 6; col++) {
        let ma0 = 0, ma1 = 0, ma2 = 0, ml0 = 0, ml1 = 0, ml2 = 0;
        if (col < 3) {
          if (col === 0) { ma0 = e0; ma1 = e3; ma2 = e6; } else if (col === 1) { ma0 = e1; ma1 = e4; ma2 = e7; } else { ma0 = e2; ma1 = e5; ma2 = e8; }
          const ea0 = col === 0 ? 1 : 0, ea1 = col === 1 ? 1 : 0, ea2 = col === 2 ? 1 : 0;
          const rx = ea1 * oz - ea2 * oy, ry = ea2 * ox - ea0 * oz, rz = ea0 * oy - ea1 * ox;
          ml0 = e0 * rx + e1 * ry + e2 * rz; ml1 = e3 * rx + e4 * ry + e5 * rz; ml2 = e6 * rx + e7 * ry + e8 * rz;
        } else if (col === 3) { ml0 = e0; ml1 = e3; ml2 = e6; } else if (col === 4) { ml0 = e1; ml1 = e4; ml2 = e7; } else { ml0 = e2; ml1 = e5; ml2 = e8; }
        for (let r = 0; r < 6; r++) w6[r] = tmp36[r * 6] * ma0 + tmp36[r * 6 + 1] * ma1 + tmp36[r * 6 + 2] * ma2 + tmp36[r * 6 + 3] * ml0 + tmp36[r * 6 + 4] * ml1 + tmp36[r * 6 + 5] * ml2;
        const flX = e0 * w6[3] + e3 * w6[4] + e6 * w6[5], flY = e1 * w6[3] + e4 * w6[4] + e7 * w6[5], flZ = e2 * w6[3] + e5 * w6[4] + e8 * w6[5];
        IA[pio + col] += (e0 * w6[0] + e3 * w6[1] + e6 * w6[2]) + (oy * flZ - oz * flY); IA[pio + 6 + col] += (e1 * w6[0] + e4 * w6[1] + e7 * w6[2]) + (oz * flX - ox * flZ); IA[pio + 12 + col] += (e2 * w6[0] + e5 * w6[1] + e8 * w6[2]) + (ox * flY - oy * flX);
        IA[pio + 18 + col] += flX; IA[pio + 24 + col] += flY; IA[pio + 30 + col] += flZ;
      }
    }
    for (let i = 0; i < 6; i++) for (let j = 0; j <= i; j++) { let s = IA[i * 6 + j]; for (let k = 0; k < j; k++) s -= L0[i * 6 + k] * L0[j * 6 + k]; L0[i * 6 + j] = i === j ? Math.sqrt(Math.max(s, 1e-12)) : s / L0[j * 6 + j]; }
    for (let i = 0; i < 6; i++) { let s = -pA[i]; for (let k = 0; k < i; k++) s -= L0[i * 6 + k] * y6[k]; y6[i] = s / L0[i * 6 + i]; }
    for (let i = 5; i >= 0; i--) { let s = y6[i]; for (let k = i + 1; k < 6; k++) s -= L0[k * 6 + i] * A[k]; A[i] = s / L0[i * 6 + i]; }
    for (let i = 1; i < NB; i++) {
      const b = L.M_BODY + i * HB_BS, p = M[b] | 0;
      const ox = MB ? MB[B.MB_OFF + i * 3] : M[b + 1], oy = MB ? MB[B.MB_OFF + i * 3 + 1] : M[b + 2], oz = MB ? MB[B.MB_OFF + i * 3 + 2] : M[b + 3];
      const e = i * 9, pa = p * 6, ca = i * 6;
      const w0 = A[pa], w1 = A[pa + 1], w2 = A[pa + 2];
      const l0 = A[pa + 3] + (w1 * oz - w2 * oy), l1 = A[pa + 4] + (w2 * ox - w0 * oz), l2 = A[pa + 5] + (w0 * oy - w1 * ox);
      const a0 = E[e] * w0 + E[e + 1] * w1 + E[e + 2] * w2 + CB[ca], a1 = E[e + 3] * w0 + E[e + 4] * w1 + E[e + 5] * w2 + CB[ca + 1], a2 = E[e + 6] * w0 + E[e + 7] * w1 + E[e + 8] * w2 + CB[ca + 2];
      const a3 = E[e] * l0 + E[e + 1] * l1 + E[e + 2] * l2 + CB[ca + 3], a4 = E[e + 3] * l0 + E[e + 4] * l1 + E[e + 5] * l2 + CB[ca + 4], a5 = E[e + 6] * l0 + E[e + 7] * l1 + E[e + 8] * l2 + CB[ca + 5];
      const qdd = (uu[i] - (U[ca] * a0 + U[ca + 1] * a1 + U[ca + 2] * a2 + U[ca + 3] * a3 + U[ca + 4] * a4 + U[ca + 5] * a5)) / Dd[i];
      st.qdd[i - 1] = qdd;
      A[ca] = a0 + M[b + 4] * qdd; A[ca + 1] = a1 + M[b + 5] * qdd; A[ca + 2] = a2 + M[b + 6] * qdd; A[ca + 3] = a3; A[ca + 4] = a4; A[ca + 5] = a5;
    }
    if (iter === maxIter - 1) break;
    let changed = false;
    for (let k = 0; k < ac.n; k++) {
      const mode = ac.mode[k]; if (mode === 0) continue;
      const k3 = k * 3, bi = ac.body[k], ao = bi * 6, lx = ac.l[k3], ly = ac.l[k3 + 1], lz = ac.l[k3 + 2];
      rotW(R, bi, A[ao + 3] + (A[ao + 1] * lz - A[ao + 2] * ly), A[ao + 4] + (A[ao + 2] * lx - A[ao] * lz), A[ao + 5] + (A[ao] * ly - A[ao + 1] * lx), t3, 0);
      const cnx = ac.n3[k3], cny = ac.n3[k3 + 1], cnz = ac.n3[k3 + 2], an = t3[0] * cnx + t3[1] * cny + t3[2] * cnz;
      const fnPost = ac.fnRhs[k] - ac.mn[k] * an;
      if (fnPost < -1e-3) { ac.mode[k] = 0; changed = true; continue; }
      const ftxP = ac.ft[k3] - ac.mt[k] * (t3[0] - an * cnx), ftyP = ac.ft[k3 + 1] - ac.mt[k] * (t3[1] - an * cny), ftzP = ac.ft[k3 + 2] - ac.mt[k] * (t3[2] - an * cnz);
      const ftMag = Math.hypot(ftxP, ftyP, ftzP), cone = ac.mu[k] * Math.max(0, fnPost);
      const vpx = ac.vw[k3] + dt * (t3[0] + ac.cw[k3]), vpy = ac.vw[k3 + 1] + dt * (t3[1] + ac.cw[k3 + 1]), vpz = ac.vw[k3 + 2] + dt * (t3[2] + ac.cw[k3 + 2]);
      const vpn = vpx * cnx + vpy * cny + vpz * cnz, vtPost = Math.hypot(vpx - vpn * cnx, vpy - vpn * cny, vpz - vpn * cnz);
      if (mode === 1) { if (ftMag > cone + 1e-2) { ac.mode[k] = 2; ac.slim[k] = cone; ac.sden[k] = Math.max(vtPost, 0.04); changed = true; } }
      else {
        const nd = Math.max(vtPost, 0.04);
        if (ftMag > cone + 0.05 || Math.abs(ac.slim[k] - cone) > Math.max(0.25, 0.01 * cone) || Math.abs(ac.sden[k] - nd) > 0.02 * nd) {
          if (iter >= 5) { ac.slim[k] = Math.min(cone, 0.5 * (ac.slim[k] + cone)); ac.sden[k] = Math.max(ac.sden[k], nd); } else { ac.slim[k] = cone; ac.sden[k] = nd; }
          changed = true;
        }
      }
    }
    for (let j = 0; j < NJ; j++) {
      if (romS[j] === 0) continue;
      if ((romR[j] - romI[j] * st.qdd[j]) * romS[j] < -1e-3) { romR[j] = 0; romI[j] = 0; romS[j] = 0; changed = true; }
    }
    if (!changed) break;
  }

  // Contact forces as solved; carry the tangential deflection of sticking contacts.
  let fL = 0, fR = 0, pL = 0, pR = 0, back = 0, other = 0, total = 0;
  for (let k = 0; k < ac.n; k++) {
    const ci = ac.ct[k];
    if (ac.mode[k] === 0) { st.cStuck[ci] = 0; continue; }
    const k3 = k * 3, bi = ac.body[k], ao = bi * 6, lx = ac.l[k3], ly = ac.l[k3 + 1], lz = ac.l[k3 + 2];
    rotW(R, bi, A[ao + 3] + (A[ao + 1] * lz - A[ao + 2] * ly), A[ao + 4] + (A[ao + 2] * lx - A[ao] * lz), A[ao + 5] + (A[ao] * ly - A[ao + 1] * lx), t3, 0);
    const cnx = ac.n3[k3], cny = ac.n3[k3 + 1], cnz = ac.n3[k3 + 2], an = t3[0] * cnx + t3[1] * cny + t3[2] * cnz;
    const fn = Math.max(0, ac.fnRhs[k] - ac.mn[k] * an);
    const vpx = ac.vw[k3] + dt * (t3[0] + ac.cw[k3]), vpy = ac.vw[k3 + 1] + dt * (t3[1] + ac.cw[k3 + 1]), vpz = ac.vw[k3 + 2] + dt * (t3[2] + ac.cw[k3 + 2]);
    const vpn = vpx * cnx + vpy * cny + vpz * cnz;
    let dx = ac.defl[k3] + dt * (vpx - vpn * cnx), dy = ac.defl[k3 + 1] + dt * (vpy - vpn * cny), dz = ac.defl[k3 + 2] + dt * (vpz - vpn * cnz);
    const sn = dx * cnx + dy * cny + dz * cnz; dx -= sn * cnx; dy -= sn * cny; dz -= sn * cnz;
    const maxS = ac.mu[k] * fn / Math.max(1, ac.kt[k]), sMag = Math.hypot(dx, dy, dz);
    if (sMag > maxS && sMag > 1e-12) { const sc = maxS / sMag; dx *= sc; dy *= sc; dz *= sc; }
    st.cDefl[ci * 3] = dx; st.cDefl[ci * 3 + 1] = dy; st.cDefl[ci * 3 + 2] = dz;
    const o = L.M_CT + ci * HB_CS, side = M[o + 14];
    total += fn;
    if (M[o + 11] > 0.5) { if (side > 0) fL += fn; else fR += fn; }
    else if (M[o + 13] > 0.5) { if (side > 0) pL += fn; else pR += fn; }
    else if (ac.mu[k] < gmu * 0.5) back += fn;
    else other += fn;
  }
  st.footForceL = fL; st.footForceR = fR; st.palmForceL = pL; st.palmForceR = pR; st.handBackForce = back; st.otherForce = other; st.contactForce = total;

  // Integrate the root (world-frame velocity, midpoint rotation) and the joints.
  const w0x = st.v0[0], w0y = st.v0[1], w0z = st.v0[2], b0x = st.v0[3], b0y = st.v0[4], b0z = st.v0[5];
  const al = [A[0], A[1], A[2], A[3], A[4], A[5]];
  for (let k = 0; k < 6; k++) if (Math.abs(al[k]) > 2500) { st.clampCount++; al[k] = Math.sign(al[k]) * 2500; }
  rotW(R, 0, b0x, b0y, b0z, t3, 0);
  rotW(R, 0, al[3] + (w0y * b0z - w0z * b0y), al[4] + (w0z * b0x - w0x * b0z), al[5] + (w0x * b0y - w0y * b0x), t3b, 0);
  let v1x = t3[0] + t3b[0] * dt, v1y = t3[1] + t3b[1] * dt, v1z = t3[2] + t3b[2] * dt;
  const sp = Math.hypot(v1x, v1y, v1z);
  if (sp > 30) { st.clampCount++; v1x *= 30 / sp; v1y *= 30 / sp; v1z *= 30 / sp; }
  st.pos[0] += 0.5 * (t3[0] + v1x) * dt; st.pos[1] += 0.5 * (t3[1] + v1y) * dt; st.pos[2] += 0.5 * (t3[2] + v1z) * dt;
  let w1x = w0x + al[0] * dt, w1y = w0y + al[1] * dt, w1z = w0z + al[2] * dt;
  const ws = Math.hypot(w1x, w1y, w1z);
  if (ws > 40) { st.clampCount++; w1x *= 40 / ws; w1y *= 40 / ws; w1z *= 40 / ws; }
  const mx = 0.5 * (w0x + w1x), my = 0.5 * (w0y + w1y), mz = 0.5 * (w0z + w1z), mm = Math.hypot(mx, my, mz), ha = 0.5 * mm * dt;
  const dqw = Math.cos(ha), dqs = mm > 1e-10 ? Math.sin(ha) / mm : 0.5 * dt, dqx = mx * dqs, dqy = my * dqs, dqz = mz * dqs;
  const qx = st.quat[0], qy = st.quat[1], qz = st.quat[2], qw = st.quat[3];
  const nq = [qw * dqx + qx * dqw + qy * dqz - qz * dqy, qw * dqy - qx * dqz + qy * dqw + qz * dqx, qw * dqz + qx * dqy - qy * dqx + qz * dqw, qw * dqw - qx * dqx - qy * dqy - qz * dqz];
  const qn = Math.hypot(...nq) || 1;
  for (let k = 0; k < 4; k++) st.quat[k] = nq[k] / qn;
  const X = st.quat[0], Y = st.quat[1], Z = st.quat[2], W = st.quat[3];
  R[0] = 1 - 2 * (Y * Y + Z * Z); R[1] = 2 * (X * Y - W * Z); R[2] = 2 * (X * Z + W * Y); R[3] = 2 * (X * Y + W * Z); R[4] = 1 - 2 * (X * X + Z * Z); R[5] = 2 * (Y * Z - W * X); R[6] = 2 * (X * Z - W * Y); R[7] = 2 * (Y * Z + W * X); R[8] = 1 - 2 * (X * X + Y * Y);
  rotWT(R, 0, v1x, v1y, v1z, t3c, 0);
  st.v0[0] = w1x; st.v0[1] = w1y; st.v0[2] = w1z; st.v0[3] = t3c[0]; st.v0[4] = t3c[1]; st.v0[5] = t3c[2];
  for (let j = 0; j < NJ; j++) {
    let qdd = st.qdd[j];
    if (Math.abs(qdd) > 6000) { st.clampCount++; qdd = Math.sign(qdd) * 6000; }
    let qd = st.qd[j] + qdd * dt;
    if (Math.abs(qd) > 42) { st.clampCount++; qd = Math.sign(qd) * 42; }
    st.qd[j] = qd; st.q[j] += qd * dt;
  }
  st.time += dt;
}

/** One control tick: `nSub` physics steps, then kinematics; contact forces are the tick's mean, flags are "at any step". */
export function stepHumanControl(st, excitation, env = null, controlDt = HB_CONTROL_DT) {
  const nSub = Math.max(1, Math.round(controlDt / HB_SUBSTEP_DT)), e = env ? { ...env, dt: controlDt / nSub } : { dt: controlDt / nSub };
  const mRatio = st.mb ? st.mb[st.mbLayout.MB_HEAD + MB_H.MASS_RATIO] : 1;
  const fThr = 15 * mRatio, pThr = 8 * mRatio;
  let fL = 0, fR = 0, pL = 0, pR = 0, back = 0, other = 0, total = 0, selfArm = 0, aL = false, aR = false, apL = false, apR = false;
  for (let s = 0; s < nSub; s++) {
    stepHumanSubstep(st, excitation, e);
    fL += st.footForceL; fR += st.footForceR; pL += st.palmForceL; pR += st.palmForceR; back += st.handBackForce; other += st.otherForce; total += st.contactForce; selfArm += st.selfArmForce;
    aL ||= st.footForceL > fThr; aR ||= st.footForceR > fThr; apL ||= st.palmForceL > pThr; apR ||= st.palmForceR > pThr;
  }
  st.footForceL = fL / nSub; st.footForceR = fR / nSub; st.palmForceL = pL / nSub; st.palmForceR = pR / nSub; st.handBackForce = back / nSub; st.otherForce = other / nSub; st.contactForce = total / nSub; st.selfArmForce = selfArm / nSub;
  st.footContactL = aL; st.footContactR = aR; st.palmContactL = apL; st.palmContactR = apR;
  kinematics(st);
  return st;
}

/** Length of muscle line m in the state's current pose (kinematics must be current). */
export function humanLineLength(st, m) {
  const L = st.model.layout, M = st.model.data, B = st.mbLayout, MB = st.mb, o = L.M_LINE + m * HB_LS, np = M[o + 5] | 0, p0 = M[o + 6] | 0;
  if (M[o + 13] > 0) return routeLength(st.model, st.q, m, armOf, 0) * (MB ? MB[B.MB_LINE + m * 4 + 3] : 1);
  const polyOff = MB ? (M[L.M_POLYMAP + m] | 0) : -1;
  let len = 0, px = 0, py = 0, pz = 0;
  for (let i = 0; i < np; i++) {
    const po = L.M_PT + (p0 + i) * HB_PS, b = M[po] | 0;
    if (polyOff >= 0) rotW(st.R_w, b, MB[B.MB_POLY + (polyOff + i) * 3], MB[B.MB_POLY + (polyOff + i) * 3 + 1], MB[B.MB_POLY + (polyOff + i) * 3 + 2], t3, 0);
    else rotW(st.R_w, b, M[po + 1], M[po + 2], M[po + 3], t3, 0);
    const x = st.p_w[b * 3] + t3[0], y = st.p_w[b * 3 + 1] + t3[1], z = st.p_w[b * 3 + 2] + t3[2];
    if (i > 0) len += Math.hypot(x - px, y - py, z - pz);
    px = x; py = y; pz = z;
  }
  return len;
}

/**
 * Sets every tendon's slack length from the model's own geometry: each muscle's fibres sit at their optimal length
 * in the neutral body posture, the half-curled posture a relaxed body takes when nothing loads it (hips, knees and
 * elbows part flexed, forearms mid-way between palm up and palm down, fingers part closed). Muscles then work on
 * both sides of optimal across the joints' ranges. Calibrating at the standing anatomical posture was tried first
 * and left hip, shoulder and forearm muscles so stretched in ordinary flexed poses that their passive pull beat
 * the muscles opposing them (scripts/check-human-teacher-poses.mjs).
 * A muscle shorter than its fibre length keeps a tenth of its length as tendon and its fibres are shortened to fit.
 */
export function calibrateHumanBody(model) {
  const L = model.layout, M = model.data, D = Math.PI / 180;
  const st = createHumanState(model, null, { skipMorph: true });
  const set = (q, o) => {
    for (const k in o) {
      if (k.includes('*')) {
        const jl = model.jointIndex(k.replace('*', 'l')), jr = model.jointIndex(k.replace('*', 'r'));
        if (jl != null) q[jl] = o[k] * D;
        if (jr != null) q[jr] = o[k] * D * (jl != null ? (model.jointMirrorSign[jl] ?? 1) : 1);
      } else {
        const j = model.jointIndex(k);
        if (j != null) q[j] = o[k] * D;
      }
    }
    return q;
  };
  // Relaxed upright human standing posture: lower limbs are already built in true neutral standing anatomy
  // (straight hip-width legs, +7 deg natural foot progression, pure sagittal knee axis -> ZERO artificial thigh
  // twist or adduction compensation!). Clavicles protracted +12 deg so shoulders sit over hips instead of -10 cm
  // behind (supine MRI table slump), arms hanging vertically with thumb inward & index knuckle forward, soft
  // unlocked elbows, neutral forearms/wrists.
  const standFingers = {
    'index_01_*.flex': 16, 'index_02_*.flex': 22, 'index_03_*.flex': 12,
    'middle_01_*.flex': 20, 'middle_02_*.flex': 28, 'middle_03_*.flex': 14,
    'ring_01_*.flex': 24, 'ring_02_*.flex': 32, 'ring_03_*.flex': 16,
    'pinky_01_*.flex': 28, 'pinky_02_*.flex': 36, 'pinky_03_*.flex': 18,
    'thumb_01_*.flex': 12, 'thumb_02_*.flex': 15, 'thumb_03_*.flex': 10,
  };
  model.anatomicalPose = set(new Float64Array(L.NJ), {
    'thigh_*.twist': 0, 'thigh_*.abduct': 0,
    'clavicle_*.protract': 12, 'clavicle_*.elevate': 0,
    'upperarm_*.abduct': -76, 'upperarm_*.forward': 0, 'upperarm_*.twist': 10, 'lowerarm_*.flex': 12,
    'radius_*.pronate': 0, 'hand_*.flex': 0, 'hand_*.deviate': 0, ...standFingers,
  });
  const fingers = {};
  for (const f of ['index', 'middle', 'ring', 'pinky']) Object.assign(fingers, { [`${f}_01_*.flex`]: 30, [`${f}_02_*.flex`]: 35, [`${f}_03_*.flex`]: 15 });
  // Physiological mid-range neutral posture for passive fibre slack calibration (aligned upright hips & shoulders,
  // arms hanging symmetrically at 0 deg forward/back with neutral forearm and wrists).
  const q = set(new Float64Array(L.NJ), {
    'thigh_*.flex': 35, 'thigh_*.twist': 0, 'thigh_*.abduct': 0, 'calf_*.flex': 45, 'foot_*.dorsiflex': 5,
    'clavicle_*.protract': 12,
    'upperarm_*.abduct': -80, 'upperarm_*.forward': 0, 'upperarm_*.twist': 8, 'lowerarm_*.flex': 26,
    'radius_*.pronate': 0, 'hand_*.flex': 0, 'hand_*.deviate': 0,
    'thumb_01_*.flex': 10, 'thumb_02_*.flex': 15, 'thumb_03_*.flex': 15,
    'spine_01.flex': 3, 'spine_02.flex': 3, 'spine_03.flex': 2, ...fingers,
  });
  model.neutralPose = q;
  resetHumanState(st, { q });
  let shortened = 0, eased = 0;
  for (let m = 0; m < L.NM; m++) {
    const o = L.M_LINE + m * HB_LS, len = humanLineLength(st, m);
    if (M[o + 10] === 0) {
      // Ligament: slack at the neutral posture, and its passive curve compressed tenfold so it reaches `fmax` at 6% stretch.
      M[o + 2] = len; M[o + 3] = 0; M[o + 4] = 1; M[o + 9] = 10;
      model.lines[m].fibre = len; model.lines[m].tendon = 0; model.lines[m].refLength = len;
      continue;
    }
    let fibre = M[o + 2];
    // A line shorter than its table fibre length fits its fibres into 90% of its length without inflating
    // published cadaver peak force (previously multiplying fmax up to 4x on short muscles like pronator quadratus).
    if (fibre * M[o + 4] > 0.9 * len) { fibre = 0.9 * Math.max(len, 1e-3) / M[o + 4]; M[o + 2] = fibre; shortened++; }
    M[o + 3] = len - fibre * M[o + 4];
    // Range of movement: `reach` is the longest this line gets across captured human movement
    // (scripts/build-human-muscle-reach.mjs). People reach those postures without their muscles binding, so the
    // tendon is slack enough that the fibres are there no longer than HB_REACH_FIBRE of optimal (the usual way a
    // musculoskeletal model's tendon slack lengths are tuned). Fibres then sit short of optimal at neutral.
    const reach = model.lines[m].reach;
    if (reach > 0) for (let it = 0; it < 3; it++) {
      const share = 1 / (1 + (0.049 * M[o + 3]) / (0.6 * fibre));
      const need = reach - fibre * M[o + 4] * (1 + (HB_REACH_FIBRE - 1) / share);
      if (need > M[o + 3]) { M[o + 3] = need; eased++; } else break;
    }
    // Series elasticity, linearised: a tendon strains 4.9% at the muscle's peak force (Zajac 1989) while the fibres'
    // passive curve reaches peak force at 60% strain, so of any change in length the fibres take 1 / (1 + ratio).
    M[o + 9] = 1 / (1 + (0.049 * M[o + 3]) / (0.6 * fibre));
    model.lines[m].fibre = fibre; model.lines[m].tendon = M[o + 3]; model.lines[m].refLength = len;
  }
  model.calibration = { shortened, eased };
  // Pelvis and head height when standing in the anatomical posture, feet on the ground.
  resetHumanState(st, { q: model.anatomicalPose });
  model.standPelvisY = st.pos[1];
  model.standHeadY = st.p_w[model.segBody[model.json.segments.findIndex((sg) => sg.name === 'head')] * 3 + 1];
  return model;
}
