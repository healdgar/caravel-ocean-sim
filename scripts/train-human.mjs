// Developmental motor curriculum trainer for the musculoskeletal human body. One network learns, a stage at a time:
// drag with the arms, crawl, hold the trunk rigid, stand up, stand braced, stand free, walk. It chooses target poses;
// the pose teacher fires the muscles. Physics, policy and learner all run on the GPU in a headless page
// (scripts/human-gym.mjs); this launcher keeps the checkpoint on disk.
//
//   node scripts/train-human.mjs --stage=1 --updates=300 [--fresh] [--bodies=4096] [--horizon=32]
//
// Stage N trains task N mostly and keeps the earlier tasks in rotation. Checkpoint: js/models/.human-motor-ckpt.json
// (all parameters, normaliser, difficulty levels); the policy itself: js/models/human-motor-weights.js.
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
import { buildHumanBody } from '../js/human-body.js';
import { calibrateHumanBody } from '../js/human-body-sim.js';
import { humanPolicySpec, HUMAN_NUM_TASKS as DEV_NUM_TASKS, HUMAN_TASK_NAMES as DEV_TASK_NAMES } from '../js/human-policy.js';
import { HUMAN_GYM_MODES } from '../js/wgsl/human-gym.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const num = (f, d) => { const h = args.find((a) => a.startsWith(f + '=')); return h ? Number(h.split('=')[1]) : d; };
const str = (f, d) => { const h = args.find((a) => a.startsWith(f + '=')); return h ? h.split('=')[1] : d; };
const STAGE = num('--stage', 1);
// --name=<skill>: a specialist of its own (checkpoint .human-motor-<skill>-ckpt.json, weights human-motor-<skill>-weights.js).
// Default 'musculo' prevents clobbering js/models/human-motor-weights.js (used by js/crew-solve.js).
// --from=<checkpoint file>: start a new specialist from another's checkpoint (its difficulty levels are not carried).
const NAME = str('--name', 'musculo');
const ckptPath = path.join(ROOT, `js/models/.human-motor-${NAME}-ckpt.json`);
const weightsPath = path.join(ROOT, `js/models/human-motor-${NAME}-weights.js`);

