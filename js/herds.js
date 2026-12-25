// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// GPU pasture herds, 1550 mounted riders & road caravans manager: uploads static herd, caravan,
// and street-mount seeds once per coast/update, dispatches closed-form GPU pasture, caravan hitch,
// street-mount, stampede & casualty compute, and draws all 7 species (sheep, cattle, swine,
// Lusitano horses + sela à gineta tack, covered wain, coach, cargo ox-cart) through the one continuum
// (js/animal-continuum.js): the step stands each one's record and writes its joints, the one cut chooses its
// clusters, far body or splat and casts its shadow, and the herds' material shades whatever it chose.
import { requestOnce } from './gpu-program-cache.js';
import { ANIMAL_CONTINUUM_TYPES } from './animal-continuum.js';
import { requestAnimalContinuumAtlas, requestLivestockTextures, createAnimalScene } from './animal-scene.js';
import { requestContinuumPrograms, requestContinuumView } from './continuum-scene.js';
import { LAND_SHADOW_FORMAT } from './shadows.js';
import {
  ROUTE_STEP_M, WALKER_PROP_ATTACH, WALKER_WORDS, WALKER_WORK_CLIP, bridgeSurfaceAt, bridgeDeckYAt,
  detourPolylineAroundFurniture, detourPolylineAroundSolids, packRouteHalfWidthSlope, packWalkerWorkFlags,
  prepareFurnitureObstacles, unpackRouteHalfWidthSlope,
} from './town-streets.js';
import { continuumGroundView } from './continuum-ground.js';
import { MAX_MOUNT_POSES, worldBodiesForDevice } from './world-bodies.js';
import {
  HERD_AVOID_BEYOND_ROAM_M,
  HERD_AVOID_LEAST_M,
  HERD_CONTINUUM_MATERIAL_SPEC,
  HERD_FATE_FLOATS,
  HERD_MAX_SPECIES,
  HERD_MOUNT_AVOID_ASIDE_M,
  HERD_ROUTE_HEADER,
  HERD_SEED_FLOATS,
  HERD_SHOT_FLOATS,
  HERD_SHOT_LIMIT,
  HERD_SHOTS_WORDS,
  HERD_SPECIES,
  HERD_STAMPEDE_RADIUS_M,
  HERD_STAMPEDE_SECONDS,
  HERDS_STEP_WGSL,
} from './wgsl/herds.js';

export const MAX_HERDS = 2048;
export const CARAVAN_YOKE_AHEAD_M = 4.05;
export const PLOW_YOKE_AHEAD_M = 2.45;
export const STREET_MOUNT_FLAG = 16;
export const CARAVAN_POSE_FLAG = 32;

const ACTIVE_HERDS_BY_DEVICE = new WeakMap();
export function getLivestockHerdsForDevice(device) {
  return device ? ACTIVE_HERDS_BY_DEVICE.get(device) ?? null : null;
}

const CARAVAN_CART_GAP_M = 15, CARAVAN_YOKE_SPREAD_M = 0.62, CARAVAN_DROVE_MOST = 16;
const CARAVAN_DROVE_SPECIES = Object.freeze({ sheep: 0, cattle: 1, swine: 2, horses: 3 });
const CARAVAN_COACH_GOODS = new Set([
  'cloth', 'silk', 'spice', 'spices', 'silver', 'gold', 'jewels', 'luxury',
  'tools', 'books', 'glass', 'merchants', 'passenger', 'passengers', 'envoys',
]);
const CARAVAN_OX_CART_GOODS = new Set([
  'timber', 'wood', 'ore', 'iron', 'stone', 'wine', 'oil', 'pottery', 'char', 'hay',
]);
const CARAVAN_CARGO_TINT = Object.freeze({
  grain: 0, wheat: 0, flour: 0, wine: 1, oil: 1, wool: 2, ore: 3, iron: 3, stone: 3,
  salt: 4, cloth: 5, silk: 5, merchants: 5, passenger: 5, timber: 6, wood: 6, pottery: 6, hay: 7, char: 3,
});
const caravanHash = (a, b) => {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296;
};

export { bridgeSurfaceAt, bridgeDeckYAt };

let nextCacheObjId = 1;
const CACHE_OBJ_IDS = new WeakMap();
function cacheObjId(obj) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return 0;
  let id = CACHE_OBJ_IDS.get(obj);
  if (!id) {
    id = nextCacheObjId++;
    CACHE_OBJ_IDS.set(obj, id);
  }
  return id;
}

const BRIDGES_PREP_CACHE = new WeakMap();
const BRIDGE_CORRIDOR_BASE_EXTRA = 3.0;
const COARSE_WATER_PROBE_M = 8.0;

function prepareBridges(bridges) {
  if (!Array.isArray(bridges) || !bridges.length) return null;
  let prep = BRIDGES_PREP_CACHE.get(bridges);
  if (prep && prep.len === bridges.length) return prep;
  const items = [];
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let nearMinX = Infinity, nearMaxX = -Infinity, nearMinZ = Infinity, nearMaxZ = -Infinity;
  for (let i = 0; i < bridges.length; i++) {
    const b = bridges[i];
    if (!b) continue;
    const x = b.x || 0, z = b.z || 0;
    const rawUx = Number.isFinite(b.ux) ? b.ux : 0;
    const rawUz = Number.isFinite(b.uz) ? b.uz : 0;
    const uLen = Math.hypot(rawUx, rawUz);
    const ux = uLen > 1e-6 ? rawUx / uLen : 0;
    const uz = uLen > 1e-6 ? rawUz / uLen : 1;
    const length = b.length || 12;
    const halfLen = length * 0.5;
    const negRamp = b.ramps?.neg || null;
    const posRamp = b.ramps?.pos || null;
    const maxRampRun = Math.max(negRamp?.run || 0, posRamp?.run || 0, 2.0);
    const maxAlong = halfLen + maxRampRun + 1.8;
    const isStone = Boolean(b.isStone);
    const deckTopOff = isStone ? 0.10 : 0.06;
    const railInset = isStone ? 0.42 : 0.24;
    const deckHalfW = Math.max(0.85, (b.halfWidth || 1.6) - (isStone ? 0.05 : 0.08));
    const safeHalfW = Math.max(0.45, (b.halfWidth || 1.6) - railInset);
    const extX = Math.abs(ux) * maxAlong + Math.abs(uz) * (deckHalfW + BRIDGE_CORRIDOR_BASE_EXTRA);
    const extZ = Math.abs(uz) * maxAlong + Math.abs(ux) * (deckHalfW + BRIDGE_CORRIDOR_BASE_EXTRA);
    const nearReach = length * 0.65 + maxRampRun + 12;
    const collapseReach = Math.max(7, length * 0.48);
    const rec = {
      idx: i,
      b,
      x,
      z,
      ux,
      uz,
      halfLen,
      maxAlong,
      isStone,
      deckTopOff,
      deckHalfW,
      safeHalfW,
      hasDeckY: Number.isFinite(b.deckY),
      deckY: b.deckY,
      negRamp,
      posRamp,
      minX: x - extX,
      maxX: x + extX,
      minZ: z - extZ,
      maxZ: z + extZ,
      nearReach,
      collapseReachSq: collapseReach * collapseReach,
    };
    items.push(rec);
    if (rec.minX < minX) minX = rec.minX;
    if (rec.maxX > maxX) maxX = rec.maxX;
    if (rec.minZ < minZ) minZ = rec.minZ;
    if (rec.maxZ > maxZ) maxZ = rec.maxZ;
    if (x - nearReach < nearMinX) nearMinX = x - nearReach;
    if (x + nearReach > nearMaxX) nearMaxX = x + nearReach;
    if (z - nearReach < nearMinZ) nearMinZ = z - nearReach;
    if (z + nearReach > nearMaxZ) nearMaxZ = z + nearReach;
  }
  prep = {
    id: cacheObjId(bridges),
    len: bridges.length,
    items,
    minX,
    maxX,
    minZ,
    maxZ,
    nearMinX,
    nearMaxX,
    nearMinZ,
    nearMaxZ,
  };
  BRIDGES_PREP_CACHE.set(bridges, prep);
  return prep;
}

function bridgesCollapseState(prep) {
  if (!prep || !prep.items.length) return { sig: '', collapsed: null };
  let collapsed = null;
  let sig = '';
  for (let i = 0; i < prep.items.length; i++) {
    const pb = prep.items[i];
    if (pb.b.collapsed) {
      if (!collapsed) collapsed = [];
      collapsed.push(pb);
      sig += sig ? `,${pb.idx}` : `${pb.idx}`;
    }
  }
  return { sig, collapsed };
}

function segmentNearBridgePrepared(ax, az, bx, bz, prep) {
  if (!prep || !prep.items.length) return false;
  const minX = ax < bx ? ax : bx;
  const maxX = ax > bx ? ax : bx;
  const minZ = az < bz ? az : bz;
  const maxZ = az > bz ? az : bz;
  if (maxX < prep.nearMinX || minX > prep.nearMaxX || maxZ < prep.nearMinZ || minZ > prep.nearMaxZ) return false;
  const items = prep.items;
  for (let i = 0; i < items.length; i++) {
    const pb = items[i];
    const r = pb.nearReach;
    if (pb.x >= minX - r && pb.x <= maxX + r && pb.z >= minZ - r && pb.z <= maxZ + r) return true;
  }
  return false;
}

function pointOnCollapsedBridgePrepared(wx, wz, collapsed) {
  if (!collapsed) return false;
  for (let i = 0; i < collapsed.length; i++) {
    const pb = collapsed[i];
    const dx = wx - pb.x, dz = wz - pb.z;
    if (dx * dx + dz * dz <= pb.collapseReachSq) return true;
  }
  return false;
}

function bridgeAxis(b) {
  const ux = Number.isFinite(b?.ux) ? b.ux : 0;
  const uz = Number.isFinite(b?.uz) ? b.uz : 0;
  const len = Math.hypot(ux, uz);
  return len > 1e-6 ? [ux / len, uz / len] : [0, 1];
}

function evalPreparedBridgeDeckAt(pb, wx, wz, extraAcross = 0) {
  const dx = wx - pb.x, dz = wz - pb.z;
  const signedAlong = dx * pb.ux + dz * pb.uz;
  const along = Math.abs(signedAlong);
  if (along > pb.maxAlong) return null;
  const signedAcross = -dx * pb.uz + dz * pb.ux;
  const across = Math.abs(signedAcross);
  if (across > pb.deckHalfW + extraAcross) return null;
  let y = -Infinity;
  const endRamp = signedAlong >= 0 ? pb.posRamp : pb.negRamp;
  const s = along - pb.halfLen;
  if (along <= pb.halfLen) {
    y = (!pb.isStone && !endRamp && along > pb.halfLen - 1.05) ? (pb.deckY - 0.02) : (pb.deckY + pb.deckTopOff);
  }
  if (endRamp && s >= -0.35 && s <= endRamp.run + 0.65) {
    const tRamp = Math.max(0, Math.min(1.06, (s + 0.25) / Math.max(0.5, endRamp.run)));
    const rampY = pb.deckY + pb.deckTopOff - tRamp * endRamp.drop;
    if (rampY > y) y = rampY;
  } else if (!endRamp && s > 0 && s <= 1.6) {
    const sillY = pb.deckY + (pb.isStone ? 0.10 : -0.02) - 0.26 * (s / 1.6);
    if (sillY > y) y = sillY;
  }
  if (!(y > 0.25)) return null;
  return {
    y,
    bridge: pb.b,
    ux: pb.ux,
    uz: pb.uz,
    halfWidth: pb.safeHalfW,
    deckHalfWidth: pb.deckHalfW,
    signedAlong,
    signedAcross,
    across,
    onRamp: s > 0 && Boolean(endRamp),
  };
}

// Query bridge deck/ramp surface with a widened capture corridor (`extraAcross` m past deckHalfW) so road polylines
// slightly offset from bridge centerlines snap cleanly onto the bridge planks inside handrails instead of dropping
// into elevated riverbeds beneath the bridge beams.
function bridgeCorridorAt(wx, wz, prep, bridgeAt = null, extraAcross = 2.4) {
  if (prep?.items.length) {
    const extraPad = extraAcross > BRIDGE_CORRIDOR_BASE_EXTRA ? (extraAcross - BRIDGE_CORRIDOR_BASE_EXTRA) : 0;
    if (wx >= prep.minX - extraPad && wx <= prep.maxX + extraPad && wz >= prep.minZ - extraPad && wz <= prep.maxZ + extraPad) {
      let best = null, bestAcross = Infinity;
      const items = prep.items;
      for (let i = 0; i < items.length; i++) {
        const pb = items[i];
        if (pb.b.collapsed || !pb.hasDeckY) continue;
        if (wx < pb.minX - extraPad || wx > pb.maxX + extraPad || wz < pb.minZ - extraPad || wz > pb.maxZ + extraPad) continue;
        const hit = evalPreparedBridgeDeckAt(pb, wx, wz, extraAcross);
        if (hit && hit.across < bestAcross) {
          bestAcross = hit.across;
          best = hit;
        }
      }
      if (best) return best;
    }
  }
  const direct = typeof bridgeAt === 'function' ? bridgeAt(wx, wz) : null;
  if (direct && !direct.bridge?.collapsed && Number.isFinite(direct.y) && direct.y > 0.25) {
    if (direct.bridge) {
      const [ux, uz] = bridgeAxis(direct.bridge);
      const dx = wx - (direct.bridge.x || 0), dz = wz - (direct.bridge.z || 0);
      const signedAlong = dx * ux + dz * uz;
      const signedAcross = -dx * uz + dz * ux;
      return { ...direct, ux, uz, signedAlong, signedAcross, across: Math.abs(signedAcross) };
    }
    return direct;
  }
  return null;
}

// Snap a bridge point cleanly inside handrails (`marginFromRail` clear of handrail posts so wheels/oxen/horses fit).
function snapBridgePoint(wx, wz, br, marginFromRail = 0.95) {
  const b = br?.bridge;
  if (!b) return [wx, wz, 0];
  let ux = br.ux, uz = br.uz;
  if (!Number.isFinite(ux) || !Number.isFinite(uz)) {
    [ux, uz] = bridgeAxis(b);
  }
  const safeAcross = Math.max(0, (br.halfWidth ?? 1.2) - marginFromRail);
  const across = Math.abs(br.signedAcross ?? 0);
  if (across <= safeAcross) return [wx, wz, across];
  const clamped = safeAcross > 0 ? Math.sign(br.signedAcross || 1) * safeAcross : 0;
  return [b.x + ux * br.signedAlong - uz * clamped, b.z + uz * br.signedAlong + ux * clamped, Math.abs(clamped)];
}

function isOffBridgeWet(wx, wz, heightAt, inlandWaterAt) {
  const y0 = typeof heightAt === 'function' ? heightAt(wx, wz) : NaN;
  if (Number.isFinite(y0) && y0 < 0.25) return true;
  if (typeof inlandWaterAt === 'function') {
    const iw = inlandWaterAt(wx, wz);
    if (iw && Number.isFinite(iw.wy)) {
      if (!Number.isFinite(y0) || y0 < iw.wy - 0.15) return true;
      // Always block off-bridge points inside the carved river/canal/pond channel even if a coarse DEM smears higher.
      if (iw.kind === 'river' || iw.kind === 'canal' || iw.kind === 'pond') return true;
    }
  }
  return false;
}

const POINTS_FP_CACHE = new WeakMap();
function pointsGeometryHash(points) {
  const len = points?.length ?? 0;
  if (len < 4) return null;
  const p0 = points[0], p1 = points[1], pe0 = points[len - 2], pe1 = points[len - 1];
  const cached = POINTS_FP_CACHE.get(points);
  if (cached && cached.len === len && cached.p0 === p0 && cached.p1 === p1 && cached.pe0 === pe0 && cached.pe1 === pe1) {
    return cached;
  }
  let h1 = 2166136261 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  for (let i = 0; i < len; i++) {
    const v = points[i] * 1000;
    const q = (v + (v >= 0 ? 0.5 : -0.5)) | 0;
    h1 = Math.imul(h1 ^ q, 16777619);
    h2 = Math.imul(h2 ^ (q + Math.imul(i + 1, 0x27d4eb2d)), 0x85ebca6b);
  }
  h1 = (h1 ^ (h1 >>> 16)) >>> 0;
  h2 = (h2 ^ (h2 >>> 15)) >>> 0;
  const mid = (len >> 1) & ~1;
  const rec = { len, p0, p1, pe0, pe1, pm0: points[mid], pm1: points[mid + 1], h1, h2, sig: '' };
  if (typeof points === 'object') {
    POINTS_FP_CACHE.set(points, rec);
  }
  return rec;
}
function pointsGeometryFingerprint(points) {
  const rec = pointsGeometryHash(points);
  if (!rec) return '';
  if (!rec.sig) {
    rec.sig = `${rec.len}:${rec.h1.toString(36)}:${rec.h2.toString(36)}:${Math.round(rec.p0 * 100)},${Math.round(rec.p1 * 100)},${Math.round(rec.pm0 * 100)},${Math.round(rec.pm1 * 100)},${Math.round(rec.pe0 * 100)},${Math.round(rec.pe1 * 100)}`;
  }
  return rec.sig;
}

const SANITIZED_ROUTE_CACHE = new Map();
const SANITIZED_ROUTE_CACHE_MAX = 256;
let nextSanitizedRouteId = 1;

