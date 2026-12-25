// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Pillar 7: Optical Depth-of-Field manager (smoothly active during Spyglass zoom & close NPC
// dialogue; zero GPU passes and 0.00 ms overhead during normal sailing and walking).
import { requestOnce } from './gpu-program-cache.js';
import { createOpticalDoFWGSL } from './wgsl/optical-dof.js';

export function requestOpticalDoFPipeline({ device, shader, samples = 4 }) {
  return requestOnce(device, `optical-dof:${samples}`, async () => {
    const mod = await shader(createOpticalDoFWGSL({ samples }), 'optical DoF');
    return device.createComputePipelineAsync({
      label: 'optical DoF: 16-tap Vogel bokeh',
      layout: 'auto',
      compute: { module: mod, entryPoint: 'opticalDoF' },
    });
  });
}

export async function createOpticalDoF({ device, shader, frameUBO, format = 'rgba16float', samples = 4 }) {
  const pipe = await requestOpticalDoFPipeline({ device, shader, samples });
  const B = GPUBufferUsage, T = GPUTextureUsage;
  const paramsBuf = device.createBuffer({ label: 'optical DoF params', size: 48, usage: B.UNIFORM | B.COPY_DST });
  const paramsData = new Float32Array(12);

  let width = 0, height = 0;
  let lastHdrView = null, lastDepthView = null;
  let outTex = null, outView = null, group = null;
  let idleFrames = 0;
  let enabled = true;
  let currentStrength = 0;
  let lastMode = 0;
  let lastFocusDist = 2.6;
  let manualStrength = null;
  let manualFocus = null;
  let manualMode = null;
  let destroyed = false;

  const disposeTargets = () => {
    outTex?.destroy();
    outTex = outView = group = null;
    idleFrames = 0;
  };

  const ensureTargets = () => {
    if (destroyed || !width || !height || !lastHdrView || !lastDepthView || outTex) return;
    outTex = device.createTexture({ label: 'optical DoF out', size: [width, height], format, usage: T.STORAGE_BINDING | T.COPY_SRC });
    outView = outTex.createView();
    group = device.createBindGroup({
      label: 'optical DoF',
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: paramsBuf } },
        { binding: 1, resource: lastHdrView },
        { binding: 2, resource: lastDepthView },
        { binding: 3, resource: outView },
      ],
    });
  };

  return {
    get enabled() { return enabled; },
    set enabled(v) { enabled = Boolean(v); if (!enabled) { currentStrength = 0; disposeTargets(); } },
    get strength() { return currentStrength; },
    get focusDist() { return lastFocusDist; },
    get active() { return enabled && currentStrength > 0.001; },
    get mode() { return lastMode === 1 ? 'spyglass' : 'dialogue'; },
    get manualStrength() { return manualStrength; },
    set manualStrength(v) { manualStrength = v === null || v === undefined ? null : Math.max(0, Math.min(1, Number(v) || 0)); },
    get manualFocus() { return manualFocus; },
    set manualFocus(v) { manualFocus = v === null || v === undefined ? null : Number(v); },
    get manualMode() { return manualMode; },
    set manualMode(v) { manualMode = v === 'spyglass' ? 1 : v === 'dialogue' ? 0 : null; },

    resize({ width: w, height: h, hdrView, depthView }) {
      if (destroyed || !w || !h || !hdrView || !depthView) return;
      disposeTargets();
      width = w; height = h; lastHdrView = hdrView; lastDepthView = depthView;
    },

    encode(encoder, { hdrTex, spyglass = false, dialogue = false, focusDist = 2.6, dt = 0.016, underwater = false, profiler } = {}) {
      if (destroyed || !enabled || underwater || !hdrTex || !width || !height) {
        currentStrength = 0;
        if (outTex && ++idleFrames > 180) disposeTargets();
        return false;
      }

      const targetStrength = manualStrength !== null ? manualStrength : (spyglass || dialogue ? 1.0 : 0.0);
      const step = Math.min(1.0, Math.max(0.04, (Number.isFinite(dt) ? dt : 0.016) * 8.0));
      currentStrength += (targetStrength - currentStrength) * step;
      if (currentStrength < 0.002 && targetStrength === 0) currentStrength = 0;
      if (currentStrength <= 0.001) {
        if (outTex && ++idleFrames > 180) disposeTargets();
        return false;
      }
      idleFrames = 0;
      ensureTargets();
      if (!group || !outTex) return false;

      const modeNum = manualMode !== null ? manualMode : (spyglass ? 1 : 0);
      lastMode = modeNum;
      // Preserve the previous focus plane while fading out so closing dialogue or switching
      // to View: Ship never snaps focus back to 2.6 m and blurs the whole vessel during decay.
      const focus = manualFocus !== null
        ? manualFocus
        : (modeNum === 1 ? -1.0 : (dialogue ? Math.max(0.7, Math.min(40.0, focusDist)) : lastFocusDist));
      lastFocusDist = focus;
      const aperture = modeNum === 1 ? 7.5 : 1.35;
      const maxRadius = modeNum === 1 ? 6.5 : 1.85;

      paramsData[0] = width;
      paramsData[1] = height;
      paramsData[2] = 1.0 / width;
      paramsData[3] = 1.0 / height;
      paramsData[4] = focus;
      paramsData[5] = aperture;
      paramsData[6] = maxRadius;
      paramsData[7] = currentStrength;
      paramsData[8] = modeNum;
      paramsData[9] = modeNum === 1 ? 1.05 : 0.0;
      paramsData[10] = modeNum === 1 ? 0.0 : 0.62;
      paramsData[11] = modeNum === 1 ? 1.65 : 0.0;
      device.queue.writeBuffer(paramsBuf, 0, paramsData);

      const cp = encoder.beginComputePass({
        label: 'optical DoF',
        timestampWrites: profiler?.writes('Optical DoF'),
      });
      cp.setPipeline(pipe);
      cp.setBindGroup(0, group);
      cp.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
      cp.end();

      encoder.copyTextureToTexture({ texture: outTex }, { texture: hdrTex }, [width, height]);
      return true;
    },

    destroy() {
      destroyed = true;
      disposeTargets();
      paramsBuf.destroy();
    },
  };
}
