#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Garments worn over the dressed bodies (js/crew-continuum.js CREW_CONTINUUM_GARMENTS): a hide robe furred within for
// the people of the northern woodlands, a wool cloak for the colonists, put on in the cold. Each is cut to one body
// (its wearer's fit, scripts/fit-crew-body.py) and written as a fit of its own, which scripts/prepare-crew-continuum.mjs
// bakes as it bakes a body: the same pieces, the same posed error, the same rig, the same material.
//
//   node scripts/prepare-wardrobe.mjs [--only=algonquian-male-robe] [--fits=.tripo/1550-hd/fit-regions]
//                                     [--out=.tripo/1550-hd/wardrobe] [--no-bake]
//
// A garment is laid on its wearer standing at ease (the Idle clip's first frame), where it hangs as it is worn:
//   envelope   each 4 mm slice of the posed body, its outermost point at every degree about the body's axis, closed
//              to its convex hull (a robe spans the arms and both legs, never between them); smoothed down the body
//              without ever cutting in, and below the hands falling straight with a little flare.
//   profile    down each of 720 meridians, the envelope offset along its own normal by the garment's ease (close at the
//              collar, loose at the hem), measured by its length from the collar.
//   sheet      rows by length from the collar (a fur collar, the hide, a painted band, the hide, a fur hem), columns
//              round the body: a robe wraps once and overlaps its own front edge, a cloak hangs open at the front.
//              Folds deepen from the chest to the hem, outward only. Lined within, its edges closed.
//   skin       each point weighted as the body nearest it is (hands to forearms, feet to shins, the head to the neck),
//              and below the hips as a skirt is, by the legs; smoothed over the sheet. The sheet is then taken back to
//              the bind pose through each point's own blend of joints, so the game's skinning lays it where it hung.
//   wind       how freely each point moves, nothing at the collar to most at the hem (the SKINNED kind's wind stream).
//   picture    hide or wool without, fur or linen within, the bands painted where their rows lie.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { readGLB, createSkinAnimator } from '../js/gltf.js';
import { CREW_JOINT_COUNT, CREW_JOINT_NAMES, CREW_SLOT } from '../js/crew-skeleton.js';
import { CREW_CONTINUUM_GARMENTS } from '../js/crew-continuum.js';
import { crewContinuumRestPlaces } from '../js/crew-continuum-draw.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const FITS = path.resolve(ROOT, option('fits', '.tripo/1550-hd/fit-regions'));
const OUT = path.resolve(ROOT, option('out', '.tripo/1550-hd/wardrobe'));
const ONLY = option('only', null);
const DEFAULT_PBR_DIR = fs.existsSync('/Users/alexwall/dev/waterworld/.cache/nano-banana-3/wardrobe-masters')
  ? '/Users/alexwall/dev/waterworld/.cache/nano-banana-3/wardrobe-masters'
  : path.resolve(ROOT, '.cache/nano-banana-3/wardrobe-masters');
const PBR_DIR = path.resolve(ROOT, option('pbr-dir', DEFAULT_PBR_DIR));
const PICTURE = 2048;

// The cut of each kind. Lengths in metres along the sheet, ease in metres off the envelope.
//   hem         how far below the knee joint the hem falls
//   ease        off the envelope at the collar, the chest and the hem
//   flare       how much wider the sheet grows per metre it falls below the hands
//   folds       [count round the body, share] of the folds' waves; `fold` their depth at the hem
//   wrap        a robe's overlap of its own front edge (radians), and how far out each turn of it lies
//   gap         a cloak's opening at the front, at the collar and at the hem (radians)
//   bands       the fur collar, the painted band (its middle's height above the hem, and its width), the fur hem,
//               and the fur along a robe's outer front edge (a share of the turn)
//   thickness   of the sheet
//   outer       the region the outside is worn as (js/crew-continuum.js CREW_CONTINUUM_REGIONS: 1 the shirt's colour,
//               2 the trousers'); bands and the inside are paint, worn as the picture has them
const KINDS = Object.freeze({
  robe: {
    hem: { male: 0.05, female: 0.2 }, ease: [0.014, 0.026, 0.036], flare: 0.07, folds: [[7, 1], [11, 0.5], [17, 0.28]], fold: 0.05,
    wrap: 0.62, spiral: 0.009, gap: null, bands: { collar: 0.068, paint: [0.27, 0.105], hem: 0.048, edge: 0.034 }, thickness: 0.006, outer: 1,
  },
  cloak: {
    hem: { male: 0.08, female: 0.22 }, ease: [0.012, 0.022, 0.032], flare: 0.1, folds: [[6, 1], [10, 0.55], [15, 0.3]], fold: 0.055,
    wrap: 0, spiral: 0, gap: [0.18, 0.95], bands: { collar: 0.060, paint: null, hem: 0, edge: 0 }, thickness: 0.004, outer: 2,
  },
});
const ROW_STEP = 0.0095, COLUMN_STEP = 0.0095;
const SLICE = 0.004, BINS = 360, MERIDIANS = 720;

// ------------------------------------------------------------------------------------------------ the wearer
const COMPONENT = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
function accessorOf(asset, index) {
  const a = asset.json.accessors[index], view = asset.json.bufferViews[a.bufferView], Type = COMPONENT[a.componentType], n = WIDTH[a.type];
  const start = asset.bin.byteOffset + (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  return new Type(asset.bin.buffer.slice(start, start + a.count * n * Type.BYTES_PER_ELEMENT));
}
function readWearer(file) {
  const asset = readGLB(fs.readFileSync(file)), primitive = asset.json.meshes[0].primitives[0], at = primitive.attributes;
  const position = accessorOf(asset, at.POSITION), joints = accessorOf(asset, at.JOINTS_0), weights = accessorOf(asset, at.WEIGHTS_0);
  const animator = createSkinAnimator(asset);
  CREW_JOINT_NAMES.forEach((name, slot) => {
    if (animator.names[animator.joints[slot]] !== name) throw Error(`${file}: joint ${slot} is not ${name}`);
  });
  return { asset, animator, position, joints, weights, count: position.length / 3 };
}

// A palette's joint j applied to a point (column-major 4x4 skin matrices).
const applyJoint = (palette, j, x, y, z, out, at = 0) => {
  const m = j * 16;
  out[at] = palette[m] * x + palette[m + 4] * y + palette[m + 8] * z + palette[m + 12];
  out[at + 1] = palette[m + 1] * x + palette[m + 5] * y + palette[m + 9] * z + palette[m + 13];
  out[at + 2] = palette[m + 2] * x + palette[m + 6] * y + palette[m + 10] * z + palette[m + 14];
  return out;
};
function poseBody(wearer, palette) {
  const { position: P, joints: J, weights: W, count } = wearer, out = new Float32Array(count * 3), tmp = [0, 0, 0];
  for (let v = 0; v < count; v++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += Math.max(0, W[v * 4 + k]);
    for (let k = 0; k < 4; k++) {
      const w = Math.max(0, W[v * 4 + k]) / (sum || 1);
      if (!w) continue;
      applyJoint(palette, J[v * 4 + k], P[v * 3], P[v * 3 + 1], P[v * 3 + 2], tmp);
      out[v * 3] += w * tmp[0]; out[v * 3 + 1] += w * tmp[1]; out[v * 3 + 2] += w * tmp[2];
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ the envelope
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
// Andrew's monotone chain; points [x, z].
function hull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), q) <= 0) lower.pop(); lower.push(q); }
  for (const q of p.reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}
// How far from `c` a ray at angle `a` (0 toward +z, rising toward +x) leaves a convex polygon.
function hullRadius(poly, c, a) {
  const dx = Math.sin(a), dz = Math.cos(a);
  let best = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length], ex = q[0] - p[0], ez = q[1] - p[1];
    const den = dx * ez - dz * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((p[0] - c[0]) * ez - (p[1] - c[1]) * ex) / den, u = ((p[0] - c[0]) * dz - (p[1] - c[1]) * dx) / den;
    if (t > 0 && u >= -1e-6 && u <= 1 + 1e-6) best = Math.max(best, t);
  }
  return best;
}
// The body's axis at a height: through the pelvis, the chest and the neck.
function axisAt(axis, y) {
  if (y <= axis[0].y) return [axis[0].x, axis[0].z];
  for (let i = 1; i < axis.length; i++) if (y <= axis[i].y) { const t = (y - axis[i - 1].y) / (axis[i].y - axis[i - 1].y); return [lerp(axis[i - 1].x, axis[i].x, t), lerp(axis[i - 1].z, axis[i].z, t)]; }
  return [axis.at(-1).x, axis.at(-1).z];
}
function envelope(posed, landmarks, top, bottom) {
  const slices = Math.ceil((top - bottom) / SLICE) + 1, env = new Float32Array(slices * BINS).fill(-1), axis = landmarks.axis;
  const neck = new Float32Array(BINS).fill(-1);
  for (let v = 0; v < posed.length / 3; v++) {
    const y = posed[v * 3 + 1];
    if (y > top + SLICE * 0.5 || y < bottom - SLICE) continue;
    const s = Math.min(slices - 1, Math.max(0, Math.round((top - y) / SLICE))), [cx, cz] = axisAt(axis, y);
    const dx = posed[v * 3] - cx, dz = posed[v * 3 + 2] - cz, r = Math.hypot(dx, dz);
    const bin = (Math.floor(((Math.atan2(dx, dz) / (2 * Math.PI)) + 1) * BINS) % BINS);
    if (r > env[s * BINS + bin]) env[s * BINS + bin] = r;
    // The neck where the collar sits: the points of the top centimetre near the axis.
    if (y > top - 0.012 && r < 0.11 && r > neck[bin]) neck[bin] = r;
  }
  const closeRing = (radii, c) => {
    const points = [];
    for (let b = 0; b < BINS; b++) {
      if (radii[b] <= 0) continue;
      const a = ((b + 0.5) / BINS) * 2 * Math.PI;
      points.push([c[0] + radii[b] * Math.sin(a), c[1] + radii[b] * Math.cos(a)]);
    }
    const poly = hull(points);
    return (m) => (poly.length >= 3 ? hullRadius(poly, c, (m / MERIDIANS) * 2 * Math.PI) : 0);
  };
  // Each slice closed to its hull (a robe spans the arms and both legs, never between them), read on every meridian.
  const radius = new Float32Array(slices * MERIDIANS);
  for (let s = 0; s < slices; s++) {
    const ring = closeRing(env.subarray(s * BINS, (s + 1) * BINS), axisAt(axis, top - s * SLICE));
    for (let m = 0; m < MERIDIANS; m++) radius[s * MERIDIANS + m] = ring(m);
  }
  const neckRing = closeRing(neck, axisAt(axis, top)), collar = Float32Array.from({ length: MERIDIANS }, (_, m) => neckRing(m));
  // Round each slice: smoothed a little, never inside.
  for (let pass = 0; pass < 3; pass++) {
    const prev = radius.slice();
    for (let s = 0; s < slices; s++) for (let m = 0; m < MERIDIANS; m++) {
      const at = (k) => prev[s * MERIDIANS + ((m + k + MERIDIANS) % MERIDIANS)];
      radius[s * MERIDIANS + m] = Math.max(at(0), (at(-2) + 4 * at(-1) + 6 * at(0) + 4 * at(1) + at(2)) / 16);
    }
  }
  return { slices, radius, top, collar };
}

