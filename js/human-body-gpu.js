// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Batched GPU physics for the musculoskeletal human body: buffers and dispatch for js/wgsl/human-body-physics.js.
import { HB_SUBSTEP_DT, HB_CONTROL_DT } from './human-body-sim.js';
import { humanBodyGpuLayout, humanBodyPhysicsWgsl } from './wgsl/human-body-physics.js';
import { HUMAN_BIO_STRIDE, humanMorphedBodyLayout, neutralHumanBioInput, bakeHumanMorphedBody } from './human-body-morph.js';
import { humanBodyMorphWgsl } from './wgsl/human-body-morph.js';

/** Write one body's state record from a js/human-body-sim.js state. */
export function packHumanState(st, L, out, base) {
  out.fill(0, base, base + L.ST);
  for (let k = 0; k < 3; k++) out[base + L.S_POS + k] = st.pos[k];
  for (let k = 0; k < 4; k++) out[base + L.S_QUAT + k] = st.quat[k];
  for (let k = 0; k < 6; k++) out[base + L.S_V0 + k] = st.v0[k];
  out[base + L.S_TIME] = st.time;
  for (let j = 0; j < L.NJ; j++) { out[base + L.S_Q + j] = st.q[j]; out[base + L.S_QD + j] = st.qd[j]; }
  for (let g = 0; g < L.NG; g++) out[base + L.S_ACT + g] = st.act[g];
  for (let g = 0; g < L.NG; g++) out[base + L.S_TEXC + g] = 0.01;
  for (let c = 0; c < L.NC; c++) { out[base + L.S_CSTK + c] = st.cStuck[c]; for (let k = 0; k < 3; k++) out[base + L.S_CDEF + c * 3 + k] = st.cDefl[c * 3 + k]; }
}

/** Control record with no muscle drive, upright gravity and cobble friction. */
export function defaultHumanControl(L, out, base, { mu = 0.85 } = {}) {
  out.fill(0, base, base + L.CT);
  out[base + L.C_GRAV + 1] = -9.80665;
  out[base + L.C_MU] = mu;
}

export function createHumanBodyGpu(device, model, count, { nSub = Math.round(HB_CONTROL_DT / HB_SUBSTEP_DT), maxIter = 12 } = {}) {
  const L = humanBodyGpuLayout(model);
  const B = humanMorphedBodyLayout(model);
  const SU = GPUBufferUsage.STORAGE, CD = GPUBufferUsage.COPY_DST, CS = GPUBufferUsage.COPY_SRC;
  const mk = (floats, usage) => device.createBuffer({ size: floats * 4, usage });
  const buf = {
    params: device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | CD }),
    morphParams: device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | CD }),
    model: mk(model.data.length, SU | CD),
    state: mk(count * L.ST, SU | CD | CS),
    control: mk(count * L.CT, SU | CD | CS),
    out: mk(count * L.OU, SU | CS),
    xa: mk(count * L.XAS, SU),
    xb: mk(count * L.XBS, SU),
    bio: mk(count * HUMAN_BIO_STRIDE, SU | CD | CS),
    mb: mk(count * B.MBS, SU | CD | CS),
    read: device.createBuffer({ size: count * L.OU * 4, usage: GPUBufferUsage.MAP_READ | CD }),
  };
  device.queue.writeBuffer(buf.model, 0, model.data);
  // Seed neutral adult male BIO + MB across all slots so unmorphed callers work out of the box with zero extra steps.
  const bio0 = neutralHumanBioInput();
  const mb0 = bakeHumanMorphedBody(model, bio0);
  const bioInit = new Float32Array(count * HUMAN_BIO_STRIDE);
  const mbInit = new Float32Array(count * B.MBS);
  for (let i = 0; i < count; i++) {
    bioInit.set(bio0, i * HUMAN_BIO_STRIDE);
    mbInit.set(mb0, i * B.MBS);
  }
  device.queue.writeBuffer(buf.bio, 0, bioInit);
  device.queue.writeBuffer(buf.mb, 0, mbInit);

  const p = new ArrayBuffer(32), pv = new DataView(p);
  pv.setUint32(0, count, true); pv.setUint32(4, nSub, true); pv.setFloat32(8, HB_CONTROL_DT / nSub, true); pv.setFloat32(12, HB_CONTROL_DT, true); pv.setUint32(16, maxIter, true);
  device.queue.writeBuffer(buf.params, 0, p);
  device.queue.writeBuffer(buf.morphParams, 0, new Uint32Array([count, 1, 0, 0]));

  const module = device.createShaderModule({ code: humanBodyPhysicsWgsl(model) });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'step' } });
  const refreshPipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'refresh' } });
  const bind = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [buf.params, buf.model, buf.state, buf.control, buf.out, buf.xa, buf.xb, buf.mb].map((b, i) => ({ binding: i, resource: { buffer: b } })),
  });
  const refreshBind = device.createBindGroup({
    layout: refreshPipeline.getBindGroupLayout(0),
    entries: [[0, buf.params], [1, buf.model], [2, buf.state], [3, buf.control], [4, buf.out], [6, buf.xb], [7, buf.mb]].map(([binding, b]) => ({ binding, resource: { buffer: b } })),
  });
  const morphMod = device.createShaderModule({ code: humanBodyMorphWgsl(model) });
  const morphPipeline = device.createComputePipeline({ layout: 'auto', compute: { module: morphMod, entryPoint: 'musculoMorphBody' } });
  const morphBind = device.createBindGroup({
    layout: morphPipeline.getBindGroupLayout(0),
    entries: [buf.morphParams, buf.model, buf.bio, buf.state, buf.mb].map((b, i) => ({ binding: i, resource: { buffer: b } })),
  });

  const outputs = new Float32Array(count * L.OU);
  return {
    count, layout: L, mbLayout: B, buffers: buf, module, outputs,
    writeState(data, firstBody = 0) { device.queue.writeBuffer(buf.state, firstBody * L.ST * 4, data); },
    writeControl(data, firstBody = 0) { device.queue.writeBuffer(buf.control, firstBody * L.CT * 4, data); },
    writeBio(data, firstBody = 0) { device.queue.writeBuffer(buf.bio, firstBody * HUMAN_BIO_STRIDE * 4, data); },
    encodeMorph(encoder, forceAll = true) {
      device.queue.writeBuffer(buf.morphParams, 0, new Uint32Array([count, forceAll ? 1 : 0, 0, 0]));
      const pass = encoder.beginComputePass(); pass.setPipeline(morphPipeline); pass.setBindGroup(0, morphBind); pass.dispatchWorkgroups(count); pass.end();
    },
    encodeRefresh(encoder) { const pass = encoder.beginComputePass(); pass.setPipeline(refreshPipeline); pass.setBindGroup(0, refreshBind); pass.dispatchWorkgroups(Math.ceil(count / 64)); pass.end(); },
    encodeStep(encoder) { const pass = encoder.beginComputePass(); pass.setPipeline(pipeline); pass.setBindGroup(0, bind); pass.dispatchWorkgroups(Math.ceil(count / 64)); pass.end(); },
    async stepAndRead() {
      const enc = device.createCommandEncoder();
      this.encodeStep(enc);
      enc.copyBufferToBuffer(buf.out, 0, buf.read, 0, count * L.OU * 4);
      device.queue.submit([enc.finish()]);
      await buf.read.mapAsync(GPUMapMode.READ);
      outputs.set(new Float32Array(buf.read.getMappedRange()));
      buf.read.unmap();
      return outputs;
    },
  };
}
