// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Batched GPU body physics: packs the models of js/biped-torque-sim.js for the compute program in
// js/wgsl/biped-physics.js, owns its buffers, and steps `count` bodies one control tick a dispatch.
import { BIPED_NUM_JOINTS, BIPED_SUBSTEP_DT, BIPED_CONTROL_DT, buildBipedTorqueModel } from './biped-torque-sim.js';
import { BPG, BIPED_PHYSICS_WGSL } from './wgsl/biped-physics.js';

const WORLD_G = 9.80665;

/** Flatten one sex's model into the shader's record. */
export function packBipedPhysicsModel(model, out, base) {
  const L = BPG, female = model.sex === 'female';
  const refMass = female ? 62.5 : 76.0;
  const h = base + L.M_HEAD;
  out[h] = model.totalMass; out[h + 1] = model.handLen; out[h + 2] = model.thoraxLen; out[h + 3] = model.neckLen;
  out[h + 4] = model.ankleH; out[h + 5] = model.footFwd; out[h + 6] = female ? 1 : 0;
  out[h + 7] = Math.max(0.55, Math.min(1.65, model.totalMass / refMass));
  out[h + 8] = Math.max(0.55, Math.min(1.65, model.totalMass / 76.0));
  for (let i = 0; i < L.NB; i++) {
    const b = model.bodies[i], o = base + L.M_BODY + i * L.BS;
    out[o] = Math.max(0, b.parent);
    if (b.offset) { out[o + 1] = b.offset[0]; out[o + 2] = b.offset[1]; out[o + 3] = b.offset[2]; }
    if (b.axis) { out[o + 4] = b.axis[0]; out[o + 5] = b.axis[1]; out[o + 6] = b.axis[2]; }
    out[o + 7] = b.mass; out[o + 8] = b.com[0]; out[o + 9] = b.com[1]; out[o + 10] = b.com[2];
    for (let k = 0; k < 36; k++) out[o + 12 + k] = b.I6[k];
  }
  for (let j = 0; j < L.NJ; j++) {
    const s = model.specs[j], o = base + L.M_SPEC + j * L.SS;
    out[o] = s.min; out[o + 1] = s.max; out[o + 2] = s.kp; out[o + 3] = s.kd;
    out[o + 4] = female ? s.maxTauPosF : s.maxTauPos; out[o + 5] = female ? s.maxTauNegF : s.maxTauNeg;
    out[o + 6] = s.arm; out[o + 7] = s.def; out[o + 8] = s.vMaxPos; out[o + 9] = s.vMaxNeg;
    out[o + 10] = s.qOptPos; out[o + 11] = s.qWidPos; out[o + 12] = s.qOptNeg; out[o + 13] = s.qWidNeg;
    out[o + 14] = s.kRom; out[o + 15] = s.srsFloor; out[o + 16] = s.alphaRise5ms; out[o + 17] = s.alphaDecay5ms;
    out[o + 18] = female ? (s.maxTauPosF + s.maxTauNegF) / Math.max(1, s.maxTauPos + s.maxTauNeg) : 1.0;
  }
  for (let c = 0; c < L.NC; c++) {
    const ct = model.contacts[c], o = base + L.M_CT + c * L.CS;
    out[o] = ct.bodyIdx; out[o + 1] = ct.lx; out[o + 2] = ct.ly; out[o + 3] = ct.lz; out[o + 4] = ct.radius;
    out[o + 5] = ct.ks; out[o + 6] = ct.kb; out[o + 7] = ct.hs; out[o + 8] = ct.cn; out[o + 9] = ct.kt; out[o + 10] = ct.ctD;
    out[o + 11] = ct.isFoot ? 1 : 0; out[o + 12] = ct.isHeel ? 1 : 0; out[o + 13] = ct.isToe ? 1 : 0; out[o + 14] = ct.isPalm ? 1 : 0;
    out[o + 15] = ct.side;
  }
  const sc = model.selfCollision;
  for (let i = 0; i < L.NCAP; i++) {
    const c = sc.capsules[i], o = base + L.M_CAP + i * L.CAPS;
    out[o] = c.bodyIdx; out[o + 1] = c.ax; out[o + 2] = c.ay; out[o + 3] = c.az; out[o + 4] = c.bx; out[o + 5] = c.by; out[o + 6] = c.bz; out[o + 7] = c.r;
  }
  for (let p = 0; p < L.NP; p++) {
    const o = base + L.M_PAIR + p * L.PS;
    out[o] = sc.pairA[p]; out[o + 1] = sc.pairB[p]; out[o + 2] = sc.pairK[p]; out[o + 3] = sc.pairKb[p]; out[o + 4] = sc.pairC[p];
    out[o + 5] = sc.pairMu[p]; out[o + 6] = sc.pairH[p]; out[o + 7] = sc.pairCloth[p]; out[o + 8] = sc.pairKCloth[p]; out[o + 9] = sc.pairSlop[p];
    out[o + 10] = sc.pairFlags[p];
  }
}

