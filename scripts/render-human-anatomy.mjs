// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// High-resolution 3D WebGL2 anatomical renderer for Waterworld's musculoskeletal human body:
//   - All 202 real BodyParts3D medical MRI bones (528k triangles, exact physics-frame segment skinning)
//   - All 807 live bone-wrapped muscle & ligament lines rendered as 3D fusiform anatomical bellies + ivory tendons,
//     scaled by physiological cross-sectional area (fmax) and glowing live by muscle excitation.
//   - Dual synchronized camera split-screen: 3/4 Perspective Follow (left) + Head-On Front Follow (right).
//
// Usage:
//   node scripts/render-human-anatomy.mjs walk --weights=js/models/human-motor-walk-weights.js --speed=1.2 --seconds=7 --out=/path/to/out
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
import { buildHumanBody, HB_LS, HB_PS } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';
import { createCraniofacialState, stepCraniofacial } from '../js/human-craniofacial.js';
import { createMuscleTeacher, stepHumanControlTeacher } from '../js/human-muscle-teacher.js';
import {
  humanPolicySpec, packHumanObservation, evaluateHumanPolicy,
  humanJointTarget, humanStiffness, humanMuscleExcitation, HUMAN_TASK, HUMAN_TASK_NAMES,
} from '../js/human-policy.js';
import { solveHumanRisePoses } from '../js/human-rise-poses.js';
import { packHumanGetupLibrary, humanPoseStride } from '../js/human-pose-library.js';
import { sampleFounderHumanGenome, expressHumanPhenotype } from '../js/human-genome.js';
import {
  MB_H, humanMorphedBodyLayout, neutralHumanBioInput, packHumanBioInput, bakeHumanMorphedBody,
  canonDimorphPointJs, humanOsteologyMorphPointJs, humanSoftTissueMorphPointJs, humanMorphPackZJs, humanMorphPackWJs,
} from '../js/human-body-morph.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (f, d) => (args.find((a) => a.startsWith(f + '=')) || '').split('=')[1] || d;

const taskName = args.find((a) => !a.startsWith('--')) || 'walk';
const task = (taskName === 'run' || taskName === 'sprint') ? HUMAN_TASK_NAMES.indexOf('walk') : HUMAN_TASK_NAMES.indexOf(taskName);
const seconds = Number(opt('--seconds', 7));
const speed = Number(opt('--speed', taskName === 'crawl' ? 0.45 : 1.2));
const startPose = opt('--start', taskName === 'crawl' || taskName === 'rise' ? 'quad' : (taskName === 'standup' ? 'prone' : 'stand'));
const turnDeg = Number(opt('--turn', 0));
const turnAt = Number(opt('--turn-at', -1));
const turn2Deg = Number(opt('--turn2', 0));
const closeupMode = args.includes('--closeup');
const chainMode = opt('--chain', '');
const profileName = opt('--profile', 'neutral');
const outBase = path.resolve(ROOT, opt('--out', `captures/human_anatomy_${taskName}`)).replace(/\.mp4$/i, '');
const defaultSkel = fs.existsSync(path.join(ROOT, 'assets/crew/human-body/skeleton-phys-206.bin'))
  ? path.join(ROOT, 'assets/crew/human-body/skeleton-phys-206.bin')
  : '/Users/alexwall/.gemini/antigravity/brain/462e7af4-2172-4338-9e28-07774eef61aa/scratch/skeleton-phys-206.bin';
const skelBinPath = path.resolve(ROOT, opt('--skeleton', defaultSkel));
const cranioPath = path.join(ROOT, 'assets/crew/human-body/craniofacial-male.json');
const cranioSpec = fs.existsSync(cranioPath) ? JSON.parse(fs.readFileSync(cranioPath, 'utf8')) : null;

if (!fs.existsSync(skelBinPath)) {
  throw new Error(`Missing physics-frame 206-bone mesh at ${skelBinPath}`);
}

const body = sim.calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8'))));
const padsJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/garment-pads.json'), 'utf8'));
const mkPheno = (seed, sexXY, ageYears, nutrition, activity, patch = null) => {
  const g = sampleFounderHumanGenome('iberian_atlantic', seed, { sexXY });
  const p = expressHumanPhenotype(g, { ageYears, nutrition, activity });
  return patch ? { ...p, ...patch } : p;
};
const MORPH_PROFILES = {
  neutral: { pheno: null, outfit: 'bare' },
  'child-6yo': { pheno: mkPheno(101, true, 6.0, 0.95, 0.65), outfit: 'bare' },
  'child-10yo': { pheno: mkPheno(102, false, 10.0, 0.98, 0.70), outfit: 'villager-female' },
  'petite-female': { pheno: mkPheno(202, false, 24.0, 0.90, 0.55, { statureScale: 0.90 }), outfit: 'villager-female' },
  'heavy-female': { pheno: mkPheno(205, false, 38.0, 1.15, 0.35, { adiposity: 0.90 }), outfit: 'villager-female' },
  'heavy-elder': { pheno: mkPheno(303, true, 72.0, 1.08, 0.25, { adiposity: 0.85 }), outfit: 'captain' },
  'tall-soldier': { pheno: mkPheno(404, true, 32.0, 1.08, 0.95, { statureScale: 1.13, muscleMass: 0.95, claviculaWidth: 0.80 }), outfit: 'soldier' },
};
const prof = MORPH_PROFILES[profileName] ?? MORPH_PROFILES.neutral;
const bio = prof.pheno ? packHumanBioInput(prof.pheno, padsJson.outfits[prof.outfit] ?? padsJson.outfits.bare) : neutralHumanBioInput();
const B = humanMorphedBodyLayout(body);
const mb = bakeHumanMorphedBody(body, bio);
const actorStature = mb[B.MB_HEAD + MB_H.STATURE];
const actorMassKg = mb[B.MB_HEAD + MB_H.MASS];
const actorFroude = Math.sqrt(Math.max(0.4, actorStature));
const isMorphed = profileName !== 'neutral';

const loadAnyWeights = async (wPath) => {
  const mSpec406 = humanPolicySpec(body, { directMuscle: true, withSensors: true, withMorph: true });
  const mSpec383 = humanPolicySpec(body, { directMuscle: true, withSensors: true, withMorph: false });
  const mSpec359 = humanPolicySpec(body, { directMuscle: true, withSensors: false, withMorph: false });
  const pSpec406 = humanPolicySpec(body, { directMuscle: false, withSensors: true, withMorph: true });
  const pSpec383 = humanPolicySpec(body, { directMuscle: false, withSensors: true, withMorph: false });
  const pSpec359 = humanPolicySpec(body, { directMuscle: false, withSensors: false, withMorph: false });
  let W_RAW, dm = false;
  if (wPath.endsWith('.json')) {
    const ck = JSON.parse(fs.readFileSync(wPath, 'utf8'));
    dm = !!ck.directMuscle;
    const raw = Buffer.from(ck.params, 'base64');
    const allF32 = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength >> 2);
    const oLen = ck.obsMean?.length ?? 406;
    const sp = dm
      ? (oLen === mSpec359.OBS ? mSpec359 : (oLen === mSpec383.OBS ? mSpec383 : mSpec406))
      : (oLen === pSpec359.OBS ? pSpec359 : (oLen === pSpec383.OBS ? pSpec383 : pSpec406));
    return { W: Float32Array.from(allF32.subarray(0, sp.WEIGHTS)), spec: sp, directMuscle: dm };
  }
  const mod = await import(`${pathToFileURL(wPath).href}?t=${Date.now()}`);
  W_RAW = mod.HUMAN_MOTOR_WEIGHTS;
  dm = !!mod.HUMAN_MOTOR_DIRECT_MUSCLE || W_RAW.length === mSpec406.WEIGHTS || W_RAW.length === mSpec383.WEIGHTS || W_RAW.length === mSpec359.WEIGHTS;
  const wm = dm ? W_RAW.length === mSpec406.WEIGHTS : W_RAW.length === pSpec406.WEIGHTS;
  const ws = dm ? W_RAW.length !== mSpec359.WEIGHTS : W_RAW.length !== pSpec359.WEIGHTS;
  return { W: W_RAW, spec: humanPolicySpec(body, { directMuscle: dm, withSensors: ws, withMorph: wm }), directMuscle: dm };
};
const loadedMain = await loadAnyWeights(path.resolve(ROOT, opt('--weights', 'js/models/human-motor-walk-weights.js')));
const W = loadedMain.W, spec = loadedMain.spec, directMuscle = loadedMain.directMuscle;
const loaded2 = opt('--weights2', '') ? await loadAnyWeights(path.resolve(ROOT, opt('--weights2', ''))) : null;
const loaded3 = opt('--weights3', '') ? await loadAnyWeights(path.resolve(ROOT, opt('--weights3', ''))) : null;
const loaded4 = opt('--weights4', '') ? await loadAnyWeights(path.resolve(ROOT, opt('--weights4', ''))) : null;
const teacher = createMuscleTeacher(body);
const L = body.layout, M = body.data;
const NSEG = body.json.segments.length;
const NSEG_TOTAL = cranioSpec ? (NSEG + 3) : NSEG;
const J = (name) => body.joints.findIndex((j) => j.name === name);
const headSegIdx = cranioSpec ? cranioSpec.headSegmentIndex : 8;
const headBodyIdx = body.segBody[headSegIdx];

// Continuous Layer-1 Osteology + Layer-2 Cartilage morph evaluators shared with js/human-body-morph.js & js/wgsl/human-morph.js
const { evalBone, evalCartilage } = (() => {
  const stScale = Math.max(0.45, Math.min(1.35, bio[0] > 0.01 ? bio[0] : 1.0));
  const female = bio[32] < 0.5;
  const spareZ = humanMorphPackZJs(0, female);
  const spareW = humanMorphPackWJs(Math.max(0, Math.min(1, bio[33])), Math.max(0, Math.min(1, bio[34])), false);
  const pTmp = [0, 0, 0], qTmp = [0, 0, 0];
  // BodyParts3D head eye center sits at [0, 1.6075, 0.0578] vs human-morph.js canonical skin avatar [0, 1.6480, 0.0720];
  // shift craniofacial cartilage points into canonical eye-relative space before Layer-2 nose/ear cartilage morphing!
  const eyeDy = female ? (1.5738 - 1.6075 * 0.955) : (1.6480 - 1.6075);
  const eyeDz = female ? (0.0688 - 0.0578 * 0.955) : (0.0720 - 0.0578);
  const evalBoneFn = (px, py, pz, dst) => {
    canonDimorphPointJs(px, py, pz, female, pTmp);
    humanOsteologyMorphPointJs(pTmp[0], pTmp[1], pTmp[2], spareZ, spareW, bio, dst);
    dst[0] *= stScale; dst[1] *= stScale; dst[2] *= stScale;
    return dst;
  };
  const evalCartFn = (px, py, pz, dst) => {
    canonDimorphPointJs(px, py, pz, female, pTmp);
    humanOsteologyMorphPointJs(pTmp[0], pTmp[1], pTmp[2], spareZ, spareW, bio, qTmp);
    // Apply Layer-2 cartilage/pinna morphing (pediatric button-nose retraction, alar width, ear scale) in eye-aligned space
    humanSoftTissueMorphPointJs(qTmp[0], qTmp[1] + eyeDy, qTmp[2] + eyeDz, pTmp[0], pTmp[1] + eyeDy, pTmp[2] + eyeDz, spareZ, spareW, bio, dst);
    dst[1] -= eyeDy; dst[2] -= eyeDz;
    dst[0] *= stScale; dst[1] *= stScale; dst[2] *= stScale;
    return dst;
  };
  return { evalBone: evalBoneFn, evalCartilage: evalCartFn };
})();
const segCenW = body.json.segments.map((s) => s.centre);
const segCenM = segCenW.map((c) => (isMorphed ? evalBone(c[0], c[1], c[2], [0, 0, 0]) : c.slice()));
const cranioPivW = new Map();
const cranioPivM = new Map();
if (cranioSpec && isMorphed) {
  const hcW = segCenW[headSegIdx], hcM = segCenM[headSegIdx];
  for (const key of ['jaw', 'eye_l', 'eye_r']) {
    const seg = cranioSpec.segments[key];
    const pw0 = [hcW[0] + seg.pivotHeadLocal[0], hcW[1] + seg.pivotHeadLocal[1], hcW[2] + seg.pivotHeadLocal[2]];
    const pm0 = evalBone(pw0[0], pw0[1], pw0[2], [0, 0, 0]);
    cranioPivW.set(seg.index, pw0);
    cranioPivM.set(seg.index, pm0);
    seg.pivotHeadLocal = [pm0[0] - hcM[0], pm0[1] - hcM[1], pm0[2] - hcM[2]];
  }
  for (const cm of cranioSpec.muscles) {
    cm.radius_mm *= Math.pow(actorStature, 0.85);
    for (const pt of cm.points) {
      const baseW = pt.seg < NSEG ? segCenW[pt.seg] : cranioPivW.get(pt.seg);
      const baseM = pt.seg < NSEG ? segCenM[pt.seg] : cranioPivM.get(pt.seg);
      const mPt = evalBone(baseW[0] + pt.p[0], baseW[1] + pt.p[1], baseW[2] + pt.p[2], [0, 0, 0]);
      pt.p = [mPt[0] - baseM[0], mPt[1] - baseM[1], mPt[2] - baseM[2]];
    }
  }
}
const cfState = cranioSpec ? createCraniofacialState(cranioSpec) : null;

