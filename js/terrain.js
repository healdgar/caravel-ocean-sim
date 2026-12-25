import { ISLAND, decodeIsland, decodeBiome, terrainSample, terrainSurfaceSample, constrainIslandMotion, safeLandfallStart, SPANISH_MAIN_1550_REGIONS, HISTORICAL_COLONIAL_PORTS, resolveColonialEra, generateProceduralCoastalPack, upgradeProceduralPackWithRealDEM } from './terrain-model.js';
import { GROUND_COVER, createGroundCoverPatches, groundCoverInstances } from './vegetation.js';
import { TERRAIN_FINISH_ONLY, TERRAIN_LAND, TERRAIN_CITY, TERRAIN_LIGHT, COASTAL_FIELD_BAKE, withCoastalRockLand } from './wgsl/terrain.js';
import { stripSSRWGSL } from './wgsl/ssr.js';
import { GROUND_DETAIL_BAKE } from './wgsl/ground-detail.js';
import { createCoastalField } from './coastal-field.js';
import { coastalClarity, coastalTurbidityScale, coastalCdom } from './sea-colour.js';
import { regionalTideEnvelope } from './tides.js';
import {loadTerrainNear,terrainNearSample,terrainNearPatchBounds,sampleTerrainNear} from './terrain-near.js';
import {chooseForestSurfaceCodec} from './forest-surfaces.js';
import {loadForestScenery,createForestRenderer,forestRootCapacity,FOREST_ASSETS,SUBTROPICAL_FOREST_ASSETS,PORTUGAL_FOREST_ASSETS,NORTHERN_FOREST_ASSETS} from './forest-scenery.js';
import {loadForestGroves,forestGroveCover,forestGroveCoverAsync,forestGroveOccupy,forestGroveTrees,forestGroveTreesAsync,forestGroveStamp,PORTUGAL_FOREST_GROVE_ASSETS,SUBTROPICAL_FOREST_GROVE_ASSETS,NORTHERN_FOREST_GROVE_ASSETS} from './forest-groves.js';
import {foreshorePalmPlacement} from './forest-trunks.js';
import {createPortFractures} from './building-fracture.js';
import {bridgeDeckYAt,bridgeSurfaceAt,layTownStreets,paveCityStreets,streetEdgeAt,waterfrontDeckYAt} from './town-streets.js';
import {scenePavingProfile} from './scene-grammar.js';
import {layPortProps,layUrbanClutter} from './port-props.js';
import {bakedBoardFor,oldWorldCityOf,oldWorldCountry,refreshOldWorldBoardCountry,registerBakedBoard,syncOldWorldHeights} from './old-world.js';
import {nativeOwnGroundFor} from './native-towns.js';
import {boardAsKept,keptBoard} from './board-keep.js';
import {bakedBoardAsset,resolveBakedBoardYear} from './board-model.js';
import {createBoardStamp,requestBoardStampPipelines} from './board-stamp.js';
import {createInlandWater,requestInlandWaterPipeline,createInlandWaterSampler} from './inland-water.js';
import {createLivestockHerds} from './herds.js';
import {createMeadowGrass,createSectionMeadowGrass} from './meadow-grass.js';
import {createTradeVessels,requestTradeVesselsPipelines} from './trade-vessels.js';
import {CITY_BLOCK_FLOATS} from './old-world-city.js';
import {CITY_TYPED_FLOATS,CITY_TYPES_WATERSIDE,compileCityBuildingType,cityTypeTarget} from './old-world-buildings.js';
import {cityContinuumMaterial} from './wgsl/city-continuum.js';
import {requestCityContinuumAtlas,createCityContinuum} from './city-continuum-draw.js';
import {requestContinuumPrograms,requestContinuumView,requestContinuumCapture} from './continuum-scene.js';
import {continuumHiZReset,continuumHiZUniform} from './continuum-hiz.js';
import {CONTINUUM_CARD_TINT_CITY,CONTINUUM_CARD_TINT_FOREST,CONTINUUM_CARD_TINT_BOULDER} from './wgsl/continuum-cards.js';
import {requestContinuumCardRenderer,createContinuumCardSceneBindings,bakeContinuumCardAtlas} from './continuum-cards.js';
import {createCityTargets} from './city-targets.js';
import {createLandCraterLedger,createLandCraters,requestLandCraterPipelines,landCraterSize,landCraterMark} from './land-craters.js';
import {createLandBanks} from './land-banks.js';
import {bakeLandContinuumPiece,bakeLandContinuumPieceAsync,landContinuumSeams,requestLandContinuumPipelines,createLandContinuum} from './land-continuum.js';
import {landContinuumMaterial} from './wgsl/land-continuum.js';
import {sharedGroundDetail} from './ground-detail.js';
import {sharedNeuralPbrBank} from './neural-pbr.js';
import {withNeuralPbrLand,withNeuralPbrCity} from './wgsl/neural-pbr.js';
import {createLandShadows} from './shadows.js';
import {createBoulderContinuum,requestBoulderContinuumAtlas} from './boulder-continuum.js';
import {BOULDER_CONTINUUM_MATERIAL_SPEC} from './wgsl/boulder-continuum.js';
import {createVineyardContinuum,requestVineyardContinuumAtlas,requestVineyardSurfaces,requestVineyardWindPrograms,buildVineyardInstancesFromSections,VINEYARD_BARE_TYPE_IDS,VINEYARD_MAX_INSTANCES,VINEYARD_MOBILE_MAX_INSTANCES} from './vineyard-continuum.js';
import {VINEYARD_CONTINUUM_MATERIAL_SPEC} from './wgsl/vineyard-continuum.js';
import {createMarineFlora} from './marine-flora.js';
import {createMarineFauna} from './marine-fauna.js';
import {createDesertSandDrift} from './desert-sand-drift.js';
import {estimateGlobalGeologyProfile,packGeologyFloat} from './geology.js';

import {
  buildCityTypeGeometry,
  portClearanceEnvelope,
  settlePortOnWaterfront,
  PLANT_STREET_GAP_M,
  runLandfallDiscoveryPipeline,
  completeProceduralCoastalPack,
  completeProceduralCoastalPackAsync,
  build1550HistoricalTerritoryPack,
  detectCoastalContinuationDirs,
  prepareSectionConnectedBorders,
  stitchCoastalSectionBorders,
  restitchCoastalSection,
  buildMockCoastalSection,
  generateCoastalNeighborSection,
  trimTerrariumTileCache,
  smoothCoastlineAndForeshoreBeaches,
  synthesizeCoastalBeaches,
  synthesizeCoastalBiome,
  synthesizeCoastalAlbedo,
  seedCoastalVegetation,
  computeCoastalLandKind,
  classifyKoppenClimateFromNormals,
  estimateLocalClimateProfile,
  fetchPublicClimateProfile,
  coastalRegionId,
} from './coastal-world.js';

function hash32Forest(value) {
  let v = value >>> 0;
  v = Math.imul(v ^ (v >>> 16), 0x7feb352d) >>> 0;
  v = Math.imul(v ^ (v >>> 15), 0x846ca68b) >>> 0;
  return (v ^ (v >>> 16)) >>> 0;
}

const FORESHORE_PALMS_MAX = 520;
// Max roots in each chunk array a section is planted into: 3 MB strips for tight spatial trunk-grid windowing & low GC churn.
const FOREST_ROOT_CHUNK = 65536;
const GROUND_COVER_STREET_GAP_M = 0.4;
const SPECIES_SHADE_TOLERANCE = Object.freeze({
  ceiba: 0.25,
  royal_palm: 0.42,
  palm: 0.22,
  mangrove: 0.38,
  oak: 0.45,
  chestnut: 0.55,
  elm: 0.62,
  maple: 0.82,
  birch: 0.20,
  blueberry: 0.92,
  fir: 0.78,
  larch: 0.18,
});
// How much likelier a country's own tree standing in tended ground is to be of the kinds that ground favours.
const TENDED_KIND_FAVOUR = 3;
const SPECIES_VETERAN_AFFINITY = Object.freeze({
  ceiba: 1.45,
  royal_palm: 1.20,
  palm: 0.72,
  mangrove: 0.75,
  oak: 1.45,
  chestnut: 1.30,
  elm: 1.00,
  maple: 0.88,
  birch: 0.58,
  blueberry: 0.35,
  fir: 1.15,
  larch: 0.90,
});

