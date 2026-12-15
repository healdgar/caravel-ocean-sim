// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BONE_MOTION_CLASS,
  HUMAN_AUDITORY_OSSICLES,
  HUMAN_BONE_COUNT,
  HUMAN_BONE_PARENTS,
  HUMAN_BONE_SLOT,
  HUMAN_MACROSCOPIC_BONE_COUNT,
  HUMAN_PERMANENT_TEETH_COUNT,
  HUMAN_SKELETON_BONES,
  HUMAN_SKELETON_CLASSICAL_BONES,
  HUMAN_SKELETON_PIECES,
} from '../js/human-skeleton-206.js';
import {
  SKELETON_CONTINUUM_ASSETS,
  SKELETON_RIG_VEC4S,
  packSkeletonRigTable,
  validateSkeletonContinuumManifest,
} from '../js/skeleton-continuum.js';
import {
  HUMAN_SKELETON_MODE,
  HUMAN_SKELETON_POSE_VEC4S,
  SKELETON_CONTINUUM_MATERIAL,
  humanSkeleton206StandWGSL,
} from '../js/wgsl/human-skeleton-206.js';
import { crewContinuumStandWGSL } from '../js/wgsl/crew-continuum.js';
import { CREW_CONTINUUM_BODIES, CREW_CONTINUUM_GARMENTS } from '../js/crew-continuum.js';
import { CREW_JOINT_COUNT } from '../js/crew-skeleton.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('206-bone osteology manifest covers every individual vertebra, rib, scapula, carpal, phalanx, tarsal, toe, and all 28 permanent teeth', () => {
  assert.equal(HUMAN_SKELETON_CLASSICAL_BONES, 206);
  assert.equal(HUMAN_MACROSCOPIC_BONE_COUNT, 202);
  assert.equal(HUMAN_PERMANENT_TEETH_COUNT, 28);
  assert.equal(HUMAN_BONE_COUNT, 230);
  assert.equal(HUMAN_AUDITORY_OSSICLES.length, 6);
  assert.equal(HUMAN_MACROSCOPIC_BONE_COUNT - 2 + HUMAN_AUDITORY_OSSICLES.length, 206);
  assert.ok(HUMAN_BONE_COUNT <= 255, 'must fit natively inside u8x4 GPU skin stream indices');

  const ids = new Set();
  for (const b of HUMAN_SKELETON_BONES) {
    assert.ok(!ids.has(b.id), `duplicate bone id ${b.id}`);
    ids.add(b.id);
    assert.ok(b.parent < b.index, `topological order broken on ${b.id}: parent=${b.parent} >= index=${b.index}`);
    assert.ok(b.driver >= 0 && b.driver < CREW_JOINT_COUNT, `invalid driver on ${b.id}`);
    assert.ok(b.fmaIds.length >= 1 && b.fmaIds[0].startsWith('FMA'), `missing BodyParts3D FMA ID on ${b.id}`);
  }
  assert.equal(HUMAN_BONE_PARENTS.length, HUMAN_BONE_COUNT);
  assert.equal(HUMAN_SKELETON_PIECES.length, 21);

  const countByClass = (cls) => HUMAN_SKELETON_BONES.filter((b) => b.motionClass === cls).length;
  assert.equal(countByClass(BONE_MOTION_CLASS.VERTEBRA_LUMBAR), 5, 'L5..L1');
  assert.equal(countByClass(BONE_MOTION_CLASS.VERTEBRA_THORACIC), 12, 'T12..T1');
  assert.equal(countByClass(BONE_MOTION_CLASS.VERTEBRA_CERVICAL), 7, 'C7..C1 (incl. axis & atlas)');
  assert.equal(countByClass(BONE_MOTION_CLASS.RIB), 24, 'all 24 individual ribs I-XII L/R');
  assert.equal(countByClass(BONE_MOTION_CLASS.STERNUM), 3, 'manubrium, body of sternum, xiphoid');
  assert.equal(countByClass(BONE_MOTION_CLASS.SCAPULA), 2, 'left & right shoulder blades');
  assert.equal(countByClass(BONE_MOTION_CLASS.CLAVICLE), 2, 'left & right clavicles');
  assert.equal(countByClass(BONE_MOTION_CLASS.CARPAL_PROX) + countByClass(BONE_MOTION_CLASS.CARPAL_DIST), 16, 'all 16 wrist carpals');
  assert.equal(countByClass(BONE_MOTION_CLASS.METACARPAL), 10, 'all 10 hand metacarpals');
  assert.equal(countByClass(BONE_MOTION_CLASS.FINGER_PHALANX), 28, 'all 28 individual finger/thumb phalanges');
  assert.equal(countByClass(BONE_MOTION_CLASS.PATELLA), 2, 'left & right patellae');
  assert.equal(countByClass(BONE_MOTION_CLASS.TARSAL_ANKLE) + countByClass(BONE_MOTION_CLASS.TARSAL_SUBTALAR), 14, 'all 14 ankle/foot tarsals');
  assert.equal(countByClass(BONE_MOTION_CLASS.METATARSAL), 10, 'all 10 foot metatarsals');
  assert.equal(countByClass(BONE_MOTION_CLASS.TOE_PHALANX), 28, 'all 28 individual toe phalanges');
  assert.equal(countByClass(BONE_MOTION_CLASS.TOOTH_UPPER), 14, 'all 14 individual maxillary permanent teeth');
  assert.equal(countByClass(BONE_MOTION_CLASS.TOOTH_LOWER), 14, 'all 14 individual mandibular permanent teeth');
  assert.ok(HUMAN_BONE_SLOT.mandibula >= 0 && HUMAN_BONE_SLOT.os_hyoideum >= 0 && HUMAN_BONE_SLOT.atlas_C1 >= 0);
  assert.ok(HUMAN_BONE_SLOT.tooth_u_i1_l >= 202 && HUMAN_BONE_SLOT.tooth_l_m2_r === 229);
});

