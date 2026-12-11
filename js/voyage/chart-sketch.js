// Copyright (c) 2026 Six Cailloux, LLC. MIT.
// Progressive captain's chart sketching: as the ship sails and sights coastlines, islands,
// headlands, and shoals (from live 3D coastal terrain and zoom-6 DEM elevation tiles), this
// module extracts compact marching-squares shorelines, shoal banks, reef hazards, inland peaks,
// and fathom soundings for the 1550 Carta de marear.
//
// Pure JavaScript (no DOM / WebGPU dependencies) so it can be unit-tested in Node and
// serialized cleanly inside the voyage / career save.
//
// Bundling note: build.mjs concatenates every module into a single scope. Every private
// top-level name here carries a `sketch`/`SKETCH_` prefix to prevent name collisions.

import { greatCircleKm } from './ocean-climate.js';
import { visibilityRangeKm, hiddenHeightM } from './landfall-approach.js';

export const CHART_SKETCH_VERSION = 1;
export const CHART_SKETCH_CELL_DEG = 0.08;
export const CHART_SKETCH_SHOAL_DEPTH_M = -6.0;
export const CHART_SKETCH_MAX_CELLS = 180;

const SKETCH_RAD = Math.PI / 180;
const SKETCH_FATHOM_M = 1.8288;
const SKETCH_SUB = 8; // 8x8 visibility sub-grid per cell (64 bits = [lo32, hi32])
const SKETCH_COAST_GRID = 32; // ~275 m sample spacing inside 0.08° cell (~0.15 nm)
const SKETCH_DEM_GRID = 12;   // ~740 m interpolated spacing for offshore DEM sightings
const SKETCH_PAD_OUTSIDE = -9999;

const sketchWrapLon = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
const sketchClamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sketchRound4 = (v) => Math.round(v * 10000) / 10000;

/** Cell grid coordinates for a geographic point. */
export function sketchCellCoord(lat, lon) {
  const wLon = sketchWrapLon(lon);
  const maxCi = Math.round(360 / CHART_SKETCH_CELL_DEG);
  const rawCi = Math.floor((wLon + 180) / CHART_SKETCH_CELL_DEG);
  const ci = ((rawCi % maxCi) + maxCi) % maxCi - Math.round(180 / CHART_SKETCH_CELL_DEG);
  const cj = Math.floor(sketchClamp(lat, -85, 85) / CHART_SKETCH_CELL_DEG);
  return { ci, cj, key: `${ci}|${cj}` };
}

/** Geographic bounds of cell (ci, cj). */
export function sketchCellBounds(ci, cj) {
  const lat0 = cj * CHART_SKETCH_CELL_DEG;
  const lat1 = (cj + 1) * CHART_SKETCH_CELL_DEG;
  const lon0 = ci * CHART_SKETCH_CELL_DEG;
  const lon1 = (ci + 1) * CHART_SKETCH_CELL_DEG;
  return { lat0, lat1, lon0, lon1 };
}

/** Create a fresh, serializable sketch store attached to a voyage. */
export function createChartSketches() {
  return {
    version: CHART_SKETCH_VERSION,
    revision: 0,
    cells: {},
  };
}

/** Normalize / upgrade a restored sketch store from saved JSON. */
export function normalizeChartSketches(raw) {
  const base = createChartSketches();
  if (!raw || typeof raw !== 'object' || typeof raw.cells !== 'object' || Array.isArray(raw.cells)) return base;
  base.revision = Number.isFinite(raw.revision) ? Math.max(0, Math.floor(raw.revision)) : 0;
  for (const [key, cell] of Object.entries(raw.cells)) {
    if (!cell || typeof cell !== 'object' || !Number.isFinite(cell.ci) || !Number.isFinite(cell.cj)) continue;
    base.cells[key] = {
      ci: Math.trunc(cell.ci),
      cj: Math.trunc(cell.cj),
      res: cell.res === 'coast' ? 'coast' : 'dem',
      lm: Array.isArray(cell.lm) && cell.lm.length === 2 ? [cell.lm[0] | 0, cell.lm[1] | 0] : [0, 0],
      sm: Array.isArray(cell.sm) && cell.sm.length === 2 ? [cell.sm[0] | 0, cell.sm[1] | 0] : [0, 0],
      landFills: Array.isArray(cell.landFills) ? cell.landFills : [],
      coastLines: Array.isArray(cell.coastLines) ? cell.coastLines : [],
      shoalFills: Array.isArray(cell.shoalFills) ? cell.shoalFills : [],
      shoalLines: Array.isArray(cell.shoalLines) ? cell.shoalLines : [],
      hazards: Array.isArray(cell.hazards) ? cell.hazards : [],
      peaks: Array.isArray(cell.peaks) ? cell.peaks : [],
      soundings: Array.isArray(cell.soundings) ? cell.soundings : [],
      updatedAt: Number.isFinite(cell.updatedAt) ? cell.updatedAt : 0,
    };
  }
  return base;
}

