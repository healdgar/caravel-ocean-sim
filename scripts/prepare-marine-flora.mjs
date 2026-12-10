#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Bakes all 16 Forestmodeler-grown underwater marine flora prototypes (8 species x 2 genetic seeds:
// staghorn coral, table coral, brain coral, sea fan, giant kelp, bull oarweed, bladderwrack, turtle seagrass)
// into Waterworld's One Continuum atlas (`assets/marine-flora/manifest.json` + `atlas.bin.gz`).
//
// Usage:
//   node scripts/prepare-marine-flora.mjs [--in=/tmp/waterworld-marine-flora] [--out=assets/marine-flora] [--check]
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { MeshoptSimplifier } from 'meshoptimizer';
import { bakeContinuumBody } from '../js/continuum-bake.js';
import {
  assembleContinuumAtlas, checkContinuumAtlas, continuumAtlasTypes,
} from '../js/continuum-format.js';
import { packContinuumWind } from '../js/wgsl/continuum-wind.js';
import {
  MARINE_FLORA_FORMAT, MARINE_FLORA_VERSION, MARINE_FLORA_TYPES, MARINE_FLORA_ASSETS,
  packMarineFloraVertex, packMarineFloraBody, validateMarineFlora,
} from '../js/marine-flora.js';

const MFL_MAGIC = 0x4D464C31;
const MFL_VERSION = 1;

const args = process.argv.slice(2);
const option = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IN_DIR = option('in', '/tmp/waterworld-marine-flora');
const OUT_DIR = option('out', path.join(REPO_ROOT, path.dirname(MARINE_FLORA_ASSETS['manifest.json'])));
const CHECK_ONLY = args.includes('--check');

const asBytes = (typed) => Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function readMfl(filePath) {
  const buf = fs.readFileSync(filePath);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const magic = dv.getUint32(0, true);
  const version = dv.getUint32(4, true);
  if (magic !== MFL_MAGIC || version !== MFL_VERSION) {
    throw Error(`Invalid MFL header in ${filePath}: magic=0x${magic.toString(16)} ver=${version}`);
  }
  const vCount = dv.getUint32(8, true);
  const tCount = dv.getUint32(12, true);
  const layer = dv.getUint32(16, true);
  const flags = dv.getUint32(20, true);
  let off = 24;
  const takeF32 = (n) => {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = dv.getFloat32(off + i * 4, true);
    off += n * 4;
    return out;
  };
  const pos = takeF32(vCount * 3);
  const nrm = takeF32(vCount * 3);
  const uv = takeF32(vCount * 2);
  const col = takeF32(vCount * 3);
  const along = takeF32(vCount);
  const sway = takeF32(vCount);
  const organ = new Uint8Array(buf.buffer, buf.byteOffset + off, vCount);
  off += vCount + ((-vCount) & 3);
  const tris = new Uint32Array(tCount * 3);
  for (let i = 0; i < tCount * 3; i++) tris[i] = dv.getUint32(off + i * 4, true);
  return { vCount, tCount, layer, isRigid: (flags & 1) !== 0, pos, nrm, uv, col, along, sway, organ, tris };
}

function quantFrame(pos) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (pos[i + k] < low[k]) low[k] = pos[i + k];
      if (pos[i + k] > high[k]) high[k] = pos[i + k];
    }
  }
  const span = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2], 0.01);
  return { low, span };
}

function uvRange(uv) {
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (let i = 0; i < uv.length; i += 2) {
    if (uv[i] < uMin) uMin = uv[i];
    if (uv[i] > uMax) uMax = uv[i];
    if (uv[i + 1] < vMin) vMin = uv[i + 1];
    if (uv[i + 1] > vMax) vMax = uv[i + 1];
  }
  return {
    uvLow: [uMin, vMin],
    uvScale: [Math.max(uMax - uMin, 1e-4), Math.max(vMax - vMin, 1e-4)],
  };
}

