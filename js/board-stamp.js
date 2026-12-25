// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// A board's country, stamped onto the ground's own colours. The ground is painted from its geography; what people
// have made of it (js/old-world-board.js) is laid over that by the GPU, in two passes into the ground's colour
// image: the furlongs, each tinted by its use and softened where it meets its neighbour, with the trodden ground of
// the towns; then every way and roof and watercourse as a line of its own width. JavaScript only sets the tables out
// once. When the model's life changes a field, the same tables are written again and the pass run again.
import { requestOnce } from './gpu-program-cache.js';
import { OLD_WORLD_LAND } from './old-world.js';
import { CROFT_SUBPLOT_WGSL } from './croft-layout.js';

export const BOARD_STAMP_WGSL = /* wgsl */`
struct Stamp {
  origin: vec2f,   // the middle of the ground, world metres
  span: f32,       // its side
  cells: f32,      // furlong cells to a side
  image: vec2f,    // texels of the image stamped
  texel: f32,      // metres to a texel
  parcels: f32,
};
struct Parcel {
  tint: vec4f,     // its ground's colour, and how strongly it covers the geography under it
  lie: vec4f,      // cos and sin of the way its strips run, strip width in m (>0) or garden croft flag (<0), 1 where a hedge bounds it
};
@group(0) @binding(0) var<uniform> stamp: Stamp;
@group(0) @binding(1) var furlongs: texture_2d<u32>;
@group(0) @binding(2) var<storage, read> parcels: array<Parcel>;
@group(0) @binding(3) var town: texture_2d<f32>;
@group(0) @binding(4) var townSampler: sampler;

const TOWN_GROUND = vec3f(0.588, 0.525, 0.431);
const HEDGE = vec3f(0.227, 0.298, 0.173);
const BAULK = vec3f(0.56, 0.52, 0.42);
const CROFT_TINT_APPLE = vec3f(0.455, 0.505, 0.285);
const CROFT_TINT_FIG = vec3f(0.485, 0.500, 0.295);
const CROFT_TINT_BEDS_SOIL = vec3f(0.435, 0.355, 0.250);
const CROFT_TINT_BEDS_HERB = vec3f(0.395, 0.455, 0.235);
const CROFT_TINT_PADDOCK = vec3f(0.515, 0.535, 0.310);
const CROFT_TINT_VINE = vec3f(0.675, 0.575, 0.385);
const CROFT_TINT_OLIVE = vec3f(0.502, 0.478, 0.322);
const CROFT_TINT_PATH = vec3f(0.565, 0.505, 0.395);
` + CROFT_SUBPLOT_WGSL + /* wgsl */`

@vertex fn fieldVS(@builtin(vertex_index) k: u32) -> @builtin(position) vec4f {
  return vec4f(f32((k << 1u) & 2u) * 2.0 - 1.0, f32(k & 2u) * 2.0 - 1.0, 0.0, 1.0);
}

fn furlongAt(cell: vec2i) -> u32 {
  return textureLoad(furlongs, clamp(cell, vec2i(0), vec2i(i32(stamp.cells) - 1)), 0).r;
}

fn croftGroundTint(parcelId: u32, lieCS: vec2f, world: vec2f, baseTint: vec3f, tropical: bool, texel: f32) -> vec3f {
  let sub = croftSubplotEval(parcelId, lieCS, world, tropical);
  var col = CROFT_TINT_PADDOCK;
  if (sub.kind == CROFT_KIND_APPLE) {
    col = CROFT_TINT_APPLE;
  } else if (sub.kind == CROFT_KIND_FIG) {
    col = CROFT_TINT_FIG;
  } else if (sub.kind == CROFT_KIND_BEDS) {
    // Rich loamy kitchen-garden earth with subtle segmented bed breaks (attenuated cleanly before Nyquist).
    let flip = ((bitcast<u32>(sub.subI) + bitcast<u32>(sub.subJ)) & 1u) != 0u;
    let bedAlong = select(sub.localU, sub.localV, flip);
    let bedFade = smoothstep(3.2, 1.0, texel);
    let inBed = smoothstep(0.46, 0.34, abs(fract(bedAlong / 6.4) - 0.5));
    col = mix(CROFT_TINT_BEDS_SOIL, CROFT_TINT_BEDS_HERB, mix(0.24, 0.38 * inBed, bedFade));
  } else if (sub.kind == CROFT_KIND_VINE) {
    col = CROFT_TINT_VINE;
  } else if (sub.kind == CROFT_KIND_OLIVE) {
    col = CROFT_TINT_OLIVE;
  }
  let parcelTone = clamp(baseTint.g / (128.0 / 255.0), 0.86, 1.14);
  let subTone = 0.93 + 0.14 * croftUnit(sub.seed ^ 0x517cc1b7u);
  col *= parcelTone * subTone;
  let pathHalf = max(CROFT_PATH_HALF, 0.55 * texel);
  let pathEdge = smoothstep(pathHalf + 0.6 * texel + 0.35, max(0.0, pathHalf - 0.35 * texel), sub.pathDist);
  let pathAlpha = clamp(CROFT_PATH_HALF / pathHalf, 0.36, 1.0) * 0.78 * pathEdge;
  return mix(col, CROFT_TINT_PATH * parcelTone, pathAlpha);
}

@fragment fn fieldFS(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let uv = position.xy / stamp.image;
  let world = stamp.origin + (uv - 0.5) * stamp.span;
  let at = uv * stamp.cells - 0.5;
  let base = vec2i(floor(at));
  let f = fract(at);
  let own = furlongAt(vec2i(round(at)));
  var colour = vec3f(0.0);
  var cover = 0.0;
  var weight = 0.0;
  var other = 0.0;
  var cachedCroftId = 0u;
  var cachedCroftTint = vec3f(0.0);
  // The furlongs of the cells round the point, each by how near it is: a bound between two is a soft band a
  // cell and a half wide, not a stair.
  for (var j = -1; j <= 2; j++) {
    for (var i = -1; i <= 2; i++) {
      let d = vec2f(f32(i), f32(j)) - f;
      let w = max(0.0, 1.0 - abs(d.x) / 1.5) * max(0.0, 1.0 - abs(d.y) / 1.5);
      if (w <= 0.0) { continue; }
      let id = furlongAt(base + vec2i(i, j));
      weight += w;
      if (id != own) { other += w; }
      if (id == 0u) { continue; }
      let parcel = parcels[id];
      var tint = parcel.tint.rgb;
      if (parcel.lie.z > 0.0) {
        // Ploughed and planted in strips, along the furlong's own lie.
        let across = dot(world, vec2f(-parcel.lie.y, parcel.lie.x));
        tint *= 1.0 + 0.07 * sin(across * 6.2832 / max(parcel.lie.z, 3.0 * stamp.texel));
      } else if (parcel.lie.z < 0.0) {
        // Village croft enclosure patchwork (matching js/croft-layout.js).
        if (id != cachedCroftId) {
          cachedCroftId = id;
          cachedCroftTint = croftGroundTint(id - 1u, parcel.lie.xy, world, parcel.tint.rgb, parcel.lie.z < -1.5, stamp.texel);
        }
        tint = cachedCroftTint;
      }
      colour += tint * parcel.tint.a * w;
      cover += parcel.tint.a * w;
    }
  }
  var out = vec4f(colour, cover) / max(weight, 1e-4);
  // The bound itself: a hedge where the furlong keeps one, else the pale line of a baulk.
  let mine = parcels[own];
  let bound = smoothstep(0.22, 0.5, other / max(weight, 1e-4)) * step(0.5, f32(own)) * step(0.01, mine.tint.a);
  let line = mix(vec4f(BAULK, 1.0) * 0.3, vec4f(HEDGE, 1.0) * 0.8, mine.lie.w);
  out = mix(out, line + out * (1.0 - line.a), bound);
  // The trodden ground of a town, over whatever its furlong was. The town is known at the ground's own lattice,
  // whose first and last points lie on the ground's edges.
  let lattice = vec2f(textureDimensions(town));
  let urban = smoothstep(0.15, 0.85, textureSampleLevel(town, townSampler, (uv * (lattice - 1.0) + 0.5) / lattice, 0.0).r);
  out = mix(out, vec4f(TOWN_GROUND, 1.0) * 0.82, urban);
  return out;
}

struct Way {
  @builtin(position) position: vec4f,
  @location(0) world: vec2f,
  @location(1) @interpolate(flat) ends: vec4f,
  @location(2) @interpolate(flat) half: f32,
  @location(3) @interpolate(flat) colour: vec4f,
};

// One line of ground: a road, a street, a roof's ridge, a stream. A box round it, a texel and a half to spare.
@vertex fn wayVS(@builtin(vertex_index) k: u32, @location(0) ends: vec4f, @location(1) shape: vec4f, @location(2) colour: vec4f) -> Way {
  let corner = vec2f(f32((0x1cu >> k) & 1u), f32((0x32u >> k) & 1u));
  let along = ends.zw - ends.xy;
  let dir = along / max(length(along), 1e-4);
  let side = vec2f(-dir.y, dir.x);
  let reach = shape.x + 1.5 * stamp.texel;
  let world = mix(ends.xy, ends.zw, corner.x) + dir * (corner.x * 2.0 - 1.0) * reach + side * (corner.y * 2.0 - 1.0) * reach;
  let uv = (world - stamp.origin) / stamp.span + 0.5;
  var out: Way;
  out.position = vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
  out.world = world;
  out.ends = ends;
  out.half = shape.x;
  out.colour = colour;
  return out;
}

@fragment fn wayFS(in: Way) -> @location(0) vec4f {
  let along = in.ends.zw - in.ends.xy;
  let t = clamp(dot(in.world - in.ends.xy, along) / max(dot(along, along), 1e-6), 0.0, 1.0);
  let d = distance(in.world, in.ends.xy + along * t);
  // Narrower than a texel, keep road and lane contrast visible across distant settlements.
  let reach = max(in.half, 0.5 * stamp.texel);
  let thin = clamp(in.half / (0.38 * stamp.texel), 0.38, 1.0);
  let alpha = in.colour.a * thin * clamp((reach + 0.5 * stamp.texel - d) / stamp.texel, 0.0, 1.0);
  return vec4f(in.colour.rgb * alpha, alpha);
}

struct PolyVert {
  @builtin(position) position: vec4f,
  @location(0) colour: vec4f,
};

// Exact polygonal plazas (20-vertex star polygons for market squares and earthen grounds), drawn without circular bulging.
@vertex fn polyVS(@location(0) world: vec2f, @location(1) colour: vec4f) -> PolyVert {
  let uv = (world - stamp.origin) / stamp.span + 0.5;
  var out: PolyVert;
  out.position = vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0);
  out.colour = colour;
  return out;
}

@fragment fn polyFS(in: PolyVert) -> @location(0) vec4f {
  return vec4f(in.colour.rgb * in.colour.a, in.colour.a);
}
`;