function sketchBitGet(mask, idx) {
  return idx < 32 ? ((mask[0] >>> idx) & 1) === 1 : ((mask[1] >>> (idx - 32)) & 1) === 1;
}
function sketchBitSet(mask, idx) {
  if (idx < 32) mask[0] = (mask[0] | (1 << idx)) | 0;
  else mask[1] = (mask[1] | (1 << (idx - 32))) | 0;
}
function sketchMaskPopcount32(x) {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}
function sketchMaskCount(mask) {
  return sketchMaskPopcount32(mask[0]) + sketchMaskPopcount32(mask[1]);
}

// ---------------------------------------------------------------------------------------------
// Marching Squares (oriented with >= iso on LEFT), segment stitching, and Douglas-Peucker
// ---------------------------------------------------------------------------------------------
function sketchEdgePoint(edge, r, c, bl, br, tr, tl, iso, lats, lons) {
  const lerp = (a, b) => {
    const d = b - a;
    if (Math.abs(d) < 1e-9) return 0.5;
    return sketchClamp((iso - a) / d, 0, 1);
  };
  if (edge === 0) { // bottom: bl(r,c) -> br(r,c+1)
    const t = lerp(bl, br);
    return [lats[r], lons[c] + (lons[c + 1] - lons[c]) * t];
  }
  if (edge === 1) { // right: br(r,c+1) -> tr(r+1,c+1)
    const t = lerp(br, tr);
    return [lats[r] + (lats[r + 1] - lats[r]) * t, lons[c + 1]];
  }
  if (edge === 2) { // top: tl(r+1,c) -> tr(r+1,c+1)
    const t = lerp(tl, tr);
    return [lats[r + 1], lons[c] + (lons[c + 1] - lons[c]) * t];
  }
  // left: bl(r,c) -> tl(r+1,c)
  const t = lerp(bl, tl);
  return [lats[r] + (lats[r + 1] - lats[r]) * t, lons[c]];
}

function sketchMarchGrid(vals, valid, rows, cols, lats, lons, iso) {
  const segs = [];
  for (let r = 0; r < rows - 1; r++) {
    const r0 = r * cols, r1 = (r + 1) * cols;
    for (let c = 0; c < cols - 1; c++) {
      if (valid && !(valid[r0 + c] && valid[r0 + c + 1] && valid[r1 + c + 1] && valid[r1 + c])) continue;
      const bl = vals[r0 + c];
      const br = vals[r0 + c + 1];
      const tr = vals[r1 + c + 1];
      const tl = vals[r1 + c];
      const code = (bl >= iso ? 1 : 0) | (br >= iso ? 2 : 0) | (tr >= iso ? 4 : 0) | (tl >= iso ? 8 : 0);
      if (code === 0 || code === 15) continue;
      let pairs;
      switch (code) {
        case 1: pairs = [[0, 3]]; break;
        case 2: pairs = [[1, 0]]; break;
        case 3: pairs = [[1, 3]]; break;
        case 4: pairs = [[2, 1]]; break;
        case 5: pairs = (bl + br + tr + tl) * 0.25 >= iso ? [[2, 3], [0, 1]] : [[0, 3], [2, 1]]; break;
        case 6: pairs = [[2, 0]]; break;
        case 7: pairs = [[2, 3]]; break;
        case 8: pairs = [[3, 2]]; break;
        case 9: pairs = [[0, 2]]; break;
        case 10: pairs = (bl + br + tr + tl) * 0.25 >= iso ? [[3, 0], [1, 2]] : [[1, 0], [3, 2]]; break;
        case 11: pairs = [[1, 2]]; break;
        case 12: pairs = [[3, 1]]; break;
        case 13: pairs = [[0, 1]]; break;
        case 14: pairs = [[3, 0]]; break;
        default: pairs = []; break;
      }
      for (const [e0, e1] of pairs) {
        const p0 = sketchEdgePoint(e0, r, c, bl, br, tr, tl, iso, lats, lons);
        const p1 = sketchEdgePoint(e1, r, c, bl, br, tr, tl, iso, lats, lons);
        if (Math.abs(p0[0] - p1[0]) + Math.abs(p0[1] - p1[1]) > 1e-8) {
          segs.push([p0[0], p0[1], p1[0], p1[1]]);
        }
      }
    }
  }
  return segs;
}

