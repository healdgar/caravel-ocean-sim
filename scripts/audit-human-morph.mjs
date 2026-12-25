// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Deterministic CPU multi-genome audit for 406-obs musculoskeletal policies across 11 diverse morphologies
// (canonical neutral male, sailor, 6yo child, 10yo child, petite/heavy skirted females, elders in doublets,
// tall muscular soldier in jerkin, broad-skulled/tall-lean statistical outliers).
//   node scripts/audit-human-morph.mjs <ckpt.json> --task=stand|walk|run|sprint|crawl|brace|carry|emote|haul [--sec=4] [--speed=1.3]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHumanBody } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';
import { createMuscleTeacher } from '../js/human-muscle-teacher.js';
import { sampleFounderHumanGenome, expressHumanPhenotype } from '../js/human-genome.js';
import {
  MB_H, humanMorphedBodyLayout, neutralHumanBioInput, packHumanBioInput, bakeHumanMorphedBody,
} from '../js/human-body-morph.js';
import {
  HUMAN_TASK, humanPolicySpec, expandHumanPolicyObs, packHumanObservation, evaluateHumanPolicy, humanMuscleExcitation,
} from '../js/human-policy.js';
import { buildHumanActionPoses } from '../js/human-action-poses.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const ckptFile = args.find((a) => !a.startsWith('--'));
if (!ckptFile) { console.error('Usage: node scripts/audit-human-morph.mjs <ckpt.json> [--task=stand] [--sec=4] [--speed=1.3]'); process.exit(1); }
const str = (f, d) => { const h = args.find((a) => a.startsWith(f + '=')); return h ? h.split('=')[1] : d; };
const num = (f, d) => { const h = args.find((a) => a.startsWith(f + '=')); return h ? Number(h.split('=')[1]) : d; };

const taskArg = str('--task', 'stand');
const TASK_MAP = {
  stand: { id: HUMAN_TASK.STAND, speed: 0, crawl: false },
  brace: { id: HUMAN_TASK.STAND, speed: 0, crawl: false, actPose: 'brace_deck' },
  emote: { id: HUMAN_TASK.STAND, speed: 0, crawl: false, actPose: 'wave_a' },
  haul: { id: HUMAN_TASK.STAND, speed: 0, crawl: false, actPose: 'haul_pull', haulN: 80 },
  tiller: { id: HUMAN_TASK.STAND, speed: 0, crawl: false, actPose: 'tiller_stbd', tillerN: 60 },
  sword: { id: HUMAN_TASK.STAND, speed: 0, crawl: false, actPose: 'sword_guard' },
  walk: { id: HUMAN_TASK.WALK, speed: 1.35, crawl: false },
  carry: { id: HUMAN_TASK.WALK, speed: 0.90, crawl: false, actPose: 'carry_crate', carryN: 95 },
  run: { id: HUMAN_TASK.WALK, speed: 2.8, crawl: false },
  sprint: { id: HUMAN_TASK.WALK, speed: 5.0, crawl: false },
  crawl: { id: HUMAN_TASK.CRAWL, speed: 0.75, crawl: true },
};
const tInfo = TASK_MAP[taskArg] ?? TASK_MAP.stand;
const SEC = num('--sec', 4.0);
const BASE_SPEED = num('--speed', tInfo.speed);
const TICKS = Math.round(SEC * 50);

const bodyJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8'));
const padsJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/garment-pads.json'), 'utf8'));
const model = sim.calibrateHumanBody(buildHumanBody(bodyJson));
createMuscleTeacher(model);
const actionPoses = buildHumanActionPoses(model);
const B = humanMorphedBodyLayout(model);
const spec = humanPolicySpec(model, { directMuscle: true });

const ck = JSON.parse(fs.readFileSync(path.resolve(ROOT, ckptFile), 'utf8'));
const rawBuf = Buffer.from(ck.params, 'base64');
const rawP = new Float32Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength / 4);
let W;
if (rawP.length >= spec.WEIGHTS && rawP.length !== 383 && (ck.obsMean?.length ?? spec.OBS) === spec.OBS) {
  W = rawP.subarray(0, spec.WEIGHTS);
} else {
  const oldSpec = humanPolicySpec(model, { directMuscle: true, withSensors: true, withMorph: false });
  W = expandHumanPolicyObs(rawP.subarray(0, oldSpec.WEIGHTS), oldSpec, spec);
}