// The colour of each land use's ground (OLD_WORLD_LAND, 0 to 255) and how strongly it covers the geography. A wood
// is left to the forest's own colours, and ground no one holds to the country's.
const BOARD_USE_TINT = [
  [150, 134, 110, 0], // city: laid by the town's own ground
  [118, 128, 72, 0.82], // village crofts & kitchen gardens (per-subplot tinted in fieldFS)
  [128, 122, 82, 0.8], // olives over dry grass
  [176, 150, 100, 0.88], // warm golden-ochre sandy vineyard earth beneath 3D vine hedgerows
  [182, 158, 98, 0.88], // ripe corn and stubble
  [136, 104, 74, 0.85], // ploughed fallow
  [154, 142, 92, 0.6], // summer pasture
  [88, 94, 58, 0.5], // scrub
  [40, 70, 34, 0], // wood
  [48, 42, 36, 0.90], // war-scorched burnt field (charred ash earth)
];
// Arid / desert board land tints: sun-baked golden desert sand, terracotta gravel reg & dusty date-palm oasis gardens
// instead of lush European pastures, scrub, and green hedgerows.
const BOARD_USE_TINT_ARID = [
  [192, 166, 124, 0], // city: pale sun-baked limestone & sand
  [148, 136, 92, 0.64], // oasis date gardens & irrigated plots
  [164, 146, 102, 0.52], // sparse desert olive/palm grove over sand
  [198, 168, 118, 0.52], // sandy desert terrace
  [196, 166, 114, 0.44], // dry desert barley / ochre sand plain
  [186, 148, 104, 0.50], // sun-baked terracotta reg earth
  [204, 174, 122, 0.36], // open desert sand & dune grazing (mostly lets geography sand show)
  [184, 150, 104, 0.32], // dry rocky desert scrub
  [154, 134, 92, 0], // wood (sparse desert palm/tamarisk)
  [54, 46, 38, 0.88], // burnt field
];
const BOARD_STRIP_M = [0, 0, 0, 0, 14, 14, 0, 0, 0, 0];
const BOARD_ROAD_TINT = [182, 166, 134, 0.94], BOARD_LANE_TINT = [136, 124, 98, 0.52], BOARD_STREET_TINT = [164, 152, 130, 0.95], BOARD_QUAY_TINT = [174, 164, 148, 0.96], BOARD_SQUARE_TINT = [174, 164, 142, 0.96], BOARD_GROUND_SQUARE_TINT = [152, 134, 108, 0.72], BOARD_BRIDGE_TINT = [178, 168, 150, 0.98];
const BOARD_WATER_TINT = [46, 54, 48, 0.82], BOARD_BANK_TINT = [70, 84, 58, 0.5], BOARD_ROOF_TINT = [158, 94, 66, 0.9], BOARD_THATCH_TINT = [164, 142, 92, 0.88];
export const BOARD_WAY_FLOATS = 12;
export const BOARD_POLY_FLOATS = 6;

