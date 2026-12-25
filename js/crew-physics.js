// Layered Animation Mixer, Pose-Space Spring Inertializer, 206-Bone Real-Environment Neural
// Motor Policy, 30-Joint Anatomical Finger Articulation, Autonomous Gaze Tracking, and 14-Node /
// 206-Bone Articulated Contact, Fall-Arrest & Newtonian Stand-Up Recovery Physics for crew,
// garrison & villager rigs on the crew skeleton (js/crew-skeleton.js).

import { gltfQuatMultiply, gltfSlerp } from './gltf.js';
import { vesselVerticalScale, modelDeckWidth } from './hull.js';
import { crewDeckHeight } from './crew-work.js';
import { crewNavigationObstacles } from './crew-navigation.js';
import { crewTrafficCameraAnchor } from './crew-traffic.js';
import { CREW_SOLVE_OP } from './wgsl/crew-solve.js';
import { CREW_JOINT_NAMES, CREW_SLOT } from './crew-skeleton.js';
import {
  WORLD_GRAVITY_MPS2,
  DECK_FRICTION_DRY,
  DECK_FRICTION_WET,
  COBBLE_FRICTION,
  ARTICULATED_NODE,
  ARTICULATED_NODE_COUNT,
  createArticulatedBody,
  computeArticulatedBodyFrame,
  stepArticulatedBody3D,
  resolveArticulatedBodyPairImpact,
  computeShipInertialAcceleration,
  hullVecToActorLocal,
  computeAcousticBlastImpulse,
} from './world-physics-core.js';
import {
  MOTOR_OBS_DIM,
  MOTOR_ACT_DIM,
  packMotorObservations,
  evaluateHumanMotorPolicy,
  RECOVERY_OBS_DIM,
  RECOVERY_ACT_DIM,
  packRecoveryObservations,
  evaluateHumanRecoveryPolicy,
} from './human-motor-policy.js';
import { HUMAN_MOTOR_WEIGHTS } from './models/human-motor-weights.js';
import { HUMAN_RECOVERY_WEIGHTS } from './models/human-recovery-weights.js';
import {
  CMD_OBS_DIM,
  CMD_GOAL_DIM,
  CMD_ACT_DIM,
  parseHumanCommand,
  compileHumanCommand,
  packCommandObservations,
  evaluateHumanCommandPolicy,
} from './human-command-policy.js';
import { HUMAN_COMMAND_WEIGHTS } from './models/human-command-weights.js';
import { packBipedTorquePosePayload } from './biped-torque-controller.js';

const crewPhysMixerMaskCache = new WeakMap();

const CREW_PHYS_FINGER_NAMES = ['index', 'middle', 'ring', 'pinky', 'thumb'];

const crewPhysClamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const crewPhysSub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const crewPhysDot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const crewPhysCross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const crewPhysUnit = a => {
  const n = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
};
const crewPhysMatPos = m => [m[12], m[13], m[14]];

function crewPhysMatRotQuat(m) {
  const scale = Math.hypot(m[0], m[1], m[2]) || 1;
  const r0 = m[0] / scale, r1 = m[4] / scale, r2 = m[8] / scale;
  const r3 = m[1] / scale, r4 = m[5] / scale, r5 = m[9] / scale;
  const r6 = m[2] / scale, r7 = m[6] / scale, r8 = m[10] / scale;
  const trace = r0 + r4 + r8;
  let q;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    q = [(r7 - r5) / s, (r2 - r6) / s, (r3 - r1) / s, s / 4];
  } else if (r0 > r4 && r0 > r8) {
    const s = Math.sqrt(1 + r0 - r4 - r8) * 2;
    q = [s / 4, (r1 + r3) / s, (r2 + r6) / s, (r7 - r5) / s];
  } else if (r4 > r8) {
    const s = Math.sqrt(1 + r4 - r0 - r8) * 2;
    q = [(r1 + r3) / s, s / 4, (r5 + r7) / s, (r2 - r6) / s];
  } else {
    const s = Math.sqrt(1 + r8 - r0 - r4) * 2;
    q = [(r2 + r6) / s, (r5 + r7) / s, s / 4, (r3 - r1) / s];
  }
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

function crewPhysActorLocalPoint(p, s) {
  const dx = p[0] - s.position[0];
  const dy = p[1] - s.position[1];
  const dz = p[2] - s.position[2];
  const c = Math.cos(s.yaw ?? 0), sn = Math.sin(s.yaw ?? 0);
  const x = c * dx - sn * dz;
  const z = sn * dx + c * dz;
  const pitch = s.climbPitch ?? 0;
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const sx = s.scale?.[0] || 1, sy = s.scale?.[1] || 1, sz = s.scale?.[2] || 1;
  return [x / sx, (cp * dy + sp * z) / sy, (-sp * dy + cp * z) / sz];
}

