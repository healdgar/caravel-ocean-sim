// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import {
  VINEYARD_CONTINUUM_FORMAT,
  VINEYARD_CONTINUUM_VERSION,
  VINEYARD_ROW_SPACING_M,
  VINEYARD_BAY_LENGTH_M,
  VINEYARD_TYPES,
  VINEYARD_SPECIES,
  VINEYARD_TYPE_SPECIES,
  VINEYARD_BARE_TYPE_IDS,
  VINEYARD_MAT,
  VINEYARD_CONTINUUM_BINDINGS,
  VINEYARD_CONTINUUM_ASSETS,
  VINEYARD_CONTINUUM_MOBILE_ASSETS,
  VINEYARD_BARK_GRID,
  VINEYARD_LEAF_GRID,
  VINEYARD_WIND_BONE_FLOATS,
  VINEYARD_WIND_SEASON_ROWS,
  validateVineyardContinuumManifest,
  vineyardSpeciesSeason,
  vineyardSeasonParams,
  vineyardSeasonTable,
  buildVineyardInstancesFromBoard,
  buildVineyardInstancesFromSections,
  buildVineyardTrunkShapes,
  buildVineyardTrunkGrid,
  sweepVineyardTrunks,
  strikeVineyardInstance,
  blastVineyardInstance,
} from '../js/vineyard-continuum.js';
import { forestStrikesToSave, forestStrikesFromSave } from '../js/forest-trunks.js';
import { VINEYARD_CONTINUUM_MATERIAL_SPEC, vineyardWindComputeWGSL } from '../js/wgsl/vineyard-continuum.js';
import { CONTINUUM_WIND_BONES } from '../js/wgsl/continuum-wind.js';
import { continuumModuleWGSL } from '../js/wgsl/continuum-cut.js';
import {
  CONTINUUM_HEADER,
  CONTINUUM_TYPE,
  CONTINUUM_TYPE_WORDS,
  CONTINUUM_VERTEX_WORDS,
  checkContinuumAtlas,
} from '../js/continuum-format.js';
import { OLD_WORLD_LAND, oldWorldCountry, registerBakedBoard } from '../js/old-world.js';
import { BAKED_BOARDS, BOARD_SURVEY_SIZE } from '../js/board-model.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function countStorageBindings(src) {
  return (src.match(/\bvar<storage\b/g) || []).length;
}

function assertBalancedBraces(label, src) {
  let depth = 0;
  for (const ch of src) {
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    assert.ok(depth >= 0, `${label} WGSL unbalanced closing brace`);
  }
  assert.equal(depth, 0, `${label} WGSL unbalanced braces`);
}

