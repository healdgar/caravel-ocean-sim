// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// A port's ways along its waterfront, worked out once when its board's country is laid: the quays, moles, slipways
// and careening sheds js/board-waterfront.js lays (port.waterfront). Each door joins the ways by the cheapest walk over
// the ground, so ways merge as real ones do, and how many trips cross a stretch decides whether it is a street, a lane
// or a path. The town's own streets are its board's (paveCityStreets); a road leaves for the country only where the
// board lays none. The result is immutable: a distance field the land shader reads, and routes a compute pass walks.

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
const ROAD_MOST_GRADE = 0.5;
const ROAD_WANDER = 1.1;
export const STREET_FIELD_RANGE_M = 16;
export const STREET_FIELD_EDGE_M = 4;
const MOST_FIELD_SIZE = 2048;
export const ROAMING_FIELD_SPAN_M = 1600;
export const ROAMING_FIELD_SIZE = 1024;
const FIELD_METRES_PER_TEXEL = 1;
export const ROUTE_STEP_M = 1.25;
export const WALKER_WORDS = 12;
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
    const hl = (inst.length || 0) * 0.5 + 0.18;
    const r = hw + hl;
    const x = inst.x || 0, z = inst.z || 0;
    const yaw = inst.yaw ?? 0;
    const rec = { x, z, hw, hl, r2: r * r, c: Math.cos(yaw), s: Math.sin(yaw), top: (inst.y || 0) + inst.deck };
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
// Walkable architectural top height of any stone quay or timber pier in `waterfront` at `(x, z)`, or -Infinity if none.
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
    if (Math.abs(lx) <= rec.hw && Math.abs(lz) <= rec.hl && rec.top > best) best = rec.top;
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
const NOT_WALKED_ON = new Set(['pier', ...QUAY_KINDS]);
const WITHOUT_DOORS = new Set([...QUAY_KINDS]);
const OPEN_AIR = new Set(['pier', ...QUAY_KINDS, 'canoe']);
// How often people have business at a place. Anything else counts for two.
const PLACE_BUSINESS = Object.freeze({ pier: 2, slipway: 3, careening: 2 });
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
// Whether a point stands inside one of the waterfront's solid works: `townSolids(port)` answers a test of it. A
// quay or mole is walked on; a slipway or careening shed is walked round. The works are sorted into squares once,
// since every point of every way the people of a founded board take is asked (js/board-folk.js).
const SOLIDS_SQUARE_M = 24;
export function townSolids(port, margin = 0.8, { includeFurniture = false } = {}) {
  const squares = new Map(), square = (i, j) => (i + 32768) * 65536 + (j + 32768);
  const pierEntries = [];
  const addBox = (cx, cz, yaw, hw, hl, quayParapet = false) => {
    const reach = Math.hypot(hw, hl);
    const entry = { x: cx, z: cz, c: Math.cos(yaw), s: Math.sin(yaw), hw, hl, quayParapet };
    for (let i = Math.floor((cx - reach) / SOLIDS_SQUARE_M); i <= Math.floor((cx + reach) / SOLIDS_SQUARE_M); i++) {
      for (let j = Math.floor((cz - reach) / SOLIDS_SQUARE_M); j <= Math.floor((cz + reach) / SOLIDS_SQUARE_M); j++) {
        const at = square(i, j), list = squares.get(at);
        if (list) list.push(entry); else squares.set(at, [entry]);
      }
    }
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
  const onPierGangway = (x, z) => {
    for (let i = 0; i < pierEntries.length; i++) {
      const p = pierEntries[i], dx = x - p.x, dz = z - p.z;
      if (Math.abs(dx * p.c - dz * p.s) <= p.hw && Math.abs(dx * p.s + dz * p.c) <= p.hl) return true;
    }
    return false;
  };
  return (x, z) => {
    const list = squares.get(square(Math.floor(x / SOLIDS_SQUARE_M), Math.floor(z / SOLIDS_SQUARE_M)));
    if (!list) return false;
    for (const { x: cx, z: cz, c, s, hw, hl, quayParapet } of list) {
      const dx = x - cx, dz = z - cz;
      if (Math.abs(dx * c - dz * s) <= hw && Math.abs(dx * s + dz * c) <= hl) {
        if (quayParapet && pierEntries.length && onPierGangway(x, z)) continue;
        return true;
      }
    }
    return false;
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

function stampField(field, size, window, ways) {
  const texel = window.span / size, x0 = window.x - window.span * 0.5, z0 = window.z - window.span * 0.5;
  const edges = new Float32Array(size * size).fill(STREET_FIELD_RANGE_M - STREET_FIELD_EDGE_M);
  for (const way of ways) {
    const pts = way.points;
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
        const t = Math.max(0, Math.min(1, ((x - s.ax) * s.dx + (z - s.az) * s.dz) / s.lengthSq));
        const d = Math.hypot(x - (s.ax + s.dx * t), z - (s.az + s.dz * t));
        const edge = d - (s.aw + (s.bw - s.aw) * t) * 0.5;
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
// high-resolution window it is stamped once; across a multi-settlement board a 1600 m window roams at ~1.56 m/texel.
export function paveCityStreets(streets, cityWays, { mostFieldSize = MOST_FIELD_SIZE } = {}) {
  if (!cityWays?.length) return streets;
  if (!streets) {
    streets = {
      window: { x: 0, z: 0, span: ROAMING_FIELD_SPAN_M },
      field: null, size: Math.min(mostFieldSize, ROAMING_FIELD_SIZE),
      ways: [], doors: [], samples: new Float32Array(0), walkers: new Float32Array(0), people: 0,
      stats: { fieldBytes: 0 },
    };
  }
  const all = [...(streets.ways || []), ...cityWays];
  let lowX = Infinity, highX = -Infinity, lowZ = Infinity, highZ = -Infinity;
  for (const way of all) for (const [x, z, width] of way.points) {
    const reach = width * 0.5;
    lowX = Math.min(lowX, x - reach); highX = Math.max(highX, x + reach); lowZ = Math.min(lowZ, z - reach); highZ = Math.max(highZ, z + reach);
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
  } else {
    const size = Math.min(mostFieldSize, ROAMING_FIELD_SIZE);
    const seedPt = cityWays[0]?.points?.[0];
    const initX = Number.isFinite(streets.window?.x) && (streets.ways?.length ?? 0) > 0 ? streets.window.x : (seedPt?.[0] ?? (lowX + highX) * 0.5);
    const initZ = Number.isFinite(streets.window?.z) && (streets.ways?.length ?? 0) > 0 ? streets.window.z : (seedPt?.[1] ?? (lowZ + highZ) * 0.5);
    streets.roaming = true;
    streets.size = size;
    streets.field = new Uint8Array(size * size * 2);
    streets.stampAt = (cx, cz) => {
      if (!Number.isFinite(cx) || !Number.isFinite(cz)) return false;
      const half = ROAMING_FIELD_SPAN_M * 0.5 + STREET_FIELD_RANGE_M + 8;
      streets.window = { x: cx, z: cz, span: ROAMING_FIELD_SPAN_M };
      streets.field.fill(0);
      stampField(streets.field, size, streets.window, streets.wayGrid.waysInBox(cx - half, cz - half, cx + half, cz + half));
      return true;
    };
    streets.stampAt(initX, initZ);
  }
  streets.cityWays = cityWays;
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

export function layTownStreets(port, groundAt, { townsfolkScale = 1, mostFieldSize = MOST_FIELD_SIZE, suppressSyntheticCountryRoads = false } = {}) {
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
    grid.cost[c] += SLOPE_COST * grade * grade;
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
  const bridges = port?.country?.bridges ?? [];
  const bridgeAt = (x, z) => bridgeSurfaceAt(x, z, bridges);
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
    // Ease the corners where one way meets another, keeping both doors where they are.
    const eased = raw.map((point, k) => {
      if (k < 2 || k >= raw.length - 2) return point;
      const prev = raw[k - 1], next = raw[k + 1];
      return [(prev[0] + 2 * point[0] + next[0]) * 0.25, (prev[1] + 2 * point[1] + next[1]) * 0.25];
    });
    const line = resample(eased, ROUTE_STEP_M);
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
    for (let k = 0; k < line.length; k++) {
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
      const laneHalfW = onDeck ? Math.min(deckMargin, 2.25) : Math.max(0.35, streetHalfW - 0.35);
      // Measure cross-street terrain slope on land so walkers offset laterally on hillside streets stand flush on the ground.
      let crossSlope = 0;
      if (!onDeck && laneHalfW > 0.30) {
        const k0 = Math.max(0, k - 2), k1 = Math.min(line.length - 1, k + 3);
        const dx = line[k1][0] - line[k0][0], dz = line[k1][1] - line[k0][1];
        const len = Math.hypot(dx, dz) || 1;
        const rx = dz / len, rz = -dx / len;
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
    words[at + 11] = (w & 1) | (OPEN_AIR.has(trip.a.inst.kind) ? 2 : 0) | (OPEN_AIR.has(trip.b.inst.kind) ? 4 : 0) | (pierTrip ? 8 : 0);
  }

  const mounts = null;

  return {
    window, field, size,
    ways: fieldWays,
    doors: reachable.map((door) => ({ kind: door.inst.kind, x: door.outside.x, z: door.outside.z })),
    samples: new Float32Array(routeSamples),
    walkers: floats,
    mounts,
    people,
    stats: {
      doors: doors.length, stranded, strandedDoors, links, trips: trips.length, roads: roads.length, people,
      wayMetres: Math.round(fieldWays.reduce((sum, way) => sum + polylineLength(way.points), 0)),
      fieldBytes: field.byteLength, milliseconds: typeof performance === 'object' ? performance.now() - started : 0,
    },
  };
}
