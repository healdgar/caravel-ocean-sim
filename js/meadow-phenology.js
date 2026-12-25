// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Unified 365-day seasonal & climate phenology for both the continuous GPU sward (js/meadow-grass.js) and the
// per-species 3D Botanical Flora Continuum (js/botanical-flora.js). Synced with terrain.setCalendar(dateMs, climate)
// and js/forest-phenology.js so meadows, wildflowers, seed panicles, basal thatch, crops, litter and trees turn
// through the year together.
import { climateDayTempC, climateDayPrecipMm } from './weather-state.js';
import { meadowSpecies, MEADOW_SHAPE } from './meadow-crops.js';

const MP_DAY_MS = 86400000;
const mpDate = (day) => Date.UTC(1551, 0, 1) + (((Math.round(day) % 365) + 365) % 365) * MP_DAY_MS;
const mpClamp01 = (v) => Math.max(0, Math.min(1, v));
const mpClamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mpLerp = (a, b, t) => a + (b - a) * t;
const mpLerp3 = (a, b, t) => [mpLerp(a[0], b[0], t), mpLerp(a[1], b[1], t), mpLerp(a[2], b[2], t)];
const mpSmooth = (a, b, x) => { const t = mpClamp01((x - a) / (b - a || 1)); return t * t * (3 - 2 * t); };
// Smooth bump over a wrapped 365-day window [start..peakStart..peakEnd..end].
function mpYearWindow(day, start, peakStart, peakEnd, end) {
  const since = (a, b) => (((a - b) % 365) + 365) % 365;
  const span = since(end, start), d = since(day, start);
  if (d > span) return 0;
  const rise = since(peakStart, start), fallStart = since(peakEnd, start);
  if (d < rise) return mpSmooth(0, Math.max(rise, 1), d);
  if (d > fallStart) return 1 - mpSmooth(fallStart, Math.max(span, fallStart + 1), d);
  return 1;
}

// Semantic botanical organ classes encoded in vertex high-word bits [16..23] of assets/botanical-flora/atlas.bin.gz.
// Allows live seasonal GPU transformation (culm/head emergence, flower blooming, dry leaf curing, winter height).
export const BOTANICAL_ORGAN = Object.freeze({
  BASAL: 0, // prostrate/lax lower rosette leaf (stays close to ground, cures earliest)
  LIVE: 1,  // upright/arching live green blade or broad leaf
  DRY: 2,   // senescent/straw outer leaf
  CULM: 3,  // flowering stalk/stem (scales with culmShow; collapses cleanly in winter)
  HEAD: 4,  // seed panicle, spikelet, awn, or ovoid head (emerges late spring -> summer)
  PETAL: 5, // wildflower corolla petals (emerges in spring bloom drifts)
  DISK: 6,  // wildflower center disk / stamen
});

// 16 individual 3D botanical species prototypes baked into assets/botanical-flora/atlas.bin.gz:
//   0..9   Portugal / Temperate native species (Estremadura c. 1550-1650)
//   10..15 Tropical / Caribbean native species (c. 1550)
export const BOTANICAL_FLORA_TYPES = Object.freeze([
  'wildOat-a', 'wildOat-b', 'brome-a', 'cocksfoot-a', 'cocksfoot-b',
  'ribwort-a', 'ryegrass-clump', 'clover-daisy', 'field-poppy', 'upland-thyme-fescue',
  'broomsedge-a', 'broomsedge-b', 'sourPaspalum', 'nutSedge', 'carpet-tuft', 'strand-sandbur',
]);
export const BOTANICAL_FLORA_PORTUGAL_COUNT = 10;
export const BOTANICAL_FLORA_SEASON_ROLES = 3; // lowland, upland, margin
// 4 roles x 5 vec4f = 320 bytes (roles 0..2 + global vec4f + flower palette).
export const BOTANICAL_FLORA_SEASON_BYTES = 256;

// Seasonal palette anchors (linear RGB) calibrated to match js/wgsl/meadow-blades.js & js/meadow-crops.js.
const MEADOW_PALETTE = Object.freeze({
  springFoot: [0.022, 0.076, 0.012],
  springTip: [0.054, 0.156, 0.022],
  summerLushFoot: [0.029, 0.076, 0.016],
  summerLushTip: [0.064, 0.142, 0.026],
  summerStrawFoot: [0.125, 0.104, 0.044],
  summerStrawTip: [0.275, 0.222, 0.092],
  autumnFoot: [0.078, 0.064, 0.024],
  autumnTip: [0.172, 0.128, 0.044],
  winterMildFoot: [0.044, 0.062, 0.020],
  winterMildTip: [0.098, 0.104, 0.038],
  winterHardFoot: [0.088, 0.074, 0.035],
  winterHardTip: [0.188, 0.154, 0.072],
  tropWetFoot: [0.030, 0.104, 0.017],
  tropWetTip: [0.066, 0.194, 0.030],
  tropDryFoot: [0.098, 0.088, 0.036],
  tropDryTip: [0.210, 0.172, 0.070],
  desertFoot: [0.145, 0.112, 0.056],
  desertTip: [0.285, 0.228, 0.118],
  desertSageFoot: [0.088, 0.092, 0.054],
  desertSageTip: [0.168, 0.162, 0.096],
});

