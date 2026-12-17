// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Unified Command-Conditioned Whole-Body 206-Bone Neural Motor Policy & Command Compiler.
//
// Any high-level gesture, dance, tool action, load carry, OR explicit 3D spatial goal command
// ("wave", "dance_jig", "bow", "cheer", "clap", "salute", "point", "shrug", "chop_wood",
// "hammer", "carry_barrel", "haul_rope", or custom { handL, handR, torsoPitch, ... }) compiles
// into a compact 16-dim Command Goal Tensor concatenated with 24-dim live physical proprioception
// (felt gravity, rolling accelerations, 206-bone CoM, trunk state, ground slope, tool/rope load,
// and obstacle avoidance) -> 40 -> 64 tanh -> 64 tanh -> 42 anatomical musculoskeletal DOFs.
//
// Executed identically in:
//   1. Multi-core Node.js real-environment training (scripts/train-waterworld-command-policy.mjs)
//   2. JavaScript skeleton parity mirror (js/crew-physics.js & js/town-clips.js)
//   3. Real-time WebGPU @compute skeleton solver (js/wgsl/crew-solve.js, CREW_SOLVE_OP.commandPolicy)
import { MOTOR_WEIGHT_FLOATS } from './human-motor-policy.js';

export const CMD_PHYS_DIM = 24;
export const CMD_GOAL_DIM = 16;
export const CMD_OBS_DIM = CMD_PHYS_DIM + CMD_GOAL_DIM; // 40
export const CMD_H1 = 64;
export const CMD_H2 = 64;
export const CMD_ACT_DIM = 42;

export const CMD_OFF_W1 = 0;
export const CMD_OFF_B1 = CMD_OFF_W1 + CMD_OBS_DIM * CMD_H1;       // 2560
export const CMD_OFF_W2 = CMD_OFF_B1 + CMD_H1;                      // 2624
export const CMD_OFF_B2 = CMD_OFF_W2 + CMD_H1 * CMD_H2;             // 6720
export const CMD_OFF_W3 = CMD_OFF_B2 + CMD_H2;                      // 6784
export const CMD_OFF_B3 = CMD_OFF_W3 + CMD_H2 * CMD_ACT_DIM;        // 9472
export const CMD_WEIGHT_FLOATS = CMD_OFF_B3 + CMD_ACT_DIM;          // 9514

// Offset inside the shared GPU @binding(6) `motorWeights` buffer (immediately after HUMAN_MOTOR_WEIGHTS).
export const GPU_CMD_WEIGHT_OFFSET = MOTOR_WEIGHT_FLOATS;           // 5994
export const GPU_COMBINED_MOTOR_WEIGHT_FLOATS = GPU_CMD_WEIGHT_OFFSET + CMD_WEIGHT_FLOATS; // 15508

// Full physiological range for expressive gestures, dances, bows, and overhead tool swings
// (strictly within anatomical joint safety limits; metres for 0..2, radians for 3..38 & 41, grip fraction for 39..40).
export const CMD_ACT_SCALE = new Float32Array([
  // 0..2: pelvis 3D CoM shift (m) — allows athletic dance bounce, deep bow counter-shift & load balance
  0.140, 0.220, 0.140,
  // 3..5: pelvis pitch, roll, yaw (rad)
  0.42, 0.24, 0.45,
  // 6..8: lumbar spine (spine_01..02) pitch, roll, yaw
  0.38, 0.26, 0.34,
  // 9..11: mid-thoracic spine (spine_03..04) pitch, roll, yaw
  0.34, 0.24, 0.36,
  // 12..14: upper-thoracic spine (spine_05) pitch, roll, yaw
  0.26, 0.20, 0.30,
  // 15..18: cervical spine & skull (neck_01 pitch/roll, head pitch/yaw)
  0.36, 0.26, 0.32, 0.48,
  // 19..22: bilateral pectoral girdle (clavicle_l elev/protract, clavicle_r elev/protract)
  0.28, 0.26, 0.28, 0.26,
  // 23..26: left upper limb (upperarm pitch [overhead up to -2.25 rad], abduct, elbow flex, forearm twist)
  2.25, 1.45, 1.95, 0.85,
  // 27..30: right upper limb (upperarm pitch, abduct, elbow flex, forearm twist)
  2.25, 1.45, 1.95, 0.85,
  // 31..34: left lower limb (hip abduct/stance, leg flex/step, ankle trim, toe push-off)
  0.26, 0.34, 0.28, 0.42,
  // 35..38: right lower limb (hip abduct/stance, leg flex/step, ankle trim, toe push-off)
  0.26, 0.34, 0.28, 0.42,
  // 39..41: left/right 30-joint hand grasp (-0.45 open palm .. +1.05 fist/tool grip) + ribcage expansion
  0.85, 0.85, 0.075,
]);

