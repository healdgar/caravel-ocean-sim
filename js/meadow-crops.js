// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// What grows on worked ground and what lies under trees, for the meadow's blades (js/wgsl/meadow-blades.js): the crop
// of each of a board's furlongs (js/old-world-board.js) as the year turns, and the litter each kind of tree drops.
// The CPU sets out the ground map when the land or the trees change, and the sward's mixes when the day changes; the
// GPU sows, keeps, thins and draws every stalk, leaf and needle as it does the meadow's grass.
//
// The ground map (rgba8, over the meadow's region): r its furlong's crop (MEADOW_GROUND, low four bits) and the kind
// of tree whose litter lies there (MEADOW_LITTER, high four bits), read at the nearest texel; g how far inside its
// furlong a point lies (MEADOW_GROUND_EDGE_STEP metres a step), read smoothly, so that a crop ends where its furlong
// does and not at the map's texels; b the way its strips run (0 to pi); a how thick the litter lies, read smoothly.
import { OLD_WORLD_LAND } from './old-world.js';
import { CROFT_PATH_HALF, CROFT_SUBPLOT, croftSubplotAt } from './croft-layout.js';
import { CITY_BLOCK_FLOATS } from './old-world-city.js';
import { createFrameYieldBudget } from './task-yield.js';

// A species of a sward: its share of its mix, height and width (m), colour at the foot and tip (linear), how far it
// droops at rest and how stiff it stands; the shares bearing a head (its colour and length along the blade), dry and
// in flower; its shape (MEADOW_SHAPE), how far a lying piece curls or a broad leaf cups, how much its height varies
// from plant to plant, and how far up its stalk a broad leaf begins (a share of its height).
export const MEADOW_SHAPE = Object.freeze({ BLADE: 0, LEAF: 1, OVAL: 2, LOBED: 3, PALMATE: 4, LANCE: 5, NEEDLE: 6, TWIG: 7, STRAP: 8 });
export const meadowSpecies = (share, height, width, foot, tip, droop, stiffness, { head = 0, headColour = [0.13, 0.12, 0.06], headLength = 0.2, dry = 0, flower = 0, shape = MEADOW_SHAPE.BLADE, curl = 0, vary = 0.28, stalk = 0.3 } = {}) =>
  Object.freeze({ share, height, width, foot, tip, droop, stiffness, head, headColour, headLength, dry, flower, shape, curl, vary, stalk });

// The crops a furlong may stand in (r's low four bits); each is mix MEADOW_GROUND_MIX + its code.
export const MEADOW_GROUND = Object.freeze({ NONE: 0, WHEAT: 1, BARLEY: 2, RYE: 3, FALLOW: 4, OLIVES: 5, VINES: 6, GARDEN: 7, MAIZE: 8, BURNT: 9 });
export const MEADOW_GROUND_MIX = 2;
export const MEADOW_GROUND_CROPS = 9;
// The litters (r's high four bits), by the species of tree (js/forest-scenery.js prototypes); each is mix
// MEADOW_LITTER_MIX + its slot.
export const MEADOW_LITTER = Object.freeze({ oak: 0, chestnut: 1, maple: 2, elm: 3, birch: 4, blueberry: 5, palm: 6, royal_palm: 6, ceiba: 7, mangrove: 8, pine: 9, olive: 10, broadleaf: 11, fir: 12, larch: 13 });
export const MEADOW_LITTER_MIX = MEADOW_GROUND_MIX + MEADOW_GROUND_CROPS + 1;
export const MEADOW_LITTERS = 14;
// The metres a step of the ground map's distance inside a furlong.
export const MEADOW_GROUND_EDGE_STEP = 0.05;

const meadowLerp = (a, b, t) => a + (b - a) * t;
const meadowLerp3 = (a, b, t) => [meadowLerp(a[0], b[0], t), meadowLerp(a[1], b[1], t), meadowLerp(a[2], b[2], t)];
const meadowRamp = (a, b, x) => Math.max(0, Math.min(1, (x - a) / (b - a)));
const meadowSmooth = (a, b, x) => { const t = meadowRamp(a, b, x); return t * t * (3 - 2 * t); };
// Days from 'from' to 'day' round the year (0 to 364).
const meadowSince = (day, from) => (((day - from) % 365) + 365) % 365;
// A mix's species, their shares made whole.
const meadowWhole = (species) => {
  const kept = species.filter((s) => s.share > 1e-4), total = kept.reduce((n, s) => n + s.share, 0) || 1;
  return kept.map((s) => ({ ...s, share: s.share / total }));
};

// The winter corns of a temperate coast: sown in early November, reaped from June, the stubble ploughed in October.
// Their height and colour green and ripe (foot, tip), the colour of their heads green and ripe, and the day after
// sowing they are reaped.
const MEADOW_CORNS = Object.freeze({
  [MEADOW_GROUND.WHEAT]: { height: 1.15, width: 0.0095, droop: 0.14, ripeDroop: 0.18, stiffness: 14, reap: 238,
    green: [[0.024, 0.062, 0.015], [0.052, 0.112, 0.025]], ripe: [[0.16, 0.12, 0.045], [0.40, 0.29, 0.095]],
    headGreen: [0.07, 0.13, 0.035], headRipe: [0.43, 0.31, 0.11], headLength: 0.13 },
  [MEADOW_GROUND.BARLEY]: { height: 0.85, width: 0.0105, droop: 0.16, ripeDroop: 0.42, stiffness: 10, reap: 218,
    green: [[0.028, 0.066, 0.019], [0.058, 0.118, 0.030]], ripe: [[0.19, 0.15, 0.07], [0.45, 0.37, 0.17]],
    headGreen: [0.08, 0.14, 0.045], headRipe: [0.49, 0.40, 0.19], headLength: 0.22 },
  [MEADOW_GROUND.RYE]: { height: 1.45, width: 0.0072, droop: 0.18, ripeDroop: 0.26, stiffness: 11, reap: 244,
    green: [[0.025, 0.060, 0.022], [0.050, 0.106, 0.036]], ripe: [[0.15, 0.12, 0.06], [0.33, 0.27, 0.13]],
    headGreen: [0.07, 0.12, 0.05], headRipe: [0.31, 0.25, 0.12], headLength: 0.12 },
});
const MEADOW_SOWN = 305;
const MEADOW_STRAW_FRESH = [[0.17, 0.14, 0.06], [0.34, 0.27, 0.11]], MEADOW_STRAW_GREY = [[0.09, 0.08, 0.06], [0.19, 0.17, 0.12]];
const MEADOW_WEED = [[0.026, 0.078, 0.016], [0.050, 0.150, 0.026]], MEADOW_WEED_DRY = [[0.10, 0.085, 0.04], [0.22, 0.18, 0.085]];
const MEADOW_POPPY = [0.36, 0.03, 0.02];

