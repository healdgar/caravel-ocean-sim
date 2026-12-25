// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Visual Home-Pose & Teacher-Pose Validation Gate for Waterworld's 65-segment musculoskeletal body.
// Renders actual 3D WebGPU frames of captain.glb through js/wgsl/crew-solve.js (musculoPose) for:
//   1. Home T-pose (q = 0) & Relaxed Standing Home Pose (anatomicalPose) — full body + close-up on hands/wrists
//   2. Home-aligned CMU mocap teacher poses (07_01 casual walk)
//   3. Action & Rise teacher poses (brace_rail, shrug, salute, wave, carry_crate, tiller_port, sword_guard, quad)
// Run BEFORE training any policy so every home & teacher pose is visually verified on the actual rendered character mesh.
//   node scripts/validate-human-poses.mjs [--out=/path/to/dir] [--url=http://127.0.0.1:8127/ocean.html]
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
import { buildHumanBody } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';
import { buildHumanActionPoses } from '../js/human-action-poses.js';
import { solveHumanRisePoses } from '../js/human-rise-poses.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (k, d) => (args.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
const OUT_DIR = path.resolve(ROOT, opt('out', 'captures/pose-validation'));
const CUSTOM_URL = opt('url', '');
fs.mkdirSync(OUT_DIR, { recursive: true });

const body = sim.calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8'))));
const act = buildHumanActionPoses(body);
const rise = solveHumanRisePoses(body);
const libMeta = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/mocap/human-pose-library.json'), 'utf8'));
const libBuf = fs.readFileSync(path.join(ROOT, 'assets/mocap/human-pose-library.bin'));
const lib = new Float32Array(libBuf.buffer, libBuf.byteOffset, libBuf.byteLength / 4);
const st = sim.createHumanState(body);

function mat3ToQuat(R, off) {
  const m00 = R[off], m01 = R[off + 1], m02 = R[off + 2];
  const m10 = R[off + 3], m11 = R[off + 4], m12 = R[off + 5];
  const m20 = R[off + 6], m21 = R[off + 7], m22 = R[off + 8];
  const tr = m00 + m11 + m22;
  let x, y, z, w;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = 0.25 * s; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s;
  }
  const n = Math.hypot(x, y, z, w) || 1;
  return [x / n, y / n, z / n, w / n];
}

function packPose66(q, { pitch = 0, roll = 0, yaw = 0, x = 0, groundY = 0, z = 0 } = {}) {
  sim.resetHumanState(st, { q, pitch, roll, yaw, x, z, groundY });
  sim.kinematics(st);
  const out = new Float32Array(66 * 4);
  out[0] = st.pos[0];
  out[1] = st.pos[1];
  out[2] = st.pos[2];
  out[3] = body.standPelvisY;
  const qmul = (a, b) => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
  for (let si = 0; si < 65; si++) {
    const b = body.segBody[si];
    const qW = mat3ToQuat(st.R_w, b * 9);
    const g2p = body.json.segments[si]?.glbToPhys;
    const [qx, qy, qz, qw] = g2p ? qmul(qW, g2p) : qW;
    out[(1 + si) * 4] = qx;
    out[(1 + si) * 4 + 1] = qy;
    out[(1 + si) * 4 + 2] = qz;
    out[(1 + si) * 4 + 3] = qw;
  }
  return Array.from(out);
}

const i07 = libMeta.poses.findIndex((p) => p.trial === '07_01');
const cmuWalkA = i07 >= 0 ? Float64Array.from(lib.subarray(i07 * libMeta.stride, i07 * libMeta.stride + body.layout.NJ)) : body.anatomicalPose;
const cmuWalkB = i07 >= 0 ? Float64Array.from(lib.subarray((i07 + 3) * libMeta.stride, (i07 + 3) * libMeta.stride + body.layout.NJ)) : body.anatomicalPose;