test('baked vineyard WIND continuum manifest, atlas.bin.gz, and 32-bone skeletons are valid and hash-verified', async () => {
  const dir = path.join(ROOT, 'assets', 'vineyard-continuum');
  const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.format, VINEYARD_CONTINUUM_FORMAT);
  assert.equal(manifest.version, VINEYARD_CONTINUUM_VERSION);
  validateVineyardContinuumManifest(manifest);
  assert.equal(manifest.types.length, VINEYARD_TYPES.length);
  assert.equal(VINEYARD_TYPES.length, 9);
  assert.ok((manifest.layout.streams & 2) !== 0, 'atlas must carry UV side stream (bit 2)');
  assert.ok((manifest.layout.streams & 8) !== 0, 'atlas must carry CONTINUUM_KIND.WIND side stream (bit 8)');
  for (const tex of ['bark-albedo.webp', 'bark-detail.webp', 'leaf-albedo.png', 'leaf-detail.png']) {
    const stat = await fs.stat(path.join(dir, tex));
    assert.ok(stat.size > 10_000, `missing or empty MaterialCraft texture strip ${tex}`);
  }

  const gz = await fs.readFile(path.join(dir, 'atlas.bin.gz'));
  assert.ok(gz.byteLength >= 500_000 && gz.byteLength <= 18_000_000, `gzipped atlas size out of budget: ${gz.byteLength} bytes`);
  const raw = zlib.gunzipSync(gz);
  const sha = crypto.createHash('sha256').update(raw).digest('hex');
  assert.equal(raw.byteLength, manifest.atlas.bytes);
  assert.equal(sha, manifest.atlas.sha256);

  const words = checkContinuumAtlas(new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4), 'vineyard');
  assert.equal(words[CONTINUUM_HEADER.typeCount], VINEYARD_TYPES.length);
  assert.ok((words[CONTINUUM_HEADER.streams] & 2) !== 0, 'binary header missing uv stream bit');
  assert.ok(words[CONTINUUM_HEADER.uv] > 0, 'binary header missing uv stream offset');
  assert.ok((words[CONTINUUM_HEADER.streams] & 8) !== 0, 'binary header missing wind stream bit');
  assert.ok(words[CONTINUUM_HEADER.wind] > 0, 'binary header missing wind stream offset');

  for (let id = 0; id < manifest.types.length; id++) {
    const t = manifest.types[id];
    const sp = VINEYARD_TYPE_SPECIES[id];
    assert.equal(t.species, sp);
    assert.ok(t.clusters.count >= 40, `${t.name} must have rich baked cluster DAG (got ${t.clusters.count})`);
    assert.ok(t.sourceTriangles >= 15000, `${t.name} must have rich forestmodeler 3D geometry (got ${t.sourceTriangles})`);
    assert.ok(t.woodTriangles > 0 && t.leafTriangles > 0 && t.fruitTriangles > 0, `${t.name} must contain wood, leaf, and fruit meshes`);
    assert.ok(t.chain.coreTriangles >= 4 && t.chain.coreTriangles <= 24, `${t.name} far core triangles out of range: ${t.chain.coreTriangles}`);
    assert.ok(t.chain.steps >= 50, `${t.name} far chain must have smooth morph steps`);

    // Physical dimensions, orchard clearance, and zero-detached-leaf invariants per species
    assert.equal(t.leavesBeyond18cm, 0, `${t.name} must have zero detached leaves > 0.18 m from wood (got ${t.leavesBeyond18cm})`);
    assert.ok(t.maxLeafToWoodDist <= 0.18, `${t.name} maxLeafToWoodDist ${t.maxLeafToWoodDist} m > 0.18 m`);
    if (sp === 'grapevine') {
      assert.ok(t.heightMetres >= 1.15 && t.heightMetres <= 1.75, `${t.name} height ${t.heightMetres} m out of trellis range`);
      assert.ok(t.crownRadiusMetres >= 1.7 && t.crownRadiusMetres <= 2.3, `${t.name} bay reach ${t.crownRadiusMetres} m should fit 3.6 m bay`);
    } else if (sp === 'apple') {
      assert.ok(t.heightMetres >= 4.4 && t.heightMetres <= 6.6, `${t.name} height ${t.heightMetres} m out of apple range`);
      assert.ok(t.dbhCentimetres >= 20, `${t.name} dbh ${t.dbhCentimetres} cm should be a mature orchard trunk`);
      assert.ok(t.quantization.low[1] >= -0.06, `${t.name} lowY ${t.quantization.low[1]} m droops underground`);
      assert.ok(t.minLeafY >= 0.70 && t.minFruitY >= 0.70, `${t.name} canopy/fruit clearance too low (leaf=${t.minLeafY}, fruit=${t.minFruitY})`);
    } else if (sp === 'olive') {
      assert.ok(t.heightMetres >= 4.6 && t.heightMetres <= 6.8, `${t.name} height ${t.heightMetres} m out of olive range`);
      assert.ok(t.dbhCentimetres >= 26, `${t.name} dbh ${t.dbhCentimetres} cm should be a mature gnarled olive trunk`);
      assert.ok(t.quantization.low[1] >= -0.06, `${t.name} lowY ${t.quantization.low[1]} m droops underground`);
      assert.ok(t.minLeafY >= 0.70 && t.minFruitY >= 0.70, `${t.name} canopy/fruit clearance too low (leaf=${t.minLeafY}, fruit=${t.minFruitY})`);
    } else if (sp === 'fig') {
      assert.ok(t.heightMetres >= 3.8 && t.heightMetres <= 5.8, `${t.name} height ${t.heightMetres} m out of fig range`);
      assert.ok(t.dbhCentimetres >= 15, `${t.name} dbh ${t.dbhCentimetres} cm should be a stout multi-stem fig`);
      assert.ok(t.quantization.low[1] >= -0.06, `${t.name} lowY ${t.quantization.low[1]} m droops underground`);
      assert.ok(t.minLeafY >= 0.58 && t.minFruitY >= 0.58, `${t.name} canopy/fruit clearance too low (leaf=${t.minLeafY}, fruit=${t.minFruitY})`);
    }

    // 32-bone damped-spring rest skeleton validation
    const bones = t.wind.bones;
    assert.equal(bones.length, CONTINUUM_WIND_BONES * VINEYARD_WIND_BONE_FLOATS);
    assert.ok(bones.every(Number.isFinite), `${t.name} bone rest contains non-finite value`);

    let activeBones = 0;
    for (let b = 0; b < CONTINUUM_WIND_BONES; b++) {
      const off = b * VINEYARD_WIND_BONE_FLOATS;
      const flags = Math.round(bones[off + 3]);
      const active = (flags >> 8) & 1;
      if (!active) continue;
      activeBones++;
      const parent = (flags & 63) - 1;
      assert.ok(parent < b, `${t.name} bone ${b} parent ${parent} must precede child`);
      const axisLen = Math.hypot(bones[off + 4], bones[off + 5], bones[off + 6]);
      assert.ok(Math.abs(axisLen - 1) < 0.05, `${t.name} bone ${b} axis not unit length (${axisLen})`);
      const stiffness = bones[off + 12];
      const omega = bones[off + 13];
      const damping = bones[off + 14];
      const maxBend = bones[off + 15];
      assert.ok(stiffness > 0 && omega > 0 && damping > 0, `${t.name} bone ${b} invalid spring constants`);
      if (sp === 'grapevine' && b === 0) {
        assert.equal(maxBend, 0, `${t.name} bone 0 (trellis stake + trunk) must be rigid-pinned (maxBend === 0)`);
        assert.ok(stiffness >= 1e8, `${t.name} bone 0 must be stiff-pinned`);
      } else {
        assert.ok(maxBend > 0 && maxBend < 1.0, `${t.name} bone ${b} maxBend ${maxBend} out of range`);
      }
    }
    assert.ok(activeBones >= 20, `${t.name} should have a rich active skeleton (got ${activeBones} active bones)`);
    assert.ok(t.wind.frequencyHz >= 0.25 && t.wind.frequencyHz <= 2.0, `${t.name} natural frequency ${t.wind.frequencyHz} Hz out of range`);
  }
});