const mkPheno = (seed, sexXY, ageYears, nutrition, activity, patch = null) => {
  const g = sampleFounderHumanGenome('iberian_atlantic', seed, { sexXY });
  const p = expressHumanPhenotype(g, { ageYears, nutrition, activity });
  return patch ? { ...p, ...patch } : p;
};
const PROFILES = [
  { name: 'neutral-male', pheno: null, outfit: 'bare' },
  { name: 'sailor-male', pheno: mkPheno(11, true, 28, 1.0, 0.75), outfit: 'sailor-male' },
  { name: 'child-6yo', pheno: mkPheno(101, true, 6.0, 0.95, 0.65), outfit: 'bare' },
  { name: 'child-10yo', pheno: mkPheno(102, false, 10.0, 0.98, 0.70), outfit: 'villager-female' },
  { name: 'petite-fem-sk', pheno: mkPheno(202, false, 24.0, 0.90, 0.55, { statureScale: 0.90 }), outfit: 'villager-female' },
  { name: 'heavy-fem-sk', pheno: mkPheno(205, false, 38.0, 1.15, 0.35, { adiposity: 0.90 }), outfit: 'villager-female' },
  { name: 'elder-72-dbl', pheno: mkPheno(303, true, 72.0, 1.08, 0.25, { adiposity: 0.85 }), outfit: 'captain' },
  { name: 'elder-82-fem', pheno: mkPheno(309, false, 82.0, 0.88, 0.20), outfit: 'villager-female' },
  { name: 'soldier-122kg', pheno: mkPheno(404, true, 32.0, 1.08, 0.95, { statureScale: 1.13, muscleMass: 0.95, claviculaWidth: 0.80 }), outfit: 'soldier' },
  { name: 'outlier-skull', pheno: mkPheno(505, true, 40.0, 1.0, 0.6, { cephalicIndex: 0.95, faceHeight: 0.85, mandibleBreadth: 0.90, statureScale: 1.08 }), outfit: 'merchant' },
  { name: 'outlier-lean', pheno: mkPheno(606, false, 20.0, 0.78, 0.90, { statureScale: 1.12, adiposity: 0.05, muscleMass: 0.35 }), outfit: 'captain-female' },
];

const obs = new Float32Array(spec.OBS);
const act = new Float32Array(spec.ACT);
const fa = new Float32Array(spec.ACT);
const exc = new Float64Array(model.layout.NG);

