#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Bakes the 206-bone BodyParts3D v4.0 human skeleton (.tripo/skeleton-206/skeleton-206.{bin,json}) into
// assets/crew/skeleton-continuum/{atlas.bin.gz,manifest.json} through the canonical One Continuum bake (js/continuum-bake.js).
//   node scripts/prepare-skeleton-continuum.mjs
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  CONTINUUM_HEADER_WORDS, assembleContinuumAtlas, checkContinuumAtlas, packContinuumBody, packContinuumUV,
} from '../js/continuum-format.js';
import { bakeContinuumBody, closest, triangleGrid } from '../js/continuum-bake.js';
import {
  HUMAN_BONE_COUNT, HUMAN_MACROSCOPIC_BONE_COUNT, HUMAN_PERMANENT_TEETH_COUNT, HUMAN_SKELETON_CLASSICAL_BONES, HUMAN_SKELETON_PIECES,
} from '../js/human-skeleton-206.js';
import {
  SKELETON_CONTINUUM_FORMAT, SKELETON_CONTINUUM_VERSION, validateSkeletonContinuumManifest,
} from '../js/skeleton-continuum.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.resolve(ROOT, '.tripo/skeleton-206');
const OUT_DIR = path.resolve(ROOT, 'assets/crew/skeleton-continuum');

const KIND_WORD = 2 ** -24;
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const place24 = (u, v) => Math.round(clamp01(u) * 4095) + 4096 * Math.round(clamp01(v) * 4095);
const placeOf = (n) => [(n % 4096) / 4095, Math.floor(n / 4096) / 4095];
const packRigidSkin = (boneIndex) => [(boneIndex & 255) >>> 0, 255 >>> 0];

function readSourceBin(binPath) {
  const buf = fs.readFileSync(binPath);
  const u32 = new Uint32Array(buf.buffer, buf.byteOffset, 8);
  const [magic, ver, boneCount, vc, ic] = u32;
  if (magic !== 0x36324B53 || ver !== 1 || boneCount !== HUMAN_BONE_COUNT) {
    throw Error(`Unexpected skeleton-206.bin header: magic=0x${magic.toString(16)} ver=${ver} bones=${boneCount}`);
  }
  let off = 32;
  const pos = new Float32Array(buf.buffer, buf.byteOffset + off, vc * 3); off += vc * 12;
  const nrm = new Float32Array(buf.buffer, buf.byteOffset + off, vc * 3); off += vc * 12;
  const uv = new Float32Array(buf.buffer, buf.byteOffset + off, vc * 2); off += vc * 8;
  const ao = new Float32Array(buf.buffer, buf.byteOffset + off, vc); off += vc * 4;
  const bone = new Uint8Array(buf.buffer, buf.byteOffset + off, vc); off += vc;
  const piece = new Uint8Array(buf.buffer, buf.byteOffset + off, vc); off += vc;
  off += (4 - ((vc * 2) % 4)) % 4;
  const index = new Uint32Array(buf.buffer, buf.byteOffset + off, ic);
  return { vc, ic, pos, nrm, uv, ao, bone, piece, index };
}