// Derives smooth climate parameters from a coast's weather climate record (js/weather-state.js).
export function meadowClimateProfile(swardName, climate = null, latitude = climate?.latitude ?? 39) {
  const koppen = climate?.koppenCode || '';
  const isHyperArid = koppen === 'BWh' || koppen === 'BWk' || (climate?.climate === 'arid' && (climate?.annualPrecipMm ?? 999) < 260);
  const isDesert = swardName === 'desert' || isHyperArid || koppen === 'BSh' || koppen === 'BSk' || climate?.climate === 'arid';
  const tropical = !isDesert && (swardName === 'tropical' || climate?.forestPackKind === 'subtropical');
  if (isDesert) {
    return { tropical: false, desert: true, hyperArid: isHyperArid || swardName === 'desert', winterHardness: 0.05, summerDrought: 1.0, tropicalDryStrength: 0, springShiftDays: -25 };
  }
  if (!climate) {
    return tropical
      ? { tropical: true, desert: false, hyperArid: false, winterHardness: 0, summerDrought: 0, tropicalDryStrength: 0.62, springShiftDays: 0 }
      : { tropical: false, desert: false, hyperArid: false, winterHardness: 0.12, summerDrought: 0.78, tropicalDryStrength: 0, springShiftDays: -22 };
  }
  const south = latitude < 0 ? 182 : 0;
  let coldest = Infinity, warmest = -Infinity, summerRain = 0, winterRain = 0, springTemp = 0;
  for (let m = 0; m < 12; m++) {
    const day = ((15 + m * 30.4 + south) % 365 + 365) % 365;
    const ms = mpDate(day);
    const t = climateDayTempC(climate, ms, latitude);
    const p = climateDayPrecipMm(climate, ms) * 30.4;
    coldest = Math.min(coldest, t);
    warmest = Math.max(warmest, t);
    if (m >= 5 && m <= 8) summerRain += p; // Jun..Sep (northern equivalent)
    if (m === 11 || m <= 2) winterRain += p; // Dec..Mar
    if (m >= 2 && m <= 4) springTemp += t / 3;
  }
  const winterHardness = mpClamp01((9.0 - coldest) / 14.0);
  // Mediterranean dry summer: low Jun-Sep rain relative to winter rain and warm summer >= 19 C.
  const dryRatio = winterRain > 20 ? 1 - mpClamp01((summerRain / Math.max(winterRain, 1)) / 0.85) : 0.45;
  const summerDrought = tropical ? 0 : mpClamp01(dryRatio * mpSmooth(16.5, 22.5, warmest) * (1 - 0.55 * winterHardness));
  const tropicalDryStrength = tropical ? mpClamp01(0.38 + 0.42 * (1 - mpClamp01(winterRain / Math.max(summerRain, 40)))) : 0;
  const springShiftDays = tropical ? 0 : mpClamp((11.5 - springTemp) * 3.2, -32, 32);
  return { tropical, winterHardness, summerDrought, tropicalDryStrength, springShiftDays };
}