const cmdClamp = (x, lo, hi) => (x < lo ? lo : (x > hi ? hi : x));

// Neutral actor-local rest hand reference (+X actor left, +Y up, +Z actor forward)
export const CMD_NEUTRAL_HAND_L = Object.freeze([ 0.26, 0.90, 0.08]);
export const CMD_NEUTRAL_HAND_R = Object.freeze([-0.26, 0.90, 0.08]);

/**
 * Rich catalog of high-level physical commands. Each entry defines a real physical goal trajectory
 * (hand 3D goals, torso pitch/yaw, pelvis drop, head gaze, hand grip, tempo, and optional physical
 * tool/payload mass in kg) that the 206-bone neural motor policy solves dynamically against waves,
 * slopes, gravity, and collisions!
 */
export const HUMAN_COMMAND_CATALOG = Object.freeze({
  idle: {
    id: 'idle', label: 'Stand at Ease', duration: Infinity, loop: true, toolMassKg: 0, tempoHz: 0.25,
    eval: () => ({
      pelvisDrop: 0, torsoPitch: 0, torsoYaw: 0, headPitch: 0, headYaw: 0,
      handL: [0.26, 0.90, 0.08], handR: [-0.26, 0.90, 0.08], gripL: 0.12, gripR: 0.12, energy: 0.1,
    }),
  },
  wave: {
    id: 'wave', label: 'Wave / Hail', duration: 3.0, loop: false, toolMassKg: 0, tempoHz: 2.2,
    eval: (t) => {
      const env = Math.sin(Math.min(1, t / 0.35) * Math.PI * 0.5);
      const sw = Math.sin(t * Math.PI * 2 * 2.2);
      return {
        pelvisDrop: 0.01,
        torsoPitch: -0.04 * env,
        torsoYaw: 0.08 * env + 0.05 * sw,
        headPitch: -0.05 * env,
        headYaw: 0.06 * sw,
        handL: [0.27, 0.92, 0.10],
        handR: [-0.34 - 0.12 * sw, 1.76 + 0.06 * Math.cos(t * Math.PI * 4.4), 0.24],
        gripL: 0.10,
        gripR: -0.35, // Open waving palm!
        energy: 0.72,
      };
    },
  },
  dance_jig: {
    id: 'dance_jig', label: 'Hornpipe Jig', duration: Infinity, loop: true, toolMassKg: 0, tempoHz: 2.4,
    eval: (t) => {
      const w = t * Math.PI * 2 * 1.2; // 2.4 beats/s maritime hornpipe
      const bounce = 0.085 + 0.075 * Math.abs(Math.sin(w));
      const sway = Math.sin(w);
      const alt = Math.sin(w * 0.5);
      return {
        pelvisDrop: bounce,
        torsoPitch: 0.08 + 0.06 * Math.cos(w * 2),
        torsoYaw: 0.26 * sway,
        headPitch: -0.04,
        headYaw: -0.14 * sway,
        // Alternate arms aloft & folded/akimbo in authentic 16th-century sailor's hornpipe!
        handL: [0.34 + 0.10 * sway, alt > 0 ? (1.68 + 0.10 * Math.cos(w * 2)) : 1.06, 0.22 + 0.10 * alt],
        handR: [-0.34 + 0.10 * sway, alt <= 0 ? (1.68 + 0.10 * Math.cos(w * 2)) : 1.06, 0.22 - 0.10 * alt],
        gripL: 0.15,
        gripR: 0.15,
        energy: 0.95,
      };
    },
  },
  bow: {
    id: 'bow', label: 'Courtly Bow', duration: 3.2, loop: false, toolMassKg: 0, tempoHz: 0.35,
    eval: (t) => {
      // Smooth hold in the middle of the bow
      const u = cmdClamp(t / 3.2, 0, 1);
      const depth = u < 0.28 ? Math.sin((u / 0.28) * Math.PI * 0.5)
        : u < 0.72 ? 1.0
        : Math.cos(((u - 0.72) / 0.28) * Math.PI * 0.5);
      return {
        pelvisDrop: 0.08 * depth,
        torsoPitch: 0.58 * depth, // Deep forward bow -> neural policy automatically shifts pelvis backward for balance!
        torsoYaw: 0.05 * depth,
        headPitch: 0.28 * depth,
        headYaw: 0,
        handL: [0.36 * depth + 0.26 * (1 - depth), 0.95 - 0.12 * depth, 0.18 + 0.16 * depth],
        handR: [-0.06 * depth - 0.26 * (1 - depth), 1.05 - 0.10 * depth, 0.26 + 0.14 * depth], // Right hand swept across chest!
        gripL: -0.25,
        gripR: -0.20,
        energy: 0.65,
      };
    },
  },
  cheer: {
    id: 'cheer', label: 'Cheer / Hurrah!', duration: 2.8, loop: false, toolMassKg: 0, tempoHz: 2.5,
    eval: (t) => {
      const pump = Math.sin(t * Math.PI * 2 * 2.5);
      return {
        pelvisDrop: 0.05 + 0.04 * (1 - pump),
        torsoPitch: -0.10,
        torsoYaw: 0.06 * pump,
        headPitch: -0.18,
        headYaw: 0,
        handL: [0.34, 1.82 + 0.08 * pump, 0.18],
        handR: [-0.34, 1.82 + 0.08 * pump, 0.18],
        gripL: 0.85,
        gripR: 0.85,
        energy: 0.95,
      };
    },
  },
  clap: {
    id: 'clap', label: 'Applaud', duration: 3.0, loop: false, toolMassKg: 0, tempoHz: 3.0,
    eval: (t) => {
      const s = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 3.0);
      const sep = 0.02 + 0.16 * s;
      return {
        pelvisDrop: 0.02,
        torsoPitch: 0.05,
        torsoYaw: 0,
        headPitch: 0.02,
        headYaw: 0,
        handL: [sep, 1.24, 0.36],
        handR: [-sep, 1.24, 0.36],
        gripL: -0.25,
        gripR: -0.25,
        energy: 0.72,
      };
    },
  },
  salute: {
    id: 'salute', label: 'Salute', duration: 2.6, loop: false, toolMassKg: 0, tempoHz: 0.5,
    eval: (t) => {
      const hold = cmdClamp(t / 0.25, 0, 1);
      return {
        pelvisDrop: 0,
        torsoPitch: -0.04 * hold,
        torsoYaw: 0,
        headPitch: -0.02,
        headYaw: 0,
        handL: [0.24, 0.88, 0.06],
        handR: [-0.14 * hold - 0.26 * (1 - hold), 1.62 * hold + 0.90 * (1 - hold), 0.22 * hold + 0.08 * (1 - hold)],
        gripL: 0.25,
        gripR: -0.30, // Crisp flat palm at brow
        energy: 0.55,
      };
    },
  },
  point: {
    id: 'point', label: 'Point Ahead', duration: 2.6, loop: false, toolMassKg: 0, tempoHz: 0.5,
    eval: (t) => {
      const hold = cmdClamp(t / 0.28, 0, 1);
      return {
        pelvisDrop: 0.02 * hold,
        torsoPitch: 0.08 * hold,
        torsoYaw: -0.14 * hold,
        headPitch: -0.04,
        headYaw: 0.06,
        handL: [0.26, 0.94, 0.12],
        handR: [-0.16, 1.46 * hold + 0.90 * (1 - hold), 0.66 * hold + 0.08 * (1 - hold)],
        gripL: 0.18,
        gripR: 0.45,
        energy: 0.60,
      };
    },
  },
  shrug: {
    id: 'shrug', label: 'Shrug', duration: 2.4, loop: false, toolMassKg: 0, tempoHz: 0.6,
    eval: (t) => {
      const u = Math.sin(cmdClamp(t / 2.4, 0, 1) * Math.PI);
      return {
        pelvisDrop: 0.02 * u,
        torsoPitch: -0.05 * u,
        torsoYaw: 0,
        headPitch: 0.06 * u,
        headYaw: 0.14 * u,
        handL: [0.40, 1.18 + 0.12 * u, 0.28],
        handR: [-0.40, 1.18 + 0.12 * u, 0.28],
        gripL: -0.35,
        gripR: -0.35,
        energy: 0.55,
      };
    },
  },
  open_palm: {
    id: 'open_palm', label: 'Conversational Gesture', duration: 2.6, loop: false, toolMassKg: 0, tempoHz: 1.4,
    eval: (t) => {
      const s = Math.sin(t * Math.PI * 2 * 1.4);
      return {
        pelvisDrop: 0.01,
        torsoPitch: 0.04,
        torsoYaw: 0.08 * s,
        headPitch: 0.02 * s,
        headYaw: 0.05 * s,
        handL: [0.30 + 0.05 * s, 1.18 + 0.05 * Math.cos(t * 6), 0.34],
        handR: [-0.30 + 0.05 * s, 1.20 - 0.05 * Math.cos(t * 6), 0.36],
        gripL: -0.28,
        gripR: -0.28,
        energy: 0.50,
      };
    },
  },
  chop_wood: {
    id: 'chop_wood', label: 'Chop Timber (2.2 kg Axe)', duration: Infinity, loop: true, toolMassKg: 2.2, tempoHz: 0.85,
    eval: (t) => {
      // Asymmetric athletic axe cycle: wind up overhead (0..0.55), explosive strike down (0.55..0.75), follow-through & recoil (0.75..1.0)
      const p = (t * 0.85) % 1;
      let y, z, pitch, yaw, drop;
      if (p < 0.52) {
        const u = p / 0.52;
        const s = u * u * (3 - 2 * u);
        y = 0.96 + 0.86 * s;
        z = 0.42 - 0.32 * s;
        pitch = 0.34 - 0.52 * s;
        yaw = -0.26 * s;
        drop = 0.12 * (1 - s);
      } else if (p < 0.72) {
        const u = (p - 0.52) / 0.20;
        const s = u * u;
        y = 1.82 - 0.98 * s;
        z = 0.10 + 0.44 * s;
        pitch = -0.18 + 0.62 * s;
        yaw = -0.26 + 0.42 * s;
        drop = 0.15 * s;
      } else {
        const u = (p - 0.72) / 0.28;
        y = 0.84 + 0.12 * u;
        z = 0.54 - 0.12 * u;
        pitch = 0.44 - 0.10 * u;
        yaw = 0.16 * (1 - u);
        drop = 0.15 - 0.03 * u;
      }
      return {
        pelvisDrop: drop,
        torsoPitch: pitch,
        torsoYaw: yaw,
        headPitch: 0.18,
        headYaw: 0,
        handL: [0.06, y - 0.04, z - 0.04],
        handR: [-0.06, y + 0.04, z + 0.04],
        gripL: 0.95,
        gripR: 0.95,
        energy: 0.95,
      };
    },
  },
  hammer: {
    id: 'hammer', label: 'Smith Hammer (1.6 kg)', duration: Infinity, loop: true, toolMassKg: 1.6, tempoHz: 1.35,
    eval: (t) => {
      const p = (t * 1.35) % 1;
      const lift = p < 0.58 ? Math.sin((p / 0.58) * Math.PI * 0.5) : Math.max(0, 1 - Math.pow((p - 0.58) / 0.22, 2));
      return {
        pelvisDrop: 0.06 + 0.06 * (1 - lift),
        torsoPitch: 0.26 - 0.16 * lift,
        torsoYaw: -0.18 * lift + 0.08 * (1 - lift),
        headPitch: 0.24,
        headYaw: 0,
        handL: [0.16, 1.02, 0.42], // Left hand holds tongs/workpiece steady!
        handR: [-0.14, 1.00 + 0.62 * lift, 0.46 - 0.18 * lift],
        gripL: 0.80,
        gripR: 0.95,
        energy: 0.88,
      };
    },
  },
  carry_barrel: {
    id: 'carry_barrel', label: 'Carry Barrel (18 kg Waist Load)', duration: Infinity, loop: true, toolMassKg: 18.0, tempoHz: 0.9,
    eval: (t) => {
      const bob = Math.sin(t * Math.PI * 2 * 0.9) * 0.025;
      return {
        pelvisDrop: 0.05,
        torsoPitch: -0.09, // Counter-lean slightly back to keep 94 kg combined CoM inside boots (and eyes clear above barrel!)
        torsoYaw: 0,
        headPitch: 0.02,
        headYaw: 0,
        // Waist/hip carry height (~1.00 m), hugging barrel sides — NEVER obstructing eyes!
        handL: [0.24, 1.00 + bob, 0.34],
        handR: [-0.24, 1.00 + bob, 0.34],
        gripL: 0.85,
        gripR: 0.85,
        energy: 0.70,
      };
    },
  },
  haul_rope: {
    id: 'haul_rope', label: 'Haul Halyard (200 N Line)', duration: Infinity, loop: true, toolMassKg: 0, tempoHz: 0.95,
    eval: (t) => {
      const pull = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 0.95);
      return {
        pelvisDrop: 0.11 + 0.05 * pull,
        torsoPitch: -0.18 * pull + 0.06 * (1 - pull),
        torsoYaw: 0.12 * (pull - 0.5),
        headPitch: -0.10,
        headYaw: 0,
        handL: [0.12, 1.38 - 0.24 * pull, 0.42 - 0.16 * pull],
        handR: [-0.12, 1.24 - 0.20 * pull, 0.36 - 0.14 * pull],
        gripL: 0.95,
        gripR: 0.95,
        energy: 0.90,
      };
    },
  },
});

