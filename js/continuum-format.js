// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The one continuum's data (AGENTS.md rule 3): the atlas every family's bodies are baked into, and the instance record
// every family places them with. The one cut (js/wgsl/continuum-cut.js) reads nothing else, so a family brings only
// its source mesh, its instance records, how its points are posed (js/wgsl/continuum-kinds.js) and how its surface is
// worn (a material); never its own selection, handoff or budget.
//
// THE ATLAS. One array of 32-bit words: a header, one record a type, every type's clusters, every vertex, every
// cluster's indices, every type's far body, then the side streams. A family's atlas is assembled from bodies baked
// anywhere (offline, or in the page's bake worker), each packed relocatable (packContinuumBody) and moved into place
// (assembleContinuumAtlas). A loader rejects an atlas of any version but this one: there is no reader of old atlases,
// only a rebake.
//   header  CONTINUUM_HEADER: where each section lies and how long it is, the hop limit and chunk size it was baked
//           for (the cut's own, checked on load), and which side streams it carries and where.
//   type    CONTINUUM_TYPE_WORDS words: its quantization, its bounding sphere, its clusters, its far body (vertices,
//           collapse records, triangles in order of death, steps), the first step the far body is drawn from, its
//           splat (radii, centre, and the baked area factor that shrinks the splat's triangle to its outline's area),
//           its flags, and a block of CONTINUUM_MATERIAL_WORDS that is its family material's own (a city's roof and
//           walls; a prop's pigment layer, albedo and roughness).
//   cluster CONTINUUM_CLUSTER_WORDS: its LOD sphere, its parent group's, its culling sphere, its error and its
//           parent's (metres), the first of its indices, and triangles | level << 8 | part << 16. A type's clusters
//           are stored coarsest parent first, so what can be drawn at an instance's nearest point is a prefix.
//   vertex  CONTINUUM_VERTEX_WORDS: x | y << 16 and z | high << 16 (quantized over the type's low and span), an
//           octahedral normal, and a word. `high` (16 bits) and the word are the family material's: a building's
//           kind.y and its material | fraction << 8. A type's cluster vertices come first, then its far body's.
//   far     a type's far body: a record a vertex (the step it collapses at | the far vertex it joins << 16), its
//           triangles (three far vertices and a word the material reads: a building's kind, a prop's UV), and its
//           steps (CONTINUUM_STEP_WORDS each, js/continuum-core.js), then its optical moments (CONTINUUM_OPTICS_WORDS a
//           far vertex and one more for the whole body: js/continuum-bake.js continuumFarOptics), which the morph carries
//           down the chain with the points.
//   streams optional, each a run of words a vertex in the vertices' own order, so a stream is read by the same
//           index as the vertex: skin (two words: four joints, four weights), UV (u | v << 16, unorm), rider source
//           (the posed vertex it rides), wind (the family's sway word) and surface (raw | scorch << 8, unorm over
//           CONTINUUM_SURFACE_RANGE: how much a face is raw stone or timber, where a cut opened it, and how burnt).
//           A type without a stream the atlas carries reads zeros.
//   group parts  optional (header slot CONTINUUM_HEADER.groupParts, 0 when absent): a word a cluster, in the clusters'
//           own order, lodPart | parentPart << 16: the part whose pose carries the LOD sphere of the group that made
//           the cluster, and the part whose pose carries its parent group's. A body whose parts are joined for good
//           (js/continuum-bake.js bakeClusters, `joined`) has groups that span parts, and every cluster of a group
//           must pose the group's sphere alike or neighbours across a part's seam would be cut at different
//           distances. Absent, each sphere rides the cluster's own part, which is all a group holds.
//
// THE RECORD. CONTINUUM_RECORD_WORDS words an instance, written on the CPU when an instance is placed, struck or
// moved, or by a family's own compute pass (a pose pass that stands its records each frame):
//   position (3 f32), scale (f32), turn (a unit quaternion, 4 f32: yaw, pitch and roll in one), packed (type | kind
//   << 16 | flags), pose (where its pose data begins in the scene's pose buffer, in vec4f), seed (u32, which thins
//   its splat and splits its samples), reach (f32: how far past its type's sphere its points may lie), and four spare
//   words its family's fetch and material read as they will: identity, phase, motion, furl.
import { CONTINUUM_STEP_WORDS, CONTINUUM_HOPS, CONTINUUM_OPTICS_WORDS, CONTINUUM_SPLAT_AREA, CONTINUUM_TRIANGLE_BUDGET } from './continuum-core.js';

// ------------------------------------------------------------------------------------------------ the atlas
export const CONTINUUM_ATLAS_MAGIC = 0x4d54_4e43;
export const CONTINUUM_ATLAS_VERSION = 3;
export const CONTINUUM_HEADER_WORDS = 32;
export const CONTINUUM_HEADER = Object.freeze({
  magic: 0, version: 1, typeCount: 2, typesAt: 3, clustersAt: 4, clusterCount: 5, verticesAt: 6, vertexCount: 7, indicesAt: 8, indexCount: 9,
  chainsAt: 10, words: 11, hops: 12, chunkTriangles: 13, clusterTriangles: 14, streams: 15, skin: 16, uv: 17, rider: 18, wind: 19, surface: 20,
  cones: 21, groupParts: 23, // 22 is free
});
export const CONTINUUM_TYPE_WORDS = 32;
export const CONTINUUM_TYPE = Object.freeze({
  low: 0, span: 3, sphere: 4, clusterFirst: 8, clusterCount: 9, chainVertices: 10, stepCount: 11, chainVertexCount: 12, records: 13,
  triangles: 14, steps: 15, farFirst: 16, splatRx: 17, splatRy: 18, splatCentre: 19, splatArea: 22, flags: 23, material: 24,
});
// The family material's block: the last words of a type's record.
export const CONTINUUM_MATERIAL_WORDS = CONTINUUM_TYPE_WORDS - CONTINUUM_TYPE.material;
// A type's flags. SLIGHT: a slight thing (a fence, a grave, a sign) that never stands as a target in its own right.
// PIECES: a body of pieces (a struck building's), drawn as clusters alone: it has no far body and no splat.
export const CONTINUUM_TYPE_SLIGHT = 1;
export const CONTINUUM_TYPE_PIECES = 2;
// The count of a type's leading clusters that are its detail layer (relief thinner than a ball, rule 3.6: a ship's
// lines and her anchor's iron), in its flags from this bit up. Each is a root of error 0, so it is drawn with the
// clusters; its coarse cut (the shadow map's, and what is seen under water) takes it too, whole or not.
export const CONTINUUM_TYPE_DETAIL_SHIFT = 8;
export const CONTINUUM_CLUSTER_WORDS = 16;
export const CONTINUUM_VERTEX_WORDS = 4;
export const CONTINUUM_TRIANGLE_WORDS = 4;
// A far-body vertex that never collapses holds this step in its record.
export const CONTINUUM_NEVER = 65535;
// The far body is drawn in pieces of this many triangles; clusters of at most CONTINUUM_SMALL_CLUSTER triangles are
// drawn from a list of their own, so a cut of many small parts does not pay for full-size draws.
export const CONTINUUM_CHUNK_TRIANGLES = 32;
export const CONTINUUM_CLUSTER_TRIANGLES = 128;
export const CONTINUUM_SMALL_CLUSTER = 32;
// The side streams, in the order they follow the far bodies, and the bit each sets in the header's mask.
export const CONTINUUM_STREAMS = Object.freeze([
  Object.freeze({ name: 'skin', bit: 1, words: 2 }), Object.freeze({ name: 'uv', bit: 2, words: 1 }), Object.freeze({ name: 'rider', bit: 4, words: 1 }),
  Object.freeze({ name: 'wind', bit: 8, words: 1 }), Object.freeze({ name: 'surface', bit: 16, words: 1 }),
]);
// A surface word's raw and scorch, each a byte over this many units of damage: the land's shading reads a face's damage
// on this scale (js/wgsl/terrain.js landSurface, its normal's length less one).
export const CONTINUUM_SURFACE_RANGE = 1.5;
export const CONTINUUM_BODY_MAGIC = 0x5944_4243;
export const CONTINUUM_BODY_HEAD = 16;

// ------------------------------------------------------------------------------------------------ the record
export const CONTINUUM_RECORD_WORDS = 16;
export const CONTINUUM_RECORD = Object.freeze({ position: 0, scale: 3, turn: 4, packed: 8, pose: 9, seed: 10, reach: 11, identity: 12, phase: 13, motion: 14, furl: 15 });
// How an instance's points are posed (js/wgsl/continuum-kinds.js has each kind's contract).
export const CONTINUUM_KIND = Object.freeze({ RIGID: 0, SHARDED: 1, SKINNED: 2, RIDER: 3, WIND: 4, DRAPED: 5, HEIGHTFIELD: 6 });
export const CONTINUUM_KIND_SHIFT = 16;
// The flags, above the type and the kind in the packed word:
//   GONE       not drawn at all: a building standing as pieces drawn elsewhere, a prop sunk, a slot unused.
//   STRUCK     shot has struck it, until it is stood again: cut at the core's CONTINUUM_IMPORTANT share of the error.
//   BROKEN     in pieces, each riding its shard's flight (kind SHARDED): drawn as clusters alone, cut finer.
//   EXACT      drawn at its finest cut, clusters alone, whatever the scene's error.
//   SEA        afloat: culled by the frustum alone, with no bending by the earth's curve.
//   IMPORTANT  what the player looks at, speaks to or fires upon: cut at CONTINUUM_IMPORTANT of the error.
//   SHATTERED  broken up by the family's own fracture: drawn as clusters alone, cut finer.
//   DAMAGED    holed, flooding or wounded: drawn as clusters alone (no simplified surface spans its parts), cut finer.
//   STRETCHED  stretched along its type's axes before it is turned: its pose data begins with one vec4f (x, y, z,
//              and the shear of y along z), and its kind's own data follows.
//   GROUNDED   (1 << 29) stands on the land: raised at its anchor by how far the land draws its ground above the
//              true ground there, in the view and its shadow by the view's cut, under water by the captures'. Never
//              set for what stands on water, a quay or a bridge. It is the drawn ground's own (js/continuum-ground.js
//              CONTINUUM_GROUNDED), kept out of this file so that the bake, which never reads it, keeps its version.
export const CONTINUUM_GONE = 1 << 20;
export const CONTINUUM_STRUCK = 1 << 21;
export const CONTINUUM_BROKEN = 1 << 22;
export const CONTINUUM_EXACT = 1 << 23;
export const CONTINUUM_SEA = 1 << 24;
export const CONTINUUM_IMPORTANT_FLAG = 1 << 25;
export const CONTINUUM_SHATTERED = 1 << 26;
export const CONTINUUM_DAMAGED = 1 << 27;
export const CONTINUUM_STRETCHED = 1 << 28;