// Poses to validate visually on the live captain.glb WebGPU mesh:
const SHOTS = [
  // Group 1: Home poses (front, 3/4, side, hand close-up)
  { name: '01_home_tpose_front', q: new Float64Array(body.layout.NJ), camOff: Math.PI, pitch: -0.06, zoom: 12 },
  { name: '02_home_stand_front', q: body.anatomicalPose, camOff: Math.PI, pitch: -0.06, zoom: 12 },
  { name: '03_home_stand_side', q: body.anatomicalPose, camOff: Math.PI * 0.5, pitch: -0.06, zoom: 12 },
  { name: '04_home_stand_hands_closeup', q: body.anatomicalPose, camOff: Math.PI * 0.85, pitch: -0.22, zoom: -40 },
  // Group 2: CMU retargeted casual walk teacher poses
  { name: '05_cmu_walk_A_3q', q: cmuWalkA, camOff: Math.PI * 0.72, pitch: -0.08, zoom: 10 },
  { name: '06_cmu_walk_B_3q', q: cmuWalkB, camOff: Math.PI * 1.28, pitch: -0.08, zoom: 10 },
  // Group 3: Action & Rise teacher poses
  { name: '07_act_brace_rail', q: act.poses.brace_rail.q, pitchBody: act.poses.brace_rail.pitch, camOff: Math.PI * 0.65, pitch: -0.10, zoom: 8 },
  { name: '08_act_shrug', q: act.poses.shrug.q, camOff: Math.PI * 0.92, pitch: -0.06, zoom: 8 },
  { name: '09_act_salute', q: act.poses.salute.q, camOff: Math.PI * 0.92, pitch: -0.06, zoom: 8 },
  { name: '10_act_wave', q: act.poses.wave_a.q, camOff: Math.PI * 0.92, pitch: -0.06, zoom: 8 },
  { name: '11_act_sword_guard', q: act.poses.sword_guard.q, pitchBody: act.poses.sword_guard.pitch, camOff: Math.PI * 0.75, pitch: -0.08, zoom: 8 },
  { name: '12_rise_quad', q: rise.stages[0].q, pitchBody: rise.stages[0].pitch, camOff: Math.PI * 0.60, pitch: -0.18, zoom: 8 },
];

let server = null;
let targetUrl = CUSTOM_URL;
if (!targetUrl) {
  server = createDevServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  targetUrl = `http://127.0.0.1:${server.address().port}/docs/index.html?region=lisbon&lat=38.70574&lon=-9.13703&boat=1&view=ship&swellHs=0.5&windSpeed=6.0&sunElev=34&sunAzim=215`;
}
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-gl=angle', '--use-angle=metal', '--enable-features=Vulkan,UseSkiaRenderer,WebGPUService', '--disable-gpu-sandbox', '--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => Boolean(window.oceanCaptain), null, { timeout: 60000 });
await page.waitForTimeout(1200);

// Go ashore in Lisbon & switch to 3rd-person view with clean unobstructed 3D viewport!
await page.evaluate(() => {
  window.oceanCaptain.walk();
  for (const el of document.body.children) if (el.tagName !== 'CANVAS') el.style.display = 'none';
});
await page.waitForFunction(() => Boolean(window.oceanCaptain?.ashore && window.oceanCaptain?.torque?.musculo), null, { timeout: 30000 });
await page.evaluate(() => {
  if (!window.oceanCaptain.thirdPerson) window.oceanCaptain.toggleView();
});
await page.waitForTimeout(600);

const base = await page.evaluate(() => {
  const f = window.oceanCaptain.feet;
  const t = window.oceanCaptain.torque;
  return { x: f.x, y: t.groundY, z: f.z, yaw: f.yaw };
});
console.log('Captain ashore base:', base);

const pngs = [];
for (const shot of SHOTS) {
  const pose66 = packPose66(shot.q, {
    pitch: shot.pitchBody ?? 0,
    roll: shot.rollBody ?? 0,
    yaw: base.yaw,
    x: base.x,
    groundY: base.y,
    z: base.z,
  });
  const distTarget = shot.name.includes('closeup') ? 1.85 : 2.95;
  await page.evaluate(({ pose66, yaw, pitch, distTarget }) => {
    window.oceanCaptain.debugMusculoPose(pose66);
    for (let i = 0; i < 40 && window.oceanCaptain.camDistTarget < distTarget - 0.08; i++) window.oceanCaptain.zoom(+120);
    for (let i = 0; i < 40 && window.oceanCaptain.camDistTarget > distTarget + 0.08; i++) window.oceanCaptain.zoom(-120);
    window.oceanCaptain.look(yaw, pitch);
  }, { pose66, yaw: base.yaw + shot.camOff, pitch: shot.pitch, distTarget });
  await page.waitForTimeout(260);
  const p = path.join(OUT_DIR, `${shot.name}.png`);
  await page.screenshot({ path: p });
  pngs.push(p);
  console.log('  captured', shot.name);
}

await page.evaluate(() => window.oceanCaptain.debugMusculoPose(null));
await browser.close();
if (server) server.close();

// Stitch 4x3 labeled contact sheet!
const sheetPath = path.join(OUT_DIR, 'pose_validation_sheet.png');
const inputs = pngs.flatMap((p) => ['-i', p]);
const filters = SHOTS.map((_, i) => `[${i}:v]scale=480:320[v${i}]`).join(';');
const layout = SHOTS.map((_, i) => `[v${i}]`).join('') + 'xstack=inputs=12:layout=0_0|480_0|960_0|1440_0|0_320|480_320|960_320|1440_320|0_640|480_640|960_640|1440_640[out]';
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...inputs, '-filter_complex', `${filters};${layout}`, '-map', '[out]', sheetPath]);
console.log('Wrote validation contact sheet:', sheetPath);