// A corn on a day: its stalks green, heading, ripening and reaped, then its stubble greying as the weeds come, then
// the ploughed ground. Broadcast on ridges a strip wide, the furrows between bare.
function meadowCornMix(kind, day) {
  const c = MEADOW_CORNS[kind], a = meadowSince(day, MEADOW_SOWN);
  // Broadcast, in gentle ploughed lands with soft grassy drainage swales between.
  const rows = [0, 1, 16, 0.22];
  if (a < 12 || a >= 352) {
    // Ploughed and harrowed: a few weeds on the clods.
    return { density: 0.012, rows, species: [meadowSpecies(1, 0.07, 0.004, ...MEADOW_WEED, 0.5, 6)] };
  }
  if (a < c.reap) {
    const grow = a < 120 ? meadowLerp(0.05, 0.26, meadowRamp(12, 120, a)) : meadowLerp(0.26, 1, meadowSmooth(120, 172, a));
    const ripe = meadowSmooth(188, c.reap - 14, a), heads = meadowSmooth(158, 176, a), flowering = meadowSmooth(170, 182, a) * (1 - meadowSmooth(205, 220, a));
    const [foot, tip] = [meadowLerp3(c.green[0], c.ripe[0], ripe), meadowLerp3(c.green[1], c.ripe[1], ripe)];
    return {
      density: meadowLerp(0.55, 0.92, meadowRamp(12, 70, a)), rows,
      // Dense standing grain shades its own strip floor (furrows stay bare via meadowBladeRowShare).
      thatch: [foot[0] * 0.78, foot[1] * 0.78, foot[2] * 0.78, Math.max(0, Math.min(0.65, (grow - 0.35) * 1.05))],
      species: meadowWhole([
        meadowSpecies(0.80, c.height * grow, c.width * meadowLerp(0.6, 1, grow), foot, tip, meadowLerp(c.droop, c.ripeDroop, ripe), c.stiffness,
          { head: 0.92 * heads, headColour: meadowLerp3(c.headGreen, c.headRipe, ripe), headLength: c.headLength, dry: 0.04 + 0.05 * ripe, vary: 0.18 }),
        // Poppies and corn-marigold among it, flowering as it heads.
        meadowSpecies(0.11, 0.62 * c.height * grow, 0.004, meadowLerp3(MEADOW_WEED[0], MEADOW_WEED_DRY[0], ripe), meadowLerp3(MEADOW_WEED[1], MEADOW_WEED_DRY[1], ripe),
          0.25, 9, { head: 0.6 * flowering, headColour: MEADOW_POPPY, headLength: 0.1, vary: 0.32 }),
        meadowSpecies(0.09, 0.30 * Math.max(grow, 0.4), 0.007, ...MEADOW_WEED, 0.55, 6, { vary: 0.38 }),
      ]),
    };
  }
  // Reaped: the stubble, a hand high, fresh gold greying through the autumn as the weeds come up in it.
  const after = meadowRamp(c.reap, 352, a), [foot, tip] = [meadowLerp3(MEADOW_STRAW_FRESH[0], MEADOW_STRAW_GREY[0], after), meadowLerp3(MEADOW_STRAW_FRESH[1], MEADOW_STRAW_GREY[1], after)];
  return {
    density: meadowLerp(0.5, 0.38, after), rows,
    species: meadowWhole([
      meadowSpecies(meadowLerp(0.92, 0.6, after), 0.2 * (c.height / 1.15), 0.0045, foot, tip, 0.06, 18, { vary: 0.12 }),
      meadowSpecies(meadowLerp(0.05, 0.3, after), 0.12, 0.006, ...MEADOW_WEED, 0.5, 6, { vary: 0.35 }),
      meadowSpecies(meadowLerp(0.03, 0.1, after), 0.32, 0.004, ...MEADOW_WEED_DRY, 0.3, 9, { head: 0.4, headColour: [0.16, 0.12, 0.07], vary: 0.3 }),
    ]),
  };
}

// The fallow, its year of rest: weeds grazed green in winter and spring, ploughed through the late spring, dry and
// thin through the summer, greening again with the first rains.
function meadowFallowMix(day) {
  const green = Math.max(1 - meadowSmooth(85, 100, day), meadowSmooth(300, 320, day)), ploughed = meadowSmooth(92, 105, day) * (1 - meadowSmooth(160, 175, day));
  const dryness = meadowSmooth(150, 180, day) * (1 - meadowSmooth(290, 315, day));
  const [foot, tip] = [meadowLerp3(MEADOW_WEED[0], MEADOW_WEED_DRY[0], dryness), meadowLerp3(MEADOW_WEED[1], MEADOW_WEED_DRY[1], dryness)];
  return {
    density: meadowLerp(meadowLerp(0.32, 0.72, green), 0.012, ploughed),
    species: meadowWhole([
      meadowSpecies(0.55, meadowLerp(0.14, 0.28, green) * (1 - 0.6 * ploughed), 0.004, foot, tip, 0.5, 7, { head: 0.15, headColour: [0.15, 0.12, 0.07], dry: 0.05 }),
      meadowSpecies(0.30, 0.12, 0.010, foot, tip, 0.6, 5, { flower: 0.08 * green }),
      // Thistle and dock, standing taller and dry.
      meadowSpecies(0.15, 0.5 * (1 - 0.7 * ploughed), 0.008, ...MEADOW_WEED_DRY, 0.2, 12, { head: 0.5, headColour: [0.18, 0.10, 0.14], headLength: 0.12, vary: 0.4 }),
    ]),
  };
}

// The ground under the olives of a close: grazed short, green from the first rains to May, straw through the summer.
function meadowOliveFloorMix(day) {
  const dryness = meadowSmooth(140, 170, day) * (1 - meadowSmooth(290, 320, day));
  const [foot, tip] = [meadowLerp3([0.030, 0.080, 0.018], MEADOW_WEED_DRY[0], dryness), meadowLerp3([0.056, 0.140, 0.030], MEADOW_WEED_DRY[1], dryness)];
  return {
    density: 0.68,
    thatch: [foot[0] * 0.80, foot[1] * 0.80, foot[2] * 0.80, 0.72],
    species: meadowWhole([
      meadowSpecies(0.62, 0.16, 0.003, foot, tip, 0.55, 7, { head: 0.12, headColour: [0.16, 0.13, 0.08], dry: 0.06 }),
      meadowSpecies(0.25, 0.08, 0.011, foot, tip, 0.65, 5, { flower: 0.06 * (1 - dryness) }),
      meadowSpecies(0.13, 0.45, 0.008, ...MEADOW_WEED_DRY, 0.2, 12, { head: 0.5, headColour: [0.18, 0.10, 0.14], headLength: 0.12, vary: 0.4 }),
    ]),
  };
}