function getSanitizedCaravanRoute(points, origin, bridges, {
  heightAt = null,
  inlandWaterAt = null,
  bridgeAt = null,
  marginFromRail = 0.95,
  prep = null,
  collapseState = null,
  furniturePrep = null,
  furnitureMargin = 1.85,
  solids = null,
  solidsExtraMargin = 0,
  staggerSlot = 0,
} = {}) {
  const n = Math.floor((points?.length ?? 0) / 2);
  if (n < 2) return null;
  const effPrep = prep !== null ? prep : prepareBridges(bridges);
  const effCollapse = collapseState !== null ? collapseState : bridgesCollapseState(effPrep);
  const ptsFp = pointsGeometryFingerprint(points);
  const ox = origin?.x ?? 0, oz = origin?.z ?? 0;
  const fKey = furniturePrep ? `${furniturePrep.id}:${furniturePrep.len}:${Math.round(furnitureMargin * 100)}:${staggerSlot}` : '0';
  const sKey = typeof solids === 'function' ? `${solids.id ?? cacheObjId(solids)}:${Math.round(solidsExtraMargin * 100)}` : '0';
  const cacheKey = `${ptsFp}|${Math.round(ox * 100)},${Math.round(oz * 100)}|${Math.round(marginFromRail * 100)}|b${effPrep ? `${effPrep.id}:${effPrep.len}:${effCollapse.sig}` : '0'}|f${fKey}|s${sKey}|h${cacheObjId(heightAt)}|w${cacheObjId(inlandWaterAt)}|a${cacheObjId(bridgeAt)}`;
  if (SANITIZED_ROUTE_CACHE.has(cacheKey)) {
    const hit = SANITIZED_ROUTE_CACHE.get(cacheKey);
    // Refresh LRU order
    SANITIZED_ROUTE_CACHE.delete(cacheKey);
    SANITIZED_ROUTE_CACHE.set(cacheKey, hit);
    return hit;
  }
  const built = buildSanitizedCaravanRoute(points, origin, bridges, {
    heightAt,
    inlandWaterAt,
    bridgeAt,
    marginFromRail,
    prep: effPrep,
    collapseState: effCollapse,
    furniturePrep,
    furnitureMargin,
    solids,
    solidsExtraMargin,
    staggerSlot,
  });
  if (SANITIZED_ROUTE_CACHE.size >= SANITIZED_ROUTE_CACHE_MAX) {
    SANITIZED_ROUTE_CACHE.delete(SANITIZED_ROUTE_CACHE.keys().next().value);
  }
  SANITIZED_ROUTE_CACHE.set(cacheKey, built);
  return built;
}

// Sanitize a caravan polyline: subdivide finely near bridges and rivers, truncate at collapsed bridges, snap bridge
// waypoints cleanly onto the bridge centerline inside handrails, insert exact bridge entry/exit boundary samples
// (preventing 0 <-> deckY ramp sweeping beneath planks), detour cleanly around 3D city buildings/walls/bastions
// and market furniture, and reject unbridged off-bridge wet/elevated-river runs.
function buildSanitizedCaravanRoute(points, origin, bridges, {
  heightAt = null,
  inlandWaterAt = null,
  bridgeAt = null,
  marginFromRail = 0.95,
  prep = null,
  collapseState = null,
  furniturePrep = null,
  furnitureMargin = 1.85,
  solids = null,
  solidsExtraMargin = 0,
  staggerSlot = 0,
} = {}) {
  const effPrep = prep !== null ? prep : prepareBridges(bridges);
  const effCollapse = collapseState !== null ? collapseState : bridgesCollapseState(effPrep);
  const collapsedBridges = effCollapse.collapsed;
  const hasPreparedBridges = Boolean(effPrep?.items.length);
  const hasCustomBridgeAt = typeof bridgeAt === 'function';
  const hasBridges = hasPreparedBridges || hasCustomBridgeAt;
  const checkWater = typeof heightAt === 'function' || typeof inlandWaterAt === 'function';
  const n = Math.floor((points?.length ?? 0) / 2);
  if (n < 2) return null;

  // Each raw entry is [wx, wz, knownWet]: knownWet === -1 means evaluate bridge + water; 0/1 means dry/wet away from bridges.
  const raw = [];
  let prevEndWet = -1;
  const ox = origin?.x ?? 0, oz = origin?.z ?? 0;
  for (let k = 0; k < n; k++) {
    const x = ox + points[k * 2], z = oz + points[k * 2 + 1];
    if (collapsedBridges && pointOnCollapsedBridgePrepared(x, z, collapsedBridges)) break;
    if (raw.length) {
      const p = raw[raw.length - 1];
      const dx = x - p[0], dz = z - p[1];
      const step = Math.hypot(dx, dz);
      if (step < 0.05) continue;
      const nearBr = hasPreparedBridges ? segmentNearBridgePrepared(p[0], p[1], x, z, effPrep) : false;
      if (nearBr) {
        if (step > 1.5 * 1.15) {
          const steps = Math.ceil(step / 1.5);
          let truncated = false;
          for (let s = 1; s < steps; s++) {
            const u = s / steps;
            const ix = p[0] + dx * u;
            const iz = p[1] + dz * u;
            if (collapsedBridges && pointOnCollapsedBridgePrepared(ix, iz, collapsedBridges)) { truncated = true; break; }
            raw.push([ix, iz, -1]);
          }
          if (truncated) break;
        }
        prevEndWet = -1;
        raw.push([x, z, -1]);
        continue;
      }
      if (checkWater) {
        if (!hasPreparedBridges && hasCustomBridgeAt) {
          if (step > 4.0) {
            const steps = Math.ceil(step / 3.5);
            for (let s = 1; s < steps; s++) {
              const u = s / steps;
              raw.push([p[0] + dx * u, p[1] + dz * u, -1]);
            }
          }
          prevEndWet = -1;
          raw.push([x, z, -1]);
          continue;
        }
        // Away from all bridges: only probe dry countryside coarsely (8 m on long segments, endpoints on <= 10 m segments)
        // and only finely subdivide (3.5 m) sub-intervals that touch water!
        const startWet = prevEndWet >= 0 ? prevEndWet : (isOffBridgeWet(p[0], p[1], heightAt, inlandWaterAt) ? 1 : 0);
        if (p[2] < 0 && !hasBridges) p[2] = startWet;
        const endWet = isOffBridgeWet(x, z, heightAt, inlandWaterAt) ? 1 : 0;
        if (step <= 10.0) {
          if (startWet || endWet) {
            if (step > 3.5 * 1.15) {
              const steps = Math.ceil(step / 3.5);
              for (let s = 1; s < steps; s++) {
                const u = s / steps;
                const ix = p[0] + dx * u, iz = p[1] + dz * u;
                raw.push([ix, iz, isOffBridgeWet(ix, iz, heightAt, inlandWaterAt) ? 1 : 0]);
              }
            }
          }
        } else {
          const coarseSteps = Math.ceil(step / COARSE_WATER_PROBE_M);
          let segX0 = p[0], segZ0 = p[1], segW0 = startWet;
          for (let c = 1; c <= coarseSteps; c++) {
            const isLast = c === coarseSteps;
            const segX1 = isLast ? x : p[0] + dx * (c / coarseSteps);
            const segZ1 = isLast ? z : p[1] + dz * (c / coarseSteps);
            const segW1 = isLast ? endWet : (isOffBridgeWet(segX1, segZ1, heightAt, inlandWaterAt) ? 1 : 0);
            if (segW0 || segW1) {
              const subLen = step / coarseSteps;
              if (subLen > 3.5 * 1.15) {
                const fineSteps = Math.ceil(subLen / 3.5);
                for (let f = 1; f < fineSteps; f++) {
                  const fu = f / fineSteps;
                  const fx = segX0 + (segX1 - segX0) * fu;
                  const fz = segZ0 + (segZ1 - segZ0) * fu;
                  raw.push([fx, fz, isOffBridgeWet(fx, fz, heightAt, inlandWaterAt) ? 1 : 0]);
                }
              }
              if (!isLast) raw.push([segX1, segZ1, segW1]);
            }
            segX0 = segX1; segZ0 = segZ1; segW0 = segW1;
          }
        }
        prevEndWet = endWet;
        raw.push([x, z, endWet]);
        continue;
      }
    }
    prevEndWet = -1;
    raw.push([x, z, -1]);
  }
  if (raw.length < 2) return null;

  const evalPoint = (wx, wz, knownWet = -1) => {
    if (knownWet >= 0) {
      return { rx: wx, rz: wz, x: wx, z: wz, deckY: 0, onBridge: false, wet: knownWet === 1, halfWidth: 1.5, across: 0 };
    }
    const br = hasBridges ? bridgeCorridorAt(wx, wz, effPrep, bridgeAt) : null;
    if (br && Number.isFinite(br.y) && br.y > 0.25) {
      const [sx, sz, snappedAcross] = snapBridgePoint(wx, wz, br, marginFromRail);
      return { rx: wx, rz: wz, x: sx, z: sz, deckY: br.y, onBridge: true, wet: false, halfWidth: br.halfWidth ?? 1.2, across: snappedAcross };
    }
    const wet = checkWater ? isOffBridgeWet(wx, wz, heightAt, inlandWaterAt) : false;
    return { rx: wx, rz: wz, x: wx, z: wz, deckY: 0, onBridge: false, wet, halfWidth: 1.5, across: 0 };
  };

  // Evaluate points and insert exact (~5 cm) bridge entry/exit transition pairs wherever onBridge flips.
  const evaluated = [];
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i];
    const cur = evalPoint(r[0], r[1], r[2]);
    if (i > 0 && hasBridges) {
      const prev = evaluated[evaluated.length - 1];
      if (prev.onBridge !== cur.onBridge) {
        let lo = 0, hi = 1;
        let loEv = prev, hiEv = cur;
        for (let it = 0; it < 5; it++) {
          const mid = 0.5 * (lo + hi);
          const mx = prev.rx + (cur.rx - prev.rx) * mid;
          const mz = prev.rz + (cur.rz - prev.rz) * mid;
          const ev = evalPoint(mx, mz, -1);
          if (ev.onBridge === prev.onBridge) { lo = mid; loEv = ev; }
          else { hi = mid; hiEv = ev; }
        }
        if (lo > 0.04 && lo < 0.96) evaluated.push(loEv);
        if (hi > 0.04 && hi < 0.96 && Math.hypot(hiEv.x - loEv.x, hiEv.z - loEv.z) >= 0.02) evaluated.push(hiEv);
      }
    }
    evaluated.push(cur);
  }

  // Keep the longest contiguous dry/bridged run if off-bridge water points were encountered.
  let bestFrom = 0, bestTo = evaluated.length - 1;
  if (checkWater) {
    let run = 0;
    bestFrom = 0; bestTo = -1;
    for (let i = 0; i < evaluated.length; i++) {
      if (evaluated[i].wet) {
        run = i + 1;
      } else if (i - run > bestTo - bestFrom) {
        bestFrom = run;
        bestTo = i;
      }
    }
    if (bestTo - bestFrom < 1) return null;
  }

  let kept = evaluated.slice(bestFrom, bestTo + 1);
  const preserveBridge = hasBridges ? (wx, wz) => Boolean(bridgeCorridorAt(wx, wz, effPrep, bridgeAt)) : null;
  const wetCheck = checkWater
    ? (wx, wz) => {
        if (hasBridges && bridgeCorridorAt(wx, wz, effPrep, bridgeAt)) return false;
        return isOffBridgeWet(wx, wz, heightAt, inlandWaterAt);
      }
    : null;
  // Route road caravans/wagons/riders cleanly around 3D city buildings, bastions, churches, and wall curtains.
  if (typeof solids === 'function' && kept.length >= 2) {
    const rawXZ = kept.map((e) => [e.x, e.z]);
    const detouredXZ = detourPolylineAroundSolids(rawXZ, solids, {
      extraMargin: solidsExtraMargin,
      isWetOrBlocked: wetCheck,
      preservePoint: preserveBridge,
      trimTermini: true,
      exitTermini: false,
      minTrimRemainM: 12,
      cellM: 2.0,
      padM: 58,
      maxAStarSpans: 12,
    });
    if (detouredXZ && detouredXZ !== rawXZ && detouredXZ.length >= 2) {
      kept = detouredXZ.map(([wx, wz]) => evalPoint(wx, wz, hasBridges ? -1 : 0));
    }
  }
  // Route road caravans/riders smoothly clear of market crosses, wells, and market stalls, trimming termini
  // back to unobstructed open market staging edges instead of driving into the stone cross or stalls.
  if (furniturePrep && kept.length >= 2) {
    const rawXZ = kept.map((e) => [e.x, e.z]);
    const detouredXZ = detourPolylineAroundFurniture(rawXZ, furniturePrep, {
      margin: furnitureMargin,
      trimTermini: true,
      reanchorTermini: false,
      staggerSeed: (staggerSlot + 0.5) / 4,
      isWetOrBlocked: (wx, wz) => {
        if (typeof solids === 'function' && !preserveBridge?.(wx, wz) && solids(wx, wz, solidsExtraMargin)) return true;
        return wetCheck ? wetCheck(wx, wz) : false;
      },
      preservePoint: preserveBridge,
      minTrimRemainM: 12,
    });
    if (detouredXZ && detouredXZ !== rawXZ && detouredXZ.length >= 2) {
      kept = detouredXZ.map(([wx, wz]) => evalPoint(wx, wz, hasBridges ? -1 : 0));
    }
  }
  // Final hard guarantee: if any unbridgeable solid barrier remains on the road, keep the longest open dry stretch.
  if (typeof solids === 'function' && kept.length >= 2) {
    let anySolid = false;
    for (let i = 0; i < kept.length; i++) {
      if (!kept[i].onBridge && solids(kept[i].x, kept[i].z, solidsExtraMargin)) { anySolid = true; break; }
      if (i > 0 && !kept[i].onBridge && !kept[i - 1].onBridge) {
        const mx = 0.5 * (kept[i - 1].x + kept[i].x), mz = 0.5 * (kept[i - 1].z + kept[i].z);
        if (solids(mx, mz, solidsExtraMargin)) { anySolid = true; break; }
      }
    }
    if (anySolid) {
      let sFrom = 0, sTo = -1, sRun = 0;
      for (let i = 0; i < kept.length; i++) {
        let hit = !kept[i].onBridge && solids(kept[i].x, kept[i].z, solidsExtraMargin);
        if (!hit && i > sRun && !kept[i].onBridge && !kept[i - 1].onBridge) {
          const mx = 0.5 * (kept[i - 1].x + kept[i].x), mz = 0.5 * (kept[i - 1].z + kept[i].z);
          if (solids(mx, mz, solidsExtraMargin)) hit = true;
        }
        if (hit) sRun = i + 1;
        else if (i - sRun > sTo - sFrom) { sFrom = sRun; sTo = i; }
      }
      if (sTo - sFrom < 1) return null;
      kept = kept.slice(sFrom, sTo + 1);
    }
  }

  const pts = [];
  let along = 0;
  for (let i = 0; i < kept.length; i++) {
    const e = kept[i];
    if (pts.length) {
      const p = pts[pts.length - 1];
      const step = Math.hypot(e.x - p.x, e.z - p.z);
      if (step < 0.02) {
        // Keep elevated deckY if coinciding at a snapped bridge threshold.
        if (e.deckY > p.deckY) { p.deckY = e.deckY; p.onBridge = e.onBridge; p.halfWidth = e.halfWidth; p.across = e.across; }
        continue;
      }
      along += step;
    }
    pts.push({ x: e.x, z: e.z, along, deckY: e.deckY, onBridge: e.onBridge, halfWidth: e.halfWidth, across: e.across });
  }
  if (pts.length < 2 || along < 1) return null;
  const packedPts = new Float32Array(pts.length * 4);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], o = i * 4;
    packedPts[o] = p.x;
    packedPts[o + 1] = p.z;
    packedPts[o + 2] = p.along;
    packedPts[o + 3] = p.deckY;
  }
  return { id: nextSanitizedRouteId++, pts, totalLen: along, packedPts, anchorHeightFn: undefined, anchorSamples: null };
}

const CARAVAN_FIRST_NAMES = Object.freeze([
  'Afonso', 'Diogo', 'Fernão', 'Gaspar', 'Gonçalo', 'Henrique', 'João', 'Lourenço',
  'Manuel', 'Martim', 'Nuno', 'Pedro', 'Rui', 'Simão', 'Tomé', 'Vasco',
]);
const CARAVAN_SURNAMES = Object.freeze([
  'Alves', 'Borges', 'Cardoso', 'Dias', 'Esteves', 'Ferreira', 'Gomes', 'Lopes',
  'Martins', 'Mendes', 'Nunes', 'Pereira', 'Pires', 'Ribeiro', 'Rodrigues', 'Sousa',
]);

const CARAVAN_NAMES_BY_CULTURE = Object.freeze({
  spanish: Object.freeze({
    first: ['Alonso', 'Andrés', 'Bartolomé', 'Diego', 'Esteban', 'Francisco', 'Gaspar', 'Gonzalo', 'Juan', 'Lorenzo', 'Martín', 'Mateo', 'Miguel', 'Pedro', 'Rodrigo', 'Sebastián'],
    surname: ['Aguilar', 'Álvarez', 'Castillo', 'Delgado', 'Díaz', 'Fernández', 'García', 'Gómez', 'Hernández', 'López', 'Martín', 'Morales', 'Navarro', 'Pérez', 'Ruiz', 'Sánchez'],
  }),
  english: Object.freeze({
    first: ['Arthur', 'Edward', 'Francis', 'George', 'Henry', 'Hugh', 'James', 'John', 'Nicholas', 'Peter', 'Richard', 'Robert', 'Roger', 'Thomas', 'Walter', 'William'],
    surname: ['Baker', 'Carter', 'Clarke', 'Cooper', 'Fletcher', 'Green', 'Harris', 'Miller', 'Parker', 'Smith', 'Taylor', 'Turner', 'Walker', 'Wright'],
  }),
  dutch: Object.freeze({
    first: ['Adriaen', 'Barent', 'Claes', 'Cornelis', 'Dirck', 'Gerrit', 'Hendrick', 'Jacob', 'Jan', 'Pieter', 'Willem'],
    surname: ['Bakker', 'Brouwer', 'de Vries', 'Jansen', 'Koster', 'Kuiper', 'Mulder', 'Smit', 'van Dijk', 'Visser'],
  }),
  french: Object.freeze({
    first: ['Antoine', 'Charles', 'Étienne', 'François', 'Guillaume', 'Henri', 'Jacques', 'Jean', 'Louis', 'Nicolas', 'Pierre', 'René'],
    surname: ['Bernard', 'Blanc', 'Chevalier', 'Dubois', 'Dupont', 'Fournier', 'Girard', 'Laurent', 'Lefèvre', 'Mercier', 'Moreau', 'Roux'],
  }),
  italian: Object.freeze({
    first: ['Andrea', 'Antonio', 'Bartolomeo', 'Domenico', 'Francesco', 'Giacomo', 'Giovanni', 'Lorenzo', 'Marco', 'Matteo', 'Niccolò', 'Pietro'],
    surname: ['Bianchi', 'Conti', 'Contarini', 'De Luca', 'Esposito', 'Ferrari', 'Lombardi', 'Marino', 'Moretti', 'Ricci', 'Romano', 'Rossi'],
  }),
});

