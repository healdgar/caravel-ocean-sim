// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Deterministic village croft partition shared across ground stamping (js/board-stamp.js), meadow crops
// (js/meadow-crops.js), and cultivated orchard/vineyard placement (js/vineyard-continuum.js).
//
// Subdivides large (~150-250 m) OLD_WORLD_LAND.GARDEN Voronoi furlongs into authentic 1550 domestic cottage closes
// (~28 x 34 m with organic per-row stagger, separated by ~1.6 m trodden-earth footpaths / grass baulks): apple and
// fig orchard closes, segmented kitchen-garden hortas, sunlit grass paddocks, and small domestic vine/olive corners.
// All coordinate math and 32-bit integer hashing are bit-exact between JavaScript and WGSL (CROFT_SUBPLOT_WGSL).
import { OLD_WORLD_LAND } from './old-world.js';

export const CROFT_SUBPLOT = Object.freeze({
  ORCHARD_APPLE: 0,
  ORCHARD_FIG: 1,
  KITCHEN_BEDS: 2,
  PADDOCK: 3,
  VINE_CLOSE: 4,
  OLIVE_CLOSE: 5,
});

// Domestic cottage croft enclosure geometry (metres): width across the furlong lie, length along it, and half-width
// of the narrow ~1.6 m footpath / grass baulk separating adjacent closes.
export const CROFT_CELL_W = 28.0;
export const CROFT_CELL_L = 34.0;
export const CROFT_PATH_HALF = 0.8;
export const CROFT_ORCHARD_INSET = 4.0;

// Cumulative rural 1550 Mediterranean/European subplot shares:
//   28% ORCHARD_APPLE, 14% ORCHARD_FIG, 24% KITCHEN_BEDS, 22% PADDOCK, 6% VINE_CLOSE, 6% OLIVE_CLOSE.
const CROFT_SHARE_APPLE = 0.28;
const CROFT_SHARE_FIG = 0.42;
const CROFT_SHARE_BEDS = 0.66;
const CROFT_SHARE_PADDOCK = 0.88;
const CROFT_SHARE_VINE = 0.94;

// Bit-exact 32-bit integer hash shared by CPU JS and GPU WGSL (all multiplications modulo 2^32, unsigned shifts).
export function croftHash(a, b, c) {
  let h = (Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b9)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}

const croftUnit = (h) => (h >>> 8) / 16777216;

// Organic per-row brick stagger along the furlong axis so enclosures never line up into a rigid modern chessboard.
export function croftRowStagger(parcelId, subJ) {
  const h = croftHash(parcelId, subJ, 0x6a09e667);
  const odd = (subJ & 1) !== 0 ? 0.5 : 0.0;
  return (odd + (croftUnit(h) - 0.5) * 0.36) * CROFT_CELL_L;
}

function croftKindFromSeed(seed, tropical = false) {
  const u = croftUnit(seed);
  if (tropical) {
    // Tropical coasts grow no temperate apple/fig/olive/vine continuum: keep kitchen beds and open tropical garden turf.
    return u >= CROFT_SHARE_FIG && u < CROFT_SHARE_BEDS ? CROFT_SUBPLOT.KITCHEN_BEDS : CROFT_SUBPLOT.PADDOCK;
  }
  if (u < CROFT_SHARE_APPLE) return CROFT_SUBPLOT.ORCHARD_APPLE;
  if (u < CROFT_SHARE_FIG) return CROFT_SUBPLOT.ORCHARD_FIG;
  if (u < CROFT_SHARE_BEDS) return CROFT_SUBPLOT.KITCHEN_BEDS;
  if (u < CROFT_SHARE_PADDOCK) return CROFT_SUBPLOT.PADDOCK;
  if (u < CROFT_SHARE_VINE) return CROFT_SUBPLOT.VINE_CLOSE;
  return CROFT_SUBPLOT.OLIVE_CLOSE;
}

function croftPlotHeading(heading, kind, subI, subJ) {
  const flip = kind === CROFT_SUBPLOT.KITCHEN_BEDS && (((subI + subJ) & 1) !== 0);
  const raw = (heading || 0) + (flip ? Math.PI * 0.5 : 0);
  return ((raw % Math.PI) + Math.PI) % Math.PI;
}

