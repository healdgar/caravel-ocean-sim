import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createTAAResolveWGSL, createTAASharpenWGSL } from '../js/wgsl/temporal-aa.js';
import { TAA_HALTON_8, applyTAAProjectionJitter, taaJitterPixels } from '../js/temporal-aa.js';
import { GPU_PASS_NAMES, PRIMARY_GPU_PASS_NAMES } from '../js/profiler.js';

test('Pillar 6: Halton(2,3) 8-sample jitter sequence stays bounded in [-0.5, +0.5] px and shifts clip NDC accurately', () => {
  assert.equal(TAA_HALTON_8.length, 8);
  let sx = 0, sy = 0;
  for (let i = 0; i < 8; i++) {
    const [jx, jy] = taaJitterPixels(i);
    assert.ok(jx >= -0.5 && jx <= 0.5, `jx out of bounds: ${jx}`);
    assert.ok(jy >= -0.5 && jy <= 0.5, `jy out of bounds: ${jy}`);
    sx += jx; sy += jy;
  }
  assert.ok(Math.abs(sx / 8) < 0.15 && Math.abs(sy / 8) < 0.15, 'Halton(2,3) mean stays near pixel center');

  // Verify exact screen-pixel shift for WebGPU reverse-Z projection (proj[11] = -1, clip.w = -viewZ).
  const baseProj = new Float32Array(16);
  baseProj[0] = 1.2; baseProj[5] = 2.0; baseProj[11] = -1; baseProj[14] = 0.05;
  const outProj = new Float32Array(16);
  const W = 1280, H = 720, jx = 0.25, jy = -0.375;
  applyTAAProjectionJitter(outProj, baseProj, jx, jy, W, H);
  // Point at view space (0, 0, -10): clip.w = +10, clip.x = -10 * outProj[8], clip.y = -10 * outProj[9]
  const ndcX = (-10 * outProj[8]) / 10;
  const ndcY = (-10 * outProj[9]) / 10;
  const screenX = (ndcX * 0.5 + 0.5) * W;
  const screenY = (0.5 - ndcY * 0.5) * H;
  assert.ok(Math.abs((screenX - W * 0.5) - jx) < 1e-4, `screenX shift ${screenX - W * 0.5} !== ${jx}`);
  assert.ok(Math.abs((screenY - H * 0.5) - jy) < 1e-4, `screenY shift ${screenY - H * 0.5} !== ${jy}`);
});

test('Pillar 6: TAA resolve & RCAS sharpen WGSL shaders obey TBDR, variance clipping, and reserved-word rules', () => {
  const res4 = createTAAResolveWGSL({ samples: 4 });
  const res1 = createTAAResolveWGSL({ samples: 1 });
  const sharp = createTAASharpenWGSL();

  assert.match(res4, /fn\s+taaResolve\(/);
  assert.match(res4, /fn\s+taaSampleHistory\(/);
  assert.match(res4, /fn\s+taaClipAABB\(/);
  assert.match(res4, /taaRgbToYCoCg/);
  assert.match(res4, /texture_depth_multisampled_2d/);
  assert.match(res1, /texture_depth_2d/);
  assert.match(sharp, /fn\s+taaSharpen\(/);
  assert.match(sharp, /hitMin\s*=\s*-mnL/);
  assert.match(sharp, /hitMax\s*=\s*-\(1\.0\s*-\s*mxL\)/);

  for (const [name, src] of [['taaResolve', res4], ['taaSharpen', sharp]]) {
    const clean = src.replace(/\/\/[^\n]*/g, '');
    assert.ok(!/\bdiscard\b/.test(clean), `zero discard in ${name}`);
    assert.ok(!/\bmeta\b/.test(clean), `no WGSL reserved keyword meta in ${name}`);
  }
});

test('Pillar 6: GPU profiler registers TAA pass names & build bundle stays synchronized', () => {
  assert.ok(GPU_PASS_NAMES.includes('TAA resolve'));
  assert.ok(GPU_PASS_NAMES.includes('TAA sharpen'));
  assert.ok(PRIMARY_GPU_PASS_NAMES.includes('TAA resolve'));
  assert.ok(PRIMARY_GPU_PASS_NAMES.includes('TAA sharpen'));

  const built = fs.readFileSync('ocean.html', 'utf8');
  assert.match(built, /taaResolve/);
  assert.match(built, /taaSharpen/);
  assert.match(built, /window\.oceanTAA/);
});