test('packed binary WIND stream carries bone-0 pinned stakes, fluttering leaf along/phase, and non-fluttering fruits', async () => {
  const dir = path.join(ROOT, 'assets', 'vineyard-continuum');
  const raw = zlib.gunzipSync(await fs.readFile(path.join(dir, 'atlas.bin.gz')));
  const words = new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  const typesAt = words[CONTINUUM_HEADER.typesAt];
  const vertsAt = words[CONTINUUM_HEADER.verticesAt];
  const windAt = words[CONTINUUM_HEADER.wind];
  const vertCount = words[CONTINUUM_HEADER.vertexCount];

  let stakeVerts = 0, stakePinned = 0;
  let leafVerts = 0, leafWithFlutter = 0, leafWithAlong = 0;
  let fruitVerts = 0, fruitWithFlutter = 0;
  const speciesSeen = new Set();

  // Scan cluster vertices of all 9 types (skipping far chain vertices after each type's cluster vertex run).
  for (let id = 0; id < VINEYARD_TYPES.length; id++) {
    const tBase = typesAt + id * CONTINUUM_TYPE_WORDS;
    const farStart = words[tBase + CONTINUUM_TYPE.chainVertices];
    const nextStart = id + 1 < VINEYARD_TYPES.length
      ? words[typesAt + (id + 1) * CONTINUUM_TYPE_WORDS + CONTINUUM_TYPE.chainVertices] - words[typesAt + (id + 1) * CONTINUUM_TYPE_WORDS + CONTINUUM_TYPE.chainVertexCount]
      : vertCount;
    // Start of type id's cluster vertices is previous type's end (or 0 for id === 0).
    const clusterStart = id === 0
      ? 0
      : words[typesAt + (id - 1) * CONTINUUM_TYPE_WORDS + CONTINUUM_TYPE.chainVertices]
        + words[typesAt + (id - 1) * CONTINUUM_TYPE_WORDS + CONTINUUM_TYPE.chainVertexCount];
    assert.ok(farStart > clusterStart && nextStart >= farStart);

    for (let v = clusterStart; v < farStart; v++) {
      const vw = vertsAt + v * CONTINUUM_VERTEX_WORDS;
      const high = words[vw + 1] >>> 16;
      const word = words[vw + 3];
      const mat = word & 255;
      const species = high & 15;
      const isLeaf = (high & 16) !== 0;
      const isFruit = (high & 32) !== 0;
      speciesSeen.add(species);

      const ww = words[windAt + v];
      const bone0 = ww & 31;
      const bone1 = (ww >>> 5) & 31;
      const alongBits = (ww >>> 24) & 127;
      const leafBit = (ww >>> 31) & 1;

      if (mat === VINEYARD_MAT.STAKE) {
        stakeVerts++;
        if (bone0 === 0 && bone1 === 0 && leafBit === 0) stakePinned++;
      } else if (isLeaf) {
        leafVerts++;
        if (leafBit === 1) leafWithFlutter++;
        if (alongBits > 10) leafWithAlong++;
      } else if (isFruit) {
        fruitVerts++;
        if (leafBit === 1) fruitWithFlutter++;
      }
    }
  }

  assert.equal(speciesSeen.size, 4, 'all 4 botanical species (grapevine, apple, olive, fig) must be packed');
  assert.ok(stakeVerts > 100 && stakePinned === stakeVerts, `all trellis stake verts (${stakePinned}/${stakeVerts}) must pin rigidly to bone 0`);
  assert.ok(leafVerts > 50000 && leafWithFlutter === leafVerts, `all leaf verts (${leafWithFlutter}/${leafVerts}) must carry leaf flutter bit`);
  assert.ok(leafWithAlong > leafVerts * 0.4, `leaves must carry non-zero petiole->tip along gradient (${leafWithAlong}/${leafVerts})`);
  assert.ok(fruitVerts > 10000 && fruitWithFlutter === 0, `fruits (${fruitVerts}) must sway with branches without papery leaf flutter (got ${fruitWithFlutter})`);
});

test('buildVineyardInstancesFromBoard places trellised vineyards, croft orchards (apple/fig/olive/vine), and olive groves', () => {
  const heading = 0.42;
  const lie = ((((heading % Math.PI) + Math.PI) % Math.PI) / Math.PI);
  const qHeading = (Math.min(255, Math.round(lie * 255)) / 255) * Math.PI;
  const acrossX = -Math.sin(qHeading), acrossZ = Math.cos(qHeading);

  // Synthetic board with 3 distinct furlongs:
  //   0: VINES (40x36 m with a road cutting z = 0, a square, and a house lot)
  //   1: GARDEN (120x120 m village croft patchwork -> domestic VINE_CLOSE + ORCHARD apple/fig/olive!)
  //   2: OLIVES (60x60 m Mediterranean olive grove)
  const vineFig = new Float32Array([-20, -18, 20, -18, 20, 18, -20, 18]);
  const gardenFig = new Float32Array([40, -120, 280, -120, 280, 120, 40, 120]);
  const oliveFig = new Float32Array([-120, -30, -60, -30, -60, 30, -120, 30]);
  const board = {
    origin: { x: 0, z: 0 },
    span: 640,
    size: 40,
    index: new Uint16Array(40 * 40).fill(1),
    uses: [
      { kind: OLD_WORLD_LAND.VINES, wild: false, heading },
      { kind: OLD_WORLD_LAND.GARDEN, wild: false, heading: 0.15 },
      { kind: OLD_WORLD_LAND.OLIVES, wild: false, heading: 0.3 },
    ],
    figures: [vineFig, gardenFig, oliveFig],
    roads: [[[-25, 0], [25, 0]]],
    lanes: [],
    rivers: [],
    squares: [{ x: 10, z: 10, mean: 4 }],
    lots: [{ x: -10, z: 10, w: 6, d: 6, c: 1, s: 0 }],
  };
  const instances = buildVineyardInstancesFromBoard({
    board,
    region: { x: 0, z: 0, span: 640 },
    groundAt: (x, z) => 12 + 0.02 * x - 0.01 * z,
    tropical: false,
  });

  const bySpecies = { grapevine: 0, apple: 0, olive: 0, fig: 0 };
  let vineFurlongBays = 0, endPosts = 0;

  for (const inst of instances) {
    assert.ok(inst.type >= 0 && inst.type < VINEYARD_TYPES.length);
    const sp = VINEYARD_TYPE_SPECIES[inst.type];
    bySpecies[sp]++;
    const [x, y, z] = inst.position;
    assert.ok(Number.isFinite(y) && y > 6);
    const qLen = Math.hypot(...inst.turn);
    assert.ok(Math.abs(qLen - 1) < 1e-4, 'instance turn must be a unit quaternion');

    // Inside the VINES furlong: verify exact 2.35 m row alignment, end-posts (type 2), and exclusions.
    if (x >= -20 && x <= 20 && z >= -18 && z <= 18) {
      vineFurlongBays++;
      const across = x * acrossX + z * acrossZ;
      const mod = Math.abs(across / VINEYARD_ROW_SPACING_M - Math.round(across / VINEYARD_ROW_SPACING_M));
      assert.ok(mod < 1e-4, `row centre drifted from 2.35 m grid by ${mod}`);
      assert.ok(Math.abs(z) >= 5.5, `vine bay intruded onto road at z=${z.toFixed(2)}`);
      assert.ok(Math.hypot(x - 10, z - 10) >= 6.9, `vine bay intruded onto square`);
      assert.ok(!(Math.abs(x + 10) < 5.3 && Math.abs(z - 10) < 5.3), `vine bay intruded onto house lot`);
      if (inst.type === 2) endPosts++;
    }
  }

  assert.ok(vineFurlongBays >= 20, `expected rich vineyard rows, got ${vineFurlongBays}`);
  assert.ok(endPosts > 0, 'vineyard rows should have braced timber end-posts (type 2)');
  assert.ok(bySpecies.grapevine > vineFurlongBays, 'village croft VINE_CLOSE subplots should add domestic vine bays');
  assert.ok(bySpecies.apple > 0, 'village croft orchards should place apple trees');
  assert.ok(bySpecies.olive > 0, 'olive groves & crofts should place olive trees');
  assert.ok(bySpecies.fig > 0, 'village croft orchards should place fig trees');

  // Tropical climates should not plant Mediterranean vineyards or temperate croft orchards.
  const tropicalInst = buildVineyardInstancesFromBoard({
    board,
    region: { x: 0, z: 0, span: 400 },
    groundAt: () => 10,
    tropical: true,
  });
  assert.equal(tropicalInst.length, 0);
});

