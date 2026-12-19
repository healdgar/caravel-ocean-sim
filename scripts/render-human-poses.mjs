// Draws poses from the pose library (assets/mocap/human-pose-library) on the body's own skeleton as stick figures:
// each segment from its joint to its children's joints, standing on the ground. Left limbs blue, right orange.
//   node scripts/render-human-poses.mjs <subject>_<trial> [--count=12] [--out=captures/poses.png]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildHumanBody } from '../js/human-body.js';
import { calibrateHumanBody, createHumanState, resetHumanState, kinematics } from '../js/human-body-sim.js';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const want = process.argv.slice(2).find((a) => !a.startsWith('--')) || '140_01';
const opt = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
const count = Number(opt('count', 12)), out = path.resolve(ROOT, opt('out', `captures/poses_${want}.png`));
const body = calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json')))));
const lib = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/mocap/human-pose-library.json')));
const data = new Float32Array(fs.readFileSync(path.join(ROOT, 'assets/mocap/human-pose-library.bin')).buffer.slice(0));
const ids = lib.poses.map((p, i) => [p, i]).filter(([p]) => p.trial === want).map(([, i]) => i);
if (!ids.length) throw new Error(`no poses for trial ${want}`);
const pick = Array.from({ length: Math.min(count, ids.length) }, (_, k) => ids[Math.floor(k * (ids.length - 1) / Math.max(1, Math.min(count, ids.length) - 1))]);
const cols = Math.min(6, pick.length), rows = Math.ceil(pick.length / cols), CW = 300, CH = 300, W = cols * CW, H = rows * CH, S = 135;
const img = Buffer.alloc(W * H * 3, 244);
const line = (x0, y0, x1, y1, c, w) => { const n = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0))); for (let i = 0; i <= n; i++) { const x = x0 + (x1 - x0) * i / n, y = y0 + (y1 - y0) * i / n; for (let dy = -w; dy <= w; dy++) for (let dx = -w; dx <= w; dx++) { const px = Math.round(x + dx), py = Math.round(y + dy); if (px >= 0 && px < W && py >= 0 && py < H && dx * dx + dy * dy <= w * w) { const k = (py * W + px) * 3; img[k] = c[0]; img[k + 1] = c[1]; img[k + 2] = c[2]; } } } };
const st = createHumanState(body), segs = body.json.segments;
pick.forEach((pi, cell) => {
  const o = pi * lib.stride, q = data.subarray(o, o + body.layout.NJ);
  resetHumanState(st, { q });
  st.quat.set(data.subarray(o + body.layout.NJ, o + body.layout.NJ + 4));
  st.pos[1] = 0; kinematics(st);
  let low = 9; for (let b = 0; b < body.layout.NB; b++) low = Math.min(low, st.p_w[b * 3 + 1]);
  st.pos[1] = 0.05 - low; kinematics(st);
  const cx = (cell % cols) * CW, cy = Math.floor(cell / cols) * CH, gy = cy + CH - 30;
  line(cx + 8, gy, cx + CW - 8, gy, [170, 170, 170], 1);
  // Two views: from the side (z across, y up) on the left half, from the front (x across) on the right half.
  for (const [ax, x0] of [[2, cx + CW * 0.28], [0, cx + CW * 0.72]]) {
    const pelv = st.p_w[ax];
    segs.forEach((s, si) => {
      if (si === 0) return;
      const a = body.segBody[s.parent] * 3, b = body.segBody[si] * 3;
      const col = s.name.endsWith('_l') ? [50, 100, 210] : (s.name.endsWith('_r') ? [225, 120, 40] : [70, 70, 70]);
      const wide = /^(thigh|calf|upperarm|lowerarm|spine|neck|head|foot)/.test(s.name) ? 2 : 1;
      line(x0 + (st.p_w[a + ax] - pelv) * S, gy - st.p_w[a + 1] * S, x0 + (st.p_w[b + ax] - pelv) * S, gy - st.p_w[b + 1] * S, col, wide);
    });
    const h = body.segBody[segs.findIndex((s) => s.name === 'head')] * 3;
    for (let t = 0; t < 20; t++) { const an = t / 20 * 6.283, r = 0.09 * S; line(x0 + (st.p_w[h + ax] - pelv) * S + Math.cos(an) * r, gy - (st.p_w[h + 1] + 0.1) * S + Math.sin(an) * r, x0 + (st.p_w[h + ax] - pelv) * S + Math.cos(an + 0.33) * r, gy - (st.p_w[h + 1] + 0.1) * S + Math.sin(an + 0.33) * r, [70, 70, 70], 1); }
  }
});
fs.mkdirSync(path.dirname(out), { recursive: true });
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-i', '-', out], { input: img });
console.log(`${want}: ${ids.length} poses in the library, drew ${pick.length} -> ${out}`);