function sketchStitchSegments(segs, closedOnly = false) {
  if (!segs.length) return [];
  const keyOf = (lat, lon) => `${Math.round(lat * 1e6)},${Math.round(lon * 1e6)}`;
  const byStart = new Map();
  const used = new Uint8Array(segs.length);
  for (let i = 0; i < segs.length; i++) {
    const k = keyOf(segs[i][0], segs[i][1]);
    let list = byStart.get(k);
    if (!list) { list = []; byStart.set(k, list); }
    list.push(i);
  }
  const byEnd = new Map();
  if (!closedOnly) {
    for (let i = 0; i < segs.length; i++) {
      const k = keyOf(segs[i][2], segs[i][3]);
      let list = byEnd.get(k);
      if (!list) { list = []; byEnd.set(k, list); }
      list.push(i);
    }
  }
  const nextUnused = (map, k) => {
    const list = map.get(k);
    if (!list) return -1;
    for (let i = 0; i < list.length; i++) {
      if (!used[list[i]]) return list[i];
    }
    return -1;
  };

  const chains = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const s = segs[i];
    const pts = [[s[0], s[1]], [s[2], s[3]]];
    // Walk forward
    for (let guard = 0; guard < segs.length; guard++) {
      const tail = pts[pts.length - 1];
      const ni = nextUnused(byStart, keyOf(tail[0], tail[1]));
      if (ni < 0) break;
      used[ni] = 1;
      pts.push([segs[ni][2], segs[ni][3]]);
      if (keyOf(segs[ni][2], segs[ni][3]) === keyOf(pts[0][0], pts[0][1])) break;
    }
    // Walk backward if open
    if (!closedOnly && keyOf(pts[0][0], pts[0][1]) !== keyOf(pts[pts.length - 1][0], pts[pts.length - 1][1])) {
      const prefix = [];
      let head = pts[0];
      for (let guard = 0; guard < segs.length; guard++) {
        const pi = nextUnused(byEnd, keyOf(head[0], head[1]));
        if (pi < 0) break;
        used[pi] = 1;
        head = [segs[pi][0], segs[pi][1]];
        prefix.push(head);
        if (keyOf(head[0], head[1]) === keyOf(pts[pts.length - 1][0], pts[pts.length - 1][1])) break;
      }
      if (prefix.length) {
        prefix.reverse();
        pts.unshift(...prefix);
      }
    }
    const isClosed = pts.length >= 4 && keyOf(pts[0][0], pts[0][1]) === keyOf(pts[pts.length - 1][0], pts[pts.length - 1][1]);
    if (closedOnly && !isClosed) continue;
    chains.push({ pts, closed: isClosed });
  }
  return chains;
}

function sketchSimplifyDP(pts, tol, closed = false) {
  if (pts.length <= (closed ? 4 : 2)) return pts;
  const tol2 = tol * tol;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  if (closed && pts.length > 4) {
    // Split closed loop at point farthest from start so DP doesn't collapse a ring to a line.
    let farI = 1, farD = -1;
    const p0 = pts[0];
    for (let i = 1; i < pts.length - 1; i++) {
      const d = (pts[i][0] - p0[0]) ** 2 + (pts[i][1] - p0[1]) ** 2;
      if (d > farD) { farD = d; farI = i; }
    }
    keep[farI] = 1;
    stack.length = 0;
    stack.push([0, farI], [farI, pts.length - 1]);
  }
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a <= 1) continue;
    const ax = pts[a][1], ay = pts[a][0], bx = pts[b][1], by = pts[b][0];
    const vx = bx - ax, vy = by - ay, len2 = vx * vx + vy * vy;
    let bestI = -1, bestD2 = tol2;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][1] - ax, py = pts[i][0] - ay;
      let d2;
      if (len2 < 1e-14) d2 = px * px + py * py;
      else {
        const t = sketchClamp((px * vx + py * vy) / len2, 0, 1);
        const dx = px - vx * t, dy = py - vy * t;
        d2 = dx * dx + dy * dy;
      }
      if (d2 > bestD2) { bestD2 = d2; bestI = i; }
    }
    if (bestI >= 0) {
      keep[bestI] = 1;
      stack.push([a, bestI], [bestI, b]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
  return out;
}

function sketchFlattenChain(pts, closed = false) {
  const n = closed && pts.length > 1 ? pts.length - 1 : pts.length;
  const flat = [];
  for (let i = 0; i < n; i++) {
    const lat = sketchRound4(pts[i][0]);
    const lon = sketchRound4(pts[i][1]);
    if (flat.length >= 2 && flat[flat.length - 2] === lat && flat[flat.length - 1] === lon) continue;
    flat.push(lat, lon);
  }
  return flat;
}

function sketchPolygonArea(flat) {
  let a = 0;
  const n = flat.length >> 1;
  if (n < 3) return 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += flat[i * 2 + 1] * flat[j * 2] - flat[j * 2 + 1] * flat[i * 2];
  }
  return Math.abs(a) * 0.5;
}