function caravanNamePoolFor(cultureHint) {
  const k = String(cultureHint ?? '').toLowerCase();
  if (/sevill|cadiz|sanlucar|huelva|palos|coruna|las-palmas|tenerife|santo-domingo|havana|habana|san-juan|cartagena|veracruz|campeche|santa-marta|cumana|coro|panama|acapulco|trujillo|callao|manila|iberian|castil|spain|spanish/.test(k)) return CARAVAN_NAMES_BY_CULTURE.spanish;
  if (/jamestown|plymouth|boston|philadelphia|charleston|bridgetown|port-royal|nassau|anglo|england|english/.test(k)) return CARAVAN_NAMES_BY_CULTURE.english;
  if (/new-amsterdam|curacao|batavia|cape-town|antwerp|amsterdam|dutch|nether/.test(k)) return CARAVAN_NAMES_BY_CULTURE.dutch;
  if (/quebec|tortuga|martinique|cap-francois|french|france/.test(k)) return CARAVAN_NAMES_BY_CULTURE.french;
  if (/venice|venezia|genoa|genova|naples|napoli|palermo|ragusa|italian|italy/.test(k)) return CARAVAN_NAMES_BY_CULTURE.italian;
  return { first: CARAVAN_FIRST_NAMES, surname: CARAVAN_SURNAMES };
}

function caravanPersonName(key, salt, cultureHint = '') {
  const pool = caravanNamePoolFor(cultureHint);
  const fIdx = Math.floor(caravanHash(key, salt * 13 + 3) * pool.first.length) % pool.first.length;
  const sIdx = Math.floor(caravanHash(key, salt * 13 + 7) * pool.surname.length) % pool.surname.length;
  return { name: pool.first[fIdx], surname: pool.surname[sIdx] };
}

function caravanKeyHash(keyStr) {
  const s = String(keyStr ?? 'road');
  let h = 7;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return h;
}

// Compact 2-point valid route anchors (`count = 2 >= 2` for `TOWNSFOLK_WALK`) for `CARAVAN_POSE_FLAG` walkers
// whose live poses come 100% from `worldBodies[WB_MOUNT_POSE_BASE + walkerIdx]` in `HERDS_STEP_WGSL`.
// Cached per `(sanitized, heightAt)` so `caravanPeopleWaySeeds` performs at most 2 ground queries per unique road.
function getCaravanAnchorSamples(sanitized, heightAt = null, defaultHalfWidth = 0.65) {
  const hKey = typeof heightAt === 'function' ? heightAt : null;
  if (sanitized.anchorSamples && sanitized.anchorHeightFn === hKey) {
    return sanitized.anchorSamples;
  }
  const { pts } = sanitized;
  const p0 = pts[0];
  let p1 = pts[pts.length - 1];
  if (pts.length > 2 && Math.hypot(p1.x - p0.x, p1.z - p0.z) < 0.1) {
    p1 = pts[pts.length >> 1];
  }
  const groundFn = hKey || (() => 2.0);
  const out = new Float32Array(8);
  const anchors = [p0, p1];
  for (let i = 0; i < 2; i++) {
    const p = anchors[i];
    const gy = groundFn(p.x, p.z);
    const onDeck = p.deckY > 0.25 && p.deckY >= gy - 0.12;
    const y = onDeck ? Math.max(gy, p.deckY) : gy;
    const hw = onDeck
      ? Math.max(0.28, Math.min(1.8, (p.halfWidth ?? 1.2) - (p.across ?? 0) - 0.18))
      : defaultHalfWidth;
    const o = i * 4;
    out[o] = p.x;
    out[o + 1] = y;
    out[o + 2] = p.z;
    out[o + 3] = packRouteHalfWidthSlope(hw, 0, onDeck);
  }
  sanitized.anchorHeightFn = hKey;
  sanitized.anchorSamples = out;
  return out;
}

function resampleCaravanWaySamples(sanitized, { heightAt = null, defaultHalfWidth = 0.65 } = {}) {
  const { pts, totalLen } = sanitized;
  const count = Math.floor(totalLen / ROUTE_STEP_M) + 1;
  if (count < 2) return null;
  const groundFn = typeof heightAt === 'function' ? heightAt : () => 2.0;
  const samples = [];
  let segIdx = 0;
  for (let s = 0; s < count; s++) {
    const d = Math.min(totalLen, s * ROUTE_STEP_M);
    while (segIdx + 1 < pts.length - 1 && d > pts[segIdx + 1].along) segIdx++;
    const a = pts[segIdx], b = pts[segIdx + 1];
    const span = Math.max(1e-4, b.along - a.along);
    const t = Math.max(0, Math.min(1, (d - a.along) / span));
    const x = a.x + (b.x - a.x) * t;
    const z = a.z + (b.z - a.z) * t;
    const aOn = a.deckY > 0.25, bOn = b.deckY > 0.25;
    let deckY = 0;
    if (aOn && bOn) deckY = a.deckY + (b.deckY - a.deckY) * t;
    else if (aOn) deckY = t < 0.5 ? a.deckY : 0;
    else if (bOn) deckY = t >= 0.5 ? b.deckY : 0;
    const gy = groundFn(x, z);
    const onDeck = deckY > 0.25 && deckY >= gy - 0.12;
    const y = onDeck ? Math.max(gy, deckY) : gy;
    let hw = defaultHalfWidth;
    let slope = 0;
    if (onDeck) {
      const refBr = t < 0.5 ? (aOn ? a : b) : (bOn ? b : a);
      hw = Math.max(0.28, Math.min(1.8, (refBr.halfWidth ?? 1.2) - (refBr.across ?? 0) - 0.18));
    } else if (typeof heightAt === 'function') {
      const dx = b.x - a.x, dz = b.z - a.z, dl = Math.hypot(dx, dz) || 1;
      const rx = dz / dl, rz = -dx / dl;
      const yPos = groundFn(x + rx * hw, z + rz * hw);
      const yNeg = groundFn(x - rx * hw, z - rz * hw);
      if (Number.isFinite(yPos) && Number.isFinite(yNeg) && yPos > 0.15 && yNeg > 0.15) {
        slope = (yPos - yNeg) / (2 * hw);
      }
    }
    samples.push(x, y, z, packRouteHalfWidthSlope(hw, slope, onDeck));
  }
  return { samples, count, lengthM: (count - 1) * ROUTE_STEP_M };
}

function chooseRoadVehicleArchetype(good, key, cartIndex) {
  const roll = caravanHash(key, cartIndex * 17 + 5);
  if ((CARAVAN_COACH_GOODS.has(good) && roll < 0.88) || (!CARAVAN_OX_CART_GOODS.has(good) && roll < 0.36)) {
    return { vehicleSpecies: 5, draftSpecies: 3 }; // 4-wheel passenger/merchant coach (`coche`) + 2 harnessed horses
  }
  if (CARAVAN_OX_CART_GOODS.has(good) ? roll < 0.52 : roll < 0.62) {
    return { vehicleSpecies: 6, draftSpecies: 1 }; // 2-wheel heavy cargo ox-cart (`carro de bois`) + 2 yoked oxen
  }
  return { vehicleSpecies: 4, draftSpecies: 1 };   // 4-wheel covered freight wain (`carreta`) + 2 yoked oxen
}

// Travelling seeds and route buffer for the country model's road caravans & mounted envoys (`BOARD_MODEL.caravans`).
// Genuine droves (`qty >= 6 && !c.carts`) walk loose as herds of 6–16 head; mounted entries (`c.mode === 'rider'` or
// `c.mounted === true`) spawn saddled Lusitano horses (`species = 3`, `traits.x = 10 + coatSeed`); every other road
// consignment spawns a physical 1550 vehicle (`species = 4` wain, `5` coach, or `6` ox-cart) atomically coupled to
// its paired draft beasts (`species = 1` oxen or `species = 3` horses) via shared `behind` progress.
// Backward-compatible optional 4th arg `{ heightAt, inlandWaterAt, bridgeAt }` (or 3rd arg object `{ bridges, ... }`)
// snaps bridge crossings onto bridge centerlines inside handrails and rejects unbridged elevated-river segments.
export function caravanHerdSeeds(list, origin, bridges = null, options = null) {
  let brList = bridges;
  let opts = options;
  if (bridges && !Array.isArray(bridges) && typeof bridges === 'object') {
    opts = bridges;
    brList = bridges.bridges ?? null;
  }
  const heightAt = typeof opts?.heightAt === 'function' ? opts.heightAt : null;
  const inlandWaterAt = typeof opts?.inlandWaterAt === 'function' ? opts.inlandWaterAt : null;
  const bridgeAt = typeof opts?.bridgeAt === 'function' ? opts.bridgeAt : null;
  const furniturePrep = prepareFurnitureObstacles(opts?.furniture ?? null);
  const solids = typeof opts?.solids === 'function' ? opts.solids : null;
  const prep = prepareBridges(brList);
  const collapseState = bridgesCollapseState(prep);

  const emittedRoutes = [];
  const routeHeaderByKey = new Map();
  let routeFloats = 0;
  const seeds = [], linkSlots = new Map();
  const items = list ?? [];
  for (let ci = 0; ci < items.length; ci++) {
    const c = items[ci];
    const isRider = c?.mode === 'rider' || c?.mounted === true;
    const isPlow = c?.mode === 'plow';
    if ((c?.mode !== 'cart' && !isRider && !isPlow) || !(c.points?.length >= 4) || !(c.arrive > c.depart)) continue;
    const key = caravanKeyHash(c.key ?? 'road');
    const staggerSlot = Math.abs(key) & 3;
    const sanitized = getSanitizedCaravanRoute(c.points, origin, brList, {
      heightAt,
      inlandWaterAt,
      bridgeAt,
      marginFromRail: isRider ? 0.55 : 1.05,
      prep,
      collapseState,
      furniturePrep,
      furnitureMargin: isRider ? 1.15 : 1.95,
      solids,
      solidsExtraMargin: isRider ? 0.15 : 0.45,
      staggerSlot,
    });
    if (!sanitized) continue;
    const headerKey = `${sanitized.id}|${c.depart}|${c.arrive}`;
    let header = routeHeaderByKey.get(headerKey);
    if (header === undefined) {
      header = routeFloats / 4;
      routeHeaderByKey.set(headerKey, header);
      emittedRoutes.push({ depart: c.depart, arrive: c.arrive, sanitized });
      routeFloats += 4 + sanitized.packedPts.length;
    }
    const baseLinkKey = `${c.key ?? 'road'}@${ci}`;
    const rawPhase = Number(c.phaseOffset);
    const phaseOffset = Number.isFinite(rawPhase) ? (((rawPhase % 1) + 1) % 1) : 0;
    const roamSentinel = -1 - phaseOffset * 0.9999;

    if (isRider) {
      const riderCount = Math.max(1, Math.min(8, Math.round(c.riders || c.qty || 1)));
      for (let k = 0; k < riderCount; k++) {
        const behind = k * 4.2 + caravanHash(key, k + 7) * 0.6;
        const coatSeed = 0.02 + caravanHash(key, k + 41) * 0.96;
        const scale = 0.98 + caravanHash(key, k + 53) * 0.06;
        const lateral = riderCount > 1 ? ((k % 2 === 0 ? -1 : 1) * 0.62) : 0;
        linkSlots.set(`${baseLinkKey}:r${k}`, seeds.length / HERD_SEED_FLOATS);
        seeds.push(header, behind, roamSentinel, caravanHash(key, k + 17), 10 + coatSeed, scale, 3, lateral);
      }
      continue;
    }

    const drove = CARAVAN_DROVE_SPECIES[c.good];
    const isGenuineDrove = drove !== undefined && (c.drove === true || (c.drove !== false && (c.qty ?? 0) >= 6 && !c.carts));
    if (isGenuineDrove) {
      const head = Math.max(6, Math.min(CARAVAN_DROVE_MOST, Math.round(c.qty || 6)));
      const droveSpread = solids ? 2.4 : 4.2;
      for (let k = 0; k < head; k++) {
        const u = caravanHash(key, k * 3 + 1), w = caravanHash(key, k * 3 + 2);
        if (k === 0) linkSlots.set(`${baseLinkKey}:d0`, seeds.length / HERD_SEED_FLOATS);
        seeds.push(header, 1.2 + k * 1.5 + u * 1.2, roamSentinel, caravanHash(key, k * 3 + 3), 1 + w, 0.9 + u * 0.2, drove, (w - 0.5) * droveSpread);
      }
      continue;
    }

    const tint = ((CARAVAN_CARGO_TINT[c.good] ?? Math.floor(caravanHash(key, 99) * 8)) + 0.5) / 8;
    const vehicleCount = Math.max(1, c.carts | 0);
    for (let k = 0; k < vehicleCount; k++) {
      const { vehicleSpecies, draftSpecies } = isPlow
        ? { vehicleSpecies: 14, draftSpecies: 1 }
        : chooseRoadVehicleArchetype(String(c.good ?? ''), key, k);
      const behind = k * CARAVAN_CART_GAP_M + caravanHash(key, k) * 3;
      // Vehicle seed and both paired draft beasts share identical `behind` (`anchor.y`) so `HERDS_STEP_WGSL`
      // advances and culls the entire hitch atomically (`yokeRolled = anchorRolled + CARAVAN_YOKE_AHEAD_M`).
      linkSlots.set(`${baseLinkKey}:v${k}`, seeds.length / HERD_SEED_FLOATS);
      seeds.push(header, behind, roamSentinel, caravanHash(key, k + 40), tint, 1, vehicleSpecies, 0);
      for (const side of [-1, 1]) {
        seeds.push(
          header,
          behind,
          roamSentinel,
          caravanHash(key, k * 2 + (side > 0 ? 61 : 60)),
          caravanHash(key, k + 80 + (side > 0 ? 1 : 0)) * 0.98,
          0.96,
          draftSpecies,
          side * CARAVAN_YOKE_SPREAD_M,
        );
      }
    }
  }
  const routes = new Float32Array(routeFloats || 4);
  if (!routeFloats) {
    routes[1] = 1;
  } else {
    let off = 0;
    for (let i = 0; i < emittedRoutes.length; i++) {
      const { depart, arrive, sanitized } = emittedRoutes[i];
      routes[off] = depart;
      routes[off + 1] = arrive;
      routes[off + 2] = sanitized.pts.length;
      routes[off + 3] = sanitized.totalLen;
      routes.set(sanitized.packedPts, off + 4);
      off += 4 + sanitized.packedPts.length;
    }
  }
  return { routes, seeds: new Float32Array(seeds), header: HERD_ROUTE_HEADER, linkSlots };
}