// Down each meridian, as cloth hangs: from the collar out over the shoulder, then down the body bridging every hollow
// (the least concave outline of the body on that meridian, its radius over its height), below the hands falling
// straight with a little flare; offset by the ease along its own normal, and measured by its length from the collar.
function profiles(env, landmarks, kind, bottom) {
  const { slices, radius, top, collar } = env, out = [], ease = kind.ease;
  const easeAt = (y) => (y > landmarks.chest ? lerp(ease[1], ease[0], smoothstep(landmarks.chest, top, y)) : lerp(ease[1], ease[2], smoothstep(landmarks.chest, bottom, y)));
  // Below the armpits the cloth comes no nearer the axis as it falls (it hangs from what holds it out: a shoulder, an
  // elbow, a hand); below the hands it flares a little.
  const fall = Math.max(1, Math.round((top - landmarks.armpits) / SLICE)), hang = Math.max(fall, Math.round((top - landmarks.hands) / SLICE));
  for (let m = 0; m < MERIDIANS; m++) {
    const f = Array.from({ length: slices }, (_, s) => radius[s * MERIDIANS + m]);
    for (let s = 1; s < slices; s++) if (!(f[s] > 0.02)) f[s] = f[s - 1];
    for (let s = fall; s < slices; s++) f[s] = Math.max(f[s], f[s - 1] + (s >= hang ? kind.flare * SLICE : 0));
    // The concave majorant of the radius over the slices (an upper hull, x the slice and y the radius).
    const chain = [];
    for (let s = 0; s < slices; s++) {
      while (chain.length >= 2) {
        const [s0, r0] = chain.at(-2), [s1, r1] = chain.at(-1);
        if ((s1 - s0) * (f[s] - r0) - (r1 - r0) * (s - s0) >= 0) chain.pop(); else break;
      }
      chain.push([s, f[s]]);
    }
    const g = new Float64Array(slices);
    for (let k = 0; k + 1 < chain.length; k++) {
      const [s0, r0] = chain[k], [s1, r1] = chain[k + 1];
      for (let s = s0; s <= s1; s++) g[s] = lerp(r0, r1, (s - s0) / Math.max(1, s1 - s0));
    }
    // The polyline: across the top from the collar, then down.
    const R = [], Y = [], start = Math.min(collar[m] || g[0], g[0]);
    for (let r = start; r < g[0] - 1e-6; r += SLICE) { R.push(r); Y.push(top); }
    for (let s = 0; s < slices; s++) { R.push(g[s]); Y.push(top - s * SLICE); }
    const n = R.length, pr = new Float64Array(n), py = new Float64Array(n), arc = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), dr = R[b] - R[a], dy = Y[b] - Y[a], len = Math.hypot(dr, dy) || 1;
      // The outward normal of a path that runs out and down: (-dy, dr) turned toward +r and +y.
      const e = easeAt(Y[i]);
      pr[i] = R[i] + (-dy / len) * e; py[i] = Y[i] + (dr / len) * e;
    }
    for (let i = 1; i < n; i++) if (py[i] > py[i - 1] - 1e-5) py[i] = py[i - 1] - 1e-5;
    for (let i = 1; i < n; i++) arc[i] = arc[i - 1] + Math.hypot(pr[i] - pr[i - 1], py[i] - py[i - 1]);
    out.push({ r: pr, y: py, arc, length: arc[n - 1] });
  }
  return out;
}
// A meridian's point at a length from the collar.
function along(profile, a) {
  const { arc, r, y } = profile;
  if (a <= 0) return [r[0], y[0]];
  if (a >= profile.length) return [r.at(-1), y.at(-1)];
  let lo = 0, hi = arc.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (arc[mid] <= a) lo = mid; else hi = mid; }
  const t = (a - arc[lo]) / Math.max(1e-9, arc[hi] - arc[lo]);
  return [lerp(r[lo], r[hi], t), lerp(y[lo], y[hi], t)];
}

// ------------------------------------------------------------------------------------------------ the sheet
// Rows by length from the collar, each band its own rows, so a band's edge is a row of the sheet and of the picture.
function rowPlan(kind) {
  const b = kind.bands, segments = [];
  const add = (name, from, to, region) => segments.push({ name, from, to, region });
  // Lengths as [share of the whole, metres]: the collar from the top, the hem from the bottom, the band at a share.
  const collar = b.collar, hem = b.hem;
  if (b.paint) {
    const [above, width] = b.paint;
    add('collar', [0, 0], [0, collar], 0);
    add('upper', [0, collar], [1, -above - width / 2], kind.outer);
    add('paint', [1, -above - width / 2], [1, -above + width / 2], 0);
    add('lower', [1, -above + width / 2], [1, -hem], kind.outer);
  } else {
    add('collar', [0, 0], [0, collar], 0);
    add('body', [0, collar], [1, -hem], kind.outer);
  }
  if (hem > 0) add('hem', [1, -hem], [1, 0], 0);
  return segments;
}
const atLength = (spec, length) => spec[0] * length + spec[1];

function buildSheet(kind, sex, landmarks, prof, seed) {
  const segments = rowPlan(kind), meanLength = prof.reduce((s, p) => s + p.length, 0) / prof.length;
  // Rows: each segment's own count, so that the rows lie about ROW_STEP apart on the mean meridian.
  const rows = [];
  segments.forEach((seg, i) => {
    const n = Math.max(2, Math.round((atLength(seg.to, meanLength) - atLength(seg.from, meanLength)) / ROW_STEP));
    for (let k = i === 0 ? 0 : 1; k <= n; k++) rows.push({ seg, t: k / n, region: k === 0 && i > 0 ? segments[i - 1].region : seg.region });
  });
  // The region a row's quads are worn as is its segment's; a point between two segments is the lower one's.
  const R = rows.length;
  const hemRadius = prof.reduce((s, p) => s + p.r.at(-1), 0) / prof.length;
  const turn = 2 * Math.PI + (kind.wrap || 0);
  const C = Math.max(64, Math.round((turn * hemRadius) / COLUMN_STEP));
  // Folds: a few waves round the body, each drifting as it falls.
  let state = seed >>> 0;
  const random = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
  const waves = kind.folds.map(([count, share]) => ({ count, share, phase: random() * 2 * Math.PI, drift: (random() - 0.5) * 3 }));
  const waveSum = waves.reduce((s, w) => s + w.share, 0);
  const front = kind.wrap ? -kind.wrap / 2 - 0.15 : 0;
  const positions = new Float64Array(R * C * 3), region = new Uint8Array(R * C), wind = new Float32Array(R * C * 2), uv = new Float32Array(R * C * 2);
  for (let i = 0; i < R; i++) {
    const { seg, t } = rows[i];
    const gap = kind.gap ? lerp(kind.gap[0], kind.gap[1], i / (R - 1)) : 0;
    for (let j = 0; j < C; j++) {
      const s = j / (C - 1);
      const theta = kind.gap ? gap / 2 + s * (2 * Math.PI - gap) : front + s * turn;
      const mf = ((((theta / (2 * Math.PI)) % 1) + 1) % 1) * MERIDIANS, m0 = Math.floor(mf) % MERIDIANS, m1 = (m0 + 1) % MERIDIANS, f = mf - Math.floor(mf);
      const p0 = prof[m0], p1 = prof[m1];
      const a0 = lerp(atLength(seg.from, p0.length), atLength(seg.to, p0.length), t), a1 = lerp(atLength(seg.from, p1.length), atLength(seg.to, p1.length), t);
      const [r0, y0] = along(p0, a0), [r1, y1] = along(p1, a1);
      let r = lerp(r0, r1, f);
      const y = lerp(y0, y1, f);
      r += (kind.spiral || 0) * s * (2 * Math.PI) / turn * (turn / (2 * Math.PI));
      // Folds deepen from the elbows to the hem. Above the hands they only stand out from the body; below, where the
      // cloth hangs clear of the legs, their valleys fall in as far as their ridges stand out.
      const depth = kind.fold * smoothstep(landmarks.hands + 0.25, landmarks.hem, y);
      if (depth > 0) {
        const v = i / (R - 1);
        let wave = 0;
        for (const w of waves) wave += w.share * (0.5 + 0.5 * Math.sin(w.count * theta + w.phase + w.drift * v));
        const inward = 0.5 * smoothstep(landmarks.hands, landmarks.hands - 0.2, y);
        r += depth * (wave / waveSum - inward);
      }
      const [cx, cz] = axisAt(landmarks.axis, y), at = i * C + j;
      positions[at * 3] = cx + r * Math.sin(theta); positions[at * 3 + 1] = y; positions[at * 3 + 2] = cz + r * Math.cos(theta);
      region[at] = rows[i].region;
      if (kind.bands.edge && s > 1 - kind.bands.edge) region[at] = 0;
      wind[at * 2] = 0.9 * smoothstep(landmarks.chest, landmarks.hem, y);
      wind[at * 2 + 1] = (s * 7.3) % 1;
      uv[at * 2] = s; uv[at * 2 + 1] = 0.5 * (i / (R - 1));
    }
  }
  return { R, C, rows, segments, positions, region, wind, uv };
}

