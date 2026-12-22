// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Motor policy for the musculoskeletal human body (js/human-body.js). One network for every motor milestone, chosen
// by a task one-hot. It sees the body in the pelvis frame (valid in any posture) and outputs a target pose and a
// stiffness, which the pose teacher realises with muscles. Exactly left/right symmetric by construction.

export const HUMAN_TASK = Object.freeze({ DRAG: 0, CRAWL: 1, RISE: 2, STANDUP: 3, ONEFOOT: 4, STAND: 5, WALK: 6, POSE: 7 });
export const HUMAN_TASK_NAMES = Object.freeze(['drag', 'crawl', 'rise', 'standup', 'onefoot', 'stand', 'walk', 'pose']);
export const HUMAN_NUM_TASKS = 8;
export const HUMAN_H1 = 256, HUMAN_H2 = 256;

/** Dimensions, offsets and mirror maps of the policy for a given body.
 *  When directMuscle is true, the policy outputs all NG (299) raw muscle excitations directly (C_MODE = 0:
 *  zero pose-teacher PD springs, zero artificial dampers, zero global stiffness knob). */
export function humanPolicySpec(model, { directMuscle = false } = {}) {
  const NJ = model.layout.NJ, NG = model.layout.NG;
  const O_Q = 10, O_QD = O_Q + NJ, O_F = O_QD + NJ, O_KEY = O_F + 6, O_GOAL = O_KEY + 15, O_SPEED = O_GOAL + 3, O_TASK = O_SPEED + 1;
  // Goal pose (task POSE: get from a start pose to an end pose taken from human motion): per joint, goal angle minus
  // present angle; where up points in the goal pelvis's frame; time left. All zero in the other tasks.
  const O_POSE = O_TASK + HUMAN_NUM_TASKS, O_POSEUP = O_POSE + NJ, O_TIME = O_POSEUP + 3;
  const OBS = O_TIME + 1, ACT = directMuscle ? NG : NJ + 1, ACT_STIFF = directMuscle ? -1 : NJ, H1 = HUMAN_H1, H2 = HUMAN_H2;
  const obsMirror = new Int32Array(OBS), obsSign = new Float32Array(OBS).fill(1);
  for (let i = 0; i < OBS; i++) obsMirror[i] = i;
  obsSign[1] = -1; obsSign[4] = -1; obsSign[8] = -1; obsSign[9] = -1;
  for (let j = 0; j < NJ; j++) {
    obsMirror[O_Q + j] = O_Q + model.jointMirror[j]; obsMirror[O_QD + j] = O_QD + model.jointMirror[j];
    obsSign[O_Q + j] = model.jointMirrorSign[j]; obsSign[O_QD + j] = model.jointMirrorSign[j];
    obsMirror[O_POSE + j] = O_POSE + model.jointMirror[j]; obsSign[O_POSE + j] = model.jointMirrorSign[j];
  }
  obsMirror[O_F] = O_F + 1; obsMirror[O_F + 1] = O_F; obsMirror[O_F + 2] = O_F + 3; obsMirror[O_F + 3] = O_F + 2;
  for (let k = 0; k < 3; k++) { obsMirror[O_KEY + k] = O_KEY + 3 + k; obsMirror[O_KEY + 3 + k] = O_KEY + k; obsMirror[O_KEY + 6 + k] = O_KEY + 9 + k; obsMirror[O_KEY + 9 + k] = O_KEY + 6 + k; }
  for (const k of [O_KEY, O_KEY + 3, O_KEY + 6, O_KEY + 9, O_KEY + 12, O_GOAL, O_POSEUP]) obsSign[k] = -1;
  const actMirror = new Int32Array(ACT), actSign = new Float32Array(ACT).fill(1);
  if (directMuscle) {
    for (let g = 0; g < NG; g++) actMirror[g] = model.groupMirror[g];
  } else {
    for (let j = 0; j < NJ; j++) { actMirror[j] = model.jointMirror[j]; actSign[j] = model.jointMirrorSign[j]; }
    actMirror[ACT_STIFF] = ACT_STIFF;
  }
  // Action 0 means the standing posture; +1 and -1 reach the ends of the joint's range.
  const ref = Float32Array.from(model.anatomicalPose), lo = Float32Array.from(model.joints, (j) => j.min), hi = Float32Array.from(model.joints, (j) => j.max);
  for (let j = 0; j < NJ; j++) ref[j] = Math.max(lo[j], Math.min(hi[j], ref[j]));
  const P_MEAN = 0, P_INVSTD = OBS, P_W1 = 2 * OBS, P_B1 = P_W1 + OBS * H1, P_W2 = P_B1 + H1, P_B2 = P_W2 + H1 * H2, P_W3 = P_B2 + H2, P_B3 = P_W3 + H2 * ACT;
  const WEIGHTS = P_B3 + ACT;
  // Finger and thumb joints are not yet steered (they ride on passive tissue) and their light segments rattle
  // differently on every solver, so their angles and rates are kept out of the observation until the hands are.
  const jointSeen = Float32Array.from(model.joints, (j) => (/^(index|middle|ring|pinky|thumb)_/.test(j.name) ? 0 : 1));
  const seg = (n) => model.segBody[model.json.segments.findIndex((s) => s.name === n)];
  const key = { footL: seg('foot_l'), footR: seg('foot_r'), handL: seg('hand_l'), handR: seg('hand_r'), head: seg('head') };
  return { directMuscle, jointSeen, OBS, ACT, ACT_STIFF, actSign, ref, lo, hi, H1, H2, NJ, NG, O_Q, O_QD, O_F, O_KEY, O_GOAL, O_SPEED, O_TASK, O_POSE, O_POSEUP, O_TIME, OBS_STATE: O_GOAL, obsMirror, obsSign, actMirror, P_MEAN, P_INVSTD, P_W1, P_B1, P_W2, P_B2, P_W3, P_B3, WEIGHTS, key };
}

