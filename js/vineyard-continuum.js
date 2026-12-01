// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Physical 3D Mediterranean & Iberian vineyards in the One Continuum (AGENTS.md rules 1-3).
// Each prototype is a real 3.60 m trellised vine bay (3 gnarled woody trunks + bilateral cordon arms + split
// chestnut trellis stake & rails + arching canes + ~220 3D 5-lobed palmate grape leaves with baked botanical AO +
// hanging 3D wine-grape clusters; end prototypes add a stout braced timber end-post). Baked offline by
// scripts/prepare-vineyard-continuum.mjs into one Continuum atlas, placed automatically across every board's
// OLD_WORLD_LAND.VINES furlongs aligned to the meadow alley grid, grounded to the drawn terrain, shadow-cast into
// landShadows, and rendered at distance via relightable depth-aware octahedral G-buffer cards.
import { OLD_WORLD_LAND } from './old-world.js';
import { CITY_BLOCK_FLOATS, CITY_GROUND } from './old-world-city.js';
import {
  CONTINUUM_ATLAS_VERSION, CONTINUUM_HEADER_WORDS, CONTINUUM_NEVER, CONTINUUM_TYPE,
  continuumFloatWord, continuumRoom, loadContinuumAtlas, packContinuumBody,
} from './continuum-format.js';
import { createContinuumScene, requestContinuumAtlas } from './continuum-scene.js';
import { CONTINUUM_GROUNDED } from './continuum-ground.js';
import { meadowGrowthDay } from './meadow-crops.js';

export const VINEYARD_CONTINUUM_FORMAT = 'waterworld.vineyard-continuum';
export const VINEYARD_CONTINUUM_VERSION = CONTINUUM_ATLAS_VERSION;
export const VINEYARD_ROW_SPACING_M = 2.35;
export const VINEYARD_BAY_LENGTH_M = 3.60;
export const VINEYARD_HEADLAND_M = 2.40;
export const VINEYARD_MAX_INSTANCES = 48000;

export const VINEYARD_TYPES = Object.freeze([
  'bay-0', 'bay-1', 'bay-2', 'bay-3', 'bay-4', 'bay-5', 'end-0', 'end-1',
]);

// Material slots packed into byte 0 of each continuum vertex word.
export const VINEYARD_MAT = Object.freeze({
  BARK: 0,
  STAKE: 1,
  CANE: 2,
  LEAF: 3,
  GRAPE: 4,
});

// Type material block (CONTINUUM_TYPE.material): variant tag (f32) and splat mean linear colour (sqrt-rgb8).
export const VINEYARD_CONTINUUM_MATERIAL = Object.freeze({
  variant: CONTINUUM_TYPE.material,
  splat: CONTINUUM_TYPE.material + 1,
});

// Land resources read by the vineyard fragment shader (exact slice of terrain.js nearResources statically used).
export const VINEYARD_CONTINUUM_BINDINGS = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 19, 20, 21, 24]);

// Quoted verbatim so build.mjs discovers, versions, and publishes both files automatically.
export const VINEYARD_CONTINUUM_ASSETS = Object.freeze({
  'manifest.json': 'assets/vineyard-continuum/manifest.json',
  'atlas.bin.gz': 'assets/vineyard-continuum/atlas.bin.gz',
});

function vineyardRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function vineyardHash2i(a, b) {
  let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) ^ 0x7f4a7c15, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

const vNorm = (x, y, z) => {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
};

const vCross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

// Packs (ao, tone, flex) into one exact integer stored in kind1 so it survives vertex welding without precision loss.
function packKindMeta(ao, tone, flex) {
  const a = Math.max(0, Math.min(63, Math.round(ao * 63)));
  const t = Math.max(0, Math.min(31, Math.round(tone * 31)));
  const f = Math.max(0, Math.min(15, Math.round(flex * 15)));
  return a + t * 64 + f * 2048;
}

function unpackKindMetaWord(mat, packed) {
  const m = Math.max(0, Math.min(255, Math.round(mat)));
  const p = Math.max(0, Math.round(packed));
  const ao = Math.min(255, Math.round(((p & 63) / 63) * 255));
  const tone = Math.min(255, Math.round((((p >> 6) & 31) / 31) * 255));
  const flex = Math.min(255, Math.round((((p >> 11) & 15) / 15) * 255));
  return (m | (ao << 8) | (tone << 16) | (flex << 24)) >>> 0;
}

