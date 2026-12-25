// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Live WebGPU runtime compute shaders for Waterworld's 65-segment, 104-DOF, 803-muscle human body:
//   1. musculoReset:  initializes body state S on the GPU for any newly spawned/teleported actor
//   2. musculoAct:    packs exact pelvis-frame observations (ground-height relative), runs the symmetric
//                     256x256 specialist motor policy from the packed W_ALL GPU buffer, filters actions,
//                     and writes target joint angles + stiffness + floor/gravity/push into C
//   3. musculoExport: converts all 65 live segment world rotation matrices in X to unit quaternions for
//                     zero-copy GPU->GPU skinning in js/wgsl/crew-solve.js (@binding(7)), and writes a
//                     compact 24-float telemetry record for non-blocking camera & navigation sync.
// All passes stay strictly <= 6 storage buffers (TBDR <= 8 limit) and share exact parity with js/wgsl/human-gym.js.
import { HUMAN_NUM_TASKS } from '../human-policy.js';
import { humanBodyGpuLayout } from './human-body-physics.js';
import { humanMorphedBodyLayout, MB_H } from '../human-body-morph.js';
import { solveHumanRisePoses } from '../human-rise-poses.js';
import { buildHumanActionPoses } from '../human-action-poses.js';

export const MUSC_CMD_STRIDE = 56;
export const MUSC_SEG_COUNT = 65;
export const MUSC_POSE_STRIDE = 1 + MUSC_SEG_COUNT; // 66 vec4f per actor: [pelvisPos.xyz, standY], then 65 segment world quats
export const MUSC_TEL_STRIDE = 24;

export const MUSC_CMD = Object.freeze({
  ACTIVE: 0, TICKS: 1, TASK: 2, POLICY_SLOT: 3,
  SPEED: 4, GOAL_X: 5, GOAL_Z: 6, HAS_GOAL: 7,
  FLOOR_D: 8, SX: 9, SZ: 10, MU: 11,
  GRAV_X: 12, GRAV_Y: 13, GRAV_Z: 14,
  EXTF_X: 15, EXTF_Y: 16, EXTF_Z: 17,
  PASSIVE: 18, RESET_FLAG: 19,
  RESET_X: 20, RESET_Y: 21, RESET_Z: 22, RESET_YAW: 23,
  RESET_MODE: 24,
  HANDFL_X: 25, HANDFL_Y: 26, HANDFL_Z: 27,
  HANDFR_X: 28, HANDFR_Y: 29, HANDFR_Z: 30,
  RAIL_MODE: 31, RAIL_X: 32, RAIL_Y: 33, RAIL_Z: 34, RAIL_NX: 35, RAIL_NZ: 36,
  POSE_A: 37, POSE_B: 38, POSE_T: 39,
  GOAL_RAW_X: 40, TIME_VAL: 41,
  // Live exteroceptive & interoceptive sensory stimuli (sight, hearing, vibration, temperature, pain):
  GAZE_X: 42, GAZE_Y: 43, GAZE_Z: 44, GAZE_HAS: 45, VIS_HAZARD: 46,
  SOUND_X: 47, SOUND_Y: 48, SOUND_Z: 49, SOUND_LEVEL: 50,
  DECK_VIB: 51, TEMP_SKIN: 52, PAIN_LEVEL: 53, PAIN_SIDE: 54,
});

const muscIArr = (a) => `array<i32, ${a.length}>(${Array.from(a).join(', ')})`;
const muscFArr = (a) => `array<f32, ${a.length}>(${Array.from(a, (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v))).join(', ')})`;

/** Packs all emote/work/sword reference poses into flat f32 tables shared by GPU storage and WGSL. */
export function packHumanActionPoseTable(model) {
  const L = humanBodyGpuLayout(model);
  const actionPack = buildHumanActionPoses(model);
  const allActPoses = [...actionPack.emotes, ...actionPack.work, ...actionPack.sword];
  const actQFlat = new Float32Array(allActPoses.length * L.NJ);
  const actUpFlat = new Float32Array(allActPoses.length * 3);
  allActPoses.forEach((p, pi) => { actQFlat.set(p.q, pi * L.NJ); actUpFlat.set(p.up, pi * 3); });
  return { actQFlat, actUpFlat, count: allActPoses.length };
}

// WebKit/iOS Safari caps WGSL `const` arrays at 2047 elements. If a standalone caller omits
// `slotMeta.actQOffset` (instead of uploading `actQFlat` into `W_ALL`), pack into vec4f chunks
// of <= 512 elements each so shader compilation never exceeds WebKit's limit.
function emitActQAccessorWgsl(actQFlat, actQOffset) {
  if (Number.isInteger(actQOffset) && actQOffset >= 0) {
    return `const ACT_Q_OFF: i32 = ${actQOffset};\nfn actQ(idx: i32) -> f32 { return W_ALL[ACT_Q_OFF + idx]; }`;
  }
  const chunkVec4s = 512;
  const chunkFloats = chunkVec4s * 4;
  const fmt = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
  const decls = [];
  const branches = [];
  for (let base = 0, c = 0; base < actQFlat.length; base += chunkFloats, c++) {
    const end = Math.min(actQFlat.length, base + chunkFloats);
    const nVec = Math.ceil((end - base) / 4);
    const vecs = [];
    for (let i = 0; i < nVec; i++) {
      const o = base + i * 4;
      const x = o < end ? actQFlat[o] : 0;
      const y = o + 1 < end ? actQFlat[o + 1] : 0;
      const z = o + 2 < end ? actQFlat[o + 2] : 0;
      const w = o + 3 < end ? actQFlat[o + 3] : 0;
      vecs.push(`vec4f(${fmt(x)}, ${fmt(y)}, ${fmt(z)}, ${fmt(w)})`);
    }
    decls.push(`const ACT_Q_${c} = array<vec4f, ${nVec}>(${vecs.join(', ')});`);
    const cond = c === 0 ? `if (chunk == 0)` : (end >= actQFlat.length ? `else` : `else if (chunk == ${c})`);
    branches.push(`  ${cond} { v = ACT_Q_${c}[vi]; }`);
  }
  return `${decls.join('\n')}\nfn actQ(idx: i32) -> f32 {\n  let chunk = idx / ${chunkFloats};\n  let rem = idx - chunk * ${chunkFloats};\n  let vi = rem >> 2;\n  let lane = rem & 3;\n  var v = vec4f(0.0);\n${branches.join('\n')}\n  return select(select(v.x, v.y, lane == 1), select(v.z, v.w, lane == 3), lane >= 2);\n}`;
}

