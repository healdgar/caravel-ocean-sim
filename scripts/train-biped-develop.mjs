// Developmental motor curriculum trainer. One network learns, a stage at a time: drag with the arms, crawl,
// hold the trunk rigid, stand up, stand braced on a rail, stand free, walk. Physics, policy and learner all run
// on the GPU in a headless page (scripts/biped-develop-gym.mjs); this launcher keeps the checkpoint on disk.
//
//   node scripts/train-biped-develop.mjs --stage=1 --updates=300 [--fresh] [--bodies=16384] [--horizon=16]
//
// Stage N trains task N mostly and keeps the earlier tasks in rotation. Checkpoint: js/models/.biped-develop-ckpt.json
// (all parameters, normaliser, difficulty levels); the policy the game can load: js/models/human-biped-develop-weights.js.
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
import { DEV_WEIGHT_FLOATS, DEV_OBS_DIM, DEV_H1, DEV_H2, DEV_ACT_DIM, DEV_NUM_TASKS, DEV_TASK_NAMES } from '../js/biped-develop-policy.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const num = (f, d) => { const h = args.find((a) => a.startsWith(f + '=')); return h ? Number(h.split('=')[1]) : d; };
const str = (f, d) => { const h = args.find((a) => a.startsWith(f + '=')); return h ? h.split('=')[1] : d; };
const STAGE = num('--stage', 1);
const ckptPath = path.join(ROOT, 'js/models/.biped-develop-ckpt.json');
const weightsPath = path.join(ROOT, 'js/models/human-biped-develop-weights.js');

// Stage N: 65% the new task, the rest spread over the tasks already learned. --tasks=drag:1,crawl:2 overrides.
const taskWeights = new Array(DEV_NUM_TASKS).fill(0);
if (str('--tasks', null)) {
  for (const part of str('--tasks').split(',')) { const [n, w] = part.split(':'); taskWeights[DEV_TASK_NAMES.indexOf(n)] = Number(w ?? 1); }
} else {
  const cur = STAGE - 1;
  taskWeights[cur] = cur === 0 ? 1 : 0.65;
  for (let k = 0; k < cur; k++) taskWeights[k] = 0.35 / cur;
}
const resume = !args.includes('--fresh') && fs.existsSync(ckptPath) ? JSON.parse(fs.readFileSync(ckptPath, 'utf8')) : null;
const cfg = {
  bodies: num('--bodies', 16384), horizon: num('--horizon', 16), minibatch: num('--minibatch', 16384), epochs: num('--epochs', 2), solverPasses: num('--solver-passes', 4),
  updates: num('--updates', 200), lr: num('--lr', 3e-4), lrMax: num('--lr-max', 1e-3), entCoef: num('--ent', 0.0005),
  initStd: num('--std', 0.35), maxStd: num('--max-std', 0.6), resetStd: num('--reset-std', 0), seed: num('--seed', 20261218),
  profile: args.includes('--profile'), reportEvery: num('--report', 5), saveEvery: num('--save', 25), taskWeights, resume, levels: null,
};
if (str('--levels', null)) { cfg.levels = new Array(DEV_NUM_TASKS).fill(null); for (const part of str('--levels').split(',')) { const [n, v] = part.split(':'); cfg.levels[DEV_TASK_NAMES.indexOf(n)] = Number(v); } }

function saveCheckpoint(ck) {
  fs.writeFileSync(ckptPath, JSON.stringify(ck));
  const all = Buffer.from(ck.params, 'base64');
  const actor = all.subarray(0, DEV_WEIGHT_FLOATS * 4).toString('base64');
  fs.writeFileSync(weightsPath, `// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Developmental whole-body motor policy weights (js/biped-develop-policy.js), written by scripts/train-biped-develop.mjs
// after ${ck.updates} updates. ${DEV_OBS_DIM} -> ${DEV_H1} tanh -> ${DEV_H2} tanh -> ${DEV_ACT_DIM} (${DEV_WEIGHT_FLOATS} floats).

const DEV_WEIGHTS_B64 = '${actor}';

function decodeDevWeights(b64) {
  let bytes;
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    const bin = atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Float32Array(copy.buffer);
}

export const HUMAN_BIPED_DEVELOP_WEIGHTS = decodeDevWeights(DEV_WEIGHTS_B64);
`);
}

const server = createDevServer();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog', '--enable-features=WebGPUService', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
});
try {
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text().slice(0, 500)); });
  page.on('pageerror', (e) => console.error('[page error]', String(e).slice(0, 800)));
  await page.exposeFunction('devReport', (r) => {
    const t = Object.entries(r.tasks).map(([n, s]) => `${n}[L${s.level.toFixed(2)} n${s.n} ok${(100 * s.success).toFixed(0)}% m${s.metric.toFixed(2)} ret${s.ret.toFixed(1)} len${s.len.toFixed(0)}${s.fell > 0 ? ` fell${(100 * s.fell).toFixed(0)}%` : ''}]`).join(' ');
    console.log(`[upd ${r.upd}/${r.of} ${r.sec.toFixed(0)}s ${Math.round(r.stepsPerSec / 1000)}k steps/s roll ${r.rollMs.toFixed(0)}ms learn ${r.learnMs.toFixed(0)}ms] kl=${r.kl.toFixed(4)} lr=${r.lr.toExponential(1)} std=${r.std.toFixed(2)} | ${t}`);
    for (const e of r.gpuErrors) console.log('GPU ERROR:', e);
  });
  await page.exposeFunction('devCheckpoint', (ck) => saveCheckpoint(ck));
  await page.route('**/__develop-gym', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`http://127.0.0.1:${server.address().port}/__develop-gym`);
  console.log(`stage ${STAGE}: tasks ${taskWeights.map((w, k) => (w > 0 ? `${DEV_TASK_NAMES[k]} ${(100 * w).toFixed(0)}%` : '')).filter(Boolean).join(', ')}; ${cfg.bodies} bodies x ${cfg.horizon} ticks; ${resume ? `resuming at update ${resume.updates}` : 'fresh weights'}`);
  const res = await page.evaluate(async (cfg) => {
    const { runDevGym } = await import('/scripts/biped-develop-gym.mjs');
    return runDevGym(cfg);
  }, cfg);
  if (res.profile) console.log('ms per dispatch:', JSON.stringify(Object.fromEntries(Object.entries(res.profile).map(([k, v]) => [k, +v.toFixed(2)]))));
  else console.log(`done: ${(res.steps / 1e6).toFixed(1)}M body-steps in ${res.seconds.toFixed(0)} s`);
} finally {
  await browser.close();
  server.close();
}
