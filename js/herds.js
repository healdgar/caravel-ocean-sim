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
import { ROUTE_STEP_M, WALKER_WORDS, bridgeSurfaceAt, bridgeDeckYAt, packRouteHalfWidthSlope, unpackRouteHalfWidthSlope } from './town-streets.js';
import { continuumGroundView } from './continuum-ground.js';
import { MAX_MOUNT_POSES, worldBodiesForDevice } from './world-bodies.js';
import {
  HERD_AVOID_BEYOND_ROAM_M,
  HERD_AVOID_LEAST_M,
  HERD_CONTINUUM_MATERIAL_SPEC,
  HERD_FATE_FLOATS,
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

export const MAX_HERDS = 1536;
export const CARAVAN_YOKE_AHEAD_M = 4.05;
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

function segmentNearBridge(ax, az, bx, bz, bridges) {
  if (!bridges || !bridges.length) return false;
  const minX = Math.min(ax, bx), maxX = Math.max(ax, bx);
  const minZ = Math.min(az, bz), maxZ = Math.max(az, bz);
  for (const b of bridges) {
    if (!b || b.collapsed) continue;
    const reach = (b.length || 12) * 0.65 + Math.max(b.ramps?.neg?.run || 0, b.ramps?.pos?.run || 0, 2) + 12;
    if (b.x >= minX - reach && b.x <= maxX + reach && b.z >= minZ - reach && b.z <= maxZ + reach) return true;
  }
  return false;
}

function pointOnCollapsedBridge(wx, wz, bridges) {
  if (!bridges || !bridges.length) return false;
  for (const b of bridges) {
    if (!b?.collapsed) continue;
    const reach = Math.max(7, (b.length || 12) * 0.48);
    if (Math.hypot(wx - b.x, wz - b.z) <= reach) return true;
  }
  return false;
}

function bridgeAxis(b) {
  const ux = Number.isFinite(b?.ux) ? b.ux : 0;
  const uz = Number.isFinite(b?.uz) ? b.uz : 0;
  const len = Math.hypot(ux, uz);
  return len > 1e-6 ? [ux / len, uz / len] : [0, 1];
}

function evalBridgeDeckAt(b, ux, uz, wx, wz, extraAcross = 0) {
  const dx = wx - (b.x || 0), dz = wz - (b.z || 0);
  const halfLen = (b.length || 12) * 0.5;
  const maxRampRun = Math.max(b.ramps?.neg?.run || 0, b.ramps?.pos?.run || 0, 2.0);
  const signedAlong = dx * ux + dz * uz;
  const along = Math.abs(signedAlong);
  if (along > halfLen + maxRampRun + 1.8) return null;
  const signedAcross = -dx * uz + dz * ux;
  const across = Math.abs(signedAcross);
  const deckTopOff = b.isStone ? 0.10 : 0.06;
  const railInset = b.isStone ? 0.42 : 0.24;
  const deckHalfW = Math.max(0.85, (b.halfWidth || 1.6) - (b.isStone ? 0.05 : 0.08));
  if (across > deckHalfW + extraAcross) return null;
  let y = -Infinity;
  const endRamp = signedAlong >= 0 ? b.ramps?.pos : b.ramps?.neg;
  const s = along - halfLen;
  if (along <= halfLen) {
    y = (!b.isStone && !endRamp && along > halfLen - 1.05) ? (b.deckY - 0.02) : (b.deckY + deckTopOff);
  }
  if (endRamp && s >= -0.35 && s <= endRamp.run + 0.65) {
    const tRamp = Math.max(0, Math.min(1.06, (s + 0.25) / Math.max(0.5, endRamp.run)));
    const rampY = b.deckY + deckTopOff - tRamp * endRamp.drop;
    if (rampY > y) y = rampY;
  } else if (!endRamp && s > 0 && s <= 1.6) {
    const sillY = b.deckY + (b.isStone ? 0.10 : -0.02) - 0.26 * (s / 1.6);
    if (sillY > y) y = sillY;
  }
  if (!(y > 0.25)) return null;
  return {
    y,
    bridge: b,
    halfWidth: Math.max(0.45, (b.halfWidth || 1.6) - railInset),
    deckHalfWidth: deckHalfW,
    signedAlong,
    signedAcross,
    across,
    onRamp: s > 0 && Boolean(endRamp),
  };
}

// Query bridge deck/ramp surface with a widened capture corridor (`extraAcross` m past deckHalfW) so road polylines
// slightly offset from bridge centerlines snap cleanly onto the bridge planks inside handrails instead of dropping
// into elevated riverbeds beneath the bridge beams.
function bridgeCorridorAt(wx, wz, bridges, bridgeAt = null, extraAcross = 2.4) {
  if (bridges?.length) {
    let best = null, bestAcross = Infinity;
    for (let i = 0; i < bridges.length; i++) {
      const b = bridges[i];
      if (!b || b.collapsed || !Number.isFinite(b.deckY)) continue;
      const [ux, uz] = bridgeAxis(b);
      const hit = evalBridgeDeckAt(b, ux, uz, wx, wz, extraAcross);
      if (hit && hit.across < bestAcross) {
        bestAcross = hit.across;
        best = hit;
      }
    }
    if (best) return best;
  }
  const direct = typeof bridgeAt === 'function' ? bridgeAt(wx, wz) : null;
  if (direct && !direct.bridge?.collapsed && Number.isFinite(direct.y) && direct.y > 0.25) {
    if (direct.bridge) {
      const [ux, uz] = bridgeAxis(direct.bridge);
      const dx = wx - (direct.bridge.x || 0), dz = wz - (direct.bridge.z || 0);
      const signedAlong = dx * ux + dz * uz;
      const signedAcross = -dx * uz + dz * ux;
      return { ...direct, signedAlong, signedAcross, across: Math.abs(signedAcross) };
    }
    return direct;
  }
  return null;
}

// Snap a bridge point cleanly inside handrails (`marginFromRail` clear of handrail posts so wheels/oxen/horses fit).
function snapBridgePoint(wx, wz, br, marginFromRail = 0.95) {
  const b = br?.bridge;
  if (!b) return [wx, wz, 0];
  const [ux, uz] = bridgeAxis(b);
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
    }
  }
  return false;
}

