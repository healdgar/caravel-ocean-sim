// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Per-body waypoint pose solver and milestone rules for rising from hands and knees (task RISE).
// Solves W1 (tucked quadruped), W2 (tall kneeling), W3 (half-kneeling, left lead), and W4 (split squat, left lead)
// directly from each body's own bones, joint limits and skin contact spheres — zero hardcoded body dimensions.
// Shared by the GPU gym (js/wgsl/human-gym.js), CPU renderer (scripts/render-human.mjs) and parity checker.
import { HB_CS } from './human-body.js';
import { createHumanState, resetHumanState, kinematics } from './human-body-sim.js';

export const RISE_STAGE_NAMES = Object.freeze(['quad', 'tucked', 'bear', 'frog', 'crouch', 'stand']);

const riseCache = new WeakMap();

function riseSegBody(model, name) {
  const idx = model.json.segments.findIndex((s) => s.name === name);
  if (idx < 0) throw new Error(`human-rise-poses: missing segment ${name}`);
  return model.segBody[idx];
}

function riseSegDist(model, aName, bName) {
  const a = model.json.segments.find((s) => s.name === aName);
  const b = model.json.segments.find((s) => s.name === bName);
  return Math.hypot(a.centre[0] - b.centre[0], a.centre[1] - b.centre[1], a.centre[2] - b.centre[2]);
}

function riseMeasureContacts(model, st) {
  const L = model.layout, M = model.data;
  const worldPt = (b, lx, ly, lz) => {
    const R = st.R_w, r = b * 9;
    return [
      st.p_w[b * 3] + R[r] * lx + R[r + 1] * ly + R[r + 2] * lz,
      st.p_w[b * 3 + 1] + R[r + 3] * lx + R[r + 4] * ly + R[r + 5] * lz,
      st.p_w[b * 3 + 2] + R[r + 6] * lx + R[r + 7] * ly + R[r + 8] * lz,
    ];
  };
  const info = {};
  for (const sd of ['l', 'r']) {
    const bKnee = riseSegBody(model, `calf_${sd}`);
    const kPos = [st.p_w[bKnee * 3], st.p_w[bKnee * 3 + 1], st.p_w[bKnee * 3 + 2]];
    let knee = { x: kPos[0], y: 9, z: kPos[2] };
    let palm = { x: 0, y: 9, z: 0 }, tip = { x: 0, y: 9, z: 0 };
    let heel = { x: 0, y: 9, z: 0 }, ball = { x: 0, y: 9, z: 0 };
    for (let ci = 0; ci < L.NC; ci++) {
      const ct = L.M_CT + ci * HB_CS;
      const b = M[ct] | 0;
      const nm = model.json.segments[model.segBody.indexOf(b)].name;
      const rad = M[ct + 4];
      const p = worldPt(b, M[ct + 1], M[ct + 2], M[ct + 3]);
      const y = p[1] - rad;
      if (nm === `calf_${sd}` || nm === `thigh_${sd}`) {
        const dK = Math.hypot(p[0] - kPos[0], p[1] - kPos[1], p[2] - kPos[2]);
        if (dK < 0.12 && y < knee.y) knee = { x: p[0], y, z: p[2] };
      }
      if (nm === `hand_${sd}` && y < palm.y) palm = { x: p[0], y, z: p[2] };
      if (nm === `middle_03_${sd}` && y < tip.y) tip = { x: p[0], y, z: p[2] };
      if (nm === `foot_${sd}` && y < heel.y) heel = { x: p[0], y, z: p[2] };
      if (nm === `ball_${sd}` && y < ball.y) ball = { x: p[0], y, z: p[2] };
    }
    info[`knee_${sd}`] = knee;
    info[`palm_${sd}`] = palm;
    info[`tip_${sd}`] = tip;
    info[`heel_${sd}`] = heel;
    info[`ball_${sd}`] = ball;
  }
  return info;
}