test('buildVineyardInstancesFromBoard populates all 4 cultivated botanical species on baked Lisbon 1550 board', async () => {
  const lisbonPath = path.join(ROOT, BAKED_BOARDS['lisbon:1550']);
  let raw;
  try { raw = await fs.readFile(lisbonPath, 'utf8'); } catch { return; }
  const baked = JSON.parse(raw);
  const sN = BOARD_SURVEY_SIZE, tN = 129, heights = new Float32Array(tN * tN);
  for (let j = 0; j < tN; j++) {
    const sy = (j / (tN - 1)) * (sN - 1), y0 = Math.min(sN - 2, Math.floor(sy)), ty = sy - y0;
    for (let i = 0; i < tN; i++) {
      const sx = (i / (tN - 1)) * (sN - 1), x0 = Math.min(sN - 2, Math.floor(sx)), tx = sx - x0;
      heights[j * tN + i] = (baked.survey[y0 * sN + x0] * (1 - tx) + baked.survey[y0 * sN + x0 + 1] * tx) * (1 - ty)
        + (baked.survey[(y0 + 1) * sN + x0] * (1 - tx) + baked.survey[(y0 + 1) * sN + x0 + 1] * tx) * ty;
    }
  }
  registerBakedBoard(baked);
  const reg = { ...baked.region, size: tN, biomeSize: 128, albedoSize: 256, year: baked.year };
  const country = oldWorldCountry(reg, heights, { center: { x: reg.x, z: reg.z }, clearRadius: 120, instances: [] });
  const groundAt = (x, z) => {
    const u = ((x - reg.x) / reg.span + 0.5) * (tN - 1);
    const v = ((z - reg.z) / reg.span + 0.5) * (tN - 1);
    const i0 = Math.max(0, Math.min(tN - 2, Math.floor(u)));
    const j0 = Math.max(0, Math.min(tN - 2, Math.floor(v)));
    const fx = Math.max(0, Math.min(1, u - i0)), fz = Math.max(0, Math.min(1, v - j0));
    return (heights[j0 * tN + i0] * (1 - fx) + heights[j0 * tN + i0 + 1] * fx) * (1 - fz)
      + (heights[(j0 + 1) * tN + i0] * (1 - fx) + heights[(j0 + 1) * tN + i0 + 1] * fx) * fz;
  };
  const instances = buildVineyardInstancesFromBoard({
    board: country.board,
    region: reg,
    groundAt,
    tropical: country.board.tropical,
  });
  const counts = { grapevine: 0, apple: 0, olive: 0, fig: 0 };
  for (const inst of instances) counts[VINEYARD_TYPE_SPECIES[inst.type]]++;
  assert.ok(counts.grapevine > 50, `Lisbon should have vineyard rows (got ${counts.grapevine})`);
  assert.ok(counts.apple > 10, `Lisbon crofts should have apple trees (got ${counts.apple})`);
  assert.ok(counts.olive > 10, `Lisbon should have olive groves & croft olives (got ${counts.olive})`);
  assert.ok(counts.fig > 10, `Lisbon crofts should have fig trees (got ${counts.fig})`);
});

