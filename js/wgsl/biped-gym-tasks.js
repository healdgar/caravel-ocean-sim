// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The gym's tasks as compute passes, so a whole rollout stays on the GPU: scoring a tick, ending and restarting
// episodes, packing the next observation and control record, and advantage estimation.
// The same rules in JavaScript are scripts/biped-develop-tasks.mjs (used for CPU roll-outs and clips);
// scripts/check-biped-gym-tasks.mjs holds the two against each other.
import { BIPED_JOINT_SPECS, BIPED_BODY, BIPED_J, buildBipedTorqueModel } from '../biped-torque-sim.js';
import { DEV_OBS_GOAL, DEV_NUM_TASKS } from '../biped-develop-policy.js';
import { BPG } from './biped-physics.js';
import { GYM, GYM_COMMON_WGSL, gymNetsWgsl } from './biped-gym.js';

export const EPL = Object.freeze({
  TASK: 0, LEVEL: 1, STEP: 2, MAXSTEPS: 3, GOALX: 4, GOALZ: 5, SPEED: 6, STARTDIST: 7, HASGOAL: 8,
  PUSHT: 9, PUSHNEXT: 10, PUSHF: 11, PUSHMAX: 14, HASRAIL: 15, RAILX: 16, RAILY: 17, RAILZ: 18, RAILNX: 19, RAILNZ: 20,
  METRIC: 21, METRICN: 22, STOODSTEPS: 23, STOODAT: 24, AIRL: 25, AIRR: 26, EPRET: 27, FRESH: 28, EPCOUNT: 29, PROGRESS: 30,
  STRIDE: 32,
  STAT_FIELDS: 6, STAT_STRIDE: DEV_NUM_TASKS * 6, REW_STRIDE: 3, OBSSTAT_STRIDE: DEV_OBS_GOAL * 2,
});

const fArr = (a) => `array<f32, ${a.length}>(${Array.from(a, (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v))).join(', ')})`;
const spec = (k) => fArr(Float32Array.from(BIPED_JOINT_SPECS, (s) => s[k]));
const models = [buildBipedTorqueModel({ sex: 'male' }), buildBipedTorqueModel({ sex: 'female' })];
const L = BPG, E = EPL, J = BIPED_J, B = BIPED_BODY;
const standQ = Float32Array.from(BIPED_JOINT_SPECS, (s) => s.def);
standQ[J.ELBOW_L] = standQ[J.ELBOW_R] = 0.46;
standQ[J.SHOULDER_L_ROLL] = standQ[J.SHOULDER_R_ROLL] = 0.27;

const SHARED = /* wgsl */`
${GYM_COMMON_WGSL}
const OU: i32 = ${L.OU}; const ST: i32 = ${L.ST}; const CT: i32 = ${L.CT};
${Object.entries(L).filter(([k]) => /^(O_|S_|C_)/.test(k)).map(([k, v]) => `const ${k}: i32 = ${v};`).join(' ')}
${Object.entries(E).map(([k, v]) => `const E_${k}: i32 = ${v};`).join(' ')}
const NTASK: i32 = ${DEV_NUM_TASKS}; const OBS_GOAL: i32 = ${DEV_OBS_GOAL};
const T_DRAG: i32 = 0; const T_CRAWL: i32 = 1; const T_RIGID: i32 = 2; const T_STANDUP: i32 = 3; const T_BRACED: i32 = 4; const T_STAND: i32 = 5; const T_WALK: i32 = 6;
const Q_MIN = ${spec('min')};
const Q_MAX = ${spec('max')};
const Q_DEF = ${spec('def')};
const TAU_MAX = ${spec('maxTau')};
const V_MAX = ${spec('vMax')};
const STAND_Q = ${fArr(standQ)};
const EP_STEPS = array<f32, 7>(300.0, 300.0, 300.0, 400.0, 400.0, 400.0, 500.0);
// Per sex: total mass, thigh length, standing pelvis height.
const MODEL_MASS = array<f32, 2>(${models[0].totalMass}, ${models[1].totalMass});
const MODEL_THIGH = array<f32, 2>(${models[0].thighLen}, ${models[1].thighLen});
const MODEL_STANDY = array<f32, 2>(${models[0].standPelvisY}, ${models[1].standPelvisY});
const B_THORAX: i32 = ${B.THORAX}; const B_HEAD: i32 = ${B.HEAD}; const B_ELBOW_L: i32 = ${B.ELBOW_L}; const B_ELBOW_R: i32 = ${B.ELBOW_R};
const B_UPPERARM_L: i32 = ${B.UPPERARM_L}; const B_UPPERARM_R: i32 = ${B.UPPERARM_R}; const B_SHIN_L: i32 = ${B.SHIN_L}; const B_SHIN_R: i32 = ${B.SHIN_R};
struct TP {
  count: u32, tick: u32, seed: u32, T: u32,
  rewardScale: f32, statN: f32, gamma: f32, lambda: f32,
  cdf: array<vec4f, 2>,
  levels: array<vec4f, 2>,
};
fn tpCdf(k: i32) -> f32 { return tp.cdf[k / 4][k % 4]; }
fn tpLevel(k: i32) -> f32 { return tp.levels[k / 4][k % 4]; }
`;

