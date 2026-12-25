// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Asset & ecology verification for Waterworld's 4 physical wild game & bird species:
//   - deer (16th-century European red deer, 13-joint ANIMAL_JOINT quadruped rig)
//   - rabbit (wild European rabbit, 13-joint ANIMAL_JOINT quadruped rig)
//   - pigeon (rock dove / dovecote pigeon, 7-joint articulated bird flight rig)
//   - gull (coastal harbor seagull, 7-joint articulated bird flight rig)
// Verifies strict watertight 2-manifold geometry, outward normals, real metric dimensions,
// rig joint coverage, Nano Banana 3 PBR textures, and deterministic board wildlife ecology.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  WILDLIFE_BIRD_JOINT,
  WILDLIFE_BIRD_JOINTS,
  WILDLIFE_GAME_ALBEDO_ASSETS,
  WILDLIFE_GAME_DETAIL_ASSETS,
  WILDLIFE_GAME_NAMES,
  WILDLIFE_GAME_PACK_ASSET,
  WILDLIFE_GAME_SPECS,
  WILDLIFE_RIG_KIND,
  birdSegment,
  birdSkin,
  getWildlifeGameMeshes,
} from '../js/models/wildlife-game-meshes.js';
import {
  ANIMAL_CONTINUUM_TYPES,
  ANIMAL_TYPE,
  LIVESTOCK_DETAIL_ASSETS,
  LIVESTOCK_TEXTURE_ASSETS,
  validateAnimalContinuumManifest,
} from '../js/animal-continuum.js';
import { evaluateHerdStateAt, herdAvoidSlack, sweepHerdHit } from '../js/herds.js';
import {
  ESTATE_SPECIES,
  WILDLIFE_BIRD_SEED_FLOATS,
  WILDLIFE_FIELD_STATE,
  WILDLIFE_GROUND_SEED_FLOATS,
  WILDLIFE_SPECIES,
  buildWildlifeFromBoard,
  estateHabitatCapacity,
  extractBoardBirdAnchors,
  polygonAreaM2,
} from '../js/wildlife-ecology.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseJpegSize(buf) {
  assert.equal(buf[0], 0xff, 'JPEG SOI byte 0');
  assert.equal(buf[1], 0xd8, 'JPEG SOI byte 1');
  let off = 2;
  while (off + 8 < buf.length) {
    if (buf[off] !== 0xff) break;
    const marker = buf[off + 1];
    const len = buf.readUInt16BE(off + 2);
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb)) {
      return { height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
    }
    off += 2 + len;
  }
  throw new Error('Could not find JPEG SOF marker');
}

function parseWebpSize(buf) {
  assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF', 'WebP RIFF header');
  assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP', 'WebP magic');
  const chunk = buf.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8X') {
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    const hasAlpha = Boolean(buf[20] & 0x10);
    return { width, height, hasAlpha };
  }
  if (chunk === 'VP8L') {
    const b0 = buf[21], b1 = buf[22], b2 = buf[23], b3 = buf[24];
    const width = 1 + (b0 | ((b1 & 0x3f) << 8));
    const height = 1 + (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
    const hasAlpha = Boolean(b3 & 0x10);
    return { width, height, hasAlpha };
  }
  throw new Error(`Unsupported WebP chunk ${chunk}`);
}

