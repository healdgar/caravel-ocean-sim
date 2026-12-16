// Layered Animation Mixer, Pose-Space Spring Inertializer, Inverted-Pendulum "Sea Legs",
// 30-Joint Anatomical Finger Articulation, Autonomous Gaze Tracking, and 11-Body XPBD
// Articulated Ragdoll / Active-Ragdoll Physics for crew & villager rigs on the crew skeleton (js/crew-skeleton.js).

import { gltfQuatMultiply, gltfSlerp } from './gltf.js';
import { vesselVerticalScale, modelDeckWidth } from './hull.js';
import { crewDeckHeight } from './crew-work.js';
import { crewNavigationObstacles } from './crew-navigation.js';
import { crewTrafficCameraAnchor } from './crew-traffic.js';
import { CREW_SOLVE_OP } from './wgsl/crew-solve.js';
import { CREW_JOINT_NAMES } from './crew-skeleton.js';
import {
  computeShipInertialAcceleration,
  hullVecToActorLocal,
  computeAcousticBlastImpulse,
} from './world-physics-core.js';
import {
  MOTOR_OBS_DIM,
  MOTOR_ACT_DIM,
  packMotorObservations,
  evaluateHumanMotorPolicy,
} from './human-motor-policy.js';
import { HUMAN_MOTOR_WEIGHTS } from './models/human-motor-weights.js';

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