// Observation of body e from its output record, identical to packDevObservations.
const PACK_OBS = /* wgsl */`
fn packObs(e: i32, x: ptr<function, array<f32, ${GYM.OBS}>>) {
  let o = e * OU; let ep = e * E_STRIDE;
  let mg = MODEL_MASS[e & 1] * 9.80665;
  let pos = vec3f(O[o + O_POS], O[o + O_POS + 1], O[o + O_POS + 2]);
  (*x)[0] = clamp(pos.y - 0.5, -1.0, 1.0);
  (*x)[1] = O[o + O_R + 3]; (*x)[2] = O[o + O_R + 4]; (*x)[3] = O[o + O_R + 5];
  for (var k = 0; k < 3; k++) {
    (*x)[4 + k] = clamp(O[o + O_V0 + 3 + k] / 3.0, -2.5, 2.5);
    (*x)[7 + k] = clamp(O[o + O_V0 + k] / 4.0, -2.5, 2.5);
  }
  for (var j = 0; j < NJ; j++) {
    (*x)[10 + j] = clamp(O[o + O_Q + j] - Q_DEF[j], -2.5, 2.5);
    (*x)[51 + j] = clamp(O[o + O_QD + j] / 12.0, -2.5, 2.5);
  }
  (*x)[92] = O[o + O_FLAGS]; (*x)[93] = O[o + O_FLAGS + 1];
  (*x)[94] = clamp(O[o + O_FOOTF] / mg, 0.0, 2.5); (*x)[95] = clamp(O[o + O_FOOTF + 1] / mg, 0.0, 2.5);
  (*x)[96] = O[o + O_FLAGS + 6]; (*x)[97] = O[o + O_FLAGS + 7];
  (*x)[98] = clamp(O[o + O_NONFOOT] / mg, 0.0, 2.5);
  let r0 = vec3f(O[o + O_R], O[o + O_R + 3], O[o + O_R + 6]);
  let r1 = vec3f(O[o + O_R + 1], O[o + O_R + 4], O[o + O_R + 7]);
  let r2 = vec3f(O[o + O_R + 2], O[o + O_R + 5], O[o + O_R + 8]);
  for (var k = 0; k < 4; k++) {
    let src = o + O_FOOTL + k * 3;
    let d = vec3f(O[src], O[src + 1], O[src + 2]) - pos;
    (*x)[99 + k * 3] = clamp(dot(r0, d), -1.5, 1.5); (*x)[100 + k * 3] = clamp(dot(r1, d), -1.5, 1.5); (*x)[101 + k * 3] = clamp(dot(r2, d), -1.5, 1.5);
  }
  (*x)[111] = clamp(O[o + O_PW + B_HEAD * 3 + 1] - 0.8, -1.0, 1.0);
  (*x)[112] = 0.0; (*x)[113] = 0.0; (*x)[114] = 0.0;
  if (EP[ep + E_HASGOAL] > 0.5) {
    let g = vec3f(EP[ep + E_GOALX] - pos.x, 0.0, EP[ep + E_GOALZ] - pos.z);
    let d = length(g);
    if (d > 1e-4) {
      let sc = min(1.0, d) / d;
      (*x)[112] = dot(r0, g) * sc; (*x)[113] = dot(r1, g) * sc; (*x)[114] = dot(r2, g) * sc;
    }
  }
  (*x)[115] = clamp(EP[ep + E_SPEED], 0.0, 3.0);
  let task = i32(EP[ep + E_TASK]);
  for (var k = 0; k < NTASK; k++) { (*x)[116 + k] = select(0.0, 1.0, k == task); }
}
`;

const RNG = /* wgsl */`
var<private> rs: u32;
fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn rand() -> f32 { rs = pcg(rs); return f32(rs >> 8u) / 16777216.0; }
`;

