// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The port props and round shot in the one continuum (AGENTS.md rule 3). Each prop model (js/port-props.js
// PROP_MODELS) is baked by scripts/prepare-prop-continuum.mjs from the very mesh its physics strikes, shard by shard,
// into a cluster hierarchy the GPU cuts by projected error, a closed far body wrapped round it that collapses one
// half-edge at a time to a few triangles, and a single splat; round shot is a cast-iron sphere baked the same way.
// The bake is the one bake (js/continuum-bake.js), the atlas the one format (js/continuum-format.js); this is what a
// prop puts in it: its UV on its pigment (a side stream; a far-body triangle's in its word), and a type's pigment
// layer, or a plain type's albedo and roughness. Props, shot and the crews' tools are drawn by the props' material
// (js/wgsl/prop-continuum.js) through the one cut.
import { PROP_MODELS } from './port-props.js';
import {
  CONTINUUM_ATLAS_VERSION, CONTINUUM_HEADER_WORDS, CONTINUUM_NEVER, CONTINUUM_TYPE, continuumFloatWord, packContinuumBody, packContinuumUV, loadContinuumAtlas,
} from './continuum-format.js';

export const PROP_CONTINUUM_FORMAT = 'waterworld.prop-continuum';
// A prop manifest is of the atlas's own version: a rebake is the only way to a new one.
export const PROP_CONTINUUM_VERSION = CONTINUUM_ATLAS_VERSION;
// A prop type's material block (js/continuum-format.js CONTINUUM_TYPE.material): the layer of its pigment
// (PROP_CONTINUUM_PLAIN for none), and a plain type's albedo (linear) and roughness (f32).
export const PROP_CONTINUUM_MATERIAL = Object.freeze({ layer: CONTINUUM_TYPE.material, albedo: CONTINUUM_TYPE.material + 1, roughness: CONTINUUM_TYPE.material + 4 });
export const PROP_CONTINUUM_PLAIN = 0xffffffff;
// What the crews work their guns, keep watch and fight with, and the arrows that strike them, each piece at its own
// size (js/crew-work.js crewGunneryTool, js/gunnery-models.js VESSEL_SIDEARMS, js/crew-wounds.js CREW_ARROW_LENGTH):
// a round rod `length` metres up its own +y from its origin, `radius` across, of `material` (0 iron or brass, 1 wood,
// 2 fibre: fleece, hemp or feather), turned to lie along whatever holds it. A fall of tackle is the one piece drawn
// out to the length it is hauled to.
export const PROP_CONTINUUM_TOOLS = Object.freeze([
  { name: 'rammer-staff', length: 1.32, radius: 0.021, material: 1 },
  { name: 'rammer-head', length: 0.12, radius: 0.044, material: 1 },
  { name: 'sponge-head', length: 0.12, radius: 0.065, material: 2 },
  { name: 'spyglass-tube', length: 0.38, radius: 0.014, material: 1 },
  { name: 'spyglass-cell', length: 0.14, radius: 0.022, material: 0 },
  { name: 'swivel-chamber', length: 0.24, radius: 0.055, material: 0 },
  { name: 'cutlass', length: 0.72, radius: 0.012, material: 0 },
  { name: 'macana', length: 0.66, radius: 0.03, material: 1 },
  { name: 'tackle-fall', length: 1, radius: 0.019, material: 2, hauled: true },
  { name: 'arrow-shaft', length: 0.66, radius: 0.011, material: 1 },
  { name: 'arrow-fletching', length: 0.1, radius: 0.02, material: 2 },
].map((tool) => Object.freeze(tool)));
// Each material's albedo (linear) and roughness, as the tools were always lit.
export const PROP_CONTINUUM_TOOL_MATERIALS = Object.freeze([
  Object.freeze({ albedo: Object.freeze([0.032, 0.035, 0.038]), roughness: 0.38 }),
  Object.freeze({ albedo: Object.freeze([0.11, 0.075, 0.037]), roughness: 0.8 }),
  Object.freeze({ albedo: Object.freeze([0.07, 0.055, 0.04]), roughness: 0.8 }),
]);
// A round rod's sides.
export const PROP_CONTINUUM_TOOL_SIDES = 16;
// Physical 3D urban street clutter (barrels, cargo crates, benches, bollards, planters, coiled hawsers) baked into
// the one prop continuum so towns, markets, and quays carry grounded, shadow-casting physical props with zero CPU loops.
export const PROP_CONTINUUM_URBAN = Object.freeze([
  Object.freeze({ name: 'oak-barrel', albedo: Object.freeze([0.068, 0.038, 0.019]), roughness: 0.78 }),
  Object.freeze({ name: 'cargo-crate', albedo: Object.freeze([0.125, 0.084, 0.044]), roughness: 0.82 }),
  Object.freeze({ name: 'street-bench', albedo: Object.freeze([0.058, 0.036, 0.019]), roughness: 0.80 }),
  Object.freeze({ name: 'stone-bollard', albedo: Object.freeze([0.195, 0.186, 0.168]), roughness: 0.84 }),
  Object.freeze({ name: 'terracotta-planter', albedo: Object.freeze([0.185, 0.062, 0.026]), roughness: 0.74 }),
  Object.freeze({ name: 'rope-coil', albedo: Object.freeze([0.145, 0.106, 0.058]), roughness: 0.88 }),
]);
// The catalogue: every port prop in PROP_MODELS order, its pigment in the layer of the same number, then round shot,
// then the tools, then physical 3D urban street clutter.
export const PROP_CONTINUUM_SHOT = PROP_MODELS.length;
export const PROP_CONTINUUM_TOOL_FIRST = PROP_CONTINUUM_SHOT + 1;
export const PROP_CONTINUUM_URBAN_FIRST = PROP_CONTINUUM_TOOL_FIRST + PROP_CONTINUUM_TOOLS.length;
export const PROP_CONTINUUM_TYPES = Object.freeze([
  ...PROP_MODELS.map((spec) => spec.id),
  'round-shot',
  ...PROP_CONTINUUM_TOOLS.map((tool) => tool.name),
  ...PROP_CONTINUUM_URBAN.map((prop) => prop.name),
]);
export const propContinuumUrban = (name) => {
  const at = PROP_CONTINUUM_URBAN.findIndex((prop) => prop.name === name);
  if (at < 0) throw Error(`No such urban prop: ${name}`);
  return PROP_CONTINUUM_URBAN_FIRST + at;
};
export const propContinuumTool = (name) => {
  const at = PROP_CONTINUUM_TOOLS.findIndex((tool) => tool.name === name);
  if (at < 0) throw Error(`No such tool: ${name}`);
  return at;
};
// Round shot: a cast-iron sphere of unit radius, placed at each ball's own. Iron dark with its scale and black lead.
export const PROP_CONTINUUM_SHOT_IRON = Object.freeze({ albedo: Object.freeze([0.038, 0.034, 0.029]), roughness: 0.62 });
export const PROP_CONTINUUM_SHOT_SUBDIVISIONS = 4;
// The pigments are one array of layers this many texels square, every model's image fitted to it.
export const PROP_CONTINUUM_PIGMENT_SIZE = 1024;

