#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Bakes every forestmodeler-grown cultivated botanical prototype (grapevine bays, orchard apples, gnarled olives,
// courtyard figs) with real 32-bone damped-spring WIND skeletons into the One Continuum WIND atlas (AGENTS.md rule 3).
//   node scripts/prepare-vineyard-continuum.mjs [--in=/tmp/waterworld-cultivated-botanicals] [--out=assets/vineyard-continuum] [--check]
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { MeshoptSimplifier } from 'meshoptimizer';
import { weldDrawn, bakeClusters, bakeFar, continuumFarFirst } from '../js/continuum-bake.js';
import {
  CONTINUUM_HEADER, CONTINUUM_ATLAS_VERSION, CONTINUUM_TYPE, CONTINUUM_TYPE_WORDS,
  assembleContinuumAtlas, checkContinuumAtlas, continuumAtlasTypes, continuumSourceBytes,
} from '../js/continuum-format.js';
import { CONTINUUM_WIND_BONES, packContinuumWindBones } from '../js/wgsl/continuum-wind.js';
import {
  VINEYARD_CONTINUUM_FORMAT, VINEYARD_CONTINUUM_VERSION, VINEYARD_TYPES, VINEYARD_TYPE_SPECIES,
  VINEYARD_TYPE_SPECIES_ID, VINEYARD_MAT, VINEYARD_CONTINUUM_MATERIAL, VINEYARD_CONTINUUM_ASSETS,
  VINEYARD_WIND_BONE_FLOATS, packVineyardVertex, packVineyardContinuumBody, validateVineyardContinuumManifest,
} from '../js/vineyard-continuum.js';

const CBOT_MAGIC = 0x43424F54;
const CBOT_VERSION = 2;
const LEAF_MASK_SIZE = 64;
const LEAF_SPECIES_LAYER = { grapevine: 0, apple: 1, olive: 2, fig: 3 };

const args = process.argv.slice(2);
const option = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const IN_DIR = option('in', path.join(os.tmpdir(), 'waterworld-cultivated-botanicals'));
const OUT = option('out', path.dirname(VINEYARD_CONTINUUM_ASSETS['manifest.json']));
const CHECK_ONLY = args.includes('--check');

const asBytes = (typed) => Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const clampTo = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const unit3 = (x, y, z, fallback = [0, 1, 0]) => {
  const l = Math.hypot(x, y, z);
  return l > 1e-6 ? [x / l, y / l, z / l] : fallback;
};

// Reference wind dynamics & leaf DAG constants matching scripts/prepare-forest-continuum.mjs.
const REF_PRESSURE = 0.6125 * 10 * 10;
const LEAF_AREAL_DENSITY = 0.6;
const LEAF_OPTICAL_DEPTH = 0.4;
const LEAF_ERROR_SHARE = 0.55;
const SPECIES_WOOD_DENSITY = { grapevine: 680, apple: 720, olive: 860, fig: 620 };

// Loads per-species 64x64 binary alpha masks & mean coverage directly from assets/vineyard-continuum/leaf-albedo.png
// (2x2 grid of 256x256 slices: 0=grapevine, 1=apple, 2=olive, 3=fig) so coarser leaf clusters preserve exact silhouette cover.
const leafMasksCache = new Map();
function leafMaskFor(speciesName) {
  if (leafMasksCache.has(speciesName)) return leafMasksCache.get(speciesName);
  const layer = LEAF_SPECIES_LAYER[speciesName] ?? 0;
  const stripPath = path.join(OUT, 'leaf-albedo.png');
  if (!fs.existsSync(stripPath)) {
    throw Error(`Missing ${stripPath}. Run scripts/pack-vineyard-textures.py first.`);
  }
  const tmp = path.join(os.tmpdir(), `vineyard-leaf-mask-${process.pid}-${layer}.bin`);
  execFileSync('python3', [
    '-I', '-c',
    `import sys;from PIL import Image;im=Image.open(sys.argv[1]).convert('RGBA');t=im.width//2;layer=int(sys.argv[2]);c=layer%2;r=layer//2;crop=im.crop((c*t,r*t,(c+1)*t,(r+1)*t)).split()[3].resize((${LEAF_MASK_SIZE},${LEAF_MASK_SIZE}));open(sys.argv[3],'wb').write(bytes(1 if v>127 else 0 for v in crop.tobytes()))`,
    stripPath, String(layer), tmp,
  ]);
  const bits = new Uint8Array(fs.readFileSync(tmp));
  fs.rmSync(tmp);
  const cover = bits.reduce((n, b) => n + b, 0) / Math.max(1, bits.length);
  const entry = { mask: { size: LEAF_MASK_SIZE, bits }, cover: Math.max(0.10, cover) };
  leafMasksCache.set(speciesName, entry);
  return entry;
}

// Tightens each cluster group's LOD & culling spheres to the actual packed vertices (matches prepare-forest-continuum.mjs).
function tightenClusterSpheres(clusters, position, nests) {
  const key = (error, s) => `${error}|${s.join(',')}`, groups = new Map(), group = () => ({ records: [], children: new Set(), sphere: null });
  const made = clusters.records.map((r) => {
    const k = `${key(r.error, r.lod)}|${r.level}`;
    if (!groups.has(k)) groups.set(k, Object.assign(group(), { key: key(r.error, r.lod), level: r.level }));
    return groups.get(k);
  });
  clusters.records.forEach((r, i) => made[i].records.push(r));
  const makers = new Map();
  for (const g of groups.values()) { if (!makers.has(g.key)) makers.set(g.key, []); makers.get(g.key).push(g); }
  const used = clusters.records.map((r) => {
    if (r.parentError === Infinity) return null;
    const k = key(r.parentError, r.parentLod), above = (makers.get(k) ?? []).filter((g) => g.level > r.level).sort((p, q) => p.level - q.level)[0];
    if (above) return above;
    if (!groups.has(`${k}|gone`)) groups.set(`${k}|gone`, group());
    return groups.get(`${k}|gone`);
  });
  used.forEach((g, i) => g?.children.add(made[i]));
  const each = (r, visit) => { for (let i = 0; i < r.triangles * 3; i++) visit(clusters.order[clusters.indices[r.first + i]]); };
  const sphereAbout = (records) => {
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    for (const r of records) each(r, (v) => { for (let k = 0; k < 3; k++) { low[k] = Math.min(low[k], position[v * 3 + k]); high[k] = Math.max(high[k], position[v * 3 + k]); } });
    const c = low.map((v, k) => (v + high[k]) / 2);
    let radius = 0;
    for (const r of records) each(r, (v) => { radius = Math.max(radius, Math.hypot(position[v * 3] - c[0], position[v * 3 + 1] - c[1], position[v * 3 + 2] - c[2])); });
    return [...c, radius];
  };
  const ballAbout = (records, spheres) => {
    const items = [];
    for (const r of records) each(r, (v) => items.push([position[v * 3], position[v * 3 + 1], position[v * 3 + 2], 0]));
    items.push(...spheres);
    const box = [0, 1, 2].map((k) => (Math.min(...items.map((s) => s[k] - s[3])) + Math.max(...items.map((s) => s[k] + s[3]))) / 2);
    const radius = (c) => Math.max(...items.map((s) => Math.hypot(s[0] - c[0], s[1] - c[1], s[2] - c[2]) + s[3]));
    let c = box.slice(), best = [...box, radius(box)];
    for (let i = 1; i <= 256; i++) {
      let far = items[0], most = -1;
      for (const s of items) { const d = Math.hypot(s[0] - c[0], s[1] - c[1], s[2] - c[2]) + s[3]; if (d > most) { most = d; far = s; } }
      if (most < best[3]) best = [...c, most];
      const d = Math.hypot(far[0] - c[0], far[1] - c[1], far[2] - c[2]) || 1, edge = [0, 1, 2].map((k) => far[k] + ((far[k] - c[k]) / d) * far[3]);
      c = c.map((v, k) => v + (edge[k] - v) / (i + 1));
    }
    return best;
  };
  const sphereOf = (g) => {
    if (g.sphere) return g.sphere;
    if (g.records.some(nests) || (!g.records.length && [...g.children].some((h) => h.records.some(nests)))) {
      return (g.sphere = g.children.size ? ballAbout(g.records, [...g.children].map(sphereOf)) : sphereAbout(g.records));
    }
    const below = new Set(), stack = [g];
    while (stack.length) { const h = stack.pop(); if (below.has(h)) continue; below.add(h); stack.push(...h.children); }
    return (g.sphere = sphereAbout([...below].flatMap((h) => h.records)));
  };
  clusters.records.forEach((r, i) => {
    r.lod = sphereOf(made[i]).slice();
    r.parentLod = used[i] ? sphereOf(used[i]).slice() : r.lod.slice();
    const own = sphereAbout([r]);
    if (own[3] < r.cull[3]) r.cull = own;
  });
}