async function main() {
  const t0 = Date.now();
  const src = readSourceBin(path.join(SRC_DIR, 'skeleton-206.bin'));
  const meta = JSON.parse(fs.readFileSync(path.join(SRC_DIR, 'skeleton-206.json'), 'utf8'));
  const { vc, pos, nrm, uv, ao, bone, piece, index } = src;
  const T = index.length / 3;
  console.log(`Baking 206-bone skeleton continuum: ${HUMAN_BONE_COUNT} macroscopic bones, ${vc} verts, ${T} tris across ${HUMAN_SKELETON_PIECES.length} pieces...`);

  const boneMotion = new Uint8Array(HUMAN_BONE_COUNT);
  for (const b of meta.bones) boneMotion[b.index] = b.motionClass & 255;

  // Build canonical 8-float-per-corner bake source:
  //   kind[0] = bone-packed attribute word * 2^-24: ao8 | (boneIdx << 8) | (pieceIdx << 16)
  //   kind[1] = wrapped 12-bit cortical-bone UV pair * 2^-24
  const vertices = new Float32Array(T * 24);
  const parts = new Uint32Array(T);
  const corners = new Uint32Array(T * 3);
  for (let t = 0; t < T; t++) {
    const v0 = index[t * 3];
    parts[t] = piece[v0];
    for (let k = 0; k < 3; k++) {
      const v = index[t * 3 + k];
      const o = (t * 3 + k) * 8;
      vertices[o + 0] = pos[v * 3 + 0];
      vertices[o + 1] = pos[v * 3 + 1];
      vertices[o + 2] = pos[v * 3 + 2];
      vertices[o + 3] = nrm[v * 3 + 0];
      vertices[o + 4] = nrm[v * 3 + 1];
      vertices[o + 5] = nrm[v * 3 + 2];
      const ao8 = Math.max(0, Math.min(255, Math.round(ao[v] * 255)));
      const attr24 = (ao8 | ((bone[v] & 255) << 8) | ((piece[v] & 255) << 16)) >>> 0;
      const uWrap = ((uv[v * 2] % 1) + 1) % 1;
      const vWrap = ((uv[v * 2 + 1] % 1) + 1) % 1;
      vertices[o + 6] = attr24 * KIND_WORD;
      vertices[o + 7] = place24(uWrap, vWrap) * KIND_WORD;
      corners[t * 3 + k] = v;
    }
  }

  const body = {
    name: 'human-skeleton-206',
    vertices,
    triangles: T,
    parts,
    corners,
    seams: 'held',
    uv: (welded) => {
      const out = new Float32Array(welded.count * 2);
      for (let w = 0; w < welded.count; w++) {
        const s = welded.corner[w];
        out[w * 2] = ((uv[s * 2] % 1) + 1) % 1;
        out[w * 2 + 1] = ((uv[s * 2 + 1] % 1) + 1) % 1;
      }
      return out;
    },
  };

  const baked = await bakeContinuumBody(body);
  const { welded, clusters, far } = baked;

  // Map every welded vertex to its exact rigid bone index (0..201) and each piece's cluster records to its leading bone!
  const weldedBone = new Uint8Array(welded.count);
  const pieceTally = new Map();
  for (let w = 0; w < welded.count; w++) {
    const bIdx = bone[welded.corner[w]];
    weldedBone[w] = bIdx;
    const pIdx = welded.part[w];
    if (!pieceTally.has(pIdx)) pieceTally.set(pIdx, new Map());
    const tMap = pieceTally.get(pIdx);
    tMap.set(bIdx, (tMap.get(bIdx) ?? 0) + 1);
  }
  const leadBoneOfPiece = new Map([...pieceTally].map(([p, m]) => [p, [...m].sort((a, b) => b[1] - a[1])[0][0]]));
  for (const record of clusters.records) {
    record.part = leadBoneOfPiece.get(record.part) ?? 0;
  }

  // Skin every far morph-shell vertex to its nearest real BodyParts3D bone & propagate wrapped UVs!
  const fV = far.position.length / 3;
  const farNearest = new Uint32Array(fV);
  const toSource = triangleGrid(welded.position, welded.index, 0.12);
  for (let i = 0; i < fV; i++) {
    const hitT = toSource(far.position[i * 3], far.position[i * 3 + 1], far.position[i * 3 + 2]);
    if (hitT >= 0) {
      const wBar = [1 - closest[1] - closest[2], closest[1], closest[2]];
      farNearest[i] = welded.index[hitT * 3 + wBar.indexOf(Math.max(...wBar))];
    } else {
      farNearest[i] = 0;
    }
  }

  // Recompute per-bone bounding spheres including any far-shell vertices carried by each bone (+ piece reach margin)
  const boneMembers = Array.from({ length: HUMAN_BONE_COUNT }, () => []);
  for (let w = 0; w < welded.count; w++) {
    const bIdx = weldedBone[w];
    boneMembers[bIdx].push(welded.position.subarray(w * 3, w * 3 + 3));
  }
  for (let i = 0; i < fV; i++) {
    const bIdx = weldedBone[farNearest[i]];
    boneMembers[bIdx].push(far.position.subarray(i * 3, i * 3 + 3));
  }
  // Ensure every leading bone's bounding sphere also encloses its whole continuum piece (so frustum culling never clips!)
  const pieceMembers = new Map();
  for (let w = 0; w < welded.count; w++) {
    const lead = leadBoneOfPiece.get(welded.part[w]) ?? weldedBone[w];
    if (!pieceMembers.has(lead)) pieceMembers.set(lead, []);
    pieceMembers.get(lead).push(welded.position.subarray(w * 3, w * 3 + 3));
  }
  const inflatePad = (far.stats?.inflateMax ?? 0.015) + 0.035;
  const enrichedBones = meta.bones.map((b) => {
    const pts = pieceMembers.get(b.index) ?? boneMembers[b.index];
    let cx = b.center[0], cy = b.center[1], cz = b.center[2], r = b.radius;
    if (pts && pts.length) {
      let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
      for (const p of pts) {
        if (p[0] < lx) lx = p[0]; if (p[1] < ly) ly = p[1]; if (p[2] < lz) lz = p[2];
        if (p[0] > hx) hx = p[0]; if (p[1] > hy) hy = p[1]; if (p[2] > hz) hz = p[2];
      }
      cx = 0.5 * (lx + hx); cy = 0.5 * (ly + hy); cz = 0.5 * (lz + hz);
      r = 0;
      for (const p of pts) r = Math.max(r, Math.hypot(p[0] - cx, p[1] - cy, p[2] - cz));
    }
    return {
      ...b,
      center: [+cx.toFixed(5), +cy.toFixed(5), +cz.toFixed(5)],
      radius: +(r + inflatePad).toFixed(5),
    };
  });

  const wordFromKind = (k0) => {
    const attr24 = Math.max(0, Math.min(0xffffff, Math.round(k0 / KIND_WORD))) >>> 0;
    const bIdx = (attr24 >>> 8) & 255;
    const mc = boneMotion[Math.min(bIdx, HUMAN_BONE_COUNT - 1)] & 255;
    return (attr24 | (mc << 24)) >>> 0;
  };
  const uvWordFromKind = (k1) => {
    const [u0, v0] = placeOf(Math.max(0, Math.min(0xffffff, Math.round(k1 / KIND_WORD))));
    return packContinuumUV([u0, v0]);
  };

  const packed = packContinuumBody({
    triangles: T,
    splat: far.splat,
    vertex: (w) => ({
      word: wordFromKind(welded.kind[w * 2]),
    }),
    farWord: (t) => wordFromKind(far.kinds[t * 2]),
    streams: {
      skin: (w) => packRigidSkin(weldedBone[w]),
      uv: (w) => [uvWordFromKind(welded.kind[w * 2 + 1])],
    },
    farStreams: {
      skin: (i) => packRigidSkin(weldedBone[farNearest[i]]),
      uv: (i) => [uvWordFromKind(welded.kind[farNearest[i] * 2 + 1])],
    },
  }, { welded, clusters, far });

  const atlas = checkContinuumAtlas(assembleContinuumAtlas([packed.words]), 'human skeleton 206 continuum');
  const rawBytes = Buffer.from(atlas.buffer, atlas.byteOffset, atlas.byteLength);
  const gzBytes = zlib.gzipSync(rawBytes, { level: 9 });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'atlas.bin.gz'), gzBytes);

  const sha = (b) => createHash('sha256').update(b).digest('hex');
  const manifest = {
    format: SKELETON_CONTINUUM_FORMAT,
    version: SKELETON_CONTINUUM_VERSION,
    generator: 'scripts/prepare-skeleton-continuum.mjs',
    attribution: 'BodyParts3D v4.0 (CC BY 4.0, DBCLS) + Nano Banana 3 cortical bone PBR',
    atlas: {
      words: atlas.length,
      headerWords: CONTINUUM_HEADER_WORDS,
      bytes: rawBytes.length,
      sha256: sha(rawBytes),
      gzip: { file: 'atlas.bin.gz', bytes: gzBytes.length, sha256: sha(gzBytes) },
    },
    rig: {
      classicalBones: HUMAN_SKELETON_CLASSICAL_BONES,
      macroscopicBones: HUMAN_MACROSCOPIC_BONE_COUNT,
      permanentTeeth: HUMAN_PERMANENT_TEETH_COUNT,
      totalJoints: HUMAN_BONE_COUNT,
      slack: 0.08,
      bones: enrichedBones,
    },
    types: [{
      index: 0,
      id: 'human-skeleton-206',
      vertices: vc,
      triangles: T,
      clusters: {
        count: clusters.count,
        levels: clusters.levels,
        roots: clusters.roots,
        finestTriangles: clusters.finestTriangles,
        rootError: +clusters.rootError.toFixed(4),
      },
      chain: far.stats,
      splat: {
        centre: far.splat.centre.map((v) => +v.toFixed(4)),
        rx: +far.splat.rx.toFixed(4),
        ry: +far.splat.ry.toFixed(4),
      },
    }],
  };
  validateSkeletonContinuumManifest(manifest);
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 1)}\n`);
  console.log(
    `206-bone skeleton continuum baked: ${T} tris, ${clusters.count} clusters (${clusters.levels} lv), ` +
    `far ${far.stats.baseTriangles}→${far.stats.coreTriangles}, ${(rawBytes.length / 1048576).toFixed(2)} MiB raw ` +
    `(${(gzBytes.length / 1048576).toFixed(2)} MiB gz) in ${((Date.now() - t0) / 1000).toFixed(1)}s`
  );
}

main().catch((err) => { console.error(err); process.exit(1); });