// Procedural botanical 3D builder for one 3.60 m trellised grapevine bay (part 0: trunks, cordons, stakes, rails,
// canes; part 1: 3D 5-lobed palmate grape leaves & hanging wine-grape clusters).
export function buildVineyardBayMesh(variant = 0) {
  const isEnd = variant >= 6;
  const rng = vineyardRng(0x51a9e73 + variant * 7919);
  const verts = [];
  const parts = [];
  const halfBay = VINEYARD_BAY_LENGTH_M * 0.5; // 1.80 m

  const pushTri = (a, b, c, mat, ao, tone, flex, part, na = null, nb = null, nc = null) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const fn = vNorm(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    const n0 = na ?? fn, n1 = nb ?? fn, n2 = nc ?? fn;
    const meta = packKindMeta(ao, tone, flex);
    verts.push(
      a[0], a[1], a[2], n0[0], n0[1], n0[2], mat, meta,
      b[0], b[1], b[2], n1[0], n1[1], n1[2], mat, meta,
      c[0], c[1], c[2], n2[0], n2[1], n2[2], mat, meta,
    );
    parts.push(part);
  };

  // Multi-segment tapered organic tube along a 3D spine with optional bark gnarl twist.
  const pushTube = (pts, radii, sides, mat, tone, flexBase, flexTip, part, capEnd = false) => {
    const nSeg = pts.length - 1;
    if (nSeg < 1) return;
    const rings = [];
    const ringNorms = [];
    let prevU = null;
    for (let s = 0; s <= nSeg; s++) {
      const p = pts[s];
      const prev = pts[Math.max(0, s - 1)];
      const next = pts[Math.min(nSeg, s + 1)];
      const tan = vNorm(next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]);
      let u;
      if (prevU) {
        const d = prevU[0] * tan[0] + prevU[1] * tan[1] + prevU[2] * tan[2];
        u = vNorm(prevU[0] - tan[0] * d, prevU[1] - tan[1] * d, prevU[2] - tan[2] * d);
      } else {
        const ref = Math.abs(tan[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
        u = vNorm(...vCross(ref, tan));
      }
      prevU = u;
      const v = vCross(tan, u);
      const r = radii[s];
      const ring = [], norms = [];
      for (let k = 0; k < sides; k++) {
        const ang = (k / sides) * Math.PI * 2;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const nx = u[0] * ca + v[0] * sa;
        const ny = u[1] * ca + v[1] * sa;
        const nz = u[2] * ca + v[2] * sa;
        ring.push([p[0] + nx * r, p[1] + ny * r, p[2] + nz * r]);
        norms.push([nx, ny, nz]);
      }
      rings.push(ring);
      ringNorms.push(norms);
    }
    for (let s = 0; s < nSeg; s++) {
      const tMid = (s + 0.5) / nSeg;
      const ao = Math.max(0.28, Math.min(0.95, 0.42 + 0.48 * (pts[s][1] + pts[s + 1][1]) * 0.35));
      const flex = flexBase + (flexTip - flexBase) * tMid;
      const r0 = rings[s], r1 = rings[s + 1];
      const n0 = ringNorms[s], n1 = ringNorms[s + 1];
      for (let k = 0; k < sides; k++) {
        const kn = (k + 1) % sides;
        pushTri(r0[k], r0[kn], r1[kn], mat, ao, tone, flex, part, n0[k], n0[kn], n1[kn]);
        pushTri(r0[k], r1[kn], r1[k], mat, ao, tone, flex, part, n0[k], n1[kn], n1[k]);
      }
    }
    if (capEnd) {
      const tip = pts[nSeg];
      const rEnd = rings[nSeg];
      const ao = Math.max(0.45, Math.min(0.95, 0.5 + tip[1] * 0.35));
      for (let k = 0; k < sides; k++) {
        const kn = (k + 1) % sides;
        pushTri(rEnd[k], rEnd[kn], tip, mat, ao, tone, flexTip, part);
      }
    }
  };

  // Real 3D cupped, ruffled 5-lobed cordate grape leaf (Vitis vinifera): 6 smooth-shaded curved triangles fanning
  // from the petiole sinus with broad rounded shoulders, cupped central basin, gently drooping apex, and curved normals
  // so sunlight rolls naturally across dense overlapping foliage clusters rather than flat triangular spikes.
  const pushGrapeLeaf = (origin, radius, yaw, pitch, roll, tone, ao, flex) => {
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);
    // Local leaf space: +X along central midrib, +Z sideways across lobes, +Y upward cup normal.
    const toBay = (lx, ly, lz) => {
      const ry = ly * cr - lz * sr;
      const rz = ly * sr + lz * cr;
      const px = lx * cp - ry * sp;
      const py = lx * sp + ry * cp;
      return [
        origin[0] + px * cy - rz * sy,
        origin[1] + py,
        origin[2] + px * sy + rz * cy,
      ];
    };
    const toNorm = (nx, ny, nz) => {
      const ry = ny * cr - nz * sr;
      const rz = ny * sr + nz * cr;
      const px = nx * cp - ry * sp;
      const py = nx * sp + ry * cp;
      return vNorm(px * cy - rz * sy, py, px * sy + rz * cy);
    };
    const cup = radius * (0.18 + 0.08 * rng());
    const hub = toBay(0, -cup * 0.12, 0);
    // Broad rounded cordate-palmate perimeter (full overlapping shoulders, never narrow sharp triangles).
    const pBL = toBay(-radius * 0.22, cup * 0.28, -radius * 0.68);
    const pML = toBay(radius * 0.24, cup * 0.62, -radius * 0.92);
    const pUL = toBay(radius * 0.72, cup * 0.34, -radius * 0.66);
    const pAP = toBay(radius * 1.04, -cup * 0.42, 0);
    const pUR = toBay(radius * 0.72, cup * 0.34, radius * 0.66);
    const pMR = toBay(radius * 0.24, cup * 0.62, radius * 0.92);
    const pBR = toBay(-radius * 0.22, cup * 0.28, radius * 0.68);
    // Smooth outward-curving normals give each leaf organic 3D roundness and catching specular highlights.
    const nHub = toNorm(-0.08, 1.0, 0);
    const nBL = toNorm(-0.22, 0.88, -0.42);
    const nML = toNorm(0.0, 0.84, -0.54);
    const nUL = toNorm(0.28, 0.86, -0.42);
    const nAP = toNorm(0.48, 0.88, 0);
    const nUR = toNorm(0.28, 0.86, 0.42);
    const nMR = toNorm(0.0, 0.84, 0.54);
    const nBR = toNorm(-0.22, 0.88, 0.42);
    pushTri(hub, pBL, pML, VINEYARD_MAT.LEAF, ao * 0.86, tone, flex, 1, nHub, nBL, nML);
    pushTri(hub, pML, pUL, VINEYARD_MAT.LEAF, ao * 0.96, tone, flex, 1, nHub, nML, nUL);
    pushTri(hub, pUL, pAP, VINEYARD_MAT.LEAF, Math.min(1, ao * 1.05), tone, flex, 1, nHub, nUL, nAP);
    pushTri(hub, pAP, pUR, VINEYARD_MAT.LEAF, Math.min(1, ao * 1.05), tone, flex, 1, nHub, nAP, nUR);
    pushTri(hub, pUR, pMR, VINEYARD_MAT.LEAF, ao * 0.96, tone, flex, 1, nHub, nUR, nMR);
    pushTri(hub, pMR, pBR, VINEYARD_MAT.LEAF, ao * 0.86, tone, flex, 1, nHub, nMR, nBR);
  };

  // Faceted conical 3D grape cluster hanging beneath the cordon.
  const pushGrapeCluster = (origin, radius, length, tone, ao) => {
    const top = [origin[0], origin[1] + 0.01, origin[2]];
    const tip = [origin[0] + (rng() - 0.5) * 0.015, origin[1] - length, origin[2] + (rng() - 0.5) * 0.015];
    const yMid = origin[1] - length * 0.36;
    const sides = 5;
    const ring = [];
    for (let k = 0; k < sides; k++) {
      const ang = (k / sides) * Math.PI * 2 + rng() * 0.3;
      const r = radius * (0.85 + 0.30 * rng());
      ring.push([origin[0] + Math.cos(ang) * r, yMid, origin[2] + Math.sin(ang) * r]);
    }
    for (let k = 0; k < sides; k++) {
      const kn = (k + 1) % sides;
      pushTri(top, ring[kn], ring[k], VINEYARD_MAT.GRAPE, ao * 0.9, tone, 0.18, 1);
      pushTri(ring[k], ring[kn], tip, VINEYARD_MAT.GRAPE, ao, tone, 0.22, 1);
    }
  };

  // 1. Weathered wooden trellis stake + horizontal trellis rails/wires (plus diagonal brace on end bays).
  const stakeTone = 0.25 + 0.5 * rng();
  if (isEnd) {
    const px = halfBay - 0.08;
    const lean = 0.06;
    pushTube(
      [[px - 0.02, -0.24, 0], [px + lean * 0.4, 0.62, 0.01], [px + lean, 1.46, 0.02]],
      [0.056, 0.050, 0.044], 4, VINEYARD_MAT.STAKE, stakeTone, 0, 0, 0, true,
    );
    // Diagonal timber brace strut anchoring the end-post back into the row.
    pushTube(
      [[px - 0.02, 1.04, 0], [px - 0.42, 0.42, 0], [px - 0.82, -0.22, 0]],
      [0.032, 0.034, 0.036], 4, VINEYARD_MAT.STAKE, stakeTone * 0.9, 0, 0, 0, false,
    );
  } else {
    const sx = -halfBay + 0.04;
    const tiltX = (rng() - 0.5) * 0.04;
    const tiltZ = (rng() - 0.5) * 0.04;
    pushTube(
      [[sx, -0.22, 0], [sx + tiltX * 0.5, 0.58, tiltZ * 0.5], [sx + tiltX, 1.38 + (rng() - 0.5) * 0.08, tiltZ]],
      [0.040, 0.036, 0.030], 4, VINEYARD_MAT.STAKE, stakeTone, 0, 0, 0, true,
    );
  }
  // Slender horizontal trellis wires/poles tucked inside the foliage core so vines read as lush living hedgerows.
  const railEndX = isEnd ? halfBay - 0.06 : halfBay;
  for (const ry of [0.54, 0.96]) {
    pushTube(
      [[-halfBay, ry, 0], [0, ry + 0.01, 0], [railEndX, ry, 0]],
      [0.0075, 0.007, 0.0075], 3, VINEYARD_MAT.STAKE, stakeTone * 0.75, 0, 0, 0, false,
    );
  }

  // 2. Three gnarled woody grapevine trunks + bilateral horizontal cordons per bay.
  const vineXs = isEnd ? [-1.22, -0.05, 1.02] : [-1.20, 0.0, 1.20];
  const caneAnchors = [];
  for (let vi = 0; vi < vineXs.length; vi++) {
    const vx = vineXs[vi] + (rng() - 0.5) * 0.10;
    const vz = (rng() - 0.5) * 0.06;
    const headY = 0.52 + (rng() - 0.5) * 0.08;
    const bendX = (rng() - 0.5) * 0.11;
    const bendZ = (rng() - 0.5) * 0.09;
    const barkTone = 0.2 + 0.6 * rng();
    // Gnarled twisted main trunk rising from root flare below ground (-0.22 m) up to the cordon fork.
    pushTube(
      [
        [vx, -0.22, vz],
        [vx + bendX * 0.45, 0.10, vz + bendZ * 0.55],
        [vx + bendX, 0.34, vz + bendZ],
        [vx + bendX * 0.65, headY, vz + bendZ * 0.35],
      ],
      [0.056, 0.044, 0.038, 0.042], 5, VINEYARD_MAT.BARK, barkTone, 0, 0, 0, true,
    );
    const hx = vx + bendX * 0.65;
    const hz = vz + bendZ * 0.35;

    // Bilateral horizontal gnarled cordon arms stretching along the trellis wire.
    for (const dir of [-1, 1]) {
      const armReach = (isEnd && vi === 2 && dir > 0) ? 0.38 : (0.54 + rng() * 0.10);
      const ax1 = hx + dir * armReach * 0.5;
      const ax2 = Math.max(-halfBay - 0.02, Math.min(railEndX - 0.04, hx + dir * armReach));
      const ay1 = headY + (rng() - 0.5) * 0.04;
      const ay2 = headY + (rng() - 0.5) * 0.05;
      const az1 = hz + (rng() - 0.5) * 0.06;
      const az2 = (rng() - 0.5) * 0.05;
      pushTube(
        [[hx, headY, hz], [ax1, ay1, az1], [ax2, ay2, az2]],
        [0.028, 0.022, 0.015], 4, VINEYARD_MAT.BARK, barkTone, 0, 0, 0, true,
      );
      // 3 ascending woody canes/shoots per cordon arm (= 18 canes per bay).
      for (let ci = 0; ci < 3; ci++) {
        const u = (ci + 0.4 + rng() * 0.35) / 3;
        const cx0 = hx + (ax2 - hx) * u;
        const cy0 = headY + (ay2 - headY) * u;
        const cz0 = hz + (az2 - hz) * u;
        const sideSign = ((vi + ci + (dir > 0 ? 1 : 0)) & 1) ? 1 : -1;
        const flareZ = sideSign * (0.14 + rng() * 0.20);
        const topY = 1.18 + rng() * 0.30;
        const driftX = (rng() - 0.5) * 0.24;
        const pMid = [cx0 + driftX * 0.45, (cy0 + topY) * 0.52, cz0 + flareZ * 0.72];
        const pTop = [cx0 + driftX, topY, cz0 + flareZ];
        pushTube(
          [[cx0, cy0, cz0], pMid, pTop],
          [0.012, 0.0085, 0.005], 3, VINEYARD_MAT.CANE, 0.3 + 0.5 * rng(), 0.05, 0.65, 0, false,
        );
        caneAnchors.push({ p0: [cx0, cy0, cz0], p1: pMid, p2: pTop, side: sideSign });
      }
      // 1-2 hanging wine-grape clusters tucked beneath the cordon & foliage eaves.
      if (rng() < 0.92) {
        const gu = 0.24 + rng() * 0.56;
        const gx = hx + (ax2 - hx) * gu;
        const gy = headY + (ay2 - headY) * gu - 0.01;
        const gz = hz + (az2 - hz) * gu + (rng() > 0.5 ? 1 : -1) * (0.12 + rng() * 0.11);
        pushGrapeCluster([gx, gy, gz], 0.048 + rng() * 0.018, 0.12 + rng() * 0.05, 0.25 + 0.55 * rng(), 0.42 + 0.22 * rng());
      }
    }
  }

  // 3. Organic stray shoots poking out into the alley & above the hedgerow crown (breaks any boxy outline!).
  const strayCount = isEnd ? 5 : 8;
  for (let si = 0; si < strayCount; si++) {
    const sx = (rng() * 2 - 1) * (isEnd ? 1.42 : 1.66);
    const sy = 0.76 + rng() * 0.52;
    const sSide = (si & 1) ? 1 : -1;
    const sz = sSide * (0.22 + rng() * 0.12);
    const tipZ = sSide * (0.48 + rng() * 0.18);
    const tipY = sy + 0.10 + rng() * 0.24;
    const tipX = sx + (rng() - 0.5) * 0.30;
    const pMid = [(sx + tipX) * 0.5, (sy + tipY) * 0.5 + 0.05, (sz + tipZ) * 0.5];
    pushTube([[sx, sy, sz], pMid, [tipX, tipY, tipZ]], [0.007, 0.005, 0.003], 3, VINEYARD_MAT.CANE, 0.75, 0.35, 0.95, 0, false);
    // 5-6 tender bright leaves along the reaching shoot.
    for (let li = 0; li < 5; li++) {
      const t = 0.18 + (li / 4) * 0.82;
      const lx = sx + (tipX - sx) * t + (rng() - 0.5) * 0.04;
      const ly = sy + (tipY - sy) * t + (rng() - 0.5) * 0.04;
      const lz = sz + (tipZ - sz) * t + (rng() - 0.5) * 0.04;
      const yaw = Math.atan2(sSide * (0.7 + rng() * 0.6), (rng() - 0.5) * 1.4);
      const pitch = -0.35 + rng() * 0.65;
      const roll = (rng() - 0.5) * 0.85;
      pushGrapeLeaf([lx, ly, lz], 0.115 + rng() * 0.048, yaw, pitch, roll, 0.68 + 0.32 * rng(), 0.84 + 0.16 * t, 0.75 + 0.25 * t);
    }
  }

  // 4. Lush, dense two-layer billowing 3D grape-leaf hedgerow (LAI ~ 3.6):
  //    - Inner shaded foliage core gives rich dark-emerald botanical depth with zero hollow fence gaps.
  //    - Outer billowing sunlit clusters swell organically around each vine head while keeping gnarled trunks
  //      and split wooden stakes clearly exposed beneath the foliage skirt (y = 0..0.42 m).
  const canopyXMin = -halfBay - 0.06;
  const canopyXMax = isEnd ? halfBay - 0.16 : halfBay + 0.06;
  const coreLeafCount = isEnd ? 118 : 146;
  const outerLeafCount = isEnd ? 215 : 270;
  const totalLeaves = coreLeafCount + outerLeafCount;
  for (let li = 0; li < totalLeaves; li++) {
    const isCore = li < coreLeafCount;
    let lx, ly, lz, outSide;
    if (isCore) {
      // Shaded interior leaf core clothing the trellis wires & cane stems densely from bay edge to bay edge.
      const u = (li + rng()) / coreLeafCount;
      lx = canopyXMin + (canopyXMax - canopyXMin) * u;
      const swell = 0.08 * Math.cos((lx / 1.2) * Math.PI * 2 + variant * 1.3);
      const hFrac = rng();
      ly = 0.48 + hFrac * (0.86 + swell);
      outSide = (li & 1) ? 1 : -1;
      lz = outSide * rng() * 0.21;
    } else if (li < coreLeafCount + caneAnchors.length * 8) {
      const anchor = caneAnchors[(li - coreLeafCount) % caneAnchors.length];
      const t = 0.06 + rng() * 0.94;
      const mt = 1 - t;
      // Billowing outer grape-leaf cluster along each ascending cane.
      lx = mt * mt * anchor.p0[0] + 2 * mt * t * anchor.p1[0] + t * t * anchor.p2[0] + (rng() - 0.5) * 0.32;
      ly = mt * mt * anchor.p0[1] + 2 * mt * t * anchor.p1[1] + t * t * anchor.p2[1] + (rng() - 0.5) * 0.20;
      lz = mt * mt * anchor.p0[2] + 2 * mt * t * anchor.p1[2] + t * t * anchor.p2[2] + (rng() - 0.5) * 0.28;
      outSide = lz >= 0 ? 1 : -1;
    } else {
      // Continuous outer hedgerow shoulder, hanging lower skirt, and undulating crown-top leaves bridging bays.
      const u = rng();
      lx = canopyXMin + (canopyXMax - canopyXMin) * u;
      const wave = 0.09 * Math.cos((lx / 1.2) * Math.PI * 2 + variant * 1.1) + 0.05 * Math.sin(lx * 4.3 + variant);
      const hFrac = rng();
      ly = 0.44 + hFrac * (1.02 + wave);
      const maxHalfZ = (0.43 - 0.11 * Math.abs(hFrac - 0.48)) + wave * 0.45;
      const shell = 0.48 + 0.52 * Math.pow(rng(), 0.65);
      outSide = (li & 1) ? 1 : -1;
      lz = outSide * shell * maxHalfZ;
    }
    lx = Math.max(canopyXMin, Math.min(canopyXMax, lx));
    ly = Math.max(0.42, Math.min(1.56, ly));
    lz = Math.max(-0.50, Math.min(0.50, lz));

    const hNorm = Math.max(0, Math.min(1, (ly - 0.42) / 1.06));
    const zNorm = Math.min(1, Math.abs(lz) / 0.42);
    const outer = Math.max(hNorm * 0.90, zNorm * 0.92);
    // Strong botanical AO contrast: deep dark-green interior pockets (0.14..0.38) vs bright sunlit outer foliage (0.62..1.0).
    const ao = isCore
      ? Math.max(0.14, Math.min(0.52, 0.16 + 0.30 * hNorm + 0.14 * rng()))
      : Math.max(0.38, Math.min(1.0, 0.34 + 0.66 * Math.pow(outer, 0.85) + (rng() - 0.5) * 0.12));
    const tone = isCore
      ? Math.max(0, Math.min(0.45, 0.08 + 0.25 * hNorm + 0.18 * rng()))
      : Math.max(0, Math.min(1, 0.14 + 0.54 * hNorm + 0.32 * rng()));
    const flex = isCore ? 0.24 : Math.max(0.36, Math.min(1.0, 0.38 + 0.62 * outer));
    const leafR = isCore
      ? (0.145 + 0.055 * rng())
      : (0.128 + 0.056 * rng()) * (1.08 - 0.18 * hNorm);

    // Phototropic leaf orientation: angled outward & drooping naturally across both sunlit sides of the hedge.
    const outAngle = Math.atan2(outSide * (0.68 + 0.45 * zNorm), (rng() - 0.5) * 1.7);
    const pitch = (hNorm > 0.80 ? -0.18 : -0.52) + (rng() - 0.5) * 0.70;
    const roll = (rng() - 0.5) * 0.95;
    pushGrapeLeaf([lx, ly, lz], leafR, outAngle, pitch, roll, tone, ao, flex);
  }

  const triangles = parts.length;
  return {
    name: VINEYARD_TYPES[variant],
    vertices: new Float32Array(verts),
    triangles,
    parts: new Uint32Array(parts),
    closed: false,
  };
}

