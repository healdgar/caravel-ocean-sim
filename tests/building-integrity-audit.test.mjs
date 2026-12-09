// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// 3D physical connectivity, grounding, hillside foundation-skirt, and architectural integrity audit
// across ALL canonical city building families and Cairn architectural templates.
// Prevents any future building from shipping with floating air islands, ungrounded walls, or NaN geometry.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CITY_FAMILIES, CITY_TYPES_SLIGHT, compileCityBuildingType, cityTypeTarget } from '../js/old-world-buildings.js';
import { buildCityTypeGeometry, CAIRN_ARCHITECTURAL_TEMPLATES } from '../js/coastal-world.js';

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

export function auditBuildingConnectivity(verts, inds) {
  const nTris = Math.floor(inds.length / 3);
  const parent = new Int32Array(nTris);
  for (let i = 0; i < nTris; i++) parent[i] = i;
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const unite = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };

  const Q = 1 / 0.02, CELL = 0.30;
  const keyToTri = new Map(), grid = new Map();
  const triValid = new Uint8Array(nTris);
  const triPts = new Float32Array(nTris * 9);
  const triBox = new Float32Array(nTris * 6);
  let minY = Infinity, maxY = -Infinity, badNormals = 0, nanCount = 0;

  for (let i = 0; i < verts.length; i += 8) {
    const x = verts[i], y = verts[i + 1], z = verts[i + 2];
    if (!Number.isFinite(x + y + z)) { nanCount++; continue; }
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    const nl = Math.hypot(verts[i + 3], verts[i + 4], verts[i + 5]);
    if (!Number.isFinite(nl) || nl < 0.5 || nl > 2.6) badNormals++;
  }

  for (let t = 0; t < nTris; t++) {
    const i0 = inds[t * 3], i1 = inds[t * 3 + 1], i2 = inds[t * 3 + 2];
    if (i0 === i1 || i1 === i2 || i0 === i2) continue;
    const pts = [i0, i1, i2].map((vi) => [verts[vi * 8], verts[vi * 8 + 1], verts[vi * 8 + 2]]);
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
      const k = `${Math.floor(x / CELL)},${Math.floor(y / CELL)},${Math.floor(z / CELL)}`;
      if (!visited.has(k)) {
        visited.add(k);
        let arr = grid.get(k);
        if (!arr) { arr = []; grid.set(k, arr); }
        arr.push(t);
      }
    };
    const maxE = Math.max(
      Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], pts[1][2] - pts[0][2]),
      Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1], pts[2][2] - pts[1][2]),
      Math.hypot(pts[0][0] - pts[2][0], pts[0][1] - pts[2][1], pts[0][2] - pts[2][2]),
    );
    if (maxE <= CELL * 1.5) {
      for (const p of pts) markPt(p[0], p[1], p[2]);
    } else {
      const steps = Math.min(40, Math.ceil(maxE / (CELL * 0.75)));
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
    if (arr.length > 300) continue;
    for (let i = 0; i < arr.length; i++) {
      const a = arr[i];
      for (let j = i + 1; j < arr.length; j++) {
        const b = arr[j];
        if (find(a) !== find(b) && boxesOverlap(a, b, 0.06)) unite(a, b);
      }
    }
  }

  const comps = new Map();
  for (let t = 0; t < nTris; t++) {
    if (!triValid[t]) continue;
    const r = find(t);
    let c = comps.get(r);
    if (!c) { c = { tris: [], minY: Infinity }; comps.set(r, c); }
    c.tris.push(t);
    if (triBox[t * 6 + 1] < c.minY) c.minY = triBox[t * 6 + 1];
  }

  const sorted = [...comps.values()].sort((a, b) => b.tris.length - a.tris.length);
  const floatingAir = [];
  if (sorted.length > 1) {
    const mainTris = sorted[0].tris;
    for (const c of sorted.slice(1)) {
      if (c.minY <= 0.10) continue; // grounded sub-structure
      let minD2 = Infinity;
      const step = Math.max(1, Math.floor(c.tris.length / 16));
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
            if (minD2 < 0.0025) break;
          }
          if (minD2 < 0.0025) break;
        }
        if (minD2 < 0.0025) break;
      }
      const gap = Math.sqrt(minD2);
      if (gap >= 0.06) floatingAir.push({ tris: c.tris.length, gapM: +gap.toFixed(2), minY: +c.minY.toFixed(2) });
    }
  }
  return { minY, maxY, nanCount, badNormals, floatingAir };
}

// Known pre-existing floating building defects from the initial audit — NO new building may add
// floating islands, and no listed building may exceed its baseline count. Remove entries as fixed.
const KNOWN_FLOATING_BUILDINGS = Object.freeze({
  'city:514:city_customhouse': 4,
  'city:519:city_gun_tower': 3,
  'cairn:torre_de_belem_manuelina': 3,
  'city:554:city_ruin': 2,
  'cairn:catedral_basilica': 2,
  'city:153:city_house': 1,
  'city:512:city_slipway': 1,
  'city:522:city_watermill': 1,
  'city:527:city_dovecote': 1,
  'city:575:native_sweat_lodge': 1,
});

test('all 112 canonical city families and 7 Cairn templates stay grounded with foundation skirts, valid normals, and zero new floating air islands', () => {
  const newFloating = [], worseFloating = [], badGeometry = [];
  const check = (label, verts, inds, slight) => {
    const res = auditBuildingConnectivity(verts, inds);
    if (res.nanCount > 0 || res.badNormals > 0) badGeometry.push(`${label}: nan=${res.nanCount} badNormals=${res.badNormals}`);
    if (res.minY > 0.05) badGeometry.push(`${label}: ungrounded minY=${res.minY.toFixed(2)}m`);
    if (!slight && res.minY > -0.20) badGeometry.push(`${label}: missing hillside foundation skirt (minY=${res.minY.toFixed(2)}m)`);
    if (res.floatingAir.length > 0) {
      const cap = KNOWN_FLOATING_BUILDINGS[label];
      if (cap === undefined) newFloating.push(`${label}: ${res.floatingAir.length} floating air islands (worst ${Math.max(...res.floatingAir.map((f) => f.gapM))}m)`);
      else if (res.floatingAir.length > cap) worseFloating.push(`${label}: ${cap} -> ${res.floatingAir.length}`);
    }
  };
  for (const fam of CITY_FAMILIES) {
    const type = fam.canonical;
    const compiled = compileCityBuildingType(type, buildCityTypeGeometry);
    const tgt = cityTypeTarget(type);
    check(`city:${type}:${tgt.prefabId}`, compiled.source.vertices, compiled.source.indices, CITY_TYPES_SLIGHT.has(type));
  }
  for (const [id, spec] of Object.entries(CAIRN_ARCHITECTURAL_TEMPLATES)) {
    const built = buildCityTypeGeometry({
      width: spec.width ?? 22, length: spec.length ?? 34, height: spec.height ?? 18,
      foundationDepth: spec.foundationDepth ?? 3.5, materialKind: spec.materialKind ?? 11,
      roofPitch: spec.roofPitch ?? 3.5, cairnSpec: spec,
    });
    check(`cairn:${id}`, built.vertices, built.indices, false);
  }
  assert.deepEqual(badGeometry, [], `Building grounding/normal violations:\n${badGeometry.join('\n')}`);
  assert.deepEqual(newFloating, [], `New buildings with floating air islands:\n${newFloating.join('\n')}`);
  assert.deepEqual(worseFloating, [], `Existing buildings whose floating islands got worse:\n${worseFloating.join('\n')}`);
});