// 1. Run exact CPU physics rollout & record 25 fps keyframes (segment transforms + live muscle polylines + activations).
const effSpeed = (task === 6 || task === 1) ? speed * actorFroude : 0;
console.log(`Simulating ${seconds}s of ${taskName} [profile=${profileName}, ${actorMassKg.toFixed(1)}kg, st=${actorStature.toFixed(2)}, cmd=${effSpeed.toFixed(2)} m/s, ${directMuscle ? 'pure 299-muscle C_MODE=0' : 'pose-teacher'}, OBS=${spec.OBS}]...`);
const st = sim.createHumanState(body, bio);
const q = Float64Array.from(body.anatomicalPose);
if (startPose === 'stand') {
  q[J('upperarm_l.abduct')] += mb[B.MB_HEAD + MB_H.ARM_ABD_DELTA];
  q[J('upperarm_r.abduct')] += mb[B.MB_HEAD + MB_H.ARM_ABD_DELTA];
}
const both = (n, v) => { q[J(n.replace('*', 'l'))] = v; q[J(n.replace('*', 'r'))] = v; };
let initPitch = 0, initRoll = 0, initV0 = null;
if (startPose === 'quad') {
  q.fill(0); initPitch = 1.65;
  both('thigh_*.flex', 1.45); both('calf_*.flex', 1.60); both('foot_*.dorsiflex', -0.55);
  both('upperarm_*.abduct', -1.30); both('upperarm_*.forward', 1.50); both('lowerarm_*.flex', 0.08); both('radius_*.pronate', 0.0); both('hand_*.flex', -1.25);
} else if (startPose === 'side') {
  q.fill(0); initPitch = -0.55; initRoll = 1.28;
  both('thigh_*.flex', 0.72); both('calf_*.flex', 0.90); both('foot_*.dorsiflex', -0.15);
  both('upperarm_*.abduct', -1.00); both('upperarm_*.forward', 0.55); both('lowerarm_*.flex', 0.70);
} else if (startPose === 'prone') {
  q.fill(0); initPitch = 1.54;
  both('thigh_*.twist', 0.18); both('thigh_*.abduct', -0.05);
  both('calf_*.flex', 0.12); both('foot_*.dorsiflex', -0.40);
  both('upperarm_*.abduct', -0.75); both('upperarm_*.forward', 0.45); both('upperarm_*.twist', -0.15);
  both('lowerarm_*.flex', 1.35); both('radius_*.pronate', 0.45); both('hand_*.flex', -0.90);
} else if (startPose === 'supine') {
  q.fill(0); initPitch = -1.52;
  both('thigh_*.twist', 0.18); both('thigh_*.abduct', -0.08);
  both('calf_*.flex', 0.25); both('foot_*.dorsiflex', -0.15);
  both('clavicle_*.protract', 0.08);
  both('upperarm_*.abduct', -1.25); both('upperarm_*.forward', -0.06); both('upperarm_*.twist', 0.12);
  both('lowerarm_*.flex', 0.25); both('radius_*.pronate', 0.35); both('hand_*.flex', 0.0);
} else if (startPose === 'sit') {
  q.fill(0); initPitch = -0.22;
  both('thigh_*.flex', 1.85); both('thigh_*.abduct', -0.24); both('thigh_*.twist', 0.20);
  both('calf_*.flex', 1.25); both('foot_*.dorsiflex', 0.15);
  q[J('spine_01.flex')] = 0.14; q[J('spine_02.flex')] = 0.12; q[J('spine_03.flex')] = 0.08;
  both('upperarm_*.abduct', -1.10); both('upperarm_*.forward', -0.10);
  both('lowerarm_*.flex', 0.30); both('radius_*.pronate', 0.25); both('hand_*.flex', -1.00);
} else if (startPose === 'crouch') {
  const d = 0.75;
  both('calf_*.flex', 0.10 + d * 1.95); both('thigh_*.flex', 0.05 + d * 1.75); both('foot_*.dorsiflex', Math.min(0.42, 0.05 + d * 0.45));
  q[J('spine_01.flex')] = d * 0.12; q[J('spine_02.flex')] = d * 0.12; both('upperarm_*.forward', d * 0.9);
  initPitch = 0.27;
} else if (startPose === 'fall') {
  const d = 0.08;
  both('calf_*.flex', 0.10 + d * 1.95); both('thigh_*.flex', 0.05 + d * 1.75);
  initPitch = 0.85;
  initV0 = [1.6, 0, 0, 0, 0, 0.75];
}
const risePack = chainMode ? solveHumanRisePoses(body) : null;
let chainState = null;
if (chainMode === 'prone2kneel' || chainMode === 'supine2kneel' || chainMode === 'prone2stand' || chainMode === 'supine2stand' || chainMode === 'prone1hand2sprint' || chainMode === 'supine1hand2sprint' || chainMode === 'proneTripod2sprint' || chainMode === 'supineTripod2sprint') {
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/mocap/human-pose-library.json'), 'utf8'));
  const rawBuf = fs.readFileSync(path.join(ROOT, 'assets/mocap/human-pose-library.bin'));
  const raw = new Float32Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength >> 2);
  const isSup = chainMode === 'supine2kneel' || chainMode === 'supine2stand' || chainMode === 'supine1hand2sprint' || chainMode === 'supineTripod2sprint';
  const trial = opt('--trial', isSup ? '114_11' : '140_01');
  const getup = packHumanGetupLibrary(meta, raw, body, { trials: [trial], floorOnly: true });
  const ST = humanPoseStride(L.NJ), D = getup.data;
  const kth = getup.nStarts - getup.nClips; // clip 0 (unmirrored)
  const fOff = Math.max(0, Number(opt('--frame-offset', 0)));
  const idx0 = D[kth * ST + 2 * L.NJ + 12] | 0, left0 = D[idx0 * ST + 2 * L.NJ + 11] | 0;
  const idx = Math.min(idx0 + left0, idx0 + fOff), end = idx0 + left0, endH = D[end * ST + 2 * L.NJ + 10];
  const a0 = idx * ST;
  for (let j = 0; j < L.NJ; j++) q[j] = D[a0 + j];
  sim.resetHumanState(st, { q, quat: [D[a0 + L.NJ], D[a0 + L.NJ + 1], D[a0 + L.NJ + 2], D[a0 + L.NJ + 3]] });
  if (!args.includes('--zero-init-v')) {
    for (let j = 0; j < L.NJ; j++) st.qd[j] = Math.max(-10, Math.min(10, D[a0 + L.NJ + 4 + j]));
    for (let c = 0; c < 6; c++) st.v0[c] = D[a0 + 2 * L.NJ + 4 + c];
  }
  sim.kinematics(st);
  let D2 = null, cur2 = 0, end2 = 0, endH2 = body.standPelvisY;
  let D3 = null, cur3 = 0, end3 = 0, endH3 = body.standPelvisY;
  if (chainMode === 'proneTripod2sprint' || chainMode === 'supineTripod2sprint') {
    const rise2Trial = opt('--rise2-trial', null);
    const clipSlot = rise2Trial ? (args.includes('--rise2-mirror') ? 1 : 0) : (isSup ? 2 : 4);
    const getStarts = (pack) => {
      const s = [];
      for (let k = pack.nStarts - pack.nClips; k < pack.nStarts; k++) s.push(pack.data[k * ST + 2 * L.NJ + 12] | 0);
      return s.sort((a, b) => a - b);
    };
    if (loaded4 && !rise2Trial) {
      // 3-link 1-hand tripod: Link 2 = quad->S2 (tripodFloorOnly), Link 3 = S2->stand (tripodOnly from S2!), Link 4 = pure-muscle sprint!
      const tf = packHumanGetupLibrary(null, null, body, { tripodFloorOnly: true });
      const ts = packHumanGetupLibrary(null, null, body, { tripodOnly: true });
      D2 = tf.data;
      const cs2 = getStarts(tf);
      cur2 = cs2[Math.min(clipSlot, cs2.length - 1)];
      end2 = cur2 + (D2[cur2 * ST + 2 * L.NJ + 11] | 0);
      endH2 = D2[end2 * ST + 2 * L.NJ + 10];
      D3 = ts.data;
      const cs3 = getStarts(ts);
      const s0 = cs3[Math.min(clipSlot, cs3.length - 1)];
      const s4Off = clipSlot < 2 ? 7 : 8;
      cur3 = s0 + s4Off;
      end3 = s0 + (D3[s0 * ST + 2 * L.NJ + 11] | 0);
      endH3 = D3[end3 * ST + 2 * L.NJ + 10];
    } else {
      const trip = rise2Trial
        ? packHumanGetupLibrary(meta, raw, body, { trials: [rise2Trial], riseOnly: true })
        : packHumanGetupLibrary(null, null, body, { tripodOnly: true });
      D2 = trip.data;
      const clipStarts = getStarts(trip);
      cur2 = clipStarts[Math.min(clipSlot, clipStarts.length - 1)];
      end2 = cur2 + (D2[cur2 * ST + 2 * L.NJ + 11] | 0);
      endH2 = D2[end2 * ST + 2 * L.NJ + 10];
    }
  }
  chainState = {
    kind: chainMode, D, ST, cur: idx, end, endH, D2, cur2, end2, endH2, D3, cur3, end3, endH3, reachedAt: -1, link2At: -1, link3At: -1, link4At: -1, kneelHold: 0, hkHold: 0, stoodHold: 0, sprintAt: -1, sprintCmd: null, stage: 4,
    qRef: new Float64Array(L.NJ),
    bKL: body.segBody[body.json.segments.findIndex((s) => s.name === 'calf_l')],
    bKR: body.segBody[body.json.segments.findIndex((s) => s.name === 'calf_r')],
    bFL: body.segBody[body.json.segments.findIndex((s) => s.name === 'foot_l')],
  };
} else if (chainMode === 'mocap2stand' || chainMode === 'mocap2sprint') {
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/mocap/human-pose-library.json'), 'utf8'));
  const rawBuf = fs.readFileSync(path.join(ROOT, 'assets/mocap/human-pose-library.bin'));
  const raw = new Float32Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength >> 2);
  const trial = opt('--trial', '140_03');
  const getup = packHumanGetupLibrary(meta, raw, body, { trials: [trial], floorOnly: false });
  const ST = humanPoseStride(L.NJ), D = getup.data;
  const kth = getup.nStarts - getup.nClips; // clip 0 (unmirrored)
  const fOff = Math.max(0, Number(opt('--frame-offset', 0)));
  const idx0 = D[kth * ST + 2 * L.NJ + 12] | 0, left0 = D[idx0 * ST + 2 * L.NJ + 11] | 0;
  const idx = Math.min(idx0 + left0, idx0 + fOff), end = idx0 + left0, endH = D[end * ST + 2 * L.NJ + 10];
  const a0 = idx * ST;
  for (let j = 0; j < L.NJ; j++) q[j] = D[a0 + j];
  sim.resetHumanState(st, { q, quat: [D[a0 + L.NJ], D[a0 + L.NJ + 1], D[a0 + L.NJ + 2], D[a0 + L.NJ + 3]] });
  if (!args.includes('--zero-init-v')) {
    for (let j = 0; j < L.NJ; j++) st.qd[j] = Math.max(-10, Math.min(10, D[a0 + L.NJ + 4 + j]));
    for (let c = 0; c < 6; c++) st.v0[c] = D[a0 + 2 * L.NJ + 4 + c];
  }
  sim.kinematics(st);
  chainState = { kind: chainMode, D, ST, cur: idx, end, endH, stoodHold: 0, sprintAt: -1, sprintCmd: null, qRef: new Float64Array(L.NJ) };
} else if (chainMode === 'standup2sprint') {
  sim.resetHumanState(st, { q, pitch: initPitch, roll: initRoll, yaw: 0 });
  if (initV0) for (let i = 0; i < 6; i++) st.v0[i] = initV0[i];
  sim.kinematics(st);
  chainState = { kind: chainMode, stoodHold: 0, sprintAt: -1, sprintCmd: null };
} else if (chainMode === 'halfkneel2stand') {
  const w3 = risePack.stages[3];
  sim.resetHumanState(st, { q: w3.q, pitch: w3.pitch, roll: 0, yaw: 0 });
  sim.kinematics(st);
  chainState = { kind: chainMode, stage: 4, handoffAt: 65, bKL: body.segBody[body.json.segments.findIndex((s) => s.name === 'calf_l')], bKR: body.segBody[body.json.segments.findIndex((s) => s.name === 'calf_r')] };
} else {
  sim.resetHumanState(st, { q, pitch: initPitch, roll: initRoll, yaw: 0 });
  if (initV0) for (let i = 0; i < 6; i++) st.v0[i] = initV0[i];
  sim.kinematics(st);
}
const fwd = task === 1 ? [st.R_w[1], st.R_w[7]] : [st.R_w[2], st.R_w[8]];
const fn0 = Math.hypot(fwd[0], fwd[1]) || 1;
fwd[0] /= fn0; fwd[1] /= fn0;
const turnRad = turnDeg * Math.PI / 180;
const gdir = [fwd[0] * Math.cos(turnRad) - fwd[1] * Math.sin(turnRad), fwd[0] * Math.sin(turnRad) + fwd[1] * Math.cos(turnRad)];
const hasGoal = task === 0 || task === 1 || task === 6;
const cmd = { task, goalX: hasGoal ? gdir[0] * 30 : null, goalZ: hasGoal ? gdir[1] * 30 : null, speed: effSpeed };
const qQuadRender = new Float64Array(L.NJ);
for (const sd of ['l', 'r']) {
  qQuadRender[J(`thigh_${sd}.flex`)] = 1.45; qQuadRender[J(`calf_${sd}.flex`)] = 1.60; qQuadRender[J(`foot_${sd}.dorsiflex`)] = -0.55;
  qQuadRender[J(`upperarm_${sd}.abduct`)] = -1.30; qQuadRender[J(`upperarm_${sd}.forward`)] = 1.50; qQuadRender[J(`lowerarm_${sd}.flex`)] = 0.08;
  qQuadRender[J(`radius_${sd}.pronate`)] = 0.0; qQuadRender[J(`hand_${sd}.flex`)] = -1.25;
}
const jAbdLR = J('upperarm_l.abduct'), jAbdRR = J('upperarm_r.abduct');
const armAbdDeltaRender = mb[B.MB_HEAD + MB_H.ARM_ABD_DELTA];
const stepPoseTeacher = (sp, ob, wt, ac, faBuf, isFirst, isStandup) => {
  evaluateHumanPolicy(sp, ob, wt, ac);
  for (let j = 0; j < sp.ACT; j++) faBuf[j] = 0.65 * Math.max(-1.15, Math.min(1.15, ac[j])) + 0.35 * (isFirst ? 0 : faBuf[j]);
  const suQB = isStandup ? Math.max(0, Math.min(1, (0.84 - ob[2]) / 0.42)) : 0;
  for (let j = 0; j < L.NJ; j++) {
    let c = sp.ref[j] + ((j === jAbdLR || j === jAbdRR) ? armAbdDeltaRender : 0);
    if (suQB > 0) c = c * (1 - suQB) + qQuadRender[j] * suQB;
    const f = Math.max(-1, Math.min(1, faBuf[j]));
    target[j] = c + (f >= 0 ? f * (sp.hi[j] - c) : f * (c - sp.lo[j]));
  }
  stepHumanControlTeacher(teacher, st, target, { stiffness: humanStiffness(faBuf[sp.ACT_STIFF]) }, { maxIter: 4 });
};
if (task === 1) {
  cmd.pose = { q: qQuadRender, up: [0, Math.cos(1.65), -Math.sin(1.65)], stepsLeft: 0 };
} else if (task === 2 || task === 3) {
  cmd.pose = { q: Float64Array.from(body.anatomicalPose), up: [0, 1, 0], stepsLeft: 0 };
}

