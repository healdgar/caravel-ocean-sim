// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// GPU compute CDLOD ocean quadtree patch selector (AGENTS.md rules 2 & 3):
// replaces CPU recursive quadtree traversal, sorting, and per-frame instance buffer uploads with a single
// 128-lane GPU compute pass driven continuously by the shared continuum pixel-error scalar (no discrete
// min-level switches). Writes compacted front-to-back ocean patch instances and one drawIndexedIndirect
// record consumed identically by both the ocean depth prepass, the ocean shading pass, and the GPU census.
import { CONTINUUM_BASE_PIXEL_ERROR } from './continuum-core.js';

const OCEAN_CDLOD_REF_FOCAL = 1117 / (2 * Math.tan(Math.PI / 6)); // 1117 px @ 60 deg FOV baseline (~967.35 px)

// Continuous projected screen-space error range for LOD 0 (in metres), shared by both GPU CDLOD selection
// and F.lodP.x in js/wgsl/ocean.js so patch splitting and seam morphing [0.8*R, R] match seamlessly at every
// resolution, FOV (including spyglass), and shared continuum pixel-error scalar without discrete LOD pops.
export function oceanCDLODBaseRange({ baseRange = 16, screenHeight = 1117, fovY = Math.PI / 3, pixelError = CONTINUUM_BASE_PIXEL_ERROR } = {}) {
  const safeH = Math.max(120, Number.isFinite(screenHeight) ? screenHeight : 1117);
  const safeFov = Math.max(0.05, Math.min(2.8, Number.isFinite(fovY) ? fovY : Math.PI / 3));
  const focal = safeH / (2 * Math.tan(safeFov * 0.5));
  const coarsening = Math.max(0.5, (Number.isFinite(pixelError) ? pixelError : CONTINUUM_BASE_PIXEL_ERROR) / CONTINUUM_BASE_PIXEL_ERROR);
  const scaled = baseRange * (focal / OCEAN_CDLOD_REF_FOCAL) / coarsening;
  return Math.max(1.5, Math.min(64.0, scaled));
}

