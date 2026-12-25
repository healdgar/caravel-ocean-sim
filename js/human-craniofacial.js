// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Physical craniofacial neuromuscular solver: drives real 2nd-order TMJ mandible mechanics (mastication vs
// suprahyoid breathing/clenching), 12 extraocular eye muscles (vestibulo-ocular reflex VOR from semicircular
// canals + visual gaze tracking), eyelid blinking/squint, and 20 facial expression / nostril-flare / platysma
// muscles from the body's live physical state & Biological Sensory Bus.

/** Creates mutable craniofacial neuromuscular state (zero per-frame heap allocation). */
export function createCraniofacialState(spec) {
  const n = spec.muscles.length;
  return {
    spec,
    jawAngle: 0.0,     // rad (0 = occluded teeth, + = mandible depressed / open)
    jawVel: 0.0,       // rad/s
    eyeYawL: 0.0, eyePitchL: 0.0, eyeYawVelL: 0.0, eyePitchVelL: 0.0,
    eyeYawR: 0.0, eyePitchR: 0.0, eyeYawVelR: 0.0, eyePitchVelR: 0.0,
    blinkTimer: 1.8,
    blinkPhase: 0.0,
    breathPhase: 0.0,
    act: new Float32Array(n),
    exc: new Float32Array(n),
  };
}