export const HUMAN_COMMAND_NAMES = Object.freeze(Object.keys(HUMAN_COMMAND_CATALOG));

const COMMAND_TEXT_RULES = Object.freeze([
  ['dance_jig', /\b(dance|jig|hornpipe|caper|folia)\b/i],
  ['chop_wood', /\b(chop|axe|wood|timber|fell|hew)\b/i],
  ['hammer', /\b(hammer|smith|forge|nail|pound|carpenter)\b/i],
  ['carry_barrel', /\b(carry|barrel|cask|crate|haul\s+cargo|load)\b/i],
  ['haul_rope', /\b(haul|halyard|rope|sheet|pull\s+line|heave)\b/i],
  ['wave', /\b(wave|hail|greet|hello|goodbye)\b/i],
  ['bow', /\b(bow|curtsy|curtsey|kneel|respect)\b/i],
  ['cheer', /\b(cheer|hurrah|huzzah|celebrate|victory)\b/i],
  ['clap', /\b(clap|applaud|bravo)\b/i],
  ['salute', /\b(salute|attention)\b/i],
  ['point', /\b(point|over\s+there|look\s+there|spy)\b/i],
  ['shrug', /\b(shrug|dunno|uncertain)\b/i],
  ['open_palm', /\b(explain|talk|gesture|welcome)\b/i],
]);