const obs = new Float32Array(spec.OBS), act = new Float32Array(spec.ACT), fa = new Float32Array(spec.ACT);
const target = new Float64Array(L.NJ), excVec = new Float32Array(L.NG);
const totalTicks = Math.round(seconds / sim.HB_CONTROL_DT); // 50 Hz
const strideTick = 2; // 25 fps crisp video

// Precompute muscle line metadata (radius from fmax PCSA, ligament flag, group index, point count)
const lineMeta = [];
let totalPts = 0;
for (let m = 0; m < L.NM; m++) {
  const o = L.M_LINE + m * HB_LS;
  const g = M[o] | 0, fmax = isMorphed ? mb[B.MB_LINE + m * 4] : M[o + 1], np = M[o + 5] | 0, p0 = M[o + 6] | 0, lig = M[o + 10] === 0;
  // Physiological cross-sectional area scales linearly with fmax -> anatomical belly radius scales with sqrt(fmax).
  const rad = lig ? 0.0022 * actorStature : Math.max(0.0020, Math.min(0.0175, 0.00058 * Math.sqrt(Math.max(8, fmax))));
  lineMeta.push({ g, cfIdx: -1, np, p0, lig: lig ? 1 : 0, rad });
  totalPts += np;
}
// Pre-morph body muscle attachment points via the exact Layer-1 osteology field so bellies fit morphed bones cleanly
const morphedPtLocal = new Float32Array(L.NP * 3);
{
  const tmp = [0, 0, 0];
  for (let i = 0; i < L.NP; i++) {
    const po = L.M_PT + i * HB_PS;
    const b = M[po] | 0, lx = M[po + 1], ly = M[po + 2], lz = M[po + 3];
    if (!isMorphed) {
      morphedPtLocal[i * 3] = lx; morphedPtLocal[i * 3 + 1] = ly; morphedPtLocal[i * 3 + 2] = lz;
    } else {
      const si = body.bodies[b].seg;
      const cw = segCenW[si], cm = segCenM[si];
      evalBone(cw[0] + lx, cw[1] + ly, cw[2] + lz, tmp);
      morphedPtLocal[i * 3] = tmp[0] - cm[0]; morphedPtLocal[i * 3 + 1] = tmp[1] - cm[1]; morphedPtLocal[i * 3 + 2] = tmp[2] - cm[2];
    }
  }
}
if (cranioSpec) {
  for (let i = 0; i < cranioSpec.muscles.length; i++) {
    const cm = cranioSpec.muscles[i];
    lineMeta.push({ g: -1, cfIdx: i, np: cm.points.length, p0: -1, lig: 0, rad: cm.radius_mm * 0.001 });
    totalPts += cm.points.length;
  }
}

const frames = [];
let turned = false;
const pw = new Float64Array(3);
const worldPt = (b, lx, ly, lz) => {
  const R = st.R_w, r = b * 9;
  pw[0] = st.p_w[b * 3] + R[r] * lx + R[r + 1] * ly + R[r + 2] * lz;
  pw[1] = st.p_w[b * 3 + 1] + R[r + 3] * lx + R[r + 4] * ly + R[r + 5] * lz;
  pw[2] = st.p_w[b * 3 + 2] + R[r + 6] * lx + R[r + 7] * ly + R[r + 8] * lz;
  return pw;
};
const segPt = (mats, segIdx, p3) => {
  const o = segIdx * 16;
  pw[0] = mats[o + 12] + mats[o + 0] * p3[0] + mats[o + 4] * p3[1] + mats[o + 8] * p3[2];
  pw[1] = mats[o + 13] + mats[o + 1] * p3[0] + mats[o + 5] * p3[1] + mats[o + 9] * p3[2];
  pw[2] = mats[o + 14] + mats[o + 2] * p3[0] + mats[o + 6] * p3[1] + mats[o + 10] * p3[2];
  return pw;
};
const prevHeadR = new Float64Array(9);
for (let i = 0; i < 9; i++) prevHeadR[i] = st.R_w[headBodyIdx * 9 + i];
const curMats = new Float32Array(NSEG_TOTAL * 16);
const fillBodyMats = (out) => {
  const R = st.R_w;
  for (let si = 0; si < NSEG; si++) {
    const b = body.segBody[si], r = b * 9, o = si * 16;
    out[o + 0] = R[r + 0]; out[o + 1] = R[r + 3]; out[o + 2] = R[r + 6]; out[o + 3] = 0;
    out[o + 4] = R[r + 1]; out[o + 5] = R[r + 4]; out[o + 6] = R[r + 7]; out[o + 7] = 0;
    out[o + 8] = R[r + 2]; out[o + 9] = R[r + 5]; out[o + 10] = R[r + 8]; out[o + 11] = 0;
    out[o + 12] = st.p_w[b * 3]; out[o + 13] = st.p_w[b * 3 + 1]; out[o + 14] = st.p_w[b * 3 + 2]; out[o + 15] = 1;
  }
};

