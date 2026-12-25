// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// A port's ways along its waterfront, worked out once when its board's country is laid: the quays, moles, slipways
// and careening sheds js/board-waterfront.js lays (port.waterfront). Each door joins the ways by the cheapest walk over
// the ground, so ways merge as real ones do, and how many trips cross a stretch decides whether it is a street, a lane
// or a path. The town's own streets are its board's (paveCityStreets); a road leaves for the country only where the
// board lays none. The result is immutable: a distance field the land shader reads, and routes a compute pass walks.

import {
  CITY_TYPED_FLOATS, CITY_TYPES_PASSABLE, cityTypeGroundSolids, groundSolidHitLocal, pointInGroundSolid,
} from './old-world-buildings.js';

const CELL_M = 2;
// A deck that butts onto another, as a pier's head mole does, can be walked from one to the other.
const DECK_RUNS_ON_M = 1;
const SITE_MARGIN_M = 26;
const MOST_TOWN_RADIUS_M = 560;
const WALL_CLEARANCE_M = 1;
const DRY_GROUND_M = 0.35;
const NEAR_WALL_COST = 0.7;
const SLOPE_COST = 16;
const WORN_WAY_COST = 0.35;
const EXTRA_LINKS = 14;
const LINK_REACH_M = 130;
const LINK_DETOUR = 2.2;
const MOST_ROOM_CELLS = 4;
const ROAD_CELL_M = 8;
const ROAD_REACH_M = 800;
const ROADS = 2;
const ROAD_SEPARATION_RADIANS = 1.2;
const ROAD_WIDTH_M = 4.4;
const ROAD_MOST_GRADE = 0.28;
const ROAD_WANDER = 1.1;
export const STREET_FIELD_RANGE_M = 16;
export const STREET_FIELD_EDGE_M = 4;
const MOST_FIELD_SIZE = 2048;
export const ROAMING_FIELD_SPAN_M = 800;
export const ROAMING_FIELD_SIZE = 1024;
const FIELD_METRES_PER_TEXEL = 1;
export const ROUTE_STEP_M = 1.25;
export const WALKER_WORDS = 12;
// Bit 6 of Walker.flags: stationary/tending marketplace stall vendor standing behind their stall counter facing customers.
export const WALKER_VENDOR_FLAG = 64;
// Living-world work animation & held-tool bit layout packed into free upper bits 16..28 of Walker.flags (zero struct widening,
// preserving bits 8..15 cleanly for exact board age):
//   bits 16..19: workClipId (0=none, 1=CARRY, 2=WORK, 3=SWING, 4=PLOW, 5=STAFF)
//   bits 20..25: heldPropSlot (0=none, 1..12 catalog index into HELD_PROP_CATALOG)
//   bits 26..27: propAttach (0=hand_r, 1=two_hand_cradle, 2=hand_l, 3=upright_staff)
//   bit  28    : workWhileWalking (1 for stevedores/porters/shepherds/plowmen)
export const WALKER_WORK_CLIP_SHIFT = 16;
export const WALKER_PROP_SLOT_SHIFT = 20;
export const WALKER_PROP_ATTACH_SHIFT = 26;
export const WALKER_WORK_WALKING_BIT = 1 << 28;
export const WALKER_WORK_CLIP = Object.freeze({ NONE: 0, CARRY: 1, WORK: 2, SWING: 3, PLOW: 4, STAFF: 5 });
export const WALKER_PROP_ATTACH = Object.freeze({ HAND_R: 0, CRADLE: 1, HAND_L: 2, STAFF: 3 });
// 1-based held-prop catalog shared by board-folk, townsfolk GPU, and crewContinuumPropStand.
export const HELD_PROP_CATALOG = Object.freeze([
  null,
  'tool-hammer',        // 1
  'tool-scythe',        // 2
  'tool-hoe',           // 3
  'tool-axe',           // 4
  'tool-bread-peel',    // 5
  'tool-shepherd-crook',// 6
  'cargo-crate',        // 7
  'grain-sacks',        // 8
  'cloth-bale',         // 9
  'oak-barrel',         // 10
  'wicker-basket',      // 11
  'wooden-bucket',      // 12
]);
export function packWalkerWorkFlags(workClip = 0, heldPropSlot = 0, attach = 0, workWhileWalking = false) {
  return (
    ((workClip & 15) << WALKER_WORK_CLIP_SHIFT)
    | ((heldPropSlot & 63) << WALKER_PROP_SLOT_SHIFT)
    | ((attach & 3) << WALKER_PROP_ATTACH_SHIFT)
    | (workWhileWalking ? WALKER_WORK_WALKING_BIT : 0)
  ) >>> 0;
}
// Pack / unpack (halfWidth, crossSlope, onDeck) into a route sample's 4th float (backwards-compatible with raw halfWidth < 16).
// Bit layout above 16 (fits well inside exact 24-bit IEEE-754 f32 mantissa):
//   bits 0..8   (9b): halfWidth * 100 (0..5.11 m)
//   bits 9..19 (11b): (clamp(slope, -0.5, 0.5) + 0.5) * 1000 (0..1000)
//   bit  20     (1b): onDeck (1 = rigid architectural stone quay, timber pier, or bridge deck; skips terrain ground-lift)
export function packRouteHalfWidthSlope(hw, slope, onDeck = false) {
  if (!onDeck && Math.abs(slope) < 0.003) return hw;
  const hwCode = Math.max(0, Math.min(511, Math.round(hw * 100)));
  const slCode = Math.max(0, Math.min(1000, Math.round((Math.max(-0.5, Math.min(0.5, slope)) + 0.5) * 1000)));
  return 16 + (onDeck ? 1048576 : 0) + slCode * 512 + hwCode;
}
export function unpackRouteHalfWidthSlope(raw) {
  if (!Number.isFinite(raw)) return [0, 0, false];
  if (raw < 16) return [raw, 0, false];
  const v = Math.round(raw - 16);
  return [(v & 511) * 0.01, ((v >>> 9) & 2047) * 0.001 - 0.5, (v >>> 20) !== 0];
}
// Lazy 2D spatial grids for waterfront deck and bridge surface queries so high-frequency callers
// (terrain.groundSample, terrain.isOnDeckAt, board-folk route sampling, herds, armies) run in O(1)
// with fast global AABB rejection instead of scanning every quay/pier/bridge linearly on every probe.
const DECK_GRID_CELL_M = 32;
const BRIDGE_GRID_CELL_M = 48;
const GRID_KEY_OFF = 33554432; // 2^25 (~1e9 m at 32 m cells; 2^26 * 2^26 = 2^52 < MAX_SAFE_INTEGER)
const GRID_KEY_STRIDE = 67108864;
const deckGridKey = (cx, cz) => (cx + GRID_KEY_OFF) * GRID_KEY_STRIDE + (cz + GRID_KEY_OFF);
const waterfrontDeckCache = new WeakMap();
function waterfrontDeckIndex(waterfront) {
  let cached = waterfrontDeckCache.get(waterfront);
  if (cached && cached.len === waterfront.length) return cached;
  const cells = new Map();
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, count = 0;
  for (let i = 0; i < waterfront.length; i++) {
    const inst = waterfront[i];
    if (!inst || inst.deck == null) continue;
    const hw = (inst.width || 0) * 0.5 + 0.16;
    const hlRaw = (inst.length || 0) * 0.5;
    const hl = hlRaw + 0.18;
    const isQuay = inst.kind === 'quay';
    const rampRun = isQuay ? Math.min(4.8, hlRaw * 0.80) : 0;
    const flatEndZ = hlRaw - rampRun;
    const rampDrop = 1.05;
    const r = hw + hl;
    const x = inst.x || 0, z = inst.z || 0;
    const yaw = inst.yaw ?? 0;
    const rec = { x, z, hw, hl, flatEndZ, rampRun, rampDrop, r2: r * r, c: Math.cos(yaw), s: Math.sin(yaw), top: (inst.y || 0) + inst.deck };
    if (x - r < minX) minX = x - r;
    if (x + r > maxX) maxX = x + r;
    if (z - r < minZ) minZ = z - r;
    if (z + r > maxZ) maxZ = z + r;
    const x0 = Math.floor((x - r) / DECK_GRID_CELL_M), x1 = Math.floor((x + r) / DECK_GRID_CELL_M);
    const z0 = Math.floor((z - r) / DECK_GRID_CELL_M), z1 = Math.floor((z + r) / DECK_GRID_CELL_M);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const k = deckGridKey(cx, cz);
        let bucket = cells.get(k);
        if (!bucket) { bucket = []; cells.set(k, bucket); }
        bucket.push(rec);
      }
    }
    count++;
  }
  cached = { len: waterfront.length, count, minX, maxX, minZ, maxZ, cells };
  waterfrontDeckCache.set(waterfront, cached);
  return cached;
}
// Walkable architectural top height of any stone quay (including its 2.8 m landward stone apron ramp) or timber pier in `waterfront` at `(x, z)`, or -Infinity if none.
export function waterfrontDeckYAt(x, z, waterfront) {
  if (!waterfront?.length) return -Infinity;
  const idx = waterfrontDeckIndex(waterfront);
  if (!idx.count || x < idx.minX || x > idx.maxX || z < idx.minZ || z > idx.maxZ) return -Infinity;
  const bucket = idx.cells.get(deckGridKey(Math.floor(x / DECK_GRID_CELL_M), Math.floor(z / DECK_GRID_CELL_M)));
  if (!bucket) return -Infinity;
  let best = -Infinity;
  for (let i = 0; i < bucket.length; i++) {
    const rec = bucket[i];
    const dx = x - rec.x, dz = z - rec.z;
    if (dx * dx + dz * dz > rec.r2) continue;
    const lx = dx * rec.c - dz * rec.s, lz = dx * rec.s + dz * rec.c;
    if (Math.abs(lx) > rec.hw || lz < -rec.hl || lz > rec.hl) continue;
    const y = (rec.rampRun > 0 && lz > rec.flatEndZ)
      ? rec.top - Math.min(1, (lz - rec.flatEndZ) / rec.rampRun) * rec.rampDrop
      : rec.top;
    if (y > best) best = y;
  }
  return best;
}
const bridgeGridCache = new WeakMap();
function bridgeGridIndex(bridges) {
  let cached = bridgeGridCache.get(bridges);
  if (cached && cached.len === bridges.length) return cached;
  const cells = new Map();
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, count = 0;
  for (let i = 0; i < bridges.length; i++) {
    const b = bridges[i];
    if (!b || !Number.isFinite(b.deckY)) continue;
    const rawUx = Number.isFinite(b.ux) ? b.ux : 0, rawUz = Number.isFinite(b.uz) ? b.uz : 1;
    const uLen = Math.hypot(rawUx, rawUz);
    const ux = uLen > 1e-6 ? rawUx / uLen : 0, uz = uLen > 1e-6 ? rawUz / uLen : 1;
    const halfLen = (b.length || 12) * 0.5;
    const maxRampRun = Math.max(b.ramps?.neg?.run || 0, b.ramps?.pos?.run || 0, 2.0);
    const bound = halfLen + maxRampRun + 5.0;
    const deckTopOff = b.isStone ? 0.10 : 0.06;
    const railInset = b.isStone ? 0.42 : 0.24;
    const deckHalfW = Math.max(0.85, (b.halfWidth || 1.6) - (b.isStone ? 0.05 : 0.08));
    const rec = {
      b, ux, uz, halfLen, bound, deckTopOff,
      halfWidth: Math.max(0.45, (b.halfWidth || 1.6) - railInset),
      deckHalfW,
    };
    const bx = b.x || 0, bz = b.z || 0;
    if (bx - bound < minX) minX = bx - bound;
    if (bx + bound > maxX) maxX = bx + bound;
    if (bz - bound < minZ) minZ = bz - bound;
    if (bz + bound > maxZ) maxZ = bz + bound;
    const x0 = Math.floor((bx - bound) / BRIDGE_GRID_CELL_M), x1 = Math.floor((bx + bound) / BRIDGE_GRID_CELL_M);
    const z0 = Math.floor((bz - bound) / BRIDGE_GRID_CELL_M), z1 = Math.floor((bz + bound) / BRIDGE_GRID_CELL_M);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const k = deckGridKey(cx, cz);
        let bucket = cells.get(k);
        if (!bucket) { bucket = []; cells.set(k, bucket); }
        bucket.push(rec);
      }
    }
    count++;
  }
  cached = { len: bridges.length, count, minX, maxX, minZ, maxZ, cells };
  bridgeGridCache.set(bridges, cached);
  return cached;
}
// Physical deck & sloped approach-ramp surface query matching rendered 3D geometry in js/old-world-works.js
// (WORKS_FOOTBRIDGE, WORKS_FOOTBRIDGE_RAMP, WORKS_STONE_BRIDGE, WORKS_STONE_BRIDGE_RAMP) 1:1.
export function bridgeSurfaceAt(wx, wz, bridges, options = null) {
  if (!bridges || !bridges.length) return null;
  const idx = bridgeGridIndex(bridges);
  const captureMargin = Number.isFinite(options?.captureMargin) ? Math.max(0, options.captureMargin) : 0.28;
  const pad = Math.max(0, captureMargin - 0.28);
  if (!idx.count || wx < idx.minX - pad || wx > idx.maxX + pad || wz < idx.minZ - pad || wz > idx.maxZ + pad) return null;
  const bucket = idx.cells.get(deckGridKey(Math.floor(wx / BRIDGE_GRID_CELL_M), Math.floor(wz / BRIDGE_GRID_CELL_M)));
  if (!bucket) return null;
  let best = null;
  for (let i = 0; i < bucket.length; i++) {
    const rec = bucket[i];
    const b = rec.b;
    if (b.collapsed) continue;
    const dx = wx - b.x, dz = wz - b.z;
    if (Math.abs(dx) > rec.bound + pad || Math.abs(dz) > rec.bound + pad) continue;
    const signedAlong = dx * rec.ux + dz * rec.uz;
    const along = Math.abs(signedAlong);
    const signedAcross = -dx * rec.uz + dz * rec.ux;
    const across = Math.abs(signedAcross);
    if (across > rec.deckHalfW + captureMargin) continue;

    let y = -Infinity;
    const endRamp = signedAlong >= 0 ? b.ramps?.pos : b.ramps?.neg;
    const s = along - rec.halfLen;
    if (along <= rec.halfLen) {
      // Main span deck top (wooden planks +0.06 m, stone paving +0.10 m); small outer apron when no ramp overlaps.
      y = (!b.isStone && !endRamp && along > rec.halfLen - 1.05) ? (b.deckY - 0.02) : (b.deckY + rec.deckTopOff);
    }
    if (endRamp && s >= -0.35 && s <= endRamp.run + 0.65) {
      const tRamp = Math.max(0, Math.min(1.06, (s + 0.25) / Math.max(0.5, endRamp.run)));
      const rampY = b.deckY + rec.deckTopOff - tRamp * endRamp.drop;
      if (rampY > y) y = rampY;
    } else if (!endRamp && s > 0 && s <= 1.6) {
      // Short smooth threshold onto graded earthen embankment when no physical ramp was required.
      const sillY = b.deckY + (b.isStone ? 0.10 : -0.02) - 0.26 * (s / 1.6);
      if (sillY > y) y = sillY;
    }
    if (y > -1e5 && (!best || y > best.y)) {
      best = {
        y,
        bridge: b,
        halfWidth: rec.halfWidth,
        deckHalfWidth: rec.deckHalfW,
        signedAlong,
        signedAcross,
        across,
        onRamp: s > 0 && Boolean(endRamp),
      };
    }
  }
  return best;
}
export function bridgeDeckYAt(wx, wz, bridges) {
  return bridgeSurfaceAt(wx, wz, bridges)?.y ?? 0;
}
const WALKING_SPEEDS = [1.0, 1.55];
const INDOOR_SECONDS = [15, 80];
const PAUSE_SECONDS = 9;
const PAUSE_SHARE = 0.3;

// Of the waterfront's kinds (js/board-waterfront.js): what is walked on rather than round, what has no door, and the
// places in the open, where someone arriving stays in view rather than going indoors.
// A quay's turn (its wedge between two sections) is quay: walked on, doorless, its face behind the same parapet.
const QUAY_KINDS = new Set(['quay', 'quay-turn']);
const NOT_WALKED_ON = new Set(['pier', 'plaza', ...QUAY_KINDS]);
const WITHOUT_DOORS = new Set([...QUAY_KINDS]);
const OPEN_AIR = new Set(['pier', 'plaza', ...QUAY_KINDS, 'canoe']);
// How often people have business at a place. Anything else counts for two.
const PLACE_BUSINESS = Object.freeze({ pier: 3, slipway: 3, careening: 3, plaza: 4, house: 2 });
// People abroad at once at each size of town, before those indoors are taken off.
const TOWNSFOLK_BY_STAGE = Object.freeze({
  'citadel-metropolis': 520, 'fortified-port': 360, settlement: 220, outpost: 110,
  'sovereign-polity': 180, 'fortified-federation': 120, 'thriving-village': 100, 'epidemic-impacted': 40,
});
const TOWNSFOLK_DEFAULT = 90;

function seededRandom(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const smoothstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Lowest cost first. Stale entries are skipped by the caller.
class CostHeap {
  constructor() { this.cost = []; this.cell = []; }
  get size() { return this.cell.length; }
  clear() { this.cost.length = 0; this.cell.length = 0; }
  push(cost, cell) {
    const costs = this.cost, cells = this.cell;
    let i = cells.length;
    costs.push(cost); cells.push(cell);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (costs[up] <= cost) break;
      costs[i] = costs[up]; cells[i] = cells[up];
      i = up;
    }
    costs[i] = cost; cells[i] = cell;
  }
  pop() {
    const costs = this.cost, cells = this.cell, top = cells[0], cost = costs.pop(), cell = cells.pop();
    const n = cells.length;
    if (n) {
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= n) break;
        if (child + 1 < n && costs[child + 1] < costs[child]) child++;
        if (costs[child] >= cost) break;
        costs[i] = costs[child]; cells[i] = cells[child];
        i = child;
      }
      costs[i] = cost; cells[i] = cell;
    }
    return top;
  }
}

const NEIGHBOURS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];

function createGrid(minX, minZ, maxX, maxZ, cell) {
  const nx = Math.ceil((maxX - minX) / cell) + 1, nz = Math.ceil((maxZ - minZ) / cell) + 1, count = nx * nz;
  return {
    minX, minZ, cell, nx, nz, count,
    cost: new Float32Array(count).fill(Infinity),
    best: new Float64Array(count),
    from: new Int32Array(count),
    visit: new Uint32Array(count),
    run: 0,
    heap: new CostHeap(),
    x: (c) => minX + (c % nx) * cell,
    z: (c) => minZ + Math.floor(c / nx) * cell,
    at: (x, z) => {
      const i = Math.round((x - minX) / cell), j = Math.round((z - minZ) / cell);
      return i < 0 || j < 0 || i >= nx || j >= nz ? -1 : j * nx + i;
    },
  };
}
// Cheapest walks out from `sources` until `stop` accepts a cell, which is returned, or -1.
function flood(grid, sources, stop, stepCost = (c) => grid.cost[c], guardCorners = true) {
  const { nx, nz, best, from, visit, heap } = grid, run = ++grid.run;
  heap.clear();
  for (const c of sources) { best[c] = 0; from[c] = -1; visit[c] = run; heap.push(0, c); }
  while (heap.size) {
    const costHere = heap.cost[0], c = heap.pop();
    if (costHere > best[c]) continue;
    if (stop(c)) return c;
    const i = c % nx, j = Math.floor(c / nx);
    for (const [di, dj, length] of NEIGHBOURS) {
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue;
      const n = nj * nx + ni, step = stepCost(n);
      if (!Number.isFinite(step)) continue;
      // Do not cut the corner of something solid.
      if (guardCorners && length > 1 && (!Number.isFinite(stepCost(j * nx + ni)) || !Number.isFinite(stepCost(nj * nx + i)))) continue;
      const total = costHere + step * length;
      if (visit[n] !== run || total < best[n]) { visit[n] = run; best[n] = total; from[n] = c; heap.push(total, n); }
    }
  }
  return -1;
}
function walkBack(grid, end) {
  const path = [];
  for (let c = end; c !== -1; c = grid.from[c]) path.push(c);
  return path;
}

