// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// 100% GPU compute + indirect instanced rendering for Old World grazing herds
// (sheep, cattle, swine, Lusitano horses + 1550 sela à gineta tack), mounted urban/road riders,
// 16th-century road caravan vehicles:
//   species 4 = carreta (4-wheel covered wain),
//   species 5 = coche (4-wheel passenger/merchant coach),
//   species 6 = carro de bois (2-wheel heavy cargo ox-cart),
// and board-driven wildlife & coastal birds:
//   species 10 = deer (woodland stag/doe, 13-joint quadruped rig),
//   species 11 = rabbit (meadow/scrub warren rabbit, 13-joint quadruped rig),
//   species 12 = pigeon (dovecote/civic rock dove, 7-joint articulated flight rig),
//   species 13 = gull (coastal harbor seagull, 7-joint articulated flight rig).
// Every beast and vehicle is drawn through the one continuum (js/animal-continuum.js): the step below stands each one's
// record (16 words, of the SKINNED kind) and writes its joints, and the one cut (js/wgsl/continuum-cut.js) chooses its
// clusters, far body or splat, poses them by those joints, casts its shadow and draws it in the herds' material below.
// Also: atomic coupled hitch culling & hitch destruction, ballistic vehicle shard flight, livestock felling & 38 m
// stampedes.
import { FRAME_WGSL, ATMO_CORE_WGSL, ENV_MIPS, SIM_CLOCK_LOOP_S } from './common.js';
import { RAIN_SURFACE_WGSL } from './rain-surface.js';
import { SKY_RENDER_FUNCS } from './sky.js';
import { VESSEL_LIGHTING } from './vessel.js';
import { continuumGroundWGSL } from '../continuum-ground.js';
import { worldBodiesWGSL } from '../world-bodies.js';
import { CLOUD_SHADOW_BINDINGS } from './clouds.js';
import { SHADOW_FRAME, LAND_CLOTH_SHADOW } from './shadows.js';
import { ROUTE_STEP_M } from '../town-streets.js';
import { CONTINUUM_KIND } from '../continuum-format.js';
import { CONTINUUM_RECORD_WGSL } from './continuum-cut.js';
import { SKINNED_POSE_WGSL } from './skinned-pose.js';
import { ANIMAL_CONTINUUM_TYPES, ANIMAL_CONTINUUM_MATERIAL, ANIMAL_GAIT, ANIMAL_GAIT_BEATS, ANIMAL_POSE_VEC4S, ANIMAL_RIG_VEC4S } from '../animal-continuum.js';

export const HERD_SEED_FLOATS = 8;
export const HERD_FATE_FLOATS = 28;
export const HERD_SHOT_LIMIT = 8;
export const HERD_SHOT_FLOATS = 8;
export const HERD_SHOTS_WORDS = 4 + HERD_SHOT_LIMIT * HERD_SHOT_FLOATS;
export const HERD_SPECIES = 7;
export const HERD_MAX_SPECIES = ANIMAL_CONTINUUM_TYPES.length - 1;
export const HERD_ROUTE_HEADER = 1;
export const HERD_STAMPEDE_RADIUS_M = 38.0;
export const HERD_STAMPEDE_SECONDS = 14.0;
// How far the step's avoidance (main, below: herdAvoid) may stand a beast from its closed-form place. A loose beast's
// offset is clamped to its roam and HERD_AVOID_BEYOND_ROAM_M, and to no less than HERD_AVOID_LEAST_M; a street mount is
// held within HERD_MOUNT_AVOID_ASIDE_M of its way's middle, or the way's half width where that is more. The shot tests
// of js/herds.js bound the drawn place by these same figures (herdAvoidSlack).
export const HERD_AVOID_BEYOND_ROAM_M = 3.0;
export const HERD_AVOID_LEAST_M = 5.2;
export const HERD_MOUNT_AVOID_ASIDE_M = 5.6;

// The herd rig as joints (js/animal-continuum.js ANIMAL_JOINT; mirrored by scripts/prepare-animal-continuum.mjs, whose
// bake measures every cluster and far step in these very poses). A beast: its body; its neck and head pitched about the
// withers while it grazes (or lifted in alarm); four legs in a four-beat walk about the shoulder and hip, each hoof
// held where it was set down while the body passes over it and then swung forward clear of the ground (herdGaitStep),
// or folded when felled; its tail whisking; its saddle and bridle, gathered to
// nothing and hidden on a beast without tack. Felled, the whole rolls onto its flank. A road vehicle: a joint a shard,
// its wheels turned by the distance rolled and its pole swung toward its team; shattered, each shard on its own
// ballistic flight. Each joint is written with its bound (the sphere about its points at rest, from the rig table).
const HERD_JOINTS_WGSL = SKINNED_POSE_WGSL + /* wgsl */ `
const HERD_POSE_VEC4S: u32 = ${ANIMAL_POSE_VEC4S}u;
const HERD_RIG_VEC4S: u32 = ${ANIMAL_RIG_VEC4S}u;
fn herdRigAt(species: u32, k: u32) -> vec4f { return herdRig[species * HERD_RIG_VEC4S + k]; }
fn herdJointBound(species: u32, j: u32) -> vec4f { return herdRig[species * HERD_RIG_VEC4S + 3u + j]; }

// The gait (js/animal-continuum.js ANIMAL_GAIT, animalGaitStride, animalGaitStep, animalGaitFootMax and animalGaitReach,
// which the bake measures by).
const HERD_GAIT_SWEEP: f32 = ${ANIMAL_GAIT.sweep};
const HERD_GAIT_SWEEP_GAIN: f32 = ${ANIMAL_GAIT.sweepGain};
const HERD_GAIT_DUTY: f32 = ${ANIMAL_GAIT.duty};
const HERD_GAIT_DUTY_GAIN: f32 = ${ANIMAL_GAIT.dutyGain};
const HERD_GAIT_LIFT: f32 = ${ANIMAL_GAIT.lift};
const HERD_GAIT_ASIDE: f32 = ${ANIMAL_GAIT.aside};
fn herdGaitSweep(amp: f32) -> f32 { let a = clamp(amp, 0.0, 1.0); return a * (HERD_GAIT_SWEEP + HERD_GAIT_SWEEP_GAIN * a); }
fn herdGaitDuty(amp: f32) -> f32 { return HERD_GAIT_DUTY - HERD_GAIT_DUTY_GAIN * clamp(amp, 0.0, 1.0); }
// How far one turn of the gait carries a beast whose legs pivot legY above its hooves (type units).
fn herdGaitStride(legY: f32, amp: f32) -> f32 { return 2.0 * legY * sin(herdGaitSweep(amp)) / herdGaitDuty(amp); }
// Where a leg's hoof is at its turn of the gait, swept along aside radians off the heading: (across, along, lifted)
// off its place at rest (type units).
fn herdGaitStep(phase: f32, amp: f32, legY: f32, aside: f32) -> vec3f {
  let a = clamp(amp, 0.0, 1.0);
  let reach = legY * sin(herdGaitSweep(a));
  let duty = herdGaitDuty(a);
  let t = fract(phase / 6.2831853);
  let s = max(0.0, (t - duty) / (1.0 - duty));
  let stance = t < duty;
  let ahead = select(-reach * cos(3.14159265 * s), reach * (1.0 - 2.0 * t / duty), stance);
  let clear = select(HERD_GAIT_LIFT * a * legY * sin(3.14159265 * s), 0.0, stance);
  let off = clamp(aside, -HERD_GAIT_ASIDE, HERD_GAIT_ASIDE);
  return vec3f(ahead * sin(off), ahead * cos(off), clear);
}
// How far a hoof may be reached for off its place at rest, across and along (type units).
fn herdGaitFootMax(legY: f32) -> vec2f { let reach = legY * sin(HERD_GAIT_SWEEP + HERD_GAIT_SWEEP_GAIN); return vec2f(reach * sin(HERD_GAIT_ASIDE), reach); }
// A leg reaching its hoof to foot (across, along, lifted): its swing about its pivot (rotX), its foot's rise over where
// the swing leaves it, so that a planted hoof stays on the ground the body is lifted from by bob, and its lean across
// (skinnedLean).
fn herdGaitReach(foot: vec3f, legY: f32, bob: f32) -> vec3f {
  let L = max(legY, 1e-4);
  let turn = -asin(clamp(foot.y / L, -1.0, 1.0));
  return vec3f(turn, foot.z - bob - legY * (1.0 - cos(turn)), foot.x / (L * cos(turn)));
}

// walk: walk phase, walk amount, graze (or the pole's yaw), tail phase (or the pole's pitch); feet: where each leg
// reaches its hoof, (across, along, lifted) off its place at rest; hit: hit age, the hit's bearing about the beast's
// own heading, the coat seed.
fn herdWriteJoints(at: u32, species: u32, flags: u32, walk: vec4f, feet: array<vec4f, 4>, hit: vec3f) {
  let neck = herdRigAt(species, 0u);
  let legs = herdRigAt(species, 1u);
  let head = herdRigAt(species, 2u);
  let count = u32(head.x);
  let slack = head.y;
  skinnedWriteHead(at, count, slack);
  let tack = (flags & 1u) != 0u;
  let felled = (flags & 2u) != 0u;
  let shattered = (flags & 4u) != 0u;
  let walkPhase = walk.x;
  let walkAmp = walk.y;
  let graze = walk.z;
  let tail = walk.w;
  let hitAge = max(0.0, hit.x);
  if (species == 12u || species == 13u || species == 16u || species == 17u) {
    // Articulated 7-joint bird flight rig (js/animal-continuum.js ANIMAL_BIRD_JOINT; mirrored bit-for-bit in
    // scripts/prepare-animal-continuum.mjs birdJoints): body, head, left/right inner & outer wings, fanned tail.
    let flapPhase = walk.x;
    let flapAmp = walk.y;
    let glideDihedral = walk.z;
    let tailPitch = walk.w;
    let headYaw = feet[0].x;
    let wingWristX = head.w;
    let flap = sin(flapPhase);
    let wristLag = sin(flapPhase - 0.95);
    let twist = -0.14 * flapAmp * cos(flapPhase);
    let aInner = glideDihedral + flapAmp * 0.56 * flap;
    let aOuter = flapAmp * (0.44 * wristLag - 0.14) - 0.08 * (1.0 - flapAmp);
    let heave = -0.022 * flapAmp * flap;
    let wholeB = skinnedTranslate(vec3f(0.0, heave, 0.0));
    let headM = skinnedAbout(vec3f(0.0, neck.y, neck.z), skinnedRotY(headYaw));
    let leftInner = skinnedAbout(vec3f(-neck.x, legs.x, legs.y), skinnedThen(skinnedRotZ(-aInner), skinnedRotX(twist)));
    let leftOuter = skinnedThen(leftInner, skinnedAbout(vec3f(-wingWristX, legs.x, legs.y), skinnedRotZ(-aOuter)));
    let rightInner = skinnedAbout(vec3f(neck.x, legs.x, legs.y), skinnedThen(skinnedRotZ(aInner), skinnedRotX(twist)));
    let rightOuter = skinnedThen(rightInner, skinnedAbout(vec3f(wingWristX, legs.x, legs.y), skinnedRotZ(aOuter)));
    let tailM = skinnedAbout(vec3f(0.0, neck.w, legs.z), skinnedRotX(tailPitch));
    skinnedWriteJoint(at, count, 0u, wholeB, herdJointBound(species, 0u), slack, false);
    skinnedWriteJoint(at, count, 1u, skinnedThen(wholeB, headM), herdJointBound(species, 1u), slack, false);
    skinnedWriteJoint(at, count, 2u, skinnedThen(wholeB, leftInner), herdJointBound(species, 2u), slack, false);
    skinnedWriteJoint(at, count, 3u, skinnedThen(wholeB, leftOuter), herdJointBound(species, 3u), slack, false);
    skinnedWriteJoint(at, count, 4u, skinnedThen(wholeB, rightInner), herdJointBound(species, 4u), slack, false);
    skinnedWriteJoint(at, count, 5u, skinnedThen(wholeB, rightOuter), herdJointBound(species, 5u), slack, false);
    skinnedWriteJoint(at, count, 6u, skinnedThen(wholeB, tailM), herdJointBound(species, 6u), slack, false);
    return;
  }
  if ((species >= 4u && species <= 6u) || species == 14u) {
    let bob = skinnedTranslate(vec3f(0.0, 0.005 * abs(sin(walkPhase * 2.7)) * walkAmp, 0.0));
    for (var shard = 0u; shard < count; shard++) {
      let wheel = shard < 4u && species != 14u;
      let pole = shard == 4u && species != 14u;
      let front = (shard & 2u) != 0u;
      var m = bob;
      if (!shattered) {
        if (wheel) {
          let r = max(0.2, select(legs.x, neck.x, front));
          m = skinnedThen(bob, skinnedAbout(vec3f(0.0, r, select(legs.z, legs.y, front)), skinnedRotX(walkPhase / r)));
        } else if (pole) {
          m = skinnedThen(bob, skinnedAbout(vec3f(0.0, neck.y, neck.z), skinnedThen(skinnedRotY(graze), skinnedRotX(tail))));
        }
      } else {
        // Shattered 1550 road vehicle (carreta, coche, carro de bois): deterministic per-piece rigid ballistic flight.
        let sF = f32(shard);
        let h0 = fract(sin(sF * 12.9898 + hit.z * 78.233) * 43758.5453);
        let h1 = fract(sin(sF * 39.3467 + hit.z * 19.19) * 24634.6345);
        var piv = vec3f(select(-0.44, 0.44, (shard & 1u) != 0u), select(0.92, 1.46, (shard & 4u) != 0u), select(-0.68, 0.68, front));
        if (pole) { piv = vec3f(0.0, neck.y + 0.24, 2.75); }
        else if (wheel) { piv = vec3f(select(-0.86, 0.86, (shard & 1u) != 0u), max(0.2, select(legs.x, neck.x, front)), select(legs.z, legs.y, front)); }
        let hitDirL = vec2f(sin(hit.y), cos(hit.y));
        let radDirL = select(vec2f(h0 - 0.5, h1 - 0.5), normalize(piv.xz), length(piv.xz) > 0.08);
        let horizDir = normalize(radDirL * 0.72 + hitDirL * 0.68 + vec2f(1e-4, 0.0));
        let horizSpeed = (2.7 + 3.9 * h0) * select(1.0, 1.25, wheel);
        let vy0 = 2.9 + 3.3 * h1;
        let g = 9.81;
        let dropH = max(0.05, piv.y - select(0.14, 0.08, wheel || pole));
        let tImpact = (vy0 + sqrt(vy0 * vy0 + 2.0 * g * dropH)) / g;
        let flyT = min(hitAge, tImpact);
        let groundT = max(0.0, hitAge - tImpact);
        let slideT = select(0.0, (1.0 - exp(-groundT * 4.5)) * 0.18, groundT > 0.0);
        let dispXZ = horizDir * horizSpeed * (flyT + slideT);
        var dy = vy0 * flyT - 0.5 * g * flyT * flyT;
        if (hitAge >= tImpact) { dy = -dropH + select(0.0, sin((groundT / 0.34) * 3.14159265) * 0.22 * (0.5 + 0.5 * h1), groundT < 0.34); }
        let spinT = flyT + slideT * 0.5;
        let spinX = (2.4 + 3.5 * h0) * spinT * select(1.0, -1.0, h1 < 0.5);
        let spinZ = mix((1.8 + 2.8 * h1) * spinT, select(-1.46, 1.46, piv.x >= 0.0), smoothstep(tImpact * 0.7, tImpact + 0.25, hitAge));
        m = skinnedThen(skinnedTranslate(vec3f(dispXZ.x, dy, dispXZ.y)), skinnedAbout(piv, skinnedThen(skinnedRotZ(spinZ), skinnedRotX(spinX))));
      }
      skinnedWriteJoint(at, count, shard, m, herdJointBound(species, shard), slack, false);
    }
    return;
  }
  let fall = smoothstep(0.0, 0.38, hitAge);
  let bob = 0.014 * abs(sin(walkPhase)) * walkAmp;
  var whole = skinnedTranslate(vec3f(0.0, bob, 0.0));
  if (felled) {
    // Felled livestock roll 90 degrees onto their flank, resting physically on the ground.
    let barrelY = legs.x * 1.05;
    let flank = 0.28 * legs.x + 0.08;
    let hop = select(0.0, sin((hitAge / 0.36) * 3.14159265) * 0.16, hitAge < 0.36);
    let roll = select(-1.0, 1.0, sin(hit.y) >= 0.0) * 1.5707963 * fall;
    whole = skinnedThen(skinnedTranslate(vec3f(0.0, -(barrelY - flank) * fall + hop, 0.0)), skinnedAbout(vec3f(0.0, barrelY, 0.0), skinnedRotZ(roll)));
  }
  let nibble = 0.055 * sin(tail * 3.4) * max(0.0, graze);
  let neckYaw = select(0.14 * sin(tail * 0.73) * max(graze, 0.22), 0.0, felled);
  let neckPitch = select(graze * neck.w + nibble + 0.035 * walkAmp * sin(walkPhase), 0.26, felled);
  let neckM = skinnedAbout(neck.xyz, skinnedThen(skinnedRotY(neckYaw), skinnedRotX(neckPitch)));
  skinnedWriteJoint(at, count, 0u, whole, herdJointBound(species, 0u), slack, false);
  skinnedWriteJoint(at, count, 1u, skinnedThen(whole, neckM), herdJointBound(species, 1u), slack, false);
  for (var leg = 0u; leg < 4u; leg++) {
    let piv = vec3f(0.0, legs.x, select(legs.z, legs.y, leg < 2u));
    var m: SkinnedJoint;
    var foot: SkinnedJoint;
    if (felled) {
      m = skinnedAbout(piv, skinnedThen(skinnedScale(vec3f(1.0, 1.0 - 0.42 * fall, 1.0)), skinnedRotX(select(-0.72, 0.72, leg < 2u) * fall)));
      foot = m;
    } else {
      let gait = herdGaitReach(feet[leg].xyz, legs.x, bob);
      m = skinnedAbout(piv, skinnedThen(skinnedLean(gait.z), skinnedRotX(gait.x)));
      foot = skinnedThen(skinnedTranslate(vec3f(0.0, gait.y, 0.0)), m);
    }
    skinnedWriteJoint(at, count, 2u + leg, skinnedThen(whole, m), herdJointBound(species, 2u + leg), slack, false);
    skinnedWriteJoint(at, count, 6u + leg, skinnedThen(whole, foot), herdJointBound(species, 6u + leg), slack, false);
  }
  let tailM = skinnedAbout(vec3f(0.0, legs.x * 1.15, legs.z - 0.18), skinnedRotZ(select(0.18 * sin(tail * 2.1), 0.0, felled)));
  skinnedWriteJoint(at, count, 10u, skinnedThen(whole, tailM), herdJointBound(species, 10u), slack, false);
  // A 1550 Iberian sela à gineta saddle and alforjas, and the headstall bridle, curb bit and reins, which ride the neck.
  var saddle = skinnedGather(vec3f(0.0, legs.x, 0.0));
  var bridle = saddle;
  if (tack) { saddle = whole; bridle = skinnedThen(whole, neckM); }
  skinnedWriteJoint(at, count, 11u, saddle, herdJointBound(species, 11u), slack, !tack);
  skinnedWriteJoint(at, count, 12u, bridle, herdJointBound(species, 12u), slack, !tack);
}
`;

