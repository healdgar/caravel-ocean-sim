import {FRAME_WGSL,SANE_HDR} from './common.js';
import {CAMERA_MEDIUM_GUARD_WGSL} from './underwater.js';
// Bloom (dual-filter chain) and final composite with AgX tonemapping.
const FS_TRI = /* wgsl */ `
struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: VO;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}
`;

export const BLOOM_DOWN = FS_TRI + SANE_HDR + /* wgsl */ `
struct P { texel: vec4f };   // xy = 1/src size, z = first pass (karis + threshold)
// One pixel falls in two taps at most, so the rest of the 13 say how bright this place really is. The
// sun or a muzzle flash fills them and passes untouched. A single pixel far above them may be a glint
// or a mistake, and is shown as such, but it does not get to light a wide circle around itself.
const BLOOM_LONE_RATIO = 8.0;
const BLOOM_LONE_FLOOR = 1.0;
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> U: P;
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn tap(uv: vec2f) -> vec3f { return textureSampleLevel(src, samp, uv, 0.0).rgb; }
fn karis(c: vec3f) -> f32 { return 1.0 / (1.0 + luma(c) * 0.25); }
@fragment fn fs(in: VO) -> @location(0) vec4f {
  let t = U.texel.xy;
  let uv = in.uv;
  let a = tap(uv + t * vec2f(-2.0, -2.0));
  let b = tap(uv + t * vec2f(0.0, -2.0));
  let c = tap(uv + t * vec2f(2.0, -2.0));
  let d = tap(uv + t * vec2f(-2.0, 0.0));
  let e = tap(uv);
  let f = tap(uv + t * vec2f(2.0, 0.0));
  let g = tap(uv + t * vec2f(-2.0, 2.0));
  let h = tap(uv + t * vec2f(0.0, 2.0));
  let i = tap(uv + t * vec2f(2.0, 2.0));
  let j = tap(uv + t * vec2f(-1.0, -1.0));
  let k = tap(uv + t * vec2f(1.0, -1.0));
  let l = tap(uv + t * vec2f(-1.0, 1.0));
  let m = tap(uv + t * vec2f(1.0, 1.0));
  var o: vec3f;
  if (U.texel.z > 0.5) {
    var taps = array<vec3f, 13>(a, b, c, d, e, f, g, h, i, j, k, l, m);
    var lumas: array<f32, 13>;
    var top = 0.0; var second = 0.0; var total = 0.0;
    for (var n = 0u; n < 13u; n++) {
      taps[n] = saneHDR(taps[n]);
      let y = luma(taps[n]);
      lumas[n] = y; total += y;
      if (y > top) { second = top; top = y; } else if (y > second) { second = y; }
    }
    let most = max(BLOOM_LONE_FLOOR, (total - top - second) / 11.0 * BLOOM_LONE_RATIO);
    for (var n = 0u; n < 13u; n++) { taps[n] *= min(1.0, most / max(lumas[n], 1e-6)); }
    // Karis average on the first downsample to tame fireflies from sun glints
    let g0 = (taps[0] + taps[1] + taps[3] + taps[4]) * 0.25;
    let g1 = (taps[1] + taps[2] + taps[4] + taps[5]) * 0.25;
    let g2 = (taps[3] + taps[4] + taps[6] + taps[7]) * 0.25;
    let g3 = (taps[4] + taps[5] + taps[7] + taps[8]) * 0.25;
    let g4 = (taps[9] + taps[10] + taps[11] + taps[12]) * 0.25;
    let w0 = karis(g0) * 0.125; let w1 = karis(g1) * 0.125; let w2 = karis(g2) * 0.125;
    let w3 = karis(g3) * 0.125; let w4 = karis(g4) * 0.5;
    o = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);
  } else {
    let sa = saneHDR(a); let sb = saneHDR(b); let sc = saneHDR(c);
    let sd = saneHDR(d); let se = saneHDR(e); let sf = saneHDR(f);
    let sg = saneHDR(g); let sh = saneHDR(h); let si = saneHDR(i);
    let sj = saneHDR(j); let sk = saneHDR(k); let sl = saneHDR(l); let sm = saneHDR(m);
    o = se * 0.125 + (sa + sc + sg + si) * 0.03125 + (sb + sd + sf + sh) * 0.0625 + (sj + sk + sl + sm) * 0.125;
  }
  return vec4f(min(saneHDR(o), vec3f(3.0e4)), 1.0);
}
`;