// Packs one baked vineyard prototype into the canonical Continuum body layout.
export function packVineyardContinuumBody({ triangles, variant }, baked) {
  const { welded, far } = baked;
  // Mean linear rich Mediterranean vine-row colour for distant 1-triangle horizon splat fallback.
  const splatLinear = [0.036, 0.094, 0.014];
  const splatWord = (
    Math.min(255, Math.round(Math.sqrt(splatLinear[0]) * 255))
    | (Math.min(255, Math.round(Math.sqrt(splatLinear[1]) * 255)) << 8)
    | (Math.min(255, Math.round(Math.sqrt(splatLinear[2]) * 255)) << 16)
    | (255 << 24)
  ) >>> 0;
  return packContinuumBody({
    triangles,
    material: [continuumFloatWord((variant + 0.5) / VINEYARD_TYPES.length), splatWord],
    vertex: (v) => ({ word: unpackKindMetaWord(welded.kind[v * 2], welded.kind[v * 2 + 1]) }),
    farWord: (t) => unpackKindMetaWord(far.kinds[t * 2], far.kinds[t * 2 + 1]),
  }, baked);
}

export function validateVineyardContinuumManifest(manifest) {
  if (manifest?.format !== VINEYARD_CONTINUUM_FORMAT || manifest.version !== VINEYARD_CONTINUUM_VERSION) {
    throw Error('Invalid vineyard continuum manifest: rebake it');
  }
  const { types, atlas } = manifest;
  if (!Array.isArray(types) || types.length !== VINEYARD_TYPES.length) {
    throw Error('The vineyard continuum holds the wrong types');
  }
  types.forEach((type, id) => {
    if (type.id !== id || type.name !== VINEYARD_TYPES[id] || !/^[0-9a-f]{64}$/.test(type.fingerprint ?? '')) {
      throw Error(`Vineyard continuum type ${id} is malformed`);
    }
    if (!(type.clusters?.count > 0) || !(type.chain?.baseTriangles >= 4) || !(type.chain.steps >= 1 && type.chain.steps < CONTINUUM_NEVER)) {
      throw Error(`Vineyard continuum type ${id} is incomplete`);
    }
  });
  if (!(atlas?.words > CONTINUUM_HEADER_WORDS) || atlas.bytes !== atlas.words * 4 || !/^[0-9a-f]{64}$/.test(atlas.sha256 ?? '') || !atlas.gzip?.file) {
    throw Error('The vineyard continuum atlas is malformed');
  }
  return manifest;
}