/**
 * Deterministic domestic croft subplot lookup at world point `(wx, wz)` inside a garden furlong.
 * `parcelId` is the 0-based index into `board.uses`. `heading` is `use.heading || 0` (radians).
 */
export function croftSubplotAt(parcelId, heading, wx, wz, tropical = false) {
  const h0 = heading || 0;
  const cosH = Math.cos(h0), sinH = Math.sin(h0);
  const u = wx * cosH + wz * sinH;
  const v = -wx * sinH + wz * cosH;
  const subJ = Math.floor(v / CROFT_CELL_W);
  const staggerU = croftRowStagger(parcelId, subJ);
  const uShifted = u - staggerU;
  const subI = Math.floor(uShifted / CROFT_CELL_L);
  const localU = uShifted - subI * CROFT_CELL_L;
  const localV = v - subJ * CROFT_CELL_W;
  const pathDist = Math.min(Math.min(localU, CROFT_CELL_L - localU), Math.min(localV, CROFT_CELL_W - localV));
  const onPath = pathDist < CROFT_PATH_HALF;
  const seed = croftHash((parcelId | 0) ^ 0xbb67ae85, subI, subJ);
  const kind = croftKindFromSeed(seed, tropical);
  const plotHeading = croftPlotHeading(h0, kind, subI, subJ);
  return {
    kind,
    subI,
    subJ,
    localU,
    localV,
    cellW: CROFT_CELL_W,
    cellL: CROFT_CELL_L,
    onPath,
    pathDist,
    plotHeading,
    seed,
  };
}

/**
 * Predicate for placing short domestic grapevine rows inside `CROFT_SUBPLOT.VINE_CLOSE` subplots of
 * `OLD_WORLD_LAND.GARDEN` furlongs, inset by `margin` metres clear of the surrounding footpath edges.
 */
export function croftVineCloseFilter(parcelId, heading, wx, wz, { margin = 1.6, tropical = false } = {}) {
  if (tropical) return false;
  const sub = croftSubplotAt(parcelId, heading, wx, wz, false);
  return sub.kind === CROFT_SUBPLOT.VINE_CLOSE && sub.pathDist >= CROFT_PATH_HALF + margin;
}

/**
 * Enumerates every domestic croft subplot overlapping a furlong polygon's local `(u, v)` bounds.
 * Optionally filters to `kinds` (array or Set of `CROFT_SUBPLOT` codes).
 */
export function croftSubplotsInParcel(parcelId, heading, figure, { kinds = null, tropical = false } = {}) {
  if (!figure || figure.length < 6) return [];
  const kindSet = kinds == null ? null : (kinds instanceof Set ? kinds : new Set(kinds));
  const h0 = heading || 0;
  const cosH = Math.cos(h0), sinH = Math.sin(h0);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let k = 0; k < figure.length; k += 2) {
    const px = figure[k], pz = figure[k + 1];
    const u = px * cosH + pz * sinH;
    const v = -px * sinH + pz * cosH;
    if (u < minU) minU = u; if (u > maxU) maxU = u;
    if (v < minV) minV = v; if (v > maxV) maxV = v;
  }
  const jStart = Math.floor(minV / CROFT_CELL_W);
  const jEnd = Math.floor(maxV / CROFT_CELL_W);
  const out = [];
  for (let subJ = jStart; subJ <= jEnd; subJ++) {
    const staggerU = croftRowStagger(parcelId, subJ);
    const iStart = Math.floor((minU - staggerU) / CROFT_CELL_L);
    const iEnd = Math.floor((maxU - staggerU) / CROFT_CELL_L);
    const v0 = subJ * CROFT_CELL_W, v1 = v0 + CROFT_CELL_W;
    for (let subI = iStart; subI <= iEnd; subI++) {
      const seed = croftHash((parcelId | 0) ^ 0xbb67ae85, subI, subJ);
      const kind = croftKindFromSeed(seed, tropical);
      if (kindSet && !kindSet.has(kind)) continue;
      const u0 = staggerU + subI * CROFT_CELL_L, u1 = u0 + CROFT_CELL_L;
      out.push({
        kind,
        subI,
        subJ,
        u0,
        u1,
        v0,
        v1,
        innerU0: u0 + CROFT_PATH_HALF,
        innerU1: u1 - CROFT_PATH_HALF,
        innerV0: v0 + CROFT_PATH_HALF,
        innerV1: v1 - CROFT_PATH_HALF,
        plotHeading: croftPlotHeading(h0, kind, subI, subJ),
        seed,
      });
    }
  }
  return out;
}

