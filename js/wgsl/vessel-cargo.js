// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// 1-pass GPU compute shader placing shipboard deck fittings, dynamic provision stores
// (water butts, salt-beef casks), and hold/deck trade cargo (crates, grain sacks, cloth bales,
// barrels, amphorae) for the player vessel and nearby AI trade vessels straight into the shared
// prop-continuum ContinuumRecord buffer (AGENTS.md rules 1-3: physical models, GPU compute,
// zero per-frame CPU prop loops, zero discard).
import { CONTINUUM_RECORD_WGSL } from './continuum-cut.js';
import { CONTINUUM_KIND } from '../continuum-format.js';

export const VESSEL_CARGO_MAX_HULLS = 24;
export const VESSEL_CARGO_MAX_SLOTS = 512;
export const VESSEL_CARGO_HULL_FLOATS = 16; // origin+active(4), quat(4), scale+provFill(4), cargoFill+mask+flags+seed(4)
export const VESSEL_CARGO_SLOT_FLOATS = 8;  // localPos+scale(4), localYaw+propType+packedMeta+threshold(4)

// Cargo categories packed into slot.slotInfo.z bits 8..15:
//   0 = fixed shipboard fitting (always visible while hull is active & afloat)
//   1 = voyage provision store (visible when hull.scaleProv.w >= threshold)
//   2 = trade cargo (visible when hull.cargoMeta.x >= threshold; type adapts to live commodity mask)
export const VESSEL_CARGO_CAT = Object.freeze({ FITTING: 0, PROVISION: 1, CARGO: 2 });

export const VESSEL_CARGO_GPU_RECORD_FLAG = 0x80000000;