function crewPhysResolveActionKey(s) {
  if (s.overboard?.inWater) return s.overboard.alive ? 'overboard:swim' : 'overboard:float';
  if (s.casualtyState === 'fallen') return 'ragdoll:fallen';
  if ((s.knockdownTimer ?? 0) > 0) return 'ragdoll:knockdown';
  if (s.seatedPose) return 'seated:rowing';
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

// 11-Particle XPBD Articulated Ragdoll & Active-Ragdoll Stumble Solver
// 0: pelvis, 1: chest, 2: head, 3: elbowL, 4: handL, 5: elbowR, 6: handR,
// 7: kneeL, 8: footL, 9: kneeR, 10: footR
const CREW_PHYS_RAGDOLL_CONSTRAINTS = [
  [0, 1, 0.44], // pelvis - chest
  [1, 2, 0.28], // chest - head
  [1, 3, 0.27], // chest - elbowL
  [3, 4, 0.25], // elbowL - handL
  [1, 5, 0.27], // chest - elbowR
  [5, 6, 0.25], // elbowR - handR
  [0, 7, 0.41], // pelvis - kneeL
  [7, 8, 0.40], // kneeL - footL
  [0, 9, 0.41], // pelvis - kneeR
  [9, 10, 0.40], // kneeR - footR
  [0, 2, 0.68], // pelvis - head spine arc
  [7, 9, 0.24], // kneeL - kneeR separation
  [3, 5, 0.34], // elbowL - elbowR shoulder width
];

const CREW_PHYS_RAGDOLL_RADII = [0.13, 0.15, 0.11, 0.06, 0.05, 0.06, 0.05, 0.07, 0.06, 0.07, 0.06];
// A fallen body sleeps once it is this old and no part of it has moved this fast for this long. It wakes when it
// is struck, thrown or moved, or when her deck has tilted this far, in radians, from how it lay.
const RAGDOLL_SLEEP_AGE_S = 3, RAGDOLL_QUIET_S = 0.5, RAGDOLL_REST_SPEED_MPS = 0.12, RAGDOLL_WAKE_TILT = 0.14;

export function initArticulatedRagdoll(s, boat) {
  const px = s.position?.[0] ?? 0;
  const py = s.position?.[1] ?? 0;
  const pz = s.position?.[2] ?? 0;
  const yaw = s.collapseYaw ?? s.yaw ?? 0;
  const c = Math.cos(yaw), sn = Math.sin(yaw);
  const fallSign = s.fallDir ?? (((s.crewIndex ?? 0) % 2 === 0) ? 1 : -1);
  const localToShip = (lx, ly, lz) => [
    px + c * lx + sn * lz,
    py + ly,
    pz - sn * lx + c * lz,
  ];
  const initialLocal = [
    [0.0, 0.88, 0.0],
    [0.0, 1.32, 0.02],
    [0.0, 1.60, 0.04],
    [0.24, 1.18, 0.08],
    [0.32, 0.96, 0.20],
    [-0.24, 1.18, 0.08],
    [-0.32, 0.96, 0.20],
    [0.11, 0.48, 0.04],
    [0.12, 0.08, 0.0],
    [-0.11, 0.48, -0.02],
    [-0.12, 0.08, -0.02],
  ];
  // Aboard, a throw is in her design units along her own axes, as these points are. Ashore it is along the
  // building's axes, and these points are in the world.
  const inst = boat ? null : s.building;
  const instCos = Math.cos(inst?.yaw ?? 0), instSin = Math.sin(inst?.yaw ?? 0);
  const throwX = s.knockbackVx ?? 0, throwZ = s.knockbackVz ?? 0;
  const vxBase = boat ? throwX * ((boat.beam ?? 3.6) / 3.6) : throwX * instCos + throwZ * instSin;
  const vzBase = boat ? throwZ * ((boat.length ?? 12) / 12) : -throwX * instSin + throwZ * instCos;
  const tumbleZ = fallSign * 2.4;
  const tumbleX = (((s.crewIndex ?? 0) % 3) - 1) * 0.95;

  const pos = new Float32Array(11 * 3);
  const prev = new Float32Array(11 * 3);
  const dt0 = 1 / 60;
  for (let i = 0; i < 11; i++) {
    const [lx, ly, lz] = initialLocal[i];
    const p = localToShip(lx, ly, lz);
    pos[i * 3 + 0] = p[0];
    pos[i * 3 + 1] = p[1];
    pos[i * 3 + 2] = p[2];
    const heightFactor = crewPhysClamp(ly / 1.5, 0.15, 1.25);
    const vx = vxBase + (c * tumbleX + sn * tumbleZ) * heightFactor;
    const vy = (i <= 2 ? 0.65 : 0.25) * Math.min(1.5, Math.hypot(vxBase, vzBase) * 0.35);
    const vz = vzBase + (-sn * tumbleX + c * tumbleZ) * heightFactor;
    prev[i * 3 + 0] = p[0] - vx * dt0;
    prev[i * 3 + 1] = p[1] - vy * dt0;
    prev[i * 3 + 2] = p[2] - vz * dt0;
  }
  s.ragdoll = {
    active: true,
    age: 0,
    // Asleep: it has lain still, and is neither stepped nor posed again until something moves it.
    settled: false,
    quiet: 0,
    restRoll: 0,
    restPitch: 0,
    anchorX: px,
    anchorY: py,
    anchorZ: pz,
    pos,
    prev,
  };
  return s.ragdoll;
}

export function stepArticulatedRagdoll(s, boat, dt) {
  const isDown = s.casualtyState === 'fallen' || (s.knockdownTimer ?? 0) > 0;
  if (!isDown) {
    if (s.ragdoll) s.ragdoll.active = false;
    return null;
  }
  const rag = (s.ragdoll && s.ragdoll.active) ? s.ragdoll : initArticulatedRagdoll(s, boat);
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
    for (let i = 0; i < 11; i++) {
      rag.pos[i * 3 + 0] += dRootX;
      rag.pos[i * 3 + 1] += dRootY;
      rag.pos[i * 3 + 2] += dRootZ;
      rag.prev[i * 3 + 0] += dRootX;
      rag.prev[i * 3 + 1] += dRootY;
      rag.prev[i * 3 + 2] += dRootZ;
    }
    rag.anchorX = px;
    rag.anchorY = py;
    rag.anchorZ = pz;
  }

  const stepDt = crewPhysClamp(dt, 0, 0.05);
  if (stepDt <= 1e-5) {
    if (rag.age === 0) {
      stepArticulatedRagdoll(s, boat, 0.032);
      stepArticulatedRagdoll(s, boat, 0.032);
      stepArticulatedRagdoll(s, boat, 0.032);
    }
    return rag;
  }

  rag.age += stepDt;
  const substeps = 3;
  const h = stepDt / substeps;
  const h2 = h * h;

  const roll = boat?.roll ?? 0;
  const pitch = boat?.pitch ?? 0;
  const rollRate = boat?.rollVelocity ?? 0;
  const pitchRate = boat?.pitchVelocity ?? 0;
  // Positive roll lifts starboard (+x) and positive pitch lifts the bow (-z), so bodies slide the other way.
  const gx = -Math.sin(roll) * 9.81 - crewPhysClamp(rollRate * 0.8, -2.5, 2.5);
  const gy = -Math.cos(roll) * Math.cos(pitch) * 9.81;
  const gz = Math.sin(pitch) * 9.81 - crewPhysClamp(pitchRate * 0.8, -2.5, 2.5);

  const sx = (boat?.beam ?? 3.6) / 3.6;
  const sz = (boat?.length ?? 12) / 12;
  const sy = boat ? vesselVerticalScale(boat) : 1;
  const baseFloorY = (s.navigationY ?? (boat ? crewDeckHeight(boat, s.z ?? (pz / sz), s.x ?? (px / sx)) : (s.ly ?? py))) * (boat ? sy : 1);
  const obstacles = boat ? crewNavigationObstacles(boat) : null;
  const inst = s.building ?? null;
  const instCosY = inst ? Math.cos(inst.yaw ?? 0) : 1;
  const instSinY = inst ? Math.sin(inst.yaw ?? 0) : 0;
  const instHW = inst ? (inst.width ?? 10) * 0.5 : 0;
  const instHL = inst ? (inst.length ?? 12) * 0.5 : 0;

  const recoverWeight = (s.casualtyState !== 'fallen' && (s.knockdownTimer ?? 0) > 0 && s.knockdownTimer < 0.55)
    ? crewPhysClamp(1 - s.knockdownTimer / 0.55, 0, 1)
    : 0;
  const yaw = s.yaw ?? 0;
  const cy = Math.cos(yaw), sny = Math.sin(yaw);

  for (let sub = 0; sub < substeps; sub++) {
    const damp = recoverWeight > 0 ? 0.90 : 0.965;
    for (let i = 0; i < 11; i++) {
      const idx = i * 3;
      const x = rag.pos[idx], y = rag.pos[idx + 1], z = rag.pos[idx + 2];
      const vx = (x - rag.prev[idx]) * damp;
      const vy = (y - rag.prev[idx + 1]) * damp;
      const vz = (z - rag.prev[idx + 2]) * damp;
      rag.prev[idx] = x;
      rag.prev[idx + 1] = y;
      rag.prev[idx + 2] = z;
      rag.pos[idx] = x + vx + gx * h2;
      rag.pos[idx + 1] = y + vy + gy * h2;
      rag.pos[idx + 2] = z + vz + gz * h2;
    }

    if (recoverWeight > 0) {
      const pull = recoverWeight * 0.22;
      const targetPelvis = [px, baseFloorY + 0.45 + 0.42 * recoverWeight, pz];
      const targetChest = [px + sny * 0.12 * (1 - recoverWeight), baseFloorY + 0.82 + 0.48 * recoverWeight, pz + cy * 0.12 * (1 - recoverWeight)];
      const targetHead = [targetChest[0], targetChest[1] + 0.27, targetChest[2]];
      for (const [nodeIdx, tgt] of [[0, targetPelvis], [1, targetChest], [2, targetHead]]) {
        const b = nodeIdx * 3;
        rag.pos[b] += (tgt[0] - rag.pos[b]) * pull;
        rag.pos[b + 1] += (tgt[1] - rag.pos[b + 1]) * pull;
        rag.pos[b + 2] += (tgt[2] - rag.pos[b + 2]) * pull;
      }
    }

    for (let iter = 0; iter < 2; iter++) {
      for (let cIdx = 0; cIdx < CREW_PHYS_RAGDOLL_CONSTRAINTS.length; cIdx++) {
        const [iA, iB, restLen] = CREW_PHYS_RAGDOLL_CONSTRAINTS[cIdx];
        const a3 = iA * 3, b3 = iB * 3;
        const dx = rag.pos[b3] - rag.pos[a3];
        const dy = rag.pos[b3 + 1] - rag.pos[a3 + 1];
        const dz = rag.pos[b3 + 2] - rag.pos[a3 + 2];
        const dist = Math.hypot(dx, dy, dz) || 1e-6;
        const stiffness = cIdx < 10 ? 0.5 : 0.22;
        if (cIdx === 10 && dist >= 0.56 && dist <= 0.72) continue;
        if (cIdx === 11 && dist >= 0.16 && dist <= 0.38) continue;
        if (cIdx === 12 && dist >= 0.28 && dist <= 0.44) continue;
        const diff = (dist - restLen) / dist * stiffness;
        rag.pos[a3] += dx * diff;
        rag.pos[a3 + 1] += dy * diff;
        rag.pos[a3 + 2] += dz * diff;
        rag.pos[b3] -= dx * diff;
        rag.pos[b3 + 1] -= dy * diff;
        rag.pos[b3 + 2] -= dz * diff;
      }
      const dxP = rag.pos[0] - px;
      const dzP = rag.pos[2] - pz;
      const distP = Math.hypot(dxP, dzP);
      if (distP > 0.42) {
        const pullP = (distP - 0.42) / distP * 0.65;
        rag.pos[0] -= dxP * pullP;
        rag.pos[2] -= dzP * pullP;
      }
    }

    for (let i = 0; i < 11; i++) {
      const idx = i * 3;
      const r = CREW_PHYS_RAGDOLL_RADII[i];
      let floorY = baseFloorY;

      // Over the side there is no deck or rail to meet, only the sea at baseFloorY.
      if (boat && !s.overboard) {
        const xDesign = rag.pos[idx] / sx;
        const zDesign = rag.pos[idx + 2] / sz;
        const sampledDeckY = crewDeckHeight(boat, zDesign, xDesign) * sy;
        // If sampledDeckY is much higher than the particle's previous height, it hit a step riser wall (e.g. quarterdeck bulkhead)
        if (sampledDeckY > rag.prev[idx + 1] + 0.32 && sampledDeckY > baseFloorY + 0.25) {
          rag.pos[idx + 2] = rag.prev[idx + 2];
          floorY = baseFloorY;
        } else if (Number.isFinite(sampledDeckY)) {
          floorY = sampledDeckY;
        }
        const halfHullW = Math.max(0.38, modelDeckWidth(boat, zDesign) * sx - 0.14 - r);
        if (Math.abs(rag.pos[idx]) > halfHullW) {
          rag.pos[idx] = Math.sign(rag.pos[idx]) * halfHullW;
          rag.pos[idx + 2] -= (rag.pos[idx + 2] - rag.prev[idx + 2]) * 0.35;
        }
        // Collide against all 3D ship surface obstacles (cannons, hatches, masts, capstans, bitts, waist boats)
        if (obstacles) {
          const pxI = rag.pos[idx], pyI = rag.pos[idx + 1], pzI = rag.pos[idx + 2];
          for (let oIdx = 0; oIdx < obstacles.length; oIdx++) {
            const o = obstacles[oIdx];
            const minX = o.min[0] - r, maxX = o.max[0] + r;
            const minY = o.min[1] - r, maxY = o.max[1] + r;
            const minZ = o.min[2] - r, maxZ = o.max[2] + r;
            if (pxI > minX && pxI < maxX && pyI > minY && pyI < maxY && pzI > minZ && pzI < maxZ) {
              if (rag.prev[idx + 1] >= o.max[1] - 0.08 && pyI < maxY) {
                floorY = Math.max(floorY, o.max[1]);
              } else {
                const penL = pxI - minX, penR = maxX - pxI;
                const penF = pzI - minZ, penB = maxZ - pzI;
                const minHoriz = Math.min(penL, penR, penF, penB);
                if (minHoriz === penL) rag.pos[idx] = minX;
                else if (minHoriz === penR) rag.pos[idx] = maxX;
                else if (minHoriz === penF) rag.pos[idx + 2] = minZ;
                else rag.pos[idx + 2] = maxZ;
              }
            }
          }
        }
      } else if (inst) {
        // Building / fort / dock surface & parapet collision in local building coordinates
        const relX = rag.pos[idx] - (inst.x ?? 0);
        const relZ = rag.pos[idx + 2] - (inst.z ?? 0);
        let lx = relX * instCosY - relZ * instSinY;
        let lz = relX * instSinY + relZ * instCosY;
        floorY = (s.baseLy ?? inst.y ?? baseFloorY) + lx * (inst.slopeX ?? 0) + lz * (inst.slopeZ ?? 0);
        const maxLX = instHW + 1.8 - r;
        const maxLZ = instHL + 2.4 - r;
        const rootOnRoof = Math.abs(s.lx ?? 0) <= instHW + 1.2 && Math.abs(s.lz ?? 0) <= instHL + 1.2;
        if (rootOnRoof && (Math.abs(lx) > maxLX || Math.abs(lz) > maxLZ)) {
          lx = crewPhysClamp(lx, -maxLX, maxLX);
          lz = crewPhysClamp(lz, -maxLZ, maxLZ);
          rag.pos[idx] = (inst.x ?? 0) + lx * instCosY + lz * instSinY;
          rag.pos[idx + 2] = (inst.z ?? 0) - lx * instSinY + lz * instCosY;
        }
      }

      const minY = floorY + r;
      if (rag.pos[idx + 1] < minY) {
        const pen = minY - rag.pos[idx + 1];
        rag.pos[idx + 1] = minY;
        const fric = crewPhysClamp(0.28 + pen * 1.5, 0.28, 0.75);
        rag.pos[idx] -= (rag.pos[idx] - rag.prev[idx]) * fric;
        rag.pos[idx + 2] -= (rag.pos[idx + 2] - rag.prev[idx + 2]) * fric;
      }
    }
  }
  // A dead body that has stopped moving goes to sleep. One getting up never does.
  let fastest = 0;
  for (let i = 0; i < 33; i++) {
    const moved = Math.abs(rag.pos[i] - rag.prev[i]);
    if (moved > fastest) fastest = moved;
  }
  rag.quiet = fastest < RAGDOLL_REST_SPEED_MPS * h ? rag.quiet + stepDt : 0;
  if (s.casualtyState === 'fallen' && rag.age >= RAGDOLL_SLEEP_AGE_S && rag.quiet >= RAGDOLL_QUIET_S) {
    rag.settled = true;
    rag.restRoll = roll;
    rag.restPitch = pitch;
  }
  return rag;
}