/** Write one body's persistent state record from a js/biped-torque-sim.js state. */
export function packBipedPhysicsState(st, out, base) {
  const L = BPG;
  out.fill(0, base, base + L.ST);
  for (let k = 0; k < 3; k++) out[base + L.S_POS + k] = st.pos[k];
  for (let k = 0; k < 4; k++) out[base + L.S_QUAT + k] = st.quat[k];
  for (let k = 0; k < 6; k++) out[base + L.S_V0 + k] = st.v0[k];
  out[base + L.S_TIME] = st.time; out[base + L.S_FALLEN] = st.fallen ? 1 : 0; out[base + L.S_FALLT] = st.fallTime;
  for (let j = 0; j < BIPED_NUM_JOINTS; j++) {
    out[base + L.S_Q + j] = st.q[j]; out[base + L.S_QD + j] = st.qd[j];
    out[base + L.S_ACTP + j] = st.actPos[j]; out[base + L.S_ACTN + j] = st.actNeg[j];
  }
  for (let c = 0; c < L.NC; c++) {
    out[base + L.S_CSTK + c] = st.contactStuck[c]; out[base + L.S_OSTK + c] = st.obsStuck[c];
    for (let k = 0; k < 3; k++) { out[base + L.S_CDEF + c * 3 + k] = st.contactDefl[c * 3 + k]; out[base + L.S_ODEF + c * 3 + k] = st.obsDefl[c * 3 + k]; }
  }
}

/** Default control record: upright gravity, cobble friction, no rail, not passive. */
export function defaultBipedPhysicsControl(out, base, { sex = 0, mu = 0.85 } = {}) {
  const L = BPG;
  out.fill(0, base, base + L.CT);
  out[base + L.C_BRACE] = 0.5;
  out[base + L.C_GRAV + 1] = -WORLD_G;
  out[base + L.C_SEX] = sex; out[base + L.C_MU] = mu;
  out[base + L.C_RAILR] = 0.022; out[base + L.C_RAILMU] = 0.9;
}

export async function requestBipedPhysicsDevice() {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('no WebGPU adapter');
  const want = (k, v) => Math.min(adapter.limits[k], v);
  return adapter.requestDevice({
    requiredLimits: {
      maxStorageBufferBindingSize: want('maxStorageBufferBindingSize', 1 << 30),
      maxBufferSize: want('maxBufferSize', 1 << 30),
      maxStorageBuffersPerShaderStage: want('maxStorageBuffersPerShaderStage', 10),
    },
  });
}

export function createBipedPhysicsGpu(device, count, { nSub = Math.round(BIPED_CONTROL_DT / BIPED_SUBSTEP_DT), maxIter = 12 } = {}) {
  const L = BPG;
  const models = new Float32Array(L.MS * 2);
  packBipedPhysicsModel(buildBipedTorqueModel({ sex: 'male' }), models, 0);
  packBipedPhysicsModel(buildBipedTorqueModel({ sex: 'female' }), models, L.MS);
  const mk = (floats, usage) => device.createBuffer({ size: Math.ceil(floats * 4 / 4) * 4, usage });
  const SU = GPUBufferUsage.STORAGE, CD = GPUBufferUsage.COPY_DST, CS = GPUBufferUsage.COPY_SRC;
  const buf = {
    params: device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | CD }),
    model: mk(models.length, SU | CD),
    state: mk(count * L.ST, SU | CD | CS),
    control: mk(count * L.CT, SU | CD),
    out: mk(count * L.OU, SU | CS),
    xa: mk(count * L.XAS, SU),
    xb: mk(count * L.XBS, SU),
    read: device.createBuffer({ size: count * L.OU * 4, usage: GPUBufferUsage.MAP_READ | CD }),
    readState: device.createBuffer({ size: count * L.ST * 4, usage: GPUBufferUsage.MAP_READ | CD }),
  };
  device.queue.writeBuffer(buf.model, 0, models);
  const p = new ArrayBuffer(32), pv = new DataView(p);
  pv.setUint32(0, count, true); pv.setUint32(4, nSub, true); pv.setFloat32(8, BIPED_CONTROL_DT / nSub, true); pv.setFloat32(12, BIPED_CONTROL_DT, true); pv.setUint32(16, maxIter, true);
  device.queue.writeBuffer(buf.params, 0, p);
  const module = device.createShaderModule({ code: BIPED_PHYSICS_WGSL });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'step' } });
  const bind = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [buf.params, buf.model, buf.state, buf.control, buf.out, buf.xa, buf.xb].map((b, i) => ({ binding: i, resource: { buffer: b } })),
  });
  const outCpu = new Float32Array(count * L.OU);
  return {
    count, layout: L, buffers: buf, module, outputs: outCpu,
    writeState(data, firstBody = 0) { device.queue.writeBuffer(buf.state, firstBody * L.ST * 4, data); },
    writeControl(data, firstBody = 0) { device.queue.writeBuffer(buf.control, firstBody * L.CT * 4, data); },
    /** Encode one control tick (nSub substeps for every body). */
    encodeStep(encoder) {
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline); pass.setBindGroup(0, bind);
      pass.dispatchWorkgroups(Math.ceil(count / 64));
      pass.end();
    },
    /** Step once and read every body's output record back into `outputs`. */
    async stepAndRead() {
      const enc = device.createCommandEncoder();
      this.encodeStep(enc);
      enc.copyBufferToBuffer(buf.out, 0, buf.read, 0, count * L.OU * 4);
      device.queue.submit([enc.finish()]);
      await buf.read.mapAsync(GPUMapMode.READ);
      outCpu.set(new Float32Array(buf.read.getMappedRange()));
      buf.read.unmap();
      return outCpu;
    },
    async readState() {
      const enc = device.createCommandEncoder();
      enc.copyBufferToBuffer(buf.state, 0, buf.readState, 0, count * L.ST * 4);
      device.queue.submit([enc.finish()]);
      await buf.readState.mapAsync(GPUMapMode.READ);
      const copy = new Float32Array(buf.readState.getMappedRange()).slice();
      buf.readState.unmap();
      return copy;
    },
  };
}
