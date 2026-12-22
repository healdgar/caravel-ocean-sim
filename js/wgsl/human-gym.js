// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// GPU motor-learning gym for the musculoskeletal human body: policy, PPO learner, task scoring, episode restarts,
// observation packing and advantage estimation as compute passes, generated for the body and policy they are given.
// Same design as the 47-DOF gym (js/wgsl/biped-gym.js, js/wgsl/biped-gym-tasks.js), which stays as its verified
// reference. The policy's output is a target pose and a stiffness; the physics pass's pose teacher makes muscles do it.
import { HUMAN_NUM_TASKS } from '../human-policy.js';
import { humanBodyGpuLayout } from './human-body-physics.js';
import { solveHumanRisePoses } from '../human-rise-poses.js';
import { buildHumanActionPoses, EMOTE_POSE_ORDER, WORK_POSE_ORDER, SWORD_POSE_ORDER } from '../human-action-poses.js';

export const HUMAN_GYM_MODES = Object.freeze({
  default: 0, run: 1, brace: 2, emote: 3, carry: 4, haul: 5, tiller: 6, sword: 7, rise_crouch: 8,
});

export const HEP = Object.freeze({
  TASK: 0, LEVEL: 1, STEP: 2, MAXSTEPS: 3, GOALX: 4, GOALZ: 5, SPEED: 6, STARTDIST: 7, HASGOAL: 8,
  POSE0: 26, PUSHT: 9, PUSHNEXT: 10, PUSHF: 11, PUSHMAX: 14, METRIC: 15, METRICN: 16, STOODSTEPS: 17, STOODAT: 18, AIRL: 19, AIRR: 20,
  EPRET: 21, FRESH: 22, EPCOUNT: 23, PROGRESS: 24, STRIDE: 28, STAT_FIELDS: 6, STAT_STRIDE: HUMAN_NUM_TASKS * 6, REW_STRIDE: 3, BEST: 25,
});

const iArr = (a) => `array<i32, ${a.length}>(${Array.from(a).join(', ')})`;
const fArr = (a) => `array<f32, ${a.length}>(${Array.from(a, (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v))).join(', ')})`;

export function humanGymLayout(model, spec) {
  const { OBS, H1, H2, ACT } = spec, RAW = OBS + 1;
  const P_LOGSTD = spec.WEIGHTS, P_VW1 = P_LOGSTD + ACT, P_VB1 = P_VW1 + OBS * H1, P_VW2 = P_VB1 + H1, P_VB2 = P_VW2 + H1 * H2, P_VW3 = P_VB2 + H2, P_VB3 = P_VW3 + H2;
  const P_TOTAL = P_VB3 + 1, TRAIN0 = spec.P_W1, TRAIN = P_TOTAL - TRAIN0;
  const AR = 2 * H1 + 2 * H2 + ACT, R_X = 0, R_A0 = OBS, R_C = R_A0 + 2 * AR, R_GLS = R_C + 2 * H1 + 2 * H2 + 2, R_KL = R_GLS + ACT, R_CLIP = R_KL + 1, ROWS = R_CLIP + 1;
  return { OBS, H1, H2, ACT, NJ: spec.NJ, RAW, P_LOGSTD, P_VW1, P_VB1, P_VW2, P_VB2, P_VW3, P_VB3, P_TOTAL, TRAIN0, TRAIN, AR, R_X, R_A0, R_C, R_GLS, R_KL, R_CLIP, ROWS, OBS_STATE: spec.OBS_STATE };
}

