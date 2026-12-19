// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Developmental whole-body motor policy for the 47-DOF Featherstone human (js/biped-torque-sim.js).
// One network learns the motor milestones in order (drag, crawl, rigid trunk, stand up, braced stand, free stand,
// walk); a task one-hot selects the skill. Every observation is expressed in the pelvis frame, so it is valid in
// any posture (prone, on hands and knees, upright). There is no gait clock and no posture generator: the action
// is the joint target itself, plus one trunk co-contraction level.

import {
  BIPED_NUM_JOINTS,
  BIPED_BODY,
  BIPED_JOINT_SPECS,
  BIPED_JOINT_MIRROR_IDX,
  BIPED_JOINT_MIRROR_SIGN,
} from './biped-torque-sim.js';

export const DEV_TASK = Object.freeze({ DRAG: 0, CRAWL: 1, RIGID: 2, STANDUP: 3, BRACED: 4, STAND: 5, WALK: 6 });
export const DEV_TASK_NAMES = Object.freeze(['drag', 'crawl', 'rigid', 'standup', 'braced', 'stand', 'walk']);
export const DEV_NUM_TASKS = 7;

export const DEV_OBS_DIM = 123;
export const DEV_OBS_GOAL = 112;          // 112..114 goal direction (pelvis frame), 115 speed, 116..122 task one-hot
export const DEV_H1 = 192;
export const DEV_H2 = 192;
export const DEV_ACT_DIM = BIPED_NUM_JOINTS + 1; // 41 joint targets + trunk co-contraction
export const DEV_ACT_BRACE = BIPED_NUM_JOINTS;

export const DEV_OFF_MEAN = 0;
export const DEV_OFF_INVSTD = DEV_OFF_MEAN + DEV_OBS_DIM;
export const DEV_OFF_W1 = DEV_OFF_INVSTD + DEV_OBS_DIM;
export const DEV_OFF_B1 = DEV_OFF_W1 + DEV_OBS_DIM * DEV_H1;
export const DEV_OFF_W2 = DEV_OFF_B1 + DEV_H1;
export const DEV_OFF_B2 = DEV_OFF_W2 + DEV_H1 * DEV_H2;
export const DEV_OFF_W3 = DEV_OFF_B2 + DEV_H2;
export const DEV_OFF_B3 = DEV_OFF_W3 + DEV_H2 * DEV_ACT_DIM;
export const DEV_WEIGHT_FLOATS = DEV_OFF_B3 + DEV_ACT_DIM;

export const DEV_ACT_MIRROR_IDX = (() => {
  const idx = new Int32Array(DEV_ACT_DIM);
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) idx[j] = BIPED_JOINT_MIRROR_IDX[j];
  idx[DEV_ACT_BRACE] = DEV_ACT_BRACE;
  return idx;
})();
export const DEV_ACT_MIRROR_SIGN = (() => {
  const s = new Float32Array(DEV_ACT_DIM).fill(1);
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) s[j] = BIPED_JOINT_MIRROR_SIGN[j];
  return s;
})();

// Left/right mirror of the observation vector (reflection through the sagittal plane: pelvis-frame x flips).
export const DEV_OBS_MIRROR_IDX = (() => {
  const idx = new Int32Array(DEV_OBS_DIM);
  for (let i = 0; i < DEV_OBS_DIM; i++) idx[i] = i;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) { idx[10 + j] = 10 + BIPED_JOINT_MIRROR_IDX[j]; idx[51 + j] = 51 + BIPED_JOINT_MIRROR_IDX[j]; }
  idx[92] = 93; idx[93] = 92; idx[94] = 95; idx[95] = 94; idx[96] = 97; idx[97] = 96;
  for (let k = 0; k < 3; k++) { idx[99 + k] = 102 + k; idx[102 + k] = 99 + k; idx[105 + k] = 108 + k; idx[108 + k] = 105 + k; }
  return idx;
})();
export const DEV_OBS_MIRROR_SIGN = (() => {
  const s = new Float32Array(DEV_OBS_DIM).fill(1);
  s[1] = -1; s[4] = -1; s[8] = -1; s[9] = -1;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) { s[10 + j] = BIPED_JOINT_MIRROR_SIGN[j]; s[51 + j] = BIPED_JOINT_MIRROR_SIGN[j]; }
  s[99] = -1; s[102] = -1; s[105] = -1; s[108] = -1;
  s[112] = -1;
  return s;
})();

const dClamp = (x, lo, hi) => (x < lo ? lo : (x > hi ? hi : x));

/**
 * cmd: { task, groundY, goalX, goalZ (world point, or null), speed }
 * A goal is a point on the ground the body should travel to; its direction is given in the pelvis frame.
 */