// Outer and inner sheets, closed at every edge. Each point of the inner sheet and of the edges is a copy of an outer
// point, whose skin it wears (`source`).
function closeSheet(sheet, thickness) {
  const { R, C, positions } = sheet, N = R * C;
  const outerNormal = new Float64Array(N * 3);
  for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) {
    const p = (a, b) => [positions[(a * C + b) * 3], positions[(a * C + b) * 3 + 1], positions[(a * C + b) * 3 + 2]];
    const du = p(i, Math.min(C - 1, j + 1)).map((x, k) => x - p(i, Math.max(0, j - 1))[k]);
    const dv = p(Math.min(R - 1, i + 1), j).map((x, k) => x - p(Math.max(0, i - 1), j)[k]);
    // Columns run round toward +x from the front, rows down: dv x du points out.
    let n = [dv[1] * du[2] - dv[2] * du[1], dv[2] * du[0] - dv[0] * du[2], dv[0] * du[1] - dv[1] * du[0]];
    const l = Math.hypot(...n) || 1;
    n = n.map((x) => x / l);
    outerNormal.set(n, (i * C + j) * 3);
  }
  // Which way is out: the mean over the sheet points away from the axis.
  let outward = 0;
  for (let k = 0; k < N; k += 7) outward += outerNormal[k * 3] * positions[k * 3] + outerNormal[k * 3 + 2] * positions[k * 3 + 2];
  const sign = outward >= 0 ? 1 : -1;
  // A quad's triangles (a, b, c), (a, c, d) face along du x dv, against dv x du: the outer sheet's are turned when
  // dv x du faces out.
  const P = [], UV = [], REGION = [], WIND = [], SOURCE = [], index = [];
  const push = (src, pos, uv, region, wind) => { P.push(...pos); UV.push(...uv); REGION.push(region); WIND.push(...wind); SOURCE.push(src); return SOURCE.length - 1; };
  const outer = new Uint32Array(N), inner = new Uint32Array(N);
  for (let k = 0; k < N; k++) outer[k] = push(k, [positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]], [sheet.uv[k * 2], sheet.uv[k * 2 + 1]], sheet.region[k], [sheet.wind[k * 2], sheet.wind[k * 2 + 1]]);
  for (let k = 0; k < N; k++) {
    const n = [0, 1, 2].map((c) => outerNormal[k * 3 + c] * sign);
    inner[k] = push(k, [0, 1, 2].map((c) => positions[k * 3 + c] - n[c] * thickness), [sheet.uv[k * 2], 0.5 + sheet.uv[k * 2 + 1]], 0, [sheet.wind[k * 2], sheet.wind[k * 2 + 1]]);
  }
  const quad = (a, b, c, d, flip) => { if (flip) index.push(a, c, b, a, d, c); else index.push(a, b, c, a, c, d); };
  // Winding faces out for the outer sheet, in for the inner (its outside is the lining).
  const outFlip = sign > 0;
  for (let i = 0; i + 1 < R; i++) for (let j = 0; j + 1 < C; j++) {
    const a = i * C + j, b = i * C + j + 1, c = (i + 1) * C + j + 1, d = (i + 1) * C + j;
    quad(outer[a], outer[b], outer[c], outer[d], outFlip);
    quad(inner[a], inner[b], inner[c], inner[d], !outFlip);
  }
  // Edges: each its own copies of the two sheets' points, worn as the lining.
  const edge = (ks, flip) => {
    const o = ks.map((k) => push(k, [positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]], [sheet.uv[k * 2], 0.5 + sheet.uv[k * 2 + 1] * 0.999 + 0.0004], 0, [sheet.wind[k * 2], sheet.wind[k * 2 + 1]]));
    const n = ks.map((k) => push(k, P.slice(inner[k] * 3, inner[k] * 3 + 3), [sheet.uv[k * 2], 0.5 + sheet.uv[k * 2 + 1] * 0.999], 0, [sheet.wind[k * 2], sheet.wind[k * 2 + 1]]));
    for (let i = 0; i + 1 < ks.length; i++) quad(o[i], o[i + 1], n[i + 1], n[i], flip);
  };
  edge(Array.from({ length: C }, (_, j) => j), !outFlip);
  edge(Array.from({ length: C }, (_, j) => (R - 1) * C + j), outFlip);
  edge(Array.from({ length: R }, (_, i) => i * C), outFlip);
  edge(Array.from({ length: R }, (_, i) => i * C + C - 1), !outFlip);
  return { position: Float64Array.from(P), uv: Float32Array.from(UV), region: Uint8Array.from(REGION), wind: Float32Array.from(WIND), source: Uint32Array.from(SOURCE), index: Uint32Array.from(index), outerCount: N };
}

// ------------------------------------------------------------------------------------------------ skin
// The joints a garment may follow: what the body's hands, feet, head and face carry, it gives to the forearm, the shin
// and the neck, so a robe is not wrung by a wrist or a glance.
const FOLLOW = CREW_JOINT_NAMES.map((name, j) => {
  if (j === CREW_SLOT.root) return CREW_SLOT.pelvis;
  if (/^(neck_02|head|FACIAL_)/.test(name)) return CREW_SLOT.neck_01;
  const hand = /^(hand|index|middle|ring|pinky|thumb)_.*?([lr])$/.exec(name);
  if (hand) return CREW_SLOT[`lowerarm_${hand[2]}`];
  const foot = /^(foot|ball)_([lr])$/.exec(name);
  if (foot) return CREW_SLOT[`calf_${foot[2]}`];
  return j;
});
function skinSheet(sheet, wearer, posed, landmarks) {
  const { R, C, positions } = sheet, N = R * C, J = CREW_JOINT_COUNT;
  // A hash grid of the posed body.
  const cell = 0.03, key = (a, b, c) => ((a + 512) * 1024 + (b + 512)) * 1024 + (c + 512), grid = new Map();
  for (let v = 0; v < wearer.count; v += 2) {
    const k = key(Math.floor(posed[v * 3] / cell), Math.floor(posed[v * 3 + 1] / cell), Math.floor(posed[v * 3 + 2] / cell));
    let list = grid.get(k);
    if (!list) grid.set(k, (list = []));
    list.push(v);
  }
  const W = new Float64Array(N * J);
  for (let n = 0; n < N; n++) {
    const x = positions[n * 3], y = positions[n * 3 + 1], z = positions[n * 3 + 2];
    // Below the hips, as a skirt: the pelvis holding the top, each leg its own side, the shins below the knees.
    const skirt = smoothstep(landmarks.pelvis.y, landmarks.pelvis.y - 0.18, y);
    if (skirt < 1) {
      // The body's points nearest, ring by ring of cells, until eight are found and the ring is past the eighth.
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell), found = [];
      for (let ring = 0; ring <= 16; ring++) {
        for (let a = -ring; a <= ring; a++) for (let b = -ring; b <= ring; b++) for (let c = -ring; c <= ring; c++) {
          if (Math.max(Math.abs(a), Math.abs(b), Math.abs(c)) !== ring) continue;
          for (const v of grid.get(key(cx + a, cy + b, cz + c)) ?? []) found.push([v, (posed[v * 3] - x) ** 2 + (posed[v * 3 + 1] - y) ** 2 + (posed[v * 3 + 2] - z) ** 2]);
        }
        if (found.length >= 8) {
          found.sort((p, q) => p[1] - q[1]);
          if (Math.sqrt(found[7][1]) <= ring * cell) break;
        }
      }
      found.sort((p, q) => p[1] - q[1]);
      const near = found.slice(0, 8), d0 = Math.sqrt(near[0]?.[1] ?? 1);
      let total = 0;
      for (const [v, d2] of near) {
        const w = 1 / (d2 + (0.25 * d0) ** 2 + 1e-6);
        for (let k = 0; k < 4; k++) {
          const wk = Math.max(0, wearer.weights[v * 4 + k]);
          if (wk) W[n * J + FOLLOW[wearer.joints[v * 4 + k]]] += w * wk;
        }
        total += w;
      }
      for (let j = 0; j < J; j++) W[n * J + j] /= total || 1;
    }
    if (skirt > 0) {
      const side = smoothstep(-0.07, 0.07, x - landmarks.pelvis.x), hold = smoothstep(landmarks.pelvis.y - 0.24, landmarks.pelvis.y + 0.02, y);
      const shin = smoothstep(landmarks.knee + 0.08, landmarks.knee - 0.1, y), leg = 1 - hold;
      const target = new Map([[CREW_SLOT.pelvis, hold], [CREW_SLOT.thigh_l, leg * side * (1 - shin)], [CREW_SLOT.thigh_r, leg * (1 - side) * (1 - shin)], [CREW_SLOT.calf_l, leg * side * shin], [CREW_SLOT.calf_r, leg * (1 - side) * shin]]);
      for (let j = 0; j < J; j++) W[n * J + j] = W[n * J + j] * (1 - skirt) + (target.get(j) ?? 0) * skirt;
    }
  }
  // Smoothed over the sheet, so no fold is torn between two joints.
  for (let pass = 0; pass < 8; pass++) {
    const prev = W.slice();
    for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) {
      const n = i * C + j, around = [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]].filter(([a, b]) => a >= 0 && a < R && b >= 0 && b < C).map(([a, b]) => a * C + b);
      for (let k = 0; k < J; k++) {
        let s = 0;
        for (const m of around) s += prev[m * J + k];
        W[n * J + k] = 0.5 * prev[n * J + k] + 0.5 * (s / around.length);
      }
    }
  }
  // The four heaviest less the fifth's weight, summing to one: a joint leaves a point's four at no weight, so the skin
  // stays continuous over the sheet (as scripts/prepare-crew-continuum.mjs continuousSkin keeps a body's).
  const joints = new Uint8Array(N * 4), weights = new Float32Array(N * 4);
  for (let n = 0; n < N; n++) {
    const list = Array.from({ length: J }, (_, j) => [j, W[n * J + j]]).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const fifth = list[4][1], kept = list.slice(0, 4).map(([j, w]) => [j, Math.max(0, w - fifth)]);
    const sum = kept.reduce((s, [, w]) => s + w, 0);
    if (!(sum > 1e-6)) throw Error(`Sheet point ${n} holds five joints alike`);
    kept.forEach(([j, w], k) => { joints[n * 4 + k] = w > 0 ? j : kept[0][0]; weights[n * 4 + k] = w / sum; });
  }
  return { joints, weights };
}