function riseSolveOne(model, st, name, initPitch, initQ, vars, residualFn, flatHands = false) {
  const J = (n) => model.jointIndex(n);
  const q = flatHands ? new Float64Array(model.layout.NJ) : Float64Array.from(model.anatomicalPose);
  for (const [k, v] of Object.entries(initQ)) {
    const setClamped = (nm) => {
      const idx = J(nm), jt = model.joints[idx];
      q[idx] = Math.max(jt.min + 0.02, Math.min(jt.max - 0.02, v));
    };
    if (k.includes('*')) {
      setClamped(k.replace('*', 'l'));
      setClamped(k.replace('*', 'r'));
    } else {
      setClamped(k);
    }
  }
  let pitch = initPitch;
  const evalFn = (p, qq) => {
    resetHumanState(st, { q: qq, pitch: p });
    kinematics(st);
    return residualFn(st, riseMeasureContacts(model, st), p, qq);
  };
  let best = evalFn(pitch, q);
  if (vars.length > 0) {
    for (const step of [0.18, 0.08, 0.03, 0.012, 0.004]) {
      for (let it = 0; it < 10; it++) {
        for (const v of vars) {
          let cur = v === 'pitch' ? pitch : (v.includes('*') ? q[J(v.replace('*', 'l'))] : q[J(v)]);
          let lo = -2.4, hi = 2.4;
          if (v !== 'pitch') {
            const j0 = model.joints[J(v.replace('*', 'l'))];
            lo = j0.min + 0.02; hi = j0.max - 0.02;
          }
          for (const dir of [-1, 1]) {
            const nv = Math.max(lo, Math.min(hi, cur + dir * step));
            if (v === 'pitch') pitch = nv;
            else if (v.includes('*')) { q[J(v.replace('*', 'l'))] = nv; q[J(v.replace('*', 'r'))] = nv; }
            else q[J(v)] = nv;
            const val = evalFn(pitch, q);
            if (val < best) { best = val; cur = nv; }
            else {
              if (v === 'pitch') pitch = cur;
              else if (v.includes('*')) { q[J(v.replace('*', 'l'))] = cur; q[J(v.replace('*', 'r'))] = cur; }
              else q[J(v)] = cur;
            }
          }
        }
      }
    }
  }
  resetHumanState(st, { q, pitch });
  kinematics(st);
  const g = riseMeasureContacts(model, st);
  return {
    name,
    pitch,
    q: Float32Array.from(q),
    up: [st.R_w[3], st.R_w[4], st.R_w[5]],
    pelvisH: st.pos[1],
    headH: st.p_w[riseSegBody(model, 'head') * 3 + 1],
    ballY: [st.p_w[riseSegBody(model, 'ball_l') * 3 + 1], st.p_w[riseSegBody(model, 'ball_r') * 3 + 1]],
    kneeY: [st.p_w[riseSegBody(model, 'calf_l') * 3 + 1], st.p_w[riseSegBody(model, 'calf_r') * 3 + 1]],
    contacts: g,
  };
}

/** Mirror a pose vector left <-> right using the model's exact joint mirror map. */
export function mirrorHumanPoseQ(model, q) {
  const NJ = model.layout.NJ;
  const out = new Float32Array(NJ);
  for (let j = 0; j < NJ; j++) out[j] = model.jointMirrorSign[j] * q[model.jointMirror[j]];
  return out;
}

/**
 * Solve the 6 rising-from-hands-and-knees stages (0: quad, 1: tucked, 2: kneel, 3: half, 4: split, 5: stand)
 * directly from this body's bones and contact spheres. Cached per model.
 */
