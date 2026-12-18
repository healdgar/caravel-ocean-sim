// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Retargets Apple Vision 3D + MV-HEVC Spatial Video 17-joint metric poses into Waterworld's
// 47-DOF Featherstone joint space (q[41]), segments real human motion clips, and prints a direct
// biomechanical diff against Waterworld's live torque-driven policy!

import fs from 'node:fs';
import path from 'node:path';
import { BIPED_J, BIPED_NUM_JOINTS, BIPED_CONTROL_DT } from '../js/biped-torque-sim.js';
import { createBipedTorqueController, stepBipedTorqueController, resetBipedTorqueController } from '../js/biped-torque-controller.js';

const IN_PATH = process.argv[2] || '/Users/alexwall/.gemini/antigravity/brain/462e7af4-2172-4338-9e28-07774eef61aa/scratch/img1346_pose3d.json';
const OUT_PATH = process.argv[3] || '/Users/alexwall/dev/waterworld/assets/mocap/spatial-human-ref-01.json';

const raw = JSON.parse(fs.readFileSync(IN_PATH, 'utf8'));
const frames = raw.frames;
console.log(`Loaded ${frames.length} 3D frames (${raw.dualEyeFrames} dual-eye MV-HEVC) from ${raw.source} (${raw.fps.toFixed(2)} fps, ${raw.durationS.toFixed(2)}s)`);

// Vector helpers
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const n = norm(a); return n > 1e-6 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 1, 0]; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const R2D = 180 / Math.PI;

// First inspect Vision 3D coordinate conventions on a clean quiet-standing frame (t ~ 28.0s)
const standSample = frames.find(f => f.t >= 28.0 && f.joints3D.root && f.joints3D.leftHip && f.joints3D.rightHip && f.joints3D.leftAnkle);
if (standSample) {
  const j = standSample.joints3D;
  console.log('\n=== Coordinate Sanity Check (t=' + standSample.t.toFixed(2) + 's, bodyHeightM=' + standSample.bodyHeightM.toFixed(3) + ') ===');
  console.log('  root:', j.root.map(v => v.toFixed(3)), 'spine:', j.spine.map(v => v.toFixed(3)), 'cSh:', j.centerShoulder.map(v => v.toFixed(3)), 'head:', j.centerHead.map(v => v.toFixed(3)));
  console.log('  hipL:', j.leftHip.map(v => v.toFixed(3)), 'hipR:', j.rightHip.map(v => v.toFixed(3)), 'ankL:', j.leftAnkle.map(v => v.toFixed(3)), 'ankR:', j.rightAnkle.map(v => v.toFixed(3)));
  if (standSample.stereoDepthM) {
    const sZ = Object.values(standSample.stereoDepthM);
    const medStereo = sZ.sort((a, b) => a - b)[Math.floor(sZ.length / 2)];
    console.log('  Vision3D root.z:', j.root[2].toFixed(3), 'm | MV-HEVC stereo median depth:', medStereo?.toFixed(3), 'm');
  }
}

// Note: Apple Vision 3D `recognizedPoint(jn).position` is in root-relative or camera-relative meters.
// Detect automatically whether root is at (0,0,0) (root-relative) or camera-space!
const rootMag = standSample ? norm(standSample.joints3D.root) : 0;
console.log('  Vision 3D frame mode:', rootMag < 0.05 ? 'ROOT-RELATIVE (origin at pelvis)' : 'CAMERA-SPACE (metric world position)');

// Estimate gravity-aligned "world up" from quiet standing (t in [27, 32]s)
const quietFrames = frames.filter(f => f.t >= 27.0 && f.t <= 32.0 && f.joints3D.leftAnkle && f.joints3D.rightAnkle && f.joints3D.topHead);
let upAccum = [0, 0, 0];
let ankleYMin = 99;
for (const f of quietFrames) {
  const j = f.joints3D;
  const midAnk = scale(add(j.leftAnkle, j.rightAnkle), 0.5);
  const vUp = unit(sub(j.topHead, midAnk));
  upAccum = add(upAccum, vUp);
  ankleYMin = Math.min(ankleYMin, midAnk[1]);
}
const worldUp = unit(upAccum);
console.log('  Estimated vertical worldUp:', worldUp.map(v => v.toFixed(4)), '| stand bodyHeight median:',
  quietFrames.length ? quietFrames[Math.floor(quietFrames.length / 2)].bodyHeightM.toFixed(3) + ' m' : 'n/a');