// The lists an instance can be entered in, each with its own indirect draw, the vertices of one entry, and the
// triangles one full entry submits. The view's lists come first, then the shadow map's, then the water captures':
// the view's own clusters and far body over again, of those instances alone that the sea as it now runs can reach
// (js/wgsl/continuum-cut.js), so a capture draws no vertex of what stands clear of the water; last the view's cell
// cards (CONTINUUM_CARD_LIST), which only a type with a card grid enters. An entry is (instance, item | what << 28):
// a cluster, a far-body chunk, a splat, or a cell card (item: its cell | its grid level << 16).
export const CONTINUUM_LISTS = Object.freeze(['clusters', 'small clusters', 'far body', 'splat', 'shadow far body', 'shadow clusters', 'capture clusters', 'capture small clusters', 'capture far body', 'cell cards']);
export const CONTINUUM_VIEW_LISTS = 4;
export const CONTINUUM_SHADOW_LISTS = Object.freeze([4, 5]);
// The captures' lists, in the order of the view's lists they repeat (clusters, small clusters, far body).
export const CONTINUUM_CAPTURE_LISTS = Object.freeze([6, 7, 8]);
// The view's cell cards: a card a cell of a type's card grid (computeContinuumCardGrid), two triangles each.
export const CONTINUUM_CARD_LIST = 9;
export const CONTINUUM_ENTRY_TRIANGLES = Object.freeze([CONTINUUM_CLUSTER_TRIANGLES, CONTINUUM_SMALL_CLUSTER, CONTINUUM_CHUNK_TRIANGLES, 1, CONTINUUM_CHUNK_TRIANGLES, CONTINUUM_CLUSTER_TRIANGLES, CONTINUUM_CLUSTER_TRIANGLES, CONTINUUM_SMALL_CLUSTER, CONTINUUM_CHUNK_TRIANGLES, 2]);
export const CONTINUUM_CLUSTER_ENTRY = 1, CONTINUUM_FAR_ENTRY = 2, CONTINUUM_SPLAT_ENTRY = 3, CONTINUUM_CARD_ENTRY = 5;
// A card grid has at most this many levels (each a grid of cells over its type's square, the finest first), and a
// card's frame is CONTINUUM_CARD_FRAME_WORDS f32: its box's centre and the sway weight of its top, then its box's
// half-extents and a spare.
export const CONTINUUM_CARD_LEVELS = 3;
export const CONTINUUM_CARD_FRAME_WORDS = 8;
const continuumUnit16 = (v) => Math.max(0, Math.min(65535, Math.round(v * 65535)));
const continuumBits = new Float32Array(1), continuumBitsWord = new Uint32Array(continuumBits.buffer);
// A float's bits, for a word of a record or a material block.
export function continuumFloatWord(value) { continuumBits[0] = value; return continuumBitsWord[0]; }
// Octahedral normal, so two 16-bit values hold a whole direction.
export function continuumOctahedral([x, y, z]) {
  const length = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
  let u = x / length, v = y / length;
  if (z / length < 0) { const a = u; u = (1 - Math.abs(v)) * (a >= 0 ? 1 : -1); v = (1 - Math.abs(a)) * (v >= 0 ? 1 : -1); }
  return [u * 0.5 + 0.5, v * 0.5 + 0.5];
}
export function continuumOctahedralNormal([u, v]) {
  const fx = u * 2 - 1, fy = v * 2 - 1, n = [fx, fy, 1 - Math.abs(fx) - Math.abs(fy)], t = Math.max(-n[2], 0);
  n[0] += n[0] >= 0 ? -t : t; n[1] += n[1] >= 0 ? -t : t;
  const l = Math.hypot(...n) || 1;
  return n.map((x) => x / l);
}
// One vertex as four words, quantized over its type's `low` and `span`; `high` and `word` its material's.
export function packContinuumVertex({ position, normal, high = 0, word = 0 }, { low, span }) {
  const p = position.map((v, a) => continuumUnit16((v - low[a]) / span)), n = continuumOctahedral(normal);
  if (!(high >= 0 && high <= 65535)) throw Error(`A continuum vertex's high half-word is out of range: ${high}`);
  return [(p[0] | (p[1] << 16)) >>> 0, (p[2] | (high << 16)) >>> 0, (continuumUnit16(n[0]) | (continuumUnit16(n[1]) << 16)) >>> 0, word >>> 0];
}
export function unpackContinuumVertex(words, at, { low, span }) {
  const w = (k) => words[at + k], q = [w(0) & 65535, w(0) >>> 16, w(1) & 65535];
  return {
    position: q.map((v, a) => low[a] + (v / 65535) * span),
    normal: continuumOctahedralNormal([(w(2) & 65535) / 65535, (w(2) >>> 16) / 65535]),
    high: w(1) >>> 16, word: w(3),
  };
}
// A UV pair in one word, two 16-bit fractions.
export function packContinuumUV([u, v]) {
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) throw Error(`A continuum UV lies outside its image: ${u}, ${v}`);
  return (continuumUnit16(u) | (continuumUnit16(v) << 16)) >>> 0;
}
export const unpackContinuumUV = (word) => [(word & 65535) / 65535, (word >>> 16) / 65535];
// A surface word: how raw a face is and how scorched, each over CONTINUUM_SURFACE_RANGE.
export function packContinuumSurface(raw, scorch = 0) {
  const byte = (v) => Math.max(0, Math.min(255, Math.round((v / CONTINUUM_SURFACE_RANGE) * 255)));
  return (byte(raw) | (byte(scorch) << 8)) >>> 0;
}
export function packContinuumCluster({ lod, parentLod, cull, error, parentError, first, triangles, level, part }) {
  const words = new ArrayBuffer(CONTINUUM_CLUSTER_WORDS * 4), f = new Float32Array(words), u = new Uint32Array(words);
  if (!(triangles > 0 && triangles <= CONTINUUM_CLUSTER_TRIANGLES)) throw Error(`A continuum cluster holds ${triangles} triangles`);
  if (!(part >= 0 && part <= 65535)) throw Error(`A continuum cluster's part is out of range: ${part}`);
  f.set(lod, 0); f.set(parentLod, 4); f.set(cull, 8);
  f[12] = error; f[13] = Math.min(parentError, 1e30);
  u[14] = first;
  u[15] = (triangles | (Math.min(level, 255) << 8) | ((part & 65535) << 16)) >>> 0;
  return u;
}

// A cluster's group parts (CONTINUUM_HEADER.groupParts): the part that poses its own group's LOD sphere, and its
// parent group's. CONTINUUM_GROUP_WHOLE in either: that group's sphere is the whole instance's bound (a group too
// widely spread over parts for any one part's pose to carry its sphere).
export const CONTINUUM_GROUP_WHOLE = 65535;
export function continuumGroupPartsWord(lodPart, parentPart) {
  if (!(lodPart >= 0 && lodPart <= 65535 && parentPart >= 0 && parentPart <= 65535)) throw Error(`A continuum cluster's group parts are out of range: ${lodPart}, ${parentPart}`);
  return (lodPart | (parentPart << 16)) >>> 0;
}