// After physics: score the tick, and end and restart episodes.
export const GYM_TASK_WGSL = /* wgsl */`
${SHARED}
@group(0) @binding(0) var<uniform> tp: TP;
@group(0) @binding(1) var<storage, read> P: array<f32>;
@group(0) @binding(2) var<storage, read> O: array<f32>;
@group(0) @binding(3) var<storage, read> FA: array<f32>;
@group(0) @binding(4) var<storage, read_write> PREVFA: array<f32>;
@group(0) @binding(5) var<storage, read_write> EP: array<f32>;
@group(0) @binding(6) var<storage, read_write> S: array<f32>;
@group(0) @binding(7) var<storage, read_write> REW: array<f32>;
@group(0) @binding(8) var<storage, read_write> STATS: array<f32>;
${gymNetsWgsl('P')}
${PACK_OBS}
${RNG}
fn ob3(o: i32) -> vec3f { return vec3f(O[o], O[o + 1], O[o + 2]); }
fn setQ(s: i32, j: i32, v: f32) { S[s + S_Q + j] = v; }
fn setBoth(s: i32, jL: i32, v: f32) { S[s + S_Q + jL] = v; S[s + S_Q + jL + select(7, 9, jL >= 23)] = v; }
fn poseProne(s: i32) {
  setBoth(s, ${J.SHOULDER_L_PITCH}, 2.3 + (rand() - 0.5) * 0.7);
  setBoth(s, ${J.SHOULDER_L_ROLL}, 0.35 + rand() * 0.3);
  setBoth(s, ${J.ELBOW_L}, 0.5 + rand() * 0.6);
  setBoth(s, ${J.WRIST_L_PITCH}, -0.4);
  setBoth(s, ${J.KNEE_L}, 0.05 + rand() * 0.15);
  let a = (rand() - 0.5) * 0.6;
  S[s + S_Q + ${J.SHOULDER_L_PITCH}] += a; S[s + S_Q + ${J.SHOULDER_R_PITCH}] -= a;
}
fn poseQuadruped(s: i32) {
  setBoth(s, ${J.HIP_L_PITCH}, 1.45 + (rand() - 0.5) * 0.16);
  setBoth(s, ${J.KNEE_L}, 1.55 + (rand() - 0.5) * 0.16);
  setBoth(s, ${J.ANKLE_L_PITCH}, -0.6);
  setBoth(s, ${J.SHOULDER_L_PITCH}, 1.45 + (rand() - 0.5) * 0.16);
  setBoth(s, ${J.ELBOW_L}, 0.12);
  setBoth(s, ${J.WRIST_L_PITCH}, -1.2);
  let d = (rand() - 0.5) * 0.5;
  S[s + S_Q + ${J.SHOULDER_L_PITCH}] += d; S[s + S_Q + ${J.SHOULDER_R_PITCH}] -= d;
  S[s + S_Q + ${J.HIP_L_PITCH}] -= d; S[s + S_Q + ${J.HIP_R_PITCH}] += d;
}
fn posePlank(s: i32) {
  setBoth(s, ${J.HIP_L_PITCH}, 0.02 + (rand() - 0.5) * 0.10);
  setBoth(s, ${J.KNEE_L}, 0.04);
  setBoth(s, ${J.ANKLE_L_PITCH}, 0.45);
  setBoth(s, ${J.TOE_L_PITCH}, 0.8);
  setBoth(s, ${J.SHOULDER_L_PITCH}, 1.35 + (rand() - 0.5) * 0.10);
  setBoth(s, ${J.ELBOW_L}, 0.10);
  setBoth(s, ${J.WRIST_L_PITCH}, -1.2);
}
fn poseCrouch(s: i32, depth: f32) {
  setBoth(s, ${J.KNEE_L}, 0.16 + depth * 1.95);
  setBoth(s, ${J.HIP_L_PITCH}, 0.08 + depth * 1.75);
  setBoth(s, ${J.ANKLE_L_PITCH}, 0.10 + depth * 0.50);
  setQ(s, ${J.LUMBAR_PITCH}, 0.02 + depth * 0.25);
  setBoth(s, ${J.SHOULDER_L_PITCH}, 0.04 + depth * 0.9);
}

// New episode for body e: task, pose, orientation and goal. The physics refresh pass stands it on the ground.
fn startEpisode(e: i32) {
  let s = e * ST; let ep = e * E_STRIDE;
  let r = rand();
  var task = NTASK - 1;
  for (var k = NTASK - 1; k >= 0; k--) { if (r < tpCdf(k)) { task = k; } }
  let level = tpLevel(task);
  for (var k = 0; k < ST; k++) { S[s + k] = 0.0; }
  for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = Q_DEF[j]; S[s + S_ACTP + j] = 0.05; S[s + S_ACTN + j] = 0.05; }
  let count = EP[ep + E_EPCOUNT];
  for (var k = 0; k < E_STRIDE; k++) { EP[ep + k] = 0.0; }
  EP[ep + E_EPCOUNT] = count + 1.0;
  EP[ep + E_TASK] = f32(task); EP[ep + E_LEVEL] = level; EP[ep + E_MAXSTEPS] = EP_STEPS[task];
  EP[ep + E_STOODAT] = -1.0; EP[ep + E_PUSHNEXT] = 99999.0; EP[ep + E_FRESH] = 1.0;
  var pitch = 0.0; var roll = 0.0;
  var goalDist = 0.0; var goalSpread = 0.0;
  let standY = MODEL_STANDY[e & 1];
  if (task == T_DRAG) {
    poseProne(s); pitch = 1.48 + (rand() - 0.5) * 0.1; roll = (rand() - 0.5) * 0.2;
    goalDist = 5.0; goalSpread = 0.15 + 1.2 * level; EP[ep + E_SPEED] = 0.3;
  } else if (task == T_CRAWL) {
    if (rand() < 0.25 + 0.35 * level) { poseProne(s); pitch = 1.48; } else { poseQuadruped(s); pitch = 1.40; }
    goalDist = 6.0; goalSpread = 0.15 + 1.2 * level; EP[ep + E_SPEED] = 0.5;
  } else if (task == T_RIGID) {
    if (rand() < 0.35 * level) { poseQuadruped(s); pitch = 1.40; } else { posePlank(s); pitch = 1.15; }
    EP[ep + E_PUSHMAX] = 30.0 + 120.0 * level; EP[ep + E_PUSHNEXT] = 40.0 + floor(rand() * 60.0);
  } else if (task == T_STANDUP) {
    let tiers = min(4, i32(floor(level * 5.0)));
    var tier = tiers;
    if (rand() >= 0.55) { tier = i32(floor(rand() * f32(tiers + 1))); }
    if (tier == 0) { poseCrouch(s, 0.15 + rand() * 0.45); }
    else if (tier == 1) { poseCrouch(s, 0.6 + rand() * 0.4); pitch = 0.15; }
    else if (tier == 2) { poseQuadruped(s); pitch = 1.40; }
    else if (tier == 3) { poseProne(s); pitch = 1.48; }
    else { pitch = select(1.48, -1.48, rand() < 0.7); roll = (rand() - 0.5) * 2.4; }
  } else if (task == T_BRACED || task == T_STAND) {
    poseCrouch(s, rand() * 0.12);
    if (task == T_BRACED) { setBoth(s, ${J.SHOULDER_L_PITCH}, 0.75); setBoth(s, ${J.ELBOW_L}, 0.85); }
    pitch = (rand() - 0.5) * 0.08; roll = (rand() - 0.5) * 0.06;
    EP[ep + E_PUSHMAX] = select(20.0 + 160.0 * level, 60.0 + 240.0 * level, task == T_BRACED);
    EP[ep + E_PUSHNEXT] = 50.0 + floor(rand() * 60.0);
  } else {
    poseCrouch(s, rand() * 0.08);
    goalDist = 30.0; goalSpread = 0.2 + 1.3 * level;
    EP[ep + E_SPEED] = 0.7 + rand() * (0.5 + 0.9 * level);
    EP[ep + E_PUSHMAX] = 80.0 * level; EP[ep + E_PUSHNEXT] = 80.0 + floor(rand() * 80.0);
  }
  let yaw = (rand() - 0.5) * 6.28;
  let cy = cos(yaw * 0.5); let sy = sin(yaw * 0.5); let cp = cos(pitch * 0.5); let sp = sin(pitch * 0.5); let cr = cos(roll * 0.5); let sr = sin(roll * 0.5);
  let q = normalize(vec4f(cy * sp * cr + sy * cp * sr, sy * cp * cr - cy * sp * sr, cy * cp * sr - sy * sp * cr, cy * cp * cr + sy * sp * sr));
  S[s + S_QUAT] = q.x; S[s + S_QUAT + 1] = q.y; S[s + S_QUAT + 2] = q.z; S[s + S_QUAT + 3] = q.w;
  S[s + S_POS + 1] = 1.0;
  S[s + S_FRESH] = 1.0;
  // Forward on the ground: toward the head when lying, along the chest normal when upright.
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
  if (task == T_BRACED) {
    EP[ep + E_HASRAIL] = 1.0; EP[ep + E_RAILNX] = f.x; EP[ep + E_RAILNZ] = f.y;
    EP[ep + E_RAILX] = f.x * 0.36; EP[ep + E_RAILZ] = f.y * 0.36; EP[ep + E_RAILY] = standY + 0.02;
  }
  for (var k = 0; k < ACT; k++) { PREVFA[e * ACT + k] = 0.0; }
}

fn railDist(ep: i32, p: vec3f) -> f32 {
  let along = (p.x - EP[ep + E_RAILX]) * EP[ep + E_RAILNX] + (p.z - EP[ep + E_RAILZ]) * EP[ep + E_RAILNZ];
  return length(vec2f(along, p.y - EP[ep + E_RAILY]));
}
fn criticAt(e: i32) -> f32 {
  var x: array<f32, ${GYM.OBS}>; var xm: array<f32, ${GYM.OBS}>;
  packObs(e, &x);
  for (var i = 0; i < OBS; i++) { x[i] = clamp((x[i] - P[P_MEAN + i]) * P[P_INVSTD + i], -5.0, 5.0); }
  for (var i = 0; i < OBS; i++) { xm[i] = x[OBS_MIDX[i]] * OBS_MSGN[i]; }
  var h1: array<f32, ${GYM.H1}>; var h2: array<f32, ${GYM.H2}>;
  return 0.5 * (criticFwd(&x, &h1, &h2) + criticFwd(&xm, &h1, &h2));
}

@compute @workgroup_size(64) fn score(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= tp.count) { return; }
  let e = i32(gid.x);
  let o = e * OU; let ep = e * E_STRIDE; let sexI = e & 1;
  rs = pcg(pcg(tp.seed ^ (tp.tick * 0x9E3779B9u)) ^ (gid.x * 0x85EBCA6Bu + 0x27D4EB2Fu));
  let task = i32(EP[ep + E_TASK]);
  let mg = MODEL_MASS[sexI] * 9.80665; let thighLen = MODEL_THIGH[sexI]; let standY = MODEL_STANDY[sexI];
  let pos = ob3(o + O_POS);
  let up = O[o + O_R + 4]; let faceDown = -O[o + O_R + 5];
  let pelvisH = pos.y;
  let thoraxH = O[o + O_PW + B_THORAX * 3 + 1]; let headH = O[o + O_PW + B_HEAD * 3 + 1];
  let cv = ob3(o + O_COMV);
  let spd = length(cv.xz);
  let otherF = max(0.0, O[o + O_NONFOOT] - O[o + O_HANDF]);
  var tauN = 0.0; var legN = 0.0; var qdN = 0.0; var rate = 0.0; var limN = 0.0;
  for (var j = 0; j < NJ; j++) {
    let t = O[o + O_TAU + j] / TAU_MAX[j]; tauN += t * t;
    if (j >= 9 && j <= 22) { legN += t * t; }
    let v = O[o + O_QD + j] / V_MAX[j]; qdN += v * v;
    let half = 0.5 * (Q_MAX[j] - Q_MIN[j]); let mid = 0.5 * (Q_MAX[j] + Q_MIN[j]);
    let ex = abs(O[o + O_Q + j] - mid) - 0.94 * half;
    if (ex > 0.0) { limN += ex * ex; }
  }
  for (var k = 0; k < ACT; k++) { let d = FA[e * ACT + k] - PREVFA[e * ACT + k]; rate += d * d; PREVFA[e * ACT + k] = FA[e * ACT + k]; }
  tauN /= f32(NJ); legN /= 14.0; qdN /= f32(NJ); rate /= f32(ACT);
  let brace = 0.5 + 0.5 * clamp(FA[e * ACT + NJ], -1.0, 1.0);
  var pen = 0.25 * tauN + 0.35 * rate + 6.0 * limN + 0.03 * brace + min(0.3, O[o + O_SCPEAK] / 1500.0);
  var toward = 0.0; var dist = 1.0;
  let hasGoal = EP[ep + E_HASGOAL] > 0.5;
  var gdir = vec2f(0.0, 1.0);
  if (hasGoal) {
    let g = vec2f(EP[ep + E_GOALX] - pos.x, EP[ep + E_GOALZ] - pos.z);
    dist = max(length(g), 1e-6);
    gdir = g / dist;
    toward = dot(cv.xz, gdir);
    EP[ep + E_PROGRESS] = EP[ep + E_STARTDIST] - dist;
  }
  let speed = EP[ep + E_SPEED];
  let footL = O[o + O_FLAGS] > 0.5; let footR = O[o + O_FLAGS + 1] > 0.5;
  let palmL = O[o + O_FLAGS + 6] > 0.5; let palmR = O[o + O_FLAGS + 7] > 0.5;
  let feet = select(0.0, 0.5, footL) + select(0.0, 0.5, footR);
  var r = 0.0; var fell = false;
  if (task == T_DRAG) {
    let face = clamp(faceDown, 0.0, 1.0);
    r = clamp(toward / speed, -0.3, 1.0) * face + 0.25 * face + 0.10 * select(0.0, 1.0, pelvisH < 0.30) - 0.5 * min(1.0, legN * 6.0);
    pen += 0.05 * qdN;
    EP[ep + E_METRIC] += toward; EP[ep + E_METRICN] += 1.0;
  } else if (task == T_CRAWL) {
    // Hands and knees: trunk level and off the ground, head up, knees down, opposite hand and knee leading together.
    let face = clamp((faceDown - 0.2) / 0.5, 0.0, 1.0);
    let hT = thighLen + 0.03;
    let rH = clamp((pelvisH - 0.13) / (hT - 0.13), 0.0, 1.0) - clamp((pelvisH - hT - 0.08) / 0.15, 0.0, 1.0);
    let tH = clamp((thoraxH - 0.13) / (hT - 0.13), 0.0, 1.0) - clamp((thoraxH - hT - 0.12) / 0.15, 0.0, 1.0);
    let lv = (pelvisH - thoraxH) / 0.10;
    let kneeL = ob3(o + O_PW + B_SHIN_L * 3); let kneeR = ob3(o + O_PW + B_SHIN_R * 3);
    let kneeLow = clamp(1.0 - (max(kneeL.y, kneeR.y) - 0.12) / 0.15, 0.0, 1.0);
    let headUp = clamp((headH - thoraxH + 0.05) / 0.15, 0.0, 1.0);
    let posture = max(0.0, rH) * max(0.0, tH) * exp(-lv * lv) * kneeLow * (0.5 + 0.5 * headUp);
    let dHv = ob3(o + O_HANDL) - ob3(o + O_HANDR); let dKv = kneeL - kneeR;
    let diag = clamp(-dot(dHv.xz, gdir) * dot(dKv.xz, gdir) / 0.02, 0.0, 1.0);
    let elbH = min(O[o + O_PW + B_ELBOW_L * 3 + 1], O[o + O_PW + B_ELBOW_R * 3 + 1]);
    r = clamp(toward / speed, -0.3, 1.0) * posture * face + 0.40 * posture * face + 0.10 * face
      + 0.15 * diag * posture * face + 0.05 * clamp((elbH - 0.08) / 0.15, 0.0, 1.0);
    pen += 0.05 * qdN;
    EP[ep + E_METRIC] += toward * select(0.0, 1.0, pelvisH > 0.28 && thoraxH > 0.28 && kneeLow > 0.5 && headH > thoraxH - 0.05); EP[ep + E_METRICN] += 1.0;
  } else if (task == T_RIGID) {
    let sh = 0.5 * (ob3(o + O_PW + B_UPPERARM_L * 3) + ob3(o + O_PW + B_UPPERARM_R * 3));
    let ft = 0.5 * (ob3(o + O_FOOTL) + ob3(o + O_FOOTR));
    let a = pos - sh; let b = ft - pos;
    let den = length(a) * length(b);
    let c = dot(a, b) / select(1.0, den, den > 0.0);
    let straight = clamp((c - 0.75) / 0.23, 0.0, 1.0);
    let face = clamp((faceDown - 0.3) / 0.4, 0.0, 1.0);
    let hP = clamp((pelvisH - 0.13) / 0.17, 0.0, 1.0);
    let clean = exp(-otherF / (0.08 * mg));
    let palms = select(0.0, 0.5, palmL) + select(0.0, 0.5, palmR);
    let still = exp(-4.0 * (spd * spd + cv.y * cv.y));
    r = face * (0.55 * straight * hP * clean + 0.20 * hP * clean + 0.15 * palms * feet + 0.20 * still * straight * hP);
    pen += 0.08 * qdN;
    EP[ep + E_METRIC] += select(0.0, 1.0, straight > 0.8 && hP > 0.8 && otherF < 0.05 * mg && faceDown > 0.5); EP[ep + E_METRICN] += 1.0;
  } else if (task == T_STANDUP) {
    let hh = clamp((headH - 0.15) / (standY + 0.50 - 0.15), 0.0, 1.0);
    let ph = clamp((pelvisH - 0.10) / (standY * 0.97 - 0.10), 0.0, 1.0);
    let upr = clamp(up, 0.0, 1.0);
    let isUp = ph > 0.9 && upr > 0.9;
    r = 0.35 * hh + 0.30 * ph + 0.20 * upr * ph + 0.15 * feet * ph;
    if (isUp) { r += 0.5 * exp(-3.0 * spd * spd) * exp(-otherF / (0.05 * mg)); }
    pen += 0.20 * qdN;
    if (isUp && spd < 0.35) {
      EP[ep + E_STOODSTEPS] += 1.0;
      if (EP[ep + E_STOODSTEPS] == 25.0 && EP[ep + E_STOODAT] < 0.0) { EP[ep + E_STOODAT] = EP[ep + E_STEP]; }
    } else { EP[ep + E_STOODSTEPS] = 0.0; }
  } else if (task == T_STAND || task == T_BRACED) {
    fell = pelvisH < 0.55 || up < 0.5;
    let braced = task == T_BRACED;
    var msd = 0.0;
    for (var j = 0; j < NJ; j++) {
      if (braced && j >= 23) { continue; }
      let d = O[o + O_Q + j] - STAND_Q[j]; msd += d * d;
    }
    let upr = clamp(up, 0.0, 1.0);
    let hd = (pelvisH - (standY - 0.012)) / 0.06;
    r = 0.30 * upr * upr + 0.25 * exp(-hd * hd) + 0.20 * exp(-4.0 * spd * spd) + 0.20 * exp(-1.5 * msd) + 0.10 * feet - min(0.3, otherF / mg);
    if (braced) {
      let dL = railDist(ep, ob3(o + O_HANDL)) / 0.15; let dR = railDist(ep, ob3(o + O_HANDR)) / 0.15;
      r += 0.15 * (exp(-dL * dL) + exp(-dR * dR));
    }
    pen += 0.05 * qdN;
    EP[ep + E_METRIC] += 1.0; EP[ep + E_METRICN] += 1.0;
  } else {
    fell = pelvisH < 0.55 || up < 0.5;
    let upr = clamp(up, 0.0, 1.0);
    let fz = vec2f(O[o + O_R + 2], O[o + O_R + 8]);
    let fn_ = length(fz);
    let facing = dot(fz, gdir) / select(1.0, fn_, fn_ > 0.0);
    let lat = cv.x * gdir.y - cv.z * gdir.x;
    let hd = (pelvisH - (standY - 0.03)) / 0.08;
    var stepR = 0.0;
    if (footL) { if (EP[ep + E_AIRL] > 0.0) { stepR += clamp(EP[ep + E_AIRL] * 0.02 - 0.20, -0.2, 0.30) * 4.0; } EP[ep + E_AIRL] = 0.0; } else { EP[ep + E_AIRL] += 1.0; }
    if (footR) { if (EP[ep + E_AIRR] > 0.0) { stepR += clamp(EP[ep + E_AIRR] * 0.02 - 0.20, -0.2, 0.30) * 4.0; } EP[ep + E_AIRR] = 0.0; } else { EP[ep + E_AIRR] += 1.0; }
    let sv = (toward - speed) / 0.35;
    r = 0.9 * exp(-sv * sv) + 0.25 * clamp(facing, -1.0, 1.0) + 0.25 * upr * upr + 0.15 * exp(-hd * hd)
      + stepR - 0.4 * min(1.0, lat * lat) - select(0.0, 0.15, !footL && !footR) - min(0.3, otherF / mg);
    pen += 0.03 * qdN;
    EP[ep + E_METRIC] += toward / speed; EP[ep + E_METRICN] += 1.0;
  }
  EP[ep + E_STEP] += 1.0;
  var rew = r - pen - select(0.0, 5.0, fell);
  // A state that left the representable range ends the episode as a fall.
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
    else if (task == T_CRAWL) { success = select(0.0, 1.0, mean >= 0.20); }
    else if (task == T_RIGID) { success = select(0.0, 1.0, mean >= 0.70); }
    else if (task == T_STANDUP) {
      let stood = EP[ep + E_STOODAT] >= 0.0;
      success = select(0.0, 1.0, stood && EP[ep + E_STOODSTEPS] >= 25.0);
      metric = select(9.0, EP[ep + E_STOODAT] * 0.02, stood);
    } else if (task == T_WALK) { success = select(0.0, 1.0, !fell && mean >= 0.7); }
    else { success = select(1.0, 0.0, fell); metric = EP[ep + E_STEP] * 0.02; }
    let so = e * E_STAT_STRIDE + task * E_STAT_FIELDS;
    STATS[so] += 1.0; STATS[so + 1] += success; STATS[so + 2] += metric; STATS[so + 3] += EP[ep + E_EPRET]; STATS[so + 4] += EP[ep + E_STEP]; STATS[so + 5] += select(0.0, 1.0, fell);
    if (timeout) { REW[k + 2] = criticAt(e); }
    startEpisode(e);
  }
}

// Used once at start-up and whenever every body should begin a new episode.
@compute @workgroup_size(64) fn restart(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= tp.count) { return; }
  rs = pcg(pcg(tp.seed ^ 0x51ED270Bu) ^ (gid.x * 0x85EBCA6Bu + 0x27D4EB2Fu));
  let e = i32(gid.x);
  startEpisode(e);
  // Staggered first episodes, so the bodies do not all restart on the same tick.
  let ep = e * E_STRIDE;
  EP[ep + E_MAXSTEPS] = 30.0 + floor(rand() * (EP[ep + E_MAXSTEPS] - 30.0));
}
`;