function createForestRetargeter(
  forestPack,
  proceduralPack,
  groundSample = (x, z) => terrainSurfaceSample(proceduralPack.heights, x, z, proceduralPack.region),
  { isMobile = false, extraSections = [], maxRootCapacity = null, climateProfile = null, stand = null, rootCapacity = Infinity, near = null, owner = null } = {}
) {
  const protoCount = forestPack.manifest.prototypes.length;
  const hasCohorts = forestPack.manifest.prototypes.some((p) => Boolean(p.cohort));
  // A pack whose manifest says its trees are full grown holds each at the size it stands
  // (scripts/bake-forest-mature-pack.py), and they are drawn at about that size and spaced by the crowns
  // they have. Any other pack holds young trees, enlarged below to stand for a wood's.
  const fullGrown = forestPack.manifest.stature === 'full-grown';
  const activeClimate =
    climateProfile ??
    proceduralPack.climateProfile ??
    estimateLocalClimateProfile(
      proceduralPack.region?.latitude ?? 17.63,
      proceduralPack.region?.longitude ?? -63.23,
      proceduralPack.region
    );
  const densityMul = Math.max(0.03, Math.min(1.38, activeClimate.canopyDensityMultiplier ?? 1.0));
  const effectiveMaxCapacity =
    maxRootCapacity ?? (extraSections.length > 0 ? (isMobile ? 24000 : 112000) : (isMobile ? 16000 : 64000));
  // Keep center section's root budget stable across streaming arrivals so its planted & grove caches stay 100% warm.
  const reservedExtra =
    maxRootCapacity != null
      ? Math.round(effectiveMaxCapacity * 0.34)
      : extraSections.length > 0
        ? Math.min(Math.round(effectiveMaxCapacity * 0.34), extraSections.length * (isMobile ? 2400 : 11000))
        : 0;
  const baseMaxRoots = Math.max(64, effectiveMaxCapacity - reservedExtra);

  // Build cumulative probability tables per habitat zone (coastal strand, lagoon/mangrove, upland forest)
  // and cohort (veteran emergent vs canopy/drip-line nurse matrix) matched against the loaded forestPack's species.
  const buildSpeciesCdf = (weightMap, affinityFn = null, targetCohort = null) => {
    const weights = forestPack.manifest.prototypes.map((p) => {
      if (hasCohorts && targetCohort) {
        if (targetCohort === 'veteran') {
          if (p.cohort !== 'veteran' || p.species === 'blueberry') return 0;
        } else if (targetCohort === 'canopy') {
          if (p.cohort !== 'canopy' && !(p.species === 'blueberry' && p.cohort === 'veteran')) return 0;
        }
      }
      const w = weightMap?.[p.species];
      const shrubTrim = fullGrown && p.species === 'blueberry' ? 0.58 : 1;
      const baseW = Number.isFinite(w) && w > 0 ? w * shrubTrim : 0;
      return affinityFn ? baseW * affinityFn(p.species) : baseW;
    });
    let total = weights.reduce((a, b) => a + b, 0);
    if (total <= 1e-6) {
      for (let i = 0; i < protoCount; i++) weights[i] = 1;
      total = protoCount;
    }
    const cdf = new Float32Array(protoCount);
    let acc = 0;
    for (let i = 0; i < protoCount; i++) {
      acc += weights[i] / total;
      cdf[i] = i === protoCount - 1 ? 1.0 : acc;
    }
    return cdf;
  };
  const vetMod = (sp) => SPECIES_VETERAN_AFFINITY[sp] ?? 1.0;
  const shadeMod = (sp) => (sp === 'blueberry' ? (fullGrown ? 0.85 : 1.85) : 0.72 + 0.56 * (SPECIES_SHADE_TOLERANCE[sp] ?? 0.45));
  const uplandCdf = buildSpeciesCdf(activeClimate.uplandForestWeights, null, 'canopy');
  const strandCdf = buildSpeciesCdf(activeClimate.coastalStrandWeights, null, 'canopy');
  const lagoonCdf = buildSpeciesCdf(activeClimate.lagoonMangroveWeights, null, 'canopy');
  const uplandVetCdf = buildSpeciesCdf(activeClimate.uplandForestWeights, vetMod, 'veteran');
  const strandVetCdf = buildSpeciesCdf(activeClimate.coastalStrandWeights, vetMod, 'veteran');
  const lagoonVetCdf = buildSpeciesCdf(activeClimate.lagoonMangroveWeights, vetMod, 'veteran');
  const uplandShadeCdf = buildSpeciesCdf(activeClimate.uplandForestWeights, shadeMod, 'canopy');
  const strandShadeCdf = buildSpeciesCdf(activeClimate.coastalStrandWeights, shadeMod, 'canopy');
  const lagoonShadeCdf = buildSpeciesCdf(activeClimate.lagoonMangroveWeights, shadeMod, 'canopy');
  const hasMangrove = forestPack.manifest.prototypes.some((p) => p.species === 'mangrove');
  const rootIdentityZ = hasCohorts ? -1.25 : -2;

  const pickProtoFromCdf = (cdf, u01) => {
    for (let i = 0; i < protoCount - 1; i++) {
      if (u01 < cdf[i]) return i;
    }
    return protoCount - 1;
  };

  // A section's roots are written straight into bounded chunk arrays, growing from a compact first chunk up to
  // chunkRoots so small sections (e.g. foreshore palms) avoid 12 MB staging waste and large groves split into
  // spatially coherent strips for near-focus trunk grids (js/forest-scenery.js).
  const rootChunks = (chunkRoots = FOREST_ROOT_CHUNK, { firstChunk = Math.min(chunkRoots, 4096), maxTrees = Infinity } = {}) => {
    const chunks = [];
    let data = null, length = 0, count = 0, nextRoots = Math.max(256, Math.min(chunkRoots, firstChunk));
    return {
      push(x, y, z, scale, yaw, r, g, b, kind, sink, identityZ, struck) {
        if (!data || length === data.length) {
          const cap = Number.isFinite(maxTrees) ? Math.max(1, Math.min(nextRoots, maxTrees - count)) : nextRoots;
          data = new Float32Array(cap * 12);
          chunks.push(data);
          length = 0;
          nextRoots = Math.min(chunkRoots, nextRoots * 4);
        }
        data[length] = x; data[length + 1] = y; data[length + 2] = z; data[length + 3] = scale;
        data[length + 4] = yaw; data[length + 5] = r; data[length + 6] = g; data[length + 7] = b;
        data[length + 8] = kind; data[length + 9] = sink; data[length + 10] = identityZ; data[length + 11] = struck;
        length += 12;
        count++;
      },
      get count() { return count; },
      finish() {
        if (data && length < data.length) chunks[chunks.length - 1] = data.slice(0, length);
        data = null;
        return chunks;
      },
    };
  };
  const rootsIn = (parts) => (parts ?? []).reduce((sum, part) => sum + part.length / 12, 0);
  // A section's cached trees are this terrain's own: its forest strikes them where they lie, so another terrain
  // given the same section plants its own.
  const cachedFor = (cached, key) => (cached?.key === key && cached.owner === owner ? cached : null);

  const buildCityBlockTester = (cityObj, pad = 2.6) => {
    const bl = cityObj?.blocks;
    if (!bl?.length) return null;
    const cellM = 32;
    const grid = new Map();
    const keyOf = (i, j) => (i + 32768) * 65536 + (j + 32768);
    for (let b = 0; b < bl.length; b += CITY_BLOCK_FLOATS) {
      const bx = bl[b], bz = bl[b + 2], yaw = bl[b + 3];
      const hw = bl[b + 4] * 0.5 + pad, hd = bl[b + 5] * 0.5 + pad;
      const reach = Math.hypot(hw, hd);
      const entry = { bx, bz, c: Math.cos(yaw), s: Math.sin(yaw), hw, hd };
      for (let j = Math.floor((bz - reach) / cellM); j <= Math.floor((bz + reach) / cellM); j++) {
        for (let i = Math.floor((bx - reach) / cellM); i <= Math.floor((bx + reach) / cellM); i++) {
          const k = keyOf(i, j);
          let list = grid.get(k);
          if (!list) grid.set(k, list = []);
          list.push(entry);
        }
      }
    }
    return (px, pz) => {
      const list = grid.get(keyOf(Math.floor(px / cellM), Math.floor(pz / cellM)));
      if (!list) return false;
      for (let m = 0; m < list.length; m++) {
        const e = list[m], dx = px - e.bx, dz = pz - e.bz;
        if (Math.abs(dx * e.c - dz * e.s) <= e.hw && Math.abs(dx * e.s + dz * e.c) <= e.hd) return true;
      }
      return false;
    };
  };

  const heightFingerprint = (hArr) => {
    if (!hArr?.length) return '0';
    const len = hArr.length;
    const idxs = [0, len >> 3, len >> 2, (len * 3) >> 3, len >> 1, (len * 5) >> 3, (len * 3) >> 2, (len * 7) >> 3, len - 1];
    return idxs.map((idx) => Math.round((hArr[Math.min(len - 1, idx)] || 0) * 100)).join(',');
  };

  // The trees a section plants one by one, as one array of records in the order they were planted: the town's
  // and the farmer's, then the wood's giants and the canopy round them, as many as the budget allows.
  const plantSection = (secPack, secMaxRoots) => {
    const region = secPack.region;
    const span = region.span ?? 8192;
    const areaScale = span < 4096 ? Math.max(0.45, Math.min(1, Math.pow(span / 4096, 1.15))) : 1;
    const effectiveSecMaxRoots = Math.max(32, Math.round(secMaxRoots * areaScale * densityMul));
    const cacheKey = `${activeClimate.koppenCode ?? activeClimate.climate}:${densityMul.toFixed(2)}:${protoCount}:${span}:${heightFingerprint(secPack.heights)}:${secPack.port?.waterfront?.length ?? 0}:${secPack.city?.count ?? 0}`;
    const cachedPlanted = cachedFor(secPack._cachedForestPlanted, cacheKey);
    if (cachedPlanted && (!cachedPlanted.capped ? (cachedPlanted.roots.length / 12) <= effectiveSecMaxRoots : cachedPlanted.budget === effectiveSecMaxRoots)) {
      return cachedPlanted.roots;
    }

    const x0 = region.x - span * 0.5;
    const z0 = region.z - span * 0.5;
    const biome = secPack.biome;
    const maskSize = region.biomeSize ?? 256;
    const beaches = secPack.beaches;
    const port = secPack.port;
    const seed = (region.vegetationSeed ?? 47231) >>> 0;
    if (!(biome instanceof Uint8Array) || biome.length !== maskSize * maskSize) return new Float32Array(0);

    const portCx = port ? port.center.x : proceduralPack.region.x;
    const portCz = port ? port.center.z : proceduralPack.region.z;
    // Tended country: trees stand where a farmer set them, apart and kept small.
    const country = port?._resolvedCountry ?? oldWorldCountry(region, secPack.heights, port);
    const secWaterAt = createInlandWaterSampler(port?.country ?? country, { margin: 3.8 });
    const secCityBlocked = buildCityBlockTester(secPack.city ?? country?.plan, 2.6);
    // A tended tree is of the kinds its ground is kept for (`tended.species`), each as likely; where it is one of the
    // country's own trees, left standing or sown of itself (`tended.wild`: in a hedgerow, at a wood's edge, alone in the
    // open country), it is of every kind the climate grows as its woods have them, those kinds the likelier. Null where
    // the pack has none of them, and the climate's own pick stands.
    const tendedKinds = new Map();
    const tendedCdf = (tended) => {
      // A spec resized for one tree keeps the kinds of the spec it was made from (`kinds`).
      const kinds = tended.kinds ?? tended;
      if (tendedKinds.has(kinds)) return tendedKinds.get(kinds);
      const own = (p) => tended.species.includes(p.species) && (!hasCohorts || p.cohort === tended.cohort);
      const cdf = tended.wild
        ? buildSpeciesCdf(activeClimate.uplandForestWeights, (sp) => (sp === 'blueberry' ? 0 : vetMod(sp) * (tended.species.includes(sp) ? TENDED_KIND_FAVOUR : 1)), tended.cohort)
        : forestPack.manifest.prototypes.some(own) ? buildSpeciesCdf(Object.fromEntries(tended.species.map((sp) => [sp, 1])), null, tended.cohort) : null;
      tendedKinds.set(kinds, cdf);
      return cdf;
    };

    // Pre-index vegetated land cells and stratify into harbor-framing concentric bands
    // so that large 8192m coastal tiles concentrate dense forest stands on the visible
    // harbor hills (0–1,950 m) instead of losing 89% of the tree budget 2–5.5 km inland.
    let validLandCells = [];
    let nearLandCells = [];
    let midLandCells = [];
    let farLandCells = [];
    // Tended ground is planted first and from its own cells, or a few woods would take every tree.
    const tendedCells = { all: [], near: [], mid: [], far: [] };
    const drySand = beaches?.drySandMask;
    const swash = beaches?.swashMask;
    const cellSpanM = span / maskSize;
    const baseHalf = (proceduralPack.region.span ?? 8192) * 0.5;
    for (let idx = 0; idx < maskSize * maskSize; idx++) {
      const bVal = biome[idx];
      if (bVal < 42) continue;
      if ((drySand && drySand[idx] > 110) || (swash && swash[idx] > 64)) continue;
      const bi = idx % maskSize;
      const bj = (idx / maskSize) | 0;
      const cx = x0 + (bi + 0.5) * cellSpanM;
      const cz = z0 + (bj + 0.5) * cellSpanM;
      // A city fills the ground round its port; the framing bands start at its edge (or at the main section's
      // border for streamed neighbour tiles whose port lies outside them).
      const dPort =
        secPack !== proceduralPack && (!port || !(country?.town?.area > 0))
          ? Math.hypot(
              Math.max(0, Math.abs(cx - proceduralPack.region.x) - baseHalf),
              Math.max(0, Math.abs(cz - proceduralPack.region.z) - baseHalf)
            )
          : country?.town?.area > 0
            ? country.beyondTown(cx, cz)
            : Math.hypot(cx - portCx, cz - portCz);
      if (country && bVal < 108) {
        tendedCells.all.push(idx);
        (dPort <= 950 ? tendedCells.near : dPort <= 1950 ? tendedCells.mid : tendedCells.far).push(idx);
        continue;
      }
      validLandCells.push(idx);
      const targetPool = dPort <= 950 ? nearLandCells : dPort <= 1950 ? midLandCells : farLandCells;
      targetPool.push(idx);
      if (bVal >= 135) targetPool.push(idx);
    }

    const secRoots = new Float32Array(effectiveSecMaxRoots * 12);
    // Two trees stand no nearer than this share of the sum of their crown radii. Full-grown crowns are
    // twenty to thirty metres across, so their trunks stand six to ten metres apart and the crowns lock.
    const veteranSpacingFactor = fullGrown ? (isMobile ? 0.50 : 0.44) : hasCohorts ? (isMobile ? 0.52 : 0.42) : (isMobile ? 0.56 : 0.46);
    const canopySpacingFactor = fullGrown ? (isMobile ? 0.36 : 0.30) : hasCohorts ? (isMobile ? 0.28 : 0.21) : (isMobile ? 0.30 : 0.21);
    const vetCanopySpacingFactor = fullGrown ? (isMobile ? 0.40 : 0.34) : hasCohorts ? (isMobile ? 0.25 : 0.19) : (isMobile ? 0.27 : 0.19);
    const cellSize = 20;
    const hashW = Math.ceil(span / cellSize) + 1;
    const head = new Int32Array(hashW * hashW).fill(-1);
    const next = new Int32Array(effectiveSecMaxRoots);
    const rx = new Float32Array(effectiveSecMaxRoots);
    const rz = new Float32Array(effectiveSecMaxRoots);
    const rr = new Float32Array(effectiveSecMaxRoots);
    const rProto = new Uint8Array(effectiveSecMaxRoots);
    const rVet = new Uint8Array(effectiveSecMaxRoots);
    const rGap = new Float32Array(effectiveSecMaxRoots);
    let totalPlaced = 0;
    let consecutiveCollisions = 0;

    const isTrop =
      activeClimate.climate === 'tropical' ||
      activeClimate.climate === 'subtropical' ||
      region.climate === 'tropical' ||
      region.climate === 'subtropical';
    const secSpringHi = regionalTideEnvelope(region?.lat ?? 0, region?.lon ?? 0).springHighWaterM;
    const treeMinGy = hasMangrove ? Math.max(0.35, secSpringHi * 0.35) : Math.max(1.55, secSpringHi + 0.55);
    const treeRimMinGy = Math.max(1.05, secSpringHi + 0.25);
    const borderMargin = 0.05;
    const secHeights = secPack.heights;
    const sampleSecGround = (wx, wz) => {
      if (secHeights && region?.size) {
        const half = span * 0.5 - 0.01;
        const cx = Math.max(region.x - half, Math.min(region.x + half, wx));
        const cz = Math.max(region.z - half, Math.min(region.z + half, wz));
        return terrainSurfaceSample(secHeights, cx, cz, region);
      }
      return groundSample(wx, wz);
    };

    const sampleBiomeByte = (wx, wz) => {
      const u = (wx - x0) / span;
      const v = (wz - z0) / span;
      if (u < 0.0 || u > 1.0 || v < 0.0 || v > 1.0) return 0;
      const uc = Math.max(0.001, Math.min(0.999, u));
      const vc = Math.max(0.001, Math.min(0.999, v));
      const bi = Math.min(maskSize - 1, Math.floor(uc * maskSize));
      const bj = Math.min(maskSize - 1, Math.floor(vc * maskSize));
      const idx = bj * maskSize + bi;
      if ((drySand && drySand[idx] > 110) || (swash && swash[idx] > 64)) return 0;
      return biome[idx];
    };

    const tryPlaceTree = (x, z, key, isSatellite = false, isVeteran = false, isDripLine = false, planted = false, explicitTended = null) => {
      if (totalPlaced >= effectiveSecMaxRoots) return -1;
      if (
        x <= x0 + borderMargin ||
        x >= x0 + span - borderMargin ||
        z <= z0 + borderMargin ||
        z >= z0 + span - borderMargin
      ) {
        return -1;
      }

      // A tree a town or board set out by hand stands where it was put, whatever the land cover says.
      const probByte = planted ? 255 : sampleBiomeByte(x, z);
      if (probByte < 42) return -1;
      if (probByte < 108 && (hash32Forest(key + 5) & 255) > probByte + 112) return -1;
      const gy = sampleSecGround(x, z);
      const minGy = treeMinGy;
      if (!Number.isFinite(gy) || gy < minGy || gy > 845) return -1;
      const sx = (sampleSecGround(x + 2, z) - sampleSecGround(x - 2, z)) * 0.25;
      const sz = (sampleSecGround(x, z + 2) - sampleSecGround(x, z - 2)) * 0.25;
      const slope = Math.hypot(sx, sz);
      const maxSlopeHere = hasMangrove ? 0.90 : 0.84;
      if (!Number.isFinite(slope) || slope > maxSlopeHere || (gy < 6 && slope > (hasMangrove ? 0.56 : 0.48))) return -1;
      const tended = explicitTended ?? (typeof country?.treesAt === 'function' ? country.treesAt(x, z, slope) : null);
      // No forest giants and no nurse rings among a farmer's trees.
      if (tended && (tended.none || isVeteran || isSatellite)) return -1;

      if (port && (port.clearRadius > 0 || port.waterfront?.length > 0)) {
        const envPad = port.hasIndigenousSettlement ? 8.5 : (tended ? 4.5 : 10);
        const clearEnv = !portClearanceEnvelope(port, x, z, envPad);
        // Never nuke board-designated gardens, olive groves, or planted town trees with the coarse radial disc;
        // portClearanceEnvelope, secCityBlocked, and streetEdgeAt already keep them off buildings, walls, and streets.
        const clearRad =
          !planted &&
          !tended &&
          !port.hasIndigenousSettlement &&
          port.clearRadius > 0 &&
          Math.hypot(x - port.center.x, z - port.center.z) < port.clearRadius * 0.38;
        if (clearEnv || clearRad) return -1;
        if (streetEdgeAt(port.streets, x, z) < (planted ? 1.2 : PLANT_STREET_GAP_M)) return -1;
      }
      if (secWaterAt?.(x, z) || secCityBlocked?.(x, z)) return -1;

      const isLagoonZone = hasMangrove && gy <= 2.35 && slope < 0.22;
      const isStrandZone = !isLagoonZone && gy <= 4.8 && slope <= 0.32;
      const zoneCdf = isLagoonZone
        ? isVeteran
          ? lagoonVetCdf
          : isDripLine
            ? lagoonShadeCdf
            : lagoonCdf
        : isStrandZone
          ? isVeteran
            ? strandVetCdf
            : isDripLine
              ? strandShadeCdf
              : strandCdf
          : isVeteran
            ? uplandVetCdf
            : isDripLine
              ? uplandShadeCdf
              : uplandCdf;

      const uSpecies = (hash32Forest(key + 1) & 0xffff) / 65536;
      let protoId = pickProtoFromCdf(zoneCdf, uSpecies);
      if (tended) {
        const cdf = tendedCdf(tended);
        if (cdf) protoId = pickProtoFromCdf(cdf, (hash32Forest(key + 7) >>> 8) / 16777216);
      }
      if (
        (gy > 115 || slope > 0.34) &&
        (forestPack.manifest.prototypes[protoId]?.species === 'palm' ||
          forestPack.manifest.prototypes[protoId]?.species === 'royal_palm')
      ) {
        const ceibaIdx = forestPack.manifest.prototypes.findIndex((p) => p.species === 'ceiba');
        if (ceibaIdx >= 0) protoId = ceibaIdx;
      }

      const gx = Math.max(0, Math.min(hashW - 1, Math.floor((x - x0) / cellSize)));
      const gz = Math.max(0, Math.min(hashW - 1, Math.floor((z - z0) / cellSize)));

      // Check spatial hash for spacing collisions and nearest-neighbor species mixing (forestmodeler tiered_forest)
      const distPort = Math.hypot(x - portCx, z - portCz);
      const inlandBlend = Math.max(0, Math.min(1, (distPort - 100) / 480));
      const uScale = hash32Forest(key + 2) / 4294967296;
      const computeScaleAndRadius = (pid) => {
        const pr = forestPack.manifest.prototypes[pid];
        const protoFullGrown = fullGrown || pr.stature === 'full-grown';
        let sMin;
        let sSpan;
        if (protoFullGrown) {
          // A full-grown tree stands at its own size: a tenth under to a fifth over, the larger inland.
          sMin = (isVeteran || pr.cohort === 'veteran' ? 0.94 : 0.88) + inlandBlend * 0.06;
          sSpan = 0.2;
        } else if (pr.species === 'blueberry') {
          sMin = 1.45 + inlandBlend * 0.40;
          sSpan = 0.52;
        } else if (isVeteran || pr.cohort === 'veteran') {
          sMin = (hasCohorts ? 1.95 : 1.42) + inlandBlend * (hasCohorts ? 0.55 : 0.44);
          sSpan = (hasCohorts ? 0.45 : 0.38) + inlandBlend * 0.24;
          if (pr.species === 'ceiba') {
            sMin = 1.98 + inlandBlend * 0.56;
            sSpan = 0.45 + inlandBlend * 0.28;
          } else if (pr.species === 'royal_palm' || pr.species === 'palm') {
            sMin = 1.16 + inlandBlend * 0.28;
            sSpan = 0.30;
          } else if (pr.species === 'mangrove') {
            sMin = 1.05 + inlandBlend * 0.22;
            sSpan = 0.26;
          }
        } else {
          sMin = (hasCohorts ? 1.55 : 1.18) + inlandBlend * (hasCohorts ? 0.45 : 0.36);
          sSpan = (hasCohorts ? 0.42 : 0.38) + inlandBlend * 0.22;
          if (pr.species === 'ceiba') {
            sMin = 1.62 + inlandBlend * 0.48;
            sSpan = 0.42 + inlandBlend * 0.24;
          } else if (pr.species === 'royal_palm' || pr.species === 'palm') {
            sMin = 0.98 + inlandBlend * 0.24;
            sSpan = 0.32;
          } else if (pr.species === 'mangrove') {
            sMin = 0.92 + inlandBlend * 0.20;
            sSpan = 0.28;
          }
        }
        const baseCrownR = pr.crownRadius ?? pr.crownRadiusMetres ?? 8.5;
        if (tended) {
          // A farmer's tree is kept to a height. Of a full-grown tree that is a share of its own height;
          // of a young one, the share the country names for it.
          const kept = protoFullGrown && tended.height && pr.heightMetres > 0
            ? (tended.height[0] + uScale * tended.height[1]) / pr.heightMetres
            : tended.scale[0] + uScale * tended.scale[1];
          return { scale: kept, crownR: baseCrownR * kept, proto: pr };
        }
        const sc = sMin + uScale * sSpan;
        const spacingScale = protoFullGrown ? sc : hasCohorts ? (isVeteran || pr.cohort === 'veteran' ? 1.32 : 1.15) : Math.min(sc, 1.35);
        return { scale: sc, crownR: baseCrownR * spacingScale, proto: pr };
      };

      let { scale, crownR, proto } = computeScaleAndRadius(protoId);
      let collision = false;
      let nearestDistSq = Infinity;
      let nearestProto = -1;
      const gap = tended ? tended.spacing : 0;
      for (let dz = -1; dz <= 1 && !collision; dz++) {
        const nz = gz + dz;
        if (nz < 0 || nz >= hashW) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = gx + dx;
          if (nx < 0 || nx >= hashW) continue;
          for (let idx = head[nz * hashW + nx]; idx !== -1; idx = next[idx]) {
            const ddx = x - rx[idx];
            const ddz = z - rz[idx];
            const dSq = ddx * ddx + ddz * ddz;
            const otherIsVet = rVet[idx] === 1;
            const spacingFactor =
              isVeteran && otherIsVet
                ? veteranSpacingFactor
                : isVeteran || otherIsVet
                  ? vetCanopySpacingFactor
                  : canopySpacingFactor;
            const minD = Math.max(spacingFactor * (crownR + rr[idx]), gap, rGap[idx]);
            if (dSq < minD * minD) {
              collision = true;
              break;
            }
            if (dSq < nearestDistSq) {
              nearestDistSq = dSq;
              nearestProto = rProto[idx];
            }
          }
          if (collision) break;
        }
      }
      if (collision) {
        if (!isSatellite) consecutiveCollisions++;
        return -1;
      }

      // Interspecies nearest-neighbor mixing: penalize conspecific adjacency so stands interleave species naturally
      if (
        !isVeteran &&
        !tended &&
        protoCount > 1 &&
        nearestProto === protoId &&
        nearestDistSq < (crownR * 2.4) * (crownR * 2.4) &&
        (hash32Forest(key + 6) & 255) < 158
      ) {
        const altProtoId = pickProtoFromCdf(zoneCdf, (uSpecies + 0.381966011) % 1.0);
        if (altProtoId !== protoId) {
          const alt = computeScaleAndRadius(altProtoId);
          // Re-verify if alt crown is wider
          let altOk = true;
          if (alt.crownR > crownR) {
            for (let dz = -1; dz <= 1 && altOk; dz++) {
              const nz = gz + dz;
              if (nz < 0 || nz >= hashW) continue;
              for (let dx = -1; dx <= 1; dx++) {
                const nx = gx + dx;
                if (nx < 0 || nx >= hashW) continue;
                for (let idx = head[nz * hashW + nx]; idx !== -1; idx = next[idx]) {
                  const ddx = x - rx[idx];
                  const ddz = z - rz[idx];
                  const otherIsVet = rVet[idx] === 1;
                  const spacingFactor = otherIsVet ? vetCanopySpacingFactor : canopySpacingFactor;
                  const minD = spacingFactor * (alt.crownR + rr[idx]);
                  if (ddx * ddx + ddz * ddz < minD * minD) {
                    altOk = false;
                    break;
                  }
                }
                if (!altOk) break;
              }
            }
          }
          if (altOk) {
            protoId = altProtoId;
            scale = alt.scale;
            crownR = alt.crownR;
            proto = alt.proto;
          }
        }
      }

      const rimMinGy = proto.species === 'mangrove' ? 0.08 : treeRimMinGy;
      const rimCheckR = Math.min(4.5, crownR * 0.20);
      if (
        sampleSecGround(x + rimCheckR, z) < rimMinGy ||
        sampleSecGround(x - rimCheckR, z) < rimMinGy ||
        sampleSecGround(x, z + rimCheckR) < rimMinGy ||
        sampleSecGround(x, z - rimCheckR) < rimMinGy
      ) {
        return -1;
      }

      consecutiveCollisions = 0;
      const placedIdx = totalPlaced;
      const cell = gz * hashW + gx;
      rx[placedIdx] = x;
      rz[placedIdx] = z;
      rr[placedIdx] = crownR;
      rProto[placedIdx] = protoId;
      rVet[placedIdx] = isVeteran ? 1 : 0;
      rGap[placedIdx] = gap;
      next[placedIdx] = head[cell];
      head[cell] = placedIdx;
      totalPlaced++;

      const basal = proto.basalRadius ?? 1.2;
      const sink = Math.min(1.6, 0.22 + 0.68 * basal * scale * slope);
      const yaw = (hash32Forest(key + 3) / 4294967296) * Math.PI * 2;
      const tint = 0.88 + (hash32Forest(key + 4) / 4294967296) * 0.24;
      const hueWarm = ((hash32Forest(key + 11) / 4294967296) - 0.5) * 0.14;
      const hueOlive = ((hash32Forest(key + 17) / 4294967296) - 0.5) * 0.12;
      const climateTint = activeClimate.foliageTint ?? (isTrop ? [0.78, 1.12, 0.68] : [1.0, 1.0, 1.0]);
      const rTint = tint * (1 + hueWarm) * climateTint[0] * (tended ? tended.tint[0] : 1);
      const gTint = tint * (1 + hueOlive) * climateTint[1] * (tended ? tended.tint[1] : 1);
      const bTint = tint * (1 - hueWarm * 0.8) * climateTint[2] * (tended ? tended.tint[2] : 1);
      secRoots.set([x, gy - sink, z, scale, yaw, rTint, gTint, bTint, protoId, sink, rootIdentityZ, 0], placedIdx * 12);
      return placedIdx;
    };

    const isVolcanicIsland = region.coastalArchetype === 'volcanic-island';
    let nearBandCut = isVolcanicIsland ? 88 : 123;
    let midBandCut = isVolcanicIsland ? 176 : 212;
    const setBandCuts = () => {
      if (country?.board && validLandCells.length > 0) {
        const wNear = nearLandCells.length * 1.5;
        const wMid = midLandCells.length * 1.2;
        const wFar = farLandCells.length * 1.0;
        const wTot = Math.max(1, wNear + wMid + wFar);
        nearBandCut = Math.round((wNear / wTot) * 256);
        midBandCut = Math.round(((wNear + wMid) / wTot) * 256);
      } else {
        nearBandCut = isVolcanicIsland ? 88 : 123;
        midBandCut = isVolcanicIsland ? 176 : 212;
      }
    };
    setBandCuts();
    const drawCandidateXZ = (h1, h2) => {
      if (validLandCells.length > 0) {
        const bandSel = (h2 >>> 24) & 255;
        const pool =
          bandSel < nearBandCut && nearLandCells.length > 0
            ? nearLandCells
            : bandSel < midBandCut && midLandCells.length > 0
              ? midLandCells
              : farLandCells.length > 0
                ? farLandCells
                : validLandCells;
        const cellIdx = pool[h1 % pool.length];
        const bi = cellIdx % maskSize;
        const bj = (cellIdx / maskSize) | 0;
        const jitterU = ((h1 >>> 16) & 65535) / 65536;
        const jitterV = (h2 & 65535) / 65536;
        const u = (bi + jitterU) / maskSize;
        const v = (bj + jitterV) / maskSize;
        return [x0 + u * span, z0 + v * span];
      }
      return [x0 + (h1 / 4294967296) * span, z0 + (h2 / 4294967296) * span];
    };

    // Tended ground first: town squares, the board's open-country lone/copse trees, orchards, feathered wood
    // margins, and hedgerow/roadside lines take a modest share, leaving the bulk of the root budget for closed forests.
    const standing = country?.plan?.standing ?? [];
    for (let k = 0; k < standing.length; k++) tryPlaceTree(standing[k][0], standing[k][1], hash32Forest((seed ^ 0x1b873593) + Math.imul(k, 0x9e3779b1)), false, false, false, true);
    const loneTrees = country?.loneTrees ?? null;
    if (loneTrees) {
      const LONE_KINDS = [
        { spacing: 5.5, height: [10.5, 7.5], scale: [0.82, 0.42], species: ['oak', 'elm', 'chestnut'], cohort: 'veteran', tint: [0.94, 0.98, 0.9], wild: true },
        { spacing: 5.5, height: [9.5, 6.5], scale: [0.76, 0.38], species: ['oak', 'birch', 'chestnut'], cohort: 'canopy', tint: [0.88, 0.96, 0.88], wild: true },
        { spacing: 4.5, height: [5.0, 4.2], scale: [0.44, 0.28], species: ['birch', 'maple', 'oak'], cohort: 'canopy', tint: [0.93, 0.98, 0.9], wild: true },
      ];
      for (let k = 0; k + 3 < loneTrees.length; k += 4) {
        const baseSpec = LONE_KINDS[loneTrees[k + 3] | 0] ?? LONE_KINDS[2];
        const sizeMul = Math.max(0.65, Math.min(1.45, loneTrees[k + 2] || 1));
        const loneSpec = {
          ...baseSpec,
          kinds: baseSpec,
          height: [baseSpec.height[0] * sizeMul, baseSpec.height[1] * sizeMul],
          scale: [baseSpec.scale[0] * sizeMul, baseSpec.scale[1] * sizeMul],
        };
        tryPlaceTree(loneTrees[k], loneTrees[k + 1], hash32Forest((seed ^ 0x517cc1b7) + Math.imul(k, 0x9e3779b1)), false, false, false, true, loneSpec);
      }
    }
    if (tendedCells.all.length > 0) {
      const wild = [validLandCells, nearLandCells, midLandCells, farLandCells];
      [validLandCells, nearLandCells, midLandCells, farLandCells] = [tendedCells.all, tendedCells.near, tendedCells.mid, tendedCells.far];
      setBandCuts();
      const maxTendedShare = country?.board ? 0.34 : 0.48;
      const wildWeight = country?.board ? 3.2 : 1.35;
      const tendedShare = wild[0].length > 0
        ? Math.min(maxTendedShare, Math.max(0.14, tendedCells.all.length / Math.max(1, tendedCells.all.length + wild[0].length * wildWeight)))
        : 1;
      const tendedBudget = Math.min(effectiveSecMaxRoots, totalPlaced + Math.round(Math.max(0, effectiveSecMaxRoots - totalPlaced) * tendedShare));
      const tendedSeed = (seed ^ 0x3c6ef372) >>> 0;
      for (let step = 0; step < (tendedBudget - totalPlaced) * 10 && totalPlaced < tendedBudget; step++) {
        const h1 = hash32Forest(tendedSeed + Math.imul(step, 0x9e3779b1));
        const h2 = hash32Forest(h1 ^ Math.imul(step, 0x85ebca6b) ^ 0x27d4eb2f);
        const [sx, sz] = drawCandidateXZ(h1, h2);
        tryPlaceTree(sx, sz, h2, false, false, false);
      }
      [validLandCells, nearLandCells, midLandCells, farLandCells] = wild;
      setBandCuts();
      consecutiveCollisions = 0;
    }

    // Stage 1: Veteran emergent cohort (~24% of forest stand) + drip-line nurse & gap satellites
    const forestStart = totalPlaced;
    const forestBudget = Math.max(0, effectiveSecMaxRoots - forestStart);
    const veteranBudget = Math.max(16, Math.round(forestBudget * 0.24));
    const maxVetCandidates = veteranBudget * 6;
    const baseSeed = (seed ^ 0x9e3779b9) >>> 0;
    for (
      let step = 0;
      step < maxVetCandidates && totalPlaced < effectiveSecMaxRoots && consecutiveCollisions < 3600;
      step++
    ) {
      const h1 = hash32Forest(baseSeed + Math.imul(step, 0x9e3779b1));
      const h2 = hash32Forest(h1 ^ Math.imul(step, 0x85ebca6b) ^ 0xc2b2ae35);
      const [sx, sz] = drawCandidateXZ(h1, h2);
      const vetIdx = tryPlaceTree(sx, sz, h2, false, true, false);
      if (vetIdx < 0) continue;

      const vetR = rr[vetIdx];
      const baseAngle = (hash32Forest(h2 + 17) / 4294967296) * Math.PI * 2;
      // Drip-line nurse ring (0.52..1.18 * vetR) + gap-edge canopy ring (1.25..1.95 * vetR)
      for (let c = 0; c < 5 && totalPlaced < effectiveSecMaxRoots; c++) {
        const cKey = hash32Forest(h2 ^ Math.imul(c + 1, 0x27d4eb2d));
        const angle = baseAngle + c * 2.39996323 + ((cKey & 1023) / 1024 - 0.5) * 0.42;
        const isDrip = c < 3;
        const ringMin = isDrip ? 0.52 : 1.25;
        const ringSpan = isDrip ? 0.66 : 0.70;
        const dist = vetR * (ringMin + (((cKey >>> 10) & 1023) / 1024) * ringSpan);
        const nx = sx + Math.cos(angle) * dist;
        const nz = sz + Math.sin(angle) * dist;
        tryPlaceTree(nx, nz, cKey, true, false, isDrip);
      }
      if (totalPlaced - forestStart >= Math.round(forestBudget * 0.64)) break;
    }

    // Stage 2: Dense canopy & understory matrix cohort filling remaining stand capacity
    consecutiveCollisions = 0;
    const maxCanopyCandidates = effectiveSecMaxRoots * 5;
    const canopySeed = (seed ^ 0x7f4a7c15) >>> 0;
    for (
      let step = 0;
      step < maxCanopyCandidates && totalPlaced < effectiveSecMaxRoots && consecutiveCollisions < 6400;
      step++
    ) {
      const h1 = hash32Forest(canopySeed + Math.imul(step, 0x9e3779b1));
      const h2 = hash32Forest(h1 ^ Math.imul(step, 0x85ebca6b) ^ 0x165667b1);
      const [sx, sz] = drawCandidateXZ(h1, h2);
      const rootIdx = tryPlaceTree(sx, sz, h2, false, false, false);
      if (rootIdx < 0) continue;

      const baseR = rr[rootIdx];
      const baseAngle = (hash32Forest(h2 + 19) / 4294967296) * Math.PI * 2;
      for (let c = 0; c < 10 && totalPlaced < effectiveSecMaxRoots; c++) {
        const cKey = hash32Forest(h2 ^ Math.imul(c + 1, 0x27d4eb2d));
        const angle = baseAngle + c * 2.39996323 + ((cKey & 1023) / 1024 - 0.5) * 0.48;
        const ringMul = c < 5 ? 0.58 : 1.12;
        const dist = baseR * ringMul * (0.85 + (((cKey >>> 10) & 1023) / 1024) * 0.36);
        const nx = sx + Math.cos(angle) * dist;
        const nz = sz + Math.sin(angle) * dist;
        tryPlaceTree(nx, nz, cKey, true, false, c < 5);
      }
    }
    const planted = secRoots.slice(0, totalPlaced * 12);
    secPack._cachedForestPlanted = { key: cacheKey, owner, roots: planted, budget: effectiveSecMaxRoots, capped: totalPlaced >= effectiveSecMaxRoots };
    return planted;
  };

  // A planted tree keeps the ground under its crown; a grove's trees stand everywhere else that is wood.
  const groveReach = (kind, scale) => {
    const p = forestPack.manifest.prototypes[kind];
    return Math.max(2.5, Math.min(16, (p?.crownRadius ?? p?.crownRadiusMetres ?? 6) * scale * 0.9));
  };
  // The trees of the pack's grove that stand on a section (js/forest-groves.js), as records in the order they
  // were planted: on every square of its wood that no planted tree has, by the same rules a planted tree keeps.
  // Planted again only when the section's ground, marking, town or planted trees change. A section let go keeps
  // only how many its grove holds (groveCount), and is planted again when it comes back. A grove is a list of arrays
  // (rootChunks).
  const groveKey = (secPack, planted) => `${forestGroveStamp(secPack, planted)}:${activeClimate.koppenCode ?? activeClimate.climate}:${protoCount}:${isMobile ? 1 : 0}`;
  const groveCount = (secPack, planted) => cachedFor(secPack._cachedForestGrove, groveKey(secPack, planted))?.count ?? null;
  const makeGroveContext = (secPack, planted, maxTrees = Infinity) => {
    const region = secPack.region, heights = secPack.heights, port = secPack.port;
    const span = region.span ?? 8192, x0 = region.x - span * 0.5, z0 = region.z - span * 0.5, borderMargin = 0.05;
    const size = secPack === proceduralPack ? (isMobile ? 512 : 1024) : (isMobile ? 256 : 512);
    const country = port?._resolvedCountry ?? oldWorldCountry(region, heights, port);
    const waterAt = createInlandWaterSampler(port?.country ?? country, { margin: 3.8 });
    const cityBlocked = buildCityBlockTester(secPack.city ?? country?.plan, 2.6);
    let ground;
    if (heights && region?.size) {
      const gn = region.size, gHalf = span * 0.5, rx = region.x, rz = region.z;
      const gMinX = rx - gHalf + 0.01, gMaxX = rx + gHalf - 0.01, gMinZ = rz - gHalf + 0.01, gMaxZ = rz + gHalf - 0.01;
      const gScale = (gn - 1) / span, gnMax = gn - 2;
      ground = (wx, wz) => {
        const cx = wx < gMinX ? gMinX : (wx > gMaxX ? gMaxX : wx);
        const cz = wz < gMinZ ? gMinZ : (wz > gMaxZ ? gMaxZ : wz);
        const gx = (cx - x0) * gScale, gz = (cz - z0) * gScale;
        let ix = gx | 0, iz = gz | 0;
        if (ix < 0) ix = 0; else if (ix > gnMax) ix = gnMax;
        if (iz < 0) iz = 0; else if (iz > gnMax) iz = gnMax;
        const fx = gx - ix, fz = gz - iz, k = iz * gn + ix;
        return fx + fz <= 1
          ? heights[k] + fx * (heights[k + 1] - heights[k]) + fz * (heights[k + gn] - heights[k])
          : heights[k + gn + 1] + (1 - fx) * (heights[k + gn] - heights[k + gn + 1]) + (1 - fz) * (heights[k + 1] - heights[k + gn + 1]);
      };
    } else {
      ground = groundSample;
    }
    const isTrop = ['tropical', 'subtropical'].includes(activeClimate.climate) || ['tropical', 'subtropical'].includes(region.climate);
    const groveSpringHi = regionalTideEnvelope(region?.lat ?? 0, region?.lon ?? 0).springHighWaterM;
    const groveMinGy = hasMangrove ? Math.max(0.35, groveSpringHi * 0.35) : Math.max(1.55, groveSpringHi + 0.55);
    const groveRimMinGy = Math.max(1.05, groveSpringHi + 0.25);
    const climateTint = activeClimate.foliageTint ?? (isTrop ? [0.78, 1.12, 0.68] : [1.0, 1.0, 1.0]);
    const harbour = port?.center ?? proceduralPack.port?.center ?? proceduralPack.region;
    const out = rootChunks(FOREST_ROOT_CHUNK, { firstChunk: 16384, maxTrees });
    const state = { overflowed: false };
    const visit = (x, z, kind, scale, yaw, seed) => {
      if (state.overflowed) return;
      const proto = forestPack.manifest.prototypes[kind];
      if (!proto) return;
      if (x <= x0 + borderMargin || x >= x0 + span - borderMargin || z <= z0 + borderMargin || z >= z0 + span - borderMargin) return;
      const gy = ground(x, z);
      if (!Number.isFinite(gy) || gy < groveMinGy || gy > 845) return;
      const slope = Math.hypot(ground(x + 2, z) - ground(x - 2, z), ground(x, z + 2) - ground(x, z - 2)) * 0.25;
      const maxGroveSlope = isTrop ? 0.90 : 0.84;
      if (!Number.isFinite(slope) || slope > maxGroveSlope || (gy < 6 && slope > (isTrop ? 0.56 : 0.48))) return;
      // A grove is wild wood: none stands on a farmer's ground, in a town or by a road (steep tropical slopes revert to wild forest).
      if (typeof country?.treesAt === 'function' && country.treesAt(x, z, slope) !== null) return;
      if (port && (port.clearRadius > 0 || port.waterfront?.length > 0)) {
        const envPad = port.hasIndigenousSettlement ? 8.5 : 10;
        if (!portClearanceEnvelope(port, x, z, envPad)) return;
        if (!port.hasIndigenousSettlement && port.clearRadius > 0 && Math.hypot(x - port.center.x, z - port.center.z) < port.clearRadius * 0.38) return;
        if (streetEdgeAt(port.streets, x, z) < PLANT_STREET_GAP_M) return;
      }
      if (waterAt?.(x, z) || cityBlocked?.(x, z)) return;
      const rim = Math.min(4.5, (proto.crownRadius ?? proto.crownRadiusMetres ?? 8.5) * scale * 0.2), rimMinGy = proto.species === 'mangrove' ? 0.08 : groveRimMinGy;
      if (ground(x + rim, z) < rimMinGy || ground(x - rim, z) < rimMinGy || ground(x, z + rim) < rimMinGy || ground(x, z - rim) < rimMinGy) return;
      if (out.count >= maxTrees) { state.overflowed = true; return; }
      const sink = Math.min(1.6, 0.22 + 0.68 * (proto.basalRadius ?? 1.2) * scale * slope);
      const tint = 0.88 + ((seed >>> 8) & 0xffff) / 65536 * 0.24;
      const hueWarm = (((seed >>> 2) & 0xff) / 255 - 0.5) * 0.14;
      const hueOlive = (((seed >>> 18) & 0xff) / 255 - 0.5) * 0.12;
      out.push(x, gy - sink, z, scale, yaw, tint * (1 + hueWarm) * climateTint[0], tint * (1 + hueOlive) * climateTint[1], tint * (1 - hueWarm * 0.8) * climateTint[2], kind, sink, rootIdentityZ, 0);
    };
    return { region, heights, port, plantedFlat: planted, span, size, harbour, out, visit, state };
  };
  const groveSection = (secPack, planted, maxTrees = Infinity) => {
    const key = groveKey(secPack, planted);
    const cachedGrove = cachedFor(secPack._cachedForestGrove, key);
    if (cachedGrove?.roots) return cachedGrove.roots;
    if (!(maxTrees > 0)) return { overflowed: true };
    const ctx = makeGroveContext(secPack, planted, maxTrees);
    const cover = forestGroveCover({ region: { ...ctx.region, span: ctx.span }, heights: ctx.heights, biome: secPack.biome, beaches: secPack.beaches, port: ctx.port, mangrove: hasMangrove, size: ctx.size });
    forestGroveOccupy(cover, ctx.size, { ...ctx.region, span: ctx.span }, ctx.plantedFlat, groveReach);
    forestGroveTrees({ stand, cover, size: ctx.size, region: { ...ctx.region, span: ctx.span }, harbour: ctx.harbour, visit: ctx.visit });
    if (ctx.state.overflowed) return { overflowed: true };
    const roots = ctx.out.finish();
    secPack._cachedForestGrove = { key, owner, roots, count: ctx.out.count };
    return roots;
  };
  const groveSectionAsync = async (secPack, planted, isCancelled, maxTrees = Infinity) => {
    const key = groveKey(secPack, planted);
    const cachedGrove = cachedFor(secPack._cachedForestGrove, key);
    if (cachedGrove?.roots) return cachedGrove.roots;
    if (!(maxTrees > 0)) return { overflowed: true };
    const ctx = makeGroveContext(secPack, planted, maxTrees);
    const cover = await forestGroveCoverAsync(
      { region: { ...ctx.region, span: ctx.span }, heights: ctx.heights, biome: secPack.biome, beaches: secPack.beaches, port: ctx.port, mangrove: hasMangrove, size: ctx.size },
      { isCancelled: () => Boolean(isCancelled?.()), budgetMs: 4.5 }
    );
    if (!cover || isCancelled?.()) return null;
    forestGroveOccupy(cover, ctx.size, { ...ctx.region, span: ctx.span }, ctx.plantedFlat, groveReach);
    const ok = await forestGroveTreesAsync(
      { stand, cover, size: ctx.size, region: { ...ctx.region, span: ctx.span }, harbour: ctx.harbour, visit: ctx.visit },
      { isCancelled: () => Boolean(isCancelled?.()) || ctx.state.overflowed, budgetMs: 4.5 }
    );
    if (ctx.state.overflowed) return { overflowed: true };
    if (!ok || isCancelled?.()) return null;
    const roots = ctx.out.finish();
    secPack._cachedForestGrove = { key, owner, roots, count: ctx.out.count };
    return roots;
  };

  // Every section plants its own trees first, within the planted budget, in the order the sections came; that
  // budget is small. Then the sections are held nearest the player first (`near`, or the coast's centre), each with
  // its grove, as many as the device's roots hold (rootCapacity, js/forest-scenery.js forestRootCapacity): the first
  // that does not fit is let go with every one beyond it, whole, and planted again when it is nearer.
  const sectionPacks = [proceduralPack, ...(Array.isArray(extraSections) ? extraSections : [])];
  const perSecBudget = isMobile ? 2600 : 15000;

  const finishBuild = (plantedOf, plantedTotal, mainGrove, groveList) => {
    const basePort = proceduralPack.port ?? null;
    const baseWaterAt = createInlandWaterSampler(basePort?.country ?? basePort?._resolvedCountry ?? null, { margin: 3.8 });
    const baseCityBlocked = buildCityBlockTester(proceduralPack.city ?? basePort?._resolvedCountry?.plan, 2.6);
    const isBaseClearForTree = (px, pz) => {
      if (baseWaterAt?.(px, pz) || baseCityBlocked?.(px, pz)) return false;
      if (basePort && (basePort.clearRadius > 0 || basePort.waterfront?.length > 0)) {
        const envPad = basePort.hasIndigenousSettlement ? 8.5 : 10;
        if (!portClearanceEnvelope(basePort, px, pz, envPad)) return false;
        if (!basePort.hasIndigenousSettlement && basePort.clearRadius > 0 &&
            Math.hypot(px - basePort.center.x, pz - basePort.center.z) < basePort.clearRadius * 0.38) return false;
        if (streetEdgeAt(basePort.streets, px, pz) < PLANT_STREET_GAP_M) return false;
      }
      return true;
    };

    const coastTrees = rootChunks();
    if (plantedTotal === 0 && !(rootsIn(mainGrove) > 0)) {
      const sources = [
        ...(proceduralPack.vegetation?.scrub || []),
        ...(proceduralPack.vegetation?.upland || []),
      ];
      for (let i = 0; i < sources.length; i += 8) {
        const x = sources[i], z = sources[i + 2];
        if (!isBaseClearForTree(x, z)) continue;
        const legacyScale = sources[i + 3], yaw = sources[i + 4];
        const gy = groundSample(x, z);
        if (!Number.isFinite(gy) || gy < 2.0) continue;
        const sx = (groundSample(x + 1, z) - groundSample(x - 1, z)) * 0.5;
        const sz = (groundSample(x, z + 1) - groundSample(x, z - 1)) * 0.5;
        const slope = Math.hypot(sx, sz);
        if (!Number.isFinite(slope) || slope > 1.08) continue;
        const hash = ((Math.sin(x * 0.071 + z * 0.113 + yaw) * 43758.5453) % 1 + 1) % 1;
        const protoId = Math.min(protoCount - 1, Math.floor(hash * protoCount));
        const scale = Math.max(0.90, Math.min(1.36, 0.72 + legacyScale * 0.085));
        const tint = 0.92 + ((hash * 7.3) % 0.16);
        const basal = forestPack.manifest.prototypes[protoId].basalRadius ?? 1.2;
        const sink = Math.min(1.6, 0.22 + 0.68 * basal * scale * slope);
        coastTrees.push(x, gy - sink, z, scale, yaw, tint, tint, tint, protoId, sink, -2, 0);
      }
    }
    const coconutId = forestPack.manifest.prototypes.findIndex((p) => p.species === 'palm');
    const foreshore = proceduralPack.vegetation?.palms;
    if (coconutId >= 0 && foreshore?.length) {
      const basal = forestPack.manifest.prototypes[coconutId].basalRadius ?? 0.3;
      for (let i = 0; i < foreshore.length && i < FORESHORE_PALMS_MAX * 8; i += 8) {
        const x = foreshore[i], z = foreshore[i + 2], shape = foreshore[i + 5], seaX = -foreshore[i + 6], seaZ = -foreshore[i + 7];
        if (!isBaseClearForTree(x, z)) continue;
        const gy = groundSample(x, z);
        if (!Number.isFinite(gy) || gy < 1.2) continue;
        const fsx = (groundSample(x + 2, z) - groundSample(x - 2, z)) * 0.25;
        const fsz = (groundSample(x, z + 2) - groundSample(x, z - 2)) * 0.25;
        const fSlope = Math.hypot(fsx, fsz);
        if (fSlope > 0.34) continue;
        const { scale, sink: baseSink, yaw } = foreshorePalmPlacement(shape, seaX, seaZ, basal);
        const sink = Math.max(baseSink, 0.22 + 0.68 * basal * scale * fSlope);
        const tint = 0.94 + shape * 0.12;
        coastTrees.push(x, gy - sink, z, scale, yaw, tint, tint, tint, coconutId, sink, -2, 0);
      }
    }
    const coastExtras = coastTrees.finish();

    const sections = [];
    let total = 0, groveTotal = 0, residentPlanted = 0, sectionsReleased = 0, letGo = false;
    const release = (secPack) => {
      sectionsReleased++;
      const cached = secPack._cachedForestGrove;
      if (cached?.roots) secPack._cachedForestGrove = { ...cached, roots: null };
    };
    for (const entry of groveList) {
      const { secPack, index, grove } = entry;
      if (letGo || entry.released) { release(secPack); continue; }
      const planted = plantedOf.get(secPack);
      const own = index === 0 ? coastExtras : [];
      const count = planted.length / 12 + rootsIn(own) + rootsIn(grove);
      if (total + count > rootCapacity) { letGo = true; release(secPack); continue; }
      total += count;
      residentPlanted += planted.length / 12;
      groveTotal += rootsIn(grove);
      const r = secPack.region;
      sections.push({ key: index === 0 ? 'coast' : `${r.x},${r.z}`, region: r, parts: [planted, ...(grove ?? []), ...own].filter((part) => part.length > 0) });
    }
    if (total === 0) {
      sections.push({ key: 'sentinel', parts: [new Float32Array([proceduralPack.region.x, -500, proceduralPack.region.z, 0, 0, 1, 1, 1, 0, 0, -2, 0])] });
      total = 1;
    }
    const kinds = new Uint32Array(protoCount);
    for (const section of sections) for (const part of section.parts) for (let k = 8; k < part.length; k += 12) {
      const kind = part[k] | 0;
      if (kind >= 0 && kind < protoCount) kinds[kind]++;
    }
    let firstRoot = 0;
    const prototypes = forestPack.manifest.prototypes.map((p, id) => {
      const next = { ...p, firstRoot, rootCount: kinds[id] };
      firstRoot += kinds[id];
      return next;
    });
    return {
      ...forestPack,
      roots: null,
      sections,
      maxRootCapacity: effectiveMaxCapacity,
      rootCapacity,
      plantedRoots: residentPlanted,
      groveRoots: groveTotal,
      sectionsResident: sections.length,
      sectionsReleased,
      climateProfile: activeClimate,
      manifest: {
        ...forestPack.manifest,
        rootCount: total,
        prototypes,
      },
    };
  };

  const centre = near && Number.isFinite(near.x) && Number.isFinite(near.z) ? near : proceduralPack.region;
  const distanceTo = (secPack) => {
    const r = secPack.region, half = (r.span ?? 8192) * 0.5;
    return Math.hypot(Math.max(0, Math.abs(centre.x - r.x) - half), Math.max(0, Math.abs(centre.z - r.z) - half));
  };
  const ordered = sectionPacks.map((secPack, index) => ({ secPack, index, distance: distanceTo(secPack) }))
    .sort((a, b) => a.distance - b.distance || a.index - b.index);

  const runSync = () => {
    const plantedOf = new Map();
    let plantedTotal = 0;
    plantedOf.set(proceduralPack, plantSection(proceduralPack, baseMaxRoots));
    plantedTotal += plantedOf.get(proceduralPack).length / 12;
    for (const sec of sectionPacks.slice(1)) {
      const remaining = effectiveMaxCapacity - plantedTotal;
      const planted = remaining < 64 ? new Float32Array(0) : plantSection(sec, Math.min(perSecBudget, remaining));
      plantedOf.set(sec, planted);
      plantedTotal += planted.length / 12;
    }
    const mainPlanted = plantedOf.get(proceduralPack);
    const mainMaxTrees = ordered[0]?.index === 0 ? Math.max(0, rootCapacity - mainPlanted.length / 12) : Infinity;
    const mainGroveRaw = stand ? groveSection(proceduralPack, mainPlanted, mainMaxTrees) : null;
    const mainGrove = mainGroveRaw?.overflowed ? null : mainGroveRaw;
    const groveList = [];
    let estTotal = 0, estLetGo = false;
    for (const { secPack, index } of ordered) {
      if (estLetGo) { groveList.push({ secPack, index, grove: null, released: true }); continue; }
      const planted = plantedOf.get(secPack);
      const countBase = planted.length / 12;
      const roomLeft = rootCapacity - estTotal - countBase;
      if (roomLeft < 0) { estLetGo = true; groveList.push({ secPack, index, grove: null, released: true }); continue; }
      let grove = null;
      if (stand) {
        const known = index === 0 ? null : groveCount(secPack, planted);
        if (known !== null && estTotal + countBase + known > rootCapacity) { estLetGo = true; groveList.push({ secPack, index, grove: null, released: true }); continue; }
        const res = index === 0 ? (mainGroveRaw?.overflowed ? mainGroveRaw : mainGrove) : groveSection(secPack, planted, roomLeft);
        if (res?.overflowed) { estLetGo = true; groveList.push({ secPack, index, grove: null, released: true }); continue; }
        grove = res;
      }
      const c = countBase + rootsIn(grove);
      if (estTotal + c > rootCapacity) { estLetGo = true; groveList.push({ secPack, index, grove: null, released: true }); continue; }
      estTotal += c;
      groveList.push({ secPack, index, grove, released: false });
    }
    return finishBuild(plantedOf, plantedTotal, mainGrove, groveList);
  };

  const runAsync = async (isCancelled = null) => {
    const yieldFrame = () => typeof requestAnimationFrame === 'function'
      ? new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)))
      : Promise.resolve();
    const plantedOf = new Map();
    let plantedTotal = 0;
    const wasBaseCached = Boolean(proceduralPack._cachedForestPlanted);
    plantedOf.set(proceduralPack, plantSection(proceduralPack, baseMaxRoots));
    plantedTotal += plantedOf.get(proceduralPack).length / 12;
    if (!wasBaseCached) await yieldFrame();
    if (isCancelled?.()) return null;
    for (const sec of sectionPacks.slice(1)) {
      const remaining = effectiveMaxCapacity - plantedTotal;
      const wasCached = Boolean(sec._cachedForestPlanted);
      const planted = remaining < 64 ? new Float32Array(0) : plantSection(sec, Math.min(perSecBudget, remaining));
      plantedOf.set(sec, planted);
      plantedTotal += planted.length / 12;
      if (!wasCached && planted.length > 0) await yieldFrame();
      if (isCancelled?.()) return null;
    }
    const mainPlanted = plantedOf.get(proceduralPack);
    const mainMaxTrees = ordered[0]?.index === 0 ? Math.max(0, rootCapacity - mainPlanted.length / 12) : Infinity;
    const mainGroveRaw = stand ? await groveSectionAsync(proceduralPack, mainPlanted, isCancelled, mainMaxTrees) : null;
    if (isCancelled?.()) return null;
    const mainGrove = mainGroveRaw?.overflowed ? null : mainGroveRaw;
    const groveList = [];
    let estTotal = 0, estLetGo = false;
    for (const { secPack, index } of ordered) {
      if (estLetGo) { groveList.push({ secPack, index, grove: null, released: true }); continue; }
      const planted = plantedOf.get(secPack);
      const countBase = planted.length / 12;
      const roomLeft = rootCapacity - estTotal - countBase;
      if (roomLeft < 0) { estLetGo = true; groveList.push({ secPack, index, grove: null, released: true }); continue; }
      let grove = null;
      if (stand) {
        const known = index === 0 ? null : groveCount(secPack, planted);
        if (known !== null && estTotal + countBase + known > rootCapacity) { estLetGo = true; groveList.push({ secPack, index, grove: null, released: true }); continue; }
        const res = index === 0 ? (mainGroveRaw?.overflowed ? mainGroveRaw : mainGrove) : await groveSectionAsync(secPack, planted, isCancelled, roomLeft);
        if (isCancelled?.()) return null;
        if (res?.overflowed) { estLetGo = true; groveList.push({ secPack, index, grove: null, released: true }); continue; }
        grove = res;
      }
      const c = countBase + rootsIn(grove);
      if (estTotal + c > rootCapacity) { estLetGo = true; groveList.push({ secPack, index, grove: null, released: true }); continue; }
      estTotal += c;
      groveList.push({ secPack, index, grove, released: false });
    }
    return finishBuild(plantedOf, plantedTotal, mainGrove, groveList);
  };

  return { runSync, runAsync };
}

export function retargetForestPackToProcedural(
  forestPack,
  proceduralPack,
  groundSample = (x, z) => terrainSurfaceSample(proceduralPack.heights, x, z, proceduralPack.region),
  options = {}
) {
  return createForestRetargeter(forestPack, proceduralPack, groundSample, options).runSync();
}

export async function retargetForestPackToProceduralAsync(
  forestPack,
  proceduralPack,
  groundSample = (x, z) => terrainSurfaceSample(proceduralPack.heights, x, z, proceduralPack.region),
  options = {},
  isCancelled = null
) {
  return createForestRetargeter(forestPack, proceduralPack, groundSample, options).runAsync(isCancelled);
}

// Ground cover is resident within this range of the camera, and leaves it a little further out.
const GROUND_RESIDENT_M = 1200;
const GROUND_RESIDENT_RELEASE = 1.15;
const GROUND_RESIDENCY_MOVE_M = 16;
const GROUND_PATCHES_PER_FRAME = 24;
// What stands no higher than this above the ground beneath it stands on the ground (CONTINUUM_GROUNDED); higher, it
// stands on a quay, a pier or a deck.
const GROUND_STANDING_M = 0.75;

// Unmistakable European medieval shop/tavern/bakery/store prefixes generated by the pre-baked C&C board program.
// Preserved verbatim on European & Macaronesian ports, and localized deterministically on non-European 1550 world ports.
const TERRAIN_EUROPEAN_PORT_WORK_RE = /^(?:bottega|merceria|taverna|osteria|locanda|albergo|forno|il\s+pane|la\s+bilancia|magazzino|granaio|fucina|tienda|taberna|posada|mes[oó]n|venta|horno|el\s+pan|la\s+balanza|almac[eé]n|granero|loja|estalagem|albergaria|venda|o\s+p[aã]o|a\s+balan[cç]a|armaz[eé]m|celeiro|mercerie|boutique|boulangerie|taverne|auberge|magasin|grenier|la\s+balance|le\s+pain|b[äa]ckerei|b[äa]cker|schenke|gasthaus|krug|laden|kr[äa]mer|speicher|kornhaus|bakkerij|herberg|winkel|pakhuis)\b/i;

const TERRAIN_EUROPEAN_PORTS_RE = /(?:^|[^a-z])(?:lisbon|lisboa|porto|set[uú]bal|seville|sevilla|c[aá]diz|sanl[uú]car|huelva|palos|coru[nñ]a|venice|venezia|genoa|genova|naples|antwerp|bruges|bordeaux|la-rochelle|nantes|rouen|bristol|london|l[uü]beck|hamburg|danzig|bergen|ragusa|funchal|madeira|angra|azores|las-palmas|tenerife|canar)/i;

