import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CREW_CLOTH_SHEEN, CREW_RENDER, crewRenderWGSL } from '../js/wgsl/crew.js';
import {
  CREW_CONTINUUM_MATERIAL,
  HAIR_CONTINUUM_MATERIAL,
  crewContinuumStandWGSL,
} from '../js/wgsl/crew-continuum.js';
import { continuumKinds } from '../js/wgsl/continuum-kinds.js';

test('Pillar 4: crew skin dual-lobe T-zone specular, micro-pores, cavity AO, and cloth sheen parity', () => {
  const shipped = CREW_RENDER;
  const zeroSheen = crewRenderWGSL(0);
  assert.equal(shipped, crewRenderWGSL(CREW_CLOTH_SHEEN));
  assert.notEqual(shipped, zeroSheen);

  // Skin micro-pores (3-frequency band-limited), T-zone dual-lobe sebum specular, cavity AO & vellus sheen.
  assert.match(shipped, /skinPoreFade/);
  assert.match(shipped, /oilRough/);
  assert.match(shipped, /oilSpec/);
  assert.match(shipped, /tZone/);
  assert.match(shipped, /underCavity/);
  assert.match(shipped, /vellusSheen/);

  // Tactile twill/slub weave, footwear leather sheen & lower-hem dust patina gated by clothGate.
  assert.match(shipped, /twillDiag/);
  assert.match(shipped, /bootZone[\s\S]*clothGate/);
  assert.match(shipped, /hemDust[\s\S]*clothGate/);
  assert.match(zeroSheen, /clothGate=\(1\.0-clamp\(v\.skin,0\.0,1\.0\)\)\*0\.0000/);
  assert.ok(!/\bdiscard\b/.test(shipped), 'zero discard in crew fragment shader (TBDR rule)');
});

test('Pillar 4: dressed-body wet-cornea catchlight, close-up hair root/under-hair AO & mid/far hair fullness preserved', () => {
  const crewMat = CREW_CONTINUUM_MATERIAL.wgsl();
  const hairMat = HAIR_CONTINUUM_MATERIAL.wgsl();

  // Unified physical 3D spherical eyeball path for ALL humans (undressed OR dressed with has3DEyeballs) + legacy dressedEye fallback.
  assert.match(crewMat, /let\s+has3DEyes\s*=\s*!hasBakedCloth\|\|crewWear\[10u\]\.w<\s*-0\.5/);
  assert.match(crewMat, /let\s+isEye\s*=\s*has3DEyes/);
  assert.match(crewMat, /dressedEye/);
  assert.match(crewMat, /cCatch/);
  assert.ok(!/\bdiscard\b/.test(crewMat), 'zero discard in crew continuum material');

  // Hair: close-up root & under-hair volumetric AO + per-strand cuticle exponent, while preserving thinFill fullness.
  assert.match(hairMat, /rootAO=mix\(0\.24,1\.0,smoothstep\(0\.0,0\.34,along\)\)\*mix\(0\.70,1\.0/);
  assert.match(hairMat, /expR=mix\(44\.0,108\.0,wet\.y\)/);
  assert.match(hairMat, /thinFill=smoothstep\(0\.20,0\.65,crossFw\)/);
  assert.match(hairMat, /max\(baseAlpha,0\.96\*tipPreserve\)/);
  assert.ok(!/\bdiscard\b/.test(hairMat.replace(/\/\/[^\n]*/g, '')), 'zero discard in hair continuum material');
});

test('Pillar 4: GPU grounded slope foot IK & close-up head look-at in ashore stand, afloat stand frame-free', () => {
  const ashore = crewContinuumStandWGSL(true);
  const afloat = crewContinuumStandWGSL(false);

  // Ashore stand has workgroup-shared 2-bone slope foot IK, ankle slope tilt, pelvis drop, and head/neck look-at.
  assert.match(ashore, /var<workgroup>\s+crewStandGround:vec4f;/);
  assert.match(ashore, /fn\s+crewStandRotAxis\(/);
  assert.match(ashore, /fn\s+crewStandTiltUp\(/);
  assert.match(ashore, /footLiftL/);
  assert.match(ashore, /footLiftR/);
  assert.match(ashore, /pelvisDrop/);
  assert.match(ashore, /lookYaw/);
  assert.match(ashore, /lookPitch/);

  // Afloat stand stays completely free of Frame uniform binding 0 (deck IK lives in crew-solve.js).
  assert.ok(!/@binding\(0\)\s+var<uniform>\s+F:Frame;/.test(afloat), 'afloat stand does not bind Frame uniform');
  assert.ok(!/crewStandGround/.test(afloat), 'afloat stand omits ashore slope IK');
});

test('Pillar 4: GPU cloth wind & stride ripple on dressed-body skirts/hems in SKINNED kind', () => {
  const skinned = continuumKinds().find((k) => k.name === 'Skinned');
  assert.ok(skinned, 'Skinned continuum kind exists');
  const wgsl = skinned.wgsl();
  assert.match(wgsl, /skirtMask/);
  assert.match(wgsl, /breezeAmp/);
  assert.match(wgsl, /inward<0\.0\)\{delta-=out\.normal\*inward/);
});

test('Pillar 4: built bundle stays synchronized with Pillar 4 character shaders', () => {
  const built = fs.readFileSync('ocean.html', 'utf8');
  assert.match(built, /oilSpec/);
  assert.match(built, /dressedEye/);
  assert.match(built, /crewStandTiltUp/);
  assert.match(built, /skirtMask/);
});
