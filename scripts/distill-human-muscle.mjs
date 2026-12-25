// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Distills any pose-teacher specialist policy into a direct 299-muscle excitation policy (C_MODE = 0:
// zero pose-teacher PD springs, zero artificial dampers, zero global stiffness knob) using multi-core
// Blended-Action DAgger (worker_threads) + Apple-Accelerate NumPy Adam, ready for pure-muscle PPO fine-tuning.
//
// Usage:
//   node scripts/distill-human-muscle.mjs <stand|walk|run|sprint|crawl|standup|...>
//     --teacher=js/models/human-motor-<skill>-weights.js
//     --out-ckpt=<path.ckpt.json> [--out-weights=<path.js>]
//     [--episodes=40] [--steps=260] [--epochs=200] [--rounds=4] [--workers=10]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { buildHumanBody } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';
import { createMuscleTeacher, muscleTeacherStep } from '../js/human-muscle-teacher.js';
import {
  humanPolicySpec, packHumanObservation, evaluateHumanPolicy, expandHumanPolicyObs,
  humanJointTarget, humanStiffness, humanMuscleExcitation, humanMuscleInverse,
  HUMAN_TASK, HUMAN_TASK_NAMES,
} from '../js/human-policy.js';
import { sampleFounderHumanGenome, expressHumanPhenotype } from '../js/human-genome.js';
import { MB_H, packHumanBioInput } from '../js/human-body-morph.js';
import { humanGymLayout } from '../js/wgsl/human-gym.js';
import { buildHumanActionPoses } from '../js/human-action-poses.js';
import { solveHumanRisePoses } from '../js/human-rise-poses.js';
import { FLOOR_TO_QUAD_ARRIVALS, HALF_KNEEL_ARRIVALS } from '../js/floor-to-quad-arrivals.js';
import { packHumanGetupLibrary, humanPoseStride } from '../js/human-pose-library.js';

const THIS_FILE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(THIS_FILE), '..');
const ACTION_SKILLS = new Set(['brace', 'emote', 'carry', 'haul', 'tiller', 'sword']);

async function loadTeacherWeights(teacherPath, body) {
  const poseSpec406 = humanPolicySpec(body, { directMuscle: false, withSensors: true, withMorph: true });
  const poseSpec383 = humanPolicySpec(body, { directMuscle: false, withSensors: true, withMorph: false });
  const poseSpecOld = humanPolicySpec(body, { directMuscle: false, withSensors: false, withMorph: false });
  const muscleSpec406 = humanPolicySpec(body, { directMuscle: true, withSensors: true, withMorph: true });
  const muscleSpec383 = humanPolicySpec(body, { directMuscle: true, withSensors: true, withMorph: false });
  const muscleSpecOld = humanPolicySpec(body, { directMuscle: true, withSensors: false, withMorph: false });
  let W_RAW, directFlag = false;
  if (teacherPath.endsWith('.json')) {
    const ck = JSON.parse(fs.readFileSync(teacherPath, 'utf8'));
    const raw = Buffer.from(ck.params, 'base64');
    const allF32 = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength >> 2);
    directFlag = !!ck.directMuscle;
    const obsLen = ck.obsMean?.length ?? (directFlag ? muscleSpec406.OBS : poseSpec406.OBS);
    const sp = directFlag
      ? (obsLen === muscleSpecOld.OBS ? muscleSpecOld : (obsLen === muscleSpec383.OBS ? muscleSpec383 : muscleSpec406))
      : (obsLen === poseSpecOld.OBS ? poseSpecOld : (obsLen === poseSpec383.OBS ? poseSpec383 : poseSpec406));
    W_RAW = Float32Array.from(allF32.subarray(0, sp.WEIGHTS));
  } else {
    const wMod = await import(`${pathToFileURL(teacherPath).href}?t=${Date.now()}`);
    W_RAW = wMod.HUMAN_MOTOR_WEIGHTS;
    directFlag = !!wMod.HUMAN_MOTOR_DIRECT_MUSCLE;
  }
  const teacherIsMuscle = directFlag || W_RAW.length === muscleSpec406.WEIGHTS || W_RAW.length === muscleSpec383.WEIGHTS || W_RAW.length === muscleSpecOld.WEIGHTS;
  if (teacherIsMuscle) {
    if (W_RAW.length === muscleSpec406.WEIGHTS) return { W: W_RAW, spec: muscleSpec406, isMuscle: true };
    if (W_RAW.length === muscleSpec383.WEIGHTS) return { W: expandHumanPolicyObs(W_RAW, muscleSpec383, muscleSpec406), spec: muscleSpec406, isMuscle: true };
    if (W_RAW.length === muscleSpecOld.WEIGHTS) return { W: W_RAW, spec: muscleSpecOld, isMuscle: true };
    throw new Error(`Teacher weights ${teacherPath} has ${W_RAW.length} floats, expected muscle spec`);
  }
  if (W_RAW.length === poseSpec406.WEIGHTS) return { W: W_RAW, spec: poseSpec406, isMuscle: false };
  if (W_RAW.length === poseSpec383.WEIGHTS) return { W: expandHumanPolicyObs(W_RAW, poseSpec383, poseSpec406), spec: poseSpec406, isMuscle: false };
  if (W_RAW.length === poseSpecOld.WEIGHTS) return { W: W_RAW, spec: poseSpecOld, isMuscle: false };
  throw new Error(`Teacher weights ${teacherPath} has ${W_RAW.length} floats, expected pose spec`);
}

async function createRolloutContext(skill, teacherPath, teacher2Path = null, teacher3Path = null, teacher4Path = null, morphDr = false, tripodMode = false, getupTrials = null, rise2Trials = null, multiMocapSpecs = null, stateOnly = false) {
  const isActionSkill = ACTION_SKILLS.has(skill);
  const body = sim.calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8'))));
  const padsJson = morphDr ? JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/garment-pads.json'), 'utf8')) : null;
  const teacher = createMuscleTeacher(body);
  const muscleSpec = humanPolicySpec(body, { directMuscle: true, withSensors: true, withMorph: true });
  const L = body.layout;
  const t1 = await loadTeacherWeights(teacherPath, body);
  const W_TEACH = t1.W, teachSpec = t1.spec, teacherIsMuscle = t1.isMuscle;
  const t2 = teacher2Path ? await loadTeacherWeights(teacher2Path, body) : null;
  const W_TEACH2 = t2 ? t2.W : null, teach2Spec = t2 ? t2.spec : null;
  const t3 = teacher3Path ? await loadTeacherWeights(teacher3Path, body) : null;
  const W_TEACH3 = t3 ? t3.W : null, teach3Spec = t3 ? t3.spec : null;
  const t4 = teacher4Path ? await loadTeacherWeights(teacher4Path, body) : null;
  const W_TEACH4 = t4 ? t4.W : null, teach4Spec = t4 ? t4.spec : null;
  const actionPack = isActionSkill ? buildHumanActionPoses(body) : null;
  const risePack = (skill === 'rise' || skill === 'standup') ? solveHumanRisePoses(body) : null;
  let getupPack = null, kneelPack = null, tripodPack = null, tripodFloorPack = null, multiMocap = null;
  if (skill === 'standup' && !stateOnly) {
    const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/mocap/human-pose-library.json'), 'utf8'));
    const rawBuf = fs.readFileSync(path.join(ROOT, 'assets/mocap/human-pose-library.bin'));
    const raw = new Float32Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength >> 2);
    if (multiMocapSpecs && multiMocapSpecs.length > 0) {
      multiMocap = [];
      for (const specItem of multiMocapSpecs) {
        const tm = await loadTeacherWeights(specItem.path, body);
        const pk = packHumanGetupLibrary(meta, raw, body, { trials: [specItem.trial] });
        multiMocap.push({ trial: specItem.trial, pack: pk, W: tm.W, spec: tm.spec });
      }
      getupPack = multiMocap[0].pack;
    } else {
      getupPack = packHumanGetupLibrary(meta, raw, body, W_TEACH2
        ? { trials: getupTrials ?? ['140_01', '140_02', '77_16', '77_17', '114_02', '114_11'], floorOnly: true }
        : (getupTrials ? { trials: getupTrials } : { coreOnly: true }));
    }
    if (tripodMode && W_TEACH2 && W_TEACH3) {
      tripodFloorPack = packHumanGetupLibrary(null, null, body, { tripodFloorOnly: true });
      tripodPack = packHumanGetupLibrary(null, null, body, { tripodOnly: true });
    } else if (tripodMode && W_TEACH2 && !W_TEACH3) {
      tripodPack = rise2Trials
        ? packHumanGetupLibrary(meta, raw, body, { trials: rise2Trials, riseOnly: true })
        : packHumanGetupLibrary(null, null, body, { tripodOnly: true });
    } else if (W_TEACH3 && !W_TEACH4 && !tripodMode) {
      kneelPack = packHumanGetupLibrary(meta, raw, body, { trials: ['133_01', '133_02'] });
    }
  }
  const morphBios = morphDr ? (() => {
    const mk = (seed, sexXY, age, nut, act, patch) => {
      const g = sampleFounderHumanGenome('iberian_atlantic', seed, { sexXY });
      const p = expressHumanPhenotype(g, { ageYears: age, nutrition: nut, activity: act });
      return patch ? { ...p, ...patch } : p;
    };
    const specs = [
      { pheno: null, outfit: 'bare' },
      { pheno: mk(11, true, 28, 1.0, 0.75), outfit: 'sailor-male' },
      { pheno: mk(102, false, 10.0, 0.98, 0.70), outfit: 'villager-female' },
      { pheno: mk(202, false, 24.0, 0.90, 0.55, { statureScale: 0.90 }), outfit: 'villager-female' },
      { pheno: mk(205, false, 38.0, 1.15, 0.35, { adiposity: 0.90 }), outfit: 'villager-female' },
      { pheno: mk(303, true, 72.0, 1.08, 0.25, { adiposity: 0.85 }), outfit: 'captain' },
      { pheno: mk(404, true, 32.0, 1.08, 0.95, { statureScale: 1.13, muscleMass: 0.95, claviculaWidth: 0.80 }), outfit: 'soldier' },
      { pheno: mk(606, false, 20.0, 0.78, 0.90, { statureScale: 1.12, adiposity: 0.05, muscleMass: 0.35 }), outfit: 'captain-female' },
    ];
    return specs.map((s) => (s.pheno ? packHumanBioInput(s.pheno, padsJson.outfits[s.outfit] ?? padsJson.outfits.bare) : null));
  })() : null;
  const qQuad = new Float64Array(L.NJ);
  for (const sd of ['l', 'r']) {
    qQuad[body.jointIndex(`thigh_${sd}.flex`)] = 1.45; qQuad[body.jointIndex(`calf_${sd}.flex`)] = 1.60; qQuad[body.jointIndex(`foot_${sd}.dorsiflex`)] = -0.55;
    qQuad[body.jointIndex(`upperarm_${sd}.abduct`)] = -1.30; qQuad[body.jointIndex(`upperarm_${sd}.forward`)] = 1.50; qQuad[body.jointIndex(`lowerarm_${sd}.flex`)] = 0.08;
    qQuad[body.jointIndex(`radius_${sd}.pronate`)] = 0.0; qQuad[body.jointIndex(`hand_${sd}.flex`)] = -1.25;
  }
  const isArmGroup = new Uint8Array(L.NG);
  for (let m = 0; m < L.NM; m++) {
    const src = body.json.muscles[body.lines[m].source];
    if (src.ligament) continue;
    const segNames = src.points.map((p) => body.json.segments[p.seg].name);
    const touchesArm = segNames.some((n) => /^(clavicle|upperarm|lowerarm|radius|hand|thumb|index|middle|ring|pinky)_/.test(n));
    const touchesLegPelv = segNames.some((n) => /^(pelvis|thigh|calf|foot|ball)_/.test(n));
    if (touchesArm && !touchesLegPelv) isArmGroup[body.lines[m].group] = 1;
  }
  const isUpperJoint = new Uint8Array(L.NJ);
  for (let j = 0; j < L.NJ; j++) {
    const teachOn = body.data[L.M_TEACH + j * 3] > 0;
    const poseOn = teachOn && !/^(ball_|hand_[lr]\.deviate)/.test(body.joints[j].name);
    if (poseOn && /^(spine|neck|head|clavicle|upperarm|lowerarm|radius|hand)_/.test(body.joints[j].name)) isUpperJoint[j] = 1;
  }
  return { skill, isActionSkill, body, teacher, teachSpec, teach2Spec, teach3Spec, teach4Spec, muscleSpec, L, W_TEACH, W_TEACH2, W_TEACH3, W_TEACH4, teacherIsMuscle, actionPack, risePack, getupPack, kneelPack, tripodPack, tripodFloorPack, multiMocap, qQuad, isArmGroup, isUpperJoint, morphBios, tripodMode, stateOnly };
}