test('baked 206-bone BodyParts3D continuum atlas, rig table, and cortical bone PBR assets are valid and compact', () => {
  for (const [k, rel] of Object.entries(SKELETON_CONTINUUM_ASSETS)) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `missing baked skeleton asset ${k}: ${rel}`);
    assert.ok(fs.statSync(abs).size > 1024, `skeleton asset ${rel} unexpectedly tiny`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, SKELETON_CONTINUUM_ASSETS['manifest.json']), 'utf8'));
  validateSkeletonContinuumManifest(manifest);
  assert.ok(manifest.types[0].triangles >= 50000, `expected full high-detail medical osteology, got ${manifest.types[0].triangles} tris`);
  assert.ok(manifest.atlas.gzip.bytes < 3 * 1024 * 1024, 'gzipped 206-bone continuum atlas stays compact');

  const packed = packSkeletonRigTable(manifest.rig);
  assert.equal(packed.byteLength, SKELETON_RIG_VEC4S * 16);
  const f32 = new Float32Array(packed.buffer, packed.byteOffset, 4);
  assert.equal(f32[0], HUMAN_BONE_COUNT);
});

test('206-bone GPU solver & cortical-bone shader satisfy TBDR rules (<= 8 storage buffers, zero discard, zero-cost occlusion)', () => {
  const standSrc = humanSkeleton206StandWGSL();
  const storageDecls = standSrc.match(/var<storage,/g) || [];
  assert.ok(storageDecls.length <= 8, `humanSkeleton206Stand uses ${storageDecls.length} storage buffers (> 8 limit)`);
  assert.match(standSrc, /if\(wgShow==0u\)/, 'must early-exit compute when occluded/hidden');
  assert.match(standSrc, /CONTINUUM_GONE/, 'must emit CONTINUUM_GONE for 0-triangle occluded people');
  assert.match(standSrc, /pumpW/, 'must model costovertebral pump-handle rib breathing');
  assert.match(standSrc, /bucketW/, 'must model costovertebral bucket-handle rib breathing');
  assert.match(standSrc, /wgScapL/, 'must model 2:1 scapulohumeral shoulder-blade gliding');
  assert.match(standSrc, /humanToothMissing/, 'must evaluate deterministic per-tooth age/1550s dentition');
  assert.ok(HUMAN_SKELETON_POSE_VEC4S === 1 + HUMAN_BONE_COUNT * 4 + 17);

  const matSrc = SKELETON_CONTINUUM_MATERIAL.prelude() + SKELETON_CONTINUUM_MATERIAL.wgsl();
  assert.ok(!/\bdiscard\b/.test(matSrc), 'skeleton material must never use discard in opaque pass');
  assert.match(matSrc, /boneAlbedo/, 'skeleton material must sample Nano Banana 3 cortical bone albedo');
  assert.match(matSrc, /boneDetail/, 'skeleton material must sample Nano Banana 3 cortical bone normal+roughness');
  assert.match(matSrc, /isTooth/, 'skeleton material must shade enamel PBR distinctly from cortical bone');

  const crewStandAshore = crewContinuumStandWGSL(true);
  assert.match(crewStandAshore, /humanBiomechBreath/, 'living crew stand must share 206-bone respiratory biomechanics');
  assert.match(crewStandAshore, /hideSkinForSkel/, 'living crew stand must suppress outer skin cleanly in Anatomy/Muertos modes');
  assert.deepEqual(HUMAN_SKELETON_MODE, { INTERNAL: 0, ANATOMY: 1, DIA_DE_LOS_MUERTOS: 2 });
});

test('Skeleton-First contract: all 12 living bodies, 6 garments, and hair are bound 1:1 onto canonical 206-bone rest frame with zero cross-finger bleed', () => {
  const standSrc = humanSkeleton206StandWGSL();
  assert.match(standSrc, /fn skelCanonFit/, '206-bone stand must use analytical 1:1 canonical dimorphic fit');
  assert.doesNotMatch(standSrc, /fn skelFitSegment/, 'legacy per-body Tripo limb warping must be removed');
  assert.doesNotMatch(standSrc, /fn skelRodrigues/, 'legacy runtime bone Rodrigues retargeting must be removed');

  for (const { id } of CREW_CONTINUUM_BODIES) {
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, `assets/crew/continuum/${id}/manifest.json`), 'utf8'));
    assert.equal(m.skeletonBound, 'human-skeleton-206', `${id} must be bound to human-skeleton-206`);
    assert.equal(m.crossFingerBleed, 0, `${id} must have 0 cross-finger skin bleed`);
    assert.ok(m.maxJointDeviationMm < 0.5, `${id} maxJointDeviationMm=${m.maxJointDeviationMm} must be < 0.5 mm`);
  }
  for (const { id } of CREW_CONTINUUM_GARMENTS) {
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, `assets/crew/wardrobe/${id}/manifest.json`), 'utf8'));
    assert.equal(m.skeletonBound, 'human-skeleton-206', `garment ${id} must be conformed to wearer 206-bone frame`);
  }
  const hairM = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/hair-continuum/manifest.json'), 'utf8'));
  assert.equal(hairM.skeletonBound, 'human-skeleton-206', 'hair continuum must be aligned to canonical 206-bone skulls');
});