// A vineyard's floor under the physical 3D trellised vine rows (js/vineyard-continuum.js, spaced 2.35 m apart at
// across = k * 2.35): hoed bare sandy earth directly beneath the vine trunks and wheel-tracks, with a narrow,
// sun-dappled low grass-and-clover strip running down the centre of each alley (across = (k + 0.5) * 2.35).
function meadowVineMix(day) {
  const dryness = meadowSmooth(145, 195, day) * (1 - meadowSmooth(290, 325, day));
  const foot = meadowLerp3([0.044, 0.082, 0.020], [0.118, 0.094, 0.042], dryness);
  const tip = meadowLerp3([0.088, 0.152, 0.036], [0.228, 0.184, 0.082], dryness);
  return {
    density: 0.42,
    rows: [2.35, 0.38, 0, 0],
    plants: [0, 1],
    species: meadowWhole([
      meadowSpecies(0.65, 0.13, 0.0035, foot, tip, 0.55, 7, { dry: 0.28 + 0.36 * dryness, vary: 0.40 }),
      meadowSpecies(0.22, 0.07, 0.0085, foot, tip, 0.65, 5, { flower: 0.03 * (1 - dryness), vary: 0.28 }),
      meadowSpecies(0.13, 0.20, 0.004, ...MEADOW_WEED_DRY, 0.35, 9, { head: 0.16, headColour: [0.24, 0.19, 0.10], headLength: 0.05, vary: 0.35 }),
    ]),
  };
}

// A kitchen garden's segmented beds of emerald chard, sage brassica, spring lettuce and flowering herbs,
// broken into ~5.4 m beds by bare loamy walking alleys and cross-paths (plants.x < 0 in js/wgsl/meadow-blades.js).
function meadowGardenMix(day) {
  const summer = meadowSmooth(120, 160, day) * (1 - meadowSmooth(260, 300, day));
  return {
    density: 0.78, rows: [1.85, 0.68, 0, 0], plants: [-6.4, 0.84],
    species: meadowWhole([
      // Warm deep emerald leafy chard, spinach & kitchen herbs.
      meadowSpecies(0.36, meadowLerp(0.46, 0.38, summer), 0.13, [0.024, 0.074, 0.015], [0.052, 0.145, 0.024], 0.42, 9, { shape: MEADOW_SHAPE.LEAF, curl: 0.42, vary: 0.34, stalk: 0.18 }),
      // Muted warm sage-green cabbage & culinary brassica (zero cyan cast).
      meadowSpecies(0.24, meadowLerp(0.42, 0.34, summer), 0.15, [0.036, 0.076, 0.024], [0.076, 0.134, 0.042], 0.48, 8, { shape: MEADOW_SHAPE.LEAF, curl: 0.48, vary: 0.30, stalk: 0.12 }),
      // Bright spring-green lettuces and low salad greens.
      meadowSpecies(0.22, 0.18, 0.11, [0.044, 0.115, 0.018], [0.095, 0.215, 0.032], 0.58, 6, { shape: MEADOW_SHAPE.LEAF, curl: 0.50, vary: 0.26, stalk: 0.08, flower: 0.04 * summer }),
      // Upright leeks, shallots & flowering summer herbs (warm yellow-cream umbels in summer).
      meadowSpecies(0.18, 0.40, 0.011, [0.034, 0.086, 0.020], [0.068, 0.152, 0.032], 0.18, 12, { vary: 0.22, head: 0.34 * summer, headColour: [0.42, 0.36, 0.12], headLength: 0.12 }),
    ]),
  };
}

// The maize of a hot coast: sown with the rains, tasselled at midsummer, reaped as it dries; then its stalks.
function meadowMaizeMix(day) {
  const a = meadowSince(day, 110);
  if (a >= 200) {
    const after = meadowRamp(200, 364, a);
    return { density: meadowLerp(0.3, 0.12, after), rows: [0.9, 0.5, 0, 0], plants: [0.4, 0.55], species: meadowWhole([
      meadowSpecies(0.7, 0.9, 0.02, ...MEADOW_STRAW_FRESH, 0.25, 14, { vary: 0.3 }),
      meadowSpecies(0.3 + 0.4 * after, 0.35, 0.008, ...MEADOW_WEED, 0.45, 7, { vary: 0.35 }),
    ]) };
  }
  const grow = meadowSmooth(5, 85, a), ripe = meadowSmooth(130, 190, a), heads = meadowSmooth(70, 85, a);
  return { density: meadowLerp(0.4, 0.62, grow), rows: [0.9, 0.5, 0, 0], plants: [0.4, 0.55], species: meadowWhole([
    meadowSpecies(0.9, 2.2 * Math.max(grow, 0.05), 0.07 * meadowLerp(0.4, 1, grow), meadowLerp3([0.035, 0.095, 0.025], [0.18, 0.15, 0.07], ripe), meadowLerp3([0.065, 0.17, 0.04], [0.36, 0.30, 0.13], ripe),
      0.45, 10, { head: 0.35 * heads, headColour: meadowLerp3([0.30, 0.26, 0.10], [0.32, 0.24, 0.10], ripe), headLength: 0.1, vary: 0.1 }),
    meadowSpecies(0.1, 0.4, 0.008, ...MEADOW_WEED, 0.45, 7, { vary: 0.35 }),
  ]) };
}

// Scorched war-burnt field (BOARD_STANDS.BURNT): blackened ash earth with ultra-sparse charred stubble.
function meadowBurntMix() {
  return {
    density: 0.035,
    thatch: [0.018, 0.015, 0.013, 0.85],
    species: [meadowSpecies(1, 0.075, 0.004, [0.014, 0.012, 0.010], [0.032, 0.028, 0.022], 0.35, 14, { dry: 0.95, vary: 0.45 })],
  };
}

