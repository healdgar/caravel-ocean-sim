// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Pillar 6: Motion-Vector Temporal Anti-Aliasing (TAA / TSR) with 8-sample Halton(2,3)
// sub-pixel projection jitter, ping-pong HDR history buffers, YCoCg variance clipping,
// and FidelityFX RCAS contrast-adaptive sharpening.
import { boatRotate } from './boat.js';
import { requestOnce } from './gpu-program-cache.js';
import { TAA_MAX_VESSELS, createTAAResolveWGSL, createTAASharpenWGSL } from './wgsl/temporal-aa.js';

const TAA_MOTION_FLOATS = 4 + TAA_MAX_VESSELS * 32;
const TAA_MOTION_BYTES = TAA_MOTION_FLOATS * 4;
const TAA_D2R = Math.PI / 180;

// 8-sample centered Halton(2, 3) sub-pixel jitter sequence scaled by 0.55x so native 4x MSAA
// keeps textures razor-crisp on gently rolling decks and pans while eliminating edge/specular shimmer.
export const TAA_JITTER_SCALE = 0.55;
export const TAA_HALTON_8 = Object.freeze([
  Object.freeze([(0.500000 - 0.5) * TAA_JITTER_SCALE, (0.333333 - 0.5) * TAA_JITTER_SCALE]),
  Object.freeze([(0.250000 - 0.5) * TAA_JITTER_SCALE, (0.666667 - 0.5) * TAA_JITTER_SCALE]),
  Object.freeze([(0.750000 - 0.5) * TAA_JITTER_SCALE, (0.111111 - 0.5) * TAA_JITTER_SCALE]),
  Object.freeze([(0.125000 - 0.5) * TAA_JITTER_SCALE, (0.444444 - 0.5) * TAA_JITTER_SCALE]),
  Object.freeze([(0.625000 - 0.5) * TAA_JITTER_SCALE, (0.777778 - 0.5) * TAA_JITTER_SCALE]),
  Object.freeze([(0.375000 - 0.5) * TAA_JITTER_SCALE, (0.222222 - 0.5) * TAA_JITTER_SCALE]),
  Object.freeze([(0.875000 - 0.5) * TAA_JITTER_SCALE, (0.555556 - 0.5) * TAA_JITTER_SCALE]),
  Object.freeze([(0.062500 - 0.5) * TAA_JITTER_SCALE, (0.888889 - 0.5) * TAA_JITTER_SCALE]),
]);

export function taaJitterPixels(frameIndex) {
  const idx = ((frameIndex | 0) & 7);
  return TAA_HALTON_8[idx];
}

// Applies sub-pixel jitter (jx, jy in pixels) to a reverse-Z WebGPU projection matrix where
// proj[11] = -1 (so clip.w = -viewZ and column 2 shifts NDC by -proj[8], -proj[9]).
export function applyTAAProjectionJitter(outProj, baseProj, jx, jy, width, height) {
  outProj.set(baseProj);
  if (width > 0 && height > 0) {
    outProj[8] = baseProj[8] - (jx * 2.0) / width;
    outProj[9] = baseProj[9] + (jy * 2.0) / height;
  }
  return outProj;
}

export function requestTAAPipelines({ device, shader, samples = 4 }) {
  return requestOnce(device, `temporal-aa:${samples}`, async () => {
    const [resolveMod, sharpenMod] = await Promise.all([
      shader(createTAAResolveWGSL({ samples }), 'TAA resolve'),
      shader(createTAASharpenWGSL(), 'TAA RCAS sharpen'),
    ]);
    const [resolvePipe, sharpenPipe] = await Promise.all([
      device.createComputePipelineAsync({
        label: 'TAA: motion-vector YCoCg resolve',
        layout: 'auto',
        compute: { module: resolveMod, entryPoint: 'taaResolve' },
      }),
      device.createComputePipelineAsync({
        label: 'TAA: FidelityFX RCAS sharpen',
        layout: 'auto',
        compute: { module: sharpenMod, entryPoint: 'taaSharpen' },
      }),
    ]);
    return { resolvePipe, sharpenPipe };
  });
}