/**
 * Parse a natural-language instruction, emote key, or explicit spatial command object into a
 * normalized command specification accepted by `compileHumanCommand`.
 */
export function parseHumanCommand(input) {
  if (!input) return null;
  if (typeof input === 'object') {
    if (input.id && HUMAN_COMMAND_CATALOG[input.id]) {
      return { ...HUMAN_COMMAND_CATALOG[input.id], ...input };
    }
    return {
      id: input.id ?? 'custom',
      label: input.label ?? 'Custom Spatial Command',
      duration: input.duration ?? 3.5,
      loop: Boolean(input.loop),
      toolMassKg: Number(input.toolMassKg) || 0,
      tempoHz: Number(input.tempoHz) || 1.0,
      custom: input,
    };
  }
  const key = String(input).trim().toLowerCase();
  if (HUMAN_COMMAND_CATALOG[key]) return HUMAN_COMMAND_CATALOG[key];
  for (const [cmdId, re] of COMMAND_TEXT_RULES) {
    if (re.test(key)) return HUMAN_COMMAND_CATALOG[cmdId];
  }
  return null;
}

/**
 * Compile any high-level or custom 3D spatial command at time `t` into the 16-dim Command Goal Tensor
 * (plus normalized raw goal target metrics for training/evaluation).
 */
