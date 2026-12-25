// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// GPU motor-learning gym for the musculoskeletal human body: policy, PPO learner, task scoring, episode restarts,
// observation packing and advantage estimation as compute passes, generated for the body and policy they are given.
// Same design as the 47-DOF gym (js/wgsl/biped-gym.js, js/wgsl/biped-gym-tasks.js), which stays as its verified
// reference. The policy's output is a target pose and a stiffness; the physics pass's pose teacher makes muscles do it.
import { HUMAN_NUM_TASKS } from '../human-policy.js';
import { humanBodyGpuLayout } from './human-body-physics.js';
import { HUMAN_GENOME_WGSL } from './human-genome.js';
import {
  HUMAN_BIO_STRIDE,
  HUMAN_BIO_PAD_OFF,
  HUMAN_BIO_MAX_CAPS,
  HUMAN_MORPH_OBS_DIM,
  MB_HEAD_FLOATS,
  MB_H,
} from '../human-body-morph.js';
import { solveHumanRisePoses } from '../human-rise-poses.js';
import { buildHumanTripod1HandClips } from '../human-pose-library.js';
import { FLOOR_TO_QUAD_ARRIVALS, TRIPOD_HALF_KNEEL_WAYPOINTS, HALF_KNEEL_ARRIVALS, SHIN128_GETUP_WAYPOINTS, ONEHAND_HK_WAYPOINTS } from '../floor-to-quad-arrivals.js';
import { createHumanState, resetHumanState } from '../human-body-sim.js';
import { createMuscleTeacher, stepHumanControlTeacher } from '../human-muscle-teacher.js';
import { buildHumanActionPoses, EMOTE_POSE_ORDER, WORK_POSE_ORDER, SWORD_POSE_ORDER } from '../human-action-poses.js';

export const HUMAN_GYM_MODES = Object.freeze({
  default: 0, run: 1, brace: 2, emote: 3, carry: 4, haul: 5, tiller: 6, sword: 7, rise_crouch: 8, sprint: 9, floor_kneel: 10, standup_mocap: 11, quad_kneel: 12, kneel_half: 13, quad_half: 14, quad_stand: 15,
});

export const HEP = Object.freeze({
  TASK: 0, LEVEL: 1, STEP: 2, MAXSTEPS: 3, GOALX: 4, GOALZ: 5, SPEED: 6, STARTDIST: 7, HASGOAL: 8,
  POSE0: 26, PUSHT: 9, PUSHNEXT: 10, PUSHF: 11, PUSHMAX: 14, METRIC: 15, METRICN: 16, STOODSTEPS: 17, STOODAT: 18, AIRL: 19, AIRR: 20,
  EPRET: 21, FRESH: 22, EPCOUNT: 23, PROGRESS: 24, STRIDE: 28, STAT_FIELDS: 6, STAT_STRIDE: HUMAN_NUM_TASKS * 6, REW_STRIDE: 3, BEST: 25,
});

const iArr = (a) => `array<i32, ${a.length}>(${Array.from(a).join(', ')})`;
const fArr = (a) => `array<f32, ${a.length}>(${Array.from(a, (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v))).join(', ')})`;

export function humanGymLayout(model, spec) {
  const { OBS, H1, H2, ACT } = spec, RAW = OBS + 2; // +0: fresh flag, +1: actor standArmAbdDelta
  const P_LOGSTD = spec.WEIGHTS, P_VW1 = P_LOGSTD + ACT, P_VB1 = P_VW1 + OBS * H1, P_VW2 = P_VB1 + H1, P_VB2 = P_VW2 + H1 * H2, P_VW3 = P_VB2 + H2, P_VB3 = P_VW3 + H2;
  const P_TOTAL = P_VB3 + 1, TRAIN0 = spec.P_W1, TRAIN = P_TOTAL - TRAIN0;
  const AR = 2 * H1 + 2 * H2 + ACT, R_X = 0, R_A0 = OBS, R_C = R_A0 + 2 * AR, R_GLS = R_C + 2 * H1 + 2 * H2 + 2, R_KL = R_GLS + ACT, R_CLIP = R_KL + 1, ROWS = R_CLIP + 1;
  return { OBS, H1, H2, ACT, NJ: spec.NJ, RAW, P_LOGSTD, P_VW1, P_VB1, P_VW2, P_VB2, P_VW3, P_VB3, P_TOTAL, TRAIN0, TRAIN, AR, R_X, R_A0, R_C, R_GLS, R_KL, R_CLIP, ROWS, OBS_STATE: spec.OBS_STATE };
}