export function humanMusculoRuntimeWgsl(model, spec, muscleSpec = null, slotMeta = null) {
  const poseSpec = spec.directMuscle ? null : spec;
  const mSpec = muscleSpec || (spec.directMuscle ? spec : null);
  const actPose = poseSpec ? poseSpec.ACT : spec.ACT;
  const actMuscle = mSpec ? mSpec.ACT : spec.ACT;
  const actMax = Math.max(actPose, actMuscle);
  const pB3Pose = poseSpec ? poseSpec.P_B3 : spec.P_B3;
  const pB3Muscle = mSpec ? mSpec.P_B3 : spec.P_B3;
  const slotOffsets = slotMeta?.slotOffsets?.length ? slotMeta.slotOffsets : [0];
  const slotDirectMuscle = slotMeta?.slotDirectMuscle?.length ? slotMeta.slotDirectMuscle : [spec.directMuscle ? 1 : 0];
  const useSlotTable = Boolean(slotMeta?.slotOffsets?.length && slotMeta?.slotDirectMuscle?.length);
  const L = humanBodyGpuLayout(model);
  const B = humanMorphedBodyLayout(model);
  const J = (n) => { const j = model.jointIndex(n); if (j == null) throw new Error(`no joint ${n}`); return j; };
  const segBodyIdx = (n) => model.segBody[model.json.segments.findIndex((s) => s.name === n)];
  if (model.json.segments.length !== MUSC_SEG_COUNT) {
    throw new Error(`Expected ${MUSC_SEG_COUNT} musculoskeletal segments, got ${model.json.segments.length}`);
  }
  const segBodies = Array.from({ length: MUSC_SEG_COUNT }, (_, si) => model.segBody[si]);
  const segGlbToPhys = Array.from({ length: MUSC_SEG_COUNT }, (_, si) => {
    const q = model.json.segments[si]?.glbToPhys;
    return q && q.length === 4 ? `vec4f(${q.map((v) => Number(v).toFixed(6)).join(', ')})` : 'vec4f(0.0, 0.0, 0.0, 1.0)';
  });
  const quadPose = new Float32Array(L.NJ);
  for (const sd of ['l', 'r']) {
    for (const [a, b, c] of [['thigh', 'flex', 1.31], ['calf', 'flex', 1.67], ['foot', 'dorsiflex', -0.6], ['upperarm', 'abduct', 0], ['upperarm', 'forward', 1.20], ['lowerarm', 'flex', 0.05], ['radius', 'pronate', -0.41], ['hand', 'flex', -1.5]]) {
      quadPose[J(`${a}_${sd}.${b}`)] = c;
    }
  }
  const rise = solveHumanRisePoses(model);
  const riseUpFlat = [];
  for (let s = 1; s <= 4; s++) riseUpFlat.push(...rise.stages[s].up);
  const { actQFlat, actUpFlat } = packHumanActionPoseTable(model);
  const actQOffset = Number.isInteger(slotMeta?.actQOffset) && slotMeta.actQOffset >= 0 ? slotMeta.actQOffset : -1;
  const upperMask = Float32Array.from(model.joints, (j, idx) => (model.data[L.M_TEACH + idx * 3] > 0 && !/^(ball|hand)_/.test(j.name) && /^(spine|neck|head|clavicle|upperarm|lowerarm|radius|hand)_/.test(j.name) ? 1 : 0));

  const HEADER = /* wgsl */`
struct MP { count: u32, stepIdx: u32, weightFloats: u32, pad0: u32 };
const CMD_STRIDE: i32 = ${MUSC_CMD_STRIDE};
const POSE_STRIDE: i32 = ${MUSC_POSE_STRIDE};
const TEL_STRIDE: i32 = ${MUSC_TEL_STRIDE};
const SEG_COUNT: i32 = ${MUSC_SEG_COUNT};
const OBS: i32 = ${spec.OBS}; const H1: i32 = ${spec.H1}; const H2: i32 = ${spec.H2}; const ACT: i32 = ${actMax};
const ACT_POSE: i32 = ${actPose}; const ACT_MUSCLE: i32 = ${actMuscle};
const NJ: i32 = ${L.NJ}; const NG: i32 = ${L.NG}; const NB: i32 = ${L.NB};
const ST: i32 = ${L.ST}; const CT: i32 = ${L.CT}; const OU: i32 = ${L.OU}; const XBS: i32 = ${L.XBS};
const S_POS: i32 = ${L.S_POS}; const S_QUAT: i32 = ${L.S_QUAT}; const S_V0: i32 = ${L.S_V0}; const S_TIME: i32 = ${L.S_TIME}; const S_FRESH: i32 = ${L.S_FRESH};
const S_Q: i32 = ${L.S_Q}; const S_QD: i32 = ${L.S_QD}; const S_ACT: i32 = ${L.S_ACT}; const S_TEXC: i32 = ${L.S_TEXC};
const C_EXC: i32 = ${L.C_EXC}; const C_GRAV: i32 = ${L.C_GRAV}; const C_EXTF: i32 = ${L.C_EXTF}; const C_MU: i32 = ${L.C_MU};
const C_SLOPE: i32 = ${L.C_SLOPE}; const C_MODE: i32 = ${L.C_MODE}; const C_STIFF: i32 = ${L.C_STIFF}; const C_FLOOR_Y: i32 = ${L.C_FLOOR_Y};
const C_HANDFL: i32 = ${L.C_HANDFL}; const C_HANDFR: i32 = ${L.C_HANDFR}; const C_RAIL: i32 = ${L.C_RAIL};
const O_POS: i32 = ${L.O_POS}; const O_R: i32 = ${L.O_R}; const O_V0: i32 = ${L.O_V0}; const O_Q: i32 = ${L.O_Q}; const O_QD: i32 = ${L.O_QD};
const O_F: i32 = ${L.O_F}; const O_FLAGS: i32 = ${L.O_FLAGS}; const O_COM: i32 = ${L.O_COM}; const O_COMV: i32 = ${L.O_COMV}; const O_PW: i32 = ${L.O_PW}; const O_HR: i32 = ${L.O_HR}; const O_HW: i32 = ${L.O_HW}; const O_SLIP: i32 = ${L.O_SLIP};
const B_RW: i32 = ${L.B_RW}; const B_PW: i32 = ${L.B_PW};
const OB_Q: i32 = ${spec.O_Q}; const OB_QD: i32 = ${spec.O_QD}; const OB_F: i32 = ${spec.O_F}; const OB_KEY: i32 = ${spec.O_KEY};
const OB_GOAL: i32 = ${spec.O_GOAL}; const OB_SPEED: i32 = ${spec.O_SPEED}; const OB_TASK: i32 = ${spec.O_TASK};
const OB_POSE: i32 = ${spec.O_POSE}; const OB_POSEUP: i32 = ${spec.O_POSEUP}; const OB_TIME: i32 = ${spec.O_TIME}; const OB_SENSE: i32 = ${spec.O_SENSE}; const SENSE_DIM: i32 = ${spec.SENSE_DIM};
const OB_MORPH: i32 = ${spec.O_MORPH ?? (spec.O_SENSE + spec.SENSE_DIM)}; const MORPH_DIM: i32 = ${spec.MORPH_DIM ?? 0};
const MB_HEAD: i32 = ${B.MB_HEAD}; const MB_OBS: i32 = ${B.MB_OBS}; const MBS: i32 = ${B.MBS};
const MB_H_WEIGHT: i32 = ${MB_H.WEIGHT}; const MB_H_STAND_Y: i32 = ${MB_H.STAND_Y}; const MB_H_STATURE: i32 = ${MB_H.STATURE}; const MB_H_ARM_ABD: i32 = ${MB_H.ARM_ABD_DELTA};
const J_ABD_L: i32 = ${J('upperarm_l.abduct')}; const J_ABD_R: i32 = ${J('upperarm_r.abduct')};
const P_MEAN: i32 = ${spec.P_MEAN}; const P_INVSTD: i32 = ${spec.P_INVSTD};
const P_W1: i32 = ${spec.P_W1}; const P_B1: i32 = ${spec.P_B1}; const P_W2: i32 = ${spec.P_W2}; const P_B2: i32 = ${spec.P_B2};
const P_W3: i32 = ${spec.P_W3}; const P_B3_POSE: i32 = ${pB3Pose}; const P_B3_MUSCLE: i32 = ${pB3Muscle};
const NUM_SLOTS: i32 = ${slotOffsets.length};
const SLOT_OFF = ${muscIArr(slotOffsets)};
const SLOT_MUSCLE = ${muscIArr(slotDirectMuscle)};
const NTASK: i32 = ${HUMAN_NUM_TASKS};
const T_CRAWL: i32 = 1; const T_RISE: i32 = 2; const T_STANDUP: i32 = 3; const T_ONEFOOT: i32 = 4;
const WEIGHT: f32 = ${model.weight}; const STAND_Y: f32 = ${model.standPelvisY}; const QUAD_PITCH: f32 = 1.72;
const B_FOOT_L: i32 = ${segBodyIdx('foot_l')}; const B_FOOT_R: i32 = ${segBodyIdx('foot_r')};
const B_HAND_L: i32 = ${segBodyIdx('hand_l')}; const B_HAND_R: i32 = ${segBodyIdx('hand_r')};
const B_HEAD: i32 = ${segBodyIdx('head')};
const B_KNEE_L: i32 = ${segBodyIdx('calf_l')}; const B_KNEE_R: i32 = ${segBodyIdx('calf_r')};
const B_BALL_L: i32 = ${segBodyIdx('ball_l')}; const B_BALL_R: i32 = ${segBodyIdx('ball_r')};
const RISE_KNEES_UP: f32 = ${rise.thresholds.kneesClearedMinY}; const RISE_BALL_DOWN: f32 = ${rise.thresholds.ballDownMaxY};
const J_THIGH_L: i32 = ${J('thigh_l.flex')}; const J_THIGH_R: i32 = ${J('thigh_r.flex')};
const J_CALF_L: i32 = ${J('calf_l.flex')}; const J_CALF_R: i32 = ${J('calf_r.flex')};
const LIFT_THIGH: f32 = 0.6; const LIFT_CALF: f32 = 1.0;
const OBS_MIDX = ${muscIArr(spec.obsMirror)};
const OBS_MSGN = ${muscFArr(spec.obsSign)};
const ACT_MIDX_P = ${muscIArr((poseSpec || spec).actMirror)};
const ACT_MSGN_P = ${muscFArr((poseSpec || spec).actSign)};
const ACT_MIDX_M = ${muscIArr((mSpec || spec).actMirror)};
const ACT_MSGN_M = ${muscFArr((mSpec || spec).actSign)};
const JOINT_SEEN = ${muscFArr(spec.jointSeen)};
const Q_LO = ${muscFArr(spec.lo)};
const Q_HI = ${muscFArr(spec.hi)};
const Q_REF = ${muscFArr(spec.ref)};
const Q_QUAD = ${muscFArr(quadPose)};
const Q_RISE1 = ${muscFArr(rise.stages[1].q)};
const Q_RISE2 = ${muscFArr(rise.stages[2].q)};
const Q_RISE3 = ${muscFArr(rise.stages[3].q)};
const Q_RISE4 = ${muscFArr(rise.stages[4].q)};
const RISE_UP = ${muscFArr(riseUpFlat)};
const ACT_UP = ${muscFArr(actUpFlat)};
const UPPER_JOINT = ${muscFArr(upperMask)};
`;

  const resetAndAct = /* wgsl */`
${HEADER}
@group(0) @binding(0) var<uniform> mp: MP;
@group(0) @binding(1) var<storage, read> CMD: array<f32>;
@group(0) @binding(2) var<storage, read> W_ALL: array<f32>;
@group(0) @binding(3) var<storage, read> O: array<f32>;
@group(0) @binding(4) var<storage, read_write> S: array<f32>;
@group(0) @binding(5) var<storage, read_write> FA: array<f32>;
@group(0) @binding(6) var<storage, read_write> C: array<f32>;
@group(0) @binding(7) var<storage, read> MB: array<f32>;
${emitActQAccessorWgsl(actQFlat, actQOffset)}

fn riseGoalQ(stage: i32, lead: f32, j: i32) -> f32 {
  if (stage >= 5) { return Q_REF[j]; }
  let jj = select(j, ACT_MIDX_P[j], lead < 0.0);
  let sg = select(1.0, ACT_MSGN_P[j], lead < 0.0);
  if (stage <= 1) { return sg * Q_RISE1[jj]; }
  if (stage == 2) { return sg * Q_RISE2[jj]; }
  if (stage == 3) { return sg * Q_RISE3[jj]; }
  return sg * Q_RISE4[jj];
}
fn riseGoalUp(stage: i32, lead: f32) -> vec3f {
  if (stage >= 5) { return vec3f(0.0, 1.0, 0.0); }
  let k = clamp(stage - 1, 0, 3) * 3;
  return vec3f(select(RISE_UP[k], -RISE_UP[k], lead < 0.0), RISE_UP[k + 1], RISE_UP[k + 2]);
}
fn liftGoal(j: i32, lift: f32) -> f32 {
  if (lift > 0.0) { if (j == J_THIGH_L) { return LIFT_THIGH; } if (j == J_CALF_L) { return LIFT_CALF; } }
  if (lift < 0.0) { if (j == J_THIGH_R) { return LIFT_THIGH; } if (j == J_CALF_R) { return LIFT_CALF; } }
  return Q_REF[j];
}
// Workgroup SRAM (~9.3 KB) for 64-lane parallel policy inference (1 workgroup per live actor).
var<workgroup> wgActCond: u32;
var<workgroup> wgRaw: array<f32, ${spec.OBS}>;
var<workgroup> wgX: array<f32, ${spec.OBS}>;
var<workgroup> wgXM: array<f32, ${spec.OBS}>;
var<workgroup> wgH1a: array<f32, ${spec.H1}>;
var<workgroup> wgH1b: array<f32, ${spec.H1}>;
var<workgroup> wgH2a: array<f32, ${spec.H2}>;
var<workgroup> wgH2b: array<f32, ${spec.H2}>;
var<workgroup> wgM1: array<f32, ${actMax}>;
var<workgroup> wgM2: array<f32, ${actMax}>;

@compute @workgroup_size(64) fn musculoReset(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= mp.count) { return; }
  let e = i32(gid.x);
  let cm = e * CMD_STRIDE;
  let c0 = e * CT;
  if (CMD[cm + ${MUSC_CMD.ACTIVE}] < 0.5 || CMD[cm + ${MUSC_CMD.RESET_FLAG}] < 0.5) { return; }
  let s0 = e * ST;
  for (var k = 0; k < ST; k++) { S[s0 + k] = 0.0; }
  let isQuad = CMD[cm + ${MUSC_CMD.RESET_MODE}] > 0.5;
  let armAbd = MB[e * MBS + MB_HEAD + MB_H_ARM_ABD];
  for (var j = 0; j < NJ; j++) {
    var q0 = select(Q_REF[j], Q_QUAD[j], isQuad);
    if (!isQuad && (j == J_ABD_L || j == J_ABD_R)) { q0 = clamp(q0 + armAbd, Q_LO[j], Q_HI[j]); }
    S[s0 + S_Q + j] = q0;
  }
  for (var g = 0; g < NG; g++) { S[s0 + S_ACT + g] = 0.01; S[s0 + S_TEXC + g] = 0.01; }
  let yaw = CMD[cm + ${MUSC_CMD.RESET_YAW}];
  let pitch = select(0.0, QUAD_PITCH, isQuad);
  let cy = cos(yaw * 0.5); let sy = sin(yaw * 0.5); let cp = cos(pitch * 0.5); let sp = sin(pitch * 0.5);
  let q = normalize(vec4f(cy * sp, sy * cp, -sy * sp, cy * cp));
  S[s0 + S_POS] = CMD[cm + ${MUSC_CMD.RESET_X}];
  S[s0 + S_POS + 1] = CMD[cm + ${MUSC_CMD.RESET_Y}] + 1.0;
  S[s0 + S_POS + 2] = CMD[cm + ${MUSC_CMD.RESET_Z}];
  S[s0 + S_QUAT] = q.x; S[s0 + S_QUAT + 1] = q.y; S[s0 + S_QUAT + 2] = q.z; S[s0 + S_QUAT + 3] = q.w;
  S[s0 + S_FRESH] = 1.0;
  for (var k = 0; k < ACT; k++) { FA[e * ACT + k] = 0.0; }
  C[c0 + C_SLOPE] = CMD[cm + ${MUSC_CMD.SX}];
  C[c0 + C_SLOPE + 1] = CMD[cm + ${MUSC_CMD.SZ}];
  C[c0 + C_FLOOR_Y] = CMD[cm + ${MUSC_CMD.FLOOR_D}];
  C[c0 + C_MU] = CMD[cm + ${MUSC_CMD.MU}];
}

@compute @workgroup_size(64) fn musculoAct(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) lid: u32) {
  if (wid.x >= mp.count) { return; }
  let e = i32(wid.x);
  let lane = i32(lid);
  let cm = e * CMD_STRIDE;
  let c0 = e * CT;
  if (lane == 0) {
    let skip = CMD[cm + ${MUSC_CMD.ACTIVE}] < 0.5 || i32(mp.stepIdx) >= i32(CMD[cm + ${MUSC_CMD.TICKS}] + 0.5);
    if (skip) {
      C[c0 + C_MU] = -1.0;
      wgActCond = 0u;
    } else {
      let floorD = CMD[cm + ${MUSC_CMD.FLOOR_D}];
      let sx = CMD[cm + ${MUSC_CMD.SX}];
      let sz = CMD[cm + ${MUSC_CMD.SZ}];
      C[c0 + C_GRAV] = CMD[cm + ${MUSC_CMD.GRAV_X}];
      C[c0 + C_GRAV + 1] = CMD[cm + ${MUSC_CMD.GRAV_Y}];
      C[c0 + C_GRAV + 2] = CMD[cm + ${MUSC_CMD.GRAV_Z}];
      C[c0 + C_EXTF] = CMD[cm + ${MUSC_CMD.EXTF_X}];
      C[c0 + C_EXTF + 1] = CMD[cm + ${MUSC_CMD.EXTF_Y}];
      C[c0 + C_EXTF + 2] = CMD[cm + ${MUSC_CMD.EXTF_Z}];
      C[c0 + C_MU] = max(0.05, CMD[cm + ${MUSC_CMD.MU}]);
      C[c0 + C_SLOPE] = sx;
      C[c0 + C_SLOPE + 1] = sz;
      C[c0 + C_FLOOR_Y] = floorD;
      C[c0 + C_HANDFL] = CMD[cm + ${MUSC_CMD.HANDFL_X}];
      C[c0 + C_HANDFL + 1] = CMD[cm + ${MUSC_CMD.HANDFL_Y}];
      C[c0 + C_HANDFL + 2] = CMD[cm + ${MUSC_CMD.HANDFL_Z}];
      C[c0 + C_HANDFR] = CMD[cm + ${MUSC_CMD.HANDFR_X}];
      C[c0 + C_HANDFR + 1] = CMD[cm + ${MUSC_CMD.HANDFR_Y}];
      C[c0 + C_HANDFR + 2] = CMD[cm + ${MUSC_CMD.HANDFR_Z}];
      C[c0 + C_RAIL] = CMD[cm + ${MUSC_CMD.RAIL_MODE}];
      C[c0 + C_RAIL + 1] = CMD[cm + ${MUSC_CMD.RAIL_X}];
      C[c0 + C_RAIL + 2] = CMD[cm + ${MUSC_CMD.RAIL_Y}];
      C[c0 + C_RAIL + 3] = CMD[cm + ${MUSC_CMD.RAIL_Z}];
      C[c0 + C_RAIL + 4] = CMD[cm + ${MUSC_CMD.RAIL_NX}];
      C[c0 + C_RAIL + 5] = CMD[cm + ${MUSC_CMD.RAIL_NZ}];
      wgActCond = select(2u, 1u, CMD[cm + ${MUSC_CMD.PASSIVE}] > 0.5);
    }
  }
  let cond = workgroupUniformLoad(&wgActCond);
  if (cond == 0u) { return; }
  if (cond == 1u) {
    if (lane == 0) { C[c0 + C_MODE] = 0.0; }
    for (var g = lane; g < NG; g += 64) { C[c0 + C_EXC + g] = 0.0; }
    return;
  }

  let o = e * OU;
  let eMB = e * MBS;
  let actorW = max(MB[eMB + MB_HEAD + MB_H_WEIGHT], 10.0);
  let actorSt = max(MB[eMB + MB_HEAD + MB_H_STATURE], 0.35);
  let invSt = 1.0 / actorSt;
  let armAbd = MB[eMB + MB_HEAD + MB_H_ARM_ABD];
  let task = i32(CMD[cm + ${MUSC_CMD.TASK}] + 0.5);
  for (var k = lane; k < OBS; k += 64) { wgRaw[k] = 0.0; }
  workgroupBarrier();

  if (lane == 0) {
    let floorD = CMD[cm + ${MUSC_CMD.FLOOR_D}];
    let sx = CMD[cm + ${MUSC_CMD.SX}];
    let sz = CMD[cm + ${MUSC_CMD.SZ}];
    let pos = vec3f(O[o + O_POS], O[o + O_POS + 1], O[o + O_POS + 2]);
    let groundAt = floorD + sx * pos.x + sz * pos.z;
    wgRaw[0] = clamp((pos.y - groundAt) * invSt - 0.5, -1.0, 1.0);
    // Real human vestibular inner ear: sense gravito-inertial vertical normalize(-g) in the pelvis frame.
    // Bit-for-bit identical to (O_R+3, O_R+4, O_R+5) on flat land (g = [0, -9.80665, 0]), and enables genuine
    // sea-legs counter-leaning on rolling ship decks instead of standing perpendicular to tilted planks!
    let gVec = vec3f(CMD[cm + ${MUSC_CMD.GRAV_X}], CMD[cm + ${MUSC_CMD.GRAV_Y}], CMD[cm + ${MUSC_CMD.GRAV_Z}]);
    let gLen = length(gVec);
    let gUp = select(vec3f(0.0, 1.0, 0.0), -gVec / gLen, gLen > 1e-3);
    wgRaw[1] = O[o + O_R] * gUp.x + O[o + O_R + 3] * gUp.y + O[o + O_R + 6] * gUp.z;
    wgRaw[2] = O[o + O_R + 1] * gUp.x + O[o + O_R + 4] * gUp.y + O[o + O_R + 7] * gUp.z;
    wgRaw[3] = O[o + O_R + 2] * gUp.x + O[o + O_R + 5] * gUp.y + O[o + O_R + 8] * gUp.z;
    for (var k = 0; k < 3; k++) {
      wgRaw[4 + k] = clamp(O[o + O_V0 + 3 + k] / 3.0, -2.5, 2.5);
      wgRaw[7 + k] = clamp(O[o + O_V0 + k] / 4.0, -2.5, 2.5);
    }
    for (var k = 0; k < 6; k++) { wgRaw[OB_F + k] = clamp(O[o + O_F + k] / actorW, 0.0, 2.5); }
    let r0 = vec3f(O[o + O_R], O[o + O_R + 3], O[o + O_R + 6]);
    let r1 = vec3f(O[o + O_R + 1], O[o + O_R + 4], O[o + O_R + 7]);
    let r2 = vec3f(O[o + O_R + 2], O[o + O_R + 5], O[o + O_R + 8]);
    let keys = array<i32, 5>(B_FOOT_L, B_FOOT_R, B_HAND_L, B_HAND_R, B_HEAD);
    for (var k = 0; k < 5; k++) {
      let kb = o + O_PW + keys[k] * 3;
      let d = (vec3f(O[kb], O[kb + 1], O[kb + 2]) - pos) * invSt;
      wgRaw[OB_KEY + k * 3] = clamp(dot(r0, d), -1.5, 1.5);
      wgRaw[OB_KEY + k * 3 + 1] = clamp(dot(r1, d), -1.5, 1.5);
      wgRaw[OB_KEY + k * 3 + 2] = clamp(dot(r2, d), -1.5, 1.5);
    }
    if (CMD[cm + ${MUSC_CMD.HAS_GOAL}] > 0.5) {
      let g = vec3f(CMD[cm + ${MUSC_CMD.GOAL_X}] - pos.x, 0.0, CMD[cm + ${MUSC_CMD.GOAL_Z}] - pos.z);
      let d = length(g);
      if (d > 1e-4) {
        let sc = min(1.0, d) / d;
        wgRaw[OB_GOAL] = dot(r0, g) * sc;
        wgRaw[OB_GOAL + 1] = dot(r1, g) * sc;
        wgRaw[OB_GOAL + 2] = dot(r2, g) * sc;
      }
    }
    if (task == T_STANDUP) {
      wgRaw[OB_POSEUP + 1] = 1.0;
    } else if (task == T_CRAWL) {
      wgRaw[OB_POSEUP + 1] = cos(QUAD_PITCH); wgRaw[OB_POSEUP + 2] = -sin(QUAD_PITCH);
    } else if (task == T_RISE) {
      let gup = riseGoalUp(i32(CMD[cm + ${MUSC_CMD.GOAL_Z}] + 0.5), CMD[cm + ${MUSC_CMD.GOAL_X}]);
      wgRaw[OB_POSEUP] = gup.x; wgRaw[OB_POSEUP + 1] = gup.y; wgRaw[OB_POSEUP + 2] = gup.z;
    } else if (task == T_ONEFOOT) {
      wgRaw[OB_GOAL] = CMD[cm + ${MUSC_CMD.GOAL_X}];
      wgRaw[OB_POSEUP + 1] = 1.0;
      wgRaw[OB_TIME] = 0.5;
    } else if (CMD[cm + ${MUSC_CMD.POSE_A}] >= 0.0) {
      let pa = i32(CMD[cm + ${MUSC_CMD.POSE_A}] + 0.5) * 3;
      let pb = i32(CMD[cm + ${MUSC_CMD.POSE_B}] + 0.5) * 3;
      let pt = clamp(CMD[cm + ${MUSC_CMD.POSE_T}], 0.0, 1.0);
      let gup = normalize(mix(vec3f(ACT_UP[pa], ACT_UP[pa + 1], ACT_UP[pa + 2]), vec3f(ACT_UP[pb], ACT_UP[pb + 1], ACT_UP[pb + 2]), pt));
      wgRaw[OB_POSEUP] = gup.x; wgRaw[OB_POSEUP + 1] = gup.y; wgRaw[OB_POSEUP + 2] = gup.z;
      if (abs(CMD[cm + ${MUSC_CMD.GOAL_RAW_X}]) > 1e-4) { wgRaw[OB_GOAL] = CMD[cm + ${MUSC_CMD.GOAL_RAW_X}]; }
      if (CMD[cm + ${MUSC_CMD.TIME_VAL}] > 0.0) { wgRaw[OB_TIME] = CMD[cm + ${MUSC_CMD.TIME_VAL}]; }
    }
    wgRaw[OB_SPEED] = clamp(CMD[cm + ${MUSC_CMD.SPEED}], 0.0, 8.0);
    for (var k = 0; k < NTASK; k++) { wgRaw[OB_TASK + k] = select(0.0, 1.0, k == task); }
    if (SENSE_DIM > 0) {
      let h0 = vec3f(O[o + O_HR], O[o + O_HR + 3], O[o + O_HR + 6]);
      let h1 = vec3f(O[o + O_HR + 1], O[o + O_HR + 4], O[o + O_HR + 7]);
      let h2 = vec3f(O[o + O_HR + 2], O[o + O_HR + 5], O[o + O_HR + 8]);
      let hp = vec3f(O[o + O_PW + B_HEAD * 3], O[o + O_PW + B_HEAD * 3 + 1], O[o + O_PW + B_HEAD * 3 + 2]);
      // 1. Vestibular inner ear (gravito-inertial vertical & semicircular canals in head frame)
      wgRaw[OB_SENSE + 0] = clamp(dot(h0, gUp), -1.0, 1.0);
      wgRaw[OB_SENSE + 1] = clamp(dot(h1, gUp), -1.0, 1.0);
      wgRaw[OB_SENSE + 2] = clamp(dot(h2, gUp), -1.0, 1.0);
      wgRaw[OB_SENSE + 3] = clamp(O[o + O_HW] / 4.0, -1.0, 1.0);
      wgRaw[OB_SENSE + 4] = clamp(O[o + O_HW + 1] / 4.0, -1.0, 1.0);
      wgRaw[OB_SENSE + 5] = clamp(O[o + O_HW + 2] / 4.0, -1.0, 1.0);
      // 2. Sight / visual gaze direction in head frame (explicit gaze target -> travel goal -> horizon)
      var gDirW = vec3f(O[o + O_R + 2], 0.0, O[o + O_R + 8]);
      let gFL = max(length(gDirW.xz), 1e-4);
      gDirW = vec3f(gDirW.x / gFL, 0.0, gDirW.z / gFL);
      var gDist = 10.0;
      var hasGaze = false;
      if (CMD[cm + ${MUSC_CMD.GAZE_HAS}] > 0.5) {
        let gv = vec3f(CMD[cm + ${MUSC_CMD.GAZE_X}] - hp.x, CMD[cm + ${MUSC_CMD.GAZE_Y}] - hp.y, CMD[cm + ${MUSC_CMD.GAZE_Z}] - hp.z);
        let gd = length(gv);
        if (gd > 1e-4) { gDirW = gv / gd; gDist = gd; hasGaze = true; }
      } else if (CMD[cm + ${MUSC_CMD.HAS_GOAL}] > 0.5) {
        let gv = vec3f(CMD[cm + ${MUSC_CMD.GOAL_X}] - hp.x, 0.0, CMD[cm + ${MUSC_CMD.GOAL_Z}] - hp.z);
        let gd = length(gv);
        if (gd > 1e-4) { gDirW = gv / gd; gDist = gd; hasGaze = true; }
      }
      wgRaw[OB_SENSE + 6] = clamp(dot(h0, gDirW), -1.0, 1.0);
      wgRaw[OB_SENSE + 7] = clamp(dot(h1, gDirW), -1.0, 1.0);
      wgRaw[OB_SENSE + 8] = clamp(dot(h2, gDirW), -1.0, 1.0);
      wgRaw[OB_SENSE + 9] = select(0.0, exp(-gDist / 6.0), hasGaze);
      wgRaw[OB_SENSE + 10] = clamp(CMD[cm + ${MUSC_CMD.VIS_HAZARD}], 0.0, 1.0);
      // 3. Hearing / binaural sound direction in head frame + loudness salience
      let sLvl = clamp(CMD[cm + ${MUSC_CMD.SOUND_LEVEL}], 0.0, 1.0);
      if (sLvl > 1e-4) {
        let sv = vec3f(CMD[cm + ${MUSC_CMD.SOUND_X}] - hp.x, CMD[cm + ${MUSC_CMD.SOUND_Y}] - hp.y, CMD[cm + ${MUSC_CMD.SOUND_Z}] - hp.z);
        let sd = max(length(sv), 1e-4);
        let su = sv / sd;
        wgRaw[OB_SENSE + 11] = clamp(dot(h0, su), -1.0, 1.0);
        wgRaw[OB_SENSE + 12] = clamp(dot(h1, su), -1.0, 1.0);
        wgRaw[OB_SENSE + 13] = clamp(dot(h2, su), -1.0, 1.0);
        wgRaw[OB_SENSE + 14] = sLvl;
      }
      // 4. Cutaneous touch, bilateral palm contact, underfoot slip velocity, and deck/hull vibration
      let othW = O[o + O_F + 5] / actorW;
      let backW = O[o + O_F + 4] / actorW;
      wgRaw[OB_SENSE + 15] = clamp(othW, 0.0, 1.0);
      wgRaw[OB_SENSE + 16] = clamp(O[o + O_F + 2] / (0.5 * actorW), 0.0, 1.0);
      wgRaw[OB_SENSE + 17] = clamp(O[o + O_F + 3] / (0.5 * actorW), 0.0, 1.0);
      wgRaw[OB_SENSE + 18] = O[o + O_SLIP];
      wgRaw[OB_SENSE + 19] = O[o + O_SLIP + 1];
      wgRaw[OB_SENSE + 20] = clamp(CMD[cm + ${MUSC_CMD.DECK_VIB}], 0.0, 1.0);
      // 5. Thermoreception & nociception (skin temperature, acute impact/injury pain + lateral locus)
      wgRaw[OB_SENSE + 21] = clamp(CMD[cm + ${MUSC_CMD.TEMP_SKIN}], -1.0, 1.0);
      let impactPain = clamp((othW - 0.35) / 0.85, 0.0, 1.0) + clamp((backW - 0.08) / 0.25, 0.0, 1.0);
      wgRaw[OB_SENSE + 22] = clamp(max(impactPain, CMD[cm + ${MUSC_CMD.PAIN_LEVEL}]), 0.0, 1.0);
      wgRaw[OB_SENSE + 23] = clamp(CMD[cm + ${MUSC_CMD.PAIN_SIDE}], -1.0, 1.0);
    }
    if (MORPH_DIM > 0) {
      for (var k = 0; k < MORPH_DIM; k++) { wgRaw[OB_MORPH + k] = MB[eMB + MB_OBS + k]; }
    }
  }
  for (var j = lane; j < NJ; j += 64) {
    let qj = O[o + O_Q + j];
    wgRaw[OB_Q + j] = JOINT_SEEN[j] * clamp(qj, -3.0, 3.0);
    wgRaw[OB_QD + j] = JOINT_SEEN[j] * clamp(O[o + O_QD + j] / 12.0, -2.5, 2.5);
    if (task == T_STANDUP) {
      wgRaw[OB_POSE + j] = JOINT_SEEN[j] * clamp(Q_REF[j] - qj, -3.0, 3.0);
    } else if (task == T_CRAWL) {
      wgRaw[OB_POSE + j] = JOINT_SEEN[j] * clamp(Q_QUAD[j] - qj, -3.0, 3.0);
    } else if (task == T_RISE) {
      wgRaw[OB_POSE + j] = JOINT_SEEN[j] * clamp(riseGoalQ(i32(CMD[cm + ${MUSC_CMD.GOAL_Z}] + 0.5), CMD[cm + ${MUSC_CMD.GOAL_X}], j) - qj, -3.0, 3.0);
    } else if (task == T_ONEFOOT) {
      wgRaw[OB_POSE + j] = JOINT_SEEN[j] * clamp(liftGoal(j, CMD[cm + ${MUSC_CMD.GOAL_X}]) - qj, -3.0, 3.0);
    } else if (CMD[cm + ${MUSC_CMD.POSE_A}] >= 0.0) {
      let pa = i32(CMD[cm + ${MUSC_CMD.POSE_A}] + 0.5);
      let pb = i32(CMD[cm + ${MUSC_CMD.POSE_B}] + 0.5);
      let pt = clamp(CMD[cm + ${MUSC_CMD.POSE_T}], 0.0, 1.0);
      let aq = mix(actQ(pa * NJ + j), actQ(pb * NJ + j), pt);
      wgRaw[OB_POSE + j] = JOINT_SEEN[j] * clamp(aq - qj, -3.0, 3.0);
    }
  }
  workgroupBarrier();

  let slot = clamp(i32(CMD[cm + ${MUSC_CMD.POLICY_SLOT}] + 0.5), 0, NUM_SLOTS - 1);
  let wBase = ${useSlotTable ? 'SLOT_OFF[slot]' : `i32(CMD[cm + ${MUSC_CMD.POLICY_SLOT}] + 0.5) * i32(mp.weightFloats)`};
  let isMusc = ${useSlotTable ? 'SLOT_MUSCLE[slot] > 0' : (spec.directMuscle ? 'true' : 'false')};
  let actN = select(ACT_POSE, ACT_MUSCLE, isMusc);
  let pB3 = select(P_B3_POSE, P_B3_MUSCLE, isMusc);
  for (var i = lane; i < OBS; i += 64) {
    let v = (wgRaw[i] - W_ALL[wBase + P_MEAN + i]) * W_ALL[wBase + P_INVSTD + i];
    wgX[i] = select(0.0, clamp(v, -5.0, 5.0), abs(v) < 1e30);
  }
  workgroupBarrier();
  for (var i = lane; i < OBS; i += 64) { wgXM[i] = wgX[OBS_MIDX[i]] * OBS_MSGN[i]; }
  workgroupBarrier();

  // Dual-pass MLP (original + mirrored evaluated simultaneously per weight load = 64x parallel & 2x less BW!).
  for (var j = lane; j < H1; j += 64) {
    let b = W_ALL[wBase + P_B1 + j];
    var sa = b; var sb = b;
    let row = wBase + P_W1 + j * OBS;
    for (var i = 0; i < OBS; i++) { let w = W_ALL[row + i]; sa += w * wgX[i]; sb += w * wgXM[i]; }
    wgH1a[j] = tanh(sa); wgH1b[j] = tanh(sb);
  }
  workgroupBarrier();
  for (var j = lane; j < H2; j += 64) {
    let b = W_ALL[wBase + P_B2 + j];
    var sa = b; var sb = b;
    let row = wBase + P_W2 + j * H1;
    for (var i = 0; i < H1; i++) { let w = W_ALL[row + i]; sa += w * wgH1a[i]; sb += w * wgH1b[i]; }
    wgH2a[j] = tanh(sa); wgH2b[j] = tanh(sb);
  }
  workgroupBarrier();
  for (var k = lane; k < actN; k += 64) {
    let b = W_ALL[wBase + pB3 + k];
    var sa = b; var sb = b;
    let row = wBase + P_W3 + k * H2;
    for (var j = 0; j < H2; j++) { let w = W_ALL[row + j]; sa += w * wgH2a[j]; sb += w * wgH2b[j]; }
    wgM1[k] = tanh(sa); wgM2[k] = tanh(sb);
  }
  workgroupBarrier();

  let fresh = mp.stepIdx == 0u && CMD[cm + ${MUSC_CMD.RESET_FLAG}] > 0.5;
  let actionPoseTask = (task == 5 || task == 6) && CMD[cm + ${MUSC_CMD.POSE_A}] >= 0.0;
  let paIdx = i32(max(0.0, CMD[cm + ${MUSC_CMD.POSE_A}] + 0.5));
  let pbIdx = i32(max(0.0, CMD[cm + ${MUSC_CMD.POSE_B}] + 0.5));
  let ptMix = clamp(CMD[cm + ${MUSC_CMD.POSE_T}], 0.0, 1.0);
  if (isMusc) {
    for (var k = lane; k < ACT_MUSCLE; k += 64) {
      let mean = 0.5 * (wgM1[k] + ACT_MSGN_M[k] * wgM2[ACT_MIDX_M[k]]);
      let ac = clamp(mean, -1.15, 1.15);
      FA[e * ACT + k] = ac;
      let u = clamp(0.5 * (ac + 1.0), 0.0, 1.0);
      C[c0 + C_EXC + k] = clamp(0.01 + 0.99 * u * u, 0.01, 1.0);
    }
    if (lane == 0) { C[c0 + C_MODE] = 0.0; }
  } else {
    for (var k = lane; k < ACT_POSE; k += 64) {
      let mean = 0.5 * (wgM1[k] + ACT_MSGN_P[k] * wgM2[ACT_MIDX_P[k]]);
      let ac = clamp(mean, -1.15, 1.15);
      let fa = 0.65 * ac + 0.35 * select(FA[e * ACT + k], 0.0, fresh);
      FA[e * ACT + k] = fa;
      if (k < NJ) {
        let f = clamp(fa, -1.0, 1.0);
        var centre = Q_REF[k];
        if (k == J_ABD_L || k == J_ABD_R) { centre = clamp(centre + armAbd, Q_LO[k], Q_HI[k]); }
        if (actionPoseTask && UPPER_JOINT[k] > 0.5) {
          centre = clamp(mix(actQ(paIdx * NJ + k), actQ(pbIdx * NJ + k), ptMix), Q_LO[k], Q_HI[k]);
        }
        C[c0 + C_EXC + k] = centre + select(f * (centre - Q_LO[k]), f * (Q_HI[k] - centre), f >= 0.0);
      } else {
        C[c0 + C_STIFF] = clamp(1.0 + 0.75 * fa, 0.25, 1.75);
      }
    }
    if (lane == 0) { C[c0 + C_MODE] = 1.0; }
  }
}
`;

  const exportPass = /* wgsl */`
${HEADER}
const SEG_BODIES = ${muscIArr(segBodies)};
const SEG_GLB_TO_PHYS = array<vec4f, ${MUSC_SEG_COUNT}>(${segGlbToPhys.join(', ')});
@group(0) @binding(0) var<uniform> mp: MP;
@group(0) @binding(1) var<storage, read> CMD: array<f32>;
@group(0) @binding(2) var<storage, read> O: array<f32>;
@group(0) @binding(3) var<storage, read> X: array<f32>;
@group(0) @binding(4) var<storage, read_write> POSES: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> TEL: array<f32>;
@group(0) @binding(6) var<storage, read> MB: array<f32>;

fn qmul4(a: vec4f, b: vec4f) -> vec4f {
  return vec4f(
    a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
  );
}

fn rowMat3ToQuat(off: i32) -> vec4f {
  let r0 = X[off];     let r1 = X[off + 1]; let r2 = X[off + 2];
  let r3 = X[off + 3]; let r4 = X[off + 4]; let r5 = X[off + 5];
  let r6 = X[off + 6]; let r7 = X[off + 7]; let r8 = X[off + 8];
  let tr = r0 + r4 + r8;
  var q: vec4f;
  if (tr > 0.0) {
    let s = sqrt(tr + 1.0) * 2.0;
    q = vec4f((r7 - r5) / s, (r2 - r6) / s, (r3 - r1) / s, 0.25 * s);
  } else if (r0 > r4 && r0 > r8) {
    let s = sqrt(max(1e-12, 1.0 + r0 - r4 - r8)) * 2.0;
    q = vec4f(0.25 * s, (r1 + r3) / s, (r2 + r6) / s, (r7 - r5) / s);
  } else if (r4 > r8) {
    let s = sqrt(max(1e-12, 1.0 + r4 - r0 - r8)) * 2.0;
    q = vec4f((r1 + r3) / s, 0.25 * s, (r5 + r7) / s, (r2 - r6) / s);
  } else {
    let s = sqrt(max(1e-12, 1.0 + r8 - r0 - r4)) * 2.0;
    q = vec4f((r2 + r6) / s, (r5 + r7) / s, 0.25 * s, (r3 - r1) / s);
  }
  return q / max(length(q), 1e-12);
}

@compute @workgroup_size(64) fn musculoExport(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= mp.count) { return; }
  let e = i32(gid.x);
  let cm = e * CMD_STRIDE;
  if (CMD[cm + ${MUSC_CMD.ACTIVE}] < 0.5) { return; }
  let o = e * OU;
  let eB = e * XBS;
  let eMB = e * MBS;
  let actorStandY = max(MB[eMB + MB_HEAD + MB_H_STAND_Y], 0.30);
  let actorSt = max(MB[eMB + MB_HEAD + MB_H_STATURE], 0.35);
  let pBase = e * POSE_STRIDE;
  let pos = vec3f(O[o + O_POS], O[o + O_POS + 1], O[o + O_POS + 2]);
  POSES[pBase] = vec4f(pos, actorStandY);
  for (var si = 0; si < SEG_COUNT; si++) {
    let bi = SEG_BODIES[si];
    POSES[pBase + 1 + si] = qmul4(rowMat3ToQuat(eB + B_RW + bi * 9), SEG_GLB_TO_PHYS[si]);
  }
  let t0 = e * TEL_STRIDE;
  let floorY = CMD[cm + ${MUSC_CMD.FLOOR_D}] + CMD[cm + ${MUSC_CMD.SX}] * pos.x + CMD[cm + ${MUSC_CMD.SZ}] * pos.z;
  let gVec = vec3f(CMD[cm + ${MUSC_CMD.GRAV_X}], CMD[cm + ${MUSC_CMD.GRAV_Y}], CMD[cm + ${MUSC_CMD.GRAV_Z}]);
  let gLen = length(gVec);
  let gUp = select(vec3f(0.0, 1.0, 0.0), -gVec / gLen, gLen > 1e-3);
  let upY = O[o + O_R + 1] * gUp.x + O[o + O_R + 4] * gUp.y + O[o + O_R + 7] * gUp.z;
  let yaw = atan2(O[o + O_R + 2], O[o + O_R + 8]);
  let hp = eB + B_PW + B_HEAD * 3;
  let hr = eB + B_RW + B_HEAD * 9;
  let headUp = vec3f(X[hr + 1], X[hr + 4], X[hr + 7]);
  let headFwd = vec3f(X[hr + 2], X[hr + 5], X[hr + 8]);
  let eye = vec3f(X[hp], X[hp + 1], X[hp + 2]) + (headUp * 0.08 + headFwd * 0.09) * actorSt;
  let footL = O[o + O_FLAGS] > 0.5;
  let footR = O[o + O_FLAGS + 1] > 0.5;
  let palmL = O[o + O_FLAGS + 2] > 0.5;
  let palmR = O[o + O_FLAGS + 3] > 0.5;
  let fallen = (pos.y - floorY) < 0.55 * actorStandY || upY < 0.52;
  let kLY = X[eB + B_PW + B_KNEE_L * 3 + 1] - floorY;
  let kRY = X[eB + B_PW + B_KNEE_R * 3 + 1] - floorY;
  let bLY = X[eB + B_PW + B_BALL_L * 3 + 1] - floorY;
  let bRY = X[eB + B_PW + B_BALL_R * 3 + 1] - floorY;
  let kneesUp = kLY > RISE_KNEES_UP * actorSt && kRY > RISE_KNEES_UP * actorSt;
  let ballsDown = bLY < RISE_BALL_DOWN * actorSt && bRY < RISE_BALL_DOWN * actorSt;
  let flags = select(0u, 1u, footL) | select(0u, 2u, footR) | select(0u, 4u, fallen) | select(0u, 8u, palmL) | select(0u, 16u, palmR) | select(0u, 32u, kneesUp) | select(0u, 64u, ballsDown);

  TEL[t0 + 0] = pos.x; TEL[t0 + 1] = pos.y; TEL[t0 + 2] = pos.z;
  TEL[t0 + 3] = yaw;
  TEL[t0 + 4] = O[o + O_COMV]; TEL[t0 + 5] = O[o + O_COMV + 1]; TEL[t0 + 6] = O[o + O_COMV + 2];
  TEL[t0 + 7] = O[o + O_COM];  TEL[t0 + 8] = O[o + O_COM + 1];  TEL[t0 + 9] = O[o + O_COM + 2];
  TEL[t0 + 10] = eye.x; TEL[t0 + 11] = eye.y; TEL[t0 + 12] = eye.z;
  TEL[t0 + 13] = headUp.x; TEL[t0 + 14] = headUp.y; TEL[t0 + 15] = headUp.z;
  TEL[t0 + 16] = headFwd.x; TEL[t0 + 17] = headFwd.y; TEL[t0 + 18] = headFwd.z;
  TEL[t0 + 19] = upY;
  TEL[t0 + 20] = X[hp + 1];
  TEL[t0 + 21] = O[o + O_F];
  TEL[t0 + 22] = O[o + O_F + 1];
  TEL[t0 + 23] = f32(flags);
}
`;
  return { resetAndAct, exportPass };
}