// Build boustrophedon ox-plow teams (`mode: 'plow'`, species 14 sculpted PBR wooden plow + 2 yoked oxen + behind-handles
// plowman walker) inside tilled fallow & arable corn furlong polygons (`port.country.stamp.figures`), strictly dry and
// inset from stone walls & hedges. Emits zero teams on pre-contact Indigenous settlements.
export function buildOxPlowCaravans(port, { origin = null, indigenous = false, heightAt = null, inlandWaterAt = null, maxTeams = 6 } = {}) {
  const stamp = port?.country?.board ?? port?._resolvedCountry?.board ?? port?.country?.stamp ?? null;
  if (indigenous || !stamp?.figures?.length || !stamp?.uses?.length) return [];
  const { figures, uses, origin: stampOrigin } = stamp;
  const ox = origin?.x ?? stampOrigin?.x ?? 0;
  const oz = origin?.z ?? stampOrigin?.z ?? 0;
  const centerX = port.center?.x ?? ox;
  const centerZ = port.center?.z ?? oz;
  const candidates = [];
  for (let id = 0; id < figures.length; id++) {
    const use = uses[id];
    const fig = figures[id];
    // OLD_WORLD_LAND.CORN = 4, OLD_WORLD_LAND.FALLOW = 5 (prioritize plowed fallow fields first, then arable corn).
    if (!use || use.wild || (use.kind !== 5 && use.kind !== 4) || !fig || fig.length < 6) continue;
    let cx = 0, cz = 0;
    const n = fig.length / 2;
    for (let k = 0; k < fig.length; k += 2) { cx += fig[k]; cz += fig[k + 1]; }
    cx /= n; cz /= n;
    const dist = Math.hypot(cx - centerX, cz - centerZ);
    if (dist > 1600) continue;
    candidates.push({ id, use, fig, cx, cz, dist, prio: use.kind === 5 ? 0 : 1 });
  }
  candidates.sort((a, b) => a.prio - b.prio || a.dist - b.dist || a.id - b.id);
  const out = [];
  for (let ci = 0; ci < candidates.length && out.length < maxTeams; ci++) {
    const { id, use, fig, cx, cz } = candidates[ci];
    const heading = Number.isFinite(use.heading) ? use.heading : 0;
    const fx = Math.sin(heading), fz = Math.cos(heading);
    const px = -fz, pz = fx;
    const n = fig.length / 2;
    const us = new Float64Array(n), vs = new Float64Array(n);
    let vMin = Infinity, vMax = -Infinity;
    for (let k = 0; k < n; k++) {
      const dx = fig[k * 2] - cx, dz = fig[k * 2 + 1] - cz;
      const u = dx * fx + dz * fz;
      const v = dx * px + dz * pz;
      us[k] = u; vs[k] = v;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }
    const vStart = vMin + 5.5, vEnd = vMax - 5.5;
    if (vEnd - vStart < 4.5) continue;
    const laneSpacing = 3.8;
    const maxLanes = 5;
    const lanes = [];
    for (let v = vStart; v <= vEnd && lanes.length < maxLanes; v += laneSpacing) {
      const hits = [];
      for (let k = 0; k < n; k++) {
        const k2 = (k + 1) % n;
        const v0 = vs[k], v1 = vs[k2];
        if ((v0 <= v && v1 > v) || (v1 <= v && v0 > v)) {
          const t = (v - v0) / (v1 - v0);
          hits.push(us[k] + (us[k2] - us[k]) * t);
        }
      }
      if (hits.length < 2) continue;
      hits.sort((a, b) => a - b);
      let bestLo = 0, bestHi = -1;
      for (let h = 0; h + 1 < hits.length; h += 2) {
        const lo = hits[h] + 4.8, hi = hits[h + 1] - 4.8;
        if (hi - lo > bestHi - bestLo) { bestLo = lo; bestHi = hi; }
      }
      if (bestHi - bestLo < 14) continue;
      // Validate dry non-river ground along this furrow lane.
      let dryOk = true;
      if (heightAt || inlandWaterAt) {
        for (let s = 0; s <= 4; s++) {
          const u = bestLo + (bestHi - bestLo) * (s / 4);
          const wx = cx + fx * u + px * v;
          const wz = cz + fz * u + pz * v;
          if (heightAt) {
            const wy = heightAt(wx, wz);
            if (!Number.isFinite(wy) || wy < 0.65) { dryOk = false; break; }
          }
          if (inlandWaterAt?.(wx, wz)) { dryOk = false; break; }
        }
      }
      if (dryOk) lanes.push({ v, lo: bestLo, hi: bestHi });
    }
    if (lanes.length < 2) continue;
    const pts = [];
    const pushUV = (u, v) => {
      const wx = cx + fx * u + px * v;
      const wz = cz + fz * u + pz * v;
      pts.push(Math.round((wx - ox) * 10) / 10, Math.round((wz - oz) * 10) / 10);
    };
    for (let li = 0; li < lanes.length; li++) {
      const lane = lanes[li];
      const forward = (li & 1) === 0;
      const u0 = forward ? lane.lo : lane.hi;
      const u1 = forward ? lane.hi : lane.lo;
      const steps = Math.max(2, Math.round(Math.abs(u1 - u0) / 10));
      for (let s = 0; s <= steps; s++) {
        pushUV(u0 + (u1 - u0) * (s / steps), lane.v);
      }
      if (li + 1 < lanes.length) {
        const nextV = lanes[li + 1].v;
        const turnU = u1 + (forward ? 1.8 : -1.8);
        pushUV(turnU, lane.v + (nextV - lane.v) * 0.35);
        pushUV(turnU, lane.v + (nextV - lane.v) * 0.65);
      }
    }
    if (pts.length >= 8) {
      out.push({
        key: `plow:${id}`,
        mode: 'plow',
        carts: 1,
        good: 'grain',
        depart: -1e6,
        arrive: 1e6,
        phaseOffset: caravanHash(id * 37 + 11, 7),
        points: pts,
      });
    }
  }
  return out;
}

// Build 1:1 GPU street-mount seeds & route slices matching every urban walker in `streets` flagged with
// `STREET_MOUNT_FLAG` (`16`), and extract `caravanLinks` for every walker flagged with `CARAVAN_POSE_FLAG` (`32`)
// so ox-cart/wagon/coach drivers, drovers, and mounted road riders lock 1:1 to `HERDS_STEP_WGSL` without spawning
// duplicate horses. Strictly emits ZERO horses when `indigenous === true` (pre-contact Americas).
export function buildStreetMountSeeds(streets, { originOffset = { x: 0, z: 0 }, indigenous = false, maxPeople = Infinity } = {}) {
  if (indigenous || !streets?.walkers?.length || !streets?.samples?.length) {
    return { routes: new Float32Array(0), seeds: new Float32Array(0), count: 0, walkerIndices: [], caravanLinks: [] };
  }
  const f = streets.walkers instanceof Float32Array
    ? streets.walkers
    : new Float32Array(streets.walkers.buffer, streets.walkers.byteOffset, Math.floor(streets.walkers.byteLength / 4));
  const w = new Uint32Array(f.buffer, f.byteOffset, f.length);
  const totalWalkers = Math.min(streets.people ?? Math.floor(f.length / WALKER_WORDS), Math.floor(f.length / WALKER_WORDS), maxPeople);
  const samples = streets.samples;
  const routes = [], seeds = [], walkerIndices = [], caravanLinks = [];
  const ox = originOffset?.x ?? 0, oz = originOffset?.z ?? 0;

  for (let i = 0; i < totalWalkers; i++) {
    const at = i * WALKER_WORDS;
    const flags = w[at + 11];
    if ((flags & CARAVAN_POSE_FLAG) !== 0) {
      const linkKey = streets.caravanLinkKeys?.[i] ?? streets.souls?.[i]?.caravanLinkKey ?? null;
      if (linkKey && i < MAX_MOUNT_POSES) caravanLinks.push({ linkKey, walkerIdx: i });
      continue;
    }
    if ((flags & STREET_MOUNT_FLAG) === 0) continue;
    const first = w[at], count = w[at + 1];
    if (count < 2 || (first + count) * 4 > samples.length) continue;
    const phase = f[at + 2], speed = f[at + 3], side = f[at + 4];
    const pauseAt = f[at + 5], pauseFor = f[at + 6], indoors = f[at + 7];
    const lengthM = f[at + 8], abroad = Math.max(0, Math.min(1, f[at + 9]));
    const look = w[at + 10];
    const header = routes.length / 4;
    routes.push(count, lengthM, speed, indoors);
    routes.push(pauseAt, pauseFor, side, flags);
    for (let k = 0; k < count; k++) {
      const so = (first + k) * 4;
      routes.push(samples[so] - ox, samples[so + 1], samples[so + 2] - oz, samples[so + 3]);
    }
    const coatSeed = 0.02 + caravanHash(look ^ (i * 131), 29) * 0.96;
    seeds.push(header, 0, -10 - abroad, phase, 10 + coatSeed, 1.0, 3, i);
    walkerIndices.push(i);
  }
  return {
    routes: new Float32Array(routes),
    seeds: new Float32Array(seeds),
    count: walkerIndices.length,
    walkerIndices,
    caravanLinks,
  };
}

// Build standalone coupled townsfolk way samples + walkers (`CLIP_RIDE`) + matching street-mount horse seeds for mounted
// road envoys/travellers, snapping bridges cleanly inside handrails, packing `onDeck` properly via
// `packRouteHalfWidthSlope`, and rejecting unbridged elevated-river points when `inlandWaterAt` is provided.
export function caravanRiderWaySeeds(list, origin, bridges = null, { heightAt = null, inlandWaterAt = null, bridgeAt = null, furniture = null, solids = null, indigenous = false } = {}) {
  if (indigenous) {
    return {
      samples: new Float32Array(0),
      walkers: new Float32Array(0),
      people: 0,
      souls: [],
      mountSeeds: { routes: new Float32Array(0), seeds: new Float32Array(0), count: 0, walkerIndices: [], caravanLinks: [] },
    };
  }
  const prep = prepareBridges(bridges);
  const collapseState = bridgesCollapseState(prep);
  const furniturePrep = prepareFurnitureObstacles(furniture);
  const sampleArr = [], walkerBuf = [], souls = [];
  for (const c of list ?? []) {
    const isRider = c?.mode === 'rider' || c?.mounted === true;
    if (!isRider || !(c.points?.length >= 4)) continue;
    const key = caravanKeyHash(c.key ?? 'envoy');
    const sanitized = getSanitizedCaravanRoute(c.points, origin, bridges, {
      heightAt,
      inlandWaterAt,
      bridgeAt,
      marginFromRail: 0.55,
      prep,
      collapseState,
      furniturePrep,
      furnitureMargin: 1.15,
      solids,
      solidsExtraMargin: 0.15,
      staggerSlot: Math.abs(key) & 3,
    });
    if (!sanitized) continue;
    const resampled = resampleCaravanWaySamples(sanitized, { heightAt, defaultHalfWidth: 0.65 });
    if (!resampled || resampled.count < 3) continue;
    const first = sampleArr.length / 4;
    for (let i = 0; i < resampled.samples.length; i++) sampleArr.push(resampled.samples[i]);
    const riderCount = Math.max(1, Math.min(8, Math.round(c.riders || c.qty || 1)));
    for (let r = 0; r < riderCount; r++) {
      const one = new ArrayBuffer(WALKER_WORDS * 4);
      const wf = new Float32Array(one), wu = new Uint32Array(one);
      wu[0] = first;
      wu[1] = resampled.count;
      wf[2] = (((Number(c.phaseOffset) || caravanHash(key, r + 3)) + r * 0.03) % 1 + 1) % 1;
      wf[3] = 2.85;
      wf[4] = riderCount > 1 ? (r % 2 === 0 ? 0.65 : -0.65) : 0.35;
      wf[5] = 0;
      wf[6] = 0;
      wf[7] = 0;
      wf[8] = resampled.lengthM;
      wf[9] = 0.96;
      wu[10] = Math.floor(caravanHash(key, r + 19) * 0xffff);
      const sexBit = c.sex === 'f' ? 1 : 0;
      const ageByte = Math.max(1, Math.min(99, Math.round(c.age ?? 31))) & 0xff;
      wu[11] = sexBit | 2 | 4 | STREET_MOUNT_FLAG | (ageByte << 8);
      walkerBuf.push(wu);
      souls.push({
        id: c.person?.id ?? c.id ?? (900000 + Math.abs(key % 90000) + r),
        name: c.person?.name ?? c.name ?? 'Correio Real',
        surname: c.surname ?? '',
        sex: c.sex ?? 'm',
        age: c.age ?? 31,
        role: c.role ?? c.person?.role ?? 'envoy',
        goal: 'work',
        there: c.about ? `riding (${c.about})` : 'riding royal post',
        via: 'the king\'s highway',
        mounted: true,
        planned: true,
      });
    }
  }
  const walkerWords = new Uint32Array(walkerBuf.length * WALKER_WORDS);
  walkerBuf.forEach((wu, idx) => walkerWords.set(wu, idx * WALKER_WORDS));
  const walkers = new Float32Array(walkerWords.buffer);
  const samples = new Float32Array(sampleArr);
  const streetsObj = { samples, walkers, people: walkerBuf.length, souls };
  return {
    ...streetsObj,
    mountSeeds: buildStreetMountSeeds(streetsObj, { indigenous: false }),
  };
}

// Build 100% GPU-phase-locked townsfolk walkers for EVERY active road caravan in `list`:
//   - Every ox-cart (`carro de bois`), covered wain (`carreta`), and merchant coach (`coche`) gets a real human
//     driver (`CARAVAN_POSE_FLAG = 32`, walking beside the draft pole/ox-yoke with `TOWN_CLIP_WALK`/`IDLE`).
//   - Every genuine livestock drove gets a walking drover (`CARAVAN_POSE_FLAG = 32`).
//   - Every mounted road courier/envoy/lord (`mode === 'rider' || mounted === true`) gets their seated rider
//     (`STREET_MOUNT_FLAG | CARAVAN_POSE_FLAG`, `CLIP_RIDE`), locked 1:1 to their single horse in `caravanHerdSeeds`
//     (zero duplicate horses!).
// Because every emitted walker carries `CARAVAN_POSE_FLAG` and is 100% GPU-posed by `worldBodies[WB_MOUNT_POSE_BASE + walkerIdx]`,
// we share cached sanitized routes with `caravanHerdSeeds` and emit compact 2-point start/end anchor samples (`count = 2 >= 2`)
// per unique road instead of running dense 1.25 m ground-height sweeps.
// Merge into `port.streets` with `mergeStreetPeople(port.streetsTown, caravanPeople)` before `townsfolk.refresh(port)`.
export function caravanPeopleWaySeeds(list, origin, bridges = null, { heightAt = null, inlandWaterAt = null, bridgeAt = null, furniture = null, solids = null, indigenous = false, culture = '' } = {}) {
  if (indigenous) {
    return {
      samples: new Float32Array(0),
      walkers: new Float32Array(0),
      people: 0,
      drivers: 0,
      riders: 0,
      souls: [],
      caravanLinkKeys: [],
    };
  }
  const prep = prepareBridges(bridges);
  const collapseState = bridgesCollapseState(prep);
  const furniturePrep = prepareFurnitureObstacles(furniture);
  const sampleChunks = [];
  const sampleFirstByRoute = new Map();
  let totalSampleFloats = 0;
  const walkerRecs = [];
  const souls = [], caravanLinkKeys = [];
  let drivers = 0, riders = 0;
  const items = list ?? [];
  for (let ci = 0; ci < items.length; ci++) {
    const c = items[ci];
    const isRider = c?.mode === 'rider' || c?.mounted === true;
    const isPlow = c?.mode === 'plow';
    if ((c?.mode !== 'cart' && !isRider && !isPlow) || !(c.points?.length >= 4) || !(c.arrive > c.depart)) continue;
    const key = caravanKeyHash(c.key ?? 'road');
    const sanitized = getSanitizedCaravanRoute(c.points, origin, bridges, {
      heightAt,
      inlandWaterAt,
      bridgeAt,
      marginFromRail: isRider ? 0.55 : 1.05,
      prep,
      collapseState,
      furniturePrep,
      furnitureMargin: isRider ? 1.15 : 1.95,
      solids,
      solidsExtraMargin: isRider ? 0.15 : 0.45,
      staggerSlot: Math.abs(key) & 3,
    });
    if (!sanitized) continue;
    let first = sampleFirstByRoute.get(sanitized.id);
    if (first === undefined) {
      first = totalSampleFloats / 4;
      const anchors = getCaravanAnchorSamples(sanitized, heightAt, 0.65);
      sampleFirstByRoute.set(sanitized.id, first);
      sampleChunks.push(anchors);
      totalSampleFloats += anchors.length;
    }
    const routeLenM = Math.max(ROUTE_STEP_M, sanitized.totalLen);
    const baseLinkKey = `${c.key ?? 'road'}@${ci}`;
    const rawPhaseOffset = Number(c.phaseOffset);
    const pushWalker = ({ speed, mounted, lookSalt, age, sex, linkKey, soul, workFlags = 0 }) => {
      const phase = (((rawPhaseOffset || caravanHash(key, lookSalt + 3)) % 1) + 1) % 1;
      const look = Math.floor(caravanHash(key, lookSalt + 19) * 0xffff);
      const sexBit = sex === 'f' ? 1 : 0;
      const ageByte = Math.max(16, Math.min(72, Math.round(age))) & 0xff;
      const flags = (sexBit | 2 | 4 | CARAVAN_POSE_FLAG | (mounted ? STREET_MOUNT_FLAG : 0) | (ageByte << 8) | workFlags) >>> 0;
      walkerRecs.push({ first, count: 2, phase, speed, lengthM: routeLenM, look, flags });
      souls.push({ ...soul, caravanLinkKey: linkKey, caravanKey: c.key ?? null });
      caravanLinkKeys.push(linkKey);
    };

    const nameHint = c.culture ?? c.crown ?? culture ?? c.key ?? '';
    if (isRider) {
      const riderCount = Math.max(1, Math.min(8, Math.round(c.riders || c.qty || 1)));
      for (let r = 0; r < riderCount; r++) {
        const fallback = caravanPersonName(key, r + 101, nameHint);
        const age = c.age ?? (24 + Math.floor(caravanHash(key, r + 71) * 24));
        const sex = c.sex ?? 'm';
        const linkKey = `${baseLinkKey}:r${r}`;
        pushWalker({
          speed: 2.85,
          mounted: true,
          lookSalt: r * 7 + 1,
          age,
          sex,
          linkKey,
          soul: {
            id: c.person?.id ?? c.id ?? (1_880_000 + Math.abs(key % 90_000) + r),
            name: c.person?.name ?? c.name ?? `${fallback.name} ${fallback.surname}`,
            surname: c.person?.name || c.name ? (c.surname ?? '') : fallback.surname,
            sex,
            age,
            role: c.role ?? c.person?.role ?? 'envoy',
            goal: 'work',
            there: c.about ? `riding (${c.about})` : 'riding royal post',
            via: 'the king\'s highway',
            mounted: true,
            planned: true,
          },
        });
        riders++;
      }
      continue;
    }

    const drove = CARAVAN_DROVE_SPECIES[c.good];
    const isGenuineDrove = drove !== undefined && (c.drove === true || (c.drove !== false && (c.qty ?? 0) >= 6 && !c.carts));
    if (isGenuineDrove) {
      const person = caravanPersonName(key, 37, nameHint);
      const age = 22 + Math.floor(caravanHash(key, 43) * 32);
      const goodName = String(c.good ?? 'livestock');
      pushWalker({
        speed: 0.92,
        mounted: false,
        lookSalt: 31,
        age,
        sex: 'm',
        linkKey: `${baseLinkKey}:d0`,
        soul: {
          id: 1_920_000 + Math.abs(key % 70_000),
          name: person.name,
          surname: person.surname,
          sex: 'm',
          age,
          role: 'drover',
          goal: 'work',
          there: `driving a drove of ${goodName}`,
          via: 'the king\'s highway',
          planned: true,
        },
      });
      drivers++;
      continue;
    }

    const goodName = String(c.good ?? 'goods');
    const vehicleCount = Math.max(1, c.carts | 0);
    for (let k = 0; k < vehicleCount; k++) {
      const { vehicleSpecies } = isPlow
        ? { vehicleSpecies: 14 }
        : chooseRoadVehicleArchetype(goodName, key, k);
      const person = caravanPersonName(key, k * 11 + 5, nameHint);
      const age = 24 + Math.floor(caravanHash(key, k * 17 + 29) * 30);
      const role = isPlow ? 'plowman' : (vehicleSpecies === 5 ? 'coachman' : (vehicleSpecies === 6 ? 'carter' : 'wagoner'));
      const there = isPlow
        ? 'plowing the furrow behind a team of oxen'
        : (vehicleSpecies === 5
          ? `driving a merchant coach`
          : (vehicleSpecies === 6 ? `driving an ox-cart of ${goodName}` : `driving a covered wain of ${goodName}`));
      pushWalker({
        speed: isPlow ? 0.56 : 0.92,
        mounted: false,
        lookSalt: k * 13 + 3,
        age,
        sex: 'm',
        linkKey: `${baseLinkKey}:v${k}`,
        workFlags: isPlow ? packWalkerWorkFlags(WALKER_WORK_CLIP.PLOW, 0, WALKER_PROP_ATTACH.CRADLE, true) : 0,
        soul: {
          id: (isPlow ? 1_940_000 : 1_900_000) + Math.abs(key % 50_000) + k,
          name: person.name,
          surname: person.surname,
          sex: 'm',
          age,
          role,
          goal: 'work',
          there,
          via: 'the king\'s highway',
          vehicleSpecies,
          planned: true,
        },
      });
      drivers++;
    }
  }

  const samples = new Float32Array(totalSampleFloats);
  let sOff = 0;
  for (let i = 0; i < sampleChunks.length; i++) {
    samples.set(sampleChunks[i], sOff);
    sOff += sampleChunks[i].length;
  }
  const people = walkerRecs.length;
  const walkerBuf = new ArrayBuffer(people * WALKER_WORDS * 4);
  const wf = new Float32Array(walkerBuf);
  const wu = new Uint32Array(walkerBuf);
  for (let i = 0; i < people; i++) {
    const r = walkerRecs[i];
    const at = i * WALKER_WORDS;
    wu[at] = r.first;
    wu[at + 1] = r.count;
    wf[at + 2] = r.phase;
    wf[at + 3] = r.speed;
    wf[at + 4] = 0;
    wf[at + 5] = 0;
    wf[at + 6] = 0;
    wf[at + 7] = 0;
    wf[at + 8] = r.lengthM;
    wf[at + 9] = 0; // Always abroad whenever the GPU caravan vehicle/mount is active on the road
    wu[at + 10] = r.look;
    wu[at + 11] = r.flags;
  }
  return {
    samples,
    walkers: wf,
    people,
    drivers,
    riders,
    souls,
    caravanLinkKeys,
  };
}