export function humanGymWgsl(model, spec, { kinRefs = null, kinRefWeight = 0 } = {}) {
  const G = humanGymLayout(model, spec), L = humanBodyGpuLayout(model);
  // Episode record: the fixed fields, then the goal pose (joint angles, up in the goal pelvis's frame).
  const E = { ...HEP, GOALQ: HEP.STRIDE, GOALUP: HEP.STRIDE + spec.NJ, GOALH: HEP.STRIDE + spec.NJ + 3, H0: HEP.STRIDE + spec.NJ + 4, UP0: HEP.STRIDE + spec.NJ + 5, GOALV: HEP.STRIDE + spec.NJ + 6, PREVP: HEP.STRIDE + spec.NJ + 9, STRIDE: HEP.STRIDE + spec.NJ + 17 };   // PREVP: crawl, where hands and knees were a tick ago (x, z each)
  // Pose library record: joint angles, pelvis quaternion, joint rates, pelvis velocity (angular then linear, pelvis frame),
  // pelvis height, poses left in the clip.
  const POSE_STRIDE = 2 * spec.NJ + 13;
  const teachOn = Array.from({ length: L.NJ }, (_, j) => (model.data[L.M_TEACH + j * 3] > 0 ? 1 : 0));
  // Joints whose angles count in the pose error: those the teacher steers, less toes and ulnar/radial wrist
  // deviation (toe extensors couple with the ankle; wrist deviation is strongly asymmetric). Wrist flexion
  // IS included now that the forearm/wrist pipeline is rebuilt cleanly.
  const poseOn = teachOn.map((v, j) => (v && !/^(ball_|hand_[lr]\.deviate)/.test(model.joints[j].name) ? 1 : 0));
  const J = (n) => { const j = model.jointIndex(n); if (j == null) throw new Error(`no joint ${n}`); return j; };
  const segBody = (n) => model.segBody[model.json.segments.findIndex((s) => s.name === n)];
  const segs = model.json.segments, seg = (n) => segs.find((s) => s.name === n);
  const dist = (a, b) => Math.hypot(a.centre[0] - b.centre[0], a.centre[1] - b.centre[1], a.centre[2] - b.centre[2]);
  const thighLen = dist(seg('thigh_l'), seg('calf_l'));
  const flatBallDy = seg('ball_l').centre[1] - seg('foot_l').centre[1];
  const standY = model.standPelvisY, standHead = model.standHeadY;
  const legMask = model.joints.map((j) => (/^(thigh|calf|foot|ball)_/.test(j.name) ? 1 : 0));
  const upperMask = model.joints.map((j, idx) => (poseOn[idx] && /^(spine|neck|head|clavicle|upperarm|lowerarm|radius|hand)_/.test(j.name) ? 1 : 0));
  const armMask = model.joints.map((j, idx) => (poseOn[idx] && /^(clavicle|upperarm|lowerarm|radius|hand)_/.test(j.name) ? 1 : 0));
  const actionPack = buildHumanActionPoses(model);
  const allActionPoses = [...actionPack.emotes, ...actionPack.work, ...actionPack.sword];
  const actQFlat = new Float32Array(allActionPoses.length * L.NJ);
  const actUpFlat = new Float32Array(allActionPoses.length * 3);
  allActionPoses.forEach((p, pi) => {
    actQFlat.set(p.q, pi * L.NJ);
    actUpFlat.set(p.up, pi * 3);
  });
  const ACT_IDX_WORK = EMOTE_POSE_ORDER.length;
  const ACT_IDX_SWORD = ACT_IDX_WORK + WORK_POSE_ORDER.length;
  const quadPose = new Float32Array(L.NJ);
  for (const sd of ['l', 'r']) for (const [n, v] of [['thigh', 'flex', 1.31], ['calf', 'flex', 1.67], ['foot', 'dorsiflex', -0.6], ['upperarm', 'abduct', 0], ['upperarm', 'forward', 1.20], ['lowerarm', 'flex', 0.05], ['radius', 'pronate', -0.41], ['hand', 'flex', -1.5]].map(([a, b, c]) => [`${a}_${sd}.${b}`, c])) quadPose[J(n)] = v;
  // Optional soft manifold-projection kinematic gait prior & GPU Reference State Initialization (RSI)
  // from the game's existing Walk/Run GLB skeletons (assets/crew/human-body/kinematic-refs.json;
  // 100% GPU-evaluated during training, zero runtime pinning!).
  const KIN_JOINT_NAMES = [
    'thigh_l.flex', 'thigh_l.abduct', 'thigh_l.twist', 'calf_l.flex', 'foot_l.dorsiflex', 'ball_l.extend',
    'thigh_r.flex', 'thigh_r.abduct', 'thigh_r.twist', 'calf_r.flex', 'foot_r.dorsiflex', 'ball_r.extend',
    'upperarm_l.forward', 'upperarm_l.abduct', 'lowerarm_l.flex',
    'upperarm_r.forward', 'upperarm_r.abduct', 'lowerarm_r.flex',
    'spine_01.flex', 'spine_01.bend', 'spine_01.twist',
    'spine_03.flex', 'spine_03.bend', 'spine_03.twist',
  ];
  const KIN_JOINT_W = [
    1.3, 1.0, 1.0, 1.3, 1.2, 0.8,
    1.3, 1.0, 1.0, 1.3, 1.2, 0.8,
    1.2, 1.0, 1.1,
    1.2, 1.0, 1.1,
    0.5, 0.5, 0.7,
    0.5, 0.5, 0.7,
  ];
  const kinJoints = KIN_JOINT_NAMES.map((n) => J(n));
  const kinRefW = (kinRefs?.clips?.walk && kinRefs?.clips?.run && kinRefWeight > 0) ? Number(kinRefWeight) : 0;
  const kinPhases = kinRefW > 0 ? (kinRefs.clips.walk.phases ?? 32) : 1;
  const packKinTable = (clip, key) => {
    const out = new Float32Array(kinPhases * kinJoints.length);
    if (kinRefW <= 0 || !clip?.[key]) return out;
    for (let p = 0; p < kinPhases; p++) {
      const fr = clip[key][p % clip[key].length];
      for (let k = 0; k < kinJoints.length; k++) out[p * kinJoints.length + k] = fr[kinJoints[k]] ?? 0;
    }
    return out;
  };
  const kinWalkFlat = packKinTable(kinRefs?.clips?.walk, 'q');
  const kinRunFlat = packKinTable(kinRefs?.clips?.run, 'q');
  const kinWalkQdFlat = packKinTable(kinRefs?.clips?.walk, 'qd');
  const kinRunQdFlat = packKinTable(kinRefs?.clips?.run, 'qd');
  const kinWalkLead = Float32Array.from({ length: kinPhases }, (_, p) => (kinRefW > 0 ? (kinRefs.clips.walk.footLead?.[p] ?? 0) : 0));
  const kinRunLead = Float32Array.from({ length: kinPhases }, (_, p) => (kinRefW > 0 ? (kinRefs.clips.run.footLead?.[p] ?? 0) : 0));
  const kinWalkPitch = Float32Array.from({ length: kinPhases }, (_, p) => (kinRefW > 0 ? (kinRefs.clips.walk.pelvisPitch?.[p] ?? 0) : 0));
  const kinRunPitch = Float32Array.from({ length: kinPhases }, (_, p) => (kinRefW > 0 ? (kinRefs.clips.run.pelvisPitch?.[p] ?? 0) : 0));
  const kinJointWSum = KIN_JOINT_W.reduce((a, b) => a + b, 0);
  const rise = solveHumanRisePoses(model);
  const riseUpFlat = []; const riseH = []; const risePitchArr = [];
  for (let s = 1; s <= 4; s++) { riseUpFlat.push(...rise.stages[s].up); riseH.push(rise.stages[s].pelvisH); risePitchArr.push(rise.stages[s].pitch); }
  const teachCap = Array.from({ length: L.NJ }, (_, j) => Math.max(1e-3, Math.min(1e5, model.data[L.M_TEACH + j * 3 + 2])));
  // Muscle-volume share per group (fmax * fibre length, normalized to sum to 1): weights metabolic ATP cost by real
  // muscle mass (quads/glutes/calves vs tiny finger muscles) rather than diluting across 104 joints.
  const groupVol = new Float32Array(L.NG);
  let volSum = 0;
  for (let m = 0; m < L.NM; m++) {
    const src = model.json.muscles[model.lines[m].source];
    if (src.ligament) continue;
    const g = model.lines[m].group, v = src.fmax * src.fibre;
    groupVol[g] += v; volSum += v;
  }
  for (let g = 0; g < L.NG; g++) groupVol[g] /= Math.max(volSum, 1e-6);

  const COMMON = /* wgsl */`
const OBS: i32 = ${G.OBS}; const H1: i32 = ${G.H1}; const H2: i32 = ${G.H2}; const ACT: i32 = ${G.ACT}; const NJ: i32 = ${G.NJ}; const RAW: i32 = ${G.RAW};
const P_MEAN: i32 = ${spec.P_MEAN}; const P_INVSTD: i32 = ${spec.P_INVSTD};
const P_W1: i32 = ${spec.P_W1}; const P_B1: i32 = ${spec.P_B1}; const P_W2: i32 = ${spec.P_W2}; const P_B2: i32 = ${spec.P_B2};
const P_W3: i32 = ${spec.P_W3}; const P_B3: i32 = ${spec.P_B3}; const P_LOGSTD: i32 = ${G.P_LOGSTD};
const P_VW1: i32 = ${G.P_VW1}; const P_VB1: i32 = ${G.P_VB1}; const P_VW2: i32 = ${G.P_VW2}; const P_VB2: i32 = ${G.P_VB2};
const P_VW3: i32 = ${G.P_VW3}; const P_VB3: i32 = ${G.P_VB3};
const TRAIN0: i32 = ${G.TRAIN0}; const TRAIN: i32 = ${G.TRAIN};
const OBS_MIDX = ${iArr(spec.obsMirror)};
const OBS_MSGN = ${fArr(spec.obsSign)};
const ACT_MIDX = ${iArr(spec.actMirror)};
const ACT_MSGN = ${fArr(spec.actSign)};
struct GP {
  count: u32, tick: u32, seed: u32, mode: u32,
  mbStart: u32, B: u32, T: u32, adamOn: u32,
  lrA: f32, lrC: f32, b1c: f32, b2c: f32,
  clipEps: f32, entCoef: f32, minLs: f32, maxLs: f32,
  advMean: f32, advInv: f32, pad0: f32, pad1: f32,
};
`;
  const nets = (P) => /* wgsl */`
fn actorFwd(x: ptr<function, array<f32, ${G.OBS}>>, h1: ptr<function, array<f32, ${G.H1}>>, h2: ptr<function, array<f32, ${G.H2}>>, m: ptr<function, array<f32, ${G.ACT}>>) {
  for (var j = 0; j < H1; j++) { var s = ${P}[P_B1 + j]; let row = P_W1 + j * OBS; for (var i = 0; i < OBS; i++) { s += ${P}[row + i] * (*x)[i]; } (*h1)[j] = tanh(s); }
  for (var j = 0; j < H2; j++) { var s = ${P}[P_B2 + j]; let row = P_W2 + j * H1; for (var i = 0; i < H1; i++) { s += ${P}[row + i] * (*h1)[i]; } (*h2)[j] = tanh(s); }
  for (var k = 0; k < ACT; k++) { var s = ${P}[P_B3 + k]; let row = P_W3 + k * H2; for (var j = 0; j < H2; j++) { s += ${P}[row + j] * (*h2)[j]; } (*m)[k] = tanh(s); }
}
fn criticFwd(x: ptr<function, array<f32, ${G.OBS}>>, h1: ptr<function, array<f32, ${G.H1}>>, h2: ptr<function, array<f32, ${G.H2}>>) -> f32 {
  for (var j = 0; j < H1; j++) { var s = ${P}[P_VB1 + j]; let row = P_VW1 + j * OBS; for (var i = 0; i < OBS; i++) { s += ${P}[row + i] * (*x)[i]; } (*h1)[j] = tanh(s); }
  for (var j = 0; j < H2; j++) { var s = ${P}[P_VB2 + j]; let row = P_VW2 + j * H1; for (var i = 0; i < H1; i++) { s += ${P}[row + i] * (*h1)[i]; } (*h2)[j] = tanh(s); }
  var v = ${P}[P_VB3];
  for (var j = 0; j < H2; j++) { v += ${P}[P_VW3 + j] * (*h2)[j]; }
  return v;
}
`;
  const RNG = /* wgsl */`
var<private> rs: u32;
fn pcg(v: u32) -> u32 { let s = v * 747796405u + 2891336453u; let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
fn rand() -> f32 { rs = pcg(rs); return f32(rs >> 8u) / 16777216.0; }
`;

  // ---- policy: observe -> target pose + stiffness -> control record ------------------------------------------------
  const policy = /* wgsl */`
${COMMON}
const CT: i32 = ${L.CT}; const C_EXC: i32 = ${L.C_EXC}; const C_STIFF: i32 = ${L.C_STIFF}; const C_MODE: i32 = ${L.C_MODE};
const Q_LO = ${fArr(spec.lo)};
const Q_HI = ${fArr(spec.hi)};
const Q_REF = ${fArr(spec.ref)};
const P_JSEEN = ${fArr(spec.jointSeen)};
const P_UPPER = ${fArr(Float32Array.from(upperMask))};
@group(0) @binding(0) var<uniform> gp: GP;
@group(0) @binding(1) var<storage, read> P: array<f32>;
@group(0) @binding(2) var<storage, read> OBSRAW: array<f32>;
@group(0) @binding(3) var<storage, read_write> OBSN: array<f32>;
@group(0) @binding(4) var<storage, read_write> ACTS: array<f32>;
@group(0) @binding(5) var<storage, read_write> LOGPVAL: array<f32>;
@group(0) @binding(6) var<storage, read_write> FA: array<f32>;
@group(0) @binding(7) var<storage, read_write> C: array<f32>;
${nets('P')}
fn pcg(v: u32) -> u32 { let s = v * 747796405u + 2891336453u; let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
fn randn(e: u32, k: u32) -> f32 {
  let a = pcg(pcg(pcg(gp.seed ^ (gp.tick * 0x9E3779B9u)) ^ e) ^ (k * 2u));
  let b = pcg(a ^ 0x85EBCA6Bu);
  return sqrt(-2.0 * log((f32(a >> 8u) + 1.0) / 16777217.0)) * cos(6.283185307 * f32(b >> 8u) / 16777216.0);
}
@compute @workgroup_size(64) fn act(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= gp.count) { return; }
  let e = i32(gid.x);
  let slot = i32(gp.tick) * i32(gp.count) + e;
  var x: array<f32, ${G.OBS}>; var xM: array<f32, ${G.OBS}>;
  // A body whose state has blown up gives a non-finite observation for a tick before it is restarted: it must not
  // reach the networks (one non-finite value poisons the value network for good).
  for (var i = 0; i < OBS; i++) { let v = (OBSRAW[e * RAW + i] - P[P_MEAN + i]) * P[P_INVSTD + i]; x[i] = select(0.0, clamp(v, -5.0, 5.0), abs(v) < 1e30); }
  for (var i = 0; i < OBS; i++) { xM[i] = x[OBS_MIDX[i]] * OBS_MSGN[i]; }
  var h1: array<f32, ${G.H1}>; var h2: array<f32, ${G.H2}>;
  LOGPVAL[slot * 2 + 1] = 0.5 * (criticFwd(&x, &h1, &h2) + criticFwd(&xM, &h1, &h2));
  if (gp.mode == 1u) { return; }
  for (var i = 0; i < OBS; i++) { OBSN[slot * OBS + i] = x[i]; }
  var m1: array<f32, ${G.ACT}>; var m2: array<f32, ${G.ACT}>;
  actorFwd(&x, &h1, &h2, &m1);
  actorFwd(&xM, &h1, &h2, &m2);
  let fresh = OBSRAW[e * RAW + OBS] > 0.5;
  let crawlTask = OBSRAW[e * RAW + ${spec.O_TASK + 1}] > 0.5;
  let poseTask = OBSRAW[e * RAW + ${spec.O_TASK + 7}] > 0.5;
  let actionPoseTask = (OBSRAW[e * RAW + ${spec.O_TASK + 5}] > 0.5 || OBSRAW[e * RAW + ${spec.O_TASK + 6}] > 0.5)
    && (abs(OBSRAW[e * RAW + ${spec.O_POSEUP}]) + abs(OBSRAW[e * RAW + ${spec.O_POSEUP + 1}]) + abs(OBSRAW[e * RAW + ${spec.O_POSEUP + 2}]) > 0.1);
  var lp = 0.0;
  for (var k = 0; k < ACT; k++) {
    let mean = 0.5 * (m1[k] + ACT_MSGN[k] * m2[ACT_MIDX[k]]);
    let ls = P[P_LOGSTD + k];
    let noise = select(randn(u32(e), u32(k)), 0.0, gp.mode == 2u);
    let a = mean + exp(ls) * noise;
    ACTS[slot * ACT + k] = a;
    lp -= 0.5 * noise * noise + ls + 0.9189385332;
    let ac = clamp(a, -1.15, 1.15);
    let fa = ${spec.directMuscle ? 'ac' : '0.65 * ac + 0.35 * select(FA[e * 2 * ACT + k], 0.0, fresh)'};
    FA[e * 2 * ACT + k] = fa;
    ${spec.directMuscle
      ? `let u = clamp(0.5 * (fa + 1.0), 0.0, 1.0);
    C[e * CT + C_EXC + k] = clamp(0.01 + 0.99 * u * u, 0.01, 1.0);`
      : `if (k < NJ) {
      let f = clamp(fa, -1.0, 1.0);
      // Action 0 is the standing posture, or the target pose in pose/crawl/action tasks (stage-A exploration only; directMuscle mode deletes this branch completely).
      var centre = Q_REF[k];
      if (poseTask || crawlTask || (actionPoseTask && P_UPPER[k] > 0.5)) { centre = clamp(OBSRAW[e * RAW + ${spec.O_Q} + k] + OBSRAW[e * RAW + ${spec.O_POSE} + k], Q_LO[k], Q_HI[k]); }
      C[e * CT + C_EXC + k] = centre + select(f * (centre - Q_LO[k]), f * (Q_HI[k] - centre), f >= 0.0);
    } else {
      C[e * CT + C_STIFF] = clamp(1.0 + 0.75 * fa, 0.25, 1.75);
    }`}
  }
  C[e * CT + C_MODE] = ${spec.directMuscle ? '0.0' : '1.0'};
  LOGPVAL[slot * 2] = lp;
}
`;

  // ---- learner (same two passes as the 47-DOF gym) ----------------------------------------------------------------
  const ROWC = `const AR: i32 = ${G.AR}; const R_X: i32 = ${G.R_X}; const R_A0: i32 = ${G.R_A0}; const R_C: i32 = ${G.R_C}; const R_GLS: i32 = ${G.R_GLS}; const R_KL: i32 = ${G.R_KL}; const R_CLIP: i32 = ${G.R_CLIP};`;
  const backward = /* wgsl */`
${COMMON}
${ROWC}
@group(0) @binding(0) var<uniform> gp: GP;
@group(0) @binding(1) var<storage, read> P: array<f32>;
@group(0) @binding(2) var<storage, read> OBSN: array<f32>;
@group(0) @binding(3) var<storage, read> ACTS: array<f32>;
@group(0) @binding(4) var<storage, read> LOGPVAL: array<f32>;
@group(0) @binding(5) var<storage, read> ADVRET: array<f32>;
@group(0) @binding(6) var<storage, read> PERM: array<u32>;
@group(0) @binding(7) var<storage, read_write> SCR: array<f32>;
${nets('P')}
var<private> Bn: i32; var<private> sb: i32;
fn put(row: i32, v: f32) { SCR[row * Bn + sb] = v; }
fn backActor(base: i32, h1: ptr<function, array<f32, ${G.H1}>>, h2: ptr<function, array<f32, ${G.H2}>>, m: ptr<function, array<f32, ${G.ACT}>>, d: ptr<function, array<f32, ${G.ACT}>>) {
  var dz3: array<f32, ${G.ACT}>;
  for (var k = 0; k < ACT; k++) { dz3[k] = (*d)[k] * (1.0 - (*m)[k] * (*m)[k]); put(base + 2 * H1 + 2 * H2 + k, dz3[k]); }
  var dz2: array<f32, ${G.H2}>;
  for (var j = 0; j < H2; j++) {
    var s = 0.0;
    for (var k = 0; k < ACT; k++) { s += dz3[k] * P[P_W3 + k * H2 + j]; }
    dz2[j] = s * (1.0 - (*h2)[j] * (*h2)[j]);
    put(base + 2 * H1 + H2 + j, dz2[j]); put(base + H1 + j, (*h2)[j]);
  }
  for (var i = 0; i < H1; i++) {
    var s = 0.0;
    for (var j = 0; j < H2; j++) { s += dz2[j] * P[P_W2 + j * H1 + i]; }
    put(base + H1 + H2 + i, s * (1.0 - (*h1)[i] * (*h1)[i])); put(base + i, (*h1)[i]);
  }
}
@compute @workgroup_size(64) fn backward(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= gp.B) { return; }
  Bn = i32(gp.B); sb = i32(gid.x);
  let s = i32(PERM[gp.mbStart + gid.x]);
  let invB = 1.0 / f32(gp.B);
  var x: array<f32, ${G.OBS}>; var xM: array<f32, ${G.OBS}>;
  for (var i = 0; i < OBS; i++) { x[i] = OBSN[s * OBS + i]; put(R_X + i, x[i]); }
  for (var i = 0; i < OBS; i++) { xM[i] = x[OBS_MIDX[i]] * OBS_MSGN[i]; }
  var h1a: array<f32, ${G.H1}>; var h2a: array<f32, ${G.H2}>; var m1: array<f32, ${G.ACT}>;
  var h1b: array<f32, ${G.H1}>; var h2b: array<f32, ${G.H2}>; var m2: array<f32, ${G.ACT}>;
  actorFwd(&x, &h1a, &h2a, &m1);
  actorFwd(&xM, &h1b, &h2b, &m2);
  var diff: array<f32, ${G.ACT}>; var invVar: array<f32, ${G.ACT}>;
  var newLp = 0.0;
  for (var k = 0; k < ACT; k++) {
    let mean = 0.5 * (m1[k] + ACT_MSGN[k] * m2[ACT_MIDX[k]]);
    let ls = P[P_LOGSTD + k];
    invVar[k] = exp(-2.0 * ls);
    diff[k] = ACTS[s * ACT + k] - mean;
    newLp -= 0.5 * diff[k] * diff[k] * invVar[k] + ls + 0.9189385332;
  }
  let logRatio = newLp - LOGPVAL[s * 2];
  let ratio = exp(clamp(logRatio, -6.0, 6.0));
  put(R_KL, (ratio - 1.0) - logRatio);
  put(R_CLIP, select(0.0, 1.0, abs(ratio - 1.0) > gp.clipEps));
  let advRaw = (ADVRET[s * 2] - gp.advMean) * gp.advInv;
  let adv = select(0.0, advRaw, abs(advRaw) < 1e6);
  let clipped = clamp(ratio, 1.0 - gp.clipEps, 1.0 + gp.clipEps);
  var dL = 0.0;
  if (ratio * adv <= clipped * adv) { dL = -ratio * adv * invB; }
  var gSym: array<f32, ${G.ACT}>;
  for (var k = 0; k < ACT; k++) {
    gSym[k] = dL * diff[k] * invVar[k];
    put(R_GLS + k, dL * (diff[k] * diff[k] * invVar[k] - 1.0) - gp.entCoef * invB);
  }
  var d1: array<f32, ${G.ACT}>; var d2: array<f32, ${G.ACT}>;
  for (var k = 0; k < ACT; k++) { d1[k] = 0.5 * gSym[k]; d2[k] = 0.5 * ACT_MSGN[k] * gSym[ACT_MIDX[k]]; }
  backActor(R_A0, &h1a, &h2a, &m1, &d1);
  backActor(R_A0 + AR, &h1b, &h2b, &m2, &d2);
  let useM = (gid.x & 1u) == 1u;
  var pred: f32;
  if (useM) { pred = criticFwd(&xM, &h1a, &h2a); } else { pred = criticFwd(&x, &h1a, &h2a); }
  let dvRaw = (pred - ADVRET[s * 2 + 1]) * invB;
  let dv = select(0.0, dvRaw, abs(dvRaw) < 1e6);
  put(R_C + 2 * H1 + 2 * H2, dv); put(R_C + 2 * H1 + 2 * H2 + 1, select(0.0, 1.0, useM));
  var dz2: array<f32, ${G.H2}>;
  for (var j = 0; j < H2; j++) { dz2[j] = dv * P[P_VW3 + j] * (1.0 - h2a[j] * h2a[j]); put(R_C + 2 * H1 + H2 + j, dz2[j]); put(R_C + H1 + j, h2a[j]); }
  for (var i = 0; i < H1; i++) {
    var sm = 0.0;
    for (var j = 0; j < H2; j++) { sm += dz2[j] * P[P_VW2 + j * H1 + i]; }
    put(R_C + H1 + H2 + i, sm * (1.0 - h1a[i] * h1a[i])); put(R_C + i, h1a[i]);
  }
}
`;
  const apply = /* wgsl */`
${COMMON}
${ROWC}
@group(0) @binding(0) var<uniform> gp: GP;
@group(0) @binding(1) var<storage, read_write> P: array<f32>;
@group(0) @binding(2) var<storage, read_write> ADAM: array<f32>;
@group(0) @binding(3) var<storage, read> SCR: array<f32>;
var<private> Bn: i32;
fn dotRows(a: i32, b: i32) -> f32 { var s = 0.0; let ao = a * Bn; let bo = b * Bn; for (var i = 0; i < Bn; i++) { s += SCR[ao + i] * SCR[bo + i]; } return s; }
fn sumRow(a: i32) -> f32 { var s = 0.0; let ao = a * Bn; for (var i = 0; i < Bn; i++) { s += SCR[ao + i]; } return s; }
@compute @workgroup_size(64) fn apply(@builtin(global_invocation_id) gid: vec3u) {
  if (i32(gid.x) >= TRAIN) { return; }
  Bn = i32(gp.B);
  let w = i32(gid.x);
  let p = TRAIN0 + w;
  var g = 0.0;
  var critic = false;
  let aDZ1 = R_A0 + H1 + H2; let aDZ2 = R_A0 + 2 * H1 + H2; let aDZ3 = R_A0 + 2 * H1 + 2 * H2;
  let cDZ1 = R_C + H1 + H2; let cDZ2 = R_C + 2 * H1 + H2; let cDV = R_C + 2 * H1 + 2 * H2;
  if (p < P_B1) { let j = (p - P_W1) / OBS; let i = (p - P_W1) % OBS; g = dotRows(aDZ1 + j, R_X + i) + OBS_MSGN[i] * dotRows(aDZ1 + AR + j, R_X + OBS_MIDX[i]); }
  else if (p < P_W2) { let j = p - P_B1; g = sumRow(aDZ1 + j) + sumRow(aDZ1 + AR + j); }
  else if (p < P_B2) { let j = (p - P_W2) / H1; let i = (p - P_W2) % H1; g = dotRows(aDZ2 + j, R_A0 + i) + dotRows(aDZ2 + AR + j, R_A0 + AR + i); }
  else if (p < P_W3) { let j = p - P_B2; g = sumRow(aDZ2 + j) + sumRow(aDZ2 + AR + j); }
  else if (p < P_B3) { let k = (p - P_W3) / H2; let j = (p - P_W3) % H2; g = dotRows(aDZ3 + k, R_A0 + H1 + j) + dotRows(aDZ3 + AR + k, R_A0 + AR + H1 + j); }
  else if (p < P_LOGSTD) { let k = p - P_B3; g = sumRow(aDZ3 + k) + sumRow(aDZ3 + AR + k); }
  else if (p < P_VW1) { g = sumRow(R_GLS + (p - P_LOGSTD)); }
  else {
    critic = true;
    if (p < P_VB1) {
      let j = (p - P_VW1) / OBS; let i = (p - P_VW1) % OBS;
      let ao = (cDZ1 + j) * Bn; let xo = (R_X + i) * Bn; let xm = (R_X + OBS_MIDX[i]) * Bn; let so = (cDV + 1) * Bn;
      let sg = OBS_MSGN[i];
      for (var s = 0; s < Bn; s++) { g += SCR[ao + s] * select(SCR[xo + s], sg * SCR[xm + s], SCR[so + s] > 0.5); }
    } else if (p < P_VW2) { g = sumRow(cDZ1 + (p - P_VB1)); }
    else if (p < P_VB2) { let j = (p - P_VW2) / H1; let i = (p - P_VW2) % H1; g = dotRows(cDZ2 + j, R_C + i); }
    else if (p < P_VW3) { g = sumRow(cDZ2 + (p - P_VB2)); }
    else if (p < P_VB3) { g = dotRows(cDV, R_C + H1 + (p - P_VW3)); }
    else { g = sumRow(cDV); }
  }
  let gs = select(0.0, clamp(g, -20.0, 20.0), abs(g) < 1e6);
  ADAM[2 * TRAIN + w] = gs;
  if (gp.adamOn == 0u) { return; }
  let lr = select(gp.lrA, gp.lrC, critic);
  if (lr <= 0.0) { return; }
  let m = 0.9 * ADAM[w] + 0.1 * gs;
  let v = 0.999 * ADAM[TRAIN + w] + 0.001 * gs * gs;
  ADAM[w] = m; ADAM[TRAIN + w] = v;
  var np = P[p] - lr * (m / gp.b1c) / (sqrt(v / gp.b2c) + 1e-8);
  if (p >= P_LOGSTD && p < P_VW1) { np = clamp(np, gp.minLs, gp.maxLs); }
  if (abs(np) < 1e4) { P[p] = np; }
}
`;

  // ---- tasks -------------------------------------------------------------------------------------------------------
  const lay = (re) => Object.entries(L).filter(([k]) => re.test(k)).map(([k, v]) => `const ${k}: i32 = ${v};`).join(' ');
  const jc = (name, n) => `const ${name}: i32 = ${J(n)};`;
  const SHARED = /* wgsl */`
${COMMON}
const OU: i32 = ${L.OU}; const ST: i32 = ${L.ST}; const CT: i32 = ${L.CT};
${lay(/^(O_|S_|C_)/)}
${Object.entries(E).map(([k, v]) => `const E_${k}: i32 = ${v};`).join(' ')}
const NTASK: i32 = ${HUMAN_NUM_TASKS}; const OBS_STATE: i32 = ${G.OBS_STATE}; const NG: i32 = ${L.NG};
const OB_Q: i32 = ${spec.O_Q}; const OB_QD: i32 = ${spec.O_QD}; const OB_F: i32 = ${spec.O_F}; const OB_KEY: i32 = ${spec.O_KEY}; const OB_GOAL: i32 = ${spec.O_GOAL}; const OB_SPEED: i32 = ${spec.O_SPEED}; const OB_TASK: i32 = ${spec.O_TASK};
const T_DRAG: i32 = 0; const T_CRAWL: i32 = 1; const T_RISE: i32 = 2; const T_STANDUP: i32 = 3; const T_ONEFOOT: i32 = 4; const T_STAND: i32 = 5; const T_WALK: i32 = 6; const T_POSE: i32 = 7;
const J_THIGH_L: i32 = ${J('thigh_l.flex')}; const J_THIGH_R: i32 = ${J('thigh_r.flex')}; const J_CALF_L: i32 = ${J('calf_l.flex')}; const J_CALF_R: i32 = ${J('calf_r.flex')};
const J_ARM_FWD_L: i32 = ${J('upperarm_l.forward')}; const J_ARM_FWD_R: i32 = ${J('upperarm_r.forward')};
const J_ELBOW_L: i32 = ${J('lowerarm_l.flex')}; const J_ELBOW_R: i32 = ${J('lowerarm_r.flex')};
const J_ANKLE_L: i32 = ${J('foot_l.dorsiflex')}; const J_ANKLE_R: i32 = ${J('foot_r.dorsiflex')};
const J_HEAD_ALL = ${iArr(['neck_01.flex', 'neck_01.bend', 'neck_01.twist', 'neck_02.flex', 'neck_02.bend', 'neck_02.twist', 'head.flex', 'head.bend', 'head.twist'].map((n) => J(n)))};
const LIFT_THIGH: f32 = 0.6; const LIFT_CALF: f32 = 1.0; const QUAD_PITCH: f32 = 1.72;
const OB_POSE: i32 = ${spec.O_POSE}; const OB_POSEUP: i32 = ${spec.O_POSEUP}; const OB_TIME: i32 = ${spec.O_TIME}; const POSE_STRIDE: i32 = ${POSE_STRIDE}; const PL_QUAT: i32 = ${spec.NJ}; const PL_QD: i32 = ${spec.NJ + 4}; const PL_V0: i32 = ${2 * spec.NJ + 4}; const PL_H: i32 = ${2 * spec.NJ + 10}; const PL_LEFT: i32 = ${2 * spec.NJ + 11}; const PL_ORDER: i32 = ${2 * spec.NJ + 12};
const TEACH_ON = ${fArr(Float32Array.from(poseOn))};
const Q_LO = ${fArr(spec.lo)};
const Q_HI = ${fArr(spec.hi)};
const Q_STAND = ${fArr(Float32Array.from(model.anatomicalPose))};
const Q_QUAD = ${fArr(quadPose)};   // hands and knees, palms flat: the end posture the crawl task shows
const TEACH_CAP = ${fArr(Float32Array.from(teachCap))};
const GROUP_VOL = ${fArr(groupVol)};
const JOINT_SEEN = ${fArr(spec.jointSeen)};   // 0 for the finger and thumb joints (see js/human-policy.js)
const LEG_JOINT = ${fArr(Float32Array.from(legMask))};
const UPPER_JOINT = ${fArr(Float32Array.from(upperMask))};
const ARM_JOINT = ${fArr(Float32Array.from(armMask))};
const MODE_DEFAULT: u32 = 0u; const MODE_RUN: u32 = 1u; const MODE_BRACE: u32 = 2u; const MODE_EMOTE: u32 = 3u;
const MODE_CARRY: u32 = 4u; const MODE_HAUL: u32 = 5u; const MODE_TILLER: u32 = 6u; const MODE_SWORD: u32 = 7u; const MODE_RISE_CROUCH: u32 = 8u;
const ACT_WORK0: i32 = ${ACT_IDX_WORK}; const ACT_SWORD0: i32 = ${ACT_IDX_SWORD};
const ACT_BRACE_DECK: i32 = ${ACT_IDX_WORK + 0}; const ACT_BRACE_RAIL: i32 = ${ACT_IDX_WORK + 1}; const ACT_BRACE_MAST: i32 = ${ACT_IDX_WORK + 2};
const ACT_CARRY: i32 = ${ACT_IDX_WORK + 3}; const ACT_HAUL_A: i32 = ${ACT_IDX_WORK + 4}; const ACT_HAUL_B: i32 = ${ACT_IDX_WORK + 5};
const ACT_TILLER_P: i32 = ${ACT_IDX_WORK + 6}; const ACT_TILLER_S: i32 = ${ACT_IDX_WORK + 7};
const EP_STEPS = array<f32, 8>(300.0, 300.0, 500.0, 450.0, 400.0, 400.0, 500.0, 150.0);
const WEIGHT: f32 = ${model.weight}; const THIGH_LEN: f32 = ${thighLen}; const STAND_Y: f32 = ${standY}; const STAND_HEAD: f32 = ${standHead}; const FLAT_BALL_DY: f32 = ${flatBallDy};
const RISE_BALL_DOWN: f32 = ${rise.thresholds.ballDownMaxY}; const RISE_KNEE_DOWN: f32 = ${rise.thresholds.kneeDownMaxY};
const RISE_TUCK_PELV: f32 = ${rise.thresholds.tuckPelvisMinY}; const RISE_TUCK_THORAX: f32 = ${rise.thresholds.tuckThoraxMinY};
const RISE_KNEEL_PELV: f32 = ${rise.thresholds.kneelPelvisMinY}; const RISE_LEAD_KNEE: f32 = ${rise.thresholds.leadKneeUpMinY};
const RISE_KNEES_UP: f32 = ${rise.thresholds.kneesClearedMinY}; const RISE_SPLIT_PELV: f32 = ${rise.thresholds.splitPelvisMinY};
const RISE_HEAD_FALL: f32 = ${rise.thresholds.headFallY}; const RISE_THORAX_FALL: f32 = ${rise.thresholds.thoraxFallY}; const RISE_DROP_PELV: f32 = ${rise.thresholds.standDropPelvisY};
const B_HEAD: i32 = ${segBody('head')}; const B_THORAX: i32 = ${segBody('spine_05')}; const B_BALL_L: i32 = ${segBody('ball_l')}; const B_BALL_R: i32 = ${segBody('ball_r')};
const J_BACK = ${iArr(['spine_01', 'spine_02', 'spine_03', 'spine_04', 'spine_05', 'neck_01', 'neck_02', 'head'].map((n) => J(n + '.flex')))};   // spine and neck, flexion positive
const B_TIP_L: i32 = ${segBody('middle_03_l')}; const B_TIP_R: i32 = ${segBody('middle_03_r')}; const B_KNU_L: i32 = ${segBody('middle_01_l')}; const B_KNU_R: i32 = ${segBody('middle_01_r')};
const B_HAND_L: i32 = ${segBody('hand_l')}; const B_HAND_R: i32 = ${segBody('hand_r')};
const B_FOOT_L: i32 = ${segBody('foot_l')}; const B_FOOT_R: i32 = ${segBody('foot_r')}; const B_KNEE_L: i32 = ${segBody('calf_l')}; const B_KNEE_R: i32 = ${segBody('calf_r')};
const B_ELBOW_L: i32 = ${segBody('lowerarm_l')}; const B_ELBOW_R: i32 = ${segBody('lowerarm_r')}; const B_SHOULDER_L: i32 = ${segBody('upperarm_l')}; const B_SHOULDER_R: i32 = ${segBody('upperarm_r')};
const KIN_REF_W: f32 = ${kinRefW.toFixed(4)};
const KIN_PHASES: i32 = ${kinPhases};
const KIN_NJ: i32 = ${kinJoints.length};
const KIN_WSUM: f32 = ${kinJointWSum.toFixed(4)};
const KIN_J = ${iArr(kinJoints)};
const KIN_W = ${fArr(Float32Array.from(KIN_JOINT_W))};
const KIN_WALK_Q = ${fArr(kinWalkFlat)};
const KIN_RUN_Q = ${fArr(kinRunFlat)};
const KIN_WALK_QD = ${fArr(kinWalkQdFlat)};
const KIN_RUN_QD = ${fArr(kinRunQdFlat)};
const KIN_WALK_LEAD = ${fArr(kinWalkLead)};
const KIN_RUN_LEAD = ${fArr(kinRunLead)};
const KIN_WALK_PITCH = ${fArr(kinWalkPitch)};
const KIN_RUN_PITCH = ${fArr(kinRunPitch)};
struct TP {
  count: u32, tick: u32, seed: u32, T: u32,
  rewardScale: f32, statN: f32, gamma: f32, lambda: f32,
  nPoses: u32, poseLimit: u32, taskMode: u32, tpPad2: u32,
  cdf: array<vec4f, 2>,
  levels: array<vec4f, 2>,
};
fn tpCdf(k: i32) -> f32 { return tp.cdf[k / 4][k % 4]; }
fn tpLevel(k: i32) -> f32 { return tp.levels[k / 4][k % 4]; }
`;
  const PACK = /* wgsl */`
// Rising from hands and knees: four per-body waypoint poses solved from this body's bones and skin contacts
// (1: tucked quadruped, 2: tall kneeling, 3: half-kneeling left lead, 4: split squat left lead; 5 is Q_STAND).
const Q_RISE1 = ${fArr(rise.stages[1].q)};
const Q_RISE2 = ${fArr(rise.stages[2].q)};
const Q_RISE3 = ${fArr(rise.stages[3].q)};
const Q_RISE4 = ${fArr(rise.stages[4].q)};
const RISE_UP = ${fArr(riseUpFlat)};
const RISE_H = ${fArr(riseH)};
const RISE_PITCH = ${fArr(risePitchArr)};
const ACT_Q = ${fArr(actQFlat)};
const ACT_UP = ${fArr(actUpFlat)};
fn actionTarget(ep: i32) -> vec3f {
  // Returns (idxA, idxB, blendT) for modes brace/emote/carry/haul/tiller/sword.
  let m = tp.taskMode;
  if (m == MODE_BRACE) {
    let sub = clamp(i32(EP[ep + E_SPEED] + 0.5), 0, 2);
    return vec3f(f32(ACT_BRACE_DECK + sub), f32(ACT_BRACE_DECK + sub), 0.0);
  }
  if (m == MODE_EMOTE) {
    let a = EP[ep + E_PREVP]; let b = EP[ep + E_PREVP + 1]; let freq = EP[ep + E_PREVP + 2];
    let t = select(0.0, 0.5 - 0.5 * cos(EP[ep + E_STEP] * freq), freq > 0.0);
    return vec3f(a, b, t);
  }
  if (m == MODE_CARRY) { return vec3f(f32(ACT_CARRY), f32(ACT_CARRY), 0.0); }
  if (m == MODE_HAUL) {
    let t = 0.5 - 0.5 * cos(EP[ep + E_STEP] * 0.095);
    return vec3f(f32(ACT_HAUL_A), f32(ACT_HAUL_B), t);
  }
  if (m == MODE_TILLER) {
    let helm = clamp(EP[ep + E_PREVP], -1.0, 1.0);
    return vec3f(f32(ACT_TILLER_P), f32(ACT_TILLER_S), 0.5 + 0.5 * helm);
  }
  if (m == MODE_SWORD) {
    let a = EP[ep + E_PREVP]; let b = EP[ep + E_PREVP + 1];
    let t = clamp(EP[ep + E_PREVP + 2], 0.0, 1.0);
    return vec3f(a, b, t);
  }
  return vec3f(0.0);
}
fn actQAt(tgt: vec3f, j: i32) -> f32 {
  let a = i32(tgt.x + 0.5); let b = i32(tgt.y + 0.5);
  return mix(ACT_Q[a * NJ + j], ACT_Q[b * NJ + j], tgt.z);
}
fn actUpAt(tgt: vec3f) -> vec3f {
  let a = i32(tgt.x + 0.5) * 3; let b = i32(tgt.y + 0.5) * 3;
  return normalize(mix(vec3f(ACT_UP[a], ACT_UP[a + 1], ACT_UP[a + 2]), vec3f(ACT_UP[b], ACT_UP[b + 1], ACT_UP[b + 2]), tgt.z));
}
fn riseGoalQ(stage: i32, lead: f32, j: i32) -> f32 {
  if (stage >= 5) { return Q_STAND[j]; }
  let jj = select(j, ACT_MIDX[j], lead < 0.0);
  let sg = select(1.0, ACT_MSGN[j], lead < 0.0);
  if (stage <= 1) { return sg * Q_RISE1[jj]; }
  if (stage == 2) { return sg * Q_RISE2[jj]; }
  if (stage == 3) { return sg * Q_RISE3[jj]; }
  return sg * Q_RISE4[jj];
}
fn riseStartQ(s: i32, lead: f32, j: i32) -> f32 {
  if (s <= 0) { return Q_QUAD[j]; }
  return riseGoalQ(s, lead, j);
}
fn riseStartPitch(s: i32) -> f32 {
  if (s <= 0) { return QUAD_PITCH; }
  if (s >= 5) { return 0.0; }
  return RISE_PITCH[s - 1];
}
fn riseGoalUp(stage: i32, lead: f32) -> vec3f {
  if (stage >= 5) { return vec3f(0.0, 1.0, 0.0); }
  let k = clamp(stage - 1, 0, 3) * 3;
  return vec3f(select(RISE_UP[k], -RISE_UP[k], lead < 0.0), RISE_UP[k + 1], RISE_UP[k + 2]);
}
fn riseGoalH(stage: i32) -> f32 {
  if (stage >= 5) { return STAND_Y; }
  return RISE_H[clamp(stage - 1, 0, 3)];
}
// One-foot task: the end pose for joint j when lift names the foot to be off the ground (+1 left, -1 right, 0 neither).
fn liftGoal(j: i32, lift: f32) -> f32 {
  if (lift > 0.0) { if (j == J_THIGH_L) { return LIFT_THIGH; } if (j == J_CALF_L) { return LIFT_CALF; } }
  if (lift < 0.0) { if (j == J_THIGH_R) { return LIFT_THIGH; } if (j == J_CALF_R) { return LIFT_CALF; } }
  return Q_STAND[j];
}
fn ob3(o: i32) -> vec3f { return vec3f(O[o], O[o + 1], O[o + 2]); }
fn episodeSlope(ep: i32) -> vec2f {
  let oTask = i32(EP[ep + E_TASK]);
  if (oTask == T_STAND) {
    if (tp.taskMode == MODE_BRACE) {
      let ang = EP[ep + E_STEP] * EP[ep + E_PREVP + 3] + EP[ep + E_PREVP + 4];
      return vec2f(sin(ang) * EP[ep + E_PREVP + 5], cos(ang * 0.73) * EP[ep + E_PREVP + 6]);
    }
    if (tp.taskMode == MODE_HAUL) {
      let ang = EP[ep + E_STEP] * EP[ep + E_PREVP + 3] + EP[ep + E_PREVP + 4];
      return vec2f(sin(ang) * EP[ep + E_PREVP + 5], 0.0);
    }
    if (tp.taskMode == MODE_TILLER || tp.taskMode == MODE_SWORD) {
      let ang = EP[ep + E_STEP] * EP[ep + E_PREVP + 4] + EP[ep + E_PREVP + 5];
      return vec2f(sin(ang) * EP[ep + E_PREVP + 6], 0.0);
    }
    if (tp.taskMode == MODE_DEFAULT) {
      let ang = EP[ep + E_STEP] * EP[ep + E_PREVP + 3] + EP[ep + E_PREVP + 4];
      return vec2f(EP[ep + E_PREVP] + sin(ang) * EP[ep + E_PREVP + 5], EP[ep + E_PREVP + 1] + cos(ang * 0.73) * EP[ep + E_PREVP + 6]);
    }
  }
  return vec2f(0.0, 0.0);
}
// Observation of body e from its output record, matching packHumanObservation + live runtime ground-relative height.
fn packObs(e: i32, x: ptr<function, array<f32, ${G.OBS}>>) {
  let o = e * OU; let ep = e * E_STRIDE;
  let pos = ob3(o + O_POS);
  let sl = episodeSlope(ep);
  let groundAt = sl.x * pos.x + sl.y * pos.z;
  (*x)[0] = clamp((pos.y - groundAt) - 0.5, -1.0, 1.0);
  (*x)[1] = O[o + O_R + 3]; (*x)[2] = O[o + O_R + 4]; (*x)[3] = O[o + O_R + 5];
  for (var k = 0; k < 3; k++) { (*x)[4 + k] = clamp(O[o + O_V0 + 3 + k] / 3.0, -2.5, 2.5); (*x)[7 + k] = clamp(O[o + O_V0 + k] / 4.0, -2.5, 2.5); }
  for (var j = 0; j < NJ; j++) { (*x)[OB_Q + j] = JOINT_SEEN[j] * clamp(O[o + O_Q + j], -3.0, 3.0); (*x)[OB_QD + j] = JOINT_SEEN[j] * clamp(O[o + O_QD + j] / 12.0, -2.5, 2.5); }
  for (var k = 0; k < 6; k++) { (*x)[OB_F + k] = clamp(O[o + O_F + k] / WEIGHT, 0.0, 2.5); }
  let r0 = vec3f(O[o + O_R], O[o + O_R + 3], O[o + O_R + 6]);
  let r1 = vec3f(O[o + O_R + 1], O[o + O_R + 4], O[o + O_R + 7]);
  let r2 = vec3f(O[o + O_R + 2], O[o + O_R + 5], O[o + O_R + 8]);
  let keys = array<i32, 5>(B_FOOT_L, B_FOOT_R, B_HAND_L, B_HAND_R, B_HEAD);
  for (var k = 0; k < 5; k++) {
    let d = ob3(o + O_PW + keys[k] * 3) - pos;
    (*x)[OB_KEY + k * 3] = clamp(dot(r0, d), -1.5, 1.5); (*x)[OB_KEY + k * 3 + 1] = clamp(dot(r1, d), -1.5, 1.5); (*x)[OB_KEY + k * 3 + 2] = clamp(dot(r2, d), -1.5, 1.5);
  }
  (*x)[OB_GOAL] = 0.0; (*x)[OB_GOAL + 1] = 0.0; (*x)[OB_GOAL + 2] = 0.0;
  if (EP[ep + E_HASGOAL] > 0.5) {
    let g = vec3f(EP[ep + E_GOALX] - pos.x, 0.0, EP[ep + E_GOALZ] - pos.z);
    let d = length(g);
    if (d > 1e-4) { let sc = min(1.0, d) / d; (*x)[OB_GOAL] = dot(r0, g) * sc; (*x)[OB_GOAL + 1] = dot(r1, g) * sc; (*x)[OB_GOAL + 2] = dot(r2, g) * sc; }
  }
  for (var k = OB_POSE; k < OBS; k++) { (*x)[k] = 0.0; }   // (before the blocks below: after them it blanked what they showed)
  if (i32(EP[ep + E_TASK]) == T_RISE) {
    // Shown, not done for it: the current rising waypoint (W1..W5, left- or right-lead) in the pose observation block.
    let stage = i32(EP[ep + E_GOALZ]);
    let lead = EP[ep + E_GOALX];
    for (var j = 0; j < NJ; j++) { (*x)[OB_POSE + j] = JOINT_SEEN[j] * clamp(riseGoalQ(stage, lead, j) - O[o + O_Q + j], -3.0, 3.0); }
    let gup = riseGoalUp(stage, lead);
    (*x)[OB_POSEUP] = gup.x; (*x)[OB_POSEUP + 1] = gup.y; (*x)[OB_POSEUP + 2] = gup.z;
  }
  if (i32(EP[ep + E_TASK]) == T_STANDUP) {
    // Shown the end result: the standing posture and upright.
    for (var j = 0; j < NJ; j++) { (*x)[OB_POSE + j] = JOINT_SEEN[j] * clamp(Q_STAND[j] - O[o + O_Q + j], -3.0, 3.0); }
    (*x)[OB_POSEUP + 1] = 1.0;
  }
  if (i32(EP[ep + E_TASK]) == T_CRAWL) {
    // Shown, not done for it: the hands-and-knees posture as goal-minus-present joint angles and where up points in
    // that posture's pelvis frame. (The direction to travel is in the goal slots already.)
    for (var j = 0; j < NJ; j++) { (*x)[OB_POSE + j] = JOINT_SEEN[j] * clamp(Q_QUAD[j] - O[o + O_Q + j], -3.0, 3.0); }
    (*x)[OB_POSEUP + 1] = cos(QUAD_PITCH); (*x)[OB_POSEUP + 2] = -sin(QUAD_PITCH);
  }
  if (i32(EP[ep + E_TASK]) == T_ONEFOOT) {
    // The end result is shown, not done for it: the goal pose (standing, the commanded leg's hip and knee bent so
    // its foot is off the ground) as goal-minus-present joint angles, upright, and which foot it is.
    let lift = EP[ep + E_GOALX];
    (*x)[OB_GOAL] = lift;
    for (var j = 0; j < NJ; j++) { (*x)[OB_POSE + j] = JOINT_SEEN[j] * clamp(liftGoal(j, lift) - O[o + O_Q + j], -3.0, 3.0); }
    (*x)[OB_POSEUP + 1] = 1.0;
    (*x)[OB_TIME] = clamp((EP[ep + E_GOALZ] - EP[ep + E_STEP]) / 100.0, 0.0, 3.0);
  }
  if ((i32(EP[ep + E_TASK]) == T_STAND && (tp.taskMode == MODE_BRACE || tp.taskMode == MODE_EMOTE || tp.taskMode == MODE_HAUL || tp.taskMode == MODE_TILLER || tp.taskMode == MODE_SWORD)) || (i32(EP[ep + E_TASK]) == T_WALK && tp.taskMode == MODE_CARRY)) {
    let tgt = actionTarget(ep);
    for (var j = 0; j < NJ; j++) { (*x)[OB_POSE + j] = JOINT_SEEN[j] * clamp(actQAt(tgt, j) - O[o + O_Q + j], -3.0, 3.0); }
    let gup = actUpAt(tgt);
    (*x)[OB_POSEUP] = gup.x; (*x)[OB_POSEUP + 1] = gup.y; (*x)[OB_POSEUP + 2] = gup.z;
    if (tp.taskMode == MODE_TILLER) { (*x)[OB_GOAL] = EP[ep + E_PREVP]; }
    if (tp.taskMode == MODE_HAUL) { (*x)[OB_TIME] = tgt.z; }
    if (tp.taskMode == MODE_SWORD) { (*x)[OB_TIME] = tgt.z; }
  }
  (*x)[OB_SPEED] = select(clamp(EP[ep + E_SPEED], 0.0, 8.0), 0.0, i32(EP[ep + E_TASK]) == T_POSE);   // the pose task keeps its own count there
  let task = i32(EP[ep + E_TASK]);
  for (var k = 0; k < NTASK; k++) { (*x)[OB_TASK + k] = select(0.0, 1.0, k == task); }
  if (task == T_POSE) {
    for (var j = 0; j < NJ; j++) { (*x)[OB_POSE + j] = JOINT_SEEN[j] * clamp(EP[ep + E_GOALQ + j] - O[o + O_Q + j], -3.0, 3.0); }
    for (var k = 0; k < 3; k++) { (*x)[OB_POSEUP + k] = EP[ep + E_GOALUP + k]; }
    (*x)[OB_TIME] = clamp((EP[ep + E_MAXSTEPS] - EP[ep + E_STEP]) / 100.0, 0.0, 3.0);
    // How the goal's pelvis is travelling (its own frame), in the slots the travel tasks use for their goal direction.
    for (var k = 0; k < 3; k++) { (*x)[OB_GOAL + k] = clamp(EP[ep + E_GOALV + k] / 3.0, -1.5, 1.5); }
  }
}
`;
  const pair = (n) => `${J(n.replace('*', 'l'))}, ${J(n.replace('*', 'r'))}`;
  const task = /* wgsl */`
${SHARED}
@group(0) @binding(0) var<uniform> tp: TP;
@group(0) @binding(1) var<storage, read> P: array<f32>;
@group(0) @binding(2) var<storage, read> O: array<f32>;
@group(0) @binding(3) var<storage, read_write> FA: array<f32>;   // per body: filtered action, then the tick before's
@group(0) @binding(4) var<storage, read> POSES: array<f32>;     // human poses: joint angles, pelvis quaternion, poses left in the clip
@group(0) @binding(5) var<storage, read_write> EP: array<f32>;
@group(0) @binding(6) var<storage, read_write> S: array<f32>;
@group(0) @binding(7) var<storage, read_write> REW: array<f32>;
@group(0) @binding(8) var<storage, read_write> STATS: array<f32>;
${nets('P')}
${PACK}
${RNG}
fn setLR(s: i32, jl: i32, jr: i32, v: f32) { S[s + S_Q + jl] = v; S[s + S_Q + jr] = v; }
fn poseProne(s: i32) {
  for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = 0.0; }
  let a = (rand() - 0.5) * 0.5;
  S[s + S_Q + ${J('upperarm_l.abduct')}] = 1.1 + a; S[s + S_Q + ${J('upperarm_r.abduct')}] = 1.1 - a;
  setLR(s, ${pair('upperarm_*.forward')}, 0.25);
  setLR(s, ${pair('lowerarm_*.flex')}, 0.5 + rand() * 0.6);
  setLR(s, ${pair('radius_*.pronate')}, 0.0);
  setLR(s, ${pair('hand_*.flex')}, -0.4);
  setLR(s, ${pair('calf_*.flex')}, 0.05 + rand() * 0.15);
}
// Hands and knees with the palms flat: solved for this body so that knees, palms and fingers all rest on the ground
// (its arms are a little shorter than its hips stand high on the knees, so the shoulders sit just below the hips).
fn poseQuadruped(s: i32) {
  for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = 0.0; }
  let d = (rand() - 0.5) * 0.3;
  S[s + S_Q + ${J('thigh_l.flex')}] = 1.31 - d; S[s + S_Q + ${J('thigh_r.flex')}] = 1.31 + d;
  setLR(s, ${pair('calf_*.flex')}, 1.67 + (rand() - 0.5) * 0.12);
  setLR(s, ${pair('foot_*.dorsiflex')}, -0.6);
  setLR(s, ${pair('upperarm_*.abduct')}, 0.0);
  S[s + S_Q + ${J('upperarm_l.forward')}] = 1.20 + 0.5 * d; S[s + S_Q + ${J('upperarm_r.forward')}] = 1.20 - 0.5 * d;
  setLR(s, ${pair('lowerarm_*.flex')}, 0.05);
  setLR(s, ${pair('radius_*.pronate')}, -0.41);
  setLR(s, ${pair('hand_*.flex')}, -1.5);
}
fn posePronePush(s: i32) {
  for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = 0.0; }
  setLR(s, ${pair('thigh_*.twist')}, 0.18);
  setLR(s, ${pair('thigh_*.abduct')}, -0.05);
  setLR(s, ${pair('calf_*.flex')}, 0.08 + rand() * 0.12);
  setLR(s, ${pair('foot_*.dorsiflex')}, -0.40);
  setLR(s, ${pair('upperarm_*.abduct')}, -0.75 + (rand() - 0.5) * 0.16);
  setLR(s, ${pair('upperarm_*.forward')}, 0.45 + (rand() - 0.5) * 0.16);
  setLR(s, ${pair('upperarm_*.twist')}, -0.15);
  setLR(s, ${pair('lowerarm_*.flex')}, 1.35 + (rand() - 0.5) * 0.20);
  setLR(s, ${pair('radius_*.pronate')}, 0.45);
  setLR(s, ${pair('hand_*.flex')}, -0.90);
}
fn poseSupine(s: i32) {
  for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = 0.0; }
  setLR(s, ${pair('thigh_*.twist')}, 0.18);
  setLR(s, ${pair('thigh_*.abduct')}, -0.08);
  setLR(s, ${pair('calf_*.flex')}, 0.20 + rand() * 0.20);
  setLR(s, ${pair('foot_*.dorsiflex')}, -0.15);
  setLR(s, ${pair('clavicle_*.protract')}, 0.08);
  setLR(s, ${pair('upperarm_*.abduct')}, -1.25 + (rand() - 0.5) * 0.16);
  setLR(s, ${pair('upperarm_*.forward')}, -0.06 + (rand() - 0.5) * 0.14);
  setLR(s, ${pair('upperarm_*.twist')}, 0.12);
  setLR(s, ${pair('lowerarm_*.flex')}, 0.20 + rand() * 0.20);
  setLR(s, ${pair('radius_*.pronate')}, 0.35);
  setLR(s, ${pair('hand_*.flex')}, 0.0);
}
fn poseSitting(s: i32) {
  for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = 0.0; }
  setLR(s, ${pair('thigh_*.flex')}, 1.85 + (rand() - 0.5) * 0.12);
  setLR(s, ${pair('thigh_*.abduct')}, -0.24);
  setLR(s, ${pair('thigh_*.twist')}, 0.20);
  setLR(s, ${pair('calf_*.flex')}, 1.25 + (rand() - 0.5) * 0.16);
  setLR(s, ${pair('foot_*.dorsiflex')}, 0.15);
  S[s + S_Q + ${J('spine_01.flex')}] = 0.14; S[s + S_Q + ${J('spine_02.flex')}] = 0.12; S[s + S_Q + ${J('spine_03.flex')}] = 0.08;
  setLR(s, ${pair('upperarm_*.abduct')}, -1.10);
  setLR(s, ${pair('upperarm_*.forward')}, -0.10 + (rand() - 0.5) * 0.14);
  setLR(s, ${pair('lowerarm_*.flex')}, 0.25 + rand() * 0.15);
  setLR(s, ${pair('radius_*.pronate')}, 0.25);
  setLR(s, ${pair('hand_*.flex')}, -1.00);
}
fn posePlank(s: i32) {
  for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = 0.0; }
  setLR(s, ${pair('thigh_*.flex')}, 0.02 + (rand() - 0.5) * 0.10);
  setLR(s, ${pair('calf_*.flex')}, 0.04);
  setLR(s, ${pair('foot_*.dorsiflex')}, 0.40);
  setLR(s, ${pair('ball_*.extend')}, 0.8);
  setLR(s, ${pair('upperarm_*.abduct')}, 0.0);
  setLR(s, ${pair('upperarm_*.forward')}, 1.35 + (rand() - 0.5) * 0.10);
  setLR(s, ${pair('lowerarm_*.flex')}, 0.10);
  setLR(s, ${pair('radius_*.pronate')}, 0.0);
  setLR(s, ${pair('hand_*.flex')}, -1.15);
}
fn poseCrouch(s: i32, depth: f32) {
  setLR(s, ${pair('calf_*.flex')}, 0.10 + depth * 1.95);
  setLR(s, ${pair('thigh_*.flex')}, 0.05 + depth * 1.75);
  setLR(s, ${pair('foot_*.dorsiflex')}, min(0.42, 0.05 + depth * 0.45));
  S[s + S_Q + ${J('spine_01.flex')}] = depth * 0.12; S[s + S_Q + ${J('spine_02.flex')}] = depth * 0.12;
  setLR(s, ${pair('upperarm_*.forward')}, depth * 0.9);
}
fn startEpisode(e: i32) {
  let s = e * ST; let ep = e * E_STRIDE;
  let r = rand();
  var task = NTASK - 1;
  for (var k = NTASK - 1; k >= 0; k--) { if (r < tpCdf(k)) { task = k; } }
  let level = tpLevel(task);
  for (var k = 0; k < ST; k++) { S[s + k] = 0.0; }
  for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = Q_STAND[j]; }
  for (var g = 0; g < NG; g++) { S[s + S_ACT + g] = 0.01; S[s + S_TEXC + g] = 0.01; }
  let count = EP[ep + E_EPCOUNT];
  for (var k = 0; k < E_STRIDE; k++) { EP[ep + k] = 0.0; }
  EP[ep + E_EPCOUNT] = count + 1.0;
  EP[ep + E_TASK] = f32(task); EP[ep + E_LEVEL] = level; EP[ep + E_MAXSTEPS] = EP_STEPS[task];
  EP[ep + E_STOODAT] = -1.0; EP[ep + E_PUSHNEXT] = 99999.0; EP[ep + E_FRESH] = 1.0;
  var pitch = 0.0; var roll = 0.0; var goalDist = 0.0; var goalSpread = 0.0;
  var poseQuat = vec4f(0.0, 0.0, 0.0, 1.0);
  if (task == T_DRAG) {
    poseProne(s); pitch = 1.48 + (rand() - 0.5) * 0.1; roll = (rand() - 0.5) * 0.2;
    goalDist = 5.0; goalSpread = 0.15 + 1.2 * level; EP[ep + E_SPEED] = 0.3;
  } else if (task == T_CRAWL) {
    poseQuadruped(s); pitch = QUAD_PITCH;
    // A first crawl is slow: 0.2 m/s asked at the start, 0.5 at the top level (0.5 from the start was met by lunging).
    goalDist = 6.0; goalSpread = 0.15 + 1.2 * level; EP[ep + E_SPEED] = 0.2 + 0.3 * level;
    // Shoves from the side as it gets good (it fell off its hands and knees after a single slack tick in a test).
    EP[ep + E_PUSHMAX] = 90.0 * level; EP[ep + E_PUSHNEXT] = 50.0 + floor(rand() * 80.0);
  } else if (task == T_RISE) {
    if (tp.taskMode == MODE_RISE_CROUCH) {
      // Continuous reverse curriculum (L0: crouch/stand -> L0.33: frog -> L0.66: bear/downward-dog -> L1.0: pure quad -> stand!):
      EP[ep + E_MAXSTEPS] = 350.0;
      let lead = select(-1.0, 1.0, rand() < 0.5);
      let sLo = max(0.0, 3.6 - 3.9 * level);
      let forceQuad = level > 0.72 && rand() < 0.40 * clamp((level - 0.72) / 0.28, 0.0, 1.0);
      let sFloat = select(sLo + rand() * max(0.15, 4.4 - sLo), 0.0, forceQuad);
      let sA = clamp(i32(floor(sFloat)), 0, 4);
      let sB = min(5, sA + 1);
      let bt = clamp(sFloat - f32(sA), 0.0, 1.0);
      EP[ep + E_GOALX] = lead; EP[ep + E_GOALZ] = f32(clamp(sA + 1, 1, 5)); EP[ep + E_STARTDIST] = f32(sA); EP[ep + E_METRIC] = -1.0;
      if (sFloat < 0.02) {
        poseQuadruped(s); pitch = QUAD_PITCH;
      } else {
        for (var j = 0; j < NJ; j++) {
          let qm = mix(riseStartQ(sA, lead, j), riseStartQ(sB, lead, j), bt);
          S[s + S_Q + j] = clamp(qm + JOINT_SEEN[j] * (rand() - 0.5) * 0.06, Q_LO[j], Q_HI[j]);
        }
        pitch = mix(riseStartPitch(sA), riseStartPitch(sB), bt) + (rand() - 0.5) * 0.05;
        roll = (rand() - 0.5) * 0.04;
      }
    } else {
      // Full-chain simultaneous mix (level 0: 40% quad, 20% bear, 20% lunge, 20% crouch -> level 1: 85% quad, 5% each):
      let lead = select(-1.0, 1.0, rand() < 0.5);
      let qFrac = 0.40 + 0.45 * level;
      let u = rand();
      var s0 = 0;
      if (u >= qFrac) {
        let rem = (u - qFrac) / max(1e-4, 1.0 - qFrac);
        if (rem < 0.333) { s0 = 2; }
        else if (rem < 0.667) { s0 = 3; }
        else { s0 = 4; }
      }
      EP[ep + E_GOALX] = lead;
      EP[ep + E_GOALZ] = f32(s0 + 1);
      EP[ep + E_STARTDIST] = f32(s0);
      EP[ep + E_METRIC] = -1.0;
      if (s0 == 0) {
        poseQuadruped(s); pitch = QUAD_PITCH;
      } else {
        for (var j = 0; j < NJ; j++) {
          let q0 = riseGoalQ(s0, lead, j);
          let jit = JOINT_SEEN[j] * (rand() - 0.5) * 0.08;
          S[s + S_Q + j] = clamp(q0 + jit, Q_LO[j], Q_HI[j]);
        }
        pitch = RISE_PITCH[s0 - 1] + (rand() - 0.5) * 0.05;
        roll = (rand() - 0.5) * 0.04;
      }
    }
  } else if (task == T_STANDUP) {
    // Smooth reverse curriculum from standing down to every floor start + mid-fall arm-arrest starts:
    // (0=crouch, 1=sitting, 2=quadruped, 3=prone, 4=supine, 5=mid-fall arrest with free arms!)
    let pFall = 0.20 * clamp((level - 0.30) / 0.35, 0.0, 1.0);
    let pFloor = 0.42 * clamp((level - 0.50) / 0.40, 0.0, 1.0);
    let pQuad = 0.22 * clamp((level - 0.20) / 0.30, 0.0, 1.0);
    let pSit = mix(0.36 * clamp(level / 0.25, 0.0, 1.0), 0.16, clamp((level - 0.50) / 0.40, 0.0, 1.0));
    let u = rand();
    if (u < pFall) {
      // Mid-fall start: body tipping forward/sideways/backward with realistic momentum and arms FREE at sides
      // so the policy learns the natural human parachute reflex (reaching palms forward to cushion the fall,
      // protecting head/face, then pushing right back up to standing!).
      EP[ep + E_STARTDIST] = 5.0;
      poseCrouch(s, 0.04 + rand() * 0.14);
      let fDir = rand();
      if (fDir < 0.65) {
        pitch = 0.62 + rand() * 0.56;
        roll = (rand() - 0.5) * 0.24;
        S[s + S_V0 + 5] = 0.45 + rand() * 0.65;
        S[s + S_V0 + 0] = 1.2 + rand() * 1.1; // forward pitch rate
      } else if (fDir < 0.85) {
        pitch = -0.58 - rand() * 0.42;
        roll = (rand() - 0.5) * 0.24;
        S[s + S_V0 + 5] = -(0.35 + rand() * 0.45);
        S[s + S_V0 + 0] = -(1.0 + rand() * 0.9);
      } else {
        let sgn = select(-1.0, 1.0, rand() < 0.5);
        pitch = 0.25 + rand() * 0.35;
        roll = sgn * (0.58 + rand() * 0.42);
        S[s + S_V0 + 3] = sgn * (0.40 + rand() * 0.55);
        S[s + S_V0 + 2] = -sgn * (1.1 + rand() * 0.9);
      }
    } else if (u < pFall + 0.5 * pFloor) {
      EP[ep + E_STARTDIST] = 3.0;
      posePronePush(s);
      pitch = 1.54 + (rand() - 0.5) * 0.08; roll = (rand() - 0.5) * 0.12;
    } else if (u < pFall + pFloor) {
      EP[ep + E_STARTDIST] = 4.0;
      poseSupine(s);
      pitch = -1.52 + (rand() - 0.5) * 0.08; roll = (rand() - 0.5) * 0.16;
    } else if (u < pFall + pFloor + pQuad) {
      EP[ep + E_STARTDIST] = 2.0;
      poseQuadruped(s);
      pitch = QUAD_PITCH; roll = (rand() - 0.5) * 0.08;
    } else if (u < pFall + pFloor + pQuad + pSit) {
      EP[ep + E_STARTDIST] = 1.0;
      poseSitting(s);
      pitch = -0.22 + (rand() - 0.5) * 0.08; roll = (rand() - 0.5) * 0.08;
    } else {
      EP[ep + E_STARTDIST] = 0.0;
      let depth = 0.12 + rand() * (0.45 + 0.43 * clamp(level / 0.45, 0.0, 1.0));
      poseCrouch(s, depth);
      pitch = 0.27 * clamp((depth - 0.35) / 0.30, 0.0, 1.0);
    }
  } else if (task == T_POSE) {
    // Start in one pose of a human movement; the goal is the pose that movement reaches 0.2 s or 0.4 s later.
    // The time allowed is the movement's own time plus a second to settle on the last goal.
    // Start poses are drawn from the lowest poseLimit of the library (floor first; the ceiling rises with the level).
    let kth = min(i32(rand() * f32(tp.poseLimit)), i32(tp.poseLimit) - 1);
    let i = i32(POSES[kth * POSE_STRIDE + PL_ORDER]);
    let left = i32(POSES[i * POSE_STRIDE + PL_LEFT]);
    // Goals follow one another through the clip in the capture's own time (a goal every gap poses, 0.2 s each):
    // one goal in the first half of the level, then chains up to 5 s long, which is following the movement.
    let gap = min(left, 1 + i32(rand() * 2.0));
    let goals = clamp(1 + i32(rand() * (1.0 + 24.0 * max(0.0, level - 0.5) * 2.0)), 1, max(1, left / max(gap, 1)));
    EP[ep + E_GOALX] = f32(i + gap);            // pose task: library index of the present goal
    EP[ep + E_GOALZ] = f32(gap);                //            poses between goals
    EP[ep + E_SPEED] = f32(goals - 1);          //            goals still to come
    EP[ep + E_STARTDIST] = f32(gap * 10);       //            tick at which the next goal takes over
    let a = i * POSE_STRIDE; let b = (i + gap) * POSE_STRIDE;
    // It starts moving as the person was: joint rates and pelvis velocity of the capture.
    var d0 = 0.0; var w0 = 0.0;
    for (var j = 0; j < NJ; j++) {
      S[s + S_Q + j] = POSES[a + j]; S[s + S_QD + j] = clamp(POSES[a + PL_QD + j], -12.0, 12.0); EP[ep + E_GOALQ + j] = POSES[b + j];
      let d = POSES[b + j] - POSES[a + j]; d0 += TEACH_ON[j] * d * d; w0 += TEACH_ON[j];
    }
    for (var k = 0; k < 6; k++) { S[s + S_V0 + k] = POSES[a + PL_V0 + k]; }
    poseQuat = vec4f(POSES[a + PL_QUAT], POSES[a + PL_QUAT + 1], POSES[a + PL_QUAT + 2], POSES[a + PL_QUAT + 3]);
    let g = vec4f(POSES[b + PL_QUAT], POSES[b + PL_QUAT + 1], POSES[b + PL_QUAT + 2], POSES[b + PL_QUAT + 3]);
    let gUp = vec3f(2.0 * (g.x * g.y + g.w * g.z), 1.0 - 2.0 * (g.x * g.x + g.z * g.z), 2.0 * (g.y * g.z - g.w * g.x));
    let sUp = vec3f(2.0 * (poseQuat.x * poseQuat.y + poseQuat.w * poseQuat.z), 1.0 - 2.0 * (poseQuat.x * poseQuat.x + poseQuat.z * poseQuat.z), 2.0 * (poseQuat.y * poseQuat.z - poseQuat.w * poseQuat.x));
    EP[ep + E_GOALUP] = gUp.x; EP[ep + E_GOALUP + 1] = gUp.y; EP[ep + E_GOALUP + 2] = gUp.z;
    EP[ep + E_GOALH] = POSES[b + PL_H];
    for (var k = 0; k < 3; k++) { EP[ep + E_GOALV + k] = POSES[b + PL_V0 + 3 + k]; }
    EP[ep + E_H0] = abs(POSES[a + PL_H] - POSES[b + PL_H]);
    EP[ep + E_UP0] = dot(sUp, gUp);
    // A single goal is reached and held for a second; a chain is a movement, judged as it arrives at its last goal.
    let tail = select(50.0, 10.0, goals > 1);
    EP[ep + E_PUSHF] = tail;                    //            ticks allowed after the last goal's time
    EP[ep + E_MAXSTEPS] = f32(goals * gap) * 10.0 + tail;
    EP[ep + E_BEST] = 9.0;
    EP[ep + E_POSE0] = sqrt(d0 / w0) + 0.5 * (1.0 - clamp(EP[ep + E_UP0], -1.0, 1.0)) + EP[ep + E_H0];
    EP[ep + E_METRIC] = EP[ep + E_POSE0];   // in this task: the distance from the goal a tick ago
  } else if (task == T_ONEFOOT) {
    // Stand, then lift the commanded foot and hold, set it down, lift the other: the weight shift a step needs.
    poseCrouch(s, rand() * 0.06);
    pitch = (rand() - 0.5) * 0.06; roll = (rand() - 0.5) * 0.05;
    EP[ep + E_GOALX] = 0.0;                                   // foot to lift now: +1 left, -1 right, 0 both down
    EP[ep + E_GOALZ] = 30.0 + floor(rand() * 30.0);           // tick of the next change
    EP[ep + E_STARTDIST] = select(-1.0, 1.0, rand() < 0.5);   // the foot that lifts next
  } else if (task == T_STAND) {
    if (tp.taskMode == MODE_BRACE) {
      let sub = select(select(0, 1, rand() < 0.55), 2, rand() < 0.33);
      EP[ep + E_SPEED] = f32(sub);
      let pi0 = ACT_BRACE_DECK + sub;
      for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = clamp(mix(Q_STAND[j], ACT_Q[pi0 * NJ + j], 0.5) + JOINT_SEEN[j] * (rand() - 0.5) * 0.06, Q_LO[j], Q_HI[j]); }
      pitch = select(0.06, 0.14, sub == 1) + (rand() - 0.5) * 0.06; roll = (rand() - 0.5) * 0.06;
      EP[ep + E_PREVP + 3] = 0.02 + rand() * 0.025; // wave rad/tick (~1.0-2.2 rad/s)
      EP[ep + E_PREVP + 4] = rand() * 6.283;
      EP[ep + E_PREVP + 5] = (0.06 + 0.18 * level); // deck roll amp up to +-14 deg!
      EP[ep + E_PREVP + 6] = (0.04 + 0.12 * level); // deck pitch amp
      EP[ep + E_PUSHMAX] = 30.0 + 150.0 * level; EP[ep + E_PUSHNEXT] = 45.0 + floor(rand() * 65.0);
    } else if (tp.taskMode == MODE_EMOTE) {
      EP[ep + E_MAXSTEPS] = 260.0;
      poseCrouch(s, rand() * 0.06);
      pitch = (rand() - 0.5) * 0.06; roll = (rand() - 0.5) * 0.05;
      let eid = 1 + min(9, i32(rand() * 10.0));
      EP[ep + E_STARTDIST] = f32(eid);
      var pa = 0; var pb = 0; var freq = 0.0;
      if (eid == 1) { pa = 0; pb = 1; freq = 0.16; }       // wave
      else if (eid == 2) { pa = 2; pb = 3; freq = 0.14; }  // jig
      else if (eid == 3) { pa = 4; pb = 4; }               // bow
      else if (eid == 4) { pa = 5; pb = 5; }               // cheer
      else if (eid == 5) { pa = 6; pb = 7; freq = 0.18; }  // clap
      else if (eid == 6) { pa = 8; pb = 8; }               // salute
      else if (eid == 7) { pa = 9; pb = 9; }               // laugh
      else if (eid == 8) { pa = 10; pb = 10; }             // point
      else if (eid == 9) { pa = 11; pb = 11; }             // shrug
      else { pa = 12; pb = 12; }                           // facepalm
      EP[ep + E_PREVP] = f32(pa); EP[ep + E_PREVP + 1] = f32(pb); EP[ep + E_PREVP + 2] = freq;
      EP[ep + E_PUSHMAX] = 35.0 * level; EP[ep + E_PUSHNEXT] = 70.0 + floor(rand() * 80.0);
    } else if (tp.taskMode == MODE_HAUL) {
      EP[ep + E_MAXSTEPS] = 320.0;
      for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = clamp(mix(Q_STAND[j], ACT_Q[ACT_HAUL_A * NJ + j], 0.6) + JOINT_SEEN[j] * (rand() - 0.5) * 0.06, Q_LO[j], Q_HI[j]); }
      pitch = -0.05 + (rand() - 0.5) * 0.06; roll = (rand() - 0.5) * 0.05;
      EP[ep + E_PREVP + 2] = 60.0 + 150.0 * level; // real 60..210 N halyard/sheet rope tension!
      EP[ep + E_PREVP + 3] = 0.022 + rand() * 0.02; EP[ep + E_PREVP + 4] = rand() * 6.283;
      EP[ep + E_PREVP + 5] = 0.10 * level;
    } else if (tp.taskMode == MODE_TILLER) {
      EP[ep + E_MAXSTEPS] = 320.0;
      let helm = select(-1.0, 1.0, rand() < 0.5) * (0.35 + 0.65 * rand());
      let ti0 = select(ACT_TILLER_P, ACT_TILLER_S, helm >= 0.0);
      for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = clamp(mix(Q_STAND[j], ACT_Q[ti0 * NJ + j], 0.6) + JOINT_SEEN[j] * (rand() - 0.5) * 0.06, Q_LO[j], Q_HI[j]); }
      pitch = 0.06 + (rand() - 0.5) * 0.06; roll = 0.06 * helm;
      EP[ep + E_PREVP] = helm;
      EP[ep + E_PREVP + 3] = 40.0 + 115.0 * level; // real 40..155 N lateral rudder load!
      EP[ep + E_PREVP + 4] = 0.022 + rand() * 0.02; EP[ep + E_PREVP + 5] = rand() * 6.283;
      EP[ep + E_PREVP + 6] = 0.14 * level;
    } else if (tp.taskMode == MODE_SWORD) {
      EP[ep + E_MAXSTEPS] = 320.0;
      let startMix = select(0.7, 0.0, rand() < 0.50);
      for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = clamp(mix(Q_STAND[j], ACT_Q[ACT_SWORD0 * NJ + j], startMix) + JOINT_SEEN[j] * (rand() - 0.5) * 0.06, Q_LO[j], Q_HI[j]); }
      pitch = select(0.07, 0.02, startMix < 0.1) + (rand() - 0.5) * 0.05; roll = (rand() - 0.5) * 0.05;
      EP[ep + E_PREVP] = f32(ACT_SWORD0); EP[ep + E_PREVP + 1] = f32(ACT_SWORD0); EP[ep + E_PREVP + 2] = 0.0;
      EP[ep + E_PREVP + 3] = 35.0 + floor(rand() * 25.0); // next attack/parry switch tick
      EP[ep + E_PREVP + 4] = 0.02 + rand() * 0.02; EP[ep + E_PREVP + 5] = rand() * 6.283;
      EP[ep + E_PREVP + 6] = 0.12 * level; // ship boarding deck roll!
      EP[ep + E_PUSHMAX] = 40.0 + 120.0 * level; EP[ep + E_PUSHNEXT] = 40.0 + floor(rand() * 50.0); // blade-clash impulse!
    } else {
      poseCrouch(s, rand() * 0.12);
      pitch = (rand() - 0.5) * 0.10; roll = (rand() - 0.5) * 0.08;
      // Half of higher-level episodes begin with walking momentum (0.35..1.40 m/s) + stride offset so the standing
      // policy learns crisp 1-2 step walk-to-stop braking in addition to quiet balance and shove recovery!
      if (level > 0.10 && rand() < 0.50 * clamp((level - 0.05) / 0.45, 0.0, 1.0)) {
        let vFwd = (0.25 + 1.05 * rand()) * level;
        let vLat = (rand() - 0.5) * 0.40 * level;
        S[s + S_V0 + 5] = vFwd; S[s + S_V0 + 3] = vLat;
        let sd = select(-1.0, 1.0, rand() < 0.5);
        S[s + S_Q + J_THIGH_L] += sd * 0.22 * level; S[s + S_Q + J_THIGH_R] -= sd * 0.22 * level;
        S[s + S_Q + J_CALF_L] += max(0.0, sd) * 0.25 * level; S[s + S_Q + J_CALF_R] += max(0.0, -sd) * 0.25 * level;
        S[s + S_Q + J_ARM_FWD_L] -= sd * 0.18 * level; S[s + S_Q + J_ARM_FWD_R] += sd * 0.18 * level;
        pitch += 0.05 * level;
      }
      // Static Lisbon hill slopes (±7 deg) + rolling ship deck swells (±11 deg roll, ±5 deg pitch) at higher levels
      // so one pure 299-muscle standing policy stays planted on hills, quays, rolling decks, and walk-to-stop braking!
      if (level > 0.25 && rand() < 0.35 * clamp((level - 0.25) / 0.45, 0.0, 1.0)) {
        let sAmp = 0.125 * level; // up to ~7.1 deg hill slope
        EP[ep + E_PREVP] = (rand() - 0.5) * 2.0 * sAmp;
        EP[ep + E_PREVP + 1] = (rand() - 0.5) * 2.0 * sAmp;
      } else if (level > 0.35 && rand() < 0.30 * clamp((level - 0.35) / 0.45, 0.0, 1.0)) {
        EP[ep + E_PREVP + 3] = 0.018 + rand() * 0.022; // sea wave rad/tick (~0.14..0.32 Hz)
        EP[ep + E_PREVP + 4] = rand() * 6.283;
        EP[ep + E_PREVP + 5] = 0.19 * level; // up to ±11 deg ship roll
        EP[ep + E_PREVP + 6] = 0.09 * level; // up to ±5 deg ship pitch
      }
      EP[ep + E_PUSHMAX] = 20.0 + 160.0 * level; EP[ep + E_PUSHNEXT] = 50.0 + floor(rand() * 60.0);
    }
  } else {
    poseCrouch(s, rand() * 0.06);
    pitch = (rand() - 0.5) * 0.04; roll = (rand() - 0.5) * 0.04;
    goalDist = 30.0; goalSpread = 0.15 + 1.40 * level;
    if (tp.taskMode == MODE_RUN) {
      // Smooth walk->jog->run speed ramp from clean upright accelerate starts (plus optional GPU kinematic RSI
      // when KIN_REF_W > 0), climbing cleanly to 1.8..5.2 m/s jog+fast-run at L1.00.
      let spd = mix(1.45 + 0.65 * rand(), 1.80 + 3.40 * rand(), level);
      EP[ep + E_SPEED] = spd;
      goalSpread = 0.12 + 1.05 * level;
      if (KIN_REF_W > 0.0 && rand() < 0.35) {
        let p = min(KIN_PHASES - 1, i32(rand() * f32(KIN_PHASES)));
        let base = p * KIN_NJ;
        let qdScale = clamp(spd / 2.8, 0.55, 1.35);
        for (var k = 0; k < KIN_NJ; k++) {
          let j = KIN_J[k];
          S[s + S_Q + j] = clamp(KIN_RUN_Q[base + k] + (rand() - 0.5) * 0.04, Q_LO[j], Q_HI[j]);
          S[s + S_QD + j] = clamp(KIN_RUN_QD[base + k] * qdScale, -8.0, 8.0);
        }
        pitch = clamp(KIN_RUN_PITCH[p], -0.10, 0.22) + (rand() - 0.5) * 0.04;
        S[s + S_V0 + 5] = spd * 0.78;
      } else {
        let sd = select(-1.0, 1.0, rand() < 0.5);
        S[s + S_Q + J_THIGH_L] += sd * 0.04; S[s + S_Q + J_THIGH_R] -= sd * 0.04;
      }
      EP[ep + E_PUSHMAX] = 65.0 * level; EP[ep + E_PUSHNEXT] = 90.0 + floor(rand() * 80.0);
    } else if (tp.taskMode == MODE_CARRY) {
      for (var j = 0; j < NJ; j++) { if (UPPER_JOINT[j] > 0.5) { S[s + S_Q + j] = ACT_Q[ACT_CARRY * NJ + j]; } }
      EP[ep + E_SPEED] = 0.45 + rand() * (0.35 + 0.45 * level);
      EP[ep + E_PREVP + 7] = 60.0 + 130.0 * level; // 6..19.4 kg real crate weight in hands!
      EP[ep + E_PUSHMAX] = 55.0 * level; EP[ep + E_PUSHNEXT] = 90.0 + floor(rand() * 80.0);
    } else {
      let spd = 0.50 + rand() * (0.35 + 0.75 * level);
      EP[ep + E_SPEED] = spd;
      if (KIN_REF_W > 0.0 && rand() < 0.35) {
        let p = min(KIN_PHASES - 1, i32(rand() * f32(KIN_PHASES)));
        let base = p * KIN_NJ;
        let qdScale = clamp(spd / 1.25, 0.45, 1.25);
        for (var k = 0; k < KIN_NJ; k++) {
          let j = KIN_J[k];
          S[s + S_Q + j] = clamp(KIN_WALK_Q[base + k] + (rand() - 0.5) * 0.04, Q_LO[j], Q_HI[j]);
          S[s + S_QD + j] = clamp(KIN_WALK_QD[base + k] * qdScale, -6.0, 6.0);
        }
        pitch = clamp(KIN_WALK_PITCH[p], -0.10, 0.16) + (rand() - 0.5) * 0.04;
        S[s + S_V0 + 5] = spd * 0.78;
      } else {
        let sd = select(-1.0, 1.0, rand() < 0.5);
        S[s + S_Q + J_THIGH_L] += sd * 0.04;
        S[s + S_Q + J_THIGH_R] -= sd * 0.04;
      }
      EP[ep + E_PUSHMAX] = 75.0 * level; EP[ep + E_PUSHNEXT] = 80.0 + floor(rand() * 80.0);
    }
  }
  let yaw = (rand() - 0.5) * 6.28;
  let cy = cos(yaw * 0.5); let sy = sin(yaw * 0.5); let cp = cos(pitch * 0.5); let sp = sin(pitch * 0.5); let cr = cos(roll * 0.5); let sr = sin(roll * 0.5);
  var q = normalize(vec4f(cy * sp * cr + sy * cp * sr, sy * cp * cr - cy * sp * sr, cy * cp * sr - sy * sp * cr, cy * cp * cr + sy * sp * sr));
  if (task == T_POSE) { q = normalize(poseQuat); }
  S[s + S_QUAT] = q.x; S[s + S_QUAT + 1] = q.y; S[s + S_QUAT + 2] = q.z; S[s + S_QUAT + 3] = q.w;
  S[s + S_POS + 1] = 1.0;
  S[s + S_FRESH] = 1.0;
  let up = 1.0 - 2.0 * (q.x * q.x + q.z * q.z);
  var f = vec2f(2.0 * (q.x * q.y - q.w * q.z), 2.0 * (q.y * q.z + q.w * q.x));
  if (up > 0.6) { f = vec2f(2.0 * (q.x * q.z + q.w * q.y), 1.0 - 2.0 * (q.x * q.x + q.y * q.y)); }
  let fl = length(f);
  if (fl > 1e-6) { f /= fl; } else { f = vec2f(0.0, 1.0); }
  if (goalDist > 0.0) {
    let a = (rand() - 0.5) * 2.0 * goalSpread;
    let d = vec2f(f.x * cos(a) - f.y * sin(a), f.x * sin(a) + f.y * cos(a));
    EP[ep + E_HASGOAL] = 1.0; EP[ep + E_GOALX] = d.x * goalDist; EP[ep + E_GOALZ] = d.y * goalDist; EP[ep + E_STARTDIST] = goalDist;
  }
  // Spawn-aligned world frames for physical rail/mast/rope/tiller actions (f = forward XZ, lat = left XZ):
  let lat = vec2f(f.y, -f.x);
  if (task == T_STAND && tp.taskMode == MODE_BRACE) {
    let sub = i32(EP[ep + E_SPEED] + 0.5);
    if (sub == 1) {
      // Ship rail / market counter placed 0.34 m directly ahead at waist height 0.96..1.04 m!
      EP[ep + E_HASGOAL] = 1.0; EP[ep + E_GOALX] = f.x * 0.34; EP[ep + E_GOALZ] = f.y * 0.34;
      EP[ep + E_PREVP] = -f.x; EP[ep + E_PREVP + 1] = -f.y; EP[ep + E_PREVP + 2] = 0.94 + rand() * 0.10;
    } else if (sub == 2) {
      // Vertical mast/shroud placed 0.30 m ahead and 0.08 m left!
      EP[ep + E_HASGOAL] = 1.0; EP[ep + E_GOALX] = f.x * 0.30 + lat.x * 0.08; EP[ep + E_GOALZ] = f.y * 0.30 + lat.y * 0.08;
      EP[ep + E_PREVP] = -f.x; EP[ep + E_PREVP + 1] = -f.y; EP[ep + E_PREVP + 2] = 0.08 + rand() * 0.10;
    }
  } else if (task == T_STAND && tp.taskMode == MODE_HAUL) {
    EP[ep + E_HASGOAL] = 1.0; EP[ep + E_GOALX] = f.x * 4.0; EP[ep + E_GOALZ] = f.y * 4.0;
    EP[ep + E_PREVP] = f.x; EP[ep + E_PREVP + 1] = f.y;
  } else if (task == T_STAND && tp.taskMode == MODE_TILLER) {
    EP[ep + E_PREVP + 1] = lat.x; EP[ep + E_PREVP + 2] = lat.y;
  }
  for (var k = 0; k < ACT; k++) { FA[e * 2 * ACT + ACT + k] = ${spec.directMuscle ? '-0.8' : '0.0'}; }
}
fn criticAt(e: i32) -> f32 {
  var x: array<f32, ${G.OBS}>; var xm: array<f32, ${G.OBS}>;
  packObs(e, &x);
  for (var i = 0; i < OBS; i++) { let v = (x[i] - P[P_MEAN + i]) * P[P_INVSTD + i]; x[i] = select(0.0, clamp(v, -5.0, 5.0), abs(v) < 1e30); }
  for (var i = 0; i < OBS; i++) { xm[i] = x[OBS_MIDX[i]] * OBS_MSGN[i]; }
  var h1: array<f32, ${G.H1}>; var h2: array<f32, ${G.H2}>;
  return 0.5 * (criticFwd(&x, &h1, &h2) + criticFwd(&xm, &h1, &h2));
}
@compute @workgroup_size(64) fn score(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= tp.count) { return; }
  let e = i32(gid.x);
  let o = e * OU; let ep = e * E_STRIDE;
  rs = pcg(pcg(tp.seed ^ (tp.tick * 0x9E3779B9u)) ^ (gid.x * 0x85EBCA6Bu + 0x27D4EB2Fu));
  let task = i32(EP[ep + E_TASK]);
  let pos = ob3(o + O_POS);
  let sl = episodeSlope(ep);
  let groundAt = sl.x * pos.x + sl.y * pos.z;
  let up = O[o + O_R + 4]; let faceDown = -O[o + O_R + 5];
  let pelvisH = pos.y - groundAt;
  let thoraxH = O[o + O_PW + B_THORAX * 3 + 1] - groundAt; let headH = O[o + O_PW + B_HEAD * 3 + 1] - groundAt;
  let cv = ob3(o + O_COMV);
  let spd = length(cv.xz);
  let footF = O[o + O_F] + O[o + O_F + 1]; let palmF = O[o + O_F + 2] + O[o + O_F + 3];
  let backF = O[o + O_F + 4]; let otherF = O[o + O_F + 5];
  var effort = 0.0; var legN = 0.0; var qdN = 0.0; var qdBody = 0.0; var rate = 0.0; var limN = 0.0; var nSeen = 0.0;
  for (var j = 0; j < NJ; j++) {
    let seen = JOINT_SEEN[j];
    let t = clamp(O[o + O_TAU + j] / TEACH_CAP[j], -2.0, 2.0); effort += t * t; legN += LEG_JOINT[j] * t * t;
    let qdj = O[o + O_QD + j];
    let v = qdj / 12.0; qdN += v * v;
    let vb = clamp(qdj / 2.5, -3.0, 3.0); qdBody += seen * vb * vb; nSeen += seen;
    let half = 0.5 * (Q_HI[j] - Q_LO[j]); let mid = 0.5 * (Q_HI[j] + Q_LO[j]);
    let ex = abs(O[o + O_Q + j] - mid) - 0.96 * half;
    if (ex > 0.0) { limN += ex * ex; }
  }
  for (var k = 0; k < ACT; k++) {
    let d = FA[e * 2 * ACT + k] - FA[e * 2 * ACT + ACT + k];
    let w = ${spec.directMuscle ? '1.0' : 'select(1.0, JOINT_SEEN[min(k, NJ - 1)], k < NJ)'};
    rate += w * d * d;
    FA[e * 2 * ACT + ACT + k] = FA[e * 2 * ACT + k];
  }
  effort /= f32(NJ); legN /= 14.0; qdN /= f32(NJ); qdBody /= max(nSeen, 1.0); rate /= ${spec.directMuscle ? 'f32(ACT)' : '(max(nSeen, 1.0) + 1.0)'};
  let stiff = ${spec.directMuscle ? '0.0' : 'clamp(1.0 + 0.75 * FA[e * 2 * ACT + NJ], 0.25, 1.75)'};
  // Common costs: muscle effort, minimum-jerk command smoothness, joints pressed into their end stops, and weight on backs of hands.
  var pen = 0.25 * effort + 1.10 * rate + 2.0 * min(1.0, limN) + 0.01 * stiff + 0.5 * min(1.0, backF / (0.08 * WEIGHT));
  var toward = 0.0; var dist = 1.0;
  var gdir = vec2f(0.0, 1.0);
  if (EP[ep + E_HASGOAL] > 0.5) {
    let g = vec2f(EP[ep + E_GOALX] - pos.x, EP[ep + E_GOALZ] - pos.z);
    dist = max(length(g), 1e-6);
    gdir = g / dist;
    toward = dot(cv.xz, gdir);
    EP[ep + E_PROGRESS] = EP[ep + E_STARTDIST] - dist;
  }
  let speed = EP[ep + E_SPEED];
  let footL = O[o + O_FLAGS] > 0.5; let footR = O[o + O_FLAGS + 1] > 0.5; let palmL = O[o + O_FLAGS + 2] > 0.5; let palmR = O[o + O_FLAGS + 3] > 0.5;
  let feet = select(0.0, 0.5, footL) + select(0.0, 0.5, footR);
  let palms = select(0.0, 0.5, palmL) + select(0.0, 0.5, palmR);
  var r = 0.0; var fell = false;
  if (task == T_DRAG) {
    let face = clamp(faceDown, 0.0, 1.0);
    // Paid only for travelling toward the goal face down (nothing for lying still); more when the palms carry it.
    r = 2.0 * clamp(toward / speed, -0.3, 1.0) * face * (1.0 + 0.25 * palms) - 0.5 * min(1.0, legN * 3.0);
    pen += 0.05 * qdN;
    EP[ep + E_METRIC] += toward; EP[ep + E_METRICN] += 1.0;
  } else if (task == T_CRAWL) {
    let face = clamp((faceDown - 0.2) / 0.5, 0.0, 1.0);
    let hT = THIGH_LEN + 0.03;
    let rH = clamp((pelvisH - 0.13) / (hT - 0.13), 0.0, 1.0) - clamp((pelvisH - hT - 0.08) / 0.15, 0.0, 1.0);
    let tH = clamp((thoraxH - 0.13) / (hT - 0.13), 0.0, 1.0) - clamp((thoraxH - hT - 0.12) / 0.15, 0.0, 1.0);
    let lv = (pelvisH - thoraxH) / 0.10;
    let kneeL = ob3(o + O_PW + B_KNEE_L * 3); let kneeR = ob3(o + O_PW + B_KNEE_R * 3);
    let kneeLow = clamp(1.0 - (max(kneeL.y, kneeR.y) - 0.12) / 0.15, 0.0, 1.0);
    let headUp = clamp((headH - thoraxH + 0.05) / 0.15, 0.0, 1.0);
    let hx = vec2f(O[o + O_R + 1], O[o + O_R + 7]); let hn = length(hx);
    let heading = clamp(dot(hx, gdir) / max(hn, 1e-4), 0.0, 1.0);
    let hdir = hx / max(hn, 1e-4);
    // Keep hands under or ahead of the shoulders (mirroring knee tuck under the hips) so the torso never rides past
    // planted hands and faceplants at t = 2.5 s.
    let hShL = dot((ob3(o + O_PW + B_HAND_L * 3) - ob3(o + O_PW + B_SHOULDER_L * 3)).xz, hdir);
    let hShR = dot((ob3(o + O_PW + B_HAND_R * 3) - ob3(o + O_PW + B_SHOULDER_R * 3)).xz, hdir);
    let handUnder = 0.5 * (clamp((hShL + 0.18) / 0.14, 0.0, 1.0) + clamp((hShR + 0.18) / 0.14, 0.0, 1.0));
    let posture = max(0.0, rH) * max(0.0, tH) * exp(-lv * lv) * kneeLow * (0.5 + 0.5 * headUp) * (0.45 + 0.55 * handUnder);
    let dHv = ob3(o + O_PW + B_HAND_L * 3) - ob3(o + O_PW + B_HAND_R * 3); let dKv = kneeL - kneeR;
    let diag = clamp(-dot(dHv.xz, gdir) * dot(dKv.xz, gdir) / 0.02, 0.0, 1.0);
    // Paid for the end results: being up on hands and knees with the trunk level, and travelling toward the goal
    // that way (nothing for travel or for lying flat off the hands and knees).
    // ... and, graded from the first try, for how nearly its joints are in the posture it is shown (hips, knees,
    // shoulders, elbows, wrists, spine: the joints the muscle layer steers, less toes and fingers).
    var qe = 0.0; var qw = 0.0;
    for (var j = 0; j < NJ; j++) { let d = Q_QUAD[j] - O[o + O_Q + j]; qe += TEACH_ON[j] * d * d; qw += TEACH_ON[j]; }
    let like = exp(-6.0 * qe / qw);
    // The hand that bears weight lies flat: fingertips as low as the wrist (it had been propping on the heel of the
    // palm with the wrist jammed back and the fingers in the air).
    // Hand placed: the heel of the palm down (wrist within 4.5 cm of the ground) and the fingers down, flat or
    // arched alike (owner: "It should reward fingertips or flat fingers down. Not prefer fingertips."; and earlier
    // "walking on fingertips would be weird"). Fingers count as down when the last finger joint is within 4.5 cm of
    // the ground: that is so with the finger lying flat (about 1 cm) and with it arched onto its tip (3-4 cm).
    let heelL = O[o + O_PW + B_HAND_L * 3 + 1] < 0.045; let heelR = O[o + O_PW + B_HAND_R * 3 + 1] < 0.045;
    let downL = clamp((0.065 - O[o + O_PW + B_TIP_L * 3 + 1]) / 0.02, 0.0, 1.0); let downR = clamp((0.065 - O[o + O_PW + B_TIP_R * 3 + 1]) / 0.02, 0.0, 1.0);
    let flat = 0.5 * (select(0.0, downL, palmL && heelL) + select(0.0, downR, palmR && heelR));
    // Knees kept under the hips rather than a leg trailing out behind.
    let kL = length((kneeL - pos).xz); let kR = length((kneeR - pos).xz);
    let tuck = 0.5 * (clamp(1.0 - (kL - 0.22) / 0.20, 0.0, 1.0) + clamp(1.0 - (kR - 0.22) / 0.20, 0.0, 1.0));
    // Head end pointing where it is going (hx/heading/hdir computed above).
    // Travel counts head first only, and only while facing the goal: to reach a goal off to one side it has to turn
    // toward it and then go (paid for closing on the goal by any route, it sometimes went sideways like a crab).
    let ahead = dot(cv.xz, hdir); let sideways = abs(cv.x * hdir.y - cv.z * hdir.x);
    // Rhythm: the hands take turns. Each time the leading hand changes over it is paid, in full when the knees are
    // the other way round at that moment (left hand forward with right knee forward) and the change did not come
    // on the heels of the last one. Both hands off the floor together is charged.
    let handLead = dot((ob3(o + O_PW + B_HAND_L * 3) - ob3(o + O_PW + B_HAND_R * 3)).xz, hdir);
    let kneeLead = dot((kneeL - kneeR).xz, hdir);
    // Stepping, measured over the ground: how fast each hand and each knee is travelling head-first this tick
    // (0 planted .. 1 stepping). A crawl walks: one hand goes forward with the opposite knee while the other hand
    // and knee stay planted. Both hands at once, or both knees at once (dragged along as a pair), is charged and
    // earns less travel. (Scoring the lead between the hands instead was satisfied by a two-handed shuffle: both
    // hands stepped together 25% of the time and alone 23%, the knees together 64%.)
    let pHL = ob3(o + O_PW + B_HAND_L * 3).xz; let pHR = ob3(o + O_PW + B_HAND_R * 3).xz;
    var sHL = 0.0; var sHR = 0.0; var sKL = 0.0; var sKR = 0.0;
    if (EP[ep + E_STEP] > 0.5) {
      sHL = clamp((dot(pHL - vec2f(EP[ep + E_PREVP], EP[ep + E_PREVP + 1]), hdir) / 0.02 - 0.08) / 0.15, 0.0, 1.0);
      sHR = clamp((dot(pHR - vec2f(EP[ep + E_PREVP + 2], EP[ep + E_PREVP + 3]), hdir) / 0.02 - 0.08) / 0.15, 0.0, 1.0);
      sKL = clamp((dot(kneeL.xz - vec2f(EP[ep + E_PREVP + 4], EP[ep + E_PREVP + 5]), hdir) / 0.02 - 0.08) / 0.15, 0.0, 1.0);
      sKR = clamp((dot(kneeR.xz - vec2f(EP[ep + E_PREVP + 6], EP[ep + E_PREVP + 7]), hdir) / 0.02 - 0.08) / 0.15, 0.0, 1.0);
    }
    EP[ep + E_PREVP] = pHL.x; EP[ep + E_PREVP + 1] = pHL.y; EP[ep + E_PREVP + 2] = pHR.x; EP[ep + E_PREVP + 3] = pHR.y;
    EP[ep + E_PREVP + 4] = kneeL.x; EP[ep + E_PREVP + 5] = kneeL.z; EP[ep + E_PREVP + 6] = kneeR.x; EP[ep + E_PREVP + 7] = kneeR.z;
    let together = max(sHL * sHR, sKL * sKR);
    let pairStep = sHL * sKR * (1.0 - sHR) * (1.0 - sKL) + sHR * sKL * (1.0 - sHL) * (1.0 - sKR);
    let singleHand = sHL * (1.0 - sHR) + sHR * (1.0 - sHL);
    let stride = (0.75 * pairStep + 0.25 * singleHand - 0.35 * (sHL * sHR + sKL * sKR)) * posture * face;
    // A shuffle (the front hand steps out, the back hand steps up to it and never past) earns that pay too, but it
    // keeps one hand ahead on average. So the lead of the hands, and of the knees, averaged over about a second is
    // charged; taking turns averages to nothing.
    EP[ep + E_AIRL] = 0.98 * EP[ep + E_AIRL] + 0.02 * handLead; EP[ep + E_AIRR] = 0.98 * EP[ep + E_AIRR] + 0.02 * kneeLead;
    let oneSided = (0.35 * min(1.0, abs(EP[ep + E_AIRL]) / 0.10) + 0.25 * min(1.0, abs(EP[ep + E_AIRR]) / 0.10)) * posture;
    // Travel itself earns most only when the hands (and knees) are taking turns: down to a quarter while one stays
    // 12 cm or more ahead on average. (The charge alone moved a fast, stable hobble one centimetre in 120 updates.)
    let taking = 1.0 - 0.75 * max(min(1.0, abs(EP[ep + E_AIRL]) / 0.12), 0.6 * min(1.0, abs(EP[ep + E_AIRR]) / 0.12));
    let bothUp = select(0.0, 0.3, !palmL && !palmR) * posture;
    // Net ground progress ratio (prevents 1 Hz rocking in place on planted hands/knees from farming speed/posture rewards!)
    let moveC = clamp(EP[ep + E_PROGRESS] / (0.02 * EP[ep + E_STEP] * max(speed, 0.2) + 0.15), 0.0, 1.0);
    let staticGate = 0.15 + 0.85 * moveC;
    // Sawtooth-proof conservative travel reward: positive speed capped at 1.0 (gated by posture/heading/alternating),
    // negative speed NEVER clipped to -0.3 (and never shrunk by posture), making any zero-net oscillation <= 0!
    let vNorm = clamp(ahead / speed, -6.0, 1.0);
    let travelR = select(4.00 * vNorm, 4.00 * vNorm * face * posture * heading * heading * (1.0 + 0.10 * palms) * taking * (1.0 - 0.6 * together), vNorm > 0.0);
    r = (0.15 * posture + staticGate * (0.12 * like + 0.45 * posture * (0.6 + 0.4 * tuck) + 0.20 * flat * posture + 0.25 * heading * posture)) * face + 1.00 * stride - bothUp - oneSided
      + travelR
      - 0.4 * min(1.0, max(0.0, sideways - 0.15) / 0.25) * posture;   // some sideways drift is free while it works out how to move
    // Down on the floor ends the try (travel paid in any face-down posture was earned by diving off the hands and
    // knees and lying there; the time is better spent on the first second, staying up).
    // ... but only once it has stayed down 0.8 s: a touch it pushes back up from is part of learning to stay up.
    if (pelvisH < 0.26 || thoraxH < 0.24 || headH < 0.22) { EP[ep + E_STOODSTEPS] += 1.0; } else { EP[ep + E_STOODSTEPS] = 0.0; }
    fell = EP[ep + E_STOODSTEPS] >= 40.0;
    pen += 0.05 * qdN;
    EP[ep + E_METRIC] += toward * select(0.0, 1.0, pelvisH > 0.28 && thoraxH > 0.28 && kneeLow > 0.5 && headH > thoraxH - 0.10 && heading > 0.7); EP[ep + E_METRICN] += 1.0;   // counted only head first
  } else if (task == T_RISE) {
    let stage = i32(EP[ep + E_GOALZ]);
    let lead = EP[ep + E_GOALX];
    let hh = clamp((headH - 0.15) / (STAND_HEAD - 0.15), 0.0, 1.0);
    let ph = clamp((pelvisH - 0.10) / (STAND_Y * 0.97 - 0.10), 0.0, 1.0);
    let upr = clamp(up, 0.0, 1.0);
    let uprAll = clamp((up + 0.20) / 1.20, 0.0, 1.0);
    let collapsed = headH < RISE_HEAD_FALL || thoraxH < RISE_THORAX_FALL || (stage >= 4 && pelvisH < RISE_DROP_PELV);
    // Zero camping jackpot on knees (stage 1..2 earns ~+7 total vs -0.5 fall); steep monotonic reward ladder for
    // lifting knees off floor (bear ~+90), loading feet + centering COM (lunge/crouch ~+145), and quiet stand (~+250)!
    let support = 0.25 * (ob3(o + O_PW + B_FOOT_L * 3).xz + ob3(o + O_PW + B_FOOT_R * 3).xz + ob3(o + O_PW + B_BALL_L * 3).xz + ob3(o + O_PW + B_BALL_R * 3).xz);
    let off = length(ob3(o + O_COM).xz - support);
    let kneeLift = 0.5 * (clamp((O[o + O_PW + B_KNEE_L * 3 + 1] - 0.08) / 0.14, 0.0, 1.0) + clamp((O[o + O_PW + B_KNEE_R * 3 + 1] - 0.08) / 0.14, 0.0, 1.0));
    let footShare = clamp(footF / (0.65 * WEIGHT), 0.0, 1.0);
    let comBack = exp(-(off * off) / 0.25);
    let comOver = exp(-(off * off) / 0.0144);
    r = select(0.14, 0.0, collapsed)
      + 0.55 * max(0.0, f32(stage - 2))
      + 0.35 * hh + 0.35 * ph + 0.45 * uprAll
      + 0.70 * footShare + 0.70 * kneeLift * (0.35 + 0.65 * footShare)
      + 0.70 * comBack * footShare + 0.60 * comOver * footShare;
    // Gentle potential-based waypoint hint (never forces rigid joint matching over natural lunge/downward-dog).
    if (stage <= 4) {
      var se = 0.0; var sw = 0.0;
      for (var j = 0; j < NJ; j++) { let d = riseGoalQ(stage, lead, j) - O[o + O_Q + j]; se += TEACH_ON[j] * d * d; sw += TEACH_ON[j]; }
      let rms = sqrt(se / sw);
      let gup = riseGoalUp(stage, lead);
      let upDot = O[o + O_R + 3] * gup.x + O[o + O_R + 4] * gup.y + O[o + O_R + 5] * gup.z;
      let err = rms + 0.5 * (1.0 - clamp(upDot, -1.0, 1.0)) + abs(pelvisH - riseGoalH(stage));
      r += select(2.5 * (EP[ep + E_METRIC] - err), 0.0, EP[ep + E_METRIC] < 0.0) + 0.08 * exp(-4.0 * err * err);
      EP[ep + E_METRIC] = err;
    } else if (ph > 0.9 && upr > 0.9) {
      // Finished quiet stand: strictly the highest steady payout in the episode, with Q_STAND likeness matching standup.
      var se = 0.0; var sw = 0.0;
      for (var j = 0; j < NJ; j++) { let d = Q_STAND[j] - O[o + O_Q + j]; se += TEACH_ON[j] * d * d; sw += TEACH_ON[j]; }
      r += (1.40 + 0.45 * exp(-4.0 * se / sw)) * exp(-3.0 * spd * spd) * exp(-(otherF + palmF) / (0.05 * WEIGHT));
    }
    // State-triggered monotonic stage advancement (tiny +0.3 for free tucked, huge +4.0 for knees-off bear/lunge/crouch).
    let ballLY = O[o + O_PW + B_BALL_L * 3 + 1]; let ballRY = O[o + O_PW + B_BALL_R * 3 + 1];
    let kneeLY = O[o + O_PW + B_KNEE_L * 3 + 1]; let kneeRY = O[o + O_PW + B_KNEE_R * 3 + 1];
    var advanced = false;
    if (stage == 1 && ballLY < RISE_BALL_DOWN && ballRY < RISE_BALL_DOWN && kneeLY < RISE_KNEE_DOWN && kneeRY < RISE_KNEE_DOWN && pelvisH > RISE_TUCK_PELV && thoraxH > RISE_TUCK_THORAX) { advanced = true; }
    else if (stage == 2 && kneeLY > RISE_KNEES_UP && kneeRY > RISE_KNEES_UP && footF > 0.25 * WEIGHT && pelvisH > RISE_KNEEL_PELV) { advanced = true; }
    else if (stage == 3 && kneeLY > RISE_KNEE_DOWN && kneeRY > RISE_KNEE_DOWN && footF > 0.50 * WEIGHT && up > 0.35 && pelvisH > RISE_TUCK_PELV) { advanced = true; }
    else if (stage == 4 && kneeLY > RISE_KNEES_UP && kneeRY > RISE_KNEES_UP && footF > 0.70 * WEIGHT && (otherF + palmF) < 0.08 * WEIGHT && up > 0.75 && pelvisH > RISE_KNEEL_PELV) { advanced = true; }
    if (advanced) {
      r += select(4.0, 0.3, stage == 1);
      EP[ep + E_GOALZ] = f32(stage + 1);
      EP[ep + E_METRIC] = -1.0;
    }
    // Trunk back-arch & lurch penalties apply only once upright (stage >= 4) so quadruped/bear neck extension isn't penalized!
    var back = 0.0;
    for (var k = 0; k < 8; k++) { back += max(0.0, -O[o + O_Q + J_BACK[k]]); }
    pen += select(0.0, 0.15 * clamp((spd - 0.3) / 0.5, 0.0, 1.0) + 0.30 * clamp((back - 0.17) / 0.5, 0.0, 1.0), stage >= 4)
      + 0.15 * qdN;
    // Collapse termination after 0.5 s down (brief tap and recovery is allowed).
    if (collapsed) { EP[ep + E_AIRL] += 1.0; } else { EP[ep + E_AIRL] = 0.0; }
    fell = EP[ep + E_AIRL] >= 25.0;
    if (tp.taskMode == MODE_RISE_CROUCH) {
      // Full-body reverse-curriculum rise-to-stand: reward reaching and holding quiet Q_STAND cleanly from any depth!
      let isStandRC = ph > 0.88 && upr > 0.90 && spd < 0.40 && (otherF + palmF) < 0.06 * WEIGHT;
      if (isStandRC) {
        var seS = 0.0; var swS = 0.0;
        for (var j = 0; j < NJ; j++) { let d = Q_STAND[j] - O[o + O_Q + j]; seS += TEACH_ON[j] * d * d; swS += TEACH_ON[j]; }
        r += (2.40 + 0.60 * exp(-4.0 * seS / max(swS, 1.0))) * exp(-2.5 * spd * spd);
        EP[ep + E_STOODSTEPS] += 1.0;
        if (EP[ep + E_STOODSTEPS] >= 20.0 && EP[ep + E_STOODAT] < 0.0) { EP[ep + E_STOODAT] = EP[ep + E_STEP]; r += 8.0; }
      } else { EP[ep + E_STOODSTEPS] = max(0.0, EP[ep + E_STOODSTEPS] - 0.5); }
    } else {
      let isStand = stage == 5 && ph > 0.9 && upr > 0.9 && spd < 0.35 && (otherF + palmF) < 0.05 * WEIGHT;
      if (isStand) {
        EP[ep + E_STOODSTEPS] += 1.0;
        if (EP[ep + E_STOODSTEPS] == 25.0 && EP[ep + E_STOODAT] < 0.0) { EP[ep + E_STOODAT] = EP[ep + E_STEP]; }
      } else { EP[ep + E_STOODSTEPS] = 0.0; }
    }
  } else if (task == T_STANDUP) {
    let hh = clamp((headH - 0.12) / (STAND_HEAD - 0.12), 0.0, 1.0);
    let ph = clamp((pelvisH - 0.10) / (STAND_Y * 0.97 - 0.10), 0.0, 1.0);
    let upr = clamp(up, 0.0, 1.0);
    let uprAll = clamp((up + 0.15) / 1.15, 0.0, 1.0);
    let isUp = ph > 0.88 && upr > 0.90;
    let footShare = clamp(footF / (0.60 * WEIGHT), 0.0, 1.0);
    let support = 0.25 * (ob3(o + O_PW + B_FOOT_L * 3).xz + ob3(o + O_PW + B_FOOT_R * 3).xz + ob3(o + O_PW + B_BALL_L * 3).xz + ob3(o + O_PW + B_BALL_R * 3).xz);
    let off = length(ob3(o + O_COM).xz - support);
    let comBroad = exp(-(off * off) / 0.0256);
    let comTight = exp(-(off * off) / 0.0064);
    // Pure physical fall-arrest & floor-to-standing outcome (zero arm pinning!):
    // - During mid-fall starts (startDist=5.0), strongly penalize smashing face/head/chest into the floor and reward
    //   reaching flat palms forward-downward to cushion impact (human parachute reflex!), then pushing up to standing.
    // - From prone, supine, sitting, quadruped, or crouch: lift head & pelvis monotonically, push off flat palms
    //   while low (NEVER backs of hands!), bring COM over loaded feet, and settle into quiet standing.
    let isMidFall = EP[ep + E_STARTDIST] > 4.5;
    let faceSafe = select(1.0, 0.15, headH < 0.25);
    let headImpactPen = select(0.0, 2.20 * clamp((0.28 - headH) / 0.14, 0.0, 1.0) + 1.10 * clamp((0.26 - thoraxH) / 0.12, 0.0, 1.0) * clamp(otherF / (0.15 * WEIGHT), 0.0, 1.0), isMidFall);
    let catchBonus = select(0.20, 0.55, isMidFall) * palms * (1.0 - ph) * faceSafe;
    r = 0.40 * hh + 0.35 * ph
      + 0.25 * uprAll * clamp((ph - 0.20) / 0.50, 0.0, 1.0)
      + catchBonus
      + 0.25 * feet * ph
      + (0.30 * comBroad + 0.35 * comTight) * footShare;
    var back = 0.0;
    for (var k = 0; k < 8; k++) { back += max(0.0, -O[o + O_Q + J_BACK[k]]); }
    pen += select(0.0, 0.15 * clamp((spd - 0.3) / 0.5, 0.0, 1.0) + 0.30 * clamp((back - 0.20) / 0.5, 0.0, 1.0), upr > 0.70)
      + 1.20 * min(1.0, backF / (0.05 * WEIGHT)) + headImpactPen;
    if (isUp) {
      var se = 0.0; var sw = 0.0;
      for (var j = 0; j < NJ; j++) { let d = Q_STAND[j] - O[o + O_Q + j]; se += TEACH_ON[j] * d * d; sw += TEACH_ON[j]; }
      r += (1.35 + 0.45 * exp(-4.0 * se / sw)) * exp(-3.0 * spd * spd) * exp(-(otherF + palmF) / (0.05 * WEIGHT));
    }
    pen += 0.15 * qdN;
    // Allow prone/supine/mid-fall (3.6s) and sitting (2.0s) starts to catch + push up cleanly before collapse timeout!
    let grace = select(select(0.0, 100.0, EP[ep + E_STARTDIST] > 0.5), 180.0, EP[ep + E_STARTDIST] > 2.5);
    let collapsed = EP[ep + E_STEP] >= grace && (headH < RISE_HEAD_FALL || thoraxH < RISE_THORAX_FALL);
    if (collapsed) { EP[ep + E_AIRL] += 1.0; } else { EP[ep + E_AIRL] = 0.0; }
    fell = EP[ep + E_AIRL] >= 25.0;
    if (isUp && spd < 0.35 && (otherF + palmF) < 0.05 * WEIGHT) {
      EP[ep + E_STOODSTEPS] += 1.0;
      if (EP[ep + E_STOODSTEPS] == 25.0 && EP[ep + E_STOODAT] < 0.0) { EP[ep + E_STOODAT] = EP[ep + E_STEP]; r += 6.0; }
    } else { EP[ep + E_STOODSTEPS] = 0.0; }
  } else if (task == T_POSE) {
    // Paid for resembling the goal pose: joint angles (the joints muscles can steer) and which way the pelvis faces.
    var se = 0.0; var sw = 0.0;
    for (var j = 0; j < NJ; j++) { let d = EP[ep + E_GOALQ + j] - O[o + O_Q + j]; se += TEACH_ON[j] * d * d; sw += TEACH_ON[j]; }
    let rms = sqrt(se / sw);
    let upDot = O[o + O_R + 3] * EP[ep + E_GOALUP] + O[o + O_R + 4] * EP[ep + E_GOALUP + 1] + O[o + O_R + 5] * EP[ep + E_GOALUP + 2];
    let facing = clamp(upDot, 0.0, 1.0);
    let hd = pelvisH - EP[ep + E_GOALH];
    // Travelling as the goal's pelvis travels (pelvis frame): a walk followed on the spot is not the walk.
    let dvel = vec3f(O[o + O_V0 + 3], O[o + O_V0 + 4], O[o + O_V0 + 5]) - vec3f(EP[ep + E_GOALV], EP[ep + E_GOALV + 1], EP[ep + E_GOALV + 2]);
    let err = rms + 0.5 * (1.0 - clamp(upDot, -1.0, 1.0)) + abs(hd) + 0.3 * min(length(dvel), 3.0);
    // Paid mostly for closing the distance to the goal this tick (the sum over an episode is how much closer it
    // got, whatever pose pair it drew: how far a pair starts apart is luck, and paying for it buries the learner
    // in noise), and a little for being there (0.1 rad off: 0.78 of that; 0.2: 0.37).
    r = select(5.0 * (EP[ep + E_METRIC] - err), 0.0, EP[ep + E_METRIC] < 0.0) + 0.25 * exp(-25.0 * rms * rms) * (0.3 + 0.7 * facing * facing) * (0.4 + 0.6 * exp(-(hd * hd) / 0.0144));
    EP[ep + E_METRIC] = err;
    pen += 0.02 * qdN;
    // Lost it: the pelvis has gone well further from the goal's height or facing than where it began.
    fell = abs(hd) > EP[ep + E_H0] + 0.25 || upDot < EP[ep + E_UP0] - 0.5;
    // Judged on the closest it comes once the movement's own time has passed (its 0.2 s a step).
    if (EP[ep + E_SPEED] < 0.5 && EP[ep + E_STEP] >= EP[ep + E_MAXSTEPS] - EP[ep + E_PUSHF] - 5.0) { EP[ep + E_BEST] = min(EP[ep + E_BEST], err); }
    // The next goal of the chain takes over on the capture's clock.
    if (EP[ep + E_SPEED] > 0.5 && EP[ep + E_STEP] + 1.0 >= EP[ep + E_STARTDIST]) {
      let gi = i32(EP[ep + E_GOALX]) + i32(EP[ep + E_GOALZ]); let b = gi * POSE_STRIDE;
      for (var j = 0; j < NJ; j++) { EP[ep + E_GOALQ + j] = POSES[b + j]; }
      let g = vec4f(POSES[b + PL_QUAT], POSES[b + PL_QUAT + 1], POSES[b + PL_QUAT + 2], POSES[b + PL_QUAT + 3]);
      let gUp = vec3f(2.0 * (g.x * g.y + g.w * g.z), 1.0 - 2.0 * (g.x * g.x + g.z * g.z), 2.0 * (g.y * g.z - g.w * g.x));
      EP[ep + E_GOALUP] = gUp.x; EP[ep + E_GOALUP + 1] = gUp.y; EP[ep + E_GOALUP + 2] = gUp.z;
      EP[ep + E_GOALH] = POSES[b + PL_H];
      for (var k = 0; k < 3; k++) { EP[ep + E_GOALV + k] = POSES[b + PL_V0 + 3 + k]; }
      EP[ep + E_H0] = abs(pelvisH - POSES[b + PL_H]);
      EP[ep + E_UP0] = O[o + O_R + 3] * gUp.x + O[o + O_R + 4] * gUp.y + O[o + O_R + 5] * gUp.z;
      EP[ep + E_GOALX] = f32(gi); EP[ep + E_SPEED] -= 1.0; EP[ep + E_STARTDIST] += EP[ep + E_GOALZ] * 10.0;
      EP[ep + E_METRIC] = -1.0;   // no pay or charge for the jump in distance when the goal changes
    }
  } else if (task == T_ONEFOOT) {
    fell = pelvisH < 0.55 * STAND_Y || up < 0.5;
    let lift = EP[ep + E_GOALX];
    let upr = clamp(up, 0.0, 1.0);
    let hd = (pelvisH - STAND_Y) / 0.06;
    let liftedF = select(O[o + O_F + 1], O[o + O_F], lift > 0.0); let stanceF = select(O[o + O_F], O[o + O_F + 1], lift > 0.0);
    let footLxz = 0.5 * (ob3(o + O_PW + B_FOOT_L * 3).xz + ob3(o + O_PW + B_BALL_L * 3).xz);
    let footRxz = 0.5 * (ob3(o + O_PW + B_FOOT_R * 3).xz + ob3(o + O_PW + B_BALL_R * 3).xz);
    let comXZ = ob3(o + O_COM).xz;
    let bothOff = length(comXZ - 0.5 * (footLxz + footRxz));
    // On one foot: the lifted foot carries nothing and the other carries the body. With both down: both carry.
    var footing = min(1.0, footF / WEIGHT) * feet;
    r = 0.25 * upr * upr + 0.20 * exp(-hd * hd) + 0.15 * exp(-4.0 * spd * spd) + 0.25 * footing + 0.15 * exp(-(bothOff * bothOff) / 0.0064) - min(0.3, (otherF + palmF) / WEIGHT);
    if (lift != 0.0) {
      // Paid for the end result, which the body has to reach by itself: standing on the other foot (this foot
      // unloaded and clear of the ground, COM shifted over the stance foot) in the pose it was shown.
      let footY = O[o + O_PW + select(B_FOOT_R, B_FOOT_L, lift > 0.0) * 3 + 1]; let stanceY = O[o + O_PW + select(B_FOOT_L, B_FOOT_R, lift > 0.0) * 3 + 1];
      let stanceXZ = select(footLxz, footRxz, lift > 0.0);
      let comOff = length(comXZ - stanceXZ);
      let jt = select(J_THIGH_R, J_THIGH_L, lift > 0.0); let jc = select(J_CALF_R, J_CALF_L, lift > 0.0);
      let dt_ = O[o + O_Q + jt] - LIFT_THIGH; let dc = O[o + O_Q + jc] - LIFT_CALF;
      let unload = (0.45 * clamp(1.0 - liftedF / (0.60 * WEIGHT), 0.0, 1.0) + 0.55 * exp(-liftedF / (0.04 * WEIGHT))) * clamp(stanceF / (0.3 * WEIGHT), 0.0, 1.0);
      let endState = 0.35 * unload
        + 0.25 * clamp((footY - stanceY) / 0.12, 0.0, 1.0)
        + 0.15 * exp(-(comOff * comOff) / 0.0144)
        + 0.25 * exp(-0.8 * (dt_ * dt_ + dc * dc));
      r = 0.15 * upr * upr + 0.10 * exp(-0.25 * hd * hd) + 0.10 * exp(-4.0 * spd * spd) + 0.85 * endState - min(0.3, (otherF + palmF) / WEIGHT);
    }
    var back = 0.0;
    for (var k = 0; k < 8; k++) { back += max(0.0, -O[o + O_Q + J_BACK[k]]); }
    pen += 0.05 * qdN + 0.25 * clamp((back - 0.17) / 0.5, 0.0, 1.0);
    if (lift != 0.0) { EP[ep + E_METRICN] += 1.0; if (liftedF < 0.02 * WEIGHT && stanceF > 0.2 * WEIGHT) { EP[ep + E_METRIC] += 1.0; } }
    // The schedule: hold a lift for 1 s (3 s at the top level), stand on both for half a second, change feet.
    if (EP[ep + E_STEP] + 1.0 >= EP[ep + E_GOALZ]) {
      if (lift != 0.0) { EP[ep + E_GOALX] = 0.0; EP[ep + E_STARTDIST] = -lift; EP[ep + E_GOALZ] += 25.0; }
      else { EP[ep + E_GOALX] = EP[ep + E_STARTDIST]; EP[ep + E_GOALZ] += 50.0 + floor(100.0 * EP[ep + E_LEVEL]); }
    }
  } else if (task == T_STAND) {
    fell = pelvisH < 0.52 * STAND_Y || up < 0.48;
    let upr = clamp(up, 0.0, 1.0);
    let support = 0.25 * (ob3(o + O_PW + B_FOOT_L * 3).xz + ob3(o + O_PW + B_FOOT_R * 3).xz + ob3(o + O_PW + B_BALL_L * 3).xz + ob3(o + O_PW + B_BALL_R * 3).xz);
    let comOff = length(ob3(o + O_COM).xz - support);
    var back = 0.0;
    for (var k = 0; k < 8; k++) { back += max(0.0, -O[o + O_Q + J_BACK[k]]); }
    var metab = 0.0;
    var fatigue = 0.0;
    let sAct0 = e * ST + S_ACT;
    for (var g = 0; g < NG; g++) { let a = S[sAct0 + g]; let a2 = a * a; metab += GROUP_VOL[g] * a2; fatigue += a2; }
    fatigue /= f32(NG);
    if (tp.taskMode == MODE_BRACE || tp.taskMode == MODE_EMOTE || tp.taskMode == MODE_HAUL || tp.taskMode == MODE_TILLER || tp.taskMode == MODE_SWORD) {
      // Dynamic schedule updates for tiller & sword combat actions:
      if (tp.taskMode == MODE_TILLER && (i32(EP[ep + E_STEP]) % 90) == 89) {
        EP[ep + E_PREVP] = -EP[ep + E_PREVP];
      }
      if (tp.taskMode == MODE_SWORD) {
        EP[ep + E_PREVP + 2] = min(1.0, EP[ep + E_PREVP + 2] + 0.08);
        if (EP[ep + E_STEP] >= EP[ep + E_PREVP + 3]) {
          let curB = i32(EP[ep + E_PREVP + 1] + 0.5);
          EP[ep + E_PREVP] = f32(curB);
          let nxt = select(ACT_SWORD0, ACT_SWORD0 + 1 + min(4, i32(rand() * 5.0)), curB == ACT_SWORD0);
          EP[ep + E_PREVP + 1] = f32(nxt);
          EP[ep + E_PREVP + 2] = 0.0;
          EP[ep + E_PREVP + 3] = EP[ep + E_STEP] + 45.0 + floor(rand() * 25.0);
        }
      }
      let tgt = actionTarget(ep);
      var seAll = 0.0; var swAll = 0.0; var seUp = 0.0; var swUp = 0.0; var seArm = 0.0; var swArm = 0.0;
      for (var j = 0; j < NJ; j++) {
        let d = actQAt(tgt, j) - O[o + O_Q + j];
        let d2 = d * d;
        seAll += TEACH_ON[j] * d2; swAll += TEACH_ON[j];
        seUp += UPPER_JOINT[j] * d2; swUp += UPPER_JOINT[j];
        seArm += ARM_JOINT[j] * d2; swArm += ARM_JOINT[j];
      }
      let gup = actUpAt(tgt);
      let upDot = clamp(O[o + O_R + 3] * gup.x + O[o + O_R + 4] * gup.y + O[o + O_R + 5] * gup.z, 0.0, 1.0);
      let eAll = seAll / max(swAll, 1.0);
      let eUp = seUp / max(swUp, 1.0);
      let eArm = seArm / max(swArm, 1.0);
      // Multi-scale pose matching: broad basin (exp(-1.5*e)) gives strong gradient in direct-muscle mode even when
      // arms start hanging at the sides, while sharp peak (exp(-10*e)) still locks in crisp final action poses.
      let poseAll = 0.45 * exp(-1.5 * eAll) + 0.55 * exp(-8.0 * eAll);
      let poseUp = 0.45 * exp(-1.5 * eUp) + 0.55 * exp(-10.0 * eUp);
      let poseArm = 0.45 * exp(-1.5 * eArm) + 0.55 * exp(-10.0 * eArm);
      var extra = 0.0;
      if (tp.taskMode == MODE_BRACE) {
        let sub = i32(EP[ep + E_SPEED] + 0.5);
        let hL = ob3(o + O_PW + B_HAND_L * 3); let hR = ob3(o + O_PW + B_HAND_R * 3);
        if (sub == 1) {
          // Reward resting hands/forearms right onto the physical rail/counter top (rx, ry, rz)!
          let rx = EP[ep + E_GOALX]; let rz = EP[ep + E_GOALZ]; let ry = EP[ep + E_PREVP + 2];
          let rnx = EP[ep + E_PREVP]; let rnz = EP[ep + E_PREVP + 1];
          let dL = abs((hL.x - rx) * rnx + (hL.z - rz) * rnz) + abs(hL.y - (ry + 0.04));
          let dR = abs((hR.x - rx) * rnx + (hR.z - rz) * rnz) + abs(hR.y - (ry + 0.04));
          extra = 0.85 * 0.5 * (exp(-12.0 * dL * dL) + exp(-12.0 * dR * dR));
        } else if (sub == 2) {
          // Reward wrapping left hand snugly around vertical mast/shroud cylinder at chest height!
          let rx = EP[ep + E_GOALX]; let rz = EP[ep + E_GOALZ]; let rm = EP[ep + E_PREVP + 2];
          let rL = abs(length(vec2f(hL.x - rx, hL.z - rz)) - (rm + 0.05));
          extra = 0.95 * exp(-18.0 * rL * rL) * select(0.2, 1.0, hL.y > 0.95);
        } else {
          extra = 0.35 * exp(-(comOff * comOff) / 0.0144);
        }
      } else if (tp.taskMode == MODE_HAUL || tp.taskMode == MODE_TILLER || tp.taskMode == MODE_SWORD) {
        // Planted sea-legs grounding: resist being dragged forward by a rope, pushed sideways by a tiller, or shoved off-line by a sword clash!
        extra = 0.65 * exp(-3.5 * dot(pos.xz, pos.xz)) + 0.35 * exp(-3.0 * spd * spd);
      } else if (tp.taskMode == MODE_EMOTE) {
        // Keep emotes planted cleanly in place without wandering across the deck/quay!
        extra = 0.55 * exp(-4.0 * dot(pos.xz, pos.xz)) + 0.25 * exp(-3.5 * spd * spd);
      }
      let keepStill = exp(-2.5 * spd * spd);
      let poseGate = 0.25 + 0.75 * poseArm;
      r = poseGate * (0.30 * upDot * upDot + 0.22 * keepStill + 0.18 * feet + 0.14 * exp(-(comOff * comOff) / 0.0144))
        + 1.50 * poseArm + 0.85 * poseUp + 0.55 * poseAll + extra - min(0.3, (otherF + palmF) / WEIGHT);
      pen += 0.04 * qdN + 0.18 * clamp((back - 0.38) / 0.5, 0.0, 1.0) + 0.06 * metab;
      EP[ep + E_METRIC] += 0.55 * poseArm + 0.45 * poseUp; EP[ep + E_METRICN] += 1.0;
    } else {
      fell = pelvisH < 0.55 * STAND_Y || up < 0.5 || headH < 0.68 * STAND_HEAD;
      var se = 0.0; var sw = 0.0;
      for (var j = 0; j < NJ; j++) { let d = O[o + O_Q + j] - Q_STAND[j]; se += TEACH_ON[j] * d * d; sw += TEACH_ON[j]; }
      let hd = (pelvisH - STAND_Y) / 0.06;
      let headD = (headH - STAND_HEAD) / 0.08;
      let headTall = exp(-headD * headD);
      let calm = exp(-4.0 * spd * spd);
      // Quiet two-foot weight sharing when calm (eliminates 4 Hz left-right foot hopping while staying fully free
      // to shift weight or step when catching a shove, since calm -> 0 during dynamic recovery).
      let fLw = O[o + O_F] / WEIGHT - 0.5; let fRw = O[o + O_F + 1] / WEIGHT - 0.5;
      let footEven = exp(-(fLw * fLw + fRw * fRw) / 0.08);
      var mechW = 0.0;
      for (var j = 0; j < NJ; j++) { mechW += abs(O[o + O_TAU + j] * O[o + O_QD + j]); }
      // Pure outcome + energy-efficiency + minimum-jerk standing reward (zero artificial arm/wrist/elbow pinning):
      // gravity and relaxed passive muscle calibration let the arms, forearms, and wrists hang naturally and quietly.
      // Strong alive-upright floor + head-tall outcome + calm-weighted energy cost keep the spine/head upright
      // instead of slouching forward while preserving dynamic shove and walk-to-stop braking recovery.
      let dynW = 0.35 + 0.65 * calm;
      r = 0.85 * upr * upr * exp(-0.4 * hd * hd) + 0.26 * upr * upr + 0.18 * exp(-hd * hd) + 0.32 * headTall + 0.28 * exp(-3.5 * spd * spd)
        + calm * (0.26 * exp(-5.0 * se / sw) + 0.18 * exp(-(comOff * comOff) / 0.0081) + 0.10 * feet + 0.16 * footEven)
        - min(0.3, (otherF + palmF) / WEIGHT);
      pen += 0.35 * calm * qdBody + 2.20 * calm * rate + 0.30 * clamp((back - 0.17) / 0.5, 0.0, 1.0)
        + dynW * (0.55 * metab + 0.25 * fatigue + 0.35 * min(2.0, mechW / WEIGHT));
      EP[ep + E_METRIC] += 1.0; EP[ep + E_METRICN] += 1.0;
    }
  } else {
    // Mid-stride heading turn at higher curriculum levels so the walker steers smoothly on the move.
    if (EP[ep + E_LEVEL] >= 0.5 && EP[ep + E_STEP] == 225.0 && rand() < 0.5) {
      let ang = select(-1.0, 1.0, rand() < 0.5) * (0.5 + rand() * 0.9);
      let ca = cos(ang); let sa = sin(ang);
      let nd = vec2f(gdir.x * ca - gdir.y * sa, gdir.x * sa + gdir.y * ca);
      EP[ep + E_GOALX] = pos.x + nd.x * 30.0; EP[ep + E_GOALZ] = pos.z + nd.y * 30.0;
    }
    fell = pelvisH < 0.60 * STAND_Y || up < 0.55 || headH < 0.60 * STAND_HEAD;
    let upr = clamp(up, 0.0, 1.0);
    let fz = vec2f(O[o + O_R + 2], O[o + O_R + 8]);
    let fn_ = max(length(fz), 1e-4);
    let fdir = fz / fn_;
    let facing = clamp(dot(fdir, gdir), -1.0, 1.0);
    let sideways = abs(cv.x * fdir.y - cv.z * fdir.x);
    // Natural compass-gait pelvis height envelope: a real 65-72 cm human stride physically dips the pelvis ~5-7 cm
    // at double support (L - sqrt(L^2 - 0.34^2) = 6.7 cm). Penalizing pelvis height inside [STAND_Y-0.075, STAND_Y]
    // forced 36 cm short choppy steps; only penalize true crouching below STAND_Y - 0.075 (or bouncing too high).
    let hdLow = max(0.0, (STAND_Y - 0.075) - pelvisH) / 0.06;
    let hdHigh = max(0.0, pelvisH - (STAND_Y + 0.03)) / 0.06;
    let hd = hdLow + hdHigh;
    let moveFrac = clamp(toward / max(speed, 0.45), 0.0, 1.0) * clamp(facing, 0.0, 1.0);
    // Alternating long-stride single-support stepping with heel-strike, swing knee flexion, and foot clearance.
    // Smooth quadratic swing scaling (airScale^2) pays >2x more per second for real 0.36-0.46 s human strides than
    // for rapid 0.16 s pattering (zero dead zone), and passLen requires each swinging foot to land AHEAD of the stance
    // foot rather than shuffling up behind it.
    let footLp = ob3(o + O_PW + B_FOOT_L * 3); let footRp = ob3(o + O_PW + B_FOOT_R * 3);
    let ballLp = ob3(o + O_PW + B_BALL_L * 3); let ballRp = ob3(o + O_PW + B_BALL_R * 3);
    let handLp = ob3(o + O_PW + B_HAND_L * 3); let handRp = ob3(o + O_PW + B_HAND_R * 3);
    let calfL = O[o + O_Q + J_CALF_L]; let calfR = O[o + O_Q + J_CALF_R];
    let ankL = O[o + O_Q + J_ANKLE_L]; let ankR = O[o + O_Q + J_ANKLE_R];
    let footLead = dot((footLp - footRp).xz, fdir);
    let handLead = dot((handLp - handRp).xz, fdir);
    // Symmetry gate (proven on crawl): a one-sided gallop (one foot and opposite hand parked permanently ahead)
    // keeps |footLeadEma| and |handLeadEma| large; true alternating strides + swinging arms average both to zero.
    // Multiplying velocity, arm-swing, and step rewards by taking slashes one-sided galloping by 75%.
    EP[ep + E_PREVP + 1] = 0.985 * EP[ep + E_PREVP + 1] + 0.015 * footLead;
    EP[ep + E_PREVP + 6] = 0.985 * EP[ep + E_PREVP + 6] + 0.015 * handLead;
    let isRun = tp.taskMode == MODE_RUN;
    let isCarry = tp.taskMode == MODE_CARRY;
    let runF = select(0.0, clamp((speed - 1.5) / 3.0, 0.0, 1.0), isRun);
    let airTarget = mix(0.42, 0.28, runF);
    let walkPass = clamp(0.54 + 0.16 * speed, 0.62, 0.78);
    let passTarget = mix(walkPass, 0.85, runF);
    let heelW = select(10.0, 10.0 * (1.0 - clamp((speed - 1.8) / 1.2, 0.0, 1.0)), isRun);
    let knTarget = mix(0.35, 1.05, runF);
    let taking = 1.0 - 0.75 * max(clamp(abs(EP[ep + E_PREVP + 1]) / 0.10, 0.0, 1.0), select(0.85 * clamp(abs(EP[ep + E_PREVP + 6]) / 0.12, 0.0, 1.0), 0.0, isCarry));
    var stepR = 0.0;
    if (footL) {
      if (EP[ep + E_AIRL] >= 4.0) {
        let airSec = EP[ep + E_AIRL] * 0.02;
        let alt = select(0.15, 1.0, EP[ep + E_PREVP] <= 0.0);
        let aNorm = clamp(airSec / airTarget, 0.0, 1.15);
        let airScale = mix(aNorm * aNorm * aNorm, aNorm * aNorm, runF) * clamp(1.0 - max(0.0, airSec - 0.62) / 0.25, 0.0, 1.0);
        let passRaw = clamp(footLead / passTarget, 0.0, 1.05);
        let passLen = passRaw * passRaw;
        // Track running EMA of actual step separation (footLead at TD) in E_PREVP+7 (free in walk/run) to gate velR!
        if (!isCarry && alt > 0.5) {
          let pL = EP[ep + E_PREVP + 7];
          let cL = clamp(max(0.0, footLead), 0.0, 1.1);
          EP[ep + E_PREVP + 7] = select(0.65 * pL + 0.35 * cL, cL, pL <= 0.001);
        }
        // True world heel-first touchdown (zero dead zone from flat 0 cm up to +5 cm toe-up!) with straight front knee:
        let heelPitch = clamp((ballLp.y - footLp.y - FLAT_BALL_DY + 0.004) / 0.052, 0.0, 1.0);
        let sk = max(0.0, calfL - 0.05);
        let heelR = heelPitch * exp(-14.0 * sk * sk);
        // Grazing low foot clearance (3-9 cm) in casual pendulum walking — penalize >11 cm high-knee marching!
        let clr = EP[ep + E_PREVP + 2];
        let clrR = clamp(clr / 0.045, 0.0, 1.0) * mix(clamp(1.0 - max(0.0, clr - 0.09) / 0.09, 0.0, 1.0), 1.0, runF);
        let knR = clamp((EP[ep + E_PREVP + 4] - 0.22) / knTarget, 0.0, 1.0) * mix(clamp(1.0 - max(0.0, EP[ep + E_PREVP + 4] - 0.85) / 0.45, 0.0, 1.0), 1.0, runF);
        stepR += alt * airScale * passLen * (7.50 + heelW * heelR + 0.80 * clrR + 0.80 * knR) * moveFrac * taking;
        if (footLead > 0.08) { EP[ep + E_PREVP] = 1.0; }
      }
      EP[ep + E_AIRL] = 0.0; EP[ep + E_PREVP + 2] = 0.0; EP[ep + E_PREVP + 4] = 0.0;
    } else {
      EP[ep + E_AIRL] += 1.0;
      EP[ep + E_PREVP + 2] = max(EP[ep + E_PREVP + 2], footLp.y - footRp.y);
      EP[ep + E_PREVP + 4] = max(EP[ep + E_PREVP + 4], calfL);
    }
    if (footR) {
      if (EP[ep + E_AIRR] >= 4.0) {
        let airSec = EP[ep + E_AIRR] * 0.02;
        let alt = select(0.15, 1.0, EP[ep + E_PREVP] >= 0.0);
        let aNorm = clamp(airSec / airTarget, 0.0, 1.15);
        let airScale = mix(aNorm * aNorm * aNorm, aNorm * aNorm, runF) * clamp(1.0 - max(0.0, airSec - 0.62) / 0.25, 0.0, 1.0);
        let passRaw = clamp(-footLead / passTarget, 0.0, 1.05);
        let passLen = passRaw * passRaw;
        if (!isCarry && alt > 0.5) {
          let pL = EP[ep + E_PREVP + 7];
          let cL = clamp(max(0.0, -footLead), 0.0, 1.1);
          EP[ep + E_PREVP + 7] = select(0.65 * pL + 0.35 * cL, cL, pL <= 0.001);
        }
        let heelPitch = clamp((ballRp.y - footRp.y - FLAT_BALL_DY + 0.004) / 0.052, 0.0, 1.0);
        let sk = max(0.0, calfR - 0.05);
        let heelR = heelPitch * exp(-14.0 * sk * sk);
        let clr = EP[ep + E_PREVP + 3];
        let clrR = clamp(clr / 0.045, 0.0, 1.0) * mix(clamp(1.0 - max(0.0, clr - 0.09) / 0.09, 0.0, 1.0), 1.0, runF);
        let knR = clamp((EP[ep + E_PREVP + 5] - 0.22) / knTarget, 0.0, 1.0) * mix(clamp(1.0 - max(0.0, EP[ep + E_PREVP + 5] - 0.85) / 0.45, 0.0, 1.0), 1.0, runF);
        stepR += alt * airScale * passLen * (7.50 + heelW * heelR + 0.80 * clrR + 0.80 * knR) * moveFrac * taking;
        if (-footLead > 0.08) { EP[ep + E_PREVP] = -1.0; }
      }
      EP[ep + E_AIRR] = 0.0; EP[ep + E_PREVP + 3] = 0.0; EP[ep + E_PREVP + 5] = 0.0;
    } else {
      EP[ep + E_AIRR] += 1.0;
      EP[ep + E_PREVP + 3] = max(EP[ep + E_PREVP + 3], footRp.y - footLp.y);
      EP[ep + E_PREVP + 5] = max(EP[ep + E_PREVP + 5], calfR);
    }
    // Natural heel-to-ball rocker & trailing hip extension: as the stance leg trails behind the pelvis, the hip
    // extends past vertical and the foot rocks smoothly up onto the flexed ball of the foot (lifting the heel
    // relative to the forefoot) before swinging forward like a pendulum.
    let trailL = clamp((-dot((footLp - pos).xz, fdir) - 0.10) / 0.22, 0.0, 1.0) * select(0.0, 1.0, footL);
    let trailR = clamp((-dot((footRp - pos).xz, fdir) - 0.10) / 0.22, 0.0, 1.0) * select(0.0, 1.0, footR);
    let toePushL = clamp((FLAT_BALL_DY - (ballLp.y - footLp.y) - 0.010) / 0.045, 0.0, 1.0);
    let toePushR = clamp((FLAT_BALL_DY - (ballRp.y - footRp.y) - 0.010) / 0.045, 0.0, 1.0);
    let hipExtL = clamp((-O[o + O_Q + J_THIGH_L] - 0.04) / 0.22, 0.0, 1.0);
    let hipExtR = clamp((-O[o + O_Q + J_THIGH_R] - 0.04) / 0.22, 0.0, 1.0);
    // Dense late-swing heel-strike preparation (mirrors trailing ball-rocker): as the swinging foot reaches ahead
    // of the pelvis, dorsiflex the ankle so the heel leads into a crisp heel-to-toe roll instead of flat-foot landing.
    let fwdSwingL = select(0.0, clamp((dot((footLp - pos).xz, fdir) - 0.05) / 0.25, 0.0, 1.0), !footL);
    let fwdSwingR = select(0.0, clamp((dot((footRp - pos).xz, fdir) - 0.05) / 0.25, 0.0, 1.0), !footR);
    let heelPrepL = clamp((ballLp.y - footLp.y - FLAT_BALL_DY + 0.004) / 0.050, 0.0, 1.0);
    let heelPrepR = clamp((ballRp.y - footRp.y - FLAT_BALL_DY + 0.004) / 0.050, 0.0, 1.0);
    let toeRollR = (1.0 - runF) * (0.40 * (trailL * toePushL + trailR * toePushR) + 0.28 * (trailL * hipExtL + trailR * hipExtR) + 0.85 * (fwdSwingL * heelPrepL + fwdSwingR * heelPrepR)) * moveFrac * taking;
    // Soft inverted-pendulum heel plant (<= 1.24 W in casual walk) — penalize heavy heel stomping (> 1.24 W)!
    let peakFootW = max(O[o + O_F], O[o + O_F + 1]) / WEIGHT;
    let stompPen = (1.0 - runF) * 0.45 * clamp((peakFootW - 1.24) / 0.45, 0.0, 1.0);
    let limp = 0.35 * clamp((abs(EP[ep + E_PREVP + 1]) - 0.04) / 0.10, 0.0, 1.0)
      + select(0.30 * clamp((abs(EP[ep + E_PREVP + 6]) - 0.05) / 0.12, 0.0, 1.0), 0.0, isCarry);
    // True physical shoulder-centered per-arm counter-momentum (walk/run) OR steady two-handed crate cradle (carry).
    // Measuring each hand relative to its own shoulder (not the pelvis 8 cm further forward) eliminates the fake reward
    // for throwing the shoulders/thorax backward behind the hips and centers the concave tanh pendulum symmetrically.
    let shldrLp = ob3(o + O_PW + B_SHOULDER_L * 3); let shldrRp = ob3(o + O_PW + B_SHOULDER_R * 3);
    let hLRel = dot((handLp - shldrLp).xz, fdir); let hRRel = dot((handRp - shldrRp).xz, fdir);
    let fHalf = 0.5 * footLead;
    let armDen = select(0.018, 0.028, isRun);
    let armAnti = 0.5 * (tanh(-hLRel * fHalf / armDen) + tanh(hRRel * fHalf / armDen)) * taking;
    let runPump = select(0.0, clamp((speed - 1.8) / 1.4, 0.0, 1.0), isRun);
    let targetElb = mix(0.45, 1.50, runPump);
    let elbL = O[o + O_Q + J_ELBOW_L] - targetElb; let elbR = O[o + O_Q + J_ELBOW_R] - targetElb;
    let elbowRunR = runPump * 0.55 * 0.5 * (exp(-3.5 * elbL * elbL) + exp(-3.5 * elbR * elbR));
    var carryR = 0.0;
    if (isCarry) {
      var cErr = 0.0; var cW = 0.0; var cArmErr = 0.0; var cArmW = 0.0;
      for (var j = 0; j < NJ; j++) {
        let d = ACT_Q[ACT_CARRY * NJ + j] - O[o + O_Q + j];
        let d2 = d * d;
        cErr += UPPER_JOINT[j] * d2; cW += UPPER_JOINT[j];
        cArmErr += ARM_JOINT[j] * d2; cArmW += ARM_JOINT[j];
      }
      let ceArm = cArmErr / max(cArmW, 1.0);
      let ceUp = cErr / max(cW, 1.0);
      carryR = 1.60 * (0.45 * exp(-1.5 * ceArm) + 0.55 * exp(-10.0 * ceArm))
        + 0.65 * (0.45 * exp(-1.5 * ceUp) + 0.55 * exp(-8.0 * ceUp));
    }
    var headSq = 0.0;
    for (var k = 0; k < 9; k++) { let v = O[o + O_Q + J_HEAD_ALL[k]]; headSq += v * v; }
    let headStab = exp(-2.5 * headSq);
    var back = 0.0;
    for (var k = 0; k < 8; k++) { back += max(0.0, -O[o + O_Q + J_BACK[k]]); }
    // Whole-body walking posture: natural slight forward lean (~2-7 deg, head 1.5..12 cm ahead of pelvis) is free so
    // gait initiates by tipping gently forward off the ankles rather than tilting backward and flinging the hands forward;
    // leaning the pelvis or upper torso/head backward behind the hips is penalized equally to excessive hunching.
    let headFwd = dot((ob3(o + O_PW + B_HEAD * 3) - pos).xz, fdir);
    let backPelv = max(0.0, O[o + O_R + 5] - select(0.0, 0.08, isCarry));
    let backTrunk = select(max(0.0, mix(-0.015, 0.015, moveFrac) - headFwd), 0.0, isCarry);
    let backEx = backPelv + 1.8 * backTrunk;
    let leanBack = 1.40 * backEx / (0.16 + backEx) + 1.40 * backEx;
    let maxFwdTilt = mix(0.14, 0.32, runF);
    let maxHeadFwd = mix(0.12, 0.28, runF);
    let fwdEx = max(0.0, -O[o + O_R + 5] - maxFwdTilt) + max(0.0, headFwd - maxHeadFwd);
    let leanFwd = 1.40 * fwdEx / (0.20 + fwdEx) + 1.20 * fwdEx;
    let rollPen = 0.45 * clamp((abs(O[o + O_R + 3]) - 0.04) / 0.16, 0.0, 1.0);
    let stanceKnee = select(select(0.0, max(0.0, calfR - 0.14), footR && !footL), max(0.0, calfL - 0.14), footL && !footR);
    let stanceAnk = select(select(0.0, max(0.0, -ankR - 0.22), footR && !footL), max(0.0, -ankL - 0.22), footL && !footR);
    let stanceR = (1.0 - runF) * (0.26 * exp(-6.0 * stanceKnee * stanceKnee) + 0.12 * exp(-5.0 * stanceAnk * stanceAnk)) * select(0.0, 1.0, footL != footR);
    let svDen = select(0.28, max(0.45, 0.18 * speed), isRun);
    let sv = (toward - speed) / svDen;
    let strideGate = select(0.25 + 0.75 * clamp(EP[ep + E_PREVP + 7] / passTarget, 0.0, 1.0), 1.0, isCarry);
    let velR = select(1.0, 2.2, isRun) * (0.45 * clamp(toward / max(speed, 0.40), -0.3, 1.0) + 0.65 * exp(-sv * sv)) * clamp(facing, 0.0, 1.0) * taking * strideGate;
    let uprWalk = select(upr, clamp((up + 0.06) / 1.06, 0.0, 1.0), isRun);
    let flightTerm = select(-select(0.0, 0.25, !footL && !footR), select(0.0, 3.00 * clamp((speed - 1.9) / 1.0, 0.0, 1.0) * moveFrac, !footL && !footR), isRun);
    let armBonus = select(select(0.45, 0.50, isRun) * armAnti * moveFrac + elbowRunR * moveFrac, carryR, isCarry);
    // Zero pelvis-height reward during walking/running: allow natural compass-gait stride dip & vertical bounce!
    // Gate standing-posture bonuses by (0.10 + 0.90 * moveFrac) so standing still pays almost nothing while
    // steady-state walking (moveFrac = 1) keeps the exact full posture reward.
    // Optional soft manifold-projection style bonus from the game's existing kinematic Walk/Run skeletons:
    // matches the nearest cyclic phase on the 32-frame gait loop (zero fixed clock, zero forced cadence, zero runtime pins!).
    var kinRefR = 0.0;
    if (KIN_REF_W > 0.0 && !isCarry) {
      var bestE = 1e9;
      for (var p = 0; p < KIN_PHASES; p++) {
        let leadRef = select(KIN_WALK_LEAD[p], KIN_RUN_LEAD[p], isRun);
        if (abs(footLead) > 0.08 && footLead * leadRef < -0.02) { continue; }
        var seK = 0.0;
        let base = p * KIN_NJ;
        for (var k = 0; k < KIN_NJ; k++) {
          let qRef = select(KIN_WALK_Q[base + k], KIN_RUN_Q[base + k], isRun);
          let d = O[o + O_Q + KIN_J[k]] - qRef;
          seK += KIN_W[k] * d * d;
        }
        bestE = min(bestE, seK / KIN_WSUM);
      }
      kinRefR = KIN_REF_W * exp(-3.0 * bestE) * moveFrac * taking;
    }
    let walkPosture = (0.35 + 0.65 * moveFrac) * (0.25 * clamp(facing, -1.0, 1.0) + 0.34 * uprWalk * uprWalk + 0.22 * headStab);
    r = velR
      + walkPosture + armBonus + kinRefR + stanceR + stepR + toeRollR + flightTerm
      - limp - leanBack - leanFwd - stompPen - rollPen - 0.35 * min(1.0, max(0.0, sideways - select(0.15, 0.24, isRun)) / 0.30)
      - min(0.3, (otherF + palmF) / WEIGHT);
    var metab = 0.0;
    var fatigue = 0.0;
    let sAct0 = e * ST + S_ACT;
    for (var g = 0; g < NG; g++) { let a = S[sAct0 + g]; let a2 = a * a; metab += GROUP_VOL[g] * a2; fatigue += a2; }
    fatigue /= f32(NG);
    var mechW = 0.0;
    for (var j = 0; j < NJ; j++) { mechW += abs(O[o + O_TAU + j] * O[o + O_QD + j]); }
    let metabW = select(2.40, 0.45, isRun);
    let fatW = select(0.18, 0.12, isRun);
    let mechWW = select(0.85, 0.12, isRun);
    pen += 0.04 * qdN + 0.30 * clamp((back - 0.25) / 0.45, 0.0, 1.0) + metabW * metab + fatW * fatigue + mechWW * min(select(2.5, 4.0, isRun), mechW / WEIGHT);
    EP[ep + E_METRIC] += clamp(toward / speed, -0.5, 1.3) * clamp(facing, 0.0, 1.0); EP[ep + E_METRICN] += 1.0;
  }
  EP[ep + E_STEP] += 1.0;
  // (A smaller fall cost in the pose task, 1.5, with travel weighed 0.6, was tried to stop it standing still beside a
  // walk: 350 updates gave no more travel, more falls, and standing slid from 63% to 25%.)
  var rew = r - pen - select(0.0, 5.0, fell);
  let sane = pos.y > -50.0 && pos.y < 50.0 && rew > -1e6 && rew < 1e6;
  if (!sane) { fell = true; rew = -5.0; }
  rew *= tp.rewardScale;
  EP[ep + E_EPRET] += rew;
  let timeout = !fell && EP[ep + E_STEP] >= EP[ep + E_MAXSTEPS];
  let k = (i32(tp.tick) * i32(tp.count) + e) * E_REW_STRIDE;
  REW[k] = rew; REW[k + 1] = select(select(0.0, 2.0, timeout), 1.0, fell); REW[k + 2] = 0.0;
  if (fell || timeout) {
    let mN = EP[ep + E_METRICN];
    let mean = select(0.0, EP[ep + E_METRIC] / mN, mN > 0.0);
    var success = 0.0; var metric = mean;
    if (task == T_DRAG) { success = select(0.0, 1.0, mean >= 0.12); }
    else if (task == T_CRAWL) { success = select(0.0, 1.0, !fell && mean >= 0.6 * EP[ep + E_SPEED]); }
    else if (task == T_RISE) {
      let stood = EP[ep + E_STOODAT] >= 0.0;
      let req = select(25.0, 15.0, tp.taskMode == MODE_RISE_CROUCH);
      success = select(0.0, 1.0, !fell && stood && EP[ep + E_STOODSTEPS] >= req);
      metric = select(10.0, EP[ep + E_STOODAT] * 0.02, stood);
    } else if (task == T_STANDUP) {
      let stood = EP[ep + E_STOODAT] >= 0.0;
      success = select(0.0, 1.0, !fell && stood && EP[ep + E_STOODSTEPS] >= 25.0);
      metric = select(9.0, EP[ep + E_STOODAT] * 0.02, stood);
    } else if (task == T_WALK) { success = select(0.0, 1.0, !fell && mean >= 0.7); }
    else if (task == T_POSE) { metric = EP[ep + E_BEST]; success = select(0.0, 1.0, !fell && metric < 0.20 + 0.3 * EP[ep + E_POSE0]); }   // within 0.20 (joints, tilt, height, travel) plus 30% of the distance it had to go
    else if (task == T_ONEFOOT) { success = select(0.0, 1.0, !fell && mean >= 0.6); }   // on the right single foot 60% of the lift time
    else {
      let actionMode = tp.taskMode == MODE_BRACE || tp.taskMode == MODE_EMOTE || tp.taskMode == MODE_HAUL || tp.taskMode == MODE_TILLER || tp.taskMode == MODE_SWORD;
      success = select(select(1.0, 0.0, fell), select(0.0, 1.0, !fell && mean >= 0.45), actionMode);
      metric = select(EP[ep + E_STEP] * 0.02, mean, actionMode);
    }
    let so = e * E_STAT_STRIDE + task * E_STAT_FIELDS;
    STATS[so] += 1.0; STATS[so + 1] += success; STATS[so + 2] += metric; STATS[so + 3] += EP[ep + E_EPRET]; STATS[so + 4] += EP[ep + E_STEP]; STATS[so + 5] += select(0.0, 1.0, fell);
    if (timeout) { REW[k + 2] = criticAt(e); }
    startEpisode(e);
  }
}
@compute @workgroup_size(64) fn restart(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= tp.count) { return; }
  rs = pcg(pcg(tp.seed ^ 0x51ED270Bu) ^ (gid.x * 0x85EBCA6Bu + 0x27D4EB2Fu));
  let e = i32(gid.x);
  startEpisode(e);
  let ep = e * E_STRIDE;
  EP[ep + E_MAXSTEPS] = 30.0 + floor(rand() * (EP[ep + E_MAXSTEPS] - 30.0));
}
`;
  const observe = /* wgsl */`
${SHARED}
@group(0) @binding(0) var<uniform> tp: TP;
@group(0) @binding(1) var<storage, read> O: array<f32>;
@group(0) @binding(2) var<storage, read_write> EP: array<f32>;
@group(0) @binding(3) var<storage, read_write> OBSRAW: array<f32>;
@group(0) @binding(4) var<storage, read_write> C: array<f32>;
@group(0) @binding(5) var<storage, read_write> OBSSTAT: array<f32>;
${PACK}
${RNG}
@compute @workgroup_size(64) fn observe(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= tp.count) { return; }
  let e = i32(gid.x);
  let ep = e * E_STRIDE; let c = e * CT;
  rs = pcg(pcg(tp.seed ^ (tp.tick * 0x9E3779B9u) ^ 0xA511E9B3u) ^ (gid.x * 0x85EBCA6Bu + 0x27D4EB2Fu));
  var x: array<f32, ${G.OBS}>;
  packObs(e, &x);
  for (var i = 0; i < OBS; i++) { OBSRAW[e * RAW + i] = x[i]; }
  OBSRAW[e * RAW + OBS] = EP[ep + E_FRESH];
  EP[ep + E_FRESH] = 0.0;
  if (f32(e) < tp.statN) {
    let so = e * OBS_STATE * 2;
    let clear = tp.tick == 0u;
    for (var i = 0; i < OBS_STATE; i++) {
      let xi = select(0.0, x[i], abs(x[i]) < 1e6);   // a blown-up body must not reach the normaliser
      OBSSTAT[so + i] = select(OBSSTAT[so + i], 0.0, clear) + xi;
      OBSSTAT[so + OBS_STATE + i] = select(OBSSTAT[so + OBS_STATE + i], 0.0, clear) + xi * xi;
    }
  }
  // The rest of the control record for the coming tick (the policy pass fills the target pose and stiffness).
  for (var k = C_GRAV; k < CT; k++) { C[c + k] = 0.0; }
  C[c + C_GRAV + 1] = -9.80665; C[c + C_MU] = 0.85; C[c + C_MODE] = 1.0; C[c + C_STIFF] = 1.0;
  // One-foot task, braced: a steadying hold on the pelvis (a spring and damper to where it started, sideways and
  // fore-aft, and a harness upward) lets it lift a foot before it can balance on one. The hold fades as the level rises and is gone
  // at level 0.6, by when it has to carry its own weight over the standing foot.
  if (i32(EP[ep + E_TASK]) == T_ONEFOOT) {
    let hold = 900.0 * max(0.0, 1.0 - EP[ep + E_LEVEL] / 0.6);
    let o = e * OU;
    C[c + C_EXTF] = -hold * O[o + O_POS] - 0.1 * hold * O[o + O_COMV];
    C[c + C_EXTF + 2] = -hold * O[o + O_POS + 2] - 0.1 * hold * O[o + O_COMV + 2];
    // and a harness: it takes weight as the pelvis sinks below standing height (a baby held under the arms).
    C[c + C_EXTF + 1] = max(0.0, 3.0 * hold * (STAND_Y - O[o + O_POS + 1]) - 0.3 * hold * O[o + O_COMV + 1]);
  }
  // Physical rail/mast contact, real bilateral hand loads (crate/rope/tiller/cutlass+buckler), & rolling sea deck!
  let oTask = i32(EP[ep + E_TASK]);
  let epSl = episodeSlope(ep);
  C[c + C_SLOPE] = epSl.x; C[c + C_SLOPE + 1] = epSl.y;
  if (oTask == T_STAND && tp.taskMode == MODE_BRACE) {
    let sub = i32(EP[ep + E_SPEED] + 0.5);
    if (sub >= 1) {
      C[c + C_RAIL] = f32(sub);
      C[c + C_RAIL + 1] = EP[ep + E_GOALX]; C[c + C_RAIL + 2] = EP[ep + E_PREVP + 2]; C[c + C_RAIL + 3] = EP[ep + E_GOALZ];
      C[c + C_RAIL + 4] = EP[ep + E_PREVP]; C[c + C_RAIL + 5] = EP[ep + E_PREVP + 1];
    }
  } else if (oTask == T_WALK && tp.taskMode == MODE_CARRY) {
    let halfLoad = -0.5 * EP[ep + E_PREVP + 7];
    C[c + C_HANDFL + 1] = halfLoad; C[c + C_HANDFR + 1] = halfLoad;
  } else if (oTask == T_STAND && tp.taskMode == MODE_HAUL) {
    let ux = EP[ep + E_PREVP]; let uz = EP[ep + E_PREVP + 1];
    let tension = EP[ep + E_PREVP + 2];
    let rDir = normalize(vec3f(ux, 0.35, uz));
    let wL = 0.30 + 0.40 * (0.5 - 0.5 * cos(EP[ep + E_STEP] * 0.095));
    let wR = 1.0 - wL;
    C[c + C_HANDFL] = rDir.x * tension * wL; C[c + C_HANDFL + 1] = rDir.y * tension * wL; C[c + C_HANDFL + 2] = rDir.z * tension * wL;
    C[c + C_HANDFR] = rDir.x * tension * wR; C[c + C_HANDFR + 1] = rDir.y * tension * wR; C[c + C_HANDFR + 2] = rDir.z * tension * wR;
  } else if (oTask == T_STAND && tp.taskMode == MODE_TILLER) {
    let fLat = -EP[ep + E_PREVP] * EP[ep + E_PREVP + 3] * 0.5;
    let lx = EP[ep + E_PREVP + 1]; let lz = EP[ep + E_PREVP + 2];
    C[c + C_HANDFL] = lx * fLat; C[c + C_HANDFL + 2] = lz * fLat;
    C[c + C_HANDFR] = lx * fLat; C[c + C_HANDFR + 2] = lz * fLat;
  } else if (oTask == T_STAND && tp.taskMode == MODE_SWORD) {
    // Real 1.0 kg naval cutlass in right hand + 0.8 kg buckler in left hand!
    C[c + C_HANDFR + 1] = -10.0;
    C[c + C_HANDFL + 1] = -8.0;
  }
  if (EP[ep + E_PUSHMAX] > 0.0) {
    if (EP[ep + E_STEP] == EP[ep + E_PUSHNEXT]) {
      let a = rand() * 6.283; let mag = EP[ep + E_PUSHMAX] * (0.4 + 0.6 * rand());
      EP[ep + E_PUSHF] = cos(a) * mag; EP[ep + E_PUSHF + 1] = 0.0; EP[ep + E_PUSHF + 2] = sin(a) * mag;
      EP[ep + E_PUSHT] = select(10.0, 4.0, oTask == T_STAND && tp.taskMode == MODE_SWORD);
      EP[ep + E_PUSHNEXT] = EP[ep + E_STEP] + 60.0 + floor(rand() * 90.0);
    }
    if (EP[ep + E_PUSHT] > 0.0) {
      EP[ep + E_PUSHT] -= 1.0;
      if (oTask == T_STAND && tp.taskMode == MODE_SWORD) {
        // Real blade-clash / buckler-block impulse directly on the weapon/shield hand!
        C[c + C_HANDFR] += EP[ep + E_PUSHF]; C[c + C_HANDFR + 2] += EP[ep + E_PUSHF + 2];
      } else {
        C[c + C_EXTF] = EP[ep + E_PUSHF]; C[c + C_EXTF + 1] = EP[ep + E_PUSHF + 1]; C[c + C_EXTF + 2] = EP[ep + E_PUSHF + 2];
      }
    }
  }
}
`;
  const gae = /* wgsl */`
${SHARED}
@group(0) @binding(0) var<uniform> tp: TP;
@group(0) @binding(1) var<storage, read> REW: array<f32>;
@group(0) @binding(2) var<storage, read> LOGPVAL: array<f32>;
@group(0) @binding(3) var<storage, read_write> ADVRET: array<f32>;
@group(0) @binding(4) var<storage, read_write> ADVSUM: array<f32>;
fn finite(x: f32) -> f32 { return select(0.0, x, abs(x) < 1e6); }
@compute @workgroup_size(64) fn gae(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= tp.count) { return; }
  let e = i32(gid.x); let N = i32(tp.count); let T = i32(tp.T);
  var g = 0.0; var sum = 0.0; var sq = 0.0;
  for (var t = T - 1; t >= 0; t--) {
    let k = t * N + e;
    let v = finite(LOGPVAL[k * 2 + 1]);
    let flag = REW[k * E_REW_STRIDE + 1];
    var next = finite(LOGPVAL[((t + 1) * N + e) * 2 + 1]);
    if (flag == 1.0) { next = 0.0; } else if (flag == 2.0) { next = finite(REW[k * E_REW_STRIDE + 2]); }
    let delta = finite(REW[k * E_REW_STRIDE]) + tp.gamma * next - v;
    g = delta + select(tp.gamma * tp.lambda * g, 0.0, flag > 0.5);
    ADVRET[k * 2] = g; ADVRET[k * 2 + 1] = g + v;
    sum += g; sq += g * g;
  }
  ADVSUM[e * 2] = sum; ADVSUM[e * 2 + 1] = sq;
}
`;
  return { G, L, E, POSE_STRIDE, policy, backward, apply, task, observe, gae };
}