// Compute exact 47-DOF Featherstone joint angles from one 17-joint Vision 3D frame.
// Waterworld Featherstone sign conventions (verified against js/biped-torque-sim.js):
//   Body local axes: +X = anatomical LEFT, +Y = UP, +Z = FORWARD!
//   LUMBAR_PITCH / THORAX_PITCH / NECK_PITCH: + = lean FORWARD (+Z), - = lean BACK (-Z)
//   LUMBAR_ROLL  / THORAX_ROLL  / NECK_ROLL : + = lean LEFT (+X),    - = lean RIGHT (-X)
//   HIP_L/R_PITCH: + = thigh FLEXED FORWARD (+Z), - = thigh EXTENDED BACK (-Z)
//   HIP_L/R_ROLL:  + = ABDUCTION outward (+X for L, -X for R)
//   KNEE_L/R:      + = FLEXION (0 = straight, +pi/2 = 90 deg bent)
//   SHOULDER_L/R_PITCH: + = arm SWUNG FORWARD (+Z), - = arm SWUNG BACK (-Z)
//   SHOULDER_L/R_ROLL:  + = arm ABDUCTED OUTWARD (+X for L, -X for R)
//   ELBOW_L/R:     + = FLEXION (0 = straight, +pi/2 = 90 deg bent)
function retargetFrame(f) {
  const j = f.joints3D;
  const req = ['root', 'spine', 'centerShoulder', 'centerHead', 'topHead',
    'leftShoulder', 'leftElbow', 'leftWrist', 'rightShoulder', 'rightElbow', 'rightWrist',
    'leftHip', 'leftKnee', 'leftAnkle', 'rightHip', 'rightKnee', 'rightAnkle'];
  for (const k of req) if (!j[k]) return null;

  // 1. Pelvis basis (leftX, upY, fwdZ):
  //    In right-handed (+X=left, +Y=up, +Z=fwd): leftX x upY = fwdZ!
  const hipL = j.leftHip, hipR = j.rightHip;
  const hipLeftRaw = unit(sub(hipL, hipR));
  const pelvUp = unit(sub(j.spine, j.root));
  const pelvFwd = unit(cross(hipLeftRaw, pelvUp));
  const pelvLeft = unit(cross(pelvUp, pelvFwd));

  // Verify forward direction consistency with knees/shins or shoulder-to-head when needed:
  // (leftX x upY = +Z forward in right-handed frame, check with Vision 3D where +X is camera-right, +Y is up, +Z is toward viewer:
  //  when facing camera: leftHip is at +X_cam, rightHip is at -X_cam -> hipLeftRaw = +X_cam, pelvUp = +Y_cam -> cross(+X, +Y) = +Z_cam = FORWARD toward viewer! EXACT!)
  const toPelv = (v) => [dot(v, pelvLeft), dot(v, pelvUp), dot(v, pelvFwd)];

  // Pelvis world tilt relative to gravity worldUp (in heading-aligned frame)
  const horizFwd = unit(sub(pelvFwd, scale(worldUp, dot(pelvFwd, worldUp))));
  const horizLeft = unit(cross(worldUp, horizFwd));
  const pelvisWorldPitch = Math.atan2(dot(pelvUp, horizFwd), dot(pelvUp, worldUp)); // + = tilted forward
  const pelvisWorldRoll  = Math.atan2(dot(pelvUp, horizLeft), dot(pelvUp, worldUp)); // + = tilted left

  // 2. Lumbar (pelvis -> spine -> centerShoulder split):
  const lumVec = unit(sub(j.spine, j.root));
  const thVec  = unit(sub(j.centerShoulder, j.spine));
  const thInPelv = toPelv(thVec);
  // Total pelvis->thorax bend split naturally (45% lumbar, 55% thorax) PLUS direct spine->centerShoulder curvature!
  const shLeftRaw = unit(sub(j.leftShoulder, j.rightShoulder));
  const thFwd = unit(cross(shLeftRaw, thVec));
  const thLeft = unit(cross(thVec, thFwd));
  const toTh = (v) => [dot(v, thLeft), dot(v, thVec), dot(v, thFwd)];

  const spineBendPitch = Math.atan2(thInPelv[2], thInPelv[1]); // + = forward flex
  const spineBendRoll  = Math.atan2(thInPelv[0], thInPelv[1]); // + = left bend
  const shLeftInPelv = toPelv(shLeftRaw);
  const spineYaw = Math.atan2(-shLeftInPelv[2], shLeftInPelv[0]); // + = left shoulder rotated back? Wait: +Y rot turns +X toward -Z -> atan2(-z, x)!

  const lumbarPitch = clamp(spineBendPitch * 0.45, -0.35, 0.85);
  const thoraxPitch = clamp(spineBendPitch * 0.55, -0.25, 0.70);
  const lumbarRoll  = clamp(spineBendRoll * 0.48, -0.42, 0.42);
  const thoraxRoll  = clamp(spineBendRoll * 0.52, -0.42, 0.42);
  const lumbarYaw   = clamp(spineYaw * 0.40, -0.45, 0.45);
  const thoraxYaw   = clamp(spineYaw * 0.60, -0.55, 0.55);

  const thoraxWorldPitch = Math.atan2(dot(thVec, horizFwd), dot(thVec, worldUp));

  // 3. Neck / Head (centerShoulder -> centerHead -> topHead in thorax frame)
  const headVec = unit(sub(j.topHead, j.centerShoulder));
  const hdInTh = toTh(headVec);
  const neckPitch = clamp(Math.atan2(hdInTh[2], hdInTh[1]), -0.65, 0.70);
  const neckRoll  = clamp(Math.atan2(hdInTh[0], hdInTh[1]), -0.48, 0.48);
  const headWorldPitch = Math.atan2(dot(headVec, horizFwd), dot(headVec, worldUp));

  // 4. Lower Limbs (Hips & Knees)
  const legAngles = (hip, knee, ankle, sideSign) => {
    const thigh = unit(sub(knee, hip)); // points DOWN (-Y) when standing
    const shin  = unit(sub(ankle, knee));
    const thP = toPelv(thigh);
    // Standing thigh = (0, -1, 0). Swinging thigh FORWARD puts thigh toward +Z => atan2(thP[2], -thP[1]) > 0!
    const hipPitch = clamp(Math.atan2(thP[2], -thP[1]), -0.55, 1.95);
    // Abduction outward: +X for left (sideSign=+1), -X for right (sideSign=-1)
    const hipRoll  = clamp(Math.atan2(sideSign * thP[0], -thP[1]), -0.35, 0.95);
    // Knee flexion angle: angle between thigh direction and shin direction (0 = straight, + = flexed!)
    const kneeFlex = clamp(Math.acos(clamp(dot(thigh, shin), -1, 1)), 0, 2.35);
    return { hipPitch, hipRoll, kneeFlex };
  };
  const legL = legAngles(j.leftHip, j.leftKnee, j.leftAnkle, +1);
  const legR = legAngles(j.rightHip, j.rightKnee, j.rightAnkle, -1);

  // 5. Upper Limbs (Shoulders & Elbows)
  const armAngles = (sh, elb, wr, sideSign) => {
    const ua = unit(sub(elb, sh)); // points DOWN (-Y) at rest
    const fa = unit(sub(wr, elb));
    const uaT = toTh(ua);
    // Swinging arm FORWARD puts ua toward +Z => atan2(uaT[2], -uaT[1]) > 0!
    const shPitch = clamp(Math.atan2(uaT[2], -uaT[1]), -1.1, 2.8);
    // Abduction outward: +X for left (+1), -X for right (-1)
    const shRoll  = clamp(Math.atan2(sideSign * uaT[0], -uaT[1]), -0.35, 2.4);
    const elbFlex = clamp(Math.acos(clamp(dot(ua, fa), -1, 1)), 0, 2.55);
    return { shPitch, shRoll, elbFlex };
  };
  const armL = armAngles(j.leftShoulder, j.leftElbow, j.leftWrist, +1);
  const armR = armAngles(j.rightShoulder, j.rightElbow, j.rightWrist, -1);

  // Pelvis height above lowest ankle (meter-accurate clearance!)
  const pelvH = Math.max(dot(sub(j.root, j.leftAnkle), worldUp), dot(sub(j.root, j.rightAnkle), worldUp)) + 0.08;
  const footSep = norm(sub(j.leftAnkle, j.rightAnkle));
  const stanceWidth = Math.abs(dot(sub(j.leftAnkle, j.rightAnkle), horizLeft));
  const footFwdDiff = dot(sub(j.leftAnkle, j.rightAnkle), horizFwd);
  const handFwdDiff = dot(sub(j.leftWrist, j.rightWrist), horizFwd);
  // Hand lateral clearance from pelvis midline
  const handLatL = dot(sub(j.leftWrist, j.root), pelvLeft);
  const handLatR = -dot(sub(j.rightWrist, j.root), pelvLeft);

  // Pack full 41-joint q vector (with biological defaults for wrist/toe not observed by 17-joint skeleton)
  const q = new Array(BIPED_NUM_JOINTS).fill(0);
  q[BIPED_J.LUMBAR_PITCH] = lumbarPitch; q[BIPED_J.LUMBAR_ROLL] = lumbarRoll; q[BIPED_J.LUMBAR_YAW] = lumbarYaw;
  q[BIPED_J.THORAX_PITCH] = thoraxPitch; q[BIPED_J.THORAX_ROLL] = thoraxRoll; q[BIPED_J.THORAX_YAW] = thoraxYaw;
  q[BIPED_J.NECK_PITCH] = neckPitch; q[BIPED_J.NECK_ROLL] = neckRoll;
  q[BIPED_J.HIP_L_PITCH] = legL.hipPitch; q[BIPED_J.HIP_L_ROLL] = legL.hipRoll; q[BIPED_J.KNEE_L] = legL.kneeFlex;
  q[BIPED_J.HIP_R_PITCH] = legR.hipPitch; q[BIPED_J.HIP_R_ROLL] = legR.hipRoll; q[BIPED_J.KNEE_R] = legR.kneeFlex;
  q[BIPED_J.SHOULDER_L_PITCH] = armL.shPitch; q[BIPED_J.SHOULDER_L_ROLL] = armL.shRoll; q[BIPED_J.ELBOW_L] = armL.elbFlex;
  q[BIPED_J.SHOULDER_R_PITCH] = armR.shPitch; q[BIPED_J.SHOULDER_R_ROLL] = armR.shRoll; q[BIPED_J.ELBOW_R] = armR.elbFlex;

  return {
    t: f.t,
    frame: f.frame,
    pelvH,
    pelvisWorldPitch,
    pelvisWorldRoll,
    thoraxWorldPitch,
    headWorldPitch,
    stanceWidth,
    footSep,
    footFwdDiff,
    handFwdDiff,
    handLatL,
    handLatR,
    q,
  };
}