export const OCEAN_CDLOD_WGSL = /* wgsl */`
struct OceanCdlodConfig {
  cam: vec4f,             // cam.xyz, tideY
  bounds: vec4f,          // HB, XB, baseRange (R0), maxDist
  grid: vec4u,            // lods, maxNodes, grid, indexCount
  leaf: vec4f,            // leafSize, 0, 0, 0
  planes: array<vec4f, 4>,// 4 side frustum planes (camera-relative)
};

@group(0) @binding(0) var<uniform> cfg: OceanCdlodConfig;
@group(0) @binding(1) var<storage, read_write> queueA: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> queueB: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> outInstances: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> indirectDraw: array<u32>;

var<workgroup> oceanQRead: u32;
var<workgroup> oceanQWrite: atomic<u32>;
var<workgroup> oceanOutCount: atomic<u32>;

fn oceanSphereHit(x0: f32, z0: f32, size: f32, r: f32) -> bool {
  let dx = max(max(x0 - cfg.cam.x, 0.0), cfg.cam.x - (x0 + size));
  let dz = max(max(z0 - cfg.cam.z, 0.0), cfg.cam.z - (z0 + size));
  let ty = cfg.cam.w;
  let hb = cfg.bounds.x;
  let dy = max(max(ty - hb - cfg.cam.y, 0.0), cfg.cam.y - (ty + hb));
  return dx * dx + dy * dy + dz * dz <= r * r;
}

fn oceanInFrustum(x0: f32, z0: f32, size: f32) -> bool {
  let xb = cfg.bounds.y;
  let hb = cfg.bounds.x;
  let ty = cfg.cam.w;
  let minx = x0 - xb - cfg.cam.x;
  let maxx = x0 + size + xb - cfg.cam.x;
  let minz = z0 - xb - cfg.cam.z;
  let maxz = z0 + size + xb - cfg.cam.z;
  let miny = ty - hb - cfg.cam.y;
  let maxy = ty + hb - cfg.cam.y;
  for (var p = 0u; p < 4u; p++) {
    let pl = cfg.planes[p];
    let px = select(minx, maxx, pl.x > 0.0);
    let py = select(miny, maxy, pl.y > 0.0);
    let pz = select(minz, maxz, pl.z > 0.0);
    if (pl.x * px + pl.y * py + pl.z * pz + pl.w < 0.0) {
      return false;
    }
  }
  return true;
}

fn oceanEmit(node: vec4f, maxNodes: u32) {
  let at = atomicAdd(&oceanOutCount, 1u);
  if (at < maxNodes) {
    outInstances[at] = node;
  }
}

@compute @workgroup_size(128)
fn oceanCdlodSelect(@builtin(local_invocation_index) lane: u32) {
  let lods = i32(cfg.grid.x);
  let maxNodes = min(cfg.grid.y, arrayLength(&outInstances));
  let maxQueue = min(arrayLength(&queueA), arrayLength(&queueB));
  let r0 = cfg.bounds.z;
  let maxDist = cfg.bounds.w;

  if (lane == 0u) {
    atomicStore(&oceanOutCount, 0u);
    atomicStore(&oceanQWrite, 0u);
    let top = lods - 1;
    let ts = cfg.leaf.x * exp2(f32(top));
    let ix0 = i32(floor((cfg.cam.x - maxDist) / ts));
    let ix1 = i32(floor((cfg.cam.x + maxDist) / ts));
    let iz0 = i32(floor((cfg.cam.z - maxDist) / ts));
    let iz1 = i32(floor((cfg.cam.z + maxDist) / ts));
    var rootCount = 0u;
    var rootD2: array<f32, 64>;
    for (var zi = iz0; zi <= iz1; zi++) {
      for (var xi = ix0; xi <= ix1; xi++) {
        if (rootCount >= 64u || rootCount >= maxQueue) { break; }
        let rx = f32(xi) * ts;
        let rz = f32(zi) * ts;
        let dx = rx + ts * 0.5 - cfg.cam.x;
        let dz = rz + ts * 0.5 - cfg.cam.z;
        let d2 = dx * dx + dz * dz;
        // Insertion sort small root list nearest-first
        var pos = rootCount;
        while (pos > 0u && rootD2[pos - 1u] > d2) {
          queueA[pos] = queueA[pos - 1u];
          rootD2[pos] = rootD2[pos - 1u];
          pos--;
        }
        queueA[pos] = vec4f(rx, rz, ts, f32(top));
        rootD2[pos] = d2;
        rootCount++;
      }
    }
    oceanQRead = rootCount;
  }

  var ping = false;
  for (var lod = lods - 1; lod >= 0; lod--) {
    storageBarrier();
    workgroupBarrier();
    let n = oceanQRead;
    if (lane == 0u) {
      atomicStore(&oceanQWrite, 0u);
    }
    workgroupBarrier();

    let rangeSelf = select(r0 * exp2(f32(lod)), max(r0 * exp2(f32(lod)), maxDist), lod == lods - 1);
    let rangeChild = r0 * exp2(f32(max(lod - 1, 0)));
    for (var idx = lane; idx < n; idx += 128u) {
      let node = select(queueA[idx], queueB[idx], ping);
      let x0 = node.x;
      let z0 = node.y;
      let size = node.z;
      if (!oceanSphereHit(x0, z0, size, rangeSelf)) { continue; }
      if (!oceanSphereHit(x0, z0, size, maxDist) || !oceanInFrustum(x0, z0, size)) { continue; }
      let used = atomicLoad(&oceanOutCount) + atomicLoad(&oceanQWrite);
      let canSplit = lod > 0 && (used + 64u <= maxNodes) && oceanSphereHit(x0, z0, size, rangeChild);
      if (!canSplit) {
        oceanEmit(vec4f(x0, z0, size, f32(lod)), maxNodes);
        continue;
      }
      let h = size * 0.5;
      let firstX = select(0u, 1u, cfg.cam.x >= x0 + h);
      let firstZ = select(0u, 2u, cfg.cam.z >= z0 + h);
      let childLod = f32(lod - 1);
      for (var k = 0u; k < 4u; k++) {
        var ci = firstX | firstZ;
        if (k == 1u) { ci = (firstX ^ 1u) | firstZ; }
        else if (k == 2u) { ci = firstX | (firstZ ^ 2u); }
        else if (k == 3u) { ci = (firstX ^ 1u) | (firstZ ^ 2u); }
        let nx = x0 + f32(ci & 1u) * h;
        let nz = z0 + f32(ci >> 1u) * h;
        if (oceanSphereHit(nx, nz, h, rangeChild)) {
          let qAt = atomicAdd(&oceanQWrite, 1u);
          if (qAt < maxQueue) {
            let child = vec4f(nx, nz, h, childLod);
            if (ping) { queueA[qAt] = child; } else { queueB[qAt] = child; }
          }
        } else if (oceanSphereHit(nx, nz, h, maxDist) && oceanInFrustum(nx, nz, h)) {
          oceanEmit(vec4f(nx, nz, h, childLod), maxNodes);
        }
      }
    }

    storageBarrier();
    workgroupBarrier();
    if (lane == 0u) {
      oceanQRead = min(atomicLoad(&oceanQWrite), maxQueue);
    }
    ping = !ping;
  }

  storageBarrier();
  workgroupBarrier();
  // Reverse emitted patches in-place so finest near-camera patches (lod 0..2, pushed last) draw FIRST
  // for optimal hardware Early-Z rejection in the depth prepass and shading pass.
  let total = min(atomicLoad(&oceanOutCount), maxNodes);
  let half = total >> 1u;
  for (var i = lane; i < half; i += 128u) {
    let j = total - 1u - i;
    let tmp = outInstances[i];
    outInstances[i] = outInstances[j];
    outInstances[j] = tmp;
  }
  storageBarrier();
  workgroupBarrier();
  if (lane == 0u) {
    indirectDraw[0] = cfg.grid.w;
    indirectDraw[1] = total;
    indirectDraw[2] = 0u;
    indirectDraw[3] = 0u;
    indirectDraw[4] = 0u;
  }
}
`;

