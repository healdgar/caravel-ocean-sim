// Task definitions for the developmental motor curriculum (scripts/train-biped-develop.mjs):
// how each episode starts, what is rewarded, and what counts as success. All of it reads a body state
// with the field names of js/biped-torque-sim.js, so the same code serves any solver that fills those fields.
import {
  BIPED_J as J, BIPED_BODY as B, BIPED_NUM_JOINTS, BIPED_JOINT_SPECS as SPECS, BIPED_CONTROL_DT,
  resetBipedTorqueState, stepBipedTorqueControl,
} from '../js/biped-torque-sim.js';
import { DEV_TASK as T, DEV_ACT_DIM, DEV_ACT_BRACE } from '../js/biped-develop-policy.js';

const clamp = (x, lo, hi) => (x < lo ? lo : (x > hi ? hi : x));
const G = 9.80665;
const LEG_JOINTS = [J.HIP_L_PITCH, J.HIP_L_ROLL, J.HIP_L_YAW, J.KNEE_L, J.ANKLE_L_PITCH, J.ANKLE_L_ROLL, J.TOE_L_PITCH,
  J.HIP_R_PITCH, J.HIP_R_ROLL, J.HIP_R_YAW, J.KNEE_R, J.ANKLE_R_PITCH, J.ANKLE_R_ROLL, J.TOE_R_PITCH];

// Quiet-standing reference: joint defaults, with the arm hang measured from the owner's spatial clip.
const STAND_Q = (() => {
  const q = new Float32Array(BIPED_NUM_JOINTS);
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) q[j] = SPECS[j].def;
  q[J.ELBOW_L] = q[J.ELBOW_R] = 0.46;
  q[J.SHOULDER_L_ROLL] = q[J.SHOULDER_R_ROLL] = 0.27;
  return q;
})();

export const DEV_EPISODE_STEPS = [300, 300, 300, 400, 400, 400, 500];
export const DEV_SETTLE_STEPS = 14;

function poseQ(mods) {
  const q = new Float64Array(BIPED_NUM_JOINTS);
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) q[j] = SPECS[j].def;
  for (const k in mods) q[J[k]] = mods[k];
  return q;
}
// Set the same value on the left and right joint of a pair, e.g. both('SHOULDER', 'PITCH', 1.4).
function both(q, a, b, v) {
  q[J[b ? `${a}_L_${b}` : `${a}_L`]] = v;
  q[J[b ? `${a}_R_${b}` : `${a}_R`]] = v;
}

function qProne(rng) {
  const q = poseQ({});
  both(q, 'SHOULDER', 'PITCH', 2.3 + (rng.rand() - 0.5) * 0.7);
  both(q, 'SHOULDER', 'ROLL', 0.35 + rng.rand() * 0.3);
  both(q, 'ELBOW', '', 0.5 + rng.rand() * 0.6);
  both(q, 'WRIST', 'PITCH', -0.4);
  both(q, 'KNEE', '', 0.05 + rng.rand() * 0.15);
  const a = (rng.rand() - 0.5) * 0.6; // one arm reaching further than the other
  q[J.SHOULDER_L_PITCH] += a; q[J.SHOULDER_R_PITCH] -= a;
  return q;
}
function qQuadruped(rng) {
  const q = poseQ({});
  const j = () => (rng.rand() - 0.5) * 0.16;
  both(q, 'HIP', 'PITCH', 1.45 + j());
  both(q, 'KNEE', '', 1.55 + j());
  both(q, 'ANKLE', 'PITCH', -0.6);
  both(q, 'SHOULDER', 'PITCH', 1.45 + j());
  both(q, 'ELBOW', '', 0.12);
  both(q, 'WRIST', 'PITCH', -1.2);
  const d = (rng.rand() - 0.5) * 0.5; // mid-stride: one hand and the opposite knee ahead
  q[J.SHOULDER_L_PITCH] += d; q[J.SHOULDER_R_PITCH] -= d; q[J.HIP_L_PITCH] -= d; q[J.HIP_R_PITCH] += d;
  return q;
}
function qPlank(rng) {
  const q = poseQ({});
  const j = () => (rng.rand() - 0.5) * 0.10;
  both(q, 'HIP', 'PITCH', 0.02 + j());
  both(q, 'KNEE', '', 0.04);
  both(q, 'ANKLE', 'PITCH', 0.45);
  both(q, 'TOE', 'PITCH', 0.8);
  both(q, 'SHOULDER', 'PITCH', 1.35 + j());
  both(q, 'ELBOW', '', 0.10);
  both(q, 'WRIST', 'PITCH', -1.2);
  return q;
}
function qCrouch(depth) { // depth 0 = stand, 1 = deep squat
  const q = poseQ({});
  const kn = 0.16 + depth * 1.95;
  both(q, 'KNEE', '', kn);
  both(q, 'HIP', 'PITCH', 0.08 + depth * 1.75);
  both(q, 'ANKLE', 'PITCH', 0.10 + depth * 0.50);
  q[J.LUMBAR_PITCH] = 0.02 + depth * 0.25;
  both(q, 'SHOULDER', 'PITCH', 0.04 + depth * 0.9);
  return q;
}