const cl = (x, lo, hi) => (x < lo ? lo : (x > hi ? hi : x));

/** Observation from a js/human-body-sim.js state. cmd: { task, goalX, goalZ (or null), speed, pose: { q, up, stepsLeft, vel (goal pelvis velocity, its own frame) } (task POSE) }. */
export function packHumanObservation(spec, st, cmd, out = new Float32Array(spec.OBS)) {
  const R = st.R_w, P = st.p_w, W = st.model.weight;
  out[0] = cl(st.pos[1] - 0.5, -1, 1);
  out[1] = R[3]; out[2] = R[4]; out[3] = R[5];
  for (let k = 0; k < 3; k++) { out[4 + k] = cl(st.v0[3 + k] / 3, -2.5, 2.5); out[7 + k] = cl(st.v0[k] / 4, -2.5, 2.5); }
  for (let j = 0; j < spec.NJ; j++) { out[spec.O_Q + j] = spec.jointSeen[j] * cl(st.q[j], -3, 3); out[spec.O_QD + j] = spec.jointSeen[j] * cl(st.qd[j] / 12, -2.5, 2.5); }
  const F = spec.O_F;
  out[F] = cl(st.footForceL / W, 0, 2.5); out[F + 1] = cl(st.footForceR / W, 0, 2.5); out[F + 2] = cl(st.palmForceL / W, 0, 2.5); out[F + 3] = cl(st.palmForceR / W, 0, 2.5);
  out[F + 4] = cl(st.handBackForce / W, 0, 2.5); out[F + 5] = cl(st.otherForce / W, 0, 2.5);
  const k0 = spec.O_KEY, bodies = [spec.key.footL, spec.key.footR, spec.key.handL, spec.key.handR, spec.key.head];
  for (let i = 0; i < 5; i++) {
    const b = bodies[i] * 3, dx = P[b] - st.pos[0], dy = P[b + 1] - st.pos[1], dz = P[b + 2] - st.pos[2];
    out[k0 + i * 3] = cl(R[0] * dx + R[3] * dy + R[6] * dz, -1.5, 1.5); out[k0 + i * 3 + 1] = cl(R[1] * dx + R[4] * dy + R[7] * dz, -1.5, 1.5); out[k0 + i * 3 + 2] = cl(R[2] * dx + R[5] * dy + R[8] * dz, -1.5, 1.5);
  }
  const g = spec.O_GOAL;
  out[g] = 0; out[g + 1] = 0; out[g + 2] = 0;
  if (cmd.goalX != null) {
    const gx = cmd.goalX - st.pos[0], gz = cmd.goalZ - st.pos[2], d = Math.hypot(gx, gz);
    if (d > 1e-4) { const sc = Math.min(1, d) / d; out[g] = (R[0] * gx + R[6] * gz) * sc; out[g + 1] = (R[1] * gx + R[7] * gz) * sc; out[g + 2] = (R[2] * gx + R[8] * gz) * sc; }
  }
  // One-foot task: which foot is to be off the ground (+1 left, -1 right, 0 both down), in the first goal slot.
  if (cmd.lift != null) out[g] = cmd.lift;
  out[spec.O_SPEED] = cl(cmd.speed ?? 0, 0, 8);
  for (let k = 0; k < HUMAN_NUM_TASKS; k++) out[spec.O_TASK + k] = cmd.task === k ? 1 : 0;
  for (let k = spec.O_POSE; k < spec.OBS; k++) out[k] = 0;
  if (cmd.pose) {
    for (let j = 0; j < spec.NJ; j++) out[spec.O_POSE + j] = spec.jointSeen[j] * cl(cmd.pose.q[j] - st.q[j], -3, 3);
    for (let k = 0; k < 3; k++) out[spec.O_POSEUP + k] = cmd.pose.up[k];
    out[spec.O_TIME] = cl(cmd.pose.stepsLeft / 100, 0, 3);
    if (cmd.pose.vel) for (let k = 0; k < 3; k++) out[spec.O_GOAL + k] = cl(cmd.pose.vel[k] / 3, -1.5, 1.5);
  }
  return out;
}