export function compileHumanCommand(cmdSpec, timeS = 0, out16 = new Float32Array(CMD_GOAL_DIM)) {
  const spec = typeof cmdSpec === 'string' ? parseHumanCommand(cmdSpec) : cmdSpec;
  let g;
  let tempoHz = 1.0;
  let toolMassKg = 0;
  if (spec?.eval) {
    g = spec.eval(timeS);
    tempoHz = spec.tempoHz ?? 1.0;
    toolMassKg = spec.toolMassKg ?? 0;
  } else {
    const c = spec?.custom ?? spec ?? {};
    tempoHz = Number(c.tempoHz) || 1.0;
    toolMassKg = Number(c.toolMassKg) || 0;
    g = {
      pelvisDrop: Number(c.pelvisDrop) || 0,
      torsoPitch: Number(c.torsoPitch) || 0,
      torsoYaw: Number(c.torsoYaw) || 0,
      headPitch: Number(c.headPitch) || 0,
      headYaw: Number(c.headYaw) || 0,
      handL: c.handL ?? CMD_NEUTRAL_HAND_L,
      handR: c.handR ?? CMD_NEUTRAL_HAND_R,
      gripL: c.gripL ?? 0.12,
      gripR: c.gripR ?? 0.12,
      energy: c.energy ?? 0.75,
    };
  }

  const phase = timeS * Math.PI * 2 * tempoHz;
  out16[0] = Math.sin(phase);
  out16[1] = Math.cos(phase);
  out16[2] = cmdClamp(g.energy ?? 0.7, 0, 1.5);
  out16[3] = cmdClamp((g.pelvisDrop ?? 0) / 0.22, -0.5, 1.5);
  out16[4] = cmdClamp((g.torsoPitch ?? 0) / 0.60, -1.5, 1.5);
  out16[5] = cmdClamp((g.torsoYaw ?? 0) / 0.50, -1.5, 1.5);
  out16[6] = cmdClamp((g.headPitch ?? 0) / 0.45, -1.5, 1.5);
  out16[7] = cmdClamp((g.headYaw ?? 0) / 0.60, -1.5, 1.5);
  // 8..10: Left hand target relative to neutral rest anchor (in metres, scaled cleanly to [-2..2])
  out16[8]  = cmdClamp(((g.handL?.[0] ?? CMD_NEUTRAL_HAND_L[0]) - CMD_NEUTRAL_HAND_L[0]) / 0.45, -2.0, 2.0);
  out16[9]  = cmdClamp(((g.handL?.[1] ?? CMD_NEUTRAL_HAND_L[1]) - CMD_NEUTRAL_HAND_L[1]) / 0.65, -2.0, 2.0);
  out16[10] = cmdClamp(((g.handL?.[2] ?? CMD_NEUTRAL_HAND_L[2]) - CMD_NEUTRAL_HAND_L[2]) / 0.45, -2.0, 2.0);
  // 11..13: Right hand target relative to neutral rest anchor
  out16[11] = cmdClamp(((g.handR?.[0] ?? CMD_NEUTRAL_HAND_R[0]) - CMD_NEUTRAL_HAND_R[0]) / 0.45, -2.0, 2.0);
  out16[12] = cmdClamp(((g.handR?.[1] ?? CMD_NEUTRAL_HAND_R[1]) - CMD_NEUTRAL_HAND_R[1]) / 0.65, -2.0, 2.0);
  out16[13] = cmdClamp(((g.handR?.[2] ?? CMD_NEUTRAL_HAND_R[2]) - CMD_NEUTRAL_HAND_R[2]) / 0.45, -2.0, 2.0);
  // 14..15: Left & right hand grasp / finger-open goal
  out16[14] = cmdClamp(g.gripL ?? 0.12, -1.0, 1.2);
  out16[15] = cmdClamp(g.gripR ?? 0.12, -1.0, 1.2);

  return { goalVec: out16, goal: g, toolMassKg };
}

