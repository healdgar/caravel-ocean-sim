// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Meadow grass as blades made on the GPU each frame (js/meadow-grass.js for the CPU's part). No tile, patch or atlas:
// every blade is seeded from where it stands in the world, so the sward runs on unbroken and never repeats.
//
//   sow       The world's blades lie in a hierarchy of square cells (MEADOW_BLADE_LEVELS levels, each cell twice the
//             last's side), MEADOW_BLADE_CELL_BLADES to a cell, each at a jittered place in its eighth of the cell, so
//             every level is spread evenly over the ground. Each blade has a rank in [0, 1), level L holding the ranks
//             [4^-(L+1), 4^-L), so over all levels the ranks are even and a blade's rank says how few blades may be
//             drawn before it goes. The cells pass lists each level's cells about the eye that are in view and could
//             hold a blade kept; the sow pass makes each listed cell's blades and keeps those the eye needs.
//   keep      A blade is kept as long as the blades about it, drawn as they are drawn here, lay an optical depth over
//             the ground seen from the eye of at most MEADOW_BLADE_DEPTH (rule 3.4: a deterministic thinning by its
//             rank, the survivors widened to keep the cover). Drawn, no blade is narrower than CONTINUUM_MIN_PIXELS
//             or shorter on screen than CONTINUUM_SPLAT_PIXELS, at the scene's one pixel error: a blade seen end on
//             from above, or one far off, is drawn as a splat at its tip, a pixel or two of the sward where it stands
//             (meadowBladeFieldTop). Where the cover map thins the sward, blades go one by one by their rank. Whether
//             a blade is kept is decided at rest, so wind never makes one come or go; a blade near its rank's limit
//             narrows to nothing rather than vanishing.
//   wind      Each kept blade leans to its own side at rest and downwind as the meadow's wind field gusts over it,
//             with a flutter of its own; shot parts it, blast rings flatten it, craters bury it.
//   draw      Each blade is a curved strip that turns about its own stem to face the eye: six segments near, three
//             in the middle distance, one triangle far and as a splat. It is lit as its own leaf, facing the way its
//             rank's hash turned it: sun through the leaf from behind, sky and ground light, the gloss of its
//             cuticle, darker toward its foot where the sward shades it, lighter where a gust lays it over.
// Grass is never a target: shot passes through it.
import { FRAME_WGSL, ATMO_CORE_WGSL } from './common.js';
import { SHADOW_FRAME, LAND_CLOTH_SHADOW } from './shadows.js';
import { SKY_RENDER_FUNCS } from './sky.js';
import { CLOUD_SHADOW_BINDINGS } from './clouds.js';
import { CONTINUUM_CORE_WGSL } from '../continuum-core.js';
import { continuumGroundWGSL } from '../continuum-ground.js';
import { MEADOW_COMMON_WGSL } from './meadow-continuum.js';
import { RAIN_SURFACE_WGSL } from './rain-surface.js';
import { MEADOW_GROUND_MIX, MEADOW_LITTER_MIX, MEADOW_LITTERS, MEADOW_GROUND_EDGE_STEP, MEADOW_SHAPE } from '../meadow-crops.js';
import { STREET_FIELD_RANGE_M, STREET_FIELD_EDGE_M } from '../town-streets.js';

// Levels of the blades' hierarchy, blades a cell, the side of a finest cell (metres), and how many cells across each
// level's square about the eye.
export const MEADOW_BLADE_LEVELS = 12;
export const MEADOW_BLADE_CELL_BLADES = 64;
export const MEADOW_BLADE_CELL0 = 0.1875;
export const MEADOW_BLADE_GRID = 192;
// Blades a square metre where the sward grows fullest: every level's cells' blades together.
export const MEADOW_BLADE_DENSITY = (4 / 3) * MEADOW_BLADE_CELL_BLADES / (MEADOW_BLADE_CELL0 * MEADOW_BLADE_CELL0);
// The farthest (in metres, along either axis from the eye) a blade of any rank stays as dense as the finest level
// can hold: each level's square reaches (GRID / 2 - 1) of its cells, and the blades it holds are needed only within
// twice this of the level's cell size over the finest's.
export const MEADOW_BLADE_REACH = (MEADOW_BLADE_GRID / 2 - 1) * MEADOW_BLADE_CELL0 / 2;
// The optical depth the kept blades lay over the ground seen from the eye: e^-5, under one ground pixel in a hundred
// and fifty, shows through.
export const MEADOW_BLADE_DEPTH = 5.0;
// Where the sward is thinner than this seen from the eye with every blade drawn (looking down on it near), its
// blades are widened, at most MEADOW_BLADE_WIDEN times, to lay it.
export const MEADOW_BLADE_FILL = 3.0, MEADOW_BLADE_WIDEN = 2.0;
// Where the levels hold fewer blades than the depth wants, the kept are drawn broader, to at most this many pixels.
export const MEADOW_BLADE_BROADEST = 24.0;
// A splat's breadth, in splat lengths, and how many times broader still a short blade may be drawn when the far list
// is full.
export const MEADOW_BLADE_SPLAT_WIDE = 1.0, MEADOW_BLADE_SPLAT_BROADEST = 8.0;
// Segments of a blade in each of the three lists: near, middle and far (and splats); and how long on screen, in
// pixels, a blade is drawn in the finer two.
export const MEADOW_BLADE_SEGMENTS = Object.freeze([6, 3, 1]);
export const MEADOW_BLADE_LIST_PIXELS = Object.freeze([48, 12]);
// A blade's record: two vec4u (its foot, its reach to the tip, its width, how much larger it is drawn than it is, its
// bend, its seed and its look).
export const MEADOW_BLADE_RECORD_BYTES = 32;
// The cells pass's buffer: the cells listed, the sow pass's workgroups (x, y, z), then two words a cell from word 8.
export const MEADOW_BLADE_CELL_HEADER = 8;
// The sow pass's buffer: each list's drawIndirect record (4 words), then each list's count of blades it was given.
export const MEADOW_BLADE_DRAW_WORDS = 16;
// A pack's sward (js/meadow-grass.js packMeadowSward): its mixes (the meadow's three roles, the crops of worked
// ground and the litters under trees, js/meadow-crops.js) of at most MEADOW_SPECIES_MOST species in all.
export const MEADOW_MIXES = MEADOW_LITTER_MIX + MEADOW_LITTERS;
export const MEADOW_SPECIES_MOST = 96;
export const MEADOW_MIX_BYTES = 144, MEADOW_SPECIES_BYTES = 96;
export const MEADOW_SWARD_BYTES = MEADOW_MIXES * MEADOW_MIX_BYTES + 16 + MEADOW_SPECIES_MOST * MEADOW_SPECIES_BYTES;
// Concentric world-snapped basal turf/thatch floor grid drawn behind near/mid 3D blades so vertical angles never
// reveal bare terrain texture on dense meadows (zero tiles, zero discard; fades cleanly to 0 where grass is sparse).
export const MEADOW_THATCH_GRID = 72;
export const MEADOW_THATCH_VERTICES = MEADOW_THATCH_GRID * MEADOW_THATCH_GRID * 6;
// Litter is sown no farther than this (m): farther, it is the ground's own colour, and under the crowns unseen.
export const MEADOW_LITTER_REACH = 260;
// The optical depth litter is kept to, of the sward's: lying flat, a few layers hide the ground.
export const MEADOW_LITTER_DEPTH = 0.6;
// The per-frame uniform, MeadowBladeFrame: 4 vec4.
export const MEADOW_BLADE_FRAME_BYTES = 64;

