// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// 44-DOF Modular Dexterous Anatomical Hand & Finger Tendon Physics Engine (22 DOF per hand)
// for Waterworld's 206-bone humanoid skeleton (paired with 47-DOF js/biped-torque-sim.js -> 91 body+hand DOFs!).
//
// Each hand physically simulates 22 anatomical degrees of freedom with biological flexor/extensor PD
// tendon actuation, flexor digitorum profundus (FDP) PIP->DIP coupling, palmar metacarpal arch cupping,
// wrist-acceleration inertial follow-through, and passive gravity relaxation when muscle torques cut to 0:
//   - Palmar metacarpal arch (1 DOF: 4th/5th carpometacarpal cupping)
//   - Thumb (5 DOF: CMC abduction/opposition, CMC flexion, CMC axial pronation, MCP flexion, IP flexion)
//   - Index, Middle, Ring, Pinky (4 DOF x 4 = 16 DOF: MCP flexion, MCP splay/abduction, PIP flexion, DIP flexion)

export const HAND_DOF_PER_SIDE = 22;
export const HAND_TOTAL_DOF = HAND_DOF_PER_SIDE * 2; // 44 articulated hand/finger DOFs!

export const HAND_J = Object.freeze({
  PALM_ARCH: 0,
  THUMB_CMC_ABD: 1,
  THUMB_CMC_FLEX: 2,
  THUMB_CMC_PRON: 3,
  THUMB_MCP_FLEX: 4,
  THUMB_IP_FLEX: 5,
  INDEX_MCP_FLEX: 6,
  INDEX_MCP_SPLAY: 7,
  INDEX_PIP_FLEX: 8,
  INDEX_DIP_FLEX: 9,
  MIDDLE_MCP_FLEX: 10,
  MIDDLE_MCP_SPLAY: 11,
  MIDDLE_PIP_FLEX: 12,
  MIDDLE_DIP_FLEX: 13,
  RING_MCP_FLEX: 14,
  RING_MCP_SPLAY: 15,
  RING_PIP_FLEX: 16,
  RING_DIP_FLEX: 17,
  PINKY_MCP_FLEX: 18,
  PINKY_MCP_SPLAY: 19,
  PINKY_PIP_FLEX: 20,
  PINKY_DIP_FLEX: 21,
});

// Anatomical ranges (rad), biological tendon stiffness/damping, and natural physiological resting cascade
// (index gently curved -> middle -> ring -> pinky progressively more curled; thumb softly opposed).
export const HAND_JOINT_SPECS = Object.freeze([
  { name: 'palm_arch',        min: -0.08, max: 0.48, kp: 34, kd: 4.5, def: 0.08 },
  // Thumb (5 DOF)
  { name: 'thumb_cmc_abd',    min: -0.25, max: 1.05, kp: 38, kd: 4.8, def: 0.34 },
  { name: 'thumb_cmc_flex',   min: -0.35, max: 0.95, kp: 38, kd: 4.8, def: 0.22 },
  { name: 'thumb_cmc_pron',   min: -0.20, max: 1.15, kp: 32, kd: 4.2, def: 0.36 },
  { name: 'thumb_mcp_flex',   min: -0.18, max: 1.10, kp: 34, kd: 4.2, def: 0.20 },
  { name: 'thumb_ip_flex',    min: -0.20, max: 1.35, kp: 28, kd: 3.6, def: 0.16 },
  // Index (4 DOF)
  { name: 'index_mcp_flex',   min: -0.32, max: 1.55, kp: 36, kd: 4.4, def: 0.22 },
  { name: 'index_mcp_splay',  min: -0.30, max: 0.38, kp: 28, kd: 3.8, def: 0.05 },
  { name: 'index_pip_flex',   min:  0.00, max: 1.80, kp: 32, kd: 4.0, def: 0.32 },
  { name: 'index_dip_flex',   min:  0.00, max: 1.35, kp: 24, kd: 3.2, def: 0.20 },
  // Middle (4 DOF)
  { name: 'middle_mcp_flex',  min: -0.30, max: 1.58, kp: 36, kd: 4.4, def: 0.28 },
  { name: 'middle_mcp_splay', min: -0.22, max: 0.22, kp: 26, kd: 3.6, def: 0.00 },
  { name: 'middle_pip_flex',  min:  0.00, max: 1.82, kp: 32, kd: 4.0, def: 0.40 },
  { name: 'middle_dip_flex',  min:  0.00, max: 1.35, kp: 24, kd: 3.2, def: 0.26 },
  // Ring (4 DOF)
  { name: 'ring_mcp_flex',    min: -0.28, max: 1.60, kp: 34, kd: 4.2, def: 0.35 },
  { name: 'ring_mcp_splay',   min: -0.28, max: 0.28, kp: 26, kd: 3.6, def: -0.04 },
  { name: 'ring_pip_flex',    min:  0.00, max: 1.85, kp: 30, kd: 3.8, def: 0.48 },
  { name: 'ring_dip_flex',    min:  0.00, max: 1.35, kp: 22, kd: 3.0, def: 0.32 },
  // Pinky (4 DOF)
  { name: 'pinky_mcp_flex',   min: -0.26, max: 1.62, kp: 30, kd: 3.8, def: 0.42 },
  { name: 'pinky_mcp_splay',  min: -0.40, max: 0.32, kp: 24, kd: 3.4, def: -0.08 },
  { name: 'pinky_pip_flex',   min:  0.00, max: 1.85, kp: 28, kd: 3.6, def: 0.56 },
  { name: 'pinky_dip_flex',   min:  0.00, max: 1.35, kp: 20, kd: 2.8, def: 0.38 },
]);