function localToWorld(inst, lx, lz) {
  const c = Math.cos(inst.yaw ?? 0), s = Math.sin(inst.yaw ?? 0);
  return { x: inst.x + lx * c + lz * s, z: inst.z - lx * s + lz * c };
}
function worldToLocal(inst, x, z) {
  const c = Math.cos(inst.yaw ?? 0), s = Math.sin(inst.yaw ?? 0), dx = x - inst.x, dz = z - inst.z;
  return { lx: dx * c - dz * s, lz: dx * s + dz * c };
}
// Unified physical 2D ground-solid index for a port: waterfront works (quay parapets minus pier gangways,
// slipways, careening sheds), all solid 3D city/village/castle buildings (houses, churches + bell towers, keeps,
// wall curtains, bastions, towers, gate piers — leaving gate archways and walkable decks open), and optionally
// market furniture. Shared by villagers, street mounts, road caravans/riders, armies, and the ashore captain.
const SOLIDS_SQUARE_M = 24;
let nextTownSolidsId = 1;
export function townSolids(port, margin = 0.8, { includeFurniture = false, includeCity = true, city = null, cityMargin = null } = {}) {
  const squares = new Map(), square = (i, j) => (i + 32768) * 65536 + (j + 32768);
  const pierEntries = [];
  const effCityMargin = Number.isFinite(cityMargin) ? Math.max(0, cityMargin) : Math.min(margin, 0.35);
  const indexEntry = (entry, cx, cz, reach) => {
    const r = reach + 2.5;
    for (let i = Math.floor((cx - r) / SOLIDS_SQUARE_M); i <= Math.floor((cx + r) / SOLIDS_SQUARE_M); i++) {
      for (let j = Math.floor((cz - r) / SOLIDS_SQUARE_M); j <= Math.floor((cz + r) / SOLIDS_SQUARE_M); j++) {
        const at = square(i, j), list = squares.get(at);
        if (list) list.push(entry); else squares.set(at, [entry]);
      }
    }
  };
  const addBox = (cx, cz, yaw, hw, hl, quayParapet = false) => {
    const reach = Math.hypot(hw, hl);
    const entry = { kind: 'box', x: cx, z: cz, c: Math.cos(yaw), s: Math.sin(yaw), hw, hl, reach, quayParapet };
    indexEntry(entry, cx, cz, reach);
  };
  for (const inst of port?.waterfront ?? []) {
    if (!Number.isFinite(inst.x) || !Number.isFinite(inst.z) || !(inst.width > 0) || !(inst.length > 0)) continue;
    const yaw = inst.yaw ?? 0;
    if (inst.kind === 'pier' && inst.deck != null) {
      pierEntries.push({ x: inst.x, z: inst.z, c: Math.cos(yaw), s: Math.sin(yaw), hw: Math.max(1.2, inst.width * 0.5 - 0.85), hl: inst.length * 0.5 + 2.5 });
      continue;
    }
    // Stone quays carry a 0.52 m parapet wall and mooring bollards/cleats along their seaward edge (-hl .. -hl + 0.95):
    // mark that seaward coping strip solid so walkers stay cleanly on the paved deck instead of clipping through stone.
    if (QUAY_KINDS.has(inst.kind) && inst.deck != null) {
      const stripHalfL = 0.52 + margin;
      const localZ = -inst.length * 0.5 + 0.48;
      const p = localToWorld(inst, 0, localZ);
      addBox(p.x, p.z, yaw, inst.width * 0.5 + 0.2, stripHalfL, true);
      continue;
    }
    if (deckOf(inst) || OPEN_AIR.has(inst.kind)) continue;
    addBox(inst.x, inst.z, yaw, inst.width * 0.5 + margin, inst.length * 0.5 + margin, false);
  }
  if (includeFurniture) {
    for (const f of port?.furniture ?? []) {
      if (!Number.isFinite(f?.x) || !Number.isFinite(f?.z) || !(f.width > 0) || !(f.length > 0)) continue;
      addBox(f.x, f.z, f.yaw ?? 0, f.width * 0.5 + margin, f.length * 0.5 + margin, false);
    }
  }
  let cityIndexed = 0;
  const cityData = includeCity ? (city ?? port?.city ?? port?.country?.city ?? null) : null;
  if (cityData?.typed && cityData?.typedTypes && cityData.typedCount > 0) {
    const typed = cityData.typed, kinds = cityData.typedTypes, slopes = cityData.typedSlopes ?? null, count = cityData.typedCount;
    const F = CITY_TYPED_FLOATS;
    for (let idx = 0; idx < count; idx++) {
      const typeId = kinds[idx];
      if (CITY_TYPES_PASSABLE.has(typeId)) continue;
      const solid = cityTypeGroundSolids(typeId);
      if (!solid.shapes.length) continue;
      // Solid masonry landmarks (market crosses, wells) always stay solid; stalls remain gated by includeFurniture
      // so behind-counter market stall vendor placement isn't blocked by its own booth.
      if (!includeFurniture && solid.isStall) continue;
      const o = idx * F;
      const cx = typed[o], cy = typed[o + 1], cz = typed[o + 2], yaw = typed[o + 3];
      if (!Number.isFinite(cx) || !Number.isFinite(cz)) continue;
      const reach = solid.reach + effCityMargin;
      const entry = {
        kind: 'city', x: cx, y: Number.isFinite(cy) ? cy : 0, z: cz, c: Math.cos(yaw), s: Math.sin(yaw),
        slope: slopes ? slopes[idx] : 0,
        shapes: solid.shapes, reach, baseMargin: effCityMargin,
        topY: solid.topY, vaultable: solid.vaultable,
      };
      indexEntry(entry, cx, cz, reach);
      cityIndexed++;
    }
  }
  const onPierGangway = (x, z) => {
    for (let i = 0; i < pierEntries.length; i++) {
      const p = pierEntries[i], dx = x - p.x, dz = z - p.z;
      if (Math.abs(dx * p.c - dz * p.s) <= p.hw && Math.abs(dx * p.s + dz * p.c) <= p.hl) return true;
    }
    return false;
  };
  const testPoint = (x, z, extraMargin = 0, footY = NaN) => {
    const list = squares.get(square(Math.floor(x / SOLIDS_SQUARE_M), Math.floor(z / SOLIDS_SQUARE_M)));
    if (!list) return false;
    const ex = extraMargin > 0 ? extraMargin : 0;
    const checkHeight = Number.isFinite(footY);
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      const dx = x - e.x, dz = z - e.z;
      const rLim = e.reach + ex;
      if (dx * dx + dz * dz > rLim * rLim) continue;
      const lx = dx * e.c - dz * e.s, lz = dx * e.s + dz * e.c;
      if (e.kind === 'box') {
        if (Math.abs(lx) <= e.hw + ex && Math.abs(lz) <= e.hl + ex) {
          if (e.quayParapet && pierEntries.length && onPierGangway(x, z)) continue;
          return true;
        }
      } else {
        if (checkHeight && e.vaultable) {
          const baseY = e.y + lz * e.slope;
          if (footY >= baseY + e.topY - 0.32) continue;
        }
        const m = e.baseMargin + ex;
        const shapes = e.shapes;
        for (let k = 0; k < shapes.length; k++) {
          if (pointInGroundSolid(shapes[k], lx, lz, m)) return true;
        }
      }
    }
    return false;
  };
  testPoint.hitAt = (x, z, extraMargin = 0) => {
    const list = squares.get(square(Math.floor(x / SOLIDS_SQUARE_M), Math.floor(z / SOLIDS_SQUARE_M)));
    if (!list) return null;
    const ex = extraMargin > 0 ? extraMargin : 0;
    let worst = null;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      const dx = x - e.x, dz = z - e.z;
      const rLim = e.reach + ex;
      if (dx * dx + dz * dz > rLim * rLim) continue;
      const lx = dx * e.c - dz * e.s, lz = dx * e.s + dz * e.c;
      if (e.kind === 'box') {
        const hx = e.hw + ex, hz = e.hl + ex;
        const penX = hx - Math.abs(lx), penZ = hz - Math.abs(lz);
        if (penX < 0 || penZ < 0) continue;
        if (e.quayParapet && pierEntries.length && onPierGangway(x, z)) continue;
        let lnx = 0, lnz = 0, pen = 0;
        if (penX <= penZ) { pen = penX; lnx = lx >= 0 ? 1 : -1; }
        else { pen = penZ; lnz = lz >= 0 ? 1 : -1; }
        if (!worst || pen > worst.pen) {
          worst = { pen, nx: lnx * e.c + lnz * e.s, nz: -lnx * e.s + lnz * e.c, entry: e };
        }
      } else {
        const m = e.baseMargin + ex;
        const shapes = e.shapes;
        for (let k = 0; k < shapes.length; k++) {
          const hit = groundSolidHitLocal(shapes[k], lx, lz, m);
          if (hit && (!worst || hit.pen > worst.pen)) {
            worst = {
              pen: hit.pen,
              nx: hit.nx * e.c + hit.nz * e.s,
              nz: -hit.nx * e.s + hit.nz * e.c,
              entry: e,
            };
          }
        }
      }
    }
    return worst;
  };
  testPoint.segmentHits = (ax, az, bx, bz, extraMargin = 0, stepM = 0.8) => {
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(len / stepM));
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      if (testPoint(ax + dx * u, az + dz * u, extraMargin)) return true;
    }
    return false;
  };
  testPoint.near = (x, z, radius = 12) => {
    const out = [];
    const seen = new Set();
    const c0 = Math.floor((x - radius) / SOLIDS_SQUARE_M), c1 = Math.floor((x + radius) / SOLIDS_SQUARE_M);
    const r0 = Math.floor((z - radius) / SOLIDS_SQUARE_M), r1 = Math.floor((z + radius) / SOLIDS_SQUARE_M);
    for (let ci = c0; ci <= c1; ci++) {
      for (let cj = r0; cj <= r1; cj++) {
        const list = squares.get(square(ci, cj));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const e = list[i];
          if (seen.has(e)) continue;
          seen.add(e);
          const dx = x - e.x, dz = z - e.z, rLim = e.reach + radius;
          if (dx * dx + dz * dz > rLim * rLim) continue;
          if (e.kind === 'box') {
            out.push({ x: e.x, z: e.z, hx: e.hw, hz: e.hl, c: e.c, s: e.s });
          } else {
            for (let k = 0; k < e.shapes.length; k++) {
              const sh = e.shapes[k];
              if (sh.kind === 'box') {
                const lcx = 0.5 * (sh.minX + sh.maxX), lcz = 0.5 * (sh.minZ + sh.maxZ);
                out.push({
                  x: e.x + lcx * e.c + lcz * e.s,
                  z: e.z - lcx * e.s + lcz * e.c,
                  hx: 0.5 * (sh.maxX - sh.minX) + e.baseMargin,
                  hz: 0.5 * (sh.maxZ - sh.minZ) + e.baseMargin,
                  c: e.c, s: e.s,
                });
              } else if (sh.kind === 'circle') {
                out.push({
                  x: e.x + sh.cx * e.c + sh.cz * e.s,
                  z: e.z - sh.cx * e.s + sh.cz * e.c,
                  hx: sh.r + e.baseMargin, hz: sh.r + e.baseMargin, c: e.c, s: e.s,
                });
              } else if (sh.kind === 'rot45') {
                const c45 = (e.c - e.s) * Math.SQRT1_2, s45 = (e.s + e.c) * Math.SQRT1_2;
                out.push({ x: e.x, z: e.z, hx: sh.half + e.baseMargin, hz: sh.half + e.baseMargin, c: c45, s: s45 });
              } else if (sh.kind === 'poly') {
                const lcx = 0.5 * (sh.minX + sh.maxX), lcz = 0.5 * (sh.minZ + sh.maxZ);
                out.push({
                  x: e.x + lcx * e.c + lcz * e.s,
                  z: e.z - lcx * e.s + lcz * e.c,
                  hx: 0.5 * (sh.maxX - sh.minX) + e.baseMargin,
                  hz: 0.5 * (sh.maxZ - sh.minZ) + e.baseMargin,
                  c: e.c, s: e.s,
                });
              }
            }
          }
        }
      }
    }
    return out;
  };
  testPoint.id = nextTownSolidsId++;
  testPoint.hasCity = cityIndexed > 0;
  testPoint.cityCount = cityIndexed;
  testPoint.cityMargin = effCityMargin;
  return testPoint;
}

// ---- Shared Market Furniture Obstacle Index, Smooth Detour & Stall Vendor Placement ----
// Single architectural source of truth used by caravans (js/herds.js), live board townsfolk (js/board-folk.js),
// and static/mobile port streets (layTownStreets below).
const FURNITURE_PREP_CACHE = new WeakMap();
let nextFurniturePrepId = 1;

export function prepareFurnitureObstacles(furniture) {
  if (!Array.isArray(furniture) || !furniture.length) return null;
  const cached = FURNITURE_PREP_CACHE.get(furniture);
  if (cached && cached.len === furniture.length) return cached;
  const items = [];
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < furniture.length; i++) {
    const f = furniture[i];
    if (!f || !Number.isFinite(f.x) || !Number.isFinite(f.z)) continue;
    const kind = String(f.kind ?? '');
    if (kind !== 'stall' && kind !== 'market_cross' && kind !== 'well') continue;
    const yaw = Number.isFinite(f.yaw) ? f.yaw : 0;
    const hw = (Number.isFinite(f.width) && f.width > 0 ? f.width : 3.0) * 0.5;
    const hl = (Number.isFinite(f.length) && f.length > 0 ? f.length : 3.0) * 0.5;
    const radius = Number.isFinite(f.radius) && f.radius > 0 ? f.radius : Math.max(1.2, Math.min(hw, hl));
    const halfLen = Number.isFinite(f.halfLen) && f.halfLen >= 0 ? f.halfLen : Math.max(0, Math.abs(hl - hw));
    const reach = Math.max(radius + halfLen, Math.hypot(hw, hl));
    const rec = {
      index: i,
      kind,
      x: f.x,
      y: Number.isFinite(f.y) ? f.y : 0,
      z: f.z,
      yaw,
      c: Math.cos(yaw),
      s: Math.sin(yaw),
      dirX: Math.sin(yaw),
      dirZ: Math.cos(yaw),
      hw,
      hl,
      radius,
      halfLen,
      reach,
      si: Number.isInteger(f.si) ? f.si : null,
      place: f.place ?? '',
      stallIndex: Number.isInteger(f.stallIndex) ? f.stallIndex : i,
      cloth: f.cloth ?? null,
      marketCenter: Array.isArray(f.marketCenter) ? f.marketCenter : null,
    };
    items.push(rec);
    if (f.x - reach < minX) minX = f.x - reach;
    if (f.x + reach > maxX) maxX = f.x + reach;
    if (f.z - reach < minZ) minZ = f.z - reach;
    if (f.z + reach > maxZ) maxZ = f.z + reach;
  }
  if (!items.length) return null;
  // Build market square rings around each market_cross (and any stall cluster sharing a marketCenter)
  // so arriving caravans can stop cleanly at the open market edge without entering the cross or stalls.
  const rings = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.kind !== 'market_cross') continue;
    let outerR = it.reach;
    let stallCount = 0;
    for (let j = 0; j < items.length; j++) {
      const st = items[j];
      if (st.kind !== 'stall') continue;
      const d = Math.hypot(st.x - it.x, st.z - it.z);
      if (d < 42) {
        stallCount++;
        if (d + st.reach > outerR) outerR = d + st.reach;
      }
    }
    rings.push({ cx: it.x, cz: it.z, crossR: it.reach, outerR, stallCount, cross: it });
  }
  // 24 m spatial hash grid so furnitureObstacleHitAt is O(1) across large 1550 cities like Lisbon.
  const cellSize = 24;
  const grid = new Map();
  let maxReach = 0;
  for (let i = 0; i < items.length; i++) {
    const o = items[i];
    if (o.reach > maxReach) maxReach = o.reach;
    const pad = o.reach + 2.0;
    const c0 = Math.floor((o.x - pad) / cellSize), c1 = Math.floor((o.x + pad) / cellSize);
    const r0 = Math.floor((o.z - pad) / cellSize), r1 = Math.floor((o.z + pad) / cellSize);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const key = `${c},${r}`;
      let bucket = grid.get(key);
      if (!bucket) { bucket = []; grid.set(key, bucket); }
      bucket.push(o);
    }
  }
  const prep = { id: nextFurniturePrepId++, len: furniture.length, items, rings, minX, maxX, minZ, maxZ, cellSize, grid, maxReach };
  FURNITURE_PREP_CACHE.set(furniture, prep);
  return prep;
}

// Capsule distance from (px, pz) to a prepared furniture obstacle, returning { hit, dist, pen, nx, nz, reqR }.
function furnitureCapsuleCheck(obs, px, pz, margin) {
  const dx = px - obs.x, dz = pz - obs.z;
  let qx = obs.x, qz = obs.z;
  if (obs.halfLen > 1e-3) {
    const proj = Math.max(-obs.halfLen, Math.min(obs.halfLen, dx * obs.dirX + dz * obs.dirZ));
    qx += obs.dirX * proj;
    qz += obs.dirZ * proj;
  }
  const rx = px - qx, rz = pz - qz;
  const dist = Math.hypot(rx, rz);
  const reqR = obs.radius + margin;
  const pen = reqR - dist;
  const nx = dist > 1e-4 ? rx / dist : 1;
  const nz = dist > 1e-4 ? rz / dist : 0;
  return { hit: pen > 0, dist, pen: Math.max(0, pen), nx, nz, reqR };
}

export function furnitureObstacleHitAt(furnitureOrPrep, px, pz, margin = 0.6) {
  const prep = furnitureOrPrep?.items ? furnitureOrPrep : prepareFurnitureObstacles(furnitureOrPrep);
  if (!prep) return null;
  if (px < prep.minX - margin || px > prep.maxX + margin || pz < prep.minZ - margin || pz > prep.maxZ + margin) return null;
  let list = prep.items;
  if (prep.grid && margin <= 2.0) {
    list = prep.grid.get(`${Math.floor(px / prep.cellSize)},${Math.floor(pz / prep.cellSize)}`);
    if (!list) return null;
  }
  let worst = null;
  for (let i = 0; i < list.length; i++) {
    const obs = list[i];
    if (Math.abs(px - obs.x) > obs.reach + margin || Math.abs(pz - obs.z) > obs.reach + margin) continue;
    const chk = furnitureCapsuleCheck(obs, px, pz, margin);
    if (chk.hit && (!worst || chk.pen > worst.pen)) {
      worst = { obs, ...chk };
    }
  }
  return worst;
}