/** Welds UV-seam duplicate vertices sharing identical 3D coordinates to test true topological manifoldness. */
function analyzeManifold(mesh) {
  const V = mesh.vertices.length / 8;
  const posKeyToId = new Map();
  const weldOf = new Int32Array(V);
  const posList = [];
  for (let i = 0; i < V; i++) {
    const x = mesh.vertices[i * 8];
    const y = mesh.vertices[i * 8 + 1];
    const z = mesh.vertices[i * 8 + 2];
    const key = `${Math.round(x * 4000)},${Math.round(y * 4000)},${Math.round(z * 4000)}`;
    let wid = posKeyToId.get(key);
    if (wid === undefined) {
      wid = posList.length / 3;
      posKeyToId.set(key, wid);
      posList.push(x, y, z);
    }
    weldOf[i] = wid;
  }

  const edgeCounts = new Map();
  const directed = new Map();
  let signedVol6 = 0;
  let degenerateTris = 0;
  const T = mesh.indices.length / 3;
  for (let t = 0; t < T; t++) {
    const ia = weldOf[mesh.indices[t * 3]];
    const ib = weldOf[mesh.indices[t * 3 + 1]];
    const ic = weldOf[mesh.indices[t * 3 + 2]];
    if (ia === ib || ib === ic || ic === ia) {
      degenerateTris++;
      continue;
    }
    const ax = posList[ia * 3], ay = posList[ia * 3 + 1], az = posList[ia * 3 + 2];
    const bx = posList[ib * 3], by = posList[ib * 3 + 1], bz = posList[ib * 3 + 2];
    const cx = posList[ic * 3], cy = posList[ic * 3 + 1], cz = posList[ic * 3 + 2];
    signedVol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);

    for (const [u, v] of [[ia, ib], [ib, ic], [ic, ia]]) {
      const lo = u < v ? u : v;
      const hi = u < v ? v : u;
      const ek = `${lo}:${hi}`;
      edgeCounts.set(ek, (edgeCounts.get(ek) ?? 0) + 1);
      const dk = `${u}>${v}`;
      directed.set(dk, (directed.get(dk) ?? 0) + 1);
    }
  }

  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (const c of edgeCounts.values()) {
    if (c === 1) boundaryEdges++;
    else if (c > 2) nonManifoldEdges++;
  }
  let consistentWindingViolations = 0;
  for (const c of directed.values()) {
    if (c > 1) consistentWindingViolations++;
  }
  return {
    weldedVerts: posList.length / 3,
    triangles: T,
    degenerateTris,
    boundaryEdges,
    nonManifoldEdges,
    consistentWindingViolations,
    signedVolume: signedVol6 / 6,
  };
}

