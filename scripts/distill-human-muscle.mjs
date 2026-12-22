// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Distills any pose-teacher specialist policy into a direct 299-muscle excitation policy (C_MODE = 0:
// zero pose-teacher PD springs, zero artificial dampers, zero global stiffness knob) using 2-round DAgger
// + Apple-Accelerate NumPy Adam, ready for pure-muscle PPO fine-tuning with `train-human.mjs --muscle`.
//
// Usage:
//   node scripts/distill-human-muscle.mjs <stand|walk|run|...> --teacher=js/models/human-motor-<skill>-weights.js
//     --out-ckpt=<path.ckpt.json> [--out-weights=<path.js>] [--episodes=28] [--steps=300] [--epochs=140]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildHumanBody } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';
import { createMuscleTeacher, muscleTeacherStep } from '../js/human-muscle-teacher.js';
import {
  humanPolicySpec, packHumanObservation, evaluateHumanPolicy,
  humanJointTarget, humanStiffness, humanMuscleExcitation, humanMuscleInverse,
  HUMAN_TASK, HUMAN_TASK_NAMES,
} from '../js/human-policy.js';
import { humanGymLayout } from '../js/wgsl/human-gym.js';
import { buildHumanActionPoses } from '../js/human-action-poses.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (f, d) => { const h = args.find((a) => a.startsWith(f + '=')); return h ? h.split('=')[1] : d; };
const skill = args.find((a) => !a.startsWith('--')) || 'walk';
const ACTION_SKILLS = new Set(['brace', 'emote', 'carry', 'haul', 'tiller', 'sword']);
const isActionSkill = ACTION_SKILLS.has(skill);
const teacherPath = path.resolve(ROOT, opt('--teacher', isActionSkill ? (skill === 'carry' ? 'js/models/human-motor-walk-muscle-weights.js' : 'js/models/human-motor-stand-muscle-weights.js') : `js/models/human-motor-${skill}-weights.js`));
const outCkpt = path.resolve(ROOT, opt('--out-ckpt', `js/models/.human-motor-${skill}-muscle-init.ckpt.json`));
const outWeights = opt('--out-weights', null) ? path.resolve(ROOT, opt('--out-weights')) : null;
const nEpisodes = Number(opt('--episodes', 28));
const maxSteps = Number(opt('--steps', 260));
const epochs = Number(opt('--epochs', 160));
const daggerRounds = Number(opt('--rounds', 2));

const body = sim.calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8'))));
const teacher = createMuscleTeacher(body);
const poseSpec = humanPolicySpec(body, { directMuscle: false });
const muscleSpec = humanPolicySpec(body, { directMuscle: true });
const G = humanGymLayout(body, muscleSpec);
const L = body.layout;
const wMod = await import(`${pathToFileURL(teacherPath).href}?t=${Date.now()}`);
const W_TEACH = wMod.HUMAN_MOTOR_WEIGHTS;
const teacherIsMuscle = !!wMod.HUMAN_MOTOR_DIRECT_MUSCLE || W_TEACH.length === muscleSpec.WEIGHTS;
const actionPack = isActionSkill ? buildHumanActionPoses(body) : null;
// Arm/shoulder-only muscle groups (for hybrid action-skill distillation: pure-muscle legs/trunk + analytical arm pose teacher!)
const isArmGroup = new Uint8Array(L.NG);
for (let m = 0; m < L.NM; m++) {
  const src = body.json.muscles[body.lines[m].source];
  if (src.ligament) continue;
  const segNames = src.points.map((p) => body.json.segments[p.seg].name);
  const touchesArm = segNames.some((n) => /^(clavicle|upperarm|lowerarm|radius|hand|thumb|index|middle|ring|pinky)_/.test(n));
  const touchesLegPelv = segNames.some((n) => /^(pelvis|thigh|calf|foot|ball)_/.test(n));
  if (touchesArm && !touchesLegPelv) isArmGroup[body.lines[m].group] = 1;
}

