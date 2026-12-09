// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Architectural integrity, 3D physical connectivity, and per-class nautical parts manifest
// covering EVERY playable ship in SHIP_MODELS and EVERY trade vessel in TRADE_VESSEL_ARCHETYPES.
// Any future ship added to either registry is automatically verified by this suite.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SHIP_MODELS } from '../js/ship-models.js';
import { createShipAssetCache } from '../js/ship-mesh.js';
import { getTradeVesselArchetype, TRADE_VESSEL_ARCHETYPES } from '../js/trade-vessels.js';

function ptSegDistSq(px, py, pz, ax, ay, az, bx, by, bz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d = abx * abx + aby * aby + abz * abz;
  const t = d > 1e-12 ? Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / d)) : 0;
  const dx = px - (ax + abx * t), dy = py - (ay + aby * t), dz = pz - (az + abz * t);
  return dx * dx + dy * dy + dz * dz;
}

function ptTriDistSq(px, py, pz, triPts, t) {
  const o = t * 9;
  const ax = triPts[o], ay = triPts[o + 1], az = triPts[o + 2];
  const bx = triPts[o + 3], by = triPts[o + 4], bz = triPts[o + 5];
  const cx = triPts[o + 6], cy = triPts[o + 7], cz = triPts[o + 8];
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
  const n2 = nx * nx + ny * ny + nz * nz;
  if (n2 > 1e-12) {
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const distN = (apx * nx + apy * ny + apz * nz) / n2;
    const qx = px - distN * nx, qy = py - distN * ny, qz = pz - distN * nz;
    const c0 = (aby * (qz - az) - abz * (qy - ay)) * nx + (abz * (qx - ax) - abx * (qz - az)) * ny + (abx * (qy - ay) - aby * (qx - ax)) * nz;
    const bcx = cx - bx, bcy = cy - by, bcz = cz - bz;
    const c1 = (bcy * (qz - bz) - bcz * (qy - by)) * nx + (bcz * (qx - bx) - bcx * (qz - bz)) * ny + (bcx * (qy - by) - bcy * (qx - bx)) * nz;
    const cax = ax - cx, cay = ay - cy, caz = az - cz;
    const c2 = (cay * (qz - cz) - caz * (qy - cy)) * nx + (caz * (qx - cx) - cax * (qz - cz)) * ny + (cax * (qy - cy) - cay * (qx - cx)) * nz;
    if (c0 >= -1e-9 && c1 >= -1e-9 && c2 >= -1e-9) return distN * distN * n2;
  }
  return Math.min(
    ptSegDistSq(px, py, pz, ax, ay, az, bx, by, bz),
    ptSegDistSq(px, py, pz, bx, by, bz, cx, cy, cz),
    ptSegDistSq(px, py, pz, cx, cy, cz, ax, ay, az),
  );
}

/**
 * Exact 3D connected-island audit in metres. Subdivides long edges (shrouds, spars, ropes) into a 20 cm
 * spatial grid and computes exact point-to-triangle distance from every secondary island to the main hull.
 */