export const HERDS_STEP_WGSL = FRAME_WGSL + CONTINUUM_RECORD_WGSL + /* wgsl */ `
struct HerdLand { domain: vec4f };
struct HerdNearDomain { domain: vec4f, grid: vec4f };
struct HerdConfig {
  count: u32,
  spare: u32,
  boardDay: f32,
  daysPerSecond: f32,
};
struct HerdSeed {
  anchor: vec4f, // pasture: (anchorX, anchorZ, roamRadius, phase); caravan: (routeHeader, behindAnchor, roamSentinel, phase)
  traits: vec4f, // coatSeed (+10 when saddled), scale, species, flockHeading_or_lateralOffset
};
struct HerdShot {
  a: vec4f, // (ax, ay, az, radius) in shifted world space
  b: vec4f, // (bx, by, bz, shotTime) in shifted world space
};
struct HerdShots {
  header: vec4u, // (count, 0, 0, 0)
  list: array<HerdShot, ${HERD_SHOT_LIMIT}>,
};
struct HerdFate {
  status: vec4f, // (state: 0=ok, 1=stampede, 2=felled/shattered; hitTime; hitDirX; hitDirZ)
  motion: vec4f, // (haltedRolled, savedZ, savedX, savedYaw)
  gait: vec4f,   // (its gait's turn, where it stood last step x z, 1 once it has stood)
  feet: array<vec4f, 4>, // each hoof: planted (where it was set down, world x z, 1), or lifted (where from, off its place at rest, 2 going on or 3 backing)
};

const CARAVAN_YOKE_AHEAD_M: f32 = 4.05;
const PLOW_YOKE_AHEAD_M: f32 = 2.45;
const HERD_STAMPEDE_M: f32 = ${HERD_STAMPEDE_RADIUS_M.toFixed(1)};
const HERD_STAMPEDE_SPAN_S: f32 = ${HERD_STAMPEDE_SECONDS.toFixed(1)};

@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> LAND: HerdLand;
@group(0) @binding(2) var<uniform> nearTerrain: HerdNearDomain;
@group(0) @binding(3) var elevation: texture_2d<f32>;
@group(0) @binding(4) var<uniform> cfg: HerdConfig;
@group(0) @binding(5) var<storage, read> seeds: array<HerdSeed>;
// Each beast's record in the one continuum, and its joints in the scene's pose buffer, which the cut reads next; and
// each type's rig (js/animal-continuum.js animalRigTable).
@group(0) @binding(6) var<storage, read_write> herdRecords: array<ContinuumRecord>;
@group(0) @binding(7) var<storage, read_write> skinnedPoses: array<vec4f>;
@group(0) @binding(8) var<uniform> herdRig: array<vec4f, ${ANIMAL_CONTINUUM_TYPES.length * ANIMAL_RIG_VEC4S}>;
@group(0) @binding(9) var<storage, read> routes: array<vec4f>;
@group(0) @binding(10) var<uniform> shots: HerdShots;
@group(0) @binding(11) var<storage, read_write> fates: array<HerdFate>;
` + continuumGroundWGSL(0, 12) + /* wgsl */ `
@group(0) @binding(13) var<storage, read_write> herdAvoid: array<vec4f>;
` + worldBodiesWGSL(0, 14, 'read_write') + /* wgsl */ `
// What every beast, mount and vehicle was left as before this step: its body in the world and its fate. The step
// reads its neighbours, and the others of its hitch, from here and never from the slots they are writing in the same
// dispatch, so what one sees of another does not depend on which of them ran first. Each invocation writes only its
// own elements of fates, herdAvoid, herdRecords, skinnedPoses and worldBodies.
struct HerdSeen { body: WorldBody, fate: HerdFate, avoid: vec4f };
@group(0) @binding(15) var<storage, read_write> herdSeen: array<HerdSeen>;
` + HERD_JOINTS_WGSL + /* wgsl */ `

// Before the step (js/herds.js encode): each one's own body, fate, and avoid state as the last step left them.
@compute @workgroup_size(64)
fn herdSee(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= cfg.count) { return; }
  var body = WorldBody(vec4f(0.0), vec4f(0.0));
  if (idx < WB_HERD_MAX) { body = worldBodies[WB_HERD_BASE + idx]; }
  herdSeen[idx] = HerdSeen(body, fates[idx], herdAvoid[idx]);
}

// Not drawn this frame.
fn herdGone(idx: u32) {
  herdRecords[idx] = ContinuumRecord(vec4f(0.0), vec4f(0.0, 0.0, 0.0, 1.0), vec4u(CONTINUUM_GONE, idx * HERD_POSE_VEC4S, idx, 0u), vec4u(0u));
  if (idx < WB_HERD_MAX) {
    worldBodies[WB_HERD_BASE + idx] = WorldBody(vec4f(0.0), vec4f(0.0));
  }
}
fn herdBodyDims(species: u32, scale: f32) -> vec2f {
  if (species == 0u) { return vec2f(0.36, 0.38) * scale; }
  if (species == 1u) { return vec2f(0.56, 0.88) * scale; }
  if (species == 2u) { return vec2f(0.32, 0.36) * scale; }
  if (species == 3u) { return vec2f(0.50, 0.98) * scale; }
  if (species == 10u) { return vec2f(0.36, 0.72) * scale; }
  if (species == 11u) { return vec2f(0.14, 0.22) * scale; }
  if (species == 15u) { return vec2f(0.56, 1.08) * scale; }
  return vec2f(1.15, 1.65) * scale;
}
fn herdTurnDelta(fromYaw: f32, toYaw: f32) -> f32 {
  return atan2(sin(toYaw - fromYaw), cos(toYaw - fromYaw));
}
// Closed-form 3D elliptical/thermal orbit for aerial pigeons (12) and coastal gulls (13).
fn birdOrbitPos(anchor: vec2f, orbitR: f32, baseAlt: f32, phase: f32, angVel: f32, ecc: vec2f, tiltCS: vec2f, bTint: f32, isGull: bool, tt: f32) -> vec3f {
  let th = phase + tt * angVel;
  let wob = 1.0 + select(0.14, 0.20, isGull) * sin(th * 2.0 + bTint * 11.3) + 0.08 * cos(th * 0.5 - bTint * 5.7);
  let lx = cos(th) * orbitR * ecc.x * wob;
  let lz = sin(th) * orbitR * ecc.y * wob;
  let wx = anchor.x + lx * tiltCS.x - lz * tiltCS.y;
  let wz = anchor.y + lx * tiltCS.y + lz * tiltCS.x;
  let altWave = select(2.1, 3.8, isGull) * sin(th * select(1.0, 0.5, isGull) + bTint * 6.2831853)
    + select(0.65, 1.35, isGull) * cos(th * 2.0 - bTint * 3.9);
  return vec3f(wx, baseAlt + altWave, wz);
}
// Stood at the drawn (shifted) world place, turned to its heading, pitched to its slope/climb and banked by roll, at
// its scale; its joints posed by its walk/flight and its fate; its spare words its coat seed and herd flags (1 tack).
fn herdStand(idx: u32, species: u32, at: vec3f, yaw: f32, pitch: f32, roll: f32, scale: f32, flags: u32, seed: u32, herdFlags: u32, walk: vec4f, feet: array<vec4f, 4>, hit: vec3f) {
  herdRecords[idx] = ContinuumRecord(vec4f(at, scale), skinnedTurn(yaw, pitch, roll),
    vec4u(species | (${CONTINUUM_KIND.SKINNED}u << CONTINUUM_KIND_SHIFT) | flags, idx * HERD_POSE_VEC4S, seed, 0u), vec4u(bitcast<u32>(hit.z), herdFlags, 0u, 0u));
  herdWriteJoints(idx * HERD_POSE_VEC4S, species, herdFlags, walk, feet, hit);
}

struct HerdRouteSample { pos: vec2f, dir: vec2f, deckY: f32 };

fn herdSecondsSince(since: f32, now: f32) -> f32 {
  let age = now - since;
  return select(age, age + ${SIM_CLOCK_LOOP_S.toFixed(1)}, age < 0.0);
}

fn herdRouteAt(header: u32, s: f32) -> HerdRouteSample {
  let count = u32(routes[header].z);
  let total = routes[header].w;
  let d = clamp(s, 0.0, total);
  var lo = 0u;
  var hi = max(count, 2u) - 1u;
  loop {
    if (hi - lo <= 1u) { break; }
    let mid = (lo + hi) / 2u;
    if (routes[header + 1u + mid].z <= d) { lo = mid; } else { hi = mid; }
  }
  let a = routes[header + 1u + lo];
  let b = routes[header + 1u + hi];
  let span = max(b.z - a.z, 1e-3);
  let t = clamp((d - a.z) / span, 0.0, 1.0);
  let dir = b.xy - a.xy;
  let nDir = select(vec2f(0.0, 1.0), dir / max(length(dir), 1e-4), length(dir) > 1e-4);
  // Never interpolate bridge deckY across a 0 (terrain) <-> elevated-deck boundary:
  // only blend when both endpoints sit on deck/ramp (> 0.25); otherwise step cleanly at the boundary.
  let aOn = a.w > 0.25;
  let bOn = b.w > 0.25;
  var deckY = 0.0;
  if (aOn && bOn) {
    deckY = mix(a.w, b.w, t);
  } else if (aOn) {
    deckY = select(0.0, a.w, t < 0.5);
  } else if (bOn) {
    deckY = select(0.0, b.w, t >= 0.5);
  }
  return HerdRouteSample(mix(a.xy, b.xy, t), nDir, deckY);
}

fn herdGroundY(p: vec2f) -> f32 {
  let dim = vec2i(textureDimensions(elevation));
  let limit = max(dim - vec2i(1), vec2i(1));
  let uv = clamp((p - LAND.domain.xy) / LAND.domain.z + 0.5, vec2f(0.0), vec2f(1.0));
  let q = uv * vec2f(limit);
  let i = min(vec2i(floor(q)), max(limit - vec2i(1), vec2i(0)));
  let f = q - vec2f(i);
  let nx = min(i + vec2i(1, 0), limit);
  let ny = min(i + vec2i(0, 1), limit);
  let nxy = min(i + vec2i(1, 1), limit);
  let a = textureLoad(elevation, i, 0).r;
  let b = textureLoad(elevation, nx, 0).r;
  let c = textureLoad(elevation, ny, 0).r;
  let d = textureLoad(elevation, nxy, 0).r;
  return select(d + (1.0 - f.x) * (c - d) + (1.0 - f.y) * (b - d), a + f.x * (b - a) + f.y * (c - a), f.x + f.y <= 1.0);
}

fn herdSurfaceY(p: vec2f, deckY: f32) -> f32 {
  let g = herdGroundY(p);
  return select(g, max(g, deckY), deckY > 0.25);
}

fn herdLissajous(tau: f32, phase: f32, flockAngle: f32) -> vec2f {
  let lx = sin(tau * 0.21 + phase) * 0.68 + sin(tau * 0.09 + phase * 1.7) * 0.32;
  let lz = cos(tau * 0.17 + phase * 1.3) * 0.68 + sin(tau * 0.11 - phase * 0.8) * 0.32;
  let c = cos(flockAngle);
  let s = sin(flockAngle);
  return vec2f(lx * c - lz * s, lx * s + lz * c);
}

fn pastureWalkTime(t: f32, phase: f32) -> vec2f {
  let period = 28.0;
  let u = t + phase * 4.456;
  let cyc = floor(u / period);
  let f = u - cyc * period;
  let moveWindow = 8.5;
  var localMove = 0.0;
  var speed = 0.0;
  if (f < moveWindow) {
    let x = f / moveWindow;
    localMove = moveWindow * (x * x * (3.0 - 2.0 * x)) * 0.5;
    speed = 6.0 * x * (1.0 - x) * 0.5;
  } else {
    localMove = moveWindow * 0.5;
    speed = 0.0;
  }
  return vec2f((cyc * moveWindow * 0.5 + localMove), clamp(speed / 0.75, 0.0, 1.0));
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x;
  if (idx >= cfg.count) { return; }
  // Not drawn unless it is stood below.
  herdGone(idx);
  let seed = seeds[idx];
  let species = min(${HERD_MAX_SPECIES}u, u32(round(seed.traits.z)));
  let isPlow = species == 14u;
  let isVehicle = (species >= 4u && species <= 6u) || isPlow;
  let isBird = species == 12u || species == 13u || species == 16u || species == 17u;
  let roamR = seed.anchor.z;
  let isStreetMount = roamR <= -10.0;
  let travelling = roamR < 0.0 && !isStreetMount;
  // Grazing pasture horses (roamR >= 0) never wear saddles — tack is strictly reserved for mounted street/caravan horses.
  let hasTack = species == 3u && seed.traits.x >= 10.0 && (isStreetMount || travelling);
  let coatSeed = select(seed.traits.x, fract(seed.traits.x), species == 3u && seed.traits.x >= 10.0);
  let flockHeading = seed.traits.w;
  let t = F.camPos.w;
  let shiftXZ = vec2f(nearTerrain.grid.y, nearTerrain.grid.z);
  let scale = seed.traits.y;

  if (isBird) {
    // 100% GPU closed-form aerial flocking & wing-flapping compute path for pigeons (12), gulls (13), parrots (16), and pelicans (17).
    // Aerial birds bypass ground collision avoidance and worldBodies writes completely.
    let isGull = species == 13u || species == 17u;
    let isParrot = species == 16u;
    let isPelican = species == 17u;
    let bTint = fract(max(seed.traits.w, 0.0));
    let modeBits = u32(floor(max(seed.traits.w, 0.0)));
    let dirSign = select(1.0, -1.0, (modeBits & 1u) != 0u);
    let isDovecote = (modeBits & 2u) != 0u;
    let orbitR = max(seed.anchor.z, select(6.5, 16.0, isGull));
    let baseAlt = max(seed.traits.x, select(6.5, 8.5, isGull));
    let cruiseSpeed = select(select(9.2, 8.2, isDovecote), 11.4, isGull) * (0.88 + 0.24 * fract(bTint * 7.31));
    let angVel = dirSign * clamp(cruiseSpeed / max(orbitR, 6.0), 0.14, select(1.15, 0.55, isGull));
    let ecc = vec2f(1.0 + 0.22 * sin(bTint * 19.3), 1.0 - 0.18 * sin(bTint * 19.3));
    let tiltAng = bTint * 6.2831853;
    let tiltCS = vec2f(cos(tiltAng), sin(tiltAng));
    let minClear = select(3.4, 4.8, isGull);

    let p0Raw = birdOrbitPos(seed.anchor.xy, orbitR, baseAlt, seed.anchor.w, angVel, ecc, tiltCS, bTint, isGull, t);
    let p1Raw = birdOrbitPos(seed.anchor.xy, orbitR, baseAlt, seed.anchor.w, angVel, ecc, tiltCS, bTint, isGull, t + 0.08);
    let pPrevRaw = birdOrbitPos(seed.anchor.xy, orbitR, baseAlt, seed.anchor.w, angVel, ecc, tiltCS, bTint, isGull, t - 0.08);

    var birdPos = vec3f(p0Raw.x, max(p0Raw.y, max(herdGroundY(p0Raw.xz), 0.0) + minClear), p0Raw.z);
    var birdNext = vec3f(p1Raw.x, max(p1Raw.y, max(herdGroundY(p1Raw.xz), 0.0) + minClear), p1Raw.z);
    var birdPrev = vec3f(pPrevRaw.x, max(pPrevRaw.y, max(herdGroundY(pPrevRaw.xz), 0.0) + minClear), pPrevRaw.z);

    // Cannonball near-miss scatter: flock flares upward & outward with rapid wingbeats for 9 s.
    var bFate = fates[idx];
    var birdScatter = 0.0;
    if (shots.header.x > 0u) {
      let shotCount = min(shots.header.x, ${HERD_SHOT_LIMIT}u);
      for (var sIdx = 0u; sIdx < shotCount; sIdx = sIdx + 1u) {
        let sh = shots.list[sIdx];
        let sa = vec3f(sh.a.x - shiftXZ.x, sh.a.y, sh.a.z - shiftXZ.y);
        let sb = vec3f(sh.b.x - shiftXZ.x, sh.b.y, sh.b.z - shiftXZ.y);
        let seg = sb - sa;
        let segLen2 = dot(seg, seg);
        let tSeg = select(0.0, clamp(dot(birdPos - sa, seg) / segLen2, 0.0, 1.0), segLen2 > 1e-6);
        let closest = sa + seg * tSeg;
        let dShot = length(birdPos - closest);
        if (dShot < HERD_STAMPEDE_M) {
          let away = birdPos.xz - closest.xz;
          let fleeDir = select(vec2f(sin(seed.anchor.w), cos(seed.anchor.w)), normalize(away), dot(away, away) > 1e-4);
          bFate.status = vec4f(1.0, t, fleeDir.x, fleeDir.y);
          fates[idx] = bFate;
          break;
        }
      }
    }
    if (bFate.status.x > 0.5) {
      let sAge = herdSecondsSince(bFate.status.y, t);
      if (sAge < 9.0) {
        let env = sin(clamp(sAge / 9.0, 0.0, 1.0) * 3.14159265);
        let envNext = sin(clamp((sAge + 0.08) / 9.0, 0.0, 1.0) * 3.14159265);
        let envPrev = sin(clamp(max(0.0, sAge - 0.08) / 9.0, 0.0, 1.0) * 3.14159265);
        let flare = vec3f(bFate.status.z * 11.0, 6.5, bFate.status.w * 11.0);
        birdPos += flare * env;
        birdNext += flare * envNext;
        birdPrev += flare * envPrev;
        birdScatter = env;
      } else {
        bFate.status.x = 0.0;
        fates[idx] = bFate;
      }
    }

    let vel = (birdNext - birdPos) / 0.08;
    let horizSpd = max(length(vel.xz), 0.5);
    let bYaw = atan2(vel.x, vel.z);
    let prevXZ = birdPos.xz - birdPrev.xz;
    let prevYaw = select(bYaw, atan2(prevXZ.x, prevXZ.y), dot(prevXZ, prevXZ) > 1e-6);
    let yawRate = herdTurnDelta(prevYaw, bYaw) / 0.08;
    let bPitch = clamp(-atan2(vel.y, horizSpd), -0.34, 0.34);
    let bRoll = clamp(-yawRate * select(0.55, 0.78, isGull), -0.52, 0.52);

    let cycleT = t * select(0.55, 0.24, isGull) + bTint * 17.3;
    let burstWave = sin(cycleT) + 0.35 * sin(cycleT * 2.1 + bTint * 5.0);
    let climbBoost = smoothstep(-0.15, 0.75, vel.y);
    let rawFlap = select(
      smoothstep(-0.45, 0.15, burstWave + climbBoost * 0.9),
      smoothstep(0.10, 0.55, burstWave + climbBoost * 1.1),
      isGull
    );
    let flapAmp = clamp(max(rawFlap, birdScatter), 0.0, 1.0);
    let baseFreq = select(select(34.0, 27.0, isParrot), select(17.0, 13.5, isPelican), isGull);
    let flapFreq = baseFreq * (0.90 + 0.20 * fract(bTint * 13.7));
    let flapPhase = t * flapFreq + seed.anchor.w * 7.13;
    let glideDihedral = select(0.06, 0.12, isGull) * (1.0 - 0.5 * flapAmp);
    let tailPitch = clamp(-bPitch * 0.6 + 0.10 * (1.0 - flapAmp), -0.24, 0.24);
    let headYaw = 0.12 * sin(t * 1.9 + bTint * 29.0);

    var bFeet: array<vec4f, 4>;
    bFeet[0] = vec4f(headYaw, 0.0, 0.0, 0.0);
    let bOutWorld = vec3f(birdPos.x + shiftXZ.x, birdPos.y, birdPos.z + shiftXZ.y);
    let bContFlags = select(0u, CONTINUUM_IMPORTANT_FLAG, birdScatter > 0.15);
    let bCoatSeed = bTint + select(0.0, 2.0, (modeBits & 8u) != 0u);
    herdStand(idx, species, bOutWorld, bYaw, bPitch, bRoll, scale, bContFlags, idx, 0u,
      vec4f(flapPhase, flapAmp, glideDihedral, tailPitch), bFeet, vec3f(0.0, 0.0, bCoatSeed));
    return;
  }
  let rawPhase = seed.anchor.w;
  let caravanWalkerCode = select(0u, u32(floor(max(rawPhase, 0.0) * 0.5)), travelling);
  let phase = select(rawPhase, rawPhase - f32(caravanWalkerCode) * 2.0, caravanWalkerCode > 0u);
  let isDraftBeast = travelling && !isVehicle && seed.traits.x < 1.0;
  let isHitch = travelling && (isVehicle || isDraftBeast);

  var fate = fates[idx];
  var flags = select(0u, 1u, hasTack);
  var hitAge = 0.0;
  var hitDirAngle = 0.0;

  var tau = 0.0;
  var moveAmt = 0.0;
  var worldXZ = seed.anchor.xy;
  var walkYaw = flockHeading;
  var rolled = 0.0;
  var anchorRolled = 0.0;
  var routeDeckY = 0.0;
  var routeHeader = 0u;
  var routeCenterXZ = vec2f(0.0);
  var routeFwd = vec2f(0.0, 1.0);
  var nearRouteBridge = false;
  var caravanWalkerIdx = 0xffffffffu;
  var yokeSample = HerdRouteSample(vec2f(0.0), vec2f(0.0, 1.0), 0.0);
  var wayGroundY = -1000.0;
  var streetMountOnDeck = false;
  var streetMountStopped = false;
  var streetMountWalkerIdx = 0xffffffffu;
  var streetMountHalfW = 0.45;
  var streetMountCrossSlope = 0.0;
  var streetMountCenterY = 0.0;
  var streetMountCenterXZ = vec2f(0.0);
  var streetMountForward = vec2f(0.0, 1.0);
  var streetMountGoing = 1.0;
  var streetMountSide = 0.35;
  var streetMountSpeed = 2.5;
  var isPanicking = false;

  if (isStreetMount) {
    // Urban street mount coupled 1:1 with TOWNSFOLK_WALK via worldBodies[WB_MOUNT_POSE_BASE + walkerIdx].
    let rawWIdx = seed.traits.w;
    if (rawWIdx >= 0.0 && rawWIdx < f32(WB_MOUNT_POSE_MAX)) {
      streetMountWalkerIdx = u32(rawWIdx + 0.5);
      worldBodies[WB_MOUNT_POSE_BASE + streetMountWalkerIdx] = WorldBody(vec4f(0.0), vec4f(0.0));
    }
    routeHeader = u32(seed.anchor.x);
    let mHead0 = routes[routeHeader];      // (sampleCount, lengthM, speed, indoors)
    let mHead1 = routes[routeHeader + 1u]; // (pauseAt, pauseFor, side, walkerFlags)
    let sampleCount = u32(mHead0.x);
    let lengthM = mHead0.y;
    let speed = max(mHead0.z, 0.1);
    let indoors = mHead0.w;
    let pauseAt = mHead1.x;
    let pauseFor = mHead1.y;
    let side = mHead1.z;
    let wFlags = u32(mHead1.w + 0.5);
    let abroad = -roamR - 10.0;
    streetMountSide = side;
    streetMountSpeed = speed;

    if (fate.status.x < 1.5) {
      if (abroad > 0.1 + 0.9 * smoothstep(-0.1, 0.14, F.sunDir.y)) { return; }
      let av0 = herdAvoid[idx];
      let hasInit = av0.z >= 0.5;
      let clkDelay = select(0.0, av0.y, hasInit);
      let walking = lengthM / speed;
      let leg = walking + pauseFor + indoors;
      let turn = fract((t - clkDelay) / (2.0 * leg) + phase) * 2.0 * leg;
      let back = turn >= leg;
      let inLeg = turn - select(0.0, leg, back);
      let arrived = inLeg >= walking + pauseFor;
      if (arrived && ((wFlags >> select(2u, 1u, back)) & 1u) == 0u) { return; }
      let stopAt = walking * pauseAt;
      let stopped = arrived || (pauseFor > 0.0 && inLeg >= stopAt && inLeg < stopAt + pauseFor);
      streetMountStopped = stopped;
      let walked = min(lengthM, (min(inLeg, stopAt) + max(0.0, inLeg - stopAt - pauseFor)) * speed);
      let metres = select(walked, lengthM - walked, back);
      let going = select(1.0, -1.0, back);
      streetMountGoing = going;
      let along = metres / ${ROUTE_STEP_M.toFixed(4)};
      let si = min(u32(max(along, 0.0)), max(sampleCount, 2u) - 2u);
      let s0 = routes[routeHeader + 2u + si];
      let s1 = routes[routeHeader + 2u + si + 1u];
      let sFrac = clamp(along - f32(si), 0.0, 1.0);
      let hereXYZ = mix(s0.xyz, s1.xyz, sFrac);
      let v0 = u32(max(s0.w - 16.0, 0.0) + 0.5);
      let v1 = u32(max(s1.w - 16.0, 0.0) + 0.5);
      let w0 = select(vec2f(f32(v0 & 511u) * 0.01, f32((v0 >> 9u) & 2047u) * 0.001 - 0.5), vec2f(s0.w, 0.0), s0.w < 16.0);
      let w1 = select(vec2f(f32(v1 & 511u) * 0.01, f32((v1 >> 9u) & 2047u) * 0.001 - 0.5), vec2f(s1.w, 0.0), s1.w < 16.0);
      streetMountOnDeck = ((s0.w >= 16.0 && (v0 >> 20u) != 0u) || (s1.w >= 16.0 && (v1 >> 20u) != 0u));
      let ws = mix(w0, w1, sFrac);
      streetMountHalfW = max(ws.x, 0.0);
      streetMountCrossSlope = ws.y;
      streetMountCenterY = hereXYZ.y;
      streetMountCenterXZ = hereXYZ.xz;
      // The way's heading: the chord from two samples behind to three ahead, eased from this sample's to the next's so
      // that a mount set aside of the way moves on smoothly through its turns (js/wgsl/townsfolk.js wayHeading).
      let route0 = routeHeader + 2u;
      let last = sampleCount - 1u;
      let chord0 = routes[route0 + min(si + 3u, last)].xz - routes[route0 + u32(max(i32(si) - 2, 0))].xz;
      let chord1 = routes[route0 + min(si + 4u, last)].xz - routes[route0 + u32(max(i32(si) - 1, 0))].xz;
      let forward = normalize(mix(chord0, chord1, sFrac) + vec2f(1e-4, 0.0));
      streetMountForward = forward;
      let prefLat = going * side * ws.x;
      let curLat = select(prefLat, av0.x, hasInit);
      let aside = vec2f(forward.y, -forward.x) * curLat;
      worldXZ = vec2f(hereXYZ.x + aside.x, hereXYZ.z + aside.y);
      wayGroundY = hereXYZ.y + curLat * ws.y;
      let facing = forward * going;
      walkYaw = atan2(facing.x, facing.y);
      rolled = walked;
      tau = walked;
      moveAmt = select(clamp(speed / 2.2, 0.35, 1.0), 0.0, stopped);
    } else {
      wayGroundY = herdGroundY(vec2f(fate.motion.z, fate.motion.y));
    }
  } else if (travelling) {
    if (caravanWalkerCode > 0u && (caravanWalkerCode - 1u) < WB_MOUNT_POSE_MAX) {
      caravanWalkerIdx = caravanWalkerCode - 1u;
      worldBodies[WB_MOUNT_POSE_BASE + caravanWalkerIdx] = WorldBody(vec4f(0.0), vec4f(0.0));
    }
    routeHeader = u32(seed.anchor.x);
    let caravanAbroad = fract(f32(routeHeader) * 0.61803399 + clamp(-roamR - 1.0, 0.0, 0.9999) * 0.731);
    if (fate.status.x < 1.5 && caravanAbroad > 0.1 + 0.9 * smoothstep(-0.1, 0.14, F.sunDir.y)) { return; }
    let head = routes[routeHeader];
    let days = max(head.y - head.x, 1e-3);
    let share = clamp((cfg.boardDay - head.x) / days, 0.0, 1.0);
    let phaseOffset = clamp(-roamR - 1.0, 0.0, 0.9999);
    let phaseShare = fract(share + phaseOffset);
    // Synchronized atomic hitch headway delay: all 3 members of a coupled hitch ([veh, draftL, draftR])
    // read the vehicle's snapshotted delayM & smoothMoveFrac from herdSeen so the whole rig brakes & queues as one.
    var hitchVehIdx = idx;
    if (isDraftBeast) {
      hitchVehIdx = select(idx - 2u, idx - 1u, seed.traits.w < 0.0);
    }
    let validHitchPair = isHitch && hitchVehIdx < cfg.count && (hitchVehIdx + 2u) < cfg.count
      && abs(seeds[hitchVehIdx].anchor.y - seed.anchor.y) < 1e-3;
    let isPlowHitch = isPlow || (isDraftBeast && validHitchPair && u32(round(seeds[hitchVehIdx].traits.z)) == 14u);
    let yokeAheadM = select(CARAVAN_YOKE_AHEAD_M, PLOW_YOKE_AHEAD_M, isPlowHitch);
    let calSpeed = head.w / days * cfg.daysPerSecond;
    // Active trains pace at 0.92 m/s; ox-plow teams work furrows at 0.56 m/s; mounted road couriers trot/canter at 2.85 m/s.
    let basePace = select(select(0.92, 0.56, isPlowHitch), 2.85, hasTack);
    let paceFloor = max(0.0, basePace - calSpeed);
    let cycle = max(head.w + 48.0, 1.0);
    var hitchDelayM = 0.0;
    var hitchMoveFrac = 1.0;
    if (validHitchPair) {
      let hav = herdSeen[hitchVehIdx].avoid;
      if (hav.z >= 0.5) {
        hitchDelayM = hav.y;
        hitchMoveFrac = clamp(hav.w, 0.0, 1.0);
      }
    }
    let rawDist = fract(share + phaseOffset) * head.w + paceFloor * t - hitchDelayM;
    let wrappedDist = rawDist - cycle * floor(rawDist / cycle);
    let headDist = select(max(0.0, phaseShare * head.w - hitchDelayM), wrappedDist, calSpeed < basePace && head.w > 1.0);

    let wander = select(0.0, 1.0, !isHitch && !hasTack);
    let behind = seed.anchor.y + wander * 0.9 * sin(t * 0.11 + phase * 3.0);
    anchorRolled = headDist - behind;
    let yokeRolled = anchorRolled + yokeAheadM;
    rolled = select(anchorRolled, yokeRolled, isDraftBeast);

    let atVeh = herdRouteAt(routeHeader, anchorRolled);
    yokeSample = herdRouteAt(routeHeader, yokeRolled);
    var at = atVeh;
    if (isDraftBeast) { at = yokeSample; }
    routeDeckY = at.deckY;
    routeCenterXZ = at.pos;
    routeFwd = at.dir;
    let bridgeAhead = herdRouteAt(routeHeader, min(head.w, rolled + 3.5)).deckY > 0.25;
    let bridgeBehind = herdRouteAt(routeHeader, max(0.0, rolled - 3.5)).deckY > 0.25;
    nearRouteBridge = routeDeckY > 0.25 || bridgeAhead || bridgeBehind;

    var lateral = seed.traits.w + wander * 0.55 * sin(t * 0.13 + phase * 7.0);
    if (routeDeckY > 0.25) {
      lateral = clamp(lateral, -0.78, 0.78);
    } else if (nearRouteBridge) {
      lateral = clamp(lateral, -0.95, 0.95);
    }
    worldXZ = at.pos + vec2f(at.dir.y, -at.dir.x) * lateral;
    walkYaw = atan2(at.dir.x, at.dir.y) + wander * 0.25 * sin(t * 0.21 + phase * 5.0);

    // Check coupled hitch destruction state ([vehicle = base, draftL = base+1, draftR = base+2]).
    var hitchDamaged = fate.status.x >= 1.5;
    var unhitchedBolt = false;
    if (isHitch) {
      var vehIdx = idx;
      if (isDraftBeast) {
        vehIdx = select(idx - 2u, idx - 1u, seed.traits.w < 0.0);
      }
      let draftL = vehIdx + 1u;
      let draftR = vehIdx + 2u;
      if (vehIdx < cfg.count && draftR < cfg.count && abs(seeds[vehIdx].anchor.y - seed.anchor.y) < 1e-3) {
        // The hitch as the last step left it (herdSeen), the same for all three of it whichever runs first.
        let vf = herdSeen[vehIdx].fate;
        let dlf = herdSeen[draftL].fate;
        let drf = herdSeen[draftR].fate;
        if (vf.status.x >= 1.5) {
          hitchDamaged = true;
          if (isVehicle) {
            flags = flags | 4u;
            hitAge = herdSecondsSince(vf.status.y, t);
            hitDirAngle = atan2(vf.status.z, vf.status.w);
            anchorRolled = vf.motion.x;
            worldXZ = vec2f(vf.motion.z, vf.motion.y);
            walkYaw = vf.motion.w;
            moveAmt = 0.0;
          } else if (fate.status.x < 1.5) {
            // Vehicle shattered: surviving unhitched draft beast breaks free and gallops ahead!
            unhitchedBolt = true;
            let boltAge = herdSecondsSince(vf.status.y, t);
            rolled = vf.motion.x + yokeAheadM + min(boltAge, 32.0) * 4.4;
            let boltAt = herdRouteAt(routeHeader, rolled);
            routeDeckY = boltAt.deckY;
            let veer = seed.traits.w * (1.0 + 0.45 * smoothstep(0.0, 2.0, boltAge));
            worldXZ = boltAt.pos + vec2f(boltAt.dir.y, -boltAt.dir.x) * veer;
            walkYaw = atan2(boltAt.dir.x, boltAt.dir.y);
          }
        } else if (dlf.status.x >= 1.5 || drf.status.x >= 1.5) {
          // One or both draft beasts felled: vehicle halts on roadbed and drops draft pole!
          hitchDamaged = true;
          let useLeft = dlf.status.x >= 1.5;
          let hfStatus = select(drf.status, dlf.status, useLeft);
          let hfMotion = select(drf.motion, dlf.motion, useLeft);
          anchorRolled = hfMotion.x - yokeAheadM;
          let haltedVeh = herdRouteAt(routeHeader, anchorRolled);
          yokeSample = herdRouteAt(routeHeader, hfMotion.x);
          if (isVehicle) {
            flags = flags | 8u;
            hitAge = herdSecondsSince(hfStatus.y, t);
            worldXZ = haltedVeh.pos;
            routeDeckY = haltedVeh.deckY;
            walkYaw = atan2(haltedVeh.dir.x, haltedVeh.dir.y);
          } else if (fate.status.x < 1.5) {
            rolled = hfMotion.x;
            worldXZ = yokeSample.pos + vec2f(yokeSample.dir.y, -yokeSample.dir.x) * seed.traits.w;
            routeDeckY = yokeSample.deckY;
            walkYaw = atan2(yokeSample.dir.x, yokeSample.dir.y);
          }
        }
      }
    }

    // Atomic hitch culling for intact hitches; damaged/wrecked hitches remain visible on the road.
    let vehSurfY = herdSurfaceY(atVeh.pos, atVeh.deckY);
    let yokeSurfY = herdSurfaceY(yokeSample.pos, yokeSample.deckY);
    let hitchDry = (vehSurfY >= 0.32 || atVeh.deckY > 0.25) && (yokeSurfY >= 0.32 || yokeSample.deckY > 0.25);
    let hitchSpanOk = anchorRolled > 0.5 && yokeRolled < head.w - 0.5 && hitchDry;
    let singleSpanOk = rolled > 0.0 && rolled < head.w;
    let onRoad = hitchDamaged || (cfg.boardDay >= head.x && cfg.boardDay <= head.y + 0.05 && select(singleSpanOk, hitchSpanOk, isHitch && !unhitchedBolt));
    if (!onRoad) { return; }
    let visSpeed = max(calSpeed, basePace);
    // Atomic vehicle headway queuing: vehicle slot scans ahead of its oxen yoke and updates synchronized delayM + smoothMoveFrac.
    if (isVehicle && validHitchPair && !hitchDamaged && !unhitchedBolt) {
      let avH = herdAvoid[idx];
      let hHasInit = avH.z >= 0.5;
      let rawDtH = select(0.0, herdSecondsSince(avH.z - 1.0, t), hHasInit);
      let hValid = hHasInit && rawDtH >= 0.0 && rawDtH < 1.5;
      let dtH = select(0.0, min(rawDtH, 0.10), hValid);
      let prevStallH = select(0.0, avH.x, hValid);
      let prevDelayH = select(0.0, avH.y, hHasInit);
      let prevMoveH = select(1.0, clamp(avH.w, 0.0, 1.0), hValid);
      var wantMoveH = 1.0;
      var blockedHardH = false;
      let yokeW = yokeSample.pos + shiftXZ;
      let yFwd = yokeSample.dir;
      let yRight = vec2f(yFwd.y, -yFwd.x);
      let wbHdrH = worldBodies[WB_HEADER_SLOT].pos;
      let nHerdsH = min(u32(wbHdrH.y + 0.5), WB_HERD_MAX);
      let nWalkersH = min(u32(wbHdrH.z + 0.5), WB_WALKER_MAX);
      for (var pKind = 0u; pKind < 3u; pKind++) {
        var bStart = WB_CAPTAIN_SLOT;
        var bEnd = WB_CAPTAIN_SLOT + 1u;
        if (pKind == 1u) { bStart = WB_HERD_BASE; bEnd = WB_HERD_BASE + nHerdsH; }
        else if (pKind == 2u) { bStart = WB_WALKER_BASE; bEnd = WB_WALKER_BASE + nWalkersH; }
        for (var bi = bStart; bi < bEnd; bi++) {
          if (pKind == 1u) {
            let hi = bi - WB_HERD_BASE;
            if (hi >= hitchVehIdx && hi <= hitchVehIdx + 2u) { continue; }
          }
          if (pKind == 2u && caravanWalkerIdx < WB_WALKER_MAX && bi == WB_WALKER_BASE + caravanWalkerIdx) { continue; }
          var ob: WorldBody;
          if (pKind == 1u) { ob = herdSeen[bi - WB_HERD_BASE].body; } else { ob = worldBodies[bi]; }
          if (ob.pos.w <= 0.01) { continue; }
          let dXZ = ob.pos.xz - yokeW;
          if (abs(dXZ.x) > 11.5 || abs(dXZ.y) > 11.5 || abs(ob.pos.y - yokeSurfY) > 2.6) { continue; }
          let oFlags = u32(ob.dir.w + 0.5);
          if ((oFlags & WB_FLAG_ACTIVE) == 0u) { continue; }
          let fwdD = dot(dXZ, yFwd);
          let latD = abs(dot(dXZ, yRight));
          let isVehO = (oFlags & WB_FLAG_VEHICLE) != 0u;
          let isCapO = (oFlags & WB_FLAG_CAPTAIN) != 0u;
          let isMountO = (oFlags & WB_FLAG_MOUNT) != 0u;
          let isAnimalO = (oFlags & WB_FLAG_ANIMAL) != 0u;
          // Account for full physical hitch reach: oxen noses extend +1.44 m ahead of yokeW and a vehicle's
          // tailgate extends -2.80 m behind its center, so stopping at ob.pos.w + 3.95 m leaves clean daylight.
          let lookAhead = select(select(select(3.4, 5.8, isAnimalO), 5.2, isCapO || isMountO), 10.5, isVehO);
          let latBand = ob.pos.w + select(1.15, 1.45, isVehO || isAnimalO);
          if (fwdD > -0.35 && fwdD < lookAhead && latD < latBand) {
            let obDir = vec2f(sin(ob.dir.x), cos(ob.dir.x));
            let sameDir = dot(yFwd, obDir);
            let oStopped = (oFlags & WB_FLAG_STOPPED) != 0u || ob.dir.z < 0.12;
            let shouldYield = isCapO || oStopped || (!isVehO && !isAnimalO) || sameDir > 0.15 || (bi - WB_HERD_BASE) < idx;
            if (shouldYield) {
              let stopGap = ob.pos.w + select(select(1.35, 2.35, isAnimalO), 3.95, isVehO);
              let qCap = clamp((fwdD - stopGap) / max(lookAhead - stopGap, 1.0), 0.0, 1.0);
              wantMoveH = min(wantMoveH, qCap);
              if (isCapO || isVehO || isAnimalO) { blockedHardH = true; }
            }
          }
        }
      }
      var nextStallH = prevStallH;
      if (wantMoveH < 0.25 && dtH > 0.0) { nextStallH = min(prevStallH + dtH, 8.0); }
      else if (dtH > 0.0) { nextStallH = max(prevStallH - dtH * 1.5, 0.0); }
      if (!blockedHardH || nextStallH > 4.5) {
        wantMoveH = max(wantMoveH, smoothstep(4.5, 6.8, nextStallH));
      }
      let nextMoveH = prevMoveH + (wantMoveH - prevMoveH) * (1.0 - exp(-dtH * 4.5));
      var nextDelayH = prevDelayH + visSpeed * (1.0 - nextMoveH) * dtH;
      if (nextDelayH > cycle) { nextDelayH -= cycle * floor(nextDelayH / cycle); }
      herdAvoid[idx] = vec4f(nextStallH, nextDelayH, t + 1.0, nextMoveH);
      hitchMoveFrac = nextMoveH;
    }
    if (unhitchedBolt) {
      moveAmt = 1.0;
      tau = rolled * 1.35;
      isPanicking = true;
    } else if ((flags & 12u) != 0u || hitchDamaged) {
      moveAmt = 0.0;
      tau = rolled;
    } else {
      moveAmt = clamp(visSpeed / select(0.9, 2.2, hasTack), 0.0, 1.0) * select(1.0, hitchMoveFrac, validHitchPair);
      tau = rolled;
    }
  } else {
    let clock = pastureWalkTime(t, phase);
    tau = clock.x;
    moveAmt = clock.y;

    let offset0 = herdLissajous(tau, phase, flockHeading) * roamR;
    let offset1 = herdLissajous(tau + 0.12, phase, flockHeading) * roamR;
    worldXZ = seed.anchor.xy + offset0;

    let vel = offset1 - offset0;
    let velLen = length(vel);
    walkYaw = select(flockHeading + 0.55 * sin(phase * 3.1 + floor((t + phase * 4.456) / 28.0)), atan2(vel.x, vel.y), velLen > 1e-4);
  }

  // Apply existing panic/stampede or felled state BEFORE evaluating new incoming shots.
  if (!isVehicle && fate.status.x > 0.5 && fate.status.x < 1.5) {
    let panicAge = herdSecondsSince(fate.status.y, t);
    if (panicAge < HERD_STAMPEDE_SPAN_S) {
      var topSpeed = select(4.5, 6.4, species == 3u);
      if (species == 10u) { topSpeed = 7.6; }
      else if (species == 11u) { topSpeed = 5.4; }
      else if (species == 15u) { topSpeed = 6.2; }
      let runDist = topSpeed * (panicAge - 0.35 * panicAge * panicAge / HERD_STAMPEDE_SPAN_S);
      let fleeDir = vec2f(fate.status.z, fate.status.w);
      let runPos = vec2f(fate.motion.z, fate.motion.y) + fleeDir * runDist;
      let dryOk = herdGroundY(runPos) >= 0.45;
      let safePos = select(vec2f(fate.motion.z, fate.motion.y), runPos, dryOk);
      let settle = smoothstep(HERD_STAMPEDE_SPAN_S - 2.5, HERD_STAMPEDE_SPAN_S, panicAge);
      worldXZ = mix(safePos, worldXZ, settle);
      walkYaw = atan2(fleeDir.x, fleeDir.y);
      moveAmt = mix(1.0, moveAmt, settle);
      tau = runDist * 1.45;
      isPanicking = settle < 0.85;
    } else {
      fate.status.x = 0.0;
      fates[idx] = fate;
    }
  }

  // Unified GPU physical-space collision, anticipatory steering & body-turning (js/world-bodies.js).
  // Every live animal and street mount occupies real 2D capsule volume and steers cleanly around
  // static square monuments (Pelourinhos, wells, stalls), the ashore captain, vehicles, other animals, and pedestrians.
  let selfDims = herdBodyDims(species, scale);
  let selfR = selfDims.x;
  let selfHL = selfDims.y;
  if (!isVehicle && !isHitch && fate.status.x < 1.5 && !isPanicking) {
    let av = herdAvoid[idx];
    let rawHasInit = av.z >= 0.5;
    let rawDt = select(0.0, herdSecondsSince(av.z - 1.0, t), rawHasInit);
    // Re-initialize cleanly only after genuinely returning from indoors (> 1.5 s), and cap per-step dt <= 0.10 s.
    let hasInit = rawHasInit && rawDt >= 0.0 && rawDt < 1.5;
    let dt = select(0.0, min(rawDt, 0.10), hasInit);
    let hdr = worldBodies[WB_HEADER_SLOT].pos;
    let nStatic = min(u32(hdr.x + 0.5), WB_STATIC_MAX);
    let nHerds = min(u32(hdr.y + 0.5), WB_HERD_MAX);
    let nWalkers = min(u32(hdr.z + 0.5), WB_WALKER_MAX);

    if (isStreetMount) {
      let curLat = select(streetMountGoing * streetMountSide * streetMountHalfW, av.x, hasInit);
      // Preserve accumulated traffic clock delay across indoor pauses / slow frames so the mount never teleports forward!
      let curDelay = select(0.0, av.y, rawHasInit);
      let selfW = worldXZ + shiftXZ;
      let facing0 = streetMountForward * streetMountGoing;
      let right0 = vec2f(facing0.y, -facing0.x);
      let curRightM = curLat * streetMountGoing;
      let prefRightM = streetMountSide * streetMountHalfW;
      let selfY = select(herdGroundY(worldXZ), wayGroundY, wayGroundY > -500.0);

      var steerRightM = 0.0;
      var pushRightM = 0.0;
      var moveFrac = 1.0;
      var sawStatic = false;
      var solidBlockedM = false;
      var yieldedToPeer = false;

      // Scan captain (slot 1), static square obstacles, all other herds/mounts/vehicles, and pedestrians.
      for (var passKind = 0u; passKind < 4u; passKind++) {
        var bStart = WB_CAPTAIN_SLOT;
        var bEnd = WB_CAPTAIN_SLOT + 1u;
        if (passKind == 1u) { bStart = WB_STATIC_BASE; bEnd = WB_STATIC_BASE + nStatic; }
        else if (passKind == 2u) { bStart = WB_HERD_BASE; bEnd = WB_HERD_BASE + nHerds; }
        else if (passKind == 3u) { bStart = WB_WALKER_BASE; bEnd = WB_WALKER_BASE + nWalkers; }
        for (var bi = bStart; bi < bEnd; bi++) {
          if (passKind == 2u && bi == WB_HERD_BASE + idx) { continue; }
          if (passKind == 3u && streetMountWalkerIdx < WB_WALKER_MAX && bi == WB_WALKER_BASE + streetMountWalkerIdx) { continue; }
          // Other herds are read as the last step left them, never from the slots this step is writing.
          var ob: WorldBody;
          if (passKind == 2u) { ob = herdSeen[bi - WB_HERD_BASE].body; } else { ob = worldBodies[bi]; }
          if (ob.pos.w <= 0.01) { continue; }
          let dXZ = ob.pos.xz - selfW;
          if (abs(dXZ.x) > 7.5 || abs(dXZ.y) > 7.5 || abs(ob.pos.y - selfY) > 2.6) { continue; }
          let oFlags = u32(ob.dir.w + 0.5);
          if ((oFlags & WB_FLAG_ACTIVE) == 0u) { continue; }
          let isStat = (oFlags & WB_FLAG_STATIC) != 0u;
          let isCap = (oFlags & WB_FLAG_CAPTAIN) != 0u;
          let isVeh = (oFlags & WB_FLAG_VEHICLE) != 0u;
          let isPeerMount = (oFlags & (WB_FLAG_MOUNT | WB_FLAG_ANIMAL)) != 0u;
          let obDir = vec2f(sin(ob.dir.x), cos(ob.dir.x));
          let ct = wbCapsuleContact(selfW, facing0, selfHL, selfR, ob.pos.xz, obDir, ob.dir.y, ob.pos.w);
          let sep = ct.xy; // from B to A
          let gap = ct.z;
          let pen = ct.w;
          let fwd = dot(dXZ, facing0);
          let lat = dot(dXZ, right0);
          let lookDist = select(select(3.6, 4.8, isPeerMount || isCap), 6.2, isStat || isVeh);
          let backDist = select(-1.4, -2.8, isStat || isVeh);
          // Felt from as far as it is steered by, the steer fading to nothing there: a body at the edge of its reach
          // never flicks it from one side of the way to the other.
          let reachGap = select(1.8, 3.2, isStat || isVeh);
          // Hysteresis on pass side: keep committed side when near centerline instead of flickering left/right.
          let tieBias = select(select(-1.0, 1.0, (idx & 1u) == 0u), select(-1.0, 1.0, curRightM >= 0.0), abs(curRightM) > 0.25);
          if (fwd > backDist && fwd < lookDist && gap < reachGap) {
            if (isStat) { sawStatic = true; }
            let prox = 1.0 - clamp(max(gap, 0.0) / reachGap, 0.0, 1.0);
            let sideSign = select(select(-1.0, 1.0, lat < 0.0), tieBias, abs(lat) < 0.26);
            let sameDir = dot(facing0, obDir);
            var passSign = sideSign;
            if (!isStat && sameDir < -0.25) { passSign = 1.0; }
            let clearNeed = max(0.0, (selfR + ob.pos.w + select(0.45, 1.05, isStat || isVeh)) - abs(lat));
            let gain = select(select(0.60, 1.05, isPeerMount || isCap), 1.85, isStat || isVeh);
            steerRightM += passSign * (0.42 + clearNeed) * prox * gain;
          }
          if (!streetMountStopped && fwd > 0.10 && gap < select(0.65, 1.25, isStat || isVeh || isPeerMount) && abs(lat) < (selfR + ob.pos.w) * 0.92) {
            let qCap = clamp(gap / select(0.65, 1.25, isStat || isVeh || isPeerMount), 0.0, 1.0);
            if (isStat || isCap || isVeh) {
              moveFrac = min(moveFrac, max(0.22, qCap));
              if (isCap || isVeh) { solidBlockedM = true; }
            } else if (isPeerMount) {
              // Deterministic right-of-way between two horses: higher index yields first, lower index keeps moving!
              let peerIdx = bi - WB_HERD_BASE;
              let oStopped = (oFlags & WB_FLAG_STOPPED) != 0u || ob.dir.z < 0.08;
              let sameDir = dot(facing0, obDir);
              if (idx > peerIdx || (sameDir > 0.35 && oStopped)) {
                moveFrac = min(moveFrac, max(0.06, qCap));
                yieldedToPeer = true;
              } else {
                moveFrac = min(moveFrac, max(0.28, qCap));
              }
            } else {
              // Street mounts take courteous right-of-way over pedestrians: slow to a careful walk while riders &
              // walkers step aside, never freezing into a permanent mutual standoff!
              let oStopped = (oFlags & WB_FLAG_STOPPED) != 0u || ob.dir.z < 0.08;
              let pedFloor = select(0.16, 0.24, oStopped || abs(lat) > 0.35);
              moveFrac = min(moveFrac, max(pedFloor, qCap));
            }
          }
          if (pen > 0.0) {
            if (isStat) { sawStatic = true; }
            if (isCap || isVeh) { solidBlockedM = true; }
            let latPush = dot(sep, right0);
            let pushSign = select(sign(latPush), select(select(-1.0, 1.0, lat < 0.0), tieBias, abs(lat) < 0.22), abs(latPush) < 0.22);
            // Half-step peer-peer separation (0.48) prevents 2x mutual overshoot oscillation; full resolution for solid static/vehicle.
            let wPush = select(select(0.48, 0.85, isCap || isVeh), 1.05, isStat);
            pushRightM += pushSign * (pen + select(0.02, 0.08, isStat)) * wPush;
            if (fwd > 0.0) {
              let penFloor = select(select(0.16, 0.08, isPeerMount && idx > (bi - WB_HERD_BASE)), 0.08, isCap || isVeh);
              moveFrac = min(moveFrac, penFloor);
            }
          }
        }
      }

      // Bounded stall-breaker for street mounts (persisted in fate.motion.x while healthy): releases any transient
      // narrow-lane standoff against pedestrians or peer horses cleanly while still respecting captain & wagons.
      var mountStallS = select(0.0, clamp(fate.motion.x, 0.0, 6.0), hasInit && fate.status.x < 0.5);
      if (!streetMountStopped && moveFrac < 0.35 && !solidBlockedM && dt > 0.0) {
        mountStallS = min(mountStallS + dt, 6.0);
      } else if (dt > 0.0) {
        mountStallS = max(mountStallS - dt * 1.8, 0.0);
      }
      if (fate.status.x < 0.5) {
        fate.motion.x = mountStallS;
        fates[idx].motion.x = mountStallS;
      }
      let stallStart = select(1.6, 2.8, yieldedToPeer);
      let mountEscape = select(smoothstep(stallStart, stallStart + 1.5, mountStallS), 0.0, solidBlockedM);
      moveFrac = max(moveFrac, mountEscape * 0.78);

      let maxLat = select(
        streetMountHalfW,
        max(0.0, streetMountHalfW - 0.08),
        streetMountOnDeck
      );
      let wantRightM = clamp(prefRightM + clamp(steerRightM, -maxLat * 1.35, maxLat * 1.35), -maxLat, maxLat);
      let latRate = select(1.75, 3.2, sawStatic || abs(pushRightM) > 0.05);
      let maxLatStep = dt * latRate;
      // Eased toward where it would be, strictly clamped inside each sample's physical wall-to-wall clearance so
      // horses never steer sideways into flanking houses or gate piers while still keeping full room on open plazas.
      let smoothRightM = curRightM + clamp((wantRightM - curRightM) * (1.0 - exp(-dt * 5.5)), -maxLatStep, maxLatStep);
      let latBound = maxLat;
      let maxPushStep = dt * select(2.2, 3.8, sawStatic);
      let finalRightM = clamp(smoothRightM + clamp(pushRightM, -maxPushStep, maxPushStep), -latBound, latBound);
      let newLat = finalRightM * streetMountGoing;
      let latVel = select(0.0, (finalRightM - curRightM) / max(dt, 0.016), dt > 1e-4);
      let newDelay = curDelay + select(0.0, dt * (1.0 - moveFrac), !streetMountStopped && dt > 0.0);

      let asideNew = vec2f(streetMountForward.y, -streetMountForward.x) * newLat;
      worldXZ = streetMountCenterXZ + asideNew;
      let onWideSquare = abs(newLat) > streetMountHalfW + 0.18 && !streetMountOnDeck;
      wayGroundY = select(streetMountCenterY + newLat * streetMountCrossSlope, herdGroundY(worldXZ), onWideSquare);
      if (moveFrac < 0.14) { streetMountStopped = true; }
      moveAmt = select(clamp((streetMountSpeed * moveFrac) / 2.2, 0.20, 1.0), 0.0, streetMountStopped);

      // The horse turns smoothly toward its filtered velocity vector (deadband suppresses micro-correction yaw jitter).
      let baseYaw = atan2(facing0.x, facing0.y);
      let effLatVel = clamp(latVel, -1.35, 1.35) * smoothstep(0.18, 0.65, abs(latVel));
      let travelVec = facing0 * max(0.55, streetMountSpeed * moveFrac) + right0 * effLatVel;
      let targetYaw = select(baseYaw, atan2(travelVec.x, travelVec.y), !streetMountStopped);
      let prevYaw = select(baseYaw, av.w, hasInit);
      let maxTurn = dt * 2.4;
      walkYaw = prevYaw + clamp(herdTurnDelta(prevYaw, targetYaw) * (1.0 - exp(-dt * 6.5)), -maxTurn, maxTurn);
      herdAvoid[idx] = vec4f(newLat, newDelay, t + 1.0, walkYaw);
    } else {
      // Pasture livestock & loose caravan droves/riders: 2D world-space capsule avoidance + body turning.
      let nomXZ = worldXZ;
      let curOff = select(vec2f(0.0), av.xy, hasInit);
      let curXZ = nomXZ + curOff;
      let selfW = curXZ + shiftXZ;
      let selfDir = vec2f(sin(walkYaw), cos(walkYaw));
      let selfRight = vec2f(selfDir.y, -selfDir.x);
      let selfY = select(herdGroundY(curXZ), max(herdGroundY(curXZ), routeDeckY), travelling && routeDeckY > 0.25);

      var steerXZ = vec2f(0.0);
      var pushXZ = vec2f(0.0);
      var moveFrac = 1.0;

      for (var passKind = 0u; passKind < 4u; passKind++) {
        var bStart = WB_CAPTAIN_SLOT;
        var bEnd = WB_CAPTAIN_SLOT + 1u;
        if (passKind == 1u) { bStart = WB_STATIC_BASE; bEnd = WB_STATIC_BASE + nStatic; }
        else if (passKind == 2u) { bStart = WB_HERD_BASE; bEnd = WB_HERD_BASE + nHerds; }
        else if (passKind == 3u) { bStart = WB_WALKER_BASE; bEnd = WB_WALKER_BASE + nWalkers; }
        for (var bi = bStart; bi < bEnd; bi++) {
          if (passKind == 2u && bi == WB_HERD_BASE + idx) { continue; }
          var ob: WorldBody;
          if (passKind == 2u) { ob = herdSeen[bi - WB_HERD_BASE].body; } else { ob = worldBodies[bi]; }
          if (ob.pos.w <= 0.01) { continue; }
          let dXZ = ob.pos.xz - selfW;
          if (abs(dXZ.x) > 5.5 || abs(dXZ.y) > 5.5 || abs(ob.pos.y - selfY) > 2.4) { continue; }
          let oFlags = u32(ob.dir.w + 0.5);
          if ((oFlags & WB_FLAG_ACTIVE) == 0u) { continue; }
          let isStat = (oFlags & WB_FLAG_STATIC) != 0u;
          let isCap = (oFlags & WB_FLAG_CAPTAIN) != 0u;
          let isVeh = (oFlags & WB_FLAG_VEHICLE) != 0u;
          let obDir = vec2f(sin(ob.dir.x), cos(ob.dir.x));
          let ct = wbCapsuleContact(selfW, selfDir, selfHL, selfR, ob.pos.xz, obDir, ob.dir.y, ob.pos.w);
          let sep = ct.xy;
          let gap = ct.z;
          let pen = ct.w;
          let fwd = dot(dXZ, selfDir);
          let lat = dot(dXZ, selfRight);
          let lookGap = select(1.15, 2.2, isStat || isCap || isVeh);
          if (gap < lookGap && fwd > -0.4) {
            let prox = 1.0 - clamp(max(gap, 0.0) / lookGap, 0.0, 1.0);
            let tangSign = select(select(-1.0, 1.0, lat < 0.0), select(-1.0, 1.0, (idx & 1u) == 0u), abs(lat) < 0.22);
            let tang = selfRight * tangSign;
            steerXZ += (sep * 0.65 + tang * 0.85) * prox * select(0.85, 1.65, isStat || isCap || isVeh);
            if (fwd > 0.1 && gap < 0.45 && abs(lat) < (selfR + ob.pos.w) * 0.8) {
              moveFrac = min(moveFrac, clamp(gap / 0.45, 0.12, 1.0));
            }
          }
          if (pen > 0.0) {
            let wPush = select(0.48, 0.92, isStat || isCap || isVeh);
            pushXZ += sep * (pen + 0.02) * wPush;
            if (fwd > 0.0) { moveFrac = min(moveFrac, 0.15); }
          }
        }
      }

      let onOrNearBridge = travelling && nearRouteBridge;
      let decay = exp(-dt * select(0.45, 2.5, onOrNearBridge));
      let pushLen = length(pushXZ);
      let maxPush = dt * 3.0;
      let clampedPush = select(pushXZ, pushXZ * (maxPush / max(pushLen, 1e-4)), pushLen > maxPush);
      let stepVec = clamp(steerXZ, vec2f(-1.8), vec2f(1.8)) * dt * 1.25 + clampedPush;
      var candOff = curOff * decay + stepVec;
      let maxOff = max(abs(roamR) + ${HERD_AVOID_BEYOND_ROAM_M.toFixed(1)}, ${HERD_AVOID_LEAST_M.toFixed(1)});
      let candLen = length(candOff);
      var clampedOff = select(candOff, candOff * (maxOff / candLen), candLen > maxOff);
      if (onOrNearBridge) {
        // Strictly bound lateral drift inside bridge handrails so road horses & droves never wander off a bridge deck.
        let rRight = vec2f(routeFwd.y, -routeFwd.x);
        let relCand = (nomXZ + clampedOff) - routeCenterXZ;
        let bridgeMaxLat = select(0.95, 0.78, routeDeckY > 0.25);
        let latClamped = clamp(dot(relCand, rRight), -bridgeMaxLat, bridgeMaxLat);
        let alongClamped = clamp(dot(relCand, routeFwd), -1.2, 1.2);
        clampedOff = (routeCenterXZ + rRight * latClamped + routeFwd * alongClamped) - nomXZ;
      }
      let candXZ = nomXZ + clampedOff;
      let drySafe = herdGroundY(candXZ) >= 0.40 || (travelling && routeDeckY > 0.25);
      let finalOff = select(select(curOff, clampedOff, drySafe), clampedOff, onOrNearBridge);
      worldXZ = nomXZ + finalOff;
      let dispVel = select(vec2f(0.0), (finalOff - curOff) / max(dt, 0.016), dt > 1e-4);
      let dispSpd = length(dispVel);
      let effDisp = dispVel * smoothstep(0.18, 0.65, dispSpd);
      let baseSpd = select(select(0.65, 1.25, species == 3u || species == 15u), select(0.95, 0.55, species == 11u), species == 10u || species == 11u) * moveAmt * moveFrac;
      let combinedV = selfDir * baseSpd + effDisp;
      let vLen = length(combinedV);
      let prevYaw = select(walkYaw, av.w, hasInit);
      let targetYaw = select(walkYaw, atan2(combinedV.x, combinedV.y), vLen > 0.22);
      let maxTurn = dt * 2.0;
      walkYaw = prevYaw + clamp(herdTurnDelta(prevYaw, targetYaw) * (1.0 - exp(-dt * 6.5)), -maxTurn, maxTurn);
      moveAmt = max(moveAmt * moveFrac, clamp(dispSpd / 1.6, 0.0, 0.75));
      herdAvoid[idx] = vec4f(finalOff.x, finalOff.y, t + 1.0, walkYaw);
    }
  }

  var groundY = herdGroundY(worldXZ);
  if (isStreetMount && fate.status.x < 1.5 && wayGroundY > -500.0) {
    groundY = wayGroundY;
  } else if (isStreetMount && wayGroundY > -500.0) {
    groundY = max(groundY, wayGroundY);
  }
  let onBridge = travelling && routeDeckY > 0.25;
  var wy = select(groundY, max(groundY, routeDeckY), onBridge);

  // Evaluate incoming cannonball / roundshot sweeps (shots).
  if (shots.header.x > 0u && fate.status.x < 1.5) {
    var hitH = 0.90 * scale;
    var hitR = 0.48 * scale;
    if (species == 1u) { hitH = 1.52 * scale; hitR = 0.88 * scale; }
    else if (species == 2u) { hitH = 0.72 * scale; hitR = 0.44 * scale; }
    else if (species == 3u) { hitH = select(1.75, 2.20, hasTack) * scale; hitR = 0.86 * scale; }
    else if (species == 10u) { hitH = 1.60 * scale; hitR = 0.62 * scale; }
    else if (species == 11u) { hitH = 0.36 * scale; hitR = 0.22 * scale; }
    else if (species == 15u) { hitH = 2.15 * scale; hitR = 0.94 * scale; }
    else if (isVehicle) { hitH = 2.02 * scale; hitR = 1.45 * scale; }

    let shotCount = min(shots.header.x, ${HERD_SHOT_LIMIT}u);
    for (var sIdx = 0u; sIdx < shotCount; sIdx = sIdx + 1u) {
      let sh = shots.list[sIdx];
      let sa = vec3f(sh.a.x - shiftXZ.x, sh.a.y, sh.a.z - shiftXZ.y);
      let sb = vec3f(sh.b.x - shiftXZ.x, sh.b.y, sh.b.z - shiftXZ.y);
      let seg = sb - sa;
      let segLen2 = dot(seg, seg);
      let midC = vec3f(worldXZ.x, wy + hitH * 0.5, worldXZ.y);
      let tSeg = select(0.0, clamp(dot(midC - sa, seg) / segLen2, 0.0, 1.0), segLen2 > 1e-6);
      let closest = sa + seg * tSeg;
      let dxz = worldXZ - closest.xz;
      let dyBox = max(max(wy - closest.y, closest.y - (wy + hitH)), 0.0);
      let distShot = length(vec3f(dxz.x, dyBox, dxz.y));
      if (distShot <= hitR + sh.a.w) {
        let rawDir = select(dxz, seg.xz, dot(seg.xz, seg.xz) > 1e-4);
        let hitDir = select(vec2f(0.0, 1.0), normalize(rawDir), dot(rawDir, rawDir) > 1e-6);
        let savedRoll = select(rolled, anchorRolled, isVehicle);
        fate.status = vec4f(2.0, t, hitDir.x, hitDir.y);
        fate.motion = vec4f(savedRoll, worldXZ.y, worldXZ.x, walkYaw);
        fates[idx] = fate;
        if (isVehicle) {
          flags = flags | 4u;
          hitAge = 0.0;
          hitDirAngle = atan2(hitDir.x, hitDir.y);
        }
        break;
      } else if (!isVehicle && !isHitch && !isStreetMount && distShot < HERD_STAMPEDE_M) {
        let away = worldXZ - closest.xz;
        let fleeDir = select(vec2f(sin(walkYaw), cos(walkYaw)), normalize(away), dot(away, away) > 1e-4);
        fate.status = vec4f(1.0, t, fleeDir.x, fleeDir.y);
        fate.motion = vec4f(rolled, worldXZ.y, worldXZ.x, walkYaw);
        fates[idx] = fate;
        isPanicking = true;
        moveAmt = 1.0;
      }
    }
  }

  // Apply felled knockback & stationary resting placement for struck livestock (species 0..3).
  if (!isVehicle && fate.status.x >= 1.5) {
    flags = flags | 2u;
    hitAge = herdSecondsSince(fate.status.y, t);
    hitDirAngle = atan2(fate.status.z, fate.status.w);
    let kbDist = (0.8 + 1.0 * fract(phase * 13.7 + 0.31)) * (1.0 - exp(-hitAge * 5.5));
    let kbPos = vec2f(fate.motion.z, fate.motion.y) + vec2f(fate.status.z, fate.status.w) * kbDist;
    let kbGround = herdGroundY(kbPos);
    var felledXZ = select(vec2f(fate.motion.z, fate.motion.y), kbPos, kbGround >= 0.35 || onBridge || isStreetMount);
    if (onBridge) {
      let rRight = vec2f(routeFwd.y, -routeFwd.x);
      let relF = felledXZ - routeCenterXZ;
      felledXZ = routeCenterXZ + rRight * clamp(dot(relF, rRight), -0.82, 0.82) + routeFwd * clamp(dot(relF, routeFwd), -2.2, 2.2);
    }
    worldXZ = felledXZ;
    walkYaw = fate.motion.w;
    moveAmt = 0.0;
    groundY = herdGroundY(worldXZ);
    if (isStreetMount && wayGroundY > -500.0) { groundY = max(groundY, wayGroundY); }
    wy = select(groundY, max(groundY, routeDeckY), onBridge);
  }

  if (wy < 0.32 && !onBridge && !isStreetMount) { return; }
  // Drawn standing on the ground the land draws there (js/continuum-ground.js), where it stands on the land and not on
  // a deck or a street raised over it; street mounts mirror TOWNSFOLK_WALK's dry-land ground lift so horse & rider stay flush.
  if (isStreetMount) {
    if (wy > -0.02 && !streetMountOnDeck) { wy += continuumGroundLift(worldXZ + shiftXZ); }
  } else if (!onBridge && wy <= herdGroundY(worldXZ) + 0.01) {
    wy += continuumGroundLift(worldXZ + shiftXZ);
  }

  // Axle-to-axle pitch and articulated draft tongue orientation.
  var slopePitch = 0.0;
  var tongueYaw = 0.0;
  var tonguePitch = 0.0;
  if (isVehicle && travelling) {
    let zFront = select(select(1.05, 1.18, species == 5u), 0.95, species == 6u);
    let zBack = select(select(-1.10, -1.18, species == 5u), -0.95, species == 6u);
    let atF = herdRouteAt(routeHeader, anchorRolled + zFront);
    let atB = herdRouteAt(routeHeader, anchorRolled + zBack);
    let chord = atF.pos - atB.pos;
    if ((flags & 4u) == 0u && length(chord) > 0.15) {
      walkYaw = atan2(chord.x, chord.y);
    }
    let hFront = herdSurfaceY(atF.pos, atF.deckY);
    let hBack = herdSurfaceY(atB.pos, atB.deckY);
    slopePitch = clamp(-atan2(hFront - hBack, max(0.8, zFront - zBack)), -0.42, 0.42);

    if ((flags & 8u) != 0u) {
      // Draft team felled: draft pole pitches down onto the roadbed!
      tonguePitch = mix(0.0, 0.34, smoothstep(0.0, 0.45, hitAge));
      tongueYaw = 0.0;
    } else {
      let pivZ = select(select(1.35, 1.40, species == 5u), 1.15, species == 6u) * scale;
      let fwdVeh = vec2f(sin(walkYaw), cos(walkYaw));
      let pivXZ = worldXZ + fwdVeh * pivZ;
      let toYoke = yokeSample.pos - pivXZ;
      let yokeDist = max(1.6, length(toYoke));
      let dYaw = atan2(toYoke.x, toYoke.y) - walkYaw;
      tongueYaw = clamp(atan2(sin(dYaw), cos(dYaw)), -0.56, 0.56);
      let yokeGroundY = herdSurfaceY(yokeSample.pos, yokeSample.deckY);
      let resY = (yokeGroundY - wy) + yokeDist * sin(slopePitch);
      tonguePitch = clamp(-atan2(resY, yokeDist), -0.34, 0.34);
    }
  } else if (!isStreetMount) {
    let fwd = vec2f(sin(walkYaw), cos(walkYaw));
    let reach = 0.55;
    var hFront = herdGroundY(worldXZ + fwd * reach);
    var hBack = herdGroundY(worldXZ - fwd * reach);
    if (travelling) {
      let atF = herdRouteAt(routeHeader, rolled + reach);
      let atB = herdRouteAt(routeHeader, rolled - reach);
      if (atF.deckY > 0.25) { hFront = max(hFront, atF.deckY); }
      if (atB.deckY > 0.25) { hBack = max(hBack, atB.deckY); }
    }
    slopePitch = clamp(-atan2(hFront - hBack, reach * 2.0), -0.45, 0.45);
  }

  let alertCycle = sin(t * 0.31 + phase * 5.7);
  let wantGraze = select(1.0, smoothstep(-0.15, 0.25, alertCycle), species == 3u || species == 10u || species == 11u || species == 15u);
  var grazeAmt = select((1.0 - smoothstep(0.05, 0.45, moveAmt)) * wantGraze, 0.0, isHitch || isVehicle || hasTack);
  if (isPanicking) {
    grazeAmt = -0.28; // Head raised in alarm while stampeding!
  }
  // A beast's gait is turned by the ground it covers since its last step, a stride a turn, its legs swept along the
  // way it went (up to HERD_GAIT_ASIDE off its heading), so each planted hoof stays where it was set down (backing
  // turns it back); a vehicle's wheels by the road it has rolled. A jump farther than any pace (a beast stood again
  // elsewhere) turns nothing.
  let moved = worldXZ - fate.gait.yz;
  let stood = fate.gait.w > 0.5 && length(moved) < 6.0;
  let movedOn = dot(moved, vec2f(sin(walkYaw), cos(walkYaw)));
  let movedAcross = dot(moved, vec2f(cos(walkYaw), -sin(walkYaw)));
  let backing = select(1.0, -1.0, movedOn < 0.0);
  let aside = select(0.0, clamp(atan2(movedAcross * backing, movedOn * backing), -HERD_GAIT_ASIDE, HERD_GAIT_ASIDE), stood && !isVehicle && dot(moved, moved) > 1e-8);
  let covered = select(0.0, movedOn * cos(aside) + movedAcross * sin(aside), stood);
  let stride = max(herdGaitStride(herdRigAt(species, 1u).x, moveAmt) * scale, 0.05);
  let gaitTurn = select(phase * 6.2831853, fate.gait.x, fate.gait.w > 0.5) + 6.2831853 * covered / stride;
  let gaitPhase = gaitTurn - floor(gaitTurn / 6.2831853) * 6.2831853;
  let walkPhase = select(gaitPhase, rolled, isVehicle);
  // Each hoof the gait sets down is held where it was set down until the gait lifts it, its leg reaching for it however
  // the body goes on, turns or is drawn aside (as far as the leg reaches; past that it slides); in the air it is carried
  // from where it was lifted to where the gait next sets it down. A beast stood again elsewhere sets its hooves afresh.
  var feet: array<vec4f, 4>;
  if (!isVehicle) {
    let legRig = herdRigAt(species, 1u);
    let walkA = clamp(moveAmt, 0.0, 1.0);
    let duty = herdGaitDuty(walkA);
    let footMax = herdGaitFootMax(legRig.x);
    let onW = vec2f(sin(walkYaw), cos(walkYaw));
    let acrossW = vec2f(cos(walkYaw), -sin(walkYaw));
    let turnedBy = gaitPhase - fate.gait.x;
    let goingOn = (turnedBy - 6.2831853 * round(turnedBy / 6.2831853)) >= 0.0;
    let felledNow = fate.status.x >= 1.5;
    let beats = array<f32, 4>(${ANIMAL_GAIT_BEATS.join(', ')});
    for (var leg = 0u; leg < 4u; leg++) {
      let rest = vec2f(herdJointBound(species, 6u + leg).x, select(legRig.z, legRig.y, leg < 2u));
      let tNow = fract((gaitPhase + beats[leg]) / 6.2831853);
      let tWas = fract((fate.gait.x + beats[leg]) / 6.2831853);
      let held = fate.feet[leg];
      let known = stood && !felledNow && held.z > 0.5;
      let planted = known && held.z < 1.5;
      let paced = herdGaitStep(gaitPhase + beats[leg], walkA, legRig.x, aside);
      var keep: vec4f;
      if (tNow < duty) {
        let at = select(worldXZ + (acrossW * (rest.x + paced.x) + onW * (rest.y + paced.y)) * scale, held.xy, planted && tWas < duty);
        let rel = at - worldXZ;
        feet[leg] = vec4f(clamp(vec2f(dot(rel, acrossW), dot(rel, onW)) / scale - rest, -footMax, footMax), 0.0, 0.0);
        keep = vec4f(at, 1.0, 0.0);
      } else {
        // Lifted going on, it is carried to where the gait sets it down; backing, to where the gait lifted it.
        let setAt = herdGaitStep(0.0, walkA, legRig.x, aside).xy;
        let liftAt = herdGaitStep(duty * 6.2831853, walkA, legRig.x, aside).xy;
        let rel = held.xy - worldXZ;
        var liftedFrom = liftAt;
        var mode = 2.0;
        if (known && !planted) { liftedFrom = held.xy; mode = held.z; }
        else if (planted) { liftedFrom = clamp(vec2f(dot(rel, acrossW), dot(rel, onW)) / scale - rest, -footMax, footMax); mode = select(3.0, 2.0, goingOn); }
        let s = clamp((tNow - duty) / max(1.0 - duty, 1e-3), 0.0, 1.0);
        let ease = 0.5 - 0.5 * cos(3.14159265 * select(1.0 - s, s, mode < 2.5));
        feet[leg] = vec4f(mix(liftedFrom, select(liftAt, setAt, mode < 2.5), ease), paced.z, 0.0);
        keep = vec4f(liftedFrom, mode, 0.0);
      }
      fates[idx].feet[leg] = keep;
    }
    fates[idx].gait = vec4f(gaitPhase, worldXZ, 1.0);
  }
  let tailPhase = t * (1.2 + 0.35 * fract(phase * 7.13)) + phase * 9.1;
  // Where it is drawn: its record in the one continuum, which the cut reads next. A felled beast is wounded and a
  // shattered vehicle's pieces fly apart: each is cut as clusters alone (its far body was never measured in those
  // poses); a stampeding beast or a halted hitch is what the eye is on, and is cut finer.
  var continuumFlags = 0u;
  if (isPanicking || (flags & 8u) != 0u) { continuumFlags = CONTINUUM_IMPORTANT_FLAG; }
  if ((flags & 2u) != 0u) { continuumFlags = CONTINUUM_DAMAGED; }
  if ((flags & 4u) != 0u) { continuumFlags = CONTINUUM_SHATTERED; }
  // An intact hitch thins at the horizon as one, keyed by its route and place in the train.
  let useHitchMid = isHitch && (flags & 14u) == 0u && !isPanicking;
  let thinSeed = select(idx, u32(max(floor(seed.anchor.x * 131.0 + seed.anchor.y * 17.0), 0.0)), useHitchMid);
  let outWorldPos = vec3f(worldXZ.x + shiftXZ.x, wy, worldXZ.y + shiftXZ.y);
  if (idx < WB_HERD_MAX) {
    let bFlags = WB_FLAG_ACTIVE
      | select(WB_FLAG_ANIMAL, WB_FLAG_VEHICLE, isVehicle)
      | select(0u, WB_FLAG_MOUNT, isStreetMount)
      | select(0u, WB_FLAG_STOPPED, moveAmt < 0.06 || fate.status.x >= 1.5);
    let effSpd = select(select(0.9, 2.2, species == 3u || species == 10u || species == 15u) * moveAmt, streetMountSpeed * moveAmt, isStreetMount);
    worldBodies[WB_HERD_BASE + idx] = WorldBody(
      vec4f(outWorldPos, selfR),
      vec4f(walkYaw, selfHL, effSpd, f32(bFlags))
    );
  }
  if (isStreetMount && streetMountWalkerIdx < WB_MOUNT_POSE_MAX && fate.status.x < 1.5) {
    worldBodies[WB_MOUNT_POSE_BASE + streetMountWalkerIdx] = WorldBody(
      vec4f(outWorldPos, walkYaw),
      vec4f(rolled, moveAmt, select(0.0, 1.0, streetMountStopped || moveAmt < 0.05), 1.0)
    );
  } else if (travelling && caravanWalkerIdx < WB_MOUNT_POSE_MAX) {
    if (hasTack && fate.status.x < 1.5) {
      // Mounted road caravan rider (royal envoy / noble / courier) locked 1:1 to their saddled horse.
      worldBodies[WB_MOUNT_POSE_BASE + caravanWalkerIdx] = WorldBody(
        vec4f(outWorldPos, walkYaw),
        vec4f(rolled, moveAmt, select(0.0, 1.0, moveAmt < 0.05), 1.0)
      );
    } else if (isVehicle && (flags & 4u) == 0u) {
      // Ox-cart / wain / coach driver walking beside the oak draft pole & yoke, OR plowman directly behind twin handles!
      let rTotal = routes[routeHeader].w;
      let driverRolled = clamp(anchorRolled + select(2.35, -1.28, isPlow), 0.0, rTotal);
      let drvAt = herdRouteAt(routeHeader, driverRolled);
      let drvOnBridge = drvAt.deckY > 0.25;
      let b0 = select(0.0, 1.0, herdRouteAt(routeHeader, max(0.0, driverRolled - 3.5)).deckY > 0.25);
      let b1 = select(0.0, 1.0, drvOnBridge);
      let b2 = select(0.0, 1.0, herdRouteAt(routeHeader, min(rTotal, driverRolled + 3.5)).deckY > 0.25);
      let bridgeTuck = clamp((b0 + b1 * 2.0 + b2) * 0.25, 0.0, 1.0);
      let drvLat = select(-mix(1.15, 0.72, bridgeTuck), 0.0, isPlow);
      let drvXZ = drvAt.pos + vec2f(drvAt.dir.y, -drvAt.dir.x) * drvLat;
      var drvY = herdSurfaceY(drvXZ, drvAt.deckY);
      if (!drvOnBridge && drvY <= herdGroundY(drvXZ) + 0.01) {
        drvY += continuumGroundLift(drvXZ + shiftXZ);
      }
      let drvYaw = atan2(drvAt.dir.x, drvAt.dir.y);
      let drvWorld = vec3f(drvXZ.x + shiftXZ.x, drvY, drvXZ.y + shiftXZ.y);
      let drvStopped = (flags & 8u) != 0u || moveAmt < 0.05;
      worldBodies[WB_MOUNT_POSE_BASE + caravanWalkerIdx] = WorldBody(
        vec4f(drvWorld, drvYaw),
        vec4f(driverRolled, moveAmt, select(0.0, 1.0, drvStopped), 1.0)
      );
    } else if (!isVehicle && !isHitch && !hasTack && fate.status.x < 1.5) {
      // Drover / herdsman walking cleanly beside the head of a genuine road livestock drove.
      let rTotal = routes[routeHeader].w;
      let droverRolled = clamp(rolled + 1.15, 0.0, rTotal);
      let drvAt = herdRouteAt(routeHeader, droverRolled);
      let drvOnBridge = drvAt.deckY > 0.25;
      let b0 = select(0.0, 1.0, herdRouteAt(routeHeader, max(0.0, droverRolled - 3.5)).deckY > 0.25);
      let b1 = select(0.0, 1.0, drvOnBridge);
      let b2 = select(0.0, 1.0, herdRouteAt(routeHeader, min(rTotal, droverRolled + 3.5)).deckY > 0.25);
      let bridgeTuck = clamp((b0 + b1 * 2.0 + b2) * 0.25, 0.0, 1.0);
      let drvLat = -mix(1.10, 0.68, bridgeTuck);
      let drvXZ = drvAt.pos + vec2f(drvAt.dir.y, -drvAt.dir.x) * drvLat;
      var drvY = herdSurfaceY(drvXZ, drvAt.deckY);
      if (!drvOnBridge && drvY <= herdGroundY(drvXZ) + 0.01) {
        drvY += continuumGroundLift(drvXZ + shiftXZ);
      }
      let drvYaw = atan2(drvAt.dir.x, drvAt.dir.y);
      let drvWorld = vec3f(drvXZ.x + shiftXZ.x, drvY, drvXZ.y + shiftXZ.y);
      worldBodies[WB_MOUNT_POSE_BASE + caravanWalkerIdx] = WorldBody(
        vec4f(drvWorld, drvYaw),
        vec4f(droverRolled, moveAmt, select(0.0, 1.0, moveAmt < 0.05), 1.0)
      );
    }
  }
  herdStand(idx, species, outWorldPos, walkYaw, slopePitch, 0.0, scale, continuumFlags, thinSeed, flags,
    vec4f(walkPhase, moveAmt, select(grazeAmt, tongueYaw, isVehicle), select(tailPhase, tonguePitch, isVehicle)), feet,
    vec3f(hitAge, hitDirAngle - walkYaw, coatSeed));
}
`;