const obs2 = loaded2 ? new Float32Array(loaded2.spec.OBS) : null;
const act2 = loaded2 ? new Float32Array(loaded2.spec.ACT) : null;
const obs3 = loaded3 ? new Float32Array(loaded3.spec.OBS) : null;
const act3 = loaded3 ? new Float32Array(loaded3.spec.ACT) : null;
const obs4 = loaded4 ? new Float32Array(loaded4.spec.OBS) : null;
const act4 = loaded4 ? new Float32Array(loaded4.spec.ACT) : null;
for (let k = 0; k < totalTicks; k++) {
  if (chainState && (chainState.kind === 'proneTripod2sprint' || chainState.kind === 'supineTripod2sprint') && loaded2 && loaded3) {
    const cs = chainState;
    const stW = actorMassKg * 9.80665;
    const stepMocapLink = (D, cur, end, endH, sp, wt, ob, ac, isFirstTick) => {
      const ST = cs.ST, fLook = Math.min(end, cur + 0.75);
      const l0 = Math.floor(fLook), l1 = Math.min(end, l0 + 1), lf = fLook - l0;
      const a = l0 * ST, bb = l1 * ST;
      for (let j = 0; j < L.NJ; j++) cs.qRef[j] = D[a + j] * (1 - lf) + D[bb + j] * lf;
      let q0x = D[a + L.NJ], q0y = D[a + L.NJ + 1], q0z = D[a + L.NJ + 2], q0w = D[a + L.NJ + 3];
      let q1x = D[bb + L.NJ], q1y = D[bb + L.NJ + 1], q1z = D[bb + L.NJ + 2], q1w = D[bb + L.NJ + 3];
      if (q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w < 0) { q1x = -q1x; q1y = -q1y; q1z = -q1z; q1w = -q1w; }
      let qx = q0x * (1 - lf) + q1x * lf, qy = q0y * (1 - lf) + q1y * lf, qz = q0z * (1 - lf) + q1z * lf, qw = q0w * (1 - lf) + q1w * lf;
      const qn = Math.hypot(qx, qy, qz, qw) || 1; qx /= qn; qy /= qn; qz /= qn; qw /= qn;
      const gRef = [2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx)];
      packHumanObservation(sp, st, { task: HUMAN_TASK.STANDUP, goalX: null, goalZ: null, speed: 0, pose: { q: cs.qRef, up: gRef, stepsLeft: 100 } }, ob);
      ob[sp.O_TIME] = 1.0;
      evaluateHumanPolicy(sp, ob, wt, ac);
      for (let j = 0; j < sp.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, ac[j])) + 0.35 * (isFirstTick ? 0 : fa[j]);
      for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(sp, j, Math.max(-1, Math.min(1, fa[j])), cs.qRef);
      const stiff = Math.max(0.40, Math.min(2.80, 1.60 + 1.00 * fa[sp.ACT_STIFF]));
      stepHumanControlTeacher(teacher, st, target, { stiffness: stiff }, { maxIter: 4 });
      const c0 = Math.floor(cur), c1 = Math.min(end, c0 + 1), cf = cur - c0;
      const ca = c0 * ST, cb = c1 * ST;
      const yRef = D[ca + 2 * L.NJ + 10] * (1 - cf) + D[cb + 2 * L.NJ + 10] * cf;
      let r0x = D[ca + L.NJ], r0y = D[ca + L.NJ + 1], r0z = D[ca + L.NJ + 2], r0w = D[ca + L.NJ + 3];
      let r1x = D[cb + L.NJ], r1y = D[cb + L.NJ + 1], r1z = D[cb + L.NJ + 2], r1w = D[cb + L.NJ + 3];
      if (r0x * r1x + r0y * r1y + r0z * r1z + r0w * r1w < 0) { r1x = -r1x; r1y = -r1y; r1z = -r1z; r1w = -r1w; }
      let rx = r0x * (1 - cf) + r1x * cf, ry = r0y * (1 - cf) + r1y * cf, rz = r0z * (1 - cf) + r1z * cf, rw = r0w * (1 - cf) + r1w * cf;
      const rn = Math.hypot(rx, ry, rz, rw) || 1; rx /= rn; ry /= rn; rz /= rn; rw /= rn;
      const oriCos = st.R_w[3] * (2 * (rx * ry + rw * rz)) + st.R_w[4] * (1 - 2 * (rx * rx + rz * rz)) + st.R_w[5] * (2 * (ry * rz - rw * rx));
      const dh = Math.abs(st.pos[1] - yRef);
      const isUp = endH < 0.80 * actorStature
        ? (Math.abs(st.pos[1] - endH) < 0.16 * actorStature && oriCos > 0.74 && st.pos[1] > 0.34 * actorStature)
        : (st.pos[1] > 0.88 * actorStature && st.R_w[4] > 0.90);
      const tt = Math.max(0, Math.min(1, 1 - Math.max(0, 1 - oriCos) / 0.28)) * Math.max(0, Math.min(1, 1 - dh / 0.22));
      return Math.min(end, cur + (isUp && cur >= end - 5.5 ? 0.12 : (0.015 + 0.075 * tt)));
    };
    if (cs.link2At < 0) {
      cs.cur = stepMocapLink(cs.D, cs.cur, cs.end, cs.endH, spec, W, obs, act, k === 0);
      const pit = Math.atan2(-st.R_w[5], st.R_w[4]), pF = st.palmForceL + st.palmForceR;
      if (cs.reachedAt < 0 && (cs.cur >= cs.end - 0.5 || (k >= 180 && pF > 70 && st.pos[1] > 0.27 && pit > 0.90 && pit < 2.00))) cs.reachedAt = k;
      if (cs.reachedAt >= 0 && k - cs.reachedAt >= 6) { cs.link2At = k; fa.fill(0); console.log(`  [${cs.kind}] quad at t=${(k * 0.02).toFixed(2)}s (y=${st.pos[1].toFixed(2)}, pF=${pF.toFixed(0)}N) -> Link 2 (1-hand tripod single-knee climb!)`); }
    } else if (loaded4 && cs.D3 && cs.link3At < 0) {
      cs.cur2 = stepMocapLink(cs.D2, cs.cur2, cs.end2, cs.endH2, loaded2.spec, loaded2.W, obs2, act2, k === cs.link2At + 1);
      const pF2 = st.palmForceL + st.palmForceR;
      const atS4 = cs.cur2 >= cs.end2 - 3.5 && st.pos[1] > 0.40 * actorStature && st.R_w[4] > 0.82 && st.footForceL > 0.25 * stW && pF2 < 0.12 * stW;
      if (atS4) cs.hkHold++; else cs.hkHold = Math.max(0, cs.hkHold - 1);
      if (cs.hkHold >= 6 || cs.cur2 >= cs.end2 - 0.5) {
        cs.link3At = k; fa.fill(0);
        console.log(`  [${cs.kind}] 1-hand S4 balanced half-kneel at t=${(k * 0.02).toFixed(2)}s (y=${st.pos[1].toFixed(2)}, up=${st.R_w[4].toFixed(2)}, fL=${st.footForceL.toFixed(0)}N, pF=${pF2.toFixed(0)}N) -> Link 3 (S4->stand!)`);
      }
    } else if (cs.sprintAt < 0) {
      const use3 = !!(loaded4 && cs.D3);
      if (use3) cs.cur3 = stepMocapLink(cs.D3, cs.cur3, cs.end3, cs.endH3, loaded3.spec, loaded3.W, obs3, act3, k === cs.link3At + 1);
      else cs.cur2 = stepMocapLink(cs.D2, cs.cur2, cs.end2, cs.endH2, loaded2.spec, loaded2.W, obs2, act2, k === cs.link2At + 1);
      const curNow = use3 ? cs.cur3 : cs.cur2, endNow = use3 ? cs.end3 : cs.end2;
      const spd = Math.hypot(st.comVelWorld[0], st.comVelWorld[2]);
      const otherF = st.palmForceL + st.palmForceR + st.otherForce;
      if (curNow >= endNow - 4.5 && st.pos[1] > 0.88 * actorStature && st.R_w[4] > 0.92 && spd < 0.45 && otherF < 0.06 * stW) cs.stoodHold++;
      else cs.stoodHold = Math.max(0, cs.stoodHold - 1);
      if (cs.stoodHold >= 14) {
        cs.sprintAt = k;
        const fx = st.R_w[2], fz = st.R_w[8], fn = Math.hypot(fx, fz) || 1;
        cs.sprintCmd = { task: HUMAN_TASK.WALK, goalX: st.pos[0] + (fx / fn) * 60, goalZ: st.pos[2] + (fz / fn) * 60, speed: Number(opt('--sprint-speed', 4.5)) * actorFroude };
        cmd.goalX = cs.sprintCmd.goalX; cmd.goalZ = cs.sprintCmd.goalZ;
        console.log(`  [${cs.kind}] stood cleanly at t=${(k * 0.02).toFixed(2)}s (y=${st.pos[1].toFixed(2)}, up=${st.R_w[4].toFixed(2)}) -> pure 299-muscle sprint @ ${cs.sprintCmd.speed.toFixed(1)} m/s!`);
      }
    } else {
      const spL = loaded4 && cs.D3 ? loaded4 : loaded3;
      const obS = loaded4 && cs.D3 ? obs4 : obs3;
      const acS = loaded4 && cs.D3 ? act4 : act3;
      packHumanObservation(spL.spec, st, cs.sprintCmd, obS);
      evaluateHumanPolicy(spL.spec, obS, spL.W, acS);
      for (let g = 0; g < L.NG; g++) excVec[g] = humanMuscleExcitation(Math.max(-1.15, Math.min(1.15, acS[g])));
      sim.stepHumanControl(st, excVec, { maxIter: 4 });
    }
  } else if (chainState && (chainState.kind === 'prone1hand2sprint' || chainState.kind === 'supine1hand2sprint') && loaded2 && loaded3 && loaded4) {
    const cs = chainState;
    const stW = actorMassKg * 9.80665;
    if (cs.link2At < 0) {
      // Link 1: Supine/Prone -> Hands & Knees
      const D = cs.D, ST = cs.ST, fLook = Math.min(cs.end, cs.cur + 0.75);
      const l0 = Math.floor(fLook), l1 = Math.min(cs.end, l0 + 1), lf = fLook - l0;
      const a = l0 * ST, bb = l1 * ST;
      for (let j = 0; j < L.NJ; j++) cs.qRef[j] = D[a + j] * (1 - lf) + D[bb + j] * lf;
      let q0x = D[a + L.NJ], q0y = D[a + L.NJ + 1], q0z = D[a + L.NJ + 2], q0w = D[a + L.NJ + 3];
      let q1x = D[bb + L.NJ], q1y = D[bb + L.NJ + 1], q1z = D[bb + L.NJ + 2], q1w = D[bb + L.NJ + 3];
      if (q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w < 0) { q1x = -q1x; q1y = -q1y; q1z = -q1z; q1w = -q1w; }
      let qx = q0x * (1 - lf) + q1x * lf, qy = q0y * (1 - lf) + q1y * lf, qz = q0z * (1 - lf) + q1z * lf, qw = q0w * (1 - lf) + q1w * lf;
      const qn = Math.hypot(qx, qy, qz, qw) || 1; qx /= qn; qy /= qn; qz /= qn; qw /= qn;
      const gRef = [2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx)];
      packHumanObservation(spec, st, { task: HUMAN_TASK.STANDUP, goalX: null, goalZ: null, speed: 0, pose: { q: cs.qRef, up: gRef, stepsLeft: 100 } }, obs);
      obs[spec.O_TIME] = 1.0;
      evaluateHumanPolicy(spec, obs, W, act);
      for (let j = 0; j < spec.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act[j])) + 0.35 * (k === 0 ? 0 : fa[j]);
      for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(spec, j, Math.max(-1, Math.min(1, fa[j])), cs.qRef);
      const stiff = Math.max(0.40, Math.min(2.80, 1.60 + 1.00 * fa[spec.ACT_STIFF]));
      stepHumanControlTeacher(teacher, st, target, { stiffness: stiff }, { maxIter: 4 });
      const c0 = Math.floor(cs.cur), c1 = Math.min(cs.end, c0 + 1), cf = cs.cur - c0;
      const ca = c0 * ST, cb = c1 * ST;
      const yRef = D[ca + 2 * L.NJ + 10] * (1 - cf) + D[cb + 2 * L.NJ + 10] * cf;
      let r0x = D[ca + L.NJ], r0y = D[ca + L.NJ + 1], r0z = D[ca + L.NJ + 2], r0w = D[ca + L.NJ + 3];
      let r1x = D[cb + L.NJ], r1y = D[cb + L.NJ + 1], r1z = D[cb + L.NJ + 2], r1w = D[cb + L.NJ + 3];
      if (r0x * r1x + r0y * r1y + r0z * r1z + r0w * r1w < 0) { r1x = -r1x; r1y = -r1y; r1z = -r1z; r1w = -r1w; }
      let rx = r0x * (1 - cf) + r1x * cf, ry = r0y * (1 - cf) + r1y * cf, rz = r0z * (1 - cf) + r1z * cf, rw = r0w * (1 - cf) + r1w * cf;
      const rn = Math.hypot(rx, ry, rz, rw) || 1; rx /= rn; ry /= rn; rz /= rn; rw /= rn;
      const oriCos = st.R_w[3] * (2 * (rx * ry + rw * rz)) + st.R_w[4] * (1 - 2 * (rx * rx + rz * rz)) + st.R_w[5] * (2 * (ry * rz - rw * rx));
      const dh = Math.abs(st.pos[1] - yRef);
      const isUp = Math.abs(st.pos[1] - cs.endH) < 0.16 && oriCos > 0.74 && st.pos[1] > 0.34;
      const tt = Math.max(0, Math.min(1, 1 - Math.max(0, 1 - oriCos) / 0.28)) * Math.max(0, Math.min(1, 1 - dh / 0.22));
      cs.cur = Math.min(cs.end, cs.cur + (isUp && cs.cur >= cs.end - 5.5 ? 0.12 : (0.015 + 0.075 * tt)));
      const pit = Math.atan2(-st.R_w[5], st.R_w[4]), pF = st.palmForceL + st.palmForceR;
      if (cs.reachedAt < 0 && (cs.cur >= cs.end - 0.5 || (k >= 180 && pF > 70 && st.pos[1] > 0.27 && pit > 0.90 && pit < 2.00))) cs.reachedAt = k;
      if (cs.reachedAt >= 0 && k - cs.reachedAt >= 8) { cs.link2At = k; fa.fill(0); console.log(`  [${cs.kind}] quad at t=${(k * 0.02).toFixed(2)}s -> Link 2 (1-hand single-knee climb)`); }
    } else if (cs.link3At < 0) {
      // Link 2: Hands & Knees -> 1-Hand Grounded Single-Knee Tripod Climb -> Balanced W3 Half-Kneel
      const k2 = k - cs.link2At - 1, wGoal = risePack.stages[3];
      packHumanObservation(loaded2.spec, st, { task: HUMAN_TASK.RISE, goalX: null, goalZ: null, speed: 0, pose: { q: wGoal.q, up: wGoal.up, stepsLeft: 0 } }, obs2);
      evaluateHumanPolicy(loaded2.spec, obs2, loaded2.W, act2);
      for (let j = 0; j < loaded2.spec.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act2[j])) + 0.35 * (k2 === 0 ? 0 : fa[j]);
      for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(loaded2.spec, j, Math.max(-1, Math.min(1, fa[j])), null);
      stepHumanControlTeacher(teacher, st, target, { stiffness: humanStiffness(fa[loaded2.spec.ACT_STIFF]) }, { maxIter: 4 });
      const kLY = st.p_w[cs.bKL * 3 + 1], kRY = st.p_w[cs.bKR * 3 + 1], pF = st.palmForceL + st.palmForceR;
      const comD = Math.hypot(st.comWorld[0] - st.p_w[cs.bFL * 3], st.comWorld[2] - st.p_w[cs.bFL * 3 + 2]) / actorStature;
      const atHK = st.R_w[4] > 0.85 && st.pos[1] > 0.42 * actorStature && kLY > 0.35 * actorStature && kRY < 0.16 * actorStature && st.footForceL > 0.10 * stW && pF < 0.06 * stW && comD < 0.18;
      if (atHK) cs.hkHold++; else cs.hkHold = 0;
      if (cs.hkHold >= 8) { cs.link3At = k; fa.fill(0); console.log(`  [${cs.kind}] half-kneel at t=${(k * 0.02).toFixed(2)}s (y=${st.pos[1].toFixed(2)}, comD=${comD.toFixed(2)}) -> Link 3 (stand)`); }
    } else if (cs.sprintAt < 0) {
      // Link 3: Balanced W3 Half-Kneel -> Upright Standing
      const k3 = k - cs.link3At - 1;
      const kLY = st.p_w[cs.bKL * 3 + 1], kRY = st.p_w[cs.bKR * 3 + 1];
      const footF = st.footForceL + st.footForceR, otherF = st.palmForceL + st.palmForceR + st.otherForce;
      if (cs.stage === 4 && kLY > risePack.thresholds.kneesClearedMinY * actorStature && kRY > risePack.thresholds.kneesClearedMinY * actorStature && footF > 0.65 * stW && otherF < 0.08 * stW && st.R_w[4] > 0.75) cs.stage = 5;
      const gPose = cs.stage >= 5 ? { q: body.anatomicalPose, up: [0, 1, 0], stepsLeft: 0 } : { q: risePack.stages[cs.stage].q, up: risePack.stages[cs.stage].up, stepsLeft: 0 };
      packHumanObservation(loaded3.spec, st, { task: HUMAN_TASK.RISE, goalX: null, goalZ: null, speed: 0, pose: gPose }, obs3);
      evaluateHumanPolicy(loaded3.spec, obs3, loaded3.W, act3);
      for (let j = 0; j < loaded3.spec.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act3[j])) + 0.35 * (k3 === 0 ? 0 : fa[j]);
      for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(loaded3.spec, j, Math.max(-1, Math.min(1, fa[j])), null);
      stepHumanControlTeacher(teacher, st, target, { stiffness: humanStiffness(fa[loaded3.spec.ACT_STIFF]) }, { maxIter: 4 });
      const spd = Math.hypot(st.comVelWorld[0], st.comVelWorld[2]);
      if (st.pos[1] > 0.88 * actorStature && st.R_w[4] > 0.92 && spd < 0.50 && otherF < 0.06 * stW) cs.stoodHold++; else cs.stoodHold = Math.max(0, cs.stoodHold - 1);
      if (cs.stoodHold >= 12) {
        cs.sprintAt = k;
        const fx = st.R_w[2], fz = st.R_w[8], fn = Math.hypot(fx, fz) || 1;
        cs.sprintCmd = { task: HUMAN_TASK.WALK, goalX: st.pos[0] + (fx / fn) * 60, goalZ: st.pos[2] + (fz / fn) * 60, speed: Number(opt('--sprint-speed', 6.0)) * actorFroude };
        cmd.goalX = cs.sprintCmd.goalX; cmd.goalZ = cs.sprintCmd.goalZ;
        console.log(`  [${cs.kind}] stood cleanly at t=${(k * 0.02).toFixed(2)}s (y=${st.pos[1].toFixed(2)}, up=${st.R_w[4].toFixed(2)}) -> pure 299-muscle sprint!`);
      }
    } else {
      // Phase 4: Pure 299-muscle C_MODE=0 explosive sprint!
      packHumanObservation(loaded4.spec, st, cs.sprintCmd, obs4);
      evaluateHumanPolicy(loaded4.spec, obs4, loaded4.W, act4);
      for (let g = 0; g < L.NG; g++) excVec[g] = humanMuscleExcitation(Math.max(-1.15, Math.min(1.15, act4[g])));
      sim.stepHumanControl(st, excVec, { maxIter: 4 });
    }
  } else if (chainState && (chainState.kind === 'prone2kneel' || chainState.kind === 'supine2kneel' || chainState.kind === 'prone2stand' || chainState.kind === 'supine2stand') && loaded2) {
    const cs = chainState;
    const isFull4 = (cs.kind === 'prone2stand' || cs.kind === 'supine2stand') && !!loaded4;
    const isFull3 = (cs.kind === 'prone2stand' || cs.kind === 'supine2stand') && !loaded4;
    const stW = actorMassKg * 9.80665;
    if (cs.link2At < 0) {
      const D = cs.D, ST = cs.ST, fLook = Math.min(cs.end, cs.cur + 0.75);
      const l0 = Math.floor(fLook), l1 = Math.min(cs.end, l0 + 1), lf = fLook - l0;
      const a = l0 * ST, bb = l1 * ST;
      for (let j = 0; j < L.NJ; j++) cs.qRef[j] = D[a + j] * (1 - lf) + D[bb + j] * lf;
      let q0x = D[a + L.NJ], q0y = D[a + L.NJ + 1], q0z = D[a + L.NJ + 2], q0w = D[a + L.NJ + 3];
      let q1x = D[bb + L.NJ], q1y = D[bb + L.NJ + 1], q1z = D[bb + L.NJ + 2], q1w = D[bb + L.NJ + 3];
      if (q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w < 0) { q1x = -q1x; q1y = -q1y; q1z = -q1z; q1w = -q1w; }
      let qx = q0x * (1 - lf) + q1x * lf, qy = q0y * (1 - lf) + q1y * lf, qz = q0z * (1 - lf) + q1z * lf, qw = q0w * (1 - lf) + q1w * lf;
      const qn = Math.hypot(qx, qy, qz, qw) || 1; qx /= qn; qy /= qn; qz /= qn; qw /= qn;
      const gRef = [2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx)];
      packHumanObservation(spec, st, { task: HUMAN_TASK.STANDUP, goalX: null, goalZ: null, speed: 0, pose: { q: cs.qRef, up: gRef, stepsLeft: 100 } }, obs);
      obs[spec.O_TIME] = 1.0;
      evaluateHumanPolicy(spec, obs, W, act);
      for (let j = 0; j < spec.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act[j])) + 0.35 * (k === 0 ? 0 : fa[j]);
      for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(spec, j, Math.max(-1, Math.min(1, fa[j])), cs.qRef);
      const stiff = Math.max(0.40, Math.min(2.80, 1.60 + 1.00 * fa[spec.ACT_STIFF]));
      stepHumanControlTeacher(teacher, st, target, { stiffness: stiff }, { maxIter: 4 });
      const c0 = Math.floor(cs.cur), c1 = Math.min(cs.end, c0 + 1), cf = cs.cur - c0;
      const ca = c0 * ST, cb = c1 * ST;
      const yRef = D[ca + 2 * L.NJ + 10] * (1 - cf) + D[cb + 2 * L.NJ + 10] * cf;
      let r0x = D[ca + L.NJ], r0y = D[ca + L.NJ + 1], r0z = D[ca + L.NJ + 2], r0w = D[ca + L.NJ + 3];
      let r1x = D[cb + L.NJ], r1y = D[cb + L.NJ + 1], r1z = D[cb + L.NJ + 2], r1w = D[cb + L.NJ + 3];
      if (r0x * r1x + r0y * r1y + r0z * r1z + r0w * r1w < 0) { r1x = -r1x; r1y = -r1y; r1z = -r1z; r1w = -r1w; }
      let rx = r0x * (1 - cf) + r1x * cf, ry = r0y * (1 - cf) + r1y * cf, rz = r0z * (1 - cf) + r1z * cf, rw = r0w * (1 - cf) + r1w * cf;
      const rn = Math.hypot(rx, ry, rz, rw) || 1; rx /= rn; ry /= rn; rz /= rn; rw /= rn;
      const oriCos = st.R_w[3] * (2 * (rx * ry + rw * rz)) + st.R_w[4] * (1 - 2 * (rx * rx + rz * rz)) + st.R_w[5] * (2 * (ry * rz - rw * rx));
      const dh = Math.abs(st.pos[1] - yRef);
      const isUp = Math.abs(st.pos[1] - cs.endH) < 0.16 && oriCos > 0.74 && st.pos[1] > 0.34;
      const tt = Math.max(0, Math.min(1, 1 - Math.max(0, 1 - oriCos) / 0.28)) * Math.max(0, Math.min(1, 1 - dh / 0.22));
      cs.cur = Math.min(cs.end, cs.cur + (isUp && cs.cur >= cs.end - 5.5 ? 0.12 : (0.015 + 0.075 * tt)));
      const pit = Math.atan2(-st.R_w[5], st.R_w[4]), pF = st.palmForceL + st.palmForceR;
      if (cs.reachedAt < 0 && (cs.cur >= cs.end - 0.5 || (k >= 180 && pF > 70 && st.pos[1] > 0.27 && pit > 0.90 && pit < 2.00))) cs.reachedAt = k;
      if (cs.reachedAt >= 0 && k - cs.reachedAt >= 8) { cs.link2At = k; fa.fill(0); }
    } else if (isFull4 && cs.link3At < 0) {
      // Link 2: Quad -> Tall Kneel W2
      const k2 = k - cs.link2At - 1, wGoal = risePack.stages[2];
      packHumanObservation(loaded2.spec, st, { task: HUMAN_TASK.RISE, goalX: null, goalZ: null, speed: 0, pose: { q: wGoal.q, up: wGoal.up, stepsLeft: 0 } }, obs2);
      evaluateHumanPolicy(loaded2.spec, obs2, loaded2.W, act2);
      for (let j = 0; j < loaded2.spec.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act2[j])) + 0.35 * (k2 === 0 ? 0 : fa[j]);
      for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(loaded2.spec, j, Math.max(-1, Math.min(1, fa[j])), null);
      stepHumanControlTeacher(teacher, st, target, { stiffness: humanStiffness(fa[loaded2.spec.ACT_STIFF]) }, { maxIter: 4 });
      const kLY = st.p_w[cs.bKL * 3 + 1], kRY = st.p_w[cs.bKR * 3 + 1], pF = st.palmForceL + st.palmForceR;
      if (st.R_w[4] > 0.85 && st.pos[1] > 0.36 * actorStature && pF < 0.08 * stW && Math.max(kLY, kRY) < 0.18 * actorStature) cs.kneelHold++; else cs.kneelHold = 0;
      if (cs.kneelHold >= 6) { cs.link3At = k; fa.fill(0); }
    } else if (isFull4 && cs.link4At < 0) {
      // Link 3: Tall Kneel W2 -> Balanced W3 Half-Kneel (CoM over planted front foot)
      const k3 = k - cs.link3At - 1, wGoal = risePack.stages[3];
      packHumanObservation(loaded3.spec, st, { task: HUMAN_TASK.RISE, goalX: null, goalZ: null, speed: 0, pose: { q: wGoal.q, up: wGoal.up, stepsLeft: 0 } }, obs3);
      evaluateHumanPolicy(loaded3.spec, obs3, loaded3.W, act3);
      for (let j = 0; j < loaded3.spec.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act3[j])) + 0.35 * (k3 === 0 ? 0 : fa[j]);
      for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(loaded3.spec, j, Math.max(-1, Math.min(1, fa[j])), null);
      stepHumanControlTeacher(teacher, st, target, { stiffness: humanStiffness(fa[loaded3.spec.ACT_STIFF]) }, { maxIter: 4 });
      const kLY = st.p_w[cs.bKL * 3 + 1], kRY = st.p_w[cs.bKR * 3 + 1], pF = st.palmForceL + st.palmForceR;
      const spd = Math.hypot(st.comVelWorld[0], st.comVelWorld[1], st.comVelWorld[2]);
      const comD = Math.hypot(st.comWorld[0] - st.p_w[cs.bFL * 3], st.comWorld[2] - st.p_w[cs.bFL * 3 + 2]) / actorStature;
      const atHK = st.R_w[4] > 0.86 && st.pos[1] > 0.44 * actorStature && kLY > 0.37 * actorStature && kRY < 0.16 * actorStature && st.footForceL > 0.12 * stW && pF < 0.05 * stW && comD < 0.16 && spd < 0.25;
      if (atHK) cs.hkHold++; else cs.hkHold = 0;
      const hkTicksOpt = Number(opt('--hk-ticks', 0));
      if ((hkTicksOpt > 0 && k3 >= hkTicksOpt) || (hkTicksOpt <= 0 && (cs.hkHold >= 10 || (k3 >= 140 && st.pos[1] > 0.43 * actorStature && kLY > 0.36 * actorStature && kRY < 0.16 * actorStature && st.footForceL > 0.08 * stW)))) { cs.link4At = k; fa.fill(0); }
    } else if (isFull4) {
      // Link 4: Balanced W3 Half-Kneel -> Full Quiet Standing
      const k4 = k - cs.link4At - 1;
      const kLY = st.p_w[cs.bKL * 3 + 1], kRY = st.p_w[cs.bKR * 3 + 1];
      const footF = st.footForceL + st.footForceR, otherF = st.palmForceL + st.palmForceR + st.otherForce;
      if (cs.stage === 4 && kLY > risePack.thresholds.kneesClearedMinY * actorStature && kRY > risePack.thresholds.kneesClearedMinY * actorStature && footF > 0.65 * stW && otherF < 0.08 * stW && st.R_w[4] > 0.75) cs.stage = 5;
      const gPose = cs.stage >= 5 ? { q: body.anatomicalPose, up: [0, 1, 0], stepsLeft: 0 } : { q: risePack.stages[cs.stage].q, up: risePack.stages[cs.stage].up, stepsLeft: 0 };
      packHumanObservation(loaded4.spec, st, { task: HUMAN_TASK.RISE, goalX: null, goalZ: null, speed: 0, pose: gPose }, obs4);
      evaluateHumanPolicy(loaded4.spec, obs4, loaded4.W, act4);
      for (let j = 0; j < loaded4.spec.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act4[j])) + 0.35 * (k4 === 0 ? 0 : fa[j]);
      for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(loaded4.spec, j, Math.max(-1, Math.min(1, fa[j])), null);
      stepHumanControlTeacher(teacher, st, target, { stiffness: humanStiffness(fa[loaded4.spec.ACT_STIFF]) }, { maxIter: 4 });
    } else if (!isFull3 || cs.link3At < 0) {
      const k2 = k - cs.link2At - 1, wGoal = risePack.stages[isFull3 ? 3 : 2];
      packHumanObservation(loaded2.spec, st, { task: HUMAN_TASK.RISE, goalX: null, goalZ: null, speed: 0, pose: { q: wGoal.q, up: wGoal.up, stepsLeft: 0 } }, obs2);
      evaluateHumanPolicy(loaded2.spec, obs2, loaded2.W, act2);
      for (let j = 0; j < loaded2.spec.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act2[j])) + 0.35 * (k2 === 0 ? 0 : fa[j]);
      for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(loaded2.spec, j, Math.max(-1, Math.min(1, fa[j])), null);
      stepHumanControlTeacher(teacher, st, target, { stiffness: humanStiffness(fa[loaded2.spec.ACT_STIFF]) }, { maxIter: 4 });
      if (isFull3 && loaded3) {
        const kLY = st.p_w[cs.bKL * 3 + 1], kRY = st.p_w[cs.bKR * 3 + 1], pF = st.palmForceL + st.palmForceR;
        const atHK = st.R_w[4] > 0.84 && st.pos[1] > 0.39 * actorStature && kLY > 0.34 * actorStature && kRY < 0.16 * actorStature && st.footForceL > 0.05 * stW && pF < 0.08 * stW;
        if (atHK) cs.hkHold++; else cs.hkHold = 0;
        if (cs.hkHold >= 6) { cs.link3At = k; fa.fill(0); }
      }
    } else {
      const k3 = k - cs.link3At - 1;
      const kLY = st.p_w[cs.bKL * 3 + 1], kRY = st.p_w[cs.bKR * 3 + 1];
      const footF = st.footForceL + st.footForceR, otherF = st.palmForceL + st.palmForceR + st.otherForce;
      if (cs.stage === 4 && kLY > risePack.thresholds.kneesClearedMinY * actorStature && kRY > risePack.thresholds.kneesClearedMinY * actorStature && footF > 0.65 * stW && otherF < 0.08 * stW && st.R_w[4] > 0.75) cs.stage = 5;
      const gPose = cs.stage >= 5 ? { q: body.anatomicalPose, up: [0, 1, 0], stepsLeft: 0 } : { q: risePack.stages[cs.stage].q, up: risePack.stages[cs.stage].up, stepsLeft: 0 };
      packHumanObservation(loaded3.spec, st, { task: HUMAN_TASK.RISE, goalX: null, goalZ: null, speed: 0, pose: gPose }, obs3);
      evaluateHumanPolicy(loaded3.spec, obs3, loaded3.W, act3);
      for (let j = 0; j < loaded3.spec.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act3[j])) + 0.35 * (k3 === 0 ? 0 : fa[j]);
      for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(loaded3.spec, j, Math.max(-1, Math.min(1, fa[j])), null);
      stepHumanControlTeacher(teacher, st, target, { stiffness: humanStiffness(fa[loaded3.spec.ACT_STIFF]) }, { maxIter: 4 });
    }
  } else if (chainState && (chainState.kind === 'mocap2stand' || chainState.kind === 'mocap2sprint')) {
    const cs = chainState;
    const stW = actorMassKg * 9.80665;
    if (cs.sprintAt < 0) {
      const D = cs.D, ST = cs.ST, fLook = Math.min(cs.end, cs.cur + 0.75);
      const l0 = Math.floor(fLook), l1 = Math.min(cs.end, l0 + 1), lf = fLook - l0;
      const a = l0 * ST, bb = l1 * ST;
      for (let j = 0; j < L.NJ; j++) cs.qRef[j] = D[a + j] * (1 - lf) + D[bb + j] * lf;
      let q0x = D[a + L.NJ], q0y = D[a + L.NJ + 1], q0z = D[a + L.NJ + 2], q0w = D[a + L.NJ + 3];
      let q1x = D[bb + L.NJ], q1y = D[bb + L.NJ + 1], q1z = D[bb + L.NJ + 2], q1w = D[bb + L.NJ + 3];
      if (q0x * q1x + q0y * q1y + q0z * q1z + q0w * q1w < 0) { q1x = -q1x; q1y = -q1y; q1z = -q1z; q1w = -q1w; }
      let qx = q0x * (1 - lf) + q1x * lf, qy = q0y * (1 - lf) + q1y * lf, qz = q0z * (1 - lf) + q1z * lf, qw = q0w * (1 - lf) + q1w * lf;
      const qn = Math.hypot(qx, qy, qz, qw) || 1; qx /= qn; qy /= qn; qz /= qn; qw /= qn;
      const gRef = [2 * (qx * qy + qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qw * qx)];
      packHumanObservation(spec, st, { task: HUMAN_TASK.STANDUP, goalX: null, goalZ: null, speed: 0, pose: { q: cs.qRef, up: gRef, stepsLeft: 100 } }, obs);
      obs[spec.O_TIME] = 1.0;
      evaluateHumanPolicy(spec, obs, W, act);
      for (let j = 0; j < spec.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act[j])) + 0.35 * (k === 0 ? 0 : fa[j]);
      for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(spec, j, Math.max(-1, Math.min(1, fa[j])), cs.qRef);
      const stiff = Math.max(0.40, Math.min(2.80, 1.60 + 1.00 * fa[spec.ACT_STIFF]));
      stepHumanControlTeacher(teacher, st, target, { stiffness: stiff }, { maxIter: 4 });
      const c0 = Math.floor(cs.cur), c1 = Math.min(cs.end, c0 + 1), cf = cs.cur - c0;
      const ca = c0 * ST, cb = c1 * ST;
      const yRef = D[ca + 2 * L.NJ + 10] * (1 - cf) + D[cb + 2 * L.NJ + 10] * cf;
      let r0x = D[ca + L.NJ], r0y = D[ca + L.NJ + 1], r0z = D[ca + L.NJ + 2], r0w = D[ca + L.NJ + 3];
      let r1x = D[cb + L.NJ], r1y = D[cb + L.NJ + 1], r1z = D[cb + L.NJ + 2], r1w = D[cb + L.NJ + 3];
      if (r0x * r1x + r0y * r1y + r0z * r1z + r0w * r1w < 0) { r1x = -r1x; r1y = -r1y; r1z = -r1z; r1w = -r1w; }
      let rx = r0x * (1 - cf) + r1x * cf, ry = r0y * (1 - cf) + r1y * cf, rz = r0z * (1 - cf) + r1z * cf, rw = r0w * (1 - cf) + r1w * cf;
      const rn = Math.hypot(rx, ry, rz, rw) || 1; rx /= rn; ry /= rn; rz /= rn; rw /= rn;
      const oriCos = st.R_w[3] * (2 * (rx * ry + rw * rz)) + st.R_w[4] * (1 - 2 * (rx * rx + rz * rz)) + st.R_w[5] * (2 * (ry * rz - rw * rx));
      const dh = (st.pos[1] - yRef * actorStature) / actorStature;
      const dhLow = Math.min(0, dh);
      const ph = Math.max(0, Math.min(1, (st.pos[1] - 0.10 * actorStature) / (body.standPelvisY * actorStature * 0.97 - 0.10 * actorStature)));
      const isUp = st.pos[1] > 0.85 * actorStature && st.R_w[4] > 0.90;
      const tt = Math.max(0, Math.min(1, 1 - Math.max(0, 1 - oriCos) / 0.28)) * Math.max(0, Math.min(1, 1 - Math.abs(dhLow) / 0.22));
      const aheadBoost = dh > 0.05 ? Math.min(0.45, dh * 2.0) : 0.0;
      cs.cur = Math.min(cs.end, cs.cur + (isUp ? Math.max(0.25, cs.end - cs.cur) : (0.008 + 0.075 * tt + aheadBoost)));
      const spd = Math.hypot(st.comVelWorld[0], st.comVelWorld[2]);
      if (cs.kind === 'mocap2sprint' && loaded2 && isUp && spd < 0.35) {
        cs.stoodHold++;
        if (cs.stoodHold >= 24) {
          cs.sprintAt = k;
          const fx = st.R_w[2], fz = st.R_w[8], fn = Math.hypot(fx, fz) || 1;
          cs.dir = [fx / fn, fz / fn];
          cs.sprintCmd = { task: HUMAN_TASK.WALK, goalX: st.pos[0] + cs.dir[0] * 60, goalZ: st.pos[2] + cs.dir[1] * 60, speed: Number(opt('--sprint-speed', 4.5)) * actorFroude };
          cmd.goalX = cs.sprintCmd.goalX; cmd.goalZ = cs.sprintCmd.goalZ;
          console.log(`  [mocap2sprint] stood cleanly at t=${(k * 0.02).toFixed(2)}s (y=${st.pos[1].toFixed(2)}, up=${st.R_w[4].toFixed(2)}) -> handing off to pure 299-muscle locomotion!`);
        }
      } else { cs.stoodHold = 0; }
    } else {
      const dtTicks = k - cs.sprintAt;
      let activeL = loaded2, activeO = obs2, activeA = act2, tgtSpd = cs.sprintCmd.speed;
      if (loaded3 && loaded4) {
        if (dtTicks < 55) { activeL = loaded2; activeO = obs2; activeA = act2; tgtSpd = 1.4 * actorFroude; }
        else if (dtTicks < 120) { activeL = loaded3; activeO = obs3; activeA = act3; tgtSpd = 3.4 * actorFroude; }
        else { activeL = loaded4; activeO = obs4; activeA = act4; tgtSpd = cs.sprintCmd.speed; }
      }
      const spCmd = { task: HUMAN_TASK.WALK, goalX: st.pos[0] + cs.dir[0] * 60, goalZ: st.pos[2] + cs.dir[1] * 60, speed: tgtSpd };
      cmd.goalX = spCmd.goalX; cmd.goalZ = spCmd.goalZ;
      packHumanObservation(activeL.spec, st, spCmd, activeO);
      evaluateHumanPolicy(activeL.spec, activeO, activeL.W, activeA);
      for (let g = 0; g < L.NG; g++) excVec[g] = humanMuscleExcitation(Math.max(-1.15, Math.min(1.15, activeA[g])));
      sim.stepHumanControl(st, excVec, { maxIter: 4 });
    }
  } else if (chainState && chainState.kind === 'standup2sprint' && loaded2) {
    const cs = chainState;
    const stW = actorMassKg * 9.80665;
    if (cs.sprintAt < 0) {
      packHumanObservation(spec, st, { task: HUMAN_TASK.STANDUP, goalX: null, goalZ: null, speed: 0, pose: { q: body.anatomicalPose, up: [0, 1, 0], stepsLeft: 0 } }, obs);
      if (directMuscle) {
        evaluateHumanPolicy(spec, obs, W, act);
        for (let g = 0; g < L.NG; g++) excVec[g] = humanMuscleExcitation(Math.max(-1.15, Math.min(1.15, act[g])));
        sim.stepHumanControl(st, excVec, { maxIter: 4 });
      } else {
        stepPoseTeacher(spec, obs, W, act, fa, k === 0, true);
      }
      const ph = Math.max(0, Math.min(1, (st.pos[1] - 0.10 * actorStature) / (body.standPelvisY * actorStature * 0.97 - 0.10 * actorStature)));
      const otherF = st.otherForce + st.palmForceL + st.palmForceR;
      const spd = Math.hypot(st.comVelWorld[0], st.comVelWorld[2]);
      if (ph > 0.88 && st.R_w[4] > 0.90 && spd < 0.55 && otherF < 0.06 * stW) {
        cs.stoodHold++;
        if (cs.stoodHold >= 14) {
          cs.sprintAt = k;
          const fx = st.R_w[2], fz = st.R_w[8], fn = Math.hypot(fx, fz) || 1;
          cs.sprintCmd = { task: HUMAN_TASK.WALK, goalX: st.pos[0] + (fx / fn) * 60, goalZ: st.pos[2] + (fz / fn) * 60, speed: Number(opt('--sprint-speed', 6.0)) * actorFroude };
          cmd.goalX = cs.sprintCmd.goalX; cmd.goalZ = cs.sprintCmd.goalZ;
          console.log(`  [standup2sprint] stood cleanly at t=${(k * 0.02).toFixed(2)}s (y=${st.pos[1].toFixed(2)}, up=${st.R_w[4].toFixed(2)}) -> handing off to pure 299-muscle sprint!`);
        }
      } else { cs.stoodHold = Math.max(0, cs.stoodHold - 1); }
    } else {
      const spCmd = cs.sprintCmd;
      packHumanObservation(loaded2.spec, st, spCmd, obs2);
      evaluateHumanPolicy(loaded2.spec, obs2, loaded2.W, act2);
      for (let g = 0; g < L.NG; g++) excVec[g] = humanMuscleExcitation(Math.max(-1.15, Math.min(1.15, act2[g])));
      sim.stepHumanControl(st, excVec, { maxIter: 4 });
    }
  } else if (chainState && chainState.kind === 'halfkneel2stand' && loaded2) {
    const cs = chainState;
    if (k < cs.handoffAt) {
      const w3 = risePack.stages[3];
      packHumanObservation(spec, st, { task: HUMAN_TASK.RISE, goalX: null, goalZ: null, speed: 0, pose: { q: w3.q, up: w3.up, stepsLeft: 0 } }, obs);
      evaluateHumanPolicy(spec, obs, W, act);
      for (let j = 0; j < spec.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act[j])) + 0.35 * (k === 0 ? 0 : fa[j]);
      for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(spec, j, Math.max(-1, Math.min(1, fa[j])), null);
      stepHumanControlTeacher(teacher, st, target, { stiffness: humanStiffness(fa[spec.ACT_STIFF]) }, { maxIter: 4 });
      if (k === cs.handoffAt - 1) fa.fill(0);
    } else {
      const k2 = k - cs.handoffAt;
      const kLY = st.p_w[cs.bKL * 3 + 1], kRY = st.p_w[cs.bKR * 3 + 1];
      const footF = st.footForceL + st.footForceR, otherF = st.palmForceL + st.palmForceR + st.otherForce;
      if (cs.stage === 4 && kLY > risePack.thresholds.kneesClearedMinY && kRY > risePack.thresholds.kneesClearedMinY && footF > 0.65 * body.weight && otherF < 0.08 * body.weight && st.R_w[4] > 0.75) cs.stage = 5;
      const gPose = cs.stage >= 5 ? { q: body.anatomicalPose, up: [0, 1, 0], stepsLeft: 0 } : { q: risePack.stages[cs.stage].q, up: risePack.stages[cs.stage].up, stepsLeft: 0 };
      packHumanObservation(loaded2.spec, st, { task: HUMAN_TASK.RISE, goalX: null, goalZ: null, speed: 0, pose: gPose }, obs2);
      evaluateHumanPolicy(loaded2.spec, obs2, loaded2.W, act2);
      for (let j = 0; j < loaded2.spec.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act2[j])) + 0.35 * (k2 === 0 ? 0 : fa[j]);
      for (let j = 0; j < L.NJ; j++) target[j] = humanJointTarget(loaded2.spec, j, Math.max(-1, Math.min(1, fa[j])), null);
      stepHumanControlTeacher(teacher, st, target, { stiffness: humanStiffness(fa[loaded2.spec.ACT_STIFF]) }, { maxIter: 4 });
    }
  } else {
    packHumanObservation(spec, st, cmd, obs);
    evaluateHumanPolicy(spec, obs, W, act);
    for (let j = 0; j < spec.ACT; j++) {
      const ac = Math.max(-1.15, Math.min(1.15, act[j]));
      fa[j] = directMuscle ? ac : (0.65 * ac + 0.35 * fa[j]);
    }
    if (taskName === 'walk' && turnAt > 0 && !turned && k * 0.02 >= turnAt) {
      turned = true;
      const gx0 = cmd.goalX - st.pos[0], gz0 = cmd.goalZ - st.pos[2], gn = Math.hypot(gx0, gz0) || 1;
      const ux = gx0 / gn, uz = gz0 / gn, t2 = turn2Deg * Math.PI / 180;
      cmd.goalX = st.pos[0] + (ux * Math.cos(t2) - uz * Math.sin(t2)) * 30;
      cmd.goalZ = st.pos[2] + (ux * Math.sin(t2) + uz * Math.cos(t2)) * 30;
    }
    if (directMuscle) {
      for (let g = 0; g < L.NG; g++) excVec[g] = humanMuscleExcitation(fa[g]);
      sim.stepHumanControl(st, excVec, { maxIter: 4 });
    } else {
      const suQB = task === HUMAN_TASK.STANDUP ? Math.max(0, Math.min(1, (0.84 - obs[2]) / 0.42)) : 0;
      for (let j = 0; j < L.NJ; j++) {
        if (task === HUMAN_TASK.CRAWL) {
          target[j] = humanJointTarget(spec, j, Math.max(-1, Math.min(1, fa[j])), cmd.pose.q);
        } else {
          let c = spec.ref[j] + ((j === jAbdLR || j === jAbdRR) ? armAbdDeltaRender : 0);
          if (suQB > 0) c = c * (1 - suQB) + qQuadRender[j] * suQB;
          const f = Math.max(-1, Math.min(1, fa[j]));
          target[j] = c + (f >= 0 ? f * (spec.hi[j] - c) : f * (c - spec.lo[j]));
        }
      }
      stepHumanControlTeacher(teacher, st, target, { stiffness: humanStiffness(fa[spec.ACT_STIFF]) }, { maxIter: 4 });
    }
  }

  // Step real-time craniofacial neuromuscular dynamics (TMJ jaw, bilateral eyeball VOR+gaze, blinking, breathing, expression)
  fillBodyMats(curMats);
  if (cfState) {
    const hr = headBodyIdx * 9;
    const hR = st.R_w.subarray(hr, hr + 9);
    // Exact head angular velocity in head-local frame from prevHeadR^T * hR
    const r21 = prevHeadR[2] * hR[1] + prevHeadR[5] * hR[4] + prevHeadR[8] * hR[7];
    const r12 = prevHeadR[1] * hR[2] + prevHeadR[4] * hR[5] + prevHeadR[7] * hR[8];
    const r02 = prevHeadR[0] * hR[2] + prevHeadR[3] * hR[5] + prevHeadR[6] * hR[8];
    const r20 = prevHeadR[2] * hR[0] + prevHeadR[5] * hR[3] + prevHeadR[8] * hR[6];
    const r10 = prevHeadR[1] * hR[0] + prevHeadR[4] * hR[3] + prevHeadR[7] * hR[6];
    const r01 = prevHeadR[0] * hR[1] + prevHeadR[3] * hR[4] + prevHeadR[6] * hR[7];
    const inv2dt = 0.5 / sim.HB_CONTROL_DT;
    const headW = [(r21 - r12) * inv2dt, (r02 - r20) * inv2dt, (r10 - r01) * inv2dt];
    for (let i = 0; i < 9; i++) prevHeadR[i] = hR[i];
    // Aerobic effort & impact signals from body musculature
    let actSum = 0, actPeak = 0;
    for (let g = 0; g < L.NG; g++) { const a = st.act[g]; actSum += a; if (a > actPeak) actPeak = a; }
    const metab = Math.min(1, (actSum / L.NG) * 3.8);
    const effort = Math.min(1, actPeak * 0.85);
    const impact = Math.min(1, Math.max(0, (Math.hypot(st.v0[3], st.v0[4], st.v0[5]) - 1.2) * 0.25));
    // Visual gaze target: look toward walking goal / horizon ahead (plus subtle natural scanning in closeup)
    let gx = hR[2], gy = -0.04, gz = hR[8];
    if (cmd.goalX != null && cmd.goalZ != null) {
      gx = cmd.goalX - st.p_w[headBodyIdx * 3];
      gz = cmd.goalZ - st.p_w[headBodyIdx * 3 + 2];
    } else if (closeupMode) {
      const scan = 0.35 * Math.sin(k * 0.02 * 1.4);
      gx = Math.sin(scan); gy = 0.08 * Math.cos(k * 0.02 * 0.9); gz = Math.cos(scan);
    }
    const gn = Math.hypot(gx, gy, gz) || 1;
    stepCraniofacial(cfState, {
      dt: sim.HB_CONTROL_DT, headR: hR, headW,
      gazeDirWorld: [gx / gn, gy / gn, gz / gn],
      metab: closeupMode ? Math.max(metab, 0.55) : metab,
      impact, effort: closeupMode ? Math.max(effort, 0.45) : effort,
    }, curMats.subarray(headSegIdx * 16, headSegIdx * 16 + 16), curMats);
  }

  if (k % strideTick === 0) {
    const mats = Float32Array.from(curMats);
    // Live bone-wrapped body + craniofacial muscle world points & activations
    const pts = new Float32Array(totalPts * 3);
    const acts = new Float32Array(lineMeta.length);
    let pi = 0;
    for (let m = 0; m < lineMeta.length; m++) {
      const lm = lineMeta[m];
      if (lm.cfIdx >= 0) {
        acts[m] = cfState.act[lm.cfIdx];
        const cm = cranioSpec.muscles[lm.cfIdx];
        for (let i = 0; i < lm.np; i++) {
          const p = segPt(mats, cm.points[i].seg, cm.points[i].p);
          pts[pi * 3] = p[0]; pts[pi * 3 + 1] = p[1]; pts[pi * 3 + 2] = p[2];
          pi++;
        }
      } else {
        acts[m] = lm.lig ? -1 : st.act[lm.g];
        for (let i = 0; i < lm.np; i++) {
          const idxP = lm.p0 + i;
          const po = L.M_PT + idxP * HB_PS;
          const p = worldPt(M[po] | 0, morphedPtLocal[idxP * 3], morphedPtLocal[idxP * 3 + 1], morphedPtLocal[idxP * 3 + 2]);
          pts[pi * 3] = p[0]; pts[pi * 3 + 1] = p[1]; pts[pi * 3 + 2] = p[2];
          pi++;
        }
      }
    }
    frames.push({
      t: k * 0.02,
      pelvis: [st.pos[0], st.pos[1], st.pos[2]],
      head: [st.p_w[headBodyIdx * 3], st.p_w[headBodyIdx * 3 + 1], st.p_w[headBodyIdx * 3 + 2]],
      fwd: task === 1 ? [st.R_w[1], st.R_w[7]] : ((task === 2 || task === 3) ? [0, 1] : [st.R_w[2], st.R_w[8]]),
      mats,
      pts,
      acts,
    });
  }
}
console.log(`Recorded ${frames.length} anatomical frames (final pelvis dist=${Math.hypot(st.pos[0], st.pos[2]).toFixed(2)} m, y=${st.pos[1].toFixed(2)} m). Rendering 1280x720 3D WebGL2...`);

