// The pose teacher running inside the GPU physics pass: weightless bodies start in the anatomical posture and are
// driven to captured poses for 2.5 s; prints the remaining error by region (compare scripts/check-human-teacher-poses.mjs,
// the same test on the CPU teacher). Usage: node scripts/check-human-teacher-gpu.mjs [--poses=40]
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
const N = Number((process.argv.find((a) => a.startsWith('--poses=')) || '').split('=')[1] || 40);
const server = createDevServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog'] });
try {
  const page = await browser.newPage();
  const seen = new Set();
  page.on('console', (m) => { const t = m.text(); if (m.type() === 'error' && !seen.has(t.slice(0, 60))) { seen.add(t.slice(0, 60)); console.error('[page]', t.slice(0, 600)); } });
  await page.route('**/__t', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`http://127.0.0.1:${server.address().port}/__t`);
  const res = await page.evaluate(async (N) => {
    const { buildHumanBody } = await import('/js/human-body.js');
    const sim = await import('/js/human-body-sim.js');
    const gpu = await import('/js/human-body-gpu.js');
    const { createMuscleTeacher } = await import('/js/human-muscle-teacher.js');
    const { requestBipedPhysicsDevice } = await import('/js/biped-physics-gpu.js');
    const body = sim.calibrateHumanBody(buildHumanBody(await (await fetch('/assets/crew/human-body/body-male.json')).json()));
    createMuscleTeacher(body);
    const lib = await (await fetch('/assets/mocap/human-pose-library.json')).json();
    const data = new Float32Array(await (await fetch('/assets/mocap/human-pose-library.bin')).arrayBuffer());
    const device = await requestBipedPhysicsDevice();
    const g = gpu.createHumanBodyGpu(device, body, N), L = g.layout, NJ = L.NJ;
    const st = sim.createHumanState(body), sd = new Float32Array(N * L.ST), cd = new Float32Array(N * L.CT), tg = [];
    sim.resetHumanState(st, { y: 2, q: body.anatomicalPose });
    for (let i = 0; i < N; i++) {
      gpu.packHumanState(st, L, sd, i * L.ST);
      const pi = Math.floor((i + 0.5) / N * lib.poses.length), t = data.subarray(pi * lib.stride, pi * lib.stride + NJ);
      tg.push(t);
      gpu.defaultHumanControl(L, cd, i * L.CT);
      cd.set(t, i * L.CT + L.C_EXC);
      cd[i * L.CT + L.C_GRAV + 1] = 0; cd[i * L.CT + L.C_MODE] = 1; cd[i * L.CT + L.C_STIFF] = 1;
    }
    g.writeState(sd); g.writeControl(cd);
    let out; const t0 = performance.now();
    for (let k = 0; k < 126; k++) out = await g.stepAndRead();
    const ms = (performance.now() - t0) / 126;
    const regions = { 'spine and neck': /^(spine|neck|head)/, 'shoulder girdle and shoulder': /^(clavicle|upperarm)/, 'elbow and forearm': /^(lowerarm|radius)/, wrist: /^hand_/, hip: /^thigh/, knee: /^calf/, 'ankle and toes': /^(foot|ball)/ };
    const sum = Object.fromEntries(Object.keys(regions).map((k) => [k, [0, 0]]));
    let finite = true;
    for (let i = 0; i < N; i++) body.joints.forEach((j, ji) => { const v = out[i * L.OU + L.O_Q + ji]; if (!Number.isFinite(v)) finite = false; for (const [k, re] of Object.entries(regions)) if (re.test(j.name)) { const d = (v - tg[i][ji]) * 57.3; sum[k][0] += d * d; sum[k][1]++; } });
    return { rows: Object.entries(sum).map(([k, [s, c]]) => [k, Math.sqrt(s / c)]), ms, finite };
  }, N);
  console.log(`${N} captured poses on the GPU teacher, weightless, 2.5 s (${res.ms.toFixed(1)} ms per tick for ${N} bodies)${res.finite ? '' : '  NOT FINITE'}`);
  for (const [k, e] of res.rows) console.log(`  ${k.padEnd(30)} ${e.toFixed(1).padStart(5)} deg rms off`);
} finally { await browser.close(); server.close(); }
