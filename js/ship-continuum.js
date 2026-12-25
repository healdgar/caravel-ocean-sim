// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Ships in the one continuum (AGENTS.md rule 3). Each ship body, assembled from its real parts (a trade vessel's
// archetype, js/trade-vessels.js, or a ship the player sails, js/ship-mesh.js), is baked by
// scripts/prepare-ship-continuum.mjs into one body of the one atlas format (js/continuum-format.js): a cluster
// hierarchy of its own triangles, split where a part or a fracture shard ends; a closed far body that collapses one
// half-edge at a time to a few triangles; a splat; and, first among its clusters, its detail layer (her lines and her
// anchor's iron, rule 3.6). Every atlas vertex names the assembly vertex it rides (js/wgsl/ship-kinds.js), so the one
// cut draws a ship posed as her physics poses her. This module is the family's data: its bodies, their receipts, and
// how a family's atlas is assembled from them.
import {
  CONTINUUM_ATLAS_VERSION, CONTINUUM_HEADER, CONTINUUM_CLUSTER_WORDS, CONTINUUM_VERTEX_WORDS, CONTINUUM_CLUSTER_TRIANGLES, CONTINUUM_SMALL_CLUSTER,
  CONTINUUM_STREAMS, CONTINUUM_TYPE, CONTINUUM_TYPE_DETAIL_SHIFT, assembleContinuumAtlas, checkContinuumAtlas, continuumBodyParts,
  continuumFloatWord, packContinuumBody, packContinuumUV,
} from './continuum-format.js';
import { SHIP_RIDER_FAR, SHIP_RIDER_LINE } from './wgsl/ship-kinds.js';

export const SHIP_CONTINUUM_FORMAT = 'waterworld.ship-continuum';
// A ship manifest is of the atlas's own version: a rebake is the only way to a new one.
export const SHIP_CONTINUUM_VERSION = CONTINUUM_ATLAS_VERSION;
// A ship type's material block (CONTINUUM_TYPE.material): design units to the type's metres (x, y, z, f32), and the
// colour her far body's outline shows side on (sqrt-encoded rgb8).
export const SHIP_CONTINUUM_MATERIAL = Object.freeze({ designScale: CONTINUUM_TYPE.material, splat: CONTINUUM_TYPE.material + 3 });
// How a ship lies, as her record's turn (a unit quaternion, x y z w): rolled about her keel, pitched about her beam,
// then turned to her heading (radians, clockwise from above), as js/boat.js boatRotate lays her hull uniform.
export function shipContinuumTurn(heading, pitch = 0, roll = 0) {
  const sy = -Math.sin(heading / 2), cy = Math.cos(heading / 2), sp = Math.sin(pitch / 2), cp = Math.cos(pitch / 2), sr = Math.sin(roll / 2), cr = Math.cos(roll / 2);
  // (0, sy, 0, cy) · (sp, 0, 0, cp) · (0, 0, sr, cr)
  const x = cy * sp, y = sy * cp, z = -sy * sp, w = cy * cp;
  return [x * cr + y * sr, y * cr - x * sr, w * sr + z * cr, w * cr - z * sr];
}
// The same in WGSL, for a pass that stands a ship's record on the GPU.
export const SHIP_CONTINUUM_TURN_WGSL = /* wgsl */`
fn shipContinuumTurn(heading:f32,pitch:f32,roll:f32)->vec4f {
  let sy=-sin(heading*0.5);let cy=cos(heading*0.5);let sp=sin(pitch*0.5);let cp=cos(pitch*0.5);let sr=sin(roll*0.5);let cr=cos(roll*0.5);
  let x=cy*sp;let y=sy*cp;let z=-sy*sp;let w=cy*cp;
  return vec4f(x*cr+y*sr,y*cr-x*sr,w*sr+z*cr,w*cr-z*sr);
}
`;