// ------------------------------------------------------------------------------------------------ a body
// One baked body (js/continuum-bake.js bakeContinuumBody) as the words it adds to an atlas: a head, its type record,
// its clusters, its vertices (clusters' then far body's), its indices, its far body and its side streams; every place
// in them counted from the body's own start, so that an atlas is assembled from bodies baked anywhere by moving them.
// `packing` is its family's: `triangles` its source triangle count, `flags` its type's, `material` its block (up to
// CONTINUUM_MATERIAL_WORDS words), `vertex(v)` a welded vertex's { high, word }, `farWord(t)` a far triangle's word,
// `streams` a stream's words for a welded vertex (`{ uv: (v) => [word] }`), `farStreams` the same for far vertex i
// (`{ rider: (i) => [word] }` for a far body posed by what its vertices ride; a skinned body's far points wear the
// skin of the source nearest them; a far vertex without reads zeros), each packed only where some vertex's words are
// not all zero, and `splatArea` the outline's area (an ellipse's if not given). `frame` ({ low, span }): the
// quantization, for a family whose types must share one (a meadow's patches, which tile and drape alike at their
// seams); every point must lie within it.
export function packContinuumBody(packing, { welded, clusters, far }) {
  const { triangles = 0, flags = 0, material = [], vertex = () => ({}), farWord = () => 0, streams = {}, farStreams = {}, splat = far.splat, frame = null } = packing;
  if (material.length > CONTINUUM_MATERIAL_WORDS) throw Error(`A continuum material block holds ${material.length} words`);
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (const P of [welded.position, far.position]) for (let v = 0; v < P.length / 3; v++) for (let k = 0; k < 3; k++) { low[k] = Math.min(low[k], P[v * 3 + k]); high[k] = Math.max(high[k], P[v * 3 + k]); }
  if (frame && [0, 1, 2].some((k) => low[k] < frame.low[k] || high[k] > frame.low[k] + frame.span)) throw Error(`A continuum body reaches outside its frame: ${low.map((v) => v.toFixed(3))} to ${high.map((v) => v.toFixed(3))}`);
  const span = frame ? frame.span : Math.max(...high.map((v, k) => v - low[k]), 1e-6), quant = frame ? { low: [...frame.low], span } : { low, span };
  // Every point it can draw, grown by the far body's largest inflation, within one sphere.
  const centre = low.map((v, k) => (v + high[k]) / 2);
  let radius = 0;
  for (const P of [welded.position, far.position]) for (let v = 0; v < P.length / 3; v++) radius = Math.max(radius, Math.hypot(P[v * 3] - centre[0], P[v * 3 + 1] - centre[1], P[v * 3 + 2] - centre[2]));
  // And every sphere its clusters are cut by: the cut tries a prefix of them bounded by this one (continuumPrefix,
  // js/wgsl/continuum-cut.js), and would miss a cluster whose group's sphere pokes out of it.
  for (const r of clusters.records) for (const s of [r.lod, r.parentLod, r.cull]) radius = Math.max(radius, Math.hypot(s[0] - centre[0], s[1] - centre[1], s[2] - centre[2]) + s[3]);
  radius += far.stats.inflateMax + 0.01;
  const ownVertices = clusters.order.length, V = far.position.length / 3, T = far.index.length / 3, S = far.chain.steps.length, vertices = ownVertices + V;
  if (V > 65535) throw Error(`A far body of ${V} vertices: its collapse records hold 16-bit targets`);
  // Which streams it carries: those with a word that is not zero.
  const farCarries = (name) => farStreams[name] && Array.from({ length: V }, (_, i) => i).some((i) => farStreams[name](i).some((w) => w !== 0));
  const carried = CONTINUUM_STREAMS.filter(({ name }) => (streams[name] && clusters.order.some((v) => streams[name](v).some((w) => w !== 0))) || farCarries(name));
  const streamWords = carried.reduce((n, { words }) => n + words * vertices, 0);
  const optics = far.optics ?? null;
  if (V && optics?.length !== (V + 1) * CONTINUUM_OPTICS_WORDS) throw Error(`A far body of ${V} vertices has ${optics?.length ?? 'no'} words of optical moments: bake them (js/continuum-bake.js continuumFarOptics)`);
  const chainWords = V + T * CONTINUUM_TRIANGLE_WORDS + far.steps.length + (V ? optics.length : 0);
  const typeAt = CONTINUUM_BODY_HEAD, clustersAt = typeAt + CONTINUUM_TYPE_WORDS, verticesAt = clustersAt + clusters.count * CONTINUUM_CLUSTER_WORDS;
  const indicesAt = verticesAt + vertices * CONTINUUM_VERTEX_WORDS, chainAt = indicesAt + clusters.indices.length, streamsAt = chainAt + chainWords;
  // Its group parts, where any cluster's group is posed by a part other than the cluster's own.
  const groupWords = clusters.records.some((r) => (r.lodPart ?? r.part) !== r.part || (r.parentPart ?? r.part) !== r.part) ? clusters.count : 0;
  const words = new Uint32Array(streamsAt + streamWords + groupWords), floats = new Float32Array(words.buffer);
  words.set([CONTINUUM_BODY_MAGIC, CONTINUUM_ATLAS_VERSION, clusters.count, vertices, clusters.indices.length, chainWords, triangles, carried.reduce((m, s) => m | s.bit, 0), ownVertices, streamWords, groupWords], 0);
  clusters.records.forEach((record, k) => words.set(packContinuumCluster(record), clustersAt + k * CONTINUUM_CLUSTER_WORDS));
  if (groupWords) clusters.records.forEach((record, k) => { words[streamsAt + streamWords + k] = continuumGroupPartsWord(record.lodPart ?? record.part, record.parentPart ?? record.part); });
  clusters.order.forEach((v, i) => words.set(packContinuumVertex({ position: welded.position.subarray(v * 3, v * 3 + 3), normal: welded.normal.subarray(v * 3, v * 3 + 3), ...vertex(v) }, quant), verticesAt + i * CONTINUUM_VERTEX_WORDS));
  for (let i = 0; i < V; i++) words.set(packContinuumVertex({ position: far.position.subarray(i * 3, i * 3 + 3), normal: far.normal.subarray(i * 3, i * 3 + 3) }, quant), verticesAt + (ownVertices + i) * CONTINUUM_VERTEX_WORDS);
  words.set(clusters.indices, indicesAt);
  // The far body: each vertex's collapse (the step it goes at, and where), triangles in order of death with their
  // words, and steps.
  const trianglesAt = V, stepsAt = trianglesAt + T * CONTINUUM_TRIANGLE_WORDS;
  for (let i = 0; i < V; i++) words[chainAt + i] = ((far.chain.dieStep[i] < 0 ? CONTINUUM_NEVER : far.chain.dieStep[i]) | ((far.chain.target[i] < 0 ? i : far.chain.target[i]) << 16)) >>> 0;
  far.order.forEach((t, k) => {
    for (let c = 0; c < 3; c++) words[chainAt + trianglesAt + k * CONTINUUM_TRIANGLE_WORDS + c] = far.index[t * 3 + c];
    words[chainAt + trianglesAt + k * CONTINUUM_TRIANGLE_WORDS + 3] = farWord(t) >>> 0;
  });
  words.set(far.steps, chainAt + stepsAt);
  if (V) words.set(optics, chainAt + stepsAt + far.steps.length);
  let streamAt = streamsAt;
  for (const { name, words: n } of carried) {
    if (streams[name]) clusters.order.forEach((v, i) => words.set(streams[name](v), streamAt + i * n));
    if (farStreams[name]) for (let i = 0; i < V; i++) words.set(farStreams[name](i), streamAt + (ownVertices + i) * n);
    streamAt += n * vertices;
  }
  // The type's record, its places counted from the body's own clusters, vertices and far body.
  const F = CONTINUUM_TYPE, rx = splat.rx, ry = splat.ry, area = splat.area ?? Math.PI * rx * ry;
  floats.set([...quant.low, span], typeAt + F.low);
  floats.set([...centre, radius], typeAt + F.sphere);
  words.set([0, clusters.count, ownVertices, S, V, 0, trianglesAt, stepsAt, far.farFirst], typeAt + F.clusterFirst);
  // The splat's triangle circumscribes its outline's ellipse (corners (0, 2) and (±√3, -1) of its radii, an area of
  // 3√3 rx ry); this shrinks it to the outline's own area.
  floats.set([rx, ry, ...splat.centre, rx > 0 && ry > 0 ? Math.sqrt(area / (3 * Math.sqrt(3) * rx * ry)) : CONTINUUM_SPLAT_AREA], typeAt + F.splatRx);
  words[typeAt + F.flags] = flags >>> 0;
  words.set(Uint32Array.from(material, (w) => w >>> 0), typeAt + F.material);
  return { words, low: quant.low, span, centre, radius };
}
// A body of pieces (js/building-fracture.js): a struck building's, each piece a part. It is drawn as clusters alone,
// every cluster riding its piece's flight, so it carries no far body, no chain and no splat.
export function continuumPiecesFar() {
  return {
    position: new Float32Array(0), normal: new Float32Array(0), index: new Uint32Array(0), order: [],
    chain: { steps: [], dieStep: new Int32Array(0), target: new Int32Array(0) }, steps: new Uint32Array(0), optics: new Uint32Array(0), stats: { inflateMax: 0 },
    farFirst: 0, splat: { rx: 0, ry: 0, centre: [0, 0, 0] },
  };
}
export function packContinuumPieces(packing, { welded, clusters }) {
  // Compute real vertical/radial bounds from the pieces' mesh so grounded fractured buildings keep their true shadowSpan.
  const P = welded.position, low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) {
    for (let k = 0; k < 3; k++) { low[k] = Math.min(low[k], P[i + k]); high[k] = Math.max(high[k], P[i + k]); }
  }
  const hasPts = Number.isFinite(low[0]);
  const splat = hasPts ? {
    rx: Math.max(0.5 * Math.hypot(high[0] - low[0], high[2] - low[2]), 0.1),
    ry: Math.max(0.5 * (high[1] - low[1]), 0.1),
    centre: [0.5 * (low[0] + high[0]), 0.5 * (low[1] + high[1]), 0.5 * (low[2] + high[2])],
  } : { rx: 0, ry: 0, centre: [0, 0, 0] };
  return packContinuumBody({ ...packing, flags: (packing.flags ?? 0) | CONTINUUM_TYPE_PIECES, splat }, { welded, clusters, far: continuumPiecesFar() });
}
// A body of pieces' finest level, made in the page the moment the pieces are cut: each piece's triangles in clusters
// of at most CONTINUUM_CLUSTER_TRIANGLES, ordered along the piece's longest side, every one a root of error 0. The
// worker's bake of its coarser levels replaces it when it lands.
export function continuumFinestClusters(welded) {
  const { position: P, index, part } = welded, T = index.length / 3, byPart = new Map();
  for (let t = 0; t < T; t++) {
    const p = part[index[t * 3]];
    if (!byPart.has(p)) byPart.set(p, []);
    byPart.get(p).push(t);
  }
  const records = [], order = [], indices = [], local = new Int32Array(welded.count).fill(-1);
  const centroid = (t, k) => (P[index[t * 3] * 3 + k] + P[index[t * 3 + 1] * 3 + k] + P[index[t * 3 + 2] * 3 + k]) / 3;
  for (const [p, list] of [...byPart].sort((a, b) => a[0] - b[0])) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const t of list) for (let k = 0; k < 3; k++) { const c = centroid(t, k); lo[k] = Math.min(lo[k], c); hi[k] = Math.max(hi[k], c); }
    const axis = [0, 1, 2].reduce((best, k) => (hi[k] - lo[k] > hi[best] - lo[best] ? k : best), 0);
    list.sort((a, b) => centroid(a, axis) - centroid(b, axis));
    for (let first = 0; first < list.length; first += CONTINUUM_CLUSTER_TRIANGLES) {
      const chunk = list.slice(first, first + CONTINUUM_CLUSTER_TRIANGLES), low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
      const at = indices.length;
      for (const t of chunk) for (let c = 0; c < 3; c++) {
        const v = index[t * 3 + c];
        for (let k = 0; k < 3; k++) { low[k] = Math.min(low[k], P[v * 3 + k]); high[k] = Math.max(high[k], P[v * 3 + k]); }
        if (local[v] < 0) { local[v] = order.length; order.push(v); }
        indices.push(local[v]);
      }
      const centre = low.map((v, k) => (v + high[k]) / 2);
      let radius = 0;
      for (let i = at; i < indices.length; i++) { const v = order[indices[i]]; radius = Math.max(radius, Math.hypot(P[v * 3] - centre[0], P[v * 3 + 1] - centre[1], P[v * 3 + 2] - centre[2])); }
      const sphere = [...centre, radius + 1e-3];
      records.push({ lod: sphere, parentLod: sphere, cull: sphere, error: 0, parentError: Infinity, first: at, triangles: chunk.length, level: 0, part: p });
    }
  }
  return { records, order, indices, count: records.length, levels: 1, roots: records.length, finestTriangles: T, rootError: 0 };
}
// The parts of a packed body, checked.
export function continuumBodyParts(words) {
  if (words[0] !== CONTINUUM_BODY_MAGIC || words[1] !== CONTINUUM_ATLAS_VERSION) throw Error('A continuum body of another format');
  const [clusters, vertices, indices, chain, sourceTriangles, streams, ownVertices, streamWords, groupWords] = words.subarray(2, 11), typeAt = CONTINUUM_BODY_HEAD, clustersAt = typeAt + CONTINUUM_TYPE_WORDS;
  const verticesAt = clustersAt + clusters * CONTINUUM_CLUSTER_WORDS, indicesAt = verticesAt + vertices * CONTINUUM_VERTEX_WORDS, chainAt = indicesAt + indices, streamsAt = chainAt + chain;
  if ((groupWords !== 0 && groupWords !== clusters) || streamsAt + streamWords + groupWords !== words.length) throw Error('A continuum body does not add up');
  return { clusters, vertices, indices, chain, sourceTriangles, streams, ownVertices, typeAt, clustersAt, verticesAt, indicesAt, chainAt, streamsAt, groupPartsAt: groupWords ? streamsAt + streamWords : 0 };
}
// An atlas of packed bodies, type i being bodies[i]: header, type records, every body's clusters, vertices and
// indices, every far body, then each stream any body carries; each body's places moved to where it now lies.
export function assembleContinuumAtlas(bodies) {
  const parts = bodies.map(continuumBodyParts), sum = (key) => parts.reduce((n, p) => n + p[key], 0), H = CONTINUUM_HEADER, F = CONTINUUM_TYPE;
  const typesAt = CONTINUUM_HEADER_WORDS, clustersAt = typesAt + bodies.length * CONTINUUM_TYPE_WORDS, totalClusters = sum('clusters');
  const verticesAt = clustersAt + totalClusters * CONTINUUM_CLUSTER_WORDS, totalVertices = sum('vertices'), indicesAt = verticesAt + totalVertices * CONTINUUM_VERTEX_WORDS;
  const totalIndices = sum('indices'), chainsAt = indicesAt + totalIndices, streamsAt = chainsAt + sum('chain');
  const mask = parts.reduce((m, p) => m | p.streams, 0), carried = CONTINUUM_STREAMS.filter((s) => mask & s.bit);
  // The group parts, a word a cluster, where any body carries them; a body without reads its clusters' own parts.
  const groupPartsAt = parts.some((p) => p.groupPartsAt) ? streamsAt + carried.reduce((n, s) => n + s.words * totalVertices, 0) : 0;
  const words = streamsAt + carried.reduce((n, s) => n + s.words * totalVertices, 0) + (groupPartsAt ? totalClusters : 0);
  const atlas = new Uint32Array(words);
  atlas.set([CONTINUUM_ATLAS_MAGIC, CONTINUUM_ATLAS_VERSION, bodies.length, typesAt, clustersAt, totalClusters, verticesAt, totalVertices, indicesAt, totalIndices, chainsAt, words, CONTINUUM_HOPS, CONTINUUM_CHUNK_TRIANGLES, CONTINUUM_CLUSTER_TRIANGLES, mask], 0);
  const streamAt = {};
  let at = streamsAt;
  for (const s of carried) { streamAt[s.name] = at; atlas[H[s.name]] = at; at += s.words * totalVertices; }
  if (groupPartsAt) { atlas[H.groupParts] = groupPartsAt; at += totalClusters; }
  let clusterAt = 0, vertexAt = 0, indexAt = 0, chainAt = chainsAt;
  bodies.forEach((body, id) => {
    const p = parts[id], typeAt = typesAt + id * CONTINUUM_TYPE_WORDS;
    atlas.set(body.subarray(p.typeAt, p.typeAt + CONTINUUM_TYPE_WORDS), typeAt);
    atlas[typeAt + F.clusterFirst] = clusterAt;
    atlas[typeAt + F.chainVertices] += vertexAt;
    atlas[typeAt + F.records] += chainAt;
    for (const field of [F.triangles, F.steps]) atlas[typeAt + field] += chainAt;
    const clusterWords = clustersAt + clusterAt * CONTINUUM_CLUSTER_WORDS;
    atlas.set(body.subarray(p.clustersAt, p.verticesAt), clusterWords);
    for (let k = 0; k < p.clusters; k++) atlas[clusterWords + k * CONTINUUM_CLUSTER_WORDS + 14] += indexAt;
    if (groupPartsAt) for (let k = 0; k < p.clusters; k++) {
      const own = atlas[clusterWords + k * CONTINUUM_CLUSTER_WORDS + 15] >>> 16;
      atlas[groupPartsAt + clusterAt + k] = p.groupPartsAt ? body[p.groupPartsAt + k] : continuumGroupPartsWord(own, own);
    }
    atlas.set(body.subarray(p.verticesAt, p.indicesAt), verticesAt + vertexAt * CONTINUUM_VERTEX_WORDS);
    for (let i = 0; i < p.indices; i++) atlas[indicesAt + indexAt + i] = body[p.indicesAt + i] + vertexAt;
    atlas.set(body.subarray(p.chainAt, p.streamsAt), chainAt);
    let from = p.streamsAt;
    for (const s of CONTINUUM_STREAMS) {
      if (!(p.streams & s.bit)) continue;
      atlas.set(body.subarray(from, from + s.words * p.vertices), streamAt[s.name] + vertexAt * s.words);
      from += s.words * p.vertices;
    }
    clusterAt += p.clusters; vertexAt += p.vertices; indexAt += p.indices; chainAt += p.chain;
  });
  if (chainAt !== streamsAt || at !== words) throw Error('The continuum atlas layout does not add up');
  return atlas;
}
// What a bake read of a body: its drawn triangles and their parts. A manifest keeps each type's digest of these, so a
// builder changed since the bake is caught. The corners are hashed quantised, not as their float bits: positions to
// 1/4096 m, normals and the material words to 1e-4, each a little-endian Int32. The builders' Math.pow, ** and the
// like differ in their last bits from one JS engine (and one Node) to the next, far below the atlas's own
// quantisation; the raw bits would call a body stale on one machine and current on the other.
export function continuumSourceBytes(type) {
  const F = type.vertices, n = F.length, parts = new Uint8Array(type.parts.buffer, type.parts.byteOffset, type.parts.byteLength);
  const out = new Uint8Array(n * 4 + parts.length), view = new DataView(out.buffer);
  for (let i = 0; i < n; i++) view.setInt32(i * 4, Math.round(F[i] * (i % 8 < 3 ? 4096 : 1e4)), true);
  out.set(parts, n * 4);
  return out;
}
// An atlas this cut can read, or an error: its magic, its version, and the hop limit and chunk size it was baked for.
export function checkContinuumAtlas(words, label = 'continuum') {
  const H = CONTINUUM_HEADER;
  if (words[H.magic] !== CONTINUUM_ATLAS_MAGIC) throw Error(`The ${label} atlas is not a continuum atlas`);
  if (words[H.version] !== CONTINUUM_ATLAS_VERSION) throw Error(`The ${label} atlas is of version ${words[H.version]}, not ${CONTINUUM_ATLAS_VERSION}: rebake it`);
  if (words[H.hops] !== CONTINUUM_HOPS || words[H.chunkTriangles] !== CONTINUUM_CHUNK_TRIANGLES || words[H.clusterTriangles] !== CONTINUUM_CLUSTER_TRIANGLES) throw Error(`The ${label} atlas was baked for another cut`);
  if (words[H.words] !== words.length) throw Error(`The ${label} atlas has the wrong size`);
  return words;
}
// Four atlas storage-buffer pages at most (plus records, lists, poses, draws = 8 storage buffers in select).
export const CONTINUUM_ATLAS_MAX_PAGES = 4;

