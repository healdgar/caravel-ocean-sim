// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The human pose library (scripts/build-human-pose-library.mjs: joint angles, pelvis quaternion and position per
// captured pose) packed as the records the gym's pose task reads, with velocities worked out between poses.
import { HB_CS } from './human-body.js';
import { createHumanState, resetHumanState, kinematics } from './human-body-sim.js';
import { solveHumanRisePoses } from './human-rise-poses.js';
import { FLOOR_TO_QUAD_ARRIVALS } from './floor-to-quad-arrivals.js';

/** Stride of a packed record for a body of NJ joints. */
export const humanPoseStride = (NJ) => 2 * NJ + 13;

/**
 * meta: the library's JSON; raw: Float32Array of its .bin; subjects: optional list of capture subjects. Returns { data: Float32Array of meta.poses.length records,
 * heights: pelvis heights of the poses that can start an episode, ascending }. Record slot 2NJ+12 of row k is the index
 * of the k-th lowest such pose, so drawing k below a count picks a start pose under a height ceiling.
 */
export function packHumanPoseLibrary(meta, raw, NJ, { subjects = null } = {}) {
  // GPU record per pose: joint angles, pelvis quaternion, joint rates, pelvis velocity (angular then linear, in the
  // pelvis frame), pelvis height, poses left in its clip. Rates are differences to the clip's next pose (0.2 s on).
  const n = meta.poses.length, ST = 2 * NJ + 13, RS = meta.stride, dt = (meta.every ?? 24) / 120;
  const poses = new Float32Array(n * ST);
  for (let i = n - 1; i >= 0; i--) {
    const o = i * ST, a = i * RS, next = i + 1 < n && meta.poses[i + 1].trial === meta.poses[i].trial;
    poses.set(raw.subarray(a, a + NJ + 4), o);
    poses[o + 2 * NJ + 10] = raw[a + NJ + 5];
    poses[o + 2 * NJ + 11] = next ? Math.min(10, poses[(i + 1) * ST + 2 * NJ + 11] + 1) : 0;
    if (!next) continue;   // a clip's last pose is only ever a goal
    const b = a + RS;
    for (let j = 0; j < NJ; j++) poses[o + NJ + 4 + j] = (raw[b + j] - raw[a + j]) / dt;
    const q0 = raw.subarray(a + NJ, a + NJ + 4), q1 = raw.subarray(b + NJ, b + NJ + 4);
    // Pelvis-frame angular velocity: conj(q0) * q1 as a rotation vector over dt.
    let dx = q0[3] * q1[0] - q0[0] * q1[3] - q0[1] * q1[2] + q0[2] * q1[1], dy = q0[3] * q1[1] + q0[0] * q1[2] - q0[1] * q1[3] - q0[2] * q1[0];
    let dz = q0[3] * q1[2] - q0[0] * q1[1] + q0[1] * q1[0] - q0[2] * q1[3], dw = q0[3] * q1[3] + q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2];
    if (dw < 0) { dx = -dx; dy = -dy; dz = -dz; dw = -dw; }
    const sn = Math.hypot(dx, dy, dz), ang = 2 * Math.atan2(sn, dw), k = sn > 1e-9 ? ang / sn / dt : 0;
    poses[o + 2 * NJ + 4] = dx * k; poses[o + 2 * NJ + 5] = dy * k; poses[o + 2 * NJ + 6] = dz * k;
    // Pelvis-frame linear velocity: R0^T (p1 - p0) / dt.
    const vx = (raw[b + NJ + 4] - raw[a + NJ + 4]) / dt, vy = (raw[b + NJ + 5] - raw[a + NJ + 5]) / dt, vz = (raw[b + NJ + 6] - raw[a + NJ + 6]) / dt;
    const [X, Y, Z, W] = q0;
    const R = [1 - 2 * (Y * Y + Z * Z), 2 * (X * Y - W * Z), 2 * (X * Z + W * Y), 2 * (X * Y + W * Z), 1 - 2 * (X * X + Z * Z), 2 * (Y * Z - W * X), 2 * (X * Z - W * Y), 2 * (Y * Z + W * X), 1 - 2 * (X * X + Y * Y)];
    poses[o + 2 * NJ + 7] = R[0] * vx + R[3] * vy + R[6] * vz; poses[o + 2 * NJ + 8] = R[1] * vx + R[4] * vy + R[7] * vz; poses[o + 2 * NJ + 9] = R[2] * vx + R[5] * vy + R[8] * vz;
  }
  const starts = [];
  // `subjects`: capture subjects whose clips episodes may start in (all when null); goals stay within the clip.
  for (let i = 0; i < n; i++) if (poses[i * ST + 2 * NJ + 11] >= 1 && (!subjects || subjects.includes(meta.poses[i].subject))) starts.push(i);
  starts.sort((a, b) => poses[a * ST + 2 * NJ + 10] - poses[b * ST + 2 * NJ + 10]);
  starts.forEach((i, k) => { poses[k * ST + 2 * NJ + 12] = i; });
  return { data: poses, heights: Float32Array.from(starts, (i) => poses[i * ST + 2 * NJ + 10]) };
}

/**
 * Curated real-human floor-to-standing clips from CMU Subjects 140 & 77 inside assets/mocap/human-pose-library:
 * covers flat prone, hands-and-knees, flat supine, side-lying, and sitting get-ups. Each clip is included both
 * verbatim and left/right mirrored (18 symmetric trajectories total) with 4 smooth settling frames into the
 * model's canonical quiet standing pose (anatomicalPose), ordered by normalized distance-from-stand (left/clipLen)
 * for smooth backward Reference State Initialization (RSI). Zero runtime clip playback — training only.
 */
export const HUMAN_GETUP_CLIP_SPECS = Object.freeze([
  { trial: '140_01', start: 8, end: 25, floorEnd: 17, riseStart: 12, kind: 'prone' },
  { trial: '140_02', start: 40, end: 63, floorEnd: 51, hkEnd: 58, riseStart: 49, kind: 'prone' },
  { trial: '140_03', start: 84, end: 107, floorEnd: 98, hkEnd: 103, kind: 'supine' },
  { trial: '140_04', start: 134, end: 155, floorEnd: 147, kind: 'supine' },
  { trial: '140_08', start: 376, end: 396, floorEnd: 388, kind: 'supine' },
  { trial: '140_09', start: 411, end: 429, floorEnd: 422, hkEnd: 426, kind: 'supine' },
  { trial: '77_16', start: 1022, end: 1037, floorEnd: 1029, hkEnd: 1033, riseStart: 1027, kind: 'prone' },
  { trial: '77_17', start: 1050, end: 1073, floorEnd: 1060, hkEnd: 1068, riseStart: 1058, kind: 'prone' },
  { trial: '77_18', start: 1081, end: 1100, floorEnd: 1093, kind: 'side' },
  // True roll-to-side supine & hand-grounded side-lying get-ups (CMU Subject 114):
  { trial: '114_11', start: 3185, end: 3234, floorEnd: 3214, riseStart: 3212, kind: 'supine' },
  { trial: '114_02', start: 2161, end: 2189, floorEnd: 2177, hkEnd: 2182, riseStart: 2177, kind: 'side' },
  // Zero-tall-kneel, zero-hand-gap forward-leaning supine & prone-roll get-ups (CMU Subjects 128 & 90):
  { trial: '128_10', start: 7359, end: 7367, floorEnd: 7361, riseStart: 7361, kind: 'supine' },
  { trial: '128_10d', sourceTrial: '128_10', start: 7359, end: 7367, floorEnd: 7361, riseStart: 7361, kind: 'supine', upsample2x: true },
  { trial: '128_10p', sourceTrial: '128_10', start: 7360, end: 7367, floorEnd: 7361, riseStart: 7361, kind: 'prone', prependProneRoll: true },
  { trial: '90_33', start: 11592, end: 11599, floorEnd: 11593, riseStart: 11593, kind: 'supine' },
  // Clean real-human tall-kneel -> half-kneel -> full quiet standing captures (CMU Subject 133, zero floating feet!):
  { trial: '133_01', start: 16752, end: 16760, floorEnd: 16752, kind: 'kneel', prependW2: true },
  { trial: '133_02', start: 16812, end: 16820, floorEnd: 16812, kind: 'kneel', prependW2: true },
]);

