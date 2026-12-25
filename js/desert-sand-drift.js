// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// GPU wind-driven desert sand drift controller (js/wgsl/desert-sand-drift.js).
// Instantiated only on arid/desert coasts (zero GPU cost on temperate or tropical harbors).
import { requestOnce } from './gpu-program-cache.js';
import {
  DESERT_DRIFT_COUNT,
  DESERT_DRIFT_STRIDE,
  DESERT_DRIFT_UPDATE,
  DESERT_DRIFT_RENDER,
} from './wgsl/desert-sand-drift.js';

export function requestDesertSandDriftPipeline({ device, shader, format = 'rgba16float', samples = 4 }) {
  return requestOnce(device, `desert-sand-drift:${format}:${samples}`, () =>
    shader(DESERT_DRIFT_RENDER, 'desert sand drift').then((module) =>
      device.createRenderPipelineAsync({
        label: 'desert sand drift',
        layout: 'auto',
        vertex: { module, entryPoint: 'sandDriftVS' },
        fragment: {
          module,
          entryPoint: 'sandDriftFS',
          targets: [
            {
              format,
              blend: {
                color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater' },
        multisample: { count: samples },
      }),
    ),
  );
}

export async function createDesertSandDrift({
  device,
  frameUBO,
  elevationView,
  albedoView,
  landSampler,
  envView,
  transView,
  shader,
  computePipe,
  region,
  aridStrength = 1.0,
  format = 'rgba16float',
  samples = 4,
}) {
  const usage = GPUBufferUsage;
  const control = device.createBuffer({
    label: 'desert sand drift control',
    size: 48, // 3 x vec4f
    usage: usage.UNIFORM | usage.COPY_DST,
  });
  const plumes = device.createBuffer({
    label: 'desert sand drift plumes',
    size: DESERT_DRIFT_COUNT * DESERT_DRIFT_STRIDE,
    usage: usage.STORAGE | usage.COPY_SRC,
  });

  const [updatePipe, renderPipe] = await Promise.all([
    computePipe(DESERT_DRIFT_UPDATE, 'desert sand drift update'),
    requestDesertSandDriftPipeline({ device, shader, format, samples }),
  ]);

  const buf = (buffer) => ({ buffer });
  const bind = (pipe, resources) =>
    device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: resources.map((resource, binding) => ({ binding, resource })),
    });

  const lightSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
  let updateGroup = bind(updatePipe, [buf(frameUBO), buf(control), elevationView, albedoView, landSampler, buf(plumes)]);
  const renderGroup = bind(renderPipe, [buf(frameUBO), buf(plumes), envView, lightSampler, transView]);

  const values = new Float32Array(12);
  let domainX = region?.x ?? 0;
  let domainZ = region?.z ?? 0;
  let domainSpan = region?.span ?? 8192;
  let worldOffX = 0;
  let worldOffZ = 0;
  let activeStrength = Math.max(0, Math.min(1.5, aridStrength));
  let enabled = false;
  let previousEnabled = false;
  let needsClear = true;
  let prevCamX = NaN;
  let prevCamZ = NaN;
  let stepCounter = 0;

  return {
    plumes,
    setDomain(reg, nextStrength = activeStrength) {
      if (reg) {
        domainX = reg.x ?? domainX;
        domainZ = reg.z ?? domainZ;
        domainSpan = reg.span ?? domainSpan;
      }
      activeStrength = Math.max(0, Math.min(1.5, nextStrength));
      needsClear = true;
    },
    rebindTextures(nextElevationView, nextAlbedoView) {
      if (!nextElevationView || !nextAlbedoView) return;
      updateGroup = bind(updatePipe, [buf(frameUBO), buf(control), nextElevationView, nextAlbedoView, landSampler, buf(plumes)]);
      needsClear = true;
    },
    setWorldOffset(ox, oz) {
      if (ox !== worldOffX || oz !== worldOffZ) {
        worldOffX = ox;
        worldOffZ = oz;
        needsClear = true;
      }
    },
    update(frame, dt) {
      enabled = activeStrength > 0.05;
      const camX = frame ? frame[16] : 0;
      const camZ = frame ? frame[18] : 0;
      const jumped = !Number.isFinite(prevCamX) || Math.hypot(camX - prevCamX, camZ - prevCamZ) > 65;
      const reset = needsClear || enabled !== previousEnabled || jumped;
      values[0] = Math.max(0.001, Math.min(0.1, Number.isFinite(dt) ? dt : 0.016));
      values[1] = reset ? 1 : 0;
      values[2] = enabled ? activeStrength : 0;
      values[3] = frame ? frame[70] : (++stepCounter);
      values[4] = domainX;
      values[5] = domainZ;
      values[6] = domainSpan;
      values[7] = worldOffX;
      values[8] = worldOffZ;
      values[9] = 5.2; // Arid thermal breeze floor (m/s) so dunes always shimmer subtly even in gentle synoptic wind
      values[10] = 1.0;
      values[11] = 0.0;
      device.queue.writeBuffer(control, 0, values);
      prevCamX = camX;
      prevCamZ = camZ;
      previousEnabled = enabled;
      if (reset) needsClear = false;
    },
    encode(pass) {
      if (!enabled && !needsClear) return;
      pass.setPipeline(updatePipe);
      pass.setBindGroup(0, updateGroup);
      pass.dispatchWorkgroups(DESERT_DRIFT_COUNT / 64);
    },
    draw(pass) {
      if (!enabled) return;
      pass.setPipeline(renderPipe);
      pass.setBindGroup(0, renderGroup);
      pass.draw(24, DESERT_DRIFT_COUNT);
    },
    destroy() {
      control.destroy();
      plumes.destroy();
    },
  };
}