// Per-role seasonal metrics on a northern-equivalent day of year (0..364, after meadowGrowthDay hemisphere shift).
// Roles: 0 = lowland hay/pasture, 1 = upland hill pasture/savanna, 2 = margin/coastal strand.
export function meadowSeasonMetrics(swardName, day = 90, climate = null, latitude = climate?.latitude ?? 39, drought = 0) {
  const d0 = ((Number.isFinite(day) ? day : 90) % 365 + 365) % 365;
  const simDrought = mpClamp01(Number.isFinite(drought) ? drought : 0);
  const prof = meadowClimateProfile(swardName, climate, latitude);

  if (prof.desert) {
    // True arid desert & xeric steppe calendar (Hormuz, Alexandria, Red Sea, Saharan/Atacama coasts):
    // short sparse sun-cured golden-straw tufts & dusty saltbush scrub with ZERO lush turf carpet or basal thatch.
    const briefWinterRain = mpYearWindow(d0, 335, 25, 70, 115) * (prof.hyperArid ? 0.22 : 0.48) * (1 - simDrought);
    const roles = [0, 1, 2].map((role) => {
      const dryness = mpClamp01((prof.hyperArid ? 0.90 : 0.74) - briefWinterRain * (role === 2 ? 0.24 : 0.16) + simDrought * 0.14);
      const heightScale = mpLerp(prof.hyperArid ? 0.42 : 0.58, prof.hyperArid ? 0.56 : 0.76, briefWinterRain) * (role === 1 ? 0.82 : 1.0);
      const densityScale = (prof.hyperArid ? (role === 1 ? 0.14 : role === 2 ? 0.28 : 0.20) : (role === 1 ? 0.30 : role === 2 ? 0.46 : 0.38)) * (1 - 0.30 * simDrought);
      const leafFoot = mpLerp3(MEADOW_PALETTE.desertSageFoot, MEADOW_PALETTE.desertFoot, dryness);
      const leafTip = mpLerp3(MEADOW_PALETTE.desertSageTip, MEADOW_PALETTE.desertTip, dryness);
      return {
        role,
        heightScale,
        densityScale,
        droopAdd: 0.06 + 0.08 * dryness,
        freshGreen: briefWinterRain * 0.25,
        dryness,
        senescence: dryness * 0.65,
        dormancy: 0,
        headScale: mpClamp01(0.35 + 0.40 * mpYearWindow(d0, 60, 110, 180, 240)),
        flowerScale: 0,
        thatchStrength: 0.0, // Desert sand & stony reg show cleanly between sparse scrub tufts (ZERO green thatch mat!)
        thatchColor: [0.22, 0.175, 0.102],
        leafFootTint: leafFoot,
        leafTipTint: leafTip,
      };
    });
    return { swardName: 'desert', day: d0, profile: prof, flowerColor: [0.46, 0.38, 0.20], roles };
  }

  if (prof.tropical) {
    // Caribbean tropical calendar: dry season peaks Feb-Apr (day 30..110), lush wet season Jun-Nov (day 150..320).
    const drySeason = mpYearWindow(d0, 345, 45, 105, 155) * prof.tropicalDryStrength;
    const wetPeak = mpYearWindow(d0, 130, 175, 305, 355);
    const roles = [0, 1, 2].map((role) => {
      const droughtRole = role === 0 ? 0.55 : role === 1 ? 1.0 : 0.85;
      const dryness = mpClamp01(Math.max(drySeason * droughtRole, simDrought * (role === 0 ? 0.78 : 0.96)));
      const heightScale = mpLerp(role === 2 ? 0.85 : 0.96, 1.08, wetPeak) * (1 - 0.34 * dryness);
      const headScale = mpClamp01(0.22 + 0.78 * mpYearWindow(d0, 145, 200, 320, 20));
      const flowerScale = mpClamp01(0.25 + 0.75 * mpYearWindow(d0, 115, 165, 290, 355) * (1 - 0.5 * dryness) * (1 - 0.65 * simDrought));
      const thatchBase = role === 2 ? [0.095, 0.085, 0.045] : mpLerp3([0.036, 0.068, 0.018], [0.088, 0.076, 0.032], dryness * 0.85 + (role === 1 ? 0.14 : 0));
      return {
        role,
        heightScale,
        densityScale: role === 2 ? 1.0 : mpLerp(1.0, 0.86, dryness),
        droopAdd: 0.08 * dryness + 0.10 * simDrought,
        freshGreen: wetPeak * (1 - dryness),
        dryness,
        senescence: dryness * 0.45,
        dormancy: 0,
        headScale,
        flowerScale,
        thatchStrength: role === 2 ? 0.0 : 1.0, // tropical coastal sand strand has NO thatch mat: sand shows between tufts
        thatchColor: thatchBase,
        leafFootTint: mpLerp3(MEADOW_PALETTE.tropWetFoot, MEADOW_PALETTE.tropDryFoot, dryness),
        leafTipTint: mpLerp3(MEADOW_PALETTE.tropWetTip, MEADOW_PALETTE.tropDryTip, dryness),
      };
    });
    return { swardName: 'tropical', day: d0, profile: prof, flowerColor: [0.58, 0.54, 0.28], roles };
  }

  // Temperate / Mediterranean / Northern calendar (shifted by springShiftDays).
  const d = ((d0 - prof.springShiftDays) % 365 + 365) % 365;
  const winter = mpYearWindow(d, 322, 355, 42, 84);
  const springFlush = mpYearWindow(d, 58, 95, 148, 190);
  const summerPeak = mpYearWindow(d, 138, 178, 240, 285);
  const autumn = mpYearWindow(d, 242, 275, 318, 352);
  // Mediterranean autumn rain green-up softens October/November dry straw slightly at the foot.
  const autumnGreenup = mpYearWindow(d, 278, 302, 330, 15) * prof.summerDrought * (1 - prof.winterHardness);

  const roles = [0, 1, 2].map((role) => {
    // Lowland hay holds valley moisture; upland hill pasture & margins bake dry in Mediterranean summer.
    const roleDrought = role === 0 ? 0.56 : role === 1 ? 0.94 : 1.0;
    const summerDry = Math.max(summerPeak * prof.summerDrought * roleDrought, simDrought * (role === 0 ? 0.78 : 0.96));
    const winterDormancy = winter * mpLerp(0.55, 1.0, prof.winterHardness);
    const winterCure = winter * mpLerp(0.38, 0.92, prof.winterHardness);
    const autumnDry = autumn * (0.34 + 0.36 * prof.summerDrought * roleDrought - 0.16 * autumnGreenup);

    const dryness = mpClamp01(Math.max(summerDry, winterCure, autumnDry));
    const senescence = mpClamp01(autumn * 0.78 + winterDormancy * 0.45 + simDrought * 0.35);
    const freshGreen = mpClamp01(springFlush * (1 - 0.65 * summerDry) + autumnGreenup * 0.30) * (1 - 0.78 * simDrought);

    // Height: short dormant winter turf -> rapid spring growth -> tall summer hay/seeding -> matted autumn.
    const winterMinH = mpLerp(0.44, 0.28, prof.winterHardness) * (role === 1 ? 0.90 : 1.0);
    const growthCurve = mpClamp01(1 - winter);
    const summerLift = (role === 0 ? 1.08 : role === 2 ? 1.06 : 0.98) * (1 - 0.16 * summerDry);
    const autumnMat = 1 - 0.28 * autumn;
    const heightScale = mpClamp(mpLerp(winterMinH, summerLift, growthCurve) * autumnMat * (1 - 0.24 * simDrought), 0.25, 1.12);

    const densityScale = mpClamp(1 - 0.16 * winterDormancy - 0.10 * summerDry * (role === 1 ? 1.0 : 0.5) - 0.10 * simDrought, 0.68, 1.0);
    const droopAdd = 0.22 * winterDormancy + 0.16 * autumn + 0.08 * summerDry + 0.12 * simDrought;

    // Seed heads emerge late April -> peak Jun-Jul -> shatter through Aug-Sep -> zero in winter.
    const headScale = mpClamp01(mpYearWindow(d, 108, 148, 212, 268) * (1 - winter));
    // Wildflowers peak April-May (spring flush), linger slightly into early summer, zero in winter.
    const flowerScale = mpClamp01(mpYearWindow(d, 72, 104, 152, 198) * (1 - 0.75 * summerDry) * (1 - winter));

    // Blend seasonal leaf palette: spring emerald -> summer lush/straw -> autumn russet-ochre -> winter dormant.
    // On northern/boreal coasts (Maine, Scotland, Nova Scotia), temper bright spring lime into cool coastal olive-moss & heath!
    const isBoreal = swardName === 'boreal';
    const winterFoot = mpLerp3(MEADOW_PALETTE.winterMildFoot, MEADOW_PALETTE.winterHardFoot, prof.winterHardness);
    const winterTip = mpLerp3(MEADOW_PALETTE.winterMildTip, MEADOW_PALETTE.winterHardTip, prof.winterHardness);
    let leafFoot = mpLerp3(MEADOW_PALETTE.summerLushFoot, MEADOW_PALETTE.springFoot, freshGreen);
    let leafTip = mpLerp3(MEADOW_PALETTE.summerLushTip, MEADOW_PALETTE.springTip, freshGreen);
    if (isBoreal) {
      const borealFoot = role === 1 ? [0.036, 0.060, 0.022] : [0.024, 0.066, 0.018];
      const borealTip = role === 1 ? [0.074, 0.104, 0.034] : [0.050, 0.116, 0.028];
      leafFoot = mpLerp3(leafFoot, borealFoot, 0.74);
      leafTip = mpLerp3(leafTip, borealTip, 0.76);
    }
    leafFoot = mpLerp3(leafFoot, MEADOW_PALETTE.summerStrawFoot, summerDry * 0.88);
    leafTip = mpLerp3(leafTip, MEADOW_PALETTE.summerStrawTip, summerDry * 0.92);
    leafFoot = mpLerp3(leafFoot, MEADOW_PALETTE.autumnFoot, autumn * 0.78);
    leafTip = mpLerp3(leafTip, MEADOW_PALETTE.autumnTip, autumn * 0.82);
    leafFoot = mpLerp3(leafFoot, winterFoot, winter * 0.88);
    leafTip = mpLerp3(leafTip, winterTip, winter * 0.90);

    // Woven basal turf/thatch floor color (slightly darker shaded version of the turf's own foot + cured dead mat).
    const springThatch = isBoreal
      ? (role === 1 ? [0.044, 0.056, 0.022] : [0.028, 0.052, 0.017])
      : (role === 1 ? [0.040, 0.068, 0.019] : [0.028, 0.062, 0.013]);
    const summerThatch = role === 0 ? [0.056, 0.072, 0.022] : [0.104, 0.088, 0.036];
    const autumnThatch = [0.068, 0.060, 0.024];
    const winterThatch = mpLerp3([0.048, 0.056, 0.022], [0.082, 0.068, 0.032], prof.winterHardness);
    let thatchColor = mpLerp3(springThatch, summerThatch, mpClamp01(summerPeak * (0.45 + 0.55 * prof.summerDrought * roleDrought)));
    thatchColor = mpLerp3(thatchColor, autumnThatch, autumn * 0.75);
    thatchColor = mpLerp3(thatchColor, winterThatch, winter * 0.90);

    return {
      role,
      heightScale,
      densityScale,
      droopAdd,
      freshGreen,
      dryness,
      senescence,
      dormancy: winterDormancy,
      headScale,
      flowerScale,
      thatchStrength: 1.0, // closed European pasture/meadow/margin turf over woven thatch
      thatchColor,
      leafFootTint: leafFoot,
      leafTipTint: leafTip,
    };
  });

  // Spring daisies/clover bright ivory-white; boreal coastal heath shifts gently toward pale cream & heather-violet.
  const flowerColor = swardName === 'boreal'
    ? mpLerp3([0.62, 0.58, 0.56], [0.58, 0.46, 0.58], summerPeak * 0.55)
    : mpLerp3([0.66, 0.66, 0.58], [0.68, 0.58, 0.28], summerPeak * 0.45);
  return { swardName: swardName === 'boreal' ? 'boreal' : 'portugal', day: d0, profile: prof, flowerColor, roles };
}