function makeRng(seed) {
  let rngS = seed >>> 0;
  return () => {
    rngS = (rngS + 0x6D2B79F5) >>> 0;
    let t = rngS;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function runEpisodeSlice(ctx, epStart, epEnd, maxSteps, studentW, alphaStudent, record, roundSeed) {
  const { skill, isActionSkill, body, teacher, teachSpec, teach2Spec, teach3Spec, teach4Spec, muscleSpec, L, W_TEACH, W_TEACH2, W_TEACH3, W_TEACH4, teacherIsMuscle, actionPack, risePack, getupPack, kneelPack, tripodPack, tripodFloorPack, multiMocap, qQuad, isArmGroup, isUpperJoint, morphBios, tripodMode, stateOnly } = ctx;
  const J = (n) => body.jointIndex(n);
  const jThighL = J('thigh_l.flex'), jThighR = J('thigh_r.flex'), jCalfL = J('calf_l.flex'), jCalfR = J('calf_r.flex');
  const jArmL = J('upperarm_l.forward'), jArmR = J('upperarm_r.forward');
  const jAbdL = J('upperarm_l.abduct'), jAbdR = J('upperarm_r.abduct');
  const bKneeL = body.segBody[body.json.segments.findIndex((s) => s.name === 'calf_l')];
  const bKneeR = body.segBody[body.json.segments.findIndex((s) => s.name === 'calf_r')];
  const stPool = morphBios ? morphBios.map((bio) => sim.createHumanState(body, bio)) : [sim.createHumanState(body)];
  let st = stPool[0];
  const obsTeach = new Float32Array(teachSpec.OBS);
  const obsTeach2 = teach2Spec ? new Float32Array(teach2Spec.OBS) : null;
  const obsTeach3 = teach3Spec ? new Float32Array(teach3Spec.OBS) : null;
  const obsTeach4 = teach4Spec ? new Float32Array(teach4Spec.OBS) : null;
  const obsStudent = new Float32Array(muscleSpec.OBS);
  const obsBase = new Float32Array(teachSpec.OBS);
  const actT = new Float32Array(teachSpec.ACT), faT = new Float32Array(teachSpec.ACT);
  const actM = new Float32Array(teachSpec.ACT);
  const actS = new Float32Array(muscleSpec.ACT);
  const excS = new Float32Array(L.NG), eStep = new Float32Array(L.NG);
  const target = new Float64Array(L.NJ);
  const eAvg = new Float32Array(L.NG);
  const nSub = Math.round(sim.HB_CONTROL_DT / sim.HB_SUBSTEP_DT);
  const subDt = sim.HB_CONTROL_DT / nSub;

  function initEpisode(epIdx, rand) {
    const q = Float64Array.from(body.anatomicalPose);
    let pitch = (rand() - 0.5) * 0.06, roll = (rand() - 0.5) * 0.05, yaw = (rand() - 0.5) * 0.6;
    const cmd = { task: HUMAN_TASK.STAND, goalX: null, goalZ: null, speed: 0, pose: null };
    let pushAt = -1, pushF = [0, 0, 0], turnAt = -1, turnAng = 0, slopeFn = null;

    if (skill === 'stand') {
      cmd.task = HUMAN_TASK.STAND;
      const kind = epIdx % 5;
      if (kind === 1) {
        pushAt = 50 + Math.floor(rand() * 80);
        const ang = rand() * Math.PI * 2, mag = 70 + rand() * 110;
        pushF = [Math.cos(ang) * mag, 0, Math.sin(ang) * mag];
      } else if (kind === 3) {
        const sx = (rand() - 0.5) * 0.24, sz = (rand() - 0.5) * 0.24;
        slopeFn = () => [sx, sz];
      } else if (kind === 4) {
        const freq = 0.018 + rand() * 0.022, ph = rand() * 6.283;
        const rollAmp = 0.12 + rand() * 0.07, pitchAmp = 0.05 + rand() * 0.04;
        slopeFn = (k) => [Math.sin(k * freq + ph) * rollAmp, Math.cos((k * freq + ph) * 0.73) * pitchAmp];
      }
      if (kind === 2) {
        const sd = rand() < 0.5 ? 1 : -1;
        q[jThighL] += sd * 0.18; q[jThighR] -= sd * 0.18;
        q[jCalfL] += Math.max(0, sd) * 0.20; q[jCalfR] += Math.max(0, -sd) * 0.20;
        q[jArmL] -= sd * 0.15; q[jArmR] += sd * 0.15;
        pitch += 0.04;
      }
      sim.resetHumanState(st, { q, pitch, roll, yaw });
      if (kind === 2) {
        const vFwd = 0.35 + rand() * 0.85;
        st.v0[5] = vFwd; st.v0[3] = (rand() - 0.5) * 0.3;
      }
    } else if (skill === 'walk' || skill === 'run' || skill === 'sprint') {
      cmd.task = HUMAN_TASK.WALK;
      cmd.speed = skill === 'sprint' ? (3.2 + rand() * 3.6) : (skill === 'run' ? (1.8 + rand() * 2.4) : (0.55 + rand() * 0.85));
      const gAng = (rand() - 0.5) * (skill === 'sprint' ? 0.35 : 0.6);
      sim.resetHumanState(st, { q, pitch: skill === 'sprint' ? 0.05 : (rand() - 0.5) * 0.03, roll: (rand() - 0.5) * 0.03, yaw });
      const fx = st.R_w[2], fz = st.R_w[8], fn = Math.hypot(fx, fz) || 1;
      const ux = fx / fn, uz = fz / fn;
      const dx = ux * Math.cos(gAng) - uz * Math.sin(gAng), dz = ux * Math.sin(gAng) + uz * Math.cos(gAng);
      cmd.goalX = st.pos[0] + dx * 30; cmd.goalZ = st.pos[2] + dz * 30;
      if (epIdx % 2 === 1) {
        turnAt = 90 + Math.floor(rand() * 70);
        turnAng = (rand() < 0.5 ? -1 : 1) * (skill === 'sprint' ? (0.20 + rand() * 0.35) : (0.4 + rand() * 0.9));
      }
      if (epIdx % 3 === 2) {
        pushAt = 70 + Math.floor(rand() * 100);
        const ang = rand() * Math.PI * 2, mag = 40 + rand() * 55;
        pushF = [Math.cos(ang) * mag, 0, Math.sin(ang) * mag];
      }
      if ((skill === 'run' || skill === 'sprint') && epIdx % 2 === 0) {
        const sd = rand() < 0.5 ? 1 : -1;
        q[jThighL] += sd * 0.14; q[jThighR] -= sd * 0.14;
        q[jCalfL] += Math.max(0, sd) * 0.25; q[jCalfR] += Math.max(0, -sd) * 0.25;
        q[jArmL] -= sd * 0.18; q[jArmR] += sd * 0.18;
        sim.resetHumanState(st, { q, pitch: 0.06, roll, yaw });
        st.v0[5] = skill === 'sprint' ? (0.40 * Math.min(cmd.speed, 4.2)) : (0.55 * cmd.speed);
      }
    } else if (skill === 'crawl') {
      q.fill(0);
      const d = (rand() - 0.5) * 0.25;
      q[jThighL] = 1.45 - d; q[jThighR] = 1.45 + d;
      q[jCalfL] = 1.60 + (rand() - 0.5) * 0.1; q[jCalfR] = 1.60 + (rand() - 0.5) * 0.1;
      q[J('foot_l.dorsiflex')] = -0.6; q[J('foot_r.dorsiflex')] = -0.6;
      q[J('upperarm_l.abduct')] = -1.30; q[J('upperarm_r.abduct')] = -1.30;
      q[jArmL] = 1.50 + 0.5 * d; q[jArmR] = 1.50 - 0.5 * d;
      q[J('lowerarm_l.flex')] = 0.08; q[J('lowerarm_r.flex')] = 0.08;
      q[J('radius_l.pronate')] = -0.35; q[J('radius_r.pronate')] = -0.35;
      q[J('hand_l.flex')] = -1.35; q[J('hand_r.flex')] = -1.35;
      sim.resetHumanState(st, { q, pitch: 1.65 + (rand() - 0.5) * 0.08, roll, yaw });
      const fx = st.R_w[1], fz = st.R_w[7], fn = Math.hypot(fx, fz) || 1;
      const ux = fx / fn, uz = fz / fn, gAng = (rand() - 0.5) * 1.1;
      const dx = ux * Math.cos(gAng) - uz * Math.sin(gAng), dz = ux * Math.sin(gAng) + uz * Math.cos(gAng);
      cmd.task = HUMAN_TASK.CRAWL;
      cmd.speed = 0.38 + rand() * 0.35;
      cmd.goalX = st.pos[0] + dx * 6; cmd.goalZ = st.pos[2] + dz * 6;
      const qQuad = new Float64Array(L.NJ);
      for (const sd of ['l', 'r']) {
        qQuad[J(`thigh_${sd}.flex`)] = 1.45; qQuad[J(`calf_${sd}.flex`)] = 1.60; qQuad[J(`foot_${sd}.dorsiflex`)] = -0.6;
        qQuad[J(`upperarm_${sd}.abduct`)] = -1.30; qQuad[J(`upperarm_${sd}.forward`)] = 1.50; qQuad[J(`lowerarm_${sd}.flex`)] = 0.08;
        qQuad[J(`radius_${sd}.pronate`)] = -0.35; qQuad[J(`hand_${sd}.flex`)] = -1.35;
      }
      cmd.pose = { q: qQuad, up: [0, Math.cos(1.65), -Math.sin(1.65)], stepsLeft: 0 };
    } else if (skill === 'standup' && stateOnly) {
      // Pure state-only 1-Hand Technical Standup (zero mocap, zero tall-kneel) across all 6 real floor & fall positions!
      const both = (n, v) => { q[J(n.replace('*', 'l'))] = v; q[J(n.replace('*', 'r'))] = v; };
      const bucket = epIdx % 12;
      q.fill(0);
      if (bucket < 3) {
        // Flat supine (on back)
        both('thigh_*.twist', 0.18); both('thigh_*.abduct', -0.08);
        both('calf_*.flex', 0.25); both('foot_*.dorsiflex', -0.15);
        both('clavicle_*.protract', 0.08);
        both('upperarm_*.abduct', -1.25); both('upperarm_*.forward', -0.06); both('upperarm_*.twist', 0.12);
        both('lowerarm_*.flex', 0.25); both('radius_*.pronate', 0.35); both('hand_*.flex', 0.0);
        pitch = -1.52 + (rand() - 0.5) * 0.10; roll = (rand() - 0.5) * 0.20;
        sim.resetHumanState(st, { q, pitch, roll, yaw });
      } else if (bucket < 6) {
        // Flat prone (face down — mix of push-up arms and relaxed prone)
        both('thigh_*.twist', 0.18); both('thigh_*.abduct', -0.05);
        both('calf_*.flex', 0.12); both('foot_*.dorsiflex', -0.40);
        if (bucket === 5) {
          both('upperarm_*.abduct', -0.75); both('upperarm_*.forward', 0.45); both('upperarm_*.twist', -0.15);
          both('lowerarm_*.flex', 1.35); both('radius_*.pronate', 0.45); both('hand_*.flex', -0.90);
        } else {
          both('upperarm_*.abduct', -0.95); both('upperarm_*.forward', 0.30); both('upperarm_*.twist', -0.10);
          both('lowerarm_*.flex', 1.55); both('radius_*.pronate', 0.10); both('hand_*.flex', -1.15);
        }
        pitch = 1.54 + (rand() - 0.5) * 0.10; roll = (rand() - 0.5) * 0.20;
        sim.resetHumanState(st, { q, pitch, roll, yaw });
      } else if (bucket < 8) {
        // Hands & knees (flat palms, half with tucked toes)
        for (let j = 0; j < L.NJ; j++) q[j] = Math.max(teachSpec.lo[j], Math.min(teachSpec.hi[j], qQuad[j] + (rand() - 0.5) * 0.08));
        if (bucket === 7) { both('foot_*.dorsiflex', 0.38); both('ball_*.extend', 0.65); }
        pitch = 1.65 + (rand() - 0.5) * 0.12; roll = (rand() - 0.5) * 0.14;
        sim.resetHumanState(st, { q, pitch, roll, yaw });
      } else if (bucket === 8) {
        // Side-lying (L/R mirrored)
        const sgn = (epIdx & 1) ? 1 : -1;
        both('thigh_*.flex', 0.72); both('calf_*.flex', 0.90); both('foot_*.dorsiflex', -0.15);
        both('upperarm_*.abduct', -1.00); both('upperarm_*.forward', 0.55); both('lowerarm_*.flex', 0.70);
        pitch = -0.55 + (rand() - 0.5) * 0.12; roll = sgn * (1.28 + (rand() - 0.5) * 0.12);
        sim.resetHumanState(st, { q, pitch, roll, yaw });
      } else if (bucket === 9) {
        // Sitting on floor
        both('thigh_*.flex', 1.85); both('thigh_*.abduct', -0.24); both('thigh_*.twist', 0.20);
        both('calf_*.flex', 1.25); both('foot_*.dorsiflex', 0.15);
        q[J('spine_01.flex')] = 0.14; q[J('spine_02.flex')] = 0.12; q[J('spine_03.flex')] = 0.08;
        both('upperarm_*.abduct', -1.10); both('upperarm_*.forward', -0.10);
        both('lowerarm_*.flex', 0.30); both('radius_*.pronate', 0.25); both('hand_*.flex', -1.00);
        pitch = -0.22 + (rand() - 0.5) * 0.12; roll = (rand() - 0.5) * 0.14;
        sim.resetHumanState(st, { q, pitch, roll, yaw });
      } else {
        // Mid-fall parachute arm-catch (forward / backward / sideways)
        for (let j = 0; j < L.NJ; j++) q[j] = body.anatomicalPose[j];
        const d = 0.04 + rand() * 0.12;
        both('calf_*.flex', 0.10 + d * 1.95); both('thigh_*.flex', 0.05 + d * 1.75);
        const fDir = rand();
        if (fDir < 0.65) {
          pitch = 0.58 + rand() * 0.42; roll = (rand() - 0.5) * 0.22;
          sim.resetHumanState(st, { q, pitch, roll, yaw });
          st.v0[5] = 0.35 + rand() * 0.45; st.v0[0] = 0.9 + rand() * 0.8;
        } else if (fDir < 0.85) {
          pitch = -0.52 - rand() * 0.32; roll = (rand() - 0.5) * 0.22;
          sim.resetHumanState(st, { q, pitch, roll, yaw });
          st.v0[5] = -(0.30 + rand() * 0.35); st.v0[0] = -(0.8 + rand() * 0.65);
        } else {
          const sgn = rand() < 0.5 ? -1 : 1;
          pitch = 0.22 + rand() * 0.24; roll = sgn * (0.52 + rand() * 0.34);
          sim.resetHumanState(st, { q, pitch, roll, yaw });
          st.v0[3] = sgn * (0.35 + rand() * 0.40); st.v0[2] = -sgn * (0.8 + rand() * 0.75);
        }
      }
      sim.kinematics(st);
      cmd.task = HUMAN_TASK.STANDUP;
      cmd.pose = { q: Float64Array.from(body.anatomicalPose), up: [0, 1, 0], stepsLeft: 0 };
      return { cmd, pushAt, pushF, turnAt, turnAng, slopeFn, mocap: null, risePhase: null, kneelMocap: null, tripodMocap: null };
    } else if (skill === 'standup') {
      const both = (n, v) => { q[J(n.replace('*', 'l'))] = v; q[J(n.replace('*', 'r'))] = v; };
      const lead = (epIdx % 2 === 0) ? 1 : -1;
      const goalQ = (stIdx, j) => {
        if (stIdx >= 5) return body.anatomicalPose[j];
        const jj = lead < 0 ? teachSpec.actMirror[j] : j;
        const sg = lead < 0 ? teachSpec.actSign[j] : 1;
        return sg * risePack.stages[stIdx].q[jj];
      };
      const epBucket = W_TEACH2 ? (epIdx % 10) : (epIdx % 7);
      const useMocap = getupPack && (W_TEACH2 ? (epBucket < 7) : (epBucket !== 6));
      const useQuadRise = W_TEACH2 && (epBucket === 7 || epBucket === 8);
      let mocap = null, risePhase = null, kneelMocap = null, tripodMocap = null;
      const makeKneelMocap = (ci) => {
        const KST = humanPoseStride(L.NJ), knSt = kneelPack.nStarts, knClips = kneelPack.nClips;
        const kth = knSt - knClips + (ci % knClips);
        const idx = kneelPack.data[kth * KST + 2 * L.NJ + 12] | 0;
        const left = kneelPack.data[idx * KST + 2 * L.NJ + 11] | 0;
        return { cur: idx, end: idx + left, endH: kneelPack.data[(idx + left) * KST + 2 * L.NJ + 10], ST: KST, qRef: new Float64Array(L.NJ) };
      };
      const makeTripodMocap = (ci, startKth = null) => {
        if (tripodFloorPack && W_TEACH3) {
          // 3-link tripod: start on Link 2 (quad->S2) using tripodFloorPack, then hand off to Link 3 (S2->stand) using tripodPack!
          const TST = humanPoseStride(L.NJ), nSt = tripodFloorPack.nStarts, nCl = tripodFloorPack.nClips;
          const starts = [];
          for (let k = nSt - nCl; k < nSt; k++) starts.push(tripodFloorPack.data[k * TST + 2 * L.NJ + 12] | 0);
          starts.sort((a, b) => a - b);
          const slot = ci % nCl;
          const idx = startKth != null ? (tripodFloorPack.data[Math.min(nSt - 1, startKth) * TST + 2 * L.NJ + 12] | 0) : starts[slot];
          const left = tripodFloorPack.data[idx * TST + 2 * L.NJ + 11] | 0;
          return { cur: idx, end: idx + left, endH: tripodFloorPack.data[(idx + left) * TST + 2 * L.NJ + 10], ST: TST, qRef: new Float64Array(L.NJ), slot, isFloorLink: true, hold: 0 };
        }
        const TST = humanPoseStride(L.NJ), trSt = tripodPack.nStarts, trClips = tripodPack.nClips;
        const kth = startKth != null ? Math.min(trSt - 1, startKth) : (trSt - trClips + (ci % trClips));
        const idx = tripodPack.data[kth * TST + 2 * L.NJ + 12] | 0;
        const left = tripodPack.data[idx * TST + 2 * L.NJ + 11] | 0;
        return { cur: idx, end: idx + left, endH: tripodPack.data[(idx + left) * TST + 2 * L.NJ + 10], ST: TST, qRef: new Float64Array(L.NJ), slot: ci % trClips, isFloorLink: false };
      };
      const makeTripodStand = (slot) => {
        const TST = humanPoseStride(L.NJ), nSt = tripodPack.nStarts, nCl = tripodPack.nClips;
        const starts = [];
        for (let k = nSt - nCl; k < nSt; k++) starts.push(tripodPack.data[k * TST + 2 * L.NJ + 12] | 0);
        starts.sort((a, b) => a - b);
        const s0 = starts[slot % nCl], s4Off = (slot % nCl) < 2 ? 7 : 8;
        const idx = s0 + s4Off, end = s0 + (tripodPack.data[s0 * TST + 2 * L.NJ + 11] | 0);
        return { cur: idx, end, endH: tripodPack.data[end * TST + 2 * L.NJ + 10], ST: TST, qRef: new Float64Array(L.NJ), slot: slot % nCl, isFloorLink: false, linkId: 3 };
      };
      if (useMocap) {
        const mm = multiMocap ? multiMocap[epIdx % multiMocap.length] : null;
        const activePack = mm ? mm.pack : getupPack;
        const ST = humanPoseStride(L.NJ), nSt = activePack.nStarts, nClips = activePack.nClips;
        // 75% full-clip frame-0 starts across all real human prone/supine/side clips + 25% mid-clip RSI!
        const kth = (epIdx % 8 < 6)
          ? (nSt - nClips + (Math.floor(epIdx / (multiMocap ? multiMocap.length : 1)) % nClips))
          : Math.min(nSt - 1, Math.floor(rand() * nSt));
        const idx = activePack.data[kth * ST + 2 * L.NJ + 12] | 0;
        const left = activePack.data[idx * ST + 2 * L.NJ + 11] | 0;
        const a = idx * ST;
        for (let j = 0; j < L.NJ; j++) q[j] = Math.max(teachSpec.lo[j], Math.min(teachSpec.hi[j], activePack.data[a + j] + (rand() - 0.5) * 0.03));
        const cy2 = Math.cos(yaw * 0.5), sy2 = Math.sin(yaw * 0.5);
        const px = activePack.data[a + L.NJ], py = activePack.data[a + L.NJ + 1], pz = activePack.data[a + L.NJ + 2], pw = activePack.data[a + L.NJ + 3];
        const qx = cy2 * px + sy2 * pz, qy = cy2 * py + sy2 * pw, qz = cy2 * pz - sy2 * px, qw = cy2 * pw - sy2 * py;
        const qn = Math.hypot(qx, qy, qz, qw) || 1;
        sim.resetHumanState(st, { q, quat: [qx / qn, qy / qn, qz / qn, qw / qn] });
        if (kth < nSt - nClips || (epIdx % 4 === 3)) {
          for (let j = 0; j < L.NJ; j++) st.qd[j] = Math.max(-10, Math.min(10, activePack.data[a + L.NJ + 4 + j]));
          for (let c = 0; c < 6; c++) st.v0[c] = activePack.data[a + 2 * L.NJ + 4 + c];
        }
        sim.kinematics(st);
        const endH = activePack.data[(idx + left) * ST + 2 * L.NJ + 10];
        mocap = { start: idx, cur: idx, end: idx + left, endH, ST, qRef: new Float64Array(L.NJ), lead, goalQ, pack: activePack, mm };
      } else if (useQuadRise) {
        if (tripodPack && W_TEACH2) {
          // Direct 1-hand tripod climb starts: half from Link 2 (quad->S2), half from Link 3 (S2->stand) when 3-link!
          const useLink3Direct = !!(tripodFloorPack && W_TEACH3 && epBucket === 8);
          const tm = useLink3Direct
            ? makeTripodStand(epIdx)
            : makeTripodMocap(epIdx, (epBucket === 7 || rand() < 0.55) ? null : Math.floor(rand() * (tripodFloorPack ? tripodFloorPack.nStarts : tripodPack.nStarts)));
          const srcData = tm.isFloorLink ? tripodFloorPack.data : tripodPack.data;
          const a = tm.cur * tm.ST;
          for (let j = 0; j < L.NJ; j++) q[j] = Math.max(teachSpec.lo[j], Math.min(teachSpec.hi[j], srcData[a + j] + (rand() - 0.5) * 0.04));
          const cy2 = Math.cos(yaw * 0.5), sy2 = Math.sin(yaw * 0.5);
          const px = srcData[a + L.NJ], py = srcData[a + L.NJ + 1], pz = srcData[a + L.NJ + 2], pw = srcData[a + L.NJ + 3];
          const qx = cy2 * px + sy2 * pz, qy = cy2 * py + sy2 * pw, qz = cy2 * pz - sy2 * px, qw = cy2 * pw - sy2 * py;
          const qn = Math.hypot(qx, qy, qz, qw) || 1;
          sim.resetHumanState(st, { q, quat: [qx / qn, qy / qn, qz / qn, qw / qn] });
          tripodMocap = tm;
          sim.kinematics(st);
        } else if (epBucket === 7) {
          // Direct Link 2 -> Link 3 -> Link 4 start from FLOOR_TO_QUAD_ARRIVALS (prone + side + supine) or W0 quadruped!
          if (FLOOR_TO_QUAD_ARRIVALS.length > 0 && rand() < 0.75) {
            const ar = FLOOR_TO_QUAD_ARRIVALS[Math.floor(rand() * FLOOR_TO_QUAD_ARRIVALS.length)];
            for (let j = 0; j < L.NJ; j++) q[j] = Math.max(teachSpec.lo[j], Math.min(teachSpec.hi[j], (ar.q[j] ?? qQuad[j]) + (rand() - 0.5) * 0.08));
            pitch = ar.pitch + (rand() - 0.5) * 0.10; roll = ar.roll + (rand() - 0.5) * 0.10;
          } else {
            for (let j = 0; j < L.NJ; j++) q[j] = Math.max(teachSpec.lo[j], Math.min(teachSpec.hi[j], qQuad[j] + (rand() - 0.5) * 0.12));
            pitch = 1.65 + (rand() - 0.5) * 0.18; roll = (rand() - 0.5) * 0.14;
          }
          sim.resetHumanState(st, { q, pitch, roll, yaw });
          risePhase = { stage: tripodMode ? 3 : 2, lead, goalQ };
        } else if (tripodMode && W_TEACH3) {
          // Direct Link 3 start from W3 half-kneel -> full quiet standing!
          const sFloat = 3.0 + rand() * 0.8;
          const sA = 3, sB = 4, bt = sFloat - 3.0;
          for (let j = 0; j < L.NJ; j++) q[j] = Math.max(teachSpec.lo[j], Math.min(teachSpec.hi[j], goalQ(sA, j) * (1 - bt) + goalQ(sB, j) * bt + (rand() - 0.5) * 0.08));
          pitch = risePack.stages[sA].pitch * (1 - bt) + risePack.stages[sB].pitch * bt + (rand() - 0.5) * 0.06;
          roll = (rand() - 0.5) * 0.06;
          sim.resetHumanState(st, { q, pitch, roll, yaw });
          risePhase = { stage: 4, lead, goalQ };
        } else if (W_TEACH4) {
          // Mix of W2 tall kneel -> half-kneel -> stand and HALF_KNEEL_ARRIVALS / W3 -> stand!
          if (rand() < 0.45) {
            for (let j = 0; j < L.NJ; j++) q[j] = Math.max(teachSpec.lo[j], Math.min(teachSpec.hi[j], goalQ(2, j) + (rand() - 0.5) * 0.10));
            pitch = risePack.stages[2].pitch + (rand() - 0.5) * 0.10; roll = (rand() - 0.5) * 0.08;
            sim.resetHumanState(st, { q, pitch, roll, yaw });
            risePhase = { stage: 3, lead, goalQ };
          } else if (HALF_KNEEL_ARRIVALS.length > 0 && rand() < 0.65) {
            const ar = HALF_KNEEL_ARRIVALS[Math.floor(rand() * HALF_KNEEL_ARRIVALS.length)];
            for (let j = 0; j < L.NJ; j++) {
              const jj = lead < 0 ? teachSpec.actMirror[j] : j;
              const sg = lead < 0 ? teachSpec.actSign[j] : 1;
              q[j] = Math.max(teachSpec.lo[j], Math.min(teachSpec.hi[j], sg * (ar.q[jj] ?? risePack.stages[3].q[jj]) + (rand() - 0.5) * 0.06));
            }
            pitch = ar.pitch + (rand() - 0.5) * 0.06; roll = (lead < 0 ? -ar.roll : ar.roll) + (rand() - 0.5) * 0.06;
            sim.resetHumanState(st, { q, pitch, roll, yaw });
            risePhase = { stage: 4, lead, goalQ };
          } else {
            const sFloat = 3.0 + rand() * 0.9;
            const sA = 3, sB = 4, bt = sFloat - 3.0;
            for (let j = 0; j < L.NJ; j++) q[j] = Math.max(teachSpec.lo[j], Math.min(teachSpec.hi[j], goalQ(sA, j) * (1 - bt) + goalQ(sB, j) * bt + (rand() - 0.5) * 0.06));
            pitch = risePack.stages[sA].pitch * (1 - bt) + risePack.stages[sB].pitch * bt + (rand() - 0.5) * 0.06;
            roll = (rand() - 0.5) * 0.05;
            sim.resetHumanState(st, { q, pitch, roll, yaw });
            risePhase = { stage: 4, lead, goalQ };
          }
        } else if (kneelPack && W_TEACH3) {
          // Direct Link 3 start from canonical W2 tall kneel -> half-kneel -> standing!
          const km = makeKneelMocap(epIdx);
          const a = km.cur * km.ST;
          for (let j = 0; j < L.NJ; j++) q[j] = Math.max(teachSpec.lo[j], Math.min(teachSpec.hi[j], kneelPack.data[a + j] + (rand() - 0.5) * 0.04));
          const cy2 = Math.cos(yaw * 0.5), sy2 = Math.sin(yaw * 0.5);
          const px = kneelPack.data[a + L.NJ], py = kneelPack.data[a + L.NJ + 1], pz = kneelPack.data[a + L.NJ + 2], pw = kneelPack.data[a + L.NJ + 3];
          const qx = cy2 * px + sy2 * pz, qy = cy2 * py + sy2 * pw, qz = cy2 * pz - sy2 * px, qw = cy2 * pw - sy2 * py;
          const qn = Math.hypot(qx, qy, qz, qw) || 1;
          sim.resetHumanState(st, { q, quat: [qx / qn, qy / qn, qz / qn, qw / qn] });
          kneelMocap = km;
        } else {
          const sFloat = 1.0 + rand() * 3.2;
          const sA = Math.max(1, Math.min(4, Math.floor(sFloat))), sB = Math.min(5, sA + 1), bt = sFloat - sA;
          for (let j = 0; j < L.NJ; j++) q[j] = Math.max(teachSpec.lo[j], Math.min(teachSpec.hi[j], goalQ(sA, j) * (1 - bt) + goalQ(sB, j) * bt + (rand() - 0.5) * 0.05));
          pitch = risePack.stages[sA].pitch * (1 - bt) + (sB >= 5 ? 0 : risePack.stages[sB].pitch) * bt + (rand() - 0.5) * 0.05;
          roll = (rand() - 0.5) * 0.05;
          sim.resetHumanState(st, { q, pitch, roll, yaw });
          risePhase = { stage: Math.min(5, sA + 1), lead, goalQ };
        }
        sim.kinematics(st);
      } else {
        // Mid-fall forward parachute arm-catch -> stand!
        const d = 0.04 + rand() * 0.12;
        both('calf_*.flex', 0.10 + d * 1.95); both('thigh_*.flex', 0.05 + d * 1.75);
        pitch = 0.50 + rand() * 0.35; roll = (rand() - 0.5) * 0.18;
        sim.resetHumanState(st, { q, pitch, roll, yaw });
        const v0 = [0.9 + rand() * 0.7, 0, 0, 0, 0, 0.35 + rand() * 0.45];
        for (let i = 0; i < 6; i++) st.v0[i] = v0[i];
        sim.kinematics(st);
        if (tripodPack && W_TEACH2) tripodMocap = makeTripodMocap(epIdx);
        else if (W_TEACH2) risePhase = { stage: tripodMode ? 3 : 2, lead, goalQ };
      }
      cmd.task = HUMAN_TASK.STANDUP;
      cmd.pose = { q: Float64Array.from(body.anatomicalPose), up: [0, 1, 0], stepsLeft: 0 };
      return { cmd, pushAt, pushF, turnAt, turnAng, slopeFn, mocap, risePhase, kneelMocap, tripodMocap, makeKneelMocap: (kneelPack && W_TEACH3) ? makeKneelMocap : null, makeTripodMocap: (tripodPack && W_TEACH2) ? makeTripodMocap : null, makeTripodStand: (tripodFloorPack && W_TEACH3) ? makeTripodStand : null };
    } else if (skill === 'rise') {
      const lead = (epIdx % 2 === 0) ? 1 : -1;
      const sFloat = 2.15 + rand() * 2.25;
      const sA = Math.max(1, Math.min(4, Math.floor(sFloat)));
      const sB = Math.min(5, sA + 1);
      const bt = sFloat - sA;
      const goalQ = (stIdx, j) => {
        if (stIdx >= 5) return body.anatomicalPose[j];
        const jj = lead < 0 ? teachSpec.actMirror[j] : j;
        const sg = lead < 0 ? teachSpec.actSign[j] : 1;
        return sg * risePack.stages[stIdx].q[jj];
      };
      for (let j = 0; j < L.NJ; j++) {
        q[j] = Math.max(teachSpec.lo[j], Math.min(teachSpec.hi[j], goalQ(sA, j) * (1 - bt) + goalQ(sB, j) * bt + (rand() - 0.5) * 0.04));
      }
      const pA = risePack.stages[sA].pitch;
      const pB = sB >= 5 ? 0 : risePack.stages[sB].pitch;
      pitch = pA * (1 - bt) + pB * bt + (rand() - 0.5) * 0.04;
      roll = (rand() - 0.5) * 0.04;
      sim.resetHumanState(st, { q, pitch, roll, yaw });
      cmd.task = HUMAN_TASK.RISE;
      const gStage = Math.min(5, sA + 1);
      const gQ = new Float64Array(L.NJ);
      for (let j = 0; j < L.NJ; j++) gQ[j] = goalQ(gStage, j);
      const gUp = gStage >= 5 ? [0, 1, 0] : [lead < 0 ? -risePack.stages[gStage].up[0] : risePack.stages[gStage].up[0], risePack.stages[gStage].up[1], risePack.stages[gStage].up[2]];
      cmd.pose = { q: gQ, up: gUp, stepsLeft: 0 };
      sim.kinematics(st);
      return { cmd, pushAt, pushF, turnAt, turnAng, slopeFn, rise: { stage: gStage, lead, goalQ } };
    } else if (skill === 'onefoot') {
      const d = rand() * 0.06;
      q[jCalfL] = 0.10 + d * 1.95; q[jCalfR] = 0.10 + d * 1.95;
      q[jThighL] = 0.05 + d * 1.75; q[jThighR] = 0.05 + d * 1.75;
      sim.resetHumanState(st, { q, pitch: (rand() - 0.5) * 0.05, roll: (rand() - 0.5) * 0.04, yaw });
      cmd.task = HUMAN_TASK.ONEFOOT;
      cmd.lift = 0;
      cmd.pose = { q: Float64Array.from(body.anatomicalPose), up: [0, 1, 0], stepsLeft: 40 };
      sim.kinematics(st);
      return { cmd, pushAt, pushF, turnAt, turnAng, slopeFn, onefoot: { lift: 0, nextAt: 35 + Math.floor(rand() * 25), nextSide: (epIdx % 2 === 0 ? 1 : -1) } };
    } else if (isActionSkill) {
      const isCarry = skill === 'carry';
      cmd.task = isCarry ? HUMAN_TASK.WALK : HUMAN_TASK.STAND;
      cmd.speed = isCarry ? (0.55 + rand() * 0.65) : 0;
      let poseA = actionPack.work[0], poseB = poseA, freq = 0, helm = 0;
      if (skill === 'brace') {
        const sub = epIdx % 3;
        cmd.speed = sub;
        poseA = poseB = actionPack.work[sub];
        if (epIdx % 3 !== 0) {
          const wFreq = 0.02 + rand() * 0.025, wPh = rand() * 6.283, rAmp = 0.06 + 0.12 * rand(), pAmp = 0.04 + 0.08 * rand();
          slopeFn = (k) => [Math.sin(k * wFreq + wPh) * rAmp, Math.cos((k * wFreq + wPh) * 0.73) * pAmp];
        }
      } else if (skill === 'emote') {
        const ePairs = [[0, 1, 0.16], [2, 3, 0.14], [4, 4, 0], [5, 5, 0], [6, 7, 0.18], [8, 8, 0], [9, 9, 0], [10, 10, 0], [11, 11, 0], [12, 12, 0]];
        const [a, b, f] = ePairs[epIdx % ePairs.length];
        poseA = actionPack.emotes[a]; poseB = actionPack.emotes[b]; freq = f;
      } else if (skill === 'carry') {
        poseA = poseB = actionPack.work[3];
        if (epIdx % 3 === 1) {
          const sx = (rand() - 0.5) * 0.12, sz = (rand() - 0.5) * 0.12;
          slopeFn = () => [sx, sz];
        }
      } else if (skill === 'haul') {
        poseA = actionPack.work[4]; poseB = actionPack.work[5]; freq = 0.095;
        if (epIdx % 2 === 1) {
          const wFreq = 0.022 + rand() * 0.02, wPh = rand() * 6.283, rAmp = 0.08 * rand();
          slopeFn = (k) => [Math.sin(k * wFreq + wPh) * rAmp, 0];
        }
      } else if (skill === 'tiller') {
        helm = (epIdx % 2 === 0 ? 1 : -1) * (0.35 + 0.65 * rand());
        cmd.lift = helm;
        poseA = actionPack.work[6]; poseB = actionPack.work[7];
        if (epIdx % 2 === 1) {
          const wFreq = 0.022 + rand() * 0.02, wPh = rand() * 6.283, rAmp = 0.10 * rand();
          slopeFn = (k) => [Math.sin(k * wFreq + wPh) * rAmp, 0];
        }
      } else if (skill === 'sword') {
        const swIdx = epIdx % actionPack.sword.length;
        poseA = actionPack.sword[0]; poseB = actionPack.sword[swIdx]; freq = swIdx === 0 ? 0 : 0.09;
        if (epIdx % 2 === 1) {
          const wFreq = 0.02 + rand() * 0.02, wPh = rand() * 6.283, rAmp = 0.09 * rand();
          slopeFn = (k) => [Math.sin(k * wFreq + wPh) * rAmp, 0];
        }
      }
      if (skill !== 'emote') {
        const mixW = skill === 'brace' ? 0.5 : (skill === 'sword' ? (epIdx % 2 === 0 ? 0.0 : 0.7) : 0.6);
        const initPose = (skill === 'tiller' && helm >= 0) ? poseB : poseA;
        for (let j = 0; j < L.NJ; j++) q[j] = q[j] * (1 - mixW) + initPose.q[j] * mixW;
      }
      sim.resetHumanState(st, { q, pitch: (rand() - 0.5) * 0.04, roll: (rand() - 0.5) * 0.04, yaw });
      if (isCarry) {
        const fx = st.R_w[2], fz = st.R_w[8], fn = Math.hypot(fx, fz) || 1;
        cmd.goalX = st.pos[0] + (fx / fn) * 30; cmd.goalZ = st.pos[2] + (fz / fn) * 30;
      }
      sim.kinematics(st);
      return { cmd, pushAt, pushF, turnAt, turnAng, slopeFn, action: { poseA, poseB, freq, helm, qStart: Float64Array.from(q), x0: st.pos[0], z0: st.pos[2] } };
    } else {
      throw new Error(`distill-human-muscle.mjs: unsupported skill "${skill}"`);
    }
    sim.kinematics(st);
    return { cmd, pushAt, pushF, turnAt, turnAng, slopeFn };
  }

  const localObs = [];
  const localTgt = [];
  let survived = 0, totalTicks = 0;
  const alpha = studentW ? Math.max(0, Math.min(1, alphaStudent)) : 0;
  const useStudent = alpha > 0;

  for (let ep = epStart; ep < epEnd; ep++) {
    st = stPool[ep % stPool.length];
    const rand = makeRng((roundSeed ^ Math.imul(ep + 1, 0x9E3779B9)) >>> 0);
    const meta = initEpisode(ep, rand);
    faT.fill(0); teacher.exc.fill(sim.HB_ACT_MIN);
    let fell = false, stoodHold = 0, tkTicks = 0;
    const epObs = [], epTgt = [];

    for (let k = 0; k < maxSteps; k++) {
      if (meta.turnAt > 0 && k === meta.turnAt) {
        const gx0 = meta.cmd.goalX - st.pos[0], gz0 = meta.cmd.goalZ - st.pos[2], gn = Math.hypot(gx0, gz0) || 1;
        const ux = gx0 / gn, uz = gz0 / gn, ca = Math.cos(meta.turnAng), sa = Math.sin(meta.turnAng);
        meta.cmd.goalX = st.pos[0] + (ux * ca - uz * sa) * 30;
        meta.cmd.goalZ = st.pos[2] + (ux * sa + uz * ca) * 30;
      }
      if (meta.onefoot) {
        const OF = meta.onefoot;
        if (k >= OF.nextAt) {
          if (OF.lift !== 0) { OF.lift = 0; OF.nextSide = -OF.nextSide; OF.nextAt = k + 25; }
          else { OF.lift = OF.nextSide; OF.nextAt = k + 90; }
        }
        meta.cmd.lift = OF.lift;
        const lq = Float64Array.from(body.anatomicalPose);
        if (OF.lift > 0) { lq[jThighL] = 0.6; lq[jCalfL] = 1.0; }
        else if (OF.lift < 0) { lq[jThighR] = 0.6; lq[jCalfR] = 1.0; }
        meta.cmd.pose = { q: lq, up: [0, 1, 0], stepsLeft: Math.max(0, OF.nextAt - k) };
      }
      if (meta.rise) {
        const RS = meta.rise;
        const th = risePack.thresholds;
        const kneeLY = st.p_w[body.segBody[body.json.segments.findIndex((s) => s.name === 'calf_l')] * 3 + 1];
        const kneeRY = st.p_w[body.segBody[body.json.segments.findIndex((s) => s.name === 'calf_r')] * 3 + 1];
        const footF = st.footForceL + st.footForceR;
        const otherF = st.palmForceL + st.palmForceR + st.otherForce;
        let adv = false;
        if (RS.stage === 2 && kneeLY > th.kneesClearedMinY && kneeRY > th.kneesClearedMinY && footF > 0.25 * body.weight && st.pos[1] > th.kneelPelvisMinY) adv = true;
        else if (RS.stage === 3 && kneeLY > th.kneeDownMaxY && kneeRY > th.kneeDownMaxY && footF > 0.50 * body.weight && st.R_w[4] > 0.35 && st.pos[1] > th.tuckPelvisMinY) adv = true;
        else if (RS.stage === 4 && kneeLY > th.kneesClearedMinY && kneeRY > th.kneesClearedMinY && footF > 0.70 * body.weight && otherF < 0.08 * body.weight && st.R_w[4] > 0.75 && st.pos[1] > th.kneelPelvisMinY) adv = true;
        if (adv && RS.stage < 5) {
          RS.stage++;
          const gQ = new Float64Array(L.NJ);
          for (let j = 0; j < L.NJ; j++) gQ[j] = RS.goalQ(RS.stage, j);
          const gUp = RS.stage >= 5 ? [0, 1, 0] : [RS.lead < 0 ? -risePack.stages[RS.stage].up[0] : risePack.stages[RS.stage].up[0], risePack.stages[RS.stage].up[1], risePack.stages[RS.stage].up[2]];
          meta.cmd.pose = { q: gQ, up: gUp, stepsLeft: 0 };
        }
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
        meta.cmd.pose = { q: tgtQ, up: [up[0] / un, up[1] / un, up[2] / un], stepsLeft: (skill === 'haul' || skill === 'sword') ? blend * 100 : 0 };
        const ramp = Math.min(1, (k + 1) / 20);
        for (let j = 0; j < L.NJ; j++) target[j] = A.qStart[j] * (1 - ramp) + tgtQ[j] * ramp;
      }
      const sl = meta.slopeFn ? meta.slopeFn(k) : null;
      const groundAt = sl ? sl[0] * st.pos[0] + sl[1] * st.pos[2] : 0;
      let teachCmd = meta.cmd;
      let standupLookQ = null;
      let activeLink = 1;
      if (meta.tripodMocap && W_TEACH2 && tripodPack) {
        // Link 2 (quad->S2) or Link 3 (S2->stand): 1-hand-on-ground single-knee climb -> quiet standing (ZERO tall-kneel!)
        const tm = meta.tripodMocap;
        activeLink = tm.linkId || 2;
        const D = tm.isFloorLink ? tripodFloorPack.data : tripodPack.data, ST = tm.ST;
        const fLook = Math.min(tm.end, tm.cur + 0.75);
        const l0 = Math.floor(fLook), l1 = Math.min(tm.end, l0 + 1), lf = fLook - l0;
        const a = l0 * ST, b = l1 * ST;
        for (let j = 0; j < L.NJ; j++) tm.qRef[j] = D[a + j] * (1 - lf) + D[b + j] * lf;
        let q0x = D[a + L.NJ], q0y = D[a + L.NJ + 1], q0z = D[a + L.NJ + 2], q0w = D[a + L.NJ + 3];
        let q1x = D[b + L.NJ], q1y = D[b + L.NJ + 1], q1z = D[b + L.NJ + 2], q1w = D[b + L.NJ + 3];
        if (q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w < 0) { q1x = -q1x; q1y = -q1y; q1z = -q1z; q1w = -q1w; }
        let qx = q0x * (1 - lf) + q1x * lf, qy = q0y * (1 - lf) + q1y * lf, qz = q0z * (1 - lf) + q1z * lf, qw = q0w * (1 - lf) + q1w * lf;
        const qn = Math.hypot(qx, qy, qz, qw) || 1; qx /= qn; qy /= qn; qz /= qn; qw /= qn;
        const gRef = [2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx)];
        teachCmd = { task: HUMAN_TASK.STANDUP, goalX: null, goalZ: null, speed: 0, pose: { q: tm.qRef, up: gRef, stepsLeft: 100 } };
        standupLookQ = tm.qRef;
      } else if (meta.kneelMocap && W_TEACH3 && kneelPack) {
        // Link 3: Real-human CMU 133_01/133_02 tall-kneel -> half-kneel -> full quiet standing mocap teacher!
        activeLink = 3;
        const km = meta.kneelMocap, D = kneelPack.data, ST = km.ST;
        const fLook = Math.min(km.end, km.cur + 0.75);
        const l0 = Math.floor(fLook), l1 = Math.min(km.end, l0 + 1), lf = fLook - l0;
        const a = l0 * ST, b = l1 * ST;
        for (let j = 0; j < L.NJ; j++) km.qRef[j] = D[a + j] * (1 - lf) + D[b + j] * lf;
        let q0x = D[a + L.NJ], q0y = D[a + L.NJ + 1], q0z = D[a + L.NJ + 2], q0w = D[a + L.NJ + 3];
        let q1x = D[b + L.NJ], q1y = D[b + L.NJ + 1], q1z = D[b + L.NJ + 2], q1w = D[b + L.NJ + 3];
        if (q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w < 0) { q1x = -q1x; q1y = -q1y; q1z = -q1z; q1w = -q1w; }
        let qx = q0x * (1 - lf) + q1x * lf, qy = q0y * (1 - lf) + q1y * lf, qz = q0z * (1 - lf) + q1z * lf, qw = q0w * (1 - lf) + q1w * lf;
        const qn = Math.hypot(qx, qy, qz, qw) || 1; qx /= qn; qy /= qn; qz /= qn; qw /= qn;
        const gRef = [2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx)];
        teachCmd = { task: HUMAN_TASK.STANDUP, goalX: null, goalZ: null, speed: 0, pose: { q: km.qRef, up: gRef, stepsLeft: 100 } };
        standupLookQ = km.qRef;
      } else if (meta.mocap && !meta.risePhase) {
        const mc = meta.mocap, D = (mc.pack || getupPack).data, ST = mc.ST;
        const fLook = Math.min(mc.end, mc.cur + 0.75);
        const l0 = Math.floor(fLook), l1 = Math.min(mc.end, l0 + 1), lf = fLook - l0;
        const a = l0 * ST, b = l1 * ST;
        for (let j = 0; j < L.NJ; j++) mc.qRef[j] = D[a + j] * (1 - lf) + D[b + j] * lf;
        let q0x = D[a + L.NJ], q0y = D[a + L.NJ + 1], q0z = D[a + L.NJ + 2], q0w = D[a + L.NJ + 3];
        let q1x = D[b + L.NJ], q1y = D[b + L.NJ + 1], q1z = D[b + L.NJ + 2], q1w = D[b + L.NJ + 3];
        if (q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w < 0) { q1x = -q1x; q1y = -q1y; q1z = -q1z; q1w = -q1w; }
        let qx = q0x * (1 - lf) + q1x * lf, qy = q0y * (1 - lf) + q1y * lf, qz = q0z * (1 - lf) + q1z * lf, qw = q0w * (1 - lf) + q1w * lf;
        const qn = Math.hypot(qx, qy, qz, qw) || 1; qx /= qn; qy /= qn; qz /= qn; qw /= qn;
        const gRef = [2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx)];
        teachCmd = { task: HUMAN_TASK.STANDUP, goalX: null, goalZ: null, speed: 0, pose: { q: mc.qRef, up: gRef, stepsLeft: 100 } };
        standupLookQ = mc.qRef;
      } else if (meta.risePhase && W_TEACH2) {
        const RS = meta.risePhase;
        const th = risePack.thresholds;
        const stSc = st.mb ? Math.max(0.4, st.mb[st.mbLayout.MB_HEAD + MB_H.STATURE]) : 1.0;
        const stW = st.mb ? st.mb[st.mbLayout.MB_HEAD + MB_H.WEIGHT] : body.weight;
        const kneeLY = st.p_w[body.segBody[body.json.segments.findIndex((s) => s.name === 'calf_l')] * 3 + 1];
        const kneeRY = st.p_w[body.segBody[body.json.segments.findIndex((s) => s.name === 'calf_r')] * 3 + 1];
        const footF = st.footForceL + st.footForceR;
        const palmF = st.palmForceL + st.palmForceR;
        const otherF = palmF + st.otherForce;
        if (RS.stage === 2) {
          const atKneel = st.R_w[4] > 0.85 && st.pos[1] > 0.36 * stSc && palmF < 0.08 * stW && Math.max(kneeLY, kneeRY) < 0.18 * stSc;
          const alreadyUp = kneeLY > th.kneesClearedMinY * stSc && kneeRY > th.kneesClearedMinY * stSc && footF > 0.25 * stW && st.pos[1] > th.kneelPelvisMinY * stSc;
          if (atKneel) RS.kneelHold = (RS.kneelHold || 0) + 1; else RS.kneelHold = 0;
          if (alreadyUp || RS.kneelHold >= 6) {
            if (meta.makeKneelMocap && !alreadyUp) {
              meta.kneelMocap = meta.makeKneelMocap(ep);
              faT.fill(0);
            } else {
              RS.stage = alreadyUp ? 4 : 3; faT.fill(0);
            }
          }
        } else if (RS.stage === 3) {
          const leadKneeY = RS.lead > 0 ? kneeLY : kneeRY;
          const trailKneeY = RS.lead > 0 ? kneeRY : kneeLY;
          const leadFootF = RS.lead > 0 ? st.footForceL : st.footForceR;
          const atHK = st.R_w[4] > 0.85 && st.pos[1] > (tripodMode ? 0.39 : 0.41) * stSc && leadKneeY > (tripodMode ? 0.34 : 0.37) * stSc && trailKneeY < 0.16 * stSc && leadFootF > 0.08 * stW && palmF < 0.06 * stW;
          if (atHK) RS.hkHold = (RS.hkHold || 0) + 1; else RS.hkHold = 0;
          if (RS.hkHold >= (W_TEACH4 ? 12 : (tripodMode ? 6 : 1))) { RS.stage = 4; faT.fill(0); }
        } else if (RS.stage === 4 && kneeLY > th.kneesClearedMinY * stSc && kneeRY > th.kneesClearedMinY * stSc && footF > 0.65 * stW && otherF < 0.08 * stW && st.R_w[4] > 0.75) {
          RS.stage = 5;
        }
        if (meta.kneelMocap && W_TEACH3 && kneelPack) {
          activeLink = 3;
          const km = meta.kneelMocap, D = kneelPack.data, ST = km.ST;
          const fLook = Math.min(km.end, km.cur + 0.75);
          const l0 = Math.floor(fLook), l1 = Math.min(km.end, l0 + 1), lf = fLook - l0;
          const a = l0 * ST, b = l1 * ST;
          for (let j = 0; j < L.NJ; j++) km.qRef[j] = D[a + j] * (1 - lf) + D[b + j] * lf;
          let q0x = D[a + L.NJ], q0y = D[a + L.NJ + 1], q0z = D[a + L.NJ + 2], q0w = D[a + L.NJ + 3];
          let q1x = D[b + L.NJ], q1y = D[b + L.NJ + 1], q1z = D[b + L.NJ + 2], q1w = D[b + L.NJ + 3];
          if (q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w < 0) { q1x = -q1x; q1y = -q1y; q1z = -q1z; q1w = -q1w; }
          let qx = q0x * (1 - lf) + q1x * lf, qy = q0y * (1 - lf) + q1y * lf, qz = q0z * (1 - lf) + q1z * lf, qw = q0w * (1 - lf) + q1w * lf;
          const qn = Math.hypot(qx, qy, qz, qw) || 1; qx /= qn; qy /= qn; qz /= qn; qw /= qn;
          const gRef = [2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx)];
          teachCmd = { task: HUMAN_TASK.STANDUP, goalX: null, goalZ: null, speed: 0, pose: { q: km.qRef, up: gRef, stepsLeft: 100 } };
          standupLookQ = km.qRef;
        } else {
          activeLink = tripodMode
            ? ((W_TEACH3 && RS.stage >= 4) ? 3 : 2)
            : ((W_TEACH4 && RS.stage >= 4) ? 4 : ((W_TEACH3 && RS.stage >= 3) ? 3 : 2));
          const gQ = new Float64Array(L.NJ);
          for (let j = 0; j < L.NJ; j++) gQ[j] = RS.goalQ(RS.stage, j);
          const gUp = RS.stage >= 5 ? [0, 1, 0] : [RS.lead < 0 ? -risePack.stages[RS.stage].up[0] : risePack.stages[RS.stage].up[0], risePack.stages[RS.stage].up[1], risePack.stages[RS.stage].up[2]];
          teachCmd = { task: HUMAN_TASK.RISE, goalX: null, goalZ: null, speed: 0, pose: { q: gQ, up: gUp, stepsLeft: 0 } };
        }
      }
      const mmObj = (activeLink === 1 && meta.mocap && meta.mocap.mm) ? meta.mocap.mm : null;
      const curTeachSpec = mmObj ? mmObj.spec : (activeLink === 4 ? teach4Spec : (activeLink === 3 ? teach3Spec : (activeLink === 2 ? teach2Spec : teachSpec)));
      const curTeachObs = activeLink === 4 ? obsTeach4 : (activeLink === 3 ? obsTeach3 : (activeLink === 2 ? obsTeach2 : obsTeach));
      const curTeachW = mmObj ? mmObj.W : (activeLink === 4 ? W_TEACH4 : (activeLink === 3 ? W_TEACH3 : (activeLink === 2 ? W_TEACH2 : W_TEACH)));
      packHumanObservation(curTeachSpec, st, teachCmd, curTeachObs);
      if (standupLookQ && (activeLink === 1 || activeLink === 2 || activeLink === 3)) curTeachObs[curTeachSpec.O_TIME] = 1.0;
      // Student ALWAYS receives pure runtime state-only observation (Q_STAND, O_TIME = 0, ZERO mocap!).
      packHumanObservation(muscleSpec, st, meta.cmd, obsStudent);
      if (groundAt !== 0) {
        curTeachObs[0] = Math.max(-1, Math.min(1, (st.pos[1] - groundAt) - 0.5));
        obsStudent[0] = Math.max(-1, Math.min(1, (st.pos[1] - groundAt) - 0.5));
      }
      const env = { maxIter: 4, ...(sl ? { slope: sl } : {}), ...(meta.pushAt >= 0 && k >= meta.pushAt && k < meta.pushAt + 12 ? { externalForcePelvis: meta.pushF } : {}) };

      if (isActionSkill && teacherIsMuscle) {
        const baseCmd = skill === 'carry'
          ? { task: HUMAN_TASK.WALK, goalX: meta.cmd.goalX, goalZ: meta.cmd.goalZ, speed: meta.cmd.speed, pose: null }
          : { task: HUMAN_TASK.STAND, goalX: null, goalZ: null, speed: 0, pose: null };
        packHumanObservation(teachSpec, st, baseCmd, obsBase);
        evaluateHumanPolicy(teachSpec, obsBase, W_TEACH, actM);
        if (!useStudent) {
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
          for (let g = 0; g < L.NG; g++) eAvg[g] = isArmGroup[g] ? eArm[g] : humanMuscleExcitation(Math.max(-1.15, Math.min(1.15, actM[g])));
          evaluateHumanPolicy(muscleSpec, obsStudent, studentW, actS);
          for (let g = 0; g < L.NG; g++) excS[g] = humanMuscleExcitation(Math.max(-1.15, Math.min(1.15, actS[g])));
          sim.stepHumanControl(st, excS, env);
        }
      } else {
        evaluateHumanPolicy(curTeachSpec, curTeachObs, curTeachW, actT);
        for (let i = 0; i < curTeachSpec.ACT; i++) faT[i] = 0.65 * Math.max(-1.15, Math.min(1.15, actT[i])) + 0.35 * (k === 0 ? 0 : faT[i]);
        const suQuadBlend = (skill === 'standup' && !standupLookQ && activeLink === 1)
          ? Math.max(0, Math.min(1, (0.84 - curTeachObs[2]) / 0.42))
          : 0;
        const armAbdDelta = st.mb ? st.mb[st.mbLayout.MB_HEAD + MB_H.ARM_ABD_DELTA] : 0;
        for (let j = 0; j < L.NJ; j++) {
          let centre = null;
          if (standupLookQ) centre = standupLookQ;
          else if (skill === 'crawl') centre = meta.cmd.pose.q;
          else if (isActionSkill && isUpperJoint[j] && meta.cmd.pose) centre = meta.cmd.pose.q;
          else if (suQuadBlend > 0 || (armAbdDelta !== 0 && (j === jAbdL || j === jAbdR))) {
            let c = curTeachSpec.ref[j] + ((j === jAbdL || j === jAbdR) ? armAbdDelta : 0);
            if (suQuadBlend > 0) c = c * (1 - suQuadBlend) + qQuad[j] * suQuadBlend;
            const f = Math.max(-1, Math.min(1, faT[j]));
            target[j] = c + (f >= 0 ? f * (curTeachSpec.hi[j] - c) : f * (c - curTeachSpec.lo[j]));
            continue;
          }
          target[j] = humanJointTarget(curTeachSpec, j, Math.max(-1, Math.min(1, faT[j])), centre);
        }
        const stiff = standupLookQ
          ? Math.max(0.40, Math.min(2.80, 1.60 + 1.00 * faT[curTeachSpec.ACT_STIFF]))
          : humanStiffness(faT[curTeachSpec.ACT_STIFF]);

        if (!useStudent) {
          eAvg.fill(0);
          for (let s = 0; s < nSub; s++) {
            const e = muscleTeacherStep(teacher, st, target, { stiffness: stiff });
            for (let g = 0; g < L.NG; g++) eAvg[g] += e[g] / nSub;
            sim.stepHumanSubstep(st, e, { ...env, dt: subDt });
          }
        } else {
          if (k === 0) sim.stepHumanSubstep(st, null, { gravity: [0, 0, 0], dt: 1e-7 });
          evaluateHumanPolicy(muscleSpec, obsStudent, studentW, actS);
          for (let g = 0; g < L.NG; g++) excS[g] = humanMuscleExcitation(Math.max(-1.15, Math.min(1.15, actS[g])));
          if (alpha >= 0.999 && !record) {
            sim.stepHumanControl(st, excS, env);
          } else {
            eAvg.fill(0);
            for (let s = 0; s < nSub; s++) {
              const eT = muscleTeacherStep(teacher, st, target, { stiffness: stiff });
              for (let g = 0; g < L.NG; g++) {
                eAvg[g] += eT[g] / nSub;
                eStep[g] = alpha >= 0.999 ? excS[g] : ((1 - alpha) * eT[g] + alpha * excS[g]);
              }
              sim.stepHumanSubstep(st, eStep, { ...env, dt: subDt });
            }
          }
        }
      }

      if (meta.tripodMocap && W_TEACH2 && tripodPack) {
        const tm = meta.tripodMocap, D = tm.isFloorLink ? tripodFloorPack.data : tripodPack.data, ST = tm.ST;
        const c0 = Math.floor(tm.cur), c1 = Math.min(tm.end, c0 + 1), cf = tm.cur - c0;
        const a = c0 * ST, b = c1 * ST;
        const yRef = D[a + 2 * L.NJ + 10] * (1 - cf) + D[b + 2 * L.NJ + 10] * cf;
        let q0x = D[a + L.NJ], q0y = D[a + L.NJ + 1], q0z = D[a + L.NJ + 2], q0w = D[a + L.NJ + 3];
        let q1x = D[b + L.NJ], q1y = D[b + L.NJ + 1], q1z = D[b + L.NJ + 2], q1w = D[b + L.NJ + 3];
        if (q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w < 0) { q1x = -q1x; q1y = -q1y; q1z = -q1z; q1w = -q1w; }
        let qx = q0x * (1 - cf) + q1x * cf, qy = q0y * (1 - cf) + q1y * cf, qz = q0z * (1 - cf) + q1z * cf, qw = q0w * (1 - cf) + q1w * cf;
        const qn = Math.hypot(qx, qy, qz, qw) || 1; qx /= qn; qy /= qn; qz /= qn; qw /= qn;
        const oriCos = st.R_w[3] * (2 * (qx * qy + qw * qz)) + st.R_w[4] * (1 - 2 * (qx * qx + qz * qz)) + st.R_w[5] * (2 * (qy * qz - qw * qx));
        const stScale = st.mb ? Math.max(0.4, st.mb[st.mbLayout.MB_HEAD + MB_H.STATURE]) : 1.0;
        const stW = st.mb ? st.mb[st.mbLayout.MB_HEAD + MB_H.WEIGHT] : body.weight;
        const dh = Math.abs(st.pos[1] - yRef * stScale);
        const isUp = tm.isFloorLink
          ? (Math.abs(st.pos[1] / stScale - tm.endH) < 0.16 && oriCos > 0.74 && st.pos[1] > 0.34 * stScale)
          : (st.pos[1] > 0.80 * stScale && st.R_w[4] > 0.88);
        const tt = Math.max(0, Math.min(1, 1 - Math.max(0, 1 - oriCos) / 0.28)) * Math.max(0, Math.min(1, 1 - dh / (0.22 * stScale)));
        tm.cur = Math.min(tm.end, tm.cur + (isUp && tm.cur >= tm.end - 5.5 ? 0.12 : (0.015 + 0.075 * tt)));
        if (tm.isFloorLink && meta.makeTripodStand) {
          const leadFootF = (tm.slot % 2 === 0) ? st.footForceL : st.footForceR;
          const pF2 = st.palmForceL + st.palmForceR;
          if (tm.cur >= tm.end - 3.5 && st.pos[1] > 0.40 * stScale && st.R_w[4] > 0.82 && leadFootF > 0.25 * stW && pF2 < 0.12 * stW) tm.hold = (tm.hold || 0) + 1;
          else tm.hold = Math.max(0, (tm.hold || 0) - 1);
          if (tm.hold >= 6 || tm.cur >= tm.end - 0.5) { meta.tripodMocap = meta.makeTripodStand(tm.slot); faT.fill(0); }
        }
      } else if (meta.kneelMocap && W_TEACH3 && kneelPack) {
        const km = meta.kneelMocap, D = kneelPack.data, ST = km.ST;
        const c0 = Math.floor(km.cur), c1 = Math.min(km.end, c0 + 1), cf = km.cur - c0;
        const a = c0 * ST, b = c1 * ST;
        const yRef = D[a + 2 * L.NJ + 10] * (1 - cf) + D[b + 2 * L.NJ + 10] * cf;
        let q0x = D[a + L.NJ], q0y = D[a + L.NJ + 1], q0z = D[a + L.NJ + 2], q0w = D[a + L.NJ + 3];
        let q1x = D[b + L.NJ], q1y = D[b + L.NJ + 1], q1z = D[b + L.NJ + 2], q1w = D[b + L.NJ + 3];
        if (q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w < 0) { q1x = -q1x; q1y = -q1y; q1z = -q1z; q1w = -q1w; }
        let qx = q0x * (1 - cf) + q1x * cf, qy = q0y * (1 - cf) + q1y * cf, qz = q0z * (1 - cf) + q1z * cf, qw = q0w * (1 - cf) + q1w * cf;
        const qn = Math.hypot(qx, qy, qz, qw) || 1; qx /= qn; qy /= qn; qz /= qn; qw /= qn;
        const oriCos = st.R_w[3] * (2 * (qx * qy + qw * qz)) + st.R_w[4] * (1 - 2 * (qx * qx + qz * qz)) + st.R_w[5] * (2 * (qy * qz - qw * qx));
        const stScale = st.mb ? Math.max(0.4, st.mb[st.mbLayout.MB_HEAD + MB_H.STATURE]) : 1.0;
        const dh = Math.abs(st.pos[1] - yRef * stScale);
        const isUp = st.pos[1] > 0.80 * stScale && st.R_w[4] > 0.88;
        const tt = Math.max(0, Math.min(1, 1 - Math.max(0, 1 - oriCos) / 0.28)) * Math.max(0, Math.min(1, 1 - dh / (0.22 * stScale)));
        km.cur = Math.min(km.end, km.cur + (isUp && km.cur >= km.end - 5.5 ? 0.12 : (0.015 + 0.075 * tt)));
      } else if (meta.mocap && !meta.risePhase) {
        const mc = meta.mocap, D = (mc.pack || getupPack).data, ST = mc.ST;
        const c0 = Math.floor(mc.cur), c1 = Math.min(mc.end, c0 + 1), cf = mc.cur - c0;
        const a = c0 * ST, b = c1 * ST;
        const yRef = D[a + 2 * L.NJ + 10] * (1 - cf) + D[b + 2 * L.NJ + 10] * cf;
        let q0x = D[a + L.NJ], q0y = D[a + L.NJ + 1], q0z = D[a + L.NJ + 2], q0w = D[a + L.NJ + 3];
        let q1x = D[b + L.NJ], q1y = D[b + L.NJ + 1], q1z = D[b + L.NJ + 2], q1w = D[b + L.NJ + 3];
        if (q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w < 0) { q1x = -q1x; q1y = -q1y; q1z = -q1z; q1w = -q1w; }
        let qx = q0x * (1 - cf) + q1x * cf, qy = q0y * (1 - cf) + q1y * cf, qz = q0z * (1 - cf) + q1z * cf, qw = q0w * (1 - cf) + q1w * cf;
        const qn = Math.hypot(qx, qy, qz, qw) || 1; qx /= qn; qy /= qn; qz /= qn; qw /= qn;
        const oriCos = st.R_w[3] * (2 * (qx * qy + qw * qz)) + st.R_w[4] * (1 - 2 * (qx * qx + qz * qz)) + st.R_w[5] * (2 * (qy * qz - qw * qx));
        const stScale = st.mb ? Math.max(0.4, st.mb[st.mbLayout.MB_HEAD + MB_H.STATURE]) : 1.0;
        const stW = st.mb ? st.mb[st.mbLayout.MB_HEAD + MB_H.WEIGHT] : body.weight;
        const dhSigned = (st.pos[1] - yRef * stScale) / stScale;
        const isFloorLink = !!W_TEACH2;
        const dhLow = isFloorLink ? dhSigned : Math.min(0, dhSigned);
        const isUp = isFloorLink
          ? (Math.abs(st.pos[1] / stScale - mc.endH) < 0.16 && oriCos > 0.74 && st.pos[1] > 0.34 * stScale)
          : (st.pos[1] > 0.80 * stScale && st.R_w[4] > 0.88);
        const tt = Math.max(0, Math.min(1, 1 - Math.max(0, 1 - oriCos) / 0.28)) * Math.max(0, Math.min(1, 1 - Math.abs(dhLow) / 0.22));
        const aheadBoost = (!isFloorLink && dhSigned > 0.05) ? Math.min(0.45, dhSigned * 2.0) : 0.0;
        const stepCur = (!isFloorLink && isUp) ? Math.max(0.25, mc.end - mc.cur) : (0.006 + 0.072 * tt + aheadBoost);
        mc.cur = Math.min(mc.end, mc.cur + stepCur);
        const pit = Math.atan2(-st.R_w[5], st.R_w[4]);
        const palmF = st.palmForceL + st.palmForceR;
        const settledMinK = Math.max(180, (mc.end - (mc.start ?? mc.end)) * 10);
        const settledQuad = W_TEACH2 && k >= settledMinK && palmF > 0.09 * stW && st.pos[1] > 0.27 * stScale && pit > 0.90 && pit < 2.00;
        if (W_TEACH2 && mc.reachedAt == null && (mc.cur >= mc.end - 0.5 || settledQuad)) mc.reachedAt = k;
        if (W_TEACH2 && mc.reachedAt != null && k - mc.reachedAt >= 8) {
          if (meta.makeTripodMocap) {
            meta.tripodMocap = meta.makeTripodMocap(ep);
          } else {
            meta.risePhase = { stage: tripodMode ? 3 : 2, lead: mc.lead, goalQ: mc.goalQ };
          }
          faT.fill(0);
        }
      }
      const actorStEnd = st.mb ? Math.max(0.4, st.mb[st.mbLayout.MB_HEAD + MB_H.STATURE]) : body.stature;
      const actorStandYEnd = body.standPelvisY * (actorStEnd / body.stature);
      const stWEnd = st.mb ? st.mb[st.mbLayout.MB_HEAD + MB_H.WEIGHT] : body.weight;
      if (skill === 'standup') {
        const kLY = st.p_w[bKneeL * 3 + 1], kRY = st.p_w[bKneeR * 3 + 1];
        const fF = st.footForceL + st.footForceR, pF = st.palmForceL + st.palmForceR, oF = st.otherForce;
        if (oF > 0.25 * stWEnd && st.comVelWorld[1] > -0.25 && st.R_w[4] > 0.68 && st.pos[1] > 0.35 * actorStEnd && Math.max(kLY, kRY) < 0.18 * actorStEnd && fF < 0.20 * stWEnd && pF < 0.06 * stWEnd) tkTicks++;
      }
      if (skill === 'standup' && st.pos[1] > 0.86 * actorStandYEnd && st.R_w[4] > 0.88) stoodHold++;
      else stoodHold = Math.max(0, stoodHold - 1);
      if (record) {
        const tgtY = new Float32Array(L.NG);
        for (let g = 0; g < L.NG; g++) tgtY[g] = humanMuscleInverse(eAvg[g]);
        epObs.push(Float32Array.from(obsStudent));
        epTgt.push(tgtY);
      }
      totalTicks++;
      if (skill === 'standup' && stoodHold >= (W_TEACH2 ? 60 : 45)) break;

      if (skill === 'crawl') {
        if (st.pos[1] < 0.24 || st.p_w[teachSpec.key.head * 3 + 1] < 0.20) { fell = true; break; }
      } else if (skill === 'rise') {
        if (!Number.isFinite(st.pos[1]) || st.p_w[teachSpec.key.head * 3 + 1] < 0.24) { fell = true; break; }
      } else if (skill === 'standup') {
        if (!Number.isFinite(st.pos[1]) || st.pos[1] < -1 || st.pos[1] > 4) { fell = true; break; }
      } else {
        const minY = skill === 'stand' ? 0.55 * body.standPelvisY : 0.60 * body.standPelvisY;
        if ((st.pos[1] - groundAt) < minY || st.R_w[4] < 0.55) { fell = true; break; }
      }
    }
    if (skill === 'standup' && !fell) {
      const actorSt = st.mb ? Math.max(0.4, st.mb[st.mbLayout.MB_HEAD + MB_H.STATURE]) : body.stature;
      const actorStandY = body.standPelvisY * (actorSt / body.stature);
      // Only treat standup as survived if it actually reached quiet standing with zero double-knee tall-kneel!
      if (st.pos[1] < 0.84 * actorStandY || st.R_w[4] < 0.85 || tkTicks >= 12) fell = true;
    }
    if (record) {
      const keep = (skill === 'standup' && fell) ? 0 : (fell ? Math.max(0, epObs.length - 25) : epObs.length);
      for (let i = 0; i < keep; i++) { localObs.push(epObs[i]); localTgt.push(epTgt[i]); }
    }
    if (!fell) survived++;
  }

  const nSamples = localObs.length;
  const obsFlat = new Float32Array(nSamples * muscleSpec.OBS);
  const tgtFlat = new Float32Array(nSamples * muscleSpec.ACT);
  for (let i = 0; i < nSamples; i++) {
    obsFlat.set(localObs[i], i * muscleSpec.OBS);
    tgtFlat.set(localTgt[i], i * muscleSpec.ACT);
  }
  return { survived, eps: epEnd - epStart, totalTicks, nSamples, obsFlat, tgtFlat };
}

