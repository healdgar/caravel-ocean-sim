#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Bakes the compact per-species 3D Botanical Flora Continuum (assets/botanical-flora/atlas.bin.gz + manifest.json):
// 16 individual physical 3D botanical plant archetypes (10 Portugal/Temperate + 6 Tropical/Caribbean), grown directly
// from scripts/prepare-sward.mjs botanical morphology (3-column folded V-midrib leaves, twisted arching blades, lax
// prostrate basal rosettes, real 3D branching panicles/spikelets/awns, plus 3D multi-petal ox-eye daisies, scarlet
// poppies, clover trefoils & Mediterranean thyme).
//
// Unlike the superseded 543 MB 4 m tile packs, this atlas holds individual species prototypes (~0.4-1.2 MB total),
// encoded with semantic botanical organ classes (BOTANICAL_ORGAN: BASAL/LIVE/DRY/CULM/HEAD/PETAL/DISK) so the GPU
// transforms heights, culms, seed heads, flowers and colours live across all four seasons with zero square pop-ins.
//
// Usage:
//   node scripts/prepare-botanical-flora.mjs          # bake & verify
//   node scripts/prepare-botanical-flora.mjs --check  # verify existing atlas against manifest
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { collapseChain, ancestor, closestOnTriangle, closest, outline, edgeCensus, packFarOptics } from '../js/continuum-bake.js';
import { CONTINUUM_CLUSTER_TRIANGLES, assembleContinuumAtlas, checkContinuumAtlas, continuumAtlasTypes } from '../js/continuum-format.js';
import { CONTINUUM_HOPS, CONTINUUM_STEP_WORDS } from '../js/continuum-core.js';
import { packContinuumWind } from '../js/wgsl/continuum-wind.js';
import { BOTANICAL_ORGAN, BOTANICAL_FLORA_TYPES } from '../js/meadow-phenology.js';
import {
  BOTANICAL_FLORA_FORMAT, BOTANICAL_FLORA_VERSION, BOTANICAL_FLORA_ASSETS,
  botanicalFloraVertex, packBotanicalFloraBody, validateBotanicalFlora,
} from '../js/botanical-flora.js';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ALBEDO_SCALE = 0.46;
const KNOT_RISE = 0.015, STEP_RISE = 0.004;
const CHAIN_LEAST_TRIANGLES = 12;
const ORGAN_LEVELS = 3;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const lerp = (a, b, t) => a + (b - a) * t;
const range = (rand, [a, b]) => lerp(a, b, rand());
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const normalize = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

const PROFILES = {
  grass: (t) => 1 - t ** 1.55 * 0.84,
  lance: (t) => 0.28 + 0.72 * Math.sin(Math.PI * Math.min(1, 0.10 + t * 0.84)) ** 0.75,
  petal: (t) => 0.22 + 0.78 * Math.sin(Math.PI * Math.min(1, 0.06 + t * 0.88)) ** 0.65,
  clover: (t) => 0.20 + 0.80 * Math.sin(Math.PI * Math.min(1, 0.08 + t * 0.86)) ** 0.55,
};