// Exact preflight of a continuum atlas's GPU storage requirements (including optional runtime normal cones)
// against BOTH maxStorageBufferBindingSize and maxBufferSize, accounting for the power-of-two page floor
// and the 4-page cap used by continuumAtlasPaging / continuumAtlasPages.
export function continuumAtlasFitsDevice(device, { words = 0, bytes = 0, clusters = 0, needsCones = false } = {}) {
  const baseWords = words > 0 ? Math.ceil(words) : Math.ceil(bytes / 4);
  const coneWords = needsCones ? Math.max(0, clusters | 0) : 0;
  const totalWords = baseWords + coneWords;
  const totalBytes = totalWords * 4;
  const maxStorageBytes = device?.limits?.maxStorageBufferBindingSize ?? 2 ** 31;
  const maxBufferBytes = device?.limits?.maxBufferSize ?? 2 ** 31;
  const limitBytes = Math.min(maxStorageBytes, maxBufferBytes);
  const shift = limitBytes >= 4 ? Math.min(31, Math.floor(Math.log2(limitBytes / 4))) : 0;
  const pageWords = shift > 0 ? 2 ** shift : 0;
  const pageBytes = pageWords * 4;
  const maxAtlasBytes = pageBytes * CONTINUUM_ATLAS_MAX_PAGES;
  const pagesNeeded = pageWords > 0 ? Math.max(1, Math.ceil(totalWords / pageWords)) : Infinity;
  const fits = pageWords > 0 && pagesNeeded <= CONTINUUM_ATLAS_MAX_PAGES && pageBytes <= maxStorageBytes && pageBytes <= maxBufferBytes;
  const fmtMiB = (b) => `${(b / (1024 * 1024)).toFixed(1)} MiB`;
  const reason = fits
    ? null
    : `Atlas requires ${fmtMiB(totalBytes)} (${pagesNeeded} x ${fmtMiB(pageBytes)} pages; max ${CONTINUUM_ATLAS_MAX_PAGES} pages = ${fmtMiB(maxAtlasBytes)} for storage=${fmtMiB(maxStorageBytes)}, buffer=${fmtMiB(maxBufferBytes)})`;
  return { fits, totalWords, totalBytes, coneWords, pagesNeeded, pageWords, pageBytes, maxAtlasBytes, maxStorageBytes, maxBufferBytes, reason };
}