if (!isMainThread) {
  const ctx = await createRolloutContext(workerData.skill, workerData.teacherPath, workerData.teacher2Path, workerData.teacher3Path, workerData.teacher4Path, workerData.morphDr, workerData.tripodMode, workerData.getupTrials, workerData.rise2Trials, workerData.multiMocapSpecs, workerData.stateOnly);
  const res = runEpisodeSlice(
    ctx, workerData.epStart, workerData.epEnd, workerData.maxSteps,
    workerData.studentW, workerData.alphaStudent, workerData.record, workerData.roundSeed,
  );
  parentPort.postMessage(res, [res.obsFlat.buffer, res.tgtFlat.buffer]);
  process.exit(0);
}

// ---- Main thread ---------------------------------------------------------------------------------------------------
const args = process.argv.slice(2);
const opt = (f, d) => { const h = args.find((a) => a.startsWith(f + '=')); return h ? h.split('=')[1] : d; };
const skill = args.find((a) => !a.startsWith('--')) || 'walk';
const isActionSkill = ACTION_SKILLS.has(skill);
const teacherPath = path.resolve(ROOT, opt('--teacher', isActionSkill ? (skill === 'carry' ? 'js/models/human-motor-walk-muscle-weights.js' : 'js/models/human-motor-stand-muscle-weights.js') : `js/models/human-motor-${skill}-weights.js`));
const teacher2Opt = opt('--teacher2', null);
const teacher2Path = teacher2Opt ? path.resolve(ROOT, teacher2Opt) : null;
const teacher3Opt = opt('--teacher3', null);
const teacher3Path = teacher3Opt ? path.resolve(ROOT, teacher3Opt) : null;
const teacher4Opt = opt('--teacher4', null);
const teacher4Path = teacher4Opt ? path.resolve(ROOT, teacher4Opt) : null;
const morphDr = args.includes('--morph-dr');
const tripodMode = args.includes('--tripod');
const stateOnly = args.includes('--state-only');
const getupTrialsOpt = opt('--getup-trials', null);
const getupTrials = getupTrialsOpt ? getupTrialsOpt.split(',').map((s) => s.trim()).filter(Boolean) : null;
const rise2TrialsOpt = opt('--rise2-trials', null);
const rise2Trials = rise2TrialsOpt ? rise2TrialsOpt.split(',').map((s) => s.trim()).filter(Boolean) : null;
const multiMocapOpt = opt('--multi-mocap', null);
const multiMocapSpecs = multiMocapOpt ? multiMocapOpt.split(',').map((item) => {
  const [trial, rel] = item.split(':');
  return { trial: trial.trim(), path: path.resolve(ROOT, rel.trim()) };
}).filter((x) => x.trial && x.path) : null;
const outCkpt = path.resolve(ROOT, opt('--out-ckpt', `js/models/.human-motor-${skill}-muscle-init.ckpt.json`));
const outWeights = opt('--out-weights', null) ? path.resolve(ROOT, opt('--out-weights')) : null;
const nEpisodes = Number(opt('--episodes', 28));
const maxSteps = Number(opt('--steps', 260));
const epochs = Number(opt('--epochs', 160));
const daggerRounds = Number(opt('--rounds', 2));
const nWorkers = Math.max(1, Number(opt('--workers', Math.min(10, Math.max(1, os.cpus().length - 2)))));