// Modulates a single species definition by its role's live seasonal metrics.
function mpSeasonaliseSpecies(base, roleState, {
  isBroadleaf = false,
  isProstrate = false,
  isAnnual = false,
  dryBias = 1.0,
  springPoppy = false,
} = {}) {
  const hScale = roleState.heightScale * (isAnnual ? mpLerp(0.55, 1.05, Math.max(roleState.freshGreen, roleState.headScale)) : 1.0);
  const height = Math.max(0.05, base.height * hScale);
  const droop = mpClamp(base.droop + roleState.droopAdd * (isProstrate ? 0.35 : 0.85), 0.08, 0.96);

  // Pull base species colour cleanly toward the seasonal palette while preserving inter-species hue character.
  const shift = mpClamp01(0.52 + 0.42 * Math.max(roleState.dryness, roleState.dormancy, roleState.senescence));
  const foot = mpLerp3(base.foot, roleState.leafFootTint, shift * (isBroadleaf ? 0.72 : 0.90));
  const tip = mpLerp3(base.tip, roleState.leafTipTint, shift * (isBroadleaf ? 0.74 : 0.92));

  const dry = mpClamp01(base.dry * (1 - 0.65 * roleState.freshGreen) + roleState.dryness * (isProstrate ? 0.75 : 0.62) * dryBias + roleState.dormancy * 0.25);
  const head = mpClamp01(base.head * roleState.headScale);
  const headColour = springPoppy
    ? base.headColour
    : mpLerp3(base.headColour, [0.34, 0.28, 0.12], mpClamp01(roleState.dryness * 0.8 + roleState.headScale * 0.35));
  const flower = mpClamp01(base.flower * roleState.flowerScale);

  return meadowSpecies(base.share, height, base.width, foot, tip, droop, base.stiffness, {
    head: springPoppy ? base.head * roleState.flowerScale : head,
    headColour,
    headLength: base.headLength,
    dry,
    flower,
    shape: base.shape,
    curl: base.curl,
    vary: base.vary,
    stalk: base.stalk,
  });
}

