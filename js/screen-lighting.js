// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Compute GTAO + Screen-Space Sun Contact Shadows + depth-aware bilateral denoise & HDR apply.
import { requestOnce } from './gpu-program-cache.js';
import {
  SCREEN_LIGHTING_BLUR_WGSL,
  createScreenLightingApplyWGSL,
  createScreenLightingComputeWGSL,
} from './wgsl/screen-lighting.js';

export function requestScreenLightingPipelines({ device, shader, format, samples = 4 }) {
  return requestOnce(device, `screen-lighting:${format}:${samples}`, async () => {
    const [aoMod, blurMod, applyMod] = await Promise.all([
      shader(createScreenLightingComputeWGSL({ samples }), 'screen lighting AO'),
      shader(SCREEN_LIGHTING_BLUR_WGSL, 'screen lighting blur'),
      shader(createScreenLightingApplyWGSL({ samples }), 'screen lighting apply'),
    ]);
    const [aoPipe, blurPipe, applyPipe] = await Promise.all([
      device.createComputePipelineAsync({
        label: 'screen lighting: GTAO + contact shadows',
        layout: 'auto',
        compute: { module: aoMod, entryPoint: 'screenLightingAO' },
      }),
      device.createComputePipelineAsync({
        label: 'screen lighting: bilateral blur',
        layout: 'auto',
        compute: { module: blurMod, entryPoint: 'screenLightingBlur' },
      }),
      device.createRenderPipelineAsync({
        label: 'screen lighting: HDR multiplicative apply',
        layout: 'auto',
        vertex: { module: applyMod, entryPoint: 'vs' },
        fragment: {
          module: applyMod,
          entryPoint: 'fs',
          targets: [{
            format,
            // Multiplicative modulation directly onto HDR (dst = dst * srcColor), zero extra HDR buffer!
            blend: {
              color: { operation: 'add', srcFactor: 'zero', dstFactor: 'src' },
              alpha: { operation: 'add', srcFactor: 'zero', dstFactor: 'one' },
            },
          }],
        },
        primitive: { topology: 'triangle-list' },
      }),
    ]);
    return { aoPipe, blurPipe, applyPipe };
  });
}