const _hold = new Float64Array(BIPED_NUM_JOINTS);
const SETTLE_ENV = { coreBrace: 0.5 };
let settleOn = true;
/** The GPU gym places bodies without the CPU settling steps (the body just drops the last centimetres). */
export function devSetSettle(on) { settleOn = on; }
function placeAndSettle(st, q, pitch, y, rng, roll = 0, steps = DEV_SETTLE_STEPS) {
  resetBipedTorqueState(st, { x: 0, y, z: 0, yaw: (rng.rand() - 0.5) * 6.28, pitch, roll, qInit: q });
  _hold.set(q);
  if (!settleOn) steps = 0;
  for (let k = 0; k < steps; k++) stepBipedTorqueControl(st, _hold, SETTLE_ENV, BIPED_CONTROL_DT);
  st.time = 0; st.fallen = false; st.fallTime = 0; st.energyUsedJ = 0;
}

// Horizontal direction the body would travel "forward" in: toward the head when lying or on all fours,
// along the chest normal when upright.
export function devForwardDir(st, out) {
  const R = st.R_w;
  const up = R[4];
  let fx, fz;
  if (up > 0.6) { fx = R[2]; fz = R[8]; } else { fx = R[1]; fz = R[7]; }
  const n = Math.hypot(fx, fz) || 1;
  out[0] = fx / n; out[1] = fz / n;
  return out;
}
const _fd = [0, 1];

/**
 * Start one episode of `task`. `level` in [0, 1] is that task's difficulty, raised by the trainer as it succeeds.
 * Returns the episode record the reward and environment functions use.
 */