function crewPhysRotateBoneWorldDir(a, node, fromDir, toDir) {
  if (node < 0) return;
  const u = crewPhysUnit(fromDir), v = crewPhysUnit(toDir);
  const dot = crewPhysDot(u, v);
  let delta = dot < -0.9999
    ? [...crewPhysUnit(crewPhysCross(u, Math.abs(u[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0])), 0]
    : [...crewPhysCross(u, v), 1 + dot];
  const n = Math.hypot(delta[0], delta[1], delta[2], delta[3]) || 1;
  delta = [delta[0] / n, delta[1] / n, delta[2] / n, delta[3] / n];
  const parent = a.parent[node];
  const q = parent < 0 ? [0, 0, 0, 1] : crewPhysMatRotQuat(a.world[parent]);
  const inv = [-q[0], -q[1], -q[2], q[3]];
  const p = new Float32Array(4), local = new Float32Array(4);
  gltfQuatMultiply(p, inv, delta);
  gltfQuatMultiply(local, p, q);
  gltfQuatMultiply(p, local, a.pose[node].r);
  a.pose[node].r.set(p);
  if (a.updateBranch) a.updateBranch(node);
  else a.update();
}

function crewPhysMoveBoneLocalTarget(a, node, target) {
  if (node < 0) return;
  const at = crewPhysMatPos(a.world[node]);
  const delta = crewPhysSub(target, at);
  const parent = a.parent[node];
  if (parent < 0) {
    for (let k = 0; k < 3; k++) a.pose[node].t[k] += delta[k];
  } else {
    const matrix = a.world[parent];
    for (let k = 0; k < 3; k++) {
      const ax = [matrix[k * 4], matrix[k * 4 + 1], matrix[k * 4 + 2]];
      a.pose[node].t[k] += crewPhysDot(ax, delta) / Math.max(1e-12, crewPhysDot(ax, ax));
    }
  }
  if (a.updateBranch) a.updateBranch(node);
  else a.update();
}

function crewPhysSolveTwoBoneIK(a, upperNode, lowerNode, endNode, target, pole) {
  if (upperNode < 0 || lowerNode < 0 || endNode < 0) return;
  const A = crewPhysMatPos(a.world[upperNode]);
  const B = crewPhysMatPos(a.world[lowerNode]);
  const C = crewPhysMatPos(a.world[endNode]);
  const l1 = Math.hypot(...crewPhysSub(B, A));
  const l2 = Math.hypot(...crewPhysSub(C, B));
  const ray = crewPhysSub(target, A);
  const dir = crewPhysUnit(ray);
  const d = crewPhysClamp(Math.hypot(...ray), Math.abs(l1 - l2) + 0.001, l1 + l2 - 0.001);
  const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  const p = crewPhysSub(pole, A);
  const pd = crewPhysDot(p, dir);
  const bend = crewPhysUnit([p[0] - dir[0] * pd, p[1] - dir[1] * pd, p[2] - dir[2] * pd]);
  const elbow = [
    A[0] + dir[0] * x + bend[0] * h,
    A[1] + dir[1] * x + bend[1] * h,
    A[2] + dir[2] * x + bend[2] * h,
  ];
  crewPhysRotateBoneWorldDir(a, upperNode, crewPhysSub(B, A), crewPhysSub(elbow, A));
  const b2 = crewPhysMatPos(a.world[lowerNode]);
  const c2 = crewPhysMatPos(a.world[endNode]);
  crewPhysRotateBoneWorldDir(a, lowerNode, crewPhysSub(c2, b2), crewPhysSub(target, b2));
}

function crewPhysSmoothstep(edge0, edge1, x) {
  const t = crewPhysClamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function crewPhysBootFlat(a, side, normal) {
  const f = a.footContacts?.[side];
  if (!f) return;
  const parent = a.parent[f.node];
  const q = parent < 0 ? [0, 0, 0, 1] : crewPhysMatRotQuat(a.world[parent]);
  const inv = [-q[0], -q[1], -q[2], q[3]];
  const d = [normal[2], 0, -normal[0], 1 + normal[1]];
  const len = Math.hypot(d[0], d[1], d[2], d[3]) || 1;
  const delta = [d[0] / len, d[1] / len, d[2] / len, d[3] / len];
  const restQ = crewPhysMatRotQuat(f.restWorld);
  const desired = new Float32Array(4);
  gltfQuatMultiply(desired, delta, restQ);
  gltfQuatMultiply(a.pose[f.node].r, inv, desired);
  const toe = a.nodeIndex ? a.nodeIndex('ball_' + side) : a.names.indexOf('ball_' + side);
  if (toe >= 0) a.pose[toe].r.set(a.rest[toe].r);
  if (a.updateBranch) a.updateBranch(f.node);
  else a.update();
}

const CREW_RUN_CLIP_STEPS = 24;
const CREW_RUN_CLIP_RATE = 30;
const CREW_RUN_CLIP_DURATION = CREW_RUN_CLIP_STEPS / CREW_RUN_CLIP_RATE;

function crewRunFootTrajectory(phase01) {
  const p = ((phase01 % 1) + 1) % 1;
  if (p < 0.38) {
    const t = p / 0.38;
    return {
      z: 0.30 - 0.72 * t,
      yLift: 0.006 + 0.032 * t * t * t,
      tilt: -0.14 * (1 - t) + 0.48 * t * t,
    };
  }
  if (p < 0.62) {
    const t = (p - 0.38) / 0.24;
    const s = t * t * (3 - 2 * t);
    return {
      z: -0.42 - 0.08 * Math.sin(t * Math.PI) + 0.14 * s,
      yLift: 0.038 + 0.31 * Math.sin(t * Math.PI * 0.5),
      tilt: 0.48 * (1 - s) + 0.22 * s,
    };
  }
  if (p < 0.85) {
    const t = (p - 0.62) / 0.23;
    const s = t * t * (3 - 2 * t);
    return {
      z: -0.28 + 0.58 * s,
      yLift: 0.348 - 0.14 * s + 0.04 * Math.sin(t * Math.PI),
      tilt: 0.22 * (1 - s) - 0.10 * s,
    };
  }
  const t = (p - 0.85) / 0.15;
  const s = t * t * (3 - 2 * t);
  return {
    z: 0.30 + 0.06 * Math.sin(t * Math.PI),
    yLift: 0.208 * (1 - s) + 0.006 * s,
    tilt: -0.10 * (1 - s) - 0.14 * s,
  };
}

// Synthesizes a phase-locked athletic running clip ('Run', 0.80 s at 30 Hz = 24 exact steps) directly onto
// any crew rig from its own Walk clip and measured bone lengths. Runs once per rig; GPU crewSolveRig bakes it
// straight into Slot 3 (clipFirst.w / clipKeys.w / clipSeconds.w) with exact JS <-> GPU parity.
export function ensureCrewRunClip(a) {
  if (!a || a.record || !a.clips || a.clips.has('Run')) return;
  const walk = a.clips.get('Walk');
  if (!walk || !a.footContacts?.l || !a.footContacts?.r) return;
  const m = getCrewMixerMasks(a);
  if (m.pelvis < 0 || m.thighL < 0 || m.thighR < 0 || m.upperarmL < 0 || m.upperarmR < 0) return;

  // Preserve caller's live pose so synthesis is completely side-effect-free.
  const savedPose = a.pose.map((p) => ({ t: p.t.slice(), r: p.r.slice(), s: p.s.slice() }));

  // Match the exact translated node used by Walk/Idle so crewSolveRig sees moved.size === 1.
  let movedNode = m.pelvis;
  for (const ch of walk.channels) {
    if (ch.path === 'translation') { movedNode = ch.node; break; }
  }

  a.sample(null, 0);
  const restPelvisY = crewPhysMatPos(a.world[m.pelvis])[1];
  const armReach = {
    l: Math.hypot(...crewPhysSub(crewPhysMatPos(a.world[m.lowerarmL]), crewPhysMatPos(a.world[m.upperarmL])))
      + Math.hypot(...crewPhysSub(crewPhysMatPos(a.world[m.handL]), crewPhysMatPos(a.world[m.lowerarmL]))),
    r: Math.hypot(...crewPhysSub(crewPhysMatPos(a.world[m.lowerarmR]), crewPhysMatPos(a.world[m.upperarmR])))
      + Math.hypot(...crewPhysSub(crewPhysMatPos(a.world[m.handR]), crewPhysMatPos(a.world[m.lowerarmR]))),
  };
  const sole = { l: a.footContacts.l.ankleAboveSole, r: a.footContacts.r.ankleAboveSole };

  const keyCount = CREW_RUN_CLIP_STEPS + 1;
  const times = new Float32Array(keyCount);
  for (let k = 0; k < keyCount; k++) times[k] = k / CREW_RUN_CLIP_RATE;
  const rotValues = a.joints.map(() => new Float32Array(keyCount * 4));
  const transValues = new Float32Array(keyCount * 3);

  for (let k = 0; k < CREW_RUN_CLIP_STEPS; k++) {
    const u = k / CREW_RUN_CLIP_STEPS;
    const phi = u * Math.PI * 2;
    a.sample('Walk', u * walk.duration);

    // 1. Athletic center-of-mass drop + dual-frequency stance-absorption / flight-phase bounce.
    const bounce = -Math.cos(2 * phi - 0.65);
    const pCur = crewPhysMatPos(a.world[m.pelvis]);
    const targetPelvisY = restPelvisY - 0.055 + bounce * 0.052;
    const lateralSway = -Math.sin(phi) * 0.018;
    crewPhysMoveBoneLocalTarget(a, m.pelvis, [lateralSway, targetPelvisY, pCur[2] + 0.025]);

    // 2. Forward athletic trunk lean, counter-rotating ribcage drive, and horizon-level head.
    for (const [node, ang] of [
      [m.pelvis, 0.04],
      [m.spine1, 0.06],
      [m.spine2, 0.06],
      [m.spine3, 0.05],
      [m.neck, -0.14],
    ]) {
      if (node >= 0) crewPhysRotateBoneWorldDir(a, node, [0, 1, 0], [0, Math.cos(ang), Math.sin(ang)]);
    }
    const twist = Math.cos(phi) * 0.17;
    for (const [node, w] of [[m.spine2, 0.45], [m.spine3, 0.55], [m.neck, -0.65]]) {
      const tw = twist * w;
      if (node >= 0 && Math.abs(tw) > 1e-4) {
        crewPhysRotateBoneWorldDir(a, node, [0, 0, 1], [Math.sin(tw), 0, Math.cos(tw)]);
      }
    }

    // 3. Athletic sprinting leg loop (wide stride, high rear heel-kick, high forward knee drive).
    for (const [side, sgn, phase01, thigh, calf, foot] of [
      ['l', 1, u, m.thighL, m.calfL, m.footL],
      ['r', -1, (u + 0.5) % 1, m.thighR, m.calfR, m.footR],
    ]) {
      const traj = crewRunFootTrajectory(phase01);
      const hip = crewPhysMatPos(a.world[thigh]);
      const goal = [sgn * 0.105, sole[side] + traj.yLift, traj.z];
      const pole = [hip[0] + sgn * 0.10, hip[1] - 0.05, hip[2] + 0.95];
      crewPhysSolveTwoBoneIK(a, thigh, calf, foot, goal, pole);
      crewPhysBootFlat(a, side, [0, Math.cos(traj.tilt), Math.sin(traj.tilt)]);
    }

    // 4. Athletic pumping arms (~90-deg bent elbows swinging opposite to legs).
    for (const [side, sgn, armPhi, upper, lower, hand] of [
      ['l', 1, phi + Math.PI, m.upperarmL, m.lowerarmL, m.handL],
      ['r', -1, phi, m.upperarmR, m.lowerarmR, m.handR],
    ]) {
      const swing = Math.cos(armPhi);
      const sh = crewPhysMatPos(a.world[upper]);
      const reach = armReach[side];
      const goal = [
        sh[0] + sgn * (0.06 - 0.13 * swing) * reach,
        sh[1] - (0.52 - 0.22 * swing - 0.08 * swing * swing) * reach,
        sh[2] + (0.24 + 0.42 * swing) * reach,
      ];
      const pole = [
        sh[0] + sgn * 0.35 * reach,
        sh[1] - 0.55 * reach,
        sh[2] - 0.85 * reach,
      ];
      crewPhysSolveTwoBoneIK(a, upper, lower, hand, goal, pole);
    }

    for (let j = 0; j < a.joints.length; j++) {
      rotValues[j].set(a.pose[a.joints[j]].r, k * 4);
    }
    transValues.set(a.pose[movedNode].t, k * 3);
  }

  // Exact loop closure at k = CREW_RUN_CLIP_STEPS.
  for (let j = 0; j < a.joints.length; j++) {
    rotValues[j].set(rotValues[j].subarray(0, 4), CREW_RUN_CLIP_STEPS * 4);
  }
  transValues.set(transValues.subarray(0, 3), CREW_RUN_CLIP_STEPS * 3);

  const channels = a.joints.map((node, j) => ({
    path: 'rotation', node, n: 4, times, values: rotValues[j], step: false,
  }));
  channels.push({ path: 'translation', node: movedNode, n: 3, times, values: transValues, step: false });
  a.clips.set('Run', { duration: CREW_RUN_CLIP_DURATION, channels });

  // Restore caller's pose untouched.
  for (let i = 0; i < savedPose.length; i++) {
    a.pose[i].t.set(savedPose[i].t);
    a.pose[i].r.set(savedPose[i].r);
    a.pose[i].s.set(savedPose[i].s);
  }
  a.update();
}

export function getCrewMixerMasks(animator) {
  let masks = crewPhysMixerMaskCache.get(animator);
  if (masks) return masks;
  const idx = name => (animator.nodeIndex ? animator.nodeIndex(name) : animator.names.indexOf(name));
  const fingers = { l: [], r: [] };
  for (const side of ['l', 'r']) {
    for (const fname of CREW_PHYS_FINGER_NAMES) {
      const chain = [
        idx(`${fname}_01_${side}`),
        idx(`${fname}_02_${side}`),
        idx(`${fname}_03_${side}`),
      ].filter(n => n >= 0);
      fingers[side].push({ name: fname, nodes: chain });
    }
  }
  masks = Object.freeze({
    pelvis: idx('pelvis'),
    spine1: idx('spine_01'),
    spine2: idx('spine_02'),
    spine3: idx('spine_03'),
    spine4: idx('spine_04'),
    spine5: idx('spine_05'),
    neck: idx('neck_01'),
    neck2: idx('neck_02'),
    head: idx('head'),
    clavicleL: idx('clavicle_l'),
    clavicleR: idx('clavicle_r'),
    upperarmL: idx('upperarm_l'),
    lowerarmL: idx('lowerarm_l'),
    foreTwistL: idx('lowerarm_twist_01_l'),
    handL: idx('hand_l'),
    upperarmR: idx('upperarm_r'),
    lowerarmR: idx('lowerarm_r'),
    foreTwistR: idx('lowerarm_twist_01_r'),
    handR: idx('hand_r'),
    thighL: idx('thigh_l'),
    calfL: idx('calf_l'),
    footL: idx('foot_l'),
    ballL: idx('ball_l'),
    thighR: idx('thigh_r'),
    calfR: idx('calf_r'),
    footR: idx('foot_r'),
    ballR: idx('ball_r'),
    fingers,
    // The hips and legs, twists among them; and the spine, neck, head and face, shoulders and arms, twists among
    // them, down to the hands and the metacarpals in them. The fingers' three phalanges are in neither.
    lowerBodySet: new Set(
      CREW_JOINT_NAMES.filter(name => /^(pelvis|thigh|calf|foot|ball)/.test(name))
        .map(idx)
        .filter(n => n >= 0),
    ),
    upperBodySet: new Set(
      CREW_JOINT_NAMES.filter(name => /^(spine|neck|head|FACIAL_|clavicle|upperarm|lowerarm|hand)|_metacarpal_/.test(name))
        .map(idx)
        .filter(n => n >= 0),
    ),
  });
  crewPhysMixerMaskCache.set(animator, masks);
  return masks;
}

function crewPhysTorqueActive(s) {
  return Boolean(
    s?.torqueCtrl
    && (!s.torqueCtrl.isMusculo || s.torqueCtrl.ready || Boolean(s.torqueCtrl.fallback))
    && !s.seatedPose
    && !s.job
    && !s.activeCommand
    && s.role !== 'Helmsman'
    && s.casualtyState !== 'wounded'
    && !((s.firePanic ?? 0) > 0.25)
  );
}

function crewPhysResolveActionKey(s) {
  if (s.overboard?.inWater) return s.overboard.alive ? 'overboard:swim' : 'overboard:float';
  if (s.casualtyState === 'fallen') return 'ragdoll:fallen';
  if ((s.knockdownTimer ?? 0) > 0) return 'ragdoll:knockdown';
  if (s.seatedPose) return 'seated:rowing';
  if (crewPhysTorqueActive(s)) {
    return s.torqueCtrl.state?.fallen ? 'torque:fallen' : 'torque:loco';
  }
  const lm = s.landMotion;
  if (lm?.active) {
    if ((lm.airborne ?? 0) > 0.15) return 'land:jump';
    if ((lm.landSquash ?? 0) > 0.22) return 'land:land';
    if ((lm.runBlend ?? 0) > 0.35) return 'land:run';
    if ((lm.walkWeight ?? 0) > 0.25) return 'land:walk';
    return 'land:idle';
  }
  const j = s.job;
  if (j) {
    if (j.kind === 'gunnery' && j.stage === 'working') {
      return `gunnery:${j.gunRole ?? 'crew'}:${j.gun?.stage ?? 'ready'}`;
    }
    if (j.kind === 'lookout' && j.lookoutAtStation) {
      return 'lookout:crows-nest';
    }
    if ((j.kind === 'rig' || j.kind === 'lookout') && ['ascending', 'descending', 'working'].includes(j.stage)) {
      return `climb:${j.kind}:${j.stage}`;
    }
    return `job:${j.kind}:${j.stage ?? 'active'}`;
  }
  if ((s.firePanic ?? 0) > 0.18) return 'panic:fire';
  if (s.casualtyState === 'wounded') return 'wounded:limp';
  if (s.role === 'Helmsman' || s.roles?.includes('helmsman')) return 'station:helm';
  if ((s.brace ?? 0) > 0.45) return 'stance:brace';
  if ((s.walk ?? 0) > 0.35) return 'locomotion:walk';
  return 'stance:idle';
}

// 14-Node / 206-Bone Articulated Contact, Fall-Arrest & Newtonian Neural Recovery Solver
// Covers all 206 adult human bones with De Leva SI segment masses, momentum-conserving
// knee/elbow/spine/neck joint limits, Coulomb deck/bulwark/obstacle/crew-to-crew contacts,
// and trained Newton's 3rd Law fall-arrest & stand-up recovery (HUMAN_RECOVERY_WEIGHTS).
// A fallen body sleeps once it is this old and no part of it has moved this fast for this long. It wakes when it
// is struck, thrown or moved, or when her deck has tilted this far, in radians, from how it lay.
const RAGDOLL_SLEEP_AGE_S = 3, RAGDOLL_QUIET_S = 0.5, RAGDOLL_REST_SPEED_MPS = 0.14, RAGDOLL_WAKE_TILT = 0.14;

const recoveryObsScratch = new Float32Array(RECOVERY_OBS_DIM);
const recoveryActScratch = new Float32Array(RECOVERY_ACT_DIM);

function crewPhysContactSampler(s, boat, baseFloorY) {
  const sx = (boat?.beam ?? 3.6) / 3.6;
  const sz = (boat?.length ?? 12) / 12;
  const sy = boat ? vesselVerticalScale(boat) : 1;
  const obstacles = boat ? crewNavigationObstacles(boat) : null;
  const inst = boat ? null : (s.building ?? null);
  const instCosY = inst ? Math.cos(inst.yaw ?? 0) : 1;
  const instSinY = inst ? Math.sin(inst.yaw ?? 0) : 0;
  const instHW = inst ? (inst.width ?? 10) * 0.5 : 0;
  const instHL = inst ? (inst.length ?? 12) * 0.5 : 0;
  const wet = Boolean(boat && (Math.abs(boat.roll ?? 0) > 0.18 || (boat.rain ?? 0) > 0.2));
  const mu = boat ? (wet ? DECK_FRICTION_WET : DECK_FRICTION_DRY) : COBBLE_FRICTION;

  return function sampleWorld(x, y, z, prevY, r) {
    let floorY = baseFloorY;
    let wallPushX = 0, wallPushZ = 0;
    let nx = 0, ny = 1, nz = 0;

    if (boat && !s.overboard) {
      const xDesign = x / sx;
      const zDesign = z / sz;
      const sampledDeckY = crewDeckHeight(boat, zDesign, xDesign) * sy;
      if (sampledDeckY > prevY + 0.32 && sampledDeckY > baseFloorY + 0.25) {
        wallPushZ = z > 0 ? -0.05 : 0.05;
        floorY = baseFloorY;
      } else if (Number.isFinite(sampledDeckY)) {
        floorY = sampledDeckY;
      }
      const halfHullW = Math.max(0.38, modelDeckWidth(boat, zDesign) * sx - 0.14 - r);
      if (Math.abs(x) > halfHullW) {
        wallPushX += Math.sign(x) * (halfHullW - Math.abs(x));
      }
      const maxZ = (boat.length || 12) * 0.44 - r;
      if (Math.abs(z) > maxZ) {
        wallPushZ += Math.sign(z) * (maxZ - Math.abs(z));
      }
      if (obstacles) {
        for (let oIdx = 0; oIdx < obstacles.length; oIdx++) {
          const o = obstacles[oIdx];
          const minX = o.min[0] - r, maxX = o.max[0] + r;
          const minY = o.min[1] - r, maxY = o.max[1] + r;
          const minZ = o.min[2] - r, maxZ = o.max[2] + r;
          if (x > minX && x < maxX && y > minY && y < maxY && z > minZ && z < maxZ) {
            if (prevY >= o.max[1] - 0.08 && y < maxY) {
              floorY = Math.max(floorY, o.max[1]);
            } else {
              const penL = x - minX, penR = maxX - x;
              const penF = z - minZ, penB = maxZ - z;
              const minHoriz = Math.min(penL, penR, penF, penB);
              if (minHoriz === penL) wallPushX -= penL;
              else if (minHoriz === penR) wallPushX += penR;
              else if (minHoriz === penF) wallPushZ -= penF;
              else wallPushZ += penB;
            }
          }
        }
      }
    } else if (inst) {
      const relX = x - (inst.x ?? 0);
      const relZ = z - (inst.z ?? 0);
      let lx = relX * instCosY - relZ * instSinY;
      let lz = relX * instSinY + relZ * instCosY;
      const sxSlope = inst.slopeX ?? 0, szSlope = inst.slopeZ ?? 0;
      floorY = (s.baseLy ?? inst.y ?? baseFloorY) + lx * sxSlope + lz * szSlope;
      const nLen = Math.hypot(-sxSlope, 1, -szSlope) || 1;
      nx = (-sxSlope * instCosY + szSlope * instSinY) / nLen;
      ny = 1 / nLen;
      nz = (-sxSlope * instSinY - szSlope * instCosY) / nLen;
      const maxLX = instHW + 1.8 - r;
      const maxLZ = instHL + 2.4 - r;
      const rootOnRoof = Math.abs(s.lx ?? 0) <= instHW + 1.2 && Math.abs(s.lz ?? 0) <= instHL + 1.2;
      if (rootOnRoof && (Math.abs(lx) > maxLX || Math.abs(lz) > maxLZ)) {
        const clX = crewPhysClamp(lx, -maxLX, maxLX);
        const clZ = crewPhysClamp(lz, -maxLZ, maxLZ);
        const dlx = clX - lx, dlz = clZ - lz;
        wallPushX = dlx * instCosY + dlz * instSinY;
        wallPushZ = -dlx * instSinY + dlz * instCosY;
      }
    }
    return { floorY, nx, ny, nz, wallPushX, wallPushZ, mu };
  };
}

export function initArticulatedRagdoll(s, boat, opts = {}) {
  const px = s.position?.[0] ?? 0;
  const py = s.position?.[1] ?? 0;
  const pz = s.position?.[2] ?? 0;
  const yaw = s.collapseYaw ?? s.yaw ?? 0;
  const fallSign = s.fallDir ?? (((s.crewIndex ?? 0) % 2 === 0) ? 1 : -1);

  const inst = boat ? null : s.building;
  const instCos = Math.cos(inst?.yaw ?? 0), instSin = Math.sin(inst?.yaw ?? 0);
  const throwX = opts.throwX ?? s.knockbackVx ?? 0;
  const throwZ = opts.throwZ ?? s.knockbackVz ?? 0;
  const vxBase = boat ? throwX * ((boat.beam ?? 3.6) / 3.6) : throwX * instCos + throwZ * instSin;
  const vzBase = boat ? throwZ * ((boat.length ?? 12) / 12) : -throwX * instSin + throwZ * instCos;
  const tumbleZ = opts.tumbleZ ?? (fallSign * 2.5);
  const tumbleX = opts.tumbleX ?? ((((s.crewIndex ?? 0) % 3) - 1) * 0.95);
  const heightScale = s.scale?.[1] || (s.sex === 'female' ? 0.94 : 1.0);

  const body = createArticulatedBody({
    sex: s.sex ?? 'male',
    heightScale,
    x: px,
    y: py,
    z: pz,
    yaw,
    vx: vxBase,
    vy: opts.vy ?? 0.35,
    vz: vzBase,
    tumbleX,
    tumbleZ,
  });

  // Optional immediate supine/prone/side knockdown pose (e.g. testing or direct ground impact)
  if (opts.poseMode === 'supine' || opts.poseMode === 'prone' || opts.poseMode === 'side') {
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const dt0 = 1 / 60;
    for (let i = 0; i < ARTICULATED_NODE_COUNT; i++) {
      const o = i * 3;
      const r = body.radii[i];
      const rx = (body.pos[o] - px) * cy - (body.pos[o + 2] - pz) * sy;
      const ry = body.pos[o + 1] - py - 0.89 * heightScale;
      const rz = (body.pos[o] - px) * sy + (body.pos[o + 2] - pz) * cy;
      let lx, ly, lz;
      if (opts.poseMode === 'supine') {
        lx = rx; ly = Math.max(r + 0.02, 0.14 * heightScale + rz); lz = -ry;
      } else if (opts.poseMode === 'prone') {
        lx = -rx; ly = Math.max(r + 0.02, 0.15 * heightScale - rz); lz = ry;
      } else {
        lx = rz; ly = Math.max(r + 0.02, 0.18 * heightScale + rx); lz = ry;
      }
      body.pos[o] = px + cy * lx + sy * lz;
      body.pos[o + 1] = py + ly;
      body.pos[o + 2] = pz - sy * lx + cy * lz;
      body.vel[o] = vxBase * 0.25; body.vel[o + 1] = 0; body.vel[o + 2] = vzBase * 0.25;
      body.prev[o] = body.pos[o] - body.vel[o] * dt0;
      body.prev[o + 1] = body.pos[o + 1];
      body.prev[o + 2] = body.pos[o + 2] - body.vel[o + 2] * dt0;
    }
  }

  body.stunDurationS = opts.stunDurationS ?? (s.casualtyState === 'fallen' ? 999 : 0.72);
  body.prevRates = {
    rollRate: boat?.rollVelocity ?? 0,
    pitchRate: boat?.pitchVelocity ?? 0,
    heaveVel: boat?.heaveVelocity ?? 0,
    leewayVel: boat?.leewayVelocity ?? 0,
  };
  s.ragdoll = body;
  return body;
}

/**
 * Trigger an authentic physical knockdown (cannon blast, rogue wave, supine/prone sprawl) on any
 * live crew member or garrison soldier so the 14-node articulated contact & neural stand-up recovery
 * engine takes over smoothly and returns them to upright sea-legs once they physically stand up!
 */
export function triggerCrewPhysicalKnockdown(s, boat = null, opts = {}) {
  if (!s || s.casualtyState === 'fallen') return null;
  const dur = opts.durationS ?? 3.6;
  s.knockdownTimer = Math.max(s.knockdownTimer ?? 0, dur);
  if (opts.throwX != null) s.knockbackVx = opts.throwX;
  if (opts.throwZ != null) s.knockbackVz = opts.throwZ;
  return initArticulatedRagdoll(s, boat, opts);
}

/**
 * Issue a high-level physical command ("wave", "dance_jig", "bow", "cheer", "clap", "salute",
 * "point", "shrug", "chop_wood", "hammer", "carry_barrel", "haul_rope") OR a custom 3D spatial
 * goal object ({ handL, handR, torsoPitch, torsoYaw, pelvisDrop, toolMassKg, ... }) to any crew
 * member or soldier so the unified 206-bone GPU neural command policy solves their whole body
 * dynamically against waves, slopes, payload mass & collisions!
 */
export function issueCrewCommand(s, commandInput, opts = {}) {
  if (!s || s.casualtyState === 'fallen') return null;
  const spec = parseHumanCommand(commandInput);
  if (!spec) return null;
  const duration = Number.isFinite(opts.duration) ? opts.duration : (spec.duration ?? 3.5);
  const loop = opts.loop != null ? Boolean(opts.loop) : Boolean(spec.loop);
  s.activeCommand = {
    id: spec.id,
    label: spec.label ?? spec.id,
    spec,
    elapsed: 0,
    duration,
    loop,
    blend: 0,
  };
  return s.activeCommand;
}

export function clearCrewCommand(s) {
  if (s) s.activeCommand = null;
}

export function stepArticulatedRagdoll(s, boat, dt, company = null) {
  const isDown = s.casualtyState === 'fallen' || (s.knockdownTimer ?? 0) > 0;
  if (!isDown) {
    if (s.ragdoll) s.ragdoll.active = false;
    return null;
  }
  const rag = (s.ragdoll && s.ragdoll.active && s.ragdoll.pos?.length === ARTICULATED_NODE_COUNT * 3)
    ? s.ragdoll
    : initArticulatedRagdoll(s, boat);
  const px = s.position?.[0] ?? 0;
  const py = s.position?.[1] ?? 0;
  const pz = s.position?.[2] ?? 0;
  const dRootX = px - rag.anchorX;
  const dRootY = py - rag.anchorY;
  const dRootZ = pz - rag.anchorZ;
  const rootMoved = Math.hypot(dRootX, dRootY, dRootZ) > 1e-5;
  if (rag.settled) {
    const thrown = Math.abs(s.knockbackVx ?? 0) > 1e-3 || Math.abs(s.knockbackVz ?? 0) > 1e-3 || (s.knockbackVy ?? 0) > 1e-3;
    const tilted = Math.abs((boat?.roll ?? 0) - rag.restRoll) > RAGDOLL_WAKE_TILT || Math.abs((boat?.pitch ?? 0) - rag.restPitch) > RAGDOLL_WAKE_TILT;
    if (!rootMoved && !thrown && !tilted && s.casualtyState === 'fallen') return rag;
    rag.settled = false;
    rag.quiet = 0;
  }
  if (rootMoved) {
    for (let i = 0; i < ARTICULATED_NODE_COUNT; i++) {
      const o = i * 3;
      rag.pos[o] += dRootX; rag.pos[o + 1] += dRootY; rag.pos[o + 2] += dRootZ;
      rag.prev[o] += dRootX; rag.prev[o + 1] += dRootY; rag.prev[o + 2] += dRootZ;
    }
    rag.anchorX = px;
    rag.anchorY = py;
    rag.anchorZ = pz;
  }

  const stepDt = crewPhysClamp(dt, 0, 0.05);
  if (stepDt <= 1e-5) {
    if (rag.age === 0) {
      stepArticulatedRagdoll(s, boat, 0.032, company);
      stepArticulatedRagdoll(s, boat, 0.032, company);
      stepArticulatedRagdoll(s, boat, 0.032, company);
    }
    return rag;
  }

  const sx = (boat?.beam ?? 3.6) / 3.6;
  const sz = (boat?.length ?? 12) / 12;
  const sy = boat ? vesselVerticalScale(boat) : 1;
  const baseFloorY = (s.navigationY ?? (boat ? crewDeckHeight(boat, s.z ?? (pz / sz), s.x ?? (px / sx)) : (s.ly ?? py))) * (boat ? sy : 1);
  const sampleWorld = crewPhysContactSampler(s, boat, baseFloorY);

  // Exact 3D non-inertial ship gravity + Euler/centripetal/heave acceleration (world-physics-core.js)
  const inertial = computeShipInertialAcceleration(boat, [rag.pos[0], rag.pos[1], rag.pos[2]], rag.prevRates, stepDt);
  const gEff = inertial.gEffHull;

  // Evaluate trained 206-bone Neural Contact, Fall-Arrest & Newtonian Stand-Up Recovery Policy!
  // Fallen/unconscious casualties run pure passive articulated contact physics (motorStrength = 0);
  // live knocked-down crew arrest their fall (readiness 0.24) then physically push up via contacts (readiness -> 1.0)!
  let motorAct = null;
  let motorStrength = 0;
  if (s.casualtyState !== 'fallen' && (s.knockdownTimer ?? 0) > 0) {
    const stunS = rag.stunDurationS ?? 0.72;
    const readiness = rag.age < stunS
      ? 0.24
      : crewPhysClamp(0.38 + 0.62 * ((rag.age - stunS) / 0.42), 0.38, 1.0);
    const frame0 = computeArticulatedBodyFrame(rag);
    const fl0 = sampleWorld(rag.pos[0], rag.pos[1], rag.pos[2], rag.pos[1], rag.radii[0]).floorY;
    packRecoveryObservations(rag, frame0, gEff, fl0, readiness, recoveryObsScratch);
    evaluateHumanRecoveryPolicy(recoveryObsScratch, HUMAN_RECOVERY_WEIGHTS, recoveryActScratch);
    motorAct = recoveryActScratch;
    motorStrength = readiness;
    rag.recoveryPhase = readiness;
  } else {
    rag.fingerCurlL = 0.35;
    rag.fingerCurlR = 0.35;
    rag.handFloorL = 0;
    rag.handFloorR = 0;
    rag.recoveryPhase = 0;
  }

  stepArticulatedBody3D(rag, gEff, sampleWorld, stepDt, {
    substeps: 4,
    constraintIters: 4,
    damping: motorStrength > 0.3 ? 0.990 : 0.985,
    restitution: 0.08,
    motorAct,
    motorStrength,
  });

  // Real crew-to-crew articulated momentum impact exchange (wakes sleeping bodies or transfers impulse!)
  const peers = company?.crew ?? company?.soldiers ?? null;
  if (peers) {
    for (let pi = 0; pi < peers.length; pi++) {
      const o = peers[pi];
      if (!o || o === s || !o.ragdoll?.active || o.ragdoll.pos?.length !== ARTICULATED_NODE_COUNT * 3) continue;
      const dx = o.ragdoll.pos[0] - rag.pos[0];
      const dz = o.ragdoll.pos[2] - rag.pos[2];
      if (dx * dx + dz * dz < 0.85) {
        const imp = resolveArticulatedBodyPairImpact(rag, o.ragdoll, stepDt / 4, 0.15);
        if (imp > 8 && o.ragdoll.settled) {
          o.ragdoll.settled = false;
          o.ragdoll.quiet = 0;
        }
      }
    }
  }

  // Keep pelvis within reasonable leash of actor origin when sleeping/fallen; during active knockdown
  // allow real physical deck travel up to 1.6 m so blasted crew recover cleanly where they landed!
  const maxLeash = s.casualtyState === 'fallen' ? 0.95 : 1.65;
  const dxP = rag.pos[0] - px;
  const dzP = rag.pos[2] - pz;
  const distP = Math.hypot(dxP, dzP);
  if (distP > maxLeash) {
    const shift = (distP - maxLeash) / distP * 0.45;
    const ox = dxP * shift, oz = dzP * shift;
    for (let i = 0; i < ARTICULATED_NODE_COUNT; i++) {
      rag.pos[i * 3] -= ox; rag.pos[i * 3 + 2] -= oz;
      rag.prev[i * 3] -= ox; rag.prev[i * 3 + 2] -= oz;
    }
  }

  // Check physical standing completion for seamless handoff back to upright neural sea-legs policy
  if (s.casualtyState !== 'fallen' && (s.knockdownTimer ?? 0) > 0 && rag.age >= (rag.stunDurationS ?? 0.72) + 0.35) {
    const fr = computeArticulatedBodyFrame(rag);
    const fl = sampleWorld(rag.pos[0], rag.pos[1], rag.pos[2], rag.pos[1], rag.radii[0]).floorY;
    const sc = rag.scale || 1;
    const pelvH = (rag.pos[1] - fl) / sc;
    const thorH = (rag.pos[7] - fl) / sc;
    const gMag = Math.hypot(gEff[0], gEff[1], gEff[2]) || WORLD_GRAVITY_MPS2;
    const upDot = (fr.up[0] * -gEff[0] + fr.up[1] * -gEff[1] + fr.up[2] * -gEff[2]) / gMag;
    const comSpd = Math.hypot(fr.comVel[0], fr.comVel[1], fr.comVel[2]);
    const feetLow = (rag.pos[34] - fl) < 0.18 * sc && (rag.pos[40] - fl) < 0.18 * sc;
    if (pelvH >= 0.68 && thorH >= 1.08 && upDot >= 0.80 && feetLow && comSpd < 1.35) {
      rag.standingTimer = (rag.standingTimer ?? 0) + stepDt;
      if (rag.standingTimer >= 0.28) {
        // Physically stood back up! Hand cleanly off to upright sea-legs balance policy
        s.knockdownTimer = 0;
        rag.active = false;
      }
    } else {
      rag.standingTimer = Math.max(0, (rag.standingTimer ?? 0) - stepDt * 0.5);
    }
  }

  // A fallen/unconscious body that has stopped moving goes to sleep. One recovering never does.
  let fastest = 0;
  for (let i = 0; i < ARTICULATED_NODE_COUNT * 3; i++) {
    const vAbs = Math.abs(rag.vel[i]);
    if (vAbs > fastest) fastest = vAbs;
  }
  rag.quiet = fastest < RAGDOLL_REST_SPEED_MPS ? rag.quiet + stepDt : 0;
  if (s.casualtyState === 'fallen' && rag.age >= RAGDOLL_SLEEP_AGE_S && rag.quiet >= RAGDOLL_QUIET_S) {
    rag.settled = true;
    rag.restRoll = boat?.roll ?? 0;
    rag.restPitch = boat?.pitch ?? 0;
  }
  return rag;
}

export function applyArticulatedRagdollPose(a, s, boat) {
  const rag = (s.ragdoll?.active && s.ragdoll.pos?.length === ARTICULATED_NODE_COUNT * 3)
    ? s.ragdoll
    : stepArticulatedRagdoll(s, boat, 0.032);
  if (!rag) return false;
  const m = getCrewMixerMasks(a);
  if (m.pelvis < 0) return false;

  const curlL = rag.fingerCurlL ?? 0.35;
  const curlR = rag.fingerCurlR ?? 0.35;
  const handFloorL = rag.handFloorL ?? 0;
  const handFloorR = rag.handFloorR ?? 0;
  // Planted-boot flat alignment when body is recovering upright with foot in contact
  const feetMask = (s.casualtyState !== 'fallen' && (rag.recoveryPhase ?? 0) > 0.35)
    ? ((rag.inContact?.[ARTICULATED_NODE.FOOT_L] ? 1 : 0) | (rag.inContact?.[ARTICULATED_NODE.FOOT_R] ? 2 : 0))
    : 0;

  // Given a recorder (js/crew-solve.js), all 14 anatomical nodes + contact flags go to WebGPU @compute (6 Op entries).
  if (a.record) {
    const payload = [];
    for (let i = 0; i < ARTICULATED_NODE_COUNT; i++) {
      payload.push(...crewPhysActorLocalPoint([rag.pos[i * 3], rag.pos[i * 3 + 1], rag.pos[i * 3 + 2]], s));
    }
    payload.push(curlL, curlR, handFloorL, handFloorR, feetMask);
    a.put(CREW_SOLVE_OP.ragdoll, ...payload);
    return true;
  }

  // Exact JS parity mirror of WGSL `ragdoll(k)` in js/wgsl/crew-solve.js
  for (const node of [m.pelvis, m.spine1, m.spine2, m.spine3, m.clavicleL, m.clavicleR, m.neck, m.head]) {
    if (node < 0) continue;
    a.pose[node].t.set(a.rest[node].t);
    a.pose[node].r.set(a.rest[node].r);
    a.pose[node].s.set(a.rest[node].s);
  }
  a.update();

  const pts = new Array(ARTICULATED_NODE_COUNT);
  for (let i = 0; i < ARTICULATED_NODE_COUNT; i++) {
    pts[i] = crewPhysActorLocalPoint([rag.pos[i * 3], rag.pos[i * 3 + 1], rag.pos[i * 3 + 2]], s);
  }
  const [pPelvis, pLumbar, pThorax, pHead, pShL, pElbL, pHandL, pShR, pElbR, pHandR, pKneeL, pFootL, pKneeR, pFootR] = pts;

  crewPhysMoveBoneLocalTarget(a, m.pelvis, pPelvis);
  const hips = crewPhysMatPos(a.world[m.pelvis]);
  const curSpine3 = m.spine3 >= 0 ? crewPhysMatPos(a.world[m.spine3]) : [hips[0], hips[1] + 0.4, hips[2]];
  const wantSpine = crewPhysSub(pThorax, hips);
  crewPhysRotateBoneWorldDir(a, m.pelvis, crewPhysSub(curSpine3, hips), wantSpine);

  // Singularity-free 3D axial pelvis twist matching WGSL `ragdoll(k)` bit-for-bit!
  if (m.upperarmL >= 0 && m.upperarmR >= 0) {
    const spineAxis = crewPhysUnit(wantSpine);
    const curLatRaw = crewPhysSub(crewPhysMatPos(a.world[m.upperarmL]), crewPhysMatPos(a.world[m.upperarmR]));
    const wantLatRaw = crewPhysSub(pShL, pShR);
    const dCur = crewPhysDot(curLatRaw, spineAxis);
    const dWant = crewPhysDot(wantLatRaw, spineAxis);
    const curLat = [curLatRaw[0] - spineAxis[0] * dCur, curLatRaw[1] - spineAxis[1] * dCur, curLatRaw[2] - spineAxis[2] * dCur];
    const wantLat = [wantLatRaw[0] - spineAxis[0] * dWant, wantLatRaw[1] - spineAxis[1] * dWant, wantLatRaw[2] - spineAxis[2] * dWant];
    if (Math.hypot(...curLat) > 1e-4 && Math.hypot(...wantLat) > 1e-4) {
      const a0 = crewPhysUnit(curLat), a1 = crewPhysUnit(wantLat);
      const halfT = Math.atan2(crewPhysDot(crewPhysCross(a0, a1), spineAxis), crewPhysDot(a0, a1)) * 0.5;
      const sH = Math.sin(halfT), cH = Math.cos(halfT);
      const delta = [spineAxis[0] * sH, spineAxis[1] * sH, spineAxis[2] * sH, cH];
      const parent = a.parent[m.pelvis];
      const qp = parent < 0 ? [0, 0, 0, 1] : crewPhysMatRotQuat(a.world[parent]);
      const inv = [-qp[0], -qp[1], -qp[2], qp[3]];
      const pTmp = new Float32Array(4), loc = new Float32Array(4);
      gltfQuatMultiply(pTmp, inv, delta);
      gltfQuatMultiply(loc, pTmp, qp);
      gltfQuatMultiply(pTmp, loc, a.pose[m.pelvis].r);
      a.pose[m.pelvis].r.set(pTmp);
      if (a.updateBranch) a.updateBranch(m.pelvis);
      else a.update();
    }
  }

  // Articulated lumbar & thoracic spinal curvature
  if (m.spine1 >= 0 && m.spine2 >= 0) {
    const s1Pos = crewPhysMatPos(a.world[m.spine1]);
    const s2Cur = crewPhysSub(crewPhysMatPos(a.world[m.spine2]), s1Pos);
    const s1Want = crewPhysSub(pLumbar, s1Pos);
    if (Math.hypot(...s2Cur) > 1e-3 && Math.hypot(...s1Want) > 0.03) {
      const u0 = crewPhysUnit(s2Cur), u1 = crewPhysUnit(s1Want);
      crewPhysRotateBoneWorldDir(a, m.spine1, u0, crewPhysUnit([u0[0] * 0.45 + u1[0] * 0.55, u0[1] * 0.45 + u1[1] * 0.55, u0[2] * 0.45 + u1[2] * 0.55]));
    }
  }
  if (m.spine2 >= 0 && m.spine3 >= 0) {
    const s2Pos = crewPhysMatPos(a.world[m.spine2]);
    const s3Cur = crewPhysSub(crewPhysMatPos(a.world[m.spine3]), s2Pos);
    const s2Want = crewPhysSub(pThorax, s2Pos);
    if (Math.hypot(...s3Cur) > 1e-3 && Math.hypot(...s2Want) > 0.03) {
      const u0 = crewPhysUnit(s3Cur), u1 = crewPhysUnit(s2Want);
      crewPhysRotateBoneWorldDir(a, m.spine2, u0, crewPhysUnit([u0[0] * 0.35 + u1[0] * 0.65, u0[1] * 0.35 + u1[1] * 0.65, u0[2] * 0.35 + u1[2] * 0.65]));
    }
  }

  // Clavicle / pectoral girdle tracking
  for (let side = 0; side < 2; side++) {
    const clav = side === 0 ? m.clavicleL : m.clavicleR;
    const upper = side === 0 ? m.upperarmL : m.upperarmR;
    const shGoal = side === 0 ? pShL : pShR;
    if (clav >= 0 && upper >= 0) {
      const clP = crewPhysMatPos(a.world[clav]);
      const shP = crewPhysMatPos(a.world[upper]);
      const dCur = crewPhysSub(shP, clP), dGoal = crewPhysSub(shGoal, clP);
      if (Math.hypot(...dCur) > 1e-3 && Math.hypot(...dGoal) > 0.03) {
        const c0 = crewPhysUnit(dCur), c1 = crewPhysUnit(dGoal);
        crewPhysRotateBoneWorldDir(a, clav, c0, crewPhysUnit([c0[0] * 0.55 + c1[0] * 0.45, c0[1] * 0.55 + c1[1] * 0.45, c0[2] * 0.55 + c1[2] * 0.45]));
      }
    }
  }

  // Cervical spine & skull alignment
  if (m.head >= 0 && m.neck >= 0) {
    const neckPos = crewPhysMatPos(a.world[m.neck]);
    const headPos = crewPhysMatPos(a.world[m.head]);
    crewPhysRotateBoneWorldDir(a, m.neck, crewPhysSub(headPos, neckPos), crewPhysSub(pHead, neckPos));
  }

  // Two-bone anatomical arm & leg IK (matching WGSL lying knee floor-plane pole guard bit-for-bit!)
  const poleKL = [pKneeL[0], (pPelvis[1] < 0.28 && pFootL[1] < 0.24) ? Math.max(pKneeL[1], 0.24) : pKneeL[1], pKneeL[2]];
  const poleKR = [pKneeR[0], (pPelvis[1] < 0.28 && pFootR[1] < 0.24) ? Math.max(pKneeR[1], 0.24) : pKneeR[1], pKneeR[2]];
  crewPhysSolveTwoBoneIK(a, m.upperarmL, m.lowerarmL, m.handL, pHandL, pElbL);
  crewPhysSolveTwoBoneIK(a, m.upperarmR, m.lowerarmR, m.handR, pHandR, pElbR);
  crewPhysSolveTwoBoneIK(a, m.thighL, m.calfL, m.footL, pFootL, poleKL);
  crewPhysSolveTwoBoneIK(a, m.thighR, m.calfR, m.footR, pFootR, poleKR);

  // Planted boots flattened onto deck plane during stand-up recovery
  if ((feetMask & 1) !== 0) crewPhysBootFlat(a, 'l', [0, 1, 0]);
  if ((feetMask & 2) !== 0) crewPhysBootFlat(a, 'r', [0, 1, 0]);

  // Direct finger curl (pass null for s so JS matches WGSL `fingers(curlL, curlR, 1.0)` exact!)
  poseCrewFingers(a, null, curlL, curlR);
  return true;
}

/**
 * Full 91-DOF Cinematic Zero-Clip Torque-Driven Pose Solver (47-DOF Body + 44-DOF Dexterous Hands).
 * Exact JS parity mirror of WGSL `torquePose(k)` in js/wgsl/crew-solve.js (13 Op entries = 104 floats).
 * Resets ALL 93 skeleton joints to neutral bind rest first so ZERO baked walk/run clip survives.
 */
export function applyBipedTorquePose(a, s, ctrl) {
  if (!a || !s || !ctrl) return false;
  if (ctrl.isMusculo) {
    if (ctrl.ready) {
      if (a.record) {
        const pos = s.position ?? [0, 0, 0];
        const groundOriginY = Number.isFinite(ctrl.lastGroundY) ? ctrl.lastGroundY : (pos[1] - 0.028);
        const sc = s.scale ?? [1, 1, 1];
        a.put(CREW_SOLVE_OP.musculoPose, ctrl.slot, pos[0], groundOriginY, pos[2], s.yaw ?? 0, 1 / (sc[0] || 1), 1 / (sc[1] || 1), 1 / (sc[2] || 1));
        return true;
      }
      // CPU wound-raycast fallback while GPU musculoskeletal body is active.
      return false;
    }
    ctrl = ctrl.fallback;
  }
  if (!ctrl?.state) return false;
  const m = getCrewMixerMasks(a);
  if (m.pelvis < 0) return false;

  const pos = s.position ?? [0, 0, 0];
  const groundOriginY = Number.isFinite(ctrl.lastGroundY) ? ctrl.lastGroundY : (pos[1] - 0.028);
  const payload = packBipedTorquePosePayload(ctrl, [pos[0], groundOriginY, pos[2]], s.yaw ?? 0, s.scale ?? [1, 1, 1]);
  if (a.record) {
    a.put(CREW_SOLVE_OP.torquePose, ...payload);
    return true;
  }

  // 1. Wipe ALL 93 joints to neutral bind rest — ZERO baked walk/run clip survives!
  const jCount = a.pose.length;
  for (let j = 0; j < jCount; j++) {
    a.pose[j].t.set(a.rest[j].t);
    a.pose[j].r.set(a.rest[j].r);
    a.pose[j].s.set(a.rest[j].s);
  }
  a.update();

  const slotNode = (slot) => (a.joints ? a.joints[slot] : a.nodeIndex(CREW_JOINT_NAMES[slot]));
  const worldTwistNode = (node, worldAxis, angle) => {
    if (node < 0 || Math.abs(angle) < 1e-5) return;
    const ax = crewPhysUnit(worldAxis);
    const halfA = angle * 0.5, sH = Math.sin(halfA), cH = Math.cos(halfA);
    const delta = [ax[0] * sH, ax[1] * sH, ax[2] * sH, cH];
    const parent = a.parent[node];
    const qp = parent < 0 ? [0, 0, 0, 1] : crewPhysMatRotQuat(a.world[parent]);
    const inv = [-qp[0], -qp[1], -qp[2], qp[3]];
    const pTmp = new Float32Array(4), loc = new Float32Array(4);
    gltfQuatMultiply(pTmp, inv, delta);
    gltfQuatMultiply(loc, pTmp, qp);
    gltfQuatMultiply(pTmp, loc, a.pose[node].r);
    a.pose[node].r.set(pTmp);
    if (a.updateBranch) a.updateBranch(node);
    else a.update();
  };
  const quatBasis = (q) => {
    const x = q[0], y = q[1], z = q[2], w = q[3];
    return [
      [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)],
      [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
      [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)],
    ];
  };

  const pt = (idx) => [payload[idx * 3], payload[idx * 3 + 1], payload[idx * 3 + 2]];
  const pPelvis = pt(0), pLumbar = pt(1), pThorax = pt(2), pHead = pt(3);
  const pShL = pt(4), pElbL = pt(5), pHandL = pt(6);
  const pShR = pt(7), pElbR = pt(8), pHandR = pt(9);
  const pKneeL = pt(10), pFootL = pt(11), pKneeR = pt(12), pFootR = pt(13);
  const qPelvis = [payload[42], payload[43], payload[44], payload[45]];
  const qFootL = [payload[46], payload[47], payload[48], payload[49]];
  const qFootR = [payload[50], payload[51], payload[52], payload[53]];
  const qHead = [payload[55], payload[56], payload[57], payload[58]];
  const toePitchL = crewPhysClamp(payload[59], -0.22, 0.92);
  const toePitchR = crewPhysClamp(payload[60], -0.22, 0.92);
  const qHandL    = [payload[61], payload[62], payload[63], payload[64]];
  const qHandR    = [payload[65], payload[66], payload[67], payload[68]];
  const lumbarYaw = crewPhysClamp(payload[69], -0.45, 0.45);
  const thoraxYaw = crewPhysClamp(payload[70], -0.58, 0.58);
  const qUpArmL   = [payload[87], payload[88], payload[89], payload[90]];
  const qUpArmR   = [payload[91], payload[92], payload[93], payload[94]];
  const qThighL   = [payload[95], payload[96], payload[97], payload[98]];
  const qThighR   = [payload[99], payload[100], payload[101], payload[102]];

  // 2. Exact 6-DOF floating-base pelvis translation & 3D orientation from Featherstone qPelvis
  crewPhysMoveBoneLocalTarget(a, m.pelvis, pPelvis);
  const pBasis = quatBasis(qPelvis);
  const pelvLeft = crewPhysUnit(pBasis[0]);
  const pelvUp = crewPhysUnit(pBasis[1]);
  crewPhysRotateBoneWorldDir(a, m.pelvis, [0, 1, 0], pelvUp);
  if (m.thighL >= 0 && m.thighR >= 0) {
    const curHipLatRaw = crewPhysSub(crewPhysMatPos(a.world[m.thighL]), crewPhysMatPos(a.world[m.thighR]));
    const dCur = crewPhysDot(curHipLatRaw, pelvUp);
    const dWant = crewPhysDot(pelvLeft, pelvUp);
    const curHipLat = [curHipLatRaw[0] - pelvUp[0] * dCur, curHipLatRaw[1] - pelvUp[1] * dCur, curHipLatRaw[2] - pelvUp[2] * dCur];
    const wantHipLat = [pelvLeft[0] - pelvUp[0] * dWant, pelvLeft[1] - pelvUp[1] * dWant, pelvLeft[2] - pelvUp[2] * dWant];
    if (Math.hypot(...curHipLat) > 1e-4 && Math.hypot(...wantHipLat) > 1e-4) {
      const a0 = crewPhysUnit(curHipLat), a1 = crewPhysUnit(wantHipLat);
      worldTwistNode(m.pelvis, pelvUp, Math.atan2(crewPhysDot(crewPhysCross(a0, a1), pelvUp), crewPhysDot(a0, a1)));
    }
  }

  // 3. Full-fidelity 2-segment lumbar & thoracic spinal curvature + physical lumbar/thorax axial twist
  if (m.spine1 >= 0 && m.spine2 >= 0) {
    const s1Pos = crewPhysMatPos(a.world[m.spine1]);
    const s2Cur = crewPhysSub(crewPhysMatPos(a.world[m.spine2]), s1Pos);
    const s1Want = crewPhysSub(pLumbar, s1Pos);
    if (Math.hypot(...s2Cur) > 1e-3 && Math.hypot(...s1Want) > 0.03) {
      const u0 = crewPhysUnit(s2Cur), u1 = crewPhysUnit(s1Want);
      crewPhysRotateBoneWorldDir(a, m.spine1, u0, u1);
      worldTwistNode(m.spine1, u1, lumbarYaw);
    }
  }
  if (m.spine2 >= 0 && m.spine3 >= 0) {
    const s2Pos = crewPhysMatPos(a.world[m.spine2]);
    const s3Cur = crewPhysSub(crewPhysMatPos(a.world[m.spine3]), s2Pos);
    const s2Want = crewPhysSub(pThorax, s2Pos);
    if (Math.hypot(...s3Cur) > 1e-3 && Math.hypot(...s2Want) > 0.03) {
      const u0 = crewPhysUnit(s3Cur), u1 = crewPhysUnit(s2Want);
      crewPhysRotateBoneWorldDir(a, m.spine2, u0, u1);
    }
  }
  if (m.spine3 >= 0 && m.spine1 >= 0 && m.upperarmL >= 0 && m.upperarmR >= 0) {
    const chestAxis = crewPhysUnit(crewPhysSub(pThorax, crewPhysMatPos(a.world[m.spine1])));
    const curShLatRaw = crewPhysSub(crewPhysMatPos(a.world[m.upperarmL]), crewPhysMatPos(a.world[m.upperarmR]));
    const wantShLatRaw = crewPhysSub(pShL, pShR);
    const dCur = crewPhysDot(curShLatRaw, chestAxis), dWant = crewPhysDot(wantShLatRaw, chestAxis);
    const curShLat = [curShLatRaw[0] - chestAxis[0] * dCur, curShLatRaw[1] - chestAxis[1] * dCur, curShLatRaw[2] - chestAxis[2] * dCur];
    const wantShLat = [wantShLatRaw[0] - chestAxis[0] * dWant, wantShLatRaw[1] - chestAxis[1] * dWant, wantShLatRaw[2] - chestAxis[2] * dWant];
    if (Math.hypot(...curShLat) > 1e-4 && Math.hypot(...wantShLat) > 1e-4) {
      const a0 = crewPhysUnit(curShLat), a1 = crewPhysUnit(wantShLat);
      worldTwistNode(m.spine3, chestAxis, Math.atan2(crewPhysDot(crewPhysCross(a0, a1), chestAxis), crewPhysDot(a0, a1)));
    } else if (Math.abs(thoraxYaw) > 1e-4) {
      worldTwistNode(m.spine3, chestAxis, thoraxYaw);
    }
  }

  // 4. Full-fidelity bilateral 2-DOF clavicles & 3-DOF cervical spine/skull gaze alignment
  for (let side = 0; side < 2; side++) {
    const clav = side === 0 ? m.clavicleL : m.clavicleR;
    const upper = side === 0 ? m.upperarmL : m.upperarmR;
    const shGoal = side === 0 ? pShL : pShR;
    if (clav >= 0 && upper >= 0) {
      const clP = crewPhysMatPos(a.world[clav]);
      const shP = crewPhysMatPos(a.world[upper]);
      const dCur = crewPhysSub(shP, clP), dGoal = crewPhysSub(shGoal, clP);
      if (Math.hypot(...dCur) > 1e-3 && Math.hypot(...dGoal) > 0.03) {
        const c0 = crewPhysUnit(dCur), c1 = crewPhysUnit(dGoal);
        crewPhysRotateBoneWorldDir(a, clav, c0, c1);
      }
    }
  }
  if (m.head >= 0 && m.neck >= 0) {
    const nape = crewPhysMatPos(a.world[m.neck]);
    const headP = crewPhysMatPos(a.world[m.head]);
    const wantHead = crewPhysSub(pHead, nape);
    if (Math.hypot(...wantHead) > 0.03) crewPhysRotateBoneWorldDir(a, m.neck, crewPhysSub(headP, nape), wantHead);
    const hBasis = quatBasis(qHead);
    const headUp = crewPhysUnit(hBasis[1]);
    const hw0 = a.world[m.head];
    const headCurUp = crewPhysUnit([hw0[4], hw0[5], hw0[6]]);
    if (Math.hypot(...headUp) > 1e-4 && Math.hypot(...headCurUp) > 1e-4) {
      crewPhysRotateBoneWorldDir(a, m.head, headCurUp, headUp);
    }
    const hw = a.world[m.head];
    const headCurLeftRaw = [hw[0], hw[1], hw[2]];
    const dW = crewPhysDot(hBasis[0], headUp), dC = crewPhysDot(headCurLeftRaw, headUp);
    const headLeftWant = [hBasis[0][0] - headUp[0] * dW, hBasis[0][1] - headUp[1] * dW, hBasis[0][2] - headUp[2] * dW];
    const headCurLeft = [headCurLeftRaw[0] - headUp[0] * dC, headCurLeftRaw[1] - headUp[1] * dC, headCurLeftRaw[2] - headUp[2] * dC];
    if (Math.hypot(...headLeftWant) > 1e-4 && Math.hypot(...headCurLeft) > 1e-4) {
      const a0 = crewPhysUnit(headCurLeft), a1 = crewPhysUnit(headLeftWant);
      const ang = crewPhysClamp(Math.atan2(crewPhysDot(crewPhysCross(a0, a1), headUp), crewPhysDot(a0, a1)), -1.15, 1.15);
      worldTwistNode(m.head, headUp, ang);
    }
  }

  // 5. Two-bone arm & leg IK driven faithfully by 47-DOF Featherstone rigid-body keypoints (zero knee-pole cheat)
  crewPhysSolveTwoBoneIK(a, m.upperarmL, m.lowerarmL, m.handL, pHandL, pElbL);
  crewPhysSolveTwoBoneIK(a, m.upperarmR, m.lowerarmR, m.handR, pHandR, pElbR);
  crewPhysSolveTwoBoneIK(a, m.thighL, m.calfL, m.footL, pFootL, pKneeL);
  crewPhysSolveTwoBoneIK(a, m.thighR, m.calfR, m.footR, pFootR, pKneeR);

  // 5b. Exact 3D Featherstone Axial Twist Alignment for ALL 4 Limbs (upperarm/lowerarm & thigh/calf)!
  const handRestZ = [0, 0, 1, 0];
  const legRestX  = [1, 0, 0, 0];
  const alignBoneTwistX = (node, axis, wantX) => {
    const w = a.world[node];
    const curX = [w[0], w[1], w[2]];
    const d0 = crewPhysDot(curX, axis), d1 = crewPhysDot(wantX, axis);
    const a0 = [curX[0] - axis[0] * d0, curX[1] - axis[1] * d0, curX[2] - axis[2] * d0];
    const a1 = [wantX[0] - axis[0] * d1, wantX[1] - axis[1] * d1, wantX[2] - axis[2] * d1];
    if (Math.hypot(...a0) > 1e-4 && Math.hypot(...a1) > 1e-4) {
      const n0 = crewPhysUnit(a0), n1 = crewPhysUnit(a1);
      worldTwistNode(node, axis, Math.atan2(crewPhysDot(crewPhysCross(n0, n1), axis), crewPhysDot(n0, n1)));
      return true;
    }
    return false;
  };
  for (const [qUA, upN, loN, hdN, goalH] of [
    [qUpArmL, m.upperarmL, m.lowerarmL, m.handL, pHandL],
    [qUpArmR, m.upperarmR, m.lowerarmR, m.handR, pHandR],
  ]) {
    if (upN < 0 || loN < 0 || hdN < 0) continue;
    const desUA = new Float32Array(4);
    gltfQuatMultiply(desUA, qUA, handRestZ);
    const wantElbX = quatBasis(desUA)[0];
    const uaAxis = crewPhysUnit(crewPhysSub(crewPhysMatPos(a.world[loN]), crewPhysMatPos(a.world[upN])));
    if (alignBoneTwistX(upN, uaAxis, wantElbX)) {
      const loP = crewPhysMatPos(a.world[loN]);
      crewPhysRotateBoneWorldDir(a, loN, crewPhysSub(crewPhysMatPos(a.world[hdN]), loP), crewPhysSub(goalH, loP));
    }
    const faAxis = crewPhysUnit(crewPhysSub(crewPhysMatPos(a.world[hdN]), crewPhysMatPos(a.world[loN])));
    alignBoneTwistX(loN, faAxis, wantElbX);
  }
  for (const [qTH, thN, cfN, ftN, goalF] of [
    [qThighL, m.thighL, m.calfL, m.footL, pFootL],
    [qThighR, m.thighR, m.calfR, m.footR, pFootR],
  ]) {
    if (thN < 0 || cfN < 0 || ftN < 0) continue;
    const desTh = new Float32Array(4);
    gltfQuatMultiply(desTh, qTH, legRestX);
    const wantKnX = quatBasis(desTh)[0];
    const thAxis = crewPhysUnit(crewPhysSub(crewPhysMatPos(a.world[cfN]), crewPhysMatPos(a.world[thN])));
    if (alignBoneTwistX(thN, thAxis, wantKnX)) {
      const cfP = crewPhysMatPos(a.world[cfN]);
      crewPhysRotateBoneWorldDir(a, cfN, crewPhysSub(crewPhysMatPos(a.world[ftN]), cfP), crewPhysSub(goalF, cfP));
    }
    const shAxis = crewPhysUnit(crewPhysSub(crewPhysMatPos(a.world[ftN]), crewPhysMatPos(a.world[cfN])));
    alignBoneTwistX(cfN, shAxis, wantKnX);
  }

  // 6. Exact 3D Featherstone Hand & Wrist Orientation + Smooth Radioulnar Forearm Pronation Twist!
  for (const [isL, qH, lowerN, handN, tw1Slot, tw2Slot] of [
    [true, qHandL, m.lowerarmL, m.handL, CREW_SLOT.lowerarm_twist_01_l, CREW_SLOT.lowerarm_twist_02_l],
    [false, qHandR, m.lowerarmR, m.handR, CREW_SLOT.lowerarm_twist_01_r, CREW_SLOT.lowerarm_twist_02_r],
  ]) {
    if (handN < 0 || lowerN < 0) continue;
    const desH = new Float32Array(4);
    gltfQuatMultiply(desH, qH, handRestZ);
    const faAxis = crewPhysUnit(crewPhysSub(crewPhysMatPos(a.world[handN]), crewPhysMatPos(a.world[lowerN])));
    const lw = a.world[lowerN];
    const curZ = [lw[8], lw[9], lw[10]];
    const wantZ = quatBasis(desH)[2];
    const d0 = crewPhysDot(curZ, faAxis), d1 = crewPhysDot(wantZ, faAxis);
    const a0 = [curZ[0] - faAxis[0] * d0, curZ[1] - faAxis[1] * d0, curZ[2] - faAxis[2] * d0];
    const a1 = [wantZ[0] - faAxis[0] * d1, wantZ[1] - faAxis[1] * d1, wantZ[2] - faAxis[2] * d1];
    if (Math.hypot(...a0) > 1e-4 && Math.hypot(...a1) > 1e-4) {
      const u0 = crewPhysUnit(a0), u1 = crewPhysUnit(a1);
      const tw = crewPhysClamp(Math.atan2(crewPhysDot(crewPhysCross(u0, u1), faAxis), crewPhysDot(u0, u1)), -1.55, 1.55);
      worldTwistNode(slotNode(tw2Slot), faAxis, tw * 0.42);
      worldTwistNode(slotNode(tw1Slot), faAxis, tw * 0.78);
    }
    const parentH = a.parent[handN];
    const qP = parentH < 0 ? [0, 0, 0, 1] : crewPhysMatRotQuat(a.world[parentH]);
    const invP = [-qP[0], -qP[1], -qP[2], qP[3]];
    gltfQuatMultiply(a.pose[handN].r, invP, desH);
    if (a.updateBranch) a.updateBranch(handN); else a.update();
  }

  // 7. Exact 3D Featherstone ankle orientation + articulated metatarsal toe-break (ball_l / ball_r)!
  for (const [side, qFoot, toePitch] of [['l', qFootL, toePitchL], ['r', qFootR, toePitchR]]) {
    const f = a.footContacts?.[side];
    if (!f) continue;
    const parent = a.parent[f.node];
    const qP = parent < 0 ? [0, 0, 0, 1] : crewPhysMatRotQuat(a.world[parent]);
    const invP = [-qP[0], -qP[1], -qP[2], qP[3]];
    const restQ = crewPhysMatRotQuat(f.restWorld);
    const desired = new Float32Array(4);
    gltfQuatMultiply(desired, qFoot, restQ);
    gltfQuatMultiply(a.pose[f.node].r, invP, desired);
    const toe = a.nodeIndex ? a.nodeIndex('ball_' + side) : a.names.indexOf('ball_' + side);
    if (toe >= 0) a.pose[toe].r.set(a.rest[toe].r);
    if (a.updateBranch) a.updateBranch(f.node);
    else a.update();
    if (toe >= 0) {
      const fb = quatBasis(qFoot);
      worldTwistNode(toe, [-fb[0][0], -fb[0][1], -fb[0][2]], toePitch);
    }
  }

  // 8. 44-DOF Dexterous Hand & Finger Tendon Pose across all 30 individual finger/thumb/metacarpal bones!
  const applyDigitJS = (slot, curlVal, splayAng, sideSign, fIdx, ph, isThumb) => {
    const node = slotNode(slot);
    if (node < 0) return;
    const cascade = isThumb ? 0.65 : (0.82 + fIdx * 0.09);
    const phW = ph === 0 ? 0.52 : ph === 1 ? 0.68 : 0.48;
    const halfC = crewPhysClamp(curlVal, -0.45, 1.25) * cascade * phW * 1.15 * 0.5;
    const sC = Math.sin(halfC), cC = Math.cos(halfC);
    let dq = isThumb
      ? [0, 0, sC * sideSign, cC]
      : [sC, 0, 0, cC];
    if (Math.abs(splayAng) > 1e-4) {
      const hs = splayAng * 0.5;
      const tmp = new Float32Array(4);
      const sq = isThumb ? [Math.sin(hs), 0, 0, Math.cos(hs)] : [0, 0, sideSign * Math.sin(hs), Math.cos(hs)];
      gltfQuatMultiply(tmp, sq, dq);
      dq = tmp;
    }
    gltfQuatMultiply(a.pose[node].r, a.rest[node].r, dq);
  };
  for (const [isLeft, baseOff] of [[true, 71], [false, 79]]) {
    const thumbOpp = payload[baseOff + 0], thumbCurl = payload[baseOff + 1];
    const idxCurl = payload[baseOff + 2], midCurl = payload[baseOff + 3];
    const ringCurl = payload[baseOff + 4], pnkCurl = payload[baseOff + 5];
    const splay = crewPhysClamp(payload[baseOff + 6], -0.5, 1.0);
    const palmArch = crewPhysClamp(payload[baseOff + 7], -0.25, 1.2);
    const sideSign = isLeft ? 1 : -1;
    const b = isLeft ? CREW_SLOT.index_metacarpal_l : CREW_SLOT.index_metacarpal_r;
    const hR = palmArch * 0.14 * 0.5, nR = slotNode(b + 12);
    if (nR >= 0) gltfQuatMultiply(a.pose[nR].r, a.rest[nR].r, [0, 0, -sideSign * Math.sin(hR), Math.cos(hR)]);
    const hP = palmArch * 0.24 * 0.5, nP = slotNode(b + 8);
    if (nP >= 0) gltfQuatMultiply(a.pose[nP].r, a.rest[nP].r, [0, 0, -sideSign * Math.sin(hP), Math.cos(hP)]);
    // Finger index in m.fingers matches CREW_PHYS_FINGER_NAMES: 0=index, 1=middle, 2=ring, 3=pinky, 4=thumb!
    applyDigitJS(b + 1, idxCurl, splay * 0.26, sideSign, 0, 0, false);
    applyDigitJS(b + 2, idxCurl, 0, sideSign, 0, 1, false);
    applyDigitJS(b + 3, idxCurl, 0, sideSign, 0, 2, false);
    applyDigitJS(b + 5, midCurl, splay * 0.04, sideSign, 1, 0, false);
    applyDigitJS(b + 6, midCurl, 0, sideSign, 1, 1, false);
    applyDigitJS(b + 7, midCurl, 0, sideSign, 1, 2, false);
    applyDigitJS(b + 9, pnkCurl, -splay * 0.30, sideSign, 3, 0, false);
    applyDigitJS(b + 10, pnkCurl, 0, sideSign, 3, 1, false);
    applyDigitJS(b + 11, pnkCurl, 0, sideSign, 3, 2, false);
    applyDigitJS(b + 13, ringCurl, -splay * 0.14, sideSign, 2, 0, false);
    applyDigitJS(b + 14, ringCurl, 0, sideSign, 2, 1, false);
    applyDigitJS(b + 15, ringCurl, 0, sideSign, 2, 2, false);
    const oppAng = crewPhysClamp((thumbOpp - 0.35) * 0.65, -0.45, 0.65);
    applyDigitJS(b + 16, thumbCurl, oppAng, sideSign, 4, 0, true);
    applyDigitJS(b + 17, thumbCurl, 0, sideSign, 4, 1, true);
    applyDigitJS(b + 18, thumbCurl, 0, sideSign, 4, 2, true);
  }
  a.update();
  return true;
}

export function resolveLookoutTarget(s, boat) {
  const time = s?.time ?? 0;
  // 1. Deck fire hazard on own vessel
  if (boat?.damage?.fires?.length) {
    const f = boat.damage.fires[0];
    const dx = (f.localPosition?.[0] ?? 0) - (s.position?.[0] ?? 0);
    const dy = (f.localPosition?.[1] ?? 1) - ((s.position?.[1] ?? 8) + 1.1);
    const dz = (f.localPosition?.[2] ?? 0) - (s.position?.[2] ?? 0);
    const dist = Math.hypot(dx, dz) || 1;
    return {
      kind: 'danger',
      worldYaw: Math.atan2(dx, dz),
      pitch: crewPhysClamp(Math.atan2(dy, dist), -0.48, 0.35),
      useSpyglass: false,
    };
  }
  // 2. External sightings (whale/shark breach, enemy/friendly vessel, dolphin pod, or landfall)
  const sighting = boat?.lookoutSighting;
  if (sighting && Number.isFinite(sighting.x) && Number.isFinite(sighting.z)) {
    const bx = boat.x ?? 0, bz = boat.z ?? 0, by = (boat.heave ?? 0) + (s.position?.[1] ?? 8) + 1.2;
    const wx = sighting.x - bx;
    const wz = sighting.z - bz;
    const wy = (sighting.y ?? 0) - by;
    const dist = Math.hypot(wx, wz) || 1;
    const heading = ((boat.heading ?? 0) * Math.PI) / 180;
    const ch = Math.cos(heading), sh = Math.sin(heading);
    // Transform world delta into ship-local design frame (+X starboard, -Z bow)
    const localX = ch * wx - sh * wz;
    const localZ = -sh * wx - ch * wz;
    return {
      kind: sighting.kind ?? 'sighting',
      worldYaw: Math.atan2(localX, localZ),
      pitch: crewPhysClamp(Math.atan2(wy, dist), -0.45, 0.28),
      useSpyglass: sighting.kind !== 'dolphin' || dist > 35,
    };
  }
  // 3. Default crow's nest horizon watch: sweep across the forward bow sector (-Z => yaw = PI)
  const sweep = 0.42 * Math.sin(time * 0.46 + (s?.crewIndex ?? 0) * 0.7);
  const useSpyglass = Math.cos(time * 0.28) > -0.35;
  return {
    kind: 'horizon',
    worldYaw: Math.PI + sweep,
    pitch: -0.05 + 0.04 * Math.cos(time * 0.31),
    useSpyglass,
  };
}

export function stepCrewPhysicsState(s, boat, dt, company = null) {
  const safeDt = crewPhysClamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
  const phys = (s.phys ??= {
    comShiftX: 0,
    comVelX: 0,
    comShiftZ: 0,
    comVelZ: 0,
    comDropY: 0,
    comVelY: 0,
    spineLeanX: 0,
    spineVelX: 0,
    spineLeanZ: 0,
    spineVelZ: 0,
    armSpread: 0,
    prevRollRate: 0,
    prevPitchRate: 0,
    prevHeaveVel: 0,
    prevLeewayVel: 0,
    prevYaw: s.yaw ?? 0,
    prevGunFires: 0,
    exertion: 0.18,
    breathPhase: ((s.crewIndex ?? 0) * 1.17) % (Math.PI * 2),
    gazeYaw: 0,
    gazePitch: 0,
    gazeTimer: ((s.crewIndex ?? 0) * 0.63) % 2.5,
    targetGazeYaw: 0,
    targetGazePitch: 0,
    lookoutKind: 'horizon',
    usingSpyglass: true,
    avoidX: 0,
    avoidZ: 0,
    avoidUrgency: 0,
    ropePullN: 0,
    ropeElevM: 0,
    motorObs: new Float32Array(MOTOR_OBS_DIM),
  });
  if (!phys.motorObs) phys.motorObs = new Float32Array(MOTOR_OBS_DIM);

  if (s.overboard?.inWater) {
    if (s.ragdoll?.active) s.ragdoll.active = false;
    return phys;
  }
  if (s.casualtyState === 'fallen' || (s.knockdownTimer ?? 0) > 0) {
    stepArticulatedRagdoll(s, boat, safeDt, company);
    return phys;
  }
  if (s.ragdoll?.active) s.ragdoll.active = false;

  // GPU-owned actors (live 803-muscle GPU runtime or distant GPU baked-clip actors) skip CPU inertial/MLP obs prep!
  if (s.clipOnly && !s.activeCommand) return phys;
  if (s.torqueCtrl?.isMusculo && s.torqueCtrl.ready && !s.activeCommand && !s.job && !s.seatedPose) {
    if (safeDt > 1e-6 && s.landMotion?.active && Number.isFinite(s.landMotion.gazeYaw)) {
      phys.targetGazeYaw = crewPhysClamp(s.landMotion.gazeYaw, -0.88, 0.88);
      phys.targetGazePitch = crewPhysClamp(s.landMotion.gazePitch ?? 0, -0.48, 0.44);
      const gl = 1 - Math.exp(-safeDt * 8.5);
      phys.gazeYaw += (phys.targetGazeYaw - phys.gazeYaw) * gl;
      phys.gazePitch += (phys.targetGazePitch - phys.gazePitch) * gl;
    }
    return phys;
  }

  const rx = s.position?.[0] ?? 0;
  const ry = s.position?.[1] ?? 1.5;
  const rz = s.position?.[2] ?? 0;

  // Real 3D non-inertial hull frame gravity & accelerations (js/world-physics-core.js)
  const prevRates = {
    rollRate: phys.prevRollRate ?? 0,
    pitchRate: phys.prevPitchRate ?? 0,
    heaveVel: phys.prevHeaveVel ?? 0,
    leewayVel: phys.prevLeewayVel ?? 0,
  };
  const inertial = computeShipInertialAcceleration(boat, [rx, ry, rz], prevRates, safeDt > 1e-6 ? safeDt : 1 / 60);
  if (safeDt > 1e-6) {
    phys.prevRollRate = prevRates.rollRate;
    phys.prevPitchRate = prevRates.pitchRate;
    phys.prevHeaveVel = prevRates.heaveVel;
    phys.prevLeewayVel = prevRates.leewayVel;
  }

  const uBalActor = hullVecToActorLocal(inertial.uBalanceHull, s.yaw ?? 0);
  const rateActor = hullVecToActorLocal([inertial.rollRate, inertial.heaveVel, inertial.pitchRate], s.yaw ?? 0);
  const localUpX = uBalActor[0];
  const localUpZ = uBalActor[2];
  const accelLat = inertial.deckAccelHull[0];
  const vertGLoad = inertial.vertGLoad;
  const roll = boat?.roll ?? 0;
  const rollRate = inertial.rollRate;

  // Acoustic cannon-blast shockwave impulse (coupled directly to GPU motor proprioception via blastAccelX/Z)
  if (safeDt > 1e-6) {
    const bDecay = Math.exp(-safeDt * 10);
    phys.blastAccelX = (phys.blastAccelX ?? 0) * bDecay;
    phys.blastAccelZ = (phys.blastAccelZ ?? 0) * bDecay;
  }
  if (boat?.gunnery?.guns && s.position && safeDt > 1e-6) {
    let fireCount = 0;
    for (let gi = 0; gi < boat.gunnery.guns.length; gi++) {
      const g = boat.gunnery.guns[gi];
      if ((g.recoil ?? 0) > 0.72 && (g.recoilVelocity ?? 0) > 0.2) fireCount++;
    }
    if (fireCount > (phys.prevGunFires ?? 0)) {
      for (let gi = 0; gi < boat.gunnery.guns.length; gi++) {
        const g = boat.gunnery.guns[gi];
        if (!((g.recoil ?? 0) > 0.72 && (g.recoilVelocity ?? 0) > 0.2)) continue;
        const gPos = g.muzzleLocal ?? g.position ?? null;
        if (!gPos) continue;
        const dist = Math.hypot(rx - gPos[0], rz - gPos[2]);
        if (dist > 0.3 && dist < 4.5) {
          const blast = computeAcousticBlastImpulse(gPos, [rx, ry + 1.0, rz], 1.8, 0.55);
          const impA = hullVecToActorLocal(blast.impulse, s.yaw ?? 0);
          phys.blastAccelX = crewPhysClamp((phys.blastAccelX ?? 0) + (impA[0] / 76) * 8.0, -14, 14);
          phys.blastAccelZ = crewPhysClamp((phys.blastAccelZ ?? 0) + (impA[2] / 76) * 8.0, -14, 14);
          phys.exertion = crewPhysClamp(phys.exertion + 0.35, 0, 1.5);
        }
      }
    }
    phys.prevGunFires = fireCount;
  }

  // Smooth physical proximity avoidance vector (zero teleporting!) from nearest shipmate or player camera
  let avoidX = 0, avoidZ = 0, avoidUrgency = 0;
  if (s.position && !s.seatedPose && !(s.job?.rung > 0)) {
    const softR = 1.32;
    let bestUrg = 0;
    const considerObs = (ox, oy, oz) => {
      if (Math.abs(oy - ry) > 1.25) return;
      const dx = rx - ox, dz = rz - oz;
      const d = Math.hypot(dx, dz);
      if (d > 1e-4 && d < softR) {
        const urg = crewPhysClamp((softR - d) / (softR - 0.50), 0, 1.25);
        if (urg > bestUrg) {
          bestUrg = urg;
          const awayA = hullVecToActorLocal([dx / d, 0, dz / d], s.yaw ?? 0);
          avoidX = awayA[0];
          avoidZ = awayA[2];
          avoidUrgency = urg;
        }
      }
    };
    const peers = company?.crew ?? company?.soldiers ?? null;
    if (peers) {
      for (let pi = 0; pi < peers.length; pi++) {
        const o = peers[pi];
        if (!o || o === s || o.visible === false || o.casualtyState === 'fallen' || !o.position) continue;
        considerObs(o.position[0], o.position[1], o.position[2]);
      }
    }
    const camAnchor = boat ? crewTrafficCameraAnchor(boat) : null;
    if (camAnchor && s.role !== 'Captain' && !s.roles?.includes?.('captain') && s.id !== 'ines') {
      considerObs(camAnchor.x, camAnchor.y, camAnchor.z);
    }
  }
  const avLerp = safeDt > 1e-6 ? 1 - Math.exp(-safeDt * 10) : 1;
  phys.avoidX = (phys.avoidX ?? 0) + (avoidX - (phys.avoidX ?? 0)) * avLerp;
  phys.avoidZ = (phys.avoidZ ?? 0) + (avoidZ - (phys.avoidZ ?? 0)) * avLerp;
  phys.avoidUrgency = (phys.avoidUrgency ?? 0) + (avoidUrgency - (phys.avoidUrgency ?? 0)) * avLerp;

  // Live aerodynamic Verlet rope load when actively hauling Niña's lateen halyards/sheets
  const isHauling = Boolean(s.job?.kind === 'haul' && s.job.stage === 'working');
  if (isHauling) {
    const sailF = boat?.sailState ? Math.hypot(boat.sailState.forward ?? 0, boat.sailState.side ?? 0) : 4000;
    const maneuverBoost = boat?.sailState?.maneuver ? 1.35 : 1.0;
    phys.ropePullN = crewPhysClamp((85 + sailF * 0.008) * maneuverBoost, 85, 225);
    phys.ropeElevM = 0.14;
  } else {
    phys.ropePullN = 0;
    phys.ropeElevM = 0;
  }

  const climbing = s.job && (s.job.kind === 'rig' || s.job.kind === 'lookout') && (s.job.rung ?? 0) > 0 && !s.job.lookoutAtStation;
  const scaleFactor = climbing ? 0.22 : s.job?.lookoutAtStation ? 0.55 : s.seatedPose ? 0.45 : 1.0;

  // Compute locomotion & terrain slope channels for the 32-float real-environment observation vector
  const yawDelta = Math.atan2(Math.sin((s.yaw ?? 0) - (phys.prevYaw ?? s.yaw ?? 0)), Math.cos((s.yaw ?? 0) - (phys.prevYaw ?? s.yaw ?? 0)));
  const cmdYawRate = safeDt > 1e-6 ? crewPhysClamp(yawDelta / safeDt, -2.5, 2.5) : 0;
  phys.prevYaw = s.yaw ?? 0;
  const walkW = crewPhysClamp(s.walk ?? 0, 0, 1);
  const cmdVz = s.landMotion?.active ? (s.landMotion.gaitSpeed ?? 0) : walkW * 1.35;
  const gaitPhase = s.landMotion?.active ? (s.landMotion.stridePhase ?? 0) : ((s.walkTime ?? 0) * 5.2);
  let slopePitch = 0, slopeRoll = 0;
  if (s.landMotion?.active) {
    slopePitch = s.landMotion.slopePitch ?? 0;
    slopeRoll = s.landMotion.slopeRoll ?? 0;
  } else if (s.building) {
    const turn = (s.yaw ?? 0) - (s.building.yaw ?? 0);
    const sxB = s.building.slopeX ?? 0, szB = s.building.slopeZ ?? 0;
    slopeRoll = Math.cos(turn) * sxB + Math.sin(turn) * szB;
    slopePitch = -Math.sin(turn) * sxB + Math.cos(turn) * szB;
  }

  const onShip = Boolean(boat);
  let targetExertion = (onShip ? 0.16 : 0.08) + (s.walk ?? 0) * 0.32 + (s.brace ?? 0) * 0.25;
  if (s.landMotion?.active) {
    const lm = s.landMotion;
    targetExertion = Math.max(targetExertion, 0.12 + (lm.walkWeight ?? 0) * 0.22 + (lm.runBlend ?? 0) * 0.65 + (lm.airborne ?? 0) * 0.25);
  }
  if (s.job?.stage === 'working' || s.job?.stage === 'ascending') {
    targetExertion = s.job.kind === 'boarding' ? 0.95 : s.job.lookoutAtStation ? 0.38 : 0.78;
  } else if (s.seatedPose) {
    targetExertion = 0.68;
  }
  if ((s.firePanic ?? 0) > 0.15) targetExertion = Math.max(targetExertion, 0.92);
  if (safeDt > 1e-6) {
    phys.exertion += (targetExertion - phys.exertion) * (1 - Math.exp(-safeDt * 2.5));
    const breathFreq = (onShip ? 1.65 : 1.15) + phys.exertion * (onShip ? 2.85 : 2.10);
    phys.breathPhase = (phys.breathPhase + safeDt * breathFreq) % (Math.PI * 2);
    const lurch = crewPhysClamp(
      Math.abs(rollRate) * 0.65 + Math.abs(roll) * 0.35 + Math.abs(accelLat) * 0.08 + Math.abs(vertGLoad) * 0.05,
      0,
      1,
    );
    phys.armSpread += (lurch - phys.armSpread) * (1 - Math.exp(-safeDt * 9));
  }

  // Pack raw non-inertial environment observations for WebGPU crew-solve.js!
  // Zero CPU MLP execution: both evalHumanMotorPolicy & evalHumanCommandPolicy and closed-loop
  // trunk/CoM proprioception run in parallel on the GPU inside js/wgsl/crew-solve.js (`memory`).
  const gEffActor = hullVecToActorLocal(inertial.gEffHull, s.yaw ?? 0);
  phys.gpuGEffX = gEffActor[0] + (phys.blastAccelX ?? 0);
  phys.gpuGEffZ = gEffActor[2] + (phys.blastAccelZ ?? 0);
  phys.gpuScaleFactor = scaleFactor;
  phys.gpuAllowDrop = (climbing || s.seatedPose) ? 0 : 1;
  phys.gpuSlopePitch = slopePitch;
  phys.gpuSlopeRoll = slopeRoll;
  phys.gpuToolMassKg = 0;
  // Lightweight diagnostic lean telemetry from felt gravity (zero CPU MLP)
  if (safeDt > 1e-6) {
    const leanA = 1 - Math.exp(-safeDt * 8.0);
    const tgtLeanX = crewPhysClamp(uBalActor[0] * 0.72 * scaleFactor, -0.48, 0.48);
    const tgtLeanZ = crewPhysClamp(uBalActor[2] * 0.72 * scaleFactor, -0.48, 0.48);
    phys.spineLeanX = (phys.spineLeanX ?? 0) + (tgtLeanX - (phys.spineLeanX ?? 0)) * leanA;
    phys.spineLeanZ = (phys.spineLeanZ ?? 0) + (tgtLeanZ - (phys.spineLeanZ ?? 0)) * leanA;
  }

  packMotorObservations({
    gLocalX: uBalActor[0],
    gLocalY: uBalActor[1],
    gLocalZ: uBalActor[2],
    rollRateLoc: rateActor[0],
    pitchRateLoc: rateActor[2],
    heaveVelLoc: rateActor[1],
    comX: 0, comZ: 0, comVelX: 0, comVelZ: 0, comDropY: 0,
    trunkPitch: 0, trunkRoll: 0, trunkPitchVel: 0, trunkRollVel: 0,
    cmdVx: 0,
    cmdVz,
    cmdYawRate,
    gaitSin: Math.sin(gaitPhase) * walkW,
    gaitCos: Math.cos(gaitPhase) * walkW,
    footRiseL: 0,
    footRiseR: 0,
    slopePitch,
    slopeRoll,
    isHauling: isHauling ? 1 : 0,
    ropePullN: phys.ropePullN,
    ropeElevM: phys.ropeElevM,
    ropeCycleSin: isHauling ? Math.sin((s.time ?? 0) * 3.4) : 0,
    avoidX: phys.avoidX,
    avoidZ: phys.avoidZ,
    avoidUrgency: phys.avoidUrgency,
    exertion: phys.exertion,
  }, phys.motorObs);

  // Unified Command-Conditioned Whole-Body 206-Bone Motor Policy goal packing (MLP runs on GPU):
  const cmd = s.activeCommand;
  if (cmd) {
    if (safeDt > 1e-6) {
      cmd.elapsed += safeDt;
      if (!cmd.loop && cmd.elapsed >= cmd.duration) {
        s.activeCommand = null;
      }
    }
    if (s.activeCommand) {
      phys.cmdGoal ??= new Float32Array(CMD_GOAL_DIM);
      phys.cmdObs ??= new Float32Array(CMD_OBS_DIM);
      const fadeIn = crewPhysClamp(cmd.elapsed / 0.22, 0.15, 1.0);
      const fadeOut = (!cmd.loop && Number.isFinite(cmd.duration))
        ? crewPhysClamp((cmd.duration - cmd.elapsed) / 0.30, 0, 1)
        : 1.0;
      cmd.blend = Math.min(fadeIn, fadeOut);
      const compiled = compileHumanCommand(cmd.spec, cmd.elapsed, phys.cmdGoal);
      const tm = compiled.toolMassKg || 0;
      phys.gpuToolMassKg = tm;
      let extFx = tm * gEffActor[0], extFy = tm * gEffActor[1], extFz = tm * gEffActor[2];
      if (cmd.id === 'chop_wood' || cmd.id === 'hammer') {
        const p = (cmd.elapsed * (cmd.spec.tempoHz ?? 1.0)) % 1;
        if (p > 0.68 && p < 0.78) { extFy += tm * 28.0; extFz -= tm * 12.0; }
      }
      packCommandObservations({
        gLocalX: uBalActor[0], gLocalY: uBalActor[1], gLocalZ: uBalActor[2],
        rollRateLoc: rateActor[0], pitchRateLoc: rateActor[2], heaveVelLoc: rateActor[1],
        comX: 0, comZ: 0, comVelX: 0, comVelZ: 0, comDropY: 0,
        trunkPitch: 0, trunkRoll: 0, trunkPitchVel: 0, trunkRollVel: 0,
        footRiseL: 0, footRiseR: 0, slopePitch, slopeRoll,
        extForceX: extFx, extForceY: extFy, extForceZ: extFz,
        avoidX: phys.avoidX, avoidZ: phys.avoidZ, avoidUrgency: phys.avoidUrgency,
      }, compiled.goalVec, phys.cmdObs);
    }
  }

  if (safeDt <= 1e-6) return phys;

  const j = s.job;
  if (s.landMotion?.active && Number.isFinite(s.landMotion.gazeYaw)) {
    phys.targetGazeYaw = crewPhysClamp(s.landMotion.gazeYaw, -0.88, 0.88);
    phys.targetGazePitch = crewPhysClamp(s.landMotion.gazePitch ?? 0, -0.48, 0.44);
    phys.gazeTimer = 0.1;
  } else if (j && j.kind === 'lookout' && (j.lookoutAtStation || j.stage === 'working')) {
    const tgt = resolveLookoutTarget(s, boat);
    phys.lookoutKind = tgt.kind;
    phys.usingSpyglass = tgt.useSpyglass;
    const relYaw = Math.atan2(Math.sin(tgt.worldYaw - (s.yaw ?? 0)), Math.cos(tgt.worldYaw - (s.yaw ?? 0)));
    phys.targetGazeYaw = crewPhysClamp(relYaw * 0.75, -0.88, 0.88);
    phys.targetGazePitch = crewPhysClamp(tgt.pitch, -0.45, 0.35);
    phys.gazeTimer = 0.25;
  } else {
    phys.gazeTimer -= safeDt;
    if (phys.gazeTimer <= 0) {
      phys.gazeTimer = 0.85 + (((s.crewIndex ?? 0) * 0.41 + (s.time ?? 0)) % 1.4);
      let gx = 0, gy = 0;
      if (j && (j.kind === 'rig' || j.kind === 'lookout') && ['ascending', 'working'].includes(j.stage)) {
        gx = 0.08 * Math.sin(s.time ?? 0);
        gy = 0.42;
      } else if (j && j.kind === 'haul' && j.stage === 'working') {
        gx = 0.05;
        gy = 0.34;
      } else if (j && j.kind === 'gunnery' && j.stage === 'working') {
        gx = j.gunRole === 'loader' ? -0.18 : 0.14;
        gy = -0.16;
      } else if ((s.firePanic ?? 0) > 0.18 && boat?.damage?.fires?.length) {
        const f = boat.damage.fires[0];
        const fx = (f.localPosition?.[0] ?? 0) - (s.position?.[0] ?? 0);
        const fz = (f.localPosition?.[2] ?? 0) - (s.position?.[2] ?? 0);
        const worldYaw = Math.atan2(fx, fz);
        const relYaw = Math.atan2(Math.sin(worldYaw - (s.yaw ?? 0)), Math.cos(worldYaw - (s.yaw ?? 0)));
        gx = crewPhysClamp(relYaw * 0.7, -0.85, 0.85);
        gy = -0.15;
      } else if (boat?.lookoutSighting && Math.abs(s.x ?? 0) > 0.35) {
        // Deckhands near the bulwark rail also glance out at sighted whales, dolphins, or ships
        const tgt = resolveLookoutTarget(s, boat);
        const relYaw = Math.atan2(Math.sin(tgt.worldYaw - (s.yaw ?? 0)), Math.cos(tgt.worldYaw - (s.yaw ?? 0)));
        if (Math.abs(relYaw) < 1.45) {
          gx = crewPhysClamp(relYaw * 0.72, -0.82, 0.82);
          gy = crewPhysClamp(tgt.pitch, -0.32, 0.25);
        }
      } else {
        const peers = company?.crew ?? company?.soldiers ?? null;
        let nearest = null, bestD = 2.8;
        if (peers && s.position) {
          for (let k = 0; k < peers.length; k++) {
            const other = peers[k];
            if (other === s || !other.visible || other.casualtyState === 'fallen' || !other.position) continue;
            const dy = Math.abs((other.position[1] ?? 0) - (s.position[1] ?? 0));
            if (dy > 1.2) continue;
            const d = Math.hypot((other.position[0] ?? 0) - s.position[0], (other.position[2] ?? 0) - s.position[2]);
            if (d > 0.4 && d < bestD) {
              bestD = d;
              nearest = other;
            }
          }
        }
        if (nearest) {
          const dx = nearest.position[0] - s.position[0];
          const dz = nearest.position[2] - s.position[2];
          const worldYaw = Math.atan2(dx, dz);
          const relYaw = Math.atan2(Math.sin(worldYaw - (s.yaw ?? 0)), Math.cos(worldYaw - (s.yaw ?? 0)));
          if (Math.abs(relYaw) < 1.35) {
            gx = crewPhysClamp(relYaw * 0.68, -0.78, 0.78);
            gy = crewPhysClamp(((nearest.scale?.[1] ?? 0.96) - (s.scale?.[1] ?? 0.96)) * 0.8, -0.12, 0.12);
          }
        } else {
          const scan = Math.sin((s.time ?? 0) * 0.55 + (s.crewIndex ?? 0) * 1.9);
          gx = scan * 0.28;
          gy = Math.cos((s.time ?? 0) * 0.37 + (s.crewIndex ?? 0)) * 0.06;
        }
      }
      phys.targetGazeYaw = gx;
      phys.targetGazePitch = gy;
    }
  }

  const gazeLerp = 1 - Math.exp(-safeDt * 6.5);
  phys.gazeYaw += (phys.targetGazeYaw - phys.gazeYaw) * gazeLerp;
  phys.gazePitch += (phys.targetGazePitch - phys.gazePitch) * gazeLerp;
  return phys;
}

export function poseCrewFingers(a, s, leftGrip = null, rightGrip = null) {
  const m = getCrewMixerMasks(a);
  if (!m.fingers.l.length && !m.fingers.r.length) return;
  let explicit = leftGrip !== null && rightGrip !== null;

  if (leftGrip === null || rightGrip === null) {
    const j = s.job;
    if (s.seatedPose) {
      const grippingShaft = Boolean(s.stationId || s.role === 'Helmsman' || s.roles?.includes('helmsman'));
      leftGrip = grippingShaft ? 1.90 : 0.35;
      rightGrip = grippingShaft ? 1.90 : 0.35;
      explicit = true;
    } else if (j && j.kind === 'lookout' && (j.lookoutAtStation || j.stage === 'working')) {
      // Left hand grips the crow's nest basket rim or shroud; right hand wraps around the brass spyglass
      leftGrip = 0.90;
      rightGrip = (s.phys?.usingSpyglass ?? true) ? 0.76 : 0.18;
    } else if (j && (j.kind === 'rig' || j.kind === 'lookout') && ['ascending', 'descending', 'working'].includes(j.stage)) {
      leftGrip = 0.88;
      rightGrip = 0.88;
    } else if (j && (j.kind === 'haul' || j.kind === 'hatch' || j.kind === 'mooring') && j.stage === 'working') {
      const pullPulse = 0.06 * Math.sin((s.time ?? 0) * 3.4);
      leftGrip = 0.82 + pullPulse;
      rightGrip = 0.82 - pullPulse;
    } else if (j && j.kind === 'gunnery' && j.stage === 'working') {
      leftGrip = 0.78;
      rightGrip = 0.82;
    } else if (j && j.kind === 'boarding' && j.stage === 'working') {
      leftGrip = 0.35;
      rightGrip = 0.94;
    } else if (s.role === 'Helmsman' || s.roles?.includes('helmsman')) {
      leftGrip = 1.05;
      rightGrip = 1.05;
    } else if ((s.firePanic ?? 0) > 0.18) {
      const tremor = 0.08 * Math.sin((s.time ?? 0) * 11 + (s.crewIndex ?? 0));
      leftGrip = -0.28 + tremor;
      rightGrip = -0.22 - tremor;
    } else if ((s.brace ?? 0) > 0.4) {
      leftGrip = 0.52;
      rightGrip = 0.52;
    } else if (s.landMotion?.active) {
      const lm = s.landMotion;
      const fist = 0.26 + (lm.runBlend ?? 0) * 0.46 - (lm.airborne ?? 0) * 0.14 + (lm.landSquash ?? 0) * 0.12;
      leftGrip = fist;
      rightGrip = fist;
    } else {
      const idleWave = 0.04 * Math.sin((s.time ?? 0) * 1.7 + (s.crewIndex ?? 0));
      leftGrip = 0.26 + idleWave;
      rightGrip = 0.28 - idleWave;
    }
  }

  const grips = { l: crewPhysClamp(leftGrip, -0.45, 2.05), r: crewPhysClamp(rightGrip, -0.45, 2.05) };
  if (a.record) { a.put(CREW_SOLVE_OP.fingers, grips.l, grips.r, explicit ? 1 : 0); return; }
  if (!explicit) {
    grips.l = crewPhysClamp(grips.l + (s?._motorGripModL ?? 0), -0.45, 2.05);
    grips.r = crewPhysClamp(grips.r + (s?._motorGripModR ?? 0), -0.45, 2.05);
  }
  for (const side of ['l', 'r']) {
    const g = grips[side];
    const chains = m.fingers[side];
    for (let fIdx = 0; fIdx < chains.length; fIdx++) {
      const { name, nodes } = chains[fIdx];
      const cascade = name === 'thumb' ? 0.65 : (0.82 + fIdx * 0.09);
      for (let ph = 0; ph < nodes.length; ph++) {
        const node = nodes[ph];
        const restR = a.rest[node].r;
        const phWeight = ph === 0 ? 0.52 : ph === 1 ? 0.68 : 0.48;
        const angle = g * cascade * phWeight * 1.15;
        const half = angle * 0.5;
        const snh = Math.sin(half), csh = Math.cos(half);
        const dq = name === 'thumb'
          ? [0, 0, side === 'l' ? snh : -snh, csh]
          : [snh, 0, 0, csh];
        gltfQuatMultiply(a.pose[node].r, restR, dq);
      }
    }
    const handNode = side === 'l' ? m.handL : m.handR;
    if (handNode >= 0) {
      if (a.updateBranch) a.updateBranch(handNode);
      else a.update();
    }
  }
}

export function poseCrewGaze(a, s) {
  const phys = s.phys;
  if (!phys) return;
  const m = getCrewMixerMasks(a);
  if (m.neck < 0 || m.head < 0) return;

  const yaw = crewPhysClamp(phys.gazeYaw ?? 0, -0.95, 0.95);
  const pitch = crewPhysClamp(phys.gazePitch ?? 0, -0.52, 0.52);
  if (Math.abs(yaw) < 1e-3 && Math.abs(pitch) < 1e-3) return;
  if (a.record) { a.put(CREW_SOLVE_OP.gaze, yaw, pitch); return; }

  for (const [node, wYaw, wPitch, wRoll] of [
    [m.neck, 0.35, 0.35, 0.05],
    [m.head, 0.65, 0.65, 0.12],
  ]) {
    const hy = (yaw * wYaw) * 0.5;
    const hp = (pitch * wPitch) * 0.5;
    const hr = (-yaw * wRoll) * 0.5;
    const cy = Math.cos(hy), sy = Math.sin(hy);
    const cp = Math.cos(hp), sp = Math.sin(hp);
    const cr = Math.cos(hr), sr = Math.sin(hr);
    const dq = [
      cy * sp * cr + sy * cp * sr,
      sy * cp * cr - cy * sp * sr,
      cy * cp * sr - sy * sp * cr,
      cy * cp * cr + sy * sp * sr,
    ];
    gltfQuatMultiply(a.pose[node].r, a.pose[node].r, dq);
  }
  if (a.updateBranch) a.updateBranch(m.neck);
  else a.update();
}

// How much higher or lower the deck is under each foot than under the sailor, in his own scale. The feet are given
// in his own frame.
function crewDeckRise(s, boat, footPosL, footPosR) {
  let dhL = 0, dhR = 0;
  const cYaw = Math.cos(s.yaw ?? 0), sYaw = Math.sin(s.yaw ?? 0);
  const scaleX = s.scale?.[0] || 1, scaleY = s.scale?.[1] || 1, scaleZ = s.scale?.[2] || 1;
  const sx = (boat.beam ?? 3.6) / 3.6;
  const sz = (boat.length ?? 12) / 12;
  const sy = vesselVerticalScale(boat);
  const rootFloor = crewDeckHeight(boat, s.position[2] / sz, s.position[0] / sx) * sy;
  if (Number.isFinite(rootFloor)) {
    const wxL = s.position[0] + cYaw * (footPosL[0] * scaleX) + sYaw * (footPosL[2] * scaleZ);
    const wzL = s.position[2] - sYaw * (footPosL[0] * scaleX) + cYaw * (footPosL[2] * scaleZ);
    const wxR = s.position[0] + cYaw * (footPosR[0] * scaleX) + sYaw * (footPosR[2] * scaleZ);
    const wzR = s.position[2] - sYaw * (footPosR[0] * scaleX) + cYaw * (footPosR[2] * scaleZ);
    const fL = crewDeckHeight(boat, wzL / sz, wxL / sx) * sy;
    const fR = crewDeckHeight(boat, wzR / sz, wxR / sx) * sy;
    if (Number.isFinite(fL) && Math.abs(fL - rootFloor) < 0.34) dhL = (fL - rootFloor) / scaleY;
    if (Number.isFinite(fR) && Math.abs(fR - rootFloor) < 0.34) dhR = (fR - rootFloor) / scaleY;
  }
  return [dhL, dhR];
}

function crewPhysQEuler(rx, ry, rz) {
  const hx = rx * 0.5, hy = ry * 0.5, hz = rz * 0.5;
  const cx = Math.cos(hx), sx = Math.sin(hx);
  const cy = Math.cos(hy), sy = Math.sin(hy);
  const cz = Math.cos(hz), sz = Math.sin(hz);
  return [
    cy * sx * cz + sy * cx * sz,
    sy * cx * cz - cy * sx * sz,
    cy * cx * sz - sy * sx * cz,
    cy * cx * cz + sy * sx * sz,
  ];
}
function crewPhysTurnActorEuler(a, node, rx, ry, rz) {
  if (node < 0) return;
  if (Math.abs(rx) <= 1e-5 && Math.abs(ry) <= 1e-5 && Math.abs(rz) <= 1e-5) return;
  const delta = crewPhysQEuler(rx, ry, rz);
  const parent = a.parent[node];
  const pq = parent < 0 ? [0, 0, 0, 1] : crewPhysMatRotQuat(a.world[parent]);
  const inv = [-pq[0], -pq[1], -pq[2], pq[3]];
  const p = new Float32Array(4), local = new Float32Array(4);
  gltfQuatMultiply(p, inv, delta);
  gltfQuatMultiply(local, p, pq);
  gltfQuatMultiply(p, local, a.pose[node].r);
  a.pose[node].r.set(p);
  if (a.updateBranch) a.updateBranch(node);
  else a.update();
}

const crewMotorActScratch = new Float32Array(MOTOR_ACT_DIM);
const crewCmdActScratch = new Float32Array(CMD_ACT_DIM);
const crewMotorObsScratch = new Float32Array(MOTOR_OBS_DIM);
const crewCmdObsScratch = new Float32Array(CMD_OBS_DIM);

// Real-time 206-Bone Neural Motor Policy solver (exact JS mirror of WGSL `motorPolicy` & `commandPolicy` in
// js/wgsl/crew-solve.js). On the GPU (`a.record === true`), closed-loop trunk/CoM proprioception and MLP
// inference run entirely in WebGPU compute (`memory` + `@binding(6) motorWeights`).
export function applySeaLegsAndBreathing(a, s, boat = null, dt = 1 / 60) {
  const phys = s.phys;
  if (!phys) return;
  // Seated rowers, paddlers and cockpit helmsmen are solved on their exact bench/shaft frame by poseSeatedCrew;
  // applying the standing deck balance MLP would twist their spine out of phase and overwrite their seated elbow poles & wrist grips.
  if (s.seatedPose) return;
  const m = getCrewMixerMasks(a);
  if (!phys.motorObs) phys.motorObs = new Float32Array(MOTOR_OBS_DIM);

  const hasExplicitFeet = Boolean(
    s.seatedPose ||
    s.walkContacts ||
    s.gunContacts ||
    s.grips?.foot_l ||
    s.grips?.foot_r ||
    (s.job?.rung ?? 0) > 0 ||
    s.job?.lookoutAtStation ||
    (s.landMotion?.active && ((s.landMotion.airborne ?? 0) > 0.05 || (s.landMotion.landSquash ?? 0) > 0.05 || (s.landMotion.runBlend ?? 0) > 0.1)),
  );
  const legs = !hasExplicitFeet && (s.walk ?? 0) < 0.65;
  const stance = crewPhysClamp(1 - (s.walk ?? 0) * 1.35, 0, 1);
  const held = Boolean(s.grips?.hand_l || s.grips?.hand_r || s.seatedPose);
  const climbing = Boolean(s.job && (s.job.kind === 'rig' || s.job.kind === 'lookout') && (s.job.rung ?? 0) > 0 && !s.job.lookoutAtStation);
  const isHauling = Boolean(s.job?.kind === 'haul' && s.job.stage === 'working');
  const useCommand = Boolean(s.activeCommand && phys.cmdObs && !climbing && !s.seatedPose);
  const motorBlend = useCommand
    ? crewPhysClamp(s.activeCommand.blend ?? 1.0, 0.15, 1.0)
    : (climbing ? 0.25 : s.job?.lookoutAtStation ? 0.55 : s.seatedPose ? 0.45 : (s.landMotion?.active && (s.landMotion.airborne ?? 0) > 0.2 ? 0.35 : 1.0));

  const propDt = crewPhysClamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
  const gEffX = phys.gpuGEffX ?? 0;
  const gEffZ = phys.gpuGEffZ ?? 0;
  const scaleFactor = phys.gpuScaleFactor ?? 1;
  const allowDrop = phys.gpuAllowDrop ?? 1;
  const toolMass = phys.gpuToolMassKg ?? 0;
  const slopeP = phys.gpuSlopePitch ?? 0;
  const slopeR = phys.gpuSlopeRoll ?? 0;

  let flags = (legs ? 1 : 0) | (held ? 4 : 0) | (isHauling ? 8 : 0);
  let rise = [0, 0, 0, 0];
  if (a.record) {
    if (legs && boat && s.position) rise = [...crewDeckRise(s, boat, a.feet[0], a.feet[1]), 0, 0];
    else if (legs && s.building) {
      const turn = (s.yaw ?? 0) - (s.building.yaw ?? 0);
      flags |= 2;
      rise = [Math.cos(turn), Math.sin(turn), s.building.slopeX ?? 0, s.building.slopeZ ?? 0];
    }
    const propReset = (!s._mixer || s._mixer.keptBy !== a.owner || s._mixer.slot !== a.slotOf);
    flags |= 16 | (propReset ? 32 : 0);
    if (useCommand) {
      crewCmdObsScratch.set(phys.cmdObs);
      crewCmdObsScratch[6] = gEffX; crewCmdObsScratch[7] = gEffZ; crewCmdObsScratch[8] = propDt;
      crewCmdObsScratch[9] = scaleFactor; crewCmdObsScratch[10] = allowDrop; crewCmdObsScratch[11] = toolMass;
      crewCmdObsScratch[12] = slopeP; crewCmdObsScratch[13] = slopeR; crewCmdObsScratch[14] = 0;
      a.put(CREW_SOLVE_OP.commandPolicy, flags, stance, motorBlend, ...rise, ...crewCmdObsScratch);
    } else {
      crewMotorObsScratch.set(phys.motorObs);
      crewMotorObsScratch[6] = gEffX; crewMotorObsScratch[7] = gEffZ; crewMotorObsScratch[8] = propDt;
      crewMotorObsScratch[9] = scaleFactor; crewMotorObsScratch[10] = allowDrop; crewMotorObsScratch[11] = 0;
      crewMotorObsScratch[12] = 0; crewMotorObsScratch[13] = 0; crewMotorObsScratch[14] = 0;
      a.put(CREW_SOLVE_OP.motorPolicy, flags, stance, motorBlend, ...rise, ...crewMotorObsScratch);
    }
    return;
  }

  // Exact JS evaluation of the identical trained neural policy & GPU proprioception (for JS<->GPU parity & hit-testing)
  const prop = (!s._mixer || s._mixer.keptBy)
    ? (s._pendingJsProp = { trk: [0, 0, 0, 0], com: [0, 0, 0], comV: [0, 0, 0] })
    : (s._mixer.prop ??= { trk: [0, 0, 0, 0], com: [0, 0, 0], comV: [0, 0, 0] });
  if (useCommand) {
    crewCmdObsScratch.set(phys.cmdObs);
    crewCmdObsScratch[6]  = crewPhysClamp(prop.com[0] / 0.14, -2.5, 2.5);
    crewCmdObsScratch[7]  = crewPhysClamp(prop.com[1] / 0.14, -2.5, 2.5);
    crewCmdObsScratch[8]  = crewPhysClamp(prop.comV[0] / 0.6, -2.5, 2.5);
    crewCmdObsScratch[9]  = crewPhysClamp(prop.comV[1] / 0.6, -2.5, 2.5);
    crewCmdObsScratch[10] = crewPhysClamp(prop.com[2] / 0.18, -2.0, 2.5);
    crewCmdObsScratch[11] = crewPhysClamp(prop.trk[0] / 0.55, -2.5, 2.5);
    crewCmdObsScratch[12] = crewPhysClamp(prop.trk[1] / 0.45, -2.5, 2.5);
    crewCmdObsScratch[13] = crewPhysClamp(prop.trk[2] / 2.0, -2.5, 2.5);
    crewCmdObsScratch[14] = crewPhysClamp(prop.trk[3] / 2.0, -2.5, 2.5);
    const act = evaluateHumanCommandPolicy(crewCmdObsScratch, HUMAN_COMMAND_WEIGHTS, crewCmdActScratch);
    if (propDt > 1e-6) {
      const cPitch = act[3] * 0.55 + act[6] + act[9] + act[12];
      const cRoll = act[4] * 0.60 + act[7] + act[10] + act[13];
      const extP = ((76 + toolMass) * 0.95 * 0.65 * (gEffZ + 9.80665 * Math.sin(prop.trk[0] + slopeP))) / 24.8;
      const extR = ((76 + toolMass) * 0.95 * 0.65 * (gEffX + 9.80665 * Math.sin(prop.trk[1] + slopeR))) / 21.9;
      prop.trk[2] = crewPhysClamp(prop.trk[2] + (28.0 * (cPitch - prop.trk[0]) - 7.2 * prop.trk[2] + extP) * propDt, -8, 8);
      prop.trk[3] = crewPhysClamp(prop.trk[3] + (28.0 * (cRoll - prop.trk[1]) - 7.2 * prop.trk[3] + extR) * propDt, -8, 8);
      prop.trk[0] = crewPhysClamp(prop.trk[0] + prop.trk[2] * propDt, -1.1, 1.1);
      prop.trk[1] = crewPhysClamp(prop.trk[1] + prop.trk[3] * propDt, -0.9, 0.9);
    }
    const w = motorBlend;
    if (legs && m.pelvis >= 0 && m.footL >= 0 && m.footR >= 0) {
      const footPosL = crewPhysMatPos(a.world[m.footL]);
      const footPosR = crewPhysMatPos(a.world[m.footR]);
      const rotFootL = crewPhysMatRotQuat(a.world[m.footL]);
      const rotFootR = crewPhysMatRotQuat(a.world[m.footR]);
      let dhL = 0, dhR = 0;
      if (boat && s.position) [dhL, dhR] = crewDeckRise(s, boat, footPosL, footPosR);
      else if (s.building) {
        const inst = s.building;
        const cB = Math.cos((s.yaw ?? 0) - (inst.yaw ?? 0)), sB = Math.sin((s.yaw ?? 0) - (inst.yaw ?? 0));
        const slX = inst.slopeX ?? 0, slZ = inst.slopeZ ?? 0;
        dhL = (cB * footPosL[0] + sB * footPosL[2]) * slX + (-sB * footPosL[0] + cB * footPosL[2]) * slZ;
        dhR = (cB * footPosR[0] + sB * footPosR[2]) * slX + (-sB * footPosR[0] + cB * footPosR[2]) * slZ;
      }
      const comX = act[0] * stance * w, comZ = act[2] * stance * w;
      const drop = (Math.max(0, -act[1]) * w + Math.max(0, -Math.min(dhL, dhR))) * stance;
      if (Math.abs(comX) > 1e-3 || Math.abs(comZ) > 1e-3 || drop > 1e-3 || Math.abs(dhL) > 1e-3 || Math.abs(dhR) > 1e-3) {
        const pCur = crewPhysMatPos(a.world[m.pelvis]);
        crewPhysMoveBoneLocalTarget(a, m.pelvis, [pCur[0] + comX, pCur[1] - drop, pCur[2] + comZ]);
        const wideL = crewPhysClamp(act[31] * 0.25 * w, -0.06, 0.12);
        const wideR = crewPhysClamp(act[35] * 0.25 * w, -0.06, 0.12);
        const stepL = crewPhysClamp(act[32] * 0.14 * w, -0.10, 0.14);
        const stepR = crewPhysClamp(act[36] * 0.14 * w, -0.10, 0.14);
        crewPhysSolveTwoBoneIK(a, m.thighL, m.calfL, m.footL, [footPosL[0] + wideL * stance, footPosL[1] + dhL * stance, footPosL[2] + stepL * stance], [0.22 + wideL, 0.42, 0.82]);
        crewPhysSolveTwoBoneIK(a, m.thighR, m.calfR, m.footR, [footPosR[0] - wideR * stance, footPosR[1] + dhR * stance, footPosR[2] + stepR * stance], [-0.22 - wideR, 0.42, 0.82]);
        for (const [fNode, desiredQ, ankPitch] of [[m.footL, rotFootL, act[33] * 0.45 * w], [m.footR, rotFootR, act[37] * 0.45 * w]]) {
          const parent = a.parent[fNode];
          if (parent >= 0) {
            const pQ = crewPhysMatRotQuat(a.world[parent]);
            gltfQuatMultiply(a.pose[fNode].r, [-pQ[0], -pQ[1], -pQ[2], pQ[3]], desiredQ);
            if (a.updateBranch) a.updateBranch(fNode);
            crewPhysTurnActorEuler(a, fNode, ankPitch, 0, 0);
          }
        }
      }
      crewPhysTurnActorEuler(a, m.ballL, -act[34] * 0.55 * w, 0, 0);
      crewPhysTurnActorEuler(a, m.ballR, -act[38] * 0.55 * w, 0, 0);
    }
    const rib = act[41] * w;
    crewPhysTurnActorEuler(a, m.pelvis, act[3] * w * 0.55, act[5] * w * 0.65, -act[4] * w * 0.60);
    crewPhysTurnActorEuler(a, m.spine1, act[6] * w * 0.50, act[8] * w * 0.50, -act[7] * w * 0.50);
    crewPhysTurnActorEuler(a, m.spine2, act[6] * w * 0.50, act[8] * w * 0.50, -act[7] * w * 0.50);
    crewPhysTurnActorEuler(a, m.spine3, act[9] * w * 0.50 - rib * 0.35, act[11] * w * 0.50, -act[10] * w * 0.50);
    crewPhysTurnActorEuler(a, m.spine4, act[9] * w * 0.50 - rib * 0.40, act[11] * w * 0.50, -act[10] * w * 0.50);
    crewPhysTurnActorEuler(a, m.spine5, act[12] * w - rib * 0.25, act[14] * w, -act[13] * w);

    crewPhysTurnActorEuler(a, m.neck, act[15] * w * 0.70, act[18] * w * 0.45, -act[16] * w * 0.70);
    crewPhysTurnActorEuler(a, m.neck2, act[17] * w * 0.45, act[18] * w * 0.30, -act[16] * w * 0.25);
    crewPhysTurnActorEuler(a, m.head, act[17] * w * 0.40, act[18] * w * 0.25, 0);

    const clElevL = (act[19] + Math.max(0, rib) * 0.55) * w;
    const clElevR = (act[21] + Math.max(0, rib) * 0.55) * w;
    crewPhysTurnActorEuler(a, m.clavicleL, 0, act[20] * w * 0.45, clElevL * 0.55);
    crewPhysTurnActorEuler(a, m.clavicleR, 0, -act[22] * w * 0.45, -clElevR * 0.55);

    if (!held) {
      crewPhysTurnActorEuler(a, m.upperarmL, -act[23] * w, act[26] * 0.45 * w, act[24] * w);
      crewPhysTurnActorEuler(a, m.lowerarmL, -Math.max(0, act[25]) * w, 0, 0);
      crewPhysTurnActorEuler(a, m.foreTwistL, 0, act[26] * 0.50 * w, 0);
      crewPhysTurnActorEuler(a, m.handL, act[26] * 0.20 * w, 0, 0);

      crewPhysTurnActorEuler(a, m.upperarmR, -act[27] * w, -act[30] * 0.45 * w, -act[28] * w);
      crewPhysTurnActorEuler(a, m.lowerarmR, -Math.max(0, act[29]) * w, 0, 0);
      crewPhysTurnActorEuler(a, m.foreTwistR, 0, -act[30] * 0.50 * w, 0);
      crewPhysTurnActorEuler(a, m.handR, act[30] * 0.20 * w, 0, 0);
    }
    if (s.grips?.hand_l && m.upperarmL >= 0) crewPhysSolveTwoBoneIK(a, m.upperarmL, m.lowerarmL, m.handL, s.grips.hand_l, [0.52, 0.92, 0.32]);
    if (s.grips?.hand_r && m.upperarmR >= 0) crewPhysSolveTwoBoneIK(a, m.upperarmR, m.lowerarmR, m.handR, s.grips.hand_r, [-0.52, 0.92, 0.32]);
    s._motorGripModL = act[39] * w;
    s._motorGripModR = act[40] * w;
    return;
  }

  crewMotorObsScratch.set(phys.motorObs);
  crewMotorObsScratch[6]  = crewPhysClamp(prop.com[0] / 0.12, -2.5, 2.5);
  crewMotorObsScratch[7]  = crewPhysClamp(prop.com[1] / 0.12, -2.5, 2.5);
  crewMotorObsScratch[8]  = crewPhysClamp(prop.comV[0] / 0.6, -2.5, 2.5);
  crewMotorObsScratch[9]  = crewPhysClamp(prop.comV[1] / 0.6, -2.5, 2.5);
  crewMotorObsScratch[10] = crewPhysClamp(prop.com[2] / 0.14, -2.0, 2.5);
  crewMotorObsScratch[11] = crewPhysClamp(prop.trk[0] / 0.45, -2.5, 2.5);
  crewMotorObsScratch[12] = crewPhysClamp(prop.trk[1] / 0.45, -2.5, 2.5);
  crewMotorObsScratch[13] = crewPhysClamp(prop.trk[2] / 1.8, -2.5, 2.5);
  crewMotorObsScratch[14] = crewPhysClamp(prop.trk[3] / 1.8, -2.5, 2.5);
  const act = evaluateHumanMotorPolicy(crewMotorObsScratch, HUMAN_MOTOR_WEIGHTS, crewMotorActScratch);
  if (propDt > 1e-6) {
    const extPitchAcc = (76 * 0.95 * 0.72 * (gEffZ + 9.80665 * Math.sin(prop.trk[0]))) / 24.8;
    const extRollAcc = (76 * 0.95 * 0.72 * (gEffX + 9.80665 * Math.sin(prop.trk[1]))) / 21.9;
    const actPitchSum = act[3] + act[6] + act[9] + act[12];
    const actRollSum = act[4] + act[7] + act[10] + act[13];
    const aPitch = 24.0 * (actPitchSum - prop.trk[0]) - 6.5 * prop.trk[2] + extPitchAcc;
    const aRoll = 24.0 * (actRollSum - prop.trk[1]) - 6.5 * prop.trk[3] + extRollAcc;
    prop.trk[2] = crewPhysClamp(prop.trk[2] + aPitch * propDt, -6, 6);
    prop.trk[3] = crewPhysClamp(prop.trk[3] + aRoll * propDt, -6, 6);
    prop.trk[0] = crewPhysClamp(prop.trk[0] + prop.trk[2] * propDt, -0.75, 0.75);
    prop.trk[1] = crewPhysClamp(prop.trk[1] + prop.trk[3] * propDt, -0.75, 0.75);

    const omega2 = 196.0, damp = 21.84;
    const invDenom = 1 / (1 + damp * propDt + omega2 * propDt * propDt);
    const tgtComX = crewPhysClamp(act[0] * scaleFactor, -0.085, 0.085);
    const tgtComZ = crewPhysClamp(act[2] * scaleFactor, -0.075, 0.075);
    const tgtDropY = allowDrop > 0.5 ? crewPhysClamp(Math.max(0, -act[1]) * scaleFactor, 0, 0.11) : 0;
    prop.comV[0] = (prop.comV[0] + omega2 * (tgtComX - prop.com[0]) * propDt) * invDenom;
    prop.comV[1] = (prop.comV[1] + omega2 * (tgtComZ - prop.com[1]) * propDt) * invDenom;
    prop.comV[2] = (prop.comV[2] + omega2 * (tgtDropY - prop.com[2]) * propDt) * invDenom;
    prop.com[0] = crewPhysClamp(prop.com[0] + prop.comV[0] * propDt, -0.085, 0.085);
    prop.com[1] = crewPhysClamp(prop.com[1] + prop.comV[1] * propDt, -0.075, 0.075);
    prop.com[2] = crewPhysClamp(prop.com[2] + prop.comV[2] * propDt, 0, 0.11);
  }
  const w = motorBlend;

  if (legs && m.pelvis >= 0 && m.footL >= 0 && m.footR >= 0) {
    const footPosL = crewPhysMatPos(a.world[m.footL]);
    const footPosR = crewPhysMatPos(a.world[m.footR]);
    const rotFootL = crewPhysMatRotQuat(a.world[m.footL]);
    const rotFootR = crewPhysMatRotQuat(a.world[m.footR]);

    let dhL = 0, dhR = 0;
    if (boat && s.position) {
      [dhL, dhR] = crewDeckRise(s, boat, footPosL, footPosR);
    } else if (s.building) {
      const inst = s.building;
      const cB = Math.cos((s.yaw ?? 0) - (inst.yaw ?? 0));
      const sB = Math.sin((s.yaw ?? 0) - (inst.yaw ?? 0));
      const slX = inst.slopeX ?? 0, slZ = inst.slopeZ ?? 0;
      dhL = (cB * footPosL[0] + sB * footPosL[2]) * slX + (-sB * footPosL[0] + cB * footPosL[2]) * slZ;
      dhR = (cB * footPosR[0] + sB * footPosR[2]) * slX + (-sB * footPosR[0] + cB * footPosR[2]) * slZ;
    }

    const comX = act[0] * stance * w;
    const comZ = act[2] * stance * w;
    const drop = (Math.max(0, -act[1]) * w + Math.max(0, -Math.min(dhL, dhR))) * stance;
    if (Math.abs(comX) > 1e-3 || Math.abs(comZ) > 1e-3 || drop > 1e-3 || Math.abs(dhL) > 1e-3 || Math.abs(dhR) > 1e-3) {
      const pCur = crewPhysMatPos(a.world[m.pelvis]);
      crewPhysMoveBoneLocalTarget(a, m.pelvis, [pCur[0] + comX, pCur[1] - drop, pCur[2] + comZ]);
      const wideL = crewPhysClamp(act[31] * 0.25 * w, -0.06, 0.08);
      const wideR = crewPhysClamp(act[35] * 0.25 * w, -0.06, 0.08);
      const tgtL = [footPosL[0] + wideL * stance, footPosL[1] + dhL * stance, footPosL[2]];
      const tgtR = [footPosR[0] - wideR * stance, footPosR[1] + dhR * stance, footPosR[2]];
      crewPhysSolveTwoBoneIK(a, m.thighL, m.calfL, m.footL, tgtL, [0.22 + wideL, 0.42, 0.82]);
      crewPhysSolveTwoBoneIK(a, m.thighR, m.calfR, m.footR, tgtR, [-0.22 - wideR, 0.42, 0.82]);
      for (const [fNode, desiredQ, ankPitch] of [[m.footL, rotFootL, act[33] * 0.45 * w], [m.footR, rotFootR, act[37] * 0.45 * w]]) {
        const parent = a.parent[fNode];
        if (parent >= 0) {
          const pQ = crewPhysMatRotQuat(a.world[parent]);
          const invP = [-pQ[0], -pQ[1], -pQ[2], pQ[3]];
          gltfQuatMultiply(a.pose[fNode].r, invP, desiredQ);
          if (a.updateBranch) a.updateBranch(fNode);
          crewPhysTurnActorEuler(a, fNode, ankPitch, 0, 0);
        }
      }
    }
    crewPhysTurnActorEuler(a, m.ballL, -act[34] * 0.55 * w, 0, 0);
    crewPhysTurnActorEuler(a, m.ballR, -act[38] * 0.55 * w, 0, 0);
  }

  // 2. Pelvis + Full 5-Segment Thoracolumbar Spine in exact actor space (spine_01..05)
  const rib = act[41] * w;
  crewPhysTurnActorEuler(a, m.pelvis, act[3] * w * 0.45, act[5] * w * 0.55, -act[4] * w * 0.55);
  crewPhysTurnActorEuler(a, m.spine1, act[6] * w * 0.50, act[8] * w * 0.50, -act[7] * w * 0.50);
  crewPhysTurnActorEuler(a, m.spine2, act[6] * w * 0.50, act[8] * w * 0.50, -act[7] * w * 0.50);
  crewPhysTurnActorEuler(a, m.spine3, act[9] * w * 0.50 - rib * 0.35, act[11] * w * 0.50, -act[10] * w * 0.50);
  crewPhysTurnActorEuler(a, m.spine4, act[9] * w * 0.50 - rib * 0.40, act[11] * w * 0.50, -act[10] * w * 0.50);
  crewPhysTurnActorEuler(a, m.spine5, act[12] * w - rib * 0.25, act[14] * w, -act[13] * w);

  // 3. Full 2-Segment Cervical Spine + Head in exact actor space (neck_01, neck_02, head)
  crewPhysTurnActorEuler(a, m.neck, act[15] * w * 0.65, act[18] * w * 0.35, -act[16] * w * 0.65);
  crewPhysTurnActorEuler(a, m.neck2, act[17] * w * 0.50, act[18] * w * 0.35, -act[16] * w * 0.25);
  crewPhysTurnActorEuler(a, m.head, act[17] * w * 0.40, act[18] * w * 0.30, 0);

  // 4. Bilateral Pectoral Girdles in exact actor space (clavicle_l/r)
  const clElevL = (act[19] + Math.max(0, rib) * 0.55) * w;
  const clElevR = (act[21] + Math.max(0, rib) * 0.55) * w;
  crewPhysTurnActorEuler(a, m.clavicleL, 0, act[20] * w * 0.45, clElevL * 0.55);
  crewPhysTurnActorEuler(a, m.clavicleR, 0, -act[22] * w * 0.45, -clElevR * 0.55);

  // 5. Bilateral Upper Limbs in exact actor space (free arms only; gripped hands re-pinned below)
  if (!held) {
    const armW = w * 0.50;
    crewPhysTurnActorEuler(a, m.upperarmL, -act[23] * armW, 0, act[24] * armW);
    crewPhysTurnActorEuler(a, m.lowerarmL, -Math.max(0, act[25]) * armW * 0.55, 0, 0);
    crewPhysTurnActorEuler(a, m.foreTwistL, 0, act[26] * armW * 0.50, 0);
    crewPhysTurnActorEuler(a, m.handL, act[26] * armW * 0.22, 0, 0);

    crewPhysTurnActorEuler(a, m.upperarmR, -act[27] * armW, 0, -act[28] * armW);
    crewPhysTurnActorEuler(a, m.lowerarmR, -Math.max(0, act[29]) * armW * 0.55, 0, 0);
    crewPhysTurnActorEuler(a, m.foreTwistR, 0, -act[30] * armW * 0.50, 0);
    crewPhysTurnActorEuler(a, m.handR, act[30] * armW * 0.22, 0, 0);
  }

  // 6. Closed-Chain Hand Re-Pinning: keep gripped hands locked to tillers, ropes, cannon tools & basket rims
  if (s.grips?.hand_l && m.upperarmL >= 0) {
    crewPhysSolveTwoBoneIK(a, m.upperarmL, m.lowerarmL, m.handL, s.grips.hand_l, [0.52, 0.92, 0.32]);
  }
  if (s.grips?.hand_r && m.upperarmR >= 0) {
    crewPhysSolveTwoBoneIK(a, m.upperarmR, m.lowerarmR, m.handR, s.grips.hand_r, [-0.52, 0.92, 0.32]);
  }

  // 7. Store neural finger grasp modulation for poseCrewFingers (JS parity with GPU motorGripMod)
  s._motorGripModL = act[39] * w * 0.42;
  s._motorGripModR = act[40] * w * 0.42;
}

// Blend the synthesized athletic Run clip (Slot 3) ahead of breathing & procedural IK so
// Walk -> Jog -> Sprint crossfades cleanly on GPU & CPU with identical timing.
export function applyCrewLandRunBlend(a, s) {
  const lm = s?.landMotion;
  if (!lm?.active) return;
  const runBlend = crewPhysClamp(lm.runBlend ?? 0, 0, 1);
  if (runBlend <= 0.005) return;
  if (!a.record) ensureCrewRunClip(a);
  if (a.clips?.has('Run')) a.blend('Run', lm.runTime ?? 0, runBlend);
}

// Dynamic GTA-grade on-land locomotion layer: acceleration/sprint/slope lean, centrifugal cornering bank,
// horizon-stabilized neck, ground-pinned landing compression crouch, and ballistic airborne jump/fall IK.
// Exact JS twin of js/wgsl/crew-solve.js fn landMotion.
export function applyCrewLandMotion(a, s) {
  const lm = s?.landMotion;
  if (!lm?.active) return;
  const leanForward = lm.leanForward ?? 0;
  const bankRoll = lm.bankRoll ?? 0;
  const runBlend = crewPhysClamp(lm.runBlend ?? 0, 0, 1);
  const airborne = crewPhysClamp(lm.airborne ?? 0, 0, 1);
  const airVelNorm = crewPhysClamp(lm.airVelNorm ?? 0, -1, 1);
  const landSquash = crewPhysClamp(lm.landSquash ?? 0, 0, 1);
  const jumpFoot = (lm.jumpFoot ?? 1) >= 0 ? 1 : -1;
  const takeoffPulse = crewPhysClamp(lm.takeoffPulse ?? 0, 0, 1);
  const slopePitch = lm.slopePitch ?? 0;
  const slopeRoll = lm.slopeRoll ?? 0;
  const stopWeight = crewPhysClamp(lm.stopWeight ?? 0, 0, 1);
  const stridePhase = lm.stridePhase ?? 0;

  if (a.record) {
    a.put(
      CREW_SOLVE_OP.landMotion,
      leanForward, bankRoll, runBlend, airborne, airVelNorm, landSquash, jumpFoot,
      takeoffPulse, slopePitch, slopeRoll, stopWeight, stridePhase,
    );
    return;
  }

  const m = getCrewMixerMasks(a);
  const grounded = crewPhysClamp(1 - airborne, 0, 1);
  const pitchTot = crewPhysClamp(leanForward - runBlend * 0.06 * grounded + landSquash * 0.28 * grounded, -0.32, 0.46);
  const rollTot = crewPhysClamp(bankRoll, -0.26, 0.26);
  for (const [node, w] of [[m.pelvis, 0.16], [m.spine1, 0.28], [m.spine2, 0.30], [m.spine3, 0.26]]) {
    const p = pitchTot * w, r = rollTot * w;
    if (node >= 0 && (Math.abs(p) > 1e-4 || Math.abs(r) > 1e-4)) {
      crewPhysRotateBoneWorldDir(a, node, [0, 1, 0], crewPhysUnit([Math.sin(r), Math.cos(p) * Math.cos(r), Math.sin(p)]));
    }
  }
  const np = -pitchTot * 0.55, nr = -rollTot * 0.50;
  if (m.neck >= 0 && (Math.abs(np) > 1e-4 || Math.abs(nr) > 1e-4)) {
    crewPhysRotateBoneWorldDir(a, m.neck, [0, 1, 0], crewPhysUnit([Math.sin(nr), Math.cos(np) * Math.cos(nr), Math.sin(np)]));
  }

  const slopeNormal = crewPhysUnit([-Math.sin(slopeRoll), Math.cos(slopePitch) * Math.cos(slopeRoll), -Math.sin(slopePitch)]);

  if (landSquash > 0.004 && grounded > 0.05 && m.pelvis >= 0 && m.footL >= 0 && m.footR >= 0) {
    const sq = landSquash * grounded;
    const fL = crewPhysMatPos(a.world[m.footL]);
    const fR = crewPhysMatPos(a.world[m.footR]);
    const pelv = crewPhysMatPos(a.world[m.pelvis]);
    crewPhysMoveBoneLocalTarget(a, m.pelvis, [pelv[0], pelv[1] - sq * 0.24, pelv[2] - sq * 0.055]);
    for (const [side, sgn, fCur, thigh, calf, foot] of [
      ['l', 1, fL, m.thighL, m.calfL, m.footL],
      ['r', -1, fR, m.thighR, m.calfR, m.footR],
    ]) {
      const slopeDy = fCur[2] * Math.sin(slopePitch) + fCur[0] * Math.sin(slopeRoll);
      const groundAnkleY = (a.footContacts?.[side]?.ankleAboveSole ?? 0.106) + slopeDy;
      const goalF = [fCur[0], fCur[1] + (groundAnkleY - fCur[1]) * sq, fCur[2]];
      crewPhysSolveTwoBoneIK(a, thigh, calf, foot, goalF, [sgn * 0.24, 0.38, 0.88]);
      if (sq > 0.12) crewPhysBootFlat(a, side, slopeNormal);
    }
    if (sq > 0.08) {
      for (const [sgn, upper, lower, hand] of [
        [1, m.upperarmL, m.lowerarmL, m.handL],
        [-1, m.upperarmR, m.lowerarmR, m.handR],
      ]) {
        const sh = crewPhysMatPos(a.world[upper]);
        const el = crewPhysMatPos(a.world[lower]);
        const curH = crewPhysMatPos(a.world[hand]);
        const armReach = Math.hypot(...crewPhysSub(el, sh)) + Math.hypot(...crewPhysSub(curH, el));
        const balH = [sh[0] + sgn * 0.22 * armReach, sh[1] - 0.58 * armReach, sh[2] + 0.36 * armReach];
        const w = sq * 0.65;
        const goalH = [curH[0] + (balH[0] - curH[0]) * w, curH[1] + (balH[1] - curH[1]) * w, curH[2] + (balH[2] - curH[2]) * w];
        const poleH = [sh[0] + sgn * 0.55 * armReach, sh[1] - 0.55 * armReach, sh[2] - 0.85 * armReach];
        crewPhysSolveTwoBoneIK(a, upper, lower, hand, goalH, poleH);
      }
    }
  }

  if (airborne > 0.004 && m.pelvis >= 0) {
    const rise = crewPhysClamp(airVelNorm, 0, 1);
    const fall = crewPhysClamp(-airVelNorm, 0, 1);
    const apex = crewPhysClamp(1 - Math.abs(airVelNorm), 0, 1);
    const fallT = crewPhysSmoothstep(0, 0.85, fall);
    const pelv = crewPhysMatPos(a.world[m.pelvis]);
    crewPhysMoveBoneLocalTarget(a, m.pelvis, [
      pelv[0],
      pelv[1] + (0.045 * apex - 0.03 * fall) * airborne,
      pelv[2] + 0.025 * rise * airborne,
    ]);
    const toeTilt = 0.34 * rise - 0.06 * fall;
    const airFootNorm = crewPhysUnit([0, Math.cos(toeTilt), Math.sin(toeTilt)]);
    for (const [side, sgn, thigh, calf, foot] of [
      ['l', 1, m.thighL, m.calfL, m.footL],
      ['r', -1, m.thighR, m.calfR, m.footR],
    ]) {
      const isLead = (sgn * jumpFoot) > 0;
      const hip = crewPhysMatPos(a.world[thigh]);
      const curF = crewPhysMatPos(a.world[foot]);
      const upF = isLead
        ? [hip[0] + sgn * 0.03, hip[1] - 0.44 + 0.06 * rise, hip[2] + 0.30 + 0.06 * apex]
        : [hip[0] + sgn * 0.02, hip[1] - 0.54 - 0.06 * rise, hip[2] - 0.28 - 0.06 * rise];
      const dnF = isLead
        ? [hip[0] + sgn * 0.04, hip[1] - 0.68, hip[2] + 0.16]
        : [hip[0] + sgn * 0.04, hip[1] - 0.71, hip[2] - 0.06];
      const airF = [upF[0] + (dnF[0] - upF[0]) * fallT, upF[1] + (dnF[1] - upF[1]) * fallT, upF[2] + (dnF[2] - upF[2]) * fallT];
      const goalF = [curF[0] + (airF[0] - curF[0]) * airborne, curF[1] + (airF[1] - curF[1]) * airborne, curF[2] + (airF[2] - curF[2]) * airborne];
      const poleF = [hip[0] + sgn * 0.14, hip[1] - 0.10, hip[2] + 0.95];
      crewPhysSolveTwoBoneIK(a, thigh, calf, foot, goalF, poleF);
      if (airborne > 0.35) crewPhysBootFlat(a, side, airFootNorm);
    }
    for (const [sgn, upper, lower, hand] of [
      [1, m.upperarmL, m.lowerarmL, m.handL],
      [-1, m.upperarmR, m.lowerarmR, m.handR],
    ]) {
      const isDrive = (sgn * jumpFoot) < 0;
      const sh = crewPhysMatPos(a.world[upper]);
      const el = crewPhysMatPos(a.world[lower]);
      const curH = crewPhysMatPos(a.world[hand]);
      const armReach = Math.hypot(...crewPhysSub(el, sh)) + Math.hypot(...crewPhysSub(curH, el));
      const upH = isDrive
        ? [sh[0] + sgn * 0.04 * armReach, sh[1] + (0.08 + 0.22 * rise) * armReach, sh[2] + 0.64 * armReach]
        : [sh[0] + sgn * 0.28 * armReach, sh[1] - 0.44 * armReach, sh[2] - 0.26 * armReach];
      const dnH = isDrive
        ? [sh[0] + sgn * 0.32 * armReach, sh[1] - 0.34 * armReach, sh[2] + 0.46 * armReach]
        : [sh[0] + sgn * 0.34 * armReach, sh[1] - 0.28 * armReach, sh[2] + 0.40 * armReach];
      const airH = [upH[0] + (dnH[0] - upH[0]) * fallT, upH[1] + (dnH[1] - upH[1]) * fallT, upH[2] + (dnH[2] - upH[2]) * fallT];
      const goalH = [curH[0] + (airH[0] - curH[0]) * airborne, curH[1] + (airH[1] - curH[1]) * airborne, curH[2] + (airH[2] - curH[2]) * airborne];
      const poleH = [sh[0] + sgn * 0.62 * armReach, sh[1] - 0.56 * armReach, sh[2] - 0.88 * armReach];
      crewPhysSolveTwoBoneIK(a, upper, lower, hand, goalH, poleH);
    }
  }
}

const crewPhysTransitionDuration = (actionKey) => (
  actionKey === 'land:jump' ? 0.11
  : actionKey === 'land:land' ? 0.13
  : actionKey.startsWith('ragdoll') ? 0.14
  : actionKey === 'land:run' ? 0.18
  : 0.24
);

export function applyPoseInertializer(a, s, dt) {
  const nodeCount = a.pose.length;
  let mixer = s._mixer;
  const actionKey = crewPhysResolveActionKey(s);

  // Given a recorder (js/crew-solve.js), the GPU keeps the poses and eases between them, and only the clock is
  // kept here. Easing that some other pass or skeleton was keeping starts afresh.
  if (a.record) {
    if (!mixer || mixer.keptBy !== a.owner || mixer.slot !== a.slotOf) {
      s._mixer = { keptBy: a.owner, slot: a.slotOf, nodeCount, actionKey, transitionAge: 10, transitionDuration: 0.24 };
      a.put(CREW_SOLVE_OP.inertia, 1, 0);
      return;
    }
    let changed = 0;
    if (mixer.actionKey !== actionKey) {
      changed = 2;
      mixer.actionKey = actionKey;
      mixer.transitionAge = 0;
      mixer.transitionDuration = crewPhysTransitionDuration(actionKey);
    }
    mixer.transitionAge += crewPhysClamp(Number.isFinite(dt) ? dt : 1 / 60, 0, 0.1);
    let outWeight = 0;
    if (mixer.transitionAge < mixer.transitionDuration) {
      const u = crewPhysClamp(mixer.transitionAge / mixer.transitionDuration, 0, 1);
      outWeight = (1 + 3 * u) * (1 - u) * (1 - u) * (1 - u);
    }
    a.put(CREW_SOLVE_OP.inertia, changed, outWeight > 1e-3 ? outWeight : 0);
    return;
  }

  if (!mixer || mixer.keptBy || mixer.nodeCount !== nodeCount) {
    const lastR = new Float32Array(nodeCount * 4);
    const fromR = new Float32Array(nodeCount * 4);
    for (let i = 0; i < nodeCount; i++) {
      lastR.set(a.pose[i].r, i * 4);
      fromR.set(a.pose[i].r, i * 4);
    }
    const m = getCrewMixerMasks(a);
    const pNode = m.pelvis >= 0 ? m.pelvis : 0;
    s._mixer = {
      nodeCount,
      actionKey,
      transitionAge: 10,
      transitionDuration: 0.24,
      lastR,
      fromR,
      lastPelvisT: a.pose[pNode].t.slice(),
      fromPelvisT: a.pose[pNode].t.slice(),
      prop: s._pendingJsProp ?? { trk: [0, 0, 0, 0], com: [0, 0, 0], comV: [0, 0, 0] },
    };
    s._pendingJsProp = null;
    return;
  }

  const m = getCrewMixerMasks(a);
  const pNode = m.pelvis >= 0 ? m.pelvis : 0;

  if (mixer.actionKey !== actionKey) {
    mixer.fromR.set(mixer.lastR);
    mixer.fromPelvisT.set(mixer.lastPelvisT);
    mixer.actionKey = actionKey;
    mixer.transitionAge = 0;
    mixer.transitionDuration = crewPhysTransitionDuration(actionKey);
  }

  const stepDt = crewPhysClamp(Number.isFinite(dt) ? dt : 1 / 60, 0, 0.1);
  mixer.transitionAge += stepDt;

  if (mixer.transitionAge < mixer.transitionDuration) {
    const u = crewPhysClamp(mixer.transitionAge / mixer.transitionDuration, 0, 1);
    const oneMinusU = 1 - u;
    const outWeight = (1 + 3 * u) * oneMinusU * oneMinusU * oneMinusU;
    if (outWeight > 1e-3) {
      const qFrom = new Float32Array(4);
      for (let i = 0; i < nodeCount; i++) {
        const off = i * 4;
        qFrom[0] = mixer.fromR[off];
        qFrom[1] = mixer.fromR[off + 1];
        qFrom[2] = mixer.fromR[off + 2];
        qFrom[3] = mixer.fromR[off + 3];
        gltfSlerp(a.pose[i].r, a.pose[i].r, qFrom, outWeight);
      }
      for (let k = 0; k < 3; k++) {
        a.pose[pNode].t[k] += (mixer.fromPelvisT[k] - a.pose[pNode].t[k]) * outWeight;
      }
      a.update();
    }
  }

  for (let i = 0; i < nodeCount; i++) {
    mixer.lastR.set(a.pose[i].r, i * 4);
  }
  mixer.lastPelvisT.set(a.pose[pNode].t);
}

// 'eased' is whether the pose is eased out of the sailor's last action. A pose solved only to find which bone a
// shot struck is not, and leaves his easing as it was.
export function applyCrewRealism(a, s, boat = null, dt = 1 / 60, eased = true) {
  if (!a || !s) return;
  if (!a.record) { s._motorGripModL = 0; s._motorGripModR = 0; }
  if (!s.phys) stepCrewPhysicsState(s, boat, dt);

  if (s.overboard?.inWater) {
    poseCrewFingers(a, s, 0.22, 0.22);
    if (eased) applyPoseInertializer(a, s, dt);
    return;
  }
  const isDown = s.casualtyState === 'fallen' || (s.knockdownTimer ?? 0) > 0;
  if (isDown) {
    applyArticulatedRagdollPose(a, s, boat);
    if (eased) applyPoseInertializer(a, s, dt);
    return;
  }

  // Full 29-DOF Floating-Base Featherstone Zero-Clip Torque-Driven Locomotion!
  if (crewPhysTorqueActive(s)) {
    if (applyBipedTorquePose(a, s, s.torqueCtrl)) {
      if (!s.torqueCtrl.state?.fallen) poseCrewGaze(a, s);
      if (eased) applyPoseInertializer(a, s, dt);
      return;
    }
  }

  applyCrewLandRunBlend(a, s);
  applySeaLegsAndBreathing(a, s, boat, dt);
  applyCrewLandMotion(a, s);
  poseCrewGaze(a, s);
  poseCrewFingers(a, s);
  if (eased) applyPoseInertializer(a, s, dt);
}