/**
 * Pack 24-dim live physical proprioception + 16-dim Command Goal Tensor into `out` (Float32Array[40]).
 */
export function packCommandObservations(physState, cmdGoal16, out = new Float32Array(CMD_OBS_DIM)) {
  // 0..5: Non-inertial felt gravity & rolling rates
  out[0] = cmdClamp(physState.gLocalX ?? 0, -2.5, 2.5);
  out[1] = cmdClamp((physState.gLocalY ?? 1) - 1.0, -2.0, 2.0);
  out[2] = cmdClamp(physState.gLocalZ ?? 0, -2.5, 2.5);
  out[3] = cmdClamp((physState.rollRateLoc ?? 0) / 1.2, -2.5, 2.5);
  out[4] = cmdClamp((physState.pitchRateLoc ?? 0) / 1.2, -2.5, 2.5);
  out[5] = cmdClamp((physState.heaveVelLoc ?? 0) / 2.5, -2.5, 2.5);

  // 6..10: 206-bone CoM position, velocity, and drop
  out[6]  = cmdClamp((physState.comX ?? 0) / 0.14, -2.5, 2.5);
  out[7]  = cmdClamp((physState.comZ ?? 0) / 0.14, -2.5, 2.5);
  out[8]  = cmdClamp((physState.comVelX ?? 0) / 0.6, -2.5, 2.5);
  out[9]  = cmdClamp((physState.comVelZ ?? 0) / 0.6, -2.5, 2.5);
  out[10] = cmdClamp((physState.comDropY ?? 0) / 0.18, -2.0, 2.5);

  // 11..14: Current trunk pitch/roll & angular velocity
  out[11] = cmdClamp((physState.trunkPitch ?? 0) / 0.55, -2.5, 2.5);
  out[12] = cmdClamp((physState.trunkRoll ?? 0) / 0.45, -2.5, 2.5);
  out[13] = cmdClamp((physState.trunkPitchVel ?? 0) / 2.0, -2.5, 2.5);
  out[14] = cmdClamp((physState.trunkRollVel ?? 0) / 2.0, -2.5, 2.5);

  // 15..18: Ground contact rises & deck/hill slopes
  out[15] = cmdClamp((physState.footRiseL ?? 0) / 0.25, -2.0, 2.0);
  out[16] = cmdClamp((physState.footRiseR ?? 0) / 0.25, -2.0, 2.0);
  out[17] = cmdClamp((physState.slopePitch ?? 0) / 0.35, -2.0, 2.0);
  out[18] = cmdClamp((physState.slopeRoll ?? 0) / 0.35, -2.0, 2.0);

  // 19..21: External tool/barrel/rope physical load acting on hands (N / 200)
  out[19] = cmdClamp((physState.extForceX ?? 0) / 200, -2.5, 2.5);
  out[20] = cmdClamp((physState.extForceY ?? 0) / 200, -2.5, 2.5);
  out[21] = cmdClamp((physState.extForceZ ?? 0) / 200, -2.5, 2.5);

  // 22..23: Smooth physical crowd/obstacle avoidance lateral & forward nudge
  out[22] = cmdClamp((physState.avoidX ?? 0) * (physState.avoidUrgency ?? 0), -1.5, 1.5);
  out[23] = cmdClamp((physState.avoidZ ?? 0) * (physState.avoidUrgency ?? 0), -1.5, 1.5);

  // 24..39: 16-dim Command Goal Tensor
  for (let i = 0; i < CMD_GOAL_DIM; i++) out[CMD_PHYS_DIM + i] = cmdGoal16 ? cmdGoal16[i] : 0;
  return out;
}