// Returns the three seasonal wild meadow mixes (lowland, upland, margin) + flower colour for packMeadowSward.
// Every dense turf mix includes prostrate/lax basal rosette blades (droop 0.80-0.94) so vertical look-down sees
// dense horizontal criss-crossing foliage over the woven seasonal basal thatch floor (never bare soil).
export function meadowSeasonalWildMixes(swardName, day = 90, climate = null, latitude = climate?.latitude ?? 39, drought = 0) {
  const state = meadowSeasonMetrics(swardName, day, climate, latitude, drought);
  const [r0, r1, r2] = state.roles;

  if (state.swardName === 'desert') {
    const mixes = [
      // 0: Arid desert plain / sabkha & sand margin — sparse low desert stipa/aristida bunchgrass & dry halophyte scrub
      {
        density: 0.24 * r0.densityScale,
        thatch: [...r0.thatchColor, 0.0],
        species: [
          mpSeasonaliseSpecies(meadowSpecies(0.45, 0.26, 0.0032, [0.140, 0.108, 0.052], [0.270, 0.215, 0.108], 0.42, 11, { head: 0.28, headColour: [0.30, 0.24, 0.13], headLength: 0.24, dry: 0.86 }), r0, { dryBias: 1.15 }),
          mpSeasonaliseSpecies(meadowSpecies(0.35, 0.19, 0.0046, [0.092, 0.090, 0.052], [0.172, 0.160, 0.094], 0.56, 9, { dry: 0.72 }), r0),
          mpSeasonaliseSpecies(meadowSpecies(0.20, 0.14, 0.0062, [0.118, 0.096, 0.050], [0.220, 0.180, 0.096], 0.68, 8, { dry: 0.84 }), r0, { isProstrate: true }),
        ],
      },
      // 1: Stony desert reg & wind-scoured upland ridge — ultra-sparse dry desert tussocks
      {
        density: 0.14 * r1.densityScale,
        thatch: [...r1.thatchColor, 0.0],
        species: [
          mpSeasonaliseSpecies(meadowSpecies(0.60, 0.20, 0.0028, [0.148, 0.112, 0.055], [0.280, 0.222, 0.114], 0.36, 12, { head: 0.24, headColour: [0.30, 0.24, 0.13], headLength: 0.22, dry: 0.90 }), r1, { dryBias: 1.2 }),
          mpSeasonaliseSpecies(meadowSpecies(0.40, 0.15, 0.0042, [0.096, 0.092, 0.054], [0.178, 0.164, 0.096], 0.52, 10, { dry: 0.78 }), r1),
        ],
      },
      // 2: Wadi depression / desert oasis fringe — dusty sage, coastal saltbush & sun-cured desert reeds
      {
        density: 0.34 * r2.densityScale,
        thatch: [...r2.thatchColor, 0.0],
        species: [
          mpSeasonaliseSpecies(meadowSpecies(0.42, 0.32, 0.0040, [0.110, 0.098, 0.050], [0.215, 0.184, 0.094], 0.44, 10, { head: 0.32, headColour: [0.28, 0.23, 0.12], headLength: 0.22, dry: 0.74 }), r2),
          mpSeasonaliseSpecies(meadowSpecies(0.36, 0.22, 0.0052, [0.074, 0.088, 0.048], [0.138, 0.148, 0.084], 0.58, 8, { dry: 0.56 }), r2),
          mpSeasonaliseSpecies(meadowSpecies(0.22, 0.16, 0.0068, [0.126, 0.102, 0.052], [0.236, 0.194, 0.100], 0.66, 8, { dry: 0.80 }), r2, { isProstrate: true }),
        ],
      },
    ];
    return { flower: state.flowerColor, mixes, state };
  }

  if (state.swardName === 'tropical') {
    const mixes = [
      // 0: Tropical lowland pasture (carpet grass Axonopus + sour paspalum + nut sedge + prostrate runners)
      {
        density: 1.0 * r0.densityScale,
        thatch: [...r0.thatchColor, r0.thatchStrength],
        species: [
          mpSeasonaliseSpecies(meadowSpecies(0.32, 0.24, 0.0075, [0.032, 0.102, 0.018], [0.064, 0.184, 0.030], 0.68, 7, { head: 0.08, headColour: [0.14, 0.13, 0.05], headLength: 0.18, dry: 0.04 }), r0),
          // Prostrate horizontal carpet-grass runners & lax basal leaves (closes vertical look-down canopy)
          mpSeasonaliseSpecies(meadowSpecies(0.24, 0.14, 0.0105, [0.026, 0.088, 0.015], [0.054, 0.156, 0.025], 0.88, 5, { dry: 0.10 }), r0, { isProstrate: true }),
          mpSeasonaliseSpecies(meadowSpecies(0.22, 0.48, 0.0075, [0.038, 0.100, 0.022], [0.070, 0.165, 0.034], 0.50, 9, { head: 0.22, headColour: [0.14, 0.11, 0.06], dry: 0.06 }), r0),
          mpSeasonaliseSpecies(meadowSpecies(0.12, 0.36, 0.0050, [0.036, 0.110, 0.022], [0.068, 0.172, 0.035], 0.32, 10, { head: 0.24, headColour: [0.15, 0.10, 0.05], headLength: 0.12, dry: 0.04 }), r0),
          mpSeasonaliseSpecies(meadowSpecies(0.10, 0.18, 0.0130, [0.028, 0.092, 0.018], [0.052, 0.148, 0.028], 0.72, 5, { shape: MEADOW_SHAPE.LEAF, stalk: 0.15, flower: 0.12 }), r0, { isBroadleaf: true }),
        ],
      },
      // 1: Tropical upland savanna (West Indian broomsedge bluestem + sour paspalum + carpet under-turf)
      {
        density: 0.92 * r1.densityScale,
        thatch: [...r1.thatchColor, r1.thatchStrength],
        species: [
          mpSeasonaliseSpecies(meadowSpecies(0.36, 0.88, 0.0050, [0.072, 0.082, 0.032], [0.156, 0.132, 0.058], 0.34, 10, { head: 0.28, headColour: [0.28, 0.24, 0.12], headLength: 0.28, dry: 0.32 }), r1, { dryBias: 1.2 }),
          mpSeasonaliseSpecies(meadowSpecies(0.26, 0.46, 0.0045, [0.048, 0.086, 0.028], [0.096, 0.136, 0.048], 0.56, 7, { head: 0.24, headColour: [0.18, 0.14, 0.09], headLength: 0.25, dry: 0.28 }), r1),
          mpSeasonaliseSpecies(meadowSpecies(0.22, 0.18, 0.0095, [0.038, 0.084, 0.022], [0.074, 0.140, 0.036], 0.86, 6, { dry: 0.22 }), r1, { isProstrate: true }),
          mpSeasonaliseSpecies(meadowSpecies(0.16, 0.40, 0.0070, [0.042, 0.092, 0.026], [0.078, 0.146, 0.038], 0.48, 9, { head: 0.16, headColour: [0.14, 0.11, 0.06], dry: 0.16 }), r1),
        ],
      },
      // 2: Tropical coastal strand (genuinely sparse dropseed, seashore paspalum & sandbur on open beach sand — NO thatch)
      {
        density: 0.44 * r2.densityScale,
        thatch: [...r2.thatchColor, 0.0],
        species: [
          mpSeasonaliseSpecies(meadowSpecies(0.55, 0.22, 0.0040, [0.042, 0.095, 0.030], [0.074, 0.150, 0.044], 0.52, 8, { head: 0.14, headColour: [0.16, 0.13, 0.07], dry: 0.16 }), r2),
          mpSeasonaliseSpecies(meadowSpecies(0.45, 0.30, 0.0045, [0.068, 0.082, 0.034], [0.128, 0.126, 0.058], 0.38, 8, { head: 0.28, headColour: [0.20, 0.16, 0.08], headLength: 0.16, dry: 0.34 }), r2),
        ],
      },
    ];
    return { flower: state.flowerColor, mixes, state };
  }

  // Portugal / Temperate botanical species matching scripts/prepare-sward.mjs
  const mixes = [
    // 0: Lowland hay meadow — perennial ryegrass, highland bent, annual meadow-grass, cocksfoot, wild oat, ribwort rosette, clover & ox-eye daisies
    {
      density: 1.0 * r0.densityScale,
      thatch: [...r0.thatchColor, r0.thatchStrength],
      species: [
        // Perennial ryegrass (Lolium perenne) — folded bright emerald blades + alternating spikes
        mpSeasonaliseSpecies(meadowSpecies(0.24, 0.56, 0.0052, [0.024, 0.088, 0.012], [0.050, 0.174, 0.018], 0.56, 8, { head: 0.14, headColour: [0.16, 0.18, 0.07], headLength: 0.20, dry: 0.06 }), r0),
        // Lax prostrate ryegrass/bent/poa basal turf rosettes (dense horizontal cover when viewed straight down!)
        mpSeasonaliseSpecies(meadowSpecies(0.22, 0.22, 0.0068, [0.022, 0.076, 0.011], [0.046, 0.146, 0.018], 0.88, 5, { dry: 0.14 }), r0, { isProstrate: true }),
        // Highland bent (Agrostis castellana) & annual meadow-grass (Poa annua)
        mpSeasonaliseSpecies(meadowSpecies(0.18, 0.44, 0.0038, [0.025, 0.086, 0.013], [0.048, 0.164, 0.020], 0.64, 6, { head: 0.12, headColour: [0.17, 0.13, 0.09], headLength: 0.22, dry: 0.08 }), r0),
        // Cocksfoot (Dactylis glomerata) tussock blades + lumpy glomerate panicles
        mpSeasonaliseSpecies(meadowSpecies(0.13, 0.78, 0.0062, [0.028, 0.084, 0.016], [0.056, 0.156, 0.024], 0.48, 10, { head: 0.28, headColour: [0.19, 0.17, 0.09], headLength: 0.18, dry: 0.08 }), r0),
        // Sterile wild oat (Avena sterilis) tall nodding culms & golden panicles
        mpSeasonaliseSpecies(meadowSpecies(0.08, 0.98, 0.0055, [0.033, 0.084, 0.018], [0.068, 0.150, 0.028], 0.28, 12, { head: 0.62, headColour: [0.26, 0.22, 0.10], headLength: 0.22, dry: 0.12 }), r0, { isAnnual: true, dryBias: 1.25 }),
        // Ribwort plantain (Plantago lanceolata) & white clover broad basal rosette leaves
        mpSeasonaliseSpecies(meadowSpecies(0.10, 0.24, 0.0145, [0.021, 0.076, 0.013], [0.042, 0.142, 0.020], 0.78, 6, { shape: MEADOW_SHAPE.LEAF, stalk: 0.12, flower: 0.14, dry: 0.05 }), r0, { isBroadleaf: true, isProstrate: true }),
        // Ox-eye daisy & meadow wildflowers on erect stems
        mpSeasonaliseSpecies(meadowSpecies(0.05, 0.56, 0.0038, [0.026, 0.080, 0.015], [0.048, 0.138, 0.021], 0.16, 10, { flower: 0.62 }), r0, { isBroadleaf: true }),
      ],
    },
    // 1: Upland hill pasture / dry slopes — red fescue, highland bent, ripgut brome, cocksfoot, thyme & wild oat
    {
      density: 0.96 * r1.densityScale,
      thatch: [...r1.thatchColor, r1.thatchStrength],
      species: [
        // Red fescue (Festuca rubra) — dense fine-leaved upland mat
        mpSeasonaliseSpecies(meadowSpecies(0.28, 0.38, 0.0034, [0.030, 0.080, 0.017], [0.060, 0.144, 0.028], 0.60, 7, { head: 0.14, headColour: [0.19, 0.14, 0.09], headLength: 0.20, dry: 0.12 }), r1),
        // Prostrate fescue & bent basal turf mat (guarantees closed vertical cover on lush hillsides!)
        mpSeasonaliseSpecies(meadowSpecies(0.24, 0.19, 0.0062, [0.029, 0.074, 0.016], [0.058, 0.130, 0.026], 0.89, 6, { dry: 0.18 }), r1, { isProstrate: true }),
        // Highland bent & cocksfoot
        mpSeasonaliseSpecies(meadowSpecies(0.20, 0.56, 0.0056, [0.030, 0.082, 0.018], [0.058, 0.146, 0.028], 0.50, 9, { head: 0.24, headColour: [0.18, 0.14, 0.09], headLength: 0.22, dry: 0.10 }), r1),
        // Ripgut brome (Bromus diandrus) & wild oat (turn bright golden straw in summer!)
        mpSeasonaliseSpecies(meadowSpecies(0.18, 0.74, 0.0058, [0.038, 0.084, 0.021], [0.078, 0.142, 0.036], 0.36, 9, { head: 0.55, headColour: [0.24, 0.19, 0.09], headLength: 0.25, dry: 0.22 }), r1, { isAnnual: true, dryBias: 1.25 }),
        // Low Mediterranean thyme & ribwort rosette
        mpSeasonaliseSpecies(meadowSpecies(0.10, 0.18, 0.0110, [0.028, 0.068, 0.019], [0.054, 0.112, 0.032], 0.74, 5, { shape: MEADOW_SHAPE.LEAF, stalk: 0.12, dry: 0.08, flower: 0.16 }), r1, { isBroadleaf: true, isProstrate: true }),
      ],
    },
    // 2: Field & road margins — tall wild oat, ripgut brome, cocksfoot, ryegrass under-turf, ribwort & scarlet poppies
    {
      density: 0.92 * r2.densityScale,
      thatch: [...r2.thatchColor, r2.thatchStrength],
      species: [
        mpSeasonaliseSpecies(meadowSpecies(0.26, 0.94, 0.0070, [0.038, 0.088, 0.021], [0.080, 0.148, 0.036], 0.38, 10, { head: 0.58, headColour: [0.25, 0.20, 0.09], headLength: 0.25, dry: 0.22 }), r2, { isAnnual: true, dryBias: 1.2 }),
        mpSeasonaliseSpecies(meadowSpecies(0.22, 0.72, 0.0054, [0.034, 0.086, 0.019], [0.068, 0.144, 0.032], 0.48, 8, { head: 0.46, headColour: [0.20, 0.15, 0.09], headLength: 0.25, dry: 0.18 }), r2, { isAnnual: true }),
        // Prostrate ryegrass/bent margin turf base
        mpSeasonaliseSpecies(meadowSpecies(0.20, 0.22, 0.0068, [0.026, 0.080, 0.015], [0.052, 0.146, 0.024], 0.86, 6, { dry: 0.16 }), r2, { isProstrate: true }),
        mpSeasonaliseSpecies(meadowSpecies(0.14, 0.72, 0.0062, [0.030, 0.086, 0.019], [0.058, 0.150, 0.028], 0.46, 10, { head: 0.26, headColour: [0.17, 0.15, 0.08], dry: 0.12 }), r2),
        mpSeasonaliseSpecies(meadowSpecies(0.08, 0.42, 0.0055, [0.026, 0.078, 0.018], [0.050, 0.126, 0.029], 0.22, 11, { head: 0.65, headColour: [0.10, 0.08, 0.05], headLength: 0.12, dry: 0.06 }), r2),
        // Scarlet field poppies (Papaver rhoeas) blooming in spring margins
        mpSeasonaliseSpecies(meadowSpecies(0.10, 0.52, 0.0048, [0.030, 0.086, 0.018], [0.052, 0.136, 0.026], 0.24, 9, { head: 0.34, headColour: [0.42, 0.032, 0.020], headLength: 0.12, flower: 0.14 }), r2, { springPoppy: true, isBroadleaf: true }),
      ],
    },
  ];
  return { flower: state.flowerColor, mixes, state };
}