// The herds' material in the one continuum's pipeline family (js/wgsl/continuum-cut.js): how a beast's coat and a
// vehicle's timber and cloth are worn and lit. Group 0: the frame, the sky's light and the land's shadow map; group 1
// the clouds' volume (their shadow); group 2 the scene's data.
const herdContinuumPreludeWGSL = () => FRAME_WGSL + ATMO_CORE_WGSL + VESSEL_LIGHTING + RAIN_SURFACE_WGSL + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var envCube: texture_cube<f32>;
@group(0) @binding(11) var livestockAlbedo: texture_2d_array<f32>;
@group(0) @binding(12) var livestockSampler: sampler;
@group(0) @binding(13) var livestockDetail: texture_2d_array<f32>;
` + SHADOW_FRAME + SKY_RENDER_FUNCS + CLOUD_SHADOW_BINDINGS + /* wgsl */ `
@group(0) @binding(19) var<uniform> landSH: ShadowFrame;
@group(0) @binding(20) var landSolidShadow: texture_depth_2d;
@group(0) @binding(21) var landShadowCompare: sampler_comparison;
` + LAND_CLOTH_SHADOW;

const HERD_CONTINUUM_MATERIAL_WGSL = () => /* wgsl */ `

fn herdShadowVis(world: vec3f, normal: vec3f) -> vec3f {
  if (landSH.origin.w < 0.5) { return vec3f(1.0); }
  let p = landSH.lightView * vec4f(world - landSH.origin.xyz + normal * 0.03 + landSH.sun.xyz * 0.025, 1.0);
  let uv = p.xy * vec2f(0.5, -0.5) + 0.5;
  let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let fade = smoothstep(0.0, 0.06, edge) * step(0.0, p.z) * step(p.z, 1.0);
  let refZ = min(p.z - 0.08 / max(landSH.sun.w, 1.0), 0.99999);
  let at = clamp(uv, vec2f(0.0), vec2f(1.0));
  let s = textureSampleCompareLevel(landSolidShadow, landShadowCompare, at, refZ);
  return mix(vec3f(1.0), s * landClothShadow(at, refZ), fade);
}