function towardSegment(px, py, pz, a, b) {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const ab2 = abx * abx + aby * aby + abz * abz;
  const t = ab2 > 1e-8 ? clampTo(((px - a[0]) * abx + (py - a[1]) * aby + (pz - a[2]) * abz) / ab2, 0, 1) : 0;
  const dx = px - a[0] - abx * t, dy = py - a[1] - aby * t, dz = pz - a[2] - abz * t;
  return { d2: dx * dx + dy * dy + dz * dz, t };
}

function spreadPoints(points, k, weight) {
  const n = points.length / 3, chosen = [];
  if (!n || k <= 0) return chosen;
  let first = 0, best = -1;
  for (let i = 0; i < n; i++) {
    const w = weight(i);
    if (w > best) { best = w; first = i; }
  }
  chosen.push(first);
  const near = new Float64Array(n).fill(Infinity);
  while (chosen.length < Math.min(k, n)) {
    const last = chosen[chosen.length - 1];
    let next = -1, score = -1;
    for (let i = 0; i < n; i++) {
      const d2 = (points[i * 3] - points[last * 3]) ** 2
        + (points[i * 3 + 1] - points[last * 3 + 1]) ** 2
        + (points[i * 3 + 2] - points[last * 3 + 2]) ** 2;
      if (d2 < near[i]) near[i] = d2;
      const s = near[i] * weight(i);
      if (s > score) { score = s; next = i; }
    }
    if (next < 0 || score <= 1e-8) break;
    chosen.push(next);
  }
  return chosen;
}

// Reads one binary specimen exported by scripts/bake-cultivated-botanicals.py.
function readSpecimenBin(filePath) {
  const buf = fs.readFileSync(filePath);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const hdr = new Uint32Array(ab, 0, 12);
  if (hdr[0] !== CBOT_MAGIC || hdr[1] !== CBOT_VERSION) {
    throw Error(`${filePath}: invalid CBOT header (${hdr[0].toString(16)} v${hdr[1]})`);
  }
  const [
    , , woodVerts, woodTris, leafVerts, leafTris, fruitVerts, fruitTris, nodeCount, speciesId, isBayFlag, leafVplRaw,
  ] = hdr;
  const leafVpl = leafVplRaw >= 4 && leafVplRaw % 4 === 0 ? leafVplRaw : 8;
  let off = 48;
  const takeF32 = (n) => { const a = new Float32Array(ab, off, n); off += n * 4; return a; };
  const takeU32 = (n) => { const a = new Uint32Array(ab, off, n); off += n * 4; return a; };
  const takeI32 = (n) => { const a = new Int32Array(ab, off, n); off += n * 4; return a; };

  const wood = {
    count: woodVerts, tris: woodTris,
    posNorm: takeF32(woodVerts * 6),
    uv: takeF32(woodVerts * 2),
    attr: takeF32(woodVerts * 4),
    meta: takeU32(woodVerts * 2),
    idx: takeU32(woodTris * 3),
  };
  const leaf = {
    count: leafVerts, tris: leafTris,
    posNorm: takeF32(leafVerts * 6),
    uv: takeF32(leafVerts * 2),
    attr: takeF32(leafVerts * 4),
    meta: takeU32(leafVerts * 3),
    idx: takeU32(leafTris * 3),
  };
  const fruit = {
    count: fruitVerts, tris: fruitTris,
    posNorm: takeF32(fruitVerts * 6),
    uv: takeF32(fruitVerts * 2),
    attr: takeF32(fruitVerts * 4),
    meta: takeU32(fruitVerts * 2),
    idx: takeU32(fruitTris * 3),
  };
  const nodes = {
    count: nodeCount,
    posRad: takeF32(nodeCount * 4),
    info: takeI32(nodeCount * 4),
  };
  if (off !== ab.byteLength) {
    throw Error(`${filePath}: byte length mismatch (read ${off}, total ${ab.byteLength})`);
  }
  return { speciesId, isBay: isBayFlag !== 0, leafVpl, wood, leaf, fruit, nodes };
}

// Measures wood, leaf, and fruit triangle centroids, areas, masses, and aerodynamic drag areas.
function measureWindElements(spec, meta) {
  const woodDensity = SPECIES_WOOD_DENSITY[meta.species] ?? 700;
  const stem = meta.dbhCentimetres ? meta.dbhCentimetres / 200 : (meta.basalRadius || 0.14);
  const woodEls = [], leafEls = [], fruitEls = [];

  const scanTriSet = (part, isWood, isLeaf) => {
    const P = part.posNorm, I = part.idx;
    for (let t = 0; t < part.tris; t++) {
      const i0 = I[t * 3], i1 = I[t * 3 + 1], i2 = I[t * 3 + 2];
      const ax = P[i0 * 6], ay = P[i0 * 6 + 1], az = P[i0 * 6 + 2];
      const bx = P[i1 * 6], by = P[i1 * 6 + 1], bz = P[i1 * 6 + 2];
      const cx = P[i2 * 6], cy = P[i2 * 6 + 1], cz = P[i2 * 6 + 2];
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const area = 0.5 * Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
      if (!(area > 1e-8)) continue;
      const mx = (ax + bx + cx) / 3, my = (ay + by + cy) / 3, mz = (az + bz + cz) / 3;
      const stride = isLeaf ? 3 : 2;
      const mat = part.meta[i0 * stride];
      const nodeId = part.meta[i0 * stride + 1];
      if (isWood) {
        // Trellis stakes do not add aerodynamic drag to flexible bones.
        if (mat === VINEYARD_MAT.STAKE) continue;
        const edge = Math.min(Math.hypot(e1x, e1y, e1z), Math.hypot(e2x, e2y, e2z), Math.hypot(bx - cx, by - cy, bz - cz));
        const r = clampTo(edge * 0.85, 0.004, Math.max(0.06, stem));
        woodEls.push({ x: mx, y: my, z: mz, mass: area * r * 0.5 * woodDensity, drag: area * 0.32, nodeId });
      } else if (isLeaf) {
        leafEls.push({ x: mx, y: my, z: mz, area, nodeId });
      } else {
        fruitEls.push({ x: mx, y: my, z: mz, mass: area * 0.018 * 850, drag: area * 0.42, nodeId });
      }
    }
  };
  scanTriSet(spec.wood, true, false);
  scanTriSet(spec.leaf, false, true);
  scanTriSet(spec.fruit, false, false);

  let sx = 0, sy = 0, sz = 0, sa = 0;
  for (const e of leafEls) { sx += e.x * e.area; sy += e.y * e.area; sz += e.z * e.area; sa += e.area; }
  const crown = sa > 0 ? [sx / sa, sy / sa, sz / sa] : [0, (meta.heightMetres || 1.4) * 0.65, 0];
  const reachOf = (e) => Math.hypot(e.x - crown[0], (e.y - crown[1]) * 0.85, e.z - crown[2]);
  const crownRadius = leafEls.reduce((r, e) => Math.max(r, reachOf(e)), 0.4);
  for (const e of leafEls) {
    e.mass = e.area * LEAF_AREAL_DENSITY;
    e.drag = e.area * Math.exp(-LEAF_OPTICAL_DEPTH * (1 - clampTo(reachOf(e) / crownRadius, 0, 1)) * 2.0) * 0.78;
  }
  return { wood: woodEls, leaves: leafEls, fruits: fruitEls, crown, crownRadius };
}