export function packDevObservations(st, cmd, out = new Float32Array(DEV_OBS_DIM)) {
  const R = st.R_w;
  const groundY = cmd.groundY ?? 0;
  out[0] = dClamp((st.pos[1] - groundY) - 0.5, -1.0, 1.0);
  out[1] = R[3]; out[2] = R[4]; out[3] = R[5];               // world up in the pelvis frame
  out[4] = dClamp(st.v0[3] / 3.0, -2.5, 2.5);
  out[5] = dClamp(st.v0[4] / 3.0, -2.5, 2.5);
  out[6] = dClamp(st.v0[5] / 3.0, -2.5, 2.5);
  out[7] = dClamp(st.v0[0] / 4.0, -2.5, 2.5);
  out[8] = dClamp(st.v0[1] / 4.0, -2.5, 2.5);
  out[9] = dClamp(st.v0[2] / 4.0, -2.5, 2.5);
  const specs = BIPED_JOINT_SPECS;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    out[10 + j] = dClamp(st.q[j] - specs[j].def, -2.5, 2.5);
    out[51 + j] = dClamp(st.qd[j] / 12.0, -2.5, 2.5);
  }
  const mg = st.model.totalMass * 9.80665;
  out[92] = st.footContactL ? 1 : 0;
  out[93] = st.footContactR ? 1 : 0;
  out[94] = dClamp(st.footForceL / mg, 0, 2.5);
  out[95] = dClamp(st.footForceR / mg, 0, 2.5);
  out[96] = st.palmContactL ? 1 : 0;
  out[97] = st.palmContactR ? 1 : 0;
  out[98] = dClamp(st.nonFootContactForce / mg, 0, 2.5);
  const px = st.pos[0], py = st.pos[1], pz = st.pos[2];
  const toBody = (wx, wy, wz, o) => {
    const dx = wx - px, dy = wy - py, dz = wz - pz;
    out[o]     = dClamp(R[0] * dx + R[3] * dy + R[6] * dz, -1.5, 1.5);
    out[o + 1] = dClamp(R[1] * dx + R[4] * dy + R[7] * dz, -1.5, 1.5);
    out[o + 2] = dClamp(R[2] * dx + R[5] * dy + R[8] * dz, -1.5, 1.5);
  };
  toBody(st.footPosL[0], st.footPosL[1], st.footPosL[2], 99);
  toBody(st.footPosR[0], st.footPosR[1], st.footPosR[2], 102);
  toBody(st.handPosL[0], st.handPosL[1], st.handPosL[2], 105);
  toBody(st.handPosR[0], st.handPosR[1], st.handPosR[2], 108);
  out[111] = dClamp((st.p_w[BIPED_BODY.HEAD * 3 + 1] - groundY) - 0.8, -1.0, 1.0);
  if (cmd.goalX != null) {
    const gx = cmd.goalX - px, gz = cmd.goalZ - pz;
    const d = Math.hypot(gx, gz);
    const sc = d > 1e-4 ? Math.min(1, d) / d : 0;
    out[112] = (R[0] * gx + R[6] * gz) * sc;
    out[113] = (R[1] * gx + R[7] * gz) * sc;
    out[114] = (R[2] * gx + R[8] * gz) * sc;
  } else { out[112] = 0; out[113] = 0; out[114] = 0; }
  out[115] = dClamp(cmd.speed ?? 0, 0, 3);
  for (let k = 0; k < DEV_NUM_TASKS; k++) out[116 + k] = cmd.task === k ? 1 : 0;
  return out;
}

/** Map one (filtered) action in [-1, 1] to a joint target spanning the joint's whole anatomical range. */
export function devJointTarget(j, a) {
  const sp = BIPED_JOINT_SPECS[j];
  const q = sp.def + (a >= 0 ? a * (sp.max - sp.def) : a * (sp.def - sp.min));
  return q < sp.min - 0.10 ? sp.min - 0.10 : (q > sp.max + 0.10 ? sp.max + 0.10 : q);
}
export function devCoreBrace(a) { return dClamp(0.5 + 0.5 * a, 0, 1); }

const eH1 = new Float32Array(DEV_H1), eH2 = new Float32Array(DEV_H2);
const eN = new Float32Array(DEV_OBS_DIM), eNM = new Float32Array(DEV_OBS_DIM);
const eA = new Float32Array(DEV_ACT_DIM), eB = new Float32Array(DEV_ACT_DIM);

function devActorMlp(x, w, out) {
  for (let j = 0; j < DEV_H1; j++) {
    let s = w[DEV_OFF_B1 + j];
    const row = DEV_OFF_W1 + j * DEV_OBS_DIM;
    for (let i = 0; i < DEV_OBS_DIM; i++) s += w[row + i] * x[i];
    eH1[j] = Math.tanh(s);
  }
  for (let j = 0; j < DEV_H2; j++) {
    let s = w[DEV_OFF_B2 + j];
    const row = DEV_OFF_W2 + j * DEV_H1;
    for (let i = 0; i < DEV_H1; i++) s += w[row + i] * eH1[i];
    eH2[j] = Math.tanh(s);
  }
  for (let k = 0; k < DEV_ACT_DIM; k++) {
    let s = w[DEV_OFF_B3 + k];
    const row = DEV_OFF_W3 + k * DEV_H2;
    for (let j = 0; j < DEV_H2; j++) s += w[row + j] * eH2[j];
    out[k] = Math.tanh(s);
  }
}

/** Deterministic, exactly left/right symmetric action for a raw observation. outAct has DEV_ACT_DIM entries. */
export function evaluateDevPolicy(obs, weights, outAct) {
  for (let i = 0; i < DEV_OBS_DIM; i++) {
    const v = (obs[i] - weights[DEV_OFF_MEAN + i]) * weights[DEV_OFF_INVSTD + i];
    eN[i] = v < -5 ? -5 : (v > 5 ? 5 : v);
  }
  for (let i = 0; i < DEV_OBS_DIM; i++) eNM[i] = eN[DEV_OBS_MIRROR_IDX[i]] * DEV_OBS_MIRROR_SIGN[i];
  devActorMlp(eN, weights, eA);
  devActorMlp(eNM, weights, eB);
  for (let k = 0; k < DEV_ACT_DIM; k++) outAct[k] = 0.5 * (eA[k] + DEV_ACT_MIRROR_SIGN[k] * eB[DEV_ACT_MIRROR_IDX[k]]);
  return outAct;
}