// Sanitize a caravan polyline: subdivide finely near bridges and rivers, truncate at collapsed bridges, snap bridge
// waypoints cleanly onto the bridge centerline inside handrails, insert exact bridge entry/exit boundary samples
// (preventing 0 <-> deckY ramp sweeping beneath planks), and reject unbridged off-bridge wet/elevated-river runs.
function buildSanitizedCaravanRoute(points, origin, bridges, { heightAt = null, inlandWaterAt = null, bridgeAt = null, marginFromRail = 0.95 } = {}) {
  const hasBridges = Boolean(bridges?.length) || typeof bridgeAt === 'function';
  const checkWater = typeof heightAt === 'function' || typeof inlandWaterAt === 'function';
  const n = Math.floor((points?.length ?? 0) / 2);
  if (n < 2) return null;

  const raw = [];
  for (let k = 0; k < n; k++) {
    const x = origin.x + points[k * 2], z = origin.z + points[k * 2 + 1];
    if (bridges?.length && pointOnCollapsedBridge(x, z, bridges)) break;
    if (raw.length) {
      const p = raw[raw.length - 1];
      const step = Math.hypot(x - p[0], z - p[1]);
      if (step < 0.05) continue;
      const nearBr = bridges?.length ? segmentNearBridge(p[0], p[1], x, z, bridges) : false;
      const subStep = nearBr ? 1.5 : (checkWater && step > 4.0 ? 3.5 : 0);
      if (subStep > 0 && step > subStep * 1.15) {
        const steps = Math.ceil(step / subStep);
        let truncated = false;
        for (let s = 1; s < steps; s++) {
          const u = s / steps;
          const ix = p[0] + (x - p[0]) * u;
          const iz = p[1] + (z - p[1]) * u;
          if (bridges?.length && pointOnCollapsedBridge(ix, iz, bridges)) { truncated = true; break; }
          raw.push([ix, iz]);
        }
        if (truncated) break;
      }
    }
    raw.push([x, z]);
  }
  if (raw.length < 2) return null;

  const evalPoint = (wx, wz) => {
    const br = hasBridges ? bridgeCorridorAt(wx, wz, bridges, bridgeAt) : null;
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
    const cur = evalPoint(raw[i][0], raw[i][1]);
    if (i > 0 && hasBridges) {
      const prev = evaluated[evaluated.length - 1];
      if (prev.onBridge !== cur.onBridge) {
        let lo = 0, hi = 1;
        let loEv = prev, hiEv = cur;
        for (let it = 0; it < 5; it++) {
          const mid = 0.5 * (lo + hi);
          const mx = prev.rx + (cur.rx - prev.rx) * mid;
          const mz = prev.rz + (cur.rz - prev.rz) * mid;
          const ev = evalPoint(mx, mz);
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

  const pts = [];
  let along = 0;
  for (let i = bestFrom; i <= bestTo; i++) {
    const e = evaluated[i];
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
  return { pts, totalLen: along };
}

const CARAVAN_FIRST_NAMES = Object.freeze([
  'Afonso', 'Diogo', 'Fernão', 'Gaspar', 'Gonçalo', 'Henrique', 'João', 'Lourenço',
  'Manuel', 'Martim', 'Nuno', 'Pedro', 'Rui', 'Simão', 'Tomé', 'Vasco',
]);
const CARAVAN_SURNAMES = Object.freeze([
  'Alves', 'Borges', 'Cardoso', 'Dias', 'Esteves', 'Ferreira', 'Gomes', 'Lopes',
  'Martins', 'Mendes', 'Nunes', 'Pereira', 'Pires', 'Ribeiro', 'Rodrigues', 'Sousa',
]);

function caravanPersonName(key, salt) {
  const fIdx = Math.floor(caravanHash(key, salt * 13 + 3) * CARAVAN_FIRST_NAMES.length) % CARAVAN_FIRST_NAMES.length;
  const sIdx = Math.floor(caravanHash(key, salt * 13 + 7) * CARAVAN_SURNAMES.length) % CARAVAN_SURNAMES.length;
  return { name: CARAVAN_FIRST_NAMES[fIdx], surname: CARAVAN_SURNAMES[sIdx] };
}

function caravanKeyHash(keyStr) {
  return [...String(keyStr ?? 'road')].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) | 0, 7);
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

  const routes = [], seeds = [], linkSlots = new Map();
  const items = list ?? [];
  for (let ci = 0; ci < items.length; ci++) {
    const c = items[ci];
    const isRider = c?.mode === 'rider' || c?.mounted === true;
    if ((c?.mode !== 'cart' && !isRider) || !(c.points?.length >= 4) || !(c.arrive > c.depart)) continue;
    const sanitized = buildSanitizedCaravanRoute(c.points, origin, brList, {
      heightAt,
      inlandWaterAt,
      bridgeAt,
      marginFromRail: isRider ? 0.55 : 1.05,
    });
    if (!sanitized) continue;
    const { pts, totalLen } = sanitized;
    const header = routes.length / 4;
    routes.push(c.depart, c.arrive, pts.length, totalLen);
    for (const p of pts) routes.push(p.x, p.z, p.along, p.deckY);
    const key = caravanKeyHash(c.key ?? 'road');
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
      for (let k = 0; k < head; k++) {
        const u = caravanHash(key, k * 3 + 1), w = caravanHash(key, k * 3 + 2);
        if (k === 0) linkSlots.set(`${baseLinkKey}:d0`, seeds.length / HERD_SEED_FLOATS);
        seeds.push(header, 1.2 + k * 1.5 + u * 1.2, roamSentinel, caravanHash(key, k * 3 + 3), 1 + w, 0.9 + u * 0.2, drove, (w - 0.5) * 4.2);
      }
      continue;
    }

    const tint = ((CARAVAN_CARGO_TINT[c.good] ?? Math.floor(caravanHash(key, 99) * 8)) + 0.5) / 8;
    const vehicleCount = Math.max(1, c.carts | 0);
    for (let k = 0; k < vehicleCount; k++) {
      const { vehicleSpecies, draftSpecies } = chooseRoadVehicleArchetype(String(c.good ?? ''), key, k);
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
  return { routes: new Float32Array(routes.length ? routes : [0, 1, 0, 0]), seeds: new Float32Array(seeds), header: HERD_ROUTE_HEADER, linkSlots };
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
export function caravanRiderWaySeeds(list, origin, bridges = null, { heightAt = null, inlandWaterAt = null, bridgeAt = null, indigenous = false } = {}) {
  if (indigenous) {
    return {
      samples: new Float32Array(0),
      walkers: new Float32Array(0),
      people: 0,
      souls: [],
      mountSeeds: { routes: new Float32Array(0), seeds: new Float32Array(0), count: 0, walkerIndices: [], caravanLinks: [] },
    };
  }
  const sampleArr = [], walkerBuf = [], souls = [];
  for (const c of list ?? []) {
    const isRider = c?.mode === 'rider' || c?.mounted === true;
    if (!isRider || !(c.points?.length >= 4)) continue;
    const sanitized = buildSanitizedCaravanRoute(c.points, origin, bridges, {
      heightAt,
      inlandWaterAt,
      bridgeAt,
      marginFromRail: 0.55,
    });
    if (!sanitized) continue;
    const resampled = resampleCaravanWaySamples(sanitized, { heightAt, defaultHalfWidth: 0.65 });
    if (!resampled || resampled.count < 3) continue;
    const first = sampleArr.length / 4;
    for (let i = 0; i < resampled.samples.length; i++) sampleArr.push(resampled.samples[i]);
    const key = caravanKeyHash(c.key ?? 'envoy');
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
// Merge into `port.streets` with `mergeStreetPeople(port.streetsTown, caravanPeople)` before `townsfolk.refresh(port)`.
export function caravanPeopleWaySeeds(list, origin, bridges = null, { heightAt = null, inlandWaterAt = null, bridgeAt = null, indigenous = false } = {}) {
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
  const sampleArr = [], walkerBuf = [], souls = [], caravanLinkKeys = [];
  let drivers = 0, riders = 0;
  const items = list ?? [];
  for (let ci = 0; ci < items.length; ci++) {
    const c = items[ci];
    const isRider = c?.mode === 'rider' || c?.mounted === true;
    if ((c?.mode !== 'cart' && !isRider) || !(c.points?.length >= 4) || !(c.arrive > c.depart)) continue;
    const sanitized = buildSanitizedCaravanRoute(c.points, origin, bridges, {
      heightAt,
      inlandWaterAt,
      bridgeAt,
      marginFromRail: isRider ? 0.55 : 1.05,
    });
    if (!sanitized) continue;
    const resampled = resampleCaravanWaySamples(sanitized, { heightAt, defaultHalfWidth: 0.65 });
    if (!resampled || resampled.count < 2) continue;
    const first = sampleArr.length / 4;
    for (let i = 0; i < resampled.samples.length; i++) sampleArr.push(resampled.samples[i]);

    const key = caravanKeyHash(c.key ?? 'road');
    const baseLinkKey = `${c.key ?? 'road'}@${ci}`;
    const pushWalker = ({ speed, mounted, lookSalt, age, sex, linkKey, soul }) => {
      const one = new ArrayBuffer(WALKER_WORDS * 4);
      const wf = new Float32Array(one), wu = new Uint32Array(one);
      wu[0] = first;
      wu[1] = resampled.count;
      wf[2] = (((Number(c.phaseOffset) || caravanHash(key, lookSalt + 3)) % 1) + 1) % 1;
      wf[3] = speed;
      wf[4] = 0;
      wf[5] = 0;
      wf[6] = 0;
      wf[7] = 0;
      wf[8] = resampled.lengthM;
      wf[9] = 0; // Always abroad whenever the GPU caravan vehicle/mount is active on the road
      wu[10] = Math.floor(caravanHash(key, lookSalt + 19) * 0xffff);
      const sexBit = sex === 'f' ? 1 : 0;
      const ageByte = Math.max(16, Math.min(72, Math.round(age))) & 0xff;
      wu[11] = sexBit | 2 | 4 | CARAVAN_POSE_FLAG | (mounted ? STREET_MOUNT_FLAG : 0) | (ageByte << 8);
      walkerBuf.push(wu);
      souls.push({ ...soul, caravanLinkKey: linkKey, caravanKey: c.key ?? null });
      caravanLinkKeys.push(linkKey);
    };

    if (isRider) {
      const riderCount = Math.max(1, Math.min(8, Math.round(c.riders || c.qty || 1)));
      for (let r = 0; r < riderCount; r++) {
        const fallback = caravanPersonName(key, r + 101);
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
      const person = caravanPersonName(key, 37);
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
      const { vehicleSpecies } = chooseRoadVehicleArchetype(goodName, key, k);
      const person = caravanPersonName(key, k * 11 + 5);
      const age = 24 + Math.floor(caravanHash(key, k * 17 + 29) * 30);
      const role = vehicleSpecies === 5 ? 'coachman' : (vehicleSpecies === 6 ? 'carter' : 'wagoner');
      const there = vehicleSpecies === 5
        ? `driving a merchant coach`
        : (vehicleSpecies === 6 ? `driving an ox-cart of ${goodName}` : `driving a covered wain of ${goodName}`);
      pushWalker({
        speed: 0.92,
        mounted: false,
        lookSalt: k * 13 + 3,
        age,
        sex: 'm',
        linkKey: `${baseLinkKey}:v${k}`,
        soul: {
          id: 1_900_000 + Math.abs(key % 80_000) + k,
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

  const walkerWords = new Uint32Array(walkerBuf.length * WALKER_WORDS);
  walkerBuf.forEach((wu, idx) => walkerWords.set(wu, idx * WALKER_WORDS));
  return {
    samples: new Float32Array(sampleArr),
    walkers: new Float32Array(walkerWords.buffer),
    people: walkerBuf.length,
    drivers,
    riders,
    souls,
    caravanLinkKeys,
  };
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
  const species = Math.min(HERD_SPECIES - 1, Math.max(0, Math.round(seeds[so + 6] || 0)));
  const traitW = seeds[so + 7] || 0;
  const isVehicle = species >= 4;
  const hasTack = species === 3 && rawTraitX >= 10;
  const isStreetMount = roamR <= -10;
  const travelling = roamR < 0 && !isStreetMount;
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
    const basePace = hasTack ? 2.85 : 0.92;
    const paceFloor = Math.max(0, basePace - calSpeed);
    const cycle = Math.max(total + 48, 1);
    const rawDist = phaseShare * total + paceFloor * t;
    const wrappedDist = rawDist - cycle * Math.floor(rawDist / cycle);
    const headDist = calSpeed < basePace && total > 1 ? wrappedDist : phaseShare * total;

    const wander = !isHitch && !hasTack ? 1 : 0;
    const behind = anchorY + wander * 0.9 * Math.sin(t * 0.11 + phase * 3);
    anchorRolled = headDist - behind;
    const yokeRolled = anchorRolled + CARAVAN_YOKE_AHEAD_M;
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
            rolled = fates[vfo + 4] + CARAVAN_YOKE_AHEAD_M + Math.min(boltAge, 32) * 4.4;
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
          anchorRolled = fates[hfo + 4] - CARAVAN_YOKE_AHEAD_M;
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
      const topSpeed = species === 3 ? 6.4 : 4.5;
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
  if (roamR <= -10) return Infinity;
  if (Math.round(seeds[so + 6] || 0) >= 4 || (roamR < 0 && seeds[so + 4] < 1)) return 0;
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
    if (!st) continue;

    let hitH = 0.90 * st.scale, hitR = 0.48 * st.scale;
    if (st.species === 1) { hitH = 1.52 * st.scale; hitR = 0.88 * st.scale; }
    else if (st.species === 2) { hitH = 0.72 * st.scale; hitR = 0.44 * st.scale; }
    else if (st.species === 3) { hitH = (st.hasTack ? 2.20 : 1.75) * st.scale; hitR = 0.86 * st.scale; }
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
  const herdTypes = ANIMAL_CONTINUUM_TYPES.map((_, t) => t).filter((t) => t < HERD_SPECIES);

  const shotsBytes = new ArrayBuffer(HERD_SHOTS_WORDS * 4);
  const shotsU32 = new Uint32Array(shotsBytes);
  const shotsF32 = new Float32Array(shotsBytes);
  const shotsBuf = mkBuf('livestock shots', shotsU32, B.UNIFORM);
  const cpuFates = new Float32Array(MAX_HERDS * HERD_FATE_FLOATS);
  const fatesBuf = mkBuf('livestock fates', cpuFates, B.STORAGE);
  const cpuAvoid = new Float32Array(MAX_HERDS * 4);
  const avoidBuf = mkBuf('livestock avoid', cpuAvoid, B.STORAGE);
  // Each one's body and fate as the last step left them (HerdSeen: its two vec4f of body and its fate), which the step
  // reads its neighbours from.
  const seenBuf = device.createBuffer({ label: 'livestock seen', size: MAX_HERDS * (32 + HERD_FATE_FLOATS * 4), usage: B.STORAGE });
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
    const caravanSeedCount = Math.floor(travellers.seeds.length / HERD_SEED_FLOATS);
    const mountSeedCount = Math.floor(streetMounts.seeds.length / HERD_SEED_FLOATS);
    const caravanCount = Math.min(MAX_HERDS, caravanSeedCount);
    const mountCount = Math.min(Math.max(0, MAX_HERDS - caravanCount), mountSeedCount);
    const travelCount = caravanCount + mountCount;
    const rawPasture = isMobile ? Math.round(rawCount * 0.55) : rawCount;
    const pastureCount = Math.min(rawPasture, Math.max(0, MAX_HERDS - travelCount));
    const count = pastureCount + travelCount;
    worldBodies.setHerdCount(count);
    if (!count) {
      if (state) {
        state.count = 0;
        state.pastureCount = 0;
        state.caravanCount = 0;
        state.mountCount = 0;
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
    if (pastureCount) sliceData.set(herdData.subarray(0, pastureCount * HERD_SEED_FLOATS), 0);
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