const retargeted = frames.map(retargetFrame).filter(Boolean);
console.log(`Retargeted ${retargeted.length}/${frames.length} valid 47-DOF frames.`);

// Summarize segments directly from the inspected timeline of IMG_1346.MOV!
const segments = [
  { name: 'walk_front_back', t0: 5.0,  t1: 12.5 },
  { name: 'walk_side',       t0: 14.0, t1: 25.5 },
  { name: 'stand_quiet',     t0: 27.0, t1: 33.5 },
  { name: 'floor_getup',     t0: 34.5, t1: 46.5 },
  { name: 'jump',            t0: 47.0, t1: 54.0 },
  { name: 'sea_sway',        t0: 54.5, t1: 59.5 },
  { name: 'sprint_drive',    t0: 61.0, t1: 70.0 },
];

function summarizeHuman(name, list) {
  const mean = (fn) => list.reduce((s, x) => s + fn(x), 0) / Math.max(1, list.length);
  const minV = (fn) => list.reduce((m, x) => Math.min(m, fn(x)), 1e9);
  const maxV = (fn) => list.reduce((m, x) => Math.max(m, fn(x)), -1e9);
  // Arm-leg opposition correlation
  let xy = 0, xx = 0, yy = 0;
  for (const x of list) { xy += x.footFwdDiff * x.handFwdDiff; xx += x.footFwdDiff ** 2; yy += x.handFwdDiff ** 2; }
  const armR = (xx > 1e-5 && yy > 1e-5) ? xy / Math.sqrt(xx * yy) : 0;

  return {
    name, n: list.length,
    pelvH: mean(x => x.pelvH),
    minPelvH: minV(x => x.pelvH),
    maxPelvH: maxV(x => x.pelvH),
    pelvPitchDeg: mean(x => x.pelvisWorldPitch) * R2D,
    thWorldPitchDeg: mean(x => x.thoraxWorldPitch) * R2D,
    hdWorldPitchDeg: mean(x => x.headWorldPitch) * R2D,
    lumDeg: mean(x => x.q[BIPED_J.LUMBAR_PITCH]) * R2D,
    thDeg: mean(x => x.q[BIPED_J.THORAX_PITCH]) * R2D,
    nkDeg: mean(x => x.q[BIPED_J.NECK_PITCH]) * R2D,
    minLumDeg: minV(x => x.q[BIPED_J.LUMBAR_PITCH]) * R2D,
    minThDeg: minV(x => x.q[BIPED_J.THORAX_PITCH]) * R2D,
    kneeMinDeg: minV(x => Math.min(x.q[BIPED_J.KNEE_L], x.q[BIPED_J.KNEE_R])) * R2D,
    kneeMaxDeg: maxV(x => Math.max(x.q[BIPED_J.KNEE_L], x.q[BIPED_J.KNEE_R])) * R2D,
    hipMinDeg: minV(x => Math.min(x.q[BIPED_J.HIP_L_PITCH], x.q[BIPED_J.HIP_R_PITCH])) * R2D,
    hipMaxDeg: maxV(x => Math.max(x.q[BIPED_J.HIP_L_PITCH], x.q[BIPED_J.HIP_R_PITCH])) * R2D,
    elbMeanDeg: mean(x => 0.5 * (x.q[BIPED_J.ELBOW_L] + x.q[BIPED_J.ELBOW_R])) * R2D,
    elbMaxDeg: maxV(x => Math.max(x.q[BIPED_J.ELBOW_L], x.q[BIPED_J.ELBOW_R])) * R2D,
    shRollMeanDeg: mean(x => 0.5 * (x.q[BIPED_J.SHOULDER_L_ROLL] + x.q[BIPED_J.SHOULDER_R_ROLL])) * R2D,
    shRollMaxDeg: maxV(x => Math.max(x.q[BIPED_J.SHOULDER_L_ROLL], x.q[BIPED_J.SHOULDER_R_ROLL])) * R2D,
    shPitchRangeDeg: (maxV(x => Math.max(x.q[BIPED_J.SHOULDER_L_PITCH], x.q[BIPED_J.SHOULDER_R_PITCH])) - minV(x => Math.min(x.q[BIPED_J.SHOULDER_L_PITCH], x.q[BIPED_J.SHOULDER_R_PITCH]))) * R2D,
    handLatMinCm: minV(x => Math.min(x.handLatL, x.handLatR)) * 100,
    handLatMeanCm: mean(x => 0.5 * (x.handLatL + x.handLatR)) * 100,
    stanceWidthCm: mean(x => x.stanceWidth) * 100,
    armR,
  };
}