export function devStartEpisode(st, rng, task, level) {
  const m = st.model;
  const ep = {
    task, level, step: 0, maxSteps: DEV_EPISODE_STEPS[task],
    goalX: null, goalZ: null, speed: 0, startDist: 0,
    pushT: 0, pushNext: 9999, pushF: [0, 0, 0], pushMax: 0,
    railY: 0, railZ: 0, railX: 0, railNx: 0, railNz: 1, hasRail: false,
    metric: 0, metricN: 0, stoodSteps: 0, stoodAt: -1, success: 0, progress: 0,
    airL: 0, airR: 0,
  };
  const setGoal = (dist, spread) => {
    devForwardDir(st, _fd);
    const a = (rng.rand() - 0.5) * 2 * spread;
    const c = Math.cos(a), s = Math.sin(a);
    const dx = _fd[0] * c - _fd[1] * s, dz = _fd[0] * s + _fd[1] * c;
    ep.goalX = st.pos[0] + dx * dist; ep.goalZ = st.pos[2] + dz * dist;
    ep.startDist = dist;
  };
  if (task === T.DRAG) {
    placeAndSettle(st, qProne(rng), 1.48 + (rng.rand() - 0.5) * 0.1, 0.20, rng, (rng.rand() - 0.5) * 0.2);
    setGoal(5.0, 0.15 + 1.2 * level);
    ep.speed = 0.3;
  } else if (task === T.CRAWL) {
    if (rng.rand() < 0.25 + 0.35 * level) placeAndSettle(st, qProne(rng), 1.48, 0.20, rng);
    else placeAndSettle(st, qQuadruped(rng), 1.40, 0.46, rng);
    setGoal(6.0, 0.15 + 1.2 * level);
    ep.speed = 0.5;
  } else if (task === T.RIGID) {
    if (rng.rand() < 0.35 * level) placeAndSettle(st, qQuadruped(rng), 1.40, 0.46, rng);
    else placeAndSettle(st, qPlank(rng), 1.15, 0.45, rng);
    ep.pushMax = 30 + 120 * level; ep.pushNext = 40 + Math.floor(rng.rand() * 60);
  } else if (task === T.STANDUP) {
    // Reverse curriculum: the start gets further from standing as the level rises.
    const tiers = Math.min(4, Math.floor(level * 5));
    const r = rng.rand();
    const tier = r < 0.55 ? tiers : Math.floor(rng.rand() * (tiers + 1));
    if (tier === 0) placeAndSettle(st, qCrouch(0.15 + rng.rand() * 0.45), 0, null, rng, 0, 2);
    else if (tier === 1) placeAndSettle(st, qCrouch(0.6 + rng.rand() * 0.4), 0.15, null, rng, 0, 2);
    else if (tier === 2) placeAndSettle(st, qQuadruped(rng), 1.40, 0.46, rng);
    else if (tier === 3) placeAndSettle(st, qProne(rng), 1.48, 0.20, rng);
    else placeAndSettle(st, poseQ({}), rng.rand() < 0.7 ? -1.48 : 1.48, 0.22, rng, (rng.rand() - 0.5) * 2.4);
  } else if (task === T.BRACED || task === T.STAND) {
    const q = qCrouch(rng.rand() * 0.12);
    if (task === T.BRACED) { both(q, 'SHOULDER', 'PITCH', 0.75); both(q, 'ELBOW', '', 0.85); }
    placeAndSettle(st, q, (rng.rand() - 0.5) * 0.08, null, rng, (rng.rand() - 0.5) * 0.06, 2);
    ep.pushMax = task === T.BRACED ? (60 + 240 * level) : (20 + 160 * level);
    ep.pushNext = 50 + Math.floor(rng.rand() * 60);
    if (task === T.BRACED) {
      // A waist-high rail across the body, a forearm's reach ahead.
      devForwardDir(st, _fd);
      ep.hasRail = true;
      ep.railNx = _fd[0]; ep.railNz = _fd[1];
      ep.railX = st.pos[0] + _fd[0] * 0.36; ep.railZ = st.pos[2] + _fd[1] * 0.36;
      ep.railY = m.standPelvisY + 0.02;
    }
  } else if (task === T.WALK) {
    placeAndSettle(st, qCrouch(rng.rand() * 0.08), 0, null, rng, 0, 2);
    setGoal(30.0, 0.2 + 1.3 * level);
    ep.speed = 0.7 + rng.rand() * (0.5 + 0.9 * level);
    ep.pushMax = 80 * level; ep.pushNext = 80 + Math.floor(rng.rand() * 80);
  }
  return ep;
}

const _obsHit = { pen: 0, nx: 0, ny: 1, nz: 0, mu: 0.9 };
const RAIL_R = 0.022;
/** Environment for one control step: pushes and, for the braced stand, the rail. */
export function devStepEnv(ep, rng, env) {
  env.externalForcePelvis = null;
  if (ep.pushMax > 0) {
    if (ep.step === ep.pushNext) {
      const a = rng.rand() * 6.283, mag = ep.pushMax * (0.4 + 0.6 * rng.rand());
      ep.pushF[0] = Math.cos(a) * mag; ep.pushF[1] = 0; ep.pushF[2] = Math.sin(a) * mag;
      ep.pushT = 10;
      ep.pushNext = ep.step + 60 + Math.floor(rng.rand() * 90);
    }
    if (ep.pushT > 0) { ep.pushT--; env.externalForcePelvis = ep.pushF; }
  }
  if (ep.hasRail) {
    if (!ep.sampleObstacle) {
      ep.sampleObstacle = (wx, wy, wz, r) => {
        // Bar axis is horizontal and perpendicular to the body's starting forward direction.
        const along = (wx - ep.railX) * ep.railNx + (wz - ep.railZ) * ep.railNz;
        const dy = wy - ep.railY;
        const d = Math.hypot(along, dy);
        const pen = r + RAIL_R - d;
        if (pen <= 0 || d < 1e-6) return null;
        _obsHit.pen = pen; _obsHit.nx = (along / d) * ep.railNx; _obsHit.ny = dy / d; _obsHit.nz = (along / d) * ep.railNz;
        return _obsHit;
      };
    }
    env.sampleObstacle = ep.sampleObstacle;
  } else env.sampleObstacle = null;
  return env;
}