test('wildlife game binary pack decodes all 7 physical closed-manifold species with real metric bounds & outward normals', () => {
  const packPath = path.join(ROOT, WILDLIFE_GAME_PACK_ASSET);
  assert.ok(fs.existsSync(packPath), `Missing baked pack ${WILDLIFE_GAME_PACK_ASSET}`);

  const meshes = getWildlifeGameMeshes({ reload: true });
  assert.equal(meshes.length, 7);
  assert.deepEqual(meshes.map((m) => m.name), [...WILDLIFE_GAME_NAMES]);

  for (const mesh of meshes) {
    const spec = WILDLIFE_GAME_SPECS[mesh.name];
    assert.ok(spec, `Missing spec for ${mesh.name}`);
    assert.equal(mesh.rigKind, spec.rigKind, `${mesh.name} rigKind mismatch`);
    assert.ok(mesh.vertices.length >= 8 * 500, `${mesh.name} too few vertices`);
    assert.ok(mesh.indices.length >= 3 * 1000, `${mesh.name} too few triangles`);
    assert.equal(mesh.uvs.length, (mesh.vertices.length / 8) * 2, `${mesh.name} UV count mismatch`);

    const V = mesh.vertices.length / 8;
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;
    let badNormals = 0;
    let badCoat = 0;
    let badUv = 0;

    for (let i = 0; i < V; i++) {
      const px = mesh.vertices[i * 8 + 0];
      const py = mesh.vertices[i * 8 + 1];
      const pz = mesh.vertices[i * 8 + 2];
      const nx = mesh.vertices[i * 8 + 3];
      const ny = mesh.vertices[i * 8 + 4];
      const nz = mesh.vertices[i * 8 + 5];
      const part = mesh.vertices[i * 8 + 6];
      const coat = mesh.vertices[i * 8 + 7];
      assert.ok(Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz), `${mesh.name} non-finite position`);
      assert.ok(Number.isFinite(part) && Number.isFinite(coat), `${mesh.name} non-finite part/coat`);
      minX = Math.min(minX, px); maxX = Math.max(maxX, px);
      minY = Math.min(minY, py); maxY = Math.max(maxY, py);
      minZ = Math.min(minZ, pz); maxZ = Math.max(maxZ, pz);
      const nl = Math.hypot(nx, ny, nz);
      if (Math.abs(nl - 1) > 0.02) badNormals++;
      if (coat < 16.0) badCoat++;
      const u = mesh.uvs[i * 2], v = mesh.uvs[i * 2 + 1];
      if (!Number.isFinite(u) || !Number.isFinite(v) || u < -1e-4 || u > 1.0001 || v < -1e-4 || v > 1.0001) badUv++;
    }

    assert.equal(badNormals, 0, `${mesh.name} has ${badNormals} non-unit normals`);
    assert.equal(badCoat, 0, `${mesh.name} has ${badCoat} unbaked RGB555 coat vertices`);
    assert.equal(badUv, 0, `${mesh.name} has ${badUv} out-of-range UVs`);

    // UV area utilization check (clean anatomical unwrapping, not collapsed UVs)
    let uvArea = 0;
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const a = mesh.indices[t], b = mesh.indices[t + 1], c = mesh.indices[t + 2];
      const ax = mesh.uvs[a * 2], ay = mesh.uvs[a * 2 + 1];
      const bx = mesh.uvs[b * 2], by = mesh.uvs[b * 2 + 1];
      const cx = mesh.uvs[c * 2], cy = mesh.uvs[c * 2 + 1];
      uvArea += 0.5 * Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay));
    }
    assert.ok(uvArea > 0.30, `${mesh.name} UV area ${uvArea.toFixed(3)} too small`);

    // Strict watertight closed 2-manifold & outward CCW winding verification
    const topo = analyzeManifold(mesh);
    assert.equal(topo.degenerateTris, 0, `${mesh.name} has ${topo.degenerateTris} degenerate triangles`);
    assert.equal(topo.boundaryEdges, 0, `${mesh.name} is not watertight: ${topo.boundaryEdges} boundary edges`);
    assert.equal(topo.nonManifoldEdges, 0, `${mesh.name} has ${topo.nonManifoldEdges} non-manifold edges`);
    assert.ok(topo.signedVolume > 0, `${mesh.name} has inverted winding (signedVolume=${topo.signedVolume})`);

    // Real metric dimensions per species
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const spanZ = maxZ - minZ;
    if (mesh.name === 'deer') {
      assert.ok(Math.abs(minY) < 0.01, `deer hooves should sit at Y=0 (got minY=${minY})`);
      assert.ok(spanY >= 1.54 && spanY <= 1.70, `deer metric height out of range: ${spanY}`);
      assert.ok(spanZ >= 1.10 && spanZ <= 2.20, `deer metric length out of range: ${spanZ}`);
    } else if (mesh.name === 'rabbit') {
      assert.ok(Math.abs(minY) < 0.01, `rabbit paws should sit at Y=0 (got minY=${minY})`);
      assert.ok(spanY >= 0.30 && spanY <= 0.38, `rabbit metric height out of range: ${spanY}`);
      assert.ok(spanZ >= 0.24 && spanZ <= 0.56, `rabbit metric length out of range: ${spanZ}`);
    } else if (mesh.name === 'camel') {
      assert.ok(Math.abs(minY) < 0.01, `camel pads should sit at Y=0 (got minY=${minY})`);
      assert.ok(spanY >= 2.02 && spanY <= 2.22, `camel metric height out of range: ${spanY}`);
      assert.ok(spanZ >= 1.90 && spanZ <= 3.10, `camel metric length out of range: ${spanZ}`);
    } else if (mesh.name === 'parrot') {
      assert.ok(spanX >= 0.88 && spanX <= 1.00, `parrot wingspan out of range: ${spanX}`);
      assert.ok(spanZ >= 0.38 && spanZ <= 0.88, `parrot length out of range: ${spanZ}`);
      assert.ok(spanY >= 0.06 && spanY <= 0.36, `parrot height out of range: ${spanY}`);
    } else if (mesh.name === 'pelican') {
      assert.ok(spanX >= 1.98 && spanX <= 2.18, `pelican wingspan out of range: ${spanX}`);
      assert.ok(spanZ >= 0.80 && spanZ <= 1.65, `pelican length out of range: ${spanZ}`);
      assert.ok(spanY >= 0.12 && spanY <= 0.56, `pelican height out of range: ${spanY}`);
    } else if (mesh.name === 'pigeon' || mesh.name === 'gull') {
      if (mesh.name === 'pigeon') {
        assert.ok(spanX >= 0.62 && spanX <= 0.70, `pigeon wingspan out of range: ${spanX}`);
        assert.ok(spanZ >= 0.22 && spanZ <= 0.50, `pigeon length out of range: ${spanZ}`);
        assert.ok(spanY >= 0.06 && spanY <= 0.30, `pigeon height out of range: ${spanY}`);
      } else {
        assert.ok(spanX >= 1.32 && spanX <= 1.44, `gull wingspan out of range: ${spanX}`);
        assert.ok(spanZ >= 0.34 && spanZ <= 0.85, `gull length out of range: ${spanZ}`);
        assert.ok(spanY >= 0.08 && spanY <= 0.44, `gull height out of range: ${spanY}`);
      }
      // Forward +Z aerodynamic orientation check: narrow pointed beak (+Z) must be narrower than wide fanned tail (-Z).
      const frontXs = [], rearXs = [];
      for (let i = 0; i < V; i++) {
        const ax = Math.abs(mesh.vertices[i * 8]);
        const z = mesh.vertices[i * 8 + 2];
        if (z > maxZ - 0.14 * spanZ) frontXs.push(ax);
        if (z < minZ + 0.14 * spanZ) rearXs.push(ax);
      }
      frontXs.sort((a, b) => a - b);
      rearXs.sort((a, b) => a - b);
      const frontW = frontXs[Math.floor(frontXs.length * 0.95)] ?? 0;
      const rearW = rearXs[Math.floor(rearXs.length * 0.95)] ?? 0;
      assert.ok(frontW < rearW * 0.75, `${mesh.name} appears backwards: frontW=${frontW.toFixed(4)} >= rearW=${rearW.toFixed(4)}`);
    }
  }
});

