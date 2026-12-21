// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Anatomically calibrated, limit-clamped 104-DOF target poses for Waterworld's physical GPU musculoskeletal actions:
//   - All 10 player/NPC emotes (matching js/player-emotes.js IDs 1..10)
//   - Ship & harbor work actions (rail/counter lean, mast-hug, deck brace, heavy crate carry, rope haul, helm tiller)
//   - Swashbuckling musculoskeletal combat stances, cuts, parries, and lunges
// Shared identically by the GPU training gym (js/wgsl/human-gym.js), live runtime (js/human-musculo-controller.js),
// and CPU verification renderer (scripts/render-human.mjs).
import { createHumanState, resetHumanState, kinematics } from './human-body-sim.js';

const actionCache = new WeakMap();

export const EMOTE_POSE_ORDER = Object.freeze([
  'wave_a', 'wave_b',
  'jig_l', 'jig_r',
  'bow',
  'cheer',
  'clap_in', 'clap_out',
  'salute',
  'laugh',
  'point',
  'shrug',
  'facepalm',
]);

export const WORK_POSE_ORDER = Object.freeze([
  'brace_deck', 'brace_rail', 'brace_mast',
  'carry_crate',
  'haul_reach', 'haul_pull',
  'tiller_port', 'tiller_stbd',
]);

export const SWORD_POSE_ORDER = Object.freeze([
  'sword_guard',
  'sword_cut_high',
  'sword_cut_back',
  'sword_parry_high',
  'sword_parry_low',
  'sword_lunge',
]);

/** Maps js/player-emotes.js emoteId (1..10) + phase [0..1] to blend between pose keys in EMOTE_POSE_ORDER. */
export function sampleEmotePoseIndices(emoteId, phase) {
  const s = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2); // smooth 0 -> 1 -> 0
  const cyc = 0.5 - 0.5 * Math.cos(phase * Math.PI * 6); // 3 cycles per emote
  switch (emoteId | 0) {
    case 1: return { a: 0, b: 1, t: cyc };       // wave_a <-> wave_b
    case 2: return { a: 2, b: 3, t: s };         // jig_l <-> jig_r
    case 3: return { a: 4, b: 4, t: 0 };         // bow
    case 4: return { a: 5, b: 5, t: 0 };         // cheer
    case 5: return { a: 6, b: 7, t: cyc };       // clap_in <-> clap_out
    case 6: return { a: 8, b: 8, t: 0 };         // salute
    case 7: return { a: 9, b: 9, t: 0 };         // laugh
    case 8: return { a: 10, b: 10, t: 0 };       // point
    case 9: return { a: 11, b: 11, t: 0 };       // shrug
    case 10: return { a: 12, b: 12, t: 0 };      // facepalm
    default: return { a: 0, b: 0, t: 0 };
  }
}