/** Extract closed fill polygons clipped cleanly to cell bounds via a 1-ring -9999 border at the cell edge. */
function sketchExtractFills(vals, valid, n, lats, lons, iso, tol) {
  const pRows = n + 3, pCols = n + 3;
  const pVals = new Float32Array(pRows * pCols).fill(SKETCH_PAD_OUTSIDE);
  const pLats = new Float64Array(pRows);
  const pLons = new Float64Array(pCols);
  pLats[0] = lats[0];
  pLons[0] = lons[0];
  for (let i = 0; i <= n; i++) {
    pLats[i + 1] = lats[i];
    pLons[i + 1] = lons[i];
  }
  pLats[n + 2] = lats[n];
  pLons[n + 2] = lons[n];
  for (let r = 0; r <= n; r++) {
    for (let c = 0; c <= n; c++) {
      const idx = r * (n + 1) + c;
      if (valid[idx]) pVals[(r + 1) * pCols + (c + 1)] = vals[idx];
    }
  }
  const segs = sketchMarchGrid(pVals, null, pRows, pCols, pLats, pLons, iso);
  const chains = sketchStitchSegments(segs, true);
  const fills = [];
  for (const ch of chains) {
    const simp = sketchSimplifyDP(ch.pts, tol, true);
    const flat = sketchFlattenChain(simp, true);
    if (flat.length >= 6 && sketchPolygonArea(flat) > 1e-9) fills.push(flat);
  }
  return fills;
}

/** Extract genuine interior iso-contour strokes (never synthetic cell-border walls). */
function sketchExtractLines(vals, valid, n, lats, lons, iso, tol) {
  const segs = sketchMarchGrid(vals, valid, n + 1, n + 1, lats, lons, iso);
  const chains = sketchStitchSegments(segs, false);
  const lines = [];
  for (const ch of chains) {
    const simp = sketchSimplifyDP(ch.pts, tol, ch.closed);
    const flat = sketchFlattenChain(simp, false);
    if (flat.length >= 4) lines.push(flat);
  }
  return lines;
}

// ---------------------------------------------------------------------------------------------
// Live terrain + DEM sampling into the captain's sketch book
// ---------------------------------------------------------------------------------------------
function sketchWorldFromLatLon(lat, lon, region) {
  const midRad = region.latitude * SKETCH_RAD;
  const x = (region.x ?? 0) + sketchWrapLon(lon - region.longitude) * (111195 * Math.cos(midRad));
  const z = (region.z ?? 0) - (lat - region.latitude) * 111195;
  return { x, z };
}

function sketchTerrainSample(terrain, lat, lon) {
  if (!terrain || typeof terrain.height !== 'function' || !terrain.region) return { h: NaN, quality: 'none' };
  const region = terrain.region;
  if (!Number.isFinite(region.latitude) || !Number.isFinite(region.longitude)) return { h: NaN, quality: 'none' };
  const { x, z } = sketchWorldFromLatLon(lat, lon, region);
  const cov = typeof terrain.coverageAt === 'function' ? terrain.coverageAt(x, z) : 'known';
  if (cov === 'none' || cov === 'pending') return { h: NaN, quality: 'none' };
  const h = terrain.height(x, z);
  if (!Number.isFinite(h)) return { h: NaN, quality: 'none' };
  return { h, quality: cov === 'mocked' ? 'dem' : 'coast' };
}

function sketchDemSample(probe, lat, lon) {
  if (!probe || typeof probe.elevation !== 'function') return NaN;
  const h = probe.elevation(lat, lon);
  if (h === undefined || !Number.isFinite(h)) return NaN;
  return h;
}