export const BLOOM_UP = FS_TRI + SANE_HDR + /* wgsl */ `
override bloomFoldTent: bool = true;
struct P { texel: vec4f };   // xy = 1/src size, z = radius, w = weight
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> U: P;
fn tap(uv: vec2f) -> vec3f { return saneHDR(textureSampleLevel(src, samp, uv, 0.0).rgb); }
@fragment fn fs(in: VO) -> @location(0) vec4f {
  let t = U.texel.xy * U.texel.z;
  let uv = in.uv;
  // The 3×3 tent is separable. Include the bilinear sample's fractional
  // texel phase, then group its four 1D weights into two linear lookups.
  // This retains the kernel at odd sizes and edges while using four reads.
  if (bloomFoldTent && U.texel.z == 1.0) {
    let size = vec2f(textureDimensions(src));
    let coord = uv * size - 0.5;
    let base = floor(coord);
    let f = coord - base;
    let left = 3.0 - 2.0 * f;
    let right = 1.0 + 2.0 * f;
    let lo = (base - 0.5 + (2.0 - f) / left) / size;
    let hi = (base + 1.5 + f / right) / size;
    let weight = right * 0.25;
    let lower = mix(tap(lo), tap(vec2f(hi.x, lo.y)), weight.x);
    let upper = mix(tap(vec2f(lo.x, hi.y)), tap(hi), weight.x);
    return vec4f(min(saneHDR(mix(lower, upper, weight.y) * U.texel.w), vec3f(3.0e4)), 1.0);
  }
  var o = tap(uv) * 4.0;
  o += (tap(uv + vec2f(-t.x, 0.0)) + tap(uv + vec2f(t.x, 0.0)) + tap(uv + vec2f(0.0, -t.y)) + tap(uv + vec2f(0.0, t.y))) * 2.0;
  o += tap(uv + vec2f(-t.x, -t.y)) + tap(uv + vec2f(t.x, -t.y)) + tap(uv + vec2f(-t.x, t.y)) + tap(uv + vec2f(t.x, t.y));
  return vec4f(min(saneHDR(o * (U.texel.w / 16.0)), vec3f(3.0e4)), 1.0);
}
`;