// Authentic botanical species recipes matching scripts/prepare-sward.mjs + native meadow wildflowers.
const ARCHETYPES = [
  // 0: wildOat-a (Avena sterilis — sterile wild oat with nodding panicles & hanging awned spikelets)
  {
    name: 'wildOat-a', role: 2, seed: 1011, canopy: 0.42, spread: 0.055,
    shoots: [4, 6], shootLength: [0.06, 0.13], shootWidth: [0.005, 0.007],
    leaves: [12, 16], leafLength: [0.22, 0.48], leafWidth: [0.0085, 0.0135], rise: [0.52, 0.88], droop: [0.32, 0.62], lax: 0.28, dry: 0.16,
    culms: [3, 4], culm: [0.84, 1.18], head: 'oat',
    young: [0.16, 0.31, 0.08], mature: [0.13, 0.26, 0.07], dead: [0.42, 0.36, 0.16], headColour: [0.44, 0.38, 0.16], stiffness: [8, 14],
  },
  // 1: wildOat-b (second natural growth form)
  {
    name: 'wildOat-b', role: 2, seed: 2029, canopy: 0.40, spread: 0.06,
    shoots: [3, 5], shootLength: [0.06, 0.12], shootWidth: [0.005, 0.007],
    leaves: [11, 15], leafLength: [0.20, 0.44], leafWidth: [0.008, 0.013], rise: [0.50, 0.86], droop: [0.34, 0.66], lax: 0.30, dry: 0.18,
    culms: [3, 4], culm: [0.78, 1.10], head: 'oat',
    young: [0.17, 0.30, 0.08], mature: [0.14, 0.25, 0.07], dead: [0.40, 0.35, 0.16], headColour: [0.42, 0.37, 0.16], stiffness: [8, 14],
  },
  // 2: brome-a (Bromus diandrus — ripgut brome with fanning double-awned plumes)
  {
    name: 'brome-a', role: 1, seed: 3037, canopy: 0.34, spread: 0.06,
    shoots: [4, 7], shootLength: [0.05, 0.11], shootWidth: [0.004, 0.006],
    leaves: [14, 18], leafLength: [0.16, 0.34], leafWidth: [0.0055, 0.0085], rise: [0.45, 0.86], droop: [0.32, 0.64], lax: 0.32, dry: 0.20,
    culms: [2, 4], culm: [0.52, 0.82], head: 'brome',
    young: [0.16, 0.29, 0.08], mature: [0.13, 0.24, 0.07], dead: [0.40, 0.33, 0.15], headColour: [0.34, 0.28, 0.16], stiffness: [6, 11],
  },
  // 3: cocksfoot-a (Dactylis glomerata — dense multi-tiller tussock with one-sided glomerate lump panicles)
  {
    name: 'cocksfoot-a', role: 0, seed: 4049, canopy: 0.36, spread: 0.085,
    shoots: [6, 9], shootLength: [0.06, 0.12], shootWidth: [0.0055, 0.008],
    leaves: [20, 26], leafLength: [0.22, 0.46], leafWidth: [0.007, 0.011], rise: [0.46, 0.88], droop: [0.26, 0.58], lax: 0.32, dry: 0.14,
    culms: [2, 4], culm: [0.64, 0.98], head: 'lumps',
    young: [0.13, 0.28, 0.09], mature: [0.10, 0.22, 0.08], dead: [0.38, 0.32, 0.15], headColour: [0.32, 0.31, 0.16], stiffness: [8, 14],
  },
  // 4: cocksfoot-b (second tussock variant)
  {
    name: 'cocksfoot-b', role: 0, seed: 5051, canopy: 0.35, spread: 0.08,
    shoots: [5, 8], shootLength: [0.06, 0.12], shootWidth: [0.0055, 0.008],
    leaves: [19, 24], leafLength: [0.20, 0.42], leafWidth: [0.007, 0.011], rise: [0.44, 0.86], droop: [0.28, 0.60], lax: 0.34, dry: 0.14,
    culms: [2, 3], culm: [0.60, 0.92], head: 'lumps',
    young: [0.14, 0.27, 0.09], mature: [0.11, 0.21, 0.08], dead: [0.37, 0.31, 0.15], headColour: [0.30, 0.30, 0.16], stiffness: [8, 14],
  },
  // 5: ribwort-a (Plantago lanceolata — broad lanceolate prostrate rosette + bare scapes with dark ovoid heads)
  {
    name: 'ribwort-a', role: 0, seed: 6067, canopy: 0.22, spread: 0.04, profile: 'lance',
    shoots: [0, 0], shootLength: [0.02, 0.03], shootWidth: [0.005, 0.006],
    leaves: [11, 15], leafLength: [0.13, 0.25], leafWidth: [0.020, 0.032], rise: [0.16, 0.56], droop: [0.14, 0.36], lax: 0.46, dry: 0.08,
    culms: [3, 4], culm: [0.34, 0.56], head: 'ovoid',
    young: [0.11, 0.26, 0.06], mature: [0.08, 0.20, 0.05], dead: [0.30, 0.24, 0.11], headColour: [0.14, 0.11, 0.07], stiffness: [5, 9],
  },
  // 6: ryegrass-clump (Lolium perenne + Agrostis castellana flowering turf cluster)
  {
    name: 'ryegrass-clump', role: 0, seed: 7079, canopy: 0.26, spread: 0.08,
    shoots: [6, 9], shootLength: [0.05, 0.11], shootWidth: [0.0045, 0.0065],
    leaves: [20, 26], leafLength: [0.12, 0.28], leafWidth: [0.0055, 0.0085], rise: [0.36, 0.86], droop: [0.18, 0.48], lax: 0.38, dry: 0.12,
    culms: [2, 3], culm: [0.34, 0.56], head: 'spike',
    young: [0.12, 0.30, 0.05], mature: [0.09, 0.22, 0.05], dead: [0.36, 0.31, 0.14], headColour: [0.24, 0.30, 0.11], stiffness: [5, 9],
  },
  // 7: clover-daisy (Trifolium trefoil rosette + Leucanthemum vulgare ox-eye daisies with 3D ray petals & golden disks)
  {
    name: 'clover-daisy', role: 0, seed: 8087, canopy: 0.26, spread: 0.095, profile: 'clover',
    shoots: [4, 6], shootLength: [0.04, 0.09], shootWidth: [0.005, 0.007],
    leaves: [14, 18], leafLength: [0.10, 0.19], leafWidth: [0.016, 0.026], rise: [0.18, 0.60], droop: [0.15, 0.38], lax: 0.48, dry: 0.06,
    culms: [4, 6], culm: [0.44, 0.74], head: 'daisy',
    young: [0.10, 0.27, 0.06], mature: [0.08, 0.21, 0.05], dead: [0.32, 0.27, 0.12], headColour: [0.94, 0.92, 0.84], stiffness: [6, 10],
  },
  // 8: field-poppy (Papaver rhoeas — margin wildflower clump with 3D 4-petal cupped scarlet blooms & dark stamens)
  {
    name: 'field-poppy', role: 2, seed: 9091, canopy: 0.32, spread: 0.08, profile: 'lance',
    shoots: [4, 6], shootLength: [0.05, 0.10], shootWidth: [0.005, 0.007],
    leaves: [12, 16], leafLength: [0.14, 0.26], leafWidth: [0.014, 0.022], rise: [0.25, 0.70], droop: [0.18, 0.42], lax: 0.40, dry: 0.10,
    culms: [3, 5], culm: [0.52, 0.84], head: 'poppy',
    young: [0.12, 0.26, 0.07], mature: [0.09, 0.21, 0.06], dead: [0.34, 0.28, 0.13], headColour: [0.92, 0.07, 0.04], stiffness: [7, 11],
  },
  // 9: upland-thyme-fescue (Festuca rubra & Thymus — dry hillside tussock with fine arching fescue & tiny violet thyme blossoms)
  {
    name: 'upland-thyme-fescue', role: 1, seed: 10103, canopy: 0.24, spread: 0.085,
    shoots: [6, 9], shootLength: [0.04, 0.09], shootWidth: [0.003, 0.0045],
    leaves: [22, 28], leafLength: [0.10, 0.26], leafWidth: [0.0035, 0.0055], rise: [0.34, 0.82], droop: [0.18, 0.48], lax: 0.40, dry: 0.20,
    culms: [2, 4], culm: [0.22, 0.42], head: 'thyme',
    young: [0.13, 0.25, 0.08], mature: [0.10, 0.20, 0.07], dead: [0.38, 0.32, 0.15], headColour: [0.48, 0.26, 0.46], stiffness: [5, 10],
  },
  // 10: broomsedge-a (Andropogon bicornis — tall West Indian broomsedge bluestem tussock with pale plumes)
  {
    name: 'broomsedge-a', role: 1, seed: 11113, canopy: 0.56, spread: 0.095,
    shoots: [6, 9], shootLength: [0.07, 0.15], shootWidth: [0.005, 0.007],
    leaves: [22, 28], leafLength: [0.32, 0.68], leafWidth: [0.0055, 0.0085], rise: [0.54, 0.90], droop: [0.28, 0.54], lax: 0.26, dry: 0.26,
    culms: [3, 5], culm: [0.85, 1.25], head: 'plume',
    young: [0.19, 0.30, 0.10], mature: [0.16, 0.26, 0.09], dead: [0.44, 0.36, 0.17], headColour: [0.58, 0.50, 0.26], stiffness: [7, 13],
  },
  // 11: broomsedge-b
  {
    name: 'broomsedge-b', role: 1, seed: 12119, canopy: 0.54, spread: 0.09,
    shoots: [5, 8], shootLength: [0.07, 0.14], shootWidth: [0.005, 0.007],
    leaves: [20, 26], leafLength: [0.30, 0.64], leafWidth: [0.0055, 0.0085], rise: [0.52, 0.88], droop: [0.30, 0.56], lax: 0.28, dry: 0.28,
    culms: [3, 4], culm: [0.80, 1.18], head: 'plume',
    young: [0.20, 0.29, 0.11], mature: [0.17, 0.25, 0.10], dead: [0.43, 0.35, 0.17], headColour: [0.55, 0.47, 0.25], stiffness: [7, 13],
  },
  // 12: sourPaspalum (Paspalum conjugatum — broad tropical blades + V-paired flowering racemes)
  {
    name: 'sourPaspalum', role: 0, seed: 13127, canopy: 0.24, spread: 0.085,
    shoots: [4, 7], shootLength: [0.04, 0.09], shootWidth: [0.006, 0.009],
    leaves: [16, 22], leafLength: [0.12, 0.26], leafWidth: [0.009, 0.014], rise: [0.25, 0.72], droop: [0.18, 0.42], lax: 0.44, dry: 0.10,
    culms: [2, 3], culm: [0.32, 0.52], head: 'pair',
    young: [0.16, 0.30, 0.08], mature: [0.12, 0.25, 0.07], dead: [0.36, 0.32, 0.14], headColour: [0.32, 0.33, 0.14], stiffness: [4, 8],
  },
  // 13: nutSedge (Cyperus rotundus — upright sedge blades + 5-rayed bronze umbel)
  {
    name: 'nutSedge', role: 0, seed: 14143, canopy: 0.26, spread: 0.055,
    shoots: [3, 5], shootLength: [0.05, 0.10], shootWidth: [0.004, 0.006],
    leaves: [12, 16], leafLength: [0.18, 0.34], leafWidth: [0.0055, 0.008], rise: [0.54, 0.88], droop: [0.24, 0.48], lax: 0.24, dry: 0.08,
    culms: [2, 3], culm: [0.30, 0.48], head: 'umbel',
    young: [0.15, 0.31, 0.08], mature: [0.12, 0.25, 0.07], dead: [0.36, 0.32, 0.15], headColour: [0.32, 0.23, 0.12], stiffness: [6, 10],
  },
  // 14: carpet-tuft (Axonopus compressus — broad low prostrate tropical carpet-grass rosette)
  {
    name: 'carpet-tuft', role: 0, seed: 15149, canopy: 0.16, spread: 0.09,
    shoots: [4, 7], shootLength: [0.03, 0.07], shootWidth: [0.007, 0.010],
    leaves: [16, 22], leafLength: [0.09, 0.20], leafWidth: [0.010, 0.015], rise: [0.16, 0.62], droop: [0.14, 0.34], lax: 0.50, dry: 0.08,
    culms: [1, 2], culm: [0.22, 0.36], head: 'pair',
    young: [0.15, 0.29, 0.08], mature: [0.11, 0.23, 0.06], dead: [0.34, 0.31, 0.14], headColour: [0.30, 0.31, 0.13], stiffness: [3, 7],
  },
  // 15: strand-sandbur (Sporobolus virginicus + Cenchrus echinatus — coastal sand tuft with spiked burs)
  {
    name: 'strand-sandbur', role: 2, seed: 16157, canopy: 0.22, spread: 0.08,
    shoots: [4, 7], shootLength: [0.04, 0.09], shootWidth: [0.004, 0.006],
    leaves: [16, 22], leafLength: [0.12, 0.26], leafWidth: [0.005, 0.0085], rise: [0.32, 0.76], droop: [0.18, 0.44], lax: 0.32, dry: 0.18,
    culms: [2, 3], culm: [0.28, 0.48], head: 'bur',
    young: [0.19, 0.30, 0.11], mature: [0.15, 0.26, 0.10], dead: [0.38, 0.33, 0.16], headColour: [0.38, 0.33, 0.16], stiffness: [6, 12],
  },
];