function sketchSubIndex(lat, lon, bounds) {
  const r = sketchClamp(Math.floor(((lat - bounds.lat0) / CHART_SKETCH_CELL_DEG) * SKETCH_SUB), 0, SKETCH_SUB - 1);
  const c = sketchClamp(Math.floor(((lon - bounds.lon0) / CHART_SKETCH_CELL_DEG) * SKETCH_SUB), 0, SKETCH_SUB - 1);
  return r * SKETCH_SUB + c;
}

function sketchBuildCellFromSampler(ci, cj, res, landMask, shoalMask, sampleFn, nowMs) {
  const bounds = sketchCellBounds(ci, cj);
  const n = res === 'coast' ? SKETCH_COAST_GRID : SKETCH_DEM_GRID;
  const size = n + 1;
  const lats = new Float64Array(size);
  const lons = new Float64Array(size);
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    lats[i] = bounds.lat0 + f * CHART_SKETCH_CELL_DEG;
    lons[i] = bounds.lon0 + f * CHART_SKETCH_CELL_DEG;
  }

  const vals = new Float32Array(size * size);
  const landValid = new Uint8Array(size * size);
  const shoalValid = new Uint8Array(size * size);
  let hasLand = false, hasWater = false, hasShoal = false;

  for (let r = 0; r <= n; r++) {
    const lat = lats[r];
    for (let c = 0; c <= n; c++) {
      const lon = lons[c];
      const idx = r * size + c;
      const bit = sketchSubIndex(lat, lon, bounds);
      const seeLand = sketchBitGet(landMask, bit);
      const seeShoal = res === 'coast' && sketchBitGet(shoalMask, bit);
      if (!seeLand && !seeShoal) {
        vals[idx] = NaN;
        continue;
      }
      const h = sampleFn(lat, lon);
      if (!Number.isFinite(h)) {
        vals[idx] = NaN;
        continue;
      }
      vals[idx] = h;
      if (seeLand) {
        landValid[idx] = 1;
        if (h >= 0) hasLand = true;
        else hasWater = true;
      }
      if (seeShoal) {
        shoalValid[idx] = 1;
        if (h >= CHART_SKETCH_SHOAL_DEPTH_M && h < 0) hasShoal = true;
      }
    }
  }

  const tol = res === 'coast' ? 0.00055 : 0.0018;
  const landFills = hasLand ? sketchExtractFills(vals, landValid, n, lats, lons, 0, tol) : [];
  const coastLines = hasLand && hasWater ? sketchExtractLines(vals, landValid, n, lats, lons, 0, tol) : [];
  const shoalFills = hasShoal ? sketchExtractFills(vals, shoalValid, n, lats, lons, CHART_SKETCH_SHOAL_DEPTH_M, tol * 1.15) : [];
  const shoalLines = hasShoal ? sketchExtractLines(vals, shoalValid, n, lats, lons, CHART_SKETCH_SHOAL_DEPTH_M, tol * 1.15) : [];

  // Extract inland relief peaks (for 1550 hill hachures)
  const peaks = [];
  if (hasLand) {
    const peakCandidates = [];
    for (let r = 1; r < n; r++) {
      for (let c = 1; c < n; c++) {
        const idx = r * size + c;
        if (!landValid[idx]) continue;
        const h = vals[idx];
        if (h < 35) continue;
        if (
          h >= vals[idx - 1] && h >= vals[idx + 1] &&
          h >= vals[idx - size] && h >= vals[idx + size]
        ) {
          peakCandidates.push([sketchRound4(lats[r]), sketchRound4(lons[c]), Math.round(h)]);
        }
      }
    }
    peakCandidates.sort((a, b) => b[2] - a[2]);
    for (const cand of peakCandidates) {
      if (peaks.length >= 4) break;
      if (peaks.every((p) => Math.hypot(p[0] - cand[0], p[1] - cand[1]) >= 0.014)) peaks.push(cand);
    }
  }

  // Extract submerged reef / shoal hazards (-2.6 m <= h <= 0.35 m adjacent to water)
  const hazards = [];
  if (res === 'coast' && hasShoal) {
    const hazCandidates = [];
    for (let r = 1; r < n; r++) {
      for (let c = 1; c < n; c++) {
        const idx = r * size + c;
        if (!shoalValid[idx]) continue;
        const h = vals[idx];
        if (h < -2.6 || h > 0.35) continue;
        // Must sit beside navigable/open water so inland beaches aren't littered with crosses
        const nearWater = (
          (shoalValid[idx - 1] && vals[idx - 1] < -1.2) ||
          (shoalValid[idx + 1] && vals[idx + 1] < -1.2) ||
          (shoalValid[idx - size] && vals[idx - size] < -1.2) ||
          (shoalValid[idx + size] && vals[idx + size] < -1.2)
        );
        if (!nearWater) continue;
        // Local shallowest ridge or isolated pinnacle
        const score = h + (h > -1.0 ? 2 : 0);
        hazCandidates.push([sketchRound4(lats[r]), sketchRound4(lons[c]), +h.toFixed(1), score]);
      }
    }
    hazCandidates.sort((a, b) => b[3] - a[3]);
    for (const cand of hazCandidates) {
      if (hazards.length >= 10) break;
      if (hazards.every((p) => Math.hypot(p[0] - cand[0], p[1] - cand[1]) >= 0.0055)) {
        hazards.push([cand[0], cand[1], cand[2]]);
      }
    }
  }

  // Extract sparse fathom soundings in surveyed coastal water (1–20 fathoms)
  const soundings = [];
  if (res === 'coast' && (hasShoal || hasLand)) {
    const stride = Math.max(4, Math.floor(n / 6));
    for (let r = 2; r < n - 1; r += stride) {
      for (let c = 2; c < n - 1; c += stride) {
        if (soundings.length >= 8) break;
        const idx = r * size + c;
        if (!shoalValid[idx]) continue;
        const h = vals[idx];
        if (h > -2.0 || h < -38) continue;
        const fathoms = Math.max(1, Math.round(-h / SKETCH_FATHOM_M));
        const lat = sketchRound4(lats[r]), lon = sketchRound4(lons[c]);
        if (hazards.some((hz) => Math.hypot(hz[0] - lat, hz[1] - lon) < 0.0045)) continue;
        soundings.push([lat, lon, fathoms]);
      }
    }
  }

  const hasAnyFeature = landFills.length > 0 || coastLines.length > 0 || shoalFills.length > 0 || shoalLines.length > 0 || hazards.length > 0 || peaks.length > 0 || soundings.length > 0;
  if (!hasAnyFeature) return null;

  return {
    ci,
    cj,
    res,
    lm: [landMask[0] | 0, landMask[1] | 0],
    sm: [shoalMask[0] | 0, shoalMask[1] | 0],
    landFills,
    coastLines,
    shoalFills,
    shoalLines,
    hazards,
    peaks,
    soundings,
    updatedAt: nowMs,
  };
}

