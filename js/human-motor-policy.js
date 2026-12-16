// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Shared 206-Bone Real-Environment Neural Motor Policy specification and exact Float32 MLP forward
// evaluator. Executed identically in:
//   1. Multi-core Node.js real-environment training (scripts/train-waterworld-motor-policy.mjs)
//   2. JavaScript skeleton parity reference (js/crew-physics.js)
//   3. Real-time WebGPU @compute skeleton solver (js/wgsl/crew-solve.js)
//
// Network topology: 32 physical obs -> 48 tanh -> 48 tanh -> 42 anatomical motor channels
// Total trainable Float32 weights: 32*48 + 48 + 48*48 + 48 + 48*42 + 42 = 5,994 floats (23.98 KB).

export const MOTOR_OBS_DIM = 32;
export const MOTOR_H1 = 48;
export const MOTOR_H2 = 48;
export const MOTOR_ACT_DIM = 42;

export const MOTOR_OFF_W1 = 0;
export const MOTOR_OFF_B1 = MOTOR_OFF_W1 + MOTOR_OBS_DIM * MOTOR_H1;           // 1536
export const MOTOR_OFF_W2 = MOTOR_OFF_B1 + MOTOR_H1;                           // 1584
export const MOTOR_OFF_B2 = MOTOR_OFF_W2 + MOTOR_H1 * MOTOR_H2;                // 3888
export const MOTOR_OFF_W3 = MOTOR_OFF_B2 + MOTOR_H2;                           // 3936
export const MOTOR_OFF_B3 = MOTOR_OFF_W3 + MOTOR_H2 * MOTOR_ACT_DIM;           // 5952
export const MOTOR_WEIGHT_FLOATS = MOTOR_OFF_B3 + MOTOR_ACT_DIM;               // 5994

// Safe physiological scaling per output channel (metres for 0..2, radians for 3..38 & 41, grip fraction for 39..40).
export const MOTOR_ACT_SCALE = new Float32Array([
  // 0..2: pelvis 3D CoM shift (m)
  0.095, 0.125, 0.090,
  // 3..5: pelvis 3D orientation (pitch, roll, yaw in rad)
  0.22, 0.20, 0.36,
  // 6..8: lumbar spine (spine_01, spine_02 -> L5..L1) pitch, roll, yaw
  0.26, 0.24, 0.24,
  // 9..11: lower/mid thoracic spine (spine_03, spine_04 -> T12..T4) pitch, roll, yaw
  0.24, 0.22, 0.28,
  // 12..14: upper thoracic spine (spine_05 -> T3..T1) pitch, roll, yaw
  0.20, 0.18, 0.24,
  // 15..18: cervical spine & head (neck_01 pitch/roll, neck_02+head pitch/yaw -> C7..C1 + 22 skull bones)
  0.28, 0.24, 0.22, 0.32,
  // 19..22: bilateral pectoral girdle (clavicle_l elev/protract, clavicle_r elev/protract -> scapulae 2:1 glide)
  0.20, 0.22, 0.20, 0.22,
  // 23..26: left upper limb (upperarm pitch/abduct, lowerarm flex, forearm radius pronation/wrist)
  0.55, 0.48, 0.55, 0.45,
  // 27..30: right upper limb (upperarm pitch/abduct, lowerarm flex, forearm radius pronation/wrist)
  0.55, 0.48, 0.55, 0.45,
  // 31..34: left lower limb (hip abduct/stance, hip/knee flex bias, ankle trim, toe-ball push-off)
  0.18, 0.24, 0.22, 0.38,
  // 35..38: right lower limb (hip abduct/stance, hip/knee flex bias, ankle trim, toe-ball push-off)
  0.18, 0.24, 0.22, 0.38,
  // 39..41: left/right articulated hand grasp modulation (30 finger joints) + costovertebral ribcage expansion (24 ribs + sternum)
  0.45, 0.45, 0.065,
]);