function segmentMinDistToPoint(ax, az, bx, bz, px, pz) {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 > 1e-8 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

// Smoothly detour a world-space polyline `[[x, z], ...]` clear of market crosses, wells, and stalls.
// - When `trimTermini: true` (road caravans/droves/riders): trims start/end approaches that terminate inside
//   a market cross or stall footprint back to an unobstructed staging edge (with deterministic stagger), and
//   routes through-traffic smoothly around interior crosses/stalls on the open cobbled square.
// - When `reanchorTermini: true` (town walkers): spreads endpoints that target a cross or stall out onto
//   clear promenade / stall-front browsing spots before smoothly arcing interior segments around obstacles.
export function detourPolylineAroundFurniture(pointsXZ, furnitureOrPrep, {
  margin = 0.75,
  trimTermini = false,
  reanchorTermini = true,
  staggerSeed = 0.5,
  isWetOrBlocked = null,
  preservePoint = null,
  minTrimRemainM = 10,
} = {}) {
  const prep = furnitureOrPrep?.items ? furnitureOrPrep : prepareFurnitureObstacles(furnitureOrPrep);
  if (!prep || !pointsXZ || pointsXZ.length < 2) return pointsXZ;
  const { items, rings } = prep;
  const pad = margin + 4.5;
  let pMinX = Infinity, pMaxX = -Infinity, pMinZ = Infinity, pMaxZ = -Infinity;
  for (let i = 0; i < pointsXZ.length; i++) {
    const x = pointsXZ[i][0], z = pointsXZ[i][1];
    if (x < pMinX) pMinX = x; if (x > pMaxX) pMaxX = x;
    if (z < pMinZ) pMinZ = z; if (z > pMaxZ) pMaxZ = z;
  }
  if (pMaxX < prep.minX - pad || pMinX > prep.maxX + pad || pMaxZ < prep.minZ - pad || pMinZ > prep.maxZ + pad) {
    return pointsXZ;
  }
  const nearObs = [];
  for (let i = 0; i < items.length; i++) {
    const o = items[i];
    if (o.x + o.reach + pad < pMinX || o.x - o.reach - pad > pMaxX || o.z + o.reach + pad < pMinZ || o.z - o.reach - pad > pMaxZ) continue;
    nearObs.push(o);
  }
  if (!nearObs.length) return pointsXZ;

  let pts = pointsXZ.map((p) => [p[0], p[1]]);
  const stagger = Number.isFinite(staggerSeed) ? (((staggerSeed % 1) + 1) % 1) : 0.5;
  const isFree = (x, z, extra = 0) => {
    for (let i = 0; i < nearObs.length; i++) {
      if (furnitureCapsuleCheck(nearObs[i], x, z, margin + extra).hit) return false;
    }
    return !isWetOrBlocked?.(x, z);
  };

  // 1. Trim caravan termini that spawn or end dead-center inside a market cross / stall ring.
  const trimEnd = (arr, fromEnd) => {
    if (arr.length < 2) return arr;
    const endIdx = fromEnd ? arr.length - 1 : 0;
    const ex = arr[endIdx][0], ez = arr[endIdx][1];
    let hitRing = null;
    for (let i = 0; i < rings.length; i++) {
      const rg = rings[i];
      const stopR = Math.min(rg.outerR + margin + 2.0, Math.max(rg.crossR + margin + 2.8, rg.outerR - 0.5));
      if (Math.hypot(ex - rg.cx, ez - rg.cz) < stopR + 1.5) { hitRing = rg; break; }
    }
    const endObs = furnitureObstacleHitAt(prep, ex, ez, margin + 1.1);
    if (!hitRing && !endObs) return arr;

    const totalLen = polylineLength(arr);
    if (totalLen <= minTrimRemainM + 2) return arr;
    // Target stop distance from the market cross center: either along the wide cobbled promenade clear of cross & stalls,
    // or just outside the outer stall ring when the road enters straight across a stall!
    const targetFromCross = hitRing ? (hitRing.outerR + margin + 1.6 + stagger * 3.8) : 0;
    const trimBudget = totalLen - minTrimRemainM;
    let trimmed = 0;
    const working = fromEnd ? arr : arr.slice().reverse();
    while (working.length >= 2 && trimmed < trimBudget) {
      const a = working[working.length - 1];
      const b = working[working.length - 2];
      const segLen = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (segLen < 1e-4) { working.pop(); continue; }
      const outsideRing = !hitRing || Math.hypot(a[0] - hitRing.cx, a[1] - hitRing.cz) >= targetFromCross;
      if (outsideRing && isFree(a[0], a[1], 0.45)) break;
      const steps = Math.max(1, Math.ceil(segLen / 1.0));
      let found = null;
      for (let s = 1; s <= steps; s++) {
        const u = s / steps;
        const cutD = segLen * u;
        if (trimmed + cutD > trimBudget) break;
        const cx = a[0] + (b[0] - a[0]) * u;
        const cz = a[1] + (b[1] - a[1]) * u;
        const outR = !hitRing || Math.hypot(cx - hitRing.cx, cz - hitRing.cz) >= targetFromCross;
        if (outR && isFree(cx, cz, 0.45)) { found = [cx, cz]; break; }
      }
      if (found) {
        working[working.length - 1] = found;
        break;
      }
      if (trimmed + segLen > trimBudget) break;
      trimmed += segLen;
      working.pop();
    }
    // Slight curb-side lateral stagger at the trimmed terminus so arriving trains don't stack on 1 pixel.
    if (working.length >= 2) {
      const last = working[working.length - 1], prev = working[working.length - 2];
      const dx = last[0] - prev[0], dz = last[1] - prev[1], dl = Math.hypot(dx, dz);
      if (dl > 0.5 && !preservePoint?.(last[0], last[1])) {
        const rx = dz / dl, rz = -dx / dl;
        const sideShift = (stagger - 0.5) * 1.6;
        const sx = last[0] + rx * sideShift, sz = last[1] + rz * sideShift;
        if (isFree(sx, sz, 0.35)) working[working.length - 1] = [sx, sz];
      }
    }
    return fromEnd ? working : working.reverse();
  };

  if (trimTermini) {
    pts = trimEnd(pts, true);
    pts = trimEnd(pts, false);
  } else if (reanchorTermini) {
    // Re-anchor town-walker endpoints that land inside a cross, well, or stall onto an open promenade / stall-front spot.
    for (const endIdx of [0, pts.length - 1]) {
      const px = pts[endIdx][0], pz = pts[endIdx][1];
      if (preservePoint?.(px, pz)) continue;
      const hit = furnitureObstacleHitAt(prep, px, pz, margin + 0.15);
      if (!hit) continue;
      const neighbor = pts[endIdx === 0 ? 1 : pts.length - 2];
      const obs = hit.obs;
      let placed = null;
      if (obs.kind === 'stall') {
        // Place shoppers cleanly in front of the stall counter (local -X face) looking at the wares.
        const frontD = obs.hw + margin + 0.85;
        const lzOff = (stagger - 0.5) * 1.6;
        const fx = obs.x - frontD * obs.c + lzOff * obs.s;
        const fz = obs.z + frontD * obs.s + lzOff * obs.c;
        if (isFree(fx, fz, 0.15)) placed = [fx, fz];
      }
      if (!placed) {
        const baseAng = Math.atan2(neighbor[1] - obs.z, neighbor[0] - obs.x);
        const spreadAng = baseAng + (stagger - 0.5) * 1.15;
        const distOut = obs.reach + margin + (obs.kind === 'market_cross' ? 1.5 + stagger * 2.4 : 0.9);
        for (const aOff of [0, 0.5, -0.5, 1.0, -1.0, 1.6, -1.6, Math.PI]) {
          const a = spreadAng + aOff;
          const cx = obs.x + Math.cos(a) * distOut;
          const cz = obs.z + Math.sin(a) * distOut;
          if (isFree(cx, cz, 0.15)) { placed = [cx, cz]; break; }
        }
      }
      if (placed) pts[endIdx] = placed;
    }
  }

  // 2. Check whether any segment still comes near an obstacle; if not, return immediately (fast path!).
  let needsDetour = false;
  for (let i = 0; i < pts.length - 1 && !needsDetour; i++) {
    const ax = pts[i][0], az = pts[i][1], bx = pts[i + 1][0], bz = pts[i + 1][1];
    for (let k = 0; k < nearObs.length; k++) {
      const o = nearObs[k];
      if (segmentMinDistToPoint(ax, az, bx, bz, o.x, o.z) < o.reach + margin + 0.35) {
        needsDetour = true;
        break;
      }
    }
  }
  if (!needsDetour) return pts;

  // 3. Subdivide only segments near obstacles (~1.5 m steps) so smooth arcs have clean curvature without exploding length.
  const fine = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (segLen < 0.05) continue;
    let near = false;
    for (let k = 0; k < nearObs.length; k++) {
      const o = nearObs[k];
      if (segmentMinDistToPoint(a[0], a[1], b[0], b[1], o.x, o.z) < o.reach + margin + 4.5) {
        near = true;
        break;
      }
    }
    if (near && segLen > 1.75) {
      const steps = Math.ceil(segLen / 1.5);
      for (let s = 1; s < steps; s++) {
        const u = s / steps;
        fine.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
      }
    }
    fine.push([b[0], b[1]]);
  }

  // 4. Iterative obstacle-arc push + local curvature smoothing (up to 4 passes so bypassing a cross never clips a stall).
  const fixed = fine.map((p) => Boolean(preservePoint?.(p[0], p[1])));
  const touched = new Uint8Array(fine.length);
  const tieSign = stagger < 0.5 ? -1 : 1;
  for (let pass = 0; pass < 4; pass++) {
    let anyMoved = false;
    for (let k = 0; k < nearObs.length; k++) {
      const obs = nearObs[k];
      const reqR = obs.radius + margin + 0.25;
      // Find contiguous runs of points inside this obstacle's clearance envelope and pick ONE consistent side per run.
      let i = 0;
      while (i < fine.length) {
        if (fixed[i] || !furnitureCapsuleCheck(obs, fine[i][0], fine[i][1], margin + 0.2).hit) { i++; continue; }
        let j = i;
        while (j + 1 < fine.length && !fixed[j + 1] && furnitureCapsuleCheck(obs, fine[j + 1][0], fine[j + 1][1], margin + 0.2).hit) j++;
        const before = fine[Math.max(0, i - 1)];
        const after = fine[Math.min(fine.length - 1, j + 1)];
        const chordX = after[0] - before[0], chordZ = after[1] - before[1];
        const chordLen = Math.hypot(chordX, chordZ);
        let dirX = 1, dirZ = 0;
        if (chordLen > 0.25) {
          dirX = chordX / chordLen;
          dirZ = chordZ / chordLen;
        }
        const rightX = dirZ, rightZ = -dirX;
        // Measure which side of the chord the obstacle sits on, and also test clearance of both sides against sibling obstacles.
        const midPt = fine[(i + j) >> 1];
        const sideOfObs = (midPt[0] - obs.x) * rightX + (midPt[1] - obs.z) * rightZ;
        const testSide = (sign) => {
          const tx = obs.x + rightX * sign * (obs.reach + margin + 0.6);
          const tz = obs.z + rightZ * sign * (obs.reach + margin + 0.6);
          if (isWetOrBlocked?.(tx, tz)) return -100;
          let minClear = 10;
          for (let m = 0; m < nearObs.length; m++) {
            if (m === k) continue;
            const c = furnitureCapsuleCheck(nearObs[m], tx, tz, margin);
            if (c.dist - c.reqR < minClear) minClear = c.dist - c.reqR;
          }
          return minClear;
        };
        const clearPos = testSide(1), clearNeg = testSide(-1);
        let passSign;
        if (Math.abs(clearPos - clearNeg) > 0.8) passSign = clearPos >= clearNeg ? 1 : -1;
        else if (Math.abs(sideOfObs) > 0.22) passSign = sideOfObs >= 0 ? 1 : -1;
        else passSign = tieSign;

        for (let idx = i; idx <= j; idx++) {
          const p = fine[idx];
          const chk = furnitureCapsuleCheck(obs, p[0], p[1], margin + 0.25);
          if (!chk.hit) continue;
          // Push primarily along chosen consistent lateral side blended with radial outward normal so the curve never folds back.
          let pxN = rightX * passSign * 0.72 + chk.nx * 0.28;
          let pzN = rightZ * passSign * 0.72 + chk.nz * 0.28;
          const pLen = Math.hypot(pxN, pzN) || 1;
          pxN /= pLen; pzN /= pLen;
          // Solve exact outward step to clear reqR cleanly.
          const step = chk.pen + 0.35;
          const nx = p[0] + pxN * step;
          const nz = p[1] + pzN * step;
          if (!isWetOrBlocked?.(nx, nz)) {
            p[0] = nx; p[1] = nz;
            touched[idx] = 1;
            anyMoved = true;
          } else {
            const altX = p[0] + chk.nx * step, altZ = p[1] + chk.nz * step;
            if (!isWetOrBlocked?.(altX, altZ)) {
              p[0] = altX; p[1] = altZ;
              touched[idx] = 1;
              anyMoved = true;
            }
          }
        }
        // Gently flare the 2 approach/exit shoulder vertices before `i` and after `j` outward on the same passSign
        // so the chord entering & leaving the arc never cuts the corner of a market cross or stall!
        for (const [sIdx, weight] of [[i - 2, 0.28], [i - 1, 0.62], [j + 1, 0.62], [j + 2, 0.28]]) {
          if (sIdx <= 0 || sIdx >= fine.length - 1 || fixed[sIdx]) continue;
          const sp = fine[sIdx];
          const sChk = furnitureCapsuleCheck(obs, sp[0], sp[1], margin + 1.55);
          if (sChk.hit) {
            const flare = Math.min(1.6, sChk.pen * weight);
            const fx = sp[0] + rightX * passSign * flare;
            const fz = sp[1] + rightZ * passSign * flare;
            if (!isWetOrBlocked?.(fx, fz)) {
              sp[0] = fx; sp[1] = fz;
              touched[sIdx] = 1;
            }
          }
        }
        // Mark immediate shoulders for gentle curvature fairing.
        for (let s = Math.max(1, i - 3); s < i; s++) if (!fixed[s]) touched[s] = 1;
        for (let s = j + 1; s <= Math.min(fine.length - 2, j + 3); s++) if (!fixed[s]) touched[s] = 1;
        i = j + 1;
      }
    }
    if (!anyMoved) break;
    // Gentle Laplacian fairing on deflected region only, verifying BOTH vertex AND adjacent midpoints stay clear.
    const next = fine.map((p) => [p[0], p[1]]);
    for (let i = 1; i < fine.length - 1; i++) {
      if (!touched[i] || fixed[i]) continue;
      const sx = fine[i - 1][0] * 0.25 + fine[i][0] * 0.5 + fine[i + 1][0] * 0.25;
      const sz = fine[i - 1][1] * 0.25 + fine[i][1] * 0.5 + fine[i + 1][1] * 0.25;
      const m0x = (fine[i - 1][0] + sx) * 0.5, m0z = (fine[i - 1][1] + sz) * 0.5;
      const m1x = (sx + fine[i + 1][0]) * 0.5, m1z = (sz + fine[i + 1][1]) * 0.5;
      if (
        !isWetOrBlocked?.(sx, sz)
        && !furnitureObstacleHitAt(prep, sx, sz, margin)
        && !furnitureObstacleHitAt(prep, m0x, m0z, margin * 0.85)
        && !furnitureObstacleHitAt(prep, m1x, m1z, margin * 0.85)
      ) {
        next[i][0] = sx; next[i][1] = sz;
      }
    }
    for (let i = 1; i < fine.length - 1; i++) { fine[i][0] = next[i][0]; fine[i][1] = next[i][1]; }
  }

  // Final guarantee pass: push any residual vertex OR segment midpoint clear of all non-bridge furniture obstacles.
  const out = [];
  for (let i = 0; i < fine.length; i++) {
    if (!fixed[i]) {
      for (let k = 0; k < nearObs.length; k++) {
        const chk = furnitureCapsuleCheck(nearObs[k], fine[i][0], fine[i][1], margin);
        if (chk.hit) {
          const nx = fine[i][0] + chk.nx * (chk.pen + 0.20);
          const nz = fine[i][1] + chk.nz * (chk.pen + 0.20);
          if (!isWetOrBlocked?.(nx, nz)) { fine[i][0] = nx; fine[i][1] = nz; }
        }
      }
    }
    if (out.length > 0 && !fixed[i]) {
      const prev = out[out.length - 1];
      const mx = (prev[0] + fine[i][0]) * 0.5, mz = (prev[1] + fine[i][1]) * 0.5;
      const midHit = furnitureObstacleHitAt(prep, mx, mz, margin * 0.92);
      if (midHit && !preservePoint?.(mx, mz)) {
        const pushX = mx + midHit.nx * (midHit.pen + 0.25);
        const pushZ = mz + midHit.nz * (midHit.pen + 0.25);
        if (!isWetOrBlocked?.(pushX, pushZ)) out.push([pushX, pushZ]);
      }
    }
    out.push(fine[i]);
  }
  return out;
}

