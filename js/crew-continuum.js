// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// People in the one continuum (AGENTS.md rule 3). Each high-detail body, fitted to the crew skeleton by
// scripts/fit-crew-body.py, is baked by scripts/prepare-crew-continuum.mjs through the one bake (js/continuum-bake.js)
// into an atlas of the one format (js/continuum-format.js): its clusters, far body and splat, every point carrying its
// skin (the skin stream) and its picture's place (the UV stream). A person is a record of the SKINNED kind
// (js/wgsl/continuum-kinds.js), stood with the crew's own joints by js/wgsl/crew-continuum.js, cut by the one select
// and shaded by the crew's material; this module holds only the family's data.
import {
  CONTINUUM_ATLAS_VERSION, CONTINUUM_HEADER, CONTINUUM_HEADER_WORDS, CONTINUUM_NEVER, CONTINUUM_TYPE,
  CONTINUUM_VERTEX_WORDS,
} from './continuum-format.js';
import { CREW_JOINT_NAMES, CREW_JOINT_PARENTS, CREW_JOINT_COUNT, CREW_REST_MALE_PLACES, CREW_SLOT } from './crew-skeleton.js';

export const CREW_CONTINUUM_FORMAT = 'waterworld.crew-continuum';
export const CREW_CONTINUUM_VERSION = CONTINUUM_ATLAS_VERSION;

// A body is clustered in pieces, each a run of the skeleton from its root down to the next piece's: the trunk in two,
// the neck, the head, and each limb by its segments (where a ball takes a forearm, a shin or the head, js/crew-wounds.js
// CREW_LIMB_JOINTS, a piece begins). No simplified triangle spans two pieces, and each piece's clusters ride the joint
// its points weigh on most.
export const CREW_CONTINUUM_PIECES = Object.freeze([
  'pelvis', 'spine_03', 'neck_01', 'head', 'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l', 'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r',
  'thigh_l', 'calf_l', 'foot_l', 'thigh_r', 'calf_r', 'foot_r',
]);
// Each joint's piece: the nearest piece root at or above it (the root itself goes with the pelvis).
export const CREW_CONTINUUM_JOINT_PIECE = Object.freeze(CREW_JOINT_NAMES.map((name, slot) => {
  for (let at = slot; at >= 0; at = CREW_JOINT_PARENTS[at]) {
    const piece = CREW_CONTINUUM_PIECES.indexOf(CREW_JOINT_NAMES[at]);
    if (piece >= 0) return piece;
  }
  return 0;
}));
// What the fit says each point of a body is (its `_REGION`, drawn from the picture by scripts/crew_regions.py). Paint
// and skin are worn as they were made; cloth and hair take each person's own colours.
export const CREW_CONTINUUM_REGIONS = Object.freeze(['paint', 'shirt', 'trousers', 'skin', 'hair']);

