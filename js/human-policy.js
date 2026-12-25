// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Motor policy for the musculoskeletal human body (js/human-body.js). One network for every motor milestone, chosen
// by a task one-hot. It sees the body in the pelvis frame (valid in any posture) and outputs a target pose and a
// stiffness, which the pose teacher realises with muscles. Exactly left/right symmetric by construction.
import { HUMAN_MORPH_OBS_DIM, MB_H } from './human-body-morph.js';

export const HUMAN_TASK = Object.freeze({ DRAG: 0, CRAWL: 1, RISE: 2, STANDUP: 3, ONEFOOT: 4, STAND: 5, WALK: 6, POSE: 7 });
export const HUMAN_TASK_NAMES = Object.freeze(['drag', 'crawl', 'rise', 'standup', 'onefoot', 'stand', 'walk', 'pose']);
export const HUMAN_NUM_TASKS = 8;
export const HUMAN_H1 = 256, HUMAN_H2 = 256;
export const HUMAN_MORPH_DIM = HUMAN_MORPH_OBS_DIM;
// 24-float Biological Sensory Bus (all bounded in [-1, 1], exact L<->R mirror symmetry):
//   0..2  headUp_head   (vestibular inner-ear gravity vector in head frame)
//   3..5  headAngVel    (semicircular canal angular velocity in head frame / 4)
//   6..8  gazeDir_head  (sight: unit direction to visual focus/intent target in head frame; [0,0,1] = looking right at it)
//   9     gazeProx      (sight: proximity salience exp(-dist/6) of visual focus target)
//   10    visHazard     (sight: looming hazard / obstacle / incoming blade salience [0..1])
//   11..13 soundDir_head (hearing: binaural direction to dominant sound source in head frame)
//   14    soundLevel    (hearing: dominant sound loudness / startle salience [0..1])
//   15    touchBody     (touch: torso/head/non-foot cutaneous contact pressure)
//   16..17 touchHandL/R (touch: bilateral palm tactile contact pressure)
//   18..19 slipFootL/R  (touch: bilateral underfoot tangential slip velocity on wet/tilted surfaces)
//   20    deckVib       (vibration: hull/wave/cannon underfoot structural vibration [0..1])
//   21    tempSkin      (thermoreception: [-1 freezing water/spray .. 0 neutral .. +1 sun/fire heat])
//   22    painLevel     (nociception: acute impact / nerve injury pain [0..1])
//   23    painSide      (nociception: signed lateral locus [-1 right .. +1 left])
export const HUMAN_SENSE_DIM = 24;
export const HUMAN_SENSE = Object.freeze({
  HEAD_UP: 0, HEAD_W: 3, GAZE_DIR: 6, GAZE_PROX: 9, VIS_HAZARD: 10,
  SOUND_DIR: 11, SOUND_LVL: 14, TOUCH_BODY: 15, TOUCH_HAND_L: 16, TOUCH_HAND_R: 17,
  SLIP_FOOT_L: 18, SLIP_FOOT_R: 19, DECK_VIB: 20, TEMP_SKIN: 21, PAIN_LVL: 22, PAIN_SIDE: 23,
});

/** Dimensions, offsets and mirror maps of the policy for a given body.
 *  When directMuscle is true, the policy outputs all NG (299) raw muscle excitations directly (C_MODE = 0:
 *  zero pose-teacher PD springs, zero artificial dampers, zero global stiffness knob). */