// Self-contained Blob Web Worker for off-thread atlas decompression, SHA-256 verification, structural validation,
// normal-cone synthesis, tight bounding-sphere computation, and metadata slicing so multi-hundred-MiB continuum
// upgrades never block the main thread.
let continuumPrepWorkerUrl = null;
function continuumPrepWorkerSource() {
  const H = CONTINUUM_HEADER;
  const T = CONTINUUM_TYPE;
  return `
const H = ${JSON.stringify(H)};
const T = ${JSON.stringify(T)};
const MAGIC = ${CONTINUUM_ATLAS_MAGIC};
const VERSION = ${CONTINUUM_ATLAS_VERSION};
const HOPS = ${CONTINUUM_HOPS};
const CHUNK_TRIS = ${CONTINUUM_CHUNK_TRIANGLES};
const CLUSTER_TRIS = ${CONTINUUM_CLUSTER_TRIANGLES};
const TYPE_WORDS = ${CONTINUUM_TYPE_WORDS};
const CLUSTER_WORDS = ${CONTINUUM_CLUSTER_WORDS};
const VERTEX_WORDS = ${CONTINUUM_VERTEX_WORDS};
const STEP_WORDS = ${CONTINUUM_STEP_WORDS};
const TYPE_PIECES = ${CONTINUUM_TYPE_PIECES};
const NON_RIGID = 1 | 4 | 8;
const HEADER_WORDS = ${CONTINUUM_HEADER_WORDS};

function checkAtlas(words, label) {
  if (words.length < HEADER_WORDS || words[H.magic] !== MAGIC || words[H.version] !== VERSION) throw Error('Invalid ' + label + ' continuum atlas: rebake it');
  if (words[H.hops] !== HOPS || words[H.chunkTriangles] !== CHUNK_TRIS || words[H.clusterTriangles] !== CLUSTER_TRIS) throw Error('The ' + label + ' atlas was baked for another cut');
  if (words[H.words] !== words.length) throw Error('The ' + label + ' atlas has the wrong size');
  return words;
}
function atlasTypes(words) {
  const n = words[H.typeCount], out = new Array(n);
  for (let t = 0; t < n; t++) {
    const at = words[H.typesAt] + t * TYPE_WORDS;
    const pieces = (words[at + T.flags] & TYPE_PIECES) !== 0;
    const heaviest = pieces ? 0 : words[words[at + T.steps] + words[at + T.farFirst] * STEP_WORDS];
    out[t] = { clusters: words[at + T.clusterCount], farChunks: Math.ceil(heaviest / CHUNK_TRIS) };
  }
  return out;
}
function buildCones(words) {
  const clusterCount = words[H.clusterCount];
  const cones = new Uint32Array(clusterCount);
  if (!clusterCount) return cones;
  const clustersAt = words[H.clustersAt], verticesAt = words[H.verticesAt], indicesAt = words[H.indicesAt];
  const tnx = new Float32Array(CLUSTER_TRIS), tny = new Float32Array(CLUSTER_TRIS), tnz = new Float32Array(CLUSTER_TRIS);
  for (let c = 0; c < clusterCount; c++) {
    const cb = clustersAt + c * CLUSTER_WORDS;
    const first = indicesAt + words[cb + 14];
    const tris = words[cb + 15] & 255;
    let sx = 0, sy = 0, sz = 0, valid = 0;
    for (let t = 0; t < tris; t++) {
      const i0 = first + t * 3;
      const v0 = verticesAt + words[i0] * VERTEX_WORDS;
      const v1 = verticesAt + words[i0 + 1] * VERTEX_WORDS;
      const v2 = verticesAt + words[i0 + 2] * VERTEX_WORDS;
      const w0 = words[v0], x0 = w0 & 65535, y0 = w0 >>> 16, z0 = words[v0 + 1] & 65535;
      const w1 = words[v1], x1 = w1 & 65535, y1 = w1 >>> 16, z1 = words[v1 + 1] & 65535;
      const w2 = words[v2], x2 = w2 & 65535, y2 = w2 >>> 16, z2 = words[v2 + 1] & 65535;
      const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
      const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
      const cx = e1y * e2z - e1z * e2y, cy = e1z * e2x - e1x * e2z, cz = e1x * e2y - e1y * e2x;
      const len = Math.hypot(cx, cy, cz);
      if (len > 1e-6) {
        const inv = 1 / len;
        tnx[valid] = cx * inv; tny[valid] = cy * inv; tnz[valid] = cz * inv;
        sx += tnx[valid]; sy += tny[valid]; sz += tnz[valid];
        valid++;
      }
    }
    const alen = Math.hypot(sx, sy, sz);
    if (!valid || alen < 1e-5) { cones[c] = 0x7f007f00; continue; }
    const ax = sx / alen, ay = sy / alen, az = sz / alen;
    let minDot = 1;
    for (let k = 0; k < valid; k++) {
      const d = ax * tnx[k] + ay * tny[k] + az * tnz[k];
      if (d < minDot) minDot = d;
    }
    if (minDot <= 0.15) { cones[c] = 0x7f007f00; continue; }
    const sinHalf = Math.min(1, Math.sqrt(Math.max(0, 1 - minDot * minDot)) + 0.04);
    const enc = (v) => (Math.max(-127, Math.min(127, Math.round(v * 127))) & 255);
    cones[c] = (enc(ax) | (enc(ay) << 8) | (enc(az) << 16) | (enc(sinHalf) << 24)) >>> 0;
  }
  return cones;
}
function tightSpheres(words, clipBelowY) {
  const typeCount = words[H.typeCount];
  const ts = new Float32Array(typeCount * 4), ag = new Float32Array(typeCount * 4);
  if (!typeCount) return { tightSpheres: ts, aboveGroundSpheres: ag };
  const typesAt = words[H.typesAt], clustersAt = words[H.clustersAt], verticesAt = words[H.verticesAt], indicesAt = words[H.indicesAt];
  const f32 = new Float32Array(words.buffer, words.byteOffset, words.length);
  for (let ty = 0; ty < typeCount; ty++) {
    const tb = typesAt + ty * TYPE_WORDS;
    const rawX = f32[tb + T.sphere], rawY = f32[tb + T.sphere + 1], rawZ = f32[tb + T.sphere + 2], rawR = f32[tb + T.sphere + 3];
    const lx = f32[tb + T.low], ly = f32[tb + T.low + 1], lz = f32[tb + T.low + 2], span = f32[tb + T.span];
    const first = words[tb + T.clusterFirst], cnt = words[tb + T.clusterCount];
    if (!(span > 0) || !cnt || verticesAt >= words.length) {
      ts.set([rawX, rawY, rawZ, rawR], ty * 4); ag.set([rawX, rawY, rawZ, rawR], ty * 4); continue;
    }
    const q = span / 65535;
    const needClip = clipBelowY != null && ly < clipBelowY;
    const clipQ = needClip ? Math.ceil((clipBelowY - ly) / q) : 0;
    let minX = 65536, minY = 65536, minZ = 65536, maxX = -1, maxY = -1, maxZ = -1;
    let aMinX = 65536, aMinY = 65536, aMinZ = 65536, aMaxX = -1, aMaxY = -1, aMaxZ = -1;
    for (let i = 0; i < cnt; i++) {
      const cb = clustersAt + (first + i) * CLUSTER_WORDS;
      const pk = words[cb + 15];
      if (((pk >>> 8) & 255) !== 0) continue;
      const tris = pk & 255, iFirst = indicesAt + words[cb + 14], step = tris > 64 ? 3 : 1;
      for (let t = 0; t < tris; t += step) {
        const i0 = iFirst + t * 3;
        for (let c = 0; c < 3; c++) {
          const va = verticesAt + words[i0 + c] * VERTEX_WORDS;
          const w0 = words[va], qx = w0 & 65535, qy = w0 >>> 16, qz = words[va + 1] & 65535;
          if (qx < minX) minX = qx; if (qx > maxX) maxX = qx;
          if (qy < minY) minY = qy; if (qy > maxY) maxY = qy;
          if (qz < minZ) minZ = qz; if (qz > maxZ) maxZ = qz;
          if (needClip && qy >= clipQ) {
            if (qx < aMinX) aMinX = qx; if (qx > aMaxX) aMaxX = qx;
            if (qy < aMinY) aMinY = qy; if (qy > aMaxY) aMaxY = qy;
            if (qz < aMinZ) aMinZ = qz; if (qz > aMaxZ) aMaxZ = qz;
          }
        }
      }
    }
    if (maxX < 0) { ts.set([rawX, rawY, rawZ, rawR], ty * 4); ag.set([rawX, rawY, rawZ, rawR], ty * 4); continue; }
    const cx = lx + 0.5 * (minX + maxX) * q, cy = ly + 0.5 * (minY + maxY) * q, cz = lz + 0.5 * (minZ + maxZ) * q;
    const r = Math.min(rawR, Math.max(0.5 * q * Math.hypot(maxX - minX, maxY - minY, maxZ - minZ), 1e-3));
    ts[ty * 4] = cx; ts[ty * 4 + 1] = cy; ts[ty * 4 + 2] = cz; ts[ty * 4 + 3] = r;
    const maxWorldY = ly + maxY * q;
    if (needClip && aMaxX >= 0 && maxWorldY >= 2.0) {
      const acx = lx + 0.5 * (aMinX + aMaxX) * q, acy = ly + 0.5 * (aMinY + aMaxY) * q, acz = lz + 0.5 * (aMinZ + aMaxZ) * q;
      const ar = Math.min(rawR, Math.max(0.5 * q * Math.hypot(aMaxX - aMinX, aMaxY - aMinY, aMaxZ - aMinZ), 1e-3));
      ag[ty * 4] = acx; ag[ty * 4 + 1] = acy; ag[ty * 4 + 2] = acz; ag[ty * 4 + 3] = ar;
    } else {
      ag[ty * 4] = cx; ag[ty * 4 + 1] = cy; ag[ty * 4 + 2] = cz; ag[ty * 4 + 3] = r;
    }
  }
  return { tightSpheres: ts, aboveGroundSpheres: ag };
}
self.onmessage = async (ev) => {
  const { id, buffer, compressed, expectedBytes, expectedSha256, verifySha256, label, clipBelowY, skipCheck } = ev.data;
  try {
    const t0 = performance.now();
    let bytes;
    if (compressed) {
      const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
      const reader = stream.getReader();
      bytes = new Uint8Array(expectedBytes);
      let offset = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (offset + value.byteLength > expectedBytes) {
            await reader.cancel();
            throw Error('The ' + label + ' continuum atlas has the wrong size');
          }
          bytes.set(value, offset);
          offset += value.byteLength;
        }
      } finally {
        reader.releaseLock();
      }
      if (offset !== expectedBytes) throw Error('The ' + label + ' continuum atlas has the wrong size');
    } else {
      bytes = new Uint8Array(buffer);
      if (expectedBytes && bytes.byteLength !== expectedBytes) throw Error('The ' + label + ' continuum atlas has the wrong size');
    }
    const tUnpack = performance.now();
    if (verifySha256 && expectedSha256) {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      let hex = '';
      for (let i = 0; i < digest.length; i++) hex += digest[i].toString(16).padStart(2, '0');
      if (hex !== expectedSha256) throw Error('The ' + label + ' continuum atlas failed verification');
    }
    const tHash = performance.now();
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    if (!skipCheck) checkAtlas(words, label);
    const needCones = words[H.cones] === 0 && words[H.clusterCount] > 0 && (words[H.streams] & NON_RIGID) === 0;
    const cones = needCones ? buildCones(words) : null;
    const conesAt = cones ? words.length : words[H.cones];
    const totalWords = cones ? words.length + cones.length : words.length;
    const { tightSpheres: ts, aboveGroundSpheres: ag } = tightSpheres(words, clipBelowY);
    const types = atlasTypes(words);
    const cut = words[H.verticesAt];
    const metaWords = (cut > 0 && words.length > cut) ? words.slice(0, cut) : words.slice();
    const tDone = performance.now();
    const transfer = [words.buffer, metaWords.buffer, ts.buffer, ag.buffer];
    if (cones) transfer.push(cones.buffer);
    self.postMessage({
      id, ok: true, wordsBuffer: words.buffer, conesBuffer: cones ? cones.buffer : null, metaBuffer: metaWords.buffer,
      tightBuffer: ts.buffer, aboveGroundBuffer: ag.buffer, types, conesAt, totalWords,
      timings: { unpackMs: +(tUnpack - t0).toFixed(2), hashMs: +(tHash - tUnpack).toFixed(2), boundsMs: +(tDone - tHash).toFixed(2), totalMs: +(tDone - t0).toFixed(2), offThread: true },
    }, transfer);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
`;
}