// The baked atlas and its manifest. Spelled out, not composed, because the build publishes (and versions) only the
// asset paths it finds quoted in the source. Both are kept in git: props and shot are drawn from nothing else.
export const PROP_CONTINUUM_ASSETS = Object.freeze({
  'manifest.json': 'assets/prop-continuum/manifest.json',
  'atlas.bin.gz': 'assets/prop-continuum/atlas.bin.gz',
});

// How a prop body is packed (js/continuum-format.js packContinuumBody): each point's UV on its pigment in the UV
// stream, each far triangle's in its word, and its pigment's layer or its plain albedo and roughness. `splat` replaces
// the bake's, for a body whose outline is not a building's.
export function packPropContinuumBody({ triangles, layer, albedo, roughness, splat = null }, baked) {
  const { welded, far } = baked;
  return packContinuumBody({
    triangles, splat: splat ?? far.splat,
    material: [layer >>> 0, ...[...albedo, roughness].map(continuumFloatWord)],
    farWord: (t) => packContinuumUV([far.kinds[t * 2], far.kinds[t * 2 + 1]]),
    streams: { uv: (v) => [packContinuumUV([welded.kind[v * 2], welded.kind[v * 2 + 1]])] },
  }, baked);
}

// Round shot as cast: a sphere of unit radius, an icosahedron halved `subdivisions` times over and pushed out to the
// sphere, as the bake reads a prop (eight floats a corner: position, normal, UV; one part). It is drawn at each
// ball's own radius, so its near detail is a true sphere at any size a gun throws.
export function roundShotSource(subdivisions = PROP_CONTINUUM_SHOT_SUBDIVISIONS) {
  const t = (1 + Math.sqrt(5)) / 2;
  let points = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map((p) => { const l = Math.hypot(...p); return p.map((x) => x / l); });
  let faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let s = 0; s < subdivisions; s++) {
    const middle = new Map(), next = [];
    const mid = (a, b) => {
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (!middle.has(key)) { const p = points[a].map((x, k) => x + points[b][k]), l = Math.hypot(...p); middle.set(key, points.push(p.map((x) => x / l)) - 1); }
      return middle.get(key);
    };
    for (const [a, b, c] of faces) { const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a); next.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
    faces = next;
  }
  const vertices = new Float32Array(faces.length * 24);
  faces.forEach((face, f) => face.forEach((v, k) => vertices.set([...points[v], ...points[v], 0, 0], (f * 3 + k) * 8)));
  return { name: 'round-shot', vertices, triangles: faces.length, parts: new Uint32Array(faces.length) };
}