export const COMPOSITE = FS_TRI + SANE_HDR + /* wgsl */ `
struct P { p: vec4f, q: vec4f };  // p: exposure, bloom, frame, vignette; q: saturation, contrast, warmth, 1/bloom levels
@group(0) @binding(0) var hdr: texture_2d<f32>;
@group(0) @binding(1) var bloom: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var<uniform> U: P;

fn agxContrast(x: vec3f) -> vec3f {
  let x2 = x * x;
  let x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
fn agx(v: vec3f) -> vec3f {
  let m = mat3x3f(0.842479062253094, 0.0423282422610123, 0.0423756549057051,
                  0.0784335999999992, 0.878468636469772, 0.0784336,
                  0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  let minEv = -12.47393;
  let maxEv = 4.026069;
  var x = m * max(v, vec3f(1e-10));
  x = clamp(log2(x), vec3f(minEv), vec3f(maxEv));
  x = (x - minEv) / (maxEv - minEv);
  return agxContrast(x);
}
fn agxEotf(v: vec3f) -> vec3f {
  let mi = mat3x3f(1.19687900512017, -0.0528968517574562, -0.0529716355144438,
                   -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
                   -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  return mi * v;
}
fn agxLook(v: vec3f, sat: f32, power: f32) -> vec3f {
  let l = dot(v, vec3f(0.2126, 0.7152, 0.0722));
  let p = pow(max(v, vec3f(0.0)), vec3f(power));
  return l + sat * (p - l);
}
fn ign(p: vec2f) -> f32 { return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715)))); }

@fragment fn fs(in: VO) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(hdr));
  let pc = vec2i(in.pos.xy);
  var c = textureLoad(hdr, pc, 0).rgb;
  c = saneHDR(c);
  if (U.p.y > 0.0) {
    let b = saneHDR(textureSampleLevel(bloom, samp, in.uv, 0.0).rgb) * U.q.w;
    c = mix(c, b, U.p.y);
  }
  let expFinite = (U.p.x == U.p.x) && ((bitcast<u32>(U.p.x) & 0x7fffffffu) < 0x7f800000u) && U.p.x > 0.0;
  let expScale = select(1.0, clamp(U.p.x, 1e-4, 1e4), expFinite);
  c *= expScale;
  // subtle vignette
  let d = (in.uv - 0.5) * vec2f(dims.x / dims.y, 1.0);
  c *= 1.0 - U.p.w * dot(d, d);
  c *= vec3f(1.0 + U.q.z, 1.0, 1.0 - U.q.z);
  // film/sensor-like highlight desaturation: very bright glints and the sun go towards white
  let lum = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  c = mix(c, vec3f(lum), smoothstep(0.7, 6.0, lum) * 0.55);
  var o = agx(c);
  o = agxLook(o, U.q.x, U.q.y);
  o = agxEotf(o);
  // Static spatial triangular IGN dither against 8-bit sky banding (zero per-frame temporal shimmer on still shadows)
  let n = ign(in.pos.xy) + ign(in.pos.xy * 1.37 + 17.0) - 1.0;
  o += n / 255.0;
  let oFinite = all(o == o) && all((bitcast<vec3u>(o) & vec3u(0x7fffffffu)) < vec3u(0x7f800000u));
  return vec4f(select(vec3f(0.0), clamp(o, vec3f(0.0), vec3f(1.0)), oFinite), 1.0);
}
`;

// Select with the current GPU eye-height probe, not last frame's asynchronous
// host readback. Only the first bloom level and final composite need this
// variant; other levels retain their original pipeline and binding layout.
export function createUnderwaterPost(source,kind){
  let binding,pattern,replacement;
  if(kind==='bloom'){
    binding=3;
    pattern=/return\s+textureSampleLevel\s*\(\s*src\s*,\s*samp\s*,\s*uv\s*,\s*0\.0\s*\)\s*\.rgb\s*;/;
    replacement='if(!postCameraScalarFinite(postCameraSea[9])||!postCameraScalarFinite(postFrame.camPos.y)){return textureSampleLevel(airHDR,samp,uv,0.0).rgb;}if(postCameraSea[9]-postFrame.camPos.y<=.005){return textureSampleLevel(airHDR,samp,uv,0.0).rgb;}return textureSampleLevel(src,samp,uv,0.0).rgb;';
  }else if(kind==='composite'){
    binding=4;
    pattern=/var\s+c\s*=\s*textureLoad\s*\(\s*hdr\s*,\s*pc\s*,\s*0\s*\)\s*\.rgb\s*;/;
    replacement='var c:vec3f;if(postCameraSea[9]-postFrame.camPos.y<=.005){c=textureLoad(airHDR,pc,0).rgb;}else{c=applyCameraMedium(textureLoad(airHDR,pc,0).rgb,textureLoad(hdr,pc,0).rgb);}';
  }else throw new Error('Unknown underwater post pass');
  if(!pattern.test(source))throw new Error('Unrecognized underwater post source');
  source=source.replace(pattern,replacement);
  return FRAME_WGSL+source+`
@group(0)@binding(${binding})var airHDR:texture_2d<f32>;
@group(0)@binding(${binding+1})var<uniform>postFrame:Frame;
@group(0)@binding(${binding+2})var<storage,read>postCameraSea:array<f32,16>;
`+CAMERA_MEDIUM_GUARD_WGSL;
}