// The crops of each MEADOW_GROUND code on a day of the year (0 to 364, the northern year's).
// Each is a mix: its density, its species, its rows (how far apart, the share of a row planted, a ploughed strip's
// width and the bare furrow between strips), its plants along a row (how far apart, the share of that planted) and
// what grows between its rows (a code, or none: bare).
export function meadowCropMixes(day) {
  const d = ((Math.round(day) % 365) + 365) % 365;
  const mixes = [];
  for (let code = 1; code <= MEADOW_GROUND_CROPS; code++) {
    const mix = code <= MEADOW_GROUND.RYE ? meadowCornMix(code, d) : code === MEADOW_GROUND.FALLOW ? meadowFallowMix(d) : code === MEADOW_GROUND.OLIVES ? meadowOliveFloorMix(d)
      : code === MEADOW_GROUND.VINES ? meadowVineMix(d) : code === MEADOW_GROUND.GARDEN ? meadowGardenMix(d) : code === MEADOW_GROUND.MAIZE ? meadowMaizeMix(d) : meadowBurntMix();
    mixes.push({ rows: [0, 1, 0, 0], plants: [0, 1], between: -1, ...mix });
  }
  return mixes;
}

// What each kind of tree drops: its leaf (length and width in metres, shape, fresh and old colours at the stalk and
// the tip, how far it curls as it dries), whether it sheds all at once in the autumn, how thickly it lies and the
// twigs among it.
const MEADOW_TWIG = [[0.050, 0.038, 0.026], [0.085, 0.064, 0.042]];
const MEADOW_LITTER_KINDS = Object.freeze([
  { leaf: [0.10, 0.062, MEADOW_SHAPE.LOBED], fresh: [[0.13, 0.075, 0.030], [0.20, 0.12, 0.045]], old: [[0.065, 0.045, 0.028], [0.10, 0.07, 0.04]], curl: 0.55, deciduous: true },
  { leaf: [0.18, 0.050, MEADOW_SHAPE.LANCE], fresh: [[0.18, 0.11, 0.035], [0.27, 0.17, 0.05]], old: [[0.07, 0.048, 0.028], [0.11, 0.075, 0.042]], curl: 0.45, deciduous: true },
  { leaf: [0.10, 0.110, MEADOW_SHAPE.PALMATE], fresh: [[0.21, 0.075, 0.025], [0.31, 0.10, 0.03]], old: [[0.075, 0.045, 0.028], [0.11, 0.065, 0.04]], curl: 0.5, deciduous: true },
  { leaf: [0.09, 0.050, MEADOW_SHAPE.OVAL], fresh: [[0.20, 0.14, 0.04], [0.29, 0.21, 0.06]], old: [[0.07, 0.05, 0.03], [0.11, 0.08, 0.045]], curl: 0.4, deciduous: true },
  { leaf: [0.05, 0.036, MEADOW_SHAPE.OVAL], fresh: [[0.24, 0.17, 0.04], [0.35, 0.26, 0.06]], old: [[0.08, 0.06, 0.035], [0.12, 0.09, 0.05]], curl: 0.35, deciduous: true },
  { leaf: [0.025, 0.014, MEADOW_SHAPE.OVAL], fresh: [[0.16, 0.04, 0.03], [0.22, 0.06, 0.04]], old: [[0.07, 0.04, 0.03], [0.10, 0.06, 0.04]], curl: 0.3, deciduous: true, thin: 0.5 },
  { leaf: [0.60, 0.032, MEADOW_SHAPE.STRAP], fresh: [[0.14, 0.11, 0.06], [0.21, 0.17, 0.09]], old: [[0.08, 0.065, 0.045], [0.12, 0.10, 0.065]], curl: 0.15, deciduous: false, thin: 0.75 },
  { leaf: [0.12, 0.035, MEADOW_SHAPE.LANCE], fresh: [[0.12, 0.08, 0.035], [0.17, 0.11, 0.05]], old: [[0.06, 0.045, 0.03], [0.09, 0.065, 0.04]], curl: 0.4, deciduous: true },
  { leaf: [0.10, 0.045, MEADOW_SHAPE.OVAL], fresh: [[0.16, 0.12, 0.04], [0.24, 0.19, 0.06]], old: [[0.07, 0.055, 0.03], [0.10, 0.08, 0.045]], curl: 0.25, deciduous: false },
  { leaf: [0.15, 0.0016, MEADOW_SHAPE.NEEDLE], fresh: [[0.16, 0.075, 0.03], [0.22, 0.105, 0.04]], old: [[0.08, 0.055, 0.035], [0.11, 0.075, 0.045]], curl: 0.1, deciduous: false },
  { leaf: [0.06, 0.012, MEADOW_SHAPE.LANCE], fresh: [[0.08, 0.08, 0.05], [0.11, 0.11, 0.07]], old: [[0.06, 0.05, 0.035], [0.09, 0.075, 0.05]], curl: 0.3, deciduous: false, thin: 0.7 },
  { leaf: [0.09, 0.050, MEADOW_SHAPE.OVAL], fresh: [[0.16, 0.10, 0.04], [0.24, 0.15, 0.055]], old: [[0.07, 0.05, 0.03], [0.10, 0.07, 0.04]], curl: 0.45, deciduous: true },
  // Balsam fir: flat needles two centimetres long, kept eight years or so and shed the year round, rust-brown
  // when they fall and dark as they rot, a deep mat with its twigs.
  { leaf: [0.022, 0.0019, MEADOW_SHAPE.NEEDLE], fresh: [[0.15, 0.065, 0.025], [0.21, 0.095, 0.035]], old: [[0.06, 0.04, 0.025], [0.085, 0.055, 0.032]], curl: 0.08, deciduous: false },
  // Tamarack: soft needles in tufts, two and a half centimetres, gold in October and all down by November, then
  // tawny through the winter.
  { leaf: [0.026, 0.0009, MEADOW_SHAPE.NEEDLE], fresh: [[0.36, 0.22, 0.045], [0.48, 0.31, 0.06]], old: [[0.11, 0.065, 0.032], [0.15, 0.09, 0.042]], curl: 0.12, deciduous: true },
]);
if (MEADOW_LITTER_KINDS.length !== MEADOW_LITTERS) throw Error('A litter for every slot');

