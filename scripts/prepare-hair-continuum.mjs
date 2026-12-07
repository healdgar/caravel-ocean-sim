#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Generates and bakes the twelve physical 3D grass/rope-style strand hair and beard grooms into
// assets/crew/hair-continuum/{atlas.bin.gz,manifest.json} through the one bake (js/continuum-bake.js).
//   node scripts/prepare-hair-continuum.mjs
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { MeshoptSimplifier } from 'meshoptimizer';
import { readGLB, loadCrewGLB } from '../js/gltf.js';
import { CREW_SLOT } from '../js/crew-skeleton.js';
import { crewContinuumRestPlaces } from '../js/crew-continuum-draw.js';
import {
  CONTINUUM_HEADER_WORDS, assembleContinuumAtlas, checkContinuumAtlas, continuumOctahedral, packContinuumBody,
} from '../js/continuum-format.js';
import { CONTINUUM_HOPS, CONTINUUM_STEP_WORDS } from '../js/continuum-core.js';
import {
  ancestor, bakeClusters, closest, closestOnTriangle, collapseChain, continuumFarOptics,
  continuumRootTriangles, outline, triangleGrid, voxelPieces,
} from '../js/continuum-bake.js';
import {
  HAIR_CONTINUUM_FORMAT, HAIR_CONTINUUM_TYPES, HAIR_CONTINUUM_VERSION,
  HAIR_FAR_HANDOFF_BEARD_M, HAIR_FAR_HANDOFF_SCALP_M,
  reanchorHairContinuumFarSteps, validateHairContinuumManifest,
} from '../js/hair-continuum.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.resolve(ROOT, 'assets/crew/hair-continuum');

const JOINT_HEAD = CREW_SLOT.head;
const JOINT_NECK = CREW_SLOT.neck_01;
const JOINT_SPINE = CREW_SLOT.spine_03;
const JOINT_JAW = CREW_SLOT.FACIAL_C_Jaw;
const JOINT_UPPER_LIP = CREW_SLOT.FACIAL_C_LipUpper;

// Deterministic PRNG (Mulberry32) so every groom bakes identically across machines.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function packSkin(joints, weights) {
  const list = [0, 1, 2, 3]
    .map((k) => [joints[k], weights[k]])
    .filter(([, w]) => w > 1e-6)
    .sort((a, b) => b[1] - a[1]);
  const sum = list.reduce((s, [, w]) => s + w, 0) || 1;
  const pairs = list.map(([j, w]) => [j, Math.round((w / sum) * 255)]);
  if (pairs.length) pairs[0][1] += 255 - pairs.reduce((s, [, q]) => s + q, 0);
  pairs.sort((a, b) => b[1] - a[1]);
  let J = 0, W = 0;
  pairs.forEach(([j, q], k) => { J |= j << (k * 8); W |= q << (k * 8); });
  return [J >>> 0, W >>> 0];
}

function packWind(flex, phase) {
  const f16 = Math.max(0, Math.min(65535, Math.round(flex * 65535)));
  const p16 = Math.max(1, Math.min(65535, Math.round(phase * 65535)));
  return (f16 | (p16 << 16)) >>> 0;
}

function packTangentToneSeed(tangent, tone, seed) {
  const [u, v] = continuumOctahedral(tangent);
  const tu = Math.max(0, Math.min(255, Math.round(u * 255)));
  const tv = Math.max(0, Math.min(255, Math.round(v * 255)));
  const t8 = Math.max(0, Math.min(255, Math.round(tone * 255)));
  const s8 = Math.max(0, Math.min(255, Math.round(seed * 255)));
  return (tu | (tv << 8) | (t8 << 16) | (s8 << 24)) >>> 0;
}

function norm3([x, y, z]) {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
}
const add3 = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function loadReferenceHead(id) {
  const file = path.join(ROOT, 'assets/crew/continuum', id, 'body.glb');
  const bytes = fs.readFileSync(file);
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const loaded = loadCrewGLB(ab);
  const rest = crewContinuumRestPlaces(loaded.animator);
  const asset = readGLB(bytes), prim = asset.json.meshes[0].primitives[0], at = prim.attributes;
  const acc = (idx, Type, w) => {
    const a = asset.json.accessors[idx], v = asset.json.bufferViews[a.bufferView];
    const off = asset.bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    return new Type(asset.bin.buffer.slice(off, off + a.count * w * Type.BYTES_PER_ELEMENT));
  };
  const pos = acc(at.POSITION, Float32Array, 3);
  const nrm = acc(at.NORMAL, Float32Array, 3);
  const idx = prim.indices !== undefined
    ? Uint32Array.from(acc(prim.indices, asset.json.accessors[prim.indices].componentType === 5123 ? Uint16Array : Uint32Array, 1))
    : null;

  const headPos = [...rest.subarray(JOINT_HEAD * 4, JOINT_HEAD * 4 + 3)];
  const neckPos = [...rest.subarray(JOINT_NECK * 4, JOINT_NECK * 4 + 3)];
  // Keep upper-body triangles (y >= 1.18) for fast follicle raycasting & strand-vs-skin repulsion.
  const uTris = [];
  const faceNormals = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    if (pos[a * 3 + 1] < 1.18 && pos[b * 3 + 1] < 1.18 && pos[c * 3 + 1] < 1.18) continue;
    uTris.push(a, b, c);
    const pa = [pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2]];
    const pb = [pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]];
    const pc = [pos[c * 3], pos[c * 3 + 1], pos[c * 3 + 2]];
    const fn = norm3(cross3(sub3(pb, pa), sub3(pc, pa)));
    faceNormals.push(fn);
  }
  const upperCorners = Uint32Array.from(uTris);
  const grid = triangleGrid(pos, upperCorners, 0.025);

  let crownY = -9, foreZ = -9, occZ = 9, earY = headPos[1] + 0.055, earZ = headPos[2] - 0.005;
  let noseY = headPos[1] + 0.032, noseZ = -9, lipUpperY = 0, lipZ = -9, chinY = 9, chinFrontY = 0, chinZ = -9;
  for (let v = 0; v < pos.length / 3; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    if (Math.abs(x) < 0.08 && y > headPos[1] && y > crownY) crownY = y;
  }
  for (let v = 0; v < pos.length / 3; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    if (Math.abs(x) < 0.045 && y > crownY - 0.075 && y < crownY - 0.035) {
      if (z > foreZ) foreZ = z;
      if (z < occZ) occZ = z;
    }
    if (Math.abs(x) < 0.015 && y > crownY - 0.175 && y < crownY - 0.140 && z > noseZ) {
      noseZ = z; noseY = y;
    }
    // Chin prominence (pogonion): max forward Z in the chin band below the lower lip.
    if (Math.abs(x) < 0.020 && y > crownY - 0.236 && y < crownY - 0.208 && z > chinZ) {
      chinZ = z; chinFrontY = y;
    }
    if (Math.abs(x) < 0.025 && y > crownY - 0.245 && y < crownY - 0.215 && z > headPos[2] + 0.05) {
      if (y < chinY) chinY = y;
    }
  }
  // Philtrum / cutaneous upper lip sits 12..24 mm below the measured nose tip (above the mouth slit, never on nostrils).
  for (let v = 0; v < pos.length / 3; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    if (Math.abs(x) < 0.018 && y > noseY - 0.024 && y < noseY - 0.012 && z > lipZ) {
      lipZ = z; lipUpperY = y;
    }
  }
  if (lipZ < -1) { lipUpperY = noseY - 0.016; lipZ = noseZ - 0.012; }
  const mouthY = lipUpperY - 0.0105;
  const midZ = 0.5 * (foreZ + occZ);
  earY = crownY - 0.128;
  earZ = midZ - 0.018;

  // Outward Möller–Trumbore raycast from an interior anchor, returning the outermost skin intersection.
  function raycast(origin, dir, minT = 0.015, maxT = 0.22) {
    let bestT = -1, bestHit = null, bestN = null;
    for (let t = 0; t < upperCorners.length / 3; t++) {
      const ia = upperCorners[t * 3] * 3, ib = upperCorners[t * 3 + 1] * 3, ic = upperCorners[t * 3 + 2] * 3;
      const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
      const e1x = pos[ib] - ax, e1y = pos[ib + 1] - ay, e1z = pos[ib + 2] - az;
      const e2x = pos[ic] - ax, e2y = pos[ic + 1] - ay, e2z = pos[ic + 2] - az;
      const px = dir[1] * e2z - dir[2] * e2y, py = dir[2] * e2x - dir[0] * e2z, pz = dir[0] * e2y - dir[1] * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-9) continue;
      const inv = 1 / det;
      const tx = origin[0] - ax, ty = origin[1] - ay, tz = origin[2] - az;
      const u = (tx * px + ty * py + tz * pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
      const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const hitT = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (hitT < minT || hitT > maxT || hitT <= bestT) continue;
      const w0 = 1 - u - v;
      const nx = nrm[ia] * w0 + nrm[ib] * u + nrm[ic] * v;
      const ny = nrm[ia + 1] * w0 + nrm[ib + 1] * u + nrm[ic + 1] * v;
      const nz = nrm[ia + 2] * w0 + nrm[ib + 2] * u + nrm[ic + 2] * v;
      const sn = norm3([nx, ny, nz]);
      if (dot3(sn, dir) < -0.15) continue;
      bestT = hitT;
      bestHit = add3(origin, dir, hitT);
      bestN = sn;
    }
    return bestHit ? { point: bestHit, normal: bestN, t: bestT } : null;
  }

  // Pushes free strand nodes outward only if they penetrate inside the fitted body mesh, hugging the real skull contour.
  let maxAbsX = 0.068;
  for (let v = 0; v < pos.length / 3; v++) {
    const y = pos[v * 3 + 1];
    if (y > crownY - 0.11 && y < crownY - 0.03) maxAbsX = Math.max(maxAbsX, Math.abs(pos[v * 3]));
  }
  const coreRx = maxAbsX * 0.78, coreRy = 0.072, coreRz = ((foreZ - occZ) * 0.5) * 0.78;
  function repel(p, clearance = 0.0016) {
    let cur = [...p];
    const sc = [0, crownY - 0.086, midZ];
    const ex = (cur[0] - sc[0]) / coreRx, ey = (cur[1] - sc[1]) / coreRy, ez = (cur[2] - sc[2]) / coreRz;
    const ell = Math.hypot(ex, ey, ez);
    if (ell < 1 && ell > 1e-4 && cur[1] > headPos[1] - 0.01) {
      cur = [sc[0] + (ex / ell) * coreRx, sc[1] + (ey / ell) * coreRy, sc[2] + (ez / ell) * coreRz];
    }
    const tri = grid(cur[0], cur[1], cur[2]);
    if (tri >= 0) {
      const dist = Math.sqrt(closest[0]);
      if (dist < 0.038) {
        const s = closest[1], t = closest[2], w0 = 1 - s - t;
        const ia = upperCorners[tri * 3] * 3, ib = upperCorners[tri * 3 + 1] * 3, ic = upperCorners[tri * 3 + 2] * 3;
        const q = [
          pos[ia] * w0 + pos[ib] * s + pos[ic] * t,
          pos[ia + 1] * w0 + pos[ib + 1] * s + pos[ic + 1] * t,
          pos[ia + 2] * w0 + pos[ib + 2] * s + pos[ic + 2] * t,
        ];
        const vn = norm3([
          nrm[ia] * w0 + nrm[ib] * s + nrm[ic] * t,
          nrm[ia + 1] * w0 + nrm[ib + 1] * s + nrm[ic + 1] * t,
          nrm[ia + 2] * w0 + nrm[ib + 2] * s + nrm[ic + 2] * t,
        ]);
        const signed = dot3(sub3(cur, q), vn);
        if (signed < clearance) cur = add3(q, vn, clearance);
      }
    }
    return cur;
  }

  return { id, headPos, neckPos, crownY, foreZ, occZ, midZ, earY, earZ, noseY, noseZ, lipUpperY, lipZ, mouthY, chinY, chinFrontY, chinZ, raycast, repel };
}

