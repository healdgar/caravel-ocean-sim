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
    wrap: 0.62, spiral: 0.009, gap: null, bands: { collar: 0.06, paint: [0.3, 0.05], hem: 0.04, edge: 0.03 }, thickness: 0.006, outer: 1,
  },
  cloak: {
    hem: { male: 0.08, female: 0.22 }, ease: [0.012, 0.022, 0.032], flare: 0.1, folds: [[6, 1], [10, 0.55], [15, 0.3]], fold: 0.055,
    wrap: 0, spiral: 0, gap: [0.18, 0.95], bands: { collar: 0.035, paint: null, hem: 0, edge: 0 }, thickness: 0.004, outer: 2,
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
// Value noise, hashed; fbm of it. Deterministic per garment.
function noiseField(seed) {
  const hash = (x, y) => { let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed, 2246822519)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  const value = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    return lerp(lerp(hash(xi, yi), hash(xi + 1, yi), sx), lerp(hash(xi, yi + 1), hash(xi + 1, yi + 1), sx), sy);
  };
  const fbm = (x, y, octaves = 4) => { let s = 0, a = 0.5, f = 1, n = 0; for (let o = 0; o < octaves; o++) { s += a * value(x * f, y * f); n += a; a *= 0.5; f *= 2.03; } return s / n; };
  return { hash, value, fbm };
}
const srgb = (c) => c.map((x) => x / 255);
// Linear-light colours are mixed here as sRGB bytes: the picture is a photograph's, not a renderer's.
function paint(kind, sheet, seed) {
  const size = PICTURE, rgb = new Uint8Array(size * size * 3), noise = noiseField(seed);
  // Where each row's band begins, as v on the outer half (rows are spread evenly over it).
  const R = sheet.R, rowV = (i) => 0.5 * (i / (R - 1));
  const bandOf = (v) => { const i = Math.min(R - 1, Math.max(0, Math.round((v / 0.5) * (R - 1)))); return sheet.rows[i].seg.name; };
  const edgeU = kind.bands.edge ? 1 - kind.bands.edge : 2;
  const paintBand = sheet.rows.findIndex((r) => r.seg.name === 'paint'), paintEnd = sheet.rows.findLastIndex((r) => r.seg.name === 'paint');
  const hide = srgb([150, 113, 80]), fur = srgb([74, 52, 36]), furTip = srgb([128, 101, 74]), ochre = srgb([142, 56, 34]), black = srgb([34, 27, 22]), bone = srgb([200, 182, 150]);
  const wool = srgb([118, 108, 98]), lining = srgb([176, 166, 146]), facing = srgb([52, 46, 42]);
  const write = (x, y, c) => { const o = (y * size + x) * 3; for (let k = 0; k < 3; k++) rgb[o + k] = Math.max(0, Math.min(255, Math.round(c[k] * 255))); };
  const furAt = (u, v, lighter) => {
    // Hairs lie down the sheet: streaks long in v, fine in u; guard hairs paler at their tips.
    const streak = noise.value(u * 900, v * 60) * 0.55 + noise.value(u * 2300, v * 140) * 0.45;
    const tip = Math.max(0, noise.value(u * 1800 + 7, v * 220) - 0.72) * 3.2;
    const patch = noise.fbm(u * 9, v * 9);
    const base = fur.map((c, k) => lerp(c, furTip[k], tip) * (0.72 + 0.5 * streak) * (0.85 + 0.3 * patch) * (lighter ? 1.18 : 1));
    return base;
  };
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size, outer = v < 0.5;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      let c;
      if (kind.outer === 1) {
        // A robe: pelts of hide sewn edge to edge without, fur within.
        if (!outer) c = furAt(u, v, true);
        else {
          const band = bandOf(v);
          if (band === 'collar' || band === 'hem' || u > edgeU) c = furAt(u, v, false);
          else if (band === 'paint') {
            // Ochre between two black lines, a row of black triangles on it.
            const t = (v - rowV(paintBand)) / Math.max(1e-6, rowV(paintEnd) - rowV(paintBand));
            const reps = 26, cu = (u * reps) % 1, tri = Math.abs(cu - 0.5) * 2 < (t - 0.22) / 0.56 && t > 0.22 && t < 0.78;
            c = t < 0.12 || t > 0.88 ? black : tri ? black : ochre;
            const wear = 0.82 + 0.22 * noise.fbm(u * 40, v * 400);
            c = c.map((x) => x * wear);
            if (t > 0.13 && t < 0.18 || t > 0.82 && t < 0.87) c = bone.map((x) => x * wear);
          } else {
            const pelts = 7, pu = u * pelts, seamU = Math.abs(pu - Math.round(pu)) / pelts, rowsPelt = 3, pv = (v / 0.5) * rowsPelt, seamV = Math.abs(pv - Math.round(pv)) / rowsPelt;
            const mottle = noise.fbm(u * 7, v * 12), grain = noise.value(u * 1400, v * 2800), smoke = noise.fbm(u * 3 + 11, v * 5);
            let shade = (0.84 + 0.3 * mottle) * (0.95 + 0.1 * grain) * (0.88 + 0.16 * smoke);
            // Seams: a dark line, stitched across.
            if (seamU * size < 2.2 || seamV * size * 0.5 < 1.6) shade *= 0.62;
            else if (seamU * size < 4 && Math.sin(v * size * 0.9) > 0.3) shade *= 0.78;
            c = hide.map((k) => k * shade);
          }
        }
      } else {
        // A cloak: fulled wool, a dark facing at the collar, lined with linen.
        if (!outer) {
          const weave = 0.92 + 0.08 * Math.sign(Math.sin(u * size * 1.6) * Math.sin(v * size * 1.6)), slub = noise.fbm(u * 30, v * 60);
          c = lining.map((k) => k * weave * (0.9 + 0.18 * slub));
        } else if (bandOf(v) === 'collar') {
          c = facing.map((k) => k * (0.85 + 0.25 * noise.fbm(u * 50, v * 50)));
        } else {
          // A twill's diagonal, fulled soft; felting in patches; a hem stitched.
          const twill = 0.94 + 0.06 * Math.sin((x + y) * 1.7), felt = noise.fbm(u * 16, v * 22), nap = noise.value(u * 1200, v * 1200);
          let shade = twill * (0.86 + 0.24 * felt) * (0.96 + 0.08 * nap);
          if (v > 0.5 - 6 / size) shade *= 0.8;
          c = wool.map((k) => k * shade);
        }
      }
      write(x, y, c);
    }
  }
  return encodePNG(rgb, size, size);
}
function encodePNG(rgb, width, height) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) { raw[y * (width * 3 + 1)] = 0; Buffer.from(rgb.buffer, rgb.byteOffset + y * width * 3, width * 3).copy(raw, y * (width * 3 + 1) + 1); }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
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
  const picture = paint(kind, sheet, seed);
  const dir = OUT;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${entry.id}.glb`);
  writeFit(wearer, { id: entry.id, wearer: entry.wearer, kind: entry.kind, rest, restNormal, uv: closed.uv, region: closed.region, wind: closed.wind, source: closed.source, index: closed.index, skin, picture }, file);
  fs.writeFileSync(path.join(dir, `${entry.id}.png`), picture);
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