export function humanPolicySpec(model, { directMuscle = false, withSensors = true, withMorph = true } = {}) {
  const NJ = model.layout.NJ, NG = model.layout.NG;
  const O_Q = 10, O_QD = O_Q + NJ, O_F = O_QD + NJ, O_KEY = O_F + 6, O_GOAL = O_KEY + 15, O_SPEED = O_GOAL + 3, O_TASK = O_SPEED + 1;
  // Goal pose (task POSE: get from a start pose to an end pose taken from human motion): per joint, goal angle minus
  // present angle; where up points in the goal pelvis's frame; time left. All zero in the other tasks.
  const O_POSE = O_TASK + HUMAN_NUM_TASKS, O_POSEUP = O_POSE + NJ, O_TIME = O_POSEUP + 3;
  const O_SENSE = O_TIME + 1;
  const SENSE_DIM = withSensors ? HUMAN_SENSE_DIM : 0;
  const O_MORPH = O_SENSE + SENSE_DIM;
  const MORPH_DIM = withMorph ? HUMAN_MORPH_DIM : 0;
  const OBS = O_MORPH + MORPH_DIM, ACT = directMuscle ? NG : NJ + 1, ACT_STIFF = directMuscle ? -1 : NJ, H1 = HUMAN_H1, H2 = HUMAN_H2;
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
  if (SENSE_DIM > 0) {
    // Polar head-frame X flips (-1); axial head angular velocity wy/wz flip (-1); L<->R cutaneous/slip swap; painSide flips (-1).
    obsSign[O_SENSE + 0] = -1;
    obsSign[O_SENSE + 4] = -1; obsSign[O_SENSE + 5] = -1;
    obsSign[O_SENSE + 6] = -1;
    obsSign[O_SENSE + 11] = -1;
    obsMirror[O_SENSE + 16] = O_SENSE + 17; obsMirror[O_SENSE + 17] = O_SENSE + 16;
    obsMirror[O_SENSE + 18] = O_SENSE + 19; obsMirror[O_SENSE + 19] = O_SENSE + 18;
    obsSign[O_SENSE + 23] = -1;
  }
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
  return { directMuscle, withSensors, withMorph, jointSeen, OBS, ACT, ACT_STIFF, actSign, ref, lo, hi, H1, H2, NJ, NG, O_Q, O_QD, O_F, O_KEY, O_GOAL, O_SPEED, O_TASK, O_POSE, O_POSEUP, O_TIME, O_SENSE, SENSE_DIM, O_MORPH, MORPH_DIM, OBS_STATE: O_GOAL, obsMirror, obsSign, actMirror, P_MEAN, P_INVSTD, P_W1, P_B1, P_W2, P_B2, P_W3, P_B3, WEIGHTS, key };
}

/** Zero-pads an older policy weight vector (e.g. 364 obs pre-sensor) to a wider OBS spec (388 obs) with exact bit-identical outputs. */
export function expandHumanPolicyObs(wOld, oldSpec, newSpec) {
  if (wOld.length === newSpec.WEIGHTS) return wOld;
  if (wOld.length !== oldSpec.WEIGHTS || oldSpec.ACT !== newSpec.ACT || oldSpec.H1 !== newSpec.H1 || oldSpec.H2 !== newSpec.H2 || oldSpec.OBS > newSpec.OBS) {
    throw new Error(`Cannot expand weights (${wOld.length} floats) from OBS=${oldSpec.OBS} to OBS=${newSpec.OBS}`);
  }
  const out = new Float32Array(newSpec.WEIGHTS);
  out.set(wOld.subarray(oldSpec.P_MEAN, oldSpec.P_MEAN + oldSpec.OBS), newSpec.P_MEAN);
  out.fill(1, newSpec.P_INVSTD, newSpec.P_INVSTD + newSpec.OBS);
  out.set(wOld.subarray(oldSpec.P_INVSTD, oldSpec.P_INVSTD + oldSpec.OBS), newSpec.P_INVSTD);
  for (let j = 0; j < newSpec.H1; j++) {
    out.set(wOld.subarray(oldSpec.P_W1 + j * oldSpec.OBS, oldSpec.P_W1 + (j + 1) * oldSpec.OBS), newSpec.P_W1 + j * newSpec.OBS);
  }
  out.set(wOld.subarray(oldSpec.P_B1), newSpec.P_B1);
  return out;
}

const cl = (x, lo, hi) => (x < lo ? lo : (x > hi ? hi : x));