// Compact fingerprint of road-relevant caravan inputs (`cart` + `rider` entries, origin, world offset,
// indigenous flag, and live bridge-collapse state) so `tendCaravans` skips redundant `herds.setCaravans`,
// `caravanPeopleWaySeeds`, and `applyPortStreets` rebuilds whenever the road roster did not change.
export function roadCaravanFingerprint(list, origin, bridges = null, { indigenous = false, offsetX = 0, offsetZ = 0, furniture = null, solids = null } = {}) {
  const prep = prepareBridges(bridges);
  const collapse = bridgesCollapseState(prep);
  const fPrep = prepareFurnitureObstacles(furniture);
  const sKey = typeof solids === 'function' ? `${solids.id ?? cacheObjId(solids)}` : '0';
  const ox = origin?.x ?? 0, oz = origin?.z ?? 0;
  let h1 = 2166136261 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  const mixInt = (v) => {
    const q = v | 0;
    h1 = Math.imul(h1 ^ q, 16777619);
    h2 = Math.imul(h2 ^ (q + 0x27d4eb2d), 0x85ebca6b);
  };
  const mixNum = (v) => {
    const n = Number(v);
    mixInt(Number.isFinite(n) ? Math.round(n * 1000) : -0x7fffffff);
  };
  const mixStr = (s) => {
    const str = String(s ?? '');
    mixInt(str.length);
    for (let k = 0; k < str.length; k++) mixInt(str.charCodeAt(k));
  };
  const items = list ?? [];
  let roadCount = 0;
  for (let i = 0; i < items.length; i++) {
    const c = items[i];
    const isRider = c?.mode === 'rider' || c?.mounted === true;
    const isPlow = c?.mode === 'plow';
    if ((c?.mode !== 'cart' && !isRider && !isPlow) || !(c.points?.length >= 4) || !(c.arrive > c.depart)) continue;
    roadCount++;
    mixStr(c.key ?? i);
    mixInt(isRider ? 1 : 0);
    mixStr(c.good ?? '');
    mixInt(c.drove === true ? 1 : (c.drove === false ? 0 : 2));
    mixNum(c.qty ?? 0);
    mixInt(c.carts | 0);
    mixInt(c.riders | 0);
    mixNum(c.depart);
    mixNum(c.arrive);
    mixNum(c.phaseOffset ?? -999);
    mixStr(c.person?.id ?? c.id ?? '');
    mixStr(c.sex ?? '');
    mixNum(c.age ?? -1);
    const gh = pointsGeometryHash(c.points);
    if (gh) {
      mixInt(gh.len);
      mixInt(gh.h1);
      mixInt(gh.h2);
    }
  }
  h1 = (h1 ^ (h1 >>> 16)) >>> 0;
  h2 = (h2 ^ (h2 >>> 15)) >>> 0;
  return `${Math.round(ox * 100)},${Math.round(oz * 100)}|${Math.round((offsetX || 0) * 100)},${Math.round((offsetZ || 0) * 100)}|${indigenous ? 1 : 0}|${prep ? `${prep.id}:${prep.len}:${collapse.sig}` : '0'}|${fPrep ? `${fPrep.id}:${fPrep.len}` : '0'}|s${sKey}|${roadCount}:${h1.toString(36)}:${h2.toString(36)}`;
}

// Merge `extra` walkers (e.g. `caravanPeopleWaySeeds`) cleanly into a `streets` object without mutating inputs.
// Defaults to `prepend: true` so caravan drivers & riders occupy indices `0 .. extra.people - 1` (guaranteed
// `< WB_MOUNT_POSE_MAX (1024)` and never truncated by mobile crowd caps). Copies walker words via Uint32Array
// to preserve exact packed flag & look bits.
export function mergeStreetPeople(streets, extra, { prepend = true } = {}) {
  const extraCount = extra?.people ?? 0;
  if (!extraCount || !extra?.walkers?.length || !extra?.samples?.length) return streets;
  const baseCount = streets?.people ?? 0;
  const baseSamples = streets?.samples?.length ? streets.samples : new Float32Array(0);
  const extraSamples = extra.samples;
  const baseSampleCount = Math.floor(baseSamples.length / 4);
  const extraSampleCount = Math.floor(extraSamples.length / 4);

  const totalPeople = baseCount + extraCount;
  const mergedSamples = new Float32Array((baseSampleCount + extraSampleCount) * 4);
  const mergedBuf = new ArrayBuffer(totalPeople * WALKER_WORDS * 4);
  const mergedU32 = new Uint32Array(mergedBuf);
  const mergedF32 = new Float32Array(mergedBuf);

  const extraU32 = new Uint32Array(extra.walkers.buffer, extra.walkers.byteOffset, extraCount * WALKER_WORDS);
  const baseU32 = baseCount > 0 && streets?.walkers
    ? new Uint32Array(streets.walkers.buffer, streets.walkers.byteOffset, baseCount * WALKER_WORDS)
    : new Uint32Array(0);
  const baseSouls = Array.isArray(streets?.souls)
    ? streets.souls.slice(0, baseCount)
    : new Array(baseCount).fill(null);
  const extraSouls = Array.isArray(extra.souls)
    ? extra.souls.slice(0, extraCount)
    : new Array(extraCount).fill(null);
  const baseLinkKeys = Array.isArray(streets?.caravanLinkKeys)
    ? streets.caravanLinkKeys.slice(0, baseCount)
    : new Array(baseCount).fill(null);
  const extraLinkKeys = Array.isArray(extra.caravanLinkKeys)
    ? extra.caravanLinkKeys.slice(0, extraCount)
    : extraSouls.map((s) => s?.caravanLinkKey ?? null);

  let souls, caravanLinkKeys;
  if (prepend) {
    mergedSamples.set(extraSamples, 0);
    if (baseSamples.length) mergedSamples.set(baseSamples, extraSampleCount * 4);
    mergedU32.set(extraU32, 0);
    if (baseCount > 0) {
      mergedU32.set(baseU32, extraCount * WALKER_WORDS);
      for (let i = 0; i < baseCount; i++) {
        mergedU32[(extraCount + i) * WALKER_WORDS] += extraSampleCount;
      }
    }
    souls = [...extraSouls, ...baseSouls];
    caravanLinkKeys = [...extraLinkKeys, ...baseLinkKeys];
  } else {
    if (baseSamples.length) mergedSamples.set(baseSamples, 0);
    mergedSamples.set(extraSamples, baseSampleCount * 4);
    if (baseCount > 0) mergedU32.set(baseU32, 0);
    mergedU32.set(extraU32, baseCount * WALKER_WORDS);
    for (let i = 0; i < extraCount; i++) {
      mergedU32[(baseCount + i) * WALKER_WORDS] += baseSampleCount;
    }
    souls = [...baseSouls, ...extraSouls];
    caravanLinkKeys = [...baseLinkKeys, ...extraLinkKeys];
  }

  return {
    ...(streets ?? {}),
    samples: mergedSamples,
    walkers: mergedF32,
    people: totalPeople,
    vendorCount: streets?.vendorCount ?? 0,
    souls,
    caravanLinkKeys,
  };
}

// Pure CPU evaluation of a single herd / caravan / street-mount instance matching `HERDS_STEP_WGSL`.
function sampleRouteCPU(routes, header, s) {
  const h = header * 4;
  const count = Math.max(2, Math.round(routes[h + 2] || 2));
  const total = routes[h + 3] || 0;
  const d = Math.max(0, Math.min(total, s));
  let lo = 0, hi = count - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (routes[h + 4 + mid * 4 + 2] <= d) lo = mid;
    else hi = mid;
  }
  const ao = h + 4 + lo * 4, bo = h + 4 + hi * 4;
  const span = Math.max(1e-3, routes[bo + 2] - routes[ao + 2]);
  const t = Math.max(0, Math.min(1, (d - routes[ao + 2]) / span));
  const dx = routes[bo] - routes[ao], dz = routes[bo + 1] - routes[ao + 1];
  const dl = Math.hypot(dx, dz);
  const aDeck = routes[ao + 3], bDeck = routes[bo + 3];
  const aOn = aDeck > 0.25, bOn = bDeck > 0.25;
  let deckY = 0;
  if (aOn && bOn) deckY = aDeck + (bDeck - aDeck) * t;
  else if (aOn) deckY = t < 0.5 ? aDeck : 0;
  else if (bOn) deckY = t >= 0.5 ? bDeck : 0;
  return {
    x: routes[ao] + dx * t,
    z: routes[ao + 1] + dz * t,
    dirX: dl > 1e-4 ? dx / dl : 0,
    dirZ: dl > 1e-4 ? dz / dl : 1,
    deckY,
  };
}

function pastureWalkTimeCPU(t, phase) {
  const period = 28;
  const u = t + phase * 4.456;
  const cyc = Math.floor(u / period);
  const f = u - cyc * period;
  const moveWindow = 8.5;
  let localMove = moveWindow * 0.5, speed = 0;
  if (f < moveWindow) {
    const x = f / moveWindow;
    localMove = moveWindow * (x * x * (3 - 2 * x)) * 0.5;
    speed = 6 * x * (1 - x) * 0.5;
  }
  return { tau: cyc * moveWindow * 0.5 + localMove, moveAmt: Math.max(0, Math.min(1, speed / 0.75)) };
}

function herdLissajousCPU(tau, phase, flockAngle) {
  const lx = Math.sin(tau * 0.21 + phase) * 0.68 + Math.sin(tau * 0.09 + phase * 1.7) * 0.32;
  const lz = Math.cos(tau * 0.17 + phase * 1.3) * 0.68 + Math.sin(tau * 0.11 - phase * 0.8) * 0.32;
  const c = Math.cos(flockAngle), s = Math.sin(flockAngle);
  return [lx * c - lz * s, lx * s + lz * c];
}

function secondsSinceCPU(since, now) {
  const age = now - since;
  return age < 0 ? age + 600 : age;
}

const smoothstepCPU = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function birdOrbitPosCPU(anchorX, anchorZ, orbitR, baseAlt, phase, angVel, eccX, eccZ, tiltC, tiltS, bTint, isGull, tt) {
  const th = phase + tt * angVel;
  const wob = 1 + (isGull ? 0.20 : 0.14) * Math.sin(th * 2 + bTint * 11.3) + 0.08 * Math.cos(th * 0.5 - bTint * 5.7);
  const lx = Math.cos(th) * orbitR * eccX * wob;
  const lz = Math.sin(th) * orbitR * eccZ * wob;
  const wx = anchorX + lx * tiltC - lz * tiltS;
  const wz = anchorZ + lx * tiltS + lz * tiltC;
  const altWave = (isGull ? 3.8 : 2.1) * Math.sin(th * (isGull ? 0.5 : 1.0) + bTint * 6.2831853)
    + (isGull ? 1.35 : 0.65) * Math.cos(th * 2 - bTint * 3.9);
  return [wx, baseAlt + altWave, wz];
}

