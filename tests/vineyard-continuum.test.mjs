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
  VINEYARD_MAT,
  VINEYARD_CONTINUUM_BINDINGS,
  buildVineyardBayMesh,
  validateVineyardContinuumManifest,
  vineyardSeasonParams,
  buildVineyardInstancesFromBoard,
} from '../js/vineyard-continuum.js';
import { VINEYARD_CONTINUUM_MATERIAL_SPEC } from '../js/wgsl/vineyard-continuum.js';
import { continuumModuleWGSL } from '../js/wgsl/continuum-cut.js';
import { OLD_WORLD_LAND } from '../js/old-world.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

test('baked vineyard continuum manifest and atlas.bin.gz are valid and hash-verified', async () => {
  const dir = path.join(ROOT, 'assets', 'vineyard-continuum');
  const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.format, VINEYARD_CONTINUUM_FORMAT);
  assert.equal(manifest.version, VINEYARD_CONTINUUM_VERSION);
  validateVineyardContinuumManifest(manifest);
  assert.equal(manifest.types.length, VINEYARD_TYPES.length);

  const gz = await fs.readFile(path.join(dir, 'atlas.bin.gz'));
  const raw = zlib.gunzipSync(gz);
  const sha = crypto.createHash('sha256').update(raw).digest('hex');
  assert.equal(raw.byteLength, manifest.atlas.bytes);
  assert.equal(sha, manifest.atlas.sha256);

  for (const t of manifest.types) {
    assert.ok(t.clusters.count >= 4, `${t.name} must have baked clusters`);
    assert.ok(t.sourceTriangles >= 1500, `${t.name} must have rich 3D vine geometry (got ${t.sourceTriangles})`);
    assert.ok(t.chain.coreTriangles >= 4 && t.chain.coreTriangles <= 24, `${t.name} far core triangles out of range: ${t.chain.coreTriangles}`);
  }
});

test('buildVineyardBayMesh constructs real 3D trunks, stakes, canes, elevated grape leaves, and grape clusters', () => {
  for (let v = 0; v < VINEYARD_TYPES.length; v++) {
    const mesh = buildVineyardBayMesh(v);
    assert.ok(mesh.triangles >= 1500, `variant ${v} should have dense 3D geometry (got ${mesh.triangles})`);
    assert.equal(mesh.vertices.length, mesh.triangles * 24);
    assert.equal(mesh.parts.length, mesh.triangles);

    const matCounts = new Int32Array(5);
    let minLeafY = Infinity, maxLeafY = -Infinity;
    let minBarkY = Infinity, maxStakeY = -Infinity;
    for (let i = 0; i < mesh.vertices.length; i += 8) {
      const y = mesh.vertices[i + 1];
      const mat = Math.round(mesh.vertices[i + 6]);
      if (mat >= 0 && mat < 5) matCounts[mat]++;
      if (mat === VINEYARD_MAT.LEAF) {
        if (y < minLeafY) minLeafY = y;
        if (y > maxLeafY) maxLeafY = y;
      } else if (mat === VINEYARD_MAT.BARK) {
        if (y < minBarkY) minBarkY = y;
      } else if (mat === VINEYARD_MAT.STAKE) {
        if (y > maxStakeY) maxStakeY = y;
      }
    }
    assert.ok(matCounts[VINEYARD_MAT.BARK] > 0, `variant ${v} missing bark`);
    assert.ok(matCounts[VINEYARD_MAT.STAKE] > 0, `variant ${v} missing stakes`);
    assert.ok(matCounts[VINEYARD_MAT.CANE] > 0, `variant ${v} missing canes`);
    assert.ok(matCounts[VINEYARD_MAT.LEAF] > 1500, `variant ${v} needs lush 3D grape leaves`);
    assert.ok(matCounts[VINEYARD_MAT.GRAPE] > 0, `variant ${v} missing grape clusters`);
    assert.ok(minBarkY <= 0.01, `variant ${v} trunks should root into the ground`);
    assert.ok(minLeafY >= 0.30, `variant ${v} leaves (${minLeafY.toFixed(2)} m) should sit above exposed woody trunks`);
    assert.ok(maxLeafY >= 1.25 && maxLeafY <= 1.85, `variant ${v} canopy top (${maxLeafY.toFixed(2)} m) should match real trellised vines`);
    assert.ok(maxStakeY >= 1.15, `variant ${v} trellis stake should rise through the canopy`);
  }
});