export function humanGymWgsl(model, spec, { kinRefs = null, kinRefWeight = 0, metabScale = 1.0, garmentOutfits = null } = {}) {
  const G = humanGymLayout(model, spec), L = humanBodyGpuLayout(model);
  // Episode record: fixed fields, goal pose, per-task scratch, ground slope, then per-actor BIO[56] + MB_HEAD[8] + MB_OBS[23]
  // (populated by startEpisode -> musculoMorphBody so score & observe stay strictly <= 8 storage buffers!).
  const E_BIO = HEP.STRIDE + spec.NJ + 19;
  const E_MBHEAD = E_BIO + HUMAN_BIO_STRIDE;
  const E_MBOBS = E_MBHEAD + MB_HEAD_FLOATS;
  const E = {
    ...HEP,
    GOALQ: HEP.STRIDE,
    GOALUP: HEP.STRIDE + spec.NJ,
    GOALH: HEP.STRIDE + spec.NJ + 3,
    H0: HEP.STRIDE + spec.NJ + 4,
    UP0: HEP.STRIDE + spec.NJ + 5,
    GOALV: HEP.STRIDE + spec.NJ + 6,
    PREVP: HEP.STRIDE + spec.NJ + 9,
    SLOPEX: HEP.STRIDE + spec.NJ + 17,
    SLOPEZ: HEP.STRIDE + spec.NJ + 18,
    BIO: E_BIO,
    MBHEAD: E_MBHEAD,
    MBOBS: E_MBOBS,
    STRIDE: E_MBOBS + HUMAN_MORPH_OBS_DIM,
  };
  // Measured dressed garment clearance pads from assets/crew/human-body/garment-pads.json (bare + all 13 dressed 1550 rigs).
  const outfitNames = garmentOutfits && Object.keys(garmentOutfits).length ? Object.keys(garmentOutfits).sort() : ['bare'];
  const maleOutfitIdx = [];
  const femaleOutfitIdx = [];
  const outfitPadsFlat = new Float32Array(outfitNames.length * HUMAN_BIO_MAX_CAPS);
  outfitNames.forEach((name, oi) => {
    const pads = garmentOutfits?.[name];
    if (pads) {
      for (let c = 0; c < HUMAN_BIO_MAX_CAPS; c++) outfitPadsFlat[oi * HUMAN_BIO_MAX_CAPS + c] = Math.max(0, Number(pads[c]) || 0);
    }
    if (name === 'bare') {
      // Bare is sampled explicitly via bare-probability gate.
    } else if (name.includes('female')) {
      femaleOutfitIdx.push(oi);
    } else {
      maleOutfitIdx.push(oi);
      // Shipboard female mariners wear authentic 1550 mariner shirts & breeches (`sailor-male`).
      if (name === 'sailor-male') femaleOutfitIdx.push(oi);
    }
  });
  const bareOutfitIdx = Math.max(0, outfitNames.indexOf('bare'));
  if (!maleOutfitIdx.length) maleOutfitIdx.push(bareOutfitIdx);
  if (!femaleOutfitIdx.length) femaleOutfitIdx.push(bareOutfitIdx);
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
  for (const sd of ['l', 'r']) for (const [n, v] of [['thigh', 'flex', 1.45], ['calf', 'flex', 1.60], ['foot', 'dorsiflex', -0.55], ['upperarm', 'abduct', -1.30], ['upperarm', 'forward', 1.50], ['lowerarm', 'flex', 0.08], ['radius', 'pronate', 0.0], ['hand', 'flex', -1.25]].map(([a, b, c]) => [`${a}_${sd}.${b}`, c])) quadPose[J(n)] = v;
  // Optional soft manifold-projection kinematic gait prior & GPU Reference State Initialization (RSI)
  // from the game's existing Walk/Run GLB skeletons (assets/crew/human-body/kinematic-refs.json;
  // 100% GPU-evaluated during training, zero runtime pinning!).
  const KIN_JOINT_NAMES = [
    'thigh_l.flex', 'thigh_l.abduct', 'thigh_l.twist', 'calf_l.flex', 'foot_l.dorsiflex', 'ball_l.extend',
    'thigh_r.flex', 'thigh_r.abduct', 'thigh_r.twist', 'calf_r.flex', 'foot_r.dorsiflex', 'ball_r.extend',
    'upperarm_l.forward', 'upperarm_l.abduct', 'upperarm_l.twist', 'lowerarm_l.flex',
    'upperarm_r.forward', 'upperarm_r.abduct', 'upperarm_r.twist', 'lowerarm_r.flex',
    'spine_01.flex', 'spine_01.bend', 'spine_01.twist',
    'spine_03.flex', 'spine_03.bend', 'spine_03.twist',
  ];
  const KIN_JOINT_W = [
    1.3, 1.0, 1.0, 1.3, 1.2, 0.8,
    1.3, 1.0, 1.0, 1.3, 1.2, 0.8,
    1.2, 1.2, 1.0, 1.1,
    1.2, 1.2, 1.0, 1.1,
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
  // Physically simulated W0 -> W2 push-back trajectory (11 frames: k=[0,3,6,9,12,15,18,22,26,30] + static W2)
  // so MODE_QUAD_KNEEL backward RSI steps back smoothly in 60 ms physically consistent hops with zero floating-hand cliffs!
  const q2kTicks = [0, 3, 6, 9, 12, 15, 18, 22, 26, 30];
  const Q2K_N = q2kTicks.length + 1;
  const q2kQ = new Float32Array(Q2K_N * L.NJ);
  const q2kQd = new Float32Array(Q2K_N * L.NJ);
  const q2kV0 = new Float32Array(Q2K_N * 6);
  const q2kPitch = new Float32Array(Q2K_N);
  {
    const stQ2K = createHumanState(model);
    const tchQ2K = createMuscleTeacher(model);
    const setSym = (arr, nm, v) => {
      for (const sd of ['l', 'r']) {
        const idx = J(nm.replace('*', sd)), jt = model.joints[idx];
        arr[idx] = Math.max(jt.min + 0.02, Math.min(jt.max - 0.02, v));
      }
    };
    const qDip = Float32Array.from(rise.stages[0].q);
    setSym(qDip, 'lowerarm_*.flex', 0.80); setSym(qDip, 'upperarm_*.forward', 1.45);
    setSym(qDip, 'thigh_*.flex', 1.95); setSym(qDip, 'calf_*.flex', 2.33); setSym(qDip, 'foot_*.dorsiflex', 0.30);
    const qPush = Float32Array.from(rise.stages[2].q);
    setSym(qPush, 'lowerarm_*.flex', 0.16); setSym(qPush, 'upperarm_*.forward', 2.09);
    setSym(qPush, 'thigh_*.flex', 2.10); setSym(qPush, 'calf_*.flex', 2.36); setSym(qPush, 'foot_*.dorsiflex', 0.30);
    const jSp1 = J('spine_01.flex');
    qPush[jSp1] = Math.max(model.joints[jSp1].min + 0.02, Math.min(model.joints[jSp1].max - 0.02, 0.28));
    resetHumanState(stQ2K, { q: rise.stages[0].q, pitch: rise.stages[0].pitch });
    let fi = 0;
    for (let k = 0; k <= 30; k++) {
      if (fi < q2kTicks.length && k === q2kTicks[fi]) {
        for (let j = 0; j < L.NJ; j++) { q2kQ[fi * L.NJ + j] = stQ2K.q[j]; q2kQd[fi * L.NJ + j] = stQ2K.qd[j]; }
        for (let c = 0; c < 6; c++) q2kV0[fi * 6 + c] = stQ2K.v0[c];
        q2kPitch[fi] = Math.atan2(-stQ2K.R_w[5], stQ2K.R_w[4]);
        fi++;
      }
      if (k < 30) {
        const tgt = k < 4 ? qDip : (k < 15 ? qPush : rise.stages[2].q);
        stepHumanControlTeacher(tchQ2K, stQ2K, tgt, { stiffness: 1.6 }, { maxIter: 4 });
      }
    }
    const last = Q2K_N - 1;
    for (let j = 0; j < L.NJ; j++) { q2kQ[last * L.NJ + j] = rise.stages[2].q[j]; q2kQd[last * L.NJ + j] = 0; }
    for (let c = 0; c < 6; c++) q2kV0[last * 6 + c] = 0;
    q2kPitch[last] = rise.stages[2].pitch;
  }
  // Physically-verified 15-pose zero-tall-kneel, zero-mid-air-drop 1-hand single-knee climb chain (indices 0..14):
  //   0..3: F0_supine -> F1_side -> F2_prone -> F3_push (grounded floor-to-quad entry)
  //   4..14: exact IK-solved buildHumanTripod1HandClips (P0_W1 -> A1 -> S1 -> S1b -> S2 -> S3 -> S3b -> S4 -> P5_W3 -> A6 -> P6),
  //   where py stays 0.42..0.46 m across P0_W1..S4 (zero 45-cm drop!), flat palms (pronate=0) hold 130-439 N while
  //   left foot plants 177->379->721 N before right hand lifts off, and 11..14 (S4..P6) are 100% solved by W63!
  const q2sFloorPre = [
    { pitch: -1.52, roll: 0.05, q: { 'thigh_*.flex': 0.15, 'calf_*.flex': 0.25, 'upperarm_*.abduct': -1.25, 'upperarm_*.forward': -0.05, 'lowerarm_*.flex': 0.20 } },
    { pitch: 0.15,  roll: 1.50, q: { 'thigh_l.flex': 0.85, 'calf_l.flex': 1.10, 'thigh_r.flex': 0.30, 'calf_r.flex': 0.45, 'upperarm_r.abduct': -0.80, 'upperarm_r.forward': 0.90, 'lowerarm_r.flex': 1.15, 'upperarm_l.abduct': -0.95, 'upperarm_l.forward': 1.10, 'lowerarm_l.flex': 1.10 } },
    { pitch: 1.54,  roll: 0.00, q: { 'thigh_*.twist': 0.12, 'calf_*.flex': 0.15, 'foot_*.dorsiflex': -0.35, 'upperarm_*.abduct': -0.95, 'upperarm_*.forward': 0.35, 'lowerarm_*.flex': 1.55, 'radius_*.pronate': 0.0, 'hand_*.flex': -1.15 } },
    { pitch: 1.60,  roll: 0.00, q: { 'thigh_*.flex': 0.85, 'calf_*.flex': 1.10, 'foot_*.dorsiflex': -0.45, 'upperarm_*.abduct': -1.15, 'upperarm_*.forward': 1.10, 'lowerarm_*.flex': 0.65, 'radius_*.pronate': 0.0, 'hand_*.flex': -1.25 } },
  ];
  const tripodChainFrames = buildHumanTripod1HandClips(model, { floorOnly: false })[0].frames.slice(0, 12); // P0_W1..P6
  const Q2S_N = q2sFloorPre.length + tripodChainFrames.length; // 16 poses (0..15)
  const q2sQ = new Float32Array(Q2S_N * L.NJ);
  const q2sPitch = new Float32Array(Q2S_N);
  const q2sRoll = new Float32Array(Q2S_N);
  {
    const setC = (arr, nm, v) => {
      const setOne = (k) => { const idx = J(k), jt = model.joints[idx]; arr[idx] = Math.max(jt.min + 0.02, Math.min(jt.max - 0.02, v)); };
      if (nm.includes('*')) { setOne(nm.replace('*', 'l')); setOne(nm.replace('*', 'r')); } else setOne(nm);
    };
    for (let k = 0; k < q2sFloorPre.length; k++) {
      const sp = q2sFloorPre[k], arr = new Float32Array(L.NJ);
      for (const [nm, v] of Object.entries(sp.q)) setC(arr, nm, v);
      for (let j = 0; j < L.NJ; j++) q2sQ[k * L.NJ + j] = arr[j];
      q2sPitch[k] = sp.pitch;
      q2sRoll[k] = sp.roll;
    }
    for (let k = 0; k < tripodChainFrames.length; k++) {
      const f = tripodChainFrames[k], row = q2sFloorPre.length + k;
      for (let j = 0; j < L.NJ; j++) q2sQ[row * L.NJ + j] = f[j];
      const qx = f[L.NJ], qy = f[L.NJ + 1], qz = f[L.NJ + 2], qw = f[L.NJ + 3];
      const r4 = 1 - 2 * (qx * qx + qz * qz), r5 = 2 * (qy * qz - qw * qx), r3 = 2 * (qx * qy + qw * qz);
      q2sPitch[row] = Math.atan2(-r5, r4);
      q2sRoll[row] = Math.atan2(r3, Math.hypot(r4, r5));
    }
  }
  const Q2K_ARR_N = Math.max(1, FLOOR_TO_QUAD_ARRIVALS.length);
  const q2kArrQ = new Float32Array(Q2K_ARR_N * L.NJ);
  const q2kArrPitch = new Float32Array(Q2K_ARR_N);
  const q2kArrRoll = new Float32Array(Q2K_ARR_N);
  for (let ai = 0; ai < Q2K_ARR_N; ai++) {
    const a = FLOOR_TO_QUAD_ARRIVALS[ai];
    for (let j = 0; j < L.NJ; j++) q2kArrQ[ai * L.NJ + j] = a ? (a.q[j] ?? rise.stages[0].q[j]) : rise.stages[0].q[j];
    q2kArrPitch[ai] = a ? a.pitch : rise.stages[0].pitch;
    q2kArrRoll[ai] = a ? a.roll : 0;
  }
  const HK_ARR_N = Math.max(1, HALF_KNEEL_ARRIVALS.length);
  const hkArrQ = new Float32Array(HK_ARR_N * L.NJ);
  const hkArrPitch = new Float32Array(HK_ARR_N);
  const hkArrRoll = new Float32Array(HK_ARR_N);
  for (let ai = 0; ai < HK_ARR_N; ai++) {
    const a = HALF_KNEEL_ARRIVALS[ai];
    for (let j = 0; j < L.NJ; j++) hkArrQ[ai * L.NJ + j] = a ? (a.q[j] ?? rise.stages[3].q[j]) : rise.stages[3].q[j];
    hkArrPitch[ai] = a ? a.pitch : rise.stages[3].pitch;
    hkArrRoll[ai] = a ? a.roll : 0;
  }
  // Physically simulated W2 (tall kneel) -> zero-spin physical step-out (k=0..21: kL=0.38, kR=0.05, fLFwd=+0.07, up=0.97)
  // -> smooth static bridge into exact W3 half-kneel (y=0.52, kL=0.45, kR=0.10, fLFwd=+0.07)!
  const k2hTicks = [0, 3, 6, 9, 12, 15, 18, 21];
  const K2H_N = k2hTicks.length + 2;
  const k2hQ = new Float32Array(K2H_N * L.NJ);
  const k2hQd = new Float32Array(K2H_N * L.NJ);
  const k2hV0 = new Float32Array(K2H_N * 6);
  const k2hPitch = new Float32Array(K2H_N);
  const k2hRoll = new Float32Array(K2H_N);
  {
    const stK2H = createHumanState(model);
    const tchK2H = createMuscleTeacher(model);
    const set1 = (arr, nm, v) => { const idx = J(nm), jt = model.joints[idx]; arr[idx] = Math.max(jt.min + 0.02, Math.min(jt.max - 0.02, v)); };
    const q1 = Float32Array.from(rise.stages[2].q);
    set1(q1, 'thigh_r.flex', 0.04); set1(q1, 'thigh_r.abduct', 0.20); set1(q1, 'thigh_r.twist', 0.315); set1(q1, 'calf_r.flex', 2.36);
    set1(q1, 'thigh_l.flex', 1.771); set1(q1, 'thigh_l.abduct', 0.60); set1(q1, 'thigh_l.twist', 0.60); set1(q1, 'calf_l.flex', 1.191); set1(q1, 'foot_l.dorsiflex', 0.359);
    set1(q1, 'spine_01.bend', 0.117); set1(q1, 'spine_02.bend', 0.117); set1(q1, 'spine_01.flex', 0.121);
    set1(q1, 'spine_01.twist', -0.036); set1(q1, 'spine_02.twist', -0.036); set1(q1, 'spine_03.twist', -0.036);
    set1(q1, 'upperarm_r.abduct', 0.365); set1(q1, 'upperarm_l.forward', 0.321); set1(q1, 'upperarm_r.forward', -0.48);
    const q2 = Float32Array.from(rise.stages[3].q);
    resetHumanState(stK2H, { q: rise.stages[2].q, pitch: rise.stages[2].pitch });
    let fi = 0;
    for (let k = 0; k <= 21; k++) {
      if (fi < k2hTicks.length && k === k2hTicks[fi]) {
        for (let j = 0; j < L.NJ; j++) { k2hQ[fi * L.NJ + j] = stK2H.q[j]; k2hQd[fi * L.NJ + j] = stK2H.qd[j]; }
        for (let c = 0; c < 6; c++) k2hV0[fi * 6 + c] = stK2H.v0[c];
        k2hPitch[fi] = Math.atan2(-stK2H.R_w[5], stK2H.R_w[4]);
        k2hRoll[fi] = Math.asin(Math.max(-1, Math.min(1, stK2H.R_w[3])));
        fi++;
      }
      if (k < 21) {
        const tgt = k < 14 ? q1 : q2;
        stepHumanControlTeacher(tchK2H, stK2H, tgt, { stiffness: 1.6 }, { maxIter: 4 });
      }
    }
    const prev = k2hTicks.length - 1;
    for (let b = 0; b < 2; b++) {
      const a = b === 0 ? 0.5 : 1.0, idx = k2hTicks.length + b;
      for (let j = 0; j < L.NJ; j++) {
        k2hQ[idx * L.NJ + j] = k2hQ[prev * L.NJ + j] * (1 - a) + rise.stages[3].q[j] * a;
        k2hQd[idx * L.NJ + j] = 0;
      }
      for (let c = 0; c < 6; c++) k2hV0[idx * 6 + c] = 0;
      k2hPitch[idx] = k2hPitch[prev] * (1 - a) + rise.stages[3].pitch * a;
      k2hRoll[idx] = k2hRoll[prev] * (1 - a);
    }
  }
  // Natural human Hands-and-Knees -> 1-Hand Grounded Single-Knee Tripod Climb -> Balanced Half-Kneel W3!
  // Uses real human CMU 140_01 frames f5..f9 (TRIPOD_HALF_KNEEL_WAYPOINTS, zero roll clamp, zero symmetric-arm clamp)
  // bridged between canonical W0/W1 quadruped and balanced W3 half-kneel (9 total frames, matching K2H_N's 99% curriculum!).
  const Q2H_N = TRIPOD_HALF_KNEEL_WAYPOINTS.length + 4; // [W0, W1, 140_01_f5..f9, 0.5*(f9+W3), W3]
  const q2hQ = new Float32Array(Q2H_N * L.NJ);
  const q2hPitch = new Float32Array(Q2H_N);
  const q2hRoll = new Float32Array(Q2H_N);
  {
    const put = (idx, qSrc, pitch, roll) => {
      for (let j = 0; j < L.NJ; j++) q2hQ[idx * L.NJ + j] = qSrc[j] ?? 0;
      q2hPitch[idx] = pitch;
      q2hRoll[idx] = roll;
    };
    put(0, rise.stages[0].q, rise.stages[0].pitch, 0);
    put(1, rise.stages[1].q, rise.stages[1].pitch, 0);
    for (let i = 0; i < TRIPOD_HALF_KNEEL_WAYPOINTS.length; i++) {
      const wp = TRIPOD_HALF_KNEEL_WAYPOINTS[i];
      put(2 + i, wp.q, wp.pitch, wp.roll);
    }
    const lastWp = TRIPOD_HALF_KNEEL_WAYPOINTS[TRIPOD_HALF_KNEEL_WAYPOINTS.length - 1];
    const midQ = new Float32Array(L.NJ);
    for (let j = 0; j < L.NJ; j++) midQ[j] = 0.5 * (lastWp.q[j] ?? 0) + 0.5 * rise.stages[3].q[j];
    put(Q2H_N - 2, midQ, 0.5 * lastWp.pitch + 0.5 * rise.stages[3].pitch, 0.5 * lastWp.roll);
    put(Q2H_N - 1, rise.stages[3].q, rise.stages[3].pitch, 0);
  }
  // Physically verified zero-arm-gap, zero-tall-kneel floor-to-standup backward bridges for MODE_DEFAULT:
  //   SHIN128 (7 frames): flat supine (f0) -> side-prop right palm on floor (f1) -> shin-box 1-hand push-off (f2) -> single-knee lunge (f3..f6).
  //   ONEHAND_HK (13 frames): flat prone -> prone push -> quad -> roll-step -> 1-hand single-knee climb (p135..p022, palm loaded up to up=0.65!) -> W3 half-kneel -> W4 split squat.
  const SHIN128_N = SHIN128_GETUP_WAYPOINTS.length;
  const shin128Q = new Float32Array(SHIN128_N * L.NJ);
  const shin128Pitch = new Float32Array(SHIN128_N);
  const shin128Roll = new Float32Array(SHIN128_N);
  for (let i = 0; i < SHIN128_N; i++) {
    const wp = SHIN128_GETUP_WAYPOINTS[i];
    for (let j = 0; j < L.NJ; j++) shin128Q[i * L.NJ + j] = wp.q[j] ?? 0;
    shin128Pitch[i] = wp.pitch; shin128Roll[i] = wp.roll;
  }
  const BEAR_N = ONEHAND_HK_WAYPOINTS.length;
  const bearFrogQ = new Float32Array(BEAR_N * L.NJ);
  const bearFrogPitch = new Float32Array(BEAR_N);
  const bearFrogRoll = new Float32Array(BEAR_N);
  for (let i = 0; i < BEAR_N; i++) {
    const wp = ONEHAND_HK_WAYPOINTS[i];
    for (let j = 0; j < L.NJ; j++) bearFrogQ[i * L.NJ + j] = wp.q[j] ?? 0;
    bearFrogPitch[i] = wp.pitch; bearFrogRoll[i] = wp.roll;
  }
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
const J_ABD_L: i32 = ${J('upperarm_l.abduct')}; const J_ABD_R: i32 = ${J('upperarm_r.abduct')};
const Q_LO = ${fArr(spec.lo)};
const Q_HI = ${fArr(spec.hi)};
const Q_REF = ${fArr(spec.ref)};
const Q_QUAD_P = ${fArr(quadPose)};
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
  let armAbdDelta = OBSRAW[e * RAW + OBS + 1];
  let crawlTask = OBSRAW[e * RAW + ${spec.O_TASK + 1}] > 0.5;
  let riseTask = OBSRAW[e * RAW + ${spec.O_TASK + 2}] > 0.5;
  let standupTask = OBSRAW[e * RAW + ${spec.O_TASK + 3}] > 0.5;
  let poseTask = OBSRAW[e * RAW + ${spec.O_TASK + 7}] > 0.5;
  let standupLook = standupTask && OBSRAW[e * RAW + ${spec.O_TIME}] > 0.5;
  let standupQuadBlend = select(0.0, clamp((0.84 - OBSRAW[e * RAW + 2]) / 0.42, 0.0, 1.0), standupTask && !standupLook);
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
      var centre = Q_REF[k] + select(0.0, armAbdDelta, k == J_ABD_L || k == J_ABD_R);
      if (standupQuadBlend > 0.0) { centre = mix(centre, Q_QUAD_P[k], standupQuadBlend); }
      if (poseTask || crawlTask || standupLook || (actionPoseTask && P_UPPER[k] > 0.5)) { centre = clamp(OBSRAW[e * RAW + ${spec.O_Q} + k] + OBSRAW[e * RAW + ${spec.O_POSE} + k], Q_LO[k], Q_HI[k]); }
      C[e * CT + C_EXC + k] = centre + select(f * (centre - Q_LO[k]), f * (Q_HI[k] - centre), f >= 0.0);
    } else {
      let baseStiff = select(clamp(1.0 + 0.75 * fa, 0.25, 1.75), clamp(1.40 + 0.90 * fa, 0.40, 2.50), riseTask);
      C[e * CT + C_STIFF] = select(baseStiff, clamp(1.60 + 1.00 * fa, 0.40, 2.80), standupLook);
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
const J_THIGH_ABD_L: i32 = ${J('thigh_l.abduct')}; const J_THIGH_ABD_R: i32 = ${J('thigh_r.abduct')};
const J_ARM_FWD_L: i32 = ${J('upperarm_l.forward')}; const J_ARM_FWD_R: i32 = ${J('upperarm_r.forward')};
const J_ABD_L: i32 = ${J('upperarm_l.abduct')}; const J_ABD_R: i32 = ${J('upperarm_r.abduct')};
const J_ELBOW_L: i32 = ${J('lowerarm_l.flex')}; const J_ELBOW_R: i32 = ${J('lowerarm_r.flex')};
const J_ANKLE_L: i32 = ${J('foot_l.dorsiflex')}; const J_ANKLE_R: i32 = ${J('foot_r.dorsiflex')};
const J_HEAD_ALL = ${iArr(['neck_01.flex', 'neck_01.bend', 'neck_01.twist', 'neck_02.flex', 'neck_02.bend', 'neck_02.twist', 'head.flex', 'head.bend', 'head.twist'].map((n) => J(n)))};
const LIFT_THIGH: f32 = 0.6; const LIFT_CALF: f32 = 1.0; const QUAD_PITCH: f32 = 1.65;
const OB_POSE: i32 = ${spec.O_POSE}; const OB_POSEUP: i32 = ${spec.O_POSEUP}; const OB_TIME: i32 = ${spec.O_TIME}; const OB_SENSE: i32 = ${spec.O_SENSE}; const SENSE_DIM: i32 = ${spec.SENSE_DIM}; const OB_MORPH: i32 = ${spec.O_MORPH}; const MORPH_DIM: i32 = ${spec.MORPH_DIM}; const POSE_STRIDE: i32 = ${POSE_STRIDE}; const PL_QUAT: i32 = ${spec.NJ}; const PL_QD: i32 = ${spec.NJ + 4}; const PL_V0: i32 = ${2 * spec.NJ + 4}; const PL_H: i32 = ${2 * spec.NJ + 10}; const PL_LEFT: i32 = ${2 * spec.NJ + 11}; const PL_ORDER: i32 = ${2 * spec.NJ + 12};
const MB_H_MASS: i32 = ${MB_H.MASS}; const MB_H_WEIGHT: i32 = ${MB_H.WEIGHT}; const MB_H_STAND_Y: i32 = ${MB_H.STAND_Y}; const MB_H_STAND_HEAD: i32 = ${MB_H.STAND_HEAD};
const MB_H_STATURE: i32 = ${MB_H.STATURE}; const MB_H_MASS_RATIO: i32 = ${MB_H.MASS_RATIO}; const MB_H_STRENGTH_RATIO: i32 = ${MB_H.STRENGTH_RATIO}; const MB_H_ARM_ABD: i32 = ${MB_H.ARM_ABD_DELTA};
const BIO_STRIDE: i32 = ${HUMAN_BIO_STRIDE}; const BIO_PAD_OFF: i32 = ${HUMAN_BIO_PAD_OFF}; const BIO_MAX_CAPS: i32 = ${HUMAN_BIO_MAX_CAPS};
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
const MODE_CARRY: u32 = 4u; const MODE_HAUL: u32 = 5u; const MODE_TILLER: u32 = 6u; const MODE_SWORD: u32 = 7u; const MODE_RISE_CROUCH: u32 = 8u; const MODE_SPRINT: u32 = 9u; const MODE_FLOOR_KNEEL: u32 = 10u; const MODE_STANDUP_MOCAP: u32 = 11u; const MODE_QUAD_KNEEL: u32 = 12u; const MODE_KNEEL_HALF: u32 = 13u; const MODE_QUAD_HALF: u32 = 14u; const MODE_QUAD_STAND: u32 = 15u;
const ACT_WORK0: i32 = ${ACT_IDX_WORK}; const ACT_SWORD0: i32 = ${ACT_IDX_SWORD};
const ACT_BRACE_DECK: i32 = ${ACT_IDX_WORK + 0}; const ACT_BRACE_RAIL: i32 = ${ACT_IDX_WORK + 1}; const ACT_BRACE_MAST: i32 = ${ACT_IDX_WORK + 2};
const ACT_CARRY: i32 = ${ACT_IDX_WORK + 3}; const ACT_HAUL_A: i32 = ${ACT_IDX_WORK + 4}; const ACT_HAUL_B: i32 = ${ACT_IDX_WORK + 5};
const ACT_TILLER_P: i32 = ${ACT_IDX_WORK + 6}; const ACT_TILLER_S: i32 = ${ACT_IDX_WORK + 7};
const EP_STEPS = array<f32, 8>(300.0, 300.0, 500.0, 450.0, 400.0, 500.0, 500.0, 150.0);
const WEIGHT: f32 = ${model.weight}; const THIGH_LEN: f32 = ${thighLen}; const STAND_Y: f32 = ${standY}; const STAND_HEAD: f32 = ${standHead}; const FLAT_BALL_DY: f32 = ${flatBallDy};
const RISE_BALL_DOWN: f32 = ${rise.thresholds.ballDownMaxY}; const RISE_KNEE_DOWN: f32 = ${rise.thresholds.kneeDownMaxY};
const RISE_TUCK_PELV: f32 = ${rise.thresholds.tuckPelvisMinY}; const RISE_TUCK_THORAX: f32 = ${rise.thresholds.tuckThoraxMinY};
const RISE_KNEEL_PELV: f32 = ${rise.thresholds.kneelPelvisMinY}; const RISE_LEAD_KNEE: f32 = ${rise.thresholds.leadKneeUpMinY};
const RISE_KNEES_UP: f32 = ${rise.thresholds.kneesClearedMinY}; const RISE_LEAD_UP: f32 = ${rise.thresholds.leadKneeUpMinY}; const RISE_SPLIT_PELV: f32 = ${rise.thresholds.splitPelvisMinY};
const RISE_HEAD_FALL: f32 = ${rise.thresholds.headFallY}; const RISE_THORAX_FALL: f32 = ${rise.thresholds.thoraxFallY}; const RISE_DROP_PELV: f32 = ${rise.thresholds.standDropPelvisY};
const B_HEAD: i32 = ${segBody('head')}; const B_THORAX: i32 = ${segBody('spine_05')}; const B_BALL_L: i32 = ${segBody('ball_l')}; const B_BALL_R: i32 = ${segBody('ball_r')};
const J_BACK = ${iArr(['spine_01', 'spine_02', 'spine_03', 'spine_04', 'spine_05', 'neck_01', 'neck_02', 'head'].map((n) => J(n + '.flex')))};   // spine and neck, flexion positive
const B_TIP_L: i32 = ${segBody('middle_03_l')}; const B_TIP_R: i32 = ${segBody('middle_03_r')}; const B_KNU_L: i32 = ${segBody('middle_01_l')}; const B_KNU_R: i32 = ${segBody('middle_01_r')};
const B_HAND_L: i32 = ${segBody('hand_l')}; const B_HAND_R: i32 = ${segBody('hand_r')};
const B_FOOT_L: i32 = ${segBody('foot_l')}; const B_FOOT_R: i32 = ${segBody('foot_r')}; const B_KNEE_L: i32 = ${segBody('calf_l')}; const B_KNEE_R: i32 = ${segBody('calf_r')};
const B_ELBOW_L: i32 = ${segBody('lowerarm_l')}; const B_ELBOW_R: i32 = ${segBody('lowerarm_r')}; const B_SHOULDER_L: i32 = ${segBody('upperarm_l')}; const B_SHOULDER_R: i32 = ${segBody('upperarm_r')};
const KIN_REF_W: f32 = ${kinRefW.toFixed(4)};
const METAB_SCALE: f32 = ${Number(metabScale).toFixed(4)};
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
  nPoses: u32, poseLimit: u32, taskMode: u32, morphFrac: f32,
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
const Q2K_N: i32 = ${Q2K_N};
const Q2K_Q = ${fArr(q2kQ)};
const Q2K_QD = ${fArr(q2kQd)};
const Q2K_V0 = ${fArr(q2kV0)};
const Q2K_ARR_N: i32 = ${Q2K_ARR_N};
const Q2K_ARR_Q = ${fArr(q2kArrQ)};
const Q2K_ARR_PITCH = ${fArr(q2kArrPitch)};
const Q2K_ARR_ROLL = ${fArr(q2kArrRoll)};
const Q2K_PITCH = ${fArr(q2kPitch)};
const Q2S_N: i32 = ${Q2S_N};
const Q2S_Q = ${fArr(q2sQ)};
const Q2S_PITCH = ${fArr(q2sPitch)};
const Q2S_ROLL = ${fArr(q2sRoll)};
const K2H_N: i32 = ${K2H_N};
const K2H_Q = ${fArr(k2hQ)};
const K2H_QD = ${fArr(k2hQd)};
const K2H_V0 = ${fArr(k2hV0)};
const K2H_PITCH = ${fArr(k2hPitch)};
const K2H_ROLL = ${fArr(k2hRoll)};
const Q2H_N: i32 = ${Q2H_N};
const Q2H_Q = ${fArr(q2hQ)};
const Q2H_PITCH = ${fArr(q2hPitch)};
const Q2H_ROLL = ${fArr(q2hRoll)};
const SHIN128_N: i32 = ${SHIN128_N};
const SHIN128_Q = ${fArr(shin128Q)};
const SHIN128_PITCH = ${fArr(shin128Pitch)};
const SHIN128_ROLL = ${fArr(shin128Roll)};
const BEAR_N: i32 = ${BEAR_N};
const BEAR_Q = ${fArr(bearFrogQ)};
const BEAR_PITCH = ${fArr(bearFrogPitch)};
const BEAR_ROLL = ${fArr(bearFrogRoll)};
const HK_ARR_N: i32 = ${HK_ARR_N};
const HK_ARR_Q = ${fArr(hkArrQ)};
const HK_ARR_PITCH = ${fArr(hkArrPitch)};
const HK_ARR_ROLL = ${fArr(hkArrRoll)};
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
fn quadPushQ(j: i32) -> f32 {
  if (j == J_THIGH_L || j == J_THIGH_R) { return 2.08; }
  if (j == J_CALF_L || j == J_CALF_R) { return 2.35; }
  if (j == J_ANKLE_L || j == J_ANKLE_R) { return 0.30; }
  if (j == J_ARM_FWD_L || j == J_ARM_FWD_R) { return 2.05; }
  if (j == J_ELBOW_L || j == J_ELBOW_R) { return 0.35; }
  if (j == J_BACK[0]) { return 0.25; }
  return Q_QUAD[j];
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
      // Static hill/foredeck sheer slope stays fixed on the planks while rolling ship gravity tilts via episodeGravity().
      return vec2f(EP[ep + E_PREVP], EP[ep + E_PREVP + 1]);
    }
  }
  return vec2f(EP[ep + E_SLOPEX], EP[ep + E_SLOPEZ]);
}
fn episodeGravity(ep: i32) -> vec3f {
  let oTask = i32(EP[ep + E_TASK]);
  if (oTask == T_STAND && tp.taskMode == MODE_DEFAULT) {
    let rAmp = EP[ep + E_PREVP + 5];
    let pAmp = EP[ep + E_PREVP + 6];
    if (rAmp > 1e-4 || pAmp > 1e-4) {
      let ang = EP[ep + E_STEP] * EP[ep + E_PREVP + 3] + EP[ep + E_PREVP + 4];
      let roll = sin(ang) * rAmp;
      let pitch = cos(ang * 0.73) * pAmp;
      let heave = 0.55 * sin(ang * 1.15) * clamp(rAmp / 0.14, 0.0, 1.0);
      let sr = sin(roll); let cr = cos(roll);
      let sp = sin(pitch); let cp = cos(pitch);
      return vec3f(-9.80665 * sr, -9.80665 * cr * cp + heave, 9.80665 * cr * sp);
    }
  }
  return vec3f(0.0, -9.80665, 0.0);
}
// Observation of body e from its output record, matching packHumanObservation + live runtime ground-relative height.
fn packObs(e: i32, x: ptr<function, array<f32, ${G.OBS}>>) {
  let o = e * OU; let ep = e * E_STRIDE;
  let actorW = max(EP[ep + E_MBHEAD + MB_H_WEIGHT], 10.0);
  let actorSt = max(EP[ep + E_MBHEAD + MB_H_STATURE], 0.35);
  let invSt = 1.0 / actorSt;
  let pos = ob3(o + O_POS);
  let sl = episodeSlope(ep);
  let groundAt = sl.x * pos.x + sl.y * pos.z;
  let gVec = episodeGravity(ep);
  let gUp = -normalize(gVec);
  (*x)[0] = clamp((pos.y - groundAt) * invSt - 0.5, -1.0, 1.0);
  (*x)[1] = O[o + O_R] * gUp.x + O[o + O_R + 3] * gUp.y + O[o + O_R + 6] * gUp.z;
  (*x)[2] = O[o + O_R + 1] * gUp.x + O[o + O_R + 4] * gUp.y + O[o + O_R + 7] * gUp.z;
  (*x)[3] = O[o + O_R + 2] * gUp.x + O[o + O_R + 5] * gUp.y + O[o + O_R + 8] * gUp.z;
  for (var k = 0; k < 3; k++) { (*x)[4 + k] = clamp(O[o + O_V0 + 3 + k] / 3.0, -2.5, 2.5); (*x)[7 + k] = clamp(O[o + O_V0 + k] / 4.0, -2.5, 2.5); }
  for (var j = 0; j < NJ; j++) { (*x)[OB_Q + j] = JOINT_SEEN[j] * clamp(O[o + O_Q + j], -3.0, 3.0); (*x)[OB_QD + j] = JOINT_SEEN[j] * clamp(O[o + O_QD + j] / 12.0, -2.5, 2.5); }
  for (var k = 0; k < 6; k++) { (*x)[OB_F + k] = clamp(O[o + O_F + k] / actorW, 0.0, 2.5); }
  let r0 = vec3f(O[o + O_R], O[o + O_R + 3], O[o + O_R + 6]);
  let r1 = vec3f(O[o + O_R + 1], O[o + O_R + 4], O[o + O_R + 7]);
  let r2 = vec3f(O[o + O_R + 2], O[o + O_R + 5], O[o + O_R + 8]);
  let keys = array<i32, 5>(B_FOOT_L, B_FOOT_R, B_HAND_L, B_HAND_R, B_HEAD);
  for (var k = 0; k < 5; k++) {
    let d = (ob3(o + O_PW + keys[k] * 3) - pos) * invSt;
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
    ${!spec.directMuscle ? `if (tp.taskMode == MODE_STANDUP_MOCAP && EP[ep + E_STARTDIST] < 4.5) {
      // Stage-1 DeepMimic motion-tracking teacher: show next 0.2s real human pose in O_POSE/O_POSEUP so all 18
      // L/R-mirrored floor get-ups are 100% unambiguous; deleted in directMuscle (pure state-only runtime)!
      for (var j = 0; j < NJ; j++) { (*x)[OB_POSE + j] = JOINT_SEEN[j] * clamp(EP[ep + E_GOALQ + j] - O[o + O_Q + j], -3.0, 3.0); }
      for (var k = 0; k < 3; k++) { (*x)[OB_POSEUP + k] = EP[ep + E_GOALUP + k]; }
      (*x)[OB_TIME] = 1.0;
    } else {` : ''}
    // Shown the end result: the standing posture and upright.
    for (var j = 0; j < NJ; j++) { (*x)[OB_POSE + j] = JOINT_SEEN[j] * clamp(Q_STAND[j] - O[o + O_Q + j], -3.0, 3.0); }
    (*x)[OB_POSEUP + 1] = 1.0;
    ${!spec.directMuscle ? '}' : ''}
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
  if (SENSE_DIM > 0) {
    // 24-float Biological Sensory Bus (1:1 parity with js/human-policy.js packHumanObservation & live GPU runtime):
    // Vestibular inner ear (headUp, headW), sight/gaze toward intent target in head frame, hearing (ready),
    // cutaneous touch/palm/foot-slip/deck-vibration, thermoreception & acute impact nociception.
    let h0 = vec3f(O[o + O_HR], O[o + O_HR + 3], O[o + O_HR + 6]);
    let h1 = vec3f(O[o + O_HR + 1], O[o + O_HR + 4], O[o + O_HR + 7]);
    let h2 = vec3f(O[o + O_HR + 2], O[o + O_HR + 5], O[o + O_HR + 8]);
    let hp = ob3(o + O_PW + B_HEAD * 3);
    // 1. Vestibular inner ear (gravito-inertial vertical & semicircular canals in head frame)
    (*x)[OB_SENSE + 0] = clamp(dot(h0, gUp), -1.0, 1.0);
    (*x)[OB_SENSE + 1] = clamp(dot(h1, gUp), -1.0, 1.0);
    (*x)[OB_SENSE + 2] = clamp(dot(h2, gUp), -1.0, 1.0);
    (*x)[OB_SENSE + 3] = clamp(O[o + O_HW] / 4.0, -1.0, 1.0);
    (*x)[OB_SENSE + 4] = clamp(O[o + O_HW + 1] / 4.0, -1.0, 1.0);
    (*x)[OB_SENSE + 5] = clamp(O[o + O_HW + 2] / 4.0, -1.0, 1.0);
    // 2. Sight / visual gaze target direction in head frame ([0,0,1] = looking straight at target)
    var gVec = vec3f(O[o + O_R + 2], 0.0, O[o + O_R + 8]);
    let gFL = max(length(gVec.xz), 1e-4);
    gVec = vec3f(gVec.x / gFL, 0.0, gVec.z / gFL);
    var gDist = 10.0;
    var hasGaze = false;
    if (EP[ep + E_HASGOAL] > 0.5) {
      let gv = vec3f(EP[ep + E_GOALX] - hp.x, 0.0, EP[ep + E_GOALZ] - hp.z);
      let gd = length(gv);
      if (gd > 1e-4) { gVec = gv / gd; gDist = gd; hasGaze = true; }
    }
    (*x)[OB_SENSE + 6] = clamp(dot(h0, gVec), -1.0, 1.0);
    (*x)[OB_SENSE + 7] = clamp(dot(h1, gVec), -1.0, 1.0);
    (*x)[OB_SENSE + 8] = clamp(dot(h2, gVec), -1.0, 1.0);
    (*x)[OB_SENSE + 9] = select(0.0, exp(-gDist / 6.0), hasGaze);
    // Slots +10 (visHazard), +11..14 (hearing soundDir/Level), +20 (deckVib), +21 (tempSkin), +23 (painSide) stay 0.0 neutral until stimulated!
    // 4. Cutaneous touch, bilateral palm pressure, and underfoot slip velocity
    let othW = O[o + O_F + 5] / actorW;
    let backW = O[o + O_F + 4] / actorW;
    (*x)[OB_SENSE + 15] = clamp(othW, 0.0, 1.0);
    (*x)[OB_SENSE + 16] = clamp(O[o + O_F + 2] / (0.5 * actorW), 0.0, 1.0);
    (*x)[OB_SENSE + 17] = clamp(O[o + O_F + 3] / (0.5 * actorW), 0.0, 1.0);
    (*x)[OB_SENSE + 18] = O[o + O_SLIP];
    (*x)[OB_SENSE + 19] = O[o + O_SLIP + 1];
    // 5. Acute impact nociception (nerve pain on heavy torso/head/hand-back collision)
    let impactPain = clamp((othW - 0.35) / 0.85, 0.0, 1.0) + clamp((backW - 0.08) / 0.25, 0.0, 1.0);
    (*x)[OB_SENSE + 22] = clamp(impactPain, 0.0, 1.0);
  }
  if (MORPH_DIM > 0) {
    for (var k = 0; k < MORPH_DIM; k++) { (*x)[OB_MORPH + k] = EP[ep + E_MBOBS + k]; }
  }
}
`;
  const pair = (n) => `${J(n.replace('*', 'l'))}, ${J(n.replace('*', 'r'))}`;
  const task = /* wgsl */`
${SHARED}
${HUMAN_GENOME_WGSL}
const OUTFIT_PADS = ${fArr(outfitPadsFlat)};
const MALE_OUTFITS = ${iArr(maleOutfitIdx)};
const FEMALE_OUTFITS = ${iArr(femaleOutfitIdx)};
const N_MALE_OUTFITS: i32 = ${maleOutfitIdx.length};
const N_FEMALE_OUTFITS: i32 = ${femaleOutfitIdx.length};
const BARE_OUTFIT: i32 = ${bareOutfitIdx};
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
  S[s + S_Q + ${J('thigh_l.flex')}] = 1.45 - d; S[s + S_Q + ${J('thigh_r.flex')}] = 1.45 + d;
  setLR(s, ${pair('calf_*.flex')}, 1.60 + (rand() - 0.5) * 0.12);
  setLR(s, ${pair('foot_*.dorsiflex')}, -0.55);
  setLR(s, ${pair('upperarm_*.abduct')}, -1.30);
  S[s + S_Q + ${J('upperarm_l.forward')}] = 1.50 + 0.5 * d; S[s + S_Q + ${J('upperarm_r.forward')}] = 1.50 - 0.5 * d;
  setLR(s, ${pair('lowerarm_*.flex')}, 0.08);
  setLR(s, ${pair('radius_*.pronate')}, 0.0);
  setLR(s, ${pair('hand_*.flex')}, -1.25);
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
fn hgAgeToEldernessGym(age: f32) -> f32 {
  if (age <= 34.0) { return 0.0; }
  if (age <= 53.0) { return clamp((age - 34.0) * (0.24 / 19.0), 0.0, 0.24); }
  return 0.24 + clamp((age - 53.0) * (0.76 / 31.0), 0.0, 0.76);
}
fn sampleEpisodeBio(e: i32, ep: i32) -> f32 {
  // Neutral canonical adult male default (exact legacy parity when tp.morphFrac == 0).
  for (var k = 0; k < BIO_STRIDE; k++) { EP[ep + E_BIO + k] = 0.0; }
  EP[ep + E_BIO + 0] = 1.0;
  EP[ep + E_BIO + 31] = 0.85;
  EP[ep + E_BIO + 32] = 1.0;
  EP[ep + E_BIO + 35] = 28.0;
  // Seed neutral MB_HEAD defaults (immediately overwritten by musculoMorphBody before refresh).
  EP[ep + E_MBHEAD + MB_H_MASS] = WEIGHT / 9.80665;
  EP[ep + E_MBHEAD + MB_H_WEIGHT] = WEIGHT;
  EP[ep + E_MBHEAD + MB_H_STAND_Y] = STAND_Y;
  EP[ep + E_MBHEAD + MB_H_STAND_HEAD] = STAND_HEAD;
  EP[ep + E_MBHEAD + MB_H_STATURE] = 1.0;
  EP[ep + E_MBHEAD + MB_H_MASS_RATIO] = 1.0;
  EP[ep + E_MBHEAD + MB_H_STRENGTH_RATIO] = 1.0;
  EP[ep + E_MBHEAD + MB_H_ARM_ABD] = 0.0;
  let mf = clamp(tp.morphFrac, 0.0, 1.0);
  if (mf <= 1e-4) { return 1.0; }
  // Population-realistic human diversity: sex, child-to-elder ages (5..82), varied ancestry/craniofacial skulls,
  // realistic nutrition/activity, ~8% statistical outliers, and measured dressed 1550 outfits + bare flesh!
  let isFemale = rand() < 0.50 * mf;
  let ageU = rand();
  var rawAge = 28.0;
  if (ageU < 0.14) { rawAge = 5.5 + rand() * 9.5; }
  else if (ageU < 0.82) { rawAge = 16.0 + rand() * 39.0; }
  else { rawAge = 55.0 + rand() * 27.0; }
  let age = mix(28.0, rawAge, mf);
  let nutr = mix(1.0, 0.72 + 0.43 * rand(), mf);
  let act = mix(0.5, 0.05 + 0.93 * rand(), mf);
  let ind = rand() < 0.25;
  let skL = 0.02 + 0.34 * rand();
  let hrL = 0.008 + 0.36 * rand();
  rs = pcg(rs);
  let id = rs ^ (u32(e) * 0x9E3779B9u + 17u);
  let g = humanGenomeSynthesize(id, isFemale, vec3f(skL, skL * 0.65, skL * 0.44), vec3f(hrL, hrL * 0.72, hrL * 0.45), ind);
  let ph = humanEvalPhenotype(g, age, nutr, act, vec4f(0.0), vec4f(0.0), vec4f(0.0), 0.0);
  var rawBio: array<f32, 32>;
  for (var v = 0; v < 8; v++) {
    rawBio[v * 4 + 0] = ph[v].x; rawBio[v * 4 + 1] = ph[v].y;
    rawBio[v * 4 + 2] = ph[v].z; rawBio[v * 4 + 3] = ph[v].w;
  }
  // ~8% statistical outliers across stature, adiposity, muscularity, torso breadth, and skull/face proportions:
  if (rand() < 0.08 * mf) {
    rawBio[0] = clamp(rawBio[0] * (0.86 + 0.28 * rand()), 0.48, 1.28);
    rawBio[4] = clamp(rawBio[4] + (rand() - 0.5) * 0.75, -1.25, 1.25);
    rawBio[6] = clamp(rawBio[6] + (rand() - 0.5) * 0.75, -1.25, 1.25);
    rawBio[10] = clamp(rawBio[10] + (rand() - 0.5) * 0.85, -1.25, 1.25);
    rawBio[11] = clamp(rawBio[11] + (rand() - 0.5) * 0.85, -1.25, 1.25);
    rawBio[14] = clamp(rawBio[14] + (rand() - 0.5) * 0.85, -1.25, 1.25);
    rawBio[15] = clamp(rawBio[15] + (rand() - 0.5) * 0.85, -1.25, 1.25);
    rawBio[27] = clamp(rawBio[27] + (rand() - 0.5) * 0.85, -1.25, 1.25);
  }
  EP[ep + E_BIO + 0] = clamp(mix(1.0, rawBio[0], mf), 0.45, 1.35);
  for (var k = 1; k < 31; k++) { EP[ep + E_BIO + k] = mix(0.0, rawBio[k], mf); }
  EP[ep + E_BIO + 31] = mix(0.85, rawBio[31], mf);
  EP[ep + E_BIO + 32] = select(1.0, 0.0, isFemale);
  EP[ep + E_BIO + 33] = clamp((15.5 - age) / 10.5, 0.0, 1.0);
  EP[ep + E_BIO + 34] = hgAgeToEldernessGym(age);
  EP[ep + E_BIO + 35] = age;
  // Measured outfit sampling: 20% bare flesh, 80% sex-matched measured 1550 rigs from garment-pads.json.
  var oi = BARE_OUTFIT;
  if (rand() >= 0.20) {
    if (isFemale) { oi = FEMALE_OUTFITS[min(N_FEMALE_OUTFITS - 1, i32(rand() * f32(N_FEMALE_OUTFITS)))]; }
    else { oi = MALE_OUTFITS[min(N_MALE_OUTFITS - 1, i32(rand() * f32(N_MALE_OUTFITS)))]; }
  }
  for (var c = 0; c < BIO_MAX_CAPS; c++) {
    EP[ep + E_BIO + BIO_PAD_OFF + c] = OUTFIT_PADS[oi * BIO_MAX_CAPS + c] * mf;
  }
  return EP[ep + E_BIO + 0] * select(1.0, 0.955, isFemale);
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
  let bioStEst = sampleEpisodeBio(e, ep);
  let bioFroude = sqrt(clamp(bioStEst, 0.45, 1.35));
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
    // Natural long-stride human hands-and-knees crawl: 0.35 m/s at L0 ramping to 0.75 m/s at L1.
    // Universal 35% pure calm flat episodes + 65% real environment (gentle ±5 deg hills + lateral nudges).
    goalDist = 7.0; goalSpread = 0.15 + 1.2 * level; EP[ep + E_SPEED] = 0.35 + 0.40 * level;
    if (rand() >= 0.35) {
      if (level > 0.40 && rand() < 0.35 * clamp((level - 0.40) / 0.45, 0.0, 1.0)) {
        let sAmp = 0.095 * level; // up to ~5.4 deg terrain slope
        EP[ep + E_SLOPEX] = (rand() - 0.5) * 2.0 * sAmp;
        EP[ep + E_SLOPEZ] = (rand() - 0.5) * 2.0 * sAmp;
      }
      EP[ep + E_PUSHMAX] = 80.0 * level; EP[ep + E_PUSHNEXT] = 60.0 + floor(rand() * 80.0);
    } else {
      EP[ep + E_PUSHMAX] = 0.0; EP[ep + E_PUSHNEXT] = 9999.0;
    }
  } else if (task == T_RISE) {
    if (tp.taskMode == MODE_QUAD_KNEEL) {
      // Link 2 standalone: Hands-and-Knees (W0 & exact 12 floor-to-quad-v10 arrival poses: prone + side + supine) -> Tall Kneel (W2)!
      // Sliding curriculum window [aLo, aHi] marches BOTH bounds up with level (0.40..0.65 -> 0.88..1.00, 70% exact alpha=1.0)
      // plus realistic arrival linear-velocity jitter (±0.22 m/s) so live Link 1 -> Link 2 handoffs lock in 12/12!
      EP[ep + E_MAXSTEPS] = 180.0;
      let lead = select(-1.0, 1.0, rand() < 0.5);
      EP[ep + E_GOALX] = lead; EP[ep + E_GOALZ] = 2.0; EP[ep + E_STARTDIST] = 0.0; EP[ep + E_METRIC] = -1.0;
      EP[ep + E_PREVP] = 1.0;
      poseQuadruped(s);
      if (rand() < 0.10) {
        for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = clamp(S[s + S_Q + j] + JOINT_SEEN[j] * (rand() - 0.5) * 0.16, Q_LO[j], Q_HI[j]); }
        pitch = QUAD_PITCH + (rand() - 0.5) * 0.24;
        roll = (rand() - 0.5) * 0.16;
      } else if (rand() < 0.44 && Q2K_ARR_N >= 6) {
        // Exact alpha=1.0 prone arrivals (140_01, 140_02, 77_16 L/R) WITH live residual velocity & joint-rate jitter!
        let ai = min(5, i32(rand() * 6.0));
        let aOff = ai * NJ;
        for (var j = 0; j < NJ; j++) {
          S[s + S_Q + j] = clamp(Q2K_ARR_Q[aOff + j] + JOINT_SEEN[j] * (rand() - 0.5) * 0.10, Q_LO[j], Q_HI[j]);
          S[s + S_QD + j] = JOINT_SEEN[j] * (rand() - 0.5) * 0.90;
        }
        pitch = Q2K_ARR_PITCH[ai] + (rand() - 0.5) * 0.12;
        roll = Q2K_ARR_ROLL[ai] + (rand() - 0.5) * 0.12;
        S[s + S_V0 + 0] = (rand() - 0.5) * 0.60;
        S[s + S_V0 + 2] = (rand() - 0.5) * 0.50;
        S[s + S_V0 + 3] = (rand() - 0.5) * 0.44;
        S[s + S_V0 + 4] = (rand() - 0.5) * 0.24;
        S[s + S_V0 + 5] = (rand() - 0.5) * 0.44;
      } else {
        // Harder side/supine/low-chest arrivals (77_17, 114_02, 114_11): sliding alpha window 0.65 -> 1.00!
        let ai = select(min(Q2K_ARR_N - 1, i32(rand() * f32(Q2K_ARR_N))), min(Q2K_ARR_N - 1, 6 + i32(rand() * f32(max(1, Q2K_ARR_N - 6)))), Q2K_ARR_N > 6);
        let aLo = mix(0.75, 0.96, level);
        let aHi = mix(0.90, 1.00, level);
        let alpha = select(aLo + rand() * (aHi - aLo), 1.0, level > 0.85 && rand() < 0.70);
        let aOff = ai * NJ;
        for (var j = 0; j < NJ; j++) {
          let qm = mix(S[s + S_Q + j], Q2K_ARR_Q[aOff + j], alpha);
          S[s + S_Q + j] = clamp(qm + JOINT_SEEN[j] * (rand() - 0.5) * 0.08, Q_LO[j], Q_HI[j]);
        }
        pitch = mix(QUAD_PITCH, Q2K_ARR_PITCH[ai], alpha) + (rand() - 0.5) * 0.10;
        roll = mix(0.0, Q2K_ARR_ROLL[ai], alpha) + (rand() - 0.5) * 0.10;
        let vJit = 0.22 * level;
        S[s + S_V0 + 3] = (rand() - 0.5) * 2.0 * vJit;
        S[s + S_V0 + 4] = (rand() - 0.5) * vJit;
        S[s + S_V0 + 5] = (rand() - 0.5) * 2.0 * vJit;
      }
    } else if (tp.taskMode == MODE_QUAD_HALF) {
      // Natural Human Link 2 (Zero Tall-Kneel, Zero Arm-Gap, 1-Hand Single-Knee Climb):
      // ONEHAND_HK_WAYPOINTS[2..12] (OH0_quad -> OH1_roll -> OH2_p135..OH8_p022 -> OH9_W3 half-kneel -> OH10_W4 split squat, L/R mirrored!)
      // + all live floor-to-quad-v10 arrivals Q2K_ARR! Hands off 100% into q2s-v1pc-seed (or directly to standing).
      EP[ep + E_MAXSTEPS] = 200.0;
      let lead = select(-1.0, 1.0, rand() < 0.5);
      EP[ep + E_GOALX] = lead; EP[ep + E_GOALZ] = 5.0; EP[ep + E_STARTDIST] = 0.0; EP[ep + E_METRIC] = -1.0; EP[ep + E_PROGRESS] = 0.0;
      let fMin = 2.0;
      let fMax = f32(BEAR_N - 1); // 12.0 (OH10_W4)
      let fStart = fMax - 1.5;    // 10.5 (OH8_p022..OH10_W4) at L0.00 -> 2.0 (OH0_quad) at L0.74!
      let fLo = max(fMin, fStart - (fStart - fMin) * clamp(level / 0.74, 0.0, 1.0));
      let forceArr = level > 0.66 && rand() < 0.72 * clamp((level - 0.66) / 0.34, 0.0, 1.0);
      if (forceArr) {
        if (Q2K_ARR_N > 1 && rand() < 0.68) {
          let ai = min(Q2K_ARR_N - 1, i32(rand() * f32(Q2K_ARR_N)));
          let aOff = ai * NJ;
          for (var j = 0; j < NJ; j++) {
            let jj = select(j, ACT_MIDX[j], lead < 0.0);
            let sg = select(1.0, ACT_MSGN[j], lead < 0.0);
            S[s + S_Q + j] = clamp(sg * Q2K_ARR_Q[aOff + jj] + JOINT_SEEN[j] * (rand() - 0.5) * 0.10, Q_LO[j], Q_HI[j]);
            S[s + S_QD + j] = JOINT_SEEN[j] * (rand() - 0.5) * 0.50;
          }
          pitch = Q2K_ARR_PITCH[ai] + (rand() - 0.5) * 0.12;
          roll = select(1.0, -1.0, lead < 0.0) * Q2K_ARR_ROLL[ai] + (rand() - 0.5) * 0.12;
          S[s + S_V0 + 3] = (rand() - 0.5) * 0.30;
          S[s + S_V0 + 4] = (rand() - 0.5) * 0.18;
          S[s + S_V0 + 5] = (rand() - 0.5) * 0.30;
        } else {
          let o2 = 2 * NJ;
          for (var j = 0; j < NJ; j++) {
            S[s + S_Q + j] = clamp(BEAR_Q[o2 + j] + JOINT_SEEN[j] * (rand() - 0.5) * 0.10, Q_LO[j], Q_HI[j]);
          }
          if (rand() < 0.35) { setLR(s, ${pair('foot_*.dorsiflex')}, -0.45); setLR(s, ${pair('ball_*.extend')}, 0.0); }
          pitch = BEAR_PITCH[2] + (rand() - 0.5) * 0.14;
          roll = (rand() - 0.5) * 0.14;
        }
      } else {
        let nearEdge = rand() < 0.65;
        let fEdge = fLo + rand() * min(1.1, max(0.25, fMax - fLo));
        let fFloat = select(fLo + rand() * max(0.25, fMax - fLo), fEdge, nearEdge);
        let fA = clamp(i32(floor(fFloat)), 2, BEAR_N - 2);
        let fB = fA + 1;
        let bt = clamp(fFloat - f32(fA), 0.0, 1.0);
        let oA = fA * NJ; let oB = fB * NJ;
        let drJ = mix(0.05, 0.10, level);
        for (var j = 0; j < NJ; j++) {
          let jj = select(j, ACT_MIDX[j], lead < 0.0);
          let sg = select(1.0, ACT_MSGN[j], lead < 0.0);
          S[s + S_Q + j] = clamp(sg * mix(BEAR_Q[oA + jj], BEAR_Q[oB + jj], bt) + JOINT_SEEN[j] * (rand() - 0.5) * drJ, Q_LO[j], Q_HI[j]);
        }
        pitch = mix(BEAR_PITCH[fA], BEAR_PITCH[fB], bt) + (rand() - 0.5) * 0.07;
        roll = select(1.0, -1.0, lead < 0.0) * mix(BEAR_ROLL[fA], BEAR_ROLL[fB], bt) + (rand() - 0.5) * 0.08;
      }
    } else if (tp.taskMode == MODE_KNEEL_HALF) {
      // Link 3 standalone: Tall Kneel (W2 & quad-to-kneel arrival basin) -> step lead foot forward -> HOLD W3 Half-Kneel!
      // Exact mirror of quad-to-kneel-v6 (which hit L1.00 ok 91% in 20m): backward RSI along 8 real simulated W2->W3 frames
      // + static W3, marching from W3 back to 65% pure static W2 tall kneel (v0=0, qd=0) with wide DR!
      EP[ep + E_MAXSTEPS] = 160.0;
      let lead = select(-1.0, 1.0, rand() < 0.5);
      EP[ep + E_GOALX] = lead; EP[ep + E_GOALZ] = 3.0; EP[ep + E_STARTDIST] = 2.0; EP[ep + E_METRIC] = -1.0;
      let fMax = f32(K2H_N - 1);
      let fLo = max(0.0, fMax - 0.8 - (fMax - 0.3) * level);
      let forceW2 = level > 0.82 && rand() < 0.65 * clamp((level - 0.82) / 0.18, 0.0, 1.0);
      let nearEdge = rand() < 0.60;
      let fEdge = fLo + rand() * min(1.0, max(0.25, fMax - fLo));
      let fFloat = select(select(fLo + rand() * max(0.25, fMax - fLo), fEdge, nearEdge), 0.0, forceW2);
      if (fFloat < 0.08) {
        // Pure static W2 tall kneel (v0=0, qd=0) with wide DR matching live quad-to-kneel-v9/v10 arrivals!
        for (var j = 0; j < NJ; j++) {
          S[s + S_Q + j] = clamp(riseGoalQ(2, lead, j) + JOINT_SEEN[j] * (rand() - 0.5) * 0.18, Q_LO[j], Q_HI[j]);
        }
        pitch = riseStartPitch(2) + (rand() - 0.5) * 0.20;
        roll = (rand() - 0.5) * 0.16;
      } else {
        let fA = clamp(i32(floor(fFloat)), 0, K2H_N - 2);
        let fB = fA + 1;
        let bt = clamp(fFloat - f32(fA), 0.0, 1.0);
        let oA = fA * NJ; let oB = fB * NJ;
        let zeroV = rand() < 0.35;
        for (var j = 0; j < NJ; j++) {
          let jj = select(j, ACT_MIDX[j], lead < 0.0);
          let sg = select(1.0, ACT_MSGN[j], lead < 0.0);
          let qm = sg * mix(K2H_Q[oA + jj], K2H_Q[oB + jj], bt);
          let qdm = sg * mix(K2H_QD[oA + jj], K2H_QD[oB + jj], bt);
          S[s + S_Q + j] = clamp(qm + JOINT_SEEN[j] * (rand() - 0.5) * 0.08, Q_LO[j], Q_HI[j]);
          S[s + S_QD + j] = select(clamp(qdm, -12.0, 12.0), 0.0, zeroV);
        }
        let vSgn = array<f32, 6>(1.0, -1.0, -1.0, -1.0, 1.0, 1.0);
        for (var c = 0; c < 6; c++) {
          let sg = select(1.0, vSgn[c], lead < 0.0);
          S[s + S_V0 + c] = select(sg * mix(K2H_V0[fA * 6 + c], K2H_V0[fB * 6 + c], bt), 0.0, zeroV);
        }
        pitch = mix(K2H_PITCH[fA], K2H_PITCH[fB], bt) + (rand() - 0.5) * 0.08;
        roll = select(1.0, -1.0, lead < 0.0) * mix(K2H_ROLL[fA], K2H_ROLL[fB], bt) + (rand() - 0.5) * 0.08;
      }
    } else if (tp.taskMode == MODE_RISE_CROUCH) {
      // Link 4 standalone: Live kneel-to-halfkneel-v4 arrivals (prone + side + supine + W2, mirrored L/R) +
      // canonical W3/W4 half-kneel -> W4 Split Squat -> FULL QUIET STANDING across all morphologies!
      EP[ep + E_MAXSTEPS] = 260.0;
      let lead = select(-1.0, 1.0, rand() < 0.5);
      let drJ = mix(0.08, 0.16, level);
      let drAng = mix(0.06, 0.14, level);
      if (HK_ARR_N > 1 && rand() < 0.70) {
        let ai = min(HK_ARR_N - 1, i32(rand() * f32(HK_ARR_N)));
        let aOff = ai * NJ;
        let aLo = mix(0.00, 0.88, level);
        let aHi = mix(0.24, 1.00, level);
        let alpha = select(aLo + rand() * (aHi - aLo), 1.0, level > 0.78 && rand() < 0.75);
        EP[ep + E_GOALX] = lead; EP[ep + E_GOALZ] = 4.0; EP[ep + E_STARTDIST] = 3.0; EP[ep + E_METRIC] = -1.0;
        for (var j = 0; j < NJ; j++) {
          let jj = select(j, ACT_MIDX[j], lead < 0.0);
          let sg = select(1.0, ACT_MSGN[j], lead < 0.0);
          let qArr = sg * HK_ARR_Q[aOff + jj];
          let qm = mix(riseStartQ(3, lead, j), qArr, alpha);
          S[s + S_Q + j] = clamp(qm + JOINT_SEEN[j] * (rand() - 0.5) * drJ, Q_LO[j], Q_HI[j]);
        }
        pitch = mix(riseStartPitch(3), HK_ARR_PITCH[ai], alpha) + (rand() - 0.5) * drAng;
        roll = select(1.0, -1.0, lead < 0.0) * mix(0.0, HK_ARR_ROLL[ai], alpha) + (rand() - 0.5) * drAng;
      } else {
        let sLo = max(2.90, 3.60 - 0.72 * level);
        let forceW3 = rand() < 0.50 * clamp((level - 0.15) / 0.65, 0.0, 1.0);
        let sFloat = select(sLo + rand() * max(0.20, 4.30 - sLo), 3.0, forceW3);
        let sA = clamp(i32(floor(sFloat)), 2, 4);
        let sB = min(5, sA + 1);
        let bt = clamp(sFloat - f32(sA), 0.0, 1.0);
        EP[ep + E_GOALX] = lead; EP[ep + E_GOALZ] = f32(clamp(sA + 1, 3, 5)); EP[ep + E_STARTDIST] = f32(sA); EP[ep + E_METRIC] = -1.0;
        for (var j = 0; j < NJ; j++) {
          let qm = mix(riseStartQ(sA, lead, j), riseStartQ(sB, lead, j), bt);
          S[s + S_Q + j] = clamp(qm + JOINT_SEEN[j] * (rand() - 0.5) * drJ, Q_LO[j], Q_HI[j]);
        }
        if (forceW3 && rand() < 0.45) {
          let jThTrail = select(J_THIGH_L, J_THIGH_R, lead > 0.0);
          let jCfTrail = select(J_CALF_L, J_CALF_R, lead > 0.0);
          let sitT = rand() * level;
          S[s + S_Q + jThTrail] = clamp(mix(S[s + S_Q + jThTrail], 0.55, sitT), Q_LO[jThTrail], Q_HI[jThTrail]);
          S[s + S_Q + jCfTrail] = clamp(mix(S[s + S_Q + jCfTrail], 2.22, sitT), Q_LO[jCfTrail], Q_HI[jCfTrail]);
        }
        pitch = mix(riseStartPitch(sA), riseStartPitch(sB), bt) + (rand() - 0.5) * drAng;
        roll = (rand() - 0.5) * drAng;
      }
      let vJit = 0.22 * level;
      S[s + S_V0 + 3] = (rand() - 0.5) * 2.0 * vJit;
      S[s + S_V0 + 5] = (rand() - 0.5) * 2.0 * vJit;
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
  } else if (task == T_STANDUP && tp.taskMode == MODE_STANDUP_MOCAP) {
    // DeepMimic-style Real-Human Get-Up Imitation + Backward RSI (CMU 140 & 77 prone/supine/side/sit -> stand,
    // zero lifting, zero runtime clips!). Observation stays 100% pure T_STANDUP body state (no clip phase leaked!).
    let pFall = ${spec.directMuscle ? 'mix(0.06, 0.16, level)' : '0.0'};
    if (rand() < pFall || tp.poseLimit < 2u) {
      EP[ep + E_STARTDIST] = 5.0;
      EP[ep + E_MAXSTEPS] = 280.0;
      poseCrouch(s, 0.04 + rand() * 0.14);
      let fallHard = clamp(0.35 + 0.65 * level, 0.35, 1.0);
      let fDir = rand();
      if (fDir < 0.72) {
        pitch = mix(0.45, 0.68, fallHard) + rand() * mix(0.22, 0.45, fallHard);
        roll = (rand() - 0.5) * 0.22;
        S[s + S_V0 + 5] = (0.35 + rand() * 0.50) * (0.60 + 0.40 * fallHard);
        S[s + S_V0 + 0] = (0.85 + rand() * 0.90) * (0.60 + 0.40 * fallHard);
      } else {
        let sgn = select(-1.0, 1.0, rand() < 0.5);
        pitch = 0.22 + rand() * 0.28;
        roll = sgn * (mix(0.42, 0.65, fallHard) + rand() * mix(0.18, 0.35, fallHard));
        S[s + S_V0 + 3] = sgn * (0.32 + rand() * 0.45) * (0.60 + 0.40 * fallHard);
        S[s + S_V0 + 2] = -sgn * (0.80 + rand() * 0.85) * (0.60 + 0.40 * fallHard);
      }
    } else {
      // True Backward Curriculum RSI across sorted starts[0..nSt-1] (easiest near-stand -> hardest frame-0):
      // Tightly weight 65% on the active backward frontier so level cannot advance past the 1-hand single-knee
      // climb without conquering it, and zero initial velocity on 65% of frame-0 starts (25% overall) so the
      // policy rises cleanly from true static rest (flat floor or static hands-and-knees) as well as live motion!
      let nSt = i32(tp.poseLimit);
      let nClips = select(select(min(16, nSt), min(12, nSt), nSt < 220), min(2, nSt), nSt <= 120);
      let k0 = min(max(nClips * 4, 8), nSt);
      let kCap = clamp(i32(round(mix(f32(k0), f32(nSt), level))), min(max(nClips, 6), nSt), nSt);
      let fBand = max(4, min(20, nSt / 6));
      let fLo = max(0, kCap - fBand);
      var kth = select(
        min(kCap - 1, i32(rand() * f32(kCap))),
        min(kCap - 1, fLo + i32(rand() * f32(max(1, kCap - fLo)))),
        rand() < 0.65
      );
      if (level >= 0.90 && rand() < 0.30) {
        kth = nSt - nClips + min(nClips - 1, i32(rand() * f32(nClips)));
      }
      let i = i32(POSES[kth * POSE_STRIDE + PL_ORDER]);
      let left = i32(POSES[i * POSE_STRIDE + PL_LEFT]);
      let a = i * POSE_STRIDE;
      let zeroInitV = rand() < select(0.35, 0.70, kth >= nSt - nClips);
      for (var j = 0; j < NJ; j++) {
        let jit = JOINT_SEEN[j] * (rand() - 0.5) * 0.05;
        S[s + S_Q + j] = clamp(POSES[a + j] + jit, Q_LO[j], Q_HI[j]);
        S[s + S_QD + j] = select(clamp(POSES[a + PL_QD + j], -10.0, 10.0), 0.0, zeroInitV);
      }
      for (var k = 0; k < 6; k++) { S[s + S_V0 + k] = select(POSES[a + PL_V0 + k], 0.0, zeroInitV); }
      // Random world yaw composed onto clip pelvis quaternion (gravity-relative R[3,4,5] & local v0 are 100% yaw-invariant!).
      let ry = (rand() - 0.5) * 6.2831853;
      let cy2 = cos(ry * 0.5); let sy2 = sin(ry * 0.5);
      let px = POSES[a + PL_QUAT]; let py = POSES[a + PL_QUAT + 1]; let pz = POSES[a + PL_QUAT + 2]; let pw = POSES[a + PL_QUAT + 3];
      poseQuat = normalize(vec4f(cy2 * px + sy2 * pz, cy2 * py + sy2 * pw, cy2 * pz - sy2 * px, cy2 * pw - sy2 * py));
      EP[ep + E_STARTDIST] = 1.0;
      EP[ep + E_GOALX] = f32(i);
      EP[ep + E_GOALZ] = f32(i + left);
      EP[ep + E_MAXSTEPS] = min(800.0, f32(left) * 14.0 + 110.0);
      // Seed 0.13s interpolated lookahead pose into E_GOALQ/E_GOALUP for Stage-1 Motion-Tracking Teacher!
      let l0 = i; let l1 = min(i + left, i + 1);
      let lp0 = l0 * POSE_STRIDE; let lp1 = l1 * POSE_STRIDE;
      for (var j = 0; j < NJ; j++) { EP[ep + E_GOALQ + j] = mix(POSES[lp0 + j], POSES[lp1 + j], 0.65); }
      let ql0 = vec4f(POSES[lp0 + PL_QUAT], POSES[lp0 + PL_QUAT + 1], POSES[lp0 + PL_QUAT + 2], POSES[lp0 + PL_QUAT + 3]);
      var ql1 = vec4f(POSES[lp1 + PL_QUAT], POSES[lp1 + PL_QUAT + 1], POSES[lp1 + PL_QUAT + 2], POSES[lp1 + PL_QUAT + 3]);
      if (dot(ql0, ql1) < 0.0) { ql1 = -ql1; }
      let ql = normalize(mix(ql0, ql1, 0.65));
      EP[ep + E_GOALUP] = 2.0 * (ql.x * ql.y + ql.w * ql.z);
      EP[ep + E_GOALUP + 1] = 1.0 - 2.0 * (ql.x * ql.x + ql.z * ql.z);
      EP[ep + E_GOALUP + 2] = 2.0 * (ql.y * ql.z - ql.w * ql.x);
    }
  } else if (task == T_STANDUP && tp.taskMode == MODE_FLOOR_KNEEL) {
    // Stage A (dedicated Floor & Fall-Arrest -> Kneel / Half-Kneel / Crouch handoff; zero standing-balance burden!):
    EP[ep + E_MAXSTEPS] = 220.0;
    let pFall = mix(0.15, 0.22, level);
    let pProne = mix(0.00, 0.22, clamp((level - 0.05) / 0.65, 0.0, 1.0));
    let pSupine = mix(0.00, 0.20, clamp((level - 0.10) / 0.70, 0.0, 1.0));
    let rem = max(0.24, 1.0 - pFall - pProne - pSupine);
    let pQuad = rem * 0.62;
    let u = rand();
    if (u < pFall) {
      EP[ep + E_STARTDIST] = 5.0;
      poseCrouch(s, 0.04 + rand() * 0.14);
      let fallHard = clamp(0.22 + 0.78 * level, 0.22, 1.0);
      let fDir = rand();
      if (fDir < 0.72) {
        pitch = mix(0.42, 0.68, fallHard) + rand() * mix(0.20, 0.48, fallHard);
        roll = (rand() - 0.5) * 0.20;
        S[s + S_V0 + 5] = (0.30 + rand() * 0.50) * (0.55 + 0.45 * fallHard);
        S[s + S_V0 + 0] = (0.75 + rand() * 0.95) * (0.55 + 0.45 * fallHard);
      } else {
        let sgn = select(-1.0, 1.0, rand() < 0.5);
        pitch = 0.22 + rand() * 0.28;
        roll = sgn * (mix(0.40, 0.65, fallHard) + rand() * mix(0.18, 0.35, fallHard));
        S[s + S_V0 + 3] = sgn * (0.30 + rand() * 0.45) * (0.55 + 0.45 * fallHard);
        S[s + S_V0 + 2] = -sgn * (0.75 + rand() * 0.85) * (0.55 + 0.45 * fallHard);
      }
    } else if (u < pFall + pProne) {
      EP[ep + E_STARTDIST] = 3.0;
      let prMax = clamp(0.18 + 0.82 * clamp((level - 0.05) / 0.75, 0.0, 1.0), 0.18, 1.0);
      let prT = select(0.08 + rand() * max(0.10, prMax - 0.08), prMax * (0.85 + 0.15 * rand()), rand() < 0.45);
      posePronePush(s);
      for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = clamp(mix(Q_QUAD[j], S[s + S_Q + j], prT), Q_LO[j], Q_HI[j]); }
      pitch = mix(QUAD_PITCH, 1.54, prT) + (rand() - 0.5) * 0.08; roll = (rand() - 0.5) * 0.12;
    } else if (u < pFall + pProne + pSupine) {
      EP[ep + E_STARTDIST] = 4.0;
      let sideSign = select(-1.0, 1.0, rand() < 0.5);
      EP[ep + E_GOALX] = sideSign;
      let flatT = clamp(0.15 + 0.85 * clamp((level - 0.10) / 0.75, 0.0, 1.0), 0.15, 1.0);
      let supT = select(0.08 + rand() * max(0.08, flatT - 0.08), flatT * (0.85 + 0.15 * rand()), rand() < 0.45);
      poseSupine(s);
      pitch = mix(-0.65, -1.52, supT) + (rand() - 0.5) * 0.08;
      roll = sideSign * mix(1.22, 0.12, supT) + (rand() - 0.5) * 0.16;
    } else if (u < pFall + pProne + pSupine + pQuad) {
      EP[ep + E_STARTDIST] = 2.0;
      let lead = select(-1.0, 1.0, rand() < 0.5);
      let qMax = clamp(0.24 + 0.76 * clamp(level / 0.40, 0.0, 1.0), 0.24, 1.0);
      let qT = select(0.05 + rand() * max(0.15, qMax - 0.05), qMax * (0.82 + 0.18 * rand()), rand() < 0.45);
      poseQuadruped(s);
      let baseStage = select(2, 3, rand() < 0.35);
      for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = clamp(mix(riseStartQ(baseStage, lead, j), S[s + S_Q + j], qT), Q_LO[j], Q_HI[j]); }
      let armReach = clamp(qT * 2.0, 0.30, 1.0);
      S[s + S_Q + J_ARM_FWD_L] = max(S[s + S_Q + J_ARM_FWD_L], 1.35 * armReach);
      S[s + S_Q + J_ARM_FWD_R] = max(S[s + S_Q + J_ARM_FWD_R], 1.35 * armReach);
      pitch = mix(riseStartPitch(baseStage) + 0.10, QUAD_PITCH, qT) + (rand() - 0.5) * 0.08; roll = (rand() - 0.5) * 0.08;
    } else {
      EP[ep + E_STARTDIST] = 1.0;
      let sitMax = clamp(0.30 + 0.70 * clamp(level / 0.40, 0.0, 1.0), 0.30, 1.0);
      let sitT = select(0.06 + rand() * max(0.16, sitMax - 0.06), sitMax * (0.82 + 0.18 * rand()), rand() < 0.45);
      poseCrouch(s, 0.90);
      var qCrTmp: array<f32, ${spec.NJ}>;
      for (var j = 0; j < NJ; j++) { qCrTmp[j] = S[s + S_Q + j]; }
      poseSitting(s);
      for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = clamp(mix(qCrTmp[j], S[s + S_Q + j], sitT), Q_LO[j], Q_HI[j]); }
      pitch = mix(0.32, -0.22, sitT) + (rand() - 0.5) * 0.08; roll = (rand() - 0.5) * 0.08;
    }
  } else if (task == T_STANDUP && tp.taskMode == MODE_QUAD_STAND) {
    // 100%-dedicated zero-tall-kneel, zero-clamp 1-Hand Technical Standup (Turkish Get-Up) backward-RSI curriculum!
    // Marches smoothly from S8 (deep squat, 100% solved) -> S6 (1-hand tripod, 289 N foot + 88 N palm) -> S4 (side-sit,
    // 1 flat palm at 1 cm!) -> S2 (side-lying) -> S0 (flat supine), then mixes ALL 6 real floor/fall starts at L0.72..L1.00!
    EP[ep + E_MAXSTEPS] = 360.0;
    let lead = select(-1.0, 1.0, rand() < 0.5);
    let fMax = f32(Q2S_N - 1);
    let fStart = 12.2;
    let fLo = max(0.0, fStart - fStart * clamp(level / 0.78, 0.0, 1.0));
    let forceAll = level > 0.72 && rand() < 0.72 * clamp((level - 0.72) / 0.28, 0.0, 1.0);
    if (forceAll) {
      let uF = rand();
      if (uF < 0.28) {
        // Flat supine (on back)
        EP[ep + E_STARTDIST] = 4.0;
        poseSupine(s);
        pitch = -1.52 + (rand() - 0.5) * 0.10;
        roll = (rand() - 0.5) * 0.20;
      } else if (uF < 0.54) {
        // Flat prone (face down)
        EP[ep + E_STARTDIST] = 3.0;
        if (rand() < 0.65) { posePronePush(s); } else { poseProne(s); }
        pitch = 1.54 + (rand() - 0.5) * 0.10;
        roll = (rand() - 0.5) * 0.20;
      } else if (uF < 0.72) {
        // Hands & knees (flat palms, 50% tucked toes)
        EP[ep + E_STARTDIST] = 2.0;
        poseQuadruped(s);
        if (rand() < 0.50) { setLR(s, ${pair('foot_*.dorsiflex')}, 0.38); setLR(s, ${pair('ball_*.extend')}, 0.65); }
        pitch = QUAD_PITCH + (rand() - 0.5) * 0.14;
        roll = (rand() - 0.5) * 0.16;
      } else if (uF < 0.84) {
        // Sitting on ground
        EP[ep + E_STARTDIST] = 1.0;
        poseSitting(s);
        pitch = -0.22 + (rand() - 0.5) * 0.12;
        roll = (rand() - 0.5) * 0.16;
      } else {
        // Mid-fall forward/side/backward (parachute arm-catch -> 1-hand rise!)
        EP[ep + E_STARTDIST] = 5.0;
        poseCrouch(s, 0.04 + rand() * 0.14);
        let fDir = rand();
        if (fDir < 0.65) {
          pitch = 0.58 + rand() * 0.48; roll = (rand() - 0.5) * 0.24;
          S[s + S_V0 + 5] = 0.35 + rand() * 0.50; S[s + S_V0 + 0] = 0.9 + rand() * 0.9;
        } else if (fDir < 0.85) {
          pitch = -0.52 - rand() * 0.36; roll = (rand() - 0.5) * 0.24;
          S[s + S_V0 + 5] = -(0.30 + rand() * 0.38); S[s + S_V0 + 0] = -(0.8 + rand() * 0.7);
        } else {
          let sgn = select(-1.0, 1.0, rand() < 0.5);
          pitch = 0.22 + rand() * 0.28; roll = sgn * (0.52 + rand() * 0.38);
          S[s + S_V0 + 3] = sgn * (0.35 + rand() * 0.45); S[s + S_V0 + 2] = -sgn * (0.8 + rand() * 0.8);
        }
      }
    } else {
      EP[ep + E_STARTDIST] = 4.0;
      let nearEdge = rand() < 0.68;
      let fEdge = fLo + rand() * min(1.0, max(0.25, fMax - fLo));
      let fFloat = select(fLo + rand() * max(0.25, fMax - fLo), fEdge, nearEdge);
      let fA = clamp(i32(floor(fFloat)), 0, Q2S_N - 2);
      let fB = fA + 1;
      let bt = clamp(fFloat - f32(fA), 0.0, 1.0);
      for (var j = 0; j < NJ; j++) {
        let jj = select(j, ACT_MIDX[j], lead < 0.0);
        let sg = select(1.0, ACT_MSGN[j], lead < 0.0);
        S[s + S_Q + j] = clamp(sg * mix(Q2S_Q[fA * NJ + jj], Q2S_Q[fB * NJ + jj], bt) + JOINT_SEEN[j] * (rand() - 0.5) * 0.08, Q_LO[j], Q_HI[j]);
      }
      pitch = mix(Q2S_PITCH[fA], Q2S_PITCH[fB], bt) + (rand() - 0.5) * 0.08;
      roll = select(1.0, -1.0, lead < 0.0) * mix(Q2S_ROLL[fA], Q2S_ROLL[fB], bt) + (rand() - 0.5) * 0.08;
    }
  } else if (task == T_STANDUP) {
    // Pure goal-driven, zero-tall-kneel, zero-clamp, zero-arm-gap full-spectrum floor & fall-arrest curriculum:
    // L0.00..L0.78 smoothly walks backward down TWO 100% physically grounded ladders simultaneously:
    //   1) BEAR_FROG (crouch -> deep squat -> loaded frog squat -> frog squat -> tucked pike -> bear pike -> quad -> prone push -> flat prone)
    //   2) SHIN128 (high lunge -> mid lunge -> low lunge -> shin-box 1-hand push-off -> side-prop right palm -> flat supine, L/R mirrored)
    // plus mid-fall parachute catch & half-kneel/sit anchors; L0.72..L1.00 transitions to 85% pure real un-interpolated floor & fall starts!
    EP[ep + E_MAXSTEPS] = 360.0;
    let pRealFloor = clamp((level - 0.72) / 0.28, 0.0, 0.85);
    if (rand() < pRealFloor) {
      let uF = rand();
      if (uF < 0.22) {
        // Flat supine (on back)
        EP[ep + E_STARTDIST] = 4.0;
        poseSupine(s);
        pitch = -1.52 + (rand() - 0.5) * 0.12;
        roll = (rand() - 0.5) * 0.24;
      } else if (uF < 0.44) {
        // Flat prone (face down)
        EP[ep + E_STARTDIST] = 3.0;
        if (rand() < 0.55) { posePronePush(s); } else { poseProne(s); }
        pitch = 1.54 + (rand() - 0.5) * 0.12;
        roll = (rand() - 0.5) * 0.22;
      } else if (uF < 0.58) {
        // Side-lying (left or right side)
        EP[ep + E_STARTDIST] = 4.0;
        let sideSign = select(-1.0, 1.0, rand() < 0.5);
        poseSupine(s);
        pitch = -0.35 + (rand() - 0.5) * 0.45;
        roll = sideSign * (1.35 + (rand() - 0.5) * 0.24);
      } else if (uF < 0.74) {
        // Hands & knees (flat palms, tucked or flat toes, plus real floor-to-quad arrival poses)
        EP[ep + E_STARTDIST] = 2.0;
        if (Q2K_ARR_N > 1 && rand() < 0.45) {
          let ai = min(Q2K_ARR_N - 1, i32(rand() * f32(Q2K_ARR_N)));
          let aOff = ai * NJ;
          for (var j = 0; j < NJ; j++) { S[s + S_Q + j] = clamp(Q2K_ARR_Q[aOff + j] + JOINT_SEEN[j] * (rand() - 0.5) * 0.08, Q_LO[j], Q_HI[j]); }
          pitch = Q2K_ARR_PITCH[ai] + (rand() - 0.5) * 0.10;
          roll = Q2K_ARR_ROLL[ai] + (rand() - 0.5) * 0.10;
        } else {
          poseQuadruped(s);
          if (rand() < 0.65) { setLR(s, ${pair('foot_*.dorsiflex')}, 0.38); setLR(s, ${pair('ball_*.extend')}, 0.68); }
          pitch = QUAD_PITCH + (rand() - 0.5) * 0.12;
          roll = (rand() - 0.5) * 0.14;
        }
      } else if (uF < 0.86) {
        // Sitting on ground
        EP[ep + E_STARTDIST] = 1.0;
        poseSitting(s);
        pitch = -0.22 + (rand() - 0.5) * 0.14;
        roll = (rand() - 0.5) * 0.18;
      } else {
        // Full-speed mid-fall (forward, backward, sideways — free arms parachute catch -> stand!)
        EP[ep + E_STARTDIST] = 5.0;
        poseCrouch(s, 0.04 + rand() * 0.14);
        let fDir = rand();
        if (fDir < 0.60) {
          pitch = 0.56 + rand() * 0.54; roll = (rand() - 0.5) * 0.24;
          S[s + S_V0 + 5] = 0.35 + rand() * 0.50; S[s + S_V0 + 0] = 0.85 + rand() * 0.95;
        } else if (fDir < 0.82) {
          pitch = -0.52 - rand() * 0.40; roll = (rand() - 0.5) * 0.24;
          S[s + S_V0 + 5] = -(0.30 + rand() * 0.40); S[s + S_V0 + 0] = -(0.75 + rand() * 0.75);
        } else {
          let sgn = select(-1.0, 1.0, rand() < 0.5);
          pitch = 0.20 + rand() * 0.30; roll = sgn * (0.50 + rand() * 0.42);
          S[s + S_V0 + 3] = sgn * (0.35 + rand() * 0.45); S[s + S_V0 + 2] = -sgn * (0.80 + rand() * 0.80);
        }
      }
    } else {
      let pFall = mix(0.06, 0.16, level);
      let pBear = 0.38;
      let pShin = 0.38;
      let u = rand();
      if (u < pFall) {
        EP[ep + E_STARTDIST] = 5.0;
        poseCrouch(s, 0.04 + rand() * 0.14);
        let fallHard = clamp(0.18 + 0.82 * level, 0.18, 1.0);
        let fDir = rand();
        if (fDir < 0.65) {
          pitch = mix(0.36, 0.64, fallHard) + rand() * mix(0.20, 0.52, fallHard);
          roll = (rand() - 0.5) * 0.24;
          S[s + S_V0 + 5] = (0.28 + rand() * 0.50) * (0.50 + 0.50 * fallHard);
          S[s + S_V0 + 0] = (0.75 + rand() * 0.95) * (0.50 + 0.50 * fallHard);
        } else if (fDir < 0.85) {
          pitch = -mix(0.34, 0.56, fallHard) - rand() * mix(0.18, 0.40, fallHard);
          roll = (rand() - 0.5) * 0.24;
          S[s + S_V0 + 5] = -(0.26 + rand() * 0.38) * (0.50 + 0.50 * fallHard);
          S[s + S_V0 + 0] = -(0.65 + rand() * 0.75) * (0.50 + 0.50 * fallHard);
        } else {
          let sgn = select(-1.0, 1.0, rand() < 0.5);
          pitch = 0.18 + rand() * 0.28;
          roll = sgn * (mix(0.34, 0.56, fallHard) + rand() * mix(0.18, 0.40, fallHard));
          S[s + S_V0 + 3] = sgn * (0.28 + rand() * 0.46) * (0.50 + 0.50 * fallHard);
          S[s + S_V0 + 2] = -sgn * (0.75 + rand() * 0.75) * (0.50 + 0.50 * fallHard);
        }
      } else if (u < pFall + pBear) {
        // ONEHAND_HK ladder (12..0, L/R mirrored): W4 split squat(12) -> W3 half-kneel(11) -> 1-hand single-knee climb(4..10) -> roll-step(3) -> quad(2) -> prone push(1) -> flat prone(0).
        let lead = select(-1.0, 1.0, rand() < 0.5);
        let bMax = f32(BEAR_N - 1);
        let bStart = bMax - 1.5; // 10.5 (OH8_p022..OH10_W4) at L0.00 -> 0.0 (B_prone) at L0.78!
        let fLo = max(0.0, bStart * (1.0 - clamp(level / 0.78, 0.0, 1.0)));
        let fFloat = select(fLo + rand() * max(0.25, bMax - fLo), fLo + rand() * min(1.2, max(0.25, bMax - fLo)), rand() < 0.58);
        let fA = clamp(i32(floor(fFloat)), 0, BEAR_N - 2);
        let fB = fA + 1;
        let bt = clamp(fFloat - f32(fA), 0.0, 1.0);
        EP[ep + E_STARTDIST] = select(2.0, 3.0, fFloat < 1.6);
        let oA = fA * NJ; let oB = fB * NJ;
        for (var j = 0; j < NJ; j++) {
          let jj = select(j, ACT_MIDX[j], lead < 0.0);
          let sg = select(1.0, ACT_MSGN[j], lead < 0.0);
          S[s + S_Q + j] = clamp(sg * mix(BEAR_Q[oA + jj], BEAR_Q[oB + jj], bt) + JOINT_SEEN[j] * (rand() - 0.5) * 0.07, Q_LO[j], Q_HI[j]);
        }
        pitch = mix(BEAR_PITCH[fA], BEAR_PITCH[fB], bt) + (rand() - 0.5) * 0.07;
        roll = select(1.0, -1.0, lead < 0.0) * mix(BEAR_ROLL[fA], BEAR_ROLL[fB], bt) + (rand() - 0.5) * 0.08;
      } else if (u < pFall + pBear + pShin) {
        // SHIN128 ladder (6..0, L/R mirrored): high lunge(5..6) -> mid lunge(4) -> low lunge(3) -> shin-box 1-hand push-off(2) -> side-prop right palm(1) -> flat supine(0).
        let lead = select(-1.0, 1.0, rand() < 0.5);
        let sMax = f32(SHIN128_N - 1);
        let sStart = sMax - 1.0; // 5.0 (128_10_f5) at L0.00 -> 0.0 (flat supine f0) at L0.78!
        let fLo = max(0.0, sStart * (1.0 - clamp(level / 0.78, 0.0, 1.0)));
        let fFloat = select(fLo + rand() * max(0.20, sMax - fLo), fLo + rand() * min(1.0, max(0.20, sMax - fLo)), rand() < 0.58);
        let fA = clamp(i32(floor(fFloat)), 0, SHIN128_N - 2);
        let fB = fA + 1;
        let bt = clamp(fFloat - f32(fA), 0.0, 1.0);
        EP[ep + E_STARTDIST] = select(1.0, 4.0, fFloat < 1.6);
        let oA = fA * NJ; let oB = fB * NJ;
        for (var j = 0; j < NJ; j++) {
          let jj = select(j, ACT_MIDX[j], lead < 0.0);
          let sg = select(1.0, ACT_MSGN[j], lead < 0.0);
          S[s + S_Q + j] = clamp(sg * mix(SHIN128_Q[oA + jj], SHIN128_Q[oB + jj], bt) + JOINT_SEEN[j] * (rand() - 0.5) * 0.08, Q_LO[j], Q_HI[j]);
        }
        pitch = mix(SHIN128_PITCH[fA], SHIN128_PITCH[fB], bt) + (rand() - 0.5) * 0.08;
        roll = select(1.0, -1.0, lead < 0.0) * mix(SHIN128_ROLL[fA], SHIN128_ROLL[fB], bt) + (rand() - 0.5) * 0.10;
      } else if (rand() < 0.45 && level > 0.25) {
        // Seated anchor: smoothly bridges SHIN128_f2 (shin-box) <-> canonical poseSitting as level rises!
        EP[ep + E_STARTDIST] = 1.0;
        let lead = select(-1.0, 1.0, rand() < 0.5);
        let sitT = clamp((level - 0.25) / 0.50, 0.10, 1.0) * (0.40 + 0.60 * rand());
        poseSitting(s);
        let o2 = 2 * NJ;
        for (var j = 0; j < NJ; j++) {
          let jj = select(j, ACT_MIDX[j], lead < 0.0);
          let sg = select(1.0, ACT_MSGN[j], lead < 0.0);
          S[s + S_Q + j] = clamp(mix(sg * SHIN128_Q[o2 + jj], S[s + S_Q + j], sitT) + JOINT_SEEN[j] * (rand() - 0.5) * 0.06, Q_LO[j], Q_HI[j]);
        }
        pitch = mix(SHIN128_PITCH[2], -0.22, sitT) + (rand() - 0.5) * 0.08;
        roll = select(1.0, -1.0, lead < 0.0) * mix(SHIN128_ROLL[2], 0.0, sitT) + (rand() - 0.5) * 0.10;
      } else if (rand() < 0.55) {
        EP[ep + E_STARTDIST] = 0.6;
        let lead = select(-1.0, 1.0, rand() < 0.5);
        let sF = 3.0 + rand() * 0.95;
        let sA = 3;
        let bt = clamp(sF - 3.0, 0.0, 1.0);
        for (var j = 0; j < NJ; j++) {
          S[s + S_Q + j] = clamp(mix(riseStartQ(sA, lead, j), riseStartQ(sA + 1, lead, j), bt) + JOINT_SEEN[j] * (rand() - 0.5) * 0.06, Q_LO[j], Q_HI[j]);
        }
        pitch = mix(riseStartPitch(sA), riseStartPitch(sA + 1), bt) + (rand() - 0.5) * 0.06;
        roll = (rand() - 0.5) * 0.12;
      } else {
        EP[ep + E_STARTDIST] = 0.0;
        let depth = 0.30 + rand() * 0.70;
        poseCrouch(s, depth);
        pitch = 0.27 * clamp((depth - 0.30) / 0.30, 0.0, 1.0);
      }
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
      // Clean non-contradictory 30 / 25 / 25 / 20 standing curriculum so L climbs smoothly to L1.00:
      //   30% pure calm flat standing (zero shoves/slope/roll/velocity -> motionless 15+ s quiet stand across all genomes)
      //   25% static hill / steep bow-sheer slopes (±8.5 deg uphill/downhill/cross + gentle harbor swell)
      //   25% rolling ship deck swells (real hull-frame C_GRAV ±11.5 deg roll, ±7 deg pitch, heave)
      //   20% walk-to-stop braking + shoves (post-deceleration split stride + multi-directional nudges)
      let scU = rand();
      if (scU < 0.30) {
        EP[ep + E_PUSHMAX] = 0.0; EP[ep + E_PUSHNEXT] = 9999.0;
      } else if (scU < 0.55) {
        let sAmp = 0.150 * level; // up to ±8.5 deg uphill/downhill/cross-slope (covers Niña's 6.6 deg bow sheer with margin!)
        EP[ep + E_PREVP] = (rand() - 0.5) * 2.0 * sAmp;
        EP[ep + E_PREVP + 1] = (rand() - 0.5) * 2.0 * sAmp;
        if (level > 0.25 && rand() < 0.50) {
          EP[ep + E_PREVP + 3] = 0.016 + rand() * 0.020;
          EP[ep + E_PREVP + 4] = rand() * 6.283;
          EP[ep + E_PREVP + 5] = (0.015 + 0.040 * rand()) * level; // gentle harbor roll on bow sheer
          EP[ep + E_PREVP + 6] = (0.015 + 0.030 * rand()) * level;
        }
        EP[ep + E_PUSHMAX] = 15.0 + 70.0 * level; EP[ep + E_PUSHNEXT] = 90.0 + floor(rand() * 90.0);
      } else if (scU < 0.80) {
        EP[ep + E_PREVP + 3] = 0.016 + rand() * 0.024; // sea wave rad/tick (~0.13..0.32 Hz)
        EP[ep + E_PREVP + 4] = rand() * 6.283;
        EP[ep + E_PREVP + 5] = (0.035 + 0.165 * rand()) * level; // ±2..11.5 deg real C_GRAV ship roll
        EP[ep + E_PREVP + 6] = (0.025 + 0.095 * rand()) * level; // ±1.5..7 deg real C_GRAV ship pitch
        EP[ep + E_PUSHMAX] = 15.0 + 80.0 * level; EP[ep + E_PUSHNEXT] = 85.0 + floor(rand() * 90.0);
      } else {
        if (level > 0.10) {
          let vFwd = (0.20 + 0.85 * rand()) * level * bioFroude;
          let vLat = (rand() - 0.5) * 0.45 * level * bioFroude;
          S[s + S_V0 + 5] = vFwd; S[s + S_V0 + 3] = vLat;
          let sd = select(-1.0, 1.0, rand() < 0.5);
          S[s + S_Q + J_THIGH_L] += sd * 0.28 * level; S[s + S_Q + J_THIGH_R] -= sd * 0.28 * level;
          S[s + S_Q + J_CALF_L] += max(0.0, sd) * 0.30 * level; S[s + S_Q + J_CALF_R] += max(0.0, -sd) * 0.30 * level;
          S[s + S_Q + J_ARM_FWD_L] -= sd * 0.20 * level; S[s + S_Q + J_ARM_FWD_R] += sd * 0.20 * level;
          pitch += 0.04 * level;
          roll += (rand() - 0.5) * 0.08 * level;
        }
        EP[ep + E_PUSHMAX] = 25.0 + 145.0 * level; EP[ep + E_PUSHNEXT] = 60.0 + floor(rand() * 80.0);
      }
    }
  } else {
    poseCrouch(s, rand() * 0.06);
    pitch = (rand() - 0.5) * 0.04; roll = (rand() - 0.5) * 0.04;
    goalDist = 30.0; goalSpread = 0.15 + 1.40 * level;
    if (tp.taskMode == MODE_RUN || tp.taskMode == MODE_SPRINT) {
      let isSp = tp.taskMode == MODE_SPRINT;
      // Run: smooth 1.45..5.2 m/s jog/run ramp. Sprint: overlaps Run at L0 (2.5..3.4 m/s) and ramps to 4.5..8.5 m/s!
      let spd = select(
        mix(1.45 + 0.65 * rand(), 1.80 + 3.40 * rand(), level),
        mix(2.50 + 0.90 * rand(), 4.50 + 4.00 * rand(), level),
        isSp
      );
      EP[ep + E_SPEED] = spd;
      goalSpread = select(0.12 + 1.05 * level, 0.08 + 0.65 * level, isSp);
      if (KIN_REF_W > 0.0 && rand() < 0.35 * max(0.3, level)) {
        let p = min(KIN_PHASES - 1, i32(rand() * f32(KIN_PHASES)));
        let base = p * KIN_NJ;
        let qdScale = clamp(spd / 2.8, 0.55, select(1.35, 1.85, isSp));
        for (var k = 0; k < KIN_NJ; k++) {
          let j = KIN_J[k];
          S[s + S_Q + j] = clamp(KIN_RUN_Q[base + k] + (rand() - 0.5) * 0.04, Q_LO[j], Q_HI[j]);
          S[s + S_QD + j] = clamp(KIN_RUN_QD[base + k] * qdScale, -10.0, 10.0);
        }
        pitch = clamp(KIN_RUN_PITCH[p] + select(0.0, 0.08 * level, isSp), -0.10, 0.32) + (rand() - 0.5) * 0.04;
        S[s + S_V0 + 5] = spd * select(0.78, 0.62, isSp);
      } else {
        let sd = select(-1.0, 1.0, rand() < 0.5);
        S[s + S_Q + J_THIGH_L] += sd * select(0.04, 0.08 + 0.16 * level, isSp); S[s + S_Q + J_THIGH_R] -= sd * select(0.04, 0.08 + 0.16 * level, isSp);
        if (isSp) {
          // 45% standing-start acceleration (0 -> 6.5 m/s drive phase) + 55% rolling/flying sprint starts
          // so one pure-muscle sprinter both accelerates cleanly from rest AND sustains explosive top speed!
          if (rand() < 0.45) {
            S[s + S_Q + J_CALF_L] += max(0.0, sd) * 0.20; S[s + S_Q + J_CALF_R] += max(0.0, -sd) * 0.20;
            pitch = 0.04 + (rand() - 0.5) * 0.04;
            S[s + S_V0 + 5] = rand() * 0.45;
          } else {
            S[s + S_Q + J_CALF_L] += max(0.0, sd) * 0.35 * level; S[s + S_Q + J_CALF_R] += max(0.0, -sd) * 0.35 * level;
            S[s + S_Q + J_ARM_FWD_L] -= sd * 0.25 * level; S[s + S_Q + J_ARM_FWD_R] += sd * 0.25 * level;
            pitch = 0.05 + 0.10 * level + (rand() - 0.5) * 0.04;
            S[s + S_V0 + 5] = spd * 0.55;
          }
        }
      }
      if (rand() >= 0.35) {
        if (level > 0.45 && rand() < 0.30 * clamp((level - 0.45) / 0.45, 0.0, 1.0)) {
          let sAmp = select(0.095, 0.065, isSp) * level; // gentle hills/decks for running & sprinting
          EP[ep + E_SLOPEX] = (rand() - 0.5) * 2.0 * sAmp;
          EP[ep + E_SLOPEZ] = (rand() - 0.5) * 2.0 * sAmp;
        }
        EP[ep + E_PUSHMAX] = select(65.0, 50.0, isSp) * level; EP[ep + E_PUSHNEXT] = 90.0 + floor(rand() * 80.0);
      } else {
        EP[ep + E_PUSHMAX] = 0.0; EP[ep + E_PUSHNEXT] = 9999.0;
      }
    } else if (tp.taskMode == MODE_CARRY) {
      for (var j = 0; j < NJ; j++) { if (UPPER_JOINT[j] > 0.5) { S[s + S_Q + j] = ACT_Q[ACT_CARRY * NJ + j]; } }
      EP[ep + E_SPEED] = 0.45 + rand() * (0.35 + 0.45 * level);
      EP[ep + E_PREVP + 7] = 60.0 + 130.0 * level; // 6..19.4 kg real crate weight in hands!
      if (rand() >= 0.35) {
        if (level > 0.45 && rand() < 0.30 * clamp((level - 0.45) / 0.45, 0.0, 1.0)) {
          let sAmp = 0.085 * level;
          EP[ep + E_SLOPEX] = (rand() - 0.5) * 2.0 * sAmp;
          EP[ep + E_SLOPEZ] = (rand() - 0.5) * 2.0 * sAmp;
        }
        EP[ep + E_PUSHMAX] = 55.0 * level; EP[ep + E_PUSHNEXT] = 90.0 + floor(rand() * 80.0);
      } else {
        EP[ep + E_PUSHMAX] = 0.0; EP[ep + E_PUSHNEXT] = 9999.0;
      }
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
      if (rand() >= 0.35) {
        if (level > 0.40 && rand() < 0.35 * clamp((level - 0.40) / 0.45, 0.0, 1.0)) {
          let sAmp = 0.095 * level; // up to ~5.4 deg hills/ramps
          EP[ep + E_SLOPEX] = (rand() - 0.5) * 2.0 * sAmp;
          EP[ep + E_SLOPEZ] = (rand() - 0.5) * 2.0 * sAmp;
        }
        EP[ep + E_PUSHMAX] = 75.0 * level; EP[ep + E_PUSHNEXT] = 80.0 + floor(rand() * 80.0);
      } else {
        EP[ep + E_PUSHMAX] = 0.0; EP[ep + E_PUSHNEXT] = 9999.0;
      }
    }
  }
  // Froude-scale locomotion target speed by sqrt(stature) so children & tall adults share identical dynamical similarity!
  if (task == T_DRAG || task == T_CRAWL || task == T_WALK) {
    EP[ep + E_SPEED] *= bioFroude;
  }
  let yaw = (rand() - 0.5) * 6.28;
  let cy = cos(yaw * 0.5); let sy = sin(yaw * 0.5); let cp = cos(pitch * 0.5); let sp = sin(pitch * 0.5); let cr = cos(roll * 0.5); let sr = sin(roll * 0.5);
  var q = normalize(vec4f(cy * sp * cr + sy * cp * sr, sy * cp * cr - cy * sp * sr, cy * cp * sr - sy * sp * cr, cy * cp * cr + sy * sp * sr));
  if (task == T_POSE || (task == T_STANDUP && tp.taskMode == MODE_STANDUP_MOCAP && EP[ep + E_STARTDIST] < 4.5)) { q = normalize(poseQuat); }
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
      // Ship rail / market counter scaled by actor stature so children & tall adults meet it at waist height!
      EP[ep + E_HASGOAL] = 1.0; EP[ep + E_GOALX] = f.x * 0.34 * bioStEst; EP[ep + E_GOALZ] = f.y * 0.34 * bioStEst;
      EP[ep + E_PREVP] = -f.x; EP[ep + E_PREVP + 1] = -f.y; EP[ep + E_PREVP + 2] = (0.94 + rand() * 0.10) * bioStEst;
    } else if (sub == 2) {
      // Vertical mast/shroud scaled by actor stature!
      EP[ep + E_HASGOAL] = 1.0; EP[ep + E_GOALX] = (f.x * 0.30 + lat.x * 0.08) * bioStEst; EP[ep + E_GOALZ] = (f.y * 0.30 + lat.y * 0.08) * bioStEst;
      EP[ep + E_PREVP] = -f.x; EP[ep + E_PREVP + 1] = -f.y; EP[ep + E_PREVP + 2] = (0.08 + rand() * 0.10) * bioStEst;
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
  let actorW = max(EP[ep + E_MBHEAD + MB_H_WEIGHT], 10.0);
  let actorStandY = max(EP[ep + E_MBHEAD + MB_H_STAND_Y], 0.35);
  let actorStandHead = max(EP[ep + E_MBHEAD + MB_H_STAND_HEAD], 0.65);
  let actorSt = max(EP[ep + E_MBHEAD + MB_H_STATURE], 0.35);
  let actorStr = max(EP[ep + E_MBHEAD + MB_H_STRENGTH_RATIO], 0.10);
  let actorArmAbd = EP[ep + E_MBHEAD + MB_H_ARM_ABD];
  let actorCapScale = actorStr * actorSt;
  let actorThighLen = THIGH_LEN * actorSt;
  let actorFlatBallDy = FLAT_BALL_DY * actorSt;
  let pos = ob3(o + O_POS);
  let sl = episodeSlope(ep);
  let groundAt = sl.x * pos.x + sl.y * pos.z;
  let gUp = -normalize(episodeGravity(ep));
  let up = O[o + O_R + 1] * gUp.x + O[o + O_R + 4] * gUp.y + O[o + O_R + 7] * gUp.z;
  let faceDown = -O[o + O_R + 5];
  let pelvisH = pos.y - groundAt;
  let thoraxH = O[o + O_PW + B_THORAX * 3 + 1] - groundAt; let headH = O[o + O_PW + B_HEAD * 3 + 1] - groundAt;
  let cv = ob3(o + O_COMV);
  let spd = length(cv.xz);
  let footF = O[o + O_F] + O[o + O_F + 1]; let palmF = O[o + O_F + 2] + O[o + O_F + 3];
  let backF = O[o + O_F + 4]; let otherF = O[o + O_F + 5];
  let selfArmEx = max(0.0, O[o + O_SELF_ARM] / actorW - 0.08);
  let selfArmPen = 0.35 * selfArmEx / (0.12 + selfArmEx);
  var effort = 0.0; var legN = 0.0; var qdN = 0.0; var qdBody = 0.0; var rate = 0.0; var limN = 0.0; var nSeen = 0.0;
  for (var j = 0; j < NJ; j++) {
    let seen = JOINT_SEEN[j];
    let t = clamp(O[o + O_TAU + j] / (TEACH_CAP[j] * actorCapScale), -2.0, 2.0); effort += t * t; legN += LEG_JOINT[j] * t * t;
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
  // UNIVERSAL HUMAN PHYSIOLOGY CORE (computed ONCE and applied across EVERY task — zero per-task omissions!):
  // Volume-weighted muscle ATP cost (metab), mean squared fiber fatigue, and real mechanical joint work (|tau * qd|).
  var metab = 0.0; var fatigue = 0.0; var mechW = 0.0;
  let sAct0 = e * ST + S_ACT;
  for (var g = 0; g < NG; g++) { let a = S[sAct0 + g]; let a2 = a * a; metab += GROUP_VOL[g] * a2; fatigue += a2; }
  fatigue /= f32(NG);
  for (var j = 0; j < NJ; j++) { mechW += abs(O[o + O_TAU + j] * O[o + O_QD + j]); }
  let mechWn = min(2.5, mechW / (actorW * actorSt));
  // Common costs: muscle effort, minimum-jerk command smoothness, joints pressed into their end stops, and weight on backs of hands.
  var pen = 0.25 * effort + 1.10 * rate + 2.0 * min(1.0, limN) + 0.01 * stiff + 0.5 * min(1.0, backF / (0.08 * actorW));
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
  // Active world-space vestibulo-ocular head intent (replaces rigid zero-angle neck pinning!):
  // Rewards keeping the head naturally level with the world horizon, smooth/steady in world space,
  // and looking toward the current movement/action target (gdir) so the neck counter-tilts against
  // torso lean/deck roll and turns into corners instead of staring rigidly like a mannequin.
  let headRightW = vec3f(O[o + O_HR], O[o + O_HR + 3], O[o + O_HR + 6]);
  let headUpW = vec3f(O[o + O_HR + 1], O[o + O_HR + 4], O[o + O_HR + 7]);
  let headFwdW = vec3f(O[o + O_HR + 2], O[o + O_HR + 5], O[o + O_HR + 8]);
  let headW = vec3f(O[o + O_HW], O[o + O_HW + 1], O[o + O_HW + 2]);
  let hfLen = max(length(headFwdW.xz), 1e-4);
  let headHoriz = headFwdW.xz / hfLen;
  let headLookGoal = clamp(dot(headHoriz, gdir), 0.0, 1.0);
  // Real human vestibulo-collic stabilization: keep the inter-pupillary line level with the world horizon
  // (headRightW.y -> 0, sharp Gaussian so 14-19 deg bobblehead roll loses 65-85% instead of flat cos(18)=0.95)
  // and damp world-space angular velocity (retinal slip) so the neck actively counter-tilts against torso sway.
  let headRollLevel = exp(-18.0 * headRightW.y * headRightW.y);
  let headSteady = exp(-1.20 * dot(headW, headW));
  let headLevelHoriz = clamp(headUpW.y, 0.0, 1.0) * headRollLevel * exp(-6.0 * (headFwdW.y + 0.03) * (headFwdW.y + 0.03));
  let headLevelPath = clamp(headUpW.y, 0.0, 1.0) * headRollLevel * exp(-6.0 * (headFwdW.y + 0.04) * (headFwdW.y + 0.04));
  var r = 0.0; var fell = false;
  if (task == T_DRAG) {
    let face = clamp(faceDown, 0.0, 1.0);
    // Paid only for travelling toward the goal face down (nothing for lying still); more when the palms carry it.
    let dragGaze = 0.14 * headLookGoal * headRollLevel * face + 0.08 * headSteady * face;
    r = 2.0 * clamp(toward / speed, -0.3, 1.0) * face * (1.0 + 0.25 * palms) + dragGaze - 0.5 * min(1.0, legN * 3.0);
    pen += 0.05 * qdN + (0.65 * metab + 0.25 * fatigue + 0.30 * mechWn) * METAB_SCALE;
    EP[ep + E_METRIC] += toward; EP[ep + E_METRICN] += 1.0;
  } else if (task == T_CRAWL) {
    let face = clamp((faceDown - 0.2) / 0.5, 0.0, 1.0);
    let hT = actorThighLen + 0.03 * actorSt;
    let rH = clamp((pelvisH - 0.13 * actorSt) / (hT - 0.13 * actorSt), 0.0, 1.0) - clamp((pelvisH - hT - 0.08 * actorSt) / (0.15 * actorSt), 0.0, 1.0);
    let tH = clamp((thoraxH - 0.13 * actorSt) / (hT - 0.13 * actorSt), 0.0, 1.0) - clamp((thoraxH - hT - 0.12 * actorSt) / (0.15 * actorSt), 0.0, 1.0);
    let lv = (pelvisH - thoraxH) / (0.10 * actorSt);
    let kneeL = ob3(o + O_PW + B_KNEE_L * 3); let kneeR = ob3(o + O_PW + B_KNEE_R * 3);
    let kneeLow = clamp(1.0 - (max(kneeL.y, kneeR.y) - 0.12 * actorSt) / (0.15 * actorSt), 0.0, 1.0);
    let headUp = clamp((headH - thoraxH + 0.05 * actorSt) / (0.15 * actorSt), 0.0, 1.0);
    let hx = vec2f(O[o + O_R + 1], O[o + O_R + 7]); let hn = length(hx);
    let heading = clamp(dot(hx, gdir) / max(hn, 1e-4), 0.0, 1.0);
    let hdir = hx / max(hn, 1e-4);
    let handLp = ob3(o + O_PW + B_HAND_L * 3); let handRp = ob3(o + O_PW + B_HAND_R * 3);
    let hShL = dot((handLp - ob3(o + O_PW + B_SHOULDER_L * 3)).xz, hdir);
    let hShR = dot((handRp - ob3(o + O_PW + B_SHOULDER_R * 3)).xz, hdir);
    let handUnder = 0.5 * (clamp((hShL + 0.28 * actorSt) / (0.16 * actorSt), 0.0, 1.0) + clamp((hShR + 0.28 * actorSt) / (0.16 * actorSt), 0.0, 1.0));
    let posture = max(0.0, rH) * max(0.0, tH) * exp(-lv * lv) * kneeLow * (0.5 + 0.5 * headUp) * (0.45 + 0.55 * handUnder);
    let heelL = handLp.y < 0.045 * actorSt; let heelR = handRp.y < 0.045 * actorSt;
    let downL = clamp((0.065 * actorSt - O[o + O_PW + B_TIP_L * 3 + 1]) / (0.02 * actorSt), 0.0, 1.0); let downR = clamp((0.065 * actorSt - O[o + O_PW + B_TIP_R * 3 + 1]) / (0.02 * actorSt), 0.0, 1.0);
    let flatL = select(0.0, downL, palmL && heelL); let flatR = select(0.0, downR, palmR && heelR);
    let flat = 0.5 * (flatL + flatR);
    let kL = length((kneeL - pos).xz) / actorSt; let kR = length((kneeR - pos).xz) / actorSt;
    let tuck = 0.5 * (clamp(1.0 - (kL - 0.42) / 0.22, 0.0, 1.0) + clamp(1.0 - (kR - 0.42) / 0.22, 0.0, 1.0));
    let ahead = dot(cv.xz, hdir); let sideways = abs(cv.x * hdir.y - cv.z * hdir.x);
    let handLead = dot((handLp - handRp).xz, hdir) / actorSt;
    let kneeLead = dot((kneeL - kneeR).xz, hdir) / actorSt;
    // UNIVERSAL LONG-STRIDE DISCRETE-SWING GAIT LAW (identical physical principle to T_WALK!):
    // Slow 2.5 s symmetry EMA (0.992) allows unhurried 0.4-0.6 s alternating human reaches, and discrete touchdown
    // payout (airScale^3 * passLen^2) pays ~25x more for a long deliberate 32-38 cm alternating hand/knee stride
    // than for frantic 4 Hz micro-chopping!
    EP[ep + E_PREVP + 1] = 0.992 * EP[ep + E_PREVP + 1] + 0.008 * handLead;
    EP[ep + E_PREVP + 2] = 0.992 * EP[ep + E_PREVP + 2] + 0.008 * kneeLead;
    let oneSided = (0.35 * min(1.0, abs(EP[ep + E_PREVP + 1]) / 0.16) + 0.25 * min(1.0, abs(EP[ep + E_PREVP + 2]) / 0.16)) * posture;
    let taking = 1.0 - 0.75 * max(min(1.0, abs(EP[ep + E_PREVP + 1]) / 0.18), 0.6 * min(1.0, abs(EP[ep + E_PREVP + 2]) / 0.18));
    let bothUp = select(0.0, 0.40, !palmL && !palmR) * posture;
    let moveFrac = clamp(ahead / max(speed, 0.25), 0.0, 1.0) * heading;
    var stepR = 0.0;
    if (palmL) {
      if (EP[ep + E_AIRL] >= 6.0) {
        let airSec = EP[ep + E_AIRL] * 0.02;
        let alt = select(0.15, 1.0, EP[ep + E_PREVP] <= 0.0);
        let aNorm = clamp((airSec - 0.08) / 0.32, 0.0, 1.15);
        let airScale = (0.12 * aNorm + 0.88 * aNorm * aNorm) * clamp(1.0 - max(0.0, airSec - 0.75) / 0.25, 0.0, 1.0);
        let passRaw = clamp((handLead - 0.06) / 0.30, 0.0, 1.15);
        let passLen = 0.18 * passRaw + 0.82 * passRaw * passRaw;
        if (alt > 0.5) {
          let pL = EP[ep + E_PREVP + 3];
          let cL = clamp(max(0.0, handLead), 0.0, 0.55);
          EP[ep + E_PREVP + 3] = select(0.65 * pL + 0.35 * cL, cL, pL <= 0.001);
        }
        let oppKnee = clamp(-kneeLead / 0.22, 0.0, 1.0);
        let clrR = clamp((EP[ep + E_PREVP + 4] - 0.03) / 0.06, 0.0, 1.0);
        stepR += alt * airScale * passLen * (12.0 + 4.5 * oppKnee + 1.4 * flatL + 0.8 * clrR) * moveFrac * taking * posture * face;
        if (handLead > 0.06) { EP[ep + E_PREVP] = 1.0; }
      }
      EP[ep + E_AIRL] = 0.0; EP[ep + E_PREVP + 4] = 0.0;
    } else {
      EP[ep + E_AIRL] += 1.0;
      EP[ep + E_PREVP + 4] = max(EP[ep + E_PREVP + 4], handLp.y);
    }
    if (palmR) {
      if (EP[ep + E_AIRR] >= 6.0) {
        let airSec = EP[ep + E_AIRR] * 0.02;
        let alt = select(0.15, 1.0, EP[ep + E_PREVP] >= 0.0);
        let aNorm = clamp((airSec - 0.08) / 0.32, 0.0, 1.15);
        let airScale = (0.12 * aNorm + 0.88 * aNorm * aNorm) * clamp(1.0 - max(0.0, airSec - 0.75) / 0.25, 0.0, 1.0);
        let passRaw = clamp((-handLead - 0.06) / 0.30, 0.0, 1.15);
        let passLen = 0.18 * passRaw + 0.82 * passRaw * passRaw;
        if (alt > 0.5) {
          let pL = EP[ep + E_PREVP + 3];
          let cL = clamp(max(0.0, -handLead), 0.0, 0.55);
          EP[ep + E_PREVP + 3] = select(0.65 * pL + 0.35 * cL, cL, pL <= 0.001);
        }
        let oppKnee = clamp(kneeLead / 0.22, 0.0, 1.0);
        let clrR = clamp((EP[ep + E_PREVP + 5] - 0.03) / 0.06, 0.0, 1.0);
        stepR += alt * airScale * passLen * (12.0 + 4.5 * oppKnee + 1.4 * flatR + 0.8 * clrR) * moveFrac * taking * posture * face;
        if (-handLead > 0.06) { EP[ep + E_PREVP] = -1.0; }
      }
      EP[ep + E_AIRR] = 0.0; EP[ep + E_PREVP + 5] = 0.0;
    } else {
      EP[ep + E_AIRR] += 1.0;
      EP[ep + E_PREVP + 5] = max(EP[ep + E_PREVP + 5], handRp.y);
    }
    // Smooth contralateral stride-reach gradient (bridges 12 cm -> 36 cm reach without dead zone while airSec >= 0.20 s forbids 4 Hz chopping).
    let oppCrawl = clamp(-handLead * kneeLead / 0.035, 0.0, 1.0);
    let reachBonus = 0.85 * (0.5 * clamp((abs(handLead) - 0.08) / 0.28, 0.0, 1.0) + 0.5 * clamp((abs(kneeLead) - 0.06) / 0.24, 0.0, 1.0)) * (0.35 + 0.65 * oppCrawl) * moveFrac * taking * posture * face;
    // Net ground progress ratio & achieved stride-length gate on travelR (identical to T_WALK!).
    let moveC = clamp(EP[ep + E_PROGRESS] / (0.02 * EP[ep + E_STEP] * max(speed, 0.25) + 0.15), 0.0, 1.0);
    let staticGate = 0.15 + 0.85 * moveC;
    let crawlStrideGate = 0.35 + 0.65 * clamp((EP[ep + E_PREVP + 3] - 0.08) / 0.24, 0.0, 1.0);
    let vNorm = clamp(ahead / speed, -1.5, 1.0);
    let travelR = select(1.20 * vNorm, 4.60 * vNorm * face * posture * heading * heading * (1.0 + 0.10 * palms) * taking * crawlStrideGate, vNorm > 0.0);
    let crawlLook = headLookGoal * headRollLevel * clamp((headFwdW.y + 0.55) / 0.45, 0.0, 1.0);
    // Modest alive floor (0.14) so standing motionless cannot out-earn purposeful forward long-stride crawling.
    r = (0.14 * posture + staticGate * (0.45 * posture * (0.6 + 0.4 * tuck) + 0.24 * flat * posture + 0.25 * heading * posture + 0.18 * crawlLook * posture + 0.14 * headSteady * posture)) * face
      + stepR + reachBonus - bothUp - oneSided
      + travelR
      - 0.4 * min(1.0, max(0.0, sideways - 0.15) / 0.25) * posture;
    if (pelvisH < 0.26 * actorSt || thoraxH < 0.24 * actorSt || headH < 0.22 * actorSt) { EP[ep + E_STOODSTEPS] += 1.0; } else { EP[ep + E_STOODSTEPS] = 0.0; }
    fell = EP[ep + E_STOODSTEPS] >= 40.0;
    pen += 0.06 * qdN + (0.75 * metab + 0.35 * fatigue + 0.40 * mechWn) * METAB_SCALE;
    EP[ep + E_METRIC] += toward * select(0.0, 1.0, pelvisH > 0.28 * actorSt && thoraxH > 0.28 * actorSt && kneeLow > 0.5 && headH > thoraxH - 0.10 * actorSt && heading > 0.7); EP[ep + E_METRICN] += 1.0;   // counted only head first
  } else if (task == T_RISE && tp.taskMode == MODE_QUAD_KNEEL) {
    // Link 2: 2-stage Hands-and-Knees -> Push-Back off Floor (Stage 1: ZERO poseW2 arm-pull!) -> Tall Kneel W2 (Stage 2).
    // Stage 1 explicitly pays for palm push + upward pitch velocity + forward arm sweep + hip/knee tuck over heels;
    // once trunk clears up>0.30 with hands unweighting (or up>0.50), flips permanently to Stage 2 (+8.0 bonus) to lock W2!
    let lead = EP[ep + E_GOALX];
    let kneeLY = O[o + O_PW + B_KNEE_L * 3 + 1]; let kneeRY = O[o + O_PW + B_KNEE_R * 3 + 1];
    let kneeMid = 0.5 * (ob3(o + O_PW + B_KNEE_L * 3).xz + ob3(o + O_PW + B_KNEE_R * 3).xz);
    let footMid = 0.5 * (ob3(o + O_PW + B_FOOT_L * 3).xz + ob3(o + O_PW + B_FOOT_R * 3).xz);
    let kneelOff = length(ob3(o + O_COM).xz - (0.55 * kneeMid + 0.45 * footMid)) / actorSt;
    let sitBack = exp(-(kneelOff * kneelOff) / 0.055);
    let uprAll = clamp((up + 0.25) / 1.25, 0.0, 1.0);
    let handsOff = exp(-palmF / (0.06 * actorW));
    let kneesDown = clamp((0.20 * actorSt - max(kneeLY, kneeRY)) / (0.10 * actorSt), 0.0, 1.0);
    if (EP[ep + E_PREVP] < 1.5 && ((up > 0.30 && palmF < 0.18 * actorW) || up > 0.50)) {
      r += 8.0; EP[ep + E_PREVP] = 2.0; EP[ep + E_METRIC] = -1.0;
    }
    let isKneel = up > 0.85 && pelvisH > 0.36 * actorSt && (palmF + backF) < 0.06 * actorW && max(kneeLY, kneeRY) < 0.17 * actorSt && spd < 0.45;
    if (EP[ep + E_PREVP] < 1.5) {
      let palmPush = clamp(palmF / (0.35 * actorW), 0.0, 1.0);
      let pitchUp = clamp(-O[o + O_V0] / 3.0, 0.0, 1.0);
      let armPush = clamp((0.5 * (O[o + O_Q + J_ARM_FWD_L] + O[o + O_Q + J_ARM_FWD_R]) - 1.15) / 0.90, 0.0, 1.0);
      let kneeTuck = clamp((0.5 * (O[o + O_Q + J_CALF_L] + O[o + O_Q + J_CALF_R]) - 1.85) / 0.50, 0.0, 1.0);
      r += 0.15 + 0.95 * palmPush * kneesDown + 2.40 * pitchUp * kneesDown + 1.85 * sitBack * kneesDown + 0.95 * armPush * kneesDown + 0.65 * kneeTuck * kneesDown + 1.30 * uprAll;
    } else {
      var se = 0.0; var sw = 0.0;
      for (var j = 0; j < NJ; j++) { let d = riseGoalQ(2, lead, j) - O[o + O_Q + j]; se += TEACH_ON[j] * d * d; sw += TEACH_ON[j]; }
      let rms = sqrt(se / max(sw, 1.0));
      let poseW2 = exp(-2.8 * rms * rms);
      let err = rms + 0.6 * (1.0 - clamp(up, -1.0, 1.0)) + kneelOff;
      let dErr = select(1.8 * (EP[ep + E_METRIC] - err), 0.0, EP[ep + E_METRIC] < 0.0);
      EP[ep + E_METRIC] = err;
      let holdBonus = select(0.0, (2.60 + 0.80 * poseW2) * exp(-2.5 * spd * spd), isKneel);
      r += 1.80 + dErr + 1.40 * sitBack * kneesDown + 1.50 * uprAll * sitBack + 1.20 * handsOff * uprAll * kneesDown + 1.10 * poseW2 + holdBonus;
    }
    pen = 0.08 * effort + 0.25 * rate + 0.20 * min(1.0, limN) + 0.01 * stiff + 0.20 * min(1.0, backF / (0.25 * actorW))
      + 0.06 * qdN + (0.14 * metab + 0.08 * fatigue + 0.05 * mechWn) * METAB_SCALE;
    if (isKneel) {
      EP[ep + E_STOODSTEPS] += 1.0;
      if (EP[ep + E_STOODSTEPS] >= 20.0 && EP[ep + E_STOODAT] < 0.0) { EP[ep + E_STOODAT] = EP[ep + E_STEP]; r += 16.0; }
    } else { EP[ep + E_STOODSTEPS] = max(0.0, EP[ep + E_STOODSTEPS] - 0.5); }
    let badLow = headH < 0.08 * actorSt || (EP[ep + E_STEP] >= 80.0 && pelvisH < 0.24 * actorSt) || (EP[ep + E_STEP] >= 135.0 && up < 0.35);
    if (badLow) { EP[ep + E_AIRL] += 1.0; } else { EP[ep + E_AIRL] = 0.0; }
    fell = EP[ep + E_AIRL] >= 18.0;
  } else if (task == T_RISE && tp.taskMode == MODE_QUAD_HALF) {
    // Natural Human Link 2 (Zero Tall-Kneel, Zero Clamps):
    // Hands-and-Knees -> Bear-Pike / Frog-Squat OR 1-Hand Single-Knee Lunge -> Balanced Deep Squat (B4_deep_sq) or Half-Kneel (W3)!
    // Hands off directly into q2s-v1pc-seed (which stands 100% from BOTH deep squat and half-kneel in 0.6s!).
    let kneeLY = O[o + O_PW + B_KNEE_L * 3 + 1]; let kneeRY = O[o + O_PW + B_KNEE_R * 3 + 1];
    let fFL = O[o + O_F]; let fFR = O[o + O_F + 1];
    let footLBase = clamp(fFL / (0.20 * actorW), 0.0, 1.0) * clamp((kneeLY - 0.12 * actorSt) / (0.14 * actorSt), 0.0, 1.0);
    let footRBase = clamp(fFR / (0.20 * actorW), 0.0, 1.0) * clamp((kneeRY - 0.12 * actorSt) / (0.14 * actorSt), 0.0, 1.0);
    let oneFootBase = max(footLBase, footRBase);
    let twoFootBase = clamp(footF / (0.42 * actorW), 0.0, 1.0) * clamp((min(kneeLY, kneeRY) - 0.12 * actorSt) / (0.14 * actorSt), 0.0, 1.0);
    // Gate footBase strictly against flat side-lying/back-lying reward farming (py < 0.15*st or head < 0.14*st),
    // while giving 1.00 across the ENTIRE 1-hand single-knee climb (OH0..OH10: py >= 0.24*st, head >= 0.28*st) where 1 knee is legitimately on the floor!
    let noSideLie = clamp((pelvisH - 0.15 * actorSt) / (0.07 * actorSt), 0.0, 1.0)
      * clamp((headH - 0.14 * actorSt) / (0.12 * actorSt), 0.0, 1.0);
    let footBase = max(oneFootBase, twoFootBase) * noSideLie;
    // Horizontal CoM distance to planted foot support (uses both feet when two-foot squat, or loaded foot when single-knee!)
    let pFL = ob3(o + O_PW + B_FOOT_L * 3).xz; let pFR = ob3(o + O_PW + B_FOOT_R * 3).xz;
    let pBL = ob3(o + O_PW + B_BALL_L * 3).xz; let pBR = ob3(o + O_PW + B_BALL_R * 3).xz;
    let footMid = 0.25 * (pFL + pFR + pBL + pBR);
    let singleFoot = select(0.5 * (pFR + pBR), 0.5 * (pFL + pBL), footLBase >= footRBase);
    let supXZ = select(singleFoot, footMid, twoFootBase >= oneFootBase * 0.85);
    let off = length(ob3(o + O_COM).xz - supXZ) / actorSt;
    let comOverFeet = 0.45 * exp(-(off * off) / 0.060) + 0.55 * exp(-(off * off) / 0.018);
    let upr = clamp((up + 0.45) / 1.45, 0.0, 1.0);
    let uprPos = clamp(up, 0.0, 1.0);
    let handsOff = exp(-(palmF + backF) / (0.06 * actorW));
    // Strict double-knee tall-kneel prohibition (zero bypass!).
    let isTallKneel = otherF > 0.22 * actorW && cv.y > -0.25 && up > 0.68 && pelvisH > 0.35 * actorSt && max(kneeLY, kneeRY) < 0.18 * actorSt && footF < 0.20 * actorW && palmF < 0.06 * actorW;
    if (isTallKneel) { EP[ep + E_PROGRESS] += 1.0; }
    let tkClean = EP[ep + E_PROGRESS] < 5.0;
    // Three 100%-verified zero-tall-kneel handoff basins into q2s-v1pc-seed (real metric half-kneel W3 py~0.247*st, deep/split squat W4 py~0.236*st, or standing!):
    let isDeepSquat = tkClean && footF > 0.52 * actorW && (palmF + backF) < 0.06 * actorW && otherF < 0.14 * actorW && up > 0.50 && pelvisH > 0.21 * actorSt && min(kneeLY, kneeRY) > 0.17 * actorSt && spd < 0.55;
    let isHalfKneel = tkClean && up > 0.80 && pelvisH > 0.21 * actorSt && max(kneeLY, kneeRY) > 0.19 * actorSt && min(kneeLY, kneeRY) < 0.16 * actorSt && max(fFL, fFR) > 0.25 * actorW && (palmF + backF) < 0.06 * actorW && spd < 0.55;
    let isStanding  = tkClean && footF > 0.58 * actorW && (palmF + backF) < 0.06 * actorW && otherF < 0.08 * actorW && up > 0.85 && pelvisH > 0.45 * actorSt && spd < 0.55;
    let isReady = isDeepSquat || isHalfKneel || isStanding;
    // Monotonic progress score: planting one foot flat -> pushing torso upright via support palm -> hands-free half-kneel / split squat!
    let hScore = 0.70 * footBase + 0.85 * comOverFeet * footBase + 1.05 * upr * footBase + 0.65 * handsOff * uprPos * footBase + 0.30 * (headH / actorSt);
    if (EP[ep + E_STEP] < 0.5) { EP[ep + E_BEST] = hScore; }
    let hGain = max(0.0, hScore - EP[ep + E_BEST]);
    if (hGain > 0.0) { EP[ep + E_BEST] = hScore; }
    let palmPush = clamp(palmF / (0.16 * actorW), 0.0, 1.0) * clamp((0.78 - uprPos) / 0.55, 0.0, 1.0) * noSideLie * (0.30 + 0.70 * footBase);
    let holdBonus = select(0.0, 6.50 * exp(-2.5 * spd * spd) * (0.5 + 0.5 * comOverFeet), isReady);
    r = 12.0 * hGain + 1.40 * footBase + 1.80 * comOverFeet * footBase + 1.60 * upr * footBase
      + 1.80 * handsOff * uprPos * footBase + 1.45 * palmPush + holdBonus;
    if (isReady) {
      EP[ep + E_STOODSTEPS] += 1.0;
      if (EP[ep + E_STOODSTEPS] >= 15.0 && EP[ep + E_STOODAT] < 0.0) { EP[ep + E_STOODAT] = EP[ep + E_STEP]; r += 18.0; }
    } else { EP[ep + E_STOODSTEPS] = max(0.0, EP[ep + E_STOODSTEPS] - 0.5); }
    pen = 0.06 * effort + 0.22 * rate + 0.16 * min(1.0, limN) + 0.01 * stiff + 0.25 * min(1.0, backF / (0.20 * actorW))
      + select(0.0, 4.00, isTallKneel)
      + 0.06 * qdN + (0.14 * metab + 0.08 * fatigue + 0.05 * mechWn) * METAB_SCALE;
    let collapsed = EP[ep + E_STEP] >= 25.0 && otherF > 0.32 * actorW && pelvisH < 0.22 * actorSt && palmF < 0.15 * actorW;
    let badFall = headH < 0.11 * actorSt || collapsed || (EP[ep + E_STEP] >= 60.0 && pelvisH < 0.20 * actorSt && headH < 0.22 * actorSt);
    if (isTallKneel && EP[ep + E_STEP] >= 8.0) { EP[ep + E_AIRL] += 2.0; }
    else if (badFall) { EP[ep + E_AIRL] += 1.0; }
    else { EP[ep + E_AIRL] = max(0.0, EP[ep + E_AIRL] - 1.0); }
    fell = EP[ep + E_AIRL] >= 18.0;
  } else if (task == T_RISE && tp.taskMode == MODE_KNEEL_HALF) {
    // Link 3 standalone: Tall Kneel (W2) -> anchor trail knee, step lead foot forward -> HOLD W3 Half-Kneel!
    // Exact mirror of MODE_QUAD_KNEEL: lands dead center in rise-synergy-v7b's W3 standing basin (y=0.52, kL=0.45, kR=0.10, fLFwd=+0.07)!
    let lead = EP[ep + E_GOALX];
    let kneeLY = O[o + O_PW + B_KNEE_L * 3 + 1]; let kneeRY = O[o + O_PW + B_KNEE_R * 3 + 1];
    let leadKneeY = select(kneeRY, kneeLY, lead > 0.0);
    let trailKneeY = select(kneeLY, kneeRY, lead > 0.0);
    let leadFootF = select(O[o + O_F + 1], O[o + O_F], lead > 0.0);
    let rFwd2 = vec2f(O[o + O_R + 2], O[o + O_R + 8]);
    let fwd2 = rFwd2 / max(length(rFwd2), 1e-4);
    let rLat2 = vec2f(O[o + O_R + 0], O[o + O_R + 6]);
    let lat2 = rLat2 / max(length(rLat2), 1e-4);
    let fPosL = ob3(o + O_PW + B_FOOT_L * 3); let fPosR = ob3(o + O_PW + B_FOOT_R * 3);
    let fFwdL = dot((fPosL - pos).xz, fwd2) / actorSt;
    let fFwdR = dot((fPosR - pos).xz, fwd2) / actorSt;
    let leadFootFwd = select(fFwdR, fFwdL, lead > 0.0);
    let fLatL = dot((fPosL - pos).xz, lat2) / actorSt;
    let fLatR = dot((fPosR - pos).xz, lat2) / actorSt;
    let leadFootLat = select(-fLatR, fLatL, lead > 0.0);
    let leadFootXZ = select(fPosR.xz, fPosL.xz, lead > 0.0);
    let comOverLead = length(ob3(o + O_COM).xz - leadFootXZ) / actorSt;
    let upr = clamp(up, 0.0, 1.0);
    let trailDown = clamp((0.18 * actorSt - trailKneeY) / (0.08 * actorSt), 0.0, 1.0);
    let leadLift = clamp((leadKneeY - 0.12 * actorSt) / (0.32 * actorSt), 0.0, 1.0);
    let leadStep = clamp((leadFootFwd + 0.22) / 0.30, 0.0, 1.0);
    let pelvLift = clamp((pelvisH - 0.40 * actorSt) / (0.12 * actorSt), 0.0, 1.0);
    let leadPlant = clamp(leadFootF / (0.12 * actorW), 0.0, 1.0) * clamp((leadFootFwd - 0.00) / 0.08, 0.0, 1.0);
    let handsOff = exp(-(palmF + backF) / (0.06 * actorW));
    let footErr2 = (leadFootLat - 0.07) * (leadFootLat - 0.07) + (leadFootFwd - 0.09) * (leadFootFwd - 0.09);
    let footBoxW3 = 0.45 * exp(-footErr2 / 0.065) + 0.55 * exp(-footErr2 / 0.012);
    let comShiftW3 = 0.45 * exp(-(comOverLead * comOverLead) / 0.085) + 0.55 * exp(-(comOverLead * comOverLead) / 0.016);
    var se = 0.0; var sw = 0.0; var seLeg = 0.0; var swLeg = 0.0;
    for (var j = 0; j < NJ; j++) {
      let d = riseGoalQ(3, lead, j) - O[o + O_Q + j];
      let d2 = d * d;
      se += TEACH_ON[j] * d2; sw += TEACH_ON[j];
      let wl = LEG_JOINT[j] * JOINT_SEEN[j];
      seLeg += wl * d2; swLeg += wl;
    }
    let rms = sqrt(se / max(sw, 1.0));
    let legRms = sqrt(seLeg / max(swLeg, 1.0));
    let w3Up = riseGoalUp(3, lead);
    let w3UpDot = O[o + O_R + 3] * w3Up.x + O[o + O_R + 4] * w3Up.y + O[o + O_R + 5] * w3Up.z;
    let poseW3 = exp(-2.8 * rms * rms);
    let legW3 = 0.50 * exp(-4.5 * legRms * legRms) + 0.50 * exp(-16.0 * legRms * legRms);
    let hW3 = exp(-((pelvisH / actorSt - RISE_H[2]) * (pelvisH / actorSt - RISE_H[2])) / 0.0028);
    let oriW3 = exp(-((1.0 - clamp(w3UpDot, -1.0, 1.0)) * (1.0 - clamp(w3UpDot, -1.0, 1.0))) / 0.006);
    let exactW3 = legW3 * hW3 * oriW3;
    let err = 0.5 * rms + 0.8 * legRms + 0.5 * (1.0 - clamp(w3UpDot, -1.0, 1.0)) + max(0.0, 0.08 - leadFootFwd) + 0.7 * abs(leadFootLat - 0.07) + 0.7 * comOverLead + abs(pelvisH / actorSt - RISE_H[2]);
    let dErr = select(1.8 * (EP[ep + E_METRIC] - err), 0.0, EP[ep + E_METRIC] < 0.0);
    EP[ep + E_METRIC] = err;
    let isHalfKneel = up > 0.84 && pelvisH > 0.39 * actorSt && leadKneeY > 0.34 * actorSt && trailKneeY < 0.16 * actorSt
      && leadFootFwd > 0.02 && leadFootF > 0.05 * actorW && (palmF + backF) < 0.06 * actorW && spd < 0.42 && rms < 0.62;
    let holdBonus = select(0.0, (1.00 + 3.60 * exactW3 + 3.80 * footBoxW3 * comShiftW3) * exp(-2.5 * spd * spd), isHalfKneel);
    r = 0.25 + dErr + 0.85 * upr * trailDown + 1.15 * leadLift * trailDown * upr + 1.25 * leadStep * trailDown * upr
      + 0.90 * pelvLift * trailDown * upr + 1.10 * leadPlant * trailDown * upr + 0.85 * handsOff * upr + 0.90 * poseW3 + 1.40 * legW3 * upr
      + (1.80 * footBoxW3 + 2.20 * comShiftW3) * leadPlant * upr + holdBonus;
    if (isHalfKneel) {
      EP[ep + E_STOODSTEPS] += 1.0;
      if (EP[ep + E_STOODSTEPS] >= 20.0 && EP[ep + E_STOODAT] < 0.0) { EP[ep + E_STOODAT] = EP[ep + E_STEP]; r += 16.0; }
    } else { EP[ep + E_STOODSTEPS] = max(0.0, EP[ep + E_STOODSTEPS] - 0.5); }
    pen = 0.08 * effort + 0.25 * rate + 0.20 * min(1.0, limN) + 0.01 * stiff + 0.20 * min(1.0, backF / (0.25 * actorW))
      + 0.06 * qdN + (0.14 * metab + 0.08 * fatigue + 0.05 * mechWn) * METAB_SCALE;
    let badFall = headH < RISE_HEAD_FALL * actorSt || thoraxH < RISE_THORAX_FALL * actorSt || pelvisH < 0.26 * actorSt || up < 0.35;
    if (badFall) { EP[ep + E_AIRL] += 1.0; } else { EP[ep + E_AIRL] = 0.0; }
    fell = EP[ep + E_AIRL] >= 18.0;
  } else if (task == T_RISE) {
    let stage = i32(EP[ep + E_GOALZ]);
    let lead = EP[ep + E_GOALX];
    let hh = clamp((headH - 0.15 * actorSt) / (actorStandHead - 0.15 * actorSt), 0.0, 1.0);
    let ph = clamp((pelvisH - 0.10 * actorSt) / (actorStandY * 0.97 - 0.10 * actorSt), 0.0, 1.0);
    let upr = clamp(up, 0.0, 1.0);
    let uprAll = clamp((up + 0.20) / 1.20, 0.0, 1.0);
    let collapsed = select(
      headH < RISE_HEAD_FALL * actorSt || thoraxH < RISE_THORAX_FALL * actorSt || (stage >= 5 && pelvisH < RISE_DROP_PELV * actorSt),
      headH < 0.14 * actorSt || (stage >= 3 && (headH < RISE_HEAD_FALL * actorSt || thoraxH < RISE_THORAX_FALL * actorSt)) || (stage >= 5 && pelvisH < RISE_DROP_PELV * actorSt) || (EP[ep + E_STEP] >= 120.0 && pelvisH < 0.72 * actorSt),
      tp.taskMode == MODE_RISE_CROUCH
    );
    let support = 0.25 * (ob3(o + O_PW + B_FOOT_L * 3).xz + ob3(o + O_PW + B_FOOT_R * 3).xz + ob3(o + O_PW + B_BALL_L * 3).xz + ob3(o + O_PW + B_BALL_R * 3).xz);
    let off = length(ob3(o + O_COM).xz - support) / actorSt;
    let kneeMid = 0.5 * (ob3(o + O_PW + B_KNEE_L * 3).xz + ob3(o + O_PW + B_KNEE_R * 3).xz);
    let footMid = 0.5 * (ob3(o + O_PW + B_FOOT_L * 3).xz + ob3(o + O_PW + B_FOOT_R * 3).xz);
    let kneelOff = length(ob3(o + O_COM).xz - (0.60 * kneeMid + 0.40 * footMid)) / actorSt;
    let sitBack = exp(-(kneelOff * kneelOff) / 0.045);
    let palmShareR = clamp(palmF / (0.18 * actorW), 0.0, 1.0);
    let sitBackR = select(0.0, 1.25 * sitBack * clamp(pelvisH / (0.34 * actorSt), 0.0, 1.0) + 1.25 * sitBack * (1.0 - palmShareR) * clamp(up / 0.78, 0.0, 1.0), stage <= 2);
    let kLiftL = clamp((O[o + O_PW + B_KNEE_L * 3 + 1] - 0.08 * actorSt) / (0.18 * actorSt), 0.0, 1.0);
    let kLiftR = clamp((O[o + O_PW + B_KNEE_R * 3 + 1] - 0.08 * actorSt) / (0.18 * actorSt), 0.0, 1.0);
    let kneeLift = 0.5 * (kLiftL + kLiftR);
    let footShare = clamp(footF / (0.65 * actorW), 0.0, 1.0);
    let rFwd2 = vec2f(O[o + O_R + 2], O[o + O_R + 8]);
    let fwd2 = rFwd2 / max(length(rFwd2), 1e-4);
    let fFwdL = dot((ob3(o + O_PW + B_FOOT_L * 3) - pos).xz, fwd2) / actorSt;
    let fFwdR = dot((ob3(o + O_PW + B_FOOT_R * 3) - pos).xz, fwd2) / actorSt;
    let leadFootFwd = max(fFwdL, fFwdR);
    let stepSwing = clamp((leadFootFwd + 0.24) / 0.44, 0.0, 1.0);
    let oneKneeAnchor = max(kLiftL * (1.0 - kLiftR), kLiftR * (1.0 - kLiftL));
    let lowFade = 1.0 - clamp((ph - 0.78) / 0.20, 0.0, 1.0);
    let halfKneelR = (0.95 * stepSwing * (0.40 + 0.60 * oneKneeAnchor) + 0.85 * clamp((leadFootFwd - 0.02) / 0.20, 0.0, 1.0) * clamp(footF / (0.18 * actorW), 0.0, 1.0)) * lowFade * upr;
    let comBack = exp(-(off * off) / 0.25);
    let comOver = exp(-(off * off) / 0.0144);
    let riseGaze = upr * ph * (0.22 * headLevelHoriz + 0.14 * headSteady);
    let lowPush = clamp((0.68 - up) / 0.50, 0.0, 1.0);
    let palmPushR = 0.55 * palms * lowPush * clamp((headH - 0.18 * actorSt) / (0.16 * actorSt), 0.0, 1.0) * (0.35 + 0.65 * max(sitBack, comBack));
    // Gate double-knee lift & footShare when stage <= 3 and both feet are still behind the pelvis (prevents popping
    // both knees off the floor from tall kneeling -> Superman faceplant; requires stepping one foot forward first!).
    let footAheadGate = select(clamp((leadFootFwd + 0.04) / 0.16, 0.0, 1.0), 1.0, stage >= 4);
    let kneeLiftEff = select(max(kLiftL, kLiftR) * oneKneeAnchor * footAheadGate, kneeLift, stage >= 4);
    let stageW = select(0.75, 0.18, tp.taskMode == MODE_RISE_CROUCH);
    r = select(0.14, 0.0, collapsed)
      + stageW * max(0.0, f32(stage - 1))
      + 0.35 * hh + 0.35 * ph + 0.45 * uprAll + riseGaze + sitBackR + palmPushR + halfKneelR
      + 0.70 * footShare * footAheadGate + 0.70 * kneeLiftEff * (0.35 + 0.65 * footShare)
      + 0.70 * comBack * footShare * footAheadGate + 0.60 * comOver * footShare;
    if (stage <= 4) {
      var se = 0.0; var sw = 0.0;
      for (var j = 0; j < NJ; j++) { let d = riseGoalQ(stage, lead, j) - O[o + O_Q + j]; se += TEACH_ON[j] * d * d; sw += TEACH_ON[j]; }
      let rms = sqrt(se / sw);
      let gup = riseGoalUp(stage, lead);
      let upDot = O[o + O_R + 3] * gup.x + O[o + O_R + 4] * gup.y + O[o + O_R + 5] * gup.z;
      let err = rms + 0.5 * (1.0 - clamp(upDot, -1.0, 1.0)) + abs(pelvisH / actorSt - riseGoalH(stage));
      if (tp.taskMode != MODE_RISE_CROUCH) {
        r += select(2.5 * (EP[ep + E_METRIC] - err), 0.0, EP[ep + E_METRIC] < 0.0) + 0.08 * exp(-4.0 * err * err);
      } else {
        // Gentle dense waypoint pose potential guides W0->W1->W2->W3->W4 without blocking natural momentum!
        r += select(1.10 * (EP[ep + E_METRIC] - err), 0.0, EP[ep + E_METRIC] < 0.0) + 0.55 * exp(-3.0 * err * err);
      }
      EP[ep + E_METRIC] = err;
    } else if (ph > 0.9 && upr > 0.9) {
      var se = 0.0; var sw = 0.0;
      for (var j = 0; j < NJ; j++) { let qT = Q_STAND[j] + select(0.0, actorArmAbd, j == J_ABD_L || j == J_ABD_R); let d = qT - O[o + O_Q + j]; se += TEACH_ON[j] * d * d; sw += TEACH_ON[j]; }
      r += (1.40 + 0.45 * exp(-4.0 * se / sw)) * exp(-3.0 * spd * spd) * exp(-(otherF + palmF) / (0.05 * actorW));
    }
    let ballLY = O[o + O_PW + B_BALL_L * 3 + 1]; let ballRY = O[o + O_PW + B_BALL_R * 3 + 1];
    let kneeLY = O[o + O_PW + B_KNEE_L * 3 + 1]; let kneeRY = O[o + O_PW + B_KNEE_R * 3 + 1];
    var advanced = false;
    if (stage == 1 && ballLY < RISE_BALL_DOWN * actorSt && ballRY < RISE_BALL_DOWN * actorSt && kneeLY < RISE_KNEE_DOWN * actorSt && kneeRY < RISE_KNEE_DOWN * actorSt && pelvisH > RISE_TUCK_PELV * actorSt && thoraxH > RISE_TUCK_THORAX * actorSt) { advanced = true; }
    else if (stage == 2 && ((up > 0.78 && pelvisH > RISE_KNEEL_PELV * actorSt && palmF < 0.10 * actorW) || (kneeLY > RISE_KNEES_UP * actorSt && kneeRY > RISE_KNEES_UP * actorSt && footF > 0.25 * actorW && pelvisH > RISE_KNEEL_PELV * actorSt))) { advanced = true; }
    else if (stage == 3 && max(kneeLY, kneeRY) > RISE_LEAD_UP * actorSt && footF > 0.35 * actorW && up > 0.72 && pelvisH > RISE_KNEEL_PELV * actorSt && palmF < 0.10 * actorW) { advanced = true; }
    else if (stage == 4 && kneeLY > RISE_KNEES_UP * actorSt && kneeRY > RISE_KNEES_UP * actorSt && footF > 0.70 * actorW && (otherF + palmF) < 0.08 * actorW && up > 0.75 && pelvisH > RISE_KNEEL_PELV * actorSt) { advanced = true; }
    if (advanced) {
      r += select(4.0, 0.3, stage == 1);
      EP[ep + E_GOALZ] = f32(stage + 1);
      EP[ep + E_METRIC] = -1.0;
    }
    // Trunk back-arch & lurch penalties apply only once upright (stage >= 4) so quadruped/bear neck extension isn't penalized!
    var back = 0.0;
    for (var k = 0; k < 8; k++) { back += max(0.0, -O[o + O_Q + J_BACK[k]]); }
    if (tp.taskMode == MODE_RISE_CROUCH) {
      pen = 0.12 * effort + 0.35 * rate + 0.25 * min(1.0, limN) + 0.01 * stiff + 0.25 * min(1.0, backF / (0.25 * actorW))
        + select(0.0, 0.15 * clamp((spd - 0.3) / 0.5, 0.0, 1.0) + 0.30 * clamp((back - 0.17) / 0.5, 0.0, 1.0), stage >= 4)
        + 0.08 * qdN + (0.22 * metab + 0.12 * fatigue + 0.08 * mechWn) * METAB_SCALE;
    } else {
      pen += select(0.0, 0.15 * clamp((spd - 0.3) / 0.5, 0.0, 1.0) + 0.30 * clamp((back - 0.17) / 0.5, 0.0, 1.0), stage >= 4)
        + 0.15 * qdN + (0.35 * metab + 0.20 * fatigue + 0.15 * mechWn) * METAB_SCALE;
    }
    if (collapsed) { EP[ep + E_AIRL] += 1.0; } else { EP[ep + E_AIRL] = 0.0; }
    fell = EP[ep + E_AIRL] >= 25.0;
    if (tp.taskMode == MODE_RISE_CROUCH) {
      let isStandRC = ph > 0.88 && upr > 0.90 && spd < 0.40 && (otherF + palmF) < 0.06 * actorW;
      if (isStandRC) {
        var seS = 0.0; var swS = 0.0;
        for (var j = 0; j < NJ; j++) { let qT = Q_STAND[j] + select(0.0, actorArmAbd, j == J_ABD_L || j == J_ABD_R); let d = qT - O[o + O_Q + j]; seS += TEACH_ON[j] * d * d; swS += TEACH_ON[j]; }
        r += (4.50 + 0.80 * exp(-4.0 * seS / max(swS, 1.0))) * exp(-2.5 * spd * spd);
        EP[ep + E_STOODSTEPS] += 1.0;
        if (EP[ep + E_STOODSTEPS] >= 20.0 && EP[ep + E_STOODAT] < 0.0) { EP[ep + E_STOODAT] = EP[ep + E_STEP]; r += 16.0; }
      } else { EP[ep + E_STOODSTEPS] = max(0.0, EP[ep + E_STOODSTEPS] - 0.5); }
    } else {
      let isStand = stage == 5 && ph > 0.9 && upr > 0.9 && spd < 0.35 && (otherF + palmF) < 0.05 * actorW;
      if (isStand) {
        EP[ep + E_STOODSTEPS] += 1.0;
        if (EP[ep + E_STOODSTEPS] == 25.0 && EP[ep + E_STOODAT] < 0.0) { EP[ep + E_STOODAT] = EP[ep + E_STEP]; }
      } else { EP[ep + E_STOODSTEPS] = 0.0; }
    }
  } else if (task == T_STANDUP && tp.taskMode == MODE_STANDUP_MOCAP) {
    let ph = clamp((pelvisH - 0.10 * actorSt) / (actorStandY * 0.97 - 0.10 * actorSt), 0.0, 1.0);
    let upr = clamp(up, 0.0, 1.0);
    let isUp = ph > 0.88 && upr > 0.90;
    let isMidFall = EP[ep + E_STARTDIST] > 4.5;
    if (!isMidFall) {
      let cur = EP[ep + E_GOALX];
      let endIdx = EP[ep + E_GOALZ];
      let i0 = clamp(i32(floor(cur)), 0, i32(endIdx));
      let i1 = min(i32(endIdx), i0 + 1);
      let frac = clamp(cur - f32(i0), 0.0, 1.0);
      let p0 = i0 * POSE_STRIDE; let p1 = i1 * POSE_STRIDE;
      let hRef = mix(POSES[p0 + PL_H], POSES[p1 + PL_H], frac) * actorSt;
      let endH = POSES[i32(endIdx) * POSE_STRIDE + PL_H] * actorSt;
      let isFloorClip = endH < 0.80 * actorSt;
      let armFloorW = select(1.0, 0.08, hRef < 0.76 * actorSt);
      var se = 0.0; var sw = 0.0;
      for (var j = 0; j < NJ; j++) {
        let qRef = mix(POSES[p0 + j], POSES[p1 + j], frac);
        let d = qRef - O[o + O_Q + j];
        let w = TEACH_ON[j] * select(1.0, armFloorW, ARM_JOINT[j] > 0.5);
        se += w * d * d; sw += w;
      }
      let meanSqQ = se / max(sw, 1.0);
      let q0 = vec4f(POSES[p0 + PL_QUAT], POSES[p0 + PL_QUAT + 1], POSES[p0 + PL_QUAT + 2], POSES[p0 + PL_QUAT + 3]);
      var q1 = vec4f(POSES[p1 + PL_QUAT], POSES[p1 + PL_QUAT + 1], POSES[p1 + PL_QUAT + 2], POSES[p1 + PL_QUAT + 3]);
      if (dot(q0, q1) < 0.0) { q1 = -q1; }
      let rq = normalize(mix(q0, q1, frac));
      let gPelv = vec3f(O[o + O_R + 3], O[o + O_R + 4], O[o + O_R + 5]);
      let gRef = vec3f(2.0 * (rq.x * rq.y + rq.w * rq.z), 1.0 - 2.0 * (rq.x * rq.x + rq.z * rq.z), 2.0 * (rq.y * rq.z - rq.w * rq.x));
      let oriCos = clamp(dot(gPelv, gRef), -1.0, 1.0);
      let dh = (pelvisH - hRef) / actorSt;
      // For full stand-up clips (!isFloorClip), rising faster than the mocap (dh > 0) must NEVER freeze the cursor
      // or force the actor to crouch back down: only collapsing below hRef (dh < 0) is penalized / triggers divergence.
      let dhEff = select(select(dh, dh * 0.20, dh > 0.0), dh, isFloorClip);
      let dhLow = select(min(0.0, dh), dh, isFloorClip);
      let rQ = exp(-1.5 * meanSqQ);
      let rOri = exp(-2.2 * max(0.0, 1.0 - oriCos));
      let rH = exp(-8.0 * dhEff * dhEff);
      let rTrack = rH * rOri * (0.45 + 0.55 * rQ);
      let trackTight = clamp(1.0 - max(0.0, 1.0 - oriCos) / 0.28, 0.0, 1.0)
        * clamp(1.0 - abs(dhLow) / 0.22, 0.0, 1.0);
      let aheadBoost = select(select(0.0, min(0.45, dh * 2.0), dh > 0.05), 0.0, isFloorClip);
      let stepCur = select(0.006 + 0.072 * trackTight + aheadBoost, max(0.25, endIdx - cur), !isFloorClip && isUp);
      let nextCur = min(endIdx, cur + stepCur);
      EP[ep + E_GOALX] = nextCur;
      let lCur = min(endIdx, nextCur + 0.75);
      let l0 = clamp(i32(floor(lCur)), 0, i32(endIdx));
      let l1 = min(i32(endIdx), l0 + 1);
      let lf = clamp(lCur - f32(l0), 0.0, 1.0);
      let lp0 = l0 * POSE_STRIDE; let lp1 = l1 * POSE_STRIDE;
      for (var j = 0; j < NJ; j++) { EP[ep + E_GOALQ + j] = mix(POSES[lp0 + j], POSES[lp1 + j], lf); }
      let lq0 = vec4f(POSES[lp0 + PL_QUAT], POSES[lp0 + PL_QUAT + 1], POSES[lp0 + PL_QUAT + 2], POSES[lp0 + PL_QUAT + 3]);
      var lq1 = vec4f(POSES[lp1 + PL_QUAT], POSES[lp1 + PL_QUAT + 1], POSES[lp1 + PL_QUAT + 2], POSES[lp1 + PL_QUAT + 3]);
      if (dot(lq0, lq1) < 0.0) { lq1 = -lq1; }
      let lq = normalize(mix(lq0, lq1, lf));
      EP[ep + E_GOALUP] = 2.0 * (lq.x * lq.y + lq.w * lq.z);
      EP[ep + E_GOALUP + 1] = 1.0 - 2.0 * (lq.x * lq.x + lq.z * lq.z);
      EP[ep + E_GOALUP + 2] = 2.0 * (lq.y * lq.z - lq.w * lq.x);
      if (EP[ep + E_STEP] < 0.5) { EP[ep + E_BEST] = ph; }
      let phGain = max(0.0, ph - EP[ep + E_BEST]);
      if (phGain > 0.0) { EP[ep + E_BEST] = ph; }
      // Goldilocks reward: pay strongly for real clip progress, new pelvis height gained, and calm upright standing
      // (zero floor-camping!), while keeping termination loose enough for 1.5s weight-shift recoveries to finish!
      let dCur = min(nextCur - cur, 0.22);
      let progBonus = 12.0 * dCur * rH * rOri + select(8.0 * phGain, 0.0, isFloorClip);
      let palmRise = select(0.0, 0.90 * clamp(palmF / (0.18 * actorW), 0.0, 1.0) * rH * rOri * clamp((dCur - 0.015) / 0.04, 0.0, 1.0), hRef < 0.78 * actorSt);
      let isHkEnd = isFloorClip && endH > 0.48 * actorSt;
      let isDone = select(
        isUp,
        select(
          abs(pelvisH - endH) < 0.16 * actorSt && oriCos > 0.76 && pelvisH > 0.34 * actorSt && thoraxH > 0.28 * actorSt,
          abs(pelvisH - endH) < 0.14 * actorSt && oriCos > 0.84 && up > 0.82 && footF > 0.25 * actorW && palmF < 0.12 * actorW,
          isHkEnd
        ),
        isFloorClip
      );
      let atEnd = nextCur >= endIdx - 0.5 || (nextCur >= endIdx - 4.5 && isDone) || (!isFloorClip && isUp);
      var standR = 0.0;
      if (atEnd && isDone) {
        let hkQuiet = select(
          0.55 + 0.45 * clamp(palmF / (0.15 * actorW), 0.0, 1.0),
          exp(-palmF / (0.08 * actorW)) * clamp(footF / (0.35 * actorW), 0.25, 1.0),
          isHkEnd
        );
        let floorQuiet = select(exp(-(otherF + palmF) / (0.05 * actorW)), hkQuiet, isFloorClip);
        standR = (4.50 + 0.80 * rQ) * exp(-2.8 * spd * spd) * floorQuiet;
      }
      let gazeR = upr * ph * ph * (0.25 * headLevelHoriz + 0.15 * headSteady);
      r = 1.10 * rTrack + progBonus + palmRise + standR + gazeR;
      let kneeLY = O[o + O_PW + B_KNEE_L * 3 + 1];
      let kneeRY = O[o + O_PW + B_KNEE_R * 3 + 1];
      let isDoubleKnee = !isFloorClip && up > 0.80 && pelvisH > 0.44 * actorSt && footF < 0.12 * actorW && palmF < 0.06 * actorW && max(kneeLY, kneeRY) < 0.16 * actorSt;
      pen = 0.08 * effort + 0.25 * rate + 0.25 * min(1.0, limN) + 0.01 * stiff
        + 0.20 * min(1.0, backF / (0.25 * actorW)) + 0.04 * qdN + select(0.0, 2.20, isDoubleKnee)
        + (0.14 * metab + 0.08 * fatigue + 0.05 * mechWn) * METAB_SCALE;
      let endFail = select(pelvisH < 0.55 * actorSt || up < 0.50, pelvisH < 0.24 * actorSt || oriCos < 0.30, isFloorClip);
      let dhBad = select((dh < -0.40), (abs(dh) > 0.42), isFloorClip);
      let diverged = !(!isFloorClip && isUp) && EP[ep + E_STEP] >= 22.0 && (oriCos < 0.10 || dhBad || (!isFloorClip && hRef > 0.58 * actorSt && pelvisH < 0.20 * actorSt) || (atEnd && endFail));
      if (diverged) { EP[ep + E_AIRL] += 1.0; } else { EP[ep + E_AIRL] = max(0.0, EP[ep + E_AIRL] - 1.0); }
      fell = EP[ep + E_AIRL] >= 24.0;
      let goalClean = select(spd < 0.45 && (otherF + palmF) < 0.06 * actorW, spd < 0.55 && headH > 0.26 * actorSt, isFloorClip);
      if (atEnd && isDone && goalClean) {
        EP[ep + E_STOODSTEPS] += 1.0;
        if (EP[ep + E_STOODSTEPS] >= 25.0 && EP[ep + E_STOODAT] < 0.0) { EP[ep + E_STOODAT] = EP[ep + E_STEP]; r += 18.0; }
      } else { EP[ep + E_STOODSTEPS] = max(0.0, EP[ep + E_STOODSTEPS] - 0.5); }
    } else {
      let faceSafe = select(1.0, 0.15, headH < 0.24 * actorSt);
      let headImpactPen = 2.40 * clamp((0.26 * actorSt - headH) / (0.14 * actorSt), 0.0, 1.0) * clamp(otherF / (0.12 * actorW), 0.0, 1.0)
        + 1.20 * clamp((0.26 * actorSt - thoraxH) / (0.12 * actorSt), 0.0, 1.0) * clamp(otherF / (0.15 * actorW), 0.0, 1.0);
      let fallWindow = 1.0 - clamp(EP[ep + E_STEP] / 45.0, 0.0, 1.0);
      let catchR = 2.20 * clamp(palmF / (0.25 * actorW), 0.0, 1.0) * fallWindow * faceSafe;
      var catchMilestone = 0.0;
      if (EP[ep + E_PROGRESS] < 0.5 && palmF > 0.30 * actorW && headH > 0.24 * actorSt) { EP[ep + E_PROGRESS] = 1.0; catchMilestone = 5.0; }
      let hScore = (pelvisH + 0.35 * thoraxH + 0.25 * headH) / actorSt;
      if (EP[ep + E_STEP] < 0.5) { EP[ep + E_BEST] = hScore; }
      let hGain = max(0.0, hScore - EP[ep + E_BEST]);
      if (hGain > 0.0) { EP[ep + E_BEST] = hScore; }
      let footShare = clamp(footF / (0.60 * actorW), 0.0, 1.0);
      let ph2 = ph * ph;
      r = 12.0 * hGain + catchR + catchMilestone + 0.50 * ph2 + 1.10 * footShare * ph2 * upr
        + select(0.0, 2.20 * exp(-3.0 * spd * spd) * exp(-(otherF + palmF) / (0.05 * actorW)), isUp);
      pen += 1.20 * min(1.0, backF / (0.05 * actorW)) + headImpactPen + 0.10 * qdN + (0.24 * metab + 0.14 * fatigue + 0.10 * mechWn) * METAB_SCALE;
      let collapsed = EP[ep + E_STEP] >= 220.0 && (headH < RISE_HEAD_FALL * actorSt || thoraxH < RISE_THORAX_FALL * actorSt);
      if (collapsed) { EP[ep + E_AIRL] += 1.0; } else { EP[ep + E_AIRL] = 0.0; }
      fell = EP[ep + E_AIRL] >= 25.0;
      if (isUp && spd < 0.45 && (otherF + palmF) < 0.06 * actorW) {
        EP[ep + E_STOODSTEPS] += 1.0;
        if (EP[ep + E_STOODSTEPS] >= 25.0 && EP[ep + E_STOODAT] < 0.0) { EP[ep + E_STOODAT] = EP[ep + E_STEP]; r += 10.0; }
      } else { EP[ep + E_STOODSTEPS] = max(0.0, EP[ep + E_STOODSTEPS] - 0.5); }
    }
  } else if (task == T_STANDUP && tp.taskMode == MODE_FLOOR_KNEEL) {
    let isMidFall = EP[ep + E_STARTDIST] > 4.5;
    let faceSafe = select(1.0, 0.15, headH < 0.24 * actorSt);
    let headImpactPen = select(0.65, 2.50, isMidFall) * clamp((0.26 * actorSt - headH) / (0.14 * actorSt), 0.0, 1.0) * clamp(otherF / (0.12 * actorW), 0.0, 1.0)
      + select(0.0, 1.20 * clamp((0.26 * actorSt - thoraxH) / (0.12 * actorSt), 0.0, 1.0) * clamp(otherF / (0.15 * actorW), 0.0, 1.0), isMidFall);
    let uprHigh = clamp((up - 0.40) / 0.60, 0.0, 1.0);
    let hhK = clamp((headH - 0.16 * actorSt) / (0.94 * actorSt), 0.0, 1.0);
    let thK = clamp((thoraxH - 0.14 * actorSt) / (0.66 * actorSt), 0.0, 1.0);
    let upScore = up + 0.65 * hhK + 0.30 * thK;
    if (EP[ep + E_STEP] < 0.5) { EP[ep + E_BEST] = upScore; }
    let upGain = max(0.0, upScore - EP[ep + E_BEST]);
    if (upGain > 0.0) { EP[ep + E_BEST] = upScore; }
    let palmShare = clamp(palmF / (0.20 * actorW), 0.0, 1.0);
    let progressR = (14.0 + 6.0 * palmShare * faceSafe) * upGain;
    let fallWindow = select(0.0, 1.0 - clamp(EP[ep + E_STEP] / 40.0, 0.0, 1.0), isMidFall);
    let catchR = 1.80 * clamp(palmF / (0.25 * actorW), 0.0, 1.0) * fallWindow * faceSafe;
    var catchMilestone = 0.0;
    if (EP[ep + E_STARTDIST] > 2.5 && EP[ep + E_PROGRESS] < 0.5 && palmF > 0.30 * actorW && headH > 0.24 * actorSt) {
      EP[ep + E_PROGRESS] = 1.0;
      catchMilestone = 5.0;
    }
    let inKneel = up > 0.78 && pelvisH > 0.41 * actorSt && headH > 0.90 * actorSt && palmF < 0.08 * actorW && spd < 0.65;
    let inCrouch = up > 0.68 && pelvisH > 0.42 * actorSt && footF > 0.55 * actorW && palmF < 0.08 * actorW && spd < 0.65;
    let inHandoff = inKneel || inCrouch;
    let footLoad = clamp(footF / (0.50 * actorW), 0.0, 1.0);
    r = progressR + catchR + catchMilestone
      + (0.55 * uprHigh * uprHigh * hhK + 0.35 * uprHigh * uprHigh * footLoad) * (1.0 - 0.7 * palmShare)
      + select(0.0, 3.40 * exp(-1.8 * spd * spd), inHandoff);
    pen += 1.20 * min(1.0, backF / (0.05 * actorW)) + headImpactPen + 0.10 * qdN + (0.24 * metab + 0.14 * fatigue + 0.10 * mechWn) * METAB_SCALE;
    if (inHandoff) {
      EP[ep + E_STOODSTEPS] += 1.0;
      if (EP[ep + E_STOODSTEPS] >= 25.0 && EP[ep + E_STOODAT] < 0.0) { EP[ep + E_STOODAT] = EP[ep + E_STEP]; r += 20.0; }
    } else { EP[ep + E_STOODSTEPS] = max(0.0, EP[ep + E_STOODSTEPS] - 0.5); }
    fell = EP[ep + E_STEP] >= 170.0 && headH < 0.16 * actorSt && up < 0.15;
  } else if (task == T_STANDUP) {
    let hh = clamp((headH - 0.12 * actorSt) / (actorStandHead - 0.12 * actorSt), 0.0, 1.0);
    let ph = clamp((pelvisH - 0.10 * actorSt) / (actorStandY * 0.97 - 0.10 * actorSt), 0.0, 1.0);
    let upr = clamp(up, 0.0, 1.0);
    let isUp = ph > 0.88 && upr > 0.90;
    let footShare = clamp(footF / (0.60 * actorW), 0.0, 1.0);
    let kneeLY = O[o + O_PW + B_KNEE_L * 3 + 1] - groundAt;
    let kneeRY = O[o + O_PW + B_KNEE_R * 3 + 1] - groundAt;
    let fFL = O[o + O_F];
    let fFR = O[o + O_F + 1];
    // Real human ground-to-feet climb progress (rewards BOTH 1-hand single-knee climb AND 2-foot bear-crawl/squat climb!):
    let footLBase = clamp(fFL / (0.25 * actorW), 0.0, 1.0) * clamp((kneeLY - 0.12 * actorSt) / (0.20 * actorSt), 0.0, 1.0);
    let footRBase = clamp(fFR / (0.25 * actorW), 0.0, 1.0) * clamp((kneeRY - 0.12 * actorSt) / (0.20 * actorSt), 0.0, 1.0);
    let oneFootBase = max(footLBase, footRBase);
    let twoFootBase = clamp(footF / (0.45 * actorW), 0.0, 1.0) * clamp((min(kneeLY, kneeRY) - 0.12 * actorSt) / (0.16 * actorSt), 0.0, 1.0);
    let noSideLie = clamp((pelvisH - 0.15 * actorSt) / (0.07 * actorSt), 0.0, 1.0)
      * clamp((headH - 0.14 * actorSt) / (0.12 * actorSt), 0.0, 1.0);
    let footBase = max(oneFootBase, twoFootBase) * noSideLie;
    // Surgical double-knee tall-kneel prohibition: resting upright on BOTH knees (NOT falling!) with hands off floor & feet unloaded.
    let isDoubleKnee = otherF > 0.25 * actorW && cv.y > -0.25 && up > 0.68 && pelvisH > 0.35 * actorSt && max(kneeLY, kneeRY) < 0.18 * actorSt && footF < 0.20 * actorW && palmF < 0.06 * actorW;
    if (isDoubleKnee) { EP[ep + E_METRICN] += 1.0; }
    let tkClean = EP[ep + E_METRICN] < 12.0;
    let support = 0.25 * (ob3(o + O_PW + B_FOOT_L * 3).xz + ob3(o + O_PW + B_FOOT_R * 3).xz + ob3(o + O_PW + B_BALL_L * 3).xz + ob3(o + O_PW + B_BALL_R * 3).xz);
    let off = length(ob3(o + O_COM).xz - support) / actorSt;
    let comBroad = exp(-(off * off) / 0.0256);
    let comTight = exp(-(off * off) / 0.0064);
    let isMidFall = EP[ep + E_STARTDIST] > 4.5;
    let faceSafe = select(1.0, 0.15, headH < 0.25 * actorSt);
    let headImpactPen = select(0.55, 2.20, isMidFall) * clamp((0.26 * actorSt - headH) / (0.14 * actorSt), 0.0, 1.0) * clamp(otherF / (0.12 * actorW), 0.0, 1.0)
      + select(0.0, 1.10 * clamp((0.26 * actorSt - thoraxH) / (0.12 * actorSt), 0.0, 1.0) * clamp(otherF / (0.15 * actorW), 0.0, 1.0), isMidFall);
    // Include footBase AND upright-on-feet directly in monotonic hScore so BOTH lifting knees into downward-dog/tripod
    // AND raising the chest upright from downward-dog while planted on feet pay immediate progress (tall-kneel pays ZERO!).
    let upOnFeet = clamp((up + 0.70) / 1.70, 0.0, 1.0) * footBase;
    let hScore = (pelvisH + 0.35 * thoraxH + 0.25 * headH) / actorSt + 0.70 * footBase + 0.45 * upOnFeet;
    if (EP[ep + E_STEP] < 0.5) { EP[ep + E_BEST] = hScore; }
    else if (isMidFall && EP[ep + E_STEP] < 35.0) { EP[ep + E_BEST] = min(EP[ep + E_BEST], hScore); }
    let hGain = max(0.0, hScore - EP[ep + E_BEST]);
    if (hGain > 0.0) { EP[ep + E_BEST] = hScore; }
    let progressR = 14.0 * hGain;
    let fallWindow = select(0.0, 1.0 - clamp(EP[ep + E_STEP] / 60.0, 0.0, 1.0), isMidFall);
    let catchR = 2.20 * clamp(palmF / (0.25 * actorW), 0.0, 1.0) * fallWindow * faceSafe;
    var catchMilestone = 0.0;
    if (EP[ep + E_STARTDIST] > 2.5 && EP[ep + E_PROGRESS] < 0.5 && palmF > 0.32 * actorW && headH > 0.24 * actorSt) {
      EP[ep + E_PROGRESS] = 1.0;
      catchMilestone = 5.0;
    }
    let risingNow = clamp((cv.y - 0.05) / 0.45, 0.0, 1.0) + clamp(hGain / 0.025, 0.0, 1.0);
    let palmPushDyn = 1.15 * clamp(palmF / (0.22 * actorW), 0.0, 1.0) * (1.0 - ph) * min(1.0, risingNow) * faceSafe;
    let thLift = clamp((thoraxH - 0.12 * actorSt) / (0.65 * actorSt), 0.0, 1.0);
    let palmSupport = clamp(palmF / (0.18 * actorW), 0.0, 1.0) * (1.0 - ph) * clamp((pelvisH + thoraxH - 0.28 * actorSt) / (0.50 * actorSt), 0.0, 1.0) * faceSafe;
    let ph2 = ph * ph;
    let standupGaze = upr * ph2 * (0.24 * headLevelHoriz + 0.16 * headSteady);
    r = progressR + catchR + catchMilestone + palmPushDyn + standupGaze
      + 0.85 * footBase * (1.0 - 0.65 * ph)
      + 0.45 * thLift * (1.0 - 0.5 * ph) + 0.45 * palmSupport
      + 0.55 * ph + 0.45 * ph2 + 1.10 * footShare * ph2 * upr
      + 0.80 * (0.45 * comBroad + 0.55 * comTight) * footShare * ph;
    var back = 0.0;
    for (var k = 0; k < 8; k++) { back += max(0.0, -O[o + O_Q + J_BACK[k]]); }
    pen += select(0.0, 0.15 * clamp((spd - 0.3) / 0.5, 0.0, 1.0) + 0.30 * clamp((back - 0.20) / 0.5, 0.0, 1.0), upr > 0.70)
      + 0.80 * min(1.0, backF / (0.08 * actorW)) + headImpactPen + select(0.0, 3.80, isDoubleKnee);
    if (isUp) {
      var se = 0.0; var sw = 0.0;
      for (var j = 0; j < NJ; j++) { let qT = Q_STAND[j] + select(0.0, actorArmAbd, j == J_ABD_L || j == J_ABD_R); let d = qT - O[o + O_Q + j]; se += TEACH_ON[j] * d * d; sw += TEACH_ON[j]; }
      r += (2.00 + 0.60 * exp(-4.0 * se / sw)) * exp(-3.0 * spd * spd) * exp(-(otherF + palmF) / (0.05 * actorW));
      let calmUp = exp(-12.0 * spd * spd) * exp(-20.0 * off * off) * exp(-(otherF + palmF) / (0.05 * actorW));
      pen += 0.35 * calmUp * qdN + 1.80 * calmUp * rate + 0.30 * calmUp * metab * METAB_SCALE;
    }
    pen += 0.12 * qdN + (0.28 * metab + 0.16 * fatigue + 0.12 * mechWn) * METAB_SCALE;
    let grace = select(0.0, 260.0, EP[ep + E_STARTDIST] > 0.5);
    let collapsed = EP[ep + E_STEP] >= grace && (headH < RISE_HEAD_FALL * actorSt || thoraxH < RISE_THORAX_FALL * actorSt);
    if (collapsed) { EP[ep + E_AIRL] += 1.0; } else { EP[ep + E_AIRL] = 0.0; }
    fell = EP[ep + E_AIRL] >= 25.0;
    if (isUp && spd < 0.45 && (otherF + palmF) < 0.06 * actorW && tkClean) {
      EP[ep + E_STOODSTEPS] += 1.0;
      if (EP[ep + E_STOODSTEPS] >= 25.0 && EP[ep + E_STOODAT] < 0.0) { EP[ep + E_STOODAT] = EP[ep + E_STEP]; r += 10.0; }
    } else { EP[ep + E_STOODSTEPS] = max(0.0, EP[ep + E_STOODSTEPS] - 0.5); }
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
    fell = pelvisH < 0.55 * actorStandY || up < 0.5;
    let lift = EP[ep + E_GOALX];
    let upr = clamp(up, 0.0, 1.0);
    let hd = (pelvisH - actorStandY) / (0.06 * actorSt);
    let liftedF = select(O[o + O_F + 1], O[o + O_F], lift > 0.0); let stanceF = select(O[o + O_F], O[o + O_F + 1], lift > 0.0);
    let footLxz = 0.5 * (ob3(o + O_PW + B_FOOT_L * 3).xz + ob3(o + O_PW + B_BALL_L * 3).xz);
    let footRxz = 0.5 * (ob3(o + O_PW + B_FOOT_R * 3).xz + ob3(o + O_PW + B_BALL_R * 3).xz);
    let comXZ = ob3(o + O_COM).xz;
    let bothOff = length(comXZ - 0.5 * (footLxz + footRxz)) / actorSt;
    var footing = min(1.0, footF / actorW) * feet;
    r = 0.25 * upr * upr + 0.20 * exp(-hd * hd) + 0.15 * exp(-4.0 * spd * spd) + 0.25 * footing + 0.15 * exp(-(bothOff * bothOff) / 0.0064) - min(0.3, (otherF + palmF) / actorW);
    if (lift != 0.0) {
      let footY = O[o + O_PW + select(B_FOOT_R, B_FOOT_L, lift > 0.0) * 3 + 1]; let stanceY = O[o + O_PW + select(B_FOOT_L, B_FOOT_R, lift > 0.0) * 3 + 1];
      let stanceXZ = select(footLxz, footRxz, lift > 0.0);
      let comOff = length(comXZ - stanceXZ) / actorSt;
      let jt = select(J_THIGH_R, J_THIGH_L, lift > 0.0); let jc = select(J_CALF_R, J_CALF_L, lift > 0.0);
      let dt_ = O[o + O_Q + jt] - LIFT_THIGH; let dc = O[o + O_Q + jc] - LIFT_CALF;
      let unload = (0.45 * clamp(1.0 - liftedF / (0.60 * actorW), 0.0, 1.0) + 0.55 * exp(-liftedF / (0.04 * actorW))) * clamp(stanceF / (0.3 * actorW), 0.0, 1.0);
      let endState = 0.35 * unload
        + 0.25 * clamp((footY - stanceY) / (0.12 * actorSt), 0.0, 1.0)
        + 0.15 * exp(-(comOff * comOff) / 0.0144)
        + 0.25 * exp(-0.8 * (dt_ * dt_ + dc * dc));
      r = 0.15 * upr * upr + 0.10 * exp(-0.25 * hd * hd) + 0.10 * exp(-4.0 * spd * spd) + 0.85 * endState - min(0.3, (otherF + palmF) / actorW);
    }
    var back = 0.0;
    for (var k = 0; k < 8; k++) { back += max(0.0, -O[o + O_Q + J_BACK[k]]); }
    r += 0.22 * headLevelHoriz + 0.14 * headSteady;
    pen += 0.05 * qdN + 0.25 * clamp((back - 0.17) / 0.5, 0.0, 1.0) + (0.55 * metab + 0.35 * fatigue + 0.30 * mechWn) * METAB_SCALE;
    if (lift != 0.0) { EP[ep + E_METRICN] += 1.0; if (liftedF < 0.02 * actorW && stanceF > 0.2 * actorW) { EP[ep + E_METRIC] += 1.0; } }
    if (EP[ep + E_STEP] + 1.0 >= EP[ep + E_GOALZ]) {
      if (lift != 0.0) { EP[ep + E_GOALX] = 0.0; EP[ep + E_STARTDIST] = -lift; EP[ep + E_GOALZ] += 25.0; }
      else { EP[ep + E_GOALX] = EP[ep + E_STARTDIST]; EP[ep + E_GOALZ] += 50.0 + floor(100.0 * EP[ep + E_LEVEL]); }
    }
  } else if (task == T_STAND) {
    fell = pelvisH < 0.52 * actorStandY || up < 0.48;
    let upr = clamp(up, 0.0, 1.0);
    let support = 0.25 * (ob3(o + O_PW + B_FOOT_L * 3).xz + ob3(o + O_PW + B_FOOT_R * 3).xz + ob3(o + O_PW + B_BALL_L * 3).xz + ob3(o + O_PW + B_BALL_R * 3).xz);
    let com3 = ob3(o + O_COM);
    let gV = episodeGravity(ep);
    let comH = max(0.0, com3.y - groundAt);
    // Gravito-inertial plumb-line equilibrium projection onto the deck (exact on flat land AND rewards true sea-legs lean into ship roll!).
    let comProj = com3.xz + comH * (gV.xz / max(-gV.y, 1.0));
    let comOff = length(comProj - support) / actorSt;
    var back = 0.0;
    for (var k = 0; k < 8; k++) { back += max(0.0, -O[o + O_Q + J_BACK[k]]); }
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
          let rx = EP[ep + E_GOALX]; let rz = EP[ep + E_GOALZ]; let ry = EP[ep + E_PREVP + 2];
          let rnx = EP[ep + E_PREVP]; let rnz = EP[ep + E_PREVP + 1];
          let dL = (abs((hL.x - rx) * rnx + (hL.z - rz) * rnz) + abs(hL.y - (ry + 0.04 * actorSt))) / actorSt;
          let dR = (abs((hR.x - rx) * rnx + (hR.z - rz) * rnz) + abs(hR.y - (ry + 0.04 * actorSt))) / actorSt;
          extra = 0.85 * 0.5 * (exp(-12.0 * dL * dL) + exp(-12.0 * dR * dR));
        } else if (sub == 2) {
          let rx = EP[ep + E_GOALX]; let rz = EP[ep + E_GOALZ]; let rm = EP[ep + E_PREVP + 2];
          let rL = abs(length(vec2f(hL.x - rx, hL.z - rz)) - (rm + 0.05 * actorSt)) / actorSt;
          extra = 0.95 * exp(-18.0 * rL * rL) * select(0.2, 1.0, hL.y > 0.95 * actorSt);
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
      let actGaze = select(0.14 * headLevelHoriz + 0.06 * headSteady, 0.12 * headLevelHoriz + 0.14 * headLookGoal + 0.06 * headSteady, EP[ep + E_HASGOAL] > 0.5);
      r = poseGate * (0.30 * upDot * upDot + 0.22 * keepStill + 0.18 * feet + 0.14 * exp(-(comOff * comOff) / 0.0144))
        + 1.50 * poseArm + 0.85 * poseUp + 0.55 * poseAll + actGaze + extra - min(0.3, (otherF + palmF) / actorW);
      pen += 0.04 * qdN + 0.18 * clamp((back - 0.38) / 0.5, 0.0, 1.0) + select(0.0, selfArmPen, tp.taskMode == MODE_BRACE) + (0.45 * metab + 0.30 * fatigue + 0.25 * mechWn) * METAB_SCALE;
      EP[ep + E_METRIC] += 0.55 * poseArm + 0.45 * poseUp; EP[ep + E_METRICN] += 1.0;
    } else {
      fell = pelvisH < 0.55 * actorStandY || up < 0.5 || headH < 0.68 * actorStandHead;
      var se = 0.0; var sw = 0.0;
      for (var j = 0; j < NJ; j++) { let qT = Q_STAND[j] + select(0.0, actorArmAbd, j == J_ABD_L || j == J_ABD_R); let d = O[o + O_Q + j] - qT; se += TEACH_ON[j] * d * d; sw += TEACH_ON[j]; }
      let hd = (pelvisH - actorStandY) / (0.06 * actorSt);
      let headD = (headH - actorStandHead) / (0.08 * actorSt);
      let headTall = exp(-headD * headD);
      let calm = exp(-16.0 * spd * spd) * exp(-25.0 * comOff * comOff);
      let fLw = O[o + O_F] / actorW - 0.5; let fRw = O[o + O_F + 1] / actorW - 0.5;
      let footEven = exp(-(fLw * fLw + fRw * fRw) / 0.08);
      let dynW = 0.20 + 0.80 * calm;
      let standGaze = 0.32 * headLevelHoriz + 0.22 * headSteady;
      r = 0.85 * upr * upr * exp(-0.4 * hd * hd) + 0.26 * upr * upr + 0.18 * exp(-hd * hd) + 0.30 * headTall + standGaze
        + 0.28 * exp(-3.5 * spd * spd) + 0.16 * exp(-30.0 * spd * spd) + 0.18 * footEven
        + calm * (0.24 * exp(-5.0 * se / sw) + 0.18 * exp(-(comOff * comOff) / 0.0081) + 0.12 * feet + 0.24 * footEven)
        - min(0.3, (otherF + palmF) / actorW);
      pen += 0.35 * calm * qdBody + 2.20 * calm * rate + 0.30 * clamp((back - 0.17) / 0.5, 0.0, 1.0) + selfArmPen
        + dynW * (0.55 * metab + 0.45 * fatigue + 0.35 * min(2.0, mechW / (actorW * actorSt)));
      EP[ep + E_METRIC] += 1.0; EP[ep + E_METRICN] += 1.0;
    }
  } else {
    if (EP[ep + E_LEVEL] >= 0.5 && EP[ep + E_STEP] == 225.0 && rand() < 0.5) {
      let ang = select(-1.0, 1.0, rand() < 0.5) * select(0.5 + rand() * 0.9, 0.18 + rand() * 0.24, tp.taskMode == MODE_SPRINT);
      let ca = cos(ang); let sa = sin(ang);
      let nd = vec2f(gdir.x * ca - gdir.y * sa, gdir.x * sa + gdir.y * ca);
      EP[ep + E_GOALX] = pos.x + nd.x * 30.0; EP[ep + E_GOALZ] = pos.z + nd.y * 30.0;
    }
    fell = pelvisH < 0.60 * actorStandY || up < 0.55 || headH < 0.60 * actorStandHead;
    let upr = clamp(up, 0.0, 1.0);
    let fz = vec2f(O[o + O_R + 2], O[o + O_R + 8]);
    let fn_ = max(length(fz), 1e-4);
    let fdir = fz / fn_;
    let facing = clamp(dot(fdir, gdir), -1.0, 1.0);
    let sideways = abs(cv.x * fdir.y - cv.z * fdir.x);
    let hdLow = max(0.0, (actorStandY - 0.075 * actorSt) - pelvisH) / (0.06 * actorSt);
    let hdHigh = max(0.0, pelvisH - (actorStandY + 0.03 * actorSt)) / (0.06 * actorSt);
    let hd = hdLow + hdHigh;
    let moveFrac = clamp(toward / max(speed, 0.45 * sqrt(actorSt)), 0.0, 1.0) * clamp(facing, 0.0, 1.0);
    let footLp = ob3(o + O_PW + B_FOOT_L * 3); let footRp = ob3(o + O_PW + B_FOOT_R * 3);
    let ballLp = ob3(o + O_PW + B_BALL_L * 3); let ballRp = ob3(o + O_PW + B_BALL_R * 3);
    let handLp = ob3(o + O_PW + B_HAND_L * 3); let handRp = ob3(o + O_PW + B_HAND_R * 3);
    let calfL = O[o + O_Q + J_CALF_L]; let calfR = O[o + O_Q + J_CALF_R];
    let ankL = O[o + O_Q + J_ANKLE_L]; let ankR = O[o + O_Q + J_ANKLE_R];
    let footLead = dot((footLp - footRp).xz, fdir) / actorSt;
    let handLead = dot((handLp - handRp).xz, fdir) / actorSt;
    EP[ep + E_PREVP + 1] = 0.985 * EP[ep + E_PREVP + 1] + 0.015 * footLead;
    EP[ep + E_PREVP + 6] = 0.985 * EP[ep + E_PREVP + 6] + 0.015 * handLead;
    let isSprint = tp.taskMode == MODE_SPRINT;
    let isRun = tp.taskMode == MODE_RUN || isSprint;
    let isCarry = tp.taskMode == MODE_CARRY;
    let speedN = speed / sqrt(actorSt);
    let runF = select(0.0, clamp((speedN - 1.5) / 3.0, 0.0, 1.0), isRun);
    let sprintF = select(0.0, clamp((speedN - 3.5) / 3.5, 0.0, 1.0), isSprint);
    let airTarget = mix(mix(0.42, 0.28, runF), 0.25, sprintF) * sqrt(actorSt);
    let walkPass = clamp(0.54 + 0.16 * speedN, 0.62, 0.78);
    let passTarget = mix(mix(walkPass, 0.84, runF), 0.58, sprintF);
    let heelW = select(select(10.0, 10.0 * (1.0 - clamp((speedN - 1.8) / 1.2, 0.0, 1.0)), isRun), 0.0, isSprint);
    let foreW = select(0.0, 6.0 * sprintF, isSprint);
    let knTarget = mix(mix(0.35, 1.05, runF), 1.45, sprintF);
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
        if (!isCarry && alt > 0.5) {
          let pL = EP[ep + E_PREVP + 7];
          let cL = clamp(max(0.0, footLead), 0.0, 1.1);
          EP[ep + E_PREVP + 7] = select(0.65 * pL + 0.35 * cL, cL, pL <= 0.001);
        }
        let heelPitch = clamp(((ballLp.y - footLp.y - actorFlatBallDy) / actorSt + 0.004) / 0.052, 0.0, 1.0);
        let forePitch = clamp(((actorFlatBallDy - (ballLp.y - footLp.y)) / actorSt + 0.002) / 0.045, 0.0, 1.0);
        let sk = max(0.0, calfL - 0.05);
        let heelR = heelPitch * exp(-14.0 * sk * sk);
        let clr = EP[ep + E_PREVP + 2] / actorSt;
        let clrR = clamp(clr / 0.045, 0.0, 1.0) * mix(clamp(1.0 - max(0.0, clr - 0.09) / 0.09, 0.0, 1.0), 1.0, runF);
        let knR = clamp((EP[ep + E_PREVP + 4] - 0.22) / knTarget, 0.0, 1.0) * mix(clamp(1.0 - max(0.0, EP[ep + E_PREVP + 4] - 0.85) / 0.45, 0.0, 1.0), 1.0, runF);
        stepR += alt * airScale * passLen * (7.50 + heelW * heelR + foreW * forePitch + 0.80 * clrR + 0.80 * knR) * moveFrac * taking;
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
        let heelPitch = clamp(((ballRp.y - footRp.y - actorFlatBallDy) / actorSt + 0.004) / 0.052, 0.0, 1.0);
        let forePitch = clamp(((actorFlatBallDy - (ballRp.y - footRp.y)) / actorSt + 0.002) / 0.045, 0.0, 1.0);
        let sk = max(0.0, calfR - 0.05);
        let heelR = heelPitch * exp(-14.0 * sk * sk);
        let clr = EP[ep + E_PREVP + 3] / actorSt;
        let clrR = clamp(clr / 0.045, 0.0, 1.0) * mix(clamp(1.0 - max(0.0, clr - 0.09) / 0.09, 0.0, 1.0), 1.0, runF);
        let knR = clamp((EP[ep + E_PREVP + 5] - 0.22) / knTarget, 0.0, 1.0) * mix(clamp(1.0 - max(0.0, EP[ep + E_PREVP + 5] - 0.85) / 0.45, 0.0, 1.0), 1.0, runF);
        stepR += alt * airScale * passLen * (7.50 + heelW * heelR + foreW * forePitch + 0.80 * clrR + 0.80 * knR) * moveFrac * taking;
        if (-footLead > 0.08) { EP[ep + E_PREVP] = -1.0; }
      }
      EP[ep + E_AIRR] = 0.0; EP[ep + E_PREVP + 3] = 0.0; EP[ep + E_PREVP + 5] = 0.0;
    } else {
      EP[ep + E_AIRR] += 1.0;
      EP[ep + E_PREVP + 3] = max(EP[ep + E_PREVP + 3], footRp.y - footLp.y);
      EP[ep + E_PREVP + 5] = max(EP[ep + E_PREVP + 5], calfR);
    }
    let trailL = clamp((-dot((footLp - pos).xz, fdir) / actorSt - 0.10) / 0.22, 0.0, 1.0) * select(0.0, 1.0, footL);
    let trailR = clamp((-dot((footRp - pos).xz, fdir) / actorSt - 0.10) / 0.22, 0.0, 1.0) * select(0.0, 1.0, footR);
    let toePushL = clamp(((actorFlatBallDy - (ballLp.y - footLp.y)) / actorSt - 0.010) / 0.045, 0.0, 1.0);
    let toePushR = clamp(((actorFlatBallDy - (ballRp.y - footRp.y)) / actorSt - 0.010) / 0.045, 0.0, 1.0);
    let hipExtL = clamp((-O[o + O_Q + J_THIGH_L] - 0.04) / 0.22, 0.0, 1.0);
    let hipExtR = clamp((-O[o + O_Q + J_THIGH_R] - 0.04) / 0.22, 0.0, 1.0);
    let fwdSwingL = select(0.0, clamp((dot((footLp - pos).xz, fdir) / actorSt - 0.05) / 0.25, 0.0, 1.0), !footL);
    let fwdSwingR = select(0.0, clamp((dot((footRp - pos).xz, fdir) / actorSt - 0.05) / 0.25, 0.0, 1.0), !footR);
    let heelPrepL = clamp(((ballLp.y - footLp.y - actorFlatBallDy) / actorSt + 0.004) / 0.050, 0.0, 1.0);
    let heelPrepR = clamp(((ballRp.y - footRp.y - actorFlatBallDy) / actorSt + 0.004) / 0.050, 0.0, 1.0);
    let toeRollR = (1.0 - runF) * (0.40 * (trailL * toePushL + trailR * toePushR) + 0.28 * (trailL * hipExtL + trailR * hipExtR) + 0.85 * (fwdSwingL * heelPrepL + fwdSwingR * heelPrepR)) * moveFrac * taking;
    let peakFootW = max(O[o + O_F], O[o + O_F + 1]) / actorW;
    let stompPen = (1.0 - runF) * 0.45 * clamp((peakFootW - 1.24) / 0.45, 0.0, 1.0);
    let limp = 0.35 * clamp((abs(EP[ep + E_PREVP + 1]) - 0.04) / 0.10, 0.0, 1.0)
      + select(0.30 * clamp((abs(EP[ep + E_PREVP + 6]) - 0.05) / 0.12, 0.0, 1.0), 0.0, isCarry);
    let shldrLp = ob3(o + O_PW + B_SHOULDER_L * 3); let shldrRp = ob3(o + O_PW + B_SHOULDER_R * 3);
    let hLRel = dot((handLp - shldrLp).xz, fdir) / actorSt; let hRRel = dot((handRp - shldrRp).xz, fdir) / actorSt;
    let fHalf = 0.5 * footLead;
    let armDen = select(0.018, 0.028, isRun);
    let armAnti = 0.5 * (tanh(-hLRel * fHalf / armDen) + tanh(hRRel * fHalf / armDen)) * taking;
    let runPump = select(0.0, clamp((speedN - 1.8) / 1.4, 0.0, 1.0), isRun);
    let targetElb = mix(mix(0.45, 1.50, runPump), 1.62, sprintF);
    let elbL = O[o + O_Q + J_ELBOW_L] - targetElb; let elbR = O[o + O_Q + J_ELBOW_R] - targetElb;
    let eElbL = exp(-3.5 * elbL * elbL); let eElbR = exp(-3.5 * elbR * elbR);
    let elbowRunR = runPump * select(0.55, 1.15, isSprint) * (0.35 * (eElbL + eElbR) + 0.30 * eElbL * eElbR);
    let lxVec = vec2f(O[o + O_R + 0], O[o + O_R + 6]);
    let ldir = lxVec / max(length(lxVec), 1e-4);
    let crossL = max(0.0, 0.11 - dot((handLp - pos).xz, ldir) / actorSt);
    let crossR = max(0.0, 0.11 + dot((handRp - pos).xz, ldir) / actorSt);
    let armCrossPen = select(runPump * (1.15 * (crossL + crossR) / 0.14), 0.0, isCarry);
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
    // Active world-space gaze intent replaces rigid zero-angle neck pinning: keep the inter-pupillary line level
    // with the world horizon (headRollLevel), turn head actively toward travel direction gdir, and damp angular whip.
    let headIntent = 0.45 * headLevelPath + 0.22 * headLookGoal + 0.35 * headSteady;
    var back = 0.0;
    for (var k = 0; k < 8; k++) { back += max(0.0, -O[o + O_Q + J_BACK[k]]); }
    // Whole-body walking posture: natural slight forward lean (~2-7 deg, head 1.5..12 cm ahead of pelvis) is free so
    // gait initiates by tipping gently forward off the ankles rather than tilting backward and flinging the hands forward;
    // leaning the pelvis or upper torso/head backward behind the hips is penalized equally to excessive hunching.
    let headFwd = dot((ob3(o + O_PW + B_HEAD * 3) - pos).xz, fdir) / actorSt;
    let backPelv = max(0.0, O[o + O_R + 5] - select(0.0, 0.08, isCarry));
    let backTrunk = select(max(0.0, mix(-0.015, 0.015, moveFrac) - headFwd), 0.0, isCarry);
    let backEx = backPelv + 1.8 * backTrunk;
    let leanBack = 1.40 * backEx / (0.16 + backEx) + 1.40 * backEx;
    let maxFwdTilt = mix(mix(0.14, 0.34, runF), 0.58, sprintF);
    let maxHeadFwd = mix(mix(0.12, 0.30, runF), 0.48, sprintF);
    let fwdEx = max(0.0, -O[o + O_R + 5] - maxFwdTilt) + max(0.0, headFwd - maxHeadFwd);
    let leanFwd = 1.40 * fwdEx / (0.20 + fwdEx) + 1.20 * fwdEx;
    let rollPen = 0.45 * clamp((abs(O[o + O_R + 3]) - 0.04) / 0.16, 0.0, 1.0);
    let stanceKnee = select(select(0.0, max(0.0, calfR - 0.14), footR && !footL), max(0.0, calfL - 0.14), footL && !footR);
    let stanceAnk = select(select(0.0, max(0.0, -ankR - 0.22), footR && !footL), max(0.0, -ankL - 0.22), footL && !footR);
    let stanceR = (1.0 - runF) * (0.26 * exp(-6.0 * stanceKnee * stanceKnee) + 0.12 * exp(-5.0 * stanceAnk * stanceAnk)) * select(0.0, 1.0, footL != footR);
    let svDen = select(select(0.28, max(0.45, 0.18 * speed), isRun), max(1.30, 0.30 * speed), isSprint);
    let sv = (toward - speed) / svDen;
    let strideGate = select(0.25 + 0.75 * clamp(EP[ep + E_PREVP + 7] / passTarget, 0.0, 1.0), 1.0, isCarry);
    let vRat = clamp(toward / max(speed, 0.40), -0.3, 1.10);
    let vCore = select(0.45 * vRat + 0.65 * exp(-sv * sv), 0.40 * vRat + 0.65 * max(0.0, vRat) * max(0.0, vRat) + 0.70 * exp(-sv * sv), isSprint);
    let velR = select(select(1.0, 2.2, isRun), 5.8, isSprint) * vCore * clamp(facing, 0.0, 1.0) * taking * strideGate;
    let uprWalk = select(upr, clamp((up + select(0.06, 0.14, isSprint)) / select(1.06, 1.14, isSprint), 0.0, 1.0), isRun);
    let flightTerm = select(-select(0.0, 0.25, !footL && !footR), select(0.0, select(3.00, 4.20, isSprint) * clamp((speedN - 1.9) / 1.0, 0.0, 1.0) * moveFrac, !footL && !footR), isRun);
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
      kinRefR = KIN_REF_W * exp(-3.0 * bestE) * (0.20 + 0.80 * moveFrac) * taking;
    }
    let walkPosture = (0.06 + 0.94 * moveFrac) * (0.25 * clamp(facing, -1.0, 1.0) + 0.34 * uprWalk * uprWalk + headIntent);
    r = velR
      + walkPosture + armBonus + kinRefR + stanceR + stepR + toeRollR + flightTerm
      - limp - leanBack - leanFwd - stompPen - rollPen - armCrossPen - 0.35 * min(1.0, max(0.0, sideways - select(0.15, 0.24, isRun)) / 0.30)
      - min(0.3, (otherF + palmF) / actorW);
    if (isSprint) { pen -= 0.55 * rate + 0.12 * effort; }
    let metabW = select(select(2.40, 0.45, isRun), 0.12, isSprint) * METAB_SCALE;
    let fatW = select(select(0.45, 0.25, isRun), 0.10, isSprint) * METAB_SCALE;
    let mechWW = select(select(0.85, 0.12, isRun), 0.04, isSprint) * METAB_SCALE;
    pen += 0.04 * qdN + 0.30 * clamp((back - 0.25) / 0.45, 0.0, 1.0) + select(selfArmPen, 0.0, isCarry) + metabW * metab + fatW * fatigue + mechWW * min(select(2.5, 4.0, isRun), mechW / (actorW * actorSt));
    if (!isSprint || EP[ep + E_STEP] >= 60.0) {
      EP[ep + E_METRIC] += clamp(toward / speed, -0.5, 1.3) * clamp(facing, 0.0, 1.0); EP[ep + E_METRICN] += 1.0;
    }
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
      let req = select(25.0, 15.0, tp.taskMode == MODE_RISE_CROUCH || tp.taskMode == MODE_QUAD_KNEEL || tp.taskMode == MODE_KNEEL_HALF || tp.taskMode == MODE_QUAD_HALF);
      success = select(0.0, 1.0, !fell && stood && EP[ep + E_STOODSTEPS] >= req);
      metric = select(10.0, EP[ep + E_STOODAT] * 0.02, stood);
    } else if (task == T_STANDUP) {
      let stood = EP[ep + E_STOODAT] >= 0.0;
      let req = 25.0;
      let tkClean = select(true, EP[ep + E_METRICN] < 12.0, tp.taskMode == MODE_DEFAULT || tp.taskMode == MODE_QUAD_STAND);
      success = select(0.0, 1.0, !fell && stood && EP[ep + E_STOODSTEPS] >= req && tkClean);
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
  OBSRAW[e * RAW + OBS + 1] = EP[ep + E_MBHEAD + MB_H_ARM_ABD];
  EP[ep + E_FRESH] = 0.0;
  let actorMRat = max(EP[ep + E_MBHEAD + MB_H_MASS_RATIO], 0.12);
  let actorStandY = max(EP[ep + E_MBHEAD + MB_H_STAND_Y], 0.35);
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
  let gVec = episodeGravity(ep);
  C[c + C_GRAV] = gVec.x; C[c + C_GRAV + 1] = gVec.y; C[c + C_GRAV + 2] = gVec.z;
  C[c + C_MU] = 0.85; C[c + C_MODE] = 1.0; C[c + C_STIFF] = 1.0;
  if (i32(EP[ep + E_TASK]) == T_ONEFOOT) {
    let hold = 900.0 * actorMRat * max(0.0, 1.0 - EP[ep + E_LEVEL] / 0.6);
    let o = e * OU;
    C[c + C_EXTF] = -hold * O[o + O_POS] - 0.1 * hold * O[o + O_COMV];
    C[c + C_EXTF + 2] = -hold * O[o + O_POS + 2] - 0.1 * hold * O[o + O_COMV + 2];
    C[c + C_EXTF + 1] = max(0.0, 3.0 * hold * (actorStandY - O[o + O_POS + 1]) - 0.3 * hold * O[o + O_COMV + 1]);
  }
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
    let halfLoad = -0.5 * EP[ep + E_PREVP + 7] * actorMRat;
    C[c + C_HANDFL + 1] = halfLoad; C[c + C_HANDFR + 1] = halfLoad;
  } else if (oTask == T_STAND && tp.taskMode == MODE_HAUL) {
    let ux = EP[ep + E_PREVP]; let uz = EP[ep + E_PREVP + 1];
    let tension = EP[ep + E_PREVP + 2] * actorMRat;
    let rDir = normalize(vec3f(ux, 0.35, uz));
    let wL = 0.30 + 0.40 * (0.5 - 0.5 * cos(EP[ep + E_STEP] * 0.095));
    let wR = 1.0 - wL;
    C[c + C_HANDFL] = rDir.x * tension * wL; C[c + C_HANDFL + 1] = rDir.y * tension * wL; C[c + C_HANDFL + 2] = rDir.z * tension * wL;
    C[c + C_HANDFR] = rDir.x * tension * wR; C[c + C_HANDFR + 1] = rDir.y * tension * wR; C[c + C_HANDFR + 2] = rDir.z * tension * wR;
  } else if (oTask == T_STAND && tp.taskMode == MODE_TILLER) {
    let fLat = -EP[ep + E_PREVP] * EP[ep + E_PREVP + 3] * 0.5 * actorMRat;
    let lx = EP[ep + E_PREVP + 1]; let lz = EP[ep + E_PREVP + 2];
    C[c + C_HANDFL] = lx * fLat; C[c + C_HANDFL + 2] = lz * fLat;
    C[c + C_HANDFR] = lx * fLat; C[c + C_HANDFR + 2] = lz * fLat;
  } else if (oTask == T_STAND && tp.taskMode == MODE_SWORD) {
    C[c + C_HANDFR + 1] = -10.0 * actorMRat;
    C[c + C_HANDFL + 1] = -8.0 * actorMRat;
  }
  if (EP[ep + E_PUSHMAX] > 0.0) {
    if (EP[ep + E_STEP] == EP[ep + E_PUSHNEXT]) {
      let a = rand() * 6.283; let mag = EP[ep + E_PUSHMAX] * actorMRat * (0.4 + 0.6 * rand());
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