export function evaluateHerdStateAt(seeds, routes, fates, idx, clock = 0, elevationFn = null) {
  const count = Math.floor((seeds?.length ?? 0) / HERD_SEED_FLOATS);
  if (idx < 0 || idx >= count) return null;
  const t = typeof clock === 'number' ? clock : (clock?.time ?? 0);
  const boardDay = typeof clock === 'object' && clock !== null ? (clock.boardDay ?? 0) : 0;
  const daysPerSecond = typeof clock === 'object' && clock !== null ? (clock.daysPerSecond ?? 0) : 0;
  const sunY = typeof clock === 'object' && clock !== null ? (clock.sunY ?? 1) : 1;
  const shiftX = typeof clock === 'object' && clock !== null ? (clock.shiftX ?? 0) : 0;
  const shiftZ = typeof clock === 'object' && clock !== null ? (clock.shiftZ ?? 0) : 0;
  const elev = typeof elevationFn === 'function' ? elevationFn : () => 2.0;

  const so = idx * HERD_SEED_FLOATS;
  const anchorX = seeds[so], anchorY = seeds[so + 1], roamR = seeds[so + 2];
  const rawTraitX = seeds[so + 4], scale = seeds[so + 5] || 1;
  const species = Math.min(HERD_MAX_SPECIES, Math.max(0, Math.round(seeds[so + 6] || 0)));
  const traitW = seeds[so + 7] || 0;
  const isPlow = species === 14;
  const isVehicle = (species >= 4 && species <= 6) || isPlow;
  const isBird = species === 12 || species === 13 || species === 16 || species === 17;
  if (isBird) {
    const isGull = species === 13 || species === 17;
    const rawW = Math.max(0, traitW);
    const modeBits = Math.floor(rawW);
    const bTint = rawW - modeBits;
    const dirSign = (modeBits & 1) !== 0 ? -1 : 1;
    const isDovecote = (modeBits & 2) !== 0;
    const orbitR = Math.max(roamR, isGull ? 16 : 6.5);
    const baseAlt = Math.max(rawTraitX, isGull ? 8.5 : 6.5);
    const fracSpeed = (bTint * 7.31) - Math.floor(bTint * 7.31);
    const cruiseSpeed = (isGull ? 11.4 : (isDovecote ? 8.2 : 9.2)) * (0.88 + 0.24 * fracSpeed);
    const angVel = dirSign * Math.max(0.14, Math.min(isGull ? 0.55 : 1.15, cruiseSpeed / Math.max(orbitR, 6)));
    const eccX = 1 + 0.22 * Math.sin(bTint * 19.3), eccZ = 1 - 0.18 * Math.sin(bTint * 19.3);
    const tiltAng = bTint * 6.2831853, tiltC = Math.cos(tiltAng), tiltS = Math.sin(tiltAng);
    const minClear = isGull ? 4.8 : 3.4;
    const phase = seeds[so + 3];
    const p0 = birdOrbitPosCPU(anchorX, anchorY, orbitR, baseAlt, phase, angVel, eccX, eccZ, tiltC, tiltS, bTint, isGull, t);
    const p1 = birdOrbitPosCPU(anchorX, anchorY, orbitR, baseAlt, phase, angVel, eccX, eccZ, tiltC, tiltS, bTint, isGull, t + 0.08);
    const wy0 = Math.max(p0[1], Math.max(elev(p0[0], p0[2]), 0) + minClear);
    const wy1 = Math.max(p1[1], Math.max(elev(p1[0], p1[2]), 0) + minClear);
    const vx = (p1[0] - p0[0]) / 0.08, vy = (wy1 - wy0) / 0.08, vz = (p1[2] - p0[2]) / 0.08;
    const yaw = Math.atan2(vx, vz);
    const pitch = Math.max(-0.34, Math.min(0.34, -Math.atan2(vy, Math.max(0.5, Math.hypot(vx, vz)))));
    return {
      x: p0[0] + shiftX,
      y: wy0,
      z: p0[2] + shiftZ,
      unshiftedX: p0[0],
      unshiftedZ: p0[2],
      yaw,
      pitch,
      scale,
      species,
      hasTack: false,
      flags: 0,
      hitAge: 0,
      moveAmt: 1,
      rolled: 0,
      anchorRolled: 0,
      tonguePitch: 0,
      hitchBase: -1,
      isVehicle: false,
      isHitch: false,
      isStreetMount: false,
      isBird: true,
    };
  }
  const isStreetMount = roamR <= -10;
  const travelling = roamR < 0 && !isStreetMount;
  // Grazing pasture horses (roamR >= 0) never wear saddles — tack is strictly reserved for mounted road/street horses.
  const hasTack = species === 3 && rawTraitX >= 10 && (isStreetMount || travelling);
  const rawPhase = seeds[so + 3];
  const caravanWalkerCode = travelling ? Math.floor(Math.max(rawPhase, 0) * 0.5) : 0;
  const phase = caravanWalkerCode > 0 ? rawPhase - caravanWalkerCode * 2 : rawPhase;
  const isDraftBeast = travelling && !isVehicle && rawTraitX < 1;
  const isHitch = travelling && (isVehicle || isDraftBeast);

  const fo = idx * HERD_FATE_FLOATS;
  const fState = fates ? fates[fo] : 0;
  const fTime = fates ? fates[fo + 1] : 0;
  const fDirX = fates ? fates[fo + 2] : 0;
  const fDirZ = fates ? fates[fo + 3] : 1;
  const fRolled = fates ? fates[fo + 4] : 0;
  const fSavedZ = fates ? fates[fo + 5] : 0;
  const fSavedX = fates ? fates[fo + 6] : 0;
  const fSavedYaw = fates ? fates[fo + 7] : 0;

  let flags = hasTack ? 1 : 0;
  let hitAge = 0, worldX = anchorX, worldZ = anchorY, walkYaw = traitW;
  let moveAmt = 0, rolled = 0, anchorRolled = 0, routeDeckY = 0, tonguePitch = 0;
  let hitchBase = -1, wayGroundY = -1000;

  if (isStreetMount) {
    const rh = Math.round(anchorX) * 4;
    if (!routes || rh + 8 > routes.length) return null;
    const sampleCount = Math.round(routes[rh]);
    const lengthM = routes[rh + 1], speed = Math.max(0.1, routes[rh + 2]), indoors = routes[rh + 3];
    const pauseAt = routes[rh + 4], pauseFor = routes[rh + 5], side = routes[rh + 6], wFlags = Math.round(routes[rh + 7]);
    const abroad = -roamR - 10;
    if (fState < 1.5) {
      if (abroad > 0.1 + 0.9 * smoothstepCPU(-0.1, 0.14, sunY)) return null;
      const walking = lengthM / speed;
      const leg = walking + pauseFor + indoors;
      const turns = t / (2 * leg) + phase;
      const turn = (turns - Math.floor(turns)) * 2 * leg;
      const back = turn >= leg;
      const inLeg = turn - (back ? leg : 0);
      const arrived = inLeg >= walking + pauseFor;
      if (arrived && ((wFlags >> (back ? 1 : 2)) & 1) === 0) return null;
      const stopAt = walking * pauseAt;
      const stopped = arrived || (pauseFor > 0 && inLeg >= stopAt && inLeg < stopAt + pauseFor);
      const walked = Math.min(lengthM, (Math.min(inLeg, stopAt) + Math.max(0, inLeg - stopAt - pauseFor)) * speed);
      const metres = back ? lengthM - walked : walked;
      const going = back ? -1 : 1;
      const along = metres / ROUTE_STEP_M;
      const si = Math.min(Math.max(0, Math.floor(along)), Math.max(0, sampleCount - 2));
      const frac = Math.max(0, Math.min(1, along - si));
      const a0 = rh + 8 + si * 4, a1 = a0 + 4;
      // The way's heading, eased from one sample's chord to the next's (js/wgsl/herds.js, as the step reads it).
      const at = (k) => rh + 8 + Math.max(0, Math.min(sampleCount - 1, k)) * 4;
      const chord = (k) => [routes[at(k + 3)] - routes[at(k - 2)], routes[at(k + 3) + 2] - routes[at(k - 2) + 2]];
      const [c0x, c0z] = chord(si), [c1x, c1z] = chord(si + 1);
      const fx = c0x + (c1x - c0x) * frac + 1e-4, fz = c0z + (c1z - c0z) * frac;
      const fl = Math.hypot(fx, fz) || 1;
      // The way's own packing (js/town-streets.js), as the step reads it: the slope is eleven bits, below the bit that
      // says a made deck carries the way.
      const [hw0, sl0] = unpackRouteHalfWidthSlope(routes[a0 + 3]), [hw1, sl1] = unpackRouteHalfWidthSlope(routes[a1 + 3]);
      const room = hw0 + (hw1 - hw0) * frac;
      const crossSlope = sl0 + (sl1 - sl0) * frac;
      const aside = going * side * room;
      worldX = routes[a0] + (routes[a1] - routes[a0]) * frac + (fz / fl) * aside;
      wayGroundY = routes[a0 + 1] + (routes[a1 + 1] - routes[a0 + 1]) * frac + aside * crossSlope;
      worldZ = routes[a0 + 2] + (routes[a1 + 2] - routes[a0 + 2]) * frac - (fx / fl) * aside;
      walkYaw = Math.atan2((fx / fl) * going, (fz / fl) * going);
      rolled = walked;
      moveAmt = stopped ? 0 : Math.max(0.35, Math.min(1, speed / 2.2));
    } else {
      wayGroundY = elev(fSavedX, fSavedZ);
    }
  } else if (travelling) {
    const header = Math.round(anchorX);
    const rh = header * 4;
    if (!routes || rh + 4 > routes.length || routes[rh + 2] < 2) return null;
    const dep = routes[rh], arr = routes[rh + 1], total = routes[rh + 3];
    const days = Math.max(1e-3, arr - dep);
    const share = Math.max(0, Math.min(1, (boardDay - dep) / days));
    const phaseOffset = Math.max(0, Math.min(0.9999, -roamR - 1));
    const phaseShare = (share + phaseOffset) - Math.floor(share + phaseOffset);
    const calSpeed = (total / days) * daysPerSecond;
    const vehIdxPre = isVehicle ? idx : (traitW < 0 ? idx - 1 : idx - 2);
    const isPlowHitch = isPlow || (isDraftBeast && vehIdxPre >= 0 && vehIdxPre < count && Math.round(seeds[vehIdxPre * HERD_SEED_FLOATS + 6] || 0) === 14);
    const yokeAhead = isPlowHitch ? PLOW_YOKE_AHEAD_M : CARAVAN_YOKE_AHEAD_M;
    const basePace = hasTack ? 2.85 : (isPlowHitch ? 0.56 : 0.92);
    const paceFloor = Math.max(0, basePace - calSpeed);
    const cycle = Math.max(total + 48, 1);
    const rawDist = phaseShare * total + paceFloor * t;
    const wrappedDist = rawDist - cycle * Math.floor(rawDist / cycle);
    const headDist = calSpeed < basePace && total > 1 ? wrappedDist : phaseShare * total;

    const wander = !isHitch && !hasTack ? 1 : 0;
    const behind = anchorY + wander * 0.9 * Math.sin(t * 0.11 + phase * 3);
    anchorRolled = headDist - behind;
    const yokeRolled = anchorRolled + yokeAhead;
    rolled = isDraftBeast ? yokeRolled : anchorRolled;

    const atVeh = sampleRouteCPU(routes, header, anchorRolled);
    const yokeS = sampleRouteCPU(routes, header, yokeRolled);
    const at = isDraftBeast ? yokeS : atVeh;
    routeDeckY = at.deckY;
    let lateral = traitW + wander * 1.1 * Math.sin(t * 0.13 + phase * 7);
    if (routeDeckY > 0.25) lateral = Math.max(-0.78, Math.min(0.78, lateral));
    worldX = at.x + at.dirZ * lateral;
    worldZ = at.z - at.dirX * lateral;
    walkYaw = Math.atan2(at.dirX, at.dirZ) + wander * 0.25 * Math.sin(t * 0.21 + phase * 5);

    let hitchDamaged = fState >= 1.5;
    let unhitchedBolt = false;
    if (isHitch) {
      const vehIdx = isVehicle ? idx : (traitW < 0 ? idx - 1 : idx - 2);
      hitchBase = vehIdx;
      const draftL = vehIdx + 1, draftR = vehIdx + 2;
      if (fates && vehIdx >= 0 && draftR < count && Math.abs(seeds[vehIdx * HERD_SEED_FLOATS + 1] - anchorY) < 1e-3) {
        const vfo = vehIdx * HERD_FATE_FLOATS, dlfo = draftL * HERD_FATE_FLOATS, drfo = draftR * HERD_FATE_FLOATS;
        if (fates[vfo] >= 1.5) {
          hitchDamaged = true;
          if (isVehicle) {
            flags |= 4;
            hitAge = secondsSinceCPU(fates[vfo + 1], t);
            anchorRolled = fates[vfo + 4];
            worldX = fates[vfo + 6];
            worldZ = fates[vfo + 5];
            walkYaw = fates[vfo + 7];
          } else if (fState < 1.5) {
            unhitchedBolt = true;
            const boltAge = secondsSinceCPU(fates[vfo + 1], t);
            rolled = fates[vfo + 4] + yokeAhead + Math.min(boltAge, 32) * 4.4;
            const bAt = sampleRouteCPU(routes, header, rolled);
            routeDeckY = bAt.deckY;
            const veer = traitW * (1 + 0.45 * smoothstepCPU(0, 2, boltAge));
            worldX = bAt.x + bAt.dirZ * veer;
            worldZ = bAt.z - bAt.dirX * veer;
            walkYaw = Math.atan2(bAt.dirX, bAt.dirZ);
          }
        } else if (fates[dlfo] >= 1.5 || fates[drfo] >= 1.5) {
          hitchDamaged = true;
          const hfo = fates[dlfo] >= 1.5 ? dlfo : drfo;
          anchorRolled = fates[hfo + 4] - yokeAhead;
          const hVeh = sampleRouteCPU(routes, header, anchorRolled);
          const hYoke = sampleRouteCPU(routes, header, fates[hfo + 4]);
          if (isVehicle) {
            flags |= 8;
            hitAge = secondsSinceCPU(fates[hfo + 1], t);
            worldX = hVeh.x;
            worldZ = hVeh.z;
            routeDeckY = hVeh.deckY;
            walkYaw = Math.atan2(hVeh.dirX, hVeh.dirZ);
            tonguePitch = 0.34 * smoothstepCPU(0, 0.45, hitAge);
          } else if (fState < 1.5) {
            rolled = fates[hfo + 4];
            worldX = hYoke.x + hYoke.dirZ * traitW;
            worldZ = hYoke.z - hYoke.dirX * traitW;
            routeDeckY = hYoke.deckY;
            walkYaw = Math.atan2(hYoke.dirX, hYoke.dirZ);
          }
        }
      }
    }
    const spanOk = isHitch && !unhitchedBolt
      ? (anchorRolled > 0.5 && yokeRolled < total - 0.5)
      : (rolled > 0 && rolled < total);
    const onRoad = hitchDamaged || (boardDay >= dep && boardDay <= arr + 0.05 && spanOk);
    if (!onRoad) return null;
    moveAmt = unhitchedBolt ? 1 : ((flags & 12) !== 0 || hitchDamaged ? 0 : Math.max(0, Math.min(1, Math.max(calSpeed, basePace) / (hasTack ? 2.2 : 0.9))));
  } else {
    const pw = pastureWalkTimeCPU(t, phase);
    const off0 = herdLissajousCPU(pw.tau, phase, traitW);
    const off1 = herdLissajousCPU(pw.tau + 0.12, phase, traitW);
    worldX = anchorX + off0[0] * roamR;
    worldZ = anchorY + off0[1] * roamR;
    const vx = (off1[0] - off0[0]) * roamR, vz = (off1[1] - off0[1]) * roamR;
    walkYaw = Math.hypot(vx, vz) > 1e-4 ? Math.atan2(vx, vz) : traitW;
    moveAmt = pw.moveAmt;
  }

  if (!isVehicle && fState > 0.5 && fState < 1.5) {
    const panicAge = secondsSinceCPU(fTime, t);
    if (panicAge < 14) {
      const topSpeed = species === 10 ? 7.6 : (species === 15 ? 6.2 : (species === 11 ? 5.4 : (species === 3 ? 6.4 : 4.5)));
      const runDist = topSpeed * (panicAge - 0.35 * panicAge * panicAge / 14);
      const rx = fSavedX + fDirX * runDist, rz = fSavedZ + fDirZ * runDist;
      const safe = elev(rx, rz) >= 0.45;
      const settle = smoothstepCPU(11.5, 14, panicAge);
      worldX = (safe ? rx : fSavedX) * (1 - settle) + worldX * settle;
      worldZ = (safe ? rz : fSavedZ) * (1 - settle) + worldZ * settle;
      walkYaw = Math.atan2(fDirX, fDirZ);
      moveAmt = 1 - settle + moveAmt * settle;
    }
  }

  if (!isVehicle && fState >= 1.5) {
    flags |= 2;
    hitAge = secondsSinceCPU(fTime, t);
    const fractP = (phase * 13.7 + 0.31) - Math.floor(phase * 13.7 + 0.31);
    const kbDist = (0.8 + 1.0 * fractP) * (1 - Math.exp(-hitAge * 5.5));
    worldX = fSavedX + fDirX * kbDist;
    worldZ = fSavedZ + fDirZ * kbDist;
    walkYaw = fSavedYaw;
    moveAmt = 0;
  }

  let wy = elev(worldX, worldZ);
  if (isStreetMount && fState < 1.5 && wayGroundY > -500) wy = wayGroundY;
  else if (isStreetMount && wayGroundY > -500) wy = Math.max(wy, wayGroundY);
  if (travelling && routeDeckY > 0.25) wy = Math.max(wy, routeDeckY);
  if (wy < 0.32 && !(travelling && routeDeckY > 0.25) && !isStreetMount) return null;

  return {
    x: worldX + shiftX,
    y: wy,
    z: worldZ + shiftZ,
    unshiftedX: worldX,
    unshiftedZ: worldZ,
    yaw: walkYaw,
    scale,
    species,
    hasTack,
    flags,
    hitAge,
    moveAmt,
    rolled,
    anchorRolled,
    tonguePitch,
    hitchBase,
    isVehicle,
    isHitch,
    isStreetMount,
  };
}

// How far the step's avoidance (js/wgsl/herds.js main: herdAvoid) may draw a beast from the closed-form place
// evaluateHerdStateAt gives it. The step sums that offset frame by frame from the bodies about the beast and nothing
// reads it back, so JavaScript can only bound it: nothing for a vehicle or a hitched beast, which the step never moves
// aside; a loose beast's clamp; and no bound along its way for a street mount, whose waits are summed too (aside it
// keeps within HERD_MOUNT_AVOID_ASIDE_M of the way's middle, or the way's half width where that is more).
export function herdAvoidSlack(seeds, idx) {
  const so = idx * HERD_SEED_FLOATS, roamR = seeds[so + 2];
  const species = Math.round(seeds[so + 6] || 0);
  if (species === 12 || species === 13 || species === 16 || species === 17) return 0;
  if (roamR <= -10) return Infinity;
  if (((species >= 4 && species <= 6) || species === 14) || (roamR < 0 && seeds[so + 4] < 1)) return 0;
  return Math.max(Math.abs(roamR) + HERD_AVOID_BEYOND_ROAM_M, HERD_AVOID_LEAST_M);
}

const HERD_REACH_CELL_M = 64, HERD_REACH_CELLS_MOST = 1024;
const herdReachKey = (cx, cz) => (cx + 65536) * 131072 + cz + 65536;

// Where the step may draw each beast that no shot has started running, laid once into cells of the ground: its
// closed-form path (its roam about its anchor; its road or its way from end to end, and as far aside as it goes)
// widened by herdAvoidSlack. A shot asks the cells it sweeps (herdShotNear), never the whole herd. `wide` are the few
// too far-flung to lay; `astray` (beast -> the clock when a shot last came near) are those a shot may have started,
// which leave these bounds until the stampede is over.
export function herdShotReach(seeds, routes, astray = new Map()) {
  const count = Math.floor((seeds?.length ?? 0) / HERD_SEED_FLOATS);
  const cells = new Map(), wide = [];
  let last = -1, lx0 = 0, lx1 = 0, lz0 = 0, lz1 = 0;
  const lay = (idx, ax, az, bx, bz, pad) => {
    const cx0 = Math.floor((Math.min(ax, bx) - pad) / HERD_REACH_CELL_M), cx1 = Math.floor((Math.max(ax, bx) + pad) / HERD_REACH_CELL_M);
    const cz0 = Math.floor((Math.min(az, bz) - pad) / HERD_REACH_CELL_M), cz1 = Math.floor((Math.max(az, bz) + pad) / HERD_REACH_CELL_M);
    // The next piece of a path most often lies in the cells of the last.
    if (idx === last && cx0 === lx0 && cx1 === lx1 && cz0 === lz0 && cz1 === lz1) return;
    last = idx; lx0 = cx0; lx1 = cx1; lz0 = cz0; lz1 = cz1;
    if (!((cx1 - cx0 + 1) * (cz1 - cz0 + 1) <= HERD_REACH_CELLS_MOST) || Math.max(-cx0, cx1, -cz0, cz1) > 65535) {
      if (wide[wide.length - 1] !== idx) wide.push(idx);
      return;
    }
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const key = herdReachKey(cx, cz);
        let list = cells.get(key);
        if (!list) cells.set(key, list = []);
        if (list[list.length - 1] !== idx) list.push(idx);
      }
    }
  };
  // A line of `n` points of four floats from `at`, z `zAt` floats after x, laid in pieces no longer than a cell.
  const layPath = (idx, at, n, zAt, pad) => {
    if (!(n >= 2) || !(pad >= 0) || at + n * 4 > routes.length) { wide.push(idx); return; }
    for (let k = 0; k + 1 < n; k++) {
      const a = at + k * 4, b = a + 4;
      const ax = routes[a], az = routes[a + zAt], dx = routes[b] - ax, dz = routes[b + zAt] - az;
      const pieces = Math.min(4096, Math.ceil(Math.hypot(dx, dz) / HERD_REACH_CELL_M)) || 1;
      for (let p = 0; p < pieces; p++) {
        const u = p / pieces, v = (p + 1) / pieces;
        lay(idx, ax + dx * u, az + dz * u, ax + dx * v, az + dz * v, pad);
      }
    }
  };
  for (let idx = 0; idx < count; idx++) {
    const so = idx * HERD_SEED_FLOATS, roamR = seeds[so + 2], slack = herdAvoidSlack(seeds, idx);
    const rh = Math.round(seeds[so]) * 4;
    if (roamR >= 0) {
      // Its roam: within roamR on each of two axes turned to its flock's heading.
      lay(idx, seeds[so], seeds[so + 1], seeds[so], seeds[so + 1], Math.SQRT2 * roamR + slack);
    } else if (!routes || !(rh >= 0)) {
      wide.push(idx);
    } else if (roamR <= -10) {
      // A street mount: its way, and as far aside as its lane or a monument in it sends it.
      const n = Math.round(routes[rh]);
      let half = 0;
      for (let k = 0; k < n && rh + 12 + k * 4 <= routes.length; k++) half = Math.max(half, unpackRouteHalfWidthSlope(routes[rh + 11 + k * 4])[0]);
      layPath(idx, rh + 8, n, 2, Math.max(half * Math.max(1, Math.abs(routes[rh + 6])), HERD_MOUNT_AVOID_ASIDE_M));
    } else {
      // A traveller: its road, and its place in the file aside of it (a loose one wanders 1.1 m more; a draft beast
      // broken from a shattered hitch veers to 1.45 of its own).
      const aside = Math.abs(seeds[so + 7] || 0);
      layPath(idx, rh + 4, Math.round(routes[rh + 2]), 1, Math.max(aside + 1.1, aside * 1.45) + slack);
    }
  }
  return { count, cells, wide, astray, near: [], seen: new Uint32Array(count), serial: 0 };
}