// The thirteen bodies, and who wears each.
export const CREW_CONTINUUM_BODIES = Object.freeze([
  { id: 'sailor-male', sex: 'male', role: 'hand' },
  { id: 'villager-female', sex: 'female', role: 'hand' },
  { id: 'captain', sex: 'male', role: 'captain' },
  { id: 'captain-female', sex: 'female', role: 'captain' },
  { id: 'soldier', sex: 'male', role: 'soldier' },
  { id: 'algonquian-male', sex: 'male', role: 'algonquian' },
  { id: 'algonquian-female', sex: 'female', role: 'algonquian' },
  { id: 'caribbean-male', sex: 'male', role: 'caribbean' },
  { id: 'caribbean-female', sex: 'female', role: 'caribbean' },
  { id: 'maya-male', sex: 'male', role: 'maya' },
  { id: 'maya-female', sex: 'female', role: 'maya' },
  { id: 'andean-male', sex: 'male', role: 'andean' },
  { id: 'andean-female', sex: 'female', role: 'andean' },
  { id: 'egyptian-male', sex: 'male', role: 'egyptian' },
  { id: 'egyptian-female', sex: 'female', role: 'egyptian' },
].map(Object.freeze));
// Garments worn over the bodies, put on in the cold: a hide robe furred within for the people of the northern woodlands,
// a wool cloak for the colonists. Each is cut to its wearer's fit by scripts/prepare-wardrobe.mjs, laid on it standing
// at ease, and baked as a body is (scripts/prepare-crew-continuum.mjs --garments): drawn over its wearer, posed by the
// same joints (js/crew-continuum-draw.js), so it walks, turns and is cut as the body is.
export const CREW_CONTINUUM_GARMENTS = Object.freeze([
  { id: 'algonquian-male-robe', wearer: 'algonquian-male', sex: 'male', kind: 'robe' },
  { id: 'algonquian-female-robe', wearer: 'algonquian-female', sex: 'female', kind: 'robe' },
  { id: 'sailor-male-cloak', wearer: 'sailor-male', sex: 'male', kind: 'cloak' },
  { id: 'villager-female-cloak', wearer: 'villager-female', sex: 'female', kind: 'cloak' },
  { id: 'captain-cloak', wearer: 'captain', sex: 'male', kind: 'cloak' },
  { id: 'soldier-cloak', wearer: 'soldier', sex: 'male', kind: 'cloak' },
].map(Object.freeze));
export const crewContinuumGarmentFor = (wearer) => CREW_CONTINUUM_GARMENTS.find((g) => g.wearer === wearer) ?? null;
// The share of a garment's wearers who have put it on, by the day's mean air (°C): a robe goes on below 12° and all
// wear one below 4°; a cloak below 9°, and by the frost most (not every hand at work) wear theirs.
export const CREW_CONTINUUM_GARMENT_COLD = Object.freeze({ robe: Object.freeze([12, 4, 1]), cloak: Object.freeze([9, 0, 0.85]) });
export function crewContinuumGarmentShare(kind, airC) {
  const cold = CREW_CONTINUUM_GARMENT_COLD[kind];
  if (!cold || !Number.isFinite(airC)) return 0;
  const [warm, chill, most] = cold;
  return most * Math.min(1, Math.max(0, (warm - airC) / (warm - chill)));
}
// The baked streams of each body, by file: its atlas (one type of the one format) and its picture in each codec. A
// body is fetched only when a scene first has someone to wear it.
export const CREW_CONTINUUM_STREAMS = Object.freeze(['atlas.bin', 'albedo.bc7.bin', 'albedo.astc.bin']);
// Every file of every body, by body and file name, for loading and for build.mjs to publish. The streams are
// written by scripts/prepare-crew-continuum.mjs and kept out of git; only the manifests are committed. Spelled out,
// not composed, because the build publishes (and versions) only the asset paths it finds quoted in the source; the
// bake test holds this table to CREW_CONTINUUM_BODIES and CREW_CONTINUUM_STREAMS.
export const CREW_CONTINUUM_ASSETS = Object.freeze({
  'sailor-male': Object.freeze({
    'manifest.json': 'assets/crew/continuum/sailor-male/manifest.json',
    'body.glb': 'assets/crew/continuum/sailor-male/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/sailor-male/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/sailor-male/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/sailor-male/albedo.astc.bin.gz',
  }),
  'villager-female': Object.freeze({
    'manifest.json': 'assets/crew/continuum/villager-female/manifest.json',
    'body.glb': 'assets/crew/continuum/villager-female/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/villager-female/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/villager-female/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/villager-female/albedo.astc.bin.gz',
  }),
  'captain': Object.freeze({
    'manifest.json': 'assets/crew/continuum/captain/manifest.json',
    'body.glb': 'assets/crew/continuum/captain/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/captain/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/captain/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/captain/albedo.astc.bin.gz',
  }),
  'captain-female': Object.freeze({
    'manifest.json': 'assets/crew/continuum/captain-female/manifest.json',
    'body.glb': 'assets/crew/continuum/captain-female/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/captain-female/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/captain-female/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/captain-female/albedo.astc.bin.gz',
  }),
  'soldier': Object.freeze({
    'manifest.json': 'assets/crew/continuum/soldier/manifest.json',
    'body.glb': 'assets/crew/continuum/soldier/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/soldier/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/soldier/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/soldier/albedo.astc.bin.gz',
  }),
  'algonquian-male': Object.freeze({
    'manifest.json': 'assets/crew/continuum/algonquian-male/manifest.json',
    'body.glb': 'assets/crew/continuum/algonquian-male/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/algonquian-male/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/algonquian-male/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/algonquian-male/albedo.astc.bin.gz',
  }),
  'algonquian-female': Object.freeze({
    'manifest.json': 'assets/crew/continuum/algonquian-female/manifest.json',
    'body.glb': 'assets/crew/continuum/algonquian-female/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/algonquian-female/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/algonquian-female/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/algonquian-female/albedo.astc.bin.gz',
  }),
  'caribbean-male': Object.freeze({
    'manifest.json': 'assets/crew/continuum/caribbean-male/manifest.json',
    'body.glb': 'assets/crew/continuum/caribbean-male/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/caribbean-male/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/caribbean-male/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/caribbean-male/albedo.astc.bin.gz',
  }),
  'caribbean-female': Object.freeze({
    'manifest.json': 'assets/crew/continuum/caribbean-female/manifest.json',
    'body.glb': 'assets/crew/continuum/caribbean-female/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/caribbean-female/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/caribbean-female/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/caribbean-female/albedo.astc.bin.gz',
  }),
  'maya-male': Object.freeze({
    'manifest.json': 'assets/crew/continuum/maya-male/manifest.json',
    'body.glb': 'assets/crew/continuum/maya-male/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/maya-male/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/maya-male/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/maya-male/albedo.astc.bin.gz',
  }),
  'maya-female': Object.freeze({
    'manifest.json': 'assets/crew/continuum/maya-female/manifest.json',
    'body.glb': 'assets/crew/continuum/maya-female/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/maya-female/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/maya-female/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/maya-female/albedo.astc.bin.gz',
  }),
  'andean-male': Object.freeze({
    'manifest.json': 'assets/crew/continuum/andean-male/manifest.json',
    'body.glb': 'assets/crew/continuum/andean-male/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/andean-male/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/andean-male/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/andean-male/albedo.astc.bin.gz',
  }),
  'andean-female': Object.freeze({
    'manifest.json': 'assets/crew/continuum/andean-female/manifest.json',
    'body.glb': 'assets/crew/continuum/andean-female/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/andean-female/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/andean-female/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/andean-female/albedo.astc.bin.gz',
  }),
  'egyptian-male': Object.freeze({
    'manifest.json': 'assets/crew/continuum/egyptian-male/manifest.json',
    'body.glb': 'assets/crew/continuum/egyptian-male/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/egyptian-male/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/egyptian-male/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/egyptian-male/albedo.astc.bin.gz',
  }),
  'egyptian-female': Object.freeze({
    'manifest.json': 'assets/crew/continuum/egyptian-female/manifest.json',
    'body.glb': 'assets/crew/continuum/egyptian-female/body.glb',
    'atlas.bin.gz': 'assets/crew/continuum/egyptian-female/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/continuum/egyptian-female/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/continuum/egyptian-female/albedo.astc.bin.gz',
  }),
});
// Every file of every garment, as CREW_CONTINUUM_ASSETS is for the bodies (a garment has no body.glb: it is posed by its
// wearer's joints).
export const CREW_CONTINUUM_GARMENT_ASSETS = Object.freeze({
  'algonquian-male-robe': Object.freeze({
    'manifest.json': 'assets/crew/wardrobe/algonquian-male-robe/manifest.json',
    'atlas.bin.gz': 'assets/crew/wardrobe/algonquian-male-robe/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/wardrobe/algonquian-male-robe/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/wardrobe/algonquian-male-robe/albedo.astc.bin.gz',
  }),
  'algonquian-female-robe': Object.freeze({
    'manifest.json': 'assets/crew/wardrobe/algonquian-female-robe/manifest.json',
    'atlas.bin.gz': 'assets/crew/wardrobe/algonquian-female-robe/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/wardrobe/algonquian-female-robe/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/wardrobe/algonquian-female-robe/albedo.astc.bin.gz',
  }),
  'sailor-male-cloak': Object.freeze({
    'manifest.json': 'assets/crew/wardrobe/sailor-male-cloak/manifest.json',
    'atlas.bin.gz': 'assets/crew/wardrobe/sailor-male-cloak/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/wardrobe/sailor-male-cloak/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/wardrobe/sailor-male-cloak/albedo.astc.bin.gz',
  }),
  'villager-female-cloak': Object.freeze({
    'manifest.json': 'assets/crew/wardrobe/villager-female-cloak/manifest.json',
    'atlas.bin.gz': 'assets/crew/wardrobe/villager-female-cloak/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/wardrobe/villager-female-cloak/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/wardrobe/villager-female-cloak/albedo.astc.bin.gz',
  }),
  'captain-cloak': Object.freeze({
    'manifest.json': 'assets/crew/wardrobe/captain-cloak/manifest.json',
    'atlas.bin.gz': 'assets/crew/wardrobe/captain-cloak/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/wardrobe/captain-cloak/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/wardrobe/captain-cloak/albedo.astc.bin.gz',
  }),
  'soldier-cloak': Object.freeze({
    'manifest.json': 'assets/crew/wardrobe/soldier-cloak/manifest.json',
    'atlas.bin.gz': 'assets/crew/wardrobe/soldier-cloak/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/crew/wardrobe/soldier-cloak/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/crew/wardrobe/soldier-cloak/albedo.astc.bin.gz',
  }),
});
// Compact mobile crew continuum packs (scripts/prepare-mobile-continuum.mjs): pruned cluster depth (~25k-50k tris) and
// 1024x1024 compressed albedo mip chains (~3-5 MiB VRAM per body instead of ~98 MiB) so iOS Safari never hits Jetsam
// when multiple crew bodies load simultaneously. Shares the light rig mesh body.glb with the desktop pack.
export const CREW_CONTINUUM_MOBILE_ASSETS = Object.freeze({
  'sailor-male': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/sailor-male/manifest.json',
    'body.glb': 'assets/crew/continuum/sailor-male/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/sailor-male/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/sailor-male/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/sailor-male/albedo.astc.bin.gz',
  }),
  'villager-female': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/villager-female/manifest.json',
    'body.glb': 'assets/crew/continuum/villager-female/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/villager-female/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/villager-female/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/villager-female/albedo.astc.bin.gz',
  }),
  'captain': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/captain/manifest.json',
    'body.glb': 'assets/crew/continuum/captain/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/captain/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/captain/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/captain/albedo.astc.bin.gz',
  }),
  'captain-female': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/captain-female/manifest.json',
    'body.glb': 'assets/crew/continuum/captain-female/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/captain-female/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/captain-female/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/captain-female/albedo.astc.bin.gz',
  }),
  'soldier': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/soldier/manifest.json',
    'body.glb': 'assets/crew/continuum/soldier/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/soldier/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/soldier/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/soldier/albedo.astc.bin.gz',
  }),
  'algonquian-male': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/algonquian-male/manifest.json',
    'body.glb': 'assets/crew/continuum/algonquian-male/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/algonquian-male/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/algonquian-male/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/algonquian-male/albedo.astc.bin.gz',
  }),
  'algonquian-female': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/algonquian-female/manifest.json',
    'body.glb': 'assets/crew/continuum/algonquian-female/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/algonquian-female/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/algonquian-female/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/algonquian-female/albedo.astc.bin.gz',
  }),
  'caribbean-male': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/caribbean-male/manifest.json',
    'body.glb': 'assets/crew/continuum/caribbean-male/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/caribbean-male/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/caribbean-male/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/caribbean-male/albedo.astc.bin.gz',
  }),
  'caribbean-female': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/caribbean-female/manifest.json',
    'body.glb': 'assets/crew/continuum/caribbean-female/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/caribbean-female/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/caribbean-female/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/caribbean-female/albedo.astc.bin.gz',
  }),
  'maya-male': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/maya-male/manifest.json',
    'body.glb': 'assets/crew/continuum/maya-male/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/maya-male/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/maya-male/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/maya-male/albedo.astc.bin.gz',
  }),
  'maya-female': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/maya-female/manifest.json',
    'body.glb': 'assets/crew/continuum/maya-female/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/maya-female/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/maya-female/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/maya-female/albedo.astc.bin.gz',
  }),
  'andean-male': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/andean-male/manifest.json',
    'body.glb': 'assets/crew/continuum/andean-male/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/andean-male/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/andean-male/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/andean-male/albedo.astc.bin.gz',
  }),
  'andean-female': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/andean-female/manifest.json',
    'body.glb': 'assets/crew/continuum/andean-female/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/andean-female/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/andean-female/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/andean-female/albedo.astc.bin.gz',
  }),
  'egyptian-male': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/egyptian-male/manifest.json',
    'body.glb': 'assets/crew/continuum/egyptian-male/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/egyptian-male/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/egyptian-male/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/egyptian-male/albedo.astc.bin.gz',
  }),
  'egyptian-female': Object.freeze({
    'manifest.json': 'assets/mobile-continuum/crew/egyptian-female/manifest.json',
    'body.glb': 'assets/crew/continuum/egyptian-female/body.glb',
    'atlas.bin.gz': 'assets/mobile-continuum/crew/egyptian-female/atlas.bin.gz',
    'albedo.bc7.bin.gz': 'assets/mobile-continuum/crew/egyptian-female/albedo.bc7.bin.gz',
    'albedo.astc.bin.gz': 'assets/mobile-continuum/crew/egyptian-female/albedo.astc.bin.gz',
  }),
});
// People are drawn through the continuum alone: there are no old bodies to stand in. A body that is not baked is an
// error, for the build (build.mjs) and at load (js/crew-continuum-draw.js), and this says which files are missing,
// by body, and how they are made. `missing` holds paths from CREW_CONTINUUM_ASSETS.
export function crewContinuumMissingMessage(missing) {
  const ids = Object.keys(CREW_CONTINUUM_ASSETS).filter((id) => Object.values(CREW_CONTINUUM_ASSETS[id]).some((file) => missing.includes(file)));
  return `Crew continuum bodies not baked (${ids.join(', ')}); people are drawn through the continuum alone. Missing:\n  ${missing.join('\n  ')}\n`
    + `Bake each with \`node scripts/prepare-crew-continuum.mjs --only=<body> --fits=<absolute path of .tripo/1550-hd/fit-regions>\` from its fit`
    + ` (scripts/fit-crew-body.py --textured --full-texture), or copy a baked assets/crew/continuum/ into this checkout.`;
}