// Appends one 3D V-arched multi-segment hair strand (grass/rope ribbon with central ridge and tapered sharp tip)
// into the groom's triangle soup and per-vertex stream arrays. `rootNormal` aligns the ribbon's flat face tangent
// to the skull surface so shingled locks cover the scalp instead of standing edge-on like fins.
function appendStrand(mesh, points, widths, arches, skinFn, flexMax, phase, tone, seed, rootNormal = null) {
  const S = points.length - 1;
  if (S < 2) return;
  const tangents = points.map((_, k) => {
    const a = points[Math.max(0, k - 1)], b = points[Math.min(S, k + 1)];
    return norm3(sub3(b, a));
  });
  // Align initial cross-strand axis tangent to the scalp surface (cross(rootNormal, T0)), then parallel-transport.
  let side;
  if (rootNormal) {
    const s0 = cross3(rootNormal, tangents[0]);
    if (Math.hypot(...s0) > 1e-4) {
      side = norm3(s0);
    }
  }
  if (!side) {
    const upRef = Math.abs(tangents[0][1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
    side = norm3(cross3(tangents[0], upRef));
  }
  const stationIdx = [];

  for (let k = 0; k <= S; k++) {
    const u = k / S;
    const T = tangents[k];
    side = sub3(side, T, dot3(side, T));
    const sl = Math.hypot(...side);
    side = sl > 1e-5 ? side.map((v) => v / sl) : norm3(cross3(T, [0, 0, 1]));
    let N = norm3(cross3(side, T));
    if (k === 0 && rootNormal && dot3(N, rootNormal) < 0) {
      side = side.map((v) => -v);
      N = N.map((v) => -v);
    }
    const p = points[k];
    const flex = u === 0 ? 0 : Math.min(1, flexMax * (u ** 1.45));
    const [joints, weights, leadJoint] = skinFn(p, u);
    const along8 = Math.max(0, Math.min(255, Math.round(u * 255)));

    const pushVertex = (pos, nrm, crossV) => {
      const idx = mesh.position.length / 3;
      mesh.position.push(pos[0], pos[1], pos[2]);
      mesh.normal.push(nrm[0], nrm[1], nrm[2]);
      const cross8 = Math.max(0, Math.min(255, Math.round((crossV * 0.5 + 0.5) * 255)));
      mesh.high.push((along8 | (cross8 << 8)) >>> 0);
      mesh.word.push(packTangentToneSeed(T, tone, seed));
      mesh.skin.push(packSkin(joints, weights));
      mesh.wind.push(packWind(flex, phase));
      mesh.part.push(leadJoint);
      return idx;
    };

    if (k === S) {
      const tipIdx = pushVertex(p, N, 0);
      stationIdx.push([tipIdx]);
    } else {
      const w = widths[k], arch = arches[k];
      const pL = add3(add3(p, side, -w), N, -arch * 0.35);
      const pM = add3(p, N, arch * 0.65);
      const pR = add3(add3(p, side, +w), N, -arch * 0.35);
      const nL = norm3(add3(N, side, -0.58));
      const nR = norm3(add3(N, side, +0.58));
      stationIdx.push([
        pushVertex(pL, nL, -1),
        pushVertex(pM, N, 0),
        pushVertex(pR, nR, +1),
      ]);
    }
  }

  for (let k = 0; k < S; k++) {
    const cur = stationIdx[k], nxt = stationIdx[k + 1];
    const triPart = mesh.part[cur[1]];
    if (nxt.length === 1) {
      const tip = nxt[0];
      mesh.index.push(cur[0], cur[1], tip, cur[1], cur[2], tip);
      mesh.triPart.push(triPart, triPart);
    } else {
      mesh.index.push(
        cur[0], cur[1], nxt[1],
        cur[0], nxt[1], nxt[0],
        cur[1], cur[2], nxt[2],
        cur[1], nxt[2], nxt[1],
      );
      mesh.triPart.push(triPart, triPart, triPart, triPart);
    }
  }
}

function createEmptyGroomMesh() {
  return { position: [], normal: [], high: [], word: [], skin: [], wind: [], part: [], index: [], triPart: [] };
}

// Samples scalp follicles evenly across the entire hair-bearing cranium (crown, temples, sides, occiput, and nape).
function sampleScalpFollicles(ref, targetCount, rand, { tonsure = false } = {}) {
  const center = [0, ref.crownY - 0.088, ref.midZ - 0.004];
  const accepted = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  // Sweep ALL `totalRays` evenly from dy = +1.0 (crown apex) to dy = -0.78 (lower nape) so no region is starved!
  const totalRays = Math.round(targetCount * (tonsure ? 3.4 : 1.75));
  for (let i = 0; i < totalRays; i++) {
    const t = (i + 0.5) / totalRays;
    const dy = 1 - t * 1.78 + (rand() - 0.5) * 0.025;
    const rHoriz = Math.sqrt(Math.max(0.0005, 1 - Math.min(0.9995, dy * dy)));
    const phi = i * golden + (rand() - 0.5) * 0.12;
    const dx = Math.sin(phi) * rHoriz;
    const dz = Math.cos(phi) * rHoriz;
    const dir = norm3([dx * 0.90, dy, dz * 1.06]);

    const hit = ref.raycast(center, dir, 0.04, 0.18);
    if (!hit) continue;
    const [hx, hy, hz] = hit.point;
    const ax = Math.abs(hx);

    // Front forehead & temple M-contour: keep forehead, brows, and eyes completely clear while sealing temples/sideburns.
    if (hz > ref.midZ + 0.012) {
      const widowDip = 0.006 * Math.exp(-((hx / 0.018) ** 2));
      const templeRecede = 0.005 * Math.exp(-(((ax - 0.044) / 0.018) ** 2));
      const hairlineY = (ref.crownY - 0.050) - widowDip + templeRecede;
      const sideburnZone = ax > 0.052 && hz < ref.midZ + 0.048;
      if (!sideburnZone && hy < hairlineY) continue;
      if (sideburnZone && hy < ref.earY - 0.010) continue;
    }
    // Clean arch around the ear pinna so ears are crisp and never skewered at the root.
    const earDy = (hy - ref.earY) / 0.035, earDz = (hz - ref.earZ) / 0.027;
    if (ax > 0.054 && earDy * earDy + earDz * earDz < 1.0) continue;

    // Nape cutoff at the back of the neck.
    const napeLimit = ref.crownY - 0.176 + 0.020 * Math.max(0, (hz - (ref.occZ + 0.02)) * 4);
    if (hy < napeLimit) continue;

    // Tonsure / thinning older mariner: bald/sparse crown dome, dense temple & occipital fringe.
    let sparseWisp = false;
    if (tonsure) {
      const domeR = Math.hypot(hx / 0.056, (hz - (ref.midZ - 0.004)) / 0.068);
      if (hy > ref.crownY - 0.064 && domeR < 1.0) {
        if (rand() > 0.07) continue;
        sparseWisp = true;
      }
    }
    accepted.push({ point: hit.point, normal: hit.normal, sparseWisp });
  }
  return accepted;
}

function scalpSkinFor(ref) {
  return (p, u) => {
    if (u < 0.35 || p[1] > ref.headPos[1] + 0.015) {
      return [[JOINT_HEAD, 0, 0, 0], [1, 0, 0, 0], JOINT_HEAD];
    }
    const drop = Math.min(1, Math.max(0, (ref.headPos[1] + 0.015 - p[1]) / 0.16)) * Math.min(1, (u - 0.35) / 0.65);
    const spineShare = Math.max(0, (drop - 0.45) * 0.85);
    const neckShare = drop * 0.65 - spineShare * 0.4;
    const headShare = Math.max(0.18, 1 - neckShare - spineShare);
    return [[JOINT_HEAD, JOINT_NECK, JOINT_SPINE, 0], [headShare, Math.max(0, neckShare), spineShare, 0], JOINT_HEAD];
  };
}

// Builds a snug, dark-rooted sculpted 3D scalp under-cap raycasted directly onto the fitted cranium (+2 mm)
// strictly inside the hairline/ear/nape boundary so ZERO bald scalp patches EVER show through crown partings!
function appendScalpUnderCap(mesh, ref, partX = 0) {
  const center = [0, ref.crownY - 0.088, ref.midZ - 0.004];
  const nLat = 20, nLon = 36;
  const grid = Array.from({ length: nLat + 1 }, () => new Array(nLon).fill(-1));

  const insideCap = (hx, hy, hz) => {
    const ax = Math.abs(hx);
    // Retract cleanly well behind the front forehead hairline & temples (smooth high-res scalp root under-coat on
    // each body's own mesh already seals the forehead hairline without coarse polygon clipping on taller/flatter brows!)
    if (hz > ref.midZ + 0.002) {
      const widowDip = 0.003 * Math.exp(-((hx / 0.020) ** 2));
      const templeRecede = 0.009 * Math.exp(-(((ax - 0.044) / 0.020) ** 2));
      const hairlineY = (ref.crownY - 0.028) - widowDip + templeRecede;
      if (hy < hairlineY) return false;
    }
    // Keep ears & sideburns completely clear of the under-cap quad grid
    const earDy = (hy - ref.earY) / 0.042, earDz = (hz - ref.earZ) / 0.034;
    if (ax > 0.050 && earDy * earDy + earDz * earDz < 1.0) return false;
    // Nape boundary
    const napeLimit = ref.crownY - 0.162 + 0.024 * Math.max(0, (hz - (ref.occZ + 0.02)) * 4);
    if (hy < napeLimit) return false;
    return true;
  };

  for (let il = 0; il <= nLat; il++) {
    // Polar angle from crown apex (0.04) down to lower occiput/nape (2.25 rad)
    const theta = 0.04 + (il / nLat) * 2.18;
    const st = Math.sin(theta), ct = Math.cos(theta);
    for (let io = 0; io < nLon; io++) {
      const phi = (io / nLon) * Math.PI * 2;
      const dir = norm3([Math.sin(phi) * st * 0.90, ct, Math.cos(phi) * st * 1.06]);
      const hit = ref.raycast(center, dir, 0.04, 0.18);
      if (!hit) continue;
      const [hx, hy, hz] = hit.point;
      if (!insideCap(hx, hy, hz)) continue;
      // Snug +2.0 mm over cranium (tucked cleanly underneath all 3D locks!)
      const p = add3(hit.point, hit.normal, 0.0020);
      // Tangent flows naturally outward from crown part downward toward sides/nape
      const sgn = hx >= partX ? 1 : -1;
      const flow = norm3([sgn * 0.42 * st, -0.68 - 0.25 * st, -0.45]);
      const T = norm3(sub3(flow, hit.normal, dot3(flow, hit.normal)));
      const idx = mesh.position.length / 3;
      mesh.position.push(p[0], p[1], p[2]);
      mesh.normal.push(hit.normal[0], hit.normal[1], hit.normal[2]);
      // Low along (0.06) + dark root tone (0.18) -> lush dark hair-root depth under locks!
      const along8 = 16;
      const cross8 = 128;
      mesh.high.push((along8 | (cross8 << 8)) >>> 0);
      mesh.word.push(packTangentToneSeed(T, 0.18, ((io * 7 + il * 13) % 29) / 29));
      mesh.skin.push(packSkin([JOINT_HEAD, 0, 0, 0], [1, 0, 0, 0]));
      mesh.wind.push(packWind(0, 0.1));
      mesh.part.push(JOINT_HEAD);
      grid[il][io] = idx;
    }
  }

  for (let il = 0; il < nLat; il++) {
    for (let io = 0; io < nLon; io++) {
      const io2 = (io + 1) % nLon;
      const a = grid[il][io], b = grid[il][io2], c = grid[il + 1][io2], d = grid[il + 1][io];
      if (a >= 0 && b >= 0 && c >= 0 && d >= 0) {
        mesh.index.push(a, d, c, a, c, b);
        mesh.triPart.push(JOINT_HEAD, JOINT_HEAD);
      } else if (a >= 0 && b >= 0 && c >= 0) {
        mesh.index.push(a, c, b);
        mesh.triPart.push(JOINT_HEAD);
      } else if (a >= 0 && c >= 0 && d >= 0) {
        mesh.index.push(a, d, c);
        mesh.triPart.push(JOINT_HEAD);
      }
    }
  }
}

function buildScalpGroom(ref, style, seed) {
  const rand = mulberry32(seed);
  const mesh = createEmptyGroomMesh();
  const skinFn = scalpSkinFor(ref);
  const tonsure = style === 'tonsure-fringe';
  const countMap = {
    'cropped-curls': 2480,
    'parted-locks': 2380,
    'mariner-queue': 2240,
    'indigenous-long': 2360,
    'tonsure-fringe': 1420,
    'parted-waves': 2440,
    'nape-chignon': 2220,
    'crown-braids': 2220,
    'indigenous-long-f': 2460,
  };
  const follicles = sampleScalpFollicles(ref, countMap[style] ?? 2320, rand, { tonsure });
  const partX = style === 'parted-locks' ? -0.014 : 0.0;
  const gatherPt = [0, ref.crownY - 0.148, ref.occZ - 0.020];
  const bunPt = [0, ref.crownY - 0.116, ref.occZ - 0.030];

  // Layer 0: Snug dark-rooted sculpted scalp under-cap (seals 100% of crown/parting gaps on all haired grooms!)
  if (!tonsure) {
    appendScalpUnderCap(mesh, ref, partX);
  }

  for (let i = 0; i < follicles.length; i++) {
    const { point, normal, sparseWisp } = follicles[i];
    const [rx, ry, rz] = point;
    const sideSign = rx >= partX ? 1 : -1;
    // Independent organic per-strand phase & frequency jitter (no azimuthal phase-bucket snapping so adjacent locks
    // never fuse into flat kelp sheets!).
    const phase = rand();
    const freqJitter = 0.84 + rand() * 0.32;
    const lockSeed = rand();
    // 3-Layer Fine Multi-Width Tapered Hair Architecture (~5..10 mm full lock width):
    //   layer 0 (35%): dark-rooted volume locks hugging the scalp cap (8.8..10.0 mm full width)
    //   layer 1 (40%): medium fine tapered strands with natural curl/wave (6.8..8.2 mm full width)
    //   layer 2 (25%): fine outer framing wisps & sun-lit top fibers breaking up silhouettes (4.8..6.2 mm full width)
    const mod20 = i % 20;
    const layer = sparseWisp ? 2 : (mod20 < 7 ? 0 : (mod20 < 15 ? 1 : 2));
    const isUnderCoat = layer === 0;
    const isFineTop = layer === 2;
    const tone = layer === 0
      ? Math.min(1, Math.max(0, 0.36 + (rand() - 0.5) * 0.30))
      : layer === 1
        ? Math.min(1, Math.max(0, 0.54 + (rand() - 0.5) * 0.44))
        : Math.min(1, Math.max(0, 0.72 + (rand() - 0.5) * 0.44));

    const wScale = layer === 0 ? 1.00 : (layer === 1 ? 0.78 : 0.56);
    const curlScale = layer === 0 ? 0.80 : (layer === 1 ? 1.12 : 1.44);

    let segs = 6, len = 0.10, baseW = 0.0044, flexMax = 0.45, curlAmp = 0.0034, curlFreq = 7.2;
    if (style === 'cropped-curls') {
      segs = 6;
      len = (0.044 + rand() * 0.022) * (isUnderCoat ? 0.94 : (isFineTop ? 1.12 : 1.04));
      baseW = (0.0042 + rand() * 0.0008) * wScale;
      flexMax = isFineTop ? 0.24 : 0.18;
      curlAmp = 0.0040 * curlScale;
      curlFreq = 10.5 * freqJitter;
    } else if (style === 'tonsure-fringe') {
      segs = 5;
      len = sparseWisp ? 0.026 + rand() * 0.010 : 0.048 + rand() * 0.022;
      baseW = sparseWisp ? 0.0022 : (0.0041 + rand() * 0.0008) * wScale;
      flexMax = 0.24;
      curlAmp = 0.0032 * curlScale;
      curlFreq = 7.2 * freqJitter;
    } else if (style === 'parted-locks') {
      segs = 8;
      const frontFactor = Math.max(0, (rz - ref.midZ) / 0.10);
      len = (0.105 + rand() * 0.048) * (1 - 0.26 * frontFactor) * (isFineTop ? 1.06 : 1.0);
      baseW = (0.0044 + rand() * 0.0008) * wScale;
      flexMax = isUnderCoat ? 0.34 : (isFineTop ? 0.58 : 0.48);
      curlAmp = 0.0042 * curlScale;
      curlFreq = 8.4 * freqJitter;
    } else if (style === 'mariner-queue') {
      segs = 7;
      len = 0.148 + rand() * 0.032;
      baseW = (0.0043 + rand() * 0.0008) * wScale;
      flexMax = 0.18;
      curlAmp = 0.0022 * curlScale;
      curlFreq = 5.4 * freqJitter;
    } else if (style === 'indigenous-long') {
      segs = 8;
      const frontTrim = rz > ref.midZ + 0.038 && Math.abs(rx) < 0.045;
      len = frontTrim ? 0.052 + rand() * 0.016 : 0.21 + rand() * 0.068;
      baseW = (0.0045 + rand() * 0.0008) * wScale;
      flexMax = frontTrim ? 0.34 : (isUnderCoat ? 0.56 : 0.78);
      curlAmp = 0.0024 * curlScale;
      curlFreq = 4.8 * freqJitter;
    } else if (style === 'parted-waves') {
      segs = 9;
      const frontSide = rz > ref.midZ + 0.022 && Math.abs(rx) > 0.020;
      len = (frontSide ? 0.17 + rand() * 0.042 : 0.23 + rand() * 0.075) * (isFineTop ? 1.06 : 1.0);
      baseW = (0.0046 + rand() * 0.0008) * wScale;
      flexMax = isUnderCoat ? 0.56 : (isFineTop ? 0.84 : 0.74);
      curlAmp = 0.0050 * curlScale;
      curlFreq = 8.6 * freqJitter;
    } else if (style === 'nape-chignon' || style === 'crown-braids') {
      segs = 7;
      len = 0.142 + rand() * 0.030;
      baseW = (0.0043 + rand() * 0.0008) * wScale;
      flexMax = isFineTop ? 0.24 : 0.18;
      curlAmp = 0.0024 * curlScale;
      curlFreq = 5.8 * freqJitter;
    } else if (style === 'indigenous-long-f') {
      segs = 9;
      const templeLock = rz > ref.midZ + 0.022 && Math.abs(rx) > 0.020;
      len = templeLock ? 0.19 + rand() * 0.048 : 0.27 + rand() * 0.078;
      baseW = (0.0046 + rand() * 0.0008) * wScale;
      flexMax = isUnderCoat ? 0.60 : 0.82;
      curlAmp = 0.0028 * curlScale;
      curlFreq = 5.0 * freqJitter;
    }

    // Layered root lift: under-clumps hug the scalp cap tightly, mid & fine locks layer smoothly above with dimensional arch!
    const rootLift = isUnderCoat ? 0.0008 : (isFineTop ? 0.0032 : 0.0020);
    const root = add3(point, normal, rootLift);
    const archRatio = isUnderCoat ? 0.30 : (isFineTop ? 0.56 : 0.44);
    const pts = [root], widths = [baseW * 0.92], arches = [baseW * archRatio];
    let cur = add3(point, normal, rootLift + (isUnderCoat ? 0.0016 : (isFineTop ? 0.0036 : 0.0026)));
    // Smooth part-line emergence & backward framing sweep past temples/ears so NO strands dangle in front of cheeks!
    const distFromPart = Math.abs(rx - partX);
    const partSpread = Math.min(1, distFromPart / 0.028);
    const frontFacePush = rz > ref.midZ + 0.008 ? 0.24 : 0.0;
    let sweepSide = [sideSign * (0.16 + 0.52 * partSpread), (isUnderCoat ? 0.10 : (isFineTop ? 0.28 : 0.22)) * (1 - partSpread) - 0.04, -0.54 - frontFacePush];
    if (style === 'cropped-curls') {
      const swirlAngle = Math.atan2(rx, rz - (ref.midZ - 0.035)) + 0.65;
      sweepSide = [Math.sin(swirlAngle) * 0.54, 0.10 - 0.22 * partSpread, Math.min(-0.18, Math.cos(swirlAngle) * 0.50 - 0.24)];
    } else if (style === 'indigenous-long' && rz > ref.midZ + 0.038 && Math.abs(rx) < 0.045) {
      sweepSide = [sideSign * (0.28 + 0.50 * partSpread), -0.38, -0.18];
    }
    let dir = norm3(add3(normal, sweepSide, isUnderCoat ? 1.25 : 1.05));

    // Non-uniform station spacing: short 6mm-12mm root-crest steps over the curved skull, lengthening along the free hang!
    let prevU = 0;
    for (let k = 1; k <= segs; k++) {
      const lin = k / segs;
      const u = 0.35 * lin + 0.65 * (lin * lin);
      const ds = len * (u - prevU);
      prevU = u;
      if (style === 'mariner-queue') {
        const toTie = sub3(gatherPt, cur);
        const dist = Math.hypot(...toTie);
        if (dist > 0.012) dir = norm3(add3(dir, norm3(toTie), 0.86 * u + 0.34));
        else { cur = add3(gatherPt, [(rand() - 0.5) * 0.006, -u * 0.010, -0.005]); }
      } else if (style === 'nape-chignon' || style === 'crown-braids') {
        const target = style === 'nape-chignon' ? bunPt : [sideSign * 0.054 * (1 - u * 0.65), ref.crownY - 0.075 - u * 0.055, ref.occZ - 0.012];
        const toTarget = sub3(target, cur);
        if (Math.hypot(...toTarget) > 0.012) dir = norm3(add3(dir, norm3(toTarget), 0.84 * u + 0.32));
      } else {
        // Cohesive gravity drape sweeping gently back past cheekbones & ears onto shoulders
        const grav = style === 'cropped-curls' ? 0.56 : 1.44;
        const horizDamp = Math.max(0.32, 1 - u * 0.64);
        const backSweep = rz > ref.midZ + 0.008 ? 0.28 * (1 - u * 0.65) : 0.06;
        dir = norm3([
          dir[0] * horizDamp + sideSign * (isUnderCoat ? 0.05 : 0.08) * (1 - u),
          dir[1] - grav * (0.24 + 1.08 * u),
          dir[2] * horizDamp - backSweep,
        ]);
      }
      const waveA = Math.sin(u * curlFreq + phase * 6.283) * curlAmp * Math.min(1, u * 2.0);
      const waveB = Math.cos(u * curlFreq * 0.85 + phase * 6.283) * curlAmp * 0.55 * Math.min(1, u * 2.0);
      const sideVec = norm3(cross3(dir, [0, 1, 0.1]));
      const outVec = norm3(cross3(sideVec, dir));
      let next = add3(cur, dir, ds);
      next = add3(add3(next, sideVec, waveA), outVec, waveB);
      const hugClearance = isUnderCoat ? (0.0024 + u * 0.0014) : (isFineTop ? (0.0058 + u * 0.0036) : (0.0044 + u * 0.0026));
      next = ref.repel(next, hugClearance);
      dir = norm3(sub3(next, cur));
      cur = next;
      pts.push(cur);
      // Natural sculpted lock taper: fine roots tapering gracefully to delicate wisps!
      const minTaper = isUnderCoat ? 0.18 : (isFineTop ? 0.08 : 0.12);
      const taper = Math.max(minTaper, 1 - (u ** 1.45) * (1 - minTaper));
      widths.push(baseW * taper);
      arches.push(baseW * taper * archRatio);
    }
    appendStrand(mesh, pts, widths, arches, skinFn, flexMax, phase, tone, lockSeed, normal);
  }

  // Dense crown-part & hairline root-cover locks along the midline so the part line is a natural soft seam, never a bald strip!
  if (!tonsure) {
    const centerAnchor = [0, ref.crownY - 0.088, ref.midZ - 0.004];
    for (let p = 0; p < 200; p++) {
      const zFrac = p / 199;
      const zTarget = (ref.foreZ - 0.016) * (1 - zFrac) + (ref.occZ + 0.015) * zFrac;
      const xOff = partX + ((p % 2 === 0 ? 1 : -1) * (0.001 + rand() * 0.014));
      const rayDir = norm3([xOff, 0.11, zTarget - centerAnchor[2]]);
      const hit = ref.raycast(centerAnchor, rayDir, 0.04, 0.18);
      if (!hit || hit.point[1] < ref.crownY - 0.054) continue;
      const sgn = (p % 2 === 0) ? 1 : -1;
      const segs = 5, pLen = style === 'cropped-curls' ? 0.042 : 0.085, bW = 0.0042 + rand() * 0.0008;
      const pts = [add3(hit.point, hit.normal, 0.0020)];
      const widths = [bW * 1.05], arches = [bW * 0.34];
      let cur = add3(hit.point, hit.normal, 0.0038);
      let dir = norm3([sgn * (0.34 + rand() * 0.12), 0.16 + rand() * 0.06, -0.56 + (rand() - 0.5) * 0.12]);
      for (let k = 1; k <= segs; k++) {
        const u = k / segs;
        dir = norm3([dir[0] * 0.84 + sgn * 0.14, dir[1] - 0.52 * u, dir[2] * 0.82 - 0.08]);
        const next = ref.repel(add3(cur, dir, pLen / segs), 0.0036 + u * 0.0020);
        dir = norm3(sub3(next, cur));
        cur = next;
        pts.push(cur);
        const w = bW * Math.max(0.14, 1 - u * 0.84);
        widths.push(w); arches.push(w * 0.34);
      }
      appendStrand(mesh, pts, widths, arches, skinFn, 0.30, rand(), 0.35 + rand() * 0.45, rand(), hit.normal);
    }
  }

  // Fine shingled temple & sideburn locks so light gaps never flash at the temples between locks.
  {
    const centerAnchor = [0, ref.crownY - 0.095, ref.midZ - 0.004];
    for (const sgn of [-1, 1]) {
      for (let t = 0; t < 56; t++) {
        const f = t / 55;
        const yTarget = (ref.crownY - 0.042) * (1 - f) + (ref.earY - 0.006) * f + (rand() - 0.5) * 0.006;
        const zTarget = (ref.midZ + 0.044) * (1 - f * 0.55) + (ref.earZ + 0.022) * (f * 0.55) + (rand() - 0.5) * 0.008;
        const rayDir = norm3([sgn * (0.072 + rand() * 0.012), yTarget - centerAnchor[1], zTarget - centerAnchor[2]]);
        const hit = ref.raycast(centerAnchor, rayDir, 0.04, 0.18);
        if (!hit) continue;
        const [hx, hy, hz] = hit.point;
        const earDy = (hy - ref.earY) / 0.034, earDz = (hz - ref.earZ) / 0.026;
        if (Math.abs(hx) > 0.052 && earDy * earDy + earDz * earDz < 1.0) continue;
        const segs = 4, tLen = (style === 'cropped-curls' || tonsure) ? (0.034 + rand() * 0.014) : (0.056 + rand() * 0.024);
        const bW = 0.0038 + rand() * 0.0008;
        const pts = [add3(hit.point, hit.normal, -0.0005)];
        const widths = [bW * 0.95], arches = [bW * 0.30];
        let cur = add3(hit.point, hit.normal, 0.0014);
        let dir = norm3(add3(hit.normal, [sgn * 0.10, -0.52 - f * 0.25, -0.68], 1.15));
        for (let k = 1; k <= segs; k++) {
          const u = k / segs;
          dir = norm3([dir[0] * 0.80, dir[1] - 0.42 * u, dir[2] * 0.82 - 0.14]);
          const next = ref.repel(add3(cur, dir, tLen / segs), 0.0022 + u * 0.0014);
          dir = norm3(sub3(next, cur));
          cur = next;
          pts.push(cur);
          const w = bW * Math.max(0.14, 1 - u * 0.84);
          widths.push(w); arches.push(w * 0.30);
        }
        appendStrand(mesh, pts, widths, arches, skinFn, 0.18, rand(), 0.34 + rand() * 0.44, rand(), hit.normal);
      }
    }
  }

  // Secondary structural feature strands: cohesive queue tail, coiled chignon bun, or woven Renaissance crown plaits!
  if (style === 'mariner-queue') {
    for (let q = 0; q < 115; q++) {
      const a = (q / 115) * Math.PI * 2 + rand() * 0.18, r = Math.sqrt(rand()) * 0.011;
      const start = [gatherPt[0] + Math.cos(a) * r, gatherPt[1] + Math.sin(a) * r * 0.7, gatherPt[2] - 0.004];
      const segs = 7, tailLen = 0.150 + rand() * 0.045;
      const pts = [start], widths = [0.0034], arches = [0.0013];
      let cur = [...start], dir = norm3([(rand() - 0.5) * 0.10, -0.88, -0.46]);
      const phase = rand();
      for (let k = 1; k <= segs; k++) {
        const u = k / segs;
        const twist = u * 4.5 + a;
        const flare = u > 0.35 ? (u - 0.35) * 0.014 : 0;
        let next = add3(cur, dir, tailLen / segs);
        next[0] += Math.cos(twist) * (0.002 + flare * 0.30);
        next[2] += Math.sin(twist) * 0.002 - flare * 0.22;
        next = ref.repel(next, 0.003);
        dir = norm3([dir[0] * 0.9, dir[1] - 0.12, dir[2] * 0.88]);
        cur = next;
        pts.push(cur);
        const w = (0.0034 + flare * 0.07) * Math.max(0.18, 1 - (u ** 1.5) * 0.82);
        widths.push(w); arches.push(w * 0.38);
      }
      appendStrand(mesh, pts, widths, arches, skinFn, 0.88, phase, 0.35 + rand() * 0.45, rand());
    }
  } else if (style === 'nape-chignon') {
    for (let b = 0; b < 155; b++) {
      const t0 = (b / 155) * Math.PI * 2, ringR = 0.015 + (b % 3) * 0.009 + rand() * 0.004;
      const segs = 6, arcSpan = 1.9 + rand() * 0.5;
      const pts = [], widths = [], arches = [];
      for (let k = 0; k <= segs; k++) {
        const u = k / segs, ang = t0 + u * arcSpan;
        const braidWave = Math.sin(u * 9.4 + b) * 0.0030;
        const p = ref.repel([
          bunPt[0] + Math.cos(ang) * (ringR + braidWave),
          bunPt[1] + Math.sin(ang) * (ringR * 0.86 + braidWave),
          bunPt[2] - 0.010 - Math.sin(u * Math.PI) * (0.015 + (2 - (b % 3)) * 0.005),
        ], 0.0025);
        pts.push(p);
        const w = 0.0040 * Math.sin(Math.max(0.25, u * Math.PI * 0.92));
        widths.push(Math.max(0.0018, w)); arches.push(Math.max(0.0007, w * 0.40));
      }
      appendStrand(mesh, pts, widths, arches, skinFn, 0.14, rand(), 0.35 + rand() * 0.45, rand());
    }
  } else if (style === 'crown-braids') {
    for (const side of [-1, 1]) {
      for (let b = 0; b < 96; b++) {
        const lobe = b % 3, offset = (rand() - 0.5) * 0.005;
        const segs = 8, pts = [], widths = [], arches = [];
        for (let k = 0; k <= segs; k++) {
          const u = k / segs;
          // Sweep from upper temple around the side of the crown to an interlaced occipital coronet.
          const theta = (0.28 + u * 2.45) * side;
          const baseY = ref.crownY - 0.032 - u * 0.072 + Math.cos(u * 18.8 + lobe * 2.09) * 0.0050;
          const radX = 0.075 + Math.sin(u * 18.8 + lobe * 2.09) * 0.0040 + offset;
          const radZ = 0.095 + Math.sin(u * 18.8 + lobe * 2.09) * 0.0040;
          const raw = [Math.sin(theta) * radX, baseY, ref.midZ + Math.cos(theta) * radZ * 0.92];
          const pushed = ref.repel(raw, 0.0050);
          pts.push(pushed);
          const w = 0.0038 * Math.max(0.28, 1 - Math.abs(u - 0.5) * 0.50);
          widths.push(w); arches.push(w * 0.40);
        }
        appendStrand(mesh, pts, widths, arches, skinFn, 0.18, rand(), 0.35 + rand() * 0.45, rand());
      }
    }
  }
  return mesh;
}

function buildBeardGroom(ref, style, seed) {
  const rand = mulberry32(seed);
  const mesh = createEmptyGroomMesh();
  const oralOrigin = [0, ref.lipUpperY + 0.001, ref.midZ + 0.024];

  const moustacheSkin = () => [[JOINT_HEAD, JOINT_UPPER_LIP, 0, 0], [0.68, 0.32, 0, 0], JOINT_HEAD];
  const beardSkin = (p, u) => {
    const neckShare = style === 'sea-beard' && u > 0.65 ? Math.min(0.22, (u - 0.65) * 0.55) : 0;
    return [[JOINT_JAW, JOINT_HEAD, JOINT_NECK, 0], [0.72 - neckShare * 0.5, 0.28 - neckShare * 0.5, neckShare, 0], JOINT_JAW];
  };

  // 1. Moustache locks: rooted squarely on the cutaneous upper lip / philtrum (strictly ABOVE the mouth slit and BELOW
  //    the nostrils), sweeping outward laterally toward the mouth corners so the lower lip & mouth line stay crisp.
  const mCount = style === 'moustache' ? 230 : 190;
  for (let i = 0; i < mCount; i++) {
    const uX = ((i + 0.5) / mCount) * 2 - 1 + (rand() - 0.5) * 0.07;
    const absU = Math.abs(uX);
    const x = uX * 0.028;
    // Arch gently from mid-philtrum down toward the outer mouth corners, staying strictly above the mouth slit!
    const yTarget = ref.lipUpperY + 0.002 + (rand() - 0.45) * 0.0065 - (absU ** 1.4) * 0.0065;
    const zSpan = Math.max(0.04, ref.lipZ - oralOrigin[2]);
    const dirRay = norm3([x, yTarget - oralOrigin[1], zSpan]);
    const hit = ref.raycast(oralOrigin, dirRay, 0.02, 0.16);
    if (!hit) continue;
    // Hard anatomical guard: never root below the mouth slit or on the underside of the nose tip!
    const minHitY = ref.mouthY + 0.0030 - absU * 0.0035;
    if (hit.point[1] < minHitY || hit.point[1] > ref.noseY - 0.009 || hit.point[2] < ref.lipZ - 0.028) continue;
    const sgn = x >= 0 ? 1 : -1;
    const segs = 5;
    const len = (style === 'sea-beard' ? 0.019 : 0.015) + absU * 0.011 + rand() * 0.005;
    const baseW = 0.0018 + rand() * 0.0006;
    const root = add3(hit.point, hit.normal, -0.0015);
    const pts = [root], widths = [baseW * 0.85], arches = [baseW * 0.38];
    let cur = [...hit.point];
    // Sweep outward laterally along the upper lip rather than straight down over the lower lip!
    let dir = norm3([sgn * (0.64 + absU * 0.42), -0.34 - absU * 0.24, 0.28 - absU * 0.32]);
    for (let k = 1; k <= segs; k++) {
      const u = k / segs;
      const tipLift = style === 'iberian-barba' && u > 0.55 ? 0.22 : (style === 'moustache' && u > 0.60 ? 0.16 : 0);
      dir = norm3([dir[0] + sgn * 0.24 * u, dir[1] - 0.16 + tipLift, dir[2] - 0.16]);
      let next = add3(cur, dir, len / segs);
      next = ref.repel(next, 0.0016);
      cur = next;
      pts.push(cur);
      const w = baseW * Math.max(0.14, 1 - (u ** 1.35) * 0.86);
      widths.push(w); arches.push(w * 0.4);
    }
    appendStrand(mesh, pts, widths, arches, moustacheSkin, style === 'sea-beard' ? 0.28 : 0.16, rand(), 0.35 + rand() * 0.55, rand(), hit.normal);
  }

  if (style === 'moustache') return mesh;

  // 2. Chin, soul-patch, and jawline/cheek beard strands — rooted squarely on the FRONT of the chin and jawline
  //    (never on the throat behind the chin!).
  const jawOrigin = [0, ref.chinFrontY + 0.010, ref.midZ + 0.012];
  const emitBeardStrand = (hit, absT, isSoulPatch = false) => {
    const phase = rand();
    const isChinCenter = absT < 0.42;
    const segs = isSoulPatch ? 4 : (style === 'sea-beard' ? 7 : 6);
    const len = isSoulPatch
      ? (0.014 + rand() * 0.008)
      : style === 'sea-beard'
        ? (isChinCenter ? 0.056 + rand() * 0.026 : 0.044 + rand() * 0.024)
        : (isChinCenter ? 0.040 + rand() * 0.020 : 0.020 + rand() * 0.014);
    const baseW = (isSoulPatch ? 0.0022 : (style === 'sea-beard' ? 0.0044 : 0.0030)) + rand() * 0.0010;
    const root = add3(hit.point, hit.normal, -0.0016);
    const pts = [root], widths = [baseW * 0.92], arches = [baseW * 0.38];
    let cur = [...hit.point];
    // Grow forward-down along the natural full 1550 chin & jaw silhouette without pinching into a narrow tassel.
    let dir = norm3(add3(hit.normal, [0, -0.82, 0.24], 1.05));
    for (let k = 1; k <= segs; k++) {
      const u = k / segs;
      const pointPull = style === 'iberian-barba' ? -cur[0] * 1.9 * u : -cur[0] * 0.12 * u;
      const waveX = Math.sin(u * 8.5 + phase * 6.283) * (style === 'sea-beard' ? 0.0034 : 0.0016) * u;
      const waveZ = Math.cos(u * 7.2 + phase * 6.283) * (style === 'sea-beard' ? 0.0026 : 0.0012) * u;
      dir = norm3([dir[0] * 0.80 + pointPull, dir[1] - 0.44, dir[2] * 0.78 + 0.06]);
      let next = add3(cur, dir, len / segs);
      next[0] += waveX; next[2] += waveZ;
      next = ref.repel(next, 0.0020);
      cur = next;
      pts.push(cur);
      const w = baseW * Math.max(0.18, 1 - (u ** 1.40) * 0.82);
      widths.push(w); arches.push(w * 0.4);
    }
    appendStrand(mesh, pts, widths, arches, beardSkin, isSoulPatch ? 0.12 : (style === 'sea-beard' ? 0.52 : 0.34), phase, 0.30 + rand() * 0.60, rand(), hit.normal);
  };

  // 2a. Dense front-chin & soul-patch coverage directly on the pogonion & chin curve.
  const chinCount = style === 'sea-beard' ? 160 : 140;
  for (let i = 0; i < chinCount; i++) {
    const uX = ((i + 0.5) / chinCount) * 2 - 1 + (rand() - 0.5) * 0.08;
    const x = uX * 0.032;
    const isSoul = Math.abs(x) < 0.011 && rand() < 0.24;
    const yTarget = isSoul
      ? (ref.mouthY - 0.015 + rand() * 0.007)
      : (ref.chinY + 0.006 + rand() * (ref.mouthY - 0.020 - (ref.chinY + 0.006)));
    const zSpan = Math.max(0.05, ref.chinZ - jawOrigin[2]);
    const dirRay = norm3([x, yTarget - jawOrigin[1], zSpan]);
    const hit = ref.raycast(jawOrigin, dirRay, 0.02, 0.16);
    if (!hit) continue;
    // Strict front-chin guard: reject throat/neck hits behind the chin!
    if (hit.point[1] < ref.chinY + 0.001 || hit.point[2] < ref.chinZ - 0.026) continue;
    emitBeardStrand(hit, Math.abs(uX) * 0.35, isSoul);
  }

  // 2b. Jawline and lower-cheek beard strands sweeping from chin around both mandibles toward the sideburns.
  const bCount = style === 'sea-beard' ? 420 : 250;
  for (let i = 0; i < bCount; i++) {
    const uA = ((i + 0.5) / bCount) * 2 - 1 + (rand() - 0.5) * 0.06;
    const maxAngle = style === 'sea-beard' ? 1.32 : 0.94;
    const theta = uA * maxAngle;
    const absT = Math.abs(theta);
    const cheekH = style === 'sea-beard' ? 0.056 : 0.030;
    const yTarget = ref.chinY + 0.008 + rand() * (0.028 + absT * cheekH);
    // Keep lower lip vermilion & mouth slit clean!
    if (absT < 0.38 && yTarget > ref.mouthY - 0.018) continue;
    const radEst = 0.080;
    const dirRay = norm3([Math.sin(theta) * radEst, yTarget - jawOrigin[1], Math.cos(theta) * radEst]);
    const hit = ref.raycast(jawOrigin, dirRay, 0.02, 0.16);
    if (!hit) continue;
    if (hit.point[1] > ref.earY + 0.004 || hit.point[1] < ref.chinY + 0.001) continue;
    // Reject throat hits behind the jaw curve!
    const minJawZ = ref.chinZ - 0.024 - Math.abs(hit.point[0]) * 1.15;
    if (hit.point[2] < minJawZ) continue;
    emitBeardStrand(hit, absT, false);
  }
  return mesh;
}

// Computes smooth area-weighted vertex normals and per-face unit normals for a closed triangle mesh.
function computeFarNormals(position, index) {
  const V = position.length / 3, T = index.length / 3;
  const normal = new Float32Array(V * 3);
  const face = new Float32Array(T * 3);
  for (let t = 0; t < T; t++) {
    const a = index[t * 3] * 3, b = index[t * 3 + 1] * 3, c = index[t * 3 + 2] * 3;
    const ex = position[b] - position[a], ey = position[b + 1] - position[a + 1], ez = position[b + 2] - position[a + 2];
    const fx = position[c] - position[a], fy = position[c + 1] - position[a + 1], fz = position[c + 2] - position[a + 2];
    const nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
    for (const v of [a, b, c]) { normal[v] += nx; normal[v + 1] += ny; normal[v + 2] += nz; }
    const l = Math.hypot(nx, ny, nz) || 1;
    face[t * 3] = nx / l; face[t * 3 + 1] = ny / l; face[t * 3 + 2] = nz / l;
  }
  for (let v = 0; v < V; v++) {
    const l = Math.hypot(normal[v * 3], normal[v * 3 + 1], normal[v * 3 + 2]) || 1;
    normal[v * 3] /= l; normal[v * 3 + 1] /= l; normal[v * 3 + 2] /= l;
  }
  return { normal, face };
}

// Calculates a watertight, silhouette-faithful far body DIRECTLY from the actual 3D hair/beard strand mesh using
// the canonical continuum voxel-wrap + marching-tetrahedra + Taubin smoothing + fold-safe strand-surface shrink fit
// + half-edge collapse chain + ray-cast optical moments (zero hand-made spheres or ellipsoids!).
function bakeCalculatedHairFar(mesh, spec, toStrand) {
  const isBeard = spec.slot === 'beard';
  const position = Float32Array.from(mesh.position);
  const index = Uint32Array.from(mesh.index);
  const srcT = index.length / 3;
  const allSrcTris = Array.from({ length: srcT }, (_, t) => t);

  // Physical hair-scale voxel resolution: fine enough to capture ponytails, chignon buns, crown braids, parted
  // shoulder waves, open tonsure rings, moustaches, barbas, and sea-beards without ever bridging across faces/mouths.
  let h = 0.0042, close = 0.0042, least = 16, base = 1100;
  if (spec.id === 'moustache') {
    h = 0.0020; close = 0.0020; least = 8; base = 300;
  } else if (spec.id === 'iberian-barba') {
    h = 0.0026; close = 0.0026; least = 10; base = 480;
  } else if (spec.id === 'sea-beard') {
    h = 0.0030; close = 0.0030; least = 10; base = 560;
  }

  const wrapped = voxelPieces(
    position,
    index,
    [{ name: spec.id, triangles: allSrcTris, close }],
    { h, least, smooth: 6, base, fold: () => 0.35 },
  );

  // Fold-safe strand-envelope shrink fit: pulls each vertex back toward its nearest point on the real 3D strand mesh
  // so voxel dilation (+1 cell thickness) never puffs the far silhouette outward past the actual strands.
  const basePos = wrapped.position;
  const baseIdx = wrapped.index;
  const V = basePos.length / 3;
  const T = baseIdx.length / 3;
  const beforeNorm = computeFarNormals(basePos, baseIdx);
  const fitted = Float32Array.from(basePos);
  for (let v = 0; v < V; v++) {
    const px = basePos[v * 3], py = basePos[v * 3 + 1], pz = basePos[v * 3 + 2];
    const st = toStrand(px, py, pz);
    if (st < 0) continue;
    const s = closest[1], u = closest[2], r = 1 - s - u;
    const ia = index[st * 3] * 3, ib = index[st * 3 + 1] * 3, ic = index[st * 3 + 2] * 3;
    const qx = r * position[ia] + s * position[ib] + u * position[ic];
    const qy = r * position[ia + 1] + s * position[ib + 1] + u * position[ic + 1];
    const qz = r * position[ia + 2] + s * position[ib + 2] + u * position[ic + 2];
    const d = Math.sqrt(closest[0]);
    if (d > 0.0005) {
      const pull = Math.min(0.72, Math.max(0, (d - 0.0008) / d) * 0.85);
      fitted[v * 3] = px + (qx - px) * pull;
      fitted[v * 3 + 1] = py + (qy - py) * pull;
      fitted[v * 3 + 2] = pz + (qz - pz) * pull;
    }
  }
  // Undo pull on any vertex whose adjacent triangle turns or folds (matching snapWrap's fold-safety contract).
  for (let round = 0; round < 6; round++) {
    const now = computeFarNormals(fitted, baseIdx).face;
    let undone = 0;
    for (let t = 0; t < T; t++) {
      const dotF = now[t * 3] * beforeNorm.face[t * 3] + now[t * 3 + 1] * beforeNorm.face[t * 3 + 1] + now[t * 3 + 2] * beforeNorm.face[t * 3 + 2];
      if (dotF > 0.25) continue;
      for (let k = 0; k < 3; k++) {
        const v = baseIdx[t * 3 + k];
        if (fitted[v * 3] !== basePos[v * 3] || fitted[v * 3 + 1] !== basePos[v * 3 + 1] || fitted[v * 3 + 2] !== basePos[v * 3 + 2]) {
          fitted.set(basePos.subarray(v * 3, v * 3 + 3), v * 3);
          undone++;
        }
      }
    }
    if (!undone) break;
  }

  const { normal: farNormal } = computeFarNormals(fitted, baseIdx);
  const allBase = Array.from({ length: T }, (_, t) => t);

  // Measure outward/inward Hausdorff distance between the calculated far mesh and the real 3D hair strands.
  let outward = 0;
  for (let v = 0; v < V; v++) {
    toStrand(fitted[v * 3], fitted[v * 3 + 1], fitted[v * 3 + 2]);
    outward = Math.max(outward, Math.sqrt(closest[0]));
  }
  const farGrid = triangleGrid(fitted, baseIdx, Math.max(h * 4, 0.02));
  let inward = 0;
  const srcStride = Math.max(1, Math.floor((position.length / 3) / 4000));
  for (let v = 0; v < position.length / 3; v += srcStride) {
    farGrid(position[v * 3], position[v * 3 + 1], position[v * 3 + 2]);
    inward = Math.max(inward, Math.sqrt(closest[0]));
  }
  const baseError = Math.max(outward, inward);

  // Continuous half-edge collapse chain down to a closed 6-triangle core (handles any genus & multi-shell grooms).
  const chain = collapseChain(fitted, baseIdx, 6);
  const S = chain.steps.length;
  let depth = 0;
  for (let v = 0; v < V; v++) {
    let d = 0;
    for (let w = v; chain.dieStep[w] >= 0; w = chain.target[w]) d++;
    depth = Math.max(depth, d);
  }
  if (depth > CONTINUUM_HOPS) throw Error(`${spec.id}: far-body collapse depth ${depth} exceeds GPU limit ${CONTINUUM_HOPS}`);

  // Measure geometric error along the progressive collapse chain.
  const baseFans = Array.from({ length: V }, () => []);
  allBase.forEach((t) => { for (let k = 0; k < 3; k++) baseFans[baseIdx[t * 3 + k]].push(t); });
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < V; v++) for (let k = 0; k < 3; k++) {
    low[k] = Math.min(low[k], fitted[v * 3 + k]);
    high[k] = Math.max(high[k], fitted[v * 3 + k]);
  }
  const span = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2], 1e-3);
  const margin = span * 0.15;
  const frame = { low: low.map((v) => v - margin), size: span + 2 * margin, cells: 128 };
  const baseOutline = outline(fitted, farNormal, baseIdx, allBase, 0, frame);

  const nearTriDist = (px, py, pz, list, corners) => {
    let best = Infinity;
    for (const t of list) {
      const a = corners[t * 3] * 3, b = corners[t * 3 + 1] * 3, c = corners[t * 3 + 2] * 3;
      closestOnTriangle(px, py, pz, fitted[a], fitted[a + 1], fitted[a + 2], fitted[b], fitted[b + 1], fitted[b + 2], fitted[c], fitted[c + 1], fitted[c + 2]);
      if (closest[0] < best) best = closest[0];
    }
    return Math.sqrt(best);
  };
  const measured = new Map(), sampled = new Set([0, S]);
  for (let s = 0; s <= S; s += 8) sampled.add(s);
  for (let s = Math.max(0, S - 32); s <= S; s++) sampled.add(s);
  const stepCorners = new Uint32Array(T * 3);
  for (const s of [...sampled].sort((p, q) => p - q)) {
    const living = allBase.filter((t) => chain.death[t] < 0 || chain.death[t] > s);
    for (const t of living) for (let k = 0; k < 3; k++) stepCorners[t * 3 + k] = ancestor(chain, baseIdx[t * 3 + k], s);
    const fans = new Map();
    for (const t of living) for (let k = 0; k < 3; k++) {
      const a = stepCorners[t * 3 + k];
      if (!fans.has(a)) fans.set(a, []);
      fans.get(a).push(t);
    }
    let error = 0;
    for (let v = 0; v < V; v++) {
      const list = fans.get(ancestor(chain, v, s));
      if (list) error = Math.max(error, nearTriDist(fitted[v * 3], fitted[v * 3 + 1], fitted[v * 3 + 2], list, stepCorners));
    }
    const members = new Map();
    for (let v = 0; v < V; v++) {
      const a = ancestor(chain, v, s);
      if (!members.has(a)) members.set(a, []);
      members.get(a).push(v);
    }
    for (const t of living) {
      const a = stepCorners[t * 3], b = stepCorners[t * 3 + 1], c = stepCorners[t * 3 + 2];
      const candidates = new Set();
      for (const corner of [a, b, c]) for (const m of members.get(corner) ?? []) for (const u of baseFans[m]) candidates.add(u);
      error = Math.max(error, nearTriDist(
        (fitted[a * 3] + fitted[b * 3] + fitted[c * 3]) / 3,
        (fitted[a * 3 + 1] + fitted[b * 3 + 1] + fitted[c * 3 + 1]) / 3,
        (fitted[a * 3 + 2] + fitted[b * 3 + 2] + fitted[c * 3 + 2]) / 3,
        [...candidates],
        baseIdx,
      ));
    }
    measured.set(s, baseError + error);
  }
  const keys = [...measured.keys()].sort((p, q) => p - q);
  const errors = new Float32Array(S + 1);
  for (let i = 0; i < keys.length; i++) {
    const s0 = keys[i], s1 = keys[Math.min(i + 1, keys.length - 1)];
    const e0 = measured.get(s0), e1 = measured.get(s1);
    for (let s = s0; s <= s1; s++) {
      const f = s1 > s0 ? (s - s0) / (s1 - s0) : 0;
      errors[s] = e0 + (e1 - e0) * f;
    }
  }
  for (let s = 1; s <= S; s++) errors[s] = Math.max(errors[s], errors[s - 1] * (1 + 4e-6) + 1e-7);

  // Order far triangles latest-death-first so living triangles at step `s` are always a prefix.
  const order = allBase.slice().sort((p, q) => (chain.death[q] < 0 ? Infinity : chain.death[q]) - (chain.death[p] < 0 ? Infinity : chain.death[p]));
  const steps = new Uint32Array((S + 1) * CONTINUUM_STEP_WORDS);
  const stepFloats = new Float32Array(steps.buffer);
  const dying = new Int32Array(S + 2);
  for (let t = 0; t < T; t++) if (chain.death[t] >= 0) dying[chain.death[t]]++;
  for (let s = 0, alive = T; s <= S; s++) {
    alive -= dying[s];
    steps[s * CONTINUUM_STEP_WORDS] = alive;
    stepFloats[s * CONTINUUM_STEP_WORDS + 1] = errors[s];
    stepFloats[s * CONTINUUM_STEP_WORDS + 2] = 0; // Zero outward inflation so far hair stays flush on head/jaw
  }

  // Splat dimensions measured directly from the calculated far silhouette outline.
  const top = high[1], floor = low[1], ry = Math.max((top - floor) / 2, 0.03);
  const cellArea = (frame.size / frame.cells) ** 2;
  const cellsAbove = (baseOutline[0].covered + baseOutline[1].covered) / 2;
  const area = cellsAbove * cellArea;
  const splat = {
    centre: [(low[0] + high[0]) / 2, (top + floor) / 2, (low[2] + high[2]) / 2].map((v) => +v.toFixed(4)),
    ry: +ry.toFixed(4),
    rx: +Math.max(area / (Math.PI * ry), 0.03).toFixed(4),
  };

  // Ray-cast true optical moments from the calculated far surface against the real 3D strand triangles.
  const srcVertices = new Float32Array(srcT * 24);
  for (let t = 0; t < srcT; t++) {
    for (let k = 0; k < 3; k++) {
      const v = index[t * 3 + k], at = (t * 3 + k) * 8;
      srcVertices[at] = position[v * 3]; srcVertices[at + 1] = position[v * 3 + 1]; srcVertices[at + 2] = position[v * 3 + 2];
      srcVertices[at + 3] = mesh.normal[v * 3]; srcVertices[at + 4] = mesh.normal[v * 3 + 1]; srcVertices[at + 5] = mesh.normal[v * 3 + 2];
    }
  }
  const optics = continuumFarOptics({ position: fitted, normal: farNormal, index: baseIdx, chain }, { vertices: srcVertices, triangles: srcT });

  const stats = {
    cell: +h.toFixed(4),
    cells: wrapped.pieces[0]?.voxels.dims ?? [0, 0, 0],
    wellComposedCells: 0,
    wrapTriangles: wrapped.pieces[0]?.surface ?? T,
    baseTriangles: T,
    baseVertices: V,
    baseError: +baseError.toFixed(4),
    outward: +outward.toFixed(4),
    inward: +inward.toFixed(4),
    simplifyError: 0,
    steps: S,
    coreTriangles: steps[S * CONTINUUM_STEP_WORDS],
    depth,
    errorRange: [+errors[0].toFixed(4), +errors[S].toFixed(4)],
    inflateMax: 0,
    parts: wrapped.pieces[0]?.count ?? 1,
    genus: wrapped.pieces[0]?.genus ?? 0,
  };

  return {
    position: fitted,
    normal: farNormal,
    index: baseIdx,
    order,
    chain,
    steps,
    optics,
    farFirst: 0,
    splat,
    rides: wrapped.rides,
    stats,
    isBeard,
  };
}