/** Observation from a js/human-body-sim.js state. cmd: { task, goalX, goalZ (or null), speed, pose: { q, up, stepsLeft, vel (goal pelvis velocity, its own frame) } (task POSE) }. */
export function packHumanObservation(spec, st, cmd, out = new Float32Array(spec.OBS)) {
  const R = st.R_w, P = st.p_w, mb = st.mb, B = st.mbLayout;
  const W = mb ? mb[B.MB_HEAD + MB_H.WEIGHT] : st.model.weight;
  const stature = mb ? Math.max(0.35, mb[B.MB_HEAD + MB_H.STATURE]) : 1.0;
  const invSt = 1 / stature;
  const mRatio = mb ? mb[B.MB_HEAD + MB_H.MASS_RATIO] : 1.0;
  out[0] = cl(st.pos[1] * invSt - 0.5, -1, 1);
  out[1] = R[3]; out[2] = R[4]; out[3] = R[5];
  for (let k = 0; k < 3; k++) { out[4 + k] = cl(st.v0[3 + k] / 3, -2.5, 2.5); out[7 + k] = cl(st.v0[k] / 4, -2.5, 2.5); }
  for (let j = 0; j < spec.NJ; j++) { out[spec.O_Q + j] = spec.jointSeen[j] * cl(st.q[j], -3, 3); out[spec.O_QD + j] = spec.jointSeen[j] * cl(st.qd[j] / 12, -2.5, 2.5); }
  const F = spec.O_F;
  out[F] = cl(st.footForceL / W, 0, 2.5); out[F + 1] = cl(st.footForceR / W, 0, 2.5); out[F + 2] = cl(st.palmForceL / W, 0, 2.5); out[F + 3] = cl(st.palmForceR / W, 0, 2.5);
  out[F + 4] = cl(st.handBackForce / W, 0, 2.5); out[F + 5] = cl(st.otherForce / W, 0, 2.5);
  const k0 = spec.O_KEY, bodies = [spec.key.footL, spec.key.footR, spec.key.handL, spec.key.handR, spec.key.head];
  for (let i = 0; i < 5; i++) {
    const b = bodies[i] * 3, dx = P[b] - st.pos[0], dy = P[b + 1] - st.pos[1], dz = P[b + 2] - st.pos[2];
    out[k0 + i * 3] = cl((R[0] * dx + R[3] * dy + R[6] * dz) * invSt, -1.5, 1.5); out[k0 + i * 3 + 1] = cl((R[1] * dx + R[4] * dy + R[7] * dz) * invSt, -1.5, 1.5); out[k0 + i * 3 + 2] = cl((R[2] * dx + R[5] * dy + R[8] * dz) * invSt, -1.5, 1.5);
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
  if (spec.SENSE_DIM > 0) {
    const s = spec.O_SENSE, bH = spec.key.head, hr = bH * 9, hp = bH * 3;
    const h0x = R[hr], h0y = R[hr + 3], h0z = R[hr + 6];
    const h1x = R[hr + 1], h1y = R[hr + 4], h1z = R[hr + 7];
    const h2x = R[hr + 2], h2y = R[hr + 5], h2z = R[hr + 8];
    const sens = cmd.sensors || null;
    // 1. Vestibular inner ear: gravity vertical + semicircular-canal angular velocity in head frame.
    const gUp = sens?.gravUp ?? [0, 1, 0];
    out[s + 0] = cl(h0x * gUp[0] + h0y * gUp[1] + h0z * gUp[2], -1, 1);
    out[s + 1] = cl(h1x * gUp[0] + h1y * gUp[1] + h1z * gUp[2], -1, 1);
    out[s + 2] = cl(h2x * gUp[0] + h2y * gUp[1] + h2z * gUp[2], -1, 1);
    out[s + 3] = cl(st.v[bH * 6] / 4, -1, 1);
    out[s + 4] = cl(st.v[bH * 6 + 1] / 4, -1, 1);
    out[s + 5] = cl(st.v[bH * 6 + 2] / 4, -1, 1);
    // 2. Sight / visual gaze target direction in head frame ([0,0,1] = looking directly at target) + proximity + hazard.
    let gdx = R[2], gdy = 0, gdz = R[8], gDist = 10, hasGaze = false;
    if (sens?.gaze) {
      gdx = sens.gaze[0] - P[hp]; gdy = sens.gaze[1] - P[hp + 1]; gdz = sens.gaze[2] - P[hp + 2];
      gDist = Math.hypot(gdx, gdy, gdz); hasGaze = gDist > 1e-4;
    } else if (cmd.goalX != null) {
      gdx = cmd.goalX - P[hp]; gdy = 0; gdz = cmd.goalZ - P[hp + 2];
      gDist = Math.hypot(gdx, gdz); hasGaze = gDist > 1e-4;
    } else {
      const fl = Math.hypot(gdx, gdz) || 1; gdx /= fl; gdz /= fl; gDist = 10;
    }
    const gInv = hasGaze ? 1 / gDist : 1;
    const ux = gdx * gInv, uy = gdy * gInv, uz = gdz * gInv;
    out[s + 6] = cl(h0x * ux + h0y * uy + h0z * uz, -1, 1);
    out[s + 7] = cl(h1x * ux + h1y * uy + h1z * uz, -1, 1);
    out[s + 8] = cl(h2x * ux + h2y * uy + h2z * uz, -1, 1);
    out[s + 9] = hasGaze ? Math.exp(-gDist / 6) : 0;
    out[s + 10] = cl(sens?.visHazard ?? 0, 0, 1);
    // 3. Hearing / binaural sound direction in head frame + loudness salience.
    const sLvl = cl(sens?.soundLevel ?? 0, 0, 1);
    if (sLvl > 1e-4 && sens?.sound) {
      const sx = sens.sound[0] - P[hp], sy = sens.sound[1] - P[hp + 1], sz = sens.sound[2] - P[hp + 2];
      const sd = Math.hypot(sx, sy, sz) || 1;
      out[s + 11] = cl((h0x * sx + h0y * sy + h0z * sz) / sd, -1, 1);
      out[s + 12] = cl((h1x * sx + h1y * sy + h1z * sz) / sd, -1, 1);
      out[s + 13] = cl((h2x * sx + h2y * sy + h2z * sz) / sd, -1, 1);
      out[s + 14] = sLvl;
    }
    // 4. Cutaneous touch, bilateral palm contact, underfoot slip velocity, and hull/deck vibration.
    out[s + 15] = cl(st.otherForce / W, 0, 1);
    out[s + 16] = cl(st.palmForceL / (0.5 * W), 0, 1);
    out[s + 17] = cl(st.palmForceR / (0.5 * W), 0, 1);
    const bFL = spec.key.footL, bFR = spec.key.footR, fThr = 15 * mRatio;
    out[s + 18] = st.footForceL > fThr ? cl(Math.hypot(st.v[bFL * 6 + 3], st.v[bFL * 6 + 4], st.v[bFL * 6 + 5]) / 1.5, 0, 1) : 0;
    out[s + 19] = st.footForceR > fThr ? cl(Math.hypot(st.v[bFR * 6 + 3], st.v[bFR * 6 + 4], st.v[bFR * 6 + 5]) / 1.5, 0, 1) : 0;
    out[s + 20] = cl(sens?.deckVib ?? 0, 0, 1);
    // 5. Thermoreception & nociception (skin temperature, acute impact/injury pain + lateral locus).
    out[s + 21] = cl(sens?.tempSkin ?? 0, -1, 1);
    const impactPain = cl((st.otherForce / W - 0.35) / 0.85, 0, 1) + cl((st.handBackForce / W - 0.08) / 0.25, 0, 1);
    out[s + 22] = cl(Math.max(impactPain, sens?.painLevel ?? 0), 0, 1);
    out[s + 23] = cl(sens?.painSide ?? 0, -1, 1);
  }
  if (spec.MORPH_DIM > 0) {
    const om = spec.O_MORPH;
    if (mb) {
      for (let k = 0; k < spec.MORPH_DIM; k++) out[om + k] = mb[B.MB_OBS + k];
    } else {
      out[om + 13] = 1.0; // neutral canonical adult male (sexXY = +1)
    }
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
  const s = scratch ?? (evaluateHumanPolicy.s?.a.length === spec.ACT && evaluateHumanPolicy.s?.n.length === spec.OBS ? evaluateHumanPolicy.s : (evaluateHumanPolicy.s = { n: new Float32Array(spec.OBS), m: new Float32Array(spec.OBS), h1: new Float32Array(spec.H1), h2: new Float32Array(spec.H2), a: new Float32Array(spec.ACT), b: new Float32Array(spec.ACT) }));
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