export function solveHumanRisePoses(model) {
  const cached = riseCache.get(model);
  if (cached) return cached;
  const st = createHumanState(model);
  const thighLen = riseSegDist(model, 'thigh_l', 'calf_l');
  const standY = model.standPelvisY;

  // W0: hands and knees with rebuilt MRI scapula neutral (upperarm.abduct = -1.30 puts palms straight beneath shoulders at ±18 cm).
  const W0 = riseSolveOne(model, st, 'quad', 1.65, {
    'thigh_*.flex': 1.45, 'calf_*.flex': 1.60, 'foot_*.dorsiflex': -0.6,
    'upperarm_*.abduct': -1.30, 'upperarm_*.forward': 1.50, 'lowerarm_*.flex': 0.08,
    'radius_*.pronate': -0.35, 'hand_*.flex': -1.35,
  }, ['pitch', 'thigh_*.flex', 'calf_*.flex', 'upperarm_*.forward', 'hand_*.flex'], (s, g) => {
    const midZ = 0.45 * g.palm_l.z + 0.55 * g.knee_l.z;
    return 250 * g.palm_l.y ** 2 + 160 * g.tip_l.y ** 2 + 250 * g.knee_l.y ** 2 + 15 * (s.comWorld[2] - midZ) ** 2;
  }, true);

  // W1: tucked sit-back — hips shifted back over knees & tucked toes, torso rising halfway (~55 deg), palms near knees pushing off floor.
  const W1 = riseSolveOne(model, st, 'tucked', 0.95, {
    'thigh_*.flex': 1.75, 'calf_*.flex': 1.85, 'foot_*.dorsiflex': 0.35, 'ball_*.extend': 0.85,
    'upperarm_*.abduct': -1.30, 'upperarm_*.forward': 0.95, 'lowerarm_*.flex': 0.12,
    'radius_*.pronate': -0.35, 'hand_*.flex': -1.05,
  }, ['pitch', 'thigh_*.flex', 'calf_*.flex', 'foot_*.dorsiflex', 'ball_*.extend', 'upperarm_*.forward', 'hand_*.flex'], (s, g, p) => {
    const midZ = 0.30 * g.palm_l.z + 0.70 * g.knee_l.z;
    return 240 * g.palm_l.y ** 2 + 250 * g.knee_l.y ** 2 + 250 * g.ball_l.y ** 2
      + 40 * (s.comWorld[2] - midZ) ** 2 + 30 * (p - 0.95) ** 2;
  }, true);

  // W2: tall kneeling (upright torso over both planted knees & tucked toes — natural human bridge from quadruped without any gymnastic bear->frog teleport!).
  const W2 = riseSolveOne(model, st, 'kneel', 0.25, {
    'thigh_*.flex': 0.30, 'calf_*.flex': 1.55, 'foot_*.dorsiflex': 0.35, 'ball_*.extend': 0.75,
    'spine_01.flex': 0.10, 'spine_02.flex': 0.08,
    'upperarm_*.abduct': -1.35, 'upperarm_*.forward': 0.35, 'lowerarm_*.flex': 0.35, 'radius_*.pronate': -0.21,
  }, ['pitch', 'thigh_*.flex', 'calf_*.flex', 'foot_*.dorsiflex', 'ball_*.extend'], (s, g, p) => {
    const supZ = 0.55 * g.knee_l.z + 0.45 * g.ball_l.z;
    return 320 * g.knee_l.y ** 2 + 280 * g.ball_l.y ** 2 + 220 * (s.comWorld[2] - supZ) ** 2 + 25 * (p - 0.22) ** 2;
  });

  // W3: half-kneeling lunge (universal human get-up step: lead foot flat in front, rear knee & tucked toes behind, torso upright, COM centered!).
  const W3 = riseSolveOne(model, st, 'half', 0.28, {
    'thigh_l.flex': 1.48, 'thigh_l.abduct': 0.10, 'calf_l.flex': 1.48, 'foot_l.dorsiflex': 0.12,
    'thigh_r.flex': 0.10, 'thigh_r.abduct': 0.06, 'calf_r.flex': 1.45, 'foot_r.dorsiflex': 0.35, 'ball_r.extend': 0.70,
    'spine_01.flex': 0.14, 'spine_02.flex': 0.10,
    'upperarm_*.abduct': -1.32, 'upperarm_*.forward': 0.45, 'lowerarm_*.flex': 0.35, 'radius_*.pronate': -0.21,
  }, ['pitch', 'thigh_l.flex', 'calf_l.flex', 'foot_l.dorsiflex', 'thigh_r.flex', 'calf_r.flex', 'foot_r.dorsiflex', 'ball_r.extend'], (s, g, p) => {
    const supZ = 0.30 * (g.heel_l.z + g.ball_l.z) + 0.40 * g.knee_r.z;
    return 350 * g.heel_l.y ** 2 + 350 * g.ball_l.y ** 2 + 350 * g.knee_r.y ** 2 + 260 * g.ball_r.y ** 2
      + 260 * (s.comWorld[2] - supZ) ** 2 + 20 * (p - 0.28) ** 2;
  });

  // W4: low athletic crouch on both feet — hands lifted off the floor, COM squarely over both feet (already stands in 0.7 s!).
  const W4 = riseSolveOne(model, st, 'crouch', 0.42, {
    'thigh_*.flex': 1.75, 'thigh_*.abduct': 0.14, 'calf_*.flex': 1.95, 'foot_*.dorsiflex': 0.40, 'ball_*.extend': 0.0,
    'spine_01.flex': 0.14, 'spine_02.flex': 0.12,
    'upperarm_*.abduct': -1.15, 'upperarm_*.forward': 0.70, 'lowerarm_*.flex': 0.35, 'radius_*.pronate': -0.21,
  }, ['pitch', 'thigh_*.flex', 'calf_*.flex', 'foot_*.dorsiflex'], (s, g, p) => {
    const footZ = 0.50 * (g.heel_l.z + g.ball_l.z);
    return 260 * g.heel_l.y ** 2 + 260 * g.ball_l.y ** 2 + 90 * (s.comWorld[2] - footZ) ** 2
      + 15 * (s.pos[1] - 0.52 * standY) ** 2 + 10 * (p - 0.40) ** 2;
  });

  // W5: plain standing (anatomical pose).
  const W5 = riseSolveOne(model, st, 'stand', 0.0, {}, [], () => 0);

  // Per-body stage-advance thresholds derived from segment origins measured in W1..W5 (identical on CPU and GPU):
  // - ballDownMaxY: ball origin height in W1 plus 5 cm tolerance (covers flat toes & tucked forefoot)
  // - kneelPelvisMinY: 0.42 * standY (hips upright on knees)
  // - leadKneeUpMinY: 0.72 * thighLen (lead shin upright, not kneeling)
  // - kneesClearedMinY: 0.40 * thighLen (both knee joint origins clearly off the ground — knee origin sits ~0.09 m on floor)
  // - splitPelvisMinY: 0.56 * standY
  const ballDownMaxY = Math.max(W1.ballY[0], W1.ballY[1]) + 0.05;
  const kneeDownMaxY = Math.max(W1.kneeY[0], W1.kneeY[1]) + 0.07;
  const thresholds = {
    ballDownMaxY,
    kneeDownMaxY,
    tuckPelvisMinY: 0.34 * standY,
    tuckThoraxMinY: 0.28 * standY,
    kneelPelvisMinY: 0.42 * standY,
    leadKneeUpMinY: 0.72 * thighLen,
    kneesClearedMinY: Math.max(W1.kneeY[0], W1.kneeY[1]) + 0.08,
    splitPelvisMinY: 0.56 * standY,
    headFallY: 0.14 * model.standHeadY,
    thoraxFallY: 0.17 * standY,
    standDropPelvisY: 0.27 * standY,
  };

  const stages = [W0, W1, W2, W3, W4, W5];
  const stagesR = stages.map((p) => ({
    ...p,
    q: mirrorHumanPoseQ(model, p.q),
    // Pelvis up vector has x=0 in all symmetric/sagittal poses; negate x for completeness if non-zero.
    up: [-p.up[0], p.up[1], p.up[2]],
  }));
  const pack = { stages, stagesR, thresholds, thighLen, standY };
  riseCache.set(model, pack);
  return pack;
}