export const HAND_PRESET = Object.freeze({
  RELAXED: 'relaxed',
  WALK_SWING: 'walk_swing',
  SPRINT_CUP: 'sprint_cup',
  BRACE_OPEN: 'brace_open',
  POWER_GRIP: 'power_grip',
  PINCH_GRIP: 'pinch_grip',
  POINT: 'point',
  EXPRESSIVE: 'expressive',
  DANCE: 'dance',
});

// Physiological target postures (22 DOF) — every finger carries unique cascade, splay, and thumb opposition!
const PRESET_Q = Object.freeze({
  // Natural relaxed standing hand (physiological tendon cascade: index lightly curved -> pinky naturally curled!)
  [HAND_PRESET.RELAXED]: Float32Array.from([
    0.14,
    0.42, 0.34, 0.48, 0.32, 0.26,
    0.46,  0.03, 0.60, 0.38,
    0.54,  0.00, 0.70, 0.44,
    0.62, -0.03, 0.78, 0.50,
    0.70, -0.05, 0.86, 0.56,
  ]),
  // Fluid walking swing (soft natural tendon rest cascade — never stiff flat paddles while swinging!)
  [HAND_PRESET.WALK_SWING]: Float32Array.from([
    0.16,
    0.44, 0.38, 0.52, 0.36, 0.30,
    0.52,  0.02, 0.66, 0.42,
    0.60,  0.00, 0.76, 0.48,
    0.68, -0.02, 0.84, 0.54,
    0.76, -0.04, 0.92, 0.60,
  ]),
  // Athletic sprinter loose cup (fingers curled into airy cup, thumb resting cleanly beside index)
  [HAND_PRESET.SPRINT_CUP]: Float32Array.from([
    0.24,
    0.52, 0.46, 0.62, 0.48, 0.42,
    0.88, -0.04, 1.08, 0.72,
    0.96,  0.00, 1.16, 0.78,
    1.04,  0.03, 1.24, 0.84,
    1.10,  0.05, 1.30, 0.88,
  ]),
  // Protective fall-arrest / wall-push open-palm brace (hyper-extended MCP, fingers splayed wide!)
  [HAND_PRESET.BRACE_OPEN]: Float32Array.from([
    -0.04,
    0.86, -0.10, 0.25, -0.08, -0.06,
    -0.22,  0.26, 0.04, 0.02,
    -0.20,  0.02, 0.04, 0.02,
    -0.18, -0.16, 0.06, 0.04,
    -0.16, -0.32, 0.08, 0.04,
  ]),
  // Cylindrical power grasp (rope, hammer handle, bucket bail, oar loom — thumb locks over fingers!)
  [HAND_PRESET.POWER_GRIP]: Float32Array.from([
    0.36,
    0.72, 0.78, 0.96, 0.86, 0.92,
    1.28, -0.05, 1.48, 1.02,
    1.34,  0.00, 1.54, 1.06,
    1.38,  0.04, 1.58, 1.10,
    1.42,  0.06, 1.62, 1.12,
  ]),
  // Precision pinch grasp (quill, coin, chart divider, bowstring)
  [HAND_PRESET.PINCH_GRIP]: Float32Array.from([
    0.22,
    0.84, 0.66, 0.98, 0.56, 0.62,
    0.78,  0.02, 0.92, 0.64,
    0.58, -0.04, 0.72, 0.46,
    0.74, -0.06, 0.90, 0.58,
    0.88, -0.08, 1.04, 0.68,
  ]),
  // Expressive pointing gesture (index straight, thumb tucked, middle/ring/pinky curled!)
  [HAND_PRESET.POINT]: Float32Array.from([
    0.26,
    0.58, 0.62, 0.84, 0.64, 0.56,
    -0.06, 0.08, 0.04, 0.02,
    1.22, -0.02, 1.44, 0.96,
    1.30,  0.03, 1.52, 1.02,
    1.36,  0.06, 1.58, 1.06,
  ]),
  // Open expressive conversation / storytelling hand (graceful fanned fingers!)
  [HAND_PRESET.EXPRESSIVE]: Float32Array.from([
    0.04,
    0.64, 0.14, 0.42, 0.12, 0.08,
    0.06,  0.16, 0.14, 0.08,
    0.12,  0.02, 0.22, 0.14,
    0.22, -0.10, 0.34, 0.22,
    0.30, -0.22, 0.42, 0.28,
  ]),
  // Renaissance dance flourish (elegant curved cascade — thumb & middle lightly drawn, index/pinky lifted!)
  [HAND_PRESET.DANCE]: Float32Array.from([
    0.12,
    0.58, 0.30, 0.58, 0.26, 0.22,
    0.08,  0.14, 0.16, 0.10,
    0.36,  0.00, 0.48, 0.32,
    0.42, -0.08, 0.54, 0.36,
    0.16, -0.22, 0.26, 0.16,
  ]),
});

const hClamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));

export function createHandTorqueSide() {
  const q = new Float32Array(HAND_DOF_PER_SIDE);
  const qd = new Float32Array(HAND_DOF_PER_SIDE);
  const targetQ = new Float32Array(HAND_DOF_PER_SIDE);
  for (let j = 0; j < HAND_DOF_PER_SIDE; j++) {
    q[j] = HAND_JOINT_SPECS[j].def;
    targetQ[j] = HAND_JOINT_SPECS[j].def;
  }
  return {
    q,
    qd,
    targetQ,
    preset: HAND_PRESET.RELAXED,
    gripStrength: 0,
    graspForceN: 0,
  };
}

export function createHandsTorqueState() {
  return {
    left: createHandTorqueSide(),
    right: createHandTorqueSide(),
    time: 0,
  };
}

export function resetHandsTorqueState(hands) {
  if (!hands) return hands;
  for (const side of [hands.left, hands.right]) {
    for (let j = 0; j < HAND_DOF_PER_SIDE; j++) {
      side.q[j] = HAND_JOINT_SPECS[j].def;
      side.qd[j] = 0;
      side.targetQ[j] = HAND_JOINT_SPECS[j].def;
    }
    side.preset = HAND_PRESET.RELAXED;
    side.gripStrength = 0;
    side.graspForceN = 0;
  }
  hands.time = 0;
  return hands;
}

/**
 * Step a single 22-DOF hand using biological tendon PD dynamics, FDP inter-phalangeal coupling,
 * wrist inertial follow-through, and passive gravity droop when `passive = true`.
 */