function makeActionPose(model, st, name, { pitch = 0, roll = 0, yaw = 0, q: overrides = {}, openHands = false, gripL = 0, gripR = 0 } = {}) {
  const NJ = model.layout.NJ;
  const J = (n) => {
    const idx = model.jointIndex(n);
    if (idx == null) throw new Error(`human-action-poses: unknown joint ${n}`);
    return idx;
  };
  const q = Float64Array.from(model.anatomicalPose);
  const setClamped = (nm, val) => {
    const idx = J(nm);
    const jt = model.joints[idx];
    q[idx] = Math.max(jt.min + 0.02, Math.min(jt.max - 0.02, val));
  };
  if (openHands) {
    for (let j = 0; j < NJ; j++) {
      if (/^(index|middle|ring|pinky|thumb)_/.test(model.joints[j].name)) q[j] = 0;
    }
  }
  const applyGrip = (sd, amount) => {
    if (!amount) return;
    for (let j = 0; j < NJ; j++) {
      const nm = model.joints[j].name;
      if (nm.endsWith(`_${sd}.flex`) && /^(index|middle|ring|pinky)_0[123]/.test(nm)) {
        const jt = model.joints[j];
        q[j] = Math.max(jt.min + 0.02, Math.min(jt.max - 0.02, q[j] + amount * 1.05));
      } else if (nm.startsWith(`thumb_`) && nm.endsWith(`_${sd}.flex`)) {
        const jt = model.joints[j];
        q[j] = Math.max(jt.min + 0.02, Math.min(jt.max - 0.02, q[j] + amount * 0.55));
      }
    }
  };
  applyGrip('l', gripL);
  applyGrip('r', gripR);
  for (const [k, v] of Object.entries(overrides)) {
    if (k.includes('*')) {
      const lName = k.replace('*', 'l');
      const rName = k.replace('*', 'r');
      const lIdx = J(lName);
      const mirrorSign = model.jointMirrorSign[lIdx] ?? 1;
      setClamped(lName, v);
      setClamped(rName, v * mirrorSign);
    } else {
      setClamped(k, v);
    }
  }
  resetHumanState(st, { q, pitch, roll, yaw });
  kinematics(st);
  const seg = (n) => model.segBody[model.json.segments.findIndex((s) => s.name === n)];
  const pOf = (n) => {
    const b = seg(n) * 3;
    return [st.p_w[b], st.p_w[b + 1], st.p_w[b + 2]];
  };
  const supX = 0.25 * (pOf('foot_l')[0] + pOf('foot_r')[0] + pOf('ball_l')[0] + pOf('ball_r')[0]);
  const supZ = 0.25 * (pOf('foot_l')[2] + pOf('foot_r')[2] + pOf('ball_l')[2] + pOf('ball_r')[2]);
  return {
    name,
    pitch,
    roll,
    q: Float32Array.from(q),
    up: [st.R_w[3], st.R_w[4], st.R_w[5]],
    pelvisH: st.pos[1],
    headH: pOf('head')[1],
    handL: pOf('hand_l'),
    handR: pOf('hand_r'),
    comOff: Math.hypot(st.comWorld[0] - supX, st.comWorld[2] - supZ),
  };
}

/**
 * Builds and caches all calibrated 104-DOF musculoskeletal action poses for `model`.
 */