// Also measure our CURRENT Waterworld v1.0.1305 47-DOF Torque Policy on exact same metrics!
function measureCurrentPolicy(mode, cmdSpeed) {
  const c = createBipedTorqueController({ sex: 'male' });
  const rows = [];
  for (let k = 0; k < 240; k++) {
    stepBipedTorqueController(c, { cmdSpeed, desiredHeading: 0 }, 1 / 60);
    if (k >= 90) {
      const s = c.state, R = s.R_w;
      const h = Math.atan2(R[2], R[8]), ch = Math.cos(h), sh = Math.sin(h);
      const pitchOf = (b) => Math.atan2(R[b * 9 + 1] * sh + R[b * 9 + 7] * ch, R[b * 9 + 4]);
      const footFwdDiff = (s.footPosL[0] - s.footPosR[0]) * sh + (s.footPosL[2] - s.footPosR[2]) * ch;
      const handFwdDiff = (s.handPosL[0] - s.handPosR[0]) * sh + (s.handPosL[2] - s.handPosR[2]) * ch;
      const handLatL = (s.handPosL[0] - s.pos[0]) * ch - (s.handPosL[2] - s.pos[2]) * sh;
      const handLatR = -((s.handPosR[0] - s.pos[0]) * ch - (s.handPosR[2] - s.pos[2]) * sh);
      const stanceWidth = Math.abs((s.footPosL[0] - s.footPosR[0]) * ch - (s.footPosL[2] - s.footPosR[2]) * sh);
      rows.push({
        pelvH: s.pos[1],
        pelvisWorldPitch: pitchOf(0),
        thoraxWorldPitch: pitchOf(6),
        headWorldPitch: pitchOf(9),
        stanceWidth,
        footFwdDiff,
        handFwdDiff,
        handLatL,
        handLatR,
        q: Array.from(s.q),
      });
    }
  }
  return summarizeHuman(`WW_v1305_${mode}`, rows);
}