// Each point taken from the pose it hung in back to the bind pose, through its own blend of joints; its normal so that
// the game's skinning (js/wgsl/continuum-kinds.js, the blend's linear part) turns it back to the one it had.
function unpose(closed, skin, palette) {
  const n = closed.source.length, rest = new Float32Array(n * 3), restNormal = new Float32Array(n * 3);
  const posedNormal = vertexNormals(closed.position, closed.index, n);
  let worst = 0;
  for (let v = 0; v < n; v++) {
    const s = closed.source[v], M = new Float64Array(12);
    for (let k = 0; k < 4; k++) {
      const w = skin.weights[s * 4 + k];
      if (!w) continue;
      const m = skin.joints[s * 4 + k] * 16;
      for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) M[c * 3 + r] += w * palette[m + c * 4 + r];
    }
    const a = M[0], b = M[3], c = M[6], d = M[1], e = M[4], f = M[7], g = M[2], h = M[5], i = M[8];
    const A = e * i - f * h, B = f * g - d * i, Cc = d * h - e * g, det = a * A + b * B + c * Cc;
    const inv = [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, Cc, b * g - a * h, a * e - b * d].map((x) => x / det);
    const p = [0, 1, 2].map((k) => closed.position[v * 3 + k] - M[9 + k]);
    for (let r = 0; r < 3; r++) rest[v * 3 + r] = inv[r * 3] * p[0] + inv[r * 3 + 1] * p[1] + inv[r * 3 + 2] * p[2];
    const q = [0, 1, 2].map((k) => posedNormal[v * 3 + k]), nr = [0, 1, 2].map((r) => inv[r * 3] * q[0] + inv[r * 3 + 1] * q[1] + inv[r * 3 + 2] * q[2]), l = Math.hypot(...nr) || 1;
    for (let r = 0; r < 3; r++) restNormal[v * 3 + r] = nr[r] / l;
    // The round trip, as the game poses it.
    const back = [0, 1, 2].map((r) => M[r] * rest[v * 3] + M[3 + r] * rest[v * 3 + 1] + M[6 + r] * rest[v * 3 + 2] + M[9 + r]);
    worst = Math.max(worst, Math.hypot(...back.map((x, k) => x - closed.position[v * 3 + k])));
  }
  if (worst > 1e-4) throw Error(`The garment does not pose back to where it hung (${worst} m off)`);
  return { rest, restNormal };
}
function vertexNormals(P, index, n) {
  const N = new Float64Array(n * 3);
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t], index[t + 1], index[t + 2]];
    const e = [0, 1, 2].map((k) => P[b * 3 + k] - P[a * 3 + k]), f = [0, 1, 2].map((k) => P[c * 3 + k] - P[a * 3 + k]);
    const x = e[1] * f[2] - e[2] * f[1], y = e[2] * f[0] - e[0] * f[2], z = e[0] * f[1] - e[1] * f[0];
    for (const v of [a, b, c]) { N[v * 3] += x; N[v * 3 + 1] += y; N[v * 3 + 2] += z; }
  }
  for (let v = 0; v < n; v++) { const l = Math.hypot(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]) || 1; N[v * 3] /= l; N[v * 3 + 1] /= l; N[v * 3 + 2] /= l; }
  return N;
}

// ------------------------------------------------------------------------------------------------ the picture
// Zero-dependency 8-bit non-interlaced PNG decoder for 2K Nano Banana 3 wardrobe PBR masters
// (scripts/nano-banana-wardrobe-pbr.py: albedo, normal, roughness, height, ao).
function decodePNG(bytes) {
  if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47 || bytes.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw Error('Not a valid PNG file');
  }
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idats = [];
  for (let off = 8; off + 8 <= bytes.length;) {
    const len = bytes.readUInt32BE(off);
    const type = bytes.toString('ascii', off + 4, off + 8);
    const body = bytes.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      bitDepth = body[8]; colorType = body[9]; interlace = body[12];
    } else if (type === 'IDAT') {
      idats.push(body);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  if (bitDepth !== 8 || interlace !== 0) throw Error(`Unsupported PNG format (depth=${bitDepth}, interlace=${interlace})`);
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 6 ? 4 : 0;
  if (!channels) throw Error(`Unsupported PNG colorType=${colorType}`);
  const inflated = zlib.inflateSync(Buffer.concat(idats));
  const stride = width * channels, out = new Uint8Array(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1, dstRow = y * stride, prevRow = (y - 1) * stride;
    for (let i = 0; i < stride; i++) {
      const raw = inflated[srcRow + i];
      const left = i >= channels ? out[dstRow + i - channels] : 0;
      const up = y > 0 ? out[prevRow + i] : 0;
      const upLeft = y > 0 && i >= channels ? out[prevRow + i - channels] : 0;
      let val = raw;
      if (filter === 1) val = (raw + left) & 255;
      else if (filter === 2) val = (raw + up) & 255;
      else if (filter === 3) val = (raw + ((left + up) >> 1)) & 255;
      else if (filter === 4) val = (raw + paeth(left, up, upLeft)) & 255;
      out[dstRow + i] = val;
    }
  }
  return { width, height, channels, data: out };
}

function buildMipChain(img, isNormal = false) {
  const levels = [img];
  let cur = img;
  while (cur.width > 16 && cur.height > 16 && (cur.width & 1) === 0 && (cur.height & 1) === 0) {
    const nw = cur.width >> 1, nh = cur.height >> 1, C = cur.channels;
    const out = new Uint8Array(nw * nh * C), src = cur.data, sw = cur.width;
    for (let y = 0; y < nh; y++) {
      const y0 = y * 2, y1 = y0 + 1;
      for (let x = 0; x < nw; x++) {
        const x0 = x * 2, x1 = x0 + 1;
        const i00 = (y0 * sw + x0) * C, i10 = (y0 * sw + x1) * C, i01 = (y1 * sw + x0) * C, i11 = (y1 * sw + x1) * C;
        const dst = (y * nw + x) * C;
        if (isNormal && C >= 3) {
          let nx = ((src[i00] + src[i10] + src[i01] + src[i11]) / 510) - 1;
          let ny = ((src[i00 + 1] + src[i10 + 1] + src[i01 + 1] + src[i11 + 1]) / 510) - 1;
          let nz = Math.max(0.2, ((src[i00 + 2] + src[i10 + 2] + src[i01 + 2] + src[i11 + 2]) / 510) - 1);
          const l = Math.hypot(nx, ny, nz) || 1;
          out[dst] = Math.max(0, Math.min(255, Math.round(((nx / l) * 0.5 + 0.5) * 255)));
          out[dst + 1] = Math.max(0, Math.min(255, Math.round(((ny / l) * 0.5 + 0.5) * 255)));
          out[dst + 2] = Math.max(128, Math.min(255, Math.round(((nz / l) * 0.5 + 0.5) * 255)));
        } else {
          for (let c = 0; c < C; c++) out[dst + c] = (src[i00 + c] + src[i10 + c] + src[i01 + c] + src[i11 + c] + 2) >> 2;
        }
      }
    }
    cur = { width: nw, height: nh, channels: C, data: out };
    levels.push(cur);
  }
  return levels;
}

let cachedWardrobePBR = null;
function loadWardrobePBR() {
  if (cachedWardrobePBR) return cachedWardrobePBR;
  const names = ['wool_broadcloth', 'linen_lining', 'cloak_collar_trim', 'deerskin_hide', 'algonquian_band', 'woodland_fur'];
  const lib = {};
  for (const name of names) {
    const dir = path.join(PBR_DIR, name);
    const albPath = path.join(dir, `${name}_albedo.png`);
    if (!fs.existsSync(albPath)) {
      throw Error(`Missing Nano Banana 3 wardrobe PBR master: ${albPath}\nRun: python3 scripts/nano-banana-wardrobe-pbr.py --workers 3`);
    }
    lib[name] = {
      albedo: buildMipChain(decodePNG(fs.readFileSync(albPath)), false),
      normal: buildMipChain(decodePNG(fs.readFileSync(path.join(dir, `${name}_normal.png`))), true),
      roughness: buildMipChain(decodePNG(fs.readFileSync(path.join(dir, `${name}_roughness.png`))), false),
      height: buildMipChain(decodePNG(fs.readFileSync(path.join(dir, `${name}_height.png`))), false),
      ao: buildMipChain(decodePNG(fs.readFileSync(path.join(dir, `${name}_ao.png`))), false),
    };
  }
  cachedWardrobePBR = lib;
  return lib;
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
function sampleRGB(img, u, v, wrapV, out) {
  const { width: W, height: H, channels: C, data } = img;
  const uu = ((u % 1) + 1) % 1;
  const vv = wrapV ? (((v % 1) + 1) % 1) : clamp01(v);
  const fx = uu * W - 0.5, fy = vv * H - 0.5;
  const x0 = ((Math.floor(fx) % W) + W) % W, x1 = (x0 + 1) % W;
  const y0 = wrapV ? (((Math.floor(fy) % H) + H) % H) : Math.max(0, Math.min(H - 1, Math.floor(fy)));
  const y1 = wrapV ? ((y0 + 1) % H) : Math.max(0, Math.min(H - 1, y0 + 1));
  const tx = fx - Math.floor(fx), ty = fy - Math.floor(fy);
  const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
  const i00 = (y0 * W + x0) * C, i10 = (y0 * W + x1) * C, i01 = (y1 * W + x0) * C, i11 = (y1 * W + x1) * C;
  const inv = 1 / 255;
  out[0] = (data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11) * inv;
  out[1] = (data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11) * inv;
  out[2] = (data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11) * inv;
  return out;
}
function sampleL(img, u, v, wrapV) {
  const { width: W, height: H, channels: C, data } = img;
  const uu = ((u % 1) + 1) % 1;
  const vv = wrapV ? (((v % 1) + 1) % 1) : clamp01(v);
  const fx = uu * W - 0.5, fy = vv * H - 0.5;
  const x0 = ((Math.floor(fx) % W) + W) % W, x1 = (x0 + 1) % W;
  const y0 = wrapV ? (((Math.floor(fy) % H) + H) % H) : Math.max(0, Math.min(H - 1, Math.floor(fy)));
  const y1 = wrapV ? ((y0 + 1) % H) : Math.max(0, Math.min(H - 1, y0 + 1));
  const tx = fx - Math.floor(fx), ty = fy - Math.floor(fy);
  const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
  return (data[(y0 * W + x0) * C] * w00 + data[(y0 * W + x1) * C] * w10 + data[(y1 * W + x0) * C] * w01 + data[(y1 * W + x1) * C] * w11) / 255;
}
const _tmpMipA = [0, 0, 0], _tmpMipN = [0, 0, 1];
function sampleChainRGB(chain, u, v, wrapV, lod, out) {
  const maxL = chain.length - 1;
  const cl = Math.max(0, Math.min(maxL, lod));
  const l0 = Math.floor(cl), l1 = Math.min(maxL, l0 + 1), f = cl - l0;
  sampleRGB(chain[l0], u, v, wrapV, out);
  if (f > 1e-4 && l1 !== l0) {
    sampleRGB(chain[l1], u, v, wrapV, _tmpMipA);
    out[0] = lerp(out[0], _tmpMipA[0], f); out[1] = lerp(out[1], _tmpMipA[1], f); out[2] = lerp(out[2], _tmpMipA[2], f);
  }
  return out;
}
function sampleChainL(chain, u, v, wrapV, lod) {
  const maxL = chain.length - 1;
  const cl = Math.max(0, Math.min(maxL, lod));
  const l0 = Math.floor(cl), l1 = Math.min(maxL, l0 + 1), f = cl - l0;
  const v0 = sampleL(chain[l0], u, v, wrapV);
  return f > 1e-4 && l1 !== l0 ? lerp(v0, sampleL(chain[l1], u, v, wrapV), f) : v0;
}
// Trilinear mip-filtered PBR sample using exact texel-to-pixel footprint (eliminates weave moiré on cloaks & linings).
function samplePBR(mat, u, v, wrapV, outAlb, outNrm, lod = 0) {
  sampleChainRGB(mat.albedo, u, v, wrapV, lod, outAlb);
  sampleChainRGB(mat.normal, u, v, wrapV, lod, outNrm);
  outNrm[0] = outNrm[0] * 2 - 1; outNrm[1] = outNrm[1] * 2 - 1; outNrm[2] = Math.max(0.2, outNrm[2] * 2 - 1);
  const ao = sampleChainL(mat.ao, u, v, wrapV, lod);
  const hgt = sampleChainL(mat.height, u, v, wrapV, lod);
  const rgh = sampleChainL(mat.roughness, u, v, wrapV, lod);
  return { ao, hgt, rgh };
}
// Exact mip level for sampling a 1024x1024 master into a destination region of (dstW x dstH) pixels at (repsU x repsV).
const mipLodFor = (srcSize, repsU, repsV, dstW, dstH) => Math.max(0, Math.log2(Math.max((repsU * srcSize) / dstW, (repsV * srcSize) / dstH)) - 0.35);

// Value noise, hashed; fbm of it. Deterministic per garment for organic seam wobble & pelt patchwork.
function noiseField(seed) {
  const hash = (x, y) => { let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed, 2246822519)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  const value = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    return lerp(lerp(hash(xi, yi), hash(xi + 1, yi), sx), lerp(hash(xi, yi + 1), hash(xi + 1, yi + 1), sx), sy);
  };
  const fbm = (x, y, octaves = 4) => { let s = 0, a = 0.5, f = 1, n = 0; for (let o = 0; o < octaves; o++) { s += a * value(x * f, y * f); n += a; a *= 0.5; f *= 2.03; } return s / n; };
  return { hash, value, fbm };
}