if (ARCHETYPES.length !== BOTANICAL_FLORA_TYPES.length || ARCHETYPES.some((a, i) => a.name !== BOTANICAL_FLORA_TYPES[i])) {
  throw Error('ARCHETYPES must match BOTANICAL_FLORA_TYPES in exact order');
}

// Grows one physical 3D botanical archetype as a list of discrete botanical organs (never split across clusters).
// Each organ carries vertices: { pos, normal, colour, along, stiffness, organ, organSeed, acrossFold, offset } and triangles.
function growArchetype(spec) {
  const rand = random(spec.seed);
  const organs = [];
  const profile = PROFILES[spec.profile ?? 'grass'];
  const shade = () => 0.86 + 0.28 * rand();
  const stiffness = () => Math.max(2.0, range(rand, spec.stiffness));
  const vigour = 0.90 + 0.20 * rand();

  const arc = (base, heading, length, rise, droop, rows) => {
    const out = [], level = Math.sqrt(Math.max(0, 1 - rise * rise));
    for (let r = 0; r <= rows; r++) {
      const t = r / rows, lean = level + droop * t * t, climb = rise - droop * t * t * 1.35;
      out.push([base[0] + heading[0] * lean * length * t, Math.max(0.004, base[1] + climb * length * t), base[2] + heading[1] * lean * length * t]);
    }
    return out;
  };
  const foot = () => {
    const r = Math.sqrt(rand()) * spec.spread, a = rand() * Math.PI * 2;
    return [[Math.cos(a) * r, 0, Math.sin(a) * r], a, r];
  };

  // Builds one folded 3-column V-midrib strip organ (widening offsets strictly about each row's midrib).
  const addStrip = ({ spine, width, colourAt, stiff, organ, organSeed, alongFn, prof = profile, twist = 0, priority = 1 }) => {
    const rows = spine.length - 1, verts = [], tris = [];
    let normal = [0, 1, 0];
    for (let r = 0; r < rows; r++) {
      const p = spine[r], t = r / rows, alongDir = normalize(spine[r + 1].map((v, k) => v - p[k]));
      const flat = cross(alongDir, [0, 1, 0]);
      const side0 = normalize(flat.every((v) => Math.abs(v) < 1e-6) ? [1, 0, 0] : flat);
      const normal0 = normalize(cross(side0, alongDir));
      const a = twist * t;
      const side = side0.map((v, k) => v * Math.cos(a) + normal0[k] * Math.sin(a));
      normal = normal0.map((v, k) => v * Math.cos(a) - side0[k] * Math.sin(a));
      const w = width * prof(t) * 0.5, col = colourAt(t);
      for (const k of [-1, 0, 1]) {
        const dx = side.map((v, i) => v * w * k - (k ? normal[i] * w * 0.25 : 0));
        const pos = p.map((v, i) => v + dx[i]);
        const n = k ? normalize(normal.map((v, i) => v + side[i] * 0.45 * k)) : normal;
        verts.push({ pos, normal: n, colour: col, along: alongFn(pos[1], t), stiffness: stiff, organ, organSeed, acrossFold: Math.abs(k), offset: dx });
      }
    }
    const tipP = spine[rows];
    verts.push({ pos: tipP, normal, colour: colourAt(1), along: alongFn(tipP[1], 1), stiffness: stiff, organ, organSeed, acrossFold: 0, offset: [0, 0, 0] });
    for (let r = 0; r + 1 < rows; r++) {
      const a = r * 3, b = a + 3;
      tris.push(a, a + 1, b + 1, a, b + 1, b, a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
    }
    const a = (rows - 1) * 3, tip = rows * 3;
    tris.push(a, a + 1, tip, a + 1, a + 2, tip);
    organs.push({ verts, tris, organ, priority, order: rand() });
  };

  // Builds a closed 5-vertex 3D spikelet spindle (6 triangles) as an organ.
  const addSpikelet = (c, axis, length, width, colour, stiff, alongVal, organSeed, organ = BOTANICAL_ORGAN.HEAD) => {
    const d = normalize(axis), flat = cross(d, [0.31, 0.17, 0.93]), u = normalize(flat), w = cross(d, u);
    const corners = [c.map((v, k) => v + d[k] * length * 0.5), c.map((v, k) => v - d[k] * length * 0.5)];
    for (let k = 0; k < 3; k++) {
      const g = (k / 3) * Math.PI * 2;
      corners.push(c.map((v, i) => v + (u[i] * Math.cos(g) + w[i] * Math.sin(g)) * width * 0.5));
    }
    const verts = corners.map((p) => {
      const pp = [p[0], Math.max(0.003, p[1]), p[2]];
      return {
        pos: pp, normal: normalize(pp.map((v, k) => v - c[k])), colour, along: alongVal, stiffness: stiff,
        organ, organSeed, acrossFold: 0.5, offset: pp.map((v, k) => (v - c[k]) * 0.5),
      };
    });
    const tris = [];
    for (let k = 0; k < 3; k++) { const a = 2 + k, b = 2 + ((k + 1) % 3); tris.push(0, a, b, 1, b, a); }
    organs.push({ verts, tris, organ, priority: 0.75, order: rand() });
  };

  // Builds a true 3D multi-petal wildflower crown (ox-eye daisy, scarlet poppy, or thyme cluster).
  const addFlowerCrown = (top, axis, kind, stiff, organSeed) => {
    const d = normalize(axis);
    const ref = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = normalize(cross(d, ref)), w = normalize(cross(d, u));
    const at = (r, theta, lift) => [
      top[0] + (u[0] * Math.cos(theta) + w[0] * Math.sin(theta)) * r + d[0] * lift,
      Math.max(0.01, top[1] + (u[1] * Math.cos(theta) + w[1] * Math.sin(theta)) * r + d[1] * lift),
      top[2] + (u[2] * Math.cos(theta) + w[2] * Math.sin(theta)) * r + d[2] * lift,
    ];
    if (kind === 'daisy') {
      // Golden center disk + 10 radiating 3D white ray petals
      addSpikelet(top, d, 0.008, 0.015, [0.64 * ALBEDO_SCALE, 0.46 * ALBEDO_SCALE, 0.04 * ALBEDO_SCALE], stiff, 0.98, organSeed, BOTANICAL_ORGAN.DISK);
      const nPetals = 10;
      const white = [0.96 * ALBEDO_SCALE, 0.95 * ALBEDO_SCALE, 0.88 * ALBEDO_SCALE];
      const baseTheta = rand() * Math.PI * 2;
      for (let k = 0; k < nPetals; k++) {
        const th = baseTheta + (k / nPetals) * Math.PI * 2 + (rand() - 0.5) * 0.12;
        const p0 = at(0.005, th, 0.001), p1 = at(0.017, th, 0.0035), p2 = at(0.029, th, 0.0005);
        addStrip({ spine: [p0, p1, p2], width: 0.0076, colourAt: () => white, stiff, organ: BOTANICAL_ORGAN.PETAL, organSeed, alongFn: () => 0.98, prof: PROFILES.petal, priority: 1.25 });
      }
    } else if (kind === 'poppy') {
      // Dark central seed capsule + 4 broad cupped scarlet silk petals
      addSpikelet(top, d, 0.011, 0.012, [0.05 * ALBEDO_SCALE, 0.04 * ALBEDO_SCALE, 0.03 * ALBEDO_SCALE], stiff, 0.98, organSeed, BOTANICAL_ORGAN.DISK);
      const scarlet = [0.95 * ALBEDO_SCALE, 0.068 * ALBEDO_SCALE, 0.035 * ALBEDO_SCALE];
      const baseTheta = rand() * Math.PI * 2;
      for (let k = 0; k < 4; k++) {
        const th = baseTheta + (k / 4) * Math.PI * 2 + (rand() - 0.5) * 0.2;
        const p0 = at(0.004, th, 0.000), p1 = at(0.018, th, 0.013), p2 = at(0.032, th, 0.020);
        addStrip({ spine: [p0, p1, p2], width: 0.028, colourAt: () => scarlet, stiff, organ: BOTANICAL_ORGAN.PETAL, organSeed, alongFn: () => 0.98, prof: PROFILES.clover, priority: 1.25 });
      }
    } else if (kind === 'thyme') {
      // Dense terminal violet-pink blossom whorl of Mediterranean thyme
      const violet = [0.54 * ALBEDO_SCALE, 0.25 * ALBEDO_SCALE, 0.48 * ALBEDO_SCALE];
      for (let k = 0; k < 5; k++) {
        const th = (k / 5) * Math.PI * 2 + rand() * 0.4;
        const p = at(0.006, th, (k - 2) * 0.004);
        addSpikelet(p, [Math.cos(th), 0.7, Math.sin(th)], 0.010, 0.007, violet, stiff, 0.95, organSeed, BOTANICAL_ORGAN.PETAL);
      }
    }
  };

  const leafColourFn = (age, dead) => {
    const s = shade(), live = mix3(spec.young, spec.mature, age).map((v) => v * s * ALBEDO_SCALE);
    const straw = spec.dead.map((v) => v * s * ALBEDO_SCALE);
    if (dead) return () => straw;
    return (t) => (t > 0.60 ? mix3(live, straw, 0.25 * (t - 0.60) / 0.40) : live);
  };

  // 1. Short underfur shoots
  const nShoots = Math.round(range(rand, spec.shoots));
  for (let s = 0; s < nShoots; s++) {
    const [base, a] = foot(), turn = a + (rand() - 0.5) * 2.8, tilt = 0.20 + 0.70 * rand(), length = range(rand, spec.shootLength) * vigour;
    const tip = [base[0] + Math.cos(turn) * Math.sin(tilt) * length, Math.cos(tilt) * length, base[2] + Math.sin(turn) * Math.sin(tilt) * length];
    const dead = rand() < spec.dry * 0.5, organ = dead ? BOTANICAL_ORGAN.DRY : BOTANICAL_ORGAN.BASAL;
    addStrip({
      spine: [[base[0], 0.002, base[2]], tip], width: range(rand, spec.shootWidth),
      colourAt: leafColourFn(rand() * 0.6, dead), stiff: stiffness(), organ, organSeed: rand(),
      alongFn: (y) => Math.min(0.65, y / spec.canopy), priority: 0.7,
    });
  }

  // 2. Main radiating & lax prostrate basal rosette leaves (3-column folded V-midrib strips!)
  const nLeaves = Math.round(range(rand, spec.leaves));
  for (let l = 0; l < nLeaves; l++) {
    const [base, a, r] = foot(), lax = rand() < spec.lax;
    const out = r > 1e-4 ? [Math.cos(a), Math.sin(a)] : [1, 0], turn = rand() * Math.PI * 2;
    const heading = normalize([out[0] * 0.65 + Math.cos(turn) * 0.7, out[1] * 0.65 + Math.sin(turn) * 0.7, 0]);
    const length = range(rand, spec.leafLength) * vigour * (lax ? 0.88 : 1.0);
    const rows = length < 0.12 ? 2 : length < 0.28 ? 3 : 4;
    const rise = lax ? 0.10 + 0.28 * rand() : range(rand, spec.rise);
    const droop = lax ? 0.08 + 0.22 * rand() : range(rand, spec.droop);
    const dead = rand() < (lax ? spec.dry * 1.9 : spec.dry * 0.5);
    const organ = dead ? BOTANICAL_ORGAN.DRY : (lax ? BOTANICAL_ORGAN.BASAL : BOTANICAL_ORGAN.LIVE);
    addStrip({
      spine: arc([base[0], 0.003, base[2]], [heading[0], heading[1]], length, rise, droop, rows),
      width: range(rand, spec.leafWidth), colourAt: leafColourFn(lax ? 0.6 + 0.4 * rand() : rand(), dead),
      stiff: stiffness(), organ, organSeed: rand(),
      alongFn: (y, t) => Math.min(0.74, Math.max(0.74 * (y / spec.canopy), 0.5 * t)),
      twist: (rand() - 0.5) * 1.25, priority: lax ? 1.15 : 1.35,
    });
  }

  // 3. Flowering culms, 3D branching panicles/spikelets, or 3D wildflower crowns
  const nCulms = Math.round(range(rand, spec.culms));
  const isWildflower = spec.head === 'daisy' || spec.head === 'poppy' || spec.head === 'thyme';
  for (let c = 0; c < nCulms; c++) {
    const [base, a] = foot(), tall = range(rand, spec.culm) * (0.88 + 0.24 * rand()), stiff = stiffness() * 1.35;
    const lean = normalize([Math.cos(a) + (rand() - 0.5) * 1.4, Math.sin(a) + (rand() - 0.5) * 1.4, 0]);
    const stem = arc([base[0], 0.003, base[2]], [lean[0], lean[1]], tall, 0.94 + rand() * 0.05, 0.04 + rand() * 0.09, tall > 0.55 ? 5 : 3);
    const stemCol = mix3(spec.mature, spec.dead, 0.28 + 0.35 * rand()).map((v) => v * shade() * ALBEDO_SCALE);
    const organSeed = rand();
    // Wildflower stems collapse with flowerShow (PETAL) so no leafless flower stalks stand in winter; grass culms use CULM.
    const stemOrgan = isWildflower ? BOTANICAL_ORGAN.PETAL : BOTANICAL_ORGAN.CULM;
    addStrip({
      spine: stem, width: 0.0032, colourAt: () => stemCol, stiff, organ: stemOrgan, organSeed,
      alongFn: (y) => Math.min(1, y / tall), priority: 1.0,
    });

    const top = stem[stem.length - 1], axis = normalize(top.map((v, k) => v - stem[stem.length - 2][k]));
    const ripe = spec.headColour.map((v) => v * shade() * ALBEDO_SCALE);
    const pointOn = (t) => { const f = Math.min(stem.length - 1.001, t * (stem.length - 1)), i = Math.floor(f); return stem[i].map((v, k) => lerp(v, stem[i + 1][k], f - i)); };
    const around = () => { const g = rand() * Math.PI * 2; return [Math.cos(g), Math.sin(g)]; };

    if (isWildflower) {
      addFlowerCrown(top, axis, spec.head, stiff, organSeed);
    } else if (spec.head === 'spike') {
      const n = 7 + Math.floor(rand() * 4), side = normalize(cross(axis, [0.2, 0.1, 1]));
      for (let k = 0; k < n; k++) {
        const p = pointOn(1 - (0.34 * (k + 0.5)) / n), s = k % 2 ? 1 : -1;
        addSpikelet(p.map((v, i) => v + side[i] * s * 0.0045), axis.map((v, i) => v + side[i] * s * 0.45), 0.014, 0.004, ripe, stiff, 0.92, organSeed);
      }
    } else if (spec.head === 'oat' || spec.head === 'brome') {
      const oat = spec.head === 'oat', n = oat ? 5 : 4;
      for (let k = 0; k < n; k++) {
        const p = pointOn(1 - 0.30 * (k / n)), g = around(), reach = (oat ? 0.055 : 0.04) + 0.035 * rand();
        const end = [p[0] + g[0] * reach, p[1] - reach * (0.12 + 0.45 * rand()), p[2] + g[1] * reach];
        addStrip({ spine: [p, end], width: 0.0014, colourAt: () => ripe, stiff, organ: BOTANICAL_ORGAN.HEAD, organSeed, alongFn: () => 0.94, priority: 0.65 });
        const hang = normalize([g[0] * 0.5, -1, g[1] * 0.5]), size = oat ? 0.030 : 0.036;
        const centre = end.map((v, i) => v + hang[i] * size * 0.5);
        addSpikelet(centre, hang, size, oat ? 0.0095 : 0.0062, ripe, stiff, 0.96, organSeed);
        const awnFrom = centre.map((v, i) => v + hang[i] * size * 0.4);
        const w = around(), far = awnFrom.map((v, i) => v + hang[i] * 0.032 + [w[0], 0, w[1]][i] * 0.012);
        addStrip({ spine: [awnFrom, far], width: 0.0011, colourAt: () => ripe, stiff, organ: BOTANICAL_ORGAN.HEAD, organSeed, alongFn: () => 0.98, priority: 0.5 });
      }
    } else if (spec.head === 'lumps') {
      const n = 4;
      for (let k = 0; k < n; k++) {
        const p = pointOn(1 - 0.24 * (k / n)), g = around(), reach = 0.014 + 0.032 * (k / n);
        const end = [p[0] + g[0] * reach, p[1] + reach * 0.55, p[2] + g[1] * reach];
        if (k) addStrip({ spine: [p, end], width: 0.0018, colourAt: () => ripe, stiff, organ: BOTANICAL_ORGAN.HEAD, organSeed, alongFn: () => 0.93, priority: 0.7 });
        addSpikelet(k ? end : top, [g[0] * 0.4, 1, g[1] * 0.4], 0.020, 0.013, ripe, stiff, 0.96, organSeed);
      }
    } else if (spec.head === 'ovoid') {
      addSpikelet(top, axis, 0.024, 0.010, ripe, stiff, 0.96, organSeed);
    } else if (spec.head === 'pair' || spec.head === 'umbel') {
      const arms = spec.head === 'pair' ? 2 : 5;
      for (let m = 0; m < arms; m++) {
        const g = around(), length = spec.head === 'pair' ? 0.065 + rand() * 0.045 : 0.035 + rand() * 0.035;
        const arm = arc(top, g, length, 0.32, 0.16, 2);
        addStrip({ spine: arm, width: 0.0022, colourAt: () => ripe, stiff, organ: BOTANICAL_ORGAN.HEAD, organSeed, alongFn: () => 0.95, priority: 0.85 });
        for (let k = 0; k < 3; k++) {
          const f = (k + 0.5) / 3, p = arm[0].map((v, i) => lerp(v, arm[2][i], f));
          addSpikelet([p[0], p[1] - 0.002, p[2]], [g[0], 0.3, g[1]], 0.0075, 0.0038, ripe, stiff, 0.96, organSeed);
        }
      }
    } else if (spec.head === 'plume') {
      for (let k = 0; k < 10; k++) {
        const p = pointOn(1 - 0.34 * rand());
        addSpikelet([p[0] + (rand() - 0.5) * 0.08, p[1] - rand() * 0.035, p[2] + (rand() - 0.5) * 0.08], [rand() - 0.5, 1, rand() - 0.5], 0.024, 0.010, ripe, stiff, 0.95, organSeed);
      }
    } else {
      const bur = spec.head === 'bur', n = bur ? 6 : 8;
      for (let k = 0; k < n; k++) {
        const p = pointOn(1 - (0.30 * (k + 0.5)) / n);
        addSpikelet([p[0] + (rand() - 0.5) * 0.007, p[1], p[2] + (rand() - 0.5) * 0.007], bur ? [rand() - 0.5, rand() - 0.5, rand() - 0.5] : axis, bur ? 0.010 : 0.013, bur ? 0.0085 : 0.0045, ripe, stiff, 0.95, organSeed);
      }
    }
  }
  return organs;
}

function sphereOfPoints(pos, indices) {
  let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
  for (const v of indices) {
    const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
    if (x < lx) lx = x; if (y < ly) ly = y; if (z < lz) lz = z;
    if (x > hx) hx = x; if (y > hy) hy = y; if (z > hz) hz = z;
  }
  const cx = (lx + hx) / 2, cy = (ly + hy) / 2, cz = (lz + hz) / 2;
  let r = 0;
  for (const v of indices) r = Math.max(r, Math.hypot(pos[v * 3] - cx, pos[v * 3 + 1] - cy, pos[v * 3 + 2] - cz));
  return [cx, cy, cz, r * 1.001 + 1e-4];
}

// Builds a closed geodesic organic tuft dome (64 -> 12 triangles via half-edge collapseChain) for the plant's far body.
function bakeTuftFarBody(organs, bounds, topColour, sway, windTop) {
  const rx = Math.max(0.08, Math.max(Math.abs(bounds.low[0]), Math.abs(bounds.high[0])) * 0.78);
  const rz = Math.max(0.08, Math.max(Math.abs(bounds.low[2]), Math.abs(bounds.high[2])) * 0.78);
  const hTop = Math.max(0.10, bounds.high[1] * 0.76);
  const hMid = hTop * 0.54;
  // Closed 3-ring + 2-pole manifold dome (8 around x 3 rings + 2 poles = 26 vertices, 48 triangles).
  const RINGS = 8;
  const pos = [], nrm = [], idx = [];
  // Pole 0: bottom center
  pos.push(0, 0.01, 0); nrm.push(0, -1, 0);
  // Ring 1: basal rosette skirt
  for (let i = 0; i < RINGS; i++) {
    const a = (i / RINGS) * Math.PI * 2;
    const x = Math.cos(a) * rx * 0.92, z = Math.sin(a) * rz * 0.92;
    pos.push(x, hTop * 0.14, z);
    nrm.push(...normalize([x / rx, 0.25, z / rz]));
  }
  // Ring 2: mid crown
  for (let i = 0; i < RINGS; i++) {
    const a = ((i + 0.5) / RINGS) * Math.PI * 2;
    const x = Math.cos(a) * rx * 0.72, z = Math.sin(a) * rz * 0.72;
    pos.push(x, hMid, z);
    nrm.push(...normalize([x / rx, 0.65, z / rz]));
  }
  // Ring 3: upper crown shoulder
  for (let i = 0; i < RINGS; i++) {
    const a = (i / RINGS) * Math.PI * 2;
    const x = Math.cos(a) * rx * 0.36, z = Math.sin(a) * rz * 0.36;
    pos.push(x, hTop * 0.88, z);
    nrm.push(...normalize([x / rx, 0.92, z / rz]));
  }
  // Pole top
  const topPole = 1 + RINGS * 3;
  pos.push(0, hTop, 0); nrm.push(0, 1, 0);

  const outward = (a, b, c) => {
    const p = (v, k) => pos[v * 3 + k];
    const cx = (p(a, 0) + p(b, 0) + p(c, 0)) / 3, cy = (p(a, 1) + p(b, 1) + p(c, 1)) / 3 - hTop * 0.35, cz = (p(a, 2) + p(b, 2) + p(c, 2)) / 3;
    const e = [p(b, 0) - p(a, 0), p(b, 1) - p(a, 1), p(b, 2) - p(a, 2)];
    const f = [p(c, 0) - p(a, 0), p(c, 1) - p(a, 1), p(c, 2) - p(a, 2)];
    const n = cross(e, f);
    idx.push(...(n[0] * cx + n[1] * cy + n[2] * cz >= 0 ? [a, b, c] : [a, c, b]));
  };
  for (let i = 0; i < RINGS; i++) {
    const j = (i + 1) % RINGS;
    outward(0, 1 + j, 1 + i);
    outward(1 + i, 1 + j, 1 + RINGS + i);
    outward(1 + j, 1 + RINGS + j, 1 + RINGS + i);
    outward(1 + RINGS + i, 1 + RINGS + j, 1 + 2 * RINGS + j);
    outward(1 + RINGS + i, 1 + 2 * RINGS + j, 1 + 2 * RINGS + i);
    outward(1 + 2 * RINGS + i, 1 + 2 * RINGS + j, topPole);
  }

  const census = edgeCensus(idx);
  if (census.boundary || census.nonManifold) throw Error(`Flora far body is not closed: ${JSON.stringify(census)}`);

  const position = Float64Array.from(pos), normal = Float64Array.from(nrm), index = Int32Array.from(idx);
  const SV = position.length / 3, ST = index.length / 3;
  const chain = collapseChain(position, index, CHAIN_LEAST_TRIANGLES), S = chain.steps.length;
  let depth = 0;
  for (let v = 0; v < SV; v++) { let d = 0; for (let w = v; chain.dieStep[w] >= 0; w = chain.target[w]) d++; depth = Math.max(depth, d); }
  if (depth > CONTINUUM_HOPS) throw Error(`Flora far chain depth ${depth} exceeds ${CONTINUUM_HOPS}`);

  const allBase = Array.from({ length: ST }, (_, t) => t);
  // Set far-body error past the 0..16.5 m stand window so real 3D folded botanical clusters stay active across the full
  // near botanical stand radius instead of dropping into a coarse convex dome at 6-7 m.
  const baseError = Math.max(0.068, hTop * 0.24);
  const measured = new Float64Array(S + 1), inflates = new Float64Array(S + 1), stepCorners = new Int32Array(ST * 3);
  const near = (px, py, pz, list, cs) => {
    let best = Infinity;
    for (const t of list) {
      const a = cs[t * 3] * 3, b = cs[t * 3 + 1] * 3, c = cs[t * 3 + 2] * 3;
      closestOnTriangle(px, py, pz, position[a], position[a + 1], position[a + 2], position[b], position[b + 1], position[b + 2], position[c], position[c + 1], position[c + 2]);
      best = Math.min(best, closest[0]);
    }
    return Math.sqrt(best);
  };
  for (let s = 0; s <= S; s++) {
    const living = allBase.filter((t) => chain.death[t] < 0 || chain.death[t] > s);
    for (const t of living) for (let k = 0; k < 3; k++) stepCorners[t * 3 + k] = ancestor(chain, index[t * 3 + k], s);
    let err = 0;
    for (let v = 0; v < SV; v++) err = Math.max(err, near(position[v * 3], position[v * 3 + 1], position[v * 3 + 2], living, stepCorners));
    measured[s] = baseError + err;
    inflates[s] = s > 0 ? Math.min(0.03, err * 0.35) : 0;
  }
  const stepErrors = new Float64Array(S + 1);
  stepErrors[0] = measured[0];
  for (let s = 1; s <= S; s++) stepErrors[s] = Math.max(measured[s], stepErrors[s - 1] * (1 + STEP_RISE));

  const order = allBase.slice().sort((p, q) => (chain.death[q] < 0 ? Infinity : chain.death[q]) - (chain.death[p] < 0 ? Infinity : chain.death[p]));
  const dying = new Int32Array(S + 2);
  for (let t = 0; t < ST; t++) if (chain.death[t] >= 0) dying[chain.death[t]]++;
  const alive = [];
  for (let s = 0, n = ST; s <= S; s++) { n -= dying[s]; alive.push(n); }

  const steps = new Uint32Array((S + 1) * CONTINUUM_STEP_WORDS), stepFloats = new Float32Array(steps.buffer);
  for (let s = 0; s <= S; s++) {
    steps[s * CONTINUUM_STEP_WORDS] = alive[s];
    stepFloats[s * CONTINUUM_STEP_WORDS + 1] = stepErrors[s];
    stepFloats[s * CONTINUUM_STEP_WORDS + 2] = inflates[s];
  }

  const rxS = Math.max(rx, rz), ryS = Math.max(hTop * 0.5, 0.04);
  const far = {
    position: Float32Array.from(position),
    normal: Float32Array.from(normal),
    index: Uint32Array.from(index),
    order,
    chain,
    steps,
    farFirst: 0,
    stats: { inflateMax: Math.max(...inflates) },
    splat: { centre: [0, hTop * 0.45, 0], ry: ryS, rx: rxS, area: Math.PI * rxS * ryS },
  };
  const own = new Float64Array(SV * 12);
  for (let v = 0; v < SV; v++) {
    const cover = 0.82;
    own.set([0.72, 0.65, 0.18, ...topColour, cover, normal[v * 3], normal[v * 3 + 1], normal[v * 3 + 2], 0.35, 0], v * 12);
  }
  far.optics = packFarOptics(far, own, new Uint8Array(SV).fill(1));

  const farWind = new Uint32Array(SV);
  for (let v = 0; v < SV; v++) {
    const h = Math.max(0, position[v * 3 + 1]);
    const w = Math.min(1, (h / Math.max(windTop, 0.1)) ** 1.45);
    farWind[v] = packContinuumWind(w, ((position[v * 3] * 1.7 + position[v * 3 + 2] * 1.3) % 1 + 1) % 1);
  }

  return {
    far,
    farWind,
    chainInfo: { baseTriangles: ST, steps: S, coreTriangles: alive[S], farFirst: 0, baseError, firstError: stepErrors[0], lastError: stepErrors[S], hops: depth },
  };
}

function bakeArchetype(spec, id) {
  const organs = growArchetype(spec);
  // Rank organs so coarser levels keep prominent leaves, culms & flowers while dropping tiny secondary shoots/awns.
  organs.sort((a, b) => (b.priority * Math.sqrt(b.tris.length / 3)) - (a.priority * Math.sqrt(a.tris.length / 3)) || a.order - b.order);
  const keptAt = (index, level) => {
    if (level === 0) return true;
    const share = level === 1 ? 0.58 : 0.30;
    return index < Math.max(3, Math.ceil(organs.length * share));
  };
  const levelGrowth = [1.0, 1.42, 2.05];

  // Build welded vertices across the 3 organ-preserving levels + compute bounds & sway amplitude.
  let rawSway = 0, windTop = 0.08;
  const colSum = [0, 0, 0];
  let colCount = 0;
  for (const o of organs) {
    for (const v of o.verts) {
      const flex = Math.min(1.12, Math.max(0, v.along * 1.26));
      const r = Math.max(0, v.pos[1]) * flex ** 1.65 * (9.5 / (Math.min(22, Math.max(3, v.stiffness)) + 4.5));
      if (r > rawSway) rawSway = r;
      if (v.pos[1] > windTop) windTop = v.pos[1];
      if (v.organ === BOTANICAL_ORGAN.LIVE || v.organ === BOTANICAL_ORGAN.BASAL) {
        colSum[0] += v.colour[0]; colSum[1] += v.colour[1]; colSum[2] += v.colour[2]; colCount++;
      }
    }
  }
  const topColour = colCount ? colSum.map((c) => c / colCount) : [0.05, 0.09, 0.025];
  const headColour = spec.headColour.map((c) => c * ALBEDO_SCALE);

  const posList = [], nrmList = [], highList = [], wordList = [], windList = [];
  const levelOffsets = Array.from({ length: ORGAN_LEVELS }, () => new Map());
  for (let level = 0; level < ORGAN_LEVELS; level++) {
    const g = levelGrowth[level];
    organs.forEach((o, oi) => {
      if (!keptAt(oi, level)) return;
      const start = posList.length / 3;
      levelOffsets[level].set(oi, start);
      for (const v of o.verts) {
        posList.push(v.pos[0] + v.offset[0] * (g - 1), Math.max(0.001, v.pos[1] + v.offset[1] * (g - 1)), v.pos[2] + v.offset[2] * (g - 1));
        nrmList.push(v.normal[0], v.normal[1], v.normal[2]);
        const words = botanicalFloraVertex({ colour: v.colour, along: v.along, organ: v.organ, organSeed: v.organSeed, acrossFold: v.acrossFold });
        highList.push(words.high);
        wordList.push(words.word);
        const flex = Math.min(1.12, Math.max(0, v.along * 1.26));
        const r = Math.max(0, v.pos[1]) * flex ** 1.65 * (9.5 / (Math.min(22, Math.max(3, v.stiffness)) + 4.5));
        windList.push(packContinuumWind(rawSway > 0 ? r / rawSway : 0, o.order));
      }
    });
  }

  const position = Float32Array.from(posList), normal = Float32Array.from(nrmList);
  const high = Uint32Array.from(highList), word = Uint32Array.from(wordList), wind = Uint32Array.from(windList);

  const low = [Infinity, Infinity, Infinity], highB = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < position.length; i += 3) {
    for (let k = 0; k < 3; k++) { low[k] = Math.min(low[k], position[i + k]); highB[k] = Math.max(highB[k], position[i + k]); }
  }
  const { far, farWind, chainInfo } = bakeTuftFarBody(organs, { low, high: highB }, topColour, rawSway, windTop);
  for (let i = 0; i < far.position.length; i += 3) {
    for (let k = 0; k < 3; k++) { low[k] = Math.min(low[k], far.position[i + k]); highB[k] = Math.max(highB[k], far.position[i + k]); }
  }

  // Center quantization frame symmetrically in X and Z (low.x = -span/2, low.z = -span/2) so continuumWindDrape
  // maps local XZ linearly to [0..1] for exact hillside slope draping.
  const maxXZ = Math.max(Math.abs(low[0]), Math.abs(highB[0]), Math.abs(low[2]), Math.abs(highB[2])) + 0.02;
  const lowY = Math.floor(low[1] * 100 - 1) / 100;
  const spanY = highB[1] - lowY + 0.02;
  const span = Math.ceil(Math.max(maxXZ * 2, spanY) * 100) / 100;
  const frame = { low: [-span * 0.5, lowY, -span * 0.5], span };

  // Build cluster hierarchy across ORGAN_LEVELS, capped at CONTINUUM_CLUSTER_TRIANGLES (128 tris) per cluster.
  const levelErrors = [0, Math.min(chainInfo.firstError * 0.34, 0.018), Math.min(chainInfo.firstError * 0.72, 0.044)];
  const levelSpheres = [];
  for (let level = 0; level < ORGAN_LEVELS; level++) {
    const used = [];
    for (const [oi, start] of levelOffsets[level]) {
      for (let k = 0; k < organs[oi].verts.length; k++) used.push(start + k);
    }
    levelSpheres.push(sphereOfPoints(position, used));
  }
  // Ensure parent LOD sphere encloses child LOD sphere monotonically.
  for (let level = 1; level < ORGAN_LEVELS; level++) {
    const c = levelSpheres[level], ch = levelSpheres[level - 1];
    const dist = Math.hypot(ch[0] - c[0], ch[1] - c[1], ch[2] - c[2]) + ch[3];
    if (dist > c[3]) c[3] = dist * 1.001;
  }

  const clusters = [], indexList = [];
  for (let level = 0; level < ORGAN_LEVELS; level++) {
    const parentError = level + 1 < ORGAN_LEVELS ? levelErrors[level + 1] : Infinity;
    const parentLod = level + 1 < ORGAN_LEVELS ? levelSpheres[level + 1] : levelSpheres[level];
    let openTris = [], openVerts = [], triCount = 0;
    const flush = () => {
      if (!triCount) return;
      const first = indexList.length;
      for (const idx of openTris) indexList.push(idx);
      clusters.push({
        lod: levelSpheres[level], parentLod, cull: sphereOfPoints(position, openVerts),
        error: levelErrors[level], parentError, first, triangles: triCount, level, part: 0,
      });
      openTris = []; openVerts = []; triCount = 0;
    };
    for (const [oi, start] of levelOffsets[level]) {
      const o = organs[oi], t = o.tris.length / 3;
      if (t > CONTINUUM_CLUSTER_TRIANGLES) throw Error(`${spec.name} organ exceeds ${CONTINUUM_CLUSTER_TRIANGLES} tris (${t})`);
      if (triCount + t > CONTINUUM_CLUSTER_TRIANGLES) flush();
      for (const idx of o.tris) openTris.push(start + idx);
      for (let k = 0; k < o.verts.length; k++) openVerts.push(start + k);
      triCount += t;
    }
    flush();
  }
  clusters.sort((a, b) => b.parentError - a.parentError || a.level - b.level);

  const sourceTriangles = organs.reduce((n, o) => n + o.tris.length / 3, 0);
  const bakedClusters = {
    records: clusters,
    order: Uint32Array.from({ length: position.length / 3 }, (_, v) => v),
    indices: Uint32Array.from(indexList),
    count: clusters.length,
  };
  const body = packBotanicalFloraBody({
    triangles: sourceTriangles, frame, high, word, wind, farWind,
    sway: rawSway, role: spec.role, topColour, headColour,
  }, { welded: { position, normal }, clusters: bakedClusters, far });

  return {
    id,
    name: spec.name,
    role: spec.role,
    sourceTriangles,
    organs: organs.length,
    vertices: position.length / 3,
    clusters: clusters.length,
    height: +windTop.toFixed(4),
    sway: +rawSway.toFixed(4),
    span: +span.toFixed(4),
    chain: chainInfo,
    words: body.words,
  };
}

