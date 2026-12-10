// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Global coastal geology & Pleistocene glaciation predictor backed by the live global Macrostrat v2
// geological map API (USGS, BGS/Scotland, OneGeology Europe, CGMW World Geologic Map, GNS NZ,
// Geoscience Australia, GSJ Japan, CPRM South America) with a worldwide tectonic/glaciation fallback.
// Drives coastal headland rockiness, striated metamorphic vs granitic/basalt/chalk/limestone bedrock
// rendering, 3D boulder lithology archetypes, watershed river silt load, and coastal turbidity.

export const GEOLOGY_BEDROCK_STYLES = Object.freeze({
  generic: 0,
  'striated-metamorphic': 1,
  granitic: 2,
  'volcanic-basalt': 3,
  chalk: 4,
  'limestone-sedimentary': 5,
  'red-sandstone': 6,
  'alluvial-soft': 7,
});

export const GEOLOGY_BEDROCK_NAMES = Object.freeze([
  'generic',
  'striated-metamorphic',
  'granitic',
  'volcanic-basalt',
  'chalk',
  'limestone-sedimentary',
  'red-sandstone',
  'alluvial-soft',
]);

export const GEOLOGY_VEIN_STYLES = Object.freeze({
  none: 0,
  'pink-pegmatite': 1,
  'white-quartz': 2,
  'ochre-iron': 3,
  'mafic-dyke': 4,
});

// Maps each bedrock style to a 6-slot boulder archetype pool matching js/wgsl/boulder-continuum.js:
// 0: Granite, 1: Limestone, 2: Iron-Ochre Sandstone, 3: Dark Basalt, 4: Blue-Grey Slate/Schist, 5: Gritstone
export const GEOLOGY_BOULDER_POOLS = Object.freeze({
  generic: Object.freeze([0, 1, 2, 3, 4, 5]),
  'striated-metamorphic': Object.freeze([4, 4, 0, 4, 0, 4]),
  granitic: Object.freeze([0, 0, 0, 4, 0, 5]),
  'volcanic-basalt': Object.freeze([3, 3, 3, 3, 4, 3]),
  chalk: Object.freeze([1, 1, 1, 1, 1, 5]),
  'limestone-sedimentary': Object.freeze([1, 1, 1, 5, 1, 5]),
  'red-sandstone': Object.freeze([2, 2, 2, 5, 2, 1]),
  'alluvial-soft': Object.freeze([5, 0, 1, 5, 0, 1]),
});

const GEOLOGY_API_URL = 'https://macrostrat.org/api/v2/geologic_units/map';
const GEOLOGY_CACHE = new Map();
const GEOLOGY_INFLIGHT = new Map();

const geoClamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const geoSmoothstep = (e0, e1, x) => {
  const t = geoClamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

// Shared WGSL decoder for the 23-bit exact geology descriptor packed in nearTerrain.grid.w.
// Value 0.0 (all isolated tests / fallback frames) yields active=false and neutral zero biases.
export const GEOLOGY_UNPACK_WGSL = /* wgsl */ `
struct GeologyParams {
  enabled: f32,
  style: u32,
  glaciated: f32,
  striation: f32,
  siltBias: f32,
  strikeDir: vec2f,
  veinStyle: u32,
};

fn unpackGeologyCode(packed: f32) -> GeologyParams {
  let raw = u32(max(0.0, floor(packed + 0.5)));
  if (raw == 0u) {
    return GeologyParams(0.0, 0u, 0.0, 0.0, 0.0, vec2f(0.766, 0.643), 0u);
  }
  let style = raw & 15u;
  let glaciated = f32((raw >> 4u) & 15u) / 15.0;
  let striation = f32((raw >> 8u) & 15u) / 15.0;
  let siltBias = (f32((raw >> 12u) & 15u) - 8.0) / 16.0;
  let strikeAng = (f32((raw >> 16u) & 15u) / 16.0) * 3.14159265;
  let veinStyle = (raw >> 20u) & 7u;
  return GeologyParams(1.0, style, glaciated, striation, siltBias, vec2f(cos(strikeAng), sin(strikeAng)), veinStyle);
}
`;

export function packGeologyFloat(profile) {
  if (!profile) return 0;
  const styleCode = Number.isInteger(profile.bedrockStyleCode)
    ? geoClamp(profile.bedrockStyleCode, 0, 15)
    : (GEOLOGY_BEDROCK_STYLES[profile.bedrockStyle] ?? 0);
  const glaciatedQ = Math.round(geoClamp(profile.glaciated ?? 0, 0, 1) * 15);
  const striationQ = Math.round(geoClamp(profile.striationStrength ?? 0, 0, 1) * 15);
  const siltBiasQ = geoClamp(Math.round((profile.riverSiltBias ?? 0) * 16 + 8), 0, 15);
  const ang = (((profile.strikeAngleRad ?? 0.65) % Math.PI) + Math.PI) % Math.PI;
  const strikeAngleQ = Math.floor((ang / Math.PI) * 16) & 15;
  const veinCode = Number.isInteger(profile.veinStyleCode)
    ? geoClamp(profile.veinStyleCode, 0, 7)
    : (GEOLOGY_VEIN_STYLES[profile.veinStyle] ?? 0);
  const packed =
    (styleCode & 15) |
    ((glaciatedQ & 15) << 4) |
    ((striationQ & 15) << 8) |
    ((siltBiasQ & 15) << 12) |
    ((strikeAngleQ & 15) << 16) |
    ((veinCode & 7) << 20);
  return packed === 0 ? 0 : packed;
}

export function unpackGeologyFloat(packed) {
  const raw = Math.max(0, Math.round(Number.isFinite(packed) ? packed : 0)) >>> 0;
  if (raw === 0) {
    return {
      active: false,
      bedrockStyleCode: 0,
      bedrockStyle: 'generic',
      glaciated: 0,
      striationStrength: 0,
      riverSiltBias: 0,
      strikeAngleRad: 0.7,
      veinStyleCode: 0,
    };
  }
  const styleCode = raw & 15;
  return {
    active: true,
    bedrockStyleCode: styleCode,
    bedrockStyle: GEOLOGY_BEDROCK_NAMES[styleCode] ?? 'generic',
    glaciated: ((raw >>> 4) & 15) / 15,
    striationStrength: ((raw >>> 8) & 15) / 15,
    riverSiltBias: (((raw >>> 12) & 15) - 8) / 16,
    strikeAngleRad: (((raw >>> 16) & 15) / 16) * Math.PI,
    veinStyleCode: (raw >>> 20) & 7,
  };
}

// Global Last Glacial Maximum (Pleistocene ice-sheet) scouring probability [0..1].
// Captures Laurentide/Appalachian (Maine, Maritimes, Quebec, Labrador, Newfoundland),
// Cordilleran (BC, Alaska, Puget), British-Irish & Fennoscandian (Scotland, Norway, Iceland,
// Sweden, Finland, Faroes), Patagonian Ice Sheet (S. Chile), and NZ Fiordland / Southern Alps.
export function estimatePleistoceneGlaciation(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 0;
  let g = 0;
  // Laurentide & Appalachian Ice Sheet (New England / Maine / Nova Scotia / Newfoundland / Quebec / Arctic Canada)
  if (lon >= -105 && lon <= -50 && lat >= 40.5) {
    const moraineLat = lon > -74 ? 41.2 : 42.2;
    g = Math.max(g, geoSmoothstep(moraineLat, moraineLat + 2.3, lat));
  }
  // Cordilleran Ice Sheet (Puget Sound, British Columbia, SE Alaska, Aleutians)
  if (lon >= -168 && lon <= -114 && lat >= 46.8) {
    g = Math.max(g, geoSmoothstep(46.8, 50.2, lat));
  }
  // Greenland & North Atlantic sub-Arctic
  if (lon >= -60 && lon <= -12 && lat >= 58.0) {
    g = Math.max(g, geoSmoothstep(58.0, 62.0, lat));
  }
  // British-Irish Ice Sheet (Scotland, Highlands, Hebrides, Orkney, Shetland, Wales, N. Ireland)
  if (lon >= -11.5 && lon <= 2.5 && lat >= 52.8) {
    g = Math.max(g, geoSmoothstep(52.8, 55.6, lat));
  }
  // Fennoscandian & Icelandic Ice Sheets (Norway, Sweden, Finland, Iceland, Faroes, Baltic Shield)
  if (lon >= -26 && lon <= 48 && lat >= 55.5) {
    g = Math.max(g, geoSmoothstep(55.5, 58.8, lat));
  }
  // Patagonian Ice Sheet (Southern Chile & Tierra del Fuego)
  if (lon >= -76.5 && lon <= -64.0 && lat <= -40.5) {
    g = Math.max(g, geoSmoothstep(-40.5, -44.0, lat));
  }
  // New Zealand Southern Alps & Fiordland
  if (lon >= 165.5 && lon <= 173.5 && lat <= -42.2) {
    g = Math.max(g, geoSmoothstep(-42.2, -44.5, lat));
  }
  // High Arctic & Antarctic caps
  if (Math.abs(lat) >= 64) {
    g = Math.max(g, geoSmoothstep(64, 69, Math.abs(lat)));
  }
  return geoClamp(g, 0, 1);
}

function defaultStrikeAngle(lat, lon, shoreBearing) {
  // Appalachian-Caledonian orogenic grain (Maine/Maritimes/Scotland/Norway) runs NE-SW (~N35°E -> ~0.62 rad),
  // slicing obliquely into the Atlantic swell just like Pemaquid Point & the Scottish Highlands.
  const isAppalachianCaledonian =
    (lat >= 41.5 && lat <= 51.0 && lon >= -71.5 && lon <= -52.0) ||
    (lat >= 54.5 && lat <= 69.0 && lon >= -9.0 && lon <= 22.0);
  if (isAppalachianCaledonian) return 0.62;
  if (Number.isFinite(shoreBearing)) {
    const shoreRad = (shoreBearing * Math.PI) / 180;
    return (((shoreRad + 0.48) % Math.PI) + Math.PI) % Math.PI;
  }
  return 0.72;
}

function buildGeologyProfile({
  source = 'global-fallback',
  bedrockStyle = 'generic',
  veinStyle = 'none',
  glaciated = 0,
  striationStrength = 0.25,
  rockHeadlandBias = 0.35,
  sandSupplyBias = 0,
  riverSiltBias = 0,
  coastalTurbidityBoost = 0,
  coastalCdomBoost = 0,
  strikeAngleRad = 0.68,
  hasGlaciomarineClay = false,
  hasExposedOutcrops = false,
  surficialBurial = 0,
  units = [],
  summary = '',
}) {
  const styleKey = Object.hasOwn(GEOLOGY_BEDROCK_STYLES, bedrockStyle) ? bedrockStyle : 'generic';
  const veinKey = Object.hasOwn(GEOLOGY_VEIN_STYLES, veinStyle) ? veinStyle : 'none';
  const profile = {
    source,
    bedrockStyle: styleKey,
    bedrockStyleCode: GEOLOGY_BEDROCK_STYLES[styleKey],
    veinStyle: veinKey,
    veinStyleCode: GEOLOGY_VEIN_STYLES[veinKey],
    glaciated: geoClamp(glaciated, 0, 1),
    striationStrength: geoClamp(striationStrength, 0, 1),
    rockHeadlandBias: geoClamp(rockHeadlandBias, 0.02, 0.98),
    sandSupplyBias: geoClamp(sandSupplyBias, -0.45, 0.45),
    riverSiltBias: geoClamp(riverSiltBias, -0.38, 0.45),
    coastalTurbidityBoost: geoClamp(coastalTurbidityBoost, 0, 0.55),
    coastalCdomBoost: geoClamp(coastalCdomBoost, -0.12, 0.40),
    strikeAngleRad: (((strikeAngleRad % Math.PI) + Math.PI) % Math.PI),
    boulderArchetypes: GEOLOGY_BOULDER_POOLS[styleKey] ?? GEOLOGY_BOULDER_POOLS.generic,
    hasGlaciomarineClay: Boolean(hasGlaciomarineClay),
    hasExposedOutcrops: Boolean(hasExposedOutcrops),
    surficialBurial: geoClamp(surficialBurial, 0, 1),
    units,
    summary: summary || `${styleKey}${glaciated > 0.5 ? ' (glaciated)' : ''}`,
    packed: 0,
  };
  profile.packed = packGeologyFloat(profile);
  return Object.freeze(profile);
}

// Synchronous worldwide geology backbone used when offline, in unit tests, or on tiny pelagic islands
// (e.g. Saba, oceanic atolls) outside continental geological map polygons.
export function estimateGlobalGeologyProfile(regionSpec = {}) {
  const lat = Number.isFinite(regionSpec?.latitude) ? regionSpec.latitude : 18.0;
  const lon = Number.isFinite(regionSpec?.longitude) ? regionSpec.longitude : -70.0;
  const id = String(regionSpec?.id || '').toLowerCase();
  const arch = String(regionSpec?.coastalArchetype || '').toLowerCase();
  const glaciated = estimatePleistoceneGlaciation(lat, lon);
  const strikeAngleRad = defaultStrikeAngle(lat, lon, regionSpec?.shoreBearing);

  // Volcanic oceanic islands & arcs (Lesser Antilles/Saba, Iceland, Azores, Madeira, Canaries, Hawaii, Skye)
  if (
    id === 'saba' ||
    arch === 'volcanic-island' ||
    arch === 'volcanic-headland' ||
    (lat >= 12.0 && lat <= 18.2 && lon >= -63.6 && lon <= -60.8) ||
    (lat >= 27.5 && lat <= 39.8 && lon >= -31.5 && lon <= -13.0) ||
    (lat >= 63.0 && lat <= 66.8 && lon >= -25.0 && lon <= -13.0) ||
    (lat >= 18.8 && lat <= 22.4 && lon >= -160.5 && lon <= -154.5)
  ) {
    return buildGeologyProfile({
      source: 'global-fallback',
      bedrockStyle: 'volcanic-basalt',
      veinStyle: 'mafic-dyke',
      glaciated,
      striationStrength: 0.34,
      rockHeadlandBias: 0.88,
      sandSupplyBias: -0.22,
      riverSiltBias: -0.14,
      coastalTurbidityBoost: 0.02,
      strikeAngleRad,
      hasExposedOutcrops: true,
      summary: 'Volcanic basaltic headland (global province)',
    });
  }

  // English Channel / Dover / Normandy chalk cliffs
  if (lat >= 49.4 && lat <= 51.5 && lon >= -2.5 && lon <= 1.8) {
    return buildGeologyProfile({
      source: 'global-fallback',
      bedrockStyle: 'chalk',
      veinStyle: 'white-quartz',
      glaciated: 0,
      striationStrength: 0.32,
      rockHeadlandBias: 0.78,
      sandSupplyBias: -0.10,
      riverSiltBias: 0.06,
      coastalTurbidityBoost: 0.22,
      strikeAngleRad,
      hasExposedOutcrops: true,
      summary: 'Cretaceous chalk coast (global province)',
    });
  }

  // Glacial outwash spits & sandy barrier plains / major alluvial deltas
  const isGlacialOutwashSpit =
    (lat >= 41.2 && lat <= 42.15 && lon >= -71.0 && lon <= -69.8) ||
    (lat >= 43.42 && lat <= 43.58 && lon >= -70.45 && lon <= -70.30);
  const isAlluvialDeltaOrBarrier =
    isGlacialOutwashSpit ||
    arch === 'barrier-lagoon' ||
    (lat >= 24.5 && lat <= 36.8 && lon >= -97.8 && lon <= -75.0) ||
    (lat >= -2.0 && lat <= 4.0 && lon >= -53.0 && lon <= -47.0);
  if (isAlluvialDeltaOrBarrier) {
    return buildGeologyProfile({
      source: 'global-fallback',
      bedrockStyle: 'alluvial-soft',
      veinStyle: 'none',
      glaciated: isGlacialOutwashSpit ? 0.55 : 0,
      striationStrength: 0.08,
      rockHeadlandBias: 0.06,
      sandSupplyBias: 0.30,
      riverSiltBias: isGlacialOutwashSpit ? 0.08 : 0.34,
      coastalTurbidityBoost: isGlacialOutwashSpit ? 0.06 : 0.28,
      coastalCdomBoost: 0.14,
      strikeAngleRad,
      surficialBurial: 0.90,
      summary: isGlacialOutwashSpit ? 'Glacial outwash sand plain (global province)' : 'Alluvial coastal plain (global province)',
    });
  }

  // Appalachian-Caledonian glaciated metamorphic/granitic shores (Maine, Nova Scotia, Scotland, Norway, Newfoundland, Brittany/Galicia)
  const isAppalachianCaledonian =
    (lat >= 42.15 && lat <= 55.0 && lon >= -71.5 && lon <= -52.0) ||
    (lat >= 54.5 && lat <= 71.0 && lon >= -9.5 && lon <= 31.0) ||
    (lat >= 41.8 && lat <= 48.8 && lon >= -9.6 && lon <= -1.8);
  if (isAppalachianCaledonian || glaciated >= 0.65 || arch === 'fjord-cliff') {
    const isGranitePluton = lat >= 44.18 && lat <= 44.52 && lon >= -68.45 && lon <= -68.02;
    return buildGeologyProfile({
      source: 'global-fallback',
      bedrockStyle: isGranitePluton ? 'granitic' : 'striated-metamorphic',
      veinStyle: 'pink-pegmatite',
      glaciated: Math.max(glaciated, isAppalachianCaledonian && lat > 42.2 ? 0.85 : glaciated),
      striationStrength: isGranitePluton ? 0.58 : 0.88,
      rockHeadlandBias: 0.88,
      sandSupplyBias: -0.20,
      riverSiltBias: -0.14,
      coastalTurbidityBoost: 0.05,
      coastalCdomBoost: 0.06,
      strikeAngleRad,
      hasExposedOutcrops: true,
      summary: isGranitePluton
        ? 'Glaciated coastal granite pluton (global province)'
        : 'Glaciated striated metamorphic bedrock (global province)',
    });
  }

  // River estuaries / sedimentary coastal basins (Lisbon, Seville, Jamestown, Chesapeake)
  if (
    arch === 'river-estuary' ||
    arch === 'tidal-basin' ||
    id === 'lisbon' ||
    id === 'seville' ||
    id === 'jamestown'
  ) {
    return buildGeologyProfile({
      source: 'global-fallback',
      bedrockStyle: 'limestone-sedimentary',
      veinStyle: 'ochre-iron',
      glaciated,
      striationStrength: 0.34,
      rockHeadlandBias: 0.30,
      sandSupplyBias: -0.05,
      riverSiltBias: 0.16,
      coastalTurbidityBoost: 0.14,
      coastalCdomBoost: 0.10,
      strikeAngleRad,
      summary: 'Estuarine sedimentary basin (global province)',
    });
  }

  // Carbonate tropical shelves (Bahamas, Yucatan, Caribbean limestone)
  if (
    arch === 'atoll-lagoon' ||
    (lat >= 19.5 && lat <= 27.5 && lon >= -91.0 && lon <= -70.5)
  ) {
    return buildGeologyProfile({
      source: 'global-fallback',
      bedrockStyle: 'limestone-sedimentary',
      veinStyle: 'white-quartz',
      glaciated: 0,
      striationStrength: 0.22,
      rockHeadlandBias: 0.24,
      sandSupplyBias: 0.24,
      riverSiltBias: -0.16,
      coastalTurbidityBoost: 0,
      coastalCdomBoost: -0.06,
      strikeAngleRad,
      summary: 'Carbonate limestone shelf (global province)',
    });
  }

  return buildGeologyProfile({
    source: 'global-fallback',
    bedrockStyle: 'generic',
    veinStyle: 'none',
    glaciated,
    striationStrength: 0.28,
    rockHeadlandBias: 0.34,
    sandSupplyBias: 0,
    riverSiltBias: 0,
    coastalTurbidityBoost: 0,
    strikeAngleRad,
    summary: 'Mixed coastal geology (global province)',
  });
}

function scaleWeight(scale) {
  if (scale === 'large') return 1.5;
  if (scale === 'medium') return 1.25;
  if (scale === 'small') return 0.9;
  return 0.65;
}

function isWaterUnit(u) {
  const n = String(u?.name || '').trim().toLowerCase();
  const l = String(u?.lith || '').trim().toLowerCase();
  return n === 'water' || l === 'water' || n === 'ice' || l === 'ice';
}

function isSurficialUnit(u, text) {
  // Hard igneous/volcanic/metamorphic bedrock (e.g. Pleistocene basalt, Holocene lava) is NEVER unconsolidated surficial sediment.
  if (/\b(basalt|andesite|rhyolite|lava|tuff|agglomerate|volcanic|granite|gabbro|diorite|gneiss|schist|slate|quartzite|chalk|limestone)\b/.test(text) &&
      !/\b(outwash|alluvium|alluvial|drift|till|moraine|dune|beach|loess|glaciomarine|gravel, sand)\b/.test(text)) {
    return false;
  }
  const bAge = Number(u?.b_age);
  const tAge = Number(u?.t_age);
  if (Number.isFinite(bAge) && bAge > 0 && bAge <= 2.65) return true;
  if (Number.isFinite(tAge) && tAge === 0 && bAge <= 2.65) return true;
  return /\b(attenuated drift|glacial drift|glacial till|outwash|moraine|glaciomarine|alluvium|alluvial|fluvial|deltaic|coastal or dune|dune deposits|beach deposits|surficial|loess|peat|colluvium|holocene|quaternary)\b/.test(text);
}

// Classifies raw Macrostrat v2 `/api/v2/geologic_units/map` units into physical coastal & fluvial
// parameters while respecting surficial burial (e.g. Cape Cod outwash sand vs Maine attenuated drift).
export function classifyMacrostratUnits(rawUnits, regionSpec = {}) {
  const lat = Number.isFinite(regionSpec?.latitude) ? regionSpec.latitude : 18.0;
  const lon = Number.isFinite(regionSpec?.longitude) ? regionSpec.longitude : -70.0;
  const fallback = estimateGlobalGeologyProfile(regionSpec);
  if (!Array.isArray(rawUnits) || rawUnits.length === 0) return fallback;

  const valid = rawUnits.filter((u) => u && typeof u === 'object' && !isWaterUnit(u));
  if (valid.length === 0) return fallback;

  let glaciated = estimatePleistoceneGlaciation(lat, lon);
  let hasExposedOutcrops = false;
  let hasGlaciomarineClay = false;
  let hasThickUnconsolidatedCover = false;
  let thickSoftCoverScore = 0;
  let softSiltScore = 0;
  let hardCrystallineScore = 0;

  const scores = {
    'striated-metamorphic': 0,
    granitic: 0,
    'volcanic-basalt': 0,
    chalk: 0,
    'limestone-sedimentary': 0,
    'red-sandstone': 0,
    'alluvial-soft': 0,
  };
  let pinkVeinHint = 0;
  let quartzVeinHint = 0;
  let bandedHint = 0;
  const unitNames = [];

  for (const u of valid) {
    const name = String(u.name || '');
    const strat = String(u.strat_name || '');
    const lith = String(u.lith || '');
    const descrip = String(u.descrip || '');
    const text = `${name} ${strat} ${lith} ${descrip}`.toLowerCase();
    const w = scaleWeight(u.scale);
    if (name && unitNames.length < 4 && !unitNames.includes(name)) unitNames.push(name);

    const surficial = isSurficialUnit(u, text);

    // Explicit glacial & surficial clues
    if (/\b(glacial|glaciomarine|till|drift|moraine|esker|drumlin|erratic|erratics|pleistocene ice)\b/.test(text)) {
      glaciated = Math.max(glaciated, 0.92);
    }
    if (/\b(attenuated drift|extensive bedrock outcrop|extensive bedrock outcrops|numerous.*bedrock outcrops|surficial deposits are essentially absent)\b/.test(text) || /^bedrock$/i.test(name.trim())) {
      hasExposedOutcrops = true;
      glaciated = Math.max(glaciated, /\b(drift|till|erratic)\b/.test(text) ? 0.95 : glaciated);
    }
    if (/\b(glaciomarine|presumpscot|marine clay|clayey silt|varved.*clay|estuarine mud)\b/.test(text)) {
      hasGlaciomarineClay = true;
      softSiltScore += 1.2 * w;
    }

    if (surficial) {
      const mentionsExposed = /\b(attenuated drift|thin discontinuous|extensive bedrock|bedrock outcrop)\b/.test(text);
      const isThickSandMud = /\b(outwash|alluvium|alluvial|coastal or dune|dune deposits|deltaic|floodplain|unconsolidated|sand and gravel|gravel sand mud|quaternary sedimentary|quaternary siliciclastic|cenozoic sedimentary)\b/.test(text);
      const isExplicitThickCover = /\b(outwash sand|outwash|coastal or dune|dune deposits|alluvium|deltaic|floodplain|barrier)\b/.test(text) && !mentionsExposed;
      if (isExplicitThickCover) hasThickUnconsolidatedCover = true;
      if (isThickSandMud && !mentionsExposed) {
        thickSoftCoverScore += 1.6 * w;
        scores['alluvial-soft'] += 1.45 * w;
        if (/\b(clay|silt|mud|alluvium|alluvial|delta|loess|marl)\b/.test(text)) {
          softSiltScore += 1.4 * w;
        }
      }
      // Surficial units shouldn't falsely score basement lithology from gravel clast descriptions
      // (e.g. Cape Cod outwash says "clasts of igneous and metamorphic rocks").
      continue;
    }

    // Bedrock lithology scoring
    const metaMatch = /\b(gneiss|orthogneiss|paragneiss|schist|mica schist|slate|phyllite|migmatite|amphibolite|greenschist|metasediment|metavolcanic|metamorphic|quartzite|calc[- ]?silicate|hornblende|diopside|biotite)\b/.test(text);
    const bandedMatch = /\b(thin-banded|banded|foliated|laminated|schistose|gneissic|vein|pegmatite|amphibolite facies|greenschist facies)\b/.test(text);
    const granMatch = /\b(granite|granitic|granodiorite|monzogranite|pluton|plutonic|gabbro|gabbronorite|diorite|tonalite|syenite|pegmatite|intrusive)\b/.test(text);
    const volcMatch = /\b(basalt|andesite|rhyolite|tuff|tuff-breccia|pyroclastic|agglomerate|lava|volcanic|mafic volcanic|diabase|dolerite|ignimbrite|scoria)\b/.test(text);
    const chalkMatch =
      /\bchalk\b/.test(text) ||
      (/\b(late\s+cretaceous|upper\s+cretaceous)\b/.test(text) &&
        /\blimestone\b/.test(text) &&
        lat >= 47 &&
        lat <= 56 &&
        lon >= -5 &&
        lon <= 16);
    const redSandMatch = /\b(old red sandstone|new red sandstone|redbed|red sandstone|arkose)\b/.test(text) || (/\b(sandstone|conglomerate)\b/.test(text) && /\b(permian|triassic|reddish|iron-rich)\b/.test(text));
    const limeSedMatch = /\b(limestone|dolomite|dolostone|carbonate|marble|marl|sandstone|siltstone|shale|mudstone|siliciclastic|wacke|chert|conglomerate|sedimentary|flysch)\b/.test(text);

    if (metaMatch) {
      scores['striated-metamorphic'] += (bandedMatch ? 2.6 : 2.1) * w;
      hardCrystallineScore += 1.8 * w;
      if (bandedMatch) bandedHint += 1.2 * w;
      if (/\b(gneiss|migmatite|pegmatite|granite|biotite|amphibolite)\b/.test(text)) pinkVeinHint += 1.0 * w;
      else quartzVeinHint += 0.8 * w;
    }
    if (granMatch) {
      scores.granitic += (/\b(pluton|granite|monzogranite|granodiorite|gabbro)\b/.test(text) ? 2.4 : 1.7) * w;
      hardCrystallineScore += 1.8 * w;
      if (/\b(granite|monzogranite|pegmatite|potassium feldspar|pluton)\b/.test(text)) pinkVeinHint += 1.2 * w;
    }
    if (volcMatch) {
      scores['volcanic-basalt'] += 2.4 * w;
      hardCrystallineScore += 1.6 * w;
    }
    if (chalkMatch) {
      scores.chalk += 3.2 * w;
    }
    if (redSandMatch) {
      scores['red-sandstone'] += 2.3 * w;
    }
    if (limeSedMatch) {
      // Don't let protolith mentions ("interbedded sandstone and impure limestone" in Bucksport metasediment)
      // override strong amphibolite/greenschist metamorphic classification.
      const sedBoost = metaMatch ? 0.55 : 1.75;
      scores['limestone-sedimentary'] += sedBoost * w;
      if (/\b(shale|mudstone|marl|siltstone|clay|siliciclastic)\b/.test(text)) {
        softSiltScore += 1.15 * w;
      }
    }
  }

  // Decide whether thick unconsolidated surficial outwash/alluvium buries underlying basement (e.g., Cape Cod,
  // Mississippi Delta, Amazon, Kyoto alluvial plain) vs exposed glaciated bedrock (Maine/Acadia/Scotland).
  const bedrockBest = Math.max(
    scores['striated-metamorphic'],
    scores.granitic,
    scores['volcanic-basalt'],
    scores.chalk,
    scores['red-sandstone'],
    scores['limestone-sedimentary']
  );
  const surficialBurial = hasExposedOutcrops
    ? 0.05
    : hasThickUnconsolidatedCover
      ? 0.88
      : thickSoftCoverScore > 0
        ? geoClamp(thickSoftCoverScore / (thickSoftCoverScore + bedrockBest * 0.45 + 0.8), 0, 0.96)
        : 0;

  let bedrockStyle = 'generic';
  if (surficialBurial >= 0.56 || (bedrockBest <= 0.01 && scores['alluvial-soft'] > 0)) {
    bedrockStyle = 'alluvial-soft';
  } else {
    let bestScore = 0;
    for (const key of ['striated-metamorphic', 'granitic', 'volcanic-basalt', 'chalk', 'red-sandstone', 'limestone-sedimentary', 'alluvial-soft']) {
      if (scores[key] > bestScore) {
        bestScore = scores[key];
        bedrockStyle = key;
      }
    }
    if (bestScore <= 0.01) {
      // Only non-classified units (e.g. Maine shoreline returning solely "Attenuated Drift"):
      // preserve regional crystalline bedrock type from global province while honoring live outcrop & glaciation signals!
      bedrockStyle = fallback.bedrockStyle;
    }
  }

  // Derive physical parameters directly from the classified lithology + glaciation + surficial cover
  let veinStyle = 'none';
  let striationStrength = 0.28;
  let rockHeadlandBias = 0.40;
  let sandSupplyBias = 0;
  let riverSiltBias = 0;
  let coastalTurbidityBoost = 0;
  let coastalCdomBoost = 0;

  if (bedrockStyle === 'striated-metamorphic') {
    veinStyle = pinkVeinHint >= quartzVeinHint * 0.7 || glaciated > 0.5 ? 'pink-pegmatite' : 'white-quartz';
    striationStrength = geoClamp(0.76 + (bandedHint > 0 ? 0.14 : 0) + glaciated * 0.10, 0.72, 0.98);
    rockHeadlandBias = geoClamp(0.82 + glaciated * 0.10 + (hasExposedOutcrops ? 0.06 : 0), 0.76, 0.96);
    sandSupplyBias = -0.22;
    riverSiltBias = -0.18;
    coastalTurbidityBoost = 0.04;
    coastalCdomBoost = glaciated > 0.5 ? 0.06 : 0;
  } else if (bedrockStyle === 'granitic') {
    veinStyle = pinkVeinHint > 0 ? 'pink-pegmatite' : 'mafic-dyke';
    striationStrength = geoClamp(0.32 + glaciated * 0.34, 0.28, 0.72);
    rockHeadlandBias = geoClamp(0.84 + glaciated * 0.08 + (hasExposedOutcrops ? 0.06 : 0), 0.78, 0.96);
    sandSupplyBias = -0.20;
    riverSiltBias = -0.22;
    coastalTurbidityBoost = 0.02;
    coastalCdomBoost = glaciated > 0.5 ? 0.04 : 0;
  } else if (bedrockStyle === 'volcanic-basalt') {
    veinStyle = 'mafic-dyke';
    striationStrength = 0.38;
    rockHeadlandBias = 0.88;
    sandSupplyBias = -0.24;
    riverSiltBias = -0.14;
    coastalTurbidityBoost = 0.04;
  } else if (bedrockStyle === 'chalk') {
    veinStyle = 'white-quartz';
    striationStrength = 0.34;
    rockHeadlandBias = 0.80;
    sandSupplyBias = -0.12;
    riverSiltBias = 0.08;
    coastalTurbidityBoost = 0.26;
    coastalCdomBoost = -0.04;
  } else if (bedrockStyle === 'red-sandstone') {
    veinStyle = 'ochre-iron';
    striationStrength = 0.66;
    rockHeadlandBias = geoClamp(0.70 + glaciated * 0.14, 0.64, 0.88);
    sandSupplyBias = -0.04;
    riverSiltBias = 0.12;
    coastalTurbidityBoost = 0.12;
  } else if (bedrockStyle === 'limestone-sedimentary') {
    veinStyle = softSiltScore > 0.8 ? 'ochre-iron' : 'white-quartz';
    striationStrength = 0.44;
    rockHeadlandBias = geoClamp(0.54 - Math.min(0.24, softSiltScore * 0.10) + glaciated * 0.14, 0.28, 0.76);
    sandSupplyBias = 0.02;
    riverSiltBias = softSiltScore > 0.6 ? 0.18 : -0.06;
    coastalTurbidityBoost = softSiltScore > 0.6 ? 0.14 : 0.04;
  } else if (bedrockStyle === 'alluvial-soft') {
    veinStyle = 'none';
    striationStrength = 0.06;
    rockHeadlandBias = 0.06;
    sandSupplyBias = 0.32;
    riverSiltBias = geoClamp(0.16 + Math.min(0.26, softSiltScore * 0.12), 0.14, 0.42);
    coastalTurbidityBoost = geoClamp(0.12 + Math.min(0.28, softSiltScore * 0.10), 0.10, 0.40);
    coastalCdomBoost = 0.16;
  }

  // Glaciomarine clay/silt lowlands (e.g. Maine Presumpscot Formation alongside rocky Bucksport/granite headlands)
  // cloud coastal rivers & sheltered coves without stripping granite/gneiss from exposed headlands!
  if (hasGlaciomarineClay && bedrockStyle !== 'alluvial-soft') {
    riverSiltBias = geoClamp(riverSiltBias + 0.18, -0.30, 0.42);
    coastalTurbidityBoost = geoClamp(coastalTurbidityBoost + 0.10, 0, 0.48);
    coastalCdomBoost = geoClamp(coastalCdomBoost + 0.08, -0.10, 0.36);
  } else if (softSiltScore > 0 && hardCrystallineScore < 0.5 && bedrockStyle !== 'alluvial-soft') {
    riverSiltBias = geoClamp(riverSiltBias + Math.min(0.22, softSiltScore * 0.08), -0.30, 0.42);
  }

  const strikeAngleRad = defaultStrikeAngle(lat, lon, regionSpec?.shoreBearing);
  const labelUnits = unitNames.slice(0, 3).join(' + ');
  const summary = `${labelUnits || bedrockStyle} [${bedrockStyle}${glaciated > 0.5 ? ', glaciated' : ''}${hasGlaciomarineClay ? ', marine-clay silt' : ''}]`;

  return buildGeologyProfile({
    source: 'macrostrat-v2',
    bedrockStyle,
    veinStyle,
    glaciated,
    striationStrength,
    rockHeadlandBias,
    sandSupplyBias,
    riverSiltBias,
    coastalTurbidityBoost,
    coastalCdomBoost,
    strikeAngleRad,
    hasGlaciomarineClay,
    hasExposedOutcrops,
    surficialBurial,
    units: unitNames,
    summary,
  });
}

async function queryMacrostratAt(lat, lon, fetchImpl, timeoutMs) {
  const url = `${GEOLOGY_API_URL}?lat=${lat.toFixed(4)}&lng=${lon.toFixed(4)}`;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, { signal: ctrl?.signal, mode: 'cors', headers: { Accept: 'application/json' } });
    if (!res?.ok) return [];
    const payload = await res.json();
    return Array.isArray(payload?.success?.data) ? payload.success.data : [];
  } catch {
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Queries the live global Macrostrat v2 API for (lat, lon). If the coastal coordinate lands on a water
// polygon or returns only thin surficial cover without bedrock, optionally probes an inland point (~1.1 km
// into land) and merges the units so shorelines worldwide resolve their real bedrock & surficial geology.
export async function fetchPublicGeologyProfile(
  lat,
  lon,
  { region = null, inlandPoint = null, shoreBearing = null, timeoutMs = 3200, fetchImpl = typeof fetch === 'function' ? fetch : null } = {}
) {
  const regionSpec = region ?? { latitude: lat, longitude: lon, shoreBearing };
  const fallback = estimateGlobalGeologyProfile(regionSpec);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !fetchImpl) return fallback;

  const key = `${lat.toFixed(3)},${lon.toFixed(3)},${inlandPoint ? `${inlandPoint.lat.toFixed(3)},${inlandPoint.lon.toFixed(3)}` : ''}`;
  if (GEOLOGY_CACHE.has(key)) return GEOLOGY_CACHE.get(key);
  if (GEOLOGY_INFLIGHT.has(key)) return GEOLOGY_INFLIGHT.get(key);

  const run = (async () => {
    let units = await queryMacrostratAt(lat, lon, fetchImpl, timeoutMs);
    const nonWater = units.filter((u) => u && !isWaterUnit(u));
    const hasBedrock = nonWater.some((u) => {
      const t = `${u.name || ''} ${u.strat_name || ''} ${u.lith || ''} ${u.descrip || ''}`.toLowerCase();
      return !isSurficialUnit(u, t);
    });

    // If shoreline fell on water or only surficial drift (e.g. Pemaquid lighthouse tip, Milford Sound fiord),
    // probe ~1.1 km inland along the real DEM land centroid or shoreBearing to retrieve underlying bedrock!
    if (!hasBedrock) {
      let probeLat = inlandPoint?.lat;
      let probeLon = inlandPoint?.lon;
      if (!Number.isFinite(probeLat) || !Number.isFinite(probeLon)) {
        const bearingDeg = Number.isFinite(shoreBearing) ? shoreBearing : (Number.isFinite(regionSpec?.shoreBearing) ? regionSpec.shoreBearing : null);
        if (bearingDeg !== null) {
          const rad = (bearingDeg * Math.PI) / 180;
          const distM = 1150;
          const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
          probeLat = lat + (Math.cos(rad) * distM) / 111195;
          probeLon = lon + (Math.sin(rad) * distM) / (111195 * cosLat);
        }
      }
      if (Number.isFinite(probeLat) && Number.isFinite(probeLon)) {
        const inlandUnits = await queryMacrostratAt(probeLat, probeLon, fetchImpl, Math.min(timeoutMs, 2600));
        if (inlandUnits.length) {
          const seen = new Set(units.map((u) => `${u.source_id}:${u.map_id}:${u.name}`));
          for (const u of inlandUnits) {
            const k = `${u.source_id}:${u.map_id}:${u.name}`;
            if (!seen.has(k)) {
              seen.add(k);
              units.push(u);
            }
          }
        }
      }
    }

    const result = classifyMacrostratUnits(units, regionSpec);
    GEOLOGY_CACHE.set(key, result);
    return result;
  })().finally(() => {
    GEOLOGY_INFLIGHT.delete(key);
  });

  GEOLOGY_INFLIGHT.set(key, run);
  return run;
}