export function auditShipMeshConnectivity(verts, inds, groups, scale, maxGapM = 0.04) {
  const nTris = Math.floor(inds.length / 3);
  const parent = new Int32Array(nTris);
  for (let i = 0; i < nTris; i++) parent[i] = i;
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const unite = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };

  const triGroup = new Array(nTris).fill('ungrouped');
  const sortedGroups = [...groups].sort((a, b) => b.vertexCount - a.vertexCount);
  for (const g of sortedGroups) {
    const t0 = Math.floor(g.firstVertex / 3);
    const t1 = Math.min(nTris, Math.floor((g.firstVertex + g.vertexCount) / 3));
    for (let t = t0; t < t1; t++) triGroup[t] = g.id;
  }

  const Q = 1 / 0.015;
  const CELL = 0.20;
  const keyToTri = new Map();
  const grid = new Map();
  const triValid = new Uint8Array(nTris);
  const triPts = new Float32Array(nTris * 9);
  const triBox = new Float32Array(nTris * 6);

  const addCell = (cx, cy, cz, t) => {
    const k = `${cx},${cy},${cz}`;
    let arr = grid.get(k);
    if (!arr) { arr = []; grid.set(k, arr); }
    arr.push(t);
  };

  for (let t = 0; t < nTris; t++) {
    const i0 = inds[t * 3], i1 = inds[t * 3 + 1], i2 = inds[t * 3 + 2];
    if (i0 === i1 || i1 === i2 || i0 === i2) continue;
    const pts = [i0, i1, i2].map((vi) => [
      verts[vi * 9] * scale[0],
      verts[vi * 9 + 1] * scale[1],
      verts[vi * 9 + 2] * scale[2],
    ]);
    if (!pts.flat().every(Number.isFinite)) continue;
    triValid[t] = 1;
    for (let p = 0; p < 3; p++) {
      triPts[t * 9 + p * 3] = pts[p][0];
      triPts[t * 9 + p * 3 + 1] = pts[p][1];
      triPts[t * 9 + p * 3 + 2] = pts[p][2];
      const k = `${Math.round(pts[p][0] * Q)},${Math.round(pts[p][1] * Q)},${Math.round(pts[p][2] * Q)}`;
      const prev = keyToTri.get(k);
      if (prev === undefined) keyToTri.set(k, t);
      else unite(prev, t);
    }
    triBox[t * 6] = Math.min(pts[0][0], pts[1][0], pts[2][0]);
    triBox[t * 6 + 1] = Math.min(pts[0][1], pts[1][1], pts[2][1]);
    triBox[t * 6 + 2] = Math.min(pts[0][2], pts[1][2], pts[2][2]);
    triBox[t * 6 + 3] = Math.max(pts[0][0], pts[1][0], pts[2][0]);
    triBox[t * 6 + 4] = Math.max(pts[0][1], pts[1][1], pts[2][1]);
    triBox[t * 6 + 5] = Math.max(pts[0][2], pts[1][2], pts[2][2]);

    const visited = new Set();
    const markPt = (x, y, z) => {
      const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL), cz = Math.floor(z / CELL);
      const k = `${cx},${cy},${cz}`;
      if (!visited.has(k)) { visited.add(k); addCell(cx, cy, cz, t); }
    };
    const maxE = Math.max(
      Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], pts[1][2] - pts[0][2]),
      Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1], pts[2][2] - pts[1][2]),
      Math.hypot(pts[0][0] - pts[2][0], pts[0][1] - pts[2][1], pts[0][2] - pts[2][2]),
    );
    if (maxE <= CELL * 1.5) {
      for (const p of pts) markPt(p[0], p[1], p[2]);
      markPt((pts[0][0] + pts[1][0] + pts[2][0]) / 3, (pts[0][1] + pts[1][1] + pts[2][1]) / 3, (pts[0][2] + pts[1][2] + pts[2][2]) / 3);
    } else {
      const steps = Math.min(60, Math.ceil(maxE / (CELL * 0.75)));
      for (const [a, b] of [[pts[0], pts[1]], [pts[1], pts[2]], [pts[2], pts[0]]]) {
        const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        const s = Math.max(1, Math.min(steps, Math.ceil(len / (CELL * 0.75))));
        for (let k = 0; k <= s; k++) {
          const f = k / s;
          markPt(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f);
        }
      }
    }
  }

  const boxesOverlap = (a, b, pad) =>
    triBox[a * 6] <= triBox[b * 6 + 3] + pad && triBox[a * 6 + 3] >= triBox[b * 6] - pad &&
    triBox[a * 6 + 1] <= triBox[b * 6 + 4] + pad && triBox[a * 6 + 4] >= triBox[b * 6 + 1] - pad &&
    triBox[a * 6 + 2] <= triBox[b * 6 + 5] + pad && triBox[a * 6 + 5] >= triBox[b * 6 + 2] - pad;

  for (const arr of grid.values()) {
    for (let i = 0; i < arr.length; i++) {
      const a = arr[i];
      for (let j = i + 1; j < arr.length; j++) {
        const b = arr[j];
        if (find(a) !== find(b) && boxesOverlap(a, b, 0.05)) unite(a, b);
      }
    }
  }

  const comps = new Map();
  for (let t = 0; t < nTris; t++) {
    if (!triValid[t]) continue;
    const r = find(t);
    let c = comps.get(r);
    if (!c) {
      c = { root: r, tris: [], groups: new Map(), min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
      comps.set(r, c);
    }
    c.tris.push(t);
    const g = triGroup[t];
    c.groups.set(g, (c.groups.get(g) || 0) + 1);
    for (let k = 0; k < 3; k++) {
      if (triBox[t * 6 + k] < c.min[k]) c.min[k] = triBox[t * 6 + k];
      if (triBox[t * 6 + 3 + k] > c.max[k]) c.max[k] = triBox[t * 6 + 3 + k];
    }
  }

  const sorted = [...comps.values()].sort((a, b) => b.tris.length - a.tris.length);
  if (sorted.length <= 1) return [];
  const mainTris = sorted[0].tris;
  const detached = [];
  for (const c of sorted.slice(1)) {
    let minD2 = Infinity;
    const step = Math.max(1, Math.floor(c.tris.length / 20));
    for (let idx = 0; idx < c.tris.length; idx += step) {
      const t = c.tris[idx];
      for (let p = 0; p < 3; p++) {
        const px = triPts[t * 9 + p * 3], py = triPts[t * 9 + p * 3 + 1], pz = triPts[t * 9 + p * 3 + 2];
        for (let mi = 0; mi < mainTris.length; mi++) {
          const mt = mainTris[mi];
          const dx = Math.max(0, triBox[mt * 6] - px, px - triBox[mt * 6 + 3]);
          const dy = Math.max(0, triBox[mt * 6 + 1] - py, py - triBox[mt * 6 + 4]);
          const dz = Math.max(0, triBox[mt * 6 + 2] - pz, pz - triBox[mt * 6 + 5]);
          if (dx * dx + dy * dy + dz * dz >= minD2) continue;
          const d2 = ptTriDistSq(px, py, pz, triPts, mt);
          if (d2 < minD2) minD2 = d2;
          if (minD2 < 0.0004) break;
        }
        if (minD2 < 0.0004) break;
      }
      if (minD2 < 0.0004) break;
    }
    const gap = Math.sqrt(minD2);
    if (gap >= maxGapM) {
      const topGroup = [...c.groups.entries()].sort((a, b) => b[1] - a[1])[0][0];
      detached.push({
        group: topGroup,
        tris: c.tris.length,
        gapM: +gap.toFixed(3),
        center: [
          +((c.min[0] + c.max[0]) / 2).toFixed(2),
          +((c.min[1] + c.max[1]) / 2).toFixed(2),
          +((c.min[2] + c.max[2]) / 2).toFixed(2),
        ],
      });
    }
  }
  return detached.sort((a, b) => b.gapM - a.gapM);
}