// Builds a real 32-bone damped-spring skeleton from forestmodeler's skeleton graph + triangle mass/drag moments.
//   - Grapevine bays: bone 0 is PINNED RIGID (stiffness=1e9, maxBend=0) for trellis stakes & lower trunks;
//     bones 1..15 are 15 primary spreading cane bones (5 per vine); bones 16..31 are 16 outer shoot bones.
//   - Orchard trees (apple, olive, fig): 5 trunk spine bones (0..4), 9 scaffold boughs (5..13), 18 crown branchlets (14..31).
function buildCultivatedWindSkeleton(spec, meta) {
  const elements = measureWindElements(spec, meta);
  const { wood, leaves, fruits, crown, crownRadius } = elements;
  const nodes = spec.nodes;
  const H = Math.max(0.8, meta.heightMetres || 1.4);
  const groundY = 0.0;
  const stem = meta.dbhCentimetres ? meta.dbhCentimetres / 100 : Math.max(0.04, (meta.basalRadius || 0.15) * 1.4);
  const bones = [];
  const pushBone = (parent, group, pivot, tip, radius, along, vineIdx = -1, rigid = false) => {
    bones.push({ parent, group, pivot, tip, radius, along, vineIdx, rigid });
  };

  if (spec.isBay) {
    // Bone 0: rigid pinned trellis + lower-trunk root anchor (maxBend = 0 -> identity in vineyardWindStep).
    pushBone(-1, 0, [0, 0, 0], [0, 0.42, 0], 0.08, 0.0, -1, true);

    // Collect vine anchor centres (x of root trunk for vine 0, 1, 2).
    const vineCenters = [[-1.15, 0.45, 0], [0.0, 0.45, 0], [1.15, 0.45, 0]];
    for (let vi = 0; vi < 3; vi++) {
      let sx = 0, sy = 0, sz = 0, cnt = 0;
      for (let n = 1; n < nodes.count; n++) {
        if (nodes.info[n * 4 + 2] !== vi) continue;
        const py = nodes.posRad[n * 4 + 1];
        if (py >= 0.30 && py <= 0.62) {
          sx += nodes.posRad[n * 4]; sy += py; sz += nodes.posRad[n * 4 + 2]; cnt++;
        }
      }
      if (cnt > 0) vineCenters[vi] = [sx / cnt, sy / cnt, sz / cnt];
    }

    // Bones 1..15 (group 1, parent = 0): 5 primary spreading cordon/cane bones per grapevine.
    const primaryByVine = [[], [], []];
    for (let vi = 0; vi < 3; vi++) {
      const c = vineCenters[vi];
      const cand = [], rads = [];
      for (let n = 1; n < nodes.count; n++) {
        if (nodes.info[n * 4 + 2] !== vi) continue;
        const px = nodes.posRad[n * 4], py = nodes.posRad[n * 4 + 1], pz = nodes.posRad[n * 4 + 2];
        if (py < 0.44) continue;
        const r = Math.hypot(px - c[0], py - c[1], pz - c[2]);
        if (r > 0.14) { cand.push(px, py, pz); rads.push(r); }
      }
      const chosen = spreadPoints(cand, 5, (i) => 0.25 + rads[i]);
      for (let k = 0; k < 5; k++) {
        let tx, ty, tz;
        if (chosen.length) {
          const idx = chosen[k % chosen.length] * 3;
          tx = cand[idx]; ty = cand[idx + 1]; tz = cand[idx + 2];
        } else {
          const ang = (k / 5) * Math.PI * 2;
          tx = c[0] + Math.cos(ang) * 0.45; ty = c[1] + 0.45; tz = Math.sin(ang) * 0.28;
        }
        const pivot = [c[0] + (tx - c[0]) * 0.18, Math.max(0.42, c[1] + (ty - c[1]) * 0.12), c[2] + (tz - c[2]) * 0.15];
        const tip = [pivot[0] + (tx - pivot[0]) * 0.62, Math.max(pivot[1] + 0.08, pivot[1] + (ty - pivot[1]) * 0.62), pivot[2] + (tz - pivot[2]) * 0.62];
        primaryByVine[vi].push(bones.length);
        pushBone(0, 1, pivot, tip, 0.020, 0.52, vi, false);
      }
    }

    // Bones 16..31 (group 2): 16 flexible outer shoot/arching cane tips (5, 6, 5 across the 3 vines).
    const shootsPerVine = [5, 6, 5];
    for (let vi = 0; vi < 3; vi++) {
      const c = vineCenters[vi];
      const cand = [], rads = [];
      for (let i = 0; i < leaves.length; i += Math.max(1, Math.floor(leaves.length / 1800))) {
        const e = leaves[i];
        const ni = e.nodeId < nodes.count ? e.nodeId : 0;
        if (nodes.info[ni * 4 + 2] !== vi) continue;
        cand.push(e.x, e.y, e.z);
        rads.push(Math.hypot(e.x - c[0], (e.y - 0.72) * 0.8, e.z - c[2]));
      }
      const count = shootsPerVine[vi];
      const chosen = spreadPoints(cand, count, (i) => 0.20 + rads[i]);
      const pList = primaryByVine[vi];
      for (let m = 0; m < count; m++) {
        let tx, ty, tz;
        if (chosen.length) {
          const idx = chosen[m % chosen.length] * 3;
          tx = cand[idx]; ty = cand[idx + 1]; tz = cand[idx + 2];
        } else {
          const ang = (m / count) * Math.PI * 2;
          tx = c[0] + Math.cos(ang) * 0.55; ty = 1.15; tz = Math.sin(ang) * 0.36;
        }
        let parent = pList[0], bestD2 = Infinity, anchor = bones[parent].tip;
        for (const bIdx of pList) {
          const b = bones[bIdx];
          const seg = towardSegment(tx, ty, tz, b.pivot, b.tip);
          const t = Math.max(0.42, seg.t);
          const a = [0, 1, 2].map((j) => b.pivot[j] + (b.tip[j] - b.pivot[j]) * t);
          const d2 = (tx - a[0]) ** 2 + (ty - a[1]) ** 2 + (tz - a[2]) ** 2;
          if (d2 < bestD2) { bestD2 = d2; parent = bIdx; anchor = a; }
        }
        pushBone(parent, 2, anchor, [tx, ty, tz], 0.010, 0.90, vi, false);
      }
    }
  } else {
    // Orchard tree (apple, olive, fig): 5 trunk spine bones (0..4), 9 scaffold boughs (5..13), 18 crown branchlets (14..31).
    const heights = [0, 0.14, 0.30, 0.48, 0.66, 0.84], spine = [];
    let cx = 0, cz = 0;
    heights.forEach((f, s) => {
      const y = groundY + f * H, band = 0.09 * H;
      const reach = s === 0 ? Math.max(0.55, stem * 1.8) : Math.max(0.40, crownRadius * (0.24 + 0.12 * s));
      let x = 0, z = 0, w = 0;
      for (const e of wood) {
        const r = Math.hypot(e.x - cx, e.z - cz);
        if (Math.abs(e.y - y) <= band && r <= reach) {
          const k = e.mass / (0.05 + r);
          x += e.x * k; z += e.z * k; w += k;
        }
      }
      if (w > 0) { cx = x / w; cz = z / w; }
      spine.push([cx, y, cz]);
    });
    [0.08, 0.24, 0.44, 0.68, 0.90].forEach((along, b) => {
      pushBone(b - 1, 0, spine[b], spine[b + 1], Math.max(0.018, stem * 0.5 * (1 - 0.55 * (b / 5))), along);
    });
    const spineAt = (y) => {
      const f = clampTo((y - groundY) / H, 0, heights[5]);
      for (let b = 0; b < 5; b++) {
        if (f <= heights[b + 1] || b === 4) {
          const u = clampTo((f - heights[b]) / Math.max(1e-4, heights[b + 1] - heights[b]), 0, 1);
          return {
            b,
            x: spine[b][0] + (spine[b + 1][0] - spine[b][0]) * u,
            y: spine[b][1] + (spine[b + 1][1] - spine[b][1]) * u,
            z: spine[b][2] + (spine[b + 1][2] - spine[b][2]) * u,
          };
        }
      }
      return { b: 4, x: spine[5][0], y: spine[5][1], z: spine[5][2] };
    };

    const candidates = [], radial = [];
    for (let n = 0; n < nodes.count; n++) {
      const px = nodes.posRad[n * 4], py = nodes.posRad[n * 4 + 1], pz = nodes.posRad[n * 4 + 2];
      if (py < groundY + 0.16 * H) continue;
      const s = spineAt(py), r = Math.hypot(px - s.x, pz - s.z);
      if (r > Math.max(stem * 0.85, crownRadius * 0.16)) { candidates.push(px, py, pz); radial.push(r); }
    }
    for (let i = 0; i < leaves.length; i += Math.max(1, Math.floor(leaves.length / 1800))) {
      const e = leaves[i], s = spineAt(e.y), r = Math.hypot(e.x - s.x, e.z - s.z);
      if (r > crownRadius * 0.22) { candidates.push(e.x, e.y, e.z); radial.push(r); }
    }
    const boughs = spreadPoints(candidates, 9, (i) => 0.35 + radial[i]);
    for (let s = 0; s < 9; s++) {
      const at = boughs[s % Math.max(1, boughs.length)];
      const [sx, sy, sz] = candidates.length
        ? candidates.slice(at * 3, at * 3 + 3)
        : [crown[0] + Math.cos((s / 9) * Math.PI * 2) * crownRadius * 0.7, groundY + (0.35 + 0.45 * ((s % 3) / 2)) * H, crown[2] + Math.sin((s / 9) * Math.PI * 2) * crownRadius * 0.7];
      const seed = spineAt(sy);
      const forkY = clampTo(sy - Math.hypot(sx - seed.x, sz - seed.z) * 0.32, groundY + 0.14 * H, groundY + 0.80 * H);
      const fork = spineAt(forkY);
      const out = unit3(sx - fork.x, 0, sz - fork.z, [1, 0, 0]);
      const collar = Math.max(0.012, stem * 0.30 * (1 - 0.5 * ((forkY - groundY) / H)));
      const pivot = [fork.x + out[0] * collar, fork.y, fork.z + out[2] * collar];
      const tip = [pivot[0] + (sx - pivot[0]) * 0.58, pivot[1] + (sy - pivot[1]) * 0.58, pivot[2] + (sz - pivot[2]) * 0.58];
      pushBone(fork.b, 1, pivot, tip, Math.max(0.010, stem * 0.16), 0.52);
    }

    const twigs = [], twigRadial = [];
    for (let i = 0; i < leaves.length; i += Math.max(1, Math.floor(leaves.length / 2400))) {
      const e = leaves[i], s = spineAt(e.y);
      twigs.push(e.x, e.y, e.z);
      twigRadial.push(Math.hypot(e.x - s.x, (e.y - crown[1]) * 0.6, e.z - s.z));
    }
    const tips = spreadPoints(twigs, 18, (i) => 0.25 + twigRadial[i]);
    for (let m = 0; m < 18; m++) {
      const at = tips[m % Math.max(1, tips.length)];
      const [tx, ty, tz] = twigs.length
        ? twigs.slice(at * 3, at * 3 + 3)
        : [crown[0] + Math.cos((m / 18) * Math.PI * 2) * crownRadius * 0.9, groundY + (0.3 + 0.6 * ((m % 4) / 3)) * H, crown[2] + Math.sin((m / 18) * Math.PI * 2) * crownRadius * 0.9];
      let parent = 5, near = Infinity, anchor = bones[5].tip;
      for (let b = 5; b <= 13; b++) {
        const t = Math.max(0.45, towardSegment(tx, ty, tz, bones[b].pivot, bones[b].tip).t);
        const a = [0, 1, 2].map((k) => bones[b].pivot[k] + (bones[b].tip[k] - bones[b].pivot[k]) * t);
        const d2 = (tx - a[0]) ** 2 + (ty - a[1]) ** 2 + (tz - a[2]) ** 2;
        if (d2 < near) { near = d2; parent = b; anchor = a; }
      }
      pushBone(parent, 2, anchor, [tx, ty, tz], Math.max(0.005, stem * 0.05), 0.90);
    }
  }

  if (bones.length > CONTINUUM_WIND_BONES || bones.some((b, i) => !(b.parent < i))) {
    throw Error(`${meta.name}: skeleton bone ordering invalid (${bones.length} bones)`);
  }

  // Accumulate mass, drag, and center-of-pressure moments per bone and propagate up to parents.
  const B = bones.length;
  const mass = new Float64Array(B), drag = new Float64Array(B);
  const massAt = new Float64Array(B * 3), dragAt = new Float64Array(B * 3);
  const woodDensity = SPECIES_WOOD_DENSITY[meta.species] ?? 700;

  const nearestBone = (x, y, z, leaf, vineIdx = -1) => {
    let best = spec.isBay ? 1 : 0, score = Infinity;
    for (let i = 0; i < B; i++) {
      const b = bones[i];
      if (spec.isBay) {
        if (i === 0) continue;
        if (vineIdx >= 0 && b.vineIdx !== vineIdx) continue;
      } else if (leaf && b.group === 0 && y > groundY + 0.30 * H) {
        continue;
      }
      const s = Math.max(0, Math.sqrt(towardSegment(x, y, z, b.pivot, b.tip).d2) - b.radius)
        * (leaf ? (b.group === 2 ? 0.88 : b.group === 1 ? 0.96 : 1.15) : 1.0);
      if (s < score) { score = s; best = i; }
    }
    return best;
  };
  const addMoment = (b, x, y, z, m, d) => {
    mass[b] += m; drag[b] += d;
    massAt[b * 3] += x * m; massAt[b * 3 + 1] += y * m; massAt[b * 3 + 2] += z * m;
    dragAt[b * 3] += x * d; dragAt[b * 3 + 1] += y * d; dragAt[b * 3 + 2] += z * d;
  };
  for (const e of wood) {
    const vi = spec.isBay && e.nodeId < nodes.count ? nodes.info[e.nodeId * 4 + 2] : -1;
    if (spec.isBay && e.y < 0.42) continue;
    addMoment(nearestBone(e.x, e.y, e.z, false, vi), e.x, e.y, e.z, e.mass, e.drag);
  }
  for (const e of leaves) {
    const vi = spec.isBay && e.nodeId < nodes.count ? nodes.info[e.nodeId * 4 + 2] : -1;
    addMoment(nearestBone(e.x, e.y, e.z, true, vi), e.x, e.y, e.z, e.mass, e.drag);
  }
  for (const e of fruits) {
    const vi = spec.isBay && e.nodeId < nodes.count ? nodes.info[e.nodeId * 4 + 2] : -1;
    addMoment(nearestBone(e.x, e.y, e.z, false, vi), e.x, e.y, e.z, e.mass, e.drag);
  }
  bones.forEach((b, i) => {
    if (b.rigid) return;
    const len = Math.max(0.08, Math.hypot(b.tip[0] - b.pivot[0], b.tip[1] - b.pivot[1], b.tip[2] - b.pivot[2]));
    const mid = [0, 1, 2].map((k) => (b.pivot[k] + b.tip[k]) * 0.5);
    const m = Math.max(0, Math.PI * b.radius * b.radius * len * woodDensity * 0.35 - mass[i]);
    const d = Math.max(0, Math.max(0.015, b.radius * len) - drag[i]);
    addMoment(i, mid[0], mid[1], mid[2], m, d);
  });
  for (let i = B - 1; i > 0; i--) {
    const q = bones[i].parent;
    if (q < 0 || bones[q].rigid) continue;
    mass[q] += mass[i]; drag[q] += drag[i];
    for (let k = 0; k < 3; k++) { massAt[q * 3 + k] += massAt[i * 3 + k]; dragAt[q * 3 + k] += dragAt[i * 3 + k]; }
  }

  const totalMass = Math.max(0.5, mass.reduce((a, b) => a + b, 0));
  const slender = clampTo(H / Math.max(stem, 0.038 * H), 8, 85);
  const omega0 = spec.isBay
    ? 4.2
    : clampTo(((2 * Math.PI * 1.15) / Math.sqrt(Math.max(1.2, H))) * (30 / slender) ** 0.18, 1.4, 7.2);

  const rest = new Float32Array(CONTINUUM_WIND_BONES * VINEYARD_WIND_BONE_FLOATS);
  bones.forEach((b, i) => {
    const axis = unit3(b.tip[0] - b.pivot[0], b.tip[1] - b.pivot[1], b.tip[2] - b.pivot[2]);
    const flags = ((b.parent + 1) | (b.group << 6) | (1 << 8));
    if (b.rigid) {
      // Pinned trellis stake & anchored vine root bone: maxBend = 0, drag = 0, stiffness = 1e9.
      rest.set([...b.pivot, flags, ...axis, 0.0, 0, 0.4, 0, 0.0, 1e9, 8.0, 0.5, 0.0], i * 16);
      return;
    }
    const len = Math.max(0.06, Math.hypot(b.tip[0] - b.pivot[0], b.tip[1] - b.pivot[1], b.tip[2] - b.pivot[2]));
    const lever = [0, 1, 2].map((k) => (drag[i] > 1e-6 ? dragAt[i * 3 + k] / drag[i] - b.pivot[k] : (b.tip[k] - b.pivot[k]) * 0.5));
    if (Math.abs(lever[1]) < 0.24 * len) lever[1] = (lever[1] >= 0 ? 1 : -1) * 0.24 * len;
    const torque = Math.max(0.12, REF_PRESSURE * drag[i] * Math.max(0.08, Math.hypot(...lever)));
    let bend, omega, damping, most;
    if (spec.isBay) {
      if (b.group === 1) {
        bend = 0.072;
        omega = omega0 * (1.35 + 0.35 * ((i % 5) / 4));
        damping = 0.28;
        most = 0.34;
      } else {
        bend = 0.135;
        omega = omega0 * (2.15 + 0.45 * ((i % 6) / 5));
        damping = 0.24;
        most = 0.46;
      }
    } else if (b.group === 0) {
      bend = (0.005 + 0.017 * b.along) * (slender / 30) ** 0.65;
      omega = omega0 * (0.92 + 0.36 * b.along);
      damping = 0.30;
      most = 0.18 * (0.42 + 0.78 * b.along);
    } else if (b.group === 1) {
      const stiffScale = meta.species === 'olive' ? 0.82 : meta.species === 'fig' ? 1.08 : 1.0;
      bend = 0.052 * stiffScale * (slender / 30) ** 0.30;
      omega = omega0 * 2.15 * (0.08 / clampTo(mass[i] / totalMass, 0.005, 0.5)) ** 0.12;
      damping = 0.26;
      most = 0.30;
    } else {
      bend = 0.098 * (slender / 30) ** 0.22;
      omega = omega0 * 3.95 * (0.02 / clampTo(mass[i] / totalMass, 0.001, 0.2)) ** 0.14;
      damping = 0.22;
      most = 0.42;
    }
    rest.set([
      ...b.pivot, flags,
      ...axis, b.along,
      ...lever, drag[i],
      Math.max(1.2, torque / Math.max(bend, 0.002)), clampTo(omega, 1.0, 16.5), damping, most,
    ], i * 16);
  });

  return {
    bones, isBay: spec.isBay, groundY, H,
    rest: Array.from(rest, (v) => +v.toPrecision(7)),
    summary: {
      bones: B,
      heightMetres: +H.toFixed(2),
      slenderness: +slender.toFixed(2),
      massKg: +totalMass.toFixed(1),
      dragM2: +drag.reduce((a, b) => a + b, 0).toFixed(2),
      frequencyHz: +(omega0 / (2 * Math.PI)).toFixed(3),
    },
  };
}

