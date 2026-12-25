#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Converts the Nano Banana 3 -> Tripo HD v3.1 sculpted Great Sphinx of Giza GLB
// (assets/landmarks/giza-sphinx.glb) into a compact, normalized, right-handed ES module
// (js/models/giza-sphinx-mesh.js) facing local -Z at authentic metric Giza proportions
// (~66 m long, 25.3 m wide, 22.8 m tall, plinth resting cleanly on y = 0) for direct
// inclusion in Waterworld's One Continuum (CITY_TYPE.GIZA_SPHINX).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';

await MeshoptDecoder.ready;
await MeshoptSimplifier.ready;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcPath = path.join(root, 'assets/landmarks/giza-sphinx.glb');
const outPath = path.join(root, 'js/models/giza-sphinx-mesh.js');

const buf = fs.readFileSync(srcPath);
const jsonLen = buf.readUInt32LE(12);
const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
const bin = buf.subarray(20 + jsonLen + 8);

function decodeBufferView(bvIndex) {
  const bv = gltf.bufferViews[bvIndex];
  const ext = bv.extensions?.EXT_meshopt_compression;
  if (ext) {
    const out = new Uint8Array(ext.count * ext.byteStride);
    const off = ext.byteOffset || 0;
    MeshoptDecoder.decodeGltfBuffer(out, ext.count, ext.byteStride, bin.subarray(off, off + ext.byteLength), ext.mode, ext.filter);
    return out;
  }
  const off = bv.byteOffset || 0;
  return new Uint8Array(bin.buffer, bin.byteOffset + off, bv.byteLength);
}

const posRaw = new Float32Array(decodeBufferView(gltf.accessors[0].bufferView).buffer);
const idxRaw = new Uint16Array(decodeBufferView(gltf.accessors[2].bufferView).buffer);
const srcVertCount = posRaw.length / 3;

// Determine exact raw bounds and verify head points toward +X (highest Y cluster).
let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
let sumTopX = 0, cntTop = 0;
for (let i = 0; i < posRaw.length; i += 3) {
  const x = posRaw[i], y = posRaw[i + 1], z = posRaw[i + 2];
  if (x < minX) minX = x; if (x > maxX) maxX = x;
  if (y < minY) minY = y; if (y > maxY) maxY = y;
  if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  if (y > 0.15) { sumTopX += x; cntTop++; }
}
const headAtPosX = cntTop > 0 ? (sumTopX / cntTop) >= 0 : true;
const rawLenX = maxX - minX;
const rawH = maxY - minY;
const rawWidZ = maxZ - minZ;

// Authentic metric Great Sphinx of Giza proportions: ~66 m long (Z), ~25.3 m wide (X), ~22.8 m tall (Y)
// (preserves clean sculpted anatomical proportions while matching real Giza plateau monumental scale).
const targetLengthM = 66.0;
const scaleXZ = targetLengthM / rawLenX;
const targetHeightM = Math.min(24.0, Math.max(20.5, rawH * scaleXZ * 0.69));
const scaleY = targetHeightM / rawH;
const cx = 0.5 * (minX + maxX);
const cz = 0.5 * (minZ + maxZ);

// Rotate so the Sphinx's front/face points along local -Z with det = +1 (preserves outward triangle winding).
// If head is at +X: (x', y', z') = (+z, y, -x). If head is at -X: (x', y', z') = (-z, y, +x).
const scaledPos = new Float32Array(posRaw.length);
for (let i = 0; i < srcVertCount; i++) {
  const rx = (posRaw[i * 3] - cx) * scaleXZ;
  const ry = (posRaw[i * 3 + 1] - minY) * scaleY;
  const rz = (posRaw[i * 3 + 2] - cz) * scaleXZ;
  scaledPos[i * 3] = headAtPosX ? rz : -rz;
  scaledPos[i * 3 + 1] = ry;
  scaledPos[i * 3 + 2] = headAtPosX ? -rx : rx;
}

// Simplify cleanly to ~3,600 triangles with MeshoptSimplifier (keeps crisp pharaoh face, Nemes, beard, paws & tail).
const targetIndices = 3600 * 3;
const [simpIdx, simpErr] = MeshoptSimplifier.simplify(
  new Uint32Array(idxRaw),
  scaledPos,
  3,
  targetIndices,
  0.012
);

// Compact vertex buffer to only referenced vertices.
const remap = new Int32Array(srcVertCount).fill(-1);
const compactPos = [];
const compactIdx = new Uint16Array(simpIdx.length);
for (let i = 0; i < simpIdx.length; i++) {
  const v = simpIdx[i];
  let nv = remap[v];
  if (nv < 0) {
    nv = compactPos.length / 3;
    remap[v] = nv;
    compactPos.push(scaledPos[v * 3], scaledPos[v * 3 + 1], scaledPos[v * 3 + 2]);
  }
  compactIdx[i] = nv;
}
const vertCount = compactPos.length / 3;
const triCount = compactIdx.length / 3;