// Role-specific tailoring recipes on top of the 2K Nano Banana 3 fabric/trim PBR masters.
const GARMENT_TAILORING = Object.freeze({
  'captain-cloak': {
    woolSwatchM: 0.14, linenSwatchM: 0.13, gores: 6, collarFurShare: 0.46, collarTint: [1.05, 0.98, 0.88], braidBoost: 1.38,
    facingWidth: 0.044, weltStrength: 1.0, stitchBright: 1.18, liningTint: [1.03, 1.01, 0.97],
  },
  'soldier-cloak': {
    woolSwatchM: 0.17, linenSwatchM: 0.15, gores: 5, collarFurShare: 0.0, collarTint: [0.88, 0.90, 0.96], braidBoost: 0.95,
    facingWidth: 0.038, weltStrength: 1.15, stitchBright: 0.92, liningTint: [0.95, 0.94, 0.92],
  },
  'sailor-male-cloak': {
    woolSwatchM: 0.20, linenSwatchM: 0.16, gores: 4, collarFurShare: 0.0, collarTint: [0.92, 0.86, 0.78], braidBoost: 0.82,
    facingWidth: 0.034, weltStrength: 1.25, stitchBright: 1.08, liningTint: [0.94, 0.90, 0.84],
  },
  'villager-female-cloak': {
    woolSwatchM: 0.155, linenSwatchM: 0.135, gores: 6, collarFurShare: 0.0, collarTint: [1.10, 0.94, 0.80], braidBoost: 1.22,
    facingWidth: 0.040, weltStrength: 0.95, stitchBright: 1.14, liningTint: [1.02, 0.99, 0.93],
  },
  'algonquian-male-robe': {
    hideSwatchM: 0.30, furSwatchM: 0.22, peltCols: 7, peltRows: 3, bandPhaseU: 0.0, bandWarm: [1.0, 1.0, 1.0],
    hideTint: [0.80, 0.78, 0.88], furOuterTint: [1.02, 0.98, 0.96], furInnerTint: [1.14, 1.10, 1.04],
  },
  'algonquian-female-robe': {
    hideSwatchM: 0.28, furSwatchM: 0.21, peltCols: 6, peltRows: 3, bandPhaseU: 0.5, bandWarm: [1.05, 0.97, 0.95],
    hideTint: [0.83, 0.80, 0.90], furOuterTint: [0.96, 0.93, 0.92], furInnerTint: [1.16, 1.12, 1.06],
  },
});