const TERRAIN_PORT_WORKS_CATALOG = Object.freeze({
  hormuz: Object.freeze({
    shops: Object.freeze([
      'Qaysariya Bazaar',
      'Caravanserai of the Pearl Brokers',
      'Hormuz Spice Custom-House',
      'Factoria Real de Ormuz',
      'House of the Shiraz Silk Factors',
      'Bazaar of the Bahrain Pearl Divers',
      'Suq of the Muscat Horse Traders',
      'Saray of the Gujarati Shroffs',
      'Timcheh of the Basra Date Merchants',
      'Dallal House of the Indigo Weighers',
      'Bandar Jarun Cloth Exchange',
      'Godown of the Malabar Pepper Factors',
    ]),
    taverns: Object.freeze([
      'Qahwah-Khana of the Quay',
      'Caravanserai of the Strait',
      'Ribât of the Nakhudas',
      'Tea-House of the Pearl Gate',
      'Khan of the Gulf Pilots',
      'Sherbet-Khana of the Old Souk',
    ]),
    stores: Object.freeze([
      'Hormuz Royal Cistern & Granary',
      'Tandoor-Khana of the Harbour Quarter',
      'Biscuit & Date Store of Jarun',
      'Salt-Fish & Rice Godown of the Quay',
      'Caravanserai Provision Vault',
      'Qishm Grain & Water Depot',
    ]),
    keepers: Object.freeze([
      'Mirza Bahram Shirazi',
      'Khwaja Mansur al-Hurmuzi',
      'Nakhuda Sulayman al-Bahrani',
      'Hajji Yusuf al-Basri',
      'Shaykh Rashid al-Omani',
      'Ustad Farhad Tabrizi',
      'Bibi Pari of Jarun',
      'Diogo Fernandes da Feitoria',
      'Khwaja Hasan Kazeruni',
      'Mulla Dawud al-Qishmi',
      'Nakhuda Ahmad al-Suhari',
      'Jamshid al-Khorramshahri',
    ]),
    quarters: Object.freeze(['Quay Quarter', 'Pearl Gate', 'Old Souk', 'Upper Bazaar', 'East Wharf', 'Strait Lane']),
  }),
  algiers: Object.freeze({
    shops: Object.freeze([
      'Souk el-Attarine',
      'Funduq of the Coral Merchants',
      'Qaysariya of the Bab el-Bahr',
      'Souk of the Andalusian Silk Weavers',
      'Dar el-Bahr Prize Exchange',
      'Khan of the Kabyle Oil Factors',
      'Souk el-Haddadin (Armourers’ Alley)',
      'Funduq of the Wax & Hide Brokers',
      'Bazaar of the Tlemcen Clothiers',
      'Merchant House of the Casbah Quay',
      'Suq al-Malahin (Salt & Grain Weighers)',
      'Funduq of the Levant Traders',
    ]),
    taverns: Object.freeze([
      'Qahwah of the Bab el-Bahr',
      'Funduq of the Sea-Captains',
      'Khan of the Raïs & Pilots',
      'Moorish Tea-House of the Mole',
      'Caravanserai of the Barbary Quay',
      'Hostelry of the Andalusian Quarter',
    ]),
    stores: Object.freeze([
      'Dar el-Khubz (Harbour Bakehouse)',
      'Beylik Granary of Al-Jaza’ir',
      'Olive-Oil & Biscuit Vault of the Mole',
      'Mitidja Wheat Store',
      'Provision House of the Casbah Quay',
      'Naval Rusk & Water Cistern',
    ]),
    keepers: Object.freeze([
      'Raïs Murad al-Jaza’iri',
      'Sidi Tariq al-Andalusi',
      'Hajj Brahim ibn Yusuf',
      'Usta Karim al-Tlemceni',
      'Lalla Aisha al-Qasbawi',
      'Mustafa al-Bahri',
      'Youssef ben Ali',
      'Qasim al-Mursi',
      'Hamza al-Kabyli',
      'Idris al-Wahrani',
    ]),
    quarters: Object.freeze(['Bab el-Bahr', 'Lower Casbah', 'Mole Quarter', 'Andalusian Row', 'Old Souk', 'Harbour Gate']),
  }),
  alexandria: Object.freeze({
    shops: Object.freeze([
      'Wakala of the Spice Merchants',
      'Khan al-Sharqiya (Eastern Harbour Exchange)',
      'Souk al-Attarin of Alexandria',
      'Funduq of the Red Sea Factors',
      'Qaysariya of the Delta Linen Brokers',
      'Wakala of the Maghrebi Clothiers',
      'Diwan of the Pepper Weighers',
      'Khan of the Rosetta Rice Factors',
      'Bazaar of Syrian Glass & Silk',
      'Wakala of the Cairo Sugar Merchants',
      'Custom-House of the Pharos Mole',
      'Souk al-Nahhasin (Coppersmiths’ Row)',
    ]),
    taverns: Object.freeze([
      'Qahwah of the Eastern Harbour',
      'Wakala of the Sea-Pilots',
      'Khan al-Bahri (Seafarers’ Hostelry)',
      'Sherbet-House of the Qaitbay Quay',
      'Caravanserai of the Rosetta Gate',
      'Tea-Room of the Galley Basin',
    ]),
    stores: Object.freeze([
      'Shuna (Imperial Grain Store) of Alexandria',
      'Forn al-Mina (Harbour Bakehouse)',
      'Delta Wheat & Lentil Granary',
      'Sea-Biscuit Vault of the Arsenal',
      'Nile Cistern & Provision Store',
      'Khan of Salted Mullet & Oil',
    ]),
    keepers: Object.freeze([
      'Shaykh Ibrahim al-Iskandarani',
      'Muallim Faraj al-Qahiri',
      'Hajj Mansur al-Rashidi',
      'Khwaja Salih al-Dimashqi',
      'Sitt Zaynab al-Misriyya',
      'Ustad Hasan al-Bahri',
      'Qasim al-Suezawi',
      'Yusuf ibn Dawud',
      'Mahmud al-Fayyumi',
      'Sulayman al-Tantawi',
    ]),
    quarters: Object.freeze(['Eastern Harbour', 'Pharos Mole', 'Rosetta Gate', 'Old Wakala', 'Attarin Row', 'Sea Wall']),
  }),
  istanbul: Object.freeze({
    shops: Object.freeze([
      'Balkapanı Merchant Han',
      'Bedesten of the Golden Horn',
      'Mısır Çarşısı (Spice Bazaar)',
      'Kürkçü Han (Fur & Silk Exchange)',
      'Galata Custom-House & Brokers’ Row',
      'Tahtakale Cloth & Indigo Han',
      'Yağkapanı (Oil & Provision Exchange)',
      'Unkapanı Grain & Flour Factors',
      'Çuhacı Han (Broadcloth Merchants)',
      'Eminönü Wharf Weigh-House',
      'Bursa Silk Depot of the Quay',
      'Kalafat Yeri Chandlery',
    ]),
    taverns: Object.freeze([
      'Kahvehane of Tahtakale',
      'Kervansaray of the Golden Horn',
      'Meyhane of Galata Quay',
      'Han of the Black Sea Captains',
      'Boza-House of Eminönü',
      'Hostelry of the Kadırga Oarsmen',
    ]),
    stores: Object.freeze([
      'Unkapanı Imperial Granary',
      'Peksamet Fırını (Naval Biscuit Bakery)',
      'Kasımpaşa Fleet Provision Vault',
      'Eminönü Flour & Olive-Oil Store',
      'Golden Horn Salt-Fish & Grain Depot',
      'Tersane Ship-Bread Bakehouse',
    ]),
    keepers: Object.freeze([
      'Hacı Mehmed Efendi',
      'Usta Kemal Galatalı',
      'Çelebi Sinan Bey',
      'Kaptan İskender Reis',
      'Yusuf Ağa of Eminönü',
      'Hatice Hanım of Balat',
      'Hüseyin Efendi',
      'Murad Çelebi',
      'Nikolaos of Galata',
      'Baruch al-Qustantini',
    ]),
    quarters: Object.freeze(['Eminönü', 'Tahtakale', 'Galata Quay', 'Unkapanı', 'Balat Wharf', 'Golden Horn']),
  }),
  kilwa: Object.freeze({
    shops: Object.freeze([
      'Coral-Stone Dhow House of Kilwa',
      'Soko la Dhahabu (Sofala Gold Exchange)',
      'Ivory & Mangrove-Pole Custom-House',
      'Godown of the Cambay Cloth Brokers',
      'Merchant Court of Husuni',
      'Dhow-Factors’ House of the Reef',
      'Bazaar of the Omani Monsoon Traders',
      'Bead & Copper-Ingot Weigh-House',
      'Swahili Timber & Coir Rope Yard',
      'House of the Kilwa Shipwrights',
    ]),
    taverns: Object.freeze([
      'Baraza of the Nakhodas',
      'Coral-Stone Hostelry of the Quay',
      'Palm-Wine & Spice Court of Kisiwani',
      'Guest-House of the Monsoon Pilots',
      'Banda of the Dhow Crews',
    ]),
    stores: Object.freeze([
      'Millet & Rice Store of Kisiwani',
      'Coral-Lime Provision Cistern',
      'Dried-Fish & Coconut Vault',
      'Soko Bakehouse of Kilwa',
      'Monsoon Victualling Godown',
    ]),
    keepers: Object.freeze([
      'Mwalimu Suleiman al-Kilwawi',
      'Nahodha Hasan bin Ali',
      'Bwana Juma wa Kisiwani',
      'Mwana Fatuma binti Said',
      'Sheikh Yusuf al-Shirazi',
      'Fundi Bakari wa Kilwa',
      'Tajiri Omar bin Rashid',
      'Madi wa Sofala',
    ]),
    quarters: Object.freeze(['Kisiwani Quay', 'Husuni Road', 'Reef Channel', 'Old Soko', 'Coral Terrace']),
  }),
  mombasa: Object.freeze({
    shops: Object.freeze([
      'Coral-Stone Dhow House of Mvita',
      'Soko of the Old Harbour',
      'Ivory & Ambergris Exchange of Mvita',
      'Monsoon Cloth Godown of Mandhry',
      'Merchant Court of the Nyali Channel',
      'Dhow-Chandlery of Fort Point',
      'Bazaar of Gujarati & Omani Factors',
      'Mangrove-Timber & Pitch Store',
      'House of the Malindi Pilots',
      'Spice & Sesame Weigh-House',
    ]),
    taverns: Object.freeze([
      'Baraza of the Old Harbour',
      'Hostelry of the Monsoon Captains',
      'Coffee & Cardamom Court of Mvita',
      'Banda of the Swahili Seamen',
      'Guest-House of the Nyali Crossing',
    ]),
    stores: Object.freeze([
      'Mvita Coral-Stone Granary',
      'Harbour Flatbread & Millet Oven',
      'Cask-Water & Provision Cistern',
      'Salted-Kingfish & Rice Godown',
      'Old Harbour Victualling Store',
    ]),
    keepers: Object.freeze([
      'Nahodha Ali bin Khamis',
      'Bwana Musa wa Mvita',
      'Sheikh Rashid al-Mandhry',
      'Mwana Halima binti Juma',
      'Fundi Salim wa Mombasa',
      'Tajiri Ibrahim bin Nasir',
      'Mwalimu Hamisi',
      'Ustadh Said wa Nyali',
    ]),
    quarters: Object.freeze(['Old Harbour', 'Mandhry Quarter', 'Nyali Shore', 'Mvita Soko', 'Coral Point']),
  }),
  calicut: Object.freeze({
    shops: Object.freeze([
      'Zamorin’s Pepper Custom-House',
      'Malabar Spice Godown of Beypore',
      'Pandikasala (Quay Warehouse) of Kozhikode',
      'Cardamom & Ginger Guild-House',
      'Mappila Merchant Court of Kuttichira',
      'Chettiar Bullion & Silk Exchange',
      'Coir-Rope & Teak Chandlery',
      'Bazaar of the Calicut Calico Weavers',
      'Gujarati Factors’ Godown',
      'Sandalwood & Clove Weigh-House',
    ]),
    taverns: Object.freeze([
      'Choultry of the Monsoon Mariners',
      'Toddy & Spice-Tea House of the Quay',
      'Kuttichira Pilots’ Rest-House',
      'Hostelry of the Beypore Shipwrights',
      'Travellers’ Mandapam of Calicut',
    ]),
    stores: Object.freeze([
      'Kozhikode Rice & Jaggery Granary',
      'Malabar Provision Pandikasala',
      'Dried-Fish & Coconut-Oil Store',
      'Harbour Flatbread & Biscuit Oven',
      'Fresh-Water & Victuals Godown',
    ]),
    keepers: Object.freeze([
      'Kunjali Marakkar of Kuttichira',
      'Shahbandar Koyamu',
      'Subramanian Chettiar',
      'Koran Nair of Kozhikode',
      'Bibi Aminah Mappila',
      'Damodaran Panikkar',
      'Hajji Ahmad al-Malabari',
      'Madhavan Menon',
    ]),
    quarters: Object.freeze(['Kuttichira', 'Spice Quay', 'Beypore Strand', 'Valiyangadi', 'South Beach']),
  }),
  goa: Object.freeze({
    shops: Object.freeze([
      'Rua Direita Spice & Jewel Bazaar',
      'Alfândega Custom-House of Goa',
      'Konkani Silk & Muslin Godown',
      'Feitoria dos Mercadores da Índia',
      'Saraswat Shroff & Bullion House',
      'Mandovi Pepper & Cinnamon Warehouse',
      'Ormuz Horse-Factors’ Court',
      'Bazaar of the Cambay Clothiers',
      'Casa dos Armadores de Goa',
      'Goa Teak & Coir-Cable Chandlery',
    ]),
    taverns: Object.freeze([
      'Hostelry of the Mandovi Quay',
      'Konkani Toddy & Feni House of Pangim',
      'Caravanserai of the Spice-Fleet Hands',
      'Pilots’ House of the Carreira da Índia',
      'Rest-House of the Ribeira Grande',
    ]),
    stores: Object.freeze([
      'Mandovi Rice & Ship-Biscuit Bakery',
      'Goa Royal Grain & Water Depot',
      'Salted-Fish & Spice Provision Godown',
      'Ribeira Victualling Store of Goa',
      'Pangim Cask & Rusk Vault',
    ]),
    keepers: Object.freeze([
      'Rama Kamat of Pangim',
      'Narayana Shenoy',
      'Gaspar Correia da Ribeira',
      'Krishna Naik of Goa',
      'Khwaja Ismail Bijapuri',
      'Dona Inês de Albuquerque',
      'Bento Vaz Armador',
      'Vithoba Pai',
    ]),
    quarters: Object.freeze(['Rua Direita', 'Mandovi Quay', 'Pangim Strand', 'Ribeira Grande', 'Bazaar Gate']),
  }),
  malacca: Object.freeze({
    shops: Object.freeze([
      'Kampung Kling Spice Godown',
      'Bandar Melaka Monsoon Exchange',
      'Fujian Silk & Porcelain Kongsi',
      'Feitoria das Especiarias de Malaca',
      'Banda Nutmeg & Clove Warehouse',
      'Gujarati Cloth & Indigo Godown',
      'Javanese Rice & Teak Factors’ House',
      'Tin-Ingot Weigh-House of the Quay',
      'Shahbandar’s Custom-House',
      'Bazaar of the Melaka River Bridge',
    ]),
    taverns: Object.freeze([
      'Kedai Kopi & Arrack House of Upeh',
      'Hostelry of the Monsoon Nakhodas',
      'Balai of the Strait Pilots',
      'Tea-House of Kampung Cina',
      'Seafarers’ Rest of Bandar Melaka',
    ]),
    stores: Object.freeze([
      'Melaka Rice & Sago Granary',
      'Provision Godown of the River Mouth',
      'Salted-Fish & Tamarind Store',
      'Ship-Biscuit Bakehouse of the Quay',
      'Fortaleza Victualling & Water Vault',
    ]),
    keepers: Object.freeze([
      'Nakhoda Hang Iskandar',
      'Nina Chatu of Kampung Kling',
      'Towkay Lim Wei-Cheng',
      'Datuk Bendahara Mahmud',
      'Siti Aminah of Upeh',
      'Raja Mudeliar',
      'Simão Botelho da Feitoria',
      'Ki Agung Demak',
    ]),
    quarters: Object.freeze(['Kampung Kling', 'Upeh Wharf', 'Kampung Cina', 'River Bridge', 'Bandar Quay']),
  }),
  macau: Object.freeze({
    shops: Object.freeze([
      'Canton Silk Hong of Macau',
      'Feitoria da Seda e Prata',
      'Fujian Porcelain & Lacquer Godown',
      'Nam Van Wharf Merchant Hong',
      'Guangdong Musk & Camphor House',
      'Casa do Trato do Japão',
      'Pearl River Tea & Brocade Exchange',
      'Bazaar of the Inner Harbour',
      'Silver-Assay & Bullion Hong',
      'Macau Sampan & Rigging Chandlery',
    ]),
    taverns: Object.freeze([
      'Tea-House of the Inner Harbour',
      'Nanban Pilots’ Hostelry',
      'Guangdong Noodle & Wine House',
      'Seamen’s Hall of the A-Ma Quay',
      'Guest-House of Praia Grande',
    ]),
    stores: Object.freeze([
      'Pearl River Rice & Grain Granary',
      'Inner Harbour Provision Godown',
      'Ship-Biscuit & Dried-Fish Store',
      'Victualling Store of Macau',
      'Tea & Fresh-Water Depot of Nam Van',
    ]),
    keepers: Object.freeze([
      'Chen Guang-Fu of Xiangshan',
      'Lin Ming-De',
      'Leonel de Sousa',
      'Huang Shi-Jie',
      'Mei-Ling of Porto Interior',
      'Zheng Bo-Ren',
      'Duarte da Silva',
      'Wu Tian-Bao',
    ]),
    quarters: Object.freeze(['Porto Interior', 'Nam Van', 'A-Ma Quay', 'Praia Grande', 'Bazaar Lane']),
  }),
  nagasaki: Object.freeze({
    shops: Object.freeze([
      'Nagasaki Silk & Silver Tonya',
      'Nanban Merchant House of Ōmura Quay',
      'Kyushu Lacquer & Sword-Steel Shop',
      'Machiya of the Chinese Silk Brokers',
      'Hakata Camphor & Copper Exchange',
      'Sakai Bullion & Porcelain Hong',
      'Nagasaki Timber & Hemp-Rope Chandlery',
      'Tea & Ceramic Warehouse of the Bay',
      'Kura (Plaster-Walled Vault) of the Quay',
      'Kyushu Sulphur & Iron Factor’s House',
    ]),
    taverns: Object.freeze([
      'Chaya (Tea-House) of Nagasaki Bay',
      'Hatago (Wayfarers’ Inn) of the Quay',
      'Sake-Ya of the Harbour Steps',
      'Nanban Mariners’ Lodging',
      'Harbour Inn of the Fishing Cove',
    ]),
    stores: Object.freeze([
      'Kome-Gura (Harbour Rice Granary)',
      'Nagasaki Ship-Provisions Kura',
      'Dried-Bonito & Miso Victualling Store',
      'Kyushu Sea-Biscuit & Water Depot',
      'Ōmura Wharf Grain Vault',
    ]),
    keepers: Object.freeze([
      'Takagi Sōemon',
      'Gotō Sōin',
      'Suetsugu Kōzen',
      'Machida Gorōbei',
      'O-Kiku of the Quay',
      'Shimai Sōshitsu',
      'Kamiya Sōtan',
      'Takaoka Jinzaemon',
    ]),
    quarters: Object.freeze(['Ōmura Quay', 'Harbour Steps', 'Machiya Row', 'Inner Cove', 'South Wharf']),
  }),
  goree: Object.freeze({
    shops: Object.freeze([
      'Gorée Gum-Arabic & Hide Factoría',
      'Lebou Ivory & Wax Exchange',
      'Feitoria da Ilha de Palma',
      'Senegambia Salt & Cotton-Cloth House',
      'Cayor Beeswax & Ambergris Depot',
      'Lançado Merchant Court of the Cove',
      'Pirogue-Builders’ & Rope Chandlery',
      'Cap-Vert Copper & Coral Weigh-House',
    ]),
    taverns: Object.freeze([
      'Palm-Wine Court of the Cove',
      'Hostelry of the Cap-Vert Pilots',
      'Seamen’s House of Ilha de Palma',
      'Banda of the Senegambia Mariners',
    ]),
    stores: Object.freeze([
      'Millet & Sorghum Granary of Gorée',
      'Dried-Fish & Water Cistern of the Cove',
      'Provision Store of Ilha de Palma',
      'Ship-Biscuit & Salt-Beef Depot',
    ]),
    keepers: Object.freeze([
      'Ndiaye Diop of Cayor',
      'Mamadou Fall',
      'Aminata Seck',
      'Diogo Gomes Lançado',
      'Biram Sarr',
      'Kumba Ndiaye',
      'Vasco Fernandes de Cabo Verde',
      'Modou Gueye',
    ]),
    quarters: Object.freeze(['East Cove', 'Palma Strand', 'Basalt Cliff', 'Lower Landing']),
  }),
  elmina: Object.freeze({
    shops: Object.freeze([
      'Casa da Mina Gold-Dust Exchange',
      'Edina Brass-Manilla & Cloth Market',
      'Akan Gold-Weights & Ivory Court',
      'Feitoria de São Jorge da Mina',
      'Benya Lagoon Salt & Pepper House',
      'Guinea Cloth & Bead Factor’s Store',
      'Canoe-Men’s Rigging & Oar Chandlery',
      'Gold Coast Custom & Weigh-House',
    ]),
    taverns: Object.freeze([
      'Palm-Wine Compound of Edina',
      'Hostelry of the Mina Mariners',
      'Benya Wharf Pilots’ House',
      'Seafarers’ Rest of São Jorge',
    ]),
    stores: Object.freeze([
      'Edina Yam & Millet Provision Store',
      'Castle Water-Cistern & Biscuit Vault',
      'Benya Smoked-Fish & Palm-Oil Depot',
      'Victualling Store of São Jorge da Mina',
    ]),
    keepers: Object.freeze([
      'Nana Kwamina Ansah',
      'Kofi Mensah of Edina',
      'Abena Boateng',
      'Yaw Osei',
      'Pêro da Costa da Mina',
      'Kwadwo Appiah',
      'Efua Bentsi',
      'Afonso de Azambuja',
    ]),
    quarters: Object.freeze(['Benya Lagoon', 'Edina Point', 'Castle Quay', 'Old Market']),
  }),
  'cape-verde': Object.freeze({
    shops: Object.freeze([
      'Feitoria de Cabo Verde',
      'Armazém de Panos e Sal da Ribeira',
      'Casa dos Contratadores da Guiné',
      'Armazém de Couros e Cera',
      'Balança Real da Ribeira Grande',
      'Casa de Algodão e Índigo da Ilha',
    ]),
    taverns: Object.freeze([
      'Estalagem da Carreira da Guiné',
      'Casa dos Pilotos da Ribeira',
      'Pousada do Cais de Santiago',
    ]),
    stores: Object.freeze([
      'Forno de Biscoito da Aguada',
      'Celeiro de Milho e Sal da Ribeira',
      'Armazém de Mantimentos do Porto',
    ]),
    keepers: null,
    quarters: Object.freeze(['Ribeira', 'Cais Velho', 'Pelourinho', 'Aguada']),
  }),
  caribbean: Object.freeze({
    shops: Object.freeze([
      'Factoría Real del Puerto',
      'Almacén de Azúcar y Cueros',
      'Bodega de la Flota de Indias',
      'Lonja de Perlas y Añil',
      'Casa de Jarcia y Lona del Muelle',
      'Casa de Mercaderes de la Plaza',
      'Almacén de Caoba y Brea',
      'Depósito de Tabaco y Gengibre',
    ]),
    taverns: Object.freeze([
      'Posada de los Pilotos de Indias',
      'Mesón del Muelle Real',
      'Fonda de los Mareantes del Caribe',
      'Casa de la Carrera de Indias',
    ]),
    stores: Object.freeze([
      'Horno de Bizcocho de la Flota',
      'Almacén de Casabe y Tasajo',
      'Depósito de Agua y Bastimentos',
      'Pósito de Maíz del Puerto',
    ]),
    keepers: null,
    quarters: Object.freeze(['Muelle Real', 'Plaza de Armas', 'La Ribera', 'Puerto Viejo']),
  }),
  'new-spain': Object.freeze({
    shops: Object.freeze([
      'Almacén de Plata y Grana Cochinilla',
      'Factoría Real de Nueva España',
      'Bodega de Cacao y Palo de Tinte',
      'Casa de Mercaderes del Muelle',
      'Lonja de los Arrieros de México',
      'Almacén de Jarcia y Alquitrán',
      'Depósito de Cueros y Zarzaparrilla',
    ]),
    taverns: Object.freeze([
      'Posada de los Pilotos de Nueva España',
      'Mesón del Camino Real',
      'Fonda de los Mareantes del Muelle',
      'Casa de Descanso de la Flota',
    ]),
    stores: Object.freeze([
      'Horno de Bizcocho de la Flota',
      'Pósito de Maíz y Frijol',
      'Almacén de Tasajo y Aguada',
      'Bodega de Bastimentos del Puerto',
    ]),
    keepers: null,
    quarters: Object.freeze(['Muelle', 'Camino Real', 'La Playa', 'Plaza Mayor']),
  }),
  peru: Object.freeze({
    shops: Object.freeze([
      'Almacén de Plata del Callao',
      'Factoría Real de la Mar del Sur',
      'Bodega de Mercurio y Paños de Quito',
      'Casa de Mercaderes de Lima',
      'Depósito de Brea y Jarcia del Pacífico',
      'Lonja de los Navieros del Callao',
    ]),
    taverns: Object.freeze([
      'Posada de los Pilotos del Callao',
      'Mesón de la Mar del Sur',
      'Fonda de los Mareantes del Muelle',
    ]),
    stores: Object.freeze([
      'Pósito de Trigo y Maíz del Callao',
      'Horno de Bizcocho de la Armada',
      'Almacén de Charqui y Bastimentos',
    ]),
    keepers: null,
    quarters: Object.freeze(['Muelle del Callao', 'Camino de Lima', 'La Punta', 'Plaza del Puerto']),
  }),
  brazil: Object.freeze({
    shops: Object.freeze([
      'Trapiche do Açúcar da Baía',
      'Feitoria do Pau-Brasil',
      'Armazém dos Senhores de Engenho',
      'Casa dos Mercadores da Ribeira',
      'Depósito de Algodão e Breu do Porto',
      'Balança Real do Açúcar',
    ]),
    taverns: Object.freeze([
      'Estalagem dos Mareantes da Baía',
      'Pousada do Cais do Açúcar',
      'Casa dos Pilotos do Atlântico',
    ]),
    stores: Object.freeze([
      'Casa da Farinha de Mandioca',
      'Forno de Biscoito da Armada',
      'Armazém de Carne-Seca e Aguada',
    ]),
    keepers: null,
    quarters: Object.freeze(['Cidade Baixa', 'Cais do Trapiche', 'Ribeira', 'Praia Grande']),
  }),
});

function terrainHashPortWork(text) {
  const s = String(text ?? '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  }
  return h >>> 0;
}

export function terrainPortWorksProfileFor({ region = null, port = null, seat = '' } = {}) {
  const key = [port?.id, port?.regionId, region?.id, region?.name, port?.name, seat]
    .filter(Boolean)
    .map((v) => String(v))
    .join(' ')
    .toLowerCase();
  // Preserve every European & Macaronesian port untouched.
  if (key && TERRAIN_EUROPEAN_PORTS_RE.test(key)) return null;
  if (/hormuz|ormuz|jarun|muscat|aden|jeddah|basra|bandar/.test(key)) return 'hormuz';
  if (/algiers|al-jaza|tunis|oran|tangier|ceuta|sal[eé]|tripoli|maghreb|barbary/.test(key)) return 'algiers';
  if (/alexandria|iskandariyya|cairo|rosetta|damietta|beirut/.test(key)) return 'alexandria';
  if (/istanbul|konstantiniyye|constantinople|galata|izmir|smyrna|rhodes/.test(key)) return 'istanbul';
  if (/kilwa|sofala/.test(key)) return 'kilwa';
  if (/mombasa|mvita|malindi|zanzibar|mogadishu/.test(key)) return 'mombasa';
  if (/calicut|kozhikode|cochin|kochi|diu|surat|cambay|khambhat|malabar/.test(key)) return 'calicut';
  if (/(?:^|[^a-z])goa(?:$|[^a-z])|pangim|panaji|velha goa/.test(key)) return 'goa';
  if (/malacca|melaka|malaca|aceh|banten|batavia|ternate|tidore|manila/.test(key)) return 'malacca';
  if (/macau|macao|canton|guangzhou|quanzhou|ningbo|fuzhou/.test(key)) return 'macau';
  if (/nagasaki|hirado|sakai|hakata|kyushu|kyoto|edo/.test(key)) return 'nagasaki';
  if (/gor[eé]e|ilha de palma|dakar|senegal|cayor/.test(key)) return 'goree';
  if (/elmina|s[aã]o jorge da mina|edina|benya|accra|guinea|luanda/.test(key)) return 'elmina';
  if (/ribeira-grande|ribeira grande|cabo-verde|cape-verde/.test(key)) return 'cape-verde';
  if (/callao|lima/.test(key)) return 'peru';
  if (/veracruz|buitr[oó]n|campeche|acapulco/.test(key)) return 'new-spain';
  if (/salvador|bahia|olinda|recife|s[aã]o-vicente|sao-vicente|s[aã]o vicente|rio-de-janeiro|rio de janeiro/.test(key)) return 'brazil';
  if (/havana|habana|santo-domingo|santo domingo|san-juan|san juan|cartagena|nombre-de-dios|nombre de dios|panama|santa-marta|santa marta|cuman[aá]|coro|santiago-de-cuba|santiago de cuba|trujillo|portobelo|(?:^|[^a-z])saba(?:$|[^a-z])/.test(key)) return 'caribbean';
  const lat = Number(region?.latitude ?? port?.latitude ?? port?.lat);
  const lon = Number(region?.longitude ?? port?.longitude ?? port?.lon);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    if (lon >= 123 && lat >= 26 && lat <= 45) return 'nagasaki';
    if (lon >= 106 && lon < 123 && lat >= 16 && lat <= 32) return 'macau';
    if (lon >= 92 && lon < 130 && lat >= -12 && lat < 17) return 'malacca';
    if (lon >= 66 && lon < 92 && lat >= 4 && lat <= 28) return 'calicut';
    if (lon >= 42 && lon < 66 && lat >= 10 && lat <= 32) return 'hormuz';
    if (lon >= 25 && lon < 42 && lat >= 36 && lat <= 44) return 'istanbul';
    if (lon >= 24 && lon < 37 && lat >= 28 && lat < 36) return 'alexandria';
    if (lon >= -10 && lon < 24 && lat >= 24 && lat <= 35.5) return 'algiers';
    if (lon >= 34 && lon < 52 && lat >= -20 && lat <= 12) return lat < -6 ? 'kilwa' : 'mombasa';
    if (lon >= -20 && lon < 16 && lat >= -16 && lat <= 18) return lon < -10 ? 'goree' : 'elmina';
    if (lon >= -84 && lon <= -68 && lat >= -20 && lat <= 0) return 'peru';
    if (lon >= -52 && lon <= -33 && lat >= -26 && lat <= 6) return 'brazil';
    if (lon >= -106 && lon <= -88 && lat >= 14 && lat <= 26) return 'new-spain';
    if (lon >= -88 && lon <= -58 && lat >= 8 && lat <= 26) return 'caribbean';
  }
  return null;
}

function localizePortWorkEntry({ name, keeper = null, arch = 'shop', key = 0, profileKey = null, usedNames = null, localizeKeeper = true } = {}) {
  if (!profileKey || !name || !TERRAIN_EUROPEAN_PORT_WORK_RE.test(String(name))) {
    return { name, keeper };
  }
  const catalog = TERRAIN_PORT_WORKS_CATALOG[profileKey];
  if (!catalog) return { name, keeper };
  const category = (arch === 'tavern' || arch === 'inn')
    ? 'taverns'
    : (arch === 'bakery' || arch === 'granary' || arch === 'warehouse' || arch === 'mill')
      ? 'stores'
      : 'shops';
  const pool = catalog[category];
  if (!pool || !pool.length) return { name, keeper };
  // Idempotency guard: if the name already belongs to this port's localized catalog, leave it untouched.
  const rawStr = String(name);
  if (pool.some((entry) => rawStr === entry || rawStr.startsWith(`${entry} · `) || rawStr.startsWith(`${entry} #`))) {
    if (usedNames) usedNames.add(rawStr);
    return { name: rawStr, keeper };
  }
  const seed = terrainHashPortWork(`${profileKey}|${category}|${key}|${name}`);
  const baseIdx = seed % pool.length;
  let picked = pool[baseIdx];
  if (usedNames) {
    let found = null;
    for (let step = 0; step < pool.length; step++) {
      const cand = pool[(baseIdx + step) % pool.length];
      if (!usedNames.has(cand)) { found = cand; break; }
    }
    if (!found) {
      const quarters = catalog.quarters;
      for (let q = 0; quarters && q < quarters.length && !found; q++) {
        const cand = `${pool[baseIdx]} · ${quarters[(seed + q) % quarters.length]}`;
        if (!usedNames.has(cand)) found = cand;
      }
      if (!found) {
        let n = 2;
        while (usedNames.has(`${pool[baseIdx]} #${n}`)) n++;
        found = `${pool[baseIdx]} #${n}`;
      }
    }
    picked = found;
    usedNames.add(picked);
  }
  let outKeeper = keeper;
  if (localizeKeeper && keeper && catalog.keepers?.length) {
    const kSeed = terrainHashPortWork(`${profileKey}|keeper|${key}|${keeper}`);
    outKeeper = catalog.keepers[kSeed % catalog.keepers.length];
  }
  return { name: picked, keeper: outKeeper };
}

export function localizePortWorks(works, { region = null, port = null } = {}) {
  if (!works) return works;
  const profileKey = terrainPortWorksProfileFor({ region, port, seat: works.place ?? '' });
  if (!profileKey) return works;
  const localizeList = (items) => {
    const usedNames = new Set();
    return (items ?? []).map((item, idx) => {
      if (!item) return item;
      const loc = localizePortWorkEntry({
        name: item.name,
        keeper: item.keeper ?? null,
        arch: item.arch ?? 'shop',
        key: item.ref ?? idx,
        profileKey,
        usedNames,
        localizeKeeper: true,
      });
      return loc.name === item.name && loc.keeper === (item.keeper ?? null)
        ? item
        : { ...item, name: loc.name, keeper: loc.keeper };
    });
  };
  return {
    ...works,
    taverns: localizeList(works.taverns),
    stores: localizeList(works.stores),
    shops: localizeList(works.shops),
  };
}