test('deer & rabbit quadruped rigs and pigeon & gull 7-joint bird wing rigs cover every articulated joint', () => {
  const meshes = getWildlifeGameMeshes();
  const byName = Object.fromEntries(meshes.map((m) => [m.name, m]));

  // Quadrupeds: body, neck/head, 4 legs (2, 3, 4, 5), and tail (6)
  for (const name of ['deer', 'rabbit']) {
    const m = byName[name];
    assert.equal(m.rigKind, WILDLIFE_RIG_KIND.quadruped);
    assert.ok(m.legY > 0.03 && m.legY < m.height * 0.75, `${name} legY=${m.legY} out of range`);
    assert.ok(m.frontZ > m.backZ, `${name} frontZ (${m.frontZ}) must exceed backZ (${m.backZ})`);
    assert.ok(m.neckPivot[1] > m.legY * 0.85, `${name} neckPivot Y=${m.neckPivot[1]} too low`);
    const counts = { body: 0, neck: 0, fl: 0, fr: 0, hl: 0, hr: 0, tail: 0 };
    const V = m.vertices.length / 8;
    for (let i = 0; i < V; i++) {
      const p = m.vertices[i * 8 + 6];
      if (p < 1) counts.body++;
      else if (p < 1.995) counts.neck++;
      else if (p < 2.5) counts.fl++;
      else if (p < 3.5) counts.fr++;
      else if (p < 4.5) counts.hl++;
      else if (p < 5.5) counts.hr++;
      else counts.tail++;
    }
    for (const [part, cnt] of Object.entries(counts)) {
      assert.ok(cnt > 0, `${name} rig part "${part}" has 0 vertices (${JSON.stringify(counts)})`);
    }
  }

  // Birds: all 7 joints (body, head, left/right inner & outer wings, tail) + normalized weights
  for (const name of ['pigeon', 'gull']) {
    const m = byName[name];
    assert.equal(m.rigKind, WILDLIFE_RIG_KIND.bird);
    assert.ok(m.birdRig, `${name} missing birdRig metadata`);
    assert.ok(m.wingRootX > 0 && m.wingRootX < m.wingWristX, `${name} wingRootX/wingWristX invalid`);
    assert.ok(m.wingWristX < m.wingSpan * 0.45, `${name} wingWristX exceeds wing span`);
    const segCounts = new Int32Array(WILDLIFE_BIRD_JOINTS);
    const V = m.vertices.length / 8;
    for (let i = 0; i < V; i++) {
      const p = m.vertices[i * 8 + 6];
      const seg = birdSegment(p);
      assert.ok(seg >= 0 && seg < WILDLIFE_BIRD_JOINTS, `${name} invalid birdSegment ${seg}`);
      segCounts[seg]++;
      const skin = birdSkin(p);
      const sumW = skin.reduce((s, [, w]) => s + w, 0);
      assert.ok(Math.abs(sumW - 1.0) < 1e-5, `${name} skin weights do not sum to 1 (got ${sumW})`);
      for (const [j, w] of skin) {
        assert.ok(j >= 0 && j < WILDLIFE_BIRD_JOINTS && w > 0, `${name} invalid skin entry [${j}, ${w}]`);
      }
    }
    for (const [jName, jIdx] of Object.entries(WILDLIFE_BIRD_JOINT)) {
      assert.ok(segCounts[jIdx] > 0, `${name} bird joint "${jName}" (${jIdx}) has 0 vertices`);
    }
  }
});