export function vesselCargoPlaceWGSL({ propIds }) {
  const barrelId = propIds['oak-barrel'] >>> 0;
  const crateId = propIds['cargo-crate'] >>> 0;
  const sacksId = propIds['grain-sacks'] >>> 0;
  const amphoraId = propIds['water-amphora'] >>> 0;
  const baleId = propIds['cloth-bale'] >>> 0;
  return CONTINUUM_RECORD_WGSL + /* wgsl */`
struct VesselCargoParams {
  slotCount: u32,
  slotOffset: u32,
  _pad0: u32,
  _pad1: u32,
  worldOffX: f32,
  worldOffZ: f32,
  tradeOffX: f32,
  tradeOffZ: f32,
};

struct VesselCargoHull {
  originActive: vec4f, // xyz: hull origin in world space (before subtracting worldOffset), w: >0.5 active
  quat: vec4f,         // unit quaternion rotating hull-local +X(stbd), +Y(up), +Z(aft) into world space
  scaleProv: vec4f,    // xyz: design-to-metre scale, w: provisionFill in [0, 1]
  cargoFill: f32,      // cargoFill in [0, 1]
  cargoMask: u32,      // 4-bit commodity class mask (native u32)
  flags: u32,          // bit 31 = read live GPU wave pose from tradeRecords[flags & 0x7fffffffu]
  hullSeed: u32,       // deterministic per-hull seed (native u32)
};

struct VesselCargoSlot {
  localPosScale: vec4f, // xyz: hull design coords, w: scale multiplier
  localYaw: f32,        // local yaw around +Y (rad)
  defaultType: u32,     // default prop continuum type id (native u32)
  packedMeta: u32,      // hullIdx | (cat << 8u) | (variant << 16u) — native u32 (zero Metal f32 subnormal FTZ!)
  threshold: f32,       // visibility fill threshold in [0, 1]
};

@group(0) @binding(0) var<uniform> params: VesselCargoParams;
@group(0) @binding(1) var<storage, read> hulls: array<VesselCargoHull>;
@group(0) @binding(2) var<storage, read> slots: array<VesselCargoSlot>;
@group(0) @binding(3) var<storage, read_write> records: array<ContinuumRecord>;
@group(0) @binding(4) var<storage, read> tradeRecords: array<ContinuumRecord>;

fn vcQuatRotate(q: vec4f, v: vec3f) -> vec3f {
  let t = 2.0 * cross(q.xyz, v);
  return v + q.w * t + cross(q.xyz, t);
}

fn vcQuatMul(a: vec4f, b: vec4f) -> vec4f {
  return vec4f(
    a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
  );
}

fn vcSelectCargoProp(defaultType: u32, mask: u32, slotIdx: u32) -> u32 {
  if (mask == 0u) {
    return defaultType;
  }
  // Collect up to 4 active commodity classes from bitfield:
  //   bit 0: grain/flour (grain-sacks)
  //   bit 1: wine/oil/provisions (oak-barrel / water-amphora)
  //   bit 2: cloth/wool/silk (cloth-bale)
  //   bit 3: spices/sugar/timber/ironware (cargo-crate)
  var choices: array<u32, 4>;
  var n: u32 = 0u;
  if ((mask & 1u) != 0u) { choices[n] = ${sacksId}u; n += 1u; }
  if ((mask & 2u) != 0u) { choices[n] = select(${barrelId}u, ${amphoraId}u, (slotIdx & 3u) == 3u); n += 1u; }
  if ((mask & 4u) != 0u) { choices[n] = ${baleId}u; n += 1u; }
  if ((mask & 8u) != 0u) { choices[n] = ${crateId}u; n += 1u; }
  if (n == 0u) {
    return defaultType;
  }
  return choices[slotIdx % n];
}

@compute @workgroup_size(64)
fn vesselCargoPlace(@builtin(global_invocation_id) gid: vec3u) {
  let outIdx = gid.x;
  if (outIdx >= params.slotCount) { return; }
  let i = params.slotOffset + outIdx;
  if (i >= arrayLength(&slots)) { return; }
  let s = slots[i];
  let packed = s.packedMeta;
  let hullIdx = packed & 0xffu;
  let cat = (packed >> 8u) & 0xffu;
  let variant = (packed >> 16u) & 0xffu;

  var visible = hullIdx < ${VESSEL_CARGO_MAX_HULLS}u;
  var h: VesselCargoHull;
  if (visible) {
    h = hulls[hullIdx];
    visible = h.originActive.w > 0.5;
  }
  if (visible) {
    if (cat == 1u) {
      visible = h.scaleProv.w >= s.threshold;
    } else if (cat == 2u) {
      visible = h.cargoFill >= s.threshold;
    }
  }

  let defaultType = s.defaultType;
  let mask = h.cargoMask;
  let propType = select(defaultType, vcSelectCargoProp(defaultType, mask, i + variant), cat == 2u);

  var pos = vec3f(0.0, -9999.0, 0.0);
  var turn = vec4f(0.0, 0.0, 0.0, 1.0);
  var flags = CONTINUUM_SEA | CONTINUUM_GONE;
  if (visible) {
    // Pull live GPU wave-hydrostatic heave, orbital surge/sway, broaching yaw, pitch, and roll directly
    // from tradeVessels' ContinuumRecord buffer so deck/hold cargo rolls 1:1 with every rolling ship!
    var hullOrigin = h.originActive.xyz;
    var hullQuat = h.quat;
    if ((h.flags & 0x80000000u) != 0u) {
      let tvSlot = h.flags & 0x7fffffffu;
      if (tvSlot < arrayLength(&tradeRecords)) {
        let tvRec = tradeRecords[tvSlot];
        let tq = tvRec.turn;
        if (dot(tq, tq) > 1e-6) {
          hullOrigin = vec3f(tvRec.place.x + params.tradeOffX, tvRec.place.y, tvRec.place.z + params.tradeOffZ);
          hullQuat = normalize(tq);
        }
      }
    }
    let pLocal = s.localPosScale.xyz * h.scaleProv.xyz;
    let worldPos = hullOrigin + vcQuatRotate(hullQuat, pLocal);
    pos = vec3f(worldPos.x - params.worldOffX, worldPos.y, worldPos.z - params.worldOffZ);
    let halfYaw = 0.5 * s.localYaw;
    let qLocal = vec4f(0.0, sin(halfYaw), 0.0, cos(halfYaw));
    turn = normalize(vcQuatMul(hullQuat, qLocal));
    // Keep player vessel (hullIdx == 0) sharp under the scene triangle budget.
    flags = CONTINUUM_SEA | select(0u, CONTINUUM_IMPORTANT_FLAG, hullIdx == 0u);
  }

  var rec: ContinuumRecord;
  rec.place = vec4f(pos, max(0.05, s.localPosScale.w));
  rec.turn = turn;
  rec.tag = vec4u((propType & 0xffffu) | (${CONTINUUM_KIND.RIGID}u << CONTINUUM_KIND_SHIFT) | flags, 0u, (i + 8192u) ^ h.hullSeed, 0u);
  // Keep spare.x == 0u so propContinuumVarying's hot-shot glow channel is strictly zero on all cargo props.
  rec.spare = vec4u(0u, hullIdx, cat, variant);
  records[outIdx] = rec;
}
`;
}