export async function createScreenLighting({ device, shader, frameUBO, format = 'rgba16float', samples = 4 }) {
  const { aoPipe, blurPipe, applyPipe } = await requestScreenLightingPipelines({ device, shader, format, samples });
  const B = GPUBufferUsage, T = GPUTextureUsage;
  const paramsBuf = device.createBuffer({ label: 'screen lighting params', size: 32, usage: B.UNIFORM | B.COPY_DST });
  const blurHBuf = device.createBuffer({ label: 'screen lighting blur H', size: 16, usage: B.UNIFORM | B.COPY_DST });
  const blurVBuf = device.createBuffer({ label: 'screen lighting blur V', size: 16, usage: B.UNIFORM | B.COPY_DST });
  const paramsData = new Float32Array(8);
  const blurHData = new Int32Array(4);
  const blurVData = new Int32Array(4);

  let width = 0, height = 0, halfW = 0, halfH = 0;
  let lastDepthView = null;
  let aoRaw = null, aoTmp = null, aoBlur = null;
  let aoRawView = null, aoTmpView = null, aoBlurView = null;
  let aoGroup = null, blurHGroup = null, blurVGroup = null, applyGroup = null;
  let enabled = true;
  let destroyed = false;

  const disposeTargets = () => {
    aoRaw?.destroy(); aoTmp?.destroy(); aoBlur?.destroy();
    aoRaw = aoTmp = aoBlur = null;
    aoRawView = aoTmpView = aoBlurView = null;
    aoGroup = blurHGroup = blurVGroup = applyGroup = null;
  };

  const ensureTargets = () => {
    if (destroyed || !enabled || !width || !height || !lastDepthView || aoGroup) return;
    halfW = Math.max(1, (width + 1) >> 1);
    halfH = Math.max(1, (height + 1) >> 1);
    const usage = T.TEXTURE_BINDING | T.STORAGE_BINDING;
    aoRaw = device.createTexture({ label: 'screen lighting AO raw', size: [halfW, halfH], format: 'rgba16float', usage });
    aoTmp = device.createTexture({ label: 'screen lighting AO tmp', size: [halfW, halfH], format: 'rgba16float', usage });
    aoBlur = device.createTexture({ label: 'screen lighting AO blur', size: [halfW, halfH], format: 'rgba16float', usage });
    aoRawView = aoRaw.createView();
    aoTmpView = aoTmp.createView();
    aoBlurView = aoBlur.createView();

    blurHData[0] = halfW; blurHData[1] = halfH; blurHData[2] = 1; blurHData[3] = 0;
    blurVData[0] = halfW; blurVData[1] = halfH; blurVData[2] = 0; blurVData[3] = 1;
    device.queue.writeBuffer(blurHBuf, 0, blurHData);
    device.queue.writeBuffer(blurVBuf, 0, blurVData);

    aoGroup = device.createBindGroup({
      label: 'screen lighting AO',
      layout: aoPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: frameUBO } },
        { binding: 1, resource: { buffer: paramsBuf } },
        { binding: 2, resource: lastDepthView },
        { binding: 3, resource: aoRawView },
      ],
    });
    blurHGroup = device.createBindGroup({
      label: 'screen lighting blur H',
      layout: blurPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: blurHBuf } },
        { binding: 1, resource: aoRawView },
        { binding: 2, resource: aoTmpView },
      ],
    });
    blurVGroup = device.createBindGroup({
      label: 'screen lighting blur V',
      layout: blurPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: blurVBuf } },
        { binding: 1, resource: aoTmpView },
        { binding: 2, resource: aoBlurView },
      ],
    });
    applyGroup = device.createBindGroup({
      label: 'screen lighting apply',
      layout: applyPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: frameUBO } },
        { binding: 1, resource: { buffer: paramsBuf } },
        { binding: 2, resource: lastDepthView },
        { binding: 3, resource: aoBlurView },
      ],
    });
  };

  return {
    get enabled() { return enabled; },
    set enabled(v) {
      const next = Boolean(v);
      if (next === enabled) return;
      enabled = next;
      if (!enabled) disposeTargets();
      else ensureTargets();
    },
    get aoView() { return aoBlurView; },
    get halfSize() { return [halfW, halfH]; },
    resize({ width: w, height: h, depthView }) {
      if (destroyed || !w || !h || !depthView) return;
      disposeTargets();
      width = w; height = h; lastDepthView = depthView;
      if (enabled) ensureTargets();
    },
    encode(encoder, { active = true, aoStrength = 1.0, contactStrength = 1.0, skyVisStrength = 1.0, hdrView, profiler } = {}) {
      if (destroyed || !enabled || !active || !hdrView) return false;
      ensureTargets();
      if (!aoGroup || !applyGroup) return false;
      paramsData[0] = width; paramsData[1] = height; paramsData[2] = halfW; paramsData[3] = halfH;
      paramsData[4] = aoStrength; paramsData[5] = contactStrength; paramsData[6] = skyVisStrength; paramsData[7] = 1.0;
      device.queue.writeBuffer(paramsBuf, 0, paramsData);

      const wx = Math.ceil(halfW / 8), wy = Math.ceil(halfH / 8);
      const cp = encoder.beginComputePass({ label: 'screen lighting GTAO + blur', timestampWrites: profiler?.writes('GTAO + contact shadows') });
      cp.setPipeline(aoPipe); cp.setBindGroup(0, aoGroup); cp.dispatchWorkgroups(wx, wy);
      cp.setPipeline(blurPipe); cp.setBindGroup(0, blurHGroup); cp.dispatchWorkgroups(wx, wy);
      cp.setBindGroup(0, blurVGroup); cp.dispatchWorkgroups(wx, wy);
      cp.end();

      const rp = encoder.beginRenderPass({
        label: 'screen lighting HDR apply',
        colorAttachments: [{ view: hdrView, loadOp: 'load', storeOp: 'store' }],
        timestampWrites: profiler?.writes('GTAO apply'),
      });
      rp.setPipeline(applyPipe);
      rp.setBindGroup(0, applyGroup);
      rp.draw(3);
      rp.end();
      return true;
    },
    destroy() {
      destroyed = true;
      disposeTargets();
      paramsBuf.destroy();
      blurHBuf.destroy();
      blurVBuf.destroy();
    },
  };
}