const humanStats = {};
console.log('\n================ REAL HUMAN SPATIAL 3D BIOMECHANICS (IMG_1346.MOV) ================');
for (const seg of segments) {
  const subList = retargeted.filter(x => x.t >= seg.t0 && x.t <= seg.t1);
  const st = summarizeHuman(seg.name, subList);
  humanStats[seg.name] = st;
  console.log(
    `${seg.name.padEnd(16)} (n=${String(st.n).padStart(3)}) | ` +
    `pelvPitch=${st.pelvPitchDeg.toFixed(1).padStart(5)}° thW=${st.thWorldPitchDeg.toFixed(1).padStart(5)}° hdW=${st.hdWorldPitchDeg.toFixed(1).padStart(5)}° | ` +
    `lum=${st.lumDeg.toFixed(1).padStart(5)}° th=${st.thDeg.toFixed(1).padStart(5)}° nk=${st.nkDeg.toFixed(1).padStart(5)}° | ` +
    `kn=${st.kneeMinDeg.toFixed(0).padStart(2)}..${st.kneeMaxDeg.toFixed(0).padStart(3)}° hip=${st.hipMinDeg.toFixed(0).padStart(3)}..${st.hipMaxDeg.toFixed(0).padStart(2)}° | ` +
    `elb=${st.elbMeanDeg.toFixed(0).padStart(2)}°(max ${st.elbMaxDeg.toFixed(0).padStart(3)}°) shR=${st.shRollMeanDeg.toFixed(0).padStart(2)}° armR=${st.armR.toFixed(2)} | ` +
    `handLat=${st.handLatMeanCm.toFixed(0)}cm footW=${st.stanceWidthCm.toFixed(0)}cm`
  );
}

