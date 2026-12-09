// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Pure, deterministic board-driven wildlife ecology spawner for Waterworld:
//   - Deer    : WOOD parcels at Castle & Commons ESTATE_SPECIES.deer density (0.5 head/ha)
//   - Rabbits : WILD / SCRUB / PASTURE parcels at scaled ESTATE_SPECIES.rabbit warren density (30 head/ha)
//   - Pigeons : Dovecote buildings (dedicated flocks) + civic belfries/granaries/keeps/plazas
//               at ESTATE_SPECIES.pigeon ecology (40 head/ha non-burnt)
//   - Gulls   : Coastal piers, quays, wharves, slipways, harbour basins, and anchored ships
//
// Reads baked boards (assets/boards/*.json) and optional live `board.wildlife` stocks without
// ever mutating board state or assets/board/game.js. Produces compact 8-float GPU seed arrays
// matching HERD_SEED_FLOATS for ground quadrupeds and WILDLIFE_BIRD_SEED_FLOATS for aerial flocks.

export const WILDLIFE_GROUND_SEED_FLOATS = 8;
export const WILDLIFE_BIRD_SEED_FLOATS = 8;

// Exact Castle & Commons opening ecology table (assets/board/game.js:15689, read-only mirror).
export const ESTATE_SPECIES = Object.freeze({
  deer: Object.freeze({ growth: 0.28, carcass: 0.5, density: 0.5 }),
  rabbit: Object.freeze({ growth: 2.0, carcass: 0.025, density: 30.0 }),
  pigeon: Object.freeze({ growth: 3.0, carcass: 0.012, density: 40.0 }),
});

// Castle & Commons furlong standing states (LS in assets/board/game.js / BOARD_STANDS in js/old-world-board.js).
export const WILDLIFE_FIELD_STATE = Object.freeze({
  WILD: 0,
  WOOD: 1,
  TILLED: 2,
  PASTURE: 3,
  SCRUB: 4,
  BURNT: 5,
});

// Local wildlife species indices (callers can remap via `speciesIds` when merging into ANIMAL_TYPE).
export const WILDLIFE_SPECIES = Object.freeze({
  deer: 0,
  rabbit: 1,
  pigeon: 2,
  gull: 3,
});

export const DEFAULT_WILDLIFE_BUDGETS = Object.freeze({
  maxDeer: 96,
  maxRabbits: 128,
  maxPigeons: 120,
  maxGulls: 96,
});

// Deterministic 32-bit mixing hash in [0, 1) (matches js/old-world-board.js boardHashUnit).
export function wildlifeHashUnit(a, b) {
  let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) + 0x7f4a7c15, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** Shoelace polygon area in square meters for flat `[x0, z0, x1, z1, ...]` vertices. */
export function polygonAreaM2(points) {
  if (!points || points.length < 6) return 0;
  const n = Math.floor(points.length / 2);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    sum += points[i * 2] * points[j * 2 + 1] - points[j * 2] * points[i * 2 + 1];
  }
  return Math.abs(sum) * 0.5;
}

/** Polygon bounding radius and centroid in board-local meters. */
function polygonMetrics(field) {
  const pts = field?.points;
  const cx = Number.isFinite(field?.x) ? field.x : 0;
  const cz = Number.isFinite(field?.z) ? field.z : 0;
  const areaM2 = Number.isFinite(field?.area) && field.area > 0 ? field.area : polygonAreaM2(pts);
  if (!pts || pts.length < 6) {
    const r = Math.sqrt(Math.max(16, areaM2) / Math.PI);
    return { cx, cz, areaM2, minR: r * 0.6, maxR: r, pts: null };
  }
  const n = Math.floor(pts.length / 2);
  let minEdge = Infinity;
  let maxVert = 0;
  for (let i = 0; i < n; i++) {
    const ax = pts[i * 2], az = pts[i * 2 + 1];
    const j = (i + 1) % n;
    const bx = pts[j * 2], bz = pts[j * 2 + 1];
    maxVert = Math.max(maxVert, Math.hypot(ax - cx, az - cz));
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    const t = l2 > 1e-6 ? Math.max(0, Math.min(1, ((cx - ax) * dx + (cz - az) * dz) / l2)) : 0;
    const d = Math.hypot(cx - (ax + dx * t), cz - (az + dz * t));
    if (d < minEdge) minEdge = d;
  }
  const minR = Number.isFinite(minEdge) && minEdge > 0 ? minEdge : Math.sqrt(Math.max(16, areaM2) / Math.PI) * 0.5;
  return { cx, cz, areaM2, minR, maxR: Math.max(minR, maxVert), pts };
}