export function loadVineyardContinuum({ fetchAsset = fetch } = {}) {
  return loadContinuumAtlas({ assets: VINEYARD_CONTINUUM_ASSETS, validate: validateVineyardContinuumManifest, label: 'vineyard', fetchAsset });
}

export function requestVineyardContinuumAtlas(device, fetchAsset = fetch) {
  return requestContinuumAtlas(device, 'vineyard', () => loadVineyardContinuum({ fetchAsset }));
}

// Seasonal phenology for Mediterranean/temperate grapevines: early warm-climate budburst (March-April), lush green
// canopy May-Sept, purple wine grapes July-Sept, golden-amber/russet autumn Oct-Nov, dormant bare canes Dec-Feb.
export function vineyardSeasonParams(dateMs = null, latitude = 39) {
  const day = meadowGrowthDay(dateMs, latitude) ?? 150;
  const smooth = (a, b, x) => {
    const t = Math.max(0, Math.min(1, (x - a) / Math.max(1e-4, b - a)));
    return t * t * (3 - 2 * t);
  };
  // Warmer Mediterranean latitudes (< 42 deg) budburst ~20 days earlier than cool northern valleys.
  const warmShift = Math.max(0, Math.min(22, (44 - Math.abs(latitude ?? 39)) * 2.5));
  const budStart = 78 - warmShift;
  const budFull = 112 - warmShift;
  const leaf = smooth(budStart, budFull, day) * (1 - smooth(308, 336, day));
  const autumn = smooth(272, 316, day);
  const grape = smooth(190, 232, day) * (1 - smooth(278, 294, day));
  return [leaf, autumn, grape, day];
}

