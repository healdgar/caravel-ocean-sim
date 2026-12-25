// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Every animal in the one continuum (AGENTS.md rule 3): the herds' sheep, cattle, swine and horses, the road's wains,
// coaches and ox-carts, and the sea's dolphins, sharks and whale. scripts/prepare-animal-continuum.mjs bakes each type
// from the mesh its builder makes by the one bake (js/continuum-bake.js) into one atlas of the one format
// (js/continuum-format.js); each is placed by a record of the one format and posed by the SKINNED kind
// (js/wgsl/continuum-kinds.js): every point carries its skin (up to four of its type's joints and their weights), and
// its family's compute pass writes each instance's joint palette (js/wgsl/herds.js for the herds, js/wgsl/dolphins.js
// for the sea), so clusters, far body and splat are posed on the GPU as the full mesh is.
import { CONTINUUM_ATLAS_VERSION, CONTINUUM_HEADER_WORDS, CONTINUUM_NEVER, CONTINUUM_TYPE, loadContinuumAtlas } from './continuum-format.js';

export const ANIMAL_CONTINUUM_FORMAT = 'waterworld.animal-continuum';
export const ANIMAL_CONTINUUM_VERSION = CONTINUUM_ATLAS_VERSION;

// The catalogue. A herd's species is its type; the sea's animals follow; wild game & coastal birds follow them;
// sculpted farm implements (14 = wooden plow) follow as textured vehicles.
export const ANIMAL_CONTINUUM_TYPES = Object.freeze([
  'sheep', 'cattle', 'swine', 'horse', 'wain', 'coach', 'ox cart',
  'dolphin', 'shark', 'whale',
  'deer', 'rabbit', 'pigeon', 'gull',
  'wooden plow',
  'camel', 'parrot', 'pelican',
]);
export const ANIMAL_TYPE = Object.freeze({
  sheep: 0, cattle: 1, swine: 2, horse: 3, wain: 4, coach: 5, oxCart: 6,
  dolphin: 7, shark: 8, whale: 9,
  deer: 10, rabbit: 11, pigeon: 12, gull: 13,
  woodenPlow: 14,
  camel: 15, parrot: 16, pelican: 17,
});
// How a type is jointed and worn: a herd/wild quadruped (its coat), a road vehicle (its coat; a joint a shard),
// a sea animal bent by its stroke (its colour), the whale (its colour and its texture's place), or an articulated
// soaring/flapping bird (its plumage and hinged wings).
export const ANIMAL_FAMILY = Object.freeze({ livestock: 0, vehicle: 1, sea: 2, whale: 3, bird: 4 });
// The herd/wild quadruped rig's largest downward neck-and-head pitch while grazing, by species (radians).
export const ANIMAL_CONTINUUM_GRAZE_PITCH = Object.freeze([
  0.52, 0.44, 0.28, 0.40, 0, 0, 0, 0, 0, 0, 0.56, 0.32, 0, 0, 0, 0.46, 0, 0,
]);

// The joints. A herd/wild quadruped: its body, neck, four legs, the four feet each leg lifts, its tail, its saddle
// and its bridle (both gathered to nothing on a beast without tack). A road vehicle: a joint a shard it breaks into
// (wheels 0..3 by side and axle, the pole 4, the body's pieces from 8), each riding its own flight once shattered.
// A dolphin or shark: ANIMAL_SEA_STATIONS stations along its spine, bent by its stroke. The whale: its rig's own
// bones. A bird (pigeon, gull): body, head, left inner/outer wing, right inner/outer wing, and fanned tail.
export const ANIMAL_JOINT = Object.freeze({ body: 0, neck: 1, leg: 2, foot: 6, tail: 10, saddle: 11, bridle: 12 });
export const ANIMAL_BIRD_JOINT = Object.freeze({ body: 0, head: 1, leftWingInner: 2, leftWingOuter: 3, rightWingInner: 4, rightWingOuter: 5, tail: 6 });
export const ANIMAL_FAMILY_JOINTS = Object.freeze([13, 32, 6, 18, 7]);
export const ANIMAL_SEA_STATIONS = 6;
// The most joints a type has, and so the pose data each instance takes in its scene's pose buffer (vec4f;
// js/wgsl/skinned-pose.js skinnedPoseVec4s).
export const ANIMAL_POSE_JOINTS = 32;
export const ANIMAL_POSE_VEC4S = 1 + ANIMAL_POSE_JOINTS * 4;