// Smooth 2-bone capsule skinning over a skeleton (optionally restricted to one vine inside a 3-vine bay).
function windSkin(skeleton, x, y, z, leaf = false, vineIdx = -1) {
  const { bones, isBay, groundY, H } = skeleton;
  if (isBay) {
    if (!leaf && y <= 0.42) return { bone0: 0, bone1: 0, weight0: 1 };
  } else if (!leaf && y <= groundY + Math.min(0.32, 0.045 * H)) {
    return { bone0: 0, bone1: 0, weight0: 1 };
  }
  let b0 = isBay ? 1 : 0, b1 = b0, d0 = Infinity, d1 = Infinity, d2 = Infinity;
  for (let i = 0; i < bones.length; i++) {
    const b = bones[i];
    if (isBay) {
      if (i === 0) continue;
      if (vineIdx >= 0 && b.vineIdx !== vineIdx) continue;
    }
    const s = Math.max(0.01, Math.sqrt(towardSegment(x, y, z, b.pivot, b.tip).d2 + 0.025) - Math.min(b.radius * 0.65, 0.14))
      * (!isBay && leaf && b.group === 0 && y > groundY + 0.30 * H ? 1.35 : 1.0)
      + i * 1e-6;
    if (s < d0) { d2 = d1; d1 = d0; b1 = b0; d0 = s; b0 = i; }
    else if (s < d1) { d2 = d1; d1 = s; b1 = i; }
    else if (s < d2) d2 = s;
  }
  if (!Number.isFinite(d1) || b0 === b1) return { bone0: b0, bone1: b0, weight0: 1 };
  const ref = Number.isFinite(d2) ? d2 : d1 + 1;
  const u0 = Math.max(0, ref - d0) ** 1.35, u1 = Math.max(0, ref - d1) ** 1.35;
  if (u0 + u1 <= 1e-7) return { bone0: b0, bone1: b1, weight0: 0.5 };
  const weight0 = clampTo(u0 / (u0 + u1), 0.5, 1);
  return weight0 > 0.996 ? { bone0: b0, bone1: b0, weight0: 1 } : { bone0: b0, bone1: b1, weight0 };
}