export async function prepareContinuumAtlasAsync({
  buffer, compressed = false, expectedBytes = 0, expectedSha256 = null, verifySha256 = false, label = 'continuum', clipBelowY = -2.2, skipCheck = false, signal = null,
}) {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const canWorker = typeof Worker === 'function' && typeof Blob === 'function' && typeof URL?.createObjectURL === 'function';
  if (canWorker && buffer instanceof ArrayBuffer) {
    if (!continuumPrepWorkerUrl) {
      continuumPrepWorkerUrl = URL.createObjectURL(new Blob([continuumPrepWorkerSource()], { type: 'text/javascript' }));
    }
    return new Promise((resolve, reject) => {
      const worker = new Worker(continuumPrepWorkerUrl);
      const onAbort = () => {
        worker.terminate();
        reject(new DOMException('Aborted', 'AbortError'));
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      const finish = (fn, val) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        worker.terminate();
        fn(val);
      };
      worker.onmessage = (ev) => {
        const d = ev.data;
        if (!d?.ok) return finish(reject, Error(d?.error || `Failed to prepare ${label} continuum atlas`));
        finish(resolve, {
          words: new Uint32Array(d.wordsBuffer),
          cones: d.conesBuffer ? new Uint32Array(d.conesBuffer) : null,
          metaWords: new Uint32Array(d.metaBuffer),
          tightSpheres: new Float32Array(d.tightBuffer),
          aboveGroundSpheres: new Float32Array(d.aboveGroundBuffer),
          types: d.types,
          conesAt: d.conesAt,
          totalWords: d.totalWords,
          timings: d.timings,
        });
      };
      worker.onerror = (err) => finish(reject, Error(err?.message || `Worker failed preparing ${label} continuum atlas`));
      worker.postMessage({ id: 1, buffer, compressed, expectedBytes, expectedSha256, verifySha256, label, clipBelowY, skipCheck }, [buffer]);
    });
  }
  const t0 = performance.now();
  let bytes;
  if (compressed) {
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    if (expectedBytes && bytes.byteLength !== expectedBytes) throw Error(`The ${label} continuum atlas has the wrong size`);
  } else {
    bytes = new Uint8Array(buffer);
    if (expectedBytes && bytes.byteLength !== expectedBytes) throw Error(`The ${label} continuum atlas has the wrong size`);
  }
  const tUnpack = performance.now();
  if (verifySha256 && expectedSha256) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(digest, (v) => v.toString(16).padStart(2, '0')).join('') !== expectedSha256) throw Error(`The ${label} continuum atlas failed verification`);
  }
  const tHash = performance.now();
  const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  if (!skipCheck) checkContinuumAtlas(words, label);
  const needCones = continuumAtlasNeedsCones(words);
  const cones = needCones ? buildContinuumClusterCones(words) : null;
  const conesAt = cones ? words.length : words[CONTINUUM_HEADER.cones];
  const totalWords = cones ? words.length + cones.length : words.length;
  const { tightSpheres, aboveGroundSpheres } = computeContinuumTightSpherePair(words, clipBelowY);
  const types = continuumAtlasTypes(words);
  const metaWords = continuumAtlasMetaWords(words);
  const tDone = performance.now();
  return {
    words, cones, metaWords, tightSpheres, aboveGroundSpheres, types, conesAt, totalWords,
    timings: { unpackMs: +(tUnpack - t0).toFixed(2), hashMs: +(tHash - tUnpack).toFixed(2), boundsMs: +(tDone - tHash).toFixed(2), totalMs: +(tDone - t0).toFixed(2), offThread: false },
  };
}