test('seasonal phenology handles deciduous vines/apples/figs, evergreen olives, fruit ripening, and hemisphere flip', () => {
  const janN = vineyardSeasonParams(Date.UTC(1550, 0, 15), 38.7);   // winter N
  const julN = vineyardSeasonParams(Date.UTC(1550, 6, 15), 38.7);   // midsummer N
  const sepN = vineyardSeasonParams(Date.UTC(1550, 8, 25), 38.7);   // late September harvest N
  const octN = vineyardSeasonParams(Date.UTC(1550, 9, 28), 38.7);   // late October autumn N
  const novN = vineyardSeasonParams(Date.UTC(1550, 10, 20), 38.7);  // November olive harvest N

  assert.equal(janN.length, 16);
  // Layout per species: [fruitSize, ripeness, leafiness, autumnTurn]
  // Deciduous grapevine (0..3), apple (4..7), fig (12..15): bare & fruitless in January, lush in July, autumn in late Oct.
  for (const off of [0, 4, 12]) {
    assert.ok(janN[off + 2] < 0.05 && janN[off] === 0, `deciduous offset ${off} must be bare and fruitless in January`);
    assert.ok(julN[off + 2] > 0.9 && julN[off + 3] < 0.05, `deciduous offset ${off} must be in full green leaf in July`);
    assert.ok(sepN[off + 1] > 0.75, `deciduous offset ${off} fruit must ripen by late September`);
    assert.ok(octN[off + 3] > 0.40, `deciduous offset ${off} leaves must turn autumn colour by late October`);
  }
  // Evergreen olive (8..11): stays in full silvery leaf in January, zero autumn turn, ripens in November!
  assert.equal(janN[8 + 2], 1.0, 'evergreen olive must stay in full leaf in January');
  assert.equal(janN[8 + 3], 0.0, 'evergreen olive must never turn autumn deciduous colour');
  assert.ok(novN[8 + 1] > 0.70 && novN[8] > 0.30, 'olives should ripen into black drupes by November');

  // Southern hemisphere inversion: January is midsummer, July is dormant winter.
  const janS = vineyardSeasonParams(Date.UTC(1550, 0, 15), -34.0);
  const julS = vineyardSeasonParams(Date.UTC(1550, 6, 15), -34.0);
  assert.ok(janS[2] > 0.9 && julS[2] < 0.05, 'Southern hemisphere seasons must invert cleanly');

  // Lisbon climate verification: March 4 (day 63) must have dormant/bare grapevine & fig while olive stays 100% evergreen,
  // and August 28 (day 240) must have all 4 species in full leaf with ripe/ripening fruit.
  const LISBON = { latitude: 38.71, monthlyTempC: [12.9, 12.8, 13.8, 15, 16.9, 18.9, 19.9, 20.5, 20, 18.6, 15.5, 13.5] };
  const mar4Lisbon = vineyardSeasonParams(Date.UTC(1550, 2, 4), 38.71, LISBON);
  const aug28Lisbon = vineyardSeasonParams(Date.UTC(1550, 7, 28), 38.71, LISBON);
  // March 4 (day 63): grapevine (0..3), apple (4..7), and fig (12..15) dormant/bare; olive (8..11) evergreen!
  for (const [label, off] of [['grapevine', 0], ['apple', 4], ['fig', 12]]) {
    assert.ok(mar4Lisbon[off + 2] < 0.05 && mar4Lisbon[off] === 0, `Lisbon March 4 ${label} must be dormant/bare and fruitless (got leaf=${mar4Lisbon[off + 2]})`);
  }
  assert.equal(mar4Lisbon[8 + 2], 1.0, 'Lisbon March 4 olive must stay 100% evergreen');
  // Also verify GPU season table clock on Lisbon March 4 (day 63): grapevine (0) and fig (7) have spring < 0 (dormant)!
  const lisbonTable = vineyardSeasonTable(LISBON, 38.71);
  const phaseAt = (ms) => {
    const y = new Date(ms).getUTCFullYear();
    const t = (ms - Date.UTC(y, 0, 1)) / (86400000 * 365.2425);
    return t - Math.floor(t);
  };
  const mar4Phase = phaseAt(Date.UTC(1550, 2, 4));
  const aug28Phase = phaseAt(Date.UTC(1550, 7, 28));
  const springClockAt = (tbl, id, phase) => {
    const at = id * VINEYARD_WIND_SEASON_ROWS * 4;
    const mid = tbl[at], budRel = tbl[at + 1], span = tbl[at + 2];
    const q = ((phase - mid) % 1 + 1) % 1;
    return (q - budRel) / span;
  };
  assert.ok(springClockAt(lisbonTable, 0, mar4Phase) < -0.2, 'Lisbon March 4 GPU grapevine spring clock must be dormant (< 0)');
  assert.ok(springClockAt(lisbonTable, 3, mar4Phase) < -0.2, 'Lisbon March 4 GPU apple spring clock must be dormant (< 0)');
  assert.ok(springClockAt(lisbonTable, 7, mar4Phase) < -0.2, 'Lisbon March 4 GPU fig spring clock must be dormant (< 0)');
  // August 28 (day 240): all 4 species in full green leaf with ripe/ripening fruit!
  for (const [label, off] of [['grapevine', 0], ['apple', 4], ['olive', 8], ['fig', 12]]) {
    assert.ok(aug28Lisbon[off + 2] > 0.95, `Lisbon Aug 28 ${label} must be in full leaf (got ${aug28Lisbon[off + 2]})`);
    assert.ok(aug28Lisbon[off] > 0.85, `Lisbon Aug 28 ${label} must carry full-sized fruit (got ${aug28Lisbon[off]})`);
  }
  assert.ok(aug28Lisbon[0 + 1] > 0.70, 'Lisbon Aug 28 grapevine fruit must be ripe/ripening');
  assert.ok(aug28Lisbon[4 + 1] > 0.55, 'Lisbon Aug 28 apple fruit must be ripening');
  assert.ok(aug28Lisbon[12 + 1] > 0.90, 'Lisbon Aug 28 fig fruit must be ripe');
  for (const id of [0, 3, 7]) {
    assert.ok(springClockAt(lisbonTable, id, aug28Phase) > 1.0, `Lisbon Aug 28 GPU type ${id} must be in full leaf`);
  }

  // GPU seasonal table (vineyardSeasonTable): evergreen olives (types 5 & 6) are all zero -> spare.y == 0u on GPU!
  const table = vineyardSeasonTable(null, 38.7);
  for (const id of [5, 6]) {
    const at = id * VINEYARD_WIND_SEASON_ROWS * 4;
    for (let k = 0; k < 12; k++) {
      assert.equal(table[at + k], 0, `evergreen olive type ${id} season table row must be zero`);
    }
  }
  for (const id of VINEYARD_BARE_TYPE_IDS) {
    const at = id * VINEYARD_WIND_SEASON_ROWS * 4;
    assert.ok(table[at + 2] > 0 && table[at + 7] > 0, `deciduous type ${id} must have active spring & autumn spans`);
    assert.equal(table[at + 11], 0, `temperate deciduous type ${id} floor should be 0`);
  }
  assert.deepEqual(Array.from(VINEYARD_BARE_TYPE_IDS), [0, 1, 2, 3, 4, 7, 8]);
  assert.equal(vineyardSpeciesSeason('olive', 15, 38.7)[2], 1.0);
  assert.equal(VINEYARD_SPECIES.OLIVE, 2);
});