// Verify outward winding via signed volume and flip if negative.
let signedVol = 0;
for (let t = 0; t < triCount; t++) {
  const a = compactIdx[t * 3] * 3, b = compactIdx[t * 3 + 1] * 3, c = compactIdx[t * 3 + 2] * 3;
  const ax = compactPos[a], ay = compactPos[a + 1], az = compactPos[a + 2];
  const bx = compactPos[b], by = compactPos[b + 1], bz = compactPos[b + 2];
  const cx2 = compactPos[c], cy2 = compactPos[c + 1], cz2 = compactPos[c + 2];
  signedVol += ax * (by * cz2 - bz * cy2) + ay * (bz * cx2 - bx * cz2) + az * (bx * cy2 - by * cx2);
}
if (signedVol < 0) {
  for (let t = 0; t < triCount; t++) {
    const tmp = compactIdx[t * 3 + 1];
    compactIdx[t * 3 + 1] = compactIdx[t * 3 + 2];
    compactIdx[t * 3 + 2] = tmp;
  }
}

// Compute final exact bounds for 16-bit quantization (~1 mm precision over 66 m!).
const bMin = [Infinity, Infinity, Infinity], bMax = [-Infinity, -Infinity, -Infinity];
for (let i = 0; i < vertCount; i++) {
  for (let k = 0; k < 3; k++) {
    const v = compactPos[i * 3 + k];
    if (v < bMin[k]) bMin[k] = v;
    if (v > bMax[k]) bMax[k] = v;
  }
}
const qPos = new Uint16Array(vertCount * 3);
for (let i = 0; i < vertCount; i++) {
  for (let k = 0; k < 3; k++) {
    const span = Math.max(1e-5, bMax[k] - bMin[k]);
    qPos[i * 3 + k] = Math.max(0, Math.min(65535, Math.round(((compactPos[i * 3 + k] - bMin[k]) / span) * 65535)));
  }
}

const posB64 = Buffer.from(qPos.buffer).toString('base64');
const idxB64 = Buffer.from(compactIdx.buffer).toString('base64');

const moduleSrc = `// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Normalized sculpted Great Sphinx of Giza mesh (Nano Banana 3 -> Tripo HD v3.1,
// generated by scripts/prepare-giza-sphinx-mesh.mjs from assets/landmarks/giza-sphinx.glb).
// Facing local -Z (Waterworld front convention), plinth resting on y = 0, real Giza proportions.
export const GIZA_SPHINX_BOUNDS = Object.freeze({
  min: Object.freeze([${bMin.map((v) => +v.toFixed(4)).join(', ')}]),
  max: Object.freeze([${bMax.map((v) => +v.toFixed(4)).join(', ')}]),
  width: ${+(bMax[0] - bMin[0]).toFixed(3)},
  height: ${+(bMax[1] - bMin[1]).toFixed(3)},
  length: ${+(bMax[2] - bMin[2]).toFixed(3)},
  vertices: ${vertCount},
  triangles: ${triCount},
});

const GIZA_SPHINX_POS_B64 = '${posB64}';
const GIZA_SPHINX_IDX_B64 = '${idxB64}';

function decodeGizaBase64(b64) {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    const b = Buffer.from(b64, 'base64');
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength).slice();
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let cachedSphinxMesh = null;
export function decodeGizaSphinxMesh() {
  if (cachedSphinxMesh) return cachedSphinxMesh;
  const posU16 = new Uint16Array(decodeGizaBase64(GIZA_SPHINX_POS_B64).buffer);
  const indices = new Uint16Array(decodeGizaBase64(GIZA_SPHINX_IDX_B64).buffer);
  const vc = posU16.length / 3;
  const positions = new Float32Array(vc * 3);
  const normals = new Float32Array(vc * 3);
  const mn = GIZA_SPHINX_BOUNDS.min, mx = GIZA_SPHINX_BOUNDS.max;
  const sx = (mx[0] - mn[0]) / 65535, sy = (mx[1] - mn[1]) / 65535, sz = (mx[2] - mn[2]) / 65535;
  for (let i = 0; i < vc; i++) {
    positions[i * 3] = mn[0] + posU16[i * 3] * sx;
    positions[i * 3 + 1] = mn[1] + posU16[i * 3 + 1] * sy;
    positions[i * 3 + 2] = mn[2] + posU16[i * 3 + 2] * sz;
  }
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    normals[a] += nx; normals[a + 1] += ny; normals[a + 2] += nz;
    normals[b] += nx; normals[b + 1] += ny; normals[b + 2] += nz;
    normals[c] += nx; normals[c + 1] += ny; normals[c + 2] += nz;
  }
  for (let i = 0; i < vc; i++) {
    const nx = normals[i * 3], ny = normals[i * 3 + 1], nz = normals[i * 3 + 2];
    const len = Math.hypot(nx, ny, nz) || 1;
    normals[i * 3] = nx / len; normals[i * 3 + 1] = ny / len; normals[i * 3 + 2] = nz / len;
  }
  cachedSphinxMesh = { positions, normals, indices, bounds: GIZA_SPHINX_BOUNDS };
  return cachedSphinxMesh;
}
`;

fs.writeFileSync(outPath, moduleSrc, 'utf8');
console.log(`Wrote ${outPath}: ${vertCount} verts, ${triCount} tris (err ${simpErr.toFixed(4)}), dims ${(bMax[0] - bMin[0]).toFixed(1)} x ${(bMax[1] - bMin[1]).toFixed(1)} x ${(bMax[2] - bMin[2]).toFixed(1)} m, ${(moduleSrc.length / 1024).toFixed(1)} KB`);
