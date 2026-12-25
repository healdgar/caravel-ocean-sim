// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// A coast as Castle and Commons' model founded it (its board: js/board-model.js), stood up in this game. The board
// says only what stands where. Everything that stands is this game's own: each building a type written in Cairn
// (js/old-world-buildings.js), so it is drawn, lit, struck and broken as every other; walls, towers and gates by
// the same masons as the city generator's (js/old-world-city.js); woodland handed to the forest; water left as the
// game has it. Ground keeps the look of its geography: what the board adds to it is drawn by the GPU
// (js/board-stamp.js) from the compact tables made here once.
import { CITY_BLOCK_FLOATS, CITY_GROUND, CITY_ROOF, CITY_TREES, CITY_WALL, cityFootprintsOverlap, cityMasonry, footprint, local, makeHash, mulberry, rectDist, segDist, segRectDist } from './old-world-city.js';
import { CITY_ARTILLERY_TOWER, CITY_BASTION, CITY_BATTERY, CITY_BUILDING_TYPES, CITY_CORNER_BASTION, CITY_CHURCH, CITY_CURTAIN, CITY_GATE, CITY_HALL, CITY_HOUSE_STOREYS, CITY_KEEP, CITY_PAINT, CITY_PENTICE, CITY_STOREY_M, CITY_THATCH_ROOF, CITY_TOWER, CITY_TYPE, CITY_TYPED_FLOATS, CITY_TYPED_ROOF, CITY_TYPES_WATERSIDE, cityBatteryGuns, cityCornerBastionPlan, cityCornerBastionType, cityGunType, cityHouseType, citySignPictureType, cityFamilyOf, cityVariant } from './old-world-buildings.js';
import { signPictureOf } from './sign-pictures.js';
import { WORKS_BRIDGE, WORKS_WHEEL } from './old-world-works.js';
import { NATIVE_PALISADE } from './native-works.js';
import { FORT_RECORDS } from './fort-records.js';
import { layBoardWaterfront } from './board-waterfront.js';
import { regionalTideEnvelope } from './tides.js';
import { layPlaceLandmarks } from './place-landmarks.js';
import { ANIMAL_TYPE } from './animal-continuum.js';
import { buildWildlifeFromBoard } from './wildlife-ecology.js';

const FORT_RECORD_BY_NAME = new Map();
for (const entry of Object.values(FORT_RECORDS)) {
  for (const rec of entry.forts ?? []) if (!FORT_RECORD_BY_NAME.has(rec.name)) FORT_RECORD_BY_NAME.set(rec.name, rec);
}

// The board's furlongs are drawn into a square of cells this many to a side, each cell holding the furlong it
// lies in (plus one; none is 0). The same square answers the land's questions here and is the GPU's to stamp from.
export const BOARD_INDEX_SIZE = 1024;
// What the model calls a furlong's holding (LK) and standing (LS), as its program has them.
const BOARD_HELD = Object.freeze({ NONE: 0, FIELD: 1, HUFE: 2, MEADOW: 3, GARDEN: 4, VINE: 5, DEMESNE: 6, CLOSE: 7 });
const BOARD_STANDS = Object.freeze({ WILD: 0, WOOD: 1, TILLED: 2, PASTURE: 3, SCRUB: 4, BURNT: 5 });
// The chance a furlong of each land use (OLD_WORLD_LAND) is bounded by a line of trees.
const BOARD_HEDGED_SHARE = [0, 0.6, 0.3, 0.3, 0.25, 0.25, 0.22, 0, 0, 0];
// What hangs on a trade's front, by the model's own rule (its STREETFRONT): a pentice over the open shop (`true`, a
// cloth of the house's own colour), a sign board on its bracket, the ale-stake's bush. A burgher's house in the
// market quarter is a shop.
export const BOARD_STREETFRONT = Object.freeze({
  shop: { awn: true, sign: CITY_PAINT.BLUE }, bakery: { awn: CITY_PAINT.BROWN, sign: CITY_PAINT.GOLD }, tavern: { sign: CITY_PAINT.GREEN, bush: true }, inn: { sign: CITY_PAINT.RED, bush: true, awn: CITY_PAINT.BROWN },
  smithy: { awn: CITY_PAINT.DARK, sign: CITY_PAINT.DARK }, tannery: { awn: CITY_PAINT.BROWN }, warehouse: { sign: CITY_PAINT.BROWN }, bath: { sign: CITY_PAINT.BLUE, awn: CITY_PAINT.BROWN }, hospital: { sign: CITY_PAINT.LINEN },
  dyer: { awn: true }, toll: { sign: CITY_PAINT.RED }, guildhall: { sign: CITY_PAINT.GOLD, awn: CITY_PAINT.BLUE },
});
// A sign's picture is laid in the tincture its name gives it (js/sign-pictures.js), as this paint; and, as a sign is
// blazoned, metal (leaf, or-ochre, argent-white) lies on colour or colour on metal: where the trade's own field would
// put one on the other, the field is changed for one of the other kind.
const BOARD_TINCTURE_PAINT = Object.freeze({
  gold: CITY_PAINT.GILT, silver: CITY_PAINT.SILVER, bronze: CITY_PAINT.BRONZE, yellow: CITY_PAINT.GOLD, white: CITY_PAINT.LINEN, linen: CITY_PAINT.LINEN,
  red: CITY_PAINT.RED, blue: CITY_PAINT.BLUE, green: CITY_PAINT.GREEN, black: CITY_PAINT.DARK, brown: CITY_PAINT.BROWN,
});
const BOARD_SIGN_METALS = Object.freeze([CITY_PAINT.GOLD, CITY_PAINT.LINEN]), BOARD_SIGN_COLOURS = Object.freeze([CITY_PAINT.RED, CITY_PAINT.BLUE, CITY_PAINT.GREEN, CITY_PAINT.DARK]);
const boardSignMetal = (paint) => paint === CITY_PAINT.GOLD || paint === CITY_PAINT.LINEN || paint >= CITY_PAINT.GILT;
/** A sign's field and picture paints: `field` its trade's own, `tincture` its picture's, `pick` in [0, 1) to choose a field anew. */
export function boardSignPaints(field, tincture, pick) {
  const ink = BOARD_TINCTURE_PAINT[tincture] ?? CITY_PAINT.GILT;
  if (boardSignMetal(ink) !== boardSignMetal(field)) return { field, ink };
  const among = boardSignMetal(ink) ? BOARD_SIGN_COLOURS : BOARD_SIGN_METALS;
  return { field: among[Math.min(among.length - 1, Math.floor(pick * among.length))], ink };
}
const BOARD_CLOTHS = [CITY_PAINT.RED, CITY_PAINT.BLUE, CITY_PAINT.GOLD, CITY_PAINT.GREEN, CITY_PAINT.BROWN], BOARD_STALL_CLOTHS = [CITY_PAINT.RED, CITY_PAINT.BLUE, CITY_PAINT.GOLD, CITY_PAINT.GREEN, CITY_PAINT.LINEN];
// What each of the model's kinds of building is stood as, where it is neither house, church nor castle: its type;
// the roof, wall and rise of the plain block that stands in for it far off; whether its ridge lies along the street;
// and whether a trade's sign may hang on its front.
export const BOARD_WORKS = Object.freeze({
  windmill: ['WINDMILL', CITY_ROOF.PYRAMID, 12, 1.8, false, false], mill: ['WATERMILL', CITY_ROOF.GABLE, 12, 2.2, true, false], granary: ['GRANARY', CITY_ROOF.PYRAMID, 10, 2.3, false, false],
  shed: ['SHED', CITY_ROOF.GABLE, 10, 0.95, true, false], grange: ['BARN', CITY_ROOF.GABLE, 12, 3.1, true, true], warehouse: ['BARN', CITY_ROOF.GABLE, 12, 3.1, true, true],
  dovecote: ['DOVECOTE', CITY_ROOF.PYRAMID, 12, 1.6, false, false], toll: ['TOLL', CITY_ROOF.GABLE, 11, 1.6, true, true], cot: ['COT', CITY_ROOF.GABLE, 12, 2, true, false],
  winepress: ['WINEPRESS', CITY_ROOF.GABLE, 11, 2, true, false], tannery: ['VATS', CITY_ROOF.GABLE, 10, 1.1, true, false], dyer: ['VATS', CITY_ROOF.GABLE, 10, 1.1, true, false],
  chapter: ['STONE_HALL', CITY_ROOF.GABLE, 11, 3.2, true, true], refectory: ['STONE_HALL', CITY_ROOF.GABLE, 11, 3.2, true, true], bath: ['STONE_HALL', CITY_ROOF.GABLE, 11, 3.2, true, true],
  hospital: ['STONE_HALL', CITY_ROOF.GABLE, 11, 3.2, true, true], guildhall: ['STONE_HALL', CITY_ROOF.GABLE, 11, 3.2, true, true],
  cloister: ['CLOISTER', CITY_ROOF.FLAT, 11, 0, false, false], court: ['COURT', CITY_ROOF.GABLE, 19, 1.5, true, false], wharf: ['WHARF', CITY_ROOF.FLAT, 10, 0, false, false], quarry: ['QUARRY', CITY_ROOF.FLAT, 11, 0, false, false],
  // The houses of the peoples of the Americas (js/native-works.js): far off, a vault is a gable and a dome or a cone a
  // pyramid, each roofed in straw (their seventh word), its walls of bark (17), mats and thatch (15) or cane (10).
  barkLonghouse: ['BARK_LONGHOUSE', CITY_ROOF.GABLE, 17, 3.7, true, false, true], wetu: ['WETU', CITY_ROOF.PYRAMID, 17, 2, false, false, true],
  arbourHouse: ['ARBOUR_HOUSE', CITY_ROOF.GABLE, 15, 3.6, true, false, true], bohio: ['BOHIO', CITY_ROOF.PYRAMID, 15, 5.2, false, false, true],
  caney: ['CANEY', CITY_ROOF.GABLE, 15, 5, true, false, true], maloca: ['MALOCA', CITY_ROOF.GABLE, 15, 3, true, false, true],
  chiefHouse: ['CHIEF_HOUSE', CITY_ROOF.GABLE, 17, 3.6, true, false, true], charnelHouse: ['CHARNEL_HOUSE', CITY_ROOF.GABLE, 15, 3.3, true, false, true],
  sweatLodge: ['SWEAT_LODGE', CITY_ROOF.PYRAMID, 17, 1.1, false, false, true],
});
// The model roofs its poorest building (its tier 0) in thatch across villages, suburbs and poorer town quarters alike:
// by the model's kind of house or trade-house, what it is stood as at tier 0, in the terms of BOARD_WORKS.
export const BOARD_THATCHED = Object.freeze({
  house: ['THATCH_HOUSE', CITY_ROOF.GABLE, CITY_WALL.HOUSE, 3.6, true, false],
  longhouse: ['THATCH_LONGHOUSE', CITY_ROOF.GABLE, CITY_WALL.HOUSE, 3.3, true, false],
  shop: ['THATCH_HOUSE', CITY_ROOF.GABLE, CITY_WALL.HOUSE, 3.6, true, true],
  bakery: ['THATCH_HOUSE', CITY_ROOF.GABLE, CITY_WALL.HOUSE, 3.6, true, true],
  tavern: ['THATCH_HOUSE', CITY_ROOF.GABLE, CITY_WALL.HOUSE, 3.6, true, true],
});
// Where a road of the model crosses one of its rivers: the middle of the crossing, the way the road runs there, and
// the water's width along the road. The model keeps no list of these (its own page finds them as it draws its
// roads), so they are found here from its record of both. `roads` are {points: [x, z, …]}, `rivers` {points: [x, z,
// half-width, …]}; a second road at a crossing uses the bridge already there.
export const BOARD_ROAD_BRIDGE = Object.freeze({ width: 6, arch: 11, rise: 0.65 });

export function widenBoardRiverHalfWidth(rawHw, isCanal = false) {
  const h = Number.isFinite(rawHw) ? Math.max(0.75, rawHw) : 2.5;
  if (isCanal) return Math.max(6.0, h * 1.35);
  return h >= 1.5 ? Math.min(14.5, 4.4 + h * 2.15) : Math.max(2.8, h * 2.1);
}

export function widenBoardRivers(rawRivers) {
  if (!Array.isArray(rawRivers)) return [];
  return rawRivers.map((river) => {
    const src = river?.points;
    if (!src || src.length < 3) return river;
    const isCanal = Boolean(river.canal);
    const pts = new Array(src.length);
    for (let i = 0; i + 2 < src.length; i += 3) {
      pts[i] = src[i];
      pts[i + 1] = src[i + 1];
      pts[i + 2] = widenBoardRiverHalfWidth(src[i + 2], isCanal);
    }
    return { ...river, points: pts };
  });
}
function roadDirectionAt(P, segIdx, t, win = 14) {
  const ax = P[segIdx], az = P[segIdx + 1], bx = P[segIdx + 2], bz = P[segIdx + 3];
  const cx = ax + (bx - ax) * t, cz = az + (bz - az) * t;
  let backX = ax, backZ = az, rem = win, px = cx, pz = cz, k = segIdx;
  while (k >= 0 && rem > 1e-6) {
    const qx = P[k], qz = P[k + 1], d = Math.hypot(px - qx, pz - qz);
    if (d >= rem) {
      const f = rem / d;
      backX = px + (qx - px) * f; backZ = pz + (qz - pz) * f;
      rem = 0; break;
    }
    rem -= d; px = qx; pz = qz; k -= 2;
    backX = px; backZ = pz;
  }
  let fwdX = bx, fwdZ = bz;
  rem = win; px = cx; pz = cz; k = segIdx + 2;
  while (k + 1 < P.length && rem > 1e-6) {
    const qx = P[k], qz = P[k + 1], d = Math.hypot(qx - px, qz - pz);
    if (d >= rem) {
      const f = rem / d;
      fwdX = px + (qx - px) * f; fwdZ = pz + (qz - pz) * f;
      rem = 0; break;
    }
    rem -= d; px = qx; pz = qz; k += 2;
    fwdX = px; fwdZ = pz;
  }
  const dx = fwdX - backX, dz = fwdZ - backZ, L = Math.hypot(dx, dz);
  if (L > 1e-4) return [dx / L, dz / L];
  const segL = Math.hypot(bx - ax, bz - az);
  return segL > 1e-6 ? [(bx - ax) / segL, (bz - az) / segL] : [1, 0];
}
function splitOutlierJumpsFlat(P) {
  const nPts = Math.floor((P?.length ?? 0) / 2);
  if (nPts < 6) return null;
  const lens = [];
  for (let i = 0; i + 3 < P.length; i += 2) lens.push(Math.hypot(P[i + 2] - P[i], P[i + 3] - P[i + 1]));
  const sorted = [...lens].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)] || 0;
  return med <= 16 ? Math.max(36, med * 3.5) : null;
}

export function boardRoadCrossings(roads, rivers, places = null) {
  const out = [];
  const candidates = [];
  for (const road of roads ?? []) {
    if (road?.points?.length >= 4) candidates.push({ points: road.points, stone: true, rank: 0 });
  }
  for (const place of places ?? []) {
    for (const st of place?.streets ?? []) {
      if (!st?.points || st.points.length < 4) continue;
      if (
        st.kind !== 'road' && st.kind !== 'mstreet' && st.kind !== 'street' &&
        st.kind !== 'grid' && st.kind !== 'quay' && st.kind !== 'wallst' &&
        st.kind !== 'lane' && st.kind !== 'alley'
      ) continue;
      const rank = st.kind === 'road' ? 1
        : (st.kind === 'mstreet' || st.kind === 'street') ? 2
        : (st.kind === 'grid' || st.kind === 'quay' || st.kind === 'wallst') ? 3
        : st.kind === 'lane' ? 4 : 5;
      const stone = st.kind === 'road' || st.kind === 'mstreet' || st.kind === 'street' || st.kind === 'grid' || st.kind === 'quay' || st.kind === 'wallst';
      candidates.push({ points: st.points, stone, rank });
    }
  }
  candidates.sort((a, b) => a.rank - b.rank);
  for (const river of rivers ?? []) {
    const R = river.points;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let j = 0; j + 2 < R.length; j += 3) { const pad = R[j + 2] + 1; x0 = Math.min(x0, R[j] - pad); x1 = Math.max(x1, R[j] + pad); z0 = Math.min(z0, R[j + 1] - pad); z1 = Math.max(z1, R[j + 1] + pad); }
    for (const road of candidates) {
      const P = road.points;
      const jumpLim = splitOutlierJumpsFlat(P);
      for (let i = 0; i + 3 < P.length; i += 2) {
        const ax = P[i], az = P[i + 1], bx = P[i + 2], bz = P[i + 3];
        if (jumpLim !== null && Math.hypot(bx - ax, bz - az) > jumpLim) continue;
        if (Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1 || Math.max(az, bz) < z0 || Math.min(az, bz) > z1) continue;
        for (let j = 0; j + 5 < R.length; j += 3) {
          const cx = R[j], cz = R[j + 1], dx = R[j + 3], dz = R[j + 4], den = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx);
          if (Math.abs(den) < 1e-9) continue;
          const t = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / den, u = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / den;
          if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
          const x = ax + (bx - ax) * t, z = az + (bz - az) * t;
          if (out.some((o) => Math.hypot(o.x - x, o.z - z) < 14)) continue;
          // Align along the smoothed ±14 m road tangent and guard extreme grazing angles so bridges seat bank-to-bank cleanly.
          const [ux, uz] = roadDirectionAt(P, i, t, 14);
          const riverLen = Math.hypot(dx - cx, dz - cz);
          const sine = riverLen > 1e-6 ? Math.abs(ux * (dz - cz) - uz * (dx - cx)) / riverLen : 1;
          const half = R[j + 2] + (R[j + 5] - R[j + 2]) * u;
          out.push({ x, z, ux, uz, span: 2 * half / Math.max(0.42, sine), stone: road.stone });
        }
      }
    }
  }
  return out;
}
// The model's kind of a stretch of wall where a cliff is itself the wall.
const BOARD_WALL_CLIFF = 1;
// A wharf's deck stands this far above the sea at the least.
const BOARD_WHARF_M = 1.2;

/**
 * Chain adjacent waterfront wharf lots continuously along the local shoreline contour (`∇inland` tangent),
 * snapping endpoints corner-to-corner and unifying deck elevations without staggered gaps.
 */
export function alignWaterfrontWharves(wharfItems, { inlandAt, heightAt = null, minDeckY = BOARD_WHARF_M } = {}) {
  const result = new Map();
  if (!Array.isArray(wharfItems) || wharfItems.length === 0 || typeof inlandAt !== 'function') return result;

  const shoreBasis = (px, pz, fallbackRot = 0) => {
    const e = 8;
    let gx = (inlandAt(px + e, pz) - inlandAt(px - e, pz)) / (2 * e);
    let gz = (inlandAt(px, pz + e) - inlandAt(px, pz - e)) / (2 * e);
    let gl = Math.hypot(gx, gz);
    if (gl < 1e-3 && typeof heightAt === 'function') {
      gx = (heightAt(px + e, pz) - heightAt(px - e, pz)) / (2 * e);
      gz = (heightAt(px, pz + e) - heightAt(px, pz - e)) / (2 * e);
      gl = Math.hypot(gx, gz);
    }
    const wx = gl > 1e-4 ? -gx / gl : Math.sin(fallbackRot);
    const wz = gl > 1e-4 ? -gz / gl : Math.cos(fallbackRot);
    return { wx, wz, tx: -wz, tz: wx, gl };
  };

  const nodes = wharfItems.map((item, idx) => {
    const id = item.index ?? idx;
    const b = shoreBasis(item.x, item.z, item.rot ?? 0);
    return {
      id,
      place: item.place ?? 0,
      x: item.x,
      z: item.z,
      rot: item.rot ?? 0,
      w: Number.isFinite(item.w) ? item.w : 7,
      d: Number.isFinite(item.d) ? item.d : 30,
      inland: inlandAt(item.x, item.z),
      ...b,
    };
  });

  // Connected components of adjacent wharves along the same shoreline contour (<= 52 m, aligned waterward normal).
  const visited = new Uint8Array(nodes.length);
  for (let s = 0; s < nodes.length; s++) {
    if (visited[s]) continue;
    const cluster = [];
    const queue = [s];
    visited[s] = 1;
    while (queue.length > 0) {
      const u = queue.pop();
      cluster.push(nodes[u]);
      for (let v = 0; v < nodes.length; v++) {
        if (visited[v] || nodes[v].place !== nodes[u].place) continue;
        if (Math.hypot(nodes[v].x - nodes[u].x, nodes[v].z - nodes[u].z) > 52) continue;
        if (nodes[u].wx * nodes[v].wx + nodes[u].wz * nodes[v].wz <= 0.35) continue;
        visited[v] = 1;
        queue.push(v);
      }
    }

    if (cluster.length === 1) {
      const u = cluster[0];
      const rx = Math.sin(u.rot), rz = Math.cos(u.rot);
      const alongDot = rx * u.tx + rz * u.tz;
      const waterDot = rx * u.wx + rz * u.wz;
      let yaw;
      if (Math.abs(alongDot) >= Math.abs(waterDot)) {
        const sgn = alongDot >= 0 ? 1 : -1;
        yaw = Math.atan2(u.tx * sgn, u.tz * sgn);
      } else {
        const sgn = waterDot >= -0.25 ? 1 : -1;
        yaw = Math.atan2(u.wx * sgn, u.wz * sgn);
      }
      const w = Math.max(5.65, Math.min(9.4, u.w));
      const d = Math.max(24.2, Math.min(40.2, u.d));
      const groundY = typeof heightAt === 'function' ? heightAt(u.x, u.z) : minDeckY;
      const floor = Math.max(minDeckY, Math.min(minDeckY + 1.8, groundY));
      result.set(u.id, { x: u.x, z: u.z, yaw, w, d, floor, chained: false });
      continue;
    }

    // Multi-wharf waterfront run: sort along shoreline contour tangent and chain joints corner-to-corner.
    let mwx = 0, mwz = 0, cx = 0, cz = 0;
    for (const u of cluster) { mwx += u.wx; mwz += u.wz; cx += u.x; cz += u.z; }
    cx /= cluster.length; cz /= cluster.length;
    const ml = Math.hypot(mwx, mwz) || 1;
    mwx /= ml; mwz /= ml;
    const mtx = -mwz, mtz = mwx;
    cluster.sort((a, b) => ((a.x - cx) * mtx + (a.z - cz) * mtz) - ((b.x - cx) * mtx + (b.z - cz) * mtz));

    const sortedInlands = cluster.map((u) => u.inland).sort((a, b) => a - b);
    const targetInland = sortedInlands[Math.floor(sortedInlands.length / 2)];
    const m = cluster.length;
    const segLens = new Float64Array(m);
    for (let i = 0; i < m; i++) {
      let rawSpan;
      if (i === 0) rawSpan = Math.hypot(cluster[1].x - cluster[0].x, cluster[1].z - cluster[0].z);
      else if (i === m - 1) rawSpan = Math.hypot(cluster[m - 1].x - cluster[m - 2].x, cluster[m - 1].z - cluster[m - 2].z);
      else rawSpan = 0.5 * Math.hypot(cluster[i + 1].x - cluster[i - 1].x, cluster[i + 1].z - cluster[i - 1].z);
      const baseLen = rawSpan >= 14 ? rawSpan : (cluster[i].d || 30);
      segLens[i] = Math.max(24.2, Math.min(40.0, baseLen));
    }

    const nudgeToContour = (px, pz, refTx, refTz) => {
      const b = shoreBasis(px, pz);
      if (b.gl < 1e-4) return { x: px, z: pz, tx: refTx, tz: refTz };
      const orient = (b.tx * refTx + b.tz * refTz) >= 0 ? 1 : -1;
      const err = Math.max(-5.5, Math.min(5.5, inlandAt(px, pz) - targetInland));
      return {
        x: px + b.wx * err * 0.72,
        z: pz + b.wz * err * 0.72,
        tx: b.tx * orient,
        tz: b.tz * orient,
      };
    };

    const mid = Math.floor(m / 2);
    const anchor = nudgeToContour(cluster[mid].x, cluster[mid].z, mtx, mtz);
    const joints = new Array(m + 1);
    const jMid0 = nudgeToContour(anchor.x - 0.5 * segLens[mid] * anchor.tx, anchor.z - 0.5 * segLens[mid] * anchor.tz, anchor.tx, anchor.tz);
    joints[mid] = [jMid0.x, jMid0.z];
    let fwdTx = jMid0.tx, fwdTz = jMid0.tz;
    for (let i = mid; i < m; i++) {
      const j0 = joints[i], L = segLens[i];
      const probe = shoreBasis(j0[0] + 0.5 * L * fwdTx, j0[1] + 0.5 * L * fwdTz);
      if (probe.gl > 1e-4) {
        const sgn = (probe.tx * fwdTx + probe.tz * fwdTz) >= 0 ? 1 : -1;
        fwdTx = probe.tx * sgn; fwdTz = probe.tz * sgn;
      }
      const cand = nudgeToContour(j0[0] + L * fwdTx, j0[1] + L * fwdTz, fwdTx, fwdTz);
      const dx = cand.x - j0[0], dz = cand.z - j0[1], dL = Math.hypot(dx, dz) || L;
      const clampedL = Math.max(24.2, Math.min(40.0, dL));
      joints[i + 1] = [j0[0] + (dx / dL) * clampedL, j0[1] + (dz / dL) * clampedL];
      fwdTx = cand.tx; fwdTz = cand.tz;
    }
    let backTx = jMid0.tx, backTz = jMid0.tz;
    for (let i = mid - 1; i >= 0; i--) {
      const j1 = joints[i + 1], L = segLens[i];
      const probe = shoreBasis(j1[0] - 0.5 * L * backTx, j1[1] - 0.5 * L * backTz);
      if (probe.gl > 1e-4) {
        const sgn = (probe.tx * backTx + probe.tz * backTz) >= 0 ? 1 : -1;
        backTx = probe.tx * sgn; backTz = probe.tz * sgn;
      }
      const cand = nudgeToContour(j1[0] - L * backTx, j1[1] - L * backTz, backTx, backTz);
      const dx = j1[0] - cand.x, dz = j1[1] - cand.z, dL = Math.hypot(dx, dz) || L;
      const clampedL = Math.max(24.2, Math.min(40.0, dL));
      joints[i] = [j1[0] - (dx / dL) * clampedL, j1[1] - (dz / dL) * clampedL];
      backTx = cand.tx; backTz = cand.tz;
    }

    // Unified deck height across the continuous waterfront wharf run so adjacent boards meet level.
    const bankSamples = [];
    for (let i = 0; i < m; i++) {
      const mx = 0.5 * (joints[i][0] + joints[i + 1][0]), mz = 0.5 * (joints[i][1] + joints[i + 1][1]);
      if (typeof heightAt === 'function') bankSamples.push(heightAt(mx, mz));
    }
    bankSamples.sort((a, b) => a - b);
    const medBankY = bankSamples.length ? bankSamples[Math.floor(bankSamples.length / 2)] : minDeckY;
    const unifiedFloor = Math.max(minDeckY, Math.min(minDeckY + 1.6, medBankY));

    const segDirs = [];
    for (let i = 0; i < m; i++) {
      const dx = joints[i + 1][0] - joints[i][0], dz = joints[i + 1][1] - joints[i][1], L = Math.hypot(dx, dz) || 1;
      segDirs.push([dx / L, dz / L, L]);
    }
    for (let i = 0; i < m; i++) {
      const u = cluster[i];
      const [ux, uz, chordL] = segDirs[i];
      const w = Math.max(5.65, Math.min(9.4, u.w));
      const bendA = i > 0 ? Math.acos(Math.max(-1, Math.min(1, segDirs[i - 1][0] * ux + segDirs[i - 1][1] * uz))) : 0;
      const bendB = i + 1 < m ? Math.acos(Math.max(-1, Math.min(1, ux * segDirs[i + 1][0] + uz * segDirs[i + 1][1]))) : 0;
      const miterPad = 0.5 * w * (Math.tan(0.5 * Math.min(0.35, bendA)) + Math.tan(0.5 * Math.min(0.35, bendB)));
      const d = Math.max(24.2, Math.min(40.35, chordL + miterPad));
      const mx = 0.5 * (joints[i][0] + joints[i + 1][0]);
      const mz = 0.5 * (joints[i][1] + joints[i + 1][1]);
      result.set(u.id, {
        x: mx,
        z: mz,
        yaw: Math.atan2(ux, uz),
        w,
        d,
        floor: unifiedFloor,
        jointStart: joints[i],
        jointEnd: joints[i + 1],
        chained: true,
      });
    }
  }
  return result;
}
// How high on a front its pentice is fixed, and the bracket its sign hangs from; a low house carries them lower.
const BOARD_PENTICE_M = 2.75, BOARD_SIGN_M = 3.7, BOARD_STAKE_M = 3.4;
// A stone curtain stands CITY_CURTAIN.height; a palisade this high.
const BOARD_PALISADE_M = 5.5;
// How paved the trodden ways of a place built of earth and timber are (a country road is 0.48, trodden earth lanes 0.22).
const BOARD_EARTH_PAVED = 0.22;
// Regional vernacular architectural style for global ports (leaves Iberia, Northern Europe, and Americas colonial
// towns on `'european'` so existing Lisbon/Seville/New World boards remain bit-identical).
export function regionalArchitectureStyleFor(portId = null, region = null) {
  const id = String(portId ?? region?.id ?? '').toLowerCase();
  if (/istanbul|algiers|alexandria|tunis|hormuz|kilwa|mombasa|sofala|zanzibar|goree/.test(id)) return 'islamic';
  if (/venice|venezia/.test(id)) return 'venetian';
  if (/nagasaki/.test(id)) return 'east-asian';
  if (/goa|calicut|malacca|macau|elmina/.test(id)) return 'monsoon';
  const lat = Number(region?.latitude), lon = Number(region?.longitude);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    if (lat >= 28 && lat <= 42 && lon >= 122 && lon <= 146) return 'east-asian';
    if (lat >= -10 && lat <= 25 && lon >= 66 && lon <= 122) return 'monsoon';
    if (lat >= -18 && lat <= 42 && lon >= 26 && lon <= 65) return 'islamic';
    if (lat >= 30 && lat <= 37.2 && lon >= -6 && lon <= 26) return 'islamic';
    if (lat >= 43 && lat <= 46.5 && lon >= 11.5 && lon <= 15) return 'venetian';
  }
  return 'european';
}

const BOARD_HOUSE_TINTS = [0, 0, 0, 0, 0, 0, 1, 1, 2, 3, 4];
const BOARD_DRY_M = 1.0;

function boardHashUnit(a, b) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

// Fill a closed figure of [x, z, x, z...] cells into the index square with a value.
function fillBoardFigure(index, size, points, value) {
  const n = points.length / 2;
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < n; k++) { lo = Math.min(lo, points[k * 2 + 1]); hi = Math.max(hi, points[k * 2 + 1]); }
  const crossings = [];
  for (let j = Math.max(0, Math.floor(lo)); j <= Math.min(size - 1, Math.floor(hi)); j++) {
    const y = j + 0.5;
    crossings.length = 0;
    for (let k = 0; k < n; k++) {
      const ax = points[k * 2], ay = points[k * 2 + 1], bx = points[((k + 1) % n) * 2], by = points[((k + 1) % n) * 2 + 1];
      if ((ay <= y) !== (by <= y)) crossings.push(ax + (bx - ax) * (y - ay) / (by - ay));
    }
    crossings.sort((a, b) => a - b);
    for (let c = 0; c + 1 < crossings.length; c += 2) {
      for (let i = Math.max(0, Math.round(crossings[c])); i < Math.min(size, Math.round(crossings[c + 1])); i++) index[j * size + i] = value;
    }
  }
}

/**
 * Stand a board up on its ground. `baked` is a board with what it was founded for (assets/boards/*.json); `region`
 * the ground's square; `grid` its lattice ({n, step, x0, z0}); `heightAt` its heights; `port` the port already
 * placed there, whose own buildings and streets the board gives way to. `LAND` is OLD_WORLD_LAND, `fieldAt` and
 * `distanceTo` the lattice's own readers (js/old-world.js).
 */
export function buildHerdsFromBoardPlaces({
  places, fields, uses, town, grid, ox, oz, heightAt, edgeOf, inside, nearPad, streetEdge, LAND, fieldAt, herdsByPlace = null, inlandWaterAt = null, indigenousOnly = false,
}) {
  const isWetInland = (wx, wz, wy) => {
    if (!inlandWaterAt) return false;
    const iw = inlandWaterAt(wx, wz);
    return Boolean(iw && (!Number.isFinite(iw.wy) || wy < iw.wy + 0.35));
  };
  const pastureByPlace = Array.from({ length: places.length }, () => []);
  const stubbleByPlace = Array.from({ length: places.length }, () => []);
  const woodByPlace = Array.from({ length: places.length }, () => []);
  const wildPastures = [];
  fields.forEach((field, id) => {
    const fx = ox + field.x, fz = oz + field.z;
    const fy = heightAt(fx, fz);
    if (!inside(fx, fz, 28) || fy < 1.35 || isWetInland(fx, fz, fy)) return;
    if (fieldAt(town.urban, grid, fx, fz) > 0.2 || fieldAt(town.inland, grid, fx, fz) < 6) return;
    const clearEdge = edgeOf(id, fx, fz);
    if (clearEdge < 7) return;
    const rec = { id, x: fx, z: fz, r: Math.min(28, Math.max(5.5, clearEdge - 2.5)), heading: field.heading || 0 };
    const useKind = uses[id]?.kind;
    if (field.place >= 0 && field.place < places.length) {
      if (useKind === LAND.PASTURE) pastureByPlace[field.place].push(rec);
      else if (useKind === LAND.FALLOW || useKind === LAND.OLIVES || useKind === LAND.CORN) stubbleByPlace[field.place].push(rec);
      else if (useKind === LAND.WOOD || useKind === LAND.SCRUB) woodByPlace[field.place].push(rec);
    } else if (useKind === LAND.PASTURE || useKind === LAND.SCRUB) {
      wildPastures.push(rec);
    }
  });

  const herdCountsFor = (pi) => {
    if (Array.isArray(herdsByPlace)) {
      const match = herdsByPlace.find((e) => e && e.si === pi) || herdsByPlace[pi] || null;
      if (match) return match;
    }
    return places[pi]?.herds || null;
  };

  let totalRawHerds = 0;
  for (let pi = 0; pi < places.length; pi++) {
    const h = herdCountsFor(pi);
    if (h) totalRawHerds += (h.sheep || 0) + (h.cattle || 0) + (h.swine || 0) + (h.horses || 0);
  }
  const MAX_HERD_HEAD = 1080;
  const herdScale = totalRawHerds > MAX_HERD_HEAD ? MAX_HERD_HEAD / totalRawHerds : 1;
  const herdFloats = [];
  const speciesScale = [[0.90, 0.22], [0.92, 0.18], [0.88, 0.24], [0.94, 0.14]];

  const placeFlock = (pool, fallbackPool, countWanted, species, seedSalt, useCount) => {
    const list = pool.length ? pool : fallbackPool;
    if (!list.length || countWanted <= 0) return;
    const flockSize = species === 0 ? 12 : species === 2 ? 9 : 7;
    let left = countWanted, fIdx = 0;
    while (left > 0 && herdFloats.length < MAX_HERD_HEAD * 8) {
      const take = Math.min(left, flockSize);
      left -= take;
      // Round-robin across distinct parcels (least-used first, deterministic order) — zero replacement collisions.
      let pick = list[0];
      let bestUse = useCount.get(pick.id) || 0;
      for (let li = 1; li < list.length && bestUse > 0; li++) {
        const cand = list[li];
        const u = useCount.get(cand.id) || 0;
        if (u < bestUse) {
          bestUse = u;
          pick = cand;
        }
      }
      useCount.set(pick.id, bestUse + 1);
      fIdx++;
      const flockYaw = (pick.heading || 0) + (boardHashUnit(seedSalt + fIdx, 41) - 0.5) * 1.2;
      const shareShift = bestUse > 0 ? Math.min(pick.r * 0.34, 6.5) : 0;
      const shareAng = bestUse * 2.39996 + species * 0.7;
      const cx = pick.x + Math.cos(shareAng) * shareShift;
      const cz = pick.z + Math.sin(shareAng) * shareShift;
      const spreadR = Math.max(3.5, pick.r * (bestUse > 0 ? 0.45 : 0.62));
      for (let m = 0; m < take; m++) {
        const hSeed = seedSalt * 131 + fIdx * 37 + m;
        const ang = boardHashUnit(hSeed, 3) * 2 * Math.PI;
        const rad = Math.sqrt(boardHashUnit(hSeed, 7)) * spreadR;
        const ax = cx + Math.cos(ang) * rad, az = cz + Math.sin(ang) * rad;
        const ay = heightAt(ax, az);
        if (!inside(ax, az, 16) || ay < 1.1 || nearPad(ax, az) || streetEdge(ax, az, 4) < 1.8 || isWetInland(ax, az, ay)) continue;
        const roamR = Math.max(2.2, Math.min(11.5, pick.r * 0.34));
        const phase = boardHashUnit(hSeed, 13) * 2 * Math.PI;
        const coatSeed = boardHashUnit(hSeed, 19);
        const [sBase, sSpan] = speciesScale[species];
        const sc = sBase + boardHashUnit(hSeed, 23) * sSpan;
        herdFloats.push(ax, az, roamR, phase, coatSeed, sc, species, flockYaw);
      }
    }
  };

  // Match Castle & Commons' grazing ecology (`game.js:10358`): closest pastures for horses & cattle,
  // broadest pastures + stubble for sheep, and mast-woods/scrub for swine.
  for (let pi = 0; pi < places.length; pi++) {
    const place = places[pi];
    const px = place?.x ?? ox, pz = place?.z ?? oz;
    const d2 = (r) => (r.x - px) * (r.x - px) + (r.z - pz) * (r.z - pz);
    const nearPast = [...pastureByPlace[pi]].sort((a, b) => d2(a) - d2(b) || a.id - b.id);
    const widePast = [...pastureByPlace[pi]].sort((a, b) => b.r - a.r || d2(a) - d2(b) || a.id - b.id);
    const nearStub = [...stubbleByPlace[pi]].sort((a, b) => d2(a) - d2(b) || a.id - b.id);
    const wideStub = [...stubbleByPlace[pi]].sort((a, b) => b.r - a.r || d2(a) - d2(b) || a.id - b.id);
    const nearWood = [...woodByPlace[pi]].sort((a, b) => d2(a) - d2(b) || a.id - b.id);
    const nearWild = [...wildPastures].sort((a, b) => d2(a) - d2(b) || a.id - b.id);
    const horsePool = nearPast.length ? [...nearPast, ...nearStub] : nearStub;
    const cattlePool = [...nearPast, ...nearStub];
    const sheepPool = [...widePast, ...wideStub];
    const swinePool = nearWood.length ? [...nearWood, ...nearPast] : nearPast;
    const useCount = new Map();

    if (totalRawHerds > 0) {
      const h = herdCountsFor(pi);
      if (!h) continue;
      const scaleCnt = (nHead) => nHead > 0 ? Math.max(Math.min(nHead, 4), Math.round(nHead * herdScale)) : 0;
      placeFlock(horsePool, nearWild, scaleCnt(h.horses || 0), 3, pi * 97 + 4, useCount);
      placeFlock(cattlePool, nearWild, scaleCnt(h.cattle || 0), 1, pi * 97 + 2, useCount);
      placeFlock(sheepPool, nearWild, scaleCnt(h.sheep || 0), 0, pi * 97 + 1, useCount);
      placeFlock(swinePool, nearWild, scaleCnt(h.swine || 0), 2, pi * 97 + 3, useCount);
    } else if (!indigenousOnly && !place?.earthen && !places.some((p) => p?.earthen)) {
      // Static pre-baked Day-0 JSON before boardLife wakes: modest starter flocks dealt round-robin across pastures
      // (strictly skipped for pre-contact Indigenous / earthen towns, which held no Old World cattle, sheep or swine).
      placeFlock(cattlePool, nearWild, Math.min(8, nearPast.length * 2), 1, pi * 97 + 2, useCount);
      placeFlock(sheepPool, nearWild, Math.min(18, nearPast.length * 3), 0, pi * 97 + 1, useCount);
      placeFlock(swinePool, nearWild, Math.min(6, nearWood.length * 2), 2, pi * 97 + 3, useCount);
    }
  }
  return herdFloats.length ? new Float32Array(herdFloats) : null;
}

// Authentic 1550-era urban street hierarchy: narrower main arteries (4.5-6 m), residential lanes (2.6-3.7 m),
// and tight medieval alleys/closes (1.5-2.3 m) instead of uniform wide modern boulevards.
export function historicalStreetHalfWidth(kind, rawHalf, isCap = false) {
  const h = Number.isFinite(rawHalf) && rawHalf > 0 ? rawHalf : 1.8;
  if (kind === 'mstreet') return Math.min(h, isCap ? 5.0 : 4.0);
  if (kind === 'road') return Math.min(h, isCap ? 2.85 : 2.65);
  if (kind === 'grid' || kind === 'street') return Math.min(h, isCap ? 2.35 : 2.15);
  if (kind === 'wallst') return Math.min(h, 2.25);
  if (kind === 'quay') return Math.min(h, 2.95);
  if (kind === 'alley') return Math.max(0.75, Math.min(h * 0.70, 1.05));
  if (kind === 'lane') return h >= 2.0 ? Math.max(1.30, Math.min(h * 0.62, 1.85)) : Math.max(0.85, Math.min(h * 0.74, 1.15));
  return Math.max(0.75, Math.min(h, 2.6));
}

export function layBoardCountry({ baked, region, grid, heights = null, heightAt, port, wet, LAND, fieldAt, distanceTo, skipRiverCutPolys = false }) {
  const started = typeof performance === 'object' ? performance.now() : 0;
  const board = baked.board, ox = region.x, oz = region.z, half = region.span / 2;
  const rivers = widenBoardRivers(board.rivers);
  const bounds = { x0: ox - half, z0: oz - half, x1: ox + half, z1: oz + half };
  const inside = (x, z, pad) => x > bounds.x0 + pad && x < bounds.x1 - pad && z > bounds.z0 + pad && z < bounds.z1 - pad;
  const rr = mulberry((Math.round(port.center.x * 7.3) * 73856093) ^ (Math.round(port.center.z * 5.1) * 19349663) ^ (board.seed | 0) ^ 0x2b0a4d17);
  const blocks = [], typed = [], typedTypes = [], typedBlocks = [], typedSlopes = [], typedRefs = [], gates = [], lots = [], churches = [];
  // How many of the types stood just after a building are fixed to it (its pentice, sign, ale-stake): they are
  // no targets of their own, and go when it is shot down.
  const attached = new Map();
  const solids = makeHash(32), placed = makeHash(16), riverSegs = makeHash(32), wallCurtains = makeHash(32), wallSolids = makeHash(32), fortSolids = makeHash(32);
  const builtWallSegments = [];
  const addWallSolid = (f) => { if (!f) return; const r = Math.hypot(f.w, f.d) * 0.5; wallSolids.add(f, f.x - r, f.z - r, f.x + r, f.z + r); };
  let fortSolidCount = 0;
  const addFortSolid = (f) => { if (!f) return; const r = Math.hypot(f.w, f.d) * 0.5; fortSolids.add(f, f.x - r, f.z - r, f.x + r, f.z + r); fortSolidCount++; };
  let segs = makeHash(24);
  const keep = (f, r = Math.hypot(f.w, f.d) / 2) => solids.add(f, f.x - r, f.z - r, f.x + r, f.z + r);
  const hitsRiverCorridor = (fp, pad = 0) => riverSegs.some(
    fp.x,
    fp.z,
    Math.hypot(fp.w, fp.d) * 0.5 + 16 + pad,
    (g) => segRectDist(fp, g.ax, g.az, g.bx, g.bz) < g.hw + pad
  );
  // Whether a river's own channel, and the metre of bank its bed is carved to, runs under a footprint: what stands
  // over it must let its water through (js/board-waterfront.js lays a quay there on arches).
  const channelUnder = (fp) => riverSegs.some(fp.x, fp.z, Math.hypot(fp.w, fp.d) * 0.5 + 16, (g) => segRectDist(fp, g.ax, g.az, g.bx, g.bz) < g.channel + 1);
  const { seatBlock, pushBlock, pushTyped, fit, sections, seatRun, slopeRun, fence: layFence, curtain, tower, bastion, gate } = cityMasonry({ heightAt, blocks, typed, typedTypes, typedBlocks, typedSlopes, gates, keep, rr });
  const taken = (f, gap) => solids.some(f.x, f.z, Math.hypot(f.w, f.d) / 2 + 34, (o) => cityFootprintsOverlap(f, o, gap));
  const overlapsPlaced = (f, gap = 0.45) => placed.some(f.x, f.z, Math.hypot(f.w, f.d) / 2 + 24, (o) => cityFootprintsOverlap(f, o, gap));
  const occupy = (f) => { const r = Math.hypot(f.w, f.d) / 2; placed.add(f, f.x - r, f.z - r, f.x + r, f.z + r); lots.push(f); };

  const places = board.places.map((p) => ({ ...p, x: ox + p.x, z: oz + p.z }));
  const seat = places[0];
  const dropped = { wet: 0, port: 0, steep: 0, edge: 0 };

  // Register every river channel corridor early so unbridged street paving can clip at riverbanks and plots/buildings stay dry.
  for (const river of rivers) {
    const pts = river?.points;
    if (!pts || pts.length < 6) continue;
    for (let k = 0; k + 5 < pts.length; k += 3) {
      const ax = ox + pts[k], az = oz + pts[k + 1], bx = ox + pts[k + 3], bz = oz + pts[k + 4];
      const channel = Math.max(0.75, (pts[k + 2] + pts[k + 5]) * 0.5), hw = Math.max(2.8, channel) + 2.8;
      const g = { ax, az, bx, bz, hw, channel, river: true };
      riverSegs.add(g, Math.min(ax, bx) - hw, Math.min(az, bz) - hw, Math.max(ax, bx) + hw, Math.max(az, bz) + hw);
    }
  }
  const measureRiverCrossingAt = (bx, bz, ux, uz) => {
    const lx = bx - ox, lz = bz - oz;
    let bestD = 32, best = null;
    for (const river of rivers) {
      const pts = river?.points;
      if (!pts || pts.length < 6) continue;
      for (let j = 0; j + 5 < pts.length; j += 3) {
        const cx = pts[j], cz = pts[j + 1], dx = pts[j + 3], dz = pts[j + 4];
        const rx = dx - cx, rz = dz - cz, l2 = rx * rx + rz * rz;
        const u = l2 > 1e-6 ? Math.max(0, Math.min(1, ((lx - cx) * rx + (lz - cz) * rz) / l2)) : 0;
        const px = cx + rx * u, pz = cz + rz * u, d = Math.hypot(lx - px, lz - pz);
        if (d < bestD) {
          bestD = d;
          const hw = pts[j + 2] + (pts[j + 5] - pts[j + 2]) * u;
          const rLen = Math.sqrt(l2) || 1;
          const sine = Math.abs(ux * rz - uz * rx) / rLen;
          const s0 = Math.floor(j / 3), s1 = s0 + 1;
          const lv0 = Number.isFinite(river.levels?.[s0]) ? river.levels[s0] : heightAt(ox + cx, oz + cz) - 0.55;
          const lv1 = Number.isFinite(river.levels?.[s1]) ? river.levels[s1] : heightAt(ox + dx, oz + dz) - 0.55;
          const wy = Math.max(0.05, lv0 + (lv1 - lv0) * u);
          best = { hw, span: (2 * hw) / Math.max(0.42, sine), wy };
        }
      }
    }
    return best;
  };
  const inBridgeStrip = (x, z, bx, bz, ux, uz, halfLen, halfW) => {
    const dx = x - bx, dz = z - bz;
    return Math.abs(dx * ux + dz * uz) < halfLen && Math.abs(dx * uz - dz * ux) < halfW;
  };
  const roadCrossings = boardRoadCrossings(board.roads, rivers, board.places);
  const rawTrackSpans = board.works?.trackBridges ?? [];
  const trackBridgeSpecs = [];
  for (let k = 0; k + 5 < rawTrackSpans.length; k += 6) {
    const x = ox + rawTrackSpans[k], z = oz + rawTrackSpans[k + 1], ux = rawTrackSpans[k + 2], uz = rawTrackSpans[k + 3];
    const crossing = measureRiverCrossingAt(x, z, ux, uz);
    const span = Math.max(6, rawTrackSpans[k + 4], crossing ? crossing.span : 0);
    trackBridgeSpecs.push({ x, z, ux, uz, span, isStone: Boolean(rawTrackSpans[k + 5]), crossing });
  }
  const bridgeCorridors = [];
  for (const tb of trackBridgeSpecs) {
    const half = tb.span / 2;
    if (!inside(tb.x, tb.z, 12)) continue;
    if (roadCrossings.some((q) => Math.hypot(ox + q.x - tb.x, oz + q.z - tb.z) < 18)) continue;
    const hA = heightAt(tb.x - tb.ux * (half + 2.5), tb.z - tb.uz * (half + 2.5));
    const hB = heightAt(tb.x + tb.ux * (half + 2.5), tb.z + tb.uz * (half + 2.5));
    if (Math.max(hA, hB) <= 0.12) continue;
    bridgeCorridors.push({ x: tb.x, z: tb.z, ux: tb.ux, uz: tb.uz, halfLen: half + 5.5, halfW: tb.isStone ? 4.6 : 3.5 });
  }
  for (const q of roadCrossings) {
    const x = ox + q.x, z = oz + q.z, reach = Math.max(4.5, q.span / 2 + 2.6);
    if (!inside(x, z, 12)) continue;
    const hA = heightAt(x - q.ux * (reach + 1.5), z - q.uz * (reach + 1.5));
    const hB = heightAt(x + q.ux * (reach + 1.5), z + q.uz * (reach + 1.5));
    if (Math.max(hA, hB) <= 0.12) continue;
    bridgeCorridors.push({ x, z, ux: q.ux, uz: q.uz, halfLen: reach + 5.5, halfW: q.stone !== false ? 4.8 : 3.6 });
  }
  const inAnyBridgeStrip = (px, pz) => {
    for (let i = 0; i < bridgeCorridors.length; i++) {
      const b = bridgeCorridors[i];
      if (inBridgeStrip(px, pz, b.x, b.z, b.ux, b.uz, b.halfLen, b.halfW)) return true;
    }
    return false;
  };
  const isWayWet = (px, pz) => {
    if (inAnyBridgeStrip(px, pz)) return false;
    if (heightAt(px, pz) < 0.22) return true;
    return riverSegs.some(px, pz, 18, (g) => segDist(px, pz, g.ax, g.az, g.bx, g.bz) < g.channel - 0.25);
  };

  const chimneys = [], burningSites = [], forgeLights = [], constructionYards = [], windmillClearings = [];
  const nearWindmillClearing = (px, pz, pad = 0) => {
    for (let i = 0; i < windmillClearings.length; i++) {
      const wm = windmillClearings[i], lim = wm.r + pad;
      const dx = px - wm.x, dz = pz - wm.z;
      if (dx * dx + dz * dz < lim * lim) return true;
    }
    return false;
  };
  const emitChimneySmoke = (x, y, z, intensity, seed, minSpace = 36, workshop = false) => {
    if (chimneys.length >= 24) return;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    const minSpace2 = minSpace * minSpace;
    for (let i = 0; i < chimneys.length; i++) {
      const dx = chimneys[i].x - x, dz = chimneys[i].z - z;
      if (dx * dx + dz * dz < minSpace2) return;
    }
    chimneys.push({ x, y, z, intensity, smokeOnly: true, seed, workshop: Boolean(workshop) });
  };
  // Pack weathered/battered masonry code (+32, maintCode bit 1) onto partially bombarded wall sections (0.14 <= wallDmg < 0.65).
  const wallWearTone = (baseTone, dmg) => (dmg >= 0.14 ? Math.max(0.55, baseTone - dmg * 0.24) + 32 : baseTone);

  /* ---- stone walls first: every closed masonry curtain and gate stands before streets so ways clip cleanly at walls ---- */
  // The model says of each stretch how its line was chosen, not what it is built of: 0 a wall on open ground, 1 a
  // cliff that is itself the wall (nothing is built there), 2 a wall along a bank, 3 one on the crest of a slope.
  // What it is built of is the circuit's own: stone, or a palisade. `built` is given while a circuit is still
  // going up: which stretches stand so far. A stone circuit of the Italian trace has its angled bastions `bastionEvery`
  // metres apart along each standing run, as the model draws its trace, none within CITY_BASTION.clear of a run's end
  // or beside a gate; a tower stands where a bastion does not.
  const ring = (cx, cz, rad, kind, gateAngles, stoneHeight, towerEvery = 56, stone = true, built = null, bastionEvery = 0, wallDmg = null) => {
    const n = rad.length, pts = [], first = gates.length;
    for (let k = 0; k < n; k++) {
      const a = k / n * 2 * Math.PI, x = cx + Math.cos(a) * rad[k], z = cz + Math.sin(a) * rad[k];
      const dryPt = inside(x, z, 20) && heightAt(x, z) > 1.4 && !hitsRiverCorridor(footprint(x, z, 8, 8, 0), 0);
      const dmg = wallDmg && wallDmg.length > 0 ? Math.max(0, Math.min(1, wallDmg[k % wallDmg.length] || 0)) : 0;
      const breached = dmg >= 0.65;
      pts.push({ x, z, stone, dmg, breached, open: breached || (kind && kind[k] === BOARD_WALL_CLIFF) || (built && !built[k]) || !dryPt || taken(footprint(x, z, 6, 6, 0), 2) });
      if (breached && dryPt) {
        const rb = footprint(x, z, 5.5, 4.5, a + Math.PI * 0.5);
        const rBase = seatBlock(rb);
        if (rBase.range <= 9) {
          pushBlock(rb, 0.7, 0, CITY_ROOF.FLAT + CITY_TYPED_ROOF, 11, 0.78, rBase);
          pushTyped(CITY_TYPE.RUBBLE, x, rBase.floor, z, a + Math.PI * 0.5, 0.78);
        }
      } else if (dmg >= 0.35 && dryPt && !taken(footprint(x, z, 5, 5, 0), 1)) {
        // Heavy siege battering below breach threshold: visible fallen stone rubble at the wall foot.
        const outR = 3.2;
        const rx = x + Math.cos(a) * outR, rz = z + Math.sin(a) * outR;
        if (inside(rx, rz, 14) && heightAt(rx, rz) > 1.2) {
          pushTyped(CITY_TYPE.RUBBLE, rx, heightAt(rx, rz), rz, a + Math.PI * 0.5, 0.72);
        }
      }
    }
    for (const angle of gateAngles) {
      const at = ((angle / (2 * Math.PI) * n) % n + n) % n, k = Math.floor(at), f = at - k, a = pts[k], b = pts[(k + 1) % n];
      if (a.open || b.open) continue;
      gates.push({ x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, half: 3.4, k });
    }
    const flanked = [];
    if (stone && bastionEvery > 0) {
      const step = (k) => Math.hypot(pts[(k + 1) % n].x - pts[k].x, pts[(k + 1) % n].z - pts[k].z);
      // How far along its run each point stands from the run's open ends, behind and ahead (all the way round when none).
      const behind = new Float32Array(n).fill(Infinity), ahead = new Float32Array(n).fill(Infinity);
      for (let k = 0; k < n; k++) {
        if (pts[k].open) continue;
        for (let j = 1, d = 0; j < n; j++) { const p = (k - j + n) % n; d += step(p); if (pts[p].open) { behind[k] = d; break; } }
        for (let j = 1, d = 0; j < n; j++) { const p = (k + j) % n; d += step((p + n - 1) % n); if (pts[p].open) { ahead[k] = d; break; } }
      }
      let along = bastionEvery;
      for (let k = 0; k < n; k++) {
        const a = pts[k], b = pts[(k + 1) % n], prev = pts[(k + n - 1) % n];
        if (a.open) { along = bastionEvery; continue; }
        along += step((k + n - 1) % n);
        if (along < bastionEvery || Math.min(behind[k], ahead[k]) < CITY_BASTION.clear) continue;
        const tl = Math.hypot(b.x - prev.x, b.z - prev.z) || 1, tx = (b.x - prev.x) / tl, tz = (b.z - prev.z) / tl;
        const side = (-tz * (a.x - cx) + tx * (a.z - cz)) >= 0 ? 1 : -1, ox0 = -tz * side, oz0 = tx * side, halfB = CITY_BASTION.half;
        if (gates.some((q) => Math.hypot(q.x - a.x, q.z - a.z) < q.half + halfB + CITY_GATE.reach)) continue;
        const reach = footprint(a.x + ox0 * halfB, a.z + oz0 * halfB, 2 * halfB, 2 * halfB, Math.atan2(oz0, -ox0));
        if (!inside(reach.x, reach.z, 20) || heightAt(a.x + ox0 * 2 * halfB, a.z + oz0 * 2 * halfB) <= 1.4 || hitsRiverCorridor(reach, 0) || taken(reach, 1)) continue;
        addWallSolid(bastion(a.x, a.z, ox0, oz0, halfB, stoneHeight, wallWearTone(0.84 + rr() * 0.1, a.dmg || 0)));
        flanked.push({ x: a.x, z: a.z, half: halfB });
        along = 0;
      }
    }
    let since = towerEvery;
    for (let k = 0; k < n; k++) {
      const a = pts[k], b = pts[(k + 1) % n], prev = pts[(k + n - 1) % n];
      if (a.open) { since = towerEvery; continue; }
      const height = a.stone ? stoneHeight : BOARD_PALISADE_M;
      const nearGate = gates.some((q) => Math.hypot(q.x - a.x, q.z - a.z) < q.half + 9) || flanked.some((q) => Math.hypot(q.x - a.x, q.z - a.z) < q.half + 6);
      if (a.stone && !nearGate && (since >= towerEvery || prev.open || b.open)) { addWallSolid(tower(a.x, a.z, 6.2, height + 3.5 + rr() * 1.5, wallWearTone(0.86 + rr() * 0.12, a.dmg || 0))); since = 0; }
      if (b.open) continue;
      const mx = (a.x + b.x) * 0.5, mz = (a.z + b.z) * 0.5;
      if (hitsRiverCorridor(footprint(mx, mz, Math.hypot(b.x - a.x, b.z - a.z), 4, Math.atan2(b.x - a.x, b.z - a.z)), 0)) {
        since = towerEvery;
        continue;
      }
      const segDmg = Math.max(a.dmg || 0, b.dmg || 0);
      curtain(a.x, a.z, b.x, b.z, [a.x - cx, a.z - cz], height, wallWearTone(a.stone ? 0.84 + rr() * 0.1 : 0.62 + rr() * 0.08, segDmg));
      const wHalf = CITY_CURTAIN.thick * 0.5;
      builtWallSegments.push([a.x, a.z, b.x, b.z]);
      wallCurtains.add(
        { ax: a.x, az: a.z, bx: b.x, bz: b.z, half: wHalf },
        Math.min(a.x, b.x) - wHalf - 2,
        Math.min(a.z, b.z) - wHalf - 2,
        Math.max(a.x, b.x) + wHalf + 2,
        Math.max(a.z, b.z) + wHalf + 2,
      );
      since += Math.hypot(b.x - a.x, b.z - a.z);
    }
    for (let g = first; g < gates.length; g++) {
      const q = gates[g], a = pts[q.k], b = pts[(q.k + 1) % n], L = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      gate(q, (b.x - a.x) / L, (b.z - a.z) / L);
    }
  };
  // How long a ring of radii, one to each bearing, runs about its centre.
  const circuitLength = (rad) => { let L = 0; for (let k = 0, n = rad.length; k < n; k++) { const a = k / n * 2 * Math.PI, b = (k + 1) / n * 2 * Math.PI; L += Math.hypot(Math.cos(b) * rad[(k + 1) % n] - Math.cos(a) * rad[k], Math.sin(b) * rad[(k + 1) % n] - Math.sin(a) * rad[k]); } return L; };
  // The seat's circuits as the posts its watch keeps (js/fort-plan.js portCircuitBuildings): a lookout on the crown of
  // each tower, one over each gate and a guard to either side of its passage, a sentry on each bastion.
  const circuits = [];
  const circuit = (kind, cx, cz, first) => {
    const gatePosts = [], posts = [], outOf = (x, z) => { const L = Math.hypot(x - cx, z - cz) || 1; return [(x - cx) / L, (z - cz) / L]; };
    const fam = (key) => cityFamilyOf(CITY_TYPE[key]);
    for (let i = first; i < typedTypes.length; i++) {
      const id = typedTypes[i], family = cityFamilyOf(id), T = CITY_BUILDING_TYPES[id], o = i * CITY_TYPED_FLOATS;
      const x = typed[o], z = typed[o + 2], yaw = typed[o + 3], [nx, nz] = outOf(x, z);
      if (family === fam('WALL_TOWER')) {
        const r = T.width / 2 - 1.1;
        posts.push({ kind: 'crown', x: x + nx * r, rise: T.height - 0.9, z: z + nz * r, nx, nz, ux: -nz, uz: nx, run: Math.max(0, Math.min(1.6, r * 0.6)), piece: i });
      } else if (family === fam('BASTION')) {
        const span = Math.max(0, Math.min(3.4, Math.min(T.width, T.depth) * 0.28));
        posts.push({ kind: 'bastion', x, rise: T.height, z, nx, nz, ux: -nz, uz: nx, run: span, piece: i });
      } else if (family === fam('GATE')) {
        const ux = Math.cos(yaw), uz = -Math.sin(yaw), s = (uz * (x - cx) - ux * (z - cz)) >= 0 ? 1 : -1, ox0 = uz * s, oz0 = -ux * s;
        const roofRun = Math.max(0, Math.min(3.2, (T.width || 8) * 0.34));
        gatePosts.push({ kind: 'gate-roof', x, rise: T.height - 0.9, z, nx: ox0, nz: oz0, ux, uz, run: roofRun, piece: i });
        for (const hand of [-1, 1]) gatePosts.push({ kind: 'gate-portal', x: x + ox0 * (CITY_GATE.thick / 2 + 1.3) + ux * hand * 2.6, rise: 0, z: z + oz0 * (CITY_GATE.thick / 2 + 1.3) + uz * hand * 2.6, nx: ox0, nz: oz0, ux, uz, run: 0, piece: i });
      }
    }
    const kept = [...gatePosts], left = [...posts];
    while (left.length) {
      let best = 0, far = -1;
      left.forEach((p, k) => { const d = kept.reduce((m, q) => Math.min(m, Math.hypot(p.x - q.x, p.z - q.z)), Infinity); if (d > far) { far = d; best = k; } });
      kept.push(left.splice(best, 1)[0]);
    }
    if (kept.length) circuits.push({ kind, place: seat.name, x: cx, z: cz, types: [first, typedTypes.length], posts: kept });
  };
  for (const place of places) {
    const first = typedTypes.length, own = place === seat;
    if (place.wall && !place.earthen) {
      ring(place.x, place.z, place.wall.rad, place.wall.kind, place.wall.gates, CITY_CURTAIN.height, 56, place.walls >= 2 || place.wall.bastions, place.wall.built ?? null, place.wall.bastions ? CITY_BASTION.every : 0, place.wallDmg ?? null);
      if (own) circuit('town', place.x, place.z, first);
    }
    const hill = place.castle?.hill, citadel = place.castle?.citadel;
    const hillFirst = typedTypes.length;
    if (hill?.rad?.length) ring(ox + hill.x, oz + hill.z, hill.rad, hill.kind, [hill.gate], Math.max(7.5, hill.height || 0) + 2, 40, hill.walls >= 2 && !hill.timber);
    if (own && hill?.rad?.length) circuit('castle', ox + hill.x, oz + hill.z, hillFirst);
    const citadelFirst = typedTypes.length;
    if (citadel?.rad?.length) ring(ox + citadel.x, oz + citadel.z, citadel.rad, null, [citadel.gate], 9.5, 48, true, null, circuitLength(citadel.rad) / 4);
    if (own && citadel?.rad?.length) circuit('citadel', ox + citadel.x, oz + citadel.z, citadelFirst);
    const motte = place.castle?.motte, bailey = place.castle?.bailey;
    if (motte && Number.isFinite(motte.x) && Number.isFinite(motte.z)) {
      const mx = ox + motte.x, mz = oz + motte.z;
      if (inside(mx, mz, 20) && heightAt(mx, mz) > 1.4 && !hitsRiverCorridor(footprint(mx, mz, 10, 10, 0), 0)) {
        const motteFirst = typedTypes.length;
        const summitR = Math.max(7, Math.min(26, motte.summit || motte.r * 0.55 || 11));
        const motteRad = new Array(12).fill(summitR);
        const stoneMotte = (place.walls ?? 0) >= 2;
        ring(mx, mz, motteRad, null, [motte.gate ?? 0], Math.max(6.5, (motte.height || 5) + 1.5), 32, stoneMotte);
        const keepFp = footprint(mx, mz, 10, 10, 0);
        if (!taken(keepFp, 1)) occupy(tower(mx, mz, Math.min(11, Math.max(7.5, summitR * 0.65)), Math.max(14, (motte.height || 6) + 10), 0.92, CITY_TYPE.KEEP));
        if (own) circuit('motte', mx, mz, motteFirst);
      }
    }
    if (bailey && Number.isFinite(bailey.x) && Number.isFinite(bailey.z)) {
      const bx = ox + bailey.x, bz = oz + bailey.z;
      const bRad = bailey.rad?.length ? bailey.rad : (bailey.r > 6 ? new Array(16).fill(bailey.r) : null);
      if (bRad && inside(bx, bz, 20) && heightAt(bx, bz) > 1.4) {
        const baileyFirst = typedTypes.length;
        ring(bx, bz, bRad, null, [motte?.gate ?? 0], 6.8, 38, (place.walls ?? 0) >= 2);
        if (own) circuit('bailey', bx, bz, baileyFirst);
      }
    }
  }

  const nearWallGate = (px, pz, pad = 6.5) => {
    for (let i = 0; i < gates.length; i++) {
      const q = gates[i];
      if (Math.hypot(q.x - px, q.z - pz) <= q.half + pad) return true;
    }
    return false;
  };
  const hitsClosedWall = (px, pz, pad = 1.6) => {
    if (nearWallGate(px, pz, 6.5)) return false;
    if (wallCurtains.some(px, pz, 24 + pad, (w) => segDist(px, pz, w.ax, w.az, w.bx, w.bz) < w.half + pad)) return true;
    return wallSolids.some(px, pz, 22 + pad, (o) => rectDist(o, px, pz) < pad);
  };
  const segCrossesClosedWall = (ax, az, bx, bz) => {
    const mx = 0.5 * (ax + bx), mz = 0.5 * (az + bz);
    const reach = 0.5 * Math.hypot(bx - ax, bz - az) + 18;
    if (wallCurtains.some(mx, mz, reach, (w) => {
      const den = (bx - ax) * (w.bz - w.az) - (bz - az) * (w.bx - w.ax);
      if (Math.abs(den) < 1e-9) return false;
      const t = ((w.ax - ax) * (w.bz - w.az) - (w.az - az) * (w.bx - w.ax)) / den;
      const u = ((w.ax - ax) * (bz - az) - (w.az - az) * (bx - ax)) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) return false;
      const ix = ax + (bx - ax) * t, iz = az + (bz - az) * t;
      return !nearWallGate(ix, iz, 6.5);
    })) return true;
    return wallSolids.some(mx, mz, reach, (o) => segRectDist(o, ax, az, bx, bz) < 0.8 && !nearWallGate(mx, mz, 6.5));
  };
  const splitOutlierJumps = (pts) => {
    if (pts.length < 6) return [pts];
    const lens = [];
    for (let i = 1; i < pts.length; i++) lens.push(Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const sorted = [...lens].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)] || 0;
    if (med > 16) return [pts];
    const lim = Math.max(36, med * 3.5);
    const pieces = [];
    let cur = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      if (lens[i - 1] > lim) {
        if (cur.length >= 2) pieces.push(cur);
        cur = [pts[i]];
      } else {
        cur.push(pts[i]);
      }
    }
    if (cur.length >= 2) pieces.push(cur);
    return pieces;
  };
  const simplifyCollinear = (pts, tol = 0.14, maxSegLen = 28) => {
    if (pts.length <= 2) return pts;
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const a = out[out.length - 1], b = pts[i], c = pts[i + 1];
      const dx = c[0] - a[0], dz = c[1] - a[1], L = Math.hypot(dx, dz);
      if (L < 1e-4) continue;
      if (L > maxSegLen) { out.push(b); continue; }
      const perp = Math.abs((b[0] - a[0]) * dz - (b[1] - a[1]) * dx) / L;
      if (perp >= tol) out.push(b);
    }
    out.push(pts[pts.length - 1]);
    return out;
  };
  const polylineArc = (pts) => {
    let arc = 0;
    for (let i = 1; i < pts.length; i++) arc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return arc;
  };
  // Single unified sanitizer for every street, road and lane: strips teleport jump chords, clips cleanly at board
  // edges, sea water, unbridged rivers and closed city walls (never stitching gaps with .filter() chords).
  const clipWayPolyline = (rawPts, { hw = 2.0, clipWalls = true, minArcM = 2.5, stepM = 3.5, maxSegLen = 28 } = {}) => {
    const out = [];
    const wallPad = Math.min(2.2, hw * 0.7) + 0.8;
    const chunks = splitOutlierJumps(rawPts);
    for (const chunk of chunks) {
      const dense = [];
      for (let i = 0; i < chunk.length; i++) {
        const p = chunk[i];
        if (i > 0) {
          const q = chunk[i - 1], segL = Math.hypot(p[0] - q[0], p[1] - q[1]);
          if (segL > stepM) {
            const steps = Math.ceil(segL / stepM);
            for (let s = 1; s < steps; s++) dense.push([q[0] + (p[0] - q[0]) * s / steps, q[1] + (p[1] - q[1]) * s / steps]);
          }
        }
        dense.push(p);
      }
      let run = [];
      const flush = () => {
        if (run.length >= 2 && polylineArc(run) >= minArcM) out.push(simplifyCollinear(run, 0.14, maxSegLen));
        run = [];
      };
      for (let i = 0; i < dense.length; i++) {
        const p = dense[i];
        const blocked = !inside(p[0], p[1], 4) || isWayWet(p[0], p[1]) || (clipWalls && hitsClosedWall(p[0], p[1], wallPad));
        if (blocked) { flush(); continue; }
        if (run.length > 0) {
          const prev = run[run.length - 1];
          const mx = 0.5 * (prev[0] + p[0]), mz = 0.5 * (prev[1] + p[1]);
          if (isWayWet(mx, mz) || (clipWalls && (hitsClosedWall(mx, mz, wallPad) || segCrossesClosedWall(prev[0], prev[1], p[0], p[1])))) {
            flush();
          }
        }
        run.push(p);
      }
      flush();
    }
    return out;
  };

  /* ---- streets and squares: sanitized once so board-stamp albedo, townField SDF, fences, grass and walkers agree 1:1 ---- */
  const streets = [], squares = [], paving = [];
  const placeSegs = places.map(() => []);
  const placeStreetR = new Float32Array(places.length);
  const ARTERIAL_STREET_KINDS = new Set(['road', 'mstreet', 'street', 'grid', 'wallst', 'quay']);
  const streetPavedAt = (place, kind, sx, sz) => {
    if (place.earthen) return BOARD_EARTH_PAVED;
    const paveR = Number.isFinite(place.paved) && place.paved > 0 ? place.paved : 0;
    const d = Math.hypot(sx - place.x, sz - place.z);
    if (ARTERIAL_STREET_KINDS.has(kind)) {
      if (paveR > 0) {
        if (d <= paveR + 18) return 1.0;
        return kind === 'road' ? 0.48 : 0.24;
      }
      return kind === 'road' ? 0.85 : 0.92;
    }
    // Urban lanes & alleys inside the paved radius are cobbled; rural/suburban lanes are trodden earth (never rutted cart tracks).
    if (paveR > 0 && d <= paveR) return 0.88;
    return 0.22;
  };
  places.forEach((place, at) => {
    let maxR = 0;
    const isCapPlace = place.kind === 'capital';
    place.streets.forEach((street, rawIndex) => {
      const rawPts = [];
      for (let k = 0; k < street.points.length; k += 2) rawPts.push([ox + street.points[k], oz + street.points[k + 1]]);
      const hw = historicalStreetHalfWidth(street.kind, street.half, isCapPlace);
      const pieces = clipWayPolyline(rawPts, { hw, clipWalls: true, minArcM: 2.5 });
      for (const pts of pieces) {
        let pavedSum = 0;
        const vertexPaved = new Float32Array(pts.length);
        for (let i = 0; i < pts.length; i++) {
          const [sx, sz] = pts[i];
          maxR = Math.max(maxR, Math.hypot(sx - place.x, sz - place.z) + hw);
          const pv = streetPavedAt(place, street.kind, sx, sz);
          vertexPaved[i] = pv;
          pavedSum += pv;
        }
        const st = { pts, hw, kind: street.kind, place: at, paved: pavedSum / pts.length, vertexPaved, rawIndex };
        streets.push(st);
        for (let i = 1; i < pts.length; i++) {
          const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
          const seg = { ax, az, bx, bz, hw: st.hw, place: at, kind: street.kind, isEnd0: i === 1, isEnd1: i === pts.length - 1, streetRef: st };
          segs.add(seg, Math.min(ax, bx) - st.hw, Math.min(az, bz) - st.hw, Math.max(ax, bx) + st.hw, Math.max(az, bz) + st.hw);
          placeSegs[at].push(seg);
        }
      }
    });
    placeStreetR[at] = maxR > 0 ? Math.max(18, maxR) : 0;
    for (const sq of place.squares) {
      const rad = sq.rad, mean = rad.reduce((a, b) => a + b, 0) / rad.length, R = Math.max(...rad);
      // A market is paved and a green grassed; any other open place of the model (a dance ground, a plaza, an ocara) is
      // bare trodden ground.
      const square = { x: ox + sq.x, z: oz + sq.z, rad, R, mean, kind: sq.kind === 'green' ? 'park' : sq.kind === 'market' ? 'square' : 'ground', place: at };
      squares.push(square);
    }
  });
  const squareRadius = (p, x, z) => {
    const n = p.rad.length, a = Math.atan2(z - p.z, x - p.x) / (2 * Math.PI) * n, i = Math.floor(a), f = a - i;
    return p.rad[((i % n) + n) % n] * (1 - f) + p.rad[(((i + 1) % n) + n) % n] * f;
  };
  const inSquare = (x, z, pad) => { for (const p of squares) { const d = Math.hypot(x - p.x, z - p.z); if (d < p.R + pad && d < squareRadius(p, x, z) + pad) return p; } return null; };
  const snapToPlaceStreet = (at, px, pz, maxDist = 12) => {
    let bestD = maxDist, bestPt = null, bestArterial = false;
    for (const g of placeSegs[at]) {
      const arterial = g.kind === 'road' || g.kind === 'mstreet' || g.kind === 'street' || g.kind === 'grid' || g.kind === 'wallst';
      const dx = g.bx - g.ax, dz = g.bz - g.az, l2 = dx * dx + dz * dz;
      const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((px - g.ax) * dx + (pz - g.az) * dz) / l2)) : 0;
      const cx = g.ax + dx * t, cz = g.az + dz * t, d = Math.hypot(px - cx, pz - cz);
      if (d >= maxDist) continue;
      if (!arterial && d > 6) continue;
      const mx = 0.5 * (px + cx), mz = 0.5 * (pz + cz);
      if (isWayWet(mx, mz) || hitsClosedWall(mx, mz, 1.4) || segCrossesClosedWall(px, pz, cx, cz)) continue;
      if ((arterial && !bestArterial) || (arterial === bestArterial && d < bestD)) {
        bestD = d; bestPt = [cx, cz]; bestArterial = arterial;
      }
    }
    return bestPt;
  };
  const insidePlaceCore = (px, pz) => {
    const sq = inSquare(px, pz, 2);
    if (sq && sq.kind !== 'park') return sq.place;
    for (let at = 0; at < places.length; at++) {
      const sr = placeStreetR[at];
      if (sr <= 0) continue;
      const distCenter = Math.hypot(px - places[at].x, pz - places[at].z);
      if (distCenter >= sr + 6) continue;
      const inInner = distCenter < sr - 6;
      for (let i = 0; i < placeSegs[at].length; i++) {
        const g = placeSegs[at][i];
        const arterial = g.kind === 'road' || g.kind === 'mstreet' || g.kind === 'street' || g.kind === 'grid' || g.kind === 'wallst';
        const tol = arterial ? g.hw + 4.5 : inInner ? g.hw + 8.0 : 0;
        if (tol > 0 && segDist(px, pz, g.ax, g.az, g.bx, g.bz) < tol) return at;
      }
    }
    return -1;
  };
  const trimRoadThroughPlaces = (cleanLine) => {
    const dense = [];
    for (let i = 0; i < cleanLine.length; i++) {
      const p = cleanLine[i];
      if (i > 0) {
        const q = cleanLine[i - 1], segL = Math.hypot(p[0] - q[0], p[1] - q[1]);
        let nearPlace = false;
        if (segL > 8) {
          const mx = (p[0] + q[0]) * 0.5, mz = (p[1] + q[1]) * 0.5, halfL = segL * 0.5 + 24;
          for (let at = 0; at < places.length; at++) {
            if (placeStreetR[at] > 0 && Math.hypot(mx - places[at].x, mz - places[at].z) < placeStreetR[at] + halfL) { nearPlace = true; break; }
          }
        }
        if (nearPlace) {
          const steps = Math.ceil(segL / 6);
          for (let s = 1; s < steps; s++) dense.push([q[0] + (p[0] - q[0]) * s / steps, q[1] + (p[1] - q[1]) * s / steps]);
        }
      }
      dense.push(p);
    }
    const out = [];
    let cur = [], prevCore = -1;
    for (let i = 0; i < dense.length; i++) {
      const p = dense[i], core = insidePlaceCore(p[0], p[1]);
      if (core >= 0) {
        if (cur.length > 0) {
          const junction = snapToPlaceStreet(core, cur[cur.length - 1][0], cur[cur.length - 1][1]);
          if (junction) cur.push(junction);
          if (cur.length >= 2) out.push(cur);
          cur = [];
        }
        prevCore = core;
      } else {
        if (cur.length === 0 && prevCore >= 0) {
          const junction = snapToPlaceStreet(prevCore, p[0], p[1]);
          if (junction) cur.push(junction);
        }
        cur.push(p);
        prevCore = -1;
      }
    }
    if (cur.length >= 2) out.push(cur);
    return out;
  };
  const roads = [];
  for (const road of board.roads ?? []) {
    const rawLine = [];
    for (let k = 0; k < road.points.length; k += 2) rawLine.push([ox + road.points[k], oz + road.points[k + 1]]);
    if (rawLine.length < 2) continue;
    const cond = Number.isFinite(road.cond) ? Math.max(0, Math.min(1, road.cond)) : 1;
    const roadHw = +(2.6 * (0.55 + 0.45 * cond)).toFixed(2);
    const clippedChunks = clipWayPolyline(rawLine, { hw: roadHw, clipWalls: true, minArcM: 4.0 });
    for (const chunk of clippedChunks) {
      const pieces = trimRoadThroughPlaces(chunk);
      for (const line of pieces) {
        if (polylineArc(line) < 4) continue;
        line.hw = roadHw;
        line.cond = cond;
        roads.push(line);
        for (let i = 1; i < line.length; i++) {
          const [ax, az] = line[i - 1], [bx, bz] = line[i], hw = roadHw;
          segs.add({ ax, az, bx, bz, hw, road: true, cond }, Math.min(ax, bx) - hw, Math.min(az, bz) - hw, Math.max(ax, bx) + hw, Math.max(az, bz) + hw);
        }
      }
    }
  }
  // Dry/wall-clip rural farm tracks first, then prune any disconnected component > 38 m from every road and street.
  const rawLanes = board.lanes ?? [];
  const laneClippedSegs = [];
  for (let k = 0; k + 3 < rawLanes.length; k += 4) {
    const clipped = clipWayPolyline(
      [[ox + rawLanes[k], oz + rawLanes[k + 1]], [ox + rawLanes[k + 2], oz + rawLanes[k + 3]]],
      { hw: 1.15, clipWalls: true, minArcM: 2.5, maxSegLen: Infinity },
    );
    for (const pts of clipped) {
      for (let j = 1; j < pts.length; j++) {
        laneClippedSegs.push({ ax: pts[j - 1][0], az: pts[j - 1][1], bx: pts[j][0], bz: pts[j][1] });
      }
    }
  }
  const sanitizedLanes = [];
  const sanitizedLanesLocal = [];
  if (laneClippedSegs.length > 0) {
    const epHash = makeHash(8);
    for (let i = 0; i < laneClippedSegs.length; i++) {
      const s = laneClippedSegs[i];
      epHash.add({ i, x: s.ax, z: s.az }, s.ax - 4, s.az - 4, s.ax + 4, s.az + 4);
      epHash.add({ i, x: s.bx, z: s.bz }, s.bx - 4, s.bz - 4, s.bx + 4, s.bz + 4);
    }
    const seen = new Uint8Array(laneClippedSegs.length);
    for (let i = 0; i < laneClippedSegs.length; i++) {
      if (seen[i]) continue;
      const comp = [], queue = [i];
      seen[i] = 1;
      let anchored = false;
      while (queue.length > 0) {
        const u = queue.pop();
        const s = laneClippedSegs[u];
        comp.push(s);
        if (!anchored) {
          for (const [px, pz] of [[s.ax, s.az], [s.bx, s.bz]]) {
            if (segs.some(px, pz, 42, (g) => !g.lane && segDist(px, pz, g.ax, g.az, g.bx, g.bz) <= 38)) { anchored = true; break; }
          }
        }
        for (const [px, pz] of [[s.ax, s.az], [s.bx, s.bz]]) {
          epHash.some(px, pz, 4, (o) => {
            if (!seen[o.i] && Math.hypot(o.x - px, o.z - pz) <= 3.8) {
              seen[o.i] = 1;
              queue.push(o.i);
            }
            return false;
          });
        }
      }
      if (!anchored) continue;
      for (const s of comp) {
        const hw = 1.15;
        sanitizedLanes.push([s.ax, s.az, s.bx, s.bz]);
        sanitizedLanesLocal.push(s.ax - ox, s.az - oz, s.bx - ox, s.bz - oz);
        segs.add({ ax: s.ax, az: s.az, bx: s.bx, bz: s.bz, hw, lane: true }, Math.min(s.ax, s.bx) - hw, Math.min(s.az, s.bz) - hw, Math.max(s.ax, s.bx) + hw, Math.max(s.az, s.bz) + hw);
      }
    }
  }
  const streetEdge = (x, z, reach) => { let bd = reach; segs.some(x, z, reach + 6, (g) => { const d = segDist(x, z, g.ax, g.az, g.bx, g.bz) - g.hw; if (d < bd) bd = d; }); return bd; };

  /* ---- palisades: earthen towns lay stake circuits after streets so ways open cleanly through them ---- */
  let palisadeLengths = 0;
  const stakes = (cx, cz, rad, kind, gateAngles, standing = null) => {
    const n = rad.length, corner = (k) => { const a = (k % n) / n * 2 * Math.PI; return [cx + Math.cos(a) * rad[k % n], cz + Math.sin(a) * rad[k % n]]; };
    const openings = gateAngles.map((angle) => { const at = ((angle / (2 * Math.PI) * n) % n + n) % n, k = Math.floor(at), f = at - k, [ax, az] = corner(k), [bx, bz] = corner(k + 1); return [ax + (bx - ax) * f, az + (bz - az) * f]; });
    const per = 3, unit = per * NATIVE_PALISADE.stake, counts = NATIVE_PALISADE.stakes.map((st) => st / per), width = CITY_BUILDING_TYPES[CITY_TYPE.PALISADE].width;
    const laid = [];
    for (let k = 0; k < n; k++) {
      if ((kind && kind[k] === BOARD_WALL_CLIFF) || (standing && !standing[k])) continue;
      const [ax, az] = corner(k), [bx, bz] = corner(k + 1);
      if (Math.hypot(bx - ax, bz - az) < 0.5) continue;
      for (const run of sections(ax, az, bx, bz, { unit, counts, past: 0.1, cover: true, sink: 0.35 })) {
        const { x, z, yaw, half: halfR, ux, uz } = run, x0 = x - ux * halfR, z0 = z - uz * halfR, x1 = x + ux * halfR, z1 = z + uz * halfR;
        if (!inside(x, z, 20) || heightAt(x, z) <= BOARD_DRY_M || hitsRiverCorridor(footprint(x, z, 1.2, 2 * halfR, yaw), 0)) continue;
        if (openings.some(([gx, gz]) => Math.hypot(gx - x, gz - z) < 3.4 + halfR)) continue;
        if ([[x0, z0], [x, z], [x1, z1]].some(([px, pz]) => streetEdge(px, pz, 3) < 0.6)) continue;
        const f = footprint(x, z, width, 2 * halfR, yaw);
        if (taken(f, 0.3)) continue;
        laid.push({ run, f });
      }
    }
    for (const { run, f } of laid) {
      const { floor, slope } = slopeRun(run);
      pushTyped(cityVariant(CITY_TYPE.PALISADE, null, 2 * run.half), run.x, floor, run.z, run.yaw, 0.5, 0, slope);
      keep(f); palisadeLengths++;
    }
  };
  for (const place of places) {
    if (place.wall && place.earthen) stakes(place.x, place.z, place.wall.rad, place.wall.kind, place.wall.gates, place.wall.built ?? null);
  }

  /* ---- works: the forts, batteries and towers the record names, each where the model set it, in its year's form ---- */
  // The model stands each as a building of its nearest place (scripts/board-forts.mjs), in the form the record gives it
  // in the realm's year (js/fort-records.js): a watchtower; a gun tower, with a battery at its foot toward the water if
  // it had one; a battery; a castle of the coast, its curtain closed on gun towers at its seaward corners and wall
  // towers at its landward, a keep within; a bastioned work or a citadel, its curtain closed between a bastion at each
  // corner, meeting each at the root of its flank. It is built of the wall's own types, its front (-z of its turn) to
  // the water, its gate in its back curtain, and a gun on the carriage of the realm's year (cityGunType) stands at
  // each embrasure its types open. Each is entered in `works` for the guns and the garrison: its line round its
  // salients and shoulders (`outline`), its guns (where each stands on its terreplein, `nx, nz` the way it looks out,
  // `wall` the side of the outline it looks out of, `on` the type it stands on and `piece` its own, as the city's
  // types are counted), its salients, its gate, the types it is built of (`types`, the first and after the last of
  // them in the order stood, its guns among them) and its guns' bore (`bore`: the gun type's).
  const workRecords = [], workKey = (x, z) => `${Math.round(x)},${Math.round(z)}`, workAt = new Set();
  const workGun = cityGunType(region.year ?? board.year ?? 1550);
  const workGunType = CITY_BUILDING_TYPES[workGun];
  const workGunTrail = (workGunType.bore?.breech ?? 1.2) > 1.05 ? 3.2 : 1.6;
  const workFam = (key) => cityFamilyOf(CITY_TYPE[key]);
  const WORK_FAM = {
    BATTERY: workFam('BATTERY'),
    EARTH_BATTERY: workFam('EARTH_BATTERY'),
    TORRE_BELEM: workFam('TORRE_BELEM'),
    GUN_TOWER_ROUND: workFam('GUN_TOWER_ROUND'),
    GUN_TOWER_SQUARE: workFam('GUN_TOWER_SQUARE'),
    WALL_TOWER: workFam('WALL_TOWER'),
    EARTH_BULWARK: workFam('EARTH_BULWARK'),
    CORNER_BASTION: workFam('CORNER_BASTION'),
    CURTAIN: workFam('CURTAIN'),
    GATE: workFam('GATE'),
  };
  const cornerBastionPlans = CITY_CORNER_BASTION.faces.map((bays) => cityCornerBastionPlan(bays));
  const cornerBastionWalkPoly = (width) => {
    let plan = cornerBastionPlans[0];
    for (const p of cornerBastionPlans) {
      if (Math.abs(2 * p.s - width) < Math.abs(2 * plan.s - width)) plan = p;
    }
    const { F, s } = plan, t = CITY_CURTAIN.thick / 2, p = CITY_BATTERY.parapet + 0.45, g = 0.4;
    const dx = -s - F, dz = -s + F, L = Math.hypot(dx, dz) || 1, ux = dx / L, uz = dz / L;
    const mx = (F - s) * 0.5, mz = (-F - s) * 0.5;
    const toward = (-mx * -uz + -mz * ux) >= 0 ? 1 : -1;
    const vx = -uz * toward, vz = ux * toward;
    const lam = -p * (1 + vx) / (ux || -1);
    const zShoulder = -F + p * vz + lam * uz;
    const mu = (2 * F + p * (vx - vz)) / ((uz - ux) || 1);
    const sInset = -(F + p * vx + mu * ux);
    return [[t - g, t - g], [F - p, t - g], [F - p, zShoulder], [-sInset, -sInset], [zShoulder, F - p], [t - g, F - p]];
  };
  const standWorkOf = (place, work) => {
    const rec = FORT_RECORD_BY_NAME.get(work.name) ?? null;
    const landmark = work.landmark ?? rec?.landmark ?? null;
    const encloses = work.encloses ?? rec?.encloses ?? null;
    const gateKind = work.gate ?? rec?.gate ?? null;
    const isEarth = Boolean(work.earth || rec?.earth);
    const x = ox + work.x, z = oz + work.z, yaw = work.turn ?? 0, c = Math.cos(yaw), s = Math.sin(yaw), tone = 0.86;
    const at = (lx, lz) => [x + lx * c + lz * s, z - lx * s + lz * c], toward = (lx, lz) => [lx * c + lz * s, -lx * s + lz * c];
    const form = work.form || (work.kind === 'fort' ? 'enclosed' : work.kind);
    const first = typedTypes.length, guns = [], outline = [], salients = [];
    let gateAt = null;
    // A type standing on its plot's middle (`at` its origin), turned `turn`, and the guns its embrasures hold: each
    // gun's place and look turned with it, on its platform `floor` up. The type is the last stood.
    const arm = (list, px, floor, pz, turn) => {
      const tc = Math.cos(turn), ts = Math.sin(turn), on = typedTypes.length - 1;
      for (const g of list) guns.push({ x: px + g.x * tc + g.z * ts, y: floor + g.y, z: pz - g.x * ts + g.z * tc, nx: g.nx * tc + g.nz * ts, nz: -g.nx * ts + g.nz * tc, wall: 0, on, piece: -1, rise: g.y, trail: workGunTrail });
    };
    const stand = (id, px, pz, turn = yaw, wall = CITY_WALL.ASHLAR) => {
      const T = CITY_BUILDING_TYPES[id], f = footprint(px, pz, T.width, T.length, turn);
      const floor = pushBlock(f, T.height, 0, CITY_ROOF.FLAT + CITY_TYPED_ROOF, wall, tone);
      pushTyped(id, px, floor, pz, turn, tone);
      keep(f); occupy(f); addFortSolid(f);
      if (T.guns) arm(T.guns, px, floor, pz, turn);
      return { T, f, floor };
    };
    const fortCurtain = (ax, az, bx, bz, outward, h, tTone) => {
      curtain(ax, az, bx, bz, outward, h, tTone);
      const len = Math.hypot(bx - ax, bz - az);
      if (len > 0.5) addFortSolid(footprint((ax + bx) * 0.5, (az + bz) * 0.5, CITY_CURTAIN.thick, len, Math.atan2(bx - ax, bz - az)));
    };
    const box = (hw, z0, z1) => { for (const [lx, lz] of [[-hw, z0], [hw, z0], [hw, z1], [-hw, z1]]) outline.push(at(lx, lz)); };
    const finish = () => {
      // Walkable masonry and timber decks of every piece stood for this work, before gun carriages are appended.
      const decks = [], beforeGuns = typedTypes.length;
      for (let i = first; i < beforeGuns; i++) {
        const id = typedTypes[i], f = cityFamilyOf(id), T = CITY_BUILDING_TYPES[id], o = i * CITY_TYPED_FLOATS;
        const px = typed[o], floor = typed[o + 1], pz = typed[o + 2], pyaw = typed[o + 3];
        if (f === WORK_FAM.BATTERY) {
          const rise = CITY_BATTERY.height, hw = T.width * 0.5, hd = T.length * 0.5;
          decks.push({ piece: i, rise, y: floor + rise, x: px, z: pz, yaw: pyaw, kind: 'platform', shape: 'rect', x0: -hw + CITY_BATTERY.flank + 0.5, x1: hw - CITY_BATTERY.flank - 0.5, z0: -hd + CITY_BATTERY.parapet + 0.5, z1: hd - 0.65 });
        } else if (f === WORK_FAM.EARTH_BATTERY) {
          const rise = T.guns?.[0]?.y ?? (T.height - CITY_BATTERY.rise), hw = T.width * 0.5, hd = T.length * 0.5, inset = 0.7 + CITY_BATTERY.parapet + 0.45;
          decks.push({ piece: i, rise, y: floor + rise, x: px, z: pz, yaw: pyaw, kind: 'platform', shape: 'rect', x0: -hw + inset, x1: hw - inset, z0: -hd + inset, z1: hd - 0.95 });
        } else if (f === WORK_FAM.TORRE_BELEM) {
          const rise = T.guns?.[0]?.y ?? 6.4;
          decks.push({ piece: i, rise, y: floor + rise, x: px, z: pz, yaw: pyaw, kind: 'platform', shape: 'rect', x0: -6.0, x1: 6.0, z0: -8.0, z1: 1.4 });
        } else if (f === WORK_FAM.GUN_TOWER_ROUND) {
          const rise = T.guns?.[0]?.y ?? (T.height - CITY_BATTERY.rise);
          const r = Math.max(1.0, (T.width - 2 * CITY_ARTILLERY_TOWER.batter) * 0.5 - CITY_BATTERY.parapet - 0.45);
          decks.push({ piece: i, rise, y: floor + rise, x: px, z: pz, yaw: pyaw, kind: 'tower', shape: 'disk', r });
        } else if (f === WORK_FAM.GUN_TOWER_SQUARE) {
          const rise = T.guns?.[0]?.y ?? (T.height - CITY_BATTERY.rise);
          const h = Math.max(1.0, (T.width - 2 * CITY_ARTILLERY_TOWER.batter) * 0.5 - CITY_BATTERY.parapet - 0.45);
          decks.push({ piece: i, rise, y: floor + rise, x: px, z: pz, yaw: pyaw, kind: 'tower', shape: 'rect', x0: -h, x1: h, z0: -h, z1: h });
        } else if (f === WORK_FAM.WALL_TOWER) {
          const rise = T.height - 0.9, h = Math.max(0.8, T.width * 0.5 - 0.5 - 0.45);
          decks.push({ piece: i, rise, y: floor + rise, x: px, z: pz, yaw: pyaw, kind: 'tower', shape: 'rect', x0: -h, x1: h, z0: -h, z1: h });
        } else if (f === WORK_FAM.EARTH_BULWARK) {
          const rise = T.guns?.[0]?.y ?? (T.height - CITY_BATTERY.rise);
          const r = Math.max(1.2, (T.width - 2 * 0.65) * 0.5 - CITY_BATTERY.parapet - 0.45);
          decks.push({ piece: i, rise, y: floor + rise, x: px, z: pz, yaw: pyaw, kind: 'bastion', shape: 'disk', r });
        } else if (f === WORK_FAM.CORNER_BASTION) {
          const rise = T.guns?.[0]?.y ?? (T.height - CITY_BATTERY.rise);
          decks.push({ piece: i, rise, y: floor + rise, x: px, z: pz, yaw: pyaw, kind: 'bastion', shape: 'poly', points: cornerBastionWalkPoly(T.width) });
        } else if (f === WORK_FAM.CURTAIN) {
          const rise = T.height, hl = Math.max(0.5, T.length * 0.5 - 0.25);
          decks.push({ piece: i, rise, y: floor + rise, x: px, z: pz, yaw: pyaw, kind: 'curtain', shape: 'rect', x0: -0.05, x1: 0.85, z0: -hl, z1: hl });
        } else if (f === WORK_FAM.GATE) {
          const rise = T.height - 0.9, hw = Math.max(1.0, T.width * 0.5 - 0.9), hd = Math.max(0.35, T.length * 0.5 - 0.85);
          decks.push({ piece: i, rise, y: floor + rise, x: px, z: pz, yaw: pyaw, kind: 'gate-roof', shape: 'rect', x0: -hw, x1: hw, z0: -hd, z1: hd });
        }
      }
      if (form === 'enclosed' && isEarth && gateAt) {
        decks.push({ piece: -1, rise: 0, y: heightAt(gateAt.x, gateAt.z), x: gateAt.x, z: gateAt.z, yaw: Math.atan2(gateAt.nx, gateAt.nz), kind: 'gate-portal', shape: 'rect', x0: -3.2, x1: 3.2, z0: -1.2, z1: 1.2 });
      }
      // Each gun looks out of the side of the outline nearest it; and stands on its carriage there.
      const n = outline.length;
      for (const g of guns) {
        let best = Infinity;
        for (let i = 0; i < n; i++) {
          const [ax, az] = outline[i], [bx, bz] = outline[(i + 1) % n], L2 = (bx - ax) ** 2 + (bz - az) ** 2 || 1;
          const t = Math.max(0, Math.min(1, ((g.x - ax) * (bx - ax) + (g.z - az) * (bz - az)) / L2)), d = Math.hypot(ax + (bx - ax) * t - g.x, az + (bz - az) * t - g.z);
          if (d < best) { best = d; g.wall = i; }
        }
        g.piece = typedTypes.length;
        pushTyped(workGun, g.x, g.y, g.z, Math.atan2(-g.nx, -g.nz), 0.8, 0);
      }
      keep(footprint(x, z, work.w, work.d, yaw));
      return {
        kind: work.kind, form, name: work.name, place: place.name, role: work.role || '', side: work.side || '',
        x, y: heightAt(x, z), z, turn: yaw, w: work.w, d: work.d, outline, guns, decks, salients, gate: gateAt,
        types: [first, typedTypes.length], bore: workGunType.bore,
        ...(work.indigenous ? { indigenous: true, cultureId: work.cultureId ?? null } : {}),
      };
    };
    const backGate = (lx, lz) => { const [gx, gz] = at(lx, lz), [nx, nz] = toward(0, 1); gateAt = { x: gx, z: gz, nx, nz }; };

    if (landmark === 'torre_de_belem_manuelina') {
      const { T } = stand(CITY_TYPE.TORRE_BELEM, x, z);
      box(T.width / 2, -T.length / 2, T.length / 2);
      backGate(0, T.length / 2);
      return finish();
    }
    if (form === 'tower') {
      const f = tower(x, z, Math.min(work.w, work.d), 4 * CITY_TOWER.stage, 0.9, CITY_TYPE.WATCHTOWER);
      addFortSolid(f);
      for (const [lx, lz] of [[-f.w / 2, -f.d / 2], [f.w / 2, -f.d / 2], [f.w / 2, f.d / 2], [-f.w / 2, f.d / 2]]) outline.push(local(f, lx, lz));
      return finish();
    }
    if (form === 'battery') {
      if (isEarth) {
        const { T } = stand(CITY_TYPE.EARTH_BATTERY, x, z, yaw, 10);
        box(T.width / 2, -T.length / 2, T.length / 2);
        backGate(0, T.length / 2);
        return finish();
      }
      const id = cityVariant(CITY_TYPE.BATTERY, work.w, work.d), { T, floor } = stand(id, x, z);
      box(T.width / 2, -T.length / 2, T.length / 2);
      arm(cityBatteryGuns(T.width, T.length), x, floor, z, yaw);
      backGate(0, T.length / 2);
      return finish();
    }
    const gunTowers = work.round ? CITY_TYPE.GUN_TOWER_ROUND : CITY_TYPE.GUN_TOWER_SQUARE;
    if (form === 'artillery-tower') {
      // The tower, and the battery at its foot toward the water where it had one: the battery's gorge closed by the
      // tower's talus behind it.
      let back = work.d / 2, across = Math.min(work.w, work.d), towerZ = 0, front = -work.d / 2, broad = 0;
      if (work.battery) {
        const bid = cityVariant(CITY_TYPE.BATTERY, work.w, CITY_BATTERY.depths[0]), B = CITY_BUILDING_TYPES[bid], bz = -work.d / 2 + B.length / 2, [bx, bzw] = at(0, bz);
        const { floor } = stand(bid, bx, bzw);
        arm(cityBatteryGuns(B.width, B.length), bx, floor, bzw, yaw);
        across = Math.min(0.7 * work.w, work.d - B.length);
        const T = CITY_BUILDING_TYPES[cityVariant(gunTowers, across, across, CITY_ARTILLERY_TOWER.heights[1])];
        towerZ = bz + B.length / 2 + T.width / 2 - 1.2;
        broad = B.width / 2;
      }
      const id = cityVariant(gunTowers, across, across, CITY_ARTILLERY_TOWER.heights[1]), T = CITY_BUILDING_TYPES[id], [tx, tz] = at(0, towerZ);
      stand(id, tx, tz);
      back = towerZ + T.length / 2;
      if (!work.battery) front = towerZ - T.length / 2;
      box(Math.max(broad, T.width / 2), front, back);
      backGate(0, back);
      return finish();
    }
    const height = CITY_CURTAIN.height, out = (a, b) => [(a[0] + b[0]) / 2 - x, (a[1] + b[1]) / 2 - z];
    // The back curtain from a to b in two lengths either side of the gate in its middle.
    const gateCurtain = (a, b) => {
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], g = CITY_GATE.span / 2;
      fortCurtain(a[0], a[1], m[0] - u[0] * g, m[1] - u[1] * g, out(a, b), height, 0.86);
      fortCurtain(m[0] + u[0] * g, m[1] + u[1] * g, b[0], b[1], out(a, b), height, 0.86);
      const gyaw = Math.atan2(-u[1], u[0]), floor = heightAt(m[0], m[1]), f = footprint(m[0], m[1], CITY_GATE.span, CITY_GATE.thick, gyaw);
      blocks.push(m[0], floor, m[1], gyaw, CITY_GATE.span, CITY_GATE.thick, CITY_GATE.passage + CITY_GATE.chamber, 0, CITY_ROOF.FLAT + CITY_TYPED_ROOF, CITY_WALL.ASHLAR, 0.9, 0);
      keep(f);
      pushTyped(CITY_TYPE.GATE, m[0], floor, m[1], gyaw, 0.9);
      const [nx, nz] = toward(0, 1);
      gateAt = { x: m[0], z: m[1], nx, nz };
    };
    if (form === 'enclosed' && isEarth) {
      // An earth-and-timber stockade fort (Strachey's triangular James Fort of 1607, or a four-cornered colonial timber
      // fort): round earthen bulwarks at its corners, palisade stakes between them, and its gate in the river or back side.
      const B = CITY_BUILDING_TYPES[CITY_TYPE.EARTH_BULWARK], r = B.width / 2;
      const hx = Math.max(r + 6, work.w / 2 - r), hz = Math.max(r + 6, work.d / 2 - r);
      const tri = encloses === 'triangle';
      const localK = tri ? [[-hx, -hz], [hx, -hz], [0, hz]] : [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]];
      const corners = localK.map(([lx, lz]) => {
        const [px, pz] = at(lx, lz);
        stand(CITY_TYPE.EARTH_BULWARK, px, pz, yaw + Math.atan2(-lx, -lz), 10);
        outline.push([px, pz]);
        salients.push([px, pz]);
        return [px, pz];
      });
      const per = 3, unitM = per * NATIVE_PALISADE.stake, counts = NATIVE_PALISADE.stakes.map((st) => st / per), pWidth = CITY_BUILDING_TYPES[CITY_TYPE.PALISADE].width;
      const palisadeSpan = (ax, az, bx, bz) => {
        if (Math.hypot(bx - ax, bz - az) < 1) return;
        for (const run of sections(ax, az, bx, bz, { unit: unitM, counts, past: 0.1, cover: true, sink: 0.35 })) {
          const f = footprint(run.x, run.z, pWidth, 2 * run.half, run.yaw);
          const { floor, slope } = slopeRun(run);
          pushTyped(cityVariant(CITY_TYPE.PALISADE, null, 2 * run.half), run.x, floor, run.z, run.yaw, 0.5, 0, slope);
          keep(f); palisadeLengths++;
        }
      };
      const gateSide = gateKind === 'river' ? 0 : tri ? 1 : 2;
      for (let i = 0; i < corners.length; i++) {
        const a0 = corners[i], b0 = corners[(i + 1) % corners.length], L = Math.hypot(b0[0] - a0[0], b0[1] - a0[1]) || 1;
        const ux = (b0[0] - a0[0]) / L, uz = (b0[1] - a0[1]) / L, trim = Math.min(r - 0.6, L * 0.3);
        const a = [a0[0] + ux * trim, a0[1] + uz * trim], b = [b0[0] - ux * trim, b0[1] - uz * trim];
        if (i === gateSide) {
          const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], g = 2.2;
          palisadeSpan(a[0], a[1], m[0] - ux * g, m[1] - uz * g);
          palisadeSpan(m[0] + ux * g, m[1] + uz * g, b[0], b[1]);
          gateAt = { x: m[0], z: m[1], nx: uz, nz: -ux };
        } else {
          palisadeSpan(a[0], a[1], b[0], b[1]);
        }
      }
      return finish();
    }
    if (form === 'enclosed') {
      // A castle of the coast: a gun tower at each seaward corner, a wall tower at each landward, centred on the
      // corner; the curtain from corner to corner closes on each; a keep within where there is room for one.
      const want = (Math.min(work.w, work.d) - 4 * CITY_CURTAIN.bay) / 2, tid = cityVariant(gunTowers, want, want, CITY_ARTILLERY_TOWER.heights[0]), TT = CITY_BUILDING_TYPES[tid];
      const hx = work.w / 2 - TT.width / 2, hz = work.d / 2 - TT.width / 2;
      const corners = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]].map(([lx, lz]) => at(lx, lz));
      corners.forEach(([px, pz], k) => { if (k < 2) stand(tid, px, pz); else addFortSolid(tower(px, pz, CITY_TOWER.sides[1], height + 3.5, 0.88)); outline.push([px, pz]); });
      for (const [a, b] of [[corners[0], corners[1]], [corners[1], corners[2]], [corners[3], corners[0]]]) fortCurtain(a[0], a[1], b[0], b[1], out(a, b), height, 0.84 + rr() * 0.1);
      gateCurtain(corners[2], corners[3]);
      const room = Math.min(2 * hx, 2 * hz) - TT.width - 4;
      if (room >= CITY_KEEP.sides[0] - 0.7) { const kf = tower(x, z, room, 18, 0.95, CITY_TYPE.KEEP); occupy(kf); addFortSolid(kf); }
      return finish();
    }
    // A bastioned work or a citadel: the largest bastions that leave its back curtain room for its gate, one at each
    // corner turned so its curtains run from it along the work's sides; the curtain between each two from flank root to
    // flank root; quarters along its left curtain.
    let bays = CITY_CORNER_BASTION.faces[0];
    for (const b of [...CITY_CORNER_BASTION.faces].reverse()) {
      const P = cityCornerBastionPlan(b);
      if (Math.min(work.w, work.d) - 2 * P.s - 2 * P.F >= 2 * CITY_GATE.reach + CITY_GATE.span + 2) { bays = b; break; }
    }
    const P = cityCornerBastionPlan(bays), bid = cityCornerBastionType(bays, height), hx = work.w / 2 - P.s, hz = work.d / 2 - P.s;
    const K = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]].map(([lx, lz]) => at(lx, lz));
    const unit = (a, b) => { const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / L, (b[1] - a[1]) / L]; };
    K.forEach((corner, i) => {
      const next = unit(corner, K[(i + 1) % 4]), prev = unit(corner, K[(i + 3) % 4]);
      // The type's curtains run along +x and +z from its corner: +x along whichever of the two has the other on its left.
      const [ax, az] = -next[1] * prev[0] + next[0] * prev[1] > 0 ? next : prev, turn = Math.atan2(-az, ax), [bx, bz] = [-az, ax];
      const mid = (P.F - P.s) / 2, T = CITY_BUILDING_TYPES[bid], f = footprint(corner[0] + mid * (ax + bx), corner[1] + mid * (az + bz), P.F + P.s, P.F + P.s, turn);
      const floor = pushBlock(f, T.height, 0, CITY_ROOF.FLAT + CITY_TYPED_ROOF, CITY_WALL.ASHLAR, tone);
      pushTyped(bid, corner[0], floor, corner[1], turn, tone);
      keep(f); occupy(f); addFortSolid(f);
      arm(T.guns, corner[0], floor, corner[1], turn);
      const salient = [corner[0] - P.s * (next[0] + prev[0]), corner[1] - P.s * (next[1] + prev[1])];
      outline.push([corner[0] + P.F * (prev[0] - next[0]), corner[1] + P.F * (prev[1] - next[1])], salient, [corner[0] + P.F * (next[0] - prev[0]), corner[1] + P.F * (next[1] - prev[1])]);
      salients.push(salient);
    });
    for (let i = 0; i < 4; i++) {
      const a0 = K[i], b0 = K[(i + 1) % 4], u = unit(a0, b0), a = [a0[0] + u[0] * P.F, a0[1] + u[1] * P.F], b = [b0[0] - u[0] * P.F, b0[1] - u[1] * P.F];
      if (i === 2) gateCurtain(a, b); else fortCurtain(a[0], a[1], b[0], b[1], out(a0, b0), height, 0.84 + rr() * 0.1);
    }
    {
      const id = cityVariant(CITY_TYPE.HALL, CITY_HALL.widths[0], 2 * hz - 2 * CITY_CURTAIN.thick - 4), T = CITY_BUILDING_TYPES[id];
      const [hxw, hzw] = at(-hx + CITY_CURTAIN.thick + 1 + T.width / 2, 0), f = footprint(hxw, hzw, T.width, T.length, yaw);
      const floor = pushBlock(f, T.height, CITY_HALL.roof, CITY_ROOF.HIP + CITY_TYPED_ROOF, CITY_WALL.HOUSE, 0.9);
      pushTyped(id, hxw, floor, hzw, yaw, 0.9);
      keep(f); occupy(f); addFortSolid(f);
    }
    return finish();
  };
  for (const place of places) for (const work of place.works ?? []) {
    workAt.add(workKey(ox + work.x, oz + work.z));
    if (!work.castle) workRecords.push(standWorkOf(place, work));
  }
  // Clip any street, road, or lane that pierces a historical coastal fort, gun tower, or battery stood above so no
  // carriageway ever passes straight through masonry, then rebuild segs and placeSegs 1:1.
  if (fortSolidCount > 0) {
    const fortGates = workRecords.map((w) => w.gate).filter(Boolean);
    const nearFortGate = (px, pz) => fortGates.some((g) => Math.hypot(g.x - px, g.z - pz) <= 4.0);
    const hitsFort = (px, pz, pad) => !nearFortGate(px, pz) && fortSolids.some(px, pz, 28 + pad, (o) => rectDist(o, px, pz) < pad);
    const segHitsFort = (ax, az, bx, bz, pad) => {
      const mx = 0.5 * (ax + bx), mz = 0.5 * (az + bz);
      if (nearFortGate(mx, mz)) return false;
      const reach = 0.5 * Math.hypot(bx - ax, bz - az) + 28 + pad;
      return fortSolids.some(mx, mz, reach, (o) => segRectDist(o, ax, az, bx, bz) < pad);
    };
    const clipLineByForts = (pts, hw, vertexPaved = null, minArcM = 2.5) => {
      const pad = Math.min(1.6, hw * 0.65) + 0.65;
      let anyHit = false;
      for (let i = 1; i < pts.length; i++) {
        if (segHitsFort(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], pad)) { anyHit = true; break; }
      }
      if (!anyHit) return [{ pts, vertexPaved }];
      const dense = [], densePaved = vertexPaved ? [] : null;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i], pv = vertexPaved ? vertexPaved[i] : 0;
        if (i > 0) {
          const q = pts[i - 1], qv = vertexPaved ? vertexPaved[i - 1] : 0, segL = Math.hypot(p[0] - q[0], p[1] - q[1]);
          if (segL > 2.2) {
            const steps = Math.ceil(segL / 2.2);
            for (let s = 1; s < steps; s++) {
              const t = s / steps;
              dense.push([q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t]);
              if (densePaved) densePaved.push(qv + (pv - qv) * t);
            }
          }
        }
        dense.push(p);
        if (densePaved) densePaved.push(pv);
      }
      const pieces = [];
      let run = [], runPv = densePaved ? [] : null;
      const flush = () => {
        if (run.length >= 2 && polylineArc(run) >= minArcM) {
          pieces.push({ pts: run, vertexPaved: runPv ? Float32Array.from(runPv) : null });
        }
        run = [];
        if (runPv) runPv = [];
      };
      for (let i = 0; i < dense.length; i++) {
        const p = dense[i];
        if (hitsFort(p[0], p[1], pad)) { flush(); continue; }
        if (run.length > 0) {
          const prev = run[run.length - 1];
          if (segHitsFort(prev[0], prev[1], p[0], p[1], pad * 0.85)) flush();
        }
        run.push(p);
        if (runPv) runPv.push(densePaved[i]);
      }
      flush();
      return pieces;
    };
    const nextStreets = [], nextRoads = [], nextLanes = [], nextLanesLocal = [];
    for (const st of streets) {
      for (const piece of clipLineByForts(st.pts, st.hw, st.vertexPaved, 2.5)) {
        const vp = piece.vertexPaved;
        let pvSum = 0;
        if (vp) for (let i = 0; i < vp.length; i++) pvSum += vp[i];
        nextStreets.push({ ...st, pts: piece.pts, vertexPaved: vp, paved: vp?.length ? pvSum / vp.length : st.paved });
      }
    }
    for (const line of roads) {
      const hw = line.hw ?? 2.6;
      for (const piece of clipLineByForts(line, hw, null, 4.0)) {
        piece.pts.hw = hw;
        piece.pts.cond = line.cond ?? 1;
        nextRoads.push(piece.pts);
      }
    }
    for (const [ax, az, bx, bz] of sanitizedLanes) {
      for (const piece of clipLineByForts([[ax, az], [bx, bz]], 1.15, null, 2.5)) {
        for (let j = 1; j < piece.pts.length; j++) {
          const [px, pz] = piece.pts[j - 1], [qx, qz] = piece.pts[j];
          nextLanes.push([px, pz, qx, qz]);
          nextLanesLocal.push(px - ox, pz - oz, qx - ox, qz - oz);
        }
      }
    }
    streets.splice(0, streets.length, ...nextStreets);
    roads.splice(0, roads.length, ...nextRoads);
    sanitizedLanes.splice(0, sanitizedLanes.length, ...nextLanes);
    sanitizedLanesLocal.splice(0, sanitizedLanesLocal.length, ...nextLanesLocal);
    segs = makeHash(24);
    for (let at = 0; at < placeSegs.length; at++) placeSegs[at] = [];
    for (const st of streets) {
      const pts = st.pts;
      for (let i = 1; i < pts.length; i++) {
        const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
        const seg = { ax, az, bx, bz, hw: st.hw, place: st.place, kind: st.kind, isEnd0: i === 1, isEnd1: i === pts.length - 1, streetRef: st };
        segs.add(seg, Math.min(ax, bx) - st.hw, Math.min(az, bz) - st.hw, Math.max(ax, bx) + st.hw, Math.max(az, bz) + st.hw);
        placeSegs[st.place].push(seg);
      }
    }
    for (const line of roads) {
      const hw = line.hw ?? 2.6;
      for (let i = 1; i < line.length; i++) {
        const [ax, az] = line[i - 1], [bx, bz] = line[i];
        segs.add({ ax, az, bx, bz, hw, road: true, cond: line.cond ?? 1 }, Math.min(ax, bx) - hw, Math.min(az, bz) - hw, Math.max(ax, bx) + hw, Math.max(az, bz) + hw);
      }
    }
    for (const [ax, az, bx, bz] of sanitizedLanes) {
      const hw = 1.15;
      segs.add({ ax, az, bx, bz, hw, lane: true }, Math.min(ax, bx) - hw, Math.min(az, bz) - hw, Math.max(ax, bx) + hw, Math.max(az, bz) + hw);
    }
  }

  /* ---- the waterfront: the seat's quay, its moles, slipway and careening shed, and a quay to each other harbour ---- */
  // Laid along the shore nearest each (js/board-waterfront.js) after the works, which hold their ground, and before the
  // model's buildings, which stand clear of it.
  const shoreField = distanceTo(wet, grid.n, grid.step), shoreAt = (x, z) => fieldAt(shoreField, grid, x, z);
  const indig = port?.indigenousSettlement ?? null;
  const sovereign = Boolean(port?.sovereignPolity || indig?.isSovereignPolity);
  const tideEnv = regionalTideEnvelope(region?.lat ?? 38.7, region?.lon ?? -9.1);
  const waterfront = [], quaysOf = places.map(() => []);
  places.forEach((place, at) => {
    if (at > 0 && !place.harbour) return;
    for (const record of layBoardWaterfront({ place, seat: at === 0, sovereign: at === 0 && sovereign, springHighWaterM: tideEnv.springHighWaterM, heightAt, inlandAt: shoreAt, inside, taken, channelUnder, keep, occupy, pushBlock, pushTyped, typedTypes, rr })) {
      waterfront.push({ ...record, place: place.name, seat: at === 0 });
      if (record.kind === 'quay') quaysOf[at].push(record);
      if (at === 0 && (record.kind === 'slipway' || record.kind === 'shed')) {
        emitChimneySmoke(record.x, (record.y ?? heightAt(record.x, record.z)) + 2.6, record.z, 0.62, 7.1 + waterfront.length * 0.41, 14);
      }
    }
  });
  // A fortified or sovereign Indigenous nation raises an earth-and-timber coastal artillery redoubt beside its landing,
  // armed with captured cannon and manned by its own people (js/indigenous-sovereignty.js, js/crew.js).
  if (seat?.earthen && (indig?.fortified || sovereign) && !workRecords.some((w) => w.indigenous)) {
    const landing = waterfront.find((w) => w.seat) ?? seat;
    const toShore = (px, pz) => {
      const e = 4, gx = shoreAt(px + e, pz) - shoreAt(px - e, pz), gz = shoreAt(px, pz + e) - shoreAt(px, pz - e), L = Math.hypot(gx, gz);
      return L > 1e-4 ? [-gx / L, -gz / L] : null;
    };
    const w0 = toShore(landing.x, landing.z);
    if (w0) {
      const dir = [-w0[1], w0[0]], BT = CITY_BUILDING_TYPES[CITY_TYPE.EARTH_BATTERY];
      for (const off of [52, -52, 80, -80, 112, -112]) {
        let rx = landing.x + dir[0] * off, rz = landing.z + dir[1] * off;
        for (let s = 0; s < 6; s++) {
          const w = toShore(rx, rz);
          if (!w) break;
          const err = shoreAt(rx, rz) - (BT.length / 2 + 6);
          if (Math.abs(err) < 0.2) break;
          rx += w[0] * err; rz += w[1] * err;
        }
        const w = toShore(rx, rz);
        if (!w || !inside(rx, rz, 28) || heightAt(rx, rz) < 0.8 || heightAt(rx, rz) > 14) continue;
        const ryaw = Math.atan2(-w[0], -w[1]), rf = footprint(rx, rz, BT.width, BT.length, ryaw);
        if (taken(rf, 2)) continue;
        workRecords.push(standWorkOf(seat, {
          kind: 'battery', form: 'battery', earth: true, indigenous: true, cultureId: indig?.cultureId ?? null,
          name: `${indig?.shortName || seat.name} Coastal Redoubt`,
          x: rx - ox, z: rz - oz, w: BT.width, d: BT.length, turn: ryaw, role: 'waterfront', side: '',
        }));
        break;
      }
    }
  }
  // The buildings the place's record pins at their sites (js/place-landmarks.js), clear of the waterfront and before
  // the model's own, which stand clear of them.
  const landmarkBlocked = (f) => hitsRiverCorridor(f, 0.5) || segs.some(
    f.x, f.z, Math.hypot(f.w, f.d) * 0.5 + 10,
    (g) => (g.road || g.lane || g.kind === 'road' || g.kind === 'mstreet' || g.kind === 'street' || g.kind === 'grid' || g.kind === 'wallst' || g.kind === 'lane' || g.kind === 'alley') && segRectDist(f, g.ax, g.az, g.bx, g.bz) < g.hw + 0.5,
  );
  const landmarks = layPlaceLandmarks({ port: baked.port, year: baked.year ?? region.year ?? 1550, region, heightAt, inlandAt: shoreAt, inside, taken, blocked: landmarkBlocked, keep, occupy, seatBlock, pushBlock, pushTyped, typedTypes, rr });

  /* ---- buildings: each one the model stood, as this game's type of that size, turned to its street ---- */
  const { count, stand, form, kinds, names = null, name: nameOf = null, trades = null, trade: tradeOf = null } = board.buildings, arches = board.arches;
  const market = board.quarters?.indexOf('market') ?? -1, quarter = board.buildings.quarter ?? null;
  let houses = 0, fronts = 0, stalls = 0;
  const works = board.works ?? {}, stateOf = board.buildings.state ?? null, metaOf = board.buildings.meta ?? null, wheelOf = new Map();
  for (let w = 0; w + 2 < (works.wheels?.length ?? 0); w += 3) wheelOf.set(works.wheels[w], [ox + works.wheels[w + 1], oz + works.wheels[w + 2]]);
  const built = { thatched: 0, native: 0, palisade: palisadeLengths, roadBridges: 0, dams: 0, windmills: 0, watermills: 0, wheels: 0, stores: 0, sheds: 0, halls: 0, others: 0, ruins: 0, fences: 0, bridges: 0, yards: 0, graves: 0, cairns: 0, tents: 0, standards: 0, scaffolds: 0 };
  // Per-building maintenance bitfield (bit 0 = vacant, bit 1 = weathered/worn, bit 2 = freshly repaired) packed into
  // upper multiples of 16 of `tone` (js/wgsl/city-continuum.js & js/wgsl/terrain.js). Falls back cleanly on pre-baked JSON.
  const maintCodeOf = (k, allowSynth = true) => {
    if (metaOf && k >= 0 && k < metaOf.length) {
      const m = metaOf[k] >>> 0;
      const vacYrs = m & 63;
      const occupied = (m & 64) !== 0;
      const repairActive = (m & 256) !== 0;
      const roofMaintained = (m & 512) !== 0;
      return (!occupied ? 1 : 0) | (((vacYrs >= 2 || !roofMaintained) && !repairActive) ? 2 : 0) | (repairActive ? 4 : 0);
    }
    if (!allowSynth) return 0;
    const u = boardHashUnit(k, 83);
    if (u < 0.06) return 1 | 2;
    if (u < 0.20) return 2;
    if (u > 0.94) return 4;
    return 0;
  };
  const addMaintTone = (baseTone, code) => (code > 0 && baseTone >= 0 && baseTone < 10.5 ? baseTone + code * 16 : baseTone);
  // Aggregate unpacked per-building storeFill (bits 10..12 of buildings.meta) per place when place.storeFill wasn't pre-set.
  if (metaOf && kinds) {
    const sfSum = new Float64Array(places.length), sfCnt = new Int32Array(places.length);
    for (let k = 0; k < count && k < metaOf.length; k++) {
      const pi = kinds[k * 6];
      const arch = arches[kinds[k * 6 + 1]];
      if (pi >= 0 && pi < places.length && (arch === 'warehouse' || arch === 'granary' || arch === 'wharf' || arch === 'market' || arch === 'shop' || arch === 'guildhall')) {
        const fill = ((metaOf[k] >>> 10) & 7) / 7;
        sfSum[pi] += fill;
        sfCnt[pi]++;
      }
    }
    for (let pi = 0; pi < places.length; pi++) {
      if (sfCnt[pi] > 0 && !Number.isFinite(places[pi].storeFill)) {
        places[pi].storeFill = sfSum[pi] / sfCnt[pi];
      }
    }
  }
  const registerBuildingActivity = (k, at, floor, height, arch, maintCode) => {
    if ((maintCode & 1) !== 0) return;
    const hasMeta = Boolean(metaOf && k >= 0 && k < metaOf.length);
    // Bit 7 (128) of buildings.meta is live C&C `craftWorking` (active smithy/bakery/dyer work).
    const craftWorking = hasMeta ? (metaOf[k] & 128) !== 0 : true;
    const isForge = arch === 'smithy' || arch === 'bakery';
    const isHearth = arch === 'tavern' || arch === 'inn' || arch === 'dyer';
    if (isForge) {
      if (craftWorking) {
        const [fxDoor, fzDoor] = local(at, 0, -(at.d * 0.5 + 0.65));
        if (forgeLights.length < 28) forgeLights.push({ x: fxDoor, y: floor + 1.65, z: fzDoor, arch });
        emitChimneySmoke(at.x, floor + height + 0.45, at.z, arch === 'smithy' ? 0.88 : 0.78, (k % 89) * 0.19 + 2.3, 18, true);
      } else {
        // Banked hearth when workshop is idle: gentle wisp, no roaring forge glow.
        emitChimneySmoke(at.x, floor + height + 0.45, at.z, 0.24, (k % 89) * 0.19 + 2.3, 28, true);
      }
    } else if (isHearth) {
      const workFlag = arch === 'dyer';
      const mult = workFlag && !craftWorking ? 0.35 : 1.0;
      emitChimneySmoke(at.x, floor + height + 0.40, at.z, 0.64 * mult, (k % 83) * 0.23 + 4.1, 28, workFlag);
    } else if (arch === 'house' || arch === 'burgher' || arch === 'shop') {
      const dSeat = Math.hypot(at.x - seat.x, at.z - seat.z);
      if (dSeat < Math.max(240, (seat.reach || 240) * 1.05)) {
        emitChimneySmoke(at.x, floor + height + 0.35, at.z, 0.46, (k % 97) * 0.17 + 0.9, 44, false);
      }
    }
  };
  // The wash of a house, its own from where it stands in the model's list.
  const washOf = (k) => { const hue = k < count ? form[k * 3 + 2] : -1; return BOARD_HOUSE_TINTS[Math.floor(boardHashUnit(k, 23) * BOARD_HOUSE_TINTS.length)] + 0.2 + 0.75 * (hue > 0 && hue < 1 ? hue : boardHashUnit(k, 31)); };
  // A thing of the street: a type stood as it is written, with no block of its own; of its family, the one as broad
  // as `across` if that is asked.
  const furnish = (type, x, y, z, yaw, paint, tone, across = null) => pushTyped(cityVariant(type, across), x, y, z, yaw, paint + 0.3 + 0.65 * tone, 0);
  const placeWallRadiusAt = (pl, wx, wz) => {
    const rad = pl?.wall?.rad;
    if (!rad?.length) return pl?.reach || pl?.radius || Infinity;
    const n = rad.length, a = Math.atan2(wz - pl.z, wx - pl.x) / (2 * Math.PI) * n, i = Math.floor(a), f = a - i;
    return rad[((i % n) + n) % n] * (1 - f) + rad[(((i + 1) % n) + n) % n] * f;
  };
  const royalAnchors = [];
  for (const pl of places) {
    if (pl?.castle?.keep) royalAnchors.push({ x: ox + pl.castle.keep.x, z: oz + pl.castle.keep.z });
  }
  if (seat?.kind === 'capital') royalAnchors.push({ x: seat.x, z: seat.z });
  const nearRoyalOrKeep = (wx, wz) => {
    for (let i = 0; i < royalAnchors.length; i++) {
      if (Math.hypot(wx - royalAnchors[i].x, wz - royalAnchors[i].z) <= 180) return true;
    }
    return false;
  };

  const wayClearance = (fp) => {
    let minC = Infinity, pushX = 0, pushZ = 0, roadHit = false;
    let minRiverC = Infinity, riverPushX = 0, riverPushZ = 0;
    const Reach = Math.hypot(fp.w, fp.d) * 0.5 + 22;
    const dirFromSeg = (g) => {
      const dx = g.bx - g.ax, dz = g.bz - g.az, l2 = dx * dx + dz * dz;
      const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((fp.x - g.ax) * dx + (fp.z - g.az) * dz) / l2)) : 0;
      const px = g.ax + dx * t, pz = g.az + dz * t, ox0 = fp.x - px, oz0 = fp.z - pz, L = Math.hypot(ox0, oz0);
      if (L > 1e-4) return [ox0 / L, oz0 / L];
      if (l2 > 1e-4) { const inv = 1 / Math.sqrt(l2); return [-dz * inv, dx * inv]; }
      return [0, 0];
    };
    segs.some(fp.x, fp.z, Reach, (g) => {
      let ax = g.ax, az = g.az, bx = g.bx, bz = g.bz;
      // Church and mill access alleys start right at the building face in Castle & Commons: ignore the terminal 2.5 m
      // stub of a narrow dead-end alley/lane so churches and mills are not nudged or dropped by their own doorway path.
      if ((g.kind === 'alley' || g.kind === 'lane') && g.hw <= 1.55 && (g.isEnd0 || g.isEnd1)) {
        const dx = bx - ax, dz = bz - az, L = Math.hypot(dx, dz);
        const trim0 = g.isEnd0 ? 2.5 : 0, trim1 = g.isEnd1 ? 2.5 : 0;
        if (L <= trim0 + trim1 + 0.25) return false;
        const ux = dx / L, uz = dz / L;
        ax += ux * trim0; az += uz * trim0;
        bx -= ux * trim1; bz -= uz * trim1;
      }
      const c = segRectDist(fp, ax, az, bx, bz) - g.hw;
      if (c < minC) {
        minC = c;
        roadHit = Boolean(g.road);
        [pushX, pushZ] = dirFromSeg(g);
      }
      return false;
    });
    riverSegs.some(fp.x, fp.z, Reach, (g) => {
      const c = segRectDist(fp, g.ax, g.az, g.bx, g.bz) - g.hw;
      if (c < minRiverC) {
        minRiverC = c;
        [riverPushX, riverPushZ] = dirFromSeg(g);
      }
      if (c < minC) {
        minC = c;
        roadHit = false;
        [pushX, pushZ] = dirFromSeg(g);
      }
      return false;
    });
    return { clearance: minC, pushX, pushZ, roadHit, riverClearance: minRiverC, riverPushX, riverPushZ };
  };
  const nudgeClearOfWays = (fp, { minClear = -0.05, dropBelow = -0.25, steps = [0.6, 1.3, 2.2, 3.4, 5.0, 7.0, 9.5], allowRiver = false } = {}) => {
    let cur = fp, wc = wayClearance(cur);
    if (wc.clearance >= minClear && (allowRiver || !hitsRiverCorridor(cur, 0))) return { fp: cur, dx: 0, dz: 0, ok: true };
    const dirs = [[wc.pushX, wc.pushZ]];
    if (wc.pushX || wc.pushZ) dirs.push([wc.pushZ, -wc.pushX], [-wc.pushZ, wc.pushX]);
    for (const [dx0, dz0] of dirs) {
      if (!(dx0 || dz0)) continue;
      for (const step of steps) {
        const cx = fp.x + dx0 * step, cz = fp.z + dz0 * step;
        if (!inside(cx, cz, 12) || heightAt(cx, cz) < BOARD_DRY_M) continue;
        const cand = footprint(cx, cz, fp.w, fp.d, fp.yaw);
        if (taken(cand, 0.55) || overlapsPlaced(cand, 0.20) || (!allowRiver && hitsRiverCorridor(cand, 0))) continue;
        const nextWc = wayClearance(cand);
        if (nextWc.clearance > wc.clearance + 0.12) {
          cur = cand; wc = nextWc;
          if (wc.clearance >= minClear) return { fp: cur, dx: cur.x - fp.x, dz: cur.z - fp.z, ok: true };
        }
      }
    }
    return { fp: cur, dx: cur.x - fp.x, dz: cur.z - fp.z, ok: wc.clearance >= dropBelow && (allowRiver || !hitsRiverCorridor(cur, 0)) };
  };

  // The street front of a house of trade: fixed to its front wall (`f`, the house as it is drawn), hung out over the street.
  // Enforces vertical pentice-vs-sign separation on low 1-storey facades and real street-width / opposing-sign clearance
  // so signs never disappear inside low awnings or clip into opposing walls or adjacent shops.
  const frontOverhangs = makeHash(8);
  const standFront = (k, f, floor, wallH, extraMural = false) => {
    const arch = arches[kinds[k * 6 + 1]], look = BOARD_STREETFRONT[arch === 'burgher' && quarter && quarter[k] === market ? 'shop' : arch];
    if (!look) return;
    // Suppress urban retail shop-awnings on extra-mural country road spokes; wayside inns/smithies keep only signs or bushes.
    if (extraMural && !look.sign && !look.bush) return;
    const hue = form[k * 3 + 2], hu = hue > 0 && hue < 1 ? hue : boardHashUnit(k, 31), side = hu > 0.5 ? 1 : -1;
    // Measure clear corridor depth in front of this facade against standing buildings, walls, AND street width in `segs`.
    const pointHitsOther = (px, pz, pad = 0.65) => (
      hitsClosedWall(px, pz, pad)
      || solids.some(px, pz, 28, (o) => o !== f && rectDist(o, px, pz) < pad)
      || placed.some(px, pz, 24, (o) => o !== f && rectDist(o, px, pz) < pad)
    );
    let frontClear = 5.0;
    for (const d of [0.8, 1.4, 2.0, 2.6, 3.2, 3.8, 4.4]) {
      const [px, pz] = local(f, 0, -f.d / 2 - d);
      if (pointHitsOther(px, pz, 0.35)) { frontClear = d; break; }
    }
    const [fx1, fz1] = local(f, 0, -f.d / 2 - 1.1);
    let streetSpan = 5.0;
    if (!inSquare(fx1, fz1, 2.5)) {
      let bestD = 3.2, nearHw = 2.5;
      segs.some(fx1, fz1, 5.0, (g) => {
        const d = segDist(fx1, fz1, g.ax, g.az, g.bx, g.bz);
        if (d < bestD) { bestD = d; nearHw = g.hw || 1.2; }
        return false;
      });
      if (bestD < 3.2) streetSpan = nearHw * 2 + 0.6;
    }
    const effClear = Math.min(frontClear, streetSpan);
    // A hanging sign spans [signY - 0.90, signY + 0.14] at z = [-1.68, 0]; a pentice spans [penticeY - 0.24, penticeY + 0.10]
    // at z = [-1.40, 0]. On low 1-storey buildings (wallH < 3.90 m), omit the pentice completely so awnings never bury
    // trade signs or clog narrow lanes, and bolt the sign bracket directly to the wall/eaves timber (never floating up
    // through a sloping thatch roof!). On taller 2+ storey facades, hang the sign cleanly ABOVE the pentice roof.
    const penticeY = Math.min(BOARD_PENTICE_M, Math.max(2.28, wallH - 0.72));
    const canCoexist = wallH >= 3.90;
    const signY = (look.awn && !extraMural && canCoexist)
      ? Math.min(4.15, Math.max(penticeY + 1.08, wallH - 0.28))
      : Math.min(BOARD_SIGN_M, Math.max(2.32, wallH - 0.06));
    const stakeY = Math.min(BOARD_STAKE_M, Math.max(2.38, wallH - 0.08));
    let added = false;
    // 1. Place the trade sign first (highest street readability) in the clearest unobstructed lateral slot,
    //    leaving >= 0.75 m tip clearance for opposite-house roof eaves overhangs across tight alleys.
    let signSlot = null;
    if (look.sign && effClear >= 2.45) {
      const named = names && nameOf ? nameOf[k] : -1, worked = trades && tradeOf ? tradeOf[k] : -1;
      const sign = signPictureOf(named >= 0 ? names[named] : '', arch, worked >= 0 ? trades[worked] : null);
      const { field, ink } = sign ? boardSignPaints(look.sign, sign.tincture, boardHashUnit(k, 79)) : { field: look.sign, ink: 0 };
      const candX = [f.w * 0.36 * side, -f.w * 0.36 * side, 0];
      for (const xo of candX) {
        const [bx, bz] = local(f, xo, -f.d / 2 - 1.15);
        const [tx, tz] = local(f, xo, -f.d / 2 - 1.65);
        if (pointHitsOther(bx, bz, 0.78) || pointHitsOther(tx, tz, 0.75)) continue;
        // Stagger against opposing or neighboring signs/stakes so signs never block or clip each other.
        if (frontOverhangs.some(bx, bz, 2.2, (oh) => oh.kind !== 'pentice' && Math.hypot(oh.x - bx, oh.z - bz) < 1.85 && Math.abs(oh.y - (floor + signY)) < 1.35)) continue;
        const [x, z] = local(f, xo, -f.d / 2);
        furnish(CITY_TYPE.SIGN, x, floor + signY, z, f.yaw, field, boardHashUnit(k, 71));
        if (sign) furnish(citySignPictureType(sign.picture), x, floor + signY, z, f.yaw, ink, 0.9);
        frontOverhangs.add({ kind: 'sign', x: bx, y: floor + signY, z: bz }, bx - 1.2, bz - 1.2, bx + 1.2, bz + 1.2);
        signSlot = xo;
        added = true;
        break;
      }
    }
    // 2. Place shop pentice only on 2+ storey facades (wallH >= 3.90) with generous street width (>= 3.4 m).
    if (look.awn && !extraMural && canCoexist && effClear >= 3.4) {
      const [px, pz] = local(f, 0, -f.d / 2 - 0.95);
      const [ex, ez] = local(f, 0, -f.d / 2 - 1.45);
      if (!pointHitsOther(ex, ez, 0.45) && !frontOverhangs.some(px, pz, 2.4, (oh) => oh.kind === 'pentice' && Math.hypot(oh.x - px, oh.z - pz) < 2.1)) {
        const [x, z] = local(f, 0, -f.d / 2);
        furnish(CITY_TYPE.PENTICE, x, floor + penticeY, z, f.yaw, look.awn === true ? BOARD_CLOTHS[Math.floor(hu * 5)] : look.awn, boardHashUnit(k, 67), f.w - CITY_PENTICE.inset);
        frontOverhangs.add({ kind: 'pentice', x: px, y: floor + penticeY, z: pz }, px - 1.6, pz - 1.6, px + 1.6, pz + 1.6);
        added = true;
      }
    }
    // 3. Place ale-stake on the side opposite the sign when street room clears its 2.1 m pole.
    if (look.bush && effClear >= 2.5) {
      const xo = signSlot !== null && Math.abs(signSlot) > 0.1 ? -signSlot : -f.w * 0.36 * side;
      const [bx, bz] = local(f, xo, -f.d / 2 - 1.75);
      if (!pointHitsOther(bx, bz, 0.45) && !frontOverhangs.some(bx, bz, 2.2, (oh) => oh.kind !== 'pentice' && Math.hypot(oh.x - bx, oh.z - bz) < 1.7)) {
        const [x, z] = local(f, xo, -f.d / 2);
        furnish(CITY_TYPE.ALE_STAKE, x, floor + stakeY, z, f.yaw, CITY_PAINT.GREEN, boardHashUnit(k, 73));
        frontOverhangs.add({ kind: 'stake', x: bx, y: floor + stakeY, z: bz }, bx - 1.2, bz - 1.2, bx + 1.2, bz + 1.2);
        added = true;
      }
    }
    if (added) fronts++;
  };
  const regionalArchStyle = regionalArchitectureStyleFor(baked?.port ?? port?.id ?? region?.id, region);
  // A house on its plot `f`: of its storeys, ridge and manner, the size that best fills the plot, fronted on its street.
  // Regional global ports (Islamic/Swahili, Venetian, Monsoon Indo-Portuguese, Japanese Machiya) stand their own
  // vernacular residential types from the City Continuum rather than European gabled houses.
  const standHouse = (k, f, storeys, toStreet, mannered = true, { extraMural = false, royalProximity = false } = {}) => {
    let type, T, rawAt, eaves = false, isRegionalHouse = false;
    if (regionalArchStyle !== 'european') {
      const portIdLower = String(baked?.port ?? port?.id ?? region?.id ?? '').toLowerCase();
      // 1550s Ottoman Istanbul blends flat-roofed courtyard stone houses with pitched terracotta-roofed timber konaks
      // (no Persian Gulf badgirs on the temperate Bosphorus!), whereas Hormuz/Alexandria/Swahili lean heavily on badgirs.
      if (regionalArchStyle === 'islamic' && portIdLower === 'istanbul' && boardHashUnit(k, 49) < 0.38) {
        eaves = boardHashUnit(k, 47) < (f.w >= f.d * 0.8 ? 0.85 : 0.5);
        ({ type, T, at: rawAt } = fit(cityHouseType(extraMural ? 1 : Math.min(3, Math.max(2, storeys)), eaves, boardHashUnit(k, 53)), f, toStreet));
      } else {
        isRegionalHouse = true;
        let regFamily = CITY_TYPE.ISLAMIC_COURTYARD_HOUSE;
        if (regionalArchStyle === 'islamic') {
          const useBadgir = /hormuz|alexandria|kilwa|mombasa/.test(portIdLower)
            ? boardHashUnit(k, 49) < 0.42
            : (portIdLower === 'istanbul' ? false : boardHashUnit(k, 49) < 0.18);
          regFamily = useBadgir ? CITY_TYPE.ISLAMIC_BADGIR_HOUSE : CITY_TYPE.ISLAMIC_COURTYARD_HOUSE;
        } else if (regionalArchStyle === 'venetian') {
          regFamily = CITY_TYPE.VENETIAN_TOWNHOUSE;
        } else if (regionalArchStyle === 'monsoon') {
          regFamily = CITY_TYPE.MONSOON_VERANDA_HOUSE;
        } else if (regionalArchStyle === 'east-asian') {
          regFamily = CITY_TYPE.MACHIYA_TOWNHOUSE;
        }
        ({ type, T, at: rawAt } = fit(regFamily, f, toStreet));
      }
    } else {
      // A broad front keeps its eaves to the street; a narrow, deep plot more often turns its gable to it.
      eaves = boardHashUnit(k, 47) < (f.w >= f.d * 0.8 ? 0.85 : 0.5);
      ({ type, T, at: rawAt } = fit(cityHouseType(extraMural ? 1 : storeys, eaves, (mannered && !extraMural) ? (royalProximity ? 0.85 : boardHashUnit(k, 53)) : 0), f, toStreet));
    }
    const nudged = nudgeClearOfWays(rawAt, { minClear: -0.05, dropBelow: -0.25 });
    if (!nudged.ok) { dropped.port++; return; }
    const at = nudged.fp;
    const fBlock = (nudged.dx || nudged.dz) ? footprint(f.x + nudged.dx, f.z + nudged.dz, f.w, f.d, f.yaw) : f;
    const base = seatBlock(at, toStreet ? heightAt(at.x - Math.sin(at.yaw) * (at.d / 2 + 1.5), at.z - Math.cos(at.yaw) * (at.d / 2 + 1.5)) : null);
    const maxFoot = Math.max(2.5, (T.foundationDepth ?? 4.5) - 0.3);
    if (base.range > 7.5 || base.lo < 0.0 || base.floor - base.lo > maxFoot) { dropped.steep++; return; }
    const maintCode = maintCodeOf(k, !royalProximity);
    const baseTone = royalProximity ? (0.90 + boardHashUnit(k, 29) * 0.09) : washOf(k);
    const tone = addMaintTone(baseTone, maintCode);
    const wallMat = isRegionalHouse
      ? (T.materialKind === 10 ? CITY_WALL.HOUSE : CITY_WALL.STUCCO)
      : (royalProximity ? (boardHashUnit(k, 63) < 0.45 ? CITY_WALL.ASHLAR : CITY_WALL.STUCCO) : CITY_WALL.HOUSE);
    if (isRegionalHouse) pushBlock(fBlock, T.height, T.roofPitch ?? 0, (T.roofPitch > 0 ? CITY_ROOF.HIP : CITY_ROOF.FLAT) + CITY_TYPED_ROOF, wallMat, tone, base);
    else if (eaves) pushBlock(footprint(fBlock.x, fBlock.z, fBlock.d, fBlock.w, fBlock.yaw + Math.PI / 2), T.height, 0.36 * T.length / 2, CITY_ROOF.GABLE + CITY_TYPED_ROOF, wallMat, tone, base);
    else pushBlock(fBlock, T.height, 0.5 * T.width / 2, CITY_ROOF.GABLE + CITY_TYPED_ROOF, wallMat, tone, base);
    pushTyped(type, at.x, base.floor, at.z, at.yaw, tone);
    at.h = T.height;
    at.arch = k < count ? (arches[kinds[k * 6 + 1]] ?? 'house') : 'house';
    occupy(at); houses++;
    registerBuildingActivity(k, at, base.floor, T.height, at.arch, maintCode);
    const house = typedTypes.length - 1;
    if (toStreet && k < count && !isRegionalHouse) standFront(k, at, base.floor, T.height, extraMural);
    if (typedTypes.length - 1 > house) attached.set(house, typedTypes.length - 1 - house);
  };
  // A church on its plot, its length running back from its door: of the breadths and nave bays it is built in, the
  // one that best fills the plot (never less than a parish's nave of three bays).
  const standChurch = (k, f, great) => {
    const chBits = (metaOf && k >= 0 && k < metaOf.length) ? ((metaOf[k] >>> 13) & 1023) : 0;
    const isGreat = great || (((chBits & 64) !== 0) && ((chBits & 8) !== 0));
    const stoneFabric = isGreat || ((chBits & 1) !== 0) || ((kinds[k * 6 + 4] & 4) !== 0);
    const extraRise = ((chBits & 128) !== 0 ? 1.8 : 0) + ((chBits & 2) !== 0 ? 1.2 : 0);
    const pref = isGreat ? CITY_TYPE.CHURCH_GREAT : boardHashUnit(k, 7) < 0.5 ? CITY_TYPE.CHURCH_LEFT : CITY_TYPE.CHURCH_RIGHT;
    const families = isGreat ? [CITY_TYPE.CHURCH_GREAT] : [pref, pref === CITY_TYPE.CHURCH_LEFT ? CITY_TYPE.CHURCH_RIGHT : CITY_TYPE.CHURCH_LEFT];
    const plot = footprint(f.x, f.z, Math.max(CITY_CHURCH.parish[0].width, f.w), Math.max(18, f.d), f.yaw);
    let chosen = null;
    for (const family of families) {
      const { type, T, at: rawNave } = fit(family, plot), C = isGreat ? CITY_CHURCH.great : CITY_CHURCH.parish.find((P) => P.width === T.width);
      const sides = isGreat ? [-1, 1] : [family === CITY_TYPE.CHURCH_LEFT ? -1 : 1];
      let hull;
      if (isGreat) {
        hull = footprint(rawNave.x, rawNave.z, T.width + 2 * C.tower, T.length, f.yaw);
      } else {
        const shiftX = sides[0] * (C.tower * 0.5 - 0.15);
        const [hx, hz] = local(rawNave, shiftX, 0);
        hull = footprint(hx, hz, T.width + C.tower - 0.3, T.length, f.yaw);
      }
      const nudged = nudgeClearOfWays(hull, { minClear: -0.05, dropBelow: -0.28, steps: [0.8, 1.8, 3.0, 4.5, 6.5, 9.0, 12.0, 15.0] });
      const nave = (nudged.dx || nudged.dz) ? footprint(rawNave.x + nudged.dx, rawNave.z + nudged.dz, rawNave.w, rawNave.d, rawNave.yaw) : rawNave;
      const cand = { family, type, T, C, sides, nave, hull: nudged.fp, ok: nudged.ok, clear: wayClearance(nudged.fp).clearance };
      if (!chosen || (cand.ok && !chosen.ok) || (cand.ok === chosen.ok && cand.clear > chosen.clear)) chosen = cand;
      if (chosen.ok && chosen.clear >= -0.05) break;
    }
    if (!chosen || !chosen.ok) { dropped.port++; return; }
    const { type, T, C, sides, nave, hull } = chosen;
    const base = seatBlock(nave), tone = 0.94 + boardHashUnit(k, 5) * 0.06;
    if (base.range > 9) { dropped.steep++; return; }
    pushBlock(nave, T.height, 0.42 * T.width / 2 + 0.6, CITY_ROOF.GABLE + CITY_TYPED_ROOF, stoneFabric ? CITY_WALL.ASHLAR : CITY_WALL.STUCCO, tone, base);
    for (const side of sides) {
      const [tx, tz] = local(nave, side * (T.width / 2 + C.tower / 2 - 0.3), -T.length / 2 + C.tower / 2), top = seatBlock(footprint(tx, tz, C.tower, C.tower, f.yaw));
      blocks.push(tx, base.floor, tz, f.yaw, C.tower, C.tower, C.height + CITY_CHURCH.towerRise + extraRise, CITY_CHURCH.spire + extraRise * 0.35, CITY_ROOF.PYRAMID + CITY_TYPED_ROOF, CITY_WALL.ASHLAR, 0.93, Math.max(top.plinth, base.floor - top.floor + top.plinth));
    }
    pushTyped(type, nave.x, base.floor, nave.z, f.yaw, tone, 1 + sides.length);
    const whole = hull;
    whole.h = T.height;
    whole.arch = 'church';
    keep(whole); occupy(whole);
    churches.push({ x: nave.x, z: nave.z, w: T.width + 2 * C.tower, d: T.length, yaw: f.yaw, great: isGreat });
  };
  // One of the model's works that is no house: of its kind, the size that best fills the plot the model gave it,
  // fronted on its street where it has one.
  const standWork = (k, f, arch, toStreet, as = BOARD_WORKS[arch], wharfOverride = null) => {
    const [key, roof, wall, rise, ridgeAlong, fronted] = as;
    const thatch = key === 'COT' || as === BOARD_THATCHED[arch] || as[6] ? CITY_THATCH_ROOF : 0;
    const { type, T, at: rawG } = fit(CITY_TYPE[key], f, toStreet && key !== 'WHARF');
    let g = rawG;
    if (key !== 'WHARF' && key !== 'WATERMILL') {
      const nudged = nudgeClearOfWays(rawG, { minClear: -0.05, dropBelow: -0.25 });
      if (!nudged.ok) { dropped.port++; return; }
      g = nudged.fp;
    }
    if (key === 'WHARF') g.isWharf = true;
    const base = key === 'WHARF' ? { floor: wharfOverride?.floor ?? Math.max(BOARD_WHARF_M, heightAt(g.x, g.z)), plinth: 0.3, range: 0, lo: BOARD_WHARF_M }
      : seatBlock(g, toStreet ? heightAt(g.x - Math.sin(g.yaw) * (g.d / 2 + 1.5), g.z - Math.cos(g.yaw) * (g.d / 2 + 1.5)) : null);
    const maxFoot = Math.max(2.5, (T.foundationDepth ?? 4.5) - 0.3);
    if (base.range > 9 || (key !== 'WHARF' && key !== 'WATERMILL' && (base.lo < 0.0 || base.floor - base.lo > maxFoot))) { dropped.steep++; return; }
    const hu = boardHashUnit(k, 31), paint = arch === 'tannery' ? CITY_PAINT.BROWN : arch === 'dyer' ? BOARD_CLOTHS[Math.floor(hu * 5)] : arch === 'toll' ? CITY_PAINT.RED : -1;
    const baseTone = paint >= 0 ? paint + 0.3 + 0.65 * hu : key === 'WINDMILL' || key === 'DOVECOTE' || key === 'WHARF' ? 0.2 + 0.75 * hu : washOf(k);
    const maintCode = (key !== 'WHARF' && key !== 'QUARRY' && key !== 'WINDMILL' && key !== 'WATERMILL' && paint < 0) ? maintCodeOf(k, Boolean(thatch)) : 0;
    const tone = addMaintTone(baseTone, maintCode);
    // Its plot's block: the quarry's is its face, a wharf's its deck.
    const Far = key === 'QUARRY' ? footprint(...local(g, 0, g.d * 0.3), g.w, g.d * 0.4, g.yaw) : ridgeAlong ? footprint(g.x, g.z, g.d, g.w, g.yaw + Math.PI / 2) : g;
    pushBlock(Far, key === 'WHARF' ? 0.05 : key === 'QUARRY' ? 1.3 : T.height, rise, roof + CITY_TYPED_ROOF + thatch, wall, wall === 19 || paint < 0 && wall === 12 ? tone : 0.86 + 0.1 * hu, base);
    pushTyped(type, g.x, base.floor, g.z, g.yaw, tone);
    if (thatch) g.thatch = true;
    g.h = T.height;
    g.arch = arch;
    keep(g); occupy(g);
    registerBuildingActivity(k, g, base.floor, T.height, arch, maintCode);
    const stood = typedTypes.length - 1;
    if (fronted && toStreet) standFront(k, g, base.floor, T.height);
    if (typedTypes.length - 1 > stood) attached.set(stood, typedTypes.length - 1 - stood);
    if (key === 'WINDMILL') built.windmills++; else if (key === 'WATERMILL') built.watermills++; else if (key === 'GRANARY' || key === 'BARN') built.stores++; else if (key === 'SHED') built.sheds++; else if (key === 'STONE_HALL') built.halls++; else if (as[6]) { built.native++; houses++; } else if (thatch && key !== 'COT') { built.thatched++; houses++; } else built.others++;
  };
  // What is left of a building the model has burnt to its walls (a ruin, a house's bays and depth) or thrown down (a heap).
  const standLeft = (k, f, heap) => {
    const { type, at: rawAt } = fit(heap ? CITY_TYPE.RUBBLE : CITY_TYPE.RUIN, f);
    const nudged = nudgeClearOfWays(rawAt, { minClear: -0.05, dropBelow: -0.25 });
    if (!nudged.ok) { dropped.port++; return; }
    const at = nudged.fp, base = seatBlock(at);
    if (base.range > 9) { dropped.steep++; return; }
    const tone = washOf(k);
    pushBlock(at, heap ? 0.6 : 2.4, 0, CITY_ROOF.FLAT + CITY_TYPED_ROOF, heap ? 11 : 12, heap ? 0.8 : tone, base);
    pushTyped(type, at.x, base.floor, at.z, at.yaw, tone);
    at.arch = 'ruin';
    occupy(at); built.ruins++;
  };

  // Pre-align waterfront wharves along local sea/river shoreline contours (`∇inland` tangent) so adjacent
  // wharf lots chain corner-to-corner with level decks instead of scattering as staggered boxes.
  const rawWharves = [];
  for (let k = 0; k < count; k++) {
    if (arches[kinds[k * 6 + 1]] !== 'wharf' || (stateOf && stateOf[k])) continue;
    const wx = ox + stand[k * 6], wz = oz + stand[k * 6 + 1];
    if (!inside(wx, wz, 12)) continue;
    rawWharves.push({
      index: k,
      place: kinds[k * 6],
      x: wx,
      z: wz,
      rot: stand[k * 6 + 2],
      w: stand[k * 6 + 3],
      d: stand[k * 6 + 4],
    });
  }
  let wharfOverrides = null;
  if (rawWharves.length > 0) {
    const wharfWet = new Uint8Array(wet);
    for (const river of rivers) {
      const pts = river?.points;
      if (!pts || pts.length < 6) continue;
      for (let k = 0; k + 5 < pts.length; k += 3) {
        const ax = ox + pts[k], az = oz + pts[k + 1], bx = ox + pts[k + 3], bz = oz + pts[k + 4];
        const hw = Math.max(2.0, (pts[k + 2] + pts[k + 5]) * 0.5);
        const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - hw - grid.x0) / grid.step));
        const i1 = Math.min(grid.n - 1, Math.ceil((Math.max(ax, bx) + hw - grid.x0) / grid.step));
        const j0 = Math.max(0, Math.floor((Math.min(az, bz) - hw - grid.z0) / grid.step));
        const j1 = Math.min(grid.n - 1, Math.ceil((Math.max(az, bz) + hw - grid.z0) / grid.step));
        for (let j = j0; j <= j1; j++) {
          const gz = grid.z0 + j * grid.step;
          for (let i = i0; i <= i1; i++) {
            if (segDist(grid.x0 + i * grid.step, gz, ax, az, bx, bz) <= hw) wharfWet[j * grid.n + i] = 1;
          }
        }
      }
    }
    const wharfInland = distanceTo(wharfWet, grid.n, grid.step);
    wharfOverrides = alignWaterfrontWharves(rawWharves, {
      inlandAt: (px, pz) => fieldAt(wharfInland, grid, px, pz),
      heightAt,
      minDeckY: BOARD_WHARF_M,
    });
  }
  const wharfTaken = (fp) => solids.some(
    fp.x,
    fp.z,
    Math.hypot(fp.w, fp.d) / 2 + 34,
    (o) => cityFootprintsOverlap(fp, o, o.isWharf ? -1.5 : 0.8),
  );

  // Which of the model's buildings each typed thing stands for (-1 none): all a building's stand puts up is its own.
  const deferredWindmills = [];
  let markedTo = typedTypes.length, markedK = -1;
  const markStood = (k) => { for (let i = markedTo; i < typedTypes.length; i++) typedRefs[i] = markedK; markedTo = typedTypes.length; markedK = k; };
  for (let k = 0; k < count; k++) {
    markStood(k);
    const place = kinds[k * 6], arch = arches[kinds[k * 6 + 1]], church = kinds[k * 6 + 4];
    const wharfAlign = arch === 'wharf' && wharfOverrides ? wharfOverrides.get(k) : null;
    const x = wharfAlign ? wharfAlign.x : ox + stand[k * 6];
    const z = wharfAlign ? wharfAlign.z : oz + stand[k * 6 + 1];
    const rot = wharfAlign ? wharfAlign.yaw : stand[k * 6 + 2];
    const w = wharfAlign ? wharfAlign.w : stand[k * 6 + 3];
    const d = wharfAlign ? wharfAlign.d : stand[k * 6 + 4];
    const h = stand[k * 6 + 5];
    // Defer sound windmills until after all town buildings & infill stand so every windmill takes an unobstructed hilltop or open ridge.
    if (arch === 'windmill' && !(stateOf && stateOf[k])) {
      deferredWindmills.push({ k, place, x, z, rot, w, d });
      continue;
    }
    // A work the record names is built above, of its own types (a citadel being its place's castle).
    if (arch === 'fort' || arch === 'battery' || (arch === 'tower' && workAt.has(workKey(x, z)))) continue;
    if (!inside(x, z, 12)) { dropped.edge++; continue; }
    if (heightAt(x, z) < BOARD_DRY_M && arch !== 'wharf') { dropped.wet++; continue; }
    // Turned so that its own back (+z) is away from its street; a quarter turn swaps its front and depth.
    const fx = wharfAlign ? 0 : form[k * 3], fz = wharfAlign ? 0 : form[k * 3 + 1];
    let yaw = rot, front = w, depth = d;
    if (fx || fz) {
      const want = Math.atan2(-fx, -fz);
      let best = 0, least = 9;
      for (let q = 0; q < 4; q++) { const a = rot + q * Math.PI / 2, off = Math.abs(Math.atan2(Math.sin(a - want), Math.cos(a - want))); if (off < least) { least = off; best = q; } }
      yaw = rot + best * Math.PI / 2;
      if (best & 1) { front = d; depth = w; }
    }
    // A watermill is turned to its water: the wheel's side of its type toward where the model's wheel turns.
    const wheel = arch === 'mill' ? wheelOf.get(k) : null;
    let bx = x, bz = z;
    if (wheel) {
      let best = 0, most = -Infinity;
      for (let q = 0; q < 4; q++) { const a = rot + q * Math.PI / 2, toward = (wheel[0] - x) * Math.cos(a) - (wheel[1] - z) * Math.sin(a); if (toward > most) { most = toward; best = q; } }
      yaw = rot + best * Math.PI / 2; front = best & 1 ? d : w; depth = best & 1 ? w : d;
      // Stood so far toward that water as brings its wheel there: the mill is its one size.
      const shift = Math.max(0, most - CITY_BUILDING_TYPES[CITY_TYPE.WATERMILL].width / 2 - WORKS_WHEEL.out);
      bx += Math.cos(yaw) * shift; bz -= Math.sin(yaw) * shift;
      built.wheels++;
    }
    let f = footprint(bx, bz, front, depth, yaw);
    const keepClearOfWater = arch !== 'mill' && arch !== 'wharf' && arch !== 'bridge';
    if (keepClearOfWater && arch !== 'wall' && arch !== 'tower' && arch !== 'keep') {
      let wc = wayClearance(f);
      if (wc.clearance < -0.35 || hitsRiverCorridor(f, 0)) {
        for (const step of [0.8, 1.8, 3.0, 4.5, 6.5, 9.0, 12.0, 15.5, 19.5]) {
          const inRiver = hitsRiverCorridor(f, 0);
          const pxDir = inRiver && (wc.riverPushX || wc.riverPushZ) ? wc.riverPushX : wc.pushX;
          const pzDir = inRiver && (wc.riverPushX || wc.riverPushZ) ? wc.riverPushZ : wc.pushZ;
          const cx = x + pxDir * step, cz = z + pzDir * step;
          if (!inside(cx, cz, 12) || heightAt(cx, cz) < BOARD_DRY_M) continue;
          const cand = footprint(cx, cz, front, depth, yaw);
          if (taken(cand, 0.8) || overlapsPlaced(cand, 0.45) || hitsRiverCorridor(cand, 0)) continue;
          const nextWc = wayClearance(cand);
          if (hitsRiverCorridor(f, 0) || nextWc.clearance > wc.clearance + 0.25) {
            bx = cx; bz = cz; f = cand; wc = nextWc;
            if (!hitsRiverCorridor(f, 0) && wc.clearance >= -0.35) break;
          }
        }
        if (hitsRiverCorridor(f, 0)) { dropped.wet++; continue; }
        if (wc.clearance < -0.55 || (wc.roadHit && wc.clearance < -0.30)) { dropped.port++; continue; }
      } else if (
        (fx || fz)
        && wc.clearance > 0.55 && wc.clearance < 2.65
        && (arch === 'burgher' || arch === 'shop' || arch === 'house' || arch === 'bakery' || arch === 'tavern' || arch === 'smithy' || arch === 'inn')
        && (places[place]?.kind === 'capital' || places[place]?.kind === 'town')
        && !places[place]?.earthen
      ) {
        // Pull street-facing urban houses cleanly up to the narrowed 1550 street line so cobble canyons stay tight.
        const stepFwd = Math.min(1.55, wc.clearance - 0.24);
        const fxDir = -Math.sin(yaw), fzDir = -Math.cos(yaw);
        const cx = bx + fxDir * stepFwd, cz = bz + fzDir * stepFwd;
        if (inside(cx, cz, 12) && heightAt(cx, cz) >= BOARD_DRY_M && !inSquare(cx, cz, Math.max(front, depth) * 0.5 + 1.5)) {
          const cand = footprint(cx, cz, front, depth, yaw);
          if (!taken(cand, 0.65) && !overlapsPlaced(cand, 0.16) && !hitsRiverCorridor(cand, 0)) {
            const nextWc = wayClearance(cand);
            if (nextWc.clearance >= 0.20 && nextWc.clearance < wc.clearance - 0.12) {
              bx = cx; bz = cz; f = cand; wc = nextWc;
            }
          }
        }
      }
    } else if (keepClearOfWater && hitsRiverCorridor(f, -1.0)) {
      dropped.wet++;
      continue;
    }
    if (arch === 'wharf' ? wharfTaken(f) : taken(f, 0.8)) { dropped.port++; continue; }
    const left = stateOf ? stateOf[k] : 0;
    if (left) {
      standLeft(k, f, left === 3);
      if (left === 2) {
        burningSites.push({ x: bx, y: heightAt(bx, bz) + Math.max(1.8, h * 0.55), z: bz, intensity: 1.35, smokeOnly: false, seed: (k % 97) * 0.17 + 1.1 });
      }
    }
    else if (arch === 'tower') {
      occupy(tower(bx, bz, 6.2, Math.max(10, Math.min(15, h)), 0.9));
    } else if (arch === 'wall') {
      // A length of wall the model stood by itself: its parapet toward the street it faces, or outward from the place.
      const long = Math.max(w, d) / 2, a = rot + (w >= d ? 0 : Math.PI / 2), ux = Math.cos(a), uz = -Math.sin(a), p = places[place] ?? seat;
      curtain(bx - ux * long, bz - uz * long, bx + ux * long, bz + uz * long, fx || fz ? [fx, fz] : [bx - p.x, bz - p.z], CITY_CURTAIN.height, 0.86);
    } else if (BOARD_WORKS[arch]) standWork(k, f, arch, Boolean(fx || fz), BOARD_WORKS[arch], wharfAlign);
    else if (arch === 'temple') {
      if (regionalArchStyle === 'islamic' || regionalArchStyle === 'monsoon' || regionalArchStyle === 'east-asian') {
        const civicType = regionalArchStyle === 'islamic'
          ? CITY_TYPE.MOSQUE_MINARET
          : regionalArchStyle === 'east-asian'
            ? CITY_TYPE.JAPANESE_MACHIYA_KEEP
            : (/calicut|malacca/.test(String(baked?.port ?? port?.id ?? '').toLowerCase()) && boardHashUnit(k, 71) < 0.45
              ? CITY_TYPE.MOSQUE_MINARET
              : CITY_TYPE.INDO_PORTUGUESE_BASILICA);
        const { type, T, at: rawAt } = fit(civicType, f);
        const nudged = nudgeClearOfWays(rawAt, { minClear: -0.05, dropBelow: -0.25 });
        if (nudged.ok) {
          const at = nudged.fp;
          const floor = pushBlock(at, T.height, T.roofPitch ?? 0, (civicType === CITY_TYPE.JAPANESE_MACHIYA_KEEP ? CITY_ROOF.HIP : CITY_ROOF.FLAT) + CITY_TYPED_ROOF, CITY_WALL.STUCCO, 0.92);
          pushTyped(type, at.x, floor, at.z, at.yaw, 0.92);
          at.h = T.height; at.arch = 'temple'; keep(at); occupy(at);
        }
      } else {
        // A church's length runs back from its door.
        const long = front > depth ? footprint(bx, bz, depth, front, yaw + Math.PI / 2) : f;
        standChurch(k, long, (church & 3) === 3);
      }
    } else if (arch === 'keep') {
      if (regionalArchStyle === 'east-asian') {
        const { type, T, at: rawAt } = fit(CITY_TYPE.JAPANESE_MACHIYA_KEEP, f);
        const nudged = nudgeClearOfWays(rawAt, { minClear: -0.05, dropBelow: -0.25 });
        if (nudged.ok) {
          const at = nudged.fp;
          const floor = pushBlock(at, T.height, T.roofPitch ?? 2.4, CITY_ROOF.HIP + CITY_TYPED_ROOF, CITY_WALL.HOUSE, 0.92);
          pushTyped(type, at.x, floor, at.z, at.yaw, 0.92);
          at.h = T.height; at.arch = 'keep'; keep(at); occupy(at);
        }
      } else {
        occupy(tower(bx, bz, Math.max(9, Math.min(14, Math.max(w, d))), Math.max(18, h), 0.95, CITY_TYPE.KEEP));
      }
    } else if (arch === 'hall') {
      const hallFamily = regionalArchStyle === 'islamic'
        ? CITY_TYPE.CARAVANSERAI
        : regionalArchStyle === 'venetian'
          ? CITY_TYPE.VENETIAN_PALAZZO
          : regionalArchStyle === 'east-asian'
            ? CITY_TYPE.JAPANESE_MACHIYA_KEEP
            : CITY_TYPE.HALL;
      const { type, T, at: rawAt } = fit(hallFamily, hallFamily === CITY_TYPE.HALL && front > depth ? footprint(bx, bz, depth, front, yaw + Math.PI / 2) : f);
      const nudged = nudgeClearOfWays(rawAt, { minClear: -0.05, dropBelow: -0.25 });
      if (!nudged.ok) { dropped.port++; continue; }
      const at = nudged.fp;
      const floor = pushBlock(at, T.height, hallFamily === CITY_TYPE.HALL ? CITY_HALL.roof : (T.roofPitch ?? 0), (hallFamily === CITY_TYPE.CARAVANSERAI ? CITY_ROOF.FLAT : CITY_ROOF.HIP) + CITY_TYPED_ROOF, hallFamily === CITY_TYPE.HALL ? CITY_WALL.HOUSE : CITY_WALL.STUCCO, 0.9);
      pushTyped(type, at.x, floor, at.z, at.yaw, 0.9);
      at.h = T.height;
      at.arch = 'hall';
      keep(at); occupy(at);
    } else if (kinds[k * 6 + 2] === 0 && BOARD_THATCHED[arch]) {
      standWork(k, f, arch, Boolean(fx || fz), BOARD_THATCHED[arch]);
    } else {
      // The model builds low: a house of one or two floors, and so stood most of an Iberian port of the sixteenth
      // century. Toward the seat's middle they gain a floor; four were the merchants' houses of its middle streets,
      // and five the tallest of those (the Rua Nova's "three, four and even five").
      let storeys = Math.max(1, Math.min(2, Math.round(h / CITY_STOREY_M)));
      const plain = arch === 'shed' || arch === 'longhouse';
      const pl = places[place] ?? seat;
      const wallR = placeWallRadiusAt(pl, bx, bz);
      const distFromCenter = Math.hypot(bx - pl.x, bz - pl.z);
      const extraMural = Boolean(pl?.wall?.rad?.length && distFromCenter > wallR * 1.05);
      const royalProximity = !plain && !extraMural && nearRoyalOrKeep(bx, bz);
      if (plain || extraMural) storeys = 1;
      else if (royalProximity) {
        const lot = boardHashUnit(k, 59);
        storeys = Math.max(storeys, lot < 0.45 ? 4 : 3);
      } else if (place === 0 && seat.reach > 0) {
        const near = 1 - Math.hypot(bx - seat.x, bz - seat.z) / seat.reach, lot = boardHashUnit(k, 59), merchant = arch === 'burgher' || arch === 'shop';
        if (near > 0.72) storeys = merchant ? (lot < 0.1 ? 5 : lot < 0.4 ? 4 : 3) : lot < 0.55 ? 3 : 2;
        else if (near > 0.4) storeys = Math.min(3, storeys + (lot < (merchant ? 0.5 : 0.25) ? 1 : 0));
      }
      standHouse(k, f, Math.min(CITY_HOUSE_STOREYS, storeys), fx || fz, !plain && !extraMural, { extraMural, royalProximity });
    }
  }
  markStood(-1);

  /* ---- dense 1550 urban rowhouse infill along narrowed city streets & medieval lanes ---- */
  {
    const INFILL_STREET_KINDS = new Set(['grid', 'street', 'wallst', 'mstreet', 'road', 'lane']);
    let synthK = count + 17;
    const placeInfillCount = new Int32Array(places.length);
    const placeInfillCap = places.map((pl) => {
      if (!pl || pl.earthen || !(pl.paved > 0)) return 0;
      if (pl.kind === 'capital') return 1800;
      if (pl.kind === 'town') return 550;
      return 0;
    });
    const nearAnyGate = (x, z, pad) => gates.some((g) => Math.hypot(g.x - x, g.z - z) < (g.half || 3.2) + pad);
    for (let si = 0; si < streets.length; si++) {
      const st = streets[si];
      if (!INFILL_STREET_KINDS.has(st.kind)) continue;
      const at = st.place;
      const cap = placeInfillCap[at] || 0;
      if (cap <= 0 || placeInfillCount[at] >= cap) continue;
      const pl = places[at];
      const pts = st.pts;
      if (!pts || pts.length < 2) continue;
      const maxUrbanR = Math.max(45, (pl.paved || 0) * 0.86);
      for (let pi = 1; pi < pts.length; pi++) {
        if (placeInfillCount[at] >= cap) break;
        const [ax, az] = pts[pi - 1], [bx, bz] = pts[pi];
        const dx = bx - ax, dz = bz - az, segL = Math.hypot(dx, dz);
        if (segL < 5.5) continue;
        const ux = dx / segL, uz = dz / segL;
        for (let t = 2.4; t <= segL - 2.4; t += 4.6) {
          if (placeInfillCount[at] >= cap) break;
          const mx = ax + ux * t, mz = az + uz * t;
          const distCenter = Math.hypot(mx - pl.x, mz - pl.z);
          if (distCenter > maxUrbanR) continue;
          const wallR = placeWallRadiusAt(pl, mx, mz);
          if (pl.wall?.rad?.length && distCenter > wallR * 0.94) continue;
          for (const side of [-1, 1]) {
            if (placeInfillCount[at] >= cap) break;
            const k = synthK++;
            const nx = -uz * side, nz = ux * side;
            const w = 4.2 + boardHashUnit(k, 11) * 1.9;
            const d = 5.2 + boardHashUnit(k, 17) * 2.1;
            const set = st.hw + d * 0.5 + 0.24;
            const cx = mx + nx * set, cz = mz + nz * set;
            if (!inside(cx, cz, 14) || heightAt(cx, cz) < BOARD_DRY_M + 0.35) continue;
            const rad = Math.max(w, d) * 0.5;
            if (inSquare(cx, cz, rad + 2.4)) continue;
            if (hitsClosedWall(cx, cz, rad + 2.8) || nearAnyGate(cx, cz, rad + 5.5)) continue;
            // Face the street: local -Z front points along (-nx, -nz) back toward the street centerline.
            const yaw = Math.atan2(nx, nz);
            const cand = footprint(cx, cz, w, d, yaw);
            if (hitsRiverCorridor(cand, 0.7)) continue;
            if (taken(cand, 1.1) || overlapsPlaced(cand, 0.18)) continue;
            const wc = wayClearance(cand);
            if (wc.clearance < 0.22) continue;
            const royalProximity = nearRoyalOrKeep(cx, cz);
            const nearFrac = pl.reach > 0 ? Math.max(0, 1 - distCenter / pl.reach) : 0.4;
            const roll = boardHashUnit(k, 59);
            let storeys = 2;
            if (royalProximity) storeys = roll < 0.45 ? 4 : 3;
            else if (at === 0 && nearFrac > 0.65) storeys = roll < 0.14 ? 4 : roll < 0.62 ? 3 : 2;
            else if (nearFrac > 0.35) storeys = roll < 0.42 ? 3 : 2;
            const beforeHouses = houses;
            standHouse(k, cand, Math.min(CITY_HOUSE_STOREYS, storeys), true, true, { extraMural: false, royalProximity });
            if (houses > beforeHouses) placeInfillCount[at]++;
          }
        }
      }
    }
    markStood(-1);
  }

  /* ---- hilltop & open-ridge windmill placement: never in low bowls or obstructed between buildings ---- */
  if (deferredWindmills.length > 0) {
    const WM_T = CITY_BUILDING_TYPES[CITY_TYPE.WINDMILL];
    const wmW = WM_T.width, wmD = WM_T.length;
    const evaluateWindmillSpot = (cx, cz, rawX, rawZ, pl) => {
      if (!inside(cx, cz, 26)) return null;
      const h0 = heightAt(cx, cz);
      if (!Number.isFinite(h0) || h0 < Math.max(BOARD_DRY_M + 1.5, 3.0)) return null;
      // Footing slope guard so mill sits solidly without overhanging a cliff.
      const hN = heightAt(cx, cz - 3.5), hS = heightAt(cx, cz + 3.5), hE = heightAt(cx + 3.5, cz), hW = heightAt(cx - 3.5, cz);
      const localRange = Math.max(h0, hN, hS, hE, hW) - Math.min(h0, hN, hS, hE, hW);
      if (localRange > 2.2) return null;
      const fp = footprint(cx, cz, wmW, wmD, 0);
      if (hitsRiverCorridor(fp, 4.0)) return null;
      if (taken(fp, 4.0) || overlapsPlaced(fp, 11.5)) return null;
      if (inSquare(cx, cz, 12.0) || hitsClosedWall(cx, cz, 12.0)) return null;
      if (nearWindmillClearing(cx, cz, 24.0)) return null;
      const wc = wayClearance(fp);
      if (wc.clearance < 3.0) return null;
      // Measure 360° hilltop prominence at 32 m & 64 m and pick the most open breezy sail aspect.
      let sumAround = 0, minAround = Infinity, openAng = 0;
      for (let b = 0; b < 8; b++) {
        const a = b * (Math.PI * 0.25);
        const hr1 = heightAt(cx + Math.cos(a) * 32, cz + Math.sin(a) * 32);
        const hr2 = heightAt(cx + Math.cos(a) * 64, cz + Math.sin(a) * 64);
        const hr = hr1 * 0.65 + hr2 * 0.35;
        sumAround += hr;
        if (hr < minAround) { minAround = hr; openAng = a; }
      }
      const avgAround = sumAround / 8;
      const prominence = h0 - avgAround;
      const distCenter = pl ? Math.hypot(cx - pl.x, cz - pl.z) : 200;
      const pavedR = Math.max(52, (pl?.paved || 0) * 0.96);
      const wallR = pl?.wall?.rad?.length ? placeWallRadiusAt(pl, cx, cz) : 0;
      const outsidePaved = distCenter >= pavedR;
      const outsideWall = !wallR || distCenter >= wallR + 14;
      const distFromRaw = Math.hypot(cx - rawX, cz - rawZ);
      // Strongly favor true hilltops/ridges (high elevation + positive prominence) outside built-up cores.
      const score = h0 * 1.25 + prominence * 4.5 + (outsidePaved ? 30 : -45) + (outsideWall ? 16 : -14) - distFromRaw * 0.055;
      // Local -Z faces the sails; turn -Z toward the open downhill/breezy bearing `openAng`.
      const yaw = Math.atan2(-Math.cos(openAng), -Math.sin(openAng));
      return { x: cx, z: cz, yaw, h0, prominence, outsidePaved, score };
    };
    for (const wm of deferredWindmills) {
      const pl = places[wm.place] ?? seat;
      let best = evaluateWindmillSpot(wm.x, wm.z, wm.x, wm.z, pl);
      // If raw site is in a low bowl or crowded by buildings, search surrounding hills & open flanks!
      const needsBetter = !best || !best.outsidePaved || best.prominence < 0.25;
      if (needsBetter) {
        for (const r of [24, 48, 76, 112, 152, 198, 250]) {
          for (let b = 0; b < 16; b++) {
            const a = (b / 16) * Math.PI * 2 + (wm.k % 7) * 0.13;
            const cand = evaluateWindmillSpot(wm.x + Math.cos(a) * r, wm.z + Math.sin(a) * r, wm.x, wm.z, pl);
            if (cand && (!best || cand.score > best.score)) best = cand;
          }
        }
        if (pl) {
          const baseR = Math.max(68, (pl.reach || pl.radius || 85) * 0.92);
          for (const r of [baseR, baseR + 55, baseR + 120, baseR + 200]) {
            for (let b = 0; b < 16; b++) {
              const a = (b / 16) * Math.PI * 2 + (wm.k % 11) * 0.17;
              const cand = evaluateWindmillSpot(pl.x + Math.cos(a) * r, pl.z + Math.sin(a) * r, wm.x, wm.z, pl);
              if (cand && (!best || cand.score > best.score)) best = cand;
            }
          }
        }
      }
      if (!best) { dropped.port++; continue; }
      markStood(wm.k);
      const beforeMills = built.windmills;
      standWork(wm.k, footprint(best.x, best.z, wmW, wmD, best.yaw), 'windmill', false, BOARD_WORKS.windmill);
      if (built.windmills > beforeMills) {
        windmillClearings.push({ x: best.x, z: best.z, r: 16.0 });
      }
    }
    markStood(-1);
  }

  /* ---- post-building street cleanup: retire redundant C&C quay stripes & orphan dead-end alleys ---- */
  {
    const retired = new Set();
    for (let si = 0; si < streets.length; si++) {
      const st = streets[si];
      const qRun = quaysOf[st.place];
      if (st.kind === 'quay' && qRun && qRun.length > 0) {
        let nearPhysQuay = false, hasBuilding = false;
        for (const [px, pz] of st.pts) {
          if (!nearPhysQuay && qRun.some((q) => Math.hypot(q.x - px, q.z - pz) <= Math.max(q.width, q.length) * 0.5 + 24)) nearPhysQuay = true;
          if (!hasBuilding && placed.some(px, pz, 18, (o) => !o.isWharf && rectDist(o, px, pz) <= 14)) hasBuilding = true;
        }
        if (nearPhysQuay || !hasBuilding) { retired.add(st); continue; }
      }
      if ((st.kind === 'lane' || st.kind === 'alley') && st.rawIndex > 0) {
        let hasBldg = false;
        for (const [px, pz] of st.pts) {
          if (placed.some(px, pz, 24, (o) => rectDist(o, px, pz) <= 22) || solids.some(px, pz, 24, (o) => rectDist(o, px, pz) <= 22)) { hasBldg = true; break; }
          if (inSquare(px, pz, 22)) { hasBldg = true; break; }
        }
        if (!hasBldg) {
          const p0 = st.pts[0], p1 = st.pts[st.pts.length - 1];
          const conn0 = segs.some(p0[0], p0[1], 8, (g) => g.streetRef !== st && segDist(p0[0], p0[1], g.ax, g.az, g.bx, g.bz) <= g.hw + 3.5);
          const conn1 = segs.some(p1[0], p1[1], 8, (g) => g.streetRef !== st && segDist(p1[0], p1[1], g.ax, g.az, g.bx, g.bz) <= g.hw + 3.5);
          if (!(conn0 && conn1)) retired.add(st);
        }
      }
    }
    if (retired.size > 0) {
      for (let i = streets.length - 1; i >= 0; i--) if (retired.has(streets[i])) streets.splice(i, 1);
      segs = makeHash(24);
      for (let at = 0; at < placeSegs.length; at++) placeSegs[at].length = 0;
      for (const st of streets) {
        const pts = st.pts;
        for (let i = 1; i < pts.length; i++) {
          const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
          const seg = { ax, az, bx, bz, hw: st.hw, place: st.place, kind: st.kind, isEnd0: i === 1, isEnd1: i === pts.length - 1, streetRef: st };
          segs.add(seg, Math.min(ax, bx) - st.hw, Math.min(az, bz) - st.hw, Math.max(ax, bx) + st.hw, Math.max(az, bz) + st.hw);
          placeSegs[st.place].push(seg);
        }
      }
      for (const line of roads) {
        for (let i = 1; i < line.length; i++) {
          const [ax, az] = line[i - 1], [bx, bz] = line[i], hw = 2.6;
          segs.add({ ax, az, bx, bz, hw, road: true }, Math.min(ax, bx) - hw, Math.min(az, bz) - hw, Math.max(ax, bx) + hw, Math.max(az, bz) + hw);
        }
      }
      for (const [ax, az, bx, bz] of sanitizedLanes) {
        const hw = 1.15;
        segs.add({ ax, az, bx, bz, hw, lane: true }, Math.min(ax, bx) - hw, Math.min(az, bz) - hw, Math.max(ax, bx) + hw, Math.max(az, bz) + hw);
      }
    }
  }

  /* ---- the way to each quay: from the back of its run to the nearest of its place's streets or the roads ---- */
  // Laid once all buildings stand, checking BOTH masonry solids and residential houses (`placed`), rivers and closed
  // walls; falls back to a bounded 2.5 m A* detour around standing houses when no straight chord is clear.
  const QUAY_WAY_HW = 2.2, QUAY_WAY_REACH_M = 480, QUAY_WAY_GRADE = 0.22;
  quaysOf.forEach((run, at) => {
    if (!run.length) return;
    const ways = [...placeSegs[at]];
    for (const line of roads) for (let i = 1; i < line.length; i++) ways.push({ ax: line[i - 1][0], az: line[i - 1][1], bx: line[i][0], bz: line[i][1], hw: 2.6 });
    if (!ways.length) return;
    const mid = (run.length - 1) / 2, order = run.map((q, i) => i).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
    const quayPointBlocked = (x, z, pad = QUAY_WAY_HW) => {
      if (!inside(x, z, 4) || heightAt(x, z) < 0.22) return true;
      if (hitsClosedWall(x, z, pad)) return true;
      if (riverSegs.some(x, z, 24, (g) => segDist(x, z, g.ax, g.az, g.bx, g.bz) < g.channel + pad)) return true;
      if (solids.some(x, z, 40, (o) => rectDist(o, x, z) < pad)) return true;
      if (placed.some(x, z, 28, (o) => !o.isWharf && rectDist(o, x, z) < pad)) return true;
      return false;
    };
    const clear = (ax, az, bx, bz, pad = QUAY_WAY_HW) => {
      const L = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(L / 2.5));
      let h0 = heightAt(ax, az);
      if (segCrossesClosedWall(ax, az, bx, bz)) return false;
      for (let i = 1; i <= n; i++) {
        const x = ax + (bx - ax) * i / n, z = az + (bz - az) * i / n, h = heightAt(x, z);
        if (Math.abs(h - h0) > QUAY_WAY_GRADE * L / n) return false;
        if (quayPointBlocked(x, z, pad)) return false;
        h0 = h;
      }
      return true;
    };
    const routeQuayAStar = (ax, az, targets) => {
      if (!targets.length) return null;
      const cell = 2.5;
      let minX = ax, maxX = ax, minZ = az, maxZ = az;
      for (const tg of targets) {
        minX = Math.min(minX, tg.x); maxX = Math.max(maxX, tg.x);
        minZ = Math.min(minZ, tg.z); maxZ = Math.max(maxZ, tg.z);
      }
      minX -= 36; maxX += 36; minZ -= 36; maxZ += 36;
      const nx = Math.ceil((maxX - minX) / cell) + 1, nz = Math.ceil((maxZ - minZ) / cell) + 1;
      if (nx * nz > 24000) return null;
      const toIdx = (x, z) => {
        const ix = Math.round((x - minX) / cell), iz = Math.round((z - minZ) / cell);
        return (ix < 0 || iz < 0 || ix >= nx || iz >= nz) ? -1 : iz * nx + ix;
      };
      const start = toIdx(ax, az);
      if (start < 0) return null;
      const goals = new Set();
      let gxSum = 0, gzSum = 0;
      for (const tg of targets) {
        const gi = toIdx(tg.x, tg.z);
        if (gi >= 0) { goals.add(gi); gxSum += tg.x; gzSum += tg.z; }
      }
      if (!goals.size) return null;
      const hx0 = gxSum / goals.size, hz0 = gzSum / goals.size;
      const N = nx * nz;
      const blockedCell = new Int8Array(N); // 0 unknown, 1 free, -1 blocked
      const hCache = new Float32Array(N);
      const isFree = (idx) => {
        if (idx === start || goals.has(idx)) {
          if (blockedCell[idx] === 0) {
            const cx = minX + (idx % nx) * cell, cz = minZ + Math.floor(idx / nx) * cell;
            hCache[idx] = heightAt(cx, cz);
            blockedCell[idx] = 1;
          }
          return true;
        }
        const v = blockedCell[idx];
        if (v !== 0) return v > 0;
        const cx = minX + (idx % nx) * cell, cz = minZ + Math.floor(idx / nx) * cell;
        hCache[idx] = heightAt(cx, cz);
        const bad = quayPointBlocked(cx, cz, 1.55);
        blockedCell[idx] = bad ? -1 : 1;
        return !bad;
      };
      isFree(start);
      const gScore = new Float32Array(N).fill(Infinity);
      const parent = new Int32Array(N).fill(-1);
      const closed = new Uint8Array(N);
      const heapF = [], heapI = [];
      const push = (f, idx) => {
        let p = heapI.length;
        heapF.push(f); heapI.push(idx);
        while (p > 0) {
          const up = (p - 1) >> 1;
          if (heapF[up] <= f) break;
          heapF[p] = heapF[up]; heapI[p] = heapI[up];
          p = up;
        }
        heapF[p] = f; heapI[p] = idx;
      };
      const pop = () => {
        const top = heapI[0], f = heapF.pop(), idx = heapI.pop();
        const len = heapI.length;
        if (len) {
          let p = 0;
          for (;;) {
            let c = p * 2 + 1;
            if (c >= len) break;
            if (c + 1 < len && heapF[c + 1] < heapF[c]) c++;
            if (heapF[c] >= f) break;
            heapF[p] = heapF[c]; heapI[p] = heapI[c];
            p = c;
          }
          heapF[p] = f; heapI[p] = idx;
        }
        return top;
      };
      gScore[start] = 0;
      push(Math.hypot(ax - hx0, az - hz0), start);
      const dirs = [[1, 0, cell], [-1, 0, cell], [0, 1, cell], [0, -1, cell], [1, 1, cell * Math.SQRT2], [1, -1, cell * Math.SQRT2], [-1, 1, cell * Math.SQRT2], [-1, -1, cell * Math.SQRT2]];
      let hit = -1, expanded = 0;
      while (heapI.length && expanded < 8000) {
        const cur = pop();
        if (closed[cur]) continue;
        closed[cur] = 1;
        expanded++;
        if (goals.has(cur)) { hit = cur; break; }
        const ci = cur % nx, cj = Math.floor(cur / nx), ch = hCache[cur];
        for (const [di, dj, stepLen] of dirs) {
          const ni = ci + di, nj = cj + dj;
          if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue;
          const nb = nj * nx + ni;
          if (closed[nb] || !isFree(nb)) continue;
          if (di && dj && (!isFree(cj * nx + ni) || !isFree(nj * nx + ci))) continue;
          const grade = Math.abs(hCache[nb] - ch) / stepLen;
          if (grade > QUAY_WAY_GRADE + 0.04) continue;
          const ng = gScore[cur] + stepLen * (1 + 4 * grade * grade);
          if (ng < gScore[nb]) {
            gScore[nb] = ng;
            parent[nb] = cur;
            const nwx = minX + ni * cell, nwz = minZ + nj * cell;
            push(ng + Math.hypot(nwx - hx0, nwz - hz0) * 0.85, nb);
          }
        }
      }
      if (hit < 0) return null;
      const rev = [];
      for (let c = hit; c >= 0; c = parent[c]) rev.push([minX + (c % nx) * cell, minZ + Math.floor(c / nx) * cell]);
      rev.reverse();
      rev[0] = [ax, az];
      const match = targets.reduce((best, tg) => {
        const d = Math.hypot(tg.x - rev[rev.length - 1][0], tg.z - rev[rev.length - 1][1]);
        return (!best || d < best.d) ? { tg, d } : best;
      }, null);
      if (match) rev[rev.length - 1] = [match.tg.x, match.tg.z];
      // String-pull smoothing while preserving full house/solid/river/wall clearance.
      const smooth = [rev[0]];
      let i = 0;
      while (i < rev.length - 1) {
        let j = rev.length - 1;
        while (j > i + 1 && !clear(rev[i][0], rev[i][1], rev[j][0], rev[j][1], 1.55)) j--;
        smooth.push(rev[j]);
        i = j;
      }
      return smooth;
    };
    for (const k of order) {
      const q = run[k], nx = Math.sin(q.yaw), nz = Math.cos(q.yaw);
      // Its foot just behind the quay's back, where the deck meets the land.
      const ax = q.x + nx * (q.length / 2 + QUAY_WAY_HW + 0.5), az = q.z + nz * (q.length / 2 + QUAY_WAY_HW + 0.5);
      const ends = ways.map((g) => {
        const dx = g.bx - g.ax, dz = g.bz - g.az, l2 = dx * dx + dz * dz, t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((ax - g.ax) * dx + (az - g.az) * dz) / l2)) : 0;
        const x = g.ax + dx * t, z = g.az + dz * t;
        return { x, z, d: Math.hypot(x - ax, z - az) };
      }).filter((e) => e.d <= QUAY_WAY_REACH_M).sort((a, b) => a.d - b.d);
      const direct = ends.slice(0, 12).find((e) => e.d < 1 || clear(ax, az, e.x, e.z));
      let route = direct ? [[ax, az], [direct.x, direct.z]] : routeQuayAStar(ax, az, ends.filter((e) => e.d <= 240).slice(0, 6));
      if (!route || route.length < 2) continue;
      const pts = [[q.x + nx * (q.length / 2 - 0.5), q.z + nz * (q.length / 2 - 0.5)], ...route];
      const st = { pts, hw: QUAY_WAY_HW, kind: 'street', place: at, paved: 1, quay: true };
      streets.push(st);
      for (let i = 1; i < pts.length; i++) {
        const [sx, sz] = pts[i - 1], [ex, ez] = pts[i];
        const seg = { ax: sx, az: sz, bx: ex, bz: ez, hw: QUAY_WAY_HW, place: at, kind: 'street', streetRef: st };
        segs.add(seg, Math.min(sx, ex) - QUAY_WAY_HW, Math.min(sz, ez) - QUAY_WAY_HW, Math.max(sx, ex) + QUAY_WAY_HW, Math.max(sz, ez) + QUAY_WAY_HW);
        placeSegs[at].push(seg);
      }
      break;
    }
  });

  /* ---- general post-building street/path vs solid-wall solver: detour around blocking buildings or cleanly clip wall stubs ---- */
  {
    const deckCoords = waterfront.filter((w) => w && w.deck != null).map((w) => [w.x, w.z]);
    const isWalkableDeck = (o) => {
      if (!o || o.isWharf) return true;
      for (let i = 0; i < deckCoords.length; i++) {
        if (Math.hypot(o.x - deckCoords[i][0], o.z - deckCoords[i][1]) < 0.75) return true;
      }
      return false;
    };
    const findWallOrBuildingBlocker = (px, pz, pad = 0.32) => {
      if (hitsClosedWall(px, pz, pad + 0.45)) return { isWall: true };
      let hit = null;
      solids.some(px, pz, 38, (o) => {
        if (!isWalkableDeck(o) && rectDist(o, px, pz) < pad) { hit = o; return true; }
        return false;
      });
      if (hit) return hit;
      placed.some(px, pz, 28, (o) => {
        if (!isWalkableDeck(o) && rectDist(o, px, pz) < pad) { hit = o; return true; }
        return false;
      });
      return hit;
    };
    const chordClear = (ax, az, bx, bz, pad = 0.25) => {
      const L = Math.hypot(bx - ax, bz - az), steps = Math.max(2, Math.ceil(L / 1.4));
      for (let i = 0; i <= steps; i++) {
        const t = i / steps, x = ax + (bx - ax) * t, z = az + (bz - az) * t;
        if (!inside(x, z, 4) || heightAt(x, z) < 0.22) return false;
        if (riverSegs.some(x, z, 20, (g) => segDist(x, z, g.ax, g.az, g.bx, g.bz) < g.channel + 0.4)) return false;
        if (findWallOrBuildingBlocker(x, z, pad)) return false;
      }
      return true;
    };
    const detourAroundBuilding = (ax, az, bx, bz, obs, hw) => {
      if (!obs || obs.isWall || !(obs.w > 0) || !(obs.d > 0)) return null;
      const rx = obs.w * 0.5 + Math.min(hw, 2.2) + 1.15;
      const rz = obs.d * 0.5 + Math.min(hw, 2.2) + 1.15;
      const corners = [
        local(obs, -rx, -rz),
        local(obs, rx, -rz),
        local(obs, rx, rz),
        local(obs, -rx, rz),
      ];
      let cA = 0, dA = Infinity, cB = 0, dB = Infinity;
      for (let i = 0; i < 4; i++) {
        const da = Math.hypot(corners[i][0] - ax, corners[i][1] - az);
        const db = Math.hypot(corners[i][0] - bx, corners[i][1] - bz);
        if (da < dA) { dA = da; cA = i; }
        if (db < dB) { dB = db; cB = i; }
      }
      const tryChain = (indices) => {
        const pts = [[ax, az], ...indices.map((idx) => corners[idx]), [bx, bz]];
        let len = 0;
        for (let i = 1; i < pts.length; i++) {
          if (!chordClear(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], 0.22)) return null;
          len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        }
        return { via: indices.map((idx) => corners[idx]), len };
      };
      const candidates = [];
      if (cA === cB) {
        candidates.push([cA]);
      } else {
        const cw = [], ccw = [];
        for (let idx = cA; ; idx = (idx + 1) & 3) { cw.push(idx); if (idx === cB) break; }
        for (let idx = cA; ; idx = (idx + 3) & 3) { ccw.push(idx); if (idx === cB) break; }
        candidates.push(cw, ccw);
      }
      let best = null;
      for (const ch of candidates) {
        const res = tryChain(ch);
        if (res && (!best || res.len < best.len)) best = res;
      }
      return best ? best.via : null;
    };
    const trimEndBackFromWall = (pts, fromStart, pullM) => {
      if (pts.length < 2 || pullM <= 0) return pts;
      let rem = pullM;
      const out = fromStart ? pts.slice().reverse() : pts.slice();
      while (out.length >= 2 && rem > 0) {
        const a = out[out.length - 2], b = out[out.length - 1];
        const segL = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (segL <= rem + 0.25) {
          rem -= segL;
          out.pop();
        } else {
          const t = (segL - rem) / segL;
          out[out.length - 1] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
          rem = 0;
        }
      }
      return fromStart ? out.reverse() : out;
    };
    const polyLength = (pts) => {
      let s = 0;
      for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      return s;
    };
    const sanitizePolyline = (pts, hw) => {
      if (!pts || pts.length < 2) return { changed: false, runs: [] };
      // Sample polyline densely enough that no corner or narrow building wall is skipped between vertices.
      const dense = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
        const segL = Math.hypot(bx - ax, bz - az);
        const n = Math.max(1, Math.ceil(segL / 1.35));
        for (let k = 0; k < n; k++) {
          const t = k / n;
          dense.push([ax + (bx - ax) * t, az + (bz - az) * t]);
        }
      }
      dense.push(pts[pts.length - 1]);
      const blockers = dense.map(([px, pz]) => findWallOrBuildingBlocker(px, pz, 0.35));
      if (!blockers.some(Boolean)) return { changed: false, runs: [{ pts, clip0: false, clip1: false }] };
      const runs = [];
      let cur = [];
      let curClip0 = false;
      let i = 0;
      while (i < dense.length) {
        if (!blockers[i]) {
          cur.push(dense[i]);
          i++;
          continue;
        }
        // Found a blocked span [i .. j-1].
        const obs = blockers[i];
        let j = i;
        while (j < dense.length && blockers[j]) j++;
        if (cur.length >= 1 && j < dense.length && !obs.isWall) {
          const exitPt = cur[cur.length - 1], rePt = dense[j];
          const via = detourAroundBuilding(exitPt[0], exitPt[1], rePt[0], rePt[1], obs, hw);
          if (via && via.length) {
            for (const vp of via) cur.push(vp);
            i = j;
            continue;
          }
        }
        if (cur.length >= 2) runs.push({ pts: cur, clip0: curClip0, clip1: true });
        cur = [];
        curClip0 = true;
        i = j;
      }
      if (cur.length >= 2) runs.push({ pts: cur, clip0: curClip0, clip1: false });
      const pullM = Math.min(2.2, Math.max(0.85, hw * 0.75 + 0.55));
      const cleanRuns = [];
      for (const r of runs) {
        let p = r.pts;
        if (r.clip0) p = trimEndBackFromWall(p, true, pullM);
        if (r.clip1) p = trimEndBackFromWall(p, false, pullM);
        if (p.length < 2) continue;
        // Thin redundant collinear 1.35 m points while keeping corners & detours sharp.
        const simp = [p[0]];
        for (let k = 1; k < p.length - 1; k++) {
          const prev = simp[simp.length - 1], mid = p[k], nxt = p[k + 1];
          const d1x = mid[0] - prev[0], d1z = mid[1] - prev[1];
          const d2x = nxt[0] - mid[0], d2z = nxt[1] - mid[1];
          const l1 = Math.hypot(d1x, d1z), l2 = Math.hypot(d2x, d2z);
          if (l1 > 0.1 && l2 > 0.1 && (d1x * d2x + d1z * d2z) / (l1 * l2) > 0.998 && l1 < 12) continue;
          simp.push(mid);
        }
        simp.push(p[p.length - 1]);
        const L = polyLength(simp);
        // Drop short dead-end stubs that terminate against a solid wall on either end.
        if (L < 3.5 || ((r.clip0 || r.clip1) && L < 14.0 && (r.clip0 && r.clip1 || L < 10.5))) continue;
        cleanRuns.push({ pts: simp, clip0: r.clip0, clip1: r.clip1 });
      }
      return { changed: true, runs: cleanRuns };
    };

    let anyStreetEdited = false;
    const nextStreets = [];
    for (let si = 0; si < streets.length; si++) {
      const st = streets[si];
      if (st.quay || !st.pts || st.pts.length < 2) { nextStreets.push(st); continue; }
      const res = sanitizePolyline(st.pts, st.hw);
      if (!res.changed) { nextStreets.push(st); continue; }
      anyStreetEdited = true;
      for (const r of res.runs) {
        nextStreets.push({ ...st, pts: r.pts, vertexPaved: null });
      }
    }
    if (anyStreetEdited) {
      streets.splice(0, streets.length, ...nextStreets);
    }
    let anyRoadEdited = false;
    const nextRoads = [];
    for (let ri = 0; ri < roads.length; ri++) {
      const res = sanitizePolyline(roads[ri], 2.2);
      if (!res.changed) { nextRoads.push(roads[ri]); continue; }
      anyRoadEdited = true;
      for (const r of res.runs) nextRoads.push(r.pts);
    }
    if (anyRoadEdited) {
      roads.splice(0, roads.length, ...nextRoads);
    }
    let anyLaneEdited = false;
    const nextSanLanes = [], nextSanLanesLocal = [];
    for (let li = 0; li < sanitizedLanes.length; li++) {
      const [ax, az, bx, bz] = sanitizedLanes[li];
      const res = sanitizePolyline([[ax, az], [bx, bz]], 0.95);
      if (!res.changed) {
        nextSanLanes.push([ax, az, bx, bz]);
        nextSanLanesLocal.push(ax - ox, az - oz, bx - ox, bz - oz);
        continue;
      }
      anyLaneEdited = true;
      for (const r of res.runs) {
        for (let k = 1; k < r.pts.length; k++) {
          const [p0x, p0z] = r.pts[k - 1], [p1x, p1z] = r.pts[k];
          nextSanLanes.push([p0x, p0z, p1x, p1z]);
          nextSanLanesLocal.push(p0x - ox, p0z - oz, p1x - ox, p1z - oz);
        }
      }
    }
    if (anyLaneEdited) {
      sanitizedLanes.splice(0, sanitizedLanes.length, ...nextSanLanes);
      sanitizedLanesLocal.splice(0, sanitizedLanesLocal.length, ...nextSanLanesLocal);
    }
    if (anyStreetEdited || anyRoadEdited || anyLaneEdited) {
      segs = makeHash(24);
      for (let at = 0; at < placeSegs.length; at++) placeSegs[at].length = 0;
      for (const st of streets) {
        const pts = st.pts;
        for (let i = 1; i < pts.length; i++) {
          const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
          const seg = { ax, az, bx, bz, hw: st.hw, place: st.place, kind: st.kind, isEnd0: i === 1, isEnd1: i === pts.length - 1, streetRef: st };
          segs.add(seg, Math.min(ax, bx) - st.hw, Math.min(az, bz) - st.hw, Math.max(ax, bx) + st.hw, Math.max(az, bz) + st.hw);
          if (placeSegs[st.place]) placeSegs[st.place].push(seg);
        }
      }
      for (const line of roads) {
        for (let i = 1; i < line.length; i++) {
          const [ax, az] = line[i - 1], [bx, bz] = line[i], hw = 2.6;
          segs.add({ ax, az, bx, bz, hw, road: true }, Math.min(ax, bx) - hw, Math.min(az, bz) - hw, Math.max(ax, bx) + hw, Math.max(az, bz) + hw);
        }
      }
      for (const [ax, az, bx, bz] of sanitizedLanes) {
        const hw = 1.15;
        segs.add({ ax, az, bx, bz, hw, lane: true }, Math.min(ax, bx) - hw, Math.min(az, bz) - hw, Math.max(ax, bx) + hw, Math.max(az, bz) + hw);
      }
    }
  }

  /* ---- build paving ONCE from finalized sanitized streets, squares (exact polygons), roads and lanes ---- */
  for (const st of streets) {
    const pts = st.pts;
    if (!pts || pts.length < 2) continue;
    const width = st.hw * 2;
    const vp = st.vertexPaved;
    let run = [];
    for (let i = 0; i < pts.length; i++) {
      const [px, pz] = pts[i];
      if (!inside(px, pz, 4)) {
        if (run.length >= 2) paving.push({ points: run });
        run = [];
        continue;
      }
      run.push([px, pz, width, vp ? vp[i] : st.paved]);
    }
    if (run.length >= 2) paving.push({ points: run });
  }
  for (const sq of squares) {
    if (sq.kind === 'square' && inside(sq.x, sq.z, 4)) {
      paving.push({ poly: { x: sq.x, z: sq.z, rad: sq.rad, R: sq.R }, paved: 1 });
    }
  }
  for (const line of roads) {
    let run = [];
    for (let i = 0; i < line.length; i++) {
      const [px, pz] = line[i];
      if (!inside(px, pz, 4)) {
        if (run.length >= 2) paving.push({ points: run });
        run = [];
        continue;
      }
      run.push([px, pz, 4.4, 0.48]);
    }
    if (run.length >= 2) paving.push({ points: run });
  }
  for (const [ax, az, bx, bz] of sanitizedLanes) {
    if (inside(ax, az, 4) && inside(bx, bz, 4)) {
      paving.push({ points: [[ax, az, 1.7, 0.22], [bx, bz, 1.7, 0.22]] });
    }
  }

  /* ---- the open places: a well on a green; on a market place its cross, and stalls round it ---- */
  const furniture = [];
  const open = (x, z, reach) => inside(x, z, 8) && heightAt(x, z) > BOARD_DRY_M && !hitsRiverCorridor(footprint(x, z, reach, reach, 0), -1.0) && !taken(footprint(x, z, reach, reach, 0), 0.5) && !placed.some(x, z, reach, (o) => rectDist(o, x, z) <= reach * 0.5);
  const furnitureClear = (x, z, radius) => furniture.every((f) => Math.hypot(f.x - x, f.z - z) >= (f.radius || 1.8) + radius);
  const findClearPlazaSpot = (p, baseX, baseZ, reach, halfR, maxFrac = 0.60) => {
    const ok = (cx, cz) => open(cx, cz, reach) && streetEdge(cx, cz, halfR + 1.4) >= halfR + 0.30 && furnitureClear(cx, cz, halfR + 0.4);
    if (ok(baseX, baseZ)) return [baseX, baseZ];
    for (const r of [3.2, 4.8, 6.6]) {
      for (let i = 0; i < 12; i++) {
        const ang = (i / 12) * Math.PI * 2 + 0.21;
        const cx = p.x + Math.cos(ang) * r, cz = p.z + Math.sin(ang) * r;
        if (r > squareRadius(p, cx, cz) * maxFrac) continue;
        if (ok(cx, cz)) return [cx, cz];
      }
    }
    return null;
  };
  squares.forEach((p, at) => {
    if (p.kind === 'ground') return;
    if (p.kind === 'park') {
      const spot = findClearPlazaSpot(p, p.x, p.z, 4.2, 2.0, 0.72);
      if (spot) {
        const [wx, wz] = spot, y = heightAt(wx, wz), yaw = boardHashUnit(at, 79) * Math.PI;
        furnish(CITY_TYPE.WELL, wx, y, wz, yaw, 0, 0.5);
        furniture.push({ kind: 'well', x: wx, y, z: wz, yaw, width: 4.2, length: 4.2, radius: 2.15, halfLen: 0 });
      }
      return;
    }
    const crossSpot = findClearPlazaSpot(p, p.x, p.z, 3.2, 1.85, 0.58);
    if (crossSpot) {
      const [cx, cz] = crossSpot, y = heightAt(cx, cz);
      furnish(CITY_TYPE.MARKET_CROSS, cx, y, cz, 0, 0, 0.5);
      furniture.push({ kind: 'market_cross', x: cx, y, z: cz, yaw: 0, width: 3.6, length: 3.6, radius: 2.35, halfLen: 0, si: p.place, place: places[p.place]?.name ?? '' });
    }
    const place = places[p.place], n = place.kind === 'capital' ? 12 : 7;
    for (let k = 0; k < n; k++) {
      const a0 = k / n * 2 * Math.PI + 0.3;
      let chosen = null;
      for (const da of [0, 0.14, -0.14, 0.28, -0.28]) {
        for (const rf of [0.62, 0.52, 0.72]) {
          const a = a0 + da;
          const far = squareRadius(p, p.x + Math.cos(a), p.z + Math.sin(a)) * rf;
          const x = p.x + Math.cos(a) * far, z = p.z + Math.sin(a) * far;
          if (!open(x, z, 3.6) || !furnitureClear(x, z, 2.1)) continue;
          if (wayClearance(footprint(x, z, 2.8, 3.6, -a)).clearance < 0.35) continue;
          chosen = { a, x, z };
          break;
        }
        if (chosen) break;
      }
      if (!chosen) continue;
      const { a, x, z } = chosen, y = heightAt(x, z);
      const cloth = BOARD_STALL_CLOTHS[(k * 3 + place.name.length) % BOARD_STALL_CLOTHS.length];
      furnish(CITY_TYPE.STALL, x, y, z, -a, cloth, boardHashUnit(at * 31 + k, 83));
      // Physical stall footprint is 2.8 m × 3.6 m (board ±1.1×±1.5, posts ±1.3×±1.7, canopy ±1.4×±1.8):
      // capsule radius 1.42 m + halfLen 0.42 m matches the true frame cleanly without pushing behind-counter vendors.
      furniture.push({
        kind: 'stall', x, y, z, yaw: -a, width: 2.8, length: 3.6, radius: 1.42, halfLen: 0.42,
        si: p.place, place: place.name, stallIndex: k, cloth, marketCenter: [p.x, p.z],
      });
      stalls++;
    }
  });

  /* ---- the slighter works of the model: fences, the bridges of its tracks, churchyards, cairns, camps, hosts, works in hand ---- */
  const slight = (type, x, y, z, yaw, tone = 0.5) => pushTyped(type, x, y, z, yaw, tone, 0);
  const dry = (x, z, pad = 6) => inside(x, z, pad) && heightAt(x, z) > BOARD_DRY_M && !hitsRiverCorridor(footprint(x, z, 6, 6, 0), 1.0);
  // A run of fence from one point to another, a section at a time, each on its own ground; none where a building
  // stands or a street runs through.
  // On a bridge and at its two ±6 m approaches the way is open: no fence is run across it.
  const bridged = (x, z) => {
    for (const tb of trackBridgeSpecs) {
      if (inBridgeStrip(x, z, tb.x, tb.z, tb.ux, tb.uz, tb.span / 2 + 6, 4.5)) return true;
    }
    for (const q of roadCrossings) {
      const reach = Math.max(4.5, q.span / 2 + 2.6);
      if (inBridgeStrip(x, z, ox + q.x, oz + q.z, q.ux, q.uz, reach + 6, 4.8)) return true;
    }
    return false;
  };
  const snapRoadOrStreet = (bx, bz, outX, outZ, halfLen, px, pz, maxDist = 12) => {
    let bestD = maxDist, bestPt = null;
    segs.some(px, pz, maxDist + 16, (g) => {
      const dx = g.bx - g.ax, dz = g.bz - g.az, l2 = dx * dx + dz * dz;
      const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((px - g.ax) * dx + (pz - g.az) * dz) / l2)) : 0;
      const cx = g.ax + dx * t, cz = g.az + dz * t;
      if ((cx - bx) * outX + (cz - bz) * outZ <= halfLen * 0.45) return;
      const d = Math.hypot(px - cx, pz - cz);
      if (d < bestD) { bestD = d; bestPt = [cx, cz]; }
    });
    return bestPt;
  };
  const bridgeChordClear = (ax, az, bx, bz, pad = 1.6) => {
    if (segCrossesClosedWall(ax, az, bx, bz)) return false;
    const L = Math.hypot(bx - ax, bz - az), steps = Math.max(1, Math.ceil(L / 2.5));
    for (let s = 1; s <= steps; s++) {
      const x = ax + (bx - ax) * s / steps, z = az + (bz - az) * s / steps;
      if (!inside(x, z, 4) || heightAt(x, z) < 0.22) return false;
      if (hitsClosedWall(x, z, pad)) return false;
      if (riverSegs.some(x, z, 20, (g) => segDist(x, z, g.ax, g.az, g.bx, g.bz) < g.channel - 0.1)) return false;
      if (solids.some(x, z, 28, (o) => rectDist(o, x, z) < pad)) return false;
      if (placed.some(x, z, 22, (o) => !o.isWharf && rectDist(o, x, z) < pad)) return false;
    }
    return true;
  };
  const stampBridgeApproach = (bx, bz, ux, uz, length, width, deckY = null, isStone = true) => {
    const halfLen = length * 0.5;
    const baseW = isStone ? Math.max(4.4, width) : Math.min(3.0, Math.max(2.2, width));
    const pDeck = isStone ? 0.88 : 0.35;
    const pMid = isStone ? 0.78 : 0.30;
    const pEnd = isStone ? 0.68 : 0.24;
    for (const dir of [-1, 1]) {
      const outX = ux * dir, outZ = uz * dir;
      const ex = bx + outX * halfLen, ez = bz + outZ * halfLen;
      const inX = ex - outX * 2.0, inZ = ez - outZ * 2.0;
      const hBank = heightAt(ex + outX * 3.5, ez + outZ * 3.5);
      const drop = Number.isFinite(deckY) ? Math.max(0, deckY - hBank) : 0;
      const rampRun = Math.max(5.5, Math.min(18.0, 4.5 + drop * 4.0));
      const midX = ex + outX * (rampRun * 0.5), midZ = ez + outZ * (rampRun * 0.5);
      const extX = ex + outX * rampRun, extZ = ez + outZ * rampRun;
      const snapCand = snapRoadOrStreet(bx, bz, outX, outZ, halfLen, extX, extZ, 12);
      const snap = snapCand && bridgeChordClear(extX, extZ, snapCand[0], snapCand[1], isStone ? 1.8 : 1.2) ? snapCand : null;
      const seq = [
        [inX, inZ, baseW, pDeck],
        [ex, ez, baseW, pDeck],
        [midX, midZ, baseW * 0.95, pMid],
        [extX, extZ, baseW * 0.9, pEnd],
        ...(snap ? [[snap[0], snap[1], isStone ? Math.min(5.0, baseW) : baseW * 0.85, isStone ? 0.56 : 0.24]] : []),
      ];
      let run = [];
      for (const pt of seq) {
        if (!inside(pt[0], pt[1], 4)) {
          if (run.length >= 2) paving.push({ points: run });
          run = [];
          continue;
        }
        run.push(pt);
      }
      if (run.length >= 2) paving.push({ points: run });
    }
  };
  // Weld/miter torn roadside corners on legacy unmitered baked boards (`(flag & 4) === 0`), split any fence
  // crossing *across* a road/lane carriageway into clean `>= 4.2 m` gateways flanked by terminal posts,
  // preserve 100% of roadside verge fences (`streetEdge >= -0.15`), and pack terrain slope shear (`-100 + dzSlope`).
  const prepareFenceRuns = (raw) => {
    const segList = [];
    for (let k = 0; k + 4 < raw.length; k += 5) {
      const ax = ox + raw[k], az = oz + raw[k + 1], bx = ox + raw[k + 2], bz = oz + raw[k + 3], flag = raw[k + 4] | 0;
      if (Math.hypot(bx - ax, bz - az) < 1.2) continue;
      segList.push({ ax, az, bx, bz, stone: (flag & 1) !== 0, onWay: (flag & 2) !== 0, mitered: (flag & 4) !== 0 });
    }
    if (segList.length === 0 || segList.every((s) => s.mitered)) return segList;

    const epHash = makeHash(8);
    const eps = [];
    for (let i = 0; i < segList.length; i++) {
      const s = segList[i];
      const a = { seg: i, end: 0, x: s.ax, z: s.az };
      const b = { seg: i, end: 1, x: s.bx, z: s.bz };
      eps.push(a, b);
      epHash.add(a, a.x - 3.2, a.z - 3.2, a.x + 3.2, a.z + 3.2);
      epHash.add(b, b.x - 3.2, b.z - 3.2, b.x + 3.2, b.z + 3.2);
    }
    const exactConnected = (ep) => {
      let deg = 0;
      epHash.some(ep.x, ep.z, 0.3, (o) => { if (o.seg !== ep.seg && Math.hypot(o.x - ep.x, o.z - ep.z) < 0.2) deg++; return deg > 0; });
      return deg > 0;
    };
    const snapped = new Uint8Array(eps.length);
    for (let ei = 0; ei < eps.length; ei++) {
      if (snapped[ei]) continue;
      const eA = eps[ei], sA = segList[eA.seg];
      if (sA.mitered || exactConnected(eA)) continue;
      let bestIdx = -1, bestDist = 3.05;
      epHash.some(eA.x, eA.z, 3.1, (eB) => {
        if (eB.seg === eA.seg) return false;
        const j = eB.seg * 2 + eB.end;
        if (snapped[j] || exactConnected(eB)) return false;
        const sB = segList[eB.seg];
        if (!sA.onWay && !sB.onWay) return false;
        const d = Math.hypot(eB.x - eA.x, eB.z - eA.z);
        if (d < bestDist && d > 0.08) {
          // Do not weld opposite verges across a lane carriageway!
          const mx = 0.5 * (eA.x + eB.x), mz = 0.5 * (eA.z + eB.z);
          if (streetEdge(mx, mz, 2.5) >= -0.15) {
            bestDist = d;
            bestIdx = j;
          }
        }
        return false;
      });
      if (bestIdx >= 0) {
        const eB = eps[bestIdx], sB = segList[eB.seg];
        const oAx = eA.end === 0 ? sA.bx : sA.ax, oAz = eA.end === 0 ? sA.bz : sA.az;
        const oBx = eB.end === 0 ? sB.bx : sB.ax, oBz = eB.end === 0 ? sB.bz : sB.az;
        const lA = Math.hypot(eA.x - oAx, eA.z - oAz) || 1, lB = Math.hypot(eB.x - oBx, eB.z - oBz) || 1;
        const uAx = (eA.x - oAx) / lA, uAz = (eA.z - oAz) / lA;
        const uBx = (eB.x - oBx) / lB, uBz = (eB.z - oBz) / lB;
        const det = uAx * uBz - uAz * uBx;
        let jx = 0.5 * (eA.x + eB.x), jz = 0.5 * (eA.z + eB.z);
        if (Math.abs(det) > 0.2) {
          const dx = eB.x - eA.x, dz = eB.z - eA.z;
          const tA = (dx * uBz - dz * uBx) / det;
          const tB = (dx * uAz - dz * uAx) / det;
          if (Math.abs(tA) <= 3.2 && Math.abs(tB) <= 3.2) {
            const cx = eA.x + uAx * tA, cz = eA.z + uAz * tA;
            if (streetEdge(cx, cz, 2.5) >= -0.15) { jx = cx; jz = cz; }
          }
        }
        if (eA.end === 0) { sA.ax = jx; sA.az = jz; } else { sA.bx = jx; sA.bz = jz; }
        if (eB.end === 0) { sB.ax = jx; sB.az = jz; } else { sB.bx = jx; sB.bz = jz; }
        eA.x = jx; eA.z = jz; eB.x = jx; eB.z = jz;
        snapped[ei] = 1;
        snapped[bestIdx] = 1;
      }
    }
    // Also snap dangling inland field-divider endpoints onto shifted roadside fences at T-junctions.
    const onWayHash = makeHash(16);
    for (const s of segList) {
      if (s.onWay) onWayHash.add(s, Math.min(s.ax, s.bx) - 3.0, Math.min(s.az, s.bz) - 3.0, Math.max(s.ax, s.bx) + 3.0, Math.max(s.az, s.bz) + 3.0);
    }
    for (let ei = 0; ei < eps.length; ei++) {
      if (snapped[ei]) continue;
      const ep = eps[ei], s = segList[ep.seg];
      if (s.onWay || s.mitered || exactConnected(ep)) continue;
      let bestD = 2.65, bestX = ep.x, bestZ = ep.z, hit = false;
      onWayHash.some(ep.x, ep.z, 2.8, (w) => {
        const dx = w.bx - w.ax, dz = w.bz - w.az, l2 = dx * dx + dz * dz;
        if (l2 < 1e-6) return false;
        const t = Math.max(0, Math.min(1, ((ep.x - w.ax) * dx + (ep.z - w.az) * dz) / l2));
        const px = w.ax + dx * t, pz = w.az + dz * t, d = Math.hypot(px - ep.x, pz - ep.z);
        if (d < bestD && d > 0.05 && streetEdge(0.5 * (ep.x + px), 0.5 * (ep.z + pz), 2.5) >= -0.15) {
          bestD = d; bestX = px; bestZ = pz; hit = true;
        }
        return false;
      });
      if (hit) {
        if (ep.end === 0) { s.ax = bestX; s.az = bestZ; } else { s.bx = bestX; s.bz = bestZ; }
        ep.x = bestX; ep.z = bestZ;
      }
    }
    return segList;
  };

  const layFenceSubRun = (ax, az, bx, bz, stone) => {
    if (Math.hypot(bx - ax, bz - az) < 1.65) return;
    built.fences += layFence(ax, az, bx, bz, stone, { clear: (x, z) => dry(x, z) && !bridged(x, z) && streetEdge(x, z, 2.5) >= -0.15 && !placed.some(x, z, 4, (o) => rectDist(o, x, z) <= 1.2) && !solids.some(x, z, 4, (o) => rectDist(o, x, z) <= 1.2) });
  };

  const fence = (ax, az, bx, bz, stone) => {
    const L = Math.hypot(bx - ax, bz - az);
    if (L < 1.65) return;
    const ux = (bx - ax) / L, uz = (bz - az) / L;
    const samples = Math.max(2, Math.ceil(L / 0.85));
    const gaps = [];
    let gapStart = -1;
    for (let s = 0; s <= samples; s++) {
      const d = (s / samples) * L;
      const inWay = streetEdge(ax + ux * d, az + uz * d, 2.5) < -0.15;
      if (inWay && gapStart < 0) gapStart = d;
      else if (!inWay && gapStart >= 0) {
        const prevD = ((s - 1) / samples) * L;
        const mid = 0.5 * (gapStart + prevD), half = Math.max(2.1, 0.5 * (prevD - gapStart) + 0.35);
        gaps.push([Math.max(0, mid - half), Math.min(L, mid + half)]);
        gapStart = -1;
      }
    }
    if (gapStart >= 0) {
      const mid = 0.5 * (gapStart + L), half = Math.max(2.1, 0.5 * (L - gapStart) + 0.35);
      gaps.push([Math.max(0, mid - half), L]);
    }
    if (gaps.length === 0) {
      layFenceSubRun(ax, az, bx, bz, stone);
      return;
    }
    // Merge overlapping `>= 4.2 m` carriageway gateway openings and emit flanked sub-runs.
    const merged = [gaps[0]];
    for (let g = 1; g < gaps.length; g++) {
      const prev = merged[merged.length - 1];
      if (gaps[g][0] <= prev[1] + 1.4) prev[1] = Math.max(prev[1], gaps[g][1]);
      else merged.push(gaps[g]);
    }
    let cur = 0;
    for (const [g0, g1] of merged) {
      if (g0 - cur >= 1.65) layFenceSubRun(ax + ux * cur, az + uz * cur, ax + ux * g0, az + uz * g0, stone);
      cur = Math.max(cur, g1);
    }
    if (L - cur >= 1.65) layFenceSubRun(ax + ux * cur, az + uz * cur, bx, bz, stone);
  };
  for (const run of prepareFenceRuns(works.fences ?? [])) fence(run.ax, run.az, run.bx, run.bz, run.stone);
  // Urban residential backyard & garden lot fences exported from C&C `b.lot` polygons (skipping the street-front edge).
  for (const lot of board.buildings.lots ?? []) {
    const pts = lot?.pts;
    if (!pts || pts.length < 6) continue;
    const m = Math.floor(pts.length / 2);
    let frontEdge = -1, bestWayD = Infinity;
    for (let e = 0; e < m; e++) {
      const mx = ox + 0.5 * (pts[e * 2] + pts[((e + 1) % m) * 2]);
      const mz = oz + 0.5 * (pts[e * 2 + 1] + pts[((e + 1) % m) * 2 + 1]);
      const d = streetEdge(mx, mz, 8);
      if (d < bestWayD) { bestWayD = d; frontEdge = e; }
    }
    for (let e = 0; e < m; e++) {
      if (e === frontEdge && bestWayD < 4.5) continue;
      const ax = ox + pts[e * 2], az = oz + pts[e * 2 + 1];
      const bx = ox + pts[((e + 1) % m) * 2], bz = oz + pts[((e + 1) % m) * 2 + 1];
      fence(ax, az, bx, bz, Boolean(lot.stone));
    }
  }
  // A bridge `need` metres long from bank to bank, its middle at x, z and running along u, its deck at `deck`: of stone,
  // as few arches as reach, each of the least span of three that does (js/old-world-works.js WORKS_BRIDGE), `width`
  // wide; or of timber, as few bents as reach, in as few lengths as its longest. Answers how long it is as built, and
  // its buildings.
  const footbridgeMost = WORKS_BRIDGE.bent * WORKS_BRIDGE.bents[WORKS_BRIDGE.bents.length - 1] + 0.6;
  const layBridge = (x, z, ux, uz, need, deck, stone, width) => {
    let pieces, each, type;
    if (stone) {
      pieces = Math.max(1, Math.ceil(need / WORKS_BRIDGE.arches[WORKS_BRIDGE.arches.length - 1]));
      each = WORKS_BRIDGE.arches.find((span) => span * pieces >= need) ?? WORKS_BRIDGE.arches[WORKS_BRIDGE.arches.length - 1];
      type = pieces > 1 ? CITY_TYPE.STONE_BRIDGE_SPAN : CITY_TYPE.STONE_BRIDGE;
    } else {
      pieces = Math.max(1, Math.ceil(need / footbridgeMost));
      const bents = Math.max(WORKS_BRIDGE.bents[0], Math.min(WORKS_BRIDGE.bents[WORKS_BRIDGE.bents.length - 1], Math.ceil((need / pieces - 0.6) / WORKS_BRIDGE.bent - 1e-6)));
      each = WORKS_BRIDGE.bent * bents + 0.6;
      type = CITY_TYPE.FOOTBRIDGE;
    }
    const length = pieces * each, cityIndices = [];
    for (let a = 0; a < pieces; a++) {
      const along = (a + 0.5) * each - length / 2;
      pushTyped(cityVariant(type, stone ? width : null, each), x + ux * along, deck, z + uz * along, Math.atan2(ux, uz), 0.5, 0);
      cityIndices.push(typedTypes.length - 1);
      built.bridges++;
    }
    // Attach physical sloped approach ramps at BOTH bridge ends whenever the bridge deck stands above the riverbank road,
    // so elevated bridges connect flush into the street regardless of coarse terrain heightfield grid spacing.
    const ramps = { neg: null, pos: null };
    for (const dir of [-1, 1]) {
      const outX = ux * dir, outZ = uz * dir;
      const ex = x + outX * (length * 0.5), ez = z + outZ * (length * 0.5);
      const hNear = heightAt(ex + outX * 2.5, ez + outZ * 2.5);
      const hMid = heightAt(ex + outX * 6.5, ez + outZ * 6.5);
      const hFar = heightAt(ex + outX * 10.5, ez + outZ * 10.5);
      const dropEst = Math.max(deck - hNear, deck - hMid, deck - hFar);
      const endInBank = hitsRiverCorridor(footprint(ex + outX * 1.5, ez + outZ * 1.5, width, 3.0, Math.atan2(outX, outZ)), 1.5);
      if (dropEst > 0.15 || (endInBank && dropEst > 0.08)) {
        const rampDrop = WORKS_BRIDGE.rampDrops.find((d) => d >= dropEst - 0.12) ?? WORKS_BRIDGE.rampDrops[WORKS_BRIDGE.rampDrops.length - 1];
        const rampType = cityVariant(stone ? CITY_TYPE.STONE_BRIDGE_RAMP : CITY_TYPE.FOOTBRIDGE_RAMP, stone ? width : null, null, +(rampDrop + 1.2).toFixed(2));
        const rampRun = CITY_BUILDING_TYPES[rampType].length;
        const rx = ex + outX * (rampRun * 0.5 - 0.25), rz = ez + outZ * (rampRun * 0.5 - 0.25);
        pushTyped(rampType, rx, deck, rz, Math.atan2(outX, outZ), 0.5, 0);
        cityIndices.push(typedTypes.length - 1);
        ramps[dir < 0 ? 'neg' : 'pos'] = { run: rampRun, drop: rampDrop };
      }
    }
    return { length, cityIndices, ramps };
  };
  // A track's bridge and road/street crossings: seated above channel flood levels with masonry or timber piers.
  const bridges = [];
  for (const tb of trackBridgeSpecs) {
    const { x, z, ux, uz, span, isStone, crossing } = tb, half = span / 2;
    if (!inside(x, z, 12)) continue;
    // Deduplicate track crossings that collide with a primary road crossing (which builds the aligned wide bridge).
    if (roadCrossings.some((q) => Math.hypot(ox + q.x - x, oz + q.z - z) < 18)) continue;
    const hA = heightAt(x - ux * (half + 2.5), z - uz * (half + 2.5));
    const hB = heightAt(x + ux * (half + 2.5), z + uz * (half + 2.5));
    if (Math.max(hA, hB) <= 0.12) continue;
    const minNavDeck = (crossing && crossing.hw >= 5.5) ? (crossing.wy + (isStone ? 2.45 : 2.05)) : -Infinity;
    const deck = Math.max(Math.max(hA, hB, BOARD_DRY_M) + 0.42, minNavDeck);
    const width = isStone ? WORKS_BRIDGE.widths[0] : CITY_BUILDING_TYPES[CITY_TYPE.FOOTBRIDGE].width;
    const { length: totalLen, cityIndices, ramps } = layBridge(x, z, ux, uz, span + 4.0, deck, isStone, width);
    bridges.push({ x, z, ux, uz, length: totalLen, halfWidth: width * 0.5, deckY: deck, span, isStone, cityIndices, ramps, collapsed: false });
    stampBridgeApproach(x, z, ux, uz, totalLen, width, deck, isStone);
  }
  // A road's or arterial street's bridge where it crosses a river: stone, the road's width, bank to bank in arches.
  for (const q of roadCrossings) {
    const x = ox + q.x, z = oz + q.z, reach = Math.max(4.5, q.span / 2 + 2.6);
    if (!inside(x, z, 12)) continue;
    if (bridges.some((b) => Math.hypot(b.x - x, b.z - z) < 14)) continue;
    if (!segs.some(x, z, reach + 22, (g) => segDist(x, z, g.ax, g.az, g.bx, g.bz) <= reach + 14)) continue;
    const hA = heightAt(x - q.ux * (reach + 1.5), z - q.uz * (reach + 1.5));
    const hB = heightAt(x + q.ux * (reach + 1.5), z + q.uz * (reach + 1.5));
    if (Math.max(hA, hB) <= 0.12) continue;
    const crossing = measureRiverCrossingAt(x, z, q.ux, q.uz);
    const isStone = q.stone !== false;
    const minNavDeck = (crossing && crossing.hw >= 5.5) ? (crossing.wy + (isStone ? 2.45 : 2.05)) : -Infinity;
    const deck = Math.max(Math.max(hA, hB, BOARD_DRY_M) + BOARD_ROAD_BRIDGE.rise, minNavDeck);
    const bridgeWidth = isStone ? BOARD_ROAD_BRIDGE.width : CITY_BUILDING_TYPES[CITY_TYPE.FOOTBRIDGE].width;
    const { length, cityIndices, ramps } = layBridge(x, z, q.ux, q.uz, reach * 2, deck, isStone, bridgeWidth);
    bridges.push({ x, z, ux: q.ux, uz: q.uz, length, halfWidth: bridgeWidth * 0.5, deckY: deck, span: q.span, isStone, cityIndices, ramps, collapsed: false });
    stampBridgeApproach(x, z, q.ux, q.uz, length, bridgeWidth, deck, isStone);
    built.roadBridges++;
  }
  // A churchyard: a dry-stone wall about it, and rows of carved gravestones, chest tombs & crosses inside its polygon.
  // Even churchyards with zero burials in the recent 20-year window carry older weathered parish graves.
  const yardInPoly = (pts, px, pz) => {
    let insidePoly = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0], zi = pts[i][1], xj = pts[j][0], zj = pts[j][1];
      if (((zi > pz) !== (zj > pz)) && (px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi)) insidePoly = !insidePoly;
    }
    return insidePoly;
  };
  const yardWallDist = (pts, px, pz) => {
    let best = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      best = Math.min(best, segDist(px, pz, a[0], a[1], b[0], b[1]));
    }
    return best;
  };
  const yardCentroids = [];
  for (const yard of works.yards ?? []) {
    const p = yard.points, m = p.length / 2;
    if (m < 3) continue;
    const pts = [];
    let cx = 0, cz = 0, bestLen = -1, yardYaw = 0;
    for (let k = 0; k < m; k++) {
      const ax = ox + p[k * 2], az = oz + p[k * 2 + 1];
      const bx = ox + p[((k + 1) % m) * 2], bz = oz + p[((k + 1) % m) * 2 + 1];
      pts.push([ax, az]);
      cx += ax; cz += az;
      const edgeLen = Math.hypot(bx - ax, bz - az);
      if (edgeLen > bestLen) { bestLen = edgeLen; yardYaw = Math.atan2(bz - az, bx - ax); }
      fence(ax, az, bx, bz, 1);
    }
    cx /= m; cz /= m;
    yardCentroids.push([cx, cz]);
    built.yards++;
    // Sweep aligned rows inside the churchyard polygon so gravestones sit cleanly inside the walls.
    const cY = Math.cos(yardYaw), sY = Math.sin(yardYaw);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [px, pz] of pts) {
      const dx = px - cx, dz = pz - cz;
      const u = dx * cY + dz * sY, v = -dx * sY + dz * cY;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u);
      v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const slots = [];
    const stepU = 4.0, stepV = 3.8;
    for (let v = v0 + 2.0, row = 0; v <= v1 - 1.8; v += stepV, row++) {
      for (let u = u0 + 2.0 + (row % 2) * 0.6; u <= u1 - 1.8; u += stepU) {
        const x = cx + u * cY - v * sY, z = cz + u * sY + v * cY;
        if (!yardInPoly(pts, x, z) || yardWallDist(pts, x, z) < 1.55) continue;
        if (!dry(x, z) || placed.some(x, z, 12, (o) => rectDist(o, x, z) <= 1.2)) continue;
        slots.push([x, z]);
      }
    }
    if (!slots.length && dry(cx, cz) && !placed.some(cx, cz, 12, (o) => rectDist(o, cx, cz) <= 0.8)) {
      slots.push([cx, cz]);
    }
    const targetPlots = Math.min(slots.length, Math.min(10, Math.max(3, Math.ceil(Math.max(yard.graves || 0, 10) / 4))));
    for (let g = 0; g < targetPlots; g++) {
      const idx = Math.floor((g * slots.length) / Math.max(1, targetPlots));
      const [x, z] = slots[idx];
      const jitter = (boardHashUnit(yard.church, 101 + g) - 0.5) * 0.14;
      slight(CITY_TYPE.GRAVES, x, heightAt(x, z), z, yardYaw + jitter, 0.42 + boardHashUnit(yard.church, 131 + g) * 0.30);
      built.graves++;
    }
  }
  // Parish churches without an explicit walled yard polygon also carry a modest burial plot on clear open ground beside or behind the nave.
  for (let ci = 0; ci < churches.length; ci++) {
    const ch = churches[ci];
    if (yardCentroids.some(([yx, yz]) => Math.hypot(yx - ch.x, yz - ch.z) < 28)) continue;
    const hw = (ch.w ?? 10) * 0.5, hd = (ch.d ?? 18) * 0.5, cy = Math.cos(ch.yaw ?? 0), sy = Math.sin(ch.yaw ?? 0);
    const probes = [
      [hw + 3.4, 1.5], [-(hw + 3.4), 1.5], [0, hd + 3.6], [hw + 3.4, -2.5], [-(hw + 3.4), -2.5],
    ];
    let placedHere = 0;
    for (let pi = 0; pi < probes.length && placedHere < 2; pi++) {
      const [lx, lz] = probes[pi];
      const gx = ch.x + lx * cy + lz * sy, gz = ch.z - lx * sy + lz * cy;
      if (!dry(gx, gz)) continue;
      if (streetEdge(gx, gz, 2.8) <= 0.6) continue;
      if (placed.some(gx, gz, 10, (o) => rectDist(o, gx, gz) <= 1.8)) continue;
      if (solids.some(gx, gz, 10, (o) => rectDist(o, gx, gz) <= 1.8)) continue;
      slight(CITY_TYPE.GRAVES, gx, heightAt(gx, gz), gz, (ch.yaw ?? 0) + (boardHashUnit(ci, 149 + pi) - 0.5) * 0.12, 0.45 + boardHashUnit(ci, 157 + pi) * 0.25);
      built.graves++;
      placedHere++;
    }
  }
  const cairns = works.memorials ?? [];
  for (let k = 0; k + 1 < cairns.length; k += 2) { const x = ox + cairns[k], z = oz + cairns[k + 1]; if (dry(x, z)) { slight(CITY_TYPE.CAIRN, x, heightAt(x, z), z, boardHashUnit(k, 103) * Math.PI); built.cairns++; } }
  // Tents in rings about a middle: a robbers' camp in the woods, a host in the field under its standard.
  const camp = (x, z, tents, paint, seed) => {
    for (let t = 0, ring = 0, at = 0; t < tents; t++, at++) {
      const around = 5 + ring * 5; if (at >= around) { ring++; at = 0; }
      const a = at / around * 2 * Math.PI + ring * 0.5, far = 6 + ring * 5.5, tx = x + Math.cos(a) * far, tz = z + Math.sin(a) * far;
      if (!dry(tx, tz) || placed.some(tx, tz, 5, (o) => rectDist(o, tx, tz) <= 2)) continue;
      slight(CITY_TYPE.TENT, tx, heightAt(tx, tz), tz, Math.atan2(tx - x, tz - z), paint + 0.3 + 0.65 * boardHashUnit(seed, t)); built.tents++;
    }
  };
  const camps = works.camps ?? [];
  for (let k = 0; k + 2 < camps.length; k += 3) camp(ox + camps[k], oz + camps[k + 1], Math.max(3, Math.min(9, Math.round(camps[k + 2] / 4))), CITY_PAINT.BROWN, 107 + k);
  // A host within a town's walls, or among its houses where it has none, is quartered in them and pitches no camp; its
  // standard flies there only where its people raise one of cloth, which the earthen towns of the Americas do not.
  const quarteredIn = (x, z) => places.find((pl) => (pl.wall?.rad?.length || pl.reach > 0 || pl.radius > 0) && Math.hypot(x - pl.x, z - pl.z) <= placeWallRadiusAt(pl, x, z)) ?? null;
  (works.armies ?? []).forEach((host, at) => {
    const x = ox + host.x, z = oz + host.z;
    if (!dry(x, z)) return;
    const town = quarteredIn(x, z);
    if (!town?.earthen) { slight(CITY_TYPE.STANDARD, x, heightAt(x, z), z, boardHashUnit(at, 109) * Math.PI, BOARD_CLOTHS[(host.house | 0) % BOARD_CLOTHS.length] + 0.6); built.standards++; }
    if (!town) camp(x, z, Math.max(4, Math.min(24, Math.round(host.men / 25))), CITY_PAINT.LINEN, 113 + at);
  });
  // A work in hand. On a building that stands (its fabric being mended, raised or rebuilt): a scaffold against its
  // back, a side or its front, whichever is clear, its frame to the wall — tall masonry buildings and major fabric
  // works erect a 16th-century wooden construction crane with pulleys & treadwheel windlass. On open ground:
  // scaffold (or wooden derrick crane for major sites) and stacks where it will stand.
  const clearAt = (x, z, yaw, scType, but) => {
    if (!dry(x, z)) return false;
    const T = CITY_BUILDING_TYPES[scType];
    const fp = footprint(x, z, T.width, T.length, yaw);
    if (wayClearance(fp).clearance < 0.45) return false;
    if (hitsRiverCorridor(fp, 0.3)) return false;
    if (taken(fp, 0.5)) return false;
    if (!furnitureClear(x, z, Math.max(T.width, T.length) * 0.5 + 0.5)) return false;
    return !placed.some(x, z, Math.hypot(T.width, T.length) * 0.5 + 3, (o) => o !== but && cityFootprintsOverlap(fp, o, 0.35));
  };
  const tallCraneType = cityVariant(CITY_TYPE.SCAFFOLD, null, null, 12);
  for (const site of works.sites ?? []) {
    const x = ox + site.x, z = oz + site.z;
    const siteDone = Number.isFinite(site.done) ? Math.max(0, Math.min(1, site.done)) : 0.5;
    const siteStalled = Boolean(site.stalled);
    if (dry(x, z)) constructionYards.push({ x, z, done: siteDone, stalled: siteStalled, kind: site.kind || 'build' });
    let on = null;
    placed.some(x, z, 1, (o) => { if (rectDist(o, x, z) > 0.5) return false; on = o; return true; });
    if (!on) {
      if (site.kind !== 'fabric') {
        const yaw = boardHashUnit(Math.round(x), Math.round(z)) * Math.PI;
        const useCrane = siteDone >= 0.40 || boardHashUnit(Math.round(x) + 17, Math.round(z) - 23) < 0.38;
        const scType = useCrane && clearAt(x, z, yaw, tallCraneType, null)
          ? tallCraneType
          : clearAt(x, z, yaw, CITY_TYPE.SCAFFOLD, null) ? CITY_TYPE.SCAFFOLD : -1;
        if (scType >= 0) {
          slight(scType, x, heightAt(x, z), z, yaw);
          built.scaffolds++;
        }
      }
      continue;
    }
    const tall = (on.h ?? 0) >= 7.5 || Math.max(on.w, on.d) >= 13 || siteDone >= 0.55;
    const candidates = (tall && siteDone >= 0.30) ? [[tallCraneType, 3.2], [CITY_TYPE.SCAFFOLD, 2.8]] : [[CITY_TYPE.SCAFFOLD, 2.8]];
    let done = false;
    for (const [scType, scOff] of candidates) {
      for (const [ux, uz, half, turn] of [[0, 1, on.d / 2, Math.PI], [1, 0, on.w / 2, -Math.PI / 2], [-1, 0, on.w / 2, Math.PI / 2], [0, -1, on.d / 2, 0]]) {
        const [px, pz] = local(on, ux * (half + scOff), uz * (half + scOff));
        const scYaw = on.yaw + turn;
        if (!clearAt(px, pz, scYaw, scType, on)) continue;
        slight(scType, px, heightAt(px, pz), pz, scYaw); built.scaffolds++;
        done = true;
        break;
      }
      if (done) break;
    }
  }
  // Plague & quarantine indicators: pyre count & intensity scale with infection share; dark quarantine standards at gates.
  const simDayNow = board.day ?? 0;
  for (let pi = 0; pi < places.length; pi++) {
    const pl = places[pi];
    if (!pl) continue;
    const pop = Math.max(1, pl.people || 100);
    const infShare = Math.max(0, Math.min(1, (pl.infected || 0) / pop));
    const quarantined = (pl.quarantineUntil ?? 0) > simDayNow;
    if (pl.infected > 0 || pl.pyres) {
      const pyreGoal = Math.max(1, Math.min(3, Math.ceil(infShare * 12) || (pl.pyres ? 1 : 0)));
      const pyreIntensity = Math.min(1.65, 0.98 + infShare * 2.2);
      const rOut = Math.max(36, (pl.reach || pl.radius || 70) * 0.92);
      let laid = 0;
      for (let tries = 0; tries < 14 && laid < pyreGoal; tries++) {
        const a = (tries / 14) * Math.PI * 2 + 0.4 + laid * 0.9;
        const px = pl.x + Math.cos(a) * rOut, pz = pl.z + Math.sin(a) * rOut;
        if (!dry(px, pz) || streetEdge(px, pz, 4) < 3.0 || placed.some(px, pz, 8, (o) => rectDist(o, px, pz) <= 4)) continue;
        burningSites.push({ x: px, y: heightAt(px, pz) + 0.65, z: pz, intensity: pyreIntensity, smokeOnly: false, seed: 13.7 + pi * 2.1 + laid * 0.7 });
        if (!pl.earthen && laid === 0) {
          slight(CITY_TYPE.STANDARD, px + 3.2, heightAt(px + 3.2, pz), pz, a, CITY_PAINT.DARK + 0.4);
          built.standards++;
        }
        laid++;
      }
    }
    if (quarantined && !pl.earthen) {
      // Dark quarantine warning standards beside the nearest gate(s) of a quarantined town.
      let qPlaced = 0;
      for (let gi = 0; gi < gates.length && qPlaced < 2; gi++) {
        const g = gates[gi];
        if (Math.hypot(g.x - pl.x, g.z - pl.z) > Math.max(140, (pl.reach || 120) * 1.4)) continue;
        const gx = g.x + 3.6, gz = g.z + 2.4;
        if (dry(gx, gz)) {
          slight(CITY_TYPE.STANDARD, gx, heightAt(gx, gz), gz, 0.4 * gi, CITY_PAINT.DARK + 0.35);
          built.standards++;
          qPlaced++;
        }
      }
    }
    // Festivals & tourneys: vivid crimson/gold heraldic standards around the town square + evening festival bonfire.
    const isFest = (pl.festivalUntil ?? 0) > simDayNow || Boolean(pl.tourney);
    if (isFest && !pl.earthen) {
      const sq = squares.find((s) => Math.hypot(s.x - pl.x, s.z - pl.z) < Math.max(95, (pl.reach || 80) * 0.9)) ?? { x: pl.x, z: pl.z, mean: 16 };
      const ringR = Math.max(7.5, Math.min(18, (sq.mean || 14) * 0.62));
      const festPaints = [CITY_PAINT.RED, CITY_PAINT.GOLD, CITY_PAINT.BLUE, CITY_PAINT.RED];
      const bannerCount = pl.tourney ? 4 : 3;
      for (let bi = 0; bi < bannerCount; bi++) {
        const ba = (bi / bannerCount) * Math.PI * 2 + 0.35;
        const bx = sq.x + Math.cos(ba) * ringR, bz = sq.z + Math.sin(ba) * ringR;
        if (!dry(bx, bz) || placed.some(bx, bz, 4, (o) => rectDist(o, bx, bz) <= 1.8)) continue;
        slight(CITY_TYPE.STANDARD, bx, heightAt(bx, bz), bz, ba + Math.PI * 0.5, festPaints[bi % festPaints.length] + 0.65);
        built.standards++;
      }
      if (dry(sq.x, sq.z)) {
        burningSites.push({ x: sq.x, y: heightAt(sq.x, sq.z) + 0.55, z: sq.z, intensity: 0.95, smokeOnly: false, festivalBonfire: true, seed: 31.3 + pi * 3.7 });
      }
    }
  }

  /* ---- what any point of a town's ground is, and where a tree may stand in it ---- */
  const houseNear = (x, z, reach) => placed.some(x, z, reach, (o) => rectDist(o, x, z) <= reach);
  const groundAt = (x, z) => {
    if (houseNear(x, z, 0)) return CITY_GROUND.HOUSE;
    if (streetEdge(x, z, 1) <= 0.4) return CITY_GROUND.STREET;
    const p = inSquare(x, z, 0);
    return p ? (p.kind === 'park' ? CITY_GROUND.PARK : CITY_GROUND.SQUARE) : CITY_GROUND.YARD;
  };
  const cityTreesAt = (x, z) => {
    if (nearWindmillClearing(x, z, 2.0)) return CITY_TREES.NONE;
    const p = inSquare(x, z, 0);
    if (p) {
      if (p.kind === 'ground' || streetEdge(x, z, 5) < 4) return CITY_TREES.NONE;
      if (p.kind === 'park') return houseNear(x, z, 3) ? CITY_TREES.NONE : CITY_TREES.PARK;
      const at = Math.hypot(x - p.x, z - p.z) / squareRadius(p, x, z);
      return at > 0.66 && at < 0.92 ? CITY_TREES.SQUARE : CITY_TREES.NONE;
    }
    if (streetEdge(x, z, 4) < 3.5 || houseNear(x, z, 3.2) || !houseNear(x, z, 24)) return CITY_TREES.NONE;
    if (solids.some(x, z, 6, (o) => rectDist(o, x, z) < 4)) return CITY_TREES.NONE;
    return CITY_TREES.YARD;
  };
  // A ring of shade round each market place, a few trees on each green.
  const standing = [];
  for (const p of squares) {
    const around = Math.max(6, Math.round(2 * Math.PI * 0.8 * p.mean / 9.5));
    for (let k = 0; k < around; k++) {
      const a = k / around * 2 * Math.PI, far = squareRadius(p, p.x + Math.cos(a), p.z + Math.sin(a)) * 0.8, x = p.x + Math.cos(a) * far, z = p.z + Math.sin(a) * far;
      if (inside(x, z, 8) && heightAt(x, z) > BOARD_DRY_M && cityTreesAt(x, z) !== CITY_TREES.NONE) standing.push([x, z]);
    }
  }

  /* ---- inland water: carve fluvial river/canal troughs and ponds, stand masonry weirs, and build hydraulic water ribbons ---- */
  const n = grid.n;
  let uncarved = heights ? heights.slice() : null;
  let origAt = uncarved ? ((x, z) => fieldAt(uncarved, grid, x, z)) : heightAt;
  const waterVerts = [], waterIdx = [];
  const pushWaterVert = (wx, wy, wz, kind, vx, vz, alongS, halfWidth, localDepth, bankB, thalwegB, eddy, riffle) => {
    const id = waterVerts.length / 12;
    const eddyIdx = Math.round(Math.max(0, Math.min(1, eddy)) * 255);
    const riffleFrac = Math.max(0, Math.min(0.996, riffle / 1.5));
    waterVerts.push(
      wx, wy, wz, kind,
      vx, vz, alongS, halfWidth,
      localDepth, bankB, thalwegB, eddyIdx + riffleFrac,
    );
    return id;
  };
  const nearPad = (gx, gz) => placed.some(gx, gz, 9, (o) => rectDist(o, gx, gz) < 3.2) || solids.some(gx, gz, 14, (o) => rectDist(o, gx, gz) < 3.2);

  // Stand masonry weirs across estate pond dams before carving basins behind them.
  for (const place of places) {
    const dam = place.pond?.dam;
    if (!dam || !Number.isFinite(dam.x) || !Number.isFinite(dam.z)) continue;
    const dx = ox + dam.x, dz = oz + dam.z;
    if (!inside(dx, dz, 14)) continue;
    const tx = -Math.sin(dam.angle || 0), tz = Math.cos(dam.angle || 0);
    const lo = Number.isFinite(dam.lo) ? dam.lo : -8, hi = Number.isFinite(dam.hi) ? dam.hi : 8;
    const ax = dx + tx * lo, az = dz + tz * lo, bx = dx + tx * hi, bz = dz + tz * hi;
    const weirH = Math.max(2.6, Math.min(7.5, (place.pond.level ?? origAt(dx, dz)) - (dam.bed ?? origAt(dx, dz) - 2.2) + 0.9));
    curtain(ax, az, bx, bz, [Math.cos(dam.angle || 0), Math.sin(dam.angle || 0)], weirH, 0.88);
    built.dams++;
  }

  // Exact same fixed-diagonal triangulation as land-continuum.js & terrainSurfaceSample so bank crests never jump at cell diagonals!
  const triHeightAt = heights ? ((x, z) => {
    const fx = Math.max(0, Math.min(n - 1.0001, (x - grid.x0) / grid.step));
    const fz = Math.max(0, Math.min(n - 1.0001, (z - grid.z0) / grid.step));
    const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j;
    const k = j * n + i;
    const h00 = heights[k], h10 = heights[k + 1], h01 = heights[k + n], h11 = heights[k + n + 1];
    return u + v <= 1
      ? h00 + (h10 - h00) * u + (h01 - h00) * v
      : h11 + (1 - u) * (h01 - h11) + (1 - v) * (h10 - h11);
  }) : heightAt;
  // Upper-bound-preserving, strictly monotone hydraulic longitudinal profile smoother:
  // eliminates staircase flat shelves and sharp cliff drops while guaranteeing wy never rises above natural banks.
  const smoothHydraulicProfile = (st, isCanal, { hasSeaMouth = false, shoreIdx = -1, passes = 24 } = {}) => {
    if (isCanal || st.length < 3) return;
    const cap = new Float64Array(st.length);
    for (let i = 0; i < st.length; i++) {
      cap[i] = st[i].seaPlume ? 0.0 : Math.max(0.0, st[i].wy);
    }
    if (hasSeaMouth && shoreIdx >= 0) {
      for (let i = shoreIdx; i < st.length; i++) {
        cap[i] = 0.0;
        st[i].wy = 0.0;
      }
    }
    const endIdx = (hasSeaMouth && shoreIdx >= 0) ? Math.min(st.length - 1, shoreIdx) : st.length - 1;
    for (let p = 0; p < passes; p++) {
      for (let i = 1; i < endIdx; i++) {
        const ds0 = Math.max(0.4, (st[i].alongS ?? 0) - (st[i - 1].alongS ?? 0));
        const ds1 = Math.max(0.4, (st[i + 1].alongS ?? 0) - (st[i].alongS ?? 0));
        const avg = (st[i - 1].wy * ds1 + st[i + 1].wy * ds0) / (ds0 + ds1);
        const relaxed = st[i].wy + (avg - st[i].wy) * 0.65;
        st[i].wy = Math.max(0.0, Math.min(cap[i], relaxed));
      }
      for (let i = 1; i <= endIdx; i++) {
        if (st[i].wy > st[i - 1].wy) st[i].wy = st[i - 1].wy;
      }
    }
  };
  const pavMonotoneDesc = (vals) => {
    const blocks = [];
    for (let i = 0; i < vals.length; i++) {
      blocks.push({ sum: vals[i], count: 1, lo: i, hi: i });
      while (blocks.length >= 2) {
        const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2];
        if (a.sum / a.count < b.sum / b.count) {
          a.sum += b.sum; a.count += b.count; a.hi = b.hi;
          blocks.pop();
        } else break;
      }
    }
    const out = new Float32Array(vals.length);
    for (const b of blocks) {
      const avg = b.sum / b.count;
      for (let i = b.lo; i <= b.hi; i++) out[i] = avg;
    }
    return out;
  };
  const bridgePad = (gx, gz) => bridges.some((b) => Math.hypot(gx - b.x, gz - b.z) < b.span * 0.65 + 4);
  const bridgeClearance = (gx, gz) => {
    let minD = Infinity;
    for (const b of bridges) {
      const d = Math.hypot(gx - b.x, gz - b.z) - (b.span * 0.55 + 4);
      if (d < minD) minD = d;
    }
    return minD <= 0 ? 0 : Math.min(1, minD / 14);
  };
  // Centripetal Catmull-Rom resampling of the sim's coarse course so bends sweep naturally while
  // preserving exact bridge crossings and confluences.
  const smoothFluvialCourse = (rawPts, isCanal) => {
    const dedup = [];
    for (const p of rawPts) {
      const prev = dedup[dedup.length - 1];
      if (!prev || Math.hypot(p.wx - prev.wx, p.wz - prev.wz) >= 0.75) dedup.push(p);
    }
    if (dedup.length < 2) return dedup;
    const out = [];
    const cr = (p0, p1, p2, p3, t, field) => {
      const t2 = t * t, t3 = t2 * t;
      return 0.5 * (
        (2 * p1[field])
        + (-p0[field] + p2[field]) * t
        + (2 * p0[field] - 5 * p1[field] + 4 * p2[field] - p3[field]) * t2
        + (-p0[field] + 3 * p1[field] - 3 * p2[field] + p3[field]) * t3
      );
    };
    const m = dedup.length;
    for (let i = 0; i < m - 1; i++) {
      const p0 = dedup[Math.max(0, i - 1)], p1 = dedup[i], p2 = dedup[i + 1], p3 = dedup[Math.min(m - 1, i + 2)];
      const segL = Math.hypot(p2.wx - p1.wx, p2.wz - p1.wz);
      const midPin = bridgeClearance(0.5 * (p1.wx + p2.wx), 0.5 * (p1.wz + p2.wz));
      const stepTarget = isCanal ? 2.5 : (midPin < 0.85 || Math.max(p1.hw, p2.hw) >= 4.0 ? 1.25 : 2.0);
      const subSteps = Math.max(1, Math.min(20, Math.ceil(segL / stepTarget)));
      for (let s = 0; s < subSteps; s++) {
        const t = s / subSteps;
        if (s === 0) {
          out.push({ ...p1 });
          continue;
        }
        const linearX = p1.wx + (p2.wx - p1.wx) * t;
        const linearZ = p1.wz + (p2.wz - p1.wz) * t;
        const splineX = isCanal ? linearX : cr(p0, p1, p2, p3, t, 'wx');
        const splineZ = isCanal ? linearZ : cr(p0, p1, p2, p3, t, 'wz');
        const pin = bridgeClearance(linearX, linearZ);
        const wx = linearX + (splineX - linearX) * (0.22 + 0.78 * pin);
        const wz = linearZ + (splineZ - linearZ) * (0.22 + 0.78 * pin);
        const hw = Math.max(0.75, p1.hw + (p2.hw - p1.hw) * t);
        const wy = p1.wy + (p2.wy - p1.wy) * t;
        const oh = origAt(wx, wz);
        out.push({
          wx, wz, hw, wy,
          bankMaxY: oh,
          depth: isCanal ? 1.45 : Math.min(2.6, 1.05 + 0.25 * hw),
          seaMouth: Boolean(p1.seaMouth && p2.seaMouth),
          hwL: hw, hwR: hw, thalwegB: 0, curvature: 0, alongS: 0,
        });
      }
    }
    out.push({ ...dedup[m - 1], hwL: dedup[m - 1].hw, hwR: dedup[m - 1].hw, thalwegB: 0, curvature: 0, alongS: 0 });
    return out;
  };

  const reachChains = [], riverReaches = [], riverCuts = [], bankVerts = [], bankIndices = [];
  const pushBankVert = (x, y, z, nx, ny, nz, wetAmt) => {
    const id = bankVerts.length / 8;
    bankVerts.push(x, y, z, nx, ny, nz, 2.0, Math.max(0, Math.min(1, wetAmt)));
    return id;
  };
  const pushBankTri = (ia, ib, ic) => {
    const ax = bankVerts[ia * 8], az = bankVerts[ia * 8 + 2];
    const bx = bankVerts[ib * 8], bz = bankVerts[ib * 8 + 2];
    const cx = bankVerts[ic * 8], cz = bankVerts[ic * 8 + 2];
    const crossY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (Math.abs(crossY) < 1e-6) return;
    if (crossY > 0) bankIndices.push(ia, ib, ic);
    else bankIndices.push(ia, ic, ib);
  };
  const projectOntoChain = (wx, wz, ost, maxSegIdx = ost.length - 2) => {
    let best = null;
    const lim = Math.min(ost.length - 2, maxSegIdx);
    for (let k = 0; k <= lim; k++) {
      const p0 = ost[k], p1 = ost[k + 1];
      const dx = p1.wx - p0.wx, dz = p1.wz - p0.wz, d2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((wx - p0.wx) * dx + (wz - p0.wz) * dz) / d2));
      const px = p0.wx + dx * t, pz = p0.wz + dz * t;
      const d = Math.hypot(wx - px, wz - pz);
      if (!best || d < best.d) {
        const ohw = p0.hw + (p1.hw - p0.hw) * t;
        best = { k, t, px, pz, d, ohw, p0, p1 };
      }
    }
    return best;
  };
  const refreshChainKinematics = (st) => {
    let accumS = 0;
    for (let i = 0; i < st.length; i++) {
      if (i > 0) accumS += Math.hypot(st[i].wx - st[i - 1].wx, st[i].wz - st[i - 1].wz);
      st[i].alongS = accumS;
      const p0 = st[Math.max(0, i - 1)], p1 = st[Math.min(st.length - 1, i + 1)];
      const dx = p1.wx - p0.wx, dz = p1.wz - p0.wz, dLen = Math.hypot(dx, dz) || 1;
      st[i].tx = dx / dLen;
      st[i].tz = dz / dLen;
      st[i].nx = -st[i].tz;
      st[i].nz = st[i].tx;
      st[i].dLen = dLen;
    }
    return accumS;
  };

  for (let rIdx = 0; rIdx < rivers.length; rIdx++) {
    const river = rivers[rIdx], pts = river.points, m = Math.floor((pts?.length ?? 0) / 3);
    if (m < 2) continue;
    const isCanal = Boolean(river.canal);
    const rawProf = new Float32Array(m);
    for (let s = 0; s < m; s++) {
      const wx = ox + pts[s * 3], wz = oz + pts[s * 3 + 1], oh = origAt(wx, wz);
      const lvl = Number.isFinite(river.levels?.[s]) ? river.levels[s] : oh - 0.55;
      rawProf[s] = Math.min(oh - 0.35, 0.72 * lvl + 0.28 * (oh - 0.35));
    }
    // Enforce strictly descending water profile via running minimum (never averaging upward above valley floors!).
    const prof = new Float32Array(m);
    prof[0] = rawProf[0];
    for (let s = 1; s < m; s++) prof[s] = Math.min(prof[s - 1], rawProf[s]);

    let stations = [];
    const flushReach = () => {
      if (stations.length >= 2 && (isCanal || stations.length >= 5 || stations[0].bankMaxY >= 1.5)) {
        const dense = smoothFluvialCourse(stations, isCanal);
        if (dense.length >= 2) reachChains.push({ rIdx, isCanal, stations: dense });
      }
      stations.length = 0;
    };
    for (let s = 0; s < m; s++) {
      const wx = ox + pts[s * 3], wz = oz + pts[s * 3 + 1], hw = Math.max(0.75, pts[s * 3 + 2]);
      if (!inside(wx, wz, 6)) { flushReach(); continue; }
      const oh = origAt(wx, wz);
      if (oh <= 0.12) {
        if (stations.length >= 1) {
          const reachedSea = !isCanal && stations.length >= 4;
          // Interpolate exact shoreline crossing so seaMouth starts right at the real shore instead of 10 m offshore!
          const prevS = stations[stations.length - 1];
          const hPrev = prevS.bankMaxY;
          let mx = wx, mz = wz, mHw = hw;
          if (hPrev > 0.12 && hPrev > oh + 0.05) {
            const frac = Math.max(0.05, Math.min(1.0, (hPrev - 0.10) / (hPrev - oh)));
            mx = prevS.wx + (wx - prevS.wx) * frac;
            mz = prevS.wz + (wz - prevS.wz) * frac;
            mHw = prevS.hw + (hw - prevS.hw) * frac;
          }
          stations.push({ wx: mx, wz: mz, hw: mHw, wy: 0.0, bankMaxY: Math.max(0.08, origAt(mx, mz)), depth: Math.min(2.6, 1.05 + 0.25 * mHw), seaMouth: true, hwL: mHw, hwR: mHw, thalwegB: 0, curvature: 0, alongS: 0 });
          flushReach();
          if (reachedSea) break;
        } else {
          stations.length = 0;
        }
        continue;
      }
      stations.push({ wx, wz, hw, wy: prof[s], bankMaxY: oh, depth: isCanal ? 1.45 : Math.min(2.6, 1.05 + 0.25 * hw), seaMouth: false, hwL: hw, hwR: hw, thalwegB: 0, curvature: 0, alongS: 0 });
    }
    flushReach();
  }

  // 1. Compute fluvial bend curvature, outer-bend cut-bank thalweg shift, and pool-riffle modulation.
  for (let cIdx = 0; cIdx < reachChains.length; cIdx++) {
    const chain = reachChains[cIdx], st = chain.stations, isCanal = chain.isCanal;
    const accumS = refreshChainKinematics(st);
    // Box-filtered curvature over ~18 m to capture smooth bend centrifuges without jitter.
    const rawCurv = new Float32Array(st.length);
    for (let i = 1; i < st.length - 1; i++) {
      const prev = st[Math.max(0, i - 3)], next = st[Math.min(st.length - 1, i + 3)];
      const ds = Math.max(2.0, next.alongS - prev.alongS);
      // Center-of-curvature vector dT/ds points INWARD; centrifugal outer cut-bank points OUTWARD (-dT/ds).
      const ax = (next.tx - prev.tx) / ds, az = (next.tz - prev.tz) / ds;
      rawCurv[i] = -(ax * st[i].nx + az * st[i].nz);
    }
    for (let i = 0; i < st.length; i++) {
      let sumK = 0, cnt = 0;
      for (let k = Math.max(0, i - 2); k <= Math.min(st.length - 1, i + 2); k++) { sumK += rawCurv[k]; cnt++; }
      const curv = isCanal || st[i].seaMouth ? 0 : (sumK / Math.max(1, cnt));
      st[i].curvature = curv;
      const free = (1 - Math.exp(-st[i].alongS * 0.08)) * (1 - Math.exp(-Math.max(0, accumS - st[i].alongS) * 0.08));
      const bClear = bridgeClearance(st[i].wx, st[i].wz);
      const thalweg = Math.max(-0.56, Math.min(0.56, curv * st[i].hw * 3.4 * free * bClear));
      st[i].thalwegB = thalweg;
      // Organic fluvial width undulation + outer-bend widening, pinned cleanly under bridges.
      const riffleWave = Math.sin(st[i].alongS * 0.075 + cIdx * 1.9);
      const widenOuter = 1 + (0.14 * Math.sin(st[i].alongS * 0.052 + cIdx * 2.7) + 0.18 * Math.max(0, thalweg)) * free * bClear;
      const widenInner = 1 + (0.14 * Math.sin(st[i].alongS * 0.052 + cIdx * 2.7 + 0.9) + 0.18 * Math.max(0, -thalweg)) * free * bClear;
      st[i].hwL = isCanal || st[i].seaMouth ? st[i].hw : Math.max(0.7, st[i].hw * widenInner);
      st[i].hwR = isCanal || st[i].seaMouth ? st[i].hw : Math.max(0.7, st[i].hw * widenOuter);
      st[i].hw = 0.5 * (st[i].hwL + st[i].hwR);
      const poolBoost = 1 + 0.34 * Math.min(1, Math.abs(thalweg) * 1.8) - 0.12 * riffleWave * free * bClear;
      if (!isCanal && !st[i].seaMouth) st[i].depth = Math.max(0.65, Math.min(3.1, st[i].depth * poolBoost));
    }
  }

  // 2. Unified confluence detection, tail trimming, and smooth curved bridge extension into mainstems,
  //    followed by tidewater sea-mouth flare extension (before final wy leveling and bed carving).
  for (let c = 0; c < reachChains.length; c++) {
    const chain = reachChains[c], st = chain.stations;
    const origEnd = st[st.length - 1];
    if (!chain.isCanal && st.length >= 2 && !origEnd?.seaMouth) {
      let bestJoin = null;
      for (let o = 0; o < reachChains.length; o++) {
        if (o === c || reachChains[o].isCanal) continue;
        if (reachChains[o].mouthJoin?.otherIdx === c) continue;
        const ost = reachChains[o].stations;
        if (ost.length < 2) continue;
        const oHasSeaMouth = Boolean(ost[ost.length - 1]?.seaMouth);
        for (let k = 0; k < ost.length - 1; k++) {
          const p0 = ost[k], p1 = ost[k + 1];
          const dx = p1.wx - p0.wx, dz = p1.wz - p0.wz, d2 = dx * dx + dz * dz || 1;
          const t = Math.max(0, Math.min(1, ((origEnd.wx - p0.wx) * dx + (origEnd.wz - p0.wz) * dz) / d2));
          const px = p0.wx + dx * t, pz = p0.wz + dz * t;
          const ohw = p0.hw + (p1.hw - p0.hw) * t;
          const segHw = Math.max(p0.hw, ohw);
          const isHeadOnTail = k >= ost.length - 2 && !oHasSeaMouth && t > 0.65;
          if (isHeadOnTail && !(ohw > origEnd.hw + 0.4 || (Math.abs(ohw - origEnd.hw) <= 0.4 && o < c))) continue;
          const reach = segHw + origEnd.hw + 10.0;
          const d = Math.hypot(origEnd.wx - px, origEnd.wz - pz);
          if (d <= reach && (!bestJoin || d < bestJoin.d)) {
            bestJoin = { o, k, t, px, pz, d, ohw, ost };
          }
        }
      }
      if (bestJoin) {
        const { ost, o } = bestJoin;
        // Trim any tail stations of `c` already inside `ost`'s wet half-width (`segDist < ost[k].hw * 0.82`).
        while (st.length > 2) {
          const tail = st[st.length - 1];
          const proj = projectOntoChain(tail.wx, tail.wz, ost);
          const refHw = Math.max(ost[proj.k].hw, proj.ohw);
          if (proj.d < refHw * 0.82) st.pop();
          else break;
        }
        const approach = st[st.length - 1];
        const prev = st[st.length - 2];
        const adx = approach.wx - prev.wx, adz = approach.wz - prev.wz, aLen = Math.hypot(adx, adz) || 1;
        const atx = adx / aLen, atz = adz / aLen;
        // Project confluence target onto mainstem centerline (preferring origEnd's projection when forward of approach).
        let targetProj = projectOntoChain(origEnd.wx, origEnd.wz, ost);
        if ((targetProj.px - approach.wx) * atx + (targetProj.pz - approach.wz) * atz < -0.5) {
          targetProj = projectOntoChain(approach.wx, approach.wz, ost);
        }
        const p0 = ost[targetProj.k], p1 = ost[targetProj.k + 1];
        const txP = targetProj.px, tzP = targetProj.pz;
        const bridgeDist = Math.hypot(txP - approach.wx, tzP - approach.wz);
        const ohw = targetProj.ohw;
        const mainDepth = p0.depth + (p1.depth - p0.depth) * targetProj.t;
        const mainWy = p0.wy + (p1.wy - p0.wy) * targetProj.t;
        const targetHw = Math.min(ohw * 0.92, Math.max(approach.hw, Math.min(ohw * 0.82, approach.hw * 1.35)));
        if (bridgeDist > 0.25) {
          const fwdDot = (txP - approach.wx) * atx + (tzP - approach.wz) * atz;
          const handleLen = Math.max(0, Math.min(bridgeDist * 0.45, fwdDot * 0.62));
          const cxCtrl = approach.wx + atx * handleLen;
          const czCtrl = approach.wz + atz * handleLen;
          const bridgeSteps = 3;
          for (let s = 1; s <= bridgeSteps; s++) {
            const u = s / bridgeSteps, inv = 1 - u;
            const wx = inv * inv * approach.wx + 2 * inv * u * cxCtrl + u * u * txP;
            const wz = inv * inv * approach.wz + 2 * inv * u * czCtrl + u * u * tzP;
            const hw = approach.hw + (targetHw - approach.hw) * u;
            st.push({
              wx,
              wz,
              hw,
              hwL: hw,
              hwR: hw,
              wy: approach.wy + (mainWy - approach.wy) * u,
              bankMaxY: origAt(wx, wz),
              depth: approach.depth + (mainDepth - approach.depth) * u,
              seaMouth: false,
              thalwegB: approach.thalwegB * inv,
              curvature: approach.curvature * inv,
              alongS: 0,
            });
          }
        } else {
          approach.wx = txP;
          approach.wz = tzP;
          approach.hw = targetHw;
          approach.hwL = targetHw;
          approach.hwR = targetHw;
        }
        refreshChainKinematics(st);
        chain.mouthJoin = { otherIdx: o, k: targetProj.k, t: targetProj.t, wx: txP, wz: tzP };
      }
    }

    const last = st[st.length - 1];
    if (last?.seaMouth && !chain.mouthJoin && st.length >= 2) {
      const prev = st[Math.max(0, st.length - 4)];
      const dx = last.wx - prev.wx, dz = last.wz - prev.wz, L = Math.hypot(dx, dz) || 1;
      const ux = dx / L, uz = dz / L;
      const shoreX = last.wx, shoreZ = last.wz, shoreAlong = last.alongS;
      for (let k = Math.max(1, st.length - 12); k < st.length; k++) {
        const s = st[k];
        const ds = Math.max(0, shoreAlong - s.alongS);
        if (ds >= 18) continue;
        const flare = Math.pow(1 - ds / 18, 1.5);
        const wMul = 1 + 0.35 * flare;
        s.hw *= wMul;
        s.hwL = (s.hwL ?? s.hw) * wMul;
        s.hwR = (s.hwR ?? s.hw) * wMul;
      }
      const baseW = last.hw;
      last.wy = 0.0;
      chain.shoreIdx = st.length - 1;
      chain.shoreS = shoreAlong;
      const distSteps = [2.5, 5.5, 9, 13, 18, 24, 31, 39];
      let maxOut = 0;
      for (const distOut of distSteps) {
        const qx = shoreX + ux * distOut, qz = shoreZ + uz * distOut;
        if (!inside(qx, qz, 6) || origAt(qx, qz) > 0.22) break;
        maxOut = distOut;
        const mw = baseW * (1 + distOut / 34);
        const taper = 1 - 0.15 * (distOut / 39);
        st.push({
          wx: qx,
          wz: qz,
          hw: mw,
          hwL: mw,
          hwR: mw,
          wy: 0.0,
          bankMaxY: origAt(qx, qz),
          depth: Math.max(1.15, last.depth * taper),
          seaMouth: true,
          seaPlume: distOut > 5.5,
          distOut,
          thalwegB: 0,
          curvature: 0,
          alongS: shoreAlong + distOut,
        });
      }
      refreshChainKinematics(st);
      chain.seaMouthCarve = maxOut > 0 ? { shoreX, shoreZ, ux, uz, baseW, maxOut } : null;
    }
  }

  // Densify reach stations near confluence zones (<= 0.70 m spacing) so intersecting bank/bed strips carve clean troughs.
  const confluenceCenters = reachChains
    .filter((ch) => ch.mouthJoin)
    .map((ch) => ({
      wx: ch.mouthJoin.wx,
      wz: ch.mouthJoin.wz,
      r: Math.max(16, (ch.stations[ch.stations.length - 1]?.hw ?? 3) * 3.5 + 12),
    }));
  if (confluenceCenters.length > 0) {
    for (const chain of reachChains) {
      const st = chain.stations;
      const dense = [st[0]];
      for (let i = 0; i < st.length - 1; i++) {
        const a = st[i], b = st[i + 1];
        const mx = 0.5 * (a.wx + b.wx), mz = 0.5 * (a.wz + b.wz);
        let nearConf = false;
        for (const c of confluenceCenters) {
          if (Math.hypot(mx - c.wx, mz - c.wz) <= c.r + Math.max(a.hw, b.hw)) { nearConf = true; break; }
        }
        const segLen = Math.hypot(b.wx - a.wx, b.wz - a.wz);
        const steps = nearConf && !b.seaPlume ? Math.max(1, Math.min(8, Math.ceil(segLen / 0.68))) : 1;
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          dense.push({
            ...a,
            wx: a.wx + (b.wx - a.wx) * t,
            wz: a.wz + (b.wz - a.wz) * t,
            hw: a.hw + (b.hw - a.hw) * t,
            hwL: (a.hwL ?? a.hw) + ((b.hwL ?? b.hw) - (a.hwL ?? a.hw)) * t,
            hwR: (a.hwR ?? a.hw) + ((b.hwR ?? b.hw) - (a.hwR ?? b.hw)) * t,
            wy: a.wy + (b.wy - a.wy) * t,
            bankMaxY: origAt(a.wx + (b.wx - a.wx) * t, a.wz + (b.wz - a.wz) * t),
            depth: a.depth + (b.depth - a.depth) * t,
            seaMouth: Boolean(a.seaMouth && b.seaMouth),
            seaPlume: Boolean(a.seaPlume && b.seaPlume),
            thalwegB: (a.thalwegB ?? 0) + ((b.thalwegB ?? 0) - (a.thalwegB ?? 0)) * t,
            curvature: (a.curvature ?? 0) + ((b.curvature ?? 0) - (a.curvature ?? 0)) * t,
            alongS: 0,
          });
        }
        dense.push(b);
      }
      chain.stations = dense;
      refreshChainKinematics(dense);
      if (chain.shoreS != null) {
        let bestIdx = 0, bestDiff = Infinity;
        for (let i = 0; i < dense.length; i++) {
          const d = Math.abs(dense[i].alongS - chain.shoreS);
          if (d < bestDiff) { bestDiff = d; bestIdx = i; }
        }
        chain.shoreIdx = bestIdx;
      }
    }
  }

  // 3. Compute initial bank crests & PAV hydraulic water-surface profile, then smooth confluence wy matching.
  const updateChainCrests = (chain, clampInitialWy) => {
    const st = chain.stations;
    for (let i = 0; i < st.length; i++) {
      const p0 = st[Math.max(0, i - 1)], p1 = st[Math.min(st.length - 1, i + 1)];
      const dx = p1.wx - p0.wx, dz = p1.wz - p0.wz, dLen = Math.hypot(dx, dz) || 1;
      const tx = dx / dLen, tz = dz / dLen, nx = -tz, nz = tx;
      const bankW = Math.max(2.4, Math.min(6.5, 1.8 + st[i].hw * 0.42));
      const crestHwL = (st[i].hwL ?? st[i].hw) + bankW;
      const crestHwR = (st[i].hwR ?? st[i].hw) + bankW;
      const lx = st[i].wx - nx * crestHwL, lz = st[i].wz - nz * crestHwL;
      const rx = st[i].wx + nx * crestHwR, rz = st[i].wz + nz * crestHwR;
      const ly = inside(lx, lz, 2) ? triHeightAt(lx, lz) : origAt(lx, lz);
      const ry = inside(rx, rz, 2) ? triHeightAt(rx, rz) : origAt(rx, rz);
      st[i].tx = tx; st[i].tz = tz; st[i].nx = nx; st[i].nz = nz; st[i].dLen = dLen;
      st[i].crestHwL = crestHwL; st[i].crestHwR = crestHwR; st[i].crestHw = 0.5 * (crestHwL + crestHwR);
      st[i].lx = lx; st[i].lz = lz; st[i].ly = ly; st[i].rx = rx; st[i].rz = rz; st[i].ry = ry;
      if (clampInitialWy && !st[i].seaMouth) {
        const natMin = Math.min(origAt(st[i].wx, st[i].wz), origAt(lx, lz), origAt(rx, rz));
        const cap = Math.min(st[i].wy, Math.min(ly, ry) - 0.22, natMin - 0.32);
        const minWy = chain.shoreIdx != null ? 0.0 : 0.06;
        st[i].wy = Math.max(minWy, cap);
      }
    }
  };
  for (const chain of reachChains) {
    updateChainCrests(chain, true);
    const st = chain.stations;
    const hasSea = Boolean(!chain.isCanal && st[st.length - 1]?.seaMouth && !chain.mouthJoin);
    for (let i = 0; i < st.length; i++) {
      if (!st[i].seaMouth && !hasSea) st[i].wy = Math.max(0.06, st[i].wy);
      else st[i].wy = Math.max(0.0, st[i].wy);
      if (i > 0) st[i].wy = Math.min(st[i].wy, st[i - 1].wy);
    }
  }

  const confluenceJoins = [];
  for (let a = 0; a < reachChains.length; a++) {
    const chainA = reachChains[a], trib = chainA.stations, end = trib[trib.length - 1];
    if (end.seaMouth && !chainA.mouthJoin) continue;
    let bestB = chainA.mouthJoin?.otherIdx ?? -1;
    let mainProj = null;
    if (bestB >= 0) {
      mainProj = projectOntoChain(end.wx, end.wz, reachChains[bestB].stations);
    } else if (!chainA.isCanal) {
      let bestD = Infinity;
      for (let b = 0; b < reachChains.length; b++) {
        if (a === b || reachChains[b].isCanal) continue;
        const proj = projectOntoChain(end.wx, end.wz, reachChains[b].stations);
        if (proj && proj.d < proj.ohw + end.hw + 10.0 && proj.d < bestD) {
          bestD = proj.d;
          bestB = b;
          mainProj = proj;
        }
      }
    }
    if (bestB >= 0 && mainProj) {
      confluenceJoins.push({ tribIdx: a, mainIdx: bestB, trib, end });
    }
  }
  const DRAWDOWN_SPAN_M = 25.0;
  for (let pass = 0; pass < 3; pass++) {
    for (const jn of confluenceJoins) {
      const { trib, end, mainIdx } = jn;
      const mainSt = reachChains[mainIdx].stations;
      const proj = projectOntoChain(end.wx, end.wz, mainSt);
      const targetWy = proj.p0.wy + (proj.p1.wy - proj.p0.wy) * proj.t;
      jn.main = proj.t < 0.5 ? proj.p0 : proj.p1;
      jn.proj = proj;
      const endS = end.alongS;
      if (targetWy < end.wy) {
        for (let i = 0; i < trib.length; i++) {
          const ds = Math.max(0, endS - trib[i].alongS);
          if (ds >= DRAWDOWN_SPAN_M) continue;
          const u = ds / DRAWDOWN_SPAN_M;
          const sm = u * u * (3 - 2 * u);
          trib[i].wy = Math.min(trib[i].wy, targetWy + Math.max(0, trib[i].wy - targetWy) * sm);
        }
      }
      // Match tributary mouth to mainstem without ever lifting upstream stations above natural valley banks.
      end.wy = Math.min(end.wy, targetWy);
      for (let i = 1; i < trib.length; i++) {
        trib[i].wy = Math.min(trib[i].wy, trib[i - 1].wy);
      }
    }
  }
  for (const chain of reachChains) {
    if (chain.isCanal) continue;
    const st = chain.stations;
    for (let i = 1; i < st.length; i++) st[i].wy = Math.min(st[i].wy, st[i - 1].wy);
    const hasSea = Boolean(st[st.length - 1]?.seaMouth && !chain.mouthJoin);
    smoothHydraulicProfile(st, false, { hasSeaMouth: hasSea, shoreIdx: chain.shoreIdx ?? -1, passes: 28 });
  }

  // 4. Carve asymmetric riverbed troughs and sea-mouth bars into heights AFTER confluence extension & final wy leveling.
  for (let cIdx = 0; cIdx < reachChains.length; cIdx++) {
    const chain = reachChains[cIdx], st = chain.stations;
    const carveStride = grid.step > 20 ? 2 : 1;
    for (let s = 0; s < st.length - 1; s += carveStride) {
      const s1 = Math.min(st.length - 1, s + carveStride);
      const a = st[s], b = st[s1];
      const maxHw = Math.max(a.hw, b.hw);
      const baseFlatR = grid.step > 20 ? maxHw + 0.5 : maxHw * 0.72;
      // Grade river valley banks smoothly over >= 1.35 heightmap grid cells so coarse terrain never forms sawtooth cliffs.
      const outer = grid.step > 20 ? baseFlatR + Math.min(grid.step * 0.65, 10.0) : maxHw + Math.max(grid.step * 1.35, Math.min(18.0, maxHw * 0.85 + 6.5));
      const scanR = Math.max(outer, maxHw + grid.step * 0.45);
      const i0 = Math.max(1, Math.floor((Math.min(a.wx, b.wx) - scanR - grid.x0) / grid.step));
      const i1 = Math.min(n - 2, Math.ceil((Math.max(a.wx, b.wx) + scanR - grid.x0) / grid.step));
      const j0 = Math.max(1, Math.floor((Math.min(a.wz, b.wz) - scanR - grid.z0) / grid.step));
      const j1 = Math.min(n - 2, Math.ceil((Math.max(a.wz, b.wz) + scanR - grid.z0) / grid.step));
      const abx = b.wx - a.wx, abz = b.wz - a.wz, ab2 = abx * abx + abz * abz || 1;
      for (let j = j0; j <= j1; j++) {
        const gz = grid.z0 + j * grid.step;
        for (let i = i0; i <= i1; i++) {
          const gx = grid.x0 + i * grid.step;
          const t = Math.max(0, Math.min(1, ((gx - a.wx) * abx + (gz - a.wz) * abz) / ab2));
          const cx = a.wx + abx * t, cz = a.wz + abz * t;
          const nx = a.nx + (b.nx - a.nx) * t, nz = a.nz + (b.nz - a.nz) * t;
          const signedCross = (gx - cx) * nx + (gz - cz) * nz;
          const dist = Math.hypot(gx - cx, gz - cz);
          if (dist >= scanR) continue;
          const k = j * n + i;
          const hw = a.hw + (b.hw - a.hw) * t;
          const thal = (a.thalwegB ?? 0) + ((b.thalwegB ?? 0) - (a.thalwegB ?? 0)) * t;
          if (dist <= hw + grid.step * 0.45) wet[k] = 1;
          if (!heights || dist >= outer) continue;
          const origH = uncarved[k];
          const padHit = nearPad(gx, gz);
          if (padHit && dist > hw + 1.0) continue;
          const flatR = padHit ? hw + 0.4 : baseFlatR;
          const wy = Math.max(-2.0, a.wy + (b.wy - a.wy) * t - 0.14);
          const baseDepth = a.depth + (b.depth - a.depth) * t;
          const normCross = Math.max(-1, Math.min(1, signedCross / Math.max(hw, 0.5)));
          const symShape = Math.max(0, 1 - normCross * normCross);
          const skewFocus = 0.65 + 0.48 * Math.exp(-1.8 * (normCross - thal) ** 2);
          const bed = wy - baseDepth * Math.max(0.28, symShape * skewFocus + 0.25);
          const u = dist <= flatR ? 0 : Math.min(1, (dist - flatR) / Math.max(0.75, outer - flatR));
          const sm = u * u * (3 - 2 * u);
          const target = dist <= flatR ? bed : bed * (1 - sm) + origH * sm;
          if (target < heights[k]) heights[k] = target;
        }
      }
    }
    if (heights && chain.seaMouthCarve) {
      const { shoreX, shoreZ, ux, uz, baseW, maxOut } = chain.seaMouthCarve;
      const endX = shoreX + ux * Math.min(maxOut, 48), endZ = shoreZ + uz * Math.min(maxOut, 48);
      const padW = baseW * 2.6 + grid.step;
      const i0 = Math.max(1, Math.floor((Math.min(shoreX, endX) - padW - grid.x0) / grid.step));
      const i1 = Math.min(n - 2, Math.ceil((Math.max(shoreX, endX) + padW - grid.x0) / grid.step));
      const j0 = Math.max(1, Math.floor((Math.min(shoreZ, endZ) - padW - grid.z0) / grid.step));
      const j1 = Math.min(n - 2, Math.ceil((Math.max(shoreZ, endZ) + padW - grid.z0) / grid.step));
      const maxCarve = Math.min(maxOut, 46);
      for (let j = j0; j <= j1; j++) {
        const gz = grid.z0 + j * grid.step;
        for (let i = i0; i <= i1; i++) {
          const gx = grid.x0 + i * grid.step;
          const along = (gx - shoreX) * ux + (gz - shoreZ) * uz;
          if (along < -2 || along > maxCarve + grid.step * 0.5) continue;
          const across = Math.abs(-(gx - shoreX) * uz + (gz - shoreZ) * ux);
          const mw = baseW * (1 + Math.max(0, along) / 32) * 1.25;
          if (across > mw) continue;
          if (nearPad(gx, gz) && across > mw * 0.8) continue;
          const uAcross = across / Math.max(1, mw);
          const fade = (1 - uAcross * uAcross) * Math.max(0, 1 - Math.max(0, along - maxCarve + 8) / 8);
          const barBed = -0.95 - 0.018 * Math.max(0, along) + 0.22 * Math.exp(-(((along - 30) / 11) ** 2));
          const k = j * n + i;
          const carved = heights[k] + (barBed - heights[k]) * fade;
          if (carved < heights[k]) heights[k] = carved;
        }
      }
    }
  }
  // Grade physical earthen/cobbled approach embankments on BOTH ends of every timber & stone bridge AFTER river carving
  // so no elevated bridge ever terminates in mid-air above the riverbank road (works procedurally across every port).
  if (heights && bridges.length > 0) {
    for (const b of bridges) {
      if (!b || !Number.isFinite(b.deckY)) continue;
      const halfLen = (b.length || 12) * 0.5;
      const deckTop = b.deckY - 0.08;
      const roadHalfW = Math.max(2.0, (b.halfWidth || 1.8) + 0.85);
      for (const dir of [-1, 1]) {
        const outX = b.ux * dir, outZ = b.uz * dir;
        const ex = b.x + outX * halfLen, ez = b.z + outZ * halfLen;
        const physRamp = b.ramps?.[dir < 0 ? 'neg' : 'pos'] ?? null;
        const hFar = fieldAt(heights, grid, ex + outX * 14.0, ez + outZ * 14.0);
        const hNear = fieldAt(heights, grid, ex + outX * 2.5, ez + outZ * 2.5);
        const drop = Math.max(0, deckTop - Math.min(hNear, hFar));
        if (drop < 0.10 && !physRamp) continue;
        const sillHold = physRamp ? physRamp.run + Math.max(4.5, grid.step * 0.55) : 1.0;
        const rampLen = physRamp
          ? Math.max(sillHold + Math.max(6.5, grid.step * 0.65), 14.0)
          : Math.max(9.0, Math.min(26.0, 5.5 + drop * 4.6));
        const shoulderW = Math.max(6.0, drop * 2.8 + grid.step * 0.95);
        const pad = rampLen + shoulderW + grid.step;
        const i0 = Math.max(1, Math.floor((ex - pad - grid.x0) / grid.step));
        const i1 = Math.min(n - 2, Math.ceil((ex + pad - grid.x0) / grid.step));
        const j0 = Math.max(1, Math.floor((ez - pad - grid.z0) / grid.step));
        const j1 = Math.min(n - 2, Math.ceil((ez + pad - grid.z0) / grid.step));
        const deckSurfTop = b.deckY + (b.isStone ? 0.10 : 0.06);
        for (let j = j0; j <= j1; j++) {
          const gz = grid.z0 + j * grid.step;
          for (let i = i0; i <= i1; i++) {
            const gx = grid.x0 + i * grid.step;
            const k = j * n + i;
            const s = (gx - ex) * outX + (gz - ez) * outZ;
            // Never raise cells inside the wet river channel; seat cleanly from abutment face (-1.5 m) outward
            if (s < -1.5 || s > rampLen) continue;
            if (wet[k] && s < 0.6) continue;
            const lat = Math.abs(-(gx - ex) * outZ + (gz - ez) * outX);
            if (lat > roadHalfW + shoulderW) continue;
            // When a physical timber/stone approach ramp is attached, follow its exact sloped plane minus 0.18 m
            // underneath the planks and hold a flush earthen sill pad past physRamp.run so coarse heightfield cells
            // seat solidly under the stone sill with zero vertical step or floating gap.
            let targetH = deckTop;
            if (physRamp) {
              const tRamp = Math.max(0, Math.min(1.0, (s + 0.25) / Math.max(0.5, physRamp.run)));
              const rampDeckY = deckSurfTop - tRamp * physRamp.drop;
              targetH = rampDeckY - (s < physRamp.run - 0.65 ? 0.18 : 0.02);
              // Also clamp pre-existing hillside terrain strictly below the wooden/stone ramp planks so dirt never clips through!
              if (s >= -0.5 && s <= physRamp.run - 0.45 && lat <= (b.halfWidth || 1.6) + 0.45 && heights[k] > rampDeckY - 0.14) {
                heights[k] = rampDeckY - 0.14;
              }
            }
            // Smooth S-curve from the held bridge sill pad down to natural ground at s=rampLen
            const uLong = physRamp
              ? Math.max(0, Math.min(1, (s - sillHold) / Math.max(1.5, rampLen - sillHold)))
              : Math.max(0, Math.min(1, (s - 1.0) / Math.max(1.0, rampLen - 1.0)));
            const wLong = 1 - uLong * uLong * (3 - 2 * uLong);
            const uLat = lat <= roadHalfW ? 0 : Math.min(1, (lat - roadHalfW) / Math.max(1.0, shoulderW));
            const wLat = 1 - uLat * uLat * (3 - 2 * uLat);
            // Taper abutment nose gently where s in [-1.5, 0.5] so embankment wraps tightly under bridge end
            const wNose = s >= 0.5 ? 1 : Math.max(0, (s + 1.5) / 2.0);
            const w = wLong * wLat * wNose;
            if (w <= 1e-4) continue;
            const baseH = heights[k];
            const raised = baseH + Math.max(0, targetH - baseH) * w;
            if (raised > heights[k]) heights[k] = raised;
          }
        }
      }
    }
  }
  // Refresh outer bank crest heights (ly, ry) against the carved terrain surface, then guarantee every inland
  // station's water surface stays strictly seated below BOTH bank crests and follows a smooth hydraulic grade.
  for (const chain of reachChains) {
    updateChainCrests(chain, false);
    const st = chain.stations;
    const hasSea = Boolean(!chain.isCanal && st[st.length - 1]?.seaMouth && !chain.mouthJoin);
    const floorWy = hasSea ? 0.0 : 0.06;
    for (let i = 0; i < st.length; i++) {
      if (!st[i].seaMouth) {
        const minBankY = Math.min(st[i].ly, st[i].ry);
        if (minBankY > 0.24) {
          st[i].wy = Math.max(floorWy, Math.min(st[i].wy, minBankY - 0.16));
        } else {
          st[i].wy = Math.max(floorWy, Math.min(st[i].wy, Math.max(floorWy, minBankY - 0.04)));
        }
      }
      if (i > 0) st[i].wy = Math.min(st[i].wy, st[i - 1].wy);
    }
    smoothHydraulicProfile(st, chain.isCanal, { hasSeaMouth: hasSea, shoreIdx: chain.shoreIdx ?? -1, passes: 24 });
  }

  // Convex hull helper for watertight 2D sub-grid terrain riverCuts clipping across junctions (zero dry-rim pyramid!).
  const convexHull2D = (pts) => {
    const sorted = pts.slice().sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
    if (sorted.length < 3) return sorted;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [];
    for (const p of sorted) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper = [];
    for (let i = sorted.length - 1; i >= 0; i--) {
      const p = sorted[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
  };
  const pushRiverCutPoly = (rawPts) => {
    if (skipRiverCutPolys) return;
    const poly = rawPts.length > 3 ? convexHull2D(rawPts) : rawPts;
    if (poly.length < 3) return;
    let area2 = 0, x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      area2 += a[0] * b[1] - b[0] * a[1];
      x0 = Math.min(x0, a[0]); z0 = Math.min(z0, a[1]);
      x1 = Math.max(x1, a[0]); z1 = Math.max(z1, a[1]);
    }
    if (Math.abs(area2) > 1e-4) riverCuts.push({ x0, z0, x1, z1, poly });
  };
  for (const jn of confluenceJoins) {
    const { end, proj } = jn;
    if (!proj) continue;
    const m0 = proj.p0, m1 = proj.p1;
    const eL = (end.hwL ?? end.hw) + 0.35, eR = (end.hwR ?? end.hw) + 0.35;
    const m0L = (m0.hwL ?? m0.hw) + 0.35, m0R = (m0.hwR ?? m0.hw) + 0.35;
    const m1L = (m1.hwL ?? m1.hw) + 0.35, m1R = (m1.hwR ?? m1.hw) + 0.35;
    pushRiverCutPoly([
      [end.wx - end.nx * eL, end.wz - end.nz * eL],
      [end.wx + end.nx * eR, end.wz + end.nz * eR],
      [m0.wx - m0.nx * m0L, m0.wz - m0.nz * m0L],
      [m0.wx + m0.nx * m0R, m0.wz + m0.nz * m0R],
      [m1.wx - m1.nx * m1L, m1.wz - m1.nz * m1L],
      [m1.wx + m1.nx * m1R, m1.wz + m1.nz * m1R],
    ]);
  }

  // 5. Build a spatial segment grid across all reaches so intersecting bank strips depress cleanly below other channels.
  const SEG_CELL = 16.0;
  const reachSegGrid = new Map();
  for (let oIdx = 0; oIdx < reachChains.length; oIdx++) {
    const ost = reachChains[oIdx].stations;
    for (let s = 0; s < ost.length - 1; s++) {
      const a = ost[s], b = ost[s + 1];
      if (a.seaPlume && b.seaPlume) continue;
      const maxR = Math.max(a.crestHwL ?? a.crestHw, a.crestHwR ?? a.crestHw, b.crestHwL ?? b.crestHw, b.crestHwR ?? b.crestHw) + 1.5;
      const seg = { oIdx, a, b, abx: b.wx - a.wx, abz: b.wz - a.wz, ab2: (b.wx - a.wx) ** 2 + (b.wz - a.wz) ** 2 || 1, maxR };
      const gx0 = Math.floor((Math.min(a.wx, b.wx) - maxR) / SEG_CELL);
      const gx1 = Math.floor((Math.max(a.wx, b.wx) + maxR) / SEG_CELL);
      const gz0 = Math.floor((Math.min(a.wz, b.wz) - maxR) / SEG_CELL);
      const gz1 = Math.floor((Math.max(a.wz, b.wz) + maxR) / SEG_CELL);
      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const key = `${gx},${gz}`;
          let bucket = reachSegGrid.get(key);
          if (!bucket) reachSegGrid.set(key, bucket = []);
          bucket.push(seg);
        }
      }
    }
  }
  const pushDepressedBankVert = (cIdx, vx, vy, vz, nx, ny, nz, wetAmt) => {
    const bucket = reachSegGrid.get(`${Math.floor(vx / SEG_CELL)},${Math.floor(vz / SEG_CELL)}`);
    let clampedY = vy, clampedWet = wetAmt;
    if (bucket) {
      for (let k = 0; k < bucket.length; k++) {
        const seg = bucket[k];
        if (seg.oIdx === cIdx) continue;
        const { a, b, abx, abz, ab2, maxR } = seg;
        const t = Math.max(0, Math.min(1, ((vx - a.wx) * abx + (vz - a.wz) * abz) / ab2));
        const cx = a.wx + abx * t, cz = a.wz + abz * t;
        const d = Math.hypot(vx - cx, vz - cz);
        if (d >= maxR) continue;
        const snx = a.nx + (b.nx - a.nx) * t, snz = a.nz + (b.nz - a.nz) * t;
        const signedCross = (vx - cx) * snx + (vz - cz) * snz;
        const hwL = (a.hwL ?? a.hw) + ((b.hwL ?? b.hw) - (a.hwL ?? a.hw)) * t;
        const hwR = (a.hwR ?? a.hw) + ((b.hwR ?? b.hw) - (a.hwR ?? a.hw)) * t;
        const crestL = (a.crestHwL ?? a.crestHw) + ((b.crestHwL ?? b.crestHw) - (a.crestHwL ?? a.crestHw)) * t;
        const crestR = (a.crestHwR ?? a.crestHw) + ((b.crestHwR ?? b.crestHw) - (a.crestHwR ?? a.crestHw)) * t;
        const crestY = signedCross < 0 ? a.ly + (b.ly - a.ly) * t : a.ry + (b.ry - a.ry) * t;
        const hwSide = signedCross < 0 ? hwL : hwR;
        const crestSide = signedCross < 0 ? crestL : crestR;
        if (d >= crestSide) continue;
        const wyO = a.wy + (b.wy - a.wy) * t;
        const depthO = a.depth + (b.depth - a.depth) * t;
        const bedYO = wyO - depthO;
        const shoreYO = Math.min(crestY, wyO - Math.min(0.24, Math.max(0.10, depthO * 0.24)));
        const wetShelf = hwSide + 0.36;
        let surfOrBedY;
        let subShare;
        if (d <= hwSide) {
          const u = d / Math.max(0.35, hwSide);
          const sm = u * u * (3 - 2 * u);
          surfOrBedY = bedYO + (shoreYO - bedYO) * sm;
          subShare = 1.0 - 0.18 * sm;
        } else if (d <= wetShelf) {
          surfOrBedY = shoreYO;
          subShare = 0.82;
        } else {
          const u = Math.min(1, (d - wetShelf) / Math.max(0.45, crestSide - wetShelf));
          const sm = u * u * (3 - 2 * u);
          surfOrBedY = shoreYO + (crestY - shoreYO) * sm;
          subShare = 0.82 * (1 - sm);
        }
        if (surfOrBedY < clampedY) clampedY = surfOrBedY;
        if (subShare > clampedWet) clampedWet = subShare;
      }
    }
    // Seat dry upper riverbank vertices flush underneath bridge approach sills so fine riverCut banks never drop away under a ramp sill.
    if (clampedWet < 0.52 && bridges.length > 0) {
      for (let bi = 0; bi < bridges.length; bi++) {
        const b = bridges[bi];
        if (!b || !Number.isFinite(b.deckY)) continue;
        const halfLen = (b.length || 12) * 0.5;
        const dx = vx - b.x, dz = vz - b.z;
        const signedAlong = dx * b.ux + dz * b.uz;
        const dir = signedAlong >= 0 ? 1 : -1;
        const s = Math.abs(signedAlong) - halfLen;
        const physRamp = b.ramps?.[dir < 0 ? 'neg' : 'pos'] ?? null;
        if (!physRamp) continue;
        if (s < physRamp.run - 1.6 || s > physRamp.run + 3.8) continue;
        const lat = Math.abs(-dx * b.uz + dz * b.ux);
        const halfW = (b.halfWidth || 1.6) + 2.4;
        if (lat > halfW) continue;
        const sillY = b.deckY + (b.isStone ? 0.10 : 0.06) - physRamp.drop - 0.06;
        if (sillY > clampedY) {
          const wLat = 1 - Math.min(1, Math.max(0, lat - (b.halfWidth || 1.6)) / 2.4);
          const wS = s < physRamp.run ? Math.max(0, (s - (physRamp.run - 1.6)) / 1.6) : Math.max(0, 1 - (s - physRamp.run) / 3.8);
          const w = wLat * wLat * (3 - 2 * wLat) * wS * (1 - clampedWet / 0.52);
          clampedY += (sillY - clampedY) * w;
        }
      }
    }
    return pushBankVert(vx, clampedY, vz, nx, ny, nz, clampedWet);
  };

  for (let cIdx = 0; cIdx < reachChains.length; cIdx++) {
    const chain = reachChains[cIdx], st = chain.stations, isCanal = chain.isCanal;
    emitRiverRibbon(st, isCanal, cIdx, chain);
    let length = 0, minHalfWidth = Infinity;
    const reachPts = [];
    for (let i = 0; i < st.length; i++) {
      const cur = st[i];
      minHalfWidth = Math.min(minHalfWidth, cur.hw);
      if (i > 0) length += Math.hypot(cur.wx - st[i - 1].wx, cur.wz - st[i - 1].wz);
      const speed = cur.speedCenter ?? (isCanal ? 0.35 : 0.9);
      const estT = cur.estuaryT ?? 0;
      const seaOpen = Math.max(0, Math.min(1, (estT - 0.36) / 0.18));
      const bankW = Math.max(2.4, Math.min(6.5, 1.8 + cur.hw * 0.42));
      const bankTuck = (1 - seaOpen) * Math.min(bankW * 0.46, 2.2) + seaOpen * 0.45;
      const waterHwL = (cur.hwL ?? cur.hw) + bankTuck;
      const waterHwR = (cur.hwR ?? cur.hw) + bankTuck;
      const crestHwL = Math.max(waterHwL, cur.crestHwL ?? cur.crestHw ?? waterHwL);
      const crestHwR = Math.max(waterHwR, cur.crestHwR ?? cur.crestHw ?? waterHwR);
      reachPts.push([cur.wx, cur.wz, cur.hw, cur.wy, cur.depth, cur.tx * speed, cur.tz * speed, cur.thalwegB, estT, waterHwL, waterHwR, crestHwL, crestHwR]);
    }
    riverReaches.push({ id: cIdx, isCanal, minHalfWidth, length, seaConnected: Boolean(st[st.length - 1].seaMouth), points: reachPts });
    // Emit shared-crest embankment + subdivided bank ramps + asymmetric thalweg bed strips and convex 2D cut tris.
    // Smoothly taper carved banks into the natural seabed as a sea-connected reach approaches the mouth (zero mouth wedge!).
    const hasSeaBank = Boolean(!isCanal && st[st.length - 1]?.seaMouth && !chain?.mouthJoin);
    let prevRow = null;
    for (let i = 0; i < st.length; i++) {
      const cur = st[i], nx = cur.nx, nz = cur.nz;
      const estBank = cur.estuaryT ?? 0;
      const mU = hasSeaBank ? Math.max(0, Math.min(1, (estBank - 0.22) / 0.22)) : 0;
      const mouthFade = 1 - mU * mU * (3 - 2 * mU);
      if (cur.seaPlume || mouthFade <= 0.005) { prevRow = null; continue; }
      const hwL = cur.hwL ?? cur.hw, hwR = cur.hwR ?? cur.hw, thal = cur.thalwegB ?? 0;
      const crestHwL = cur.crestHwL ?? cur.crestHw, crestHwR = cur.crestHwR ?? cur.crestHw;
      const bedOff = thal * cur.hw * 0.45;
      const bedHwL = Math.max(0.32, hwL * (0.58 - thal * 0.25));
      const bedHwR = Math.max(0.32, hwR * (0.58 + thal * 0.25));
      const bedY = cur.wy - cur.depth;
      const subMargin = Math.min(0.24, Math.max(0.10, cur.depth * 0.24));
      const slY = Math.min(cur.ly, cur.wy - subMargin);
      const srY = Math.min(cur.ry, cur.wy - subMargin);
      const bankDxL = Math.max(0.6, crestHwL - hwL);
      const bankDxR = Math.max(0.6, crestHwR - hwR);
      const lSlopeLen = Math.hypot(bankDxL, Math.max(0, cur.ly - slY));
      const rSlopeLen = Math.hypot(bankDxR, Math.max(0, cur.ry - srY));
      const lnx = (cur.ly - slY) / lSlopeLen, lny = bankDxL / lSlopeLen;
      const rnx = (cur.ry - srY) / rSlopeLen, rny = bankDxR / rSlopeLen;
      const slX = cur.wx - nx * hwL, slZ = cur.wz - nz * hwL;
      const srX = cur.wx + nx * hwR, srZ = cur.wz + nz * hwR;
      const blendMouthY = (vx, vy, vz) => (mouthFade >= 0.999 ? vy : triHeightAt(vx, vz) + (vy - triHeightAt(vx, vz)) * mouthFade);
      const blX = cur.wx + nx * (bedOff - bedHwL), blZ = cur.wz + nz * (bedOff - bedHwL);
      const brX = cur.wx + nx * (bedOff + bedHwR), brZ = cur.wz + nz * (bedOff + bedHwR);
      const ml1X = cur.lx + (slX - cur.lx) * 0.34, ml1Z = cur.lz + (slZ - cur.lz) * 0.34;
      const ml2X = cur.lx + (slX - cur.lx) * 0.68, ml2Z = cur.lz + (slZ - cur.lz) * 0.68;
      const mr2X = cur.rx + (srX - cur.rx) * 0.68, mr2Z = cur.rz + (srZ - cur.rz) * 0.68;
      const mr1X = cur.rx + (srX - cur.rx) * 0.34, mr1Z = cur.rz + (srZ - cur.rz) * 0.34;
      const vCL = pushDepressedBankVert(cIdx, cur.lx, cur.ly, cur.lz, 0, 1, 0, 0.0);
      const vML1 = pushDepressedBankVert(cIdx, ml1X, blendMouthY(ml1X, cur.ly + (slY - cur.ly) * 0.34, ml1Z), ml1Z, nx * lnx, lny, nz * lnx, 0.24 * mouthFade);
      const vML2 = pushDepressedBankVert(cIdx, ml2X, blendMouthY(ml2X, cur.ly + (slY - cur.ly) * 0.68, ml2Z), ml2Z, nx * lnx, lny, nz * lnx, 0.56 * mouthFade);
      const vSL = pushDepressedBankVert(cIdx, slX, blendMouthY(slX, slY, slZ), slZ, nx * lnx, lny, nz * lnx, 0.82 * mouthFade);
      const vBL = pushDepressedBankVert(cIdx, blX, blendMouthY(blX, bedY - 0.12 * cur.depth * Math.max(0, thal), blZ), blZ, nx * 0.28, 0.96, nz * 0.28, 1.0 * mouthFade);
      const vBR = pushDepressedBankVert(cIdx, brX, blendMouthY(brX, bedY - 0.12 * cur.depth * Math.max(0, -thal), brZ), brZ, -nx * 0.28, 0.96, -nz * 0.28, 1.0 * mouthFade);
      const vSR = pushDepressedBankVert(cIdx, srX, blendMouthY(srX, srY, srZ), srZ, -nx * rnx, rny, -nz * rnx, 0.82 * mouthFade);
      const vMR2 = pushDepressedBankVert(cIdx, mr2X, blendMouthY(mr2X, cur.ry + (srY - cur.ry) * 0.68, mr2Z), mr2Z, -nx * rnx, rny, -nz * rnx, 0.56 * mouthFade);
      const vMR1 = pushDepressedBankVert(cIdx, mr1X, blendMouthY(mr1X, cur.ry + (srY - cur.ry) * 0.34, mr1Z), mr1Z, -nx * rnx, rny, -nz * rnx, 0.24 * mouthFade);
      const vCR = pushDepressedBankVert(cIdx, cur.rx, cur.ry, cur.rz, 0, 1, 0, 0.0);
      const row = [vCL, vML1, vML2, vSL, vBL, vBR, vSR, vMR2, vMR1, vCR];
      if (prevRow) {
        const pSt = st[i - 1];
        pushRiverCutPoly([[pSt.lx, pSt.lz], [cur.lx, cur.lz], [cur.rx, cur.rz]]);
        pushRiverCutPoly([[pSt.lx, pSt.lz], [cur.rx, cur.rz], [pSt.rx, pSt.rz]]);
        for (let b = 0; b < row.length - 1; b++) {
          pushBankTri(prevRow[b], row[b], row[b + 1]);
          pushBankTri(prevRow[b], row[b + 1], prevRow[b + 1]);
        }
      }
      prevRow = row;
    }
  }

  function emitRiverRibbon(st, isCanal, cIdx, chain) {
    // 11-across hydraulic mesh with local flow vectors, shifted thalweg depth, bend separation eddies, bridge pier wakes & estuary sea-mouth blend.
    for (let i = 1; i < st.length; i++) st[i].wy = Math.min(st[i].wy, st[i - 1].wy);
    const hasSeaMouth = Boolean(!isCanal && st[st.length - 1]?.seaMouth && !chain?.mouthJoin);
    const shoreS = chain?.shoreS ?? st[st.length - 1].alongS ?? 0;
    const totalS = Math.max(1, st[st.length - 1].alongS ?? 1);
    const shoreHw = st[Math.min(st.length - 1, chain?.shoreIdx ?? st.length - 1)]?.hw ?? 3;
    const tidalSpan = Math.min(80, Math.max(26, shoreHw * 10));
    const tidalStartS = Math.max(0, shoreS - tidalSpan);
    let maxEstT = 0;
    // Precompute smooth longitudinal hydraulic slope over +/- 12 m arclength windows (eliminates transverse speed/riffle banding!).
    const smoothSlopes = new Float32Array(st.length);
    for (let i = 0; i < st.length; i++) {
      const sCur = st[i].alongS ?? 0;
      let i0 = i, i1 = i;
      while (i0 > 0 && sCur - (st[i0].alongS ?? 0) < 12.0) i0--;
      while (i1 < st.length - 1 && (st[i1].alongS ?? 0) - sCur < 12.0) i1++;
      const spanS = Math.max(1.0, (st[i1].alongS ?? 0) - (st[i0].alongS ?? 0));
      smoothSlopes[i] = Math.max(0, (st[i0].wy - st[i1].wy) / spanS);
    }
    for (let pass = 0; pass < 2; pass++) {
      const tmp = smoothSlopes.slice();
      for (let i = 1; i < st.length - 1; i++) {
        smoothSlopes[i] = 0.25 * tmp[i - 1] + 0.5 * tmp[i] + 0.25 * tmp[i + 1];
      }
    }
    // 17-across high-resolution 3D hydraulic mesh on desktop; 9-across on mobile (halves river vertex RAM/VRAM while keeping full bend/pier relief).
    const lanes = (region?.size ?? 513) <= 257
      ? [-1.0, -0.82, -0.60, -0.32, 0.0, 0.32, 0.60, 0.82, 1.0]
      : [-1.0, -0.90, -0.78, -0.66, -0.54, -0.40, -0.26, -0.13, 0.0, 0.13, 0.26, 0.40, 0.54, 0.66, 0.78, 0.90, 1.0];
    let prevRow = null;
    for (let i = 0; i < st.length; i++) {
      const cur = st[i], p0 = st[Math.max(0, i - 1)], p1 = st[Math.min(st.length - 1, i + 1)];
      const dx = p1.wx - p0.wx, dz = p1.wz - p0.wz, dLen = Math.hypot(dx, dz) || 1;
      const tx = dx / dLen, tz = dz / dLen, nx = -tz, nz = tx;
      const slope = smoothSlopes[i];
      const speed = isCanal ? 0.36 : Math.max(0.58, Math.min(3.05, 0.65 + Math.sqrt(slope) * 6.8));
      cur.speedCenter = speed;
      let estuaryT = 0;
      if (hasSeaMouth) {
        const sPos = cur.alongS ?? 0;
        if (sPos <= tidalStartS) estuaryT = 0;
        else if (sPos <= shoreS) {
          const uTide = Math.max(0, Math.min(1, (sPos - tidalStartS) / Math.max(1, shoreS - tidalStartS)));
          const smTide = uTide * uTide * (3 - 2 * uTide);
          const uElev = Math.max(0, Math.min(1, (1.35 - cur.wy) / 1.25));
          const smElev = uElev * uElev * (3 - 2 * uElev);
          estuaryT = 0.38 * smTide * smElev;
        } else {
          estuaryT = 0.38 + 0.62 * ((sPos - shoreS) / Math.max(1, totalS - shoreS));
        }
        maxEstT = Math.max(maxEstT, Math.min(1, estuaryT));
        estuaryT = maxEstT;
      }
      cur.estuaryT = estuaryT;
      const vertKind = isCanal ? 1.0 : Math.min(0.95, estuaryT * 0.95);
      const seaOpen = Math.max(0, Math.min(1, (estuaryT - 0.36) / 0.18));
      const jetDecay = hasSeaMouth ? (1 - 0.68 * Math.max(0, (estuaryT - 0.28) / 0.72)) : 1;
      const bankW = Math.max(2.4, Math.min(6.5, 1.8 + cur.hw * 0.42));
      // Tuck outer water edges cleanly into the rising bank slope (where bank height >= wy) so rivers seal watertightly
      // with the ground on both sides with zero floating lip or dark air gap beneath the shoreline.
      const bankTuck = (1 - seaOpen) * Math.min(bankW * 0.46, 2.2) + seaOpen * 0.45;
      const hwL = (cur.hwL ?? cur.hw) + bankTuck, hwR = (cur.hwR ?? cur.hw) + bankTuck, hwMean = 0.5 * (hwL + hwR);
      const thal = cur.thalwegB ?? 0;
      // Check proximity just downstream of bridges to excite cutwater eddies.
      let pierWake = 0;
      for (const b of bridges) {
        const bx = cur.wx - b.x, bz = cur.wz - b.z;
        const down = bx * tx + bz * tz;
        if (down > -3.5 && down < 16.0 && Math.hypot(bx, bz) < hwMean + 10.0) {
          const w = (1 - Math.max(0, down) / 16.0) * (down < 0 ? Math.max(0, 1 + down / 3.5) : 1);
          if (w > pierWake) pierWake = w;
        }
      }
      const row = lanes.map((bt) => {
        const edge = Math.abs(bt);
        const span = bt < 0 ? hwL * bt : hwR * bt;
        // Asymmetric depth: deepest near thalwegB (cut bank), shoaling gently across inner point bar, feathered at edge.
        const edgeTaper = Math.max(0, 1 - edge * edge);
        const thalFactor = Math.exp(-1.55 * (bt - thal) * (bt - thal));
        const asymMul = isCanal ? (1 - 0.55 * edge * edge) : (0.16 + 0.92 * edgeTaper * (0.52 + 0.62 * thalFactor));
        const flankMinDepth = seaOpen * cur.depth * 0.65;
        const localDepth = Math.max(flankMinDepth, bt === -1.0 || bt === 1.0 ? 0.0 : cur.depth * asymMul);
        const yOff = (edge > 0.95 ? -0.08 : edge > 0.84 ? -0.02 : 0.0) * (1 - seaOpen);

        // Lateral velocity shear profile + bend separation counter-current on steep inner point bars + sea-mouth outflow fan.
        const distFromThal = bt - thal;
        const coreVel = Math.max(0.16, 1.08 * Math.exp(-0.92 * distFromThal * distFromThal));
        const bendSep = (!isCanal && !seaOpen && Math.abs(thal) > 0.16 && bt * thal < -0.10)
          ? Math.min(1, (Math.abs(thal) - 0.16) * 2.4 * Math.min(1, (-bt * Math.sign(thal) - 0.10) * 1.8))
          : 0;
        const alongScale = coreVel * (1 - 1.28 * bendSep);
        // Subtle helicoidal cross-current on bends; outward radial fan where outflow spreads into the bay.
        const crossScale = (!isCanal && !cur.seaMouth) ? thal * 0.11 * edgeTaper : 0;
        const baseVx = (tx * alongScale + nx * crossScale) * speed * jetDecay;
        const baseVz = (tz * alongScale + nz * crossScale) * speed * jetDecay;
        const fanAngle = bt * 0.40 * seaOpen;
        const cf = Math.cos(fanAngle), sf = Math.sin(fanAngle);
        const vx = baseVx * cf - baseVz * sf;
        const vz = baseVx * sf + baseVz * cf;
        const localSpeed = Math.hypot(vx, vz);

        const shearEddy = Math.min(1, (edge > 0.4 ? (edge - 0.4) * 0.95 : 0.12) * Math.min(1.2, speed / 1.1));
        const eddy = Math.min(1, Math.max(shearEddy, bendSep * 0.95, pierWake * (1 - 0.5 * Math.abs(bt)) * 0.92));
        const froude = localSpeed / Math.sqrt(9.81 * Math.max(0.18, localDepth));
        const riffle = isCanal ? 0 : Math.min(1.48, Math.max(0, (froude - 0.16) * 1.35 + Math.max(0, slope - 0.008) * 18.0)) * (1 - seaOpen);

        const wxV = cur.wx + nx * span;
        const wzV = cur.wz + nz * span;
        let effY = cur.wy + yOff;
        let effDepth = localDepth;
        let effBt = bt;
        let effVx = vx;
        let effVz = vz;
        let effEddy = eddy;
        // Seamless river-confluence blending: where this ribbon overlaps another river reach, clear the false bank
        // edge/shallow brown strip, unify channel depth & flow, and yield the narrower tributary gently beneath the
        // mainstem interior so overlapping water meshes never Z-fight or cut a brown shore seam across the confluence!
        const confBucket = reachSegGrid.get(`${Math.floor(wxV / SEG_CELL)},${Math.floor(wzV / SEG_CELL)}`);
        if (confBucket) {
          let maxInOther = 0;
          let maxYield = 0;
          let bestOtherDepth = 0;
          let bestOtherWy = effY;
          let bestOtherVx = vx;
          let bestOtherVz = vz;
          let yieldDominant = false;
          for (let k = 0; k < confBucket.length; k++) {
            const seg = confBucket[k];
            if (seg.oIdx === cIdx) continue;
            const { a, b, abx, abz, ab2, maxR } = seg;
            const tSeg = Math.max(0, Math.min(1, ((wxV - a.wx) * abx + (wzV - a.wz) * abz) / ab2));
            const cx = a.wx + abx * tSeg, cz = a.wz + abz * tSeg;
            const d = Math.hypot(wxV - cx, wzV - cz);
            if (d >= maxR) continue;
            const snx = a.nx + (b.nx - a.nx) * tSeg, snz = a.nz + (b.nz - a.nz) * tSeg;
            const signedCross = (wxV - cx) * snx + (wzV - cz) * snz;
            const hwLOther = (a.hwL ?? a.hw) + ((b.hwL ?? b.hw) - (a.hwL ?? a.hw)) * tSeg;
            const hwROther = (a.hwR ?? a.hw) + ((b.hwR ?? b.hw) - (a.hwR ?? a.hw)) * tSeg;
            const otherHwSide = signedCross < 0 ? hwLOther : hwROther;
            const outerR = otherHwSide + 1.5;
            if (d >= outerR) continue;
            const innerR = Math.max(0.25, otherHwSide * 0.42);
            const uIn = Math.max(0, Math.min(1, (outerR - d) / Math.max(0.4, outerR - innerR)));
            const inOther = uIn * uIn * (3 - 2 * uIn);
            if (inOther > maxInOther) {
              maxInOther = inOther;
              const otherDepth = a.depth + (b.depth - a.depth) * tSeg;
              const otherWy = a.wy + (b.wy - a.wy) * tSeg;
              const otherSpd = (a.speedCenter ?? 0.9) + ((b.speedCenter ?? 0.9) - (a.speedCenter ?? 0.9)) * tSeg;
              const oTx = a.tx + (b.tx - a.tx) * tSeg, oTz = a.tz + (b.tz - a.tz) * tSeg;
              const oTLen = Math.hypot(oTx, oTz) || 1;
              bestOtherDepth = Math.max(bestOtherDepth, otherDepth);
              bestOtherWy = otherWy;
              bestOtherVx = (oTx / oTLen) * otherSpd * 0.85;
              bestOtherVz = (oTz / oTLen) * otherSpd * 0.85;
              const otherChain = reachChains[seg.oIdx];
              const otherHwMean = 0.5 * (hwLOther + hwROther);
              const isSubordinate = chain?.mouthJoin?.otherIdx === seg.oIdx
                || (otherChain?.mouthJoin?.otherIdx !== cIdx && (hwMean < otherHwMean - 0.12 || (Math.abs(hwMean - otherHwMean) <= 0.12 && cIdx > seg.oIdx)));
              yieldDominant = isSubordinate;
              if (isSubordinate) {
                const yOuter = otherHwSide * 0.96;
                const yInner = otherHwSide * 0.56;
                const uY = Math.max(0, Math.min(1, (yOuter - d) / Math.max(0.35, yOuter - yInner)));
                maxYield = Math.max(maxYield, uY * uY * (3 - 2 * uY));
              }
            }
          }
          if (maxInOther > 0.001) {
            effBt = bt * (1 - maxInOther);
            effDepth = Math.max(localDepth, bestOtherDepth * (0.35 + 0.65 * maxInOther));
            const cleanY = cur.wy + yOff * (1 - maxInOther);
            effY = yieldDominant
              ? cleanY * (1 - maxInOther) + bestOtherWy * maxInOther - 0.032 * maxYield
              : Math.max(cleanY, bestOtherWy * maxInOther + cleanY * (1 - maxInOther));
            const flowMix = yieldDominant ? maxInOther * 0.80 : maxInOther * 0.30;
            effVx = vx + (bestOtherVx - vx) * flowMix;
            effVz = vz + (bestOtherVz - vz) * flowMix;
            effEddy = Math.min(1, effEddy * (1 - 0.55 * maxInOther));
          }
        }

        return pushWaterVert(
          wxV,
          effY,
          wzV,
          vertKind,
          effVx, effVz,
          cur.alongS ?? i * 2.5,
          hwMean,
          effDepth,
          effBt,
          thal,
          effEddy,
          riffle,
        );
      });
      if (prevRow) {
        for (let b = 0; b < lanes.length - 1; b++) {
          waterIdx.push(prevRow[b], row[b], row[b + 1], prevRow[b], row[b + 1], prevRow[b + 1]);
        }
      }
      prevRow = row;
    }
  }

  // Carve & fill any dammed estate ponds with concentric rings & circulation eddies.
  const ponds = [];
  for (const place of places) {
    const pond = place.pond, p = pond?.points;
    if (!p || p.length < 6) continue;
    const pm = Math.floor(p.length / 2);
    let cx = 0, cz = 0, rimMin = Infinity, px0 = Infinity, px1 = -Infinity, pz0 = Infinity, pz1 = -Infinity;
    const poly = new Float64Array(pm * 2);
    for (let k = 0; k < pm; k++) {
      const wx = ox + p[k * 2], wz = oz + p[k * 2 + 1];
      poly[k * 2] = wx; poly[k * 2 + 1] = wz;
      cx += wx; cz += wz;
      px0 = Math.min(px0, wx); px1 = Math.max(px1, wx);
      pz0 = Math.min(pz0, wz); pz1 = Math.max(pz1, wz);
      rimMin = Math.min(rimMin, origAt(wx, wz));
    }
    cx /= pm; cz /= pm;
    if (!inside(cx, cz, 16) || rimMin <= 0.4) continue;
    let maxR = 4;
    for (let k = 0; k < pm; k++) maxR = Math.max(maxR, Math.hypot(poly[k * 2] - cx, poly[k * 2 + 1] - cz));
    const pondY = Math.max(0.55, rimMin - 0.22);
    const inPoly = (x, z) => {
      let insideFlag = false;
      for (let a = 0, b = pm - 1; a < pm; b = a++) {
        const ax = poly[a * 2], az = poly[a * 2 + 1], bx = poly[b * 2], bz = poly[b * 2 + 1];
        if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) insideFlag = !insideFlag;
      }
      return insideFlag;
    };
    const i0 = Math.max(1, Math.floor((px0 - grid.step - grid.x0) / grid.step));
    const i1 = Math.min(n - 2, Math.ceil((px1 + grid.step - grid.x0) / grid.step));
    const j0 = Math.max(1, Math.floor((pz0 - grid.step - grid.z0) / grid.step));
    const j1 = Math.min(n - 2, Math.ceil((pz1 + grid.step - grid.z0) / grid.step));
    for (let j = j0; j <= j1; j++) {
      const gz = grid.z0 + j * grid.step;
      for (let i = i0; i <= i1; i++) {
        const gx = grid.x0 + i * grid.step;
        if (!inPoly(gx, gz)) continue;
        const k = j * n + i;
        wet[k] = 1;
        if (heights && !nearPad(gx, gz)) heights[k] = Math.min(heights[k], Math.max(0.32, pondY - 1.75));
      }
    }
    ponds.push({ cx, cz, wy: pondY, depth: 1.75, radius: maxR, poly, x0: px0, z0: pz0, x1: px1, z1: pz1 });
    const centerV = pushWaterVert(cx, pondY, cz, 2.0, 0.04, 0.02, 0, maxR, 1.75, 0.0, 0.0, 0.18, 0.0);
    const ringFracs = [0.24, 0.52, 0.78, 1.0];
    let prevRing = null;
    for (let rf = 0; rf < ringFracs.length; rf++) {
      const frac = ringFracs[rf], ringV = [];
      for (let k = 0; k < pm; k++) {
        const wx = poly[k * 2], wz = poly[k * 2 + 1];
        const rx = cx + (wx - cx) * frac * (rf === ringFracs.length - 1 ? 1.06 : 1.0);
        const rz = cz + (wz - cz) * frac * (rf === ringFracs.length - 1 ? 1.06 : 1.0);
        const dx = rx - cx, dz = rz - cz, rLen = Math.hypot(dx, dz) || 1;
        // Slow wind/weir circulation swirl around pond rim.
        const swirl = 0.09 * frac;
        ringV.push(pushWaterVert(
          rx,
          rf === ringFracs.length - 1 ? pondY - 0.025 : pondY,
          rz,
          2.0,
          0.03 - (dz / rLen) * swirl,
          0.02 + (dx / rLen) * swirl,
          frac * maxR,
          maxR,
          rf === ringFracs.length - 1 ? 0.0 : 1.75 * (1 - 0.82 * frac * frac),
          frac,
          0.0,
          0.22 * frac,
          0.0,
        ));
      }
      if (!prevRing) {
        for (let k = 0; k < pm; k++) waterIdx.push(centerV, ringV[k], ringV[(k + 1) % pm]);
      } else {
        for (let k = 0; k < pm; k++) {
          const kn = (k + 1) % pm;
          waterIdx.push(prevRing[k], ringV[k], ringV[kn], prevRing[k], ringV[kn], prevRing[kn]);
        }
      }
      prevRing = ringV;
    }
  }

  const inlandWater = waterIdx.length ? {
    vertices: new Float32Array(waterVerts),
    indices: new Uint32Array(waterIdx),
  } : null;
  // Release temporary builder arrays immediately so returned closures in layBoardCountry never pin ~26 MB in V8 Context.
  waterVerts.length = 0;
  waterIdx.length = 0;

  // River and pond carving above may lower `heights` beneath bankside buildings that were seated against the
  // uncarved survey earlier in this pass. Re-seat every non-waterside building (and its attached street fronts)
  // whose ground fell so no house or longhouse is left hovering over a carved channel or pond rim.
  if (heights && uncarved) {
    const groundTriAt = (x, z) => {
      const sn = region.size, sc = (sn - 1) / region.span;
      const u = (x - region.x + region.span / 2) * sc, v = (z - region.z + region.span / 2) * sc;
      if (u < 0 || v < 0 || u >= sn - 1 || v >= sn - 1) return heightAt(x, z);
      const ci = Math.floor(u), cj = Math.floor(v), a = u - ci, b = v - cj, ck = cj * sn + ci;
      return a + b <= 1
        ? heights[ck] + a * (heights[ck + 1] - heights[ck]) + b * (heights[ck + sn] - heights[ck])
        : heights[ck + sn + 1] + (1 - a) * (heights[ck + sn] - heights[ck + sn + 1]) + (1 - b) * (heights[ck + 1] - heights[ck + sn + 1]);
    };
    for (let i = 0; i < typedTypes.length;) {
      const span = 1 + (attached.get(i) ?? 0);
      const firstBlock = typedBlocks[i * 2], ownBlocks = typedBlocks[i * 2 + 1];
      if (ownBlocks > 0 && !CITY_TYPES_WATERSIDE.has(typedTypes[i])) {
        const at = i * CITY_TYPED_FLOATS;
        const tx = typed[at], ty = typed[at + 1], tz = typed[at + 2];
        const carvedDrop = origAt(tx, tz) - heightAt(tx, tz);
        if (carvedDrop > 0.05) {
          const groundAfter = Math.min(heightAt(tx, tz), groundTriAt(tx, tz));
          const maxClear = Math.min(1.5, (CITY_BUILDING_TYPES[typedTypes[i]]?.foundationDepth ?? 2) * 0.5);
          const nextY = Math.max(BOARD_DRY_M, Math.min(ty - carvedDrop, groundAfter + maxClear));
          const dy = nextY - ty;
          if (Math.abs(dy) > 1e-4) {
            for (let s = 0; s < span && i + s < typedTypes.length; s++) {
              typed[(i + s) * CITY_TYPED_FLOATS + 1] += dy;
            }
            for (let b = 0; b < ownBlocks; b++) {
              blocks[(firstBlock + b) * CITY_BLOCK_FLOATS + 1] += dy;
            }
          }
        }
      } else {
        const fam = cityFamilyOf(typedTypes[i])?.key;
        if (fam === 'FENCE_STONE' || fam === 'FENCE_RAIL' || fam === 'PALISADE') {
          const at = i * CITY_TYPED_FLOATS, tx = typed[at], tz = typed[at + 2], yaw = typed[at + 3];
          const halfLen = (CITY_BUILDING_TYPES[typedTypes[i]]?.length ?? 0) * 0.5;
          const ux = Math.sin(yaw), uz = Math.cos(yaw);
          const x0 = tx - ux * halfLen, z0 = tz - uz * halfLen, x1 = tx + ux * halfLen, z1 = tz + uz * halfLen;
          if (Math.abs(origAt(x0, z0) - heightAt(x0, z0)) > 0.01 || Math.abs(origAt(x1, z1) - heightAt(x1, z1)) > 0.01) {
            const { floor, slope } = slopeRun({ x: tx, z: tz, half: halfLen, ux, uz });
            typed[at + 1] = floor;
            typedSlopes[i] = slope;
          }
        } else if (fam === 'FENCE_POST') {
          const at = i * CITY_TYPED_FLOATS, tx = typed[at], tz = typed[at + 2];
          if (Math.abs(origAt(tx, tz) - heightAt(tx, tz)) > 0.01) typed[at + 1] = heightAt(tx, tz);
        }
      }
      i += span;
    }
  }
  uncarved = null;
  origAt = null;

  /* ---- the town on the lattice: where it stands, how far beyond it each point lies, how near its middle ---- */
  const urbanMark = new Uint8Array(n * n), early = new Float32Array(n * n).fill(-1);
  const mark = (x, z, reach, place) => {
    const i0 = Math.max(0, Math.floor((x - reach - grid.x0) / grid.step)), i1 = Math.min(n - 1, Math.ceil((x + reach - grid.x0) / grid.step));
    const j0 = Math.max(0, Math.floor((z - reach - grid.z0) / grid.step)), j1 = Math.min(n - 1, Math.ceil((z + reach - grid.z0) / grid.step));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const px = grid.x0 + i * grid.step, pz = grid.z0 + j * grid.step;
      if (Math.hypot(px - x, pz - z) > reach + grid.step * 0.5) continue;
      const k = j * n + i, p = places[place];
      urbanMark[k] = 1;
      if (early[k] < 0) early[k] = Math.min(1, Math.hypot(px - p.x, pz - p.z) / Math.max(60, p.reach || p.radius || 200));
    }
  };
  for (const f of lots) mark(f.x, f.z, 14, 0);
  for (let k = 0; k < count; k++) {
    const x = ox + stand[k * 6], z = oz + stand[k * 6 + 1];
    if (inside(x, z, 12) && heightAt(x, z) >= BOARD_DRY_M) mark(x, z, 14, kinds[k * 6]);
  }
  for (const p of squares) mark(p.x, p.z, p.mean, p.place);
  const urban = new Float32Array(n * n);
  let cells = 0;
  for (let k = 0; k < urban.length; k++) if (urbanMark[k]) { urban[k] = 1; cells++; }
  const town = { grid: urban, urban, beyond: distanceTo(urbanMark, n, grid.step), early, area: cells * grid.step * grid.step, inland: distanceTo(wet, n, grid.step) };

  /* ---- the model's standing wood mask (2 bits/cell: 0 open, 1 broadleaf forest, 2 pine forest, 3 scrub wood) ---- */
  const woodGrid = Number.isInteger(board.grid) && board.grid > 0 ? board.grid : 0;
  const woodCellM = woodGrid > 0 ? region.span / woodGrid : 0;
  let woodBytes = null;
  if (typeof board.woods === 'string' && board.woods.length > 0 && woodGrid > 0) {
    const raw = atob(board.woods);
    woodBytes = new Uint8Array(raw.length);
    for (let k = 0; k < raw.length; k++) woodBytes[k] = raw.charCodeAt(k);
  }
  const cellWoodCode = (cx, cz) => {
    if (cx < 0 || cz < 0 || cx >= woodGrid || cz >= woodGrid) return 0;
    const c = cz * woodGrid + cx;
    return (woodBytes[c >> 2] >> ((c & 3) * 2)) & 3;
  };
  const woodCodeAt = (x, z) => {
    if (!woodBytes) return -1;
    return cellWoodCode(Math.floor((x - ox + half) / woodCellM), Math.floor((z - oz + half) / woodCellM));
  };
  const woodNoise2 = (ux, uz, salt) => {
    const i = Math.floor(ux), j = Math.floor(uz), a = ux - i, b = uz - j;
    const su = a * a * (3 - 2 * a), sv = b * b * (3 - 2 * b);
    const p00 = boardHashUnit(i * 73856093 ^ j * 19349663, salt);
    const p10 = boardHashUnit((i + 1) * 73856093 ^ j * 19349663, salt);
    const p01 = boardHashUnit(i * 73856093 ^ (j + 1) * 19349663, salt);
    const p11 = boardHashUnit((i + 1) * 73856093 ^ (j + 1) * 19349663, salt);
    return (p00 * (1 - su) + p10 * su) * (1 - sv) + (p01 * (1 - su) + p11 * su) * sv;
  };
  // Smooth organic wood density (0..1) across cell edges so forest borders curve and feather naturally.
  const woodShareAt = (x, z) => {
    if (!woodBytes) return -1;
    const wx = x + (woodNoise2(x / 38, z / 38, 0x31a7) - 0.5) * woodCellM * 0.62;
    const wz = z + (woodNoise2(x / 38, z / 38, 0x7b9d) - 0.5) * woodCellM * 0.62;
    const u = (wx - ox + half) / woodCellM - 0.5, v = (wz - oz + half) / woodCellM - 0.5;
    const i = Math.floor(u), j = Math.floor(v), fx = u - i, fz = v - j;
    const d00 = (cellWoodCode(i, j) === 1 || cellWoodCode(i, j) === 2) ? 1 : 0;
    const d10 = (cellWoodCode(i + 1, j) === 1 || cellWoodCode(i + 1, j) === 2) ? 1 : 0;
    const d01 = (cellWoodCode(i, j + 1) === 1 || cellWoodCode(i, j + 1) === 2) ? 1 : 0;
    const d11 = (cellWoodCode(i + 1, j + 1) === 1 || cellWoodCode(i + 1, j + 1) === 2) ? 1 : 0;
    return (d00 * (1 - fx) + d10 * fx) * (1 - fz) + (d01 * (1 - fx) + d11 * fx) * fz;
  };

  /* ---- the furlongs: every cell of the index square knows its furlong; every furlong its use ---- */
  const size = BOARD_INDEX_SIZE, cell = region.span / size, index = new Uint16Array(size * size);
  const fields = board.fields, uses = new Array(fields.length), figures = new Array(fields.length);
  const toCell = (v) => (v + half) / cell;
  fields.forEach((field, id) => {
    const cells = new Float64Array(field.points.length), figure = new Float64Array(field.points.length);
    for (let k = 0; k < field.points.length; k += 2) {
      cells[k] = toCell(field.points[k]); cells[k + 1] = toCell(field.points[k + 1]);
      figure[k] = ox + field.points[k]; figure[k + 1] = oz + field.points[k + 1];
    }
    fillBoardFigure(index, size, cells, id + 1);
    figures[id] = figure;
    const wild = field.state === BOARD_STANDS.WILD;
    let kind;
    if (field.state === BOARD_STANDS.WOOD) kind = LAND.WOOD;
    else if (wild && (field.wood ?? 0) >= 0.5) kind = LAND.WOOD;
    else if (field.state === BOARD_STANDS.TILLED) {
      const rotN = Math.max(2, field.rotation ?? 3);
      const yearIdx = Math.floor((board.day ?? 0) / 360);
      const isFallow = Number.isInteger(field.gf) ? (((field.gf + yearIdx) % rotN) === 0) : (boardHashUnit(id, 3) < 0.38);
      const absLat = Number.isFinite(region?.latitude) ? Math.abs(region.latitude) : 38;
      const olivesGrowHere = absLat >= 26 && absLat <= 42.0;
      const vinesGrowHere = absLat >= 24 && absLat <= 50.0;
      kind = field.kind === BOARD_HELD.GARDEN ? LAND.GARDEN
        : field.kind === BOARD_HELD.VINE ? (vinesGrowHere ? LAND.VINES : LAND.GARDEN)
        : field.kind === BOARD_HELD.CLOSE ? (olivesGrowHere ? LAND.OLIVES : LAND.GARDEN)
        : field.kind === BOARD_HELD.MEADOW ? LAND.PASTURE
        : isFallow ? LAND.FALLOW : LAND.CORN;
    } else if (field.state === BOARD_STANDS.PASTURE) kind = LAND.PASTURE;
    else if (field.state === BOARD_STANDS.SCRUB) kind = LAND.SCRUB;
    else if (field.state === BOARD_STANDS.BURNT) kind = LAND.BURNT;
    // Open waste and unclaimed non-forest ground: open grassland (lone trees come from the model's treeSpots).
    else kind = LAND.PASTURE;
    uses[id] = {
      kind, wild, meadow: field.kind === BOARD_HELD.MEADOW, place: field.place, heading: field.heading, strip: field.strip,
      shade: boardHashUnit(id, 17), turn: boardHashUnit(id, 29),
      wooded: false,
      hedged: !wild && boardHashUnit(id, 53) < BOARD_HEDGED_SHARE[kind],
    };
  });
  // Unploughed steep/wet corners inside worked furlongs keep their dense forest in Castle and Commons; clear
  // the cultivated parcel tint on those wooded texels (keeping at least the last furlong represented in index).
  if (woodBytes) {
    for (let j = 0; j < size; j++) {
      const wz = bounds.z0 + (j + 0.5) * cell;
      for (let i = 0; i < size; i++) {
        const slot = index[j * size + i];
        if (!slot || slot === fields.length) continue;
        const u = uses[slot - 1];
        if (u.wild || u.kind === LAND.WOOD) continue;
        const wx = bounds.x0 + (i + 0.5) * cell;
        if (woodShareAt(wx, wz) >= 0.45) index[j * size + i] = 0;
      }
    }
  }
  // How far a point lies inside its furlong: to the nearest side of the figure.
  const edgeOf = (id, x, z) => {
    const p = figures[id], m = p.length / 2;
    let best = 1e9;
    for (let k = 0; k < m; k++) best = Math.min(best, segDist(x, z, p[k * 2], p[k * 2 + 1], p[((k + 1) % m) * 2], p[((k + 1) % m) * 2 + 1]));
    return best;
  };
  const DENSE_WOOD_USE = { kind: LAND.WOOD, wild: true, shade: 0.5, turn: 0.5, wooded: true, hedged: false };
  const SCRUB_WOOD_USE = { kind: LAND.SCRUB, wild: true, shade: 0.5, turn: 0.5, wooded: false, hedged: false };
  const OPEN_WASTE_USE = { kind: LAND.PASTURE, wild: true, shade: 0.5, turn: 0.5, wooded: false, hedged: false };
  const NO_PARCEL = { use: OPEN_WASTE_USE, edge: 1e9, woodEdge: 0, i: 0, j: 0 };
  const parcelAt = (x, z) => {
    const wShare = woodShareAt(x, z);
    const wCode = woodCodeAt(x, z);
    const i = Math.floor((x - bounds.x0) / cell), j = Math.floor((z - bounds.z0) / cell);
    const id = i < 0 || j < 0 || i >= size || j >= size ? -1 : index[j * size + i] - 1;
    if (wShare >= 0.45) {
      return { use: id >= 0 && uses[id].kind === LAND.WOOD ? uses[id] : DENSE_WOOD_USE, edge: 1e9, woodEdge: 1, i: Math.max(0, id), j: 0 };
    }
    const woodEdge = wShare > 0.06 ? (wShare - 0.06) / 0.39 : 0;
    if (wCode === 3) {
      return { use: id >= 0 && uses[id].kind === LAND.SCRUB ? uses[id] : SCRUB_WOOD_USE, edge: 1e9, woodEdge, i: Math.max(0, id), j: 0 };
    }
    if (id < 0) return woodEdge > 0 ? { use: OPEN_WASTE_USE, edge: 1e9, woodEdge, i: 0, j: 0 } : NO_PARCEL;
    const use = uses[id];
    // Inside a mostly-wooded WILD furlong, non-forested cells stay open rough waste beyond the wood's feathered margin.
    if (wShare >= 0 && use.wild && use.kind === LAND.WOOD) return { use: OPEN_WASTE_USE, edge: 1e9, woodEdge, i: id, j: 0 };
    return { use, edge: use.hedged ? edgeOf(id, x, z) : 1e9, woodEdge, i: id, j: 0 };
  };

  /* ---- roads between places are already trimmed and registered before building placement above ---- */

  /* ---- standing livestock herds on pastures, rough commons and oak woods ---- */
  // Fast O(1) inland water check using the carved river segment grid & ponds so pasture herds never spawn in elevated rivers.
  const boardInlandWaterAt = (reachSegGrid.size > 0 || ponds.length > 0) ? (wx, wz) => {
    const bucket = reachSegGrid.get(`${Math.floor(wx / SEG_CELL)},${Math.floor(wz / SEG_CELL)}`);
    if (bucket) {
      for (let k = 0; k < bucket.length; k++) {
        const { a, b, abx, abz, ab2 } = bucket[k];
        const t = Math.max(0, Math.min(1, ((wx - a.wx) * abx + (wz - a.wz) * abz) / ab2));
        const cx = a.wx + abx * t, cz = a.wz + abz * t;
        const hw = (a.hw ?? 2) + ((b.hw ?? 2) - (a.hw ?? 2)) * t;
        if (Math.hypot(wx - cx, wz - cz) <= hw + 2.2) {
          return { wy: (a.wy ?? 0) + ((b.wy ?? 0) - (a.wy ?? 0)) * t, hw, kind: 'river' };
        }
      }
    }
    for (let pi = 0; pi < ponds.length; pi++) {
      const p = ponds[pi];
      const rx = (p?.rx ?? p?.radius ?? 0) + 1.8, rz = (p?.rz ?? p?.radius ?? 0) + 1.8;
      if (!(rx > 0) || !(rz > 0)) continue;
      const dx = wx - (p.wx ?? p.cx ?? 0), dz = wz - (p.wz ?? p.cz ?? 0);
      if ((dx / rx) ** 2 + (dz / rz) ** 2 <= 1) return { wy: p.wy ?? 0.2, hw: Math.min(rx, rz), kind: 'pond' };
    }
    return null;
  } : null;
  const wildlifeBaseOpts = {
    board,
    region,
    ox,
    oz,
    heightAt,
    inside,
    nearPad,
    streetEdge,
    inlandWaterAt: boardInlandWaterAt,
    urbanAt: (x, z) => fieldAt(town.urban, grid, x, z),
    waterfront,
    port,
    speciesIds: {
      deer: ANIMAL_TYPE.deer,
      rabbit: ANIMAL_TYPE.rabbit,
      pigeon: ANIMAL_TYPE.pigeon,
      gull: ANIMAL_TYPE.gull,
      camel: ANIMAL_TYPE.camel,
      parrot: ANIMAL_TYPE.parrot,
      pelican: ANIMAL_TYPE.pelican,
    },
  };
  let wildlife = buildWildlifeFromBoard(wildlifeBaseOpts);
  const mergeHerdPacks = (domestic, wl) => {
    const a = domestic?.length ?? 0;
    const b = wl?.groundSeeds?.length ?? 0;
    const c = wl?.birdSeeds?.length ?? 0;
    const total = a + b + c;
    if (!total) return null;
    const out = new Float32Array(total);
    if (a) out.set(domestic, 0);
    if (b) out.set(wl.groundSeeds, a);
    if (c) out.set(wl.birdSeeds, a + b);
    return out;
  };
  const indigenousOnlyBoard = Boolean(places[0]?.earthen || (port?.hasIndigenousSettlement && !port?.hasColonialPort));
  const rebuildHerds = (herdsByPlace = null, liveWildlife = null) => {
    const domestic = buildHerdsFromBoardPlaces({
      places, fields, uses, town, grid, ox, oz, heightAt, edgeOf, inside, nearPad, streetEdge, LAND, fieldAt, herdsByPlace, inlandWaterAt: boardInlandWaterAt, indigenousOnly: indigenousOnlyBoard,
    });
    if (liveWildlife !== null) {
      wildlife = buildWildlifeFromBoard({ ...wildlifeBaseOpts, wildlife: liveWildlife });
    }
    return mergeHerdPacks(domestic, wildlife);
  };
  const herds = rebuildHerds();
  built.herds = herds ? herds.length / 8 : 0;
  built.wildlife = wildlife.ecology.counts;

  /* ---- lone trees and copses of the model's open country, marshes and scrub outside dense woods ---- */
  const rawLone = board.loneTrees ?? [];
  const loneFloats = [];
  for (let k = 0; k + 3 < rawLone.length; k += 4) {
    const wx = ox + rawLone[k], wz = oz + rawLone[k + 1];
    if (!inside(wx, wz, 8) || heightAt(wx, wz) <= BOARD_DRY_M || fieldAt(town.inland, grid, wx, wz) < 4) continue;
    if (fieldAt(town.urban, grid, wx, wz) >= 0.45 || streetEdge(wx, wz, 4) < 3.5 || houseNear(wx, wz, 3.5)) continue;
    if (solids.some(wx, wz, 6, (o) => rectDist(o, wx, wz) < 4)) continue;
    if (nearWindmillClearing(wx, wz, 2.0)) continue;
    if (woodShareAt(wx, wz) >= 0.45) continue;
    loneFloats.push(wx, wz, rawLone[k + 2], rawLone[k + 3]);
  }
  const loneTrees = loneFloats.length ? new Float32Array(loneFloats) : null;
  built.loneTrees = loneFloats.length / 4;

  // What each typed thing is called: the model's own name of the building it stands for (a house by the head of its
  // household), or the name of the work or landmark of the record it is part of; null for whatever has none.
  const typedNames = new Array(typedTypes.length).fill(null);
  const { names: ownNames = null, name: ownName = null, keeper: ownKeeper = null } = board.buildings;
  if (ownNames) for (let i = 0; i < typedTypes.length; i++) {
    const k = typedRefs[i] ?? -1, own = k >= 0 ? ownName?.[k] ?? -1 : -1, keeper = k >= 0 ? ownKeeper?.[k] ?? -1 : -1;
    if (own >= 0) typedNames[i] = ownNames[own]; else if (keeper >= 0) typedNames[i] = `the house of ${ownNames[keeper]}`;
  }
  for (const work of workRecords) if (work?.name && work.types) for (let i = work.types[0]; i < work.types[1]; i++) typedNames[i] ??= work.name;
  for (const mark of landmarks) if (mark?.name && mark.piece >= 0) typedNames[mark.piece] = mark.name;

  // Each post of the seat's walls and each gun/deck of its works at the height its stone was last seated at
  // (including any bankside re-seating after river and pond carving above).
  for (const { posts } of circuits) for (const post of posts) post.y = typed[post.piece * CITY_TYPED_FLOATS + 1] + post.rise;
  for (const work of workRecords) {
    work.y = heightAt(work.x, work.z);
    for (const gun of work.guns ?? []) {
      if (gun.on >= 0 && Number.isFinite(gun.rise)) {
        gun.y = typed[gun.on * CITY_TYPED_FLOATS + 1] + gun.rise;
        if (gun.piece >= 0) typed[gun.piece * CITY_TYPED_FLOATS + 1] = gun.y;
      }
    }
    for (const deck of work.decks ?? []) {
      if (deck.piece >= 0 && Number.isFinite(deck.rise)) {
        deck.y = typed[deck.piece * CITY_TYPED_FLOATS + 1] + deck.rise;
      } else if (deck.kind === 'gate-portal') {
        deck.y = heightAt(deck.x, deck.z);
      }
    }
  }
  const blockCount = blocks.length / CITY_BLOCK_FLOATS;
  const plan = {
    blocks: new Float32Array(blocks), count: blockCount, houses, streets, places: squares, gates, churches, lots, paving, standing,
    typed: new Float32Array(typed), typedTypes: new Uint32Array(typedTypes), typedCount: typedTypes.length, typedBlocks: new Uint32Array(typedBlocks),
    typedSlopes: new Float32Array(typedSlopes),
    typedAttached: Uint8Array.from({ length: typedTypes.length }, (_, i) => attached.get(i) ?? 0),
    // The model's building each stands for (an index into the record's buildings, -1 none), and what it is called.
    typedRefs: Int32Array.from({ length: typedTypes.length }, (_, i) => typedRefs[i] ?? -1), typedNames,
    // The record's own tables of its buildings (shared, not copied), with its places' names, for what a typed one stands for.
    boardBuildings: { ...board.buildings, arches: board.arches, places: board.places.map((place) => place.name) },
    groundAt, treesAt: cityTreesAt,
    stats: {
      blocks: blockCount, typed: typedTypes.length, houses, streets: streets.length, churches: churches.length, gates: gates.length,
      lanes: streets.filter((s) => s.kind === 'lane' || s.kind === 'alley').length, squares: squares.length, places: places.length,
      furlongs: fields.length, people: board.people, day: board.day ?? 0, fronts, stalls, built, dropped,
      milliseconds: typeof performance === 'object' ? performance.now() - started : 0,
    },
  };
  const riverCut = (riverCuts.length || bankVerts.length)
    ? { cuts: riverCuts, bankVerts: new Float32Array(bankVerts), bankIndices: new Uint32Array(bankIndices) }
    : null;
  // Release remaining plain-JS build arrays so closures returned below (groundAt, treesAt, parcelAt, rebuildHerds) do not retain them.
  bankVerts.length = 0;
  bankIndices.length = 0;
  blocks.length = 0;
  typed.length = 0;
  typedTypes.length = 0;
  typedBlocks.length = 0;
  typedSlopes.length = 0;
  typedRefs.length = 0;
  return {
    plan, town, roads, parcelAt, places, seat, inlandWater, ponds, herds, rebuildHerds, wildlife: wildlife.ecology, loneTrees, bridges,
    chimneys, burningSites, forgeLights, constructionYards, windmillClearings,
    wallCurtains: builtWallSegments,
    riverCut,
    riverReaches,
    // Who mans the seat, by the model's own roll on the board's day: its port's posts are manned from it (js/crew.js).
    watch: seat.watch ? { ...seat.watch, place: seat.name, day: board.day ?? 0 } : null,
    // The forts, batteries and watchtowers the record names, as built: their lines, guns and gates (js/fort-plan.js portWorkBuildings).
    works: workRecords,
    // The seat's walls, as the posts its watch keeps (js/fort-plan.js portCircuitBuildings).
    circuits,
    // The quays, moles, slipways and careening sheds laid along the shore, as built: the port's berths, ways and footing.
    waterfront,
    // Town-square solid furniture (market crosses/Pelourinhos, stone wells, market stalls) for GPU body avoidance & player collision.
    furniture,
    // The landmarks its record pins, as stood.
    landmarks,
    // For the GPU, which stamps the country onto the ground's own colours: the furlong of every cell, each
    // furlong's use, and every way that runs across it.
    // Each furlong's figure too (world metres, x and z in turn), so that what grows in it ends where it ends
    // (js/meadow-crops.js), not at the index's cells.
    stamp: {
      size, index, uses, figures, roads, streets, squares, lots, town: urban, lanes: sanitizedLanesLocal, rivers: rivers.map((river) => river.points), bridges,
      origin: { x: ox, z: oz }, span: region.span,
    },
  };
}