async function bakeAll() {
  await MeshoptSimplifier.ready;
  const idxPath = path.join(IN_DIR, 'index.json');
  if (!fs.existsSync(idxPath)) {
    throw Error(`Missing ${idxPath}. Run scripts/bake-marine-flora.py with Forestmodeler Python first.`);
  }
  const idxDoc = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  const byName = new Map(idxDoc.prototypes.map((p) => [p.name, p]));

  const packedBodies = [];
  const manifestTypes = [];

  for (let id = 0; id < MARINE_FLORA_TYPES.length; id++) {
    const name = MARINE_FLORA_TYPES[id];
    const meta = byName.get(name);
    if (!meta) throw Error(`Missing prototype ${name} in ${idxPath}`);
    const mfl = readMfl(path.join(IN_DIR, meta.file));

    const vCount = mfl.vCount;
    const high = new Uint16Array(vCount);
    const word = new Uint32Array(vCount);
    const wind = new Uint32Array(vCount);
    const phaseBase = ((id * 0.6180339) % 1);
    for (let v = 0; v < vCount; v++) {
      const p = packMarineFloraVertex({
        colour: [mfl.col[v * 3], mfl.col[v * 3 + 1], mfl.col[v * 3 + 2]],
        along: mfl.along[v],
        organ: mfl.organ[v],
      });
      high[v] = p.high;
      word[v] = p.word;
      const vPhase = (phaseBase + mfl.pos[v * 3] * 0.19 + mfl.pos[v * 3 + 2] * 0.23) % 1;
      wind[v] = packContinuumWind(mfl.sway[v], vPhase < 0 ? vPhase + 1 : vPhase);
    }

    const { uvLow, uvScale } = uvRange(mfl.uv);
    // Build canonical 8-float stride drawn buffer (pos3, nrm3, kind0=0, kind1=along) + corner vertex indices
    const drawn = new Float32Array(mfl.tCount * 3 * 8);
    for (let i = 0; i < mfl.tCount * 3; i++) {
      const v = mfl.tris[i];
      const d = i * 8;
      drawn[d] = mfl.pos[v * 3];
      drawn[d + 1] = mfl.pos[v * 3 + 1];
      drawn[d + 2] = mfl.pos[v * 3 + 2];
      drawn[d + 3] = mfl.nrm[v * 3];
      drawn[d + 4] = mfl.nrm[v * 3 + 1];
      drawn[d + 5] = mfl.nrm[v * 3 + 2];
      drawn[d + 6] = 0;
      drawn[d + 7] = mfl.along[v];
    }
    const baked = await bakeContinuumBody({
      name,
      vertices: drawn,
      triangles: mfl.tCount,
      parts: new Uint32Array(mfl.tCount),
      corners: mfl.tris,
      snap: mfl.isRigid,
      uv: (w) => {
        const out = new Float32Array(w.count * 2);
        for (let i = 0; i < w.count; i++) {
          const src = w.corner[i];
          out[i * 2] = (mfl.uv[src * 2] - uvLow[0]) / Math.max(uvScale[0], 1e-4);
          out[i * 2 + 1] = (mfl.uv[src * 2 + 1] - uvLow[1]) / Math.max(uvScale[1], 1e-4);
        }
        return out;
      },
    });
    const { clusters, far } = baked;
    const farV = far.position.length / 3;
    const farWind = new Uint32Array(farV);
    for (let i = 0; i < farV; i++) {
      const y = far.position[i * 3 + 1];
      const frac = Math.max(0, Math.min(1, y / Math.max(meta.height, 0.15)));
      const w = mfl.isRigid ? 0 : Math.min(1, frac * frac * 0.85);
      farWind[i] = packContinuumWind(w, phaseBase);
    }

    const body = packMarineFloraBody({
      triangles: mfl.tCount,
      high,
      word,
      uv: mfl.uv,
      wind,
      farWind,
      uvLow,
      uvScale,
      layer: meta.layer,
      isRigid: mfl.isRigid,
      translucency: meta.translucency,
      meanColour: meta.meanColour,
    }, baked);

    packedBodies.push(body);
    manifestTypes.push({
      id,
      name,
      species: meta.species,
      speciesName: meta.speciesName,
      layer: meta.layer,
      isRigid: mfl.isRigid,
      triangles: mfl.tCount,
      clusters: clusters.records.length,
      height: meta.height,
      span: meta.span,
      swayScale: meta.swayScale,
      translucency: meta.translucency,
      minDepthM: meta.minDepthM,
      maxDepthM: meta.maxDepthM,
      substrateRock: meta.substrateRock,
      chain: {
        baseTriangles: far.stats.baseTriangles,
        steps: far.stats.steps,
      },
    });
    console.log(`  [${String(id).padStart(2)}] ${name.padEnd(12)} T=${String(mfl.tCount).padStart(5)}  clusters=${String(clusters.records.length).padStart(3)}  farBase=${far.stats.baseTriangles}  steps=${far.stats.steps}`);
  }

  const assembled = assembleContinuumAtlas(packedBodies.map((b) => b.words));
  const rawBytes = asBytes(assembled);
  const gzBytes = zlib.gzipSync(rawBytes, { level: 9 });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'atlas.bin.gz'), gzBytes);

  const manifest = {
    format: MARINE_FLORA_FORMAT,
    version: MARINE_FLORA_VERSION,
    generator: 'forestmodeler:gardenplans.marine + scripts/prepare-marine-flora.mjs',
    atlas: {
      words: assembled.length,
      bytes: rawBytes.byteLength,
      sha256: sha256(rawBytes),
      gzip: { file: 'atlas.bin.gz', bytes: gzBytes.byteLength, sha256: sha256(gzBytes) },
    },
    types: manifestTypes,
  };
  validateMarineFlora(manifest);
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`wrote ${OUT_DIR}/manifest.json & atlas.bin.gz (${(rawBytes.byteLength / 1024).toFixed(1)} KB raw, ${(gzBytes.byteLength / 1024).toFixed(1)} KB gz)`);
}

function checkAll() {
  const manifest = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'manifest.json'), 'utf8'));
  validateMarineFlora(manifest);
  const gz = fs.readFileSync(path.join(OUT_DIR, manifest.atlas.gzip.file));
  if (sha256(gz) !== manifest.atlas.gzip.sha256) throw Error('marine flora atlas.bin.gz sha256 mismatch');
  const raw = zlib.gunzipSync(gz);
  if (sha256(raw) !== manifest.atlas.sha256) throw Error('marine flora raw sha256 mismatch');
  const words = new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  checkContinuumAtlas(words);
  const types = continuumAtlasTypes(words);
  if (types.length !== MARINE_FLORA_TYPES.length) throw Error(`Expected ${MARINE_FLORA_TYPES.length} types in atlas, got ${types.length}`);
  console.log(`OK: ${OUT_DIR} verified (${types.length} prototypes, ${(gz.byteLength / 1024).toFixed(1)} KB gz)`);
}

if (CHECK_ONLY) { checkAll(); }
else { await bakeAll(); checkAll(); }