function packKindMeta(ao, tone, exposure) {
  const a = Math.max(0, Math.min(63, Math.round(ao * 63)));
  const t = Math.max(0, Math.min(31, Math.round(tone * 31)));
  const e = Math.max(0, Math.min(15, Math.round(exposure * 15)));
  return a + t * 64 + e * 2048;
}

function unpackFarKindWord(mat, packed, speciesId) {
  const m = Math.max(0, Math.min(255, Math.round(mat)));
  const p = Math.max(0, Math.round(packed));
  const ao = Math.min(255, Math.round(((p & 63) / 63) * 255));
  const tone = Math.min(255, Math.round((((p >> 6) & 31) / 31) * 255));
  return (m | (ao << 8) | (tone << 16) | ((speciesId & 15) << 24)) >>> 0;
}

function meanAlbedoForMat(mat) {
  switch (mat) {
    case VINEYARD_MAT.BARK: return [0.045, 0.030, 0.020, 0];
    case VINEYARD_MAT.STAKE: return [0.088, 0.068, 0.048, 0];
    case VINEYARD_MAT.CANE: return [0.062, 0.082, 0.024, 0];
    case VINEYARD_MAT.BARK_APPLE: return [0.058, 0.048, 0.038, 0];
    case VINEYARD_MAT.BARK_OLIVE: return [0.086, 0.080, 0.070, 0];
    case VINEYARD_MAT.BARK_FIG: return [0.108, 0.102, 0.094, 0];
    case VINEYARD_MAT.LEAF_VINE: return [0.036, 0.096, 0.014, 1];
    case VINEYARD_MAT.LEAF_APPLE: return [0.034, 0.092, 0.015, 1];
    case VINEYARD_MAT.LEAF_OLIVE: return [0.052, 0.080, 0.034, 1];
    case VINEYARD_MAT.LEAF_FIG: return [0.028, 0.084, 0.013, 1];
    case VINEYARD_MAT.GRAPE: return [0.030, 0.016, 0.050, 0];
    case VINEYARD_MAT.APPLE: return [0.280, 0.082, 0.024, 0];
    case VINEYARD_MAT.OLIVE: return [0.032, 0.038, 0.020, 0];
    case VINEYARD_MAT.FIG: return [0.084, 0.032, 0.038, 0];
    default: return [0.040, 0.088, 0.016, 1];
  }
}