/**
 * Canonical per-class required nautical parts manifest.
 * Every playable ship and trade vessel must satisfy its class contract so no future vessel
 * ships as a bare hull missing essential marine architecture.
 */
export const SHIP_CLASS_PARTS_MANIFEST = Object.freeze({
  common: [
    { part: 'outer hull planking', pattern: /^(hull|hull\.planking|hull\.outer)$/ },
    { part: 'deck / floorboards', pattern: /^deck\./ },
  ],
  riggedOcean: [
    { part: 'keel / stem backbone', pattern: /^(hull\.keel|hull\.keel-stem|hull\.stem|bow\.stem)$/ },
    { part: 'bulwarks / rail', pattern: /^(bulwark[.:]|rail\.)/ },
    { part: 'rudder', pattern: /^helm\.rudder$/ },
    { part: 'helm control (tiller or wheel)', pattern: /^helm\.(tiller|wheel)$/ },
    { part: 'hatch coaming/frame', pattern: /^hatch\.(coaming|frame|main)$/ },
    { part: 'hatch cover/lid', pattern: /^hatch\.(cover|main)$/ },
    { part: 'masts', pattern: /^mast\./ },
    { part: 'spars / yards', pattern: /^(yard\.|spar\.)/ },
    { part: 'sails (set or furled)', pattern: /^sail\./ },
    { part: 'standing rigging', pattern: /^(rig\.standing|rope\.\d+\.shroud)/ },
    { part: 'anchors / catheads', pattern: /^anchor[.:]/ },
    { part: 'ensign colours', pattern: /^flag\.colours$/ },
  ],
  historicMultiMast: [
    { part: 'hull wales', pattern: /^(hull\.wales\.|wale:)/ },
    { part: 'sternpost / transom frame', pattern: /^(hull\.sternpost|hull\.stern-frames|transom)$/ },
    { part: 'deck fittings (bitts / windlass / capstan)', pattern: /^(deck\.fittings|deck\.fore\.bitts)$/ },
    { part: 'companionway stairs', pattern: /^(deck\.stairs\.|stairs\.|stair:)/ },
    { part: 'stern windows / galleries / cabin', pattern: /^(stern\.windows|stern\.galleries|cabin)$/ },
    { part: 'stern lantern or gallery crest', pattern: /^(stern\.lantern|stern\.galleries|transom)$/ },
  ],
  carrackAndFirstRate: [
    { part: 'shroud channels & chainplates', pattern: /^(chainwale\.|rig\.channels)/ },
    { part: 'ship\'s boat / chalupa stowage', pattern: /^boat\./ },
    { part: 'stern helm port & rudder ironwork', pattern: /^(helm\.port|hull\.sternpost)$/ },
  ],
  rowedCraft: [
    { part: 'rowing benches / thwarts', pattern: /^rowing\.benches$/ },
    { part: 'oars / paddles', pattern: /^rowing\.(propulsor|station)\./ },
    { part: 'floorboards', pattern: /^deck\.floorboards$/ },
    { part: 'deck stores / cargo', pattern: /^(deck\.stores|cargo\.)/ },
  ],
});