fn herdCloudShadow(world: vec3f) -> f32 {
  return solarShadowVisibility(vec3f(cloudShadowAt(world * 0.001, F.sunDir.xyz))).x;
}

fn livestockCoatAlbedo(species: u32, coatCode: f32, texColor: vec3f, seed: f32, localXZ: vec2f) -> vec3f {
  let h1 = fract(seed * 13.713);
  let h2 = fract(seed * 47.219);
  if (coatCode >= 16.0) {
    let rgb15 = u32(round(coatCode - 16.0));
    let baseTex = vec3f(f32((rgb15 >> 10u) & 31u), f32((rgb15 >> 5u) & 31u), f32(rgb15 & 31u)) / 31.0;
    var col = select(baseTex * baseTex, max(texColor, vec3f(0.0)), texColor.x >= 0.0);
    let lum = dot(col, vec3f(0.2126, 0.7152, 0.0722));
    if (species == 0u) {
      let woolMask = smoothstep(0.14, 0.28, lum);
      let fleeceTint = mix(vec3f(0.90, 0.88, 0.82), vec3f(1.12, 1.09, 1.03), h1);
      col = mix(col, col * fleeceTint, woolMask * 0.75);
      if (h2 < 0.12) {
        col = mix(col, col * vec3f(0.14, 0.12, 0.11), woolMask * 0.90);
      } else if (h2 < 0.26) {
        col = mix(col, col * vec3f(0.55, 0.52, 0.48), woolMask * 0.80);
      }
      return col;
    }
    if (species == 1u) {
      let maxC = max(col.r, max(col.g, col.b));
      let minC = min(col.r, min(col.g, col.b));
      let sat = (maxC - minC) / max(maxC, 0.001);
      // Preserve pale horns, muzzle rim, dark eyes/nostrils/inner ears, and dark hooves untouched.
      let headRegion = smoothstep(0.40, 0.62, localXZ.x);
      let hornKeep = smoothstep(1.04, 1.20, localXZ.y) * smoothstep(0.30, 0.55, localXZ.x) * smoothstep(0.09, 0.22, lum);
      let paleHeadKeep = headRegion * (1.0 - smoothstep(0.20, 0.40, sat)) * smoothstep(0.12, 0.26, lum);
      let hoofKeep = 1.0 - smoothstep(0.08, 0.18, localXZ.y);
      let hideMask = smoothstep(0.035, 0.105, lum) * (1.0 - max(max(hornKeep, paleHeadKeep), hoofKeep));
      // Compress residual baked flank specular streaks smoothly without dulling cowhide hair micro-contrast.
      let hiCompC = 1.0 / (1.0 + max(lum - 0.19, 0.0) * 1.65);
      col = mix(col, col * hiCompC, hideMask);
      if (h1 < 0.22) {
        col = mix(col, vec3f(lum * 0.34, lum * 0.30, lum * 0.27), hideMask * 0.85);
      } else if (h1 < 0.52) {
        col = mix(col, col * vec3f(0.96, 0.85, 0.76), hideMask * 0.65);
      } else if (h1 < 0.78) {
        col = mix(col, col * vec3f(1.10, 1.16, 1.08), hideMask * 0.68);
      }
      if (h2 < 0.22) {
        // Soft organic belted/spotted piebald markings strictly on torso/flank (localXZ.x = rest.z < 0.55, below poll).
        let torsoMask = (1.0 - smoothstep(0.32, 0.55, localXZ.x))
          * smoothstep(0.24, 0.46, localXZ.y)
          * (1.0 - smoothstep(1.12, 1.28, localXZ.y));
        let patchN = gnoise(localXZ * 2.1 + vec2f(seed * 19.0, seed * 7.0))
          + 0.35 * gnoise(localXZ * 5.2 + vec2f(seed * 3.0, seed * 11.0));
        let coatPatch = smoothstep(0.04, 0.36, patchN);
        let furShade = 0.54 + 0.66 * sqrt(clamp(lum, 0.01, 1.0));
        col = mix(col, vec3f(0.52, 0.48, 0.42) * furShade, hideMask * torsoMask * coatPatch * 0.78);
      }
      return col;
    }
    if (species == 2u) {
      let bristleMask = smoothstep(0.015, 0.055, lum);
      if (h1 < 0.32) {
        col = mix(col, col * vec3f(1.38, 1.02, 0.82), bristleMask * 0.75);
      } else {
        col *= mix(0.84, 1.14, h1);
      }
      return col;
    }
    if (species == 10u) {
      // Woodland red/fallow deer (temperate) or warm tawny spotted chital/brocket deer (tropical, seed >= 1.5).
      let antlerKeep = smoothstep(1.18, 1.38, localXZ.y) * smoothstep(0.10, 0.24, lum);
      let peltMask = smoothstep(0.025, 0.085, lum) * (1.0 - antlerKeep);
      if (seed >= 1.5) {
        let chitalTint = mix(vec3f(1.16, 0.90, 0.62), vec3f(1.26, 0.96, 0.68), h1);
        var cCol = mix(col, col * chitalTint, peltMask * 0.72);
        let flankMask = smoothstep(0.50, 0.78, localXZ.y) * (1.0 - smoothstep(0.32, 0.55, localXZ.x));
        let spotN = gnoise(localXZ * 14.0 + vec2f(h1 * 9.0, h2 * 7.0));
        let spot = smoothstep(0.46, 0.62, spotN) * flankMask * peltMask;
        return mix(cCol, vec3f(0.86, 0.80, 0.68), spot * 0.55);
      }
      let deerTint = mix(vec3f(0.84, 0.80, 0.78), vec3f(1.14, 1.04, 0.92), h1);
      return mix(col, col * deerTint, peltMask * 0.65);
    }
    if (species == 11u) {
      // Wild rabbit: preserve bright white cottontail scut & dark eyes while varying agouti buff, grey-brown, and russet warren pelts.
      let scutKeep = smoothstep(0.28, 0.45, lum);
      let furMask = smoothstep(0.02, 0.075, lum) * (1.0 - scutKeep);
      let rabTint = mix(vec3f(0.82, 0.83, 0.86), vec3f(1.14, 1.03, 0.90), h1);
      return mix(col, col * rabTint, furMask * 0.68);
    }
    if (species == 12u) {
      // Rock dove / dovecote pigeon (temperate) or tropical forest/coastal dove (emerald-bronze & cinnamon-coral hues, seed >= 1.5).
      let plumMask = smoothstep(0.02, 0.08, lum);
      if (seed >= 1.5) {
        let tropDove = select(
          mix(vec3f(0.42, 0.96, 0.52), vec3f(1.22, 0.76, 0.54), h1),
          vec3f(1.28, 0.52, 0.36),
          h2 < 0.28
        );
        return mix(col, col * tropDove, plumMask * 0.72);
      }
      if (h2 < 0.14) {
        return mix(col, mix(vec3f(0.56, 0.55, 0.52), col * 1.45, 0.35), plumMask * 0.72);
      } else if (h2 < 0.34) {
        return mix(col, col * vec3f(1.12, 0.94, 0.86), plumMask * 0.62);
      }
      return mix(col, col * mix(0.84, 1.12, h1), plumMask * 0.55);
    }
    if (species == 13u) {
      // Harbor seagull (temperate) or tropical white tropicbird / dark-mantled frigatebird seabird (seed >= 1.5).
      if (seed >= 1.5 && h2 < 0.38) {
        let darkMask = smoothstep(0.06, 0.20, lum);
        return mix(col, col * vec3f(0.32, 0.34, 0.38), darkMask * 0.62);
      }
      return col * mix(0.93, 1.06, h1);
    }
    if (species == 14u) {
      // Sculpted PBR 1550s Iberian wooden ox-plow: weathered oak beam/handles & dark forged-iron plowshare.
      return col * mix(0.88, 1.06, h1);
    }
    if (species == 15u) {
      // Arabian dromedary camel: natural sandy-cream, warm desert-ochre, and cinnamon-tan wooly coat variation.
      let furMaskC = smoothstep(0.025, 0.085, lum);
      let camelTint = mix(vec3f(0.84, 0.80, 0.74), vec3f(1.16, 1.00, 0.82), h1);
      return mix(col, col * camelTint, furMaskC * 0.58);
    }
    if (species == 16u) {
      // Scarlet Macaw parrot: preserve vivid scarlet-gold-cobalt plumage with subtle individual vibrancy.
      return col * mix(0.92, 1.08, h1);
    }
    if (species == 17u) {
      // Coastal Brown Pelican: preserve pale cream crown, smoky-brown wings & slate pouch with natural tonal variance.
      return col * mix(0.90, 1.08, h1);
    }
    // Horse (species == 3u): preserve dark eyes/nostrils/hooves/mane while varying bay, chestnut, seal-brown, and Lusitano dapple-grey coats.
    let hoofKeepH = 1.0 - smoothstep(0.09, 0.19, localXZ.y);
    let coatMask = smoothstep(0.025, 0.085, lum) * (1.0 - hoofKeepH);
    // Smoothly tame residual baked highlight streaks on the shoulder/rump pelt so live PBR lighting defines all muscle form.
    let hiCompH = 1.0 / (1.0 + max(lum - 0.14, 0.0) * 1.90);
    col = mix(col, col * hiCompH, coatMask);
    if (h1 < 0.16) {
      let maxC = max(col.r, max(col.g, col.b));
      let minC = min(col.r, min(col.g, col.b));
      let chroma = maxC - minC;
      let coatTone = sqrt(clamp(lum, 0.002, 1.0));
      let bodyDapple = smoothstep(0.28, 0.65, localXZ.y) * (1.0 - smoothstep(0.62, 0.92, localXZ.x));
      let dapple = 1.0 + (0.12 * gnoise(localXZ * 7.5 + vec2f(seed * 13.0, seed * 5.0))) * bodyDapple;
      // Smooth continuous blend: warm bay coat -> dappled Lusitano silver-grey; dark mane/tail -> cool charcoal-grey; eyes/nostrils/hooves stay dark.
      let warmHide = smoothstep(0.032, 0.11, chroma) * smoothstep(0.036, 0.11, lum) * (1.0 - hoofKeepH);
      let greyCoat = vec3f(0.42, 0.41, 0.385) * dapple * clamp(0.40 + 0.92 * coatTone, 0.30, 1.06);
      let charcoalMane = vec3f(0.068, 0.068, 0.070) * clamp(0.45 + 1.25 * coatTone, 0.28, 0.95);
      let maneMask = smoothstep(0.008, 0.042, lum) * (1.0 - warmHide) * (1.0 - hoofKeepH) * smoothstep(0.16, 0.32, localXZ.y);
      col = mix(col, charcoalMane, maneMask * 0.78);
      col = mix(col, greyCoat, warmHide * 0.88);
    } else if (h1 < 0.48) {
      col = mix(col, col * vec3f(1.22, 1.00, 0.74), coatMask * 0.76);
    } else if (h1 < 0.74) {
      col = mix(col, col * vec3f(0.42, 0.39, 0.36), coatMask * 0.84);
    } else {
      col = mix(col, col * vec3f(0.96, 0.90, 0.84), coatMask * 0.48);
    }
    return col;
  }
  let zone = u32(round(coatCode));
  if (species == 0u) {
    var fleece = mix(vec3f(0.58, 0.53, 0.43), vec3f(0.70, 0.65, 0.54), h1);
    if (h2 < 0.12) { fleece = vec3f(0.055, 0.048, 0.044); }
    else if (h2 < 0.26) { fleece = vec3f(0.32, 0.30, 0.27); }
    if (zone == 1u) {
      return select(vec3f(0.26, 0.20, 0.16), vec3f(0.06, 0.05, 0.045), h2 < 0.58);
    }
    let crimp = gnoise(localXZ * 18.0 + vec2f(seed * 31.0, 0.0)) * 0.08;
    return fleece * (1.0 + crimp);
  }
  if (species == 1u) {
    var hide = vec3f(0.24, 0.105, 0.052);
    if (h1 < 0.24) { hide = vec3f(0.048, 0.042, 0.040); }
    else if (h1 < 0.52) { hide = vec3f(0.31, 0.15, 0.068); }
    else if (h1 < 0.74) { hide = vec3f(0.42, 0.27, 0.14); }
    if (h2 < 0.28) {
      let piebald = gnoise(localXZ * 2.4 + vec2f(seed * 19.0, seed * 7.0));
      if (piebald > 0.08 || zone == 2u) { hide = vec3f(0.62, 0.58, 0.50); }
    } else if (zone == 2u) {
      hide *= 1.18;
    }
    if (zone == 1u) {
      return select(vec3f(0.055, 0.048, 0.045), vec3f(0.48, 0.43, 0.34), localXZ.y > 0.78);
    }
    if (zone == 3u) { return hide * 0.45; }
    return hide;
  }
  if (species == 2u) {
    var bristle = select(vec3f(0.065, 0.058, 0.056), vec3f(0.19, 0.10, 0.075), h1 < 0.34);
    if (h2 < 0.18) { bristle = vec3f(0.36, 0.24, 0.20); }
    if (zone == 1u) { return mix(bristle * 0.7, vec3f(0.22, 0.14, 0.13), 0.45); }
    if (zone == 2u) { return bristle * 1.15 + vec3f(0.025, 0.018, 0.014); }
    return bristle;
  }
  if (species == 4u) {
    // Covered freight wain (carreta): seasoned oak/chestnut, forged iron, and cargo-dyed linen/canvas tilt.
    let grain = 0.88 + 0.12 * gnoise(localXZ * vec2f(1.4, 22.0) + vec2f(seed * 9.0, 0.0));
    if (zone == 1u) { return vec3f(0.048, 0.045, 0.044); }
    if (zone == 2u) {
      let cargo = u32(floor(fract(seed) * 8.0));
      var cloth = vec3f(0.66, 0.61, 0.50);
      if (cargo == 1u) { cloth = vec3f(0.46, 0.19, 0.16); }
      else if (cargo == 2u) { cloth = vec3f(0.74, 0.70, 0.62); }
      else if (cargo == 3u) { cloth = vec3f(0.42, 0.39, 0.35); }
      else if (cargo == 4u) { cloth = vec3f(0.76, 0.74, 0.70); }
      else if (cargo == 5u) { cloth = vec3f(0.30, 0.35, 0.48); }
      else if (cargo == 6u) { cloth = vec3f(0.52, 0.43, 0.30); }
      else if (cargo == 7u) { cloth = vec3f(0.64, 0.58, 0.36); }
      let weave = 0.94 + 0.06 * gnoise(localXZ * 9.0 + vec2f(seed * 17.0));
      return cloth * weave;
    }
    return mix(vec3f(0.23, 0.16, 0.10), vec3f(0.34, 0.26, 0.17), h1) * grain;
  }
  if (species == 5u) {
    // Renaissance passenger/merchant coach (coche): oiled walnut/cherry panelling, crimson/burgundy/indigo velvet & leather roof, gilt trim.
    let polish = 0.90 + 0.10 * gnoise(localXZ * vec2f(2.0, 18.0) + vec2f(seed * 11.0, 0.0));
    if (zone == 1u) { return vec3f(0.040, 0.036, 0.035); }
    if (zone == 3u) { return vec3f(0.64, 0.48, 0.16); }
    if (zone == 2u) {
      var livery = vec3f(0.44, 0.09, 0.08); // Venetian crimson
      if (h2 < 0.28) { livery = vec3f(0.11, 0.15, 0.32); }       // Ultramarine / merchant navy
      else if (h2 < 0.52) { livery = vec3f(0.28, 0.12, 0.07); }  // Cordovan oiled leather
      else if (h2 < 0.74) { livery = vec3f(0.12, 0.24, 0.14); }  // Forest velvet green
      return livery * (0.94 + 0.06 * gnoise(localXZ * 8.0 + vec2f(seed * 23.0)));
    }
    return mix(vec3f(0.18, 0.095, 0.052), vec3f(0.28, 0.16, 0.085), h1) * polish;
  }
  if (species == 6u) {
    // 2-wheel Iberian cargo ox-cart (carro de bois): golden oak frame & coopered wine casks, iron hoops, hemp grain sacks.
    let grain = 0.88 + 0.12 * gnoise(localXZ * vec2f(1.6, 20.0) + vec2f(seed * 7.0, 0.0));
    if (zone == 1u) { return vec3f(0.052, 0.048, 0.046); }
    if (zone == 3u) { return vec3f(0.52, 0.43, 0.27); }
    if (zone == 2u) {
      let sack = mix(vec3f(0.58, 0.51, 0.38), vec3f(0.68, 0.62, 0.48), h2);
      return sack * (0.92 + 0.08 * gnoise(localXZ * 12.0 + vec2f(seed * 19.0)));
    }
    return mix(vec3f(0.25, 0.17, 0.10), vec3f(0.38, 0.27, 0.16), h1) * grain;
  }
  // Horse (3): rich bay, chestnut, dark seal-brown, warm Lusitano dapple-grey, plus sculpted Tripo HD 1550s sela à gineta tack (zones 4..6).
  if (zone >= 4u && zone <= 6u) {
    if (texColor.x >= 0.0) {
      // Strictly per-pixel material classification on the Tripo HD saddle atlas (zero vertex-zone triangle seams!):
      // linear madder crimson wool has R >> G and B >= G*0.72 (cool burgundy), whereas warm Cordovan leather has G > B.
      let isCrimsonWool = texColor.r > 0.016 && texColor.r > texColor.g * 3.0 && texColor.b >= texColor.g * 0.72;
      if (isCrimsonWool) {
        if (h2 < 0.34) { return texColor; } // Keep authentic Venetian madder crimson quilting verbatim
        let lumaW = dot(texColor, vec3f(0.2126, 0.7152, 0.0722));
        let shadeW = clamp(lumaW / 0.036, 0.32, 1.55);
        var dye = vec3f(0.022, 0.038, 0.115);                            // Deep woad indigo
        if (h2 >= 0.58 && h2 < 0.80) { dye = vec3f(0.024, 0.074, 0.034); } // Dark Lincoln forest green
        else if (h2 >= 0.80) { dye = vec3f(0.17, 0.105, 0.026); }          // Rich weld gold-ochre
        return dye * shadeW;
      }
      return texColor * mix(0.84, 1.04, fract(seed * 23.7));
    }
    if (zone == 4u) {
      let grain = 0.88 + 0.12 * gnoise(localXZ * 26.0 + vec2f(seed * 29.0));
      return mix(vec3f(0.055, 0.022, 0.010), vec3f(0.095, 0.038, 0.016), fract(seed * 23.7)) * grain;
    }
    if (zone == 5u) {
      let scale = 0.90 + 0.10 * gnoise(localXZ * 38.0 + vec2f(seed * 13.0));
      return vec3f(0.24, 0.25, 0.27) * scale;
    }
    var cloth = vec3f(0.22, 0.028, 0.026);
    if (h2 < 0.26) { cloth = vec3f(0.035, 0.058, 0.145); }
    else if (h2 < 0.50) { cloth = vec3f(0.036, 0.092, 0.046); }
    else if (h2 < 0.72) { cloth = vec3f(0.24, 0.15, 0.040); }
    let weave = 0.90 + 0.10 * gnoise(localXZ * 28.0 + vec2f(seed * 17.0));
    return cloth * weave;
  }
  var coat = vec3f(0.22, 0.095, 0.048);
  var mane = vec3f(0.035, 0.032, 0.030);
  if (h1 < 0.14) {
    let dapple = 0.84 + 0.16 * gnoise(localXZ * 8.5 + vec2f(seed * 13.0));
    coat = vec3f(0.46, 0.43, 0.38) * dapple;
    mane = vec3f(0.24, 0.22, 0.20);
  } else if (h1 < 0.52) {
    coat = vec3f(0.30, 0.13, 0.058);
    mane = vec3f(0.22, 0.10, 0.045);
  } else if (h1 < 0.76) {
    coat = vec3f(0.075, 0.052, 0.040);
  }
  if (zone == 3u) { return mane; }
  if (zone == 1u) { return mane * 0.9; }
  return coat;
}