// The bodies, by id: each trade vessel archetype (js/trade-vessels.js ARCHETYPE_SPECS) and each ship the player can
// sail (js/ship-models.js SHIP_MODELS), each baked from the assembly the game builds of it.
export const SHIP_CONTINUUM_BODIES = Object.freeze([
  { id: 'trade-cog-underway', family: 'trade', archetype: 0 },
  { id: 'trade-cog-anchored', family: 'trade', archetype: 1 },
  { id: 'trade-carrack-underway', family: 'trade', archetype: 2 },
  { id: 'trade-carrack-anchored', family: 'trade', archetype: 3 },
  { id: 'trade-river-barge', family: 'trade', archetype: 4 },
  { id: 'trade-lateen-caravel', family: 'trade', archetype: 5 },
  { id: 'trade-harbor-barque', family: 'trade', archetype: 6 },
  { id: 'trade-arab-dhow', family: 'trade', archetype: 7 },
  { id: 'trade-ottoman-xebec', family: 'trade', archetype: 8 },
  { id: 'trade-asian-junk', family: 'trade', archetype: 9 },
  { id: 'player-victory', family: 'player', model: 'victory' },
  { id: 'player-nina', family: 'player', model: 'nina' },
  { id: 'player-pinta', family: 'player', model: 'pinta' },
  { id: 'player-santa-maria', family: 'player', model: 'santa-maria' },
  { id: 'player-arab-dhow', family: 'player', model: 'arab-dhow' },
  { id: 'player-ottoman-xebec', family: 'player', model: 'ottoman-xebec' },
  { id: 'player-asian-junk', family: 'player', model: 'asian-junk' },
  { id: 'player-oseberg', family: 'player', model: 'oseberg' },
  { id: 'player-lusoria', family: 'player', model: 'lusoria' },
  { id: 'player-taino-canoe', family: 'player', model: 'taino-canoe' },
  { id: 'player-flying-cloud', family: 'player', model: 'flying-cloud' },
  { id: 'player-gipsy-moth-iv', family: 'player', model: 'gipsy-moth-iv' },
].map(Object.freeze));
// The files of a body, by family: its packed body; then for a trade vessel the assembly it was baked from (vertices of
// 9 floats: position, normal, material, uv) with each vertex's fracture shard, which a damaged vessel scars and breaks;
// and for a player's ship the assembly's own corners as baked (its index buffer), by which her riders are renumbered
// onto the ship as built where she is drawn (an engine that rounds a sine in the last place welds a few vertices
// otherwise), so she draws, poses, wets and breaks the one mesh her physics uses.
export const SHIP_CONTINUUM_STREAMS = Object.freeze({
  trade: Object.freeze(['body.bin', 'vertices.bin', 'shards.bin']),
  player: Object.freeze(['body.bin', 'corners.bin']),
});
export const shipContinuumStreams = (family) => SHIP_CONTINUUM_STREAMS[family] ?? [];
// Every file of every body, by body and file name, for loading and for build.mjs to publish. Spelled out, not
// composed, because the build publishes (and versions) only the asset paths it finds quoted in the source.
export const SHIP_CONTINUUM_ASSETS = Object.freeze({
  'trade-cog-underway': Object.freeze({
    'manifest.json': 'assets/ships/continuum/trade-cog-underway/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/trade-cog-underway/body.bin.gz',
    'vertices.bin.gz': 'assets/ships/continuum/trade-cog-underway/vertices.bin.gz',
    'shards.bin.gz': 'assets/ships/continuum/trade-cog-underway/shards.bin.gz',
  }),
  'trade-cog-anchored': Object.freeze({
    'manifest.json': 'assets/ships/continuum/trade-cog-anchored/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/trade-cog-anchored/body.bin.gz',
    'vertices.bin.gz': 'assets/ships/continuum/trade-cog-anchored/vertices.bin.gz',
    'shards.bin.gz': 'assets/ships/continuum/trade-cog-anchored/shards.bin.gz',
  }),
  'trade-carrack-underway': Object.freeze({
    'manifest.json': 'assets/ships/continuum/trade-carrack-underway/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/trade-carrack-underway/body.bin.gz',
    'vertices.bin.gz': 'assets/ships/continuum/trade-carrack-underway/vertices.bin.gz',
    'shards.bin.gz': 'assets/ships/continuum/trade-carrack-underway/shards.bin.gz',
  }),
  'trade-carrack-anchored': Object.freeze({
    'manifest.json': 'assets/ships/continuum/trade-carrack-anchored/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/trade-carrack-anchored/body.bin.gz',
    'vertices.bin.gz': 'assets/ships/continuum/trade-carrack-anchored/vertices.bin.gz',
    'shards.bin.gz': 'assets/ships/continuum/trade-carrack-anchored/shards.bin.gz',
  }),
  'trade-river-barge': Object.freeze({
    'manifest.json': 'assets/ships/continuum/trade-river-barge/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/trade-river-barge/body.bin.gz',
    'vertices.bin.gz': 'assets/ships/continuum/trade-river-barge/vertices.bin.gz',
    'shards.bin.gz': 'assets/ships/continuum/trade-river-barge/shards.bin.gz',
  }),
  'trade-lateen-caravel': Object.freeze({
    'manifest.json': 'assets/ships/continuum/trade-lateen-caravel/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/trade-lateen-caravel/body.bin.gz',
    'vertices.bin.gz': 'assets/ships/continuum/trade-lateen-caravel/vertices.bin.gz',
    'shards.bin.gz': 'assets/ships/continuum/trade-lateen-caravel/shards.bin.gz',
  }),
  'trade-harbor-barque': Object.freeze({
    'manifest.json': 'assets/ships/continuum/trade-harbor-barque/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/trade-harbor-barque/body.bin.gz',
    'vertices.bin.gz': 'assets/ships/continuum/trade-harbor-barque/vertices.bin.gz',
    'shards.bin.gz': 'assets/ships/continuum/trade-harbor-barque/shards.bin.gz',
  }),
  'trade-arab-dhow': Object.freeze({
    'manifest.json': 'assets/ships/continuum/trade-arab-dhow/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/trade-arab-dhow/body.bin.gz',
    'vertices.bin.gz': 'assets/ships/continuum/trade-arab-dhow/vertices.bin.gz',
    'shards.bin.gz': 'assets/ships/continuum/trade-arab-dhow/shards.bin.gz',
  }),
  'trade-ottoman-xebec': Object.freeze({
    'manifest.json': 'assets/ships/continuum/trade-ottoman-xebec/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/trade-ottoman-xebec/body.bin.gz',
    'vertices.bin.gz': 'assets/ships/continuum/trade-ottoman-xebec/vertices.bin.gz',
    'shards.bin.gz': 'assets/ships/continuum/trade-ottoman-xebec/shards.bin.gz',
  }),
  'trade-asian-junk': Object.freeze({
    'manifest.json': 'assets/ships/continuum/trade-asian-junk/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/trade-asian-junk/body.bin.gz',
    'vertices.bin.gz': 'assets/ships/continuum/trade-asian-junk/vertices.bin.gz',
    'shards.bin.gz': 'assets/ships/continuum/trade-asian-junk/shards.bin.gz',
  }),
  'player-victory': Object.freeze({
    'manifest.json': 'assets/ships/continuum/player-victory/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/player-victory/body.bin.gz',
    'corners.bin.gz': 'assets/ships/continuum/player-victory/corners.bin.gz',
  }),
  'player-nina': Object.freeze({
    'manifest.json': 'assets/ships/continuum/player-nina/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/player-nina/body.bin.gz',
    'corners.bin.gz': 'assets/ships/continuum/player-nina/corners.bin.gz',
  }),
  'player-pinta': Object.freeze({
    'manifest.json': 'assets/ships/continuum/player-pinta/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/player-pinta/body.bin.gz',
    'corners.bin.gz': 'assets/ships/continuum/player-pinta/corners.bin.gz',
  }),
  'player-santa-maria': Object.freeze({
    'manifest.json': 'assets/ships/continuum/player-santa-maria/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/player-santa-maria/body.bin.gz',
    'corners.bin.gz': 'assets/ships/continuum/player-santa-maria/corners.bin.gz',
  }),
  'player-arab-dhow': Object.freeze({
    'manifest.json': 'assets/ships/continuum/player-arab-dhow/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/player-arab-dhow/body.bin.gz',
    'corners.bin.gz': 'assets/ships/continuum/player-arab-dhow/corners.bin.gz',
  }),
  'player-ottoman-xebec': Object.freeze({
    'manifest.json': 'assets/ships/continuum/player-ottoman-xebec/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/player-ottoman-xebec/body.bin.gz',
    'corners.bin.gz': 'assets/ships/continuum/player-ottoman-xebec/corners.bin.gz',
  }),
  'player-asian-junk': Object.freeze({
    'manifest.json': 'assets/ships/continuum/player-asian-junk/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/player-asian-junk/body.bin.gz',
    'corners.bin.gz': 'assets/ships/continuum/player-asian-junk/corners.bin.gz',
  }),
  'player-oseberg': Object.freeze({
    'manifest.json': 'assets/ships/continuum/player-oseberg/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/player-oseberg/body.bin.gz',
    'corners.bin.gz': 'assets/ships/continuum/player-oseberg/corners.bin.gz',
  }),
  'player-lusoria': Object.freeze({
    'manifest.json': 'assets/ships/continuum/player-lusoria/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/player-lusoria/body.bin.gz',
    'corners.bin.gz': 'assets/ships/continuum/player-lusoria/corners.bin.gz',
  }),
  'player-taino-canoe': Object.freeze({
    'manifest.json': 'assets/ships/continuum/player-taino-canoe/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/player-taino-canoe/body.bin.gz',
    'corners.bin.gz': 'assets/ships/continuum/player-taino-canoe/corners.bin.gz',
  }),
  'player-flying-cloud': Object.freeze({
    'manifest.json': 'assets/ships/continuum/player-flying-cloud/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/player-flying-cloud/body.bin.gz',
    'corners.bin.gz': 'assets/ships/continuum/player-flying-cloud/corners.bin.gz',
  }),
  'player-gipsy-moth-iv': Object.freeze({
    'manifest.json': 'assets/ships/continuum/player-gipsy-moth-iv/manifest.json',
    'body.bin.gz': 'assets/ships/continuum/player-gipsy-moth-iv/body.bin.gz',
    'corners.bin.gz': 'assets/ships/continuum/player-gipsy-moth-iv/corners.bin.gz',
  }),
});