const ctx = await createRolloutContext(skill, teacherPath, teacher2Path, teacher3Path, teacher4Path, morphDr, tripodMode, getupTrials, rise2Trials, multiMocapSpecs, stateOnly);
const { body, muscleSpec } = ctx;
const G = humanGymLayout(body, muscleSpec);
const randMain = makeRng(20261221);

const obsChunks = [];
const tgtChunks = [];
let totalSamples = 0;

async function collectRolloutsParallel(studentW, eps, alphaStudent, record, roundSeed) {
  const nw = Math.min(nWorkers, eps);
  if (nw <= 1) {
    const res = runEpisodeSlice(ctx, 0, eps, maxSteps, studentW, alphaStudent, record, roundSeed);
    if (record && res.nSamples > 0) {
      obsChunks.push(res.obsFlat); tgtChunks.push(res.tgtFlat); totalSamples += res.nSamples;
    }
    return { survived: res.survived, eps: res.eps, totalTicks: res.totalTicks };
  }
  const promises = [];
  for (let w = 0; w < nw; w++) {
    const epStart = Math.floor((w * eps) / nw);
    const epEnd = Math.floor(((w + 1) * eps) / nw);
    if (epEnd <= epStart) continue;
    promises.push(new Promise((resolve, reject) => {
      const worker = new Worker(THIS_FILE, {
        workerData: { skill, teacherPath, teacher2Path, teacher3Path, teacher4Path, morphDr, tripodMode, getupTrials, rise2Trials, multiMocapSpecs, stateOnly, epStart, epEnd, maxSteps, studentW, alphaStudent, record, roundSeed },
      });
      worker.once('message', resolve);
      worker.once('error', reject);
    }));
  }
  const results = await Promise.all(promises);
  let survived = 0, totalTicks = 0;
  for (const r of results) {
    survived += r.survived; totalTicks += r.totalTicks;
    if (record && r.nSamples > 0) {
      obsChunks.push(r.obsFlat); tgtChunks.push(r.tgtFlat); totalSamples += r.nSamples;
    }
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

X_mir = X_raw[:, obs_m] * obs_s
mean = 0.5 * (X_raw.mean(axis=0) + X_mir.mean(axis=0))
var = 0.5 * (((X_raw - mean) ** 2).mean(axis=0) + ((X_mir - mean) ** 2).mean(axis=0))
invstd = 1.0 / np.sqrt(np.maximum(var, 1e-4))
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
  let bestW = null, bestMean64 = null, bestVar64 = null, bestSurv = -1, bestTicks = -1;
  for (let round = 1; round <= daggerRounds; round++) {
    const t0 = performance.now();
    const alpha = round === 1 ? 0.0 : (daggerRounds === 2 ? 0.70 : Math.min(1.0, (round - 1) / (daggerRounds - 1)));
    const epCount = round === 1 ? nEpisodes : Math.ceil(nEpisodes * 0.65);
    const res = await collectRolloutsParallel(studentW, epCount, alpha, true, 20261221 + round * 10007);
    console.log(`Round ${round}/${daggerRounds} (${round === 1 ? 'teacher' : `blended DAgger alpha=${alpha.toFixed(2)}`}, ${nWorkers}w): ${res.survived}/${res.eps} survived, +${res.totalTicks} ticks (total ${totalSamples}) in ${((performance.now() - t0) / 1000).toFixed(1)}s`);

    const X = new Float32Array(totalSamples * muscleSpec.OBS);
    const Y = new Float32Array(totalSamples * muscleSpec.ACT);
    let xOff = 0, yOff = 0;
    for (let i = 0; i < obsChunks.length; i++) {
      X.set(obsChunks[i], xOff); xOff += obsChunks[i].length;
      Y.set(tgtChunks[i], yOff); yOff += tgtChunks[i].length;
    }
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
    const pyOut = execFileSync('python3', ['-c', PY_FIT, tmpDir, String(round === 1 ? epochs : Math.round(epochs * 0.65))], { encoding: 'utf8' });
    process.stdout.write(pyOut);

    const wBuf = fs.readFileSync(path.join(tmpDir, 'actor_w.f32'));
    studentW = new Float32Array(wBuf.buffer.slice(wBuf.byteOffset, wBuf.byteOffset + wBuf.byteLength));
    const mBuf = fs.readFileSync(path.join(tmpDir, 'mean.f64'));
    mean64 = new Float64Array(mBuf.buffer.slice(mBuf.byteOffset, mBuf.byteOffset + mBuf.byteLength));
    const vBuf = fs.readFileSync(path.join(tmpDir, 'var.f64'));
    var64 = new Float64Array(vBuf.buffer.slice(vBuf.byteOffset, vBuf.byteOffset + vBuf.byteLength));
    const chk = await collectRolloutsParallel(studentW, 8, 1.0, false, 9912345 + round * 997);
    console.log(`  [Round ${round} pure-muscle C_MODE=0 check] ${chk.survived}/${chk.eps} survived full ${(maxSteps * 0.02).toFixed(1)}s (avg ${(chk.totalTicks / chk.eps * 0.02).toFixed(2)}s)`);
    if (chk.survived > bestSurv || (chk.survived === bestSurv && chk.totalTicks > bestTicks)) {
      bestSurv = chk.survived; bestTicks = chk.totalTicks;
      bestW = Float32Array.from(studentW); bestMean64 = Float64Array.from(mean64); bestVar64 = Float64Array.from(var64);
    }
  }
  if (bestW) { studentW = bestW; mean64 = bestMean64; var64 = bestVar64; }
  console.log(`Selected best pure-muscle C_MODE=0 student: ${bestSurv}/8 survived full ${(maxSteps * 0.02).toFixed(1)}s (avg ${(bestTicks / 8 * 0.02).toFixed(2)}s)`);

  const P = new Float32Array(G.P_TOTAL);
  P.set(studentW, 0);
  for (let k = 0; k < muscleSpec.ACT; k++) P[G.P_LOGSTD + k] = Math.log(0.18);
  const fill = (off, rows, cols, scale) => {
    const s = scale / Math.sqrt(cols);
    for (let i = 0; i < rows * cols; i++) {
      let u = 0; while (u < 1e-12) u = randMain();
      P[off + i] = Math.sqrt(-2 * Math.log(u)) * Math.cos(6.283185307 * randMain()) * s;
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
    obsCount: 5e6,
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
// Direct 299-muscle excitation weights (C_MODE=0) distilled from ${path.basename(teacherPath)} for skill "${skill}".
const DEV_WEIGHTS_B64 = '${b64}';
function decodeDevWeights(b64) {
  let bytes;
  if (typeof Buffer !== 'undefined') bytes = Uint8Array.from(Buffer.from(b64, 'base64'));
  else { const bin = atob(b64); bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); }
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2);
}
export const HUMAN_MOTOR_DIRECT_MUSCLE = true;
export const HUMAN_MOTOR_WEIGHTS = decodeDevWeights(DEV_WEIGHTS_B64);
`);
    console.log(`Wrote standalone direct-muscle weights: ${path.relative(ROOT, outWeights)}`);
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