// Route a world-space polyline `[[x, z], ...]` cleanly clear of 3D city buildings, walls, bastions,
// church towers, and waterfront solids (from `townSolids()`):
//   1. Zero-allocation fast path when no segment intersects any solid.
//   2. Cleanly steps blocked start/end house centers out onto the street doorway (or trims caravan termini).
//   3. Resolves narrow-alley lateral wall clips via fast normal push-out (Pass 1), and full building/bastion/wall
//      intersections via a bounded lazy-evaluated local 2D A* grid with diagonal corner-guard, wall-centering cost
//      bias, and line-of-sight string-pulling (Pass 2).
const SOLID_ASTAR_DIRS = Object.freeze([
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
]);
export function detourPolylineAroundSolids(pointsXZ, solids, {
  extraMargin = 0,
  isWetOrBlocked = null,
  preservePoint = null,
  trimTermini = false,
  exitTermini = true,
  minTrimRemainM = 10,
  cellM = 1.0,
  padM = 40,
  maxAStarSpans = 10,
  maxPops = 8000,
} = {}) {
  if (typeof solids !== 'function' || !pointsXZ || pointsXZ.length < 2) return pointsXZ;
  const ex = extraMargin > 0 ? extraMargin : 0;
  const hitSolid = (x, z) => !preservePoint?.(x, z) && Boolean(solids(x, z, ex));
  const isBlocked = (x, z) => {
    if (preservePoint?.(x, z)) return false;
    if (solids(x, z, ex)) return true;
    return Boolean(isWetOrBlocked?.(x, z));
  };
  const segHitsSolid = (ax, az, bx, bz, step = 0.85) => {
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(len / step));
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      if (hitSolid(ax + dx * u, az + dz * u)) return true;
    }
    return false;
  };
  const segClear = (ax, az, bx, bz, step = 0.7) => {
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(len / step));
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      if (isBlocked(ax + dx * u, az + dz * u)) return false;
    }
    return true;
  };

  // 1. Fast path: verify whether any segment touches a solid building/wall at all.
  let anyHit = false;
  for (let i = 0; i < pointsXZ.length - 1; i++) {
    const a = pointsXZ[i], b = pointsXZ[i + 1];
    if (segHitsSolid(a[0], a[1], b[0], b[1], 1.0)) { anyHit = true; break; }
  }
  if (!anyHit) return pointsXZ;

  // 2. Subdivide only segments near/hitting solids to <= 1.25 m so building boundaries & doorways are sharp.
  const pts = [[pointsXZ[0][0], pointsXZ[0][1]]];
  for (let i = 0; i < pointsXZ.length - 1; i++) {
    const a = pointsXZ[i], b = pointsXZ[i + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.04) continue;
    const hitSeg = segHitsSolid(a[0], a[1], b[0], b[1], 1.0);
    if (hitSeg && len > 1.35) {
      const steps = Math.ceil(len / 1.25);
      for (let s = 1; s < steps; s++) {
        const u = s / steps;
        pts.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
      }
    }
    pts.push([b[0], b[1]]);
  }
  if (pts.length < 2) return pointsXZ;

  // Helper: find nearest unobstructed doorway/street point around a blocked house/destination center.
  const findDoorExit = (px, pz, towardX, towardZ) => {
    if (typeof solids.hitAt === 'function') {
      let cx = px, cz = pz;
      for (let it = 0; it < 4; it++) {
        const h = solids.hitAt(cx, cz, ex);
        if (!h) break;
        cx += h.nx * (h.pen + 0.35);
        cz += h.nz * (h.pen + 0.35);
      }
      if (!isBlocked(cx, cz) && Math.hypot(cx - px, cz - pz) <= 14) return [cx, cz];
    }
    const baseAng = Math.atan2(towardZ - pz, towardX - px);
    const angleOffsets = [0, 0.45, -0.45, 0.9, -0.9, 1.4, -1.4, 2.0, -2.0, 2.6, -2.6, Math.PI];
    for (const rad of [2.0, 3.8, 5.8, 8.0, 10.5, 13.5]) {
      for (let a = 0; a < angleOffsets.length; a++) {
        const ang = baseAng + angleOffsets[a];
        const tx = px + Math.cos(ang) * rad, tz = pz + Math.sin(ang) * rad;
        if (!isBlocked(tx, tz)) return [tx, tz];
      }
    }
    return null;
  };

  // 3. Handle blocked start / end termini cleanly.
  let work = pts;
  if (trimTermini) {
    // Caravans/riders: trim start/end points that sit inside buildings back to clear road edges.
    const trimSide = (arr, fromEnd) => {
      if (arr.length < 2) return arr;
      const working = fromEnd ? arr.slice() : arr.slice().reverse();
      let total = 0;
      for (let i = 1; i < working.length; i++) total += Math.hypot(working[i][0] - working[i - 1][0], working[i][1] - working[i - 1][1]);
      const budget = Math.max(0, total - minTrimRemainM);
      let trimmed = 0;
      while (working.length >= 2 && trimmed < budget) {
        const tip = working[working.length - 1];
        if (!hitSolid(tip[0], tip[1])) break;
        const prev = working[working.length - 2];
        const d = Math.hypot(tip[0] - prev[0], tip[1] - prev[1]);
        if (trimmed + d > budget) break;
        trimmed += d;
        working.pop();
      }
      return fromEnd ? working : working.reverse();
    };
    work = trimSide(work, true);
    work = trimSide(work, false);
  } else if (exitTermini) {
    // Walkers: step cleanly out of the starting building and stop outside the destination building's wall.
    if (work.length >= 2 && hitSolid(work[0][0], work[0][1])) {
      let walked = 0, firstOpen = -1;
      for (let i = 1; i < work.length; i++) {
        walked += Math.hypot(work[i][0] - work[i - 1][0], work[i][1] - work[i - 1][1]);
        if (!isBlocked(work[i][0], work[i][1])) { firstOpen = i; break; }
        if (walked > 22) break;
      }
      if (firstOpen > 0 && walked <= 18) {
        work = work.slice(firstOpen);
      } else {
        const nextPt = work[Math.min(work.length - 1, 4)];
        const exitPt = findDoorExit(work[0][0], work[0][1], nextPt[0], nextPt[1]);
        if (exitPt) work[0] = exitPt;
      }
    }
    if (work.length >= 2 && hitSolid(work[work.length - 1][0], work[work.length - 1][1])) {
      let walked = 0, lastOpen = -1;
      for (let i = work.length - 2; i >= 0; i--) {
        walked += Math.hypot(work[i + 1][0] - work[i][0], work[i + 1][1] - work[i][1]);
        if (!isBlocked(work[i][0], work[i][1])) { lastOpen = i; break; }
        if (walked > 22) break;
      }
      if (lastOpen >= 0 && walked <= 18) {
        work = work.slice(0, lastOpen + 1);
      } else {
        const prevPt = work[Math.max(0, work.length - 5)];
        const tip = work[work.length - 1];
        const exitPt = findDoorExit(tip[0], tip[1], prevPt[0], prevPt[1]);
        if (exitPt) work[work.length - 1] = exitPt;
      }
    }
  }
  if (work.length < 2) return work;

  // Local bounded 2D A* detour from clear point A to clear point B around intervening solids.
  const runLocalAStar = (ax, az, bx, bz, spanPts) => {
    let minX = Math.min(ax, bx), maxX = Math.max(ax, bx);
    let minZ = Math.min(az, bz), maxZ = Math.max(az, bz);
    for (let i = 0; i < spanPts.length; i++) {
      const p = spanPts[i];
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (p[1] < minZ) minZ = p[1]; if (p[1] > maxZ) maxZ = p[1];
    }
    minX -= padM; maxX += padM;
    minZ -= padM; maxZ += padM;
    const spanMax = Math.max(maxX - minX, maxZ - minZ);
    const step = Math.max(cellM, spanMax / 60);
    const nx = Math.min(65, Math.ceil((maxX - minX) / step) + 1);
    const nz = Math.min(65, Math.ceil((maxZ - minZ) / step) + 1);
    const total = nx * nz;
    const state = new Int8Array(total); // 0 unseen, 1 clear, 2 nearWall, -1 blocked
    const cellX = (i) => minX + i * step;
    const cellZ = (j) => minZ + j * step;
    const evalCell = (i, j) => {
      if (i < 0 || j < 0 || i >= nx || j >= nz) return -1;
      const c = j * nx + i;
      const cur = state[c];
      if (cur !== 0) return cur;
      const wx = cellX(i), wz = cellZ(j);
      if (isBlocked(wx, wz)) { state[c] = -1; return -1; }
      const nearWall = !preservePoint?.(wx, wz) && Boolean(solids(wx, wz, ex + 0.75));
      state[c] = nearWall ? 2 : 1;
      return state[c];
    };
    const snapCell = (wx, wz) => {
      const ci = Math.max(0, Math.min(nx - 1, Math.round((wx - minX) / step)));
      const cj = Math.max(0, Math.min(nz - 1, Math.round((wz - minZ) / step)));
      if (evalCell(ci, cj) > 0 && segClear(wx, wz, cellX(ci), cellZ(cj), 0.5)) return cj * nx + ci;
      let best = -1, bestD = Infinity;
      for (let r = 1; r <= 3 && best < 0; r++) {
        for (let dj = -r; dj <= r; dj++) {
          for (let di = -r; di <= r; di++) {
            if (Math.abs(di) !== r && Math.abs(dj) !== r) continue;
            if (evalCell(ci + di, cj + dj) > 0) {
              const cx = cellX(ci + di), cz = cellZ(cj + dj);
              if (!segClear(wx, wz, cx, cz, 0.5)) continue;
              const d = Math.hypot(cx - wx, cz - wz);
              if (d < bestD) { bestD = d; best = (cj + dj) * nx + (ci + di); }
            }
          }
        }
      }
      return best;
    };
    const startC = snapCell(ax, az), goalC = snapCell(bx, bz);
    if (startC < 0 || goalC < 0) return null;
    if (startC === goalC) return segClear(ax, az, bx, bz) ? [[ax, az], [bx, bz]] : null;

    const gCost = new Float32Array(total).fill(Infinity);
    const parent = new Int32Array(total).fill(-1);
    const closed = new Uint8Array(total);
    const heap = new CostHeap();
    const goalI = goalC % nx, goalJ = Math.floor(goalC / nx);
    const goalX = cellX(goalI), goalZ = cellZ(goalJ);
    gCost[startC] = 0;
    heap.push(Math.hypot(cellX(startC % nx) - goalX, cellZ(Math.floor(startC / nx)) - goalZ), startC);
    let pops = 0, found = false;
    while (heap.size && pops++ < maxPops) {
      const c = heap.pop();
      if (closed[c]) continue;
      closed[c] = 1;
      if (c === goalC) { found = true; break; }
      const ci = c % nx, cj = Math.floor(c / nx), gc = gCost[c];
      const cwx = cellX(ci), cwz = cellZ(cj);
      for (let d = 0; d < 8; d++) {
        const [di, dj, mul] = SOLID_ASTAR_DIRS[d];
        const ni = ci + di, nj = cj + dj;
        const st = evalCell(ni, nj);
        if (st <= 0) continue;
        // Strict corner-cutting guard on diagonals AND midpoint check so A* never steps across thin wall corners.
        if (mul > 1 && (evalCell(ci + di, cj) <= 0 || evalCell(ci, cj + dj) <= 0)) continue;
        const nwx = cellX(ni), nwz = cellZ(nj);
        if (isBlocked(0.5 * (cwx + nwx), 0.5 * (cwz + nwz))) continue;
        const nc = nj * nx + ni;
        if (closed[nc]) continue;
        const moveCost = step * mul * (st === 2 ? 1.55 : 1.0);
        const ng = gc + moveCost;
        if (ng < gCost[nc]) {
          gCost[nc] = ng;
          parent[nc] = c;
          const h = Math.hypot(nwx - goalX, nwz - goalZ);
          heap.push(ng + h * 1.05, nc);
        }
      }
    }
    if (!found) return null;

    // Reconstruct grid path and greedily string-pull visible segments to eliminate grid staircasing.
    const rawPath = [];
    for (let c = goalC; c !== -1; c = parent[c]) rawPath.push([cellX(c % nx), cellZ(Math.floor(c / nx))]);
    rawPath.reverse();
    const chain = [[ax, az], ...rawPath, [bx, bz]];
    const pulled = [chain[0]];
    let curIdx = 0;
    while (curIdx < chain.length - 1) {
      let farIdx = curIdx + 1;
      const cur = chain[curIdx];
      const maxJump = Math.min(chain.length - 1, curIdx + 24);
      for (let j = maxJump; j > curIdx + 1; j--) {
        if (segClear(cur[0], cur[1], chain[j][0], chain[j][1], 0.65)) {
          farIdx = j;
          break;
        }
      }
      pulled.push(chain[farIdx]);
      curIdx = farIdx;
    }
    // Reject absurd detours (e.g. circling half a walled city when a gate wasn't within reach).
    const directD = Math.hypot(bx - ax, bz - az);
    let pathLen = 0;
    for (let i = 1; i < pulled.length; i++) pathLen += Math.hypot(pulled[i][0] - pulled[i - 1][0], pulled[i][1] - pulled[i - 1][1]);
    if (pathLen > Math.max(160, directD * 5.0)) return null;
    // Verify every segment of pulled path is clear of solids.
    for (let i = 1; i < pulled.length; i++) {
      if (segHitsSolid(pulled[i - 1][0], pulled[i - 1][1], pulled[i][0], pulled[i][1], 0.65)) return null;
    }
    return pulled;
  };

  // 4. Resolve interior blocked spans (first via fast normal push-out, then via local A*).
  const out = [];
  let astarUsed = 0;
  let i = 0;
  while (i < work.length) {
    if (!hitSolid(work[i][0], work[i][1])) {
      // Also guard chords between two clear vertices that nick a building corner.
      if (out.length > 0 && segHitsSolid(out[out.length - 1][0], out[out.length - 1][1], work[i][0], work[i][1], 0.7)) {
        const prev = out[out.length - 1], cur = work[i];
        const det = astarUsed < maxAStarSpans ? runLocalAStar(prev[0], prev[1], cur[0], cur[1], [prev, cur]) : null;
        if (det && det.length >= 2) {
          astarUsed++;
          for (let k = 1; k < det.length; k++) out.push(det[k]);
          i++;
          continue;
        }
      }
      out.push(work[i]);
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < work.length && hitSolid(work[j + 1][0], work[j + 1][1])) j++;
    const hasBefore = out.length > 0;
    const hasAfter = j + 1 < work.length;
    if (hasBefore && hasAfter) {
      const A = out[out.length - 1];
      const B = work[j + 1];
      const span = work.slice(i, j + 1);
      // Pass 1: Fast lateral push-out along exact outward solid normal (handles narrow-alley offsets cleanly).
      let nudgedOk = typeof solids.hitAt === 'function';
      const nudged = nudgedOk ? new Array(span.length) : null;
      if (nudgedOk) {
        for (let s = 0; s < span.length; s++) {
          let nx = span[s][0], nz = span[s][1];
          let moved = 0;
          for (let it = 0; it < 3; it++) {
            const h = solids.hitAt(nx, nz, ex);
            if (!h) break;
            const d = h.pen + 0.30;
            nx += h.nx * d;
            nz += h.nz * d;
            moved += d;
            if (moved > 4.2) { nudgedOk = false; break; }
          }
          if (!nudgedOk || isBlocked(nx, nz)) { nudgedOk = false; break; }
          nudged[s] = [nx, nz];
        }
        if (nudgedOk) {
          let prevP = A;
          for (let s = 0; s < nudged.length; s++) {
            if (segHitsSolid(prevP[0], prevP[1], nudged[s][0], nudged[s][1], 0.7)) { nudgedOk = false; break; }
            prevP = nudged[s];
          }
          if (nudgedOk && segHitsSolid(prevP[0], prevP[1], B[0], B[1], 0.7)) nudgedOk = false;
        }
      }
      if (nudgedOk) {
        // Gentle 1-pass smoothing on nudged points only where segments stay 100% clear.
        for (let s = 0; s < nudged.length; s++) {
          const p0 = s === 0 ? A : nudged[s - 1];
          const p2 = s === nudged.length - 1 ? B : nudged[s + 1];
          const mx = 0.5 * nudged[s][0] + 0.25 * (p0[0] + p2[0]);
          const mz = 0.5 * nudged[s][1] + 0.25 * (p0[1] + p2[1]);
          if (!isBlocked(mx, mz) && !segHitsSolid(p0[0], p0[1], mx, mz, 0.7) && !segHitsSolid(mx, mz, p2[0], p2[1], 0.7)) {
            nudged[s] = [mx, mz];
          }
        }
        for (let s = 0; s < nudged.length; s++) out.push(nudged[s]);
        i = j + 1;
        continue;
      }
      // Pass 2: Local 2D A* detour around the blocking building(s), bastion, or wall.
      if (astarUsed < maxAStarSpans) {
        const det = runLocalAStar(A[0], A[1], B[0], B[1], span);
        if (det && det.length >= 2) {
          astarUsed++;
          for (let k = 1; k < det.length - 1; k++) out.push(det[k]);
          i = j + 1;
          continue;
        }
      }
    }
    // Pass 3: Unresolved barrier — keep blocked points so caller's longest-open-run filter cuts cleanly at the wall.
    for (let k = i; k <= j; k++) out.push(work[k]);
    i = j + 1;
  }
  return out;
}

// ---- Physical 3D Marketplace Stall Vendors (100% GPU-posed via TOWNSFOLK_WALK + WALKER_VENDOR_FLAG) ----
const VENDOR_STALL_TRADES = Object.freeze([
  { role: 'spicer', wares: 'a spice stall' },
  { role: 'baker', wares: 'a bread stall' },
  { role: 'draper', wares: 'a cloth stall' },
  { role: 'fishmonger', wares: 'a fish stall' },
  { role: 'vintner', wares: 'a wine stall' },
  { role: 'fruiterer', wares: 'a fruit stall' },
  { role: 'potter', wares: 'a pottery stall' },
  { role: 'chandler', wares: 'a tallow & wax stall' },
  { role: 'butcher', wares: 'a meat stall' },
  { role: 'cheesemonger', wares: 'a cheese & dairy stall' },
  { role: 'mercer', wares: 'a linen & ribbon stall' },
  { role: 'cordwainer', wares: 'a leather & shoe stall' },
]);
const VENDOR_MALE_NAMES = Object.freeze([
  'Afonso', 'Álvaro', 'António', 'Baltasar', 'Bartolomeu', 'Cristóvão', 'Diogo', 'Duarte',
  'Estêvão', 'Fernão', 'Francisco', 'Gaspar', 'Gil', 'Gonçalo', 'João', 'Lourenço',
  'Manuel', 'Martim', 'Mateus', 'Nuno', 'Pedro', 'Rodrigo', 'Rui', 'Sebastião', 'Simão', 'Tomé',
]);
const VENDOR_FEMALE_NAMES = Object.freeze([
  'Aldonça', 'Ana', 'Beatriz', 'Branca', 'Catarina', 'Constança', 'Elvira', 'Filipa',
  'Francisca', 'Guiomar', 'Inês', 'Isabel', 'Joana', 'Leonor', 'Luísa', 'Madalena',
  'Margarida', 'Maria', 'Marta', 'Mecía', 'Teresa', 'Violante',
]);
const VENDOR_SURNAMES = Object.freeze([
  'Almeida', 'Alves', 'Borges', 'Cardoso', 'Carvalho', 'Coelho', 'Costa', 'Dias',
  'Esteves', 'Fernandes', 'Ferreira', 'Gomes', 'Gonçalves', 'Lopes', 'Machado', 'Martins',
  'Mendes', 'Monteiro', 'Nunes', 'Oliveira', 'Pereira', 'Pires', 'Ribeiro', 'Rodrigues', 'Silva', 'Sousa', 'Teixeira', 'Vieira',
]);
const VENDOR_NAMES_BY_CULTURE = Object.freeze({
  spanish: Object.freeze({
    male: ['Alonso', 'Andrés', 'Bartolomé', 'Cristóbal', 'Diego', 'Esteban', 'Felipe', 'Francisco', 'Gaspar', 'Gonzalo', 'Hernán', 'Juan', 'Lorenzo', 'Luis', 'Martín', 'Mateo', 'Miguel', 'Pedro', 'Rodrigo', 'Sebastián'],
    female: ['Ana', 'Beatriz', 'Catalina', 'Clara', 'Constanza', 'Elena', 'Elvira', 'Francisca', 'Inés', 'Isabel', 'Juana', 'Leonor', 'Lucía', 'Magdalena', 'María', 'Marta', 'Mencía', 'Teresa'],
    surname: ['Aguilar', 'Álvarez', 'Castillo', 'Castro', 'Delgado', 'Díaz', 'Fernández', 'García', 'Gómez', 'González', 'Gutiérrez', 'Hernández', 'Jiménez', 'López', 'Martín', 'Mendoza', 'Morales', 'Moreno', 'Muñoz', 'Navarro', 'Ortiz', 'Pérez', 'Ramírez', 'Ruiz', 'Sánchez', 'Torres', 'Vargas'],
  }),
  english: Object.freeze({
    male: ['Arthur', 'Edward', 'Francis', 'George', 'Henry', 'Hugh', 'James', 'John', 'Nicholas', 'Peter', 'Richard', 'Robert', 'Roger', 'Thomas', 'Walter', 'William'],
    female: ['Agnes', 'Alice', 'Anne', 'Bridget', 'Catherine', 'Dorothy', 'Eleanor', 'Elizabeth', 'Hannah', 'Jane', 'Joan', 'Margaret', 'Martha', 'Mary', 'Sarah', 'Susanna'],
    surname: ['Baker', 'Bennett', 'Carter', 'Clarke', 'Cooper', 'Fletcher', 'Fuller', 'Green', 'Harris', 'Miller', 'Parker', 'Smith', 'Taylor', 'Turner', 'Walker', 'Wright'],
  }),
  dutch: Object.freeze({
    male: ['Adriaen', 'Barent', 'Claes', 'Cornelis', 'Dirck', 'Frans', 'Gerrit', 'Hendrick', 'Jacob', 'Jan', 'Joost', 'Laurens', 'Pieter', 'Willem'],
    female: ['Aeltje', 'Annetje', 'Catalina', 'Cornelia', 'Geertje', 'Grietje', 'Hendrickje', 'Jannetje', 'Lysbeth', 'Machteld', 'Maritje', 'Neeltje', 'Trijntje'],
    surname: ['Bakker', 'Brouwer', 'de Vries', 'Jansen', 'Koster', 'Kuiper', 'Meijer', 'Mulder', 'Smit', 'van Dijk', 'Vermeer', 'Visser'],
  }),
  french: Object.freeze({
    male: ['Antoine', 'Charles', 'Claude', 'Étienne', 'François', 'Guillaume', 'Henri', 'Jacques', 'Jean', 'Louis', 'Mathieu', 'Nicolas', 'Pierre', 'René'],
    female: ['Anne', 'Catherine', 'Charlotte', 'Claire', 'Françoise', 'Hélène', 'Isabelle', 'Jeanne', 'Louise', 'Madeleine', 'Marguerite', 'Marie', 'Suzanne'],
    surname: ['Bernard', 'Blanc', 'Chevalier', 'Dubois', 'Dupont', 'Faure', 'Fournier', 'Girard', 'Laurent', 'Lefèvre', 'Mercier', 'Moreau', 'Roux'],
  }),
  italian: Object.freeze({
    male: ['Alessandro', 'Andrea', 'Antonio', 'Bartolomeo', 'Bernardo', 'Domenico', 'Francesco', 'Giacomo', 'Giovanni', 'Lorenzo', 'Marco', 'Matteo', 'Niccolò', 'Pietro', 'Tommaso'],
    female: ['Agnese', 'Beatrice', 'Bianca', 'Caterina', 'Chiara', 'Elena', 'Elisabetta', 'Francesca', 'Giovanna', 'Isabella', 'Laura', 'Lucrezia', 'Maddalena', 'Maria'],
    surname: ['Barbarigo', 'Contarini', 'Dandolo', 'Falier', 'Foscari', 'Grimani', 'Loredan', 'Marcello', 'Mocenigo', 'Morosini', 'Pesaro', 'Tiepolo', 'Venier'],
  }),
});