function croftInsidePolygon(fig, x, z) {
  let inside = false;
  for (let k = 0, m = fig.length >> 1, l = m - 1; k < m; l = k++) {
    const ax = fig[2 * l], az = fig[2 * l + 1], bx = fig[2 * k], bz = fig[2 * k + 1];
    if ((bz > z) !== (az > z) && x < ax + ((bx - ax) * (z - az)) / (bz - az)) inside = !inside;
  }
  return inside;
}

function croftMinEdgeDistSq(fig, x, z) {
  let best = Infinity;
  for (let k = 0, m = fig.length >> 1, l = m - 1; k < m; l = k++) {
    const ax = fig[2 * l], az = fig[2 * l + 1], bx = fig[2 * k], bz = fig[2 * k + 1];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
    const ex = x - (ax + dx * t), ez = z - (az + dz * t);
    const d2 = ex * ex + ez * ez;
    if (d2 < best) best = d2;
  }
  return best;
}

/**
 * Emits deterministic physical orchard & olive-grove tree coordinates for a board:
 * - Domestic apple (`ORCHARD_APPLE`), fig (`ORCHARD_FIG`), and olive (`OLIVE_CLOSE`) rows inside
 *   `OLD_WORLD_LAND.GARDEN` furlongs (~7.5-8.5 m grid, ±0.6 m jitter, inset >= 4 m from footpath edges & parcel edges).
 * - Mediterranean olive groves across `OLD_WORLD_LAND.OLIVES` furlongs (~9.5-11 m grid, ±1.2 m jitter).
 */