// A family's baked atlas, fetched, unpacked, checked against its manifest's receipt and checked as an atlas. `assets`
// names its 'manifest.json' and 'atlas.bin.gz'; `validate` checks its manifest. Resolves to { manifest, words }.
// Streams decompressed bytes directly into a single exact-sized Uint8Array so large atlases never double-buffer on CPU.
// Files that came and were not the pack (a manifest that does not read, an atlas that does not unpack, is of the wrong
// size or fails its SHA-256) are dropped from the persistent cache, which takes a stored file on its length alone
// (js/asset-cache.js), and both are fetched once more from the network before the fault is thrown.
export async function loadContinuumAtlas({ assets, validate, label, fetchAsset = fetch, verifySha256 = true, prepareOffThread = false, clipBelowY = -2.2, signal = null }) {
  const manifestPath = assets['manifest.json'], atlasPath = assets['atlas.bin.gz'];
  // Faults of the fetching itself (no network, a refusal): nothing was read, so nothing stored is to blame.
  const unfetched = new WeakSet();
  const get = async (path, init) => {
    try {
      const opts = signal ? { ...(init || {}), signal } : init;
      const response = await (opts ? fetchAsset(path, opts) : fetchAsset(path));
      if (!response.ok) throw Error(`The ${label} continuum is unavailable (${response.status}): ${path}`);
      return response;
    } catch (fault) {
      if (fault && typeof fault === 'object') unfetched.add(fault);
      throw fault;
    }
  };
  const verifyParam = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('verifyAssets') : null;
  const wantVerify = verifyParam === '0' ? false : verifyParam === '1' ? true : Boolean(verifySha256);
  const storedCache = fetchAsset === fetch ? globalThis.__WATERWORLD_ASSET_CACHE__ : null;
  const unpack = async (atlasRes, manifest, init) => {
    const expectedBytes = manifest.atlas.bytes;
    const isRawResponse = atlasRes.headers?.get?.('X-Waterworld-Raw') === '1';
    const trustedRaw = isRawResponse && atlasRes.headers?.get?.('X-Waterworld-Verified') === '1' && verifyParam !== '1';
    const cacheHeader = atlasRes.headers?.get?.('X-Waterworld-Cache') || '';
    const alreadyVerifiedHit = !init && verifyParam !== '1' && cacheHeader.endsWith('-hit') && Boolean(storedCache?.isVerified?.(atlasPath, manifest.atlas.sha256));
    const mustVerify = wantVerify && !trustedRaw && !alreadyVerifiedHit;
    if (prepareOffThread && typeof Worker === 'function') {
      const tFetch0 = performance.now();
      const rawOrGz = await atlasRes.arrayBuffer();
      const fetchReadMs = +(performance.now() - tFetch0).toFixed(2);
      const prepared = await prepareContinuumAtlasAsync({
        buffer: rawOrGz,
        compressed: !isRawResponse,
        expectedBytes,
        expectedSha256: manifest.atlas.sha256,
        verifySha256: mustVerify,
        label,
        clipBelowY,
        signal,
      });
      if (mustVerify) storedCache?.markVerified?.(atlasPath, manifest.atlas.sha256);
      const shouldPersist = !isRawResponse && (mustVerify || alreadyVerifiedHit) && typeof storedCache?.writeRaw === 'function';
      const persistRaw = shouldPersist
        ? (wordsRef) => {
          const b = new Uint8Array(wordsRef.buffer, wordsRef.byteOffset, wordsRef.byteLength);
          storedCache.writeRaw(atlasPath, manifest.atlas.sha256, b).catch(() => {});
        }
        : null;
      return { prepared, fetchReadMs, persistRaw };
    }
    let bytes;
    if (isRawResponse) {
      bytes = new Uint8Array(await atlasRes.arrayBuffer());
      if (bytes.byteLength !== expectedBytes) throw Error(`The ${label} continuum atlas has the wrong size`);
    } else {
      const stream = atlasRes.body?.pipeThrough ? atlasRes.body.pipeThrough(new DecompressionStream('gzip')) : null;
      if (stream?.getReader) {
        bytes = new Uint8Array(expectedBytes);
        const reader = stream.getReader();
        let offset = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (offset + value.byteLength > expectedBytes) {
              await reader.cancel();
              throw Error(`The ${label} continuum atlas has the wrong size`);
            }
            bytes.set(value, offset);
            offset += value.byteLength;
          }
        } finally {
          reader.releaseLock();
        }
        if (offset !== expectedBytes) throw Error(`The ${label} continuum atlas has the wrong size`);
      } else {
        const bytesBuf = await new Response(atlasRes.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
        bytes = new Uint8Array(bytesBuf);
        if (bytes.byteLength !== expectedBytes) throw Error(`The ${label} continuum atlas has the wrong size`);
      }
    }
    if (mustVerify) {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      if (Array.from(digest, (v) => v.toString(16).padStart(2, '0')).join('') !== manifest.atlas.sha256) throw Error(`The ${label} continuum atlas failed verification`);
      storedCache?.markVerified?.(atlasPath, manifest.atlas.sha256);
    }
    if (!isRawResponse && (mustVerify || alreadyVerifiedHit) && typeof storedCache?.writeRaw === 'function') {
      storedCache.writeRaw(atlasPath, manifest.atlas.sha256, bytes).catch(() => {});
    }
    return { bytes };
  };
  // One reading of the pack. On a warm desktop OPFS raw hit we skip both fetching and gunzipping the .gz entirely;
  // otherwise the first attempt fetches manifest and compressed atlas concurrently to save a round-trip.
  const read = async (init) => {
    const tryFastRaw = Boolean(!init && verifyParam !== '1' && storedCache?.hasFastRaw?.(atlasPath));
    const atlasAsked = (init || tryFastRaw) ? null : get(atlasPath);
    atlasAsked?.catch(() => {});
    let manifest;
    try {
      manifest = validate(await (await get(manifestPath, init)).json());
    } catch (fault) {
      atlasAsked?.then((response) => response.body?.cancel()).catch(() => {});
      throw fault;
    }
    if (tryFastRaw) {
      const tRaw0 = performance.now();
      const rawBytes = await storedCache.readRaw(atlasPath, manifest.atlas.sha256, manifest.atlas.bytes);
      if (rawBytes) {
        if (prepareOffThread && typeof Worker === 'function' && rawBytes.byteOffset === 0 && rawBytes.byteLength === rawBytes.buffer.byteLength) {
          const fetchReadMs = +(performance.now() - tRaw0).toFixed(2);
          const prepared = await prepareContinuumAtlasAsync({
            buffer: rawBytes.buffer,
            compressed: false,
            expectedBytes: manifest.atlas.bytes,
            verifySha256: false,
            label,
            clipBelowY,
            signal,
          });
          return { manifest, prepared, fetchReadMs, persistRaw: null };
        }
        return { manifest, bytes: rawBytes };
      }
    }
    const unpacked = await unpack(await (atlasAsked ?? get(atlasPath, init)), manifest, init);
    return { manifest, ...unpacked };
  };
  const evictStored = async () => {
    const stored = globalThis.__WATERWORLD_ASSET_CACHE__;
    if (typeof stored?.evict !== 'function') return;
    await Promise.allSettled([stored.evict(manifestPath), stored.evict(atlasPath)]);
  };
  let pack;
  try {
    pack = await read();
  } catch (fault) {
    if (fault?.name === 'AbortError' || signal?.aborted || unfetched.has(fault)) throw fault;
    await evictStored();
    try {
      pack = await read({ cache: 'reload' });
    } catch (again) {
      // Where the network's own copy was read and is wrong too, it is not left stored either. The fault thrown is
      // the first one, of the files as they first came.
      if (again?.name !== 'AbortError' && !unfetched.has(again)) await evictStored();
      throw fault;
    }
  }
  if (pack.prepared) {
    return {
      manifest: pack.manifest,
      words: pack.prepared.words,
      prepared: pack.prepared,
      fetchReadMs: pack.fetchReadMs ?? 0,
      persistRaw: pack.persistRaw ?? null,
    };
  }
  return { manifest: pack.manifest, words: checkContinuumAtlas(new Uint32Array(pack.bytes.buffer, pack.bytes.byteOffset, pack.bytes.byteLength / 4), label) };
}
// Compact CPU metadata prefix of an atlas (header + type table + cluster table, typically <2% of atlas size),
// sufficient for card-bake cluster cuts, type material reads, and GPU page counts after raw vertices are uploaded.
export function continuumAtlasMetaWords(words) {
  const cut = words[CONTINUUM_HEADER.verticesAt];
  if (!(cut > 0) || words.length <= cut) return words;
  return words.slice(0, cut);
}
// What each type of an atlas can enter in the lists at most: all its clusters, and its far body at the heaviest step
// it is drawn at, in chunks.
export function continuumAtlasTypes(words) {
  const H = CONTINUUM_HEADER, T = CONTINUUM_TYPE;
  return Array.from({ length: words[H.typeCount] }, (_, t) => {
    const at = words[H.typesAt] + t * CONTINUUM_TYPE_WORDS, pieces = (words[at + T.flags] & CONTINUUM_TYPE_PIECES) !== 0;
    const heaviest = pieces ? 0 : words[words[at + T.steps] + words[at + T.farFirst] * CONTINUUM_STEP_WORDS];
    return { clusters: words[at + T.clusterCount], farChunks: Math.ceil(heaviest / CONTINUUM_CHUNK_TRIANGLES) };
  });
}
// Streams whose presence implies a non-RIGID posed kind (skin=1, rider=4, wind=8): continuumSelect only reads
// per-cluster normal cones for RIGID single-sided meshes, so posed atlases skip CPU cone synthesis on upload.
const CONTINUUM_NON_RIGID_STREAMS = 1 | 4 | 8;
export function continuumAtlasNeedsCones(words) {
  const H = CONTINUUM_HEADER;
  return words[H.cones] === 0 && words[H.clusterCount] > 0 && (words[H.streams] & CONTINUUM_NON_RIGID_STREAMS) === 0;
}
// Total words an atlas occupies on the GPU once its per-cluster normal cone table is appended (1 u32/cluster when
// absent on disk and needed for RIGID backface culling), so continuumAtlasPages and uploadContinuumAtlas agree.
export function continuumAtlasTotalWords(words) {
  const H = CONTINUUM_HEADER;
  return (words[H.words] || words.length) + (continuumAtlasNeedsCones(words) ? words[H.clusterCount] : 0);
}
// Builds one pack4x8snorm-compatible u32 normal cone [nx, ny, nz, sinHalfAngle] per cluster directly from the atlas's
// quantized vertices and triangle indices. Full-sphere clusters encode (0, 1, 0, 1.0) -> 0x7f007f00 to disable culling.
export function buildContinuumClusterCones(words) {
  const H = CONTINUUM_HEADER;
  const clusterCount = words[H.clusterCount];
  const cones = new Uint32Array(clusterCount);
  if (!clusterCount) return cones;
  const clustersAt = words[H.clustersAt], verticesAt = words[H.verticesAt], indicesAt = words[H.indicesAt];
  const tnx = new Float32Array(CONTINUUM_CLUSTER_TRIANGLES);
  const tny = new Float32Array(CONTINUUM_CLUSTER_TRIANGLES);
  const tnz = new Float32Array(CONTINUUM_CLUSTER_TRIANGLES);
  for (let c = 0; c < clusterCount; c++) {
    const cb = clustersAt + c * CONTINUUM_CLUSTER_WORDS;
    const first = indicesAt + words[cb + 14];
    const tris = words[cb + 15] & 255;
    let sx = 0, sy = 0, sz = 0, valid = 0;
    for (let t = 0; t < tris; t++) {
      const i0 = first + t * 3;
      const v0 = verticesAt + words[i0] * CONTINUUM_VERTEX_WORDS;
      const v1 = verticesAt + words[i0 + 1] * CONTINUUM_VERTEX_WORDS;
      const v2 = verticesAt + words[i0 + 2] * CONTINUUM_VERTEX_WORDS;
      const w0 = words[v0], x0 = w0 & 65535, y0 = w0 >>> 16, z0 = words[v0 + 1] & 65535;
      const w1 = words[v1], x1 = w1 & 65535, y1 = w1 >>> 16, z1 = words[v1 + 1] & 65535;
      const w2 = words[v2], x2 = w2 & 65535, y2 = w2 >>> 16, z2 = words[v2 + 1] & 65535;
      const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
      const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      const len = Math.sqrt(cx * cx + cy * cy + cz * cz);
      if (len > 1e-6) {
        sx += cx; sy += cy; sz += cz;
        const inv = 1 / len;
        tnx[valid] = cx * inv; tny[valid] = cy * inv; tnz[valid] = cz * inv;
        valid++;
      }
    }
    const sumLen = Math.sqrt(sx * sx + sy * sy + sz * sz);
    if (valid === 0 || sumLen < 1e-6) {
      cones[c] = 0x7f007f00;
      continue;
    }
    const invSum = 1 / sumLen;
    const ax = sx * invSum, ay = sy * invSum, az = sz * invSum;
    let minDot = 1.0;
    for (let m = 0; m < valid; m++) {
      const d = tnx[m] * ax + tny[m] * ay + tnz[m] * az;
      if (d < minDot) minDot = d;
    }
    const sh = minDot <= 0 ? 1.0 : Math.min(1.0, Math.sqrt(Math.max(0, 1 - minDot * minDot)));
    if (sh >= 0.99) { cones[c] = 0x7f007f00; continue; }
    const bx = Math.max(-127, Math.min(127, Math.round(ax * 127))) & 0xff;
    const by = Math.max(-127, Math.min(127, Math.round(ay * 127))) & 0xff;
    const bz = Math.max(-127, Math.min(127, Math.round(az * 127))) & 0xff;
    const bw = Math.min(127, Math.ceil(sh * 127)) & 0xff;
    cones[c] = (bx | (by << 8) | (bz << 16) | (bw << 24)) >>> 0;
  }
  return cones;
}
function mortonPart1By2(n) {
  let x = n & 0x3ff;
  x = (x | (x << 16)) & 0x030000ff;
  x = (x | (x << 8)) & 0x0300f00f;
  x = (x | (x << 4)) & 0x030c30c3;
  x = (x | (x << 2)) & 0x09249249;
  return x >>> 0;
}
function reverseBits32(v) {
  let x = v >>> 0;
  x = ((x >>> 1) & 0x55555555) | ((x & 0x55555555) << 1);
  x = ((x >>> 2) & 0x33333333) | ((x & 0x33333333) << 2);
  x = ((x >>> 4) & 0x0f0f0f0f) | ((x & 0x0f0f0f0f) << 4);
  x = ((x >>> 8) & 0x00ff00ff) | ((x & 0x00ff00ff) << 8);
  return (((x >>> 16) | (x << 16)) >>> 0);
}
// Computes exact tight bounding spheres [cx, cy, cz, r] per type from Level-0 vertices (and optional above-ground
// spheres clipping buried underground footings below `clipBelowY` metres) in a single quantized-integer pass before
// raw CPU vertex arrays are released.
export function computeContinuumTightSpherePair(words, clipBelowY = -2.2) {
  const H = CONTINUUM_HEADER, T = CONTINUUM_TYPE;
  const typeCount = words[H.typeCount];
  const tightSpheres = new Float32Array(typeCount * 4);
  const aboveGroundSpheres = new Float32Array(typeCount * 4);
  if (!typeCount) return { tightSpheres, aboveGroundSpheres };
  const typesAt = words[H.typesAt], clustersAt = words[H.clustersAt];
  const verticesAt = words[H.verticesAt], indicesAt = words[H.indicesAt];
  const f32 = new Float32Array(words.buffer, words.byteOffset, words.length);
  for (let ty = 0; ty < typeCount; ty++) {
    const tb = typesAt + ty * CONTINUUM_TYPE_WORDS;
    const rawX = f32[tb + T.sphere], rawY = f32[tb + T.sphere + 1], rawZ = f32[tb + T.sphere + 2], rawR = f32[tb + T.sphere + 3];
    const lx = f32[tb + T.low], ly = f32[tb + T.low + 1], lz = f32[tb + T.low + 2];
    const span = f32[tb + T.span];
    const first = words[tb + T.clusterFirst], cnt = words[tb + T.clusterCount];
    if (!(span > 0) || !cnt || verticesAt >= words.length) {
      tightSpheres.set([rawX, rawY, rawZ, rawR], ty * 4);
      aboveGroundSpheres.set([rawX, rawY, rawZ, rawR], ty * 4);
      continue;
    }
    const q = span / 65535;
    const needClip = clipBelowY != null && ly < clipBelowY;
    const clipQ = needClip ? Math.ceil((clipBelowY - ly) / q) : 0;
    let minX = 65536, minY = 65536, minZ = 65536, maxX = -1, maxY = -1, maxZ = -1;
    let aMinX = 65536, aMinY = 65536, aMinZ = 65536, aMaxX = -1, aMaxY = -1, aMaxZ = -1;
    if (needClip) {
      for (let i = 0; i < cnt; i++) {
        const cb = clustersAt + (first + i) * CONTINUUM_CLUSTER_WORDS;
        const pk = words[cb + 15];
        if (((pk >>> 8) & 255) !== 0) continue;
        const tris = pk & 255;
        const iFirst = indicesAt + words[cb + 14];
        const step = tris > 64 ? 3 : 1;
        for (let t = 0; t < tris; t += step) {
          const i0 = iFirst + t * 3;
          for (let c = 0; c < 3; c++) {
            const va = verticesAt + words[i0 + c] * CONTINUUM_VERTEX_WORDS;
            const w0 = words[va], qx = w0 & 65535, qy = w0 >>> 16, qz = words[va + 1] & 65535;
            if (qx < minX) minX = qx; if (qx > maxX) maxX = qx;
            if (qy < minY) minY = qy; if (qy > maxY) maxY = qy;
            if (qz < minZ) minZ = qz; if (qz > maxZ) maxZ = qz;
            if (qy >= clipQ) {
              if (qx < aMinX) aMinX = qx; if (qx > aMaxX) aMaxX = qx;
              if (qy < aMinY) aMinY = qy; if (qy > aMaxY) aMaxY = qy;
              if (qz < aMinZ) aMinZ = qz; if (qz > aMaxZ) aMaxZ = qz;
            }
          }
        }
      }
    } else {
      for (let i = 0; i < cnt; i++) {
        const cb = clustersAt + (first + i) * CONTINUUM_CLUSTER_WORDS;
        const pk = words[cb + 15];
        if (((pk >>> 8) & 255) !== 0) continue;
        const tris = pk & 255;
        const iFirst = indicesAt + words[cb + 14];
        const step = tris > 64 ? 3 : 1;
        for (let t = 0; t < tris; t += step) {
          const i0 = iFirst + t * 3;
          for (let c = 0; c < 3; c++) {
            const va = verticesAt + words[i0 + c] * CONTINUUM_VERTEX_WORDS;
            const w0 = words[va], qx = w0 & 65535, qy = w0 >>> 16, qz = words[va + 1] & 65535;
            if (qx < minX) minX = qx; if (qx > maxX) maxX = qx;
            if (qy < minY) minY = qy; if (qy > maxY) maxY = qy;
            if (qz < minZ) minZ = qz; if (qz > maxZ) maxZ = qz;
          }
        }
      }
    }
    if (maxX < 0) {
      tightSpheres.set([rawX, rawY, rawZ, rawR], ty * 4);
      aboveGroundSpheres.set([rawX, rawY, rawZ, rawR], ty * 4);
      continue;
    }
    const cx = lx + 0.5 * (minX + maxX) * q;
    const cy = ly + 0.5 * (minY + maxY) * q;
    const cz = lz + 0.5 * (minZ + maxZ) * q;
    const r = Math.min(rawR, Math.max(0.5 * q * Math.hypot(maxX - minX, maxY - minY, maxZ - minZ), 1e-3));
    tightSpheres[ty * 4] = cx; tightSpheres[ty * 4 + 1] = cy; tightSpheres[ty * 4 + 2] = cz; tightSpheres[ty * 4 + 3] = r;
    // Only clip buried footings on upright structures standing above y=0 (maxWorldY >= 2.0 m); descending structures
    // whose origin sits at deck height (bridges, bridge ramps, piers, quays) keep their full vertical sphere so cards
    // never chop off lower ramps or timber piles.
    const maxWorldY = ly + maxY * q;
    if (needClip && aMaxX >= 0 && maxWorldY >= 2.0) {
      const acx = lx + 0.5 * (aMinX + aMaxX) * q;
      const acy = ly + 0.5 * (aMinY + aMaxY) * q;
      const acz = lz + 0.5 * (aMinZ + aMaxZ) * q;
      const ar = Math.min(rawR, Math.max(0.5 * q * Math.hypot(aMaxX - aMinX, aMaxY - aMinY, aMaxZ - aMinZ), 1e-3));
      aboveGroundSpheres[ty * 4] = acx; aboveGroundSpheres[ty * 4 + 1] = acy; aboveGroundSpheres[ty * 4 + 2] = acz; aboveGroundSpheres[ty * 4 + 3] = ar;
    } else {
      aboveGroundSpheres[ty * 4] = cx; aboveGroundSpheres[ty * 4 + 1] = cy; aboveGroundSpheres[ty * 4 + 2] = cz; aboveGroundSpheres[ty * 4 + 3] = r;
    }
  }
  return { tightSpheres, aboveGroundSpheres };
}
export function computeContinuumTightSpheres(words, { clipBelowY = null } = {}) {
  const { tightSpheres, aboveGroundSpheres } = computeContinuumTightSpherePair(words, clipBelowY);
  return clipBelowY != null ? aboveGroundSpheres : tightSpheres;
}
// A card grid: every type's square (`size` metres a side on x and z, from the type's origin) cut into cells at each of
// `levels` ({ cells: cells a side, level: the hierarchy level whose clusters are drawn into its cards }, the finest
// first), each cell a card of the clusters of that level whose own sphere's centre stands in it, so the cards of a
// level between them hold every cluster of it once. A card's frame is the box of the vertices it holds, measured here
// from the atlas before its vertices leave the CPU, and the sway weight of its top: the slope of its vertices' wind
// weights over their heights (0 where the atlas carries no wind stream), which bends its picture as its sward bends.
// Returns { levels, perType (cards a type), offsets (each level's first card of a type), cellError (each level's
// widest cell texel at `texels` a card's side, in metres: what a card of it can be in error), frames (Float32Array,
// CONTINUUM_CARD_FRAME_WORDS a card, a type's cards together), clusters (each card's cluster indices) }.
export function computeContinuumCardGrid(words, { size, levels, texels = 64, pad = 1.03 }) {
  if (!(size > 0) || !levels?.length || levels.length > CONTINUUM_CARD_LEVELS) throw Error(`A card grid needs a square and 1 to ${CONTINUUM_CARD_LEVELS} levels`);
  const H = CONTINUUM_HEADER, T = CONTINUUM_TYPE;
  const typeCount = words[H.typeCount], typesAt = words[H.typesAt], clustersAt = words[H.clustersAt], verticesAt = words[H.verticesAt], indicesAt = words[H.indicesAt];
  const f32 = new Float32Array(words.buffer, words.byteOffset, words.length);
  const windAt = (words[H.streams] & 8) !== 0 ? words[H.wind] : 0;
  const offsets = [];
  let perType = 0;
  for (const { cells } of levels) { offsets.push(perType); perType += cells * cells; }
  const frames = new Float32Array(typeCount * perType * CONTINUUM_CARD_FRAME_WORDS), clusters = Array.from({ length: typeCount * perType }, () => []);
  const cellError = levels.map(() => 0);
  for (let ty = 0; ty < typeCount; ty++) {
    const tb = typesAt + ty * CONTINUUM_TYPE_WORDS;
    const lx = f32[tb + T.low], ly = f32[tb + T.low + 1], lz = f32[tb + T.low + 2], q = f32[tb + T.span] / 65535;
    const first = words[tb + T.clusterFirst], count = words[tb + T.clusterCount];
    levels.forEach(({ cells, level }, l) => {
      const side = size / cells, base = ty * perType + offsets[l];
      const box = new Float64Array(cells * cells * 6), sway = new Float64Array(cells * cells * 2);
      for (let c = 0; c < cells * cells; c++) { box.fill(Infinity, c * 6, c * 6 + 3); box.fill(-Infinity, c * 6 + 3, c * 6 + 6); }
      for (let i = 0; i < count; i++) {
        const cb = clustersAt + (first + i) * CONTINUUM_CLUSTER_WORDS, packed = words[cb + 15];
        if (((packed >>> 8) & 255) !== level) continue;
        const cx = Math.max(0, Math.min(cells - 1, Math.floor(f32[cb + 8] / side))), cz = Math.max(0, Math.min(cells - 1, Math.floor(f32[cb + 10] / side)));
        const cell = cz * cells + cx, b = cell * 6, at = indicesAt + words[cb + 14];
        clusters[base + cell].push(first + i);
        for (let k = 0, n = (packed & 255) * 3; k < n; k++) {
          const vertex = words[at + k], va = verticesAt + vertex * CONTINUUM_VERTEX_WORDS, w0 = words[va];
          const x = lx + (w0 & 65535) * q, y = ly + (w0 >>> 16) * q, z = lz + (words[va + 1] & 65535) * q;
          if (x < box[b]) box[b] = x; if (y < box[b + 1]) box[b + 1] = y; if (z < box[b + 2]) box[b + 2] = z;
          if (x > box[b + 3]) box[b + 3] = x; if (y > box[b + 4]) box[b + 4] = y; if (z > box[b + 5]) box[b + 5] = z;
          if (windAt) { const weight = (words[windAt + vertex] & 65535) / 65535, tall = Math.max(y, 0); sway[cell * 2] += weight * tall; sway[cell * 2 + 1] += tall * tall; }
        }
      }
      for (let cell = 0; cell < cells * cells; cell++) {
        const b = cell * 6, at = (base + cell) * CONTINUUM_CARD_FRAME_WORDS;
        if (!clusters[base + cell].length) continue;
        const half = [0, 1, 2].map((k) => Math.max(0.5 * (box[b + 3 + k] - box[b + k]) * pad, 1e-3));
        // The slope of weight over height through the ground, at its top: what a straight lean from the ground gives.
        const top = sway[cell * 2 + 1] > 0 ? Math.min(1, (sway[cell * 2] / sway[cell * 2 + 1]) * Math.max(box[b + 4], 0)) : 0;
        frames.set([0.5 * (box[b] + box[b + 3]), 0.5 * (box[b + 1] + box[b + 4]), 0.5 * (box[b + 2] + box[b + 5]), top, half[0], half[1], half[2], 0], at);
        // A card's texel at its widest: its box seen across its diagonal on the ground.
        cellError[l] = Math.max(cellError[l], (2 * Math.hypot(half[0], half[2])) / texels);
      }
    });
  }
  return { levels: levels.map((l) => ({ ...l })), size, perType, offsets, cellError, frames, clusters, texels };
}
// How full an entry of a list is taken to be at least, on the mean, when its lists are sized: a cut of real bodies
// fills its clusters and chunks far better than this, so a scene within the budget never fills a list.
export const CONTINUUM_ENTRY_FILL = 0.25;
// What share of each list's room the plan fills (js/wgsl/continuum-cut.js continuumReset); continuumRoom reserves
// explicit headroom above raw cluster/chunk counts so a scene sized for `n` entries never trips its own plan cap.
export const CONTINUUM_PLAN_FILL = 0.9;
// The one room scheme every scene's lists are sized by, so that every family draws from one budget: each list holds
// what its instances could enter at once (every cluster of each one's type, its far body at its heaviest step, one
// splat) plus CONTINUUM_PLAN_FILL headroom, capped by what the whole scene's budget could need of it:
// CONTINUUM_TRIANGLE_BUDGET over the triangles an entry submits at CONTINUUM_ENTRY_FILL. Within the budget nothing is
// refused; past it the farther instances yield to coarser cuts that fit, nearest last, the census counts what was asked,
// and the budget's governor coarsens the one scalar (js/wgsl/continuum-cut.js continuumReset). `types` as
// continuumAtlasTypes gives them, `counts` how many instances of each type a scene may hold. Returns the scene's
// capacity and each list's room.
// `cards`: the room of the cell cards' list, for a scene whose types have a card grid (what its instances in the
// cards' range can enter at once: a level's cells and the next's across a crossfade); none otherwise. Full, an
// instance keeps its clusters.
export function continuumRoom(types, counts, { cards = 0 } = {}) {
  let clusters = 0, far = 0, capacity = 0;
  counts.forEach((n, t) => { if (!n) return; capacity += n; clusters += n * types[t].clusters; far += n * types[t].farChunks; });
  // +1 past ceil(n / CONTINUUM_PLAN_FILL) ensures float32 `u32(f32(room) * 0.9f) >= n` for every n >= 1 (e.g. n=9).
  const room = [clusters, clusters, far, capacity, far, clusters, clusters, clusters, far, cards].map((n, list) => {
    const planned = n > 0 ? Math.ceil(n / CONTINUUM_PLAN_FILL) + 1 : 0;
    return Math.max(1, Math.min(planned, Math.ceil(CONTINUUM_TRIANGLE_BUDGET / (CONTINUUM_ENTRY_TRIANGLES[list] * CONTINUUM_ENTRY_FILL))));
  });
  return { capacity, room };
}