function sketchPruneCells(sketches) {
  const keys = Object.keys(sketches.cells);
  if (keys.length <= CHART_SKETCH_MAX_CELLS) return;
  keys.sort((a, b) => {
    const ca = sketches.cells[a], cb = sketches.cells[b];
    // Preserve high-res coast cells longer than offshore DEM cells
    const pa = (ca.res === 'coast' ? 1e14 : 0) + (ca.updatedAt ?? 0);
    const pb = (cb.res === 'coast' ? 1e14 : 0) + (cb.updatedAt ?? 0);
    return pa - pb;
  });
  const drop = keys.length - CHART_SKETCH_MAX_CELLS;
  for (let i = 0; i < drop; i++) delete sketches.cells[keys[i]];
}

/**
 * Incrementally survey and sketch discovered islands, shorelines, peaks, shoals, and soundings
 * around the ship's current position.
 *
 * Respects physical masthead visibility (horizon curvature) and coastal sounding reach, so
 * undiscovered coasts stay blank until sighted, and previously sketched coastlines expand
 * seamlessly as the captain rounds headlands or sails closer.
 *
 * @returns {number} count of sketch cells created or upgraded this call
 */
export function sketchSurveyAroundShip(sketches, {
  lat,
  lon,
  eyeM = 20,
  terrain = null,
  probe = null,
  nowMs = Date.now(),
  maxCellsPerCall = 4,
  shoalReachKm = 5.5,
  coastReachKm = 18,
  demReachKm = 38,
} = {}) {
  if (!sketches || !Number.isFinite(lat) || !Number.isFinite(lon)) return 0;
  if (!sketches.cells || typeof sketches.cells !== 'object') sketches.cells = {};

  const cosLat = Math.max(0.15, Math.cos(lat * SKETCH_RAD));
  const hasTerrain = Boolean(terrain && typeof terrain.height === 'function' && Number.isFinite(terrain.region?.latitude));
  const hasProbe = Boolean(probe && typeof probe.elevation === 'function');
  if (!hasTerrain && !hasProbe) return 0;

  // Horizon distance to sea level from masthead (typically ~16-28 km); tall peaks can be seen further.
  const seaHorizonKm = visibilityRangeKm(eyeM, 2);
  const scanKm = hasTerrain ? Math.max(coastReachKm, Math.min(demReachKm, seaHorizonKm + 10)) : Math.min(demReachKm, seaHorizonKm + 18);
  const dLat = scanKm / 110.57;
  const dLon = scanKm / (111.32 * cosLat);

  const cMin = sketchCellCoord(lat - dLat, lon - dLon);
  const cMax = sketchCellCoord(lat + dLat, lon + dLon);

  // Build candidate cell list ordered nearest-first so close islands & shoals sketch immediately.
  const candidates = [];
  const ciSpan = ((cMax.ci - cMin.ci) + Math.round(360 / CHART_SKETCH_CELL_DEG)) % Math.round(360 / CHART_SKETCH_CELL_DEG);
  const maxCi = Math.round(360 / CHART_SKETCH_CELL_DEG);
  const halfCi = Math.round(180 / CHART_SKETCH_CELL_DEG);
  for (let cj = cMin.cj; cj <= cMax.cj; cj++) {
    for (let di = 0; di <= Math.min(ciSpan, 14); di++) {
      const ci = (((cMin.ci + halfCi + di) % maxCi) + maxCi) % maxCi - halfCi;
      const bounds = sketchCellBounds(ci, cj);
      const midLat = (bounds.lat0 + bounds.lat1) * 0.5;
      const midLon = (bounds.lon0 + bounds.lon1) * 0.5;
      const distKm = greatCircleKm(lat, lon, midLat, midLon);
      if (distKm > scanKm + 6.5) continue;
      candidates.push({ ci, cj, key: `${ci}|${cj}`, bounds, distKm });
    }
  }
  candidates.sort((a, b) => a.distKm - b.distKm);

  let updated = 0;
  for (const cand of candidates) {
    if (updated >= maxCellsPerCall) break;
    const { ci, cj, key, bounds } = cand;
    const existing = sketches.cells[key] ?? null;
    const prevLandMask = existing ? [existing.lm[0] | 0, existing.lm[1] | 0] : [0, 0];
    const prevShoalMask = existing ? [existing.sm[0] | 0, existing.sm[1] | 0] : [0, 0];
    const nextLandMask = [prevLandMask[0], prevLandMask[1]];
    const nextShoalMask = [prevShoalMask[0], prevShoalMask[1]];

    // Determine best available source for this cell: live 3D coast terrain beats zoom-6 DEM.
    let coastHits = 0, demHits = 0, anyFeatureHint = false;
    for (let sr = 0; sr < SKETCH_SUB; sr++) {
      const sLat = bounds.lat0 + ((sr + 0.5) / SKETCH_SUB) * CHART_SKETCH_CELL_DEG;
      for (let sc = 0; sc < SKETCH_SUB; sc++) {
        const sLon = bounds.lon0 + ((sc + 0.5) / SKETCH_SUB) * CHART_SKETCH_CELL_DEG;
        const distKm = greatCircleKm(lat, lon, sLat, sLon);
        if (distKm > scanKm) continue;

        let h = NaN;
        let q = 'none';
        if (hasTerrain) {
          const ts = sketchTerrainSample(terrain, sLat, sLon);
          if (Number.isFinite(ts.h)) { h = ts.h; q = ts.quality; }
        }
        if (q === 'none' && hasProbe) {
          const dh = sketchDemSample(probe, sLat, sLon);
          if (Number.isFinite(dh)) { h = dh; q = 'dem'; }
        }
        if (q === 'none') continue;

        if (q === 'coast') coastHits++;
        else demHits++;

        const bit = sr * SKETCH_SUB + sc;
        // Masthead sight check: sea-level shoreline visible within seaHorizonKm (or coastReachKm),
        // taller peaks visible out to their true curved-Earth horizon.
        const hiddenM = hiddenHeightM(distKm * 1000, eyeM);
        const landVisible = distKm <= Math.min(seaHorizonKm, coastReachKm) || (h > 1.5 && h - hiddenM >= 2.5);
        if (landVisible) {
          sketchBitSet(nextLandMask, bit);
          if (h >= -1.5) anyFeatureHint = true;
        }
        if (q === 'coast' && distKm <= shoalReachKm) {
          sketchBitSet(nextShoalMask, bit);
          if (h >= CHART_SKETCH_SHOAL_DEPTH_M - 1.5) anyFeatureHint = true;
        }
      }
    }

    const bestRes = coastHits >= 4 ? 'coast' : (demHits > 0 ? 'dem' : null);
    if (!bestRes) continue;
    // Never downgrade a previously high-res 'coast' cell back to coarse 'dem'.
    if (existing?.res === 'coast' && bestRes !== 'coast') continue;

    const upgradingRes = existing ? (existing.res !== 'coast' && bestRes === 'coast') : false;
    const landAdded = sketchMaskCount(nextLandMask) - sketchMaskCount(prevLandMask);
    const shoalAdded = sketchMaskCount(nextShoalMask) - sketchMaskCount(prevShoalMask);
    if (existing && !upgradingRes && landAdded <= 0 && shoalAdded <= 0) continue;
    if (!existing && !anyFeatureHint) continue;

    // Preserve any manual/keel-discovered hazards from the existing cell.
    const prevManualHazards = existing?.hazards ? existing.hazards.filter((hz) => hz[3] === 1) : [];

    const sampleFn = bestRes === 'coast'
      ? (sLat, sLon) => {
          const ts = sketchTerrainSample(terrain, sLat, sLon);
          if (ts.quality === 'coast' && Number.isFinite(ts.h)) return ts.h;
          if (hasProbe) return sketchDemSample(probe, sLat, sLon);
          return ts.h;
        }
      : (sLat, sLon) => {
          if (hasTerrain) {
            const ts = sketchTerrainSample(terrain, sLat, sLon);
            if (Number.isFinite(ts.h)) return ts.h;
          }
          return sketchDemSample(probe, sLat, sLon);
        };

    const built = sketchBuildCellFromSampler(ci, cj, bestRes, nextLandMask, nextShoalMask, sampleFn, nowMs);
    if (!built) continue;

    // Re-attach any keel-discovered shoal pins that aren't already covered.
    for (const mh of prevManualHazards) {
      if (built.hazards.every((hz) => Math.hypot(hz[0] - mh[0], hz[1] - mh[1]) >= 0.0025)) {
        built.hazards.push(mh);
      }
    }

    sketches.cells[key] = built;
    sketches.revision = (sketches.revision ?? 0) + 1;
    updated++;
  }

  if (updated > 0) sketchPruneCells(sketches);
  return updated;
}

