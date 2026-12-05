import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SKY_RENDER_FUNCS } from '../js/wgsl/sky.js';
import { createScreenLightingApplyWGSL } from '../js/wgsl/screen-lighting.js';
import { createOpticalDoFWGSL } from '../js/wgsl/optical-dof.js';
import { GPU_PASS_NAMES, PRIMARY_GPU_PASS_NAMES } from '../js/profiler.js';

test('Pillar 7: surfaceAir uses analytical height-based coastal sea-haze & valley mist without near washout', () => {
  assert.match(SKY_RENDER_FUNCS, /marineInt=select\(exp\(-y0\/210\.0\)/);
  assert.match(SKY_RENDER_FUNCS, /valleyInt=select\(exp\(-y0\/24\.0\)/);
  assert.match(SKY_RENDER_FUNCS, /mistGate=smoothstep\(320\.0,1400\.0,d\)/);
  assert.match(SKY_RENDER_FUNCS, /mistWarm=mix\(/);
});

test('Pillar 7: bent-normal sky visibility applies directional alley chromatic depth in screen-lighting apply', () => {
  const apply4 = createScreenLightingApplyWGSL({ samples: 4 });
  assert.match(apply4, /alleyDepth/);
  assert.match(apply4, /skyVisT\s*=\s*smoothstep/);
  assert.ok(!/\bdiscard\b/.test(apply4.replace(/\/\/[^\n]*/g, '')));
});

test('Pillar 7: optical DoF compute shader supports spyglass auto-focus & dialogue bokeh with zero discard', () => {
  const dof4 = createOpticalDoFWGSL({ samples: 4 });
  const dof1 = createOpticalDoFWGSL({ samples: 1 });
  assert.match(dof4, /fn\s+opticalDoF\(/);
  assert.match(dof4, /fn\s+dofAutoFocusZ\(/);
  assert.match(dof4, /fn\s+dofSignedCoC\(/);
  assert.match(dof4, /DOF_GOLDEN_ANGLE/);
  assert.match(dof4, /texture_depth_multisampled_2d/);
  assert.match(dof1, /texture_depth_2d/);
  const clean = dof4.replace(/\/\/[^\n]*/g, '');
  assert.ok(!/\bdiscard\b/.test(clean), 'zero discard in opticalDoF');
  assert.ok(!/\bmeta\b/.test(clean), 'no WGSL reserved keyword meta in opticalDoF');
});

test('Pillar 7: profiler registers Optical DoF & built bundle syncs filmic calibration, valley mist & DoF', () => {
  assert.ok(GPU_PASS_NAMES.includes('Optical DoF'));
  assert.ok(PRIMARY_GPU_PASS_NAMES.includes('Optical DoF'));

  const built = fs.readFileSync('ocean.html', 'utf8');
  assert.match(built, /opticalDoF/);
  assert.match(built, /window\.oceanDoF/);
  assert.match(built, /valleyMist/);
  assert.match(built, /goldenBell/);
});