export function createOceanCDLOD({ device, maxNodes = 8192, lods = 17, leaf = 2.0, grid = 32, maxDist = 160000 }) {
  const B = GPUBufferUsage;
  const indexCount = grid * grid * 6;
  const queueBytes = maxNodes * 16;
  const configBuffer = device.createBuffer({ label: 'ocean cdlod config', size: 128, usage: B.UNIFORM | B.COPY_DST });
  const queueA = device.createBuffer({ label: 'ocean cdlod queue A', size: queueBytes, usage: B.STORAGE });
  const queueB = device.createBuffer({ label: 'ocean cdlod queue B', size: queueBytes, usage: B.STORAGE });
  const instanceBuffer = device.createBuffer({ label: 'ocean cdlod instances', size: queueBytes, usage: B.STORAGE | B.VERTEX | B.COPY_SRC });
  const indirectBuffer = device.createBuffer({ label: 'ocean cdlod indirect', size: 20, usage: B.STORAGE | B.INDIRECT | B.COPY_SRC | B.COPY_DST });
  device.queue.writeBuffer(indirectBuffer, 0, new Uint32Array([indexCount, 0, 0, 0, 0]));

  const module = device.createShaderModule({ label: 'ocean cdlod select', code: OCEAN_CDLOD_WGSL });
  const pipeline = device.createComputePipeline({
    label: 'ocean cdlod select',
    layout: 'auto',
    compute: { module, entryPoint: 'oceanCdlodSelect' },
  });
  const bindGroup = device.createBindGroup({
    label: 'ocean cdlod select',
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: configBuffer } },
      { binding: 1, resource: { buffer: queueA } },
      { binding: 2, resource: { buffer: queueB } },
      { binding: 3, resource: { buffer: instanceBuffer } },
      { binding: 4, resource: { buffer: indirectBuffer } },
    ],
  });

  const cfgBuf = new ArrayBuffer(128);
  const cfgF = new Float32Array(cfgBuf);
  const cfgU = new Uint32Array(cfgBuf);

  return {
    instanceBuffer,
    indirectBuffer,
    indexCount,
    grid,
    update({ cam, viewProj, tideY = 0, swellHs = 0, windSpeed = 0, choppy = 1, baseRange = 16, maxNodes: capNodes = maxNodes }) {
      const hb = 4 + 2 * swellHs + 0.025 * windSpeed * windSpeed;
      const xb = Math.max(4, hb * choppy * 0.65);
      cfgF[0] = cam.x; cfgF[1] = cam.y; cfgF[2] = cam.z; cfgF[3] = tideY;
      cfgF[4] = hb; cfgF[5] = xb; cfgF[6] = baseRange; cfgF[7] = maxDist;
      cfgU[8] = lods; cfgU[9] = Math.max(64, Math.min(maxNodes, capNodes | 0)); cfgU[10] = grid; cfgU[11] = indexCount;
      cfgF[12] = leaf; cfgF[13] = 0; cfgF[14] = 0; cfgF[15] = 0;
      for (let i = 0; i < 4; i++) {
        const r = i >> 1, s = (i & 1) ? -1 : 1;
        const o = 16 + i * 4;
        cfgF[o] = viewProj[3] + s * viewProj[r];
        cfgF[o + 1] = viewProj[7] + s * viewProj[4 + r];
        cfgF[o + 2] = viewProj[11] + s * viewProj[8 + r];
        cfgF[o + 3] = viewProj[15] + s * viewProj[12 + r];
      }
      device.queue.writeBuffer(configBuffer, 0, cfgBuf);
    },
    encode(pass) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(1);
    },
    destroy() {
      configBuffer.destroy();
      queueA.destroy();
      queueB.destroy();
      instanceBuffer.destroy();
      indirectBuffer.destroy();
    },
  };
}
