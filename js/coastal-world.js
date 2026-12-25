// Copyright (c) 2026 Six Cailloux, LLC. MIT.
// Procedural Coastal World Generator (Spanish Main ~1550 -> Global Scale).
// Synthesizes metric 3D terrain + bathymetry, sandy beaches and biome-appropriate vegetation within several
// kilometres of shore for curated ports or any global (lat, lon) landfall. Every town, work and waterfront on that
// ground is its board's (js/old-world.js), drawn as the city atlas's types (buildCityTypeGeometry builds each one).

import { waterworldApiBase } from './version.js';
import { estimateGlobalGeologyProfile, fetchPublicGeologyProfile } from './geology.js';
import { layTownStreets, paveCityStreets, streetEdgeAt } from './town-streets.js';
import { layPortProps, layUrbanClutter, pierBentStations, pierBrowStations, pierCraneStation } from './port-props.js';
import { emitTripoHarborCrane, emitTripoDockCleat } from './tripo-pier-assets.js';
import { decodeGizaSphinxMesh } from './models/giza-sphinx-mesh.js';
import { hasMonumentalSitePlan, buildMonumentalSiteCity } from './place-landmarks.js';
import { readHarbourGeography } from './harbour-geography.js';
import { carveRecordedChannel, worldOfPosition } from './harbour-defences.js';
import { fortRecordsFor } from './fort-records.js';
import {
  terrainSample,
  terrainSurfaceSample,
  safeLandfallStart,
} from './terrain-model.js';
import { vegetationProbability } from './vegetation.js';
import { readCrossingRiver } from './river-water.js';
import { nativeOwnGroundFor } from './native-towns.js';
import { BOARD_PLACEHOLDERS, OLD_WORLD_CITIES, boardTownHeld, oldWorldCityOf, oldWorldCountry, oldWorldCityNear, oldWorldPeople, oldWorldPortOnCity, runtimeBoardPortKey } from './old-world.js';
import { CITY_BLOCK_FLOATS } from './old-world-city.js';
import { CITY_QUAY } from './old-world-buildings.js';
import { regionalTideEnvelope } from './tides.js';
import { createInlandWaterSampler } from './inland-water.js';
import { createPartAssemblyCatalog } from './part-assembly.js';
import { ANIMAL_TYPE } from './animal-continuum.js';
import { seedCoastalWildlife } from './wildlife-ecology.js';
import { composeSceneManifest, scenePavingProfile } from './scene-grammar.js';
import {
  SOVEREIGN_INDIGENOUS_POLITIES,
  createIndigenousSovereigntyState,
  getActiveIndigenousSovereigntyState,
  setActiveIndigenousSovereigntyState,
  resetActiveIndigenousSovereigntyState,
  saveIndigenousSovereigntyToStorage,
  loadIndigenousSovereigntyFromStorage,
  serializeIndigenousSovereignty,
  restoreIndigenousSovereignty,
  resolveRegionSovereigntyRecord,
  applyIndigenousSupportAction,
} from './indigenous-sovereignty.js';
import {
  CAIRN_MATERIAL_TO_KIND,
  CAIRN_ARCHITECTURAL_TEMPLATES,
  isFraction,
  parseFraction,
  resolveNumeric,
  resolvePosition,
  toFraction,
  resolveCairnMaterial,
  resolveShapeReference,
  expandCairnVoxelPrimitive,
  emitCairnVoxelGrid,
  emitCairnScene,
} from './cairn-primitives.js';

export { terrainSurfaceSample };
export {
  CAIRN_MATERIAL_TO_KIND,
  CAIRN_ARCHITECTURAL_TEMPLATES,
  isFraction,
  parseFraction,
  resolveNumeric,
  resolvePosition,
  toFraction,
  resolveCairnMaterial,
  resolveShapeReference,
  expandCairnVoxelPrimitive,
  emitCairnVoxelGrid,
  emitCairnScene,
} from './cairn-primitives.js';
export {
  SOVEREIGN_INDIGENOUS_POLITIES,
  createIndigenousSovereigntyState,
  getActiveIndigenousSovereigntyState,
  setActiveIndigenousSovereigntyState,
  resetActiveIndigenousSovereigntyState,
  saveIndigenousSovereigntyToStorage,
  loadIndigenousSovereigntyFromStorage,
  serializeIndigenousSovereignty,
  restoreIndigenousSovereignty,
  resolveRegionSovereigntyRecord,
  applyIndigenousSupportAction,
} from './indigenous-sovereignty.js';

const COASTAL_DEG_TO_RAD = Math.PI / 180;
const COASTAL_RAD_TO_DEG = 180 / Math.PI;

function coastalMulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function coastalHashCoords(lat, lon, salt = 0x51550) {
  const qLat = Math.round(lat * 10000);
  const qLon = Math.round(lon * 10000);
  let h = (salt ^ Math.imul(qLat, 374761393) ^ Math.imul(qLon, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function coastalHash2D(ix, iz, seed) {
  let h = (seed ^ Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function coastalSmoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0 || 1)));
  return t * t * (3 - 2 * t);
}

function coastalValueNoise2D(x, z, seed) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  const a = coastalHash2D(ix, iz, seed);
  const b = coastalHash2D(ix + 1, iz, seed);
  const c = coastalHash2D(ix, iz + 1, seed);
  const d = coastalHash2D(ix + 1, iz + 1, seed);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

function coastalFbm2D(x, z, seed, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * coastalValueNoise2D(x * freq, z * freq, (seed + i * 1013) >>> 0);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

function coastalRidgeFbm2D(x, z, seed, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = coastalValueNoise2D(x * freq, z * freq, (seed + i * 1619) >>> 0);
    const ridge = 1 - Math.abs(2 * n - 1);
    sum += amp * ridge * ridge;
    norm += amp;
    amp *= 0.5;
    freq *= 2.07;
  }
  return sum / norm;
}

function coastalValueNoiseDeriv2D(x, z, seed) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const du = 30 * fx * fx * (fx * (fx - 2) + 1);
  const dv = 30 * fz * fz * (fz * (fz - 2) + 1);
  const a = coastalHash2D(ix, iz, seed);
  const b = coastalHash2D(ix + 1, iz, seed);
  const c = coastalHash2D(ix, iz + 1, seed);
  const d = coastalHash2D(ix + 1, iz + 1, seed);
  const k1 = b - a;
  const k2 = c - a;
  const k3 = a - b - c + d;
  return {
    val: a + k1 * u + k2 * v + k3 * u * v,
    dx: (k1 + k3 * v) * du,
    dz: (k2 + k3 * u) * dv,
  };
}

// Steep-preserving Uber-Noise: combines 2D domain warping with ridge-preserving
// valley erosion and incised gullies so mountain crests and headlands stay sharp
// while lower flanks erode into natural alluvial basins and drainage ravines.
export function coastalUberNoise2D(
  x,
  z,
  seed,
  { octaves = 6, warp = 0.36, erosion = 1.45, sharpness = 0.52 } = {}
) {
  const wx =
    warp > 0
      ? (coastalFbm2D(x * 0.85 + 3.7, z * 0.85 - 2.1, (seed ^ 0x13579bdf) >>> 0, 3) - 0.5) * warp
      : 0;
  const wz =
    warp > 0
      ? (coastalFbm2D(x * 0.85 - 5.3, z * 0.85 + 4.9, (seed ^ 0x2468ace1) >>> 0, 3) - 0.5) * warp
      : 0;
  let px = x + wx;
  let pz = z + wz;
  let sum = 0;
  let norm = 0;
  let amp = 0.5;
  let freq = 1.0;
  let gxSum = 0;
  let gzSum = 0;
  let crestCarry = 1.0;
  for (let i = 0; i < octaves; i++) {
    const { val, dx, dz } = coastalValueNoiseDeriv2D(px * freq, pz * freq, (seed + i * 2029) >>> 0);
    const s = 2 * val - 1;
    const smoothAbsS = Math.sqrt(s * s + 0.036);
    const ridge = Math.max(0, 1.08 - smoothAbsS);
    const ridgeSq = ridge * ridge;
    const dRidgeDval = -2 * (s / smoothAbsS);
    const blended = val * (1 - sharpness) + ridgeSq * sharpness;
    const dBlendedDval = 1 - sharpness + sharpness * 2 * ridge * dRidgeDval;
    gxSum += dx * dBlendedDval * amp;
    gzSum += dz * dBlendedDval * amp;
    // Erode low concave flanks with derivative damping, but protect sharp ridge crests from flattening!
    const grad2 = gxSum * gxSum + gzSum * gzSum;
    const valleyDamp = 1 / (1 + erosion * grad2);
    const crestKeep = Math.min(1, ridge * (0.45 + 0.55 * crestCarry));
    const effDamp = valleyDamp + (1 - valleyDamp) * crestKeep * sharpness * 0.65;
    sum += amp * blended * effDamp;
    norm += amp * (1 - 0.16 * sharpness);
    crestCarry = 0.55 * crestCarry + 0.45 * ridge;
    amp *= 0.5;
    freq *= 2.04;
  }
  const base = Math.max(0, Math.min(1, sum / Math.max(1e-4, norm)));
  // Subtle branching fluvial gully incision on mid-flanks (never cutting flat plains or summit needles)
  const gN = coastalValueNoise2D(px * 2.35 + 4.1, pz * 2.35 - 3.7, (seed ^ 0x51a7c3d9) >>> 0);
  const gully = Math.max(0, 1 - Math.abs(2 * gN - 1) * 5.2);
  const midFlank = Math.max(0, Math.min(1, base * (1 - base) * 4));
  return Math.max(0, Math.min(1, base - gully * gully * midFlank * 0.055 * sharpness));
}

// Curated ~1550 Spanish Main & Caribbean landfalls.
export const SPANISH_MAIN_1550_REGIONS = Object.freeze({
  saba: Object.freeze({
    id: 'saba',
    name: 'Saba · Wells Bay',
    subtitle: 'Lesser Antilles (Volcanic Island LiDAR)',
    era: 1550,
    regionGroup: 'Lesser Antilles',
    latitude: 17.635,
    longitude: -63.238,
    climate: 'tropical',
    coastalArchetype: 'volcanic-island',
    steepIslandDem: true,
    portType: 'careening-anchorage',
    settlementKind: 'colonial-port',
    hasColonialPort: true,
    shoreBearing: 112,
    seawardBearing: 292,
    peakElevationMetres: 870,
    span: 8192,
    size: 129,
    biomeSize: 128,
    albedoSize: 128,
    x: 0,
    z: -6000,
    vegetationSeed: 47231,
    vegetationCandidates: 16000,
    procedural: true,
  }),
  cartagena: Object.freeze({
    id: 'cartagena',
    name: 'Cartagena de Indias',
    subtitle: 'Tierra Firme · Fortified Harbor',
    era: 1550,
    regionGroup: 'Tierra Firme',
    latitude: 10.423,
    longitude: -75.548,
    climate: 'tropical',
    coastalArchetype: 'sheltered-bay',
    portType: 'fortified-harbor',
    settlementKind: 'colonial-port',
    hasColonialPort: true,
    shoreBearing: 82,
    seawardBearing: 255,
    peakElevationMetres: 165,
    span: 8192,
    size: 129,
    biomeSize: 128,
    albedoSize: 128,
    x: 0,
    z: -6000,
    vegetationSeed: 58109,
    vegetationCandidates: 18000,
    procedural: true,
  }),
  'nombre-de-dios': Object.freeze({
    id: 'nombre-de-dios',
    name: 'Nombre de Dios',
    subtitle: 'Castilla del Oro · Silver Terminal',
    era: 1550,
    regionGroup: 'Castilla del Oro',
    latitude: 9.579,
    longitude: -79.476,
    climate: 'tropical',
    coastalArchetype: 'estuary-bay',
    portType: 'silver-terminal',
    settlementKind: 'colonial-port',
    hasColonialPort: true,
    shoreBearing: 168,
    seawardBearing: 350,
    peakElevationMetres: 310,
    span: 8192,
    size: 129,
    biomeSize: 128,
    albedoSize: 128,
    x: 0,
    z: -6000,
    vegetationSeed: 63947,
    vegetationCandidates: 20000,
    procedural: true,
  }),
  'santo-domingo': Object.freeze({
    id: 'santo-domingo',
    name: 'Santo Domingo · Río Ozama',
    subtitle: 'Hispaniola · First Vice-Regal Citadel',
    era: 1550,
    regionGroup: 'Hispaniola',
    latitude: 18.472,
    longitude: -69.883,
    climate: 'tropical',
    coastalArchetype: 'river-mouth',
    portType: 'river-citadel',
    settlementKind: 'colonial-port',
    hasColonialPort: true,
    shoreBearing: 15,
    seawardBearing: 175,
    peakElevationMetres: 210,
    span: 8192,
    size: 129,
    biomeSize: 128,
    albedoSize: 128,
    x: 0,
    z: -6000,
    vegetationSeed: 71317,
    vegetationCandidates: 17000,
    procedural: true,
  }),
  havana: Object.freeze({
    id: 'havana',
    name: 'San Cristóbal de La Habana',
    subtitle: 'Cuba · Flota Rendezvous Basin',
    era: 1550,
    regionGroup: 'Cuba',
    latitude: 23.141,
    longitude: -82.352,
    climate: 'subtropical',
    coastalArchetype: 'harbor-channel',
    portType: 'rendezvous-basin',
    settlementKind: 'colonial-port',
    hasColonialPort: true,
    shoreBearing: 145,
    seawardBearing: 345,
    peakElevationMetres: 140,
    span: 8192,
    size: 129,
    biomeSize: 128,
    albedoSize: 128,
    x: 0,
    z: -6000,
    vegetationSeed: 84221,
    vegetationCandidates: 16500,
    procedural: true,
  }),
  'san-juan': Object.freeze({
    id: 'san-juan',
    name: 'San Juan de Puerto Rico',
    subtitle: 'Borikén · El Morro Headland Fortress',
    era: 1550,
    regionGroup: 'Borikén',
    latitude: 18.468,
    longitude: -66.118,
    climate: 'tropical',
    coastalArchetype: 'headland-bay',
    portType: 'headland-fortress',
    settlementKind: 'colonial-port',
    hasColonialPort: true,
    shoreBearing: 132,
    seawardBearing: 15,
    peakElevationMetres: 260,
    span: 8192,
    size: 129,
    biomeSize: 128,
    albedoSize: 128,
    x: 0,
    z: -6000,
    vegetationSeed: 91753,
    vegetationCandidates: 17500,
    procedural: true,
  }),
  lisbon: Object.freeze({
    id: 'lisbon',
    name: 'Lisboa · Ribeira das Naus',
    subtitle: 'Tagus Estuary · Royal Arsenal Dock',
    era: 1550,
    regionGroup: 'Lusitania',
    latitude: 38.707,
    longitude: -9.136,
    climate: 'temperate',
    coastalArchetype: 'estuary-bay',
    portType: 'royal-arsenal-dock',
    settlementKind: 'colonial-port',
    hasColonialPort: true,
    shoreBearing: 355,
    seawardBearing: 245,
    peakElevationMetres: 195,
    span: 8192,
    size: 129,
    biomeSize: 128,
    albedoSize: 128,
    x: 0,
    z: -6000,
    vegetationSeed: 38707,
    vegetationCandidates: 16000,
    procedural: true,
  }),
});

// Historical Colonial Eras (1550–1689) for era-by-era and year-by-year colony growth.
export const COLONIAL_ERAS = Object.freeze([
  Object.freeze({
    id: 'hapsburg-conquistador',
    startYear: 1492,
    endYear: 1579,
    defaultYear: 1550,
    label: '1550 · Hapsburg Conquistador & Flota Era',
    shortLabel: '1550s Conquistador Era',
    summary: 'Early Spanish Main ports, Casa de la Contratación silver fleets, and Portuguese Carreira da Índia trade.',
    fortificationStyle: 'early-baluarte',
  }),
  Object.freeze({
    id: 'iberian-union-antonelli',
    startYear: 1580,
    endYear: 1619,
    defaultYear: 1598,
    label: '1580–1619 · Iberian Union & Antonelli Fortresses',
    shortLabel: '1580s–1610s Antonelli Era',
    summary: 'Bautista Antonelli’s Caribbean star-fortress program, Drake’s raids, transfer from Nombre de Dios to Portobelo (1597), and first English/French/Dutch footholds.',
    fortificationStyle: 'antonelli-trace',
  }),
  Object.freeze({
    id: 'atlantic-planting',
    startYear: 1620,
    endYear: 1649,
    defaultYear: 1635,
    label: '1620–1649 · Seventeenth-Century Colonial Planting',
    shortLabel: '1620s–1640s Colonial Planting',
    summary: 'Founding of New Amsterdam (1624), Tortuga (1625), Barbados (1628), Boston (1630), Curaçao (1634), and Martinique (1635).',
    fortificationStyle: 'bastion-curtain',
  }),
  Object.freeze({
    id: 'buccaneer-commonwealth',
    startYear: 1650,
    endYear: 1674,
    defaultYear: 1665,
    label: '1650–1674 · Brethren of the Coast & Port Royal',
    shortLabel: '1650s–1670s Buccaneer Era',
    summary: 'Rise of Port Royal (1655), Cape Town (1652), Charles Town (1670), and Henry Morgan’s 1671 sack of Panamá Viejo.',
    fortificationStyle: 'citadel-batteries',
  }),
  Object.freeze({
    id: 'high-buccaneer-1680s',
    startYear: 1675,
    endYear: 1689,
    defaultYear: 1680,
    label: '1675–1689 · High Buccaneer Era & Vauban Citadels',
    shortLabel: '1680s High Buccaneer Era',
    summary: 'Peak of the 1680s Caribbean & Atlantic colonies, double-bastioned Vauban/Antonelli citadels, and full vice-regal harbor cities.',
    fortificationStyle: 'vauban-double-citadel',
  }),
]);

export const ANCIENT_ANTIQUITY_ERA = Object.freeze({
  id: 'ancient-antiquity',
  startYear: -3500,
  endYear: 500,
  defaultYear: -2550,
  label: '2550 BCE · Old Kingdom Nile & Antiquity',
  shortLabel: 'Ancient Antiquity',
  summary: 'Old Kingdom Egypt along the Ahramat Branch of the Nile: gleaming white Tura limestone Great Pyramids, golden pyramidions, and ancient river barques.',
  fortificationStyle: 'ancient-monumental',
});

export function isAncientYear(year) {
  const y = Number(year);
  return Number.isFinite(y) && y < 1492;
}

export function formatHistoricalYear(year) {
  const y = Math.round(Number(year));
  if (!Number.isFinite(y)) return '1550';
  return y <= 0 ? `${Math.max(1, Math.abs(y))} BCE` : String(y);
}

export function resolveColonialEra(yearOrId = 1550) {
  if (typeof yearOrId === 'string') {
    if (yearOrId === ANCIENT_ANTIQUITY_ERA.id) return Object.freeze({ ...ANCIENT_ANTIQUITY_ERA, year: ANCIENT_ANTIQUITY_ERA.defaultYear });
    const byId = COLONIAL_ERAS.find((e) => e.id === yearOrId);
    if (byId) return Object.freeze({ ...byId, year: byId.defaultYear });
    const parsed = Number(yearOrId);
    if (Number.isFinite(parsed)) return resolveColonialEra(parsed);
  }
  const raw = Number(yearOrId);
  if (Number.isFinite(raw) && raw < 1492) {
    const y = Math.max(-3500, Math.round(raw));
    const yrLabel = formatHistoricalYear(y);
    if (y > 500) {
      return Object.freeze({
        ...ANCIENT_ANTIQUITY_ERA,
        id: 'medieval-maritime',
        year: y,
        label: `${yrLabel} · Viking & Medieval Maritime Age`,
        shortLabel: yrLabel,
      });
    }
    return Object.freeze({
      ...ANCIENT_ANTIQUITY_ERA,
      year: y,
      label: `${yrLabel} · Old Kingdom Nile & Antiquity`,
      shortLabel: yrLabel,
    });
  }
  if (Number.isFinite(raw) && raw > 1689) {
    const y = Math.min(2026, Math.round(raw));
    const last = COLONIAL_ERAS[COLONIAL_ERAS.length - 1];
    const eraTag = y < 1830 ? 'Age of Sail' : y < 1920 ? 'Age of Clippers' : 'Modern Ocean Voyaging';
    return Object.freeze({
      ...last,
      id: y < 1830 ? 'age-of-sail' : y < 1920 ? 'clipper-era' : 'modern-voyaging',
      year: y,
      label: `${y} · ${eraTag}`,
      shortLabel: `${y} ${eraTag}`,
    });
  }
  const y = Number.isFinite(raw) ? Math.max(1492, Math.min(1689, Math.round(raw))) : 1550;
  for (const era of COLONIAL_ERAS) {
    if (y >= era.startYear && y <= era.endYear) return Object.freeze({ ...era, year: y });
  }
  const fallback = y < COLONIAL_ERAS[0].startYear ? COLONIAL_ERAS[0] : COLONIAL_ERAS[COLONIAL_ERAS.length - 1];
  return Object.freeze({ ...fallback, year: y });
}

export const OLD_WORLD_SEA_BEARINGS = Object.freeze({
  lisbon: 245,
  lisboa: 245,
  venice: 155,
  venezia: 155,
  seville: 215,
  sevilla: 215,
  'cadiz-sanlucar': 265,
  'palos-huelva': 215,
  porto: 265,
  'la-coruna': 25,
  antwerp: 295,
  antwerpen: 295,
  azores: 195,
  angra: 195,
  madeira: 185,
  funchal: 185,
  'las-palmas': 80,
  tenerife: 120,
  'ribeira-grande': 215,
  ceuta: 45,
  saojorge: 165,
  'sao-jorge': 165,
  'sao-jorge-da-mina': 165,
  elmina: 165,
  goa: 255,
  malacca: 225,
  nagasaki: 225,
  cartagena: 255,
  havana: 345,
  veracruz: 65,
  'santo-domingo': 175,
  santodomingo: 175,
  'san-juan': 15,
  sanjuan: 15,
  'nombre-de-dios': 350,
  nombre: 350,
  saba: 292,
});

// Gazetteer of c. 1550 colonial and Old World maritime ports.
// Landfalls outside colonized ports at a given simulation year generate wilderness anchorages.
// Note: `shoreBearing` is the landward harbor-approach compass bearing (water -> shore) used by `coastalFrame`;
// `seawardBearing` is the regional open-ocean / estuary-mouth bearing (degrees clockwise from North).
export const HISTORICAL_1550_PORTS = Object.freeze([
  Object.freeze({ id: 'saba', name: 'Saba · Wells Bay', latitude: 17.635, longitude: -63.238, shoreBearing: 112, seawardBearing: 292, coastalArchetype: 'volcanic-island', foundedYear: 1540, crown: 'spain', baseTier: 1 }),
  Object.freeze({ id: 'cartagena', name: 'Cartagena de Indias', latitude: 10.423, longitude: -75.548, shoreBearing: 82, seawardBearing: 255, coastalArchetype: 'sheltered-bay', foundedYear: 1533, fortProgramYear: 1586, crown: 'spain', baseTier: 3 }),
  Object.freeze({ id: 'nombre-de-dios', name: 'Nombre de Dios', latitude: 9.579, longitude: -79.476, shoreBearing: 168, seawardBearing: 350, coastalArchetype: 'estuary-bay', foundedYear: 1510, declinedYear: 1597, supersededBy: 'portobelo', crown: 'spain', baseTier: 2 }),
  Object.freeze({ id: 'santo-domingo', name: 'Santo Domingo', latitude: 18.472, longitude: -69.883, shoreBearing: 15, seawardBearing: 175, coastalArchetype: 'river-mouth', foundedYear: 1496, fortProgramYear: 1540, crown: 'spain', baseTier: 3 }),
  Object.freeze({ id: 'havana', name: 'San Cristóbal de La Habana', latitude: 23.141, longitude: -82.352, shoreBearing: 145, seawardBearing: 345, coastalArchetype: 'harbor-channel', foundedYear: 1519, fortProgramYear: 1589, crown: 'spain', baseTier: 3 }),
  Object.freeze({ id: 'san-juan', name: 'San Juan de Puerto Rico', latitude: 18.468, longitude: -66.118, shoreBearing: 132, seawardBearing: 15, coastalArchetype: 'headland-bay', foundedYear: 1521, fortProgramYear: 1539, crown: 'spain', baseTier: 3 }),
  Object.freeze({ id: 'veracruz', name: 'San Juan de Ulúa · Veracruz', latitude: 19.209, longitude: -96.131, shoreBearing: 245, seawardBearing: 65, coastalArchetype: 'sheltered-bay', foundedYear: 1519, fortProgramYear: 1590, crown: 'spain', baseTier: 3 }),
  Object.freeze({ id: 'campeche', name: 'San Francisco de Campeche', latitude: 19.845, longitude: -90.537, shoreBearing: 125, seawardBearing: 305, coastalArchetype: 'sheltered-bay', foundedYear: 1540, fortProgramYear: 1656, crown: 'spain', baseTier: 2 }),
  Object.freeze({ id: 'santa-marta', name: 'Santa Marta', latitude: 11.241, longitude: -74.211, shoreBearing: 95, seawardBearing: 275, coastalArchetype: 'headland-bay', foundedYear: 1525, crown: 'spain', baseTier: 2 }),
  Object.freeze({ id: 'cumana', name: 'Cumaná · Nueva Cádiz', latitude: 10.464, longitude: -64.177, shoreBearing: 135, seawardBearing: 315, coastalArchetype: 'estuary-bay', foundedYear: 1515, crown: 'spain', baseTier: 2 }),
  Object.freeze({ id: 'coro', name: 'Santa Ana de Coro · La Vela', latitude: 11.456, longitude: -69.569, shoreBearing: 200, seawardBearing: 20, coastalArchetype: 'sheltered-bay', foundedYear: 1527, crown: 'spain', baseTier: 2 }),
  Object.freeze({ id: 'panama-viejo', name: 'Nuestra Señora de la Asunción de Panamá', latitude: 9.006, longitude: -79.485, shoreBearing: 335, seawardBearing: 155, coastalArchetype: 'estuary-bay', foundedYear: 1519, sackedYear: 1671, rebuiltYear: 1673, crown: 'spain', baseTier: 3 }),
  Object.freeze({ id: 'acapulco', name: 'Acapulco', latitude: 16.849, longitude: -99.908, shoreBearing: 350, seawardBearing: 195, coastalArchetype: 'sheltered-bay', foundedYear: 1550, fortProgramYear: 1615, crown: 'spain', baseTier: 2 }),
  Object.freeze({ id: 'santiago-de-cuba', name: 'Santiago de Cuba', latitude: 20.021, longitude: -75.829, shoreBearing: 10, seawardBearing: 190, coastalArchetype: 'harbor-channel', foundedYear: 1515, fortProgramYear: 1638, crown: 'spain', baseTier: 2 }),
  Object.freeze({ id: 'trujillo', name: 'Trujillo', latitude: 15.918, longitude: -85.954, shoreBearing: 155, seawardBearing: 335, coastalArchetype: 'sheltered-bay', foundedYear: 1524, crown: 'spain', baseTier: 2 }),
  Object.freeze({ id: 'callao', name: 'El Callao · Ciudad de los Reyes', latitude: -12.056, longitude: -77.148, shoreBearing: 80, seawardBearing: 260, coastalArchetype: 'headland-bay', foundedYear: 1537, fortProgramYear: 1640, crown: 'spain', baseTier: 3 }),
  Object.freeze({ id: 'salvador-da-bahia', name: 'São Salvador da Bahia de Todos os Santos', latitude: -12.971, longitude: -38.511, shoreBearing: 95, seawardBearing: 245, coastalArchetype: 'sheltered-bay', foundedYear: 1549, fortProgramYear: 1598, crown: 'portugal', baseTier: 3 }),
  Object.freeze({ id: 'sao-vicente', name: 'São Vicente · Santos', latitude: -23.961, longitude: -46.388, shoreBearing: 340, seawardBearing: 160, coastalArchetype: 'estuary-bay', foundedYear: 1532, crown: 'portugal', baseTier: 2 }),
  Object.freeze({ id: 'olinda', name: 'Olinda · Recife', latitude: -8.012, longitude: -34.851, shoreBearing: 280, seawardBearing: 100, coastalArchetype: 'headland-bay', foundedYear: 1535, fortProgramYear: 1630, crown: 'portugal', baseTier: 3 }),
  Object.freeze({ id: 'cadiz-sanlucar', name: 'Cádiz · Sanlúcar de Barrameda', latitude: 36.65, longitude: -6.32, shoreBearing: 115, seawardBearing: 265, coastalArchetype: 'estuary-bay', foundedYear: 1264, fortProgramYear: 1596, crown: 'spain', baseTier: 3 }),
  Object.freeze({ id: 'palos-huelva', name: 'Palos de la Frontera · Huelva', latitude: 37.228, longitude: -6.893, shoreBearing: 35, seawardBearing: 215, coastalArchetype: 'river-mouth', foundedYear: 1322, crown: 'spain', baseTier: 2 }),
  // The Old World towns on their own ground, each the board of its city (js/old-world.js OLD_WORLD_CITIES).
  Object.freeze({ id: 'cadiz', name: 'Cádiz', latitude: 36.5297, longitude: -6.2927, shoreBearing: 230, seawardBearing: 290, coastalArchetype: 'headland-bay', foundedYear: 1262, crown: 'spain', baseTier: 2 }),
  Object.freeze({ id: 'sanlucar', name: 'Sanlúcar de Barrameda', latitude: 36.7783, longitude: -6.3515, shoreBearing: 150, seawardBearing: 300, coastalArchetype: 'river-mouth', foundedYear: 1297, crown: 'spain', baseTier: 2 }),
  Object.freeze({ id: 'huelva', name: 'Huelva', latitude: 37.2583, longitude: -6.9508, shoreBearing: 35, seawardBearing: 215, coastalArchetype: 'estuary-bay', foundedYear: 1262, crown: 'spain', baseTier: 2 }),
  Object.freeze({ id: 'setubal', name: 'Setúbal', latitude: 38.5244, longitude: -8.8926, shoreBearing: 5, seawardBearing: 235, coastalArchetype: 'estuary-bay', foundedYear: 1249, crown: 'portugal', baseTier: 2 }),
  // The river ports: Seville's Arenal on the Guadalquivir, the port of the Indies, and Porto's Ribeira on the Douro.
  Object.freeze({ id: 'seville', name: 'Sevilla · Arenal', latitude: 37.3826, longitude: -5.9963, shoreBearing: 100, seawardBearing: 215, coastalArchetype: 'river-mouth', foundedYear: 1248, crown: 'spain', baseTier: 4 }),
  Object.freeze({ id: 'porto', name: 'Porto · Ribeira', latitude: 41.1406, longitude: -8.6110, shoreBearing: 0, seawardBearing: 265, coastalArchetype: 'river-mouth', foundedYear: 868, crown: 'portugal', baseTier: 3 }),
  Object.freeze({ id: 'lisbon', name: 'Lisbon · Tagus Estuary', latitude: 38.707, longitude: -9.136, shoreBearing: 355, seawardBearing: 245, coastalArchetype: 'estuary-bay', foundedYear: 1147, fortProgramYear: 1515, crown: 'portugal', baseTier: 4 }),
  Object.freeze({ id: 'venice', name: 'Venezia · Bacino di San Marco', latitude: 45.432, longitude: 12.340, shoreBearing: 345, seawardBearing: 155, coastalArchetype: 'sheltered-bay', foundedYear: 697, fortProgramYear: 1500, crown: 'venice', baseTier: 4 }),
  Object.freeze({ id: 'algiers', name: 'Al-Jaza’ir · Algiers', latitude: 36.775, longitude: 3.060, shoreBearing: 250, seawardBearing: 70, coastalArchetype: 'headland-bay', foundedYear: 1050, fortProgramYear: 1529, crown: 'barbary', baseTier: 3 }),
  Object.freeze({ id: 'alexandria', name: 'Alexandria · Eastern Harbour', latitude: 31.200, longitude: 29.900, shoreBearing: 165, seawardBearing: 345, coastalArchetype: 'sheltered-bay', foundedYear: 1050, fortProgramYear: 1477, crown: 'ottoman', baseTier: 4 }),
  Object.freeze({ id: 'giza-nile', name: 'Nile · Giza & the Great Pyramids', latitude: 29.9792, longitude: 31.1485, shoreBearing: 270, seawardBearing: 0, coastalArchetype: 'river-corridor', syntheticTerrain: true, foundedYear: -2580, crown: 'egypt', baseTier: 4 }),
  Object.freeze({ id: 'istanbul', name: 'Constantinople · İstanbul', latitude: 41.015, longitude: 28.980, shoreBearing: 240, seawardBearing: 145, coastalArchetype: 'harbor-channel', foundedYear: 1050, fortProgramYear: 1458, crown: 'ottoman', baseTier: 4 }),
  Object.freeze({ id: 'la-coruna', name: 'La Coruña', latitude: 43.371, longitude: -8.396, shoreBearing: 220, seawardBearing: 25, coastalArchetype: 'headland-bay', foundedYear: 1208, fortProgramYear: 1589, crown: 'spain', baseTier: 3 }),
  Object.freeze({ id: 'las-palmas', name: 'Las Palmas de Gran Canaria', latitude: 28.124, longitude: -15.43, shoreBearing: 260, seawardBearing: 80, coastalArchetype: 'headland-bay', foundedYear: 1478, crown: 'spain', baseTier: 2 }),
  Object.freeze({ id: 'tenerife', name: 'Santa Cruz de Tenerife', latitude: 28.463, longitude: -16.251, shoreBearing: 300, seawardBearing: 120, coastalArchetype: 'volcanic-island', foundedYear: 1494, crown: 'spain', baseTier: 2 }),
  Object.freeze({ id: 'funchal', name: 'Funchal · Madeira', latitude: 32.647, longitude: -16.908, shoreBearing: 5, seawardBearing: 185, coastalArchetype: 'volcanic-island', foundedYear: 1424, crown: 'portugal', baseTier: 2 }),
  Object.freeze({ id: 'angra', name: 'Angra do Heroísmo · Terceira', latitude: 38.655, longitude: -27.218, shoreBearing: 15, seawardBearing: 195, coastalArchetype: 'volcanic-island', foundedYear: 1450, fortProgramYear: 1582, crown: 'portugal', baseTier: 3 }),
  Object.freeze({ id: 'ribeira-grande', name: 'Ribeira Grande · Santiago', latitude: 14.916, longitude: -23.605, shoreBearing: 35, seawardBearing: 215, coastalArchetype: 'volcanic-island', foundedYear: 1462, fortProgramYear: 1587, crown: 'portugal', baseTier: 2 }),
  Object.freeze({ id: 'goree', name: 'Ilha de Palma · Gorée', latitude: 14.667, longitude: -17.398, shoreBearing: 300, seawardBearing: 120, coastalArchetype: 'volcanic-island', foundedYear: 1444, fortProgramYear: 1588, crown: 'portugal', baseTier: 2 }),
  Object.freeze({ id: 'elmina', name: 'São Jorge da Mina · Elmina', latitude: 5.083, longitude: -1.348, shoreBearing: 355, seawardBearing: 175, coastalArchetype: 'headland-bay', foundedYear: 1482, fortProgramYear: 1482, crown: 'portugal', baseTier: 3 }),
  Object.freeze({ id: 'kilwa', name: 'Kilwa Kisiwani', latitude: -8.960, longitude: 39.505, shoreBearing: 260, seawardBearing: 80, coastalArchetype: 'harbor-channel', foundedYear: 1050, fortProgramYear: 1505, crown: 'swahili', baseTier: 3 }),
  Object.freeze({ id: 'mombasa', name: 'Mombasa · Nyali Sound', latitude: -4.060, longitude: 39.675, shoreBearing: 285, seawardBearing: 105, coastalArchetype: 'harbor-channel', foundedYear: 1050, fortProgramYear: 1593, crown: 'swahili', baseTier: 3 }),
  Object.freeze({ id: 'hormuz', name: 'Hormuz · Strait of Hormuz', latitude: 27.095, longitude: 56.455, shoreBearing: 185, seawardBearing: 5, coastalArchetype: 'volcanic-island', foundedYear: 1300, fortProgramYear: 1507, crown: 'portugal', baseTier: 4 }),
  Object.freeze({ id: 'goa', name: 'Velha Goa', latitude: 15.498, longitude: 73.828, shoreBearing: 75, seawardBearing: 255, coastalArchetype: 'river-mouth', foundedYear: 1510, fortProgramYear: 1595, crown: 'portugal', baseTier: 3 }),
  Object.freeze({ id: 'calicut', name: 'Calicut · Kozhikode', latitude: 11.250, longitude: 75.770, shoreBearing: 85, seawardBearing: 265, coastalArchetype: 'sheltered-bay', foundedYear: 1050, fortProgramYear: 1531, crown: 'malabar', baseTier: 3 }),
  Object.freeze({ id: 'malacca', name: 'Malacca', latitude: 2.193, longitude: 102.249, shoreBearing: 45, seawardBearing: 225, coastalArchetype: 'river-mouth', foundedYear: 1511, fortProgramYear: 1641, crown: 'portugal', baseTier: 3 }),
// An Old World port stands on the ground of the city it serves (js/old-world.js), on ground as wide as a region's.
].map((port) => oldWorldPortOnCity(port, 8192)));

// Complete chronological gazetteer of colonial ports from 1492 through the 1680s (1550–1689).
export const HISTORICAL_COLONIAL_PORTS = Object.freeze([
  ...HISTORICAL_1550_PORTS,
  // Late 16th-century foundations (1551–1599)
  Object.freeze({ id: 'macau', name: 'Cidade do Nome de Deus · Macau', latitude: 22.198, longitude: 113.545, shoreBearing: 325, seawardBearing: 145, coastalArchetype: 'headland-bay', foundedYear: 1557, fortProgramYear: 1617, crown: 'portugal', baseTier: 3 }),
  Object.freeze({ id: 'st-augustine', name: 'San Agustín de La Florida (St. Augustine)', latitude: 29.894, longitude: -81.312, shoreBearing: 265, coastalArchetype: 'estuary-bay', foundedYear: 1565, fortProgramYear: 1672, crown: 'spain', baseTier: 2 }),
  Object.freeze({ id: 'rio-de-janeiro', name: 'São Sebastião do Rio de Janeiro', latitude: -22.906, longitude: -43.172, shoreBearing: 340, coastalArchetype: 'sheltered-bay', foundedYear: 1565, fortProgramYear: 1618, crown: 'portugal', baseTier: 3 }),
  Object.freeze({ id: 'manila', name: 'Intramuros de Manila · Cavite', latitude: 14.589, longitude: 120.974, shoreBearing: 85, coastalArchetype: 'sheltered-bay', foundedYear: 1571, fortProgramYear: 1593, crown: 'spain', baseTier: 3 }),
  // Nagasaki opened to Portuguese Nanban trade in 1571 under Daimyo Ōmura Sumitada (never Portuguese crown territory in 1550).
  Object.freeze({ id: 'nagasaki', name: 'Nagasaki Bay', latitude: 32.75, longitude: 129.867, shoreBearing: 45, seawardBearing: 225, coastalArchetype: 'harbor-channel', foundedYear: 1571, fortProgramYear: 1580, crown: 'japan', baseTier: 2 }),
  Object.freeze({ id: 'portobelo', name: 'San Felipe de Portobelo', latitude: 9.555, longitude: -79.654, shoreBearing: 75, coastalArchetype: 'sheltered-bay', foundedYear: 1597, fortProgramYear: 1597, crown: 'spain', baseTier: 3 }),
  // Early 17th-century foundations (1600–1639)
  Object.freeze({ id: 'jamestown', name: 'Jamestown · Virginia', latitude: 37.208, longitude: -76.778, shoreBearing: 30, coastalArchetype: 'river-mouth', foundedYear: 1607, fortProgramYear: 1665, crown: 'england', baseTier: 2 }),
  Object.freeze({ id: 'quebec', name: 'Québec · Stadacona', latitude: 46.813, longitude: -71.202, shoreBearing: 320, pilotDrop: Object.freeze({ latitude: 48, longitude: -62.5 }), coastalArchetype: 'river-mouth', foundedYear: 1608, fortProgramYear: 1660, crown: 'france', baseTier: 2 }),
  Object.freeze({ id: 'bermuda', name: "St. George's · Bermuda", latitude: 32.381, longitude: -64.678, shoreBearing: 310, coastalArchetype: 'harbor-channel', foundedYear: 1612, fortProgramYear: 1620, crown: 'england', baseTier: 2 }),
  Object.freeze({ id: 'batavia', name: 'Batavia · Sunda Kelapa', latitude: -6.127, longitude: 106.812, shoreBearing: 185, coastalArchetype: 'estuary-bay', foundedYear: 1619, fortProgramYear: 1627, crown: 'netherlands', baseTier: 3 }),
  Object.freeze({ id: 'plymouth-colony', name: 'Plymouth Colony · New England', latitude: 41.958, longitude: -70.662, shoreBearing: 255, coastalArchetype: 'sheltered-bay', foundedYear: 1620, crown: 'england', baseTier: 2 }),
  Object.freeze({ id: 'new-amsterdam', name: 'New Amsterdam · New York Harbor', latitude: 40.703, longitude: -74.014, shoreBearing: 15, coastalArchetype: 'harbor-channel', foundedYear: 1624, fortProgramYear: 1664, crown: 'netherlands', baseTier: 3 }),
  Object.freeze({ id: 'st-kitts', name: 'Basseterre · St. Christopher (St. Kitts)', latitude: 17.295, longitude: -62.725, shoreBearing: 45, coastalArchetype: 'headland-bay', foundedYear: 1624, fortProgramYear: 1666, crown: 'england', baseTier: 2 }),
  Object.freeze({ id: 'tortuga', name: 'Cayona · Île de la Tortue (Tortuga)', latitude: 20.008, longitude: -72.792, shoreBearing: 15, coastalArchetype: 'harbor-channel', foundedYear: 1625, fortProgramYear: 1640, crown: 'france', baseTier: 2 }),
  Object.freeze({ id: 'bridgetown', name: 'Bridgetown · Carlisle Bay (Barbados)', latitude: 13.097, longitude: -59.618, shoreBearing: 55, coastalArchetype: 'sheltered-bay', foundedYear: 1628, fortProgramYear: 1656, crown: 'england', baseTier: 3 }),
  Object.freeze({ id: 'boston', name: 'Boston · Massachusetts Bay', latitude: 42.360, longitude: -71.059, shoreBearing: 275, coastalArchetype: 'harbor-channel', foundedYear: 1630, fortProgramYear: 1665, crown: 'england', baseTier: 3 }),
  Object.freeze({ id: 'curacao', name: 'Willemstad · St. Anna Bay (Curaçao)', latitude: 12.108, longitude: -68.935, shoreBearing: 35, coastalArchetype: 'harbor-channel', foundedYear: 1634, fortProgramYear: 1635, crown: 'netherlands', baseTier: 3 }),
  Object.freeze({ id: 'fort-royal-martinique', name: 'Fort-Royal · Martinique', latitude: 14.602, longitude: -61.068, shoreBearing: 20, coastalArchetype: 'sheltered-bay', foundedYear: 1635, fortProgramYear: 1672, crown: 'france', baseTier: 2 }),
  // Mid-to-late 17th-century foundations up to the 1680s (1640–1689)
  Object.freeze({ id: 'cape-town', name: 'Kaapstad · Table Bay (Cape Town)', latitude: -33.928, longitude: 18.423, shoreBearing: 188, seawardBearing: 8, coastalArchetype: 'headland-bay', peakElevationMetres: 1085, foundedYear: 1652, fortProgramYear: 1666, crown: 'netherlands', baseTier: 3 }),
  Object.freeze({ id: 'port-royal', name: 'Port Royal · Cagway Spit (Jamaica)', latitude: 17.937, longitude: -76.841, shoreBearing: 350, coastalArchetype: 'harbor-channel', foundedYear: 1655, fortProgramYear: 1662, crown: 'england', baseTier: 3 }),
  Object.freeze({ id: 'nassau', name: 'Charles Town · New Providence (Nassau)', latitude: 25.078, longitude: -77.343, shoreBearing: 195, coastalArchetype: 'harbor-channel', foundedYear: 1666, fortProgramYear: 1680, crown: 'england', baseTier: 2 }),
  Object.freeze({ id: 'cap-francois', name: 'Cap-François · Saint-Domingue', latitude: 19.759, longitude: -72.201, shoreBearing: 205, coastalArchetype: 'sheltered-bay', foundedYear: 1670, crown: 'france', baseTier: 2 }),
  Object.freeze({ id: 'charleston', name: 'Charles Town · Carolina (Charleston)', latitude: 32.776, longitude: -79.928, shoreBearing: 315, coastalArchetype: 'estuary-bay', foundedYear: 1670, fortProgramYear: 1680, crown: 'england', baseTier: 2 }),
  Object.freeze({ id: 'philadelphia', name: 'Philadelphia · Delaware River', latitude: 39.947, longitude: -75.141, shoreBearing: 285, coastalArchetype: 'river-mouth', foundedYear: 1682, crown: 'england', baseTier: 2 }),
]);

// Iconic uninhabited or natural maritime landmark coasts (non-port headlands & passages).
export const NAMED_LANDMARK_COASTS = Object.freeze([
  Object.freeze({
    id: 'cape-horn',
    name: 'Cape Horn · Isla Hornos',
    subtitle: 'Tierra del Fuego · Drake Passage',
    regionGroup: 'Southern Ocean',
    latitude: -55.980,
    longitude: -67.289,
    shoreBearing: 5,
    seawardBearing: 185,
    coastalArchetype: 'fjord-cliff',
    climate: 'subpolar',
    steepIslandDem: true,
    peakElevationMetres: 425,
    hasColonialPort: false,
    settlementKind: 'wilderness-anchorage',
    portType: 'none',
    aliases: Object.freeze(['cape horn', 'cabo de hornos', 'isla hornos', 'the horn', 'drake passage']),
  }),
  Object.freeze({
    id: 'waimea-kauai',
    name: 'Waimea Bay · Kauaʻi (Hawaiʻi)',
    subtitle: 'Kingdom of Kauaʻi · Hawaiian Islands',
    regionGroup: 'Polynesia & Pacific',
    latitude: 21.953,
    longitude: -159.669,
    shoreBearing: 25,
    seawardBearing: 205,
    coastalArchetype: 'volcanic-island',
    climate: 'tropical',
    steepIslandDem: true,
    peakElevationMetres: 880,
    hasColonialPort: false,
    hasIndigenousSettlement: true,
    settlementKind: 'wilderness-anchorage',
    portType: 'wilderness-anchorage',
    aliases: Object.freeze(['hawaii', 'hawaiʻi', 'kauai', 'kauaʻi', 'waimea', 'waimea bay', 'first contact', 'cook']),
  }),
  Object.freeze({
    id: 'elephant-island',
    name: 'Elephant Island · Weddell Sea Ice',
    subtitle: 'South Shetland Islands · Antarctic Pack Ice',
    regionGroup: 'Antarctica & Southern Ocean',
    latitude: -61.100,
    longitude: -55.140,
    shoreBearing: 205,
    seawardBearing: 25,
    coastalArchetype: 'fjord-cliff',
    climate: 'subpolar',
    steepIslandDem: true,
    peakElevationMetres: 853,
    hasColonialPort: false,
    settlementKind: 'wilderness-anchorage',
    portType: 'none',
    seaIce: Object.freeze({ active: true, density: 0.78, tabularBergs: 18, pinnacleBergs: 14 }),
    aliases: Object.freeze(['elephant island', 'weddell sea', 'shackleton', 'endurance', 'antarctica', 'sea ice', 'pack ice']),
  }),
]);

// The crown a port of record answers to, read from any of its names: its id, its coast's name or its Old World city's
// ("Sevilla", "Lisboa", "New Amsterdam"), as the model names a ship's home port. Null for a port no record holds.
const portCrownFold = (text) => String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/\s*[·,(]\s*/)[0].trim();
let portCrowns = null;
export function portCrownByName(name) {
  const key = portCrownFold(name);
  if (!key) return null;
  if (!portCrowns) {
    portCrowns = new Map();
    const ports = [...HISTORICAL_1550_PORTS, ...HISTORICAL_COLONIAL_PORTS];
    const note = (names, crown) => { for (const one of names) { const k = portCrownFold(one); if (k && crown && !portCrowns.has(k)) portCrowns.set(k, crown); } };
    for (const port of ports) note([port.id, port.name], port.crown);
    for (const city of OLD_WORLD_CITIES) note([city.id, city.name], ports.find((port) => port.id === city.port)?.crown);
  }
  return portCrowns.get(key) ?? portCrowns.get(key.replace(/\s+/g, '-')) ?? null;
}

export function findHistoricalColonialPort(latitude, longitude, regionId = null, year = 1550, maxDistDeg = 0.32) {
  const simYear = Number.isFinite(Number(year)) ? Math.round(Number(year)) : 1550;
  if (typeof regionId === 'string') {
    const byId = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === regionId);
    if (byId) return simYear >= byId.foundedYear ? byId : null;
  }
  const lat = Number(latitude);
  const lon = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const cosLat = Math.max(0.15, Math.cos(lat * COASTAL_DEG_TO_RAD));
  let nearestAnyYear = null;
  let nearestAnyDist = maxDistDeg;
  for (const port of HISTORICAL_COLONIAL_PORTS) {
    const dLat = lat - port.latitude;
    const dLon = (lon - port.longitude) * cosLat;
    const dist = Math.hypot(dLat, dLon);
    if (dist <= nearestAnyDist) {
      nearestAnyDist = dist;
      nearestAnyYear = port;
    }
  }
  if (!nearestAnyYear) return null;
  return simYear >= nearestAnyYear.foundedYear ? nearestAnyYear : null;
}

// The id a coast is known by, which is also the key its board is kept under and looked for by (js/board-keep.js):
// its own id where it has one; in any year but 1550, the historical port standing there by then; otherwise the name
// of its coordinates (runtimeBoardPortKey, js/old-world.js). resolveGlobalCoastalRegion names every region through
// this, so whoever must know a place's key before its region is made asks here and is given the same one. A native
// town on its own ground (js/native-towns.js nativeOwnGroundFor) is known by its coast's id, the one its board is
// baked and kept under and its town is looked for by, whether it was asked for by its coast's name or by its own.
export function coastalRegionId({ id, latitude, longitude, year } = {}) {
  const rawYr = Number(year);
  const simYear = Number.isFinite(rawYr) && rawYr >= -3500 && rawYr <= 1850 ? Math.round(rawYr) : 1550;
  if (id) return nativeOwnGroundFor(id, simYear)?.port ?? id;
  const lat = Number(latitude), lon = Number(longitude);
  const standing = simYear !== 1550 ? findHistoricalColonialPort(lat, lon, null, simYear, 0.32) : null;
  return runtimeBoardPortKey({ id: standing?.id, latitude: lat, longitude: lon });
}

export function hasHistorical1550ColonialPort(latitude, longitude, regionId = null, maxDistDeg = 0.32, year = 1550) {
  const simYear = Number.isFinite(Number(year)) ? Math.round(Number(year)) : 1550;
  if (typeof regionId === 'string' && Object.hasOwn(SPANISH_MAIN_1550_REGIONS, regionId) && simYear >= 1550) {
    return true;
  }
  return Boolean(findHistoricalColonialPort(latitude, longitude, regionId, simYear, maxDistDeg));
}

// Compute year-by-year and era-by-era colony growth profile (1550–1689, plus Ancient Antiquity < 1492).
export function computeColonyGrowthProfile(specOrPort = {}, year = 1550) {
  const rawYear = Number(year ?? specOrPort?.year ?? specOrPort?.era ?? 1550);
  const simYear = Number.isFinite(rawYear) && rawYear >= -3500 && rawYear <= 1850
    ? (rawYear < 1492 ? Math.round(rawYear) : Math.max(1492, Math.min(1689, Math.round(rawYear))))
    : 1550;
  const era = resolveColonialEra(simYear);

  const lat = Number(specOrPort?.latitude);
  const lon = Number(specOrPort?.longitude);
  const regionId = typeof specOrPort === 'string' ? specOrPort : (specOrPort?.id ?? null);
  const matchedAnyYear =
    (typeof regionId === 'string' && HISTORICAL_COLONIAL_PORTS.find((p) => p.id === regionId)) ||
    (Number.isFinite(lat) && Number.isFinite(lon)
      ? findHistoricalColonialPort(lat, lon, regionId, 1689, 0.32)
      : null);

  const explicitNoPort =
    specOrPort?.hasColonialPort === false ||
    specOrPort?.settlementKind === 'wilderness-anchorage' ||
    specOrPort?.portType === 'wilderness-anchorage' ||
    specOrPort?.portType === 'none';

  const foundedYear = Number.isFinite(specOrPort?.foundedYear)
    ? Number(specOrPort.foundedYear)
    : matchedAnyYear?.foundedYear ?? (specOrPort?.hasColonialPort === true ? 1535 : null);

  const colonized = !explicitNoPort && foundedYear !== null && simYear >= foundedYear;
  if (!colonized) {
    return Object.freeze({
      year: simYear,
      eraId: era.id,
      eraLabel: era.label,
      eraShortLabel: era.shortLabel,
      colonized: false,
      portId: matchedAnyYear?.id ?? regionId ?? null,
      portName: matchedAnyYear?.name ?? specOrPort?.name ?? null,
      foundedYear,
      colonyAge: 0,
      crown: matchedAnyYear?.crown ?? null,
      stage: 'wilderness',
      growthFactor: 0,
      fortificationTier: 0,
      pierCount: 0,
      targetBuildingCount: 0,
      expansionTier: 0,
      garrisonScale: 0,
      historicalNote: foundedYear
        ? `Uncolonized wilderness in ${simYear} (founded in ${foundedYear})`
        : `Uncolonized wilderness anchorage (${simYear})`,
    });
  }

  const colonyAge = Math.max(0, simYear - foundedYear);
  const baseTier = matchedAnyYear?.baseTier ?? 2;
  const fortYear = matchedAnyYear?.fortProgramYear ?? (foundedYear + 35);
  const declinedYear = matchedAnyYear?.declinedYear ?? null;
  const sackedYear = matchedAnyYear?.sackedYear ?? null;
  const rebuiltYear = matchedAnyYear?.rebuiltYear ?? null;

  // Continuous year-by-year logistic + linear urban growth from founding through 1689
  let ageFactor = Math.min(1.0, 0.28 + 0.72 * (1 - Math.exp(-colonyAge / 28))) + Math.min(0.65, Math.max(0, simYear - 1550) * 0.0048);
  let historicalNote = `Founded ${foundedYear} (${colonyAge} yrs old in ${simYear})`;

  // Bautista Antonelli / Vauban fortification surge once `simYear >= fortYear`
  if (simYear >= fortYear) {
    const fortMaturity = Math.min(0.25, (simYear - fortYear) * 0.008);
    ageFactor += 0.12 + fortMaturity;
  }

  // Historical decline of Nombre de Dios after Francis Drake's 1596 burning and the 1597 transfer to Portobelo
  if (declinedYear && simYear >= declinedYear) {
    ageFactor = Math.max(0.32, ageFactor * 0.45);
    historicalNote = `Superseded after ${declinedYear} (${matchedAnyYear?.supersededBy || 'Portobelo'}); decayed timber outpost`;
  }

  // Henry Morgan's 1671 sack of Panamá Viejo and 1673 Casco Viejo fortified rebuild
  if (sackedYear && simYear >= sackedYear && (!rebuiltYear || simYear < rebuiltYear)) {
    ageFactor = Math.max(0.42, ageFactor * 0.58);
    historicalNote = `Sacked by Henry Morgan (${sackedYear}); rebuilding fortified Casco Viejo`;
  } else if (rebuiltYear && simYear >= rebuiltYear) {
    ageFactor += 0.18;
    historicalNote = `Rebuilt as walled Casco Viejo citadel (${rebuiltYear})`;
  }

  // Port Royal buccaneer boom (1655–1689: fastest-growing English port in the New World)
  if (matchedAnyYear?.id === 'port-royal' && simYear >= 1655) {
    ageFactor = Math.min(1.85, 0.55 + Math.min(1.25, (simYear - 1655) * 0.038));
    historicalNote = simYear >= 1665
      ? `Buccaneer metropolis & 5-fortress harbour on Cagway Spit (${simYear})`
      : `English Cagway Point fort & buccaneer anchorage (${simYear})`;
  }

  const growthFactor = Number(Math.max(0.25, Math.min(1.85, ageFactor)).toFixed(3));

  // Determine settlement stage & fortification tier
  let stage = 'fortified-port';
  let fortificationTier = 2;
  let expansionTier = 0;

  if (declinedYear && simYear >= declinedYear) {
    stage = 'outpost';
    fortificationTier = 1;
    expansionTier = 0;
  } else if (colonyAge < 14 && baseTier < 4 && !(matchedAnyYear?.id === 'port-royal' && simYear >= 1668)) {
    stage = 'outpost';
    fortificationTier = 1;
    expansionTier = 0;
  } else if (colonyAge < 32 && simYear < fortYear && (baseTier < 3 || foundedYear > 1550) && !(matchedAnyYear?.id === 'port-royal' && simYear >= 1668)) {
    stage = 'settlement';
    fortificationTier = 2;
    expansionTier = 0;
  } else if (simYear >= 1645 && (colonyAge >= 45 || (baseTier >= 3 && simYear >= fortYear) || growthFactor >= 1.22)) {
    stage = 'citadel-metropolis';
    fortificationTier = 4;
    // Progressive 17th-century expansion tiers (1..8 extra urban & harbour battery structures from 1565 to 1685)
    expansionTier = Math.max(1, Math.min(8, Math.floor((simYear - 1555) / 16) + (baseTier >= 3 ? 1 : 0)));
  } else {
    stage = 'fortified-port';
    fortificationTier = simYear >= fortYear ? 3 : 2;
    expansionTier = simYear > 1560 ? Math.max(1, Math.min(4, Math.floor((simYear - 1555) / 18) + (baseTier >= 3 ? 1 : 0))) : 0;
  }

  const pierCount =
    matchedAnyYear?.id === 'lisbon'
      ? 3 + (simYear >= 1620 ? 1 : 0)
      : matchedAnyYear?.id === 'venice'
        ? 3
        : stage === 'outpost'
          ? 1
          : stage === 'citadel-metropolis' && simYear >= 1610
            ? 2
            : 1;

  const targetBuildingCount =
    stage === 'outpost'
      ? 8 + Math.min(3, Math.floor(colonyAge / 4))
      : stage === 'settlement'
        ? 13 + Math.min(4, Math.floor((colonyAge - 14) / 5))
        : 19 + expansionTier;

  const garrisonScale = Number((0.45 + fortificationTier * 0.25 + expansionTier * 0.08).toFixed(2));

  return Object.freeze({
    year: simYear,
    eraId: era.id,
    eraLabel: era.label,
    eraShortLabel: era.shortLabel,
    colonized: true,
    portId: matchedAnyYear?.id ?? regionId ?? null,
    portName: matchedAnyYear?.name ?? specOrPort?.name ?? null,
    foundedYear,
    colonyAge,
    // A colony with no port of record is its spec's own crown's; one that names none takes the placeholder, which is not history.
    crown: matchedAnyYear?.crown ?? (typeof specOrPort?.crown === 'string' && specOrPort.crown ? specOrPort.crown : BOARD_PLACEHOLDERS.crown),
    stage,
    growthFactor,
    fortificationTier,
    pierCount,
    targetBuildingCount,
    expansionTier,
    garrisonScale,
    historicalNote,
  });
}

// Uninhabited mid-ocean & pelagic islands in 1492–1689 (no pre-contact indigenous population)
export const UNINHABITED_PELAGIC_ISLANDS = Object.freeze([
  Object.freeze({ id: 'bermuda', name: 'Bermuda', latMin: 31.8, latMax: 32.8, lonMin: -65.4, lonMax: -64.2 }),
  Object.freeze({ id: 'cayman-islands', name: 'Cayman Islands', latMin: 19.0, latMax: 20.0, lonMin: -81.8, lonMax: -79.5 }),
  Object.freeze({ id: 'fernando-de-noronha', name: 'Fernando de Noronha', latMin: -4.4, latMax: -3.3, lonMin: -33.0, lonMax: -31.8 }),
  Object.freeze({ id: 'falkland-islands', name: 'Falkland Islands', latMin: -53.2, latMax: -50.8, lonMin: -61.8, lonMax: -57.2 }),
  Object.freeze({ id: 'galapagos', name: 'Galápagos Islands', latMin: -1.8, latMax: 0.8, lonMin: -92.2, lonMax: -88.8 }),
  Object.freeze({ id: 'azores-madeira-cape-verde', name: 'Macaronesia Pelagic Islands', latMin: 14.0, latMax: 40.2, lonMin: -31.8, lonMax: -15.5 }),
]);

// Historical Indigenous Coastal Culture Regions of the Americas (1492–1689)
// Grounded in demographic & ethnohistorical scholarship (Denevan 1992; Snow & Lanphear 1988; Salisbury 1982; Rouse 1992; Cook 1998).
export const INDIGENOUS_CULTURE_REGIONS = Object.freeze([
  Object.freeze({
    id: 'abenaki-algonquian',
    name: 'Abenaki / Wabanaki & New England Algonquian',
    peoples: 'Western & Eastern Abenaki, Massachusett, Wampanoag, Narragansett, Pennacook, Pawtucket & Mi’kmaq',
    settlementStyle: 'Birchbark Wigwam & Elm-Bark Longhouse Village',
    architectureLabel: 'Domed paper-birch wigwams (wetuomash), arched bark longhouses, palisaded Three Sisters maize-bean-squash fields & birchbark canoe beachings',
    latMin: 40.2,
    latMax: 50.2,
    lonMin: -74.6,
    lonMax: -52.0,
    preContactPopEstimate: 128000,
  }),
  Object.freeze({
    id: 'mid-atlantic-algonquian',
    name: 'Powhatan / Lenape & Carolina Sound Algonquian',
    peoples: 'Powhatan (Tsenacommacah), Lenape, Nanticoke, Piscataway, Pamlico & Secotan',
    settlementStyle: 'Arched Bark/Mat Longhouse & Palisaded Town',
    architectureLabel: 'Barrel-vaulted bark and woven-rush mat longhouses (yehakins), circular split-log palisade rings, maize gardens & tidal fish weirs',
    latMin: 31.5,
    latMax: 40.2,
    lonMin: -81.5,
    lonMax: -72.0,
    preContactPopEstimate: 96000,
  }),
  Object.freeze({
    id: 'florida-gulf-chiefdoms',
    name: 'Calusa, Timucua, Guale & Apalachee Coastal Chiefdoms',
    peoples: 'Calusa, Timucua, Guale, Ais, Tocobaga & Apalachee',
    settlementStyle: 'Shell-Mound Council Rotunda & Palm-Thatch Chiefdom Town',
    architectureLabel: 'Elevated shell-mound cacique halls, conical palm-thatch houses, ceremonial plazas, estuary stilt platforms & dugout canoe canals',
    latMin: 24.4,
    latMax: 31.5,
    lonMin: -97.5,
    lonMax: -79.5,
    preContactPopEstimate: 185000,
  }),
  Object.freeze({
    id: 'taino-greater-antilles',
    name: 'Taíno & Lucayan Cacicazgos (Greater Antilles & Bahamas)',
    peoples: 'Classic, Western & Eastern Taíno and Lucayan Arawak',
    settlementStyle: 'Yucayeque Town · Cacique Caney, Circular Bohíos & Batey Ballcourt',
    architectureLabel: 'Royal palm-thatch cacique caney on the central batey ceremonial plaza, circular cane-and-guano bohíos & carved mahogany cayucos',
    latMin: 17.4,
    latMax: 27.2,
    lonMin: -85.2,
    lonMax: -64.5,
    preContactPopEstimate: 600000,
  }),
  Object.freeze({
    id: 'kalinago-lesser-antilles',
    name: 'Kalinago (Island Carib) Lesser Antilles Strongholds',
    peoples: 'Kalinago / Callinago & Galibi Maritime Chiefdoms',
    settlementStyle: 'Kalinago Taboui / Carbet Assembly Hall & Bohío Village',
    architectureLabel: 'Large elliptical palm-thatch warrior assembly hall (taboui / carbet), family Mouina huts, manioc gardens & ocean-going kanawa war canoes',
    latMin: 11.2,
    latMax: 18.6,
    lonMin: -64.5,
    lonMax: -59.0,
    preContactPopEstimate: 68000,
  }),
  Object.freeze({
    id: 'maya-mesoamerica-coast',
    name: 'Postclassic Coastal Maya & Putún Chontal Maritime Provinces',
    peoples: 'Yucatec Maya, Putún Chontal, Ecab, Cozumel & Chetumal',
    settlementStyle: 'Stepped Limestone Coastal Shrine & Apsidal Thatched Nah Town',
    architectureLabel: 'Whitewashed stepped limestone coastal trading shrine/beacon platform, apsidal thatched Maya nah houses, plazas & sea-trading cayucos',
    latMin: 14.5,
    latMax: 22.5,
    lonMin: -97.5,
    lonMax: -83.0,
    preContactPopEstimate: 245000,
  }),
  Object.freeze({
    id: 'tierra-firme-carib-arawak',
    name: 'Tierra Firme, Darién, Maracaibo & Orinoco Estuary Peoples',
    peoples: 'Kuna (Guna / Cueva), Wayuu (Guajiro), Añú, Warao, Cumanagoto & Kali’na',
    settlementStyle: 'Lagoon Stilt Palafito & Palm-Thatch Estuary Village',
    architectureLabel: 'Over-water mangrove-piling stilt dwellings (palafitos) linked by timber catwalks, palm-thatch caneyes & dugout piraguas',
    latMin: 7.0,
    latMax: 14.5,
    lonMin: -85.0,
    lonMax: -59.5,
    preContactPopEstimate: 225000,
  }),
  Object.freeze({
    id: 'tupinamba-brazil-guiana',
    name: 'Tupinambá, Potiguara & Lokono Guiana-Brazil Coast',
    peoples: 'Tupinambá, Tupiniquim, Potiguara, Caeté, Carijó & Lokono Arawak',
    settlementStyle: 'Palisaded Aldeia & Monumental Thatched Oca Longhouses',
    architectureLabel: 'Monumental arched palm-thatch communal oca longhouses arranged around a central terreiro plaza within a split-log stockade',
    latMin: -34.5,
    latMax: 7.0,
    lonMin: -60.0,
    lonMax: -34.0,
    preContactPopEstimate: 340000,
  }),
  Object.freeze({
    id: 'pacific-indigenous-coast',
    name: 'Pacific Littoral & Northwest / Andean Coastal Peoples',
    peoples: 'Chumash, Coast Salish, Nuu-chah-nulth, Huancavilca, Chincha & Mapuche',
    settlementStyle: 'Coastal Plank / Thatch Longhouse & Canoe Landing Village',
    architectureLabel: 'Coastal timber and reed-thatch communal dwellings, foreshore dugout canoe landings & tidal fish weirs',
    latMin: -46.0,
    latMax: 58.0,
    lonMin: -135.0,
    lonMax: -70.0,
    preContactPopEstimate: 210000,
  }),
  Object.freeze({
    id: 'polynesian-hawaii',
    name: 'Kānaka Maoli · Hawaiian Islands Ahupuaʻa',
    peoples: 'Native Hawaiians (Kānaka Maoli) of Kauaʻi, Oʻahu, Maui & Hawaiʻi Island',
    settlementStyle: 'Ahupuaʻa Coastal Village · Hale Thatch Dwellings, Heiau Stone Terrace & Waʻa Canoe Landing',
    architectureLabel: 'Pili-grass thatched hale houses, stacked basalt heiau temple terraces, irrigated taro loʻi valleys & koa waʻa canoe landings',
    latMin: 18.8,
    latMax: 22.4,
    lonMin: -160.5,
    lonMax: -154.6,
    preContactPopEstimate: 300000,
  }),
]);

export function resolveIndigenousCultureRegion(latitude, longitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  // Exclude Old World (Europe, Africa, Asia, Oceania) and uninhabited pelagic islands
  if (longitude > -31.5 || longitude < -168.0 || latitude < -55.0 || latitude > 66.0) {
    return null;
  }
  for (const isl of UNINHABITED_PELAGIC_ISLANDS) {
    if (
      latitude >= isl.latMin &&
      latitude <= isl.latMax &&
      longitude >= isl.lonMin &&
      longitude <= isl.lonMax
    ) {
      return null;
    }
  }
  // Check specific regional cultures in priority order (Lesser Antilles before Greater Antilles/Tierra Firme overlap)
  const priorityOrder = [
    'polynesian-hawaii',
    'abenaki-algonquian',
    'mid-atlantic-algonquian',
    'florida-gulf-chiefdoms',
    'kalinago-lesser-antilles',
    'taino-greater-antilles',
    'maya-mesoamerica-coast',
    'tierra-firme-carib-arawak',
    'tupinamba-brazil-guiana',
    'pacific-indigenous-coast',
  ];
  for (const id of priorityOrder) {
    const c = INDIGENOUS_CULTURE_REGIONS.find((r) => r.id === id);
    if (
      c &&
      latitude >= c.latMin &&
      latitude <= c.latMax &&
      longitude >= c.lonMin &&
      longitude <= c.lonMax
    ) {
      return c;
    }
  }
  return null;
}

// Compute historical Native American demographic & settlement profile for any coastal region and year (1492–1689).
export function computeIndigenousSettlementProfile(specOrRegion = {}, year = 1550) {
  const rawYear = Number(year ?? specOrRegion?.year ?? specOrRegion?.era ?? 1550);
  const simYear = Number.isFinite(rawYear) && rawYear >= -3500 && rawYear <= 1850
    ? (rawYear < 1492 ? Math.round(rawYear) : Math.max(1492, Math.min(1689, Math.round(rawYear))))
    : 1550;
  const lat = Number(specOrRegion?.latitude);
  const lon = Number(specOrRegion?.longitude);

  if (specOrRegion?.hasIndigenousSettlement === false) {
    return Object.freeze({
      year: simYear,
      hasIndigenousSettlement: false,
      cultureId: null,
      cultureName: null,
      peoples: null,
      settlementStyle: null,
      architectureLabel: null,
      stage: 'uninhabited',
      retention: 0,
      estimatedRegionalPop: 0,
      villageScale: 0,
      targetStructureCount: 0,
      villagerCount: 0,
      historicalNote: 'Uninhabited coast',
    });
  }

  const culture = resolveIndigenousCultureRegion(lat, lon);
  if (!culture) {
    return Object.freeze({
      year: simYear,
      hasIndigenousSettlement: false,
      cultureId: null,
      cultureName: null,
      peoples: null,
      settlementStyle: null,
      architectureLabel: null,
      stage: 'uninhabited',
      retention: 0,
      estimatedRegionalPop: 0,
      villageScale: 0,
      targetStructureCount: 0,
      villagerCount: 0,
      historicalNote: 'No pre-contact indigenous population on this pelagic island or Old World coast',
    });
  }

  const colonyGrowth = specOrRegion?.colonyGrowth ?? computeColonyGrowthProfile(specOrRegion, simYear);
  const sov = resolveRegionSovereigntyRecord(culture.id, specOrRegion);
  const resistsColonization = Boolean(sov?.resistsColonization || sov?.isSovereignPolity);
  const isColonized = resistsColonization
    ? false
    : Boolean(specOrRegion?.hasColonialPort || colonyGrowth?.colonized);
  const coastalArchetype = specOrRegion?.coastalArchetype ?? 'sheltered-bay';
  // Sheltered bays, estuaries, river mouths, and harbor channels have ideal fresh water & fish-weir geography
  const geoSuitability =
    coastalArchetype === 'estuary-bay' || coastalArchetype === 'river-mouth'
      ? 1.08
      : coastalArchetype === 'sheltered-bay' || coastalArchetype === 'harbor-channel'
        ? 1.0
        : 0.88;

  let retention = 1.0;
  let stage = 'thriving-village';
  let historicalNote = '';

  if (culture.id === 'abenaki-algonquian') {
    // New England & Maritimes (Abenaki / Wabanaki, Massachusett, Wampanoag):
    // Thriving coastal villages from 1492 through 1615 (early seasonal Basque/French/English fishing & fur trade),
    // devastated by the 1616–1619 Great New England coastal epidemic just before Plymouth (1620),
    // followed by post-1620 English colonial planting & co-option, the 1633–1634 smallpox epidemic, and King Philip's War (1675–1676).
    if (simYear <= 1615) {
      retention = Number((1.0 - Math.max(0, simYear - 1530) * 0.0009).toFixed(3));
      stage = 'thriving-village';
      historicalNote = `Pre-epidemic ${culture.name} coastal homeland (${simYear}): thriving birchbark wigwam & longhouse villages prior to the 1616–1619 epidemic and post-1620 English colonization`;
    } else if (simYear <= 1619) {
      const t = (simYear - 1615) / 4;
      retention = Number((0.92 - t * 0.66).toFixed(3));
      stage = 'epidemic-impacted';
      historicalNote = `Great New England Coastal Epidemic (${simYear}): virgin-soil epidemic sweeps Massachusett, Wampanoag, and southern Abenaki bays just prior to 1620`;
    } else if (simYear <= 1632) {
      retention = isColonized ? 0.14 : 0.34;
      stage = isColonized ? 'colonial-coopted' : 'post-1620-homeland';
      historicalNote = isColonized
        ? `Post-1620 English planting & trade co-option (${simYear}): coastal Algonquian bands trade furs and maize alongside the new English palisade`
        : `Post-1620 Wabanaki / Algonquian coast (${simYear}): surviving coastal wigwam villages navigate English planting and fur-trade networks`;
    } else if (simYear <= 1674) {
      // Northern New England / Maine / Acadia (lat >= 43.2°N) remained predominantly Abenaki/Wabanaki territory
      const isNorthernWabanaki = lat >= 43.2;
      retention = isColonized ? 0.08 : isNorthernWabanaki ? 0.42 : 0.22;
      stage = isColonized ? 'colonial-coopted' : isNorthernWabanaki ? 'resilient-homeland' : 'contracted-village';
      historicalNote = isNorthernWabanaki
        ? `Abenaki / Wabanaki Dawnland coast (${simYear}): autonomous river-mouth wigwam & palisaded longhouse village`
        : `Post-1633 smallpox & English expansion (${simYear}): contracted Algonquian coastal wetu settlement`;
    } else {
      const isNorthernWabanaki = lat >= 43.4;
      retention = isColonized ? 0.04 : isNorthernWabanaki ? 0.34 : 0.12;
      stage = isColonized ? 'displaced' : isNorthernWabanaki ? 'resilient-homeland' : 'remnant-refuge';
      historicalNote = `King Philip's War & First Abenaki War era (${simYear}): southern New England villages displaced while northern Abenaki palisaded towns hold the Maine & Acadia coast`;
    }
  } else if (culture.id === 'mid-atlantic-algonquian') {
    // Chesapeake / Powhatan, Lenape & Carolina Sounds (Roanoke 1585, Jamestown 1607, New Amsterdam 1624)
    if (simYear <= 1606) {
      retention = Number((1.0 - Math.max(0, simYear - 1560) * 0.0018).toFixed(3));
      stage = 'thriving-village';
      historicalNote = `Pre-Jamestown ${culture.name} coast (${simYear}): palisaded longhouse town, Three Sisters fields, and tidal fish weirs`;
    } else if (simYear <= 1646) {
      const t = (simYear - 1606) / 40;
      retention = isColonized ? 0.12 : Number((0.88 - t * 0.48).toFixed(3));
      stage = isColonized ? 'colonial-coopted' : 'contracted-village';
      historicalNote = `Anglo-Powhatan & Dutch Kieft's War era (${simYear}): coastal Algonquian longhouse towns face epidemic loss and colonial tobacco/fur expansion`;
    } else {
      retention = isColonized ? 0.05 : 0.26;
      stage = isColonized ? 'displaced' : 'remnant-refuge';
      historicalNote = `Mid-17th-century Chesapeake & Delaware coast (${simYear}): surviving Algonquian estuary villages on uncolonized bays`;
    }
  } else if (culture.id === 'taino-greater-antilles') {
    // Greater Antilles & Bahamas (Taíno & Lucayan):
    // Dense cacicazgos in 1492 (~600,000), rapid catastrophic collapse after Columbus (encomienda + 1518–1519 smallpox epidemic).
    if (simYear <= 1502) {
      retention = Number((1.0 - (simYear - 1492) * 0.028).toFixed(3));
      stage = 'thriving-village';
      historicalNote = `Early Columbian Contact Taíno Cacicazgo (${simYear}): populous yucayeque with royal caney, batey ballcourt, and circular guano-thatch bohíos`;
    } else if (simYear <= 1518) {
      const t = (simYear - 1502) / 16;
      retention = Number((0.72 - t * 0.48).toFixed(3));
      stage = 'epidemic-impacted';
      historicalNote = `Encomienda & early demographic collapse (${simYear}): Taíno yucayeques suffer severe depopulation across the Greater Antilles`;
    } else if (simYear <= 1535) {
      const t = (simYear - 1518) / 17;
      retention = Number((0.24 - t * 0.18).toFixed(3));
      stage = 'remnant-refuge';
      historicalNote = `Post-1518 Royal Smallpox Epidemic (${simYear}): surviving Taíno cacicazgos reduced to isolated coastal and mountain refuges (Enriquillo's Bahoruco resistance)`;
    } else {
      retention = 0.03;
      stage = 'collapsed';
      historicalNote = `Post-collapse Greater Antilles (${simYear}): pre-contact Taíno yucayeques decimated by 1500–1530 epidemics and encomienda; uncolonized coves lie deserted`;
    }
  } else if (culture.id === 'kalinago-lesser-antilles') {
    // Lesser Antilles (Kalinago / Island Caribs):
    // Resisted Spanish colonization for over a century; high population through 1624, gradual island-by-island pressure 1625–1689.
    if (simYear <= 1624) {
      retention = Number((0.94 - Math.max(0, simYear - 1500) * 0.0012).toFixed(3));
      stage = 'thriving-village';
      historicalNote = `Autonomous Kalinago (Island Carib) stronghold (${simYear}): elliptical taboui/carbet warrior hall, mouina bohíos, and ocean-going kanawa canoes`;
    } else if (simYear <= 1660) {
      const t = (simYear - 1624) / 36;
      retention = isColonized ? 0.08 : Number((0.78 - t * 0.30).toFixed(3));
      stage = isColonized ? 'displaced' : 'resilient-homeland';
      historicalNote = `Anglo-French Lesser Antilles planting era (${simYear}): Kalinago defend Dominica, St. Vincent, St. Lucia, and Grenada with carbet villages`;
    } else {
      retention = isColonized ? 0.04 : 0.42;
      stage = isColonized ? 'displaced' : 'resilient-homeland';
      historicalNote = `1660 Treaty of Basse-Terre era (${simYear}): Kalinago retain autonomous island strongholds in Dominica and St. Vincent`;
    }
  } else if (culture.id === 'florida-gulf-chiefdoms') {
    // La Florida & Gulf Coast (Calusa, Timucua, Guale, Apalachee)
    if (simYear <= 1538) {
      retention = Number((0.96 - Math.max(0, simYear - 1513) * 0.003).toFixed(3));
      stage = 'thriving-village';
      historicalNote = `Pre-Soto Florida / Gulf Chiefdom (${simYear}): Calusa & Timucua shell-mound towns, palm-thatch council houses, and estuary fish weirs`;
    } else if (simYear <= 1615) {
      const t = (simYear - 1538) / 77;
      retention = isColonized ? 0.14 : Number((0.86 - t * 0.36).toFixed(3));
      stage = isColonized ? 'colonial-coopted' : 'resilient-homeland';
      historicalNote = `Autonomous Calusa & Guale / Timucua coast (${simYear}): shell-mound chiefdoms and estuary canoe landings`;
    } else {
      retention = isColonized ? 0.08 : 0.34;
      stage = isColonized ? 'colonial-coopted' : 'contracted-village';
      historicalNote = `17th-century Florida & Gulf coast (${simYear}): southwest Florida Calusa shell-mound towns remain independent while mission epidemics reduce northern provinces`;
    }
  } else if (culture.id === 'maya-mesoamerica-coast') {
    // Coastal Maya (Yucatán, Campeche, Cozumel, Belize, Honduras Bay)
    if (simYear <= 1519) {
      retention = 0.98;
      stage = 'thriving-village';
      historicalNote = `Postclassic Maritime Maya trading coast (${simYear}): stepped whitewashed limestone coastal shrine, apsidal thatched nah houses, and long-distance sea canoes`;
    } else if (simYear <= 1548) {
      const t = (simYear - 1519) / 29;
      retention = isColonized ? 0.12 : Number((0.90 - t * 0.44).toFixed(3));
      stage = isColonized ? 'colonial-coopted' : 'epidemic-impacted';
      historicalNote = `Conquest of Yucatán & Cocoliztli epidemic era (${simYear}): coastal Maya shrine and fishing towns along uncolonized bays`;
    } else {
      retention = isColonized ? 0.08 : 0.36;
      stage = isColonized ? 'colonial-coopted' : 'resilient-homeland';
      historicalNote = `Uncolonized Caribbean Maya coast (${simYear}): independent thatched nah village and limestone watch-shrine`;
    }
  } else if (culture.id === 'tierra-firme-carib-arawak') {
    // Darién (Kuna/Guna), Maracaibo / Guajira (Wayuu/Añú), Cumaná & Orinoco Delta (Warao / Kali'na)
    if (simYear <= 1525) {
      retention = Number((0.96 - Math.max(0, simYear - 1499) * 0.006).toFixed(3));
      stage = 'thriving-village';
      historicalNote = `Tierra Firme & Maracaibo Indigenous Coast (${simYear}): lagoon stilt palafitos, palm-thatch caneyes, and dugout piraguas`;
    } else {
      retention = isColonized ? 0.08 : Number(Math.max(0.38, 0.76 - (simYear - 1525) * 0.0022).toFixed(3));
      stage = isColonized ? 'colonial-coopted' : 'resilient-homeland';
      historicalNote = `Independent Kuna (Darién), Wayuu (Guajira) & Warao (Orinoco) coast (${simYear}): autonomous stilt palafitos and thatched bohíos`;
    }
  } else if (culture.id === 'tupinamba-brazil-guiana') {
    // Brazil & Guiana Coast (Tupinambá, Potiguara, Lokono)
    if (simYear <= 1555) {
      retention = Number((0.96 - Math.max(0, simYear - 1500) * 0.002).toFixed(3));
      stage = 'thriving-village';
      historicalNote = `Tupinambá & Lokono Atlantic Coast (${simYear}): palisaded aldeia with monumental arched palm-thatch oca longhouses around the central terreiro`;
    } else {
      retention = isColonized ? 0.08 : Number(Math.max(0.32, 0.78 - (simYear - 1555) * 0.0034).toFixed(3));
      stage = isColonized ? 'colonial-coopted' : 'resilient-homeland';
      historicalNote = `Post-1562 Bahia epidemic Guiana & Brazil coast (${simYear}): uncolonized Tupinambá / Lokono aldeia with thatched oca longhouses`;
    }
  } else if (culture.id === 'polynesian-hawaii') {
    const contactYear = Number.isFinite(rawYear) && rawYear > 1689 ? Math.round(rawYear) : simYear;
    retention = contactYear <= 1785 ? 1.0 : Math.max(0.45, Number((1.0 - (contactYear - 1785) * 0.008).toFixed(3)));
    stage = contactYear <= 1785 ? 'thriving-village' : 'resilient-homeland';
    historicalNote = contactYear === 1778
      ? `First Western Contact · Waimea Bay, Kauaʻi (Jan 1778): sovereign Hawaiian ahupuaʻa village of thatched hale, stone heiau terrace, and waʻa canoes greeting HMS Resolution`
      : `${culture.name} (${contactYear}): sovereign Hawaiian ahupuaʻa coastal village, taro valleys, and ocean-going waʻa canoe landing`;
  } else {
    // Pacific Littoral
    retention = isColonized ? 0.08 : simYear <= 1532 ? 0.96 : Math.max(0.34, Number((0.82 - (simYear - 1532) * 0.003).toFixed(3)));
    stage = isColonized ? 'colonial-coopted' : simYear <= 1532 ? 'thriving-village' : 'resilient-homeland';
    historicalNote = `${culture.name} (${simYear}): coastal longhouse and dugout canoe village`;
  }

  // Apply Rogue Liberator / Indigenous Sovereignty strengthening if the player has traded with,
  // shared epidemic quarantine protocols with, armed, or defended this coastal nation:
  if (sov && sov.strengthScore > 0) {
    if (sov.medicalQuarantine) {
      retention = Math.max(retention, 0.84);
    }
    retention = Number(Math.min(1.0, Math.max(retention, retention + sov.strengthScore * 0.72)).toFixed(3));
    if (sov.isSovereignPolity) {
      retention = Math.max(retention, 0.92);
      stage = 'sovereign-polity';
      historicalNote = `${sov.polityName} (${simYear}): Sovereign Indigenous Polity allied with Rogue Liberator fleet — fortified with captured artillery, trade wharves, and epidemic quarantine (repelled ${sov.repelledExpeditions} colonial expedition${sov.repelledExpeditions === 1 ? '' : 's'})`;
    } else if (sov.resistsColonization) {
      retention = Math.max(retention, 0.78);
      stage = 'fortified-federation';
      historicalNote = `${sov.polityName} (${simYear}): Fortified Indigenous Federation — strengthened by trade and arms, successfully resisting European colonial encroachment`;
    } else if (sov.polityTier === 'trading-partner') {
      retention = Math.max(retention, 0.56);
      if (stage === 'collapsed' || stage === 'displaced' || stage === 'remnant-refuge' || stage === 'contracted-village') {
        stage = 'trading-ally';
      }
      historicalNote = `${sov.polityName} (${simYear}): Strengthened by fair trade (${sov.tradeCount} exchange${sov.tradeCount === 1 ? '' : 's'}) and mutual defense`;
    }
  }

  // European colonial ports replace the primary harbor waterfront with colonial architecture;
  // uncolonized American coasts (or Sovereign Indigenous Polities that repelled colonization) with retention >= 0.15 host an active Native American settlement!
  const effectiveScale = Number((retention * geoSuitability).toFixed(3));
  const hasIndigenousSettlement =
    specOrRegion?.hasIndigenousSettlement === true ||
    resistsColonization ||
    (!isColonized && retention >= 0.15 && effectiveScale >= 0.16);

  const estimatedRegionalPop = Math.max(0, Math.round(culture.preContactPopEstimate * retention));
  const targetStructureCount = !hasIndigenousSettlement
    ? 0
    : sov?.isSovereignPolity
      ? 12
      : sov?.resistsColonization || sov?.fortified
        ? Math.max(9, Math.min(11, Math.round(5 + effectiveScale * 6)))
        : Math.max(4, Math.min(10, Math.round(4 + effectiveScale * 6)));
  const villagerCount = !hasIndigenousSettlement
    ? 0
    : Math.max(6, Math.min(28, Math.round(targetStructureCount * 2.2)));

  return Object.freeze({
    year: simYear,
    hasIndigenousSettlement,
    cultureId: culture.id,
    cultureName: culture.name,
    peoples: culture.peoples,
    settlementStyle: culture.settlementStyle,
    architectureLabel: culture.architectureLabel,
    polityId: sov?.polityId ?? culture.id,
    polityName: sov?.polityName ?? culture.name,
    shortName: sov?.shortName ?? culture.name,
    capitalName: sov?.capitalName ?? null,
    flagColors: sov?.flagColors ?? 'indigenous-confederacy',
    polityTier: sov?.polityTier ?? 'traditional',
    polityTierLabel: sov?.polityTierLabel ?? 'Autonomous Traditional Homeland',
    isSovereignPolity: Boolean(sov?.isSovereignPolity),
    resistsColonization,
    strengthScore: sov?.strengthScore ?? 0,
    fortified: Boolean(sov?.fortified),
    medicalQuarantine: Boolean(sov?.medicalQuarantine),
    tradeCount: sov?.tradeCount ?? 0,
    armsCount: sov?.armsCount ?? 0,
    suppliedCannon: sov?.suppliedCannon ?? 0,
    suppliedShips: sov?.suppliedShips ?? 0,
    repelledExpeditions: sov?.repelledExpeditions ?? 0,
    stage,
    retention,
    estimatedRegionalPop,
    estimatedVillagePopulation: hasIndigenousSettlement ? villagerCount * 12 : 0,
    villageScale: hasIndigenousSettlement ? Math.max(0.35, Math.min(1.25, effectiveScale)) : 0,
    targetStructureCount,
    buildingCount: targetStructureCount,
    villagerCount,
    historicalNote,
  });
}

// Nothing grows on a way, and a tree stands a little off it.
export const PLANT_STREET_GAP_M = 3;

function coastalInferBearingFromRings(lat, lon, rings) {
  if (!Array.isArray(rings) || rings.length === 0) return null;
  const cosLat = Math.max(0.1, Math.cos(lat * COASTAL_DEG_TO_RAD));
  let bestDistSq = Infinity;
  let bestBearing = null;
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 2) continue;
    for (let i = 0; i < ring.length - 1; i++) {
      const [lon0, lat0] = ring[i];
      const [lon1, lat1] = ring[i + 1];
      const ax = (lon0 - lon) * cosLat;
      const ay = lat0 - lat;
      const bx = (lon1 - lon) * cosLat;
      const by = lat1 - lat;
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      if (lenSq < 1e-12) continue;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
      const px = ax + dx * t;
      const py = ay + dy * t;
      const dSq = px * px + py * py;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        // Normal pointing from sea toward land segment or perpendicular to tangent
        const nx = px === 0 && py === 0 ? -dy : px;
        const ny = px === 0 && py === 0 ? dx : py;
        bestBearing = ((Math.atan2(nx, ny) * COASTAL_RAD_TO_DEG) % 360 + 360) % 360;
      }
    }
  }
  return bestBearing;
}

const CLIMATE_MONTH_KEYS = Object.freeze([
  'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
  'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC',
]);
const CLIMATE_PROFILE_CACHE = new Map();

function normalizeSpeciesWeights(weights) {
  let sum = 0;
  for (const v of Object.values(weights)) {
    if (Number.isFinite(v) && v > 0) sum += v;
  }
  if (sum <= 1e-9) return weights;
  const out = {};
  for (const [k, v] of Object.entries(weights)) {
    out[k] = Math.round((Math.max(0, v) / sum) * 10000) / 10000;
  }
  return Object.freeze(out);
}

// Classify Köppen-Geiger climate zone and derive ecological plant species mix weights
// from 12 monthly mean temperatures (°C), 12 monthly precipitation rates (mm/day), and mean relative humidity (%).
export function classifyKoppenClimateFromNormals({
  monthlyTempC,
  monthlyPrecipMmDay,
  monthlyPrecipMm: rawMonthlyPrecipMm,
  meanHumidityPct,
  meanRelHumidityPct,
  latitude = 15,
  longitude = -75,
  source = 'bioclimatic-model',
  oasisRiverCorridor = false,
} = {}) {
  const effectiveHumidityPct = Number.isFinite(meanHumidityPct)
    ? meanHumidityPct
    : Number.isFinite(meanRelHumidityPct)
    ? meanRelHumidityPct
    : 76;
  const temps = Array.isArray(monthlyTempC) && monthlyTempC.length === 12
    ? monthlyTempC.map(Number)
    : Array(12).fill(26);
  const monthlyPrecipMm = Array.isArray(rawMonthlyPrecipMm) && rawMonthlyPrecipMm.length === 12
    ? rawMonthlyPrecipMm.map(v => Math.max(0, Number(v) || 0))
    : (Array.isArray(monthlyPrecipMmDay) && monthlyPrecipMmDay.length === 12
        ? monthlyPrecipMmDay.map(v => Math.max(0, Number(v) || 0) * 30.4375)
        : Array(12).fill(4.2 * 30.4375));

  const meanAnnualTempC = temps.reduce((a, b) => a + b, 0) / 12;
  const coldestMonthTempC = Math.min(...temps);
  const warmestMonthTempC = Math.max(...temps);
  const annualPrecipMm = monthlyPrecipMm.reduce((a, b) => a + b, 0);
  const driestMonthPrecipMm = Math.min(...monthlyPrecipMm);
  const wettestMonthPrecipMm = Math.max(...monthlyPrecipMm);
  const drySeasonMonths = monthlyPrecipMm.filter(p => p < 60).length;

  const isNorthern = latitude >= 0;
  const summerIndices = isNorthern ? [3, 4, 5, 6, 7, 8] : [9, 10, 11, 0, 1, 2];
  const winterIndices = isNorthern ? [9, 10, 11, 0, 1, 2] : [3, 4, 5, 6, 7, 8];
  const summerPrecipMm = summerIndices.reduce((acc, idx) => acc + monthlyPrecipMm[idx], 0);
  const winterPrecipMm = winterIndices.reduce((acc, idx) => acc + monthlyPrecipMm[idx], 0);
  const driestSummerMm = Math.min(...summerIndices.map(idx => monthlyPrecipMm[idx]));
  const wettestWinterMm = Math.max(...winterIndices.map(idx => monthlyPrecipMm[idx]));

  const precipSeasonOffset = summerPrecipMm >= 0.7 * Math.max(1, annualPrecipMm)
    ? 280
    : winterPrecipMm >= 0.7 * Math.max(1, annualPrecipMm)
      ? 0
      : 140;
  const aridityThresholdMm = Math.max(120, 20 * meanAnnualTempC + precipSeasonOffset);

  let koppenCode = 'Am';
  let koppenLabel = 'Tropical Monsoon Coast';
  let climateZone = 'tropical';

  if (annualPrecipMm < 0.5 * aridityThresholdMm) {
    koppenCode = meanAnnualTempC >= 18 ? 'BWh' : 'BWk';
    koppenLabel = meanAnnualTempC >= 18 ? 'Hot Arid Coastal Desert' : 'Cool Arid Steppe Coast';
    climateZone = 'arid';
  } else if (annualPrecipMm < aridityThresholdMm) {
    koppenCode = meanAnnualTempC >= 18 ? 'BSh' : 'BSk';
    koppenLabel = meanAnnualTempC >= 18 ? 'Tropical / Subtropical Semi-Arid Scrub' : 'Temperate Semi-Arid Coast';
    climateZone = 'arid';
  } else if (coldestMonthTempC >= 18.0) {
    climateZone = 'tropical';
    if (driestMonthPrecipMm >= 60.0) {
      koppenCode = 'Af';
      koppenLabel = 'Equatorial / Tropical Rainforest';
    } else if (driestMonthPrecipMm >= 100.0 - annualPrecipMm / 25.0) {
      koppenCode = 'Am';
      koppenLabel = 'Tropical Monsoon Forest';
    } else {
      koppenCode = 'Aw';
      koppenLabel = 'Tropical Wet-Dry Savanna & Gallery Forest';
    }
  } else if (
    (Math.abs(latitude) < 33.2 &&
      (coldestMonthTempC >= 9.5 ||
        (warmestMonthTempC >= 21.5 && coldestMonthTempC > 5.0))) ||
    (Math.abs(latitude) >= 27.5 &&
      Math.abs(latitude) < 43.0 &&
      coldestMonthTempC >= 7.5 &&
      driestSummerMm < 40.0 &&
      driestSummerMm < wettestWinterMm / 3.0)
  ) {
    if (
      Math.abs(latitude) >= 27.5 &&
      driestSummerMm < 40.0 &&
      driestSummerMm < wettestWinterMm / 3.0
    ) {
      koppenCode = warmestMonthTempC >= 22.0 ? 'Csa' : 'Csb';
      koppenLabel = 'Mediterranean Warm-Summer Coast';
      climateZone = 'mediterranean';
    } else {
      koppenCode = driestMonthPrecipMm < 30.0 ? 'Cwa' : 'Cfa';
      koppenLabel = 'Humid Subtropical Coast';
      climateZone = 'subtropical';
    }
  } else if (warmestMonthTempC < 10.0) {
    koppenCode = 'ET';
    koppenLabel = 'Subpolar / Tundra Headland Coast';
    climateZone = 'boreal';
  } else if (warmestMonthTempC < 15.0 || Math.abs(latitude) >= 58.0) {
    koppenCode = 'Dfc';
    koppenLabel = 'Subpolar / Boreal Fjord Coast';
    climateZone = 'boreal';
  } else {
    koppenCode = coldestMonthTempC < -2.0 ? 'Dfb' : 'Cfb';
    koppenLabel = coldestMonthTempC < -2.0 ? 'Humid Continental Hardwood Coast' : 'Oceanic Temperate Broadleaf Coast';
    climateZone = 'temperate';
  }

  // Use the tropical/subtropical plant mix (royal_palm, palm, ceiba, mangrove) strictly for tropical,
  // subtropical, and warm semi-arid coasts equatorward of 28.5° latitude. Hyper-arid coastal deserts
  // (BWh/BWk, e.g. Peru's Humboldt coast at Callao) stay sparse desert scrub rather than tropical jungle.
  const isHyperAridDesert = koppenCode === 'BWh' || koppenCode === 'BWk' || (climateZone === 'arid' && annualPrecipMm < 260);
  const isOasisRiver = Boolean(oasisRiverCorridor && Math.abs(latitude) <= 34.5 && meanAnnualTempC >= 17.5);
  const isTropicalOrSubtropical =
    isOasisRiver ||
    (Math.abs(latitude) < 28.5 &&
      !isHyperAridDesert &&
      (climateZone === 'tropical' ||
        climateZone === 'subtropical' ||
        (climateZone === 'arid' && meanAnnualTempC >= 18.0)));
  // Coasts whose winters freeze hard (a coldest month under -2 °C: Québec, Acadia, Newfoundland, the Baltic and the
  // north) grow the northern wood of balsam fir and tamarack among maple and birch; milder ones the temperate oak and
  // chestnut wood.
  const forestPackKind = isTropicalOrSubtropical ? 'subtropical' : coldestMonthTempC < -2.0 || climateZone === 'boreal' ? 'northern' : 'temperate';

  const moistureNorm = Math.max(0, Math.min(1.5, annualPrecipMm / 1800));
  const humidityNorm = Math.max(0, Math.min(1.2, (effectiveHumidityPct - 45) / 45));
  const warmthNorm = Math.max(0, Math.min(1.2, (coldestMonthTempC - 8) / 16));
  const drySeasonIntensity = Math.max(0, Math.min(1, drySeasonMonths / 8));

  let uplandForestWeights;
  let coastalStrandWeights;
  let lagoonMangroveWeights;
  let canopyDensityMultiplier = 1.0;
  let foliageTint = [0.82, 1.08, 0.72];

  if (forestPackKind === 'subtropical') {
    // Dynamically balance the 4 tropical/subtropical species (royal_palm, palm, ceiba, mangrove)
    // according to local rainfall, dry-season length, humidity, and winter minimum temperature:
    // - Af (Rainforest): tall emergent Ceiba pentandra + Cuban Royal Palm + Coconut Palm + estuarine Mangrove
    // - Am (Monsoon): abundant Cuban Royal Palm + Coconut Palm + Ceiba + Mangrove
    // - Aw (Wet-Dry Savanna): sunlit Royal Palm & Coconut Palm groves with gallery Ceiba and lagoon Mangroves
    // - Cfa/Cwa (Humid Subtropical): Sabal/Royal Palm + broadleaf Ceiba hammock + coastal Palm & Mangrove
    // - BSh/BWh (Warm Semi-Arid/Arid): Coconut/Date Palm & Royal Palm oasis mix
    const ceibaShare =
      isOasisRiver
        ? 0.03
        : climateZone === 'arid'
          ? 0.06
          : Math.max(0.10, Math.min(0.55, 0.14 + 0.28 * moistureNorm - 0.12 * drySeasonIntensity + 0.05 * warmthNorm));
    const royalPalmShare =
      isOasisRiver
        ? 0.35
        : climateZone === 'arid'
          ? 0.28
          : Math.max(0.24, Math.min(0.44, 0.32 + 0.06 * warmthNorm + 0.04 * drySeasonIntensity));
    const coconutPalmShare =
      isOasisRiver
        ? 0.62
        : climateZone === 'arid'
          ? 0.50
          : Math.max(0.14, Math.min(0.42, 0.24 + 0.14 * drySeasonIntensity - 0.08 * moistureNorm));
    // Mangroves stand on prop roots in tidal mud, so they keep to the strand and lagoons.
    uplandForestWeights = normalizeSpeciesWeights({
      royal_palm: royalPalmShare,
      palm: coconutPalmShare,
      ceiba: ceibaShare,
    });
    coastalStrandWeights = normalizeSpeciesWeights({
      palm: 0.52 + 0.08 * drySeasonIntensity,
      royal_palm: 0.28,
      mangrove: 0.14 + 0.06 * moistureNorm,
      ceiba: 0.06,
    });
    lagoonMangroveWeights = normalizeSpeciesWeights({
      mangrove: 0.62 + 0.08 * humidityNorm,
      palm: 0.22,
      royal_palm: 0.10,
      ceiba: 0.06,
    });

    canopyDensityMultiplier =
      climateZone === 'arid'
        ? (annualPrecipMm < 420 ? 0.34 : 0.52)
        : Math.max(0.92, Math.min(1.38, 0.95 + 0.30 * moistureNorm + 0.10 * humidityNorm));
    foliageTint =
      koppenCode === 'Af'
        ? [0.76, 1.14, 0.66]
        : koppenCode === 'Aw' || climateZone === 'arid'
          ? [0.88, 1.06, 0.70]
          : [0.80, 1.11, 0.68];
  } else if (forestPackKind === 'northern') {
    // Balsam fir rules the cold wood, gray birch and tamarack take the burns and gaps, red maple and red oak the
    // warmer slopes; the boreal coasts are nearly all fir, birch and larch. Tamarack fills the bogs and wet hollows
    // with red maple and highbush blueberry.
    const boreal = climateZone === 'boreal';
    const warmth = Math.max(0, Math.min(1, (coldestMonthTempC + 12) / 10));
    const fir = boreal ? 0.36 : 0.30, larch = boreal ? 0.18 : 0.10, birch = boreal ? 0.28 : 0.18;
    const maple = boreal ? 0.08 : 0.14 + 0.10 * warmth, oak = boreal ? 0.02 : 0.04 + 0.12 * warmth, blueberry = 0.05;
    uplandForestWeights = normalizeSpeciesWeights({ fir, larch, birch, maple, oak, blueberry });
    coastalStrandWeights = normalizeSpeciesWeights({ fir: fir * 1.1, birch: birch * 1.2, larch: larch * 0.8, maple: maple * 0.8, oak: oak * 0.9, blueberry: blueberry * 1.4 });
    lagoonMangroveWeights = normalizeSpeciesWeights({ larch: 0.40, birch: 0.20, fir: 0.14, maple: 0.16, blueberry: 0.10 });
    const isTundra = koppenCode === 'ET';
    canopyDensityMultiplier = isTundra
      ? 0.16
      : Math.max(0.92, Math.min(1.22, 0.98 + 0.20 * moistureNorm));
    foliageTint = isTundra ? [0.76, 0.86, 0.72] : [0.88, 1.0, 0.86];
  } else {
    // Temperate / Mediterranean broadleaf & mixed stand modulation
    const oakShare =
      climateZone === 'mediterranean'
        ? 0.44
        : climateZone === 'boreal'
          ? 0.12
          : Math.max(0.22, Math.min(0.42, 0.28 + 0.10 * warmthNorm));
    const mapleShare =
      climateZone === 'mediterranean'
        ? 0.12
        : Math.max(0.18, Math.min(0.34, 0.28 - 0.04 * drySeasonIntensity));
    const birchShare =
      climateZone === 'boreal'
        ? 0.46
        : climateZone === 'mediterranean'
          ? 0.06
          : Math.max(0.10, Math.min(0.30, 0.20 - 0.10 * warmthNorm));
    const elmShare = Math.max(0.10, Math.min(0.22, 0.14 + 0.04 * moistureNorm));
    const chestnutShare =
      climateZone === 'mediterranean'
        ? 0.26
        : Math.max(0.08, Math.min(0.22, 0.12 + 0.06 * warmthNorm));

    const blueberryShare = climateZone === 'mediterranean' ? 0.06 : 0.04;

    uplandForestWeights = normalizeSpeciesWeights({
      oak: oakShare,
      maple: mapleShare,
      birch: birchShare,
      elm: elmShare,
      chestnut: chestnutShare,
      blueberry: blueberryShare,
    });
    coastalStrandWeights = normalizeSpeciesWeights({
      oak: oakShare * 1.15,
      birch: birchShare * 1.1,
      elm: elmShare * 1.2,
      maple: mapleShare * 0.85,
      chestnut: chestnutShare * 0.85,
      blueberry: blueberryShare * 1.25,
    });
    lagoonMangroveWeights = normalizeSpeciesWeights({
      elm: 0.32,
      birch: 0.27,
      maple: 0.19,
      oak: 0.11,
      chestnut: 0.06,
      blueberry: 0.05,
    });
    canopyDensityMultiplier =
      isHyperAridDesert
        ? (annualPrecipMm < 80 ? 0.025 : 0.09)
        : climateZone === 'arid'
          ? 0.36
          : climateZone === 'mediterranean'
            ? 1.12
            : Math.max(0.92, Math.min(1.28, 0.96 + 0.24 * moistureNorm));
    foliageTint =
      isHyperAridDesert
        ? [0.96, 0.90, 0.68]
        : climateZone === 'mediterranean'
          ? [0.94, 0.98, 0.78]
          : [0.92, 1.02, 0.88];
  }

  return Object.freeze({
    source,
    latitude: Number(latitude.toFixed(4)),
    longitude: Number(longitude.toFixed(4)),
    koppenCode,
    koppenLabel,
    climate: climateZone,
    climateZone,
    forestPackKind,
    meanAnnualTempC: Number(meanAnnualTempC.toFixed(1)),
    // The year month by month, January first, which the air and the snow follow (js/weather-state.js climateAirTempC).
    monthlyTempC: Object.freeze(temps.map((t) => Number(t.toFixed(1)))),
    monthlyPrecipMm: Object.freeze(monthlyPrecipMm.map((p) => Math.round(p))),
    coldestMonthTempC: Number(coldestMonthTempC.toFixed(1)),
    warmestMonthTempC: Number(warmestMonthTempC.toFixed(1)),
    annualPrecipMm: Math.round(annualPrecipMm),
    driestMonthPrecipMm: Math.round(driestMonthPrecipMm),
    wettestMonthPrecipMm: Math.round(wettestMonthPrecipMm),
    drySeasonMonths,
    meanHumidityPct: Math.round(effectiveHumidityPct),
    canopyDensityMultiplier: Number(canopyDensityMultiplier.toFixed(3)),
    foliageTint: Object.freeze(foliageTint),
    speciesWeights: uplandForestWeights,
    uplandForestWeights,
    coastalStrandWeights,
    lagoonMangroveWeights,
  });
}

// Instantaneous bioclimatic estimator from (latitude, longitude) and regional geography.
export function estimateLocalClimateProfile(latitude = 10.423, longitude = -75.548, region = null) {
  const lat = Number.isFinite(Number(latitude)) ? Number(latitude) : region?.latitude ?? 10.423;
  const lon = Number.isFinite(Number(longitude)) ? Number(longitude) : region?.longitude ?? -75.548;
  const absLat = Math.abs(lat);
  const latRad = absLat * COASTAL_DEG_TO_RAD;

  // Base sea-level mean temperature and seasonal amplitude, cooled in winter along mid-latitude eastern continental
  // margins (the St. Lawrence / Labrador Current coast and Northeast Asia) and across the circumpolar Southern Ocean
  // (Roaring Forties / Furious Fifties: Patagonia, Tierra del Fuego, Cape Horn, Falklands, Subantarctic islands).
  const eastCoastContinentality =
    lat >= 36 && ((lon >= -88 && lon <= -50) || (lon >= 115 && lon <= 148))
      ? coastalSmoothstep(36, 48, lat)
      : 0;
  const southernOceanCooling = lat <= -44 ? coastalSmoothstep(44, 58, -lat) : 0;
  const polarIceCooling = absLat >= 58 ? coastalSmoothstep(58, 66, absLat) * (lat < 0 ? 1.0 : 0.72) : 0;
  const baseMeanTemp =
    28.4 -
    22.5 * Math.pow(Math.sin(latRad), 1.35) -
    6.8 * eastCoastContinentality -
    7.4 * southernOceanCooling -
    11.5 * polarIceCooling;
  const rawSeasonalAmp = Math.min(18.5, 1.1 + 13.8 * Math.pow(Math.sin(latRad), 1.22) + 5.2 * eastCoastContinentality);
  const seasonalAmp = rawSeasonalAmp * (1 - 0.84 * southernOceanCooling) + 3.0 * 0.84 * southernOceanCooling;

  // Regional trade-wind / monsoon / ocean-current moisture & temperature adjustments
  // Humboldt Current Peruvian / Atacama coastal desert (Callao, Lima, Arica): cool marine air & near-zero rain.
  const isPeruvianCoastalDesert = lat <= -4.5 && lat >= -30.0 && lon >= -82.0 && lon <= -70.0;
  // Southern Caribbean leeward rain-shadow xeric coast (Coro / Paraguaná / Guajira / Curaçao-Aruba).
  const isXericSouthernCaribbean = lat >= 10.7 && lat <= 12.8 && lon >= -72.8 && lon <= -68.2;
  const isCaribbean = lat >= 7 && lat <= 25 && lon >= -92 && lon <= -58;
  const isPanamaIsthmus = lat >= 7 && lat <= 10.1 && lon >= -83 && lon <= -77;
  const isSubtropicalWestAtlantic = lat > 25 && lat < 33.2 && lon >= -85 && lon <= -74;
  const isSaharanMedCoast = lat >= 28 && lat <= 33.2 && lon >= 10.5 && lon <= 35.2;
  const isMediterranean =
    (!isSaharanMedCoast && lat >= 30 && lat <= 45.8 && lon >= -10 && lon <= 36) ||
    (lat <= -31 && lat >= -35.5 && lon >= 17 && lon <= 22.5) ||
    (lat <= -31 && lat >= -37 && lon >= -74 && lon <= -70) ||
    (lat >= 32 && lat <= 39.5 && lon >= -124.5 && lon <= -116.5) ||
    (lat <= -30.5 && lat >= -35.8 && lon >= 113.5 && lon <= 122);
  const isSubtropicalAridBelt =
    absLat >= 18 &&
    absLat <= 31.5 &&
    !isCaribbean &&
    !isSubtropicalWestAtlantic &&
    ((lon >= -118 && lon <= -104) || (lon >= -18 && lon <= 58) || (lat <= -18 && lon >= 112 && lon <= 125));

  const effBaseMeanTemp = isPeruvianCoastalDesert ? Math.min(baseMeanTemp, 19.2) : baseMeanTemp;
  let annualRainMm = 1450;
  let dryRatio = 0.25;
  let wetRatio = 1.85;
  let meanHumidity = 78;

  if (isPeruvianCoastalDesert) {
    annualRainMm = 28;
    dryRatio = 0.15;
    wetRatio = 1.9;
    meanHumidity = 76;
  } else if (isXericSouthernCaribbean) {
    annualRainMm = 380;
    dryRatio = 0.08;
    wetRatio = 2.1;
    meanHumidity = 68;
  } else if (isPanamaIsthmus) {
    annualRainMm = 2850;
    dryRatio = 0.48;
    wetRatio = 1.65;
    meanHumidity = 85;
  } else if (isCaribbean) {
    // Distinguish southern Caribbean dry-season Savanna/Monsoon (Cartagena, Havana) from wetter trade-wind islands (San Juan, Saba, Santo Domingo)
    const tradeWindWetness = coastalSmoothstep(-78, -62, lon) * 0.45 + coastalSmoothstep(10, 19, lat) * 0.25;
    annualRainMm = Math.round(1180 + tradeWindWetness * 920);
    dryRatio = 0.10 + tradeWindWetness * 0.36;
    wetRatio = 1.95 - tradeWindWetness * 0.25;
    meanHumidity = Math.round(77 + tradeWindWetness * 7);
  } else if (isSubtropicalWestAtlantic) {
    annualRainMm = 1340;
    dryRatio = 0.52;
    wetRatio = 1.55;
    meanHumidity = 76;
  } else if (isSaharanMedCoast) {
    // North African Saharan-Mediterranean desert coast (Alexandria, Nile Delta, Libya, Sinai): BWh arid dune coast
    annualRainMm = 165;
    dryRatio = 0.02;
    wetRatio = 2.35;
    meanHumidity = 56;
  } else if (isMediterranean) {
    annualRainMm = 580;
    dryRatio = 0.08;
    wetRatio = 2.15;
    meanHumidity = 64;
  } else if (isSubtropicalAridBelt) {
    annualRainMm = 260;
    dryRatio = 0.05;
    wetRatio = 2.1;
    meanHumidity = 52;
  } else if (absLat < 12) {
    annualRainMm = 2350;
    dryRatio = 0.55;
    wetRatio = 1.55;
    meanHumidity = 84;
  } else if (absLat < 23.5) {
    annualRainMm = 1520;
    dryRatio = 0.18;
    wetRatio = 1.9;
    meanHumidity = 79;
  } else if (southernOceanCooling > 0.25) {
    // Roaring Forties / Furious Fifties circumpolar maritime storm belt (Cape Horn, Tierra del Fuego, Subantarctic)
    annualRainMm = Math.round(1350 + 520 * southernOceanCooling);
    dryRatio = 0.72;
    wetRatio = 1.32;
    meanHumidity = 84;
  } else if (absLat < 35) {
    annualRainMm = 1120;
    dryRatio = 0.45;
    wetRatio = 1.55;
    meanHumidity = 73;
  } else {
    annualRainMm = 940;
    dryRatio = 0.65;
    wetRatio = 1.35;
    meanHumidity = 74;
  }

  const isNorthern = lat >= 0;
  const monthlyTempC = [];
  const monthlyPrecipMmDay = [];
  const meanDailyMm = annualRainMm / 365.25;

  for (let m = 0; m < 12; m++) {
    // Peak warmth in July (m=6) for Northern Hemisphere, January (m=0) for Southern Hemisphere
    const phase = ((m - (isNorthern ? 6 : 0)) / 12) * Math.PI * 2;
    const temp = effBaseMeanTemp + seasonalAmp * Math.cos(phase);
    monthlyTempC.push(temp);

    // Mediterranean has dry summer; tropics/subtropics have wet summer/autumn
    const rainPhase = isMediterranean ? phase + Math.PI : phase - 0.45;
    const seasonWave = 0.5 + 0.5 * Math.cos(rainPhase);
    const mult = dryRatio + (wetRatio - dryRatio) * seasonWave;
    monthlyPrecipMmDay.push(meanDailyMm * mult);
  }

  return classifyKoppenClimateFromNormals({
    monthlyTempC,
    monthlyPrecipMmDay,
    meanHumidityPct: meanHumidity,
    latitude: lat,
    longitude: lon,
    source: 'bioclimatic-model',
    oasisRiverCorridor: region?.coastalArchetype === 'river-corridor',
  });
}

// Fetch real 30-year monthly climatological normals (T2M, PRECTOTCORR, RH2M) from the public,
// zero-API-key NASA POWER Climatology API, with local caching and automatic offline fallback.
export async function fetchPublicClimateProfile(
  latitude,
  longitude,
  { fetchImpl = globalThis.fetch, timeoutMs = 4500, region = null } = {}
) {
  const lat = Number(latitude);
  const lon = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return estimateLocalClimateProfile(10.423, -75.548, region);
  }
  const cacheKey = `${lat.toFixed(1)},${lon.toFixed(1)}`;
  if (CLIMATE_PROFILE_CACHE.has(cacheKey)) {
    return CLIMATE_PROFILE_CACHE.get(cacheKey);
  }
  const storageKey = `waterworld_climate_v3_${cacheKey}`;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.koppenCode && parsed.uplandForestWeights) {
          CLIMATE_PROFILE_CACHE.set(cacheKey, parsed);
          return parsed;
        }
      }
    }
  } catch { /* ignore storage access errors */ }

  if (typeof fetchImpl !== 'function') {
    const est = estimateLocalClimateProfile(lat, lon, region);
    CLIMATE_PROFILE_CACHE.set(cacheKey, est);
    return est;
  }

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const url =
      `https://power.larc.nasa.gov/api/temporal/climatology/point` +
      `?parameters=T2M,PRECTOTCORR,RH2M&community=RE` +
      `&longitude=${encodeURIComponent(lon.toFixed(3))}` +
      `&latitude=${encodeURIComponent(lat.toFixed(3))}&format=JSON`;
    const res = await fetchImpl(url, controller ? { signal: controller.signal } : undefined);
    if (!res.ok) throw new Error(`NASA POWER HTTP ${res.status}`);
    const data = await res.json();
    const param = data?.properties?.parameter;
    const t2m = param?.T2M;
    const prec = param?.PRECTOTCORR;
    const rh = param?.RH2M;
    if (!t2m || !prec) throw new Error('Incomplete NASA POWER climatology payload');

    const monthlyTempC = CLIMATE_MONTH_KEYS.map(k => Number(t2m[k]));
    const monthlyPrecipMmDay = CLIMATE_MONTH_KEYS.map(k => Number(prec[k]));
    if (monthlyTempC.some(v => !Number.isFinite(v) || v < -80 || v > 65)) {
      throw new Error('Invalid monthly temperature values');
    }
    const meanHumidityPct = Number.isFinite(Number(rh?.ANN)) ? Number(rh.ANN) : 76;

    const profile = classifyKoppenClimateFromNormals({
      monthlyTempC,
      monthlyPrecipMmDay,
      meanHumidityPct,
      latitude: lat,
      longitude: lon,
      source: 'nasa-power-climatology',
    });
    CLIMATE_PROFILE_CACHE.set(cacheKey, profile);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(storageKey, JSON.stringify(profile));
      }
    } catch { /* ignore quota error */ }
    return profile;
  } catch {
    const fallback = estimateLocalClimateProfile(lat, lon, region);
    CLIMATE_PROFILE_CACHE.set(cacheKey, fallback);
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function resolveGlobalCoastalRegion(spec = 'cartagena') {
  if (typeof spec === 'string') {
    const preset = SPANISH_MAIN_1550_REGIONS[spec];
    if (!preset) {
      const landmark = NAMED_LANDMARK_COASTS.find((l) => l.id === spec);
      if (landmark) {
        return resolveGlobalCoastalRegion({ ...landmark });
      }
      const colPort = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === spec);
      if (colPort) {
        return resolveGlobalCoastalRegion({
          id: colPort.id,
          name: colPort.name,
          latitude: colPort.latitude,
          longitude: colPort.longitude,
          year: colPort.foundedYear < 0 ? -2550 : Math.max(1550, colPort.foundedYear),
        });
      }
      throw new RangeError(`Unknown Spanish Main coastal region: ${spec}`);
    }
    const presetCulture = resolveIndigenousCultureRegion(preset.latitude, preset.longitude);
    const presetSov = presetCulture ? resolveRegionSovereigntyRecord(presetCulture.id, preset) : null;
    if (presetSov && presetSov.strengthScore > 0) {
      return resolveGlobalCoastalRegion({ ...preset, id: spec });
    }
    return preset;
  }
  if (!spec || typeof spec !== 'object') {
    throw new TypeError('Coastal region spec must be a region ID or coordinate descriptor');
  }
  if (typeof spec.id === 'string' && SPANISH_MAIN_1550_REGIONS[spec.id]) {
    const preset = SPANISH_MAIN_1550_REGIONS[spec.id];
    const presetCulture = resolveIndigenousCultureRegion(preset.latitude, preset.longitude);
    const presetSov = presetCulture ? resolveRegionSovereigntyRecord(presetCulture.id, spec) : null;
    const presetRepelledColony = Boolean(
      presetSov?.resistsColonization && spec.hasColonialPort !== true && spec.settlementKind !== 'colonial-port'
    );
    if (
      !presetRepelledColony &&
      (spec.latitude === undefined ||
        (Math.abs(Number(spec.latitude) - preset.latitude) < 0.05 &&
          Math.abs(Number(spec.longitude) - preset.longitude) < 0.05))
    ) {
      const matchedLandmark =
    (typeof spec.id === 'string' && NAMED_LANDMARK_COASTS.find((l) => l.id === spec.id)) ||
    (Number.isFinite(Number(spec.latitude)) && Number.isFinite(Number(spec.longitude))
      ? NAMED_LANDMARK_COASTS.find((l) => Math.hypot(Number(spec.latitude) - l.latitude, Number(spec.longitude) - l.longitude) < 0.12)
      : null) ||
    null;
  if (matchedLandmark) {
    spec = { ...matchedLandmark, ...spec, id: spec.id ?? matchedLandmark.id, name: spec.name ?? matchedLandmark.name };
  }
  const rawYr = Number(spec.year ?? spec.era);
      const yr = Number.isFinite(rawYr) && rawYr >= -3500 && rawYr <= 2026 ? Math.round(rawYr) : 1550;
      const merged = { ...preset, ...spec, era: spec.era ?? yr };
      if (yr !== 1550 || spec.year !== undefined || spec.colonyGrowth !== undefined || (presetSov && presetSov.strengthScore > 0)) {
        merged.year = yr;
        merged.colonyGrowth = spec.colonyGrowth ?? computeColonyGrowthProfile(merged, yr);
        merged.indigenousSettlement = spec.indigenousSettlement ?? computeIndigenousSettlementProfile(merged, yr);
        merged.hasIndigenousSettlement = Boolean(merged.indigenousSettlement?.hasIndigenousSettlement);
      }
      return Object.freeze(merged);
    }
    if (presetRepelledColony) {
      spec = { ...preset, ...spec, portType: undefined };
    }
  }
  const matchedLandmark =
    (typeof spec.id === 'string' && NAMED_LANDMARK_COASTS.find((l) => l.id === spec.id)) ||
    (Number.isFinite(Number(spec.latitude)) && Number.isFinite(Number(spec.longitude))
      ? NAMED_LANDMARK_COASTS.find((l) => Math.hypot(Number(spec.latitude) - l.latitude, Number(spec.longitude) - l.longitude) < 0.12)
      : null) ||
    null;
  if (matchedLandmark) {
    spec = { ...matchedLandmark, ...spec, id: spec.id ?? matchedLandmark.id, name: spec.name ?? matchedLandmark.name };
  }
  const rawYr = Number(spec.year ?? spec.era);
  const simYear = Number.isFinite(rawYr) && rawYr >= -3500 && rawYr <= 2026 ? Math.round(rawYr) : 1550;
  const ownNative =
    typeof spec.id === 'string' && spec.latitude === undefined && spec.longitude === undefined
      ? nativeOwnGroundFor(spec.id, simYear)
      : null;
  const colPortById =
    typeof spec.id === 'string'
      ? HISTORICAL_COLONIAL_PORTS.find((p) => p.id === (ownNative ? ownNative.port : spec.id)) ?? null
      : null;
  const latitude = Number(spec.latitude ?? ownNative?.latitude ?? colPortById?.latitude);
  const longitude = Number(spec.longitude ?? ownNative?.longitude ?? colPortById?.longitude);
  if (!Number.isFinite(latitude) || latitude < -85 || latitude > 85) {
    throw new RangeError('Coastal region latitude must be finite within [-85, 85]');
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new RangeError('Coastal region longitude must be finite within [-180, 180]');
  }
  const seed = (spec.vegetationSeed ?? coastalHashCoords(latitude, longitude)) >>> 0;
  const rand = coastalMulberry32(seed);
  const absLat = Math.abs(latitude);
  const estClim = estimateLocalClimateProfile(latitude, longitude, { latitude, longitude });
  const resolvedEstClimate = estClim?.climate === 'boreal' && absLat >= 58 ? 'subpolar' : estClim?.climate;
  const climate = spec.climate ?? resolvedEstClimate ?? (
    absLat < 20 ? 'tropical' :
    absLat < 33.2 ? 'subtropical' :
    absLat < 58 ? 'temperate' : 'subpolar'
  );
  const archetypes = ['sheltered-bay', 'headland-bay', 'estuary-bay', 'river-mouth', 'harbor-channel', 'volcanic-island'];
  const portTypes = ['fortified-harbor', 'headland-fortress', 'silver-terminal', 'river-citadel', 'rendezvous-basin', 'careening-anchorage'];
  const idx = Math.floor(rand() * archetypes.length);
  const matchedHistoricalPort = findHistoricalColonialPort(latitude, longitude, spec.id, simYear, 0.32);
  const isSabaIsland =
    spec.id === 'saba' || (Math.abs(latitude - 17.635) < 0.045 && Math.abs(longitude - -63.238) < 0.045);
  const isVolcanicAntilles =
    isSabaIsland || (latitude >= 12.0 && latitude <= 18.5 && longitude >= -63.6 && longitude <= -60.8);
  const coastalArchetype =
    spec.coastalArchetype ??
    colPortById?.coastalArchetype ??
    matchedHistoricalPort?.coastalArchetype ??
    (isVolcanicAntilles ? 'volcanic-island' : archetypes[idx]);
  const indigenousCulture = resolveIndigenousCultureRegion(latitude, longitude);
  const sovRecord = indigenousCulture ? resolveRegionSovereigntyRecord(indigenousCulture.id, spec) : null;
  const indigenousRepelledColony = Boolean(
    sovRecord?.resistsColonization &&
    spec.hasColonialPort !== true &&
    spec.settlementKind !== 'colonial-port'
  );
  const explicitNoPort =
    indigenousRepelledColony ||
    (isSabaIsland && spec.hasColonialPort !== true) ||
    spec.hasColonialPort === false ||
    spec.settlementKind === 'wilderness-anchorage' ||
    spec.portType === 'wilderness-anchorage' ||
    spec.portType === 'none';
  const explicitColonialPort =
    !indigenousRepelledColony &&
    (spec.hasColonialPort === true ||
      spec.settlementKind === 'colonial-port' ||
      (!explicitNoPort && Boolean(spec.portType) && portTypes.includes(spec.portType)));
  const hasColonialPort = explicitNoPort
    ? false
    : explicitColonialPort || hasHistorical1550ColonialPort(latitude, longitude, spec.id, 0.32, simYear);
  const settlementKind = indigenousRepelledColony
    ? (sovRecord.isSovereignPolity ? 'sovereign-indigenous-polity' : 'fortified-indigenous-federation')
    : hasColonialPort
      ? 'colonial-port'
      : 'wilderness-anchorage';
  const portType = spec.portType ?? (
    indigenousRepelledColony
      ? (sovRecord.isSovereignPolity ? 'sovereign-indigenous-harbor' : 'fortified-indigenous-anchorage')
      : hasColonialPort
        ? portTypes[idx]
        : 'wilderness-anchorage'
  );
  const ringBearing = coastalInferBearingFromRings(latitude, longitude, spec.coastlineRings);
  const candidateId = spec.id ?? colPortById?.id ?? matchedHistoricalPort?.id ?? null;
  const nearOldCity = oldWorldCityNear(latitude, longitude, 28);
  const oldCityKey = nearOldCity?.name
    ? nearOldCity.name
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
    : null;
  const recordedSeaward =
    (candidateId ? fortRecordsFor(candidateId, 1800).seaward : null) ??
    (candidateId && OLD_WORLD_SEA_BEARINGS[candidateId] !== undefined ? OLD_WORLD_SEA_BEARINGS[candidateId] : null) ??
    (oldCityKey && OLD_WORLD_SEA_BEARINGS[oldCityKey] !== undefined ? OLD_WORLD_SEA_BEARINGS[oldCityKey] : null);
  const presetBearing =
    ownNative?.shoreBearing ??
    colPortById?.shoreBearing ??
    matchedHistoricalPort?.shoreBearing ??
    (recordedSeaward !== null ? (recordedSeaward + 180) % 360 : null) ??
    (isSabaIsland ? 315 : null);
  const shoreBearing = Number.isFinite(spec.shoreBearing)
    ? ((spec.shoreBearing % 360) + 360) % 360
    : ringBearing ?? presetBearing ?? Math.round(rand() * 359);
  const seawardBearing = Number.isFinite(spec.seawardBearing)
    ? ((spec.seawardBearing % 360) + 360) % 360
    : colPortById?.seawardBearing ??
      matchedHistoricalPort?.seawardBearing ??
      recordedSeaward ??
      ((shoreBearing + 180) % 360);
  const peakElevationMetres = Number.isFinite(spec.peakElevationMetres)
    ? Math.max(40, Math.min(900, spec.peakElevationMetres))
    : isSabaIsland
      ? 848
      : Math.round(95 + rand() * (coastalArchetype === 'volcanic-island' ? 680 : 320));
  const size = spec.size ?? 129;
  const biomeSize = spec.biomeSize ?? (size - 1);
  const albedoSize = spec.albedoSize ?? (size - 1);
  const span = spec.span ?? 8192;
  const id = coastalRegionId({ id: spec.id, latitude, longitude, year: simYear });
  const name = spec.name ?? (ownNative ? `${ownNative.name} · Chickahominy` : matchedHistoricalPort && simYear !== 1550 ? matchedHistoricalPort.name : `Coastal Landfall (${Math.abs(latitude).toFixed(2)}°${latitude >= 0 ? 'N' : 'S'}, ${Math.abs(longitude).toFixed(2)}°${longitude >= 0 ? 'E' : 'W'})`);
  const rawColonyGrowth = spec.colonyGrowth ?? computeColonyGrowthProfile(
    { ...spec, id, name, latitude, longitude, hasColonialPort, settlementKind },
    simYear
  );
  const colonyGrowth = indigenousRepelledColony
    ? Object.freeze({
        ...rawColonyGrowth,
        colonized: false,
        stage: sovRecord.isSovereignPolity ? 'sovereign-polity' : 'fortified-federation',
        crown: sovRecord.polityName,
        historicalNote: `${sovRecord.polityName} (${simYear}): European colonial planting repelled — governed as a ${sovRecord.polityTierLabel}`,
      })
    : rawColonyGrowth;
  const indigenousSettlement = spec.indigenousSettlement ?? computeIndigenousSettlementProfile(
    { ...spec, id, name, latitude, longitude, coastalArchetype, hasColonialPort, colonyGrowth },
    simYear
  );
  const hasIndigenousSettlement = Boolean(indigenousSettlement?.hasIndigenousSettlement);
  return Object.freeze({
    id,
    name: indigenousRepelledColony && sovRecord.isSovereignPolity && !spec.name
      ? (sovRecord.capitalName ? `${sovRecord.capitalName} (${sovRecord.shortName})` : (sovRecord.shortName || sovRecord.polityName || name))
      : name,
    era: spec.era ?? simYear,
    ...(spec.year !== undefined || simYear !== 1550 ? { year: simYear } : {}),
    colonyGrowth,
    indigenousSettlement,
    hasIndigenousSettlement,
    sovereignPolity: Boolean(indigenousSettlement?.isSovereignPolity),
    crown: indigenousRepelledColony ? sovRecord.polityName : (colonyGrowth?.crown ?? null),
    regionGroup: spec.regionGroup ?? (
      latitude >= 7 && latitude <= 26 && longitude >= -90 && longitude <= -59
        ? 'Spanish Main'
        : 'Global Coast'
    ),
    latitude,
    longitude,
    climate,
    coastalArchetype,
    syntheticTerrain: Boolean(spec.syntheticTerrain ?? colPortById?.syntheticTerrain ?? matchedHistoricalPort?.syntheticTerrain),
    // Its real elevation data wants the steep-island treatment: ringing drowned, sea cliffs and guts restored.
    // Written for Saba and right there; a record may ask for it, and relief alone never does.
    steepIslandDem: Boolean(spec.steepIslandDem ?? isSabaIsland),
    portType,
    settlementKind,
    hasColonialPort,
    shoreBearing,
    seawardBearing,
    peakElevationMetres,
    ...(spec.geology ? { geology: spec.geology } : {}),
    span,
    size,
    biomeSize,
    albedoSize,
    x: spec.x ?? 0,
    z: spec.z ?? -6000,
    vegetationSeed: seed,
    vegetationCandidates: spec.vegetationCandidates ?? 16000,
    procedural: true,
  });
}

// Local coastal frame: maps world (x, z) into (alongShore, inlandDist) in metres
// relative to the region center, oriented so approaching along `shoreBearing`
// travels from open water (inlandDist < 0) into the sheltered harbor & shore (inlandDist > 0).
export function coastalFrame(region, x, z) {
  const dx = x - region.x;
  const dz = z - region.z;
  const bearing = (region.shoreBearing ?? 112) * COASTAL_DEG_TO_RAD;
  // Compass heading: +sin(bearing) along +X, -cos(bearing) along +Z.
  const fwdX = Math.sin(bearing);
  const fwdZ = -Math.cos(bearing);
  const rightX = -fwdZ;
  const rightZ = fwdX;
  const inland = dx * fwdX + dz * fwdZ;
  const along = dx * rightX + dz * rightZ;
  return { inland, along, fwdX, fwdZ, rightX, rightZ };
}

export function worldFromCoastalFrame(region, along, inland) {
  const bearing = (region.shoreBearing ?? 112) * COASTAL_DEG_TO_RAD;
  const fwdX = Math.sin(bearing);
  const fwdZ = -Math.cos(bearing);
  const rightX = -fwdZ;
  const rightZ = fwdX;
  return {
    x: region.x + along * rightX + inland * fwdX,
    z: region.z + along * rightZ + inland * fwdZ,
  };
}

// Navigable great-river corridor geomorphology (e.g., Ancient Ahramat Nile Branch at Giza):
// Maps along-river distance (metres, +along = downstream/North when shoreBearing = 270°)
// to the river centerline's inland offset (metres, +inland = West escarpment / Giza Plateau).
export function riverCorridorCenterInland(along) {
  return -120 + 180 * Math.sin(along / 1280) + 65 * Math.cos(along / 640);
}

// Giza Plateau bedrock terrace sites in (inland [West+], along [North+]) metres so every massive
// monumental foundation sits level on Mokattam limestone bedrock with zero clipped corners.
export const GIZA_MONUMENT_TERRACES = Object.freeze([
  Object.freeze({ id: 'khufu', inland: 980, along: 280, flatR: 165, blendR: 270, height: 34.0 }),
  Object.freeze({ id: 'khafre', inland: 1340, along: -140, flatR: 155, blendR: 260, height: 40.0 }),
  Object.freeze({ id: 'menkaure', inland: 1610, along: -590, flatR: 98, blendR: 185, height: 38.0 }),
  Object.freeze({ id: 'sphinx', inland: 600, along: -110, flatR: 54, blendR: 112, height: 14.0 }),
  Object.freeze({ id: 'valley-temple', inland: 415, along: -85, flatR: 62, blendR: 115, height: 3.6 }),
]);

// Continuous analytic elevation for a great-river corridor across both primary and neighbor tiles.
export function evaluateRiverCorridorHeight(region, x, z) {
  const seed = (region.vegetationSeed ?? 47231) >>> 0;
  const { inland, along } = coastalFrame(region, x, z);
  const centerInland = riverCorridorCenterInland(along);
  const dRiver = inland - centerInland;
  const riverHalfW = 230 + 26 * Math.sin(along / 920 + 0.6);
  const isGiza = region.id === 'giza-nile';

  // Royal Giza Valley-Temple Harbor Basin branching off the west bank of the Ahramat Nile branch.
  let harborMask = 0;
  if (isGiza) {
    const dxH = (inland - 185) / 162;
    const dzH = (along + 85) / 155;
    const rH = Math.hypot(dxH, dzH);
    harborMask = 1 - coastalSmoothstep(0.62, 1.12, rH);
  }

  // Smooth river channel cross-section: deep 10.5 m fairway across central 330 m, shelving smoothly up alluvial banks.
  const bankDist = Math.abs(dRiver);
  const channelCore = 1 - coastalSmoothstep(riverHalfW * 0.72, riverHalfW + 18, bankDist);
  const bankTransition = coastalSmoothstep(riverHalfW - 38, riverHalfW + 46, bankDist);
  const riverBed = -10.5 * (0.86 + 0.14 * channelCore) + 0.6 * (coastalFbm2D(x * 0.0014, z * 0.0014, seed ^ 0x19d5a3, 2) - 0.5);

  const fineRelief = (coastalFbm2D(x * 0.0012 + 2.1, z * 0.0012 - 1.4, seed ^ 0x2468ace0, 4) - 0.5) * 4.5;
  const macroDesert = coastalUberNoise2D(x * 0.00045 + 1.3, z * 0.00045 - 0.9, seed ^ 0x517cc1b7, {
    octaves: 4,
    warp: 0.36,
    erosion: 1.45,
    sharpness: 0.52,
  });

  // Base alluvial floodplain ("Kemet") on both banks (+1.4..+4.4 m) rising on the west bank into
  // the stratified Mokattam/Giza limestone escarpment ("Deshret", +32..+42 m) and Saharan desert beyond.
  let landH = 1.6 + 2.4 * coastalSmoothstep(riverHalfW, riverHalfW + 240, bankDist) + fineRelief * 0.35;
  if (inland > 440) {
    // West bank Giza Limestone Plateau escarpment & Saharan desert plateau
    const scarpT = coastalSmoothstep(455, 680, inland);
    const plateauBase = 31.5 + 7.5 * coastalSmoothstep(680, 1550, inland) + 4.0 * coastalSmoothstep(280, -680, along);
    const outerDesertRise = coastalSmoothstep(1750, 3800, inland) * (14.0 + 38.0 * macroDesert);
    const plateauMicro = (coastalFbm2D(x * 0.0022, z * 0.0022, seed ^ 0x39a1d7f3, 3) - 0.5) * 3.2;
    landH = landH * (1 - scarpT) + (plateauBase + outerDesertRise + plateauMicro * (0.4 + 0.6 * coastalSmoothstep(1600, 2400, inland))) * scarpT;
  } else if (inland < -1950) {
    // Far eastern Mokattam hills framing the eastern Nile Valley horizon
    const eastHills = coastalSmoothstep(-1950, -3400, inland);
    landH += eastHills * (14.0 + 48.0 * macroDesert + fineRelief);
  }

  // Grade flat bedrock monument terraces on the Giza Plateau so Khufu, Khafre, Menkaure, Sphinx & Valley Temple sit flush.
  if (isGiza && Math.abs(along) < 1200 && inland > 290 && inland < 1950) {
    for (let t = 0; t < GIZA_MONUMENT_TERRACES.length; t++) {
      const m = GIZA_MONUMENT_TERRACES[t];
      const d = Math.hypot(inland - m.inland, along - m.along);
      if (d < m.blendR) {
        const w = 1 - coastalSmoothstep(m.flatR, m.blendR, d);
        landH = landH * (1 - w) + m.height * w;
      }
    }
  }

  // Combine main Nile channel + Royal Giza Harbor Basin + banks cleanly.
  let h = riverBed * (1 - bankTransition) + landH * bankTransition;
  if (harborMask > 0.001) {
    const harborBed = -6.8 + 0.8 * (1 - harborMask);
    h = h * (1 - harborMask) + Math.min(h, harborBed) * harborMask;
  }
  return Math.max(-18, Math.min(180, h));
}

export function synthesizeCoastalTerrain(regionSpec = 'cartagena') {
  const region = resolveGlobalCoastalRegion(regionSpec);
  const n = region.size;
  const span = region.span;
  const seed = region.vegetationSeed >>> 0;
  const heights = new Float32Array(n * n);
  if (region.coastalArchetype === 'river-corridor') {
    for (let j = 0; j < n; j++) {
      const z = region.z + (j / (n - 1) - 0.5) * span;
      for (let i = 0; i < n; i++) {
        const x = region.x + (i / (n - 1) - 0.5) * span;
        heights[j * n + i] = evaluateRiverCorridorHeight(region, x, z);
      }
    }
    return heights;
  }
  const peak = region.peakElevationMetres ?? 240;
  const isIsland = region.coastalArchetype === 'volcanic-island';
  const hasEstuary = region.coastalArchetype === 'river-mouth' || region.coastalArchetype === 'estuary-bay';

  for (let j = 0; j < n; j++) {
    const z = region.z + (j / (n - 1) - 0.5) * span;
    for (let i = 0; i < n; i++) {
      const x = region.x + (i / (n - 1) - 0.5) * span;
      const { inland, along } = coastalFrame(region, x, z);
      const nx = along / (span * 0.5);
      const nz = inland / (span * 0.5);

      const macroWarping = (coastalFbm2D(nx * 1.6 + 3.1, nz * 1.6 - 1.7, seed, 4) - 0.5) * 420;
      const mesoDetail = (coastalFbm2D(nx * 4.5 - 2.3, nz * 4.5 + 5.1, seed ^ 0x13579bdf, 4) - 0.5) * 65;
      // NMS-style Uber-Noise: domain-warped + derivative-eroded mountain ridges and alluvial plains
      const uber = coastalUberNoise2D(nx * 2.2 + 1.1, nz * 2.2 + 0.7, seed ^ 0x2468ace0, {
        octaves: 5,
        warp: 0.38,
        erosion: 1.55,
        sharpness: 0.54,
      });

      let signedShore;
      let islandRadius = span * 0.255;
      let islandDist = 0;
      let islandTheta = 0;
      let islandLobeDelta = 0;
      if (isIsland) {
        // Steep volcanic island cone centered near (along=0, inland=180m) with radial ridge lobes and Wells Bay cove
        islandDist = Math.hypot(along, inland - 180);
        islandTheta = Math.atan2(inland - 180, along);
        const lobeMod =
          120 * Math.cos(islandTheta * 4 - 0.55) +
          85 * Math.sin(islandTheta * 7 + 1.1) +
          55 * Math.cos(islandTheta * 11 - 0.8);
        const bayIndent = 210 * Math.exp(-(along * along) / (2 * 440 * 440)) * (inland < 180 ? 1 : 0);
        islandLobeDelta = lobeMod - bayIndent;
        const effRadius = islandRadius + islandLobeDelta;
        const shoreNoiseFade = coastalSmoothstep(effRadius + 280, effRadius - 140, islandDist);
        signedShore = effRadius - islandDist + (macroWarping * 0.36 + mesoDetail * 0.28) * shoreNoiseFade;
      } else {
        // Mainland / major island coast with a sheltered concave bay around along = 0,
        // protective rocky headlands around |along| ~ 1050m, and a harbor-guarding Morro headland at along ~ +115m.
        const bayIndent = 520 * Math.exp(-(along * along) / (2 * 680 * 680));
        const headlandLeft = 360 * Math.exp(-((along + 1100) ** 2) / (2 * 420 * 420));
        const headlandRight = 320 * Math.exp(-((along - 1100) ** 2) / (2 * 420 * 420));
        const morroPromontory = region.hasColonialPort !== false ? 34 * Math.exp(-((along - 115) ** 2) / (2 * 55 * 55)) : 0;
        const shoreLineInland = -350 + bayIndent - headlandLeft - headlandRight - morroPromontory - macroWarping - mesoDetail * 0.4;
        signedShore = inland - shoreLineInland;
      }

      // Navigable harbor channel & anchorage basin along the bay axis (along ~ 0)
      const channelWidth = 260 + coastalSmoothstep(0, -1800, signedShore) * 280;
      const inChannel = Math.exp(-(along * along) / (2 * channelWidth * channelWidth));
      // Estuary / river channel cutting inland on river-citadel or silver-terminal ports
      const riverOffset = Math.sin(inland / 380) * 140;
      const riverMask = hasEstuary
        ? Math.exp(-((along - 220 - riverOffset) ** 2) / (2 * 95 * 95)) * coastalSmoothstep(-300, 1400, signedShore)
        : 0;

      // Beach coves have gentle foreshore slope; headlands have steeper cliffs.
      const bayShelter = Math.exp(-(along * along) / (2 * 780 * 780));
      const headlandFactor = Math.max(
        Math.exp(-((along + 1100) ** 2) / (2 * 380 * 380)),
        Math.exp(-((along - 1100) ** 2) / (2 * 380 * 380))
      );

      let h;
      if (signedShore <= 0) {
        const offshoreDist = -signedShore;
        const isShallowLagoon = region.id === 'venice';
        const nearShoreSlope = isIsland
          ? 0.085 * bayShelter + 0.145 * (1 - bayShelter)
          : 0.052 * bayShelter + 0.075 * (1 - bayShelter);
        const deepShelf = Math.max(0, offshoreDist - (isIsland ? 55 : 95)) * (isIsland ? 0.135 : 0.085);
        const baseDepth = isShallowLagoon
          ? -Math.min(26, 2.8 + offshoreDist * 0.022 + Math.max(0, offshoreDist - 900) * 0.024)
          : -Math.min(120, offshoreDist * nearShoreSlope + deepShelf);
        const channelDepth = -Math.min(isShallowLagoon ? 18 : 28, (isShallowLagoon ? 9.5 : 14.5) + offshoreDist * 0.02) * inChannel * coastalSmoothstep(-32, -135, signedShore);
        h = Math.max(-120, Math.min(baseDepth, channelDepth));
      } else if (isIsland) {
        // Steep volcanic island cone (Saba / Mount Scenery archetype):
        // sheer sea-cliffs rising directly from the surf, radial eroded volcanic ravines ("guts"), and central stratovolcano peak
        const coveShelter = bayShelter * coastalSmoothstep(280, -450, inland);
        const seaCliffScarp =
          (1 - coveShelter * 0.62) *
          (78 * coastalSmoothstep(0, 68, signedShore) + 64 * coastalSmoothstep(48, 195, signedShore));
        const radialMid = coastalSmoothstep(140, 680, islandDist);
        const thetaWarp =
          (coastalFbm2D(nx * 3.1 + 1.7, nz * 3.1 - 2.2, seed ^ 0x517cc1b7, 3) - 0.5) * 1.35 +
          (uber - 0.5) * 1.65;
        const radialRibs =
          Math.sin(islandTheta * 8 + thetaWarp) * 0.58 +
          Math.cos(islandTheta * 13 - thetaWarp * 1.2) * 0.42;
        const gutCarve =
          Math.max(-42, Math.min(58, radialRibs * 54)) *
          coastalSmoothstep(14, 280, signedShore) *
          radialMid;
        const smoothConeDist = Math.max(0, islandRadius + islandLobeDelta * radialMid - islandDist);
        const radialCone = Math.pow(coastalSmoothstep(0, islandRadius * 0.92, smoothConeDist), 1.12);
        const summitDome = Math.exp(-(islandDist * islandDist) / (2 * 590 * 590));
        const summitCrags =
          (coastalUberNoise2D(nx * 4.4 - 0.9, nz * 4.4 + 1.4, seed ^ 0x39a1d7f3, {
            octaves: 4,
            warp: 0.42,
            erosion: 1.6,
            sharpness: 0.58,
          }) - 0.42) *
          85 *
          coastalSmoothstep(40, 380, signedShore);
        const volcanoHeight =
          peak * (0.58 * radialCone * (0.48 + 0.52 * uber) + 0.46 * summitDome * (0.72 + 0.28 * uber)) +
          summitCrags +
          mesoDetail * 0.62 * coastalSmoothstep(10, 220, signedShore);
        const terraceMask =
          region.hasColonialPort !== false
            ? Math.exp(-(along * along) / (2 * 240 * 240)) *
              coastalSmoothstep(8, 52, signedShore) *
              coastalSmoothstep(290, 145, signedShore)
            : 0;
        const rawIsland = Math.max(0.35, seaCliffScarp + volcanoHeight + gutCarve);
        h = rawIsland * (1 - terraceMask * 0.65) + 3.4 * (terraceMask * 0.65);
      } else {
        // Foreshore beach zone (0..320m inland in the sheltered bay) transitions to coastal terrace and derivative-eroded mountains
        const beachRamp = Math.min(signedShore, 340) * (0.018 * bayShelter + 0.065 * (1 - bayShelter) + 0.16 * headlandFactor);
        const inlandRise = Math.max(0, signedShore - 300);
        const mountainFactor = coastalSmoothstep(80, 1950, inlandRise);
        const hillHeight = peak * mountainFactor * (0.32 + 0.68 * uber) + Math.max(0, mesoDetail) * mountainFactor * 0.38;
        // Port terrace flattening near the sheltered harbor shore (only for historical colonial ports)
        const terraceMask =
          region.hasColonialPort !== false
            ? Math.exp(-(along * along) / (2 * 320 * 320)) *
              coastalSmoothstep(8, 65, signedShore) *
              coastalSmoothstep(420, 210, signedShore)
            : 0;
        const rawLand = beachRamp + hillHeight;
        const terraced = rawLand * (1 - terraceMask * 0.72) + 3.4 * (terraceMask * 0.72);
        h = terraced * (1 - riverMask * 0.92) - 3.2 * riverMask;
      }

      heights[j * n + i] = Math.max(-120, Math.min(895, h));
    }
  }
  return heights;
}

export function computeCoastalShoreDistances(heights, n, span, shoreThreshold = 0.25) {
  const step = span / (n - 1);
  const diag = step * Math.SQRT2;
  const distLand = new Float32Array(n * n).fill(1e6);
  const distWater = new Float32Array(n * n).fill(1e6);
  for (let k = 0; k < n * n; k++) {
    if (heights[k] > shoreThreshold) distLand[k] = 0;
    else distWater[k] = 0;
  }
  const sweep = (arr) => {
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        let d = arr[k];
        if (i > 0) d = Math.min(d, arr[k - 1] + step);
        if (j > 0) d = Math.min(d, arr[k - n] + step);
        if (i > 0 && j > 0) d = Math.min(d, arr[k - n - 1] + diag);
        if (i < n - 1 && j > 0) d = Math.min(d, arr[k - n + 1] + diag);
        arr[k] = d;
      }
    }
    for (let j = n - 1; j >= 0; j--) {
      for (let i = n - 1; i >= 0; i--) {
        const k = j * n + i;
        let d = arr[k];
        if (i < n - 1) d = Math.min(d, arr[k + 1] + step);
        if (j < n - 1) d = Math.min(d, arr[k + n] + step);
        if (i < n - 1 && j < n - 1) d = Math.min(d, arr[k + n + 1] + diag);
        if (i > 0 && j < n - 1) d = Math.min(d, arr[k + n - 1] + diag);
        arr[k] = d;
      }
    }
  };
  sweep(distLand);
  sweep(distWater);
  return { distLand, distWater, step };
}

function sampleSatelliteEquirectangular(satelliteData, u, v) {
  if (!satelliteData?.rgba || !satelliteData.size) return null;
  const s = satelliteData.size;
  const px = Math.max(0, Math.min(s - 1, Math.floor(u * s)));
  const py = Math.max(0, Math.min(s - 1, Math.floor(v * s)));
  const k = (py * s + px) * 4;
  const r = satelliteData.rgba[k];
  const g = satelliteData.rgba[k + 1];
  const b = satelliteData.rgba[k + 2];
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  let localLuma = luma;
  if (satelliteData.lowLuma && satelliteData.lowSize) {
    const ls = satelliteData.lowSize;
    const lx = Math.max(0, Math.min(ls - 1, u * ls - 0.5));
    const ly = Math.max(0, Math.min(ls - 1, v * ls - 0.5));
    const x0 = Math.floor(lx), y0 = Math.floor(ly);
    const x1 = Math.min(ls - 1, x0 + 1), y1 = Math.min(ls - 1, y0 + 1);
    const ax = lx - x0, ay = ly - y0;
    const l00 = satelliteData.lowLuma[y0 * ls + x0], l10 = satelliteData.lowLuma[y0 * ls + x1];
    const l01 = satelliteData.lowLuma[y1 * ls + x0], l11 = satelliteData.lowLuma[y1 * ls + x1];
    localLuma = (l00 * (1 - ax) + l10 * ax) * (1 - ay) + (l01 * (1 - ax) + l11 * ax) * ay;
  }
  const exG = (2 * g) / Math.max(1, r + b);
  const rawGreen = g > b ? Math.max(0, Math.min(1, (exG - 1.00) * 2.15)) : 0;
  // Deep closed-canopy tropical forest often has dark emerald shadow reflectance
  const shadowCanopy =
    g >= r * 0.94 && g > b * 1.05 && luma >= 15 && luma <= 118
      ? coastalSmoothstep(0.94, 1.15, g / Math.max(1, r)) * 0.78
      : 0;
  const greenness = Math.max(rawGreen, shadowCanopy);
  // Warm, high-luminance foreshore beach sand chromaticity (R >= G > B, low greenness)
  const sandChroma =
    r >= g * 0.88 && g >= b * 1.02 && luma >= 86
      ? coastalSmoothstep(86, 152, luma) *
        coastalSmoothstep(0.28, 0.04, greenness) *
        coastalSmoothstep(0.96, 1.18, (r + g) / Math.max(1, 2 * b))
      : 0;
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const chroma = (maxC - minC) / Math.max(1, maxC);
  // Exposed coastal bedrock, granite headlands, pink/grey Acadia ledges & dark wet basalt/slate
  // (low vegetation greenness, low warm-sand saturation, distinct from blue open ocean water)
  const notWater = r >= b * 0.86 || luma > 78;
  const rockChroma =
    notWater && greenness < 0.26 && luma >= 24 && luma <= 188
      ? coastalSmoothstep(0.26, 0.04, greenness) *
        coastalSmoothstep(0.38, 0.14, chroma) *
        coastalSmoothstep(0.55, 0.15, sandChroma) *
        coastalSmoothstep(24, 50, luma) *
        coastalSmoothstep(190, 148, luma)
      : 0;
  // Unmistakable open ocean / deep bay satellite water (strong red absorption -> B > R + 6, dark luma;
  // never matches dark evergreen spruce/pine where B <= R + 2 or grey coastal granite where |B - R| <= 5).
  const isOpenWater =
    luma < 84 &&
    r < 64 &&
    g < 96 &&
    b > r + 6 &&
    b >= g * 0.86;
  // Modern urban concrete/asphalt/roof detection on non-vegetated inland pixels (never open ocean water!)
  const isUrban =
    !isOpenWater &&
    greenness < 0.14 &&
    (chroma < 0.25 || b >= g * 0.96 || (minC > 114 && maxC - minC < 52) || (r > g * 1.22 && luma > 96));
  return { r, g, b, luma, localLuma, greenness, sandChroma, rockChroma, isUrban, isOpenWater };
}

function coastalSampleClamped(heights, x, z, region) {
  const half = region.span * 0.5 - 1e-3;
  const cx = Math.max(region.x - half, Math.min(region.x + half, x));
  const cz = Math.max(region.z - half, Math.min(region.z + half, z));
  return terrainSample(heights, cx, cz, region);
}

// Classify any world coordinate or region into its physical coastal geomorphic province
// (following USGS / Global Coastal Morphodynamics & Luijendijk et al. 2018 Global Sandy Shores):
// - 'barrier-strandplain': wave-dominated sandy barrier islands, spits & strandplains (e.g. Huelva/Arenas Gordas,
//   Veracruz, Outer Banks/Carolina Capes, Florida Atlantic/Gulf barriers, Cape Cod & Saco Bay outwash spits)
// - 'carbonate-strand': tropical carbonate platforms, keys & ooid shoals (e.g. Bahamas/Guanahaní, Yucatán, Port Royal spit)
// - 'tropical-mixed': trade-wind mixed sandy bays, coral headlands & mangrove lagoons (e.g. Cartagena, Santo Domingo, Havana)
// - 'estuarine-riverine': drowned-river estuaries, tidal rivers & mud-bank deltas (e.g. Jamestown/James River, Lisbon, Seville, Hudson)
// - 'glaciated-rocky': glacially scoured crystalline/drumlin ledges & spruce shores (e.g. Gulf of Maine/Wabanaki, Boston, Quebec)
// - 'volcanic-steep': steep volcanic island cones & talus cliffs (e.g. Saba, Lesser Antilles arc, Azores/Madeira)
export function resolveGeographicCoastalProvince(regionSpec = {}) {
  const id = String(regionSpec?.id || '').toLowerCase();
  const arch = String(regionSpec?.coastalArchetype || '').toLowerCase();
  const lat = Number.isFinite(regionSpec?.latitude) ? regionSpec.latitude : 18.0;
  const lon = Number.isFinite(regionSpec?.longitude) ? regionSpec.longitude : -70.0;

  if (
    id === 'saba' ||
    arch === 'volcanic-headland' ||
    (lat >= 12.0 && lat <= 18.2 && lon >= -63.6 && lon <= -60.8) ||
    (lat >= 27.5 && lat <= 39.8 && lon >= -31.5 && lon <= -13.0)
  ) {
    return {
      province: 'volcanic-steep',
      sandSupply: 0.14,
      maxBermElev: 1.65,
      maxInlandM: 20,
      maxSlope: 0.12,
      prefersOpenWave: true,
    };
  }

  if (
    id === 'jamestown' ||
    id === 'seville' ||
    id === 'lisbon' ||
    id === 'new-amsterdam' ||
    id === 'maracaibo' ||
    id === 'belen' ||
    id === 'quebec' ||
    arch === 'river-estuary' ||
    arch === 'tidal-basin' ||
    (lat >= 36.85 && lat <= 39.6 && lon >= -77.6 && lon <= -75.8) ||
    (lat >= 38.8 && lat <= 41.15 && lon >= -75.6 && lon <= -73.7) ||
    (lat >= 46.5 && lat <= 49.5 && lon >= -72.5 && lon <= -67.0) ||
    (lat >= 0.0 && lat <= 10.2 && lon >= -62.5 && lon <= -50.0)
  ) {
    return {
      province: 'estuarine-riverine',
      sandSupply: 0.16,
      maxBermElev: 1.45,
      maxInlandM: 22,
      maxSlope: 0.11,
      prefersOpenWave: false,
    };
  }

  // Glacial outwash barrier spits (Cape Cod / Nantucket Sound & Saco Bay / Old Orchard Beach)
  const isGlacialOutwashSpit =
    (lat >= 41.2 && lat <= 42.15 && lon >= -71.0 && lon <= -69.8) ||
    (lat >= 43.42 && lat <= 43.58 && lon >= -70.45 && lon <= -70.30);

  if (
    !isGlacialOutwashSpit &&
    (arch === 'fjord-cliff' ||
      (lat >= 42.15 && lon >= -71.5 && lon <= -52.0) ||
      Math.abs(lat) >= 48.0 ||
      (lat >= 41.8 && lat <= 43.8 && lon >= -9.5 && lon <= -7.0))
  ) {
    return {
      province: 'glaciated-rocky',
      sandSupply: 0.20,
      maxBermElev: 1.75,
      maxInlandM: 24,
      maxSlope: 0.12,
      prefersOpenWave: true,
    };
  }

  if (
    id === 'palos-huelva' ||
    id === 'veracruz' ||
    arch === 'barrier-lagoon' ||
    isGlacialOutwashSpit ||
    (lat >= 36.4 && lat <= 37.5 && lon >= -7.6 && lon <= -5.8) ||
    (lat >= 18.0 && lat <= 30.6 && lon >= -98.0 && lon <= -81.5) ||
    (lat >= 25.8 && lat <= 36.85 && lon >= -81.8 && lon <= -75.0)
  ) {
    return {
      province: 'barrier-strandplain',
      sandSupply: 0.88,
      maxBermElev: 3.1,
      maxInlandM: 58,
      maxSlope: 0.19,
      prefersOpenWave: true,
    };
  }

  if (
    id === 'port-royal' ||
    id === 'guanahani' ||
    id === 'nassau' ||
    arch === 'atoll-lagoon' ||
    (lat >= 20.5 && lat <= 27.5 && lon >= -82.0 && lon <= -70.5) ||
    (lat >= 19.5 && lat <= 21.8 && lon >= -91.0 && lon <= -86.4)
  ) {
    return {
      province: 'carbonate-strand',
      sandSupply: 0.85,
      maxBermElev: 2.9,
      maxInlandM: 52,
      maxSlope: 0.19,
      prefersOpenWave: true,
    };
  }

  return {
    province: 'tropical-mixed',
    sandSupply: 0.64,
    maxBermElev: 2.6,
    maxInlandM: 44,
    maxSlope: 0.17,
    prefersOpenWave: true,
  };
}

// Evaluates beach sand deposition factor in [0, 1] from:
// 1) Real satellite Earth observation spectral sand vs. vegetation (`sat.sandChroma`, `sat.greenness`)
// 2) Geographic coastal geomorphic province (`resolveGeographicCoastalProvince(region)`)
// 3) Natural pre-pad DEM foreshore slope, backshore bluff rise, and offshore wave exposure (`heightsGrid`)
// 4) Suppression of graded terrestrial building pads (`portPlacement`) so flattened structure pads never turn into sand circles
function evaluateGeographicBeachFactor(
  region,
  heightsGrid,
  x,
  z,
  h,
  slope,
  sx,
  sz,
  inlandM,
  sat = null,
  portPlacement = null,
  gridStep = 12.5
) {
  if (portPlacement && h > 0.95 && !portClearanceEnvelope(portPlacement, x, z, 14)) {
    return 0;
  }
  const prov = resolveGeographicCoastalProvince(region);
  const effectiveMaxInland = Math.max(prov.maxInlandM * 1.65, gridStep * 2.25);
  const effectiveMaxBerm = prov.maxBermElev + 1.2 + Math.max(0, (gridStep - 16) * 0.075);
  if (inlandM > effectiveMaxInland || h > effectiveMaxBerm) {
    return 0;
  }

  let seawardDepth = 3.5;
  let backshoreRise = 1.5;
  if (heightsGrid) {
    const seaProbe1 = Math.max(65, gridStep * 1.4);
    const seaProbe2 = Math.max(135, gridStep * 2.7);
    if (slope > 1e-4) {
      const ux = -sx / slope;
      const uz = -sz / slope;
      const hSea65 = coastalSampleClamped(heightsGrid, x + ux * seaProbe1, z + uz * seaProbe1, region);
      const hSea135 = coastalSampleClamped(heightsGrid, x + ux * seaProbe2, z + uz * seaProbe2, region);
      seawardDepth = Math.max(0, -Math.min(hSea65, hSea135));
      const hBack28 = coastalSampleClamped(heightsGrid, x - ux * 28, z - uz * 28, region);
      backshoreRise = Math.max(0, hBack28 - h);
    } else {
      const hE = coastalSampleClamped(heightsGrid, x + seaProbe1, z, region);
      const hW = coastalSampleClamped(heightsGrid, x - seaProbe1, z, region);
      const hN = coastalSampleClamped(heightsGrid, x, z + seaProbe1, region);
      const hS = coastalSampleClamped(heightsGrid, x, z - seaProbe1, region);
      seawardDepth = Math.max(0, -Math.min(hE, hW, hN, hS));
      backshoreRise = Math.max(0, Math.max(hE, hW, hN, hS) - h);
    }
  }

  const waveExposure = prov.prefersOpenWave
    ? coastalSmoothstep(0.8, 5.5, seawardDepth)
    : coastalSmoothstep(0.3, 3.2, seawardDepth) * 0.65;
  const bluffSuppression = coastalSmoothstep(8.5, 2.6, backshoreRise);
  const seed = ((region?.vegetationSeed ?? 47231) ^ 0x6c8e9cf5) >>> 0;
  const rx = x - (region?.x ?? 0);
  const rz = z - (region?.z ?? 0);
  // Broad ~950m littoral drift sediment cell (rather than narrow cove pockets)
  const littoralDrift = coastalFbm2D(rx * 0.00105 + 1.7, rz * 0.00105 - 2.3, seed, 2) - 0.48;
  const rawGeo = prov.sandSupply * (0.50 + 0.50 * waveExposure) * bluffSuppression + littoralDrift * 0.34;
  let beachFactor = coastalSmoothstep(0.36, 0.58, rawGeo);

  if (sat) {
    if (!sat.isUrban && sat.sandChroma > 0.30) {
      beachFactor = Math.max(beachFactor, coastalSmoothstep(0.28, 0.68, sat.sandChroma));
    }
    if (sat.greenness > 0.24) {
      beachFactor *= coastalSmoothstep(0.66, 0.18, sat.greenness);
    }
  }
  return beachFactor;
}

export function synthesizeCoastalBeaches(
  regionSpec,
  heights,
  satelliteData = null,
  shoreDist = null,
  { rawHeights = null, portPlacement = null } = {}
) {
  const region = resolveGlobalCoastalRegion(regionSpec);
  const prov = resolveGeographicCoastalProvince(region);
  const geology = region.geology ?? estimateGlobalGeologyProfile(region);
  const tideEnv = regionalTideEnvelope(region?.lat ?? 0, region?.lon ?? 0);
  const swashLoM = Math.min(-1.2, tideEnv.springLowWaterM - 0.35);
  const swashHiM = Math.max(1.35, tideEnv.springHighWaterM + 0.45);
  const swashMidM = (swashLoM + swashHiM) * 0.5;
  const swashHalfM = Math.max(1.35, (swashHiM - swashLoM) * 0.5);
  const drySandLoM = Math.max(0.4, tideEnv.springHighWaterM * 0.35);
  const naturalHeights = rawHeights ?? heights;
  const m = region.biomeSize;
  const n = region.size;
  const span = region.span;
  const distInfo = shoreDist ?? computeCoastalShoreDistances(heights, n, span, 0.25);
  const { distWater, step } = distInfo;
  const swashMask = new Uint8Array(m * m);
  const drySandMask = new Uint8Array(m * m);
  const rockyShoreMask = new Uint8Array(m * m);
  let beachCellCount = 0;
  const cells = [];
  const baseBeachInland = Math.max(prov.maxInlandM, step * 2.15);
  const satWideBeachInland = Math.max(prov.maxInlandM * 1.45, step * 2.55);
  const maxSwashInland = Math.max(36, step * 1.45);
  const maxRockInland = Math.max(58, step * 2.55);
  const coarseBermBoost = Math.max(0, (step - 16) * 0.075);
  const provRockFallback =
    prov.province === 'glaciated-rocky'
      ? 0.86
      : prov.province === 'volcanic-steep'
        ? 0.88
        : prov.province === 'barrier-strandplain'
          ? 0.04
          : 0.26;
  // Live global geology (Macrostrat v2 + global LGM glaciation) governs headland bedrock exposure directly:
  // exposed granite/gneiss/schist/basalt/chalk headlands stay boldly rocky while thick glacial outwash & alluvial
  // basins (Cape Cod, Mississippi Delta, Kyoto alluvium) stay sandy/silty.
  const geoRockBase =
    geology.source === 'macrostrat-v2'
      ? geology.rockHeadlandBias
      : Math.max(geology.rockHeadlandBias * 0.95, provRockFallback);
  const rockSeed = ((region?.vegetationSeed ?? 47231) ^ 0x4a2f7b19) >>> 0;

  for (let j = 0; j < m; j++) {
    const v = (j + 0.5) / m;
    const z = region.z + (v - 0.5) * span;
    const gj = Math.min(n - 1, Math.max(0, Math.round(v * (n - 1))));
    for (let i = 0; i < m; i++) {
      const u = (i + 0.5) / m;
      const x = region.x + (u - 0.5) * span;
      const gi = Math.min(n - 1, Math.max(0, Math.round(u * (n - 1))));
      const inlandM = distWater[gj * n + gi];
      const h = coastalSampleClamped(naturalHeights, x, z, region);
      const sx =
        (coastalSampleClamped(naturalHeights, x + 8, z, region) -
          coastalSampleClamped(naturalHeights, x - 8, z, region)) /
        16;
      const sz =
        (coastalSampleClamped(naturalHeights, x, z + 8, region) -
          coastalSampleClamped(naturalHeights, x, z - 8, region)) /
        16;
      const slope = Math.hypot(sx, sz);
      const idx = j * m + i;
      const sat = sampleSatelliteEquirectangular(satelliteData, u, v);
      const geoWeight = evaluateGeographicBeachFactor(
        region,
        naturalHeights,
        x,
        z,
        h,
        slope,
        sx,
        sz,
        inlandM,
        sat,
        portPlacement,
        step
      );

      // Rocky headland, glacially scoured granite ledge, full sea-cliff & satellite bare-rock extrapolation mask
      // (compensates for 16-30m DEM smoothing of coastal rock ledges on Maine/Scotland/Nordic/chalk/volcanic shores).
      const onRockPad = Boolean(portPlacement && h > 0.95 && !portClearanceEnvelope(portPlacement, x, z, 14));
      const isSeaCliffFace = slope >= 0.24 && h >= -2.5 && h <= 185.0 && inlandM <= 190.0;
      if (!onRockPad && ((h >= -7.5 && h <= 14.0 && inlandM <= maxRockInland) || isSeaCliffFace)) {
        const rx = x - (region?.x ?? 0);
        const rz = z - (region?.z ?? 0);
        const ledgeNoise = coastalFbm2D(rx * 0.0038 + 4.1, rz * 0.0038 - 2.9, rockSeed, 3);
        const shoreProximity = coastalSmoothstep(maxRockInland, 8, inlandM);
        const elevBand = coastalSmoothstep(-7.5, -2.5, h) * coastalSmoothstep(14.0, 2.8, h);
        const minRockSlope = geoRockBase > 0.6 ? 0.035 : 0.14;
        const slopeRock = coastalSmoothstep(minRockSlope, minRockSlope + 0.16, slope);
        // Seaward headland convexity: exposed ledges where adjacent terrain drops rapidly to deeper sea
        const outX = slope > 1e-4 ? -sx / slope : 0;
        const outZ = slope > 1e-4 ? -sz / slope : 0;
        const hOff = slope > 1e-4 ? coastalSampleClamped(naturalHeights, x + outX * 36, z + outZ * 36, region) : h;
        const headlandExp = coastalSmoothstep(-0.3, -3.6, hOff);
        let rocky =
          geoRockBase *
          (0.50 + 0.50 * Math.max(slopeRock, headlandExp * 0.85)) *
          (0.80 + 0.30 * ledgeNoise) *
          shoreProximity *
          elevBand;
        // Steep coastal cliffs & bluffs carry exposed bedrock ALL THE WAY UP the cliff face (Dover chalk, Scottish gneiss, basalt cliffs!)
        const cliffProx = coastalSmoothstep(190.0, 24.0, inlandM);
        const cliffRock = coastalSmoothstep(0.24, 0.48, slope) * cliffProx * (geoRockBase > 0.12 ? 0.98 : 0.48);
        rocky = Math.max(rocky, cliffRock);
        // Real satellite Earth-observation bare rock extrapolation boosts rocky headlands directly
        if (sat && sat.rockChroma > 0.18) {
          rocky = Math.max(rocky, coastalSmoothstep(0.18, 0.62, sat.rockChroma) * shoreProximity * elevBand);
        }
        // Genuine pocket sandy beaches suppress bedrock outcrops cleanly (leaving Sand Beach, Cape Cod etc. sandy!)
        const sandSuppressGain = Math.max(0.40, Math.min(0.96, (geoRockBase > 0.65 ? 0.56 : 0.90) + geology.sandSupplyBias * 0.45));
        const sandSuppress = geoWeight * coastalSmoothstep(0.16, 0.05, slope) * sandSuppressGain;
        rocky *= Math.max(0, 1 - sandSuppress);
        // Preserve thick green inland forest above the splash zone unless steep sea cliff or satellite-bare
        if (sat && sat.greenness > 0.38 && h > 2.4 && slope < 0.28) {
          rocky *= coastalSmoothstep(0.68, 0.30, sat.greenness);
        }
        rockyShoreMask[idx] = Math.max(0, Math.min(255, Math.round(rocky * 255)));
      }

      if (geoWeight <= 0.02) continue;
      // Suppress beach sand/swash masks cleanly where solid bedrock headland dominates (eliminates orange sand bleeding across rocky Maine/Scottish ledges!)
      const rockMaskVal = rockyShoreMask[idx] / 255;
      const rockSuppress = 1 - coastalSmoothstep(0.24, 0.58, rockMaskVal);
      if (rockSuppress <= 0.02) continue;
      const effGeoWeight = geoWeight * rockSuppress;
      const maxBeachInland = sat && !sat.isUrban && sat.sandChroma > 0.35 ? satWideBeachInland : baseBeachInland;
      const maxBerm =
        (sat && !sat.isUrban && sat.sandChroma > 0.35 ? prov.maxBermElev + 1.1 : prov.maxBermElev) + coarseBermBoost + Math.max(0, tideEnv.springHighWaterM - 0.9);

      // Intertidal wet-sand swash zone spanning regional spring low to spring high water along low-gradient foreshores
      if (h >= swashLoM && h <= swashHiM && slope < prov.maxSlope + 0.02 && inlandM <= maxSwashInland) {
        const swash = Math.round(
          255 *
            effGeoWeight *
            Math.max(0, 1 - Math.abs(h - swashMidM) / swashHalfM) *
            Math.max(0, 1 - slope / (prov.maxSlope + 0.02)) *
            coastalSmoothstep(maxSwashInland, maxSwashInland * 0.32, inlandM)
        );
        swashMask[idx] = Math.max(0, Math.min(255, swash));
      }
      // Dry-sand foreshore & berm above tidal wash with natural gentle slope
      if (h >= drySandLoM && h <= maxBerm && slope < prov.maxSlope && inlandM <= maxBeachInland) {
        const shoreFade = coastalSmoothstep(maxBeachInland, maxBeachInland * 0.34, inlandM);
        const sand = Math.round(
          255 *
            effGeoWeight *
            coastalSmoothstep(maxBerm, Math.min(1.05, maxBerm * 0.45), h) *
            Math.max(0, 1 - slope / prov.maxSlope) *
            shoreFade
        );
        drySandMask[idx] = Math.max(0, Math.min(255, sand));
      }
      if (swashMask[idx] >= 48 || drySandMask[idx] >= 48) {
        beachCellCount++;
        if (cells.length < 64 && drySandMask[idx] >= 120) {
          cells.push({ x, z, elevation: h, slope, swash: swashMask[idx], drySand: drySandMask[idx] });
        }
      }
    }
  }

  return {
    swashMask,
    drySandMask,
    rockyShoreMask,
    bermElevation: prov.maxBermElev,
    province: prov.province,
    beachCellCount,
    beachCoverageRatio: beachCellCount / (m * m),
    cells,
  };
}

// Where a ship lies to send her people ashore. A line reaches 36 m (MOORING_LINE_REACH_M in boarding-docking.js) to
// whatever that file's findNearestPier will take one to, and createCoastalViews starts a 20 m caravel here, which
// safeLandfallStart moves off, out of reach, if any of her swinging room is shoaler than 3.1 m. No coast is straight,
// so a berth measured off the shoreline can be neither. It is found from the moles of the waterfront as they stand
// (`piers`: js/board-waterfront.js records): the wanted place if she floats there with a line ashore, else the nearest
// water by a mole where she does, and failing that the nearest that can be dredged for her. Mud is dredged; land never.
const DOCK_BERTH_SWING_M = 22;
const DOCK_BERTH_WATER_M = 3.8;
const DOCK_BERTH_DREDGED_M = 4.8;
const DOCK_BERTH_NEAREST_M = 12;
const DOCK_BERTH_FURTHEST_M = 30;
export function settleDockBerth(heights, region, piers, wanted) {
  if (!piers?.length) return { x: wanted.x, z: wanted.z };
  const n = region.size, span = region.span, cell = span / (n - 1), keep = span * 0.42;
  const lineTo = (x, z) => {
    let nearest = Infinity;
    for (const pier of piers) {
      const c = Math.cos(pier.yaw ?? 0), s = Math.sin(pier.yaw ?? 0), dx = x - pier.x, dz = z - pier.z;
      const lx = dx * c - dz * s, lz = dx * s + dz * c, hw = (pier.width ?? 0) * 0.5, hl = (pier.length ?? 0) * 0.5;
      nearest = Math.min(nearest, Math.hypot(lx - Math.max(-hw, Math.min(hw, lx)), lz - Math.max(-hl, Math.min(hl, lz))));
    }
    return nearest;
  };
  const shoalest = (x, z) => {
    let top = terrainSample(heights, x, z, region);
    for (const [radius, count] of [[DOCK_BERTH_SWING_M, 16], [DOCK_BERTH_SWING_M * 0.5, 8]]) {
      for (let k = 0; k < count && top <= -DOCK_BERTH_WATER_M; k++) {
        const turn = (k / count) * 2 * Math.PI;
        top = Math.max(top, terrainSample(heights, x + Math.cos(turn) * radius, z + Math.sin(turn) * radius, region));
      }
    }
    return top;
  };
  const inWaters = (x, z) => Math.abs(x - region.x) <= keep && Math.abs(z - region.z) <= keep;
  if (inWaters(wanted.x, wanted.z) && lineTo(wanted.x, wanted.z) <= DOCK_BERTH_FURTHEST_M && shoalest(wanted.x, wanted.z) <= -DOCK_BERTH_WATER_M) {
    return { x: wanted.x, z: wanted.z };
  }
  // Every height her swinging room is read from: none of it may be land if the berth is to be dredged.
  const dredgeReach = DOCK_BERTH_SWING_M + cell * 1.5;
  const cellsWithin = (x, z, radius, visit) => {
    const i0 = Math.max(0, Math.floor(((x - radius - region.x) / span + 0.5) * (n - 1))), i1 = Math.min(n - 1, Math.ceil(((x + radius - region.x) / span + 0.5) * (n - 1)));
    const j0 = Math.max(0, Math.floor(((z - radius - region.z) / span + 0.5) * (n - 1))), j1 = Math.min(n - 1, Math.ceil(((z + radius - region.z) / span + 0.5) * (n - 1)));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = Math.hypot(region.x + (i / (n - 1) - 0.5) * span - x, region.z + (j / (n - 1) - 0.5) * span - z);
      if (d <= radius && visit(j * n + i, d) === false) return false;
    }
    return true;
  };
  let afloat = null, inMud = null;
  for (const pier of piers) {
    const c = Math.cos(pier.yaw ?? 0), s = Math.sin(pier.yaw ?? 0);
    const hw = (pier.width ?? 0) * 0.5 + DOCK_BERTH_FURTHEST_M, hl = (pier.length ?? 0) * 0.5 + DOCK_BERTH_FURTHEST_M;
    for (let lz = -hl; lz <= hl; lz += 4) for (let lx = -hw; lx <= hw; lx += 4) {
      const x = pier.x + lx * c + lz * s, z = pier.z - lx * s + lz * c;
      if (!inWaters(x, z)) continue;
      const off = Math.hypot(x - wanted.x, z - wanted.z);
      if (afloat && off >= afloat.off) continue;
      const line = lineTo(x, z);
      if (line < DOCK_BERTH_NEAREST_M || line > DOCK_BERTH_FURTHEST_M) continue;
      if (shoalest(x, z) <= -DOCK_BERTH_WATER_M) afloat = { x, z, off };
      else if (!afloat && (!inMud || off < inMud.off) && cellsWithin(x, z, dredgeReach, (k) => heights[k] <= 0.25)) inMud = { x, z, off };
    }
  }
  if (afloat) return { x: afloat.x, z: afloat.z };
  if (!inMud) {
    const berthHeading = (((region.shoreBearing ?? 112) - 108) % 360 + 360) % 360;
    const dockCaravel = { length: 20, beam: 6, hydrodynamics: { draft: 2.1 } };
    let bestCaravel = null;
    for (const pier of piers) {
      const c = Math.cos(pier.yaw ?? 0), s = Math.sin(pier.yaw ?? 0);
      const hw = (pier.width ?? 0) * 0.5 + 34, hl = (pier.length ?? 0) * 0.5 + 34;
      for (let lz = -hl; lz <= hl; lz += 4) for (let lx = -hw; lx <= hw; lx += 4) {
        const x = pier.x + lx * c + lz * s, z = pier.z - lx * s + lz * c;
        if (!inWaters(x, z)) continue;
        const line = lineTo(x, z);
        if (line < 8 || line > 34) continue;
        const off = Math.hypot(x - wanted.x, z - wanted.z);
        if (bestCaravel && off >= bestCaravel.off) continue;
        if (-terrainSample(heights, x, z, region) < 3.2) continue;
        const check = safeLandfallStart(heights, { x, z, heading: berthHeading }, dockCaravel, region);
        if (!check.moved) bestCaravel = { x, z, off };
      }
    }
    if (bestCaravel) return { x: bestCaravel.x, z: bestCaravel.z };
    return { x: wanted.x, z: wanted.z };
  }
  const pierRoots = piers.map((p) => {
    const hl = (p.length ?? 0) * 0.5;
    return [p.x + Math.sin(p.yaw ?? 0) * hl, p.z + Math.cos(p.yaw ?? 0) * hl];
  });
  cellsWithin(inMud.x, inMud.z, dredgeReach + cell * 3, (k, d) => {
    if (heights[k] > 0.25) return;
    const cx = region.x + ((k % n) / (n - 1) - 0.5) * span, cz = region.z + (Math.floor(k / n) / (n - 1) - 0.5) * span;
    for (const [rx, rz] of pierRoots) if (Math.hypot(cx - rx, cz - rz) < Math.max(12, cell * 0.75)) return;
    const ease = coastalSmoothstep(dredgeReach + cell * 3, dredgeReach, d);
    heights[k] = Math.min(heights[k], -DOCK_BERTH_DREDGED_M * ease);
  });
  return { x: inMud.x, z: inMud.z };
}

// Where a port meets its water, read from its ground: the shore its town looks onto (`center`), the water a ship lies
// off it (`berth`) and alongside it (`dockBerth`, settled on the waterfront's moles once its board has laid them:
// dressProceduralCoastalPack), the harbour's geography, and the berth's dredged channel. It builds nothing: the town,
// its works and its waterfront are its board's (js/old-world-board.js, js/board-waterfront.js).
export function placeCoastalPort(regionSpec, heights, { coastIsReal = false } = {}) {
  const region = resolveGlobalCoastalRegion(regionSpec);
  const recordedPortId = region.colonyGrowth?.portId ?? region.id;
  const allowColonialPort = region.hasColonialPort !== false;
  const simYear = region.year ?? region.era ?? 1550;
  const nearOldWorldCity = oldWorldCityNear(region.latitude, region.longitude);
  // A town on this ground is its board's (js/old-world.js): an Old World city, a town of the peoples of the Americas,
  // or a town Spain or Portugal planted (js/colonial-towns.js).
  const heldBoardTown = boardTownHeld(region);
  const oldWorldPop = nearOldWorldCity ? oldWorldPeople(nearOldWorldCity, simYear) : 0;
  const isDerivedMetropolePort = Boolean(allowColonialPort && (oldWorldPop >= 18000 || (region.colonyGrowth?.population ?? 0) >= 18000));
  const metropoleScale = isDerivedMetropolePort ? Math.min(1, Math.max(0.5, (oldWorldPop || region.colonyGrowth?.population || 30000) / 85000)) : 0;
  const scaleFactor = Math.min(1, region.span / 4096);
  // Ground whose only water is a river (js/river-water.js) is looked across at a river's width, not the sea's.
  let wetCells = 0;
  for (let k = 0; k < heights.length; k++) if (heights[k] <= 0.25) wetCells++;
  const probeOffshoreM = wetCells < 0.06 * heights.length ? 24 : Math.max(24, 72 * scaleFactor);
  const probeInlandM = Math.max(18, 48 * scaleFactor);

  // Scan the coast for where the shoreline (h ~ 0) meets navigable harbour water offshore and buildable land inland,
  // nearest the town: the fort a town grew inside stands where the record says it stood; any other town on its board's
  // site (js/old-world.js boardTownHeld). A port is on its town's shore, never across the water from it.
  let bestShoreAlong = 0;
  let bestShoreInland = 0;
  let bestScore = -Infinity;
  const heldByRecord = coastIsReal ? fortRecordsFor(recordedPortId, 1800).forts.find((record) => record.encloses) : null;
  const monumentalHint = region.id === 'giza-nile' ? worldFromCoastalFrame(region, -85, 340) : null;
  const townHint = monumentalHint
    ? monumentalHint
    : heldByRecord ? worldOfPosition(region, heldByRecord.lat, heldByRecord.lon)
    : heldBoardTown ? worldOfPosition(region, heldBoardTown.latitude, heldBoardTown.longitude) : null;
  const probePoint = (alongProbe, inland) => {
    const p = worldFromCoastalFrame(region, alongProbe, inland);
    const h = terrainSample(heights, p.x, p.z, region);
    const offshoreP = worldFromCoastalFrame(region, alongProbe, inland - probeOffshoreM);
    const offshoreH = terrainSample(heights, offshoreP.x, offshoreP.z, region);
    const offshoreMidP = worldFromCoastalFrame(region, alongProbe, inland - probeOffshoreM * 2.2);
    const offshoreMidH = terrainSample(heights, offshoreMidP.x, offshoreMidP.z, region);
    const offshoreFarP = worldFromCoastalFrame(region, alongProbe, inland - probeOffshoreM * 3.8);
    const offshoreFarH = terrainSample(heights, offshoreFarP.x, offshoreFarP.z, region);
    const inlandP = worldFromCoastalFrame(region, alongProbe, inland + probeInlandM);
    const inlandH = terrainSample(heights, inlandP.x, inlandP.z, region);
    if (
      h >= -1.2 &&
      h <= 2.8 &&
      offshoreH <= -0.55 &&
      offshoreMidH <= -1.35 &&
      offshoreFarH <= -2.1 &&
      inlandH >= 0.45 &&
      inlandH <= 38
    ) {
      const clusterDistPenalty = Math.abs(inland) * 0.001 + Math.abs(alongProbe) * 0.004;
      const hintPenalty = townHint ? Math.hypot(p.x - townHint.x, p.z - townHint.z) * 0.03 : 0;
      const score = -Math.abs(h - 0.5) * 4 + Math.min(12, -offshoreFarH) - clusterDistPenalty - hintPenalty;
      if (score > bestScore) {
        bestScore = score;
        bestShoreAlong = alongProbe;
        bestShoreInland = inland;
      }
    }
  };
  if (townHint) {
    const hinted = coastalFrame(region, townHint.x, townHint.z);
    for (let dAlong = -900; dAlong <= 900; dAlong += 24) {
      for (let dInland = -900; dInland <= 900; dInland += 24) probePoint(hinted.along + dAlong, hinted.inland + dInland);
    }
  }
  for (const alongProbe of [0, -120, 120, -240, 240, -380, 380]) {
    if (townHint && bestScore > -Infinity) break;
    for (let inland = -1200; inland <= 800; inland += 16) {
      probePoint(alongProbe * scaleFactor, inland * scaleFactor);
    }
    if (bestScore > -Infinity && alongProbe === 0) break;
  }
  // If real-world DEM shoreline lies outside the default synthetic bay window, scan wider coastal frame
  if (bestScore === -Infinity) {
    const halfSpan = region.span * 0.44;
    const stepScan = Math.max(12, Math.round(region.span / 96));
    for (let alongProbe = -halfSpan; alongProbe <= halfSpan; alongProbe += stepScan) {
      for (let inland = -halfSpan; inland <= halfSpan; inland += stepScan) {
        probePoint(alongProbe, inland);
      }
    }
  }
  // Ultimate fallback: scan heightfield cells directly for any true coastline oriented with water in -shoreBearing
  if (bestScore === -Infinity) {
    const n = region.size;
    const span = region.span;
    const targetX = townHint?.x ?? region.x;
    const targetZ = townHint?.z ?? region.z;
    for (const requireBearingOrientation of [true, false]) {
      for (let j = 4; j < n - 4; j += 2) {
        const wz = region.z + (j / (n - 1) - 0.5) * span;
        for (let i = 4; i < n - 4; i += 2) {
          const h = heights[j * n + i];
          if (h < -0.8 || h > 2.2) continue;
          const hN = heights[Math.max(0, j - 3) * n + i];
          const hS = heights[Math.min(n - 1, j + 3) * n + i];
          const hW = heights[j * n + Math.max(0, i - 3)];
          const hE = heights[j * n + Math.min(n - 1, i + 3)];
          const minNeighbor = Math.min(hN, hS, hW, hE);
          const maxNeighbor = Math.max(hN, hS, hW, hE);
          if (minNeighbor <= -0.9 && maxNeighbor >= 0.8) {
            const wx = region.x + (i / (n - 1) - 0.5) * span;
            const cf = coastalFrame(region, wx, wz);
            if (requireBearingOrientation) {
              const offP = worldFromCoastalFrame(region, cf.along, cf.inland - probeOffshoreM * 1.6);
              const inP = worldFromCoastalFrame(region, cf.along, cf.inland + probeInlandM);
              if (
                terrainSample(heights, offP.x, offP.z, region) > -0.45 ||
                terrainSample(heights, inP.x, inP.z, region) < 0.25
              ) {
                continue;
              }
            }
            const distPenalty = Math.hypot(wx - targetX, wz - targetZ) * 0.02;
            const score = -minNeighbor - distPenalty;
            if (score > bestScore) {
              bestScore = score;
              bestShoreAlong = cf.along;
              bestShoreInland = cf.inland;
            }
          }
        }
      }
      if (bestScore > -Infinity) break;
    }
  }

  // A channel the elevation data has lost is opened now, so that the town keeps the shore it has always had.
  if (coastIsReal) carveRecordedChannel(heights, region, fortRecordsFor(recordedPortId, 1800).channel);
  // The coast as it is, before the port's own works change it, for reading what the harbour needs.
  const pristineHeights = allowColonialPort ? new Float32Array(heights) : null;
  // The harbour's berth dredged so that a ship reaches the town, and the bench a people's village stands on.
  const n = region.size;
  const span = region.span;
  const berthHalfW = Math.max(18, (isDerivedMetropolePort ? 44 + 24 * metropoleScale : 36) * scaleFactor);
  const berthMaxOffshore = Math.max(80, (isDerivedMetropolePort ? 195 + 40 * metropoleScale : 190) * scaleFactor);
  const preIndigenousVillage = !allowColonialPort
    ? Boolean(
        (region.indigenousSettlement ?? computeIndigenousSettlementProfile(region, region.year ?? region.era ?? 1550))
          ?.hasIndigenousSettlement
      )
    : false;
  for (let j = 0; j < n; j++) {
    const z = region.z + (j / (n - 1) - 0.5) * span;
    for (let i = 0; i < n; i++) {
      const x = region.x + (i / (n - 1) - 0.5) * span;
      const { along, inland } = coastalFrame(region, x, z);
      const relAlong = along - bestShoreAlong;
      const relInland = inland - bestShoreInland;
      if (Math.abs(relAlong) > 260 || relInland < -240 || relInland > 220) continue;
      const k = j * n + i;
      let h = heights[k];

      // 1. Dredged harbor berth & pier approach channel (ONLY deepens existing water/shoals h <= 0.25; NEVER carves dry land into a lake!)
      if (h <= 0.25 && relInland < -4 && Math.abs(relAlong) < berthHalfW * 2.4) {
        const acrossW = Math.exp(-(relAlong * relAlong) / (2 * berthHalfW * berthHalfW));
        const berthW =
          coastalSmoothstep(-4, -Math.max(16, 32 * scaleFactor), relInland) *
          coastalSmoothstep(-berthMaxOffshore, -berthMaxOffshore * 0.58, relInland);
        const targetDepth = -Math.min(12.0, (isDerivedMetropolePort ? 4.8 + 2.0 * metropoleScale : 4.2) + (-relInland) * 0.085);
        h = Math.min(h, h * (1 - acrossW * berthW) + targetDepth * (acrossW * berthW));
      }
      if (isDerivedMetropolePort && metropoleScale >= 0.7 && relInland <= -8 && relInland >= -165 && Math.abs(relAlong) <= 88 && h <= 2.4) {
        // Procedurally dredge an outer embarkation basin proportional to heavy metropole deep-draft shipping demand
        const slipAcross = coastalSmoothstep(88, 42, Math.abs(relAlong));
        const slipInland = coastalSmoothstep(-8, -22, relInland) * coastalSmoothstep(-165, -118, relInland);
        const slipW = slipAcross * slipInland;
        const slipDepth = -Math.min(11.8, (5.8 + 1.4 * metropoleScale) + Math.max(0, -relInland - 8) * 0.065);
        h = h * (1 - slipW) + Math.min(h, slipDepth) * slipW;
      }

      if (!allowColonialPort && preIndigenousVillage && h > 0.20) {
        // 2b. Natural coastal village terrace for Native American settlements (grades steep hills into a gentle 1.6m..2.8m bench)
        if (relInland >= 2 && relInland <= 108 && Math.abs(relAlong) <= 84) {
          const alongW = coastalSmoothstep(84, 46, Math.abs(relAlong));
          const inlandW =
            coastalSmoothstep(2, 18, relInland) *
            coastalSmoothstep(108, 68, relInland);
          const stampW = alongW * inlandW * 0.86;
          const targetVillageY = 1.65 + Math.max(0, relInland - 10) * 0.014;
          h = h * (1 - stampW) + targetVillageY * stampW;
        }
      }

      heights[k] = h;
    }
  }

  const shoreAnchor = worldFromCoastalFrame(region, bestShoreAlong, bestShoreInland);
  const harbour = allowColonialPort
    ? readHarbourGeography(pristineHeights, region, {
        town: shoreAnchor,
        seaward: fortRecordsFor(recordedPortId, 1800).seaward,
        anchorageAt: coastIsReal && fortRecordsFor(recordedPortId, 1800).anchorage ? worldOfPosition(region, ...fortRecordsFor(recordedPortId, 1800).anchorage) : null,
        seawardHint: ((region.shoreBearing ?? 112) + 180) % 360,
      })
    : null;
  const colonyGrowth = region.colonyGrowth ?? computeColonyGrowthProfile(region, simYear);
  const indigenousSettlement = region.indigenousSettlement ?? computeIndigenousSettlementProfile(region, colonyGrowth.year);

  const center = worldFromCoastalFrame(region, bestShoreAlong, bestShoreInland + 32);
  const berthPos = worldFromCoastalFrame(region, bestShoreAlong, bestShoreInland - 76);
  const berthDepth = -terrainSample(heights, berthPos.x, berthPos.z, region);
  const dockAlongOffset = isDerivedMetropolePort ? 22 : -6;
  const dockInlandOffset = isDerivedMetropolePort ? -84 : -62;
  const dockPos = worldFromCoastalFrame(region, bestShoreAlong + dockAlongOffset, bestShoreInland + dockInlandOffset);
  const dockDepth = -terrainSample(heights, dockPos.x, dockPos.z, region);
  const dockHeading = (((region.shoreBearing ?? 112) - (isDerivedMetropolePort ? 100 : 108)) % 360 + 360) % 360;

  const clearRadius = !allowColonialPort
    ? 0
    : isDerivedMetropolePort
      ? 185
      : colonyGrowth.stage === 'outpost'
        ? 96
        : colonyGrowth.stage === 'settlement'
          ? 128
          : colonyGrowth.stage === 'citadel-metropolis' && colonyGrowth.year > 1560
            ? 172
            : 155;

  const placedPort = {
    regionId: region.id,
    crown: region.crown ?? null,
    latitude: region.latitude,
    longitude: region.longitude,
    lat: region.latitude,
    lon: region.longitude,
    portType: region.portType,
    settlementKind: region.settlementKind ?? (allowColonialPort ? 'colonial-port' : 'wilderness-anchorage'),
    hasColonialPort: allowColonialPort,
    hasIndigenousSettlement: Boolean(indigenousSettlement?.hasIndigenousSettlement),
    indigenousSettlement,
    era: region.era,
    year: colonyGrowth.year,
    stage: allowColonialPort
      ? colonyGrowth.stage
      : indigenousSettlement?.isSovereignPolity
        ? 'sovereign-polity'
        : indigenousSettlement?.resistsColonization
          ? 'fortified-federation'
          : 'wilderness',
    fortificationTier: allowColonialPort
      ? colonyGrowth.fortificationTier
      : indigenousSettlement?.isSovereignPolity
        ? 2
        : indigenousSettlement?.fortified
          ? 1
          : 0,
    sovereignPolity: Boolean(indigenousSettlement?.isSovereignPolity),
    foundedYear: colonyGrowth.foundedYear,
    colonyAge: allowColonialPort ? colonyGrowth.colonyAge : 0,
    colonyGrowth,
    shoreBearing: region.shoreBearing ?? 112,
    center: { x: center.x, z: center.z, shoreAlong: bestShoreAlong, shoreInland: bestShoreInland },
    clearRadius,
    // How far from its centre a port reaches: a fort may stand well off, at the harbour's mouth. Its board's works and
    // waterfront set it once laid (dressProceduralCoastalPack).
    reach: 0,
    harbour: harbour ? harbourSummary(harbour) : null,
    berth: {
      x: berthPos.x,
      z: berthPos.z,
      heading: ((region.shoreBearing ?? 112) + 90) % 360,
      depth: Math.max(4.5, berthDepth),
    },
    dockBerth: {
      x: dockPos.x,
      z: dockPos.z,
      heading: dockHeading,
      depth: Math.max(5.5, dockDepth),
    },
    // The port's buildings a shot has struck (js/city-targets.js), which keep their damage and draw their pieces; and
    // its waterfront, as its board laid it.
    instances: [],
    waterfront: [],
  };
  return placedPort;
}

// What the rest of the game and the survey want to know about the harbour, without the grids it was read from.
function harbourSummary(harbour) {
  const place = (p) => (p ? { x: p.x, z: p.z, width: p.width, left: p.left ? { x: p.left.x, z: p.left.z } : null, right: p.right ? { x: p.right.x, z: p.right.z } : null } : null);
  return {
    kind: harbour.kind, anchorage: harbour.anchorage, townWater: harbour.townWater, mouth: place(harbour.mouth), narrows: harbour.narrows.map(place), opening: place(harbour.opening),
    approach: harbour.approach.filter((_, i) => i % 3 === 0).map((p) => [Math.round(p.x), Math.round(p.z)]),
    targets: harbour.targets,
  };
}

// The port's waterfront (js/board-waterfront.js records: quays, moles, slipways, sheds) as turned boxes, so that trees,
// grass and a ship's hull keep off what its board built at the water. Its town keeps them off by its blocks.
export function buildPostSettlementPortFlatIndex(portPlacement) {
  const instances = portPlacement?.waterfront;
  if (!Array.isArray(instances)) return null;
  const count = instances.length;
  // Flat post-settlement OBB buffer (stride 7: [x, z, cosNegYaw, sinNegYaw, halfW, halfL, boundR])
  const data = new Float64Array(count * 7);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    const inst = instances[i];
    const x = inst.x;
    const z = inst.z;
    const c = inst._cosNegYaw ?? Math.cos(inst.yaw);
    const s = inst._sinNegYaw ?? Math.sin(inst.yaw);
    const halfW = inst.width * 0.5;
    const halfL = inst.length * 0.5;
    const boundR = inst._boundR ?? Math.hypot(inst.width, inst.length) * 0.5;
    const base = i * 7;
    data[base] = x;
    data[base + 1] = z;
    data[base + 2] = c;
    data[base + 3] = s;
    data[base + 4] = halfW;
    data[base + 5] = halfL;
    data[base + 6] = boundR;
    if (x - boundR < minX) minX = x - boundR;
    if (x + boundR > maxX) maxX = x + boundR;
    if (z - boundR < minZ) minZ = z - boundR;
    if (z + boundR > maxZ) maxZ = z + boundR;
  }
  const index = {
    count,
    sourceRef: instances,
    sourceLength: count,
    data,
    minX,
    maxX,
    minZ,
    maxZ,
  };
  portPlacement._flatIndex = index;
  return index;
}

export function portClearanceEnvelope(portPlacement, x, z, hullRadius = 0) {
  const instances = portPlacement?.waterfront;
  if (!instances) return true;
  if (portPlacement.center) {
    const cdx = x - portPlacement.center.x;
    const cdz = z - portPlacement.center.z;
    const maxClusterR = Math.max(620, portPlacement.reach ?? 0) + hullRadius;
    if (cdx * cdx + cdz * cdz > maxClusterR * maxClusterR) return true;
  }
  let flat = portPlacement._flatIndex;
  if (!flat || flat.sourceRef !== instances || flat.sourceLength !== instances.length) {
    flat = buildPostSettlementPortFlatIndex(portPlacement);
  }
  if (!flat || flat.count === 0) return true;
  if (
    x < flat.minX - hullRadius ||
    x > flat.maxX + hullRadius ||
    z < flat.minZ - hullRadius ||
    z > flat.maxZ + hullRadius
  ) {
    return true;
  }
  const data = flat.data;
  const end = flat.count * 7;
  for (let base = 0; base < end; base += 7) {
    const dx = x - data[base];
    const dz = z - data[base + 1];
    const rBound = data[base + 6] + hullRadius;
    if (dx * dx + dz * dz > rBound * rBound) continue;
    const c = data[base + 2];
    const s = data[base + 3];
    const localX = dx * c - dz * s;
    const localZ = dx * s + dz * c;
    const halfW = data[base + 4] + hullRadius;
    const halfL = data[base + 5] + hullRadius;
    if (Math.abs(localX) <= halfW && Math.abs(localZ) <= halfL) {
      return false;
    }
  }
  return true;
}

// A kind-14 opening asked for above this shade is a glazed window, and at or below it a dark portal. The terrain shader
// draws the line at the same place (isGlazedWindow), so no face of an opening is ever shaded across it.
const GLAZED_ABOVE_SHADE = 0.25;

// One city type's building as its builder draws it (js/old-world-buildings.js compileCityBuildingType): at the origin,
// unturned, its floor at 0, at the type's own size. `cairnSpec` is a Cairn type's JSON, drawn by emitCairnScene; else
// `kind` names the builder below that draws it (a quay's bays, a mole's bents, a slipway, a careening shed, a customhouse,
// an arsenal, a storehouse, an exchange) or the Cairn template it is (CAIRN_ARCHITECTURAL_TEMPLATES). The mesh it returns, with its part catalogue, is the type's physical truth: the continuum
// is baked from it, and a struck building's pieces are cut from it (js/city-targets.js).
export function buildCityTypeGeometry({ id = 0, kind = null, width, length, height, foundationDepth = 0, materialKind = 11, roofPitch = 0, cairnSpec = null }) {
  const prefabId = kind ?? `city_type_${id}`;
  const portPlacement = {
    instances: [{ prefabId, id: prefabId, x: 0, y: 0, z: 0, yaw: 0, width, length, depth: length, height, foundationDepth, materialKind, roofPitch, cairnSpec, isQuayRibbon: kind === 'stone_quay_seawall' || kind === 'stone_quay_arches' }],
  };
  const verts = [];
  const indices = [];
  const groups = [];
  const bounds = {
    min: [Infinity, Infinity, Infinity],
    max: [-Infinity, -Infinity, -Infinity],
  };

  let activeInstTag = '';
  let activePrefabId = '';
  let activeInstIndex = 0;
  let activeYGround = 0;
  let activeYTop = 10;
  let activeInstYaw = 0;
  let partGroupDepth = 0;
  let sectionStart = 0;
  let currentSectionKey = null;
  const instPartCounters = new Map();

  const encodeArchKind = (kind) => {
    if (!(kind >= 9.5 && kind < 18.5)) return kind;
    const kFloor = Math.floor(kind + 0.01);
    const yawModPi = ((activeInstYaw % Math.PI) + Math.PI) % Math.PI;
    return kFloor + 0.02 + (yawModPi / Math.PI) * 0.46;
  };

  const nextPartId = (baseKey) => {
    const count = instPartCounters.get(baseKey) ?? 0;
    instPartCounters.set(baseKey, count + 1);
    const numberedKey = count === 0 ? baseKey : `${baseKey}_${count}`;
    return {
      id: activeInstTag ? `${activeInstTag}:${numberedKey}` : numberedKey,
      partKey: baseKey,
    };
  };

  const flushSection = () => {
    if (currentSectionKey && indices.length > sectionStart) {
      const { id, partKey } = nextPartId(currentSectionKey);
      groups.push({
        id,
        prefabId: activePrefabId,
        instanceIndex: activeInstIndex,
        partKey,
        firstIndex: sectionStart,
        indexCount: indices.length - sectionStart,
      });
    }
    sectionStart = indices.length;
  };

  const beginSection = (partKey) => {
    flushSection();
    currentSectionKey = partKey;
  };

  const withPartGroup = (baseKey, fn) => {
    if (partGroupDepth === 0) {
      flushSection();
    }
    const firstIndex = indices.length;
    const { id, partKey } = nextPartId(baseKey);
    partGroupDepth++;
    fn();
    partGroupDepth--;
    const indexCount = indices.length - firstIndex;
    if (indexCount > 0) {
      groups.push({
        id,
        prefabId: activePrefabId,
        instanceIndex: activeInstIndex,
        partKey,
        firstIndex,
        indexCount,
      });
    }
    if (partGroupDepth === 0) {
      sectionStart = indices.length;
    }
  };

  const smoothstep01 = (e0, e1, x) => {
    const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-5, e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  const computeVertexArchAO = (p, n, kind, baseShade) => {
    const kFloor = Math.floor(kind + 0.01);
    if (kFloor < 10 || kFloor > 18) return baseShade;
    const hRel = p[1] - activeYGround;
    const spanH = Math.max(3.0, activeYTop - activeYGround);
    const vertWall = 1.0 - Math.min(1.0, Math.abs(n[1]) * 1.15);
    // Ground / plinth contact ambient occlusion (darkens base of walls & columns over 0..2.4m)
    const groundAO = 0.78 + 0.22 * smoothstep01(-0.2, 2.4, hRel);
    // Under-eave & cornice shadow band near the top of walls (kFloor 10, 11, 12)
    const distFromEave = activeYTop - p[1];
    const isUnderEave = (kFloor === 11 || kFloor === 12) && distFromEave >= -0.15 && distFromEave <= 1.65;
    const eaveAO = isUnderEave ? 0.82 + 0.18 * smoothstep01(0.05, 1.55, distFromEave) : 1.0;
    // Downward-facing soffit / corbel / balcony underside shadow
    const soffitAO = n[1] < -0.15 ? 0.78 + 0.22 * (1.0 + n[1]) : 1.0;
    // Vertical sky-exposure gradient + subtle directional normal relief so every vertex in a quad has a smooth AO gradient
    const skyLift = 0.94 + 0.11 * Math.max(0, Math.min(1, hRel / Math.max(8.0, spanH * 1.15)));
    const spatialMicro =
      0.018 * Math.sin(p[0] * 0.73 + p[2] * 0.59) +
      0.014 * Math.cos(p[1] * 1.15 - p[0] * 0.41) +
      0.022 * (n[0] * 0.6 + n[1] * 0.5 - n[2] * 0.4);
    if (kFloor === 14) {
      // Window panes against recessed dark portals: never cross the shader's line across the vertices of a quad.
      const revealGrad = 0.90 + 0.14 * Math.sin(p[1] * 1.35 + p[0] * 0.45 + p[2] * 0.45);
      const shaded = baseShade * revealGrad * soffitAO;
      if (baseShade <= GLAZED_ABOVE_SHADE) {
        return Math.max(0.12, Math.min(0.22, shaded));
      }
      return Math.max(0.30, Math.min(1.0, shaded));
    }
    const subMat = Math.floor(baseShade);
    const shadeBase = subMat > 0 ? (baseShade - subMat) : baseShade;
    const combined =
      shadeBase *
      (1.0 - vertWall * (1.0 - groundAO)) *
      (1.0 - vertWall * (1.0 - eaveAO)) *
      soffitAO *
      skyLift +
      spatialMicro;
    return subMat > 0
      ? subMat + Math.max(0.22, Math.min(0.98, combined))
      : Math.max(0.22, Math.min(0.985, combined));
  };

  const pushVertex = (p, n, kind, shade, rawShade = false) => {
    const idx = verts.length / 8;
    const vShade = rawShade ? shade : computeVertexArchAO(p, n, kind, shade);
    verts.push(p[0], p[1], p[2], n[0], n[1], n[2], kind, vShade);
    for (let k = 0; k < 3; k++) {
      bounds.min[k] = Math.min(bounds.min[k], p[k]);
      bounds.max[k] = Math.max(bounds.max[k], p[k]);
    }
    return idx;
  };


  // `glazed` says which a kind-14 opening is, a window or a dark portal, for every face of whatever it is part of.
  // Left out, the face's own shade says. A box must say: it lights its faces differently, and one opening is one thing.
  const pushQuad = (a, b, c, d, kind, shade, glazed = null) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uz * vy - uy * vz;
    let ny = ux * vz - uz * vx;
    let nz = uy * vx - ux * vy;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    const opening = Math.floor(kind + 0.01) === 14;
    if (opening && (glazed ?? shade > GLAZED_ABOVE_SHADE)) {
      // Glazed window/room quad: encode exact [0..1] window corner UVs in (kind, shade) so casement & room align 1:1
      if (Math.abs(ny) <= 0.7) {
        const i0 = pushVertex(a, [nx, ny, nz], 14.02, 0.96, true);
        const i1 = pushVertex(b, [nx, ny, nz], 14.46, 0.96, true);
        const i2 = pushVertex(c, [nx, ny, nz], 14.46, 0.32, true);
        const i3 = pushVertex(d, [nx, ny, nz], 14.02, 0.32, true);
        indices.push(i0, i1, i2, i0, i2, i3);
      } else {
        const i0 = pushVertex(a, [nx, ny, nz], 14.02, 0.32, true);
        const i1 = pushVertex(b, [nx, ny, nz], 14.02, 0.32, true);
        const i2 = pushVertex(c, [nx, ny, nz], 14.02, 0.32, true);
        const i3 = pushVertex(d, [nx, ny, nz], 14.02, 0.32, true);
        indices.push(i0, i1, i2, i0, i2, i3);
      }
      return;
    }
    // A portal stays dark on its lit faces too: past the line the shader would glaze it.
    const qKind = encodeArchKind(kind), qShade = opening ? Math.min(shade, GLAZED_ABOVE_SHADE) : shade;
    const i0 = pushVertex(a, [nx, ny, nz], qKind, qShade);
    const i1 = pushVertex(b, [nx, ny, nz], qKind, qShade);
    const i2 = pushVertex(c, [nx, ny, nz], qKind, qShade);
    const i3 = pushVertex(d, [nx, ny, nz], qKind, qShade);
    indices.push(i0, i1, i2, i0, i2, i3);
  };

  const pushTri = (a, b, c, kind, shade) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uz * vy - uy * vz;
    let ny = ux * vz - uz * vx;
    let nz = uy * vx - ux * vy;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    const tKind = encodeArchKind(kind);
    const i0 = pushVertex(a, [nx, ny, nz], tKind, shade);
    const i1 = pushVertex(b, [nx, ny, nz], tKind, shade);
    const i2 = pushVertex(c, [nx, ny, nz], tKind, shade);
    indices.push(i0, i1, i2);
  };

  const pushSubdividedQuad = (p00, p10, p11, p01, nu, nv, kind, shade, glazed = null) => {
    if (nu <= 1 && nv <= 1) {
      pushQuad(p00, p10, p11, p01, kind, shade, glazed);
      return;
    }
    const bilerp = (u, v) => [
      (1 - u) * (1 - v) * p00[0] + u * (1 - v) * p10[0] + u * v * p11[0] + (1 - u) * v * p01[0],
      (1 - u) * (1 - v) * p00[1] + u * (1 - v) * p10[1] + u * v * p11[1] + (1 - u) * v * p01[1],
      (1 - u) * (1 - v) * p00[2] + u * (1 - v) * p10[2] + u * v * p11[2] + (1 - u) * v * p01[2],
    ];
    for (let j = 0; j < nv; j++) {
      const v0 = j / nv, v1 = (j + 1) / nv;
      for (let i = 0; i < nu; i++) {
        const u0 = i / nu, u1 = (i + 1) / nu;
        pushQuad(bilerp(u0, v0), bilerp(u1, v0), bilerp(u1, v1), bilerp(u0, v1), kind, shade, glazed);
      }
    }
  };

  // Preserve integer sub-material tags encoded in floor(shade) >= 1 (kawara_tile, lead_dome, iznik_tile,
  // istrian_marble, ishigaki_stone, venetian_plaster, namako_kabe, gilded_bronze) while modulating ambient shade.
  const shadeSub = (shade, mul) => {
    const sub = Math.floor(shade);
    if (sub <= 0) return Math.min(0.985, Math.max(0.05, shade * mul));
    return sub + Math.min(0.98, Math.max(0.15, (shade - sub) * mul));
  };

  // Helper to emit a 3D box (or battered frustum when topExpandX/Z != 0) in local coordinates.
  // Closed solid manifold by default (`includeBottom = true`) so overhangs, jetties, arcades,
  // brackets, lintels, cornices, balconies, and fractured pieces are never hollow underneath.
  const emitBox = (toWorld, x0, x1, y0, y1, z0, z1, kind, shade = 0.84, includeBottom = true, topInset = 0) => {
    const p000 = toWorld(x0, y0, z0);
    const p100 = toWorld(x1, y0, z0);
    const p101 = toWorld(x1, y0, z1);
    const p001 = toWorld(x0, y0, z1);
    const tx0 = x0 + topInset, tx1 = x1 - topInset;
    const tz0 = z0 + topInset, tz1 = z1 - topInset;
    const p010 = toWorld(tx0, y1, tz0);
    const p110 = toWorld(tx1, y1, tz0);
    const p111 = toWorld(tx1, y1, tz1);
    const p011 = toWorld(tx0, y1, tz1);

    const spanX = Math.abs(x1 - x0);
    const spanY = Math.abs(y1 - y0);
    const spanZ = Math.abs(z1 - z0);
    // Decided once, on the shade the box was asked for, before any face is lit.
    const isGlazedWin = Math.floor(kind + 0.01) === 14 && shade > GLAZED_ABOVE_SHADE;
    const nx = isGlazedWin
      ? (spanX >= 1.65 ? Math.min(8, Math.max(1, Math.round(spanX / 1.15))) : 1)
      : (spanX >= 2.2 ? Math.min(12, Math.max(2, Math.round(spanX / 1.75))) : 1);
    const ny = isGlazedWin
      ? 1
      : (spanY >= 1.8 ? Math.min(8, Math.max(2, Math.round(spanY / 1.45))) : 1);
    const nz = isGlazedWin
      ? (spanZ >= 1.65 ? Math.min(8, Math.max(1, Math.round(spanZ / 1.15))) : 1)
      : (spanZ >= 2.2 ? Math.min(12, Math.max(2, Math.round(spanZ / 1.75))) : 1);

    pushSubdividedQuad(p000, p100, p110, p010, nx, ny, kind, shadeSub(shade, 0.94), isGlazedWin);
    pushSubdividedQuad(p100, p101, p111, p110, nz, ny, kind, shade, isGlazedWin);
    pushSubdividedQuad(p101, p001, p011, p111, nx, ny, kind, shadeSub(shade, 0.96), isGlazedWin);
    pushSubdividedQuad(p001, p000, p010, p011, nz, ny, kind, shadeSub(shade, 0.88), isGlazedWin);
    pushSubdividedQuad(p010, p110, p111, p011, nx, nz, kind, shadeSub(shade, 1.06), isGlazedWin);
    if (includeBottom) {
      pushSubdividedQuad(p001, p101, p100, p000, nx, nz, kind, shadeSub(shade, 0.65), isGlazedWin);
    }
  };

  // Helper to emit an N-sided cylindrical or conical prism (turrets, domes, cannon barrels, round columns)
  // Emits analytic smooth radial-and-slope normals per vertex so curved towers, domes, and columns shade smoothly
  const emitCylinder = (toWorld, cx, cz, y0, y1, r0, r1, segs = 8, kind = 11, shade = 0.88, capTop = true, capBottom = capTop) => {
    const topCenter = toWorld(cx, y1, cz);
    const botCenter = toWorld(cx, y0, cz);
    const qKind = encodeArchKind(kind);
    const dy = Math.max(0.05, Math.abs(y1 - y0));
    const slopeNy = (r0 - r1) / dy;
    const worldNormalAt = (px, py, pz, lx, ly, lz) => {
      const pEps = toWorld(lx + 0.1, ly, lz);
      const qEps = toWorld(lx, ly + 0.1, lz);
      const rEps = toWorld(lx, ly, lz + 0.1);
      return (nxLocal, nyLocal, nzLocal) => {
        let wx = (pEps[0] - px) * nxLocal + (qEps[0] - px) * nyLocal + (rEps[0] - px) * nzLocal;
        let wy = (pEps[1] - py) * nxLocal + (qEps[1] - py) * nyLocal + (rEps[1] - py) * nzLocal;
        let wz = (pEps[2] - pz) * nxLocal + (qEps[2] - pz) * nyLocal + (rEps[2] - pz) * nzLocal;
        const len = Math.hypot(wx, wy, wz) || 1;
        return [wx / len, wy / len, wz / len];
      };
    };
    const originP = toWorld(cx, y0, cz);
    const toWorldN = worldNormalAt(originP[0], originP[1], originP[2], cx, y0, cz);
    for (let s = 0; s < segs; s++) {
      const a0 = (s / segs) * Math.PI * 2;
      const a1 = ((s + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const p00 = toWorld(cx + c0 * r0, y0, cz + s0 * r0);
      const p10 = toWorld(cx + c1 * r0, y0, cz + s1 * r0);
      const p11 = toWorld(cx + c1 * r1, y1, cz + s1 * r1);
      const p01 = toWorld(cx + c0 * r1, y1, cz + s0 * r1);
      // Outward radial normal for right-handed (X, Y-up, Z) cylinder winding (p00 -> p10 -> p11 -> p01 has outward normal (-c, slopeNy, -s) or (+c, slopeNy, +s) depending on winding)
      const ux = p10[0] - p00[0], uy = p10[1] - p00[1], uz = p10[2] - p00[2];
      const vx = p11[0] - p00[0], vy = p11[1] - p00[1], vz = p11[2] - p00[2];
      const fnx = uz * vy - uy * vz, fny = ux * vz - uz * vx, fnz = uy * vx - ux * vy;
      const radialTest = toWorldN(c0, slopeNy, s0);
      const sign = fnx * radialTest[0] + fny * radialTest[1] + fnz * radialTest[2] >= 0 ? 1 : -1;
      const n0 = toWorldN(c0 * sign, slopeNy * sign, s0 * sign);
      const n1 = toWorldN(c1 * sign, slopeNy * sign, s1 * sign);
      const m0 = 0.91 + 0.09 * Math.cos(a0 - 0.7);
      const m1 = 0.91 + 0.09 * Math.cos(a1 - 0.7);
      const i0 = pushVertex(p00, n0, qKind, shadeSub(shade, m0 * 0.96));
      const i1 = pushVertex(p10, n1, qKind, shadeSub(shade, m1 * 0.96));
      const i2 = pushVertex(p11, n1, qKind, shadeSub(shade, m1 * 1.03));
      const i3 = pushVertex(p01, n0, qKind, shadeSub(shade, m0 * 1.03));
      indices.push(i0, i1, i2, i0, i2, i3);
      if (capTop && r1 > 0.04) {
        pushTri(p01, p11, topCenter, kind, shadeSub(shade, 1.05));
      }
      if (capBottom && r0 > 0.04) {
        pushTri(p10, p00, botCenter, kind, shadeSub(shade, 0.65));
      }
    }
  };

  // Helper to emit a multi-station horizontal/pitched 3D lathe or cylindrical tube along an arbitrary local 3D axis p0 -> p1
  // with smooth analytic radial-and-taper normals per vertex and optional hollow recessed cannon bore at p1.
  const emitLatheTube = (
    toWorld,
    p0,
    p1,
    profile,
    segs = 8,
    kind = 18,
    shade = 0.82,
    capStart = true,
    hollowMuzzleBore = 0
  ) => {
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dy, dz) || 1e-4;
    const ax = dx / len, ay = dy / len, az = dz / len;
    let rx = -az, ry = 0, rz = ax;
    const rLen = Math.hypot(rx, ry, rz);
    if (rLen > 0.08) {
      rx /= rLen; ry /= rLen; rz /= rLen;
    } else {
      rx = 1; ry = 0; rz = 0;
    }
    let ux = ry * az - rz * ay;
    let uy = rz * ax - rx * az;
    let uz = rx * ay - ry * ax;
    if (uy < 0) {
      ux = -ux; uy = -uy; uz = -uz;
    }
    const uLen = Math.hypot(ux, uy, uz) || 1;
    ux /= uLen; uy /= uLen; uz /= uLen;

    const originP = toWorld(p0[0], p0[1], p0[2]);
    const pEpsX = toWorld(p0[0] + 0.1, p0[1], p0[2]);
    const pEpsY = toWorld(p0[0], p0[1] + 0.1, p0[2]);
    const pEpsZ = toWorld(p0[0], p0[1], p0[2] + 0.1);
    const toWorldN = (nxL, nyL, nzL) => {
      const wx = (pEpsX[0] - originP[0]) * nxL + (pEpsY[0] - originP[0]) * nyL + (pEpsZ[0] - originP[0]) * nzL;
      const wy = (pEpsX[1] - originP[1]) * nxL + (pEpsY[1] - originP[1]) * nyL + (pEpsZ[1] - originP[1]) * nzL;
      const wz = (pEpsX[2] - originP[2]) * nxL + (pEpsY[2] - originP[2]) * nyL + (pEpsZ[2] - originP[2]) * nzL;
      const nL = Math.hypot(wx, wy, wz) || 1;
      return [wx / nL, wy / nL, wz / nL];
    };

    const qKind = encodeArchKind(kind);
    const stations = Array.isArray(profile) ? profile : [[0, 0.18, 1], [1, 0.18, 1]];

    for (let k = 0; k < stations.length - 1; k++) {
      const [t0, r0, sm0 = 1] = stations[k];
      const [t1, r1, sm1 = 1] = stations[k + 1];
      const ds = Math.max(0.012, Math.abs(t1 - t0) * len);
      const slopeA = Math.max(-1.1, Math.min(1.1, (r0 - r1) / ds));
      const c0x = p0[0] + dx * t0, c0y = p0[1] + dy * t0, c0z = p0[2] + dz * t0;
      const c1x = p0[0] + dx * t1, c1y = p0[1] + dy * t1, c1z = p0[2] + dz * t1;
      for (let s = 0; s < segs; s++) {
        const a0 = (s / segs) * Math.PI * 2;
        const a1 = ((s + 1) / segs) * Math.PI * 2;
        const cs0 = Math.cos(a0), sn0 = Math.sin(a0);
        const cs1 = Math.cos(a1), sn1 = Math.sin(a1);
        const rd0x = rx * cs0 + ux * sn0, rd0y = ry * cs0 + uy * sn0, rd0z = rz * cs0 + uz * sn0;
        const rd1x = rx * cs1 + ux * sn1, rd1y = ry * cs1 + uy * sn1, rd1z = rz * cs1 + uz * sn1;
        const v00 = toWorld(c0x + rd0x * r0, c0y + rd0y * r0, c0z + rd0z * r0);
        const v10 = toWorld(c0x + rd1x * r0, c0y + rd1y * r0, c0z + rd1z * r0);
        const v11 = toWorld(c1x + rd1x * r1, c1y + rd1y * r1, c1z + rd1z * r1);
        const v01 = toWorld(c1x + rd0x * r1, c1y + rd0y * r1, c1z + rd0z * r1);
        const ex1 = v10[0] - v00[0], ey1 = v10[1] - v00[1], ez1 = v10[2] - v00[2];
        const ex2 = v11[0] - v00[0], ey2 = v11[1] - v00[1], ez2 = v11[2] - v00[2];
        const fnx = ez1 * ey2 - ey1 * ez2, fny = ex1 * ez2 - ez1 * ex2, fnz = ey1 * ex2 - ex1 * ey2;
        const radTest = toWorldN(rd0x, rd0y, rd0z);
        const flip = fnx * radTest[0] + fny * radTest[1] + fnz * radTest[2] < 0;
        const n0 = toWorldN(rd0x + ax * slopeA, rd0y + ay * slopeA, rd0z + az * slopeA);
        const n1 = toWorldN(rd1x + ax * slopeA, rd1y + ay * slopeA, rd1z + az * slopeA);
        const sh0 = shade * (0.88 + 0.12 * sn0);
        const sh1 = shade * (0.88 + 0.12 * sn1);
        const i0 = pushVertex(v00, n0, qKind, sh0 * sm0);
        const i1 = pushVertex(v10, n1, qKind, sh1 * sm0);
        const i2 = pushVertex(v11, n1, qKind, sh1 * sm1);
        const i3 = pushVertex(v01, n0, qKind, sh0 * sm1);
        if (flip) {
          indices.push(i0, i2, i1, i0, i3, i2);
        } else {
          indices.push(i0, i1, i2, i0, i2, i3);
        }
      }
    }

    if (capStart && stations[0][1] > 0.015) {
      const rStart = stations[0][1];
      const startCenter = toWorld(p0[0], p0[1], p0[2]);
      for (let s = 0; s < segs; s++) {
        const a0 = (s / segs) * Math.PI * 2;
        const a1 = ((s + 1) / segs) * Math.PI * 2;
        const rd0x = rx * Math.cos(a0) + ux * Math.sin(a0);
        const rd0y = ry * Math.cos(a0) + uy * Math.sin(a0);
        const rd0z = rz * Math.cos(a0) + uz * Math.sin(a0);
        const rd1x = rx * Math.cos(a1) + ux * Math.sin(a1);
        const rd1y = ry * Math.cos(a1) + uy * Math.sin(a1);
        const rd1z = rz * Math.cos(a1) + uz * Math.sin(a1);
        const v0 = toWorld(p0[0] + rd0x * rStart, p0[1] + rd0y * rStart, p0[2] + rd0z * rStart);
        const v1 = toWorld(p0[0] + rd1x * rStart, p0[1] + rd1y * rStart, p0[2] + rd1z * rStart);
        pushTri(startCenter, v1, v0, kind, shade * 0.84);
      }
    }

    const rEnd = stations[stations.length - 1][1];
    if (hollowMuzzleBore > 0.05 && rEnd > 0.04) {
      const rBore = rEnd * hollowMuzzleBore;
      const boreDepth = Math.min(len * 0.22, rEnd * 1.45);
      const bx = p1[0] - ax * boreDepth, by = p1[1] - ay * boreDepth, bz = p1[2] - az * boreDepth;
      const boreCenter = toWorld(bx, by, bz);
      for (let s = 0; s < segs; s++) {
        const a0 = (s / segs) * Math.PI * 2;
        const a1 = ((s + 1) / segs) * Math.PI * 2;
        const rd0x = rx * Math.cos(a0) + ux * Math.sin(a0);
        const rd0y = ry * Math.cos(a0) + uy * Math.sin(a0);
        const rd0z = rz * Math.cos(a0) + uz * Math.sin(a0);
        const rd1x = rx * Math.cos(a1) + ux * Math.sin(a1);
        const rd1y = ry * Math.cos(a1) + uy * Math.sin(a1);
        const rd1z = rz * Math.cos(a1) + uz * Math.sin(a1);
        const mOut0 = toWorld(p1[0] + rd0x * rEnd, p1[1] + rd0y * rEnd, p1[2] + rd0z * rEnd);
        const mOut1 = toWorld(p1[0] + rd1x * rEnd, p1[1] + rd1y * rEnd, p1[2] + rd1z * rEnd);
        const mIn0 = toWorld(p1[0] + rd0x * rBore, p1[1] + rd0y * rBore, p1[2] + rd0z * rBore);
        const mIn1 = toWorld(p1[0] + rd1x * rBore, p1[1] + rd1y * rBore, p1[2] + rd1z * rBore);
        const bIn0 = toWorld(bx + rd0x * rBore, by + rd0y * rBore, bz + rd0z * rBore);
        const bIn1 = toWorld(bx + rd1x * rBore, by + rd1y * rBore, bz + rd1z * rBore);
        // Cast-iron annular muzzle face lip
        pushQuad(mOut0, mOut1, mIn1, mIn0, kind, shade * 0.92);
        // Dark recessed bore tube & inner plug (kind 14 with shade <= 0.22 so it renders as deep shadow void)
        pushQuad(mIn0, mIn1, bIn1, bIn0, 14, 0.16);
        pushTri(boreCenter, bIn0, bIn1, 14, 0.14);
      }
    } else if (rEnd > 0.015) {
      const endCenter = toWorld(p1[0], p1[1], p1[2]);
      for (let s = 0; s < segs; s++) {
        const a0 = (s / segs) * Math.PI * 2;
        const a1 = ((s + 1) / segs) * Math.PI * 2;
        const rd0x = rx * Math.cos(a0) + ux * Math.sin(a0);
        const rd0y = ry * Math.cos(a0) + uy * Math.sin(a0);
        const rd0z = rz * Math.cos(a0) + uz * Math.sin(a0);
        const rd1x = rx * Math.cos(a1) + ux * Math.sin(a1);
        const rd1y = ry * Math.cos(a1) + uy * Math.sin(a1);
        const rd1z = rz * Math.cos(a1) + uz * Math.sin(a1);
        const v0 = toWorld(p1[0] + rd0x * rEnd, p1[1] + rd0y * rEnd, p1[2] + rd0z * rEnd);
        const v1 = toWorld(p1[0] + rd1x * rEnd, p1[1] + rd1y * rEnd, p1[2] + rd1z * rEnd);
        pushTri(endCenter, v0, v1, kind, shade * 0.92);
      }
    }
  };

  // Helper to emit a 3D radial stone voussoir arch & shadowed barrel vault along the Z axis (for X-facing facades)
  const emitStoneArchZ = (toWorld, xFace, depthSign, yFloor, ySpring, radius, zCenter, archSegs = 6, isGlazed = false) =>
    withPartGroup('stone_arch', () => {
      const xVaultOut = xFace + depthSign * 0.14;
      const xOut = xFace + depthSign * 0.24;
      const xIn = xFace - depthSign * 0.55;
      const vaultShade = isGlazed ? 0.42 : 0.20;
      const rVault = radius + 0.08;
      // Arch-shaped interior opening (kind 14): rectangular jamb span up to ySpring + radial tympanum fan matching the voussoir ring
      withPartGroup('arch_vault', () => {
        if (ySpring > yFloor) {
          emitBox(
            toWorld,
            Math.min(xVaultOut, xIn),
            Math.max(xVaultOut, xIn),
            yFloor,
            ySpring + 0.02,
            zCenter - rVault,
            zCenter + rVault,
            14,
            vaultShade
          );
        }
        const cOut = toWorld(xVaultOut, ySpring, zCenter);
        const cIn = toWorld(xIn, ySpring, zCenter);
        for (let s = 0; s < archSegs; s++) {
          const a0 = (s / archSegs) * Math.PI;
          const a1 = ((s + 1) / archSegs) * Math.PI;
          const z0v = zCenter - Math.cos(a0) * rVault, y0v = ySpring + Math.sin(a0) * rVault;
          const z1v = zCenter - Math.cos(a1) * rVault, y1v = ySpring + Math.sin(a1) * rVault;
          const v0Out = toWorld(xVaultOut, y0v, z0v);
          const v1Out = toWorld(xVaultOut, y1v, z1v);
          const v0In = toWorld(xIn, y0v, z0v);
          const v1In = toWorld(xIn, y1v, z1v);
          if (depthSign < 0) {
            pushTri(cOut, v1Out, v0Out, 14, vaultShade);
            pushTri(cIn, v0In, v1In, 14, vaultShade);
          } else {
            pushTri(cOut, v0Out, v1Out, 14, vaultShade);
            pushTri(cIn, v1In, v0In, 14, vaultShade);
          }
        }
      });
      // Stone jamb piers flanking the arch
      const jambW = 0.34;
      withPartGroup('arch_jambs', () => {
        emitBox(
          toWorld,
          Math.min(xOut, xIn),
          Math.max(xOut, xIn),
          yFloor,
          ySpring,
          zCenter - radius - jambW,
          zCenter - radius,
          11,
          0.86
        );
        emitBox(
          toWorld,
          Math.min(xOut, xIn),
          Math.max(xOut, xIn),
          yFloor,
          ySpring,
          zCenter + radius,
          zCenter + radius + jambW,
          11,
          0.86
        );
      });
      // Radial stone voussoir arch ring (kind 11)
      withPartGroup('arch_voussoirs', () => {
        const rOuter = radius + 0.36;
        for (let s = 0; s < archSegs; s++) {
          const a0 = (s / archSegs) * Math.PI;
          const a1 = ((s + 1) / archSegs) * Math.PI;
          const z0i = zCenter - Math.cos(a0) * radius, y0i = ySpring + Math.sin(a0) * radius;
          const z1i = zCenter - Math.cos(a1) * radius, y1i = ySpring + Math.sin(a1) * radius;
          const z0o = zCenter - Math.cos(a0) * rOuter, y0o = ySpring + Math.sin(a0) * rOuter;
          const z1o = zCenter - Math.cos(a1) * rOuter, y1o = ySpring + Math.sin(a1) * rOuter;
          const vShade = 0.85 + (s % 2) * 0.06;
          if (depthSign < 0) {
            pushQuad(toWorld(xOut, y0i, z0i), toWorld(xOut, y1i, z1i), toWorld(xOut, y1o, z1o), toWorld(xOut, y0o, z0o), 11, vShade);
          } else {
            pushQuad(toWorld(xOut, y1i, z1i), toWorld(xOut, y0i, z0i), toWorld(xOut, y0o, z0o), toWorld(xOut, y1o, z1o), 11, vShade);
          }
        }
      });
    });

  // Helper to emit a cantilevered Spanish Colonial timber balcony with corbel brackets & open wooden balusters (kind 10)
  const emitBalustradeZ = (toWorld, xWall, outSign, yFloor, z0, z1) =>
    withPartGroup('balcony_balustrade', () => {
      const xOuter = xWall + outSign * 1.15;
      const xMin = Math.min(xWall, xOuter), xMax = Math.max(xWall, xOuter);
      // Planked balcony floor deck
      withPartGroup('balcony_deck_slab', () => {
        emitBox(toWorld, xMin, xMax, yFloor - 0.18, yFloor, z0, z1, 10, 0.78, true);
      });
      // Top & bottom balustrade rails
      const rMin = Math.min(xOuter - outSign * 0.14, xOuter), rMax = Math.max(xOuter - outSign * 0.14, xOuter);
      withPartGroup('balcony_rails', () => {
        emitBox(toWorld, rMin, rMax, yFloor + 0.88, yFloor + 1.02, z0, z1, 10, 0.82, true);
        emitBox(toWorld, rMin, rMax, yFloor, yFloor + 0.12, z0, z1, 10, 0.74);
      });
      // Carved timber floor corbels (ménsulas) & vertical wooden balusters
      withPartGroup('balcony_balusters', () => {
        const spanZ = z1 - z0;
        const postCount = Math.max(4, Math.floor(spanZ / 1.15));
        for (let p = 0; p <= postCount; p++) {
          const pz = z0 + (p / postCount) * spanZ;
          emitBox(toWorld, rMin, rMax, yFloor + 0.12, yFloor + 0.88, pz - 0.06, pz + 0.06, 10, 0.75);
          if (p % 2 === 0) {
            emitBox(toWorld, xMin, xMax, yFloor - 0.46, yFloor - 0.18, pz - 0.09, pz + 0.09, 10, 0.68, true);
          }
        }
      });
    });

  // Helper to emit an overhanging gabled or hipped roof (kind 13 terracotta, kind 11 dark kawara tile in Nagasaki, or kind 15 palm thatch)
  const isJapanesePort = portPlacement?.regionId === 'nagasaki';
  const emitRoof = (toWorld, x0, x1, yEave, yPeak, z0, z1, overhang = 0.65, hipRatio = 0.25, wallKind = 12, roofKind = 13, roofShade = null) =>
    withPartGroup('roof_assembly', () => {
      const hasSubRoof = Number.isFinite(roofShade) && roofShade >= 1.0;
      const effRoofKind = !hasSubRoof && isJapanesePort && roofKind === 13 ? 11 : roofKind;
      const roofShadeA = hasSubRoof ? shadeSub(roofShade, 1.0) : (isJapanesePort && roofKind === 13 ? 0.42 : 0.94);
      const roofShadeB = hasSubRoof ? shadeSub(roofShade, 0.92) : (isJapanesePort && roofKind === 13 ? 0.38 : 0.88);
      const roofShadeMid = hasSubRoof ? shadeSub(roofShade, 0.96) : (roofShadeA + roofShadeB) * 0.5;
      const timberShade = isJapanesePort || hasSubRoof ? 0.46 : 0.72;
      const rx0 = x0 - overhang, rx1 = x1 + overhang;
      const rz0 = z0 - overhang, rz1 = z1 + overhang;
      const fasciaH = 0.24;
      // Timber fascia / eaves skirt (raised 4.5cm above wall top to prevent coplanar eave z-fighting)
      withPartGroup('roof_eaves_fascia', () => {
        emitBox(toWorld, rx0, rx1, yEave - fasciaH, yEave + 0.045, rz0, rz1, 10, timberShade, true);
      });
      // Projecting Spanish/Japanese timber rafter tails (canecillos / taruki) under the eaves, iterated every 1.6m
      const rafterCount = Math.max(4, Math.round((z1 - z0) / 1.6));
      withPartGroup('roof_rafters', () => {
        for (let r = 0; r <= rafterCount; r++) {
          const rz = z0 + (r / rafterCount) * (z1 - z0);
          emitBox(toWorld, rx0 - 0.12, x0 + 0.1, yEave - fasciaH - 0.14, yEave - 0.04, rz - 0.08, rz + 0.08, 10, timberShade * 0.92, true);
          emitBox(toWorld, x1 - 0.1, rx1 + 0.12, yEave - fasciaH - 0.14, yEave - 0.04, rz - 0.08, rz + 0.08, 10, timberShade * 0.92, true);
        }
      });
      const midX = (x0 + x1) * 0.5;
      const spanZ = rz1 - rz0;
      const zHip0 = rz0 + spanZ * hipRatio;
      const zHip1 = rz1 - spanZ * hipRatio;
      const e00 = toWorld(rx0, yEave, rz0);
      const e10 = toWorld(rx1, yEave, rz0);
      const e11 = toWorld(rx1, yEave, rz1);
      const e01 = toWorld(rx0, yEave, rz1);
      const r0 = toWorld(midX, yPeak, zHip0);
      const r1 = toWorld(midX, yPeak, zHip1);

      const nRoofZ = spanZ >= 3.2 ? Math.min(8, Math.max(2, Math.round(spanZ / 2.6))) : 1;
      const nRoofSlope = Math.abs(x1 - x0) >= 4.0 ? 2 : 1;
      withPartGroup('roof_slopes', () => {
        if (hipRatio > 0.02) {
          // Hipped roof: 2 subdivided side trapezoids + 2 end hip triangles
          pushSubdividedQuad(e01, e00, r0, r1, nRoofZ, nRoofSlope, effRoofKind, roofShadeA);
          pushSubdividedQuad(e10, e11, r1, r0, nRoofZ, nRoofSlope, effRoofKind, roofShadeB);
          pushTri(e00, e10, r0, effRoofKind, roofShadeMid);
          pushTri(e11, e01, r1, effRoofKind, roofShadeMid);
        } else {
          // Gable roof + masonry gable end triangles (inset 4cm from z0/z1 to prevent coplanar overlap with lower walls)
          pushSubdividedQuad(e01, e00, r0, r1, nRoofZ, nRoofSlope, effRoofKind, roofShadeA);
          pushSubdividedQuad(e10, e11, r1, r0, nRoofZ, nRoofSlope, effRoofKind, roofShadeB);
          // Underside timber soffit boarding under projecting gable verges so overhanging roof eaves are solid from below
          if (overhang > 0.01) {
            const soffitDrop = 0.05;
            const zIn0 = z0 + 0.04, zIn1 = z1 - 0.04;
            const u00a = toWorld(rx0, yEave - soffitDrop, rz0), u00b = toWorld(rx0, yEave - soffitDrop, zIn0);
            const u10a = toWorld(rx1, yEave - soffitDrop, rz0), u10b = toWorld(rx1, yEave - soffitDrop, zIn0);
            const ur0a = toWorld(midX, yPeak - soffitDrop, rz0), ur0b = toWorld(midX, yPeak - soffitDrop, zIn0);
            pushQuad(u00a, u00b, ur0b, ur0a, 10, timberShade * 0.72);
            pushQuad(u10b, u10a, ur0a, ur0b, 10, timberShade * 0.72);
            const u01a = toWorld(rx0, yEave - soffitDrop, zIn1), u01b = toWorld(rx0, yEave - soffitDrop, rz1);
            const u11a = toWorld(rx1, yEave - soffitDrop, zIn1), u11b = toWorld(rx1, yEave - soffitDrop, rz1);
            const ur1a = toWorld(midX, yPeak - soffitDrop, zIn1), ur1b = toWorld(midX, yPeak - soffitDrop, rz1);
            pushQuad(u01a, u01b, ur1b, ur1a, 10, timberShade * 0.72);
            pushQuad(u11b, u11a, ur1a, ur1b, 10, timberShade * 0.72);
          }
          const gz0 = z0 + 0.04, gz1 = z1 - 0.04;
          const g00 = toWorld(x0, yEave, gz0), g10 = toWorld(x1, yEave, gz0), gr0 = toWorld(midX, yPeak - 0.08, gz0);
          const g01 = toWorld(x0, yEave, gz1), g11 = toWorld(x1, yEave, gz1), gr1 = toWorld(midX, yPeak - 0.08, gz1);
          pushTri(g00, g10, gr0, wallKind, 0.84);
          pushTri(g11, g01, gr1, wallKind, 0.84);
        }
      });
      // Raised ridge tile / thatch ridge pole cap (caballete / onigawara)
      if (zHip1 > zHip0 + 0.4) {
        withPartGroup('roof_ridge_cap', () => {
          const capKind = effRoofKind === 15 ? 10 : effRoofKind;
          emitBox(toWorld, midX - 0.22, midX + 0.22, yPeak - 0.08, yPeak + 0.18, zHip0, zHip1, capKind, roofShadeA, false, 0.06);
        });
      }
    });

  // Right-handed +90° rotation in local XZ (det = +1) so X-aligned wings/arches/balconies reuse Z helpers with outward normals intact
  const rot90 = (toWorld) => (lx, ly, lz) => toWorld(lz, ly, -lx);
  const emitStoneArchX = (toWorld, zFace, depthSign, yFloor, ySpring, radius, xCenter, archSegs = 6, isGlazed = false) =>
    emitStoneArchZ(rot90(toWorld), -zFace, -depthSign, yFloor, ySpring, radius, xCenter, archSegs, isGlazed);

  // Horizontal Bay Iteration constants & helpers (never stretch features; repeat bays with constant cross-sections!)
  const ROOF_TAN = 0.42; // Constant 23° barrel-tile roof pitch slope
  const roofRise = (spanW, tanSlope = ROOF_TAN) => Math.max(1.15, (spanW * 0.5) * tanSlope);
  const snapBays = (span, nominalBay, minBays = 2) => Math.max(minBays, Math.round(span / nominalBay));

  // Helper to emit a single iterated ~3.8m Spanish colonial window & upper balcony-door bay along a Z-running wall
  const emitFacadeBayZ = (toWorld, xWall, outSign, yPlinth, yMid, yTop, bz, hasUpper = true, hasGround = true) =>
    withPartGroup('facade_bay', () => {
      const xPaneMin = Math.min(xWall + outSign * 0.03, xWall + outSign * 0.09);
      const xPaneMax = Math.max(xWall + outSign * 0.03, xWall + outSign * 0.09);
      const xCasementMin = Math.min(xWall + outSign * 0.095, xWall + outSign * 0.16);
      const xCasementMax = Math.max(xWall + outSign * 0.095, xWall + outSign * 0.16);
      const xSillMin = Math.min(xWall + outSign * 0.03, xWall + outSign * 0.24);
      const xSillMax = Math.max(xWall + outSign * 0.03, xWall + outSign * 0.24);
      const yWin0 = yPlinth + 0.78;
      const yWin1 = Math.min(yMid - 0.32, yPlinth + 2.45);
      // Ground-floor glazed window opening (kind 14) + 4-piece wooden casement surround (kind 10, non-coplanar) + projecting stone sill (kind 11)
      if (hasGround) {
        withPartGroup('facade_window_reja', () => {
          emitBox(toWorld, xPaneMin, xPaneMax, yWin0, yWin1, bz - 0.54, bz + 0.54, 14, 0.42);
          // Left & right timber casement jambs + top head lintel + bottom rail
          emitBox(toWorld, xCasementMin, xCasementMax, yWin0 - 0.08, yWin1 + 0.10, bz - 0.66, bz - 0.54, 10, 0.74, true);
          emitBox(toWorld, xCasementMin, xCasementMax, yWin0 - 0.08, yWin1 + 0.10, bz + 0.54, bz + 0.66, 10, 0.74, true);
          emitBox(toWorld, xCasementMin, xCasementMax, yWin1, yWin1 + 0.12, bz - 0.54, bz + 0.54, 10, 0.76, true);
          emitBox(toWorld, xCasementMin, xCasementMax, yWin0 - 0.10, yWin0, bz - 0.54, bz + 0.54, 10, 0.70, true);
          emitBox(toWorld, xSillMin, xSillMax, yPlinth + 0.52, yPlinth + 0.66, bz - 0.74, bz + 0.74, 11, 0.86, true);
        });
      }
      if (hasUpper && yTop - yMid >= 2.2) {
        // Upper-story glazed balcony window/door (kind 14) + molded stone lintel pediment (kind 11)
        withPartGroup('facade_upper_window', () => {
          emitBox(toWorld, xPaneMin, xPaneMax, yMid + 0.24, yTop - 0.61, bz - 0.58, bz + 0.58, 14, 0.44);
          emitBox(toWorld, xSillMin, xSillMax, yTop - 0.56, yTop - 0.36, bz - 0.74, bz + 0.74, 11, 0.88, true);
        });
      }
    });
  const emitFacadeBayX = (toWorld, zWall, outSign, yPlinth, yMid, yTop, bx, hasUpper = true, hasGround = true) =>
    emitFacadeBayZ(rot90(toWorld), -zWall, -outSign, yPlinth, yMid, yTop, bx, hasUpper, hasGround);

  // A quay's wall carried over a river's mouth: piers from its footing to its coping at every joint of its bays
  // (CITY_QUAY.bay apart), and between each two a barrel vault through the quay's depth, its water face at -z: a round
  // arch springing at the water, its ring of voussoirs drawn on both faces, the solid above it filled to the coping.
  // Each pier and each vault is a closed solid. The quay's deck, coping, joint piers and bollards are laid over it as on
  // the plain wall.
  // A planar face of stone (kind 11) through local corners a..d with the outward normal `out`, its corners in either
  // turn; a triangle where two corners meet, nothing where it has no area.
  const emitStoneFace = (toWorld, a, b, c, d, out, shade) => {
    let q = [a, b, c, d].filter((p, i, all) => { const o = all[(i + 1) % 4]; return Math.hypot(p[0] - o[0], p[1] - o[1], p[2] - o[2]) > 1e-6; });
    if (q.length < 3) return;
    const u = [q[1][0] - q[0][0], q[1][1] - q[0][1], q[1][2] - q[0][2]], v = [q[2][0] - q[0][0], q[2][1] - q[0][1], q[2][2] - q[0][2]];
    const n = [u[2] * v[1] - u[1] * v[2], u[0] * v[2] - u[2] * v[0], u[1] * v[0] - u[0] * v[1]];
    if (Math.hypot(n[0], n[1], n[2]) < 1e-9) return;
    if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0) q = q.reverse();
    const P = q.map((p) => toWorld(p[0], p[1], p[2]));
    if (P.length === 3) pushTri(P[0], P[1], P[2], 11, shade);
    else pushQuad(P[0], P[1], P[2], P[3], 11, shade);
  };
  const emitQuayArches = (toWorld, hw, hl, yFoot, yCoping) => {
    const bays = Math.max(1, Math.round(2 * hw / CITY_QUAY.bay)), pitch = 2 * hw / bays;
    const pier = 0.5, r = pitch / 2 - pier, ring = 0.45, ySpring = yCoping - ring - r, segs = 10;
    const face = (a, b, c, d, out, shade) => emitStoneFace(toWorld, a, b, c, d, out, shade);
    beginSection('quay_arch_piers');
    for (let k = 0; k <= bays; k++) {
      const x = -hw + k * pitch;
      emitBox(toWorld, Math.max(-hw, x - pier), Math.min(hw, x + pier), yFoot, yCoping, -hl, hl, 11, 0.84);
    }
    beginSection('quay_arch_vaults');
    for (let j = 0; j < bays; j++) {
      const xc = -hw + (j + 0.5) * pitch;
      // Where the ring's back meets a plumb line at x: above it the spandrel, below it the voussoirs.
      const back = (x) => Math.min(yCoping, ySpring + Math.sqrt(Math.max(0, (r + ring) ** 2 - (x - xc) ** 2)));
      for (let i = 0; i < segs; i++) {
        const a0 = Math.PI * (1 - i / segs), a1 = Math.PI * (1 - (i + 1) / segs);
        const x0 = xc + r * Math.cos(a0), y0 = ySpring + r * Math.sin(a0), x1 = xc + r * Math.cos(a1), y1 = ySpring + r * Math.sin(a1);
        const am = (a0 + a1) / 2, inward = [-Math.cos(am), -Math.sin(am), 0];
        face([x0, y0, -hl], [x1, y1, -hl], [x1, y1, hl], [x0, y0, hl], inward, 0.8);
        face([x0, yCoping, -hl], [x1, yCoping, -hl], [x1, yCoping, hl], [x0, yCoping, hl], [0, 1, 0], 0.84);
        for (const [z, out] of [[-hl, [0, 0, -1]], [hl, [0, 0, 1]]]) {
          const b0 = back(x0), b1 = back(x1);
          face([x0, y0, z], [x1, y1, z], [x1, b1, z], [x0, b0, z], out, 0.92);
          face([x0, b0, z], [x1, b1, z], [x1, yCoping, z], [x0, yCoping, z], out, 0.84);
        }
      }
      for (const [x, out] of [[xc - r, [-1, 0, 0]], [xc + r, [1, 0, 0]]]) face([x, ySpring, -hl], [x, ySpring, hl], [x, yCoping, hl], [x, yCoping, -hl], out, 0.84);
    }
  };

  // A quay's turn (QUAY_TURN): the sector of wall and deck between two square-ended sections that meet at an angle, its
  // apex the corner on the inside of the turn at +z, its face the arc `radius` out at -z (a facet to every 5° or less),
  // `lip` beyond it; a closed solid from y0 to y1 whose two radial sides abut the sections.
  const emitQuayTurnSector = (toWorld, hw, hl, radius, lip, y0, y1, shade) => {
    const half = Math.asin(Math.min(1, hw / radius)), segs = Math.max(1, Math.ceil((2 * half) / (Math.PI / 36) - 1e-6));
    const at = (phi, rho, y) => [rho * Math.sin(phi), y, hl - rho * Math.cos(phi)];
    const apexLow = [0, y0, hl], apexHigh = [0, y1, hl];
    for (let i = 0; i < segs; i++) {
      const p0 = -half + (2 * half * i) / segs, p1 = -half + (2 * half * (i + 1)) / segs, pm = (p0 + p1) / 2;
      // Out along the arc's own normal from its middle, the radial sides along each one's.
      const r0 = (y, i0) => at(p0, i0 ? radius + lip : radius, y), r1 = (y, i0) => at(p1, i0 ? radius + lip : radius, y);
      const R0lo = r0(y0, true), R1lo = r1(y0, true), R0hi = r0(y1, true), R1hi = r1(y1, true);
      emitStoneFace(toWorld, apexHigh, R0hi, R1hi, R1hi, [0, 1, 0], shade);
      emitStoneFace(toWorld, apexLow, R0lo, R1lo, R1lo, [0, -1, 0], shade);
      emitStoneFace(toWorld, R0lo, R1lo, R1hi, R0hi, [Math.sin(pm), 0, -Math.cos(pm)], shade);
    }
    for (const [phi, sign] of [[-half, -1], [half, 1]]) {
      const lo = at(phi, radius + lip, y0), hi = at(phi, radius + lip, y1);
      emitStoneFace(toWorld, apexLow, lo, hi, apexHigh, [sign * Math.cos(phi), 0, sign * Math.sin(phi)], shade);
    }
  };

  // Helper to emit alternating tooth-stone ashlar corner quoins (esquinales de sillería) at the 4 corners of a wing
  const emitCornerQuoins = (toWorld, x0, x1, y0, y1, z0, z1, courses = 5) =>
    withPartGroup('corner_quoins', () => {
      const hSpan = Math.max(1.5, y1 - y0);
      for (const [qx, sx] of [[x0, -1], [x1, 1]]) {
        for (const [qz, sz] of [[z0, -1], [z1, 1]]) {
          for (let q = 0; q < courses; q++) {
            const qy0 = y0 + (q / courses) * hSpan;
            const qy1 = qy0 + hSpan / courses - 0.06;
            const qLong = q % 2 === 0 ? 0.68 : 0.42;
            const qShort = q % 2 === 0 ? 0.42 : 0.68;
            emitBox(
              toWorld,
              sx < 0 ? qx - 0.08 : qx - qLong,
              sx < 0 ? qx + qLong : qx + 0.08,
              qy0,
              qy1,
              sz < 0 ? qz - 0.08 : qz - qShort,
              sz < 0 ? qz + qShort : qz + 0.08,
              11,
              0.85
            );
          }
        }
      }
    });

  for (let instIdx = 0; instIdx < portPlacement.instances.length; instIdx++) {
    const inst = portPlacement.instances[instIdx];
    activeInstIndex = instIdx;
    activePrefabId = inst.prefabId ?? 'colonial_town_block';
    activeInstTag = activePrefabId;
    instPartCounters.clear();
    currentSectionKey = null;
    sectionStart = indices.length;

    const hw = inst.width * 0.5;
    const hl = inst.length * 0.5;
    const yBase = inst.y - inst.foundationDepth;
    const yGround = inst.y;
    const yTop = inst.y + inst.height;
    activeYGround = yGround;
    activeYTop = yTop;
    activeInstYaw = inst.yaw ?? 0;
    const cosY = Math.cos(inst.yaw);
    const sinY = Math.sin(inst.yaw);
    // A type is built level, at the origin: it is stood on its ground when placed.
    const toWorld = (lx, ly, lz) => [inst.x + lx * cosY + lz * sinY, ly, inst.z - lx * sinY + lz * cosY];

    const cairnSpec = inst.cairnSpec || CAIRN_ARCHITECTURAL_TEMPLATES[inst.prefabId] || null;
    if (cairnSpec) {
      const hasOwnPlinth = Array.isArray(cairnSpec.primitives) && cairnSpec.primitives.some((p) => p?.partGroup === 'foundation_plinth');
      if (!hasOwnPlinth) {
        beginSection('foundation_plinth');
        emitBox(toWorld, -hw - 0.65, hw + 0.65, yBase, yGround + 0.5, -hl - 0.65, hl + 0.65, 11, 0.82);
      }
      const localToCairnWorld = (lx, ly, lz) => toWorld(lx, yGround + ly, lz);
      emitCairnScene(cairnSpec, {
        toWorld: localToCairnWorld,
        emitBox,
        emitCylinder,
        emitLatheTube,
        emitRoof,
        pushQuad,
        pushTri,
        withPartGroup,
      });
      flushSection();
      continue;
    }

    // Physical monumental Ancient Egyptian Pyramids (Old Kingdom Giza: Khufu, Khafre, Menkaure & Queen's Pyramids)
    // with deep limestone bedrock footings, stratified horizontal masonry casing courses, optional rose Aswan granite
    // lower bands, North-face chevron entrance portico, Eastern Mortuary Temple court, and blazing electrum pyramidions.
    if (
      inst.prefabId === 'giza_pyramid_khufu' ||
      inst.prefabId === 'giza_pyramid_khafre' ||
      inst.prefabId === 'giza_pyramid_menkaure' ||
      inst.prefabId === 'giza_queen_pyramid'
    ) {
      const isKhufu = inst.prefabId === 'giza_pyramid_khufu';
      const isKhafre = inst.prefabId === 'giza_pyramid_khafre';
      const isMenkaure = inst.prefabId === 'giza_pyramid_menkaure';
      const pyrHalf = hw - (isKhufu || isKhafre ? 2.5 : isMenkaure ? 1.8 : 1.0);
      const baseHalf = pyrHalf;
      const pyrH = inst.height;
      const courses = isKhufu ? 16 : isKhafre ? 15 : isMenkaure ? 11 : 7;
      const capFrac = isKhufu ? 0.082 : isKhafre ? 0.085 : isMenkaure ? 0.095 : 0.0;
      const lowerGraniteFrac = isMenkaure ? 0.25 : 0.0;
      const capY = pyrH * (1 - capFrac);
      const paveHalf = hw + 0.6;

      // Deep bedrock foundation plinth & dressed limestone/basalt perimeter court (within exact footprint bounds)
      beginSection('foundation_plinth');
      emitBox(toWorld, -paveHalf, paveHalf, yBase, yGround + 0.55, -paveHalf, paveHalf, 11, 0.84, true);

      // Sloped stone pyramid casing courses (exact 4-sided square frustum stack with subtle course relief lips)
      beginSection('pyramid_casing_courses');
      const emitFrustumBand = (y0, y1, r0, r1, matKind, baseShade, subdiv = 4) => {
        const b00 = toWorld(-r0, y0, -r0);
        const b10 = toWorld(r0, y0, -r0);
        const b11 = toWorld(r0, y0, r0);
        const b01 = toWorld(-r0, y0, r0);
        const t00 = toWorld(-r1, y1, -r1);
        const t10 = toWorld(r1, y1, -r1);
        const t11 = toWorld(r1, y1, r1);
        const t01 = toWorld(-r1, y1, r1);
        pushSubdividedQuad(b00, b10, t10, t00, subdiv, 1, matKind, shadeSub(baseShade, 0.96));
        pushSubdividedQuad(b10, b11, t11, t10, subdiv, 1, matKind, shadeSub(baseShade, 1.00));
        pushSubdividedQuad(b11, b01, t01, t11, subdiv, 1, matKind, shadeSub(baseShade, 0.94));
        pushSubdividedQuad(b01, b00, t00, t01, subdiv, 1, matKind, shadeSub(baseShade, 0.90));
      };

      const bodyTopY = capFrac > 0 ? capY : pyrH * 0.94;
      const subdiv = isKhufu || isKhafre ? 4 : 2;
      for (let c = 0; c < courses; c++) {
        const f0 = c / courses;
        const f1 = (c + 1) / courses;
        const y0 = yGround + f0 * bodyTopY;
        const y1 = yGround + f1 * bodyTopY;
        const r0 = baseHalf * (1 - (y0 - yGround) / pyrH);
        const r1 = baseHalf * (1 - (y1 - yGround) / pyrH);
        const inGranite = lowerGraniteFrac > 0 && (f0 + f1) * 0.5 < lowerGraniteFrac;
        const matKind = inGranite ? 12 : 11;
        // Alternating subtle course shade for authentic gleaming Tura white limestone strata (sub 3 = luminous ivory stone)
        const courseMod = 0.92 + 0.05 * ((c % 3) - 1);
        const matShade = inGranite
          ? 1.88 * 1.0 - (c % 2) * 0.04
          : (isKhufu || isKhafre || isMenkaure)
            ? 3.0 + Math.min(0.96, Math.max(0.76, 0.91 * courseMod))
            : Math.min(0.95, Math.max(0.76, 0.89 * courseMod));
        emitFrustumBand(y0, y1, r0, r1, matKind, matShade, subdiv);
      }

      // Crowning solid electrum / gold Benben pyramidion capstone (blazing metallic apex!) or limestone apex
      beginSection('pyramidion_capstone');
      const rCap = baseHalf * (1 - (bodyTopY / pyrH));
      const apex = toWorld(0, yGround + pyrH, 0);
      const p00 = toWorld(-rCap, yGround + bodyTopY, -rCap);
      const p10 = toWorld(rCap, yGround + bodyTopY, -rCap);
      const p11 = toWorld(rCap, yGround + bodyTopY, rCap);
      const p01 = toWorld(-rCap, yGround + bodyTopY, rCap);
      const capKind = capFrac > 0 ? 18 : 11;
      const capShade = capFrac > 0 ? 1.88 : 3.92;
      pushTri(p00, p10, apex, capKind, shadeSub(capShade, 0.98));
      pushTri(p10, p11, apex, capKind, shadeSub(capShade, 1.02));
      pushTri(p11, p01, apex, capKind, shadeSub(capShade, 0.95));
      pushTri(p01, p00, apex, capKind, shadeSub(capShade, 0.92));

      // Original North-face limestone entrance chevron portico & Eastern Offering Shrine tucked on the east apron
      if (isKhufu || isKhafre) {
        beginSection('north_entrance_chevron');
        const entY = yGround + 16.0;
        const entR = baseHalf * (1 - 16.0 / pyrH);
        emitBox(toWorld, -5.8, 5.8, entY - 1.2, entY + 5.8, -entR - 2.4, -entR + 3.2, 11, 3.88, true);
        emitBox(toWorld, -2.4, 2.4, entY, entY + 3.6, -entR - 2.65, -entR - 1.2, 14, 0.16, true);
        beginSection('mortuary_offering_shrine');
        const mx0 = baseHalf - 2.2;
        const mx1 = paveHalf + 0.4;
        emitBox(toWorld, mx0, mx1, yGround + 0.55, yGround + 7.2, -14.5, -5.2, 11, 3.86, true, 0.45);
        emitBox(toWorld, mx0, mx1, yGround + 0.55, yGround + 7.2, 5.2, 14.5, 11, 3.86, true, 0.45);
        emitBox(toWorld, mx0 + 0.2, mx1 - 0.1, yGround + 5.4, yGround + 7.4, -5.6, 5.6, 11, 3.90, true);
        emitBox(toWorld, mx0 + 0.5, mx1 - 0.3, yGround + 0.55, yGround + 5.4, -3.4, 3.4, 14, 0.18, true);
        // Twin royal mortuary granite stelae flanking the east offering portal
        emitBox(toWorld, mx1 - 1.3, mx1 + 0.2, yGround + 0.55, yGround + 5.8, -16.8, -15.2, 12, 1.86, true, 0.10);
        emitBox(toWorld, mx1 - 1.3, mx1 + 0.2, yGround + 0.55, yGround + 5.8, 15.2, 16.8, 12, 1.86, true, 0.10);
      }
      flushSection();
      continue;
    }

    // Physical sculpted Great Sphinx of Giza (Nano Banana 3 -> Tripo HD v3.1 mesh, js/models/giza-sphinx-mesh.js)
    // resting on deep carved Mokattam limestone bedrock plinth with the rose-granite Dream Stele between its paws.
    if (inst.prefabId === 'giza_sphinx') {
      const sphinx = decodeGizaSphinxMesh();
      const b = sphinx.bounds;
      beginSection('foundation_plinth');
      emitBox(toWorld, b.min[0] - 0.6, b.max[0] + 0.6, yBase, yGround + 0.35, b.min[2] - 0.6, b.max[2] + 0.6, 11, 0.82, true);
      // Dream Stele sanctuary standing between the Great Sphinx's outstretched front paws
      beginSection('dream_stele');
      emitBox(toWorld, -1.35, 1.35, yGround + 0.35, yGround + 4.35, b.min[2] + 3.2, b.min[2] + 4.4, 12, 1.88, true, 0.14);
      emitBox(toWorld, -1.45, 1.45, yGround + 4.15, yGround + 4.55, b.min[2] + 3.1, b.min[2] + 4.5, 18, 1.84, true);

      beginSection('sphinx_sculpted_body');
      const pos = sphinx.positions;
      const nrm = sphinx.normals;
      const idx = sphinx.indices;
      const qKind = encodeArchKind(11);
      const baseV = verts.length / 8;
      const vc = pos.length / 3;
      for (let i = 0; i < vc; i++) {
        const lx = pos[i * 3], ly = pos[i * 3 + 1], lz = pos[i * 3 + 2];
        const nx = nrm[i * 3], ny = nrm[i * 3 + 1], nz = nrm[i * 3 + 2];
        const wp = toWorld(lx, yGround + ly, lz);
        const wn = [nx * cosY + nz * sinY, ny, -nx * sinY + nz * cosY];
        // Subtle warm limestone strata & sunlit crown brightening
        const strata = 0.90 + 0.05 * Math.sin(ly * 1.15) + 0.04 * Math.min(1, ly / 22.0);
        pushVertex(wp, wn, qKind, Math.min(0.97, Math.max(0.76, strata)));
      }
      for (let k = 0; k < idx.length; k++) {
        indices.push(baseV + idx[k]);
      }
      flushSection();
      continue;
    }

    if (inst.prefabId === 'timber_mole_pier') {
      // Open timber trestle pier: planked deck + side curbs + seabed pilings + fender wales + water stairs + bollards + cargo & crane
      const deckBottom = yTop - 0.55;
      beginSection('pier_deck_slab');
      emitBox(toWorld, -hw, hw, deckBottom, yTop, -hl, hl, 10, 0.86, true);
      // Side wheel-guard curbs
      beginSection('pier_wheel_curbs');
      emitBox(toWorld, -hw, -hw + 0.34, yTop, yTop + 0.28, -hl, hl, 10, 0.78);
      emitBox(toWorld, hw - 0.34, hw, yTop, yTop + 0.28, -hl, hl, 10, 0.78);
      // Longitudinal stringer beams & exterior oak rubbing wales
      beginSection('pier_stringers');
      emitBox(toWorld, -hw + 0.55, -hw + 1.05, deckBottom - 0.55, deckBottom, -hl + 0.4, hl - 0.4, 10, 0.68, true);
      emitBox(toWorld, hw - 1.05, hw - 0.55, deckBottom - 0.55, deckBottom, -hl + 0.4, hl - 0.4, 10, 0.68, true);
      emitBox(toWorld, -hw - 0.22, -hw, yTop - 1.35, yTop - 0.95, -hl + 0.8, hl - 0.8, 10, 0.64, true);
      emitBox(toWorld, hw, hw + 0.22, yTop - 1.35, yTop - 0.95, -hl + 0.8, hl - 0.8, 10, 0.64, true);
      // Paired cylindrical timber pilings iterated every 4.8m + transverse cross-beam caps, diagonal X-braces, fender piles & mooring bollards
      // A post on every other bent. The cleats between them are props (js/port-props.js), which a shot can break.
      const bents = pierBentStations(inst.length);
      for (let b = 0; b < bents.length; b++) {
        const z = bents[b];
        beginSection('foundation_pilings');
        emitCylinder(toWorld, -hw + 0.48, z, yBase, yTop + 0.58, 0.26, 0.24, 6, 10, 0.66, true);
        emitCylinder(toWorld, hw - 0.48, z, yBase, yTop + 0.58, 0.26, 0.24, 6, 10, 0.66, true);
        // Exterior oak fender rubbing-piles driven into the seabed along the mole face
        emitCylinder(toWorld, -hw - 0.18, z, yBase, yTop + 0.88, 0.20, 0.19, 6, 10, 0.60, true);
        emitCylinder(toWorld, hw + 0.18, z, yBase, yTop + 0.88, 0.20, 0.19, 6, 10, 0.60, true);
        beginSection('pier_cross_beams');
        emitBox(toWorld, -hw + 0.3, hw - 0.3, deckBottom - 0.85, deckBottom - 0.48, z - 0.18, z + 0.18, 10, 0.62, true);
        emitBox(toWorld, -hw + 0.6, hw - 0.6, deckBottom - 1.65, deckBottom - 1.32, z - 0.14, z + 0.14, 10, 0.56, true);
        if (b % 2 === 0) {
          beginSection('mooring_bollards');
          emitCylinder(toWorld, -hw + 0.78, z, yTop - 0.04, yTop + 0.94, 0.20, 0.22, 8, 10, 0.68, true);
          emitCylinder(toWorld, -hw + 0.78, z, yTop + 0.94, yTop + 1.04, 0.24, 0.21, 8, 18, 0.64, true);
          emitCylinder(toWorld, hw - 0.78, z, yTop - 0.04, yTop + 0.94, 0.20, 0.22, 8, 10, 0.68, true);
          emitCylinder(toWorld, hw - 0.78, z, yTop + 0.94, yTop + 1.04, 0.24, 0.21, 8, 18, 0.64, true);
        }
      }
      // Boatman's timber landing stage & water stairs descending into the water on the sheltered flank
      beginSection('pier_landing_stairs');
      const stairZ = -hl * 0.15;
      for (let st = 0; st < 6; st++) {
        const sTop = yTop - st * 0.40;
        emitBox(toWorld, -hw - 1.35, -hw - 0.15, sTop - 0.40, sTop, stairZ + st * 0.82, stairZ + (st + 1) * 0.82, 10, 0.74, true);
      }
      emitCylinder(toWorld, -hw - 1.30, stairZ, yBase, yTop + 0.85, 0.18, 0.16, 6, 10, 0.64, true);
      emitCylinder(toWorld, -hw - 1.30, stairZ + 4.92, yBase, yTop + 0.85, 0.18, 0.16, 6, 10, 0.64, true);
      // Dockside cargo staging: iron-bound spice chests, hooped wine/water casks, warping capstan & boarding brow
      beginSection('pier_cargo_and_capstan');
      const cargoZ = -hl * 0.52;
      emitBox(toWorld, -hw + 1.15, -hw + 2.75, yTop, yTop + 0.96, cargoZ - 1.4, cargoZ + 1.0, 10, 0.74, true);
      emitBox(toWorld, -hw + 1.12, -hw + 2.78, yTop + 0.88, yTop + 0.98, cargoZ - 1.43, cargoZ + 1.03, 18, 0.64, true);
      emitBox(toWorld, -hw + 1.35, -hw + 2.55, yTop + 0.98, yTop + 1.72, cargoZ - 0.95, cargoZ + 0.55, 10, 0.80, true);
      for (const [cx, cz] of [[hw - 1.75, cargoZ + 2.2], [hw - 1.75, cargoZ + 3.35], [hw - 2.65, cargoZ + 2.75]]) {
        emitCylinder(toWorld, cx, cz, yTop, yTop + 0.58, 0.44, 0.52, 10, 10, 0.72, true);
        emitCylinder(toWorld, cx, cz, yTop + 0.58, yTop + 1.14, 0.52, 0.44, 10, 10, 0.74, true);
        emitCylinder(toWorld, cx, cz, yTop + 0.22, yTop + 0.28, 0.49, 0.50, 10, 18, 0.62, false);
        emitCylinder(toWorld, cx, cz, yTop + 0.86, yTop + 0.92, 0.50, 0.49, 10, 18, 0.62, false);
      }
      // Timber warping capstan & capstan bars near the pierhead
      const capZ = -hl + 6.4;
      emitCylinder(toWorld, -hw * 0.38, capZ, yTop, yTop + 0.24, 0.54, 0.48, 10, 18, 0.64, true);
      emitCylinder(toWorld, -hw * 0.38, capZ, yTop + 0.24, yTop + 1.06, 0.38, 0.30, 10, 10, 0.74, true);
      emitCylinder(toWorld, -hw * 0.38, capZ, yTop + 1.02, yTop + 1.22, 0.48, 0.46, 10, 10, 0.80, true);
      emitBox(toWorld, -hw * 0.38 - 1.45, -hw * 0.38 + 1.45, yTop + 1.06, yTop + 1.16, capZ - 0.08, capZ + 0.08, 10, 0.82, true);
      emitBox(toWorld, -hw * 0.38 - 0.08, -hw * 0.38 + 0.08, yTop + 1.06, yTop + 1.16, capZ - 1.45, capZ + 1.45, 10, 0.82, true);
      // Brow gangway plank staged at the embarkation berth edge
      emitBox(toWorld, hw - 1.6, hw + 1.45, yTop + 0.05, yTop + 0.24, ...pierBrowStations(inst.length), 10, 0.82, true);
      // Seaward pier-head Manueline stepped octagonal Pedra Lioz Padrão plinth, iron fire-basket cresset beacon & Tripo treadwheel harbor crane
      beginSection('pier_beacon_and_crane');
      const bz = -hl + 2.1;
      emitCylinder(toWorld, 0, bz, yTop, yTop + 0.58, 1.55, 1.48, 8, 11, 0.88, true);
      emitCylinder(toWorld, 0, bz, yTop + 0.58, yTop + 0.78, 1.48, 1.12, 8, 11, 0.92, true);
      emitCylinder(toWorld, 0, bz, yTop + 0.78, yTop + 1.85, 1.12, 0.98, 8, 11, 0.86, true);
      emitCylinder(toWorld, 0, bz, yTop + 1.85, yTop + 2.08, 0.98, 0.34, 8, 11, 0.92, true);
      emitCylinder(toWorld, 0, bz, yTop + 2.08, yTop + 5.75, 0.34, 0.25, 12, 11, 0.88, true);
      emitCylinder(toWorld, 0, bz, yTop + 5.75, yTop + 6.18, 0.26, 0.52, 12, 11, 0.92, true);
      // Open wrought-iron fire-basket cresset cage with glowing pitch-pine embers
      emitCylinder(toWorld, 0, bz, yTop + 6.18, yTop + 6.32, 0.44, 0.48, 10, 18, 0.66, true);
      emitCylinder(toWorld, 0, bz, yTop + 6.32, yTop + 6.96, 0.38, 0.48, 10, 13, 0.92, true);
      emitCylinder(toWorld, 0, bz, yTop + 6.66, yTop + 6.72, 0.56, 0.58, 10, 18, 0.66, false);
      emitCylinder(toWorld, 0, bz, yTop + 7.06, yTop + 7.16, 0.64, 0.66, 10, 18, 0.68, false);
      for (let cRib = 0; cRib < 8; cRib++) {
        const ca = (cRib / 8) * Math.PI * 2;
        const rcx = Math.cos(ca), rcz = Math.sin(ca);
        emitLatheTube(
          toWorld,
          [rcx * 0.44, yTop + 6.20, bz + rcz * 0.44],
          [rcx * 0.65, yTop + 7.15, bz + rcz * 0.65],
          [[0, 0.035, 1], [1, 0.035, 1]],
          5,
          18,
          0.68,
          true
        );
      }
      // Tripo-generated 16th-century treadwheel harbor crane (Guindaste da Ribeira) with slung cargo cask
      const craneZ = pierCraneStation(inst.length);
      emitTripoHarborCrane(pushTri, toWorld, hw - 1.35, yTop, craneZ, 5.8, 0);
      emitCylinder(toWorld, hw + 1.30, craneZ - 0.12, yTop + 1.95, yTop + 5.55, 0.045, 0.045, 6, 18, 0.68, true);
      emitCylinder(toWorld, hw + 1.30, craneZ - 0.12, yTop + 1.15, yTop + 1.95, 0.42, 0.38, 10, 10, 0.76, true);
      emitCylinder(toWorld, hw + 1.30, craneZ - 0.12, yTop + 1.35, yTop + 1.42, 0.43, 0.43, 10, 18, 0.62, false);
    } else if (inst.prefabId === 'stone_quay_seawall' || inst.prefabId === 'stone_quay_arches') {
      // Continuous Colonial Stone Seawall & Wharf (Malecón y Muelle de Piedra):
      // Vertical dressed ashlar wall down below y = -4.2 m, level paved stone quay deck at y = +2.15 m,
      // octagonal dressed-stone miter joint piers at chord vertices, landing stairs, and mooring bollards.
      // Over a river's mouth the wall stands on piers instead, an arch to each bay, the river running through to the sea.
      const arched = inst.prefabId === 'stone_quay_arches';
      const quayBaseY = Math.min(yBase, -4.5);
      const quayDeckY = inst.isQuayRibbon ? 2.15 : Math.max(2.15, yTop);
      const yCoping = quayDeckY - 0.32;
      // Reserve the landward 4.8 m strip inside +hl for a physical sloped stone apron ramp (4.8 m run, 1.05 m drop ->
      // gentle 0.22 walkable grade reaching flush below 1.4 m town plazas with zero step lip, matching waterfrontDeckYAt 1:1)
      // while keeping 100% of quay geometry strictly inside its 12 m Cairn depth (leaving a 7.2 m level seawall promenade).
      const rampRun = Math.min(4.8, hl * 0.80), rampDrop = 1.05;
      const flatEndZ = hl - rampRun;
      if (arched) {
        emitQuayArches(toWorld, hw, hl, quayBaseY, yCoping);
        beginSection('quay_arch_piers');
      } else {
        beginSection('foundation_seawall_scarp');
        emitBox(toWorld, -hw, hw, quayBaseY, yCoping, -hl, flatEndZ, 11, 0.84, false, 0.0);
      }
      // A dressed-stone octagonal pier at its +x end, so that each joint of the run has one where it meets the next (its
      // sections all face the water one way, js/board-waterfront.js), never two drawn in one place.
      emitCylinder(toWorld, hw, -hl + 0.62, quayBaseY, quayDeckY + 0.52, 0.78, 0.74, 8, 11, 0.88, true);
      beginSection('quay_coping_deck_slab');
      // Level paved promenade from seawall coping to the landward apron break, plus dressed-stone bevel ramp to +hl.
      emitBox(toWorld, -hw, hw, yCoping, quayDeckY, -hl - 0.16, flatEndZ, 11, 0.93, true);
      const rz0 = flatEndZ, rz1 = hl + 0.08;
      const ry0 = quayDeckY, ry1 = quayDeckY - rampDrop, ryFoot = quayBaseY;
      const rTL = toWorld(-hw, ry0, rz0), rTR = toWorld(hw, ry0, rz0);
      const rBL = toWorld(-hw, ry1, rz1), rBR = toWorld(hw, ry1, rz1);
      const rFL = toWorld(-hw, ryFoot, rz1), rFR = toWorld(hw, ryFoot, rz1);
      const rSL = toWorld(-hw, ryFoot, rz0), rSR = toWorld(hw, ryFoot, rz0);
      pushQuad(rTL, rTR, rBR, rBL, 11, 0.90);
      pushQuad(rBL, rBR, rFR, rFL, 11, 0.82);
      pushQuad(rTL, rBL, rFL, rSL, 11, 0.84);
      pushQuad(rBR, rTR, rSR, rFR, 11, 0.84);
      const qs = Math.min(1, hw / 22);
      beginSection('quay_parapet_walls');
      if (hw >= 9) {
        emitBox(toWorld, -hw + 0.75, -hw * 0.48, quayDeckY, quayDeckY + 0.52, -hl, -hl + 0.95, 11, 0.89);
        emitBox(toWorld, -hw * 0.18, hw * 0.18, quayDeckY, quayDeckY + 0.52, -hl, -hl + 0.95, 11, 0.89);
        emitBox(toWorld, hw * 0.48, hw - 0.75, quayDeckY, quayDeckY + 0.52, -hl, -hl + 0.95, 11, 0.89);
      }
      beginSection('quay_landing_steps');
      // No stair is laid down before an arch, in the river's way.
      const stairPositions = arched ? [] : hw >= 14 ? [-hw * 0.33, hw * 0.33] : [0];
      for (const stairX of stairPositions) {
        const stairHalfW = Math.min(2.4, Math.max(1.2, 2.2 * qs));
        for (let stepIdx = 0; stepIdx < 5; stepIdx++) {
          const sy1 = quayDeckY - stepIdx * 0.40;
          const sy0 = sy1 - 0.44;
          const sz0 = -hl - 0.36 - stepIdx * 0.42;
          emitBox(toWorld, stairX - stairHalfW, stairX + stairHalfW, sy0, sy1, sz0, -hl + 1.05, 11, 0.78 - stepIdx * 0.04);
        }
      }
      beginSection('mooring_bollards');
      const bStep = Math.max(6.5, 11.5 * qs);
      for (let bx = -hw + 3.2; bx <= hw - 3.2; bx += bStep) {
        if (stairPositions.some((sx) => Math.abs(bx - sx) < 2.8)) continue;
        emitCylinder(toWorld, bx, -hl + 0.52, quayDeckY, quayDeckY + 0.64, 0.24, 0.20, 8, 11, 0.76, true);
        emitTripoDockCleat(pushTri, toWorld, bx, quayDeckY + 0.64, -hl + 0.52, 0.72, 0);
      }
    } else if (inst.prefabId === 'stone_quay_turn') {
      // The wedge of a quay where the shore turns: its wall from the footing to the coping and its deck over it, as the
      // sections either side of it; the inside of the turn at +z, its face the arc at -z.
      const quayBaseY = Math.min(yBase, -4.5), quayDeckY = Math.max(2.15, yTop), yCoping = quayDeckY - 0.32;
      beginSection('foundation_seawall_scarp');
      emitQuayTurnSector(toWorld, hw, hl, inst.length, 0, quayBaseY, yCoping, 0.84);
      beginSection('quay_coping_deck_slab');
      emitQuayTurnSector(toWorld, hw, hl, inst.length, 0.16, yCoping, quayDeckY, 0.93);
    } else if (inst.prefabId === 'casa_de_contratacion') {
      // Royal Customhouse (Casa de la Contratación): Bay-iterated radial stone voussoir waterfront loggia + 2nd-story cantilevered balcony
      const yPlinth = yGround + 0.85;
      beginSection('foundation_plinth');
      emitBox(toWorld, -hw - 0.85, hw + 0.85, yBase, yPlinth, -hl - 0.85, hl + 0.85, 11, 0.82);
      const loggiaD = 2.65;
      beginSection('customhouse_hall_walls');
      emitBox(toWorld, -hw, hw, yPlinth, yTop, -hl + loggiaD, hl, 12, 0.89);
      const yMid = yPlinth + (yTop - yPlinth) * 0.48;
      emitBox(toWorld, -hw, hw, yMid, yTop, -hl, -hl + loggiaD, 12, 0.91, true);
      emitBox(toWorld, -hw - 0.18, hw + 0.18, yMid - 0.22, yMid + 0.12, -hl - 0.18, hl + 0.18, 11, 0.88, true);
      emitCornerQuoins(toWorld, -hw, hw, yPlinth, yTop, -hl, hl, 6);
      // Iterate 4.2m stone arch bays along Z (never stretching arches into ellipses!)
      const bays = snapBays(inst.length - 1.6, 4.2, 3);
      const baySpan = (inst.length - 1.6) / bays;
      const archR = Math.min(1.32, baySpan * 0.36);
      for (let b = 0; b < bays; b++) {
        const bz = -hl + 0.8 + (b + 0.5) * baySpan;
        emitStoneArchZ(toWorld, -hw, -1, yPlinth, yPlinth + 2.05, archR, bz, 6);
        emitStoneArchZ(toWorld, hw, 1, yPlinth, yPlinth + 2.05, archR, bz, 6);
        emitFacadeBayZ(toWorld, -hw, -1, yPlinth, yMid, yTop, bz, true, false);
        emitFacadeBayZ(toWorld, hw, 1, yPlinth, yMid, yTop, bz, true, false);
      }
      // Waterfront colonnaded loggia piers supporting the overhanging upper floor at z = -hl
      const baysX = snapBays(inst.width - 1.6, 4.0, 2);
      const baySpanX = (inst.width - 1.6) / baysX;
      beginSection('loggia_arcade_piers');
      emitBox(toWorld, -hw, -hw + 0.72, yPlinth, yMid, -hl, -hl + 0.72, 11, 0.86, true);
      emitBox(toWorld, hw - 0.72, hw, yPlinth, yMid, -hl, -hl + 0.72, 11, 0.86, true);
      for (let k = 1; k < baysX; k++) {
        const px = -hw + 0.8 + k * baySpanX;
        emitCylinder(toWorld, px, -hl + 0.36, yPlinth, yMid - 0.14, 0.28, 0.24, 8, 11, 0.88, true);
        emitBox(toWorld, px - 0.36, px + 0.36, yMid - 0.24, yMid, -hl, -hl + 0.72, 11, 0.86, true);
      }
      // Iterate end-wall window bays along X: upper bays on -hl, ground rejas recessed inside loggia wall (-hl + loggiaD)
      for (let bxIdx = 0; bxIdx < baysX; bxIdx++) {
        const bx = -hw + 0.8 + (bxIdx + 0.5) * baySpanX;
        emitFacadeBayX(toWorld, -hl, -1, yPlinth, yMid, yTop, bx, true, false);
        emitFacadeBayX(toWorld, -hl + loggiaD, -1, yPlinth, yMid, yTop, bx, false, true);
        emitFacadeBayX(toWorld, hl, 1, yPlinth, yMid, yTop, bx, true, true);
      }
      emitBalustradeZ(toWorld, -hw, -1, yMid + 0.08, -hl + 0.8, hl - 0.8);
      emitBalustradeZ(toWorld, hw, 1, yMid + 0.08, -hl + 0.8, hl - 0.8);
      emitRoof(toWorld, -hw - 0.2, hw + 0.2, yTop, yTop + roofRise(Math.min(16, inst.width)), -hl - 0.2, hl + 0.2, 0.85, 0.22, 12);
    } else if (inst.prefabId === 'careening_shed') {
      // Open-sided timber boatyard pavilion on the beach (Atarazana / Carenero) iterating king-post roof trusses every 4.2m
      const yApron = yGround + 0.45;
      beginSection('foundation_apron');
      emitBox(toWorld, -hw - 0.6, hw + 0.6, yBase, yApron, -hl - 0.6, hl + 0.6, 10, 0.74);
      const cols = snapBays(inst.length - 2.0, 4.2, 4) + 1;
      for (let c = 0; c < cols; c++) {
        const cz = -hl + 1.0 + (c / (cols - 1)) * (inst.length - 2.0);
        beginSection('arcade_timber_columns');
        emitCylinder(toWorld, -hw + 0.58, cz, yApron, yTop, 0.28, 0.25, 6, 10, 0.78, true);
        emitCylinder(toWorld, hw - 0.58, cz, yApron, yTop, 0.28, 0.25, 6, 10, 0.78, true);
        beginSection('roof_kingpost_trusses');
        emitBox(toWorld, -hw + 0.2, hw - 0.2, yTop - 0.42, yTop, cz - 0.20, cz + 0.20, 10, 0.72, true);
        emitBox(toWorld, -0.18, 0.18, yTop, yTop + 1.85, cz - 0.18, cz + 0.18, 10, 0.70);
      }
      beginSection('pitch_furnace_and_capstan');
      emitBox(toWorld, -1.9, 1.9, yApron, yTop + 2.6, hl - 2.3, hl - 0.2, 11, 0.80, false, 0.48);
      emitCylinder(toWorld, 0, -hl + 2.6, yApron, yApron + 1.45, 0.68, 0.52, 8, 10, 0.76, true);
      emitBox(toWorld, -2.1, 2.1, yApron + 1.15, yApron + 1.32, -hl + 2.48, -hl + 2.72, 10, 0.82, true);
      emitRoof(toWorld, -hw, hw, yTop, yTop + roofRise(inst.width), -hl, hl, 0.78, 0.12, 10);
    } else if (inst.prefabId === 'royal_atarazanas_arsenal') {
      // Primitive #4: Reales Atarazanas / Almacenes de Naves Paralelas (Multi-Gable Parallel Vaulted Naval Arsenal)
      // Iterates K = round(W / 7.5m) parallel gabled masonry halls side-by-side (Seville / Veracruz / Havana)
      const yPlinth = yGround + 0.75;
      beginSection('foundation_plinth');
      emitBox(toWorld, -hw - 0.75, hw + 0.75, yBase, yPlinth, -hl - 0.75, hl + 0.75, 11, 0.82);
      const nGables = Math.max(2, Math.min(7, Math.round(inst.width / 7.5)));
      const naveW = inst.width / nGables;
      const navePeak = yTop + roofRise(naveW, 0.46);
      const nBaysZ = snapBays(inst.length - 2.0, 4.6, 4);
      const baySpanZ = (inst.length - 2.0) / nBaysZ;

      beginSection('arsenal_nave_walls');
      emitBox(toWorld, -hw, hw, yPlinth, yTop, -hl, hl, 12, 0.89);
      emitCornerQuoins(toWorld, -hw, hw, yPlinth, yTop, -hl, hl, 6);

      // Iterate parallel gabled roofs & seaward/landward stone arch ship/cargo portals for each nave
      for (let g = 0; g < nGables; g++) {
        const nx0 = -hw + g * naveW;
        const nx1 = nx0 + naveW;
        const nMidX = (nx0 + nx1) * 0.5;
        emitRoof(toWorld, nx0, nx1, yTop, navePeak, -hl, hl, 0.45, 0.0, 12);
        // Large arched shipway / cargo portal on both gable ends (-hl and +hl) + circular oculus window above
        const archR = Math.min(2.1, naveW * 0.32);
        emitStoneArchX(toWorld, -hl, -1, yPlinth, yPlinth + 2.8, archR, nMidX, 6);
        emitStoneArchX(toWorld, hl, 1, yPlinth, yPlinth + 2.8, archR, nMidX, 6);
        beginSection('facade_oculus_and_gutters');
        emitCylinder(toWorld, nMidX, -hl - 0.15, yTop - 1.4, yTop - 0.3, 0.58, 0.58, 6, 14, 0.42, true);
        emitCylinder(toWorld, nMidX, hl + 0.15, yTop - 1.4, yTop - 0.3, 0.58, 0.58, 6, 14, 0.42, true);
        if (g > 0) {
          // Shared valley gutter beam between adjacent parallel roofs
          emitBox(toWorld, nx0 - 0.24, nx0 + 0.24, yTop - 0.15, yTop + 0.18, -hl - 0.35, hl + 0.35, 11, 0.84, true);
        }
      }
      // Iterate exterior stepped masonry buttresses & side arched cargo bays along Z
      for (let b = 0; b <= nBaysZ; b++) {
        const bz = -hl + 1.0 + b * baySpanZ;
        beginSection('arsenal_buttresses');
        emitBox(toWorld, -hw - 0.65, -hw, yPlinth, yTop - 0.3, bz - 0.42, bz + 0.42, 11, 0.84, false, 0.16);
        emitBox(toWorld, hw, hw + 0.65, yPlinth, yTop - 0.3, bz - 0.42, bz + 0.42, 11, 0.84, false, 0.16);
        if (b < nBaysZ) {
          const pz = bz + baySpanZ * 0.5;
          emitStoneArchZ(toWorld, -hw, -1, yPlinth, yPlinth + 2.15, Math.min(1.18, baySpanZ * 0.32), pz, 6);
          emitStoneArchZ(toWorld, hw, 1, yPlinth, yPlinth + 2.15, Math.min(1.18, baySpanZ * 0.32), pz, 6);
        }
      }
    } else if (inst.prefabId === 'astillero_and_moored_hull') {
      // Primitive #12: Astillero con Carabela en Grada / Barco de Puerto (Foreshore Slipway & Carvel-Planked 16th-Century Caravel/Nau on the Stocks)
      const hullHW = Math.min(3.5, hw * 0.76);
      const hullHL = Math.min(11.2, hl * 0.84);
      const ySlip = yGround + 0.22;
      // Sloped stone & timber slipway bed (varadero) with transverse oak ground ways (sleepers) & centerline keel blocks (picadeiros)
      const nSleepers = snapBays(inst.length - 1.6, 2.0, 6);
      const sleeperSpan = (inst.length - 1.6) / nSleepers;
      beginSection('foundation_slipway_apron');
      emitBox(toWorld, -hullHW - 1.15, hullHW + 1.15, yBase, ySlip - 0.12, -hl, hl, 16, 0.78);
      beginSection('foundation_sleepers');
      for (let s = 0; s <= nSleepers; s++) {
        const sz = -hl + 0.8 + s * sleeperSpan;
        emitBox(toWorld, -hullHW - 0.90, hullHW + 0.90, ySlip - 0.12, ySlip + 0.14, sz - 0.20, sz + 0.20, 10, 0.68, true);
        if (Math.abs(sz) <= hullHL * 0.92) {
          // Centerline oak keel block (picadeiro) supporting the keel above the slipway
          emitBox(toWorld, -0.46, 0.46, ySlip + 0.14, ySlip + 0.68, sz - 0.24, sz + 0.24, 10, 0.64, true);
        }
      }
      // Heavy oak keel, curved forward stempost (-hullHL) with bowsprit stub, raked sternpost (+hullHL) & tucked stern transom
      const yKeel = ySlip + 0.68;
      const yMidWaist = yKeel + 2.55;
      beginSection('caravel_keel_and_posts');
      emitBox(toWorld, -0.24, 0.24, ySlip + 0.52, yKeel + 0.36, -hullHL - 0.15, hullHL + 0.10, 10, 0.64, true);
      // Curved stempost & rising bowsprit stub at bow (-Z)
      emitBox(toWorld, -0.22, 0.22, yKeel - 0.04, yMidWaist + 1.25, -hullHL - 0.55, -hullHL + 0.45, 10, 0.72, false, 0.10);
      emitBox(toWorld, -0.14, 0.14, yMidWaist + 0.85, yMidWaist + 1.65, -hullHL - 2.15, -hullHL - 0.15, 10, 0.76, true);
      // Raked sternpost & tapered round-tuck upper stern transom at stern (+Z)
      emitBox(toWorld, -0.22, 0.22, yKeel - 0.04, yMidWaist + 1.55, hullHL - 0.45, hullHL + 0.28, 10, 0.70, true);
      emitBox(toWorld, -hullHW * 0.48, hullHW * 0.48, yKeel + 1.35, yMidWaist + 1.65, hullHL - 0.36, hullHL + 0.18, 10, 0.74, true, 0.14);

      // Continuous carvel-planked lower hull (garboard, bilge & lower wale strakes) + curved futtock ribs (cuadernas) & diagonal bilge shores
      const nSec = 10;
      const secProfile = (idx) => {
        const u = idx / nSec; // 0 = bow (-hullHL), 1 = stern (+hullHL)
        const z = -hullHL * 0.92 + u * (hullHL * 1.84);
        // Full 16th-century Iberian nau/caravel beam curve (widest slightly forward of midships, tapered bow, tucked stern)
        const bowTaper = Math.pow(Math.max(0.02, Math.min(1, u / 0.38)), 0.72);
        const sternTaper = Math.pow(Math.max(0.18, Math.min(1, (1 - u) / 0.62)), 0.58);
        const beamFrac = Math.max(0.14, Math.min(1.0, bowTaper * sternTaper * 1.18));
        const bBilge = hullHW * 0.64 * beamFrac;
        const bWale = hullHW * 1.00 * beamFrac;
        const bGunwale = hullHW * 0.88 * beamFrac;
        const sheerLift = (u < 0.35 ? Math.pow((0.35 - u) / 0.35, 1.6) * 0.95 : Math.pow((u - 0.35) / 0.65, 1.5) * 1.45);
        const yB = yKeel + 0.72 + sheerLift * 0.22;
        const yW = yKeel + 1.78 + sheerLift * 0.58;
        const yG = yMidWaist + sheerLift;
        const bKeel = 0.22;
        const yK = yKeel + 0.12;
        return { u, z, bKeel, bBilge, bWale, bGunwale, yK, yB, yW, yG };
      };
      beginSection('caravel_sheer_strakes');
      for (let s = 0; s < nSec; s++) {
        const p0 = secProfile(s);
        const p1 = secProfile(s + 1);
        const kC0 = [0, yKeel + 0.12, p0.z];
        const kC1 = [0, yKeel + 0.12, p1.z];
        for (const side of [-1, 1]) {
          const b0 = toWorld(side * p0.bBilge, p0.yB, p0.z);
          const b1 = toWorld(side * p1.bBilge, p1.yB, p1.z);
          const w0 = toWorld(side * p0.bWale, p0.yW, p0.z);
          const w1 = toWorld(side * p1.bWale, p1.yW, p1.z);
          const g0 = toWorld(side * p0.bGunwale, p0.yG, p0.z);
          const g1 = toWorld(side * p1.bGunwale, p1.yG, p1.z);
          const k0 = toWorld(side * 0.20, kC0[1], kC0[2]);
          const k1 = toWorld(side * 0.20, kC1[1], kC1[2]);
          if (side > 0) {
            pushQuad(k0, k1, b1, b0, 10, 0.68);
            pushQuad(b0, b1, w1, w0, 10, 0.76);
            // Plank bow & stern castle quarters up to the gunwale; leave midships upper futtocks open so ribs show Under-Construction character
            if (s <= 2 || s >= nSec - 3) {
              pushQuad(w0, w1, g1, g0, 10, 0.82);
            }
          } else {
            pushQuad(k1, k0, b0, b1, 10, 0.68);
            pushQuad(b1, b0, w0, w1, 10, 0.76);
            if (s <= 2 || s >= nSec - 3) {
              pushQuad(w1, w0, g0, g1, 10, 0.82);
            }
          }
        }
      }
      // Curved oak futtock ribs (cuadernas), deck cross-beams (vaus) & diagonal timber bilge shores (escoras) along the hull
      for (let s = 1; s < nSec; s++) {
        const p = secProfile(s);
        beginSection('caravel_rib_frames');
        for (const side of [-1, 1]) {
          const pk = [side * p.bKeel, p.yK + 0.14, p.z];
          const pb = [side * p.bBilge * 0.96, p.yB, p.z];
          const pw = [side * p.bWale * 0.96, p.yW, p.z];
          const pg = [side * p.bGunwale * 0.96, p.yG + 0.24, p.z];
          emitLatheTube(toWorld, pk, pb, [[0, 0.13, 1], [1, 0.12, 1]], 6, 10, 0.76, true);
          emitLatheTube(toWorld, pb, pw, [[0, 0.12, 1], [1, 0.11, 1]], 6, 10, 0.78, false);
          emitLatheTube(toWorld, pw, pg, [[0, 0.11, 1], [1, 0.09, 1]], 6, 10, 0.80, false);
        }
        // Deck cross-beam (vau) & central hanging knee
        emitBox(toWorld, -p.bWale * 0.94, p.bWale * 0.94, p.yW - 0.14, p.yW + 0.06, p.z - 0.10, p.z + 0.10, 10, 0.74, true);
        if (s % 2 === 1) {
          // Angled cylindrical bilge shore poles (escoras) wedged from slipway sleepers against the hull wales
          emitLatheTube(
            toWorld,
            [-p.bWale - 0.95, ySlip + 0.08, p.z],
            [-p.bWale * 0.98, p.yW - 0.08, p.z],
            [[0, 0.10, 1], [1, 0.09, 1]],
            6,
            10,
            0.68,
            true
          );
          emitLatheTube(
            toWorld,
            [p.bWale + 0.95, ySlip + 0.08, p.z],
            [p.bWale * 0.98, p.yW - 0.08, p.z],
            [[0, 0.10, 1], [1, 0.09, 1]],
            6,
            10,
            0.68,
            true
          );
        }
      }
      // A-frame timber sheerlegs hoist, pitch cauldron on masonry hearth & stacked seasoning oak planks beside the slipway
      beginSection('sheerlegs_crane_and_pitch_cauldron');
      const shZ = hl * 0.72;
      emitLatheTube(toWorld, [-2.1, ySlip - 0.14, shZ + 0.6], [0, ySlip + 6.2, shZ - 0.4], [[0, 0.15, 1], [1, 0.11, 1]], 6, 10, 0.74, true);
      emitLatheTube(toWorld, [2.1, ySlip - 0.14, shZ + 0.6], [0, ySlip + 6.2, shZ - 0.4], [[0, 0.15, 1], [1, 0.11, 1]], 6, 10, 0.74, true);
      emitLatheTube(toWorld, [0, ySlip - 0.14, shZ + 2.4], [0, ySlip + 6.2, shZ - 0.4], [[0, 0.13, 1], [1, 0.10, 1]], 6, 10, 0.70, true);
      emitCylinder(toWorld, -hw + 1.05, hl * 0.52, ySlip - 0.14, ySlip + 0.42, 0.76, 0.74, 8, 11, 0.80, true);
      emitCylinder(toWorld, -hw + 1.05, hl * 0.52, ySlip + 0.40, ySlip + 1.12, 0.62, 0.72, 10, 18, 0.66, true);
      emitBox(toWorld, hw - 1.55, hw - 0.45, ySlip - 0.14, ySlip + 0.36, -hl * 0.42, hl * 0.32, 10, 0.74, true);
      emitBox(toWorld, hw - 1.45, hw - 0.55, ySlip + 0.34, ySlip + 0.72, -hl * 0.36, hl * 0.26, 10, 0.78, true);
    } else if (inst.prefabId === 'open_lonja_loggia') {
      // A merchants' exchange: an open stone arcade on Tuscan columns all round, under an entablature and a hipped roof.
      const yPlinth = yGround + 0.85;
      beginSection('foundation_plinth');
      emitBox(toWorld, -hw - 0.85, hw + 0.85, yBase, yPlinth - 0.22, -hl - 0.85, hl + 0.85, 11, 0.82);
      emitBox(toWorld, -hw - 0.35, hw + 0.35, yPlinth - 0.22, yPlinth, -hl - 0.35, hl + 0.35, 16, 0.88, true);
      // Entablature frieze & cornice beam supported on iterated Tuscan stone columns & radial arches around all 4 sides
      const ySpring = yPlinth + (yTop - yPlinth) * 0.56;
      beginSection('lonja_entablature_walls');
      emitBox(toWorld, -hw, hw, ySpring + 1.15, yTop, -hl, hl, 11, 0.90, true);
      // Shadowed interior vault core recessed slightly behind the perimeter colonnade
      beginSection('interior_vault_core');
      emitBox(toWorld, -hw + 1.4, hw - 1.4, yPlinth, ySpring + 1.15, -hl + 1.4, hl - 1.4, 12, 0.78);

      const nBaysZ = snapBays(inst.length - 1.4, 4.0, 4);
      const baySpanZ = (inst.length - 1.4) / nBaysZ;
      const archRZ = Math.min(1.35, baySpanZ * 0.36);
      for (let b = 0; b <= nBaysZ; b++) {
        const cz = -hl + 0.7 + b * baySpanZ;
        beginSection('arcade_columns');
        emitCylinder(toWorld, -hw + 0.45, cz, yPlinth, ySpring + 1.15, 0.34, 0.30, 8, 11, 0.91, true);
        emitCylinder(toWorld, hw - 0.45, cz, yPlinth, ySpring + 1.15, 0.34, 0.30, 8, 11, 0.91, true);
        if (b < nBaysZ) {
          const bz = cz + baySpanZ * 0.5;
          emitStoneArchZ(toWorld, -hw, -1, yPlinth, ySpring, archRZ, bz, 6);
          emitStoneArchZ(toWorld, hw, 1, yPlinth, ySpring, archRZ, bz, 6);
        }
      }
      const nBaysX = snapBays(inst.width - 1.4, 4.0, 2);
      const baySpanX = (inst.width - 1.4) / nBaysX;
      const archRX = Math.min(1.35, baySpanX * 0.36);
      for (let bxIdx = 0; bxIdx < nBaysX; bxIdx++) {
        const bx = -hw + 0.7 + (bxIdx + 0.5) * baySpanX;
        emitStoneArchX(toWorld, -hl, -1, yPlinth, ySpring, archRX, bx, 6);
        emitStoneArchX(toWorld, hl, 1, yPlinth, ySpring, archRX, bx, 6);
      }
      emitRoof(toWorld, -hw, hw, yTop, yTop + roofRise(Math.min(14, inst.width)), -hl, hl, 0.85, 0.24, 11);
    } else if (inst.prefabId === 'royal_warehouse') {
      // Royal Warehouse (Almacén Real): Bay-iterated buttressed masonry hall with radial stone voussoir cargo portals
      const yPlinth = yGround + 0.68;
      const whHW = Math.min(7.8, hw);
      beginSection('foundation_plinth');
      emitBox(toWorld, -hw - 0.65, hw + 0.65, yBase, yPlinth, -hl - 0.65, hl + 0.65, 11, 0.80);
      beginSection('warehouse_hall_walls');
      emitBox(toWorld, -whHW, whHW, yPlinth, yTop, -hl, hl, 12, 0.88);
      emitCornerQuoins(toWorld, -whHW, whHW, yPlinth, yTop, -hl, hl, 5);
      const nBays = snapBays(inst.length - 2.0, 4.6, 4);
      const baySpan = (inst.length - 2.0) / nBays;
      for (let b = 0; b <= nBays; b++) {
        const bz = -hl + 1.0 + b * baySpan;
        beginSection('warehouse_buttresses');
        emitBox(toWorld, -whHW - 0.55, -whHW, yPlinth, yTop - 0.25, bz - 0.40, bz + 0.40, 11, 0.83, false, 0.12);
        emitBox(toWorld, whHW, whHW + 0.55, yPlinth, yTop - 0.25, bz - 0.40, bz + 0.40, 11, 0.83, false, 0.12);
        if (b < nBays) {
          const pz = bz + baySpan * 0.5;
          const archR = Math.min(1.18, baySpan * 0.32);
          emitStoneArchZ(toWorld, -whHW, -1, yPlinth, yPlinth + 2.25, archR, pz, 6);
          emitStoneArchZ(toWorld, whHW, 1, yPlinth, yPlinth + 2.25, archR, pz, 6);
          beginSection('facade_clerestory_windows');
          emitBox(toWorld, -whHW - 0.08, whHW + 0.08, yPlinth + 4.45, yTop - 0.85, pz - 0.62, pz + 0.62, 14, 0.42);
        }
      }
      emitRoof(toWorld, -whHW, whHW, yTop, yTop + roofRise(whHW * 2), -hl, hl, 0.78, 0.15, 12);
    } else {
      throw Error(`No builder draws ${inst.prefabId}`);
    }
    flushSection();
  }

  const outVertices = new Float32Array(verts);
  const outIndices = new Uint32Array(indices);
  const partAssembly = createPartAssemblyCatalog({ domain: 'building', modelId: prefabId, vertices: outVertices, vertexStride: 8, indices: outIndices, groups });
  return { vertices: outVertices, indices: outIndices, groups, partAssembly, instanceCount: 1, triangleCount: indices.length / 3, bounds };
}

export function synthesizeCoastalBiome(regionSpec, heights, beaches = null, portPlacement = null, satelliteData = null) {
  const region = resolveGlobalCoastalRegion(regionSpec);
  const m = region.biomeSize;
  const span = region.span;
  const seed = (region.vegetationSeed ^ 0x7f4a7c15) >>> 0;
  const beachData = beaches ?? synthesizeCoastalBeaches(region, heights, satelliteData);
  const mask = new Uint8Array(m * m);

  const is1550Ortho = Boolean(satelliteData?.is1550Orthophoto);
  const isTropBiome = region.climate === 'tropical' || region.climate === 'subtropical';
  const minTreeElev = is1550Ortho ? 1.1 : isTropBiome ? 1.15 : 1.55;
  const climBiome = estimateLocalClimateProfile(region.latitude, region.longitude, region);
  const isArid = (climBiome?.climate ?? region.climate) === 'arid';
  const maxBiomeTreeElev = Math.min(860, Math.max(0, (climBiome.warmestMonthTempC - 9.2) / 0.0065));
  const isExposedFjordBiome = region.climate === 'subpolar' || region.coastalArchetype === 'fjord-cliff';
  // Long-settled country bears what its people grow, not what a satellite sees there today.
  const country = portPlacement?._resolvedCountry ?? oldWorldCountry(region, heights, portPlacement);

  for (let j = 0; j < m; j++) {
    const v = (j + 0.5) / m;
    const z = region.z + (v - 0.5) * span;
    for (let i = 0; i < m; i++) {
      const u = (i + 0.5) / m;
      const x = region.x + (u - 0.5) * span;
      const idx = j * m + i;
      const h = terrainSample(heights, x, z, region);
      if (h < minTreeElev || h > maxBiomeTreeElev || beachData.swashMask[idx] > 80 || beachData.drySandMask[idx] > 140) {
        mask[idx] = 0;
        continue;
      }
      if (portPlacement) {
        const distPort = Math.hypot(x - portPlacement.center.x, z - portPlacement.center.z);
        const clearEnvelope = !portClearanceEnvelope(portPlacement, x, z, is1550Ortho ? 8 : 10);
        const clearCircle =
          !portPlacement.hasIndigenousSettlement &&
          distPort < portPlacement.clearRadius * 0.68;
        if (clearEnvelope || clearCircle) {
          mask[idx] = 0;
          continue;
        }
      }
      const sx = (coastalSampleClamped(heights, x + 12, z, region) - coastalSampleClamped(heights, x - 12, z, region)) / 24;
      const sz = (coastalSampleClamped(heights, x, z + 12, region) - coastalSampleClamped(heights, x, z - 12, region)) / 24;
      const slope = Math.hypot(sx, sz);
      const cloudForestBoost = region.coastalArchetype === 'volcanic-island' ? coastalSmoothstep(120, 340, h) * 0.22 : 0;
      const maxVegSlope = isExposedFjordBiome ? 0.56 : 0.88 + cloudForestBoost;
      const lowBluffMaxSlope = isExposedFjordBiome ? 0.40 : isTropBiome ? 0.64 : 0.52;
      if (slope > maxVegSlope || (h < 16 && slope > lowBluffMaxSlope)) {
        mask[idx] = 0;
        continue;
      }
      if (typeof country?.landAt === 'function') {
        const slopeFade = coastalSmoothstep(isTropBiome ? 0.94 : 0.84, isTropBiome ? 0.54 : 0.32, slope);
        mask[idx] = Math.round(255 * country.landAt(x, z, slope).vegetation * slopeFade);
        continue;
      }
      if (region.coastalArchetype === 'river-corridor') {
        const { inland, along } = coastalFrame(region, x, z);
        const cInland = riverCorridorCenterInland(along);
        const bankDist = Math.abs(inland - cInland);
        // Fertile irrigated Nile floodplain ("Kemet") hugs both riverbanks (h <= 7.8 m);
        // zero trees on the arid Giza Limestone Plateau escarpment & Saharan desert (inland > 455 or h > 8.0 m).
        const onWestFloodplain = inland > cInland + 195 && inland < 455 && h <= 7.8;
        const onEastFloodplain = inland < cInland - 195 && inland > -1720 && h <= 7.8;
        // Keep a clear royal ceremonial sightline from the Royal Giza Harbor toward Valley Temple, Sphinx & Pyramids.
        const inRoyalSightline =
          region.id === 'giza-nile' &&
          inland > 180 &&
          inland < 560 &&
          along > -195 &&
          along < 45;
        if ((onWestFloodplain || onEastFloodplain) && !inRoyalSightline) {
          const patchN = coastalFbm2D(u * 8.5 + 1.9, v * 8.5 - 2.4, seed, 3);
          const nearBank = coastalSmoothstep(420, 220, bankDist);
          const groveProb = Math.min(0.92, (0.34 + 0.44 * nearBank) * (0.65 + 0.55 * patchN) * coastalSmoothstep(7.8, 4.2, h));
          mask[idx] = Math.max(0, Math.min(255, Math.round(255 * groveProb)));
        } else {
          mask[idx] = 0;
        }
        continue;
      }
      const patchNoise = coastalFbm2D(u * 6.5 + 1.9, v * 6.5 - 2.4, seed, 4);
      const moisture =
        coastalSmoothstep(minTreeElev, 2.8, h) *
        coastalSmoothstep(maxVegSlope - 0.04, 0.30 + cloudForestBoost * 0.85, slope);
      const proceduralVeg = Math.min(1, moisture * (0.84 + 0.32 * patchNoise));
      const sat = sampleSatelliteEquirectangular(satelliteData, u, v);
      let vegProb = proceduralVeg;
      if (sat) {
        if (is1550Ortho) {
          // Top-down 1550 map is ground truth: bake forest into all green forest/canopy areas of the map,
          // and keep dirt plazas, streets, courtyards, beaches, and building roofs open.
          const isForest1550 =
            sat.greenness > 0.036 ||
            (sat.g >= sat.r - 3 && sat.g > sat.b + 6 && sat.luma >= 16 && sat.luma <= 148);
          const isWarmClearingOrRoof =
            (sat.r > sat.g + 8 && sat.r > sat.b + 18) || sat.sandChroma > 0.34;
          vegProb =
            isForest1550 && !isWarmClearingOrRoof
              ? Math.min(1, 0.72 + sat.greenness * 1.15) * coastalSmoothstep(0.84, 0.32, slope)
              : 0;
        } else {
          // Combine 2026 satellite spectral excess-green index with 1550s historical reforestation
          // of modern urban concrete/roofs so natural bare rocky cliffs/talus stay open while cities revert to jungle.
          const satGreen = Math.min(1, sat.greenness * 1.25);
          if (sat.isOpenWater && h < 3.5) {
            vegProb = 0;
          } else {
            // In humid/non-arid climates, warm tan/pink high-elevation concrete rooftops & bare hillside excavations
            // (e.g. modern Macau, Rio, Manila, Havana hills) must NEVER be misclassified as foreshore beach sand!
            const isShoreSand = isArid || h < 9.5;
            const isModernHillUrban =
              !isArid &&
              h > 6.5 &&
              ((slope < 0.56 && sat.isUrban) ||
                (slope < 0.72 && sat.greenness < 0.085 && sat.luma > 94));
            const isBareRockOrTalus =
              !sat.isUrban && !isModernHillUrban && sat.greenness < 0.065 && (sat.r >= sat.g * 0.98 || slope > 0.34);
            const restoredUrban =
              (isModernHillUrban || (sat.isUrban && h > 1.6 && slope < 0.55 && (!isShoreSand || sat.sandChroma < 0.35)))
                ? (0.76 + 0.22 * patchNoise) * moisture
                : 0;
            const naturalVeg = isBareRockOrTalus
              ? satGreen * 0.35
              : Math.max(satGreen, proceduralVeg * (slope > 0.36 ? 0.45 : 0.78));
            vegProb = Math.max(naturalVeg, restoredUrban) * coastalSmoothstep(0.84, 0.32, slope);
          }
        }
      }
      mask[idx] = Math.max(0, Math.min(255, Math.round(255 * vegProb)));
    }
  }
  return mask;
}

const coastalYieldFrame = () =>
  typeof requestAnimationFrame === 'function'
    ? new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))
    : Promise.resolve();

function createCoastalAlbedoSynthesizer(
  regionSpec,
  heights,
  beaches = null,
  portPlacement = null,
  biome = null,
  satelliteData = null,
  shoreDist = null
) {
  const region = resolveGlobalCoastalRegion(regionSpec);
  const size = region.albedoSize;
  const n = region.size;
  const span = region.span;
  const seed = (region.vegetationSeed ^ 0x9e3779b9) >>> 0;
  const distInfo = shoreDist ?? computeCoastalShoreDistances(heights, n, span, 0.25);
  const beachData = beaches ?? synthesizeCoastalBeaches(region, heights, satelliteData, distInfo);
  const biomeMask = biome ?? synthesizeCoastalBiome(region, heights, beachData, portPlacement, satelliteData);
  const rgba = new Uint8Array(size * size * 4);
  // A board's country shows its 1550 geography, not what a satellite sees there today.
  const country = portPlacement?._resolvedCountry ?? oldWorldCountry(region, heights, portPlacement);
  // Regional bioclimatic palette so open procedural hillsides & neighbor tiles match primary boards & meadows seamlessly.
  const climateProfile = estimateLocalClimateProfile(region.latitude, region.longitude, region);
  const climateZone = climateProfile?.climate ?? region.climate ?? 'tropical';
  const isMediterranean = climateZone === 'mediterranean';
  const isPolarIce = Boolean(region?.seaIce) || climateProfile?.koppenCode === 'EF' || Math.abs(region.latitude ?? 0) >= 59.5;
  const isSubpolar = !isPolarIce && (climateZone === 'subpolar' || climateProfile?.koppenCode === 'ET');
  const isTemperate = !isPolarIce && !isSubpolar && (climateZone === 'temperate' || climateZone === 'boreal');
  const isArid = climateZone === 'arid';
  const isHyperAridDesert = Boolean(climateProfile?.isHyperAridDesert) || climateProfile?.koppenCode === 'BWh' || climateProfile?.koppenCode === 'BWk' || (isArid && (climateProfile?.annualPrecipMm ?? 999) < 260);
  const coastProv = resolveGeographicCoastalProvince(region);
  const geology = region.geology ?? estimateGlobalGeologyProfile(region);
  const geoStyle = geology.bedrockStyle;
  const isGlaciatedRocky = coastProv.province === 'glaciated-rocky' || geology.glaciated >= 0.55;
  const isVolcanicCoast = geoStyle === 'volcanic-basalt' || coastProv.province === 'volcanic-steep' || region.coastalArchetype === 'volcanic-island';
  const isChalkCoast = geoStyle === 'chalk';
  const isStriatedMeta = geoStyle === 'striated-metamorphic';
  const isGraniticCoast = geoStyle === 'granitic';
  const isRedSandstone = geoStyle === 'red-sandstone';
  // Cold northern / glaciated / estuarine seabeds are dark wet granite cobble & kelp-shelf silt, never bright Bahamas cyan sand!
  const coldBed = Math.max(
    coastalSmoothstep(24, 40, Math.abs(region.latitude ?? 18)),
    isGlaciatedRocky || coastProv.province === 'estuarine-riverine' ? 0.94 : 0
  ) * (isChalkCoast ? 0.28 : 1);

  const runRows = (jStart, jEnd) => {
  for (let j = jStart; j < jEnd; j++) {
    const v = (j + 0.5) / size;
    const z = region.z + (v - 0.5) * span;
    const gj = Math.min(n - 1, Math.max(0, Math.round(v * (n - 1))));
    for (let i = 0; i < size; i++) {
      const u = (i + 0.5) / size;
      const x = region.x + (u - 0.5) * span;
      const gi = Math.min(n - 1, Math.max(0, Math.round(u * (n - 1))));
      const inlandM = distInfo.distWater[gj * n + gi];
      const h = terrainSample(heights, x, z, region);
      const sandNoise = (coastalFbm2D(u * 22 + 3.1, v * 22 - 1.7, seed, 3) - 0.5) * 2;
      if (h <= -0.45) {
        const shallow = coastalSmoothstep(-26, -0.6, h);
        const tropR = 26 + shallow * 116 + sandNoise * 5;
        const tropG = 56 + shallow * 112 + sandNoise * 5;
        const tropB = 72 + shallow * 76 + sandNoise * 4;
        const coldR = 12 + shallow * 26 + sandNoise * 4;
        const coldG = 22 + shallow * 24 + sandNoise * 4;
        const coldB = 22 + shallow * 14 + sandNoise * 3;
        const shoalR = tropR * (1 - coldBed) + coldR * coldBed;
        const shoalG = tropG * (1 - coldBed) + coldG * coldBed;
        const shoalB = tropB * (1 - coldBed) + coldB * coldBed;
        const outIdx = (j * size + i) * 4;
        rgba[outIdx] = Math.max(0, Math.min(255, Math.round(shoalR)));
        rgba[outIdx + 1] = Math.max(0, Math.min(255, Math.round(shoalG)));
        rgba[outIdx + 2] = Math.max(0, Math.min(255, Math.round(shoalB)));
        rgba[outIdx + 3] = 255;
        continue;
      }
      const hl = coastalSampleClamped(heights, x - 8, z, region);
      const hr = coastalSampleClamped(heights, x + 8, z, region);
      const hd = coastalSampleClamped(heights, x, z - 8, region);
      const hu = coastalSampleClamped(heights, x, z + 8, region);
      const sx = (hr - hl) / 16;
      const sz = (hu - hd) / 16;
      const slope = Math.hypot(sx, sz);
      // Local landform curvature (positive on ridge crests/spurs, negative in damp hollows/ravines)
      // and solar slope aspect (warm sun-baked south-west flanks vs cool damp north-east slopes).
      const curv = Math.max(-1, Math.min(1, (h - 0.25 * (hl + hr + hd + hu)) * 0.42));
      const hemiSign = (region.latitude ?? 18) >= 0 ? 1 : -1;
      const sunAspect = Math.max(-1, Math.min(1, (-sz * hemiSign * 0.72 + sx * 0.48) * 1.35));

      const veg = vegetationProbability(biomeMask, region.biomeSize, u, v);
      const fineGrain = (coastalValueNoise2D(u * 68, v * 68, seed ^ 0x55aa55aa) - 0.5) * 14;
      const canopyMottle = (coastalFbm2D(x * 0.0085, z * 0.0085, seed ^ 0x3c6ef372, 3) - 0.5) * 2;

      // Base inland colour: continuous blend between climate-appropriate pasture/heath, baked canopy domes, and stratified cliff stone
      const canopyBlend = coastalSmoothstep(0.08, 0.72, veg);
      const pastureWarm = coastalSmoothstep(
        0.22,
        0.78,
        coastalFbm2D(x * 0.0032 + 1.9, z * 0.0032 - 2.3, 0x2f6e2b1d, 3) + canopyMottle * 0.16 + sunAspect * 0.12 + curv * 0.10,
      );
      let soilR = 76 + pastureWarm * 26 + curv * 8 + sandNoise * 6 + fineGrain * 0.25;
      let soilG = 84 + pastureWarm * 14 + curv * 5 + sandNoise * 6 + fineGrain * 0.28;
      let soilB = 50 + pastureWarm * 12 + curv * 3 + sandNoise * 4 + fineGrain * 0.18;
      let lushBaseR = 22;
      let lushBaseG = 52;
      let lushBaseB = 22;
      let forestBlend = canopyBlend;
      if (isPolarIce) {
        // Antarctic & high-Arctic glaciated basalt coastline: bare dark wet volcanic basalt, glacial moraine scree,
        // and pale wind-packed coastal snowfields — never tropical green grass.
        const snowDrift = coastalSmoothstep(0.28, 0.76, (1 - slope * 1.45) + curv * 0.25 + sandNoise * 0.18);
        soilR = 62 + snowDrift * 142 + curv * 8 + fineGrain * 0.22;
        soilG = 66 + snowDrift * 146 + curv * 8 + fineGrain * 0.24;
        soilB = 74 + snowDrift * 148 + curv * 8 + fineGrain * 0.26;
        lushBaseR = 54;
        lushBaseG = 58;
        lushBaseB = 66;
        forestBlend = 0;
      } else if (isSubpolar) {
        // Subantarctic / Tierra del Fuego / Cape Horn headland: dark wet volcanic rock, windswept peat & muted russet tussock.
        soilR = 68 + pastureWarm * 26 + curv * 8 + sandNoise * 5 + fineGrain * 0.24;
        soilG = 72 + pastureWarm * 18 + curv * 6 + sandNoise * 4 + fineGrain * 0.26;
        soilB = 56 + pastureWarm * 12 + curv * 5 + sandNoise * 4 + fineGrain * 0.22;
        lushBaseR = 46;
        lushBaseG = 56;
        lushBaseB = 38;
        forestBlend = coastalSmoothstep(0.65, 0.96, canopyBlend) * 0.45;
      } else if (isMediterranean) {
        // Warm Iberian Mediterranean pasture & olive-fescue hillsides matching board-stamp.js & meadow sward
        const oliveMix = coastalSmoothstep(0.08, 0.55, canopyBlend);
        soilR = 104 + pastureWarm * 42 - oliveMix * 12 + curv * 10 + sandNoise * 5 + fineGrain * 0.25;
        soilG = 108 + pastureWarm * 24 - oliveMix * 5 + curv * 6 + sandNoise * 5 + fineGrain * 0.28;
        soilB = 62 + pastureWarm * 20 - oliveMix * 6 + curv * 4 + sandNoise * 3 + fineGrain * 0.18;
        lushBaseR = 40;
        lushBaseG = 72;
        lushBaseB = 36;
        // Keep open non-forested slopes (canopyBlend < 0.55) in warm Mediterranean pasture; transition to oak/pine canopy only on dense woods
        forestBlend = coastalSmoothstep(0.45, 0.90, canopyBlend);
      } else if (isTemperate) {
        const meadowMix = coastalSmoothstep(0.08, 0.55, canopyBlend);
        // Sub-boreal & glaciated northern coasts (Maine, Scotland, Nova Scotia) read as cool olive-moss,
        // tawny coastal sedge, and russet heath — never flat bright Mediterranean green.
        const borea = coldBed * (isGlaciatedRocky ? 0.92 : 0.60);
        soilR = (94 - borea * 12) + pastureWarm * (26 + borea * 14) - meadowMix * 10 + curv * 8 + sandNoise * 5 + fineGrain * 0.24;
        soilG = (108 - borea * 22) + pastureWarm * (14 - borea * 4) - meadowMix * 4 + curv * 5 + sandNoise * 5 + fineGrain * 0.28;
        soilB = (60 - borea * 10) + pastureWarm * 12 - meadowMix * 6 + curv * 3 + sandNoise * 3 + fineGrain * 0.18;
        lushBaseR = 34 - borea * 10;
        lushBaseG = 66 - borea * 18;
        lushBaseB = 34 - borea * 6;
        forestBlend = coastalSmoothstep(0.42, 0.88, canopyBlend);
      } else if (isArid) {
        if (isHyperAridDesert) {
          // True Arabian / Saharan / Hormuzi / Atacama desert: sunlit golden-ochre dune sand, pale caliche flats,
          // and warm terracotta-sandstone reg ridges — zero olive-green European meadow tint!
          const dunePatch = coastalSmoothstep(0.24, 0.78, coastalFbm2D(x * 0.0065 + 4.3, z * 0.0065 - 3.1, seed ^ 0x71e3a129, 3) + curv * 0.16);
          const regPatch = coastalSmoothstep(0.32, 0.80, pastureWarm + slope * 0.65);
          soilR = 188 + dunePatch * 30 - regPatch * 14 + curv * 10 + sandNoise * 7 + fineGrain * 0.34;
          soilG = 152 + dunePatch * 24 - regPatch * 22 + curv * 7 + sandNoise * 6 + fineGrain * 0.28;
          soilB = 100 + dunePatch * 16 - regPatch * 16 + curv * 4 + sandNoise * 5 + fineGrain * 0.22;
          lushBaseR = 98;
          lushBaseG = 94;
          lushBaseB = 56;
          forestBlend = coastalSmoothstep(0.62, 0.96, canopyBlend) * 0.72;
          // Irrigated river-corridor floodplain ("Kemet" vs "Deshret"): emerald green river valley abruptly
          // contrasting with the golden Saharan plateau & dunes!
          if (region.coastalArchetype === 'river-corridor') {
            const cf = coastalFrame(region, x, z);
            const cInland = riverCorridorCenterInland(cf.along);
            const westValley = cf.inland > cInland + 185 ? 1 - coastalSmoothstep(420, 495, cf.inland) : 0;
            const eastValley = cf.inland < cInland - 185 ? 1 - coastalSmoothstep(-1550, -1950, cf.inland) : 0;
            const kemetMask = Math.max(westValley, eastValley) * coastalSmoothstep(8.2, 4.2, h) * coastalSmoothstep(0.3, 1.3, h);
            if (kemetMask > 0.01) {
              const fieldPatch = coastalFbm2D(x * 0.0082 + 1.1, z * 0.0082 - 2.3, seed ^ 0x55123, 3);
              const kemetR = 54 + fieldPatch * 36 + fineGrain * 0.24;
              const kemetG = 94 + fieldPatch * 34 + fineGrain * 0.30;
              const kemetB = 38 + fieldPatch * 16 + fineGrain * 0.16;
              soilR = soilR * (1 - kemetMask) + kemetR * kemetMask;
              soilG = soilG * (1 - kemetMask) + kemetG * kemetMask;
              soilB = soilB * (1 - kemetMask) + kemetB * kemetMask;
              lushBaseR = 32;
              lushBaseG = 68;
              lushBaseB = 26;
              forestBlend = Math.max(forestBlend, coastalSmoothstep(0.20, 0.78, canopyBlend) * kemetMask);
            }
          }
        } else {
          // Semi-arid steppe / dry Mediterranean-Saharan fringe (Algiers, Gorée, Cape Verde uplands)
          soilR = 166 + pastureWarm * 28 + curv * 10 + sandNoise * 6 + fineGrain * 0.30;
          soilG = 140 + pastureWarm * 20 + curv * 7 + sandNoise * 5 + fineGrain * 0.25;
          soilB = 92 + pastureWarm * 14 + curv * 4 + sandNoise * 4 + fineGrain * 0.20;
          lushBaseR = 76;
          lushBaseG = 84;
          lushBaseB = 48;
          forestBlend = coastalSmoothstep(0.52, 0.92, canopyBlend) * 0.85;
        }
      }
      // Concave hollows & shaded north flanks carry slightly deeper humus/moss tone; dry crests lift warm stone/grass.
      const topoTone = 1 + curv * 0.08 + sunAspect * 0.04;
      soilR *= topoTone;
      soilG *= 1 + curv * 0.05 + sunAspect * 0.02;
      soilB *= 1 + curv * 0.04 - sunAspect * 0.03;
      let lushR = lushBaseR + 4 + canopyMottle * 6 + fineGrain * 0.30;
      let lushG = lushBaseG + 6 + canopyMottle * 10 + fineGrain * 0.40;
      let lushB = lushBaseB + 4 + canopyMottle * 5 + fineGrain * 0.25;
      if (forestBlend > 0.01) {
        // Multi-scale baked distant canopy domes: ~11m mid-story crowns + ~24m emergent crowns
        const c1 = coastalValueNoise2D(x * 0.088 + canopyMottle * 0.7, z * 0.088 - canopyMottle * 0.7, seed ^ 0x1b873593);
        const c1East = coastalValueNoise2D((x + 3.5) * 0.088 + canopyMottle * 0.7, (z - 2.5) * 0.088 - canopyMottle * 0.7, seed ^ 0x1b873593);
        const c2 = coastalValueNoise2D(x * 0.042, z * 0.042, seed ^ 0x85ebca6b);
        const crownDome = Math.max(0, c1 * 0.68 + c2 * 0.32 - 0.18) / 0.82;
        const crownGap = Math.pow(Math.max(0, 1 - crownDome * 1.35), 1.8);
        // Sun-side directional crown highlight vs self-shadowed crown back
        const crownSunSlope = Math.max(-0.45, Math.min(0.55, (c1 - c1East) * 2.4 - (sx * 0.28 - sz * 0.22)));
        const speciesHue = coastalValueNoise2D(x * 0.026 + 4.1, z * 0.026 - 2.7, seed ^ 0xc2b2ae35);
        const crownShade = (0.72 + 0.42 * crownDome + 0.34 * crownSunSlope) * (1 - 0.38 * crownGap);
        lushR = (lushBaseR + canopyMottle * 6 + speciesHue * 11 + Math.max(0, crownSunSlope) * 14 + fineGrain * 0.26) * crownShade;
        lushG = (lushBaseG + canopyMottle * 11 + speciesHue * 14 + Math.max(0, crownSunSlope) * 18 + fineGrain * 0.36) * crownShade;
        lushB = (lushBaseB + canopyMottle * 5 + (1 - speciesHue) * 7 + fineGrain * 0.22) * crownShade;
      }
      // A board's country is stamped over these colours on the GPU (js/board-stamp.js).
      const forestR = soilR * (1 - forestBlend) + lushR * forestBlend;
      const forestG = soilG * (1 - forestBlend) + lushG * forestBlend;
      const forestB = soilB * (1 - forestBlend) + lushB * forestBlend;
      const cloudCliffShift =
        region.coastalArchetype === 'volcanic-island' ? coastalSmoothstep(130, 360, h) * 0.22 : 0;
      const cliffWeight = coastalSmoothstep(0.34 + cloudCliffShift, 0.70 + cloudCliffShift, slope) * (1 - canopyBlend * 0.55);
      // Stratified coastal stone: dipping volcanic/sedimentary beds, iron-oxide mineral warmth & dark wave-splashed basal rock
      const strataPhase = h * 0.52 + canopyMottle * 2.4 + sandNoise * 1.1;
      const strataBand = Math.sin(strataPhase) * 0.5 + Math.sin(strataPhase * 2.7 + 1.1) * 0.3;
      const jointShadow = Math.max(0, Math.abs((fineGrain / 7) + sandNoise * 0.5) - 0.55);
      const basalSplash = coastalSmoothstep(2.4, 0.2, h) * coastalSmoothstep(36, 8, inlandM);
      const rockShade = (1 + strataBand * 0.14 - jointShadow * 0.22) * (1 - basalSplash * 0.34);
      const isVolcanic = isVolcanicCoast;
      const volcanicWarmth =
        (isVolcanic ? 0.55 : 0.28) *
        coastalSmoothstep(280, 24, h) *
        Math.max(0, 0.55 + 0.45 * canopyMottle);
      let rockR, rockG, rockB;
      if (isChalkCoast) {
        rockR = (212 + sandNoise * 7 + strataBand * 6 + fineGrain * 0.45) * rockShade;
        rockG = (210 + sandNoise * 7 + strataBand * 5 + fineGrain * 0.42) * rockShade;
        rockB = (198 + sandNoise * 6 + strataBand * 4 + fineGrain * 0.40) * rockShade;
      } else if (isStriatedMeta) {
        const veinHint = Math.max(0, 0.5 + 0.5 * canopyMottle);
        rockR = (66 + veinHint * 48 + sandNoise * 9 + strataBand * 9 + fineGrain * 0.55) * rockShade;
        rockG = (70 + veinHint * 30 + sandNoise * 8 + strataBand * 7 + fineGrain * 0.50) * rockShade;
        rockB = (76 + veinHint * 16 + sandNoise * 7 + strataBand * 6 + fineGrain * 0.48) * rockShade;
      } else if (isGraniticCoast) {
        // Weathered coastal granite: cool charcoal-grey to warm buff mineral faces with deep fracture crevices (never smooth salmon-pink clay).
        const warmHint = Math.max(0, 0.5 + 0.5 * canopyMottle);
        const granShade = (1 + strataBand * 0.16 - jointShadow * 0.34) * (1 - basalSplash * 0.34);
        rockR = (92 + warmHint * 16 + sandNoise * 10 + strataBand * 8 + fineGrain * 0.62) * granShade;
        rockG = (90 + warmHint * 12 + sandNoise * 9 + strataBand * 7 + fineGrain * 0.58) * granShade;
        rockB = (86 + warmHint * 8 + sandNoise * 8 + strataBand * 6 + fineGrain * 0.54) * granShade;
      } else if (isRedSandstone || isArid) {
        // Saharan sandstone, Hormuz iron-ochre salt domes & desert-varnished sedimentary outcrops
        const varnish = coastalSmoothstep(0.45, 0.85, Math.abs(canopyMottle));
        const baseR = isHyperAridDesert ? 158 - varnish * 38 : 146;
        const baseG = isHyperAridDesert ? 102 - varnish * 32 : 88;
        const baseB = isHyperAridDesert ? 64 - varnish * 24 : 62;
        rockR = (baseR + sandNoise * 11 + strataBand * 14 + fineGrain * 0.55) * rockShade;
        rockG = (baseG + sandNoise * 8 + strataBand * 9 + fineGrain * 0.48) * rockShade;
        rockB = (baseB + sandNoise * 6 + strataBand * 5 + fineGrain * 0.42) * rockShade;
      } else {
        const rockBaseLuma = isVolcanic ? 72 : 114;
        rockR = (rockBaseLuma + volcanicWarmth * 24 + sandNoise * 11 + strataBand * 10 + fineGrain * 0.65) * rockShade;
        rockG = (rockBaseLuma - 10 - volcanicWarmth * 5 + sandNoise * 9 + strataBand * 6 + fineGrain * 0.55) * rockShade;
        rockB = (rockBaseLuma - 16 - volcanicWarmth * 12 + sandNoise * 8 - strataBand * 4 + fineGrain * 0.50) * rockShade;
      }

      let r = forestR * (1 - cliffWeight) + rockR * cliffWeight;
      let g = forestG * (1 - cliffWeight) + rockG * cliffWeight;
      let b = forestB * (1 - cliffWeight) + rockB * cliffWeight;

      const sat = country ? null : sampleSatelliteEquirectangular(satelliteData, u, v);
      if (sat && h > 0.15) {
        // Bounded local shadow lifting matching scripts/prepare-land-imagery.py:153
        const lift =
          Math.min(1.35, Math.max(0.90, Math.pow(Math.max(sat.localLuma, 32) / Math.max(sat.luma, 10), 0.25))) *
          1.08;
        const satR = Math.min(255, sat.r * lift);
        const satG = Math.min(255, sat.g * lift);
        const satB = Math.min(255, sat.b * lift);
        const isModernHillUrban =
          !satelliteData?.is1550Orthophoto &&
          !isArid &&
          h > 6.5 &&
          ((slope < 0.56 && sat.isUrban) ||
            (slope < 0.72 && sat.greenness < 0.085 && sat.luma > 94));
        if (
          !satelliteData?.is1550Orthophoto &&
          (isModernHillUrban || (sat.isUrban && cliffWeight < 0.45 && (inlandM > 45 || sat.sandChroma < 0.3)))
        ) {
          // 1550s historical cleanup: replace modern concrete/roof chromaticity with natural tropical/subtropical canopy & soil
          // while preserving subtle topographic luminance texture from the satellite orthophoto
          const reliefMod = Math.max(0.76, Math.min(1.22, (sat.luma * lift) / Math.max(42, sat.localLuma)));
          r = r * reliefMod;
          g = g * reliefMod;
          b = b * reliefMod;
        } else if (
          satelliteData?.is1550Orthophoto &&
          ((sat.r > 92 && sat.r - sat.g >= 18 && sat.r - sat.b >= 34) ||
            (inlandM <= 95 && sat.greenness < 0.08 && sat.luma < sat.localLuma * 0.85) ||
            (portPlacement && !portClearanceEnvelope(portPlacement, x, z, 8)))
        ) {
          // Replace 2D painted terracotta/shingle roof & shadow pixels on the ground beneath & between 3D colonial buildings
          // with warm 1550 Spanish colonial coral-limestone cobblestone & flagstone courtyard paving
          const reliefMod = Math.max(0.92, Math.min(1.10, (sat.luma * lift) / Math.max(48, sat.localLuma)));
          const cobbleR = (176 + fineGrain * 0.85) * reliefMod;
          const cobbleG = (158 + fineGrain * 0.75) * reliefMod;
          const cobbleB = (130 + fineGrain * 0.65) * reliefMod;
          const satBlend = coastalSmoothstep(0.15, 1.4, h) * 0.86;
          r = r * (1 - satBlend) + cobbleR * satBlend;
          g = g * (1 - satBlend) + cobbleG * satBlend;
          b = b * (1 - satBlend) + cobbleB * satBlend;
        } else {
          // Co-registered natural satellite orthophoto color (canopy, soil, rocky cliffs, and sandy berms),
          // fading smoothly near outer section borders so ground albedo matches stitched neighbor quads seamlessly.
          const edgeDist = Math.min(Math.min(u, 1 - u), Math.min(v, 1 - v));
          const borderFade = coastalSmoothstep(0.0, 0.14, edgeDist);
          const satBlend = coastalSmoothstep(0.15, 1.4, h) * 0.78 * borderFade;
          r = r * (1 - satBlend) + satR * satBlend;
          g = g * (1 - satBlend) + satG * satBlend;
          b = b * (1 - satBlend) + satB * satBlend;
        }
      }

      // Colonial waterfront plaza & town cobble apron (smooth radial blend, no hard ring)
      if (portPlacement && portPlacement.clearRadius > 0 && h > 0.2) {
        const distPort = Math.hypot(x - portPlacement.center.x, z - portPlacement.center.z);
        const plazaWeight =
          coastalSmoothstep(portPlacement.clearRadius * 0.78, portPlacement.clearRadius * 0.32, distPort) *
          coastalSmoothstep(0.3, 1.8, h) *
          (1 - cliffWeight);
        if (plazaWeight > 0) {
          const cobbleR = 166 + fineGrain * 0.8;
          const cobbleG = 148 + fineGrain * 0.7;
          const cobbleB = 122 + fineGrain * 0.6;
          r = r * (1 - plazaWeight) + cobbleR * plazaWeight;
          g = g * (1 - plazaWeight) + cobbleG * plazaWeight;
          b = b * (1 - plazaWeight) + cobbleB * plazaWeight;
        }
      }

      // Geographic & satellite data-driven beach berm, capillary damp sand & wet swash
      const mBeach = region.biomeSize;
      const bi = Math.min(mBeach - 1, Math.max(0, Math.floor(u * mBeach)));
      const bj = Math.min(mBeach - 1, Math.max(0, Math.floor(v * mBeach)));
      const bIdx = bj * mBeach + bi;
      const maskDry = beachData?.drySandMask ? beachData.drySandMask[bIdx] / 255 : 0;
      const maskSwash = beachData?.swashMask ? beachData.swashMask[bIdx] / 255 : 0;
      const maskRocky = beachData?.rockyShoreMask ? beachData.rockyShoreMask[bIdx] / 255 : 0;
      const onBuildingPad = Boolean(portPlacement && h > 0.95 && !portClearanceEnvelope(portPlacement, x, z, 14));
      const geoBeachWeight = onBuildingPad ? 0 : Math.max(maskDry, maskSwash * 0.85) * (1 - maskRocky * 0.88);
      const gentleSlope = coastalSmoothstep(0.22, 0.07, slope);
      const shoreBand = coastalSmoothstep(54, 14, inlandM);
      const cuspWave = Math.sin(x * 0.042 - z * 0.031 + sandNoise * 1.6) * 0.24;
      const bermRipple = Math.sin(x * 0.22 + z * 0.18 + sandNoise * 2.1) * 3.5;
      const bermTop = (beachData?.bermElevation ?? 2.6) + sandNoise * 0.35 + cuspWave * 0.25;
      const drySandWeight =
        geoBeachWeight *
        coastalSmoothstep(-0.2, 0.55, h) *
        coastalSmoothstep(bermTop, 0.95, h) *
        gentleSlope *
        shoreBand;
      if (drySandWeight > 0) {
        // Cold northern pocket beaches are cool grey-buff glacial shingle/cobble rather than bright tropical yellow sand
        const dryR = (217 - coldBed * 62) + sandNoise * 8 + bermRipple + fineGrain * 0.72;
        const dryG = (198 - coldBed * 52) + sandNoise * 7 + bermRipple * 0.9 + fineGrain * 0.62;
        const dryB = (160 - coldBed * 28) + sandNoise * 6 + bermRipple * 0.7 + fineGrain * 0.52;
        r = r * (1 - drySandWeight) + dryR * drySandWeight;
        g = g * (1 - drySandWeight) + dryG * drySandWeight;
        b = b * (1 - drySandWeight) + dryB * drySandWeight;
      }

      // Capillary damp sand transition & high-tide wrack/shell line
      const swashCrest = 0.20 + sandNoise * 0.14 + cuspWave * 0.30;
      const dampWeight =
        geoBeachWeight *
        coastalSmoothstep(-0.35, 0.15, h) *
        coastalSmoothstep(swashCrest + 1.25, swashCrest + 0.28, h) *
        coastalSmoothstep(0.24, 0.08, slope) *
        coastalSmoothstep(42, 14, inlandM);
      if (dampWeight > 0) {
        const wrackBand = Math.max(0, 1 - Math.abs(h - (swashCrest + 0.88)) / 0.24) * Math.max(0, sandNoise + 0.35);
        const dampR = (172 - coldBed * 68) - wrackBand * 26 + fineGrain * 0.55;
        const dampG = (154 - coldBed * 54) - wrackBand * 22 + fineGrain * 0.50;
        const dampB = (120 - coldBed * 32) - wrackBand * 18 + fineGrain * 0.42;
        r = r * (1 - dampWeight * 0.75) + dampR * (dampWeight * 0.75);
        g = g * (1 - dampWeight * 0.75) + dampG * (dampWeight * 0.75);
        b = b * (1 - dampWeight * 0.75) + dampB * (dampWeight * 0.75);
      }

      // Intertidal wet swash sand [-1.0m, +1.1m]
      const swashWeight =
        geoBeachWeight *
        Math.max(0, 1 - Math.abs(h - swashCrest * 0.55) / 1.05) *
        coastalSmoothstep(0.22, 0.07, slope) *
        coastalSmoothstep(34, 12, inlandM);
      if (swashWeight > 0) {
        const wetR = (138 - coldBed * 66) + fineGrain * 0.45;
        const wetG = (126 - coldBed * 54) + fineGrain * 0.42;
        const wetB = (102 - coldBed * 36) + fineGrain * 0.38;
        r = r * (1 - swashWeight) + wetR * swashWeight;
        g = g * (1 - swashWeight) + wetG * swashWeight;
        b = b * (1 - swashWeight) + wetB * swashWeight;
      }

      // Geomorphic, Macrostrat geology & satellite-extrapolated rocky headlands & dipping intertidal ledges
      if (maskRocky > 0.04) {
        const intertidalWet = coastalSmoothstep(1.45, -0.15, h);
        const midAlgaeBand = coastalSmoothstep(0.15, 0.72, h) * coastalSmoothstep(1.85, 0.95, h);
        const splashZone = coastalSmoothstep(3.4, 0.95, h) * (1 - intertidalWet);
        const pinkFeldspar = Math.max(0, 0.5 + 0.5 * canopyMottle);
        const strikeC = Math.cos(geology.strikeAngleRad ?? 0.62);
        const strikeS = Math.sin(geology.strikeAngleRad ?? 0.62);
        const dipCoord = (x * -strikeS + z * strikeC) * 0.24 + h * 0.42 + sandNoise * 1.1;
        const striaBand = 0.5 + 0.5 * Math.sin(dipCoord);
        let ledgeR, ledgeG, ledgeB;
        if (isStriatedMeta) {
          // Glaciated striated metamorphic schist/gneiss (Pemaquid Point ME, Lewisian Scotland, Norway):
          // alternating dark blue-charcoal slate-grey layers & warm pink-buff pegmatite granite veins.
          const vein = coastalSmoothstep(0.64, 0.90, striaBand * 0.68 + pinkFeldspar * 0.38);
          const dryR = 68 + vein * 72 + sandNoise * 8 + fineGrain * 0.55;
          const dryG = 72 + vein * 48 + sandNoise * 7 + fineGrain * 0.50;
          const dryB = 78 + vein * 28 + sandNoise * 7 + fineGrain * 0.48;
          const wetR = 32 + vein * 22 + sandNoise * 5;
          const wetG = 40 + vein * 14 + sandNoise * 5;
          const wetB = 34 + vein * 8 + sandNoise * 4;
          const algMix = midAlgaeBand * (0.28 + 0.40 * (1 - striaBand));
          ledgeR = dryR * (1 - intertidalWet) + wetR * intertidalWet;
          ledgeG = dryG * (1 - intertidalWet) + wetG * intertidalWet;
          ledgeB = dryB * (1 - intertidalWet) + wetB * intertidalWet;
          ledgeR = ledgeR * (1 - algMix * 0.45) + 46 * (algMix * 0.45);
          ledgeG = ledgeG * (1 - algMix * 0.45) + 78 * (algMix * 0.45);
          ledgeB = ledgeB * (1 - algMix * 0.45) + 34 * (algMix * 0.45);
        } else if (isGraniticCoast || isGlaciatedRocky) {
          // Downeast / Acadia pink-grey Cadillac granite & dark olive-charcoal wet rockweed apron
          const dryGranR = 122 + pinkFeldspar * 28 + sandNoise * 10 + fineGrain * 0.72;
          const dryGranG = 110 + pinkFeldspar * 14 + sandNoise * 9 + fineGrain * 0.65;
          const dryGranB = 104 + pinkFeldspar * 8 + sandNoise * 8 + fineGrain * 0.60;
          const wetLedgeR = 36 + sandNoise * 6 + fineGrain * 0.35;
          const wetLedgeG = 44 + sandNoise * 6 + fineGrain * 0.38;
          const wetLedgeB = 34 + sandNoise * 5 + fineGrain * 0.32;
          const midSplash = splashZone * 0.32;
          ledgeR = dryGranR * (1 - intertidalWet) * (1 - midSplash) + 74 * midSplash + wetLedgeR * intertidalWet;
          ledgeG = dryGranG * (1 - intertidalWet) * (1 - midSplash) + 76 * midSplash + wetLedgeG * intertidalWet;
          ledgeB = dryGranB * (1 - intertidalWet) * (1 - midSplash) + 72 * midSplash + wetLedgeB * intertidalWet;
        } else if (isChalkCoast) {
          ledgeR = (206 - intertidalWet * 52) + sandNoise * 6 + fineGrain * 0.45;
          ledgeG = (204 - intertidalWet * 46) + sandNoise * 6 + fineGrain * 0.42;
          ledgeB = (194 - intertidalWet * 42) + sandNoise * 5 + fineGrain * 0.40;
        } else if (isRedSandstone) {
          ledgeR = (144 - intertidalWet * 66) + striaBand * 18 + sandNoise * 8 + fineGrain * 0.55;
          ledgeG = (88 - intertidalWet * 42) + striaBand * 10 + sandNoise * 6 + fineGrain * 0.48;
          ledgeB = (62 - intertidalWet * 32) + striaBand * 6 + sandNoise * 5 + fineGrain * 0.42;
        } else if (isVolcanicCoast) {
          ledgeR = (54 - intertidalWet * 28) + sandNoise * 6 + fineGrain * 0.42;
          ledgeG = (54 - intertidalWet * 26) + sandNoise * 6 + fineGrain * 0.40;
          ledgeB = (58 - intertidalWet * 24) + sandNoise * 5 + fineGrain * 0.38;
        } else {
          ledgeR = (128 - intertidalWet * 64) + striaBand * 12 + sandNoise * 8 + fineGrain * 0.55;
          ledgeG = (120 - intertidalWet * 58) + striaBand * 10 + sandNoise * 8 + fineGrain * 0.52;
          ledgeB = (106 - intertidalWet * 52) + striaBand * 8 + sandNoise * 7 + fineGrain * 0.48;
        }
        const rockMix = Math.min(1, maskRocky * (0.82 + 0.18 * intertidalWet));
        r = r * (1 - rockMix) + ledgeR * rockMix;
        g = g * (1 - rockMix) + ledgeG * rockMix;
        b = b * (1 - rockMix) + ledgeB * rockMix;
      }

      // Submerged coral sand shallows & offshore seabed transition (h < 0.15m)
      // Respect coldBed & rocky headlands so cold Maine/Scottish rocky waterlines never get painted tropical cyan!
      if (h < 0.15) {
        const subWeight = coastalSmoothstep(0.15, -0.45, h) * (1 - maskRocky * 0.65);
        const shallow = coastalSmoothstep(-26, -0.6, h);
        const tropR = 26 + shallow * 116 + sandNoise * 5;
        const tropG = 56 + shallow * 112 + sandNoise * 5;
        const tropB = 72 + shallow * 76 + sandNoise * 4;
        const coldR = 12 + shallow * 26 + sandNoise * 4;
        const coldG = 22 + shallow * 24 + sandNoise * 4;
        const coldB = 22 + shallow * 14 + sandNoise * 3;
        const shoalR = tropR * (1 - coldBed) + coldR * coldBed;
        const shoalG = tropG * (1 - coldBed) + coldG * coldBed;
        const shoalB = tropB * (1 - coldBed) + coldB * coldBed;
        r = r * (1 - subWeight) + shoalR * subWeight;
        g = g * (1 - subWeight) + shoalG * subWeight;
        b = b * (1 - subWeight) + shoalB * subWeight;
      }

      const outIdx = (j * size + i) * 4;
      rgba[outIdx] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[outIdx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[outIdx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[outIdx + 3] = 255;
    }
  }
  };
  return { rgba, size, runRows };
}

export function synthesizeCoastalAlbedo(
  regionSpec,
  heights,
  beaches = null,
  portPlacement = null,
  biome = null,
  satelliteData = null,
  shoreDist = null
) {
  const synth = createCoastalAlbedoSynthesizer(regionSpec, heights, beaches, portPlacement, biome, satelliteData, shoreDist);
  synth.runRows(0, synth.size);
  return synth.rgba;
}

export async function synthesizeCoastalAlbedoAsync(
  regionSpec,
  heights,
  beaches = null,
  portPlacement = null,
  biome = null,
  satelliteData = null,
  shoreDist = null,
  { sliceMs = 8 } = {}
) {
  const synth = createCoastalAlbedoSynthesizer(regionSpec, heights, beaches, portPlacement, biome, satelliteData, shoreDist);
  const canYield = typeof requestAnimationFrame === 'function';
  let t0 = typeof performance !== 'undefined' ? performance.now() : 0;
  for (let j = 0; j < synth.size; j += 32) {
    synth.runRows(j, Math.min(synth.size, j + 32));
    if (canYield && j + 32 < synth.size && typeof performance !== 'undefined' && performance.now() - t0 >= sliceMs) {
      await coastalYieldFrame();
      t0 = performance.now();
    }
  }
  return synth.rgba;
}

// Coconut palm (Cocos nucifera L.) genome profile matching Forestmodeler's
// Corner architectural model (Hallé, Oldeman & Tomlinson 1978; Tomlinson 1990).
export const COCONUT_PALM_GENOME_SPEC = Object.freeze({
  species: 'palm',
  binomial: 'Cocos nucifera',
  architecturalModel: 'Corner',
  maxBranchOrder: 1,
  whorlCount: 7,
  activeFronds: 28,
  frondLengthRangeMetres: Object.freeze([4.0, 6.0]),
  matureHeightRangeMetres: Object.freeze([18.0, 26.0]),
  plumeSpreadRangeMetres: Object.freeze([5.5, 8.5]),
  plumeRadiusRangeMetres: Object.freeze([2.75, 4.25]),
  spreadToHeightRange: Object.freeze([0.22, 0.60]),
  crownProjectedLAI: Object.freeze({ min: 2.2, mean: 3.3, max: 4.8 }),
  basalRadiusMetres: 0.42,
  basalFlare: 0.68,
  flareHeightMetres: 0.85,
  wood: Object.freeze({
    modulusOfRuptureMPa: 46.0,
    modulusOfElasticityGPa: 7.2,
    densityKgM3: 760.0,
  }),
});

export function seedCoastalVegetation(
  regionSpec,
  heights,
  biome = null,
  beaches = null,
  portPlacement = null,
  palmPrototypeId = 5,
  shoreDist = null
) {
  const region = resolveGlobalCoastalRegion(regionSpec);
  const tideEnvVeg = regionalTideEnvelope(region?.lat ?? 0, region?.lon ?? 0);
  const vegMinElevM = Math.max(2.4, tideEnvVeg.springHighWaterM + 0.75);
  // Physical Köppen alpine/subpolar timberline (~9.2°C warmest-month isotherm at -6.5°C/km environmental lapse rate):
  // keeps windswept Antarctic/Subpolar peaks like Cape Horn barren rock & snow while preserving temperate/tropical forests.
  const climVeg = estimateLocalClimateProfile(region.latitude, region.longitude, region);
  const maxTreeElevM = Math.min(855, Math.max(0, (climVeg.warmestMonthTempC - 9.2) / 0.0065));
  const isExposedFjordSubpolar = region.climate === 'subpolar' || region.coastalArchetype === 'fjord-cliff';
  const n = region.size;
  const m = region.biomeSize;
  const distInfo = shoreDist ?? computeCoastalShoreDistances(heights, n, region.span, 0.25);
  const beachData = beaches ?? synthesizeCoastalBeaches(region, heights, null, distInfo);
  const biomeMask = biome ?? synthesizeCoastalBiome(region, heights, beachData, portPlacement);
  const rand = coastalMulberry32(region.vegetationSeed ?? 47231);
  const candidates = region.vegetationCandidates ?? 16000;

  const allTrees = [];
  const palms = [];
  const palmRoots = [];
  const scrub = [];
  const upland = [];

  const vegWaterAt = portPlacement ? createInlandWaterSampler(portPlacement.country ?? portPlacement._resolvedCountry ?? null, { margin: 3.5 }) : null;
  const vegCity = portPlacement?._resolvedCountry?.plan ?? null;
  const hitsVegCityLot = (px, pz, pad = 2.5) => {
    if (!vegCity?.blocks?.length) return false;
    const bl = vegCity.blocks;
    for (let b = 0; b < bl.length; b += CITY_BLOCK_FLOATS) {
      const dx = px - bl[b], dz = pz - bl[b + 2];
      const hw = bl[b + 4] * 0.5 + pad, hd = bl[b + 5] * 0.5 + pad;
      if (Math.abs(dx) > hw + hd || Math.abs(dz) > hw + hd) continue;
      const c = Math.cos(bl[b + 3]), s = Math.sin(bl[b + 3]);
      if (Math.abs(dx * c - dz * s) <= hw && Math.abs(dx * s + dz * c) <= hd) return true;
    }
    return false;
  };
  const isClearOfTownAndWater = (px, pz) => {
    if (vegWaterAt?.(px, pz)) return false;
    if (!portPlacement) return true;
    const distPort = Math.hypot(px - portPlacement.center.x, pz - portPlacement.center.z);
    const hullMargin = 10;
    if (
      (!portPlacement.hasIndigenousSettlement &&
        distPort < portPlacement.clearRadius * 0.68) ||
      !portClearanceEnvelope(portPlacement, px, pz, hullMargin) ||
      streetEdgeAt(portPlacement.streets, px, pz) < PLANT_STREET_GAP_M ||
      hitsVegCityLot(px, pz, 2.5)
    ) {
      return false;
    }
    return true;
  };

  for (let id = 0; id < candidates; id++) {
    const u = rand();
    const v = rand();
    const density = rand();
    const shape = rand();
    const baseRadius = 3.2 + rand() * 4.4;
    const baseHeight = 8 + rand() * 10;

    const x = region.x + (u - 0.5) * region.span;
    const z = region.z + (v - 0.5) * region.span;
    const h = terrainSample(heights, x, z, region);
    if (h < vegMinElevM || h > maxTreeElevM) continue;

    if (!isClearOfTownAndWater(x, z)) continue;

    const sx = (coastalSampleClamped(heights, x + 12, z, region) - coastalSampleClamped(heights, x - 12, z, region)) / 24;
    const sz = (coastalSampleClamped(heights, x, z + 12, region) - coastalSampleClamped(heights, x, z - 12, region)) / 24;
    const slope = Math.hypot(sx, sz);
    const maxTreeSlope = isExposedFjordSubpolar ? 0.56 : region.coastalArchetype === 'volcanic-island' && h > 160 ? 1.02 : (region.climate === 'tropical' || region.climate === 'subtropical') ? 0.90 : 0.85;
    if (slope > maxTreeSlope) continue;

    const prob = vegetationProbability(biomeMask, m, u, v);
    if (prob <= 0 || density > prob * 0.98) continue;

    const gi = Math.min(n - 1, Math.max(0, Math.round(u * (n - 1))));
    const gj = Math.min(n - 1, Math.max(0, Math.round(v * (n - 1))));
    const inlandM = distInfo.distWater[gj * n + gi];
    if (region.coastalArchetype === 'volcanic-island' && inlandM < 92 && (slope > 0.32 || h < 24)) continue;
    const bi = Math.min(m - 1, Math.max(0, Math.floor(u * m)));
    const bj = Math.min(m - 1, Math.max(0, Math.floor(v * m)));
    const bIdx = bj * m + bi;
    const nearSandyShore =
      beachData.drySandMask[bIdx] >= 36 ||
      beachData.swashMask[bIdx] >= 28 ||
      (inlandM <= 55 && resolveGeographicCoastalProvince(region).sandSupply >= 0.5);
    const isPalmClimate =
      ((region.climate === 'tropical' || region.climate === 'subtropical') &&
        Math.abs(region.latitude ?? 0) < 33.2) ||
      (region.coastalArchetype === 'river-corridor' && Math.abs(region.latitude ?? 0) <= 34.5);
    const isLowlandOrInlandPalm =
      isPalmClimate && h <= 110 && slope <= 0.34 && (nearSandyShore || region.coastalArchetype === 'river-corridor' || (h >= 12 && shape < 0.42));

    if ((h < 10.5 && nearSandyShore && slope <= 0.32) || isLowlandOrInlandPalm) {
      // Foreshore coconut palm fringe (Cocos nucifera: 18-26m height) + lowland/inland Roystonea regia & Sabal palmetto palms
      const isPalm = isPalmClimate;
      const tNorm = (baseRadius - 3.2) / 4.4;
      const hNorm = (baseHeight - 8) / 10;
      const r = isPalm
        ? COCONUT_PALM_GENOME_SPEC.plumeRadiusRangeMetres[0] +
          tNorm * (COCONUT_PALM_GENOME_SPEC.plumeRadiusRangeMetres[1] - COCONUT_PALM_GENOME_SPEC.plumeRadiusRangeMetres[0])
        : baseRadius * 0.96;
      const ht = isPalm
        ? COCONUT_PALM_GENOME_SPEC.matureHeightRangeMetres[0] +
          hNorm * (COCONUT_PALM_GENOME_SPEC.matureHeightRangeMetres[1] - COCONUT_PALM_GENOME_SPEC.matureHeightRangeMetres[0])
        : baseHeight * 0.94;
      const tuple = [x, h, z, r, ht, shape, sx, sz];
      allTrees.push(...tuple);
      if (isPalm) {
        palms.push(...tuple);
        const scale = ht / 22.0;
        const yaw = shape * Math.PI * 2;
        const sink = 0.22 + 0.68 * COCONUT_PALM_GENOME_SPEC.basalRadiusMetres * scale * slope;
        const tint = 0.94 + 0.12 * tNorm;
        palmRoots.push(
          x,
          h - sink,
          z,
          scale,
          yaw,
          tint,
          0.96 + 0.08 * hNorm,
          0.92 + 0.1 * tNorm,
          palmPrototypeId,
          sink,
          -1,
          0
        );
        // NMS-style Poisson-clustered littoral palm groves: seed 1 companion palm nearby on the beach berm
        if (h >= 2.5 && h <= 8.5 && shape > 0.38) {
          const satAngle = shape * 19.7;
          const satDist = 7.5 + ((shape * 31) % 7.5);
          const gx = x + Math.cos(satAngle) * satDist;
          const gz = z + Math.sin(satAngle) * satDist;
          const gh = terrainSample(heights, gx, gz, region);
          const gu = (gx - region.x) / region.span + 0.5;
          const gv = (gz - region.z) / region.span + 0.5;
          if (
            gh >= 2.45 &&
            gh <= 9.5 &&
            gu > 0.02 &&
            gu < 0.98 &&
            gv > 0.02 &&
            gv < 0.98 &&
            vegetationProbability(biomeMask, m, gu, gv) > 0 &&
            isClearOfTownAndWater(gx, gz)
          ) {
            const gsx = (coastalSampleClamped(heights, gx + 12, gz, region) - coastalSampleClamped(heights, gx - 12, gz, region)) / 24;
            const gsz = (coastalSampleClamped(heights, gx, gz + 12, region) - coastalSampleClamped(heights, gx, gz - 12, region)) / 24;
            const gSlope = Math.hypot(gsx, gsz);
            if (gSlope <= 1.05) {
              const gr = Math.max(
                COCONUT_PALM_GENOME_SPEC.plumeRadiusRangeMetres[0],
                Math.min(COCONUT_PALM_GENOME_SPEC.plumeRadiusRangeMetres[1], r * 0.94)
              );
              const ght = Math.max(
                COCONUT_PALM_GENOME_SPEC.matureHeightRangeMetres[0],
                Math.min(COCONUT_PALM_GENOME_SPEC.matureHeightRangeMetres[1], ht * 0.92)
              );
              const gShape = (shape * 3.7 + 0.29) % 1;
              const gTuple = [gx, gh, gz, gr, ght, gShape, gsx, gsz];
              allTrees.push(...gTuple);
              palms.push(...gTuple);
              const gScale = ght / 22.0;
              const gSink = 0.22 + 0.68 * COCONUT_PALM_GENOME_SPEC.basalRadiusMetres * gScale * gSlope;
              palmRoots.push(
                gx,
                gh - gSink,
                gz,
                gScale,
                gShape * Math.PI * 2,
                tint,
                0.96 + 0.08 * hNorm,
                0.92 + 0.1 * tNorm,
                palmPrototypeId,
                gSink,
                -1,
                0
              );
            }
          }
        }
      } else {
        scrub.push(...tuple);
      }
    } else if (h < 28) {
      // Lowland coastal woodland & peninsula forest (includes inland plains at 2.4m..28m)
      const tuple = [x, h, z, baseRadius * 0.96, baseHeight * 0.94, shape, sx, sz];
      allTrees.push(...tuple);
      scrub.push(...tuple);
    } else {
      // Upland forest stand (feeds directly into the 5-tier perceptual LOD & stand mass pipeline)
      const tuple = [x, h, z, baseRadius, baseHeight, shape, sx, sz];
      allTrees.push(...tuple);
      upland.push(...tuple);
    }
  }

  return {
    trees: new Float32Array(allTrees),
    palms: new Float32Array(palms),
    palmRoots: new Float32Array(palmRoots),
    scrub: new Float32Array(scrub),
    upland: new Float32Array(upland),
    stats: {
      totalTrees: allTrees.length / 8,
      palmCount: palms.length / 8,
      scrubCount: scrub.length / 8,
      uplandCount: upland.length / 8,
    },
  };
}

export function riverPolygonDifference(tri, poly) {
  const area2 = (pts) => {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return s;
  };
  if (tri.length < 3 || poly.length < 3) return tri.length >= 3 ? [tri] : [];
  // Exact AABB + Separating Axis early-out: disjoint convex polygons never split into slivers.
  let ax0 = Infinity, az0 = Infinity, ax1 = -Infinity, az1 = -Infinity;
  for (let i = 0; i < tri.length; i++) {
    const x = tri[i][0], z = tri[i][1];
    if (x < ax0) ax0 = x;
    if (x > ax1) ax1 = x;
    if (z < az0) az0 = z;
    if (z > az1) az1 = z;
  }
  let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const x = poly[i][0], z = poly[i][1];
    if (x < bx0) bx0 = x;
    if (x > bx1) bx1 = x;
    if (z < bz0) bz0 = z;
    if (z > bz1) bz1 = z;
  }
  if (ax1 <= bx0 + 1e-6 || bx1 <= ax0 + 1e-6 || az1 <= bz0 + 1e-6 || bz1 <= az0 + 1e-6) return [tri];
  const clip = area2(poly) >= 0 ? poly : [...poly].reverse();
  const cross = (ax, az, bx, bz, px, pz) => (bx - ax) * (pz - az) - (bz - az) * (px - ax);
  for (let i = 0; i < clip.length; i++) {
    const a = clip[i], b = clip[(i + 1) % clip.length];
    let allOut = true;
    for (let j = 0; j < tri.length; j++) {
      if (cross(a[0], a[1], b[0], b[1], tri[j][0], tri[j][1]) > 1e-6) { allOut = false; break; }
    }
    if (allOut) return [tri];
  }
  const triSign = area2(tri) >= 0 ? 1 : -1;
  for (let i = 0; i < tri.length; i++) {
    const a = tri[i], b = tri[(i + 1) % tri.length];
    let allOut = true;
    for (let j = 0; j < clip.length; j++) {
      if (triSign * cross(a[0], a[1], b[0], b[1], clip[j][0], clip[j][1]) > 1e-6) { allOut = false; break; }
    }
    if (allOut) return [tri];
  }
  const splitHalfPlane = (pts, ax, az, bx, bz, keepPositive) => {
    const out = [], n = pts.length;
    if (n < 3) return out;
    const sign = keepPositive ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[(i + 1) % n];
      const dp = sign * cross(ax, az, bx, bz, p[0], p[1]);
      const dq = sign * cross(ax, az, bx, bz, q[0], q[1]);
      if (dp >= -1e-6) out.push(p);
      if ((dp > 1e-6 && dq < -1e-6) || (dp < -1e-6 && dq > 1e-6)) {
        const t = dp / (dp - dq);
        out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
    return out.length >= 3 && Math.abs(area2(out)) > 1e-4 ? out : [];
  };
  const out = [];
  let rem = tri;
  for (let i = 0; i < clip.length && rem.length >= 3; i++) {
    const [ax, az] = clip[i], [bx, bz] = clip[(i + 1) % clip.length];
    const outside = splitHalfPlane(rem, ax, az, bx, bz, false);
    if (outside.length >= 3) out.push(outside);
    rem = splitHalfPlane(rem, ax, az, bx, bz, true);
  }
  return out;
}

// Lightweight land-kind grid extractor for the land continuum (replaces full buildCoastalMesh when the GPU draws
// terrain through js/land-continuum.js + js/land-banks.js: ~65 KB vs ~110 MB + zero river-cut polygon clipping!).
export function computeCoastalLandKind(
  regionSpec,
  heights,
  beaches = null,
  shoreDist = null,
  portPlacement = null,
  rawHeights = null
) {
  const region = resolveGlobalCoastalRegion(regionSpec);
  const prov = resolveGeographicCoastalProvince(region);
  const naturalHeights = rawHeights ?? heights;
  const n = region.size;
  const m = region.biomeSize;
  const step = region.span / (n - 1);
  const distInfo = shoreDist ?? computeCoastalShoreDistances(heights, n, region.span, 0.25);
  const maxMeshBeachInland = Math.max(prov.maxInlandM * 1.35, step * 1.85);
  const hasBeachMasks = Boolean(beaches?.drySandMask && beaches?.swashMask);
  const kind = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    const v = j / (n - 1);
    const z = region.z + (v - 0.5) * region.span;
    const bj = Math.min(m - 1, Math.max(0, Math.floor(v * m)));
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const h = heights[k];
      const u = i / (n - 1);
      const x = region.x + (u - 0.5) * region.span;
      const onBuildingPad = Boolean(portPlacement && h > 0.95 && !portClearanceEnvelope(portPlacement, x, z, 14));
      let sandWeight = 0;
      let rockyWeight = 0;
      if (!onBuildingPad) {
        if (hasBeachMasks) {
          const bi = Math.min(m - 1, Math.max(0, Math.floor(u * m)));
          const bIdx = bj * m + bi;
          rockyWeight = beaches.rockyShoreMask ? beaches.rockyShoreMask[bIdx] / 255 : 0;
          sandWeight = (Math.max(beaches.drySandMask[bIdx], beaches.swashMask[bIdx]) / 255) * Math.max(0, 1 - rockyWeight * 0.92);
        } else {
          const inlandM = distInfo.distWater[k];
          const hNat = coastalSampleClamped(naturalHeights, x, z, region);
          const sxNat =
            (coastalSampleClamped(naturalHeights, x + 8, z, region) -
              coastalSampleClamped(naturalHeights, x - 8, z, region)) /
            16;
          const szNat =
            (coastalSampleClamped(naturalHeights, x, z + 8, region) -
              coastalSampleClamped(naturalHeights, x, z - 8, region)) /
            16;
          const slopeNat = Math.hypot(sxNat, szNat);
          const geo = evaluateGeographicBeachFactor(
            region,
            naturalHeights,
            x,
            z,
            hNat,
            slopeNat,
            sxNat,
            szNat,
            inlandM,
            null,
            portPlacement
          );
          sandWeight =
            geo *
            coastalSmoothstep(-1.8, 0.2, hNat) *
            coastalSmoothstep(prov.maxBermElev + 0.4, 0.95, hNat) *
            coastalSmoothstep(prov.maxSlope + 0.04, 0.06, slopeNat) *
            coastalSmoothstep(maxMeshBeachInland, maxMeshBeachInland * 0.28, inlandM);
        }
      }
      kind[k] = rockyWeight > sandWeight && rockyWeight > 0.14
        ? -Math.min(1, 0.02 + 0.98 * rockyWeight)
        : Math.min(1, 0.02 + 0.98 * sandWeight);
    }
  }
  return kind;
}

export function buildCoastalMesh(
  regionSpec,
  heights,
  beaches = null,
  shoreDist = null,
  portPlacement = null,
  rawHeights = null,
  seamOptions = null
) {
  const region = resolveGlobalCoastalRegion(regionSpec);
  const prov = resolveGeographicCoastalProvince(region);
  const naturalHeights = rawHeights ?? heights;
  const n = region.size;
  const m = region.biomeSize;
  const step = region.span / (n - 1);
  const distInfo = shoreDist ?? computeCoastalShoreDistances(heights, n, region.span, 0.25);
  const extraVerts = [];
  const baseVertices = new Float32Array(n * n * 8);
  const indices = [];
  const submergedIndices = [];

  const maxMeshBeachInland = Math.max(prov.maxInlandM * 1.35, step * 1.85);
  const computeVertexAttribs = (x, z, h, dx, dz) => {
    const length = Math.hypot(dx, 1, dz) || 1;
    const u = Math.max(0, Math.min(1, (x - region.x) / region.span + 0.5));
    const v = Math.max(0, Math.min(1, (z - region.z) / region.span + 0.5));
    const gi = Math.min(n - 1, Math.max(0, Math.round(u * (n - 1))));
    const gj = Math.min(n - 1, Math.max(0, Math.round(v * (n - 1))));
    const inlandM = distInfo.distWater[gj * n + gi];
    const hNat = coastalSampleClamped(naturalHeights, x, z, region);
    const sxNat =
      (coastalSampleClamped(naturalHeights, x + 8, z, region) -
        coastalSampleClamped(naturalHeights, x - 8, z, region)) /
      16;
    const szNat =
      (coastalSampleClamped(naturalHeights, x, z + 8, region) -
        coastalSampleClamped(naturalHeights, x, z - 8, region)) /
      16;
    const slopeNat = Math.hypot(sxNat, szNat);
    const onBuildingPad = Boolean(portPlacement && h > 0.95 && !portClearanceEnvelope(portPlacement, x, z, 14));
    let sandWeight = 0;
    let rockyWeight = 0;
    if (!onBuildingPad) {
      if (beaches?.drySandMask && beaches?.swashMask) {
        const bi = Math.min(m - 1, Math.max(0, Math.floor(u * m)));
        const bj = Math.min(m - 1, Math.max(0, Math.floor(v * m)));
        const bIdx = bj * m + bi;
        rockyWeight = beaches.rockyShoreMask ? beaches.rockyShoreMask[bIdx] / 255 : 0;
        sandWeight = (Math.max(beaches.drySandMask[bIdx], beaches.swashMask[bIdx]) / 255) * Math.max(0, 1 - rockyWeight * 0.92);
      } else {
        const geo = evaluateGeographicBeachFactor(
          region,
          naturalHeights,
          x,
          z,
          hNat,
          slopeNat,
          sxNat,
          szNat,
          inlandM,
          null,
          portPlacement
        );
        sandWeight =
          geo *
          coastalSmoothstep(-1.8, 0.2, hNat) *
          coastalSmoothstep(prov.maxBermElev + 0.4, 0.95, hNat) *
          coastalSmoothstep(prov.maxSlope + 0.04, 0.06, slopeNat) *
          coastalSmoothstep(maxMeshBeachInland, maxMeshBeachInland * 0.28, inlandM);
      }
    }
    // Encode +[0.02..1.0] for procedural sandy coast, -[0.02..1.0] for rocky bedrock headlands/granite ledges,
    // and 0 for Saba so TERRAIN_LAND applies granite strata/fracture/wet-tidal rock instead of tan soil/sand!
    const encodedKindY = rockyWeight > sandWeight && rockyWeight > 0.14
      ? -Math.min(1, 0.02 + 0.98 * rockyWeight)
      : Math.min(1, 0.02 + 0.98 * sandWeight);
    return [x, h, z, dx / length, 1 / length, dz / length, 0, encodedKindY];
  };

  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const h = heights[k];
      const x = region.x + (i / (n - 1) - 0.5) * region.span;
      const z = region.z + (j / (n - 1) - 0.5) * region.span;
      const dx = (heights[j * n + Math.max(0, i - 1)] - heights[j * n + Math.min(n - 1, i + 1)]) / (2 * step);
      const dz = (heights[Math.max(0, j - 1) * n + i] - heights[Math.min(n - 1, j + 1) * n + i]) / (2 * step);
      baseVertices.set(computeVertexAttribs(x, z, h, dx, dz), k * 8);
    }
  }

  // Identify near-harbor shoreline cells (`hi > -6 && lo < 10` within central coastal zone) for crack-free subdivision
  // (Uniform 257x257 mobile and 513x513 full-resolution grids avoid inner-square subdivision overhead)
  const subRadius = n === 257 || n >= 513 ? 0 : region.span * 0.22;
  const M = n >= 513 ? 2 : 3;
  const cellSub = new Uint8Array((n - 1) * (n - 1));
  for (let j = 0; j < n - 1; j++) {
    const zCell = region.z + ((j + 0.5) / (n - 1) - 0.5) * region.span;
    for (let i = 0; i < n - 1; i++) {
      const xCell = region.x + ((i + 0.5) / (n - 1) - 0.5) * region.span;
      if (Math.hypot(xCell - region.x, zCell - region.z) > subRadius) continue;
      const k = j * n + i;
      const h00 = heights[k], h10 = heights[k + 1], h01 = heights[k + n], h11 = heights[k + n + 1];
      const lo = Math.min(h00, h10, h01, h11);
      const hi = Math.max(h00, h10, h01, h11);
      if (hi > -6 && lo < 10) {
        cellSub[j * (n - 1) + i] = 1;
      }
    }
  }

  const subVertCache = new Map();
  const getSubVertex = (gi, gj, isCollinearEdge, hLinear) => {
    // Coincides with a base grid corner?
    if (gi % M === 0 && gj % M === 0) {
      return (gj / M) * n + gi / M;
    }
    const key = (gj * (n * M) + gi) * 2 + (isCollinearEdge ? 1 : 0);
    const cached = subVertCache.get(key);
    if (cached !== undefined) return cached;
    const u = gi / (M * (n - 1));
    const v = gj / (M * (n - 1));
    const x = region.x + (u - 0.5) * region.span;
    const z = region.z + (v - 0.5) * region.span;
    const h = isCollinearEdge ? hLinear : coastalSampleClamped(heights, x, z, region);
    const eps = step / M;
    const dx = (coastalSampleClamped(heights, x - eps, z, region) - coastalSampleClamped(heights, x + eps, z, region)) / (2 * eps);
    const dz = (coastalSampleClamped(heights, x, z - eps, region) - coastalSampleClamped(heights, x, z + eps, region)) / (2 * eps);
    const idx = n * n + extraVerts.length / 8;
    extraVerts.push(...computeVertexAttribs(x, z, h, dx, dz));
    subVertCache.set(key, idx);
    return idx;
  };

  const riverCut = portPlacement?.riverCut ?? null;
  const riverBin = riverCut?.cuts?.length ? new Map() : null;
  if (riverBin) {
    for (const c of riverCut.cuts) {
      const i0 = Math.max(0, Math.floor((c.x0 - (region.x - region.span * 0.5)) / step));
      const i1 = Math.min(n - 2, Math.floor((c.x1 - (region.x - region.span * 0.5)) / step));
      const j0 = Math.max(0, Math.floor((c.z0 - (region.z - region.span * 0.5)) / step));
      const j1 = Math.min(n - 2, Math.floor((c.z1 - (region.z - region.span * 0.5)) / step));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const ck = j * (n - 1) + i;
        let list = riverBin.get(ck);
        if (!list) riverBin.set(ck, list = []);
        list.push(c);
      }
    }
  }
  const readVert = (idx) => {
    const baseLen = n * n;
    const src = idx < baseLen ? baseVertices : extraVerts;
    const off = idx < baseLen ? idx * 8 : (idx - baseLen) * 8;
    return [src[off], src[off + 1], src[off + 2], src[off + 3], src[off + 4], src[off + 5], src[off + 6], src[off + 7]];
  };
  const emitLandTri = (iA, iB, iC, cutsHere) => {
    if (!cutsHere?.length) { indices.push(iA, iB, iC); return; }
    const va = readVert(iA), vb = readVert(iB), vc = readVert(iC);
    const triX0 = Math.min(va[0], vb[0], vc[0]), triX1 = Math.max(va[0], vb[0], vc[0]);
    const triZ0 = Math.min(va[2], vb[2], vc[2]), triZ1 = Math.max(va[2], vb[2], vc[2]);
    let hits = null;
    for (const c of cutsHere) {
      if (c.x1 < triX0 || c.x0 > triX1 || c.z1 < triZ0 || c.z0 > triZ1) continue;
      if (!hits) hits = [];
      hits.push(c.poly);
    }
    if (!hits) { indices.push(iA, iB, iC); return; }
    let pieces = [[[va[0], va[2]], [vb[0], vb[2]], [vc[0], vc[2]]]];
    for (const poly of hits) {
      const next = [];
      for (const p of pieces) {
        const diff = riverPolygonDifference(p, poly);
        for (const d of diff) next.push(d);
      }
      pieces = next;
      if (!pieces.length) return;
    }
    const den = (vb[2] - vc[2]) * (va[0] - vc[0]) + (vc[0] - vb[0]) * (va[2] - vc[2]);
    if (Math.abs(den) < 1e-8) return;
    const clipVert = (px, pz) => {
      if (Math.hypot(px - va[0], pz - va[2]) < 1e-4) return iA;
      if (Math.hypot(px - vb[0], pz - vb[2]) < 1e-4) return iB;
      if (Math.hypot(px - vc[0], pz - vc[2]) < 1e-4) return iC;
      const w0 = ((vb[2] - vc[2]) * (px - vc[0]) + (vc[0] - vb[0]) * (pz - vc[2])) / den;
      const w1 = ((vc[2] - va[2]) * (px - vc[0]) + (va[0] - vc[0]) * (pz - vc[2])) / den;
      const w2 = 1 - w0 - w1;
      const idx = n * n + extraVerts.length / 8;
      for (let f = 0; f < 8; f++) extraVerts.push(va[f] * w0 + vb[f] * w1 + vc[f] * w2);
      return idx;
    };
    for (const poly of pieces) {
      const pIdx = poly.map(([px, pz]) => clipVert(px, pz));
      for (let t = 1; t + 1 < pIdx.length; t++) {
        const a = pIdx[0], b = pIdx[t], c = pIdx[t + 1];
        const pa = readVert(a), pb = readVert(b), pc = readVert(c);
        const crossY = (pb[2] - pa[2]) * (pc[0] - pa[0]) - (pb[0] - pa[0]) * (pc[2] - pa[2]);
        if (Math.abs(crossY) < 1e-6) continue;
        if (crossY > 0) indices.push(a, b, c);
        else indices.push(a, c, b);
      }
    }
  };

  // Detect higher-resolution authoritative neighbors along the 4 section borders so coarser tiles
  // (n = 33 or 129) emit exact 1-cell transition fans with zero T-junction cracks against finer (129 or 513) meshes.
  const lookupSeamNeighbor = seamOptions?.lookupNeighbor ?? null;
  const seamSecX = seamOptions?.secX ?? null;
  const seamSecZ = seamOptions?.secZ ?? null;
  const selfIsMock = Boolean(seamOptions?.isMock);
  const selfAuth = seamSecX === 0 && seamSecZ === 0 ? 3 : selfIsMock ? 1 : 2;
  const resolveFinerNeighbor = (nx, nz) => {
    if (typeof lookupSeamNeighbor !== 'function' || seamSecX === null || seamSecZ === null) return null;
    const nb = lookupSeamNeighbor(nx, nz, false);
    if (!nb?.heights || !nb?.region || !(nb.region.size > n)) return null;
    const nbAuth = nx === 0 && nz === 0 ? 3 : nb.isMock ? 1 : 2;
    if (nbAuth < selfAuth) return null;
    const ratio = Math.round((nb.region.size - 1) / (n - 1));
    return ratio >= 2 ? { nb, ratio } : null;
  };
  const finerWest = resolveFinerNeighbor(seamSecX !== null ? seamSecX - 1 : 0, seamSecZ ?? 0);
  const finerEast = resolveFinerNeighbor(seamSecX !== null ? seamSecX + 1 : 0, seamSecZ ?? 0);
  const finerNorth = resolveFinerNeighbor(seamSecX ?? 0, seamSecZ !== null ? seamSecZ - 1 : 0);
  const finerSouth = resolveFinerNeighbor(seamSecX ?? 0, seamSecZ !== null ? seamSecZ + 1 : 0);

  const sampleExactNeighborHeight = (nb, wx, wz) => {
    const src = nb.heights || nb.rawHeights;
    const nr = nb.region;
    const ns = nr.size;
    const u = Math.max(0, Math.min(1, (wx - nr.x) / nr.span + 0.5)) * (ns - 1);
    const v = Math.max(0, Math.min(1, (wz - nr.z) / nr.span + 0.5)) * (ns - 1);
    const i0 = Math.min(ns - 1, Math.floor(u));
    const j0 = Math.min(ns - 1, Math.floor(v));
    const i1 = Math.min(ns - 1, i0 + 1);
    const j1 = Math.min(ns - 1, j0 + 1);
    const fu = u - i0, fv = v - j0;
    return (
      (src[j0 * ns + i0] * (1 - fu) + src[j0 * ns + i1] * fu) * (1 - fv) +
      (src[j1 * ns + i0] * (1 - fu) + src[j1 * ns + i1] * fu) * fv
    );
  };

  const fineEdgeVertCache = new Map();
  const getFineBorderVertex = (sideCode, cellCoord, subIdx, ratio, x, z, nb) => {
    if (subIdx === 0) {
      if (sideCode === 0) return cellCoord * n; // West: (0, j)
      if (sideCode === 1) return (n - 1) * n + cellCoord; // South: (i, n-1)
      if (sideCode === 2) return (cellCoord + 1) * n + (n - 1); // East S->N start: (n-1, j+1)
      return cellCoord + 1; // North E->W start: (i+1, 0)
    }
    if (subIdx === ratio) {
      if (sideCode === 0) return (cellCoord + 1) * n; // West: (0, j+1)
      if (sideCode === 1) return (n - 1) * n + (cellCoord + 1); // South: (i+1, n-1)
      if (sideCode === 2) return cellCoord * n + (n - 1); // East S->N end: (n-1, j)
      return cellCoord; // North E->W end: (i, 0)
    }
    const key = ((sideCode * n + cellCoord) * 64) + subIdx;
    const hit = fineEdgeVertCache.get(key);
    if (hit !== undefined) return hit;
    const h = sampleExactNeighborHeight(nb, x, z);
    const eps = Math.max(1.0, step / ratio);
    const dx = (coastalSampleClamped(heights, x - eps, z, region) - coastalSampleClamped(heights, x + eps, z, region)) / (2 * eps);
    const dz = (coastalSampleClamped(heights, x, z - eps, region) - coastalSampleClamped(heights, x, z + eps, region)) / (2 * eps);
    const idx = n * n + extraVerts.length / 8;
    extraVerts.push(...computeVertexAttribs(x, z, h, dx, dz));
    fineEdgeVertCache.set(key, idx);
    return idx;
  };

  const borderSkirtSegments = [];

  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const k = j * n + i;
      const h00 = heights[k], h10 = heights[k + 1], h01 = heights[k + n], h11 = heights[k + n + 1];
      const lo = Math.min(h00, h10, h01, h11);
      const hi = Math.max(h00, h10, h01, h11);
      const cutsHere = riverBin ? riverBin.get(j * (n - 1) + i) : null;

      const fW = i === 0 ? finerWest : null;
      const fE = i === n - 2 ? finerEast : null;
      const fN = j === 0 ? finerNorth : null;
      const fS = j === n - 2 ? finerSouth : null;

      if (fW || fE || fN || fS) {
        const x0 = region.x + (i / (n - 1) - 0.5) * region.span;
        const x1 = region.x + ((i + 1) / (n - 1) - 0.5) * region.span;
        const z0 = region.z + (j / (n - 1) - 0.5) * region.span;
        const z1 = region.z + ((j + 1) / (n - 1) - 0.5) * region.span;
        const xc = 0.5 * (x0 + x1), zc = 0.5 * (z0 + z1);
        const hc = 0.25 * (h00 + h10 + h01 + h11);
        const dxc = ((h00 - h10) + (h01 - h11)) / (2 * step);
        const dzc = ((h00 - h01) + (h10 - h11)) / (2 * step);
        const vCenter = n * n + extraVerts.length / 8;
        extraVerts.push(...computeVertexAttribs(xc, zc, hc, dxc, dzc));

        let cellHi = Math.max(hi, hc), cellLo = Math.min(lo, hc);
        const fanTris = [];
        const addFanEdge = (vA, vB, isOuterBorder) => {
          const rA = readVert(vA), rB = readVert(vB);
          cellHi = Math.max(cellHi, rA[1], rB[1]);
          cellLo = Math.min(cellLo, rA[1], rB[1]);
          fanTris.push([vCenter, vA, vB]);
          if (isOuterBorder) borderSkirtSegments.push([vA, vB]);
        };

        // 1. West side: NW (k) -> SW (k + n)
        if (fW) {
          for (let s = 0; s < fW.ratio; s++) {
            const za = z0 + (s / fW.ratio) * step, zb = z0 + ((s + 1) / fW.ratio) * step;
            const vA = getFineBorderVertex(0, j, s, fW.ratio, x0, za, fW.nb);
            const vB = getFineBorderVertex(0, j, s + 1, fW.ratio, x0, zb, fW.nb);
            addFanEdge(vA, vB, true);
          }
        } else if (i > 0 && cellSub[j * (n - 1) + (i - 1)]) {
          for (let sj = 0; sj < M; sj++) {
            const a = sj / M, b = (sj + 1) / M;
            addFanEdge(getSubVertex(i * M, j * M + sj, true, h00 * (1 - a) + h01 * a), getSubVertex(i * M, j * M + sj + 1, true, h00 * (1 - b) + h01 * b), false);
          }
        } else {
          addFanEdge(k, k + n, i === 0);
        }

        // 2. South side: SW (k + n) -> SE (k + n + 1)
        if (fS) {
          for (let s = 0; s < fS.ratio; s++) {
            const xa = x0 + (s / fS.ratio) * step, xb = x0 + ((s + 1) / fS.ratio) * step;
            const vA = getFineBorderVertex(1, i, s, fS.ratio, xa, z1, fS.nb);
            const vB = getFineBorderVertex(1, i, s + 1, fS.ratio, xb, z1, fS.nb);
            addFanEdge(vA, vB, true);
          }
        } else if (j < n - 2 && cellSub[(j + 1) * (n - 1) + i]) {
          for (let si = 0; si < M; si++) {
            const a = si / M, b = (si + 1) / M;
            addFanEdge(getSubVertex(i * M + si, (j + 1) * M, true, h01 * (1 - a) + h11 * a), getSubVertex(i * M + si + 1, (j + 1) * M, true, h01 * (1 - b) + h11 * b), false);
          }
        } else {
          addFanEdge(k + n, k + n + 1, j === n - 2);
        }

        // 3. East side: SE (k + n + 1) -> NE (k + 1)
        if (fE) {
          for (let s = 0; s < fE.ratio; s++) {
            const za = z1 - (s / fE.ratio) * step, zb = z1 - ((s + 1) / fE.ratio) * step;
            const vA = getFineBorderVertex(2, j, s, fE.ratio, x1, za, fE.nb);
            const vB = getFineBorderVertex(2, j, s + 1, fE.ratio, x1, zb, fE.nb);
            addFanEdge(vA, vB, true);
          }
        } else if (i < n - 2 && cellSub[j * (n - 1) + (i + 1)]) {
          for (let sj = M; sj > 0; sj--) {
            const a = sj / M, b = (sj - 1) / M;
            addFanEdge(getSubVertex((i + 1) * M, j * M + sj, true, h10 * (1 - a) + h11 * a), getSubVertex((i + 1) * M, j * M + sj - 1, true, h10 * (1 - b) + h11 * b), false);
          }
        } else {
          addFanEdge(k + n + 1, k + 1, i === n - 2);
        }

        // 4. North side: NE (k + 1) -> NW (k)
        if (fN) {
          for (let s = 0; s < fN.ratio; s++) {
            const xa = x1 - (s / fN.ratio) * step, xb = x1 - ((s + 1) / fN.ratio) * step;
            const vA = getFineBorderVertex(3, i, s, fN.ratio, xa, z0, fN.nb);
            const vB = getFineBorderVertex(3, i, s + 1, fN.ratio, xb, z0, fN.nb);
            addFanEdge(vA, vB, true);
          }
        } else if (j > 0 && cellSub[(j - 1) * (n - 1) + i]) {
          for (let si = M; si > 0; si--) {
            const a = si / M, b = (si - 1) / M;
            addFanEdge(getSubVertex(i * M + si, j * M, true, h00 * (1 - a) + h10 * a), getSubVertex(i * M + si - 1, j * M, true, h00 * (1 - b) + h10 * b), false);
          }
        } else {
          addFanEdge(k + 1, k, j === 0);
        }

        if (cellHi > -0.5) {
          for (let t = 0; t < fanTris.length; t++) {
            emitLandTri(fanTris[t][0], fanTris[t][1], fanTris[t][2], cutsHere);
          }
        }
        if (cellLo < 0 && cellHi > (n === 257 ? -24 : -42)) {
          for (let t = 0; t < fanTris.length; t++) {
            submergedIndices.push(fanTris[t][0], fanTris[t][1], fanTris[t][2]);
          }
        }
        continue;
      }

      if (i === 0) borderSkirtSegments.push([k, k + n]);
      if (j === n - 2) borderSkirtSegments.push([k + n, k + n + 1]);
      if (i === n - 2) borderSkirtSegments.push([k + n + 1, k + 1]);
      if (j === 0) borderSkirtSegments.push([k + 1, k]);

      if (!cellSub[j * (n - 1) + i]) {
        const useMainDiag = Math.abs(h00 - h11) < Math.abs(h10 - h01) - 0.01;
        if (hi > -0.5) {
          if (useMainDiag) {
            emitLandTri(k, k + n, k + n + 1, cutsHere);
            emitLandTri(k, k + n + 1, k + 1, cutsHere);
          } else {
            emitLandTri(k, k + n, k + 1, cutsHere);
            emitLandTri(k + 1, k + n, k + n + 1, cutsHere);
          }
        }
        if (lo < 0 && hi > (n === 257 ? -24 : -42)) {
          if (useMainDiag) {
            submergedIndices.push(k, k + n, k + n + 1, k, k + n + 1, k + 1);
          } else {
            submergedIndices.push(k, k + n, k + 1, k + 1, k + n, k + n + 1);
          }
        }
        continue;
      }
      // Subdivide coastal cell into M x M sub-quads; keep outer edges shared with unsubdivided
      // neighbors strictly collinear with the coarse edge so there are zero T-junction cracks.
      const topCoarse = j === 0 || !cellSub[(j - 1) * (n - 1) + i];
      const botCoarse = j === n - 2 || !cellSub[(j + 1) * (n - 1) + i];
      const leftCoarse = i === 0 || !cellSub[j * (n - 1) + (i - 1)];
      const rightCoarse = i === n - 2 || !cellSub[j * (n - 1) + (i + 1)];

      const gridIdx = (si, sj) => {
        const a = si / M;
        const b = sj / M;
        const onTop = sj === 0 && topCoarse;
        const onBot = sj === M && botCoarse;
        const onLeft = si === 0 && leftCoarse;
        const onRight = si === M && rightCoarse;
        const isCollinear = onTop || onBot || onLeft || onRight;
        const hLin =
          onTop ? h00 * (1 - a) + h10 * a :
          onBot ? h01 * (1 - a) + h11 * a :
          onLeft ? h00 * (1 - b) + h01 * b :
          onRight ? h10 * (1 - b) + h11 * b :
          (h00 * (1 - a) + h10 * a) * (1 - b) + (h01 * (1 - a) + h11 * a) * b;
        return getSubVertex(i * M + si, j * M + sj, isCollinear, hLin);
      };

      const useSubMainDiag = Math.abs(h00 - h11) < Math.abs(h10 - h01) - 0.01;
      for (let sj = 0; sj < M; sj++) {
        for (let si = 0; si < M; si++) {
          const v00 = gridIdx(si, sj);
          const v10 = gridIdx(si + 1, sj);
          const v01 = gridIdx(si, sj + 1);
          const v11 = gridIdx(si + 1, sj + 1);
          if (hi > -0.5) {
            if (useSubMainDiag) {
              emitLandTri(v00, v01, v11, cutsHere);
              emitLandTri(v00, v11, v10, cutsHere);
            } else {
              emitLandTri(v00, v01, v10, cutsHere);
              emitLandTri(v10, v01, v11, cutsHere);
            }
          }
          if (lo < 0 && hi > (n === 257 ? -24 : -42)) {
            if (useSubMainDiag) {
              submergedIndices.push(v00, v01, v11, v00, v11, v10);
            } else {
              submergedIndices.push(v00, v01, v10, v10, v01, v11);
            }
          }
        }
      }
    }
  }

  // Emit a -1.5 m vertical manifold border-lip skirt along land section borders (i=0, n-1, j=0, n-1)
  // so multi-resolution chords are 100% watertight from every viewing angle with zero sky/ocean bleed.
  if ((seamOptions || n < 513) && borderSkirtSegments.length > 0) {
    const skirtVertCache = new Map();
    const getSkirtVert = (topIdx) => {
      const hit = skirtVertCache.get(topIdx);
      if (hit !== undefined) return hit;
      const tv = readVert(topIdx);
      const idx = n * n + extraVerts.length / 8;
      extraVerts.push(tv[0], tv[1] - 1.5, tv[2], tv[3], tv[4], tv[5], tv[6], tv[7]);
      skirtVertCache.set(topIdx, idx);
      return idx;
    };
    for (let s = 0; s < borderSkirtSegments.length; s++) {
      const [vA, vB] = borderSkirtSegments[s];
      const rA = readVert(vA), rB = readVert(vB);
      if (Math.max(rA[1], rB[1]) <= -0.5) continue;
      const lA = getSkirtVert(vA), lB = getSkirtVert(vB);
      indices.push(vA, lA, lB, vA, lB, vB);
    }
  }

  if (riverCut?.bankVerts?.length && riverCut?.bankIndices?.length) {
    const bankBase = n * n + extraVerts.length / 8;
    for (let k = 0; k < riverCut.bankVerts.length; k++) extraVerts.push(riverCut.bankVerts[k]);
    for (let k = 0; k + 2 < riverCut.bankIndices.length; k += 3) {
      const a = bankBase + riverCut.bankIndices[k], b = bankBase + riverCut.bankIndices[k + 1], c = bankBase + riverCut.bankIndices[k + 2];
      indices.push(a, b, c);
      if (Math.min(riverCut.bankVerts[riverCut.bankIndices[k] * 8 + 1], riverCut.bankVerts[riverCut.bankIndices[k + 1] * 8 + 1], riverCut.bankVerts[riverCut.bankIndices[k + 2] * 8 + 1]) < 0.0) {
        submergedIndices.push(a, b, c);
      }
    }
  }

  const vertices = new Float32Array(baseVertices.length + extraVerts.length);
  vertices.set(baseVertices, 0);
  if (extraVerts.length) vertices.set(extraVerts, baseVertices.length);

  return {
    vertices,
    indices: new Uint32Array(indices),
    submergedIndices: new Uint32Array(submergedIndices),
  };
}

export function createCoastalViews(regionSpec, heights, portPlacement = null) {
  const region = resolveGlobalCoastalRegion(regionSpec);
  if (region.coastalArchetype === 'river-corridor') {
    const caravel = { length: 20, beam: 6, hydrodynamics: { draft: 2.1 } };
    const atCorridor = (along, inlandOffset, viewHeading, pitch = 1) => {
      const pos = worldFromCoastalFrame(region, along, riverCorridorCenterInland(along) + inlandOffset);
      return Object.freeze(safeLandfallStart(
        heights,
        { x: pos.x, z: pos.z, y: 6, yaw: viewHeading, pitch, heading: viewHeading },
        caravel,
        region
      ));
    };
    const dockWorld = worldFromCoastalFrame(region, -85, 220);
    return Object.freeze({
      horizon: atCorridor(-2750, 0, 354, 1),
      approach: atCorridor(-1650, -10, 348, 3),
      // Opening Nile sailing sightline: broad calm river straight ahead, Khufu/Khafre/Menkaure,
      // the Great Sphinx, Valley Temple & palm-lined Nile banks framed cleanly off the port bow!
      coast: atCorridor(-680, -82, 326, 1),
      harbor: atCorridor(-155, 115, 292, 1),
      dock: Object.freeze(safeLandfallStart(
        heights,
        { x: dockWorld.x, z: dockWorld.z, y: 6, yaw: 348, pitch: 1, heading: 348 },
        caravel,
        region
      )),
    });
  }
  const heading = region.shoreBearing ?? 112;
  const shoreAlong = portPlacement?.center?.shoreAlong ?? 0;
  const shoreInland = portPlacement?.center?.shoreInland ?? -350;
  const viewScale = Math.min(1, region.span / 3200);
  const clampResident = (pos, marginFrac = 0.43) => {
    const maxOff = region.span * marginFrac;
    return {
      x: Math.max(region.x - maxOff, Math.min(region.x + maxOff, pos.x)),
      z: Math.max(region.z - maxOff, Math.min(region.z + maxOff, pos.z)),
    };
  };
  const rawHorizon = worldFromCoastalFrame(
    region,
    shoreAlong - 300 * viewScale,
    shoreInland - Math.max(2200, 9500 * viewScale)
  );
  const rawApproach = clampResident(
    worldFromCoastalFrame(
      region,
      shoreAlong - 120 * viewScale,
      shoreInland - Math.max(620, 2200 * viewScale)
    ),
    0.44
  );
  const coastOffshoreM = region.id === 'venice'
    ? Math.max(180, 320 * viewScale)
    : Math.max(240, 780 * viewScale);
  const rawCoast = clampResident(
    worldFromCoastalFrame(region, shoreAlong, shoreInland - coastOffshoreM),
    0.43
  );
  const rawHarbor = clampResident(
    worldFromCoastalFrame(region, shoreAlong, shoreInland - Math.max(110, 260 * viewScale)),
    0.43
  );
  const rawDock = clampResident(
    portPlacement?.dockBerth
      ? { x: portPlacement.dockBerth.x, z: portPlacement.dockBerth.z }
      : worldFromCoastalFrame(region, shoreAlong - 12 * viewScale, shoreInland - Math.max(82, 90 * viewScale)),
    0.43
  );
  const dockHeading = portPlacement?.dockBerth?.heading ?? (((heading - 108) % 360 + 360) % 360);

  const snapToNavigableBay = (pos, viewHeading = heading) => {
    const n = region.size;
    const span = region.span;
    const inGrid =
      Math.abs(pos.x - region.x) <= span * 0.43 &&
      Math.abs(pos.z - region.z) <= span * 0.43;
    const hRad = (viewHeading * Math.PI) / 180;
    const fwdX = Math.sin(hRad);
    const fwdZ = -Math.cos(hRad);
    const isLagoon = region.id === 'venice';
    const isClearAt = (wx, wz, minH, checkRunway = false) => {
      if (
        terrainSample(heights, wx, wz, region) > minH ||
        terrainSample(heights, wx + 32, wz, region) > minH ||
        terrainSample(heights, wx - 32, wz, region) > minH ||
        terrainSample(heights, wx, wz + 32, region) > minH ||
        terrainSample(heights, wx, wz - 32, region) > minH
      ) return false;
      if (checkRunway) {
        // Ensure a vessel spawning under sail has open sea-room ahead (never pointing straight into a boulder beach 40 m ahead).
        const rMin = isLagoon ? -2.8 : -3.5;
        const dists = isLagoon ? [60, 105] : [65, 120, 175];
        for (const d of dists) {
          if (terrainSample(heights, wx + fwdX * d, wz + fwdZ * d, region) > rMin) return false;
        }
      }
      return true;
    };
    if (inGrid && isClearAt(pos.x, pos.z, isLagoon ? -5.0 : -8.5, true)) return pos;
    const depthTargets = isLagoon ? [-6.5, -4.5, -10.0, -3.6] : [-10.0, -5.5, -3.6];
    for (const requireRunway of [true, false]) {
      for (const targetDepth of depthTargets) {
        let bestX = pos.x, bestZ = pos.z, bestDist2 = Infinity;
        for (let j = 4; j < n - 4; j += 2) {
          const wz = region.z + (j / (n - 1) - 0.5) * span;
          if (Math.abs(wz - region.z) > span * 0.43) continue;
          for (let i = 4; i < n - 4; i += 2) {
            const wx = region.x + (i / (n - 1) - 0.5) * span;
            if (Math.abs(wx - region.x) > span * 0.43) continue;
            const h = heights[j * n + i];
            if (h <= targetDepth && isClearAt(wx, wz, Math.min(-3.4, targetDepth + 1.5), requireRunway)) {
              const d2 = (wx - pos.x) * (wx - pos.x) + (wz - pos.z) * (wz - pos.z);
              if (d2 < bestDist2) {
                bestDist2 = d2;
                bestX = wx;
                bestZ = wz;
              }
            }
          }
        }
        if (bestDist2 < Infinity) return { x: bestX, z: bestZ };
      }
    }
    return pos;
  };

  const caravel = { length: 20, beam: 6, hydrodynamics: { draft: 2.1 } };
  const wrap = (pos, pitch = 1, snapBay = false, viewHeading = heading) => {
    const startPos = snapBay ? snapToNavigableBay(pos, viewHeading) : pos;
    return safeLandfallStart(
      heights,
      { x: startPos.x, z: startPos.z, y: 6, yaw: viewHeading, pitch, heading: viewHeading },
      caravel,
      region
    );
  };

  return Object.freeze({
    horizon: Object.freeze(wrap(rawHorizon, 1, false)),
    approach: Object.freeze(wrap(rawApproach, 4, false)),
    coast: Object.freeze(wrap(rawCoast, 1, true)),
    harbor: Object.freeze(wrap(rawHarbor, 1, true)),
    dock: Object.freeze(wrap(rawDock, 1, false, dockHeading)),
  });
}

// Smooth stair-stepped / blocky DEM & 1550 coastline contours, eliminate the -1.8m..-2.0m
// shoreline cliff step via a continuous signed-distance littoral ramp, fill beach potholes
// (local depressions in coastal sand), and round unconnected outer borders into natural capes.
export function smoothCoastlineAndForeshoreBeaches(
  heights,
  region,
  { preservePortCore = null, connectedEdges = null, taperOuterBorders = false } = {}
) {
  const n = region.size;
  const span = region.span;
  const seed = region.seed || region.vegetationSeed || coastalHashCoords(region.latitude, region.longitude);

  const protectMargin = Math.max(28, (span / Math.max(1, n - 1)) * 1.45);
  const isPortProtected = (i, j) => {
    if (
      connectedEdges &&
      ((connectedEdges.west && i === 0) ||
        (connectedEdges.east && i === n - 1) ||
        (connectedEdges.north && j === 0) ||
        (connectedEdges.south && j === n - 1))
    ) {
      return true;
    }
    if (!preservePortCore) return false;
    const x = region.x + (i / (n - 1) - 0.5) * span;
    const z = region.z + (j / (n - 1) - 0.5) * span;
    if (!portClearanceEnvelope(preservePortCore, x, z, protectMargin)) return true;
    const h = heights[j * n + i];
    if (h <= -0.5) {
      if (preservePortCore.berth && Math.hypot(x - preservePortCore.berth.x, z - preservePortCore.berth.z) <= 135) {
        return true;
      }
      if (
        preservePortCore.dockBerth &&
        Math.hypot(x - preservePortCore.dockBerth.x, z - preservePortCore.dockBerth.z) <= 135
      ) {
        return true;
      }
    }
    return false;
  };

  // Pass 1: Morphological despeckling of 1-cell water pits on land/beaches and 1-cell dry spikes in water
  const work = new Float32Array(heights);
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 1; j < n - 1; j++) {
      for (let i = 1; i < n - 1; i++) {
        if (isPortProtected(i, j)) continue;
        const k = j * n + i;
        const h = work[k];
        if (Math.abs(h) > 8.5) continue;
        let dryCount = 0, wetCount = 0;
        let drySum = 0, wetSum = 0;
        for (let dj = -1; dj <= 1; dj++) {
          for (let di = -1; di <= 1; di++) {
            if (di === 0 && dj === 0) continue;
            const nh = work[(j + dj) * n + (i + di)];
            if (nh > 0.28) {
              dryCount++;
              drySum += nh;
            } else if (nh <= 0.12) {
              wetCount++;
              wetSum += nh;
            }
          }
        }
        // Isolated water pit / pothole surrounded by dry beach or land
        if (h <= 0.25 && dryCount >= 5) {
          heights[k] = drySum / dryCount;
        } else if (h > 0.25 && h < 4.5 && wetCount >= 6) {
          // Isolated 1-cell dry speckle in bay
          heights[k] = wetSum / wetCount;
        }
      }
    }
    work.set(heights);
  }

  // Pass 2: Continuous signed-distance littoral ramp across the 0.0m shoreline contour
  // Eliminates the discontinuous jump from +0.25m..+2.4m down to -1.8m..-2.0m at shoreDistance=0
  const shoreDist = computeCoastalShoreDistances(heights, n, span, 0.25);
  const { distWater, distLand, step } = shoreDist;
  const sdf = new Float32Array(n * n);
  const sdfTmp = new Float32Array(n * n);
  for (let k = 0; k < n * n; k++) {
    sdf[k] = heights[k] > 0.25
      ? Math.max(0.1, distWater[k] - step * 0.45)
      : -Math.max(0.1, distLand[k] - step * 0.45);
  }

  // Smooth the signed distance field with 3 separable Gaussian [1, 2, 1]/4 passes
  // so the sdf = 0 contour is a C2 curve with zero grid-aligned staircase blockiness
  for (let iter = 0; iter < 3; iter++) {
    for (let j = 0; j < n; j++) {
      const row = j * n;
      sdfTmp[row] = sdf[row];
      sdfTmp[row + n - 1] = sdf[row + n - 1];
      for (let i = 1; i < n - 1; i++) {
        sdfTmp[row + i] = 0.25 * sdf[row + i - 1] + 0.5 * sdf[row + i] + 0.25 * sdf[row + i + 1];
      }
    }
    for (let j = 1; j < n - 1; j++) {
      const row = j * n;
      for (let i = 0; i < n; i++) {
        sdf[row + i] = 0.25 * sdfTmp[row - n + i] + 0.5 * sdfTmp[row + i] + 0.25 * sdfTmp[row + n + i];
      }
    }
  }

  const maxLittoralM = Math.max(48, step * 2.8);
  const maxBeachM = Math.max(44, step * 2.5);
  // Protect rocky glaciated/volcanic headlands from being flattened into smooth sandy beach ramps!
  const smoothProv = resolveGeographicCoastalProvince(region);
  const smoothGeo = region.geology ?? estimateGlobalGeologyProfile(region);
  const isRockyHeadlandCoast =
    smoothProv.province === 'glaciated-rocky' ||
    smoothProv.province === 'volcanic-steep' ||
    (smoothGeo.glaciated ?? 0) >= 0.55;
  const gentleSlopeHi = isRockyHeadlandCoast ? 0.18 : 0.28;
  const gentleSlopeLo = isRockyHeadlandCoast ? 0.065 : 0.105;
  work.set(heights);
  const sampleLocalSlope = (i, j) => {
    const il = Math.max(0, i - 1), ir = Math.min(n - 1, i + 1);
    const jd = Math.max(0, j - 1), ju = Math.min(n - 1, j + 1);
    const gx = (work[j * n + ir] - work[j * n + il]) / (Math.max(1, ir - il) * step);
    const gz = (work[ju * n + i] - work[jd * n + i]) / (Math.max(1, ju - jd) * step);
    return Math.hypot(gx, gz);
  };
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      if (isPortProtected(i, j)) continue;
      const k = j * n + i;
      const s = sdf[k];
      const h = heights[k];
      const localSlope = sampleLocalSlope(i, j);
      const gentleCoastWeight = coastalSmoothstep(gentleSlopeHi, gentleSlopeLo, localSlope);
      if (s <= 0 && s >= -maxLittoralM && h < 5.5 && gentleCoastWeight > 0.02) {
        // Continuous multi-cell nearshore shoal ramp: 0.0m at s=0, ~-0.45m at 1st wet cell, -2.1m at maxLittoralM
        const dSea = -s;
        const uSea = Math.min(1, dSea / maxLittoralM);
        const targetSea = -(0.12 + 1.98 * Math.pow(uSea, 0.92));
        const wRamp = (1 - coastalSmoothstep(0.35, 1.0, uSea)) * gentleCoastWeight;
        heights[k] = h * (1 - wRamp) + Math.max(h, targetSea) * wRamp;
      } else if (s > 0 && s <= maxBeachM && h < 8.5 && gentleCoastWeight > 0.02) {
        // Continuous multi-cell foreshore beach ramp on gentle sandy shores (steep sea-cliffs keep full vertical relief)
        const uLand = Math.min(1, s / maxBeachM);
        const minBeachFloor = 0.05 + 1.45 * uLand;
        const gentleBeachTarget = Math.max(minBeachFloor, Math.min(h, 0.08 + 2.35 * Math.pow(uLand, 0.92)));
        const wBeach =
          (1 - coastalSmoothstep(0.3, 1.0, uLand)) *
          (1 - coastalSmoothstep(5.0, 8.5, h)) *
          gentleCoastWeight;
        heights[k] = Math.max(minBeachFloor, h * (1 - wBeach * 0.78) + gentleBeachTarget * (wBeach * 0.78));
      }
    }
  }

  // Pass 3: Fill beach potholes (depression filling across coastal sand & low foreshore <= 185m from water)
  for (let iter = 0; iter < 3; iter++) {
    work.set(heights);
    for (let j = 1; j < n - 1; j++) {
      for (let i = 1; i < n - 1; i++) {
        if (isPortProtected(i, j)) continue;
        const k = j * n + i;
        const s = sdf[k];
        const h = work[k];
        if (s < -step * 1.5 || s > 185 || h > 8.2) continue;
        const localSlope = sampleLocalSlope(i, j);
        if (localSlope > 0.34) continue;
        let sum8 = 0;
        let higherCount = 0;
        for (let dj = -1; dj <= 1; dj++) {
          for (let di = -1; di <= 1; di++) {
            if (di === 0 && dj === 0) continue;
            const nh = work[(j + dj) * n + (i + di)];
            sum8 += nh;
            if (nh > h + 0.04) higherCount++;
          }
        }
        const mean8 = sum8 * 0.125;
        // Fill local pothole / sunken pit if lower than neighbor mean
        if (h < mean8 - 0.025 && higherCount >= 4) {
          heights[k] = mean8 * 0.84 + h * 0.16;
        }
        // Enforce positive monotonic foreshore floor on dry side of smoothed contour so no puddle forms in a beach
        if (s > 0.25 && s <= 95 && heights[k] < 6.0) {
          const foreshoreFloor = Math.min(1.65, 0.06 + 0.022 * s);
          if (heights[k] < foreshoreFloor) {
            heights[k] = foreshoreFloor;
          }
        }
      }
    }
  }

  // Pass 4: Isotropic 3x3 Gaussian contour polish along the littoral & beach zone (|sdf| <= 52m, |h| <= 6.5m)
  const smoothBandM = Math.max(46, step * 3.4);
  for (let iter = 0; iter < 2; iter++) {
    work.set(heights);
    for (let j = 1; j < n - 1; j++) {
      for (let i = 1; i < n - 1; i++) {
        if (isPortProtected(i, j)) continue;
        const k = j * n + i;
        const s = sdf[k];
        const h = work[k];
        if (Math.abs(s) > smoothBandM || h > 6.5 || h < -8.0) continue;
        const localSlope = sampleLocalSlope(i, j);
        const gentleWeight = coastalSmoothstep(gentleSlopeHi, gentleSlopeLo, localSlope);
        if (gentleWeight <= 0.02) continue;
        const g =
          (work[(j - 1) * n + (i - 1)] +
            2 * work[(j - 1) * n + i] +
            work[(j - 1) * n + (i + 1)] +
            2 * work[j * n + (i - 1)] +
            4 * h +
            2 * work[j * n + (i + 1)] +
            work[(j + 1) * n + (i - 1)] +
            2 * work[(j + 1) * n + i] +
            work[(j + 1) * n + (i + 1)]) *
          0.0625;
        const w =
          (1 - coastalSmoothstep(smoothBandM * 0.45, smoothBandM, Math.abs(s))) *
          (1 - coastalSmoothstep(4.2, 6.5, Math.max(0, h))) *
          gentleWeight;
        heights[k] = h * (1 - w * 0.82) + g * (w * 0.82);
      }
    }
  }

  // Optional Pass 5: Round any unconnected outer world boundary into a natural cape/shoal
  if (taperOuterBorders) {
    const connW = Boolean(connectedEdges?.west);
    const connE = Boolean(connectedEdges?.east);
    const connN = Boolean(connectedEdges?.north);
    const connS = Boolean(connectedEdges?.south);
    for (let j = 0; j < n; j++) {
      const v = j / (n - 1);
      const z = region.z + (v - 0.5) * span;
      for (let i = 0; i < n; i++) {
        const u = i / (n - 1);
        const x = region.x + (u - 0.5) * span;
        let dEdge = 1.0;
        if (!connW && u < dEdge) dEdge = u;
        if (!connE && 1 - u < dEdge) dEdge = 1 - u;
        if (!connN && v < dEdge) dEdge = v;
        if (!connS && 1 - v < dEdge) dEdge = 1 - v;
        if (dEdge >= 0.11) continue;
        const k = j * n + i;
        if (heights[k] <= -14) continue;
        if (span >= 4096 && heights[k] > 0.5) continue;
        const capeNoise = coastalFbm2D(x * 0.0022, z * 0.0022, seed + 941, 2);
        const margin = 0.055 + 0.045 * capeNoise;
        if (dEdge >= margin) continue;
        const t = coastalSmoothstep(0.0, margin, dEdge);
        const shelfDepth = -16 - (1 - t) * 8;
        heights[k] = shelfDepth * (1 - t) + heights[k] * t;
      }
    }
  }
  return heights;
}

function finalizeProceduralCoastalPack(
  pack,
  heights,
  elevationSource = 'procedural-geomorphology',
  satelliteData = null,
  preserveRealCoast = false,
  groundOnly = false
) {
  const { region } = pack;
  if (!pack.skipPortPlacement && !pack.taperOuterBorders) {
    const dirs = detectCoastalContinuationDirs(heights, region.size, region.shoreBearing, {
      seawardBearing: region.seawardBearing,
    });
    const dirSet = new Set(dirs.map((d) => `${d.dx},${d.dz}`));
    const autoConnected = pack.connectedEdges || {
      west: dirSet.has('-1,0'),
      east: dirSet.has('1,0'),
      north: dirSet.has('0,-1'),
      south: dirSet.has('0,1'),
    };
    pack.connectedEdges = autoConnected;
    prepareSectionConnectedBorders(heights, region.size, autoConnected);
  }
  // Retain un-tapered raw heights so adjacent streaming sections stitch C0/C1-continuously
  pack.rawHeights = new Float32Array(heights);
  smoothCoastlineAndForeshoreBeaches(heights, region, {
    connectedEdges: pack.connectedEdges || null,
    taperOuterBorders: Boolean(pack.taperOuterBorders),
  });
  const port = pack.skipPortPlacement
    ? {
        regionId: region.id,
        name: region.name,
        era: 1550,
        center: { x: region.x, z: region.z, elevation: 2.5, shoreAlong: 0 },
        berth: { x: region.x, z: region.z, depth: 8, heading: region.shoreBearing ?? 112 },
        clearRadius: 0,
        instances: [],
      }
    : placeCoastalPort(region, heights, { coastIsReal: pack.coastIsReal ?? /terrarium/.test(elevationSource) });
  if (!pack.skipPortPlacement) {
    smoothCoastlineAndForeshoreBeaches(heights, region, {
      preservePortCore: port,
      connectedEdges: pack.connectedEdges || null,
      taperOuterBorders: Boolean(pack.taperOuterBorders),
    });
  }
  const climateProfile = pack.climateProfile ?? estimateLocalClimateProfile(region.latitude, region.longitude, region);
  // The ground and its port alone, for a caller that is about to carve another land out of this one
  // (build1550HistoricalTerritoryPack): the city, the paint and the planting would be made here only to be
  // made again over the carved heights. completeProceduralCoastalPack dresses it after all if that falls through.
  if (groundOnly) {
    return Object.assign(pack, { region, heights, port, elevationSource, climateProfile, groundOnly: { elevationSource, satelliteData } });
  }
  return dressProceduralCoastalPack(pack, heights, port, elevationSource, satelliteData, climateProfile);
}

// Static wind-aligned asymmetric aeolian dune swells (gentle windward stoss ramp, sharp sinuous crest,
// steep ~32° leeward slip face) + wind-scoured desert bedrock outcroppings on arid coasts (Hormuz, Sahara,
// Mauritania, Callao, Cape Verde). Tapers strictly to zero over water, beaches, harbors, towns, and borders.
function aeolianDuneWave(phase) {
  const w = ((phase / (Math.PI * 2)) % 1 + 1) % 1;
  const crest = 0.74;
  let h;
  if (w < crest) {
    const t = w / crest;
    h = Math.pow(t, 0.84) * (1.0 - 0.12 * (1.0 - t) * (1.0 - t));
  } else {
    const t = (w - crest) / (1.0 - crest);
    h = Math.pow(1.0 - t, 1.38);
  }
  return h * 2.0 - 1.0;
}

export function applyAridDuneRelief(heights, region, port, climateProfile) {
  if (!heights || !region || !climateProfile) return false;
  const koppen = climateProfile.koppenCode || '';
  const isHyperArid =
    Boolean(climateProfile.isHyperAridDesert) ||
    koppen === 'BWh' ||
    koppen === 'BWk' ||
    (climateProfile.climate === 'arid' && (climateProfile.annualPrecipMm ?? 999) < 300);
  const isArid = isHyperArid || koppen === 'BSh' || koppen === 'BSk' || climateProfile.climate === 'arid';
  if (!isArid) return false;

  const n = region.size;
  const span = region.span;
  const step = span / (n - 1);
  const seed = (region.vegetationSeed ?? 47231) >>> 0;
  const strength = isHyperArid ? 1.0 : 0.44;

  // Regional prevailing aeolian wind vector (blows toward [wx, wz]):
  // Persian Gulf Shamal (NW -> SE), Saharan Harmattan (NE -> SW), Peruvian Humboldt (S -> N).
  const lat = region.latitude ?? 25;
  const lon = region.longitude ?? 0;
  let windDeg = 135; // default NW -> SE
  if (lon >= 35 && lon <= 68 && lat >= 12 && lat <= 34) windDeg = 142; // Hormuz / Arabian Shamal
  else if (lon >= -26 && lon <= 35 && lat >= 10 && lat <= 33) windDeg = 228; // Saharan / Cape Verde Harmattan
  else if (lat < -4 && lon >= -84 && lon <= -68) windDeg = 345; // Peruvian / Atacama southerly
  const wRad = windDeg * COASTAL_DEG_TO_RAD;
  const wx = Math.sin(wRad), wz = -Math.cos(wRad);
  const w2Rad = (windDeg + 21) * COASTAL_DEG_TO_RAD;
  const wx2 = Math.sin(w2Rad), wz2 = -Math.cos(w2Rad);

  const px = port?.center?.x ?? region.x;
  const pz = port?.center?.z ?? region.z;
  const portClear = Math.max(280, (port?.clearRadius ?? 180) * 1.75);
  const portOuter = portClear + 260;
  const src = new Float32Array(heights);

  for (let j = 1; j < n - 1; j++) {
    const v = j / (n - 1);
    const z = region.z + (v - 0.5) * span;
    const edgeV = Math.min(v, 1 - v);
    for (let i = 1; i < n - 1; i++) {
      const k = j * n + i;
      const h0 = src[k];
      if (h0 < 4.5) continue;
      const u = i / (n - 1);
      const edgeMask = coastalSmoothstep(0.0, 0.012, Math.min(u, 1 - u, edgeV));
      if (edgeMask <= 0.001) continue;
      const x = region.x + (u - 0.5) * span;
      const distPort = port ? Math.hypot(x - px, z - pz) : 9999;
      const portMask = port ? coastalSmoothstep(portClear, portOuter, distPort) : 1.0;
      if (portMask <= 0.001) continue;
      // Preserve flat Giza Plateau bedrock monument terraces & irrigated Nile floodplain while
      // letting golden Saharan erg dunes roll dramatically behind and beyond the Pyramids!
      let monumentMask = 1.0;
      if (region.coastalArchetype === 'river-corridor') {
        const cf = coastalFrame(region, x, z);
        if (h0 < 9.5) continue;
        if (region.id === 'giza-nile' && cf.inland > 360 && cf.inland < 1880 && Math.abs(cf.along) < 1050) {
          monumentMask = coastalSmoothstep(1550, 1920, cf.inland);
          if (monumentMask <= 0.002) continue;
        }
      }

      const gx = (src[k + 1] - src[k - 1]) / (2 * step);
      const gz = (src[k + n] - src[k - n]) / (2 * step);
      const slope0 = Math.hypot(gx, gz);
      const elevMask = coastalSmoothstep(4.5, 16.0, h0);
      const slopeMask = coastalSmoothstep(0.62, 0.20, slope0);
      const env = elevMask * portMask * edgeMask * strength;
      if (env <= 0.002) continue;

      // Sinuous domain-warped crestlines (barchan / transverse desert erg swells)
      const warpA = (coastalFbm2D(x * 0.0019 + 2.7, z * 0.0019 - 4.1, seed ^ 0x4b1d5a23, 3) - 0.5) * 92.0;
      const warpB = (coastalFbm2D(x * 0.0046 - 7.3, z * 0.0046 + 1.9, seed ^ 0x2f6e2b1, 2) - 0.5) * 28.0;
      const uWind = x * wx + z * wz + warpA;
      const vCross = -x * wz + z * wx;
      const barchanLens = 0.56 + 0.44 * Math.sin(vCross * 0.016 + warpA * 0.025);

      // Primary transverse/barchan mega-dune waves (λ = 148 m) + secondary oblique sand swells (λ = 66 m)
      const megaWave = aeolianDuneWave((uWind / 148.0) * Math.PI * 2);
      const secWind = x * wx2 + z * wz2 + warpB;
      const secWave = aeolianDuneWave((secWind / 66.0) * Math.PI * 2);

      // Procedural wind-scoured desert bedrock / salt-dome outcroppings breaking through the dune sand
      const rockRaw = coastalUberNoise2D(x * 0.0038 + 4.3, z * 0.0038 - 2.1, seed ^ 0x91e10da5, {
        octaves: 3,
        warp: 0.44,
        erosion: 1.75,
        sharpness: 0.70,
      });
      const outcropMask = coastalSmoothstep(0.65, 0.79, rockRaw);
      // Stepped mesa/yardang rock protrusion + wind-scoured moat clearing dunes right at rock toe
      const outcropStep = outcropMask * (1.0 - 0.18 * Math.sin(outcropMask * Math.PI * 3.0));
      const outcropH = outcropStep * 11.5 * env * coastalSmoothstep(0.85, 0.15, slope0);
      const duneKeep = (1.0 - outcropMask * 0.72) * slopeMask;
      const duneH = (megaWave * 7.2 * barchanLens + secWave * 2.75) * duneKeep * env * monumentMask;

      heights[k] = Math.max(0.4, Math.min(895, h0 + duneH + outcropH * monumentMask));
    }
  }
  return true;
}

function syncRegionAridProfileAndDunes(region, heights, port, climateProfile, elevationSource = null) {
  if (climateProfile && !Object.isFrozen(region)) {
    if (climateProfile.climate) region.climate = climateProfile.climate;
    if (climateProfile.koppenCode) region.koppenCode = climateProfile.koppenCode;
    if (Number.isFinite(climateProfile.annualPrecipMm)) region.annualPrecipMm = climateProfile.annualPrecipMm;
  }
  // Never sculpt synthetic dune relief on top of real surveyed Terrarium DEM elevation data.
  if (elevationSource && String(elevationSource).includes('terrarium') && !region.syntheticTerrain) {
    return;
  }
  applyAridDuneRelief(heights, region, port, climateProfile);
}

function dressProceduralCoastalPack(pack, heights, port, elevationSource, satelliteData, climateProfile) {
  const { region } = pack;
  syncRegionAridProfileAndDunes(region, heights, port, climateProfile, elevationSource);
  // The country round the port, its board's (js/old-world.js): its town, its works and its waterfront are laid first,
  // and the port's dock, ways and props are read from them.
  const surveyHeights = pack.skipPortPlacement ? null : new Float32Array(heights);
  let country = pack.skipPortPlacement ? null : oldWorldCountry(region, heights, port, null, { skipRiverCutPolys: Boolean(pack.skipMesh) });
  if (!country && !pack.skipPortPlacement && hasMonumentalSitePlan(region)) {
    country = buildMonumentalSiteCity({
      region,
      heightAt: (x, z) => terrainSample(heights, x, z, region),
      worldFromFrame: worldFromCoastalFrame,
      riverCenterAt: riverCorridorCenterInland,
    });
  }
  if (port) port._resolvedCountry = country;
  if (country) {
    port.country = {
      board: country.board ?? null,
      places: country.places ?? null,
      seat: country.seat ?? null,
      riverReaches: country.riverReaches ?? null,
      ponds: country.ponds ?? null,
      bridges: country.bridges ?? null,
      rebuildHerds: country.rebuildHerds ?? null,
      chimneys: country.chimneys ?? [],
      burningSites: country.burningSites ?? [],
      forgeLights: country.forgeLights ?? [],
      constructionYards: country.constructionYards ?? [],
      windmillClearings: country.windmillClearings ?? [],
    };
    port.riverCut = country.riverCut ?? null;
  }
  const cityPlan = country?.plan ?? null;
  const builtCity = oldWorldCityOf(cityPlan);
  if (port) port.city = builtCity;
  // A founded country names who mans its seat; the port's forts are manned from that roll.
  if (country?.watch) port.watch = country.watch;
  // The forts, batteries and watchtowers of its board, as built: their guns and posts are manned from its watch.
  port.works = country?.works ?? [];
  // Its seat's walls, manned from the same watch (js/fort-plan.js portCircuitBuildings).
  port.circuits = country?.circuits ?? [];
  port.furniture = country?.furniture ?? [];
  if (!pack.skipPortPlacement) {
    settlePortOnWaterfront(port, heights, region, country?.waterfront ?? []);
    // A board's town's roads are its board's alone.
    const suppressSyntheticCountryRoads = Boolean(boardTownHeld(region));
    const streetObstacles = country ? {
      lots: cityPlan?.lots ?? null,
      rivers: country.board?.rivers ?? null,
      origin: country.board?.origin ?? null,
      wallCurtains: country.wallCurtains ?? null,
      gates: cityPlan?.gates ?? null,
    } : null;
    const streetWaterAt = port?.country ? createInlandWaterSampler(port.country) : null;
    port.streets = layTownStreets(port, (x, z) => terrainSurfaceSample(heights, x, z, region), {
      suppressSyntheticCountryRoads,
      obstacles: streetObstacles,
      inlandWaterAt: streetWaterAt,
    });
    port.props = layPortProps(port, (x, z) => terrainSurfaceSample(heights, x, z, region));
  }
  if (cityPlan?.paving?.length) {
    port.streets = paveCityStreets(port.streets, cityPlan.paving, {
      lots: cityPlan.lots,
      waterfront: port.waterfront,
      works: port.works,
      paving: scenePavingProfile(region, port),
    });
  }
  if (!pack.skipPortPlacement && port) {
    port.urbanClutter = layUrbanClutter(port, (x, z) => terrainSurfaceSample(heights, x, z, region));
  }
  const shoreDist = computeCoastalShoreDistances(heights, region.size, region.span, 0.25);
  const beaches = synthesizeCoastalBeaches(region, heights, satelliteData, shoreDist, {
    rawHeights: pack.rawHeights,
    portPlacement: port,
  });
  const mesh = pack.skipMesh ? null : buildCoastalMesh(region, heights, beaches, shoreDist, port, pack.rawHeights);
  const landKind = pack.skipMesh ? computeCoastalLandKind(region, heights, beaches, shoreDist, port, pack.rawHeights) : null;
  const biome = synthesizeCoastalBiome(region, heights, beaches, port, satelliteData);
  const albedo = synthesizeCoastalAlbedo(region, heights, beaches, port, biome, satelliteData, shoreDist);
  const vegetation = seedCoastalVegetation(region, heights, biome, beaches, port, 5, shoreDist);
  if (port && !pack.skipPortPlacement && vegetation.palms?.length >= 8) port.palms = vegetation.palms;
  const views = pack.skipPortPlacement ? null : createCoastalViews(region, heights, port);

  const coastalHerds = country?.herds ?? (pack.skipPortPlacement ? null : seedCoastalWildlife({
    region,
    heightAt: (x, z) => terrainSample(heights, x, z, region),
    port,
    climateProfile,
    speciesIds: { gull: ANIMAL_TYPE.gull, parrot: ANIMAL_TYPE.parrot, pelican: ANIMAL_TYPE.pelican },
  }));

  const sceneManifest = composeSceneManifest({ region, port, climate: climateProfile, year: region.year });
  Object.assign(pack, {
    region,
    heights,
    mesh,
    landKind,
    beaches,
    port,
    city: builtCity,
    // Where Castle and Commons' model founded this coast: what the GPU stamps onto the ground's colours.
    board: country?.board ?? null,
    inlandWater: country?.inlandWater ?? null,
    herds: coastalHerds,
    sceneManifest,
    surveyHeights: country?.board ? surveyHeights : null,
    biome,
    albedo,
    vegetation,
    views,
    elevationSource,
    climateProfile,
    groundOnly: null,
  });
  return pack;
}

async function dressProceduralCoastalPackAsync(pack, heights, port, elevationSource, satelliteData, climateProfile) {
  const { region } = pack;
  syncRegionAridProfileAndDunes(region, heights, port, climateProfile, elevationSource);
  const surveyHeights = pack.skipPortPlacement ? null : new Float32Array(heights);
  let country = pack.skipPortPlacement ? null : oldWorldCountry(region, heights, port, null, { skipRiverCutPolys: Boolean(pack.skipMesh) });
  if (!country && !pack.skipPortPlacement && hasMonumentalSitePlan(region)) {
    country = buildMonumentalSiteCity({
      region,
      heightAt: (x, z) => terrainSample(heights, x, z, region),
      worldFromFrame: worldFromCoastalFrame,
      riverCenterAt: riverCorridorCenterInland,
    });
  }
  if (port) port._resolvedCountry = country;
  if (country) {
    port.country = {
      board: country.board ?? null,
      places: country.places ?? null,
      seat: country.seat ?? null,
      riverReaches: country.riverReaches ?? null,
      ponds: country.ponds ?? null,
      bridges: country.bridges ?? null,
      rebuildHerds: country.rebuildHerds ?? null,
      chimneys: country.chimneys ?? [],
      burningSites: country.burningSites ?? [],
      forgeLights: country.forgeLights ?? [],
      constructionYards: country.constructionYards ?? [],
      windmillClearings: country.windmillClearings ?? [],
    };
    port.riverCut = country.riverCut ?? null;
  }
  const cityPlan = country?.plan ?? null;
  const builtCity = oldWorldCityOf(cityPlan);
  if (port) port.city = builtCity;
  if (country?.watch) port.watch = country.watch;
  port.works = country?.works ?? [];
  port.circuits = country?.circuits ?? [];
  port.furniture = country?.furniture ?? [];
  await coastalYieldFrame();
  if (!pack.skipPortPlacement) {
    settlePortOnWaterfront(port, heights, region, country?.waterfront ?? []);
    const suppressSyntheticCountryRoads = Boolean(boardTownHeld(region));
    const streetObstacles = country ? {
      lots: cityPlan?.lots ?? null,
      rivers: country.board?.rivers ?? null,
      origin: country.board?.origin ?? null,
      wallCurtains: country.wallCurtains ?? null,
      gates: cityPlan?.gates ?? null,
    } : null;
    const streetWaterAt = port?.country ? createInlandWaterSampler(port.country) : null;
    port.streets = layTownStreets(port, (x, z) => terrainSurfaceSample(heights, x, z, region), {
      suppressSyntheticCountryRoads,
      obstacles: streetObstacles,
      inlandWaterAt: streetWaterAt,
    });
    await coastalYieldFrame();
    port.props = layPortProps(port, (x, z) => terrainSurfaceSample(heights, x, z, region));
  }
  if (cityPlan?.paving?.length) {
    port.streets = paveCityStreets(port.streets, cityPlan.paving, {
      lots: cityPlan.lots,
      waterfront: port.waterfront,
      works: port.works,
      paving: scenePavingProfile(region, port),
    });
  }
  if (!pack.skipPortPlacement && port) {
    port.urbanClutter = layUrbanClutter(port, (x, z) => terrainSurfaceSample(heights, x, z, region));
  }
  await coastalYieldFrame();
  const shoreDist = computeCoastalShoreDistances(heights, region.size, region.span, 0.25);
  const beaches = synthesizeCoastalBeaches(region, heights, satelliteData, shoreDist, {
    rawHeights: pack.rawHeights,
    portPlacement: port,
  });
  await coastalYieldFrame();
  const mesh = pack.skipMesh ? null : buildCoastalMesh(region, heights, beaches, shoreDist, port, pack.rawHeights);
  const landKind = pack.skipMesh ? computeCoastalLandKind(region, heights, beaches, shoreDist, port, pack.rawHeights) : null;
  await coastalYieldFrame();
  const biome = synthesizeCoastalBiome(region, heights, beaches, port, satelliteData);
  await coastalYieldFrame();
  const albedo = await synthesizeCoastalAlbedoAsync(region, heights, beaches, port, biome, satelliteData, shoreDist);
  await coastalYieldFrame();
  const vegetation = seedCoastalVegetation(region, heights, biome, beaches, port, 5, shoreDist);
  if (port && !pack.skipPortPlacement && vegetation.palms?.length >= 8) port.palms = vegetation.palms;
  const views = pack.skipPortPlacement ? null : createCoastalViews(region, heights, port);

  const coastalHerds = country?.herds ?? (pack.skipPortPlacement ? null : seedCoastalWildlife({
    region,
    heightAt: (x, z) => terrainSample(heights, x, z, region),
    port,
    climateProfile,
    speciesIds: { gull: ANIMAL_TYPE.gull, parrot: ANIMAL_TYPE.parrot, pelican: ANIMAL_TYPE.pelican },
  }));

  const sceneManifest = composeSceneManifest({ region, port, climate: climateProfile, year: region.year });
  Object.assign(pack, {
    region,
    heights,
    mesh,
    landKind,
    beaches,
    port,
    city: builtCity,
    board: country?.board ?? null,
    inlandWater: country?.inlandWater ?? null,
    herds: coastalHerds,
    sceneManifest,
    surveyHeights: country?.board ? surveyHeights : null,
    biome,
    albedo,
    vegetation,
    views,
    elevationSource,
    climateProfile,
    groundOnly: null,
  });
  return pack;
}

async function finalizeProceduralCoastalPackAsync(
  pack,
  heights,
  elevationSource = 'procedural-geomorphology',
  satelliteData = null,
  preserveRealCoast = false,
  groundOnly = false
) {
  const { region } = pack;
  if (!pack.skipPortPlacement && !pack.taperOuterBorders) {
    const dirs = detectCoastalContinuationDirs(heights, region.size, region.shoreBearing, {
      seawardBearing: region.seawardBearing,
    });
    const dirSet = new Set(dirs.map((d) => `${d.dx},${d.dz}`));
    const autoConnected = pack.connectedEdges || {
      west: dirSet.has('-1,0'),
      east: dirSet.has('1,0'),
      north: dirSet.has('0,-1'),
      south: dirSet.has('0,1'),
    };
    pack.connectedEdges = autoConnected;
    prepareSectionConnectedBorders(heights, region.size, autoConnected);
  }
  pack.rawHeights = new Float32Array(heights);
  smoothCoastlineAndForeshoreBeaches(heights, region, {
    connectedEdges: pack.connectedEdges || null,
    taperOuterBorders: Boolean(pack.taperOuterBorders),
  });
  await coastalYieldFrame();
  const port = pack.skipPortPlacement
    ? {
        regionId: region.id,
        name: region.name,
        era: 1550,
        center: { x: region.x, z: region.z, elevation: 2.5, shoreAlong: 0 },
        berth: { x: region.x, z: region.z, depth: 8, heading: region.shoreBearing ?? 112 },
        clearRadius: 0,
        instances: [],
      }
    : placeCoastalPort(region, heights, { coastIsReal: pack.coastIsReal ?? /terrarium/.test(elevationSource) });
  if (!pack.skipPortPlacement) {
    smoothCoastlineAndForeshoreBeaches(heights, region, {
      preservePortCore: port,
      connectedEdges: pack.connectedEdges || null,
      taperOuterBorders: Boolean(pack.taperOuterBorders),
    });
  }
  const climateProfile = pack.climateProfile ?? estimateLocalClimateProfile(region.latitude, region.longitude, region);
  if (groundOnly) {
    return Object.assign(pack, { region, heights, port, elevationSource, climateProfile, groundOnly: { elevationSource, satelliteData } });
  }
  await coastalYieldFrame();
  return dressProceduralCoastalPackAsync(pack, heights, port, elevationSource, satelliteData, climateProfile);
}

export async function completeProceduralCoastalPackAsync(pack) {
  const pending = pack?.groundOnly;
  if (!pending) return pack;
  return dressProceduralCoastalPackAsync(pack, pack.heights, pack.port, pending.elevationSource, pending.satelliteData, pack.climateProfile);
}

// The port's waterfront as its board laid it (js/board-waterfront.js): the seat's moles take her alongside, a line's
// reach from the nearest of them (settleDockBerth, which dredges mud and never land), and the port reaches as far as
// its works and its waterfront do.
export function settlePortOnWaterfront(port, heights, region, waterfront) {
  port.waterfront = waterfront;
  const seat = waterfront.filter((w) => w.seat !== false);
  const moles = seat.filter((w) => w.kind === 'pier');
  const dock = settleDockBerth(heights, region, moles.length ? moles : seat.filter((w) => w.kind === 'quay'), port.dockBerth);
  port.dockBerth = { ...port.dockBerth, x: dock.x, z: dock.z, depth: Math.max(5.5, -terrainSample(heights, dock.x, dock.z, region)) };
  const c = port.center;
  let reach = 0;
  for (const w of seat) reach = Math.max(reach, Math.hypot(w.x - c.x, w.z - c.z) + Math.hypot(w.width, w.length) * 0.5);
  for (const work of port.works ?? []) reach = Math.max(reach, Math.hypot(work.x - c.x, work.z - c.z) + Math.hypot(work.w ?? 0, work.d ?? 0) * 0.5);
  port.reach = reach;
  return port;
}

// A pack left as ground and port only is dressed here: its city laid, its ground painted and planted.
export function completeProceduralCoastalPack(pack) {
  const pending = pack?.groundOnly;
  if (!pending) return pack;
  return dressProceduralCoastalPack(pack, pack.heights, pack.port, pending.elevationSource, pending.satelliteData, pack.climateProfile);
}

export function generateProceduralCoastalPack(regionSpec = 'cartagena', overrides = {}, precomputedHeights = null) {
  const mergedSpec =
    overrides && Object.keys(overrides).length > 0
      ? typeof regionSpec === 'string'
        ? { ...(SPANISH_MAIN_1550_REGIONS[regionSpec] || {}), id: regionSpec, ...overrides }
        : { ...regionSpec, ...overrides }
      : regionSpec;
  const region = resolveGlobalCoastalRegion(mergedSpec);
  const skipMesh = Boolean(overrides?.skipMesh);
  if (overrides?.deferSynthesis) {
    return { region, elevationSource: 'pending-dem', ...(skipMesh ? { skipMesh: true } : {}) };
  }
  const srcHeights = precomputedHeights instanceof Float32Array ? new Float32Array(precomputedHeights) : synthesizeCoastalTerrain(region);
  return finalizeProceduralCoastalPack(
    { region, ...(skipMesh ? { skipMesh: true } : {}) },
    srcHeights,
    precomputedHeights ? 'survey-dem' : 'procedural-geomorphology',
    null,
    Boolean(overrides?.preserveRealCoast || precomputedHeights),
  );
}

function rasterizeTileGrid(loaded, tx0, ty0, w, h) {
  const pixels = new Uint8ClampedArray(w * h * 4);
  if (loaded.every((t) => t.rgba)) {
    for (const { tx, ty, rgba } of loaded) {
      const ox = (tx - tx0) * 256;
      const oy = (ty - ty0) * 256;
      for (let row = 0; row < 256; row++) {
        const srcStart = row * 256 * 4;
        const dstStart = ((oy + row) * w + ox) * 4;
        pixels.set(rgba.subarray(srcStart, srcStart + 256 * 4), dstStart);
      }
    }
    return pixels;
  }
  const canvas =
    typeof OffscreenCanvas === 'function'
      ? new OffscreenCanvas(w, h)
      : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  for (const { tx, ty, bmp } of loaded) {
    if (!bmp) continue;
    ctx.drawImage(bmp, (tx - tx0) * 256, (ty - ty0) * 256);
    bmp.close();
  }
  pixels.set(ctx.getImageData(0, 0, w, h).data);
  return pixels;
}

let _cachedCoastlineRings = null;
async function loadCoastlineRingsForSnap(fetchFn) {
  if (_cachedCoastlineRings) return _cachedCoastlineRings;
  try {
    const res = await fetchFn('assets/world/land.json');
    if (res && res.ok) {
      _cachedCoastlineRings = await res.json();
      return _cachedCoastlineRings;
    }
  } catch { /* ignore */ }
  return null;
}

export function snapCoordinateToCoastlineRings(lat, lon, rings, maxDeg = 3.5) {
  if (!Array.isArray(rings) || rings.length === 0) return null;
  const cosLat = Math.max(0.1, Math.cos(lat * COASTAL_DEG_TO_RAD));
  const useGlobalMetric = !Number.isFinite(maxDeg) || maxDeg > 10;
  let bestLat = lat, bestLon = lon, bestScore = Infinity;
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 2) continue;
    for (let i = 0; i < ring.length - 1; i++) {
      const [x0, y0] = ring[i];
      const [x1, y1] = ring[i + 1];
      if (Math.abs(x1 - x0) > 180) continue; // skip antimeridian wrap segment
      const dx = x1 - x0, dy = y1 - y0;
      const lenSq = dx * dx + dy * dy;
      const refLon = lon + ((((x0 - lon) + 540) % 360) - 180) - (x0 - lon);
      const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((refLon - x0) * dx + (lat - y0) * dy) / lenSq)) : 0;
      const px = x0 + t * dx;
      const py = y0 + t * dy;
      const rawDLon = ((((px - lon) + 540) % 360) - 180);
      const midCos = useGlobalMetric ? Math.max(0.1, Math.cos(((lat + py) * 0.5) * COASTAL_DEG_TO_RAD)) : cosLat;
      const dLon = rawDLon * midCos;
      const dLat = py - lat;
      const degDist = Math.hypot(dLon, dLat);
      if (degDist > maxDeg) continue;
      // Local clicks weight latitude 2.4x so peninsula clicks snap East/West at the same latitude;
      // global inland snaps (maxDeg > 10) use true isotropic distance to the nearest ocean coast.
      const score = useGlobalMetric ? degDist : Math.hypot(dLon, dLat * 2.4);
      if (score < bestScore) {
        bestScore = score;
        bestLat = Number(py.toFixed(4));
        bestLon = Number(px.toFixed(4));
      }
    }
  }
  return bestScore < Infinity ? { latitude: bestLat, longitude: bestLon } : null;
}

// Search a ~300km x 300km regional AWS Terrarium DEM mosaic (2x2 tiles at zoom 8)
// to locate the true 0m shoreline for ANY inland or offshore coordinate worldwide.
export async function findNearestCoastlineInRealDEM(lat, lon, fetchFn = null, _triedWest = false) {
  const effectiveFetch = fetchFn || (typeof fetch === 'function' && typeof createImageBitmap === 'function' ? fetch : null);
  if (!effectiveFetch) return null;
  const z = 8;
  const nTiles = 2 ** z;
  const fx = ((lon + 180) / 360) * nTiles;
  const rLat = Math.max(-85, Math.min(85, lat)) * COASTAL_DEG_TO_RAD;
  const fy = ((1 - Math.log(Math.tan(rLat) + 1 / Math.cos(rLat)) / Math.PI) / 2) * nTiles;
  const tx0 = Math.floor(fx - 0.5);
  const ty0 = Math.max(0, Math.min(nTiles - 2, Math.floor(fy - 0.5)));
  const w = 512, h = 512;
  try {
    const reqs = [];
    for (let ty = ty0; ty <= ty0 + 1; ty++) {
      for (let tx = tx0; tx <= tx0 + 1; tx++) {
        const wrappedX = ((tx % nTiles) + nTiles) % nTiles;
        const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${wrappedX}/${ty}.png`;
        reqs.push(
          Promise.resolve(effectiveFetch(url, { mode: 'cors' })).then(async (res) => {
            if (res instanceof Uint8Array || res instanceof Uint8ClampedArray) return { tx, ty, rgba: res };
            if (!res?.ok) return null;
            const bmp = await createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
            return { tx, ty, bmp };
          }).catch(() => null)
        );
      }
    }
    const loaded = await Promise.all(reqs);
    if (!loaded.every(Boolean)) {
      for (const item of loaded) item?.bmp?.close?.();
      return null;
    }
    const pixels = rasterizeTileGrid(loaded, tx0, ty0, w, h);
    const elev = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const k = i * 4;
      elev[i] = pixels[k] * 256 + pixels[k + 1] + pixels[k + 2] / 256 - 32768;
    }
    const cx = (fx - tx0) * 256;
    const cy = (fy - ty0) * 256;
    let bestPx = -1, bestPy = -1, bestScore = Infinity, bestWaterDx = 0, bestWaterDy = 0;
    for (let py = 4; py < h - 4; py++) {
      for (let px = 4; px < w - 4; px++) {
        const e = elev[py * w + px];
        if (e <= 0.35 || e > 250) continue;
        // Require adjacent sea-level water (<= 0.05m) AND open water 3 pixels (~1.6km) further in that direction
        let wdx = 0, wdy = 0;
        if (elev[py * w + (px - 1)] <= 0.05 && elev[py * w + (px - 3)] <= 0.0) wdx -= 1;
        if (elev[py * w + (px + 1)] <= 0.05 && elev[py * w + (px + 3)] <= 0.0) wdx += 1;
        if (elev[(py - 1) * w + px] <= 0.05 && elev[(py - 3) * w + px] <= 0.0) wdy -= 1;
        if (elev[(py + 1) * w + px] <= 0.05 && elev[(py + 3) * w + px] <= 0.0) wdy += 1;
        if (wdx === 0 && wdy === 0) continue;
        const dx = px - cx;
        const dy = (py - cy) * 2.0; // Prefer East/West coast snap at the same latitude
        const score = dx * dx + dy * dy;
        if (score < bestScore) {
          bestScore = score;
          bestPx = px;
          bestPy = py;
          bestWaterDx = wdx;
          bestWaterDy = wdy;
        }
      }
    }
    if (bestPx >= 0) {
      const outTileX = tx0 + (bestPx + 0.5) / 256;
      const outTileY = ty0 + (bestPy + 0.5) / 256;
      const outLon = (outTileX / nTiles) * 360 - 180;
      const nMerc = Math.PI - (2 * Math.PI * outTileY) / nTiles;
      const outLat = Math.atan(0.5 * (Math.exp(nMerc) - Math.exp(-nMerc))) * COASTAL_RAD_TO_DEG;
      const shoreBearing =
        bestWaterDx !== 0 || bestWaterDy !== 0
          ? Math.round(((Math.atan2(-bestWaterDx, bestWaterDy) * COASTAL_RAD_TO_DEG) % 360 + 360) % 360)
          : undefined;
      return {
        latitude: Number(outLat.toFixed(4)),
        longitude: Number(outLon.toFixed(4)),
        ...(shoreBearing !== undefined ? { shoreBearing } : {}),
      };
    }
    // If user typed a positive longitude (e.g. 81.312 instead of -81.312 for 81.312°W) that landed in landlocked Eurasia, try -lon!
    if (!_triedWest && lon > 30 && lon < 130 && lat > 5 && lat < 50) {
      return findNearestCoastlineInRealDEM(lat, -lon, effectiveFetch, true);
    }
  } catch { /* ignore */ }
  return null;
}

const _terrariumTileRgbaCache = new Map();
const TERRARIUM_TILE_CACHE_MAX = 40;

export function trimTerrariumTileCache(maxKeep = 16) {
  const limit = Math.max(0, Math.floor(maxKeep));
  while (_terrariumTileRgbaCache.size > limit) {
    const oldestKey = _terrariumTileRgbaCache.keys().next().value;
    _terrariumTileRgbaCache.delete(oldestKey);
  }
}

function fetchCachedTerrariumTileRgba(demUrl, signal) {
  let cached = _terrariumTileRgbaCache.get(demUrl);
  if (cached) return cached;
  const fetchOnce = () =>
    fetch(demUrl, { signal, mode: 'cors' }).then(async (res) => {
      if (!res?.ok) throw new Error(`Terrarium HTTP ${res?.status}`);
      const bmp = await createImageBitmap(await res.blob(), {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
      });
      const canvas =
        typeof OffscreenCanvas === 'function'
          ? new OffscreenCanvas(256, 256)
          : Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      const rgba = new Uint8ClampedArray(256 * 256 * 4);
      rgba.set(ctx.getImageData(0, 0, 256, 256).data);
      return rgba;
    });
  const p = fetchOnce()
    .catch((err) => {
      if (signal?.aborted) throw err;
      return fetchOnce();
    })
    .catch((err) => {
      _terrariumTileRgbaCache.delete(demUrl);
      throw err;
    });
  if (_terrariumTileRgbaCache.size >= TERRARIUM_TILE_CACHE_MAX) {
    const oldestKey = _terrariumTileRgbaCache.keys().next().value;
    _terrariumTileRgbaCache.delete(oldestKey);
  }
  _terrariumTileRgbaCache.set(demUrl, p);
  return p;
}

// Fetch real high-resolution SRTM/NED/ETOPO1 elevation tiles from AWS Terrarium
// (zoom 13 = ~18m resolution) AND co-registered Esri World Imagery
// satellite orthophoto tiles (https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x})
// in parallel. Applies Saba's coastal bathymetry skirt model and spectral satellite
// auto-placement of 3D forests, coconut palms, and sandy beaches.
// Coarse radar elevation rings round a steep island that stands in deep water: a skirt of false land a few metres
// high lies off the true shore, with needle patches too small to be ground. Here land counts only where it rises
// above that ringing in a patch big enough to be real, or touches such a patch; the rest goes back to the sea.
// A real low coast fails the same test (measured on the shipped ports: a fifth of the land at Acapulco and Rio, and
// the islets of Fort-Royal's bay), so this runs only for a region that asks for it with steepIslandDem.
// Returns how many cells it drowned.
// Repairs corrupted elevation datum-step blocks and vertical void spikes in real-world DEM tiles (notably AWS
// Terrarium north of 60 deg N where Viewfinder/GMTED/ArcticDEM mosaic seams drop 400-930 m sheer monolith towers
// directly into 0-10 m ocean or meadow). Leaves real steep mountains & volcanic islands (e.g. Saba, Rio, fjords)
// untouched when they rise smoothly without impossible 75-89 deg vertical discontinuities.
// Mutates `dem` (rows x cols row-major Float32Array) in place and returns { repairedComponents, slopeRelaxed }.
export function despikeCoastalDem(dem, cols, rows, stepM = 16, refDem = null) {
  if (!dem || !(cols > 2) || !(rows > 2) || dem.length < cols * rows) {
    return { repairedComponents: 0, slopeRelaxed: 0, refReplaced: 0 };
  }
  const N = cols * rows;
  const step = Math.max(4, Number.isFinite(stepM) ? stepM : 16);
  const cliffThresh = Math.max(65, step * 4.0); // ~76 deg sheer discontinuity in one cell
  const maxStep = Math.max(18, step * 1.12);    // ~48 deg natural mountain/fjord slope envelope on corrupted tiles
  let maxJump = 0;
  for (let y = 0; y < rows; y++) {
    const row = y * cols;
    for (let x = 0; x < cols; x++) {
      const k = row + x;
      const v = dem[k];
      if (!Number.isFinite(v)) continue;
      if (x + 1 < cols) {
        const d = Math.abs(v - dem[k + 1]);
        if (d > maxJump) maxJump = d;
      }
      if (y + 1 < rows) {
        const d = Math.abs(v - dem[k + cols]);
        if (d > maxJump) maxJump = d;
      }
    }
  }
  if (maxJump <= cliffThresh) return { repairedComponents: 0, slopeRelaxed: 0, refReplaced: 0 };

  // Stage 0: Cross-scale Z10 reference repair. When Z13 tiles carry corrupted mosaic blocks (e.g. AWS Terrarium
  // north of 60 deg N injecting +400..930 m phantom towers over flat ocean/hills while Z10 stays clean), compare
  // land elevations (clamped >= 0 so deep underwater ocean bathymetry in Z10 never triggers false mismatches) and
  // smoothly replace divergent corrupted patches with the clean regional reference elevation.
  let refReplaced = 0;
  if (refDem && refDem.length >= N) {
    // Verify refDem is genuinely co-registered with dem across the bulk of the grid (median land discrepancy <= 35 m
    // and divergent cells < 35% of the grid) before using it to repair localized Z13 corrupted mosaic blocks.
    const landDiffs = [];
    const divMask = new Uint8Array(N);
    let candidateCount = 0;
    for (let k = 0; k < N; k++) {
      const rh = refDem[k];
      if (!Number.isFinite(rh)) continue;
      const landDem = Math.max(0, dem[k]);
      const landRef = Math.max(0, rh);
      const diff = Math.abs(landDem - landRef);
      if ((k & 7) === 0 && (landDem > 0.25 || landRef > 0.25)) landDiffs.push(diff);
      if (diff > 85) {
        divMask[k] = 1;
        candidateCount++;
      }
    }
    const medDiff = landDiffs.length ? landDiffs.slice().sort((a, b) => a - b)[landDiffs.length >> 1] : Infinity;
    if (candidateCount > 0 && candidateCount < N * 0.35 && medDiff <= 35) {
      refReplaced = candidateCount;
      // Compute 6-cell Manhattan distance from corrupted mask so corrupted bilinear cliff skirts also fall back
      // cleanly to the Z10 reference and blend seamlessly into surrounding healthy Z13 cells.
      const dist = new Uint8Array(N).fill(255);
      const q = new Int32Array(N);
      let qh = 0, qt = 0;
      for (let k = 0; k < N; k++) {
        if (divMask[k]) { dist[k] = 0; q[qt++] = k; }
      }
      while (qh < qt) {
        const cur = q[qh++];
        const d = dist[cur];
        if (d >= 6) continue;
        const cx = cur % cols, cy = (cur / cols) | 0;
        const dn = d + 1;
        if (cx > 0 && dist[cur - 1] === 255) { dist[cur - 1] = dn; q[qt++] = cur - 1; }
        if (cx + 1 < cols && dist[cur + 1] === 255) { dist[cur + 1] = dn; q[qt++] = cur + 1; }
        if (cy > 0 && dist[cur - cols] === 255) { dist[cur - cols] = dn; q[qt++] = cur - cols; }
        if (cy + 1 < rows && dist[cur + cols] === 255) { dist[cur + cols] = dn; q[qt++] = cur + cols; }
      }
      for (let k = 0; k < N; k++) {
        const d = dist[k];
        if (d > 6) continue;
        const rh = refDem[k];
        if (!Number.isFinite(rh)) continue;
        // Hard replace core + 2-cell bilinear skirt; smooth cosine feather over cells 3..6.
        const w = d <= 2 ? 1.0 : 0.5 * (1 + Math.cos(((d - 2) / 5) * Math.PI));
        const target = rh <= 0.25 ? Math.min(dem[k], rh) : rh;
        dem[k] = dem[k] * (1 - w) + target * w;
      }
      // Re-measure maxJump after clean Z10 replacement: if every sheer anomaly is now gone, skip Stage A/B!
      maxJump = 0;
      for (let y = 0; y < rows; y++) {
        const row = y * cols;
        for (let x = 0; x < cols; x++) {
          const k = row + x;
          const v = dem[k];
          if (x + 1 < cols) { const d = Math.abs(v - dem[k + 1]); if (d > maxJump) maxJump = d; }
          if (y + 1 < rows) { const d = Math.abs(v - dem[k + cols]); if (d > maxJump) maxJump = d; }
        }
      }
      if (maxJump <= cliffThresh) return { repairedComponents: 0, slopeRelaxed: 0, refReplaced };
    }
  }

  // Stage A: Flood-fill connected components separated by sheer discontinuities > cliffThresh.
  // Isolated corrupted mosaic blocks/towers or pits (<30% of grid whose median jumps > 0.6*cliffThresh across
  // their sheer border) are cleanly erased and harmonically inpainted from their valid surrounding boundary.
  const comp = new Int32Array(N).fill(-1);
  const queue = new Int32Array(N);
  const comps = [];
  let cid = 0;
  for (let start = 0; start < N; start++) {
    if (comp[start] >= 0) continue;
    let qh = 0, qt = 0;
    queue[qt++] = start;
    comp[start] = cid;
    const cells = [];
    const borderVals = [];
    while (qh < qt) {
      const cur = queue[qh++];
      cells.push(cur);
      const cx = cur % cols, cy = (cur / cols) | 0;
      const v = dem[cur];
      const nbrs = [
        cx > 0 ? cur - 1 : -1,
        cx + 1 < cols ? cur + 1 : -1,
        cy > 0 ? cur - cols : -1,
        cy + 1 < rows ? cur + cols : -1,
      ];
      for (let m = 0; m < 4; m++) {
        const nb = nbrs[m];
        if (nb < 0) continue;
        const nv = dem[nb];
        if (Math.abs(v - nv) <= cliffThresh) {
          if (comp[nb] < 0) {
            comp[nb] = cid;
            queue[qt++] = nb;
          }
        } else {
          borderVals.push(nv);
        }
      }
    }
    comps.push({ cid, cells, borderVals });
    cid++;
  }
  comps.sort((a, b) => b.cells.length - a.cells.length);
  const medianOf = (arr) => {
    const s = arr.slice().sort((a, b) => a - b);
    return s[s.length >> 1];
  };
  const bad = new Uint8Array(N);
  let repairedComponents = 0;
  for (let ci = 1; ci < comps.length; ci++) {
    const { cells, borderVals } = comps[ci];
    if (!borderVals.length || cells.length >= N * 0.30) continue;
    const sampleIn = [];
    const stride = Math.max(1, (cells.length / 256) | 0);
    for (let i = 0; i < cells.length; i += stride) sampleIn.push(dem[cells[i]]);
    const medIn = medianOf(sampleIn);
    const medOut = medianOf(borderVals);
    if (Math.abs(medIn - medOut) > cliffThresh * 0.6) {
      for (let i = 0; i < cells.length; i++) bad[cells[i]] = 1;
      repairedComponents += cells.length;
    }
  }
  if (repairedComponents > 0) {
    // BFS-seed each bad cell from the nearest valid boundary cell, then harmonic-smooth inside the masked patch.
    const dist = new Int32Array(N).fill(-1);
    let qh = 0, qt = 0;
    for (let y = 0; y < rows; y++) {
      const row = y * cols;
      for (let x = 0; x < cols; x++) {
        const k = row + x;
        if (bad[k]) continue;
        if (
          (x > 0 && bad[k - 1]) ||
          (x + 1 < cols && bad[k + 1]) ||
          (y > 0 && bad[k - cols]) ||
          (y + 1 < rows && bad[k + cols])
        ) {
          dist[k] = 0;
          queue[qt++] = k;
        }
      }
    }
    while (qh < qt) {
      const cur = queue[qh++];
      const cx = cur % cols, cy = (cur / cols) | 0;
      const dNext = dist[cur] + 1;
      const vCur = dem[cur];
      const nbrs = [
        cx > 0 ? cur - 1 : -1,
        cx + 1 < cols ? cur + 1 : -1,
        cy > 0 ? cur - cols : -1,
        cy + 1 < rows ? cur + cols : -1,
      ];
      for (let m = 0; m < 4; m++) {
        const nb = nbrs[m];
        if (nb >= 0 && bad[nb] && dist[nb] < 0) {
          dist[nb] = dNext;
          dem[nb] = vCur;
          queue[qt++] = nb;
        }
      }
    }
    const scratch = new Float32Array(N);
    for (let iter = 0; iter < 20; iter++) {
      scratch.set(dem);
      for (let y = 0; y < rows; y++) {
        const row = y * cols;
        const y0 = y > 0 ? row - cols : row;
        const y1 = y + 1 < rows ? row + cols : row;
        for (let x = 0; x < cols; x++) {
          const k = row + x;
          if (!bad[k]) continue;
          const x0 = x > 0 ? x - 1 : x;
          const x1 = x + 1 < cols ? x + 1 : x;
          dem[k] = 0.25 * (scratch[y0 + x] + scratch[y1 + x] + scratch[row + x0] + scratch[row + x1]);
        }
      }
    }
  }

  // Stage B: Fast-sweeping physical cliff-slope envelope (catches corrupted strips still connected to a hillside
  // on one side without flattening normal terrain where |diff| <= maxStep), followed by gentle local smoothing on
  // relaxed cells so repaired ridges look organic rather than sawtooth pyramids.
  const diagStep = maxStep * Math.SQRT2;
  const relaxed = new Uint8Array(N);
  let slopeRelaxed = 0;
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < rows; y++) {
      const row = y * cols;
      for (let x = 0; x < cols; x++) {
        const k = row + x;
        const orig = dem[k];
        let v = orig;
        if (y > 0) v = Math.min(v, dem[k - cols] + maxStep);
        if (x > 0) v = Math.min(v, dem[k - 1] + maxStep);
        if (y > 0 && x > 0) v = Math.min(v, dem[k - cols - 1] + diagStep);
        if (y > 0 && x + 1 < cols) v = Math.min(v, dem[k - cols + 1] + diagStep);
        if (v < orig - 1e-3) {
          dem[k] = v;
          if (!relaxed[k]) { relaxed[k] = 1; slopeRelaxed++; }
        }
      }
    }
    for (let y = rows - 1; y >= 0; y--) {
      const row = y * cols;
      for (let x = cols - 1; x >= 0; x--) {
        const k = row + x;
        const orig = dem[k];
        let v = orig;
        if (y + 1 < rows) v = Math.min(v, dem[k + cols] + maxStep);
        if (x + 1 < cols) v = Math.min(v, dem[k + 1] + maxStep);
        if (y + 1 < rows && x + 1 < cols) v = Math.min(v, dem[k + cols + 1] + diagStep);
        if (y + 1 < rows && x > 0) v = Math.min(v, dem[k + cols - 1] + diagStep);
        if (v < orig - 1e-3) {
          dem[k] = v;
          if (!relaxed[k]) { relaxed[k] = 1; slopeRelaxed++; }
        }
      }
    }
  }
  if (slopeRelaxed > 0) {
    // Dilate mask by 1 cell along land ridges so transitions blend smoothly without pulling shoreline below sea level.
    const smoothMask = new Uint8Array(relaxed);
    for (let y = 1; y < rows - 1; y++) {
      const row = y * cols;
      for (let x = 1; x < cols - 1; x++) {
        const k = row + x;
        if (!relaxed[k] && dem[k] > 2.0 && (relaxed[k - 1] || relaxed[k + 1] || relaxed[k - cols] || relaxed[k + cols])) {
          smoothMask[k] = 1;
        }
      }
    }
    const scratch = new Float32Array(N);
    for (let iter = 0; iter < 6; iter++) {
      scratch.set(dem);
      for (let y = 1; y < rows - 1; y++) {
        const row = y * cols;
        for (let x = 1; x < cols - 1; x++) {
          const k = row + x;
          if (!smoothMask[k]) continue;
          dem[k] = 0.2 * (scratch[k] + scratch[k - 1] + scratch[k + 1] + scratch[k - cols] + scratch[k + cols]);
        }
      }
    }
  }
  return { repairedComponents, slopeRelaxed, refReplaced };
}

// Remove vertical coastal tidal-datum shelves (+0.3..+2.55 m flat open ocean in AWS Terrarium / USGS 3DEP / NED
// along high-tide coasts like the Gulf of Maine, Bay of Fundy, Alaska, and Scotland) using sea-connected flood-fill
// against co-registered satellite open-water pixels. Never drowns inland lakes, forests, beaches, or rocky islands.
export function drownTerrariumOceanDatumOffset(rawDem, n, span, satelliteData) {
  if (!rawDem || !satelliteData?.rgba || !(n > 2)) return 0;
  const step = span / Math.max(1, n - 1);
  const inv2Step = 1 / Math.max(1e-3, 2 * step);
  const candidate = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) {
    const v = j / (n - 1);
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const h = rawDem[k];
      if (!(h > 0.25 && h <= 2.55)) continue;
      const hl = rawDem[j * n + Math.max(0, i - 1)];
      const hr = rawDem[j * n + Math.min(n - 1, i + 1)];
      const hd = rawDem[Math.max(0, j - 1) * n + i];
      const hu = rawDem[Math.min(n - 1, j + 1) * n + i];
      const slope = Math.hypot((hr - hl) * inv2Step, (hu - hd) * inv2Step);
      if (slope > 0.15) continue;
      const sat = sampleSatelliteEquirectangular(satelliteData, i / (n - 1), v);
      if (sat?.isOpenWater) candidate[k] = 1;
    }
  }
  const visited = new Uint8Array(n * n);
  const q = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const onEdge = i === 0 || i === n - 1 || j === 0 || j === n - 1;
      if (rawDem[k] <= 0.25 || (onEdge && candidate[k])) {
        visited[k] = 1;
        q.push(k);
      }
    }
  }
  for (let head = 0; head < q.length; head++) {
    const cur = q[head];
    const cx = cur % n, cy = (cur / n) | 0;
    if (cx > 0 && !visited[cur - 1] && candidate[cur - 1]) { visited[cur - 1] = 1; q.push(cur - 1); }
    if (cx + 1 < n && !visited[cur + 1] && candidate[cur + 1]) { visited[cur + 1] = 1; q.push(cur + 1); }
    if (cy > 0 && !visited[cur - n] && candidate[cur - n]) { visited[cur - n] = 1; q.push(cur - n); }
    if (cy + 1 < n && !visited[cur + n] && candidate[cur + n]) { visited[cur + n] = 1; q.push(cur + n); }
  }
  let drowned = 0;
  for (let k = 0; k < n * n; k++) {
    if (candidate[k] && visited[k]) {
      rawDem[k] = -0.5;
      drowned++;
    }
  }
  return drowned;
}

export function drownDemCoastalRinging(rawDem, n, maxDem, landCount) {
  const coreThresh = maxDem > 240 ? 5.2 : 2.4;
  const minComponentCells = Math.max(48, Math.min(180, Math.floor(landCount * 0.015)));
  const visited = new Uint8Array(n * n);
  const coreMask = new Uint8Array(n * n);
  let keptCoreCells = 0;
  for (let k = 0; k < n * n; k++) {
    if (rawDem[k] <= coreThresh || visited[k]) continue;
    const q = [k];
    visited[k] = 1;
    for (let head = 0; head < q.length; head++) {
      const cur = q[head];
      const cx = cur % n, cy = (cur / n) | 0;
      if (cx > 0 && !visited[cur - 1] && rawDem[cur - 1] > coreThresh) { visited[cur - 1] = 1; q.push(cur - 1); }
      if (cx + 1 < n && !visited[cur + 1] && rawDem[cur + 1] > coreThresh) { visited[cur + 1] = 1; q.push(cur + 1); }
      if (cy > 0 && !visited[cur - n] && rawDem[cur - n] > coreThresh) { visited[cur - n] = 1; q.push(cur - n); }
      if (cy + 1 < n && !visited[cur + n] && rawDem[cur + n] > coreThresh) { visited[cur + n] = 1; q.push(cur + n); }
    }
    if (q.length >= minComponentCells) {
      for (let idx = 0; idx < q.length; idx++) coreMask[q[idx]] = 1;
      keptCoreCells += q.length;
    }
  }
  if (keptCoreCells < minComponentCells) return 0;
  const validLand = new Uint8Array(coreMask);
  const fringeThresh = maxDem > 240 ? 2.2 : 1.0;
  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      const k = y * n + x;
      if (validLand[k] || rawDem[k] <= fringeThresh) continue;
      if (coreMask[k - 1] || coreMask[k + 1] || coreMask[k - n] || coreMask[k + n]) {
        validLand[k] = 1;
      }
    }
  }
  let drowned = 0;
  for (let k = 0; k < n * n; k++) {
    if (!validLand[k] && rawDem[k] > 0.25) {
      rawDem[k] = -1.5;
      drowned++;
    }
  }
  return drowned;
}

export function sampleRegionalCoastalDem(regionalDem, lat, lon) {
  if (!regionalDem?.heights || !(regionalDem.cols > 1) || !(regionalDem.rows > 1)) return NaN;
  const latSpan = regionalDem.maxLat - regionalDem.minLat;
  const lonSpan = regionalDem.maxLon - regionalDem.minLon;
  if (!(latSpan > 1e-9) || !(lonSpan > 1e-9)) return NaN;
  // Never clamp out-of-envelope coordinates to the boundary pixel: outer sections (±3, ±4) must not
  // fabricate flat ocean or smeared cliff walls where real islands sit beyond the ringCount=2 envelope.
  const epsLat = latSpan * 1e-4 + 1e-5;
  const epsLon = lonSpan * 1e-4 + 1e-5;
  if (
    lat < regionalDem.minLat - epsLat ||
    lat > regionalDem.maxLat + epsLat ||
    lon < regionalDem.minLon - epsLon ||
    lon > regionalDem.maxLon + epsLon
  ) {
    return NaN;
  }
  const u = Math.max(0, Math.min(1, (lon - regionalDem.minLon) / lonSpan)) * (regionalDem.cols - 1);
  const vNorm = Math.max(0, Math.min(1, (regionalDem.maxLat - lat) / latSpan));
  const v = (regionalDem.northFirst === false ? 1 - vNorm : vNorm) * (regionalDem.rows - 1);
  const i0 = Math.min(regionalDem.cols - 1, Math.floor(u));
  const j0 = Math.min(regionalDem.rows - 1, Math.floor(v));
  const i1 = Math.min(regionalDem.cols - 1, i0 + 1);
  const j1 = Math.min(regionalDem.rows - 1, j0 + 1);
  const fu = u - i0;
  const fv = v - j0;
  const src = regionalDem.heights;
  const cols = regionalDem.cols;
  return (
    (src[j0 * cols + i0] * (1 - fu) + src[j0 * cols + i1] * fu) * (1 - fv) +
    (src[j1 * cols + i0] * (1 - fu) + src[j1 * cols + i1] * fu) * fv
  );
}

// Fetch a compact Z10/Z11 AWS Terrarium SRTM envelope (4..9 256x256 PNG tiles) covering the full 5x5
// (~41 km x 41 km) coastal mosaic around (region.latitude, region.longitude) so surrounding mock sections
// (Almada, Belém, Caparica, Mar da Palha, Montijo, Alcochete, Barreiro, Atlantic Ocean) carry real geography immediately.
export async function fetchRegionalCoastalDemEnvelope(
  region,
  { ringCount = 2, zoom = 10, fetchTile = null, timeoutMs = 9000 } = {}
) {
  if (!region || !Number.isFinite(region.latitude) || !Number.isFinite(region.longitude)) return null;
  const canBrowserFetch = !fetchTile && typeof fetch === 'function' && typeof createImageBitmap === 'function';
  if (!fetchTile && !canBrowserFetch) return null;
  const geoSpan = region.demGeoSpan || (region.span < 4000 ? 6800 : region.span || 8192);
  const halfExtentM = (Math.max(1, ringCount) + 0.56) * geoSpan;
  const cosLat = Math.max(0.1, Math.cos(region.latitude * COASTAL_DEG_TO_RAD));
  const halfLat = halfExtentM / 111195;
  const halfLon = halfExtentM / (111195 * cosLat);
  const minLat = Math.max(-84.5, region.latitude - halfLat);
  const maxLat = Math.min(84.5, region.latitude + halfLat);
  const minLon = region.longitude - halfLon;
  const maxLon = region.longitude + halfLon;
  const numTiles = 2 ** zoom;
  const lonToTileX = (lon) => Math.floor(((lon + 180) / 360) * numTiles);
  const latToTileY = (lat) => {
    const r = Math.max(-85, Math.min(85, lat)) * COASTAL_DEG_TO_RAD;
    return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * numTiles);
  };
  const tx0 = lonToTileX(minLon);
  const tx1 = lonToTileX(maxLon);
  const ty0 = latToTileY(maxLat);
  const ty1 = latToTileY(minLat);
  const tileCols = tx1 - tx0 + 1;
  const tileRows = ty1 - ty0 + 1;
  if (tileCols < 1 || tileCols > 6 || tileRows < 1 || tileRows > 6) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const reqs = [];
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const wrappedX = ((tx % numTiles) + numTiles) % numTiles;
        const demUrl = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${wrappedX}/${ty}.png`;
        reqs.push(
          fetchTile
            ? Promise.resolve(fetchTile(demUrl, { tx: wrappedX, ty, zoom, signal: controller.signal })).then(async (res) => {
                if (res instanceof Uint8Array || res instanceof Uint8ClampedArray) {
                  return { tx, ty, rgba: res };
                }
                if (!res?.ok) throw new Error(`Terrarium HTTP ${res?.status}`);
                const bmp = await createImageBitmap(await res.blob(), {
                  premultiplyAlpha: 'none',
                  colorSpaceConversion: 'none',
                });
                return { tx, ty, bmp };
              })
            : fetchCachedTerrariumTileRgba(demUrl, controller.signal).then((rgba) => ({ tx, ty, rgba }))
        );
      }
    }
    const loaded = await Promise.all(reqs);
    const gw = tileCols * 256;
    const gh = tileRows * 256;
    const pixels = rasterizeTileGrid(loaded, tx0, ty0, gw, gh);
    const decodePx = (px, py) => {
      const ix = Math.max(0, Math.min(gw - 1, px));
      const iy = Math.max(0, Math.min(gh - 1, py));
      const k = (iy * gw + ix) * 4;
      return pixels[k] * 256 + pixels[k + 1] + pixels[k + 2] / 256 - 32768;
    };
    const sampleMerc = (lat, lon) => {
      const fx = ((lon + 180) / 360) * numTiles - tx0;
      const r = Math.max(-85, Math.min(85, lat)) * COASTAL_DEG_TO_RAD;
      const fy = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * numTiles - ty0;
      const px = fx * 256 - 0.5;
      const py = fy * 256 - 0.5;
      const x0 = Math.floor(px), y0 = Math.floor(py);
      const ax = px - x0, ay = py - y0;
      const h00 = decodePx(x0, y0), h10 = decodePx(x0 + 1, y0);
      const h01 = decodePx(x0, y0 + 1), h11 = decodePx(x0 + 1, y0 + 1);
      return (h00 * (1 - ax) + h10 * ax) * (1 - ay) + (h01 * (1 - ax) + h11 * ax) * ay;
    };
    const cols = Math.min(641, Math.max(257, tileCols * 192 + 1));
    const rows = Math.min(641, Math.max(257, tileRows * 192 + 1));
    const heights = new Float32Array(cols * rows);
    for (let j = 0; j < rows; j++) {
      const lat = maxLat - (j / (rows - 1)) * (maxLat - minLat);
      const rowOff = j * cols;
      for (let i = 0; i < cols; i++) {
        const lon = minLon + (i / (cols - 1)) * (maxLon - minLon);
        heights[rowOff + i] = sampleMerc(lat, lon);
      }
    }
    const regionalStepM = ((maxLat - minLat) * 111195) / Math.max(1, rows - 1);
    despikeCoastalDem(heights, cols, rows, regionalStepM);
    const envelope = {
      heights,
      cols,
      rows,
      minLat,
      maxLat,
      minLon,
      maxLon,
      zoom,
      ringCount,
      tiles: loaded.length,
      northFirst: true,
    };
    envelope.sample = (lat, lon) => sampleRegionalCoastalDem(envelope, lat, lon);
    return envelope;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function upgradeProceduralPackWithRealDEM(
  pack,
  { fetchTile = null, fetchSatelliteTile = null, zoom = 13, demSpan = null, timeoutMs = 12000, _snapAttempted = false, isNeighborSection = false, snapToCoast = true, groundOnly = false } = {}
) {
  // snapToCoast:false pins region.latitude/longitude (and x/z) exactly: used when
  // the caller has already placed the region in the world frame (late spawn), so
  // the land can never jump to a different geographic spot than the ship's track.
  if (snapToCoast === false) _snapAttempted = true;
  const ensureFallback = (p) => (p?.heights ? p : p?.region ? finalizeProceduralCoastalPack(p, synthesizeCoastalTerrain(p.region), undefined, undefined, undefined, groundOnly) : p);
  const effectiveFetch = fetchTile || (typeof fetch === 'function' && typeof createImageBitmap === 'function' ? fetch : null);
  if (!pack?.region || !effectiveFetch) return ensureFallback(pack);
  let { region } = pack;
  const n = region.size;
  const span = region.span;
  const sampleSpan = demSpan || span;
  const cosLat = Math.max(0.1, Math.cos(region.latitude * COASTAL_DEG_TO_RAD));
  const halfLat = (sampleSpan * 0.51) / 111195;
  const halfLon = (sampleSpan * 0.51) / (111195 * cosLat);
  const numTiles = 2 ** zoom;
  const lonToTileX = (lon, nTiles = numTiles) => Math.floor(((lon + 180) / 360) * nTiles);
  const latToTileY = (lat, nTiles = numTiles) => {
    const r = Math.max(-85, Math.min(85, lat)) * COASTAL_DEG_TO_RAD;
    return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * nTiles);
  };
  const tx0 = lonToTileX(region.longitude - halfLon);
  const tx1 = lonToTileX(region.longitude + halfLon);
  const ty0 = latToTileY(region.latitude + halfLat);
  const ty1 = latToTileY(region.latitude - halfLat);
  const cols = tx1 - tx0 + 1;
  const rows = ty1 - ty0 + 1;
  if (cols < 1 || cols > 6 || rows < 1 || rows > 6) return ensureFallback(pack);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const w = cols * 256;
    const h = rows * 256;
    const tilePromises = [];
    const satPromises = [];
    const wantSatellite =
      !isNeighborSection &&
      Boolean(fetchSatelliteTile || (!fetchTile && typeof fetch === 'function' && typeof createImageBitmap === 'function'));

    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const wrappedX = ((tx % numTiles) + numTiles) % numTiles;
        const demUrl = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${wrappedX}/${ty}.png`;
        tilePromises.push(
          fetchTile
            ? Promise.resolve(fetchTile(demUrl, { tx: wrappedX, ty, zoom, signal: controller.signal })).then(async (res) => {
                if (res instanceof Uint8Array || res instanceof Uint8ClampedArray) {
                  return { tx, ty, rgba: res };
                }
                if (!res?.ok) throw new Error(`Terrarium HTTP ${res?.status}`);
                const bmp = await createImageBitmap(await res.blob(), {
                  premultiplyAlpha: 'none',
                  colorSpaceConversion: 'none',
                });
                return { tx, ty, bmp };
              })
            : fetchCachedTerrariumTileRgba(demUrl, controller.signal).then((rgba) => ({ tx, ty, rgba }))
        );
        if (wantSatellite) {
          const satUrl = `https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${zoom}/${ty}/${wrappedX}`;
          satPromises.push(
            Promise.resolve(
              fetchSatelliteTile
                ? fetchSatelliteTile(satUrl, { tx: wrappedX, ty, zoom, signal: controller.signal })
                : fetch(satUrl, { signal: controller.signal, mode: 'cors' })
            )
              .then(async (res) => {
                if (res instanceof Uint8Array || res instanceof Uint8ClampedArray) {
                  return { tx, ty, rgba: res };
                }
                if (!res?.ok) return null;
                const bmp = await createImageBitmap(await res.blob(), {
                  premultiplyAlpha: 'none',
                  colorSpaceConversion: 'none',
                });
                return { tx, ty, bmp };
              })
              .catch(() => null)
          );
        }
      }
    }

    // Single uniform tile grid across the entire territory (no inner 2x2 Z14 square composite seam)
    const nearZoom = zoom + 1;
    const regionalDemPromise =
      !isNeighborSection && !pack.regionalDem
        ? fetchRegionalCoastalDemEnvelope(region, {
            ringCount: 2,
            zoom: 10,
            fetchTile,
            timeoutMs: Math.min(timeoutMs, 9000),
          }).catch(() => null)
        : Promise.resolve(pack.regionalDem ?? null);
    const geologyPromise =
      !isNeighborSection && !fetchTile && typeof fetch === 'function'
        ? fetchPublicGeologyProfile(region.latitude, region.longitude, {
            region,
            timeoutMs: Math.min(timeoutMs, 3500),
          }).catch(() => null)
        : Promise.resolve(pack.geology ?? region.geology ?? null);

    const [loaded, satLoaded, regionalDemLoaded, initialGeology] = await Promise.all([
      Promise.all(tilePromises),
      satPromises.length ? Promise.all(satPromises) : Promise.resolve([]),
      regionalDemPromise,
      geologyPromise,
    ]);
    clearTimeout(timer);

    const pixels = rasterizeTileGrid(loaded, tx0, ty0, w, h);

    const decodeGridPx = (buf, gw, gh, px, py) => {
      const ix = Math.max(0, Math.min(gw - 1, px));
      const iy = Math.max(0, Math.min(gh - 1, py));
      const k = (iy * gw + ix) * 4;
      return buf[k] * 256 + buf[k + 1] + buf[k + 2] / 256 - 32768;
    };
    const sampleTerrariumGrid = (buf, gw, gh, gx0, gy0, gTiles, lat, lon) => {
      const fx = ((lon + 180) / 360) * gTiles - gx0;
      const r = Math.max(-85, Math.min(85, lat)) * COASTAL_DEG_TO_RAD;
      const fy = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * gTiles - gy0;
      const px = fx * 256 - 0.5;
      const py = fy * 256 - 0.5;
      const x0 = Math.floor(px), y0 = Math.floor(py);
      const ax = px - x0, ay = py - y0;
      const h00 = decodeGridPx(buf, gw, gh, x0, y0), h10 = decodeGridPx(buf, gw, gh, x0 + 1, y0);
      const h01 = decodeGridPx(buf, gw, gh, x0, y0 + 1), h11 = decodeGridPx(buf, gw, gh, x0 + 1, y0 + 1);
      return (h00 * (1 - ax) + h10 * ax) * (1 - ay) + (h01 * (1 - ax) + h11 * ax) * ay;
    };
    const sampleTerrarium = (lat, lon) => sampleTerrariumGrid(pixels, w, h, tx0, ty0, numTiles, lat, lon);

    const rawDem = new Float32Array(n * n);
    let landCount = 0;
    let maxDem = -Infinity;
    const landElevs = [];
    let sumWaterX = 0, sumWaterZ = 0, waterCount = 0;
    let sumLandX = 0, sumLandZ = 0;
    const refDem = regionalDemLoaded ? new Float32Array(n * n) : null;
    for (let j = 0; j < n; j++) {
      const lat = region.latitude - ((j / (n - 1) - 0.5) * sampleSpan) / 111195;
      for (let i = 0; i < n; i++) {
        const lon = region.longitude + ((i / (n - 1) - 0.5) * sampleSpan) / (111195 * cosLat);
        const k = j * n + i;
        rawDem[k] = sampleTerrarium(lat, lon);
        if (refDem) refDem[k] = sampleRegionalCoastalDem(regionalDemLoaded, lat, lon);
      }
    }
    despikeCoastalDem(rawDem, n, n, sampleSpan / Math.max(1, n - 1), refDem);
    // Ground that holds no sea may hold a tidal river, which the survey reads above the datum: its water is read at
    // its own level (js/river-water.js), and the ground is a river port's.
    let seaCells = 0;
    for (let k = 0; k < n * n; k++) if (rawDem[k] <= 0.25) seaCells++;
    const river = seaCells < 0.06 * n * n ? readCrossingRiver(rawDem, n, sampleSpan / (n - 1)) : null;
    if (river) for (let k = 0; k < n * n; k++) if (river.water[k]) rawDem[k] = Math.min(rawDem[k], 0);
    for (let j = 0; j < n; j++) {
      const z = region.z + (j / (n - 1) - 0.5) * span;
      for (let i = 0; i < n; i++) {
        const x = region.x + (i / (n - 1) - 0.5) * span;
        const elev = rawDem[j * n + i];
        if (elev > 0.25) {
          landCount++;
          sumLandX += x - region.x;
          sumLandZ += z - region.z;
          if ((i + j) % 2 === 0) landElevs.push(elev);
        } else {
          waterCount++;
          sumWaterX += x - region.x;
          sumWaterZ += z - region.z;
        }
        if (elev > maxDem) maxDem = elev;
      }
    }
    const landRatio = landCount / (n * n);
    // If user clicked or entered coordinates slightly inland (landRatio > 0.94) or offshore (landRatio < 0.02),
    // search the surrounding ~300km x 300km real AWS Terrarium Zoom-8 DEM to snap to the true 0m shoreline and retry once!
    // Ground that holds its river is its river port's, and stays where its city is.
    if (!isNeighborSection && !river && (landRatio < 0.02 || landRatio > 0.94) && !_snapAttempted && !fetchTile && typeof fetch === 'function') {
      for (const item of satLoaded) item?.bmp?.close?.();
      let snapped = await findNearestCoastlineInRealDEM(region.latitude, region.longitude, fetch, true);
      if (!snapped) {
        const rings = await loadCoastlineRingsForSnap(fetch);
        snapped = snapCoordinateToCoastlineRings(region.latitude, region.longitude, rings, landRatio > 0.94 ? Infinity : 3.5);
        if (snapped && landRatio > 0.94) {
          const refined = await findNearestCoastlineInRealDEM(snapped.latitude, snapped.longitude, fetch, true);
          if (refined) snapped = refined;
        }
      }
      if (snapped && (Math.abs(snapped.latitude - region.latitude) > 1e-3 || Math.abs(snapped.longitude - region.longitude) > 1e-3)) {
        pack.region = resolveGlobalCoastalRegion({
          ...region,
          latitude: snapped.latitude,
          longitude: snapped.longitude,
          hasColonialPort: undefined,
          settlementKind: undefined,
          portType: undefined,
          ...(snapped.shoreBearing !== undefined ? { shoreBearing: snapped.shoreBearing } : {}),
        });
        return upgradeProceduralPackWithRealDEM(pack, { fetchTile, fetchSatelliteTile, zoom, demSpan, timeoutMs, _snapAttempted: true, groundOnly });
      }
    }
    // Require real land and real water when snapping interactive coordinate picks; during live voyage
    // lateSpawn (snapToCoast === false), never throw away loaded real SRTM DEM for a synthetic procedural
    // island just because the coarse zoom-6 shoreline pick sat slightly offshore or inland of the 8 km core.
    const centerLacksShoreline = landRatio < 0.015 || (landRatio > 0.97 && !river) || maxDem < 0.35;
    if (!isNeighborSection && centerLacksShoreline) {
      if (snapToCoast !== false) {
        for (const item of satLoaded) item?.bmp?.close?.();
        return ensureFallback(pack);
      }
      pack.skipPortPlacement = true;
    }

    // Damp SRTM tree-canopy / bridge radar spikes on flat low-lying coastal plains (e.g. Florida barrier islands where median land < 7m)
    if (!isNeighborSection) {
      landElevs.sort((a, b) => a - b);
      const medLand = landElevs.length ? landElevs[Math.floor(landElevs.length * 0.5)] : 5;
      if (medLand < 7.0) {
        const softCap = Math.max(4.0, medLand + 3.0);
        maxDem = 0;
        for (let k = 0; k < n * n; k++) {
          if (rawDem[k] > softCap) {
            rawDem[k] = softCap + (rawDem[k] - softCap) * 0.22;
          }
          if (rawDem[k] > maxDem) maxDem = rawDem[k];
        }
      }
    }

    // Infer true shoreBearing from the real DEM water-to-land center of mass for custom coordinates
    if (
      !isNeighborSection &&
      !Object.hasOwn(SPANISH_MAIN_1550_REGIONS, region.id) &&
      !HISTORICAL_COLONIAL_PORTS.some((p) => p.id === region.id && Number.isFinite(p.shoreBearing)) &&
      waterCount > 50 &&
      landCount > 50
    ) {
      const dx = sumLandX / landCount - sumWaterX / waterCount;
      const dz = sumLandZ / landCount - sumWaterZ / waterCount;
      const demBearing = Math.round(((Math.atan2(dx, -dz) * COASTAL_RAD_TO_DEG) % 360 + 360) % 360);
      region = Object.freeze({
        ...region,
        shoreBearing: demBearing,
        peakElevationMetres: Math.max(4, Math.round(maxDem)),
        // Orientation/peak only: the geographic anchor and world frame never move here.
        latitude: region.latitude,
        longitude: region.longitude,
        x: region.x,
        z: region.z,
      });
      pack.region = region;
    }

    // Resolve real global bedrock + surficial geology (Macrostrat v2): if the coastal anchor landed on water
    // or solely thin surficial drift (e.g. Pemaquid lighthouse tip, Milford Sound fiord), probe the real DEM
    // inland land centroid so every continental & major island coast resolves its true bedrock lithology.
    let resolvedGeology = initialGeology ?? pack.geology ?? region.geology ?? null;
    if (!isNeighborSection && !fetchTile && typeof fetch === 'function' && landCount > 25) {
      const needsInlandProbe =
        !resolvedGeology ||
        resolvedGeology.source !== 'macrostrat-v2' ||
        (resolvedGeology.units?.length > 0 &&
          resolvedGeology.units.every((u) => /\b(drift|water|till|surficial)\b/i.test(String(u))));
      if (needsInlandProbe) {
        const landMeanX = sumLandX / landCount;
        const landMeanZ = sumLandZ / landCount;
        const inlandLat = region.latitude - landMeanZ / 111195;
        const inlandLon = region.longitude + landMeanX / (111195 * cosLat);
        const inlandGeo = await fetchPublicGeologyProfile(region.latitude, region.longitude, {
          region,
          inlandPoint: { lat: inlandLat, lon: inlandLon },
          timeoutMs: Math.min(timeoutMs, 2800),
        }).catch(() => null);
        if (inlandGeo) resolvedGeology = inlandGeo;
      }
    }
    if (!resolvedGeology) resolvedGeology = estimateGlobalGeologyProfile(region);
    region = Object.freeze({ ...region, geology: resolvedGeology });
    pack.region = region;
    pack.geology = resolvedGeology;

    // Co-register satellite imagery from Web Mercator tiles to the local equirectangular grid
    let satelliteData = null;
    if (satLoaded.length === loaded.length && satLoaded.every(Boolean)) {
      const satGridPixels = rasterizeTileGrid(satLoaded, tx0, ty0, w, h);
      const satSize = region.albedoSize;
      const regRgba = new Uint8ClampedArray(satSize * satSize * 4);
      for (let j = 0; j < satSize; j++) {
        const z = region.z + ((j + 0.5) / satSize - 0.5) * span;
        const lat = region.latitude - (z - region.z) / 111195;
        const rLat = Math.max(-85, Math.min(85, lat)) * COASTAL_DEG_TO_RAD;
        const fy = ((1 - Math.log(Math.tan(rLat) + 1 / Math.cos(rLat)) / Math.PI) / 2) * numTiles - ty0;
        const py = Math.max(0, Math.min(h - 1, fy * 256 - 0.5));
        const y0 = Math.floor(py), y1 = Math.min(h - 1, y0 + 1), ay = py - y0;
        for (let i = 0; i < satSize; i++) {
          const x = region.x + ((i + 0.5) / satSize - 0.5) * span;
          const lon = region.longitude + (x - region.x) / (111195 * cosLat);
          const fx = ((lon + 180) / 360) * numTiles - tx0;
          const px = Math.max(0, Math.min(w - 1, fx * 256 - 0.5));
          const x0 = Math.floor(px), x1 = Math.min(w - 1, x0 + 1), ax = px - x0;
          const k00 = (y0 * w + x0) * 4, k10 = (y0 * w + x1) * 4;
          const k01 = (y1 * w + x0) * 4, k11 = (y1 * w + x1) * 4;
          const dst = (j * satSize + i) * 4;
          for (let c = 0; c < 3; c++) {
            const v0 = satGridPixels[k00 + c] * (1 - ax) + satGridPixels[k10 + c] * ax;
            const v1 = satGridPixels[k01 + c] * (1 - ax) + satGridPixels[k11 + c] * ax;
            regRgba[dst + c] = Math.round(v0 * (1 - ay) + v1 * ay);
          }
          regRgba[dst + 3] = 255;
        }
      }
      // Compute 16x-downsampled local luminance field for Saba-style shadow de-lighting
      const lowSize = Math.max(8, satSize >> 4);
      const block = Math.max(1, Math.floor(satSize / lowSize));
      const lowLuma = new Float32Array(lowSize * lowSize);
      for (let lj = 0; lj < lowSize; lj++) {
        for (let li = 0; li < lowSize; li++) {
          let sum = 0, count = 0;
          for (let dy = 0; dy < block; dy++) {
            const sy = Math.min(satSize - 1, lj * block + dy);
            for (let dx = 0; dx < block; dx++) {
              const sx = Math.min(satSize - 1, li * block + dx);
              const k = (sy * satSize + sx) * 4;
              sum += 0.2126 * regRgba[k] + 0.7152 * regRgba[k + 1] + 0.0722 * regRgba[k + 2];
              count++;
            }
          }
          lowLuma[lj * lowSize + li] = sum / Math.max(1, count);
        }
      }
      satelliteData = { rgba: regRgba, size: satSize, lowLuma, lowSize };
    } else {
      for (const item of satLoaded) item?.bmp?.close?.();
    }

    // Remove AWS Terrarium / 3DEP coastal tidal-datum shelves (+0.3..+2.55 m flat open ocean in satellite imagery)
    // so open ocean bays (Gulf of Maine, Bay of Fundy, Scotland, Alaska) never become low land with trees standing in water.
    if (satelliteData) drownTerrariumOceanDatumOffset(rawDem, n, span, satelliteData);

    // Ringing round a steep island, where the region says its elevation data has it.
    if (!isNeighborSection && region.steepIslandDem && maxDem > 120) drownDemCoastalRinging(rawDem, n, maxDem, landCount);

    // Apply Saba's exact coastal bathymetry model (scripts/prepare-land-imagery.py:76-83):
    // Measured land elevations > 0.25m are retained. Where the region is a steep island (steepIslandDem) with relief
    // over 240 m, restore the sea-cliff scarps and radial ravines ("guts") that Z13 bilinear interpolation flattens.
    // Only there: the scarp is up to 62 m of made-up cliff within 165 m of the shore, which buries a harbour town's
    // ground, and its sharpening throws 895 m needles beside a void in the elevation data (Acapulco, Portobelo).
    const { distLand, distWater, step } = computeCoastalShoreDistances(rawDem, n, span, 0.25);
    const heights = new Float32Array(n * n);
    const sharpenSteepRelief = Boolean(region.steepIslandDem) && maxDem > 240;
    const refineRockRelief = !sharpenSteepRelief && maxDem > 28;
    const seed = (region.vegetationSeed ?? coastalHashCoords(region.latitude, region.longitude)) >>> 0;
    const canYieldDem = typeof requestAnimationFrame === 'function';
    let demSliceT0 = typeof performance !== 'undefined' ? performance.now() : 0;
    for (let j = 0; j < n; j++) {
      if (canYieldDem && j > 0 && (j & 63) === 0 && typeof performance !== 'undefined' && performance.now() - demSliceT0 >= 8) {
        await coastalYieldFrame();
        demSliceT0 = performance.now();
      }
      const z = region.z + (j / (n - 1) - 0.5) * span;
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const demH = rawDem[k];
        if (demH > 0.25) {
          let hVal = demH;
          if (sharpenSteepRelief && i > 0 && i < n - 1 && j > 0 && j < n - 1) {
            const hl = rawDem[k - 1], hr = rawDem[k + 1], hd = rawDem[k - n], hu = rawDem[k + n];
            const gx = (hr - hl) / (2 * step);
            const gz = (hu - hd) / (2 * step);
            const slope = Math.hypot(gx, gz);
            const inlandM = distWater[k];
            const maxN3 = Math.max(
              rawDem[Math.max(0, j - 3) * n + i],
              rawDem[Math.min(n - 1, j + 3) * n + i],
              rawDem[j * n + Math.max(0, i - 3)],
              rawDem[j * n + Math.min(n - 1, i + 3)]
            );
            if (slope > 0.14 || (inlandM <= 165 && maxN3 > 16.0)) {
              const x = region.x + (i / (n - 1) - 0.5) * span;
              const laplacian = demH - 0.25 * (hl + hr + hd + hu);
              const uberVal = coastalUberNoise2D(x * 0.0068, z * 0.0068, seed + 613, {
                octaves: 4,
                warp: 0.36,
                erosion: 1.5,
                sharpness: 0.55,
              });
              const gutNoise = (uberVal - 0.46) * Math.min(28, 7.5 + slope * 22);
              const steepW = coastalSmoothstep(0.14, 0.46, slope) * coastalSmoothstep(0.8, 12.0, demH);
              const coastalCliffScarp =
                inlandM <= 165 && maxN3 > 16.0
                  ? coastalSmoothstep(16.0, 44.0, maxN3) *
                    coastalSmoothstep(3.0, 42.0, inlandM) *
                    coastalSmoothstep(165.0, 62.0, inlandM) *
                    (36.0 + uberVal * 26.0)
                  : 0;
              const lapBoost = Math.max(-18, Math.min(18, laplacian * 1.95));
              hVal = Math.max(0.35, demH + (lapBoost + gutNoise) * steepW + coastalCliffScarp);
            }
          } else if (refineRockRelief && i > 0 && i < n - 1 && j > 0 && j < n - 1 && demH > 3.0) {
            // Bounded, void-safe sub-DEM rock & ridge sharpening for global real-DEM hills and coastal headlands:
            // restores geological crispness lost by SRTM Z13 bilinear interpolation while never lifting low harbors or voids.
            const hl = rawDem[k - 1], hr = rawDem[k + 1], hd = rawDem[k - n], hu = rawDem[k + n];
            const minN = Math.min(hl, hr, hd, hu);
            const maxN = Math.max(hl, hr, hd, hu);
            if (minN > 0.25 && maxN - minN < 95) {
              const gx = (hr - hl) / (2 * step);
              const gz = (hu - hd) / (2 * step);
              const slope = Math.hypot(gx, gz);
              if (slope > 0.13) {
                const x = region.x + (i / (n - 1) - 0.5) * span;
                const laplacian = demH - 0.25 * (hl + hr + hd + hu);
                const uberVal = coastalUberNoise2D(x * 0.0074, z * 0.0074, seed + 613, {
                  octaves: 3,
                  warp: 0.34,
                  erosion: 1.4,
                  sharpness: 0.52,
                });
                const microSlopeW = coastalSmoothstep(0.13, 0.42, slope) * coastalSmoothstep(3.0, 18.0, demH);
                const lapBoost = Math.max(-3.5, Math.min(3.5, laplacian * 0.45));
                const cragBoost = (uberVal - 0.5) * Math.min(6.5, 1.8 + slope * 8.5);
                hVal = Math.max(0.35, demH + (lapBoost + cragBoost) * microSlopeW);
              }
            }
          }
          heights[k] = Math.min(895, hVal);
        } else {
          const shoreDistance = Math.max(0, distLand[k] - step * 0.5);
          // Sheltered shallow lagoons (e.g. Venice's Bacino di San Marco) hold authentic 6-18 m anchorable water
          // off the quays rather than plunging into a 100 m volcanic drop-off.
          const isShallowLagoon = region.id === 'venice';
          const deepDrop = isShallowLagoon ? Math.max(0, shoreDistance - 900) * 0.025 : Math.max(0, shoreDistance - 28) * 0.14;
          const authoredDepth = isShallowLagoon
            ? Math.min(28, 3.6 + 0.024 * shoreDistance + deepDrop)
            : Math.min(120, 2 + 0.15 * shoreDistance + deepDrop);
          heights[k] = Math.max(-120, demH < -2 ? Math.min(demH, -authoredDepth) : -authoredDepth);
        }
      }
    }

    await finalizeProceduralCoastalPackAsync(
      pack,
      heights,
      `aws-terrarium-srtm-z${zoom}`,
      satelliteData,
      true,
      groundOnly
    );
    pack.satelliteData = satelliteData;
    pack.rawDem = rawDem;
    if (regionalDemLoaded) pack.regionalDem = regionalDemLoaded;
    pack.demSource = {
      provider: 'aws-terrarium-srtm-etopo1',
      zoom,
      nearshoreZoom: nearZoom,
      effectiveZoom: zoom,
      satelliteOverlay: Boolean(satelliteData),
      tiles: loaded.length,
    };
    pack.imagerySource = satelliteData
      ? {
          provider: 'esri-world-imagery',
          zoom,
          textureSize: satelliteData.size,
          tiles: satLoaded.length,
        }
      : null;
    return pack;
  } catch {
    return ensureFallback(pack);
  }
}

export function canonicalCoastalCellId(regionSpec) {
  const region = resolveGlobalCoastalRegion(regionSpec);
  const gridLat = Math.round(region.latitude / 0.04) * 0.04;
  const gridLon = Math.round(region.longitude / 0.04) * 0.04;
  const latStr = gridLat.toFixed(2);
  const lonStr = gridLon.toFixed(2);
  const cellId = `cell_${latStr}_${lonStr}`;
  const ns = region.latitude >= 0 ? 'N' : 'S';
  const ew = region.longitude >= 0 ? 'E' : 'W';
  const coordLabel = `${Math.abs(region.latitude).toFixed(3)}°${ns}, ${Math.abs(region.longitude).toFixed(3)}°${ew}`;
  return {
    cellId,
    gridLat: Number(latStr),
    gridLon: Number(lonStr),
    regionId: region.id,
    name: region.name || 'Uncharted Coast',
    coordLabel,
  };
}

function create1550TerritoryBuilder(basePack, options = {}) {
  const baseRegion = resolveGlobalCoastalRegion(basePack.region);
  const satSource = options.orthophoto1550 || basePack.satelliteData || null;
  const hasDedicated1550Ortho = Boolean(options.orthophoto1550);
  // A town is its board's (js/old-world.js): the orthophoto only colours the ground, at the region's own span.
  const region = baseRegion;
  const metersPerPixel = Number((region.span / 1024).toFixed(3));

  const n = region.size;
  const span = region.span;
  const seed = region.seed || region.vegetationSeed || coastalHashCoords(region.latitude, region.longitude);

  let heights1550 = options.precomputedHeights1550 || null;
  let cachedShoreDist1550 = null;
  let lowCoastalCells = 0;
  let reclaimedCellsCarved = 0;
  let baseHeights = null, distWater = null, step = 1, carvedDem = null;

  const initHeights = () => {
    if (heights1550) return;
    const rawBaseHeights = basePack.surveyHeights ?? basePack.heights;
    baseHeights = rawBaseHeights;
    if (rawBaseHeights && Math.abs(region.span - baseRegion.span) > 1.0) {
      baseHeights = new Float32Array(n * n);
      for (let j = 0; j < n; j++) {
        const z = region.z + (j / (n - 1) - 0.5) * span;
        for (let i = 0; i < n; i++) {
          const x = region.x + (i / (n - 1) - 0.5) * span;
          baseHeights[j * n + i] = terrainSample(rawBaseHeights, x, z, baseRegion);
        }
      }
    }
    const baseShoreDist = computeCoastalShoreDistances(baseHeights, n, span, 0.25);
    distWater = baseShoreDist.distWater;
    step = baseShoreDist.step;
    carvedDem = new Float32Array(n * n);
  };

  const runCarveRows = (jStart, jEnd) => {
    if (heights1550) return;
    for (let j = jStart; j < jEnd; j++) {
      const v = j / (n - 1);
      const z = region.z + (v - 0.5) * span;
      for (let i = 0; i < n; i++) {
        const u = i / (n - 1);
        const x = region.x + (u - 0.5) * span;
        const k = j * n + i;
        const h = baseHeights[k];
        const inlandM = distWater[k];
        const sat = sampleSatelliteEquirectangular(satSource, u, v);

        // Protect the immediate 1550 colonial bastion & careening wharf core — and any coastal indigenous
        // village terrace — so historical settlements stay grounded instead of being carved into estuaries.
        const inIndigenousVillageCore = Boolean(
          basePack.port?.hasIndigenousSettlement &&
          basePack.port?.center &&
          Math.hypot(x - basePack.port.center.x, z - basePack.port.center.z) < 130
        );
        const inBastionCore = inIndigenousVillageCore || (basePack.port
          ? !portClearanceEnvelope(basePack.port, x, z, 28)
          : (region.hasColonialPort !== false && Math.hypot(x - region.x, z - region.z) < 320));

        if (h > 0.25) {
          // High-frequency canopy & headland ridge micro-relief (Depth-Anything V2 high-pass detail proxy)
          const il = Math.max(0, i - 1), ir = Math.min(n - 1, i + 1);
          const jd = Math.max(0, j - 1), ju = Math.min(n - 1, j + 1);
          const gx = (baseHeights[j * n + ir] - baseHeights[j * n + il]) / (Math.max(1, ir - il) * step);
          const gz = (baseHeights[ju * n + i] - baseHeights[jd * n + i]) / (Math.max(1, ju - jd) * step);
          const localSlope = Math.hypot(gx, gz);
          const ridgeDetail =
            (coastalUberNoise2D(x * 0.0055, z * 0.0055, seed + 701, { octaves: 3, warp: 0.38 }) - 0.48) * 3.2 +
            (sat ? (sat.greenness - 0.22) * 2.1 : 0);

          if (h <= 6.2 && inlandM <= 340 && !inBastionCore && localSlope < 0.26) {
            lowCoastalCells++;
            // Shadow-proof 1550 water check: includes deep teal bay & tributary river channels (e.g. Havana Bay, Río Ozama)
            const is1550Water =
              hasDedicated1550Ortho &&
              sat &&
              ((sat.b - sat.r >= 6 && sat.b >= sat.g * 0.76 && sat.luma < 185 && sat.luma >= 15) ||
                (sat.b - sat.r >= 9 && sat.b >= sat.g * 0.70 && sat.g - sat.b <= 18 && sat.luma < 180 && sat.luma >= 16) ||
                (sat.g - sat.r >= 12 && sat.b - sat.r >= 5 && sat.b >= 55 && sat.b >= sat.g * 0.73 && sat.luma < 180));
            const creekNoise = coastalUberNoise2D(
              x * 0.0038 + 0.7 * coastalFbm2D(x * 0.0016, z * 0.0016, seed + 719, 2),
              z * 0.0038 + 0.7 * coastalFbm2D(z * 0.0016 + 9.4, x * 0.0016, seed + 727, 2),
              seed + 733,
              { octaves: 3, warp: 0.25 }
            );
            const isModernFillCarve =
              !hasDedicated1550Ortho &&
              region.coastalArchetype !== 'volcanic-island' &&
              ((sat && sat.isUrban && h <= 5.2 && inlandM <= 260) ||
                (h <= 2.2 && inlandM <= 36 && creekNoise < 0.28));

            if (is1550Water || isModernFillCarve) {
              reclaimedCellsCarved++;
              // Carve into 1550 winding tidal mangrove channel (-2.2m..-0.6m) with occasional mangrove islets (+0.7m)
              const channelVal = creekNoise;
              if (channelVal > 0.68 && !is1550Water) {
                carvedDem[k] = 0.65 + (channelVal - 0.68) * 3.2;
              } else {
                carvedDem[k] = -0.65 - (1 - channelVal) * 1.85;
              }
              continue;
            }
          }
          // Natural 1550 headland/inland relief: preserve authentic real-world coastal bluff profiles and tabletop
          // ridges without Laplacian unsharp-mask Gibbs overshoot (which spiked flat cliff corners +9..14 m into
          // sharp beige pyramids across Havana Bay and other harbour channels).
          const ridgeScale = localSlope > 0.45 ? 0.32 : localSlope > 0.28 ? 0.55 : 0.75;
          const reliefBoost =
            h > 7.5
              ? Math.max(-2.2, Math.min(2.2, ridgeDetail * ridgeScale))
              : Math.max(-0.25, ridgeDetail * Math.min(0.45, Math.max(0.06, (h - 1.5) * 0.07)));
          carvedDem[k] = Math.max(0.45, Math.min(895, h + reliefBoost));
        } else {
          // If 1550 orthophoto shows land/forest/settlement here, elevate above sea level
          const is1550Land =
            hasDedicated1550Ortho &&
            sat &&
            !((sat.b - sat.r >= 6 && sat.b >= sat.g * 0.76 && sat.luma < 185) ||
              (sat.b - sat.r >= 9 && sat.b >= sat.g * 0.70 && sat.g - sat.b <= 18 && sat.luma < 180) ||
              (sat.g - sat.r >= 12 && sat.b - sat.r >= 5 && sat.b >= 55 && sat.b >= sat.g * 0.73 && sat.luma < 180));
          carvedDem[k] = is1550Land ? 2.4 + sat.greenness * 1.8 : h;
        }
      }
    }
  };

  // Step 2: Recompute 1550 coastal bathymetry skirt + turquoise coral-reef shoal benches
  const runBathy = () => {
    if (heights1550) return;
    cachedShoreDist1550 = computeCoastalShoreDistances(carvedDem, n, span, 0.25);
    const shoreDist1550 = cachedShoreDist1550;
    heights1550 = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
      const v = j / (n - 1);
      const z = region.z + (v - 0.5) * span;
      for (let i = 0; i < n; i++) {
        const u = i / (n - 1);
        const x = region.x + (u - 0.5) * span;
        const k = j * n + i;
        const demH = carvedDem[k];
        if (demH > 0.25) {
          heights1550[k] = demH;
        } else {
          const sat = sampleSatelliteEquirectangular(satSource, u, v);
          // Optical reef turquoise factor slows nearshore drop-off over coral flats
          const turquoise = sat
            ? Math.max(0, Math.min(1, ((sat.g * 0.65 + sat.b * 0.35) / 255 - 0.16) / 0.38))
            : 0.3;
          const reefBench = 0.68 + 0.32 * (1 - turquoise * 0.55);
          const shoreDistance = Math.max(0, shoreDist1550.distLand[k] - step * 0.5);
          const isShallowLagoon = region.id === 'venice';
          const deepDrop = isShallowLagoon ? Math.max(0, shoreDistance - 900) * 0.025 : Math.max(0, shoreDistance - 28) * 0.14;
          const authoredDepth = isShallowLagoon
            ? Math.min(28, 3.6 + 0.024 * shoreDistance + deepDrop)
            : Math.min(120, 1.8 + 0.145 * shoreDistance * reefBench + deepDrop);
          heights1550[k] = Math.max(-120, demH < -2.5 ? Math.min(demH, -authoredDepth) : -authoredDepth);
        }
      }
    }
  };

  // Step 3: Build 100% De-Urbanized 1550 Orthophoto Imagery Seed
  let sat1550 = satSource ? { ...satSource, is1550Orthophoto: hasDedicated1550Ortho } : null;
  let satShoreDist = null, prov1550 = null, satSz = 0, rgba1550 = null;
  const initDeurban = () => {
    if (!satSource || hasDedicated1550Ortho) return 0;
    satShoreDist = cachedShoreDist1550 || computeCoastalShoreDistances(heights1550, n, span, 0.25);
    prov1550 = resolveGeographicCoastalProvince(region);
    satSz = satSource.size;
    rgba1550 = new Uint8ClampedArray(satSource.rgba.length);
    return satSz;
  };
  const runDeurbanRows = (jStart, jEnd) => {
    if (!rgba1550) return;
    const sz = satSz, shoreDist1550 = satShoreDist;
    for (let j = jStart; j < jEnd; j++) {
      const v = (j + 0.5) / sz;
      const z = region.z + (v - 0.5) * span;
      const gj = Math.min(n - 1, Math.max(0, Math.round(v * (n - 1))));
      for (let i = 0; i < sz; i++) {
        const u = (i + 0.5) / sz;
        const x = region.x + (u - 0.5) * span;
        const gi = Math.min(n - 1, Math.max(0, Math.round(u * (n - 1))));
        const kGrid = gj * n + gi;
        const h = heights1550[kGrid];
        const inlandM = shoreDist1550.distWater[kGrid];
        const idx = (j * sz + i) * 4;
        const r = satSource.rgba[idx], g = satSource.rgba[idx + 1], b = satSource.rgba[idx + 2];
        const mottle = coastalFbm2D(x * 0.009, z * 0.009, seed + 751, 3) - 0.5;
        const isSpectralSand = r >= g * 0.88 && g > b * 1.04 && r > 110 && g <= r * 1.02;
        const geoBeach1550 =
          isSpectralSand ||
          (h <= prov1550.maxBermElev &&
            inlandM <= prov1550.maxInlandM &&
            evaluateGeographicBeachFactor(region, heights1550, x, z, h, 0.06, 0, 0, inlandM, null, null) > 0.55);
        if (h <= 0.25) {
          // 1550 turquoise estuary & coral shoal water
          const shoal = Math.max(0, Math.min(1, 1 - Math.abs(h) / 14));
          rgba1550[idx] = Math.round(16 + shoal * 26);
          rgba1550[idx + 1] = Math.round(48 + shoal * 78 + mottle * 10);
          rgba1550[idx + 2] = Math.round(68 + shoal * 74 + mottle * 10);
          rgba1550[idx + 3] = 255;
        } else if (geoBeach1550 && h <= prov1550.maxBermElev && inlandM <= prov1550.maxInlandM) {
          // Warm 1550 coral/quartz beach berm driven by real satellite sand or coastal geomorphic province
          rgba1550[idx] = Math.min(255, Math.round(224 + mottle * 18));
          rgba1550[idx + 1] = Math.min(255, Math.round(198 + mottle * 16));
          rgba1550[idx + 2] = Math.min(255, Math.round(150 + mottle * 14));
          rgba1550[idx + 3] = 255;
        } else {
          // Convert modern urban/road/cleared pixels into lush 1550 primary tropical rainforest or mangrove,
          // while preserving natural satellite orthophoto colors on non-urban volcanic cliffs, talus, and forest canopy!
          const satSample = sampleSatelliteEquirectangular(satSource, u, v);
          const isMangrove = h < 3.2 && inlandM < 190;
          const baseR = isMangrove ? 36 : 42;
          const baseG = isMangrove ? 78 : 88;
          const baseB = isMangrove ? 38 : 42;
          const isNaturalCanopyOrRock = !satSample?.isUrban;
          const keepNat = isNaturalCanopyOrRock
            ? (g > r * 1.04 && g > b * 1.08 ? 0.82 : 0.88)
            : 0.0;
          rgba1550[idx] = Math.max(18, Math.min(235, Math.round(baseR * (1 - keepNat) + r * keepNat + mottle * (1 - keepNat * 0.6) * 16)));
          rgba1550[idx + 1] = Math.max(24, Math.min(235, Math.round(baseG * (1 - keepNat) + g * keepNat + mottle * (1 - keepNat * 0.6) * 22)));
          rgba1550[idx + 2] = Math.max(18, Math.min(220, Math.round(baseB * (1 - keepNat) + b * keepNat + mottle * (1 - keepNat * 0.6) * 12)));
          rgba1550[idx + 3] = 255;
        }
      }
    }
  };
  const finishDeurban = () => {
    if (rgba1550) {
      sat1550 = {
        rgba: rgba1550,
        size: satSz,
        lowLuma: satSource.lowLuma,
        lowSize: satSource.lowSize,
      };
    }
  };

  const makePack = () => ({
    ...basePack,
    region,
    satelliteData: sat1550,
    ...(options.skipMesh !== undefined ? { skipMesh: Boolean(options.skipMesh) } : {}),
    // Heights that came from the territory cache are only ever real elevation.
    coastIsReal: Boolean(options.precomputedHeights1550) || (basePack.coastIsReal ?? /terrarium|1550/.test(basePack.elevationSource ?? '')),
  });
  const attachMeta = (upgradedPack) => {
    const cellInfo = canonicalCoastalCellId(region);
    const restoredEstuaryPct =
      lowCoastalCells > 0
        ? Math.max(4.5, Math.min(48.0, Number(((reclaimedCellsCarved / lowCoastalCells) * 100).toFixed(1))))
        : 12.4;
    upgradedPack.territory1550 = {
      schemaVersion: 2,
      cellId: cellInfo.cellId,
      name: cellInfo.name,
      coordLabel: cellInfo.coordLabel,
      span: region.span,
      metersPerPixel,
      year: region.year ?? 1550,
      eraId: region.eraId ?? 'conquistador-1550',
      settlementKind: region.settlementKind,
      hasColonialPort: Boolean(region.hasColonialPort),
      colonyStage: region.colonyGrowth?.stage || (region.hasColonialPort ? 'settlement' : 'wilderness'),
      restoredEstuaryPct,
      reclaimedCellsCarved,
      palmCount: upgradedPack.vegetation?.stats?.palmCount ?? 0,
      beachCellCount: upgradedPack.beaches?.beachCellCount ?? 0,
      hasOrthophoto1550: hasDedicated1550Ortho,
      baseElevationSource: basePack.elevationSource || 'procedural-geomorphology',
      discoveredAt: options.discoveredAt || new Date().toISOString(),
    };
    return upgradedPack;
  };
  return {
    n,
    get hasPrecomputedHeights() { return Boolean(heights1550); },
    get heights1550() { return heights1550; },
    get sat1550() { return sat1550; },
    elevationSource: hasDedicated1550Ortho ? 'ai-1550-orthophoto-srtm-hybrid' : 'hybrid-1550-estuary-srtm',
    initHeights,
    runCarveRows,
    runBathy,
    initDeurban,
    runDeurbanRows,
    finishDeurban,
    makePack,
    attachMeta,
  };
}

export function build1550HistoricalTerritoryPack(basePack, options = {}) {
  const b = create1550TerritoryBuilder(basePack, options);
  if (!b.hasPrecomputedHeights) {
    b.initHeights();
    b.runCarveRows(0, b.n);
    b.runBathy();
  }
  const satSz = b.initDeurban();
  if (satSz > 0) {
    b.runDeurbanRows(0, satSz);
    b.finishDeurban();
  }
  const upgradedPack = b.makePack();
  finalizeProceduralCoastalPack(upgradedPack, b.heights1550, b.elevationSource, b.sat1550, true);
  return b.attachMeta(upgradedPack);
}

export async function build1550HistoricalTerritoryPackAsync(basePack, options = {}) {
  const b = create1550TerritoryBuilder(basePack, options);
  const canYield = typeof requestAnimationFrame === 'function';
  if (!b.hasPrecomputedHeights) {
    b.initHeights();
    if (canYield) await coastalYieldFrame();
    let t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    for (let j = 0; j < b.n; j += 32) {
      b.runCarveRows(j, Math.min(b.n, j + 32));
      if (canYield && j + 32 < b.n && typeof performance !== 'undefined' && performance.now() - t0 >= 8) {
        await coastalYieldFrame();
        t0 = performance.now();
      }
    }
    if (canYield) await coastalYieldFrame();
    b.runBathy();
    if (canYield) await coastalYieldFrame();
  }
  const satSz = b.initDeurban();
  if (satSz > 0) {
    let t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    for (let j = 0; j < satSz; j += 32) {
      b.runDeurbanRows(j, Math.min(satSz, j + 32));
      if (canYield && j + 32 < satSz && typeof performance !== 'undefined' && performance.now() - t0 >= 8) {
        await coastalYieldFrame();
        t0 = performance.now();
      }
    }
    b.finishDeurban();
    if (canYield) await coastalYieldFrame();
  }
  const upgradedPack = b.makePack();
  await finalizeProceduralCoastalPackAsync(upgradedPack, b.heights1550, b.elevationSource, b.sat1550, true);
  return b.attachMeta(upgradedPack);
}

export function encode1550TerritoryCachePayload(upgradedPack) {
  const heights = upgradedPack.heights;
  const n = upgradedPack.region.size;
  const metaJson = JSON.stringify(upgradedPack.territory1550 || {});
  const metaBytes = new TextEncoder().encode(metaJson);
  const headerBytes = 16;
  const heightsBytes = n * n * 2;
  const totalBytes = headerBytes + heightsBytes + metaBytes.byteLength;
  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);
  // Magic 'WW15' (0x57573135)
  view.setUint32(0, 0x57573135, false);
  view.setUint16(4, 1, true); // version 1
  view.setUint16(6, n, true); // grid size
  view.setUint32(8, metaBytes.byteLength, true);
  view.setUint32(12, Math.round((upgradedPack.territory1550?.restoredEstuaryPct || 0) * 10), true);
  const qHeights = new Int16Array(buf, headerBytes, n * n);
  for (let i = 0; i < n * n; i++) {
    // Encode elevation in decimetres (0.1m resolution, range -3276.8m..+3276.7m)
    qHeights[i] = Math.max(-32767, Math.min(32767, Math.round(heights[i] * 10)));
  }
  new Uint8Array(buf, headerBytes + heightsBytes).set(metaBytes);
  return new Uint8Array(buf);
}

function decode1550TerritoryCachePayload(basePack, payloadBytes) {
  const bytes = payloadBytes instanceof Uint8Array ? payloadBytes : new Uint8Array(payloadBytes);
  if (bytes.byteLength < 16) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, false) !== 0x57573135) return null;
  const n = view.getUint16(6, true);
  const metaLen = view.getUint32(8, true);
  const heightsBytes = n * n * 2;
  if (bytes.byteLength < 16 + heightsBytes + metaLen) return null;
  const qHeights = new Int16Array(bytes.buffer, bytes.byteOffset + 16, n * n);
  const decodedHeights = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) {
    decodedHeights[i] = qHeights[i] * 0.1;
  }
  let meta = {};
  try {
    meta = JSON.parse(new TextDecoder().decode(bytes.subarray(16 + heightsBytes, 16 + heightsBytes + metaLen)));
  } catch { /* ignore malformed meta */ }

  const isVerifiedCache = Boolean(
    meta.curated1550 ||
    meta.baseElevationSource?.startsWith('aws-terrarium') ||
    basePack.elevationSource === 'procedural-geomorphology' ||
    basePack.elevationSource === 'pending-dem'
  );
  if (!isVerifiedCache) return null;

  const region = resolveGlobalCoastalRegion(basePack.region);
  if (region.hasColonialPort === false && (meta.schemaVersion ?? 1) < 2 && !meta.curated1550) {
    return null;
  }
  let heights1550 = decodedHeights;
  if (n !== region.size) {
    heights1550 = new Float32Array(region.size * region.size);
    for (let j = 0; j < region.size; j++) {
      const fy = (j / (region.size - 1)) * (n - 1);
      const y0 = Math.floor(fy), y1 = Math.min(n - 1, y0 + 1), ay = fy - y0;
      for (let i = 0; i < region.size; i++) {
        const fx = (i / (region.size - 1)) * (n - 1);
        const x0 = Math.floor(fx), x1 = Math.min(n - 1, x0 + 1), ax = fx - x0;
        const v0 = decodedHeights[y0 * n + x0] * (1 - ax) + decodedHeights[y0 * n + x1] * ax;
        const v1 = decodedHeights[y1 * n + x0] * (1 - ax) + decodedHeights[y1 * n + x1] * ax;
        heights1550[j * region.size + i] = v0 * (1 - ay) + v1 * ay;
      }
    }
  }
  return { heights1550, meta };
}

function merge1550TerritoryCacheMeta(built, meta) {
  built.territory1550 = {
    ...built.territory1550,
    ...meta,
    span: built.region.span,
    metersPerPixel: built.territory1550.metersPerPixel,
    year: built.region.year ?? 1550,
    eraId: built.region.eraId ?? 'conquistador-1550',
    settlementKind: built.region.settlementKind,
    hasColonialPort: Boolean(built.region.hasColonialPort),
    colonyStage: built.region.colonyGrowth?.stage || (built.region.hasColonialPort ? 'settlement' : 'wilderness'),
  };
  return built;
}

export function apply1550TerritoryCachePayload(basePack, payloadBytes, orthophoto1550 = null) {
  const decoded = decode1550TerritoryCachePayload(basePack, payloadBytes);
  if (!decoded) return null;
  const built = build1550HistoricalTerritoryPack(basePack, {
    orthophoto1550,
    discoveredAt: decoded.meta.discoveredAt,
    precomputedHeights1550: decoded.heights1550,
  });
  return merge1550TerritoryCacheMeta(built, decoded.meta);
}

async function apply1550TerritoryCachePayloadAsync(basePack, payloadBytes, orthophoto1550 = null) {
  const decoded = decode1550TerritoryCachePayload(basePack, payloadBytes);
  if (!decoded) return null;
  const built = await build1550HistoricalTerritoryPackAsync(basePack, {
    orthophoto1550,
    discoveredAt: decoded.meta.discoveredAt,
    precomputedHeights1550: decoded.heights1550,
  });
  return merge1550TerritoryCacheMeta(built, decoded.meta);
}

const LANDFALL_DISCOVERY_UNAVAILABLE_BASES = new Set();

export async function runLandfallDiscoveryPipeline(basePack, {
  apiBase = waterworldApiBase(),
  onFirstExplorer = null,
  onProgress = null,
  onUpgradeReady = null,
  onCachedReady = null,
  fetchImpl = typeof fetch === 'function' ? fetch : null,
  forceFirstExplorer = false,
  snapToCoast = true,
} = {}) {
  const ensureBaseDem = async () => {
    if (
      (basePack.elevationSource === 'procedural-geomorphology' || basePack.elevationSource === 'pending-dem' || !basePack.heights) &&
      fetchImpl &&
      typeof createImageBitmap === 'function'
    ) {
      // Ground and port only: the 1550 territory is carved from these and dressed once, below.
      await upgradeProceduralPackWithRealDEM(basePack, { timeoutMs: 10000, snapToCoast, groundOnly: true });
    }
    if (!basePack.heights && basePack.region) {
      finalizeProceduralCoastalPack(basePack, synthesizeCoastalTerrain(basePack.region), undefined, undefined, undefined, true);
    }
  };
  const cellInfo = canonicalCoastalCellId(basePack.region);
  const regionalDemPromise =
    !basePack.regionalDem && fetchImpl && typeof createImageBitmap === 'function'
      ? fetchRegionalCoastalDemEnvelope(basePack.region, { ringCount: 2, zoom: 10, timeoutMs: 9000 }).catch(() => null)
      : Promise.resolve(basePack.regionalDem ?? null);
  const localKey = `waterworld.discovery.v2.${cellInfo.cellId}`;
  let status = 'first_explorer';
  let visits = 1;
  let discoveredAt = new Date().toISOString();
  let hasOrthophoto = false;
  let remoteAvailable = false;

  const isFileOrigin = typeof location !== 'undefined' && location.protocol === 'file:';
  const isDefaultFetch = typeof globalThis.fetch === 'function' && fetchImpl === globalThis.fetch;
  const isStaticLocalPreview = Boolean(
    isDefaultFetch &&
    typeof location !== 'undefined' &&
    (location.hostname === '127.0.0.1' || location.hostname === 'localhost' || location.hostname === '::1') &&
    !String(location.pathname || '').startsWith('/waterworld')
  );
  const apiUnavailableCached = isDefaultFetch && LANDFALL_DISCOVERY_UNAVAILABLE_BASES.has(apiBase);
  if (!forceFirstExplorer && fetchImpl && !isFileOrigin && !isStaticLocalPreview && !apiUnavailableCached) {
    try {
      const q = new URLSearchParams({
        cell: cellInfo.cellId,
        lat: String(basePack.region.latitude),
        lon: String(basePack.region.longitude),
        name: cellInfo.name,
      });
      const res = await fetchImpl(`${apiBase}/landfall-discovery?${q.toString()}`);
      if (res && res.ok) {
        const info = await res.json();
        remoteAvailable = true;
        status = info.status || 'first_explorer';
        visits = Number(info.visits) || 1;
        discoveredAt = info.discoveredAt || discoveredAt;
        hasOrthophoto = Boolean(info.hasOrthophoto);
      } else if (res && (res.status === 404 || res.status === 405 || res.status === 501) && isDefaultFetch) {
        LANDFALL_DISCOVERY_UNAVAILABLE_BASES.add(apiBase);
      }
    } catch { /* fallback to localStorage when offline */ }
  }

  if (!remoteAvailable && !forceFirstExplorer && typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(localKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        status = 'cached';
        visits = (Number(parsed.visits) || 1) + 1;
        discoveredAt = parsed.discoveredAt || discoveredAt;
        localStorage.setItem(localKey, JSON.stringify({ ...parsed, visits }));
      }
    } catch { /* ignore storage errors */ }
  }

  // Helper to optionally load a 1550 AI orthophoto if available on the Worker
  const loadOrthophoto1550 = async () => {
    if (!hasOrthophoto || !fetchImpl || typeof createImageBitmap !== 'function') return null;
    try {
      const res = await fetchImpl(`${apiBase}/landfall-orthophoto?cell=${encodeURIComponent(cellInfo.cellId)}`);
      if (!res.ok) return null;
      const bmp = await createImageBitmap(await res.blob());
      const sz = basePack.region.albedoSize;
      const canvas = typeof OffscreenCanvas === 'function'
        ? new OffscreenCanvas(sz, sz)
        : Object.assign(document.createElement('canvas'), { width: sz, height: sz });
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0, sz, sz);
      bmp.close?.();
      const rgba = ctx.getImageData(0, 0, sz, sz).data;
      const lowSize = Math.max(8, sz >> 4);
      const block = Math.max(1, Math.floor(sz / lowSize));
      const lowLuma = new Float32Array(lowSize * lowSize);
      for (let lj = 0; lj < lowSize; lj++) {
        for (let li = 0; li < lowSize; li++) {
          let sum = 0, count = 0;
          for (let dy = 0; dy < block; dy++) {
            const sy = Math.min(sz - 1, lj * block + dy);
            for (let dx = 0; dx < block; dx++) {
              const sx = Math.min(sz - 1, li * block + dx);
              const k = (sy * sz + sx) * 4;
              sum += 0.2126 * rgba[k] + 0.7152 * rgba[k + 1] + 0.0722 * rgba[k + 2];
              count++;
            }
          }
          lowLuma[lj * lowSize + li] = sum / Math.max(1, count);
        }
      }
      return { rgba, size: sz, lowLuma, lowSize, is1550Orthophoto: true };
    } catch {
      return null;
    }
  };

  if (status === 'cached' && !forceFirstExplorer) {
    let upgradedPack = null;
    const [orthophoto1550, packBuf] = await Promise.all([
      loadOrthophoto1550(),
      remoteAvailable && fetchImpl
        ? fetchImpl(`${apiBase}/landfall-pack?cell=${encodeURIComponent(cellInfo.cellId)}&v=5`)
            .then((res) => (res && res.ok ? res.arrayBuffer() : null))
            .then((ab) => (ab ? new Uint8Array(ab) : null))
            .catch(() => null)
        : Promise.resolve(null),
    ]);
    if (packBuf) {
      try {
        upgradedPack = await apply1550TerritoryCachePayloadAsync(basePack, packBuf, orthophoto1550);
      } catch { /* fallback to local rebuild */ }
    }
    if (!upgradedPack) {
      await ensureBaseDem();
      upgradedPack = await build1550HistoricalTerritoryPackAsync(basePack, { orthophoto1550, discoveredAt });
    }
    const cachedRegionalDem = basePack.regionalDem || (await regionalDemPromise);
    if (cachedRegionalDem) {
      basePack.regionalDem = cachedRegionalDem;
      upgradedPack.regionalDem = cachedRegionalDem;
    }
    upgradedPack.territory1550.visits = visits;
    upgradedPack.territory1550.isFirstExplorer = false;
    onCachedReady?.({
      cellId: cellInfo.cellId,
      name: cellInfo.name,
      coordLabel: cellInfo.coordLabel,
      visits,
      discoveredAt,
      upgradedPack,
      stats: upgradedPack.territory1550,
    });
    return { status: 'cached', isFirstExplorer: false, visits, upgradedPack };
  }

  await ensureBaseDem();
  // First Explorer path! Notify the player immediately that they are the first mariner here
  onFirstExplorer?.({
    cellId: cellInfo.cellId,
    name: cellInfo.name,
    coordLabel: cellInfo.coordLabel,
    discoveredAt,
  });

  // Yield a frame so the First Explorer banner renders smoothly while the ship sails at 60 FPS
  await new Promise((resolve) => setTimeout(resolve, 16));
  const estuaryKind =
    basePack.region?.climate === 'temperate' || basePack.region?.climate === 'subpolar'
      ? '1550 tidal estuaries & salt marshes'
      : '1550 mangrove channels';
  onProgress?.({
    stage: 'orthophoto',
    message: `Analyzing satellite coast & ${estuaryKind} for ${cellInfo.name}…`,
  });

  const orthophoto1550 = await loadOrthophoto1550();
  await new Promise((resolve) => setTimeout(resolve, 16));
  onProgress?.({
    stage: 'carving',
    message: 'Removing modern coastal fill & reconstructing 1550 relief, beaches and primary canopy…',
  });

  await new Promise((resolve) => setTimeout(resolve, 16));
  const upgradedPack = await build1550HistoricalTerritoryPackAsync(basePack, { orthophoto1550, discoveredAt });
  const liveRegionalDem = basePack.regionalDem || (await regionalDemPromise);
  if (liveRegionalDem) {
    basePack.regionalDem = liveRegionalDem;
    upgradedPack.regionalDem = liveRegionalDem;
  }
  upgradedPack.territory1550.visits = 1;
  upgradedPack.territory1550.isFirstExplorer = true;

  // Cache the newly built 1550 territory in Cloudflare R2 (ONLY if built from real SRTM DEM, never synthetic fallback!)
  const payload = encode1550TerritoryCachePayload(upgradedPack);
  const isRealDemBacked = basePack.elevationSource !== 'procedural-geomorphology' || Boolean(orthophoto1550);
  if (remoteAvailable && fetchImpl && isRealDemBacked) {
    try {
      await fetchImpl(
        `${apiBase}/landfall-pack?cell=${encodeURIComponent(cellInfo.cellId)}&lat=${encodeURIComponent(basePack.region.latitude)}&lon=${encodeURIComponent(basePack.region.longitude)}&name=${encodeURIComponent(cellInfo.name)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: payload,
        }
      );
    } catch { /* non-fatal if offline */ }
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(
        localKey,
        JSON.stringify({
          cellId: cellInfo.cellId,
          name: cellInfo.name,
          lat: basePack.region.latitude,
          lon: basePack.region.longitude,
          visits: 1,
          discoveredAt,
          restoredEstuaryPct: upgradedPack.territory1550.restoredEstuaryPct,
        })
      );
    } catch { /* ignore quota errors */ }
  }

  onUpgradeReady?.({
    cellId: cellInfo.cellId,
    name: cellInfo.name,
    coordLabel: cellInfo.coordLabel,
    visits: 1,
    discoveredAt,
    upgradedPack,
    stats: upgradedPack.territory1550,
    isFirstExplorer: true,
  });

  return { status: 'first_explorer', isFirstExplorer: true, visits: 1, upgradedPack };
}

// Inspect a section's border elevations to determine which neighboring sections (secX + dx, secZ + dz)
// continue the coastline or landmass across the section boundary (including diagonal corners and 2nd-ring coastal horizon).
export function detectCoastalContinuationDirs(heights, n, shoreBearing = 112, options = null) {
  if (!heights || heights.length < n * n) return [];
  const inset1 = Math.min(4, Math.max(1, Math.floor(n * 0.03)));
  const inset2 = Math.min(12, Math.max(2, Math.floor(n * 0.075)));
  const inset3 = Math.min(36, Math.max(4, Math.floor(n * 0.105)));
  const inset4 = Math.min(72, Math.max(6, Math.floor(n * 0.135)));
  let westLand = 0, eastLand = 0, northLand = 0, southLand = 0;
  let nearPerimeterLand = 0;
  for (let t = 0; t < n; t++) {
    const hwNear = Math.max(heights[t * n], heights[t * n + inset1], heights[t * n + inset2]);
    const heNear = Math.max(heights[t * n + (n - 1)], heights[t * n + (n - 1 - inset1)], heights[t * n + (n - 1 - inset2)]);
    const hnNear = Math.max(heights[t], heights[inset1 * n + t], heights[inset2 * n + t]);
    const hsNear = Math.max(heights[(n - 1) * n + t], heights[(n - 1 - inset1) * n + t], heights[(n - 1 - inset2) * n + t]);
    if (hwNear > 0.25 || heNear > 0.25 || hnNear > 0.25 || hsNear > 0.25) nearPerimeterLand++;
    const hw = Math.max(hwNear, heights[t * n + inset3], heights[t * n + inset4]);
    const he = Math.max(heNear, heights[t * n + (n - 1 - inset3)], heights[t * n + (n - 1 - inset4)]);
    const hn = Math.max(hnNear, heights[inset3 * n + t], heights[inset4 * n + t]);
    const hs = Math.max(hsNear, heights[(n - 1 - inset3) * n + t], heights[(n - 1 - inset4) * n + t]);
    if (hw > 0.25) westLand++;
    if (he > 0.25) eastLand++;
    if (hn > 0.25) northLand++;
    if (hs > 0.25) southLand++;
  }
  // If the entire outer 7.5% perimeter belt around all 4 edges is 100% open ocean (e.g. a self-contained island like Saba),
  // do not lift borders or stream artificial neighbor landmasses.
  if (nearPerimeterLand === 0) return [];
  const rad = (shoreBearing ?? 112) * COASTAL_DEG_TO_RAD;
  const shoreDirX = Math.sin(rad);
  const shoreDirZ = -Math.cos(rad);
  const tangX = -shoreDirZ;
  const tangZ = shoreDirX;

  const minLandCells = Math.max(2, Math.floor(n * 0.025));
  const candidates = [
    { dx: -1, dz: 0, edge: 'west', land: westLand },
    { dx: 1, dz: 0, edge: 'east', land: eastLand },
    { dx: 0, dz: -1, edge: 'north', land: northLand },
    { dx: 0, dz: 1, edge: 'south', land: southLand },
  ];
  const active = candidates.filter((c) => c.land >= minLandCells);
  // Include inner estuary / bay seams (such as Lisbon's East Mar da Palha seam) when a pure-water border
  // faces strongly into the inland / up-estuary hemisphere opposite seawardBearing.
  if (active.length >= 2 && Number.isFinite(options?.seawardBearing)) {
    const seaRad = options.seawardBearing * COASTAL_DEG_TO_RAD;
    const inlandX = -Math.sin(seaRad);
    const inlandZ = Math.cos(seaRad);
    for (const c of candidates) {
      if (c.land < minLandCells && c.dx * inlandX + c.dz * inlandZ > 0.45) {
        active.push({ ...c, isEstuaryBasin: true });
      }
    }
  }
  active.sort((a, b) => {
    const aCoastMix = a.land > 0 && a.land < n * 0.92 ? 1000 : 0;
    const bCoastMix = b.land > 0 && b.land < n * 0.92 ? 1000 : 0;
    const aTang = Math.abs(a.dx * tangX + a.dz * tangZ) * 200;
    const bTang = Math.abs(b.dx * tangX + b.dz * tangZ) * 200;
    return (bCoastMix + bTang + b.land) - (aCoastMix + aTang + a.land);
  });

  const out = active.map(({ dx, dz, edge, land }) => ({ dx, dz, edge, landCells: land }));
  const hasEdge = new Set(out.map((d) => `${d.dx},${d.dz}`));

  // Automatically include diagonal inland/coastal corner sections whenever both adjacent cardinal edges have land
  const diagCandidates = [
    { dx: -1, dz: -1, edge: 'northwest', c1: '-1,0', c2: '0,-1', land: Math.min(westLand, northLand) },
    { dx: 1, dz: -1, edge: 'northeast', c1: '1,0', c2: '0,-1', land: Math.min(eastLand, northLand) },
    { dx: -1, dz: 1, edge: 'southwest', c1: '-1,0', c2: '0,1', land: Math.min(westLand, southLand) },
    { dx: 1, dz: 1, edge: 'southeast', c1: '1,0', c2: '0,1', land: Math.min(eastLand, southLand) },
  ];
  for (const d of diagCandidates) {
    if (hasEdge.has(d.c1) && hasEdge.has(d.c2)) {
      out.push({ dx: d.dx, dz: d.dz, edge: d.edge, landCells: d.land });
      hasEdge.add(`${d.dx},${d.dz}`);
    }
  }

  const pushUnique = (dx, dz, edge, landCells) => {
    const key = `${dx},${dz}`;
    if (!hasEdge.has(key)) {
      hasEdge.add(key);
      out.push({ dx, dz, edge, landCells });
    }
  };
  // Include coastal bay/island flanking corners along active longitudinal borders (e.g. Southwest (-1, 1) for Isla de Tierra Bomba)
  if (hasEdge.has('0,1')) {
    pushUnique(-1, 1, 'southwest', southLand);
    pushUnique(1, 1, 'southeast', Math.max(eastLand, southLand));
  }
  if (hasEdge.has('0,-1') && hasEdge.has('1,0')) {
    pushUnique(1, -1, 'northeast', Math.min(eastLand, northLand));
  }
  // Extend a 2nd coastal ring along active lateral and longitudinal shorelines so distant coastlines remain visible from the boat viewpoint
  if (hasEdge.has('-1,0')) {
    pushUnique(-2, 0, 'west-2', westLand);
    if (hasEdge.has('-1,-1')) pushUnique(-2, -1, 'northwest-2', Math.min(westLand, northLand));
    if (hasEdge.has('-1,1')) pushUnique(-2, 1, 'southwest-2', Math.min(westLand, southLand));
  }
  if (hasEdge.has('1,0')) {
    pushUnique(2, 0, 'east-2', eastLand);
    if (hasEdge.has('1,-1')) pushUnique(2, -1, 'northeast-2', Math.min(eastLand, northLand));
    if (hasEdge.has('1,1')) pushUnique(2, 1, 'southeast-2', Math.min(eastLand, southLand));
  }
  if (hasEdge.has('0,-1')) {
    pushUnique(0, -2, 'north-2', northLand);
    if (hasEdge.has('-1,-1')) pushUnique(-1, -2, 'north-northwest-2', Math.min(westLand, northLand));
    if (hasEdge.has('1,-1')) pushUnique(1, -2, 'north-northeast-2', Math.min(eastLand, northLand));
  }
  if (hasEdge.has('0,1')) {
    pushUnique(0, 2, 'south-2', southLand);
    if (hasEdge.has('-1,1')) pushUnique(-1, 2, 'south-southwest-2', southLand);
    if (hasEdge.has('1,1')) pushUnique(1, 2, 'south-southeast-2', Math.max(eastLand, southLand));
  }
  return out;
}

// Lift any 1..6-cell border dip on connected edges of a section so adjacent sections meet at full inland elevation
export function prepareSectionConnectedBorders(heights, regionOrSize, connectedEdges = null) {
  const n = typeof regionOrSize === 'number' ? regionOrSize : regionOrSize?.size;
  if (!heights || !n || !connectedEdges) return false;
  const countEdgeLand = (edge, d) => {
    let c = 0;
    for (let t = 0; t < n; t++) {
      const h =
        edge === 'west'
          ? heights[t * n + d]
          : edge === 'east'
            ? heights[t * n + (n - 1 - d)]
            : edge === 'north'
              ? heights[d * n + t]
              : heights[(n - 1 - d) * n + t];
      if (h > 0.45) c++;
    }
    return c;
  };
  const edgeMaxInset = (edge) => {
    const c2 = countEdgeLand(edge, 2);
    const c20 = countEdgeLand(edge, Math.min(n - 1, 20));
    // If the edge already has untapered land right up to d=2, only sync the outermost 3 cells
    if (c2 >= 8 && c2 >= c20 * 0.7) return 3;
    return Math.min(20, Math.max(5, Math.floor(n * 0.038)));
  };
  let modified = false;
  if (connectedEdges.west) {
    const maxInset = edgeMaxInset('west');
    for (let j = 0; j < n; j++) {
      let bestIn = heights[j * n + maxInset];
      let bestIdx = maxInset;
      for (let k = 2; k <= maxInset; k++) {
        if (heights[j * n + k] > bestIn) {
          bestIn = heights[j * n + k];
          bestIdx = k;
        }
      }
      if (bestIn > 0.45) {
        for (let i = 0; i < bestIdx; i++) {
          const target = bestIn * (0.94 + 0.06 * (i / bestIdx));
          if (heights[j * n + i] < target) {
            heights[j * n + i] = target;
            modified = true;
          }
        }
      }
    }
  }
  if (connectedEdges.east) {
    const maxInset = edgeMaxInset('east');
    for (let j = 0; j < n; j++) {
      let bestIn = heights[j * n + (n - 1 - maxInset)];
      let bestD = maxInset;
      for (let d = 2; d <= maxInset; d++) {
        if (heights[j * n + (n - 1 - d)] > bestIn) {
          bestIn = heights[j * n + (n - 1 - d)];
          bestD = d;
        }
      }
      if (bestIn > 0.45) {
        for (let d = 0; d < bestD; d++) {
          const i = n - 1 - d;
          const target = bestIn * (0.94 + 0.06 * (d / bestD));
          if (heights[j * n + i] < target) {
            heights[j * n + i] = target;
            modified = true;
          }
        }
      }
    }
  }
  if (connectedEdges.north) {
    const maxInset = edgeMaxInset('north');
    for (let i = 0; i < n; i++) {
      let bestIn = heights[maxInset * n + i];
      let bestJ = maxInset;
      for (let j = 2; j <= maxInset; j++) {
        if (heights[j * n + i] > bestIn) {
          bestIn = heights[j * n + i];
          bestJ = j;
        }
      }
      if (bestIn > 0.45) {
        for (let j = 0; j < bestJ; j++) {
          const target = bestIn * (0.94 + 0.06 * (j / bestJ));
          if (heights[j * n + i] < target) {
            heights[j * n + i] = target;
            modified = true;
          }
        }
      }
    }
  }
  if (connectedEdges.south) {
    const maxInset = edgeMaxInset('south');
    for (let i = 0; i < n; i++) {
      let bestIn = heights[(n - 1 - maxInset) * n + i];
      let bestD = maxInset;
      for (let d = 2; d <= maxInset; d++) {
        if (heights[(n - 1 - d) * n + i] > bestIn) {
          bestIn = heights[(n - 1 - d) * n + i];
          bestD = d;
        }
      }
      if (bestIn > 0.45) {
        for (let d = 0; d < bestD; d++) {
          const j = n - 1 - d;
          const target = bestIn * (0.94 + 0.06 * (d / bestD));
          if (heights[j * n + i] < target) {
            heights[j * n + i] = target;
            modified = true;
          }
        }
      }
    }
  }
  return modified;
}

// Stitch a coastal section's heightfield C0/C1-continuously to all authoritative neighboring sections
// along shared world borders, and organically round any unconnected outer world boundary into a natural cape.
export function stitchCoastalSectionBorders(
  heights,
  region,
  secX,
  secZ,
  getNeighborSection,
  { taperUnconnectedOuter = true, isRealDemSection = false, isMock = undefined } = {}
) {
  const n = region.size;
  const span = region.span;
  const selfIsMock = isMock !== undefined ? Boolean(isMock) : !isRealDemSection;
  const selfAuth = secX === 0 && secZ === 0 ? 3 : selfIsMock ? 1 : 2;

  const querySec = (nx, nz, includePlanned = false) =>
    typeof getNeighborSection === 'function' ? getNeighborSection(nx, nz, includePlanned) : null;
  const hasSec = (nx, nz) => Boolean(querySec(nx, nz, false) || querySec(nx, nz, true));

  const westRaw = querySec(secX - 1, secZ, false);
  const eastRaw = querySec(secX + 1, secZ, false);
  const northRaw = querySec(secX, secZ - 1, false);
  const southRaw = querySec(secX, secZ + 1, false);

  const neighborAuth = (nb, nx, nz) => {
    if (!nb?.heights) return 0;
    if (nx === 0 && nz === 0) return 3;
    return nb.isMock ? 1 : 2;
  };
  const authW = neighborAuth(westRaw, secX - 1, secZ);
  const authE = neighborAuth(eastRaw, secX + 1, secZ);
  const authN = neighborAuth(northRaw, secX, secZ - 1);
  const authS = neighborAuth(southRaw, secX, secZ + 1);

  // Strict authority priority: (0,0) center [3] > grown/real DEM (!isMock) [2] > mock (isMock) [1].
  // A grown/real DEM section NEVER bends its border to match a mock neighbor; when the mock restitches, it bends to match the DEM.
  const westSec = authW >= selfAuth ? westRaw : null;
  const eastSec = authE >= selfAuth ? eastRaw : null;
  const northSec = authN >= selfAuth ? northRaw : null;
  const southSec = authS >= selfAuth ? southRaw : null;

  // Check if neighbor exists OR is queued/planned in the contiguous coastal block
  const hasWest = hasSec(secX - 1, secZ);
  const hasEast = hasSec(secX + 1, secZ);
  const hasNorth = hasSec(secX, secZ - 1);
  const hasSouth = hasSec(secX, secZ + 1);

  // Sample authoritative rendered neighbor.heights directly on exact clamped [0, 1] grid coordinates (zero 1e-3 inward shift).
  const sampleNeighborEdge = (neighbor, wx, wz) => {
    const srcHeights = neighbor.heights || neighbor.rawHeights;
    const nr = neighbor.region;
    const ns = nr.size;
    const u = Math.max(0, Math.min(1, (wx - nr.x) / nr.span + 0.5)) * (ns - 1);
    const v = Math.max(0, Math.min(1, (wz - nr.z) / nr.span + 0.5)) * (ns - 1);
    const i0 = Math.min(ns - 1, Math.floor(u));
    const j0 = Math.min(ns - 1, Math.floor(v));
    const i1 = Math.min(ns - 1, i0 + 1);
    const j1 = Math.min(ns - 1, j0 + 1);
    const fu = u - i0, fv = v - j0;
    return (
      (srcHeights[j0 * ns + i0] * (1 - fu) + srcHeights[j0 * ns + i1] * fu) * (1 - fv) +
      (srcHeights[j1 * ns + i0] * (1 - fu) + srcHeights[j1 * ns + i1] * fu) * fv
    );
  };

  // 1. Run outer world-boundary tapering FIRST in continuous world coordinates (wx, wz) with a shared world seed
  //    before authoritative shared-edge locking, so perpendicular outer seams taper smoothly together with zero
  //    -26 m interior canals and zero 150 m 1-cell razor walls, while preserving continental highlands (> 25 m).
  if (taperUnconnectedOuter) {
    const centerSec = querySec(0, 0, true) || querySec(0, 0, false);
    const seed =
      centerSec?.region?.seed ||
      centerSec?.region?.vegetationSeed ||
      region.seed ||
      region.vegetationSeed ||
      coastalHashCoords(region.latitude, region.longitude);
    const connW = hasWest;
    const connE = hasEast;
    const connN = hasNorth;
    const connS = hasSouth;
    // Only damp an outer border taper near a perpendicular seam if that adjacent neighbor actually has the outer neighbor
    // (an L-concavity); when both tiles share the same outer world boundary, taper continuously right across their shared seam!
    const northHasW = connN && hasSec(secX - 1, secZ - 1);
    const southHasW = connS && hasSec(secX - 1, secZ + 1);
    const northHasE = connN && hasSec(secX + 1, secZ - 1);
    const southHasE = connS && hasSec(secX + 1, secZ + 1);
    const westHasN = connW && hasSec(secX - 1, secZ - 1);
    const eastHasN = connE && hasSec(secX + 1, secZ - 1);
    const westHasS = connW && hasSec(secX - 1, secZ + 1);
    const eastHasS = connE && hasSec(secX + 1, secZ + 1);

    const preserveContinentalRim = Boolean(
      isRealDemSection || isMock || Math.abs(secX) >= 2 || Math.abs(secZ) >= 2
    );
    const maxOuterEdge = isRealDemSection ? 0.11 : 0.39;
    for (let j = 0; j < n; j++) {
      const v = j / (n - 1);
      const z = region.z + (v - 0.5) * span;
      for (let i = 0; i < n; i++) {
        const u = i / (n - 1);
        const x = region.x + (u - 0.5) * span;
        const dW = !connW ? u : 1.0;
        const dE = !connE ? 1 - u : 1.0;
        const dN = !connN ? v : 1.0;
        const dS = !connS ? 1 - v : 1.0;
        const dX = Math.min(dW, dE);
        const dZ = Math.min(dN, dS);
        const dEdge = Math.min(dX, dZ);
        if (dEdge >= maxOuterEdge) continue;
        const k = j * n + i;
        const hOrig = heights[k];
        if (hOrig <= -16) continue;
        // Never carve -16..-26 m ocean trenches into positive continental land on mosaic rims or SRTM sections!
        if (preserveContinentalRim && hOrig > 0.5) continue;
        const capeMajor = coastalFbm2D(x * 0.00048, z * 0.00048, seed + 947, 3);
        const capeMinor = coastalFbm2D(x * 0.0016, z * 0.0016, seed + 1319, 2);
        const baseMargin = isRealDemSection
          ? Math.max(0.035, Math.min(0.10, 0.035 + 0.045 * capeMajor + 0.02 * capeMinor))
          : Math.max(0.055, Math.min(0.38, 0.06 + 0.24 * capeMajor + 0.08 * capeMinor));
        const margin = baseMargin;
        let oX = 0;
        if (!connW && dW < margin) {
          let lockX = 1.0;
          if (northHasW && v < 0.16) lockX = Math.min(lockX, coastalSmoothstep(0.0, 0.16, v));
          if (southHasW && 1 - v < 0.16) lockX = Math.min(lockX, coastalSmoothstep(0.0, 0.16, 1 - v));
          oX = Math.max(oX, (margin - dW) * lockX);
        }
        if (!connE && dE < margin) {
          let lockX = 1.0;
          if (northHasE && v < 0.16) lockX = Math.min(lockX, coastalSmoothstep(0.0, 0.16, v));
          if (southHasE && 1 - v < 0.16) lockX = Math.min(lockX, coastalSmoothstep(0.0, 0.16, 1 - v));
          oX = Math.max(oX, (margin - dE) * lockX);
        }
        let oZ = 0;
        if (!connN && dN < margin) {
          let lockZ = 1.0;
          if (westHasN && u < 0.16) lockZ = Math.min(lockZ, coastalSmoothstep(0.0, 0.16, u));
          if (eastHasN && 1 - u < 0.16) lockZ = Math.min(lockZ, coastalSmoothstep(0.0, 0.16, 1 - u));
          oZ = Math.max(oZ, (margin - dN) * lockZ);
        }
        if (!connS && dS < margin) {
          let lockZ = 1.0;
          if (westHasS && u < 0.16) lockZ = Math.min(lockZ, coastalSmoothstep(0.0, 0.16, u));
          if (eastHasS && 1 - u < 0.16) lockZ = Math.min(lockZ, coastalSmoothstep(0.0, 0.16, 1 - u));
          oZ = Math.max(oZ, (margin - dS) * lockZ);
        }
        const pen = Math.hypot(oX, oZ);
        if (pen <= 0) continue;
        const t = 1 - coastalSmoothstep(0.0, Math.max(1e-4, margin), Math.min(margin, pen));
        const oceanShelf = -16 - (1 - t) * 10;
        heights[k] = oceanShelf * (1 - t) + hOrig * t;
      }
    }
  }

  const blendBand = isRealDemSection ? 0.14 : 0.24;
  const xWest = region.x - span * 0.5;
  const xEast = region.x + span * 0.5;
  const zNorth = region.z - span * 0.5;
  const zSouth = region.z + span * 0.5;

  // 2. Smooth interior transition band + exact boundary lock on West and East borders (authoritative neighbors only)
  if (westSec?.heights) {
    for (let j = 0; j < n; j++) {
      if ((j === 0 && northSec && authN > authW) || (j === n - 1 && southSec && authS > authW)) continue;
      const z = region.z + (j / (n - 1) - 0.5) * span;
      const hEdge = sampleNeighborEdge(westSec, xWest, z);
      const delta = hEdge - heights[j * n];
      heights[j * n] = hEdge;
      for (let i = 1; i < n; i++) {
        const u = i / (n - 1);
        if (u >= blendBand) break;
        const w = (1 - coastalSmoothstep(0, blendBand, u)) * (eastSec?.heights ? 1 - u : 1);
        heights[j * n + i] += delta * w;
      }
    }
  }
  if (eastSec?.heights) {
    for (let j = 0; j < n; j++) {
      if ((j === 0 && northSec && authN > authE) || (j === n - 1 && southSec && authS > authE)) continue;
      const z = region.z + (j / (n - 1) - 0.5) * span;
      const hEdge = sampleNeighborEdge(eastSec, xEast, z);
      const delta = hEdge - heights[j * n + (n - 1)];
      heights[j * n + (n - 1)] = hEdge;
      for (let i = n - 2; i >= 0; i--) {
        const u = (n - 1 - i) / (n - 1);
        if (u >= blendBand) break;
        const w = (1 - coastalSmoothstep(0, blendBand, u)) * (westSec?.heights ? 1 - u : 1);
        heights[j * n + i] += delta * w;
      }
    }
  }

  // 3. Smooth interior transition band + exact boundary lock on North and South borders (preserving higher-authority corners)
  if (northSec?.heights) {
    for (let i = 0; i < n; i++) {
      const skipCorner = (i === 0 && westSec && authW > authN) || (i === n - 1 && eastSec && authE > authN);
      const x = region.x + (i / (n - 1) - 0.5) * span;
      const hEdge = sampleNeighborEdge(northSec, x, zNorth);
      const delta = skipCorner ? 0 : hEdge - heights[i];
      if (!skipCorner) heights[i] = hEdge;
      for (let j = 1; j < n; j++) {
        const v = j / (n - 1);
        if (v >= blendBand) break;
        const w = (1 - coastalSmoothstep(0, blendBand, v)) * (southSec?.heights ? 1 - v : 1);
        const ewWeight =
          westSec?.heights && i === 0
            ? 0
            : eastSec?.heights && i === n - 1
              ? 0
              : westSec?.heights && i / (n - 1) < blendBand
                ? coastalSmoothstep(0, blendBand, i / (n - 1))
                : eastSec?.heights && (n - 1 - i) / (n - 1) < blendBand
                  ? coastalSmoothstep(0, blendBand, (n - 1 - i) / (n - 1))
                  : 1;
        heights[j * n + i] += delta * w * ewWeight;
      }
    }
  }
  if (southSec?.heights) {
    for (let i = 0; i < n; i++) {
      const skipCorner = (i === 0 && westSec && authW > authS) || (i === n - 1 && eastSec && authE > authS);
      const x = region.x + (i / (n - 1) - 0.5) * span;
      const hEdge = sampleNeighborEdge(southSec, x, zSouth);
      const delta = skipCorner ? 0 : hEdge - heights[(n - 1) * n + i];
      if (!skipCorner) heights[(n - 1) * n + i] = hEdge;
      for (let j = n - 2; j >= 0; j--) {
        const v = (n - 1 - j) / (n - 1);
        if (v >= blendBand) break;
        const w = (1 - coastalSmoothstep(0, blendBand, v)) * (northSec?.heights ? 1 - v : 1);
        const ewWeight =
          westSec?.heights && i === 0
            ? 0
            : eastSec?.heights && i === n - 1
              ? 0
              : westSec?.heights && i / (n - 1) < blendBand
                ? coastalSmoothstep(0, blendBand, i / (n - 1))
                : eastSec?.heights && (n - 1 - i) / (n - 1) < blendBand
                  ? coastalSmoothstep(0, blendBand, (n - 1 - i) / (n - 1))
                  : 1;
        heights[j * n + i] += delta * w * ewWeight;
      }
    }
  }

  // Re-assert exact (0, 0) center authority on West/East edges if North/South overwrote an equal-or-lower corner
  if (westSec?.heights && authW === 3) {
    for (let j = 0; j < n; j++) {
      heights[j * n] = sampleNeighborEdge(westSec, xWest, region.z + (j / (n - 1) - 0.5) * span);
    }
  }
  if (eastSec?.heights && authE === 3) {
    for (let j = 0; j < n; j++) {
      heights[j * n + (n - 1)] = sampleNeighborEdge(eastSec, xEast, region.z + (j / (n - 1) - 0.5) * span);
    }
  }
  return heights;
}

// Generate a continuous neighboring coastal section at section coordinates (secX, secZ) relative to basePack.
// Propagates connected neighbor boundary elevation profiles C0/C1-continuously with matching coastal orientation,
// 1550 rainforest biome/albedo, and real SRTM DEM surrounding geography (islands, bays, lagoons, and hills).
function createNeighborSectionFrame(basePack, secX, secZ, getNeighborSection, { size, biomeSize, albedoSize, vegetationCandidates }) {
  const baseRegion = basePack.region;
  const span = baseRegion.span;
  const geoSpan = baseRegion.demGeoSpan || (span < 4000 ? 6800 : span);
  const cosLat = Math.max(0.1, Math.cos(baseRegion.latitude * COASTAL_DEG_TO_RAD));
  const secLat = Number((baseRegion.latitude - (secZ * geoSpan) / 111195).toFixed(6));
  const secLon = Number((baseRegion.longitude + (secX * geoSpan) / (111195 * cosLat)).toFixed(6));
  const secWorldX = baseRegion.x + secX * span;
  const secWorldZ = baseRegion.z + secZ * span;
  const secId = `${baseRegion.id}_sec_${secX}_${secZ}`;

  const sectionRegion = resolveGlobalCoastalRegion({
    id: secId,
    name: `${baseRegion.name} (${secX >= 0 ? '+' : ''}${secX}, ${secZ >= 0 ? '+' : ''}${secZ})`,
    latitude: secLat,
    longitude: secLon,
    shoreBearing: baseRegion.shoreBearing,
    seawardBearing: baseRegion.seawardBearing,
    coastalArchetype: baseRegion.coastalArchetype,
    harborShelter: baseRegion.harborShelter,
    peakElevationMetres: baseRegion.peakElevationMetres,
    climate: baseRegion.climate,
    x: secWorldX,
    z: secWorldZ,
    span,
    size,
    biomeSize,
    albedoSize,
    vegetationCandidates,
  });

  const lookupNeighbor = (nx, nz, includePlanned = false) => {
    if (typeof getNeighborSection === 'function') {
      const found = getNeighborSection(nx, nz, includePlanned);
      if (found) return found;
    } else if (getNeighborSection && typeof getNeighborSection.get === 'function') {
      const found = getNeighborSection.get(`${nx},${nz}`);
      if (found) return found;
    }
    if (nx === 0 && nz === 0) return basePack;
    return null;
  };

  return { baseRegion, span, geoSpan, secWorldX, secWorldZ, sectionRegion, lookupNeighbor };
}

function synthContinuousCoastalHeights({ baseRegion, secX, secZ, secWorldX, secWorldZ, span, size, lookupNeighbor, isMock = true }) {
  const heights = new Float32Array(size * size);
  const seed = baseRegion.seed || coastalHashCoords(baseRegion.latitude, baseRegion.longitude);
  const peak = Math.min(280, Math.max(48, baseRegion.peakElevationMetres ?? 140));

  const filterAuth = (nb, nx, nz) => {
    if (!nb?.heights) return null;
    if (!isMock && nb.isMock && !(nx === 0 && nz === 0)) return null;
    return nb;
  };
  const westSec = filterAuth(lookupNeighbor(secX - 1, secZ, false), secX - 1, secZ);
  const eastSec = filterAuth(lookupNeighbor(secX + 1, secZ, false), secX + 1, secZ);
  const northSec = filterAuth(lookupNeighbor(secX, secZ - 1, false), secX, secZ - 1);
  const southSec = filterAuth(lookupNeighbor(secX, secZ + 1, false), secX, secZ + 1);

  const sampleCleanEdge = (neighbor, wx, wz) => {
    const src = neighbor.heights || neighbor.rawHeights;
    const nr = neighbor.region;
    const ns = nr.size;
    const u = Math.max(0, Math.min(1, (wx - nr.x) / nr.span + 0.5)) * (ns - 1);
    const v = Math.max(0, Math.min(1, (wz - nr.z) / nr.span + 0.5)) * (ns - 1);
    const i0 = Math.min(ns - 1, Math.floor(u));
    const j0 = Math.min(ns - 1, Math.floor(v));
    const i1 = Math.min(ns - 1, i0 + 1);
    const j1 = Math.min(ns - 1, j0 + 1);
    const fu = u - i0, fv = v - j0;
    return (
      (src[j0 * ns + i0] * (1 - fu) + src[j0 * ns + i1] * fu) * (1 - fv) +
      (src[j1 * ns + i0] * (1 - fu) + src[j1 * ns + i1] * fu) * fv
    );
  };

  const xWest = secWorldX - span * 0.5;
  const xEast = secWorldX + span * 0.5;
  const zNorth = secWorldZ - span * 0.5;
  const zSouth = secWorldZ + span * 0.5;

  const westProfile = westSec?.heights ? new Float32Array(size) : null;
  const eastProfile = eastSec?.heights ? new Float32Array(size) : null;
  const northProfile = northSec?.heights ? new Float32Array(size) : null;
  const southProfile = southSec?.heights ? new Float32Array(size) : null;

  if (westProfile) {
    for (let j = 0; j < size; j++) {
      const z = secWorldZ + (j / (size - 1) - 0.5) * span;
      westProfile[j] = sampleCleanEdge(westSec, xWest, z);
    }
  }
  if (eastProfile) {
    for (let j = 0; j < size; j++) {
      const z = secWorldZ + (j / (size - 1) - 0.5) * span;
      eastProfile[j] = sampleCleanEdge(eastSec, xEast, z);
    }
  }
  if (northProfile) {
    for (let i = 0; i < size; i++) {
      const x = secWorldX + (i / (size - 1) - 0.5) * span;
      northProfile[i] = sampleCleanEdge(northSec, x, zNorth);
    }
  }
  if (southProfile) {
    for (let i = 0; i < size; i++) {
      const x = secWorldX + (i / (size - 1) - 0.5) * span;
      southProfile[i] = sampleCleanEdge(southSec, x, zSouth);
    }
  }

  const seaBearing = Number.isFinite(baseRegion.seawardBearing)
    ? baseRegion.seawardBearing
    : (((baseRegion.shoreBearing ?? 112) + 180) % 360);
  const seaRad = seaBearing * COASTAL_DEG_TO_RAD;
  const seaDirX = Math.sin(seaRad);
  const seaDirZ = -Math.cos(seaRad);
  const inlandDirX = -seaDirX;
  const inlandDirZ = -seaDirZ;
  const estLatX = -inlandDirZ;
  const estLatZ = inlandDirX;

  const calcLandFrac = (prof) => {
    if (!prof) return 0;
    let c = 0;
    for (let i = 0; i < size; i++) {
      if (prof[i] > 0.25) c++;
    }
    return c / size;
  };
  const buildEnclosedWaterMask = (prof, edgeSeawardDot = 0) => {
    if (!prof) return null;
    // Any edge propagating toward the seaward hemisphere opens to the ocean/estuary mouth — never dam it!
    if (edgeSeawardDot > 0.05) return new Float32Array(size);
    const mask = new Float32Array(size);
    const maxLeft = new Float32Array(size);
    const maxRight = new Float32Array(size);
    let ml = -999;
    for (let i = 0; i < size; i++) {
      if (prof[i] > ml) ml = prof[i];
      maxLeft[i] = ml;
    }
    let mr = -999;
    for (let i = size - 1; i >= 0; i--) {
      if (prof[i] > mr) mr = prof[i];
      maxRight[i] = mr;
    }
    // Measure each contiguous water channel in metres: any strait / estuary mouth / navigable river (>420 m or deep <= -5.2 m) stays open.
    let idx = 0;
    while (idx < size) {
      if (prof[idx] > 0.25) {
        idx++;
        continue;
      }
      let end = idx;
      let minGapH = prof[idx];
      while (end + 1 < size && prof[end + 1] <= 0.25) {
        end++;
        if (prof[end] < minGapH) minGapH = prof[end];
      }
      const gapCells = end - idx + 1;
      const gapWidthM = (gapCells / Math.max(1, size - 1)) * span;
      const flankedByLand = maxLeft[idx] > 0.65 && maxRight[end] > 0.65;
      const isDeepRiverOrStrait = gapWidthM > 420 || (gapWidthM > 280 && minGapH <= -5.2);
      const enclosedVal = flankedByLand && !isDeepRiverOrStrait ? 1.0 : 0.0;
      for (let k = idx; k <= end; k++) mask[k] = enclosedVal;
      idx = end + 1;
    }
    const smoothed = new Float32Array(size);
    for (let i = 0; i < size; i++) {
      let s = 0, cnt = 0;
      for (let d = -5; d <= 5; d++) {
        s += mask[Math.max(0, Math.min(size - 1, i + d))];
        cnt++;
      }
      smoothed[i] = s / cnt;
    }
    return smoothed;
  };
  const westLandFrac = calcLandFrac(westProfile);
  const eastLandFrac = calcLandFrac(eastProfile);
  const northLandFrac = calcLandFrac(northProfile);
  const southLandFrac = calcLandFrac(southProfile);
  // Propagation direction from westProfile is +X (1,0); from eastProfile is -X (-1,0); northProfile is +Z (0,1); southProfile is -Z (0,-1).
  const westSeaDot = 1 * seaDirX;
  const eastSeaDot = -1 * seaDirX;
  const northSeaDot = 1 * seaDirZ;
  const southSeaDot = -1 * seaDirZ;
  const westEnclosed = buildEnclosedWaterMask(westProfile, westSeaDot);
  const eastEnclosed = buildEnclosedWaterMask(eastProfile, eastSeaDot);
  const northEnclosed = buildEnclosedWaterMask(northProfile, northSeaDot);
  const southEnclosed = buildEnclosedWaterMask(southProfile, southSeaDot);

  const sample1D = (prof, t) => {
    const clamped = Math.max(0, Math.min(1, t));
    const f = clamped * (size - 1);
    const i0 = Math.floor(f);
    const i1 = Math.min(size - 1, i0 + 1);
    const a = f - i0;
    return prof[i0] * (1 - a) + prof[i1] * a;
  };

  const evalInlandEstuaryBasin = (hBase, dRamp, x, z) => {
    const relX = x - baseRegion.x;
    const relZ = z - baseRegion.z;
    const inlandDistM = relX * inlandDirX + relZ * inlandDirZ;
    const latDistM = relX * estLatX + relZ * estLatZ;
    const bayNoise = coastalFbm2D(x * 0.00028, z * 0.00028, seed + 521, 3);
    const bayCurveM = Math.min(2800, (latDistM * latDistM) / Math.max(2400, span * 2.2));
    const shoreStartM = span * (0.94 + 0.28 * bayNoise) - bayCurveM;
    const shoalT = coastalSmoothstep(shoreStartM - 3200, shoreStartM, inlandDistM);
    const plainT = coastalSmoothstep(shoreStartM, shoreStartM + 5200, inlandDistM);
    const plainNoise = coastalUberNoise2D(x * 0.00055, z * 0.00055, seed + 557, { octaves: 3, warp: 0.36 });
    const plainElev = 6.2 + 31.5 * plainT * (0.28 + 0.72 * plainNoise);
    const basinBed = Math.max(-18, hBase * (1 - shoalT * 0.85) + (-1.2) * (shoalT * 0.85));
    const landBlend = coastalSmoothstep(shoreStartM - 420, shoreStartM + 520, inlandDistM);
    let h = basinBed * (1 - landBlend) + plainElev * landBlend;

    // Navigable 450..900 m wide inflowing upper estuary / river channel cutting through the eastern alluvial plain
    const riverMeander = 820 * (coastalFbm2D(inlandDistM * 0.00021, 3.7, seed + 617, 3) - 0.5);
    const riverCenterLat = span * 0.12 + 0.28 * Math.max(0, inlandDistM - span * 0.5) + riverMeander;
    const riverHalfWidthM = 300 + 150 * coastalFbm2D(inlandDistM * 0.00031, 9.1, seed + 641, 2);
    const dRiver = Math.abs(latDistM - riverCenterLat);
    if (dRiver < riverHalfWidthM + 220) {
      const riverMask = 1 - coastalSmoothstep(riverHalfWidthM * 0.65, riverHalfWidthM + 220, dRiver);
      const riverBed = -7.6 + 1.2 * (coastalFbm2D(x * 0.0009, z * 0.0009, seed + 673, 2) - 0.5);
      h = h * (1 - riverMask) + Math.min(h, riverBed) * riverMask;
    }
    return hBase * (1 - dRamp) + h * dRamp;
  };

  const evalEdgePropagation = (
    prof,
    enclosedMask,
    profLandFrac,
    edgeSeawardDot,
    tCoord,
    dNorm,
    x,
    z,
    dirSeed,
    lockLowT,
    lockHighT
  ) => {
    const dRamp = coastalSmoothstep(0.0, 0.26, dNorm);
    const lowDamp = lockLowT ? coastalSmoothstep(0.0, 0.2, tCoord) : 1.0;
    const highDamp = lockHighT ? coastalSmoothstep(0.0, 0.2, 1.0 - tCoord) : 1.0;
    const fbmLarge = coastalFbm2D(x * 0.00038, z * 0.00038, seed + dirSeed, 3) - 0.5;
    const fbmMeso = coastalFbm2D(x * 0.0011, z * 0.0011, seed + dirSeed + 71, 3) - 0.5;
    let cornerDrift = 0;
    if (prof[0] <= 0.25 && prof[size - 1] > 0.25 && profLandFrac < 0.22 && !lockHighT) {
      cornerDrift = -0.82 * dNorm;
    } else if (prof[0] > 0.25 && prof[size - 1] <= 0.25 && profLandFrac < 0.22 && !lockLowT) {
      cornerDrift = 0.82 * dNorm;
    } else if (prof[0] <= 0.25 && prof[size - 1] > 0.25 && profLandFrac > 0.88 && !lockLowT) {
      cornerDrift = 0.82 * dNorm;
    } else if (prof[0] > 0.25 && prof[size - 1] <= 0.25 && profLandFrac > 0.88 && !lockHighT) {
      cornerDrift = -0.82 * dNorm;
    }
    const meander = cornerDrift + (fbmLarge * 0.42 + fbmMeso * 0.22) * dRamp * lowDamp * highDamp;
    const hBase = sample1D(prof, tCoord + meander);
    const enclosed = enclosedMask ? sample1D(enclosedMask, tCoord + meander) : 0;
    const ridge = coastalUberNoise2D(x * 0.00065, z * 0.00065, seed + 43, { octaves: 4, warp: 0.42 });
    const micro = (coastalFbm2D(x * 0.0024, z * 0.0024, seed + 109, 3) - 0.48) * 5.2;

    // Inland-hemisphere water border (e.g. Lisbon's East Mar da Palha inner estuary): shoal into alluvial bay shore + river!
    const edgeInlandDot = -edgeSeawardDot;
    const secInlandDot =
      ((secWorldX - baseRegion.x) * inlandDirX + (secWorldZ - baseRegion.z) * inlandDirZ) /
      Math.max(1, Math.hypot(secWorldX - baseRegion.x, secWorldZ - baseRegion.z));
    if (hBase <= 0.25 && profLandFrac < 0.35 && (edgeInlandDot > 0.25 || secInlandDot > 0.35)) {
      return evalInlandEstuaryBasin(hBase, dRamp, x, z);
    }

    if (enclosed > 0.05 && hBase <= 0.25) {
      const bayReach = 0.26 + 0.34 * coastalFbm2D(x * 0.00042, z * 0.00042, seed + dirSeed + 313, 3);
      const inlandClose = coastalSmoothstep(bayReach * 0.42, bayReach, dNorm) * enclosed;
      const valleyFloor = 4.2 + 14.0 * ridge + Math.max(0, micro);
      const closedH = hBase * (1 - inlandClose) + valleyFloor * inlandClose;
      if (closedH > 0.25) {
        const hillGain = dRamp * Math.min(peak * 0.42, (6.0 + closedH * 0.5) * (0.35 + 0.65 * ridge));
        return Math.max(2.4, Math.min(895, closedH + hillGain));
      }
      return closedH;
    }

    if (hBase > 0.25) {
      // On seaward-propagating edges (e.g. West of Belém toward Cascais/Caparica & open Atlantic), taper coastal capes into open sea
      if (edgeSeawardDot > 0.45) {
        const seaDistM = (x - baseRegion.x) * seaDirX + (z - baseRegion.z) * seaDirZ;
        const capeNoise = coastalFbm2D(x * 0.00034, z * 0.00034, seed + 787, 3);
        const capeEndM = span * (1.06 + 0.24 * capeNoise);
        const seaDrop = coastalSmoothstep(capeEndM - 2200, capeEndM + 1600, seaDistM);
        const capeH = hBase * (1 - 0.35 * dRamp) + micro * 0.45;
        const openAtlantic = -18 - 36 * coastalSmoothstep(capeEndM, capeEndM + span * 0.85, seaDistM);
        return capeH * (1 - seaDrop) + openAtlantic * seaDrop;
      }
      const inlandRise = profLandFrac >= 0.35 ? coastalSmoothstep(0.06, 0.22, dNorm) * 3.8 : 0;
      const hillGain =
        inlandRise + dRamp * Math.min(peak * 0.52, (7.5 + hBase * 0.58) * (0.34 + 0.66 * ridge) + micro);
      return Math.max(0.55, Math.min(895, hBase + hillGain));
    }
    if (edgeInlandDot > 0.25) {
      return Math.max(-11.5, hBase - dRamp * 2.4);
    }
    return Math.max(-120, hBase - dRamp * (5.0 + 18.0 * dNorm));
  };

  const hasAnyProfile = Boolean(westProfile || eastProfile || northProfile || southProfile);
  if (baseRegion.coastalArchetype === 'river-corridor') {
    for (let j = 0; j < size; j++) {
      const z = secWorldZ + (j / (size - 1) - 0.5) * span;
      for (let i = 0; i < size; i++) {
        const x = secWorldX + (i / (size - 1) - 0.5) * span;
        heights[j * size + i] = evaluateRiverCorridorHeight(baseRegion, x, z);
      }
    }
    return heights;
  }
  const rad = (baseRegion.shoreBearing ?? 112) * COASTAL_DEG_TO_RAD;
  const shoreDirX = Math.sin(rad);
  const shoreDirZ = -Math.cos(rad);
  const tangX = -shoreDirZ;
  const tangZ = shoreDirX;

  for (let j = 0; j < size; j++) {
    const v = j / (size - 1);
    const z = secWorldZ + (v - 0.5) * span;
    for (let i = 0; i < size; i++) {
      const u = i / (size - 1);
      const x = secWorldX + (u - 0.5) * span;

      if (hasAnyProfile) {
        let wSum = 0;
        let hSum = 0;
        if (westProfile) {
          const w = 1 / Math.pow(Math.max(1e-4, u), 2.35);
          wSum += w;
          hSum += w * evalEdgePropagation(westProfile, westEnclosed, westLandFrac, westSeaDot, v, u, x, z, 31, Boolean(northProfile), Boolean(southProfile));
        }
        if (eastProfile) {
          const w = 1 / Math.pow(Math.max(1e-4, 1 - u), 2.35);
          wSum += w;
          hSum += w * evalEdgePropagation(eastProfile, eastEnclosed, eastLandFrac, eastSeaDot, v, 1 - u, x, z, 47, Boolean(northProfile), Boolean(southProfile));
        }
        if (northProfile) {
          const w = 1 / Math.pow(Math.max(1e-4, v), 2.35);
          wSum += w;
          hSum += w * evalEdgePropagation(northProfile, northEnclosed, northLandFrac, northSeaDot, u, v, x, z, 61, Boolean(westProfile), Boolean(eastProfile));
        }
        if (southProfile) {
          const w = 1 / Math.pow(Math.max(1e-4, 1 - v), 2.35);
          wSum += w;
          hSum += w * evalEdgePropagation(southProfile, southEnclosed, southLandFrac, southSeaDot, u, 1 - v, x, z, 79, Boolean(westProfile), Boolean(eastProfile));
        }
        heights[j * size + i] = hSum / wSum;
        continue;
      }

      const dx = (x - baseRegion.x) / span;
      const dz = (z - baseRegion.z) / span;
      const across = dx * shoreDirX + dz * shoreDirZ;
      const along = dx * tangX + dz * tangZ;
      const coastWobble =
        0.18 * (coastalFbm2D(x * 0.00045, z * 0.00045, seed + 19, 3) - 0.5) +
        0.08 * Math.sin(along * 2.1 + 0.7);
      const signedShore = across + coastWobble;
      if (signedShore > 0) {
        const ridge = coastalUberNoise2D(x * 0.00065, z * 0.00065, seed + 43, { octaves: 4, warp: 0.42 });
        const ramp = coastalSmoothstep(0, 0.55, signedShore);
        heights[j * size + i] = Math.min(895, 0.35 + signedShore * 22 + ramp * peak * (0.28 + 0.72 * ridge));
      } else {
        const seaDistM = Math.abs(signedShore) * span;
        heights[j * size + i] = -Math.min(120, 0.5 + 0.12 * seaDistM);
      }
    }
  }
  return heights;
}

function sampleRegionalDemForSection(regionalDem, basePack, baseRegion, sectionRegion, geoSpan, span, size) {
  if (!regionalDem?.heights?.length) return null;
  const cosLat = Math.max(0.1, Math.cos(sectionRegion.latitude * COASTAL_DEG_TO_RAD));
  const elevScale = span < geoSpan ? Math.max(0.45, Math.sqrt(span / geoSpan)) : 1.0;
  const baseSrc = basePack.heights || basePack.rawHeights;
  const half0 = span * 0.5;
  const blendDist = span * 0.22;
  const blendedDem = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    const vNorm = j / (size - 1) - 0.5;
    const z = sectionRegion.z + vNorm * span;
    const lat = sectionRegion.latitude - (vNorm * geoSpan) / 111195;
    for (let i = 0; i < size; i++) {
      const uNorm = i / (size - 1) - 0.5;
      const x = sectionRegion.x + uNorm * span;
      const lon = sectionRegion.longitude + (uNorm * geoSpan) / (111195 * cosLat);
      const rawH = sampleRegionalCoastalDem(regionalDem, lat, lon);
      if (!Number.isFinite(rawH)) return null;
      let h = rawH > 0.25 ? Math.min(895, 0.25 + (rawH - 0.25) * elevScale) : Math.min(-4.5, Math.max(-120, rawH));
      if (baseSrc) {
        const cx = Math.max(baseRegion.x - half0, Math.min(baseRegion.x + half0, x));
        const cz = Math.max(baseRegion.z - half0, Math.min(baseRegion.z + half0, z));
        const d0 = Math.hypot(x - cx, z - cz);
        if (d0 < blendDist) {
          const w0 = 1 - coastalSmoothstep(0, blendDist, d0);
          const hBaseEdge = coastalSampleClamped(baseSrc, cx, cz, baseRegion);
          h = hBaseEdge * w0 + h * (1 - w0);
        }
      }
      blendedDem[j * size + i] = h;
    }
  }
  const { distLand, step } = computeCoastalShoreDistances(blendedDem, size, span, 0.25);
  const out = new Float32Array(size * size);
  for (let k = 0; k < size * size; k++) {
    const bh = blendedDem[k];
    if (bh >= 0.0) {
      out[k] = bh;
    } else {
      const shoreDistance = Math.max(0, distLand[k] - step * 0.5);
      const deepDrop = Math.max(0, shoreDistance - 2200) * 0.022;
      const authoredDepth = Math.min(120, 2.2 + 0.014 * shoreDistance + deepDrop);
      const sub = coastalSmoothstep(0.0, -2.0, bh);
      const targetSub = bh < -2 ? Math.min(bh, -authoredDepth) : -authoredDepth;
      out[k] = Math.max(-120, bh * (1 - sub) + targetSub * sub);
    }
  }
  return out;
}

export function buildMockCoastalSection(
  basePack,
  secX,
  secZ,
  getNeighborSection = null,
  { size = undefined, biomeSize = 64, albedoSize = 64, vegetationCandidates = 320, taperUnconnectedOuter = true, skipStaticPalms = true, skipMesh = false } = {}
) {
  const hasRegionalDem = Boolean(basePack?.regionalDem?.heights?.length);
  const effSize = size ?? (hasRegionalDem ? 49 : 33);
  const effAlbedoSize = hasRegionalDem ? Math.max(128, albedoSize) : albedoSize;
  const { baseRegion, span, geoSpan, secWorldX, secWorldZ, sectionRegion, lookupNeighbor } = createNeighborSectionFrame(
    basePack,
    secX,
    secZ,
    getNeighborSection,
    { size: effSize, biomeSize, albedoSize: effAlbedoSize, vegetationCandidates }
  );
  const sampledRegional = hasRegionalDem
    ? sampleRegionalDemForSection(basePack.regionalDem, basePack, baseRegion, sectionRegion, geoSpan, span, effSize)
    : null;
  const isRealDemSection = Boolean(sampledRegional);
  const rawHeights =
    sampledRegional ||
    synthContinuousCoastalHeights({
      baseRegion,
      secX,
      secZ,
      secWorldX,
      secWorldZ,
      span,
      size: effSize,
      lookupNeighbor,
      isMock: true,
    });
  const connectedEdges = {
    west: Boolean(lookupNeighbor(secX - 1, secZ, true)),
    east: Boolean(lookupNeighbor(secX + 1, secZ, true)),
    north: Boolean(lookupNeighbor(secX, secZ - 1, true)),
    south: Boolean(lookupNeighbor(secX, secZ + 1, true)),
  };
  const stitched = new Float32Array(rawHeights);
  if (isRealDemSection) {
    smoothCoastlineAndForeshoreBeaches(stitched, sectionRegion, {
      connectedEdges,
      taperOuterBorders: false,
    });
  }
  stitchCoastalSectionBorders(stitched, sectionRegion, secX, secZ, lookupNeighbor, {
    taperUnconnectedOuter: baseRegion.coastalArchetype === 'river-corridor' ? false : taperUnconnectedOuter,
    isRealDemSection,
    isMock: true,
  });
  const port = {
    regionId: sectionRegion.id,
    name: sectionRegion.name,
    era: 1550,
    center: { x: sectionRegion.x, z: sectionRegion.z, elevation: 2.5, shoreAlong: 0 },
    berth: { x: sectionRegion.x, z: sectionRegion.z, depth: 8, heading: sectionRegion.shoreBearing ?? 112 },
    clearRadius: 0,
    instances: [],
  };
  const shoreDist = computeCoastalShoreDistances(stitched, effSize, span, 0.25);
  const beaches = synthesizeCoastalBeaches(sectionRegion, stitched, null, shoreDist);
  const mesh = skipMesh ? null : buildCoastalMesh(sectionRegion, stitched, beaches, shoreDist, null, rawHeights, {
    lookupNeighbor,
    secX,
    secZ,
    isMock: true,
  });
  const landKind = skipMesh ? computeCoastalLandKind(sectionRegion, stitched, beaches, shoreDist, null, rawHeights) : null;
  const biome = synthesizeCoastalBiome(sectionRegion, stitched, beaches, port, null);
  const albedo = synthesizeCoastalAlbedo(sectionRegion, stitched, beaches, port, biome, null, shoreDist);
  const vegetation = skipStaticPalms
    ? seedCoastalVegetation(sectionRegion, stitched, biome, beaches, port, 5, shoreDist, { maxPalms: 0 })
    : seedCoastalVegetation(sectionRegion, stitched, biome, beaches, port, 5, shoreDist);
  return {
    region: sectionRegion,
    secX,
    secZ,
    skipPortPlacement: true,
    isMock: true,
    isRealDemSection,
    state: 'mocked',
    generationCount: 0,
    elevationSource: isRealDemSection ? 'regional-dem-mock' : 'procedural-mock',
    connectedEdges,
    rawHeights,
    heights: stitched,
    port,
    beaches,
    mesh,
    landKind,
    biome,
    albedo,
    vegetation,
  };
}

export async function generateCoastalNeighborSection(
  basePack,
  secX,
  secZ,
  getNeighborSection = null,
  {
    size = 129,
    biomeSize = 128,
    albedoSize = 256,
    vegetationCandidates = 4500,
    useRealDEM = true,
    use1550 = true,
    fetchTile = null,
    fetchSatelliteTile = null,
    taperUnconnectedOuter = true,
    skipStaticPalms = false,
    skipMesh = false,
  } = {}
) {
  const { baseRegion, span, geoSpan, secWorldX, secWorldZ, sectionRegion, lookupNeighbor } = createNeighborSectionFrame(
    basePack,
    secX,
    secZ,
    getNeighborSection,
    { size, biomeSize, albedoSize, vegetationCandidates }
  );

  const sectionPack = {
    region: sectionRegion,
    secX,
    secZ,
    skipPortPlacement: true,
    isMock: false,
    state: 'grown',
    generationCount: 1,
    elevationSource: 'procedural-continuation',
  };

  let contHeights = null;
  let isRealDemSection = false;

  // Use real AWS Terrarium SRTM DEM geography (bays, islands, lagoons, and hills) when available,
  // smoothly stitched around the (0, 0) center quad via a globally continuous 2D border transition field.
  if (useRealDEM && (fetchTile || (typeof fetch === 'function' && typeof createImageBitmap === 'function'))) {
    try {
      const demProbe = { region: sectionRegion, skipPortPlacement: true };
      await upgradeProceduralPackWithRealDEM(demProbe, {
        fetchTile,
        fetchSatelliteTile: null,
        zoom: geoSpan >= 5000 ? 12 : 13,
        demSpan: geoSpan,
        timeoutMs: 8000,
        isNeighborSection: true,
        _snapAttempted: true,
      });
      if (demProbe.rawDem && demProbe.rawDem.length === size * size) {
        contHeights = new Float32Array(size * size);
        const elevScale = span < geoSpan ? Math.max(0.45, Math.sqrt(span / geoSpan)) : 1.0;
        const baseSrc = basePack.heights || basePack.rawHeights;
        const half0 = span * 0.5;
        const blendDist = span * 0.25;
        const blendedDem = new Float32Array(size * size);
        for (let j = 0; j < size; j++) {
          const v = j / (size - 1);
          const z = secWorldZ + (v - 0.5) * span;
          for (let i = 0; i < size; i++) {
            const u = i / (size - 1);
            const x = secWorldX + (u - 0.5) * span;
            const k = j * size + i;
            const rawH = demProbe.rawDem[k];
            let h = rawH > 0.25 ? Math.min(895, 0.25 + (rawH - 0.25) * elevScale) : Math.min(-6.0, Math.max(-120, rawH));
            if (baseSrc) {
              const cx = Math.max(baseRegion.x - half0, Math.min(baseRegion.x + half0, x));
              const cz = Math.max(baseRegion.z - half0, Math.min(baseRegion.z + half0, z));
              const d0 = Math.hypot(x - cx, z - cz);
              if (d0 < blendDist) {
                const w0 = 1 - coastalSmoothstep(0, blendDist, d0);
                const hBaseEdge = coastalSampleClamped(baseSrc, cx, cz, baseRegion);
                const effBase = hBaseEdge;
                h = effBase * w0 + h * (1 - w0);
              }
            }
            blendedDem[k] = h;
          }
        }
        const { distLand, step } = computeCoastalShoreDistances(blendedDem, size, span, 0.25);
        for (let k = 0; k < size * size; k++) {
          const bh = blendedDem[k];
          if (bh >= 0.0) {
            contHeights[k] = bh;
          } else {
            const shoreDistance = Math.max(0, distLand[k] - step * 0.5);
            const authoredDepth = Math.min(120, 2 + 0.15 * shoreDistance);
            const sub = coastalSmoothstep(0.0, -2.0, bh);
            const targetSub = bh < -2 ? Math.min(bh, -authoredDepth) : -authoredDepth;
            contHeights[k] = Math.max(-120, bh * (1 - sub) + targetSub * sub);
          }
        }
        isRealDemSection = true;
        sectionPack.elevationSource = demProbe.elevationSource || `aws-terrarium-srtm-z${geoSpan >= 5000 ? 12 : 13}`;
      }
    } catch { /* fallback to boundary-propagated continuous coast */ }
  }

  if (!contHeights && useRealDEM && basePack?.regionalDem?.heights?.length) {
    contHeights = sampleRegionalDemForSection(
      basePack.regionalDem,
      basePack,
      baseRegion,
      sectionRegion,
      geoSpan,
      span,
      size
    );
    if (contHeights) {
      isRealDemSection = true;
      sectionPack.elevationSource = 'regional-dem-envelope';
    }
  }

  if (!contHeights) {
    contHeights = synthContinuousCoastalHeights({ baseRegion, secX, secZ, secWorldX, secWorldZ, span, size, lookupNeighbor, isMock: false });
  }

  const connectedEdges = {
    west: Boolean(lookupNeighbor(secX - 1, secZ, true)),
    east: Boolean(lookupNeighbor(secX + 1, secZ, true)),
    north: Boolean(lookupNeighbor(secX, secZ - 1, true)),
    south: Boolean(lookupNeighbor(secX, secZ + 1, true)),
  };

  // Keep pristine un-tapered heights for future outer neighbors / restitches
  const rawHeights = new Float32Array(contHeights);
  sectionPack.rawHeights = rawHeights;

  // Smooth coastline & foreshore beaches while protecting connected borders, then apply single authoritative outer taper + seam lock
  const stitched = new Float32Array(rawHeights);
  smoothCoastlineAndForeshoreBeaches(stitched, sectionRegion, {
    connectedEdges,
    taperOuterBorders: false,
  });
  stitchCoastalSectionBorders(stitched, sectionRegion, secX, secZ, lookupNeighbor, {
    taperUnconnectedOuter: baseRegion.coastalArchetype === 'river-corridor' ? false : taperUnconnectedOuter,
    isRealDemSection,
    isMock: false,
  });

  const port = {
    regionId: sectionRegion.id,
    name: sectionRegion.name,
    era: 1550,
    center: { x: sectionRegion.x, z: sectionRegion.z, elevation: 2.5, shoreAlong: 0 },
    berth: { x: sectionRegion.x, z: sectionRegion.z, depth: 8, heading: sectionRegion.shoreBearing ?? 112 },
    clearRadius: 0,
    instances: [],
  };
  sectionPack.port = port;
  sectionPack.isRealDemSection = isRealDemSection;

  await coastalYieldFrame();
  const shoreDist = computeCoastalShoreDistances(stitched, size, span, 0.25);
  const beaches = synthesizeCoastalBeaches(sectionRegion, stitched, null, shoreDist);
  const mesh = skipMesh ? null : buildCoastalMesh(sectionRegion, stitched, beaches, shoreDist, null, rawHeights, {
    lookupNeighbor,
    secX,
    secZ,
    isMock: false,
  });
  const landKind = skipMesh ? computeCoastalLandKind(sectionRegion, stitched, beaches, shoreDist, null, rawHeights) : null;
  await coastalYieldFrame();
  const biome = synthesizeCoastalBiome(sectionRegion, stitched, beaches, port, null);
  const albedo = await synthesizeCoastalAlbedoAsync(
    sectionRegion,
    stitched,
    beaches,
    port,
    biome,
    null,
    shoreDist
  );
  await coastalYieldFrame();
  const vegetation = skipStaticPalms
    ? { trees: new Float32Array(0), palms: new Float32Array(0), treeCount: 0, palmCount: 0 }
    : seedCoastalVegetation(sectionRegion, stitched, biome, beaches, port, 5, shoreDist);
  // Foreshore palms are drawn by the forest, which seeds real palms at these places; shot strikes them here.
  if (!skipStaticPalms && vegetation.palms?.length >= 8) port.palms = vegetation.palms;

  return Object.assign(sectionPack, {
    connectedEdges,
    heights: stitched,
    beaches,
    mesh,
    landKind,
    biome,
    albedo,
    vegetation,
  });
}

// Re-stitch an already-resident mock or grown neighbor section against newly loaded/upgraded authoritative neighbors
// and rebuild its C0-watertight mesh (including multi-resolution border transition fans + -1.5 m border skirt).
export function restitchCoastalSection(
  sectionPack,
  basePack,
  getNeighborSection = null,
  { taperUnconnectedOuter = true, refreshTextures = false, skipMesh = false } = {}
) {
  if (!sectionPack?.region || !(sectionPack.rawHeights || sectionPack.heights)) return sectionPack;
  const { secX, secZ, region } = sectionPack;
  const isMock = Boolean(sectionPack.isMock);
  const isRealDemSection = Boolean(
    sectionPack.isRealDemSection ?? (!isMock && sectionPack.elevationSource !== 'procedural-mock')
  );
  const lookupNeighbor = (nx, nz, includePlanned = false) => {
    if (typeof getNeighborSection === 'function') {
      const found = getNeighborSection(nx, nz, includePlanned);
      if (found) return found;
    } else if (getNeighborSection && typeof getNeighborSection.get === 'function') {
      const found = getNeighborSection.get(`${nx},${nz}`);
      if (found) return found;
    }
    if (nx === 0 && nz === 0) return basePack;
    return null;
  };
  const connectedEdges = {
    west: Boolean(lookupNeighbor(secX - 1, secZ, true)),
    east: Boolean(lookupNeighbor(secX + 1, secZ, true)),
    north: Boolean(lookupNeighbor(secX, secZ - 1, true)),
    south: Boolean(lookupNeighbor(secX, secZ + 1, true)),
  };
  const baseHeights = sectionPack.rawHeights || sectionPack.heights;
  const stitched = new Float32Array(baseHeights);
  if (!isMock) {
    smoothCoastlineAndForeshoreBeaches(stitched, region, {
      connectedEdges,
      taperOuterBorders: false,
    });
  }
  stitchCoastalSectionBorders(stitched, region, secX, secZ, lookupNeighbor, {
    taperUnconnectedOuter,
    isRealDemSection,
    isMock,
  });
  const shoreDist = computeCoastalShoreDistances(stitched, region.size, region.span, 0.25);
  const beaches = synthesizeCoastalBeaches(region, stitched, null, shoreDist);
  const mesh = skipMesh ? null : buildCoastalMesh(region, stitched, beaches, shoreDist, null, baseHeights, {
    lookupNeighbor,
    secX,
    secZ,
    isMock,
  });
  sectionPack.connectedEdges = connectedEdges;
  sectionPack.heights = stitched;
  sectionPack.beaches = beaches;
  sectionPack.mesh = mesh;
  if (skipMesh) sectionPack.landKind = computeCoastalLandKind(region, stitched, beaches, shoreDist, null, baseHeights);
  if (refreshTextures) {
    sectionPack.biome = synthesizeCoastalBiome(region, stitched, beaches, sectionPack.port, null);
    sectionPack.albedo = synthesizeCoastalAlbedo(
      region,
      stitched,
      beaches,
      sectionPack.port,
      sectionPack.biome,
      null,
      shoreDist
    );
  }
  return sectionPack;
}