// The tables the passes read, set out once from what the adapter made (its `stamp`).
export function boardStampTables(board) {
  const parcels = new Float32Array((board.uses.length + 1) * 8);
  const aridLevel = Number(board.arid) || 0;
  const isHyperArid = aridLevel >= 2;
  const isArid = aridLevel >= 1;
  const gardenFlag = board.tropical ? -2 : -1;
  board.uses.forEach((use, k) => {
    const baseTint = BOARD_USE_TINT[use.kind];
    const aridTint = BOARD_USE_TINT_ARID[use.kind];
    const blend = isHyperArid ? 1.0 : isArid ? 0.68 : 0.0;
    const tint = blend > 0
      ? [
          baseTint[0] + (aridTint[0] - baseTint[0]) * blend,
          baseTint[1] + (aridTint[1] - baseTint[1]) * blend,
          baseTint[2] + (aridTint[2] - baseTint[2]) * blend,
          baseTint[3] + (aridTint[3] - baseTint[3]) * blend,
        ]
      : baseTint;
    const at = (k + 1) * 8, tone = (0.89 + 0.22 * (use.shade ?? 0.5)) / 255;
    const cover = use.wild ? 0 : (isHyperArid && (use.kind === OLD_WORLD_LAND.PASTURE || use.kind === OLD_WORLD_LAND.SCRUB || use.kind === OLD_WORLD_LAND.CORN) ? tint[3] * 0.45 : tint[3]);
    const stripOrMode = cover > 0 ? (use.kind === OLD_WORLD_LAND.GARDEN && !isHyperArid ? gardenFlag : (isHyperArid ? 0 : BOARD_STRIP_M[use.kind])) : 0;
    parcels.set([tint[0] * tone, tint[1] * tone, tint[2] * tone, cover,
      Math.cos(use.heading || 0), Math.sin(use.heading || 0), stripOrMode, !isArid && use.hedged ? 1 : 0], at);
  });
  const ways = [], polys = [];
  const way = (ax, az, bx, bz, half, c) => ways.push(ax, az, bx, bz, half, 0, 0, 0, c[0] / 255, c[1] / 255, c[2] / 255, c[3]);
  const pushPolyTri = (ax, az, bx, bz, cx, cz, c) => {
    const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255, a = c[3];
    polys.push(ax, az, r, g, b, a, bx, bz, r, g, b, a, cx, cz, r, g, b, a);
  };
  const line = (points, half, c, stride = 1) => {
    for (let k = stride; k < points.length; k += stride) way(points[k - stride][0], points[k - stride][1], points[k][0], points[k][1], half, c);
    const rest = (points.length - 1) % stride;
    if (rest) { const a = points[points.length - 1 - rest], b = points[points.length - 1]; way(a[0], a[1], b[0], b[1], half, c); }
  };
  const { x: ox, z: oz } = board.origin;
  // Water first and its green banks, then the ways over it, then bridges, polygonal squares and roofs.
  for (const river of board.rivers) {
    for (const [colour, widen] of [[BOARD_BANK_TINT, 3.2], [BOARD_WATER_TINT, 1]]) {
      for (let k = 12; k < river.length; k += 12) {
        const a = k - 12, half = (river[a + 2] + river[k + 2]) / 2;
        way(ox + river[a], oz + river[a + 1], ox + river[k], oz + river[k + 1], half * widen + (widen > 1 ? 2 : 0), colour);
      }
    }
  }
  for (const road of board.roads) line(road, 2.25, BOARD_ROAD_TINT, 1);
  for (let k = 0; k < board.lanes.length; k += 4) way(ox + board.lanes[k], oz + board.lanes[k + 1], ox + board.lanes[k + 2], oz + board.lanes[k + 3], 0.85, BOARD_LANE_TINT);
  for (const street of board.streets) {
    const isRoad = street.kind === 'road', isQuay = street.kind === 'quay';
    const isUnpaved = street.paved != null && street.paved < 0.55;
    const colour = isRoad ? BOARD_ROAD_TINT : isQuay ? BOARD_QUAY_TINT : isUnpaved ? BOARD_LANE_TINT : BOARD_STREET_TINT;
    const half = isQuay ? Math.max(street.hw, 2.6) : street.hw;
    line(street.pts, half, colour);
  }
  for (const br of board.bridges ?? []) {
    const hl = Math.max(3, (br.length || 9) * 0.5);
    way(br.x - br.ux * hl, br.z - br.uz * hl, br.x + br.ux * hl, br.z + br.uz * hl, Math.max(br.halfWidth || 2.5, 2.5), BOARD_BRIDGE_TINT);
  }
  // Exact polygonal plazas for market squares and earthen grounds; village greens ('park') stay lush natural grass.
  for (const square of board.squares) {
    if (square.kind === 'park') continue;
    const tint = square.kind === 'ground' ? BOARD_GROUND_SQUARE_TINT : BOARD_SQUARE_TINT;
    const rad = square.rad;
    if (Array.isArray(rad) && rad.length >= 3) {
      const n = rad.length;
      for (let k = 0; k < n; k++) {
        const a0 = (k / n) * 2 * Math.PI, a1 = (((k + 1) % n) / n) * 2 * Math.PI;
        const r0 = rad[k], r1 = rad[(k + 1) % n];
        pushPolyTri(
          square.x, square.z,
          square.x + Math.cos(a0) * r0, square.z + Math.sin(a0) * r0,
          square.x + Math.cos(a1) * r1, square.z + Math.sin(a1) * r1,
          tint,
        );
      }
    } else if (Number.isFinite(square.mean) && square.mean > 0) {
      way(square.x - 0.5, square.z, square.x + 0.5, square.z, square.mean, tint);
    }
  }
  for (const lot of board.lots) {
    // A roof is a line along its ridge, as wide as the house is deep.
    const long = Math.max(lot.w, lot.d), short = Math.min(lot.w, lot.d), run = (long - short) / 2 + 0.01;
    const ux = lot.w >= lot.d ? lot.c : lot.s, uz = lot.w >= lot.d ? -lot.s : lot.c;
    const lit = 0.84 + 0.3 * ((Math.imul(Math.round(lot.x * 7) ^ 0x9e3779b9, Math.round(lot.z * 5) | 1) >>> 8) & 255) / 255;
    const roofTint = lot.thatch ? BOARD_THATCH_TINT : BOARD_ROOF_TINT;
    way(lot.x - ux * run, lot.z - uz * run, lot.x + ux * run, lot.z + uz * run, short / 2, [roofTint[0] * lit, roofTint[1] * lit, roofTint[2] * lit, roofTint[3]]);
  }
  return {
    parcels,
    ways: new Float32Array(ways),
    wayCount: ways.length / BOARD_WAY_FLOATS,
    polys: new Float32Array(polys),
    polyVertCount: polys.length / BOARD_POLY_FLOATS,
  };
}

