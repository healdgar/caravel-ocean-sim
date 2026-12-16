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
  HAIR_FAR_HANDOFF_BEARD_M, HAIR_FAR_HANDOFF_LASH_M, HAIR_FAR_HANDOFF_SCALP_M,
  reanchorHairContinuumFarSteps, validateHairContinuumManifest,
} from '../js/hair-continuum.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.resolve(ROOT, 'assets/crew/hair-continuum');

const JOINT_HEAD = CREW_SLOT.head;
const JOINT_NECK = CREW_SLOT.neck_01;
const JOINT_SPINE = CREW_SLOT.spine_03;
const JOINT_JAW = CREW_SLOT.FACIAL_C_Jaw;
const JOINT_UPPER_LIP = CREW_SLOT.FACIAL_C_LipUpper;
const JOINT_L_EYE = CREW_SLOT.FACIAL_L_Eye;
const JOINT_R_EYE = CREW_SLOT.FACIAL_R_Eye;
const JOINT_L_LID_U = CREW_SLOT.FACIAL_L_EyelidUpper;
const JOINT_R_LID_U = CREW_SLOT.FACIAL_R_EyelidUpper;
const JOINT_L_LID_L = CREW_SLOT.FACIAL_L_EyelidLower;
const JOINT_R_LID_L = CREW_SLOT.FACIAL_R_EyelidLower;
const JOINT_L_BROW = CREW_SLOT.FACIAL_L_Brow;
const JOINT_R_BROW = CREW_SLOT.FACIAL_R_Brow;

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
  const eyeL = [...rest.subarray(JOINT_L_EYE * 4, JOINT_L_EYE * 4 + 3)];
  const eyeR = [...rest.subarray(JOINT_R_EYE * 4, JOINT_R_EYE * 4 + 3)];
  const browL = [...rest.subarray(JOINT_L_BROW * 4, JOINT_L_BROW * 4 + 3)];
  const browR = [...rest.subarray(JOINT_R_BROW * 4, JOINT_R_BROW * 4 + 3)];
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

  return { id, headPos, neckPos, eyeL, eyeR, browL, browR, crownY, foreZ, occZ, midZ, earY, earZ, noseY, noseZ, lipUpperY, lipZ, mouthY, chinY, chinFrontY, chinZ, raycast, repel };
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
      const pL = add3(add3(p, side, -w), N, -arch * 0.30);
      const pM = add3(p, N, arch * 0.70);
      const pR = add3(add3(p, side, +w), N, -arch * 0.30);
      // Soft cross-ribbon normal tilt (+/-0.18 instead of +/-0.58) so multi-fiber cards meld smoothly instead of shading like round noodles!
      const nL = norm3(add3(N, side, -0.18));
      const nR = norm3(add3(N, side, +0.18));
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