// A tool as the bake reads a type: a closed round rod up +y, its ends capped, one part. Its length is its own up, so
// its splat (which stands along a body's up) runs along it; it is closed, so it is its own far body's base.
export function toolContinuumSource({ name, length, radius }, sides = PROP_CONTINUUM_TOOL_SIDES) {
  const corners = [];
  const put = (position, normal) => corners.push(...position, ...normal, 0, 0);
  const ring = (k) => { const a = ((k % sides) / sides) * Math.PI * 2; return [Math.cos(a), Math.sin(a)]; };
  for (let k = 0; k < sides; k++) {
    const [c0, s0] = ring(k), [c1, s1] = ring(k + 1), p = (c, s, y) => [c * radius, y, -s * radius], n = (c, s) => [c, 0, -s];
    // The side, wound outward, then each end's fan.
    put(p(c0, s0, 0), n(c0, s0)); put(p(c1, s1, 0), n(c1, s1)); put(p(c1, s1, length), n(c1, s1));
    put(p(c0, s0, 0), n(c0, s0)); put(p(c1, s1, length), n(c1, s1)); put(p(c0, s0, length), n(c0, s0));
    put([0, 0, 0], [0, -1, 0]); put(p(c1, s1, 0), [0, -1, 0]); put(p(c0, s0, 0), [0, -1, 0]);
    put([0, length, 0], [0, 1, 0]); put(p(c0, s0, length), [0, 1, 0]); put(p(c1, s1, length), [0, 1, 0]);
  }
  const vertices = Float32Array.from(corners), triangles = vertices.length / 24;
  return { name, vertices, triangles, parts: new Uint32Array(triangles), closed: true };
}