await MeshoptSimplifier.ready;
const started = Date.now();
const maleRef = loadReferenceHead('sailor-male');
const femaleRef = loadReferenceHead('villager-female');

const packedBodies = [];
const typeSummaries = [];

for (const spec of HAIR_CONTINUUM_TYPES) {
  const t0 = Date.now();
  const ref = spec.sex === 'female' ? femaleRef : maleRef;
  const mesh = spec.slot === 'beard'
    ? buildBeardGroom(ref, spec.id, 15500 + spec.index * 977)
    : buildScalpGroom(ref, spec.id, 15500 + spec.index * 977);

  const count = mesh.position.length / 3;
  const position = Float32Array.from(mesh.position);
  const normal = Float32Array.from(mesh.normal);
  const index = Uint32Array.from(mesh.index);
  const part = Uint32Array.from(mesh.part);
  // Kind holds 2 floats per vertex for cluster attribute simplification (along & lockTone).
  const kind = new Float32Array(count * 2);
  for (let v = 0; v < count; v++) {
    kind[v * 2] = (mesh.high[v] & 255) / 255;
    kind[v * 2 + 1] = ((mesh.word[v] >>> 16) & 255) / 255;
  }

  const welded = { position, normal, kind, part, index, count, corner: null };
  const toStrand = triangleGrid(position, index, 0.015);
  const clusters = await bakeClusters(welded, { uv: welded.kind });
  const farBody = bakeCalculatedHairFar(mesh, spec, toStrand);
  const rootTriangles = continuumRootTriangles(clusters);
  const V = farBody.position.length / 3;
  const T = farBody.index.length / 3;

  // Hand off from dense 3D strand clusters to the calculated voxel-wrapped far hair/beard mesh at farFirst = 0
  // (full silhouette fidelity, zero jump to a coarse cap or ellipsoid blob).
  farBody.farFirst = 0;
  const stepN = farBody.steps.length / CONTINUUM_STEP_WORDS;
  if (stepN > 0) {
    const stepFloats = new Float32Array(farBody.steps.buffer, farBody.steps.byteOffset, farBody.steps.length);
    const eLo = spec.slot === 'beard' ? HAIR_FAR_HANDOFF_BEARD_M : HAIR_FAR_HANDOFF_SCALP_M;
    const eHi = Math.max(0.20, stepFloats[(stepN - 1) * CONTINUUM_STEP_WORDS + 1]);
    const origLo = stepFloats[1];
    const origSpan = Math.max(stepFloats[(stepN - 1) * CONTINUUM_STEP_WORDS + 1] - origLo, 1e-6);
    for (let s = 0; s < stepN; s++) {
      const u = stepN > 1 ? Math.max(s / (stepN - 1), (stepFloats[s * CONTINUUM_STEP_WORDS + 1] - origLo) / origSpan) : 0;
      let nextErr = eLo + (eHi - eLo) * (u * u);
      if (s > 0) nextErr = Math.max(nextErr, stepFloats[(s - 1) * CONTINUUM_STEP_WORDS + 1] * (1 + 4e-6) + 1e-7);
      stepFloats[s * CONTINUUM_STEP_WORDS + 1] = nextErr;
      stepFloats[s * CONTINUUM_STEP_WORDS + 2] = 0;
    }
  }
  farBody.stats.rootTriangles = rootTriangles;
  farBody.stats.farFirst = 0;
  farBody.stats.farFirstTriangles = T;
  farBody.stats.handoffError = +(spec.slot === 'beard' ? HAIR_FAR_HANDOFF_BEARD_M : HAIR_FAR_HANDOFF_SCALP_M).toFixed(4);

  // Assign exact nearest-strand skin weights and damped cantilever wind to every calculated far vertex.
  const farSkin = new Array(V), farWind = new Uint32Array(V);
  for (let i = 0; i < V; i++) {
    const px = farBody.position[i * 3], py = farBody.position[i * 3 + 1], pz = farBody.position[i * 3 + 2];
    const st = toStrand(px, py, pz);
    const w = [1 - closest[1] - closest[2], closest[1], closest[2]];
    const nearV = st >= 0 ? index[st * 3 + w.indexOf(Math.max(...w))] : farBody.rides[i];
    farSkin[i] = mesh.skin[nearV];
    const rawWind = mesh.wind[nearV];
    const rawFlex = (rawWind & 65535) / 65535;
    const phase = (rawWind >>> 16) / 65535;
    const hangShare = spec.slot === 'beard' ? 0.15 : Math.max(0, Math.min(1, (ref.crownY - 0.14 - py) / 0.14));
    const cappedFlex = rawFlex * hangShare * 0.20;
    farWind[i] = cappedFlex > 0.002 ? packWind(cappedFlex, phase) : 0;
  }

  // Assign per-triangle flow word (octahedral strand tangent + lockTone + real root-to-tip `along`) from each far
  // triangle's centroid so EVERY far triangle (0..T-1) matches the real 3D strand shading seamlessly across handoff.
  const farTriWords = new Uint32Array(T);
  const neutralFarWord = (packTangentToneSeed([0, -1, 0], 0.5, 0.5) & 0x00ffffff) | (160 << 24);
  for (let t = 0; t < T; t++) {
    const ia = farBody.index[t * 3] * 3, ib = farBody.index[t * 3 + 1] * 3, ic = farBody.index[t * 3 + 2] * 3;
    const cx = (farBody.position[ia] + farBody.position[ib] + farBody.position[ic]) / 3;
    const cy = (farBody.position[ia + 1] + farBody.position[ib + 1] + farBody.position[ic + 1]) / 3;
    const cz = (farBody.position[ia + 2] + farBody.position[ib + 2] + farBody.position[ic + 2]) / 3;
    const st = toStrand(cx, cy, cz);
    if (st < 0) {
      farTriWords[t] = neutralFarWord >>> 0;
    } else {
      const w = [1 - closest[1] - closest[2], closest[1], closest[2]];
      const nearV = index[st * 3 + w.indexOf(Math.max(...w))];
      const along8 = mesh.high[nearV] & 255;
      // Bits 0..15: octahedral tangent; bits 16..23: lockTone; bits 24..31: real strand `along`.
      farTriWords[t] = ((mesh.word[nearV] & 0x00ffffff) | (along8 << 24)) >>> 0;
    }
  }

  const body = packContinuumBody({
    triangles: index.length / 3,
    vertex: (v) => ({ high: mesh.high[v], word: mesh.word[v] }),
    farWord: (t) => farTriWords[t],
    streams: {
      skin: (v) => mesh.skin[v],
      wind: (v) => [mesh.wind[v]],
    },
    farStreams: {
      skin: (i) => farSkin[i],
      wind: (i) => [farWind[i]],
    },
  }, { welded, clusters, far: farBody });

  packedBodies.push(body.words);
  typeSummaries.push({
    index: spec.index,
    id: spec.id,
    sex: spec.sex,
    slot: spec.slot,
    vertices: count,
    triangles: index.length / 3,
    clusters: {
      count: clusters.count,
      levels: clusters.levels,
      roots: clusters.roots,
      finestTriangles: clusters.finestTriangles,
      rootError: +clusters.rootError.toFixed(4),
    },
    chain: farBody.stats,
    splat: {
      centre: farBody.splat.centre.map((v) => +v.toFixed(4)),
      rx: +farBody.splat.rx.toFixed(4),
      ry: +farBody.splat.ry.toFixed(4),
    },
  });
  console.log(`  [${spec.index}] ${spec.id.padEnd(18)} ${String(index.length / 3).padStart(6)} tris · ${String(clusters.count).padStart(4)} clusters (${clusters.levels} lv) · calc far ${farBody.stats.baseTriangles}→${farBody.stats.coreTriangles} (out ${(farBody.stats.outward * 1000).toFixed(1)}mm, in ${(farBody.stats.inward * 1000).toFixed(1)}mm, g=${farBody.stats.genus}) · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

const atlas = checkContinuumAtlas(reanchorHairContinuumFarSteps(assembleContinuumAtlas(packedBodies)), 'hair continuum');
const rawBytes = Buffer.from(atlas.buffer, atlas.byteOffset, atlas.byteLength);
const gzBytes = zlib.gzipSync(rawBytes, { level: 9 });
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'atlas.bin.gz'), gzBytes);

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const manifest = {
  format: HAIR_CONTINUUM_FORMAT,
  version: HAIR_CONTINUUM_VERSION,
  generator: 'scripts/prepare-hair-continuum.mjs',
  atlas: {
    words: atlas.length,
    headerWords: CONTINUUM_HEADER_WORDS,
    bytes: rawBytes.length,
    sha256: sha(rawBytes),
    gzip: { file: 'atlas.bin.gz', bytes: gzBytes.length, sha256: sha(gzBytes) },
  },
  types: typeSummaries,
};
validateHairContinuumManifest(manifest);
fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 1)}\n`);
console.log(`hair continuum baked: ${HAIR_CONTINUUM_TYPES.length} grooms, ${(rawBytes.length / 1048576).toFixed(2)} MiB raw (${(gzBytes.length / 1048576).toFixed(2)} MiB gz) in ${((Date.now() - started) / 1000).toFixed(1)}s`);