const shipUnit8 = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));
// A linear colour as one word, sqrt-encoded, with a byte above it.
export const shipContinuumColourWord = (colour, top = 0) => (shipUnit8(Math.sqrt(Math.max(0, colour[0]))) | (shipUnit8(Math.sqrt(Math.max(0, colour[1]))) << 8) | (shipUnit8(Math.sqrt(Math.max(0, colour[2]))) << 16) | ((top & 255) << 24)) >>> 0;

// One ship as a body of the atlas (js/continuum-format.js packContinuumBody). `vertices` are its welded points: their
// metres, normals, materials, UVs and riders (the assembly vertex each is, or SHIP_RIDER_LINE | j for a line vertex);
// `clusters` its detail layer's `detail` clusters first, then its hierarchy; `far` its far body, with the assembly
// vertex each far vertex rides and each far vertex's colour and class. Its material block is its design scale and its
// splat's colour.
export function packShipContinuumBody({ triangles, designScale, detail, vertices, clusters, far }) {
  const own = clusters.order.length, at = new Map();
  clusters.order.forEach((v, i) => { const r = vertices.rider[v]; if (!(r & SHIP_RIDER_LINE) && !at.has(r)) at.set(r, i); });
  const unit = (x) => Math.max(0, Math.min(1, x));
  return packContinuumBody({
    triangles, flags: detail << CONTINUUM_TYPE_DETAIL_SHIFT,
    material: [...Array.from(designScale, continuumFloatWord), shipContinuumColourWord(far.splat.colour)],
    vertex: (v) => ({ word: continuumFloatWord(vertices.material[v]) }),
    farWord: (t) => {
      const c = [0, 1, 2].map((k) => (far.colour[far.index[t * 3] * 3 + k] + far.colour[far.index[t * 3 + 1] * 3 + k] + far.colour[far.index[t * 3 + 2] * 3 + k]) / 3);
      return shipContinuumColourWord(c, far.region[far.index[t * 3]]);
    },
    streams: { uv: (v) => [packContinuumUV([unit(vertices.uv[v * 2]), unit(vertices.uv[v * 2 + 1])])], rider: (v) => [vertices.rider[v] >>> 0] },
    farStreams: {
      rider: (i) => {
        if (!at.has(far.rides[i])) throw Error(`Far vertex ${i} rides vertex ${far.rides[i]}, which no cluster draws`);
        return [(SHIP_RIDER_FAR | (own + i - at.get(far.rides[i]))) >>> 0];
      },
    },
  }, { welded: vertices, clusters, far });
}