/**
 * Immediately mark a discovered shoal/reef hazard (e.g. from keel scraping, grounding,
 * or warp stopping for shoals) directly onto the captain's chart sketch book.
 */
export function recordSketchedShoal(sketches, lat, lon, { depthM = -1.5, nowMs = Date.now() } = {}) {
  if (!sketches || !Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (!sketches.cells || typeof sketches.cells !== 'object') sketches.cells = {};
  const { ci, cj, key } = sketchCellCoord(lat, lon);
  const rLat = sketchRound4(lat), rLon = sketchRound4(sketchWrapLon(lon));
  let cell = sketches.cells[key];
  if (!cell) {
    cell = {
      ci,
      cj,
      res: 'coast',
      lm: [0, 0],
      sm: [0, 0],
      landFills: [],
      coastLines: [],
      shoalFills: [],
      shoalLines: [],
      hazards: [],
      peaks: [],
      soundings: [],
      updatedAt: nowMs,
    };
    sketches.cells[key] = cell;
  }
  if (cell.hazards.some((hz) => Math.hypot(hz[0] - rLat, hz[1] - rLon) < 0.002)) return false;
  cell.hazards.push([rLat, rLon, +Number(depthM).toFixed(1), 1]);
  if (cell.hazards.length > 16) cell.hazards.shift();
  cell.updatedAt = nowMs;
  sketches.revision = (sketches.revision ?? 0) + 1;
  sketchPruneCells(sketches);
  return true;
}

/** Summary statistics for tests and HUD/chart diagnostics. */
export function sketchStats(sketches) {
  const cells = sketches?.cells ? Object.values(sketches.cells) : [];
  let coastCells = 0, demCells = 0, coastLines = 0, shoalLines = 0, hazards = 0, peaks = 0, soundings = 0;
  for (const c of cells) {
    if (c.res === 'coast') coastCells++;
    else demCells++;
    coastLines += c.coastLines?.length ?? 0;
    shoalLines += c.shoalLines?.length ?? 0;
    hazards += c.hazards?.length ?? 0;
    peaks += c.peaks?.length ?? 0;
    soundings += c.soundings?.length ?? 0;
  }
  return { totalCells: cells.length, coastCells, demCells, coastLines, shoalLines, hazards, peaks, soundings };
}