function stepHandSide(side, {
  preset = HAND_PRESET.RELAXED,
  blendPreset = null,
  blendWeight = 0,
  wristAccel = 0,
  breathPhase = 0,
  passive = false,
  dt = 0.005,
} = {}) {
  side.preset = preset;
  const pA = PRESET_Q[preset] ?? PRESET_Q[HAND_PRESET.RELAXED];
  const pB = blendPreset ? (PRESET_Q[blendPreset] ?? pA) : pA;
  const bw = hClamp(blendWeight, 0, 1);

  // Subtle living breath micro-motion + wrist swing inertia (fingers open/lag slightly on rapid arm swing!)
  const micro = Math.sin(breathPhase) * 0.025;
  const lag = hClamp(wristAccel * 0.015, -0.14, 0.14);

  for (let j = 0; j < HAND_DOF_PER_SIDE; j++) {
    const sp = HAND_JOINT_SPECS[j];
    let qDes = pA[j] * (1 - bw) + pB[j] * bw;
    // Apply living micro-modulation on finger flexion joints
    if (j === HAND_J.INDEX_MCP_FLEX || j === HAND_J.MIDDLE_MCP_FLEX || j === HAND_J.RING_MCP_FLEX || j === HAND_J.PINKY_MCP_FLEX) {
      qDes += micro + lag;
    }
    side.targetQ[j] = hClamp(qDes, sp.min, sp.max);

    const q = side.q[j];
    const qd = side.qd[j];
    let acc;
    if (passive) {
      // Passive physiological resting tendon tension (mild natural semi-curl when unconscious/limp)
      const limpRest = sp.def * 1.15;
      acc = 18.0 * (limpRest - q) - 7.5 * qd;
    } else {
      acc = sp.kp * (side.targetQ[j] - q) - sp.kd * qd;
    }
    // Anatomical flexor digitorum profundus (FDP) coupling: DIP naturally couples to PIP curl!
    if (j === HAND_J.INDEX_DIP_FLEX || j === HAND_J.MIDDLE_DIP_FLEX || j === HAND_J.RING_DIP_FLEX || j === HAND_J.PINKY_DIP_FLEX) {
      const pip = side.q[j - 1];
      acc += 10.0 * (pip * 0.66 - q);
    }
    if (q < sp.min) acc += 240 * (sp.min - q) - 12 * Math.min(0, qd);
    else if (q > sp.max) acc += 240 * (sp.max - q) - 12 * Math.max(0, qd);

    const nQd = hClamp(qd + acc * dt, -18, 18);
    side.qd[j] = nQd;
    side.q[j] = hClamp(q + nQd * dt, sp.min - 0.05, sp.max + 0.05);
  }
}

/**
 * Step both 22-DOF hands (44 DOFs total) driven by live whole-body locomotion state,
 * fall-arrest reflex, carried payloads, or explicit gesture/grasp commands.
 */