// A herd beast's gait: each leg planted for the first `duty` of its turn, its hoof held where it was set down while the
// body passes over it, then swung forward clear of the ground to be set down ahead again. At walk amount `amp` (0
// standing to 1 its full pace) a leg sweeps `sweep + sweepGain * amp` radians either side of upright, times `amp`, the
// duty falls by `dutyGain * amp` as the pace quickens, and the hoof is lifted `lift * amp` of the leg's height in its
// swing. The gait turns once a stride (animalGaitStride), so a beast's legs keep pace with the ground it covers. A
// beast going partly sideways sweeps its legs along the way it goes, up to `aside` radians off its heading (its legs
// leant across under its hips; the rest of a sidelong pace slides). The herds' pass (js/wgsl/herds.js) poses by these,
// and the bake (scripts/prepare-animal-continuum.mjs) measures them.
export const ANIMAL_GAIT = Object.freeze({ sweep: 0.36, sweepGain: 0.06, duty: 0.62, dutyGain: 0.10, lift: 0.09, aside: 0.6 });
// The legs' turns of the gait, front pair then hind pair: a four-beat lateral walk.
export const ANIMAL_GAIT_BEATS = Object.freeze([0, Math.PI, 1.5 * Math.PI, 0.5 * Math.PI]);
// How far a beast whose legs pivot `legY` above its hooves goes in one turn of its gait at walk amount `amp` (type units).
export function animalGaitStride(legY, amp) {
  const a = Math.min(1, Math.max(0, amp)), sweep = a * (ANIMAL_GAIT.sweep + ANIMAL_GAIT.sweepGain * a);
  return (2 * legY * Math.sin(sweep)) / (ANIMAL_GAIT.duty - ANIMAL_GAIT.dutyGain * a);
}
// Where one leg's hoof is at turn `phase` of its gait, swept along `aside` radians off the beast's heading (toward +x):
// [across, along, lifted] off its place at rest (type units). A planted hoof that the herds' pass holds where it was
// set down (js/wgsl/herds.js main) is reached for instead, never farther off than animalGaitFootMax.
export function animalGaitStep(phase, amp, legY, aside = 0) {
  const a = Math.min(1, Math.max(0, amp)), sweep = a * (ANIMAL_GAIT.sweep + ANIMAL_GAIT.sweepGain * a);
  const reach = legY * Math.sin(sweep), duty = ANIMAL_GAIT.duty - ANIMAL_GAIT.dutyGain * a;
  const t = phase / (2 * Math.PI) - Math.floor(phase / (2 * Math.PI));
  const s = Math.max(0, (t - duty) / (1 - duty));
  const ahead = t < duty ? reach * (1 - (2 * t) / duty) : -reach * Math.cos(Math.PI * s);
  const clear = t < duty ? 0 : ANIMAL_GAIT.lift * a * legY * Math.sin(Math.PI * s);
  const off = Math.max(-ANIMAL_GAIT.aside, Math.min(ANIMAL_GAIT.aside, aside));
  return [ahead * Math.sin(off), ahead * Math.cos(off), clear];
}
// How far a hoof may be reached for off its place at rest, across and along (type units): its full sweep along, and
// across as far as a sidelong pace carries it.
export function animalGaitFootMax(legY) {
  const reach = legY * Math.sin(ANIMAL_GAIT.sweep + ANIMAL_GAIT.sweepGain);
  return [reach * Math.sin(ANIMAL_GAIT.aside), reach];
}
// A leg whose pivot is `legY` above its hoof reaching the hoof to `foot` ([across, along, lifted]): the angle it swings
// to about its pivot (rotX; a positive angle carries the hoof aft), how far its foot is raised over where the swing
// alone leaves it (below 0: let down to the ground), and how far it is leant across (x carried `lean` for each unit
// below its pivot, which keeps the hoof's height). `bob` is how far the whole beast is lifted, which the hoof gives back.
export function animalGaitReach([across, along, lifted], legY, bob = 0) {
  const L = Math.max(legY, 1e-4), turn = -Math.asin(Math.max(-1, Math.min(1, along / L)));
  return { turn, rise: lifted - bob - legY * (1 - Math.cos(turn)), lean: across / (L * Math.cos(turn)) };
}