export function applyArticulatedRagdollPose(a, s, boat) {
  const rag = s.ragdoll?.active ? s.ragdoll : stepArticulatedRagdoll(s, boat, 0.032);
  if (!rag) return false;
  const m = getCrewMixerMasks(a);
  if (m.pelvis < 0) return false;
  // Given a recorder (js/crew-solve.js), the eleven points go to the GPU, which lays the body along them.
  if (a.record) {
    const points = [];
    for (let i = 0; i < 11; i++) points.push(...crewPhysActorLocalPoint([rag.pos[i * 3], rag.pos[i * 3 + 1], rag.pos[i * 3 + 2]], s));
    a.put(CREW_SOLVE_OP.ragdoll, ...points);
    return true;
  }

  for (const node of [m.pelvis, m.spine1, m.spine2, m.spine3, m.neck, m.head]) {
    if (node < 0) continue;
    a.pose[node].t.set(a.rest[node].t);
    a.pose[node].r.set(a.rest[node].r);
    a.pose[node].s.set(a.rest[node].s);
  }
  a.update();

  const pPelvis = crewPhysActorLocalPoint([rag.pos[0], rag.pos[1], rag.pos[2]], s);
  const pChest = crewPhysActorLocalPoint([rag.pos[3], rag.pos[4], rag.pos[5]], s);
  const pHead = crewPhysActorLocalPoint([rag.pos[6], rag.pos[7], rag.pos[8]], s);
  const pElbowL = crewPhysActorLocalPoint([rag.pos[9], rag.pos[10], rag.pos[11]], s);
  const pHandL = crewPhysActorLocalPoint([rag.pos[12], rag.pos[13], rag.pos[14]], s);
  const pElbowR = crewPhysActorLocalPoint([rag.pos[15], rag.pos[16], rag.pos[17]], s);
  const pHandR = crewPhysActorLocalPoint([rag.pos[18], rag.pos[19], rag.pos[20]], s);
  const pKneeL = crewPhysActorLocalPoint([rag.pos[21], rag.pos[22], rag.pos[23]], s);
  const pFootL = crewPhysActorLocalPoint([rag.pos[24], rag.pos[25], rag.pos[26]], s);
  const pKneeR = crewPhysActorLocalPoint([rag.pos[27], rag.pos[28], rag.pos[29]], s);
  const pFootR = crewPhysActorLocalPoint([rag.pos[30], rag.pos[31], rag.pos[32]], s);

  crewPhysMoveBoneLocalTarget(a, m.pelvis, pPelvis);
  const curPelvis = crewPhysMatPos(a.world[m.pelvis]);
  const curChest = m.spine3 >= 0 ? crewPhysMatPos(a.world[m.spine3]) : [curPelvis[0], curPelvis[1] + 0.4, curPelvis[2]];
  crewPhysRotateBoneWorldDir(a, m.pelvis, crewPhysSub(curChest, curPelvis), crewPhysSub(pChest, curPelvis));

  if (m.head >= 0 && m.neck >= 0) {
    const neckPos = crewPhysMatPos(a.world[m.neck]);
    const headPos = crewPhysMatPos(a.world[m.head]);
    crewPhysRotateBoneWorldDir(a, m.neck, crewPhysSub(headPos, neckPos), crewPhysSub(pHead, neckPos));
  }

  crewPhysSolveTwoBoneIK(a, m.upperarmL, m.lowerarmL, m.handL, pHandL, pElbowL);
  crewPhysSolveTwoBoneIK(a, m.upperarmR, m.lowerarmR, m.handR, pHandR, pElbowR);
  crewPhysSolveTwoBoneIK(a, m.thighL, m.calfL, m.footL, pFootL, pKneeL);
  crewPhysSolveTwoBoneIK(a, m.thighR, m.calfR, m.footR, pFootR, pKneeR);

  poseCrewFingers(a, s, 0.35, 0.35);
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
    stepArticulatedRagdoll(s, boat, safeDt);
    return phys;
  }
  if (s.ragdoll?.active) s.ragdoll.active = false;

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

  // Acoustic cannon-blast shockwave impulse (ported from pixel-chemist acousticsV2.ts)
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
          phys.comVelX = crewPhysClamp(phys.comVelX + impA[0] / 76, -1.2, 1.2);
          phys.comVelZ = crewPhysClamp(phys.comVelZ + impA[2] / 76, -1.2, 1.2);
          phys.spineVelX = crewPhysClamp(phys.spineVelX + impA[0] * 0.035, -3.5, 3.5);
          phys.spineVelZ = crewPhysClamp(phys.spineVelZ + impA[2] * 0.035, -3.5, 3.5);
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

  // Exact closed-loop physical integration of CoM & trunk proprioception matching human-skeleton-physics.js:
  // Pack current proprioceptive state, query the trained neural policy, and step the compliant trunk/CoM
  // against felt gravity gEffActor so GPU crew-solve.js receives the exact physical closed-loop observation!
  phys.motorTrunkPitch ??= 0;
  phys.motorTrunkRoll ??= 0;
  phys.motorTrunkPitchVel ??= 0;
  phys.motorTrunkRollVel ??= 0;

  const packObsNow = () => packMotorObservations({
    gLocalX: uBalActor[0],
    gLocalY: uBalActor[1],
    gLocalZ: uBalActor[2],
    rollRateLoc: rateActor[0],
    pitchRateLoc: rateActor[2],
    heaveVelLoc: rateActor[1],
    comX: phys.comShiftX,
    comZ: phys.comShiftZ,
    comVelX: phys.comVelX,
    comVelZ: phys.comVelZ,
    comDropY: phys.comDropY,
    trunkPitch: phys.motorTrunkPitch,
    trunkRoll: phys.motorTrunkRoll,
    trunkPitchVel: phys.motorTrunkPitchVel,
    trunkRollVel: phys.motorTrunkRollVel,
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

  packObsNow();
  if (safeDt > 1e-6) {
    const act = evaluateHumanMotorPolicy(phys.motorObs, HUMAN_MOTOR_WEIGHTS, crewMotorActScratch);
    const gEffActor = hullVecToActorLocal(inertial.gEffHull, s.yaw ?? 0);
    // Same trunk gravitational overturning acceleration & spinal stiffness (kp=24, kd=6.5) used during training
    const extPitchAcc = (76 * 0.95 * 0.72 * (gEffActor[2] + 9.80665 * Math.sin(phys.motorTrunkPitch))) / 24.8;
    const extRollAcc = (76 * 0.95 * 0.72 * (gEffActor[0] + 9.80665 * Math.sin(phys.motorTrunkRoll))) / 21.9;
    const actPitchSum = act[3] + act[6] + act[9] + act[12];
    const actRollSum = act[4] + act[7] + act[10] + act[13];
    const kpT = 24.0, kdT = 6.5;
    const aPitch = kpT * (actPitchSum - phys.motorTrunkPitch) - kdT * phys.motorTrunkPitchVel + extPitchAcc;
    const aRoll = kpT * (actRollSum - phys.motorTrunkRoll) - kdT * phys.motorTrunkRollVel + extRollAcc;
    phys.motorTrunkPitchVel = crewPhysClamp(phys.motorTrunkPitchVel + aPitch * safeDt, -6, 6);
    phys.motorTrunkRollVel = crewPhysClamp(phys.motorTrunkRollVel + aRoll * safeDt, -6, 6);
    phys.motorTrunkPitch = crewPhysClamp(phys.motorTrunkPitch + phys.motorTrunkPitchVel * safeDt, -0.75, 0.75);
    phys.motorTrunkRoll = crewPhysClamp(phys.motorTrunkRoll + phys.motorTrunkRollVel * safeDt, -0.75, 0.75);

    // CoM closed-loop spring tracking neural policy CoM shift & knee crouch
    const omega = 14.0, omega2 = omega * omega, damp = 2 * 0.78 * omega;
    const invDenom = 1 / (1 + damp * safeDt + omega2 * safeDt * safeDt);
    const tgtComX = crewPhysClamp(act[0] * scaleFactor, -0.085, 0.085);
    const tgtComZ = crewPhysClamp(act[2] * scaleFactor, -0.075, 0.075);
    const tgtDropY = climbing || s.seatedPose ? 0 : crewPhysClamp(Math.max(0, -act[1]) * scaleFactor, 0, 0.11);
    phys.comVelX = (phys.comVelX + omega2 * (tgtComX - phys.comShiftX) * safeDt) * invDenom;
    phys.comVelZ = (phys.comVelZ + omega2 * (tgtComZ - phys.comShiftZ) * safeDt) * invDenom;
    phys.comVelY = (phys.comVelY + omega2 * (tgtDropY - phys.comDropY) * safeDt) * invDenom;
    phys.comShiftX = crewPhysClamp(phys.comShiftX + phys.comVelX * safeDt, -0.085, 0.085);
    phys.comShiftZ = crewPhysClamp(phys.comShiftZ + phys.comVelZ * safeDt, -0.075, 0.075);
    phys.comDropY = crewPhysClamp(phys.comDropY + phys.comVelY * safeDt, 0, 0.11);

    // Mirror active neural lean telemetry onto legacy diagnostic fields (spineLeanX / spineLeanZ)
    phys.spineLeanX = crewPhysClamp(actRollSum * scaleFactor, -0.48, 0.48);
    phys.spineLeanZ = crewPhysClamp(actPitchSum * scaleFactor, -0.48, 0.48);
    packObsNow();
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
  const explicit = leftGrip !== null && rightGrip !== null;

  if (leftGrip === null || rightGrip === null) {
    const j = s.job;
    if (s.seatedPose) {
      leftGrip = 0.84;
      rightGrip = 0.84;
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

  const grips = { l: crewPhysClamp(leftGrip, -0.45, 1.0), r: crewPhysClamp(rightGrip, -0.45, 1.0) };
  if (a.record) { a.put(CREW_SOLVE_OP.fingers, grips.l, grips.r, explicit ? 1 : 0); return; }
  if (!explicit) {
    grips.l = crewPhysClamp(grips.l + (s?._motorGripModL ?? 0), -0.45, 1.05);
    grips.r = crewPhysClamp(grips.r + (s?._motorGripModR ?? 0), -0.45, 1.05);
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
          ? [snh * 0.55, side === 'l' ? snh * 0.45 : -snh * 0.45, snh * 0.70, csh]
          : [snh * 0.12, 0, snh * 0.99, csh];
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

// Real-time 206-Bone Neural Motor Policy solver (exact JS mirror of WGSL `motorPolicy` in
// js/wgsl/crew-solve.js). Replaces legacy hardcoded sea-legs dampers with the policy trained directly
// on Waterworld's real Niña waves, curved deck, Verlet rigging ropes, crowd avoidance & cannon blasts.
export function applySeaLegsAndBreathing(a, s, boat = null) {
  const phys = s.phys;
  if (!phys) return;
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
  const motorBlend = climbing ? 0.25 : s.job?.lookoutAtStation ? 0.55 : s.seatedPose ? 0.45 : (s.landMotion?.active && (s.landMotion.airborne ?? 0) > 0.2 ? 0.35 : 1.0);

  let flags = (legs ? 1 : 0) | (held ? 4 : 0) | (isHauling ? 8 : 0);
  let rise = [0, 0, 0, 0];
  if (a.record) {
    if (legs && boat && s.position) rise = [...crewDeckRise(s, boat, a.feet[0], a.feet[1]), 0, 0];
    else if (legs && s.building) {
      const turn = (s.yaw ?? 0) - (s.building.yaw ?? 0);
      flags |= 2;
      rise = [Math.cos(turn), Math.sin(turn), s.building.slopeX ?? 0, s.building.slopeZ ?? 0];
    }
    a.put(CREW_SOLVE_OP.motorPolicy, flags, stance, motorBlend, ...rise, ...phys.motorObs);
    return;
  }

  // Exact JS evaluation of the identical trained neural motor policy (for JS<->GPU parity & hit-testing)
  const act = evaluateHumanMotorPolicy(phys.motorObs, HUMAN_MOTOR_WEIGHTS, crewMotorActScratch);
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
    };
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

  applyCrewLandRunBlend(a, s);
  applySeaLegsAndBreathing(a, s, boat);
  applyCrewLandMotion(a, s);
  poseCrewGaze(a, s);
  poseCrewFingers(a, s);
  if (eased) applyPoseInertializer(a, s, dt);
}