// Physical 3D manifold urban street props (coopered barrel, battened crate, timber bench, granite bollard,
// turned terracotta planter, stacked hemp hawser coil) built as closed metric assemblies for the one bake.
export function urbanPropContinuumSource({ name }) {
  const corners = [];
  const put = (p, n, u = 0, v = 0) => corners.push(p[0], p[1], p[2], n[0], n[1], n[2], u, v);
  const tri = (a, b, c) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    const n = [nx / l, ny / l, nz / l];
    put(a, n); put(b, n); put(c, n);
  };
  const quad = (a, b, c, d) => { tri(a, b, c); tri(a, c, d); };
  const addBox = (x0, y0, z0, x1, y1, z1) => {
    quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]); // +z
    quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]); // -z
    quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]); // +x
    quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]); // -x
    quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]); // +y
    quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]); // -y
  };
  const addLathe = (profile, sides = 14) => {
    // profile = [[radius, y], ...] from bottom center to top center (first/last with r > 0 capped cleanly)
    const ringPt = (r, y, k) => {
      const a = ((k % sides) / sides) * Math.PI * 2;
      return [Math.cos(a) * r, y, -Math.sin(a) * r];
    };
    const bot = profile[0], top = profile[profile.length - 1];
    if (bot[0] > 1e-4) {
      for (let k = 0; k < sides; k++) {
        put([0, bot[1], 0], [0, -1, 0]);
        put(ringPt(bot[0], bot[1], k + 1), [0, -1, 0]);
        put(ringPt(bot[0], bot[1], k), [0, -1, 0]);
      }
    }
    for (let i = 0; i + 1 < profile.length; i++) {
      const [r0, y0] = profile[i], [r1, y1] = profile[i + 1];
      const dy = y1 - y0, dr = r1 - r0;
      const nl = Math.hypot(dy, dr) || 1;
      const nr = dy / nl, ny = -dr / nl;
      for (let k = 0; k < sides; k++) {
        const k1 = (k + 1) % sides;
        const a0 = (k / sides) * Math.PI * 2, a1 = (k1 / sides) * Math.PI * 2;
        const p00 = [Math.cos(a0) * r0, y0, -Math.sin(a0) * r0];
        const p10 = [Math.cos(a1) * r0, y0, -Math.sin(a1) * r0];
        const p11 = [Math.cos(a1) * r1, y1, -Math.sin(a1) * r1];
        const p01 = [Math.cos(a0) * r1, y1, -Math.sin(a0) * r1];
        const n0 = [Math.cos(a0) * nr, ny, -Math.sin(a0) * nr];
        const n1 = [Math.cos(a1) * nr, ny, -Math.sin(a1) * nr];
        put(p00, n0); put(p10, n1); put(p11, n1);
        put(p00, n0); put(p11, n1); put(p01, n0);
      }
    }
    if (top[0] > 1e-4) {
      for (let k = 0; k < sides; k++) {
        put([0, top[1], 0], [0, 1, 0]);
        put(ringPt(top[0], top[1], k), [0, 1, 0]);
        put(ringPt(top[0], top[1], k + 1), [0, 1, 0]);
      }
    }
  };
  const addTorus = (R, r, yCenter, majorSides = 16, minorSides = 8) => {
    const pt = (i, j) => {
      const u = ((i % majorSides) / majorSides) * Math.PI * 2;
      const v = ((j % minorSides) / minorSides) * Math.PI * 2;
      const cu = Math.cos(u), su = Math.sin(u), cv = Math.cos(v), sv = Math.sin(v);
      const rad = R + r * cv;
      return {
        p: [cu * rad, yCenter + r * sv, -su * rad],
        n: [cu * cv, sv, -su * cv],
      };
    };
    for (let i = 0; i < majorSides; i++) {
      for (let j = 0; j < minorSides; j++) {
        const a = pt(i, j), b = pt(i + 1, j), c = pt(i + 1, j + 1), d = pt(i, j + 1);
        put(a.p, a.n); put(b.p, b.n); put(c.p, c.n);
        put(a.p, a.n); put(c.p, c.n); put(d.p, d.n);
      }
    }
  };

  if (name === 'oak-barrel') {
    // Coopered Iberian oak cask (0.90 m tall) with swollen bilge, proud iron hoops & recessed heads.
    addLathe([
      [0.255, 0.00], [0.268, 0.05], [0.295, 0.14], [0.312, 0.15], [0.312, 0.18], [0.304, 0.19],
      [0.326, 0.34], [0.334, 0.45], [0.326, 0.56],
      [0.304, 0.71], [0.312, 0.72], [0.312, 0.75], [0.295, 0.76], [0.268, 0.85], [0.258, 0.90],
      [0.232, 0.90], [0.232, 0.855],
    ], 14);
  } else if (name === 'cargo-crate') {
    // Battened timber merchant shipping crate (0.78 x 0.70 x 0.68 m) with proud corner rails & frames.
    const hx = 0.37, hy = 0.68, hz = 0.32;
    addBox(-hx, 0.02, -hz, hx, hy - 0.02, hz);
    // Horizontal top & bottom perimeter battens
    addBox(-hx - 0.025, 0.00, -hz - 0.025, hx + 0.025, 0.08, hz + 0.025);
    addBox(-hx - 0.025, hy - 0.08, -hz - 0.025, hx + 0.025, hy, hz + 0.025);
    // 4 proud corner vertical stiles
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      addBox(sx * hx - 0.045, 0.07, sz * hz - 0.045, sx * hx + 0.045, hy - 0.07, sz * hz + 0.045);
    }
  } else if (name === 'street-bench') {
    // Heavy Iberian timber street bench (1.84 m long x 0.46 m deep x 0.48 m seat height).
    addBox(-0.92, 0.42, -0.23, 0.92, 0.48, 0.23); // plank seat
    addBox(-0.74, 0.00, -0.20, -0.60, 0.42, 0.20); // left trestle leg
    addBox(0.60, 0.00, -0.20, 0.74, 0.42, 0.20); // right trestle leg
    addBox(-0.62, 0.14, -0.05, 0.62, 0.22, 0.05); // lower stretcher beam
  } else if (name === 'stone-bollard') {
    // Dressed Pedra Lioz granite wheel-guard corner/quay bollard (0.88 m tall).
    addBox(-0.19, 0.00, -0.19, 0.19, 0.14, 0.19);
    addLathe([
      [0.175, 0.14], [0.160, 0.32], [0.142, 0.68], [0.148, 0.72], [0.132, 0.78], [0.095, 0.85], [0.035, 0.88],
    ], 8);
  } else if (name === 'terracotta-planter') {
    // Turned Iberian terracotta olive/citrus amphora urn (0.68 m tall) with flared rolled rim.
    addLathe([
      [0.155, 0.00], [0.172, 0.06], [0.245, 0.20], [0.282, 0.36], [0.258, 0.50],
      [0.195, 0.59], [0.232, 0.64], [0.228, 0.68], [0.182, 0.68], [0.172, 0.56],
    ], 14);
  } else if (name === 'rope-coil') {
    // Stacked coiled hemp mooring hawser (0.72 m wide x 0.25 m tall).
    addTorus(0.28, 0.052, 0.052, 16, 8);
    addTorus(0.26, 0.048, 0.138, 16, 8);
    addTorus(0.16, 0.046, 0.050, 14, 8);
    addTorus(0.21, 0.044, 0.215, 14, 8);
  } else {
    throw Error(`Unknown urban prop continuum source: ${name}`);
  }
  const vertices = Float32Array.from(corners), triangles = vertices.length / 24;
  const closed = name === 'oak-barrel' || name === 'terracotta-planter';
  return { name, vertices, triangles, parts: new Uint32Array(triangles), ...(closed ? { closed: true } : {}) };
}