// A body's rig as its stand reads it (js/wgsl/crew-continuum.js), CREW_CONTINUUM_RIG_VEC4S vec4f:
//   [0]                         [joints, pose slack, 0, 0]
//   [1 .. N]                    the sphere about each joint's points at rest (a radius below 0: a joint that carries none)
//   [1 + N .. 1 + N + 12]       the 13 facial joints' exact bind-space rest pivots (FACIAL_C_Jaw .. FACIAL_R_Brow)
//   [1 + N + 13 .. 1 + 2*N + 12] all N exact bind-space joint rest pivots (for zero-crack GPU co-speech arms & 30-joint hands!)
export const CREW_FACIAL_JOINT_FIRST = CREW_SLOT.FACIAL_C_Jaw;
export const CREW_FACIAL_JOINT_COUNT = 13;
export const CREW_RIG_REST_OFFSET = 1 + CREW_JOINT_COUNT + CREW_FACIAL_JOINT_COUNT;
export const CREW_CONTINUUM_RIG_VEC4S = CREW_RIG_REST_OFFSET + CREW_JOINT_COUNT;
// Extracts exact measured 3D eyeball globe centers (L & R, < 0.05 mm registration error) directly from a crew body's
// decoded continuum atlas (region == 0 in eye UV strip u in [0.13, 0.37], v >= 0.775, y > 1.3 m), falling back cleanly
// to manifest.rig.spheres[FACIAL_L/R_Eye] when a coarse mobile pack has pruned fine eye vertices.
export function crewContinuumMeasureEyeCenters(words, manifest = null) {
  if (words && words.length > CONTINUUM_HEADER.uv) {
    const f = new Float32Array(words.buffer, words.byteOffset, words.length);
    const tAt = words[CONTINUUM_HEADER.typesAt];
    const vAt = words[CONTINUUM_HEADER.verticesAt];
    const vCount = words[CONTINUUM_HEADER.vertexCount];
    const uvAt = words[CONTINUUM_HEADER.uv];
    if (uvAt > 0 && vCount > 0 && vAt + vCount * CONTINUUM_VERTEX_WORDS <= words.length) {
      const lx = f[tAt + CONTINUUM_TYPE.low], ly = f[tAt + CONTINUUM_TYPE.low + 1], lz = f[tAt + CONTINUUM_TYPE.low + 2];
      const scale = f[tAt + CONTINUUM_TYPE.span] / 65535;
      let loLx = 9, loLy = 9, loLz = 9, hiLx = -9, hiLy = -9, hiLz = -9, nL = 0;
      let loRx = 9, loRy = 9, loRz = 9, hiRx = -9, hiRy = -9, hiRz = -9, nR = 0;
      for (let v = 0; v < vCount; v++) {
        const vo = vAt + v * CONTINUUM_VERTEX_WORDS;
        if ((words[vo + 3] >>> 24) !== 0) continue;
        const uvw = words[uvAt + v];
        const u = (uvw & 0xffff) / 65535, tv = (uvw >>> 16) / 65535;
        if (u < 0.13 || u > 0.37 || tv < 0.775) continue;
        const p0 = words[vo], p1 = words[vo + 1];
        const x = lx + (p0 & 0xffff) * scale;
        const y = ly + (p0 >>> 16) * scale;
        const z = lz + (p1 & 0xffff) * scale;
        if (y <= 1.3) continue;
        if (x >= 0) {
          nL++;
          if (x < loLx) loLx = x; if (x > hiLx) hiLx = x;
          if (y < loLy) loLy = y; if (y > hiLy) hiLy = y;
          if (z < loLz) loLz = z; if (z > hiLz) hiLz = z;
        } else {
          nR++;
          if (x < loRx) loRx = x; if (x > hiRx) hiRx = x;
          if (y < loRy) loRy = y; if (y > hiRy) hiRy = y;
          if (z < loRz) loRz = z; if (z > hiRz) hiRz = z;
        }
      }
      if (nL >= 60 && nR >= 60) {
        const radL = Math.max(hiLx - loLx, hiLy - loLy, hiLz - loLz) * 0.5;
        const radR = Math.max(hiRx - loRx, hiRy - loRy, hiRz - loRz) * 0.5;
        if (radL > 0.008 && radL < 0.018 && radR > 0.008 && radR < 0.018) {
          return {
            left: [(loLx + hiLx) * 0.5, (loLy + hiLy) * 0.5, (loLz + hiLz) * 0.5],
            right: [(loRx + hiRx) * 0.5, (loRy + hiRy) * 0.5, (loRz + hiRz) * 0.5],
          };
        }
      }
    }
  }
  const sL = manifest?.rig?.spheres?.[CREW_SLOT.FACIAL_L_Eye];
  const sR = manifest?.rig?.spheres?.[CREW_SLOT.FACIAL_R_Eye];
  if (sL && sR && sL[3] >= 0 && sR[3] >= 0) {
    return { left: [sL[0], sL[1], sL[2]], right: [sR[0], sR[1], sR[2]] };
  }
  return null;
}