fn herdMappedOpenGLNormal(geometric: vec3f, detail: vec3f, dx: vec3f, dy: vec3f, ux: vec2f, uy: vec2f) -> vec3f {
  let det = ux.x * uy.y - ux.y * uy.x;
  let dir = select(-1.0, 1.0, det >= 0.0);
  let tangent = dx * uy.y - dy * ux.y;
  let bitangent = dy * ux.x - dx * uy.x;
  var n = geometric;
  if (abs(det) > 1e-12 && dot(tangent, tangent) > 1e-16 && dot(bitangent, bitangent) > 1e-16 && dot(detail, detail) > 1e-16) {
    let tRaw = tangent - geometric * dot(tangent, geometric);
    let bRaw = bitangent - geometric * dot(bitangent, geometric);
    if (dot(tRaw, tRaw) > 1e-16 && dot(bRaw, bRaw) > 1e-16) {
      let t = normalize(tRaw) * dir;
      let b = normalize(bRaw) * dir;
      let s = normalize(vec3f(detail.xy, max(detail.z, 0.28)));
      n = normalize(t * s.x - b * s.y + geometric * s.z);
    }
  }
  return n;
}

// Maps detail-map alpha (rawR) into physically accurate mammalian fur, wool, bristle, and feather microfacet
// roughness while preserving genuinely glossy anatomical details (eyes, wet nostrils, beaks, satin keratin hooves/horns).
// Returns vec2f(dryRough, detailWet) where detailWet is 1 on wet/glossy anatomical features and 0 on matte hair/wool/feathers.
fn herdOrganicRoughness(species: u32, rawR: f32, lum: f32, localXZ: vec2f) -> vec2f {
  var coatLo = 0.82;
  var coatHi = 0.94;
  if (species == 0u) { coatLo = 0.91; coatHi = 0.98; }        // Merino curly wool & dark facial hair
  else if (species == 1u) { coatLo = 0.82; coatHi = 0.94; }   // Short coarse cattle hide
  else if (species == 2u) { coatLo = 0.84; coatHi = 0.95; }   // Coarse Porco Preto bristles & dusty hide
  else if (species == 3u) { coatLo = 0.76; coatHi = 0.90; }   // Brushed short Lusitano horsehair coat
  else if (species == 10u) { coatLo = 0.82; coatHi = 0.94; }  // Woodland red deer fur & matte antlers
  else if (species == 11u) { coatLo = 0.89; coatHi = 0.97; }  // Dense fluffy wild rabbit fur
  else if (species == 15u) { coatLo = 0.85; coatHi = 0.96; }  // Dense desert wooly dromedary camel coat
  else if (species == 12u || species == 13u || species == 16u || species == 17u) { coatLo = 0.80; coatHi = 0.94; }  // Overlapping dry bird plumage

  let detailWet = 1.0 - smoothstep(0.20, 0.40, rawR);
  let coatNorm = clamp((rawR - 0.38) / 0.52, 0.0, 1.0);
  var coatRough = mix(coatLo, coatHi, coatNorm);
  if (species == 3u) {
    // Coarse dry horse mane & tail stay distinctly rougher than brushed body coat; hard hooves keep satin keratin luster.
    let hoofZone = 1.0 - smoothstep(0.08, 0.16, localXZ.y);
    let maneZone = (1.0 - smoothstep(0.025, 0.065, lum)) * (1.0 - hoofZone) * smoothstep(0.22, 0.40, localXZ.y);
    coatRough = clamp(coatRough + maneZone * 0.08, coatLo, 0.95);
    coatRough = mix(coatRough, 0.52, hoofZone * 0.80);
  } else if (species == 1u) {
    let hoofOrHorn = max(1.0 - smoothstep(0.08, 0.16, localXZ.y), smoothstep(1.06, 1.24, localXZ.y) * smoothstep(0.32, 0.56, localXZ.x));
    coatRough = mix(coatRough, 0.56, hoofOrHorn * 0.72);
  }
  let mapped = mix(coatRough, clamp(rawR * 1.05, 0.22, 0.46), detailWet);
  return vec2f(mapped, detailWet);
}