/** Filtered action in [-1, 1] to the joint's target angle: around the standing posture, or around the goal pose in the pose task. */
/** Hip and knee flexion of the lifted leg in the end pose the one-foot task shows (rad). */
export const HUMAN_LIFT_POSE = Object.freeze({ thigh: 0.6, calf: 1.0 });
export function humanJointTarget(spec, j, a, goal = null) { const ref = goal ? cl(goal[j], spec.lo[j], spec.hi[j]) : spec.ref[j]; return ref + (a >= 0 ? a * (spec.hi[j] - ref) : a * (ref - spec.lo[j])); }
/** Filtered stiffness action to the scale on the teacher's joint springs (pose-teacher mode only). */
export function humanStiffness(a) { return cl(1 + 0.75 * a, 0.25, 1.75); }
/** Direct-muscle mode: map filtered action in [-1, 1] smoothly to muscle excitation in [0.01, 1.0].
 *  Squared curve gives full precision in the 0.01..0.25 postural/gait tone band while still reaching 1.0 cleanly. */
export function humanMuscleExcitation(fa) { const u = cl(0.5 * (fa + 1), 0, 1); return cl(0.01 + 0.99 * u * u, 0.01, 1); }
/** Exact inverse of humanMuscleExcitation for behavioral-cloning distillation from teacher muscle excitations. */
export function humanMuscleInverse(e) { return cl(2 * Math.sqrt(cl((e - 0.01) / 0.99, 0, 1)) - 1, -0.995, 0.995); }

/** Mean action for a raw observation: exactly symmetric average of the network on the observation and its mirror. */
export function evaluateHumanPolicy(spec, obs, w, out, scratch = null) {
  const s = scratch ?? (evaluateHumanPolicy.s?.a.length === spec.ACT ? evaluateHumanPolicy.s : (evaluateHumanPolicy.s = { n: new Float32Array(spec.OBS), m: new Float32Array(spec.OBS), h1: new Float32Array(spec.H1), h2: new Float32Array(spec.H2), a: new Float32Array(spec.ACT), b: new Float32Array(spec.ACT) }));
  for (let i = 0; i < spec.OBS; i++) s.n[i] = cl((obs[i] - w[spec.P_MEAN + i]) * w[spec.P_INVSTD + i], -5, 5);
  for (let i = 0; i < spec.OBS; i++) s.m[i] = s.n[spec.obsMirror[i]] * spec.obsSign[i];
  const fwd = (x, o) => {
    for (let j = 0; j < spec.H1; j++) { let v = w[spec.P_B1 + j]; const r = spec.P_W1 + j * spec.OBS; for (let i = 0; i < spec.OBS; i++) v += w[r + i] * x[i]; s.h1[j] = Math.tanh(v); }
    for (let j = 0; j < spec.H2; j++) { let v = w[spec.P_B2 + j]; const r = spec.P_W2 + j * spec.H1; for (let i = 0; i < spec.H1; i++) v += w[r + i] * s.h1[i]; s.h2[j] = Math.tanh(v); }
    for (let k = 0; k < spec.ACT; k++) { let v = w[spec.P_B3 + k]; const r = spec.P_W3 + k * spec.H2; for (let j = 0; j < spec.H2; j++) v += w[r + j] * s.h2[j]; o[k] = Math.tanh(v); }
  };
  fwd(s.n, s.a); fwd(s.m, s.b);
  for (let k = 0; k < spec.ACT; k++) out[k] = 0.5 * (s.a[k] + spec.actSign[k] * s.b[spec.actMirror[k]]);
  return out;
}