export function croftOrchardGridPoints(board, {
  isBlocked = null,
  heightAt = null,
  tropical = board?.tropical ?? false,
  region = null,
  maxPoints = Infinity,
} = {}) {
  if (!board?.uses || !board?.figures || tropical) return [];
  const ox = board.origin?.x ?? region?.x ?? 0;
  const oz = board.origin?.z ?? region?.z ?? 0;
  const bSize = board.size || 0;
  const bIndex = board.index || null;
  const bSpan = board.span ?? region?.span ?? 0;
  const bx0 = ox - bSpan * 0.5, bz0 = oz - bSpan * 0.5;
  const bCell = bSize > 0 && bSpan > 0 ? bSpan / bSize : 0;
  const regX = region?.x ?? ox, regZ = region?.z ?? oz;
  const regHalf = (region?.span ?? bSpan) > 0 ? (region?.span ?? bSpan) * 0.495 : Infinity;

  const clearedWoodAt = (fig, x, z) => {
    if (!bIndex || bSize <= 0 || bCell <= 0) return false;
    const ci = Math.floor((x - bx0) / bCell);
    const cj = Math.floor((z - bz0) / bCell);
    if (ci < 0 || cj < 0 || ci >= bSize || cj >= bSize) return false;
    if (bIndex[cj * bSize + ci] !== 0) return false;
    return croftInsidePolygon(fig, bx0 + (ci + 0.5) * bCell, bz0 + (cj + 0.5) * bCell);
  };

  const validGround = (x, z) => {
    if (Math.abs(x - regX) > regHalf || Math.abs(z - regZ) > regHalf) return false;
    if (isBlocked && isBlocked(x, z)) return false;
    if (heightAt) {
      const y = heightAt(x, z);
      if (!Number.isFinite(y) || y < 0.9) return false;
      const yx0 = heightAt(x - 2, z), yx1 = heightAt(x + 2, z);
      const yz0 = heightAt(x, z - 2), yz1 = heightAt(x, z + 2);
      if (Number.isFinite(yx0) && Number.isFinite(yx1) && Number.isFinite(yz0) && Number.isFinite(yz1)) {
        const slope = Math.hypot((yx1 - yx0) * 0.25, (yz1 - yz0) * 0.25);
        if (slope > 0.44) return false;
      }
    }
    return true;
  };

  const points = [];
  const croftEdgeSq = CROFT_ORCHARD_INSET * CROFT_ORCHARD_INSET;
  const oliveEdgeSq = 4.5 * 4.5;
  const croftPathLimit = CROFT_PATH_HALF + CROFT_ORCHARD_INSET; // 4.8 m from footpath centreline (>= 4 m from path edge)

  for (let parcelId = 0; parcelId < board.uses.length; parcelId++) {
    if (points.length >= maxPoints) break;
    const use = board.uses[parcelId];
    const fig = board.figures[parcelId];
    if (!use || use.wild || !fig || fig.length < 6) continue;
    const h0 = use.heading || 0;
    const cosH = Math.cos(h0), sinH = Math.sin(h0);

    if (use.kind === OLD_WORLD_LAND.GARDEN) {
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (let k = 0; k < fig.length; k += 2) {
        const px = fig[k], pz = fig[k + 1];
        const u = px * cosH + pz * sinH;
        const v = -px * sinH + pz * cosH;
        if (u < minU) minU = u; if (u > maxU) maxU = u;
        if (v < minV) minV = v; if (v > maxV) maxV = v;
      }
      const jStart = Math.floor(minV / CROFT_CELL_W);
      const jEnd = Math.floor(maxV / CROFT_CELL_W);
      for (let subJ = jStart; subJ <= jEnd && points.length < maxPoints; subJ++) {
        const staggerU = croftRowStagger(parcelId, subJ);
        const iStart = Math.floor((minU - staggerU) / CROFT_CELL_L);
        const iEnd = Math.floor((maxU - staggerU) / CROFT_CELL_L);
        const v0 = subJ * CROFT_CELL_W;
        for (let subI = iStart; subI <= iEnd && points.length < maxPoints; subI++) {
          const subSeed = croftHash(parcelId ^ 0xbb67ae85, subI, subJ);
          const kind = croftKindFromSeed(subSeed, false);
          let species, baseSpacing, spacingSpan;
          if (kind === CROFT_SUBPLOT.ORCHARD_APPLE) { species = 'apple'; baseSpacing = 7.5; spacingSpan = 0.8; }
          else if (kind === CROFT_SUBPLOT.ORCHARD_FIG) { species = 'fig'; baseSpacing = 7.9; spacingSpan = 0.6; }
          else if (kind === CROFT_SUBPLOT.OLIVE_CLOSE) { species = 'olive'; baseSpacing = 8.0; spacingSpan = 0.5; }
          else continue;

          const u0 = staggerU + subI * CROFT_CELL_L;
          const jitterMax = 0.6;
          const anchorInset = croftPathLimit + jitterMax; // 5.4 m guarantees jittered trees stay >= 4.8 m from path centreline
          const spacingU = baseSpacing + spacingSpan * croftUnit(croftHash(subSeed, 1, 0x3c6ef372));
          const spacingV = baseSpacing + spacingSpan * croftUnit(croftHash(subSeed, 2, 0x3c6ef372));
          const usableU = CROFT_CELL_L - 2 * anchorInset;
          const usableV = CROFT_CELL_W - 2 * anchorInset;
          const countU = Math.max(1, Math.floor(usableU / spacingU) + 1);
          const countV = Math.max(1, Math.floor(usableV / spacingV) + 1);
          const startU = u0 + 0.5 * (CROFT_CELL_L - (countU - 1) * spacingU);
          const startV = v0 + 0.5 * (CROFT_CELL_W - (countV - 1) * spacingV);

          for (let rv = 0; rv < countV && points.length < maxPoints; rv++) {
            for (let cu = 0; cu < countU && points.length < maxPoints; cu++) {
              const seed = croftHash(subSeed, cu * 31 + rv, 0xa54ff53a);
              // Occasional ~5% lived-in gap where an old tree fell.
              if (croftUnit(seed) < 0.05) continue;
              const jU = (croftUnit(croftHash(seed, 1, 0x510e527f)) - 0.5) * 2 * jitterMax;
              const jV = (croftUnit(croftHash(seed, 2, 0x510e527f)) - 0.5) * 2 * jitterMax;
              const u = startU + cu * spacingU + jU;
              const v = startV + rv * spacingV + jV;
              const localU = u - u0, localV = v - v0;
              const pDist = Math.min(Math.min(localU, CROFT_CELL_L - localU), Math.min(localV, CROFT_CELL_W - localV));
              if (pDist < croftPathLimit) continue;
              const wx = u * cosH - v * sinH;
              const wz = u * sinH + v * cosH;
              if (!croftInsidePolygon(fig, wx, wz) || croftMinEdgeDistSq(fig, wx, wz) < croftEdgeSq) continue;
              if (clearedWoodAt(fig, wx, wz) || !validGround(wx, wz)) continue;
              const treeHeading = croftUnit(croftHash(seed, 3, 0x9b05688c)) * Math.PI * 2;
              const scale = 0.86 + 0.28 * croftUnit(croftHash(seed, 4, 0x1f83d9ab));
              points.push({ x: wx, z: wz, species, heading: treeHeading, scale, seed, parcelId });
            }
          }
        }
      }
    } else if (use.kind === OLD_WORLD_LAND.OLIVES) {
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (let k = 0; k < fig.length; k += 2) {
        const px = fig[k], pz = fig[k + 1];
        const u = px * cosH + pz * sinH;
        const v = -px * sinH + pz * cosH;
        if (u < minU) minU = u; if (u > maxU) maxU = u;
        if (v < minV) minV = v; if (v > maxV) maxV = v;
      }
      const pSeed = croftHash(parcelId, 0x5be0cd19, 0x1f83d9ab);
      const spacingU = 9.5 + 1.5 * croftUnit(croftHash(pSeed, 1, 0x428a2f98));
      const spacingV = 9.5 + 1.5 * croftUnit(croftHash(pSeed, 2, 0x428a2f98));
      const quincunx = croftUnit(croftHash(pSeed, 3, 0x71374491)) < 0.4;
      const jitterMax = 1.2;
      const pad = 4.5;
      const rowStart = Math.floor((minV + pad - jitterMax) / spacingV);
      const rowEnd = Math.ceil((maxV - pad + jitterMax) / spacingV);
      for (let rv = rowStart; rv <= rowEnd && points.length < maxPoints; rv++) {
        const halfShift = quincunx && ((rv & 1) !== 0) ? 0.5 * spacingU : 0;
        const colStart = Math.floor((minU + pad - jitterMax - halfShift) / spacingU);
        const colEnd = Math.ceil((maxU - pad + jitterMax - halfShift) / spacingU);
        for (let cu = colStart; cu <= colEnd && points.length < maxPoints; cu++) {
          const seed = croftHash(pSeed ^ Math.imul(cu | 0, 0x85ebca6b), rv, 0xb5c0fbcf);
          if (croftUnit(seed) < 0.04) continue;
          const jU = (croftUnit(croftHash(seed, 1, 0xe9b5dba5)) - 0.5) * 2 * jitterMax;
          const jV = (croftUnit(croftHash(seed, 2, 0xe9b5dba5)) - 0.5) * 2 * jitterMax;
          const u = cu * spacingU + halfShift + jU;
          const v = rv * spacingV + jV;
          const wx = u * cosH - v * sinH;
          const wz = u * sinH + v * cosH;
          if (!croftInsidePolygon(fig, wx, wz) || croftMinEdgeDistSq(fig, wx, wz) < oliveEdgeSq) continue;
          if (clearedWoodAt(fig, wx, wz) || !validGround(wx, wz)) continue;
          const treeHeading = croftUnit(croftHash(seed, 3, 0x3956c25b)) * Math.PI * 2;
          const scale = 0.84 + 0.32 * croftUnit(croftHash(seed, 4, 0x59f111f1));
          points.push({ x: wx, z: wz, species: 'olive', heading: treeHeading, scale, seed, parcelId });
        }
      }
    }
  }
  return points;
}