test('all 7 species have valid 1024x1024 Nano Banana 3 de-lit albedo JPEGs and RGBA normal+roughness WebPs', () => {
  assert.equal(WILDLIFE_GAME_ALBEDO_ASSETS.length, 7);
  assert.equal(WILDLIFE_GAME_DETAIL_ASSETS.length, 7);

  for (let i = 0; i < 7; i++) {
    const albPath = path.join(ROOT, WILDLIFE_GAME_ALBEDO_ASSETS[i]);
    const detPath = path.join(ROOT, WILDLIFE_GAME_DETAIL_ASSETS[i]);
    assert.ok(fs.existsSync(albPath), `Missing albedo texture ${WILDLIFE_GAME_ALBEDO_ASSETS[i]}`);
    assert.ok(fs.existsSync(detPath), `Missing detail PBR texture ${WILDLIFE_GAME_DETAIL_ASSETS[i]}`);

    const albBuf = fs.readFileSync(albPath);
    assert.ok(albBuf.length > 20_000, `Albedo texture too small: ${albPath}`);
    const albSize = parseJpegSize(albBuf);
    assert.deepEqual(albSize, { width: 1024, height: 1024 }, `${WILDLIFE_GAME_ALBEDO_ASSETS[i]} must be 1024x1024`);

    const detBuf = fs.readFileSync(detPath);
    assert.ok(detBuf.length > 20_000, `Detail texture too small: ${detPath}`);
    const detSize = parseWebpSize(detBuf);
    assert.equal(detSize.width, 1024, `${WILDLIFE_GAME_DETAIL_ASSETS[i]} width must be 1024`);
    assert.equal(detSize.height, 1024, `${WILDLIFE_GAME_DETAIL_ASSETS[i]} height must be 1024`);
    assert.equal(detSize.hasAlpha, true, `${WILDLIFE_GAME_DETAIL_ASSETS[i]} must pack roughness in alpha channel`);
  }
});