// What a body is baked from, in terms every JavaScript engine builds alike: its triangles' part groups and fracture
// shards, exactly. Its vertices are welded by their exact bits, and engines that round a sine in the last place weld a
// few more or fewer; so a body draws (and fractures) the vertices it was baked with, and the bake test, run where the
// bake runs, holds those to the ship as it is built now.
export function shipContinuumSourceKey(arch) {
  return JSON.stringify({
    indices: arch.indices.length,
    groups: arch.groups.map((g) => [g.id, g.firstVertex, g.vertexCount]),
    shards: arch.fracture.shards.map((s) => s && [s.kind, s.partId, s.family ?? null, s.mast ?? null, s.segment ?? null, s.triangleCount ?? null]),
  });
}
// A body's surface: each material's area (m² at design scale) and the whole's centroid. Floating-point noise moves these
// only in their last digits; a ship built otherwise moves them more than SHIP_CONTINUUM_SURFACE_TOLERANCE of its area.
export const SHIP_CONTINUUM_SURFACE_TOLERANCE = 1e-6;
export function shipContinuumSurface(vertices, indices, floats = 9) {
  let area = 0;
  const centroid = [0, 0, 0], materials = {};
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * floats, b = indices[t + 1] * floats, c = indices[t + 2] * floats;
    const ex = vertices[b] - vertices[a], ey = vertices[b + 1] - vertices[a + 1], ez = vertices[b + 2] - vertices[a + 2];
    const fx = vertices[c] - vertices[a], fy = vertices[c + 1] - vertices[a + 1], fz = vertices[c + 2] - vertices[a + 2];
    const A = 0.5 * Math.hypot(ey * fz - ez * fy, ez * fx - ex * fz, ex * fy - ey * fx);
    area += A;
    for (let k = 0; k < 3; k++) centroid[k] += (A * (vertices[a + k] + vertices[b + k] + vertices[c + k])) / 3;
    const m = Math.floor(vertices[a + 6]);
    materials[m] = (materials[m] ?? 0) + A;
  }
  return { area, centroid: centroid.map((v) => v / (area || 1)), materials };
}
export function shipContinuumSurfaceMatches(baked, built, tolerance = SHIP_CONTINUUM_SURFACE_TOLERANCE) {
  const scale = Math.max(baked.area, 1e-9), near = (x, y, unit) => Math.abs(x - y) <= tolerance * unit;
  if (!near(baked.area, built.area, scale)) return false;
  if (!baked.centroid.every((v, k) => near(v, built.centroid[k], Math.max(1, Math.abs(v))))) return false;
  return [...new Set([...Object.keys(baked.materials), ...Object.keys(built.materials)])].every((m) => near(baked.materials[m] ?? 0, built.materials[m] ?? 0, scale));
}

export function validateShipContinuumManifest(manifest) {
  if (manifest?.format !== SHIP_CONTINUUM_FORMAT || manifest.version !== SHIP_CONTINUUM_VERSION) throw Error(`Invalid ship continuum manifest ${manifest?.id ?? ''}: rebake it`);
  const body = SHIP_CONTINUUM_BODIES.find((b) => b.id === manifest.id);
  if (!body || body.family !== manifest.family || body.archetype !== manifest.archetype || body.model !== manifest.model) throw Error(`Unknown ship continuum body: ${manifest.id}`);
  const { source, files, detail } = manifest;
  if (!(source?.vertices > 0) || !(source.indices > 0) || !/^[0-9a-f]{64}$/.test(source.key ?? '') || !(source.surface?.area > 0) || source.surface.centroid?.length !== 3 || source.designScale?.length !== 3) throw Error(`Ship continuum source is malformed: ${manifest.id}`);
  if (!(detail?.clusters >= 0) || !(manifest.clusters?.count > detail.clusters) || !(manifest.far?.baseTriangles >= 4)) throw Error(`Ship continuum body is incomplete: ${manifest.id}`);
  const sized = { 'vertices.bin': source.vertices * 36, 'shards.bin': source.vertices * 4, 'corners.bin': source.indices * 4 };
  for (const name of shipContinuumStreams(body.family)) {
    if (name in sized && files?.[name]?.bytes !== sized[name]) throw Error(`Ship continuum stream sizes disagree: ${manifest.id} ${name}`);
    if (!(files?.[name]?.bytes > 0) || !files[name].gzip?.file || !/^[0-9a-f]{64}$/.test(files[name].sha256 ?? '')) throw Error(`Ship continuum stream missing: ${manifest.id} ${name}`);
  }
  return manifest;
}