// The beasts a shot from `from` to `to` may strike or start (world places: `shift` is the world's offset from the
// seeds'): those laid within `margin` of it, the wide and the astray, in the herd's order. One scratch list, good
// until the next call.
export function herdShotNear(reach, from, to, shiftX = 0, shiftZ = 0, margin = HERD_STAMPEDE_RADIUS_M) {
  const { count, cells, seen, near } = reach;
  near.length = 0;
  if (++reach.serial > 0xffffffff) { seen.fill(0); reach.serial = 1; }
  const serial = reach.serial;
  const cx0 = Math.floor((Math.min(from[0], to[0]) - shiftX - margin) / HERD_REACH_CELL_M), cx1 = Math.floor((Math.max(from[0], to[0]) - shiftX + margin) / HERD_REACH_CELL_M);
  const cz0 = Math.floor((Math.min(from[2], to[2]) - shiftZ - margin) / HERD_REACH_CELL_M), cz1 = Math.floor((Math.max(from[2], to[2]) - shiftZ + margin) / HERD_REACH_CELL_M);
  if (!((cx1 - cx0 + 1) * (cz1 - cz0 + 1) <= HERD_REACH_CELLS_MOST)) {
    for (let idx = 0; idx < count; idx++) near.push(idx);
    return near;
  }
  const put = (idx) => {
    if (idx < count && seen[idx] !== serial) { seen[idx] = serial; near.push(idx); }
  };
  for (let cx = cx0; cx <= cx1; cx++) {
    for (let cz = cz0; cz <= cz1; cz++) cells.get(herdReachKey(cx, cz))?.forEach(put);
  }
  reach.wide.forEach(put);
  for (const idx of reach.astray.keys()) put(idx);
  return near.sort((a, b) => a - b);
}

// The astray whose stampede is over, as the step ends it: each is within its reach again, and calm.
function herdAstraySettle(astray, fates, t) {
  for (const [idx, since] of astray) {
    if (secondsSinceCPU(since, t) < HERD_STAMPEDE_SECONDS + 1) continue;
    const fo = idx * HERD_FATE_FLOATS;
    if (fates[fo] > 0.5 && fates[fo] < 1.5) fates[fo] = 0;
    astray.delete(idx);
  }
}

// Pure CPU shot sweep matching `HERDS_STEP_WGSL`: updates `fates` (felling/shattering struck targets
// and triggering 38 m near-miss stampedes) and returns the earliest bounding-volume impact for `gunnery-control.js`.
// Each beast is tested at its closed-form place. That is where the step draws a vehicle and a hitched beast; a loose
// beast or a street mount it draws up to herdAvoidSlack away, and only the step's own test, at the drawn place, fells
// or starts that one on screen. `only` (herdShotNear) lists the beasts to test in place of the whole herd, and `astray`
// (herdShotReach) is told whom the step may start.
export function sweepHerdHit(seeds, routes, fates, clock, elevationFn, from, to, radius = 0.08, only = null, astray = null) {
  const count = Math.floor((seeds?.length ?? 0) / HERD_SEED_FLOATS);
  if (!count || !from || !to) return null;
  const t = typeof clock === 'number' ? clock : (clock?.time ?? 0);
  const sx = to[0] - from[0], sy = to[1] - from[1], sz = to[2] - from[2];
  const segLen2 = sx * sx + sy * sy + sz * sz;
  const segLen = Math.sqrt(segLen2);

  let best = null;
  const tested = only ? only.length : count;
  for (let k = 0; k < tested; k++) {
    const idx = only ? only[k] : k;
    const fo = idx * HERD_FATE_FLOATS;
    if (fates && fates[fo] >= 1.5) continue;
    const st = evaluateHerdStateAt(seeds, routes, fates, idx, clock, elevationFn);
    if (!st || st.isBird) continue;

    let hitH = 0.90 * st.scale, hitR = 0.48 * st.scale;
    if (st.species === 1) { hitH = 1.52 * st.scale; hitR = 0.88 * st.scale; }
    else if (st.species === 2) { hitH = 0.72 * st.scale; hitR = 0.44 * st.scale; }
    else if (st.species === 3) { hitH = (st.hasTack ? 2.20 : 1.75) * st.scale; hitR = 0.86 * st.scale; }
    else if (st.species === 10) { hitH = 1.60 * st.scale; hitR = 0.62 * st.scale; }
    else if (st.species === 11) { hitH = 0.36 * st.scale; hitR = 0.22 * st.scale; }
    else if (st.species === 15) { hitH = 2.15 * st.scale; hitR = 0.94 * st.scale; }
    else if (st.isVehicle) { hitH = 2.02 * st.scale; hitR = 1.45 * st.scale; }

    const cx = st.x, cy = st.y + hitH * 0.5, cz = st.z;
    const tSeg = segLen2 > 1e-8
      ? Math.max(0, Math.min(1, ((cx - from[0]) * sx + (cy - from[1]) * sy + (cz - from[2]) * sz) / segLen2))
      : 0;
    const px = from[0] + sx * tSeg, py = from[1] + sy * tSeg, pz = from[2] + sz * tSeg;
    const dx = cx - px, dz = cz - pz;
    const dyBox = Math.max(0, st.y - py, py - (st.y + hitH));
    const dist = Math.hypot(dx, dyBox, dz);
    // Whom the step may start running: its test is at the drawn place, as far as the slack from this one.
    if (astray && !st.isVehicle && !st.isHitch && !st.isStreetMount) {
      const flat2 = sx * sx + sz * sz;
      const u = flat2 > 1e-8 ? Math.max(0, Math.min(1, ((cx - from[0]) * sx + (cz - from[2]) * sz) / flat2)) : 0;
      if (Math.hypot(cx - from[0] - sx * u, cz - from[2] - sz * u) < HERD_STAMPEDE_RADIUS_M + herdAvoidSlack(seeds, idx)) astray.set(idx, t);
    }

    if (dist <= hitR + radius) {
      let dirX = sx, dirZ = sz;
      if (Math.hypot(dirX, dirZ) <= 1e-4) { dirX = dx; dirZ = dz; }
      const dl = Math.hypot(dirX, dirZ) || 1;
      dirX /= dl; dirZ /= dl;

      if (fates && fo + 7 < fates.length) {
        fates[fo] = 2.0;
        fates[fo + 1] = t;
        fates[fo + 2] = dirX;
        fates[fo + 3] = dirZ;
        fates[fo + 4] = st.isVehicle ? st.anchorRolled : st.rolled;
        fates[fo + 5] = st.unshiftedZ;
        fates[fo + 6] = st.unshiftedX;
        fates[fo + 7] = st.yaw;
      }

      if (!best || tSeg < best.fraction) {
        const nxRaw = px - cx, nyRaw = py - cy, nzRaw = pz - cz;
        const nl = Math.hypot(nxRaw, nyRaw, nzRaw) || 1;
        const point = [px, py, pz];
        best = {
          fraction: tSeg,
          distance: tSeg * segLen,
          point,
          position: point,
          x: px,
          y: py,
          z: pz,
          normal: [nxRaw / nl, nyRaw / nl, nzRaw / nl],
          kind: st.isVehicle ? 'caravan' : 'livestock',
          species: st.species,
          herdIndex: idx,
          hitchBase: st.hitchBase,
        };
      }
    } else if (fates && !st.isVehicle && !st.isHitch && !st.isStreetMount && dist < HERD_STAMPEDE_RADIUS_M) {
      let fx = cx - px, fz = cz - pz;
      const fl = Math.hypot(fx, fz);
      if (fl > 1e-4) { fx /= fl; fz /= fl; }
      else { fx = Math.sin(st.yaw); fz = Math.cos(st.yaw); }
      if (fo + 7 < fates.length) {
        fates[fo] = 1.0;
        fates[fo + 1] = t;
        fates[fo + 2] = fx;
        fates[fo + 3] = fz;
        fates[fo + 4] = st.rolled;
        fates[fo + 5] = st.unshiftedZ;
        fates[fo + 6] = st.unshiftedX;
        fates[fo + 7] = st.yaw;
      }
    }
  }
  return best;
}

// The herds' programs: the step that stands every beast and writes its joints, the one cut's select and shadow, and
// the herds' material's view.
export function requestHerdsPipelines({ device, shader, format = 'rgba16float', samples = 4 }) {
  return requestOnce(device, `livestock herds continuum ${format} ${samples}`, async () => {
    // One module, two programs: `seen` copies every beast's body and fate as the last step left them, and `step` then
    // reads its neighbours and hitch from that copy while it writes this frame's (js/wgsl/herds.js herdSee, main).
    const [programs, view, [step, seen]] = await Promise.all([
      requestContinuumPrograms({ device, shader, shadowFormat: LAND_SHADOW_FORMAT }),
      requestContinuumView({ device, shader, material: HERD_CONTINUUM_MATERIAL_SPEC, format, samples }),
      shader(HERDS_STEP_WGSL, 'livestock herds step').then((module) => Promise.all([
        device.createComputePipelineAsync({ label: 'livestock herds step', layout: 'auto', compute: { module, entryPoint: 'main' } }),
        device.createComputePipelineAsync({ label: 'livestock herds seen', layout: 'auto', compute: { module, entryPoint: 'herdSee' } }),
      ])),
    ]);
    return { programs, view, step, seen };
  });
}