export const MOTOR_ACT_NAMES = Object.freeze([
  'pelvisShiftX', 'pelvisShiftY', 'pelvisShiftZ',
  'pelvisPitch', 'pelvisRoll', 'pelvisYaw',
  'lumbarPitch', 'lumbarRoll', 'lumbarYaw',
  'midThoracicPitch', 'midThoracicRoll', 'midThoracicYaw',
  'upperThoracicPitch', 'upperThoracicRoll', 'upperThoracicYaw',
  'neck01Pitch', 'neck01Roll', 'headPitch', 'headYaw',
  'clavicleLElev', 'clavicleLProtract', 'clavicleRElev', 'clavicleRProtract',
  'armLPitch', 'armLAbduct', 'elbowLFlex', 'forearmLTwist',
  'armRPitch', 'armRAbduct', 'elbowRFlex', 'forearmRTwist',
  'hipLAbduct', 'legLFlex', 'ankleLPitch', 'toeLFlex',
  'hipRAbduct', 'legRFlex', 'ankleRPitch', 'toeRFlex',
  'fingerCurlL', 'fingerCurlR', 'ribExpand',
]);

// Mirror mapping for bilateral left-right symmetry during training:
// For mirrored obs (flipping X-axis lateral signals & swapping L/R foot rises), symmetric outputs flip/swap cleanly.
export const MOTOR_OBS_MIRROR_IDX = Object.freeze([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
  21, 20, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31,
]);
export const MOTOR_OBS_MIRROR_SIGN = Object.freeze([
  -1, 1, 1, -1, 1, 1, -1, 1, -1, 1, 1, 1, -1, 1, -1, -1, 1, -1, -1, 1,
  1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1, 1,
]);

export const MOTOR_ACT_MIRROR_IDX = Object.freeze([
  0, 1, 2, 3, 4, 5,
  6, 7, 8, 9, 10, 11, 12, 13, 14,
  15, 16, 17, 18,
  21, 22, 19, 20,
  27, 28, 29, 30, 23, 24, 25, 26,
  35, 36, 37, 38, 31, 32, 33, 34,
  40, 39, 41,
]);
export const MOTOR_ACT_MIRROR_SIGN = Object.freeze([
  -1, 1, 1, 1, -1, -1,
  1, -1, -1, 1, -1, -1, 1, -1, -1,
  1, -1, 1, -1,
  1, 1, 1, 1,
  1, 1, 1, 1, 1, 1, 1, 1,
  1, 1, 1, 1, 1, 1, 1, 1,
  1, 1, 1,
]);

const motorClamp = (x, lo, hi) => (x < lo ? lo : (x > hi ? hi : x));

/**
 * Pack a sailor's physical state & Waterworld environment observations into `out` (Float32Array[32]).
 */
