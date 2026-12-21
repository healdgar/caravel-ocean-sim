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
  // What each joint has to turn: the mass beyond it, at its distance from the joint axis (anatomical posture).
  const st = createHumanState(model);
  resetHumanState(st, { q: model.anatomicalPose ?? null });
  const inertia = new Float64Array(L.NJ);
  for (let b = 0; b < L.NB; b++) {
    const bo = L.M_BODY + b * HB_BS, m = M[bo + 7];
    if (m <= 0) continue;
    const R = st.R_w, r9 = b * 9, cx = M[bo + 8], cy = M[bo + 9], cz = M[bo + 10];
    const wx = st.p_w[b * 3] + R[r9] * cx + R[r9 + 1] * cy + R[r9 + 2] * cz, wy = st.p_w[b * 3 + 1] + R[r9 + 3] * cx + R[r9 + 4] * cy + R[r9 + 5] * cz, wz = st.p_w[b * 3 + 2] + R[r9 + 6] * cx + R[r9 + 7] * cy + R[r9 + 8] * cz;
    for (let jb = b; jb > 0; jb = M[L.M_BODY + jb * HB_BS] | 0) {
      const jo = L.M_BODY + jb * HB_BS, a9 = jb * 9, ax = M[jo + 4], ay = M[jo + 5], az = M[jo + 6];
      const ux = R[a9] * ax + R[a9 + 1] * ay + R[a9 + 2] * az, uy = R[a9 + 3] * ax + R[a9 + 4] * ay + R[a9 + 5] * az, uz = R[a9 + 6] * ax + R[a9 + 7] * ay + R[a9 + 8] * az;
      const rx = wx - st.p_w[jb * 3], ry = wy - st.p_w[jb * 3 + 1], rz = wz - st.p_w[jb * 3 + 2];
      const px = uy * rz - uz * ry, py = uz * rx - ux * rz, pz = ux * ry - uy * rx;
      inertia[jb - 1] += m * (px * px + py * py + pz * pz + 4e-5);
    }
  }
  // What the muscles can really do at each joint, each way: peak force times the moment arm the path has there
  // (anatomical posture). A joint is asked for no more torque than its weaker side can give, and its spring reaches
  // that at a third of its range, so small errors never demand the impossible and drag other joints with them.
  stepHumanSubstep(st, null, { gravity: [0, 0, 0], dt: 1e-7 });
  resetHumanState(st, { q: model.anatomicalPose ?? null });
  const capPos = new Float64Array(L.NJ), capNeg = new Float64Array(L.NJ);
  for (let m = 0; m < L.NM; m++) {
    const o = L.M_LINE + m * HB_LS, nj = M[o + 7] | 0, j0 = M[o + 8] | 0;
    for (let x = 0; x < nj; x++) { const j = (M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1, t = -st.arm[j0 + x] * M[o + 1]; if (t > 0) capPos[j] += t; else capNeg[j] -= t; }
  }
  // Joint springs sized by strength around each joint, and dampers sized by REAL physical inertia
  // (2 * zeta * sqrt(I * kp)) instead of blind 0.12 * kp (which overdamped shoulders 2.6x, elbows 5.7x,
  // knees 3.6x, ankles 37x, and toes 120x in molasses, killing natural ballistic pendulum swing and heel-to-toe roll).
  const kp = new Float64Array(L.NJ), kd = new Float64Array(L.NJ);
  for (let j = 0; j < L.NJ; j++) {
    const nm = model.joints[j].name;
    const range = Math.max(0.2, M[L.M_JOINT + j * HB_JS + 1] - M[L.M_JOINT + j * HB_JS]);
    cap[j] = Math.max(1, cap[j]);
    kp[j] = Math.min(600, 0.9 * cap[j] / (0.25 * range));
    if (/^(upperarm|lowerarm)_/.test(nm)) {
      // Arms: size from real moment-arm torque (capPos/capNeg) and underdamped ballistic pendulum zeta ~ 0.40
      // so arms carry full combat/hauling/crawling loads at stiff>=1 yet swing freely with real inertia during gait!
      const real = Math.max(10, 0.5 * (capPos[j] + capNeg[j]));
      kp[j] = Math.min(110, 0.70 * real / (0.25 * range));
      kd[j] = Math.min(0.08 * kp[j], 2 * 0.40 * Math.sqrt(Math.max(1e-4, inertia[j]) * kp[j]));
    } else if (/^calf_/.test(nm)) {
      // Knee: keep full weight-bearing stance kp, moderate kd (42 vs old 72) for brisk ballistic swing + rock-solid stance.
      kd[j] = Math.min(42, 0.11 * kp[j]);
    } else if (/^foot_/.test(nm)) {
      // Ankle carries whole-body 76 kg stance inverted pendulum yet needs smooth heel-to-toe roll (kd 52/28 vs old 72).
      kd[j] = Math.min(nm.endsWith('.dorsiflex') ? 52 : 28, 0.11 * kp[j]);
    } else if (/^ball_/.test(nm)) {
      // Metatarsophalangeal (ball of foot): enough spring to hold 76 kg forefoot push-off without buckling,
      // with 6x lower damping (3.5 vs old 22.4!) so toes extend smoothly on push-off and flatten on swing/stance.
      kp[j] = Math.min(110, 0.55 * cap[j] / (0.25 * range));
      kd[j] = 3.5;
    } else {
      kd[j] = 0.11 * kp[j];
    }
  }
  // Forearm pronation and wrist flexion/deviation: size from real moment-arm torque and real distal inertia
  // so wrists stay supple and carry natural pendulum follow-through while still handling full palm/weapon loads.
  for (let j = 0; j < L.NJ; j++) if (/^(radius|hand)_/.test(model.joints[j].name)) {
    const real = Math.max(2, 0.5 * (capPos[j] + capNeg[j]));
    const range = Math.max(0.4, M[L.M_JOINT + j * HB_JS + 1] - M[L.M_JOINT + j * HB_JS]);
    cap[j] = real;
    kp[j] = Math.min(36, 0.55 * real / (0.25 * range));
    kd[j] = Math.max(0.10, Math.min(0.14 * kp[j], 2 * 0.65 * Math.sqrt(Math.max(1e-4, inertia[j]) * kp[j])));
  }
  // Finger and thumb joints: their springs are sized by what their muscles can really turn them with (a fraction of
  // a newton metre: long tendons on centimetre levers), not by the forearm muscles' peak force, and their errors
  // weigh a twelfth of a large joint's in the muscle solve (at a third the long finger muscles were fired for the
  // fingers' sake and took the wrist to its stop; at a twelfth the wrist is held and the hand still opens flat). Sized like the other joints they asked for a hundred
  // times what exists and dragged the wrist and forearm muscles with them, so they were first left passive -- and
  // a passive hand cannot press its fingers to the ground or hold them open.
  for (let j = 0; j < L.NJ; j++) if (/^(index|middle|ring|pinky|thumb)_/.test(model.joints[j].name)) {
    const real = Math.max(capPos[j], capNeg[j]);
    if (real < 0.02) { kp[j] = 0; kd[j] = 0; cap[j] = 1e6; continue; }
    kp[j] = real / 0.35; kd[j] = 0.12 * kp[j]; cap[j] = 12 * real;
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
  for (let j = 0; j < NJ; j++) {
    // Scale damping by sqrt(stiffness) (exact critical-damping scaling c ~ sqrt(k)) so stance stays rock-solid
    // while relaxed stiffness lets ballistic arms and swing legs glide smoothly on real inertia.
    tauWant[j] = stiffness * kp[j] * (target[j] - st.q[j]) + Math.sqrt(Math.max(0.05, stiffness)) * kd[j] * ((rate ? rate[j] : 0) - st.qd[j]);
    tauPass[j] = 0;
  }
  // Torque of line m at joint j per unit activation of its muscle, and the passive pull that is there regardless.
  let lip = 0;
  const colSq = grad; colSq.fill(0);
  for (let m = 0; m < L.NM; m++) {
    const o = L.M_LINE + m * HB_LS, g = M[o] | 0, nj = M[o + 7] | 0, j0 = M[o + 8] | 0;
    for (let x = 0; x < nj; x++) {
      const j = (M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1, r = st.arm[j0 + x], w = 1 / cap[j];
      B[j0 + x] = -r * st.lineCap[m] * w;
      tauPass[j] += -r * st.linePassive[m];
      colSq[g] += B[j0 + x] * B[j0 + x];
    }
  }
  void lip;
  // Residual with the current excitations, then coordinate descent: each muscle in turn takes the excitation that
  // best reduces the remaining torque error given all the others (exact for that muscle, clamped to what it can do).
  for (let j = 0; j < NJ; j++) res[j] = -(tauWant[j] - tauPass[j]) / cap[j];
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