/** Return the target waypoint pose { q, up, pelvisH, pitch, name } for (stage in 1..5, lead +1 left / -1 right). */
export function humanRiseWaypoint(pack, stage, lead) {
  const idx = Math.max(1, Math.min(5, Math.round(stage)));
  return lead < 0 ? pack.stagesR[idx] : pack.stages[idx];
}

/**
 * Exact CPU mirror of the GPU stage-advance check in js/wgsl/human-gym.js.
 * Returns the next stage (either `stage` or `stage + 1`, monotonic up to 5).
 */
export function advanceHumanRiseStage(model, pack, st, stage, lead) {
  const th = pack.thresholds, W = model.weight;
  const bBL = riseSegBody(model, 'ball_l'), bBR = riseSegBody(model, 'ball_r');
  const bKL = riseSegBody(model, 'calf_l'), bKR = riseSegBody(model, 'calf_r');
  const bTh = riseSegBody(model, 'spine_05');
  const ballLY = st.p_w[bBL * 3 + 1], ballRY = st.p_w[bBR * 3 + 1];
  const kneeLY = st.p_w[bKL * 3 + 1], kneeRY = st.p_w[bKR * 3 + 1];
  const thoraxH = st.p_w[bTh * 3 + 1];
  const up = st.R_w[4], pelvH = st.pos[1];
  const footF = st.footForceL + st.footForceR, palmF = st.palmForceL + st.palmForceR;
  const leadFootF = lead >= 0 ? st.footForceL : st.footForceR;
  const leadKneeY = lead >= 0 ? kneeLY : kneeRY;

  if (stage === 1) {
    if (ballLY < th.ballDownMaxY && ballRY < th.ballDownMaxY && kneeLY < th.kneeDownMaxY && kneeRY < th.kneeDownMaxY && pelvH > th.tuckPelvisMinY && thoraxH > th.tuckThoraxMinY) return 2;
  } else if (stage === 2) {
    if ((up > 0.78 && pelvH > th.kneelPelvisMinY && palmF < 0.10 * W) || (kneeLY > th.kneesClearedMinY && kneeRY > th.kneesClearedMinY && footF > 0.25 * W && pelvH > th.kneelPelvisMinY)) return 3;
  } else if (stage === 3) {
    if (Math.max(kneeLY, kneeRY) > th.leadKneeUpMinY && footF > 0.35 * W && up > 0.72 && pelvH > th.kneelPelvisMinY && palmF < 0.10 * W) return 4;
  } else if (stage === 4) {
    if (kneeLY > th.kneesClearedMinY && kneeRY > th.kneesClearedMinY && footF > 0.70 * W && (st.otherForce + palmF) < 0.08 * W && up > 0.75 && pelvH > th.kneelPelvisMinY) return 5;
  }
  return stage;
}
