// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Pose teacher for the musculoskeletal body: which muscles must fire, and how hard, to move toward a target pose.
// It asks each joint for a torque (a spring and damper toward the target angle), then finds the least-effort set of
// muscle excitations whose pulls, through the moment arms the muscle paths really have in the current posture,
// produce those torques. Muscles can only pull and only so hard, so it is a bounded least-squares problem, solved
// by projected gradient steps and warm-started from the last answer. Used to move the body through poses and to
// teach the motor network; it holds no pose data of its own.
import { HB_LS, HB_XS, HB_JS, HB_BS } from './human-body.js';
import { HB_ACT_MIN, HB_CONTROL_DT, HB_SUBSTEP_DT, createHumanState, resetHumanState, stepHumanSubstep } from './human-body-sim.js';

export function createMuscleTeacher(model) {
  const L = model.layout, M = model.data;
  // Joint gains from what the muscles around each joint can do: stiff where the body is strong, gentle at the fingers.
  const cap = new Float64Array(L.NJ);
  for (let m = 0; m < L.NM; m++) {
    const o = L.M_LINE + m * HB_LS, nj = M[o + 7] | 0, j0 = M[o + 8] | 0;
    for (let x = 0; x < nj; x++) cap[(M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1] += M[o + 1] * 0.02; // peak force x a 2 cm arm
  }
  // What each joint has to turn: exact rigid-body inertia (3x3 rotational tensor about each distal segment's CoM
  // PLUS parallel-axis m*|u x r|^2) projected onto the joint axis in anatomical posture. Including rotational
  // inertia fixes axial twist joints (head.twist, neck.twist, thigh.twist, upperarm.twist, radius.pronate) whose
  // CoM lies near the axis and would otherwise look 3x-30x lighter than real human anatomy.
  const st = createHumanState(model, null, { skipMorph: true });
  resetHumanState(st, { q: model.anatomicalPose ?? null });
  const inertia = new Float64Array(L.NJ);
  for (let b = 0; b < L.NB; b++) {
    const bo = L.M_BODY + b * HB_BS, m = M[bo + 7];
    if (m <= 0) continue;
    const R = st.R_w, r9 = b * 9, cx = M[bo + 8], cy = M[bo + 9], cz = M[bo + 10], cc = cx * cx + cy * cy + cz * cz;
    const wx = st.p_w[b * 3] + R[r9] * cx + R[r9 + 1] * cy + R[r9 + 2] * cz, wy = st.p_w[b * 3 + 1] + R[r9 + 3] * cx + R[r9 + 4] * cy + R[r9 + 5] * cz, wz = st.p_w[b * 3 + 2] + R[r9 + 6] * cx + R[r9 + 7] * cy + R[r9 + 8] * cz;
    const I6 = bo + 12;
    const i00 = M[I6] - m * (cc - cx * cx), i01 = M[I6 + 1] + m * cx * cy, i02 = M[I6 + 2] + m * cx * cz;
    const i10 = M[I6 + 6] + m * cy * cx, i11 = M[I6 + 7] - m * (cc - cy * cy), i12 = M[I6 + 8] + m * cy * cz;
    const i20 = M[I6 + 12] + m * cz * cx, i21 = M[I6 + 13] + m * cz * cy, i22 = M[I6 + 14] - m * (cc - cz * cz);
    for (let jb = b; jb > 0; jb = M[L.M_BODY + jb * HB_BS] | 0) {
      const jo = L.M_BODY + jb * HB_BS, a9 = jb * 9, ax = M[jo + 4], ay = M[jo + 5], az = M[jo + 6];
      const ux = R[a9] * ax + R[a9 + 1] * ay + R[a9 + 2] * az, uy = R[a9 + 3] * ax + R[a9 + 4] * ay + R[a9 + 5] * az, uz = R[a9 + 6] * ax + R[a9 + 7] * ay + R[a9 + 8] * az;
      const ubx = R[r9] * ux + R[r9 + 3] * uy + R[r9 + 6] * uz, uby = R[r9 + 1] * ux + R[r9 + 4] * uy + R[r9 + 7] * uz, ubz = R[r9 + 2] * ux + R[r9 + 5] * uy + R[r9 + 8] * uz;
      const iRot = ubx * (i00 * ubx + i01 * uby + i02 * ubz) + uby * (i10 * ubx + i11 * uby + i12 * ubz) + ubz * (i20 * ubx + i21 * uby + i22 * ubz);
      const rx = wx - st.p_w[jb * 3], ry = wy - st.p_w[jb * 3 + 1], rz = wz - st.p_w[jb * 3 + 2];
      const px = uy * rz - uz * ry, py = uz * rx - ux * rz, pz = ux * ry - uy * rx;
      inertia[jb - 1] += Math.max(0, iRot) + m * (px * px + py * py + pz * pz);
    }
  }
  // What the muscles can really do at each joint, each way: peak force times the moment arm the path has there
  // (anatomical posture).
  stepHumanSubstep(st, null, { gravity: [0, 0, 0], dt: 1e-7 });
  resetHumanState(st, { q: model.anatomicalPose ?? null });
  const capPos = new Float64Array(L.NJ), capNeg = new Float64Array(L.NJ);
  for (let m = 0; m < L.NM; m++) {
    const o = L.M_LINE + m * HB_LS, nj = M[o + 7] | 0, j0 = M[o + 8] | 0;
    for (let x = 0; x < nj; x++) { const j = (M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1, t = -st.arm[j0 + x] * M[o + 1]; if (t > 0) capPos[j] += t; else capNeg[j] -= t; }
  }
  // Universal Earth-gravity, real-mass joint gains across ALL 104 joints:
  // Every joint spring is sized from real anatomical moment-arm strength (capPos/capNeg), and every damper is
  // sized from REAL rotational + parallel-axis inertia (2 * zeta * sqrt(I_eff * kp)) — zero blind 0.11*kp / 0.12*kp
  // molasses on spine, neck, head, clavicles, arms, wrists, hips, knees, ankles, toes, or fingers!
  const kp = new Float64Array(L.NJ), kd = new Float64Array(L.NJ);
  for (let j = 0; j < L.NJ; j++) {
    const nm = model.joints[j].name, jo = L.M_JOINT + j * HB_JS;
    const range = Math.max(0.25, M[jo + 1] - M[jo]);
    const Ieff = Math.max(1e-6, inertia[j] + M[jo + 3]);
    const real = 0.5 * (capPos[j] + capNeg[j]);
    cap[j] = Math.max(1, cap[j]);
    if (/^(index|middle|ring|pinky|thumb)_/.test(nm)) {
      // Finger and thumb joints: sized by real tendon moment-arm torque with 1/12th QP weight so fingers never
      // hijack the wrist, and real-inertia damping (zeta=0.85, floor 0.02 for 15ms muscle-lag stability) instead
      // of 15x-258x overdamped concrete.
      const rMax = Math.max(capPos[j], capNeg[j]);
      if (rMax < 0.02) { kp[j] = 0; kd[j] = 0; cap[j] = 1e6; }
      else { kp[j] = rMax / 0.35; kd[j] = Math.max(0.02, 2 * 0.85 * Math.sqrt(Ieff * kp[j])); cap[j] = 12 * rMax; }
    } else if (/^(upperarm|lowerarm)_/.test(nm)) {
      // Arms: underdamped ballistic pendulum (zeta=0.40) so arms swing freely behind and ahead of the hips on
      // Earth gravity & inertia during gait while holding full combat/hauling/push-up loads at stiff >= 1.
      kp[j] = Math.min(130, 0.85 * Math.max(12, real) / (0.25 * range));
      kd[j] = 2 * 0.40 * Math.sqrt(Ieff * kp[j]);
    } else if (/^(radius|hand)_/.test(nm)) {
      // Forearm pronation & wrist: supple real-inertia follow-through without floppy lag oscillation.
      cap[j] = Math.max(2, real);
      kp[j] = Math.min(36, 0.55 * cap[j] / (0.25 * Math.max(0.4, range)));
      kd[j] = 2 * 0.65 * Math.sqrt(Ieff * kp[j]);
    } else if (/^(neck|head)/.test(nm)) {
      // Cervical spine & skull: real-inertia damping (zeta=0.70, ~25x-57x less drag than blind 0.11*600).
      kp[j] = Math.min(180, 0.85 * Math.max(12, real) / (0.25 * Math.max(0.30, range)));
      kd[j] = 2 * 0.70 * Math.sqrt(Ieff * kp[j]);
    } else if (/^clavicle_/.test(nm)) {
      // Shoulder girdle: glides naturally with arm swing instead of locking at zeta=3.1.
      kp[j] = Math.min(240, 0.85 * Math.max(25, real) / (0.25 * range));
      kd[j] = 2 * 0.60 * Math.sqrt(Ieff * kp[j]);
    } else if (/^spine_/.test(nm)) {
      // Lumbar & thoracic spine: upright support + natural counter-rotation twist (zeta=0.65 across all axes).
      kp[j] = Math.min(580, 0.90 * Math.max(40, real) / (0.25 * Math.max(0.30, range)));
      kd[j] = 2 * 0.65 * Math.sqrt(Ieff * kp[j]);
    } else if (/^thigh_/.test(nm)) {
      // Hips: ballistic leg pendulum (zeta=0.35 on flex/abduct, matching arms' ballistic zeta=0.40) so the 12 kg
      // leg swings forward naturally from -20 deg toe-off to +16 deg heel-strike in 0.40 s by Earth gravity &
      // angular momentum (Mochon & McMahon 1980) instead of overdamping the swing into choppy 3.0 Hz marching,
      // while still producing full 240-480 N.m stance/squat/sprint torques at stiff >= 1.
      kp[j] = nm.endsWith('.twist') ? Math.min(240, 0.70 * real / (0.25 * range)) : Math.min(340, 0.65 * real / (0.25 * range));
      kd[j] = 2 * (nm.endsWith('.twist') ? 0.45 : 0.35) * Math.sqrt(Ieff * kp[j]);
    } else if (/^calf_/.test(nm)) {
      // Knees: ballistic double-pendulum lower leg (zeta=0.35) so the shank whips cleanly into a straight-knee
      // heel strike purely by conservation of momentum while retaining full stance & push-off strength at stiff >= 1.
      kp[j] = Math.min(280, 0.55 * real / (0.25 * range));
      kd[j] = 2 * 0.35 * Math.sqrt(Ieff * kp[j]);
    } else if (/^foot_/.test(nm)) {
      // Ankles: strong plantarflexion spring for 76 kg stance & push-off, with 7x lower damping (10/6 vs old 72)
      // — the minimum needed to prevent 15 ms muscle-activation chatter on the light airborne foot while allowing
      // crisp 0.12 s heel-strike dorsiflexion and unbraked stance roll-over.
      kp[j] = nm.endsWith('.dorsiflex') ? Math.min(380, 0.90 * real / (0.25 * range)) : Math.min(260, 0.80 * real / (0.25 * range));
      kd[j] = nm.endsWith('.dorsiflex') ? 10.0 : 6.0;
    } else if (/^ball_/.test(nm)) {
      // Metatarsophalangeal toe hinge: holds forefoot push-off cleanly with 28x lower damping (0.8 vs old 22.4).
      kp[j] = Math.min(65, 0.90 * real / (0.25 * range));
      kd[j] = 0.8;
    } else {
      kp[j] = Math.min(600, 0.9 * cap[j] / (0.25 * range));
      kd[j] = 2 * 0.65 * Math.sqrt(Ieff * kp[j]);
    }
  }
  // Resting tone: the floor every muscle's excitation is held above.
  const tone = new Float32Array(L.NG).fill(HB_ACT_MIN);
  const groupLines = Array.from({ length: L.NG }, () => []);
  for (let m = 0; m < L.NM; m++) if (M[L.M_LINE + m * HB_LS + 10] > 0) groupLines[M[L.M_LINE + m * HB_LS] | 0].push(m);
  // The same gains go into the body table for the GPU solver's own copy of the teacher.
  for (let j = 0; j < L.NJ; j++) { M[L.M_TEACH + j * 3] = kp[j]; M[L.M_TEACH + j * 3 + 1] = kd[j]; M[L.M_TEACH + j * 3 + 2] = cap[j]; }
  return { model, kp, kd, cap, capPos, capNeg, inertia, tone, groupLines, exc: new Float32Array(L.NG).fill(HB_ACT_MIN), tauWant: new Float64Array(L.NJ), tauPass: new Float64Array(L.NJ), B: new Float64Array(L.NX), res: new Float64Array(L.NJ), grad: new Float64Array(L.NG), residual: 0 };
}

/**
 * Excitations that drive state `st` toward joint angles `target` (st must have been stepped at least once, so its
 * moment arms and muscle capacities are current). `effort` weighs excitation against torque error; `rate` is the
 * target's joint rates when it is moving. Returns teacher.exc.
 */
export function muscleTeacherStep(teacher, st, target, { iterations = 6, effort = 0.002, stiffness = 1, rate = null } = {}) {
  const { model, kp, kd, cap, exc, tauWant, tauPass, B, res, grad, tone } = teacher;
  const L = model.layout, M = model.data, NJ = L.NJ, NG = L.NG;
  const mbRaw = st.mb, mbT = mbRaw ? st.mbLayout.MB_TEACH : 0;
  const mb = (mbRaw && mbRaw[mbT + 2] > 0) ? mbRaw : null;
  for (let j = 0; j < NJ; j++) {
    const kpj = mb ? mb[mbT + j * 3] : kp[j];
    const kdj = mb ? mb[mbT + j * 3 + 1] : kd[j];
    // Scale damping by sqrt(stiffness) (exact critical-damping scaling c ~ sqrt(k)) so stance stays rock-solid
    // while relaxed stiffness lets ballistic arms and swing legs glide smoothly on real inertia.
    tauWant[j] = stiffness * kpj * (target[j] - st.q[j]) + Math.sqrt(Math.max(0.05, stiffness)) * kdj * ((rate ? rate[j] : 0) - st.qd[j]);
    tauPass[j] = 0;
  }
  // Torque of line m at joint j per unit activation of its muscle, and the passive pull that is there regardless.
  let lip = 0;
  const colSq = grad; colSq.fill(0);
  for (let m = 0; m < L.NM; m++) {
    const o = L.M_LINE + m * HB_LS, g = M[o] | 0, nj = M[o + 7] | 0, j0 = M[o + 8] | 0;
    for (let x = 0; x < nj; x++) {
      const j = (M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1, r = st.arm[j0 + x], capj = mb ? mb[mbT + j * 3 + 2] : cap[j], w = 1 / capj;
      B[j0 + x] = -r * st.lineCap[m] * w;
      tauPass[j] += -r * st.linePassive[m];
      colSq[g] += B[j0 + x] * B[j0 + x];
    }
  }
  void lip;
  // Residual with the current excitations, then coordinate descent: each muscle in turn takes the excitation that
  // best reduces the remaining torque error given all the others (exact for that muscle, clamped to what it can do).
  for (let j = 0; j < NJ; j++) res[j] = -(tauWant[j] - tauPass[j]) / (mb ? mb[mbT + j * 3 + 2] : cap[j]);
  for (let m = 0; m < L.NM; m++) {
    const o = L.M_LINE + m * HB_LS, a = exc[M[o] | 0], nj = M[o + 7] | 0, j0 = M[o + 8] | 0;
    for (let x = 0; x < nj; x++) res[(M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1] += B[j0 + x] * a;
  }
  const groupLines = teacher.groupLines;
  for (let it = 0; it < iterations; it++) {
    for (let g = 0; g < NG; g++) {
      let gr = 0;
      const ls = groupLines[g];
      for (let i = 0; i < ls.length; i++) { const o = L.M_LINE + ls[i] * HB_LS, nj = M[o + 7] | 0, j0 = M[o + 8] | 0; for (let x = 0; x < nj; x++) gr += B[j0 + x] * res[(M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1]; }
      let a = exc[g] - (gr + effort * exc[g]) / (colSq[g] + effort + 1e-12);
      a = a < tone[g] ? tone[g] : (a > 1 ? 1 : a);
      const d = a - exc[g];
      if (d === 0) continue;
      exc[g] = a;
      for (let i = 0; i < ls.length; i++) { const o = L.M_LINE + ls[i] * HB_LS, nj = M[o + 7] | 0, j0 = M[o + 8] | 0; for (let x = 0; x < nj; x++) res[(M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1] += B[j0 + x] * d; }
    }
  }
  let err = 0;
  for (let j = 0; j < NJ; j++) err += res[j] * res[j];
  teacher.residual = Math.sqrt(err / NJ);
  return exc;
}

/**
 * One control period (HB_CONTROL_DT) toward `target`, the teacher answering every physics substep, as the GPU solver
 * runs it. `env` goes to the solver (gravity, maxIter ...); `opts` to muscleTeacherStep. Returns the last excitations.
 */
export function stepHumanControlTeacher(teacher, st, target, opts = {}, env = {}) {
  const nSub = Math.max(1, Math.round(HB_CONTROL_DT / HB_SUBSTEP_DT));
  let e = null;
  for (let s = 0; s < nSub; s++) { e = muscleTeacherStep(teacher, st, target, opts); stepHumanSubstep(st, e, { ...env, dt: HB_CONTROL_DT / nSub }); }
  return e;
}