// Orthonormal right-handed basis quaternion aligning local +X along the pitched vineyard row tangent and +Y nearly
// vertical so all three trunks and the trellis stake seat cleanly on hillside slopes without floating.
function vineyardRowTurn(alongX, alongZ, slopeAlong, slopeAcross) {
  const ax = vNorm(alongX, Math.max(-0.52, Math.min(0.52, slopeAlong)), alongZ);
  // Keep trunks mostly upright (subtle 22% lean with cross-slope) while staying strictly orthogonal to the pitched row.
  const acrossX = -alongZ, acrossZ = alongX;
  const upHint = vNorm(-alongX * slopeAlong * 0.25 - acrossX * slopeAcross * 0.22, 1.0, -alongZ * slopeAlong * 0.25 - acrossZ * slopeAcross * 0.22);
  const az = vNorm(...vCross(ax, upHint));
  const ay = vNorm(...vCross(az, ax));
  const trace = ax[0] + ay[1] + az[2];
  let q;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    q = [(ay[2] - az[1]) / s, (az[0] - ax[2]) / s, (ax[1] - ay[0]) / s, s / 4];
  } else if (ax[0] > ay[1] && ax[0] > az[2]) {
    const s = Math.sqrt(1 + ax[0] - ay[1] - az[2]) * 2;
    q = [s / 4, (ay[0] + ax[1]) / s, (az[0] + ax[2]) / s, (ay[2] - az[1]) / s];
  } else if (ay[1] > az[2]) {
    const s = Math.sqrt(1 + ay[1] - ax[0] - az[2]) * 2;
    q = [(ay[0] + ax[1]) / s, s / 4, (az[1] + ay[2]) / s, (az[0] - ax[2]) / s];
  } else {
    const s = Math.sqrt(1 + az[2] - ax[0] - ay[1]) * 2;
    q = [(az[0] + ax[2]) / s, (az[1] + ay[2]) / s, s / 4, (ax[1] - ay[0]) / s];
  }
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