export async function createLivestockHerds({
  device,
  shader,
  format = 'rgba16float',
  samples = 4,
  frameUBO,
  landUniform,
  nearDomain,
  elevation,
  landShadowUniform,
  resources,
  clouds,
  initialHerds = null,
  initialBridges = null,
  isMobile = false,
}) {
  const B = GPUBufferUsage;
  const mkBuf = (label, data, usage) => {
    const buf = device.createBuffer({ label, size: Math.max(16, data.byteLength), usage: usage | B.COPY_DST });
    if (data.byteLength) device.queue.writeBuffer(buf, 0, data);
    return buf;
  };
  const [pipelines, atlas, livestockTex] = await Promise.all([
    requestHerdsPipelines({ device, shader, format, samples }),
    requestAnimalContinuumAtlas(device),
    requestLivestockTextures(device, { isMobile }),
  ]);
  const cloudGroup = clouds.bindVolume(pipelines.view.pipeline, 'shadow');
  const herdTypes = ANIMAL_CONTINUUM_TYPES.map((_, t) => t).filter((t) => t < HERD_SPECIES || t >= 10);

  const shotsBytes = new ArrayBuffer(HERD_SHOTS_WORDS * 4);
  const shotsU32 = new Uint32Array(shotsBytes);
  const shotsF32 = new Float32Array(shotsBytes);
  const shotsBuf = mkBuf('livestock shots', shotsU32, B.UNIFORM);
  const cpuFates = new Float32Array(MAX_HERDS * HERD_FATE_FLOATS);
  const fatesBuf = mkBuf('livestock fates', cpuFates, B.STORAGE);
  const cpuAvoid = new Float32Array(MAX_HERDS * 4);
  const avoidBuf = mkBuf('livestock avoid', cpuAvoid, B.STORAGE);
  // Each one's body, fate, and avoid state as the last step left them (HerdSeen: 2 body vec4f + fate + 1 avoid vec4f),
  // which the step reads its neighbours and coupled hitch delay from race-free.
  const seenBuf = device.createBuffer({ label: 'livestock seen', size: MAX_HERDS * (48 + HERD_FATE_FLOATS * 4), usage: B.STORAGE });
  const worldBodies = worldBodiesForDevice(device);
  const shotFlights = new Map();
  // The beasts a shot may have started running (herdShotReach), which outlive a change of seeds as their fates do.
  const astray = new Map();
  let shotsSentLastFrame = 0;
  let simClockSec = 0;

  const wantedBindings = new Set([0, 1, 2, 3, 4, 19, 20, 21, 24]);
  let activeResources = resources;
  let state = null;
  let pastureHerds = initialHerds;
  let activeBridges = initialBridges;
  let lastCaravans = null;
  let travellers = { routes: new Float32Array([0, 1, 0, 0]), seeds: new Float32Array(0), linkSlots: new Map() };
  let streetMounts = { routes: new Float32Array(0), seeds: new Float32Array(0), count: 0, caravanLinks: [] };
  // HerdConfig: count, a spare word, boardDay, daysPerSecond.
  const clock = new ArrayBuffer(16), clockU = new Uint32Array(clock), clockF = new Float32Array(clock);
  let clockDirty = true, lastClockDay = NaN, lastClockRate = NaN;

  const pendingRetire = new Set();
  const retireResource = (fn, immediate = false) => {
    if (!immediate && typeof device.queue?.onSubmittedWorkDone === 'function') {
      const run = () => { if (!pendingRetire.delete(run)) return; fn(); };
      pendingRetire.add(run);
      device.queue.onSubmittedWorkDone().then(run, run);
    } else {
      fn();
    }
  };
  const flushRetired = () => { for (const run of [...pendingRetire]) run(); };
  const makeStepGroup = (cfg, seeds, animals, routes) => device.createBindGroup({
    label: 'livestock step',
    layout: pipelines.step.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: frameUBO } },
      { binding: 1, resource: { buffer: landUniform } },
      { binding: 2, resource: { buffer: nearDomain } },
      { binding: 3, resource: elevation.createView() },
      { binding: 4, resource: { buffer: cfg } },
      { binding: 5, resource: { buffer: seeds } },
      { binding: 6, resource: { buffer: animals.records } },
      { binding: 7, resource: { buffer: animals.poses } },
      { binding: 8, resource: { buffer: atlas.rig } },
      { binding: 9, resource: { buffer: routes } },
      { binding: 10, resource: { buffer: shotsBuf } },
      { binding: 11, resource: { buffer: fatesBuf } },
      // The ground the land draws, which a beast is drawn standing on (js/continuum-ground.js).
      { binding: 12, resource: continuumGroundView(device) },
      { binding: 13, resource: { buffer: avoidBuf } },
      { binding: 14, resource: { buffer: worldBodies.buffer } },
      { binding: 15, resource: { buffer: seenBuf } },
    ],
  });

  function releaseState(immediate = false) {
    if (!state) return;
    const old = state;
    state = null;
    retireResource(() => {
      old.seeds.destroy();
      old.routes.destroy();
      old.cfg.destroy();
      old.animals.destroy();
    }, immediate);
  }

  function rebuildGroups() {
    if (!state) return;
    const baseEntries = activeResources.filter(([id]) => wantedBindings.has(id)).map(([binding, resource]) => ({ binding, resource }));
    baseEntries.push(
      { binding: 11, resource: livestockTex.view },
      { binding: 12, resource: livestockTex.sampler },
      { binding: 13, resource: livestockTex.detailView },
    );
    state.viewGroup = device.createBindGroup({ label: 'livestock herds', layout: pipelines.view.pipeline.getBindGroupLayout(0), entries: baseEntries });
  }

  function resetFatesRange(startIdx = 0, endIdx = MAX_HERDS) {
    const s = Math.max(0, Math.min(MAX_HERDS, startIdx));
    const e = Math.max(s, Math.min(MAX_HERDS, endIdx));
    if (e <= s) return;
    cpuFates.fill(0, s * HERD_FATE_FLOATS, e * HERD_FATE_FLOATS);
    device.queue.writeBuffer(
      fatesBuf,
      s * HERD_FATE_FLOATS * 4,
      cpuFates,
      s * HERD_FATE_FLOATS,
      (e - s) * HERD_FATE_FLOATS,
    );
    cpuAvoid.fill(0, s * 4, e * 4);
    device.queue.writeBuffer(avoidBuf, s * 16, cpuAvoid, s * 4, (e - s) * 4);
    for (const idx of astray.keys()) if (idx >= s && idx < e) astray.delete(idx);
  }

  function setHerds(herdData) {
    pastureHerds = herdData;
    resetFatesRange(0, MAX_HERDS);
    install();
  }
  function setCaravans(list, origin, bridges = activeBridges, options = null) {
    let brArg = bridges;
    let optArg = options;
    if (bridges && !Array.isArray(bridges) && typeof bridges === 'object') {
      optArg = bridges;
      brArg = bridges.bridges !== undefined ? bridges.bridges : activeBridges;
    }
    if (brArg !== undefined && brArg !== null) activeBridges = brArg;
    lastCaravans = list ? { list, origin, options: optArg || null } : null;
    travellers = caravanHerdSeeds(list, origin, activeBridges, optArg);
    if (state) resetFatesRange(state.pastureCount, MAX_HERDS);
    install();
  }
  function setStreetMounts(mountData, maybeRoutes) {
    let next;
    if (mountData instanceof Float32Array) {
      next = mountData.length
        ? { seeds: mountData, routes: maybeRoutes instanceof Float32Array ? maybeRoutes : new Float32Array(0), count: Math.floor(mountData.length / HERD_SEED_FLOATS), caravanLinks: [] }
        : { routes: new Float32Array(0), seeds: new Float32Array(0), count: 0, caravanLinks: [] };
    } else if (mountData?.seeds?.length || mountData?.caravanLinks?.length) {
      const seedsArr = mountData.seeds instanceof Float32Array ? mountData.seeds : new Float32Array(0);
      const routesArr = mountData.routes instanceof Float32Array ? mountData.routes : new Float32Array(0);
      next = {
        ...mountData,
        seeds: seedsArr,
        routes: routesArr,
        count: mountData.count ?? Math.floor(seedsArr.length / HERD_SEED_FLOATS),
        caravanLinks: Array.isArray(mountData.caravanLinks) ? mountData.caravanLinks : [],
      };
    } else {
      next = { routes: new Float32Array(0), seeds: new Float32Array(0), count: 0, caravanLinks: [] };
    }
    const hadLinks = (streetMounts.caravanLinks?.length ?? 0) > 0;
    const hasLinks = (next.caravanLinks?.length ?? 0) > 0;
    if (next.seeds.length === 0 && streetMounts.seeds.length === 0 && !hadLinks && !hasLinks) return;
    streetMounts = next;
    if (state) resetFatesRange(state.pastureCount + state.caravanCount, MAX_HERDS);
    install();
  }
  function setBridges(bridges) {
    activeBridges = bridges || null;
    if (lastCaravans) {
      travellers = caravanHerdSeeds(lastCaravans.list, lastCaravans.origin, activeBridges, lastCaravans.options);
      install();
    }
  }
  function install() {
    const herdData = pastureHerds;
    const rawCount = herdData?.length ? Math.floor(herdData.length / HERD_SEED_FLOATS) : 0;
    const groundSrc = [];
    const birdSrc = [];
    for (let i = 0; i < rawCount; i++) {
      const sp = Math.round(herdData[i * HERD_SEED_FLOATS + 6] || 0);
      if (sp === 12 || sp === 13 || sp === 16 || sp === 17) birdSrc.push(i);
      else groundSrc.push(i);
    }
    const pickMobileSubset = (indices, frac) => {
      if (!isMobile || indices.length <= 1) return indices;
      const bySp = new Map();
      for (let k = 0; k < indices.length; k++) {
        const idx = indices[k];
        const sp = Math.round(herdData[idx * HERD_SEED_FLOATS + 6] || 0);
        let arr = bySp.get(sp);
        if (!arr) bySp.set(sp, arr = []);
        arr.push(idx);
      }
      const out = [];
      for (const arr of bySp.values()) {
        const keep = Math.max(1, Math.round(arr.length * frac));
        for (let k = 0; k < keep; k++) out.push(arr[k]);
      }
      return out;
    };
    const groundIdx = pickMobileSubset(groundSrc, 0.55);
    const birdIdx = pickMobileSubset(birdSrc, 0.55);

    const caravanSeedCount = Math.floor(travellers.seeds.length / HERD_SEED_FLOATS);
    const mountSeedCount = Math.floor(streetMounts.seeds.length / HERD_SEED_FLOATS);
    const caravanCount = Math.min(MAX_HERDS, caravanSeedCount);
    const mountCount = Math.min(Math.max(0, MAX_HERDS - caravanCount), mountSeedCount);
    const travelCount = caravanCount + mountCount;
    // Keep ground pasture + wild game + caravans + street mounts within WB_HERD_MAX (1536) at the front,
    // and place aerial birds (pigeons + gulls) at the tail where they skip ground collision and worldBodies writes.
    const birdReserve = Math.min(birdIdx.length, Math.max(0, MAX_HERDS - travelCount));
    const pastureCount = Math.min(groundIdx.length, Math.max(0, MAX_HERDS - travelCount - birdReserve));
    const groundCount = pastureCount + travelCount;
    const birdCount = Math.min(birdIdx.length, Math.max(0, MAX_HERDS - groundCount));
    const count = groundCount + birdCount;
    worldBodies.setHerdCount(groundCount);
    if (!count) {
      if (state) {
        state.count = 0;
        state.pastureCount = 0;
        state.caravanCount = 0;
        state.mountCount = 0;
        state.birdCount = 0;
        state.cpuSeeds = new Float32Array(0);
        state.cpuRoutes = travellers.routes;
        state.reach = null;
        state.animals.setCount(0);
      }
      return;
    }

    const baseRouteVec4s = Math.floor(travellers.routes.length / 4);
    let combinedRoutes = travellers.routes;
    if (mountCount > 0 && streetMounts.routes.length > 0) {
      combinedRoutes = new Float32Array(travellers.routes.length + streetMounts.routes.length);
      combinedRoutes.set(travellers.routes, 0);
      combinedRoutes.set(streetMounts.routes, travellers.routes.length);
    }

    const sliceData = new Float32Array(count * HERD_SEED_FLOATS);
    for (let p = 0; p < pastureCount; p++) {
      const srcOff = groundIdx[p] * HERD_SEED_FLOATS;
      sliceData.set(herdData.subarray(srcOff, srcOff + HERD_SEED_FLOATS), p * HERD_SEED_FLOATS);
    }
    if (caravanCount) {
      sliceData.set(travellers.seeds.subarray(0, caravanCount * HERD_SEED_FLOATS), pastureCount * HERD_SEED_FLOATS);
      // Stamp linked townsfolk walkerIdx (from `caravanPeopleWaySeeds` via `buildStreetMountSeeds`) into anchor.w
      // so `HERDS_STEP_WGSL` publishes 1:1 GPU-phase-locked driver/drover/rider poses into WB_MOUNT_POSE_BASE.
      if (streetMounts.caravanLinks?.length && travellers.linkSlots?.size) {
        for (let i = 0; i < streetMounts.caravanLinks.length; i++) {
          const { linkKey, walkerIdx } = streetMounts.caravanLinks[i];
          if (!(walkerIdx >= 0 && walkerIdx < MAX_MOUNT_POSES)) continue;
          const slot = travellers.linkSlots.get(linkKey);
          if (slot === undefined || slot >= caravanCount) continue;
          const o = (pastureCount + slot) * HERD_SEED_FLOATS;
          const rawP = sliceData[o + 3];
          const basePhase = rawP - Math.floor(rawP);
          sliceData[o + 3] = (walkerIdx + 1) * 2 + basePhase;
        }
      }
    }
    if (mountCount) {
      const dstBase = (pastureCount + caravanCount) * HERD_SEED_FLOATS;
      sliceData.set(streetMounts.seeds.subarray(0, mountCount * HERD_SEED_FLOATS), dstBase);
      for (let m = 0; m < mountCount; m++) {
        sliceData[dstBase + m * HERD_SEED_FLOATS] += baseRouteVec4s;
      }
    }
    for (let b = 0; b < birdCount; b++) {
      const srcOff = birdIdx[b] * HERD_SEED_FLOATS;
      sliceData.set(herdData.subarray(srcOff, srcOff + HERD_SEED_FLOATS), (groundCount + b) * HERD_SEED_FLOATS);
    }

    clockU[0] = count;
    // Reuse persistent GPU buffers & animal continuum scene whenever existing capacity fits, updating via writeBuffer
    // instead of tearing down and recreating the scene on every townsfolk/street-mount refresh or caravan day turn.
    if (state && count <= state.animalsCap) {
      let rebindStep = false;
      if (sliceData.byteLength <= state.seeds.size) {
        device.queue.writeBuffer(state.seeds, 0, sliceData);
      } else {
        const oldSeeds = state.seeds;
        const nextBytes = Math.max(16, state.animalsCap * HERD_SEED_FLOATS * 4);
        const nextSeeds = device.createBuffer({ label: 'livestock seeds', size: nextBytes, usage: B.STORAGE | B.COPY_DST });
        device.queue.writeBuffer(nextSeeds, 0, sliceData);
        state.seeds = nextSeeds;
        retireResource(() => oldSeeds.destroy());
        rebindStep = true;
      }
      if (combinedRoutes.byteLength <= state.routes.size) {
        if (combinedRoutes.byteLength) device.queue.writeBuffer(state.routes, 0, combinedRoutes);
      } else {
        const oldRoutes = state.routes;
        const nextBytes = Math.max(16, Math.ceil(Math.max(combinedRoutes.byteLength, state.routes.size * 1.5) / 16) * 16);
        const nextRoutes = device.createBuffer({ label: 'caravan routes', size: nextBytes, usage: B.STORAGE | B.COPY_DST });
        device.queue.writeBuffer(nextRoutes, 0, combinedRoutes);
        state.routes = nextRoutes;
        retireResource(() => oldRoutes.destroy());
        rebindStep = true;
      }
      device.queue.writeBuffer(state.cfg, 0, clock);
      clockDirty = false;
      state.animals.setCount(count);
      state.count = count;
      state.pastureCount = pastureCount;
      state.caravanCount = caravanCount;
      state.mountCount = mountCount;
      state.birdCount = birdCount;
      state.cpuSeeds = sliceData;
      state.cpuRoutes = combinedRoutes;
      state.reach = null;
      if (rebindStep) state.stepGroup = makeStepGroup(state.cfg, state.seeds, state.animals, state.routes);
      return;
    }

    releaseState();
    const animalsCap = Math.min(MAX_HERDS, Math.max(count, Math.ceil(count * 1.35) + 48));
    const seedsBytes = Math.max(16, animalsCap * HERD_SEED_FLOATS * 4);
    const seeds = device.createBuffer({ label: 'livestock seeds', size: seedsBytes, usage: B.STORAGE | B.COPY_DST });
    device.queue.writeBuffer(seeds, 0, sliceData);
    const routes = mkBuf('caravan routes', combinedRoutes, B.STORAGE);
    const cfg = mkBuf('livestock config', clock, B.UNIFORM);
    clockDirty = false;
    // Every beast's record and joints, which the step writes and the one cut reads.
    const animals = createAnimalScene({ device, atlas, programs: pipelines.programs, view: pipelines.view, count: animalsCap, types: herdTypes, frame: frameUBO, shadowUniform: landShadowUniform, samples, label: 'livestock', profile: 'animals' });
    animals.setCount(count);

    const stepGroup = makeStepGroup(cfg, seeds, animals, routes);
    const seenGroup = device.createBindGroup({
      label: 'livestock seen',
      layout: pipelines.seen.getBindGroupLayout(0),
      entries: [
        { binding: 4, resource: { buffer: cfg } },
        { binding: 11, resource: { buffer: fatesBuf } },
        { binding: 13, resource: { buffer: avoidBuf } },
        { binding: 14, resource: { buffer: worldBodies.buffer } },
        { binding: 15, resource: { buffer: seenBuf } },
      ],
    });

    state = {
      count,
      animalsCap,
      pastureCount,
      caravanCount,
      mountCount,
      birdCount,
      seeds,
      routes,
      cfg,
      animals,
      cpuSeeds: sliceData,
      cpuRoutes: combinedRoutes,
      reach: null,
      stepGroup,
      seenGroup,
      viewGroup: null,
    };
    rebuildGroups();
  }

  function watchShot(from, to, best, projectile = null, land = null) {
    if (!state || !state.count || !from || !to) return null;
    const maxFrac = best && Number.isFinite(best.fraction) ? Math.max(0, Math.min(1, best.fraction)) : 1;
    const end = [
      from[0] + (to[0] - from[0]) * maxFrac,
      from[1] + (to[1] - from[1]) * maxFrac,
      from[2] + (to[2] - from[2]) * maxFrac,
    ];
    const radius = projectile?.sweepRadius ?? projectile?.radius ?? 0.08;
    const offset = land?.getWorldOffset?.() ?? { x: 0, z: 0 };
    // The broad phase, sure for wherever the step may have drawn a beast: a shot that sweeps no beast's reach is tested
    // against none here and is not sent to the step, whose few places are kept for the shots that do. The step's test
    // of those, at the drawn places, is the one that fells and starts beasts on screen; the sweep below, at their
    // closed-form places, says where the ball stops. Without the land the world's shift is not known here, and the
    // step, which has it, is sent the shot whatever this finds.
    state.reach ??= herdShotReach(state.cpuSeeds, state.cpuRoutes, astray);
    herdAstraySettle(astray, cpuFates, simClockSec);
    const near = herdShotNear(state.reach, from, end, offset.x, offset.z);
    if (near.length || typeof land?.getWorldOffset !== 'function') {
      const key = projectile ?? Symbol('shot');
      const prev = shotFlights.get(key);
      if (prev) {
        prev.end = end;
      } else if (shotFlights.size < HERD_SHOT_LIMIT) {
        shotFlights.set(key, { start: [from[0], from[1], from[2]], end, radius, time: simClockSec });
      }
    }
    if (!near.length) return null;

    const elevFn = typeof land?.surfaceHeight === 'function'
      ? (ux, uz) => land.surfaceHeight(ux + offset.x, uz + offset.z)
      : () => 2.0;
    const hit = sweepHerdHit(
      state.cpuSeeds,
      state.cpuRoutes,
      cpuFates,
      {
        time: simClockSec,
        boardDay: clockF[2],
        daysPerSecond: clockF[3],
        shiftX: offset.x,
        shiftZ: offset.z,
      },
      elevFn,
      from,
      end,
      radius,
      near,
      astray,
    );
    if (!hit) return null;
    const fullLen = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) || 1;
    const scaled = {
      ...hit,
      fraction: hit.fraction * maxFrac,
      distance: hit.fraction * maxFrac * fullLen,
    };
    if (best && typeof best === 'object' && scaled.fraction < (best.fraction ?? 1)) {
      Object.assign(best, scaled);
    }
    return scaled;
  }

  setHerds(initialHerds);

  const api = {
    get count() { return state?.count ?? 0; },
    get birds() { return state?.birdCount ?? 0; },
    get travellers() { return (travellers.seeds.length + streetMounts.seeds.length) / HERD_SEED_FLOATS; },
    get streetMounts() { return streetMounts.count ?? 0; },
    get activeCaravans() { return lastCaravans?.list ?? []; },
    get caravanOrigin() { return lastCaravans?.origin ?? null; },
    get fates() { return cpuFates; },
    setHerds,
    setCaravans,
    setStreetMounts,
    setBridges,
    watchShot,
    setSimClock(seconds) {
      if (Number.isFinite(seconds)) simClockSec = seconds;
    },
    setBoardClock(day, daysPerSecond) {
      const nextDay = Number.isFinite(day) ? day : 0;
      const nextRate = Number.isFinite(daysPerSecond) ? Math.max(0, daysPerSecond) : 0;
      if (nextDay === lastClockDay && nextRate === lastClockRate) return;
      lastClockDay = nextDay;
      lastClockRate = nextRate;
      clockF[2] = nextDay;
      clockF[3] = nextRate;
      clockDirty = true;
    },
    rebind(nextResources) {
      activeResources = nextResources;
      rebuildGroups();
    },
    encode(pass, timeSeconds = null) {
      if (Number.isFinite(timeSeconds)) simClockSec = timeSeconds;
      if (astray.size) herdAstraySettle(astray, cpuFates, simClockSec);
      if (!state || !state.count) return;
      if ((travellers.seeds.length || streetMounts.seeds.length) && clockDirty) {
        device.queue.writeBuffer(state.cfg, 8, clock, 8, 8);
        clockDirty = false;
      }
      const pendingCount = Math.min(HERD_SHOT_LIMIT, shotFlights.size);
      if (pendingCount > 0 || shotsSentLastFrame > 0) {
        shotsU32.fill(0, 0, 4);
        shotsU32[0] = pendingCount;
        let s = 0;
        for (const flight of shotFlights.values()) {
          if (s >= HERD_SHOT_LIMIT) break;
          const o = 4 + s * HERD_SHOT_FLOATS;
          shotsF32[o] = flight.start[0];
          shotsF32[o + 1] = flight.start[1];
          shotsF32[o + 2] = flight.start[2];
          shotsF32[o + 3] = flight.radius;
          shotsF32[o + 4] = flight.end[0];
          shotsF32[o + 5] = flight.end[1];
          shotsF32[o + 6] = flight.end[2];
          shotsF32[o + 7] = flight.time;
          s++;
        }
        shotFlights.clear();
        device.queue.writeBuffer(shotsBuf, 0, shotsU32, 0, 4 + pendingCount * HERD_SHOT_FLOATS);
        shotsSentLastFrame = pendingCount;
      }
      // Every beast as it was left, copied; then every beast placed, reading its neighbours from that copy; then every
      // beast cut: the cut reads the places the step has just written.
      const herdGroups = Math.ceil(state.count / 64);
      pass.setPipeline(pipelines.seen);
      pass.setBindGroup(0, state.seenGroup);
      pass.dispatchWorkgroups(herdGroups);
      pass.setPipeline(pipelines.step);
      pass.setBindGroup(0, state.stepGroup);
      pass.dispatchWorkgroups(herdGroups);
      state.animals.encode(pass);
    },
    // The view's four lists, one pipeline.
    draw(pass) {
      if (!state || !state.count) return;
      state.animals.draw(pass, state.viewGroup, cloudGroup);
    },
    // The main pass's indirect draws for the continuum census (js/continuum-census.js).
    continuumDraws() { return state && state.count ? state.animals.continuumDraws() : []; },
    // The beasts' scene of the one cut: their records, joints and the lists the cut fills.
    get animals() { return state?.animals ?? null; },
    // The beasts' cut for the land's shadow map, by the one cut's shadow program.
    drawShadow(pass) {
      if (!state || !state.count) return;
      state.animals.drawShadow(pass);
    },
    destroy() {
      if (ACTIVE_HERDS_BY_DEVICE.get(device) === api) ACTIVE_HERDS_BY_DEVICE.delete(device);
      worldBodies.setHerdCount(0);
      releaseState(true);
      flushRetired();
      shotsBuf.destroy();
      fatesBuf.destroy();
      avoidBuf.destroy();
      seenBuf.destroy();
    },
  };
  if (device && typeof device === 'object') {
    ACTIVE_HERDS_BY_DEVICE.set(device, api);
  }
  return api;
}