const MEADOW_BLADE_TYPES_WGSL = /* wgsl */ `
const MEADOW_BLADE_LEVELS: u32 = ${MEADOW_BLADE_LEVELS}u;
const MEADOW_BLADE_CELL_BLADES: u32 = ${MEADOW_BLADE_CELL_BLADES}u;
const MEADOW_BLADE_CELL0: f32 = ${MEADOW_BLADE_CELL0.toFixed(6)};
const MEADOW_BLADE_GRID: i32 = ${MEADOW_BLADE_GRID};
const MEADOW_BLADE_DENSITY: f32 = ${MEADOW_BLADE_DENSITY.toFixed(3)};
const MEADOW_BLADE_FILL: f32 = ${MEADOW_BLADE_FILL.toFixed(3)};
const MEADOW_BLADE_WIDEN: f32 = ${MEADOW_BLADE_WIDEN.toFixed(3)};
const MEADOW_BLADE_BROADEST: f32 = ${MEADOW_BLADE_BROADEST.toFixed(3)};
const MEADOW_BLADE_SPLAT_WIDE: f32 = ${MEADOW_BLADE_SPLAT_WIDE.toFixed(3)};
const MEADOW_BLADE_SPLAT_BROADEST: f32 = ${MEADOW_BLADE_SPLAT_BROADEST.toFixed(3)};
const MEADOW_BLADE_CELL_HEADER: u32 = ${MEADOW_BLADE_CELL_HEADER}u;
const MEADOW_GROUND_MIX: u32 = ${MEADOW_GROUND_MIX}u;
const MEADOW_LITTER_MIX: u32 = ${MEADOW_LITTER_MIX}u;
const MEADOW_GROUND_EDGE_STEP: f32 = ${MEADOW_GROUND_EDGE_STEP.toFixed(4)};
const MEADOW_LITTER_REACH: f32 = ${MEADOW_LITTER_REACH.toFixed(1)};
const MEADOW_LITTER_DEPTH: f32 = ${MEADOW_LITTER_DEPTH.toFixed(3)};
const MEADOW_NO_MIX: u32 = 0xffffu;
// The shapes (js/meadow-crops.js MEADOW_SHAPE): from the oval on, a piece lies on the ground; a needle and a twig
// are round, the rest flat.
const MEADOW_SHAPE_LEAF: u32 = ${MEADOW_SHAPE.LEAF}u;
const MEADOW_SHAPE_OVAL: u32 = ${MEADOW_SHAPE.OVAL}u;
const MEADOW_SHAPE_LOBED: u32 = ${MEADOW_SHAPE.LOBED}u;
const MEADOW_SHAPE_PALMATE: u32 = ${MEADOW_SHAPE.PALMATE}u;
const MEADOW_SHAPE_LANCE: u32 = ${MEADOW_SHAPE.LANCE}u;
const MEADOW_SHAPE_NEEDLE: u32 = ${MEADOW_SHAPE.NEEDLE}u;
const MEADOW_SHAPE_TWIG: u32 = ${MEADOW_SHAPE.TWIG}u;
const MEADOW_SHAPE_STRAP: u32 = ${MEADOW_SHAPE.STRAP}u;
// A species: its colour at the foot (linear) and height (m); at the tip and width (m); its habit: where its share of
// its mix ends (the shares summed), how far it droops at rest (0 upright, 1 laid over), how stiff it is, the share
// bearing a head; then the shares dry and in flower, the height of its mix's top (m) and 1 if its mix is one of the
// meadow's, whose height its lushness sets; its head's colour and length (a share of the blade); and its
// form: how much its height varies from plant to plant, its shape, how far it curls or cups, how far up its stalk a
// broad leaf begins.
struct MeadowSpecies {
  foot: vec4f,
  tip: vec4f,
  habit: vec4f,
  extra: vec4f,
  head: vec4f,
  form: vec4f
};
// A mix: its first species, how many, the mix between its rows (MEADOW_NO_MIX for bare ground); its mean colour from
// above (linear) and how dense it grows (a share of the fullest); its rows (how far apart, m, 0 for none; the share
// of a row planted; a ploughed strip's width, m, 0 for none; the bare furrow between strips, m); its plants along a
// row (how far apart, m, 0 for none; the share planted) and the mean area a plant of it shows the eye (m²): standing,
// seen from the side, and lying, seen from above; its blades' mean colour at the foot and the share bearing a head,
// at the tip and the share in flower, their heads' and a head's length; the share dry.
struct MeadowMix {
  span: vec4u,
  look: vec4f,
  rows: vec4f,
  plants: vec4f,
  foot: vec4f,
  tip: vec4f,
  head: vec4f,
  more: vec4f,
  thatch: vec4f  // rgb linear seasonal woven basal turf/thatch colour, w = thatchStrength (1 closed turf, 0 sparse/bare)
};
// The pack's sward: its mixes (the meadow's three roles, the crops by MEADOW_GROUND_MIX + their code, the litters by
// MEADOW_LITTER_MIX + their kind), the colour of its flowers, its species.
struct MeadowSward {
  mixes: array<MeadowMix, ${MEADOW_MIXES}>,
  flower: vec4f,
  species: array<MeadowSpecies, ${MEADOW_SPECIES_MOST}>
};
struct MeadowBladeFrame {
  sizes: vec4f,  // the narrowest a blade is drawn and the shortest (pixels), the optical depth kept, the reach (m)
  scene: vec4f,  // the farthest a blade is drawn (m; 0 for no limit), 0, 0, 0
  room: vec4u,   // the blades each list holds, the cells the cells pass may list
  more: vec4u    // 1 when the shot and craters are worth reading, 0, 0, 0
};
fn meadowBladeShift() -> vec3f { return vec3f(nearTerrain.grid.y, 0.0, nearTerrain.grid.z); }
// The height of the drawn continuum ground at a local (unshifted) point (js/continuum-ground.js).
fn meadowBladeDrawnGround(localXZ: vec2f) -> f32 {
  return meadowGroundY(localXZ, cfg.domain, elevation) + continuumGroundLift(localXZ + meadowBladeShift().xz);
}
fn meadowBladeFocal() -> f32 { return F.screen.y / max(2.0 * length(F.camUp.xyz), 1e-4); }
fn meadowBladeUnit(h: u32) -> f32 { return f32(h >> 8u) * (1.0 / 16777216.0); }
// Smooth noise over the lattice (0 to 1), at a point already scaled.
fn meadowBladeNoise(q: vec2f) -> f32 {
  let c = vec2i(floor(q));
  let f = fract(q);
  let u = f * f * (3.0 - 2.0 * f);
  let a = mix(meadowBladeLattice(c), meadowBladeLattice(c + vec2i(1, 0)), u.x);
  let b = mix(meadowBladeLattice(c + vec2i(0, 1)), meadowBladeLattice(c + vec2i(1, 1)), u.x);
  return mix(a, b, u.y);
}
// Where the cover map is read for a point (local metres): moved a little, so a meadow's edge wanders as a sward's
// does instead of following the map's texels.
fn meadowBladeWarp(p: vec2f) -> vec2f {
  let coarse = vec2f(meadowBladeNoise(p * (1.0 / 3.5)), meadowBladeNoise(p * (1.0 / 3.5) + vec2f(31.7, 11.3))) - 0.5;
  let fine = vec2f(meadowBladeNoise(p * (1.0 / 1.1) + vec2f(7.1, 53.9)), meadowBladeNoise(p * (1.0 / 1.1) + vec2f(91.3, 2.7))) - 0.5;
  return coarse * 4.6 + fine * 1.3;
}
// High-resolution roaming town-street SDF cutout (0.78 m/texel, matching js/wgsl/terrain.js TERRAIN_TOWN_WAYS_BLOCK 1:1)
// so roads, streets, lanes, and paved plazas stay crisp and clear of grass, crops, and basal thatch on desktop & mobile.
fn meadowBladeWayKeep(at: vec2f) -> f32 {
  if (townWindow.z <= 0.0) { return 1.0; }
  let worldXZ = at + meadowBladeShift().xz;
  let townUV = (worldXZ - townWindow.xy) / townWindow.z + 0.5;
  if (any(townUV <= vec2f(0.0)) || any(townUV >= vec2f(1.0))) { return 1.0; }
  let way = textureSampleLevel(townField, landSampler, townUV, 0.0).rg;
  if (way.r >= 0.52) { return 1.0; }
  let edgeM = way.r * ${STREET_FIELD_RANGE_M.toFixed(1)} - ${STREET_FIELD_EDGE_M.toFixed(1)};
  return smoothstep(0.10, 0.65, edgeM);
}
// Warp-safe cover sample: damps edge-wander near carved roads, lanes, plazas, rivers, and buildings so warp never
// drags crops or grass back across a cleared carriageway, then applies exact 0.78 m townField way clearing.
fn meadowCoverSafe(at: vec2f) -> vec4f {
  let raw = meadowCoverAt(at);
  let warpScale = smoothstep(0.05, 0.72, raw.r);
  var warped = meadowCoverAt(at + meadowBladeWarp(at) * warpScale);
  warped.r = min(warped.r, raw.r) * meadowBladeWayKeep(at);
  return warped;
}
// Where a meadow's flowers grow: in drifts some metres across, between them none (0 to 1, local metres).
fn meadowBladeLattice(c: vec2i) -> f32 {
  return meadowBladeUnit(continuumHash((bitcast<u32>(c.x) * 0x27d4eb2du) ^ continuumHash(bitcast<u32>(c.y) * 0x165667b1u + 0x9e3779b9u)));
}
fn meadowBladeDrift(p: vec2f) -> f32 {
  let sum = meadowBladeNoise(p * (1.0 / 11.0)) * 0.65 + meadowBladeNoise(p * (2.7 / 11.0) + vec2f(17.3, 5.1)) * 0.35;
  return smoothstep(0.58, 0.86, sum) * 2.4;
}
// The ground map at a point (local metres, js/meadow-crops.js): its furlong's crop and the kind of its litter, at the
// nearest texel; how far inside its furlong it lies (m), read smoothly, so that a crop ends where its furlong does;
// the way its strips run; how thick its litter lies, read smoothly.
struct MeadowGround {
  code: u32,
  slot: u32,
  edge: f32,
  heading: f32,
  litter: f32
};
fn meadowGroundAt(at: vec2f) -> MeadowGround {
  let size = textureDimensions(meadowGround);
  let uv = meadowDomainUV(at);
  let nearest = textureLoad(meadowGround, min(vec2u(uv * vec2f(size)), size - 1u), 0);
  let soft = textureSampleLevel(meadowGround, landSampler, uv, 0.0);
  let r = u32(round(nearest.r * 255.0));
  return MeadowGround(r & 15u, r >> 4u, soft.g * 255.0 * MEADOW_GROUND_EDGE_STEP, nearest.b * 3.14159265, soft.a);
}
// A furlong's crop code is read at the nearest texel, which stairs along a diagonal side; its distance inside the
// furlong (edge) is read smoothly. Beyond half a texel diagonal plus the headland width, the nearest texel is always
// inside the furlong, so the crop starts cleanly on the smooth edge line and never on the texel grid.
fn meadowCropHeadland() -> f32 {
  let texel = cfg.domain.z / f32(textureDimensions(meadowGround).x);
  return 0.71 * texel + 0.6;
}
fn meadowCropCode(ground: MeadowGround) -> u32 {
  return select(0u, ground.code, ground.code != 0u && ground.edge >= meadowCropHeadland());
}
// What grows at a point: the mix a blade there is of (picked by its two hashes) and how much of the fullest sward
// grows there in all. Litter lies over whatever grows. A furlong's crop grows where the cover lets the ground be
// sown (not on the roads and yards carved from it) inside its smooth headland, a ploughed strip's furrow bare, between
// its rows and plants its 'between'; elsewhere the meadow's mixes by the cover's role.
struct MeadowChoice {
  mix: u32,
  amount: f32
};
// How much of the fullest sward grows at a point, before its rows and furrows.
fn meadowBladeAmount(cover: vec4f, ground: MeadowGround) -> f32 {
  let open = select(smoothstep(0.06, 0.55, cover.r), smoothstep(0.02, 0.2, cover.r), meadowCropCode(ground) != 0u);
  return min(1.0, open * (1.0 - 0.7 * ground.litter) + ground.litter);
}
// A row crop's plant (a vine at its stake, a stalk of maize) stands about the middle of its place along its row, a
// little off it and a little larger or smaller than its neighbours by its own lot, its foot an oval of the area the
// row's planted share and the plant's share of its place give it: the crop covers its ground as a lattice of
// rectangles did, plant by plant. Each oval keeps within its place. 'p' is across the rows and along them.
fn meadowPlantOval(cell: vec2i, m: MeadowMix) -> vec4f { // its middle (across, along) and its half-widths
  let h = meadowHash2(cell);
  let lot = vec3f(f32(h & 1023u), f32((h >> 10u) & 1023u), f32((h >> 20u) & 1023u)) / 1023.0;
  let place = vec2f(m.rows.x, m.plants.x);
  let semi = min(0.5641896 * vec2f(m.rows.y, m.plants.y) * place * (0.88 + 0.24 * lot.z), 0.5 * place); // 0.5641896 = 1 / sqrt(pi): an oval of the rectangle's area
  return vec4f((vec2f(cell) + 0.5 + (lot.xy - 0.5) * vec2f(0.3, 1.2) * (0.5 - semi / place)) * place, semi);
}
// How much of a footprint 'span' metres wide about 'p' sees a plant: the ground there is hidden where the line of sight,
// falling 'lean' further over the ground (across, along) as it passes down through the crop, meets a plant's oval on
// the way. A plant of this place, or of the one the line of sight ends over, or between.
fn meadowPlantSeen(p: vec2f, lean: vec2f, span: f32, m: MeadowMix) -> f32 {
  let place = vec2f(m.rows.x, m.plants.x);
  var seen = 0.0;
  for (var k = 0; k < 3; k++) {
    let o = meadowPlantOval(vec2i(floor((p + lean * 0.5 * f32(k)) / place)), m);
    let a = (p - o.xy) / o.zw;
    let d = lean / o.zw;
    let t = clamp(-dot(a, d) / max(dot(d, d), 1e-8), 0.0, 1.0);
    let edge = (length(a + d * t) - 1.0) * min(o.z, o.w); // metres outside the oval, nearly
    seen = max(seen, clamp(0.5 - edge / max(span, 1e-4), 0.0, 1.0));
  }
  return seen;
}
fn meadowBladeChoose(at: vec2f, cover: vec4f, ground: MeadowGround, pickLitter: f32, pickMix: f32) -> MeadowChoice {
  let crop = meadowCropCode(ground);
  let amount = meadowBladeAmount(cover, ground);
  if (amount <= 0.0) { return MeadowChoice(0u, 0.0); }
  if (pickLitter * amount < ground.litter) { return MeadowChoice(MEADOW_LITTER_MIX + ground.slot, amount); }
  if (crop == 0u) {
    let w = meadowMixWeights(cover.g, at);
    return MeadowChoice(select(select(2u, 1u, (pickMix < w.x + w.y)), 0u, (pickMix < w.x)), amount);
  }
  var mixAt = MEADOW_GROUND_MIX + crop;
  let m = sward.mixes[mixAt];
  let along = vec2f(cos(ground.heading), sin(ground.heading));
  let across = dot(at, vec2f(-along.y, along.x));
  var effAmount = amount;
  if (m.rows.z > 0.0) {
    // Organic ox-plough meander & grassy verge spill so furlong drainage swales read as natural shallow depressions,
    // never harsh bare gravel trenches cutting across coastal rock or pasture.
    let furrowWobble = (meadowBladeNoise(at * 0.08 + vec2f(3.1, -5.7)) - 0.5) * 0.68
                     + (meadowBladeNoise(at * 0.48 + vec2f(-9.4, 4.2)) - 0.5) * 0.22;
    let furrowWidth = m.rows.w * (0.45 + 0.65 * meadowBladeNoise(at * 0.29 + vec2f(17.2, 6.4)));
    let inFurrow = fract((across + furrowWobble) / m.rows.z) * m.rows.z < furrowWidth;
    if (inFurrow) {
      let vergeGrass = meadowBladeNoise(at * 1.45 + vec2f(-4.3, 11.7));
      if (vergeGrass < 0.42) { return MeadowChoice(0u, 0.0); }
      effAmount *= 0.36;
    }
  }
  if (m.rows.x > 0.0) {
    // Soft organic wheel-rut / hoed-earth wobble on continuous grass-strip edges (such as vineyard alleys) so
    // bare soil meets alley grass naturally instead of a ruler-straight border.
    let edgeNoise = (meadowBladeNoise(at * 0.55) - 0.5) * 0.24 + (meadowBladeNoise(at * 1.9 + vec2f(7.3, 13.1)) - 0.5) * 0.14;
    let acrossJitter = select(select(0.0, edgeNoise * 0.32, m.plants.x < 0.0), edgeNoise, m.plants.x == 0.0);
    var planted = abs(fract(across / m.rows.x) - 0.5) * 2.0 < m.rows.y + acrossJitter;
    if (m.plants.x > 0.0) {
      planted = meadowPlantSeen(vec2f(across, dot(at, along)), vec2f(0.0), 0.0, m) >= 0.5;
    } else if (m.plants.x < 0.0) {
      // Segmented rectangular kitchen-garden beds broken along the row by bare loamy cross-paths.
      let bedPeriod = -m.plants.x;
      let bedJitter = (meadowBladeNoise(at * 0.85 + vec2f(11.3, 5.7)) - 0.5) * 0.06;
      planted = planted && (abs(fract(dot(at, along) / bedPeriod) - 0.5) * 2.0 < m.plants.y + bedJitter);
    }
    if (!planted) {
      if (m.span.z == MEADOW_NO_MIX) { return MeadowChoice(0u, 0.0); }
      mixAt = MEADOW_GROUND_MIX + m.span.z;
    }
  }
  return MeadowChoice(mixAt, effAmount);
}
// A species' shape: from the oval on it lies on the ground; a needle and a twig are round.
fn meadowShapeOf(sp: MeadowSpecies) -> u32 { return u32(sp.form.y + 0.5); }
`;