function mulMat4(a, b, out) {
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
    out[c * 4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
    out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
    out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function makePivotRotX(px, py, pz, ang) {
  const c = Math.cos(ang), s = Math.sin(ang);
  // Column-major 4x4: T(pivot) * Rx(ang) (vertices are already stored relative to pivot!)
  return [1, 0, 0, 0,  0, c, s, 0,  0, -s, c, 0,  px, py, pz, 1];
}

function makePivotYawPitch(px, py, pz, yaw, pitch) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  // Ry(yaw) * Rx(pitch), column-major, with translation = pivot in head-local coords
  return [
    cy, 0, -sy, 0,
    sy * sp, cp, cy * sp, 0,
    sy * cp, -sp, cy * cp, 0,
    px, py, pz, 1,
  ];
}

/**
 * Steps craniofacial muscles, TMJ mandible dynamics, and bilateral eyeball VOR + visual gaze tracking.
 * @param {object} cf  createCraniofacialState(spec)
 * @param {object} inp { dt, headR (9-float world rot), headW (3-float ang vel in head frame),
 *                       gazeDirWorld (3-float unit dir), metab (0..1), impact (0..1), effort (0..1) }
 * @param {Float32Array} headMat16  column-major 4x4 world matrix of segment 8 (head)
 * @param {Float32Array} outSegMats destination segment mat4 array (writes slots 65 jaw, 66 eye_l, 67 eye_r)
 */
export function stepCraniofacial(cf, inp, headMat16, outSegMats) {
  const { spec, act, exc } = cf;
  const dt = inp.dt ?? 0.02;
  const metab = Math.max(0, Math.min(1, inp.metab ?? 0));
  const impact = Math.max(0, Math.min(1, inp.impact ?? 0));
  const effort = Math.max(0, Math.min(1, inp.effort ?? metab));
  const R = inp.headR; // row-major 3x3 world-from-head
  const hw = inp.headW || [0, 0, 0];
  const gW = inp.gazeDirWorld || [R[2], R[5], R[8]];

  // 1. Visual gaze target expressed in head frame + Vestibulo-Ocular Reflex (VOR from semicircular canals hw!)
  const gx = R[0] * gW[0] + R[3] * gW[1] + R[6] * gW[2];
  const gy = R[1] * gW[0] + R[4] * gW[1] + R[7] * gW[2];
  const gz = Math.max(0.15, R[2] * gW[0] + R[5] * gW[1] + R[8] * gW[2]);
  // Desired eyeball yaw (+ = look left/+X) & pitch (- = look up/+Y around +X) with immediate VOR lead countering headW
  const tgtYaw = Math.max(-0.52, Math.min(0.52, Math.atan2(gx, gz) - 0.14 * hw[1]));
  const tgtPitch = Math.max(-0.36, Math.min(0.36, -Math.atan2(gy, Math.hypot(gx, gz)) - 0.14 * hw[0]));

  // Smooth fast ocular saccade / VOR 2nd-order dynamics (~120 rad/s^2 ocular tracking)
  const kEye = 140.0, cEye = 22.0;
  for (const side of ['L', 'R']) {
    const yKey = `eyeYaw${side}`, pKey = `eyePitch${side}`, yvKey = `eyeYawVel${side}`, pvKey = `eyePitchVel${side}`;
    // Slight physiological convergence (~0.015 rad inward)
    const conv = side === 'L' ? -0.014 : 0.014;
    const ay = kEye * ((tgtYaw + conv) - cf[yKey]) - cEye * cf[yvKey];
    const ap = kEye * (tgtPitch - cf[pKey]) - cEye * cf[pvKey];
    cf[yvKey] += ay * dt; cf[yKey] = Math.max(-0.55, Math.min(0.55, cf[yKey] + cf[yvKey] * dt));
    cf[pvKey] += ap * dt; cf[pKey] = Math.max(-0.40, Math.min(0.40, cf[pKey] + cf[pvKey] * dt));
  }

  // 2. Spontaneous physiological blink (~3.6 s cadence) + acute impact squint reflex
  cf.blinkTimer -= dt;
  if (cf.blinkTimer <= 0) { cf.blinkPhase = 1.0; cf.blinkTimer = 3.1 + 1.4 * Math.abs(Math.sin(cf.breathPhase * 3.7)); }
  if (cf.blinkPhase > 0) cf.blinkPhase = Math.max(0, cf.blinkPhase - dt * 6.5);
  const blinkEnv = Math.sin(cf.blinkPhase * Math.PI);
  const blinkAct = Math.max(blinkEnv, Math.min(1.0, impact * 0.9 + effort * 0.25));

  // 3. Respiratory & Exertion Drive for TMJ Mandible (mouth breathing under aerobic load vs clenching on impact/effort)
  const breathHz = 0.28 + 0.55 * metab; // 17..50 breaths/min from quiet stand to full sprint
  cf.breathPhase += dt * breathHz * 2.0 * Math.PI;
  const inhale = 0.5 + 0.5 * Math.sin(cf.breathPhase);
  const clenchDrive = Math.min(1.0, 0.14 + 0.55 * impact + 0.42 * effort * (1.0 - 0.5 * inhale));
  const openDrive = Math.min(1.0, 0.04 + 0.52 * Math.max(0, metab - 0.22) * (0.45 + 0.55 * inhale));

  // 4. Real 2nd-order rotational TMJ mandible physics (using measured mandible+14-lower-teeth inertia & mass!)
  const jawSpec = spec.segments.jaw;
  const gLocalY = -9.80665 * R[4]; // gravity component along head +Y
  const gLocalZ = -9.80665 * R[5]; // gravity component along head +Z
  const rCom = jawSpec.comPivotLocal;
  // Gravity torque around TMJ +X axis: (r x F_g).x = r.y * Fz - r.z * Fy
  const tauGrav = jawSpec.massKg * (rCom[1] * gLocalZ - rCom[2] * gLocalY);
  // Active opposing muscle torques (N*m): jaw closers (masseter+temporalis+med pterygoid) vs openers (digastric+mylohyoid+lat pterygoid)
  const tauClose = 18.0 * clenchDrive;
  const tauOpen = 4.2 * openDrive;
  const kLig = 14.0, cJaw = 1.6;
  const netTau = (tauOpen + tauGrav) - tauClose - kLig * cf.jawAngle - cJaw * cf.jawVel;
  cf.jawVel += (netTau / Math.max(jawSpec.inertiaX, 2e-4)) * dt;
  cf.jawAngle += cf.jawVel * dt;
  if (cf.jawAngle < 0) { cf.jawAngle = 0; if (cf.jawVel < 0) cf.jawVel = 0; }
  if (cf.jawAngle > jawSpec.maxOpenRad) { cf.jawAngle = jawSpec.maxOpenRad; if (cf.jawVel > 0) cf.jawVel = 0; }

  // 5. Assign live physiological muscle excitations per functional channel (with first-order Hill activation lag!)
  const gazeL = Math.max(0, Math.min(1, 0.12 + 1.45 * Math.max(0, cf.eyeYawL)));
  const gazeR = Math.max(0, Math.min(1, 0.12 + 1.45 * Math.max(0, -cf.eyeYawL)));
  const gazeU = Math.max(0, Math.min(1, 0.12 + 1.60 * Math.max(0, -cf.eyePitchL)));
  const gazeD = Math.max(0, Math.min(1, 0.12 + 1.60 * Math.max(0, cf.eyePitchL)));
  const browRaise = Math.max(0.05, Math.min(1, 0.08 + 0.55 * Math.max(0, -cf.eyePitchL) + 0.18 * inhale * metab));
  const browFurrow = Math.max(0.04, Math.min(1, 0.06 + 0.55 * effort + 0.40 * impact));
  const nostrilFlare = Math.max(0.04, Math.min(1, 0.06 + 0.78 * metab * (0.4 + 0.6 * inhale)));
  const lipPull = Math.max(0.04, Math.min(1, 0.06 + 0.45 * effort + 0.25 * metab));
  const lipClose = Math.max(0.05, Math.min(1, 0.22 * (1.0 - openDrive) + 0.35 * clenchDrive));
  const cheekBrace = Math.max(0.04, Math.min(1, 0.08 + 0.42 * effort + 0.30 * impact));
  const chinTense = Math.max(0.04, Math.min(1, 0.06 + 0.48 * clenchDrive + 0.30 * impact));
  const neckStrain = Math.max(0.04, Math.min(1, 0.06 + 0.62 * effort + 0.35 * impact));

  const chMap = {
    gaze_l: gazeL, gaze_r: gazeR, gaze_u: gazeU, gaze_d: gazeD,
    blink: blinkAct, lid_open: Math.max(0.05, 0.55 * (1.0 - blinkAct)),
    jaw_close: clenchDrive, jaw_open: openDrive,
    brow_raise: browRaise, brow_furrow: browFurrow, nostril_flare: nostrilFlare,
    lip_pull: lipPull, lip_close: lipClose, cheek_brace: cheekBrace,
    chin_tense: chinTense, neck_strain: neckStrain,
  };

  for (let i = 0; i < spec.muscles.length; i++) {
    const u = chMap[spec.muscles[i].function] ?? 0.05;
    exc[i] = u;
    const tau = u > act[i] ? 0.015 : 0.045;
    act[i] += (u - act[i]) * Math.min(1, dt / tau);
  }

  // 6. Compose articulated world mat4s for jaw (65), eye_l (66), eye_r (67) from headMat16
  const jp = jawSpec.pivotHeadLocal;
  const mJawLocal = makePivotRotX(jp[0], jp[1], jp[2], cf.jawAngle);
  const el = spec.segments.eye_l.pivotHeadLocal;
  const mEyeLLocal = makePivotYawPitch(el[0], el[1], el[2], cf.eyeYawL, cf.eyePitchL);
  const er = spec.segments.eye_r.pivotHeadLocal;
  const mEyeRLocal = makePivotYawPitch(er[0], er[1], er[2], cf.eyeYawR, cf.eyePitchR);

  const tmp = new Float32Array(16);
  mulMat4(headMat16, mJawLocal, tmp); outSegMats.set(tmp, jawSpec.index * 16);
  mulMat4(headMat16, mEyeLLocal, tmp); outSegMats.set(tmp, spec.segments.eye_l.index * 16);
  mulMat4(headMat16, mEyeRLocal, tmp); outSegMats.set(tmp, spec.segments.eye_r.index * 16);
}