// Composites 2048x2048 de-lit Albedo (with calibrated micro-AO & non-directional stitch/weave relief),
// OpenGL tangent Normal, and calibrated Roughness PNGs directly from the 2K Nano Banana 3 PBR masters.
function paint(entry, kind, sheet, metrics, seed) {
  const size = PICTURE, pbr = loadWardrobePBR(), noise = noiseField(seed);
  const tailor = GARMENT_TAILORING[entry.id] ?? {};
  const rgb = new Uint8Array(size * size * 3);
  const nrmOut = new Uint8Array(size * size * 3);
  const rghOut = new Uint8Array(size * size);

  const R = sheet.R, rowV = (i) => 0.5 * (i / (R - 1));
  const collarEnd = sheet.rows.findLastIndex((r) => r.seg.name === 'collar');
  const collarV = rowV(collarEnd);
  const paintStart = sheet.rows.findIndex((r) => r.seg.name === 'paint');
  const paintEnd = sheet.rows.findLastIndex((r) => r.seg.name === 'paint');
  const paintV0 = paintStart >= 0 ? rowV(paintStart) : -1;
  const paintV1 = paintEnd >= 0 ? rowV(paintEnd) : -1;
  const hemStart = sheet.rows.findIndex((r) => r.seg.name === 'hem');
  const hemV = hemStart >= 0 ? rowV(hemStart) : 0.5;
  const edgeU = kind.bands.edge ? 1 - kind.bands.edge : 2;

  const { meanLength, meanCirc, collarCirc } = metrics;
  const a0 = [0, 0, 0], n0 = [0, 0, 1], a1 = [0, 0, 0], n1 = [0, 0, 1];
  const mixRGB = (dst, src, t) => { dst[0] = lerp(dst[0], src[0], t); dst[1] = lerp(dst[1], src[1], t); dst[2] = lerp(dst[2], src[2], t); };
  const mixNrm = (dst, src, t) => { dst[0] = lerp(dst[0], src[0], t); dst[1] = lerp(dst[1], src[1], t); dst[2] = lerp(dst[2], src[2], t); };
  // Subtle non-directional micro-cavity AO + crest contrast baked into de-lit albedo so twill ribs,
  // braided cords, sinew stitches, and fur guard hairs read crisply at every mip level without directional bias.
  const applyRelief = (alb, ao, hgt, aoWeight, crestWeight) => {
    const mult = lerp(1.0, ao, aoWeight) * (1.0 + (hgt - 0.5) * crestWeight);
    alb[0] = clamp01(alb[0] * mult); alb[1] = clamp01(alb[1] * mult); alb[2] = clamp01(alb[2] * mult);
  };

  const writePixel = (x, y, c, n, rgh) => {
    const o = (y * size + x) * 3;
    rgb[o] = Math.max(0, Math.min(255, Math.round(clamp01(c[0]) * 255)));
    rgb[o + 1] = Math.max(0, Math.min(255, Math.round(clamp01(c[1]) * 255)));
    rgb[o + 2] = Math.max(0, Math.min(255, Math.round(clamp01(c[2]) * 255)));
    const nl = Math.hypot(n[0], n[1], Math.max(0.15, n[2])) || 1;
    nrmOut[o] = Math.max(0, Math.min(255, Math.round(((n[0] / nl) * 0.5 + 0.5) * 255)));
    nrmOut[o + 1] = Math.max(0, Math.min(255, Math.round(((n[1] / nl) * 0.5 + 0.5) * 255)));
    nrmOut[o + 2] = Math.max(128, Math.min(255, Math.round(((Math.max(0.15, n[2]) / nl) * 0.5 + 0.5) * 255)));
    rghOut[y * size + x] = Math.max(0, Math.min(255, Math.round(clamp01(rgh) * 255)));
  };

  if (kind.outer === 1) {
    // ------------------------------------------------------------------ Algonquian Winter Robe (Tanned Hide + Band + Fur)
    const hideRepsU = Math.max(4, Math.round(meanCirc / (tailor.hideSwatchM ?? 0.30)));
    const hideRepsV = meanLength / (tailor.hideSwatchM ?? 0.30);
    const furRepsU = Math.max(5, Math.round(meanCirc / (tailor.furSwatchM ?? 0.22)));
    const furRepsV = meanLength / (tailor.furSwatchM ?? 0.22);
    const hideLod = mipLodFor(pbr.deerskin_hide.albedo[0].width, hideRepsU, hideRepsV, size, size * 0.5);
    const furLod = mipLodFor(pbr.woodland_fur.albedo[0].width, furRepsU, furRepsV, size, size * 0.5);
    const peltCols = tailor.peltCols ?? 7, peltRows = tailor.peltRows ?? 3;
    const bandHeightM = kind.bands.paint ? kind.bands.paint[1] : 0.10;
    const bandRepsU = tailor.bandRepsU ?? Math.max(10, Math.round(metrics.hemCirc / (bandHeightM * 1.35)));
    const bandDstH = Math.max(16, (paintV1 - paintV0) * size);
    const bandLod = mipLodFor(pbr.algonquian_band.albedo[0].width, bandRepsU, 1.0, size, bandDstH);
    const bandPhaseU = tailor.bandPhaseU ?? 0;
    const hideTint = tailor.hideTint ?? [0.80, 0.78, 0.88];
    const furOuterTint = tailor.furOuterTint ?? [1.0, 0.98, 0.96];
    const furInnerTint = tailor.furInnerTint ?? [1.14, 1.10, 1.04];
    const bandWarm = tailor.bandWarm ?? [1.0, 1.0, 1.0];
    const furFeatherV = 0.0075; // ~15 px organic hair-tuft fringe overlapping the hide seam
    const furFeatherU = 0.0045;

    const evalFur = (u, vSheet, inner, outA, outN) => {
      // Smooth continuous low-frequency flow drift breaks up tile repetition across the full inner fur pelt
      // with zero hard cell boundaries.
      const flowU = inner ? (noise.fbm(u * 3.5 + 1.7, vSheet * 2.8 + 4.1, 3) - 0.5) * 0.22 : 0;
      const flowV = inner ? (noise.fbm(u * 2.9 + 8.3, vSheet * 3.4 + 2.2, 3) - 0.5) * 0.16 : 0;
      const s = samplePBR(pbr.woodland_fur, u * furRepsU + flowU, vSheet * furRepsV + flowV, true, outA, outN, furLod);
      const patch = inner ? (0.89 + 0.22 * noise.fbm(u * 5.0 + 2, vSheet * 4.0 + 3, 3)) : (0.94 + 0.12 * noise.fbm(u * 7, vSheet * 8, 3));
      const tint = inner ? furInnerTint : furOuterTint;
      outA[0] *= tint[0] * patch; outA[1] *= tint[1] * patch; outA[2] *= tint[2] * patch;
      applyRelief(outA, s.ao, s.hgt, 0.42, 0.16);
      return s;
    };

    const evalHide = (u, vSheet, outA, outN) => {
      // Organic slightly undulating sewn pelt borders (never sterile straight CAD lines).
      const wobU = (noise.fbm(u * 6, vSheet * 22, 3) - 0.5) * 0.0045;
      const wobV = (noise.fbm(u * 26, vSheet * 5, 3) - 0.5) * 0.0055;
      const pu = (u + wobU) * peltCols, pv = (vSheet + wobV) * peltRows;
      const cIdx = Math.floor(pu), rIdx = Math.floor(pv);
      const offU = noise.hash(cIdx * 17 + 1, rIdx * 43 + 7);
      const offV = noise.hash(cIdx * 23 + 3, rIdx * 59 + 13);
      const peltShade = 0.93 + 0.14 * noise.hash(cIdx * 31 + 5, rIdx * 67 + 19);
      const smoke = 0.92 + 0.14 * noise.fbm(u * 3.5 + 9, vSheet * 4.2 + 4, 3);
      const s = samplePBR(pbr.deerskin_hide, u * hideRepsU + offU, vSheet * hideRepsV + offV, true, outA, outN, hideLod);
      outA[0] *= hideTint[0] * peltShade * smoke;
      outA[1] *= hideTint[1] * peltShade * smoke;
      outA[2] *= hideTint[2] * peltShade * smoke;
      applyRelief(outA, s.ao, s.hgt, 0.34, 0.10);

      // Hand-sewn sinew pelt seams: recessed dark smoked crease + pale sinew cross-stitches.
      const dSeamU = Math.abs(pu - Math.round(pu)) * (size / peltCols); // pixels from vertical seam
      const dSeamV = Math.abs(pv - Math.round(pv)) * (size * 0.5 / peltRows); // pixels from horizontal seam
      let rgh = s.rgh;
      if (dSeamU < 8.5 || dSeamV < 7.5) {
        const isVert = dSeamU <= dSeamV;
        const dPx = isVert ? dSeamU : dSeamV;
        const alongPx = isVert ? vSheet * size * 0.5 : u * size;
        // Soft recessed smoked edge fold + crisp central butt-seam canyon
        const edgeShadow = 1.0 - 0.18 * Math.exp(-((dPx / 4.2) ** 2)) - 0.42 * Math.exp(-((dPx / 1.35) ** 2));
        outA[0] *= edgeShadow; outA[1] *= edgeShadow; outA[2] *= edgeShadow;
        // Tangent normal groove across the seam
        const signDir = isVert ? Math.sign(pu - Math.round(pu)) : Math.sign(pv - Math.round(pv));
        const bevel = Math.exp(-((dPx - 1.5) ** 2) / 3.0) * 0.48 * signDir;
        if (isVert) outN[0] += bevel; else outN[1] -= bevel;
        // Pale animal-sinew whip-stitches crossing the seam every ~6.5 px
        const stitchWave = Math.sin(alongPx * 0.96);
        const stitchMask = smoothstep(0.45, 0.82, stitchWave) * (1.0 - smoothstep(1.8, 4.6, dPx));
        if (stitchMask > 0.01) {
          const sinew = [0.76, 0.67, 0.52];
          mixRGB(outA, sinew, stitchMask * 0.72);
          outN[2] += stitchMask * 0.25;
          rgh = lerp(rgh, 0.68, stitchMask * 0.6);
        }
        // Dark awl pinholes at stitch ends (~4.2 px off seam)
        const hole = smoothstep(0.65, 0.92, stitchWave) * Math.exp(-(((dPx - 4.4) / 0.85) ** 2));
        if (hole > 0.02) {
          const hDim = 1.0 - hole * 0.42;
          outA[0] *= hDim; outA[1] *= hDim; outA[2] *= hDim;
        }
      }
      return { ao: s.ao, hgt: s.hgt, rgh };
    };

    for (let y = 0; y < size; y++) {
      const v = (y + 0.5) / size, outer = v < 0.5;
      const vSheet = outer ? v * 2 : (v - 0.5) * 2;
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size;
        if (!outer) {
          const sf = evalFur(u, vSheet, true, a0, n0);
          writePixel(x, y, a0, n0, sf.rgh);
          continue;
        }
        // Outer robe: determine band with organic hair-tuft feathering at fur borders.
        const inPaint = paintV0 >= 0 && v >= paintV0 && v <= paintV1;
        const nearCollar = v < collarV + furFeatherV;
        const nearHem = v > hemV - furFeatherV;
        const nearEdge = u > edgeU - furFeatherU;

        let furMask = 0.0;
        let sf = null;
        if (nearCollar || nearHem || nearEdge) {
          sf = evalFur(u, vSheet, false, a1, n1);
          const lockJitter = (sf.hgt - 0.5) * 0.65 + (noise.value(u * 420, v * 120) - 0.5) * 0.45;
          if (nearCollar) {
            const d = (v - collarV) / furFeatherV;
            furMask = Math.max(furMask, 1.0 - smoothstep(-0.25 + lockJitter, 0.70 + lockJitter, d));
          }
          if (nearHem) {
            const d = (hemV - v) / furFeatherV;
            furMask = Math.max(furMask, 1.0 - smoothstep(-0.25 + lockJitter, 0.70 + lockJitter, d));
          }
          if (nearEdge) {
            const d = (edgeU - u) / furFeatherU;
            furMask = Math.max(furMask, 1.0 - smoothstep(-0.25 + lockJitter, 0.70 + lockJitter, d));
          }
        }

        if (furMask >= 0.995 && sf) {
          writePixel(x, y, a1, n1, sf.rgh);
          continue;
        }

        let rgh;
        if (inPaint) {
          const tb = clamp01((v - paintV0) / Math.max(1e-6, paintV1 - paintV0));
          const sb = samplePBR(pbr.algonquian_band, u * bandRepsU + bandPhaseU, tb, false, a0, n0, bandLod);
          a0[0] *= bandWarm[0]; a0[1] *= bandWarm[1]; a0[2] *= bandWarm[2];
          applyRelief(a0, sb.ao, sb.hgt, 0.30, 0.12);
          rgh = sb.rgh;
          // Feather top & bottom 4% of painted mineral band naturally into the underlying deerskin hide.
          const edgeBlend = Math.min(smoothstep(0.0, 0.045, tb), smoothstep(0.0, 0.045, 1.0 - tb));
          if (edgeBlend < 0.999) {
            const tmpA = [0, 0, 0], tmpN = [0, 0, 1];
            const sh = evalHide(u, vSheet, tmpA, tmpN);
            mixRGB(tmpA, a0, edgeBlend);
            mixNrm(tmpN, n0, edgeBlend);
            a0[0] = tmpA[0]; a0[1] = tmpA[1]; a0[2] = tmpA[2];
            n0[0] = tmpN[0]; n0[1] = tmpN[1]; n0[2] = tmpN[2];
            rgh = lerp(sh.rgh, rgh, edgeBlend);
          }
        } else {
          const sh = evalHide(u, vSheet, a0, n0);
          rgh = sh.rgh;
        }

        if (furMask > 0.005 && sf) {
          // Soft ambient contact shadow right under the overhanging fur edge on the deerskin.
          const castAO = 1.0 - 0.28 * Math.sin(furMask * Math.PI);
          a0[0] *= castAO; a0[1] *= castAO; a0[2] *= castAO;
          mixRGB(a0, a1, furMask);
          mixNrm(n0, n1, furMask);
          rgh = lerp(rgh, sf.rgh, furMask);
        }
        writePixel(x, y, a0, n0, rgh);
      }
    }
  } else {
    // ------------------------------------------------------------------ 1550 European Wool Cloak (Broadcloth + Braid/Fur Collar + Linen)
    const woolSwatch = tailor.woolSwatchM ?? 0.17;
    const linenSwatch = tailor.linenSwatchM ?? 0.145;
    const woolRepsU = Math.max(6, Math.round(meanCirc / woolSwatch));
    const woolRepsV = meanLength / woolSwatch;
    const linenRepsU = Math.max(8, Math.round(meanCirc / linenSwatch));
    const linenRepsV = meanLength / linenSwatch;
    const collarRepsU = Math.max(8, Math.round(collarCirc / (kind.bands.collar * 1.05)));
    const woolLod = mipLodFor(pbr.wool_broadcloth.albedo[0].width, woolRepsU, woolRepsV, size, size * 0.5);
    const linenLod = mipLodFor(pbr.linen_lining.albedo[0].width, linenRepsU, linenRepsV, size, size * 0.5);
    const collarDstH = Math.max(16, collarV * size);
    const collarLod = mipLodFor(pbr.cloak_collar_trim.albedo[0].width, collarRepsU, 1.0, size, collarDstH);
    const collarFurReps = Math.max(4, Math.round(collarCirc / 0.16));
    const collarFurLod = mipLodFor(pbr.woodland_fur.albedo[0].width, collarFurReps, 0.55, size, collarDstH);
    const gores = tailor.gores ?? 5;
    const collarFurShare = tailor.collarFurShare ?? 0.0;
    const collarTint = tailor.collarTint ?? [1, 1, 1];
    const braidBoost = tailor.braidBoost ?? 1.0;
    const facingWidth = tailor.facingWidth ?? 0.038;
    const weltStrength = tailor.weltStrength ?? 1.0;
    const stitchBright = tailor.stitchBright ?? 1.08;
    const liningTint = tailor.liningTint ?? [1, 1, 1];

    const evalWool = (u, vSheet, outA, outN) => {
      // Tailored vertical cloak gores with independent UV offsets & subtle felled seams.
      const gu = u * gores;
      const gIdx = Math.floor(gu);
      const offU = noise.hash(gIdx * 19 + 3, 11);
      const offV = noise.hash(gIdx * 29 + 7, 23);
      const goreTone = 0.965 + 0.07 * noise.hash(gIdx * 37 + 13, 31);
      const felt = 0.94 + 0.12 * noise.fbm(u * 8 + offU * 5, vSheet * 10 + offV * 5, 3);
      const s = samplePBR(pbr.wool_broadcloth, u * woolRepsU + offU, vSheet * woolRepsV + offV, true, outA, outN, woolLod);
      outA[0] *= goreTone * felt; outA[1] *= goreTone * felt; outA[2] *= goreTone * felt;
      applyRelief(outA, s.ao, s.hgt, 0.36, 0.14);
      let rgh = s.rgh;

      // Vertical felled gore seams (interior seams only, not at the front opening u=0 or u=1).
      const nearestGore = Math.round(gu);
      if (nearestGore > 0 && nearestGore < gores) {
        const dPx = Math.abs(gu - nearestGore) * (size / gores);
        if (dPx < 6.0) {
          const seamDim = 1.0 - 0.21 * Math.exp(-((dPx / 1.35) ** 2));
          outA[0] *= seamDim; outA[1] *= seamDim; outA[2] *= seamDim;
          outN[0] += Math.sign(gu - nearestGore) * Math.exp(-(((dPx - 1.2) / 1.4) ** 2)) * 0.28;
          // Fine paired top-stitching beside felled seam
          const stDist = Math.abs(dPx - 3.6);
          const stDash = smoothstep(0.15, 0.65, Math.sin(vSheet * size * 0.5 * 0.85));
          const st = Math.exp(-((stDist / 0.75) ** 2)) * stDash * 0.38;
          if (st > 0.01) {
            outA[0] = clamp01(outA[0] * (1 + (stitchBright - 1) * st + 0.08 * st));
            outA[1] = clamp01(outA[1] * (1 + (stitchBright - 1) * st + 0.08 * st));
            outA[2] = clamp01(outA[2] * (1 + (stitchBright - 1) * st + 0.08 * st));
            outN[2] += st * 0.2;
          }
        }
      }

      // Turned-under stitched hem welt (bottom ~16 px of outer cloak) and front opening edge welt (~18 px).
      const dHemPx = (1.0 - vSheet) * (size * 0.5);
      const dFrontPx = Math.min(u, 1.0 - u) * size;
      const dBorder = Math.min(dHemPx, dFrontPx);
      if (dBorder < 24.0) {
        // Subtle bevel darkening at the very edge + crisp recessed hem-fold line at ~14 px + double running stitch
        const edgeRoll = 1.0 - 0.16 * weltStrength * Math.exp(-((dBorder / 4.0) ** 2));
        const foldCrease = 1.0 - 0.24 * weltStrength * Math.exp(-(((dBorder - 15.0) / 1.5) ** 2));
        const along = dHemPx <= dFrontPx ? u * size : vSheet * size * 0.5;
        const st1 = Math.exp(-(((dBorder - 12.2) / 0.78) ** 2)) * smoothstep(0.1, 0.6, Math.sin(along * 0.92));
        const st2 = Math.exp(-(((dBorder - 7.8) / 0.78) ** 2)) * smoothstep(0.1, 0.6, Math.sin(along * 0.92 + 1.5));
        const st = Math.max(st1, st2);
        const mult = edgeRoll * foldCrease;
        outA[0] *= mult; outA[1] *= mult; outA[2] *= mult;
        if (st > 0.02) {
          const sTone = lerp(0.84, 1.16, stitchBright > 1.0 ? 0.72 : 0.25);
          outA[0] = clamp01(lerp(outA[0], outA[0] * sTone, st * 0.65));
          outA[1] = clamp01(lerp(outA[1], outA[1] * sTone, st * 0.65));
          outA[2] = clamp01(lerp(outA[2], outA[2] * sTone, st * 0.65));
          outN[2] += st * 0.22;
        }
        // Raise slight physical welt bevel along the hem/front edge
        const weltGrad = Math.exp(-(((dBorder - 15.0) / 2.2) ** 2)) * 0.36 * weltStrength;
        if (dHemPx <= dFrontPx) outN[1] += weltGrad;
        else outN[0] += (u < 0.5 ? 1 : -1) * weltGrad;
      }
      return { ao: s.ao, hgt: s.hgt, rgh };
    };

    for (let y = 0; y < size; y++) {
      const v = (y + 0.5) / size, outer = v < 0.5;
      const vSheet = outer ? v * 2 : (v - 0.5) * 2;
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size;
        if (!outer) {
          // Inner cloak: hand-woven 1550 unbleached flax linen lining + turned-back dark broadcloth facing on edges!
          const lg = u * 4, lIdx = Math.floor(lg);
          const lOffU = noise.hash(lIdx * 23 + 7, 41), lOffV = noise.hash(lIdx * 31 + 13, 53);
          const sl = samplePBR(pbr.linen_lining, u * linenRepsU + lOffU, vSheet * linenRepsV + lOffV, true, a0, n0, linenLod);
          const lSoft = 0.95 + 0.10 * noise.fbm(u * 6 + 3, vSheet * 7 + 5, 3);
          a0[0] *= liningTint[0] * lSoft; a0[1] *= liningTint[1] * lSoft; a0[2] *= liningTint[2] * lSoft;
          applyRelief(a0, sl.ao, sl.hgt, 0.32, 0.12);
          let rgh = sl.rgh;

          // Subtle inner linen panel seams
          const lNear = Math.round(lg);
          if (lNear > 0 && lNear < 4) {
            const dL = Math.abs(lg - lNear) * (size / 4);
            if (dL < 3.5) {
              const dim = 1.0 - 0.16 * Math.exp(-((dL / 1.2) ** 2));
              a0[0] *= dim; a0[1] *= dim; a0[2] *= dim;
            }
          }

          // Turned-back dark broadcloth inner facing along both front edges & bottom hem!
          const frontDist = Math.min(u, 1.0 - u);
          const hemDist = 1.0 - vSheet;
          const inFacing = frontDist < facingWidth + 0.004 || hemDist < 0.024;
          if (inFacing) {
            const sf = samplePBR(pbr.wool_broadcloth, u * woolRepsU, vSheet * woolRepsV, true, a1, n1, woolLod);
            // Rich dark charcoal-brown facing tone harmonized with collar
            a1[0] *= 0.42 * collarTint[0]; a1[1] *= 0.39 * collarTint[1]; a1[2] *= 0.37 * collarTint[2];
            applyRelief(a1, sf.ao, sf.hgt, 0.38, 0.12);
            const fMaskFront = 1.0 - smoothstep(facingWidth - 0.0025, facingWidth + 0.0025, frontDist);
            const fMaskHem = 1.0 - smoothstep(0.019, 0.023, hemDist);
            const fMask = Math.max(fMaskFront, fMaskHem);
            // Whip-stitching right along the facing-to-linen join
            const seamBand = Math.sin(fMask * Math.PI);
            if (seamBand > 0.05) {
              const along = fMaskFront >= fMaskHem ? vSheet * size * 0.5 : u * size;
              const whip = smoothstep(0.3, 0.75, Math.sin(along * 0.9)) * seamBand;
              a0[0] *= (1 - 0.24 * seamBand); a0[1] *= (1 - 0.24 * seamBand); a0[2] *= (1 - 0.24 * seamBand);
              if (whip > 0.02) {
                mixRGB(a1, [0.68, 0.62, 0.52], whip * 0.45);
              }
            }
            mixRGB(a0, a1, fMask);
            mixNrm(n0, n1, fMask);
            rgh = lerp(rgh, sf.rgh, fMask);
          }
          writePixel(x, y, a0, n0, rgh);
          continue;
        }

        if (v <= collarV) {
          // Tailored collar facing + woven passementerie braid (plus plush sable/beaver fur cuff on captain-cloak!).
          const tc = clamp01(v / Math.max(1e-6, collarV));
          const sc = samplePBR(pbr.cloak_collar_trim, u * collarRepsU, tc, false, a0, n0, collarLod);
          const inBraid = smoothstep(0.66, 0.74, tc);
          const bScale = lerp(1.0, braidBoost, inBraid);
          a0[0] *= collarTint[0] * bScale; a0[1] *= collarTint[1] * bScale; a0[2] *= collarTint[2] * bScale;
          applyRelief(a0, sc.ao, sc.hgt, 0.42, 0.20);
          let rgh = sc.rgh;

          if (collarFurShare > 0.01 && tc < collarFurShare + 0.14) {
            const sf = samplePBR(pbr.woodland_fur, u * collarFurReps, tc * 0.55, true, a1, n1, collarFurLod);
            // Plush deep dark sable-beaver fur trim on captain's winter cloak collar
            a1[0] *= 0.88; a1[1] *= 0.82; a1[2] *= 0.78;
            applyRelief(a1, sf.ao, sf.hgt, 0.45, 0.18);
            const jitter = (sf.hgt - 0.5) * 0.10 + (noise.value(u * 380, tc * 40) - 0.5) * 0.06;
            const furMask = 1.0 - smoothstep(collarFurShare - 0.05 + jitter, collarFurShare + 0.09 + jitter, tc);
            const underShadow = 1.0 - 0.30 * Math.sin(furMask * Math.PI);
            a0[0] *= underShadow; a0[1] *= underShadow; a0[2] *= underShadow;
            mixRGB(a0, a1, furMask);
            mixNrm(n0, n1, furMask);
            rgh = lerp(rgh, sf.rgh, furMask);
          }
          writePixel(x, y, a0, n0, rgh);
        } else {
          const sw = evalWool(u, vSheet, a0, n0);
          // Subtle contact shadow immediately below the collar braid on the broadcloth wool shoulder
          const belowCollarPx = (v - collarV) * size;
          if (belowCollarPx < 8.0) {
            const sh = 1.0 - 0.28 * Math.exp(-((belowCollarPx / 3.2) ** 2));
            a0[0] *= sh; a0[1] *= sh; a0[2] *= sh;
          }
          writePixel(x, y, a0, n0, sw.rgh);
        }
      }
    }
  }

  return {
    albedo: encodePNG(rgb, size, size, 3),
    normal: encodePNG(nrmOut, size, size, 3),
    roughness: encodePNG(rghOut, size, size, 1),
  };
}
function encodePNG(pixels, width, height, channels = 3) {
  const stride = width * channels, raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(pixels.buffer, pixels.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = channels === 1 ? 0 : channels === 4 ? 6 : 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ------------------------------------------------------------------------------------------------ the fit
// The garment as a fit: its wearer's skeleton and clips, its own sheet, skin, regions, wind and picture.
function writeFit(wearer, garment, file) {
  const g = wearer.asset.json, views = [], accessors = [], chunks = [];
  let length = 0;
  const addBytes = (bytes) => {
    views.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
    chunks.push(bytes); length += bytes.length;
    const pad = (4 - (length % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); length += pad; }
    return views.length - 1;
  };
  const add = (typed, type, componentType, extra = {}) => {
    const view = addBytes(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength));
    accessors.push({ bufferView: view, componentType, count: typed.length / WIDTH[type], type, ...extra });
    return accessors.length - 1;
  };
  const n = garment.rest.length / 3, P = garment.rest;
  const bounds = [0, 1, 2].map((k) => { let lo = Infinity, hi = -Infinity; for (let i = 0; i < n; i++) { lo = Math.min(lo, P[i * 3 + k]); hi = Math.max(hi, P[i * 3 + k]); } return [lo, hi]; });
  const joints = new Uint16Array(n * 4), weights = new Float32Array(n * 4), region = new Uint8Array(n * 4);
  for (let v = 0; v < n; v++) {
    const s = garment.source[v];
    for (let k = 0; k < 4; k++) { joints[v * 4 + k] = garment.skin.joints[s * 4 + k]; weights[v * 4 + k] = garment.skin.weights[s * 4 + k]; }
    region[v * 4] = garment.region[v];
  }
  const attributes = {
    POSITION: add(P, 'VEC3', 5126, { min: bounds.map((b) => b[0]), max: bounds.map((b) => b[1]) }),
    NORMAL: add(garment.restNormal, 'VEC3', 5126), TEXCOORD_0: add(garment.uv, 'VEC2', 5126),
    JOINTS_0: add(joints, 'VEC4', 5123), WEIGHTS_0: add(weights, 'VEC4', 5126), _REGION: add(region, 'VEC4', 5121), _WIND: add(garment.wind, 'VEC2', 5126),
  };
  const indices = add(garment.index, 'SCALAR', 5125);
  const inverseBindMatrices = add(accessorOf(wearer.asset, g.skins[0].inverseBindMatrices), 'MAT4', 5126);
  const copied = new Map(), copy = (index) => {
    if (!copied.has(index)) { const a = g.accessors[index]; copied.set(index, add(accessorOf(wearer.asset, index), a.type, 5126, a.min ? { min: a.min, max: a.max } : {})); }
    return copied.get(index);
  };
  const animations = g.animations.map((a) => ({ name: a.name, channels: a.channels, samplers: a.samplers.map((s) => ({ input: copy(s.input), output: copy(s.output), interpolation: s.interpolation ?? 'LINEAR' })) }));
  const image = addBytes(garment.picture);
  const meshNode = g.nodes.findIndex((node) => node.mesh !== undefined);
  const json = {
    asset: { version: '2.0', generator: 'waterworld/scripts/prepare-wardrobe.mjs' },
    scene: g.scene ?? 0, scenes: g.scenes, nodes: g.nodes.map((node, i) => (i === meshNode ? { ...node, mesh: 0, skin: 0 } : node)),
    meshes: [{ name: garment.id, primitives: [{ attributes, indices, material: 0 }] }],
    materials: [{ name: 'Garment', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.9 }, doubleSided: true }],
    textures: [{ source: 0 }], images: [{ bufferView: image, mimeType: 'image/png' }],
    skins: [{ name: g.skins[0].name, joints: g.skins[0].joints, inverseBindMatrices }],
    animations, buffers: [{ byteLength: length }], bufferViews: views, accessors,
    extras: { wardrobe: { id: garment.id, wearer: garment.wearer, kind: garment.kind } },
  };
  let text = Buffer.from(JSON.stringify(json));
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const bin = Buffer.concat(chunks), header = Buffer.alloc(12), jsonHeader = Buffer.alloc(8), binHeader = Buffer.alloc(8);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
  jsonHeader.writeUInt32LE(text.length, 0); jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  binHeader.writeUInt32LE(bin.length, 0); binHeader.writeUInt32LE(0x004e4942, 4);
  fs.writeFileSync(file, Buffer.concat([header, jsonHeader, text, binHeader, bin]));
}