// Packs live seasonal state for the 3D Botanical Flora Continuum uniform buffer (BOTANICAL_FLORA_SEASON_BYTES = 256 B):
//   roles[0..2] (each 4 vec4f = 64 B -> 192 B):
//     [0] leafFoot.rgb, heightScale
//     [1] leafTip.rgb,  dryness
//     [2] dryFoot.rgb,  culmShow
//     [3] dryTip.rgb,   flowerShow
//   extra (4 vec4f = 64 B):
//     [12] headTint.rgb, senescence
//     [13] flowerWhite.rgb, dormancy
//     [14] flowerPoppy.rgb, isTropical (0 or 1)
//     [15] thatchLow.rgb, droopAdd
export function packBotanicalFloraSeason(swardName, day = 90, climate = null, latitude = climate?.latitude ?? 39, out = new Float32Array(BOTANICAL_FLORA_SEASON_BYTES / 4), drought = 0) {
  const state = meadowSeasonMetrics(swardName, day, climate, latitude, drought);
  const dryFoot = state.swardName === 'tropical' ? MEADOW_PALETTE.tropDryFoot : MEADOW_PALETTE.summerStrawFoot;
  const dryTip = state.swardName === 'tropical' ? MEADOW_PALETTE.tropDryTip : MEADOW_PALETTE.summerStrawTip;
  for (let r = 0; r < 3; r++) {
    const m = state.roles[r];
    const base = r * 16;
    out.set([...m.leafFootTint, m.heightScale], base);
    out.set([...m.leafTipTint, m.dryness], base + 4);
    out.set([...dryFoot, m.headScale], base + 8);
    out.set([...dryTip, m.flowerScale], base + 12);
  }
  const r0 = state.roles[0], r1 = state.roles[1];
  const headTint = mpLerp3([0.19, 0.22, 0.08], [0.34, 0.28, 0.11], mpClamp01(0.35 + 0.65 * Math.max(r0.dryness, r1.dryness)));
  out.set([...headTint, r0.senescence], 48);
  out.set([...state.flowerColor, r0.dormancy], 52);
  out.set([0.46, 0.036, 0.022, state.swardName === 'tropical' ? 1 : 0], 56);
  out.set([...r0.thatchColor, r0.droopAdd], 60);
  return { data: out, state };
}
