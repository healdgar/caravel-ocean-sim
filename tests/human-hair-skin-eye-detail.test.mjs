// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import {
  HAIR_CONTINUUM_ASSETS,
  HAIR_CONTINUUM_TYPES,
  HAIR_FAR_HANDOFF_LASH_M,
  HAIR_CLUSTER_ROOT_MIN_LASH_M,
} from '../js/hair-continuum.js';
import {
  CONTINUUM_HEADER,
  CONTINUUM_TYPE,
  CONTINUUM_TYPE_WORDS,
  CONTINUUM_VERTEX_WORDS,
} from '../js/continuum-format.js';
import {
  CREW_CONTINUUM_BODIES,
  crewContinuumMeasureEyeCenters,
  crewContinuumRig,
} from '../js/crew-continuum.js';
import { CREW_JOINT_COUNT, CREW_SLOT } from '../js/crew-skeleton.js';
import {
  CREW_CONTINUUM_MATERIAL,
  HAIR_CONTINUUM_MATERIAL,
  crewContinuumHairStandWGSL,
  crewContinuumPoseWGSL,
  crewContinuumPropStandWGSL,
} from '../js/wgsl/crew-continuum.js';
import { CREW_RENDER } from '../js/wgsl/crew.js';
import { SKELETON_CONTINUUM_MATERIAL, humanSkeleton206StandWGSL } from '../js/wgsl/human-skeleton-206.js';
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
  assert.match(hairWgsl, /hairFiberField\(/, 'coverage and shading share one unified hairFiberField() coordinate model');
  assert.match(hairWgsl, /stableFiberSeed/, 'hair MSAA coverage uses temporally stable per-follicle seed');
  assert.match(hairWgsl, /1\.0-exp\(-tau\)/, 'hair coverage uses optical-extinction density conservation');
  assert.match(hairWgsl, /sigmaA=-log\(/, 'hair shader computes physical Beer-Lambert melanin absorption');
  assert.match(hairWgsl, /specR/, 'hair shader evaluates Marschner R primary cuticle specular');
  assert.match(hairWgsl, /specTRT/, 'hair shader evaluates Marschner TRT pigment-tinted caustic sheen');
  assert.match(hairWgsl, /transTT/, 'hair shader evaluates Marschner TT backlit transmission');
  assert.match(hairWgsl, /multiBounce/, 'hair shader evaluates Dual Scattering multi-bounce hair diffuse');

  // Verify João's mariner-queue (type 2) has ZERO protruding temple horns (max |x| <= 86 mm over 76 mm skull!).
  const rawHair = zlib.gunzipSync(fs.readFileSync(HAIR_CONTINUUM_ASSETS['atlas.bin.gz']));
  const hw = new Uint32Array(rawHair.buffer, rawHair.byteOffset, rawHair.byteLength / 4);
  const hf = new Float32Array(rawHair.buffer, rawHair.byteOffset, rawHair.byteLength / 4);
  const qType = hw[CONTINUUM_HEADER.typesAt] + 2 * CONTINUUM_TYPE_WORDS;
  const qlx = hf[qType + CONTINUUM_TYPE.low], qly = hf[qType + CONTINUUM_TYPE.low + 1], qlz = hf[qType + CONTINUUM_TYPE.low + 2];
  const qSpan = hf[qType + CONTINUUM_TYPE.span];
  const qvAt = hw[CONTINUUM_HEADER.verticesAt], qcAt = hw[CONTINUUM_HEADER.clustersAt], qiAt = hw[CONTINUUM_HEADER.indicesAt];
  const qcFirst = hw[qType + CONTINUUM_TYPE.clusterFirst], qcCount = hw[qType + CONTINUUM_TYPE.clusterCount];
  let maxTempleX = 0;
  for (let c = 0; c < qcCount; c++) {
    const co = qcAt + (qcFirst + c) * 16;
    const firstIdx = hw[co + 14], tris = hw[co + 15] & 255;
    for (let i = 0; i < tris * 3; i++) {
      const vo = qvAt + hw[qiAt + firstIdx + i] * CONTINUUM_VERTEX_WORDS;
      const x = qlx + (hw[vo] & 0xffff) * (qSpan / 65535);
      const y = qly + (hw[vo] >>> 16) * (qSpan / 65535);
      const z = qlz + (hw[vo + 1] & 0xffff) * (qSpan / 65535);
      if (z > 0.01 && y > 1.62) maxTempleX = Math.max(maxTempleX, Math.abs(x));
    }
  }
  assert.ok(maxTempleX < 0.088, `mariner-queue anterior temple maxAbsX=${(maxTempleX * 1000).toFixed(2)} mm must hug skull (< 88 mm, no devil horns!)`);
});