function bakeAll() {
  const started = Date.now();
  const baked = ARCHETYPES.map((spec, id) => bakeArchetype(spec, id));
  const atlas = assembleContinuumAtlas(baked.map((b) => b.words));
  checkContinuumAtlas(atlas, 'botanical flora');
  const types = continuumAtlasTypes(atlas);
  const bytes = new Uint8Array(atlas.buffer, atlas.byteOffset, atlas.byteLength);
  const gzip = zlib.gzipSync(bytes, { level: 9 });

  const outDir = path.join(root, path.dirname(BOTANICAL_FLORA_ASSETS['manifest.json']));
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(root, BOTANICAL_FLORA_ASSETS['atlas.bin.gz']), gzip);

  const manifest = {
    format: BOTANICAL_FLORA_FORMAT,
    version: BOTANICAL_FLORA_VERSION,
    generator: 'scripts/prepare-botanical-flora.mjs',
    types: baked.map((b, id) => ({
      id,
      name: b.name,
      role: b.role,
      sourceTriangles: b.sourceTriangles,
      organs: b.organs,
      vertices: b.vertices,
      clusters: b.clusters,
      height: b.height,
      sway: b.sway,
      span: b.span,
      entries: types[id],
      chain: b.chain,
    })),
    atlas: {
      words: atlas.length,
      bytes: bytes.byteLength,
      sha256: sha256(bytes),
      gzip: { file: path.basename(BOTANICAL_FLORA_ASSETS['atlas.bin.gz']), bytes: gzip.byteLength, sha256: sha256(gzip) },
      clusters: baked.reduce((n, b) => n + b.clusters, 0),
      sourceTriangles: baked.reduce((n, b) => n + b.sourceTriangles, 0),
    },
    bakeMs: Date.now() - started,
  };
  validateBotanicalFlora(manifest);
  fs.writeFileSync(path.join(root, BOTANICAL_FLORA_ASSETS['manifest.json']), `${JSON.stringify(manifest, null, 1)}\n`);
  for (const b of baked) {
    console.log(`  [${String(b.id).padStart(2)}] ${b.name.padEnd(20)} ${String(b.sourceTriangles).padStart(5)} tris, ${String(b.organs).padStart(3)} organs, ${String(b.clusters).padStart(2)} clusters, far ${b.chain.baseTriangles}->${b.chain.coreTriangles}, h=${b.height}m, span=${b.span}m`);
  }
  console.log(`Botanical flora atlas: ${baked.length} archetypes, ${(bytes.byteLength / 1024).toFixed(1)} KiB raw, ${(gzip.byteLength / 1024).toFixed(1)} KiB gzipped in ${manifest.bakeMs} ms`);
}

function checkAll() {
  const manifest = validateBotanicalFlora(JSON.parse(fs.readFileSync(path.join(root, BOTANICAL_FLORA_ASSETS['manifest.json']), 'utf8')));
  const gzip = fs.readFileSync(path.join(root, BOTANICAL_FLORA_ASSETS['atlas.bin.gz']));
  if (sha256(gzip) !== manifest.atlas.gzip.sha256) throw Error('Botanical flora gzip SHA-256 mismatch');
  const bytes = zlib.gunzipSync(gzip);
  if (sha256(bytes) !== manifest.atlas.sha256 || bytes.byteLength !== manifest.atlas.bytes) throw Error('Botanical flora raw SHA-256 or size mismatch');
  const words = checkContinuumAtlas(new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4), 'botanical flora');
  const types = continuumAtlasTypes(words);
  if (types.length !== manifest.types.length) throw Error(`Expected ${manifest.types.length} types, found ${types.length}`);
  console.log(`Botanical flora checked OK: ${types.length} archetypes, ${(bytes.byteLength / 1024).toFixed(1)} KiB raw (${(gzip.byteLength / 1024).toFixed(1)} KiB gzipped)`);
}

if (process.argv.includes('--check')) checkAll();
else { bakeAll(); checkAll(); }