test('ESTATE_SPECIES habitat math matches Castle & Commons and Lisbon 1550 spawns deterministic wildlife flocks', () => {
  // Exact ESTATE_SPECIES habitat formula parity with assets/board/game.js:15689-15690
  const sq100m = [0, 0, 100, 0, 100, 100, 0, 100]; // 10,000 m² = 1 ha
  assert.equal(polygonAreaM2(sq100m), 10000);
  assert.equal(estateHabitatCapacity({ state: WILDLIFE_FIELD_STATE.WOOD, points: sq100m }, 'deer'), ESTATE_SPECIES.deer.density);
  assert.equal(estateHabitatCapacity({ state: WILDLIFE_FIELD_STATE.PASTURE, points: sq100m }, 'deer'), 0);
  assert.equal(estateHabitatCapacity({ state: WILDLIFE_FIELD_STATE.SCRUB, points: sq100m }, 'rabbit'), ESTATE_SPECIES.rabbit.density);
  assert.equal(estateHabitatCapacity({ state: WILDLIFE_FIELD_STATE.WILD, points: sq100m }, 'rabbit'), ESTATE_SPECIES.rabbit.density);
  assert.equal(estateHabitatCapacity({ state: WILDLIFE_FIELD_STATE.PASTURE, points: sq100m }, 'rabbit'), ESTATE_SPECIES.rabbit.density);
  assert.equal(estateHabitatCapacity({ state: WILDLIFE_FIELD_STATE.WOOD, points: sq100m }, 'rabbit'), 0);
  assert.equal(estateHabitatCapacity({ state: WILDLIFE_FIELD_STATE.TILLED, points: sq100m }, 'pigeon'), ESTATE_SPECIES.pigeon.density);
  assert.equal(estateHabitatCapacity({ state: WILDLIFE_FIELD_STATE.BURNT, points: sq100m }, 'pigeon'), 0);

  // Baked Lisbon 1550 board: deterministic placement across repeated runs
  const lisbon = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/boards/lisbon-1550.json'), 'utf8'));
  const waterfrontMock = [
    { kind: 'quay', x: -120, z: 220, yaw: 0, deck: 1.4 },
    { kind: 'pier', x: -240, z: 240, yaw: 0.2, deck: 1.4 },
  ];
  const runA = buildWildlifeFromBoard({ board: lisbon.board, region: lisbon.region, waterfront: waterfrontMock });
  const runB = buildWildlifeFromBoard({ board: lisbon.board, region: lisbon.region, waterfront: waterfrontMock });

  assert.deepEqual(Array.from(runA.groundSeeds), Array.from(runB.groundSeeds), 'groundSeeds must be strictly deterministic');
  assert.deepEqual(Array.from(runA.birdSeeds), Array.from(runB.birdSeeds), 'birdSeeds must be strictly deterministic');
  assert.ok(runA.ecology.woodHa > 400, `Expected >400 ha Lisbon woodland, got ${runA.ecology.woodHa}`);
  assert.ok(runA.ecology.counts.deer >= 20 && runA.ecology.counts.deer <= 96, `Unexpected Lisbon deer count: ${runA.ecology.counts.deer}`);
  assert.ok(runA.ecology.counts.rabbit >= 20 && runA.ecology.counts.rabbit <= 128, `Unexpected Lisbon rabbit count: ${runA.ecology.counts.rabbit}`);
  assert.ok(runA.ecology.counts.pigeon >= 20 && runA.ecology.counts.pigeon <= 120, `Unexpected Lisbon pigeon count: ${runA.ecology.counts.pigeon}`);
  assert.ok(runA.ecology.counts.gull >= 12 && runA.ecology.counts.gull <= 96, `Unexpected Lisbon gull count: ${runA.ecology.counts.gull}`);

  // Verify every seed float is finite and species IDs & ranges are well-formed
  for (let i = 0; i < runA.groundSeeds.length; i += WILDLIFE_GROUND_SEED_FLOATS) {
    const roamR = runA.groundSeeds[i + 2];
    const scale = runA.groundSeeds[i + 5];
    const sp = runA.groundSeeds[i + 6];
    assert.ok(Number.isFinite(runA.groundSeeds[i]) && Number.isFinite(runA.groundSeeds[i + 1]));
    assert.ok(roamR >= 2.0 && roamR <= 20.0, `Ground roamR out of range: ${roamR}`);
    assert.ok(scale >= 0.80 && scale <= 1.25, `Ground scale out of range: ${scale}`);
    assert.ok(sp === WILDLIFE_SPECIES.deer || sp === WILDLIFE_SPECIES.rabbit, `Unexpected ground species ${sp}`);
  }
  for (let i = 0; i < runA.birdSeeds.length; i += WILDLIFE_BIRD_SEED_FLOATS) {
    const orbitR = runA.birdSeeds[i + 2];
    const altY = runA.birdSeeds[i + 4];
    const scale = runA.birdSeeds[i + 5];
    const sp = runA.birdSeeds[i + 6];
    assert.ok(Number.isFinite(runA.birdSeeds[i]) && Number.isFinite(runA.birdSeeds[i + 1]));
    assert.ok(orbitR >= 7.0 && orbitR <= 90.0, `Bird orbitR out of range: ${orbitR}`);
    assert.ok(altY >= 5.0 && altY <= 60.0, `Bird altitude out of range: ${altY}`);
    assert.ok(scale >= 0.80 && scale <= 1.25, `Bird scale out of range: ${scale}`);
    assert.ok(sp === WILDLIFE_SPECIES.pigeon || sp === WILDLIFE_SPECIES.gull, `Unexpected bird species ${sp}`);
  }
});