// Each kind of tree's litter on a day of the year: a deciduous tree's fresh in the autumn, rotting through the winter
// and thin by the summer; an evergreen's the same all year. `calendar` (js/forest-phenology.js forestLitterCalendar:
// a slot's { fall, bare, floor }, days as the north has them) is when each kind drops its leaves where it grows; a
// kind it does not hold drops them from early October to late November, as southern New England's trees do.
export function meadowLitterMixes(day, calendar = null) {
  const d = ((Math.round(day) % 365) + 365) % 365;
  return MEADOW_LITTER_KINDS.map((k, slot) => {
    // How much of a deciduous litter is this year's fall: falling as its leaves do, rotting from some six weeks after
    // they are all down to the next summer. One that keeps its leaves through a warm winter drops fewer.
    const when = calendar?.get(slot), from = when?.fall ?? 278, bare = when?.bare ?? 330, since = meadowSince(d, from);
    const fall = (1 - (when?.floor ?? 0)) * (since <= bare - from + 45 ? meadowSmooth(0, bare - from, since) : 1 - meadowSmooth(bare - from + 45, bare - from + 235, since));
    const fresh = k.deciduous ? meadowLerp(0.12, 0.78, fall) : 0.5;
    const [length, width, shape] = k.leaf;
    return {
      density: (k.thin ?? 1) * (k.deciduous ? meadowLerp(0.62, 1, fall) : 0.92),
      species: meadowWhole([
        meadowSpecies(0.86 * fresh, length, width, ...k.fresh, 0, 1, { shape, curl: k.curl, vary: 0.3 }),
        meadowSpecies(0.86 * (1 - fresh), length * 0.85, width * 0.8, ...k.old, 0, 1, { shape, curl: k.curl * 0.6, vary: 0.35 }),
        meadowSpecies(0.14, shape === MEADOW_SHAPE.STRAP ? 0.9 : 0.24, shape === MEADOW_SHAPE.STRAP ? 0.012 : 0.0065, ...MEADOW_TWIG, 0, 1, { shape: MEADOW_SHAPE.TWIG, curl: 0.08, vary: 0.5 }),
      ]),
    };
  });
}

// The day of the year (0 to 364) whose growth a date sees at a latitude: south of the line the seasons turn half a
// year apart, so its day is moved by half a year.
export function meadowGrowthDay(dateMs, latitude = 40) {
  if (!Number.isFinite(dateMs)) return null;
  const date = new Date(dateMs), year = date.getUTCFullYear();
  const day = Math.floor((dateMs - Date.UTC(year, 0, 1)) / 86400000);
  return ((day + (latitude < 0 ? 182 : 0)) % 365 + 365) % 365;
}