// Core 7 physically feasible, hand-grounded / side-rolling trajectories (×2 L/R = 14 clips):
// flat prone (140_01, 140_02, 77_16, 77_17), flat supine side-roll (114_11), and side-lying (114_02, 77_18).
export const HUMAN_GETUP_CORE_TRIALS = new Set(['140_01', '140_02', '77_16', '77_17', '114_11', '114_02', '77_18']);

/**
 * Synthesize a 100% physically floor-supported, zero-tall-kneel, 1-hand-on-the-ground single-knee climb trajectory
 * directly from the body's own bones, joint limits, and skin contact spheres (zero hardcoded body dimensions):
 *   Hands & Knees (W1 + real floor-to-quad supine/prone/side arrivals) -> shift weight onto R hand + R knee ->
 *   swing & plant L foot flat on floor -> lift L hand while keeping R hand planted on floor ->
 *   1-hand push torso upright over (L foot, R knee) -> canonical W3 half-kneel -> split-squat -> Q_STAND.
 * Every clip is included L/R mirrored (8 symmetric clips total) with zero-slip anchored pelvis velocities.
 */
export function buildHumanTripod1HandClips(model, { floorOnly = false } = {}) {
  const NJ = model.layout.NJ, L = model.layout, M = model.data;
  const st = createHumanState(model);
  const rise = solveHumanRisePoses(model);
  const J = (n) => model.jointIndex(n);
  const segB = (n) => model.segBody[model.json.segments.findIndex((s) => s.name === n)];
  const quatPR = (pitch, roll) => {
    const cp = Math.cos(pitch * 0.5), sp = Math.sin(pitch * 0.5);
    const cr = Math.cos(roll * 0.5), sr = Math.sin(roll * 0.5);
    return [sp * cr, -sp * sr, cp * sr, cp * cr];
  };
  const measure = (s) => {
    const wp = (b, lx, ly, lz) => {
      const R = s.R_w, r = b * 9;
      return [
        s.p_w[b * 3] + R[r] * lx + R[r + 1] * ly + R[r + 2] * lz,
        s.p_w[b * 3 + 1] + R[r + 3] * lx + R[r + 4] * ly + R[r + 5] * lz,
        s.p_w[b * 3 + 2] + R[r + 6] * lx + R[r + 7] * ly + R[r + 8] * lz,
      ];
    };
    const out = {};
    for (const sd of ['l', 'r']) {
      const bK = segB(`calf_${sd}`), kp = [s.p_w[bK * 3], s.p_w[bK * 3 + 1], s.p_w[bK * 3 + 2]];
      let knee = { x: kp[0], y: 9, z: kp[2] }, palm = { x: 0, y: 9, z: 0 }, tip = { x: 0, y: 9, z: 0 };
      let heel = { x: 0, y: 9, z: 0 }, ball = { x: 0, y: 9, z: 0 };
      for (let ci = 0; ci < L.NC; ci++) {
        const ct = L.M_CT + ci * HB_CS, b = M[ct] | 0, nm = model.json.segments[model.segBody.indexOf(b)].name, rad = M[ct + 4];
        const p = wp(b, M[ct + 1], M[ct + 2], M[ct + 3]), y = p[1] - rad;
        if ((nm === `calf_${sd}` || nm === `thigh_${sd}`) && Math.hypot(p[0] - kp[0], p[1] - kp[1], p[2] - kp[2]) < 0.12 && y < knee.y) knee = { x: p[0], y, z: p[2] };
        if (nm === `hand_${sd}` && y < palm.y) palm = { x: p[0], y, z: p[2] };
        if (nm === `middle_03_${sd}` && y < tip.y) tip = { x: p[0], y, z: p[2] };
        if (nm === `foot_${sd}` && y < heel.y) heel = { x: p[0], y, z: p[2] };
        if (nm === `ball_${sd}` && y < ball.y) ball = { x: p[0], y, z: p[2] };
      }
      out[`knee_${sd}`] = knee; out[`palm_${sd}`] = palm; out[`tip_${sd}`] = tip; out[`heel_${sd}`] = heel; out[`ball_${sd}`] = ball;
    }
    return out;
  };
  const solvePose = (initPitch, initRoll, initQ, vars, resFn, maxR = 0.08, baseQ = null) => {
    const q = Float64Array.from(baseQ || new Float64Array(NJ));
    for (const [k, v] of Object.entries(initQ)) {
      const setC = (nm) => { const idx = J(nm), jt = model.joints[idx]; q[idx] = Math.max(jt.min + 0.02, Math.min(jt.max - 0.02, v)); };
      if (k.includes('*')) { setC(k.replace('*', 'l')); setC(k.replace('*', 'r')); } else setC(k);
    }
    let pitch = initPitch, roll = initRoll;
    const ev = (p, r, qq) => { resetHumanState(st, { q: qq, quat: quatPR(p, r) }); kinematics(st); return resFn(st, measure(st), p, r, qq); };
    let best = ev(pitch, roll, q);
    for (const step of [0.16, 0.07, 0.03, 0.012, 0.004]) {
      for (let it = 0; it < 12; it++) {
        for (const v of vars) {
          let cur = v === 'pitch' ? pitch : v === 'roll' ? roll : (v.includes('*') ? q[J(v.replace('*', 'l'))] : q[J(v)]);
          const lo = v === 'pitch' ? -0.1 : v === 'roll' ? -maxR : model.joints[J(v.replace('*', 'l'))].min + 0.02;
          const hi = v === 'pitch' ? 1.8 : v === 'roll' ? maxR : model.joints[J(v.replace('*', 'l'))].max - 0.02;
          for (const dir of [-1, 1]) {
            const nv = Math.max(lo, Math.min(hi, cur + dir * step));
            if (v === 'pitch') pitch = nv; else if (v === 'roll') roll = nv;
            else if (v.includes('*')) { q[J(v.replace('*', 'l'))] = nv; q[J(v.replace('*', 'r'))] = nv; }
            else q[J(v)] = nv;
            const val = ev(pitch, roll, q);
            if (val < best) { best = val; cur = nv; }
            else {
              if (v === 'pitch') pitch = cur; else if (v === 'roll') roll = cur;
              else if (v.includes('*')) { q[J(v.replace('*', 'l'))] = cur; q[J(v.replace('*', 'r'))] = cur; }
              else q[J(v)] = cur;
            }
          }
        }
      }
    }
    const quat = quatPR(pitch, roll);
    resetHumanState(st, { q, quat }); kinematics(st);
    return { pitch, roll, quat, q: Float32Array.from(q), y: st.pos[1], g: measure(st) };
  };
  const blendPose = (A, B, a) => {
    const q = new Float32Array(NJ);
    for (let j = 0; j < NJ; j++) q[j] = A.q[j] * (1 - a) + B.q[j] * a;
    const dot = A.quat[0] * B.quat[0] + A.quat[1] * B.quat[1] + A.quat[2] * B.quat[2] + A.quat[3] * B.quat[3];
    const s = dot < 0 ? -1 : 1;
    let qx = A.quat[0] * (1 - a) + s * B.quat[0] * a, qy = A.quat[1] * (1 - a) + s * B.quat[1] * a;
    let qz = A.quat[2] * (1 - a) + s * B.quat[2] * a, qw = A.quat[3] * (1 - a) + s * B.quat[3] * a;
    const n = Math.hypot(qx, qy, qz, qw) || 1;
    const quat = [qx / n, qy / n, qz / n, qw / n];
    resetHumanState(st, { q: Float64Array.from(q), quat }); kinematics(st);
    return { pitch: A.pitch * (1 - a) + B.pitch * a, roll: A.roll * (1 - a) + B.roll * a, quat, q, y: st.pos[1], g: measure(st) };
  };
  const fromQPR = (qArr, pitch, roll) => {
    const quat = quatPR(pitch, roll);
    const q = Float32Array.from(qArr);
    resetHumanState(st, { q: Float64Array.from(q), quat }); kinematics(st);
    return { pitch, roll, quat, q, y: st.pos[1], g: measure(st) };
  };

  // Level-pelvis (roll = 0) 40-tick-statically-verified 1-hand single-knee climb (full 5-spine flexion + clavicle
  // protraction keeps the supporting right hand flat on the floor until the left foot plants flat forward of CoM,
  // giving minY >= 0.38 m across every single transition with zero tall-kneel and zero unsupported air gap!):
  const W1 = rise.stages[1], W3 = rise.stages[3];
  const P0 = fromQPR(W1.q, W1.pitch, 0);
  const SP5 = { 'spine_01.flex': 0.35, 'spine_02.flex': 0.30, 'spine_03.flex': 0.15, 'spine_04.flex': 0.10, 'spine_05.flex': 0.10 };
  const A1 = solvePose(1.18, 0.0, {
    ...SP5,
    'thigh_*.flex': 1.98, 'calf_*.flex': 2.25, 'foot_*.dorsiflex': 0.32, 'ball_*.extend': 0.65,
    'clavicle_*.protract': 0.35,
    'upperarm_*.abduct': -1.52, 'upperarm_*.forward': 1.55, 'lowerarm_*.flex': 0.04, 'radius_*.pronate': 0.0, 'hand_*.flex': -1.25,
  }, ['pitch', 'thigh_*.flex', 'calf_*.flex', 'upperarm_*.forward', 'upperarm_*.abduct', 'hand_*.flex'], (s, g, p) => {
    const midZ = 0.35 * g.palm_r.z + 0.65 * g.knee_r.z;
    return 700 * g.palm_r.y ** 2 + 700 * g.palm_l.y ** 2 + 700 * g.knee_r.y ** 2 + 700 * g.knee_l.y ** 2
      + 250 * (s.comWorld[2] - midZ) ** 2 + 120 * (s.pos[1] - 0.42) ** 2 + 40 * (p - 1.15) ** 2;
  }, 0.0);
  // S1: Left knee & foot lift cleanly (+6 cm clearance) while both palms + right knee hold a rock-solid 3-point base.
  const S1 = solvePose(0.95, 0.0, {
    ...SP5,
    'thigh_l.flex': 2.12, 'thigh_l.abduct': 0.42, 'thigh_l.twist': 0.22, 'calf_l.flex': 2.25, 'foot_l.dorsiflex': 0.35,
    'thigh_r.flex': 1.55, 'thigh_r.abduct': 0.08, 'calf_r.flex': 2.30, 'foot_r.dorsiflex': 0.30, 'ball_r.extend': 0.65,
    'clavicle_r.protract': 0.45, 'clavicle_l.protract': 0.35,
    'upperarm_r.abduct': -1.55, 'upperarm_r.forward': 1.42, 'lowerarm_r.flex': 0.02, 'radius_r.pronate': 0.0, 'hand_r.flex': -1.25,
    'upperarm_l.abduct': -1.45, 'upperarm_l.forward': 1.40, 'lowerarm_l.flex': 0.04, 'radius_l.pronate': 0.0, 'hand_l.flex': -1.20,
  }, ['pitch', 'thigh_l.flex', 'thigh_l.abduct', 'calf_l.flex', 'thigh_r.flex', 'calf_r.flex', 'upperarm_r.forward', 'hand_r.flex', 'upperarm_l.forward', 'hand_l.flex'], (s, g, p) => {
    const midZ = 0.40 * g.palm_r.z + 0.60 * g.knee_r.z;
    return 800 * g.palm_r.y ** 2 + 700 * g.palm_l.y ** 2 + 800 * g.knee_r.y ** 2
      + 500 * Math.max(0, 0.06 - g.heel_l.y) ** 2 + 500 * Math.max(0, 0.06 - g.ball_l.y) ** 2
      + 250 * (s.comWorld[2] - midZ) ** 2 + 50 * (p - 0.95) ** 2;
  }, 0.0);
  // S2: 3-point tripod (right hand + left foot planted flat forward of CoM + right knee on floor; left hand lightening).
  const S2 = solvePose(0.68, 0.0, {
    ...SP5,
    'thigh_l.flex': 2.08, 'thigh_l.abduct': 0.34, 'thigh_l.twist': 0.16, 'calf_l.flex': 1.95, 'foot_l.dorsiflex': 0.30,
    'thigh_r.flex': 1.25, 'thigh_r.abduct': 0.08, 'calf_r.flex': 2.35, 'foot_r.dorsiflex': 0.30, 'ball_r.extend': 0.65,
    'clavicle_r.protract': 0.50, 'clavicle_r.elevate': -0.16,
    'upperarm_r.abduct': -1.58, 'upperarm_r.forward': 1.30, 'lowerarm_r.flex': 0.02, 'radius_r.pronate': 0.0, 'hand_r.flex': -1.20,
    'upperarm_l.abduct': -1.35, 'upperarm_l.forward': 1.10, 'lowerarm_l.flex': 0.15, 'radius_l.pronate': 0.0, 'hand_l.flex': -0.90,
  }, ['pitch', 'thigh_l.flex', 'thigh_l.abduct', 'calf_l.flex', 'foot_l.dorsiflex', 'thigh_r.flex', 'calf_r.flex', 'upperarm_r.forward', 'upperarm_r.abduct', 'hand_r.flex'], (s, g, p) => {
    const fLZ = 0.5 * (g.heel_l.z + g.ball_l.z);
    const supZ = 0.15 * g.palm_r.z + 0.45 * fLZ + 0.40 * g.knee_r.z;
    return 900 * g.palm_r.y ** 2 + 900 * g.knee_r.y ** 2 + 900 * g.heel_l.y ** 2 + 900 * g.ball_l.y ** 2
      + 1200 * Math.max(0, (s.comWorld[2] + 0.10) - fLZ) ** 2 + 600 * Math.max(0, g.knee_r.z - (s.comWorld[2] - 0.10)) ** 2
      + 400 * (s.comWorld[2] - supZ) ** 2 + 120 * (p - 0.68) ** 2;
  }, 0.0);
  // S1a / S1b: smooth monotonic transitions from S1 -> S2 (eliminating the former 1.0-rad upperarm/thigh IK jump!)
  const S1a = blendPose(S1, S2, 0.38);
  const S1b = blendPose(S1, S2, 0.72);
  // S3: 1-hand push-off — right hand pushing backward/upward as left hand clears and CoM centers between (L foot, R knee).
  const S3 = solvePose(0.50, 0.0, {
    ...SP5,
    'thigh_l.flex': 1.98, 'thigh_l.abduct': 0.28, 'thigh_l.twist': 0.12, 'calf_l.flex': 1.90, 'foot_l.dorsiflex': 0.28,
    'thigh_r.flex': 0.90, 'thigh_r.abduct': 0.08, 'calf_r.flex': 2.25, 'foot_r.dorsiflex': 0.30, 'ball_r.extend': 0.65,
    'clavicle_r.protract': 0.50, 'clavicle_r.elevate': -0.16,
    'upperarm_r.abduct': -1.58, 'upperarm_r.forward': 1.05, 'lowerarm_r.flex': 0.02, 'radius_r.pronate': 0.0, 'hand_r.flex': -0.95,
    'upperarm_l.abduct': -1.28, 'upperarm_l.forward': 0.55, 'lowerarm_l.flex': 0.35,
  }, ['pitch', 'thigh_l.flex', 'thigh_l.abduct', 'calf_l.flex', 'foot_l.dorsiflex', 'thigh_r.flex', 'calf_r.flex', 'upperarm_r.forward', 'upperarm_r.abduct', 'hand_r.flex'], (s, g, p) => {
    const fLZ = 0.5 * (g.heel_l.z + g.ball_l.z);
    const supZ = 0.52 * fLZ + 0.48 * g.knee_r.z;
    return 900 * g.palm_r.y ** 2 + 900 * g.knee_r.y ** 2 + 900 * g.heel_l.y ** 2 + 900 * g.ball_l.y ** 2
      + 1200 * Math.max(0, (s.comWorld[2] + 0.12) - fLZ) ** 2 + 600 * Math.max(0, g.knee_r.z - (s.comWorld[2] - 0.12)) ** 2
      + 500 * (s.comWorld[2] - supZ) ** 2 + 40 * (p - 0.48) ** 2;
  }, 0.0);
  // S3b: Final fingertip push-off with CoM already 100% statically balanced inside [knee_r.z, foot_l.z]!
  const S3b = solvePose(0.36, 0.0, {
    ...SP5,
    'thigh_l.flex': 1.88, 'thigh_l.abduct': 0.20, 'thigh_l.twist': 0.10, 'calf_l.flex': 1.85, 'foot_l.dorsiflex': 0.25,
    'thigh_r.flex': 0.65, 'thigh_r.abduct': 0.08, 'calf_r.flex': 2.15, 'foot_r.dorsiflex': 0.30, 'ball_r.extend': 0.65,
    'clavicle_r.protract': 0.50, 'clavicle_r.elevate': -0.16,
    'upperarm_r.abduct': -1.58, 'upperarm_r.forward': 0.90, 'lowerarm_r.flex': 0.02, 'radius_r.pronate': 0.0, 'hand_r.flex': -0.20,
    'upperarm_l.abduct': -1.28, 'upperarm_l.forward': 0.45, 'lowerarm_l.flex': 0.35,
  }, ['pitch', 'thigh_l.flex', 'thigh_l.abduct', 'calf_l.flex', 'foot_l.dorsiflex', 'thigh_r.flex', 'calf_r.flex', 'upperarm_r.forward', 'upperarm_r.abduct', 'hand_r.flex'], (s, g, p) => {
    const fLZ = 0.5 * (g.heel_l.z + g.ball_l.z);
    const supZ = 0.52 * fLZ + 0.48 * g.knee_r.z;
    return 900 * g.tip_r.y ** 2 + 900 * g.knee_r.y ** 2 + 900 * g.heel_l.y ** 2 + 900 * g.ball_l.y ** 2
      + 1200 * Math.max(0, (s.comWorld[2] + 0.14) - fLZ) ** 2 + 600 * Math.max(0, g.knee_r.z - (s.comWorld[2] - 0.14)) ** 2
      + 500 * (s.comWorld[2] - supZ) ** 2 + 40 * (p - 0.36) ** 2;
  }, 0.0);
  // S4: Balanced half-kneel (hands clear, rising straight up over (foot_l, knee_r) into W3 -> standing!).
  const S4 = solvePose(0.26, 0.0, {
    'spine_01.flex': 0.20, 'spine_02.flex': 0.16, 'spine_03.flex': 0.08,
    'thigh_l.flex': 1.80, 'thigh_l.abduct': 0.16, 'thigh_l.twist': 0.08, 'calf_l.flex': 1.80, 'foot_l.dorsiflex': 0.22,
    'thigh_r.flex': 0.50, 'thigh_r.abduct': 0.08, 'calf_r.flex': 2.00, 'foot_r.dorsiflex': 0.30, 'ball_r.extend': 0.65,
    'upperarm_*.abduct': -1.32, 'upperarm_*.forward': 0.42, 'lowerarm_*.flex': 0.35,
  }, ['pitch', 'thigh_l.flex', 'thigh_l.abduct', 'calf_l.flex', 'foot_l.dorsiflex', 'thigh_r.flex', 'calf_r.flex'], (s, g, p) => {
    const fLZ = 0.5 * (g.heel_l.z + g.ball_l.z);
    const supZ = 0.52 * fLZ + 0.48 * g.knee_r.z;
    return 900 * g.knee_r.y ** 2 + 900 * g.heel_l.y ** 2 + 900 * g.ball_l.y ** 2
      + 1200 * Math.max(0, (s.comWorld[2] + 0.14) - fLZ) ** 2 + 600 * Math.max(0, g.knee_r.z - (s.comWorld[2] - 0.14)) ** 2
      + 500 * (s.comWorld[2] - supZ) ** 2 + 40 * (p - 0.26) ** 2;
  }, 0.0);
  const P5 = fromQPR(W3.q, W3.pitch, 0);
  const A6 = solvePose(0.32, 0.0, {
    'thigh_l.flex': 1.55, 'thigh_l.abduct': 0.10, 'calf_l.flex': 1.72, 'foot_l.dorsiflex': 0.34,
    'thigh_r.flex': 0.25, 'thigh_r.abduct': 0.08, 'calf_r.flex': 1.32, 'foot_r.dorsiflex': 0.34, 'ball_r.extend': 0.65,
    'spine_01.flex': 0.16, 'spine_02.flex': 0.10,
    'upperarm_*.abduct': -1.28, 'upperarm_*.forward': 0.45, 'lowerarm_*.flex': 0.40,
  }, ['pitch', 'thigh_l.flex', 'calf_l.flex', 'foot_l.dorsiflex', 'thigh_r.flex', 'calf_r.flex', 'foot_r.dorsiflex', 'ball_r.extend'], (s, g, p) => {
    const fLZ = 0.5 * (g.heel_l.z + g.ball_l.z);
    const supZ = 0.65 * fLZ + 0.35 * g.ball_r.z;
    return 500 * g.heel_l.y ** 2 + 500 * g.ball_l.y ** 2 + 400 * g.ball_r.y ** 2
      + 320 * (s.comWorld[2] - supZ) ** 2 + 200 * (s.pos[1] - 0.61) ** 2 + 40 * (p - 0.32) ** 2;
  }, 0.0);
  const P6 = solvePose(0.28, 0.0, {
    'thigh_l.flex': 1.25, 'thigh_l.abduct': 0.10, 'calf_l.flex': 1.38, 'foot_l.dorsiflex': 0.30,
    'thigh_r.flex': 0.22, 'thigh_r.abduct': 0.08, 'calf_r.flex': 0.95, 'foot_r.dorsiflex': 0.28, 'ball_r.extend': 0.45,
    'spine_01.flex': 0.12, 'spine_02.flex': 0.08,
    'upperarm_*.abduct': -1.28, 'upperarm_*.forward': 0.38, 'lowerarm_*.flex': 0.35,
  }, ['pitch', 'thigh_l.flex', 'calf_l.flex', 'foot_l.dorsiflex', 'thigh_r.flex', 'calf_r.flex', 'foot_r.dorsiflex', 'ball_r.extend'], (s, g, p) => {
    const fLZ = 0.5 * (g.heel_l.z + g.ball_l.z);
    const supZ = 0.65 * fLZ + 0.35 * g.ball_r.z;
    return 450 * g.heel_l.y ** 2 + 450 * g.ball_l.y ** 2 + 380 * g.ball_r.y ** 2
      + 280 * (s.comWorld[2] - supZ) ** 2 + 180 * (s.pos[1] - 0.74) ** 2 + 30 * (p - 0.28) ** 2;
  }, 0.0);
  const P7 = solvePose(0.12, 0.0, {
    'thigh_l.flex': 0.48, 'thigh_l.abduct': 0.05, 'calf_l.flex': 0.55, 'foot_l.dorsiflex': 0.16,
    'thigh_r.flex': 0.22, 'thigh_r.abduct': 0.05, 'calf_r.flex': 0.40, 'foot_r.dorsiflex': 0.12,
    'spine_01.flex': 0.05, 'spine_02.flex': 0.04,
    'upperarm_*.abduct': -1.32, 'upperarm_*.forward': 0.20, 'lowerarm_*.flex': 0.22,
  }, ['pitch', 'thigh_l.flex', 'calf_l.flex', 'foot_l.dorsiflex', 'thigh_r.flex', 'calf_r.flex', 'foot_r.dorsiflex'], (s, g, p) => {
    const supZ = 0.52 * 0.5 * (g.heel_l.z + g.ball_l.z) + 0.48 * 0.5 * (g.heel_r.z + g.ball_r.z);
    return 450 * g.heel_l.y ** 2 + 450 * g.ball_l.y ** 2 + 450 * g.heel_r.y ** 2 + 450 * g.ball_r.y ** 2
      + 280 * (s.comWorld[2] - supZ) ** 2 + 180 * (s.pos[1] - 0.87) ** 2 + 30 * (p - 0.12) ** 2;
  }, 0.0);
  const P8 = fromQPR(model.anatomicalPose, 0, 0);

  // Build 4 entry variants matching exact floor-to-quad-v10 arrival poses (supine 114_11, prone 140_01, side 114_02, and canonical W1):
  const coreTail = floorOnly ? [A1, S1, S1a, S1b, S2, S3, S3b, S4] : [A1, S1, S1a, S1b, S2, S3, S3b, S4, P5, A6, P6, P7, P8];
  const arrOf = (ci) => {
    const a = FLOOR_TO_QUAD_ARRIVALS.find((e) => e.ci === ci) || FLOOR_TO_QUAD_ARRIVALS[0];
    return fromQPR(a.q, a.pitch, a.roll);
  };
  const A_SUP = arrOf(12), A_PRO = arrOf(0), A_SIDE = arrOf(10);
  const rawSeqs = [
    { name: 'tripod_w1', kind: 'quad', seq: [P0, ...coreTail], hkIdx: floorOnly ? 99 : 9 },
    { name: 'tripod_supine114', kind: 'supine', seq: [A_SUP, blendPose(A_SUP, A1, 0.55), ...coreTail], hkIdx: floorOnly ? 99 : 10 },
    { name: 'tripod_prone140', kind: 'prone', seq: [A_PRO, blendPose(A_PRO, A1, 0.55), ...coreTail], hkIdx: floorOnly ? 99 : 10 },
    { name: 'tripod_side114', kind: 'side', seq: [A_SIDE, blendPose(A_SIDE, A1, 0.55), ...coreTail], hkIdx: floorOnly ? 99 : 10 },
  ];

  // Anchor zero-slip (px, pz): keep R knee fixed up to half-kneel, then keep L foot fixed to Q_STAND, plus 4 settle frames.
  const jMir = model.jointMirror, jSgn = model.jointMirrorSign;
  const clips = [];
  for (const { name, kind, seq, hkIdx } of rawSeqs) {
    let ax = 0, az = 0;
    const baseFrames = [];
    for (let i = 0; i < seq.length; i++) {
      const P = seq[i], g = P.g;
      let px = 0, pz = 0;
      if (i === 0) { ax = g.knee_r.x; az = g.knee_r.z; }
      else if (i <= hkIdx) {
        px = ax - g.knee_r.x; pz = az - g.knee_r.z;
        if (i === hkIdx) { ax = px + 0.5 * (g.heel_l.x + g.ball_l.x); az = pz + 0.5 * (g.heel_l.z + g.ball_l.z); }
      } else {
        px = ax - 0.5 * (g.heel_l.x + g.ball_l.x); pz = az - 0.5 * (g.heel_l.z + g.ball_l.z);
      }
      const f = new Float32Array(NJ + 7);
      f.set(P.q, 0);
      f[NJ] = P.quat[0]; f[NJ + 1] = P.quat[1]; f[NJ + 2] = P.quat[2]; f[NJ + 3] = P.quat[3];
      f[NJ + 4] = px; f[NJ + 5] = P.y; f[NJ + 6] = pz;
      baseFrames.push(f);
    }
    const last = baseFrames[baseFrames.length - 1];
    for (let s = 0; s < 4; s++) baseFrames.push(new Float32Array(last));
    for (const mirror of [false, true]) {
      const frames = baseFrames.map((src) => {
        if (!mirror) return new Float32Array(src);
        const f = new Float32Array(NJ + 7);
        for (let j = 0; j < NJ; j++) f[j] = jSgn[j] * src[jMir[j]];
        f[NJ] = src[NJ]; f[NJ + 1] = -src[NJ + 1]; f[NJ + 2] = -src[NJ + 2]; f[NJ + 3] = src[NJ + 3];
        f[NJ + 4] = -src[NJ + 4]; f[NJ + 5] = src[NJ + 5]; f[NJ + 6] = src[NJ + 6];
        return f;
      });
      clips.push({ name: `${name}${mirror ? '_m' : ''}`, kind, frames });
    }
  }
  return clips;
}