test('vineyard WIND continuum WGSL modules (view, shadow, cardBake, wind) obey TBDR limits and WIND pose rules', async () => {
  const viewWGSL = continuumModuleWGSL({ pass: 'view', material: VINEYARD_CONTINUUM_MATERIAL_SPEC });
  const shadowWGSL = continuumModuleWGSL({ pass: 'shadow', material: VINEYARD_CONTINUUM_MATERIAL_SPEC });
  const cardBakeWGSL = continuumModuleWGSL({ pass: 'cardBake', material: VINEYARD_CONTINUUM_MATERIAL_SPEC });
  const windWGSL = vineyardWindComputeWGSL();

  for (const [label, src] of [['view', viewWGSL], ['shadow', shadowWGSL], ['cardBake', cardBakeWGSL], ['wind', windWGSL]]) {
    assert.ok(src.length > 500, `${label} WGSL should be non-empty`);
    assert.ok(!/\bdiscard\b/.test(src), `${label} WGSL must have zero discard (AGENTS.md rule 2)`);
    assertBalancedBraces(label, src);
    const storageCount = countStorageBindings(src);
    assert.ok(storageCount <= 8, `${label} WGSL exceeds TBDR storage buffer limit (${storageCount} > 8)`);
    const texCount = (src.match(/\btexture_(2d|2d_array|cube|depth_2d)\b/g) || []).length;
    assert.ok(texCount <= 16, `${label} WGSL exceeds TBDR sampled texture limit (${texCount} > 16)`);
  }

  assert.equal(VINEYARD_CONTINUUM_MATERIAL_SPEC.coverage, true);
  assert.equal(VINEYARD_CONTINUUM_MATERIAL_SPEC.visibility, false);

  for (const b of VINEYARD_CONTINUUM_BINDINGS) {
    assert.ok(new RegExp(`@group\\(0\\)\\s*@binding\\(${b}\\)`).test(viewWGSL), `missing @group(0) @binding(${b}) in view WGSL`);
  }
  for (const fn of ['continuumWindPose', 'continuumWindBones', 'continuumWindFlutter', 'continuumLeafSeason']) {
    assert.ok(viewWGSL.includes(fn), `view WGSL missing WIND function ${fn}`);
    assert.ok(shadowWGSL.includes(fn), `shadow WGSL missing WIND function ${fn}`);
  }
  for (const ep of ['fn vineyardWindHead', 'fn vineyardWindLanes', 'fn vineyardPoseSync']) {
    assert.ok(windWGSL.includes(ep), `wind compute WGSL missing entry point ${ep}`);
  }
  assert.ok(windWGSL.includes('vineyardDamage'), 'wind compute WGSL must read per-instance vineyardDamage buffer');
  assert.ok(windWGSL.includes('CONTINUUM_STRUCK'), 'wind compute WGSL must flag struck instances with CONTINUUM_STRUCK');
  assert.ok(windWGSL.includes('1.5707963'), 'wind compute WGSL must tip 3.6 m grapevine bays rigidly sideways across the row');
  assert.ok(viewWGSL.includes('held.x<=0.0||p.position.y>held.x'), 'continuum-wind.js must support rigid full-body fall when hinge height <= 0');
  const vcSrc = await fs.readFile(path.join(ROOT, 'js/vineyard-continuum.js'), 'utf8');
  assert.doesNotMatch(vcSrc, /scene\.send\([^,]+,\s*[^)]*\+\s*1\)/, 'single-instance scene.send must pass count=1, never end index');
  assert.ok(viewWGSL.includes('continuumWindWound'), 'view WGSL must expose raw splintered heartwood on wounded stakes/trunks');
  assert.ok(viewWGSL.includes('smoothstep(0.08,0.38,p.position.y)'), 'continuum-wind.js must use 0.08-0.38 m root-pin ramp for vine canes');
  assert.ok(viewWGSL.includes('if(twigs<=1e-4){out.hidden=true;return out;}'), 'continuum-wind.js must hide sub-1e-4 winter twig slivers cleanly');
  assert.ok(!viewWGSL.includes('v.season.w< -1e-4'), 'vineyard-continuum.js must test v.season.w<0.0 to avoid winter dead-zone leaf pop-in');
  assert.ok(!/,\s*\)/.test(viewWGSL), 'view WGSL must have zero trailing commas in parameter lists or calls (WebKit Safari safety)');
  assert.ok(!/,\s*\)/.test(cardBakeWGSL), 'cardBake WGSL must have zero trailing commas in parameter lists or calls (WebKit Safari safety)');
  assert.ok(!shadowWGSL.includes('leafLayer:i32'), 'shadow WGSL must use u32 for flat leafLayer varying');
  assert.ok(viewWGSL.includes('if(hasCached){'), 'vineSampleBotany must skip redundant textureSampleGrad when pigment is cached');
  assert.ok(VINEYARD_BAY_LENGTH_M > 3.0 && VINEYARD_ROW_SPACING_M > 2.0);
});

