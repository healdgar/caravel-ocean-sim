// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Each ship's shadow on the sea, baked once a frame into a texture with blur levels. Shadows on
// water are soft and low in detail, so a few reads of the right blur replace over a hundred fetches.
import { SEA_SHADOW_BAKE, LAND_SEA_SHADOW_BAKE, SEA_SHADOW_LEVEL, SEA_SHADOW_REDUCTION, SEA_SHADOW_LEVELS } from './wgsl/shadows.js';

export async function createSeaShadows({ device, computePipe, sceneShadows, count, landShadows = null }) {
  const [bake, level, landBake] = await Promise.all([
    computePipe(SEA_SHADOW_BAKE(count), 'sea shadow bake'),
    computePipe(SEA_SHADOW_LEVEL, 'sea shadow blur'),
    landShadows ? computePipe(LAND_SEA_SHADOW_BAKE, 'land sea shadow bake') : null,
  ]);
  const totalLayers = count + (landShadows ? 1 : 0);
  const size = sceneShadows.resolution / SEA_SHADOW_REDUCTION;
  const texture = device.createTexture({ label: 'sea shadows', size: [size, size, totalLayers], format: 'rgba8unorm', mipLevelCount: SEA_SHADOW_LEVELS, usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
  const levelView = (layer, mip) => texture.createView({ dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: mip, mipLevelCount: 1 });
  const layerBuffers = [], layers = [];
  for (let layer = 0; layer < count; layer++) {
    const layerBuffer = device.createBuffer({ label: 'sea shadow layer', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(layerBuffer, 0, new Uint32Array([layer, 0, 0, 0]));
    layerBuffers.push(layerBuffer);
    const { uniform, solid, compare, canvas, filter, linear } = sceneShadows.sources;
    layers.push({
      bake: device.createBindGroup({ label: 'sea shadow bake', layout: bake.getBindGroupLayout(0), entries: [uniform, { buffer: layerBuffer }, solid, compare, canvas, filter, linear, levelView(layer, 0)].map((resource, binding) => ({ binding, resource })) }),
      levels: Array.from({ length: SEA_SHADOW_LEVELS - 1 }, (_, mip) => device.createBindGroup({ label: 'sea shadow blur', layout: level.getBindGroupLayout(0), entries: [{ binding: 0, resource: levelView(layer, mip) }, { binding: 1, resource: levelView(layer, mip + 1) }] })),
    });
  }
  const landLayer = landShadows ? {
    bake: device.createBindGroup({
      label: 'land sea shadow bake',
      layout: landBake.getBindGroupLayout(0),
      entries: [
        { buffer: landShadows.uniform },
        landShadows.solidView,
        landShadows.compare,
        landShadows.canvasView,
        landShadows.transmissionView,
        landShadows.linear,
        levelView(count, 0),
      ].map((resource, binding) => ({ binding, resource })),
    }),
    levels: Array.from({ length: SEA_SHADOW_LEVELS - 1 }, (_, mip) => device.createBindGroup({ label: 'land sea shadow blur', layout: level.getBindGroupLayout(0), entries: [{ binding: 0, resource: levelView(count, mip) }, { binding: 1, resource: levelView(count, mip + 1) }] })),
  } : null;
  const workgroups = (mip) => Math.ceil(Math.max(1, size >> mip) / 8);
  let landBakedOnce = false;
  return {
    view: texture.createView({ dimension: '2d-array' }),
    // `live` says which layers have a fresh shadow map this frame.
    encode(encoder, live) {
      const pass = encoder.beginComputePass({ label: 'sea shadows' });
      for (let layer = 0; layer < count; layer++) {
        if (!live(layer)) continue;
        pass.setPipeline(bake); pass.setBindGroup(0, layers[layer].bake); pass.dispatchWorkgroups(workgroups(0), workgroups(0));
        pass.setPipeline(level);
        layers[layer].levels.forEach((group, mip) => { pass.setBindGroup(0, group); pass.dispatchWorkgroups(workgroups(mip + 1), workgroups(mip + 1)); });
      }
      pass.end();
    },
    // Bakes the land shadow map (trade vessels, piers, bridges, trees) into the trailing sea-shadow layer right after
    // `landShadows.encode` finishes. Clears to white once when shadows are turned off.
    encodeLand(encoder, active) {
      if (!landLayer || (!active && landBakedOnce)) return;
      const pass = encoder.beginComputePass({ label: 'land sea shadows' });
      pass.setPipeline(landBake); pass.setBindGroup(0, landLayer.bake); pass.dispatchWorkgroups(workgroups(0), workgroups(0));
      pass.setPipeline(level);
      landLayer.levels.forEach((group, mip) => { pass.setBindGroup(0, group); pass.dispatchWorkgroups(workgroups(mip + 1), workgroups(mip + 1)); });
      pass.end();
      landBakedOnce = true;
    },
    destroy() { texture.destroy(); for (const buffer of layerBuffers) buffer.destroy(); },
  };
}
