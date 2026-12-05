// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Pillar 6: Motion-Vector Temporal Anti-Aliasing (TAA / TSR) with 8-sample Halton(2,3)
// sub-pixel projection jitter, ping-pong HDR history buffers, YCoCg variance clipping,
// and FidelityFX RCAS contrast-adaptive sharpening.
import { requestOnce } from './gpu-program-cache.js';
import { createTAAResolveWGSL, createTAASharpenWGSL } from './wgsl/temporal-aa.js';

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
  let historyTex = [null, null], historyView = [null, null];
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
    historyTex[0]?.destroy(); historyTex[1]?.destroy(); rcasTex?.destroy();
    historyTex = [null, null]; historyView = [null, null];
    rcasTex = rcasView = null;
    resolveGroups = [null, null]; sharpenGroups = [null, null];
    historyValid = false;
  };

  return {
    get enabled() { return enabled; },
    set enabled(v) {
      const next = Boolean(v);
      if (next !== enabled) { enabled = next; historyValid = false; }
    },
    get sharpness() { return sharpness; },
    set sharpness(v) { if (Number.isFinite(v)) sharpness = Math.max(0, Math.min(1, v)); },
    get staticAlpha() { return staticAlpha; },
    set staticAlpha(v) { if (Number.isFinite(v)) staticAlpha = Math.max(0.03, Math.min(0.5, v)); },
    get motionAlpha() { return motionAlpha; },
    set motionAlpha(v) { if (Number.isFinite(v)) motionAlpha = Math.max(0.1, Math.min(0.95, v)); },
    get historyValid() { return historyValid; },
    get jitter() { return lastJitter; },
    reset() { historyValid = false; },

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
      width = w; height = h;
      const histUsage = T.TEXTURE_BINDING | T.STORAGE_BINDING;
      historyTex = [
        device.createTexture({ label: 'TAA history 0', size: [w, h], format, usage: histUsage }),
        device.createTexture({ label: 'TAA history 1', size: [w, h], format, usage: histUsage }),
      ];
      historyView = [historyTex[0].createView(), historyTex[1].createView()];
      rcasTex = device.createTexture({ label: 'TAA RCAS out', size: [w, h], format, usage: T.STORAGE_BINDING | T.COPY_SRC });
      rcasView = rcasTex.createView();

      for (let cur = 0; cur < 2; cur++) {
        const prev = cur ^ 1;
        resolveGroups[cur] = device.createBindGroup({
          label: `TAA resolve ${cur}`,
          layout: resolvePipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: frameUBO } },
            { binding: 1, resource: { buffer: paramsBuf } },
            { binding: 2, resource: hdrView },
            { binding: 3, resource: historyView[prev] },
            { binding: 4, resource: depthView },
            { binding: 5, resource: linSamp },
            { binding: 6, resource: historyView[cur] },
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
    },

    encode(encoder, { hdrTex, viewProj, camPos, fovY = 1.0, active = true, resetHistory = false, profiler } = {}) {
      if (destroyed || !enabled || !active || !resolveGroups[0] || !hdrTex || !rcasTex || !viewProj || !camPos) {
        historyValid = false;
        return false;
      }

      // Automatically invalidate temporal history across camera teleports, spyglass zoom toggles, or explicit resets.
      const camJump = Math.hypot(camPos.x - prevCamX, camPos.y - prevCamY, camPos.z - prevCamZ);
      const fovJump = Math.abs((fovY || 1.0) - prevFovY);
      const valid = historyValid && !resetHistory && camJump < 12.0 && fovJump < 0.05;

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
    },
  };
}