function vendorNamesForKey(seedKey) {
  const k = String(seedKey ?? '').toLowerCase();
  if (/sevill|cadiz|sanlucar|huelva|palos|coruna|las-palmas|tenerife|santo-domingo|havana|habana|san-juan|cartagena|veracruz|campeche|santa-marta|cumana|coro|panama|acapulco|trujillo|callao|st-augustine|portobelo|manila|iberian|castil|spain/.test(k)) return VENDOR_NAMES_BY_CULTURE.spanish;
  if (/jamestown|plymouth|boston|philadelphia|charleston|bridgetown|port-royal|nassau|bermuda|st-kitts|anglo|england|bristol|london/.test(k)) return VENDOR_NAMES_BY_CULTURE.english;
  if (/new-amsterdam|curacao|batavia|cape-town|antwerp|amsterdam|dutch|nether/.test(k)) return VENDOR_NAMES_BY_CULTURE.dutch;
  if (/quebec|tortuga|martinique|cap-francois|dieppe|bordeaux|french|france/.test(k)) return VENDOR_NAMES_BY_CULTURE.french;
  if (/venice|venezia|genoa|italian|venetian/.test(k)) return VENDOR_NAMES_BY_CULTURE.italian;
  return { male: VENDOR_MALE_NAMES, female: VENDOR_FEMALE_NAMES, surname: VENDOR_SURNAMES };
}
const MARKET_VENDOR_TRADES = new Set([
  'merchant', 'baker', 'butcher', 'weaver', 'tailor', 'potter', 'brewer', 'cobbler',
  'chandler', 'tanner', 'fisher', 'vintner', 'draper', 'mercer', 'spicer', 'miller',
  'fruiterer', 'fishmonger', 'cheesemonger', 'cordwainer', 'artisan', 'smith', 'cooper',
]);

function vendorHashUnit(seed, salt) {
  let h = (Math.imul(seed | 0, 2654435761) ^ Math.imul((salt | 0) + 1, 40503)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0;
  h ^= h >>> 16;
  return (h >>> 8) / 16777216;
}

// Compute the exact physical standing point & inward customer-facing direction for a vendor at a `STALL`
// (`js/old-world-buildings.js`: oak counter x ∈ [-1.1, 1.1], z ∈ [-1.5, 1.5], corner posts at (±1.3, ±1.7),
// canopy x ∈ [-1.4, 1.4], z ∈ [-1.8, 1.8]). Local +X is the sheltered rear of the stall; local -X faces
// directly across the counter into the market square toward the market cross & shoppers.
export function computeStallVendorStation(stall, { heightAt = null, blocked = null, index = 0 } = {}) {
  if (!stall || !Number.isFinite(stall.x) || !Number.isFinite(stall.z)) return null;
  const yaw = Number.isFinite(stall.yaw) ? stall.yaw : 0;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const seed = ((Math.round(stall.x * 10) * 73856093) ^ (Math.round(stall.z * 10) * 19349663) ^ ((index + 1) * 83492791)) | 0;
  const lzOff = (vendorHashUnit(seed, 3) - 0.5) * 0.72; // [-0.36, +0.36] m: wide clear of corner posts at ±1.70 m
  // Preferred station: behind the counter (+X = +1.44 m), facing -X across the counter toward the market cross.
  // Fallbacks if a steep wall/building crowds the outer rear edge: opposite face (-X) or open ends (±Z).
  const candidates = [
    { lx: 1.44, lz: lzOff, fxL: -1, fzL: 0 },
    { lx: -1.44, lz: lzOff, fxL: 1, fzL: 0 },
    { lx: 0, lz: 2.02, fxL: 0, fzL: -1 },
    { lx: 0, lz: -2.02, fxL: 0, fzL: 1 },
  ];
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    const x = stall.x + cand.lx * c + cand.lz * s;
    const z = stall.z - cand.lx * s + cand.lz * c;
    if (blocked?.(x, z)) continue;
    const gy = typeof heightAt === 'function' ? heightAt(x, z) : (Number.isFinite(stall.y) ? stall.y : 2.0);
    if (!Number.isFinite(gy) || gy < 0.25) continue;
    // Reject steep cliff drops relative to the stall plinth.
    if (Number.isFinite(stall.y) && Math.abs(gy - stall.y) > 1.35 && i + 1 < candidates.length) continue;
    const faceX = cand.fxL * c + cand.fzL * s;
    const faceZ = -cand.fxL * s + cand.fzL * c;
    const fl = Math.hypot(faceX, faceZ) || 1;
    const fx = faceX / fl, fz = faceZ / fl;
    return { x, y: gy, z, fx, fz, heading: Math.atan2(fx, fz), side: i === 0 ? 'rear' : 'alt' };
  }
  // Last-resort placement directly at the primary rear counter position using stall.y.
  const x = stall.x + 1.44 * c + lzOff * s;
  const z = stall.z - 1.44 * s + lzOff * c;
  const y = typeof heightAt === 'function' && Number.isFinite(heightAt(x, z)) ? heightAt(x, z) : (stall.y ?? 2.0);
  const fx = -c, fz = s;
  return { x, y, z, fx, fz, heading: Math.atan2(fx, fz), side: 'rear' };
}

export function buildMarketVendorSeeds(furniture, {
  heightAt = null,
  blocked = null,
  soulsPool = null,
  seedKey = 'market',
  indigenous = false,
} = {}) {
  const empty = {
    samples: new Float32Array(0),
    walkers: new Float32Array(0),
    people: 0,
    vendorCount: 0,
    souls: [],
    usedSoulIds: new Set(),
  };
  if (indigenous || !Array.isArray(furniture) || !furniture.length) return empty;
  const stalls = [];
  for (let i = 0; i < furniture.length; i++) {
    if (furniture[i]?.kind === 'stall') stalls.push(furniture[i]);
  }
  if (!stalls.length) return empty;

  let keyHash = 2166136261 >>> 0;
  const ks = String(seedKey ?? 'market');
  for (let i = 0; i < ks.length; i++) keyHash = Math.imul(keyHash ^ ks.charCodeAt(i), 16777619) >>> 0;

  // Prepare prioritized pool of real living adult souls when supplied by Castle & Commons (`board-folk.js`).
  const available = Array.isArray(soulsPool)
    ? soulsPool.filter((s) => s && !s.dead && (s.age == null || (s.age >= 16 && s.age <= 70)))
    : [];
  const usedSoulIds = new Set();
  const pickBoardSoul = (stall) => {
    if (!available.length) return null;
    let bestIdx = -1, bestScore = -1;
    for (let i = 0; i < available.length; i++) {
      const s = available[i];
      if (!s || (s.id != null && usedSoulIds.has(s.id))) continue;
      let score = 1;
      if (Number.isInteger(stall.si) && s.si === stall.si) score += 8;
      else if (stall.place && s.settlement && s.settlement === stall.place) score += 8;
      if (MARKET_VENDOR_TRADES.has(String(s.role ?? '').toLowerCase())) score += 4;
      if (score > bestScore) { bestScore = score; bestIdx = i; }
      if (score >= 13) break;
    }
    if (bestIdx < 0) return null;
    const chosen = available[bestIdx];
    available[bestIdx] = null;
    if (chosen.id != null) usedSoulIds.add(chosen.id);
    return chosen;
  };

  const sampleArr = [];
  const walkerRecs = [];
  const souls = [];
  for (let i = 0; i < stalls.length; i++) {
    const stall = stalls[i];
    const station = computeStallVendorStation(stall, { heightAt, blocked, index: i });
    if (!station) continue;
    const first = sampleArr.length / 4;
    const hwPack = packRouteHalfWidthSlope(0.45, 0, false);
    sampleArr.push(
      station.x, station.y, station.z, hwPack,
      station.x + station.fx * ROUTE_STEP_M, station.y, station.z + station.fz * ROUTE_STEP_M, hwPack,
    );

    const seed = (keyHash ^ Math.imul(i + 1, 2654435761) ^ Math.imul(Math.round(stall.x * 10), 73856093)) >>> 0;
    const trade = VENDOR_STALL_TRADES[(Number.isInteger(stall.stallIndex) ? stall.stallIndex : i) % VENDOR_STALL_TRADES.length];
    const boardSoul = pickBoardSoul(stall);
    let soul;
    if (boardSoul) {
      const placeLabel = stall.place ? ` at ${stall.place} market` : ' at the market';
      soul = {
        ...boardSoul,
        role: boardSoul.role || trade.role,
        goal: 'vendor',
        vendor: true,
        stallIndex: Number.isInteger(stall.stallIndex) ? stall.stallIndex : i,
        there: `tending ${trade.wares}${placeLabel}`,
        via: '',
        home: [station.x, station.z],
        to: [station.x, station.z],
        planned: true,
        ...(stall.place ? { settlement: stall.place } : {}),
        ...(Number.isInteger(stall.si) ? { si: stall.si } : {}),
      };
      delete soul.mounted;
    } else {
      const isFemale = vendorHashUnit(seed, 5) < 0.44;
      const pool = vendorNamesForKey(`${seedKey ?? ''} ${stall.place ?? ''}`);
      const firstList = isFemale ? pool.female : pool.male;
      const fn = firstList[Math.floor(vendorHashUnit(seed, 7) * firstList.length) % firstList.length];
      const sn = pool.surname[Math.floor(vendorHashUnit(seed, 11) * pool.surname.length) % pool.surname.length];
      const age = 22 + Math.floor(vendorHashUnit(seed, 13) * 34);
      const placeLabel = stall.place ? ` at ${stall.place} market` : ' at the market';
      soul = {
        id: 1_960_000 + ((seed % 30_000) + i),
        name: fn,
        surname: sn,
        sex: isFemale ? 'f' : 'm',
        age,
        role: trade.role,
        goal: 'vendor',
        vendor: true,
        stallIndex: Number.isInteger(stall.stallIndex) ? stall.stallIndex : i,
        there: `tending ${trade.wares}${placeLabel}`,
        via: '',
        home: [station.x, station.z],
        to: [station.x, station.z],
        planned: true,
        ...(stall.place ? { settlement: stall.place } : {}),
        ...(Number.isInteger(stall.si) ? { si: stall.si } : {}),
      };
    }
    const sexBit = soul.sex === 'f' ? 1 : 0;
    const ageByte = Math.max(16, Math.min(75, Math.round(soul.age ?? 34))) & 0xff;
    const look = Math.floor(vendorHashUnit(seed, 17) * 0xffff);
    const phase = vendorHashUnit(seed, 19);
    // Low `abroad` (0.04..0.14) ensures every market stall is reliably manned throughout daylight hours.
    const abroad = 0.04 + vendorHashUnit(seed, 23) * 0.10;
    const flags = sexBit | 2 | 4 | WALKER_VENDOR_FLAG | (ageByte << 8);
    walkerRecs.push({ first, count: 2, phase, speed: 1.0, lengthM: ROUTE_STEP_M, abroad, look, flags });
    souls.push(soul);
  }

  const people = walkerRecs.length;
  const buf = new ArrayBuffer(people * WALKER_WORDS * 4);
  const wf = new Float32Array(buf), wu = new Uint32Array(buf);
  for (let i = 0; i < people; i++) {
    const r = walkerRecs[i], at = i * WALKER_WORDS;
    wu[at] = r.first;
    wu[at + 1] = r.count;
    wf[at + 2] = r.phase;
    wf[at + 3] = r.speed;
    wf[at + 4] = 0;
    wf[at + 5] = 0;
    wf[at + 6] = 0;
    wf[at + 7] = 0;
    wf[at + 8] = r.lengthM;
    wf[at + 9] = r.abroad;
    wu[at + 10] = r.look;
    wu[at + 11] = r.flags;
  }
  return {
    samples: new Float32Array(sampleArr),
    walkers: wf,
    people,
    vendorCount: people,
    souls,
    usedSoulIds,
  };
}
// The walkable top of a mole or quay, and how far either side of its middle one may walk: a mole's between its curbs.
function deckOf(inst) {
  if (inst.deck == null) return null;
  return { y: inst.y + inst.deck, halfWidth: inst.width * 0.5 - (inst.kind === 'pier' ? 0.9 : 0) };
}

function chaikin(points) {
  const out = [points[0]];
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, az] = points[i], [bx, bz] = points[i + 1];
    out.push([ax * 0.75 + bx * 0.25, az * 0.75 + bz * 0.25], [ax * 0.25 + bx * 0.75, az * 0.25 + bz * 0.75]);
  }
  out.push(points[points.length - 1]);
  return out;
}
function polylineLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  return total;
}
function resample(points, step) {
  const out = [points[0]];
  let carried = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1], [bx, bz] = points[i];
    const length = Math.hypot(bx - ax, bz - az);
    if (length <= 0) continue;
    let along = step - carried;
    while (along <= length) {
      out.push([ax + (bx - ax) * (along / length), az + (bz - az) * (along / length)]);
      along += step;
    }
    carried = length - (along - step);
  }
  const last = points[points.length - 1], tail = out[out.length - 1];
  if (Math.hypot(last[0] - tail[0], last[1] - tail[1]) > step * 0.25) out.push(last);
  return out;
}

function chooseDoor(inst, grid, towards) {
  const hw = inst.width * 0.5, hl = inst.length * 0.5;
  if (inst.kind === 'plaza') {
    const cell = nearestFreeCell(grid, inst.x, inst.z);
    if (cell < 0) return null;
    const pt = { x: grid.x(cell), z: grid.z(cell) };
    return { inst, cell, outside: pt, inside: pt };
  }
  if (inst.kind === 'pier') {
    // People walk out along the pier deck, stopping clear of the pierhead capstan and Padrão beacon plinth.
    const reach = Math.max(2.0, hl - 8.2);
    const a = localToWorld(inst, 0, reach), b = localToWorld(inst, 0, -reach);
    const head = grid.groundAt(a.x, a.z) < grid.groundAt(b.x, b.z) ? a : b;
    const cell = nearestFreeCell(grid, head.x, head.z);
    return cell < 0 ? null : { inst, cell, outside: head, inside: head };
  }
  const sides = [[-1, 0], [1, 0], [0, -1], [0, 1]].map(([sx, sz]) => {
    const middle = localToWorld(inst, sx * hw, sz * hl);
    return { sx, sz, facing: (middle.x - inst.x) * (towards.x - inst.x) + (middle.z - inst.z) * (towards.z - inst.z) };
  });
  // A shed's door is in its landward end (+z, its water end at -z), else in a side.
  for (const { sx, sz } of [sides[3], sides[0], sides[1], sides[2]]) {
    const reach = (sx ? hw : hl) + WALL_CLEARANCE_M + CELL_M * 0.5;
    const outside = localToWorld(inst, sx * reach, sz * reach);
    const cell = nearestFreeCell(grid, outside.x, outside.z);
    if (cell < 0) continue;
    if (Math.hypot(grid.x(cell) - outside.x, grid.z(cell) - outside.z) > CELL_M * 2.5) continue;
    const insideReach = Math.max(0, (sx ? hw : hl) - 1.6);
    return { inst, cell, outside, inside: localToWorld(inst, sx * insideReach, sz * insideReach) };
  }
  return null;
}
function nearestFreeCell(grid, x, z) {
  const start = grid.at(x, z);
  if (start < 0) return -1;
  if (Number.isFinite(grid.cost[start])) return start;
  const si = start % grid.nx, sj = Math.floor(start / grid.nx);
  for (let r = 1; r <= 4; r++) {
    let best = -1, bestD = Infinity;
    for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
      const i = si + di, j = sj + dj;
      if (i < 0 || j < 0 || i >= grid.nx || j >= grid.nz) continue;
      const c = j * grid.nx + i;
      if (!Number.isFinite(grid.cost[c])) continue;
      const d = Math.hypot(grid.x(c) - x, grid.z(c) - z);
      if (d < bestD) { bestD = d; best = c; }
    }
    if (best >= 0) return best;
  }
  return -1;
}

// Straight runs where nothing solid is crossed and the way stays near the walked line.
function straighten(grid, path) {
  const clear = (a, b) => {
    const ax = grid.x(a), az = grid.z(a), bx = grid.x(b), bz = grid.z(b);
    const steps = Math.ceil(Math.hypot(bx - ax, bz - az) / (grid.cell * 0.5));
    for (let s = 1; s < steps; s++) {
      const c = grid.at(ax + ((bx - ax) * s) / steps, az + ((bz - az) * s) / steps);
      if (c < 0 || !Number.isFinite(grid.cost[c])) return false;
    }
    return true;
  };
  const kept = [path[0]];
  let i = 0;
  while (i < path.length - 1) {
    let j = Math.min(path.length - 1, i + 14);
    while (j > i + 1 && !clear(path[i], path[j])) j--;
    kept.push(path[j]);
    i = j;
  }
  return kept;
}

function starPolyEdge(poly, x, z) {
  const rad = poly.rad, n = rad.length;
  const dx = x - poly.x, dz = z - poly.z;
  const d = Math.hypot(dx, dz);
  if (d > poly.R + STREET_FIELD_RANGE_M) return d - poly.R;
  const a = (Math.atan2(dz, dx) / (2 * Math.PI)) * n;
  const i = Math.floor(a), f = a - i;
  const r = rad[((i % n) + n) % n] * (1 - f) + rad[(((i + 1) % n) + n) % n] * f;
  return d - r;
}

function boxEdge(box, x, z) {
  const dx = x - box.x, dz = z - box.z;
  const lx = Math.abs(dx * box.c - dz * box.s) - box.hw;
  const lz = Math.abs(dx * box.s + dz * box.c) - box.hd;
  if (lx > 0 && lz > 0) return Math.hypot(lx, lz);
  return Math.max(lx, lz);
}

function collectContactAoBoxes(lots, waterfront, works) {
  const out = [];
  for (const lot of lots || []) {
    if (!lot || lot.isWharf || !Number.isFinite(lot.x) || !Number.isFinite(lot.z) || !(lot.w > 0) || !(lot.d > 0)) continue;
    const hw = lot.w * 0.5, hd = lot.d * 0.5;
    const c = Number.isFinite(lot.c) ? lot.c : Math.cos(lot.yaw ?? 0);
    const s = Number.isFinite(lot.s) ? lot.s : Math.sin(lot.yaw ?? 0);
    out.push({ x: lot.x, z: lot.z, hw, hd, c, s, R: Math.hypot(hw, hd) });
  }
  for (const w of works || []) {
    if (!w || !Number.isFinite(w.x) || !Number.isFinite(w.z)) continue;
    const hw = (w.width || w.w || 6) * 0.5, hd = (w.length || w.d || 6) * 0.5;
    const yaw = w.yaw ?? w.rotY ?? 0;
    out.push({ x: w.x, z: w.z, hw, hd, c: Math.cos(yaw), s: Math.sin(yaw), R: Math.hypot(hw, hd) });
  }
  for (const wf of waterfront || []) {
    if (!wf || wf.kind !== 'quay' || !Number.isFinite(wf.x) || !Number.isFinite(wf.z)) continue;
    const hw = (wf.width || 8) * 0.5, hd = (wf.length || 8) * 0.5;
    const yaw = wf.yaw ?? 0;
    out.push({ x: wf.x, z: wf.z, hw, hd, c: Math.cos(yaw), s: Math.sin(yaw), R: Math.hypot(hw, hd) });
  }
  return out;
}

function buildUrbanApronWays({ lots, waterfront, paving } = {}) {
  const ways = [];
  const pVal = Number.isFinite(paving?.plazaPavedVal) ? paving.plazaPavedVal : 0.90;
  const courtyardM = Number.isFinite(paving?.courtyardApronM) ? paving.courtyardApronM : 4.2;
  const quayApronM = Number.isFinite(paving?.quayApronM) ? paving.quayApronM : 16.0;
  if (pVal < 0.65) return ways;
  let qSumX = 0, qSumZ = 0, qCount = 0;
  // 1. Broad cobbled landing promenade inland behind every stone quay so waterfront plazas read as crisp stone setts.
  if (quayApronM > 1) {
    for (const wf of waterfront || []) {
      if (!wf || wf.kind !== 'quay' || wf.arches || !Number.isFinite(wf.x) || !Number.isFinite(wf.z)) continue;
      const yaw = wf.yaw ?? 0, c = Math.cos(yaw), s = Math.sin(yaw);
      const qLen = wf.length || 8, qWid = wf.width || 10;
      const hw = qWid * 0.5 + 4.5;
      const hd = quayApronM * 0.5 + 1.5;
      // Local +Z = (s, c) points inland behind the stone quay face.
      const shift = qLen * 0.5 + quayApronM * 0.5 - 1.5;
      const cx = wf.x + s * shift, cz = wf.z + c * shift;
      ways.push({ box: { x: cx, z: cz, hw, hd, c, s, R: Math.hypot(hw, hd) }, paved: pVal });
      qSumX += wf.x; qSumZ += wf.z; qCount++;
    }
  }
  // 2. Paved stone courtyard & front-stoop aprons around urban core masonry lots (within 420 m of waterfront/seat)
  // so gaps between waterfront facades & market blocks stay cleanly cobbled without bloating rural farmsteads.
  if (courtyardM > 0.5) {
    const coreX = qCount > 0 ? qSumX / qCount : null;
    const coreZ = qCount > 0 ? qSumZ / qCount : null;
    for (const lot of lots || []) {
      if (!lot || lot.isWharf || lot.earthen || !Number.isFinite(lot.x) || !Number.isFinite(lot.z) || !(lot.w > 0) || !(lot.d > 0)) continue;
      if (coreX !== null && Math.hypot(lot.x - coreX, lot.z - coreZ) > 420) continue;
      const hw = lot.w * 0.5 + courtyardM;
      const hd = lot.d * 0.5 + courtyardM;
      const c = Number.isFinite(lot.c) ? lot.c : Math.cos(lot.yaw ?? 0);
      const s = Number.isFinite(lot.s) ? lot.s : Math.sin(lot.yaw ?? 0);
      ways.push({ box: { x: lot.x, z: lot.z, hw, hd, c, s, R: Math.hypot(hw, hd) }, paved: pVal });
    }
  }
  return ways;
}