// Shared WGSL croft partition (bit-exact with croftSubplotAt above) included by js/board-stamp.js.
export const CROFT_SUBPLOT_WGSL = /* wgsl */`
const CROFT_CELL_W: f32 = ${CROFT_CELL_W.toFixed(1)};
const CROFT_CELL_L: f32 = ${CROFT_CELL_L.toFixed(1)};
const CROFT_PATH_HALF: f32 = ${CROFT_PATH_HALF.toFixed(2)};
const CROFT_KIND_APPLE: u32 = ${CROFT_SUBPLOT.ORCHARD_APPLE}u;
const CROFT_KIND_FIG: u32 = ${CROFT_SUBPLOT.ORCHARD_FIG}u;
const CROFT_KIND_BEDS: u32 = ${CROFT_SUBPLOT.KITCHEN_BEDS}u;
const CROFT_KIND_PADDOCK: u32 = ${CROFT_SUBPLOT.PADDOCK}u;
const CROFT_KIND_VINE: u32 = ${CROFT_SUBPLOT.VINE_CLOSE}u;
const CROFT_KIND_OLIVE: u32 = ${CROFT_SUBPLOT.OLIVE_CLOSE}u;

struct CroftSubplot {
  kind: u32,
  seed: u32,
  subI: i32,
  subJ: i32,
  localU: f32,
  localV: f32,
  pathDist: f32,
};

fn croftHash(a: u32, b: u32, c: u32) -> u32 {
  var h = (a * 0x27d4eb2du) ^ (b * 0x165667b1u) ^ (c * 0x9e3779b9u);
  h = (h ^ (h >> 15u)) * 0x2c1b3c6du;
  h = (h ^ (h >> 12u)) * 0x297a2d39u;
  return h ^ (h >> 15u);
}

fn croftUnit(h: u32) -> f32 {
  return f32(h >> 8u) * (1.0 / 16777216.0);
}

fn croftRowStagger(parcelId: u32, subJ: i32) -> f32 {
  let h = croftHash(parcelId, bitcast<u32>(subJ), 0x6a09e667u);
  let odd = select(0.0, 0.5, (bitcast<u32>(subJ) & 1u) != 0u);
  return (odd + (croftUnit(h) - 0.5) * 0.36) * CROFT_CELL_L;
}

fn croftSubplotEval(parcelId: u32, lieCS: vec2f, world: vec2f, tropical: bool) -> CroftSubplot {
  let u = dot(world, lieCS);
  let v = dot(world, vec2f(-lieCS.y, lieCS.x));
  let subJ = i32(floor(v / CROFT_CELL_W));
  let staggerU = croftRowStagger(parcelId, subJ);
  let uShifted = u - staggerU;
  let subI = i32(floor(uShifted / CROFT_CELL_L));
  let localU = uShifted - f32(subI) * CROFT_CELL_L;
  let localV = v - f32(subJ) * CROFT_CELL_W;
  let pathDist = min(min(localU, CROFT_CELL_L - localU), min(localV, CROFT_CELL_W - localV));
  let seed = croftHash(parcelId ^ 0xbb67ae85u, bitcast<u32>(subI), bitcast<u32>(subJ));
  let r = croftUnit(seed);
  var kind = CROFT_KIND_OLIVE;
  if (tropical) {
    kind = select(CROFT_KIND_PADDOCK, CROFT_KIND_BEDS, r >= ${CROFT_SHARE_FIG.toFixed(2)} && r < ${CROFT_SHARE_BEDS.toFixed(2)});
  } else if (r < ${CROFT_SHARE_APPLE.toFixed(2)}) {
    kind = CROFT_KIND_APPLE;
  } else if (r < ${CROFT_SHARE_FIG.toFixed(2)}) {
    kind = CROFT_KIND_FIG;
  } else if (r < ${CROFT_SHARE_BEDS.toFixed(2)}) {
    kind = CROFT_KIND_BEDS;
  } else if (r < ${CROFT_SHARE_PADDOCK.toFixed(2)}) {
    kind = CROFT_KIND_PADDOCK;
  } else if (r < ${CROFT_SHARE_VINE.toFixed(2)}) {
    kind = CROFT_KIND_VINE;
  }
  return CroftSubplot(kind, seed, subI, subJ, localU, localV, pathDist);
}
`;
