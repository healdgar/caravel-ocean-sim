// Steps the musculoskeletal body on the CPU solver (js/human-body-sim.js) and the GPU solver
// (js/wgsl/human-body-physics.js) from identical states and muscle drive, and prints how far apart they are.
// Usage: node scripts/check-human-body-gpu.mjs [--ticks=100] [--bench=4096] [--max-iter=12]
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';

const arg = (k, d) => Number((process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] || d);
const ticks = arg('ticks', 100), bench = arg('bench', 0), maxIter = arg('max-iter', 12);
const server = createDevServer();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog'] });
try {
  const page = await browser.newPage();
  const seen = new Set();
  page.on('console', (m) => { const t = m.text(); if (m.type() === 'error' && !/Invalid|While/.test(t.slice(0, 40)) && !seen.has(t.slice(0, 80))) { seen.add(t.slice(0, 80)); console.error('[page]', t.slice(0, 700)); } });
  await page.route('**/__hb', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`http://127.0.0.1:${server.address().port}/__hb`);
  const res = await page.evaluate(async ({ ticks, bench, maxIter }) => {
    const { buildHumanBody } = await import('/js/human-body.js');
    const sim = await import('/js/human-body-sim.js');
    const gpu = await import('/js/human-body-gpu.js');
    const { requestBipedPhysicsDevice } = await import('/js/biped-physics-gpu.js');
    const body = sim.calibrateHumanBody(buildHumanBody(await (await fetch('/assets/crew/human-body/body-male.json')).json()));
    const device = await requestBipedPhysicsDevice();
    const J = (n) => body.jointIndex(n), NJ = body.layout.NJ, NG = body.layout.NG;
    const pose = (o) => { const q = new Float64Array(NJ); for (const k in o) for (const s of k.includes('*') ? ['l', 'r'] : ['']) q[J(k.replace('*', s))] = o[k]; return q; };
    let seed = 5; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const scen = [
      { name: 'rest pose, no drive (collapses)', reset: {}, drive: () => 0 },
      { name: 'anatomical pose, all muscles 15%', reset: { q: Float64Array.from(body.anatomicalPose) }, drive: () => 0.15 },
      { name: 'drop from 1.2 m tilted, random drive', reset: { y: 1.2, pitch: 0.5, roll: 0.3 }, drive: () => rnd() * 0.6, hold: 10 },
      { name: 'prone, arms forward, no drive', reset: { pitch: 1.5, q: pose({ 'upperarm_*.forward': 1.2 }) }, drive: () => 0 },
      { name: 'weightless, random drive', reset: { y: 2 }, drive: () => rnd() * 0.8, hold: 8, grav: [0, 0, 0] },
      { name: 'squat pose, legs driven 50%', reset: { q: pose({ 'thigh_*.flex': 1.5, 'calf_*.flex': 1.9, 'foot_*.dorsiflex': 0.35 }) }, drive: (g) => (/vastus|gluteus|soleus|rectus femoris/.test(body.groups[g].name) ? 0.5 : 0.05) },
    ];
    const n = scen.length;
    const g = gpu.createHumanBodyGpu(device, body, n, { maxIter });
    const L = g.layout;
    const errors = [];
    device.addEventListener('uncapturederror', (e) => { if (errors.length < 3) errors.push(String(e.error.message).slice(0, 900)); });
    const sd = new Float32Array(n * L.ST), cd = new Float32Array(n * L.CT);
    const cpu = scen.map((sc) => { const st = sim.createHumanState(body); sim.resetHumanState(st, sc.reset); return { sc, st, e: new Float32Array(NG) }; });
    cpu.forEach((c, i) => gpu.packHumanState(c.st, L, sd, i * L.ST));
    g.writeState(sd);
    const marks = [1, 5, 25, ticks].filter((v, i, a) => a.indexOf(v) === i && v <= ticks), rows = cpu.map((c) => ({ name: c.sc.name, at: {} }));
    for (let t = 1; t <= ticks; t++) {
      cpu.forEach((c, i) => {
        if ((t - 1) % (c.sc.hold || 1e9) === 0) for (let k = 0; k < NG; k++) c.e[k] = c.sc.drive(k);
        gpu.defaultHumanControl(L, cd, i * L.CT);
        cd.set(c.e, i * L.CT + L.C_EXC);
        const env = { maxIter };
        if (c.sc.grav) { env.gravity = c.sc.grav; cd.set(c.sc.grav, i * L.CT + L.C_GRAV); }
        sim.stepHumanControl(c.st, c.e, env);
      });
      g.writeControl(cd);
      const out = await g.stepAndRead();
      if (marks.includes(t)) cpu.forEach((c, i) => {
        const o = i * L.OU; let dq = 0, fin = true;
        for (let j = 0; j < NJ; j++) { dq = Math.max(dq, Math.abs(out[o + L.O_Q + j] - c.st.q[j])); if (!Number.isFinite(out[o + L.O_Q + j])) fin = false; }
        rows[i].at[t] = { dq, dpos: Math.hypot(out[o] - c.st.pos[0], out[o + 1] - c.st.pos[1], out[o + 2] - c.st.pos[2]), cy: c.st.pos[1], gy: out[o + 1], cf: c.st.contactForce, gf: out[o + L.O_F + 6], fin, clamp: out[o + L.O_CLAMP] };
      });
    }
    let b = null;
    if (bench > 0) {
      const gb = gpu.createHumanBodyGpu(device, body, bench, { maxIter });
      const s2 = new Float32Array(bench * L.ST), c2 = new Float32Array(bench * L.CT);
      for (let i = 0; i < bench; i++) { s2.set(sd.subarray((i % n) * L.ST, (i % n + 1) * L.ST), i * L.ST); c2.set(cd.subarray((i % n) * L.CT, (i % n + 1) * L.CT), i * L.CT); }
      gb.writeState(s2); gb.writeControl(c2);
      for (let r = 0; r < 15; r++) await gb.stepAndRead();
      const t0 = performance.now();
      for (let r = 0; r < 10; r++) await gb.stepAndRead();
      const ms = (performance.now() - t0) / 10;
      b = { bodies: bench, ms, perSec: bench / (ms / 1000) };
    }
    return { rows, errors, marks, b };
  }, { ticks, bench, maxIter });
  for (const e of res.errors) console.log('GPU ERROR:', e);
  const f = (x) => (Math.abs(x) < 1e-3 && x !== 0 ? x.toExponential(1) : x.toFixed(3));
  for (const r of res.rows) {
    console.log(r.name);
    for (const t of res.marks) { const a = r.at[t]; console.log(`  tick ${String(t).padStart(3)}: dq ${f(a.dq)} rad  dpos ${f(a.dpos)} m | pelvis y ${f(a.cy)}/${f(a.gy)}  ground force ${a.cf.toFixed(0)}/${a.gf.toFixed(0)} N${a.fin ? '' : '  NOT FINITE'}${a.clamp ? '  clamps ' + a.clamp : ''}`); }
  }
  if (res.b) console.log(`bench: ${res.b.bodies} bodies, ${res.b.ms.toFixed(1)} ms per control tick, ${Math.round(res.b.perSec)} body-ticks/s`);
} finally { await browser.close(); server.close(); }