const cmdScratchH1 = new Float32Array(CMD_H1);
const cmdScratchH2 = new Float32Array(CMD_H2);

/**
 * Exact Float32 Command-Conditioned 206-Bone Motor Policy forward pass (bit-exact with WGSL).
 */
export function evaluateHumanCommandPolicy(
  obs40,
  weights,
  out = new Float32Array(CMD_ACT_DIM),
  h1 = cmdScratchH1,
  h2 = cmdScratchH2,
) {
  for (let i = 0; i < CMD_H1; i++) {
    let acc = weights[CMD_OFF_B1 + i];
    const row = CMD_OFF_W1 + i * CMD_OBS_DIM;
    for (let j = 0; j < CMD_OBS_DIM; j++) acc += weights[row + j] * obs40[j];
    h1[i] = Math.tanh(acc);
  }
  for (let i = 0; i < CMD_H2; i++) {
    let acc = weights[CMD_OFF_B2 + i];
    const row = CMD_OFF_W2 + i * CMD_H1;
    for (let j = 0; j < CMD_H1; j++) acc += weights[row + j] * h1[j];
    h2[i] = Math.tanh(acc);
  }
  for (let i = 0; i < CMD_ACT_DIM; i++) {
    let acc = weights[CMD_OFF_B3 + i];
    const row = CMD_OFF_W3 + i * CMD_H2;
    for (let j = 0; j < CMD_H2; j++) acc += weights[row + j] * h2[j];
    out[i] = Math.tanh(acc) * CMD_ACT_SCALE[i];
  }
  return out;
}