function insidePolygon2D(fig, x, z) {
  let inside = false;
  for (let k = 0, m = fig.length >> 1, l = m - 1; k < m; l = k++) {
    const ax = fig[2 * l], az = fig[2 * l + 1], bx = fig[2 * k], bz = fig[2 * k + 1];
    if ((bz > z) !== (az > z) && x < ax + ((bx - ax) * (z - az)) / (bz - az)) inside = !inside;
  }
  return inside;
}

function minEdgeDistSq2D(fig, x, z) {
  let best = Infinity;
  for (let k = 0, m = fig.length >> 1, l = m - 1; k < m; l = k++) {
    const ax = fig[2 * l], az = fig[2 * l + 1], bx = fig[2 * k], bz = fig[2 * k + 1];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
    const ex = x - (ax + dx * t), ez = z - (az + dz * t);
    const d2 = ex * ex + ez * ez;
    if (d2 < best) best = d2;
  }
  return best;
}

function distSqToSegment2D(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
  const ex = px - (ax + dx * t), ez = pz - (az + dz * t);
  return ex * ex + ez * ez;
}

// Scans every OLD_WORLD_LAND.VINES furlong on a board and emits deterministic physical 3D vine-bay records
// aligned precisely to `across = k * VINEYARD_ROW_SPACING_M` so every row sits directly on its hoed sandy earth
// strip between the grassy vineyard alleys rendered by meadow-crops.js.
export function buildVineyardInstancesFromBoard({
  board,
  region,
  city = null,
  port = null,
  groundAt = () => 0,
  tropical = false,
  maxInstances = VINEYARD_MAX_INSTANCES,
} = {}) {
  if (!board?.figures || !board?.uses || tropical) return [];
  const ox = board.origin?.x ?? region?.x ?? 0;
  const oz = board.origin?.z ?? region?.z ?? 0;
  const bSize = board.size || 0;
  const bIndex = board.index || null;
  const bSpan = board.span ?? region?.span ?? 8192;
  const bx0 = ox - bSpan * 0.5, bz0 = oz - bSpan * 0.5;
  const bCell = bSize > 0 ? bSpan / bSize : 1;

  // Build compact road/lane/street/bridge/river exclusion segments and building/square OBBs so vineyard rows
  // never intrude onto paths, streams, plazas, quays, or house plots anywhere in the world.
  const waySegs = [];
  if (Array.isArray(board.roads)) {
    for (const road of board.roads) {
      for (let i = 1; i < road.length; i++) {
        const a = road[i - 1], b = road[i];
        waySegs.push([a[0], a[1], b[0], b[1], 5.6]);
      }
    }
  }
  if (board.lanes && board.lanes.length >= 4) {
    for (let i = 0; i + 3 < board.lanes.length; i += 4) {
      waySegs.push([ox + board.lanes[i], oz + board.lanes[i + 1], ox + board.lanes[i + 2], oz + board.lanes[i + 3], 3.6]);
    }
  }
  if (Array.isArray(board.streets)) {
    for (const st of board.streets) {
      const pts = st?.pts;
      if (!pts || pts.length < 2) continue;
      const hw = (st.kind === 'road' ? Math.max(st.hw || 3.2, 3.2) : st.kind === 'quay' ? Math.max(st.hw || 3.4, 3.4) : (st.hw || 2.2)) + 2.4;
      for (let i = 1; i < pts.length; i++) {
        waySegs.push([pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], hw]);
      }
    }
  }
  const bridges = board.bridges ?? port?.country?.bridges ?? [];
  for (const br of bridges) {
    const hl = Math.max(4, (br.length || 10) * 0.5 + 2.0);
    const hw = Math.max(br.halfWidth || 2.8, 2.8) + 2.6;
    waySegs.push([br.x - br.ux * hl, br.z - br.uz * hl, br.x + br.ux * hl, br.z + br.uz * hl, hw]);
  }
  if (Array.isArray(board.rivers)) {
    for (const river of board.rivers) {
      for (let k = 12; k < river.length; k += 12) {
        const a = k - 12;
        const half = Math.max(3.0, (river[a + 2] + river[k + 2]) * 0.5 + 4.2);
        waySegs.push([ox + river[a], oz + river[a + 1], ox + river[k], oz + river[k + 1], half]);
      }
    }
  }

  // Squares (circles) and building/lot OBBs: [cx, cz, cos, sin, hw, hd, rad]
  const squares = [];
  for (const sq of board.squares ?? []) {
    const r = (sq.mean || 6) + 3.0;
    squares.push([sq.x, sq.z, r, r * r]);
  }
  const obbs = [];
  const pushOBB = (x, z, c, s, hw, hd) => {
    obbs.push([x, z, c, s, hw, hd, Math.hypot(hw, hd)]);
  };
  for (const lot of board.lots ?? []) {
    pushOBB(lot.x, lot.z, lot.c ?? 1, lot.s ?? 0, (lot.w || 6) * 0.5 + 2.4, (lot.d || 6) * 0.5 + 2.4);
  }
  const blocks = city?.blocks;
  if (blocks?.length >= CITY_BLOCK_FLOATS) {
    for (let o = 0; o + CITY_BLOCK_FLOATS <= blocks.length; o += CITY_BLOCK_FLOATS) {
      const bx = blocks[o], bz = blocks[o + 2], yaw = blocks[o + 3], w = blocks[o + 4], d = blocks[o + 5];
      if (!(w > 0 && d > 0)) continue;
      pushOBB(bx, bz, Math.cos(yaw), Math.sin(yaw), w * 0.5 + 2.4, d * 0.5 + 2.4);
    }
  }
  for (const inst of port?.instances ?? []) {
    if (!Number.isFinite(inst?.x) || !Number.isFinite(inst?.z)) continue;
    const yaw = inst.yaw || 0;
    pushOBB(inst.x, inst.z, Math.cos(yaw), Math.sin(yaw), (inst.width || 8) * 0.5 + 2.4, (inst.length || 8) * 0.5 + 2.4);
  }
  const hasCityGround = typeof city?.groundAt === 'function';

  const blockedByBuilt = (x, z, localSegs, localSquares, localOBBs) => {
    if (hasCityGround) {
      const cg = city.groundAt(x, z);
      if (cg === CITY_GROUND.STREET || cg === CITY_GROUND.SQUARE || cg === CITY_GROUND.HOUSE || cg === CITY_GROUND.CASTLE) return true;
    }
    for (let i = 0; i < localSegs.length; i++) {
      const s = localSegs[i];
      if (distSqToSegment2D(x, z, s[0], s[1], s[2], s[3]) < s[4] * s[4]) return true;
    }
    for (let i = 0; i < localSquares.length; i++) {
      const sq = localSquares[i];
      const dx = x - sq[0], dz = z - sq[1];
      if (dx * dx + dz * dz < sq[3]) return true;
    }
    for (let i = 0; i < localOBBs.length; i++) {
      const b = localOBBs[i];
      const dx = x - b[0], dz = z - b[1];
      if (Math.abs(dx) > b[6] || Math.abs(dz) > b[6]) continue;
      const lx = dx * b[2] + dz * b[3];
      const lz = -dx * b[3] + dz * b[2];
      if (Math.abs(lx) < b[4] && Math.abs(lz) < b[5]) return true;
    }
    return false;
  };

  const clearedWoodAt = (fig, x, z) => {
    if (!bIndex || bSize <= 0) return false;
    const ci = Math.floor((x - bx0) / bCell);
    const cj = Math.floor((z - bz0) / bCell);
    if (ci < 0 || cj < 0 || ci >= bSize || cj >= bSize) return false;
    if (bIndex[cj * bSize + ci] !== 0) return false;
    return insidePolygon2D(fig, bx0 + (ci + 0.5) * bCell, bz0 + (cj + 0.5) * bCell);
  };

  const instances = [];
  const headlandSq = VINEYARD_HEADLAND_M * VINEYARD_HEADLAND_M;
  const regHalf = region?.span ? region.span * 0.495 : Infinity;
  const regX = region?.x ?? 0, regZ = region?.z ?? 0;

  for (let id = 0; id < board.uses.length; id++) {
    if (instances.length >= maxInstances) break;
    const use = board.uses[id];
    const fig = board.figures[id];
    if (!use || use.wild || use.kind !== OLD_WORLD_LAND.VINES || !fig || fig.length < 6) continue;

    // Match the exact quantized heading written into meadowGround (js/meadow-crops.js:306) so 3D rows align
    // to the centimetre with the bare sandy soil bands between grassy vineyard alleys.
    const lie = ((((use.heading || 0) % Math.PI) + Math.PI) % Math.PI) / Math.PI;
    const heading = (Math.min(255, Math.round(lie * 255)) / 255) * Math.PI;
    const alongX = Math.cos(heading), alongZ = Math.sin(heading);
    const acrossX = -alongZ, acrossZ = alongX;

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    let minV = Infinity, maxV = -Infinity;
    const m = fig.length >> 1;
    const polyUV = new Float64Array(m * 2);
    for (let k = 0; k < m; k++) {
      const px = fig[2 * k], pz = fig[2 * k + 1];
      if (px < minX) minX = px; if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;
      const u = px * alongX + pz * alongZ;
      const v = px * acrossX + pz * acrossZ;
      polyUV[2 * k] = u;
      polyUV[2 * k + 1] = v;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }

    // Filter way segments, squares, and building OBBs to this furlong's bounding box for O(1) inner checks.
    const pad = 12;
    const localSegs = waySegs.filter((s) => (
      Math.max(s[0], s[2]) >= minX - pad && Math.min(s[0], s[2]) <= maxX + pad
      && Math.max(s[1], s[3]) >= minZ - pad && Math.min(s[1], s[3]) <= maxZ + pad
    ));
    const localSquares = squares.filter((sq) => (
      sq[0] + sq[2] >= minX - 2 && sq[0] - sq[2] <= maxX + 2
      && sq[1] + sq[2] >= minZ - 2 && sq[1] - sq[2] <= maxZ + 2
    ));
    const localOBBs = obbs.filter((b) => (
      b[0] + b[6] >= minX - 2 && b[0] - b[6] <= maxX + 2
      && b[1] + b[6] >= minZ - 2 && b[1] - b[6] <= maxZ + 2
    ));

    const kStart = Math.ceil((minV + VINEYARD_HEADLAND_M) / VINEYARD_ROW_SPACING_M);
    const kEnd = Math.floor((maxV - VINEYARD_HEADLAND_M) / VINEYARD_ROW_SPACING_M);
    const hits = [];

    for (let rowK = kStart; rowK <= kEnd; rowK++) {
      if (instances.length >= maxInstances) break;
      const v = rowK * VINEYARD_ROW_SPACING_M;
      hits.length = 0;
      for (let k = 0, l = m - 1; k < m; l = k++) {
        const u0 = polyUV[2 * l], v0 = polyUV[2 * l + 1];
        const u1 = polyUV[2 * k], v1 = polyUV[2 * k + 1];
        if ((v0 <= v && v1 > v) || (v1 <= v && v0 > v)) {
          hits.push(u0 + ((v - v0) * (u1 - u0)) / (v1 - v0));
        }
      }
      if (hits.length < 2) continue;
      hits.sort((a, b) => a - b);

      for (let hi = 0; hi + 1 < hits.length; hi += 2) {
        const u0 = hits[hi] + VINEYARD_HEADLAND_M;
        const u1 = hits[hi + 1] - VINEYARD_HEADLAND_M;
        const segLen = u1 - u0;
        if (segLen < VINEYARD_BAY_LENGTH_M * 0.72) continue;

        const bayCount = Math.max(1, Math.round(segLen / VINEYARD_BAY_LENGTH_M));
        const bayStep = segLen / bayCount;
        const scaleX = Math.max(0.84, Math.min(1.14, bayStep / VINEYARD_BAY_LENGTH_M));

        for (let bi = 0; bi < bayCount; bi++) {
          if (instances.length >= maxInstances) break;
          const uMid = u0 + (bi + 0.5) * bayStep;
          const cx = alongX * uMid + acrossX * v;
          const cz = alongZ * uMid + acrossZ * v;
          if (Math.abs(cx - regX) > regHalf || Math.abs(cz - regZ) > regHalf) continue;
          if (!insidePolygon2D(fig, cx, cz)) continue;
          if (minEdgeDistSq2D(fig, cx, cz) < headlandSq * 0.55) continue;
          if (clearedWoodAt(fig, cx, cz) || blockedByBuilt(cx, cz, localSegs, localSquares, localOBBs)) continue;

          const gy = groundAt(cx, cz);
          if (!Number.isFinite(gy) || gy < 0.85) continue;
          const halfProbe = bayStep * 0.45;
          const yPrev = groundAt(cx - alongX * halfProbe, cz - alongZ * halfProbe);
          const yNext = groundAt(cx + alongX * halfProbe, cz + alongZ * halfProbe);
          const yLeft = groundAt(cx - acrossX * 0.65, cz - acrossZ * 0.65);
          const yRight = groundAt(cx + acrossX * 0.65, cz + acrossZ * 0.65);
          if (!Number.isFinite(yPrev) || !Number.isFinite(yNext) || yPrev < 0.55 || yNext < 0.55) continue;

          const slopeAlong = (yNext - yPrev) / (2 * halfProbe);
          const slopeAcross = (Number.isFinite(yRight) && Number.isFinite(yLeft)) ? (yRight - yLeft) / 1.30 : 0;
          if (Math.hypot(slopeAlong, slopeAcross) > 0.52) continue;

          const h0 = vineyardHash2i(rowK * 37 + id * 131, bi * 19 + 7);
          const h1 = vineyardHash2i(bi * 53 + id * 17, rowK * 29 + 11);
          const isStart = bi === 0;
          const isEndBay = bi === bayCount - 1 && bayCount > 1;
          const flip = isStart || (!isEndBay && h1 > 0.5);
          const dirX = flip ? -alongX : alongX;
          const dirZ = flip ? -alongZ : alongZ;
          const dirSlopeAlong = flip ? -slopeAlong : slopeAlong;
          const dirSlopeAcross = flip ? -slopeAcross : slopeAcross;
          const type = (isStart || isEndBay)
            ? (6 + (h0 > 0.5 ? 1 : 0))
            : Math.min(5, Math.floor(h0 * 6));
          const scale = scaleX * (0.94 + 0.12 * h1);

          instances.push({
            position: [cx, gy, cz],
            turn: vineyardRowTurn(dirX, dirZ, dirSlopeAlong, dirSlopeAcross),
            scale,
            type,
            seed: Math.floor(h0 * 0xffffffff) >>> 0,
            identity: h1,
          });
        }
      }
    }
  }
  return instances;
}