// After the refresh pass: pack every body's next observation and its control record (pushes, rail, sex).
export const GYM_OBSERVE_WGSL = /* wgsl */`
${SHARED}
@group(0) @binding(0) var<uniform> tp: TP;
@group(0) @binding(1) var<storage, read> O: array<f32>;
@group(0) @binding(2) var<storage, read_write> EP: array<f32>;
@group(0) @binding(3) var<storage, read_write> OBSRAW: array<f32>;
@group(0) @binding(4) var<storage, read_write> C: array<f32>;
@group(0) @binding(5) var<storage, read_write> OBSSTAT: array<f32>;
${PACK_OBS}
${RNG}
@compute @workgroup_size(64) fn observe(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= tp.count) { return; }
  let e = i32(gid.x);
  let ep = e * E_STRIDE; let c = e * CT;
  rs = pcg(pcg(tp.seed ^ (tp.tick * 0x9E3779B9u) ^ 0xA511E9B3u) ^ (gid.x * 0x85EBCA6Bu + 0x27D4EB2Fu));
  var x: array<f32, ${GYM.OBS}>;
  packObs(e, &x);
  for (var i = 0; i < OBS; i++) { OBSRAW[e * RAW + i] = x[i]; }
  OBSRAW[e * RAW + OBS] = EP[ep + E_FRESH];
  EP[ep + E_FRESH] = 0.0;
  if (f32(e) < tp.statN) {
    let so = e * E_OBSSTAT_STRIDE;
    let clear = tp.tick == 0u;
    for (var i = 0; i < OBS_GOAL; i++) {
      OBSSTAT[so + i] = select(OBSSTAT[so + i], 0.0, clear) + x[i];
      OBSSTAT[so + OBS_GOAL + i] = select(OBSSTAT[so + OBS_GOAL + i], 0.0, clear) + x[i] * x[i];
    }
  }
  // Control record for the coming tick (the policy pass fills the joint targets and the trunk brace).
  for (var k = C_BRACE; k < CT; k++) { C[c + k] = 0.0; }
  C[c + C_BRACE] = 0.5;
  C[c + C_GRAV + 1] = -9.80665;
  C[c + C_SEX] = f32(e & 1); C[c + C_MU] = 0.85;
  C[c + C_RAILR] = 0.022; C[c + C_RAILMU] = 0.9;
  if (EP[ep + E_PUSHMAX] > 0.0) {
    if (EP[ep + E_STEP] == EP[ep + E_PUSHNEXT]) {
      let a = rand() * 6.283; let mag = EP[ep + E_PUSHMAX] * (0.4 + 0.6 * rand());
      EP[ep + E_PUSHF] = cos(a) * mag; EP[ep + E_PUSHF + 1] = 0.0; EP[ep + E_PUSHF + 2] = sin(a) * mag;
      EP[ep + E_PUSHT] = 10.0;
      EP[ep + E_PUSHNEXT] = EP[ep + E_STEP] + 60.0 + floor(rand() * 90.0);
    }
    if (EP[ep + E_PUSHT] > 0.0) {
      EP[ep + E_PUSHT] -= 1.0;
      C[c + C_EXTF] = EP[ep + E_PUSHF]; C[c + C_EXTF + 1] = EP[ep + E_PUSHF + 1]; C[c + C_EXTF + 2] = EP[ep + E_PUSHF + 2];
    }
  }
  if (EP[ep + E_HASRAIL] > 0.5) {
    C[c + C_RAIL] = 1.0; C[c + C_RAILP] = EP[ep + E_RAILX]; C[c + C_RAILP + 1] = EP[ep + E_RAILY]; C[c + C_RAILP + 2] = EP[ep + E_RAILZ];
    C[c + C_RAILN] = EP[ep + E_RAILNX]; C[c + C_RAILN + 1] = EP[ep + E_RAILNZ];
  }
}
`;