function gatherAllVessels() {
  const cache = createShipAssetCache();
  const list = [];
  for (const id of Object.keys(SHIP_MODELS)) {
    const model = SHIP_MODELS[id];
    const asset = cache.get(id);
    const f = model.designFrame;
    const scale = [model.runtime.beam / f.beam, f.verticalScale, model.runtime.length / f.length];
    const isRowed = ['oseberg', 'lusoria', 'taino-canoe'].includes(id);
    const isRigged = id !== 'taino-canoe';
    const isOcean = !isRowed;
    const isHistoricMultiMast = ['nina', 'pinta', 'santa-maria', 'victory'].includes(id);
    const isCarrackOrFirstRate = ['santa-maria', 'victory'].includes(id);
    list.push({
      label: `playable:${id}`,
      modelId: id,
      isTrade: false,
      isRowed,
      isRigged,
      isOcean,
      isHistoricMultiMast,
      isCarrackOrFirstRate,
      unmasted: !isRigged,
      vertices: asset.vertices,
      indices: asset.indices,
      groups: asset.groups,
      scale,
    });
  }
  for (let i = 0; i < TRADE_VESSEL_ARCHETYPES; i++) {
    const arch = getTradeVesselArchetype(i);
    const isRowed = arch.modelId === 'lusoria';
    const isRigged = !isRowed;
    const isOcean = !isRowed;
    const isHistoricMultiMast = ['pinta', 'santa-maria', 'nina'].includes(arch.modelId) && i !== 6;
    const isCarrackOrFirstRate = arch.modelId === 'santa-maria';
    list.push({
      label: `trade:${i}:${arch.label}`,
      modelId: arch.modelId,
      isTrade: true,
      isRowed,
      isRigged,
      isOcean,
      isHistoricMultiMast,
      isCarrackOrFirstRate,
      unmasted: isRowed,
      vertices: arch.vertices,
      indices: arch.indices,
      groups: arch.groups,
      scale: arch.designScale,
    });
  }
  return list;
}

const ALL_VESSELS = gatherAllVessels();

test('zero disconnected floating 3D islands (>= 4 cm) across all 9 playable ships and 7 trade vessel archetypes', () => {
  const failures = [];
  for (const v of ALL_VESSELS) {
    const detached = auditShipMeshConnectivity(v.vertices, v.indices, v.groups, v.scale, 0.04);
    if (detached.length > 0) {
      const sample = detached.slice(0, 5).map((d) => `${d.group}(gap=${d.gapM}m@${d.center.join(',')})`).join(', ');
      failures.push(`${v.label}: ${detached.length} detached islands -> ${sample}`);
    }
  }
  assert.deepEqual(failures, [], `Disconnected ship pieces detected:\n${failures.join('\n')}`);
});

