#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Bakes all 12 physical 3D shallow-water marine fauna prototypes (fish, crustaceans, mollusks)
// into Waterworld's One Continuum atlas (`assets/marine-fauna/manifest.json` + `atlas.bin.gz`).
//
// Usage:
//   node scripts/prepare-marine-fauna.mjs [--in=/tmp/waterworld-marine-fauna] [--out=assets/marine-fauna] [--check]
import { createHash } from 'node:crypto';
import fs from 'node:fs';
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
  MARINE_FAUNA_FORMAT, MARINE_FAUNA_VERSION, MARINE_FAUNA_TYPES, MARINE_FAUNA_ASSETS,
  packMarineFaunaVertex, packMarineFaunaBody, validateMarineFauna,
} from '../js/marine-fauna.js';

const MFN_MAGIC = 0x4D464E31;
const MFN_VERSION = 1;

const args = process.argv.slice(2);
const option = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IN_DIR = option('in', '/tmp/waterworld-marine-fauna');
const OUT_DIR = option('out', path.join(REPO_ROOT, path.dirname(MARINE_FAUNA_ASSETS['manifest.json'])));
const CHECK_ONLY = args.includes('--check');

const asBytes = (typed) => Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function readMfn(filePath) {
  const buf = fs.readFileSync(filePath);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const magic = dv.getUint32(0, true);
  const version = dv.getUint32(4, true);
  if (magic !== MFN_MAGIC || version !== MFN_VERSION) {
    throw Error(`Invalid MFN header in ${filePath}: magic=0x${magic.toString(16)} ver=${version}`);
  }
  const vCount = dv.getUint32(8, true);
  const tCount = dv.getUint32(12, true);
  const layer = dv.getUint32(16, true);
  const animMode = dv.getUint32(20, true);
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
  const flex = takeF32(vCount);
  const phase = takeF32(vCount);
  const organ = new Uint8Array(buf.buffer, buf.byteOffset + off, vCount);
  off += vCount + ((-vCount) & 3);
  const tris = new Uint32Array(tCount * 3);
  for (let i = 0; i < tCount * 3; i++) tris[i] = dv.getUint32(off + i * 4, true);
  return { vCount, tCount, layer, animMode, pos, nrm, uv, col, along, flex, phase, organ, tris };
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

const IRIDESCENCE_BY_SPECIES = Object.freeze({
  blue_tang: 0.72,
  parrotfish: 0.85,
  sergeant_major: 0.92,
  sea_bream: 0.90,
  atlantic_pollock: 0.65,
  spiny_lobster: 0.25,
  atlantic_lobster: 0.28,
  shore_crab: 0.16,
  blue_crab: 0.34,
  queen_conch: 0.22,
  giant_clam: 0.28,
  blue_mussel: 0.52,
});

async function bakeAll() {
  await MeshoptSimplifier.ready;
  const idxPath = path.join(IN_DIR, 'index.json');
  if (!fs.existsSync(idxPath)) {
    throw Error(`Missing ${idxPath}. Run python3 scripts/bake-marine-fauna.py first.`);
  }
  const idxDoc = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  const byName = new Map(idxDoc.prototypes.map((p) => [p.name, p]));

  const packedBodies = [];
  const manifestTypes = [];

  for (let id = 0; id < MARINE_FAUNA_TYPES.length; id++) {
    const name = MARINE_FAUNA_TYPES[id];
    const meta = byName.get(name);
    if (!meta) throw Error(`Missing prototype ${name} in ${idxPath}`);
    const mfn = readMfn(path.join(IN_DIR, meta.file));

    const vCount = mfn.vCount;
    const high = new Uint16Array(vCount);
    const word = new Uint32Array(vCount);
    const wind = new Uint32Array(vCount);
    for (let v = 0; v < vCount; v++) {
      const p = packMarineFaunaVertex({
        colour: [mfn.col[v * 3], mfn.col[v * 3 + 1], mfn.col[v * 3 + 2]],
        along: mfn.along[v],
        organ: mfn.organ[v],
      });
      high[v] = p.high;
      word[v] = p.word;
      wind[v] = packContinuumWind(mfn.flex[v], mfn.phase[v]);
    }

    const { uvLow, uvScale } = uvRange(mfn.uv);
    const drawn = new Float32Array(mfn.tCount * 3 * 8);
    for (let i = 0; i < mfn.tCount * 3; i++) {
      const v = mfn.tris[i];
      const d = i * 8;
      drawn[d] = mfn.pos[v * 3];
      drawn[d + 1] = mfn.pos[v * 3 + 1];
      drawn[d + 2] = mfn.pos[v * 3 + 2];
      drawn[d + 3] = mfn.nrm[v * 3];
      drawn[d + 4] = mfn.nrm[v * 3 + 1];
      drawn[d + 5] = mfn.nrm[v * 3 + 2];
      drawn[d + 6] = 0;
      drawn[d + 7] = mfn.along[v];
    }
    const baked = await bakeContinuumBody({
      name,
      vertices: drawn,
      triangles: mfn.tCount,
      parts: new Uint32Array(mfn.tCount),
      corners: mfn.tris,
      snap: mfn.animMode === 2,
      uv: (w) => {
        const out = new Float32Array(w.count * 2);
        for (let i = 0; i < w.count; i++) {
          const src = w.corner[i];
          out[i * 2] = (mfn.uv[src * 2] - uvLow[0]) / Math.max(uvScale[0], 1e-4);
          out[i * 2 + 1] = (mfn.uv[src * 2 + 1] - uvLow[1]) / Math.max(uvScale[1], 1e-4);
        }
        return out;
      },
    });
    const { clusters, far } = baked;
    const farV = far.position.length / 3;
    const farWind = new Uint32Array(farV);
    const halfLen = Math.max(meta.length * 0.5, 0.08);
    for (let i = 0; i < farV; i++) {
      const z = far.position[i * 3 + 2];
      const alongEst = Math.max(0, Math.min(1, (halfLen - z) / (2 * halfLen)));
      const flexEst = mfn.animMode === 0 ? Math.pow(Math.max(0, (alongEst - 0.15) / 0.85), 1.6) * 0.8 : 0.0;
      farWind[i] = packContinuumWind(flexEst, 0.0);
    }

    const iridescence = IRIDESCENCE_BY_SPECIES[name] ?? 0.35;
    const body = packMarineFaunaBody({
      triangles: mfn.tCount,
      high,
      word,
      uv: mfn.uv,
      wind,
      farWind,
      uvLow,
      uvScale,
      layer: meta.layer,
      animMode: mfn.animMode,
      iridescence,
      meanColour: meta.meanColour,
    }, baked);

    packedBodies.push(body);
    manifestTypes.push({
      id,
      name,
      speciesName: meta.speciesName,
      group: meta.group,
      animMode: mfn.animMode,
      layer: meta.layer,
      triangles: mfn.tCount,
      clusters: clusters.records.length,
      height: meta.height,
      span: meta.span,
      length: meta.length,
      iridescence,
      swimSpeed: meta.swimSpeed,
      schoolSize: meta.schoolSize,
      chain: {
        baseTriangles: far.stats.baseTriangles,
        steps: far.stats.steps,
      },
    });
    console.log(`  [${String(id).padStart(2)}] ${name.padEnd(18)} T=${String(mfn.tCount).padStart(4)}  clusters=${String(clusters.records.length).padStart(2)}  farBase=${far.stats.baseTriangles}  steps=${far.stats.steps}`);
  }

  const assembled = assembleContinuumAtlas(packedBodies.map((b) => b.words));
  const rawBytes = asBytes(assembled);
  const gzBytes = zlib.gzipSync(rawBytes, { level: 9 });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'atlas.bin.gz'), gzBytes);

  const manifest = {
    format: MARINE_FAUNA_FORMAT,
    version: MARINE_FAUNA_VERSION,
    generator: 'scripts/bake-marine-fauna.py + scripts/prepare-marine-fauna.mjs',
    atlas: {
      words: assembled.length,
      bytes: rawBytes.byteLength,
      sha256: sha256(rawBytes),
      gzip: { file: 'atlas.bin.gz', bytes: gzBytes.byteLength, sha256: sha256(gzBytes) },
    },
    types: manifestTypes,
  };
  validateMarineFauna(manifest);
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`wrote ${OUT_DIR}/manifest.json & atlas.bin.gz (${(rawBytes.byteLength / 1024).toFixed(1)} KB raw, ${(gzBytes.byteLength / 1024).toFixed(1)} KB gz)`);
}

function checkAll() {
  const manifest = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'manifest.json'), 'utf8'));
  validateMarineFauna(manifest);
  const gz = fs.readFileSync(path.join(OUT_DIR, manifest.atlas.gzip.file));
  if (sha256(gz) !== manifest.atlas.gzip.sha256) throw Error('marine fauna atlas.bin.gz sha256 mismatch');
  const raw = zlib.gunzipSync(gz);
  if (sha256(raw) !== manifest.atlas.sha256) throw Error('marine fauna raw sha256 mismatch');
  const words = new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  checkContinuumAtlas(words);
  const types = continuumAtlasTypes(words);
  if (types.length !== MARINE_FAUNA_TYPES.length) throw Error(`Expected ${MARINE_FAUNA_TYPES.length} types in atlas, got ${types.length}`);
  console.log(`OK: ${OUT_DIR} verified (${types.length} prototypes, ${(gz.byteLength / 1024).toFixed(1)} KB gz)`);
}

if (CHECK_ONLY) checkAll();
else await bakeAll();
