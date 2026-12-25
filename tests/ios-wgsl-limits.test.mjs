// Copyright (c) 2026 Six Cailloux, LLC. MIT.
// Regression guard for Safari / iOS WebKit WebGPU compiler limits:
// WebKit strictly rejects WGSL `const` arrays with > 2047 elements.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { buildHumanBody } from '../js/human-body.js';
import { calibrateHumanBody } from '../js/human-body-sim.js';
import { createMuscleTeacher } from '../js/human-muscle-teacher.js';
import { humanPolicySpec } from '../js/human-policy.js';
import { humanBodyPhysicsLiveWgsl } from '../js/wgsl/human-body-physics-live.js';
import { humanBodyMorphWgsl } from '../js/wgsl/human-body-morph.js';
import { humanMusculoRuntimeWgsl, packHumanActionPoseTable } from '../js/wgsl/human-musculo-runtime.js';
import { SEA_ICE_STAND_WGSL, SEA_ICE_CONTINUUM_MATERIAL_SPEC } from '../js/wgsl/sea-ice-continuum.js';

const WEBKIT_MAX_CONST_ARRAY_ELEMENTS = 2047;

function assertWebKitConstArrayLimit(wgsl, label) {
  const re = /\bconst\s+([A-Za-z0-9_]+)\s*(?::[^=]+)?=\s*array<([^,>]+),\s*([0-9]+)u?>/g;
  let m;
  while ((m = re.exec(wgsl))) {
    const count = Number(m[3]);
    assert.ok(
      count <= WEBKIT_MAX_CONST_ARRAY_ELEMENTS,
      `${label}: const ${m[1]} has ${count} elements (> WebKit iOS limit ${WEBKIT_MAX_CONST_ARRAY_ELEMENTS})`
    );
  }
}

test('all live musculoskeletal & body WGSL shaders stay within WebKit/iOS 2047-element const array limit', () => {
  const bodyJson = JSON.parse(fs.readFileSync(new URL('../assets/crew/human-body/body-male.json', import.meta.url), 'utf8'));
  const model = calibrateHumanBody(buildHumanBody(bodyJson));
  createMuscleTeacher(model);
  const poseSpec = humanPolicySpec(model, { directMuscle: false, withMorph: true });
  const muscleSpec = humanPolicySpec(model, { directMuscle: true, withMorph: true });
  const { actQFlat } = packHumanActionPoseTable(model);
  assert.ok(actQFlat.length > WEBKIT_MAX_CONST_ARRAY_ELEMENTS, 'action pose table is large enough to require storage/chunking');

  // 1. Live GPU storage-backed path (W_ALL[ACT_Q_OFF + idx])
  const live = humanMusculoRuntimeWgsl(model, poseSpec, muscleSpec, { actQOffset: 1024 });
  assertWebKitConstArrayLimit(live.resetAndAct, 'musculo resetAndAct (storage-backed)');
  assertWebKitConstArrayLimit(live.exportPass, 'musculo exportPass (storage-backed)');
  assert.ok(live.resetAndAct.includes('const ACT_Q_OFF: i32 = 1024;'));
  assert.ok(!live.exportPass.includes('ACT_Q_0'), 'exportPass omits unused ACT_Q table');

  // 2. Standalone fallback path (chunked vec4f arrays <= 512 elements each)
  const standalone = humanMusculoRuntimeWgsl(model, poseSpec, muscleSpec, null);
  assertWebKitConstArrayLimit(standalone.resetAndAct, 'musculo resetAndAct (standalone fallback)');
  assertWebKitConstArrayLimit(standalone.exportPass, 'musculo exportPass (standalone fallback)');

  // 3. Body morph & live physics shaders
  assertWebKitConstArrayLimit(humanBodyMorphWgsl(model), 'humanBodyMorphWgsl');
  assertWebKitConstArrayLimit(humanBodyPhysicsLiveWgsl(model), 'humanBodyPhysicsLiveWgsl');

  // 4. Sea-ice continuum GPU stand & material shaders
  assertWebKitConstArrayLimit(SEA_ICE_STAND_WGSL, 'SEA_ICE_STAND_WGSL');
  assertWebKitConstArrayLimit(SEA_ICE_CONTINUUM_MATERIAL_SPEC.wgsl(), 'SEA_ICE_CONTINUUM_MATERIAL_SPEC');
});
