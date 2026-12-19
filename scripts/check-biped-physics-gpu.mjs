// Steps the same bodies on the CPU solver (js/biped-torque-sim.js) and the GPU solver (js/wgsl/biped-physics.js)
// from identical states and targets, and prints how far apart they are. Usage: node scripts/check-biped-physics-gpu.mjs [--json]
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';

export async function runBipedPhysicsParity({ ticks = 100, bench = 0 } = {}) {
  const server = createDevServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog', '--enable-features=WebGPUService'],
  });
  try {
    const page = await browser.newPage();
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.error('[page]', m.text().slice(0, 600)); });
    await page.route('**/__biped-physics', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    await page.goto(`http://127.0.0.1:${server.address().port}/__biped-physics`);
    return await page.evaluate(async ({ ticks, bench }) => {
      const sim = await import('/js/biped-torque-sim.js');
      const gpu = await import('/js/biped-physics-gpu.js');
      const { COBBLE_FRICTION } = await import('/js/world-physics-core.js');
      const L = gpu.createBipedPhysicsGpu ? (await import('/js/wgsl/biped-physics.js')).BPG : null;
      const J = sim.BIPED_J, NJ = sim.BIPED_NUM_JOINTS, DT = sim.BIPED_CONTROL_DT;
      const device = await gpu.requestBipedPhysicsDevice();
      const errors = [];
      device.addEventListener('uncapturederror', (e) => errors.push(String(e.error.message).slice(0, 1500)));
      const def = (m) => Float64Array.from(m.specs, (s) => s.def);
      const mods = (m, o) => { const q = def(m); for (const k in o) { q[J[k.replace('*', 'L')]] = o[k]; if (k.includes('*')) q[J[k.replace('*', 'R')]] = o[k]; } return q; };
      // name, sex, reset options, initial pose, target pose (null = hold initial; 'wave' = moving targets), rail
      const scenarios = [
        { name: 'stand hold', sex: 'male', reset: {}, q: (m) => def(m) },
        { name: 'stand hold (female)', sex: 'female', reset: {}, q: (m) => def(m) },
        { name: 'free fall, moving targets', sex: 'male', reset: { y: 3.0 }, q: (m) => def(m), wave: true },
        { name: 'drop passive from 1.3 m', sex: 'male', reset: { y: 1.3, pitch: 0.3, roll: 0.2 }, q: (m) => def(m), passive: true },
        { name: 'prone, arms forward', sex: 'male', reset: { y: 0.2, pitch: 1.48 }, q: (m) => mods(m, { 'SHOULDER_*_PITCH': 2.3, 'ELBOW_*': 0.7 }) },
        { name: 'hands and knees', sex: 'male', reset: { y: 0.46, pitch: 1.4 }, q: (m) => mods(m, { 'HIP_*_PITCH': 1.45, 'KNEE_*': 1.55, 'ANKLE_*_PITCH': -0.6, 'SHOULDER_*_PITCH': 1.45, 'ELBOW_*': 0.12, 'WRIST_*_PITCH': -1.2 }) },
        { name: 'deep squat to stand', sex: 'male', reset: {}, q: (m) => mods(m, { 'HIP_*_PITCH': 1.6, 'KNEE_*': 1.9, 'ANKLE_*_PITCH': 0.5 }), target: (m) => def(m) },
        { name: 'stand, arms crossing trunk', sex: 'male', reset: {}, q: (m) => def(m), target: (m) => mods(m, { 'SHOULDER_*_PITCH': 0.9, 'SHOULDER_*_ROLL': -0.2, 'SHOULDER_*_YAW': 1.2, 'ELBOW_*': 2.0 }) },
        { name: 'stand at rail, pushed', sex: 'male', reset: {}, q: (m) => mods(m, { 'SHOULDER_*_PITCH': 0.75, 'ELBOW_*': 0.85 }), rail: true, push: [0, 0, 120] },
        { name: 'stand on tilted deck', sex: 'female', reset: {}, q: (m) => def(m), grav: [-9.80665 * Math.sin(0.15), -9.80665 * Math.cos(0.15), 0] },
      ];
      const n = scenarios.length;
      const g = gpu.createBipedPhysicsGpu(device, n);
      const stateData = new Float32Array(n * L.ST), ctrl = new Float32Array(n * L.CT);
      const cpu = scenarios.map((sc) => {
        const model = sim.buildBipedTorqueModel({ sex: sc.sex });
        const st = sim.createBipedTorqueState(model);
        sim.resetBipedTorqueState(st, { ...sc.reset, qInit: sc.q(model) });
        return { sc, model, st, q0: sc.q(model), tgt: sc.target ? sc.target(model) : sc.q(model), tq: new Float64Array(NJ) };
      });
      cpu.forEach((c, i) => gpu.packBipedPhysicsState(c.st, stateData, i * L.ST));
      g.writeState(stateData);
      const railHit = { pen: 0, nx: 0, ny: 1, nz: 0, mu: 0.9 };
      const rows = cpu.map((c) => ({ name: c.sc.name, at: {} }));
      const marks = [1, 5, 25, ticks].filter((v, i, a) => a.indexOf(v) === i && v <= ticks);
      for (let t = 1; t <= ticks; t++) {
        cpu.forEach((c, i) => {
          const sc = c.sc, b = i * L.CT;
          for (let j = 0; j < NJ; j++) c.tq[j] = sc.wave ? c.q0[j] + 0.5 * Math.sin(t * 0.21 + j * 1.7) * (c.model.specs[j].max - c.model.specs[j].min) * 0.4 : c.tgt[j];
          gpu.defaultBipedPhysicsControl(ctrl, b, { sex: sc.sex === 'female' ? 1 : 0, mu: COBBLE_FRICTION });
          for (let j = 0; j < NJ; j++) ctrl[b + L.C_TQ + j] = c.tq[j];
          const env = { coreBrace: 0.5 };
          if (sc.passive) { env.passive = true; ctrl[b + L.C_PASSIVE] = 1; }
          if (sc.grav) { env.gravity = sc.grav; for (let k = 0; k < 3; k++) ctrl[b + L.C_GRAV + k] = sc.grav[k]; }
          if (sc.push && t > 20 && t <= 30) { env.externalForcePelvis = sc.push; for (let k = 0; k < 3; k++) ctrl[b + L.C_EXTF + k] = sc.push[k]; }
          if (sc.rail) {
            const ry = c.model.standPelvisY + 0.02, rz = 0.36;
            ctrl[b + L.C_RAIL] = 1; ctrl[b + L.C_RAILP] = 0; ctrl[b + L.C_RAILP + 1] = ry; ctrl[b + L.C_RAILP + 2] = rz; ctrl[b + L.C_RAILN] = 0; ctrl[b + L.C_RAILN + 1] = 1;
            env.sampleObstacle = (wx, wy, wz, r) => {
              const along = wz - rz, dy = wy - ry, d = Math.hypot(along, dy), pen = r + 0.022 - d;
              if (pen <= 0 || d < 1e-6) return null;
              railHit.pen = pen; railHit.nx = 0; railHit.ny = dy / d; railHit.nz = along / d; return railHit;
            };
          }
          sim.stepBipedTorqueControl(c.st, sc.passive ? null : c.tq, env, DT);
        });
        g.writeControl(ctrl);
        const out = await g.stepAndRead();
        if (marks.includes(t)) {
          cpu.forEach((c, i) => {
            const o = i * L.OU;
            let dq = 0, dqd = 0, dtau = 0, fin = true;
            for (let j = 0; j < NJ; j++) {
              dq = Math.max(dq, Math.abs(out[o + L.O_Q + j] - c.st.q[j]));
              dqd = Math.max(dqd, Math.abs(out[o + L.O_QD + j] - c.st.qd[j]));
              dtau = Math.max(dtau, Math.abs(out[o + L.O_TAU + j] - c.st.tau[j]));
              if (!Number.isFinite(out[o + L.O_Q + j])) fin = false;
            }
            const dpos = Math.hypot(out[o] - c.st.pos[0], out[o + 1] - c.st.pos[1], out[o + 2] - c.st.pos[2]);
            rows[i].at[t] = {
              dq, dqd, dtau, dpos, finite: fin,
              cpuY: c.st.pos[1], gpuY: out[o + 1], cpuUp: c.st.R_w[4], gpuUp: out[o + L.O_R + 4],
              cpuFoot: c.st.footForceL + c.st.footForceR, gpuFoot: out[o + L.O_FOOTF] + out[o + L.O_FOOTF + 1],
              cpuNonFoot: c.st.nonFootContactForce, gpuNonFoot: out[o + L.O_NONFOOT],
              cpuSC: c.st.selfCollisionPeakForce, gpuSC: out[o + L.O_SCPEAK], clamp: out[o + L.O_CLAMP],
            };
          });
        }
      }
      let benchRes = null;
      if (bench > 0) {
        const gb = gpu.createBipedPhysicsGpu(device, bench);
        const sd = new Float32Array(bench * L.ST), cd = new Float32Array(bench * L.CT);
        for (let i = 0; i < bench; i++) {
          sd.set(stateData.subarray((i % n) * L.ST, (i % n + 1) * L.ST), i * L.ST);
          cd.set(ctrl.subarray((i % n) * L.CT, (i % n + 1) * L.CT), i * L.CT);
        }
        gb.writeState(sd); gb.writeControl(cd);
        await gb.stepAndRead();
        const t0 = performance.now();
        const reps = 20;
        for (let r = 0; r < reps; r++) await gb.stepAndRead();
        const ms = (performance.now() - t0) / reps;
        benchRes = { bodies: bench, msPerTick: ms, bodyTicksPerSec: bench / (ms / 1000) };
      }
      return { rows, errors, bench: benchRes, marks };
    }, { ticks, bench });
  } finally {
    await browser.close();
    server.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const bench = Number((process.argv.find((a) => a.startsWith('--bench=')) || '').split('=')[1] || 0);
  const ticks = Number((process.argv.find((a) => a.startsWith('--ticks=')) || '').split('=')[1] || 100);
  const res = await runBipedPhysicsParity({ ticks, bench });
  for (const e of res.errors) console.log('GPU ERROR:', e);
  const f = (x) => (Math.abs(x) < 1e-3 && x !== 0 ? x.toExponential(1) : x.toFixed(3));
  for (const row of res.rows) {
    console.log(row.name);
    for (const t of res.marks) {
      const a = row.at[t];
      console.log(`  tick ${String(t).padStart(3)}: dq ${f(a.dq)} rad  dqd ${f(a.dqd)}  dtau ${f(a.dtau)} N·m  dpos ${f(a.dpos)} m | y ${f(a.cpuY)}/${f(a.gpuY)} up ${f(a.cpuUp)}/${f(a.gpuUp)} feet ${a.cpuFoot.toFixed(0)}/${a.gpuFoot.toFixed(0)} N other ${a.cpuNonFoot.toFixed(0)}/${a.gpuNonFoot.toFixed(0)} N self ${a.cpuSC.toFixed(0)}/${a.gpuSC.toFixed(0)} N${a.finite ? '' : '  NOT FINITE'}${a.clamp ? ' clamps ' + a.clamp : ''}`);
    }
  }
  if (res.bench) console.log(`bench: ${res.bench.bodies} bodies, ${res.bench.msPerTick.toFixed(1)} ms per control tick, ${Math.round(res.bench.bodyTicksPerSec)} body-ticks/s`);
}
