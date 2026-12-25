// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Batched live WebGPU runtime for Waterworld's 65-segment, 104-DOF, 803-muscle human body.
// One singleton per GPUDevice: fetches body-male.json + packed specialist motor policies once,
// runs reset + symmetric neural policy + 4x200Hz musculoskeletal ABA physics + 65-segment quaternion
// export inside the main frame's compute pass, binds the live pose buffer directly into
// js/crew-solve.js (@binding(7)) with zero CPU pose readback, and streams compact 24-float telemetry
// through a non-blocking double-buffered MAP_READ ring for camera & navigation sync.
import { buildHumanBody } from './human-body.js';
import { calibrateHumanBody, HB_CONTROL_DT, HB_SUBSTEP_DT } from './human-body-sim.js';
import { createMuscleTeacher } from './human-muscle-teacher.js';
import { humanPolicySpec } from './human-policy.js';
import { humanBodyGpuLayout } from './wgsl/human-body-physics.js';
import { humanBodyLiveModelData, humanBodyPhysicsLiveWgsl } from './wgsl/human-body-physics-live.js';
import {
  HUMAN_BIO_STRIDE,
  humanMorphedBodyLayout,
  neutralHumanBioInput,
  packHumanBioInput,
  bakeHumanMorphedBody,
} from './human-body-morph.js';
import { humanBodyMorphWgsl } from './wgsl/human-body-morph.js';
import {
  MUSC_CMD_STRIDE,
  MUSC_POSE_STRIDE,
  MUSC_TEL_STRIDE,
  MUSC_CMD,
  packHumanActionPoseTable,
  humanMusculoRuntimeWgsl,
} from './wgsl/human-musculo-runtime.js';

export const MUSC_MAX_ACTORS = 96;
export const MUSC_BODY_ASSET = 'assets/crew/human-body/body-male.json';
export const MUSC_GARMENT_PADS_ASSET = 'assets/crew/human-body/garment-pads.json';
export const MUSC_POLICY_MANIFEST_ASSET = 'assets/crew/human-body/motor-policies.json';
export const MUSC_POLICY_BIN_ASSET = 'assets/crew/human-body/motor-policies.bin';

const musculoRuntimes = new WeakMap();

export function getHumanMusculoRuntime(device, shader, crewSolverPromise = null) {
  if (!device) return null;
  let rt = musculoRuntimes.get(device);
  if (rt) return rt;
  rt = createHumanMusculoRuntime(device, shader, crewSolverPromise);
  musculoRuntimes.set(device, rt);
  return rt;
}

export function peekHumanMusculoRuntime(device) {
  return device ? (musculoRuntimes.get(device) ?? null) : null;
}