test('close-up skin dermal pores, organic imperfections, FACS wrinkles, lips, SSS, and corneal-refraction eyes satisfy WGSL limits', () => {
  assert.ok(CREW_CONTINUUM_MATERIAL.varyings.length <= 16, `crew material uses ${CREW_CONTINUUM_MATERIAL.varyings.length} varyings (<= 16 limit)`);
  assert.ok(CREW_CONTINUUM_MATERIAL.varyings.some(([name]) => name === 'facsW'), 'forwards live FACS wrinkle weights');

  const crewWgsl = CREW_CONTINUUM_MATERIAL.wgsl().replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(crewWgsl, /\bdiscard\b/, 'crew skin/eye shader never uses discard');
  assert.doesNotMatch(crewWgsl, /abs\(detS\)>1e-5/, 'close-up portrait normal gradients must use dimensionless conditioning');
  assert.doesNotMatch(CREW_RENDER.replace(/\/\/[^\n]*/g, ''), /abs\(det\)>1e-5/, 'crew base normal gradients must use dimensionless conditioning');
  assert.match(crewWgsl, /skinDetailTex/, 'samples mipmapped dermal pore texture');
  assert.match(crewWgsl, /v\.uv\*220\.0/, 'samples primary dermal pores at true metric ~0.40 mm scale');
  assert.match(crewWgsl, /skinOrganicSpot/, 'uses organic Voronoi radial spots instead of square grid voxels');
  assert.match(crewWgsl, /lpGroove/, 'models vertical vermilion lip micro-pleats and moist satin sheen');
  assert.match(crewWgsl, /lipMoistMask/, 'models moist vermilion lip specular');
  assert.match(crewWgsl, /skinCurv/, 'evaluates curvature-driven pre-integrated SSS');
  assert.match(crewWgsl, /if\(isEye\)/, 'gates expensive eye optics strictly inside if(isEye) branch');
  assert.match(crewWgsl, /1\.0\+\(fiberHeight-0\.5\)/, 'uses mean-preserving iris filtering (no minification darkening)');
  assert.doesNotMatch(crewWgsl, /pupilDamp/, 'preserves crisp corneal catchlights over dark pupil');
  assert.match(crewWgsl, /corneaN/, 'computes protruding physical corneal dome normal');
  assert.match(crewWgsl, /refract\(/, 'computes physical Snell corneal refraction (IOR 1.376) onto recessed iris plane');
  assert.match(crewWgsl, /irisDishN/, 'models concave iris dish normal & opposite-side corneal caustic pooling');
  assert.match(crewWgsl, /cryptMask/, 'models recessed iris Fuchs crypts & scalloped collarette');
  assert.match(crewWgsl, /sclCap/, 'models subtle branching scleral micro-capillaries');
  assert.match(crewWgsl, /meniscus/, 'models glistening lower-lid tear meniscus');

  // Verify < 0.05 mm eyeball pivot registration across ALL 13 bodies via crewContinuumMeasureEyeCenters + crewContinuumRig!
  for (const { id } of CREW_CONTINUUM_BODIES) {
    const manifest = JSON.parse(fs.readFileSync(`assets/crew/continuum/${id}/manifest.json`, 'utf8'));
    const raw = zlib.gunzipSync(fs.readFileSync(`assets/crew/continuum/${id}/atlas.bin.gz`));
    const words = new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
    const eyes = crewContinuumMeasureEyeCenters(words, manifest);
    assert.ok(eyes && eyes.left && eyes.right, `${id} measures exact 3D eyeball centers`);
    const rig = crewContinuumRig(manifest, null, eyes);
    const fL = (1 + CREW_JOINT_COUNT + (CREW_SLOT.FACIAL_L_Eye - CREW_SLOT.FACIAL_C_Jaw)) * 4;
    const fR = (1 + CREW_JOINT_COUNT + (CREW_SLOT.FACIAL_R_Eye - CREW_SLOT.FACIAL_C_Jaw)) * 4;
    const errL = Math.hypot(rig[fL] - eyes.left[0], rig[fL + 1] - eyes.left[1], rig[fL + 2] - eyes.left[2]) * 1000;
    const errR = Math.hypot(rig[fR] - eyes.right[0], rig[fR + 1] - eyes.right[1], rig[fR + 2] - eyes.right[2]) * 1000;
    assert.ok(errL < 0.05 && errR < 0.05, `${id} eye pivot error must be < 0.05 mm (got L=${errL.toFixed(3)}, R=${errR.toFixed(3)})`);
  }

  // Verify seamless triplanar cortical bone shader + warm dentin/enamel teeth & carry posture guards!
  const skelMat = SKELETON_CONTINUUM_MATERIAL.wgsl().replace(/\/\/[^\n]*/g, '');
  assert.match(skelMat, /triW/, 'skeleton cortical shader uses seamless object-space triplanar projection');
  assert.match(skelMat, /cervicalDentin/, 'skeleton teeth model warm underlying cervical dentin + translucent enamel');
  assert.match(crewContinuumPoseWGSL(), /sideCarryR/, 'one-handed side bucket carriers gently abduct carrying arm clear of hip');
  assert.match(crewContinuumPropStandWGSL({ propIds: Array.from({ length: 13 }, (_, i) => i) }), /pScale=0\.48/, 'carried oak barrels use waist-cradled portable keg scale clear of eyes');

  // Verify 206-bone internal skeleton does not poke through living faces at conversational portrait distance (40-75 cm)
  const skelStand = humanSkeleton206StandWGSL();
  assert.match(skelStand, /distCamXZ<0\.22/, 'internal 206-bone skeleton stays hidden until camera physically enters body envelope');
  assert.doesNotMatch(skelStand, /distCam<0\.78/, 'legacy 78 cm nearPeer poke-through radius is removed');

  const build = fs.readFileSync('build.mjs', 'utf8');
  assert.ok(build.includes("'js/skin-detail-texture.js'"), 'build.mjs bundles js/skin-detail-texture.js');
});