function stampContactAoField(aoField, size, window, boxes, reachM = 2.8) {
  aoField.fill(255);
  if (!boxes?.length || !(reachM > 0.1)) return aoField;
  const texel = window.span / size, x0 = window.x - window.span * 0.5, z0 = window.z - window.span * 0.5;
  const x1 = x0 + window.span, z1 = z0 + window.span;
  for (let bIdx = 0; bIdx < boxes.length; bIdx++) {
    const b = boxes[bIdx];
    const reach = b.R + reachM + texel;
    if (b.x + reach < x0 || b.x - reach > x1 || b.z + reach < z0 || b.z - reach > z1) continue;
    const i0 = Math.max(0, Math.floor((b.x - reach - x0) / texel));
    const i1 = Math.min(size - 1, Math.ceil((b.x + reach - x0) / texel));
    const j0 = Math.max(0, Math.floor((b.z - reach - z0) / texel));
    const j1 = Math.min(size - 1, Math.ceil((b.z + reach - z0) / texel));
    for (let j = j0; j <= j1; j++) {
      const z = z0 + (j + 0.5) * texel;
      const dz = z - b.z;
      for (let i = i0; i <= i1; i++) {
        const x = x0 + (i + 0.5) * texel;
        const dx = x - b.x;
        const lx = Math.abs(dx * b.c - dz * b.s) - b.hw;
        const lz = Math.abs(dx * b.s + dz * b.c) - b.hd;
        const d = lx > 0 && lz > 0 ? Math.hypot(lx, lz) : Math.max(lx, lz);
        if (d < reachM) {
          const t = Math.max(0, Math.min(1, d / reachM));
          const s = t * t * (3 - 2 * t);
          // Deepest ambient occlusion right at the stone/plaster plinth foot (0.34 -> 1.0 over 2.8 m).
          const v = Math.round((0.34 + 0.66 * s) * 255);
          const k = j * size + i;
          if (v < aoField[k]) aoField[k] = v;
        }
      }
    }
  }
  return aoField;
}

function stampField(field, size, window, ways) {
  const texel = window.span / size, x0 = window.x - window.span * 0.5, z0 = window.z - window.span * 0.5;
  const edges = new Float32Array(size * size).fill(STREET_FIELD_RANGE_M - STREET_FIELD_EDGE_M);
  for (const way of ways) {
    if (way.box) {
      const box = way.box, reach = box.R + 4, pVal = Math.round((way.paved ?? 0.9) * 255);
      const i0 = Math.max(0, Math.floor((box.x - reach - x0) / texel)), i1 = Math.min(size - 1, Math.ceil((box.x + reach - x0) / texel));
      const j0 = Math.max(0, Math.floor((box.z - reach - z0) / texel)), j1 = Math.min(size - 1, Math.ceil((box.z + reach - z0) / texel));
      for (let j = j0; j <= j1; j++) {
        const z = z0 + (j + 0.5) * texel;
        for (let i = i0; i <= i1; i++) {
          const x = x0 + (i + 0.5) * texel;
          const edge = boxEdge(box, x, z), k = j * size + i;
          if (edge < edges[k]) {
            edges[k] = edge;
            field[k * 2 + 1] = pVal;
          }
        }
      }
      continue;
    }
    if (way.poly) {
      const poly = way.poly, reach = poly.R + 8, pVal = Math.round((way.paved ?? 1) * 255);
      const i0 = Math.max(0, Math.floor((poly.x - reach - x0) / texel)), i1 = Math.min(size - 1, Math.ceil((poly.x + reach - x0) / texel));
      const j0 = Math.max(0, Math.floor((poly.z - reach - z0) / texel)), j1 = Math.min(size - 1, Math.ceil((poly.z + reach - z0) / texel));
      for (let j = j0; j <= j1; j++) {
        const z = z0 + (j + 0.5) * texel;
        for (let i = i0; i <= i1; i++) {
          const x = x0 + (i + 0.5) * texel;
          const edge = starPolyEdge(poly, x, z), k = j * size + i;
          if (edge < edges[k]) {
            edges[k] = edge;
            field[k * 2 + 1] = pVal;
          }
        }
      }
      continue;
    }
    const pts = way.points;
    if (!pts || pts.length < 2) continue;
    for (let p = 1; p < pts.length; p++) {
      const [ax, az, aw, ap] = pts[p - 1], [bx, bz, bw, bp] = pts[p];
      const reach = Math.max(aw, bw) * 0.5 + 8;
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - reach - x0) / texel)), i1 = Math.min(size - 1, Math.ceil((Math.max(ax, bx) + reach - x0) / texel));
      const j0 = Math.max(0, Math.floor((Math.min(az, bz) - reach - z0) / texel)), j1 = Math.min(size - 1, Math.ceil((Math.max(az, bz) + reach - z0) / texel));
      const dx = bx - ax, dz = bz - az, lengthSq = Math.max(1e-6, dx * dx + dz * dz);
      for (let j = j0; j <= j1; j++) {
        const z = z0 + (j + 0.5) * texel;
        for (let i = i0; i <= i1; i++) {
          const x = x0 + (i + 0.5) * texel;
          const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / lengthSq));
          const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
          const edge = d - (aw + (bw - aw) * t) * 0.5, k = j * size + i;
          if (edge < edges[k]) {
            edges[k] = edge;
            field[k * 2 + 1] = Math.round((ap + (bp - ap) * t) * 255);
          }
        }
      }
    }
  }
  for (let k = 0; k < edges.length; k++) field[k * 2] = Math.round(Math.max(0, Math.min(1, (edges[k] + STREET_FIELD_EDGE_M) / STREET_FIELD_RANGE_M)) * 255);
  return field;
}

export function buildWayGrid(ways, cellM = 64) {
  const cells = new Map();
  const key = (i, j) => `${i},${j}`;
  const range = STREET_FIELD_RANGE_M;
  for (const way of ways || []) {
    if (way.box) {
      const box = way.box, reach = box.R + range;
      const entry = { way, box };
      const i0 = Math.floor((box.x - reach) / cellM), i1 = Math.floor((box.x + reach) / cellM);
      const j0 = Math.floor((box.z - reach) / cellM), j1 = Math.floor((box.z + reach) / cellM);
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const k = key(i, j);
          let list = cells.get(k);
          if (!list) cells.set(k, list = []);
          list.push(entry);
        }
      }
      continue;
    }
    if (way.poly) {
      const poly = way.poly, reach = poly.R + range;
      const entry = { way, poly };
      const i0 = Math.floor((poly.x - reach) / cellM), i1 = Math.floor((poly.x + reach) / cellM);
      const j0 = Math.floor((poly.z - reach) / cellM), j1 = Math.floor((poly.z + reach) / cellM);
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const k = key(i, j);
          let list = cells.get(k);
          if (!list) cells.set(k, list = []);
          list.push(entry);
        }
      }
      continue;
    }
    const pts = way.points;
    if (!pts || pts.length < 2) continue;
    for (let p = 1; p < pts.length; p++) {
      const [ax, az, aw] = pts[p - 1], [bx, bz, bw] = pts[p];
      const dx = bx - ax, dz = bz - az, lengthSq = Math.max(1e-6, dx * dx + dz * dz);
      const seg = { way, ax, az, bx, bz, dx, dz, lengthSq, aw, bw };
      const reach = Math.max(aw, bw) * 0.5 + range;
      const i0 = Math.floor((Math.min(ax, bx) - reach) / cellM), i1 = Math.floor((Math.max(ax, bx) + reach) / cellM);
      const j0 = Math.floor((Math.min(az, bz) - reach) / cellM), j1 = Math.floor((Math.max(az, bz) + reach) / cellM);
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const k = key(i, j);
          let list = cells.get(k);
          if (!list) cells.set(k, list = []);
          list.push(seg);
        }
      }
    }
  }
  return {
    cellM,
    edgeAt(x, z) {
      const list = cells.get(key(Math.floor(x / cellM), Math.floor(z / cellM)));
      if (!list) return STREET_FIELD_RANGE_M - STREET_FIELD_EDGE_M;
      let best = STREET_FIELD_RANGE_M - STREET_FIELD_EDGE_M;
      for (let idx = 0; idx < list.length; idx++) {
        const s = list[idx];
        let edge;
        if (s.box) {
          edge = boxEdge(s.box, x, z);
        } else if (s.poly) {
          edge = starPolyEdge(s.poly, x, z);
        } else {
          const t = Math.max(0, Math.min(1, ((x - s.ax) * s.dx + (z - s.az) * s.dz) / s.lengthSq));
          const d = Math.hypot(x - (s.ax + s.dx * t), z - (s.az + s.dz * t));
          edge = d - (s.aw + (s.bw - s.aw) * t) * 0.5;
        }
        if (edge < best) best = edge;
      }
      return best;
    },
    waysInBox(x0, z0, x1, z1) {
      const out = new Set();
      const i0 = Math.floor(x0 / cellM), i1 = Math.floor(x1 / cellM);
      const j0 = Math.floor(z0 / cellM), j1 = Math.floor(z1 / cellM);
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const list = cells.get(key(i, j));
          if (list) for (let idx = 0; idx < list.length; idx++) out.add(list[idx].way);
        }
      }
      return [...out];
    },
  };
}

// How far outside a way this point lies, in metres; negative is on it. Used to keep plants off.
// Add a city's streets and squares to a port's paving field: when the network fits inside a single
// high-resolution window it is stamped once; across a multi-settlement board an 800 m window roams at ~0.78 m/texel.
export function paveCityStreets(streets, cityWays, { mostFieldSize = MOST_FIELD_SIZE, lots = null, waterfront = null, works = null, paving = null } = {}) {
  if (!cityWays?.length) return streets;
  if (!streets) {
    streets = {
      window: { x: 0, z: 0, span: ROAMING_FIELD_SPAN_M },
      field: null, contactAoField: null, size: Math.min(mostFieldSize, ROAMING_FIELD_SIZE),
      ways: [], doors: [], samples: new Float32Array(0), walkers: new Float32Array(0), people: 0,
      stats: { fieldBytes: 0 },
    };
  }
  const hasAprons = cityWays.some((w) => Boolean(w?.box));
  const apronWays = (!hasAprons && (lots || waterfront)) ? buildUrbanApronWays({ lots, waterfront, paving }) : [];
  const mergedCityWays = apronWays.length ? [...cityWays, ...apronWays] : cityWays;
  const all = [...(streets.ways || []), ...mergedCityWays];
  const aoBoxes = (lots || waterfront || works) ? collectContactAoBoxes(lots, waterfront, works) : [];
  const aoReachM = Number.isFinite(paving?.buildingContactAoM) ? paving.buildingContactAoM : 2.8;
  let lowX = Infinity, highX = -Infinity, lowZ = Infinity, highZ = -Infinity;
  for (const way of all) {
    if (way.box) {
      const b = way.box;
      lowX = Math.min(lowX, b.x - b.R); highX = Math.max(highX, b.x + b.R);
      lowZ = Math.min(lowZ, b.z - b.R); highZ = Math.max(highZ, b.z + b.R);
      continue;
    }
    if (way.poly) {
      const p = way.poly;
      lowX = Math.min(lowX, p.x - p.R); highX = Math.max(highX, p.x + p.R);
      lowZ = Math.min(lowZ, p.z - p.R); highZ = Math.max(highZ, p.z + p.R);
      continue;
    }
    for (const [x, z, width] of way.points || []) {
      const reach = width * 0.5;
      lowX = Math.min(lowX, x - reach); highX = Math.max(highX, x + reach); lowZ = Math.min(lowZ, z - reach); highZ = Math.max(highZ, z + reach);
    }
  }
  const fullSpan = Math.max(highX - lowX, highZ - lowZ) + 2 * (STREET_FIELD_RANGE_M + 8);
  streets.allWays = all;
  streets.wayGrid = buildWayGrid(all, 64);
  if (fullSpan <= ROAMING_FIELD_SPAN_M) {
    const size = Math.min(mostFieldSize, Math.ceil(fullSpan / FIELD_METRES_PER_TEXEL));
    streets.roaming = false;
    streets.stampAt = null;
    streets.window = { x: (lowX + highX) * 0.5, z: (lowZ + highZ) * 0.5, span: fullSpan };
    streets.size = size;
    streets.field = stampField(new Uint8Array(size * size * 2), size, streets.window, all);
    streets.contactAoField = aoBoxes.length ? stampContactAoField(new Uint8Array(size * size), size, streets.window, aoBoxes, aoReachM) : null;
  } else {
    const size = Math.min(mostFieldSize, ROAMING_FIELD_SIZE);
    const seedWay = cityWays[0];
    const seedPt = seedWay?.box ? [seedWay.box.x, seedWay.box.z] : seedWay?.poly ? [seedWay.poly.x, seedWay.poly.z] : seedWay?.points?.[0];
    const initX = Number.isFinite(streets.window?.x) && (streets.ways?.length ?? 0) > 0 ? streets.window.x : (seedPt?.[0] ?? (lowX + highX) * 0.5);
    const initZ = Number.isFinite(streets.window?.z) && (streets.ways?.length ?? 0) > 0 ? streets.window.z : (seedPt?.[1] ?? (lowZ + highZ) * 0.5);
    streets.roaming = true;
    streets.size = size;
    streets.field = new Uint8Array(size * size * 2);
    streets.contactAoField = aoBoxes.length ? new Uint8Array(size * size) : null;
    streets.stampAt = (cx, cz) => {
      if (!Number.isFinite(cx) || !Number.isFinite(cz)) return false;
      const half = ROAMING_FIELD_SPAN_M * 0.5 + STREET_FIELD_RANGE_M + 8;
      streets.window = { x: cx, z: cz, span: ROAMING_FIELD_SPAN_M };
      streets.field.fill(0);
      stampField(streets.field, size, streets.window, streets.wayGrid.waysInBox(cx - half, cz - half, cx + half, cz + half));
      if (streets.contactAoField) stampContactAoField(streets.contactAoField, size, streets.window, aoBoxes, aoReachM);
      return true;
    };
    streets.stampAt(initX, initZ);
  }
  streets.cityWays = mergedCityWays;
  if (streets.stats) streets.stats.fieldBytes = streets.field.byteLength;
  return streets;
}

export function streetEdgeAt(streets, x, z) {
  if (!streets) return Infinity;
  if (streets.wayGrid) {
    if (streets.roaming) return streets.wayGrid.edgeAt(x, z);
    const { window } = streets;
    const u = (x - window.x) / window.span + 0.5, v = (z - window.z) / window.span + 0.5;
    if (u <= 0 || v <= 0 || u >= 1 || v >= 1) return streets.wayGrid.edgeAt(x, z);
  }
  const { window, field, size } = streets;
  if (!field || !size) return Infinity;
  const u = (x - window.x) / window.span + 0.5, v = (z - window.z) / window.span + 0.5;
  if (u <= 0 || v <= 0 || u >= 1 || v >= 1) return Infinity;
  const k = Math.floor(v * size) * size + Math.floor(u * size);
  return (field[k * 2] / 255) * STREET_FIELD_RANGE_M - STREET_FIELD_EDGE_M;
}