const shipContinuumHex = (bytes) => Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, '0')).join('');
// One file of a body, unpacked and checked against its receipt.
async function shipContinuumFile(manifest, name, fetchAsset) {
  const receipt = manifest.files[name], response = await fetchAsset(SHIP_CONTINUUM_ASSETS[manifest.id][receipt.gzip.file]);
  if (!response.ok) throw Error(`Ship continuum unavailable (${response.status}): ${manifest.id} ${name}`);
  const bytes = new Uint8Array(await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  if (bytes.byteLength !== receipt.bytes) throw Error(`Ship continuum stream has the wrong size: ${manifest.id} ${name}`);
  if (shipContinuumHex(await crypto.subtle.digest('SHA-256', bytes)) !== receipt.sha256) throw Error(`Ship continuum stream failed verification: ${manifest.id} ${name}`);
  return bytes;
}
// Where a packed body keeps its rider stream, in words from its start.
function shipContinuumRiders(words) {
  const parts = continuumBodyParts(words);
  let from = parts.streamsAt;
  for (const s of CONTINUUM_STREAMS) {
    if (!(parts.streams & s.bit)) continue;
    if (s.name === 'rider') return { at: from, count: parts.ownVertices };
    from += s.words * parts.vertices;
  }
  throw Error('A ship continuum body carries no riders');
}

// A family's atlas, type b being ids[b]: each body fetched and checked against its receipts and against the ship as
// built here (`sources[b]`: a body drawn over another assembly would not be the ship the physics strikes, so a stale
// bake stops the game here). A player's riders are renumbered, corner by corner of her assembly (the same triangles in
// the same order, whatever an engine's welding), onto her as built. Resolves to { manifest: the bodies' manifests,
// words, assemblies }: each trade body's assembly as baked (vertices, their shards), for a damaged vessel's own copy.
export async function loadShipContinuum({ ids, sources = null, label = 'ship', fetchAsset = fetch, lazyAssemblies = false }) {
  const loaded = await Promise.all(ids.map(async (id, b) => {
    const response = await fetchAsset(SHIP_CONTINUUM_ASSETS[id]['manifest.json']);
    if (!response.ok) throw Error(`Ship continuum unavailable (${response.status}): ${id}`);
    const manifest = validateShipContinuumManifest(await response.json()), source = sources?.[b] ?? null, names = shipContinuumStreams(manifest.family);
    if (source) {
      const key = shipContinuumHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(shipContinuumSourceKey(source))));
      if (key !== manifest.source.key || source.fracture.shardCount !== manifest.source.shards || !shipContinuumSurfaceMatches(manifest.source.surface, shipContinuumSurface(source.vertices, source.indices))) {
        throw Error(`Ship continuum ${manifest.id} was baked from another assembly; run node scripts/prepare-ship-continuum.mjs`);
      }
    }
    const fetchNames = (lazyAssemblies && manifest.family === 'trade') ? ['body.bin'] : names;
    const files = Object.fromEntries(await Promise.all(fetchNames.map(async (name) => [name, await shipContinuumFile(manifest, name, fetchAsset)])));
    const words32 = (name) => new Uint32Array(files[name].buffer, files[name].byteOffset, files[name].byteLength / 4);
    const body = words32('body.bin').slice();
    if (files['corners.bin']) {
      if (!source) throw Error(`Ship continuum ${manifest.id} requires source assembly for corner remapping`);
      const corners = words32('corners.bin'), built = new Uint32Array(manifest.source.vertices);
      if (corners.length !== source.indices.length) throw Error(`Ship continuum ${manifest.id} has another assembly's corners`);
      for (let i = 0; i < corners.length; i++) built[corners[i]] = source.indices[i];
      const { at, count } = shipContinuumRiders(body);
      for (let i = 0; i < count; i++) { const w = body[at + i]; if (!(w & (SHIP_RIDER_FAR | SHIP_RIDER_LINE))) body[at + i] = built[w]; }
      return { manifest, body, assembly: null };
    }
    if (lazyAssemblies && manifest.family === 'trade') {
      return { manifest, body, assembly: { vertices: null, vertexShards: null, vertexCount: manifest.source.vertices } };
    }
    const vertices = new Float32Array(files['vertices.bin'].buffer, files['vertices.bin'].byteOffset, files['vertices.bin'].byteLength / 4);
    return { manifest, body, assembly: { vertices, vertexShards: words32('shards.bin'), vertexCount: vertices.length / 9 } };
  }));
  const manifests = loaded.map((l) => l.manifest);
  const assemblies = loaded.map((l) => l.assembly);
  const pendingAssemblies = new Array(loaded.length).fill(null);
  const loadAssembly = (b) => {
    const cur = assemblies[b];
    if (!cur) return Promise.resolve(null);
    if (cur.vertices && cur.vertexShards) return Promise.resolve(cur);
    if (!pendingAssemblies[b]) {
      const manifest = manifests[b];
      pendingAssemblies[b] = Promise.all([
        shipContinuumFile(manifest, 'vertices.bin', fetchAsset),
        shipContinuumFile(manifest, 'shards.bin', fetchAsset),
      ]).then(([vBytes, sBytes]) => {
        cur.vertices = new Float32Array(vBytes.buffer, vBytes.byteOffset, vBytes.byteLength / 4);
        cur.vertexShards = new Uint32Array(sBytes.buffer, sBytes.byteOffset, sBytes.byteLength / 4);
        cur.vertexCount = cur.vertices.length / 9;
        return cur;
      }).catch((err) => {
        pendingAssemblies[b] = null;
        throw err;
      });
    }
    return pendingAssemblies[b];
  };
  return { manifest: manifests, words: checkContinuumAtlas(assembleContinuumAtlas(loaded.map((l) => l.body)), label), assemblies, loadAssembly };
}