// Pack frames into a single contiguous binary blob served over local HTTP for instant browser load
const skelRaw = fs.readFileSync(skelBinPath);
const skelBytes = Buffer.from(skelRaw);
if (isMorphed) {
  const hdr = new Uint32Array(skelBytes.buffer, skelBytes.byteOffset, 4);
  const vc = hdr[2];
  const pos = new Float32Array(skelBytes.buffer, skelBytes.byteOffset + 16, vc * 3);
  const segU8 = new Uint8Array(skelBytes.buffer, skelBytes.byteOffset + 16 + vc * 24, vc);
  const kindU8 = new Uint8Array(skelBytes.buffer, skelBytes.byteOffset + 16 + vc * 25, vc);
  const tmp = [0, 0, 0];
  for (let v = 0; v < vc; v++) {
    const si = segU8[v];
    const baseW = si < NSEG ? segCenW[si] : cranioPivW.get(si);
    const baseM = si < NSEG ? segCenM[si] : cranioPivM.get(si);
    if (!baseW || !baseM) continue;
    const isFaceCart = si === headSegIdx && (kindU8[v] === 1 || kindU8[v] === 7);
    (isFaceCart ? evalCartilage : evalBone)(baseW[0] + pos[v * 3], baseW[1] + pos[v * 3 + 1], baseW[2] + pos[v * 3 + 2], tmp);
    pos[v * 3] = tmp[0] - baseM[0];
    pos[v * 3 + 1] = tmp[1] - baseM[1];
    pos[v * 3 + 2] = tmp[2] - baseM[2];
  }
}
const W_IMG = 1280, H_IMG = 720;