const meadowHashUnit = (n) => {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
// The crop a furlong stands in: its corn wheat, barley or rye as its number falls (maize on a hot coast), and its
// olive close, vineyard or garden a garden where olives and vines do not grow.
function meadowGroundCodeOf(use, id, tropical, arid = false) {
  if (use.wild) return MEADOW_GROUND.NONE;
  if (arid) {
    // Hyper-arid desert boards (Hormuz, Alexandria, Callao): open desert furlongs stay bare sunlit sand/reg,
    // keeping planted ground strictly inside irrigated walled gardens & oasis plots.
    if (use.kind === OLD_WORLD_LAND.GARDEN) return MEADOW_GROUND.GARDEN;
    if (use.kind === OLD_WORLD_LAND.BURNT) return MEADOW_GROUND.BURNT;
    return MEADOW_GROUND.NONE;
  }
  switch (use.kind) {
    case OLD_WORLD_LAND.CORN: {
      if (tropical) return MEADOW_GROUND.MAIZE;
      const u = meadowHashUnit(id + 1);
      return u < 0.55 ? MEADOW_GROUND.WHEAT : u < 0.85 ? MEADOW_GROUND.BARLEY : MEADOW_GROUND.RYE;
    }
    case OLD_WORLD_LAND.FALLOW: return MEADOW_GROUND.FALLOW;
    case OLD_WORLD_LAND.OLIVES: return tropical ? MEADOW_GROUND.GARDEN : MEADOW_GROUND.OLIVES;
    case OLD_WORLD_LAND.VINES: return tropical ? MEADOW_GROUND.GARDEN : MEADOW_GROUND.VINES;
    case OLD_WORLD_LAND.GARDEN: return MEADOW_GROUND.GARDEN;
    case OLD_WORLD_LAND.BURNT: return MEADOW_GROUND.BURNT;
    default: return MEADOW_GROUND.NONE;
  }
}

const meadowInsideFigure = (fig, x, z) => {
  let inside = false;
  for (let k = 0, m = fig.length / 2, l = m - 1; k < m; l = k++) {
    const ax = fig[2 * l], az = fig[2 * l + 1], bx = fig[2 * k], bz = fig[2 * k + 1];
    if ((bz > z) !== (az > z) && x < ax + (bx - ax) * (z - az) / (bz - az)) inside = !inside;
  }
  return inside;
};
// The ground map's furlongs: every texel inside a worked furlong its crop, how far inside it lies and the way its
// strips run, from the furlong's own figure. Where the board's index has cleared a furlong's wooded corner, or where
// any road, rural lane, street, paved square, bridge or building runs across the furlong, nothing is sown there and
// the smooth edge distance tapers cleanly down to the road/lot boundary. Set out once a board and region; the litter
// is laid over a copy (layMeadowLitter).
export function bakeMeadowGroundFields({ region, board, port = null, city = null, size, tropical = false, arid = false }) {
  const map = new Uint8Array(size * size * 4);
  if (!region || !board?.figures || !board?.uses) return map;
  const span = region.span, x0 = region.x - span * 0.5, z0 = region.z - span * 0.5, step = span / size, inv = size / span;
  const bSize = board.size, bIndex = board.index, bSpan = board.span ?? span;
  const bx0 = (board.origin?.x ?? region.x) - bSpan * 0.5, bz0 = (board.origin?.z ?? region.z) - bSpan * 0.5, bCell = bSpan / bSize;
  const steps = 255 * MEADOW_GROUND_EDGE_STEP;
  board.uses.forEach((use, id) => {
    const isGarden = !use.wild && use.kind === OLD_WORLD_LAND.GARDEN;
    const code = meadowGroundCodeOf(use, id, tropical, arid), fig = board.figures[id];
    if ((!code && !isGarden) || !fig || fig.length < 6) return;
    const m = fig.length / 2;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let k = 0; k < m; k++) {
      const x = fig[2 * k], z = fig[2 * k + 1];
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const i0 = Math.max(0, Math.floor((minX - x0) * inv)), i1 = Math.min(size - 1, Math.floor((maxX - x0) * inv));
    const j0 = Math.max(0, Math.floor((minZ - z0) * inv)), j1 = Math.min(size - 1, Math.floor((maxZ - z0) * inv));
    if (i0 > i1 || j0 > j1) return;
    const heading = use.heading || 0;
    const lie = (((heading % Math.PI) + Math.PI) % Math.PI) / Math.PI;
    const lieByte = Math.min(255, Math.round(lie * 255));
    for (let j = j0; j <= j1; j++) {
      const wz = z0 + (j + 0.5) * step;
      const cj = Math.floor((wz - bz0) / bCell);
      for (let i = i0; i <= i1; i++) {
        const wx = x0 + (i + 0.5) * step;
        const ci = Math.floor((wx - bx0) / bCell);
        // A cell of the index whose middle lies in the furlong and that holds none was cleared for its wood.
        if (bIndex && ci >= 0 && cj >= 0 && ci < bSize && cj < bSize && bIndex[cj * bSize + ci] === 0
          && meadowInsideFigure(fig, bx0 + (ci + 0.5) * bCell, bz0 + (cj + 0.5) * bCell)) continue;
        let inside = false, best = Infinity;
        for (let k = 0, l = m - 1; k < m; l = k++) {
          const ax = fig[2 * l], az = fig[2 * l + 1], bx = fig[2 * k], bz = fig[2 * k + 1];
          if ((bz > wz) !== (az > wz) && wx < ax + (bx - ax) * (wz - az) / (bz - az)) inside = !inside;
          const dx = bx - ax, dz = bz - az, len = dx * dx + dz * dz;
          const t = len > 1e-9 ? Math.max(0, Math.min(1, ((wx - ax) * dx + (wz - az) * dz) / len)) : 0;
          const ex = wx - ax - dx * t, ez = wz - az - dz * t, d2 = ex * ex + ez * ez;
          if (d2 < best) best = d2;
        }
        if (!inside) continue;
        // Where a neighbouring index cell inside this furlong was cleared for wood, taper edge distance to its boundary too.
        if (bIndex && ci >= 0 && cj >= 0 && ci < bSize && cj < bSize) {
          for (let dj = -1; dj <= 1; dj++) {
            const nj = cj + dj;
            if (nj < 0 || nj >= bSize) continue;
            for (let di = -1; di <= 1; di++) {
              if (di === 0 && dj === 0) continue;
              const ni = ci + di;
              if (ni < 0 || ni >= bSize || bIndex[nj * bSize + ni] !== 0) continue;
              const cx = bx0 + (ni + 0.5) * bCell, cz = bz0 + (nj + 0.5) * bCell;
              if (!meadowInsideFigure(fig, cx, cz)) continue;
              const dx = Math.max(bx0 + ni * bCell - wx, 0, wx - (bx0 + (ni + 1) * bCell));
              const dz = Math.max(bz0 + nj * bCell - wz, 0, wz - (bz0 + (nj + 1) * bCell));
              const d2 = dx * dx + dz * dz;
              if (d2 < best) best = d2;
            }
          }
        }
        const o = (j * size + i) * 4;
        if (isGarden) {
          const sub = croftSubplotAt(id, heading, wx, wz, tropical);
          if (sub.onPath) {
            map[o] = MEADOW_GROUND.NONE;
            map[o + 1] = 0;
            map[o + 2] = 0;
            continue;
          }
          let subCode = MEADOW_GROUND.NONE;
          if (sub.kind === CROFT_SUBPLOT.KITCHEN_BEDS) subCode = MEADOW_GROUND.GARDEN;
          else if (sub.kind === CROFT_SUBPLOT.VINE_CLOSE) subCode = MEADOW_GROUND.VINES;
          else if (
            sub.kind === CROFT_SUBPLOT.ORCHARD_APPLE ||
            sub.kind === CROFT_SUBPLOT.ORCHARD_FIG ||
            sub.kind === CROFT_SUBPLOT.OLIVE_CLOSE
          ) subCode = MEADOW_GROUND.OLIVES;
          if (!subCode) {
            map[o] = MEADOW_GROUND.NONE;
            map[o + 1] = 0;
            map[o + 2] = 0;
            continue;
          }
          const edge = Math.min(Math.sqrt(best), Math.max(0, sub.pathDist - CROFT_PATH_HALF));
          map[o] = subCode;
          map[o + 1] = Math.min(255, Math.round(Math.min(edge, steps) / MEADOW_GROUND_EDGE_STEP));
          map[o + 2] = Math.min(255, Math.round((sub.plotHeading / Math.PI) * 255));
          continue;
        }
        map[o] = code;
        map[o + 1] = Math.min(255, Math.round(Math.min(Math.sqrt(best), steps) / MEADOW_GROUND_EDGE_STEP));
        map[o + 2] = lieByte;
      }
    }
  });

  // Carve EVERY road, rural lane, street, bridge, paved plaza, and building footprint out of worked crop fields
  // so crops never bury roads or paths anywhere across the region (desktop OR mobile).
  const shoulderM = Math.max(2.6, 0.71 * step + 1.1);
  const ox = board.origin?.x ?? region.x, oz = board.origin?.z ?? region.z;
  const carveCropSegment = (ax, az, bx, bz, hw) => {
    const clearR = Math.max(hw, step * 0.45);
    const maxR = clearR + shoulderM;
    const minX = Math.min(ax, bx) - maxR, maxX = Math.max(ax, bx) + maxR;
    const minZ = Math.min(az, bz) - maxR, maxZ = Math.max(az, bz) + maxR;
    if (maxX < x0 || minX > x0 + span || maxZ < z0 || minZ > z0 + span) return;
    const i0 = Math.max(0, Math.floor((minX - x0) * inv)), i1 = Math.min(size - 1, Math.floor((maxX - x0) * inv));
    const j0 = Math.max(0, Math.floor((minZ - z0) * inv)), j1 = Math.min(size - 1, Math.floor((maxZ - z0) * inv));
    const dx = bx - ax, dz = bz - az, lenSq = dx * dx + dz * dz;
    const invLenSq = lenSq > 1e-8 ? 1 / lenSq : 0;
    for (let j = j0; j <= j1; j++) {
      const wz = z0 + (j + 0.5) * step, row = j * size;
      for (let i = i0; i <= i1; i++) {
        const o = (row + i) * 4;
        if (map[o] === 0 && map[o + 1] === 0) continue;
        const wx = x0 + (i + 0.5) * step;
        const t = invLenSq ? Math.max(0, Math.min(1, ((wx - ax) * dx + (wz - az) * dz) * invLenSq)) : 0;
        const d = Math.hypot(wx - (ax + dx * t), wz - (az + dz * t));
        if (d <= clearR) {
          map[o] = 0; map[o + 1] = 0; map[o + 2] = 0;
        } else if (d < maxR) {
          const edgeByte = Math.min(255, Math.round((d - clearR) / MEADOW_GROUND_EDGE_STEP));
          if (edgeByte < map[o + 1]) map[o + 1] = edgeByte;
        }
      }
    }
  };
  const carveCropStarPoly = (poly, pad = 0.8) => {
    const rad = poly?.rad;
    if (!Array.isArray(rad) || rad.length < 3) {
      if (Number.isFinite(poly?.mean) && poly.mean > 0) carveCropSegment(poly.x, poly.z, poly.x, poly.z, poly.mean + pad);
      return;
    }
    const n = rad.length, maxR = (poly.R ?? Math.max(...rad)) + pad + shoulderM;
    const i0 = Math.max(0, Math.floor((poly.x - maxR - x0) * inv)), i1 = Math.min(size - 1, Math.floor((poly.x + maxR - x0) * inv));
    const j0 = Math.max(0, Math.floor((poly.z - maxR - z0) * inv)), j1 = Math.min(size - 1, Math.floor((poly.z + maxR - z0) * inv));
    for (let j = j0; j <= j1; j++) {
      const dz = z0 + (j + 0.5) * step - poly.z, row = j * size;
      for (let i = i0; i <= i1; i++) {
        const o = (row + i) * 4;
        if (map[o] === 0 && map[o + 1] === 0) continue;
        const dx = x0 + (i + 0.5) * step - poly.x, d = Math.hypot(dx, dz);
        if (d > maxR) continue;
        const a = (Math.atan2(dz, dx) / (2 * Math.PI)) * n, idx = Math.floor(a), f = a - idx;
        const r = rad[((idx % n) + n) % n] * (1 - f) + rad[(((idx + 1) % n) + n) % n] * f;
        const edge = d - (r + pad);
        if (edge <= 0) {
          map[o] = 0; map[o + 1] = 0; map[o + 2] = 0;
        } else if (edge < shoulderM) {
          const edgeByte = Math.min(255, Math.round(edge / MEADOW_GROUND_EDGE_STEP));
          if (edgeByte < map[o + 1]) map[o + 1] = edgeByte;
        }
      }
    }
  };
  const carveCropOBB = (cx, cz, cosY, sinY, hw, hd) => {
    const ext = Math.hypot(hw + shoulderM, hd + shoulderM);
    if (cx + ext < x0 || cx - ext > x0 + span || cz + ext < z0 || cz - ext > z0 + span) return;
    const i0 = Math.max(0, Math.floor((cx - ext - x0) * inv)), i1 = Math.min(size - 1, Math.floor((cx + ext - x0) * inv));
    const j0 = Math.max(0, Math.floor((cz - ext - z0) * inv)), j1 = Math.min(size - 1, Math.floor((cz + ext - z0) * inv));
    for (let j = j0; j <= j1; j++) {
      const dz = z0 + (j + 0.5) * step - cz, row = j * size;
      for (let i = i0; i <= i1; i++) {
        const o = (row + i) * 4;
        if (map[o] === 0 && map[o + 1] === 0) continue;
        const dx = x0 + (i + 0.5) * step - cx;
        const lx = dx * cosY - dz * sinY, lz = dx * sinY + dz * cosY;
        const qx = Math.max(0, Math.abs(lx) - hw), qz = Math.max(0, Math.abs(lz) - hd);
        if (qx === 0 && qz === 0) {
          map[o] = 0; map[o + 1] = 0; map[o + 2] = 0;
        } else {
          const d = Math.hypot(qx, qz);
          if (d < shoulderM) {
            const edgeByte = Math.min(255, Math.round(d / MEADOW_GROUND_EDGE_STEP));
            if (edgeByte < map[o + 1]) map[o + 1] = edgeByte;
          }
        }
      }
    }
  };

  for (const road of board.roads ?? []) {
    for (let k = 1; k < road.length; k++) carveCropSegment(road[k - 1][0], road[k - 1][1], road[k][0], road[k][1], 3.2);
  }
  const lanes = board.lanes ?? [];
  for (let k = 0; k + 3 < lanes.length; k += 4) {
    carveCropSegment(ox + lanes[k], oz + lanes[k + 1], ox + lanes[k + 2], oz + lanes[k + 3], 1.55);
  }
  for (const st of board.streets ?? []) {
    const pts = st?.pts;
    if (!pts || pts.length < 2) continue;
    const hw = st.kind === 'road' ? Math.max(st.hw || 3.0, 3.0) : st.kind === 'quay' ? Math.max(st.hw || 3.4, 3.4) : Math.max(1.35, (st.hw || 2.0) + 0.45);
    for (let k = 1; k < pts.length; k++) carveCropSegment(pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1], hw);
  }
  for (const br of board.bridges ?? port?.country?.bridges ?? []) {
    const hl = Math.max(4, (br.length || 10) * 0.5 + 2.0);
    const hw = Math.max(br.halfWidth || 2.8, 2.8) + 0.6;
    carveCropSegment(br.x - br.ux * hl, br.z - br.uz * hl, br.x + br.ux * hl, br.z + br.uz * hl, hw);
  }
  for (const sq of board.squares ?? []) {
    if (sq.kind === 'park') continue;
    carveCropStarPoly(sq, 0.8);
  }
  for (const lot of board.lots ?? []) {
    carveCropOBB(lot.x, lot.z, lot.c ?? 1, lot.s ?? 0, (lot.w || 6) * 0.5 + 1.0, (lot.d || 6) * 0.5 + 1.0);
  }
  if (port?.streets) {
    for (const list of [port.streets.ways, port.streets.cityWays]) {
      for (const way of list ?? []) {
        if (way?.poly) { carveCropStarPoly(way.poly, 0.7); continue; }
        const pts = way?.points;
        if (!pts || pts.length < 2) continue;
        const fallbackHw = Math.max(1.2, (way.halfWidth ?? way.width * 0.5) || 2.0);
        for (let k = 1; k < pts.length; k++) {
          const hw = Math.max(
            Number.isFinite(pts[k - 1][2]) && pts[k - 1][2] > 0 ? pts[k - 1][2] * 0.5 : fallbackHw,
            Number.isFinite(pts[k][2]) && pts[k][2] > 0 ? pts[k][2] * 0.5 : fallbackHw,
          ) + 0.45;
          carveCropSegment(pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1], hw);
        }
      }
    }
  }
  const blocks = city?.blocks;
  if (blocks?.length >= CITY_BLOCK_FLOATS) {
    for (let o = 0; o + CITY_BLOCK_FLOATS <= blocks.length; o += CITY_BLOCK_FLOATS) {
      const bx = blocks[o], bz = blocks[o + 2], yaw = blocks[o + 3], w = blocks[o + 4], d = blocks[o + 5];
      if (w > 0 && d > 0) carveCropOBB(bx, bz, Math.cos(yaw), Math.sin(yaw), w * 0.5 + 1.0, d * 0.5 + 1.0);
    }
  }
  for (const inst of port?.instances ?? []) {
    if (!Number.isFinite(inst?.x) || !Number.isFinite(inst?.z)) continue;
    const yaw = inst.yaw || 0;
    carveCropOBB(inst.x, inst.z, Math.cos(yaw), Math.sin(yaw), (inst.width || 8) * 0.5 + 1.0, (inst.length || 8) * 0.5 + 1.0);
  }

  return map;
}