fn shadeHerdSurface(world: vec3f, n: vec3f, dryAlbedo: vec3f, ao: f32, species: u32, zone: u32, roughOverride: f32, localXZ: vec2f) -> vec3f {
  // Physically based GGX + microfiber coat/wool/feather optics sharing Waterworld's canonical VESSEL_LIGHTING core.
  let isVeh = (species >= 4u && species <= 6u) || species == 14u;
  let isBird = species == 12u || species == 13u || species == 16u || species == 17u;
  let hasPbrRough = roughOverride >= 0.0;
  let isTack = species == 3u && zone >= 4u && zone <= 6u;
  // On textured Tripo HD saddle clusters (hasPbrRough && isTack), classify metal vs leather vs wool strictly
  // per-pixel from the non-overlapping roughness bands in livestock-tack-detail.webp (zero vertex-zone triangle seams!).
  let isTackIron = isTack && select(zone == 5u, roughOverride < 0.48, hasPbrRough);
  let isTackWool = isTack && select(zone == 6u, roughOverride > 0.86, hasPbrRough);
  let isLeather = isTack && !isTackIron && !isTackWool;
  let isIron = isTackIron || (isVeh && zone == 1u);
  let isTackCloth = isTackWool;
  let isGilt = species == 5u && zone == 3u;
  let isMetal = isIron || isGilt;

  let lumDry = dot(dryAlbedo, vec3f(0.2126, 0.7152, 0.0722));
  var dryRough = 0.84;
  var detailWet = 0.0;
  if (hasPbrRough && !isVeh && !isTack) {
    let org = herdOrganicRoughness(species, roughOverride, lumDry, localXZ);
    dryRough = org.x;
    detailWet = org.y;
  } else if (hasPbrRough && isTack) {
    // Calibrated Tripo HD saddle PBR roughness: matte diamond-quilted wool (0.90..0.97), oiled Cordovan leather (0.52..0.68),
    // and forged wrought-iron stirrups / aged brass upholstery studs (0.34..0.48).
    dryRough = clamp(roughOverride, 0.28, 0.98);
  } else if (hasPbrRough && species == 14u) {
    // Sculpted PBR wooden ox-plow: satin iron plowshare (0.44) & matte weathered oak timber (0.82..0.92).
    dryRough = clamp(roughOverride, 0.34, 0.96);
  } else if (isIron) {
    dryRough = 0.42;
  } else if (isGilt) {
    dryRough = 0.34;
  } else if (isLeather) {
    dryRough = 0.54 + 0.06 * gnoise(localXZ * 30.0);
  } else if (isTackCloth || (isVeh && zone == 2u)) {
    dryRough = 0.92;
  } else if (isVeh) {
    dryRough = select(0.76, 0.54, species == 5u);
  } else if (species == 0u || species == 11u) {
    dryRough = 0.94;
  } else if (species == 3u) {
    dryRough = 0.80;
  } else {
    dryRough = 0.86;
  }

  // What the rain leaves: a coat or a fleece drinks it and darkens, a cart's timber less, iron not at all; what is
  // soaked through takes a film that mirrors the sky (js/wgsl/rain-surface.js).
  let soaks = select(select(select(0.65, 0.22, isBird), 0.45, isVeh), 0.0, isMetal);
  // Snow on a back only while it falls fresh: a beast shakes it off, birds carry none in flight, a cart's bed holds it.
  let rained = rainWetStanding(dryAlbedo, dryRough, n, world, rainPixelFoot(world), soaks, 1.0, 0.0, 0.0, 1e4, select(select(0.15, 0.0, isBird), 0.6, isVeh));
  let albedo = rained.albedo;
  let rough = clamp(rained.roughness, 0.16, 0.99);
  let shadow = herdShadowVis(world, n) * herdCloudShadow(world);
  let sunVis = solarShadowVisibility(shadow);
  let sun = F.sunDir.xyz;
  let sunLit = sunIlluminance() * sunVis * step(0.0, sun.y);
  let nDotL = max(dot(n, sun), 0.0);

  // Soft subsurface / multi-scatter diffuse wrap on dense wool, fur, and feathers (zero on hard wood/leather/iron).
  let wrapGain = select(select(select(0.08, 0.15, species == 0u || species == 11u), 0.11, isBird), 0.0, isVeh || isTack);
  let wrap = max(0.0, dot(n, sun) * 0.55 + 0.45) * wrapGain;

  // Hemisphere ambient matching Waterworld's crew/vessel lighting (mip-8 zenith sky + warm earth ground bounce).
  let sky = textureSampleLevel(envCube, sampC, vec3f(0.0, 1.0, 0.0), ${ENV_MIPS - 1}.0).rgb;
  let ground = sky * vec3f(0.30, 0.26, 0.19);
  let skyVis = 0.5 + 0.5 * n.y;
  let ambient = (sky * skyVis * 0.80 + ground * (1.0 - skyVis) * 0.55) * (0.32 + 0.68 * ao);

  let v = normalize(F.camPos.xyz - world);
  let metallic = select(0.0, select(0.82, 0.88, isGilt), isMetal);
  let baseF0 = select(mix(vec3f(0.024), vec3f(0.038), detailWet), vec3f(0.036), isVeh || isTack);
  let metalCol = select(max(albedo * 1.40, vec3f(0.24, 0.24, 0.25)), vec3f(0.82, 0.64, 0.24), isGilt);
  let f0 = mix(baseF0, metalCol, metallic);
  let diffAlbedo = albedo * (1.0 - metallic);

  // Energy-conserving GGX direct specular (vesselSpecular) with fibrous-coat hair tint & micro-shadowing.
  let rawSpec = vesselSpecular(n, v, sun, rough, f0) * sunLit * nDotL;
  let coatSpecGain = select(select(select(0.45, 0.18, species == 0u || species == 11u), 0.62, species == 3u), 1.0, isVeh || isTack);
  let effSpecGain = mix(coatSpecGain, 1.0, max(detailWet, rained.wet));
  let coatSpecTint = mix(vec3f(1.0), normalize(albedo + vec3f(0.08)) * 0.78 + vec3f(0.22), select(0.35 * (1.0 - max(detailWet, rained.wet)), 0.0, isVeh || isTack));
  let directSpec = rawSpec * effSpecGain * coatSpecTint;

  // Tactile microfiber grazing velvet/fur/wool sheen (Marschner/Charlie-style warm coat rim, strictly energy-bounded).
  let grazing = 1.0 - clamp(dot(n, v), 0.0, 1.0);
  let g4 = grazing * grazing * grazing * grazing;
  let sheenGain = select(
    select(select(0.032, 0.052, species == 0u || species == 11u), 0.042, species == 3u || species == 10u),
    select(0.0, 0.038, isTackCloth || (isVeh && zone == 2u)),
    isVeh || isTack
  );
  let sheenTint = mix(albedo * 1.15 + vec3f(0.030, 0.026, 0.020), vec3f(0.24, 0.22, 0.19), 0.22);
  let furSheen = sheenTint * g4 * sheenGain * (1.0 - detailWet) * (1.0 - rained.wet * 0.80) * (sunLit * max(dot(n, sun) * 0.5 + 0.5, 0.0) / PI + ambient * 0.55);

  var col = diffAlbedo * (sunLit * (nDotL + wrap) / PI + ambient) + directSpec + furSheen;

  if (isBird) {
    // Subtle sunlit feather translucency/rim when wings catch low sun against the sky.
    let backLit = pow(max(dot(-v, sun), 0.0), 4.0) * (1.0 - abs(dot(n, v))) * 0.22;
    col += albedo * sunLit * backLit;
  }

  // Roughness-attenuated environment reflection (vesselEnvironment) damped on fibrous fur/wool/feathers where
  // micro-hairs self-shadow grazing sky reflections; full strength on wrought iron, gilt, oiled leather & wet eyes.
  let envMip = clamp(rough * ${ENV_MIPS - 1}.0, 1.0, ${ENV_MIPS - 1}.0);
  let envSpec = textureSampleLevel(envCube, sampC, reflect(-v, n), envMip).rgb * vesselEnvironment(n, v, rough, f0);
  let organicEnvDamp = select(select(0.12, 0.04, species == 0u || species == 11u), 0.18, species == 3u);
  let envGain = mix(select(organicEnvDamp, 1.0, isVeh || isLeather || isMetal), 0.82, detailWet) * F.windP[1].w;
  col += envSpec * envGain * (0.35 + 0.65 * ao);

  if (rained.wet > 0.001) {
    col += textureSampleLevel(envCube, sampC, reflect(-v, n), 3.5).rgb * rainFilmMirror(n, v, rained.wet) * 0.65 * (0.38 + 0.62 * ao);
  }
  col += lunarSurface(n, v, diffAlbedo, rough, f0, lunarShadowVisibility(shadow));
  return surfaceAir(col, world);
}

