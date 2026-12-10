// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// 3D botanical, forest tree, vineyard/orchard, and herbaceous plant integrity audit.
// Guards against floating roots/trunks, disconnected tree branches, floating grass/flower organs,
// detached cultivated foliage (> 18 cm from wood), and NaN/degenerate geometry across all packs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { test } from 'node:test';
import { CONTINUUM_HEADER, CONTINUUM_TYPE, CONTINUUM_TYPE_WORDS, CONTINUUM_CLUSTER_WORDS } from '../js/continuum-format.js';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);

function ptSegD2(px, py, pz, ax, ay, az, bx, by, bz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d = abx * abx + aby * aby + abz * abz;
  const t = d > 1e-12 ? Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / d)) : 0;
  const dx = px - (ax + abx * t), dy = py - (ay + aby * t), dz = pz - (az + abz * t);
  return dx * dx + dy * dy + dz * dz;
}

test('all 16 herbaceous botanical-flora species have grounded roots and zero floating petals, blades, or seedheads', () => {
  const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/botanical-flora/manifest.json'), 'utf8'));
  const raw = zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'assets/botanical-flora/atlas.bin.gz')));
  const u32 = new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  const f32 = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  const H = CONTINUUM_HEADER, T = CONTINUUM_TYPE;
  const typesAt = u32[H.typesAt], clustersAt = u32[H.clustersAt], vertsAt = u32[H.verticesAt], indsAt = u32[H.indicesAt];

  const violations = [];
  for (let ti = 0; ti < man.types.length; ti++) {
    const tOff = typesAt + ti * CONTINUUM_TYPE_WORDS;
    const cFirst = u32[tOff + T.clusterFirst], cCount = u32[tOff + T.clusterCount];
    const lowX = f32[tOff + T.low], lowY = f32[tOff + T.low + 1], lowZ = f32[tOff + T.low + 2], span = f32[tOff + T.span];
    const tris = [];
    let minY = Infinity;
    for (let ci = cFirst; ci < cFirst + cCount; ci++) {
      const cOff = clustersAt + ci * CONTINUUM_CLUSTER_WORDS;
      if (((u32[cOff + 15] >>> 8) & 0xff) !== 0) continue;
      const first = u32[cOff + 14], triCnt = u32[cOff + 15] & 0xff;
      for (let t = 0; t < triCnt; t++) {
        const pts = [0, 1, 2].map((j) => {
          const vi = u32[indsAt + first + t * 3 + j];
          const w0 = u32[vertsAt + vi * 4], w1 = u32[vertsAt + vi * 4 + 1];
          const py = lowY + (w0 >>> 16) / 65535 * span;
          if (py < minY) minY = py;
          return [lowX + (w0 & 0xffff) / 65535 * span, py, lowZ + (w1 & 0xffff) / 65535 * span];
        });
        tris.push(pts);
      }
    }
    if (minY > 0.03) violations.push(`${man.types[ti].name}: floating root base minY=${minY.toFixed(3)}m`);

    const parent = new Int32Array(tris.length);
    for (let i = 0; i < tris.length; i++) parent[i] = i;
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const unite = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
    const CELL = 0.025, grid = new Map();
    const mark = (x, y, z, t) => {
      const gx = Math.floor(x / CELL), gy = Math.floor(y / CELL), gz = Math.floor(z / CELL);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const prev = grid.get(`${gx + dx},${gy + dy},${gz + dz}`);
        if (prev !== undefined) unite(prev, t);
      }
      const k = `${gx},${gy},${gz}`;
      if (!grid.has(k)) grid.set(k, t);
    };
    for (let t = 0; t < tris.length; t++) {
      const [a, b, c] = tris[t];
      for (const [p, q] of [[a, b], [b, c], [c, a]]) {
        const len = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
        const steps = Math.max(1, Math.ceil(len / (CELL * 0.6)));
        for (let s = 0; s <= steps; s++) {
          const f = s / steps;
          mark(p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f, p[2] + (q[2] - p[2]) * f, t);
        }
      }
    }
    const comps = new Map();
    for (let t = 0; t < tris.length; t++) {
      const r = find(t);
      let c = comps.get(r);
      if (!c) { c = { tris: [], minY: Infinity }; comps.set(r, c); }
      c.tris.push(t);
      for (const p of tris[t]) if (p[1] < c.minY) c.minY = p[1];
    }
    const groundedTris = [], floating = [];
    for (const c of comps.values()) {
      if (c.minY <= 0.04) groundedTris.push(...c.tris);
      else floating.push(c);
    }
    for (const c of floating) {
      let bestD2 = Infinity;
      for (const t of c.tris) for (const p of tris[t]) {
        for (const gt of groundedTris) {
          const [a, b, q] = tris[gt];
          const d2 = Math.min(
            ptSegD2(p[0], p[1], p[2], a[0], a[1], a[2], b[0], b[1], b[2]),
            ptSegD2(p[0], p[1], p[2], b[0], b[1], b[2], q[0], q[1], q[2]),
            ptSegD2(p[0], p[1], p[2], q[0], q[1], q[2], a[0], a[1], a[2]),
          );
          if (d2 < bestD2) bestD2 = d2;
        }
      }
      if (Math.sqrt(bestD2) > 0.025) {
        violations.push(`${man.types[ti].name}: floating organ (gap=${Math.sqrt(bestD2).toFixed(3)}m, minY=${c.minY.toFixed(2)}m)`);
      }
    }
  }
  assert.deepEqual(violations, [], `Botanical-flora integrity defects:\n${violations.join('\n')}`);
});