// ------------------------------------------------------------------------------------------------- sow
export function meadowBladesComputeWGSL() {
  return FRAME_WGSL + RAIN_SURFACE_WGSL + CONTINUUM_CORE_WGSL + continuumGroundWGSL(0, 13) + MEADOW_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> cfg: MeadowCfg;
@group(0) @binding(2) var<uniform> nearTerrain: MeadowNearDomain;
@group(0) @binding(3) var elevation: texture_2d<f32>;
@group(0) @binding(4) var meadowCover: texture_2d<f32>;
@group(0) @binding(5) var<uniform> sward: MeadowSward;
@group(0) @binding(6) var<storage, read_write> bladesNear: array<vec4u>;
@group(0) @binding(7) var<storage, read_write> bladeDraws: array<atomic<u32>>;
@group(0) @binding(8) var<storage, read_write> bladeCells: array<atomic<u32>>;
@group(0) @binding(9) var<uniform> wakes: MeadowWakeFrame;
@group(0) @binding(10) var landCraterLookup: texture_2d<i32>;
@group(0) @binding(11) var landCraterField: texture_2d_array<f32>;
@group(0) @binding(12) var landSampler: sampler;
@group(0) @binding(14) var<uniform> bladeFrame: MeadowBladeFrame;
@group(0) @binding(15) var<storage, read> bladeCellsRead: array<u32>;
@group(0) @binding(16) var<storage, read_write> bladesMiddle: array<vec4u>;
@group(0) @binding(17) var<storage, read_write> bladesFar: array<vec4u>;
@group(0) @binding(18) var meadowGround: texture_2d<f32>;
@group(0) @binding(19) var townField: texture_2d<f32>;
@group(0) @binding(20) var<uniform> townWindow: vec4f;
` + MEADOW_BLADE_TYPES_WGSL + /* wgsl */ `
fn meadowBladeSegments(list: u32) -> u32 { return select(select(${MEADOW_BLADE_SEGMENTS[2]}u, ${MEADOW_BLADE_SEGMENTS[1]}u, (list == 1u)), ${MEADOW_BLADE_SEGMENTS[0]}u, (list == 0u)); }
fn meadowBladeEye() -> vec3f { return F.camPos.xyz - meadowBladeShift(); }
fn meadowBladeCellSize(level: u32) -> f32 { return ldexp(MEADOW_BLADE_CELL0, i32(level)); }
// The ranks a level holds: [4^-(L+1), 4^-L), the coarsest down to 0.
fn meadowBladeRankLow(level: u32) -> f32 { return select(ldexp(1.0, -2 * i32(level + 1u)), 0.0, level + 1u >= MEADOW_BLADE_LEVELS); }
fn meadowBladeRankHigh(level: u32) -> f32 { return ldexp(1.0, -2 * i32(level)); }
// The first cell of a level's square about the eye.
fn meadowBladeGridFirst(level: u32) -> vec2i {
  return vec2i(floor(meadowBladeEye().xz / meadowBladeCellSize(level))) - vec2i(MEADOW_BLADE_GRID / 2);
}
// The most of the field's blades that may be kept 'away' metres from the eye along either axis: what the levels'
// squares hold.
fn meadowBladeCap(away: f32) -> f32 { let r = bladeFrame.sizes.w / max(away, 1e-3); return min(1.0, r * r); }
// A sphere about the eye (its centre relative to the eye, in the frame's world) is in the view's frustum.
fn meadowBladeInView(centre: vec3f, radius: f32) -> bool {
  let z = dot(centre, F.camFwd.xyz);
  if (z < -radius) { return false; }
  let tx = length(F.camRight.xyz);
  let ty = length(F.camUp.xyz);
  let x = dot(centre, F.camRight.xyz) / max(tx, 1e-6);
  let y = dot(centre, F.camUp.xyz) / max(ty, 1e-6);
  if (abs(x) > z * tx + radius * sqrt(1.0 + tx * tx)) { return false; }
  return abs(y) <= z * ty + radius * sqrt(1.0 + ty * ty);
}

@compute @workgroup_size(16) fn meadowBladeReset(@builtin(local_invocation_index) i: u32) {
  // Word 15, the splats' breadth, is carried from frame to frame.
  if (i < 15u) { atomicStore(&bladeDraws[i], 0u); }
  if (i < MEADOW_BLADE_CELL_HEADER) { atomicStore(&bladeCells[i], 0u); }
}

// Each level's cells about the eye that lie in the region, in view and near enough to hold a blade kept, listed.
@compute @workgroup_size(64) fn meadowBladeCells(@builtin(global_invocation_id) id: vec3u) {
  let level = id.y;
  let across = u32(MEADOW_BLADE_GRID);
  if (id.x >= across * across || level >= MEADOW_BLADE_LEVELS) { return; }
  let side = meadowBladeCellSize(level);
  let cell = meadowBladeGridFirst(level) + vec2i(i32(id.x % across), i32(id.x / across));
  let lo = vec2f(cell) * side;
  let hi = lo + vec2f(side);
  let half = cfg.domain.z * 0.5;
  if (hi.x < cfg.domain.x - half || lo.x > cfg.domain.x + half || hi.y < cfg.domain.y - half || lo.y > cfg.domain.y + half) { return; }
  let eye = meadowBladeEye();
  let off = max(max(lo - eye.xz, eye.xz - hi), vec2f(0.0));
  if (meadowBladeRankLow(level) >= meadowBladeCap(max(off.x, off.y))) { return; }
  let most = bladeFrame.scene.x;
  if (most > 0.0 && length(off) > most) { return; }
  let mid = (lo + hi) * 0.5;
  let ground = meadowBladeDrawnGround(mid);
  let centre = earthCurve(vec3f(mid.x, ground + 0.6, mid.y) + meadowBladeShift() - F.camPos.xyz, F.camPos.y);
  if (!meadowBladeInView(centre, side * 1.25 + 3.0)) { return; }
  let slot = atomicAdd(&bladeCells[0], 1u);
  if (slot >= bladeFrame.room.w) { return; }
  atomicStore(&bladeCells[MEADOW_BLADE_CELL_HEADER + 2u * slot], bitcast<u32>(cell.x));
  atomicStore(&bladeCells[MEADOW_BLADE_CELL_HEADER + 2u * slot + 1u], (level << 24u) | (bitcast<u32>(cell.y) & 0xFFFFFFu));
}

// The sow pass's workgroups, a listed cell each, as many rows of 65535 as it takes.
@compute @workgroup_size(1) fn meadowBladeArgs() {
  let n = min(atomicLoad(&bladeCells[0]), bladeFrame.room.w);
  atomicStore(&bladeCells[1], min(n, 65535u));
  atomicStore(&bladeCells[2], max((n + 65534u) / 65535u, 1u));
  atomicStore(&bladeCells[3], 1u);
  // The splats' breadth the last frame left, for the sow pass to read.
  atomicStore(&bladeCells[4], atomicLoad(&bladeDraws[15]));
}

// One blade of a listed cell: made, kept or not, leaned by the wind and written to its list.
fn meadowBladeSowOne(cell: vec2i, level: u32, lane: u32) {
  let side = meadowBladeCellSize(level);
  var h = continuumHash((bitcast<u32>(cell.x) * 0x8da6b343u) ^ continuumHash((bitcast<u32>(cell.y) * 0xd8163841u) ^ (level * 0xcb1ab31fu + lane * 0x9e3779b9u)));
  let seed = h;
  h = continuumHash(h + 0x68e31da4u); let jx = meadowBladeUnit(h);
  h = continuumHash(h + 0xb5297a4du); let jz = meadowBladeUnit(h);
  h = continuumHash(h + 0x1b56c4e9u); let rank = mix(meadowBladeRankLow(level), meadowBladeRankHigh(level), meadowBladeUnit(h));
  let sub = vec2f(f32(lane % 8u), f32(lane / 8u));
  // Botanical tiller-tuft clumping across near & mid levels (<= 3, ~70 m): group 2x2 subcells around shared tuft
  // crowns with coherent dominant species, stature & phenology so meadows show real botanical clumps instead of salt-and-pepper noise.
  var localPos = (sub + vec2f(jx, jz)) / 8.0;
  var tuftTurnBias = 0.0;
  var hasTuftBias = false;
  var tuftHash = 0u;
  if (level <= 3u) {
    let tuftIdx = vec2u((lane % 8u) >> 1u, (lane / 8u) >> 1u);
    let ht = continuumHash((bitcast<u32>(cell.x) * 0x517cc1b7u) ^ continuumHash((bitcast<u32>(cell.y) * 0x27220a95u) ^ (level * 0x9e3779b9u + tuftIdx.x + tuftIdx.y * 4u)));
    tuftHash = ht;
    let tc = (vec2f(tuftIdx) + vec2f(0.18 + 0.64 * meadowBladeUnit(ht), 0.18 + 0.64 * meadowBladeUnit(continuumHash(ht + 17u)))) / 4.0;
    let radial = localPos - tc;
    let pull = select(0.42, 0.28, level == 3u);
    localPos = mix(localPos, tc, pull);
    if (dot(radial, radial) > 1e-8) {
      tuftTurnBias = atan2(radial.y, radial.x);
      hasTuftBias = true;
    }
  }
  let at = (vec2f(cell) + localPos) * side;
  let eye = meadowBladeEye();
  let cap = meadowBladeCap(max(abs(at.x - eye.x), abs(at.y - eye.z)));
  if (rank >= cap) { return; }
  let uv = (at - cfg.domain.xy) / cfg.domain.z + 0.5;
  if (any((uv < vec2f(0.0))) || any((uv > vec2f(1.0)))) { return; }
  let cover = meadowCoverSafe(at);
  // Its mix, by what grows here (the meadow, a furlong's crop or the litter under a tree), and its species, by the
  // mix's shares.
  let lies = meadowGroundAt(at);
  h = continuumHash(h + 0x2f1c3a7bu); let pickMix = meadowBladeUnit(h);
  h = continuumHash(h + 0x51ed270bu); let pickLitter = meadowBladeUnit(h);
  let choice = meadowBladeChoose(at, cover, lies, pickLitter, pickMix);
  if (rank >= cap * choice.amount) { return; }
  let mixAt = choice.mix;
  let mixOf = sward.mixes[mixAt];
  let litter = mixAt >= MEADOW_LITTER_MIX;
  var grows = choice.amount * mixOf.look.w;
  if (litter) { grows *= 1.0 - smoothstep(0.55 * MEADOW_LITTER_REACH, MEADOW_LITTER_REACH, distance(at, eye.xz)); }
  if (rank >= cap * grows) { return; }
  h = continuumHash(h + 0x7a2e91c5u);
  let ownSpeciesU = meadowBladeUnit(h);
  // 72% tuft-coherent species picking inside clumped rosettes so wildflowers, wild oats, and fescue form natural patches.
  let tuftSpeciesU = meadowBladeUnit(continuumHash(tuftHash + 0x3c6ef372u));
  let tuftKeep = select(false, meadowBladeUnit(continuumHash(h + 0x13u)) < 0.72, hasTuftBias);
  let pickSpecies = select(ownSpeciesU, tuftSpeciesU, tuftKeep);
  let span = mixOf.span;
  var species = span.x;
  for (var k = 0u; k + 1u < span.y; k++) {
    if (pickSpecies < sward.species[span.x + k].habit.x) { break; }
    species = span.x + k + 1u;
  }
  let sp = sward.species[species];
  let shape = meadowShapeOf(sp);
  let lying = shape >= MEADOW_SHAPE_OVAL;
  var ground = meadowBladeDrawnGround(at);
  if (ground < cfg.domain.w) { return; }
  h = continuumHash(h + 0x4c8a5f13u);
  let rawTall = meadowBladeUnit(h);
  let tuftTall = meadowBladeUnit(continuumHash(tuftHash + 0x7f4a7c15u));
  let tall = select(rawTall, mix(rawTall, tuftTall, 0.42), hasTuftBias);
  h = continuumHash(h + 0x93d1e8b7u); let broad = meadowBladeUnit(h);
  h = continuumHash(h + 0x5e0f6a21u);
  let turn = select(meadowBladeUnit(h) * 6.2831853, tuftTurnBias + (meadowBladeUnit(h) - 0.5) * 1.45, hasTuftBias);
  h = continuumHash(h + 0xa7c34d09u); let droopShare = meadowBladeUnit(h);
  var height = sp.foot.w * (1.0 - sp.form.x + 2.0 * sp.form.x * tall);
  if (!lying) { height *= meadowWorldBillow(at).x; }
  if (mixAt < MEADOW_GROUND_MIX + 1u) { height *= 0.62 + 0.55 * cover.b; }
  let width = sp.tip.w * (0.78 + 0.44 * broad);
  // At rest it droops toward its own side; lax prostrate basal rosette leaves (habit.y > 0.75) arch out low and broad
  // so vertical overhead views see crossing foliage rather than foreshortened vertical pinpoints.
  let prostrate = smoothstep(0.72, 0.90, sp.habit.y);
  let droopMag = sp.habit.y * mix(0.42, 0.92, prostrate) * (0.62 + 0.72 * droopShare);
  let droop = vec2f(cos(turn), sin(turn)) * min(droopMag, 0.94);
  if (lying) { ground += 0.004 + 0.022 * droopShare; }

  // Kept or not, at rest: as long as the blades about it, drawn as they are drawn, lay no more than the depth kept.
  let shift = meadowBladeShift();
  let restLean = droop * height;
  let restRise = sqrt(max(height * height - dot(restLean, restLean), 0.04 * height * height));
  let restStem = select(vec3f(restLean.x, restRise, restLean.y), vec3f(cos(turn), 0.0, sin(turn)) * height, lying);
  let root = vec3f(at.x, ground, at.y) + shift;
  // Under the snow lying there a blade is buried, and what lies on the ground with it (js/wgsl/snow-surface.js): cut
  // here, never discarded where it is drawn.
  if (snowGroundDepth(root) > select(0.92 * height, 0.01, lying)) { return; }
  let toMid = root + restStem * 0.5 - F.camPos.xyz;
  let dist = max(length(toMid), CONTINUUM_NEAREST);
  let perMetre = meadowBladeFocal() / dist;
  if (!meadowBladeInView(earthCurve(toMid, F.camPos.y), max(height * 0.75 + 0.1, bladeFrame.sizes.y / max(perMetre, 1e-4)))) { return; }
  let view = toMid / dist;
  let lenPx = length(restStem - view * dot(restStem, view)) * perMetre;
  // How squarely the eye sees the ground here: the ground's own slope, not flat ground's. A hillside facing the eye
  // shows it many more square metres of sward to a pixel than flat ground seen as low would.
  let groundRise = meadowGroundSlope(at, cfg.domain, elevation);
  let groundSeen = abs(dot(view, normalize(vec3f(-groundRise.x, 1.0, -groundRise.y))));
  // A flat piece on the ground shows the eye its area foreshortened by the slant it is seen at: drawn as long as it
  // shows, as broad as makes that area. A round one, and a standing blade, is as broad as it is from every side.
  let flatShape = lying && shape != MEADOW_SHAPE_NEEDLE && shape != MEADOW_SHAPE_TWIG;
  var widthPx = width * perMetre;
  if (flatShape) { widthPx = min(widthPx, width * height * groundSeen * perMetre * perMetre / max(lenPx, 1e-4)); }
  let least = bladeFrame.sizes.x;
  let splat = bladeFrame.sizes.y;
  var drawnLen = max(lenPx, splat);
  var drawnWidth = max(max(widthPx, least), splat - lenPx);
  // A splat is drawn as broad as it is long, a speck of the sward; its colour is the sward's under each of its pixels.
  // It and every short blade are drawn broader, and fewer laid, only when the far list was full: they too show the
  // sward's colour, not their own. Even when the scene budget scales splat above the middle-list threshold, collapsed
  // splats (lenPx <= splat) stay in the 1-segment far list so budget pressure reduces rather than triples triangles.
  let isFarBlade = lenPx <= splat || drawnLen <= ${MEADOW_BLADE_LIST_PIXELS[1].toFixed(1)};
  drawnWidth = max(drawnWidth, splat * MEADOW_BLADE_SPLAT_WIDE * clamp(1.0 - lenPx / splat, 0.0, 1.0));
  if (isFarBlade) { drawnWidth *= clamp(bitcast<f32>(bladeCellsRead[4]), 1.0, MEADOW_BLADE_SPLAT_BROADEST); }
  // The blades a pixel's ground holds, the ground seen at a slant, and the depth they lay drawn so.
  // A row crop or stripped furlong only sows blades on its planted share (meadowBladeChoose), so scale ground density
  // by that share; far splats still carve furrows and alleys pixel by pixel via meadowBladeRowShare.
  var rowCover = 1.0;
  if (mixAt >= MEADOW_GROUND_MIX && mixAt < MEADOW_LITTER_MIX) {
    if (mixOf.rows.z > 0.0) { rowCover *= clamp(1.0 - mixOf.rows.w / mixOf.rows.z, 0.1, 1.0); }
    if (mixOf.rows.x > 0.0 && mixOf.span.z == MEADOW_NO_MIX) {
      rowCover *= clamp(mixOf.rows.y, 0.1, 1.0);
      if (mixOf.plants.x != 0.0) { rowCover *= clamp(mixOf.plants.y, 0.1, 1.0); }
    }
  }
  let slant = max(groundSeen, 0.03);
  let perPixel = MEADOW_BLADE_DENSITY * grows * rowCover / (perMetre * perMetre * slant);
  // A broad leaf on its stalk hides the ground only with its leaf.
  let leafy = select(0.55, 0.62 * (1.0 - sp.form.w) + 0.08 * sp.form.w, shape == MEADOW_SHAPE_LEAF);
  let laid = perPixel * drawnLen * drawnWidth * leafy;
  let depth = bladeFrame.sizes.z * select(1.0, MEADOW_LITTER_DEPTH, lying);
  var keep = min(1.0, depth / max(laid, 1e-6));
  if (keep > cap) {
    // More are wanted than the levels hold this far out: the kept are drawn the larger, no taller than they stand
    // upright (a blade never rises above the sward), the rest of it in breadth.
    let grow = keep / cap;
    let upright = max(height * perMetre * sqrt(max(1.0 - view.y * view.y, 0.0)), drawnLen);
    let longer = clamp(upright / drawnLen, 1.0, sqrt(grow));
    drawnLen *= longer;
    drawnWidth = min(drawnWidth * grow / longer, max(drawnWidth, MEADOW_BLADE_BROADEST));
    keep = cap;
  } else if (laid < MEADOW_BLADE_FILL) {
    drawnWidth *= min(MEADOW_BLADE_FILL / max(laid, 1e-4), MEADOW_BLADE_WIDEN);
  }
  let most = bladeFrame.scene.x;
  if (most > 0.0) { keep *= 1.0 - smoothstep(most * 0.8, most, dist); }
  let limit = keep * grows;
  if (rank >= limit) { return; }
  // Near its rank's limit a blade narrows to nothing.
  drawnWidth *= clamp((limit - rank) / (0.2 * limit), 0.0, 1.0);

  // The wind: a lean downwind as the gusts roll over it, and a flutter of its own. What lies on the ground lies still.
  var bend = 0.0;
  var lean = vec2f(0.0);
  var singe = 0.0;
  if (!lying) {
  let time = F.camPos.w;
  let wind = meadowWindField(at, time, F.windP[0]);
  let windDir = meadowWindDirection();
  let crossWind = vec2f(-windDir.y, windDir.x);
  let speed = max(F.windP[0].z, 0.0);
  let curl = meadowWindCurl(at, time, windDir, speed);
  let stiffness = 9.5 / (clamp(sp.habit.z, 3.0, 22.0) + 4.5);
  // The gust's own shape (0 to 1), the field having scaled it by the wind's speed; the speed then says how far.
  // Gusts come in billows, not rows: the bands swell and fade under patches carried downwind with them.
  let carried = at - windDir * (time * max(speed, 0.8) * 0.9);
  let billow = meadowBladeNoise(carried * (1.0 / 19.0)) * 0.62 + meadowBladeNoise(carried * (1.0 / 6.5) + vec2f(13.1, 71.7)) * 0.38;
  let band = clamp(wind.x / max(smoothstep(0.35, 9.5, speed), 0.05) * mix(0.25, 1.75, billow), 0.0, 1.0);
  let speedShare = clamp(speed / 9.0, 0.0, 1.5);
  let quiver = smoothstep(0.15, 2.4, speed) * mix(0.55, 1.0, clamp(speed / 9.5, 0.0, 1.0));
  h = continuumHash(h + 0x3b9ac5f1u); let phase = meadowBladeUnit(h) * 6.2831853;
  let rate = 5.2 + 3.8 * meadowBladeUnit(continuumHash(h + 0x11u)) + min(speed, 16.0) * 0.22;
  let flutter = (sin(time * rate + phase + dot(at, windDir) * 2.9) * 0.09 + cos(time * rate * 1.37 + phase * 1.7) * 0.05) * quiver;
  bend = clamp((0.02 * quiver + (0.12 + 0.58 * band) * speedShare + flutter) * stiffness, 0.0, 0.85);
  let bendDir = normalize(windDir + crossWind * (curl * (0.10 + 0.22 * band)));
  lean = droop * height * (1.0 - 0.6 * bend) + bendDir * (bend * height * 0.78);
  }
  if (bladeFrame.more.x != 0u && dist < 90.0) {
    let shot = meadowEvalBallistics(at, ground, seed);
    if (shot.buryDepth > 0.92) { return; }
    if (!lying) {
      height *= (1.0 - 0.85 * shot.buryDepth) * (1.0 - 0.55 * shot.pressDown);
      lean += shot.pushXZ * height * 1.6;
    }
    singe = shot.hotSinge;
  }
  let leanLen = length(lean);
  if (leanLen > 0.95 * height) { lean *= 0.95 * height / leanLen; }
  let rise = sqrt(max(height * height - dot(lean, lean), 0.0025 * height * height));
  let stem = select(vec3f(lean.x, rise, lean.y), restStem, lying);

  // Drawn: seen end on, or far, it is drawn from near its tip as a splat; drawn out across the eye's line to the
  // length kept.
  let splatShare = clamp(1.0 - lenPx / splat, 0.0, 1.0);
  let foot = root + stem * (0.85 * splatShare);
  var reach = stem * (1.0 - 0.85 * splatShare);
  let reachAcross = reach - view * dot(reach, view);
  let acrossLen = length(reachAcross);
  let wantLen = drawnLen / perMetre;
  if (acrossLen < wantLen) {
    if (lying && acrossLen > 1e-5) {
      // Lying, it is drawn longer along the ground.
      reach *= wantLen / acrossLen;
    } else {
      // Standing, upward; lying end on, across the eye along the ground.
      let toward = select(F.camUp.xyz, F.camRight.xyz, lying);
      let up = toward - view * dot(toward, view);
      let along = select(normalize(up), reachAcross / max(acrossLen, 1e-6), acrossLen > 1e-5);
      reach += along * (wantLen - acrossLen);
    }
  }
  let list = select(select(1u, 0u, drawnLen > ${MEADOW_BLADE_LIST_PIXELS[0].toFixed(1)}), 2u, isFarBlade);
  let inflate = clamp((drawnWidth * drawnLen) / max(widthPx * max(lenPx, 0.05), 1e-4), 1.0, 60000.0);
  // A flat piece drawn near as large as it is lies flat on the ground, as broad as it is; drawn larger, it turns to
  // the eye as a blade does.
  let flat = flatShape && inflate <= 1.5;
  let drawnBreadth = select(drawnWidth / perMetre, width * drawnWidth / max(widthPx, 1e-6), flat);
  // Its look: species, whether it bears a head, a flower or is dry, how singed it is and how tall beside its kind.
  h = continuumHash(h + 0x6d2b79f5u);
  let headed = meadowBladeUnit(h) < sp.habit.w;
  h = continuumHash(h + 0x2545f491u);
  let flowering = meadowBladeUnit(h) < sp.extra.y * meadowBladeDrift(at);
  h = continuumHash(h + 0x9e3779b9u);
  // Dry by its kind, or cured by the winter where snow lies at its foot (js/wgsl/snow-surface.js snowCured).
  let dry = meadowBladeUnit(h) < max(sp.extra.x, snowCured(root));
  let flags = select(0u, 1u, headed) | select(0u, 2u, flowering) | select(0u, 4u, dry) | select(0u, 8u, flat);
  let stature = u32(clamp(tall, 0.0, 1.0) * 255.0);
  let look = species | (flags << 8u) | (u32(clamp(singe, 0.0, 1.0) * 255.0) << 16u) | (stature << 24u);
  let first = vec4u(bitcast<u32>(foot.x), bitcast<u32>(foot.y), bitcast<u32>(foot.z), pack2x16float(reach.xy));
  let second = vec4u(pack2x16float(vec2f(reach.z, drawnBreadth)), pack2x16float(vec2f(inflate, bend)), seed, look);
  let slot = atomicAdd(&bladeDraws[12u + list], 1u);
  if (slot >= bladeFrame.room[list]) { return; }
  if (list == 0u) { bladesNear[2u * slot] = first; bladesNear[2u * slot + 1u] = second; }
  else if (list == 1u) { bladesMiddle[2u * slot] = first; bladesMiddle[2u * slot + 1u] = second; }
  else { bladesFar[2u * slot] = first; bladesFar[2u * slot + 1u] = second; }
}

@compute @workgroup_size(64) fn meadowBladeSow(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
  let entry = group.x + group.y * 65535u;
  if (entry >= min(bladeCellsRead[0], bladeFrame.room.w)) { return; }
  let cx = bitcast<i32>(bladeCellsRead[MEADOW_BLADE_CELL_HEADER + 2u * entry]);
  let packed = bladeCellsRead[MEADOW_BLADE_CELL_HEADER + 2u * entry + 1u];
  let cz = bitcast<i32>(packed << 8u) >> 8u;
  meadowBladeSowOne(vec2i(cx, cz), packed >> 24u, lane);
}

// Each list's drawIndirect record, from the blades it was given.
@compute @workgroup_size(1) fn meadowBladeFinish() {
  // A splat takes its colour pixel by pixel from the sward under it, so how broad it is drawn shows nowhere: where
  // more were sown than the far list holds, the next frame's are broader and fewer, and narrower again as room frees.
  let was = bitcast<f32>(atomicLoad(&bladeDraws[15]));
  let breadth = select(1.0, was, (was >= 1.0) && (was <= MEADOW_BLADE_SPLAT_BROADEST));
  let want = f32(atomicLoad(&bladeDraws[14])) / (0.8 * f32(max(bladeFrame.room.z, 1u)));
  atomicStore(&bladeDraws[15], bitcast<u32>(clamp(breadth * clamp(sqrt(want), 0.85, 1.25), 1.0, MEADOW_BLADE_SPLAT_BROADEST)));
  for (var k = 0u; k < 3u; k++) {
    let n = min(atomicLoad(&bladeDraws[12u + k]), bladeFrame.room[k]);
    atomicStore(&bladeDraws[k * 4u], (2u * meadowBladeSegments(k) - 1u) * 3u);
    atomicStore(&bladeDraws[k * 4u + 1u], n);
    atomicStore(&bladeDraws[k * 4u + 2u], 0u);
    atomicStore(&bladeDraws[k * 4u + 3u], 0u);
  }
}
`;
}

// ------------------------------------------------------------------------------------------------- draw
export function meadowBladesDrawWGSL() {
  return FRAME_WGSL + ATMO_CORE_WGSL + RAIN_SURFACE_WGSL + SHADOW_FRAME + SKY_RENDER_FUNCS + CLOUD_SHADOW_BINDINGS + CONTINUUM_CORE_WGSL + continuumGroundWGSL(0, 14) + MEADOW_COMMON_WGSL + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var envCube: texture_cube<f32>;
@group(0) @binding(5) var<uniform> cfg: MeadowCfg;
@group(0) @binding(6) var<uniform> sward: MeadowSward;
@group(0) @binding(7) var<uniform> bladeFrame: MeadowBladeFrame;
@group(0) @binding(8) var<storage, read> blades: array<vec4u>;
@group(0) @binding(9) var<uniform> nearTerrain: MeadowNearDomain;
@group(0) @binding(10) var<uniform> wakes: MeadowWakeFrame;
@group(0) @binding(11) var landCraterLookup: texture_2d<i32>;
@group(0) @binding(12) var landCraterField: texture_2d_array<f32>;
@group(0) @binding(13) var elevation: texture_2d<f32>;
@group(0) @binding(15) var landLight: texture_2d<f32>;
@group(0) @binding(16) var meadowCover: texture_2d<f32>;
@group(0) @binding(17) var meadowGround: texture_2d<f32>;
@group(0) @binding(18) var landSampler: sampler;
@group(0) @binding(19) var<uniform> landSH: ShadowFrame;
@group(0) @binding(20) var landSolidShadow: texture_depth_2d;
@group(0) @binding(21) var landShadowCompare: sampler_comparison;
@group(0) @binding(22) var townField: texture_2d<f32>;
@group(0) @binding(23) var<uniform> townWindow: vec4f;
` + LAND_CLOTH_SHADOW + MEADOW_BLADE_TYPES_WGSL + /* wgsl */ `
override MEADOW_BLADE_SEGMENTS_DRAWN: u32 = 6u;
// The view's samples a pixel, which a far splat's pixel shares out between the sward and what shows through it.
override MEADOW_BLADE_SAMPLES: u32 = 4u;
// Every splat splits a pixel's samples by this one pattern, so splats overlapping there agree on which are the
// sward's and their union is its share, never more.
const MEADOW_FIELD_SEED: u32 = 0x2c1b3c6du;
struct MeadowBladeVarying {
  @builtin(position) position: vec4f,
  @location(0) world: vec3f,                    // the frame's world
  @location(1) blade: vec3f,                    // how far along it (0 foot, 1 tip), across it (-1 to 1), how high it stands
  @location(2) normal: vec3f,                   // its leaf's own facing
  @location(3) @interpolate(flat) foot: vec3f,  // its colour at the foot and the tip (linear)
  @location(4) @interpolate(flat) tip: vec3f,
  @location(5) @interpolate(flat) info: vec4f,  // how much larger it is drawn than it is, its bend, its singe, its stature
  @location(6) @interpolate(flat) look: vec4u,  // its species, its flags (1 head, 2 flower, 4 dry, 8 flat), its seed, its shape
  @location(7) @interpolate(flat) top: vec4f,   // drawn larger than it is: the sward's top about it, a plane (its normal, and
                                                // its offset from the eye along it)
  @location(8) @interpolate(flat) lift: f32     // and how high that top stands over the ground
};
struct MeadowBladeOut {
  @location(0) colour: vec4f,
  @builtin(sample_mask) mask: u32
};
// A far splat's pixel lies as deep as the sward its line of sight meets, not as the splat carrying it: what stands
// before that point is seen in front of the sward, whatever the splat stands in front of.
struct MeadowBladeFieldOut {
  @location(0) colour: vec4f,
  @builtin(sample_mask) mask: u32,
  @builtin(frag_depth) depth: f32
};

// A piece's breadth along it (0 at its foot, 1 at its tip), by its shape: a blade tapering to its point; a leaf on
// its stalk; an oval, an oak's lobes, a maple's broad palm, a willow's lance; a needle and a twig, near even; a
// palm's strap.
fn meadowBladeOutline(shape: u32, t: f32, stalk: f32) -> f32 {
  let leaf = pow(max(sin(3.14159265 * t), 0.0), 0.6);
  switch (shape) {
    case MEADOW_SHAPE_LEAF: { return max(0.08, pow(max(sin(3.14159265 * clamp((t - stalk) / max(1.0 - stalk, 0.05), 0.0, 1.0)), 0.0), 0.6)); }
    case MEADOW_SHAPE_OVAL: { return max(0.12, leaf); }
    case MEADOW_SHAPE_LOBED: { return max(0.1, leaf * (0.78 + 0.22 * cos(t * 6.2831853 * 3.5))); }
    case MEADOW_SHAPE_PALMATE: { return max(0.1, pow(max(sin(3.14159265 * pow(t, 0.8)), 0.0), 0.45) * (0.85 + 0.15 * cos(t * 6.2831853 * 2.5))); }
    case MEADOW_SHAPE_LANCE: { return 0.06 + max(sin(3.14159265 * t), 0.0) * (1.0 - 0.35 * t); }
    case MEADOW_SHAPE_NEEDLE, MEADOW_SHAPE_TWIG: { return 1.0 - 0.35 * t; }
    case MEADOW_SHAPE_STRAP: { return 1.0 - 0.5 * t * t; }
    default: { return sqrt(max(1.0 - t * t * t, 0.0)); }
  }
}

fn meadowShadowVis(world: vec3f, normal: vec3f) -> vec3f {
  if (landSH.origin.w < 0.5) { return vec3f(1.0); }
  let p = landSH.lightView * vec4f(world - landSH.origin.xyz + normal * 0.05 + landSH.sun.xyz * 0.04, 1.0);
  let uv = p.xy * vec2f(0.5, -0.5) + 0.5;
  let edge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let fade = smoothstep(0.0, 0.06, edge) * step(0.0, p.z) * step(p.z, 1.0);
  if (fade <= 0.0) { return vec3f(1.0); }
  let refZ = min(p.z - 0.08 / max(landSH.sun.w, 1.0), 0.99999);
  let s = textureSampleCompareLevel(landSolidShadow, landShadowCompare, uv, refZ);
  return mix(vec3f(1.0), s * landClothShadow(uv, refZ), fade);
}

@vertex fn meadowBladeVS(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> MeadowBladeVarying {
  let first = blades[2u * instance];
  let second = blades[2u * instance + 1u];
  let foot = vec3f(bitcast<f32>(first.x), bitcast<f32>(first.y), bitcast<f32>(first.z));
  let reachXY = unpack2x16float(first.w);
  let reachZW = unpack2x16float(second.x);
  let reach = vec3f(reachXY.x, reachXY.y, reachZW.x);
  let width = reachZW.y;
  let drawn = unpack2x16float(second.y);
  let seed = second.z;
  let look = second.w;
  // Which of its points: rows 0..S across, two corners a row and one at the tip; a quad a segment, the last a
  // triangle.
  let S = MEADOW_BLADE_SEGMENTS_DRAWN;
  let tri = vertex / 3u;
  let corner = vertex % 3u;
  var row = 0u;
  var across = 0.0;
  if (tri < 2u * (S - 1u)) {
    let segment = tri / 2u;
    if ((tri & 1u) == 0u) {
      row = segment + select(0u, 1u, corner == 2u);
      across = select(-1.0, 1.0, corner == 1u);
    } else {
      row = segment + select(1u, 0u, corner == 1u);
      across = select(-1.0, 1.0, corner != 0u);
    }
  } else {
    row = select(S - 1u, S, corner == 2u);
    across = select(select(-1.0, 1.0, corner == 1u), 0.0, corner == 2u);
  }
  let t = f32(row) / f32(S);
  let sp = sward.species[look & 255u];
  let kind = meadowShapeOf(sp);
  let lying = kind >= MEADOW_SHAPE_OVAL;
  let flags = (look >> 8u) & 255u;
  let flat = (flags & 8u) != 0u;
  let curl = sp.form.z;
  var p = vec3f(0.0);
  var tangent = vec3f(0.0, 1.0, 0.0);
  var splatPad = 1.0;
  if (lying) {
    // Lying on the ground, arched a little along it, its tip curling up as it dries.
    let len = length(reach);
    p = foot + reach * t + vec3f(0.0, curl * len * (0.10 * t * t + 0.05 * sin(3.14159265 * t)), 0.0);
    tangent = reach + vec3f(0.0, curl * len * (0.2 * t + 0.05 * 3.14159265 * cos(3.14159265 * t)), 0.0);
  } else if (S == 1u) {
    // A 1-segment far splat is a straight carrier triangle along reach (never curved by a vertical Bezier control
    // point, which collapses wind-leaned splats to slivers). When magnified into a field splat (drawn.x > 1.8), centre
    // and pad the carrier around foot at zero extra triangles so Poisson gaps stay closed while meadowBladeFieldFS
    // reprojects depth, edges and crests pixel by pixel.
    let fieldVS = smoothstep(1.8, 5.0, drawn.x);
    splatPad = mix(1.0, 1.45, fieldVS);
    p = foot + reach * mix(t, (t - 0.33) * splatPad, fieldVS);
    tangent = reach;
  } else {
    // Its stem: rising, then arching over toward its tip.
    let tipAt = foot + reach;
    let lift = max(reach.y, 0.0) * 0.78 + length(reach.xz) * 0.32;
    let control = foot + vec3f(reach.x * 0.18, lift, reach.z * 0.18);
    let s = 1.0 - t;
    p = s * s * foot + 2.0 * s * t * control + t * t * tipAt;
    tangent = 2.0 * s * (control - foot) + 2.0 * t * (tipAt - control);
  }
  tangent = select(vec3f(0.0, 1.0, 0.0), normalize(tangent), dot(tangent, tangent) > 1e-12);
  // Turned about its stem to face the eye; a flat piece on the ground lies flat, square to its stem along the ground;
  // a broad leaf on its stalk faces its own way, the way its seed turns it.
  let turn = f32(seed & 1023u) * (6.2831853 / 1024.0);
  let facing = vec3f(cos(turn), 0.22, sin(turn));
  let toward = p - F.camPos.xyz;
  var sideways = cross(tangent, toward);
  if (flat) { sideways = cross(vec3f(0.0, 1.0, 0.0), tangent); }
  if (kind == MEADOW_SHAPE_LEAF && drawn.x <= 1.5) { sideways = cross(tangent, facing); }
  sideways = select(normalize(F.camRight.xyz), normalize(sideways), dot(sideways, sideways) > 1e-12 * max(dot(toward, toward), 1.0));
  var shape = meadowBladeOutline(kind, t, sp.form.w);
  if (!lying && S >= 3u) {
    // A head is a little broader than its blade; a flower opens wide.
    if ((flags & 1u) != 0u) { shape *= 1.0 + 0.45 * smoothstep(1.0 - sp.head.w - 0.04, 1.0 - sp.head.w, t); }
    if ((flags & 2u) != 0u && S >= 6u) { shape *= 1.0 + 4.5 * smoothstep(0.7, 0.86, t); }
  }
  var at = p + sideways * (across * 0.5 * width * splatPad * shape);
  // The leaf's own facing: turned the way its seed turns it, square to its stem, cupped across. A leaf on the ground
  // faces up, its edges curled up as it dries; a needle or a twig is lit as the ground it lies on.
  var n = normalize(facing - tangent * dot(facing, tangent) + sideways * (across * 0.35));
  if (lying) {
    if (flat) {
      at.y += across * across * curl * 0.3 * width * shape;
      n = normalize(vec3f(0.0, 1.0, 0.0) - sideways * (across * curl * 1.2));
    } else {
      n = normalize(vec3f(0.0, 1.0, 0.0) + facing * 0.3);
    }
  }
  // Its colours: its species', a little lighter or darker and subtly olive-warm or cool-sage as its seed has it; straw if dry.
  let vary = 0.80 + 0.40 * f32((seed >> 10u) & 255u) / 255.0;
  let hueU = f32((seed >> 18u) & 255u) / 255.0;
  let bladeTone = vec3f(0.92 + 0.18 * hueU, 0.94 + 0.12 * (1.0 - hueU * 0.5), 0.90 + 0.18 * (1.0 - hueU));
  var footColour = sp.foot.rgb * vary * bladeTone;
  var tipColour = sp.tip.rgb * vary * bladeTone;
  if ((flags & 4u) != 0u) {
    footColour = mix(footColour, MEADOW_STRAW_FOOT * vary, 0.85);
    tipColour = mix(tipColour, MEADOW_STRAW_TIP * vary, 0.9);
  }
  // Drawn larger than it is, a blade stands for the sward about it, whose top each of its pixels finds
  // (meadowBladeFS): the plane over the ground's slope there, as high as its mix stands.
  var top = vec4f(0.0, 1.0, 0.0, 0.0);
  var lift = 0.0;
  let shift = meadowBladeShift();
  if (drawn.x > 1.8) {
    let here = foot - shift;
    let rise = meadowGroundSlope(here.xz, cfg.domain, elevation);
    let up = normalize(vec3f(-rise.x, 1.0, -rise.y));
    lift = sp.extra.z * select(1.0, 0.62 + 0.55 * meadowCoverAt(here.xz).b, sp.extra.w > 0.5);
    let crown = vec3f(foot.x, meadowBladeDrawnGround(here.xz) + lift, foot.z);
    top = vec4f(up, dot(up, crown - F.camPos.xyz));
  }
  // How high it stands over the ground, for the snow lying about it (js/wgsl/snow-surface.js snowOn): looked up only
  // while snow lies.
  var stand = 0.0;
  let snowNow = snowLying();
  if (max(max(snowNow.x, snowNow.y), max(snowNow.z, snowNow.w)) > 0.0005) {
    stand = max(at.y - meadowBladeDrawnGround((at - shift).xz), 0.0);
  }
  var out: MeadowBladeVarying;
  out.top = top;
  out.lift = lift;
  out.position = F.viewProj * vec4f(earthCurve(at - F.camPos.xyz, F.camPos.y), 1.0);
  out.world = at;
  out.blade = vec3f(t, across, stand);
  out.normal = n;
  out.foot = footColour;
  out.tip = tipColour;
  out.info = vec4f(drawn.x, drawn.y, f32((look >> 16u) & 255u) / 255.0, f32(look >> 24u) / 255.0);
  out.look = vec4u(look & 255u, flags, seed, kind);
  return out;
}

// The share of a window 'span' wide about x that lies in a train of bands 'width' wide, one every 'period' starting at
// 0: exactly, from the train's running total, so a band narrower than a pixel shows as its share of the pixel.
fn meadowBandShare(x: f32, period: f32, width: f32, span: f32) -> f32 {
  let w = clamp(width, 0.0, period);
  if (span < 1e-4 * period) { return select(0.0, 1.0, fract(x / period) * period < w); }
  let a = x - 0.5 * span;
  let b = x + 0.5 * span;
  let total = (floor(b / period) - floor(a / period)) * w + min(fract(b / period) * period, w) - min(fract(a / period) * period, w);
  return clamp(total / span, 0.0, 1.0);
}
// The share of a worked furlong's ground its crop, or what grows between its rows, covers, seen through a pixel whose
// footprint there is 'foot' metres across the line of sight and 'foot / up' along it ('toward', on the ground): each
// row, plant and furrow as much of the pixel as it fills. The crop stands 'lift' high: a line of sight that meets the
// gap between two rows, or a furrow, reaches the ground only if it clears the crop on the gap's far side before it
// gets there, so a gap is seen narrower by the crop's height times the line's lean across it, and not at all when
// looked at low across.
fn meadowBladeRowShare(at: vec2f, ground: MeadowGround, foot: f32, up: f32, toward: vec2f, lift: f32) -> f32 {
  let crop = meadowCropCode(ground);
  if (crop == 0u) { return 1.0; }
  let m = sward.mixes[MEADOW_GROUND_MIX + crop];
  let along = vec2f(cos(ground.heading), sin(ground.heading));
  let side = vec2f(-along.y, along.x);
  let across = dot(at, side);
  let deep = foot / max(up, 0.03);
  let spanAcross = length(vec2f(foot * dot(side, vec2f(-toward.y, toward.x)), deep * dot(side, toward)));
  let spanAlong = length(vec2f(foot * dot(along, vec2f(-toward.y, toward.x)), deep * dot(along, toward)));
  // How far the line of sight runs over the ground, across the rows and along them, in falling through the crop.
  let lean = lift * sqrt(max(1.0 - up * up, 0.0)) / max(up, 0.03);
  let leanAcross = lean * dot(side, toward);
  let leanAlong = lean * dot(along, toward);
  var share = 1.0;
  if (m.rows.z > 0.0) {
    // Match organic ox-plough meander & grassy verge spill from meadowBladeChoose seamlessly into far splats & thatch.
    let furrowWobble = (meadowBladeNoise(at * 0.08 + vec2f(3.1, -5.7)) - 0.5) * 0.68
                     + (meadowBladeNoise(at * 0.48 + vec2f(-9.4, 4.2)) - 0.5) * 0.22;
    let furrowWidth = m.rows.w * (0.45 + 0.65 * meadowBladeNoise(at * 0.29 + vec2f(17.2, 6.4)));
    let open = max(furrowWidth - abs(leanAcross), 0.0);
    share *= 1.0 - 0.58 * meadowBandShare(across + furrowWobble - max(-leanAcross, 0.0), m.rows.z, open, spanAcross);
  }
  if (m.rows.x > 0.0 && m.span.z == MEADOW_NO_MIX) {
    // A row is planted about the middle of its spacing, a plant about the middle of its place along the row; each
    // hides as much more of the ground beyond it as the line of sight leans past it there.
    let edgeJitter = select(0.0, (meadowBladeNoise(at * 0.55) - 0.5) * 0.24, m.plants.x == 0.0);
    let rowFrac = clamp(m.rows.y + edgeJitter, 0.05, 0.95);
    let row = rowFrac * m.rows.x;
    let rows = meadowBandShare(across - (0.5 - 0.5 * rowFrac) * m.rows.x + max(leanAcross, 0.0), m.rows.x, min(row + abs(leanAcross), m.rows.x), spanAcross);
    if (m.plants.x == 0.0) {
      share *= rows;
    } else if (m.plants.x < 0.0) {
      // Segmented rectangular kitchen-garden beds broken along the row by bare loamy cross-paths.
      let bedPeriod = -m.plants.x;
      let bed = m.plants.y * bedPeriod;
      share *= rows * meadowBandShare(dot(at, along) - (0.5 - 0.5 * m.plants.y) * bedPeriod + max(leanAlong, 0.0), bedPeriod, min(bed + abs(leanAlong), bedPeriod), spanAlong);
    } else {
      // A pixel that spans its plants, or looks so low that the crop's lean runs past them, sees them by their share
      // of the ground; one finer than a plant, looking down through the crop, sees each plant's own oval (meadowPlantSeen).
      let plant = m.plants.y * m.plants.x;
      let areal = rows * meadowBandShare(dot(at, along) - (0.5 - 0.5 * m.plants.y) * m.plants.x + max(leanAlong, 0.0), m.plants.x, min(plant + abs(leanAlong), m.plants.x), spanAlong);
      let fine = 1.0 - smoothstep(0.25, 0.75, max((spanAcross + abs(leanAcross)) / m.rows.x, (spanAlong + abs(leanAlong)) / m.plants.x));
      var oval = areal;
      if (fine > 0.0) { oval = meadowPlantSeen(vec2f(across, dot(at, along)), vec2f(leanAcross, leanAlong), 0.5 * (spanAcross + spanAlong), m); }
      share *= mix(areal, oval, fine);
    }
  }
  return share;
}

// A blade's shade, deep in the sward, as far up it as 't' (0 foot, 1 tip): it sees less of the sky and the sun
// toward its foot, the more for a short one ('stature', how tall beside its kind). Under the tips the sky is seen
// through blades: the light there greener, the deeper the more.
fn meadowBladeShade(t: f32, stature: f32) -> f32 { return mix(0.1, 1.0, pow(t, 0.85)) * mix(0.75, 1.0, stature); }
fn meadowBladeCanopy(t: f32) -> vec3f { return mix(vec3f(1.0), vec3f(0.7, 1.0, 0.5), 0.3 + 0.5 * (1.0 - t)); }
// A blade's colour as far up it as 't', from its colours at the foot and the tip, its head's ('head', with how long
// a share of the blade it is) where it bears one, the flower's where it is in flower: of a mix's many blades, those
// shares the mean.
fn meadowBladeAlbedo(foot: vec3f, tip: vec3f, head: vec4f, headed: f32, flowering: f32, t: f32) -> vec3f {
  let a = mix(mix(foot, tip, smoothstep(0.04, 0.96, t)), head.rgb, headed * smoothstep(1.0 - head.w - 0.04, 1.0 - head.w, t));
  return mix(a, sward.flower.rgb, flowering * smoothstep(0.74, 0.82, t));
}
// Rain on the blades (js/wgsl/rain-surface.js): grass in rain is wet whichever way its blades face, so the film is reached
// as the ground's is; the waxy cuticle drinks little, so it shows almost at once. What the film adds: the sky mirrored
// in it, and the sun's beads on its drops.
fn meadowBladeFilm(n: vec3f, view: vec3f, halfway: vec3f, wet: f32, direct: vec3f) -> vec3f {
  if (wet <= 0.001) { return vec3f(0.0); }
  return textureSampleLevel(envCube, sampC, reflect(-view, n), 3.0).rgb * rainFilmMirror(n, view, wet)
    + direct * pow(max(dot(n, halfway), 0.0), 48.0) * 0.35 * wet / PI;
}
// The sun through a leaf is the greener for its green, a straw's barely.
fn meadowBladeThroughTint(dry: f32) -> vec3f { return mix(vec3f(1.25, 1.45, 0.55), vec3f(1.2), dry); }
// How far up its blade a line of sight is stopped, falling into a sward that lays 'deep' optical depth along it from
// its top to the ground, at 'u' (0 to 1) of the odds of its stopping on a standing blade at all.
fn meadowBladeMet(deep: f32, u: f32) -> f32 {
  let fall = select(u, -log(max(1.0 - u * (1.0 - exp(-deep)), 1e-6)) / deep, deep > 1e-3);
  return clamp(1.0 - fall, 0.0, 1.0);
}

// What the sward shows where a pixel's line of sight meets its top, at a point (local), each pixel 'foot' metres
// across, the ground there seen at 'up' (the cosine of the line of sight to it), the line running 'toward' over the
// ground, the sward 'lift' high: its blades as each would be drawn (meadowBladeVS). A line falls into the sward until
// a blade stops it, the more likely the more blade it has passed, so it meets most blades near their tips when it
// comes in low and deeper when it looks down. Where a pixel holds many blades, it shows their mean ('many', at four
// depths spaced through the odds of where a line stops); where they stand about as far apart as it is broad, the
// one its line meets ('one', hashed by the ground under it), drawn by the same odds, so that over many pixels the one
// is the many. Each is lit by meadowBladeFS as its blades are. What lies on the ground is met where the line gets
// through the standing blades.
struct MeadowFieldTop {
  manyAlbedo: vec3f,   // the standing blades met: their mean colour, and it weighed by the sun as deep as they are
  manySun: vec3f,      // met (sunDeep), by the sky there (canopy, shade), by the sun through them
  manySky: vec3f,
  manyThrough: vec3f,
  manyDeep: vec2f,     // their mean sunDeep and shade
  lyingAlbedo: vec3f,  // what lies on the ground: its mean colour
  lying: f32,          // the share of the lines met that meet it
  oneAlbedo: vec3f,    // the one piece met: its colour, how far up it (0 foot, 1 tip), its stature, which of the
  oneT: f32,           // MEADOW_FIELD_TURNS ways it faces, 1 if it lies on the ground, 1 if dry
  oneStature: f32,
  oneTurn: u32,
  oneLying: f32,
  oneDry: f32,
  single: f32,         // how far a pixel strays from the many toward the one: 1 where it holds one blade, 0 many
  hides: f32           // the share of the ground there the sward hides from the eye
};
// Aperiodic spatial hash MSAA coverage mask (zero periodic Interleaved Gradient Noise screen-door polka-dot lattice!).
fn meadowAperiodicSamples(share: f32, pixel: vec2f, samples: u32, seed: u32) -> u32 {
  if (share <= 0.0) { return 0u; }
  if (share >= 0.999) { return 0xffffffffu; }
  let n = clamp(samples, 1u, 8u);
  if (n == 1u) { return select(0u, 1u, share >= 0.5); }
  let p = vec2u(floor(pixel));
  let h = continuumHash((p.x * 0x27d4eb2du) ^ continuumHash(p.y * 0x165667b1u + 0x9e3779b9u) ^ seed);
  let dither = f32(h & 65535u) * (1.0 / 65536.0);
  let count = min(n, u32(floor(share * f32(n) + dither)));
  if (count == 0u) { return 0u; }
  let bits = (1u << count) - 1u;
  let rot = (h >> 16u) % n;
  return ((bits << rot) | (bits >> (n - rot))) & ((1u << n) - 1u);
}

// Band-limited woven basal turf & dead-thatch micro-pattern (criss-cross horizontal dead straw & dark tiller crowns).
// Shared identically by meadowBladeFieldTop (mid/far) and meadowThatchFS (near) so vertical views never show flat soil.
fn meadowThatchGrain(at: vec2f, foot: f32) -> f32 {
  let macroVar = 0.84 + 0.32 * meadowBladeNoise(at * 0.45 + vec2f(4.3, 19.1));
  let tuftVar = 0.82 + 0.36 * meadowBladeNoise(at * 3.1 + vec2f(17.7, 8.9));
  let fineFade = 1.0 - smoothstep(0.025, 0.14, foot);
  var weave = 1.0;
  if (fineFade > 0.005) {
    // Two crossed anisotropic straw-fiber directions at ~4 cm scale + micro tiller knots
    let d1 = meadowBladeNoise(vec2f(at.x * 26.0 + at.y * 11.0, at.y * 6.5 - at.x * 3.0));
    let d2 = meadowBladeNoise(vec2f(at.x * 7.0 - at.y * 25.0, at.y * 12.0 + at.x * 22.0));
    weave = mix(1.0, 0.72 + 0.56 * max(d1, d2), fineFade);
  }
  let tuftFade = 1.0 - smoothstep(0.18, 0.90, foot);
  return macroVar * mix(1.0, tuftVar, tuftFade) * weave;
}

const MEADOW_FIELD_TURNS: u32 = 8u;
fn meadowBladeFieldTop(at: vec2f, foot: f32, up: f32, toward: vec2f, lift: f32, cured: f32) -> MeadowFieldTop {
  var top: MeadowFieldTop;
  let wind = meadowWindField(at, F.camPos.w, F.windP[0]);
  let speed = max(F.windP[0].z, 0.0);
  let lean = meadowWindDirection() * (0.05 + 0.20 * wind.x * smoothstep(0.5, 9.0, speed));
  let p = at - lean;
  let cover = meadowCoverSafe(at);
  let lies = meadowGroundAt(at);
  let crop = meadowCropCode(lies);
  let amount = meadowBladeAmount(cover, lies);
  let drift = meadowBladeDrift(p);
  // The many: the meadow's mixes by the cover's role, or the furlong's crop, and the litter under them.
  var weights = meadowMixWeights(cover.g, at);
  var first = 0u;
  if (crop != 0u) { weights = vec3f(1.0, 0.0, 0.0); first = MEADOW_GROUND_MIX + crop; }
  var footMean = vec3f(0.0); var tipMean = vec3f(0.0); var headMean = vec4f(0.0); var shares = vec3f(0.0);
  var thatchMean = vec3f(0.0); var thatchStrength = 0.0;
  var standing = 0.0; var flat = 0.0;
  for (var k = 0u; k < 3u; k++) {
    let w = weights[k];
    if (w <= 0.0) { continue; }
    let m = sward.mixes[first + k];
    footMean += w * m.foot.rgb; tipMean += w * m.tip.rgb; headMean += w * m.head;
    shares += w * vec3f(m.foot.w, m.tip.w * drift, m.more.x);
    thatchMean += w * m.thatch.rgb; thatchStrength += w * m.thatch.w;
    standing += w * m.look.w * m.plants.z; flat += w * m.look.w * m.plants.w;
  }
  // The winter's straw, as each blade is cured where it is sown (snowCured): the green share goes over to it.
  let greenShare = cured * (1.0 - clamp(shares.z, 0.0, 1.0));
  footMean = mix(footMean, MEADOW_STRAW_FOOT, greenShare * 0.85); tipMean = mix(tipMean, MEADOW_STRAW_TIP, greenShare * 0.9);
  thatchMean = mix(thatchMean, MEADOW_STRAW_FOOT * 0.82, cured * 0.85);
  shares.z = max(shares.z, cured);
  let litterMix = sward.mixes[MEADOW_LITTER_MIX + lies.slot];
  let litter = select(0.0, clamp(lies.litter / max(amount, 1e-4), 0.0, 1.0), amount > 0.0);
  // Closed woven basal turf/thatch floor on dense meadows (zero on genuinely sparse ground, sand strands, furrows or alleys).
  let turfClosed = thatchStrength * smoothstep(0.26, 0.56, amount) * (1.0 - litter);
  // The optical depth the standing blades lay along the line from the sward's top to the ground, then what lies on
  // it (fallen litter + dense woven basal turf/thatch): of a worked furlong only its rows and plants, and none in its furrows.
  let deep = MEADOW_BLADE_DENSITY * amount * (1.0 - litter) * standing / max(up, 0.03);
  let bedLitter = MEADOW_BLADE_DENSITY * amount * ((1.0 - litter) * flat + litter * litterMix.look.w * litterMix.plants.w);
  let thatchBed = turfClosed * 14.0;
  let bed = bedLitter + thatchBed;
  let through = exp(-deep);
  let rowShare = meadowBladeRowShare(at, lies, foot, up, toward, lift);
  let totalCover = 1.0 - through * exp(-bed);
  // On dense closed turf (turfClosed >= 0.995) away from furrows/paths, coverage is strictly 1.0 at every angle (0..90 deg)
  // so bare terrain texture never peeks through and MSAA stays solid 0xffffffffu.
  top.hides = select(totalCover, 1.0, turfClosed >= 0.995) * rowShare;
  top.lying = through * (1.0 - exp(-bed)) / max(totalCover, 1e-6);
  let litterShare = litter * litterMix.look.w * litterMix.plants.w / max(bed / max(MEADOW_BLADE_DENSITY * amount, 1e-4), 1e-6);
  let wovenThatch = thatchMean * meadowThatchGrain(at, foot);
  let floorBase = mix(mix(footMean, tipMean, 0.35), wovenThatch, clamp(turfClosed * 1.15, 0.0, 1.0));
  top.lyingAlbedo = mix(floorBase, mix(litterMix.foot.rgb, litterMix.tip.rgb, 0.5), clamp(litterShare, 0.0, 1.0));
  let tint = meadowBladeThroughTint(shares.z);
  for (var k = 0u; k < 4u; k++) {
    let t = meadowBladeMet(deep, (f32(k) + 0.5) * 0.25);
    let albedo = meadowBladeAlbedo(footMean, tipMean, headMean, shares.x, shares.y, t);
    let shade = meadowBladeShade(t, 0.5);
    let sunDeep = mix(shade, 1.0, 0.15);
    top.manyAlbedo += 0.25 * albedo;
    top.manySun += 0.25 * albedo * sunDeep;
    top.manySky += 0.25 * albedo * meadowBladeCanopy(t) * shade;
    top.manyThrough += 0.25 * tint * albedo * sunDeep;
    top.manyDeep += 0.25 * vec2f(sunDeep, shade);
  }
  // The one: the piece over this pixel's patch of ground, hashed by it, drawn by the odds a line meets it. A pixel
  // broader than a blade shows as many blades side by side as it holds widths of one, so it strays from their mean
  // by the one's own stray over the root of that many; past a few metres a pixel, not at all.
  if (foot > 0.28) { return top; }
  let spacing = inverseSqrt(MEADOW_BLADE_DENSITY);
  let grain = exp2(floor(log2(max(foot, spacing))));
  let cell = vec2i(floor(p / grain));
  let h0 = continuumHash((bitcast<u32>(cell.x) * 0x8da6b343u) ^ continuumHash(bitcast<u32>(cell.y) * 0xd8163841u + 0x5bd1e995u));
  let onFloor = meadowBladeUnit(continuumHash(h0 + 0x51ed270bu)) < top.lying;
  var mixAt = first + select(select(2u, 1u, meadowBladeUnit(h0) < weights.x + weights.y), 0u, meadowBladeUnit(h0) < weights.x);
  if (onFloor && meadowBladeUnit(continuumHash(h0 + 0x1b873593u)) < clamp(litterShare, 0.0, 1.0)) { mixAt = MEADOW_LITTER_MIX + lies.slot; }
  let span = sward.mixes[mixAt].span;
  let h1 = continuumHash(h0 + 0x7a2e91c5u);
  let pickSpecies = meadowBladeUnit(h1);
  var species = span.x;
  for (var k = 0u; k + 1u < span.y; k++) {
    if (pickSpecies < sward.species[span.x + k].habit.x) { break; }
    species = span.x + k + 1u;
  }
  let sp = sward.species[species];
  top.single = sqrt(clamp(sp.tip.w / max(foot, 1e-4), 0.0, 1.0)) * (1.0 - smoothstep(0.08, 0.28, foot));
  let h2 = continuumHash(h1 + 0x4c8a5f13u);
  let h3 = continuumHash(h2 + 0x2545f491u);
  let lying = onFloor || (meadowShapeOf(sp) >= MEADOW_SHAPE_OVAL);
  let t = select(meadowBladeMet(deep, meadowBladeUnit(h2)), meadowBladeUnit(h2), lying);
  let dry = meadowBladeUnit(h3) < max(sp.extra.x, cured);
  let vary = 0.84 + 0.32 * meadowBladeUnit(continuumHash(h2 + 1u));
  var footColour = sp.foot.rgb * vary;
  var tipColour = sp.tip.rgb * vary;
  if (dry) {
    footColour = mix(footColour, MEADOW_STRAW_FOOT * vary, 0.85);
    tipColour = mix(tipColour, MEADOW_STRAW_TIP * vary, 0.9);
  }
  let headed = select(0.0, 1.0, !lying && (meadowBladeUnit(continuumHash(h3 + 9u)) < sp.habit.w));
  let flowering = select(0.0, 1.0, !lying && (meadowBladeUnit(continuumHash(h3 + 7u)) < sp.extra.y * drift));
  let bladeOne = meadowBladeAlbedo(footColour, tipColour, sp.head, headed, flowering, t);
  top.oneAlbedo = select(bladeOne, top.lyingAlbedo * vary, onFloor && mixAt < MEADOW_LITTER_MIX);
  top.oneT = t;
  top.oneStature = meadowBladeUnit(continuumHash(h3 + 0x68e31da4u));
  top.oneTurn = continuumHash(h3 + 0x3c6ef372u) % MEADOW_FIELD_TURNS;
  top.oneLying = select(0.0, 1.0, lying);
  top.oneDry = select(0.0, 1.0, dry);
  return top;
}

// Macro 18-75 m soil-moisture & landform ecological hue drift shared by near blades, far splats, and woven basal thatch
// so broad hillsides show lush damp hollows vs warm sun-cured knolls rather than a uniform carpet.
fn meadowMacroPatchTint(at: vec2f, cavity: f32) -> vec3f {
  let nBroad = meadowBladeNoise(at * (1.0 / 64.0) + vec2f(11.7, -8.3));
  let nMid = meadowBladeNoise(at * (1.0 / 22.0) + vec2f(-17.4, 13.9));
  let dryness = clamp((nBroad * 0.62 + nMid * 0.38) + cavity * 0.55, 0.0, 1.0);
  let dampHollow = vec3f(0.86, 1.04, 0.84);
  let sunKnoll = vec3f(1.18, 1.02, 0.78);
  return mix(dampHollow, sunKnoll, smoothstep(0.18, 0.84, dryness));
}

fn meadowBladeFragment(v: MeadowBladeVarying) -> MeadowBladeFieldOut {
  let shift = meadowBladeShift();
  // Drawn larger than it is, a blade shows the sward its pixel's own line of sight meets, wherever that is: each of
  // its pixels finds the sward's top (the plane it stands for, then a step onto the ground's own heights), and is
  // drawn as the sward there, so the far sward is drawn pixel by pixel whatever the size of what carries it. Its
  // samples are the sward's share there of all a pixel's: none past the end of a field or over a crest, where the
  // line of sight meets no sward, and of a thin sward only those its blades hide.
  let field = smoothstep(1.8, 5.0, v.info.x);
  var world = v.world;
  var share = 1.0;
  var upFace = vec3f(0.0, 1.0, 0.0);
  var top: MeadowFieldTop;
  if (field > 0.0) {
    let along = v.world - F.camPos.xyz;
    let ray = along / max(length(along), 1e-4);
    upFace = v.top.xyz;
    let rise = upFace / max(upFace.y, 1e-3);
    let meet = dot(upFace, ray);
    var reach = v.top.w / select(meet, -1e-6, abs(meet) < 1e-6);
    var meets = reach > 0.0;
    reach = select(length(along), reach, meets);
    // A step from the plane onto the sward's top over the drawn continuum ground, at most halfway again.
    let first = F.camPos.xyz + ray * reach;
    let over = first.y - (meadowBladeDrawnGround(first.xz - shift.xz) + v.lift);
    let climb = dot(ray, rise);
    reach += clamp(-over / select(climb, -1e-6, abs(climb) < 1e-6), -0.5 * reach, 0.5 * reach);
    world = F.camPos.xyz + ray * reach;
    let pixel = reach * 2.0 * length(F.camUp.xyz) / max(F.screen.y, 1.0);
    let worldGround = meadowBladeDrawnGround(world.xz - shift.xz);
    let above = world.y - (worldGround + v.lift);
    meets = meets && (above <= 1.5 * pixel + 0.05);
    let toward = select(vec2f(0.0, 1.0), normalize(ray.xz), dot(ray.xz, ray.xz) > 1e-8);
    let ground = vec3f(world.x, worldGround, world.z);
    top = meadowBladeFieldTop(world.xz - shift.xz, pixel, max(abs(meet), 0.03), toward, v.lift, snowCured(ground));
    share = mix(1.0, select(0.0, top.hides, meets), field);
    world = mix(v.world, world, field);
  }
  let local = world - shift;
  let toEye = F.camPos.xyz - world;
  let dist = length(toEye);
  let view = toEye / max(dist, 1e-4);
  let lying = v.look.w >= MEADOW_SHAPE_OVAL;
  var n = normalize(v.normal);
  if (dot(n, view) < 0.0) { n = -n; }
  // The light where it is: the sun, as much as reaches it past the land's and the clouds' shadows, the moon's.
  let L = F.sunDir.xyz;
  let landUV = (local.xz - cfg.domain.xy) / cfg.domain.z + 0.5;
  let edge = min(min(landUV.x, 1.0 - landUV.x), min(landUV.y, 1.0 - landUV.y));
  let inDomain = select(0.0, smoothstep(0.0, 0.08, edge), cfg.more.z != 0u);
  let baked = textureSampleLevel(landLight, sampC, clamp(landUV, vec2f(0.0), vec2f(1.0)), 0.0);
  let valleyAO = clamp(1.0 + baked.b * inDomain * 0.52, 0.66, 1.15);
  let skyHorizonAO = mix(1.0, clamp(baked.a, 0.30, 1.0), inDomain);
  let topoAmb = valleyAO * skyHorizonAO;
  let patchTint = meadowMacroPatchTint(local.xz, baked.b * inDomain);
  var castShadow = vec3f(1.0);
  if (dist < 220.0) {
    let shFade = 1.0 - smoothstep(180.0, 220.0, dist);
    castShadow = mix(vec3f(1.0), meadowShadowVis(local, select(n, upFace, field > 0.5)), shFade);
  }
  let sunSeen = mix(1.0, baked.r, inDomain) * solarShadowVisibility(vec3f(cloudShadowAt(world * 0.001, L))).x;
  let direct = sunIlluminance() * sunSeen * solarShadowVisibility(castShadow);
  let moonSeen = vec3f(mix(1.0, baked.g, inDomain)) * lunarShadowVisibility(castShadow);
  // The sun through the leaf, most looking toward the sun; the gloss of its cuticle, half way between eye and sun.
  let forward = pow(max(dot(-view, L), 0.0), 3.0);
  let halfway = normalize(view + L);
  // A gust lays the blades over, and their faces catch the sky: the wind's bands across the meadow.
  let crest = smoothstep(0.05, 0.34, v.info.y);
  let gusted = mix(0.84, 1.16, crest);
  let windDir = meadowWindDirection();
  var colour = vec3f(0.0);
  if (field < 1.0) {
    let t = clamp(v.blade.x, 0.0, 1.0);
    let across = v.blade.y;
    let flags = v.look.y;
    let sp = sward.species[v.look.x];
    var albedo = meadowBladeAlbedo(v.foot, v.tip, sp.head, f32((flags & 1u) != 0u), f32((flags & 2u) != 0u), t);
    // Multi-hue botanical wildflower variety (ox-eye daisy ivory, warm meadow buttercup gold, blush clover).
    if (!lying && (flags & 2u) != 0u && t > 0.74) {
      let fPick = f32((v.look.z >> 24u) & 255u) / 255.0;
      let fCol = select(select(vec3f(0.68, 0.44, 0.52), vec3f(0.76, 0.58, 0.06), fPick < 0.80), sward.flower.rgb, fPick < 0.56);
      albedo = mix(albedo, fCol, smoothstep(0.74, 0.84, t));
    }
    // Folded V-midrib shading across grass blades: pale central midrib vein + crisp left/right crease contrast.
    if (!lying) {
      let foldCenter = 1.0 - smoothstep(0.0, 0.24, abs(across));
      let foldSide = select(-1.0, 1.0, across >= 0.0);
      let isDryBlade = f32((flags & 4u) != 0u);
      albedo *= mix(1.0, 1.15, foldCenter * (1.0 - 0.55 * isDryBlade));
      let creaseShade = 1.0 + foldSide * clamp(dot(cross(n, vec3f(0.0, 1.0, 0.0)), L), -0.5, 0.5) * 0.22;
      albedo *= creaseShade;
    }
    // Litter lies under what stands over it, some pieces deeper in it than others.
    let shade = select(meadowBladeShade(t, v.info.w), mix(0.5, 0.92, v.info.w), lying);
    if (!lying) { albedo *= gusted * patchTint; }
    let singe = v.info.z * smoothstep(0.35, 0.92, t);
    if (singe > 0.001) { albedo = mix(albedo, mix(vec3f(0.022, 0.016, 0.011), vec3f(0.11, 0.048, 0.014), smoothstep(0.7, 0.98, t)), singe * 0.88); }
    // Below the snow lying about it the blade is under it; above, it holds a little of what is fresh.
    let rained = rainWetStanding(albedo, 0.6, upFace, world, rainPixelFoot(world), 0.15, 1.0, 0.0, 0.0, v.blade.z, 0.3);
    albedo = rained.albedo;
    let sunDeep = mix(shade, 1.0, 0.15);
    let nDotL = dot(n, L);
    let diffuse = max(nDotL, 0.0) * 0.86 + max(nDotL * 0.5 + 0.5, 0.0) * 0.14;
    // From behind it; a dead leaf lets little through.
    let through = (max(-nDotL, 0.0) * 0.55 + forward * 0.9) * sunDeep * select(1.0, 0.25, lying);
    let throughColour = albedo * meadowBladeThroughTint(f32((flags & 4u) != 0u));
    let gloss = pow(max(dot(n, halfway), 0.0), 24.0) * (0.012 + 0.03 * pow(1.0 - max(dot(n, view), 0.0), 4.0));
    let skyLight = textureSampleLevel(envCube, sampC, normalize(vec3f(n.x * 0.6, max(n.y, 0.15), n.z * 0.6)), 6.0).rgb;
    let canopy = select(meadowBladeCanopy(t), vec3f(1.0), lying);
    let ambient = skyLight * canopy * mix(0.55, 1.0, clamp(n.y * 0.5 + 0.5, 0.0, 1.0)) * shade * topoAmb;
    // Laid over by a gust, a blade's upper face mirrors the sky: the sheen of the wind's bands.
    let sheen = skyLight * (crest * 0.05 * pow(1.0 - max(dot(n, view), 0.0), 2.0) + crest * 0.012) * shade;
    colour = albedo * (direct * diffuse * sunDeep / PI + ambient) + throughColour * direct * through * 0.32 / PI + direct * gloss * sunDeep / PI + sheen;
    colour += lunarSurface(n, view, albedo, 0.76, vec3f(0.034), moonSeen);
    colour += meadowBladeFilm(n, view, halfway, rained.wet, direct * sunDeep) * shade;
    colour *= 1.0 - field;
  }
  if (field > 0.0) {
    // Drawn larger than it is, a blade shows the sward's blades its pixel's line of sight meets, lit as each of them
    // is: standing, turned every way about stems the wind leans, each lit on the face the eye sees (the many, the
    // mean of MEADOW_FIELD_TURNS ways; the one, its own); lying, face up.
    let stem = normalize(upFace + vec3f(windDir.x, 0.0, windDir.y) * (0.25 + 0.6 * v.info.y));
    var lit = vec4f(0.0);
    var facing = vec3f(0.0);
    var oneFace = upFace;
    var oneLit = vec4f(0.0);
    for (var k = 0u; k < MEADOW_FIELD_TURNS; k++) {
      let turn = (f32(k) + 0.5) * (6.2831853 / f32(MEADOW_FIELD_TURNS));
      let leaf = vec3f(cos(turn), 0.22, sin(turn));
      var nk = normalize(leaf - stem * dot(leaf, stem));
      if (dot(nk, view) < 0.0) { nk = -nk; }
      let x = dot(nk, L);
      let gloss = pow(max(dot(nk, halfway), 0.0), 24.0) * (0.012 + 0.03 * pow(1.0 - max(dot(nk, view), 0.0), 4.0));
      let terms = vec4f(max(x, 0.0) * 0.86 + max(x * 0.5 + 0.5, 0.0) * 0.14, max(-x, 0.0), gloss, 0.0);
      lit += terms;
      facing += nk;
      if (k == top.oneTurn) { oneFace = nk; oneLit = terms; }
    }
    lit /= f32(MEADOW_FIELD_TURNS);
    let manyFace = normalize(facing);
    let manySky = textureSampleLevel(envCube, sampC, normalize(vec3f(manyFace.x * 0.6, max(manyFace.y, 0.15), manyFace.z * 0.6)), 6.0).rgb;
    let manyAmbient = manySky * mix(0.55, 1.0, clamp(manyFace.y * 0.5 + 0.5, 0.0, 1.0)) * topoAmb;
    let manySheen = manySky * (crest * 0.05 * pow(1.0 - max(dot(manyFace, view), 0.0), 2.0) + crest * 0.012) * topoAmb;
    var standing = patchTint * gusted * (top.manySun * direct * lit.x / PI + top.manySky * manyAmbient + top.manyThrough * direct * (lit.y * 0.55 + forward * 0.9) * 0.32 / PI)
      + direct * lit.z * top.manyDeep.x / PI + manySheen * top.manyDeep.y;
    standing += lunarSurface(manyFace, view, top.manyAlbedo * patchTint * gusted, 0.76, vec3f(0.034), moonSeen);
    // What lies on the ground, face up, some pieces deeper in the litter than others.
    var floorFace = upFace;
    if (dot(floorFace, view) < 0.0) { floorFace = -floorFace; }
    let floorL = dot(floorFace, L);
    let floorSky = textureSampleLevel(envCube, sampC, normalize(vec3f(floorFace.x * 0.6, max(floorFace.y, 0.15), floorFace.z * 0.6)), 6.0).rgb;
    let floorGloss = pow(max(dot(floorFace, halfway), 0.0), 24.0) * (0.012 + 0.03 * pow(1.0 - max(dot(floorFace, view), 0.0), 4.0));
    let floorShade = 0.71;
    let floorSun = mix(floorShade, 1.0, 0.15);
    let floorAlb = top.lyingAlbedo * mix(vec3f(1.0), patchTint, 0.55);
    var floorLit = floorAlb * (direct * (max(floorL, 0.0) * 0.86 + max(floorL * 0.5 + 0.5, 0.0) * 0.14) * floorSun / PI
      + floorSky * mix(0.55, 1.0, clamp(floorFace.y * 0.5 + 0.5, 0.0, 1.0)) * floorShade * topoAmb)
      + floorAlb * meadowBladeThroughTint(1.0) * direct * (max(-floorL, 0.0) * 0.55 + forward * 0.9) * floorSun * 0.25 * 0.32 / PI
      + direct * floorGloss * floorSun / PI;
    floorLit += lunarSurface(floorFace, view, floorAlb, 0.76, vec3f(0.034), moonSeen);
    var fieldColour = mix(standing, floorLit, top.lying);
    if (top.single > 0.0) {
      // The one piece met, lit as meadowBladeFS lights a blade.
      let oneLying = top.oneLying > 0.5;
      let face = select(oneFace, floorFace, oneLying);
      let terms = select(oneLit, vec4f(max(floorL, 0.0) * 0.86 + max(floorL * 0.5 + 0.5, 0.0) * 0.14, max(-floorL, 0.0), floorGloss, 0.0), oneLying);
      let shade = select(meadowBladeShade(top.oneT, top.oneStature), mix(0.5, 0.92, top.oneStature), oneLying);
      let sunDeep = mix(shade, 1.0, 0.15);
      let albedo = top.oneAlbedo * select(gusted * patchTint, mix(vec3f(1.0), patchTint, 0.55), oneLying);
      let sky = textureSampleLevel(envCube, sampC, normalize(vec3f(face.x * 0.6, max(face.y, 0.15), face.z * 0.6)), 6.0).rgb;
      let canopy = select(meadowBladeCanopy(top.oneT), vec3f(1.0), oneLying);
      let sheen = select(sky * (crest * 0.05 * pow(1.0 - max(dot(face, view), 0.0), 2.0) + crest * 0.012) * shade * topoAmb, vec3f(0.0), oneLying);
      var one = albedo * (direct * terms.x * sunDeep / PI + sky * canopy * mix(0.55, 1.0, clamp(face.y * 0.5 + 0.5, 0.0, 1.0)) * shade * topoAmb)
        + albedo * meadowBladeThroughTint(top.oneDry) * direct * (terms.y * 0.55 + forward * 0.9) * sunDeep * select(1.0, 0.25, oneLying) * 0.32 / PI
        + direct * terms.z * sunDeep / PI + sheen;
      one += lunarSurface(face, view, albedo, 0.76, vec3f(0.034), moonSeen);
      fieldColour = mix(fieldColour, one, top.single);
    }
    // Wet with rain: what the blades drink darkens them a little, the film on them mirrors the sky.
    // (The rain alone: stood above any snow and holding none, the snow is laid below.)
    let fieldRain = rainWetStanding(vec3f(1.0), 0.6, upFace, world, rainPixelFoot(world), 0.15, 1.0, 0.0, 0.0, 1e4, 0.0);
    fieldColour = fieldColour * fieldRain.albedo.x + meadowBladeFilm(manyFace, view, halfway, fieldRain.wet, direct) * mix(top.manyDeep.y, 1.0, top.lying);
    // Snow: a sward lower than the snow lying there is under it, lit as the ground's snow is; a taller one holds a
    // little of what is fresh on its tops.
    let fieldSnow = snowOn(upFace, world, rainPixelFoot(world), 1.0, 0.0, v.lift, 0.3);
    if (fieldSnow.cover > 0.0) {
      let snowSky = textureSampleLevel(envCube, sampC, vec3f(0.0, 1.0, 0.0), 6.0).rgb;
      let snowLit = fieldSnow.albedo * (direct * max(L.y, 0.0) / PI + snowSky)
        + lunarSurface(vec3f(0.0, 1.0, 0.0), view, fieldSnow.albedo, fieldSnow.roughness, vec3f(0.034), moonSeen);
      fieldColour = mix(fieldColour, snowLit, fieldSnow.cover);
    }
    // Scorched by a shot, as its blades are toward their tips.
    let singe = v.info.z * 0.8;
    if (singe > 0.001) { fieldColour = mix(fieldColour, fieldColour * vec3f(0.18, 0.12, 0.08), singe * 0.88); }
    colour += fieldColour * field;
  }
  let samples = select(0xffffffffu, meadowAperiodicSamples(share, v.position.xy, MEADOW_BLADE_SAMPLES, MEADOW_FIELD_SEED), share < 0.999);
  let clip = F.viewProj * vec4f(earthCurve(world - F.camPos.xyz, F.camPos.y), 1.0);
  let depth = select(v.position.z, clamp(clip.z / max(clip.w, 1e-6), 0.0, 1.0), field > 0.0);
  let valleyConcavity = clamp(-baked.b * inDomain * 1.85, 0.0, 1.0);
  return MeadowBladeFieldOut(vec4f(surfaceAirValleys(colour, world, valleyConcavity), 1.0), samples, depth);
}
// The near and middle lists, whose blades are drawn about as large as they are, lie where they are drawn and keep
// the early depth test; the far list's splats lie where their pixels meet the sward.
@fragment fn meadowBladeFS(v: MeadowBladeVarying) -> MeadowBladeOut {
  let out = meadowBladeFragment(v);
  return MeadowBladeOut(out.colour, out.mask);
}
@fragment fn meadowBladeFieldFS(v: MeadowBladeVarying) -> MeadowBladeFieldOut {
  return meadowBladeFragment(v);
}

// ------------------------------------------------------------------------------------------------- basal woven thatch
// World-snapped concentric draped woven basal turf/thatch floor (0..64 m around eye) drawn AFTER 3D botanical flora,
// near/middle blades and far field splats. Early-Z rejects every pixel already hit by a 3D blade, while any sub-blade
// gap viewed vertically straight down on a dense meadow hits shaded seasonal woven thatch instead of bare ground texture.
// Genuinely sparse areas (low cover.r, coastal sand strands, rocky slopes, ploughed fallow, furrows, vineyard trunks,
// garden alleys, roads, buildings, rivers, crater bowls) output sample_mask = 0u (zero fragment kill, TBDR compliant).
struct MeadowThatchVarying {
  @builtin(position) position: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) info: vec2f // x = horizontal distance from eye (m), y = groundY
};
const MEADOW_THATCH_GRID_N: u32 = ${MEADOW_THATCH_GRID}u;
fn meadowThatchOffset(idx: u32) -> f32 {
  let u = f32(idx) / f32(MEADOW_THATCH_GRID_N) * 2.0 - 1.0;
  return sign(u) * (16.0 * abs(u) + 48.0 * u * u);
}
@vertex fn meadowThatchVS(@builtin(vertex_index) vertex: u32) -> MeadowThatchVarying {
  let quad = vertex / 6u;
  let corner = vertex % 6u;
  let qx = quad % MEADOW_THATCH_GRID_N;
  let qz = quad / MEADOW_THATCH_GRID_N;
  let dx = select(0u, 1u, corner == 1u || corner == 2u || corner == 4u);
  let dz = select(0u, 1u, corner == 2u || corner == 4u || corner == 5u);
  let shift = meadowBladeShift();
  let eyeLocal = F.camPos.xyz - shift;
  let anchor = floor(eyeLocal.xz);
  let localXZ = anchor + vec2f(meadowThatchOffset(qx + dx), meadowThatchOffset(qz + dz));
  let uv = (localXZ - cfg.domain.xy) / cfg.domain.z + 0.5;
  let clampedXZ = clamp(uv, vec2f(0.001), vec2f(0.999));
  let domainXZ = (clampedXZ - 0.5) * cfg.domain.z + cfg.domain.xy;
  let gY = meadowBladeDrawnGround(domainXZ);
  let rise = meadowGroundSlope(domainXZ, cfg.domain, elevation);
  let up = normalize(vec3f(-rise.x, 1.0, -rise.y));
  let hDist = length(domainXZ - eyeLocal.xz);
  let lift = 0.013 + 0.00035 * hDist;
  let world = vec3f(domainXZ.x, gY + lift, domainXZ.y) + shift;
  var out: MeadowThatchVarying;
  out.position = F.viewProj * vec4f(earthCurve(world - F.camPos.xyz, F.camPos.y), 1.0);
  out.world = world;
  out.normal = up;
  out.info = vec2f(hDist, gY);
  return out;
}
@fragment fn meadowThatchFS(v: MeadowThatchVarying) -> MeadowBladeOut {
  let shift = meadowBladeShift();
  let local = v.world - shift;
  let uv = (local.xz - cfg.domain.xy) / cfg.domain.z + 0.5;
  if (any(uv <= vec2f(0.002)) || any(uv >= vec2f(0.998))) { return MeadowBladeOut(vec4f(0.0), 0u); }
  let rimFade = 1.0 - smoothstep(48.0, 62.0, v.info.x);
  let waterKeep = smoothstep(cfg.domain.w - 0.04, cfg.domain.w + 0.24, v.info.y);
  let cover = meadowCoverSafe(local.xz);
  let lies = meadowGroundAt(local.xz);
  let crop = meadowCropCode(lies);
  let amount = meadowBladeAmount(cover, lies);

  var weights = meadowMixWeights(cover.g, local.xz);
  var first = 0u;
  if (crop != 0u) { weights = vec3f(1.0, 0.0, 0.0); first = MEADOW_GROUND_MIX + crop; }
  var thatchMean = vec3f(0.0);
  var footMean = vec3f(0.0);
  var thatchStrength = 0.0;
  for (var k = 0u; k < 3u; k++) {
    let w = weights[k];
    if (w <= 0.0) { continue; }
    let m = sward.mixes[first + k];
    thatchMean += w * m.thatch.rgb;
    footMean += w * m.foot.rgb;
    thatchStrength += w * m.thatch.w;
  }

  let toEye = F.camPos.xyz - v.world;
  let dist = max(length(toEye), 1e-4);
  let view = toEye / dist;
  let n = normalize(v.normal);
  let pixelFoot = dist * 2.0 * length(F.camUp.xyz) / max(F.screen.y, 1.0);
  let toward = select(vec2f(0.0, 1.0), normalize(-view.xz), dot(view.xz, view.xz) > 1e-8);
  let rowShare = meadowBladeRowShare(local.xz, lies, pixelFoot, max(abs(dot(view, n)), 0.05), toward, 0.02);
  let litter = select(0.0, clamp(lies.litter / max(amount, 1e-4), 0.0, 1.0), amount > 0.0);

  // Carve cannon craters cleanly down to scorched bare earth so crater bowls are never bridged by thatch.
  var craterKeep = 1.0;
  var craterSoot = 0.0;
  if (cfg.crater.w > 0.5) {
    let cCell = landCraterLookupCell(local.xz, cfg.crater.xy);
    let cLayer = landCraterLayerAt(cCell, cfg.crater.w, landCraterLookup);
    if (cLayer >= 0) {
      let cUV = clamp(landCraterFieldUV(local.xz, cfg.crater.xy, cCell), vec2f(0.015), vec2f(0.985));
      let cField = textureSampleLevel(landCraterField, landSampler, cUV, cLayer, 0.0);
      let inBowl = max(smoothstep(-0.005, -0.028, cField.r), smoothstep(0.55, 0.80, cField.g));
      craterKeep = 1.0 - inBowl;
      craterSoot = smoothstep(0.18, 0.65, cField.g) * (1.0 - inBowl);
    }
  }

  // Organic micro-tuft feathering ONLY on genuinely sparse margins (0 < turfClosed < 1); solid 1.0 on lush dense turf!
  let rawClosed = thatchStrength * smoothstep(0.26, 0.56, amount) * (1.0 - 0.85 * litter) * rowShare * craterKeep * waterKeep * rimFade;
  let edgeGrain = 0.82 + 0.36 * meadowBladeNoise(local.xz * 4.5 + vec2f(13.1, 7.7));
  let turfClosed = select(clamp(rawClosed * edgeGrain, 0.0, 1.0), 1.0, rawClosed >= 0.992);
  let mask = meadowAperiodicSamples(turfClosed, v.position.xy, MEADOW_BLADE_SAMPLES, MEADOW_FIELD_SEED ^ 0x517cc1b7u);
  if (mask == 0u) { return MeadowBladeOut(vec4f(0.0), 0u); }

  let cured = snowCured(v.world);
  let grain = meadowThatchGrain(local.xz, pixelFoot);
  var albedo = mix(thatchMean, footMean, 0.24) * grain;
  albedo = mix(albedo, MEADOW_STRAW_FOOT * 0.82 * grain, cured * 0.86);
  if (craterSoot > 0.001) { albedo = mix(albedo, vec3f(0.022, 0.018, 0.014), craterSoot * 0.82); }

  let wind = meadowWindField(local.xz, F.camPos.w, F.windP[0]);
  let crest = smoothstep(0.05, 0.45, wind.x);
  albedo *= mix(0.88, 1.08, crest);

  let rained = rainWetStanding(albedo, 0.72, n, v.world, rainPixelFoot(v.world), 0.15, 1.0, 0.0, 0.0, 0.02, 0.3);
  albedo = rained.albedo;

  let L = F.sunDir.xyz;
  let landUV = (local.xz - cfg.domain.xy) / cfg.domain.z + 0.5;
  let edge = min(min(landUV.x, 1.0 - landUV.x), min(landUV.y, 1.0 - landUV.y));
  let inDomain = select(0.0, smoothstep(0.0, 0.08, edge), cfg.more.z != 0u);
  let baked = textureSampleLevel(landLight, sampC, clamp(landUV, vec2f(0.0), vec2f(1.0)), 0.0);
  let valleyAO = clamp(1.0 + baked.b * inDomain * 0.52, 0.66, 1.15);
  let skyHorizonAO = mix(1.0, clamp(baked.a, 0.30, 1.0), inDomain);
  let topoAmb = valleyAO * skyHorizonAO;
  albedo *= mix(vec3f(1.0), meadowMacroPatchTint(local.xz, baked.b * inDomain), 0.65);
  let castShadow = meadowShadowVis(local, n);
  let sunSeen = mix(1.0, baked.r, inDomain) * solarShadowVisibility(vec3f(cloudShadowAt(v.world * 0.001, L))).x;
  let direct = sunIlluminance() * sunSeen * solarShadowVisibility(castShadow);
  let moonSeen = vec3f(mix(1.0, baked.g, inDomain)) * lunarShadowVisibility(castShadow);

  // Shaded basal turf sits beneath the standing sward: realistic basal canopy AO (~0.52) matching blade feet seamlessly.
  let basalShade = mix(0.46, 0.68, 1.0 - smoothstep(0.40, 0.95, amount));
  let sunDeep = mix(basalShade, 1.0, 0.14);
  let nDotL = dot(n, L);
  let diffuse = max(nDotL, 0.0) * 0.86 + max(nDotL * 0.5 + 0.5, 0.0) * 0.14;
  let skyLight = textureSampleLevel(envCube, sampC, normalize(vec3f(n.x * 0.6, max(n.y, 0.15), n.z * 0.6)), 6.0).rgb;
  let dryTone = smoothstep(0.68, 1.05, albedo.r / max(albedo.g, 1e-4));
  let canopyTint = mix(vec3f(0.76, 1.0, 0.58), vec3f(1.0, 0.96, 0.86), max(cured, dryTone));
  let ambient = skyLight * canopyTint * mix(0.55, 1.0, clamp(n.y * 0.5 + 0.5, 0.0, 1.0)) * basalShade * topoAmb;
  let halfway = normalize(view + L);
  var col = albedo * (direct * diffuse * sunDeep / PI + ambient);
  col += lunarSurface(n, view, albedo, 0.82, vec3f(0.025), moonSeen);
  col += meadowBladeFilm(n, view, halfway, rained.wet, direct * sunDeep) * basalShade;

  let floorSnow = snowOn(n, v.world, rainPixelFoot(v.world), 1.0, 0.0, 0.02, 0.3);
  if (floorSnow.cover > 0.0) {
    let snowSky = textureSampleLevel(envCube, sampC, vec3f(0.0, 1.0, 0.0), 6.0).rgb;
    let snowLit = floorSnow.albedo * (direct * max(L.y, 0.0) / PI + snowSky)
      + lunarSurface(vec3f(0.0, 1.0, 0.0), view, floorSnow.albedo, floorSnow.roughness, vec3f(0.034), moonSeen);
    col = mix(col, snowLit, floorSnow.cover);
  }
  let valleyConcavity = clamp(-baked.b * inDomain * 1.85, 0.0, 1.0);
  return MeadowBladeOut(vec4f(surfaceAirValleys(col, v.world, valleyConcavity), 1.0), mask);
}
`;
}