// Per-cluster material classification bitmask for GPU view specialization and shadow-caster partitioning:
//   bit 0 (1): solid surface (hull, deck, spars, rigging, metal, detail lines)
//   bit 1 (2): sail canvas (materials 9, 13)
//   bit 2 (4): bunting / ensign / pennant (materials 29, 30)
// Mixed clusters carry multiple bits so solid and canvas shadow passes preserve every shared boundary cluster.
export const SHIP_CLUSTER_SOLID = 1;
export const SHIP_CLUSTER_CANVAS = 2;
export const SHIP_CLUSTER_BUNTING = 4;

export function buildShipClusterClasses(words) {
  const clusterCount = words[CONTINUUM_HEADER.clusterCount] >>> 0;
  const clustersAt = words[CONTINUUM_HEADER.clustersAt] >>> 0;
  const verticesAt = words[CONTINUUM_HEADER.verticesAt] >>> 0;
  const indicesAt = words[CONTINUUM_HEADER.indicesAt] >>> 0;
  const riderStream = CONTINUUM_STREAMS.find((s) => s.name === 'rider');
  const hasRider = Boolean(riderStream && (words[CONTINUUM_HEADER.streams] & riderStream.bit));
  const riderAt = hasRider ? (words[CONTINUUM_HEADER.rider] >>> 0) : 0;
  const f32 = new Float32Array(words.buffer, words.byteOffset, words.byteLength / 4);
  const classes = new Uint32Array(Math.max(1, clusterCount));
  for (let c = 0; c < clusterCount; c++) {
    const cAt = clustersAt + c * CONTINUUM_CLUSTER_WORDS;
    const first = words[cAt + 14] >>> 0;
    const tris = words[cAt + 15] & 255;
    let mask = 0;
    for (let k = 0; k < tris * 3; k++) {
      const v = words[indicesAt + first + k] >>> 0;
      if (hasRider && (words[riderAt + v] & SHIP_RIDER_LINE) !== 0) {
        mask |= SHIP_CLUSTER_SOLID;
        continue;
      }
      const m = Math.round(f32[verticesAt + v * CONTINUUM_VERTEX_WORDS + 3]);
      if (m === 9 || m === 13) mask |= SHIP_CLUSTER_CANVAS;
      else if (m === 29 || m === 30) mask |= SHIP_CLUSTER_BUNTING;
      else mask |= SHIP_CLUSTER_SOLID;
    }
    classes[c] = mask || SHIP_CLUSTER_SOLID;
  }
  return { classes, count: clusterCount };
}