let passCount = 0;
console.log(`Audit ${path.basename(ckptFile)} (upd ${ck.updates ?? '?'}) task=${taskArg} sec=${SEC} baseSpeed=${BASE_SPEED}`);
for (const pr of PROFILES) {
  const pads = padsJson.outfits[pr.outfit] ?? padsJson.outfits.bare;
  const bio = pr.pheno ? packHumanBioInput(pr.pheno, pads) : neutralHumanBioInput();
  const mb = bakeHumanMorphedBody(model, bio);
  const st = sim.createHumanState(model, bio);
  const q0 = Float64Array.from(model.anatomicalPose);
  const standY = mb[B.MB_HEAD + MB_H.STAND_Y];
  const stature = mb[B.MB_HEAD + MB_H.STATURE];
  const mass = mb[B.MB_HEAD + MB_H.WEIGHT] / 9.80665;
  const froude = Math.sqrt(Math.max(0.4, stature));
  if (tInfo.crawl) {
    // Exact poseQuadruped from js/wgsl/human-gym.js
    const setJ = (name, val) => { const j = model.jointIndex(name); if (j >= 0) q0[j] = val; };
    q0.fill(0);
    setJ('thigh_l.flex', 1.45); setJ('thigh_r.flex', 1.45);
    setJ('calf_l.flex', 1.60); setJ('calf_r.flex', 1.60);
    setJ('foot_l.dorsiflex', -0.60); setJ('foot_r.dorsiflex', -0.60);
    setJ('upperarm_l.abduct', -1.30); setJ('upperarm_r.abduct', -1.30);
    setJ('upperarm_l.forward', 1.50); setJ('upperarm_r.forward', 1.50);
    setJ('lowerarm_l.flex', 0.08); setJ('lowerarm_r.flex', 0.08);
    setJ('radius_l.pronate', -0.35); setJ('radius_r.pronate', -0.35);
    setJ('hand_l.flex', -1.35); setJ('hand_r.flex', -1.35);
    const p = 1.65;
    sim.resetHumanState(st, { q: q0, quat: [Math.sin(p / 2), 0, 0, Math.cos(p / 2)] });
  } else {
    q0[model.jointIndex('upperarm_l.abduct')] += mb[B.MB_HEAD + MB_H.ARM_ABD_DELTA];
    q0[model.jointIndex('upperarm_r.abduct')] += mb[B.MB_HEAD + MB_H.ARM_ABD_DELTA];
    sim.resetHumanState(st, { q: q0 });
  }
  st.pos[1] += 0.0005;
  sim.kinematics(st);
  const quadPose = tInfo.crawl ? { q: Float64Array.from(q0), up: [0, Math.cos(1.65), -Math.sin(1.65)], stepsLeft: 0 } : null;
  const actPoseObj = tInfo.actPose ? actionPoses[tInfo.actPose] : null;
  const cmdPose = quadPose ?? (actPoseObj ? { q: actPoseObj.q, up: actPoseObj.up, stepsLeft: 0 } : null);
  const mRat = mb[B.MB_HEAD + MB_H.MASS_RATIO];
  const env = tInfo.carryN
    ? { handForceL: [0, -0.5 * tInfo.carryN * mRat, 0], handForceR: [0, -0.5 * tInfo.carryN * mRat, 0] }
    : tInfo.haulN
      ? { handForceL: [0, 0.16 * tInfo.haulN * mRat, 0.47 * tInfo.haulN * mRat], handForceR: [0, 0.16 * tInfo.haulN * mRat, 0.47 * tInfo.haulN * mRat] }
      : tInfo.tillerN
        ? { handForceL: [-0.5 * tInfo.tillerN * mRat, 0, 0], handForceR: [-0.5 * tInfo.tillerN * mRat, 0, 0] }
        : undefined;

  let fellTick = -1, minY = 99, maxSelfArm = 0, sumVz = 0, sumUp = 0;
  const cmdSpeed = BASE_SPEED * froude;
  for (let t = 0; t < TICKS; t++) {
    packHumanObservation(spec, st, {
      task: tInfo.id,
      goalX: 0,
      goalZ: tInfo.id === HUMAN_TASK.STAND ? null : st.pos[2] + 50,
      speed: cmdSpeed,
      pose: cmdPose,
    }, obs);
    evaluateHumanPolicy(spec, obs, W, act);
    for (let k = 0; k < spec.ACT; k++) {
      // Direct 299-muscle mode (C_MODE=0) has zero extra action low-pass filter (fa = clamp(act, -1.15, 1.15));
      // biological muscle activation dynamics (15 ms / 50 ms) is the filter.
      exc[k] = humanMuscleExcitation(act[k]);
    }
    sim.stepHumanControl(st, exc, { maxIter: 4, env });
    const yNorm = st.pos[1] / standY;
    if (yNorm < minY) minY = yNorm;
    const up = st.R_w[4];
    sumUp += up;
    sumVz += st.v0[5];
    const sa = st.selfArmForce / mb[B.MB_HEAD + MB_H.WEIGHT];
    if (sa > maxSelfArm) maxSelfArm = sa;
    if (!tInfo.crawl && fellTick < 0 && (st.pos[1] < 0.55 * standY || up < 0.35)) fellTick = t + 1;
    if (tInfo.crawl && fellTick < 0 && st.pos[1] < 0.14 * stature) fellTick = t + 1;
  }
  const distZ = st.pos[2];
  const avgSpeed = distZ / SEC;
  const ok = fellTick < 0 && (!tInfo.crawl || distZ > 0.6 * froude);
  if (ok) passCount++;
  console.log(
    `  ${pr.name.padEnd(14)} ${mass.toFixed(1).padStart(5)}kg st=${stature.toFixed(2)} | ` +
    `${ok ? 'PASS' : `FAIL@${fellTick < 0 ? 'dist' : fellTick}`.padEnd(9)} ` +
    `dz=${distZ.toFixed(2).padStart(5)}m v=${avgSpeed.toFixed(2)}/${cmdSpeed.toFixed(2)} ` +
    `minY=${minY.toFixed(2)} up=${(sumUp / TICKS).toFixed(2)} selfArmMax=${maxSelfArm.toFixed(2)}W`
  );
}
console.log(`TOTAL: ${passCount}/${PROFILES.length} passed`);