function railDist(ep, p) {
  const along = (p[0] - ep.railX) * ep.railNx + (p[2] - ep.railZ) * ep.railNz;
  return Math.hypot(along, p[1] - ep.railY);
}

const _out = { r: 0, fell: false };
/**
 * Reward for the step just taken (state is post-step). `act` and `prevAct` are the filtered actions.
 * Also accumulates the episode's success measure in `ep`.
 */
export function devReward(st, ep, act, prevAct) {
  const m = st.model, R = st.R_w, task = ep.task;
  const mg = m.totalMass * G;
  const up = R[4], faceDown = -R[5];
  const pelvisH = st.pos[1];
  const thoraxH = st.p_w[B.THORAX * 3 + 1];
  const headH = st.p_w[B.HEAD * 3 + 1];
  const cv = st.comVelWorld;
  const spd = Math.hypot(cv[0], cv[2]);
  const otherF = Math.max(0, st.nonFootContactForce - st.handContactForce);

  let tauN = 0, legN = 0, qdN = 0, rate = 0, limN = 0;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    const sp = SPECS[j];
    const t = st.tau[j] / sp.maxTau; tauN += t * t;
    const v = st.qd[j] / sp.vMax; qdN += v * v;
    const half = 0.5 * (sp.max - sp.min), mid = 0.5 * (sp.max + sp.min);
    const ex = Math.abs(st.q[j] - mid) - 0.94 * half;
    if (ex > 0) limN += ex * ex;
  }
  for (const j of LEG_JOINTS) { const t = st.tau[j] / SPECS[j].maxTau; legN += t * t; }
  for (let k = 0; k < DEV_ACT_DIM; k++) { const d = act[k] - prevAct[k]; rate += d * d; }
  tauN /= BIPED_NUM_JOINTS; legN /= LEG_JOINTS.length; qdN /= BIPED_NUM_JOINTS; rate /= DEV_ACT_DIM;
  const brace = 0.5 + 0.5 * clamp(act[DEV_ACT_BRACE], -1, 1);
  let pen = 0.25 * tauN + 0.35 * rate + 6.0 * limN + 0.03 * brace + Math.min(0.3, st.selfCollisionPeakForce / 1500);

  let toward = 0, dist = 0;
  if (ep.goalX != null) {
    const gx = ep.goalX - st.pos[0], gz = ep.goalZ - st.pos[2];
    dist = Math.hypot(gx, gz) || 1e-6;
    toward = (cv[0] * gx + cv[2] * gz) / dist;
    ep.progress = ep.startDist - dist;
  }

  let r = 0, fell = false;
  if (task === T.DRAG) {
    const face = clamp(faceDown, 0, 1);
    r = 1.0 * clamp(toward / ep.speed, -0.3, 1) * face + 0.25 * face + 0.10 * (pelvisH < 0.30 ? 1 : 0)
      - 0.5 * Math.min(1, legN * 6);
    pen += 0.05 * qdN;
    ep.metric += toward; ep.metricN++;
  } else if (task === T.CRAWL) {
    // Hands and knees: trunk level and off the ground, head up, knees down, opposite hand and knee leading together.
    const face = clamp((faceDown - 0.2) / 0.5, 0, 1);
    const hT = m.thighLen + 0.03;
    const rH = clamp((pelvisH - 0.13) / (hT - 0.13), 0, 1) - clamp((pelvisH - hT - 0.08) / 0.15, 0, 1);
    const tH = clamp((thoraxH - 0.13) / (hT - 0.13), 0, 1) - clamp((thoraxH - hT - 0.12) / 0.15, 0, 1);
    const lvl = Math.exp(-(((pelvisH - thoraxH) / 0.10) ** 2));
    const kneeL = st.p_w[B.SHIN_L * 3 + 1], kneeR = st.p_w[B.SHIN_R * 3 + 1];
    const kneeLow = clamp(1 - (Math.max(kneeL, kneeR) - 0.12) / 0.15, 0, 1);
    const headUp = clamp((headH - thoraxH + 0.05) / 0.15, 0, 1);
    const posture = Math.max(0, rH) * Math.max(0, tH) * lvl * kneeLow * (0.5 + 0.5 * headUp);
    const gx = (ep.goalX - st.pos[0]) / dist, gz = (ep.goalZ - st.pos[2]) / dist;
    const dH = (st.handPosL[0] - st.handPosR[0]) * gx + (st.handPosL[2] - st.handPosR[2]) * gz;
    const dK = (st.p_w[B.SHIN_L * 3] - st.p_w[B.SHIN_R * 3]) * gx + (st.p_w[B.SHIN_L * 3 + 2] - st.p_w[B.SHIN_R * 3 + 2]) * gz;
    const diag = clamp(-dH * dK / 0.02, 0, 1);
    const elbH = Math.min(st.p_w[B.ELBOW_L * 3 + 1], st.p_w[B.ELBOW_R * 3 + 1]);
    r = 1.0 * clamp(toward / ep.speed, -0.3, 1) * posture * face + 0.40 * posture * face + 0.10 * face
      + 0.15 * diag * posture * face + 0.05 * clamp((elbH - 0.08) / 0.15, 0, 1);
    pen += 0.05 * qdN;
    ep.metric += toward * (pelvisH > 0.28 && thoraxH > 0.28 && kneeLow > 0.5 && headH > thoraxH - 0.05 ? 1 : 0); ep.metricN++;
  } else if (task === T.RIGID) {
    const sx = 0.5 * (st.p_w[B.UPPERARM_L * 3] + st.p_w[B.UPPERARM_R * 3]);
    const sy = 0.5 * (st.p_w[B.UPPERARM_L * 3 + 1] + st.p_w[B.UPPERARM_R * 3 + 1]);
    const sz = 0.5 * (st.p_w[B.UPPERARM_L * 3 + 2] + st.p_w[B.UPPERARM_R * 3 + 2]);
    const fx = 0.5 * (st.footPosL[0] + st.footPosR[0]), fy = 0.5 * (st.footPosL[1] + st.footPosR[1]), fz = 0.5 * (st.footPosL[2] + st.footPosR[2]);
    const ax = st.pos[0] - sx, ay = st.pos[1] - sy, az = st.pos[2] - sz;
    const bx = fx - st.pos[0], by = fy - st.pos[1], bz = fz - st.pos[2];
    const c = (ax * bx + ay * by + az * bz) / ((Math.hypot(ax, ay, az) * Math.hypot(bx, by, bz)) || 1);
    const straight = clamp((c - 0.75) / 0.23, 0, 1);
    const face = clamp((faceDown - 0.3) / 0.4, 0, 1);
    const hP = clamp((pelvisH - 0.13) / 0.17, 0, 1);
    const clean = Math.exp(-otherF / (0.08 * mg));
    const palms = (st.palmContactL ? 0.5 : 0) + (st.palmContactR ? 0.5 : 0);
    const feet = (st.footContactL ? 0.5 : 0) + (st.footContactR ? 0.5 : 0);
    const still = Math.exp(-4 * (spd * spd + cv[1] * cv[1]));
    r = face * (0.55 * straight * hP * clean + 0.20 * hP * clean + 0.15 * palms * feet + 0.20 * still * straight * hP);
    pen += 0.08 * qdN;
    const ok = straight > 0.8 && hP > 0.8 && otherF < 0.05 * mg && faceDown > 0.5;
    ep.metric += ok ? 1 : 0; ep.metricN++;
  } else if (task === T.STANDUP) {
    const hh = clamp((headH - 0.15) / (m.standPelvisY + 0.50 - 0.15), 0, 1);
    const ph = clamp((pelvisH - 0.10) / (m.standPelvisY * 0.97 - 0.10), 0, 1);
    const upr = clamp(up, 0, 1);
    const feet = (st.footContactL ? 0.5 : 0) + (st.footContactR ? 0.5 : 0);
    const isUp = ph > 0.9 && upr > 0.9;
    r = 0.35 * hh + 0.30 * ph + 0.20 * upr * ph + 0.15 * feet * ph
      + (isUp ? 0.5 * Math.exp(-3 * spd * spd) * Math.exp(-otherF / (0.05 * mg)) : 0);
    pen += 0.20 * qdN;
    if (isUp && spd < 0.35) { ep.stoodSteps++; if (ep.stoodSteps === 25 && ep.stoodAt < 0) ep.stoodAt = ep.step; }
    else ep.stoodSteps = 0;
  } else if (task === T.STAND || task === T.BRACED) {
    fell = pelvisH < 0.55 || up < 0.5;
    let msd = 0;
    const braced = task === T.BRACED;
    for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
      if (braced && j >= J.CLAVICLE_L_ELEV) continue;
      const d = st.q[j] - STAND_Q[j]; msd += d * d;
    }
    const upr = clamp(up, 0, 1);
    const hT = Math.exp(-(((pelvisH - (m.standPelvisY - 0.012)) / 0.06) ** 2));
    const feet = (st.footContactL ? 0.5 : 0) + (st.footContactR ? 0.5 : 0);
    r = 0.30 * upr * upr + 0.25 * hT + 0.20 * Math.exp(-4 * spd * spd) + 0.20 * Math.exp(-1.5 * msd) + 0.10 * feet
      - Math.min(0.3, otherF / mg);
    if (braced) {
      const dL = railDist(ep, st.handPosL), dR = railDist(ep, st.handPosR);
      r += 0.15 * (Math.exp(-((dL / 0.15) ** 2)) + Math.exp(-((dR / 0.15) ** 2)));
    }
    pen += 0.05 * qdN;
    ep.metric += 1; ep.metricN++;
  } else if (task === T.WALK) {
    fell = pelvisH < 0.55 || up < 0.5;
    const upr = clamp(up, 0, 1);
    const gx = (ep.goalX - st.pos[0]) / dist, gz = (ep.goalZ - st.pos[2]) / dist;
    const fn = Math.hypot(R[2], R[8]) || 1;
    const facing = (R[2] * gx + R[8] * gz) / fn;
    const lat = cv[0] * gz - cv[2] * gx;
    const hT = Math.exp(-(((pelvisH - (m.standPelvisY - 0.03)) / 0.08) ** 2));
    // One clean swing per step: reward the time a foot spent in the air when it lands, and penalise flight and scuffs.
    let stepR = 0;
    const cL = st.footContactL, cR = st.footContactR;
    if (cL) { if (ep.airL > 0) stepR += clamp(ep.airL * BIPED_CONTROL_DT - 0.20, -0.2, 0.30) * 4; ep.airL = 0; } else ep.airL++;
    if (cR) { if (ep.airR > 0) stepR += clamp(ep.airR * BIPED_CONTROL_DT - 0.20, -0.2, 0.30) * 4; ep.airR = 0; } else ep.airR++;
    r = 0.9 * Math.exp(-(((toward - ep.speed) / 0.35) ** 2)) + 0.25 * clamp(facing, -1, 1) + 0.25 * upr * upr + 0.15 * hT
      + stepR - 0.4 * Math.min(1, lat * lat) - (!cL && !cR ? 0.15 : 0) - Math.min(0.3, otherF / mg);
    pen += 0.03 * qdN;
    ep.metric += toward / ep.speed; ep.metricN++;
  }
  ep.step++;
  _out.r = r - pen - (fell ? 5 : 0);
  _out.fell = fell;
  return _out;
}

/** Called when the episode ends; returns { success, metric } for curriculum and reports. */
export function devEpisodeResult(st, ep, fell) {
  const task = ep.task;
  const mean = ep.metricN > 0 ? ep.metric / ep.metricN : 0;
  if (task === T.DRAG) return { success: mean >= 0.12 ? 1 : 0, metric: mean };
  if (task === T.CRAWL) return { success: mean >= 0.20 ? 1 : 0, metric: mean };
  if (task === T.RIGID) return { success: mean >= 0.70 ? 1 : 0, metric: mean };
  if (task === T.STANDUP) return { success: ep.stoodAt >= 0 && ep.stoodSteps >= 25 ? 1 : 0, metric: ep.stoodAt >= 0 ? ep.stoodAt * BIPED_CONTROL_DT : 9 };
  if (task === T.WALK) return { success: !fell && mean >= 0.7 ? 1 : 0, metric: mean };
  return { success: fell ? 0 : 1, metric: ep.step * BIPED_CONTROL_DT };
}
