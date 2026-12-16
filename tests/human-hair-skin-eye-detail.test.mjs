// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  HAIR_CONTINUUM_TYPES,
  HAIR_FAR_HANDOFF_LASH_M,
  HAIR_CLUSTER_ROOT_MIN_LASH_M,
} from '../js/hair-continuum.js';
import {
  CREW_CONTINUUM_MATERIAL,
  HAIR_CONTINUUM_MATERIAL,
  crewContinuumHairStandWGSL,
} from '../js/wgsl/crew-continuum.js';
import { humanSkeleton206StandWGSL } from '../js/wgsl/human-skeleton-206.js';
import { buildSkinDetailTextureData } from '../js/skin-detail-texture.js';

test('procedural mipmapped dermal micro-pore + Langer-line texture generates valid seamless mips', () => {
  const mips = buildSkinDetailTextureData(256);
  assert.equal(mips.length, 9, '256x256 produces 9 complete mip levels down to 1x1');
  assert.equal(mips[0].size, 256);
  assert.equal(mips[0].data.length, 256 * 256 * 4);
  assert.equal(mips[mips.length - 1].size, 1);

  // Verify non-trivial pore normal relief, cavity variance, and neutral mean tangent normal (~128)
  const d0 = mips[0].data;
  let sumNx = 0, sumNy = 0, minC = 255, maxC = 0, minR = 255, maxR = 0;
  const N = 256 * 256;
  for (let i = 0; i < N; i++) {
    sumNx += d0[i * 4];
    sumNy += d0[i * 4 + 1];
    const c = d0[i * 4 + 2];
    const r = d0[i * 4 + 3];
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
  }
  const meanNx = sumNx / N;
  const meanNy = sumNy / N;
  assert.ok(Math.abs(meanNx - 127.5) < 4.0, `mean tangent normal X should be neutral (~127.5), got ${meanNx.toFixed(2)}`);
  assert.ok(Math.abs(meanNy - 127.5) < 4.0, `mean tangent normal Y should be neutral (~127.5), got ${meanNy.toFixed(2)}`);
  assert.ok(maxC - minC >= 30, `pore cavity AO range should have real micro-relief, got ${minC}..${maxC}`);
  assert.ok(maxR - minR >= 18, `sebum micro-roughness range should vary across pores, got ${minR}..${maxR}`);
});

test('GTA VI Marschner multi-fiber hair + physical 3D eyelash/eyebrow continuum preserves TBDR & binding budgets', () => {
  assert.equal(HAIR_CONTINUUM_TYPES.length, 14);
  assert.equal(HAIR_CONTINUUM_TYPES[12].id, 'lashes-brows-m');
  assert.equal(HAIR_CONTINUUM_TYPES[12].slot, 'lashbrow');
  assert.equal(HAIR_CONTINUUM_TYPES[13].id, 'lashes-brows-f');
  assert.equal(HAIR_CONTINUUM_TYPES[13].slot, 'lashbrow');
  assert.ok(HAIR_FAR_HANDOFF_LASH_M > 0 && HAIR_CLUSTER_ROOT_MIN_LASH_M > HAIR_FAR_HANDOFF_LASH_M);

  const standSrc = crewContinuumHairStandWGSL();
  assert.match(standSrc, /hairRecords\[person\*3u\+2u\]/, 'hair stand emits 3rd continuum record for 3D eyelashes & eyebrows');
  assert.match(standSrc, /0x20000000u/, 'marks lash/brow records with bit 29 flag for rigid eye-anchor fit');

  const hairWgsl = HAIR_CONTINUUM_MATERIAL.wgsl().replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(hairWgsl, /\bdiscard\b/, 'hair shader never uses discard in opaque/main pass');
  assert.match(hairWgsl, /isLashBrow/, 'hair shader handles physical eyelashes & 3D eyebrows');
  assert.match(hairWgsl, /isEyelash/, 'hair shader distinguishes eyelashes from brows via lockTone');
  assert.match(hairWgsl, /ign/, 'hair shader uses Interleaved Gradient Noise MSAA coverage dithering');
  assert.match(hairWgsl, /specR/, 'hair shader evaluates Marschner R primary cuticle specular');
  assert.match(hairWgsl, /specTRT/, 'hair shader evaluates Marschner TRT pigment-tinted caustic sheen');
  assert.match(hairWgsl, /transTT/, 'hair shader evaluates Marschner TT backlit transmission');
  assert.match(hairWgsl, /multiBounce/, 'hair shader evaluates Dual Scattering multi-bounce hair diffuse');
});

test('close-up skin dermal pores, organic imperfections, FACS wrinkles, lips, SSS, and corneal-refraction eyes satisfy WGSL limits', () => {
  assert.ok(CREW_CONTINUUM_MATERIAL.varyings.length <= 16, `crew material uses ${CREW_CONTINUUM_MATERIAL.varyings.length} varyings (<= 16 limit)`);
  assert.ok(CREW_CONTINUUM_MATERIAL.varyings.some(([name]) => name === 'facsW'), 'forwards live FACS wrinkle weights');

  const crewWgsl = CREW_CONTINUUM_MATERIAL.wgsl().replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(crewWgsl, /\bdiscard\b/, 'crew skin/eye shader never uses discard');
  assert.match(crewWgsl, /skinDetailTex/, 'samples mipmapped dermal pore texture');
  assert.match(crewWgsl, /skinOrganicSpot/, 'uses organic Voronoi radial spots instead of square grid voxels');
  assert.match(crewWgsl, /lpGroove/, 'models vertical vermilion lip micro-pleats and moist satin sheen');
  assert.match(crewWgsl, /lipMoistMask/, 'models moist vermilion lip specular');
  assert.match(crewWgsl, /skinCurv/, 'evaluates curvature-driven pre-integrated SSS');
  assert.match(crewWgsl, /corneaN/, 'computes protruding physical corneal dome normal');
  assert.match(crewWgsl, /refract\(/, 'computes physical Snell corneal refraction (IOR 1.376) onto recessed iris plane');
  assert.match(crewWgsl, /irisDishN/, 'models concave iris dish normal & opposite-side corneal caustic pooling');
  assert.match(crewWgsl, /cryptMask/, 'models recessed iris Fuchs crypts & scalloped collarette');
  assert.match(crewWgsl, /sclCap/, 'models subtle branching scleral micro-capillaries');
  assert.match(crewWgsl, /meniscus/, 'models glistening lower-lid tear meniscus');

  // Verify 206-bone internal skeleton does not poke through living faces at conversational portrait distance (40-75 cm)
  const skelStand = humanSkeleton206StandWGSL();
  assert.match(skelStand, /distCamXZ<0\.22/, 'internal 206-bone skeleton stays hidden until camera physically enters body envelope');
  assert.doesNotMatch(skelStand, /distCam<0\.78/, 'legacy 78 cm nearPeer poke-through radius is removed');

  const build = fs.readFileSync('build.mjs', 'utf8');
  assert.ok(build.includes("'js/skin-detail-texture.js'"), 'build.mjs bundles js/skin-detail-texture.js');
});