// A prop model as its physics holds it (js/port-props.js readPropModel: cut into shards, every shard's vertices its
// own), as the bake reads a type: eight floats a corner, and its shard as each triangle's part. A shard's clusters
// are then its own, so a broken prop's every shard is a cut of its part riding that shard's flight.
export function propContinuumSource(model, name) {
  const T = model.indices.length / 3, vertices = new Float32Array(T * 24), parts = new Uint32Array(T), shardOf = model.fracture.shardOfVertex;
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < 3; k++) { const v = model.indices[t * 3 + k]; vertices.set(model.vertices.subarray(v * 8, v * 8 + 8), (t * 3 + k) * 8); }
    parts[t] = shardOf[model.indices[t * 3]];
  }
  return { name, vertices, triangles: T, parts };
}

export function validatePropContinuumManifest(manifest) {
  if (manifest?.format !== PROP_CONTINUUM_FORMAT || manifest.version !== PROP_CONTINUUM_VERSION) throw Error('Invalid prop continuum manifest: rebake it');
  const { types, atlas } = manifest;
  if (!Array.isArray(types) || types.length !== PROP_CONTINUUM_TYPES.length) throw Error('The prop continuum holds the wrong types');
  types.forEach((type, id) => {
    if (type.id !== id || type.name !== PROP_CONTINUUM_TYPES[id] || !/^[0-9a-f]{64}$/.test(type.fingerprint ?? '')) throw Error(`Prop continuum type ${id} is malformed`);
    if (!(type.clusters?.count > 0) || !(type.chain?.baseTriangles >= 4) || !(type.chain.steps >= 1 && type.chain.steps < CONTINUUM_NEVER)) throw Error(`Prop continuum type ${id} is incomplete`);
  });
  if (!(atlas?.words > CONTINUUM_HEADER_WORDS) || atlas.bytes !== atlas.words * 4 || !/^[0-9a-f]{64}$/.test(atlas.sha256 ?? '') || !atlas.gzip?.file) throw Error('The prop continuum atlas is malformed');
  return manifest;
}

// The atlas, fetched, unpacked and checked against its receipt and the cut. Resolves to { manifest, words }.
export function loadPropContinuum({ fetchAsset = fetch } = {}) {
  return loadContinuumAtlas({ assets: PROP_CONTINUUM_ASSETS, validate: validatePropContinuumManifest, label: 'prop', fetchAsset });
}