const BOARD_STAMP_BLEND = { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } };

// The three programs, asked for once a device (with the land's other programs, in the opening wave).
export function requestBoardStampPipelines({ device, shader }) {
  return requestOnce(device, 'board stamp', async () => {
    const module = await shader(BOARD_STAMP_WGSL, 'board stamp');
    const targets = [{ format: 'rgba8unorm', blend: BOARD_STAMP_BLEND }];
    return Promise.all([
      device.createRenderPipelineAsync({ label: 'board stamp: furlongs and town ground', layout: 'auto',
        vertex: { module, entryPoint: 'fieldVS' }, fragment: { module, entryPoint: 'fieldFS', targets }, primitive: { topology: 'triangle-list' } }),
      device.createRenderPipelineAsync({ label: 'board stamp: ways, roofs and water', layout: 'auto',
        vertex: { module, entryPoint: 'wayVS', buffers: [{ arrayStride: BOARD_WAY_FLOATS * 4, stepMode: 'instance', attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x4' }, { shaderLocation: 1, offset: 16, format: 'float32x4' }, { shaderLocation: 2, offset: 32, format: 'float32x4' }] }] },
        fragment: { module, entryPoint: 'wayFS', targets }, primitive: { topology: 'triangle-list' } }),
      device.createRenderPipelineAsync({ label: 'board stamp: polygonal plazas', layout: 'auto',
        vertex: { module, entryPoint: 'polyVS', buffers: [{ arrayStride: BOARD_POLY_FLOATS * 4, stepMode: 'vertex', attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x2' }, { shaderLocation: 1, offset: 8, format: 'float32x4' }] }] },
        fragment: { module, entryPoint: 'polyFS', targets }, primitive: { topology: 'triangle-list' } }),
    ]);
  });
}

/**
 * Holds one board's tables on the GPU and stamps them onto a ground colour image whenever it is written afresh.
 *   stamp(texture, size)   over mip 0 of an rgba8unorm image `size` texels square that covers the board's ground
 *   dispose()
 */
export async function createBoardStamp({ device, shader, board }) {
  const [fieldPipe, wayPipe, polyPipe] = await requestBoardStampPipelines({ device, shader });
  const tables = boardStampTables(board);
  const uniform = device.createBuffer({ label: 'board stamp', size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const furlongs = device.createTexture({ label: 'board furlongs', size: [board.size, board.size], format: 'r16uint', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: furlongs }, board.index, { bytesPerRow: board.size * 2 }, [board.size, board.size]);
  const parcels = device.createBuffer({ label: 'board parcels', size: tables.parcels.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(parcels, 0, tables.parcels);
  const lattice = Math.round(Math.sqrt(board.town.length)), townBytes = new Uint8Array(lattice * lattice);
  for (let k = 0; k < townBytes.length; k++) townBytes[k] = Math.round(255 * Math.max(0, Math.min(1, board.town[k])));
  const town = device.createTexture({ label: 'board town ground', size: [lattice, lattice], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: town }, townBytes, { bytesPerRow: lattice }, [lattice, lattice]);
  const ways = device.createBuffer({ label: 'board ways', size: Math.max(48, tables.ways.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(ways, 0, tables.ways);
  const polys = device.createBuffer({ label: 'board plazas', size: Math.max(24, tables.polys.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  if (tables.polyVertCount) device.queue.writeBuffer(polys, 0, tables.polys);
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const fieldGroup = device.createBindGroup({ layout: fieldPipe.getBindGroupLayout(0), entries: [
    { binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: furlongs.createView() }, { binding: 2, resource: { buffer: parcels } },
    { binding: 3, resource: town.createView() }, { binding: 4, resource: sampler }] });
  const wayGroup = device.createBindGroup({ layout: wayPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniform } }] });
  const polyGroup = device.createBindGroup({ layout: polyPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniform } }] });
  return {
    ways: tables.wayCount, parcels: board.uses.length,
    stamp(texture, size) {
      device.queue.writeBuffer(uniform, 0, new Float32Array([board.origin.x, board.origin.z, board.span, board.size, size, size, board.span / size, board.uses.length]));
      const encoder = device.createCommandEncoder({ label: 'board stamp' });
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: texture.createView({ baseMipLevel: 0, mipLevelCount: 1 }), loadOp: 'load', storeOp: 'store' }] });
      pass.setPipeline(fieldPipe); pass.setBindGroup(0, fieldGroup); pass.draw(3);
      if (tables.polyVertCount) { pass.setPipeline(polyPipe); pass.setBindGroup(0, polyGroup); pass.setVertexBuffer(0, polys); pass.draw(tables.polyVertCount); }
      if (tables.wayCount) { pass.setPipeline(wayPipe); pass.setBindGroup(0, wayGroup); pass.setVertexBuffer(0, ways); pass.draw(6, tables.wayCount); }
      pass.end();
      device.queue.submit([encoder.finish()]);
    },
    dispose() { uniform.destroy(); furlongs.destroy(); parcels.destroy(); town.destroy(); ways.destroy(); polys.destroy(); },
  };
}