// A type's material block (the last words of its type record): its family, its height (a herd type's legs.w), and its
// splat's linear colour (-1 for a beast coated by zones, whose rule the GPU follows).
export const ANIMAL_CONTINUUM_MATERIAL = Object.freeze({ family: CONTINUUM_TYPE.material, height: CONTINUUM_TYPE.material + 1, colour: CONTINUUM_TYPE.material + 2 });

// Each type's rig, as its family's pass reads it, ANIMAL_RIG_VEC4S vec4f a type: the herd rig's neck (pivot, graze
// pitch) and legs (legY, frontZ, backZ, height), [joints, pose slack, family, spine length], then the sphere about each
// joint's points at rest (a radius below 0: a joint with none).
export const ANIMAL_RIG_VEC4S = 3 + ANIMAL_POSE_JOINTS;
export function animalRigTable(manifest) {
  const table = new Float32Array(manifest.types.length * ANIMAL_RIG_VEC4S * 4);
  manifest.types.forEach((type, id) => {
    const at = id * ANIMAL_RIG_VEC4S * 4, { rig } = type;
    table.set([...rig.neck, ...rig.legs, rig.joints, rig.slack, ANIMAL_FAMILY[type.family], rig.spine ?? 0], at);
    for (let j = 0; j < ANIMAL_POSE_JOINTS; j++) table.set(rig.spheres[j] ?? [0, 0, 0, -1], at + (3 + j) * 4);
  });
  return table;
}