/** Ray-casting point-in-polygon check on flat `[x0, z0, ...]` array. */
export function pointInPolygon(x, z, points) {
  if (!points || points.length < 6) return true;
  const n = Math.floor(points.length / 2);
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = points[i * 2], zi = points[i * 2 + 1];
    const xj = points[j * 2], zj = points[j * 2 + 1];
    if (((zi > z) !== (zj > z)) && (x < ((xj - xi) * (z - zi)) / ((zj - zi) || 1e-9) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Exact Castle & Commons habitat carrying capacity (`estateHabitat` in assets/board/game.js:15690).
 *   - deer   : WOOD fields -> ha * 0.5
 *   - rabbit : WILD | SCRUB | PASTURE fields -> ha * 30
 *   - pigeon : all non-BURNT fields -> ha * 40
 */
export function estateHabitatCapacity(field, speciesKey) {
  const spec = ESTATE_SPECIES[speciesKey];
  if (!spec || !field) return 0;
  const areaM2 = Number.isFinite(field.area) && field.area > 0 ? field.area : polygonAreaM2(field.points);
  const ha = Math.max(0, areaM2) / 1e4;
  if (!(ha > 0)) return 0;
  const st = field.state;
  if (speciesKey === 'deer') return st === WILDLIFE_FIELD_STATE.WOOD ? ha * spec.density : 0;
  if (speciesKey === 'rabbit') {
    return (st === WILDLIFE_FIELD_STATE.WILD || st === WILDLIFE_FIELD_STATE.SCRUB || st === WILDLIFE_FIELD_STATE.PASTURE)
      ? ha * spec.density
      : 0;
  }
  if (speciesKey === 'pigeon') return st !== WILDLIFE_FIELD_STATE.BURNT ? ha * spec.density : 0;
  return 0;
}

/** Resolves live or opening wildlife stock for one field (`estateEcologyPrepare` opens at `cap / 2`). */
function resolveFieldStock(field, fieldIndex, speciesKey, liveWildlife) {
  const cap = estateHabitatCapacity(field, speciesKey);
  if (!(cap > 0)) return 0;
  const fieldOverride = field?.wildlife?.stocks?.[speciesKey]
    ?? liveWildlife?.fields?.[fieldIndex]?.stocks?.[speciesKey]
    ?? liveWildlife?.fields?.[fieldIndex]?.[speciesKey];
  if (Number.isFinite(fieldOverride)) return Math.max(0, fieldOverride);
  return cap * 0.5;
}

/** Resolves optional global species override from `board.wildlife` (returns null if not explicitly set). */
function resolveAggregateStock(liveWildlife, speciesKey) {
  if (!liveWildlife || typeof liveWildlife !== 'object') return null;
  const v = liveWildlife.stocks?.[speciesKey] ?? liveWildlife[speciesKey];
  return Number.isFinite(v) ? Math.max(0, v) : null;
}

/** Extracts dovecote and civic pigeon roost anchors from `board.buildings`, `board.works.sites`, and `board.places`. */
export function extractBoardBirdAnchors({
  board,
  ox = 0,
  oz = 0,
  waterfront = null,
  port = null,
  ships = null,
  heightAt = null,
  inside = null,
} = {}) {
  const dovecotes = [];
  const civicRoosts = [];
  const harborAnchors = [];
  const inBounds = (x, z, pad = 20) => (typeof inside === 'function' ? inside(x, z, pad) : true);
  const groundY = (x, z, fallback = 2.0) => {
    if (typeof heightAt === 'function') {
      const y = heightAt(x, z);
      if (Number.isFinite(y)) return y;
    }
    return fallback;
  };

  const bld = board?.buildings;
  const arches = board?.arches ?? [];
  const stateOf = bld?.state ?? null;
  if (bld && bld.count > 0 && bld.stand && bld.kinds) {
    const { count, stand, kinds } = bld;
    for (let k = 0; k < count; k++) {
      if (stateOf && stateOf[k]) continue; // skip burnt/ruined buildings
      const arch = arches[kinds[k * 6 + 1]];
      if (!arch) continue;
      const wx = ox + stand[k * 6];
      const wz = oz + stand[k * 6 + 1];
      const h = Number.isFinite(stand[k * 6 + 5]) && stand[k * 6 + 5] > 0 ? stand[k * 6 + 5] : 6.0;
      if (!inBounds(wx, wz, 16)) continue;
      const placeIdx = kinds[k * 6] ?? 0;

      if (arch === 'dovecote') {
        dovecotes.push({
          kind: 'dovecote',
          buildingIndex: k,
          place: placeIdx,
          x: wx,
          z: wz,
          roofY: Math.max(1.0, groundY(wx, wz, 2.0)) + Math.max(6.8, h + 0.5),
          weight: 3.0,
        });
      } else if (arch === 'temple' || arch === 'granary' || arch === 'keep' || arch === 'grange' || arch === 'hall') {
        const w = arch === 'granary' ? 1.5 : arch === 'temple' ? 1.35 : arch === 'keep' ? 1.25 : 1.0;
        civicRoosts.push({
          kind: arch,
          buildingIndex: k,
          place: placeIdx,
          x: wx,
          z: wz,
          roofY: Math.max(1.0, groundY(wx, wz, 2.0)) + Math.max(5.5, h + 1.2),
          weight: w,
        });
      } else if (arch === 'wharf') {
        harborAnchors.push({
          kind: 'wharf',
          place: placeIdx,
          x: wx,
          z: wz,
          baseY: Math.max(0.0, groundY(wx, wz, 1.2)),
          radius: 34,
          weight: 2.0,
        });
      }
    }
  }

  // Also check `board.works.sites` for dovecote estate compounds (present on live or upgraded boards).
  for (let i = 0; i < (board?.works?.sites?.length ?? 0); i++) {
    const s = board.works.sites[i];
    if (!s || !/dovecote/i.test(String(s.title ?? s.kind ?? ''))) continue;
    const wx = ox + (s.x || 0);
    const wz = oz + (s.z || 0);
    if (!inBounds(wx, wz, 16)) continue;
    if (dovecotes.some((d) => Math.hypot(d.x - wx, d.z - wz) < 12)) continue;
    dovecotes.push({
      kind: 'dovecote',
      siteIndex: i,
      place: s.place ?? 0,
      x: wx,
      z: wz,
      roofY: Math.max(1.0, groundY(wx, wz, 2.0)) + 7.5,
      weight: 3.0,
    });
  }

  // Market squares & town plazas (classic urban rock-dove foraging/circling roosts).
  const places = board?.places ?? [];
  for (let pi = 0; pi < places.length; pi++) {
    const p = places[pi];
    if (!p) continue;
    for (const sq of p.squares ?? []) {
      const wx = ox + (sq.x ?? p.x ?? 0);
      const wz = oz + (sq.z ?? p.z ?? 0);
      if (!inBounds(wx, wz, 16)) continue;
      civicRoosts.push({
        kind: sq.kind === 'market' ? 'market_square' : 'square',
        place: pi,
        x: wx,
        z: wz,
        roofY: Math.max(1.0, groundY(wx, wz, 2.0)) + 6.5,
        weight: sq.kind === 'market' ? 1.6 : 1.0,
      });
    }
  }

  // Harbor seagull anchors: physical waterfront piers/quays/slipways first, then anchored ships, port dock, harbour places.
  if (Array.isArray(waterfront)) {
    for (const wf of waterfront) {
      if (!wf || !Number.isFinite(wf.x) || !Number.isFinite(wf.z)) continue;
      if (!inBounds(wf.x, wf.z, 12)) continue;
      const isPier = wf.kind === 'pier' || wf.kind === 'slipway';
      // Push anchor slightly seaward along the structure's waterward normal (-sin(yaw), -cos(yaw)) so gulls wheel over water & pierheads.
      const seaPush = isPier ? 14 : 18;
      const yaw = Number.isFinite(wf.yaw) ? wf.yaw : 0;
      const sx = wf.x - Math.sin(yaw) * seaPush;
      const sz = wf.z - Math.cos(yaw) * seaPush;
      harborAnchors.push({
        kind: wf.kind || 'quay',
        x: inBounds(sx, sz, 12) ? sx : wf.x,
        z: inBounds(sx, sz, 12) ? sz : wf.z,
        baseY: Math.max(0.0, Number.isFinite(wf.deck) ? wf.deck : 1.4),
        radius: isPier ? 36 : 44,
        weight: isPier ? 2.4 : 1.6,
      });
    }
  }

  if (Array.isArray(ships)) {
    for (const sh of ships) {
      if (!sh || !Number.isFinite(sh.x) || !Number.isFinite(sh.z)) continue;
      if (!inBounds(sh.x, sh.z, 12)) continue;
      harborAnchors.push({
        kind: 'ship',
        x: sh.x,
        z: sh.z,
        baseY: 0.0,
        radius: 38,
        weight: 1.5,
      });
    }
  }

  if (port?.dock && Number.isFinite(port.dock.x) && Number.isFinite(port.dock.z)) {
    harborAnchors.push({
      kind: 'port_dock',
      x: port.dock.x,
      z: port.dock.z,
      baseY: 0.5,
      radius: 42,
      weight: 2.2,
    });
  } else if (port?.center && Number.isFinite(port.center.x) && Number.isFinite(port.center.z)) {
    harborAnchors.push({
      kind: 'port_harbor',
      x: port.center.x,
      z: port.center.z,
      baseY: 0.5,
      radius: 48,
      weight: 1.8,
    });
  }

  for (let pi = 0; pi < places.length; pi++) {
    const p = places[pi];
    if (!p?.harbour) continue;
    const wx = ox + (p.x || 0);
    const wz = oz + (p.z || 0);
    if (!inBounds(wx, wz, 20)) continue;
    harborAnchors.push({
      kind: 'harbour_place',
      place: pi,
      x: wx,
      z: wz,
      baseY: Math.max(0.0, groundY(wx, wz, 0.5)),
      radius: 48,
      weight: pi === 0 ? 2.0 : 1.2,
    });
  }

  // Deduplicate densely clustered civic roosts and harbor anchors so flocks spread evenly across the coast & town.
  const clusterMerge = (items, minDist) => {
    const sorted = [...items].sort((a, b) => (b.weight - a.weight) || (a.place ?? 0) - (b.place ?? 0) || (a.x - b.x) || (a.z - b.z));
    const kept = [];
    for (const item of sorted) {
      if (kept.some((k) => Math.hypot(k.x - item.x, k.z - item.z) < minDist)) continue;
      kept.push(item);
    }
    return kept;
  };

  return {
    dovecotes,
    civicRoosts: clusterMerge(civicRoosts, 42),
    harborAnchors: clusterMerge(harborAnchors, 48),
  };
}

/**
 * Pure, deterministic board-driven wildlife spawner.
 *
 * Accepts a baked board JSON (`baked.board` or `{ board, region, port }`) plus optional terrain/
 * placement filters (`heightAt`, `inside`, `nearPad`, `streetEdge`, `inlandWaterAt`, `urbanAt`,
 * `waterfront`, `ships`, `wildlife`) and returns GPU-ready 8-float seed arrays + full ecology stats.
 */
export function buildWildlifeFromBoard(input) {
  const board = input?.board ?? input;
  if (!board || typeof board !== 'object') {
    throw new Error('buildWildlifeFromBoard requires a board object');
  }
  const region = input?.region ?? { x: 0, z: 0, span: board.span ?? 9000 };
  const ox = Number.isFinite(input?.ox) ? input.ox : (region?.x ?? 0);
  const oz = Number.isFinite(input?.oz) ? input.oz : (region?.z ?? 0);
  const halfSpan = (region?.span ?? board.span ?? 9000) * 0.5;
  const seedBase = (board.seed | 0) ^ 0x51a7c3d9;

  const heightAt = typeof input?.heightAt === 'function' ? input.heightAt : null;
  const inside = typeof input?.inside === 'function'
    ? input.inside
    : (x, z, pad = 20) => Math.abs(x - ox) <= halfSpan - pad && Math.abs(z - oz) <= halfSpan - pad;
  const nearPad = typeof input?.nearPad === 'function' ? input.nearPad : () => false;
  const streetEdge = typeof input?.streetEdge === 'function' ? input.streetEdge : () => 1e9;
  const inlandWaterAt = typeof input?.inlandWaterAt === 'function' ? input.inlandWaterAt : null;
  const urbanAt = typeof input?.urbanAt === 'function' ? input.urbanAt : () => 0;

  const budgets = { ...DEFAULT_WILDLIFE_BUDGETS, ...(input?.budgets ?? {}) };
  const speciesIds = {
    deer: input?.speciesIds?.deer ?? WILDLIFE_SPECIES.deer,
    rabbit: input?.speciesIds?.rabbit ?? WILDLIFE_SPECIES.rabbit,
    pigeon: input?.speciesIds?.pigeon ?? WILDLIFE_SPECIES.pigeon,
    gull: input?.speciesIds?.gull ?? WILDLIFE_SPECIES.gull,
  };
  const liveWildlife = input?.wildlife ?? board.wildlife ?? null;

  const isWet = (wx, wz) => {
    const wy = heightAt ? heightAt(wx, wz) : 4.0;
    if (!Number.isFinite(wy) || wy < 1.15) return true;
    if (inlandWaterAt) {
      const iw = inlandWaterAt(wx, wz);
      if (iw && (!Number.isFinite(iw.wy) || wy < iw.wy + 0.35)) return true;
    }
    return false;
  };
  const isClearGround = (wx, wz, minStreet = 2.5, maxUrban = 0.25) => {
    if (!inside(wx, wz, 22)) return false;
    if (isWet(wx, wz)) return false;
    if (urbanAt(wx, wz) > maxUrban) return false;
    if (nearPad(wx, wz)) return false;
    if (streetEdge(wx, wz, 4) < minStreet) return false;
    return true;
  };

  const fields = Array.isArray(board.fields) ? board.fields : [];
  const places = Array.isArray(board.places) ? board.places : [];
  const seatX = ox + (places[0]?.x ?? 0);
  const seatZ = oz + (places[0]?.z ?? 0);

  let woodHa = 0;
  let rabbitHabitatHa = 0;
  let pigeonHabitatHa = 0;
  let totalDeerStock = 0;
  let totalRabbitStock = 0;
  let totalPigeonStock = 0;

  const deerParcels = [];
  const rabbitParcels = [];

  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (!f) continue;
    const m = polygonMetrics(f);
    const ha = m.areaM2 / 1e4;
    if (!(ha > 0)) continue;
    const wx = ox + m.cx;
    const wz = oz + m.cz;
    const distSeat = Math.hypot(wx - seatX, wz - seatZ);

    const deerCap = estateHabitatCapacity(f, 'deer');
    if (deerCap > 0) {
      woodHa += ha;
      const stock = resolveFieldStock(f, i, 'deer', liveWildlife);
      totalDeerStock += stock;
      if (stock > 0 && inside(wx, wz, 28)) {
        deerParcels.push({ id: i, field: f, m, wx, wz, ha, stock, distSeat });
      }
    }

    const rabbitCap = estateHabitatCapacity(f, 'rabbit');
    if (rabbitCap > 0) {
      rabbitHabitatHa += ha;
      const stock = resolveFieldStock(f, i, 'rabbit', liveWildlife);
      totalRabbitStock += stock;
      if (stock > 0 && inside(wx, wz, 28)) {
        // Prefer SCRUB and PASTURE warrens slightly ahead of vast empty WILD backcountry.
        const priority = f.state === WILDLIFE_FIELD_STATE.SCRUB ? 0.45 : (f.state === WILDLIFE_FIELD_STATE.PASTURE ? 0.65 : 1.0);
        rabbitParcels.push({ id: i, field: f, m, wx, wz, ha, stock, distSeat, score: distSeat * priority });
      }
    }

    const pigeonCap = estateHabitatCapacity(f, 'pigeon');
    if (pigeonCap > 0) {
      pigeonHabitatHa += ha;
      totalPigeonStock += resolveFieldStock(f, i, 'pigeon', liveWildlife);
    }
  }

  // Apply optional aggregate overrides from live `board.wildlife`
  const aggDeer = resolveAggregateStock(liveWildlife, 'deer');
  const aggRabbit = resolveAggregateStock(liveWildlife, 'rabbit');
  const aggPigeon = resolveAggregateStock(liveWildlife, 'pigeon');
  const aggGull = resolveAggregateStock(liveWildlife, 'gull');
  if (aggDeer !== null) totalDeerStock = aggDeer;
  if (aggRabbit !== null) totalRabbitStock = aggRabbit;
  if (aggPigeon !== null) totalPigeonStock = aggPigeon;

  // Deterministic point picker inside a field's polygon (falls back to radial disk around centroid).
  const sampleFieldPoint = (parcel, salt, preferEdge = false) => {
    const { m, wx, wz } = parcel;
    const baseR = Math.max(4.0, Math.min(48.0, m.minR * (preferEdge ? 0.78 : 0.62)));
    for (let attempt = 0; attempt < 10; attempt++) {
      const a = wildlifeHashUnit(seedBase ^ salt, attempt * 17 + 3) * 2 * Math.PI;
      const u = wildlifeHashUnit(seedBase ^ salt, attempt * 17 + 7);
      const frac = preferEdge ? (0.45 + 0.50 * Math.sqrt(u)) : Math.sqrt(u);
      const lx = m.cx + Math.cos(a) * baseR * frac;
      const lz = m.cz + Math.sin(a) * baseR * frac;
      if (m.pts && !pointInPolygon(lx, lz, m.pts)) continue;
      const gx = ox + lx, gz = oz + lz;
      if (isClearGround(gx, gz)) return [gx, gz];
    }
    return isClearGround(wx, wz) ? [wx, wz] : null;
  };

  // ---- 1. DEER (WOOD fields, ESTATE_SPECIES.deer density = 0.5/ha) ----
  const deerFloats = [];
  const targetDeer = totalDeerStock > 0 && deerParcels.length > 0
    ? Math.min(budgets.maxDeer, Math.max(1, Math.round(totalDeerStock)))
    : 0;

  if (targetDeer > 0) {
    // Sort deterministically: balance woods near the coastal seat with larger deep-forest tracts.
    deerParcels.sort((a, b) => (a.distSeat - b.distSeat) || (b.ha - a.ha) || (a.id - b.id));
    const maxGroups = Math.min(deerParcels.length, Math.max(1, Math.ceil(targetDeer / 3)));
    // Spread across the parcel list (nearest half + evenly strided deep woods) so every forest has deer.
    const chosen = [];
    const nearCount = Math.min(deerParcels.length, Math.ceil(maxGroups * 0.65));
    for (let i = 0; i < nearCount; i++) chosen.push(deerParcels[i]);
    const remNeed = maxGroups - chosen.length;
    if (remNeed > 0 && deerParcels.length > nearCount) {
      const remPool = deerParcels.length - nearCount;
      for (let k = 0; k < remNeed; k++) {
        const idx = nearCount + Math.floor((k * remPool) / remNeed);
        chosen.push(deerParcels[idx]);
      }
    }
    const chosenStockSum = chosen.reduce((s, p) => s + Math.max(0.25, p.stock), 0) || 1;
    let remaining = targetDeer;
    for (let gi = 0; gi < chosen.length && remaining > 0; gi++) {
      const parcel = chosen[gi];
      const share = gi === chosen.length - 1
        ? remaining
        : Math.max(1, Math.min(remaining, Math.round((Math.max(0.25, parcel.stock) / chosenStockSum) * targetDeer)));
      const take = Math.min(remaining, Math.min(6, share));
      const groupCenter = sampleFieldPoint(parcel, parcel.id * 97 + 11, false);
      if (!groupCenter) continue;
      const [gx, gz] = groupCenter;
      const herdHeading = (parcel.field.heading || 0) + (wildlifeHashUnit(seedBase ^ parcel.id, 41) - 0.5) * 1.6;
      const spreadR = Math.max(4.5, Math.min(18.0, parcel.m.minR * 0.35));
      for (let mIdx = 0; mIdx < take && deerFloats.length < budgets.maxDeer * WILDLIFE_GROUND_SEED_FLOATS; mIdx++) {
        const hSeed = (parcel.id + 1) * 257 + mIdx * 31;
        const ang = wildlifeHashUnit(seedBase ^ hSeed, 3) * 2 * Math.PI;
        const rad = Math.sqrt(wildlifeHashUnit(seedBase ^ hSeed, 7)) * spreadR;
        const ax = gx + Math.cos(ang) * rad;
        const az = gz + Math.sin(ang) * rad;
        if (parcel.m.pts && !pointInPolygon(ax - ox, az - oz, parcel.m.pts)) continue;
        if (!isClearGround(ax, az, 3.0, 0.20)) continue;
        const roamR = Math.max(5.0, Math.min(16.0, parcel.m.minR * 0.28));
        const phase = wildlifeHashUnit(seedBase ^ hSeed, 13) * 2 * Math.PI;
        const coatSeed = wildlifeHashUnit(seedBase ^ hSeed, 19);
        // Lead stag (mIdx === 0) larger [0.98..1.14], companion stags/does [0.84..1.04]
        const scale = mIdx === 0
          ? 0.98 + wildlifeHashUnit(seedBase ^ hSeed, 23) * 0.16
          : 0.84 + wildlifeHashUnit(seedBase ^ hSeed, 23) * 0.20;
        deerFloats.push(ax, az, roamR, phase, coatSeed, scale, speciesIds.deer, herdHeading);
        remaining--;
      }
    }
  }

  // ---- 2. RABBITS (WILD / SCRUB / PASTURE fields, scaled ESTATE_SPECIES.rabbit display density) ----
  const rabbitFloats = [];
  // Ecological stock can reach 10^4..10^5 rabbits on a 9 km board; smooth sqrt display curve keeps warrens lively & GPU-lean.
  const targetRabbits = totalRabbitStock > 0 && rabbitParcels.length > 0
    ? Math.min(budgets.maxRabbits, Math.max(3, Math.round(Math.sqrt(totalRabbitStock) * 0.65)))
    : 0;

  if (targetRabbits > 0) {
    rabbitParcels.sort((a, b) => (a.score - b.score) || (a.id - b.id));
    const warrenCount = Math.min(rabbitParcels.length, Math.max(1, Math.ceil(targetRabbits / 4)));
    let remaining = targetRabbits;
    for (let wi = 0; wi < warrenCount && remaining > 0; wi++) {
      // Pick predominantly near settlement pastures/scrub + a few strided backcountry meadows.
      const pIdx = wi < Math.ceil(warrenCount * 0.75)
        ? wi
        : Math.min(rabbitParcels.length - 1, Math.floor((wi / warrenCount) * rabbitParcels.length));
      const parcel = rabbitParcels[pIdx];
      const center = sampleFieldPoint(parcel, parcel.id * 131 + 29, true);
      if (!center) continue;
      const [wx, wz] = center;
      const take = Math.min(remaining, 3 + Math.floor(wildlifeHashUnit(seedBase ^ parcel.id, 59) * 3));
      const heading = wildlifeHashUnit(seedBase ^ parcel.id, 61) * 2 * Math.PI;
      for (let mIdx = 0; mIdx < take && rabbitFloats.length < budgets.maxRabbits * WILDLIFE_GROUND_SEED_FLOATS; mIdx++) {
        const hSeed = (parcel.id + 1) * 389 + mIdx * 43;
        const ang = wildlifeHashUnit(seedBase ^ hSeed, 5) * 2 * Math.PI;
        const rad = 1.2 + Math.sqrt(wildlifeHashUnit(seedBase ^ hSeed, 11)) * 5.2;
        const ax = wx + Math.cos(ang) * rad;
        const az = wz + Math.sin(ang) * rad;
        if (parcel.m.pts && !pointInPolygon(ax - ox, az - oz, parcel.m.pts)) continue;
        if (!isClearGround(ax, az, 2.0, 0.30)) continue;
        const roamR = 2.2 + wildlifeHashUnit(seedBase ^ hSeed, 17) * 4.3;
        const phase = wildlifeHashUnit(seedBase ^ hSeed, 23) * 2 * Math.PI;
        const coatSeed = wildlifeHashUnit(seedBase ^ hSeed, 29);
        const scale = 0.85 + wildlifeHashUnit(seedBase ^ hSeed, 31) * 0.33;
        rabbitFloats.push(ax, az, roamR, phase, coatSeed, scale, speciesIds.rabbit, heading);
        remaining--;
      }
    }
  }

  // ---- 3. PIGEONS (Dovecote buildings + civic belfries/granaries/keeps/plazas) ----
  const anchors = extractBoardBirdAnchors({
    board,
    ox,
    oz,
    waterfront: input?.waterfront ?? null,
    port: input?.port ?? null,
    ships: input?.ships ?? null,
    heightAt,
    inside,
  });

  const pigeonFloats = [];
  const pigeonEnabled = totalPigeonStock > 0 || (aggPigeon === null && (anchors.dovecotes.length > 0 || anchors.civicRoosts.length > 0));
  if (pigeonEnabled && budgets.maxPigeons > 0) {
    const stockFactor = aggPigeon !== null ? Math.min(1.0, Math.sqrt(aggPigeon / 120)) : 1.0;
    const capPigeons = Math.min(budgets.maxPigeons, Math.max(aggPigeon === 0 ? 0 : 1, Math.round(budgets.maxPigeons * stockFactor)));

    // Emit dedicated roost flocks over every dovecote FIRST, then civic belfries/granaries/squares nearest the seat.
    const sortedCivic = [...anchors.civicRoosts].sort(
      (a, b) => (Math.hypot(a.x - seatX, a.z - seatZ) / Math.max(0.5, a.weight))
        - (Math.hypot(b.x - seatX, b.z - seatZ) / Math.max(0.5, b.weight))
        || (a.x - b.x) || (a.z - b.z),
    );
    const orderedRoosts = [...anchors.dovecotes, ...sortedCivic];
    for (let ri = 0; ri < orderedRoosts.length && pigeonFloats.length < capPigeons * WILDLIFE_BIRD_SEED_FLOATS; ri++) {
      const roost = orderedRoosts[ri];
      const isDovecote = roost.kind === 'dovecote';
      const flockN = isDovecote
        ? 10 + Math.floor(wildlifeHashUnit(seedBase ^ (ri * 73 + 1), 11) * 5)
        : 5 + Math.floor(wildlifeHashUnit(seedBase ^ (ri * 73 + 1), 13) * 4);
      const cwBit = wildlifeHashUnit(seedBase ^ (ri * 73 + 1), 17) < 0.5 ? 0 : 1;
      for (let m = 0; m < flockN && pigeonFloats.length < capPigeons * WILDLIFE_BIRD_SEED_FLOATS; m++) {
        const bSeed = (ri + 1) * 509 + m * 37;
        const orbitR = (isDovecote ? 7.5 : 10.0) + wildlifeHashUnit(seedBase ^ bSeed, 3) * (isDovecote ? 14.5 : 18.0);
        const phase = (m / flockN) * 2 * Math.PI + (wildlifeHashUnit(seedBase ^ bSeed, 7) - 0.5) * 0.45;
        const altAboveRoof = (isDovecote ? 1.8 : 3.0) + wildlifeHashUnit(seedBase ^ bSeed, 13) * (isDovecote ? 10.0 : 13.0);
        const baseAltY = roost.roofY + altAboveRoof;
        const scale = 0.88 + wildlifeHashUnit(seedBase ^ bSeed, 19) * 0.26;
        const tint = wildlifeHashUnit(seedBase ^ bSeed, 23) * 0.999;
        // behaviorSeed integer bits: bit 0 = CW/CCW orbit, bit 1 = tight dovecote roost circle (1) vs wider glide (0)
        const modeBits = (cwBit & 1) | (isDovecote ? 2 : 0);
        const behaviorSeed = modeBits + tint;
        pigeonFloats.push(roost.x, roost.z, orbitR, phase, baseAltY, scale, speciesIds.pigeon, behaviorSeed);
      }
    }
  }

  // ---- 4. HARBOR GULLS (Coastal piers, quays, wharves, ships, harbour basins) ----
  const gullFloats = [];
  const gullEnabled = aggGull === null ? anchors.harborAnchors.length > 0 : aggGull > 0;
  if (gullEnabled && budgets.maxGulls > 0 && anchors.harborAnchors.length > 0) {
    const capGulls = aggGull !== null
      ? Math.min(budgets.maxGulls, Math.max(1, Math.round(aggGull)))
      : budgets.maxGulls;
    const sortedHarbor = [...anchors.harborAnchors].sort(
      (a, b) => (Math.hypot(a.x - seatX, a.z - seatZ) / Math.max(0.5, a.weight))
        - (Math.hypot(b.x - seatX, b.z - seatZ) / Math.max(0.5, b.weight))
        || (a.x - b.x) || (a.z - b.z),
    );
    const perAnchor = Math.max(6, Math.min(14, Math.ceil(capGulls / Math.max(1, sortedHarbor.length))));
    for (let hi = 0; hi < sortedHarbor.length && gullFloats.length < capGulls * WILDLIFE_BIRD_SEED_FLOATS; hi++) {
      const ha = sortedHarbor[hi];
      const cwBit = wildlifeHashUnit(seedBase ^ (hi * 89 + 5), 19) < 0.5 ? 0 : 1;
      for (let m = 0; m < perAnchor && gullFloats.length < capGulls * WILDLIFE_BIRD_SEED_FLOATS; m++) {
        const gSeed = (hi + 1) * 617 + m * 41;
        const baseR = ha.radius || 38;
        const orbitR = Math.max(18.0, baseR * (0.55 + wildlifeHashUnit(seedBase ^ gSeed, 3) * 0.85));
        const phase = (m / perAnchor) * 2 * Math.PI + (wildlifeHashUnit(seedBase ^ gSeed, 7) - 0.5) * 0.65;
        const baseAltY = Math.max(0.0, ha.baseY || 0.0) + 7.5 + wildlifeHashUnit(seedBase ^ gSeed, 13) * 20.5;
        const scale = 0.88 + wildlifeHashUnit(seedBase ^ gSeed, 19) * 0.24;
        const tint = wildlifeHashUnit(seedBase ^ gSeed, 23) * 0.999;
        // bit 0 = CW/CCW thermal orbit, bit 2 = coastal soaring gull profile
        const behaviorSeed = ((cwBit & 1) | 4) + tint;
        gullFloats.push(ha.x, ha.z, orbitR, phase, baseAltY, scale, speciesIds.gull, behaviorSeed);
      }
    }
  }

  const deer = new Float32Array(deerFloats);
  const rabbits = new Float32Array(rabbitFloats);
  const pigeons = new Float32Array(pigeonFloats);
  const gulls = new Float32Array(gullFloats);

  const groundSeeds = new Float32Array(deer.length + rabbits.length);
  groundSeeds.set(deer, 0);
  groundSeeds.set(rabbits, deer.length);

  const birdSeeds = new Float32Array(pigeons.length + gulls.length);
  birdSeeds.set(pigeons, 0);
  birdSeeds.set(gulls, pigeons.length);

  return {
    groundSeeds,
    birdSeeds,
    deer,
    rabbits,
    pigeons,
    gulls,
    anchors,
    ecology: {
      woodHa: +woodHa.toFixed(2),
      rabbitHabitatHa: +rabbitHabitatHa.toFixed(2),
      pigeonHabitatHa: +pigeonHabitatHa.toFixed(2),
      stocks: {
        deer: +totalDeerStock.toFixed(2),
        rabbit: +totalRabbitStock.toFixed(2),
        pigeon: +totalPigeonStock.toFixed(2),
        ...(aggGull !== null ? { gull: +aggGull.toFixed(2) } : {}),
      },
      counts: {
        deer: deer.length / WILDLIFE_GROUND_SEED_FLOATS,
        rabbit: rabbits.length / WILDLIFE_GROUND_SEED_FLOATS,
        pigeon: pigeons.length / WILDLIFE_BIRD_SEED_FLOATS,
        gull: gulls.length / WILDLIFE_BIRD_SEED_FLOATS,
      },
    },
  };
}