// Stage N: 65% the new task, the rest spread over the tasks already learned. --tasks=drag:1,crawl:2 overrides.
const taskWeights = new Array(DEV_NUM_TASKS).fill(0);
if (str('--tasks', null)) {
  for (const part of str('--tasks').split(',')) { const [n, w] = part.split(':'); taskWeights[DEV_TASK_NAMES.indexOf(n)] = Number(w ?? 1); }
} else {
  const cur = STAGE - 1;
  taskWeights[cur] = cur === 0 ? 1 : 0.65;
  for (let k = 0; k < cur; k++) taskWeights[k] = 0.35 / cur;
}
let resume = !args.includes('--fresh') && fs.existsSync(ckptPath) ? JSON.parse(fs.readFileSync(ckptPath, 'utf8')) : null;
if (!resume && str('--from', null)) { resume = JSON.parse(fs.readFileSync(path.resolve(ROOT, str('--from')), 'utf8')); resume.levels = resume.levels.map(() => 0); resume.updates = 0; }
const DIRECT_MUSCLE = args.includes('--muscle') || !!resume?.directMuscle;
const SPEC = humanPolicySpec(calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8')))), { directMuscle: DIRECT_MUSCLE });
const DEV_WEIGHT_FLOATS = SPEC.WEIGHTS, DEV_OBS_DIM = SPEC.OBS, DEV_H1 = SPEC.H1, DEV_H2 = SPEC.H2, DEV_ACT_DIM = SPEC.ACT;
const MODE_NAME = str('--mode', 'default');
const TASK_MODE = HUMAN_GYM_MODES[MODE_NAME] ?? Number(MODE_NAME) ?? 0;
const cfg = {
  bodies: num('--bodies', 4096), horizon: num('--horizon', 32), minibatch: num('--minibatch', 16384), epochs: num('--epochs', 2), solverPasses: num('--solver-passes', 4),
  updates: num('--updates', 200), lr: num('--lr', 3e-4), lrMax: num('--lr-max', 1e-3), entCoef: num('--ent', 0.0005), gamma: num('--gamma', 0.99),
  stdTo: num('--std-to', 0), stdOver: num('--std-over', 200), evalOnly: args.includes('--eval'), targetKl: num('--kl', DIRECT_MUSCLE ? 0.045 : 0.016), criticWarmup: num('--critic-warmup', 0), levelMin: num('--level-min', 0), poseSubjects: str('--pose-subjects', null)?.split(',').map(Number) ?? null, initStd: num('--std', 0.35), maxStd: num('--max-std', 0.6), resetStd: num('--reset-std', 0), seed: num('--seed', 20261218),
  profile: args.includes('--profile'), reportEvery: num('--report', 5), saveEvery: num('--save', 25), taskWeights, resume, levels: null, taskMode: TASK_MODE, directMuscle: DIRECT_MUSCLE, getupCore: args.includes('--getup-core'), getupFloor: args.includes('--getup-floor'), getupHk: args.includes('--getup-hk'), getupRise: args.includes('--getup-rise'), getupTripod: args.includes('--getup-tripod'), getupTripodFloor: args.includes('--getup-tripod-floor'), getupTrials: str('--getup-trials', null)?.split(',').filter(Boolean) ?? null, kinRefWeight: num('--kin-ref', 0), metabScale: num('--metab-scale', 1.0), morphDr: args.includes('--morph-dr'), morphRamp: num('--morph-ramp', 150), morphStart: num('--morph-start', 0),
};
if (str('--levels', null)) { cfg.levels = new Array(DEV_NUM_TASKS).fill(null); for (const part of str('--levels').split(',')) { const [n, v] = part.split(':'); cfg.levels[DEV_TASK_NAMES.indexOf(n)] = Number(v); } }

// The best state seen is kept beside the running checkpoint (…-best.json and …-best-weights.js): a run can climb and
// then lose a skill outright (stand-up went 85% -> 0% inside one run and its only checkpoint was the collapsed one).
// Best = furthest along: each trained task's difficulty level plus its latest pass rate.
let lastScore = -1, bestScore = -1;
if (!args.includes('--fresh')) {
  try { bestScore = JSON.parse(fs.readFileSync(ckptPath.replace(/ckpt\.json$/, 'best.json'), 'utf8')).score ?? -1; } catch { /* none yet */ }
}
function writeWeightsFile(outPath, ck) {
  const all = Buffer.from(ck.params, 'base64');
  const actor = all.subarray(0, DEV_WEIGHT_FLOATS * 4).toString('base64');
  fs.writeFileSync(outPath, `// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Motor policy weights for the musculoskeletal human body (js/human-policy.js), written by scripts/train-human.mjs
// after ${ck.updates} updates. ${DEV_OBS_DIM} -> ${DEV_H1} tanh -> ${DEV_H2} tanh -> ${DEV_ACT_DIM} (${DEV_WEIGHT_FLOATS} floats${DIRECT_MUSCLE ? ', direct 299-muscle excitations C_MODE=0' : ''}).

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

export const HUMAN_MOTOR_DIRECT_MUSCLE = ${DIRECT_MUSCLE};
export const HUMAN_MOTOR_WEIGHTS = decodeDevWeights(DEV_WEIGHTS_B64);
`);
}
function saveCheckpoint(ck) {
  const fullCk = DIRECT_MUSCLE ? { ...ck, directMuscle: true } : ck;
  if (lastScore > bestScore) {
    bestScore = lastScore;
    fs.writeFileSync(ckptPath.replace(/ckpt\.json$/, 'best.json'), JSON.stringify({ ...fullCk, score: lastScore }));
    writeWeightsFile(weightsPath.replace(/weights\.js$/, 'best-weights.js'), ck);
  }
  fs.writeFileSync(ckptPath, JSON.stringify(fullCk));
  writeWeightsFile(weightsPath, ck);
}

const server = createDevServer();
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const defaultChrome = isMac
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  : isWin
    ? (fs.existsSync('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')
      ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
      : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
    : undefined;
const executablePath = process.env.CHROMIUM_PATH || (defaultChrome && fs.existsSync(defaultChrome) ? defaultChrome : undefined);
const platformGpuArgs = isMac
  ? ['--use-angle=metal']
  : isWin
    ? ['--headless=new', '--ignore-gpu-blocklist']
    : ['--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist'];
const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : {}),
  headless: true,
  args: ['--enable-unsafe-webgpu', ...platformGpuArgs, '--disable-gpu-watchdog', '--enable-features=WebGPUService', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
});
try {
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text().slice(0, 500)); });
  page.on('pageerror', (e) => console.error('[page error]', String(e).slice(0, 800)));
  await page.exposeFunction('devReport', (r) => {
    const taskScore = Object.values(r.tasks).reduce((t, x) => t + x.level + 0.5 * x.success, 0);
    // When morph-DR is ramping, prioritize full-morphology updates so an early easy adult-male peak never freezes -best.json.
    lastScore = cfg.morphDr ? (r.morphFrac ?? 0) * 10 + taskScore : taskScore;
    const mTag = cfg.morphDr ? ` morph=${(r.morphFrac ?? 0).toFixed(2)}` : '';
    const t = Object.entries(r.tasks).map(([n, s]) => `${n}[L${s.level.toFixed(2)} n${s.n} ok${(100 * s.success).toFixed(0)}% m${s.metric.toFixed(2)} ret${s.ret.toFixed(1)} len${s.len.toFixed(0)}${s.fell > 0 ? ` fell${(100 * s.fell).toFixed(0)}%` : ''}]`).join(' ');
    console.log(`[upd ${r.upd}/${r.of} ${r.sec.toFixed(0)}s ${Math.round(r.stepsPerSec / 1000)}k steps/s roll ${r.rollMs.toFixed(0)}ms learn ${r.learnMs.toFixed(0)}ms] kl=${r.kl.toFixed(4)} lr=${r.lr.toExponential(1)} std=${r.std.toFixed(2)} adv=${Number(r.advStd).toExponential(1)}${mTag} | ${t}`);
    for (const e of r.gpuErrors) console.log('GPU ERROR:', e);
    if (r.gpuErrors.length) { console.log('stopping: the GPU rejected a shader or call, so nothing after it is training'); process.exit(1); }
  });
  await page.exposeFunction('devCheckpoint', (ck) => saveCheckpoint(ck));
  await page.route('**/__human-gym', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`http://127.0.0.1:${server.address().port}/__human-gym`);
  console.log(`stage ${STAGE}: tasks ${taskWeights.map((w, k) => (w > 0 ? `${DEV_TASK_NAMES[k]} ${(100 * w).toFixed(0)}%` : '')).filter(Boolean).join(', ')}; ${cfg.bodies} bodies x ${cfg.horizon} ticks; ${resume ? `resuming at update ${resume.updates}` : 'fresh weights'}`);
  const res = await page.evaluate(async (cfg) => {
    const { runHumanGym } = await import('/scripts/human-gym.mjs');
    return runHumanGym(cfg);
  }, cfg);
  if (res.profile) console.log('ms per dispatch:', JSON.stringify(Object.fromEntries(Object.entries(res.profile).map(([k, v]) => [k, +v.toFixed(2)]))));
  else console.log(`done: ${(res.steps / 1e6).toFixed(1)}M body-steps in ${res.seconds.toFixed(0)} s`);
} finally {
  await browser.close();
  server.close();
}