export async function createTerrain({device,frameUBO,transView,skyView,sampler,envCubeView,clouds,shader,computePipe,mipPipe,format,samples,waterOptics=null,oceanBridge=null,
  region:explicitRegion=null,placement=null,options={},
  canopyMode=typeof location==='undefined'?'auto':new URLSearchParams(location.search).get('canopy')||'auto',portDamage=null,landShadows=null,boardKept=null,sceneryGate=null}){
  if(!['auto','off'].includes(canopyMode))throw Error('Unknown canopy scenery mode');
  const disposeAbort=new AbortController();
  const activeLandShadows=landShadows??createLandShadows(device,64);
  const ownsLandShadows=!landShadows;
  // createTerrain is itself deferred until landfall; optional stand downloads
  // never run on the open-ocean startup path. Failure retains all old roots.
  const search=typeof location==='undefined'?new URLSearchParams():new URLSearchParams(location.search);
  const explicitObj=explicitRegion&&typeof explicitRegion==='object'?explicitRegion:null;
  const explicitId=typeof explicitRegion==='string'?explicitRegion:(explicitObj?.id??null);
  const ignoreSearchLocation=Boolean(options?.lateSpawn||(explicitObj&&Number.isFinite(explicitObj.latitude)&&Number.isFinite(explicitObj.longitude)));
  const rawLat=Number.isFinite(explicitObj?.latitude)?Number(explicitObj.latitude):!ignoreSearchLocation&&search.has('lat')?Number(search.get('lat')):!ignoreSearchLocation&&search.has('latitude')?Number(search.get('latitude')):NaN;
  const rawLon=Number.isFinite(explicitObj?.longitude)?Number(explicitObj.longitude):!ignoreSearchLocation&&search.has('lon')?Number(search.get('lon')):!ignoreSearchLocation&&search.has('longitude')?Number(search.get('longitude')):NaN;
  const hasExplicitLatLon=(Number.isFinite(explicitObj?.latitude)&&Number.isFinite(explicitObj?.longitude))||(!ignoreSearchLocation&&search.has('lat')&&search.has('lon')&&Number.isFinite(Number(search.get('lat')))&&Number.isFinite(Number(search.get('lon'))));
  const hasCustomCoords=hasExplicitLatLon||(Number.isFinite(rawLat)&&Number.isFinite(rawLon)&&(Math.abs(rawLat-ISLAND.latitude)>0.12||Math.abs(rawLon-ISLAND.longitude)>0.12));
  const rawYearParam=explicitObj?.year??explicitObj?.era??search.get('year')??(search.get('era')&&search.get('era')!=='2026'?search.get('era'):null);
  let astroYear=null;
  if(rawYearParam==null&&search.has('astroDate')){
    const parsedAstroYear=new Date(search.get('astroDate')).getUTCFullYear();
    if(Number.isFinite(parsedAstroYear)&&parsedAstroYear>=-3500&&parsedAstroYear<=2026)astroYear=parsedAstroYear;
  }
  const coordPresetMatch=hasCustomCoords
    ?Object.values(SPANISH_MAIN_1550_REGIONS).find(r=>Math.abs(rawLat-r.latitude)<0.05&&Math.abs(rawLon-r.longitude)<0.05)??null
    :null;
  const defaultLisbonDeparture=!ignoreSearchLocation&&!explicitId&&!explicitObj&&!search.has('region')&&!hasCustomCoords&&!search.has('landfall')&&search.get('ocean')!=='1';
  const regionParam=explicitId||(!ignoreSearchLocation?search.get('region'):null)||(coordPresetMatch?coordPresetMatch.id:null)||(defaultLisbonDeparture?'lisbon':null);
  const forceProcedural=search.get('procedural')==='1'||Boolean(explicitObj?.procedural);
  const spanishMainPreset=regionParam&&(regionParam!=='saba'||forceProcedural)&&Object.hasOwn(SPANISH_MAIN_1550_REGIONS,regionParam)?SPANISH_MAIN_1550_REGIONS[regionParam]:null;
  const colonialPortPreset=!spanishMainPreset&&regionParam&&(regionParam!=='saba'||forceProcedural)?HISTORICAL_COLONIAL_PORTS.find(p=>p.id===regionParam)??null:null;
  const presetMatch=spanishMainPreset||colonialPortPreset;
  const resolvedYear=rawYearParam!=null
    ?resolveColonialEra(rawYearParam).year
    :astroYear!=null
      ?resolveColonialEra(astroYear).year
      :(colonialPortPreset?.foundedYear<0?-2550:(colonialPortPreset?.foundedYear>1550?Math.min(1685,colonialPortPreset.foundedYear+15):1550));
  const ownNativePreset=regionParam?nativeOwnGroundFor(regionParam,resolvedYear):null;
  // The id the land is made under and its board fetched, kept and looked for by (coastalRegionId): a native town asked
  // for by its own name stands on its coast's, never under a second one.
  const regionKey=regionParam?coastalRegionId({id:regionParam,year:resolvedYear}):regionParam;
  const effectivePreset=ownNativePreset
    ?{...(presetMatch||{}),id:ownNativePreset.port,name:`${ownNativePreset.name} · Chickahominy`,latitude:ownNativePreset.latitude,longitude:ownNativePreset.longitude,shoreBearing:ownNativePreset.shoreBearing??presetMatch?.shoreBearing}
    :presetMatch;
  const isKnownSpanishMain=Boolean(spanishMainPreset&&(!hasCustomCoords||(Math.abs(rawLat-spanishMainPreset.latitude)<0.05&&Math.abs(rawLon-spanishMainPreset.longitude)<0.05)));
  const isKnownColonialPreset=Boolean(effectivePreset&&(!hasCustomCoords||(Math.abs(rawLat-effectivePreset.latitude)<0.05&&Math.abs(rawLon-effectivePreset.longitude)<0.05)));
  const isCustomSabaOverride=forceProcedural||(hasCustomCoords&&regionParam==='saba'&&(Math.abs(rawLat-ISLAND.latitude)>0.05||Math.abs(rawLon-ISLAND.longitude)>0.05));
  const useProcedural=forceProcedural||isKnownColonialPreset||(hasCustomCoords&&(regionParam!=='saba'||isCustomSabaOverride));
  const targetLat=effectivePreset?effectivePreset.latitude:(Number.isFinite(rawLat)?rawLat:ISLAND.latitude);
  const targetLon=effectivePreset?effectivePreset.longitude:(Number.isFinite(rawLon)?rawLon:ISLAND.longitude);
  let activeClimate=estimateLocalClimateProfile(targetLat,targetLon,effectivePreset);
  const forestMixParam=search.get('forestMix');
  const useSubtropicalForest=forestMixParam
    ?(forestMixParam==='subtropical'||forestMixParam==='tropical')
    :(useProcedural&&activeClimate.forestPackKind==='subtropical');
  // Hard-wintered coasts (Québec, Acadia, Newfoundland, the Baltic and the north) grow the northern wood of balsam fir
  // and tamarack (js/coastal-world.js forestPackKind); the rest of the temperate world the Portugal pack's oak and
  // chestnut.
  const useNorthernForest=forestMixParam
    ?(forestMixParam==='northern'||forestMixParam==='boreal')
    :(useProcedural&&activeClimate.forestPackKind==='northern');
  const usePortugalForest=forestMixParam
    ?(forestMixParam==='portugal'||forestMixParam==='temperate')
    :(useProcedural&&!useSubtropicalForest&&!useNorthernForest);
  const isMobile=typeof navigator!=='undefined'&&(/iPhone|iPad|iPod|Android/i.test(navigator.userAgent||'')||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1));
  const load=async path=>{const response=await fetch(path);if(!response.ok)throw new Error(`Saba terrain unavailable (${response.status})`);return response;};
  // Start shader compilation, foliage fetch, and forest downloads immediately in parallel with DEM/terrain loading
  const mipPipePromise=Promise.resolve(mipPipe),cloudsResolvedPromise=Promise.resolve(clouds),waterOpticsResolvedPromise=Promise.resolve(waterOptics);
  mipPipePromise.catch(()=>{});cloudsResolvedPromise.catch(()=>{});waterOpticsResolvedPromise.catch(()=>{});
  const neuralPbr=sharedNeuralPbrBank(device);
  // Specialized shader preludes: land (terrain-only), city (architectural + hardware texture_2d_array),
  // and forest (finish-only) eliminate Apple Metal register spilling and 12-20x storage-buffer arch reads.
  const landSource=withNeuralPbrLand(TERRAIN_LAND);
  const citySource=withNeuralPbrCity(TERRAIN_CITY);
  // The land itself, every piece cut by its own quadtree and drawn as a heightfield of the one family's programs
  // (js/land-continuum.js, js/wgsl/land-continuum.js): its view (with Nano Banana 3 2K coastal bedrock PBR, 16/16
  // sampled textures), and under water the captures' coarser cut (14+2 = 16/16 sampled textures).
  const landMaterial=landContinuumMaterial(withCoastalRockLand(landSource));
  // Submerged refraction capture runs before waterCopy exists and adds 2 sea-cut textures; omit SSR so capture stays <= 16 textures.
  const landCaptureMaterial=landContinuumMaterial(stripSSRWGSL(landSource));
  // A city's buildings, through the one continuum: the city's material, shaded by the land's own surfaces, in a view
  // of its own (js/wgsl/city-continuum.js).
  const cityMaterial=cityContinuumMaterial(citySource);
  const cityViewPromise=requestContinuumView({device,shader,material:cityMaterial,format,samples});
  // The ground cover's rocks, through the one continuum: fractured coastal & hillside boulders (js/wgsl/boulder-continuum.js).
  const boulderViewPromise=requestContinuumView({device,shader,material:BOULDER_CONTINUUM_MATERIAL_SPEC,format,samples});
  boulderViewPromise.catch(()=>{});
  // Physical 3D cultivated botanicals (vineyards, apple/fig orchards, olive groves) through CONTINUUM_KIND.WIND.
  // On mobile, defer pipeline compilation until after Frame 0 & forest/meadow settle to keep iOS cold-boot Jetsam low.
  const startVineyardView=()=>requestContinuumView({device,shader,material:VINEYARD_CONTINUUM_MATERIAL_SPEC,format,samples,shadowFormat:activeLandShadows.format});
  const startVineyardWind=()=>requestVineyardWindPrograms({device,shader});
  const vineyardViewPromise=isMobile?null:startVineyardView();
  vineyardViewPromise?.catch(()=>{});
  const vineyardWindPromise=isMobile?null:startVineyardWind();
  vineyardWindPromise?.catch(()=>{});
  const terrainPipesPromise=Promise.all([
    computePipe(TERRAIN_LIGHT,'island sunlight'),
    cityViewPromise,
    requestContinuumView({device,shader,material:landMaterial,format,samples}).then(view=>view.pipeline),
  ]);
  terrainPipesPromise.catch(()=>{});
  const submergedPipesPromise=waterOpticsResolvedPromise.then(wo=>wo?Promise.all([
    // The land's coarser cut of the same patches, morphed at the captures' own pixel error.
    requestContinuumCapture(wo,landCaptureMaterial),
    // Waterfront piers, pilings, quay walls, and bridges captured below the waterline for physical water refraction.
    requestContinuumCapture(wo,cityMaterial),
  ]):[null,null]);
  submergedPipesPromise.catch(()=>{});
  const useCompactScenery=isMobile||(device.limits?.maxStorageBufferBindingSize??Infinity)<256*1024*1024;
  // The rest of the land's programs, asked for now so that they compile while the land itself is being made. Left
  // until each is first needed, they compile one after another once it is.
  for(const pending of [computePipe(COASTAL_FIELD_BAKE,'coastal field'),computePipe(GROUND_DETAIL_BAKE,'ground detail bake'),
    useProcedural?requestContinuumPrograms({device,shader,shadowFormat:activeLandShadows.format}):null,
    requestCityContinuumAtlas(device,fetch,{mobile:useCompactScenery}),requestBoulderContinuumAtlas(device),
    requestLandCraterPipelines({computePipe}),requestLandContinuumPipelines({device,shader}),
    useProcedural?requestInlandWaterPipeline({device,shader,format,samples}):null,
    useProcedural&&!isMobile?requestTradeVesselsPipelines({device,shader,format,samples,shadowFormat:activeLandShadows.format}):null])pending?.catch(()=>{});
  // An Old World city is the board Castle and Commons' model founded for its port ahead of time: the board is fetched
  // while the rest loads, and handed over before the land is made. A city whose board is missing has no town.
  const bakedBoardYear=useProcedural&&typeof regionKey==='string'&&search.get('board')!=='off'?resolveBakedBoardYear(regionKey,resolvedYear):null;
  const bakedBoardPath=bakedBoardYear!=null?bakedBoardAsset(regionKey,bakedBoardYear):null;
  const runtimeKeepKey=!bakedBoardPath&&useProcedural&&search.get('board')!=='off'&&!placement?coastalRegionId({id:regionKey||undefined,latitude:targetLat,longitude:targetLon,year:resolvedYear}):null;
  // If the model has lived here since (js/board-keep.js), the land is laid from the board as the traveller left it:
  // whatever was built, burnt or thrown down while they were away is there on their return, never changed in sight.
  // `boardKept` is {clock, dateMs}: whose calendar the kept world must be of, and the game's date now.
  const bakedBoardPromise=bakedBoardPath?Promise.all([fetch(bakedBoardPath).then(response=>response.ok?response.json():null).catch(()=>null),
    boardKept&&Number.isFinite(boardKept.dateMs)?keptBoard(regionKey,bakedBoardYear,{clock:boardKept.clock}):null]).then(([baked,kept])=>boardAsKept(baked,kept,boardKept?.dateMs))
    :(runtimeKeepKey&&boardKept?keptBoard(runtimeKeepKey,resolvedYear,{clock:boardKept.clock}).then(kept=>kept?.board?{port:runtimeKeepKey,year:kept.year??resolvedYear,board:kept.board,lived:{day:kept.day,days:0,keptAt:kept.keptAt??null}}:null).catch(()=>null):null);
  if(bakedBoardPath||runtimeKeepKey)requestBoardStampPipelines({device,shader}).catch(()=>{});
  let forestFailure=null;
  const startForestLoad=()=>canopyMode==='off'?Promise.resolve(null):loadForestScenery({
    assets:useSubtropicalForest?SUBTROPICAL_FOREST_ASSETS:useNorthernForest?NORTHERN_FOREST_ASSETS:usePortugalForest?PORTUGAL_FOREST_ASSETS:FOREST_ASSETS,
    skipRoots:useProcedural,
    deferSurfaces:Boolean(chooseForestSurfaceCodec(device,search.get('forestSurfaces')||'auto')),
    signal:disposeAbort.signal,
  }).catch(error=>{if(error?.name!=='AbortError')forestFailure=error.message;return null;});
  const isSyntheticRiverCorridor=Boolean(effectivePreset?.syntheticTerrain||effectivePreset?.coastalArchetype==='river-corridor'||explicitObj?.syntheticTerrain||explicitObj?.coastalArchetype==='river-corridor');
  // A grove is the wood of a generated coast beyond its planted trees, planted as roots of the forest pack
  // (js/forest-groves.js). A coast that cannot load its grove keeps its planted trees alone, and says why.
  let groveFailure=null;
  const groveAssets=useSubtropicalForest?SUBTROPICAL_FOREST_GROVE_ASSETS:useNorthernForest?NORTHERN_FOREST_GROVE_ASSETS:usePortugalForest?PORTUGAL_FOREST_GROVE_ASSETS:null;
  const startGroveLoad=()=>canopyMode==='off'||!useProcedural||!groveAssets||isSyntheticRiverCorridor||search.get('forestGroves')==='0'?Promise.resolve(null):loadForestGroves({assets:groveAssets,signal:disposeAbort.signal}).catch(error=>{if(error?.name!=='AbortError')groveFailure=error.message;return null;});
  let meadowFailure=null;
  // Every coast grows the sward of its climate, as its forest does: sparse arid desert tufts on BWh/BWk/BSh/BSk
  // desert coasts (Hormuz, Alexandria, Callao, Cape Verde), tropical on subtropical humid coasts, boreal on cold
  // northern coasts, and Portuguese elsewhere.
  const koppenCode=activeClimate.koppenCode||'';
  const polarIceCoast=Boolean(effectivePreset?.seaIce||explicitObj?.seaIce)||koppenCode==='EF'||Math.abs(effectivePreset?.latitude??explicitObj?.latitude??activeClimate?.latitude??0)>=59.5;
  const aridSward=!forestMixParam&&!polarIceCoast&&(koppenCode==='BWh'||koppenCode==='BWk'||koppenCode==='BSh'||koppenCode==='BSk'||activeClimate.climate==='arid');
  const tropicalSward=!polarIceCoast&&!aridSward&&(forestMixParam?useSubtropicalForest:activeClimate.forestPackKind==='subtropical');
  const borealSward=!polarIceCoast&&!aridSward&&!tropicalSward&&(forestMixParam?useNorthernForest:(activeClimate.forestPackKind==='northern'||(Number.isFinite(activeClimate.coldestMonthTempC)&&activeClimate.coldestMonthTempC<0.0)));
  // The sward is a table of species (js/meadow-grass.js MEADOW_SWARDS): its blades are made on the GPU, nothing loaded.
  // Polar ice-cap coasts (Antarctica / Elephant Island) grow zero grassy meadow sward.
  const startMeadowLoad=()=>polarIceCoast?Promise.resolve(null):Promise.resolve({sward:aridSward?'desert':tropicalSward?'tropical':borealSward?'boreal':'portugal'});
  const terrainYieldFrame=()=>typeof requestAnimationFrame==='function'?new Promise(r=>requestAnimationFrame(()=>setTimeout(r,0))):Promise.resolve();
  const isLateSpawn=Boolean(options?.lateSpawn);
  const lateYield=()=>isLateSpawn?terrainYieldFrame():Promise.resolve();
  // On desktop, prefetch forest/groves/meadow in parallel with city/land for minimal latency.
  // On mobile or during live-voyage lateSpawn, stagger heavy continuum builds so open-ocean frames never hitch.
  const forestPromise=(isMobile||isLateSpawn)?null:startForestLoad();
  const grovePromise=(isMobile||isLateSpawn)?null:startGroveLoad();
  const meadowPromise=(isMobile||isLateSpawn)?null:startMeadowLoad();
  // During a live voyage (lateSpawn), run the 1550 discovery/DEM pipeline once up front (frame-sliced) instead of
  // building a full 2026 DEM pack and throwing it away to rebuild a 1550 pack 120 ms later.
  const autoCurated1550=!isSyntheticRiverCorridor&&(isKnownSpanishMain||isLateSpawn)&&search.get('discover')!=='1'&&search.get('era')!=='2026'&&search.get('realDEM')!=='off';
  const useRealDEM=!isSyntheticRiverCorridor&&useProcedural&&search.get('realDEM')!=='off'&&!autoCurated1550;
  const proceduralGridOpts=isMobile
    ?{size:257,biomeSize:256,albedoSize:512,vegetationCandidates:12000,deferSynthesis:useRealDEM||autoCurated1550,skipMesh:true}
    :{size:513,biomeSize:512,albedoSize:1024,vegetationCandidates:24000,deferSynthesis:useRealDEM||autoCurated1550,skipMesh:true};
  const placedX=Number.isFinite(placement?.x)?Number(placement.x):Number.isFinite(explicitObj?.x)?Number(explicitObj.x):undefined;
  const placedZ=Number.isFinite(placement?.z)?Number(placement.z):Number.isFinite(explicitObj?.z)?Number(explicitObj.z):undefined;
  const hasPlacementOverride=placedX!==undefined||placedZ!==undefined;
  const proceduralSpec=isKnownSpanishMain&&!hasPlacementOverride&&resolvedYear===1550
    ?regionParam
    :{
      ...(effectivePreset||{}),
      id:regionKey||undefined,
      name:explicitObj?.name||(!ignoreSearchLocation?search.get('regionName'):null)||effectivePreset?.name||undefined,
      latitude:targetLat,
      longitude:targetLon,
      year:resolvedYear,
      ...(Number.isFinite(explicitObj?.shoreBearing)
        ? { shoreBearing: Number(explicitObj.shoreBearing) }
        : (!ignoreSearchLocation && search.has('shoreBearing') && Number.isFinite(Number(search.get('shoreBearing')))
          ? { shoreBearing: Number(search.get('shoreBearing')) }
          : {})),
      ...(placedX!==undefined?{x:placedX}:{}),
      ...(placedZ!==undefined?{z:placedZ}:{}),
    };
  if(bakedBoardPromise)registerBakedBoard(await bakedBoardPromise);
  const proceduralPack=useProcedural?generateProceduralCoastalPack(proceduralSpec,proceduralGridOpts):null;
  let preloaded1550=null;
  if(proceduralPack){
    if(autoCurated1550){
      try{
        const res=await runLandfallDiscoveryPipeline(proceduralPack,{snapToCoast:!options?.lateSpawn});
        if(res?.upgradedPack?.heights){
          preloaded1550=res;
          Object.assign(proceduralPack,res.upgradedPack);
        }
      }catch{/* fallback below */}
      // The pipeline leaves its base as ground and port alone. Had it failed past that, the land is dressed here.
      if(proceduralPack.heights)await completeProceduralCoastalPackAsync(proceduralPack);
    }
    if(!proceduralPack.heights){
      if(useRealDEM){
        await upgradeProceduralPackWithRealDEM(proceduralPack,{snapToCoast:!options?.lateSpawn});
      }else{
        Object.assign(proceduralPack,generateProceduralCoastalPack(proceduralPack.region,{...proceduralGridOpts,deferSynthesis:false}));
      }
    }
  }
  let activeRegion=proceduralPack?proceduralPack.region:ISLAND;
  const activeGeology=()=>activeRegion?.geology??proceduralPack?.geology??estimateGlobalGeologyProfile(activeRegion);
  // For tools and tests: the land as it was made. scripts/bake-board.mjs reads a port's ground from here.
  if(typeof window!=='undefined')window.oceanLand={get region(){return activeRegion;},get pack(){return proceduralPack;},get meadow(){return meadowGrass;},get geology(){return activeGeology();}};
  const craterCoast=activeRegion.id??'saba',craterLedger=createLandCraterLedger(portDamage?.openGround(craterCoast),activeRegion);
  let craters=null;
  let heights,biome,nearTile=null,nearFailure=null,albedoImage=null;
  if(proceduralPack){
    heights=proceduralPack.heights;biome=proceduralPack.biome;
  }else{
    const nearDisabled=typeof location!=='undefined'&&search.get('nearTerrain')==='off';
    const heightBufPromise=load(ISLAND.assets.height).then(r=>r.arrayBuffer());
    const biomeBufPromise=load(ISLAND.assets.biome).then(r=>r.arrayBuffer());
    const albedoBitmapPromise=load(ISLAND.assets.albedo).then(r=>r.blob()).then(b=>createImageBitmap(b));albedoBitmapPromise.catch(()=>{});
    const baseManifestPromise=load('assets/world/saba/manifest.json').then(r=>r.json());
    const nearPromise=nearDisabled?Promise.resolve(null):Promise.all([heightBufPromise,baseManifestPromise]).then(([heightBuf,baseManifest])=>
      loadTerrainNear({baseManifest,baseHeights:decodeIsland(heightBuf)})).catch(error=>{nearFailure=error.message;return null;});
    const [heightBuf,biomeBuf]=await Promise.all([heightBufPromise,biomeBufPromise]);
    heights=decodeIsland(heightBuf);biome=decodeBiome(biomeBuf);
    nearTile=await nearPromise;
    albedoImage=await albedoBitmapPromise;
    if(albedoImage.width!==ISLAND.albedoSize||albedoImage.height!==ISLAND.albedoSize)throw new Error('Incomplete Saba imagery seed');
  }
  const loadedSections=new Map();
  const findNeighborSection=(x,z)=>{
    if(!proceduralPack||!loadedSections.size)return null;
    const sx=Math.round((x-activeRegion.x)/activeRegion.span);
    const sz=Math.round((z-activeRegion.z)/activeRegion.span);
    if(sx===0&&sz===0)return null;
    return loadedSections.get(`${sx},${sz}`)||null;
  };
  const clampToLoadedLandBorder=(x,z,sampleFn)=>{
    const h=sampleFn(heights,x,z,activeRegion);
    if(h>-119)return h;
    const half=activeRegion.span*0.5-1;
    const cx=Math.max(activeRegion.x-half,Math.min(activeRegion.x+half,x));
    const cz=Math.max(activeRegion.z-half,Math.min(activeRegion.z+half,z));
    if(Math.hypot(x-cx,z-cz)>250)return h;
    const edgeH=sampleFn(heights,cx,cz,activeRegion);
    return edgeH>-1.5?edgeH:h;
  };
  let inlandWaterSampler=createInlandWaterSampler(proceduralPack?.port?.country??null);
  const baseGroundSample=(x,z)=>{
    if(proceduralPack){
      const sec=findNeighborSection(x,z);
      return sec?terrainSurfaceSample(sec.heights,x,z,sec.region):clampToLoadedLandBorder(x,z,terrainSurfaceSample);
    }
    return sampleTerrainNear(nearTile,heights,x,z);
  };
  // What stands on the land itself, and so is stood on the ground the land draws (CONTINUUM_GROUNDED): at the ground's
  // own height on dry land; not on the sea's or an inland water's bed, a bridge's deck, or a quay or pier raised over it.
  const standsOnGround=(x,y,z)=>{
    const ground=baseGroundSample(x,z);
    return Number.isFinite(ground)&&ground>0&&y-ground<=GROUND_STANDING_M&&!inlandWaterSampler?.(x,z)&&!(bridgeDeckYAt(x,z,proceduralPack?.port?.country?.bridges)>0);
  };
  // A struck building's pieces and stump stand where it stood: a boulder on the ground, a city's waterside works never.
  const fractureGrounded=(instance,[x,y,z])=>Boolean(instance.boulder)||(!(instance.city&&CITY_TYPES_WATERSIDE.has(instance.city.type))&&standsOnGround(x,y,z));
  const archDeckSample=(x,z)=>{
    const sec=proceduralPack?findNeighborSection(x,z):null;
    const p=sec?.port??proceduralPack?.port;
    const bridge=bridgeDeckYAt(x,z,p?.country?.bridges);
    const wf=waterfrontDeckYAt(x,z,p?.waterfront);
    return Math.max(bridge>0?bridge:-Infinity,wf);
  };
  const groundSample=(x,z)=>{
    const base=baseGroundSample(x,z);
    const deck=archDeckSample(x,z);
    return deck>base?deck:base;
  };
  const heightSample=(x,z)=>{
    if(proceduralPack){
      const sec=findNeighborSection(x,z);
      if(sec)return terrainSample(sec.heights,x,z,sec.region);
      return clampToLoadedLandBorder(x,z,terrainSample);
    }
    return terrainNearSample(nearTile,x,z)??terrainSample(heights,x,z);
  };
  // A coast's mesh is not drawn (the land draws through the continuum); extract only the compact 1-float/grid-point
  // sand-kind array and immediately drop the 55+ MB CPU vertex/index buffers so mobile stays well below Jetsam limits.
  const landKind=(vertices,n)=>{const kind=new Float32Array(n*n);if(vertices)for(let k=0;k<n*n;k++)kind[k]=vertices[k*8+7];return kind;};
  let centerLandKind=proceduralPack?.landKind??(proceduralPack?.mesh?.vertices?landKind(proceduralPack.mesh.vertices,activeRegion.size):null);
  if(proceduralPack)proceduralPack.mesh=null;
  if(preloaded1550?.upgradedPack)preloaded1550.upgradedPack.mesh=null;
  let groundPatches=createGroundCoverPatches(activeRegion,baseGroundSample,nearTile?(x,z,span)=>terrainNearPatchBounds(nearTile,x,z,span):null);
  const nearBitmapPromise=nearTile?createImageBitmap(new Blob([nearTile.albedo],{type:'image/png'})):null;
  nearBitmapPromise?.catch(()=>{});
  const buffer=(data,usage,label)=>{
    const b=device.createBuffer({size:Math.max(4,data.byteLength),usage:usage|GPUBufferUsage.COPY_DST,label});
    if(data.byteLength)device.queue.writeBuffer(b,0,data);return b;
  };
  // Buildings under fire draw from their own buffers, made when each is first hit.
  // A port set up for a side game is no part of the career: its damage is neither restored from the store nor kept in it.
  // A city's buildings are drawn through the one continuum (js/city-continuum-draw.js), and are no buildings of the
  // port until shot strikes one (js/city-targets.js). From then on it is one of the port's: its pieces are cut and
  // drawn by the port's fractures, and the continuum leaves it out.
  // Each type is built when shot first comes near one of its buildings, and kept.
  const cityCatalogue=[];
  const cityTypeCatalogue=(id)=>cityCatalogue[id]??=compileCityBuildingType(id,buildCityTypeGeometry);
  const cityTargetsFor=(city,port)=>city?.typedCount&&city.typedBlocks&&port&&search.get('cityTargets')!=='0'?createCityTargets({city,types:cityTypeCatalogue,port,onStruck:index=>cityBuildingHit(index)}):null;
  let activeCity=proceduralPack?.city??null,cityTargets=cityTargetsFor(activeCity,proceduralPack?.port);
  let cityContinuum=null,cityAim=null;
  // Buildings in pieces, and buildings shot has struck (cut finer from the first hit until the town stands them again).
  const cityStruckIndices=new Set(),cityHitIndices=new Set();
  const syncCollapsedBridges=(index,city,struck)=>{
    const bridges=proceduralPack?.port?.country?.bridges;
    if(!bridges?.length)return;
    const bx=city?.typed?.[index*CITY_TYPED_FLOATS],bz=city?.typed?.[index*CITY_TYPED_FLOATS+2];
    let changed=false;
    for(const b of bridges){
      if(!b)continue;
      const hit=b.cityIndices?.includes(index)||(Number.isFinite(bx)&&Number.isFinite(bz)&&Math.hypot(bx-b.x,bz-b.z)<=Math.max(10,(b.length||12)*0.65));
      if(!hit)continue;
      const collapsed=b.cityIndices?.length?b.cityIndices.some(i=>cityStruckIndices.has(i)):struck;
      if(b.collapsed!==collapsed){b.collapsed=collapsed;changed=true;}
    }
    if(changed)herds?.setBridges?.(bridges);
  };
  const cityBuildingStruck=instance=>{
    const index=instance.city?.index,city=activeCity;
    if(!(index>=0)||!city)return;
    cityTargets?.fractured(instance);
    cityStruckIndices.add(index);
    syncCollapsedBridges(index,city,true);
    // Its pentice, sign and ale-stake go with it.
    cityContinuum?.hide(index,1+(city.typedAttached?.[index]??0),true);
  };
  const cityBuildingHit=index=>{
    const city=activeCity;
    if(!(index>=0)||!city)return;
    cityHitIndices.add(index);
    cityContinuum?.strike(index,1+(city.typedAttached?.[index]??0),true);
  };
  const cityBuildingRebuilt=instance=>{
    const index=instance.city?.index,city=activeCity;
    if(cityHitIndices.delete(index)&&city)cityContinuum?.strike(index,1+(city.typedAttached?.[index]??0),false);
    if(!cityStruckIndices.delete(index)||!city)return;
    syncCollapsedBridges(index,city,false);
    cityContinuum?.hide(index,1+(city.typedAttached?.[index]??0),false);
  };
  // When the port's fractures are let go (another port stands in, or the coast is loaded again), the city stands whole.
  // Every building of a port is a city's (js/city-targets.js), drawn by the city's continuum: struck, it is cut finer
  // from its first hit; in pieces, the continuum leaves it out; stood again, it is drawn whole as before.
  const portBuildingHit=instance=>{if(instance.city)cityBuildingHit(instance.city.index);};
  const portBuildingStruck=instance=>{if(instance.city)cityBuildingStruck(instance);};
  const portBuildingRebuilt=instance=>{if(instance.city)cityBuildingRebuilt(instance);};
  // The cut's programs and the city's view, once made: a building shot down stands as its pieces through them.
  let fracturePrograms=null,fractureView=null;
  const fractureContinuum=()=>fracturePrograms&&fractureView?{programs:fracturePrograms,view:fractureView,frame:frameUBO,shadowUniform:activeLandShadows.uniform,samples}:null;
  const portFracturesFor=(port,targets=null)=>{
    if(!port||!targets)return null;
    const damageStore=port.transient?null:portDamage;
    // A save names the city's struck buildings; they are stood first, so that their records find them.
    if(targets&&damageStore)targets.revive(damageStore.recorded(port));
    damageStore?.restore(port);
    return createPortFractures({device,port,groundAt:(x,z)=>heightSample(x,z),waterAt:(x,z)=>inlandWaterSampler?.(x,z)?.wy??null,damageStore,continuum:fractureContinuum,grounded:fractureGrounded,
      onStruck:portBuildingHit,onFractured:portBuildingStruck,onRebuilt:portBuildingRebuilt});
  };
  let portFractures=portFracturesFor(proceduralPack?.port,cityTargets);
  let transientBoulderPort=null;
  const ensureBoulderFracturePort=()=>{
    const targetPort=proceduralPack?(proceduralPack.port??=(transientBoulderPort={regionId:activeRegion.id??'coast',name:activeRegion.name??'Coast',instances:[],transient:true})):(transientBoulderPort??={regionId:activeRegion.id??'saba',name:activeRegion.name??'Saba',instances:[],transient:true});
    portFractures??=createPortFractures({device,port:targetPort,groundAt:(x,z)=>heightSample(x,z),waterAt:(x,z)=>inlandWaterSampler?.(x,z)?.wy??null,damageStore:targetPort.transient?null:portDamage,continuum:fractureContinuum,grounded:fractureGrounded,
      onStruck:portBuildingHit,onFractured:portBuildingStruck,onRebuilt:portBuildingRebuilt});
    return targetPort;
  };
  const regionalElevationSize=!nearTile&&proceduralPack?257:0;
  const regionalElevationData=regionalElevationSize?new Float32Array(regionalElevationSize*regionalElevationSize):null;
  const worldOffset={x:0,z:0};
  let liveTideY=0;
  const nearDomainValues=()=>{
    const geoPacked=packGeologyFloat(activeGeology());
    return nearTile
      ?[nearTile.manifest.domain.x,nearTile.manifest.domain.z,nearTile.manifest.domain.span,1,nearTile.manifest.domain.size,worldOffset.x,worldOffset.z,geoPacked]
      :regionalElevationSize
      ?[activeRegion.x,activeRegion.z,activeRegion.span*5,-1,regionalElevationSize,worldOffset.x,worldOffset.z,geoPacked]
      :[0,0,1,0,1,worldOffset.x,worldOffset.z,geoPacked];
  };
  const nearDomain=buffer(new Float32Array(nearDomainValues()),GPUBufferUsage.UNIFORM,'Wells Bay near domain');
  // Four exact height loads from immutable storage avoid consuming another
  // sampled-texture slot in the already texture-heavy ocean fragment stage.
  const nearElevation=buffer(nearTile?.heights??regionalElevationData??new Float32Array([-120]),GPUBufferUsage.STORAGE,'Wells Bay immutable near elevation');
  // Upgrades, climate and streamed sections can all finish after the pack has been disposed.
  let terrainDisposed=false;
  function writeNearDomainUniform(){
    if(terrainDisposed)return;
    device.queue.writeBuffer(nearDomain,0,new Float32Array(nearDomainValues()));
  }
  function updateRegionalElevationGrid(){
    if(terrainDisposed||!regionalElevationData||!regionalElevationSize)return;
    const regSpan=activeRegion.span*5;
    const x0=activeRegion.x-regSpan*0.5;
    const z0=activeRegion.z-regSpan*0.5;
    const inv=regSpan/(regionalElevationSize-1);
    for(let j=0;j<regionalElevationSize;j++){
      const z=z0+j*inv;
      const row=j*regionalElevationSize;
      for(let i=0;i<regionalElevationSize;i++){
        regionalElevationData[row+i]=heightSample(x0+i*inv,z);
      }
    }
    writeNearDomainUniform();
    device.queue.writeBuffer(nearElevation,0,regionalElevationData);
    coastalField?.invalidate();
  }
  let coastalField=null;
  await lateYield();
  updateRegionalElevationGrid();
  await lateYield();
  const uniform=buffer(new Float32Array([activeRegion.x,activeRegion.z,activeRegion.span,proceduralPack?0.22:1]),GPUBufferUsage.UNIFORM,'land domain');
  const elevation=device.createTexture({label:'island elevation',size:[activeRegion.size,activeRegion.size],format:'r32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  device.queue.writeTexture({texture:elevation},heights,{bytesPerRow:activeRegion.size*4},[activeRegion.size,activeRegion.size]);
  coastalField=await createCoastalField({device,computePipe,frameUBO,land:uniform,elevationView:elevation.createView(),nearDomain,nearElevation,isMobile});
  coastalField.setClarity(coastalClarity(activeRegion.latitude??0,activeRegion.coastalArchetype));
  const lightSize=isMobile?256:512;
  const lighting=device.createTexture({label:'island sunlight',size:[lightSize,lightSize],format:'rgba16float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING});
  const albedoMips=1+Math.log2(activeRegion.albedoSize);
  const albedo=device.createTexture({label:'registered island imagery seed',size:[activeRegion.albedoSize,activeRegion.albedoSize],format:'rgba8unorm',mipLevelCount:albedoMips,
    usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT});
  if(proceduralPack){
    device.queue.writeTexture({texture:albedo},proceduralPack.albedo,{bytesPerRow:activeRegion.albedoSize*4},[activeRegion.albedoSize,activeRegion.albedoSize]);
  }else{
    device.queue.copyExternalImageToTexture({source:albedoImage},{texture:albedo},[ISLAND.albedoSize,ISLAND.albedoSize]);albedoImage.close();
  }
  // What a board's people have made of this ground, stamped over its own colours before they are filtered down.
  let boardStamp=proceduralPack?.board?await createBoardStamp({device,shader,board:proceduralPack.board}):null;
  boardStamp?.stamp(albedo,activeRegion.albedoSize);
  mipPipe=await mipPipePromise;
  const enc=device.createCommandEncoder(),cp=enc.beginComputePass();cp.setPipeline(mipPipe);
  for(let m=1;m<albedoMips;m++){
    cp.setBindGroup(0,device.createBindGroup({layout:mipPipe.getBindGroupLayout(0),entries:[
      {binding:0,resource:albedo.createView({baseMipLevel:m-1,mipLevelCount:1})},{binding:1,resource:albedo.createView({baseMipLevel:m,mipLevelCount:1})}]}));
    cp.dispatchWorkgroups(Math.ceil((activeRegion.albedoSize>>m)/8),Math.ceil((activeRegion.albedoSize>>m)/8));
  }
  cp.end();device.queue.submit([enc.finish()]);
  const groundDetail=await sharedGroundDetail({device,computePipe,mipPipe});
  let nearAlbedo=albedo;
  if(nearTile){
    const image=await nearBitmapPromise;
    if(image.width!==1024||image.height!==1024)throw Error('Incomplete Wells Bay near imagery');
    nearAlbedo=device.createTexture({label:'Wells Bay registered near imagery',size:[1024,1024],format:'rgba8unorm',mipLevelCount:11,
      usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT});
    device.queue.copyExternalImageToTexture({source:image},{texture:nearAlbedo},[1024,1024]);image.close();
    const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();pass.setPipeline(mipPipe);
    for(let m=1;m<11;m++){
      pass.setBindGroup(0,device.createBindGroup({layout:mipPipe.getBindGroupLayout(0),entries:[
        {binding:0,resource:nearAlbedo.createView({baseMipLevel:m-1,mipLevelCount:1})},{binding:1,resource:nearAlbedo.createView({baseMipLevel:m,mipLevelCount:1})}]}));
      pass.dispatchWorkgroups(Math.ceil((1024>>m)/8),Math.ceil((1024>>m)/8));
    }
    pass.end();device.queue.submit([encoder.finish()]);
  }
  const biomeTexture=device.createTexture({label:'regional vegetation probability',size:[activeRegion.biomeSize,activeRegion.biomeSize],format:'r8unorm',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  device.queue.writeTexture({texture:biomeTexture},biome,{bytesPerRow:activeRegion.biomeSize},[activeRegion.biomeSize,activeRegion.biomeSize]);
  const landSampler=device.createSampler({minFilter:'linear',magFilter:'linear',mipmapFilter:'linear',addressModeU:'clamp-to-edge',addressModeV:'clamp-to-edge',maxAnisotropy:8});
  const hyperAridDrift=aridSward&&(koppenCode==='BWh'||koppenCode==='BWk'||(activeClimate.annualPrecipMm??999)<300);
  let desertSandDrift=null;
  if(aridSward){
    createDesertSandDrift({
      device,frameUBO,elevationView:elevation.createView(),albedoView:albedo.createView(),landSampler,
      envView:envCubeView,transView,shader,computePipe,region:activeRegion,
      aridStrength:hyperAridDrift?1.0:0.48,format,samples,
    }).then(drift=>{if(terrainDisposed)drift.destroy();else{drift.setWorldOffset(worldOffset.x,worldOffset.z);desertSandDrift=drift;}},error=>console.error('desert sand drift',error));
  }
  const [lightPipe,cityView,landPipe]=await terrainPipesPromise;
  const cityPipe=cityView.pipeline;
  fractureView=cityView;
  requestContinuumPrograms({device,shader,shadowFormat:activeLandShadows.format}).then(programs=>{fracturePrograms=programs;},error=>console.error('struck buildings continuum',error));
  // A block of slots a ground-cover patch: its rocks, drawn by the boulder continuum.
  const groundResidentM=isMobile?650:GROUND_RESIDENT_M;
  const groundBlock=GROUND_COVER.rocksPerPatch;
  const groundBlocks=Math.ceil(Math.PI*(groundResidentM*GROUND_RESIDENT_RELEASE/GROUND_COVER.patchSpan+1)**2);
  let boulderContinuum=null;
  const groundStats={patches:groundPatches.length,resident:0};
  const groundResident=new Map(),groundFreeBlocks=Array.from({length:groundBlocks},(_,block)=>block);
  let groundWanted=[],groundResidencyAt=null;
  function clearGroundResidency(){
    for(const block of groundResident.values()){boulderContinuum?.clearSlots(block*groundBlock,groundBlock);groundFreeBlocks.push(block);}
    groundResident.clear();groundWanted=[];groundResidencyAt=null;groundStats.resident=0;
  }
  let boulderBlockCacheCity=null,boulderBlockCacheFn=null;
  const getBoulderBlockTester=()=>{
    const cityObj=proceduralPack?.port?.city??null;
    if(cityObj===boulderBlockCacheCity)return boulderBlockCacheFn;
    boulderBlockCacheCity=cityObj;
    const bl=cityObj?.blocks;
    if(!bl?.length){boulderBlockCacheFn=null;return null;}
    const pad=12.0,cellM=32,grid=new Map(),keyOf=(i,j)=>(i+32768)*65536+(j+32768);
    for(let b=0;b<bl.length;b+=CITY_BLOCK_FLOATS){
      const bx=bl[b],bz=bl[b+2],yaw=bl[b+3],hw=bl[b+4]*0.5+pad,hd=bl[b+5]*0.5+pad,reach=Math.hypot(hw,hd);
      const entry={bx,bz,c:Math.cos(yaw),s:Math.sin(yaw),hw,hd};
      for(let j=Math.floor((bz-reach)/cellM);j<=Math.floor((bz+reach)/cellM);j++){
        for(let i=Math.floor((bx-reach)/cellM);i<=Math.floor((bx+reach)/cellM);i++){
          const k=keyOf(i,j);let list=grid.get(k);if(!list)grid.set(k,list=[]);list.push(entry);
        }
      }
    }
    boulderBlockCacheFn=(px,pz)=>{
      const list=grid.get(keyOf(Math.floor(px/cellM),Math.floor(pz/cellM)));
      if(!list)return false;
      for(let m=0;m<list.length;m++){
        const e=list[m],dx=px-e.bx,dz=pz-e.bz;
        if(Math.abs(dx*e.c-dz*e.s)<=e.hw&&Math.abs(dx*e.s+dz*e.c)<=e.hd)return true;
      }
      return false;
    };
    return boulderBlockCacheFn;
  };
  // Instances are worked out once per patch and uploaded as it comes into range; the GPU does the rest.
  // groundPatches live in local activeRegion coordinates (boulderContinuum adds worldOffset on GPU), so
  // compare against localCam (camera - worldOffset) rather than world camera!
  function rockinessAtLocal(x,z){
    const mask=proceduralPack?.beaches?.rockyShoreMask;
    const m=activeRegion?.biomeSize;
    if(!mask||!m||!activeRegion?.span)return -1;
    const u=(x-activeRegion.x)/activeRegion.span+0.5;
    const v=(z-activeRegion.z)/activeRegion.span+0.5;
    if(u<0||u>=1||v<0||v>=1)return -1;
    return mask[Math.floor(v*m)*m+Math.floor(u*m)]/255;
  }
  function updateGroundResidency(camera){
    if(!boulderContinuum){groundStats.resident=0;return;}
    const localCamX=camera.x-worldOffset.x,localCamZ=camera.z-worldOffset.z;
    const moved=!groundResidencyAt||Math.hypot(localCamX-groundResidencyAt.x,localCamZ-groundResidencyAt.z)>GROUND_RESIDENCY_MOVE_M;
    if(moved){
      groundResidencyAt={x:localCamX,z:localCamZ};
      const distanceOf=patch=>Math.hypot(patch.centre[0]-localCamX,patch.centre[2]-localCamZ);
      for(const [patch,block] of groundResident)if(distanceOf(patch)>groundResidentM*GROUND_RESIDENT_RELEASE){
        boulderContinuum?.clearSlots(block*groundBlock,groundBlock);groundFreeBlocks.push(block);groundResident.delete(patch);
      }
      groundWanted=groundPatches.filter(patch=>!groundResident.has(patch)&&distanceOf(patch)<groundResidentM).sort((a,b)=>distanceOf(b)-distanceOf(a));
    }
    const boulderCityBlock=getBoulderBlockTester();
    const boulderTown=proceduralPack?.port?.country?.town;
    const boulderTownR=boulderTown?.radius>0?boulderTown.radius+24:0;
    const mayPlaceBoulder=(x,z)=>{
      if(streetEdgeAt(proceduralPack?.port?.streets,x,z)<Math.max(GROUND_COVER_STREET_GAP_M,12.0))return false;
      if(boulderCityBlock?.(x,z))return false;
      if(boulderTownR>0&&Math.hypot(x-boulderTown.x,z-boulderTown.z)<boulderTownR)return false;
      return !inlandWaterSampler?.(x,z);
    };
    for(let i=0;i<GROUND_PATCHES_PER_FRAME&&groundWanted.length&&groundFreeBlocks.length;i++){
      const patch=groundWanted.pop(),block=groundFreeBlocks.pop(),perVariant=groundCoverInstances(patch,baseGroundSample,mayPlaceBoulder,rockinessAtLocal,aridSward);
      const floats=new Float32Array(groundBlock*8),slotGroups=new Uint32Array(groundBlock).fill(0xffffffff);let slot=0;
      perVariant.forEach((data,variant)=>{for(let k=0;k<data.length;k+=8){floats.set(data.subarray(k,k+8),slot*8);slotGroups[slot++]=variant;}});
      boulderContinuum?.setInstances(block*groundBlock,floats,slotGroups);
      groundResident.set(patch,block);
    }
    groundStats.resident=groundResident.size;
  }
  let lastCamera=null,lastView=null;
  // Where the player stood when the forest's sections were last held, and how many were let go for want of room
  // (retargetForestPackToProcedural): those are taken back as the player nears them.
  const forestOwner={};
  let forestNear=null,forestHeldAt=null,forestSectionsReleased=0;
  let vineyardNear=null,vineyardHeldAt=null,vineyardClipped=false,vineyardHasNeighbors=false;
  let checkPlayerFrontierEntry=null;
  const retireGPU=(fn)=>{if(typeof device.queue?.onSubmittedWorkDone==='function')device.queue.onSubmittedWorkDone().then(fn).catch(()=>{});else fn();};
  function updateTrees(camera,viewProjection,allowStream=false){
    if(allowStream)checkPlayerFrontierEntry?.(camera);
    updateGroundResidency(camera);
    const localCam = {x:camera.x-worldOffset.x,z:camera.z-worldOffset.z};
    if(Number.isFinite(localCam.x)&&Number.isFinite(localCam.z)){
      // Keep forestNear stable across local walking/harbor motion (512 m hysteresis) so ring-2 section sort order never
      // oscillates and thrashes grove caches; forest.setFocus tracks exact localCam (with its own 350 m hysteresis) for near trunk grids.
      if(!forestNear||Math.hypot(localCam.x-forestNear.x,localCam.z-forestNear.z)>512)forestNear=localCam;
      forest?.setFocus?.(localCam.x,localCam.z);
      vineyardNear=localCam;
      if(forestSectionsReleased>0&&forestHeldAt&&Math.hypot(localCam.x-forestHeldAt.x,localCam.z-forestHeldAt.z)>(activeRegion.span??8192)*0.25)scheduleNeighborTreeRebuild();
      if(vineyardContinuum&&vineyardClipped&&vineyardHeldAt&&Math.hypot(localCam.x-vineyardHeldAt.x,localCam.z-vineyardHeldAt.z)>450){
        populateVineyards(proceduralPack?.board??null,null,null,{focus:localCam});
      }
    }
    craters?.follow(localCam);
    activeTownField?.follow?.(localCam);
    for(const sec of loadedSections.values()){
      if(sec.townField?.follow&&sec.region&&Math.abs(localCam.x-sec.region.x)<sec.region.span*0.65&&Math.abs(localCam.z-sec.region.z)<sec.region.span*0.65){
        sec.townField.follow(localCam);
      }
    }
    lastCamera=camera;lastView=viewProjection;
    if(forest)pressTrees(camera);
  }
  // What presses into the trees as the frame begins (js/forest-scenery.js setPushers), in the roots' frame: the walker
  // ashore, brushing through low boughs from the knee to the head, and the hulls passing close to a bank, each from
  // its bow to its stern about its waterline. Passing shot is set with the projectiles (setBallisticProjectiles).
  const pressWalkerScratch=[{a:[0,0,0],b:[0,0,0],radius:1.45,push:1150,power:1.6}],pressWalkerEmpty=[];
  const pressHullPool=Array.from({length:6},()=>({a:[0,0,0],b:[0,0,0],radius:2,push:6000,power:1.2})),pressHullsScratch=[];
  function pressTrees(camera){
    if(camera.onFoot&&Number.isFinite(camera.playerX)&&Number.isFinite(camera.playerZ)){
      const x=camera.playerX-worldOffset.x,z=camera.playerZ-worldOffset.z,y=groundSample(x,z);
      if(Number.isFinite(y)){
        const w=pressWalkerScratch[0];
        w.a[0]=x;w.a[1]=y+.25;w.a[2]=z;
        w.b[0]=x;w.b[1]=y+1.85;w.b[2]=z;
        forest.setPushers('walker',pressWalkerScratch);
      }else{
        forest.setPushers('walker',pressWalkerEmpty);
      }
    }else{
      forest.setPushers('walker',pressWalkerEmpty);
    }
    pressHullsScratch.length=0;
    const camHulls=camera.hulls;
    if(camHulls){
      for(let i=0;i<camHulls.length&&pressHullsScratch.length<6;i++){
        const hull=camHulls[i];
        const x=hull.x-worldOffset.x,z=hull.z-worldOffset.z,half=Math.max(4,hull.length??20)*.42,h=hull.heading??0;
        if(!Number.isFinite(x+z+half+h))continue;
        const fx=Math.sin(h)*half,fz=-Math.cos(h)*half,y=(hull.heave??0)+1.2;
        const slot=pressHullPool[pressHullsScratch.length];
        slot.a[0]=x+fx;slot.a[1]=y;slot.a[2]=z+fz;
        slot.b[0]=x-fx;slot.b[1]=y;slot.b[2]=z-fz;
        slot.radius=Math.max(2,(hull.beam??6)*.5+1.5);
        pressHullsScratch.push(slot);
      }
    }
    forest.setPushers('hull',pressHullsScratch);
  }
  const LAND_BIND_IDS=new Set([0,1,2,3,4,5,6,7,8,9,10,12,13,14,15,16,17,19,20,21,22,23,24,25,26,27,28]);
  const LAND_CAPTURE_BIND_IDS=new Set([0,1,2,3,4,5,6,7,8,9,12,13,14,15,16,17,19,20,21,22,23,24,25,26]);
  const CITY_BIND_IDS=new Set([0,1,2,3,4,5,6,8,13,17,18,19,20,21,22,23,24,25,26]);
  const landEntries=entries=>entries.filter(([b])=>LAND_BIND_IDS.has(b));
  const landCaptureEntries=entries=>entries.filter(([b])=>LAND_CAPTURE_BIND_IDS.has(b));
  const cityEntries=entries=>entries.filter(([b])=>CITY_BIND_IDS.has(b));
  const bind=(pipe,entries)=>device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:entries.map(([binding,resource])=>({binding,resource}))});
  const ssrFallbackTex=device.createTexture({label:'terrain ssr fallback',size:[1,1],format:'rgba16float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  device.queue.writeTexture({texture:ssrFallbackTex},new Uint16Array([0,0,0,0x7800]),{bytesPerRow:8},[1,1]);
  const ssrFallbackView=ssrFallbackTex.createView();
  let activeSSRView=oceanBridge?.waterCopyView??ssrFallbackView;
  let activeSSRHiZ=oceanBridge?.hiZUniform??continuumHiZUniform(device);
  const ssrResources=()=>[[27,activeSSRView],[28,{buffer:activeSSRHiZ}]];
  const resources=[[0,{buffer:frameUBO}],[1,transView],[2,skyView],[3,sampler],[4,envCubeView],[5,lighting.createView()],[6,{buffer:uniform}],[7,albedo.createView()],[8,landSampler],[9,biomeTexture.createView()],...activeLandShadows.terrainResources];
  // Every building of a city, cut and drawn through the one continuum from the atlas baked for every type
  // (js/city-continuum-draw.js). The atlas and the cut's programs are asked for once a coast has a city. Those
  // shot down stand as pieces (js/building-fracture.js) and are left out.
  let cityContinuumMade=0,cityCardAtlas=null,cityCardKey='',cityCardTypeSet=null,cityCardRenderer=null,cityCardBindings=null;
  // Which of a city's buildings stand on the land: all but its waterside works, by standsOnGround, and what hangs from a
  // building as that building does.
  const cityGrounded=city=>{
    const grounded=new Uint8Array(city.typedCount),attached=city.typedAttached;
    for(let i=0;i<city.typedCount;){
      const at=i*CITY_TYPED_FLOATS,stands=!CITY_TYPES_WATERSIDE.has(city.typedTypes[i])&&standsOnGround(city.typed[at],city.typed[at+1],city.typed[at+2]);
      const n=1+(attached?.[i]??0);
      grounded.fill(stands?1:0,i,Math.min(city.typedCount,i+n));
      i+=n;
    }
    return grounded;
  };
  const setCityBuildings=async pack=>{
    const made=++cityContinuumMade;
    const old=cityContinuum;cityContinuum=null;if(old)retireGPU(()=>old.destroy());
    const city=pack?.city;
    if(!city?.typedCount){
      const oldCards=cityCardAtlas;cityCardAtlas=null;cityCardKey='';cityCardTypeSet=null;
      if(oldCards)retireGPU(()=>oldCards.destroy());
      return;
    }
    const [atlas,programs]=await Promise.all([requestCityContinuumAtlas(device,fetch,{mobile:useCompactScenery}),requestContinuumPrograms({device,shader,shadowFormat:activeLandShadows.format})]);
    if(made!==cityContinuumMade||terrainDisposed)return;
    cityContinuum=createCityContinuum({device,atlas,programs,view:cityView,typed:city.typed,types:city.typedTypes,grounded:cityGrounded(city),slopes:city.typedSlopes??null,frame:frameUBO,shadowUniform:activeLandShadows.uniform,samples,label:'city',profile:'city'});
    cityContinuum.setWorldOffset(worldOffset.x,worldOffset.z);
    for(const index of cityStruckIndices)cityContinuum.hide(index,1+(city.typedAttached?.[index]??0),true);
    for(const index of cityHitIndices)cityContinuum.strike(index,1+(city.typedAttached?.[index]??0),true);
    cityContinuum.setAim(cityAim);
    // Bake relightable octahedral G-buffer cards for the unique building types placed in this city (reusing cached atlas
    // whenever the canonical type-ID set is unchanged or already covered, never busting on building count shifts).
    const placedTypeSet=new Set();
    for(let i=0;i<city.typedTypes.length;i++)placedTypeSet.add(city.typedTypes[i]);
    const placedTypes=[...placedTypeSet].sort((a,b)=>a-b);
    const nextKey=placedTypes.join(',');
    const targetScene=cityContinuum;
    if(cityCardAtlas&&cityCardRenderer&&cityCardBindings&&(cityCardKey===nextKey||(cityCardTypeSet&&placedTypes.every(t=>cityCardTypeSet.has(t))))){
      targetScene.setCards(cityCardAtlas,cityCardRenderer,cityCardBindings);
      return;
    }
    const oldCards=cityCardAtlas;cityCardAtlas=null;cityCardKey='';cityCardTypeSet=null;
    if(oldCards)retireGPU(()=>oldCards.destroy());
    Promise.all([cloudsResolvedPromise,requestContinuumCardRenderer({device,shader,format,samples,pages:atlas.pages.length})]).then(async([resolvedClouds,cardRenderer])=>{
      if(made!==cityContinuumMade||terrainDisposed||!resolvedClouds)return;
      const archSamp=groundDetail.resources.find(([b])=>b===17)?.[1];
      if(!archSamp||!groundDetail.archTextureView)return;
      const bakeGroup0Entries=[
        {binding:0,resource:archSamp},
        {binding:1,resource:groundDetail.archTextureView},
        {binding:2,resource:landSampler},
        {binding:3,resource:nearAlbedo.createView()},
      ];
      // Keep crisp 64x64 texels per view on desktop; mobile uses 16x16 (4x4 tiled per 256px layer -> 4x leaner VRAM).
      const cellSize=isMobile?16:64;
      const gridSize=placedTypes.length>96?4:6;
      const baked=await bakeContinuumCardAtlas({
        device,shader,renderer:cardRenderer,atlas,material:cityView.material,
        typeIds:placedTypes,bakeGroup0Entries,cellSize,gridSize,tintMode:CONTINUUM_CARD_TINT_CITY,salt:1,
        aboveGround:true,batchSize:isMobile?2:8,isCancelled:()=>made!==cityContinuumMade||terrainDisposed,label:'city cards',
      });
      if(!baked)return;
      if(made!==cityContinuumMade||terrainDisposed){baked.destroy();return;}
      const cardBindings=createContinuumCardSceneBindings({device,renderer:cardRenderer,resources,clouds:resolvedClouds});
      cityCardAtlas=baked;cityCardKey=nextKey;cityCardTypeSet=placedTypeSet;cityCardRenderer=cardRenderer;cityCardBindings=cardBindings;
      targetScene.setCards(baked,cardRenderer,cardBindings);
    }).catch(error=>console.error('City octahedral card bake failed:',error));
  };
  // The coast is not presented until its city has landed.
  await lateYield();
  await setCityBuildings(proceduralPack);
  await lateYield();
  clouds=await cloudsResolvedPromise;waterOptics=await waterOpticsResolvedPromise;
  // Stream the 62 MiB forest continuum + 112k root placement asynchronously right after Frame 0 so initial load
  // reveals the harbor, ships, terrain and city immediately while trees stream in cleanly behind it.
  let forestPack=null,grovePack=null,forest=null;
  const streamMaxRoots=isMobile?22000:112000;
  const rootCapacity=Math.min(forestRootCapacity(device),isMobile?220000:650000);
  const forestStrikeKey=activeRegion.id??`${activeRegion.latitude},${activeRegion.longitude}`;
  const forestHeld=pack=>({roots:pack?.manifest?.rootCount??0,groveRoots:pack?.groveRoots??0,sections:pack?.sectionsResident??0,released:pack?.sectionsReleased??0});
  const forestStats={loaded:false,mode:canopyMode,error:forestFailure,groves:{loaded:false,error:groveFailure},coverage:null};
  const mobilePause=ms=>isMobile?new Promise(r=>setTimeout(r,ms)):Promise.resolve();
  // The forest's trees as the meadow reads them, for the litter under them (js/meadow-crops.js), and the game's date
  // for the season its crops and litter follow.
  const meadowTreesOf=pack=>pack?.sections?{sections:pack.sections,prototypes:pack.manifest?.prototypes??[]}:null;
  let meadowTrees=null,meadowDateMs=null,meadowClimate=activeClimate;
  const forestReadyPromise=(async()=>{
    if(sceneryGate)await sceneryGate;
    if(isLateSpawn){await terrainYieldFrame();await terrainYieldFrame();}
    if(terrainDisposed)return null;
    forestPack=await (forestPromise??startForestLoad());
    if(terrainDisposed)return null;
    grovePack=forestPack&&proceduralPack?await (grovePromise??startGroveLoad()):null;
    if(terrainDisposed)return null;
    const activeForestPack=proceduralPack&&forestPack
      ?await retargetForestPackToProceduralAsync(forestPack,proceduralPack,baseGroundSample,{isMobile,maxRootCapacity:streamMaxRoots,climateProfile:activeClimate,stand:grovePack,rootCapacity,near:forestNear,owner:forestOwner},()=>terrainDisposed)
      :forestPack;
    if(terrainDisposed||!activeForestPack)return null;
    const made=await createForestRenderer({device,shader,frameUBO,resources,clouds,format,samples,shadowFormat:activeLandShadows.format,shadowUniform:activeLandShadows.uniform,terrainSource:TERRAIN_FINISH_ONLY,pack:activeForestPack,groundSample:proceduralPack?null:groundSample,savedStrikes:portDamage?.forestStrikes?.(forestStrikeKey)??null,strikeOrigin:{x:activeRegion.x??0,z:activeRegion.z??0},focus:forestNear??activeRegion,onStrikesChanged:trees=>portDamage?.setForestStrikes?.(forestStrikeKey,trees),isMobile,signal:disposeAbort.signal}).catch(error=>{if(error?.name!=='AbortError'){forestFailure=error.message;console.error('forest continuum',error);}return null;});
    if(terrainDisposed){made?.destroy?.();return null;}
    forest=made;
    if(forest)meadowTrees=meadowTreesOf(activeForestPack);
    if(forest?.stats)Object.assign(forestStats,forest.stats);
    forestStats.error=forestFailure;
    forestStats.groves=grovePack?{loaded:true,...forestHeld(activeForestPack),rootCapacity}:{loaded:false,error:groveFailure};
    forestStats.coverage=forestPack?.manifest.coverage??null;
    if(forest){forestSectionsReleased=activeForestPack?.sectionsReleased??0;forestHeldAt=forestNear??activeRegion;forest.setWorldOffset?.(worldOffset.x,worldOffset.z);}
    return forest;
  })();
  // The town's ways, plazas & analytical building-footprint contact AO (R=edge SDF, G=paving, B=wall contact AO, A=255).
  const packTownFieldRgba=(streets,out)=>{
    const size=streets?.size??1, n=size*size;
    const rgba=out&&out.length===n*4?out:new Uint8Array(n*4);
    const src=streets?.field, ao=streets?.contactAoField;
    if(!src){rgba[0]=255;rgba[1]=0;rgba[2]=255;rgba[3]=255;return rgba;}
    for(let k=0;k<n;k++){
      const o=k*4;
      rgba[o]=src[k*2];
      rgba[o+1]=src[k*2+1];
      rgba[o+2]=ao?ao[k]:255;
      rgba[o+3]=255;
    }
    return rgba;
  };
  const nearTownWindow=buffer(new Float32Array([0,0,0,0]),GPUBufferUsage.UNIFORM,'town ways window');
  const retiredNearTownTextures=[];
  let nearResourcesEpoch=0;
  const townField=(initialStreets,sharedWindow=null)=>{
    let curStreets=initialStreets??null;
    const size=curStreets?.size??1;
    const texture=device.createTexture({label:'town ways',size:[size,size],format:'rgba8unorm',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
    let rgbaScratch=packTownFieldRgba(curStreets,null);
    device.queue.writeTexture({texture},rgbaScratch,{bytesPerRow:size*4},[size,size]);
    const winData=new Float32Array(curStreets?[curStreets.window.x,curStreets.window.z,curStreets.window.span,0]:[0,0,0,0]);
    const window=sharedWindow??buffer(winData,GPUBufferUsage.UNIFORM,'town ways window');
    if(sharedWindow)device.queue.writeBuffer(window,0,winData);
    let lastX=curStreets?.window?.x??NaN,lastZ=curStreets?.window?.z??NaN;
    const updateInPlace=nextStreets=>{
      curStreets=nextStreets??null;
      rgbaScratch=packTownFieldRgba(curStreets,rgbaScratch);
      device.queue.writeTexture({texture},rgbaScratch,{bytesPerRow:size*4},[size,size]);
      device.queue.writeBuffer(window,0,new Float32Array(curStreets?[curStreets.window.x,curStreets.window.z,curStreets.window.span,0]:[0,0,0,0]));
      lastX=curStreets?.window?.x??NaN;lastZ=curStreets?.window?.z??NaN;
    };
    const follow=pt=>{
      if(!curStreets?.stampAt||!pt||!Number.isFinite(pt.x)||!Number.isFinite(pt.z))return;
      if(Math.hypot(pt.x-lastX,pt.z-lastZ)<140)return;
      lastX=pt.x;lastZ=pt.z;
      if(curStreets.stampAt(pt.x,pt.z)){
        rgbaScratch=packTownFieldRgba(curStreets,rgbaScratch);
        device.queue.writeTexture({texture},rgbaScratch,{bytesPerRow:size*4},[size,size]);
        device.queue.writeBuffer(window,0,new Float32Array([curStreets.window.x,curStreets.window.z,curStreets.window.span,0]));
      }
    };
    return {size,texture,window,sharedWindow:Boolean(sharedWindow),resources:[[14,texture.createView()],[15,{buffer:window}]],follow,updateInPlace};
  };
  let activeTownField=townField(proceduralPack?.port?.streets,nearTownWindow);
  let nearResources=[...resources,[12,{buffer:nearDomain}],[13,nearAlbedo.createView()],...activeTownField.resources,...groundDetail.resources,...neuralPbr.terrainResources,...ssrResources()];
  let cityGroup=bind(cityPipe,cityEntries(nearResources));const cityClouds=clouds.bindVolume(cityPipe,'shadow');
  const [submerged,citySubmerged]=await submergedPipesPromise;
  let submergedGroup=submerged?.bindGroup(landCaptureEntries(nearResources).map(([binding,resource])=>({binding,resource})));
  const submergedClouds=submerged?clouds.bindVolume(submerged.pipeline,'shadow'):null;
  let citySubmergedGroup=citySubmerged?.bindGroup(cityEntries(nearResources).map(([binding,resource])=>({binding,resource})));
  const citySubmergedClouds=citySubmerged?clouds.bindVolume(citySubmerged.pipeline,'shadow'):null;
  // The land: every piece cut and drawn through the one continuum (js/land-continuum.js, AGENTS.md rule 3). A piece is
  // the coast's own lattice ('0,0'; on Saba with the surveyed bay as a finer window in it) or a streamed section. One
  // is baked when it comes or its ground or a neighbour's changes, one a frame and the nearest first; every frame the
  // GPU cuts them all at the scene's one pixel error. Height queries go on reading the lattices themselves.
  const landSpecs=new Map(),landDirty=new Set();
  let landContinuum=null,landClouds=null,landOrder=0;
  // Every piece on one grid, so that two place a shared point alike: a section is 1024 units across.
  const landGridFor=()=>proceduralPack
    ?{x0:activeRegion.x-activeRegion.span/2,z0:activeRegion.z-activeRegion.span/2,g:activeRegion.span/1024}
    :{x0:ISLAND.x-ISLAND.span/2,z0:ISLAND.z-ISLAND.span/2,g:nearTile?nearTile.manifest.domain.spacing:2};
  let landGrid=landGridFor();
  // Saba's surveyed bay: a lattice at the survey's own spacing over the island's patches that hold it, the island's
  // own surface round the survey. Kind 1 inside it, and how far the survey trusts each point.
  function landSabaWindow(cell){
    const {spacing,size}=nearTile.manifest.domain,b=nearTile.bounds,g=landGrid.g,along=cell*16;
    const unit=(v,origin)=>(v-origin)/g;
    const gx0=Math.floor(unit(b[0],landGrid.x0)/along)*along,gz0=Math.floor(unit(b[2],landGrid.z0)/along)*along;
    const side=Math.max(Math.ceil(unit(b[1],landGrid.x0)/along)*along-gx0,Math.ceil(unit(b[3],landGrid.z0)/along)*along-gz0);
    const n=side*g/spacing+1,heightsOut=new Float32Array(n*n),kind=new Float32Array(n*n);
    for(let j=0;j<n;j++)for(let i=0;i<n;i++){
      const x=landGrid.x0+(gx0+i)*g,z=landGrid.z0+(gz0+j)*g,k=j*n+i;
      const surveyed=terrainNearSample(nearTile,x,z);
      heightsOut[k]=surveyed??terrainSurfaceSample(heights,x,z);
      if(surveyed!==null)kind[k]=1-nearTile.measured[Math.round((z-b[2])/spacing)*size+Math.round((x-b[0])/spacing)];
    }
    return {n,cell:spacing/g,gx:gx0,gz:gz0,heights:heightsOut,kind};
  }
  const landCentreSpec=()=>{
    const land=()=>bind(landPipe,landEntries(nearResources)),captureLand=()=>submergedGroup??null;
    if(!proceduralPack){
      const cell=ISLAND.span/(ISLAND.size-1)/landGrid.g;
      return {sx:0,sz:0,n:ISLAND.size,cell,heights,kind:null,authority:3,window:nearTile?landSabaWindow(cell):null,near:nearTile?[...nearTile.bounds]:null,land,captureLand};
    }
    const n=activeRegion.size;
    return {sx:0,sz:0,n,cell:1024/(n-1),heights,kind:centerLandKind,authority:3,window:null,near:null,land,captureLand};
  };
  const landSectionSpec=rec=>{
    const n=Math.round(Math.sqrt(rec.heights.length));
    return {sx:rec.secX,sz:rec.secZ,n,cell:1024/(n-1),heights:rec.heights,kind:rec.landKind??landKind(rec.meshVertsCpu,n),authority:rec.isMock?1:2,window:null,near:null,land:()=>rec.landGroup,captureLand:()=>rec.submergedGroup??null};
  };
  // A piece new, changed or gone (null): it and the neighbours whose shared edges follow it are baked again. Until
  // then it draws its old ground with its new textures, since the old ones go; one gone goes at once.
  const landVersions=new Map();
  let landBakeActive=false,landBakeEpoch=0;
  function landPiece(key,spec){
    if(spec){landSpecs.set(key,{...spec,order:landSpecs.get(key)?.order??landOrder++});landContinuum?.rebind(key,spec.land(),spec.captureLand());}
    else{landSpecs.delete(key);landContinuum?.remove(key);}
    const [sx,sz]=key.split(',').map(Number);
    for(let dz=-1;dz<=1;dz++)for(let dx=-1;dx<=1;dx++){
      const near=`${sx+dx},${sz+dz}`;
      if(near===key||landSpecs.has(near)){
        landDirty.add(near);
        landVersions.set(near,(landVersions.get(near)??0)+1);
      }
    }
  }
  // What lies on the lattice finer than it, as the land's cut keeps it: every pit shot has dug and the coast's river
  // banks, the same figures the GPU reads (landCraterWaits, landBankWaits).
  function landBake(key){
    const spec=landSpecs.get(key);
    if(!spec){landContinuum.remove(key);return;}
    const seam=spec.window?null:landContinuumSeams(landSpecs,key);
    const baked=bakeLandContinuumPiece({n:spec.n,cell:spec.cell,heights:seam?seam.heights:spec.heights,kind:spec.kind,window:spec.window,
      gx:spec.sx*1024,gz:spec.sz*1024,edges:seam?.edges,grid:landGrid,marks:[...craterLedger.records.map(landCraterMark),...(landBanks.mark?[landBanks.mark]:[])]});
    landContinuum.set(key,baked,{gx:spec.sx*1024,gz:spec.sz*1024,land:spec.land(),captureLand:spec.captureLand(),near:spec.near});
  }
  function pickNearestDirtyLand(){
    const cam=lastCamera?{x:lastCamera.x-worldOffset.x,z:lastCamera.z-worldOffset.z}:{x:activeRegion.x,z:activeRegion.z};
    const away=key=>{const [sx,sz]=key.split(',').map(Number);return Math.hypot(activeRegion.x+sx*activeRegion.span-cam.x,activeRegion.z+sz*activeRegion.span-cam.z);};
    return [...landDirty].sort((a,b)=>away(a)-away(b))[0];
  }
  function pumpLandBakeAsync(){
    if(landBakeActive||terrainDisposed||!landContinuum||!landDirty.size)return;
    landBakeActive=true;
    const myEpoch=landBakeEpoch;
    (async()=>{
      try{
        while(!terrainDisposed&&myEpoch===landBakeEpoch&&landContinuum&&landDirty.size){
          const key=pickNearestDirtyLand();
          if(!key)break;
          landDirty.delete(key);
          const spec=landSpecs.get(key);
          if(!spec){landContinuum.remove(key);continue;}
          const ver=landVersions.get(key)??0;
          const seam=spec.window?null:landContinuumSeams(landSpecs,key);
          const baked=await bakeLandContinuumPieceAsync({
            n:spec.n,cell:spec.cell,heights:seam?seam.heights:spec.heights,kind:spec.kind,window:spec.window,
            gx:spec.sx*1024,gz:spec.sz*1024,edges:seam?.edges,grid:landGrid,
            marks:[...craterLedger.records.map(landCraterMark),...(landBanks.mark?[landBanks.mark]:[])],
          },{isCancelled:()=>terrainDisposed||myEpoch!==landBakeEpoch||!landContinuum||(landVersions.get(key)??0)!==ver,budgetMs:4.5});
          if(!baked||terrainDisposed||myEpoch!==landBakeEpoch||!landContinuum)continue;
          if((landVersions.get(key)??0)!==ver)continue;
          const curSpec=landSpecs.get(key);
          if(curSpec)landContinuum.set(key,baked,{gx:curSpec.sx*1024,gz:curSpec.sz*1024,land:curSpec.land(),captureLand:curSpec.captureLand(),near:curSpec.near});
        }
      }finally{
        landBakeActive=false;
        if(!terrainDisposed&&myEpoch===landBakeEpoch&&landContinuum&&landDirty.size)pumpLandBakeAsync();
      }
    })();
  }
  // Bake the very first '0,0' piece synchronously so frame 1 renders land immediately; bake all subsequent
  // neighbor/mock/restitch/upgrade pieces cleanly off-frame in <= 4.5 ms slices so frame() never hitches.
  function landFlush(){
    if(!landContinuum||!landDirty.size)return;
    if((landContinuum.pieces?.size??0)===0&&landDirty.has('0,0')){
      landDirty.delete('0,0');
      landBake('0,0');
    }
    if(landDirty.size){
      if(typeof requestAnimationFrame==='function'){
        pumpLandBakeAsync();
      }else{
        const key=pickNearestDirtyLand();
        if(key){landDirty.delete(key);landBake(key);}
      }
    }
  }
  // A coast's river banks, which the board meshes finer than the lattice (riverCut), laid into the land with its centre.
  const landBanks=createLandBanks({device,isMobile});
  // `riverCut` the coast's own port's, whichever port stands on it.
  function landCentre(riverCut){
    landBanks.set(riverCut,activeRegion,baseGroundSample);
    landPiece('0,0',landCentreSpec());
  }
  landCentre(proceduralPack?.port?.riverCut);
  const lightGroup=bind(lightPipe,[[0,{buffer:frameUBO}],[4,elevation.createView()],[5,lighting.createView()],[6,{buffer:uniform}],[7,{buffer:nearDomain}],[8,{buffer:nearElevation}]]);
  // Build fractured boulders, inland water, herds, and trade vessels in parallel.
  let boulderCardAtlas=null,vineyardCardAtlas=null,vineyardContinuum=null;
  const populateVineyards=(boardObj,cityObj=null,portObj=null,{focus=null}={})=>{
    if(!vineyardContinuum)return;
    const sections=[];
    if(boardObj)sections.push({board:boardObj,region:activeRegion,city:cityObj??proceduralPack?.city??null,port:portObj??proceduralPack?.port??null});
    let hasNeighborBoard=false;
    let minX=activeRegion.x-activeRegion.span*0.495,maxX=activeRegion.x+activeRegion.span*0.495;
    let minZ=activeRegion.z-activeRegion.span*0.495,maxZ=activeRegion.z+activeRegion.span*0.495;
    for(const sec of loadedSections.values()){
      const sr=sec?.region;
      if(sr&&Number.isFinite(sr.x)&&Number.isFinite(sr.z)&&Number.isFinite(sr.span)){
        const sh=sr.span*0.495;
        if(sr.x-sh<minX)minX=sr.x-sh;if(sr.x+sh>maxX)maxX=sr.x+sh;
        if(sr.z-sh<minZ)minZ=sr.z-sh;if(sr.z+sh>maxZ)maxZ=sr.z+sh;
      }
      if(sec?.board?.figures&&sec?.board?.uses){
        hasNeighborBoard=true;
        sections.push({board:sec.board,region:sec.region,city:sec.city??null,port:sec.port??null});
      }
    }
    if(!sections.length||tropicalSward||aridSward){
      vineyardClipped=false;vineyardHasNeighbors=false;
      vineyardContinuum.setInstances([]);
      return;
    }
    const useFocus=focus??vineyardNear??portObj??proceduralPack?.port??activeRegion;
    const list=buildVineyardInstancesFromSections({
      sections,
      groundAt:(x,z)=>baseGroundSample(x,z),
      tropical:tropicalSward,
      maxInstances:vineyardContinuum.capacity,
      focus:Number.isFinite(useFocus?.x)&&Number.isFinite(useFocus?.z)?{x:useFocus.x,z:useFocus.z}:null,
      bounds:loadedSections.size>0?{minX,maxX,minZ,maxZ}:null,
    });
    vineyardClipped=Boolean(list.clipped);
    vineyardHasNeighbors=hasNeighborBoard||loadedSections.size>0;
    vineyardHeldAt=Number.isFinite(useFocus?.x)&&Number.isFinite(useFocus?.z)?{x:useFocus.x,z:useFocus.z}:{x:activeRegion.x??0,z:activeRegion.z??0};
    vineyardContinuum.setInstances(list);
  };
  let herds=null;
  const startHerds=()=>{
    if(!proceduralPack)return Promise.resolve(null);
    const resEpoch=nearResourcesEpoch;
    return createLivestockHerds({device,shader,format,samples,frameUBO,landUniform:uniform,nearDomain,elevation,landShadowUniform:activeLandShadows.uniform,resources:nearResources,clouds,initialHerds:proceduralPack.herds??null,initialBridges:proceduralPack.port?.country?.bridges??null,isMobile}).then(h=>{
      if(terrainDisposed){h?.destroy?.();return null;}
      if(nearResourcesEpoch!==resEpoch)h?.rebind?.(nearResources);
      herds=h;
      return herds;
    }).catch(error=>{console.error('livestock herds',error);return null;});
  };
  let pendingTradeSharedCrew=options?.sharedCrew??null;
  let pendingTradePeople=null;
  const startTradeVessels=()=>{
    if(!proceduralPack)return Promise.resolve(null);
    const resEpoch=nearResourcesEpoch;
    return createTradeVessels({device,format,samples,shader,computePipe,oceanBridge,coastalField,resources:nearResources,clouds,shadowUniform:activeLandShadows.uniform,shadowFormat:activeLandShadows.format,sharedCrew:pendingTradeSharedCrew,submerged:submerged??null,isMobile}).then(tv=>{
      if(terrainDisposed){tv?.destroy?.();return null;}
      if(nearResourcesEpoch!==resEpoch)tv?.rebind?.(nearResources);
      tradeVessels=tv;
      tradeVessels.setWorldOffset?.(worldOffset.x,worldOffset.z);
      if(tradeVessels&&pendingTradeSharedCrew)tradeVessels.setSharedCrew?.(pendingTradeSharedCrew);
      if(tradeVessels&&pendingTradePeople)tradeVessels.setPeople?.(pendingTradePeople);
      if(tradeVessels&&(proceduralPack?.port?.country?.board||proceduralPack?.port?.country?.places?.length||proceduralPack?.port?.country?.riverReaches?.length)){
        tradeVessels.setTraffic(null,activeRegion,proceduralPack.port.country.riverReaches??[],proceduralPack.port.country.places??[],{heights,region:activeRegion,port:proceduralPack.port,bridges:proceduralPack.port.country.bridges??[],inlandWaterAt:(wx,wz)=>inlandWaterSampler?inlandWaterSampler(wx-worldOffset.x,wz-worldOffset.z):null});
      }
      return tradeVessels;
    }).catch(error=>{console.error('trade vessels',error);return null;});
  };
  let tradeVessels=null;
  const initInlandResEpoch=nearResourcesEpoch;
  const [boulderRes, inlandWaterRes] = await Promise.all([
    Promise.all([requestBoulderContinuumAtlas(device),requestContinuumPrograms({device,shader,shadowFormat:activeLandShadows.format}),boulderViewPromise])
      .then(([atlas,programs,view])=>{
        const made=createBoulderContinuum({
          device,atlas,programs,view,frame:frameUBO,shadowUniform:activeLandShadows.uniform,resources:nearResources,clouds,capacity:groundBlocks*groundBlock,samples,
          getPort:()=>ensureBoulderFracturePort(),
          groundAt:(x,z)=>baseGroundSample(x,z),
          waterAt:(x,z)=>inlandWaterSampler?.(x,z)?.wy??null,
        });
        made.setWorldOffset(worldOffset.x,worldOffset.z);
        // Bake relightable 1-triangle octahedral G-buffer cards asynchronously for all 6 boulder archetypes.
        Promise.all([cloudsResolvedPromise,requestContinuumCardRenderer({device,shader,format,samples,pages:atlas.pages.length})]).then(async([resolvedClouds,cardRenderer])=>{
          if(terrainDisposed||!resolvedClouds)return;
          const typeIds=Array.from({length:atlas.types.length},(_,i)=>i);
          const baked=await bakeContinuumCardAtlas({
            device,shader,renderer:cardRenderer,atlas,material:view.material,
            typeIds,bakeGroup0Entries:[{binding:0,resource:landSampler},{binding:1,resource:albedo.createView()}],
            cellSize:isMobile?32:64,gridSize:6,tintMode:CONTINUUM_CARD_TINT_BOULDER,salt:view.material.salt??5,
            batchSize:6,isCancelled:()=>terrainDisposed,label:'boulder cards',
          });
          if(!baked)return;
          if(terrainDisposed){baked.destroy();return;}
          const cardBindings=createContinuumCardSceneBindings({device,renderer:cardRenderer,resources,clouds:resolvedClouds});
          boulderCardAtlas=baked;
          made.setCards(baked,cardRenderer,cardBindings);
        }).catch(error=>console.error('Boulder octahedral card bake failed:',error));
        return made;
      }).catch(error=>{console.error('boulder continuum',error);return null;}),
    proceduralPack?createInlandWater({device,shader,format,samples,resources:nearResources,clouds,coastalField,oceanBridge,initialGeometry:proceduralPack.inlandWater??null}).then(iw=>{
      if(terrainDisposed){iw?.destroy?.();return null;}
      if(nearResourcesEpoch!==initInlandResEpoch)iw?.rebind?.(nearResources);
      return iw;
    }):Promise.resolve(null),
    isMobile||isLateSpawn?Promise.resolve(null):startHerds(),
    isMobile||isLateSpawn?Promise.resolve(null):startTradeVessels(),
  ]);
  boulderContinuum=boulderRes;
  boulderContinuum?.setArchetypePool?.(activeGeology().boulderArchetypes);
  let inlandWater=inlandWaterRes;
  let inlandWaterTrisThisFrame=0;
  // Physical 3D cultivated botanicals (vineyards, apple/fig orchards, olive groves): on desktop start immediately
  // alongside meadow grass; on mobile or live-voyage lateSpawn stagger inside sceneryReady so frames stay smooth.
  const startVineyards=()=>{
    if(terrainDisposed||tropicalSward||polarIceCoast)return Promise.resolve(null);
    return Promise.all([
      requestVineyardContinuumAtlas(device,{mobile:useCompactScenery}),
      requestVineyardSurfaces({device,shader,isMobile}),
      requestContinuumPrograms({device,shader,shadowFormat:activeLandShadows.format}),
      vineyardViewPromise??startVineyardView(),
      vineyardWindPromise??startVineyardWind(),
    ]).then(([atlas,surfaces,programs,view,windPrograms])=>{
      if(terrainDisposed)return null;
      const made=createVineyardContinuum({
        device,atlas,programs,view,windPrograms,surfaces,frame:frameUBO,shadowUniform:activeLandShadows.uniform,resources:nearResources,clouds,
        capacity:isMobile?VINEYARD_MOBILE_MAX_INSTANCES:VINEYARD_MAX_INSTANCES,samples,
        savedStrikes:portDamage?.vineyardStrikes?.(forestStrikeKey)??null,
        strikeOrigin:{x:activeRegion.x??0,z:activeRegion.z??0},
        onStrikesChanged:list=>portDamage?.setVineyardStrikes?.(forestStrikeKey,list),
      });
      made.setWorldOffset(worldOffset.x,worldOffset.z);
      made.setCalendar(meadowDateMs,meadowClimate?.latitude??activeRegion?.latitude??39,meadowClimate);
      vineyardContinuum=made;
      populateVineyards(proceduralPack?.board??null);
      Promise.all([cloudsResolvedPromise,requestContinuumCardRenderer({device,shader,format,samples,pages:atlas.pages.length})]).then(async([resolvedClouds,cardRenderer])=>{
        if(isMobile)await mobilePause(200);
        if(terrainDisposed||!resolvedClouds)return;
        const typeIds=Array.from({length:atlas.types.length},(_,i)=>i);
        const baked=await bakeContinuumCardAtlas({
          device,shader,renderer:cardRenderer,atlas,material:view.material,
          typeIds,bakeGroup0Entries:surfaces.cardBakeEntries(),
          cellSize:isMobile?32:128,gridSize:6,tintMode:CONTINUUM_CARD_TINT_FOREST,neutralSpareX:0x00808080,salt:view.material.salt??12,
          bareTypes:VINEYARD_BARE_TYPE_IDS,
          batchSize:isMobile?1:2,isCancelled:()=>terrainDisposed,label:'vineyard cards',
        });
        if(!baked)return;
        if(terrainDisposed){baked.destroy();return;}
        const cardBindings=createContinuumCardSceneBindings({device,renderer:cardRenderer,resources,clouds:resolvedClouds});
        vineyardCardAtlas=baked;
        made.setCards(baked,cardRenderer,cardBindings);
      }).catch(error=>console.error('Vineyard octahedral card bake failed:',error));
      return made;
    }).catch(error=>{console.error('vineyard continuum',error);return null;});
  };
  if(!isMobile&&!isLateSpawn)startVineyards();
  let meadowGrass=null,loadedMeadowPack=null,simDrought=0;
  const meadowGrassStats={loaded:false,error:meadowFailure};
  const attachSectionMeadow=(rec)=>{
    if(isMobile||!rec||rec.meadowGrass||rec._meadowPending||!loadedMeadowPack||terrainDisposed)return;
    // Attach real procedural meadow grass to all adjacent coastal land sections (covering 24.5 km × 24.5 km continuously).
    if(Math.max(Math.abs(rec.secX|0),Math.abs(rec.secZ|0))>1)return;
    rec._meadowPending=true;
    createSectionMeadowGrass(rec,{
      device,shader,pack:loadedMeadowPack,nearDomain,clouds,format,samples,
      shadowFormat:activeLandShadows.format,shadowUniform:activeLandShadows.uniform,waterOptics:waterOpticsResolvedPromise,isMobile,worldOffset,trees:meadowTrees,dateMs:meadowDateMs,climate:meadowClimate,
    }).then(m=>{
      rec._meadowPending=false;
      if(terrainDisposed||loadedSections.get(rec.key)!==rec){m?.destroy?.();return;}
      rec.meadowGrass=m;
      if(simDrought>0)m?.setDrought?.(simDrought);
      if(craters)m?.bindCraters?.(craters);
    }).catch(()=>{rec._meadowPending=false;});
  };
  const meadowReadyPromise=(async()=>{
    if(isMobile){await forestReadyPromise;await mobilePause(250);}
    else if(isLateSpawn){await forestReadyPromise;await terrainYieldFrame();}
    if(terrainDisposed)return null;
    const meadowPack=await (meadowPromise??startMeadowLoad());
    if(!meadowPack||terrainDisposed)return null;
    try{
      const resEpoch=nearResourcesEpoch;
      const made=await createMeadowGrass({device,shader,pack:meadowPack,region:activeRegion,heights,biome,beaches:proceduralPack?.beaches??null,port:proceduralPack?.port??null,city:proceduralPack?.city??null,board:proceduralPack?.board??null,inlandWater:proceduralPack?.inlandWater??null,elevation,nearDomain,resources:nearResources,clouds,format,samples,shadowFormat:activeLandShadows.format,shadowUniform:activeLandShadows.uniform,waterOptics:waterOpticsResolvedPromise,isMobile,worldOffset,trees:meadowTrees,dateMs:meadowDateMs,climate:meadowClimate});
      loadedMeadowPack=meadowPack;
      if(terrainDisposed){made?.destroy?.();return null;}
      if(nearResourcesEpoch!==resEpoch)made?.rebind?.(nearResources);
      meadowGrass=made;
      if(simDrought>0)meadowGrass?.setDrought?.(simDrought);
      if(craters)meadowGrass.bindCraters?.(craters);
      if(meadowGrass?.stats)Object.assign(meadowGrassStats,meadowGrass.stats);
      for(const sec of loadedSections.values())attachSectionMeadow(sec);
      return meadowGrass;
    }catch(error){meadowFailure=error.message;meadowGrassStats.error=meadowFailure;console.error('meadow continuum',error);return null;}
  })();
  let marineFlora=null;
  const startMarineFlora=()=>{
    if(terrainDisposed||marineFlora)return Promise.resolve(marineFlora);
    const resEpoch=nearResourcesEpoch;
    return createMarineFlora({
      device,shader,landUBO:uniform,elevationView:elevation.createView(),nearDomain,nearElevation,
      coastalField,oceanBridge,
      rockyShoreMask:proceduralPack?.beaches?.rockyShoreMask??null,
      rockyShoreSize:activeRegion?.biomeSize??0,
      climateProfile:activeClimate,
      region:activeRegion,
      resources:nearResources,clouds,waterOptics:waterOpticsResolvedPromise,
      format,samples,shadowFormat:activeLandShadows.format,shadowUniform:activeLandShadows.uniform,isMobile,
    }).then(made=>{
      if(terrainDisposed){made?.destroy?.();return null;}
      if(nearResourcesEpoch!==resEpoch)made?.rebind?.({resources:nearResources});
      made.setWorldOffset(worldOffset.x,worldOffset.z);
      if(cityAim)made.setAim(cityAim);
      marineFlora=made;
      return made;
    }).catch(error=>{console.error('marine flora continuum',error);return null;});
  };
  const marineFloraReadyPromise=(isMobile||isLateSpawn)?Promise.resolve(null):startMarineFlora();
  let marineFauna=null;
  const startMarineFauna=()=>{
    if(terrainDisposed||marineFauna)return Promise.resolve(marineFauna);
    const resEpoch=nearResourcesEpoch;
    return createMarineFauna({
      device,shader,landUBO:uniform,elevationView:elevation.createView(),nearDomain,nearElevation,
      coastalField,oceanBridge,
      rockyShoreMask:proceduralPack?.beaches?.rockyShoreMask??null,
      rockyShoreSize:activeRegion?.biomeSize??0,
      climateProfile:activeClimate,
      region:activeRegion,
      resources:nearResources,clouds,waterOptics:waterOpticsResolvedPromise,
      format,samples,shadowFormat:activeLandShadows.format,shadowUniform:activeLandShadows.uniform,isMobile,
    }).then(made=>{
      if(terrainDisposed){made?.destroy?.();return null;}
      if(nearResourcesEpoch!==resEpoch)made?.rebind?.({resources:nearResources});
      made.setWorldOffset(worldOffset.x,worldOffset.z);
      if(cityAim)made.setAim(cityAim);
      marineFauna=made;
      return made;
    }).catch(error=>{console.error('marine fauna continuum',error);return null;});
  };
  const marineFaunaReadyPromise=(isMobile||isLateSpawn)?Promise.resolve(null):startMarineFauna();
  const sceneryReady=Promise.all([forestReadyPromise,meadowReadyPromise,marineFloraReadyPromise,marineFaunaReadyPromise]).then(async()=>{
    // The forest and the meadow ready, whichever first: the litter under the trees.
    if(!terrainDisposed&&meadowTrees){meadowGrass?.setTrees?.(meadowTrees);for(const sec of loadedSections.values())sec.meadowGrass?.setTrees?.(meadowTrees);}
    if((isMobile||isLateSpawn)&&!terrainDisposed){
      const stepPause=isMobile?()=>mobilePause(250):terrainYieldFrame;
      await stepPause();
      if(!terrainDisposed&&!vineyardContinuum)await startVineyards();
      await stepPause();
      if(!terrainDisposed&&!marineFlora)await startMarineFlora();
      await stepPause();
      if(!terrainDisposed&&!marineFauna)await startMarineFauna();
      await stepPause();
      if(!terrainDisposed&&!herds)await startHerds();
      await stepPause();
      if(!terrainDisposed&&!tradeVessels)await startTradeVessels();
    }
    return true;
  });
  let tick=0;

  function regenerateTextureMips(tex,texSize){
    const mips=1+Math.log2(texSize);
    const mEnc=device.createCommandEncoder(),mPass=mEnc.beginComputePass();mPass.setPipeline(mipPipe);
    for(let m=1;m<mips;m++){
      mPass.setBindGroup(0,device.createBindGroup({layout:mipPipe.getBindGroupLayout(0),entries:[
        {binding:0,resource:tex.createView({baseMipLevel:m-1,mipLevelCount:1})},
        {binding:1,resource:tex.createView({baseMipLevel:m,mipLevelCount:1})},
      ]}));
      mPass.dispatchWorkgroups(Math.ceil((texSize>>m)/8),Math.ceil((texSize>>m)/8));
    }
    mPass.end();device.queue.submit([mEnc.finish()]);
  }

  function regenerateAlbedoMips(){
    regenerateTextureMips(albedo,activeRegion.albedoSize);
  }

  // Section-by-section continuous coastal world streaming
  const queuedSections=new Set();
  const plannedSections=new Set();
  const sectionQueue=[];
  let sectionStreamBusy=false;
  let sectionEpoch=0;
  let lastStreamCheckCam={x:NaN,z:NaN};
  let activeQueuePromise=null;

  const getSectionAt=(sx,sz,includePlanned=false)=>{
    if(sx===0&&sz===0){
      return {
        secX:0,
        secZ:0,
        region:activeRegion,
        heights,
        rawHeights:proceduralPack?.rawHeights||heights,
      };
    }
    const key=`${sx},${sz}`;
    const loaded=loadedSections.get(key);
    if(loaded)return loaded;
    if(includePlanned&&(queuedSections.has(key)||plannedSections.has(key))){
      return {planned:true,secX:sx,secZ:sz};
    }
    return null;
  };

  function doesNeighborBorderHaveLand(sx,sz){
    const checkEdge=(neighbor,edge)=>{
      if(!neighbor?.heights||!neighbor?.region?.size)return false;
      const nSize=neighbor.region.size;
      const nH=neighbor.rawHeights||neighbor.heights;
      const minCells=Math.max(4,Math.floor(nSize*0.05));
      let land=0;
      if(edge==='east'){
        const i1=Math.max(0,nSize-3);
        for(let j=0;j<nSize;j++)if(Math.max(nH[j*nSize+(nSize-1)],nH[j*nSize+i1])>0.25)land++;
      }else if(edge==='west'){
        const i1=Math.min(nSize-1,2);
        for(let j=0;j<nSize;j++)if(Math.max(nH[j*nSize],nH[j*nSize+i1])>0.25)land++;
      }else if(edge==='south'){
        const j1=Math.max(0,nSize-3);
        for(let i=0;i<nSize;i++)if(Math.max(nH[(nSize-1)*nSize+i],nH[j1*nSize+i])>0.25)land++;
      }else if(edge==='north'){
        const j1=Math.min(nSize-1,2);
        for(let i=0;i<nSize;i++)if(Math.max(nH[i],nH[j1*nSize+i])>0.25)land++;
      }
      return land>=minCells;
    };
    return (
      checkEdge(getSectionAt(sx-1,sz),'east')||
      checkEdge(getSectionAt(sx+1,sz),'west')||
      checkEdge(getSectionAt(sx,sz-1),'south')||
      checkEdge(getSectionAt(sx,sz+1),'north')
    );
  }

  function destroySectionRecord(rec){
    if(!rec)return;
    rec.disposed=true;
    // Unless a grown section has already taken its place.
    if(loadedSections.get(rec.key)===rec||!loadedSections.has(rec.key))landPiece(rec.key,null);
    portDamage?.capture(rec.port);
    rec.portFractures?.destroy();rec.portFractures=null;
    rec.meadowGrass?.destroy?.();rec.meadowGrass=null;
    rec.boardStamp?.dispose?.();rec.boardStamp=null;
    rec.uniform?.destroy?.();rec.uniform=null;
    rec.albedo?.destroy?.();rec.albedo=null;
    rec.biomeTexture?.destroy?.();rec.biomeTexture=null;
    rec.townField?.texture.destroy();rec.townField?.window.destroy();rec.townField=null;
    // Release heavy CPU height, biome, and cached tree/grove arrays so multi-region warps reclaim JS heap cleanly.
    rec._cachedForestPlanted=null;
    rec._cachedForestGrove=null;
    rec.heights=null;
    rec.rawHeights=null;
    rec.biome=null;
    rec.beaches=null;
    rec.port=null;
    rec.vegetation=null;
    rec.landKind=null;
  }

  function buildSectionGPURecord(secPack){
    const sReg=secPack.region;
    const sMesh=secPack.mesh;
    const sUniform=buffer(new Float32Array([sReg.x,sReg.z,sReg.span,0]),GPUBufferUsage.UNIFORM,`coastal section (${secPack.secX},${secPack.secZ}) domain`);
    const sAlbedoMips=1+Math.log2(sReg.albedoSize);
    const sAlbedo=device.createTexture({
      label:`coastal section (${secPack.secX},${secPack.secZ}) albedo`,
      size:[sReg.albedoSize,sReg.albedoSize],
      format:'rgba8unorm',
      mipLevelCount:sAlbedoMips,
      usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT,
    });
    device.queue.writeTexture({texture:sAlbedo},secPack.albedo,{bytesPerRow:sReg.albedoSize*4},[sReg.albedoSize,sReg.albedoSize]);
    regenerateTextureMips(sAlbedo,sReg.albedoSize);
    const sBiome=device.createTexture({
      label:`coastal section (${secPack.secX},${secPack.secZ}) biome`,
      size:[sReg.biomeSize,sReg.biomeSize],
      format:'r8unorm',
      usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({texture:sBiome},secPack.biome,{bytesPerRow:sReg.biomeSize},[sReg.biomeSize,sReg.biomeSize]);
    const sTownField=townField(secPack.port?.streets);
    const secOpaqueResources=[
      [0,{buffer:frameUBO}],[1,transView],[2,skyView],[3,sampler],[4,envCubeView],
      [5,lighting.createView()],[6,{buffer:sUniform}],[7,sAlbedo.createView()],
      [8,landSampler],[9,sBiome.createView()],
      [12,{buffer:nearDomain}],[13,nearAlbedo.createView()],
      ...sTownField.resources,...groundDetail.resources,...activeLandShadows.terrainResources,...neuralPbr.terrainResources,...ssrResources(),
    ];
    const submergedSecGroup=submerged?.bindGroup(landCaptureEntries(secOpaqueResources).map(([binding,resource])=>({binding,resource})));
    const rec={
      secX:secPack.secX,
      secZ:secPack.secZ,
      key:`${secPack.secX},${secPack.secZ}`,
      isMock:Boolean(secPack.isMock),
      state:secPack.state??(secPack.isMock?'mocked':'grown'),
      generationCount:secPack.generationCount??(secPack.isMock?0:1),
      elevationSource:secPack.elevationSource,
      connectedEdges:secPack.connectedEdges??null,
      region:sReg,
      heights:secPack.heights,
      rawHeights:secPack.rawHeights,
      biome:secPack.biome,
      beaches:secPack.beaches,
      port:secPack.port,
      vegetation:secPack.vegetation,
      // Kept only as compact 1-float/grid-point sand-kind array; the section's land draws through the continuum.
      landKind:secPack.landKind??landKind(sMesh?.vertices,Math.round(Math.sqrt(secPack.heights.length))),
      portFractures:null,
      uniform:sUniform,
      albedo:sAlbedo,
      biomeTexture:sBiome,
      townField:sTownField,
      resources:secOpaqueResources,
      // Its buildings shot down, drawn by the city's view with the section's own surfaces.
      cityGroup:bind(cityPipe,cityEntries(secOpaqueResources)),
      landGroup:bind(landPipe,landEntries(secOpaqueResources)),
      submergedGroup:submergedSecGroup,
      boardStamp:null,
      disposed:false,
    };
    if(secPack.board){
      createBoardStamp({device,shader,board:secPack.board}).then(stamp=>{
        if(terrainDisposed||rec.disposed){stamp.dispose();return;}
        rec.boardStamp=stamp;
        stamp.stamp(sAlbedo,sReg.albedoSize);
        regenerateTextureMips(sAlbedo,sReg.albedoSize);
      }).catch(()=>{});
    }
    landPiece(rec.key,landSectionSpec(rec));
    return rec;
  }

  let cachedPorts=null,portsDirty=true;
  function getActivePorts(){
    if(portsDirty||!cachedPorts){
      cachedPorts=proceduralPack?.port?[proceduralPack.port]:[];
      for(const sec of loadedSections.values())if(sec.port?.waterfront?.length||sec.port?.works?.length)cachedPorts.push(sec.port);
      portsDirty=false;
    }
    return cachedPorts;
  }

  function restitchNeighborSection(adjRec){
    if(!adjRec?.rawHeights||!proceduralPack)return;
    const sReg=adjRec.region;
    const prevConn=adjRec.connectedEdges;
    const prevHeights=adjRec.heights;
    restitchCoastalSection(
      adjRec,
      {...proceduralPack,region:activeRegion,heights,rawHeights:proceduralPack.rawHeights||heights},
      (sx,sz,inc)=>(sx===adjRec.secX&&sz===adjRec.secZ)?null:getSectionAt(sx,sz,inc),
      {taperUnconnectedOuter:true,refreshTextures:false,skipMesh:true}
    );
    let maxHeightDiff=Infinity;
    if(prevHeights&&adjRec.heights&&prevHeights.length===adjRec.heights.length){
      maxHeightDiff=0;
      for(let i=0;i<prevHeights.length;i++){
        const d=Math.abs(adjRec.heights[i]-prevHeights[i]);
        if(d>maxHeightDiff)maxHeightDiff=d;
      }
    }
    if(maxHeightDiff<=0.01&&prevHeights){
      adjRec.heights=prevHeights;
    }
    if(maxHeightDiff>0.05){
      adjRec._cachedForestPlanted=null;
    }
    if(adjRec.mesh?.vertices){adjRec.landKind=landKind(adjRec.mesh.vertices,Math.round(Math.sqrt(adjRec.heights.length)));adjRec.mesh=null;}
    if(maxHeightDiff>0.01){
      landPiece(adjRec.key,landSectionSpec(adjRec));
      craters?.invalidate(sReg);
    }
    const connSame=Boolean(prevConn&&adjRec.connectedEdges
      &&prevConn.west===adjRec.connectedEdges.west&&prevConn.east===adjRec.connectedEdges.east
      &&prevConn.north===adjRec.connectedEdges.north&&prevConn.south===adjRec.connectedEdges.south);
    // Skip expensive full biome/albedo/mip re-synthesis for temporary mock shells whose connected edges did not change.
    if(adjRec.isMock&&connSame)return;
    adjRec.biome=synthesizeCoastalBiome(sReg,adjRec.heights,adjRec.beaches,adjRec.port,null);
    device.queue.writeTexture({texture:adjRec.biomeTexture},adjRec.biome,{bytesPerRow:sReg.biomeSize},[sReg.biomeSize,sReg.biomeSize]);
    const rebuiltAlbedo=synthesizeCoastalAlbedo(sReg,adjRec.heights,adjRec.beaches,adjRec.port,adjRec.biome,null);
    device.queue.writeTexture({texture:adjRec.albedo},rebuiltAlbedo,{bytesPerRow:sReg.albedoSize*4},[sReg.albedoSize,sReg.albedoSize]);
    regenerateTextureMips(adjRec.albedo,sReg.albedoSize);
    adjRec.meadowGrass?.sync?.({region:sReg,heights:adjRec.heights,biome:adjRec.biome,beaches:adjRec.beaches,port:adjRec.port});
  }

  let treeRebuildTimer=null,treeRebuildEpoch=0,treeRebuildRunning=false,treeRebuildQueued=false,initialMocksSeeding=false,deferredInitialTreeRebuild=false;
  function rebuildNeighborTreeInstances(){
    if(terrainDisposed||!proceduralPack)return;
    if(treeRebuildTimer!==null){clearTimeout(treeRebuildTimer);treeRebuildTimer=null;}
    treeRebuildEpoch++;
    treeRebuildQueued=false;
    updateRegionalElevationGrid();
    if(forest&&forestPack){
      const extraSections=Array.from(loadedSections.values());
      proceduralPack.region=activeRegion;
      proceduralPack.heights=heights;
      proceduralPack.biome=biome;
      // Do NOT clear proceduralPack._cachedForestPlanted here: center section trees stay cached across neighbor streaming!
      const nextForestPack=retargetForestPackToProcedural(
        forestPack,
        proceduralPack,
        baseGroundSample,
        {isMobile,extraSections,maxRootCapacity:streamMaxRoots,climateProfile:activeClimate,stand:grovePack,rootCapacity,near:forestNear,owner:forestOwner}
      );
      forest.updatePack(nextForestPack);
      meadowTrees=meadowTreesOf(nextForestPack);
      meadowGrass?.setTrees?.(meadowTrees);
      for(const sec of loadedSections.values())sec.meadowGrass?.setTrees?.(meadowTrees);
      if(grovePack)Object.assign(forestStats.groves,forestHeld(nextForestPack));
      forestSectionsReleased=nextForestPack.sectionsReleased??0;forestHeldAt=forestNear??activeRegion;
      lastCamera=null;
    }
    if(vineyardContinuum&&proceduralPack?.board&&!tropicalSward){
      populateVineyards(proceduralPack.board,null,null,{focus:vineyardNear??activeRegion});
    }
  }
  function scheduleNeighborTreeRebuild(delayMs=120){
    if(terrainDisposed||!proceduralPack)return;
    if(initialMocksSeeding){deferredInitialTreeRebuild=true;return;}
    if(treeRebuildTimer!==null){clearTimeout(treeRebuildTimer);treeRebuildTimer=null;}
    if(treeRebuildRunning){treeRebuildQueued=true;return;}
    treeRebuildTimer=setTimeout(()=>{
      treeRebuildTimer=null;
      if(terrainDisposed||!proceduralPack)return;
      const myRun=++treeRebuildEpoch;
      treeRebuildRunning=true;
      treeRebuildQueued=false;
      (async()=>{
        try{
          updateRegionalElevationGrid();
          await terrainYieldFrame();
          if(terrainDisposed||myRun!==treeRebuildEpoch)return;
          if(forest&&forestPack){
            const extraSections=Array.from(loadedSections.values());
            proceduralPack.region=activeRegion;
            proceduralPack.heights=heights;
            proceduralPack.biome=biome;
            const nextForestPack=await retargetForestPackToProceduralAsync(
              forestPack,
              proceduralPack,
              baseGroundSample,
              {isMobile,extraSections,maxRootCapacity:streamMaxRoots,climateProfile:activeClimate,stand:grovePack,rootCapacity,near:forestNear,owner:forestOwner},
              ()=>terrainDisposed||myRun!==treeRebuildEpoch
            );
            if(!nextForestPack||terrainDisposed||myRun!==treeRebuildEpoch)return;
            forest.updatePack(nextForestPack);
            meadowTrees=meadowTreesOf(nextForestPack);
            meadowGrass?.setTrees?.(meadowTrees);
            for(const sec of loadedSections.values())sec.meadowGrass?.setTrees?.(meadowTrees);
            if(grovePack)Object.assign(forestStats.groves,forestHeld(nextForestPack));
            forestSectionsReleased=nextForestPack.sectionsReleased??0;forestHeldAt=forestNear??activeRegion;
            lastCamera=null;
          }
          if(vineyardContinuum&&proceduralPack?.board&&!tropicalSward){
            await terrainYieldFrame();
            if(!terrainDisposed&&myRun===treeRebuildEpoch){
              populateVineyards(proceduralPack.board,null,null,{focus:vineyardNear??activeRegion});
            }
          }
        }finally{
          treeRebuildRunning=false;
          if(treeRebuildQueued&&!terrainDisposed){treeRebuildQueued=false;scheduleNeighborTreeRebuild(80);}
        }
      })();
    },delayMs);
  }

  function rebindNearTownField(streets){
    const nextSize=streets?.size??1;
    if(activeTownField&&activeTownField.size===nextSize){
      activeTownField.updateInPlace(streets);
      return;
    }
    const oldTownField=activeTownField;
    activeTownField=townField(streets,nearTownWindow);
    nearResourcesEpoch++;
    nearResources=[...resources,[12,{buffer:nearDomain}],[13,nearAlbedo.createView()],...activeTownField.resources,...groundDetail.resources,...neuralPbr.terrainResources,...ssrResources()];
    cityGroup=bind(cityPipe,cityEntries(nearResources));
    submergedGroup=submerged?.bindGroup(landCaptureEntries(nearResources).map(([binding,resource])=>({binding,resource})));
    citySubmergedGroup=citySubmerged?.bindGroup(cityEntries(nearResources).map(([binding,resource])=>({binding,resource})));
    landContinuum?.rebind('0,0',bind(landPipe,landEntries(nearResources)),submergedGroup??null);
    boulderContinuum?.rebind(nearResources);
    vineyardContinuum?.rebind(nearResources);
    inlandWater?.rebind(nearResources);
    herds?.rebind(nearResources);
    meadowGrass?.rebind(nearResources);
    marineFlora?.rebind({resources:nearResources});
    marineFauna?.rebind({resources:nearResources});
    tradeVessels?.rebind(nearResources);
    // Keep replaced near town-ways textures alive until terrain disposal so in-flight async init can never UAF.
    if(oldTownField?.texture)retiredNearTownTextures.push(oldTownField.texture);
  }
  function setSSRResources(waterCopyView,hiZUniformBuf=null){
    if(terrainDisposed)return;
    activeSSRView=waterCopyView??ssrFallbackView;
    if(hiZUniformBuf)activeSSRHiZ=hiZUniformBuf;
    nearResourcesEpoch++;
    nearResources=[...resources,[12,{buffer:nearDomain}],[13,nearAlbedo.createView()],...activeTownField.resources,...groundDetail.resources,...neuralPbr.terrainResources,...ssrResources()];
    landContinuum?.rebind('0,0',bind(landPipe,landEntries(nearResources)),submergedGroup??null);
    inlandWater?.rebind(nearResources);
    for(const rec of loadedSections.values()){
      if(rec.disposed)continue;
      rec.resources=rec.resources.filter(([b])=>b!==27&&b!==28).concat(ssrResources());
      rec.landGroup=bind(landPipe,landEntries(rec.resources));
      landContinuum?.rebind(rec.key,rec.landGroup,rec.submergedGroup??null);
    }
  }

  function ensureMockSection(secX,secZ,{rebuildTrees=true}={}){
    if(terrainDisposed||!proceduralPack||(secX===0&&secZ===0))return null;
    if(Math.abs(secX)>4||Math.abs(secZ)>4)return null;
    const key=`${secX},${secZ}`;
    const existing=loadedSections.get(key);
    if(existing)return existing;
    const secPack=buildMockCoastalSection(
      {...proceduralPack,region:activeRegion,heights,rawHeights:proceduralPack.rawHeights||heights},
      secX,
      secZ,
      getSectionAt,
      {
        // A lattice of 2^k + 1 points a side, as the land's continuum cuts it.
        size:proceduralPack.regionalDem?65:33,
        biomeSize:64,
        albedoSize:proceduralPack.regionalDem?128:64,
        vegetationCandidates:isMobile?180:320,
        taperUnconnectedOuter:!isSyntheticRiverCorridor,
        skipStaticPalms:Boolean(forest&&forestPack),
        skipMesh:true,
      }
    );
    const rec=buildSectionGPURecord(secPack);
    loadedSections.set(key,rec);
    attachSectionMeadow(rec);
    for(const [dx,dz,adjEdge] of [[-1,0,'east'],[1,0,'west'],[0,-1,'south'],[0,1,'north']]){
      const adj=loadedSections.get(`${secX+dx},${secZ+dz}`);
      if(adj&&!adj.connectedEdges?.[adjEdge])restitchNeighborSection(adj);
    }
    craters?.invalidate(rec.region);
    if(rebuildTrees)rebuildNeighborTreeInstances();
    return rec;
  }

  function processSectionStreamQueue(){
    if(terrainDisposed||!proceduralPack||!sectionQueue.length)return activeQueuePromise;
    if(sectionStreamBusy&&activeQueuePromise)return activeQueuePromise;
    sectionStreamBusy=true;
    const myEpoch=sectionEpoch;
    // Synthesize neighboring coastal sections in topological distance order (cardinals before diagonals/2nd ring)
    // using real AWS Terrarium SRTM DEM geography (shared tile cache) so bays, islands, and lagoons appear directly.
    sectionQueue.sort((a,b)=>(Math.abs(a.secX)+Math.abs(a.secZ))-(Math.abs(b.secX)+Math.abs(b.secZ)));
    activeQueuePromise=(async()=>{
      let streamedCount=0,lastTreeRebuildCount=0;
      while(sectionQueue.length&&myEpoch===sectionEpoch){
        const {secX,secZ,wantRealDEM}=sectionQueue.shift();
        const key=`${secX},${secZ}`;
        const existing=loadedSections.get(key);
        try{
          if(!existing||existing.isMock){
            if(existing?.isMock)existing.state='generating';
            const useDem=Boolean(!isSyntheticRiverCorridor&&wantRealDEM&&search.get('realDEM')!=='off');
            const secPack=await generateCoastalNeighborSection(
              {...proceduralPack,region:activeRegion,heights,rawHeights:proceduralPack.rawHeights||heights},
              secX,
              secZ,
              (sx,sz,inc)=>(sx===secX&&sz===secZ)?null:getSectionAt(sx,sz,inc),
              {
                size:isMobile?65:257,
                biomeSize:isMobile?64:256,
                albedoSize:isMobile?128:512,
                vegetationCandidates:isMobile?1600:6400,
                useRealDEM:useDem,
                use1550:Boolean(discovery?.applied),
                taperUnconnectedOuter:!isSyntheticRiverCorridor,
                skipStaticPalms:Boolean(forest&&forestPack),
                skipMesh:true,
              }
            );
            if(myEpoch!==sectionEpoch)break;
            const prevRec=loadedSections.get(key);
            const rec=buildSectionGPURecord(secPack);
            rec.isMock=false;
            rec.state='grown';
            rec.generationCount=(prevRec?.generationCount??0)+1;
            loadedSections.set(key,rec);
            attachSectionMeadow(rec);
            if(prevRec)retireGPU(()=>destroySectionRecord(prevRec));
            queuedSections.delete(key);
            portsDirty=true;
            craters?.invalidate(rec.region);
            await terrainYieldFrame();
            if(myEpoch!==sectionEpoch||terrainDisposed)break;
            for(const [dx,dz] of [[-1,0],[1,0],[0,-1],[0,1]]){
              const adj=loadedSections.get(`${secX+dx},${secZ+dz}`);
              if(adj){
                restitchNeighborSection(adj);
                await terrainYieldFrame();
                if(myEpoch!==sectionEpoch||terrainDisposed)break;
              }
            }
            streamedCount++;
            if(streamedCount===4||sectionQueue.length===0){
              scheduleNeighborTreeRebuild(80);
              lastTreeRebuildCount=streamedCount;
            }
          }else{
            queuedSections.delete(key);
          }
        }catch{
          if(existing?.isMock&&loadedSections.get(key)===existing)existing.state='mocked';
          queuedSections.delete(key);
        }
        await terrainYieldFrame();
      }
      if(myEpoch===sectionEpoch&&streamedCount>lastTreeRebuildCount){
        scheduleNeighborTreeRebuild(80);
      }
      sectionStreamBusy=false;
      if(myEpoch===sectionEpoch&&sectionQueue.length)return processSectionStreamQueue();
      activeQueuePromise=null;
    })();
    return activeQueuePromise;
  }

  function enqueueCoastalSection(secX,secZ,{priority=false,wantRealDEM=true,deferProcess=false}={}){
    if(!proceduralPack||(secX===0&&secZ===0))return false;
    if(Math.abs(secX)>4||Math.abs(secZ)>4)return false;
    const key=`${secX},${secZ}`;
    const existing=loadedSections.get(key);
    if((existing&&!existing.isMock)||queuedSections.has(key))return false;
    if(existing?.isMock)existing.state='generating';
    queuedSections.add(key);
    const item={secX,secZ,wantRealDEM};
    if(priority)sectionQueue.unshift(item);
    else sectionQueue.push(item);
    if(!deferProcess)setTimeout(()=>processSectionStreamQueue(),20);
    return true;
  }

  const pendingMockQueue=[];
  const pendingMockKeys=new Set();
  let mockQueueBusy=false;
  function enqueueMockSection(secX,secZ){
    if(terrainDisposed||!proceduralPack||(secX===0&&secZ===0))return false;
    if(Math.abs(secX)>4||Math.abs(secZ)>4)return false;
    const key=`${secX},${secZ}`;
    if(loadedSections.has(key)||pendingMockKeys.has(key))return false;
    pendingMockKeys.add(key);
    pendingMockQueue.push({secX,secZ});
    if(!mockQueueBusy){
      mockQueueBusy=true;
      const myEpoch=sectionEpoch;
      (async()=>{
        let added=0;
        try{
          while(pendingMockQueue.length&&!terrainDisposed&&myEpoch===sectionEpoch){
            const item=pendingMockQueue.shift();
            const k=`${item.secX},${item.secZ}`;
            pendingMockKeys.delete(k);
            if(!loadedSections.has(k)){
              ensureMockSection(item.secX,item.secZ,{rebuildTrees:false});
              added++;
              await terrainYieldFrame();
            }
          }
        }finally{
          mockQueueBusy=false;
          if(added>0&&!terrainDisposed&&myEpoch===sectionEpoch)scheduleNeighborTreeRebuild(320);
        }
      })();
    }
    return true;
  }

  function seedInitialCoastalSections(){
    if(terrainDisposed||!proceduralPack)return;
    const myEpoch=sectionEpoch;
    let dirs;
    if(proceduralPack.regionalDem?.heights?.length){
      const ring=isMobile?1:2;
      dirs=[];
      for(let dz=-ring;dz<=ring;dz++){
        for(let dx=-ring;dx<=ring;dx++){
          if(dx===0&&dz===0)continue;
          dirs.push({dx,dz});
        }
      }
      dirs.sort((a,b)=>(Math.abs(a.dx)+Math.abs(a.dz))-(Math.abs(b.dx)+Math.abs(b.dz)));
    }else{
      dirs=detectCoastalContinuationDirs(
        proceduralPack.rawHeights||heights,
        activeRegion.size,
        activeRegion.shoreBearing,
        {seawardBearing:activeRegion.seawardBearing}
      );
    }
    const connectedCenter={
      west:loadedSections.has('-1,0')||dirs.some(d=>d.dx===-1&&d.dz===0),
      east:loadedSections.has('1,0')||dirs.some(d=>d.dx===1&&d.dz===0),
      north:loadedSections.has('0,-1')||dirs.some(d=>d.dx===0&&d.dz===-1),
      south:loadedSections.has('0,1')||dirs.some(d=>d.dx===0&&d.dz===1),
    };
    let bordersModified=false;
    if(connectedCenter.west||connectedCenter.east||connectedCenter.north||connectedCenter.south){
      const modified=prepareSectionConnectedBorders(heights,activeRegion.size,connectedCenter);
      if(proceduralPack.rawHeights&&proceduralPack.rawHeights!==heights){
        prepareSectionConnectedBorders(proceduralPack.rawHeights,activeRegion.size,connectedCenter);
      }
      if(modified){
        bordersModified=true;
        proceduralPack._cachedForestPlanted=null;
        device.queue.writeTexture({texture:elevation},heights,{bytesPerRow:activeRegion.size*4},[activeRegion.size,activeRegion.size]);
        centerLandKind=computeCoastalLandKind(activeRegion,heights,proceduralPack.beaches,null,proceduralPack.port,proceduralPack.rawHeights||heights);
        landCentre(proceduralPack.port?.riverCut);
        craters?.invalidate(activeRegion);
      }
    }
    for(const {dx,dz} of dirs){
      if((dx!==0||dz!==0)&&Math.abs(dx)<=4&&Math.abs(dz)<=4)plannedSections.add(`${dx},${dz}`);
    }
    // Spread mock section synthesis across rendered frames (1 section per frame) instead of blocking one frame for 1+ seconds.
    initialMocksSeeding=true;
    deferredInitialTreeRebuild=false;
    (async()=>{
      let addedMocks=0;
      try{
        for(const {dx,dz} of dirs){
          if(terrainDisposed||myEpoch!==sectionEpoch)return;
          if(!loadedSections.has(`${dx},${dz}`)){
            ensureMockSection(dx,dz,{rebuildTrees:false});
            addedMocks++;
            await terrainYieldFrame();
          }
        }
      }finally{
        if(myEpoch===sectionEpoch){
          plannedSections.clear();
          initialMocksSeeding=false;
        }
      }
      if(!terrainDisposed&&myEpoch===sectionEpoch&&(addedMocks||bordersModified||deferredInitialTreeRebuild)){
        deferredInitialTreeRebuild=false;
        scheduleNeighborTreeRebuild(220);
      }
    })();
  }

  function resetStreamedSections(){
    sectionEpoch++;
    initialMocksSeeding=false;
    deferredInitialTreeRebuild=false;
    sectionQueue.length=0;
    queuedSections.clear();
    plannedSections.clear();
    pendingMockQueue.length=0;
    pendingMockKeys.clear();
    activeQueuePromise=null;
    for(const rec of loadedSections.values())destroySectionRecord(rec);
    loadedSections.clear();
    portsDirty=true;
    lastStreamCheckCam={x:NaN,z:NaN};
    scheduleNeighborTreeRebuild(120);
    seedInitialCoastalSections();
  }

  function enterPlayerPosition(lx,lz,{deferProcess=false,syncMocks=false}={}){
    if(terrainDisposed||!proceduralPack||!Number.isFinite(lx)||!Number.isFinite(lz)){
      return {parcelsGrown:0,sectionsQueued:0,mocksSeeded:0};
    }
    // A town grows by its board's own life (js/board-life.js), laid again as it grows: nothing else grows one.
    const parcelsGrown=0;

    const span=activeRegion.span;
    const halfSpan=span*0.5;
    const pSecX=Math.round((lx-activeRegion.x)/span);
    const pSecZ=Math.round((lz-activeRegion.z)/span);
    let sectionsQueued=0;
    let addedMocks=0;
    for(let dz=-1;dz<=1;dz++){
      for(let dx=-1;dx<=1;dx++){
        const sx=pSecX+dx,sz=pSecZ+dz;
        if(Math.abs(sx)>4||Math.abs(sz)>4)continue;
        const secCx=activeRegion.x+sx*span;
        const secCz=activeRegion.z+sz*span;
        const borderDist=Math.hypot(Math.max(0,Math.abs(lx-secCx)-halfSpan),Math.max(0,Math.abs(lz-secCz)-halfSpan));
        if(borderDist>1600)continue;
        const isCurrentSection=sx===pSecX&&sz===pSecZ;
        if(sx!==0||sz!==0){
          const key=`${sx},${sz}`;
          const existing=loadedSections.get(key);
          const inMosaicEnvelope=Boolean(proceduralPack.regionalDem)||(Math.abs(sx)<=2&&Math.abs(sz)<=2);
          if((!existing||existing.isMock)&&!queuedSections.has(key)){
            if(existing?.isMock||isCurrentSection||inMosaicEnvelope||doesNeighborBorderHaveLand(sx,sz)){
              if(enqueueCoastalSection(sx,sz,{priority:isCurrentSection,wantRealDEM:true,deferProcess})){
                sectionsQueued++;
              }
            }
          }
        }
        for(const [cx,cz] of [[-1,0],[1,0],[0,-1],[0,1]]){
          const nx=sx+cx,nz=sz+cz;
          if((nx===0&&nz===0)||Math.abs(nx)>4||Math.abs(nz)>4)continue;
          const nKey=`${nx},${nz}`;
          const adjInMosaic=Boolean(proceduralPack.regionalDem)||(Math.abs(nx)<=2&&Math.abs(nz)<=2);
          if(!loadedSections.has(nKey)&&!queuedSections.has(nKey)&&!plannedSections.has(nKey)&&(adjInMosaic||doesNeighborBorderHaveLand(nx,nz))){
            if(syncMocks){
              ensureMockSection(nx,nz,{rebuildTrees:false});
              addedMocks++;
            }else if(enqueueMockSection(nx,nz)){
              addedMocks++;
            }
          }
        }
      }
    }
    if(syncMocks&&addedMocks)scheduleNeighborTreeRebuild(80);
    return {parcelsGrown,sectionsQueued,mocksSeeded:addedMocks};
  }

  checkPlayerFrontierEntry=camera=>{
    if(!proceduralPack||!camera||!Number.isFinite(camera.playerX)||!Number.isFinite(camera.playerZ))return;
    const lx=camera.playerX-worldOffset.x,lz=camera.playerZ-worldOffset.z;
    if(Math.hypot(lx-activeRegion.x,lz-activeRegion.z)>activeRegion.span*3.8)return;
    if(Math.hypot(lx-lastStreamCheckCam.x,lz-lastStreamCheckCam.z)<140)return;
    lastStreamCheckCam={x:lx,z:lz};
    enterPlayerPosition(lx,lz,{syncMocks:false});
  };

  const whenStartupSettled=(fn,delayMs=60)=>{
    const check=()=>{
      if(terrainDisposed)return;
      if(typeof window!=='undefined'&&window.oceanStartup?.state==='loading'){
        setTimeout(check,80);
        return;
      }
      setTimeout(()=>{if(!terrainDisposed)fn();},delayMs);
    };
    setTimeout(check,delayMs);
  };
  const willAutoUpgrade1550=Boolean(proceduralPack&&!preloaded1550&&search.get('discover')!=='1'&&search.get('era')!=='2026');
  if(proceduralPack&&!willAutoUpgrade1550){
    initialMocksSeeding=true;
    whenStartupSettled(()=>seedInitialCoastalSections(),60);
  }

  let baseSnapshot=proceduralPack&&!preloaded1550?{
    region:activeRegion,
    heights:new Float32Array(proceduralPack.surveyHeights??heights),
    rawHeights:proceduralPack.rawHeights?new Float32Array(proceduralPack.rawHeights):new Float32Array(heights),
    regionalDem:proceduralPack.regionalDem??null,
    biome:new Uint8Array(biome),
    albedo:proceduralPack.albedo?new Uint8Array(proceduralPack.albedo):null,
    landKind:centerLandKind?new Float32Array(centerLandKind):null,
    vegetation:proceduralPack.vegetation,
    beaches:proceduralPack.beaches,
    views:proceduralPack.views,
    port:proceduralPack.port,
  }:null;

  let fabricEpoch=0;
  let refreshBoardFabricFn=null;

  function applyUpgradedPack(upgradedPack,boat=null,isUpgraded=true){
    if(terrainDisposed||!proceduralPack||!upgradedPack?.heights||!(upgradedPack?.mesh||upgradedPack?.landKind))return false;
    fabricEpoch++;
    proceduralPack._cachedForestPlanted=null;
    upgradedPack._cachedForestPlanted=null;
    if(upgradedPack.regionalDem)proceduralPack.regionalDem=upgradedPack.regionalDem;
    portsDirty=true;
    if(upgradedPack.region){
      const nextSpan=upgradedPack.region.span||activeRegion.span;
      const nextBearing=Number.isFinite(upgradedPack.region.shoreBearing)?upgradedPack.region.shoreBearing:activeRegion.shoreBearing;
      const nextSeaward=Number.isFinite(upgradedPack.region.seawardBearing)?upgradedPack.region.seawardBearing:activeRegion.seawardBearing;
      if(nextSpan!==activeRegion.span||nextBearing!==activeRegion.shoreBearing||nextSeaward!==activeRegion.seawardBearing){
        activeRegion=Object.freeze({...activeRegion,span:nextSpan,shoreBearing:nextBearing,seawardBearing:nextSeaward});
        proceduralPack.region=activeRegion;
        device.queue.writeBuffer(uniform,0,new Float32Array([activeRegion.x,activeRegion.z,activeRegion.span,0.22]));
        coastalField?.invalidate();
      }
    }
    if(upgradedPack.views)proceduralPack.views=upgradedPack.views;
    if(upgradedPack.port)proceduralPack.port=upgradedPack.port;
    if(upgradedPack.beaches)proceduralPack.beaches=upgradedPack.beaches;
    if(upgradedPack.vegetation){
      proceduralPack.vegetation=upgradedPack.vegetation;
    }
    if(upgradedPack.rawHeights)proceduralPack.rawHeights=upgradedPack.rawHeights;
    if(upgradedPack.elevationSource)proceduralPack.elevationSource=upgradedPack.elevationSource;
    heights.set(upgradedPack.heights);
    syncOldWorldHeights(heights,{
      surveyHeights:upgradedPack.surveyHeights??null,
      port:upgradedPack.port??proceduralPack.port,
      country:upgradedPack.port?._resolvedCountry??null,
    });
    device.queue.writeTexture({texture:elevation},heights,{bytesPerRow:activeRegion.size*4},[activeRegion.size,activeRegion.size]);
    if(upgradedPack.biome&&upgradedPack.biome.byteLength===biome.byteLength){
      biome.set(upgradedPack.biome);
      device.queue.writeTexture({texture:biomeTexture},biome,{bytesPerRow:activeRegion.biomeSize},[activeRegion.biomeSize,activeRegion.biomeSize]);
    }
    if(upgradedPack.albedo){
      device.queue.writeTexture({texture:albedo},upgradedPack.albedo,{bytesPerRow:activeRegion.albedoSize*4},[activeRegion.albedoSize,activeRegion.albedoSize]);
      regenerateAlbedoMips();
      // A board on the new ground is stamped as soon as its tables are on the GPU; the queue keeps the order.
      boardStamp?.dispose();boardStamp=null;
      if(upgradedPack.board)createBoardStamp({device,shader,board:upgradedPack.board}).then(stamp=>{
        if(terrainDisposed){stamp.dispose();return;}
        boardStamp=stamp;stamp.stamp(albedo,activeRegion.albedoSize);regenerateAlbedoMips();
      }).catch(()=>{});
    }
    if(upgradedPack.mesh?.vertices){
      centerLandKind=landKind(upgradedPack.mesh.vertices,activeRegion.size);
      upgradedPack.mesh=null;
    }else if(upgradedPack.landKind){
      centerLandKind=upgradedPack.landKind;
    }
    // A coast laid out wider or narrower puts every piece of land on another grid.
    if(landGrid.g!==activeRegion.span/1024){landBakeEpoch++;landGrid=landGridFor();landContinuum?.regrid(landGrid);for(const key of landSpecs.keys())landDirty.add(key);}
    rebindNearTownField(upgradedPack.port?.streets);
    landCentre(proceduralPack.port?.riverCut);
    inlandWaterSampler=createInlandWaterSampler(upgradedPack.port?.country??null);
    inlandWater?.setGeometry(upgradedPack.inlandWater??null);
    herds?.setBridges?.(upgradedPack.port?.country?.bridges??null);
    herds?.setHerds(upgradedPack.herds??null);
    meadowGrass?.sync({region:activeRegion,heights,biome,beaches:proceduralPack.beaches??null,port:proceduralPack.port??null,city:upgradedPack.city??proceduralPack.city??null,board:upgradedPack.board??proceduralPack.board??null,inlandWater:upgradedPack.inlandWater??proceduralPack.inlandWater??null});
    populateVineyards(upgradedPack.board??proceduralPack.board??null,upgradedPack.city??proceduralPack.city??null,proceduralPack.port??null);
    if(upgradedPack.port?.country?.board){
      tradeVessels?.setTraffic(null,activeRegion,upgradedPack.port.country.riverReaches??[],upgradedPack.port.country.places??[],{heights,region:activeRegion,port:upgradedPack.port,bridges:upgradedPack.port.country.bridges??[],preserveSnapshot:true,inlandWaterAt:(wx,wz)=>inlandWaterSampler?inlandWaterSampler(wx-worldOffset.x,wz-worldOffset.z):null});
    }
    proceduralPack.surveyHeights=upgradedPack.surveyHeights??null;
    const registeredBoard=!upgradedPack.city?(bakedBoardFor(activeRegion)?.board??null):null;
    proceduralPack.inlandWater=upgradedPack.inlandWater??null;
    proceduralPack.herds=upgradedPack.herds??null;
    if(registeredBoard&&refreshBoardFabricFn){
      // A runtime-founded board arrived while the 1550 terrain upgrade was running: re-lay it on the new heights
      // instead of leaving pre-upgrade building elevations floating over the upgraded terrain.
      portDamage?.capture(proceduralPack?.port);
      proceduralPack.board=null;
      proceduralPack.city=null;
      cityStruckIndices.clear();cityHitIndices.clear();
      setCityBuildings(null).catch(error=>console.warn('city continuum',error));
      activeCity=null;cityTargets=null;
      portFractures?.destroy();portFractures=null;
      refreshBoardFabricFn(registeredBoard).catch(error=>console.warn('board fabric refresh',error));
    }else{
      proceduralPack.board=upgradedPack.board??null;
      proceduralPack.city=upgradedPack.city??null;
      if(upgradedPack.port)upgradedPack.port.city=upgradedPack.city??null;
      if(proceduralPack.port)proceduralPack.port.city=proceduralPack.city??null;
      // The city is laid out again on the new ground, whole; what was shot down is put back from the record.
      portDamage?.capture(proceduralPack?.port);
      cityStruckIndices.clear();cityHitIndices.clear();
      setCityBuildings(upgradedPack).catch(error=>console.warn('city continuum',error));
      activeCity=upgradedPack.city??null;cityTargets=cityTargetsFor(activeCity,upgradedPack.port);
      portFractures?.destroy();
      portFractures=portFracturesFor(upgradedPack.port,cityTargets);
      portFractures?.restoreNow().catch((error)=>console.error('Port damage restore failed',error));
    }

    boulderContinuum?.setArchetypePool?.(activeGeology().boulderArchetypes);
    writeNearDomainUniform();
    groundPatches=createGroundCoverPatches(activeRegion,baseGroundSample,null);
    groundStats.patches=groundPatches.length;
    clearGroundResidency();
    coastalField?.setClarity?.(coastalClarity(activeRegion.latitude??0,activeRegion.coastalArchetype));
    marineFlora?.setRockyShore?.(proceduralPack?.beaches?.rockyShoreMask??null,activeRegion?.biomeSize??0);
    marineFlora?.setBiome?.(activeClimate,activeRegion);
    marineFauna?.setRockyShore?.(proceduralPack?.beaches?.rockyShoreMask??null,activeRegion?.biomeSize??0);
    marineFauna?.setBiome?.(activeClimate,activeRegion);
    lastCamera=null;
    tick=0;

    resetStreamedSections();
    craters?.invalidate();
    if(boat&&Number.isFinite(boat.x)&&Number.isFinite(boat.z)){
      const draft=boat.hydrodynamics?.draft??2.1;
      const lx=boat.x-worldOffset.x,lz=boat.z-worldOffset.z;
      if(heightSample(lx,lz)>-draft*1.15){
        const safe=safeLandfallStart(heights,{x:lx,z:lz,heading:boat.heading??0},boat,activeRegion,heightSample);
        boat.x=safe.x+worldOffset.x;boat.z=safe.z+worldOffset.z;
      }
    }
    discovery.applied=Boolean(isUpgraded);
    discovery.status=isUpgraded?'applied':'reverted';
    notifyDiscovery();
    return true;
  }


  const discoveryListeners=new Set();
  const discovery={
    enabled:Boolean(proceduralPack),
    status:preloaded1550?'applied':proceduralPack?'checking':'none',
    isFirstExplorer:false,
    isCurated1550:Boolean(isKnownSpanishMain),
    applied:Boolean(preloaded1550),
    visits:preloaded1550?.visits||1,
    message:preloaded1550?`1550 historical territory charted · Mariner #${preloaded1550.visits||1}`:'',
    stats:preloaded1550?.upgradedPack?.territory1550||null,
    upgradedPack:preloaded1550?.upgradedPack||null,
    climate:activeClimate,
    forestPackKind:useSubtropicalForest?'subtropical':useNorthernForest?'northern':'temperate',
    subscribe(fn){
      discoveryListeners.add(fn);
      fn(discovery);
      return ()=>discoveryListeners.delete(fn);
    },
    swapToUpgraded(boat=null){
      if(!discovery.upgradedPack){
        discovery.upgradedPack=build1550HistoricalTerritoryPack( { ...proceduralPack, heights: baseSnapshot ? baseSnapshot.heights : proceduralPack.heights });
        discovery.stats=discovery.upgradedPack.territory1550;
      }
      return applyUpgradedPack(discovery.upgradedPack,boat,true);
    },
    revertToBase(boat=null){
      if(!baseSnapshot&&proceduralPack){
        baseSnapshot=generateProceduralCoastalPack(activeRegion,{...proceduralGridOpts,deferSynthesis:false});
      }
      if(!baseSnapshot)return false;
      return applyUpgradedPack(baseSnapshot,boat,false);
    },
    toggleUpgraded(boat=null){
      return discovery.applied?discovery.revertToBase(boat):discovery.swapToUpgraded(boat);
    },
  };
  function notifyDiscovery(){
    for(const fn of discoveryListeners){
      try{fn(discovery);}catch{/* ignore UI listener error */}
    }
  }

  if(proceduralPack&&search.get('publicClimate')!=='off'){
    fetchPublicClimateProfile(activeRegion.latitude,activeRegion.longitude,{region:activeRegion}).then(liveClimate=>{
      if(terrainDisposed||!liveClimate)return;
      const prevClimate=activeClimate;
      const prevKoppen=prevClimate?.koppenCode;
      activeClimate=liveClimate;
      discovery.climate=liveClimate;
      const densityDiff=Math.abs((liveClimate.canopyDensityMultiplier??1)-(prevClimate?.canopyDensityMultiplier??1));
      const climateChanged=liveClimate.koppenCode!==prevKoppen||densityDiff>=0.08;
      if(climateChanged){
        proceduralPack._cachedForestPlanted=null;
        for(const sec of loadedSections.values())sec._cachedForestPlanted=null;
        scheduleNeighborTreeRebuild(180);
      }
      if(liveClimate.source==='nasa-power-climatology'||climateChanged){
        notifyDiscovery();
      }
    }).catch(()=>{/* retain fallback climate */});
  }

  if(proceduralPack&&!preloaded1550&&!isSyntheticRiverCorridor&&search.get('realDEM')!=='off'){
    const forceFirstExplorer=search.get('discover')==='1';
    const autoApply1550=!forceFirstExplorer&&search.get('era')!=='2026';
    whenStartupSettled(()=>{
      if(terrainDisposed)return;
      runLandfallDiscoveryPipeline({ ...proceduralPack, heights: baseSnapshot.heights },{
        forceFirstExplorer,
        snapToCoast:!options?.lateSpawn,
        onFirstExplorer(info){
          discovery.status='charting';
          discovery.isFirstExplorer=true;
          discovery.message=`You are the first mariner to sail to ${info.name} (${info.coordLabel}). Reconstructing 1550 historical territory…`;
          notifyDiscovery();
        },
        onProgress(prog){
          discovery.status='charting';
          discovery.message=prog.message;
          notifyDiscovery();
        },
        onUpgradeReady(res){
          discovery.status='ready';
          discovery.isFirstExplorer=!autoApply1550;
          discovery.visits=1;
          discovery.upgradedPack=res.upgradedPack;
          discovery.stats=res.stats;
          discovery.message=`Congratulations on your discovery! The 1550 historical territory for ${res.name} is ready.`;
          if(autoApply1550){
            discovery.swapToUpgraded();
          }else{
            notifyDiscovery();
          }
        },
        onCachedReady(res){
          discovery.status='cached';
          discovery.isFirstExplorer=false;
          discovery.visits=res.visits;
          discovery.upgradedPack=res.upgradedPack;
          discovery.stats=res.stats;
          discovery.message=`1550 historical territory charted · Mariner #${res.visits}`;
          if(autoApply1550){
            discovery.swapToUpgraded();
          }else{
            notifyDiscovery();
          }
        },
      }).catch(()=>{
        if(willAutoUpgrade1550&&!loadedSections.size&&!queuedSections.size)seedInitialCoastalSections();
      });
    },120);
  }

  function isSectionVisible(secRegion,cam=lastCamera,matrix=lastView,maxDist=Infinity){
    if(!secRegion)return false;
    const span=secRegion.span??8192,half=span*0.5;
    const secX=secRegion.x+worldOffset.x,secZ=secRegion.z+worldOffset.z;
    if(cam&&Number.isFinite(cam.x)&&Number.isFinite(cam.z)){
      const dx=Math.max(secX-half-cam.x,0,cam.x-(secX+half));
      const dz=Math.max(secZ-half-cam.z,0,cam.z-(secZ+half));
      if(dx*dx+dz*dz>maxDist*maxDist)return false;
    }
    if(matrix&&matrix.length>=16&&cam&&Number.isFinite(cam.x)){
      const peakH=Math.max(480,secRegion.peakElevationMetres??480);
      const midY=(peakH-50)*0.5,halfY=(peakH+150)*0.5;
      const p=[secX-cam.x,midY-(cam.y??6),secZ-cam.z];
      const radius=Math.hypot(half,halfY,half);
      for(const[axis,sign]of[[0,-1],[0,1],[1,-1],[1,1],[3,0]]){
        const ax=matrix[3]+(axis===3?0:sign*matrix[axis]);
        const ay=matrix[7]+(axis===3?0:sign*matrix[4+axis]);
        const az=matrix[11]+(axis===3?0:sign*matrix[8+axis]);
        const d=matrix[15]+(axis===3?0:sign*matrix[12+axis]);
        if(ax*p[0]+ay*p[1]+az*p[2]+d<-radius*Math.hypot(ax,ay,az))return false;
      }
    }
    return true;
  }

  // Anything saved as ruined is a ruin before the port is first seen.
  await portFractures?.restoreNow();
  craters=createLandCraters({device,computePipe,ledger:craterLedger,maxLayers:isMobile?96:384,firstLayers:isMobile?4:32,region:activeRegion,
    sectionAt(x,z){
      const sx=Math.round((x-activeRegion.x)/activeRegion.span),sz=Math.round((z-activeRegion.z)/activeRegion.span);
      if(sx===0&&sz===0)return 'main';
      return loadedSections.has(`${sx},${sz}`)?`${sx},${sz}`:null;
    },
    groundAt:(x,z)=>groundSample(x,z),
    surfaceAt:(x,z)=>baseGroundSample(x,z),
  });
  meadowGrass?.bindCraters?.(craters);
  // The land's cut and draw, its pits read from the crater tiles in the same draw.
  const landShared=()=>[...craters.resources(),...landBanks.resources()];
  landContinuum=createLandContinuum({device,pipelines:await requestLandContinuumPipelines({device,shader}),view:landPipe,capture:submerged??null,frame:frameUBO,grid:landGrid,shared:landShared(),profile:'land'});
  landClouds=clouds.bindVolume(landPipe,'shadow');
  landContinuum.setWorldOffset(worldOffset.x,worldOffset.z);
  craters.onReallocate(()=>landContinuum?.setShared(landShared()));
  landBanks.onChange(()=>landContinuum?.setShared(landShared()));
  landFlush();
  const recentBlastRings=[];
  const EMPTY_BALLISTIC_LIST=[];
  let lastBallisticClock=0;
  let hadActiveBallistics=false;
  function recordBlastRing(wx,wz,strength=1,hot=false,wy=null){
    const lx=wx-worldOffset.x,lz=wz-worldOffset.z;
    const y=Number.isFinite(wy)?wy:baseGroundSample(lx,lz);
    recentBlastRings.push({x:lx,y,z:lz,t0:lastBallisticClock,maxAge:2.2,strength,speed:26.0,hot:Boolean(hot)});
    if(recentBlastRings.length>16)recentBlastRings.splice(0,recentBlastRings.length-16);
  }
  async function refreshBoardFabric(nextBoardJson){
    if(terrainDisposed||!proceduralPack||!nextBoardJson)return false;
    const myEpoch=++fabricEpoch;
    const portObj=proceduralPack.port;
    if(!proceduralPack.surveyHeights)proceduralPack.surveyHeights=heights.slice();
    const country=refreshOldWorldBoardCountry(nextBoardJson,activeRegion,heights,portObj,proceduralPack.surveyHeights);
    if(!country)return false;
    // Capture current building & prop damage before board fabric replacement mutates portObj.props or destroys fractures.
    portDamage?.capture(portObj);
    device.queue.writeTexture({texture:elevation},heights,{bytesPerRow:activeRegion.size*4},[activeRegion.size,activeRegion.size]);
    const nextBaseCity=oldWorldCityOf(country.plan);
    if(portObj){
      portObj._resolvedCountry=country;
      portObj.city=nextBaseCity;
      portObj.country={
        board:country.board??null,
        places:country.places??null,
        seat:country.seat??null,
        riverReaches:country.riverReaches??null,
        ponds:country.ponds??null,
        bridges:country.bridges??null,
        rebuildHerds:country.rebuildHerds??null,
        chimneys:country.chimneys??[],
        burningSites:country.burningSites??[],
        forgeLights:country.forgeLights??[],
        constructionYards:country.constructionYards??[],
        windmillClearings:country.windmillClearings??[],
      };
      portObj.riverCut=country.riverCut??null;
      if(country.watch)portObj.watch=country.watch;
      // Its works and its waterfront as the board stands them now; the dock, ways and props are read from them again.
      portObj.works=country.works??[];
      portObj.circuits=country.circuits??[];
      portObj.furniture=country.furniture??[];
      settlePortOnWaterfront(portObj,heights,activeRegion,country.waterfront??[]);
      const sampleGround=(x,z)=>terrainSurfaceSample(heights,x,z,activeRegion);
      const streetObstacles={
        lots:country.plan?.lots??null,
        rivers:country.board?.rivers??null,
        origin:country.board?.origin??null,
        wallCurtains:country.wallCurtains??null,
        gates:country.plan?.gates??null,
      };
      const streetWaterAt=createInlandWaterSampler(portObj?.country??null);
      portObj.streets=layTownStreets(portObj,sampleGround,{suppressSyntheticCountryRoads:true,obstacles:streetObstacles,inlandWaterAt:streetWaterAt});
      portObj.streetsOwn=null;
      portObj.streetsTown=null;
      portObj.props=layPortProps(portObj,sampleGround);
      portObj.urbanClutter=layUrbanClutter(portObj,sampleGround);
      if(country.plan?.paving?.length){
        portObj.streets=paveCityStreets(portObj.streets,country.plan.paving,{
          lots:country.plan.lots,
          waterfront:portObj.waterfront,
          works:portObj.works,
          paving:scenePavingProfile(activeRegion,portObj),
        });
      }
      rebindNearTownField(portObj.streets);
    }
    proceduralPack.board=country.board??null;
    proceduralPack.inlandWater=country.inlandWater??null;
    proceduralPack.city=nextBaseCity;
    proceduralPack.herds=country.herds??null;
    const nextBiome=synthesizeCoastalBiome(activeRegion,heights,proceduralPack.beaches,portObj);
    biome.set(nextBiome);
    proceduralPack.biome=biome;
    device.queue.writeTexture({texture:biomeTexture},biome,{bytesPerRow:activeRegion.biomeSize},[activeRegion.biomeSize,activeRegion.biomeSize]);
    proceduralPack.albedo=synthesizeCoastalAlbedo(activeRegion,heights,proceduralPack.beaches,portObj,biome);
    proceduralPack.vegetation=seedCoastalVegetation(activeRegion,heights,biome,proceduralPack.beaches,portObj);
    // The board cut its rivers into the lattice again and meshed their banks anew: the land is baked from both.
    landCentre(portObj?.riverCut);
    craters?.invalidate(activeRegion);
    inlandWaterSampler=createInlandWaterSampler(portObj?.country??null);
    inlandWater?.setGeometry?.(proceduralPack.inlandWater??null);
    herds?.setBridges?.(portObj?.country?.bridges??null);
    herds?.setHerds?.(proceduralPack.herds??null);
    if(proceduralPack.albedo){
      device.queue.writeTexture({texture:albedo},proceduralPack.albedo,{bytesPerRow:activeRegion.albedoSize*4},[activeRegion.albedoSize,activeRegion.albedoSize]);
    }
    boardStamp?.dispose();boardStamp=null;
    if(proceduralPack.board){
      const stamp=await createBoardStamp({device,shader,board:proceduralPack.board});
      if(terrainDisposed||fabricEpoch!==myEpoch){stamp.dispose();return false;}
      boardStamp=stamp;
      boardStamp.stamp(albedo,activeRegion.albedoSize);
    }
    if(terrainDisposed||fabricEpoch!==myEpoch)return false;
    regenerateAlbedoMips();
    boulderContinuum?.setArchetypePool?.(activeGeology().boulderArchetypes);
    writeNearDomainUniform();
    groundPatches=createGroundCoverPatches(activeRegion,baseGroundSample,null);
    groundStats.patches=groundPatches.length;
    clearGroundResidency();
    coastalField?.setClarity?.(coastalClarity(activeRegion.latitude??0,activeRegion.coastalArchetype));
    marineFlora?.setRockyShore?.(proceduralPack?.beaches?.rockyShoreMask??null,activeRegion?.biomeSize??0);
    marineFlora?.setBiome?.(activeClimate,activeRegion);
    marineFauna?.setRockyShore?.(proceduralPack?.beaches?.rockyShoreMask??null,activeRegion?.biomeSize??0);
    marineFauna?.setBiome?.(activeClimate,activeRegion);
    rebuildNeighborTreeInstances();
    portDamage?.capture(portObj);
    cityStruckIndices.clear();cityHitIndices.clear();
    setCityBuildings(proceduralPack).catch(error=>console.warn('city continuum',error));
    activeCity=proceduralPack.city??null;cityTargets=cityTargetsFor(activeCity,portObj);
    portFractures?.destroy();
    portFractures=portFracturesFor(portObj,cityTargets);
    portFractures?.restoreNow().catch((error)=>console.error('Port damage restore failed',error));
    meadowGrass?.sync?.({
      region:activeRegion,heights,biome,beaches:proceduralPack.beaches??null,port:portObj??null,
      city:proceduralPack.city??null,board:proceduralPack.board??null,inlandWater:proceduralPack.inlandWater??null,
    });
    populateVineyards(proceduralPack.board??null);
    return true;
  }
  refreshBoardFabricFn=refreshBoardFabric;
  let onTerrainPageHide=null;
  const terrainApi={
    waterGroup:(pipe,groupIndex=2)=>coastalField.waterGroup(pipe,groupIndex),
    get turbidityScale(){return Math.min(2.0,coastalTurbidityScale(activeRegion.latitude??0,activeRegion.coastalArchetype)+(activeGeology().coastalTurbidityBoost??0));},
    get cdom(){return Math.max(0,Math.min(1.45,coastalCdom(activeRegion.latitude??0,activeRegion.coastalArchetype)+(activeGeology().coastalCdomBoost??0)));},
    get geology(){return activeGeology();},
    get coastalArchetype(){return activeRegion.coastalArchetype??'';},
    get trees(){return forest?.stats.roots??0;},
    // The forest's own roots, as a ball meets them. Null with no forest, and for a moment while one loads.
    get forestTrunks(){return forest?.trunks??null;},
    get vineyardTrunks(){return vineyardContinuum?.trunks??null;},
    get forestStrikeKey(){return forest?forestStrikeKey:null;},
    groundStats,forestStats,sceneryReady,
    prepare:(cam,vp)=>updateTrees(cam,vp,true),groundDetail,
    // Each family's indirect and direct draws for the continuum census (js/continuum-census.js): only the families that offer them.
    continuumSources(){
      const pieceDraws=[...(portFractures?.continuumDraws?.()??[])];
      for(const sec of loadedSections.values())if(sec.portFractures)pieceDraws.push(...(sec.portFractures.continuumDraws?.()??[]));
      const meadowDraws=[...(meadowGrass?.continuumDraws?.()??[])];
      for(const sec of loadedSections.values())if(sec.meadowGrass)meadowDraws.push(...(sec.meadowGrass.continuumDraws?.()??[]));
      const inlandDraws=inlandWaterTrisThisFrame>0?[{direct:inlandWaterTrisThisFrame,bucket:'color',fixed:true}]:null;
      return [
        ['forest',forest?.continuumDraws?.()],
        ['boulders',boulderContinuum?.continuumDraws?.()],
        ['vineyard',vineyardContinuum?.continuumDraws?.()],
        ['meadow',meadowDraws],
        ['marine flora',marineFlora?.continuumDraws?.()],
        ['marine fauna',marineFauna?.continuumDraws?.()],
        ['herds',herds?.continuumDraws?.()],
        ['trade vessels',tradeVessels?.continuumDraws?.()],
        ['city',cityContinuum?.continuumDraws?.()],
        ['city pieces',pieceDraws],
        ['land',landContinuum?.continuumDraws?.()],
        ['inland water',inlandDraws],
      ].filter(([,draws])=>draws?.length).map(([name,draws])=>({name,draws}));
    },
    nearStats:{loaded:!!nearTile,error:nearFailure,domain:nearTile?.manifest.domain??null},
    // The land's cut, read back: for tests. Per piece, the view's and the captures' lists of patches.
    readLandCut:()=>landContinuum?.readCut()??null,
    // The land's pieces as baked, for tests: each piece's nodes and numbers (js/land-continuum.js).
    landPieces:()=>landContinuum?.pieces??null,
    height:(x,z)=>heightSample(x-worldOffset.x,z-worldOffset.z),
    surfaceHeight:(x,z)=>baseGroundSample(x-worldOffset.x,z-worldOffset.z),
    groundSample:(x,z)=>groundSample(x-worldOffset.x,z-worldOffset.z),
    isOnDeckAt:(x,z)=>{
      const lx=x-worldOffset.x,lz=z-worldOffset.z;
      const deck=archDeckSample(lx,lz);
      return deck>-1e6&&deck>=baseGroundSample(lx,lz)-0.08;
    },
    bridgeSurfaceAt:(x,z)=>{
      const lx=x-worldOffset.x,lz=z-worldOffset.z;
      const sec=proceduralPack?findNeighborSection(lx,lz):null;
      const p=sec?.port??proceduralPack?.port;
      return bridgeSurfaceAt(lx,lz,p?.country?.bridges);
    },
    hasLoadedHeightAt(x,z){
      const lx=x-worldOffset.x,lz=z-worldOffset.z;
      const half=activeRegion.span*0.5;
      if(Math.abs(lx-activeRegion.x)<=half&&Math.abs(lz-activeRegion.z)<=half)return true;
      if(!proceduralPack)return false;
      const sx=Math.round((lx-activeRegion.x)/activeRegion.span);
      const sz=Math.round((lz-activeRegion.z)/activeRegion.span);
      return loadedSections.has(`${sx},${sz}`);
    },
    // Whether height() can be trusted at a point: built, mocked shell, still to come, or outside this coast.
    coverageAt(x,z){
      const lx=x-worldOffset.x,lz=z-worldOffset.z;
      const sx=Math.round((lx-activeRegion.x)/activeRegion.span),sz=Math.round((lz-activeRegion.z)/activeRegion.span);
      if(sx===0&&sz===0)return 'known';
      if(!proceduralPack||Math.abs(sx)>4||Math.abs(sz)>4)return 'none';
      const rec=loadedSections.get(`${sx},${sz}`);
      if(!rec)return 'pending';
      return rec.isMock?'mocked':'known';
    },
    ensureMockAt(x,z){
      if(!proceduralPack)return null;
      const lx=x-worldOffset.x,lz=z-worldOffset.z;
      const sx=Math.round((lx-activeRegion.x)/activeRegion.span);
      const sz=Math.round((lz-activeRegion.z)/activeRegion.span);
      if((sx===0&&sz===0)||Math.abs(sx)>4||Math.abs(sz)>4)return null;
      return ensureMockSection(sx,sz);
    },
    ensureSectionAt(x,z){
      if(!proceduralPack)return;
      const lx=x-worldOffset.x,lz=z-worldOffset.z;
      const sx=Math.round((lx-activeRegion.x)/activeRegion.span);
      const sz=Math.round((lz-activeRegion.z)/activeRegion.span);
      if((sx===0&&sz===0)||Math.abs(sx)>4||Math.abs(sz)>4)return;
      const key=`${sx},${sz}`;
      const existing=loadedSections.get(key);
      if((!existing||existing.isMock)&&!queuedSections.has(key)){
        enqueueCoastalSection(sx,sz,{priority:true,wantRealDEM:true});
      }
    },
    get grownSpace(){
      const summarizeSection=(rec,keyOverride)=>{
        const key=keyOverride??rec.key;
        const queued=queuedSections.has(key);
        return {
          key,
          secX:rec.secX,
          secZ:rec.secZ,
          state:queued?'generating':(rec.state??(rec.isMock?'mocked':'grown')),
          isMock:Boolean(rec.isMock),
          generationCount:rec.generationCount??(rec.isMock?0:1),
          elevationSource:rec.elevationSource??null,
        };
      };
      return {
        get sections(){
          return Array.from(loadedSections.values(),rec=>summarizeSection(rec));
        },
        sectionAt(x,z){
          const lx=x-worldOffset.x,lz=z-worldOffset.z;
          const sx=Math.round((lx-activeRegion.x)/activeRegion.span);
          const sz=Math.round((lz-activeRegion.z)/activeRegion.span);
          if(sx===0&&sz===0){
            return {key:'0,0',secX:0,secZ:0,state:'grown',isMock:false,generationCount:1,elevationSource:proceduralPack?.elevationSource??'procedural'};
          }
          if(!proceduralPack||Math.abs(sx)>4||Math.abs(sz)>4)return null;
          const key=`${sx},${sz}`;
          const rec=loadedSections.get(key);
          if(rec)return summarizeSection(rec,key);
          return {key,secX:sx,secZ:sz,state:queuedSections.has(key)?'generating':'pending',isMock:false,generationCount:0,elevationSource:null};
        },
        async enterAt(x,z){
          if(!proceduralPack||!Number.isFinite(x)||!Number.isFinite(z)){
            return {parcelsGrown:0,sectionsQueued:0,mocksSeeded:0};
          }
          const lx=x-worldOffset.x,lz=z-worldOffset.z;
          lastStreamCheckCam={x:lx,z:lz};
          const out=enterPlayerPosition(lx,lz,{deferProcess:true,syncMocks:true});
          const pending=sectionQueue.length?processSectionStreamQueue():activeQueuePromise;
          if(pending)await pending;
          return out;
        },
        get stats(){
          let mockedSections=0,generatingSections=0,grownSections=0;
          for(const rec of loadedSections.values()){
            if(rec.isMock){
              if(rec.state==='generating'||queuedSections.has(rec.key))generatingSections++;
              else mockedSections++;
            }else{
              grownSections++;
            }
          }
          return {
            mockedSections,
            generatingSections,
            grownSections,
            totalLoadedSections:loadedSections.size,
            lastPlayerEntry:Number.isFinite(lastStreamCheckCam.x)?{x:lastStreamCheckCam.x,z:lastStreamCheckCam.z}:null,
          };
        },
      };
    },
    get region(){return worldOffset.x||worldOffset.z?{...activeRegion,x:activeRegion.x+worldOffset.x,z:activeRegion.z+worldOffset.z}:activeRegion;},
    get baseRegion(){return activeRegion;},
    // The game's date, and the climate here: the season the meadow's crops and litter stand in and the trees are in
    // leaf by (js/forest-phenology.js).
    setCalendar(ms,climate=null){
      if(!Number.isFinite(ms))return;
      meadowDateMs=ms;meadowClimate=climate;
      meadowGrass?.setCalendar?.(ms,climate);
      vineyardContinuum?.setCalendar?.(ms,climate?.latitude??activeRegion?.latitude??39,climate);
      for(const sec of loadedSections.values())sec.meadowGrass?.setCalendar?.(ms,climate);
      forest?.setSeason?.(ms,climate,climate?.latitude??activeRegion?.latitude??40);
    },
    // Regional climate anomalies from the living simulation (e.g. prolonged drought parching meadows & flora).
    setSimEnvironment({drought=0}={}){
      const d=Math.max(0,Math.min(1,Number.isFinite(drought)?drought:0));
      simDrought=d;
      meadowGrass?.setDrought?.(d);
      for(const sec of loadedSections.values())sec.meadowGrass?.setDrought?.(d);
    },
    get views(){return proceduralPack?.views??null;},get port(){return proceduralPack?.port??null;},
    get ports(){return getActivePorts();},
    // What a shot meets among the city's buildings, for js/gunnery-control.js.
    sweepCity(from,to,radius,options,sweepBuilding){return cityTargets?cityTargets.sweep(from,to,radius,options,sweepBuilding):null;},
    get cityTargets(){return cityTargets;},
    // What a building of the city in view is on its board's record (js/old-world-board.js typedRefs): the model's place,
    // kind and site of it (board metres), its name and its keeper's; only its name for a work or landmark of the record.
    cityBuildingRef(index){
      const city=activeCity,B=city?.boardBuildings,k=city?.typedRefs?.[index]??-1,name=city?.typedNames?.[index]??null;
      if(!(k>=0)||!B?.kinds)return name?{place:-1,name,keeper:null}:null;
      const own=B.name?.[k]??-1,keeper=B.keeper?.[k]??-1,place=B.kinds[k*6];
      const placeName=B.places?.[place]??'',arch=B.arches?.[B.kinds[k*6+1]]??'';
      const rawName=own>=0?B.names[own]:null;
      const profileKey=terrainPortWorksProfileFor({region:activeRegion,port:proceduralPack?.port,seat:B.places?.[0]??placeName});
      const localized=rawName?localizePortWorkEntry({name:rawName,keeper:keeper>=0?B.names[keeper]:null,arch,key:k,profileKey,localizeKeeper:false}):null;
      return {place,placeName,arch,x:B.stand[k*6],z:B.stand[k*6+1],
        name:localized?localized.name:rawName,keeper:keeper>=0?B.names[keeper]:null,keeperId:B.keeperId?.[k]??-1};
    },
    // The works of the town in view that a ship's business is done at (js/career-port.js), as they stand: its yard (an
    // arsenal its record pins, else the slipway or careening shed its waterfront lays), and the seat's taverns and inns,
    // its bakehouses, granaries and storehouses and its shops, each by its name and keeper. Null where no board stands.
    portWorks(){
      const city=activeCity,B=city?.boardBuildings;
      if(!city?.typedRefs||!B?.kinds)return null;
      const stood=new Set();
      let arsenal=null;
      for(let i=0;i<city.typedCount;i++){
        if(city.typedRefs[i]>=0)stood.add(city.typedRefs[i]);
        else if(!arsenal&&city.typedNames?.[i]&&cityTypeTarget(city.typedTypes[i])?.prefabId==='city_arsenal')arsenal=city.typedNames[i];
      }
      const seat=B.places?.[0]??'';
      const profileKey=terrainPortWorksProfileFor({region:activeRegion,port:proceduralPack?.port,seat});
      const of=(...arches)=>{
        const out=[];
        const usedNames=profileKey?new Set():null;
        for(const k of stood){
          if(B.kinds[k*6]!==0||B.state?.[k])continue;
          const arch=B.arches[B.kinds[k*6+1]],own=B.name?.[k]??-1,keeper=B.keeper?.[k]??-1;
          if(arches.includes(arch)&&own>=0){
            const rawName=B.names[own],rawKeeper=keeper>=0?B.names[keeper]:null;
            const loc=profileKey
              ? localizePortWorkEntry({name:rawName,keeper:rawKeeper,arch,key:k,profileKey,usedNames,localizeKeeper:true})
              : {name:rawName,keeper:rawKeeper};
            out.push({name:loc.name,keeper:loc.keeper,arch});
          }
        }
        return out;
      };
      const front=(proceduralPack?.port?.waterfront??[]).filter(w=>w.seat!==false),slipway=front.some(w=>w.kind==='slipway'),careening=front.some(w=>w.kind==='careening');
      const yard=arsenal?{name:arsenal,builds:true,careens:true}:slipway||careening?{name:`the ${slipway?'slipway':'careening shed'} of ${seat}`,builds:slipway,careens:true}:null;
      return {place:seat,yard,taverns:of('tavern','inn'),stores:of('bakery','granary','warehouse'),shops:of('shop','burgher')};
    },
    // A struck building of the port in view stands whole again at once (js/castle-duel.js rematch).
    rebuildPortBuilding(instance){portFractures?.rebuild(instance);},
    get inlandWater(){return inlandWater;},
    get coastalField(){return coastalField;},
    inlandWaterAt(x,z){return inlandWaterSampler?inlandWaterSampler(x-worldOffset.x,z-worldOffset.z):null;},
    get herds(){return herds;},
    // The land goes with the shot: the herd's test needs the world's shift and the ground under each beast.
    herdsWatch(from,to,best,projectile){return herds?.watchShot?herds.watchShot(from,to,best,projectile,this):best;},
    setStreetMounts(mountSeeds,routes){return herds?.setStreetMounts?.(mountSeeds,routes);},
    refreshBoardFabric,
    get meadowGrass(){return meadowGrass;},
    meadowGrassStats,
    syncHerdsFromBoard(herdsSnap){
      const rebuild=proceduralPack?.port?.country?.rebuildHerds??proceduralPack?.port?._resolvedCountry?.rebuildHerds;
      if(!rebuild||!herdsSnap?.places||!herds)return 0;
      const nextHerds=rebuild(herdsSnap.places);
      proceduralPack.herds=nextHerds??null;
      herds.setHerds?.(proceduralPack.herds);
      return nextHerds?Math.floor(nextHerds.length/8):0;
    },
    get bridges(){return proceduralPack?.port?.country?.bridges??[];},
    getLoadedSections(){
      const half=activeRegion.span*0.5;
      const out=[{
        sx:0,sz:0,
        minX:activeRegion.x+worldOffset.x-half,maxX:activeRegion.x+worldOffset.x+half,
        minZ:activeRegion.z+worldOffset.z-half,maxZ:activeRegion.z+worldOffset.z+half,
        kind:'center',label:'(0,0) CENTER',seamOk:true,
      }];
      for(const rec of loadedSections.values()){
        const r=rec.region;if(!r)continue;
        const h=(r.span??activeRegion.span)*0.5;
        const kind=rec.isMock?'mock':'dem';
        out.push({
          sx:rec.secX,sz:rec.secZ,
          minX:r.x+worldOffset.x-h,maxX:r.x+worldOffset.x+h,
          minZ:r.z+worldOffset.z-h,maxZ:r.z+worldOffset.z+h,
          kind,label:`(${rec.secX},${rec.secZ}) ${kind.toUpperCase()}`,seamOk:true,
        });
      }
      return out;
    },
    get boulderContinuum(){return boulderContinuum;},
    get vineyardContinuum(){return vineyardContinuum;},
    get marineFlora(){return marineFlora;},
    get marineFauna(){return marineFauna;},
    get nearResources(){return nearResources;},
    sweepBoulderSegment(from,to,radius,options){return boulderContinuum?boulderContinuum.sweepBoulderSegment(from,to,radius,options):null;},
    boulderInside(x,z,margin=0.35,footY=NaN){return boulderContinuum?boulderContinuum.inside(x,z,margin,footY):false;},
    boulderSurfaceY(x,z,footY=NaN){return boulderContinuum?boulderContinuum.surfaceHeightAt(x,z,footY):-Infinity;},
    strikeBoulder(event){
      const out=boulderContinuum?boulderContinuum.strikeBoulder(event):null;
      if(out&&!event?.blastOnly){
        const pos=event?.position??event?.surfacePosition??event?.sceneryPos;
        if(Array.isArray(pos)&&Number.isFinite(pos[0])&&Number.isFinite(pos[2])){
          recordBlastRing(pos[0],pos[2],Math.min(1.8,Math.max(0.45,Math.cbrt((event.energy??4e5)/1.1e6))),Boolean(event.heated||event.hot),pos[1]);
        }
      }
      return out;
    },
    setBallisticProjectiles(projectiles,nowSec=0){
      if(Number.isFinite(nowSec))lastBallisticClock=nowSec;
      // A ball passing through the trees parts the boughs along the last of its flight: the trees in its reach take it.
      if(forest){
        const passing=[];
        if(Array.isArray(projectiles))for(let i=0;i<projectiles.length&&passing.length<6;i++){
          const p=projectiles[i];
          if(!p||p.active===false||!Number.isFinite(p.x)||!Number.isFinite(p.z))continue;
          const x=p.x-worldOffset.x,z=p.z-worldOffset.z,y=p.y??0,gy=baseGroundSample(x,z);
          if(!Number.isFinite(gy)||!Number.isFinite(y)||y>gy+45||y<gy-2)continue;
          const vx=p.vx??0,vy=p.vy??0,vz=p.vz??0,back=.12;
          if(!Number.isFinite(vx+vy+vz))continue;
          passing.push({a:[x,y,z],b:[x-vx*back,y-vy*back,z-vz*back],radius:1.6,push:2600,power:1.8});
        }
        forest.setPushers('shot',passing);
      }
      if(!meadowGrass)return;
      if((!projectiles||projectiles.length===0)&&recentBlastRings.length===0&&!hadActiveBallistics)return;
      for(let i=recentBlastRings.length-1;i>=0;i--){
        if(lastBallisticClock-recentBlastRings[i].t0>recentBlastRings[i].maxAge)recentBlastRings.splice(i,1);
      }
      const shots=[];
      if(Array.isArray(projectiles)){
        for(let i=0;i<projectiles.length&&shots.length<16;i++){
          const p=projectiles[i];
          if(!p||p.active===false||!Number.isFinite(p.x)||!Number.isFinite(p.z))continue;
          const lx=p.x-worldOffset.x,lz=p.z-worldOffset.z;
          const gy=baseGroundSample(lx,lz);
          if(!Number.isFinite(gy)||(p.y??0)>gy+8.5||(p.y??0)<gy-2.5)continue;
          shots.push({
            x:lx,
            y:p.y??gy,
            z:lz,
            vx:p.vx??0,
            vy:p.vy??0,
            vz:p.vz??0,
            radius:p.radius??0.08,
            heated:Boolean(p.heated||p.hot||p.heatedShot),
          });
        }
      }
      if(shots.length===0&&recentBlastRings.length===0){
        if(hadActiveBallistics){
          meadowGrass.setBallisticWakes(EMPTY_BALLISTIC_LIST,EMPTY_BALLISTIC_LIST);
          hadActiveBallistics=false;
        }
        return;
      }
      hadActiveBallistics=true;
      const rings=recentBlastRings.map(r=>({
        x:r.x,
        y:r.y,
        z:r.z,
        age:Math.max(0,lastBallisticClock-r.t0),
        maxAge:r.maxAge,
        strength:r.strength,
        speed:r.speed,
        hot:r.hot,
      }));
      meadowGrass.setBallisticWakes(shots,rings);
    },
    setSharedCrew(crewAssets){pendingTradeSharedCrew=crewAssets;tradeVessels?.setSharedCrew?.(crewAssets);},
    setTradePeople(drawing){pendingTradePeople=drawing;tradeVessels?.setPeople?.(drawing);},
    // Where the player's guns would fall now ({x,y,z,radius} in the scene's frame, or null): the city's buildings
    // there are cut finer. Four floats a frame at most, written only when they change.
    setGunneryAim(fall){cityAim=fall??null;cityContinuum?.setAim(cityAim);vineyardContinuum?.setAim(cityAim);marineFlora?.setAim(cityAim);marineFauna?.setAim(cityAim);},
    get tradeVessels(){return tradeVessels;},
    setWorldOffset(dx=0,dz=0){
      const nx=Number.isFinite(dx)?dx:0,nz=Number.isFinite(dz)?dz:0;
      if(Math.abs(nx-worldOffset.x)<0.05&&Math.abs(nz-worldOffset.z)<0.05)return;
      worldOffset.x=nx;worldOffset.z=nz;
      cityContinuum?.setWorldOffset(nx,nz);forest?.setWorldOffset(nx,nz);
      boulderContinuum?.setWorldOffset(nx,nz);vineyardContinuum?.setWorldOffset(nx,nz);meadowGrass?.setWorldOffset(nx,nz);marineFlora?.setWorldOffset(nx,nz);marineFauna?.setWorldOffset(nx,nz);
      portFractures?.setWorldOffset?.(nx,nz);
      for(const sec of loadedSections.values()){
        sec.meadowGrass?.setWorldOffset?.(nx,nz);
        sec.portFractures?.setWorldOffset?.(nx,nz);
      }
      landContinuum?.setWorldOffset(nx,nz);
      tradeVessels?.setWorldOffset?.(nx,nz);
      coastalField?.setWorldOffset?.(nx,nz);
      desertSandDrift?.setWorldOffset?.(nx,nz);
      writeNearDomainUniform();
    },
    getWorldOffset(out=null){
      if(out){out.x=worldOffset.x;out.z=worldOffset.z;return out;}
      return {...worldOffset};
    },
    commitWorldOffset({boat=null,camera=null,vessels=null,marineLife=null,dolphins=null,anchor=null,dockingBoarding=null}={}){
      const dx=worldOffset.x,dz=worldOffset.z;
      if(Math.abs(dx)<0.05&&Math.abs(dz)<0.05)return {dx:0,dz:0};
      const shiftAnchor=a=>{
        const pos=a?.state?.position??a?.position;
        if(pos&&Number.isFinite(pos.x)&&Number.isFinite(pos.z)){pos.x-=dx;pos.z-=dz;}
      };
      if(boat){boat.x-=dx;boat.z-=dz;}
      if(anchor)shiftAnchor(anchor);
      if(camera&&Number.isFinite(camera.x)&&Number.isFinite(camera.z)){camera.x-=dx;camera.z-=dz;}
      if(Array.isArray(vessels)){
        for(const v of vessels){
          const vb=v?.boat??v;
          if(vb&&vb!==boat&&Number.isFinite(vb.x)&&Number.isFinite(vb.z)){vb.x-=dx;vb.z-=dz;}
          if(vb&&Number.isFinite(vb.revision))vb.revision++;
          if(v?.probe?.state)v.probe.state.time=-1;
          if(v?.bakedWreck&&v?.continuum?.place)v.continuum.place(vb,{important:false,damaged:true,reach:0});
          if(v?.anchor&&v.anchor!==anchor)shiftAnchor(v.anchor);
        }
      }
      const dbSt=dockingBoarding?.state??dockingBoarding;
      if(dbSt){
        if(Number.isFinite(dbSt.berthX))dbSt.berthX-=dx;
        if(Number.isFinite(dbSt.berthZ))dbSt.berthZ-=dz;
        if(dbSt.pier&&Number.isFinite(dbSt.pier.x)&&Number.isFinite(dbSt.pier.z)){dbSt.pier.x-=dx;dbSt.pier.z-=dz;}
        if(Array.isArray(dbSt.lines)){
          for(const l of dbSt.lines){
            if(Array.isArray(l?.pierWorld)&&Number.isFinite(l.pierWorld[0])&&Number.isFinite(l.pierWorld[2])){
              l.pierWorld[0]-=dx;l.pierWorld[2]-=dz;
            }
          }
        }
      }
      (marineLife?.state??marineLife)?.shift?.(-dx,-dz);
      (dolphins?.state??dolphins)?.shift?.(-dx,-dz);
      worldOffset.x=0;worldOffset.z=0;
      cityContinuum?.setWorldOffset(0,0);forest?.setWorldOffset(0,0);
      boulderContinuum?.setWorldOffset(0,0);vineyardContinuum?.setWorldOffset(0,0);meadowGrass?.setWorldOffset(0,0);marineFlora?.setWorldOffset(0,0);marineFauna?.setWorldOffset(0,0);
      portFractures?.setWorldOffset?.(0,0);
      for(const sec of loadedSections.values()){
        sec.meadowGrass?.setWorldOffset?.(0,0);
        sec.portFractures?.setWorldOffset?.(0,0);
      }
      landContinuum?.setWorldOffset(0,0);
      tradeVessels?.setWorldOffset?.(0,0);
      tradeVessels?.resetWaves?.();
      coastalField?.setWorldOffset?.(0,0);
      desertSandDrift?.setWorldOffset?.(0,0);
      writeNearDomainUniform();
      continuumHiZReset?.(device);
      lastCamera=null;
      return {dx,dz};
    },
    dispose(){
      // Real-terrain upgrades and streamed sections can still arrive after this.
      if(terrainDisposed)return;
      terrainDisposed=true;
      if(typeof window!=='undefined'&&onTerrainPageHide)window.removeEventListener('pagehide',onTerrainPageHide);
      disposeAbort.abort();
      continuumHiZReset?.(device);
      if(treeRebuildTimer!==null){clearTimeout(treeRebuildTimer);treeRebuildTimer=null;}
      treeRebuildEpoch++;
      sectionEpoch++;sectionQueue.length=0;queuedSections.clear();plannedSections.clear();pendingMockQueue.length=0;pendingMockKeys.clear();
      // destroySectionRecord captures each streamed section's portDamage before tearing down its portFractures.
      for(const rec of loadedSections.values())destroySectionRecord(rec);
      loadedSections.clear();
      landBakeEpoch++;landContinuum?.destroy();landContinuum=null;landSpecs.clear();landDirty.clear();landVersions.clear();
      portDamage?.capture(proceduralPack?.port);
      craters?.dispose();landBanks.destroy();
      portFractures?.destroy();
      uniform?.destroy?.();nearDomain?.destroy?.();nearElevation?.destroy?.();coastalField?.destroy();
      elevation?.destroy?.();lighting?.destroy?.();albedo?.destroy?.();groundDetail.dispose();boardStamp?.dispose();ssrFallbackTex?.destroy?.();
      activeTownField?.texture.destroy();
      for(const tex of retiredNearTownTextures)tex?.destroy?.();
      retiredNearTownTextures.length=0;
      nearTownWindow?.destroy?.();
      if(nearAlbedo&&nearAlbedo!==albedo)nearAlbedo?.destroy?.();
      biomeTexture?.destroy?.();
      boulderContinuum?.destroy();boulderCardAtlas?.destroy();boulderCardAtlas=null;
      vineyardContinuum?.destroy();vineyardCardAtlas?.destroy();vineyardCardAtlas=null;
      cityContinuumMade++;cityContinuum?.destroy();cityContinuum=null;cityCardAtlas?.destroy();cityCardAtlas=null;cityCardKey='';cityCardTypeSet=null;cityCardRenderer=null;cityCardBindings=null;
      inlandWater?.destroy?.();
      herds?.destroy?.();
      meadowGrass?.destroy?.();
      marineFlora?.destroy?.();marineFlora=null;
      marineFauna?.destroy?.();marineFauna=null;
      desertSandDrift?.destroy?.();desertSandDrift=null;
      tradeVessels?.destroy?.();
      forest?.destroy?.();forest=null;
      forestPack?.releaseSurfaces?.();forestPack=null;
      grovePack=null;meadowTrees=null;
      if(proceduralPack){
        proceduralPack._cachedForestPlanted=null;
        proceduralPack._cachedForestGrove=null;
        proceduralPack.heights=null;
        proceduralPack.rawHeights=null;
        proceduralPack.biome=null;
        proceduralPack.beaches=null;
        proceduralPack.vegetation=null;
      }
      if(discovery?.upgradedPack){discovery.upgradedPack._cachedForestPlanted=null;discovery.upgradedPack._cachedForestGrove=null;discovery.upgradedPack=null;}
      groundPatches=[];groundResident.clear();
      boulderBlockCacheCity=null;boulderBlockCacheFn=null;
      trimTerrariumTileCache(0);
      if(ownsLandShadows)activeLandShadows.destroy();
    },
    updatePortDamage(now=0){
      let updated=false;
      // Shot at a building writes flight records, nothing else. A palm struck is the forest's to bend.
      const flushPort=(portObj,fractures)=>{
        fractures?.update(now);
        if(!Array.isArray(portObj?.sceneryBakes)||!portObj.sceneryBakes.length)return;
        for(const bake of portObj.sceneryBakes.splice(0,portObj.sceneryBakes.length))if(bake.kind==='scenery-tree')forest?.strike?.(bake.x,bake.z,now,groundSample);
      };
      if(this.pendingForestStrikes?.length){
        for(const struck of this.pendingForestStrikes.splice(0,this.pendingForestStrikes.length))forest?.strikeTree?.(struck.tree,struck.impact,now,groundSample);
      }
      if(this.pendingVineyardStrikes?.length){
        for(const struck of this.pendingVineyardStrikes.splice(0,this.pendingVineyardStrikes.length))vineyardContinuum?.strikeTree?.(struck.tree,struck.impact,now,groundSample);
      }
      forest?.settleFalls?.(now);
      vineyardContinuum?.settleFalls?.(now);
      flushPort(proceduralPack?.port??transientBoulderPort,portFractures);
      for(const sec of loadedSections.values()){
        if(sec.port)flushPort(sec.port,sec.portFractures);
      }
      // A crater goes in the ledger, and on the GPU, the moment its ball lands.
      if(Array.isArray(this.pendingCraters)&&this.pendingCraters.length){
        const hits=this.pendingCraters.splice(0,this.pendingCraters.length);
        for(const hit of hits){
          const local={...hit,x:hit.x-worldOffset.x,z:hit.z-worldOffset.z},record=craters.strike(local),radius=landCraterSize(record.energyJ).radius;
          // The land's cut comes down to the pit's own cell where it is, in every piece it reaches.
          const mark=landCraterMark(record);
          for(const key of landSpecs.keys())landContinuum?.raise(key,mark);
          recordBlastRing(hit.x,hit.z,Math.min(2.0,Math.max(0.45,Math.cbrt((hit.energyJ??4e5)/1.1e6))),Boolean(hit.heated||hit.hot));
          forest?.strike?.(record.x,record.z,now,groundSample);
          vineyardContinuum?.strike?.(record.x,record.z,now,groundSample);
        }
        portDamage?.setGround(craterCoast,craterLedger.snapshot());
        updated=true;
      }
      return updated;
    },
    get streamedSectionCount(){return loadedSections.size;},
    get streamBusy(){return sectionStreamBusy;},
    get craters(){return craters;},
    get forestStats(){return forest?.stats??null;},
    // How much of the ground at a point is loose sand, from none to all: what the beach survey says, or the low,
    // gentle strand with no green in this coast's imagery, which the land shader leaves bare (landGroundCover).
    sandAt(x,z){
      const lx=x-worldOffset.x,lz=z-worldOffset.z,sec=findNeighborSection(lx,lz),region=sec?.region??activeRegion,beaches=sec?sec.beaches:proceduralPack?.beaches;
      const m=region.biomeSize,u=(lx-region.x)/region.span+.5,v=(lz-region.z)/region.span+.5;
      if(!(u>=0&&v>=0&&u<1&&v<1))return 0;
      const at=Math.floor(v*m)*m+Math.floor(u*m);
      const surveyed=beaches?.drySandMask&&beaches?.swashMask?Math.max(beaches.drySandMask[at],beaches.swashMask[at])/255:0;
      const image=!sec&&proceduralPack?.albedo,size=region.albedoSize;
      if(!image||!size)return surveyed;
      const texel=(Math.floor(v*size)*size+Math.floor(u*size))*4,green=(image[texel+1]-Math.max(image[texel],image[texel+2]))/Math.max(image[texel],image[texel+1],image[texel+2],1);
      const step=(from,to,value)=>Math.max(0,Math.min(1,(value-from)/(to-from)));
      const slope=Math.hypot(heightSample(lx+2,lz)-heightSample(lx-2,lz),heightSample(lx,lz+2)-heightSample(lx,lz-2))/4;
      return Math.max(surveyed,(1-step(.12,.3,green))*(1-step(1.5,3.5,heightSample(lx,lz)))*(1-step(.12,.3,slope)));
    },
    discovery,applyUpgradedPack,
    get tideY(){return liveTideY;},
    set tideY(v){liveTideY=Number.isFinite(v)?v:0;},
    safeStart(view,boat){return safeLandfallStart(heights,view,boat,this.region,this.height);},
    constrain(boat,x,z,extraOptions=null){return constrainIslandMotion(heights,boat,x,z,this.height,this.region,{ports:this.ports,beaches:proceduralPack?.beaches??null,onGrounding:this.onGrounding,worldOffset:{x:worldOffset.x,z:worldOffset.z},tideY:liveTideY,...(extraOptions||{})});},
    waveShelter(x,z,swellDirRad=0){
      const lx=x-worldOffset.x,lz=z-worldOffset.z;
      const sx=-Math.cos(swellDirRad),sz=-Math.sin(swellDirRad);
      const px=-sz,pz=sx;
      const steps=[36,85,165,280,450,700,1080,1620];
      let tC=1,tL=1,tR=1;
      for(let i=0;i<steps.length;i++){
        const d=steps[i];
        if(heightSample(lx+sx*d,lz+sz*d)>liveTideY+0.1)tC*=0.12;
        if(heightSample(lx+(sx+px*0.32)*d,lz+(sz+pz*0.32)*d)>liveTideY+0.1)tL*=0.16;
        if(heightSample(lx+(sx-px*0.32)*d,lz+(sz-pz*0.32)*d)>liveTideY+0.1)tR*=0.16;
      }
      const transmit=Math.max(0,Math.min(1,0.5*tC+0.25*tL+0.25*tR));
      const bed=heightSample(lx,lz)-liveTideY;
      const surfDamp=bed>-4.2?Math.max(0.18,1-Math.max(0,Math.min(1,(bed+4.2)/4.1))*0.82):1;
      return Math.max(0.22,transmit*surfDamp*0.78+0.22);
    },
    encode(pass,changed=false,frame=null,splitPass=null){
      inlandWaterTrisThisFrame=0;
      let p=pass;
      const split=name=>{if(!splitPass)return;const next=splitPass(name);if(next)p=next;};
      if(frame)coastalField.encode(p,frame);
      // The land first: its cut writes the ground it draws (js/continuum-ground.js), which everything after stands on.
      landFlush();landContinuum?.encode(p);
      // Every building shot down, cut as its pieces at the scene's one pixel error.
      let hasPieces=Boolean(portFractures?.continuumDraws?.()?.length);
      if(!hasPieces)for(const sec of loadedSections.values())if(sec.portFractures?.continuumDraws?.()?.length){hasPieces=true;break;}
      split('Continuum scenery');
      if(hasPieces){
        portFractures?.setWorldOffset(worldOffset.x,worldOffset.z);portFractures?.encode(p);
        for(const sec of loadedSections.values()){
          if(!sec.portFractures)continue;
          sec.portFractures.setWorldOffset(worldOffset.x,worldOffset.z);sec.portFractures.encode(p);
        }
      }
      if(boulderContinuum){split('Cut: boulders');boulderContinuum.encode(p);}
      if(vineyardContinuum){split('Cut: vineyard');vineyardContinuum.encode(p);}
      // The city's cut reads the scene's one pixel error itself (js/continuum-scene.js).
      if(cityContinuum){split('Cut: city');cityContinuum.encode(p);}
      if(forest){split('Cut: forest');forest.encode(p);}
      // The step's clock (Frame.camPos.w), so the herd's shot test places each beast at the same instant.
      if(herds){split('Cut: herds');herds.encode(p,frame?frame[19]:null);}
      if(meadowGrass){split('Cut: meadow');meadowGrass.encode(p);}
      for(const sec of loadedSections.values())if(sec.meadowGrass&&(!lastCamera||isSectionVisible(sec.region,lastCamera,lastView,900)))sec.meadowGrass.encode(p);
      if(marineFlora){split('Cut: marine flora');marineFlora.encode(p);}
      if(marineFauna){split('Cut: marine fauna');marineFauna.encode(p);}
      if(desertSandDrift){split('Desert sand drift');desertSandDrift.encode(p);}
      if(tradeVessels?.encode){split('Cut: trade vessels');tradeVessels.encode(p);}
      if((tick++%16)===0||changed){
        const wg=Math.ceil(lightSize/8);
        p.setPipeline(lightPipe);p.setBindGroup(0,lightGroup);p.dispatchWorkgroups(wg,wg);
      }
      return p;
    },
    drawFamily(pass,which,camera={x:0,y:6,z:0},viewProjection=null){
      if(which==='land')landContinuum?.draw(pass,landClouds);
      else if(which==='city'){
        cityContinuum?.draw(pass,cityGroup,cityClouds);
        if(portFractures&&isSectionVisible(activeRegion,camera,viewProjection,9000))portFractures.draw(pass,cityGroup,cityClouds);
        for(const sec of loadedSections.values())if(sec.portFractures&&isSectionVisible(sec.region,camera,viewProjection,6500))sec.portFractures.draw(pass,sec.cityGroup,cityClouds);
      }else if(which==='meadow'){
        meadowGrass?.draw(pass);
        for(const sec of loadedSections.values())if(sec.meadowGrass&&isSectionVisible(sec.region,camera,viewProjection,900))sec.meadowGrass.draw(pass);
      }else if(which==='forest')forest?.draw(pass);
      else if(which==='other'){
        if(boulderContinuum&&isSectionVisible(activeRegion,camera,viewProjection,8500))boulderContinuum.draw(pass);
        if(vineyardContinuum&&isSectionVisible(activeRegion,camera,viewProjection,vineyardHasNeighbors?18000:9000))vineyardContinuum.draw(pass);
        if(marineFlora)marineFlora.draw(pass);
        if(marineFauna)marineFauna.draw(pass);
        if(herds&&isSectionVisible(activeRegion,camera,viewProjection,4500))herds.draw(pass);
        // Trade vessels run per-vessel GPU frustum & Hi-Z culling inside continuumSelect; never gate offshore ships on activeRegion's land sphere!
        if(tradeVessels)tradeVessels.draw(pass);
      }
    },
    drawSubmerged(pass,above=false){
      if(!submerged)return;
      // Above and below the water alike, the land's coarser cut of the same patches.
      submerged.bind(pass,above);landContinuum?.drawCapture(pass,submergedClouds);
      // Draw submerged pier pilings, quay foundations, bridges, and waterfront masonry into the water refraction pass.
      if(citySubmerged&&citySubmergedGroup&&citySubmergedClouds&&(cityContinuum?.count||portFractures)){
        citySubmerged.bind(pass,above);
        pass.setBindGroup(0,citySubmergedGroup);
        pass.setBindGroup(1,citySubmergedClouds);
        if(cityContinuum?.count){
          pass.setBindGroup(citySubmerged.material.data.group,cityContinuum.dataGroup(citySubmerged.pipeline,citySubmerged.material));
          cityContinuum.drawCaptureLists(pass);
        }
        portFractures?.drawCapture?.(pass,citySubmerged);
      }
      meadowGrass?.drawSubmerged(pass,above);
      for(const sec of loadedSections.values())sec.meadowGrass?.drawSubmerged?.(pass,above);
      marineFlora?.drawSubmerged?.(pass,above);
      marineFauna?.drawSubmerged?.(pass,above);
      tradeVessels?.drawSubmerged?.(pass,above);
    },
    drawOpaqueCity(pass,camera={x:0,y:6,z:0},viewProjection=null){
      if(!lastCamera)updateTrees(camera,viewProjection);
      // Major opaque occluders (city buildings, fractured masonry, boulders) draw first so hardware HSR skips hidden
      // terrain and ocean behind them.
      cityContinuum?.draw(pass,cityGroup,cityClouds);
      if(portFractures&&isSectionVisible(activeRegion,camera,viewProjection,9000))portFractures.draw(pass,cityGroup,cityClouds);
      for(const sec of loadedSections.values()){
        if(sec.portFractures&&isSectionVisible(sec.region,camera,viewProjection,6500))sec.portFractures.draw(pass,sec.cityGroup,cityClouds);
      }
      if(boulderContinuum&&isSectionVisible(activeRegion,camera,viewProjection,8500))boulderContinuum.draw(pass);
    },
    drawOpaqueLand(pass,camera={x:0,y:6,z:0},viewProjection=null){
      // Drawn after the ocean depth prepass so hardware early-Z skips 100% of submerged seabed fragments beneath water.
      landContinuum?.draw(pass,landClouds);
      if(herds&&isSectionVisible(activeRegion,camera,viewProjection,4500))herds.draw(pass);
      // Trade vessels run per-vessel GPU frustum & Hi-Z culling inside continuumSelect; never gate offshore ships on activeRegion's land sphere!
      if(tradeVessels)tradeVessels.draw(pass);
    },
    drawFoliage(pass){
      // Sample-mask feedback foliage draws strictly after all opaque surfaces (AGENTS.md rule 2 TBDR discipline).
      forest?.draw(pass);
      if(vineyardContinuum&&(!lastCamera||isSectionVisible(activeRegion,lastCamera,lastView,vineyardHasNeighbors?18000:9000)))vineyardContinuum.draw(pass);
      meadowGrass?.draw(pass);
      for(const sec of loadedSections.values())if(sec.meadowGrass&&(!lastCamera||isSectionVisible(sec.region,lastCamera,lastView,900)))sec.meadowGrass.draw(pass);
      marineFlora?.draw?.(pass);
      marineFauna?.draw?.(pass);
    },
    draw(pass,camera={x:0,y:6,z:0},viewProjection=null){
      this.drawOpaqueCity(pass,camera,viewProjection);
      this.drawOpaqueLand(pass,camera,viewProjection);
      this.drawFoliage(pass);
    },
    updateAtmosphere(frame,dt){
      desertSandDrift?.update?.(frame,dt);
    },
    drawAtmosphere(pass){
      desertSandDrift?.draw?.(pass);
    },
    drawWater(pass,camera={x:0,y:6,z:0},viewProjection=null){
      if(inlandWater&&isSectionVisible(activeRegion,camera,viewProjection,10000)){
        inlandWater.draw(pass,viewProjection,{shift:[worldOffset.x,worldOffset.z],camPos:[camera.x??0,camera.y??6,camera.z??0]});
        inlandWaterTrisThisFrame+=Math.floor((inlandWater.stats?.visibleIndices??0)/3);
      }
    },
    // Top-down orthographic roof & canopy shelter pass (buildings, eaves, porticos, well roofs, bridges,
    // and market stalls) for GPU rain occlusion in js/wgsl/weather.js.
    rainShelterKey(){
      return `${activeRegion?.id??''}|${cityContinuumMade}|${cityContinuum?.count??0}|${cityStruckIndices.size}|${portFractures?1:0}`;
    },
    drawRainShelter(pass,camera={x:0,y:6,z:0}){
      if(portFractures&&isSectionVisible(activeRegion,camera,null,2600))portFractures.drawShadow(pass);
      for(const sec of loadedSections.values()){
        if(sec.portFractures&&isSectionVisible(sec.region,camera,null,650))sec.portFractures.drawShadow(pass);
      }
      cityContinuum?.drawShadow(pass);
    },
    drawShadow(pass,camera={x:0,y:6,z:0},viewProjection=null){
      // A building shot down, or a boulder cleaved, casts its shadow as its pieces, cut for the shadow map.
      if(portFractures&&isSectionVisible(activeRegion,camera,null,2600))portFractures.drawShadow(pass);
      for(const sec of loadedSections.values()){
        if(sec.portFractures&&isSectionVisible(sec.region,camera,null,650))sec.portFractures.drawShadow(pass);
      }
      cityContinuum?.drawShadow(pass);
      if(boulderContinuum&&isSectionVisible(activeRegion,camera,null,750))boulderContinuum.drawShadow(pass);
      if(vineyardContinuum&&isSectionVisible(activeRegion,camera,null,vineyardHasNeighbors?18000:750))vineyardContinuum.drawShadow(pass);
      forest?.drawShadow?.(pass);
      herds?.drawShadow?.(pass);
      meadowGrass?.drawShadow(pass);
      for(const sec of loadedSections.values())if(sec.meadowGrass&&isSectionVisible(sec.region,camera,null,400))sec.meadowGrass.drawShadow(pass);
      tradeVessels?.drawShadow?.(pass);
    },
    // What casts canvas into the land's canvas map (js/shadows.js createLandShadows): the fleet's sails, while any
    // vessel is out; else null.
    clothShadow(){
      return tradeVessels?.casting?pass=>tradeVessels.drawShadow(pass,true):null;
    },
    setSSRResources,
  };
  if(typeof window!=='undefined'&&typeof window.addEventListener==='function'){
    onTerrainPageHide=()=>{terrainApi.dispose();};
    window.addEventListener('pagehide',onTerrainPageHide,{once:true});
  }
  return terrainApi;
}