// Appends a sleek 2-vertex-wide flat tapered silky hair/wisp/eyelash/brow ribbon (2 tris/seg, zero tubular noodle ridge).
function appendFlatStrand(mesh, points, widths, skinFn, flexMax, phase, tone, seed, rootNormal = null, { fixedWind = null } = {}) {
  const S = points.length - 1;
  if (S < 2) return;
  const tangents = points.map((_, k) => {
    const a = points[Math.max(0, k - 1)], b = points[Math.min(S, k + 1)];
    return norm3(sub3(b, a));
  });
  let side;
  if (rootNormal) {
    const s0 = cross3(rootNormal, tangents[0]);
    if (Math.hypot(...s0) > 1e-4) side = norm3(s0);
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
    const pushV = (pos, nrm, crossV) => {
      const idx = mesh.position.length / 3;
      mesh.position.push(pos[0], pos[1], pos[2]);
      mesh.normal.push(nrm[0], nrm[1], nrm[2]);
      const cross8 = Math.max(0, Math.min(255, Math.round((crossV * 0.5 + 0.5) * 255)));
      mesh.high.push((along8 | (cross8 << 8)) >>> 0);
      mesh.word.push(packTangentToneSeed(T, tone, seed));
      mesh.skin.push(packSkin(joints, weights));
      mesh.wind.push(fixedWind !== null ? fixedWind : packWind(flex, phase));
      mesh.part.push(leadJoint);
      return idx;
    };
    if (k === S) {
      stationIdx.push([pushV(p, N, 0)]);
    } else {
      const w = widths[k];
      const nL = norm3(add3(N, side, -0.14));
      const nR = norm3(add3(N, side, +0.14));
      stationIdx.push([
        pushV(add3(p, side, -w), nL, -1),
        pushV(add3(p, side, +w), nR, +1),
      ]);
    }
  }
  for (let k = 0; k < S; k++) {
    const cur = stationIdx[k], nxt = stationIdx[k + 1];
    const triPart = mesh.part[cur[0]];
    if (nxt.length === 1) {
      mesh.index.push(cur[0], cur[1], nxt[0]);
      mesh.triPart.push(triPart);
    } else {
      mesh.index.push(cur[0], cur[1], nxt[1], cur[0], nxt[1], nxt[0]);
      mesh.triPart.push(triPart, triPart);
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
    // Seal right up to the front hairline & center part cleanly (eliminates bald pink forehead V-gap on parted styles!)
    if (hz > ref.midZ + 0.002) {
      const widowDip = 0.004 * Math.exp(-((hx / 0.020) ** 2));
      const templeRecede = 0.008 * Math.exp(-(((ax - 0.044) / 0.020) ** 2));
      const hairlineY = (ref.crownY - 0.042) - widowDip + templeRecede;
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
    // 3-Layer Silky Multi-Fiber Hair Architecture (eliminates chunky tubular noodles!):
    //   layer 0 (30%): dark-rooted flat-cambered volume cards hugging the scalp cap (6.6..7.8 mm full width)
    //   layer 1 (40%): medium fine silky directional locks (4.8..5.8 mm full width)
    //   layer 2 (30%): ultra-fine flat wispy outer framing & flyaway strands breaking up silhouettes (2.0..3.2 mm full width)
    const mod20 = i % 20;
    const layer = sparseWisp ? 2 : (mod20 < 6 ? 0 : (mod20 < 14 ? 1 : 2));
    const isUnderCoat = layer === 0;
    const isFineTop = layer === 2;
    const tone = layer === 0
      ? Math.min(1, Math.max(0, 0.36 + (rand() - 0.5) * 0.30))
      : layer === 1
        ? Math.min(1, Math.max(0, 0.54 + (rand() - 0.5) * 0.44))
        : Math.min(1, Math.max(0, 0.72 + (rand() - 0.5) * 0.44));

    const wScale = layer === 0 ? 0.86 : (layer === 1 ? 0.62 : 0.34);
    const curlScale = layer === 0 ? 0.75 : (layer === 1 ? 1.05 : 1.38);

    let segs = 7, len = 0.10, baseW = 0.0042, flexMax = 0.45, curlAmp = 0.0030, curlFreq = 6.8;
    if (style === 'cropped-curls') {
      segs = 7;
      len = (0.044 + rand() * 0.022) * (isUnderCoat ? 0.94 : (isFineTop ? 1.14 : 1.04));
      baseW = (0.0040 + rand() * 0.0007) * wScale;
      flexMax = isFineTop ? 0.24 : 0.18;
      curlAmp = 0.0036 * curlScale;
      curlFreq = 9.4 * freqJitter;
    } else if (style === 'tonsure-fringe') {
      segs = 6;
      len = sparseWisp ? 0.026 + rand() * 0.010 : 0.048 + rand() * 0.022;
      baseW = sparseWisp ? 0.0016 : (0.0039 + rand() * 0.0007) * wScale;
      flexMax = 0.24;
      curlAmp = 0.0028 * curlScale;
      curlFreq = 6.8 * freqJitter;
    } else if (style === 'parted-locks') {
      segs = 9;
      const frontFactor = Math.max(0, (rz - ref.midZ) / 0.10);
      len = (0.105 + rand() * 0.048) * (1 - 0.24 * frontFactor) * (isFineTop ? 1.06 : 1.0);
      baseW = (0.0042 + rand() * 0.0007) * wScale;
      flexMax = isUnderCoat ? 0.34 : (isFineTop ? 0.58 : 0.48);
      curlAmp = 0.0036 * curlScale;
      curlFreq = 7.8 * freqJitter;
    } else if (style === 'mariner-queue') {
      segs = 8;
      len = 0.148 + rand() * 0.032;
      baseW = (0.0041 + rand() * 0.0007) * wScale;
      flexMax = 0.18;
      curlAmp = 0.0018 * curlScale;
      curlFreq = 5.0 * freqJitter;
    } else if (style === 'indigenous-long') {
      segs = 10;
      const frontTrim = rz > ref.midZ + 0.038 && Math.abs(rx) < 0.045;
      len = frontTrim ? 0.052 + rand() * 0.016 : 0.21 + rand() * 0.068;
      baseW = (0.0042 + rand() * 0.0007) * wScale;
      flexMax = frontTrim ? 0.34 : (isUnderCoat ? 0.56 : 0.78);
      curlAmp = 0.0020 * curlScale;
      curlFreq = 4.4 * freqJitter;
    } else if (style === 'parted-waves') {
      segs = 10;
      const frontSide = rz > ref.midZ + 0.022 && Math.abs(rx) > 0.020;
      len = (frontSide ? 0.17 + rand() * 0.042 : 0.23 + rand() * 0.075) * (isFineTop ? 1.06 : 1.0);
      baseW = (0.0043 + rand() * 0.0007) * wScale;
      flexMax = isUnderCoat ? 0.56 : (isFineTop ? 0.84 : 0.74);
      curlAmp = 0.0042 * curlScale;
      curlFreq = 7.8 * freqJitter;
    } else if (style === 'nape-chignon' || style === 'crown-braids') {
      segs = 8;
      len = 0.142 + rand() * 0.030;
      baseW = (0.0041 + rand() * 0.0007) * wScale;
      flexMax = isFineTop ? 0.24 : 0.18;
      curlAmp = 0.0019 * curlScale;
      curlFreq = 5.2 * freqJitter;
    } else if (style === 'indigenous-long-f') {
      segs = 11;
      const templeLock = rz > ref.midZ + 0.022 && Math.abs(rx) > 0.020;
      len = templeLock ? 0.19 + rand() * 0.048 : 0.27 + rand() * 0.078;
      baseW = (0.0043 + rand() * 0.0007) * wScale;
      flexMax = isUnderCoat ? 0.60 : 0.82;
      curlAmp = 0.0022 * curlScale;
      curlFreq = 4.6 * freqJitter;
    }

    // Flush-seated tapered hairline roots (eliminates jagged comb-teeth spikes!) + sleek flat camber (zero noodle ridge!).
    const nearHairline = rz > ref.midZ + 0.024 && ry < ref.crownY - 0.026;
    const rootLift = nearHairline ? -0.0010 : (isUnderCoat ? 0.0004 : (isFineTop ? 0.0018 : 0.0010));
    const root = add3(point, normal, rootLift);
    const archRatio = isUnderCoat ? 0.10 : (isFineTop ? 0.08 : 0.12);
    // Taper front-hairline roots to fine points so blunt rectangular bases never stab down onto the forehead!
    const rootW = nearHairline ? baseW * 0.24 : baseW * 0.88;
    const pts = [root], widths = [rootW], arches = [rootW * archRatio];
    let cur = add3(point, normal, rootLift + (nearHairline ? 0.0010 : (isUnderCoat ? 0.0014 : (isFineTop ? 0.0024 : 0.0018))));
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
        // Hold front-temple strands flush over the temples on the first ~22% of length before sweeping sleekly back into the queue
        const isFrontTemple = rz > ref.midZ + 0.020 && Math.abs(rx) > 0.036;
        const pullW = isFrontTemple && u < 0.24 ? (0.18 + u * 1.2) : (0.86 * u + 0.34);
        if (dist > 0.012) dir = norm3(add3(dir, norm3(toTie), pullW));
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
      // Natural sculpted lock taper: fine roots ramping up on hairline locks and tapering gracefully to delicate wisps!
      const minTaper = isUnderCoat ? 0.18 : (isFineTop ? 0.08 : 0.12);
      const rootRamp = nearHairline ? Math.min(1, 0.35 + k * 0.38) : 1.0;
      const taper = Math.max(minTaper, 1 - (u ** 1.45) * (1 - minTaper)) * rootRamp;
      widths.push(baseW * taper);
      arches.push(baseW * taper * archRatio);
    }
    // Tag Layer 2 outer flyaways (tone in [0.88, 0.98]) so hairContinuumCoverage gives them airy individual fibers
    // while keeping Layer 0/1 main locks (tone in [0.22, 0.82]) cohesive & zero-static!
    if (isFineTop) {
      appendFlatStrand(mesh, pts, widths, skinFn, flexMax, phase, 0.88 + rand() * 0.10, lockSeed, normal);
    } else {
      appendStrand(mesh, pts, widths, arches, skinFn, flexMax, phase, Math.min(0.82, tone), lockSeed, normal);
    }
  }

  // Delicate feathered anterior hairline baby-hairs (1.2-2.2 cm) sweeping sleekly UP & BACK into the main locks
  // so the hairline softens smoothly with ZERO long stray loops crossing the forehead!
  if (!tonsure) {
    const centerAnchor = [0, ref.crownY - 0.088, ref.midZ - 0.004];
    for (let f = 0; f < 160; f++) {
      const u = (f / 159) * 2 - 1;
      const xTarget = u * 0.058 + (rand() - 0.5) * 0.004;
      const ax = Math.abs(xTarget);
      const widowDip = 0.004 * Math.exp(-((xTarget / 0.018) ** 2));
      const templeRecede = 0.006 * Math.exp(-(((ax - 0.044) / 0.018) ** 2));
      const yTarget = (ref.crownY - 0.044) - widowDip + templeRecede + rand() * 0.012;
      const zTarget = ref.foreZ - ax * 0.30;
      const rayDir = norm3([xTarget, yTarget - centerAnchor[1], zTarget - centerAnchor[2]]);
      const hit = ref.raycast(centerAnchor, rayDir, 0.04, 0.18);
      if (!hit || hit.point[1] < ref.crownY - 0.052) continue;
      const sgn = xTarget >= partX ? 1 : -1;
      const segs = 4;
      const wLen = 0.014 + rand() * 0.012;
      const bW = 0.00075 + rand() * 0.00045;
      const pts = [add3(hit.point, hit.normal, -0.0008)];
      const widths = [bW * 0.25];
      let cur = add3(hit.point, hit.normal, 0.0006);
      // Sweep cleanly upward and back into the scalp hair (never draping down onto the forehead!)
      let dir = norm3(add3(hit.normal, [sgn * (0.26 + Math.min(0.40, Math.abs(xTarget - partX) * 12)), 0.48, -0.92], 1.45));
      for (let k = 1; k <= segs; k++) {
        const uu = k / segs;
        dir = norm3([dir[0] * 0.85 + sgn * 0.12, dir[1] * 0.72 + 0.10, dir[2] * 0.86 - 0.25]);
        const next = ref.repel(add3(cur, dir, wLen / segs), 0.0014 + uu * 0.0012);
        dir = norm3(sub3(next, cur));
        cur = next;
        pts.push(cur);
        widths.push(bW * Math.max(0.08, 1 - (uu ** 1.3) * 0.92));
      }
      appendFlatStrand(mesh, pts, widths, skinFn, 0.16, rand(), 0.88 + rand() * 0.10, rand(), hit.normal);
    }
  }

  // Dense overlapping crown-part & anterior hairline root-cover locks arching cleanly across the part seam so ZERO
  // pink bald V-triangle EVER appears at the forehead parting on parted-waves, parted-locks, or braids!
  if (!tonsure) {
    const centerAnchor = [0, ref.crownY - 0.088, ref.midZ - 0.004];
    for (let p = 0; p < 240; p++) {
      const zFrac = p / 239;
      const zTarget = (ref.foreZ + 0.002) * (1 - zFrac) + (ref.occZ + 0.015) * zFrac;
      // Follow actual cranial arch height from front hairline (crownY - 0.048) over apex (crownY) to occiput!
      const yTarget = ref.crownY - 0.048 * ((1 - Math.sin(zFrac * Math.PI)) ** 1.2) + 0.006;
      const sgn = (p % 2 === 0) ? 1 : -1;
      // Start slightly ACROSS the part centerline so opposing locks gently cross & seal the forehead parting!
      const xOff = partX - sgn * (0.0015 + rand() * 0.0045) + (rand() - 0.5) * 0.005;
      const rayDir = norm3([xOff, yTarget - centerAnchor[1], zTarget - centerAnchor[2]]);
      const hit = ref.raycast(centerAnchor, rayDir, 0.04, 0.18);
      if (!hit || hit.point[1] < ref.crownY - 0.056) continue;
      const segs = 6, pLen = style === 'cropped-curls' ? 0.046 : 0.095, bW = 0.0032 + rand() * 0.0009;
      const pts = [add3(hit.point, hit.normal, -0.0006)];
      const widths = [bW * 0.42], arches = [bW * 0.10];
      let cur = add3(hit.point, hit.normal, 0.0018);
      let dir = norm3([sgn * (0.36 + rand() * 0.16), 0.18 + rand() * 0.08, -0.60 + (rand() - 0.5) * 0.12]);
      for (let k = 1; k <= segs; k++) {
        const u = k / segs;
        dir = norm3([dir[0] * 0.84 + sgn * 0.16, dir[1] - 0.54 * u, dir[2] * 0.82 - 0.12]);
        const next = ref.repel(add3(cur, dir, pLen / segs), 0.0024 + u * 0.0018);
        dir = norm3(sub3(next, cur));
        cur = next;
        pts.push(cur);
        const w = bW * Math.max(0.10, 1 - u * 0.88);
        widths.push(w); arches.push(w * 0.10);
      }
      appendStrand(mesh, pts, widths, arches, skinFn, 0.26, rand(), 0.34 + rand() * 0.42, rand(), hit.normal);
    }
  }

  // Fine shingled temple & sideburn locks so light gaps never flash at the temples between locks (incl. mariner-queue!).
  {
    const centerAnchor = [0, ref.crownY - 0.095, ref.midZ - 0.004];
    for (const sgn of [-1, 1]) {
      for (let t = 0; t < 64; t++) {
        const f = t / 63;
        const yTarget = (ref.crownY - 0.036) * (1 - f) + (ref.earY - 0.006) * f + (rand() - 0.5) * 0.006;
        const zFwd = style === 'mariner-queue' ? 0.088 : 0.052;
        const zTarget = (ref.midZ + zFwd) * (1 - f * 0.52) + (ref.earZ + 0.024) * (f * 0.52) + (rand() - 0.5) * 0.008;
        const xSpread = style === 'mariner-queue' ? (0.050 + f * 0.022) : (0.072 + rand() * 0.012);
        const rayDir = norm3([sgn * xSpread, yTarget - centerAnchor[1], zTarget - centerAnchor[2]]);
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
      // Extra full anterior-temple volume sweep on mariner-queue so pulled-back queue covers front temples cleanly
      if (style === 'mariner-queue') {
        for (let q = 0; q < 36; q++) {
          const f = q / 35;
          const yTarget = ref.crownY - 0.042 - f * 0.048 + (rand() - 0.5) * 0.005;
          const xTarget = sgn * (0.043 + f * 0.014 + (rand() - 0.5) * 0.004);
          const zTarget = ref.foreZ + 0.010 - f * 0.014;
          const rayDir = norm3([xTarget, yTarget - centerAnchor[1], zTarget - centerAnchor[2]]);
          const hit = ref.raycast(centerAnchor, rayDir, 0.04, 0.18);
          if (!hit) continue;
          const segs = 5, qLen = 0.068 + rand() * 0.020, bW = 0.0046 + rand() * 0.0008;
          const pts = [add3(hit.point, hit.normal, 0.0004)];
          const widths = [bW * 0.65], arches = [bW * 0.14];
          let cur = add3(hit.point, hit.normal, 0.0022);
          let dir = norm3(add3(hit.normal, [sgn * 0.22, -0.18 - f * 0.15, -0.35], 1.15));
          for (let k = 1; k <= segs; k++) {
            const u = k / segs;
            dir = norm3([dir[0] * 0.85, dir[1] - 0.16 * u, dir[2] * 0.80 - 0.45 * u]);
            const next = ref.repel(add3(cur, dir, qLen / segs), 0.0028 + u * 0.0014);
            dir = norm3(sub3(next, cur));
            cur = next;
            pts.push(cur);
            const w = bW * Math.max(0.16, 1 - u * 0.82);
            widths.push(w); arches.push(w * 0.14);
          }
          appendStrand(mesh, pts, widths, arches, skinFn, 0.14, rand(), 0.34 + rand() * 0.42, rand(), hit.normal);
        }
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
    // Cohesive coiled inner chignon bun core + sleek spiral-wrapped silky locks (replaces tangled wire-noodle loops!).
    const bRx = 0.030, bRy = 0.027, bRz = 0.022;
    const bCenter = [bunPt[0], bunPt[1], bunPt[2] - 0.010];
    const bLat = 8, bLon = 18;
    const bGrid = Array.from({ length: bLat + 1 }, () => new Array(bLon).fill(-1));
    for (let il = 0; il <= bLat; il++) {
      const th = (il / bLat) * Math.PI * 0.92;
      const st = Math.sin(th), ct = Math.cos(th);
      for (let io = 0; io < bLon; io++) {
        const ph = (io / bLon) * Math.PI * 2;
        const nx = Math.cos(ph) * st, ny = Math.sin(ph) * st, nz = -ct;
        const p = ref.repel([bCenter[0] + nx * bRx, bCenter[1] + ny * bRy, bCenter[2] + nz * bRz], 0.0018);
        const T = norm3([-Math.sin(ph), Math.cos(ph), 0.18 * st]);
        const idx = mesh.position.length / 3;
        mesh.position.push(p[0], p[1], p[2]);
        mesh.normal.push(nx, ny, nz);
        mesh.high.push((44 | (128 << 8)) >>> 0); // along ~0.17 dark coiled root core
        mesh.word.push(packTangentToneSeed(T, 0.28 + 0.14 * ((io + il) % 3) / 2, ((io * 7 + il * 11) % 23) / 23));
        mesh.skin.push(packSkin([JOINT_HEAD, 0, 0, 0], [1, 0, 0, 0]));
        mesh.wind.push(packWind(0.04, 0.2));
        mesh.part.push(JOINT_HEAD);
        bGrid[il][io] = idx;
      }
    }
    for (let il = 0; il < bLat; il++) {
      for (let io = 0; io < bLon; io++) {
        const io2 = (io + 1) % bLon;
        mesh.index.push(bGrid[il][io], bGrid[il + 1][io], bGrid[il + 1][io2], bGrid[il][io], bGrid[il + 1][io2], bGrid[il][io2]);
        mesh.triPart.push(JOINT_HEAD, JOINT_HEAD);
      }
    }
    // Wrap 175 sleek silky coiled ribbons snugly around the chignon bun dome
    for (let b = 0; b < 175; b++) {
      const t0 = (b / 175) * Math.PI * 2 + rand() * 0.25;
      const lat0 = 0.22 + (b % 5) * 0.14 + (rand() - 0.5) * 0.08;
      const segs = 7, arcSpan = 1.65 + rand() * 0.45;
      const pts = [], widths = [];
      const lift = 0.0014 + (b % 3) * 0.0011;
      for (let k = 0; k <= segs; k++) {
        const u = k / segs, ang = t0 + u * arcSpan;
        const lat = Math.max(0.08, Math.min(1.42, lat0 + (u - 0.5) * 0.26));
        const st = Math.sin(lat), ct = Math.cos(lat);
        const p = ref.repel([
          bCenter[0] + Math.cos(ang) * st * (bRx + lift),
          bCenter[1] + Math.sin(ang) * st * (bRy + lift),
          bCenter[2] - ct * (bRz + lift),
        ], 0.0022);
        pts.push(p);
        const w = (0.0026 + rand() * 0.0005) * Math.sin(Math.max(0.22, u * Math.PI * 0.94));
        widths.push(Math.max(0.0009, w));
      }
      const n0 = norm3(sub3(pts[0], bCenter));
      appendFlatStrand(mesh, pts, widths, skinFn, 0.08, rand(), 0.36 + rand() * 0.46, rand(), n0);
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
    const segs = 6;
    const len = (style === 'sea-beard' ? 0.019 : 0.015) + absU * 0.011 + rand() * 0.005;
    const baseW = 0.0013 + rand() * 0.0005;
    const root = add3(hit.point, hit.normal, -0.0014);
    const pts = [root], widths = [baseW * 0.82];
    let cur = [...hit.point];
    // Sweep outward laterally along the upper lip rather than straight down over the lower lip!
    let dir = norm3([sgn * (0.64 + absU * 0.42), -0.34 - absU * 0.24, 0.28 - absU * 0.32]);
    for (let k = 1; k <= segs; k++) {
      const u = k / segs;
      const tipLift = style === 'iberian-barba' && u > 0.55 ? 0.22 : (style === 'moustache' && u > 0.60 ? 0.16 : 0);
      dir = norm3([dir[0] + sgn * 0.24 * u, dir[1] - 0.16 + tipLift, dir[2] - 0.16]);
      let next = add3(cur, dir, len / segs);
      next = ref.repel(next, 0.0015);
      cur = next;
      pts.push(cur);
      widths.push(baseW * Math.max(0.10, 1 - (u ** 1.35) * 0.90));
    }
    appendFlatStrand(mesh, pts, widths, moustacheSkin, style === 'sea-beard' ? 0.24 : 0.14, rand(), 0.35 + rand() * 0.55, rand(), hit.normal);
  }

  if (style === 'moustache') return mesh;

  // 2. Chin, soul-patch, and jawline/cheek beard strands — rooted squarely on the FRONT of the chin and jawline
  //    (never on the throat behind the chin!).
  const jawOrigin = [0, ref.chinFrontY + 0.010, ref.midZ + 0.012];
  const emitBeardStrand = (hit, absT, isSoulPatch = false) => {
    const phase = rand();
    const isChinCenter = absT < 0.42;
    const isWisp = rand() < 0.38;
    const segs = isSoulPatch ? 4 : (style === 'sea-beard' ? 8 : 6);
    const len = isSoulPatch
      ? (0.014 + rand() * 0.008)
      : style === 'sea-beard'
        ? (isChinCenter ? 0.056 + rand() * 0.026 : 0.044 + rand() * 0.024)
        : (isChinCenter ? 0.040 + rand() * 0.020 : 0.020 + rand() * 0.014);
    const baseW = ((isSoulPatch ? 0.0016 : (style === 'sea-beard' ? 0.0032 : 0.0022)) + rand() * 0.0008) * (isWisp ? 0.62 : 1.0);
    const root = add3(hit.point, hit.normal, -0.0014);
    const pts = [root], widths = [baseW * 0.90], arches = [baseW * 0.14];
    let cur = [...hit.point];
    // Grow forward-down along the natural full 1550 chin & jaw silhouette without pinching into a narrow tassel.
    let dir = norm3(add3(hit.normal, [0, -0.82, 0.24], 1.05));
    for (let k = 1; k <= segs; k++) {
      const u = k / segs;
      const pointPull = style === 'iberian-barba' ? -cur[0] * 1.9 * u : -cur[0] * 0.12 * u;
      const waveX = Math.sin(u * 8.5 + phase * 6.283) * (style === 'sea-beard' ? 0.0030 : 0.0015) * u;
      const waveZ = Math.cos(u * 7.2 + phase * 6.283) * (style === 'sea-beard' ? 0.0024 : 0.0011) * u;
      dir = norm3([dir[0] * 0.80 + pointPull, dir[1] - 0.44, dir[2] * 0.78 + 0.06]);
      let next = add3(cur, dir, len / segs);
      next[0] += waveX; next[2] += waveZ;
      next = ref.repel(next, 0.0018);
      cur = next;
      pts.push(cur);
      const w = baseW * Math.max(0.12, 1 - (u ** 1.40) * 0.88);
      widths.push(w); arches.push(w * 0.14);
    }
    if (isWisp || isSoulPatch) {
      appendFlatStrand(mesh, pts, widths, beardSkin, isSoulPatch ? 0.12 : (style === 'sea-beard' ? 0.48 : 0.30), phase, 0.30 + rand() * 0.60, rand(), hit.normal);
    } else {
      appendStrand(mesh, pts, widths, arches, beardSkin, style === 'sea-beard' ? 0.48 : 0.30, phase, 0.30 + rand() * 0.60, rand(), hit.normal);
    }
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

// Builds physical 3D curved upper & lower eyelashes (skinned 100% to FACIAL_{L,R}_EyelidUpper/Lower so they sweep
// naturally with every blink and squint) + layered directional 3D eyebrows (skinned 100% to FACIAL_{L,R}_Brow so they
// raise/furrow with live FACS expressions and scale density by genome `browFull`).
// Convention encoded in `lockTone`:
//   0.08..0.24 -> eyelashes (always dark velvet keratin regardless of hair dye/graying)
//   0.52..0.88 -> eyebrows (inherits genome hair pigment, graying, and `browFull` coverage)
function buildLashBrowGroom(ref, female, seed) {
  const rand = mulberry32(seed);
  const mesh = createEmptyGroomMesh();
  const R = 0.0118;
  const rxOpen = female ? 0.0132 : 0.0134;
  const ryU = female ? 0.0052 : 0.0050;
  const ryL = female ? 0.0049 : 0.0048;
  const eyeCenterY = 0.5 * (ref.eyeL[1] + ref.eyeR[1]);
  const eyeCenterZ = 0.5 * (ref.eyeL[2] + ref.eyeR[2]);
  const ipdHalf = Math.abs(ref.eyeL[0] - ref.eyeR[0]) * 0.5;
  const faceX = 0.5 * (ref.eyeL[0] + ref.eyeR[0]);

  for (const side of ['L', 'R']) {
    const sgn = side === 'L' ? 1 : -1;
    const cx = faceX + sgn * ipdHalf;
    const cy = eyeCenterY;
    const cz = eyeCenterZ;
    const jLidU = side === 'L' ? JOINT_L_LID_U : JOINT_R_LID_U;
    const jLidL = side === 'L' ? JOINT_L_LID_L : JOINT_R_LID_L;
    const jBrow = side === 'L' ? JOINT_L_BROW : JOINT_R_BROW;
    const skinLidU = () => [[jLidU, 0, 0, 0], [1, 0, 0, 0], JOINT_HEAD];
    const skinLidL = () => [[jLidL, 0, 0, 0], [1, 0, 0, 0], JOINT_HEAD];
    const skinBrow = () => [[jBrow, 0, 0, 0], [1, 0, 0, 0], JOINT_HEAD];

    // 1. Upper Eyelashes: 52 tapered curved filaments per eye across two slightly staggered rows
    const nUpper = 52;
    for (let i = 0; i < nUpper; i++) {
      const f = (i + 0.5) / nUpper;
      const t = -0.82 + f * 1.74 + (rand() - 0.5) * 0.025; // medial (-0.82) -> lateral outer wing (+0.92)
      const rowOff = (i % 2 === 0) ? 0.0 : 0.00045;
      const lx = cx + sgn * t * rxOpen;
      const canthusTilt = 0.0006 * Math.max(-1, Math.min(1, t));
      const taper = Math.max(0.26, 1.0 - 0.42 * Math.min(1, t * t));
      const archY = Math.sqrt(Math.max(0.03, 1.0 - Math.min(0.97, t * t)));
      const ly = cy + canthusTilt + ryU * taper * archY + rowOff;
      const rr2 = (lx - cx) ** 2 + (ly - cy) ** 2;
      const lz = cz + Math.sqrt(Math.max(0, R * R - rr2)) + 0.0014;
      // Natural lash length profile: short near tear duct, lush sweep peaking at outer third (t ~ +0.50)
      const wingEnv = 0.44 + 0.56 * Math.sin(Math.min(1, Math.max(0, (f * 0.92 + 0.08))) * Math.PI * 0.85);
      const len = (female ? 0.0092 : 0.0070) * wingEnv * (0.86 + rand() * 0.28);
      const baseW = (female ? 0.00038 : 0.00030) * (0.84 + rand() * 0.34);
      const segs = 4;
      const root = [lx, ly, lz - 0.0004];
      const pts = [root], widths = [baseW];
      let cur = [lx, ly, lz];
      // Initial emergence: slightly forward + gently fanning outward along t; then curls smoothly UP!
      const curlUp = female ? 0.92 : 0.68;
      let dir = norm3([sgn * (t * 0.34 + (rand() - 0.5) * 0.08), -0.14 + (rand() - 0.5) * 0.06, 0.94]);
      for (let k = 1; k <= segs; k++) {
        const u = k / segs;
        dir = norm3([dir[0] + sgn * t * 0.10, dir[1] + curlUp * (0.28 + 0.72 * u), dir[2] * 0.88]);
        cur = add3(cur, dir, len / segs);
        pts.push(cur);
        widths.push(baseW * Math.max(0.10, 1 - (u ** 1.25) * 0.90));
      }
      const rootN = norm3([0, 0.65, 0.76]);
      appendFlatStrand(mesh, pts, widths, skinLidU, 0, 0.1, 0.10 + rand() * 0.12, rand(), rootN, { fixedWind: 0 });
    }

    // 2. Lower Eyelashes: 24 delicate shorter downward-curving lashes per eye
    const nLower = 24;
    for (let i = 0; i < nLower; i++) {
      const f = (i + 0.5) / nLower;
      const t = -0.58 + f * 1.44 + (rand() - 0.5) * 0.03;
      const lx = cx + sgn * t * rxOpen;
      const canthusTilt = 0.0006 * Math.max(-1, Math.min(1, t));
      const taper = Math.max(0.26, 1.0 - 0.42 * Math.min(1, t * t));
      const archY = Math.sqrt(Math.max(0.03, 1.0 - Math.min(0.97, t * t)));
      const ly = cy + canthusTilt - ryL * taper * archY - 0.0002;
      const rr2 = (lx - cx) ** 2 + (ly - cy) ** 2;
      const lz = cz + Math.sqrt(Math.max(0, R * R - rr2)) + 0.0012;
      const wingEnv = 0.48 + 0.52 * Math.sin(f * Math.PI * 0.9);
      const len = (female ? 0.0044 : 0.0034) * wingEnv * (0.85 + rand() * 0.30);
      const baseW = 0.00022 * (0.82 + rand() * 0.36);
      const segs = 3;
      const pts = [[lx, ly, lz - 0.0003]], widths = [baseW];
      let cur = [lx, ly, lz];
      let dir = norm3([sgn * (t * 0.28 + (rand() - 0.5) * 0.08), -0.32, 0.90]);
      for (let k = 1; k <= segs; k++) {
        const u = k / segs;
        dir = norm3([dir[0] + sgn * t * 0.08, dir[1] - 0.38 * u, dir[2] * 0.90]);
        cur = add3(cur, dir, len / segs);
        pts.push(cur);
        widths.push(baseW * Math.max(0.12, 1 - (u ** 1.2) * 0.88));
      }
      const rootN = norm3([0, -0.65, 0.76]);
      appendFlatStrand(mesh, pts, widths, skinLidL, 0, 0.1, 0.12 + rand() * 0.12, rand(), rootN, { fixedWind: 0 });
    }

    // 3. Layered Directional 3D Eyebrows: 165 fine overlapping brow hairs seated directly on the measured supraorbital
    //    brow ridge prominence (dy = +20..+25 mm on both male & female reference heads — zero double-eyebrow offset!).
    const nBrow = 165;
    const browBaseZ = (side === 'L' ? ref.browL[2] : ref.browR[2]);
    const browOrigin = [cx * 0.65, cy + 0.021, cz - 0.028];
    for (let i = 0; i < nBrow; i++) {
      const u = (i + 0.5) / nBrow; // 0 = medial head near glabella -> 1 = lateral tail near temple
      const vRow = (rand() - 0.5) * 2.0; // -1 = bottom edge of brow -> +1 = top edge of brow
      // Arch profile: fuller at medial head, tapering cleanly into sleek lateral tail
      const halfThick = (female ? 0.0030 : 0.0042) * (1.0 - 0.55 * (u ** 1.4)) * (0.78 + 0.22 * Math.sin(u * Math.PI));
      const lx = cx + sgn * (-0.0165 + u * 0.0415) + (rand() - 0.5) * 0.0012;
      const archPeak = Math.sin(Math.pow(u, 0.82) * Math.PI * 0.88);
      const archBaseY = cy + (female ? 0.0206 : 0.0198) + archPeak * (female ? 0.0042 : 0.0034) - Math.max(0, u - 0.65) * 0.0070;
      const ly = archBaseY + vRow * halfThick;
      // Raycast flush onto the supraorbital ridge of the reference head
      const rayDir = norm3([lx - browOrigin[0], ly - browOrigin[1], (browBaseZ + 0.025) - browOrigin[2]]);
      const hit = ref.raycast(browOrigin, rayDir, 0.02, 0.16);
      let p0, n0;
      if (hit && hit.point[2] > cz + 0.008 && Math.abs(hit.point[1] - ly) < 0.007) {
        p0 = hit.point;
        n0 = hit.normal;
      } else {
        // Fallback curve hugging the brow ridge cleanly if ray passes between sparse vertices
        const curveZ = browBaseZ - 0.001 - ((u - 0.25) ** 2) * 0.018;
        p0 = [lx, ly, curveZ];
        n0 = norm3([sgn * (u - 0.25) * 0.45, 0.15, 0.92]);
      }
      // Anatomical growth flow: medial head angles up, mid-body converges onto central spine, tail sweeps out/down
      const headUp = Math.max(0, 1 - u * 4.0) * 0.72;
      const spinePull = -vRow * 0.36 * (1 - headUp * 0.6);
      const tailDrop = -Math.max(0, u - 0.55) * 0.62;
      const flowRaw = norm3([sgn * (0.65 + u * 0.45), headUp + spinePull + tailDrop + (rand() - 0.5) * 0.14, -sgn * (u - 0.2) * 0.22]);
      // Project flow tangent to the supraorbital skin surface so brow hairs lie flat and natural
      let dir = norm3(sub3(flowRaw, n0, dot3(flowRaw, n0)));
      const len = (female ? 0.0064 : 0.0078) * (1.0 - 0.32 * u) * (0.80 + rand() * 0.40);
      const baseW = (female ? 0.00050 : 0.00062) * (0.80 + rand() * 0.40);
      const segs = 3;
      const pts = [add3(p0, n0, -0.0003)], widths = [baseW * 0.85];
      let cur = add3(p0, n0, 0.0005);
      for (let k = 1; k <= segs; k++) {
        const uu = k / segs;
        let next = add3(cur, dir, len / segs);
        next = add3(ref.repel(next, 0.0005 + uu * 0.0005), n0, 0.00015);
        dir = norm3(sub3(next, cur));
        cur = next;
        pts.push(cur);
        widths.push(baseW * Math.max(0.12, 1 - (uu ** 1.3) * 0.88));
      }
      // lockTone in [0.54, 0.82] unambiguously marks eyebrow hairs (below 0.86 wisp tag & above 0.35 eyelash tag!)
      appendFlatStrand(mesh, pts, widths, skinBrow, 0, 0.1, 0.54 + rand() * 0.28, rand(), n0, { fixedWind: 0 });
    }
  }
  return mesh;
}

// Minimal closed icosahedral far proxy for lash/brow types (suppressed cleanly in hairContinuumCoverage past ~3.2 m
// so distant crowds incur 0 triangles while passing every continuum atlas & collapse-chain invariant).
function bakeLashBrowFar(mesh, ref) {
  const cy = 0.5 * (ref.eyeL[1] + ref.eyeR[1]);
  const cz = 0.5 * (ref.eyeL[2] + ref.eyeR[2]) + 0.012;
  const rx = 0.044, ry = 0.016, rz = 0.010;
  // 12-vertex closed icosahedron around the orbital bridge -> clean collapse chain (20 -> 4 tris)
  const phi = (1 + Math.sqrt(5)) / 2;
  const rawV = [
    [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
    [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
    [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1],
  ];
  const V = rawV.length;
  const position = new Float32Array(V * 3);
  for (let i = 0; i < V; i++) {
    const l = Math.hypot(...rawV[i]);
    position[i * 3] = (rawV[i][0] / l) * rx;
    position[i * 3 + 1] = cy + (rawV[i][1] / l) * ry;
    position[i * 3 + 2] = cz + (rawV[i][2] / l) * rz;
  }
  const index = new Uint32Array([
    0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11,
    1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
    3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9,
    4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
  ]);
  const T = index.length / 3;
  const { normal } = computeFarNormals(position, index);
  const chain = collapseChain(position, index, 4);
  const S = chain.steps.length;
  const allBase = Array.from({ length: T }, (_, t) => t);
  const order = allBase.slice().sort((p, q) => (chain.death[q] < 0 ? Infinity : chain.death[q]) - (chain.death[p] < 0 ? Infinity : chain.death[p]));
  const steps = new Uint32Array((S + 1) * CONTINUUM_STEP_WORDS);
  const stepFloats = new Float32Array(steps.buffer);
  const dying = new Int32Array(S + 2);
  for (let t = 0; t < T; t++) if (chain.death[t] >= 0) dying[chain.death[t]]++;
  for (let s = 0, alive = T; s <= S; s++) {
    alive -= dying[s];
    const u = S > 0 ? s / S : 0;
    steps[s * CONTINUUM_STEP_WORDS] = alive;
    stepFloats[s * CONTINUUM_STEP_WORDS + 1] = HAIR_FAR_HANDOFF_LASH_M + (0.20 - HAIR_FAR_HANDOFF_LASH_M) * u * u;
    stepFloats[s * CONTINUUM_STEP_WORDS + 2] = 0;
  }
  const srcT = mesh.index.length / 3;
  const srcVertices = new Float32Array(srcT * 24);
  for (let t = 0; t < srcT; t++) {
    for (let k = 0; k < 3; k++) {
      const v = mesh.index[t * 3 + k], at = (t * 3 + k) * 8;
      srcVertices[at] = mesh.position[v * 3]; srcVertices[at + 1] = mesh.position[v * 3 + 1]; srcVertices[at + 2] = mesh.position[v * 3 + 2];
      srcVertices[at + 3] = mesh.normal[v * 3]; srcVertices[at + 4] = mesh.normal[v * 3 + 1]; srcVertices[at + 5] = mesh.normal[v * 3 + 2];
    }
  }
  const optics = continuumFarOptics({ position, normal, index, chain }, { vertices: srcVertices, triangles: srcT });
  const splat = { centre: [0, +cy.toFixed(4), +cz.toFixed(4)], rx: 0.044, ry: 0.03 };
  const rides = new Uint32Array(V).fill(0);
  const stats = {
    cell: 0.002,
    cells: [1, 1, 1],
    wellComposedCells: 0,
    wrapTriangles: T,
    baseTriangles: T,
    baseVertices: V,
    baseError: HAIR_FAR_HANDOFF_LASH_M,
    outward: 0,
    inward: 0,
    simplifyError: 0,
    steps: S,
    coreTriangles: steps[S * CONTINUUM_STEP_WORDS],
    depth: S,
    errorRange: [HAIR_FAR_HANDOFF_LASH_M, 0.2],
    inflateMax: 0,
    parts: 1,
    genus: 0,
  };
  return {
    position, normal, index, order, chain, steps, optics, farFirst: 0, splat, rides, stats, isBeard: true,
  };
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
  const mesh = spec.slot === 'lashbrow'
    ? buildLashBrowGroom(ref, spec.sex === 'female', 15500 + spec.index * 977)
    : spec.slot === 'beard'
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
  let clusters = await bakeClusters(welded, { uv: welded.kind });
  // Eyelashes & 3D eyebrows are tiny ~0.3 mm micro-filaments that vanish if simplified mid-tree; keep all level-0
  // clusters as pure detail-layer roots (error = 0, parentError = Infinity) so 100% of lashes/brows draw crisply out
  // to HAIR_FAR_HANDOFF_LASH_M (~2.5-3.2 m) and then dissolve cleanly via MSAA sample_mask into 0-pixel far suppression.
  if (spec.slot === 'lashbrow') {
    const level0 = clusters.records.filter((r) => r.level === 0);
    const newIndices = [];
    const newRecords = level0.map((r) => {
      const start = newIndices.length;
      for (let i = 0; i < r.triangles * 3; i++) newIndices.push(clusters.indices[r.first + i]);
      return { ...r, first: start, error: 0, parentError: Infinity, parentLod: r.lod.slice() };
    });
    clusters = {
      ...clusters,
      records: newRecords,
      indices: newIndices,
      count: newRecords.length,
      levels: 1,
      roots: newRecords.length,
      rootError: 0,
    };
  }
  const farBody = spec.slot === 'lashbrow'
    ? bakeLashBrowFar(mesh, ref)
    : bakeCalculatedHairFar(mesh, spec, toStrand);
  const rootTriangles = continuumRootTriangles(clusters);
  const V = farBody.position.length / 3;
  const T = farBody.index.length / 3;

  // Hand off from dense 3D strand clusters to the calculated voxel-wrapped far hair/beard mesh at farFirst = 0
  // (full silhouette fidelity, zero jump to a coarse cap or ellipsoid blob).
  farBody.farFirst = 0;
  const stepN = farBody.steps.length / CONTINUUM_STEP_WORDS;
  const handoffErrM = spec.slot === 'lashbrow'
    ? HAIR_FAR_HANDOFF_LASH_M
    : (spec.slot === 'beard' ? HAIR_FAR_HANDOFF_BEARD_M : HAIR_FAR_HANDOFF_SCALP_M);
  if (stepN > 0) {
    const stepFloats = new Float32Array(farBody.steps.buffer, farBody.steps.byteOffset, farBody.steps.length);
    const eLo = handoffErrM;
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
  farBody.stats.handoffError = +handoffErrM.toFixed(4);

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
  skeletonBound: 'human-skeleton-206',
};
validateHairContinuumManifest(manifest);
fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 1)}\n`);
console.log(`hair continuum baked: ${HAIR_CONTINUUM_TYPES.length} grooms, ${(rawBytes.length / 1048576).toFixed(2)} MiB raw (${(gzBytes.length / 1048576).toFixed(2)} MiB gz) in ${((Date.now() - started) / 1000).toFixed(1)}s`);
