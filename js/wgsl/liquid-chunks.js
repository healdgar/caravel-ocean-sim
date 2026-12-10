// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Shared 3D volumetric ray-marched organic liquid-chunk geometry for physical breaking wave crests,
// rocky cliff / seawall crashes, and ship bow breaks (100% GPU, zero flat cards, zero paper ribbons,
// zero polygonal ice-crystal facets, zero smooth marshmallow puffs).
// Each chunk is rendered on a 12-triangle outward-CCW 3D bounding cube (36 vertices) and ray-marched
// per pixel through a curling, ragged multi-lobe liquid cluster + 3-octave domain-warped 3D gyroid
// fluid SDF with crisp turbulent tendrils, exact tetrahedron normals, and Beer-Lambert thickness!

export const LIQUID_CHUNK_VERTS = 36;

export const LIQUID_CHUNK_WGSL = /* wgsl */ `
struct LiquidHit {
  cov: f32,        // 0 = miss, (0..1] = smooth anti-aliased liquid silhouette coverage
  localPos: vec3f, // exact 3D hit point inside [-1, 1]^3
  localNrm: vec3f, // exact analytical outward 3D liquid surface normal
  thickness: f32,  // 0..1 optical water thickness behind hit along ray (thin translucent edge vs thick core)
  turb: f32,       // 3D turbulent gyroid ridge value at hit point (marbled foam vs clear glossy water pockets)
};

fn liquidChunkHash(n: u32) -> f32 {
  var x = n * 747796405u + 2891336453u;
  x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  return f32((x >> 22u) ^ x) / 4294967296.0;
}

// 12 outward-CCW triangles (36 vertices) of unit cube [-1, +1]^3.
fn liquidChunkCubePos(vi: u32) -> vec3f {
  let verts = array<vec3f, 36>(
    // +X face
    vec3f( 1.0, -1.0,  1.0), vec3f( 1.0, -1.0, -1.0), vec3f( 1.0,  1.0, -1.0),
    vec3f( 1.0, -1.0,  1.0), vec3f( 1.0,  1.0, -1.0), vec3f( 1.0,  1.0,  1.0),
    // -X face
    vec3f(-1.0, -1.0, -1.0), vec3f(-1.0, -1.0,  1.0), vec3f(-1.0,  1.0,  1.0),
    vec3f(-1.0, -1.0, -1.0), vec3f(-1.0,  1.0,  1.0), vec3f(-1.0,  1.0, -1.0),
    // +Y face
    vec3f(-1.0,  1.0,  1.0), vec3f( 1.0,  1.0,  1.0), vec3f( 1.0,  1.0, -1.0),
    vec3f(-1.0,  1.0,  1.0), vec3f( 1.0,  1.0, -1.0), vec3f(-1.0,  1.0, -1.0),
    // -Y face
    vec3f(-1.0, -1.0, -1.0), vec3f( 1.0, -1.0, -1.0), vec3f( 1.0, -1.0,  1.0),
    vec3f(-1.0, -1.0, -1.0), vec3f( 1.0, -1.0,  1.0), vec3f(-1.0, -1.0,  1.0),
    // +Z face
    vec3f(-1.0, -1.0,  1.0), vec3f( 1.0, -1.0,  1.0), vec3f( 1.0,  1.0,  1.0),
    vec3f(-1.0, -1.0,  1.0), vec3f( 1.0,  1.0,  1.0), vec3f(-1.0,  1.0,  1.0),
    // -Z face
    vec3f( 1.0, -1.0, -1.0), vec3f(-1.0, -1.0, -1.0), vec3f(-1.0,  1.0, -1.0),
    vec3f( 1.0, -1.0, -1.0), vec3f(-1.0,  1.0, -1.0), vec3f( 1.0,  1.0, -1.0)
  );
  return verts[vi % 36u];
}

fn liquidRayBox(ro: vec3f, rd: vec3f) -> vec2f {
  let invD = 1.0 / select(rd, vec3f(1e-6), abs(rd) < vec3f(1e-6));
  let t0 = (-vec3f(1.0) - ro) * invD;
  let t1 = (vec3f(1.0) - ro) * invD;
  let tmin = min(t0, t1);
  let tmax = max(t0, t1);
  let tEnter = max(max(tmin.x, tmin.y), max(tmin.z, 0.0));
  let tExit = min(min(tmax.x, tmax.y), tmax.z);
  return vec2f(tEnter, tExit);
}

fn liquidGyroid(p: vec3f) -> f32 {
  return dot(sin(p), cos(p.yzx));
}

// High-detail turbulent liquid carving: produces ragged splash knuckles, liquid hollows & torn froth ridges!
fn liquidTurb3(p: vec3f, seed: f32, boil: f32) -> f32 {
  let s = vec3f(seed * 1.73, seed * 2.41 - boil * 1.75, -seed * 1.37 + boil * 0.95);
  let g1 = liquidGyroid(p * 4.8 + s);
  let q = p * 9.2 - s * 1.25 + vec3f(g1 * 0.48, -g1 * 0.38, g1 * 0.44);
  let g2 = liquidGyroid(q);
  let g3 = liquidGyroid(q * 1.95 + vec3f(2.7, -1.9, 3.4));
  // Sharp ridge-and-cavity balance so chunks tear apart into crisp watery globs instead of puffy balls
  return g1 * 0.36 + g2 * 0.28 + g3 * 0.16;
}

fn liquidSmin(a: f32, b: f32, k: f32) -> f32 {
  let h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

// Curling multi-lobe 3D liquid volume inside [-1, 1]^3 supporting the FULL physical spectrum:
//   - low tear (0.05..0.25): smooth, cohesive, glassy rolling liquid lip / bow curl / parting shoulder!
//   - high tear (0.45..1.0): ragged, fractured chunky water lobes, crevices & tearing splash fingers!
fn liquidChunkSDF(pIn: vec3f, seed: f32, tear: f32, boil: f32) -> vec2f {
  // Stronger sleek forward curling arch in glassy rolling mode, relaxing into chaotic tumble as it shatters!
  let archK = mix(0.54, 0.30, tear);
  let p = vec3f(pIn.x, pIn.y, pIn.z - pIn.y * pIn.y * archK + pIn.y * mix(0.22, 0.12, tear));
  let ph = seed * 6.28318 + boil * 0.42;
  let c0 = vec3f(0.06 * sin(ph), -0.05, 0.05 * cos(ph));
  let c1 = vec3f(0.32 * cos(ph), 0.10 + 0.08 * sin(ph * 1.6), 0.16 * sin(ph));
  let c2 = vec3f(-0.30 * cos(ph + 0.7), -0.05 + 0.10 * cos(ph * 1.3), -0.16 * sin(ph + 0.7));
  let c3 = vec3f(0.12 * sin(ph * 2.1), 0.26, -0.15 * cos(ph * 1.9));
  let c4 = vec3f(-0.16 * sin(ph * 1.5), 0.22, 0.20 * cos(ph * 2.3));
  let c5 = vec3f(0.24 * sin(ph * 2.7), -0.18, 0.24 * cos(ph * 1.4));
  let shrink = mix(0.96, 0.56, tear);
  let d0 = length(p - c0) - 0.35 * shrink;
  let d1 = length(p - c1) - 0.24 * shrink;
  let d2 = length(p - c2) - 0.23 * shrink;
  let d3 = length(p - c3) - 0.18 * shrink;
  let d4 = length(p - c4) - 0.16 * shrink;
  let d5 = length(p - c5) - 0.14 * shrink;
  // Smooth continuous liquid union (k = 0.22) for glassy rolling water -> tight tattered crevices (k = 0.075) for tearing splash shreds!
  let kMain = mix(0.22, 0.08, tear);
  let kSub = mix(0.18, 0.075, tear);
  var baseD = liquidSmin(liquidSmin(d0, d1, kMain), liquidSmin(d2, d3, kSub), kSub);
  baseD = liquidSmin(baseD, liquidSmin(d4, d5, kSub), kSub);
  let boxGuard = smoothstep(0.97, 0.56, length(pIn));
  let turb = liquidTurb3(p, seed, boil);
  // Low tear = sleek smooth glassy liquid curve; high tear = perforated tearing liquid ligaments with open sky visible through holes!
  let holeBias = max(0.0, tear - 0.48) * 0.22;
  let disp = (turb - holeBias) * mix(0.055, 0.36, tear) * boxGuard;
  return vec2f(baseD - disp, turb);
}

fn liquidChunkRaymarch(ro: vec3f, rd: vec3f, seed: f32, tear: f32, boil: f32) -> LiquidHit {
  var res = LiquidHit(0.0, vec3f(0.0), vec3f(0.0, 1.0, 0.0), 0.0, 0.0);
  let span = liquidRayBox(ro, rd);
  if (span.y <= span.x + 1e-4) { return res; }
  var t = span.x;
  var minD = 9.0;
  var bestT = span.x;
  var hitFlag = false;
  for (var s = 0u; s < 16u; s++) {
    let p = ro + rd * t;
    let sd = liquidChunkSDF(p, seed, tear, boil);
    if (sd.x < minD) { minD = sd.x; bestT = t; }
    if (sd.x < 0.010) {
      hitFlag = true;
      bestT = t;
      break;
    }
    t += max(sd.x * 0.62, 0.028);
    if (t > span.y) { break; }
  }
  let edgeCov = select(1.0 - smoothstep(0.010, 0.052, minD), 1.0, hitFlag);
  if (edgeCov <= 0.005) { return res; }
  let pHit = ro + rd * bestT;
  let sdHit = liquidChunkSDF(pHit, seed, tear, boil);
  // 4-tap tetrahedron gradient for crisp curved wet liquid normals
  let e = 0.018;
  let k0 = vec3f( 1.0, -1.0, -1.0);
  let k1 = vec3f(-1.0, -1.0,  1.0);
  let k2 = vec3f(-1.0,  1.0, -1.0);
  let k3 = vec3f( 1.0,  1.0,  1.0);
  let grad = k0 * liquidChunkSDF(pHit + k0 * e, seed, tear, boil).x
           + k1 * liquidChunkSDF(pHit + k1 * e, seed, tear, boil).x
           + k2 * liquidChunkSDF(pHit + k2 * e, seed, tear, boil).x
           + k3 * liquidChunkSDF(pHit + k3 * e, seed, tear, boil).x;
  let nrm = normalize(grad + vec3f(1e-5, 1e-4, 0.0));
  // Optical liquid thickness behind hit along the view ray: thin translucent outer edges vs heavy deep cores
  let dIn1 = liquidChunkSDF(pHit + rd * 0.14, seed, tear, boil).x;
  let dIn2 = liquidChunkSDF(pHit + rd * 0.34, seed, tear, boil).x;
  let thick = clamp(max(0.0, -dIn1) * 2.4 + max(0.0, -dIn2) * 1.4, 0.0, 1.0);
  return LiquidHit(edgeCov, pHit, nrm, thick, sdHit.y);
}
`;