export function uploadShipClusterClasses(device, words, label = 'ship') {
  const { classes, count } = buildShipClusterClasses(words);
  const buffer = device.createBuffer({
    label: `${label} cluster classes`,
    size: classes.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(buffer, 0, classes);
  return { buffer, count, destroy() { buffer.destroy(); } };
}

const SHIP_CLUSTER_PARTITION_SLOTS = Object.freeze({
  solidLarge: 0,
  solidSmall: 1,
  canvasLarge: 2,
  canvasSmall: 3,
  mixedLarge: 4,
  mixedSmall: 5,
  shadowSolid: 6,
  shadowCanvas: 7,
});

const SHIP_CLUSTER_PARTITION_WGSL = /* wgsl */`
struct ShipPartCfg {
  src0: vec4u, // list0Start, list0Room, list1Start, list1Room
  src1: vec4u, // list5Start, list5Room, mode (0=shadow, 1=view+shadow), clusterCount
  dst0: vec4u, // slot0Start, slot0Room, slot1Start, slot1Room
  dst1: vec4u, // slot2Start, slot2Room, slot3Start, slot3Room
  dst2: vec4u, // slot4Start, slot4Room, slot5Start, slot5Room
  dst3: vec4u, // slot6Start, slot6Room, slot7Start, slot7Room
};
@group(0) @binding(0) var<uniform> cfg: ShipPartCfg;
@group(0) @binding(1) var<storage, read> srcLists: array<vec2u>;
@group(0) @binding(2) var<storage, read> srcDraws: array<u32>;
@group(0) @binding(3) var<storage, read> clusterClasses: array<u32>;
@group(0) @binding(4) var<storage, read_write> partLists: array<vec2u>;
@group(0) @binding(5) var<storage, read_write> partDraws: array<atomic<u32>>;

@compute @workgroup_size(8)
fn shipPartitionReset(@builtin(global_invocation_id) gid: vec3u) {
  let s = gid.x;
  if (s >= 8u) { return; }
  let verts = select(${CONTINUUM_CLUSTER_TRIANGLES * 3}u, ${CONTINUUM_SMALL_CLUSTER * 3}u, s == 1u || s == 3u || s == 5u);
  atomicStore(&partDraws[s * 4u + 0u], verts);
  atomicStore(&partDraws[s * 4u + 1u], 0u);
  atomicStore(&partDraws[s * 4u + 2u], 0u);
  atomicStore(&partDraws[s * 4u + 3u], 0u);
}

@compute @workgroup_size(64)
fn shipPartitionRun(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
  let tid = gid.x;
  let stride = max(nwg.x * 64u, 1u);
  let clusterCount = cfg.src1.w;

  let n5 = min(srcDraws[5u * 4u + 1u], cfg.src1.y);
  for (var i = tid; i < n5; i += stride) {
    let entry = srcLists[cfg.src1.x + i];
    let cid = entry.y & 0x0fffffffu;
    let cls = select(1u, clusterClasses[cid], cid < clusterCount);
    if ((cls & ${SHIP_CLUSTER_SOLID}u) != 0u) {
      let at = atomicAdd(&partDraws[6u * 4u + 1u], 1u);
      if (at < cfg.dst3.y) { partLists[cfg.dst3.x + at] = entry; }
    }
    if ((cls & ${SHIP_CLUSTER_CANVAS | SHIP_CLUSTER_BUNTING}u) != 0u) {
      let at = atomicAdd(&partDraws[7u * 4u + 1u], 1u);
      if (at < cfg.dst3.w) { partLists[cfg.dst3.z + at] = entry; }
    }
  }

  if (cfg.src1.z == 0u) { return; }

  let n0 = min(srcDraws[0u * 4u + 1u], cfg.src0.y);
  for (var i = tid; i < n0; i += stride) {
    let entry = srcLists[cfg.src0.x + i];
    let cid = entry.y & 0x0fffffffu;
    let cls = select(1u, clusterClasses[cid], cid < clusterCount);
    if (cls == ${SHIP_CLUSTER_SOLID}u) {
      let at = atomicAdd(&partDraws[0u * 4u + 1u], 1u);
      if (at < cfg.dst0.y) { partLists[cfg.dst0.x + at] = entry; }
    } else if (cls == ${SHIP_CLUSTER_CANVAS}u) {
      let at = atomicAdd(&partDraws[2u * 4u + 1u], 1u);
      if (at < cfg.dst1.y) { partLists[cfg.dst1.x + at] = entry; }
    } else {
      let at = atomicAdd(&partDraws[4u * 4u + 1u], 1u);
      if (at < cfg.dst2.y) { partLists[cfg.dst2.x + at] = entry; }
    }
  }

  let n1 = min(srcDraws[1u * 4u + 1u], cfg.src0.w);
  for (var i = tid; i < n1; i += stride) {
    let entry = srcLists[cfg.src0.z + i];
    let cid = entry.y & 0x0fffffffu;
    let cls = select(1u, clusterClasses[cid], cid < clusterCount);
    if (cls == ${SHIP_CLUSTER_SOLID}u) {
      let at = atomicAdd(&partDraws[1u * 4u + 1u], 1u);
      if (at < cfg.dst0.w) { partLists[cfg.dst0.z + at] = entry; }
    } else if (cls == ${SHIP_CLUSTER_CANVAS}u) {
      let at = atomicAdd(&partDraws[3u * 4u + 1u], 1u);
      if (at < cfg.dst1.w) { partLists[cfg.dst1.z + at] = entry; }
    } else {
      let at = atomicAdd(&partDraws[5u * 4u + 1u], 1u);
      if (at < cfg.dst2.w) { partLists[cfg.dst2.z + at] = entry; }
    }
  }
}
`;

const shipPartitionPipelines = new WeakMap();
function getShipPartitionPipelines(device) {
  let cached = shipPartitionPipelines.get(device);
  if (!cached) {
    const C = GPUShaderStage.COMPUTE;
    const bgl = device.createBindGroupLayout({
      label: 'ship cluster partition',
      entries: [
        { binding: 0, visibility: C, buffer: { type: 'uniform' } },
        { binding: 1, visibility: C, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: C, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: C, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: C, buffer: { type: 'storage' } },
        { binding: 5, visibility: C, buffer: { type: 'storage' } },
      ],
    });
    const layout = device.createPipelineLayout({ label: 'ship cluster partition', bindGroupLayouts: [bgl] });
    const module = device.createShaderModule({ label: 'ship cluster partition', code: SHIP_CLUSTER_PARTITION_WGSL });
    cached = {
      bgl,
      reset: device.createComputePipeline({ label: 'ship cluster partition reset', layout, compute: { module, entryPoint: 'shipPartitionReset' } }),
      run: device.createComputePipeline({ label: 'ship cluster partition run', layout, compute: { module, entryPoint: 'shipPartitionRun' } }),
    };
    shipPartitionPipelines.set(device, cached);
  }
  return cached;
}

// GPU compute partitioner that splits already-selected ship clusters by material class:
//   - 'view+shadow': solid / sail-canvas / mixed view sub-lists + solid / canvas shadow sub-lists.
//   - 'shadow': solid / canvas shadow sub-lists only (trade vessel fleet).
export function createShipClusterPartition({ device, scene, clusterClasses, mode = 'view+shadow', label = 'ship' }) {
  const B = GPUBufferUsage;
  const pipes = getShipPartitionPipelines(device);
  const full = mode === 'view+shadow';
  const [src0Start, src0Room] = scene.lists[0];
  const [src1Start, src1Room] = scene.lists[1];
  const [src5Start, src5Room] = scene.lists[5];
  const slotRooms = full
    ? [Math.max(1, src0Room), Math.max(1, src1Room), Math.max(1, src0Room), Math.max(1, src1Room), Math.max(1, src0Room), Math.max(1, src1Room), Math.max(1, src5Room), Math.max(1, src5Room)]
    : [0, 0, 0, 0, 0, 0, Math.max(1, src5Room), Math.max(1, src5Room)];
  const slotStarts = new Uint32Array(8);
  let totalEntries = 0;
  for (let s = 0; s < 8; s++) {
    slotStarts[s] = totalEntries;
    totalEntries += slotRooms[s];
  }
  const partLists = device.createBuffer({
    label: `${label} partitioned lists`,
    size: Math.max(1, totalEntries) * 8,
    usage: B.STORAGE | B.VERTEX | B.COPY_SRC,
  });
  const partDraws = device.createBuffer({
    label: `${label} partitioned draws`,
    size: 8 * 16,
    usage: B.STORAGE | B.INDIRECT | B.COPY_SRC,
  });
  const cfgData = new Uint32Array([
    src0Start, src0Room, src1Start, src1Room,
    src5Start, src5Room, full ? 1 : 0, clusterClasses.count >>> 0,
    slotStarts[0], slotRooms[0], slotStarts[1], slotRooms[1],
    slotStarts[2], slotRooms[2], slotStarts[3], slotRooms[3],
    slotStarts[4], slotRooms[4], slotStarts[5], slotRooms[5],
    slotStarts[6], slotRooms[6], slotStarts[7], slotRooms[7],
  ]);
  const cfgBuffer = device.createBuffer({
    label: `${label} partition config`,
    size: cfgData.byteLength,
    usage: B.UNIFORM | B.COPY_DST,
  });
  device.queue.writeBuffer(cfgBuffer, 0, cfgData);
  const bindGroup = device.createBindGroup({
    label: `${label} partition`,
    layout: pipes.bgl,
    entries: [
      { binding: 0, resource: { buffer: cfgBuffer } },
      { binding: 1, resource: { buffer: scene.list } },
      { binding: 2, resource: { buffer: scene.draws } },
      { binding: 3, resource: { buffer: clusterClasses.buffer } },
      { binding: 4, resource: { buffer: partLists } },
      { binding: 5, resource: { buffer: partDraws } },
    ],
  });
  const maxWork = full ? Math.max(src0Room, src1Room, src5Room) : src5Room;
  const runGroups = Math.min(64, Math.max(1, Math.ceil(maxWork / 64)));
  const uses = new Uint32Array(8);
  const slotBuckets = ['color', 'color', 'color', 'color', 'color', 'color', 'shadow', 'shadow'];
  let destroyed = false;
  return {
    partLists,
    partDraws,
    encode(pass) {
      if (destroyed) return;
      uses.fill(0);
      pass.setBindGroup(0, bindGroup);
      pass.setPipeline(pipes.reset);
      pass.dispatchWorkgroups(1);
      if (!scene.count) return;
      pass.setPipeline(pipes.run);
      pass.dispatchWorkgroups(runGroups);
    },
    draw(pass, slotName, bucket = null) {
      if (destroyed || !scene.count) return;
      const s = typeof slotName === 'number' ? slotName : SHIP_CLUSTER_PARTITION_SLOTS[slotName];
      if (s === undefined || !slotRooms[s]) return;
      pass.setVertexBuffer(0, partLists, slotStarts[s] * 8, slotRooms[s] * 8);
      pass.drawIndirect(partDraws, s * 16);
      if (bucket) slotBuckets[s] = bucket;
      uses[s]++;
    },
    continuumDraws() {
      if (destroyed || !scene.count) return [];
      const out = [];
      for (let s = 0; s < 8; s++) {
        if (!uses[s]) continue;
        out.push({
          buffer: partDraws,
          offset: s * 16,
          records: 1,
          stride: 4,
          bucket: slotBuckets[s],
          uses: uses[s],
          isDemand: false,
        });
      }
      return out;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      partLists.destroy();
      partDraws.destroy();
      cfgBuffer.destroy();
    },
  };
}