// GPU Continuum scene for physical 3D vineyards: rigid grounded bays cut on the GPU at the shared pixel error,
// shadow-cast into landShadows, shaded with seasonal Mediterranean phenology, and rendered beyond near range
// through 1-triangle relightable depth-aware octahedral G-buffer cards.
export function createVineyardContinuum({
  device,
  atlas,
  programs,
  view,
  frame,
  shadowUniform,
  resources,
  capacity = VINEYARD_MAX_INSTANCES,
  samples = 4,
}) {
  const heaviest = {
    clusters: Math.max(...atlas.types.map((t) => t.clusters)),
    farChunks: Math.max(...atlas.types.map((t) => t.farChunks)),
  };
  const { room } = continuumRoom([heaviest], [Math.max(1, capacity)]);
  const scene = createContinuumScene({
    device,
    atlas,
    programs,
    capacity: Math.max(1, capacity),
    room,
    view,
    frame,
    shadowUniform,
    samples,
    label: 'vineyard',
    profile: 'vineyard',
  });

  const seasonData = new Float32Array(vineyardSeasonParams(null, 39));
  const seasonBuffer = device.createBuffer({
    label: 'vineyard season',
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(seasonBuffer, 0, seasonData);

  const group1 = device.createBindGroup({
    label: 'vineyard season group',
    layout: view.pipeline.getBindGroupLayout(1),
    entries: [{ binding: 0, resource: { buffer: seasonBuffer } }],
  });
  let group0 = null;
  const rebind = (next) => {
    group0 = device.createBindGroup({
      label: 'vineyard land',
      layout: view.pipeline.getBindGroupLayout(0),
      entries: next
        .filter(([binding]) => VINEYARD_CONTINUUM_BINDINGS.includes(binding))
        .map(([binding, resource]) => ({ binding, resource })),
    });
  };
  rebind(resources);

  let activeCount = 0;
  return {
    capacity,
    get activeCount() { return activeCount; },
    rebind,
    setCalendar(dateMs, latitude = 39) {
      const next = vineyardSeasonParams(dateMs, latitude);
      if (Math.abs(next[0] - seasonData[0]) < 1e-4 && Math.abs(next[1] - seasonData[1]) < 1e-4 && Math.abs(next[2] - seasonData[2]) < 1e-4) return;
      seasonData.set(next);
      device.queue.writeBuffer(seasonBuffer, 0, seasonData);
    },
    setInstances(instances) {
      const n = Math.min(capacity, Array.isArray(instances) ? instances.length : 0);
      for (let i = 0; i < n; i++) {
        const inst = instances[i];
        scene.place(i, {
          position: inst.position,
          turn: inst.turn,
          scale: inst.scale,
          type: inst.type,
          flags: CONTINUUM_GROUNDED,
          seed: inst.seed,
          identity: inst.identity,
        });
      }
      activeCount = n;
      if (n > 0) scene.send(0, n);
      scene.setCount(n);
    },
    setWorldOffset(x = 0, z = 0) { scene.setWorldOffset(Number.isFinite(x) ? x : 0, Number.isFinite(z) ? z : 0); },
    setAim(fall) { scene.setAim(fall); },
    get hasCards() { return scene.hasCards; },
    setCards(cardAtlas, cardRenderer, cardBindings) { scene.setCards(cardAtlas, cardRenderer, cardBindings); },
    encode(pass) { if (activeCount > 0) scene.encode(pass); },
    draw(pass) { if (activeCount > 0) scene.draw(pass, group0, group1); },
    drawShadow(pass) { if (activeCount > 0) scene.drawShadow(pass); },
    continuumDraws() { return activeCount > 0 ? scene.continuumDraws() : []; },
    destroy() {
      seasonBuffer.destroy();
      scene.destroy();
    },
  };
}