async function bakeOnePrototype(variant, spec, meta) {
  const t0 = Date.now();
  const speciesName = VINEYARD_TYPE_SPECIES[variant];
  const speciesId = VINEYARD_TYPE_SPECIES_ID[variant];
  const skeleton = buildCultivatedWindSkeleton(spec, meta);

  // Precompute exact bone skin for every skeleton node so leaves & fruits lock 100% onto their parent branch!
  const nodes = spec.nodes;
  const nodeSkins = new Array(nodes.count);
  const nodeLeafSkins = new Array(nodes.count);
  for (let n = 0; n < nodes.count; n++) {
    const nx = nodes.posRad[n * 4], ny = nodes.posRad[n * 4 + 1], nz = nodes.posRad[n * 4 + 2];
    const vineIdx = nodes.info[n * 4 + 2];
    const pinned = nodes.info[n * 4 + 3] !== 0;
    if (pinned || (spec.isBay && (n === 0 || ny < 0.44))) {
      nodeSkins[n] = { bone0: 0, bone1: 0, weight0: 1 };
      // Leaves sprouting near a low cordon still sway gently with their vine's nearest cane bone (unified per node).
      nodeLeafSkins[n] = spec.isBay ? windSkin(skeleton, nx, ny, nz, true, vineIdx) : nodeSkins[n];
    } else {
      nodeSkins[n] = windSkin(skeleton, nx, ny, nz, false, vineIdx);
      nodeLeafSkins[n] = nodeSkins[n];
    }
  }

  // Unified source vertex table: [wood vertices, leaf vertices, fruit vertices].
  const W = spec.wood.count, L = spec.leaf.count, F = spec.fruit.count;
  const totalVerts = W + L + F;
  const totalTris = spec.wood.tris + spec.leaf.tris + spec.fruit.tris;
  if (L > 0 && L % spec.leafVpl !== 0) {
    throw Error(`${VINEYARD_TYPES[variant]}: leaf vertex count ${L} is not a multiple of leafVpl ${spec.leafVpl}`);
  }

  const srcMat = new Uint8Array(totalVerts);
  const srcAO = new Float32Array(totalVerts);
  const srcTone = new Float32Array(totalVerts);
  const srcExp = new Float32Array(totalVerts);
  const srcUV = new Float32Array(totalVerts * 2);
  const srcLeafFlag = new Uint8Array(totalVerts);
  const srcFruitFlag = new Uint8Array(totalVerts);
  const srcWind = new Uint32Array(totalVerts);

  const skinOfNode = (nid, x, y, z, leaf) => (
    nid >= 0 && nid < nodes.count ? (leaf ? nodeLeafSkins[nid] : nodeSkins[nid]) : windSkin(skeleton, x, y, z, leaf, -1)
  );

  // Populate wood source vertices
  for (let v = 0; v < W; v++) {
    const mat = spec.wood.meta[v * 2], nid = spec.wood.meta[v * 2 + 1];
    const x = spec.wood.posNorm[v * 6], y = spec.wood.posNorm[v * 6 + 1], z = spec.wood.posNorm[v * 6 + 2];
    srcMat[v] = mat;
    srcAO[v] = spec.wood.attr[v * 4];
    srcTone[v] = spec.wood.attr[v * 4 + 1];
    srcExp[v] = spec.wood.attr[v * 4 + 2];
    srcUV[v * 2] = spec.wood.uv[v * 2];
    srcUV[v * 2 + 1] = spec.wood.uv[v * 2 + 1];
    const skin = (mat === VINEYARD_MAT.STAKE || (spec.isBay && y < 0.44))
      ? { bone0: 0, bone1: 0, weight0: 1 }
      : skinOfNode(nid, x, y, z, false);
    srcWind[v] = packContinuumWindBones({ ...skin, leaf: false, along: 0, phase: 0 });
  }

  // Populate leaf source vertices — EVERY vertex of a leaf shares exact (bone0, bone1, weight0, phase)
  // so continuumLeafLot assigns one unified lot per leaf and petiole never tears from its twig!
  let nodeLockedLeaves = 0;
  const leafPos = new Float32Array(L * 3);
  const leafNrm = new Float32Array(L * 3);
  const leafUV = new Float32Array(L * 2);
  for (let v = 0; v < L; v++) {
    const dst = W + v;
    const mat = spec.leaf.meta[v * 3], nid = spec.leaf.meta[v * 3 + 1], lid = spec.leaf.meta[v * 3 + 2];
    const x = spec.leaf.posNorm[v * 6], y = spec.leaf.posNorm[v * 6 + 1], z = spec.leaf.posNorm[v * 6 + 2];
    leafPos[v * 3] = x; leafPos[v * 3 + 1] = y; leafPos[v * 3 + 2] = z;
    leafNrm[v * 3] = spec.leaf.posNorm[v * 6 + 3]; leafNrm[v * 3 + 1] = spec.leaf.posNorm[v * 6 + 4]; leafNrm[v * 3 + 2] = spec.leaf.posNorm[v * 6 + 5];
    leafUV[v * 2] = spec.leaf.uv[v * 2]; leafUV[v * 2 + 1] = spec.leaf.uv[v * 2 + 1];
    srcUV[dst * 2] = spec.leaf.uv[v * 2]; srcUV[dst * 2 + 1] = spec.leaf.uv[v * 2 + 1];
    srcMat[dst] = mat;
    srcAO[dst] = spec.leaf.attr[v * 4];
    srcTone[dst] = spec.leaf.attr[v * 4 + 1];
    srcExp[dst] = spec.leaf.attr[v * 4 + 2];
    srcLeafFlag[dst] = 1;
    const along = spec.leaf.attr[v * 4 + 3];
    const phase = ((lid * 0.6180339887) % 1 + 1) % 1;
    if (nid >= 0 && nid < nodes.count) nodeLockedLeaves++;
    const skin = skinOfNode(nid, x, y, z, true);
    srcWind[dst] = packContinuumWindBones({ ...skin, leaf: true, along, phase });
  }

  // Populate fruit source vertices — locked to their exact bearing node, leaf: false (sway smoothly without papery flutter!).
  for (let v = 0; v < F; v++) {
    const dst = W + L + v;
    const mat = spec.fruit.meta[v * 2], nid = spec.fruit.meta[v * 2 + 1];
    const x = spec.fruit.posNorm[v * 6], y = spec.fruit.posNorm[v * 6 + 1], z = spec.fruit.posNorm[v * 6 + 2];
    srcMat[dst] = mat;
    srcAO[dst] = spec.fruit.attr[v * 4];
    srcTone[dst] = spec.fruit.attr[v * 4 + 1];
    srcExp[dst] = spec.fruit.attr[v * 4 + 2];
    srcUV[dst * 2] = spec.fruit.uv[v * 2];
    srcUV[dst * 2 + 1] = spec.fruit.uv[v * 2 + 1];
    srcFruitFlag[dst] = 1;
    let skin = skinOfNode(nid, x, y, z, false);
    if (spec.isBay && skin.bone0 === 0 && skin.bone1 === 0 && y > 0.42) {
      skin = skinOfNode(nid, x, y, z, true);
    }
    srcWind[dst] = packContinuumWindBones({ ...skin, leaf: false, along: 0, phase: 0 });
  }

  // Build unindexed triangle soup for wood+fruit (bark/fruit DAG) and for the whole specimen (far wrap & optics).
  const wfTris = spec.wood.tris + spec.fruit.tris;
  const wfVertices = new Float32Array(wfTris * 24);
  const wfParts = new Uint32Array(wfTris);
  const wfCorners = new Uint32Array(wfTris * 3);

  const allVertices = new Float32Array(totalTris * 24);
  const allParts = new Uint32Array(totalTris);
  const allCorners = new Uint32Array(totalTris * 3);
  const triMat = new Uint8Array(totalTris);
  let wfCursor = 0, allCursor = 0;

  const appendPart = (partData, vOffset, partId, intoWF) => {
    const P = partData.posNorm, I = partData.idx;
    for (let t = 0; t < partData.tris; t++) {
      allParts[allCursor] = partId;
      if (intoWF) wfParts[wfCursor] = partId;
      for (let k = 0; k < 3; k++) {
        const lv = I[t * 3 + k];
        const gv = vOffset + lv;
        const aDst = (allCursor * 3 + k) * 8;
        const px = P[lv * 6], py = P[lv * 6 + 1], pz = P[lv * 6 + 2];
        const nx = P[lv * 6 + 3], ny = P[lv * 6 + 4], nz = P[lv * 6 + 5];
        const m = srcMat[gv], km = packKindMeta(srcAO[gv], srcTone[gv], srcExp[gv]);
        allVertices[aDst] = px; allVertices[aDst + 1] = py; allVertices[aDst + 2] = pz;
        allVertices[aDst + 3] = nx; allVertices[aDst + 4] = ny; allVertices[aDst + 5] = nz;
        allVertices[aDst + 6] = m; allVertices[aDst + 7] = km;
        allCorners[allCursor * 3 + k] = gv;
        if (intoWF) {
          const wDst = (wfCursor * 3 + k) * 8;
          wfVertices[wDst] = px; wfVertices[wDst + 1] = py; wfVertices[wDst + 2] = pz;
          wfVertices[wDst + 3] = nx; wfVertices[wDst + 4] = ny; wfVertices[wDst + 5] = nz;
          wfVertices[wDst + 6] = m; wfVertices[wDst + 7] = km;
          wfCorners[wfCursor * 3 + k] = gv;
        }
      }
      triMat[allCursor] = srcMat[vOffset + I[t * 3]];
      allCursor++;
      if (intoWF) wfCursor++;
    }
  };
  appendPart(spec.wood, 0, 0, true);
  appendPart(spec.leaf, W, 1, false);
  appendPart(spec.fruit, W + L, 2, true);

  const woodFruitBody = {
    id: variant,
    name: VINEYARD_TYPES[variant],
    vertices: wfVertices,
    triangles: wfTris,
    parts: wfParts,
    corners: wfCorners,
    closed: false,
    snap: false,
  };
  const { mask: speciesLeafMask, cover: leafCover } = leafMaskFor(speciesName);
  const wholeBody = {
    id: variant,
    name: VINEYARD_TYPES[variant],
    vertices: allVertices,
    triangles: totalTris,
    parts: allParts,
    corners: allCorners,
    closed: false,
    snap: false,
    optics: {
      cover: (t) => (allParts[t] === 1 ? leafCover : 1.0),
      albedo: (t) => meanAlbedoForMat(triMat[t]),
    },
  };

  // Bake wood + fruit through meshoptimizer cluster DAG and arched anatomical leaf cutout cards through the forest
  // coverage-calibrated leaf growth DAG (third_party/threejs-nanites/dag/leaves.ts + 64x64 alpha mask).
  await MeshoptSimplifier.ready;
  const weldedWF = weldDrawn(woodFruitBody);
  const wfUV = new Float32Array(weldedWF.count * 2);
  for (let v = 0; v < weldedWF.count; v++) {
    const gv = weldedWF.corner[v];
    wfUV[v * 2] = srcUV[gv * 2];
    wfUV[v * 2 + 1] = srcUV[gv * 2 + 1];
  }
  const clusters = await bakeClusters(weldedWF, {
    uv: wfUV,
    leaves: L > 0 ? { pos: leafPos, nrm: leafNrm, uv: leafUV, vpl: spec.leafVpl, mask: speciesLeafMask, error: LEAF_ERROR_SHARE, part: 1 } : null,
  });

  const LV = clusters.leafVertices;
  // Keep coarse LOD leaf-growth cards above ground clearance so orchard crowns never push quantization lowY underground.
  if (!spec.isBay && LV.position.length > L * 3) {
    const coarseFloor = speciesName === 'fig' ? 0.35 : 0.45;
    for (let i = L; i < LV.position.length / 3; i++) {
      if (LV.position[i * 3 + 1] < coarseFloor) LV.position[i * 3 + 1] = coarseFloor;
    }
  }
  const WCount = weldedWF.count;
  const allCount = WCount + LV.source.length;
  const position = new Float32Array(allCount * 3);
  const normal = new Float32Array(allCount * 3);
  position.set(weldedWF.position);
  position.set(LV.position, WCount * 3);
  normal.set(weldedWF.normal);
  normal.set(LV.normal, WCount * 3);
  tightenClusterSpheres(clusters, position, (r) => clusters.order[clusters.indices[r.first]] < WCount);

  const weldedWhole = weldDrawn(wholeBody);
  const far = bakeFar(wholeBody, weldedWhole);
  continuumFarFirst(clusters, far);

  // Far-body wind skinning: smoothly sway far body along the same skeleton bones so handoff stays lockstep!
  const farWind = (i) => {
    const x = far.position[i * 3], y = far.position[i * 3 + 1], z = far.position[i * 3 + 2];
    const leaf = spec.isBay ? y > 0.44 : y > skeleton.groundY + 0.30 * skeleton.H;
    const vineIdx = spec.isBay ? (x < -0.58 ? 0 : x > 0.58 ? 2 : 1) : -1;
    return packContinuumWindBones({ ...windSkin(skeleton, x, y, z, leaf, vineIdx), leaf: false });
  };

  const sourceOf = (v) => (v < WCount ? weldedWF.corner[v] : W + LV.source[v - WCount]);
  const uvOf = (v) => (v < WCount ? [wfUV[v * 2], wfUV[v * 2 + 1]] : [LV.uv[(v - WCount) * 2], LV.uv[(v - WCount) * 2 + 1]]);
  const uvLow = [Infinity, Infinity], uvHigh = [-Infinity, -Infinity];
  for (const v of clusters.order) {
    const uv = uvOf(v);
    for (let k = 0; k < 2; k++) { uvLow[k] = Math.min(uvLow[k], uv[k]); uvHigh[k] = Math.max(uvHigh[k], uv[k]); }
  }
  if (!Number.isFinite(uvLow[0])) { uvLow[0] = 0; uvLow[1] = 0; uvHigh[0] = 1; uvHigh[1] = 1; }
  const uvRange = [uvLow[0], uvLow[1], Math.max(uvHigh[0] - uvLow[0], 1e-3), Math.max(uvHigh[1] - uvLow[1], 1e-3)];
  const packed = packVineyardContinuumBody({
    triangles: totalTris,
    variant,
    speciesName,
    vertex: (v) => {
      const gv = sourceOf(v);
      return packVineyardVertex({
        mat: srcMat[gv],
        ao: srcAO[gv],
        tone: srcTone[gv],
        flex: srcLeafFlag[gv] ? 0.8 : 0.0,
        species: speciesId,
        isLeaf: srcLeafFlag[gv] !== 0,
        isFruit: srcFruitFlag[gv] !== 0,
        exposure: srcExp[gv],
      });
    },
    farWord: (t) => unpackFarKindWord(far.kinds[t * 2], far.kinds[t * 2 + 1], speciesId),
    uv: uvOf,
    uvRange,
    wind: (v) => srcWind[sourceOf(v)],
    farWind,
  }, { welded: { position, normal }, clusters, far });

  const ms = Date.now() - t0;
  const fingerprint = sha256(continuumSourceBytes(wholeBody));
  console.log(
    `${variant} ${VINEYARD_TYPES[variant].padEnd(8)} (${speciesName.padEnd(9)}) `
    + `${String(totalTris).padStart(6)} tris (w=${spec.wood.tris} l=${spec.leaf.tris} f=${spec.fruit.tris}) · `
    + `${String(clusters.count).padStart(4)} clusters ${clusters.levels}L root ${clusters.rootError.toFixed(3)}m · `
    + `far ${far.stats.baseTriangles}->${far.stats.coreTriangles} (${far.stats.steps} steps, handoff ${far.farFirst}) · `
    + `${skeleton.summary.bones} bones ${skeleton.summary.frequencyHz}Hz · ${(ms / 1000).toFixed(1)}s`,
  );

  return {
    id: variant,
    name: VINEYARD_TYPES[variant],
    species: speciesName,
    sourceTriangles: totalTris,
    woodTriangles: spec.wood.tris,
    leafTriangles: spec.leaf.tris,
    fruitTriangles: spec.fruit.tris,
    heightMetres: meta.heightMetres,
    crownRadiusMetres: meta.crownRadiusMetres,
    dbhCentimetres: meta.dbhCentimetres,
    minWoodY: meta.minWoodY,
    minLeafY: meta.minLeafY,
    minFruitY: meta.minFruitY,
    maxLeafToWoodDist: meta.maxLeafToWoodDist,
    leavesBeyond18cm: meta.leavesBeyond18cm,
    fingerprint,
    clusters,
    far,
    packed,
    wind: {
      ...skeleton.summary,
      nodeLockedLeaves: +(nodeLockedLeaves / Math.max(1, L)).toFixed(4),
      bones: skeleton.rest,
    },
    ms,
  };
}