console.log('\n================ CURRENT WATERWORLD 47-DOF POLICY (v1.0.1305) =====================');
const wwStand = measureCurrentPolicy('stand', 0);
const wwWalk  = measureCurrentPolicy('walk', 1.6);
const wwRun   = measureCurrentPolicy('run', 3.6);
for (const st of [wwStand, wwWalk, wwRun]) {
  console.log(
    `${st.name.padEnd(16)} (n=${String(st.n).padStart(3)}) | ` +
    `pelvPitch=${st.pelvPitchDeg.toFixed(1).padStart(5)}° thW=${st.thWorldPitchDeg.toFixed(1).padStart(5)}° hdW=${st.hdWorldPitchDeg.toFixed(1).padStart(5)}° | ` +
    `lum=${st.lumDeg.toFixed(1).padStart(5)}° th=${st.thDeg.toFixed(1).padStart(5)}° nk=${st.nkDeg.toFixed(1).padStart(5)}° | ` +
    `kn=${st.kneeMinDeg.toFixed(0).padStart(2)}..${st.kneeMaxDeg.toFixed(0).padStart(3)}° hip=${st.hipMinDeg.toFixed(0).padStart(3)}..${st.hipMaxDeg.toFixed(0).padStart(2)}° | ` +
    `elb=${st.elbMeanDeg.toFixed(0).padStart(2)}°(max ${st.elbMaxDeg.toFixed(0).padStart(3)}°) shR=${st.shRollMeanDeg.toFixed(0).padStart(2)}° armR=${st.armR.toFixed(2)} | ` +
    `handLat=${st.handLatMeanCm.toFixed(0)}cm footW=${st.stanceWidthCm.toFixed(0)}cm`
  );
}