export function crewContinuumRig(manifest, restPlaces = null, eyeCenters = null) {
  const table = new Float32Array(CREW_CONTINUUM_RIG_VEC4S * 4);
  table.set([CREW_JOINT_COUNT, manifest.rig.slack, 0, 0], 0);
  manifest.rig.spheres.forEach((sphere, j) => table.set(sphere, (1 + j) * 4));
  const resolvedEyes = eyeCenters ?? (manifest?.has3DEyeballs ? crewContinuumMeasureEyeCenters(null, manifest) : null);
  for (let i = 0; i < CREW_FACIAL_JOINT_COUNT; i++) {
    const slot = CREW_FACIAL_JOINT_FIRST + i;
    const dst = (1 + CREW_JOINT_COUNT + i) * 4;
    if (resolvedEyes && slot === CREW_SLOT.FACIAL_L_Eye) {
      table.set([resolvedEyes.left[0], resolvedEyes.left[1], resolvedEyes.left[2], 1], dst);
    } else if (resolvedEyes && slot === CREW_SLOT.FACIAL_R_Eye) {
      table.set([resolvedEyes.right[0], resolvedEyes.right[1], resolvedEyes.right[2], 1], dst);
    } else if (restPlaces && restPlaces.length >= (slot + 1) * 4) {
      table[dst] = restPlaces[slot * 4];
      table[dst + 1] = restPlaces[slot * 4 + 1];
      table[dst + 2] = restPlaces[slot * 4 + 2];
      table[dst + 3] = 1;
    } else {
      const sph = manifest.rig.spheres[slot];
      if (sph) table.set([sph[0], sph[1], sph[2], 1], dst);
    }
  }
  for (let j = 0; j < CREW_JOINT_COUNT; j++) {
    const dst = (CREW_RIG_REST_OFFSET + j) * 4;
    if (resolvedEyes && j === CREW_SLOT.FACIAL_L_Eye) {
      table.set([resolvedEyes.left[0], resolvedEyes.left[1], resolvedEyes.left[2], 1], dst);
    } else if (resolvedEyes && j === CREW_SLOT.FACIAL_R_Eye) {
      table.set([resolvedEyes.right[0], resolvedEyes.right[1], resolvedEyes.right[2], 1], dst);
    } else if (restPlaces && restPlaces.length >= (j + 1) * 4) {
      table[dst] = restPlaces[j * 4];
      table[dst + 1] = restPlaces[j * 4 + 1];
      table[dst + 2] = restPlaces[j * 4 + 2];
      table[dst + 3] = 1;
    } else {
      const fb = CREW_REST_MALE_PLACES[j] ?? [0, 0, 0];
      table[dst] = fb[0];
      table[dst + 1] = fb[1];
      table[dst + 2] = fb[2];
      table[dst + 3] = 1;
    }
  }
  return table;
}
// What a body's material reads of it (js/wgsl/crew-continuum.js crewWear), CREW_CONTINUUM_WEAR_VEC4S vec4f: each
// region's median colour (w 1 where the body has any of it), then each region's mean colour on the splat and its
// share of the splat's outline (w), plus one vec4f of per-body cranial & eye landmarks [crownY, midZ, eyeY, eyeMinZ]
// so the fibrous scalp under-coat and wet-cornea catchlights align to every body's real head geometry.
export const CREW_CONTINUUM_WEAR_VEC4S = CREW_CONTINUUM_REGIONS.length * 2 + 1;
export function crewContinuumWear(manifest, head = null) {
  const table = new Float32Array(CREW_CONTINUUM_WEAR_VEC4S * 4);
  CREW_CONTINUUM_REGIONS.forEach((_, r) => {
    const median = manifest.regionMedians[r], region = manifest.splat.regions[r];
    table.set(median ? [...median, 1] : [0.5, 0.5, 0.5, 0], r * 4);
    table.set([...(region.mean ?? [0, 0, 0]), region.share], (CREW_CONTINUUM_REGIONS.length + r) * 4);
  });
  const spheres = manifest.rig?.spheres;
  const el = spheres?.[CREW_SLOT.FACIAL_L_Eye], er = spheres?.[CREW_SLOT.FACIAL_R_Eye];
  const female = manifest.sex === 'female';
  const hasEyes = Boolean(el && er && el[3] >= 0 && er[3] >= 0);
  const eyeY = hasEyes ? 0.5 * (el[1] + er[1]) : (female ? 1.578 : 1.646);
  // Real 3D spherical eyeballs (scripts/add-crew-eyeballs.py & scripts/bake-crew-meshes.py) signal via w = -1.0
  // so js/wgsl/crew-continuum.js runs full live gaze, blinking, wet cornea, catchlight, and tear-duct meniscus!
  const eyeMinZ = manifest.has3DEyeballs ? -1.0 : (hasEyes ? 0.5 * (el[2] + er[2]) - 0.048 : (female ? 0.032 : 0.046));
  const crownY = head?.crownY ?? (hasEyes ? eyeY + 0.122 : (female ? 1.705 : 1.768));
  const midZ = head?.midZ ?? (hasEyes ? 0.5 * (el[2] + er[2]) - 0.088 : (female ? -0.027 : 0.021));
  table.set([crownY, midZ, eyeY, eyeMinZ], (CREW_CONTINUUM_REGIONS.length * 2) * 4);
  return table;
}