export function stepHandsTorque(hands, ctx = {}, dt = 0.020) {
  if (!hands) return hands;
  const subDt = 0.005;
  const nSub = Math.max(1, Math.min(8, Math.round(dt / subDt)));
  const sDt = dt / nSub;

  const speed = ctx.speed ?? 0;
  const fallen = Boolean(ctx.fallen);
  const passive = Boolean(ctx.passive);
  const payloadL = (ctx.payloadMassL ?? 0) > 0.2;
  const payloadR = (ctx.payloadMassR ?? 0) > 0.2;

  const pickPreset = (explicit, hasPayload) => {
    if (explicit) return { preset: explicit, blendPreset: null, blendWeight: 0 };
    if (hasPayload) return { preset: HAND_PRESET.POWER_GRIP, blendPreset: null, blendWeight: 0 };
    if (fallen && !passive) return { preset: HAND_PRESET.BRACE_OPEN, blendPreset: null, blendWeight: 0 };
    if (speed < 0.25) return { preset: HAND_PRESET.RELAXED, blendPreset: null, blendWeight: 0 };
    if (speed < 2.2) {
      const w = hClamp((speed - 0.25) / 1.95, 0, 1);
      return { preset: HAND_PRESET.RELAXED, blendPreset: HAND_PRESET.WALK_SWING, blendWeight: w };
    }
    const w = hClamp((speed - 2.2) / 1.5, 0, 1);
    return { preset: HAND_PRESET.WALK_SWING, blendPreset: HAND_PRESET.SPRINT_CUP, blendWeight: w };
  };

  const cfgL = pickPreset(ctx.presetL ?? null, payloadL);
  const cfgR = pickPreset(ctx.presetR ?? null, payloadR);
  const wristAccL = ctx.wristAccelL ?? 0;
  const wristAccR = ctx.wristAccelR ?? 0;

  for (let s = 0; s < nSub; s++) {
    hands.time += sDt;
    const bp = hands.time * 1.55;
    stepHandSide(hands.left,  { ...cfgL, wristAccel: wristAccL, breathPhase: bp,        passive, dt: sDt });
    stepHandSide(hands.right, { ...cfgR, wristAccel: wristAccR, breathPhase: bp + 0.45, passive, dt: sDt });
  }
  return hands;
}

/**
 * Pack one 22-DOF hand into 8 compact normalized scalars for direct GPU/JS 30-bone hand posing:
 *   [thumbOpp, thumbCurl, idxCurl, midCurl, ringCurl, pnkCurl, splay, palmArch]
 * All values are normalized (~[-0.35..1.15]) for zero-allocation emission inside CREW_SOLVE_OP.torquePose.
 */
export function packHandSummary(side, out, off = 0) {
  const q = side.q;
  // Thumb opposition combines CMC abduction + CMC axial pronation (0..1)
  out[off + 0] = hClamp((q[HAND_J.THUMB_CMC_ABD] * 0.55 + q[HAND_J.THUMB_CMC_PRON] * 0.45) / 0.95, -0.35, 1.25);
  // Thumb flexion across CMC + MCP + IP
  out[off + 1] = hClamp((q[HAND_J.THUMB_CMC_FLEX] * 0.30 + q[HAND_J.THUMB_MCP_FLEX] * 0.38 + q[HAND_J.THUMB_IP_FLEX] * 0.32) / 0.95, -0.35, 1.25);
  // Per-finger composite curl (MCP + PIP + DIP weighted by real phalanx lever lengths!)
  out[off + 2] = hClamp((q[HAND_J.INDEX_MCP_FLEX]  * 0.34 + q[HAND_J.INDEX_PIP_FLEX]  * 0.44 + q[HAND_J.INDEX_DIP_FLEX]  * 0.22) / 1.35, -0.35, 1.25);
  out[off + 3] = hClamp((q[HAND_J.MIDDLE_MCP_FLEX] * 0.34 + q[HAND_J.MIDDLE_PIP_FLEX] * 0.44 + q[HAND_J.MIDDLE_DIP_FLEX] * 0.22) / 1.38, -0.35, 1.25);
  out[off + 4] = hClamp((q[HAND_J.RING_MCP_FLEX]   * 0.34 + q[HAND_J.RING_PIP_FLEX]   * 0.44 + q[HAND_J.RING_DIP_FLEX]   * 0.22) / 1.40, -0.35, 1.25);
  out[off + 5] = hClamp((q[HAND_J.PINKY_MCP_FLEX]  * 0.34 + q[HAND_J.PINKY_PIP_FLEX]  * 0.44 + q[HAND_J.PINKY_DIP_FLEX]  * 0.22) / 1.42, -0.35, 1.25);
  // Fan splay magnitude (index - pinky abduction spread)
  out[off + 6] = hClamp((q[HAND_J.INDEX_MCP_SPLAY] - q[HAND_J.PINKY_MCP_SPLAY]) * 1.4, -0.5, 1.0);
  // Palmar metacarpal arch cupping
  out[off + 7] = hClamp(q[HAND_J.PALM_ARCH] / 0.40, -0.25, 1.2);
  return out;
}