export function layTownStreets(port, groundAt, { townsfolkScale = 1, mostFieldSize = MOST_FIELD_SIZE, suppressSyntheticCountryRoads = false, obstacles = null, inlandWaterAt = null } = {}) {
  const all = port?.waterfront ?? [];
  if (!all.length || !port.center) return null;
  const started = typeof performance === 'object' ? performance.now() : 0;
  const random = seededRandom(`${port.regionId ?? 'port'}:${port.year ?? 0}`);
  const seatWf = all.filter((inst) => inst.seat === true);
  const nearby = seatWf.length ? seatWf : all.filter((inst) => Math.hypot(inst.x - port.center.x, inst.z - port.center.z) < MOST_TOWN_RADIUS_M);
  if (!nearby.length) return null;
  const centre = seatWf.length
    ? { x: seatWf.reduce((s, w) => s + w.x, 0) / seatWf.length, z: seatWf.reduce((s, w) => s + w.z, 0) / seatWf.length }
    : port.center;

  // The ground the town stands on, and what is solid on it.
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const inst of nearby) {
    const r = Math.hypot(inst.width, inst.length) * 0.5 + SITE_MARGIN_M;
    minX = Math.min(minX, inst.x - r); maxX = Math.max(maxX, inst.x + r);
    minZ = Math.min(minZ, inst.z - r); maxZ = Math.max(maxZ, inst.z + r);
  }
  const grid = createGrid(minX, minZ, maxX, maxZ, CELL_M);
  grid.groundAt = groundAt;
  const heightAt = new Float32Array(grid.count);
  for (let c = 0; c < grid.count; c++) {
    const h = groundAt(grid.x(c), grid.z(c));
    heightAt[c] = h;
    grid.cost[c] = h < 0.05 ? Infinity : h < DRY_GROUND_M ? 2.5 : 1;
  }
  for (let c = 0; c < grid.count; c++) {
    if (!Number.isFinite(grid.cost[c])) continue;
    const i = c % grid.nx, j = Math.floor(c / grid.nx);
    const left = heightAt[j * grid.nx + Math.max(0, i - 1)], right = heightAt[j * grid.nx + Math.min(grid.nx - 1, i + 1)];
    const down = heightAt[Math.max(0, j - 1) * grid.nx + i], up = heightAt[Math.min(grid.nz - 1, j + 1) * grid.nx + i];
    const grade = Math.hypot(right - left, up - down) / (2 * CELL_M);
    grid.cost[c] = grade > 0.38 ? Infinity : grid.cost[c] + SLOPE_COST * grade * grade;
  }
  const bridges = port?.country?.bridges ?? [];
  const bridgeAt = (x, z) => bridgeSurfaceAt(x, z, bridges);
  const stampObstaclesOnGrid = (targetGrid, padM = 0.8) => {
    if (!obstacles) return;
    const cell = targetGrid.cell, gMinX = targetGrid.minX, gMinZ = targetGrid.minZ;
    // Block board building lots so waterfront streets and synthetic roads never cut through houses or landmarks.
    for (const lot of obstacles.lots ?? []) {
      if (!lot || !Number.isFinite(lot.x) || !Number.isFinite(lot.z) || !(lot.w > 0) || !(lot.d > 0)) continue;
      if (lot.isWharf) continue;
      const hw = lot.w * 0.5 + padM, hl = lot.d * 0.5 + padM, reach = Math.hypot(hw, hl) + cell;
      const i0 = Math.max(0, Math.floor((lot.x - reach - gMinX) / cell)), i1 = Math.min(targetGrid.nx - 1, Math.ceil((lot.x + reach - gMinX) / cell));
      const j0 = Math.max(0, Math.floor((lot.z - reach - gMinZ) / cell)), j1 = Math.min(targetGrid.nz - 1, Math.ceil((lot.z + reach - gMinZ) / cell));
      if (i0 > i1 || j0 > j1) continue;
      const cR = lot.c ?? Math.cos(lot.yaw ?? 0), sR = lot.s ?? Math.sin(lot.yaw ?? 0);
      for (let j = j0; j <= j1; j++) {
        const wz = gMinZ + j * cell;
        for (let i = i0; i <= i1; i++) {
          const wx = gMinX + i * cell, dx = wx - lot.x, dz = wz - lot.z;
          const lx = dx * cR - dz * sR, lz = dx * sR + dz * cR;
          if (Math.abs(lx) <= hw && Math.abs(lz) <= hl) targetGrid.cost[j * targetGrid.nx + i] = Infinity;
        }
      }
    }
    // Block widened river channels except where physical bridges span them.
    const rOx = obstacles.origin?.x ?? 0, rOz = obstacles.origin?.z ?? 0;
    for (const river of obstacles.rivers ?? []) {
      const pts = Array.isArray(river) ? river : river?.points;
      if (!pts || pts.length < 6) continue;
      for (let k = 0; k + 5 < pts.length; k += 3) {
        const ax = rOx + pts[k], az = rOz + pts[k + 1], bx = rOx + pts[k + 3], bz = rOz + pts[k + 4];
        const hw = Math.max(1.8, (pts[k + 2] + pts[k + 5]) * 0.5) + padM;
        const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - hw - gMinX) / cell)), i1 = Math.min(targetGrid.nx - 1, Math.ceil((Math.max(ax, bx) + hw - gMinX) / cell));
        const j0 = Math.max(0, Math.floor((Math.min(az, bz) - hw - gMinZ) / cell)), j1 = Math.min(targetGrid.nz - 1, Math.ceil((Math.max(az, bz) + hw - gMinZ) / cell));
        if (i0 > i1 || j0 > j1) continue;
        const dx = bx - ax, dz = bz - az, l2 = Math.max(1e-6, dx * dx + dz * dz);
        for (let j = j0; j <= j1; j++) {
          const wz = gMinZ + j * cell;
          for (let i = i0; i <= i1; i++) {
            const wx = gMinX + i * cell;
            const t = Math.max(0, Math.min(1, ((wx - ax) * dx + (wz - az) * dz) / l2));
            if (Math.hypot(wx - (ax + dx * t), wz - (az + dz * t)) <= hw && !bridgeAt(wx, wz)) {
              targetGrid.cost[j * targetGrid.nx + i] = Infinity;
            }
          }
        }
      }
    }
    // Block actual built masonry wall curtains (leaving physical gate portals passable).
    const wallSegs = obstacles.wallCurtains ?? [];
    const gatePts = (obstacles.gates ?? []).map((q) => [q.x, q.z, (q.half ?? 3.4) + 5.5]);
    for (let s = 0; s < wallSegs.length; s++) {
      const [ax, az, bx, bz] = wallSegs[s];
      const hw = 1.6 + padM;
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - hw - gMinX) / cell)), i1 = Math.min(targetGrid.nx - 1, Math.ceil((Math.max(ax, bx) + hw - gMinX) / cell));
      const j0 = Math.max(0, Math.floor((Math.min(az, bz) - hw - gMinZ) / cell)), j1 = Math.min(targetGrid.nz - 1, Math.ceil((Math.max(az, bz) + hw - gMinZ) / cell));
      if (i0 > i1 || j0 > j1) continue;
      const dx = bx - ax, dz = bz - az, l2 = Math.max(1e-6, dx * dx + dz * dz);
      for (let j = j0; j <= j1; j++) {
        const wz = gMinZ + j * cell;
        for (let i = i0; i <= i1; i++) {
          const wx = gMinX + i * cell;
          if (gatePts.some(([gx, gz, gr]) => Math.hypot(wx - gx, wz - gz) <= gr)) continue;
          const t = Math.max(0, Math.min(1, ((wx - ax) * dx + (wz - az) * dz) / l2));
          if (Math.hypot(wx - (ax + dx * t), wz - (az + dz * t)) <= hw) targetGrid.cost[j * targetGrid.nx + i] = Infinity;
        }
      }
    }
  };
  stampObstaclesOnGrid(grid, 0.8);
  // Also stamp exact asymmetric rendered river/canal/pond footprints onto the waterfront grid (off-bridge).
  if (typeof inlandWaterAt === 'function') {
    for (let c = 0; c < grid.count; c++) {
      if (!Number.isFinite(grid.cost[c])) continue;
      const wx = grid.x(c), wz = grid.z(c);
      if (bridgeAt(wx, wz)) continue;
      const iw = inlandWaterAt(wx, wz);
      if (iw && (iw.kind === 'river' || iw.kind === 'canal' || iw.kind === 'pond')) grid.cost[c] = Infinity;
    }
  }
  const citySolids = port?.city ? townSolids(port, 0.8, { includeFurniture: true, cityMargin: 0.45 }) : null;
  if (citySolids?.hasCity) {
    for (let c = 0; c < grid.count; c++) {
      if (Number.isFinite(grid.cost[c]) && citySolids(grid.x(c), grid.z(c))) grid.cost[c] = Infinity;
    }
  }
  const decks = [];
  const solid = (inst, c, margin) => {
    const { lx, lz } = worldToLocal(inst, grid.x(c), grid.z(c));
    return Math.abs(lx) <= inst.width * 0.5 + margin && Math.abs(lz) <= inst.length * 0.5 + margin;
  };
  // Process quays and buildings before piers so quay seaward parapets are blocked even over dry beach,
  // while attached timber piers cleanly open their gangway entrance onto the quay deck.
  const orderedNearby = [...nearby].sort((a, b) => (a.kind === 'pier' ? 1 : 0) - (b.kind === 'pier' ? 1 : 0));
  for (const inst of orderedNearby) {
    const reach = Math.hypot(inst.width, inst.length) * 0.5 + WALL_CLEARANCE_M + CELL_M * 4;
    const i0 = Math.max(0, Math.floor((inst.x - reach - minX) / CELL_M)), i1 = Math.min(grid.nx - 1, Math.ceil((inst.x + reach - minX) / CELL_M));
    const j0 = Math.max(0, Math.floor((inst.z - reach - minZ) / CELL_M)), j1 = Math.min(grid.nz - 1, Math.ceil((inst.z + reach - minZ) / CELL_M));
    const deck = deckOf(inst);
    if (deck) decks.push({ inst, ...deck });
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const c = j * grid.nx + i;
      if (deck) {
        const { lx, lz } = worldToLocal(inst, grid.x(c), grid.z(c));
        if (QUAY_KINDS.has(inst.kind)) {
          const parapetInnerZ = -(inst.length * 0.5 - 1.65);
          if (Math.abs(lx) <= deck.halfWidth + CELL_M * 0.2) {
            if (lz >= -(inst.length * 0.5 + 0.6) && lz < parapetInnerZ) grid.cost[c] = Infinity;
            else if (lz >= parapetInnerZ && lz <= inst.length * 0.5 + DECK_RUNS_ON_M) grid.cost[c] = 1;
          }
        } else {
          const shoreBrow = inst.kind === 'pier' && lz > 0 ? (heightAt[c] >= -0.4 ? 6 : 2.5) : DECK_RUNS_ON_M;
          if (Math.abs(lx) <= deck.halfWidth + CELL_M * 0.2 && lz >= -(inst.length * 0.5 + DECK_RUNS_ON_M) && lz <= inst.length * 0.5 + shoreBrow) grid.cost[c] = 1;
        }
      } else if (!NOT_WALKED_ON.has(inst.kind)) {
        if (solid(inst, c, WALL_CLEARANCE_M)) grid.cost[c] = Infinity;
        else if (Number.isFinite(grid.cost[c]) && solid(inst, c, WALL_CLEARANCE_M + CELL_M)) grid.cost[c] += NEAR_WALL_COST;
      }
    }
  }
  // Keep procedural & mobile waterfront routes clear of market crosses, wells, and stalls too.
  for (const furn of port?.furniture ?? []) {
    if (!Number.isFinite(furn?.x) || !Number.isFinite(furn?.z) || !(furn.width > 0) || !(furn.length > 0)) continue;
    const reach = Math.hypot(furn.width, furn.length) * 0.5 + 0.6 + CELL_M;
    const i0 = Math.max(0, Math.floor((furn.x - reach - minX) / CELL_M)), i1 = Math.min(grid.nx - 1, Math.ceil((furn.x + reach - minX) / CELL_M));
    const j0 = Math.max(0, Math.floor((furn.z - reach - minZ) / CELL_M)), j1 = Math.min(grid.nz - 1, Math.ceil((furn.z + reach - minZ) / CELL_M));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const c = j * grid.nx + i;
      if (solid(furn, c, 0.55)) grid.cost[c] = Infinity;
    }
  }
  const surfaceAt = (x, z) => {
    const gy = groundAt(x, z);
    let y = gy;
    for (const { inst, y: top, halfWidth } of decks) {
      const { lx, lz } = worldToLocal(inst, x, z);
      if (Math.abs(lx) > halfWidth + 1.2) continue;
      if (Math.abs(lz) <= inst.length * 0.5 + DECK_RUNS_ON_M && top > y) y = top;
    }
    const br = bridgeAt(x, z);
    if (br && br.y > y) y = br.y;
    return y;
  };

  // Doors.
  const doors = [];
  for (const inst of nearby) {
    if (WITHOUT_DOORS.has(inst.kind)) continue;
    const door = chooseDoor(inst, grid, centre);
    if (door) doors.push({ ...door, business: PLACE_BUSINESS[inst.kind] ?? 2 });
  }
  if (doors.length === 1) {
    const first = doors[0];
    const quays = nearby.filter((inst) => inst.kind === 'quay');
    if (quays.length) {
      let farQuay = null, farD = 14;
      for (const q of quays) {
        for (const endSign of [-0.4, 0, 0.4]) {
          const pt = localToWorld(q, endSign * q.width, 0);
          const d = Math.hypot(pt.x - first.outside.x, pt.z - first.outside.z);
          if (d > farD) { farD = d; farQuay = { q, pt }; }
        }
      }
      if (farQuay) {
        const cell = nearestFreeCell(grid, farQuay.pt.x, farQuay.pt.z);
        if (cell >= 0 && cell !== first.cell) doors.push({ inst: farQuay.q, cell, outside: farQuay.pt, inside: farQuay.pt, business: 2 });
      }
    }
    if (doors.length === 1 && first.inst.kind === 'pier') {
      const reach = Math.max(2.0, first.inst.length * 0.5 - 1.5);
      const a = localToWorld(first.inst, 0, reach), b = localToWorld(first.inst, 0, -reach);
      const root = Math.hypot(a.x - first.outside.x, a.z - first.outside.z) > Math.hypot(b.x - first.outside.x, b.z - first.outside.z) ? a : b;
      const cell = nearestFreeCell(grid, root.x, root.z);
      if (cell >= 0 && cell !== first.cell) doors.push({ inst: first.inst, cell, outside: root, inside: root, business: 3 });
    }
    if (doors.length === 1) {
      let bestCell = -1, bestCost = Infinity;
      for (let c = 0; c < grid.count; c++) {
        if (!Number.isFinite(grid.cost[c])) continue;
        const d = Math.hypot(grid.x(c) - first.outside.x, grid.z(c) - first.outside.z);
        if (d < 18 || d > 32) continue;
        if (grid.cost[c] < bestCost) { bestCost = grid.cost[c]; bestCell = c; }
      }
      if (bestCell >= 0) {
        const pt = { x: grid.x(bestCell), z: grid.z(bestCell) };
        doors.push({ inst: first.inst, cell: bestCell, outside: pt, inside: pt, business: 2 });
      }
    }
  }
  if (doors.length < 2) return null;

  // Each unjoined door in turn takes the cheapest walk to any way already there.
  const onWay = new Uint8Array(grid.count);
  const wayX = new Float32Array(grid.count), wayZ = new Float32Array(grid.count);
  const ways = [];
  const addWay = (path) => {
    // path runs from the new end to a cell already on the ways.
    const kept = straighten(grid, path);
    let points = kept.map((c) => (onWay[c] ? [wayX[c], wayZ[c]] : [grid.x(c), grid.z(c)]));
    if (kept.length > 2) points = chaikin(chaikin(points));
    const line = resample(points, CELL_M * 0.75);
    let scan = 0;
    for (const c of path) {
      const x = grid.x(c), z = grid.z(c);
      let bestD = Infinity, best = scan;
      for (let k = scan; k < Math.min(line.length, scan + 24); k++) {
        const d = Math.hypot(line[k][0] - x, line[k][1] - z);
        if (d < bestD) { bestD = d; best = k; }
      }
      scan = best;
      if (!onWay[c]) { wayX[c] = line[best][0]; wayZ[c] = line[best][1]; }
      onWay[c] = 1;
    }
    ways.push({ line, cells: path });
  };
  const hub = doors.reduce((a, b) => (b.business * 200 - Math.hypot(b.inst.x - centre.x, b.inst.z - centre.z) > a.business * 200 - Math.hypot(a.inst.x - centre.x, a.inst.z - centre.z) ? b : a));
  onWay[hub.cell] = 1; wayX[hub.cell] = grid.x(hub.cell); wayZ[hub.cell] = grid.z(hub.cell);
  const waiting = new Map();
  for (const door of doors) if (door.cell !== hub.cell) waiting.set(door.cell, door);
  const wayCells = () => { const list = []; for (let c = 0; c < grid.count; c++) if (onWay[c]) list.push(c); return list; };
  const joined = new Set([hub]);
  while (waiting.size) {
    const reached = flood(grid, wayCells(), (c) => waiting.has(c));
    if (reached < 0) break;
    joined.add(waiting.get(reached));
    waiting.delete(reached);
    addWay(walkBack(grid, reached));
  }
  for (const door of doors) if (onWay[door.cell]) joined.add(door);
  const reachable = doors.filter((door) => joined.has(door));
  // Anything with no way to it is a fault.
  const strandedDoors = doors.filter((door) => !joined.has(door)).map((door) => door.inst.kind);
  const stranded = strandedDoors.length;

  // A tree of ways sends people the long way round. Where two neighbours are far apart by road, link them.
  const wayCost = (c) => (onWay[c] ? 1 : Infinity);
  // Ways already walked were checked when laid, and a diagonal step along one is no corner to cut.
  const shortestOnWays = (a, b) => (flood(grid, [a], (c) => c === b, wayCost, false) === b ? grid.best[b] : Infinity);
  let links = 0;
  const candidates = [];
  for (let a = 0; a < reachable.length; a++) for (let b = a + 1; b < reachable.length; b++) {
    const straight = Math.hypot(grid.x(reachable[a].cell) - grid.x(reachable[b].cell), grid.z(reachable[a].cell) - grid.z(reachable[b].cell));
    if (straight > 12 && straight < LINK_REACH_M) candidates.push({ a: reachable[a], b: reachable[b], straight });
  }
  candidates.sort((p, q) => p.straight - q.straight);
  for (const { a, b, straight } of candidates) {
    if (links >= EXTRA_LINKS) break;
    if (shortestOnWays(a.cell, b.cell) * CELL_M < straight * LINK_DETOUR) continue;
    const reached = flood(grid, [b.cell], (c) => c === a.cell, (c) => (onWay[c] ? grid.cost[c] * WORN_WAY_COST : grid.cost[c]));
    if (reached < 0) continue;
    addWay(walkBack(grid, reached));
    links++;
  }

  // Trips. Places with more business see more of them, and walkers share the routes.
  const totalBusiness = reachable.reduce((sum, door) => sum + door.business, 0);
  const pickDoor = () => {
    let roll = random() * totalBusiness;
    for (const door of reachable) { roll -= door.business; if (roll <= 0) return door; }
    return reachable[reachable.length - 1];
  };
  const traffic = new Float32Array(grid.count);
  const trips = [];
  const tripCount = Math.max(12, Math.min(110, reachable.length * 4));
  for (let attempt = 0; trips.length < tripCount && attempt < tripCount * 6; attempt++) {
    const a = pickDoor(), b = pickDoor();
    if (a === b) continue;
    if (flood(grid, [a.cell], (c) => c === b.cell, wayCost, false) !== b.cell) continue;
    const cells = walkBack(grid, b.cell).reverse();
    if (cells.length < 6) continue;
    trips.push({ a, b, cells, business: a.business + b.business, walkers: [] });
  }
  if (!trips.length) return null;
  // Who walks which, since a way is as wide as those who use it have worn it.
  // Scale local street population by actual reachable doors so founded-board waterfronts (where only the pier & quay
  // buildings live in town-streets while the city lives on the board) never cram hundreds of people onto one pier.
  const doorCap = Math.max(12, reachable.length * 10);
  const people = Math.min(doorCap, Math.round((TOWNSFOLK_BY_STAGE[port.stage] ?? TOWNSFOLK_DEFAULT) * townsfolkScale));
  const walkerTrip = new Uint16Array(people);
  const nonPierTrips = [];
  for (let t = 0; t < trips.length; t++) {
    if (trips[t].a.inst.kind !== 'pier' && trips[t].b.inst.kind !== 'pier') nonPierTrips.push(t);
  }
  const pierCap = nonPierTrips.length ? Math.max(6, Math.min(16, Math.round(people * 0.25))) : people;
  let pierAssigned = 0;
  const totalTripBusiness = trips.reduce((sum, trip) => sum + trip.business, 0);
  const nonPierBusiness = nonPierTrips.reduce((sum, t) => sum + trips[t].business, 0);
  for (let w = 0; w < people; w++) {
    let chosen = trips.length - 1;
    if (pierAssigned >= pierCap && nonPierTrips.length) {
      let roll = random() * nonPierBusiness;
      chosen = nonPierTrips[nonPierTrips.length - 1];
      for (const t of nonPierTrips) { roll -= trips[t].business; if (roll <= 0) { chosen = t; break; } }
    } else {
      let roll = random() * totalTripBusiness;
      for (let t = 0; t < trips.length; t++) { roll -= trips[t].business; if (roll <= 0) { chosen = t; break; } }
      if (trips[chosen].a.inst.kind === 'pier' || trips[chosen].b.inst.kind === 'pier') pierAssigned++;
    }
    walkerTrip[w] = chosen;
    for (const c of trips[chosen].cells) traffic[c] += 1;
  }
  let busiest = 1;
  for (let c = 0; c < grid.count; c++) if (traffic[c] > busiest) busiest = traffic[c];

  // What each stretch became. Only a grown town paves its busy streets.
  const indigenous = Boolean(port.hasIndigenousSettlement && !port.hasColonialPort);
  const paves = !indigenous && (port.stage === 'citadel-metropolis' || port.stage === 'fortified-port');
  const widestStreet = indigenous ? 3 : paves ? 6.5 : 4.6;
  const narrowest = indigenous ? 1.7 : 2.2;
  const widthOf = (c) => {
    const use = Math.pow(traffic[c] / busiest, 0.6);
    return narrowest + (widestStreet - narrowest) * smoothstep(0.08, 0.6, use);
  };
  // How far a walker may stray before meeting a wall, by rings out from each way cell.
  const roomOf = (c) => {
    const i = c % grid.nx, j = Math.floor(c / grid.nx);
    for (let r = 1; r <= MOST_ROOM_CELLS; r++) {
      for (let d = -r; d <= r; d++) {
        for (const [ni, nj] of [[i + d, j - r], [i + d, j + r], [i - r, j + d], [i + r, j + d]]) {
          if (ni < 0 || nj < 0 || ni >= grid.nx || nj >= grid.nz || !Number.isFinite(grid.cost[nj * grid.nx + ni])) return (r - 0.5) * CELL_M;
        }
      }
    }
    return MOST_ROOM_CELLS * CELL_M;
  };
  const pavingOf = (c) => (paves ? smoothstep(0.01, 0.06, Math.pow(traffic[c] / busiest, 0.5)) : 0);
  const fieldWays = ways.map(({ line, cells }) => {
    const points = line.map(([x, z]) => {
      // The nearest of this way's cells says how it is used here.
      let best = cells[0], bestD = Infinity;
      for (const c of cells) {
        const d = Math.hypot(grid.x(c) - x, grid.z(c) - z);
        if (d < bestD) { bestD = d; best = c; }
      }
      return [x, z, Math.max(narrowest, widthOf(best)), pavingOf(best)];
    });
    return { points };
  });

  // A road or two leaves town by the easiest ground and fades out in the country, unless a founded
  // board provides the regional road network.
  const roads = [];
  if (!suppressSyntheticCountryRoads) {
    const reach = ROAD_REACH_M + ROAD_CELL_M * 4;
    const roadGrid = createGrid(centre.x - reach, centre.z - reach, centre.x + reach, centre.z + reach, ROAD_CELL_M);
    const heights = new Float32Array(roadGrid.count);
    for (let c = 0; c < roadGrid.count; c++) heights[c] = groundAt(roadGrid.x(c), roadGrid.z(c));
    const wanderA = random() * 6.28, wanderB = random() * 6.28, wanderC = random() * 6.28;
    for (let c = 0; c < roadGrid.count; c++) {
      if (heights[c] < DRY_GROUND_M + 0.4) continue;
      const i = c % roadGrid.nx, j = Math.floor(c / roadGrid.nx);
      if (i === 0 || j === 0 || i === roadGrid.nx - 1 || j === roadGrid.nz - 1) continue;
      const grade = Math.hypot(heights[c + 1] - heights[c - 1], heights[c + roadGrid.nx] - heights[c - roadGrid.nx]) / (2 * ROAD_CELL_M);
      // Old roads wander: round a field, along a rise. Nothing here is level enough to be straight.
      const x = roadGrid.x(c), z = roadGrid.z(c);
      const wander = Math.sin(x * 0.013 + wanderA) * Math.sin(z * 0.017 + wanderB) + Math.sin(x * 0.007 - z * 0.011 + wanderC);
      roadGrid.cost[c] = grade > ROAD_MOST_GRADE ? Infinity : 1 + ROAD_WANDER * (1 + wander * 0.5) + 30 * grade * grade;
    }
    for (const inst of all) {
      const r = Math.hypot(inst.width, inst.length) * 0.5 + 2 + ROAD_CELL_M;
      const i0 = Math.floor((inst.x - r - roadGrid.minX) / ROAD_CELL_M), i1 = Math.ceil((inst.x + r - roadGrid.minX) / ROAD_CELL_M);
      const j0 = Math.floor((inst.z - r - roadGrid.minZ) / ROAD_CELL_M), j1 = Math.ceil((inst.z + r - roadGrid.minZ) / ROAD_CELL_M);
      for (let j = Math.max(0, j0); j <= Math.min(roadGrid.nz - 1, j1); j++) for (let i = Math.max(0, i0); i <= Math.min(roadGrid.nx - 1, i1); i++) {
        const c = j * roadGrid.nx + i;
        if (NOT_WALKED_ON.has(inst.kind)) continue;
        const { lx, lz } = worldToLocal(inst, roadGrid.x(c), roadGrid.z(c));
        if (Math.abs(lx) <= inst.width * 0.5 + 2 && Math.abs(lz) <= inst.length * 0.5 + 2) roadGrid.cost[c] = Infinity;
      }
    }
    stampObstaclesOnGrid(roadGrid, 2.0);
    // Set out from wherever the ways reach furthest from the water.
    const sources = [];
    const seen = new Set();
    for (const c of wayCells()) {
      const rc = roadGrid.at(grid.x(c), grid.z(c));
      if (rc >= 0 && Number.isFinite(roadGrid.cost[rc]) && !seen.has(rc)) { seen.add(rc); sources.push(rc); }
    }
    const taken = [];
    for (let r = 0; r < ROADS && sources.length; r++) {
      const end = flood(roadGrid, sources, (c) => {
        const dx = roadGrid.x(c) - centre.x, dz = roadGrid.z(c) - centre.z;
        if (Math.hypot(dx, dz) < ROAD_REACH_M) return false;
        const bearing = Math.atan2(dx, dz);
        return taken.every((t) => Math.abs(Math.atan2(Math.sin(bearing - t), Math.cos(bearing - t))) > ROAD_SEPARATION_RADIANS);
      });
      if (end < 0) break;
      taken.push(Math.atan2(roadGrid.x(end) - centre.x, roadGrid.z(end) - centre.z));
      const path = walkBack(roadGrid, end).reverse();
      const line = resample(chaikin(chaikin(path.filter((_, k) => k % 3 === 0 || k === path.length - 1).map((c) => [roadGrid.x(c), roadGrid.z(c)]))), 4);
      const width = indigenous ? 2.2 : ROAD_WIDTH_M, count = line.length;
      fieldWays.push({ points: line.map(([x, z], k) => [x, z, width * (1 - smoothstep(0.82, 1, k / Math.max(1, count - 1)) * 0.75), indigenous ? 0 : 0.5]), road: true });
      roads.push(line);
    }
  }

  // The distance field the land shader reads.
  let lowX = Infinity, lowZ = Infinity, highX = -Infinity, highZ = -Infinity;
  for (const { points } of fieldWays) for (const [x, z] of points) {
    lowX = Math.min(lowX, x); highX = Math.max(highX, x); lowZ = Math.min(lowZ, z); highZ = Math.max(highZ, z);
  }
  const span = Math.max(highX - lowX, highZ - lowZ) + 2 * (STREET_FIELD_RANGE_M + 8);
  const size = Math.min(mostFieldSize, Math.ceil(span / FIELD_METRES_PER_TEXEL));
  const window = { x: (lowX + highX) * 0.5, z: (lowZ + highZ) * 0.5, span };
  const field = stampField(new Uint8Array(size * size * 2), size, window, fieldWays);

  // Routes: each trip as evenly spaced samples of position and how far either side one may stray.
  const routeSamples = [];
  const routes = trips.map(({ a, b, cells }) => {
    const raw = [[a.inside.x, a.inside.z], [a.outside.x, a.outside.z]];
    for (const c of cells) raw.push([wayX[c] || grid.x(c), wayZ[c] || grid.z(c)]);
    raw.push([b.outside.x, b.outside.z], [b.inside.x, b.inside.z]);
    // Ease the corners where one way meets another, keeping both doors where they are and never clipping 3D buildings.
    const eased = raw.map((point, k) => {
      if (k < 2 || k >= raw.length - 2) return point;
      const prev = raw[k - 1], next = raw[k + 1];
      const mx = (prev[0] + 2 * point[0] + next[0]) * 0.25, mz = (prev[1] + 2 * point[1] + next[1]) * 0.25;
      if (citySolids?.hasCity && citySolids(mx, mz)) return point;
      return [mx, mz];
    });
    let line = resample(eased, ROUTE_STEP_M);
    if (citySolids?.hasCity && line.length >= 2) {
      const detLine = detourPolylineAroundSolids(line, citySolids, {
        extraMargin: 0,
        isWetOrBlocked: (wx, wz) => {
          if (surfaceAt(wx, wz) < 0.25) return true;
          if (typeof inlandWaterAt === 'function') {
            const iw = inlandWaterAt(wx, wz);
            if (iw && (iw.kind === 'river' || iw.kind === 'canal' || iw.kind === 'pond')) return true;
          }
          return false;
        },
        preservePoint: (wx, wz) => Boolean(bridgeAt(wx, wz)) || decks.some(({ inst }) => {
          const { lx, lz } = worldToLocal(inst, wx, wz);
          return Math.abs(lx) <= inst.width * 0.5 + 0.16 && Math.abs(lz) <= inst.length * 0.5 + 0.18;
        }),
        trimTermini: false,
        exitTermini: true,
        cellM: 1.5,
        padM: 28,
      });
      if (detLine && detLine !== line && detLine.length >= 2) line = resample(detLine, ROUTE_STEP_M);
    }
    const first = routeSamples.length / 4;
    const heights = line.map(([x, z]) => surfaceAt(x, z));
    // Smooth only across abrupt ground-to-deck steps so hillside streets stay flush with the real ground instead of
    // floating over concave slopes and corners.
    const nearStep = heights.map((h, k) => {
      for (let d = -2; d <= 2; d++) {
        const a = heights[k + d], b = heights[k + d + 1];
        if (a !== undefined && b !== undefined && Math.abs(b - a) > 0.32) return true;
      }
      return false;
    });
    const climbed = heights.map((h, k) => {
      if (!nearStep[k]) return h;
      let sum = 0, weight = 0;
      for (let d = -2; d <= 2; d++) {
        const v = heights[k + d];
        if (v === undefined) continue;
        sum += v; weight++;
      }
      return sum / weight;
    });
    const nLine = line.length;
    const onDecks = new Uint8Array(nLine);
    const laneHalfWs = new Float32Array(nLine);
    const rxs = new Float32Array(nLine);
    const rzs = new Float32Array(nLine);
    const probeClear = (px, pz, rx, rz, maxHw) => {
      if (maxHw <= 0.01) return 0;
      let clear = 0;
      const step = 0.25;
      for (let d = step; ; d += step) {
        const probe = Math.min(d, maxHw);
        if (citySolids(px + rx * probe, pz + rz * probe) || citySolids(px - rx * probe, pz - rz * probe)) {
          return Math.max(0, clear - 0.05);
        }
        clear = probe;
        if (probe >= maxHw - 1e-4) break;
      }
      return maxHw;
    };
    for (let k = 0; k < nLine; k++) {
      const [x, z] = line[k];
      const c = grid.at(x, z);
      const streetHalfW = c >= 0 && onWay[c] ? Math.min(Math.max(widthOf(c) * 0.5, 1.35), roomOf(c)) : narrowest * 0.5;
      let deckMargin = -1;
      for (const { inst, halfWidth: dHw } of decks) {
        const { lx, lz } = worldToLocal(inst, x, z);
        if (Math.abs(lx) <= inst.width * 0.5 + 0.16 && Math.abs(lz) <= inst.length * 0.5 + 0.18) {
          if (QUAY_KINDS.has(inst.kind)) {
            const zMargin = Math.max(0.35, Math.min(lz - (-inst.length * 0.5 + 1.45), inst.length * 0.5 - lz) - 0.25);
            deckMargin = Math.max(deckMargin, zMargin);
          } else {
            deckMargin = Math.max(deckMargin, Math.max(0.35, dHw - Math.abs(lx) - 0.25));
          }
        }
      }
      const br = bridgeAt(x, z);
      if (br && br.y >= climbed[k] - 0.12) {
        deckMargin = Math.max(deckMargin, Math.max(0.32, br.halfWidth - br.across - 0.12));
      }
      const onDeck = deckMargin >= 0;
      onDecks[k] = onDeck ? 1 : 0;
      let laneHalfW = onDeck ? Math.min(deckMargin, 2.25) : Math.max(0.35, streetHalfW - 0.35);
      const k0 = Math.max(0, k - 2), k1 = Math.min(nLine - 1, k + 3);
      const dx = line[k1][0] - line[k0][0], dz = line[k1][1] - line[k0][1];
      const len = Math.hypot(dx, dz) || 1;
      const rx = dz / len, rz = -dx / len;
      rxs[k] = rx; rzs[k] = rz;
      if (!onDeck && citySolids?.hasCity && laneHalfW > 0.02) {
        laneHalfW = probeClear(x, z, rx, rz, laneHalfW);
        // Guard against chord-angle shifts near corners or trimmed walker endpoints (k-1..k+1, k..k+3, k-2..k).
        for (const [a, b] of [
          [Math.max(0, k - 1), Math.min(nLine - 1, k + 1)],
          [k, Math.min(nLine - 1, k + 3)],
          [Math.max(0, k - 2), k],
        ]) {
          if (laneHalfW <= 0.02 || a === b) continue;
          const sdx = line[b][0] - line[a][0], sdz = line[b][1] - line[a][1];
          const sLen = Math.hypot(sdx, sdz);
          if (sLen > 1e-4) laneHalfW = probeClear(x, z, sdz / sLen, -sdx / sLen, laneHalfW);
        }
      }
      laneHalfWs[k] = laneHalfW;
    }
    if (citySolids?.hasCity && nLine >= 2) {
      // Forward/backward Lipschitz corridor taper (0.42 m/step) so wide plazas narrow smoothly before corners.
      for (let k = 1; k < nLine; k++) {
        if (!onDecks[k] && !onDecks[k - 1]) laneHalfWs[k] = Math.min(laneHalfWs[k], laneHalfWs[k - 1] + 0.42);
      }
      for (let k = nLine - 2; k >= 0; k--) {
        if (!onDecks[k] && !onDecks[k + 1]) laneHalfWs[k] = Math.min(laneHalfWs[k], laneHalfWs[k + 1] + 0.42);
      }
      // Midpoint (frac = 0.5) wall-clearance guard matching GPU wayHeading(j0 = k-1, j1 = k+2).
      for (let k = 0; k < nLine - 1; k++) {
        if (onDecks[k] || onDecks[k + 1]) continue;
        const mhw = 0.5 * (laneHalfWs[k] + laneHalfWs[k + 1]);
        if (mhw <= 0.02) continue;
        const mx = 0.5 * (line[k][0] + line[k + 1][0]), mz = 0.5 * (line[k][1] + line[k + 1][1]);
        const j0 = Math.max(0, k - 1), j1 = Math.min(nLine - 1, k + 2);
        const mdx = line[j1][0] - line[j0][0], mdz = line[j1][1] - line[j0][1];
        const mLen = Math.hypot(mdx, mdz) || 1;
        const clearMid = Math.min(
          probeClear(mx, mz, mdz / mLen, -mdx / mLen, mhw),
          probeClear(mx, mz, rxs[k], rzs[k], mhw),
        );
        if (clearMid < mhw) {
          laneHalfWs[k] = Math.min(laneHalfWs[k], clearMid);
          laneHalfWs[k + 1] = Math.min(laneHalfWs[k + 1], clearMid);
        }
      }
    }
    for (let k = 0; k < nLine; k++) {
      const [x, z] = line[k];
      const onDeck = onDecks[k] !== 0;
      const laneHalfW = laneHalfWs[k];
      let crossSlope = 0;
      if (!onDeck && laneHalfW > 0.30) {
        const rx = rxs[k], rz = rzs[k];
        const probeD = Math.min(laneHalfW, 1.8);
        const yPos = surfaceAt(x + rx * probeD, z + rz * probeD);
        const yNeg = surfaceAt(x - rx * probeD, z - rz * probeD);
        if (Number.isFinite(yPos) && Number.isFinite(yNeg) && yPos > 0.1 && yNeg > 0.1) {
          crossSlope = (yPos - yNeg) / (2 * probeD);
        }
      }
      routeSamples.push(x, climbed[k], z, packRouteHalfWidthSlope(laneHalfW, crossSlope, onDeck));
    }
    return { first, count: line.length, length: (line.length - 1) * ROUTE_STEP_M };
  });

  // The walkers. All of their motion is a function of time, so nothing is kept from frame to frame.
  const walkers = new ArrayBuffer(people * WALKER_WORDS * 4);
  const words = new Uint32Array(walkers), floats = new Float32Array(walkers);
  for (let w = 0; w < people; w++) {
    const route = routes[walkerTrip[w]];
    const trip = trips[walkerTrip[w]];
    const at = w * WALKER_WORDS;
    const speed = WALKING_SPEEDS[0] + (WALKING_SPEEDS[1] - WALKING_SPEEDS[0]) * random();
    const pauses = random() < PAUSE_SHARE;
    let first = route.first, count = route.count;
    if (count > 8 && OPEN_AIR.has(trip.b.inst.kind)) {
      count = Math.max(4, count - (w % Math.min(8, Math.floor(count * 0.35))));
    } else if (count > 8 && OPEN_AIR.has(trip.a.inst.kind)) {
      const trim = w % Math.min(8, Math.floor(count * 0.35));
      first += trim;
      count -= trim;
    }
    words[at] = first;
    words[at + 1] = count;
    floats[at + 2] = random();
    floats[at + 3] = speed;
    floats[at + 4] = 0.25 + 0.75 * random(); // Each keeps to one side of their way of going.
    floats[at + 5] = pauses ? 0.2 + 0.6 * random() : 0;
    floats[at + 6] = pauses ? PAUSE_SECONDS * (0.5 + random()) : 0;
    const pierTrip = trip.a.inst.kind === 'pier' || trip.b.inst.kind === 'pier';
    floats[at + 7] = pierTrip ? (5 + 11 * random()) : (INDOOR_SECONDS[0] + (INDOOR_SECONDS[1] - INDOOR_SECONDS[0]) * random());
    floats[at + 8] = (count - 1) * ROUTE_STEP_M;
    floats[at + 9] = random(); // How readily they stay out after dark.
    words[at + 10] = Math.floor(random() * 0xffff);
    // Equip waterfront porters, stevedores, market shoppers, and elders with live GPU carried goods & walking staffs
    // so non-board ports (including Ancient Giza, colonial outposts, and world harbors) bustle with living work.
    let workFlags = 0;
    const workRoll = random();
    if (pierTrip && workRoll < 0.52) {
      const carrySlots = [8, 9, 7, 11, 10]; // grain-sacks, cloth-bale, cargo-crate, wicker-basket, oak-barrel
      workFlags = packWalkerWorkFlags(WALKER_WORK_CLIP.CARRY, carrySlots[w % carrySlots.length], WALKER_PROP_ATTACH.CRADLE, true);
    } else if (workRoll < 0.24) {
      const marketSlots = [11, 12, 8, 9]; // wicker-basket, wooden-bucket, grain-sacks, cloth-bale
      workFlags = packWalkerWorkFlags(WALKER_WORK_CLIP.CARRY, marketSlots[w % marketSlots.length], WALKER_PROP_ATTACH.CRADLE, true);
    } else if (workRoll < 0.34) {
      workFlags = packWalkerWorkFlags(WALKER_WORK_CLIP.STAFF, 6, WALKER_PROP_ATTACH.STAFF, true);
    }
    words[at + 11] = ((w & 1) | (OPEN_AIR.has(trip.a.inst.kind) ? 2 : 0) | (OPEN_AIR.has(trip.b.inst.kind) ? 4 : 0) | (pierTrip ? 8 : 0) | workFlags) >>> 0;
  }

  const mounts = null;

  // Populate physical GPU stall vendors for all market stalls even on mobile / before Castle & Commons live folk loads.
  const vendorSeeds = buildMarketVendorSeeds(port?.furniture, {
    heightAt: surfaceAt,
    blocked: townSolids(port, 0.35),
    seedKey: `${port.regionId ?? 'port'}:${port.year ?? 0}`,
    indigenous,
  });
  let finalSamples = new Float32Array(routeSamples);
  let finalWalkers = floats;
  let finalPeople = people;
  let finalSouls = null;
  const vendorCount = vendorSeeds.people;
  if (vendorCount > 0) {
    const vSamplesCount = vendorSeeds.samples.length / 4;
    const mergedSamples = new Float32Array(vendorSeeds.samples.length + routeSamples.length);
    mergedSamples.set(vendorSeeds.samples, 0);
    mergedSamples.set(finalSamples, vendorSeeds.samples.length);
    const mergedBuf = new ArrayBuffer((vendorCount + people) * WALKER_WORDS * 4);
    const mergedU32 = new Uint32Array(mergedBuf);
    const mergedF32 = new Float32Array(mergedBuf);
    const vU32 = new Uint32Array(vendorSeeds.walkers.buffer, vendorSeeds.walkers.byteOffset, vendorCount * WALKER_WORDS);
    mergedU32.set(vU32, 0);
    mergedU32.set(words, vendorCount * WALKER_WORDS);
    for (let i = 0; i < people; i++) {
      mergedU32[(vendorCount + i) * WALKER_WORDS] += vSamplesCount;
    }
    finalSamples = mergedSamples;
    finalWalkers = mergedF32;
    finalPeople = vendorCount + people;
    finalSouls = [...vendorSeeds.souls, ...new Array(people).fill(null)];
  }

  return {
    window, field, size,
    ways: fieldWays,
    doors: reachable.map((door) => ({ kind: door.inst.kind, x: door.outside.x, z: door.outside.z })),
    samples: finalSamples,
    walkers: finalWalkers,
    mounts,
    people: finalPeople,
    vendorCount,
    ...(finalSouls ? { souls: finalSouls } : {}),
    stats: {
      doors: doors.length, stranded, strandedDoors, links, trips: trips.length, roads: roads.length, people: finalPeople, vendors: vendorCount,
      wayMetres: Math.round(fieldWays.reduce((sum, way) => sum + polylineLength(way.points), 0)),
      fieldBytes: field.byteLength, milliseconds: typeof performance === 'object' ? performance.now() - started : 0,
    },
  };
}