export function validateCrewContinuumManifest(manifest) {
  if (manifest?.format !== CREW_CONTINUUM_FORMAT || manifest.version !== CREW_CONTINUUM_VERSION) throw Error('Invalid crew continuum manifest: rebake it');
  const garment = CREW_CONTINUUM_GARMENTS.find((g) => g.id === manifest.id);
  if (!garment && !CREW_CONTINUUM_BODIES.some((b) => b.id === manifest.id)) throw Error(`Unknown crew continuum body: ${manifest.id}`);
  if (garment && (manifest.wearer !== garment.wearer || manifest.kind !== garment.kind)) throw Error(`Crew continuum garment is not cut for its wearer: ${manifest.id}`);
  const { atlas, rig, clusters, chain, splat, texture, files } = manifest;
  if (!(atlas?.words > CONTINUUM_HEADER_WORDS) || atlas.bytes !== atlas.words * 4 || files?.['atlas.bin']?.bytes !== atlas.bytes) throw Error(`Crew continuum atlas is malformed: ${manifest.id}`);
  if (!(clusters?.count > 0) || !(chain?.baseTriangles >= 4) || !(chain.steps >= 1 && chain.steps < CONTINUUM_NEVER)) throw Error(`Crew continuum body is incomplete: ${manifest.id}`);
  if (rig?.joints !== CREW_JOINT_COUNT || !(rig.slack >= 0) || rig.spheres?.length !== CREW_JOINT_COUNT || rig.spheres.some((s) => s?.length !== 4)) throw Error(`Crew continuum rig is malformed: ${manifest.id}`);
  if (!splat || splat.centre?.length !== 3 || !(splat.rx > 0) || !(splat.ry > 0) || splat.regions?.length !== CREW_CONTINUUM_REGIONS.length) throw Error(`Crew continuum splat is malformed: ${manifest.id}`);
  if (manifest.regionMedians?.length !== CREW_CONTINUUM_REGIONS.length) throw Error(`Crew continuum regions are malformed: ${manifest.id}`);
  if (!(texture?.width > 0) || !(texture.levels?.length > 0)) throw Error(`Crew continuum texture is malformed: ${manifest.id}`);
  for (const name of CREW_CONTINUUM_STREAMS) if (!files?.[name]?.gzip?.file || !/^[0-9a-f]{64}$/.test(files[name].sha256 ?? '')) throw Error(`Crew continuum stream missing: ${manifest.id} ${name}`);
  return manifest;
}