test('mobile vineyard continuum atlas and <=2048px 2D botanical texture grids stay within iOS Safari limits', async () => {
  const mobManifest = JSON.parse(await fs.readFile(path.join(ROOT, VINEYARD_CONTINUUM_MOBILE_ASSETS['manifest.json']), 'utf8'));
  validateVineyardContinuumManifest(mobManifest);
  assert.ok(mobManifest.atlas.bytes < 12 * 1024 * 1024, `mobile vineyard atlas too large for iOS Jetsam: ${mobManifest.atlas.bytes} bytes`);
  const gz = await fs.readFile(path.join(ROOT, VINEYARD_CONTINUUM_MOBILE_ASSETS['atlas.bin.gz']));
  assert.equal(gz.length, mobManifest.atlas.gzip.bytes);
  const raw = zlib.gunzipSync(gz);
  assert.equal(raw.length, mobManifest.atlas.bytes);
  assert.equal(crypto.createHash('sha256').update(raw).digest('hex'), mobManifest.atlas.sha256);
  const words = new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  checkContinuumAtlas(words, 'vineyard mobile');

  const pngDims = (buf) => [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  const webpDims = (buf) => {
    const tag = buf.toString('ascii', 12, 16);
    if (tag === 'VP8X') return [1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)), 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))];
    if (tag === 'VP8L') { const bits = buf.readUInt32LE(21); return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1]; }
    if (tag === 'VP8 ') return [buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff];
    throw Error(`Unsupported WebP chunk: ${tag}`);
  };
  for (const [key, grid, expectedTile] of [
    ['bark-albedo.webp', VINEYARD_BARK_GRID, 512],
    ['bark-detail.webp', VINEYARD_BARK_GRID, 512],
    ['leaf-albedo.png', VINEYARD_LEAF_GRID, 256],
    ['leaf-detail.png', VINEYARD_LEAF_GRID, 256],
  ]) {
    const buf = await fs.readFile(path.join(ROOT, VINEYARD_CONTINUUM_ASSETS[key]));
    const [w, h] = key.endsWith('.png') ? pngDims(buf) : webpDims(buf);
    assert.equal(w, grid[0] * expectedTile, `${key} width must match ${grid[0]}x${expectedTile}`);
    assert.equal(h, grid[1] * expectedTile, `${key} height must match ${grid[1]}x${expectedTile}`);
    assert.ok(w <= 2048 && h <= 2048, `${key} (${w}x${h}) must stay <= 2048px on every axis for iOS Safari`);
  }
});