// After a rollout: generalised advantage estimation for each body, bootstrapping through time limits but not falls.
export const GYM_GAE_WGSL = /* wgsl */`
${SHARED}
@group(0) @binding(0) var<uniform> tp: TP;
@group(0) @binding(1) var<storage, read> REW: array<f32>;
@group(0) @binding(2) var<storage, read> LOGPVAL: array<f32>;
@group(0) @binding(3) var<storage, read_write> ADVRET: array<f32>;
@group(0) @binding(4) var<storage, read_write> ADVSUM: array<f32>;
@compute @workgroup_size(64) fn gae(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= tp.count) { return; }
  let e = i32(gid.x); let N = i32(tp.count); let T = i32(tp.T);
  var g = 0.0; var sum = 0.0; var sq = 0.0;
  for (var t = T - 1; t >= 0; t--) {
    let k = t * N + e;
    let v = LOGPVAL[k * 2 + 1];
    let flag = REW[k * E_REW_STRIDE + 1];
    var next = LOGPVAL[((t + 1) * N + e) * 2 + 1];
    if (flag == 1.0) { next = 0.0; } else if (flag == 2.0) { next = REW[k * E_REW_STRIDE + 2]; }
    let delta = REW[k * E_REW_STRIDE] + tp.gamma * next - v;
    g = delta + select(tp.gamma * tp.lambda * g, 0.0, flag > 0.5);
    ADVRET[k * 2] = g; ADVRET[k * 2 + 1] = g + v;
    sum += g; sq += g * g;
  }
  ADVSUM[e * 2] = sum; ADVSUM[e * 2 + 1] = sq;
}
`;