test('dovecote buildings anchor dedicated pigeon flocks and live board.wildlife stocks override opening ecology', () => {
  const synthBoard = {
    seed: 1550,
    span: 2000,
    arches: ['house', 'dovecote', 'wharf'],
    places: [{ name: 'Vila Nova', x: 0, z: 0, harbour: true, squares: [] }],
    buildings: {
      count: 2,
      // building 0: dovecote at (120, -80), height 7m; building 1: wharf at (-60, 140)
      stand: [120, -80, 0, 6, 6, 7, -60, 140, 0, 7, 30, 1.2],
      kinds: [0, 1, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0],
    },
    fields: [
      { state: WILDLIFE_FIELD_STATE.WOOD, x: 300, z: 200, points: [200, 100, 400, 100, 400, 300, 200, 300] },    // 4 ha wood -> 1 opening deer
      { state: WILDLIFE_FIELD_STATE.SCRUB, x: -300, z: -200, points: [-400, -300, -200, -300, -200, -100, -400, -100] }, // 4 ha scrub -> 60 opening rabbits
    ],
  };

  const anchors = extractBoardBirdAnchors({ board: synthBoard });
  assert.equal(anchors.dovecotes.length, 1);
  assert.equal(anchors.dovecotes[0].x, 120);
  assert.equal(anchors.dovecotes[0].z, -80);

  const res = buildWildlifeFromBoard({ board: synthBoard });
  assert.ok(res.ecology.counts.pigeon >= 10, `Expected >=10 dovecote pigeons, got ${res.ecology.counts.pigeon}`);
  // Every pigeon should circle directly around the dovecote anchor (120, -80) with dovecote mode bit (bit 1) set
  for (let i = 0; i < res.pigeons.length; i += WILDLIFE_BIRD_SEED_FLOATS) {
    assert.equal(res.pigeons[i], 120);
    assert.equal(res.pigeons[i + 1], -80);
    const modeBits = Math.floor(res.pigeons[i + 7]);
    assert.ok((modeBits & 2) !== 0, 'Expected dovecote roost bit set on pigeon flock');
  }
  assert.ok(res.ecology.counts.gull >= 6, `Expected >=6 harbor gulls, got ${res.ecology.counts.gull}`);

  // Live board.wildlife stock override: zeroing all stocks suppresses all spawns cleanly
  const depleted = buildWildlifeFromBoard({
    board: { ...synthBoard, wildlife: { stocks: { deer: 0, rabbit: 0, pigeon: 0, gull: 0 } } },
  });
  assert.deepEqual(depleted.ecology.counts, { deer: 0, rabbit: 0, pigeon: 0, gull: 0 });
  assert.equal(depleted.groundSeeds.length, 0);
  assert.equal(depleted.birdSeeds.length, 0);
});