// ------------------------------------------------------------------------------------------------ writing a record
const continuumQuatMultiply = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
// The record of instance `index` into `words` (and `floats`, the same memory): stood at `position`, its type grown by
// `scale`, turned by the unit quaternion `turn` and then by `yaw` about the vertical (folded into its turn), of `kind`
// with `flags`, its pose data at `pose` (vec4f), seeded by `seed`, its points within `reach` of its type's sphere, and
// its family's spare words (f32 unless `spareWords` gives them as bits).
export function writeContinuumRecord(words, floats, index, { position, scale = 1, turn = [0, 0, 0, 1], yaw = 0, type, kind = CONTINUUM_KIND.RIGID, flags = 0, pose = 0, seed = index, reach = 0, identity = 0, phase = 0, motion = 0, furl = 0, spareWords = null }) {
  const at = index * CONTINUUM_RECORD_WORDS, R = CONTINUUM_RECORD;
  if (!(type >= 0 && type <= 65535)) throw Error(`A continuum record's type is out of range: ${type}`);
  floats.set(position, at + R.position);
  floats[at + R.scale] = scale;
  floats.set(yaw ? continuumQuatMultiply([0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], turn) : turn, at + R.turn);
  words[at + R.packed] = ((type & 0xffff) | ((kind & 15) << CONTINUUM_KIND_SHIFT) | flags) >>> 0;
  words[at + R.pose] = pose >>> 0;
  words[at + R.seed] = seed >>> 0;
  floats[at + R.reach] = reach;
  if (spareWords) words.set(spareWords, at + R.identity);
  else floats.set([identity, phase, motion, furl], at + R.identity);
}