// The baked atlas and its manifest. Spelled out, not composed, because the build publishes (and versions) only the
// asset paths it finds quoted in the source. Both are kept in git: every animal is drawn from nothing else.
export const ANIMAL_CONTINUUM_ASSETS = Object.freeze({
  'manifest.json': 'assets/animal-continuum/manifest.json',
  'atlas.bin.gz': 'assets/animal-continuum/atlas.bin.gz',
});
// High-resolution Nano Banana 3 de-lit basecolor textures for livestock (0..3: sheep, cattle, swine, horse),
// wild game & coastal birds (4..7: deer, rabbit, pigeon, gull -> species 10..13), and sculpted Tripo HD 1550s
// Iberian `sela à gineta` horse tack (8), spelled out literally so build.mjs publishes and content-hashes every
// file into the single 9-layer texture_2d_array (zero extra TBDR bindings).
export const LIVESTOCK_TEXTURE_ASSETS = Object.freeze([
  'assets/animal-continuum/livestock-sheep.jpg',
  'assets/animal-continuum/livestock-cattle.jpg',
  'assets/animal-continuum/livestock-swine.jpg',
  'assets/animal-continuum/livestock-horse.jpg',
  'assets/wildlife/game/wildlife-deer.jpg',
  'assets/wildlife/game/wildlife-rabbit.jpg',
  'assets/wildlife/game/wildlife-pigeon.jpg',
  'assets/wildlife/game/wildlife-gull.jpg',
  'assets/animal-continuum/livestock-tack.jpg',
  'assets/animal-continuum/vehicle-plow.jpg',
  'assets/wildlife/game/wildlife-camel.jpg',
  'assets/wildlife/game/wildlife-parrot.jpg',
  'assets/wildlife/game/wildlife-pelican.jpg',
]);
// Packed OpenGL tangent-space normal (RGB) + linear roughness (A) detail maps matching LIVESTOCK_TEXTURE_ASSETS (0..12).
export const LIVESTOCK_DETAIL_ASSETS = Object.freeze([
  'assets/animal-continuum/livestock-sheep-detail.webp',
  'assets/animal-continuum/livestock-cattle-detail.webp',
  'assets/animal-continuum/livestock-swine-detail.webp',
  'assets/animal-continuum/livestock-horse-detail.webp',
  'assets/wildlife/game/wildlife-deer-detail.webp',
  'assets/wildlife/game/wildlife-rabbit-detail.webp',
  'assets/wildlife/game/wildlife-pigeon-detail.webp',
  'assets/wildlife/game/wildlife-gull-detail.webp',
  'assets/animal-continuum/livestock-tack-detail.webp',
  'assets/animal-continuum/vehicle-plow-detail.webp',
  'assets/wildlife/game/wildlife-camel-detail.webp',
  'assets/wildlife/game/wildlife-parrot-detail.webp',
  'assets/wildlife/game/wildlife-pelican-detail.webp',
]);
// High-resolution Nano Banana 3 de-lit albedo + packed tangent-normal/roughness detail maps
// for procedural sea animals (dolphin = species 7, shark = species 8), spelled out literally.
export const SEA_TEXTURE_ASSETS = Object.freeze({
  dolphinAlbedo: 'assets/animal-continuum/sea-dolphin.jpg',
  dolphinDetail: 'assets/animal-continuum/sea-dolphin-detail.webp',
  sharkAlbedo: 'assets/animal-continuum/sea-shark.jpg',
  sharkDetail: 'assets/animal-continuum/sea-shark-detail.webp',
});

export function validateAnimalContinuumManifest(manifest) {
  if (manifest?.format !== ANIMAL_CONTINUUM_FORMAT || manifest.version !== ANIMAL_CONTINUUM_VERSION) throw Error('Invalid animal continuum manifest: rebake it');
  const { types, atlas } = manifest;
  if (!Array.isArray(types) || types.length !== ANIMAL_CONTINUUM_TYPES.length) throw Error('The animal continuum does not hold every type');
  types.forEach((type, id) => {
    if (type.id !== id || type.name !== ANIMAL_CONTINUUM_TYPES[id] || !/^[0-9a-f]{64}$/.test(type.fingerprint ?? '')) throw Error(`Animal continuum type ${id} is malformed`);
    if (!(type.clusters?.count > 0) || !(type.chain?.baseTriangles >= 4) || !(type.chain.steps >= 1 && type.chain.steps < CONTINUUM_NEVER)) throw Error(`Animal continuum type ${id} is incomplete`);
    const { rig } = type;
    if (!(type.family in ANIMAL_FAMILY) || rig?.joints !== ANIMAL_FAMILY_JOINTS[ANIMAL_FAMILY[type.family]] || !(rig.slack >= 0) || rig.spheres?.length !== rig.joints) throw Error(`Animal continuum type ${id} has no rig`);
  });
  if (!(atlas?.words > CONTINUUM_HEADER_WORDS) || atlas.bytes !== atlas.words * 4 || !/^[0-9a-f]{64}$/.test(atlas.sha256 ?? '') || !atlas.gzip?.file) throw Error('The animal continuum atlas is malformed');
  return manifest;
}

// The atlas, fetched, unpacked and checked against its receipt and the cut. Resolves to { manifest, words }.
export function loadAnimalContinuum({ fetchAsset = fetch } = {}) {
  return loadContinuumAtlas({ assets: ANIMAL_CONTINUUM_ASSETS, validate: validateAnimalContinuumManifest, label: 'animal', fetchAsset });
}