function createHumanMusculoRuntime(device, shader, crewSolverPromise) {
  const maxActors = MUSC_MAX_ACTORS;
  const cmdData = new Float32Array(maxActors * MUSC_CMD_STRIDE);
  const bioData = new Float32Array(maxActors * HUMAN_BIO_STRIDE);
  const bioScratch = new Float32Array(HUMAN_BIO_STRIDE);
  const bioStandY = new Float32Array(maxActors).fill(0.9534);
  const bioStature = new Float32Array(maxActors).fill(1.0);
  const telCache = new Float32Array(maxActors * MUSC_TEL_STRIDE);
  const allocated = new Uint8Array(maxActors);
  const resetEpoch = new Uint32Array(maxActors);
  const readEpoch = [0, 0];
  let frameEpoch = 0;

  let ready = false;
  let failed = false;
  let errorMsg = null;
  let model = null;
  let spec = null;
  let layout = null;
  let mbLayout = null;
  let garmentOutfits = { bare: new Array(18).fill(0) };
  let manifest = null;
  let skills = {};
  let standPelvisY = 0.9534;

  let buf = null;
  let pipes = null;
  let binds = null;
  let mpStaging = null;
  let mpView = null;
  let maxStepSlots = 3; // stepIdx 0, 1, 2 (dedicated uniform buffers per stepIdx in one pass!)
  let telReadBusy = [false, false];
  let telCopySlot = -1;
  let telCopyCount = 0;
  let telNextSlot = 0;
  const readCount = [0, 0];
  let dirtyCmd = false;
  let anyBioDirty = false;
  let anyResetThisFrame = false;
  let maxTicksThisFrame = 0;
  let debugPoseFrozen = false;
  // Seed neutral adult male BIO across all slots before GPU boot.
  neutralHumanBioInput(bioScratch);
  for (let i = 0; i < maxActors; i++) bioData.set(bioScratch, i * HUMAN_BIO_STRIDE);

  const rt = {
    maxActors,
    get ready() { return ready; },
    get failed() { return failed; },
    get error() { return errorMsg; },
    get skills() { return skills; },
    get standPelvisY() { return standPelvisY; },
    getActorStature(slot) { return (slot >= 0 && slot < maxActors) ? (bioStature[slot] || 1.0) : 1.0; },
    getActorStandY(slot) { return (slot >= 0 && slot < maxActors) ? (bioStandY[slot] || standPelvisY) : standPelvisY; },
    get posesBuffer() { return buf?.poses ?? null; },
    hasSkill(name) { return Object.hasOwn(skills, name); },
    skillSlot(name) { return Object.hasOwn(skills, name) ? skills[name] : -1; },

    freeSlotCount() {
      let free = 0;
      for (let i = 0; i < maxActors; i++) if (!allocated[i]) free++;
      return free;
    },

    allocActor(reserve = 0) {
      if (reserve > 0 && rt.freeSlotCount() <= reserve) return -1;
      for (let i = 0; i < maxActors; i++) {
        if (!allocated[i]) {
          allocated[i] = 1;
          cmdData.fill(0, i * MUSC_CMD_STRIDE, (i + 1) * MUSC_CMD_STRIDE);
          telCache.fill(0, i * MUSC_TEL_STRIDE, (i + 1) * MUSC_TEL_STRIDE);
          neutralHumanBioInput(bioScratch);
          bioData.set(bioScratch, i * HUMAN_BIO_STRIDE);
          bioStandY[i] = standPelvisY;
          bioStature[i] = 1.0;
          anyBioDirty = true;
          cmdData[i * MUSC_CMD_STRIDE + MUSC_CMD.ACTIVE] = 1;
          cmdData[i * MUSC_CMD_STRIDE + MUSC_CMD.MU] = 0.85;
          cmdData[i * MUSC_CMD_STRIDE + MUSC_CMD.GRAV_Y] = -9.80665;
          dirtyCmd = true;
          return i;
        }
      }
      return -1;
    },

    freeActor(slot) {
      if (slot < 0 || slot >= maxActors) return;
      allocated[slot] = 0;
      cmdData.fill(0, slot * MUSC_CMD_STRIDE, (slot + 1) * MUSC_CMD_STRIDE);
      dirtyCmd = true;
    },

    setActorBio(slot, pheno = null, outfitIdOrPads = null) {
      if (slot < 0 || slot >= maxActors) return;
      const pads = Array.isArray(outfitIdOrPads) || ArrayBuffer.isView(outfitIdOrPads)
        ? outfitIdOrPads
        : (typeof outfitIdOrPads === 'string' && garmentOutfits[outfitIdOrPads] ? garmentOutfits[outfitIdOrPads] : garmentOutfits.bare);
      packHumanBioInput(pheno, pads, bioScratch);
      const off = slot * HUMAN_BIO_STRIDE;
      let changed = false;
      for (let k = 0; k < HUMAN_BIO_STRIDE; k++) {
        if (Math.abs(bioData[off + k] - bioScratch[k]) > 1e-5) { bioData[off + k] = bioScratch[k]; changed = true; }
      }
      const female = bioScratch[32] < 0.5;
      const st = bioScratch[0] * (female ? 0.955 : 1.0);
      bioStature[slot] = st;
      bioStandY[slot] = standPelvisY * st;
      if (changed) anyBioDirty = true;
    },

    resetActor(slot, { x = 0, groundY = 0, z = 0, yaw = 0, sx = 0, sz = 0, mu = 0.85, mode = 0 } = {}) {
      if (slot < 0 || slot >= maxActors) return;
      const b = slot * MUSC_CMD_STRIDE;
      const floorD = groundY - sx * x - sz * z;
      cmdData[b + MUSC_CMD.ACTIVE] = 1;
      cmdData[b + MUSC_CMD.FLOOR_D] = floorD;
      cmdData[b + MUSC_CMD.SX] = sx;
      cmdData[b + MUSC_CMD.SZ] = sz;
      cmdData[b + MUSC_CMD.MU] = mu;
      cmdData[b + MUSC_CMD.RESET_FLAG] = 1;
      cmdData[b + MUSC_CMD.RESET_X] = x;
      cmdData[b + MUSC_CMD.RESET_Y] = groundY;
      cmdData[b + MUSC_CMD.RESET_Z] = z;
      cmdData[b + MUSC_CMD.RESET_YAW] = yaw;
      cmdData[b + MUSC_CMD.RESET_MODE] = mode;
      // Seed CPU telemetry cache immediately so frame-0 camera & rendering are exact before first readback.
      const t = slot * MUSC_TEL_STRIDE;
      const sY = bioStandY[slot] || standPelvisY;
      const stS = bioStature[slot] || 1.0;
      const py = groundY + sY;
      telCache[t + 0] = x; telCache[t + 1] = py; telCache[t + 2] = z;
      telCache[t + 3] = yaw;
      telCache[t + 4] = 0; telCache[t + 5] = 0; telCache[t + 6] = 0;
      telCache[t + 7] = x; telCache[t + 8] = py; telCache[t + 9] = z;
      telCache[t + 10] = x + Math.sin(yaw) * 0.08 * stS; telCache[t + 11] = groundY + 1.65 * stS; telCache[t + 12] = z + Math.cos(yaw) * 0.08 * stS;
      telCache[t + 13] = 0; telCache[t + 14] = 1; telCache[t + 15] = 0;
      telCache[t + 16] = Math.sin(yaw); telCache[t + 17] = 0; telCache[t + 18] = Math.cos(yaw);
      telCache[t + 19] = 1;
      telCache[t + 20] = groundY + 1.57 * stS;
      const halfW = 370 * Math.pow(stS, 3);
      telCache[t + 21] = halfW; telCache[t + 22] = halfW;
      telCache[t + 23] = 3; // footL | footR
      resetEpoch[slot] = frameEpoch + 1;
      anyResetThisFrame = true;
      dirtyCmd = true;
    },

    setActorSensors(slot, {
      gaze = null, visHazard = 0, sound = null, soundLevel = 0,
      deckVib = 0, tempSkin = 0, painLevel = 0, painSide = 0,
    } = {}) {
      if (slot < 0 || slot >= maxActors) return;
      const b = slot * MUSC_CMD_STRIDE;
      cmdData[b + MUSC_CMD.GAZE_X] = gaze ? gaze[0] : 0;
      cmdData[b + MUSC_CMD.GAZE_Y] = gaze ? gaze[1] : 0;
      cmdData[b + MUSC_CMD.GAZE_Z] = gaze ? gaze[2] : 0;
      cmdData[b + MUSC_CMD.GAZE_HAS] = gaze ? 1 : 0;
      cmdData[b + MUSC_CMD.VIS_HAZARD] = visHazard;
      cmdData[b + MUSC_CMD.SOUND_X] = sound ? sound[0] : 0;
      cmdData[b + MUSC_CMD.SOUND_Y] = sound ? sound[1] : 0;
      cmdData[b + MUSC_CMD.SOUND_Z] = sound ? sound[2] : 0;
      cmdData[b + MUSC_CMD.SOUND_LEVEL] = sound ? soundLevel : 0;
      cmdData[b + MUSC_CMD.DECK_VIB] = deckVib;
      cmdData[b + MUSC_CMD.TEMP_SKIN] = tempSkin;
      cmdData[b + MUSC_CMD.PAIN_LEVEL] = painLevel;
      cmdData[b + MUSC_CMD.PAIN_SIDE] = painSide;
      dirtyCmd = true;
    },

    setActorCommand(slot, {
      ticks = 0, task = 6, policySlot = 0, speed = 0,
      goalX = 0, goalZ = 0, hasGoal = 0,
      floorD = 0, sx = 0, sz = 0, mu = 0.85,
      gravity = null, externalForce = null, passive = false,
      handForceL = null, handForceR = null, rail = null,
      poseA = -1, poseB = -1, poseT = 0, goalRawX = 0, timeVal = 0,
    } = {}) {
      if (slot < 0 || slot >= maxActors) return;
      const b = slot * MUSC_CMD_STRIDE;
      const tClamped = Math.max(0, Math.min(maxStepSlots, ticks | 0));
      cmdData[b + MUSC_CMD.ACTIVE] = 1;
      cmdData[b + MUSC_CMD.TICKS] = tClamped;
      cmdData[b + MUSC_CMD.TASK] = task;
      cmdData[b + MUSC_CMD.POLICY_SLOT] = Math.max(0, policySlot | 0);
      cmdData[b + MUSC_CMD.SPEED] = speed;
      cmdData[b + MUSC_CMD.GOAL_X] = goalX;
      cmdData[b + MUSC_CMD.GOAL_Z] = goalZ;
      cmdData[b + MUSC_CMD.HAS_GOAL] = hasGoal ? 1 : 0;
      cmdData[b + MUSC_CMD.FLOOR_D] = floorD;
      cmdData[b + MUSC_CMD.SX] = sx;
      cmdData[b + MUSC_CMD.SZ] = sz;
      cmdData[b + MUSC_CMD.MU] = mu;
      cmdData[b + MUSC_CMD.GRAV_X] = gravity ? gravity[0] : 0;
      cmdData[b + MUSC_CMD.GRAV_Y] = gravity ? gravity[1] : -9.80665;
      cmdData[b + MUSC_CMD.GRAV_Z] = gravity ? gravity[2] : 0;
      cmdData[b + MUSC_CMD.EXTF_X] = externalForce ? externalForce[0] : 0;
      cmdData[b + MUSC_CMD.EXTF_Y] = externalForce ? externalForce[1] : 0;
      cmdData[b + MUSC_CMD.EXTF_Z] = externalForce ? externalForce[2] : 0;
      cmdData[b + MUSC_CMD.PASSIVE] = passive ? 1 : 0;
      cmdData[b + MUSC_CMD.HANDFL_X] = handForceL ? handForceL[0] : 0;
      cmdData[b + MUSC_CMD.HANDFL_Y] = handForceL ? handForceL[1] : 0;
      cmdData[b + MUSC_CMD.HANDFL_Z] = handForceL ? handForceL[2] : 0;
      cmdData[b + MUSC_CMD.HANDFR_X] = handForceR ? handForceR[0] : 0;
      cmdData[b + MUSC_CMD.HANDFR_Y] = handForceR ? handForceR[1] : 0;
      cmdData[b + MUSC_CMD.HANDFR_Z] = handForceR ? handForceR[2] : 0;
      cmdData[b + MUSC_CMD.RAIL_MODE] = rail ? rail[0] : 0;
      cmdData[b + MUSC_CMD.RAIL_X] = rail ? rail[1] : 0;
      cmdData[b + MUSC_CMD.RAIL_Y] = rail ? rail[2] : 0;
      cmdData[b + MUSC_CMD.RAIL_Z] = rail ? rail[3] : 0;
      cmdData[b + MUSC_CMD.RAIL_NX] = rail ? rail[4] : 0;
      cmdData[b + MUSC_CMD.RAIL_NZ] = rail ? rail[5] : 0;
      cmdData[b + MUSC_CMD.POSE_A] = poseA;
      cmdData[b + MUSC_CMD.POSE_B] = poseB >= 0 ? poseB : poseA;
      cmdData[b + MUSC_CMD.POSE_T] = poseT;
      cmdData[b + MUSC_CMD.GOAL_RAW_X] = goalRawX;
      cmdData[b + MUSC_CMD.TIME_VAL] = timeVal;
      if (tClamped > maxTicksThisFrame) maxTicksThisFrame = tClamped;
      dirtyCmd = true;
    },

    getTelemetry(slot) {
      const off = slot * MUSC_TEL_STRIDE;
      return telCache.subarray(off, off + MUSC_TEL_STRIDE);
    },

    activeCount() {
      let n = 0;
      for (let i = 0; i < maxActors; i++) if (allocated[i]) n++;
      return n;
    },

    /** Writes an exact 66-vec4f pose into `buf.poses` for visual home/teacher pose validation (pass null to resume). */
    setDebugPose(slot, poseVec4s) {
      if (!ready || !buf?.poses || slot < 0 || slot >= maxActors) return false;
      if (!poseVec4s) { debugPoseFrozen = false; return true; }
      debugPoseFrozen = true;
      const arr = poseVec4s instanceof Float32Array ? poseVec4s : new Float32Array(poseVec4s);
      device.queue.writeBuffer(buf.poses, slot * MUSC_POSE_STRIDE * 16, arr, 0, MUSC_POSE_STRIDE * 4);
      return true;
    },

    /** Encodes all musculoskeletal resets, policy + 4x200Hz physics ticks, and 65-seg pose export into `pass`. */
    encode(pass) {
      if (!ready || !buf || !pipes || debugPoseFrozen) return;
      let count = 0;
      for (let i = maxActors - 1; i >= 0; i--) {
        if (allocated[i]) { count = i + 1; break; }
      }
      if (!count) return;
      if (!anyResetThisFrame && !anyBioDirty && maxTicksThisFrame <= 0) return;

      frameEpoch++;
      const wg = Math.ceil(count / 64);
      device.queue.writeBuffer(buf.cmd, 0, cmdData, 0, count * MUSC_CMD_STRIDE);

      // Update per-step uniform slots (count, stepIdx, weightFloats, 0).
      for (let s = 0; s < maxStepSlots; s++) {
        mpView.setUint32(0, count, true);
        mpView.setUint32(4, s, true);
        mpView.setUint32(8, manifest.weightFloats, true);
        mpView.setUint32(12, 0, true);
        device.queue.writeBuffer(buf.mp[s], 0, mpStaging);
      }

      // Bake per-actor genome/garment MB buffer BEFORE reset/refresh whenever biometrics changed.
      if (anyBioDirty) {
        device.queue.writeBuffer(buf.bio, 0, bioData, 0, count * HUMAN_BIO_STRIDE);
        device.queue.writeBuffer(buf.morphAll, 0, new Uint32Array([count, 1, 0, 0]));
        pass.setPipeline(pipes.morph);
        pass.setBindGroup(0, binds.morphAll);
        pass.dispatchWorkgroups(count);
        anyBioDirty = false;
      }

      if (anyResetThisFrame) {
        pass.setPipeline(pipes.reset);
        pass.setBindGroup(0, binds.act[0]);
        pass.dispatchWorkgroups(wg);
        pass.setPipeline(pipes.refresh);
        pass.setBindGroup(0, binds.phys);
        pass.dispatchWorkgroups(count);
      }

      for (let s = 0; s < maxTicksThisFrame; s++) {
        pass.setPipeline(pipes.act);
        pass.setBindGroup(0, binds.act[s]);
        pass.dispatchWorkgroups(count);
        pass.setPipeline(pipes.step);
        pass.setBindGroup(0, binds.phys);
        pass.dispatchWorkgroups(count);
      }

      pass.setPipeline(pipes.exportPose);
      pass.setBindGroup(0, binds.exportPose);
      pass.dispatchWorkgroups(wg);

      // Clear one-shot per-frame triggers in CPU staging.
      for (let i = 0; i < count; i++) {
        cmdData[i * MUSC_CMD_STRIDE + MUSC_CMD.RESET_FLAG] = 0;
        cmdData[i * MUSC_CMD_STRIDE + MUSC_CMD.TICKS] = 0;
      }
      anyResetThisFrame = false;
      maxTicksThisFrame = 0;
      dirtyCmd = false;

      // Remember that we should copy telemetry after the compute pass closes.
      if (!telReadBusy[telNextSlot]) {
        telCopySlot = telNextSlot;
        telCopyCount = count;
        readEpoch[telCopySlot] = frameEpoch;
        readCount[telCopySlot] = count;
        telNextSlot ^= 1;
      }
    },

    /** Call after compute pass ends, before `device.queue.submit([enc.finish()])`. */
    encodeTelemetryCopy(enc) {
      if (!ready || !buf || telCopySlot < 0) return;
      const slot = telCopySlot;
      const copyCount = Math.max(1, Math.min(maxActors, telCopyCount));
      telCopySlot = -1;
      telCopyCount = 0;
      telReadBusy[slot] = true;
      enc.copyBufferToBuffer(buf.tel, 0, buf.telRead[slot], 0, copyCount * MUSC_TEL_STRIDE * 4);
      rt._pendingReadSlot = slot;
    },

    /** Call immediately after `device.queue.submit([enc.finish()])` to start async non-blocking map. */
    flushTelemetryReadback() {
      const slot = rt._pendingReadSlot;
      if (slot == null || slot < 0 || !buf) return;
      rt._pendingReadSlot = -1;
      const epoch = readEpoch[slot];
      const count = Math.max(1, Math.min(maxActors, readCount[slot] || maxActors));
      const readBuf = buf.telRead[slot];
      readBuf.mapAsync(GPUMapMode.READ, 0, count * MUSC_TEL_STRIDE * 4).then(() => {
        const view = new Float32Array(readBuf.getMappedRange(0, count * MUSC_TEL_STRIDE * 4));
        for (let i = 0; i < count; i++) {
          if (!allocated[i]) continue;
          // Drop stale pre-teleport readbacks cleanly.
          if (epoch < resetEpoch[i]) continue;
          const off = i * MUSC_TEL_STRIDE;
          if (Number.isFinite(view[off]) && Number.isFinite(view[off + 1]) && Number.isFinite(view[off + 2])) {
            telCache.set(view.subarray(off, off + MUSC_TEL_STRIDE), off);
          }
        }
        readBuf.unmap();
        telReadBusy[slot] = false;
      }, () => {
        telReadBusy[slot] = false;
      });
    },
    _pendingReadSlot: -1,
  };

  // Async non-blocking initialization: load body JSON + packed policies + compile WebGPU pipelines.
  (async () => {
    try {
      const localMuscDir = ['assets', 'crew', 'human-body'].join('/');
      const fetchMusc = async (url, localName) => {
        const res = await fetch(url).catch(() => null);
        if (res?.ok) return res;
        const localUrl = `${localMuscDir}/${localName}`;
        if (localUrl === url) return res || { ok: false, status: 0 };
        return fetch(localUrl);
      };
      const [bodyRes, padsRes, manRes, binRes] = await Promise.all([
        fetchMusc(MUSC_BODY_ASSET, 'body-male.json'),
        fetchMusc(MUSC_GARMENT_PADS_ASSET, 'garment-pads.json'),
        fetchMusc(MUSC_POLICY_MANIFEST_ASSET, 'motor-policies.json'),
        fetchMusc(MUSC_POLICY_BIN_ASSET, 'motor-policies.bin'),
      ]);
      if (!bodyRes.ok || !manRes.ok || !binRes.ok) {
        throw new Error(`musculo assets HTTP ${bodyRes.status}/${manRes.status}/${binRes.status}`);
      }
      const [bodyJson, padsJson, manJson, binBuf] = await Promise.all([
        bodyRes.json(),
        padsRes?.ok ? padsRes.json().catch(() => null) : Promise.resolve(null),
        manRes.json(),
        binRes.arrayBuffer(),
      ]);
      if (padsJson?.outfits) garmentOutfits = { ...garmentOutfits, ...padsJson.outfits };
      model = calibrateHumanBody(buildHumanBody(bodyJson));
      // Populate M_TEACH in model.data before uploading to GPU (skipped dynamically per actor when C_MODE=0)!
      createMuscleTeacher(model);
      const withMorph = manJson.withMorph !== false && (manJson.obs ?? 406) >= 400;
      const poseSpec = humanPolicySpec(model, { directMuscle: false, withMorph });
      const muscleSpec = humanPolicySpec(model, { directMuscle: true, withMorph });
      spec = manJson.directMuscle ? muscleSpec : poseSpec;
      const actMax = Math.max(poseSpec.ACT, muscleSpec.ACT);
      layout = humanBodyGpuLayout(model);
      mbLayout = humanMorphedBodyLayout(model);
      manifest = manJson;
      skills = { ...(manJson.skills || {}) };
      standPelvisY = model.standPelvisY;
      const weights = new Float32Array(binBuf);
      const expectedFloats = manJson.totalFloats || manJson.weightFloats;
      if (weights.length < expectedFloats) {
        throw new Error(`motor-policies.bin too short (${weights.length} < ${expectedFloats})`);
      }

      const SU = GPUBufferUsage.STORAGE, CD = GPUBufferUsage.COPY_DST, CS = GPUBufferUsage.COPY_SRC, UN = GPUBufferUsage.UNIFORM;
      const mk = (label, floats, usage) => device.createBuffer({ label, size: Math.max(16, floats * 4), usage });
      const nSub = Math.round(HB_CONTROL_DT / HB_SUBSTEP_DT);
      const physParams = new ArrayBuffer(32), pv = new DataView(physParams);
      pv.setUint32(0, maxActors, true);
      pv.setUint32(4, nSub, true);
      pv.setFloat32(8, HB_CONTROL_DT / nSub, true);
      pv.setFloat32(12, HB_CONTROL_DT, true);
      pv.setUint32(16, 4, true); // maxIter = 4 (exact match to training gym!)

      const liveModel = humanBodyLiveModelData(model);
      const { actQFlat } = packHumanActionPoseTable(model);
      const actQOffset = weights.length;
      mpStaging = new ArrayBuffer(16);
      mpView = new DataView(mpStaging);
      buf = {
        physParams: device.createBuffer({ label: 'musculo phys params', size: 32, usage: UN | CD }),
        morphAll: device.createBuffer({ label: 'musculo morph params', size: 16, usage: UN | CD }),
        mp: Array.from({ length: maxStepSlots }, (_, s) => device.createBuffer({ label: `musculo mp ${s}`, size: 16, usage: UN | CD })),
        model: mk('musculo body model', liveModel.data.length, SU | CD),
        state: mk('musculo body state', maxActors * layout.ST, SU | CD | CS),
        control: mk('musculo body control', maxActors * layout.CT, SU | CD | CS),
        out: mk('musculo body out', maxActors * layout.OU, SU | CS),
        xa: mk('musculo scratch xa', maxActors * layout.XAS, SU),
        xb: mk('musculo scratch xb', maxActors * layout.XBS, SU),
        bio: mk('musculo actor bio', maxActors * HUMAN_BIO_STRIDE, SU | CD),
        mb: mk('musculo morphed bodies', maxActors * mbLayout.MBS, SU | CD | CS),
        cmd: mk('musculo cmd', maxActors * MUSC_CMD_STRIDE, SU | CD),
        weights: mk('musculo policy weights', weights.length + actQFlat.length, SU | CD),
        fa: mk('musculo filtered act', maxActors * actMax, SU | CD),
        poses: mk('musculo live 65-seg poses', maxActors * MUSC_POSE_STRIDE * 4, SU | CD | CS),
        tel: mk('musculo telemetry', maxActors * MUSC_TEL_STRIDE, SU | CS),
        telRead: [
          device.createBuffer({ label: 'musculo tel read 0', size: maxActors * MUSC_TEL_STRIDE * 4, usage: GPUBufferUsage.MAP_READ | CD }),
          device.createBuffer({ label: 'musculo tel read 1', size: maxActors * MUSC_TEL_STRIDE * 4, usage: GPUBufferUsage.MAP_READ | CD }),
        ],
      };
      device.queue.writeBuffer(buf.physParams, 0, physParams);
      device.queue.writeBuffer(buf.morphAll, 0, new Uint32Array([maxActors, 1, 0, 0]));
      device.queue.writeBuffer(buf.model, 0, liveModel.data);
      device.queue.writeBuffer(buf.weights, 0, weights);
      device.queue.writeBuffer(buf.weights, actQOffset * 4, actQFlat);
      device.queue.writeBuffer(buf.bio, 0, bioData);
      // Pre-populate neutral adult male MB across all slots on boot so no slot ever sees a zeroed MB buffer.
      const mb0 = bakeHumanMorphedBody(model, neutralHumanBioInput());
      const mbInit = new Float32Array(maxActors * mbLayout.MBS);
      for (let i = 0; i < maxActors; i++) mbInit.set(mb0, i * mbLayout.MBS);
      device.queue.writeBuffer(buf.mb, 0, mbInit);

      const physCode = humanBodyPhysicsLiveWgsl(model);
      const morphCode = humanBodyMorphWgsl(model);
      const rtCode = humanMusculoRuntimeWgsl(model, poseSpec, muscleSpec, {
        ...(manJson.slotOffsets ? { slotOffsets: manJson.slotOffsets, slotDirectMuscle: manJson.slotDirectMuscle } : {}),
        actQOffset,
      });
      const compileMod = async (code, label) => (shader ? shader(code, label) : device.createShaderModule({ label, code }));
      const [physMod, morphMod, actMod, expMod] = await Promise.all([
        compileMod(physCode, 'musculo body physics'),
        compileMod(morphCode, 'musculo body morph'),
        compileMod(rtCode.resetAndAct, 'musculo policy & reset'),
        compileMod(rtCode.exportPass, 'musculo pose export'),
      ]);
      // Explicit bind group layouts so step/refresh and reset/act share bind groups even when an entry point omits a binding!
      const physBgl = device.createBindGroupLayout({
        label: 'musculo phys bgl',
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        ],
      });
      const actBgl = device.createBindGroupLayout({
        label: 'musculo act bgl',
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        ],
      });
      const physLayout = device.createPipelineLayout({ label: 'musculo phys layout', bindGroupLayouts: [physBgl] });
      const actLayout = device.createPipelineLayout({ label: 'musculo act layout', bindGroupLayouts: [actBgl] });
      const [stepPipe, refreshPipe, morphPipe, resetPipe, actPipe, exportPipe] = await Promise.all([
        device.createComputePipelineAsync({ label: 'musculo step', layout: physLayout, compute: { module: physMod, entryPoint: 'step' } }),
        device.createComputePipelineAsync({ label: 'musculo refresh', layout: physLayout, compute: { module: physMod, entryPoint: 'refresh' } }),
        device.createComputePipelineAsync({ label: 'musculo morph', layout: 'auto', compute: { module: morphMod, entryPoint: 'musculoMorphBody' } }),
        device.createComputePipelineAsync({ label: 'musculo reset', layout: actLayout, compute: { module: actMod, entryPoint: 'musculoReset' } }),
        device.createComputePipelineAsync({ label: 'musculo act', layout: actLayout, compute: { module: actMod, entryPoint: 'musculoAct' } }),
        device.createComputePipelineAsync({ label: 'musculo export', layout: 'auto', compute: { module: expMod, entryPoint: 'musculoExport' } }),
      ]);
      pipes = { step: stepPipe, refresh: refreshPipe, morph: morphPipe, reset: resetPipe, act: actPipe, exportPose: exportPipe };
      binds = {
        phys: device.createBindGroup({
          label: 'musculo phys bind',
          layout: physBgl,
          entries: [buf.physParams, buf.model, buf.state, buf.control, buf.out, buf.xa, buf.xb, buf.mb].map((b, i) => ({ binding: i, resource: { buffer: b } })),
        }),
        morphAll: device.createBindGroup({
          label: 'musculo morph bind',
          layout: morphPipe.getBindGroupLayout(0),
          entries: [buf.morphAll, buf.model, buf.bio, buf.state, buf.mb].map((b, i) => ({ binding: i, resource: { buffer: b } })),
        }),
        act: buf.mp.map((mpBuf, s) => device.createBindGroup({
          label: `musculo act bind ${s}`,
          layout: actBgl,
          entries: [mpBuf, buf.cmd, buf.weights, buf.out, buf.state, buf.fa, buf.control, buf.mb].map((b, i) => ({ binding: i, resource: { buffer: b } })),
        })),
        exportPose: device.createBindGroup({
          label: 'musculo export bind',
          layout: exportPipe.getBindGroupLayout(0),
          entries: [buf.mp[0], buf.cmd, buf.out, buf.xb, buf.poses, buf.tel, buf.mb].map((b, i) => ({ binding: i, resource: { buffer: b } })),
        }),
      };
      anyBioDirty = true;

      if (crewSolverPromise) {
        const solver = await crewSolverPromise;
        solver?.setMusculoPosesBuffer?.(buf.poses);
      }
      ready = true;
      console.info(`[musculo-gpu] ready: 65 segs, ${layout.NJ} DOF, ${layout.NM} muscle lines, skills=[${Object.keys(skills).join(', ')}]`);
    } catch (err) {
      failed = true;
      errorMsg = String(err?.message || err);
      console.warn('[musculo-gpu] init failed, staying on fallback torque controller:', errorMsg);
    }
  })();

  return rt;
}