export function packMotorObservations(state, out = new Float32Array(MOTOR_OBS_DIM)) {
  out[0] = motorClamp(state.gLocalX ?? 0, -2.5, 2.5);
  out[1] = motorClamp((state.gLocalY ?? 1) - 1.0, -2.0, 2.0);
  out[2] = motorClamp(state.gLocalZ ?? 0, -2.5, 2.5);
  out[3] = motorClamp((state.rollRateLoc ?? 0) / 1.2, -2.5, 2.5);
  out[4] = motorClamp((state.pitchRateLoc ?? 0) / 1.2, -2.5, 2.5);
  out[5] = motorClamp((state.heaveVelLoc ?? 0) / 2.5, -2.5, 2.5);

  out[6] = motorClamp((state.comX ?? 0) / 0.12, -2.5, 2.5);
  out[7] = motorClamp((state.comZ ?? 0) / 0.12, -2.5, 2.5);
  out[8] = motorClamp((state.comVelX ?? 0) / 0.6, -2.5, 2.5);
  out[9] = motorClamp((state.comVelZ ?? 0) / 0.6, -2.5, 2.5);
  out[10] = motorClamp((state.comDropY ?? 0) / 0.14, -2.0, 2.5);

  out[11] = motorClamp((state.trunkPitch ?? 0) / 0.45, -2.5, 2.5);
  out[12] = motorClamp((state.trunkRoll ?? 0) / 0.45, -2.5, 2.5);
  out[13] = motorClamp((state.trunkPitchVel ?? 0) / 1.8, -2.5, 2.5);
  out[14] = motorClamp((state.trunkRollVel ?? 0) / 1.8, -2.5, 2.5);

  out[15] = motorClamp((state.cmdVx ?? 0) / 2.2, -2.5, 2.5);
  out[16] = motorClamp((state.cmdVz ?? 0) / 2.2, -2.5, 2.5);
  out[17] = motorClamp((state.cmdYawRate ?? 0) / 2.5, -2.5, 2.5);
  out[18] = motorClamp(state.gaitSin ?? 0, -1.0, 1.0);
  out[19] = motorClamp(state.gaitCos ?? 0, -1.0, 1.0);

  out[20] = motorClamp((state.footRiseL ?? 0) / 0.25, -2.0, 2.0);
  out[21] = motorClamp((state.footRiseR ?? 0) / 0.25, -2.0, 2.0);
  out[22] = motorClamp((state.slopePitch ?? 0) / 0.35, -2.0, 2.0);
  out[23] = motorClamp((state.slopeRoll ?? 0) / 0.35, -2.0, 2.0);

  out[24] = motorClamp(state.isHauling ?? 0, 0.0, 1.0);
  out[25] = motorClamp((state.ropePullN ?? 0) / 220.0, 0.0, 2.5);
  out[26] = motorClamp((state.ropeElevM ?? 0) / 0.6, -2.0, 2.0);
  out[27] = motorClamp(state.ropeCycleSin ?? 0, -1.0, 1.0);

  out[28] = motorClamp(state.avoidX ?? 0, -1.0, 1.0);
  out[29] = motorClamp(state.avoidZ ?? 0, -1.0, 1.0);
  out[30] = motorClamp(state.avoidUrgency ?? 0, 0.0, 1.5);
  out[31] = motorClamp(state.exertion ?? 0.18, 0.0, 2.0);
  return out;
}

const motorScratchH1 = new Float32Array(MOTOR_H1);
const motorScratchH2 = new Float32Array(MOTOR_H2);

/**
 * Exact Float32 neural motor policy inference (matches WGSL `evalHumanMotorPolicy` bit-for-bit
 * within FP32 rounding).
 */
export function evaluateHumanMotorPolicy(
  obs,
  weights,
  out = new Float32Array(MOTOR_ACT_DIM),
  h1 = motorScratchH1,
  h2 = motorScratchH2,
) {
  // Layer 1: 32 -> 48 (tanh)
  for (let i = 0; i < MOTOR_H1; i++) {
    let acc = weights[MOTOR_OFF_B1 + i];
    const row = MOTOR_OFF_W1 + i * MOTOR_OBS_DIM;
    for (let j = 0; j < MOTOR_OBS_DIM; j++) {
      acc += weights[row + j] * obs[j];
    }
    h1[i] = Math.tanh(acc);
  }
  // Layer 2: 48 -> 48 (tanh)
  for (let i = 0; i < MOTOR_H2; i++) {
    let acc = weights[MOTOR_OFF_B2 + i];
    const row = MOTOR_OFF_W2 + i * MOTOR_H1;
    for (let j = 0; j < MOTOR_H1; j++) {
      acc += weights[row + j] * h1[j];
    }
    h2[i] = Math.tanh(acc);
  }
  // Layer 3: 48 -> 42 (tanh * physiological scale)
  for (let i = 0; i < MOTOR_ACT_DIM; i++) {
    let acc = weights[MOTOR_OFF_B3 + i];
    const row = MOTOR_OFF_W3 + i * MOTOR_H2;
    for (let j = 0; j < MOTOR_H2; j++) {
      acc += weights[row + j] * h2[j];
    }
    out[i] = Math.tanh(acc) * MOTOR_ACT_SCALE[i];
  }
  return out;
}