// A tree's litter: as wide as its crown and a little more, thickest under it; a shrub's and a palm's thinner.
function meadowLitterOf(proto) {
  const slot = MEADOW_LITTER[proto?.species] ?? MEADOW_LITTER.broadleaf;
  const crown = proto?.crownRadius ?? proto?.crownRadiusMetres ?? 6;
  const weight = proto?.species === 'blueberry' ? 0.55 : slot === MEADOW_LITTER.palm ? 0.8 : 1;
  return { slot, crown, weight };
}

function meadowSectionOverlapsRegion(section, region) {
  const sr = section?.region;
  if (!sr || !Number.isFinite(sr.x) || !Number.isFinite(sr.z) || !Number.isFinite(sr.span)) return true;
  const maxD = (region.span + sr.span) * 0.5 + 24;
  return Math.abs(sr.x - region.x) <= maxD && Math.abs(sr.z - region.z) <= maxD;
}

export function meadowTreesOverlapParts(region, trees) {
  if (!region || !trees?.sections) return [];
  const out = [];
  for (const section of trees.sections) {
    if (!meadowSectionOverlapsRegion(section, region)) continue;
    for (const part of section.parts ?? []) {
      if (part?.length >= 12) out.push(part);
    }
  }
  return out;
}

// Which of the forest's trees stand on a region, as a signature: when it is unchanged the litter is too.
export function meadowTreesSignature(region, trees) {
  if (!region || !trees?.sections) return '';
  const half = region.span * 0.5 + 20;
  let count = 0, sum = 0;
  for (const section of trees.sections) {
    if (!meadowSectionOverlapsRegion(section, region)) continue;
    for (const part of section.parts ?? []) {
      for (let k = 0; k + 11 < part.length; k += 12) {
        const x = part[k], z = part[k + 2];
        if (Math.abs(x - region.x) > half || Math.abs(z - region.z) > half || part[k + 1] < -100) continue;
        count++; sum += x * 0.37 + z * 0.61 + part[k + 3];
      }
    }
  }
  return `${count}:${sum.toFixed(2)}`;
}