fn herdTexColor(coat: f32) -> vec3f {
  if (coat < 16.0) { return vec3f(-1.0); }
  let rgb15 = u32(round(coat - 16.0));
  let base = vec3f(f32((rgb15 >> 10u) & 31u), f32((rgb15 >> 5u) & 31u), f32(rgb15 & 31u)) / 31.0;
  return base * base;
}

// A corner of whatever the cut chose for a beast: its coat (a cluster point's own, a far triangle's the nearest the
// bake found; zone + shade, or 16 + RGB555), its height at rest; a splat's colour (its type's mean, or -1 for a coat
// by zones) and its corner, about a dome over its outline whose corners lean out and whose middle faces the eye.
fn herdContinuumVarying(s: ContinuumSurface, v: ptr<function, ContinuumVarying>) {
  let species = min(${HERD_MAX_SPECIES}u, s.model);
  let seed = bitcast<f32>(s.record.spare.x);
  (*v).flags = s.record.spare.y;
  (*v).uv = vec2f(0.5);
  if (s.what == CONTINUUM_SPLAT_ENTRY) {
    let toward = s.normal;
    let lift = continuumQuat(s.record.turn, vec3f(0.0, 1.0, 0.0));
    let up = normalize(lift - toward * dot(lift, toward) + vec3f(0.0, 1e-4, 0.0));
    let right = normalize(cross(up, toward));
    let corner = s.corner * 0.5;
    (*v).normal = normalize(right * (corner.x * 0.55) + up * (corner.y * 0.65) + toward * 0.2828);
    let colour = vec3f(continuumTypeF(s.model, ${ANIMAL_CONTINUUM_MATERIAL.colour}u), continuumTypeF(s.model, ${ANIMAL_CONTINUUM_MATERIAL.colour + 1}u), continuumTypeF(s.model, ${ANIMAL_CONTINUUM_MATERIAL.colour + 2}u));
    (*v).coatInfo = vec4f(select(0.0, 16.0, colour.x >= 0.0), 0.5, seed, f32(species));
    (*v).texColor = colour;
    (*v).localXZ = corner;
    return;
  }
  let coatA = bitcast<f32>(s.word);
  let rest = continuumPointAt(s.model, s.vertex).position;
  var coat = floor(coatA + 0.001);
  var ao = clamp(coatA - coat, 0.08, 0.98);
  if (coatA >= 16.0) {
    coat = coatA;
    ao = clamp(0.42 + 0.33 * clamp(rest.y / max(continuumTypeF(s.model, ${ANIMAL_CONTINUUM_MATERIAL.height}u), 0.4), 0.0, 1.0) + 0.23 * (0.5 + 0.5 * s.normal.y), 0.12, 0.96);
  }
  let isTexturedAnimal = species < 4u || species >= 10u;
  if (isTexturedAnimal && (s.what == CONTINUUM_CLUSTER_ENTRY)) {
    (*v).uv = continuumUV(s.vertex);
  }
  // Far, the sky its optical moments say reaches what is seen of the beast, morphed with its points.
  if (s.what == CONTINUUM_FAR_ENTRY) { ao = clamp(s.optics.x, 0.08, 0.98); }
  (*v).coatInfo = vec4f(coat, ao, seed, f32(species));
  (*v).texColor = herdTexColor(coatA);
  (*v).localXZ = vec2f(rest.z, rest.y);
}