/**
 * Compact deterministic int16-per-layer quantization codec for embedding trained weights cleanly
 * inside `js/models/human-motor-weights.js` (12 KB raw -> ~16 KB base64, <1e-4 max error).
 */
export function encodeMotorWeightsBase64(weights) {
  if (weights.length !== MOTOR_WEIGHT_FLOATS) {
    throw new Error(`Expected ${MOTOR_WEIGHT_FLOATS} motor weights, got ${weights.length}`);
  }
  let maxAbs = 1e-6;
  for (let i = 0; i < weights.length; i++) {
    const a = Math.abs(weights[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const buf = new ArrayBuffer(4 + MOTOR_WEIGHT_FLOATS * 2);
  const view = new DataView(buf);
  view.setFloat32(0, maxAbs, true);
  const inv = 32767 / maxAbs;
  for (let i = 0; i < MOTOR_WEIGHT_FLOATS; i++) {
    const q = Math.max(-32767, Math.min(32767, Math.round(weights[i] * inv)));
    view.setInt16(4 + i * 2, q, true);
  }
  const bytes = new Uint8Array(buf);
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function decodeMotorWeightsBase64(b64) {
  let bytes;
  if (typeof Buffer !== 'undefined') {
    const raw = Buffer.from(b64, 'base64');
    bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  } else {
    const bin = atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const maxAbs = view.getFloat32(0, true);
  const out = new Float32Array(MOTOR_WEIGHT_FLOATS);
  const scale = maxAbs / 32767;
  for (let i = 0; i < MOTOR_WEIGHT_FLOATS; i++) {
    out[i] = view.getInt16(4 + i * 2, true) * scale;
  }
  return out;
}

/**
 * Generates the exact WGSL scale constant array and MLP inference routine embedded directly inside
 * `js/wgsl/crew-solve.js` so GPU compute and JS evaluation stay 100% synchronized.
 */
export function humanMotorPolicyWGSL() {
  const scales = Array.from(MOTOR_ACT_SCALE, (v) => v.toFixed(6)).join(', ');
  return /* wgsl */`
const MOTOR_ACT_SCALE = array<f32, ${MOTOR_ACT_DIM}>(${scales});

fn evalHumanMotorPolicy(obs: ptr<function, array<f32, ${MOTOR_OBS_DIM}>>, act: ptr<function, array<f32, ${MOTOR_ACT_DIM}>>) {
  var h1: array<f32, ${MOTOR_H1}>;
  var h2: array<f32, ${MOTOR_H2}>;
  for (var i = 0u; i < ${MOTOR_H1}u; i++) {
    var acc = motorWeights[${MOTOR_OFF_B1}u + i];
    let row = ${MOTOR_OFF_W1}u + i * ${MOTOR_OBS_DIM}u;
    for (var j = 0u; j < ${MOTOR_OBS_DIM}u; j++) {
      acc += motorWeights[row + j] * (*obs)[j];
    }
    h1[i] = tanh(acc);
  }
  for (var i = 0u; i < ${MOTOR_H2}u; i++) {
    var acc = motorWeights[${MOTOR_OFF_B2}u + i];
    let row = ${MOTOR_OFF_W2}u + i * ${MOTOR_H1}u;
    for (var j = 0u; j < ${MOTOR_H1}u; j++) {
      acc += motorWeights[row + j] * h1[j];
    }
    h2[i] = tanh(acc);
  }
  for (var i = 0u; i < ${MOTOR_ACT_DIM}u; i++) {
    var acc = motorWeights[${MOTOR_OFF_B3}u + i];
    let row = ${MOTOR_OFF_W3}u + i * ${MOTOR_H2}u;
    for (var j = 0u; j < ${MOTOR_H2}u; j++) {
      acc += motorWeights[row + j] * h2[j];
    }
    (*act)[i] = tanh(acc) * MOTOR_ACT_SCALE[i];
  }
}
`;
}