export function encodeCommandWeightsBase64(weights) {
  if (weights.length !== CMD_WEIGHT_FLOATS) {
    throw new Error(`Expected ${CMD_WEIGHT_FLOATS} command weights, got ${weights.length}`);
  }
  let maxAbs = 1e-6;
  for (let i = 0; i < weights.length; i++) {
    const a = Math.abs(weights[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const buf = new ArrayBuffer(4 + CMD_WEIGHT_FLOATS * 2);
  const view = new DataView(buf);
  view.setFloat32(0, maxAbs, true);
  const inv = 32767 / maxAbs;
  for (let i = 0; i < CMD_WEIGHT_FLOATS; i++) {
    view.setInt16(4 + i * 2, Math.max(-32767, Math.min(32767, Math.round(weights[i] * inv))), true);
  }
  const bytes = new Uint8Array(buf);
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function decodeCommandWeightsBase64(b64) {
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
  const out = new Float32Array(CMD_WEIGHT_FLOATS);
  const scale = maxAbs / 32767;
  for (let i = 0; i < CMD_WEIGHT_FLOATS; i++) out[i] = view.getInt16(4 + i * 2, true) * scale;
  return out;
}

/**
 * Generates the exact WGSL `evalHumanCommandPolicy` reading from `motorWeights[GPU_CMD_WEIGHT_OFFSET + ...]`
 * inside the existing `@binding(6)` buffer (zero extra storage buffers, strictly <= 8 TBDR limit).
 */
export function humanCommandPolicyWGSL() {
  const scales = Array.from(CMD_ACT_SCALE, (v) => v.toFixed(6)).join(', ');
  const base = GPU_CMD_WEIGHT_OFFSET;
  return /* wgsl */`
const CMD_ACT_SCALE = array<f32, ${CMD_ACT_DIM}>(${scales});

fn evalHumanCommandPolicy(obs: ptr<function, array<f32, ${CMD_OBS_DIM}>>, act: ptr<function, array<f32, ${CMD_ACT_DIM}>>) {
  var h1: array<f32, ${CMD_H1}>;
  var h2: array<f32, ${CMD_H2}>;
  for (var i = 0u; i < ${CMD_H1}u; i++) {
    var acc = motorWeights[${base + CMD_OFF_B1}u + i];
    let row = ${base + CMD_OFF_W1}u + i * ${CMD_OBS_DIM}u;
    for (var j = 0u; j < ${CMD_OBS_DIM}u; j++) {
      acc += motorWeights[row + j] * (*obs)[j];
    }
    h1[i] = tanh(acc);
  }
  for (var i = 0u; i < ${CMD_H2}u; i++) {
    var acc = motorWeights[${base + CMD_OFF_B2}u + i];
    let row = ${base + CMD_OFF_W2}u + i * ${CMD_H1}u;
    for (var j = 0u; j < ${CMD_H1}u; j++) {
      acc += motorWeights[row + j] * h1[j];
    }
    h2[i] = tanh(acc);
  }
  for (var i = 0u; i < ${CMD_ACT_DIM}u; i++) {
    var acc = motorWeights[${base + CMD_OFF_B3}u + i];
    let row = ${base + CMD_OFF_W3}u + i * ${CMD_H2}u;
    for (var j = 0u; j < ${CMD_H2}u; j++) {
      acc += motorWeights[row + j] * h2[j];
    }
    (*act)[i] = tanh(acc) * CMD_ACT_SCALE[i];
  }
}
`;
}
