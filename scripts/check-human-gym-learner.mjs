// Checks the GPU learner's gradients (js/wgsl/human-gym.js) against finite differences of the PPO loss
// evaluated in 64-bit JavaScript on the same rollout. Usage: node scripts/check-human-gym-learner.mjs
import { once } from 'node:events';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';

const server = createDevServer();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog'],
});
try {
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text().slice(0, 600)); });
  await page.route('**/__learner', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`http://127.0.0.1:${server.address().port}/__learner`);
  const res = await page.evaluate(async () => {
    const { requestBipedPhysicsDevice } = await import('/js/biped-physics-gpu.js');
    const { createHumanGymGpu } = await import('/js/human-gym-gpu.js');
    const { buildHumanBody } = await import('/js/human-body.js');
    const { calibrateHumanBody } = await import('/js/human-body-sim.js');
    const { createMuscleTeacher } = await import('/js/human-muscle-teacher.js');
    const { humanPolicySpec } = await import('/js/human-policy.js');
    const model = calibrateHumanBody(buildHumanBody(await (await fetch('/assets/crew/human-body/body-male.json')).json()));
    createMuscleTeacher(model);
    const spec = humanPolicySpec(model);
    const pol = { DEV_OFF_MEAN: spec.P_MEAN, DEV_OFF_INVSTD: spec.P_INVSTD, DEV_OFF_W1: spec.P_W1, DEV_OFF_B1: spec.P_B1, DEV_OFF_W2: spec.P_W2, DEV_OFF_B2: spec.P_B2, DEV_OFF_W3: spec.P_W3, DEV_OFF_B3: spec.P_B3,
      DEV_OBS_MIRROR_IDX: spec.obsMirror, DEV_OBS_MIRROR_SIGN: spec.obsSign, DEV_ACT_MIRROR_IDX: spec.actMirror, DEV_ACT_MIRROR_SIGN: spec.actSign };
    const OBS = spec.OBS, H1 = spec.H1, H2 = spec.H2, ACT = spec.ACT;
    const device = await requestBipedPhysicsDevice();
    const errors = [];
    device.addEventListener('uncapturederror', (e) => errors.push(String(e.error.message).slice(0, 600)));
    const N = 64, T = 4, B = 256;
    const gym = createHumanGymGpu(device, model, spec, { count: N, horizon: T, minibatch: B });
    const G = gym.layout;
    let seed = 7; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const randn = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(6.2831853 * rnd());
    const P = new Float32Array(G.P_TOTAL);
    const fill = (off, n, s) => { for (let i = 0; i < n; i++) P[off + i] = randn() * s; };
    for (let i = 0; i < OBS; i++) { P[pol.DEV_OFF_MEAN + i] = 0; P[pol.DEV_OFF_INVSTD + i] = 1; }
    fill(pol.DEV_OFF_W1, H1 * OBS + H1, 1 / Math.sqrt(OBS)); fill(pol.DEV_OFF_W2, H2 * H1 + H2, 1 / Math.sqrt(H1)); fill(pol.DEV_OFF_W3, ACT * H2 + ACT, 0.3 / Math.sqrt(H2));
    for (let k = 0; k < ACT; k++) P[G.P_LOGSTD + k] = Math.log(0.3) + 0.2 * randn();
    fill(G.P_VW1, H1 * OBS + H1, 1 / Math.sqrt(OBS)); fill(G.P_VW2, H2 * H1 + H2, 1 / Math.sqrt(H1)); fill(G.P_VW3, H2 + 1, 0.5 / Math.sqrt(H2));
    gym.writeParams(P); gym.resetAdam();
    // A short real rollout so observations, actions, log-probabilities and advantages are the gym's own.
    gym.task.cdf.fill(2); for (let k = 0; k < 7; k++) gym.task.cdf[k] = (k + 1) / 7;
    gym.restartAll();
    const roll = await gym.rollout();
    const obs = await gym.readBuffer('obs', T * N * OBS), acts = await gym.readBuffer('acts', T * N * ACT), lpv = await gym.readBuffer('logpVal', (T + 1) * N * 2);
    const advRaw = await gym.readBuffer('advRet', T * N * 2);
    const advRet = new Float32Array(T * N * 2);
    for (let k = 0; k < T * N; k++) { advRet[k * 2] = (advRaw[k * 2] - roll.advMean) / (roll.advStd + 1e-8); advRet[k * 2 + 1] = advRaw[k * 2 + 1]; }
    // Move the policy a little so the probability ratio is not 1 everywhere, then ask for gradients only.
    const P2 = Float64Array.from(P);
    for (let i = pol.DEV_OFF_W3; i < pol.DEV_OFF_B3 + ACT; i++) P2[i] += 0.004 * randn();
    for (let k = 0; k < ACT; k++) P2[G.P_LOGSTD + k] += 0.02 * randn();
    gym.writeParams(Float32Array.from(P2));
    const perm = new Uint32Array(T * N); for (let i = 0; i < T * N; i++) perm[i] = (i * 37) % (T * N);
    gym.writePerm(perm);
    const clipEps = gym.hyper.clipEps, entCoef = gym.hyper.entCoef = 0.01;
    const st2 = await gym.learn(0, true, false);
    const grad = await gym.readGrad();
    const Pf = Float64Array.from(Float32Array.from(P2));
    const MI = pol.DEV_OBS_MIRROR_IDX, MS = pol.DEV_OBS_MIRROR_SIGN, AI = pol.DEV_ACT_MIRROR_IDX, AS = pol.DEV_ACT_MIRROR_SIGN;
    const actor = (W, x, out) => {
      const h1 = new Float64Array(H1), h2 = new Float64Array(H2);
      for (let j = 0; j < H1; j++) { let s = W[pol.DEV_OFF_B1 + j]; for (let i = 0; i < OBS; i++) s += W[pol.DEV_OFF_W1 + j * OBS + i] * x[i]; h1[j] = Math.tanh(s); }
      for (let j = 0; j < H2; j++) { let s = W[pol.DEV_OFF_B2 + j]; for (let i = 0; i < H1; i++) s += W[pol.DEV_OFF_W2 + j * H1 + i] * h1[i]; h2[j] = Math.tanh(s); }
      for (let k = 0; k < ACT; k++) { let s = W[pol.DEV_OFF_B3 + k]; for (let j = 0; j < H2; j++) s += W[pol.DEV_OFF_W3 + k * H2 + j] * h2[j]; out[k] = Math.tanh(s); }
    };
    const critic = (W, x) => {
      const h1 = new Float64Array(H1), h2 = new Float64Array(H2);
      for (let j = 0; j < H1; j++) { let s = W[G.P_VB1 + j]; for (let i = 0; i < OBS; i++) s += W[G.P_VW1 + j * OBS + i] * x[i]; h1[j] = Math.tanh(s); }
      for (let j = 0; j < H2; j++) { let s = W[G.P_VB2 + j]; for (let i = 0; i < H1; i++) s += W[G.P_VW2 + j * H1 + i] * h1[i]; h2[j] = Math.tanh(s); }
      let v = W[G.P_VB3]; for (let j = 0; j < H2; j++) v += W[G.P_VW3 + j] * h2[j];
      return v;
    };
    const m1 = new Float64Array(ACT), m2 = new Float64Array(ACT), x = new Float64Array(OBS), xm = new Float64Array(OBS);
    const loss = (W) => {
      let Ls = 0;
      for (let b = 0; b < B; b++) {
        const s = perm[b];
        for (let i = 0; i < OBS; i++) x[i] = obs[s * OBS + i];
        for (let i = 0; i < OBS; i++) xm[i] = x[MI[i]] * MS[i];
        actor(W, x, m1); actor(W, xm, m2);
        let lp = 0;
        for (let k = 0; k < ACT; k++) {
          const mean = 0.5 * (m1[k] + AS[k] * m2[AI[k]]), ls = W[G.P_LOGSTD + k], d = acts[s * ACT + k] - mean;
          lp -= 0.5 * d * d * Math.exp(-2 * ls) + ls + 0.9189385332;
        }
        const ratio = Math.exp(Math.max(-6, Math.min(6, lp - lpv[s * 2]))), adv = advRet[s * 2];
        const cl = Math.max(1 - clipEps, Math.min(1 + clipEps, ratio));
        Ls += -Math.min(ratio * adv, cl * adv) / B;
        const pv = critic(W, (b & 1) ? xm : x);
        Ls += 0.5 * (pv - advRet[s * 2 + 1]) ** 2 / B;
      }
      for (let k = 0; k < ACT; k++) Ls -= entCoef * W[G.P_LOGSTD + k];
      return Ls;
    };
    const picks = [];
    const ranges = [['W1', pol.DEV_OFF_W1, H1 * OBS], ['b1', pol.DEV_OFF_B1, H1], ['W2', pol.DEV_OFF_W2, H2 * H1], ['b2', pol.DEV_OFF_B2, H2], ['W3', pol.DEV_OFF_W3, ACT * H2], ['b3', pol.DEV_OFF_B3, ACT], ['logstd', G.P_LOGSTD, ACT],
      ['VW1', G.P_VW1, H1 * OBS], ['Vb1', G.P_VB1, H1], ['VW2', G.P_VW2, H2 * H1], ['Vb2', G.P_VB2, H2], ['VW3', G.P_VW3, H2], ['Vb3', G.P_VB3, 1]];
    for (const [name, off, n] of ranges) for (let r = 0; r < 4; r++) picks.push([name, off + Math.floor(rnd() * n)]);
    const rows = [];
    for (const [name, idx] of picks) {
      const eps = 1e-4, keep = Pf[idx];
      Pf[idx] = keep + eps; const lpP = loss(Pf); Pf[idx] = keep - eps; const lpM = loss(Pf); Pf[idx] = keep;
      rows.push({ name, fd: (lpP - lpM) / (2 * eps), gpu: grad[idx - G.TRAIN0] });
    }
    return { rows, errors, kl: st2.kl, clipFrac: st2.clipFrac };
  });
  for (const e of res.errors) console.log('GPU ERROR:', e);
  console.log(`kl ${res.kl.toFixed(4)}, clipped fraction ${(100 * res.clipFrac).toFixed(0)}%`);
  let worst = 0;
  for (const r of res.rows) {
    const rel = Math.abs(r.fd - r.gpu) / Math.max(1e-6, Math.abs(r.fd), Math.abs(r.gpu));
    worst = Math.max(worst, Math.abs(r.fd) > 1e-5 ? rel : 0);
    console.log(`${r.name.padEnd(7)} finite-diff ${r.fd.toExponential(4)}  gpu ${r.gpu.toExponential(4)}  rel ${rel.toFixed(4)}`);
  }
  console.log(`worst relative error (gradients above 1e-5): ${worst.toFixed(4)}`);
} finally {
  await browser.close();
  server.close();
}