// Print detailed 0.5s timeline of the real human floor get-up (t = 34.5..46.5s) and jump (t = 47.0..54.0s)!
console.log('\n=== REAL HUMAN FLOOR GET-UP TIMELINE (t=34.5..46.5s, 0.5s steps) ===');
for (let tt = 34.5; tt <= 46.5; tt += 0.5) {
  const f = retargeted.find(x => Math.abs(x.t - tt) < 0.04);
  if (!f) continue;
  console.log(`  t=${f.t.toFixed(1)}s | pelvH=${f.pelvH.toFixed(2)}m pelvP=${(f.pelvisWorldPitch*R2D).toFixed(0).padStart(4)}° thW=${(f.thoraxWorldPitch*R2D).toFixed(0).padStart(4)}° | lum=${(f.q[0]*R2D).toFixed(0).padStart(3)}° th=${(f.q[3]*R2D).toFixed(0).padStart(3)}° | hipL/R=${(f.q[9]*R2D).toFixed(0).padStart(3)}/${(f.q[16]*R2D).toFixed(0).padStart(3)}° knL/R=${(f.q[12]*R2D).toFixed(0).padStart(3)}/${(f.q[19]*R2D).toFixed(0).padStart(3)}° | shL/R=${(f.q[24]*R2D).toFixed(0).padStart(3)}/${(f.q[33]*R2D).toFixed(0).padStart(3)}° elbL/R=${(f.q[27]*R2D).toFixed(0).padStart(3)}/${(f.q[36]*R2D).toFixed(0).padStart(3)}°`);
}

// Save compact quantized 47-DOF reference dataset for DeepMimic/AMP training!
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
const outObj = {
  source: raw.source,
  fps: raw.fps,
  stereoBaselineM: raw.stereoBaselineM,
  hfovDeg: raw.hfovDeg,
  dualEyeFrames: raw.dualEyeFrames,
  humanStats,
  clips: segments.map(seg => {
    const subList = retargeted.filter(x => x.t >= seg.t0 && x.t <= seg.t1);
    return {
      name: seg.name,
      t0: seg.t0,
      t1: seg.t1,
      fps: raw.fps,
      frames: subList.map(x => ({
        t: Number(x.t.toFixed(3)),
        pelvH: Number(x.pelvH.toFixed(3)),
        pelvP: Number(x.pelvisWorldPitch.toFixed(3)),
        thP: Number(x.thoraxWorldPitch.toFixed(3)),
        hdP: Number(x.headWorldPitch.toFixed(3)),
        // Key 18 active joints rounded to 0.001 rad for compact storage
        j: [
          BIPED_J.LUMBAR_PITCH, BIPED_J.LUMBAR_ROLL, BIPED_J.LUMBAR_YAW,
          BIPED_J.THORAX_PITCH, BIPED_J.THORAX_ROLL, BIPED_J.THORAX_YAW,
          BIPED_J.NECK_PITCH, BIPED_J.NECK_ROLL,
          BIPED_J.HIP_L_PITCH, BIPED_J.HIP_L_ROLL, BIPED_J.KNEE_L,
          BIPED_J.HIP_R_PITCH, BIPED_J.HIP_R_ROLL, BIPED_J.KNEE_R,
          BIPED_J.SHOULDER_L_PITCH, BIPED_J.SHOULDER_L_ROLL, BIPED_J.ELBOW_L,
          BIPED_J.SHOULDER_R_PITCH, BIPED_J.SHOULDER_R_ROLL, BIPED_J.ELBOW_R,
        ].map(idx => Number(x.q[idx].toFixed(3))),
      })),
    };
  }),
};
fs.writeFileSync(OUT_PATH, JSON.stringify(outObj));
console.log(`\nSaved compact 47-DOF mocap reference pack -> ${OUT_PATH} (${(fs.statSync(OUT_PATH).size / 1024).toFixed(1)} KB)`);