function check() {
  const manifest = JSON.parse(fs.readFileSync(path.join(OUT, 'manifest.json'), 'utf8'));
  validateVineyardContinuumManifest(manifest);
  const gz = fs.readFileSync(path.join(OUT, 'atlas.bin.gz'));
  const raw = zlib.gunzipSync(gz);
  if (raw.length !== manifest.atlas.bytes || sha256(raw) !== manifest.atlas.sha256) {
    throw Error('Vineyard continuum atlas does not match manifest SHA-256');
  }
  const words = checkContinuumAtlas(new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4), 'vineyard');
  if (!((words[CONTINUUM_HEADER.streams] & 2))) {
    throw Error('Vineyard continuum atlas is missing UV stream bit');
  }
  if (!((words[CONTINUUM_HEADER.streams] & 8))) {
    throw Error('Vineyard continuum atlas is missing WIND stream bit');
  }
  const types = continuumAtlasTypes(words);
  console.log(`checked: ${types.length} types, ${words[CONTINUUM_HEADER.clusterCount]} clusters, ${words[CONTINUUM_HEADER.vertexCount]} vertices, ${(gz.length / 1048576).toFixed(2)} MiB gzipped`);
}

async function main() {
  if (CHECK_ONLY) {
    check();
    return;
  }
  const srcManifestPath = path.join(IN_DIR, 'manifest.json');
  if (!fs.existsSync(srcManifestPath)) {
    throw Error(`Missing source specimens at ${srcManifestPath}. Run scripts/bake-cultivated-botanicals.py first.`);
  }
  const srcManifest = JSON.parse(fs.readFileSync(srcManifestPath, 'utf8'));
  if (!Array.isArray(srcManifest.prototypes) || srcManifest.prototypes.length !== VINEYARD_TYPES.length) {
    throw Error(`Expected ${VINEYARD_TYPES.length} prototypes in ${srcManifestPath}, found ${srcManifest.prototypes?.length ?? 0}`);
  }

  await MeshoptSimplifier.ready;
  const started = Date.now();
  const baked = [];
  for (let variant = 0; variant < VINEYARD_TYPES.length; variant++) {
    const meta = srcManifest.prototypes[variant];
    if (meta.name !== VINEYARD_TYPES[variant]) {
      throw Error(`Prototype ${variant} is ${meta.name}, expected ${VINEYARD_TYPES[variant]}`);
    }
    const spec = readSpecimenBin(path.join(IN_DIR, meta.file));
    baked.push(await bakeOnePrototype(variant, spec, meta));
  }

  const atlas = assembleContinuumAtlas(baked.map((b) => b.packed.words));
  const H = CONTINUUM_HEADER;
  const types = baked.map(({
    id, name, species, fingerprint, sourceTriangles, woodTriangles, leafTriangles, fruitTriangles,
    heightMetres, crownRadiusMetres, dbhCentimetres, minWoodY, minLeafY, minFruitY, maxLeafToWoodDist, leavesBeyond18cm,
    clusters, far, packed: { low, span, centre, radius }, wind, ms,
  }) => ({
    id, name, species, fingerprint, sourceTriangles, woodTriangles, leafTriangles, fruitTriangles,
    heightMetres, crownRadiusMetres, dbhCentimetres, minWoodY, minLeafY, minFruitY, maxLeafToWoodDist, leavesBeyond18cm,
    quantization: { low: low.map((v) => +v.toFixed(5)), span: +span.toFixed(5) },
    sphere: [...centre.map((v) => +v.toFixed(4)), +radius.toFixed(4)],
    clusters: {
      count: clusters.count, levels: clusters.levels, roots: clusters.roots,
      finestTriangles: clusters.finestTriangles, rootError: +clusters.rootError.toFixed(5),
    },
    chain: far.stats,
    splat: {
      centre: far.splat.centre, rx: far.splat.rx, ry: far.splat.ry,
      area: far.splat.area ?? +(Math.PI * far.splat.rx * far.splat.ry).toFixed(6),
    },
    wind,
    bakeMs: ms,
  }));

  fs.mkdirSync(OUT, { recursive: true });
  const bytes = asBytes(atlas);
  const gz = zlib.gzipSync(bytes, { level: 9 });
  fs.writeFileSync(path.join(OUT, 'atlas.bin.gz'), gz);

  const manifest = {
    format: VINEYARD_CONTINUUM_FORMAT,
    version: VINEYARD_CONTINUUM_VERSION,
    generator: 'scripts/prepare-vineyard-continuum.mjs',
    sourceGenerator: srcManifest.generator ?? 'scripts/bake-cultivated-botanicals.py',
    layout: {
      atlasVersion: CONTINUUM_ATLAS_VERSION,
      header: CONTINUUM_HEADER,
      material: VINEYARD_CONTINUUM_MATERIAL,
      streams: atlas[H.streams],
    },
    totals: {
      types: baked.length,
      clusters: atlas[H.clusterCount],
      vertices: atlas[H.vertexCount],
      indices: atlas[H.indexCount],
      sourceTriangles: baked.reduce((n, b) => n + b.sourceTriangles, 0),
      farTriangles: baked.reduce((n, b) => n + b.far.index.length / 3, 0),
    },
    types,
    atlas: {
      words: atlas.length,
      bytes: bytes.length,
      sha256: sha256(bytes),
      gzip: { file: 'atlas.bin.gz', bytes: gz.length, sha256: sha256(gz) },
    },
    bakeSeconds: +((Date.now() - started) / 1000).toFixed(1),
  };
  validateVineyardContinuumManifest(manifest);
  fs.writeFileSync(path.join(OUT, 'manifest.json'), `${JSON.stringify(manifest, null, 1)}\n`);
  console.log(
    `${baked.length} types · ${atlas[H.clusterCount]} clusters · ${atlas[H.vertexCount]} verts · `
    + `atlas ${(bytes.length / 1048576).toFixed(2)} MiB, ${(gz.length / 1048576).toFixed(2)} MiB gzipped · ${manifest.bakeSeconds} s`,
  );
  check();
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