test('every playable ship and trade vessel satisfies its per-class nautical parts manifest', () => {
  const missing = [];
  for (const v of ALL_VESSELS) {
    const groupIds = v.groups.filter((g) => g.vertexCount > 0).map((g) => g.id);
    const reqs = [...SHIP_CLASS_PARTS_MANIFEST.common];
    if (v.isOcean) reqs.push(...SHIP_CLASS_PARTS_MANIFEST.riggedOcean);
    if (v.isHistoricMultiMast) reqs.push(...SHIP_CLASS_PARTS_MANIFEST.historicMultiMast);
    if (v.isCarrackOrFirstRate) reqs.push(...SHIP_CLASS_PARTS_MANIFEST.carrackAndFirstRate);
    if (v.isRowed) reqs.push(...SHIP_CLASS_PARTS_MANIFEST.rowedCraft);
    for (const req of reqs) {
      if (!groupIds.some((id) => req.pattern.test(id))) {
        missing.push(`${v.label} missing ${req.part} (${req.pattern})`);
      }
    }
    if (v.unmasted) {
      const orphanMastParts = groupIds.filter((id) => /^hull\.mast-partner\./.test(id));
      if (orphanMastParts.length) {
        missing.push(`${v.label} is unmasted but retains orphan mast partner: ${orphanMastParts.join(', ')}`);
      }
    }
  }
  assert.deepEqual(missing, [], `Nautical parts manifest violations:\n${missing.join('\n')}`);
});

test('no sternpost/rudder impales a centerline stern window on any playable ship or trade vessel', () => {
  const violations = [];
  for (const v of ALL_VESSELS) {
    const winGrp = v.groups.find((g) => g.id === 'stern.windows');
    const postGrp = v.groups.find((g) => g.id === 'hull.sternpost');
    if (!winGrp || !postGrp) continue;
    let postMaxY = -Infinity;
    for (let i = postGrp.firstVertex; i < postGrp.firstVertex + postGrp.vertexCount; i++) {
      const y = v.vertices[v.indices[i] * 9 + 1] * v.scale[1];
      if (y > postMaxY) postMaxY = y;
    }
    for (let i = winGrp.firstVertex; i + 2 < winGrp.firstVertex + winGrp.vertexCount; i += 3) {
      const vi0 = v.indices[i] * 9, vi1 = v.indices[i + 1] * 9, vi2 = v.indices[i + 2] * 9;
      if (Math.floor(v.vertices[vi0 + 6]) !== 11) continue;
      const xs = [v.vertices[vi0], v.vertices[vi1], v.vertices[vi2]].map((x) => x * v.scale[0]);
      const ys = [v.vertices[vi0 + 1], v.vertices[vi1 + 1], v.vertices[vi2 + 1]].map((y) => y * v.scale[1]);
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys);
      if (minX < 0.06 && maxX > -0.06 && minY < postMaxY - 0.02) {
        violations.push(`${v.label}: stern window glass [${minX.toFixed(2)}..${maxX.toFixed(2)} m] impaled by sternpost (top ${postMaxY.toFixed(2)} m)`);
        break;
      }
    }
  }
  assert.deepEqual(violations, [], `Sternpost/window collisions:\n${violations.join('\n')}`);
});

test('all ship meshes have finite coordinates, valid group bounds, and unit normals', () => {
  for (const v of ALL_VESSELS) {
    assert.ok(v.vertices.length > 0 && v.vertices.length % 9 === 0, `${v.label} vertex stride`);
    assert.ok(v.indices.length > 0 && v.indices.length % 3 === 0, `${v.label} triangle index count`);
    const vCount = v.vertices.length / 9;
    for (let i = 0; i < v.vertices.length; i += 9) {
      assert.ok(Number.isFinite(v.vertices[i]) && Number.isFinite(v.vertices[i + 1]) && Number.isFinite(v.vertices[i + 2]), `${v.label} finite pos`);
      const nl = Math.hypot(v.vertices[i + 3], v.vertices[i + 4], v.vertices[i + 5]);
      assert.ok(nl > 0.9 && nl < 1.1, `${v.label} valid normal length ${nl}`);
    }
    for (const g of v.groups) {
      assert.ok(g.firstVertex >= 0 && g.firstVertex + g.vertexCount <= v.indices.length, `${v.label}:${g.id} index bounds`);
    }
    for (let i = 0; i < v.indices.length; i++) {
      assert.ok(v.indices[i] < vCount, `${v.label} index range`);
    }
  }
});