export async function createTemporalAA({ device, shader, frameUBO, format = 'rgba16float', samples = 4 }) {
  const { resolvePipe, sharpenPipe } = await requestTAAPipelines({ device, shader, samples });
  const B = GPUBufferUsage, T = GPUTextureUsage;

  // TAAParams: mat4x4f (16 floats) + prevCamPos (4) + dims (4) + tuning (4) = 28 floats = 112 bytes.
  const paramsBuf = device.createBuffer({ label: 'TAA params', size: 112, usage: B.UNIFORM | B.COPY_DST });
  const paramsData = new Float32Array(28);
  // TAAMotion: counts (vec4u) + up to TAA_MAX_VESSELS previous/current rigid GPU vessel transforms.
  const motionBuf = device.createBuffer({ label: 'TAA vessel motion', size: TAA_MOTION_BYTES, usage: B.UNIFORM | B.COPY_DST });
  const motionData = new ArrayBuffer(TAA_MOTION_BYTES);
  const motionU32 = new Uint32Array(motionData);
  const motionF32 = new Float32Array(motionData);
  const basisR = new Float32Array(3), basisU = new Float32Array(3), basisF = new Float32Array(3);
  let prevVessels = new Map();
  let nextVessels = new Map();
  const tvScratch = [];
  const linSamp = device.createSampler({
    label: 'TAA history linear',
    magFilter: 'linear',
    minFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
  });

  const prevViewProj = new Float32Array(16);
  let prevCamX = 0, prevCamY = 0, prevCamZ = 0, prevFovY = 1.0;
  let width = 0, height = 0;
  let lastHdrView = null, lastDepthView = null;
  let historyTex = [null, null], historyView = [null, null];
  let depthHistTex = [null, null], depthHistView = [null, null];
  let rcasTex = null, rcasView = null;
  let resolveGroups = [null, null], sharpenGroups = [null, null];

  let ping = 0;
  let historyValid = false;
  let enabled = true;
  let staticAlpha = 0.24;
  let motionAlpha = 0.62;
  let sharpness = 0.42;
  let lastJitter = [0, 0];
  let destroyed = false;

  const disposeTargets = () => {
    historyTex[0]?.destroy(); historyTex[1]?.destroy();
    depthHistTex[0]?.destroy(); depthHistTex[1]?.destroy();
    rcasTex?.destroy();
    historyTex = [null, null]; historyView = [null, null];
    depthHistTex = [null, null]; depthHistView = [null, null];
    rcasTex = rcasView = null;
    resolveGroups = [null, null]; sharpenGroups = [null, null];
    prevVessels.clear();
    historyValid = false;
  };

  const ensureTargets = () => {
    if (destroyed || !enabled || !width || !height || !lastHdrView || !lastDepthView || resolveGroups[0]) return;
    const histUsage = T.TEXTURE_BINDING | T.STORAGE_BINDING;
    historyTex = [
      device.createTexture({ label: 'TAA history 0', size: [width, height], format, usage: histUsage }),
      device.createTexture({ label: 'TAA history 1', size: [width, height], format, usage: histUsage }),
    ];
    historyView = [historyTex[0].createView(), historyTex[1].createView()];
    depthHistTex = [
      device.createTexture({ label: 'TAA depth history 0', size: [width, height], format: 'r32float', usage: histUsage }),
      device.createTexture({ label: 'TAA depth history 1', size: [width, height], format: 'r32float', usage: histUsage }),
    ];
    depthHistView = [depthHistTex[0].createView(), depthHistTex[1].createView()];
    rcasTex = device.createTexture({ label: 'TAA RCAS out', size: [width, height], format, usage: T.STORAGE_BINDING | T.COPY_SRC });
    rcasView = rcasTex.createView();

    for (let cur = 0; cur < 2; cur++) {
      const prev = cur ^ 1;
      resolveGroups[cur] = device.createBindGroup({
        label: `TAA resolve ${cur}`,
        layout: resolvePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: frameUBO } },
          { binding: 1, resource: { buffer: paramsBuf } },
          { binding: 2, resource: lastHdrView },
          { binding: 3, resource: historyView[prev] },
          { binding: 4, resource: lastDepthView },
          { binding: 5, resource: linSamp },
          { binding: 6, resource: historyView[cur] },
          { binding: 7, resource: depthHistView[prev] },
          { binding: 8, resource: depthHistView[cur] },
          { binding: 9, resource: { buffer: motionBuf } },
        ],
      });
      sharpenGroups[cur] = device.createBindGroup({
        label: `TAA sharpen ${cur}`,
        layout: sharpenPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramsBuf } },
          { binding: 1, resource: historyView[cur] },
          { binding: 2, resource: rcasView },
        ],
      });
    }
    ping = 0;
    historyValid = false;
  };

  return {
    get enabled() { return enabled; },
    set enabled(v) {
      const next = Boolean(v);
      if (next !== enabled) {
        enabled = next;
        historyValid = false;
        if (!enabled) disposeTargets();
        else ensureTargets();
      }
    },
    get sharpness() { return sharpness; },
    set sharpness(v) { if (Number.isFinite(v)) sharpness = Math.max(0, Math.min(1, v)); },
    get staticAlpha() { return staticAlpha; },
    set staticAlpha(v) { if (Number.isFinite(v)) staticAlpha = Math.max(0.03, Math.min(0.5, v)); },
    get motionAlpha() { return motionAlpha; },
    set motionAlpha(v) { if (Number.isFinite(v)) motionAlpha = Math.max(0.1, Math.min(0.95, v)); },
    get historyValid() { return historyValid; },
    get jitter() { return lastJitter; },
    reset() { historyValid = false; prevVessels.clear(); },

    jitterFor(frameIndex, active = true) {
      if (!enabled || !active || destroyed) {
        lastJitter = [0, 0];
        return lastJitter;
      }
      const pair = taaJitterPixels(frameIndex);
      lastJitter = [pair[0], pair[1]];
      return lastJitter;
    },

    resize({ width: w, height: h, hdrView, depthView }) {
      if (destroyed || !w || !h || !hdrView || !depthView) return;
      disposeTargets();
      width = w; height = h; lastHdrView = hdrView; lastDepthView = depthView;
      if (enabled) ensureTargets();
    },

    encode(encoder, { hdrTex, viewProj, camPos, fovY = 1.0, active = true, resetHistory = false, vessels = null, tradeVessels = null, profiler } = {}) {
      if (destroyed || !enabled || !active || !hdrTex || !viewProj || !camPos) {
        historyValid = false;
        prevVessels.clear();
        return false;
      }
      ensureTargets();
      if (!resolveGroups[0] || !rcasTex) {
        historyValid = false;
        prevVessels.clear();
        return false;
      }

      // Automatically invalidate temporal history across camera teleports, spyglass zoom toggles, or explicit resets.
      const camJump = Math.hypot(camPos.x - prevCamX, camPos.y - prevCamY, camPos.z - prevCamZ);
      const fovJump = Math.abs((fovY || 1.0) - prevFovY);
      const valid = historyValid && !resetHistory && camJump < 12.0 && fovJump < 0.05;

      // Pack previous + current rigid GPU vessel transforms so moving ships, spars, and rigging reproject cleanly
      // even when the camera is stationary.
      nextVessels.clear();
      let vesselSlots = 0;
      const pushVessel = (key, ox, oy, oz, rx, ry, rz, ux, uy, uz, fx, fy, fz, beam, len) => {
        if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz)) return;
        const prev = valid ? prevVessels.get(key) : null;
        let rec = prev;
        if (prev && vesselSlots < TAA_MAX_VESSELS) {
          const jump = Math.hypot(ox - prev[0], oy - prev[1], oz - prev[2]);
          const rotDelta = 1.0 - Math.min(
            rx * prev[3] + ry * prev[4] + rz * prev[5],
            ux * prev[6] + uy * prev[7] + uz * prev[8],
            fx * prev[9] + fy * prev[10] + fz * prev[11],
          );
          if (jump < 12.0 && (jump > 1e-4 || rotDelta > 1e-6)) {
            const b = Math.max(2.0, beam || 6.0);
            const l = Math.max(6.0, len || 20.0);
            const deckH = Math.max(3.5, b * 0.65);
            const mastTop = Math.max(l * 1.15, b * 3.8, 12.0);
            const off = 4 + vesselSlots * 32;
            motionF32[off + 0] = ox; motionF32[off + 1] = oy; motionF32[off + 2] = oz; motionF32[off + 3] = b * 0.64;
            motionF32[off + 4] = rx; motionF32[off + 5] = ry; motionF32[off + 6] = rz; motionF32[off + 7] = l * 0.65;
            motionF32[off + 8] = ux; motionF32[off + 9] = uy; motionF32[off + 10] = uz; motionF32[off + 11] = mastTop;
            motionF32[off + 12] = fx; motionF32[off + 13] = fy; motionF32[off + 14] = fz; motionF32[off + 15] = deckH;
            motionF32[off + 16] = prev[0]; motionF32[off + 17] = prev[1]; motionF32[off + 18] = prev[2]; motionF32[off + 19] = Math.max(b * 1.45, l * 0.44);
            motionF32[off + 20] = prev[3]; motionF32[off + 21] = prev[4]; motionF32[off + 22] = prev[5]; motionF32[off + 23] = l * 0.78;
            motionF32[off + 24] = prev[6]; motionF32[off + 25] = prev[7]; motionF32[off + 26] = prev[8]; motionF32[off + 27] = l * 1.05;
            motionF32[off + 28] = prev[9]; motionF32[off + 29] = prev[10]; motionF32[off + 30] = prev[11]; motionF32[off + 31] = Math.max(4.5, b * 0.65);
            vesselSlots++;
          }
        }
        if (!rec) rec = new Float32Array(12);
        rec[0] = ox; rec[1] = oy; rec[2] = oz;
        rec[3] = rx; rec[4] = ry; rec[5] = rz;
        rec[6] = ux; rec[7] = uy; rec[8] = uz;
        rec[9] = fx; rec[10] = fy; rec[11] = fz;
        nextVessels.set(key, rec);
      };

      if (vessels && vessels.length) {
        for (let i = 0; i < vessels.length; i++) {
          const v = vessels[i];
          const d = v?.hullData;
          if (!d) continue;
          const key = v.id ?? v.boat?.id ?? `fleet-${i}`;
          pushVessel(key, d[16], d[17], d[18], d[0], d[1], d[2], d[4], d[5], d[6], d[8], d[9], d[10], d[12] || v.boat?.beam, d[13] || v.boat?.length);
        }
      }
      if (tradeVessels && tradeVessels.length) {
        tvScratch.length = 0;
        for (let i = 0; i < tradeVessels.length; i++) {
          const b = tradeVessels[i];
          if (!b || b.damage?.settledWreck) continue;
          const dx = b.x - camPos.x, dz = b.z - camPos.z;
          const dist2 = dx * dx + dz * dz;
          if (dist2 > 450 * 450) continue;
          tvScratch.push({ b, dist2 });
        }
        if (tvScratch.length > 1) tvScratch.sort((a, b) => a.dist2 - b.dist2);
        const cap = Math.min(tvScratch.length, TAA_MAX_VESSELS);
        for (let i = 0; i < cap; i++) {
          const b = tvScratch[i].b;
          const hd = (b.heading ?? 0) * TAA_D2R, pt = b.pitch ?? 0, rl = b.roll ?? 0;
          boatRotate(basisR, 1, 0, 0, hd, pt, rl);
          boatRotate(basisU, 0, 1, 0, hd, pt, rl);
          boatRotate(basisF, 0, 0, -1, hd, pt, rl);
          pushVessel(`tv-${b.id ?? i}`, b.x, b.heave ?? 0, b.z, basisR[0], basisR[1], basisR[2], basisU[0], basisU[1], basisU[2], basisF[0], basisF[1], basisF[2], b.beam, b.length);
        }
      }
      const swapMap = prevVessels;
      prevVessels = nextVessels;
      nextVessels = swapMap;
      motionU32[0] = vesselSlots; motionU32[1] = 0; motionU32[2] = 0; motionU32[3] = 0;
      device.queue.writeBuffer(motionBuf, 0, motionData, 0, 16 + vesselSlots * 128);

      paramsData.set(valid ? prevViewProj : viewProj, 0);
      paramsData[16] = valid ? prevCamX : camPos.x;
      paramsData[17] = valid ? prevCamY : camPos.y;
      paramsData[18] = valid ? prevCamZ : camPos.z;
      paramsData[19] = valid ? 1.0 : 0.0;
      paramsData[20] = width;
      paramsData[21] = height;
      paramsData[22] = 1.0 / width;
      paramsData[23] = 1.0 / height;
      paramsData[24] = staticAlpha;
      paramsData[25] = motionAlpha;
      paramsData[26] = sharpness;
      paramsData[27] = 1.0;
      device.queue.writeBuffer(paramsBuf, 0, paramsData);

      const cur = ping;
      const wx = Math.ceil(width / 8), wy = Math.ceil(height / 8);

      const rp = encoder.beginComputePass({
        label: 'TAA resolve',
        timestampWrites: profiler?.writes('TAA resolve'),
      });
      rp.setPipeline(resolvePipe);
      rp.setBindGroup(0, resolveGroups[cur]);
      rp.dispatchWorkgroups(wx, wy);
      rp.end();

      const sp = encoder.beginComputePass({
        label: 'TAA sharpen',
        timestampWrites: profiler?.writes('TAA sharpen'),
      });
      sp.setPipeline(sharpenPipe);
      sp.setBindGroup(0, sharpenGroups[cur]);
      sp.dispatchWorkgroups(wx, wy);
      sp.end();

      encoder.copyTextureToTexture({ texture: rcasTex }, { texture: hdrTex }, [width, height]);

      prevViewProj.set(viewProj);
      prevCamX = camPos.x; prevCamY = camPos.y; prevCamZ = camPos.z;
      prevFovY = fovY || 1.0;
      historyValid = true;
      ping = cur ^ 1;
      return true;
    },

    destroy() {
      destroyed = true;
      disposeTargets();
      paramsBuf.destroy();
      motionBuf.destroy();
    },
  };
}