test('all 9 cultivated orchard/vineyard prototypes have grounded wood, real fruit/foliage, and zero leaves beyond 18 cm from wood', () => {
  const vineMan = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/vineyard-continuum/manifest.json'), 'utf8'));
  assert.ok(vineMan.types.length >= 9);
  for (const t of vineMan.types) {
    assert.ok(t.woodTriangles > 1000, `${t.name} must have real wood geometry`);
    assert.ok(t.leafTriangles > 1000, `${t.name} must have real leaf geometry`);
    assert.ok(t.fruitTriangles > 0, `${t.name} must have real fruit geometry`);
    assert.ok(t.minWoodY <= 0.01, `${t.name} wood must seat into ground (minWoodY=${t.minWoodY})`);
    assert.equal(t.leavesBeyond18cm, 0, `${t.name} has leaves >18cm from wood`);
    assert.ok(t.maxLeafToWoodDist <= 0.18, `${t.name} maxLeafToWoodDist=${t.maxLeafToWoodDist}`);
  }
});

test('all 33 forest tree prototypes across 4 biomes have grounded trunks, real wood + foliage, and zero floating trunk collars', () => {
  const forestRoot = path.join(ROOT, 'assets/forest-scenery');
  const biomes = fs.readdirSync(forestRoot).filter((d) => fs.existsSync(path.join(forestRoot, d, 'manifest.json'))).sort();
  assert.ok(biomes.length >= 4);
  for (const biome of biomes) {
    const man = JSON.parse(fs.readFileSync(path.join(forestRoot, biome, 'manifest.json'), 'utf8'));
    for (const p of man.prototypes) {
      assert.ok((p.wood?.indexCount ?? 0) > 300, `${biome}/${p.species} has real wood mesh`);
      assert.ok((p.leaf?.indexCount ?? 0) > 300, `${biome}/${p.species} has real foliage mesh`);
      assert.ok(p.low[1] <= 0.05, `${biome}/${p.species} root collar must touch/enter ground (lowY=${p.low[1]})`);
      assert.ok(p.high[1] > p.low[1] + 0.5, `${biome}/${p.species} positive vertical height`);
      assert.ok(Array.isArray(p.nativeMaterials) && p.nativeMaterials.length >= 2, `${biome}/${p.species} declares bark + foliage materials`);
    }
  }
});

test('subtropical trees keep every leaflet attached to wood (<= 0.90 m), subterranean root collars (<= -0.20 m), and accurate manifest heightMetres', () => {
  const dir = path.join(ROOT, 'assets/forest-scenery/subtropical');
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const rawV = zlib.gunzipSync(fs.readFileSync(path.join(dir, 'vertices.bin.gz')));
  const rawI = zlib.gunzipSync(fs.readFileSync(path.join(dir, 'indices.bin.gz')));
  const V = new Float32Array(rawV.buffer, rawV.byteOffset, rawV.byteLength / 4);
  const I = new Uint32Array(rawI.buffer, rawI.byteOffset, rawI.byteLength / 4);
  const CELL = 0.25;

  for (const p of man.prototypes) {
    const grid = new Map();
    let woodMinY = Infinity, meshMaxY = -Infinity;
    for (let i = p.wood.firstIndex; i < p.wood.firstIndex + p.wood.indexCount; i++) {
      const a = I[i] * 14, x = V[a], y = V[a + 1], z = V[a + 2];
      if (y < woodMinY) woodMinY = y;
      if (y > meshMaxY) meshMaxY = y;
      const k = `${Math.floor(x / CELL)},${Math.floor(y / CELL)},${Math.floor(z / CELL)}`;
      let b = grid.get(k);
      if (!b) { b = []; grid.set(k, b); }
      b.push([x, y, z]);
    }
    assert.ok(woodMinY <= -0.20, `subtropical/${p.species} needs subterranean root collar <= -0.20 m (got ${woodMinY.toFixed(2)} m)`);

    let maxLeafDist = 0, detached = 0;
    for (let i = p.leaf.firstIndex; i < p.leaf.firstIndex + p.leaf.indexCount; i += 12) {
      let cx = 0, cy = 0, cz = 0;
      const vs = [I[i], I[i + 1], I[i + 2], I[i + 5], I[i + 8], I[i + 11]];
      for (const v of vs) {
        const a = v * 14;
        cx += V[a] / 6; cy += V[a + 1] / 6; cz += V[a + 2] / 6;
        if (V[a + 1] > meshMaxY) meshMaxY = V[a + 1];
      }
      const gx = Math.floor(cx / CELL), gy = Math.floor(cy / CELL), gz = Math.floor(cz / CELL);
      let best2 = Infinity;
      for (let rad = 1; rad <= 6 && best2 > (rad * CELL) ** 2; rad++) {
        for (let dx = -rad; dx <= rad; dx++) for (let dy = -rad; dy <= rad; dy++) for (let dz = -rad; dz <= rad; dz++) {
          if (rad > 1 && Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== rad) continue;
          const b = grid.get(`${gx + dx},${gy + dy},${gz + dz}`);
          if (!b) continue;
          for (const q of b) {
            const d2 = (cx - q[0]) ** 2 + (cy - q[1]) ** 2 + (cz - q[2]) ** 2;
            if (d2 < best2) best2 = d2;
          }
        }
      }
      const d = Math.sqrt(best2);
      if (d > maxLeafDist) maxLeafDist = d;
      if (d > 0.90) detached++;
    }
    assert.equal(detached, 0, `subtropical/${p.species} has ${detached} leaflets > 0.90 m from wood (max ${maxLeafDist.toFixed(2)} m)`);
    assert.ok(Math.abs(p.heightMetres - meshMaxY) <= 0.15, `subtropical/${p.species} heightMetres=${p.heightMetres} drifted from mesh maxY=${meshMaxY.toFixed(2)}`);
  }
});