test('buildVineyardInstancesFromBoard aligns rows to VINEYARD_ROW_SPACING_M, places end-posts, and honours exclusions', () => {
  const heading = 0.42;
  const lie = ((((heading % Math.PI) + Math.PI) % Math.PI) / Math.PI);
  const qHeading = (Math.min(255, Math.round(lie * 255)) / 255) * Math.PI;
  const acrossX = -Math.sin(qHeading), acrossZ = Math.cos(qHeading);

  // 40 m x 36 m synthetic vineyard furlong plus a road cutting near z = 0
  const fig = new Float32Array([-20, -18, 20, -18, 20, 18, -20, 18]);
  const board = {
    origin: { x: 0, z: 0 },
    span: 200,
    size: 40,
    index: new Uint16Array(40 * 40).fill(1),
    uses: [{ kind: OLD_WORLD_LAND.VINES, wild: false, heading }],
    figures: [fig],
    roads: [[[-25, 0], [25, 0]]],
    lanes: [],
    rivers: [],
    squares: [{ x: 10, z: 10, mean: 4 }],
    lots: [{ x: -10, z: 10, w: 6, d: 6, c: 1, s: 0 }],
  };
  const instances = buildVineyardInstancesFromBoard({
    board,
    region: { x: 0, z: 0, span: 200 },
    groundAt: (x, z) => 12 + 0.04 * x - 0.02 * z,
    tropical: false,
  });
  assert.ok(instances.length >= 20, `expected rich vineyard rows, got ${instances.length}`);
  let endPosts = 0;
  for (const inst of instances) {
    const [x, y, z] = inst.position;
    assert.ok(Number.isFinite(y) && y > 10);
    // Every instance centre lies on across = k * VINEYARD_ROW_SPACING_M (bare sandy earth strip).
    const across = x * acrossX + z * acrossZ;
    const mod = Math.abs(across / VINEYARD_ROW_SPACING_M - Math.round(across / VINEYARD_ROW_SPACING_M));
    assert.ok(mod < 1e-4, `row centre drifted from 2.35 m grid by ${mod}`);
    // Road, square, and house-lot exclusions keep paths, plazas, and buildings clear.
    assert.ok(Math.abs(z) >= 5.5, `vine bay intruded onto road at z=${z.toFixed(2)}`);
    assert.ok(Math.hypot(x - 10, z - 10) >= 6.9, `vine bay intruded onto square at (${x.toFixed(1)}, ${z.toFixed(1)})`);
    assert.ok(!(Math.abs(x + 10) < 5.3 && Math.abs(z - 10) < 5.3), `vine bay intruded onto house lot at (${x.toFixed(1)}, ${z.toFixed(1)})`);
    if (inst.type >= 6) endPosts++;
  }
  assert.ok(endPosts > 0, 'rows should have braced timber end-posts (types 6..7)');

  // Tropical climates should not plant Mediterranean trellised vineyards.
  const tropicalInst = buildVineyardInstancesFromBoard({
    board,
    region: { x: 0, z: 0, span: 200 },
    groundAt: () => 10,
    tropical: true,
  });
  assert.equal(tropicalInst.length, 0);
});

test('vineyardSeasonParams tracks Iberian/Mediterranean leafiness, veraison, and autumn gold', () => {
  const summer = vineyardSeasonParams(Date.UTC(1550, 6, 15), 38.7); // July
  const harvest = vineyardSeasonParams(Date.UTC(1550, 8, 25), 38.7); // late September
  const autumn = vineyardSeasonParams(Date.UTC(1550, 9, 25), 38.7); // late October
  const winter = vineyardSeasonParams(Date.UTC(1550, 0, 15), 38.7); // January
  assert.ok(summer[0] > 0.9 && summer[1] < 0.05);
  assert.ok(harvest[2] > 0.85, 'grapes should ripen by late September');
  assert.ok(autumn[1] > 0.5, 'leaves should turn autumn gold/russet in late October');
  assert.ok(winter[0] < 0.1, 'vines should be dormant in January');
});

test('vineyard continuum WGSL modules stay discard-free and obey TBDR binding limits', () => {
  const viewWGSL = continuumModuleWGSL({ pass: 'view', material: VINEYARD_CONTINUUM_MATERIAL_SPEC });
  const cardBakeWGSL = continuumModuleWGSL({ pass: 'cardBake', material: VINEYARD_CONTINUUM_MATERIAL_SPEC });
  for (const [label, src] of [['view', viewWGSL], ['cardBake', cardBakeWGSL]]) {
    assert.ok(src.length > 500, `${label} WGSL should be non-empty`);
    assert.ok(!/\bdiscard\b/.test(src), `${label} WGSL must have zero discard (AGENTS.md rule 2)`);
    let depth = 0;
    for (const ch of src) {
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      assert.ok(depth >= 0, `${label} WGSL unbalanced closing brace`);
    }
    assert.equal(depth, 0, `${label} WGSL unbalanced braces`);
  }
  assert.equal(VINEYARD_CONTINUUM_MATERIAL_SPEC.visibility, true);
  // Every binding in VINEYARD_CONTINUUM_BINDINGS must be declared at @group(0) in the view shader.
  for (const b of VINEYARD_CONTINUUM_BINDINGS) {
    assert.ok(new RegExp(`@group\\(0\\)\\s*@binding\\(${b}\\)`).test(viewWGSL), `missing @group(0) @binding(${b}) in view WGSL`);
  }
  assert.ok(VINEYARD_BAY_LENGTH_M > 3.0 && VINEYARD_ROW_SPACING_M > 2.0);
});