const HTML = /* html */`<!doctype html><html><body style="margin:0;background:#0d1119;overflow:hidden">
<canvas id="c" width="${W_IMG}" height="${H_IMG}"></canvas>
<script>
const W = ${W_IMG}, H = ${H_IMG};
const canvas = document.getElementById('c');
const gl = canvas.getContext('webgl2', { antialias: true, preserveDrawingBuffer: true, alpha: false });
if (!gl) throw new Error('WebGL2 unavailable');

function compile(type, src) {
  const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}
function link(vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}

// 1. 206-Bone + Teeth/Eyes/Ears/Nose Real MRI Skeleton Shader (skinned by ${NSEG_TOTAL} segment mat4s)
const NSEG_TOTAL = ${NSEG_TOTAL};
const CLOSEUP = ${closeupMode ? 'true' : 'false'};
const boneProg = link(\`#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNrm;
layout(location=2) in float aSeg;
layout(location=3) in float aKind;
uniform mat4 uVP;
uniform mat4 uSeg[${NSEG_TOTAL}];
out vec3 vWPos;
out vec3 vWNrm;
out vec3 vLPos;
out float vKind;
void main() {
  mat4 M = uSeg[int(aSeg + 0.5)];
  vec4 wp = M * vec4(aPos, 1.0);
  vWPos = wp.xyz;
  vWNrm = normalize(mat3(M) * aNrm);
  vLPos = aPos;
  vKind = aKind;
  gl_Position = uVP * wp;
}
\`, \`#version 300 es
precision highp float;
in vec3 vWPos;
in vec3 vWNrm;
in vec3 vLPos;
in float vKind;
uniform vec3 uCamPos;
out vec4 fragColor;
void main() {
  vec3 N = normalize(vWNrm);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(uCamPos - vWPos);
  int k = int(vKind + 0.5);
  vec3 base = vec3(0.89, 0.85, 0.76);
  float specPow = 36.0;
  float specStr = 0.28;
  float fresStr = 0.18;
  if (k == 1) {
    // Costal & external nasal hyaline cartilage (translucent cool blue-ivory)
    base = vec3(0.73, 0.81, 0.87);
    specPow = 48.0; specStr = 0.34;
  } else if (k == 2) {
    // 28 Permanent teeth (glossy ivory enamel)
    base = vec3(0.97, 0.95, 0.89);
    specPow = 96.0; specStr = 0.58; fresStr = 0.24;
  } else if (k == 3) {
    // Gingiva (gums) & tongue
    base = vec3(0.74, 0.34, 0.35);
    specPow = 64.0; specStr = 0.38;
  } else if (k == 4) {
    // Eyeball sclera (wet pearlescent white)
    base = vec3(0.96, 0.95, 0.93);
    specPow = 110.0; specStr = 0.65;
  } else if (k == 5) {
    // Iris (hazel-amber with subtle radial stroma fibers)
    float ang = atan(vLPos.y, vLPos.x);
    float rad = length(vLPos.xy);
    float fiber = 0.5 + 0.5 * sin(ang * 24.0 + rad * 320.0);
    base = mix(vec3(0.20, 0.30, 0.18), vec3(0.48, 0.34, 0.16), fiber);
    specPow = 120.0; specStr = 0.72;
  } else if (k == 6) {
    // Pupil + wet cornea specular highlight
    base = vec3(0.025, 0.025, 0.032);
    specPow = 140.0; specStr = 0.95; fresStr = 0.32;
  } else if (k == 7) {
    // External ear pinna & eyelid tarsal cartilage (warm translucent auricular tissue)
    base = vec3(0.84, 0.67, 0.56);
    specPow = 28.0; specStr = 0.22;
  } else if (k == 8) {
    // Inner-ear vestibular labyrinth (semicircular canals, cochlea, tympanic membrane) & optic nerves
    base = vec3(0.92, 0.80, 0.46);
    specPow = 54.0; specStr = 0.42;
  }
  vec3 L1 = normalize(vec3(0.60, 0.82, 0.55));
  vec3 L2 = normalize(vec3(-0.75, 0.35, -0.45));
  vec3 L3 = normalize(vec3(0.0, -0.5, 0.85));
  float d1 = max(dot(N, L1), 0.0);
  float d2 = max(dot(N, L2), 0.0);
  float d3 = max(dot(N, L3), 0.0);
  vec3 H1 = normalize(L1 + V);
  float spec = pow(max(dot(N, H1), 0.0), specPow) * specStr;
  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0) * fresStr;
  float hemi = 0.5 + 0.5 * N.y;
  float groundBounce = clamp(1.0 - vWPos.y * 0.65, 0.0, 1.0) * max(-N.y, 0.0) * 0.16;
  vec3 col = base * (vec3(0.18, 0.20, 0.25) * (0.65 + 0.35 * hemi)
    + vec3(1.00, 0.96, 0.90) * d1 * 0.88
    + vec3(0.45, 0.58, 0.78) * d2 * 0.38
    + vec3(0.32, 0.36, 0.42) * d3 * 0.15
    + vec3(0.45, 0.40, 0.35) * groundBounce)
    + vec3(1.0, 0.97, 0.92) * spec
    + vec3(0.65, 0.75, 0.90) * fres;
  col = pow(col / (col + 0.85), vec3(1.0 / 2.15));
  fragColor = vec4(col, 1.0);
}
\`);

// 2. Live 3D Fusiform Muscle Belly + Tendon Shader (with activation heat glow & fiber striation!)
const muscProg = link(\`#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNrm;
layout(location=2) in vec3 aMeta; // x=u (0..1 along muscle), y=act (-1 ligament, 0..1 muscle), z=theta
uniform mat4 uVP;
out vec3 vWPos;
out vec3 vWNrm;
out vec3 vMeta;
void main() {
  vWPos = aPos;
  vWNrm = aNrm;
  vMeta = aMeta;
  gl_Position = uVP * vec4(aPos, 1.0);
}
\`, \`#version 300 es
precision highp float;
in vec3 vWPos;
in vec3 vWNrm;
in vec3 vMeta;
uniform vec3 uCamPos;
out vec4 fragColor;
void main() {
  vec3 N = normalize(vWNrm);
  vec3 V = normalize(uCamPos - vWPos);
  float u = vMeta.x;
  float act = vMeta.y;
  float th = vMeta.z;
  vec3 base;
  float gloss = 0.25;
  vec3 emit = vec3(0.0);
  if (act < -0.5) {
    // Ligament: pale pearlescent silver-teal
    base = vec3(0.62, 0.72, 0.74);
    gloss = 0.35;
  } else {
    // Smooth tendon -> muscle belly transition at both attachments
    float belly = smoothstep(0.04, 0.19, u) * smoothstep(0.04, 0.19, 1.0 - u);
    float stria = 0.90 + 0.10 * sin(th * 6.0 + u * 28.0);
    // Deep anatomical wine-red at rest -> bright vermilion -> glowing amber-orange under peak force
    vec3 restCol = vec3(0.36, 0.085, 0.095);
    vec3 midCol  = vec3(0.84, 0.19, 0.10);
    vec3 hotCol  = vec3(1.00, 0.56, 0.12);
    vec3 mCol = act < 0.45 ? mix(restCol, midCol, act / 0.45) : mix(midCol, hotCol, (act - 0.45) / 0.55);
    vec3 tendonCol = vec3(0.84, 0.80, 0.73);
    base = mix(tendonCol, mCol * stria, belly);
    gloss = mix(0.45, 0.26, belly);
    emit = belly * hotCol * pow(clamp(act, 0.0, 1.0), 1.8) * 0.48;
  }
  vec3 L1 = normalize(vec3(0.60, 0.82, 0.55));
  vec3 L2 = normalize(vec3(-0.75, 0.35, -0.45));
  float d1 = max(dot(N, L1), 0.0);
  float d2 = max(dot(N, L2), 0.0);
  vec3 H1 = normalize(L1 + V);
  float spec = pow(max(dot(N, H1), 0.0), 42.0) * gloss;
  float rim = pow(1.0 - max(dot(N, V), 0.0), 2.8) * 0.22;
  vec3 col = base * (vec3(0.18, 0.18, 0.22) + vec3(1.0, 0.96, 0.92) * d1 * 0.90 + vec3(0.42, 0.52, 0.72) * d2 * 0.35)
    + vec3(1.0, 0.95, 0.90) * spec + base * rim + emit;
  col = pow(col / (col + 0.85), vec3(1.0 / 2.15));
  fragColor = vec4(col, 1.0);
}
\`);

// 3. Studio Metered Floor + Soft Ground Shadow Shader
const floorProg = link(\`#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
uniform mat4 uVP;
out vec3 vWPos;
void main() { vWPos = aPos; gl_Position = uVP * vec4(aPos, 1.0); }
\`, \`#version 300 es
precision highp float;
in vec3 vWPos;
uniform vec2 uBodyXZ;
out vec4 fragColor;
void main() {
  vec2 g = abs(fract(vWPos.xz * 2.0 - 0.5) - 0.5) / max(fwidth(vWPos.xz * 2.0), vec2(0.001));
  float line50 = 1.0 - min(min(g.x, g.y), 1.0);
  vec2 g1 = abs(fract(vWPos.xz - 0.5) - 0.5) / max(fwidth(vWPos.xz), vec2(0.001));
  float line1m = 1.0 - min(min(g1.x, g1.y), 1.0);
  float d = length(vWPos.xz - uBodyXZ);
  float fade = exp(-d * d * 0.045);
  float shadow = 1.0 - 0.58 * exp(-d * d / 0.14);
  vec3 base = vec3(0.10, 0.125, 0.165);
  vec3 gridCol = mix(base, vec3(0.20, 0.25, 0.32), line50 * 0.45 * fade);
  gridCol = mix(gridCol, vec3(0.32, 0.39, 0.48), line1m * 0.75 * fade);
  gridCol = mix(vec3(0.06, 0.075, 0.105), gridCol * shadow, fade);
  fragColor = vec4(gridCol, 1.0);
}
\`);

function perspective(fovY, aspect, near, far) {
  const f = 1 / Math.tan(fovY * 0.5), nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}
function lookAt(eye, tgt, up) {
  let zx = eye[0] - tgt[0], zy = eye[1] - tgt[1], zz = eye[2] - tgt[2];
  let zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
  let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
  let xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl;
  let yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  return new Float32Array([
    xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]), 1,
  ]);
}
function mul4(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return o;
}

// Build floor quad
const floorVao = gl.createVertexArray();
gl.bindVertexArray(floorVao);
const floorVbo = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, floorVbo);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-30,0,-30, 30,0,-30, 30,0,30, -30,0,-30, 30,0,30, -30,0,30]), gl.STATIC_DRAW);
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

let boneVao, boneIndexCount = 0;
let muscVao, muscVbo, muscIbo, muscLineMeta = null;
const RING = 6; // 6-sided smooth cylindrical muscle belly
let muscVerts, muscIdx, muscMaxVerts = 0, muscMaxIdx = 0;

window.initAnatomy = async (lineMeta) => {
  muscLineMeta = lineMeta;
  const buf = await (await fetch('/__skel.bin')).arrayBuffer();
  const hdr = new Uint32Array(buf, 0, 4);
  const vc = hdr[2], ic = hdr[3] * 3;
  boneIndexCount = ic;
  let off = 16;
  const pos = new Float32Array(buf, off, vc * 3); off += vc * 12;
  const nrm = new Float32Array(buf, off, vc * 3); off += vc * 12;
  const segU8 = new Uint8Array(buf, off, vc); off += vc;
  const kindU8 = new Uint8Array(buf, off, vc); off += vc;
  off += (4 - ((vc * 2) % 4)) % 4;
  const idx = new Uint32Array(buf, off, ic);
  const segF = Float32Array.from(segU8), kindF = Float32Array.from(kindU8);

  boneVao = gl.createVertexArray();
  gl.bindVertexArray(boneVao);
  const mkBuf = (loc, data, sz) => {
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, sz, gl.FLOAT, false, 0, 0);
  };
  mkBuf(0, pos, 3); mkBuf(1, nrm, 3); mkBuf(2, segF, 1); mkBuf(3, kindF, 1);
  const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);

  // Pre-allocate dynamic 3D fusiform muscle tube buffers
  // Subdivide each muscle path to smooth fusiform rings (min 6 rings per muscle)
  let estRings = 0, estTris = 0;
  for (const lm of lineMeta) {
    const nr = Math.max(6, lm.np * 2);
    estRings += nr;
    estTris += (nr - 1) * RING * 2;
  }
  muscMaxVerts = estRings * RING + 2048;
  muscMaxIdx = estTris * 3 + 4096;
  muscVerts = new Float32Array(muscMaxVerts * 9); // pos(3) nrm(3) meta(3)
  muscIdx = new Uint32Array(muscMaxIdx);

  muscVao = gl.createVertexArray();
  gl.bindVertexArray(muscVao);
  muscVbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, muscVbo);
  gl.bufferData(gl.ARRAY_BUFFER, muscVerts.byteLength, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 36, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, 12);
  gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 36, 24);
  muscIbo = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, muscIbo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, muscIdx.byteLength, gl.DYNAMIC_DRAW);

  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  return { vc, ic };
};

function buildMuscleGeometry(pts, acts) {
  let vCursor = 0, iCursor = 0, pOff = 0;
  const rx = new Float32Array(32), ry = new Float32Array(32), rz = new Float32Array(32), ru = new Float32Array(32);
  const cx = new Float32Array(32), cy = new Float32Array(32), cz = new Float32Array(32);
  for (let m = 0; m < muscLineMeta.length; m++) {
    const lm = muscLineMeta[m];
    const np = lm.np;
    const act = acts[m];
    // Endpoint-preserving Chaikin smoothing on multi-point wrapped paths so curved bellies (deltoid, glute, quad) flow organically
    let sn = np;
    if (np >= 3 && np <= 14) {
      sn = 0;
      cx[sn] = pts[pOff * 3]; cy[sn] = pts[pOff * 3 + 1]; cz[sn] = pts[pOff * 3 + 2]; sn++;
      for (let i = 0; i < np - 1; i++) {
        const a = (pOff + i) * 3, b = (pOff + i + 1) * 3;
        if (i > 0) {
          cx[sn] = 0.75 * pts[a] + 0.25 * pts[b]; cy[sn] = 0.75 * pts[a + 1] + 0.25 * pts[b + 1]; cz[sn] = 0.75 * pts[a + 2] + 0.25 * pts[b + 2]; sn++;
        }
        if (i < np - 2) {
          cx[sn] = 0.25 * pts[a] + 0.75 * pts[b]; cy[sn] = 0.25 * pts[a + 1] + 0.75 * pts[b + 1]; cz[sn] = 0.25 * pts[a + 2] + 0.75 * pts[b + 2]; sn++;
        }
      }
      const last = (pOff + np - 1) * 3;
      cx[sn] = pts[last]; cy[sn] = pts[last + 1]; cz[sn] = pts[last + 2]; sn++;
    } else {
      for (let i = 0; i < np; i++) {
        cx[i] = pts[(pOff + i) * 3]; cy[i] = pts[(pOff + i) * 3 + 1]; cz[i] = pts[(pOff + i) * 3 + 2];
      }
    }
    pOff += np;
    let totalLen = 0;
    const cum = new Float32Array(sn);
    for (let i = 1; i < sn; i++) {
      totalLen += Math.hypot(cx[i] - cx[i - 1], cy[i] - cy[i - 1], cz[i] - cz[i - 1]);
      cum[i] = totalLen;
    }
    if (totalLen < 1e-4) continue;
    const nr = Math.min(20, Math.max(6, np + 4));
    for (let r = 0; r < nr; r++) {
      const u = r / (nr - 1);
      ru[r] = u;
      const targetL = u * totalLen;
      let seg = 0;
      while (seg < sn - 2 && cum[seg + 1] < targetL) seg++;
      const l0 = cum[seg], l1 = cum[seg + 1];
      const f = l1 > l0 ? (targetL - l0) / (l1 - l0) : 0;
      rx[r] = cx[seg] + (cx[seg + 1] - cx[seg]) * f;
      ry[r] = cy[seg] + (cy[seg + 1] - cy[seg]) * f;
      rz[r] = cz[seg] + (cz[seg + 1] - cz[seg]) * f;
    }

    // Parallel-transport frame along the resampled spine
    let tx = rx[1] - rx[0], ty = ry[1] - ry[0], tz = rz[1] - rz[0];
    let tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
    let ux = Math.abs(ty) < 0.9 ? 0 : 1, uy = Math.abs(ty) < 0.9 ? 1 : 0, uz = 0;
    let bx = ty * uz - tz * uy, by = tz * ux - tx * uz, bz = tx * uy - ty * ux;
    let bl = Math.hypot(bx, by, bz) || 1; bx /= bl; by /= bl; bz /= bl;
    ux = by * tz - bz * ty; uy = bz * tx - bx * tz; uz = bx * ty - by * tx;

    const baseV = vCursor;
    const bulge = act > 0 ? (1.0 + 0.22 * act) : 1.0;
    for (let r = 0; r < nr; r++) {
      if (r > 0 && r < nr - 1) {
        tx = rx[r + 1] - rx[r - 1]; ty = ry[r + 1] - ry[r - 1]; tz = rz[r + 1] - rz[r - 1];
      } else if (r === nr - 1) {
        tx = rx[r] - rx[r - 1]; ty = ry[r] - ry[r - 1]; tz = rz[r] - rz[r - 1];
      }
      tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      // Re-orthogonalize normal frame
      const dotU = ux * tx + uy * ty + uz * tz;
      ux -= dotU * tx; uy -= dotU * ty; uz -= dotU * tz;
      const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
      bx = ty * uz - tz * uy; by = tz * ux - tx * uz; bz = tx * uy - ty * ux;

      const u = ru[r];
      // Sculpted anatomical fusiform envelope: thin tendon attachments -> full belly in middle!
      const sinEnv = Math.sin(u * Math.PI);
      const profile = lm.lig ? (0.75 + 0.25 * sinEnv) : (0.24 + 0.76 * Math.pow(sinEnv, 0.72));
      const rad = lm.rad * profile * bulge;

      for (let k = 0; k < RING; k++) {
        const ang = (k / RING) * Math.PI * 2;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const nx = ux * ca + bx * sa, ny = uy * ca + by * sa, nz = uz * ca + bz * sa;
        const vo = vCursor * 9;
        muscVerts[vo + 0] = rx[r] + nx * rad;
        muscVerts[vo + 1] = ry[r] + ny * rad;
        muscVerts[vo + 2] = rz[r] + nz * rad;
        muscVerts[vo + 3] = nx;
        muscVerts[vo + 4] = ny;
        muscVerts[vo + 5] = nz;
        muscVerts[vo + 6] = u;
        muscVerts[vo + 7] = act;
        muscVerts[vo + 8] = ang;
        vCursor++;
      }
    }
    for (let r = 0; r < nr - 1; r++) {
      const r0 = baseV + r * RING, r1 = r0 + RING;
      for (let k = 0; k < RING; k++) {
        const kn = (k + 1) % RING;
        muscIdx[iCursor++] = r0 + k; muscIdx[iCursor++] = r1 + k; muscIdx[iCursor++] = r1 + kn;
        muscIdx[iCursor++] = r0 + k; muscIdx[iCursor++] = r1 + kn; muscIdx[iCursor++] = r0 + kn;
      }
    }
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, muscVbo);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, muscVerts.subarray(0, vCursor * 9));
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, muscIbo);
  gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, muscIdx.subarray(0, iCursor));
  return iCursor;
}

const uBoneVP = gl.getUniformLocation(boneProg, 'uVP');
const uBoneSeg = gl.getUniformLocation(boneProg, 'uSeg[0]');
const uBoneCam = gl.getUniformLocation(boneProg, 'uCamPos');
const uMuscVP = gl.getUniformLocation(muscProg, 'uVP');
const uMuscCam = gl.getUniformLocation(muscProg, 'uCamPos');
const uFloorVP = gl.getUniformLocation(floorProg, 'uVP');
const uFloorBody = gl.getUniformLocation(floorProg, 'uBodyXZ');

let smoothCamX = 0, smoothCamZ = 0, camInit = false;

window.renderFrame = async (idx, pelvis, head, fwdX, fwdZ, tSec) => {
  const buf = await (await fetch('/__frame/' + idx)).arrayBuffer();
  const mats = new Float32Array(buf, 0, NSEG_TOTAL * 16);
  const ptsLen = (buf.byteLength - NSEG_TOTAL * 16 * 4 - muscLineMeta.length * 4) / 4;
  const pts = new Float32Array(buf, NSEG_TOTAL * 16 * 4, ptsLen);
  const acts = new Float32Array(buf, NSEG_TOTAL * 16 * 4 + ptsLen * 4, muscLineMeta.length);

  if (!camInit) { smoothCamX = pelvis[0]; smoothCamZ = pelvis[2]; camInit = true; }
  else { smoothCamX += (pelvis[0] - smoothCamX) * 0.14; smoothCamZ += (pelvis[2] - smoothCamZ) * 0.14; }

  const muscCount = buildMuscleGeometry(pts, acts);

  gl.enable(gl.SCISSOR_TEST);
  gl.viewport(0, 0, W, H);
  gl.scissor(0, 0, W, H);
  gl.clearColor(0.06, 0.075, 0.105, 1.0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  const fn = Math.hypot(fwdX, fwdZ) || 1;
  const fx = fwdX / fn, fz = fwdZ / fn; // forward along walking path (world +Z initially)
  const rx = fz, rz = -fx;              // right of walker

  const drawPass = (vx, vy, vw, vh, eye, tgt, nearP = 0.08) => {
    gl.viewport(vx, vy, vw, vh);
    gl.scissor(vx, vy, vw, vh);
    const vp = mul4(perspective(36 * Math.PI / 180, vw / vh, nearP, 60.0), lookAt(eye, tgt, [0, 1, 0]));

    // Floor
    gl.useProgram(floorProg);
    gl.uniformMatrix4fv(uFloorVP, false, vp);
    gl.uniform2f(uFloorBody, pelvis[0], pelvis[2]);
    gl.bindVertexArray(floorVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // 206 Real MRI Bones + Teeth/Eyes/Ears/Nose
    gl.useProgram(boneProg);
    gl.uniformMatrix4fv(uBoneVP, false, vp);
    gl.uniformMatrix4fv(uBoneSeg, false, mats);
    gl.uniform3f(uBoneCam, eye[0], eye[1], eye[2]);
    gl.bindVertexArray(boneVao);
    gl.drawElements(gl.TRIANGLES, boneIndexCount, gl.UNSIGNED_INT, 0);

    // Live 3D Anatomical Body + Craniofacial Muscle Bellies + Tendons
    gl.useProgram(muscProg);
    gl.uniformMatrix4fv(uMuscVP, false, vp);
    gl.uniform3f(uMuscCam, eye[0], eye[1], eye[2]);
    gl.bindVertexArray(muscVao);
    gl.drawElements(gl.TRIANGLES, muscCount, gl.UNSIGNED_INT, 0);
  };

  if (CLOSEUP) {
    const ht = [head[0], head[1] + 0.015, head[2] + 0.025];
    const az = 0.62 + 0.45 * Math.sin(tSec * 1.05);
    const d34 = 0.52;
    const eye34 = [
      ht[0] + (Math.sin(az) * rx + Math.cos(az) * fx) * d34,
      ht[1] + 0.04,
      ht[2] + (Math.sin(az) * rz + Math.cos(az) * fz) * d34,
    ];
    drawPass(0, 0, 820, H, eye34, ht, 0.02);
    gl.scissor(820, 0, 2, H);
    gl.clearColor(0.24, 0.29, 0.36, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const dFr = 0.48;
    const eyeFr = [ht[0] + fx * dFr, ht[1] + 0.01, ht[2] + fz * dFr];
    drawPass(822, 0, W - 822, H, eyeFr, ht, 0.02);
  } else {
    const camS = ${Math.max(0.68, actorStature).toFixed(4)};
    const tgt = [smoothCamX, 0.90 * ${actorStature.toFixed(4)}, smoothCamZ];
    // Left Panel (820px): Dramatic 3/4 tracking view with gentle cinematic azimuth drift
    const az = 1.18 + 0.28 * Math.sin(tSec * 0.55); // ~68 deg +/- 16 deg side-3/4 view
    const dist34 = 3.15 * camS;
    const eye34 = [
      smoothCamX + (Math.sin(az) * rx + Math.cos(az) * fx) * dist34,
      1.18 * camS,
      smoothCamZ + (Math.sin(az) * rz + Math.cos(az) * fz) * dist34,
    ];
    drawPass(0, 0, 820, H, eye34, tgt);

    // Subtle vertical divider bar
    gl.scissor(820, 0, 2, H);
    gl.clearColor(0.24, 0.29, 0.36, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    // Right Panel (458px): Crisp Head-On Front tracking view
    const distFr = 3.25 * camS;
    const eyeFr = [smoothCamX + fx * distFr, 1.02 * camS, smoothCamZ + fz * distFr];
    drawPass(822, 0, W - 822, H, eyeFr, [smoothCamX, 0.90 * ${actorStature.toFixed(4)}, smoothCamZ]);
  }

  gl.disable(gl.SCISSOR_TEST);
  return true;
};
</script></body></html>`;