let rngS = 20261221 >>> 0;
const rand = () => { rngS = (rngS + 0x6D2B79F5) >>> 0; let t = rngS; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

const J = (n) => body.jointIndex(n);
const jThighL = J('thigh_l.flex'), jThighR = J('thigh_r.flex'), jCalfL = J('calf_l.flex'), jCalfR = J('calf_r.flex');
const jArmL = J('upperarm_l.forward'), jArmR = J('upperarm_r.forward');

function initEpisode(st, epIdx) {
  const q = Float64Array.from(body.anatomicalPose);
  let pitch = (rand() - 0.5) * 0.06, roll = (rand() - 0.5) * 0.05, yaw = (rand() - 0.5) * 0.6;
  const cmd = { task: HUMAN_TASK.STAND, goalX: null, goalZ: null, speed: 0, pose: null };
  let pushAt = -1, pushF = [0, 0, 0], turnAt = -1, turnAng = 0;

  if (skill === 'stand') {
    cmd.task = HUMAN_TASK.STAND;
    // Mix quiet standing, perturbed standing, walking-speed braking starts, and 80-200N shoves!
    if (epIdx % 3 === 1) {
      pushAt = 50 + Math.floor(rand() * 80);
      const ang = rand() * Math.PI * 2, mag = 70 + rand() * 130;
      pushF = [Math.cos(ang) * mag, 0, Math.sin(ang) * mag];
    }
    sim.resetHumanState(st, { q, pitch, roll, yaw });
    if (epIdx % 3 === 2) {
      const vFwd = 0.35 + rand() * 0.90;
      st.v0[5] = vFwd; st.v0[3] = (rand() - 0.5) * 0.3;
    }
  } else if (skill === 'walk' || skill === 'run') {
    cmd.task = HUMAN_TASK.WALK;
    cmd.speed = skill === 'run' ? (1.8 + rand() * 2.6) : (0.60 + rand() * 0.95);
    const gAng = (rand() - 0.5) * 0.8;
    sim.resetHumanState(st, { q, pitch, roll, yaw });
    const fx = st.R_w[2], fz = st.R_w[8], fn = Math.hypot(fx, fz) || 1;
    const ux = fx / fn, uz = fz / fn;
    const dx = ux * Math.cos(gAng) - uz * Math.sin(gAng), dz = ux * Math.sin(gAng) + uz * Math.cos(gAng);
    cmd.goalX = st.pos[0] + dx * 30; cmd.goalZ = st.pos[2] + dz * 30;
    if (epIdx % 2 === 1) { turnAt = 90 + Math.floor(rand() * 70); turnAng = (rand() < 0.5 ? -1 : 1) * (0.4 + rand() * 0.9); }
    if (epIdx % 3 === 2) {
      pushAt = 70 + Math.floor(rand() * 100);
      const ang = rand() * Math.PI * 2, mag = 40 + rand() * 55;
      pushF = [Math.cos(ang) * mag, 0, Math.sin(ang) * mag];
    }
    if (skill === 'run' && epIdx % 2 === 0) {
      const sd = rand() < 0.5 ? 1 : -1;
      q[jThighL] += sd * 0.25; q[jThighR] -= sd * 0.25;
      q[jCalfL] += Math.max(0, sd) * 0.4; q[jCalfR] += Math.max(0, -sd) * 0.4;
      q[jArmL] -= sd * 0.25; q[jArmR] += sd * 0.25;
      sim.resetHumanState(st, { q, pitch: 0.08, roll, yaw });
      st.v0[5] = 0.65 * cmd.speed;
    }
  } else if (skill === 'crawl') {
    q.fill(0);
    const d = (rand() - 0.5) * 0.25;
    q[jThighL] = 1.31 - d; q[jThighR] = 1.31 + d;
    q[jCalfL] = 1.67 + (rand() - 0.5) * 0.1; q[jCalfR] = 1.67 + (rand() - 0.5) * 0.1;
    q[J('foot_l.dorsiflex')] = -0.6; q[J('foot_r.dorsiflex')] = -0.6;
    q[jArmL] = 1.20 + 0.5 * d; q[jArmR] = 1.20 - 0.5 * d;
    q[J('lowerarm_l.flex')] = 0.05; q[J('lowerarm_r.flex')] = 0.05;
    q[J('radius_l.pronate')] = -0.41; q[J('radius_r.pronate')] = -0.41;
    q[J('hand_l.flex')] = -1.5; q[J('hand_r.flex')] = -1.5;
    sim.resetHumanState(st, { q, pitch: 1.72 + (rand() - 0.5) * 0.08, roll, yaw });
    const fx = st.R_w[1], fz = st.R_w[7], fn = Math.hypot(fx, fz) || 1;
    const ux = fx / fn, uz = fz / fn, gAng = (rand() - 0.5) * 1.1;
    const dx = ux * Math.cos(gAng) - uz * Math.sin(gAng), dz = ux * Math.sin(gAng) + uz * Math.cos(gAng);
    cmd.task = HUMAN_TASK.CRAWL;
    cmd.speed = 0.25 + rand() * 0.30;
    cmd.goalX = st.pos[0] + dx * 6; cmd.goalZ = st.pos[2] + dz * 6;
    const qQuad = new Float64Array(L.NJ);
    for (const sd of ['l', 'r']) {
      qQuad[J(`thigh_${sd}.flex`)] = 1.31; qQuad[J(`calf_${sd}.flex`)] = 1.67; qQuad[J(`foot_${sd}.dorsiflex`)] = -0.6;
      qQuad[J(`upperarm_${sd}.forward`)] = 1.20; qQuad[J(`lowerarm_${sd}.flex`)] = 0.05;
      qQuad[J(`radius_${sd}.pronate`)] = -0.41; qQuad[J(`hand_${sd}.flex`)] = -1.5;
    }
    cmd.pose = { q: qQuad, up: [0, Math.cos(1.72), -Math.sin(1.72)], stepsLeft: 0 };
  } else if (skill === 'standup') {
    const both = (n, v) => { q[J(n.replace('*', 'l'))] = v; q[J(n.replace('*', 'r'))] = v; };
    const kind = epIdx % 5; // 0: prone, 1: back/supine, 2: sitting, 3: quad, 4: deep squat
    if (kind === 0) {
      q.fill(0); pitch = 1.54 + (rand() - 0.5) * 0.08;
      both('thigh_*.twist', 0.18); both('thigh_*.abduct', -0.05);
      both('calf_*.flex', 0.08 + rand() * 0.12); both('foot_*.dorsiflex', -0.40);
      both('upperarm_*.abduct', -0.75 + (rand() - 0.5) * 0.14); both('upperarm_*.forward', 0.45 + (rand() - 0.5) * 0.14); both('upperarm_*.twist', -0.15);
      both('lowerarm_*.flex', 1.35 + (rand() - 0.5) * 0.18); both('radius_*.pronate', 0.45); both('hand_*.flex', -0.90);
    } else if (kind === 1) {
      q.fill(0); pitch = -1.52 + (rand() - 0.5) * 0.08;
      both('thigh_*.twist', 0.18); both('thigh_*.abduct', -0.08);
      both('calf_*.flex', 0.20 + rand() * 0.20); both('foot_*.dorsiflex', -0.15);
      both('clavicle_*.protract', 0.08);
      both('upperarm_*.abduct', -1.25 + (rand() - 0.5) * 0.14); both('upperarm_*.forward', -0.06 + (rand() - 0.5) * 0.12); both('upperarm_*.twist', 0.12);
      both('lowerarm_*.flex', 0.20 + rand() * 0.18); both('radius_*.pronate', 0.35); both('hand_*.flex', 0.0);
    } else if (kind === 2) {
      q.fill(0); pitch = -0.22 + (rand() - 0.5) * 0.08;
      both('thigh_*.flex', 1.85 + (rand() - 0.5) * 0.12); both('thigh_*.abduct', -0.24); both('thigh_*.twist', 0.20);
      both('calf_*.flex', 1.25 + (rand() - 0.5) * 0.14); both('foot_*.dorsiflex', 0.15);
      q[J('spine_01.flex')] = 0.14; q[J('spine_02.flex')] = 0.12; q[J('spine_03.flex')] = 0.08;
      both('upperarm_*.abduct', -1.10); both('upperarm_*.forward', -0.10 + (rand() - 0.5) * 0.12);
      both('lowerarm_*.flex', 0.25 + rand() * 0.14); both('radius_*.pronate', 0.25); both('hand_*.flex', -1.00);
    } else if (kind === 3) {
      q.fill(0); pitch = 1.72 + (rand() - 0.5) * 0.08;
      both('thigh_*.flex', 1.31); both('calf_*.flex', 1.67); both('foot_*.dorsiflex', -0.6);
      both('upperarm_*.forward', 1.20); both('lowerarm_*.flex', 0.05); both('radius_*.pronate', -0.41); both('hand_*.flex', -1.5);
    } else {
      const d = 0.35 + rand() * 0.55;
      both('calf_*.flex', 0.10 + d * 1.95); both('thigh_*.flex', 0.05 + d * 1.75); both('foot_*.dorsiflex', Math.min(0.42, 0.05 + d * 0.45));
      q[J('spine_01.flex')] = d * 0.12; q[J('spine_02.flex')] = d * 0.12; both('upperarm_*.forward', d * 0.9);
      pitch = 0.27 * Math.max(0, Math.min(1, (d - 0.35) / 0.30));
    }
    sim.resetHumanState(st, { q, pitch, roll, yaw });
    cmd.task = HUMAN_TASK.STANDUP;
    cmd.pose = { q: Float64Array.from(body.anatomicalPose), up: [0, 1, 0], stepsLeft: 0 };
  } else if (isActionSkill) {
    const isCarry = skill === 'carry';
    cmd.task = isCarry ? HUMAN_TASK.WALK : HUMAN_TASK.STAND;
    cmd.speed = isCarry ? (0.55 + rand() * 0.65) : 0;
    let poseA = actionPack.work[0], poseB = poseA, freq = 0, helm = 0;
    if (skill === 'brace') {
      const sub = epIdx % 3;
      cmd.speed = sub;
      poseA = poseB = actionPack.work[sub];
    } else if (skill === 'emote') {
      const ePairs = [[0, 1, 0.16], [2, 3, 0.14], [4, 4, 0], [5, 5, 0], [6, 7, 0.18], [8, 8, 0], [9, 9, 0], [10, 10, 0], [11, 11, 0], [12, 12, 0]];
      const [a, b, f] = ePairs[epIdx % ePairs.length];
      poseA = actionPack.emotes[a]; poseB = actionPack.emotes[b]; freq = f;
    } else if (skill === 'carry') {
      poseA = poseB = actionPack.work[3];
    } else if (skill === 'haul') {
      poseA = actionPack.work[4]; poseB = actionPack.work[5]; freq = 0.095;
    } else if (skill === 'tiller') {
      helm = (epIdx % 2 === 0 ? 1 : -1) * (0.35 + 0.65 * rand());
      poseA = actionPack.work[6]; poseB = actionPack.work[7];
    } else if (skill === 'sword') {
      const swIdx = epIdx % actionPack.sword.length;
      poseA = actionPack.sword[0]; poseB = actionPack.sword[swIdx]; freq = swIdx === 0 ? 0 : 0.09;
    }
    // Start half-blended into the action posture (matching human-gym.js startEpisode!)
    const upperRe = /^(spine|neck|head|clavicle|upperarm|lowerarm|radius|hand|thumb|index|middle|ring|pinky)_/;
    for (let j = 0; j < L.NJ; j++) {
      if (upperRe.test(body.joints[j].name)) q[j] = 0.5 * q[j] + 0.5 * poseA.q[j];
    }
    sim.resetHumanState(st, { q, pitch: (rand() - 0.5) * 0.04, roll: (rand() - 0.5) * 0.04, yaw });
    if (isCarry) {
      const fx = st.R_w[2], fz = st.R_w[8], fn = Math.hypot(fx, fz) || 1;
      cmd.goalX = st.pos[0] + (fx / fn) * 30; cmd.goalZ = st.pos[2] + (fz / fn) * 30;
    }
    sim.kinematics(st);
    return { cmd, pushAt, pushF, turnAt, turnAng, action: { poseA, poseB, freq, helm, qStart: Float64Array.from(q), x0: st.pos[0], z0: st.pos[2] } };
  } else {
    throw new Error(`distill-human-muscle.mjs: unsupported skill "${skill}" yet`);
  }
  sim.kinematics(st);
  return { cmd, pushAt, pushF, turnAt, turnAng };
}

const obsAll = [];
const tgtAll = [];

function collectRollouts(studentW = null, eps = nEpisodes, betaStudent = 0.0) {
  const st = sim.createHumanState(body);
  const obs = new Float32Array(poseSpec.OBS);
  const obsBase = new Float32Array(poseSpec.OBS);
  const actT = new Float32Array(poseSpec.ACT), faT = new Float32Array(poseSpec.ACT);
  const actM = new Float32Array(muscleSpec.ACT);
  const actS = new Float32Array(muscleSpec.ACT), faS = new Float32Array(muscleSpec.ACT);
  const target = new Float64Array(L.NJ);
  const eAvg = new Float32Array(L.NG);
  const nSub = Math.round(sim.HB_CONTROL_DT / sim.HB_SUBSTEP_DT);
  const subDt = sim.HB_CONTROL_DT / nSub;
  let survived = 0, totalTicks = 0;

  for (let ep = 0; ep < eps; ep++) {
    const meta = initEpisode(st, ep);
    faT.fill(0); faS.fill(0); teacher.exc.fill(sim.HB_ACT_MIN);
    const useStudent = studentW && (rand() < betaStudent);
    let fell = false;
    const epObs = [], epTgt = [];

    for (let k = 0; k < maxSteps; k++) {
      if (meta.turnAt > 0 && k === meta.turnAt) {
        const gx0 = meta.cmd.goalX - st.pos[0], gz0 = meta.cmd.goalZ - st.pos[2], gn = Math.hypot(gx0, gz0) || 1;
        const ux = gx0 / gn, uz = gz0 / gn, ca = Math.cos(meta.turnAng), sa = Math.sin(meta.turnAng);
        meta.cmd.goalX = st.pos[0] + (ux * ca - uz * sa) * 30;
        meta.cmd.goalZ = st.pos[2] + (ux * sa + uz * ca) * 30;
      }
      if (meta.action) {
        const A = meta.action;
        let blend = 0;
        if (skill === 'tiller') blend = 0.5 + 0.5 * A.helm;
        else if (A.freq > 0) blend = 0.5 - 0.5 * Math.cos(k * A.freq);
        const tgtQ = new Float64Array(L.NJ);
        for (let j = 0; j < L.NJ; j++) tgtQ[j] = A.poseA.q[j] * (1 - blend) + A.poseB.q[j] * blend;
        const up = [
          A.poseA.up[0] * (1 - blend) + A.poseB.up[0] * blend,
          A.poseA.up[1] * (1 - blend) + A.poseB.up[1] * blend,
          A.poseA.up[2] * (1 - blend) + A.poseB.up[2] * blend,
        ];
        const un = Math.hypot(up[0], up[1], up[2]) || 1;
        meta.cmd.pose = { q: tgtQ, up: [up[0] / un, up[1] / un, up[2] / un], stepsLeft: 0 };
        const ramp = Math.min(1, (k + 1) / 20);
        for (let j = 0; j < L.NJ; j++) target[j] = A.qStart[j] * (1 - ramp) + tgtQ[j] * ramp;
      }
      packHumanObservation(poseSpec, st, meta.cmd, obs);
      const env = { maxIter: 4, ...(meta.pushAt >= 0 && k >= meta.pushAt && k < meta.pushAt + 12 ? { externalForcePelvis: meta.pushF } : {}) };
      if (isActionSkill && teacherIsMuscle) {
        // Hybrid teacher: pure-muscle legs/trunk from stand/walk-muscle + analytical arm excitations for the target action pose!
        const baseCmd = skill === 'carry'
          ? { task: HUMAN_TASK.WALK, goalX: meta.cmd.goalX, goalZ: meta.cmd.goalZ, speed: meta.cmd.speed, pose: null }
          : { task: HUMAN_TASK.STAND, goalX: null, goalZ: null, speed: 0, pose: null };
        packHumanObservation(muscleSpec, st, baseCmd, obsBase);
        evaluateHumanPolicy(muscleSpec, obsBase, W_TEACH, actM);
        if (!useStudent) {
          // Gentle pelvis steadying ONLY during Round 1 teacher rollout (zero assist during student eval/DAgger & PPO!).
          const holdEnv = skill === 'carry' ? env : {
            ...env,
            externalForcePelvis: [
              -220 * (st.pos[0] - meta.action.x0) - 35 * st.comVelWorld[0],
              Math.max(0, 350 * (body.standPelvisY - st.pos[1]) - 40 * st.comVelWorld[1]),
              -220 * (st.pos[2] - meta.action.z0) - 35 * st.comVelWorld[2],
            ],
          };
          eAvg.fill(0);
          for (let s = 0; s < nSub; s++) {
            const eArm = muscleTeacherStep(teacher, st, target, { stiffness: 0.9 });
            const eMix = new Float32Array(L.NG);
            for (let g = 0; g < L.NG; g++) {
              eMix[g] = isArmGroup[g] ? eArm[g] : humanMuscleExcitation(Math.max(-1.15, Math.min(1.15, actM[g])));
              eAvg[g] += eMix[g] / nSub;
            }
            sim.stepHumanSubstep(st, eMix, { ...holdEnv, dt: subDt });
          }
        } else {
          if (k === 0) sim.stepHumanSubstep(st, null, { gravity: [0, 0, 0], dt: 1e-7 });
          const eArm = muscleTeacherStep(teacher, st, target, { stiffness: 0.9 });
          for (let g = 0; g < L.NG; g++) {
            eAvg[g] = isArmGroup[g] ? eArm[g] : humanMuscleExcitation(Math.max(-1.15, Math.min(1.15, actM[g])));
          }
          evaluateHumanPolicy(muscleSpec, obs, studentW, actS);
          const excS = new Float32Array(L.NG);
          for (let g = 0; g < L.NG; g++) excS[g] = humanMuscleExcitation(Math.max(-1.15, Math.min(1.15, actS[g])));
          sim.stepHumanControl(st, excS, env);
        }
      } else {
        // Teacher target pose + stiffness
        evaluateHumanPolicy(poseSpec, obs, W_TEACH, actT);
        for (let i = 0; i < poseSpec.ACT; i++) faT[i] = 0.65 * Math.max(-1.15, Math.min(1.15, actT[i])) + 0.35 * (k === 0 ? 0 : faT[i]);
        const centre = skill === 'crawl' ? meta.cmd.pose.q : null;
        for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(poseSpec, j, Math.max(-1, Math.min(1, faT[j])), centre);
        const stiff = humanStiffness(faT[poseSpec.ACT_STIFF]);

        if (!useStudent) {
          // Step with pose teacher and record average 4-substep muscle excitations!
          eAvg.fill(0);
          for (let s = 0; s < nSub; s++) {
            const e = muscleTeacherStep(teacher, st, target, { stiffness: stiff });
            for (let g = 0; g < L.NG; g++) eAvg[g] += e[g] / nSub;
            sim.stepHumanSubstep(st, e, { ...env, dt: subDt });
          }
        } else {
          // DAgger: query teacher on current state, then step physics with pure-muscle student (C_MODE=0, zero redundant filter lag)!
          if (k === 0) sim.stepHumanSubstep(st, null, { gravity: [0, 0, 0], dt: 1e-7 });
          const eLabel = muscleTeacherStep(teacher, st, target, { stiffness: stiff });
          eAvg.set(eLabel);
          evaluateHumanPolicy(muscleSpec, obs, studentW, actS);
          const excS = new Float32Array(L.NG);
          for (let g = 0; g < L.NG; g++) {
            const ac = Math.max(-1.15, Math.min(1.15, actS[g]));
            faS[g] = ac;
            excS[g] = humanMuscleExcitation(ac);
          }
          sim.stepHumanControl(st, excS, env);
        }
      }

      const tgtY = new Float32Array(L.NG);
      for (let g = 0; g < L.NG; g++) tgtY[g] = humanMuscleInverse(eAvg[g]);
      epObs.push(Float32Array.from(obs));
      epTgt.push(tgtY);
      totalTicks++;

      if (skill === 'crawl') {
        if (st.pos[1] < 0.24 || st.p_w[poseSpec.key.head * 3 + 1] < 0.20) { fell = true; break; }
      } else if (skill === 'standup') {
        // Allow floor starts (prone/supine/sitting) full episode to rise; only abort on NaN/blowup!
        if (!Number.isFinite(st.pos[1]) || st.pos[1] < -1 || st.pos[1] > 4) { fell = true; break; }
      } else {
        const minY = skill === 'stand' ? 0.55 * body.standPelvisY : 0.60 * body.standPelvisY;
        if (st.pos[1] < minY || st.R_w[4] < 0.55) { fell = true; break; }
      }
    }
    // Trim the last 8 panic ticks before a fall so flailing max-excitation spikes don't poison BC!
    const keep = fell ? Math.max(0, epObs.length - 8) : epObs.length;
    for (let i = 0; i < keep; i++) { obsAll.push(epObs[i]); tgtAll.push(epTgt[i]); }
    if (!fell) survived++;
  }
  return { survived, eps, totalTicks };
}

const PY_FIT = String.raw`
import sys, json, numpy as np

tmp_dir = sys.argv[1]
epochs = int(sys.argv[2])
meta = json.loads(open(f"{tmp_dir}/meta.json").read())
OBS, H1, H2, ACT = meta["OBS"], meta["H1"], meta["H2"], meta["ACT"]
obs_m = np.array(meta["obsMirror"], dtype=np.int32)
obs_s = np.array(meta["obsSign"], dtype=np.float32)
act_m = np.array(meta["actMirror"], dtype=np.int32)

X_raw = np.fromfile(f"{tmp_dir}/X.f32", dtype=np.float32).reshape(-1, OBS)
Y = np.fromfile(f"{tmp_dir}/Y.f32", dtype=np.float32).reshape(-1, ACT)
N = X_raw.shape[0]

# Exact symmetric normalizer (average statistics of X and mirrored X)
X_mir = X_raw[:, obs_m] * obs_s
mean = 0.5 * (X_raw.mean(axis=0) + X_mir.mean(axis=0))
var = 0.5 * (((X_raw - mean) ** 2).mean(axis=0) + ((X_mir - mean) ** 2).mean(axis=0))
invstd = 1.0 / np.sqrt(np.maximum(var, 1e-4))
# Preserve unnormalized tail (goal/speed/task/pose) identical to human-gym.mjs (OBS_STATE = O_GOAL)
obs_state = meta["OBS_STATE"]
mean[obs_state:] = 0.0
var[obs_state:] = 1.0
invstd[obs_state:] = 1.0

Xn = np.clip((X_raw - mean) * invstd, -5.0, 5.0).astype(np.float32)
Xm = (Xn[:, obs_m] * obs_s).astype(np.float32)

rng = np.random.default_rng(20261221)
init_path = f"{tmp_dir}/init_w.f32"
if meta.get("warm"):
    w0 = np.fromfile(init_path, dtype=np.float32)
    off = 2 * OBS
    W1 = w0[off:off+H1*OBS].reshape(H1, OBS).copy(); off += H1*OBS
    b1 = w0[off:off+H1].copy(); off += H1
    W2 = w0[off:off+H2*H1].reshape(H2, H1).copy(); off += H2*H1
    b2 = w0[off:off+H2].copy(); off += H2
    W3 = w0[off:off+ACT*H2].reshape(ACT, H2).copy(); off += ACT*H2
    b3 = w0[off:off+ACT].copy()
else:
    W1 = (rng.standard_normal((H1, OBS)) / np.sqrt(OBS)).astype(np.float32)
    b1 = np.zeros(H1, dtype=np.float32)
    W2 = (rng.standard_normal((H2, H1)) / np.sqrt(H1)).astype(np.float32)
    b2 = np.zeros(H2, dtype=np.float32)
    W3 = (rng.standard_normal((ACT, H2)) * 0.05 / np.sqrt(H2)).astype(np.float32)
    b3 = np.full(ACT, -0.7, dtype=np.float32)

params = [W1, b1, W2, b2, W3, b3]
ms = [np.zeros_like(p) for p in params]
vs = [np.zeros_like(p) for p in params]
B = 512
lr0 = 1.8e-3 if not meta.get("warm") else 8e-4
step = 0

for ep in range(1, epochs + 1):
    idx = rng.permutation(N)
    lr = lr0 * (0.15 + 0.85 * 0.5 * (1.0 + np.cos(np.pi * ep / epochs)))
    loss_sum = 0.0; nb = 0
    for s0 in range(0, N, B):
        ii = idx[s0:s0+B]
        xa, xb, y = Xn[ii], Xm[ii], Y[ii]
        bs = xa.shape[0]
        # Exact symmetric dual-pass forward matching evaluateHumanPolicy & WGSL!
        h1a = np.tanh(xa @ W1.T + b1)
        h2a = np.tanh(h1a @ W2.T + b2)
        ma = np.tanh(h2a @ W3.T + b3)
        h1b = np.tanh(xb @ W1.T + b1)
        h2b = np.tanh(h1b @ W2.T + b2)
        mb = np.tanh(h2b @ W3.T + b3)
        pred = 0.5 * (ma + mb[:, act_m])
        diff = pred - y
        loss_sum += float(np.mean(diff * diff)); nb += 1
        dpred = (2.0 / (bs * ACT)) * diff
        dma = 0.5 * dpred * (1.0 - ma * ma)
        dmb = 0.5 * dpred[:, act_m] * (1.0 - mb * mb)
        gW3 = dma.T @ h2a + dmb.T @ h2b
        gb3 = dma.sum(axis=0) + dmb.sum(axis=0)
        dh2a = (dma @ W3) * (1.0 - h2a * h2a)
        dh2b = (dmb @ W3) * (1.0 - h2b * h2b)
        gW2 = dh2a.T @ h1a + dh2b.T @ h1b
        gb2 = dh2a.sum(axis=0) + dh2b.sum(axis=0)
        dh1a = (dh2a @ W2) * (1.0 - h1a * h1a)
        dh1b = (dh2b @ W2) * (1.0 - h1b * h1b)
        gW1 = dh1a.T @ xa + dh1b.T @ xb
        gb1 = dh1a.sum(axis=0) + dh1b.sum(axis=0)
        step += 1
        b1c = 1.0 - 0.9 ** step; b2c = 1.0 - 0.999 ** step
        for p, g, m, v in zip(params, [gW1, gb1, gW2, gb2, gW3, gb3], ms, vs):
            m *= 0.9; m += 0.1 * g
            v *= 0.999; v += 0.001 * g * g
            p -= lr * (m / b1c) / (np.sqrt(v / b2c) + 1e-8)
    if ep in (1, epochs // 2, epochs):
        # Measure excitation MAE in real [0.01, 1.0] units!
        u_p = np.clip(0.5 * (pred + 1.0), 0.0, 1.0); e_p = 0.01 + 0.99 * u_p * u_p
        u_y = np.clip(0.5 * (y + 1.0), 0.0, 1.0); e_y = 0.01 + 0.99 * u_y * u_y
        print(f"  [BC ep {ep:3d}/{epochs}] mse={loss_sum/nb:.5f} exc_mae={float(np.mean(np.abs(e_p - e_y))):.4f}", flush=True)

out = np.concatenate([mean.astype(np.float32), invstd.astype(np.float32), W1.ravel(), b1.ravel(), W2.ravel(), b2.ravel(), W3.ravel(), b3.ravel()])
out.tofile(f"{tmp_dir}/actor_w.f32")
mean.astype(np.float64).tofile(f"{tmp_dir}/mean.f64")
var.astype(np.float64).tofile(f"{tmp_dir}/var.f64")
`;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-muscle-bc-'));
let studentW = null, mean64 = null, var64 = null;

try {
  for (let round = 1; round <= daggerRounds; round++) {
    const t0 = performance.now();
    const res = collectRollouts(studentW, round === 1 ? nEpisodes : Math.ceil(nEpisodes * 0.75), round === 1 ? 0.0 : 1.0);
    console.log(`Round ${round}/${daggerRounds} (${round === 1 ? 'teacher' : 'pure-muscle C_MODE=0 DAgger'}): ${res.survived}/${res.eps} survived, +${res.totalTicks} ticks (total ${obsAll.length}) in ${((performance.now() - t0) / 1000).toFixed(1)}s`);

    const N = obsAll.length;
    const X = new Float32Array(N * muscleSpec.OBS);
    const Y = new Float32Array(N * muscleSpec.ACT);
    for (let i = 0; i < N; i++) { X.set(obsAll[i], i * muscleSpec.OBS); Y.set(tgtAll[i], i * muscleSpec.ACT); }
    fs.writeFileSync(path.join(tmpDir, 'X.f32'), Buffer.from(X.buffer));
    fs.writeFileSync(path.join(tmpDir, 'Y.f32'), Buffer.from(Y.buffer));
    if (studentW) fs.writeFileSync(path.join(tmpDir, 'init_w.f32'), Buffer.from(studentW.buffer));
    fs.writeFileSync(path.join(tmpDir, 'meta.json'), JSON.stringify({
      OBS: muscleSpec.OBS, H1: muscleSpec.H1, H2: muscleSpec.H2, ACT: muscleSpec.ACT,
      OBS_STATE: muscleSpec.OBS_STATE,
      obsMirror: Array.from(muscleSpec.obsMirror), obsSign: Array.from(muscleSpec.obsSign),
      actMirror: Array.from(muscleSpec.actMirror),
      warm: !!studentW,
    }));
    const pyOut = execFileSync('python3', ['-c', PY_FIT, tmpDir, String(round === 1 ? epochs : Math.round(epochs * 0.75))], { encoding: 'utf8' });
    process.stdout.write(pyOut);

    const wBuf = fs.readFileSync(path.join(tmpDir, 'actor_w.f32'));
    studentW = new Float32Array(wBuf.buffer.slice(wBuf.byteOffset, wBuf.byteOffset + wBuf.byteLength));
    const mBuf = fs.readFileSync(path.join(tmpDir, 'mean.f64'));
    mean64 = new Float64Array(mBuf.buffer.slice(mBuf.byteOffset, mBuf.byteOffset + mBuf.byteLength));
    const vBuf = fs.readFileSync(path.join(tmpDir, 'var.f64'));
    var64 = new Float64Array(vBuf.buffer.slice(vBuf.byteOffset, vBuf.byteOffset + vBuf.byteLength));
  }

  // Zero-shot pure-muscle C_MODE=0 evaluation check!
  const evalRes = collectRollouts(studentW, 5, 1.0);
  console.log(`Final pure-muscle C_MODE=0 student check (ZERO teacher PD!): ${evalRes.survived}/${evalRes.eps} survived full ${maxSteps * 0.02}s`);

  // Pack full PPO checkpoint (actor + initial logStd + fresh critic) compatible with train-human.mjs --muscle!
  const P = new Float32Array(G.P_TOTAL);
  P.set(studentW, 0);
  for (let k = 0; k < muscleSpec.ACT; k++) P[G.P_LOGSTD + k] = Math.log(0.18);
  const fill = (off, rows, cols, scale) => {
    const s = scale / Math.sqrt(cols);
    for (let i = 0; i < rows * cols; i++) {
      let u = 0; while (u < 1e-12) u = rand();
      P[off + i] = Math.sqrt(-2 * Math.log(u)) * Math.cos(6.283185307 * rand()) * s;
    }
  };
  fill(G.P_VW1, muscleSpec.H1, muscleSpec.OBS, 1.0);
  fill(G.P_VW2, muscleSpec.H2, muscleSpec.H1, 1.0);
  fill(G.P_VW3, 1, muscleSpec.H2, 0.2);

  const ckpt = {
    directMuscle: true,
    updates: 0,
    lr: 1e-4,
    levels: new Array(HUMAN_TASK_NAMES.length).fill(0),
    obsCount: 1e6,
    obsMean: Array.from(mean64),
    obsVar: Array.from(var64),
    params: Buffer.from(P.buffer, P.byteOffset, P.byteLength).toString('base64'),
  };
  fs.mkdirSync(path.dirname(outCkpt), { recursive: true });
  fs.writeFileSync(outCkpt, JSON.stringify(ckpt));
  console.log(`Wrote direct-muscle PPO checkpoint: ${path.relative(ROOT, outCkpt)} (${muscleSpec.WEIGHTS} actor floats, ${G.P_TOTAL} total)`);

  if (outWeights) {
    const b64 = Buffer.from(studentW.buffer, studentW.byteOffset, studentW.byteLength).toString('base64');
    fs.writeFileSync(outWeights, `// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Direct 299-muscle excitation policy (C_MODE=0, zero pose teacher), distilled by scripts/distill-human-muscle.mjs.

const DEV_WEIGHTS_B64 = '${b64}';

function decodeDevWeights(b64) {
  let bytes;
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    const bin = atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Float32Array(copy.buffer);
}

export const HUMAN_MOTOR_DIRECT_MUSCLE = true;
export const HUMAN_MOTOR_WEIGHTS = decodeDevWeights(DEV_WEIGHTS_B64);
`);
    console.log(`Wrote direct-muscle weights: ${path.relative(ROOT, outWeights)}`);
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