// ------------------------------------------------------------------------------------------------ main
function prepare(entry) {
  const started = Date.now(), kind = KINDS[entry.kind];
  if (!kind) throw Error(`No cut for ${entry.kind}`);
  const wearer = readWearer(path.join(FITS, `${entry.wearer}.glb`));
  const palette = wearer.animator.sample('Idle', 0).slice(), restPlaces = crewContinuumRestPlaces(wearer.animator);
  const joint = (name) => { const j = CREW_SLOT[name], p = applyJoint(palette, j, restPlaces[j * 4], restPlaces[j * 4 + 1], restPlaces[j * 4 + 2], [0, 0, 0]); return { x: p[0], y: p[1], z: p[2] }; };
  const posed = poseBody(wearer, palette);
  const neck = joint('neck_01'), pelvis = joint('pelvis'), chest = joint('spine_03'), knee = (joint('calf_l').y + joint('calf_r').y) / 2;
  const landmarks = {
    axis: [pelvis, chest, neck], pelvis, knee, chest: chest.y,
    hands: Math.min(joint('hand_l').y, joint('hand_r').y) - 0.04,
    armpits: (joint('upperarm_l').y + joint('upperarm_r').y) / 2 - 0.1,
    hem: knee - kind.hem[entry.sex],
  };
  const top = neck.y + 0.004, bottom = landmarks.hem;
  const env = envelope(posed, landmarks, top, bottom - 0.04);
  const prof = profiles(env, landmarks, kind, bottom);
  // Every meridian ends at the hem's height: its length is taken to where it crosses it.
  for (const p of prof) {
    let s = p.y.findIndex((y) => y <= bottom);
    if (s < 1) s = p.y.length - 1;
    const t = (p.y[s - 1] - bottom) / Math.max(1e-9, p.y[s - 1] - p.y[s]);
    p.length = lerp(p.arc[s - 1], p.arc[s], Math.min(1, Math.max(0, t)));
  }
  const seed = [...entry.id].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);
  const sheet = buildSheet(kind, entry.sex, landmarks, prof, seed);
  const closed = closeSheet(sheet, kind.thickness);
  {
    // The outer sheet faces away from the body's axis.
    let out = 0;
    for (let t = 0; t < (sheet.R - 1) * (sheet.C - 1) * 4; t += 4 * 3 * 5) {
      const [a, b, c] = [closed.index[t], closed.index[t + 1], closed.index[t + 2]], P = closed.position;
      const e = [0, 1, 2].map((k) => P[b * 3 + k] - P[a * 3 + k]), f = [0, 1, 2].map((k) => P[c * 3 + k] - P[a * 3 + k]);
      const nx = e[1] * f[2] - e[2] * f[1], nz = e[0] * f[1] - e[1] * f[0], [cx, cz] = axisAt(landmarks.axis, P[a * 3 + 1]);
      out += Math.sign(nx * (P[a * 3] - cx) + nz * (P[a * 3 + 2] - cz));
    }
    if (out <= 0) throw Error(`${entry.id}: the outer sheet faces in`);
  }
  const skin = skinSheet(sheet, wearer, posed, landmarks);
  const { rest, restNormal } = unpose(closed, skin, palette);
  const meanLength = prof.reduce((s, p) => s + p.length, 0) / prof.length;
  const meanRadius = prof.reduce((s, p) => s + 0.5 * (p.r[0] + p.r.at(-1)), 0) / prof.length;
  const collarRadius = prof.reduce((s, p) => s + p.r[0], 0) / prof.length;
  const hemRadius = prof.reduce((s, p) => s + p.r.at(-1), 0) / prof.length;
  const turn = kind.gap ? (2 * Math.PI - 0.5 * (kind.gap[0] + kind.gap[1])) : (2 * Math.PI + (kind.wrap || 0));
  const collarTurn = kind.gap ? (2 * Math.PI - kind.gap[0]) : (2 * Math.PI + (kind.wrap || 0));
  const hemTurn = kind.gap ? (2 * Math.PI - kind.gap[1]) : (2 * Math.PI + (kind.wrap || 0));
  const metrics = { meanLength, meanCirc: turn * meanRadius, collarCirc: collarTurn * collarRadius, hemCirc: hemTurn * hemRadius };
  const pbrMaps = paint(entry, kind, sheet, metrics, seed);
  const picture = pbrMaps.albedo;
  const dir = OUT;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${entry.id}.glb`);
  writeFit(wearer, { id: entry.id, wearer: entry.wearer, kind: entry.kind, rest, restNormal, uv: closed.uv, region: closed.region, wind: closed.wind, source: closed.source, index: closed.index, skin, picture }, file);
  fs.writeFileSync(path.join(dir, `${entry.id}.png`), picture);
  fs.writeFileSync(path.join(dir, `${entry.id}.normal.png`), pbrMaps.normal);
  fs.writeFileSync(path.join(dir, `${entry.id}.roughness.png`), pbrMaps.roughness);
  // The garment as it hung, beside its wearer, for a look (scripts/render-wardrobe.py).
  const pose = { garment: Array.from(closed.position, (x) => +x.toFixed(5)), index: Array.from(closed.index) };
  fs.writeFileSync(path.join(dir, `${entry.id}.posed.json`), JSON.stringify(pose));
  console.log(`${entry.id}: ${sheet.R} rows x ${sheet.C} columns, ${closed.source.length} points, ${closed.index.length / 3} triangles, hem ${bottom.toFixed(3)} m, ${((Date.now() - started) / 1000).toFixed(1)} s -> ${path.relative(ROOT, file)}`);
  return file;
}

const chosen = CREW_CONTINUUM_GARMENTS.filter((g) => !ONLY || ONLY.split(',').includes(g.id));
if (!chosen.length) throw Error(`No garment ${ONLY}`);
for (const entry of chosen) prepare(entry);
if (!args.includes('--no-bake')) {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/prepare-crew-continuum.mjs'), '--garments', `--fits=${OUT}`, `--only=${chosen.map((g) => g.id).join(',')}`, '--texture=2048'], { stdio: 'inherit', cwd: ROOT });
}