const server = createDevServer();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = server.address().port;

const useCpuGl = args.includes('--cpu');
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: useCpuGl
    ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-webgl']
    : ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'],
});

try {
  const page = await browser.newPage({ viewport: { width: W_IMG, height: H_IMG } });
  page.on('pageerror', (e) => console.error('[pageerror]', e));
  await page.route('**/__anatomy', (r) => r.fulfill({ contentType: 'text/html', body: HTML }));
  await page.route('**/__skel.bin', (r) => r.fulfill({ contentType: 'application/octet-stream', body: skelBytes }));
  await page.route('**/__frame/*', (r) => {
    const idx = Number(r.request().url().split('/').pop());
    const fr = frames[idx];
    const totalBytes = fr.mats.byteLength + fr.pts.byteLength + fr.acts.byteLength;
    const combined = Buffer.allocUnsafe(totalBytes);
    Buffer.from(fr.mats.buffer, fr.mats.byteOffset, fr.mats.byteLength).copy(combined, 0);
    Buffer.from(fr.pts.buffer, fr.pts.byteOffset, fr.pts.byteLength).copy(combined, fr.mats.byteLength);
    Buffer.from(fr.acts.buffer, fr.acts.byteOffset, fr.acts.byteLength).copy(combined, fr.mats.byteLength + fr.pts.byteLength);
    r.fulfill({ contentType: 'application/octet-stream', body: combined });
  });

  await page.goto(`http://127.0.0.1:${port}/__anatomy`);
  const initInfo = await page.evaluate((meta) => window.initAnatomy(meta), lineMeta);
  console.log(`WebGL2 loaded ${initInfo.vc} bone verts (${initInfo.ic / 3} tris) + ${lineMeta.length} 3D muscle lines.`);

  fs.mkdirSync(path.dirname(outBase), { recursive: true });
  const ff = spawn('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-f', 'image2pipe', '-vcodec', 'png', '-r', '25', '-i', '-',
    '-c:v', 'libx264', '-crf', '17', '-preset', 'fast', '-pix_fmt', 'yuv420p',
    `${outBase}.mp4`,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });

  const cdp = await page.context().newCDPSession(page);
  const t0 = performance.now();
  for (let i = 0; i < frames.length; i++) {
    const fr = frames[i];
    await page.evaluate(({ i, p, h, fx, fz, t }) => window.renderFrame(i, p, h, fx, fz, t), {
      i, p: fr.pelvis, h: fr.head, fx: fr.fwd[0], fz: fr.fwd[1], t: fr.t,
    });
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip: { x: 0, y: 0, width: W_IMG, height: H_IMG, scale: 1 },
    });
    const buf = Buffer.from(data, 'base64');
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
  }
  ff.stdin.end();
  await new Promise((r) => ff.on('close', r));
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error', '-i', `${outBase}.mp4`,
    '-vf', `select='not(mod(n\\,${Math.max(1, Math.floor(frames.length / 12))}))',scale=640:-1,tile=4x3`,
    '-frames:v', '1', `${outBase}_sheet.png`,
  ]);
  console.log(`Rendered ${frames.length} frames in ${((performance.now() - t0) / 1000).toFixed(1)}s -> ${outBase}.mp4 & ${outBase}_sheet.png`);
} finally {
  await browser.close();
  server.close();
}