fn herdContinuumShade(v: ContinuumVarying, front: bool) -> vec4f {
  let species = min(${HERD_MAX_SPECIES}u, u32(round(v.coatInfo.w)));
  let isTexturedAnimal = species < 4u || species >= 10u;
  var coatCode = v.coatInfo.x;
  let isHorseTack = species == 3u && coatCode >= 3.5 && coatCode < 16.0;
  let wildlifeLayer = select(min(4u + select(0u, species - 10u, species >= 10u), 7u), min(10u + (species - 15u), 12u), species >= 15u);
  let baseLayer = select(select(min(species, 3u), wildlifeLayer, species >= 10u), 9u, species == 14u);
  let layer = select(baseLayer, 8u, isHorseTack);
  // Sample the 9-layer livestock + wildlife + Tripo HD saddle albedo & packed tangent-normal/roughness detail arrays
  // unconditionally in uniform control flow for hardware trilinear + anisotropic mipmapping (zero extra TBDR bindings).
  let mapSample = textureSample(livestockAlbedo, livestockSampler, v.uv, layer).rgb;
  let detailSample = textureSample(livestockDetail, livestockSampler, v.uv, layer);
  let dxW = dpdx(v.world);
  let dyW = dpdy(v.world);
  let ux = dpdx(v.uv);
  let uy = dpdy(v.uv);
  var ao = v.coatInfo.y;
  var zone = select(u32(round(coatCode)), 0u, coatCode >= 16.0);
  var localXZ = v.localXZ;
  var texColor = v.texColor;
  var n = normalize(v.normal);
  var roughOverride = -1.0;
  let isTexturedCluster = (v.coverage.x == CONTINUUM_CLUSTER_ENTRY) && isTexturedAnimal && (coatCode >= 16.0 || isHorseTack || species == 14u);
  if (isTexturedCluster) {
    texColor = mapSample;
    roughOverride = detailSample.a;
    let mapN = vec3f((detailSample.xy * 2.0 - 1.0) * select(0.92, 0.96, isHorseTack), max(detailSample.z * 2.0 - 1.0, 0.28));
    n = herdMappedOpenGLNormal(n, mapN, dxW, dyW, ux, uy);
  }
  if (v.coverage.x == CONTINUUM_SPLAT_ENTRY) {
    // A splat's upper half is a vehicle's tilt or roof (zone 2); a saddled horse's crest, its saddlecloth (zone 6).
    let uv = v.localXZ;
    if (coatCode < 16.0) {
      let isVeh = (species >= 4u && species <= 6u) || species == 14u;
      zone = select(0u, 2u, isVeh && uv.y > -0.05);
      if ((v.flags & 1u) != 0u && uv.y > 0.15 && abs(uv.x) < 0.45) { zone = 6u; }
      coatCode = f32(zone);
    }
    ao = clamp(0.56 + 0.34 * uv.y, 0.25, 0.95);
    localXZ = uv * 0.5;
  }
  let albedo = livestockCoatAlbedo(species, coatCode, texColor, v.coatInfo.z, localXZ);
  return vec4f(shadeHerdSurface(v.world, n, albedo, ao, species, zone, roughOverride, localXZ), 1.0);
}
`;

// The herds' material (js/wgsl/continuum-cut.js). Their bodies are closed and wound outward.
export const HERD_CONTINUUM_MATERIAL_SPEC = Object.freeze({
  name: 'herdContinuum', prelude: herdContinuumPreludeWGSL, core: false, data: Object.freeze({ group: 2, binding: 0 }),
  varyings: [['coatInfo', 'vec4f'], ['localXZ', 'vec2f'], ['texColor', 'vec3f'], ['uv', 'vec2f'], ['flags', 'u32', true]],
  wgsl: HERD_CONTINUUM_MATERIAL_WGSL, salt: 11, cullMode: 'back', air: false, capture: false, visibility: true,
});