// Clears litter channels (high nibble of r + alpha) in-place while preserving crop fields, edges, and strip angles.
export function clearMeadowLitter(map) {
  if (!(map instanceof Uint8Array)) return;
  for (let o = 0; o < map.length; o += 4) {
    map[o] &= 15;
    map[o + 3] = 0;
  }
}

// The litter under every tree standing on the region, laid into a ground map's high bits of r (whose litter) and a
// (how thick): where crowns overlap, the thickest.
function layMeadowLitterPartRange(map, part, kStart, kEnd, x0, z0, step, inv, size, kinds) {
  let laid = 0;
  const pad = 20 + 1.5 * step;
  const minX = x0 - pad, maxX = x0 + size * step + pad, minZ = z0 - pad, maxZ = z0 + size * step + pad;
  for (let k = kStart; k < kEnd; k += 12) {
    const x = part[k], z = part[k + 2];
    if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
    const y = part[k + 1], scale = part[k + 3], kind = kinds[part[k + 8] | 0];
    if (!kind || !(scale > 0) || y < -100) continue;
    const reach = Math.max(1.2, Math.min(16, kind.crown * scale * 0.9)) * 1.12;
    const outer = reach + 1.5 * step;
    const i0 = Math.max(0, Math.floor((x - outer - x0) * inv)), i1 = Math.min(size - 1, Math.floor((x + outer - x0) * inv));
    const j0 = Math.max(0, Math.floor((z - outer - z0) * inv)), j1 = Math.min(size - 1, Math.floor((z + outer - z0) * inv));
    if (i0 > i1 || j0 > j1) continue;
    const inv2 = 1 / (reach * reach), rim = (outer * outer) * inv2, slotBits = kind.slot << 4;
    for (let j = j0; j <= j1; j++) {
      const dz = z0 + (j + 0.5) * step - z, dz2 = dz * dz * inv2;
      if (dz2 >= rim) continue;
      for (let i = i0; i <= i1; i++) {
        const dx = x0 + (i + 0.5) * step - x, d2 = dx * dx * inv2 + dz2;
        if (d2 >= rim) continue;
        const o = (j * size + i) * 4;
        if (d2 >= 1) {
          if (map[o + 3] === 0) map[o] = (map[o] & 15) | slotBits;
          continue;
        }
        const f = 1 - d2, b = Math.round(f * Math.sqrt(f) * kind.weight * 255);
        if (b > map[o + 3]) {
          if (map[o + 3] === 0) laid++;
          map[o + 3] = b;
          map[o] = (map[o] & 15) | slotBits;
        }
      }
    }
  }
  return laid;
}

export function layMeadowLitter(map, { region, size, trees }) {
  if (!region || !trees?.sections || !trees?.prototypes) return 0;
  const span = region.span, x0 = region.x - span * 0.5, z0 = region.z - span * 0.5, step = span / size, inv = size / span;
  const kinds = trees.prototypes.map(meadowLitterOf);
  let laid = 0;
  for (const section of trees.sections) {
    if (!meadowSectionOverlapsRegion(section, region)) continue;
    for (const part of section.parts ?? []) {
      const limit = part.length - (part.length % 12);
      if (limit > 0) laid += layMeadowLitterPartRange(map, part, 0, limit, x0, z0, step, inv, size, kinds);
    }
  }
  return laid;
}

export async function layMeadowLitterAsync(map, { region, size, trees, isCancelled = () => false, budgetMs = 4 } = {}) {
  if (!region || !trees?.sections || !trees?.prototypes) return 0;
  const span = region.span, x0 = region.x - span * 0.5, z0 = region.z - span * 0.5, step = span / size, inv = size / span;
  const kinds = trees.prototypes.map(meadowLitterOf);
  const pause = createFrameYieldBudget({ budgetMs });
  const CHUNK_FLOATS = 1024 * 12;
  let laid = 0;
  for (const section of trees.sections) {
    if (isCancelled()) return -1;
    if (!meadowSectionOverlapsRegion(section, region)) continue;
    for (const part of section.parts ?? []) {
      const limit = part.length - (part.length % 12);
      for (let k = 0; k < limit; k += CHUNK_FLOATS) {
        if (isCancelled()) return -1;
        laid += layMeadowLitterPartRange(map, part, k, Math.min(limit, k + CHUNK_FLOATS), x0, z0, step, inv, size, kinds);
        const wait = pause();
        if (wait) await wait;
      }
    }
  }
  return isCancelled() ? -1 : laid;
}