test('vineyard and orchard wood-only ballistics hit pitched stakes & trunks, pass through leaves, wound/fell, and persist across streams', async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(ROOT, 'assets/vineyard-continuum/manifest.json'), 'utf8'));
  const shapes = buildVineyardTrunkShapes(manifest);
  assert.equal(shapes.length, VINEYARD_TYPES.length);
  for (let i = 0; i < shapes.length; i++) {
    assert.ok(shapes[i].count >= 4, `prototype ${i} (${VINEYARD_TYPES[i]}) must have wood collision capsules`);
  }

  // Instance 0: hillside vine-a pitched slightly along +X; Instance 1: stout olive-a tree at (20, 10, 0).
  const instances = [
    { position: [0, 10, 0], turn: [0, 0, Math.sin(0.1), Math.cos(0.1)], scale: 1.0, type: 0, species: 'grapevine', seed: 1, tint: [1, 1, 1] },
    { position: [20, 10, 0], turn: [0, 0, 0, 1], scale: 1.0, type: 5, species: 'olive', seed: 2, tint: [1, 1, 1] },
  ];
  const damageData = new Float32Array(instances.length * 4);
  const grid = buildVineyardTrunkGrid(instances, shapes, damageData);

  // 1. Shot passing high through upper grape leaves (y=1.18 at x=0, away from stake at x=-1.76) must pass cleanly through!
  const leafMiss = sweepVineyardTrunks(grid, [0, 11.18, -3], [0, 11.18, 3], 0.06);
  assert.equal(leafMiss, null, 'shot through airy grape leaves above wood must not stop on foliage');

  // 2. Shot striking the pitched chestnut stake near local x=-1.76, y=0.6 -> hits cleanly and snaps on one 24-pdr hit!
  const cos2 = Math.cos(0.2), sin2 = Math.sin(0.2);
  const stakeWX = -1.76 * cos2 - 0.6 * sin2;
  const stakeWY = 10 + (-1.76 * sin2 + 0.6 * cos2);
  const stakeHit = sweepVineyardTrunks(grid, [stakeWX, stakeWY, -4], [stakeWX, stakeWY, 4], 0.08);
  assert.ok(stakeHit, 'shot at pitched chestnut trellis stake must register a wood hit');
  assert.equal(stakeHit.sceneryType, 'vineyard');
  assert.equal(stakeHit.treeIndex, 0);
  assert.equal(stakeHit.vineyardTree.onTrunk, true);

  const strikes = new Map();
  const vineRes = strikeVineyardInstance(
    instances, damageData, 0, shapes[0],
    { energy: 350000, bearing: Math.PI * 0.5, height: stakeHit.vineyardTree.height, onTrunk: true, hot: true, now: 12.5, groundAt: () => 10 },
    strikes,
  );
  assert.equal(vineRes.felled, true, '24-pounder round shot must snap and fell a chestnut vine stake');
  assert.ok(damageData[0] < 0, 'felled vine bay writes negative fall start time into GPU damage buffer');
  assert.ok(damageData[3] > 0, 'felled vine bay writes expanded frustum reach');

  // Grapevine bays tip rigidly sideways at ground level (height=0), so shots above ground pass cleanly over!
  assert.equal(vineRes.record.height, 0, 'felled grapevine bay must hinge rigidly at ground level (height=0)');
  const highWX = -1.76 * cos2 - 1.15 * sin2;
  const highWY = 10 + (-1.76 * sin2 + 1.15 * cos2);
  const overFelledVine = sweepVineyardTrunks(grid, [highWX, highWY, -4], [highWX, highWY, 4], 0.06);
  assert.equal(overFelledVine, null, 'shot above felled grapevine bay must pass cleanly through');

  // 3. Stout gnarled olive trunk: low-energy grazing shot wounds first (damageData > 0), second heavy shot fells it
  // leaving a standing stump that still stops low shots while letting high shots fly cleanly over!
  const oliveHit = sweepVineyardTrunks(grid, [20, 10.6, -5], [20, 10.6, 5], 0.08);
  assert.ok(oliveHit, 'shot at olive trunk must hit');
  assert.equal(oliveHit.sceneryType, 'orchard');
  assert.equal(oliveHit.treeIndex, 1);

  const wound1 = strikeVineyardInstance(
    instances, damageData, 1, shapes[5],
    { energy: 250000, bearing: Math.PI * 0.5, height: oliveHit.vineyardTree.height, onTrunk: true, hot: false, now: 14.0, groundAt: () => 10 },
    strikes,
  );
  assert.equal(wound1.felled, false, 'moderate round shot should wound stout gnarled olive trunk first');
  assert.ok(damageData[4] > 0, 'wounded olive writes positive wound code into GPU damage buffer');

  const fell2 = strikeVineyardInstance(
    instances, damageData, 1, shapes[5],
    { energy: 900000, bearing: Math.PI * 0.5, height: oliveHit.vineyardTree.height, onTrunk: true, hot: false, now: 16.0, groundAt: () => 10 },
    strikes,
  );
  assert.equal(fell2.felled, true, 'second heavy cannonball must fell wounded olive trunk');
  assert.ok(damageData[4] < 0);
  const overOliveStump = sweepVineyardTrunks(grid, [20, 11.4, -5], [20, 11.4, 5], 0.06);
  assert.equal(overOliveStump, null, 'shot above felled olive stump height must fly cleanly over');
  const onOliveStump = sweepVineyardTrunks(grid, [20, 10.25, -5], [20, 10.25, 5], 0.06);
  assert.ok(onOliveStump && onOliveStump.treeIndex === 1, 'shot below felled olive stump height must still stop on the standing stump');

  // 4. Blast damage & save/restore round-trip!
  const blastInsts = [
    { position: [50, 10, 0], turn: [0, 0, 0, 1], scale: 1.0, type: 1, species: 'grapevine', seed: 3, tint: [1, 1, 1] },
  ];
  const blastDmg = new Float32Array(4);
  const b1 = blastVineyardInstance(blastInsts, blastDmg, 0, shapes[1], 51, 0, strikes, { now: 20, groundAt: () => 10 });
  assert.equal(b1.felled, false);
  const b2 = blastVineyardInstance(blastInsts, blastDmg, 0, shapes[1], 51, 0, strikes, { now: 21, groundAt: () => 10 });
  assert.equal(b2.felled, true, 'two close blasts must topple a vine bay');

  const saved = forestStrikesToSave(strikes, { x: 0, z: 0 });
  assert.equal(saved.length, 3);
  const restored = forestStrikesFromSave(saved, { x: 0, z: 0 });
  assert.equal(restored.size, 3);
});

test('multi-section and camera-centered mobile streaming re-prioritize nearest vineyards/orchards under capacity caps', () => {
  const makeBoard = (ox, oz) => ({
    origin: { x: ox, z: oz },
    span: 1000,
    uses: [{ kind: OLD_WORLD_LAND.VINES, heading: 0, wild: false }],
    figures: [[ox - 40, oz - 40, ox + 40, oz - 40, ox + 40, oz + 40, ox - 40, oz + 40]],
    roads: [], lanes: [], streets: [], bridges: [], rivers: [], squares: [], lots: [],
  });
  const secA = { board: makeBoard(0, 0), region: { x: 0, z: 0, span: 1000 } };
  const secB = { board: makeBoard(2000, 0), region: { x: 2000, z: 0, span: 1000 } };

  // Uncapped multi-section: combines BOTH sections with zero duplicates.
  const both = buildVineyardInstancesFromSections({
    sections: [secA, secB],
    groundAt: () => 20,
    maxInstances: 5000,
    croftLayout: false,
  });
  const hasA = both.some((inst) => Math.abs(inst.position[0]) < 100);
  const hasB = both.some((inst) => Math.abs(inst.position[0] - 2000) < 100);
  assert.ok(hasA && hasB, 'multi-section builder must populate both primary and neighbor sections');
  assert.equal(both.clipped, false);

  // Capped mobile streaming: focus near secB populates secB first and sets clipped=true!
  const nearB = buildVineyardInstancesFromSections({
    sections: [secA, secB],
    groundAt: () => 20,
    maxInstances: 100,
    focus: { x: 2000, z: 0 },
    croftLayout: false,
  });
  assert.equal(nearB.length, 100);
  assert.equal(nearB.clipped, true);
  assert.ok(nearB.every((inst) => Math.abs(inst.position[0] - 2000) < 100), 'camera-focused mobile cap must populate nearest section first');
});