test('animal continuum manifest & herds CPU evaluators support all 18 types including deer, rabbit, pigeon, gull, camel, parrot, and pelican', () => {
  const manifestPath = path.join(ROOT, 'assets/animal-continuum/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  validateAnimalContinuumManifest(manifest);
  assert.equal(ANIMAL_CONTINUUM_TYPES.length, 18);
  assert.equal(LIVESTOCK_TEXTURE_ASSETS.length, 13);
  assert.equal(LIVESTOCK_DETAIL_ASSETS.length, 13);
  assert.deepEqual(
    manifest.types.slice(10).map((t) => [t.id, t.name, t.family, t.rig.joints]),
    [
      [10, 'deer', 'livestock', 13],
      [11, 'rabbit', 'livestock', 13],
      [12, 'pigeon', 'bird', 7],
      [13, 'gull', 'bird', 7],
      [14, 'wooden plow', 'vehicle', 32],
      [15, 'camel', 'livestock', 13],
      [16, 'parrot', 'bird', 7],
      [17, 'pelican', 'bird', 7],
    ],
  );

  // Verify CPU evaluateHerdStateAt, herdAvoidSlack, and sweepHerdHit handle species 10..13 cleanly
  const seeds = new Float32Array([
    10, 20, 4.0, 0.2, 0.5, 1.0, ANIMAL_TYPE.deer, 0.3,
    -8, 12, 3.0, 0.5, 0.4, 1.0, ANIMAL_TYPE.rabbit, -0.2,
    0, 0, 14.0, 0.7, 13.0, 1.0, ANIMAL_TYPE.pigeon, 2.35,
    40, -20, 24.0, 1.2, 16.0, 1.0, ANIMAL_TYPE.gull, 4.42,
  ]);
  const deerSt = evaluateHerdStateAt(seeds, null, null, 0, 2.0, () => 2.5);
  const rabSt = evaluateHerdStateAt(seeds, null, null, 1, 2.0, () => 2.5);
  const pigSt = evaluateHerdStateAt(seeds, null, null, 2, 2.0, () => 2.5);
  const gullSt = evaluateHerdStateAt(seeds, null, null, 3, 2.0, () => 2.5);
  assert.equal(deerSt.species, ANIMAL_TYPE.deer);
  assert.equal(deerSt.isVehicle, false);
  assert.equal(rabSt.species, ANIMAL_TYPE.rabbit);
  assert.equal(pigSt.species, ANIMAL_TYPE.pigeon);
  assert.equal(pigSt.isBird, true);
  assert.ok(pigSt.y >= 10, `pigeon altitude ${pigSt.y}`);
  assert.equal(gullSt.species, ANIMAL_TYPE.gull);
  assert.equal(gullSt.isBird, true);
  assert.ok(gullSt.y >= 12, `gull altitude ${gullSt.y}`);

  // Ground wild game gets positive avoid slack; aerial birds get 0
  assert.ok(herdAvoidSlack(seeds, 0) > 5, 'deer has ground avoid slack');
  assert.ok(herdAvoidSlack(seeds, 1) > 5, 'rabbit has ground avoid slack');
  assert.equal(herdAvoidSlack(seeds, 2), 0, 'pigeon has 0 ground avoid slack');
  assert.equal(herdAvoidSlack(seeds, 3), 0, 'gull has 0 ground avoid slack');

  // Direct cannonball through deer registers hit; shot through bird does not stop mid-air
  const fates = new Float32Array(4 * 28);
  const hitDeer = sweepHerdHit(seeds, null, fates, 2.0, () => 2.5, [deerSt.x - 5, deerSt.y + 0.8, deerSt.z], [deerSt.x + 5, deerSt.y + 0.8, deerSt.z], 0.12);
  assert.ok(hitDeer && hitDeer.species === ANIMAL_TYPE.deer, 'cannonball strikes physical deer');
  const hitBird = sweepHerdHit(seeds, null, fates, 2.0, () => 2.5, [pigSt.x - 5, pigSt.y, pigSt.z], [pigSt.x + 5, pigSt.y, pigSt.z], 0.12);
  assert.equal(hitBird, null, 'roundshot passes through feathers without stopping mid-air');
});