export function buildHumanActionPoses(model) {
  const cached = actionCache.get(model);
  if (cached) return cached;
  const st = createHumanState(model);

  const defs = {
    // ---- 10 Waterworld Emotes (js/player-emotes.js) ----
    // 1. Wave / Hail: right hand raised high beside head, palm forward (+Z), sweeping side to side
    wave_a: {
      openHands: true,
      q: {
        'clavicle_r.elevate': 0.28, 'upperarm_r.abduct': 0.45, 'upperarm_r.forward': 0.25, 'upperarm_r.twist': -0.85,
        'lowerarm_r.flex': 1.35, 'radius_r.pronate': 0.85, 'hand_r.flex': -0.08, 'hand_r.deviate': -0.12,
        'spine_03.bend': -0.05, 'neck_01.bend': 0.08, 'head.flex': -0.04,
      },
    },
    wave_b: {
      openHands: true,
      q: {
        'clavicle_r.elevate': 0.32, 'upperarm_r.abduct': 0.68, 'upperarm_r.forward': 0.20, 'upperarm_r.twist': -0.75,
        'lowerarm_r.flex': 0.95, 'radius_r.pronate': 0.85, 'hand_r.flex': -0.06, 'hand_r.deviate': 0.16,
        'spine_03.bend': -0.07, 'neck_01.bend': 0.06, 'head.flex': -0.04,
      },
    },
    // 2. Hornpipe Jig: jaunty nautical arms akimbo / lifted, slight bouncy knees
    jig_l: {
      q: {
        'thigh_l.flex': 0.38, 'calf_l.flex': 0.65, 'thigh_r.flex': 0.14, 'calf_r.flex': 0.28, 'foot_r.dorsiflex': 0.14,
        'spine_02.bend': -0.08, 'spine_03.twist': 0.10,
        'upperarm_l.abduct': -0.55, 'upperarm_l.forward': 0.15, 'lowerarm_l.flex': 1.45, 'radius_l.pronate': 0.35,
        'upperarm_r.abduct': -0.45, 'upperarm_r.forward': 0.30, 'lowerarm_r.flex': 1.25, 'radius_r.pronate': 0.25,
      },
    },
    jig_r: {
      q: {
        'thigh_r.flex': 0.38, 'calf_r.flex': 0.65, 'thigh_l.flex': 0.14, 'calf_l.flex': 0.28, 'foot_l.dorsiflex': 0.14,
        'spine_02.bend': 0.08, 'spine_03.twist': -0.10,
        'upperarm_r.abduct': -0.55, 'upperarm_r.forward': 0.15, 'lowerarm_r.flex': 1.45, 'radius_r.pronate': 0.35,
        'upperarm_l.abduct': -0.45, 'upperarm_l.forward': 0.30, 'lowerarm_l.flex': 1.25, 'radius_l.pronate': 0.25,
      },
    },
    // 3. Courtly Bow: balanced hip hinge with hips shifted back (COM over midfoot), right arm across abdomen, left arm swept back-out
    bow: {
      pitch: 0.34,
      q: {
        'thigh_*.flex': 0.72, 'calf_*.flex': 0.52, 'foot_*.dorsiflex': 0.14,
        'spine_01.flex': 0.22, 'spine_02.flex': 0.18, 'spine_03.flex': 0.12, 'neck_01.flex': 0.16, 'head.flex': 0.10,
        'upperarm_r.abduct': -1.05, 'upperarm_r.forward': 0.60, 'upperarm_r.twist': 0.70, 'lowerarm_r.flex': 1.35, 'radius_r.pronate': 0.40,
        'upperarm_l.abduct': -0.85, 'upperarm_l.forward': -0.35, 'lowerarm_l.flex': 0.30, 'radius_l.pronate': 0.15,
      },
    },
    // 4. Cheer / Hurrah: both fists raised high in triumphant V (palms inward/forward, thumbs inward)
    cheer: {
      gripL: 0.8, gripR: 0.8,
      q: {
        'clavicle_*.elevate': 0.38, 'upperarm_*.abduct': 0.92, 'upperarm_*.forward': 0.45, 'upperarm_*.twist': -0.30,
        'lowerarm_*.flex': 0.55, 'radius_*.pronate': -0.55,
        'spine_03.flex': -0.05, 'spine_04.flex': -0.04, 'neck_01.flex': -0.14, 'head.flex': -0.10,
      },
    },
    // 5. Applaud / Clap: hands meeting at mid-chest <-> opening 25 cm apart (palms facing each other!)
    clap_in: {
      openHands: true,
      q: {
        'clavicle_*.protract': 0.18, 'upperarm_*.abduct': -0.95, 'upperarm_*.forward': 0.78, 'upperarm_*.twist': 0.42,
        'lowerarm_*.flex': 1.50, 'radius_*.pronate': 0.0, 'hand_*.flex': 0.0,
      },
    },
    clap_out: {
      openHands: true,
      q: {
        'clavicle_*.protract': 0.08, 'upperarm_*.abduct': -0.85, 'upperarm_*.forward': 0.58, 'upperarm_*.twist': 0.12,
        'lowerarm_*.flex': 1.35, 'radius_*.pronate': 0.0, 'hand_*.flex': 0.0,
      },
    },
    // 6. Salute: crisp right hand to brow (palm down/inward), tall chest, left arm relaxed at side
    salute: {
      openHands: true,
      q: {
        'clavicle_r.elevate': 0.18, 'upperarm_r.abduct': -0.05, 'upperarm_r.forward': 0.55, 'upperarm_r.twist': -0.65,
        'lowerarm_r.flex': 2.05, 'radius_r.pronate': 0.75, 'hand_r.flex': 0.0,
        'upperarm_l.abduct': -1.42, 'upperarm_l.forward': 0.04, 'lowerarm_l.flex': 0.18,
      },
    },
    // 7. Belly Laugh: hands on belly/hips, head tipped back, chest lifted
    laugh: {
      q: {
        'thigh_*.flex': 0.12, 'calf_*.flex': 0.18, 'foot_*.dorsiflex': 0.08,
        'spine_02.flex': -0.06, 'spine_03.flex': -0.06, 'neck_01.flex': -0.22, 'neck_02.flex': -0.18, 'head.flex': -0.12,
        'upperarm_*.abduct': -0.82, 'upperarm_*.forward': 0.35, 'upperarm_*.twist': 0.55,
        'lowerarm_*.flex': 1.55, 'radius_*.pronate': 0.50,
      },
    },
    // 8. Point Ahead: right arm extended forward at horizon level (palm down/inward), torso slightly turned
    point: {
      q: {
        'spine_03.twist': -0.10, 'spine_04.twist': -0.08, 'neck_02.twist': 0.14,
        'clavicle_r.protract': 0.22, 'upperarm_r.abduct': -0.15, 'upperarm_r.forward': 1.28, 'upperarm_r.twist': 0.15,
        'lowerarm_r.flex': 0.12, 'radius_r.pronate': 0.95, 'hand_r.flex': 0.0,
        'upperarm_l.abduct': -1.38, 'upperarm_l.forward': 0.04, 'lowerarm_l.flex': 0.22,
      },
    },
    // 9. Shrug: shoulders up, elbows near waist, forearms open, palms facing UP (+Y)
    shrug: {
      openHands: true,
      q: {
        'clavicle_*.elevate': 0.42, 'upperarm_*.abduct': -1.05, 'upperarm_*.forward': 0.10, 'upperarm_*.twist': -0.60,
        'lowerarm_*.flex': 1.38, 'radius_*.pronate': -1.20, 'hand_*.flex': -0.15,
        'neck_01.bend': 0.16, 'head.flex': 0.04,
      },
    },
    // 10. Facepalm: right palm gently over forehead (palm facing back -Z toward face), head bowed
    facepalm: {
      openHands: true,
      q: {
        'clavicle_r.elevate': 0.14, 'clavicle_r.protract': 0.18,
        'upperarm_r.abduct': -0.35, 'upperarm_r.forward': 1.15, 'upperarm_r.twist': 0.25,
        'lowerarm_r.flex': 2.05, 'radius_r.pronate': -0.85, 'hand_r.flex': 0.05,
        'neck_01.flex': 0.22, 'neck_02.flex': 0.18, 'head.flex': 0.10,
      },
    },

    // ---- Ship & Harbor Work Actions ----
    // Deck Brace: wide low sea-legs stance for heavy waves (palms inward/down for balance)
    brace_deck: {
      pitch: 0.10,
      q: {
        'thigh_*.abduct': 0.22, 'thigh_*.flex': 0.36, 'calf_*.flex': 0.44, 'foot_*.dorsiflex': 0.18,
        'spine_01.flex': 0.08, 'spine_02.flex': 0.06,
        'upperarm_*.abduct': -0.95, 'upperarm_*.forward': 0.32, 'lowerarm_*.flex': 0.65, 'radius_*.pronate': 0.45,
      },
    },
    // Rail / Market Stall Counter Lean: leaning forward with palms flat DOWN (-Y) on a waist-high rail (~0.98m, z=+0.36m)
    brace_rail: {
      pitch: 0.24,
      openHands: true,
      q: {
        'thigh_*.abduct': 0.14, 'thigh_*.flex': 0.34, 'calf_*.flex': 0.18, 'foot_*.dorsiflex': 0.08,
        'spine_01.flex': 0.12, 'spine_02.flex': 0.10, 'neck_01.flex': -0.18, 'neck_02.flex': -0.14,
        'upperarm_*.abduct': -1.02, 'upperarm_*.forward': 0.58, 'upperarm_*.twist': 0.15,
        'lowerarm_*.flex': 0.68, 'radius_*.pronate': 1.25, 'hand_*.flex': -0.55,
      },
    },
    // Mast-Hug / Shroud Grip: left arm wrapped securely around vertical mast/shroud ahead-left, wide sea-legs!
    brace_mast: {
      pitch: 0.12,
      gripL: 0.9,
      q: {
        'thigh_l.abduct': 0.24, 'thigh_r.abduct': 0.24, 'thigh_l.flex': 0.40, 'thigh_r.flex': 0.22,
        'calf_l.flex': 0.44, 'calf_r.flex': 0.34, 'foot_*.dorsiflex': 0.18,
        'spine_02.twist': -0.10, 'spine_03.twist': -0.10,
        'clavicle_l.protract': 0.25, 'upperarm_l.abduct': -0.42, 'upperarm_l.forward': 1.05, 'upperarm_l.twist': 0.45,
        'lowerarm_l.flex': 1.48, 'radius_l.pronate': 0.15, 'hand_l.flex': 0.10,
        'upperarm_r.abduct': -1.00, 'upperarm_r.forward': 0.25, 'lowerarm_r.flex': 0.55, 'radius_r.pronate': 0.25,
      },
    },
    // Carry Heavy Crate / Barrel (16-20 kg): arms cradling load at waist/lower chest, palms facing inward/up
    carry_crate: {
      gripL: 0.7, gripR: 0.7,
      q: {
        'clavicle_*.protract': 0.14,
        'upperarm_*.abduct': -1.08, 'upperarm_*.forward': 0.52, 'upperarm_*.twist': 0.22,
        'lowerarm_*.flex': 1.48, 'radius_*.pronate': -0.45, 'hand_*.flex': 0.05,
        'spine_01.flex': -0.04, 'spine_02.flex': -0.03,
      },
    },
    // Rope Hauling (2-phase cycle): staggered braced stance leaning back decisively against forward-upward halyard tension
    haul_reach: {
      pitch: -0.14,
      gripL: 0.9, gripR: 0.9,
      q: {
        'thigh_l.flex': 0.62, 'thigh_l.abduct': 0.16, 'calf_l.flex': 0.58, 'foot_l.dorsiflex': 0.24,
        'thigh_r.flex': -0.26, 'thigh_r.abduct': 0.18, 'calf_r.flex': 0.34, 'foot_r.dorsiflex': 0.26,
        'spine_02.twist': -0.08, 'spine_03.twist': -0.12,
        'clavicle_l.protract': 0.28, 'upperarm_l.abduct': -0.25, 'upperarm_l.forward': 1.32, 'lowerarm_l.flex': 0.42, 'radius_l.pronate': 0.35,
        'clavicle_r.protract': 0.10, 'upperarm_r.abduct': -0.78, 'upperarm_r.forward': 0.65, 'lowerarm_r.flex': 1.55, 'radius_r.pronate': 0.15,
      },
    },
    haul_pull: {
      pitch: -0.22,
      gripL: 0.9, gripR: 0.9,
      q: {
        'thigh_l.flex': 0.58, 'thigh_l.abduct': 0.16, 'calf_l.flex': 0.66, 'foot_l.dorsiflex': 0.28,
        'thigh_r.flex': -0.30, 'thigh_r.abduct': 0.18, 'calf_r.flex': 0.48, 'foot_r.dorsiflex': 0.30,
        'spine_02.twist': 0.08, 'spine_03.twist': 0.12,
        'clavicle_r.protract': 0.24, 'upperarm_r.abduct': -0.30, 'upperarm_r.forward': 1.20, 'lowerarm_r.flex': 0.55, 'radius_r.pronate': 0.35,
        'clavicle_l.protract': -0.05, 'upperarm_l.abduct': -0.92, 'upperarm_l.forward': 0.25, 'lowerarm_l.flex': 1.68, 'radius_l.pronate': 0.15,
      },
    },
    // Helm Tiller Steering: leaning shoulder/hips left or right gripping over waist-height tiller beam (palms down!)
    tiller_port: {
      pitch: 0.08, roll: -0.08,
      gripL: 0.9, gripR: 0.9,
      q: {
        'thigh_l.abduct': 0.26, 'thigh_r.abduct': 0.22, 'thigh_*.flex': 0.34, 'calf_*.flex': 0.40, 'foot_*.dorsiflex': 0.16,
        'spine_02.bend': -0.10, 'spine_03.twist': -0.12,
        'upperarm_l.abduct': -0.95, 'upperarm_l.forward': 0.62, 'lowerarm_l.flex': 1.25, 'radius_l.pronate': 0.95,
        'upperarm_r.abduct': -0.70, 'upperarm_r.forward': 0.85, 'lowerarm_r.flex': 0.78, 'radius_r.pronate': 0.95,
      },
    },
    tiller_stbd: {
      pitch: 0.08, roll: 0.08,
      gripL: 0.9, gripR: 0.9,
      q: {
        'thigh_l.abduct': 0.22, 'thigh_r.abduct': 0.26, 'thigh_*.flex': 0.34, 'calf_*.flex': 0.40, 'foot_*.dorsiflex': 0.16,
        'spine_02.bend': 0.10, 'spine_03.twist': 0.12,
        'upperarm_r.abduct': -0.95, 'upperarm_r.forward': 0.62, 'lowerarm_r.flex': 1.25, 'radius_r.pronate': 0.95,
        'upperarm_l.abduct': -0.70, 'upperarm_l.forward': 0.85, 'lowerarm_l.flex': 0.78, 'radius_l.pronate': 0.95,
      },
    },

    // ---- Swashbuckling Musculoskeletal Combat (Cutlass & Buckler) ----
    sword_guard: {
      pitch: 0.08,
      gripL: 0.9, gripR: 0.95,
      q: {
        'thigh_r.flex': 0.52, 'thigh_r.abduct': 0.18, 'calf_r.flex': 0.56, 'foot_r.dorsiflex': 0.20,
        'thigh_l.flex': -0.10, 'thigh_l.abduct': 0.22, 'calf_l.flex': 0.32, 'foot_l.dorsiflex': 0.18,
        'spine_02.twist': -0.06, 'spine_03.twist': -0.12, 'spine_04.twist': -0.10, 'neck_02.twist': 0.22,
        'upperarm_r.abduct': -0.82, 'upperarm_r.forward': 0.72, 'upperarm_r.twist': -0.15,
        'lowerarm_r.flex': 0.95, 'radius_r.pronate': -0.10, 'hand_r.deviate': 0.18,
        'upperarm_l.abduct': -0.78, 'upperarm_l.forward': 0.52, 'upperarm_l.twist': 0.15,
        'lowerarm_l.flex': 1.38, 'radius_l.pronate': -0.35,
      },
    },
    sword_cut_high: {
      pitch: 0.12,
      gripL: 0.9, gripR: 0.95,
      q: {
        'thigh_r.flex': 0.58, 'thigh_r.abduct': 0.18, 'calf_r.flex': 0.62, 'foot_r.dorsiflex': 0.22,
        'thigh_l.flex': -0.14, 'thigh_l.abduct': 0.22, 'calf_l.flex': 0.30, 'foot_l.dorsiflex': 0.18,
        'spine_03.twist': 0.12, 'spine_04.twist': 0.12, 'neck_02.twist': -0.18,
        'clavicle_r.protract': 0.35, 'upperarm_r.abduct': -0.25, 'upperarm_r.forward': 1.48, 'upperarm_r.twist': -0.35,
        'lowerarm_r.flex': 0.25, 'radius_r.pronate': 0.75, 'hand_r.flex': 0.15,
        'upperarm_l.abduct': -0.82, 'upperarm_l.forward': 0.15, 'lowerarm_l.flex': 1.40,
      },
    },
    sword_cut_back: {
      pitch: 0.10,
      gripL: 0.9, gripR: 0.95,
      q: {
        'thigh_r.flex': 0.50, 'thigh_r.abduct': 0.20, 'calf_r.flex': 0.54, 'foot_r.dorsiflex': 0.20,
        'thigh_l.flex': -0.10, 'thigh_l.abduct': 0.22, 'calf_l.flex': 0.34, 'foot_l.dorsiflex': 0.18,
        'spine_03.twist': -0.14, 'spine_04.twist': -0.14, 'neck_02.twist': 0.24,
        'upperarm_r.abduct': 0.10, 'upperarm_r.forward': 0.42, 'upperarm_r.twist': 0.55,
        'lowerarm_r.flex': 0.22, 'radius_r.pronate': 0.45,
        'upperarm_l.abduct': -0.70, 'upperarm_l.forward': 0.68, 'lowerarm_l.flex': 1.45,
      },
    },
    sword_parry_high: {
      pitch: 0.06,
      gripL: 0.9, gripR: 0.95,
      q: {
        'thigh_r.flex': 0.44, 'thigh_r.abduct': 0.20, 'calf_r.flex': 0.52, 'foot_r.dorsiflex': 0.18,
        'thigh_l.flex': -0.06, 'thigh_l.abduct': 0.20, 'calf_l.flex': 0.36, 'foot_l.dorsiflex': 0.18,
        'clavicle_r.elevate': 0.36, 'upperarm_r.abduct': 0.55, 'upperarm_r.forward': 1.15, 'upperarm_r.twist': -0.25,
        'lowerarm_r.flex': 0.72, 'radius_r.pronate': 0.35,
        'upperarm_l.abduct': -0.55, 'upperarm_l.forward': 0.85, 'lowerarm_l.flex': 1.42,
      },
    },
    sword_parry_low: {
      pitch: 0.12,
      gripL: 0.9, gripR: 0.95,
      q: {
        'thigh_r.flex': 0.56, 'thigh_r.abduct': 0.20, 'calf_r.flex': 0.62, 'foot_r.dorsiflex': 0.22,
        'thigh_l.flex': -0.08, 'thigh_l.abduct': 0.20, 'calf_l.flex': 0.40, 'foot_l.dorsiflex': 0.20,
        'upperarm_r.abduct': -0.95, 'upperarm_r.forward': 0.72, 'upperarm_r.twist': -0.35,
        'lowerarm_r.flex': 0.62, 'radius_r.pronate': 1.10,
        'upperarm_l.abduct': -0.68, 'upperarm_l.forward': 0.72, 'lowerarm_l.flex': 1.38,
      },
    },
    sword_lunge: {
      pitch: 0.22,
      gripL: 0.85, gripR: 0.95,
      q: {
        'thigh_r.flex': 1.05, 'thigh_r.abduct': 0.16, 'calf_r.flex': 1.05, 'foot_r.dorsiflex': 0.26,
        'thigh_l.flex': -0.35, 'thigh_l.abduct': 0.18, 'calf_l.flex': 0.12, 'foot_l.dorsiflex': 0.24,
        'spine_01.flex': 0.12, 'spine_02.flex': 0.10, 'spine_03.twist': -0.14, 'neck_02.twist': 0.24,
        'clavicle_r.protract': 0.42, 'upperarm_r.abduct': -0.10, 'upperarm_r.forward': 1.38, 'upperarm_r.twist': 0.10,
        'lowerarm_r.flex': 0.08, 'radius_r.pronate': 0.25, 'hand_r.deviate': 0.22,
        'upperarm_l.abduct': -0.45, 'upperarm_l.forward': -0.45, 'lowerarm_l.flex': 0.32,
      },
    },
  };

  const poses = {};
  for (const [k, def] of Object.entries(defs)) {
    poses[k] = makeActionPose(model, st, k, def);
  }
  const emotes = EMOTE_POSE_ORDER.map((k) => poses[k]);
  const work = WORK_POSE_ORDER.map((k) => poses[k]);
  const sword = SWORD_POSE_ORDER.map((k) => poses[k]);
  const pack = { poses, emotes, work, sword };
  actionCache.set(model, pack);
  return pack;
}