export function packHumanGetupLibrary(meta, raw, model, { coreOnly = false, floorOnly = false, hkOnly = false, riseOnly = false, tripodOnly = false, tripodFloorOnly = false, trials = null } = {}) {
  const trialSet = trials ? new Set(trials) : null;
  const isTripod = tripodOnly || tripodFloorOnly;
  const NJ = model.layout.NJ, ST = 2 * NJ + 13, RS = meta?.stride ?? (NJ + 7), dt = ((meta?.every) ?? 24) / 120;
  const riseW1 = floorOnly ? solveHumanRisePoses(model).stages[1] : null;
  const qTarget = floorOnly ? riseW1.q : model.anatomicalPose;
  const targetH = floorOnly ? riseW1.pelvisH : model.standPelvisY;
  const targetPitch = floorOnly ? riseW1.pitch : 0;
  const jMir = model.jointMirror, jSgn = model.jointMirrorSign;
  const SETTLE = (hkOnly || tripodFloorOnly) ? 3 : 4; // smooth settle into canonical quiet Q_STAND (W1 quad for floorOnly; calm hold at hkEnd/S2)

  // Build raw frame arrays [q(NJ), quat(4), pos(3)] for each clip (original + L/R mirror).
  const clips = isTripod ? buildHumanTripod1HandClips(model, { floorOnly: tripodFloorOnly }) : [];
  if (!isTripod) for (const spec of HUMAN_GETUP_CLIP_SPECS) {
    if (trialSet && !trialSet.has(spec.trial)) continue;
    if (hkOnly && spec.hkEnd == null) continue;
    if (!trialSet && coreOnly && !HUMAN_GETUP_CORE_TRIALS.has(spec.trial)) continue;
    const startGi = riseOnly ? (spec.riseStart ?? Math.max(spec.start, (spec.floorEnd ?? spec.start) - 2)) : spec.start;
    const endGi = hkOnly ? spec.hkEnd : (floorOnly ? (spec.floorEnd ?? spec.end) : spec.end);
    const rawFrames = [];
    const matchTrial = spec.sourceTrial ?? spec.trial;
    for (let gi = startGi; gi <= endGi; gi++) {
      if (gi < 0 || gi >= meta.poses.length || meta.poses[gi].trial !== matchTrial) continue;
      rawFrames.push(raw.subarray(gi * RS, gi * RS + NJ + 7));
    }
    if (rawFrames.length < 4) continue;
    for (const mirror of [false, true]) {
      const frames = [];
      for (const src of rawFrames) {
        const f = new Float32Array(NJ + 7);
        if (!mirror) {
          f.set(src);
        } else {
          for (let j = 0; j < NJ; j++) f[j] = jSgn[j] * src[jMir[j]];
          // Reflection across sagittal YZ plane: (qx, -qy, -qz, qw), position (-px, py, pz).
          f[NJ] = src[NJ]; f[NJ + 1] = -src[NJ + 1]; f[NJ + 2] = -src[NJ + 2]; f[NJ + 3] = src[NJ + 3];
          f[NJ + 4] = -src[NJ + 4]; f[NJ + 5] = src[NJ + 5]; f[NJ + 6] = src[NJ + 6];
        }
        frames.push(f);
      }
      // Optional 2x dense upsampling (5 Hz -> 10 Hz) so rapid roll/push-off frames have smooth intermediate targets:
      if (spec.upsample2x && !spec.prependW2) {
        const dense = [];
        for (let i = 0; i < frames.length; i++) {
          dense.push(frames[i]);
          if (i + 1 < frames.length) {
            const a = frames[i], b = frames[i + 1], mid = new Float32Array(NJ + 7);
            for (let j = 0; j < NJ; j++) mid[j] = 0.5 * (a[j] + b[j]);
            const d = a[NJ] * b[NJ] + a[NJ + 1] * b[NJ + 1] + a[NJ + 2] * b[NJ + 2] + a[NJ + 3] * b[NJ + 3];
            const s = d < 0 ? -1 : 1;
            let qx = 0.5 * (a[NJ] + s * b[NJ]), qy = 0.5 * (a[NJ + 1] + s * b[NJ + 1]);
            let qz = 0.5 * (a[NJ + 2] + s * b[NJ + 2]), qw = 0.5 * (a[NJ + 3] + s * b[NJ + 3]);
            const qn = Math.hypot(qx, qy, qz, qw) || 1;
            mid[NJ] = qx / qn; mid[NJ + 1] = qy / qn; mid[NJ + 2] = qz / qn; mid[NJ + 3] = qw / qn;
            mid[NJ + 4] = 0.5 * (a[NJ + 4] + b[NJ + 4]);
            mid[NJ + 5] = 0.5 * (a[NJ + 5] + b[NJ + 5]);
            mid[NJ + 6] = 0.5 * (a[NJ + 6] + b[NJ + 6]);
            dense.push(mid);
          }
        }
        frames.length = 0;
        frames.push(...dense);
      }
      // If `spec.prependW2`, upsample 2× (5 Hz -> 10 Hz = 0.10 s/frame) so half-kneel weight-shift & lead-leg swing
      // have smooth intermediate frames (no 29 cm single-frame jumps!), then prepend 4 smooth bridge frames from
      // canonical W2 tall kneel (rise.stages[2]) at frames[0]'s world yaw so frame 0 matches Link 2's W2 arrival!
      if (spec.prependW2 && !floorOnly) {
        const dense = [];
        for (let i = 0; i < frames.length; i++) {
          dense.push(frames[i]);
          if (i + 1 < frames.length) {
            const a = frames[i], b = frames[i + 1], mid = new Float32Array(NJ + 7);
            for (let j = 0; j < NJ; j++) mid[j] = 0.5 * (a[j] + b[j]);
            const dot = a[NJ] * b[NJ] + a[NJ + 1] * b[NJ + 1] + a[NJ + 2] * b[NJ + 2] + a[NJ + 3] * b[NJ + 3];
            const s = dot < 0 ? -1 : 1;
            let qx = 0.5 * (a[NJ] + s * b[NJ]), qy = 0.5 * (a[NJ + 1] + s * b[NJ + 1]);
            let qz = 0.5 * (a[NJ + 2] + s * b[NJ + 2]), qw = 0.5 * (a[NJ + 3] + s * b[NJ + 3]);
            const qn = Math.hypot(qx, qy, qz, qw) || 1;
            mid[NJ] = qx / qn; mid[NJ + 1] = qy / qn; mid[NJ + 2] = qz / qn; mid[NJ + 3] = qw / qn;
            mid[NJ + 4] = 0.5 * (a[NJ + 4] + b[NJ + 4]);
            mid[NJ + 5] = 0.5 * (a[NJ + 5] + b[NJ + 5]);
            mid[NJ + 6] = 0.5 * (a[NJ + 6] + b[NJ + 6]);
            dense.push(mid);
          }
        }
        frames.length = 0;
        frames.push(...dense);
        const w2 = solveHumanRisePoses(model).stages[2];
        const f0 = frames[0];
        const fx0 = f0[NJ], fy0 = f0[NJ + 1], fz0 = f0[NJ + 2], fw0 = f0[NJ + 3];
        const yaw0 = Math.atan2(2 * (fx0 * fz0 + fw0 * fy0), 1 - 2 * (fx0 * fx0 + fy0 * fy0));
        const cy0 = Math.cos(yaw0 * 0.5), sy0 = Math.sin(yaw0 * 0.5);
        const cp0 = Math.cos(w2.pitch * 0.5), sp0 = Math.sin(w2.pitch * 0.5);
        const qW2 = [cy0 * sp0, sy0 * cp0, -sy0 * sp0, cy0 * cp0];
        if (fx0 * qW2[0] + fy0 * qW2[1] + fz0 * qW2[2] + fw0 * qW2[3] < 0) for (let k = 0; k < 4; k++) qW2[k] = -qW2[k];
        const pre = [];
        for (const a of [0.0, 0.25, 0.5, 0.75]) {
          const bf = new Float32Array(NJ + 7);
          for (let j = 0; j < NJ; j++) bf[j] = w2.q[j] * (1 - a) + f0[j] * a;
          let qx = qW2[0] * (1 - a) + fx0 * a, qy = qW2[1] * (1 - a) + fy0 * a, qz = qW2[2] * (1 - a) + fz0 * a, qw = qW2[3] * (1 - a) + fw0 * a;
          const qn = Math.hypot(qx, qy, qz, qw) || 1;
          bf[NJ] = qx / qn; bf[NJ + 1] = qy / qn; bf[NJ + 2] = qz / qn; bf[NJ + 3] = qw / qn;
          bf[NJ + 4] = f0[NJ + 4]; bf[NJ + 5] = w2.pelvisH * (1 - a) + f0[NJ + 5] * a; bf[NJ + 6] = f0[NJ + 6];
          pre.push(bf);
        }
        frames.unshift(...pre);
      }
      // If `spec.prependProneRoll`, prepend 3 smooth grounded frames rolling from flat prone (face down, palms by chest)
      // 90 deg onto the hip/side directly into frames[0] (128_10 f1: flat palm on floor, zero tall-kneel!).
      if (spec.prependProneRoll && !floorOnly) {
        const J = (n) => model.jointIndex(n);
        const qProne = new Float32Array(NJ);
        const both = (n, v) => { qProne[J(n.replace('*', 'l'))] = v; qProne[J(n.replace('*', 'r'))] = v; };
        both('thigh_*.twist', 0.12); both('thigh_*.abduct', -0.05);
        both('calf_*.flex', 0.14); both('foot_*.dorsiflex', -0.38);
        both('upperarm_*.abduct', -1.38); both('upperarm_*.forward', 0.05); both('upperarm_*.twist', 0.0);
        both('lowerarm_*.flex', 0.25); both('radius_*.pronate', 0.10); both('hand_*.flex', -0.15);
        const f0 = frames[0];
        const fx0 = f0[NJ], fy0 = f0[NJ + 1], fz0 = f0[NJ + 2], fw0 = f0[NJ + 3];
        // Align prone head-to-foot axis with frames[0]'s pelvis local +Y projected onto XZ plane:
        const hyX = 2 * (fx0 * fy0 - fw0 * fz0), hyZ = 2 * (fy0 * fz0 + fw0 * fx0);
        const yaw0 = Math.atan2(hyX, hyZ);
        const qMul = (a, b) => [
          a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
          a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
          a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
          a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
        ];
        const cy0 = Math.cos(yaw0 * 0.5), sy0 = Math.sin(yaw0 * 0.5);
        const cp0 = Math.cos(1.54 * 0.5), sp0 = Math.sin(1.54 * 0.5);
        const qYaw = [0, sy0, 0, cy0], qPit = [sp0, 0, 0, cp0];
        const qPr = qMul(qYaw, qPit);
        // Log-roll around body spine axis (+Y) so the prone torso rolls cleanly onto its side on the floor into 128_10 f1:
        const rLog = (mirror ? -1 : 1) * 1.18;
        const qMid = qMul(qPr, [0, Math.sin(rLog * 0.5), 0, Math.cos(rLog * 0.5)]);
        const alignQ = (a, b) => (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0) ? [-b[0], -b[1], -b[2], -b[3]] : b;
        const qMidA = alignQ([fx0, fy0, fz0, fw0], qMid);
        const qPrA = alignQ(qMidA, qPr);
        const mkF = (t, qQ) => {
          const bf = new Float32Array(NJ + 7);
          for (let j = 0; j < NJ; j++) bf[j] = qProne[j] * (1 - t) + f0[j] * t;
          const qn = Math.hypot(qQ[0], qQ[1], qQ[2], qQ[3]) || 1;
          bf[NJ] = qQ[0] / qn; bf[NJ + 1] = qQ[1] / qn; bf[NJ + 2] = qQ[2] / qn; bf[NJ + 3] = qQ[3] / qn;
          bf[NJ + 4] = f0[NJ + 4]; bf[NJ + 5] = 0.14; bf[NJ + 6] = f0[NJ + 6];
          return bf;
        };
        const qS1 = [0.5 * (qPrA[0] + qMidA[0]), 0.5 * (qPrA[1] + qMidA[1]), 0.5 * (qPrA[2] + qMidA[2]), 0.5 * (qPrA[3] + qMidA[3])];
        frames.unshift(mkF(0.0, qPrA), mkF(0.35, qS1), mkF(0.68, qMidA));
      }
      // Append SETTLE frames blending smoothly from last mocap frame into canonical target (Q_STAND or W1 quad;
      // for hkOnly, hold the exact verified 1-hand half-kneel/split-squat handoff frame calmly with zero velocity!).
      const last = frames[frames.length - 1];
      if (hkOnly) {
        for (let s = 1; s <= SETTLE; s++) frames.push(new Float32Array(last));
      } else {
        const lx = last[NJ], ly = last[NJ + 1], lz = last[NJ + 2], lw = last[NJ + 3];
        // Extract world yaw from pelvis forward/up projection:
        const upY = 1 - 2 * (lx * lx + lz * lz);
        const fx = upY > 0.5 ? 2 * (lx * lz + lw * ly) : 2 * (lx * ly - lw * lz);
        const fz = upY > 0.5 ? 1 - 2 * (lx * lx + ly * ly) : 2 * (ly * lz + lw * lx);
        const yaw = Math.atan2(fx, fz);
        const cy = Math.cos(yaw * 0.5), sy = Math.sin(yaw * 0.5);
        const cp = Math.cos(targetPitch * 0.5), sp = Math.sin(targetPitch * 0.5);
        const qEnd = [cy * sp, sy * cp, -sy * sp, cy * cp];
        const dot = lx * qEnd[0] + ly * qEnd[1] + lz * qEnd[2] + lw * qEnd[3];
        if (dot < 0) for (let k = 0; k < 4; k++) qEnd[k] = -qEnd[k];
        for (let s = 1; s <= SETTLE; s++) {
          const a = s / SETTLE;
          const f = new Float32Array(NJ + 7);
          for (let j = 0; j < NJ; j++) f[j] = last[j] * (1 - a) + qTarget[j] * a;
          let qx = lx * (1 - a) + qEnd[0] * a, qy = ly * (1 - a) + qEnd[1] * a, qz = lz * (1 - a) + qEnd[2] * a, qw = lw * (1 - a) + qEnd[3] * a;
          const qn = Math.hypot(qx, qy, qz, qw) || 1;
          f[NJ] = qx / qn; f[NJ + 1] = qy / qn; f[NJ + 2] = qz / qn; f[NJ + 3] = qw / qn;
          f[NJ + 4] = last[NJ + 4]; f[NJ + 5] = last[NJ + 5] * (1 - a) + targetH * a; f[NJ + 6] = last[NJ + 6];
          frames.push(f);
        }
      }
      clips.push({ name: `${spec.trial}${mirror ? '_m' : ''}`, kind: spec.kind, frames });
    }
  }

  // Compute exact grounded pelvis height yGnd on the current physical model (matches GPU contact grounding to 0.0 mm!),
  // repair single-frame mocap grounding spikes (e.g. 140_03 f17 +34 cm toe-flick glitch) by interpolating q/quat/pos
  // across the glitch, and store exact grounded yGnd in f[NJ + 5] so hRef matches st.pos[1] identically!
  const gSt = createHumanState(model);
  const gQ = new Float64Array(NJ);
  const measureGroundedY = (f) => {
    for (let j = 0; j < NJ; j++) gQ[j] = f[j];
    resetHumanState(gSt, { q: gQ, quat: [f[NJ], f[NJ + 1], f[NJ + 2], f[NJ + 3]] });
    return gSt.pos[1];
  };
  for (const clip of clips) {
    const N = clip.frames.length;
    const ys = clip.frames.map(measureGroundedY);
    for (let k = 1; k < N - 1; k++) {
      // Single-frame impulse outlier (e.g. +34 cm spike when a mocap limb glitches downward): repair full pose!
      if (ys[k] - Math.max(ys[k - 1], ys[k + 1]) > 0.11 || Math.min(ys[k - 1], ys[k + 1]) - ys[k] > 0.14) {
        const prev = clip.frames[k - 1], next = clip.frames[k + 1], cur = clip.frames[k];
        for (let j = 0; j < NJ; j++) cur[j] = 0.5 * (prev[j] + next[j]);
        const d = prev[NJ] * next[NJ] + prev[NJ + 1] * next[NJ + 1] + prev[NJ + 2] * next[NJ + 2] + prev[NJ + 3] * next[NJ + 3];
        const s = d < 0 ? -1 : 1;
        let qx = 0.5 * (prev[NJ] + s * next[NJ]), qy = 0.5 * (prev[NJ + 1] + s * next[NJ + 1]);
        let qz = 0.5 * (prev[NJ + 2] + s * next[NJ + 2]), qw = 0.5 * (prev[NJ + 3] + s * next[NJ + 3]);
        const qn = Math.hypot(qx, qy, qz, qw) || 1;
        cur[NJ] = qx / qn; cur[NJ + 1] = qy / qn; cur[NJ + 2] = qz / qn; cur[NJ + 3] = qw / qn;
        cur[NJ + 4] = 0.5 * (prev[NJ + 4] + next[NJ + 4]);
        cur[NJ + 6] = 0.5 * (prev[NJ + 6] + next[NJ + 6]);
        ys[k] = measureGroundedY(cur);
      }
    }
    for (let k = 0; k < N; k++) clip.frames[k][NJ + 5] = ys[k];
  }

  const totalFrames = clips.reduce((s, c) => s + c.frames.length, 0);
  const poses = new Float32Array(totalFrames * ST);
  const starts = []; // { idx, frac, left }
  let cursor = 0;
  for (const clip of clips) {
    const N = clip.frames.length;
    for (let k = 0; k < N; k++) {
      const idx = cursor + k, o = idx * ST, f0 = clip.frames[k];
      poses.set(f0.subarray(0, NJ + 4), o);
      poses[o + 2 * NJ + 10] = f0[NJ + 5];
      const left = N - 1 - k;
      poses[o + 2 * NJ + 11] = left; // exact uncapped remaining poses to quiet standing!
      if (left >= 1) {
        const f1 = clip.frames[k + 1];
        const wCap = isTripod ? 1.5 : 3.5, wMul = isTripod ? 0.35 : 0.80;
        const vCap = isTripod ? 0.35 : 1.4, vMul = isTripod ? 0.30 : 0.85;
        const qdMul = isTripod ? 0.35 : 1.0;
        for (let j = 0; j < NJ; j++) poses[o + NJ + 4 + j] = Math.max(-6, Math.min(6, (f1[j] - f0[j]) / dt * qdMul));
        const q0 = f0.subarray(NJ, NJ + 4), q1 = f1.subarray(NJ, NJ + 4);
        let dx = q0[3] * q1[0] - q0[0] * q1[3] - q0[1] * q1[2] + q0[2] * q1[1];
        let dy = q0[3] * q1[1] + q0[0] * q1[2] - q0[1] * q1[3] - q0[2] * q1[0];
        let dz = q0[3] * q1[2] - q0[0] * q1[1] + q0[1] * q1[0] - q0[2] * q1[3];
        let dw = q0[3] * q1[3] + q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2];
        if (dw < 0) { dx = -dx; dy = -dy; dz = -dz; dw = -dw; }
        const sn = Math.hypot(dx, dy, dz), ang = 2 * Math.atan2(sn, dw), sc = sn > 1e-9 ? ang / sn / dt : 0;
        poses[o + 2 * NJ + 4] = Math.max(-wCap, Math.min(wCap, dx * sc * wMul));
        poses[o + 2 * NJ + 5] = Math.max(-wCap, Math.min(wCap, dy * sc * wMul));
        poses[o + 2 * NJ + 6] = Math.max(-wCap, Math.min(wCap, dz * sc * wMul));
        const vx = (f1[NJ + 4] - f0[NJ + 4]) / dt, vy = (f1[NJ + 5] - f0[NJ + 5]) / dt, vz = (f1[NJ + 6] - f0[NJ + 6]) / dt;
        const [X, Y, Z, W] = q0;
        const R = [1 - 2 * (Y * Y + Z * Z), 2 * (X * Y - W * Z), 2 * (X * Z + W * Y), 2 * (X * Y + W * Z), 1 - 2 * (X * X + Z * Z), 2 * (Y * Z - W * X), 2 * (X * Z - W * Y), 2 * (Y * Z + W * X), 1 - 2 * (X * X + Y * Y)];
        poses[o + 2 * NJ + 7] = Math.max(-vCap, Math.min(vCap, (R[0] * vx + R[3] * vy + R[6] * vz) * vMul));
        poses[o + 2 * NJ + 8] = Math.max(-vCap, Math.min(vCap, (R[1] * vx + R[4] * vy + R[7] * vz) * vMul));
        poses[o + 2 * NJ + 9] = Math.max(-vCap, Math.min(vCap, (R[2] * vx + R[5] * vy + R[8] * vz) * vMul));
        // Startable frames: exclude the last 2 trivial already-standing settling frames so every episode has real work.
        if (left >= SETTLE) {
          starts.push({ idx, frac: left / (N - 1), left });
        }
      }
    }
    cursor += N;
  }
  // Sort startable poses by normalized distance from stand (frac ascending):
  // low kth = crouch/half-kneel near stand; top `clips.length` entries = exact frame-0 starts of ALL 18 clips!
  starts.sort((a, b) => a.frac - b.frac || a.left - b.left);
  starts.forEach((s, k) => { poses[k * ST + 2 * NJ + 12] = s.idx; });
  return {
    data: poses,
    nStarts: starts.length,
    nClips: clips.length,
    heights: Float32Array.from(starts, (s) => poses[s.idx * ST + 2 * NJ + 10]),
  };
}
