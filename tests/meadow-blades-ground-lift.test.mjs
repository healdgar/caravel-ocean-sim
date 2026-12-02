// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Regression tests for meadow hillside tan-gap fixes (exact continuumGroundLift in draw VS+FS,
// bind-group layout/resource parity, TBDR limits, and gap-free far-splat geometry/coverage).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import {
  MEADOW_BLADE_LEVELS,
  meadowBladesComputeWGSL,
  meadowBladesDrawWGSL,
} from '../js/wgsl/meadow-blades.js';
import { requestMeadowBladePrograms, createMeadowGrass } from '../js/meadow-grass.js';
import { pruneWGSLFunctions } from '../js/wgsl-prune.js';

test('meadow draw WGSL binds continuumGroundTexture at g0 b14 and evaluates exact meadowBladeDrawnGround in VS and FS', () => {
  const draw = meadowBladesDrawWGSL();
  const compute = meadowBladesComputeWGSL();

  assert.match(draw, /@group\(0\)\s+@binding\(14\)\s+var\s+continuumGroundTexture:\s*texture_2d_array<f32>;/, 'draw shader binds continuumGroundTexture at @group(0) @binding(14)');
  assert.match(draw, /fn\s+meadowBladeDrawnGround\(localXZ:\s*vec2f\)\s*->\s*f32/, 'draw shader defines shared meadowBladeDrawnGround helper');
  assert.match(compute, /fn\s+meadowBladeDrawnGround\(localXZ:\s*vec2f\)\s*->\s*f32/, 'compute shader defines shared meadowBladeDrawnGround helper');

  // Extract meadowBladeVS and meadowBladeFragment bodies to verify exact evaluation in both stages
  const vsStart = draw.indexOf('@vertex fn meadowBladeVS');
  const vsEnd = draw.indexOf('fn meadowBandShare', vsStart);
  assert.ok(vsStart > 0 && vsEnd > vsStart, 'located meadowBladeVS');
  const vsBody = draw.slice(vsStart, vsEnd);

  const fsStart = draw.indexOf('fn meadowBladeFragment');
  assert.ok(fsStart > 0, 'located meadowBladeFragment');
  const fsBody = draw.slice(fsStart);

  // Zero reverse-engineering of groundLift from foot.y
  assert.doesNotMatch(vsBody, /\bsplatEst\b/, 'meadowBladeVS must not approximate splatShare via splatEst');
  assert.doesNotMatch(vsBody, /0\.75\s*\*\s*lift/, 'meadowBladeVS must not subtract approximate 0.75 * lift');
  assert.doesNotMatch(vsBody, /foot\.y\s*-\s*\(?rawGroundHere/, 'meadowBladeVS must not reverse-engineer groundLift from foot.y');
  assert.match(vsBody, /meadowBladeDrawnGround\(here\.xz\)\s*\+\s*lift/, 'meadowBladeVS seats crown directly on exact meadowBladeDrawnGround(here.xz) + lift');
  assert.match(vsBody, /meadowBladeDrawnGround\(\(at\s*-\s*shift\)\.xz\)/, 'meadowBladeVS computes snow stand height against exact meadowBladeDrawnGround');

  // Fragment reprojection evaluates continuumGroundLift at first.xz and world.xz rather than flat per-root groundLift
  assert.match(draw, /@location\(8\)\s+@interpolate\(flat\)\s+lift:\s*f32\b/, 'MeadowBladeVarying.lift is scalar sward lift f32 (no stale flat groundLift)');
  assert.match(fsBody, /meadowBladeDrawnGround\(first\.xz\s*-\s*shift\.xz\)/, 'meadowBladeFragment evaluates drawn ground at first.xz');
  assert.match(fsBody, /meadowBladeDrawnGround\(world\.xz\s*-\s*shift\.xz\)/, 'meadowBladeFragment evaluates drawn ground at world.xz');
});

test('meadow far splat coverage fixes level truncation, wind-leaned Bezier sliver collapse, and row-crop density', () => {
  const compute = meadowBladesComputeWGSL();
  const draw = meadowBladesDrawWGSL();

  assert.ok(MEADOW_BLADE_LEVELS >= 12, `MEADOW_BLADE_LEVELS (${MEADOW_BLADE_LEVELS}) must be >= 12 to avoid level-9 truncation dilution at far distances / high pixel error`);
  assert.match(compute, /var\s+rowCover\s*=\s*1\.0;/, 'meadowBladeSowOne scales perPixel density by planted rowCover on row/stripped crops');
  assert.match(compute, /meadowBladeInView\(earthCurve\(toMid,\s*F\.camPos\.y\),\s*max\(height\s*\*\s*0\.75\s*\+\s*0\.1,\s*bladeFrame\.sizes\.y\s*\/\s*max\(perMetre,\s*1e-4\)\)\)/, 'meadowBladeSowOne pads frustum cull sphere by splat screen radius');

  const vsStart = draw.indexOf('@vertex fn meadowBladeVS');
  const vsEnd = draw.indexOf('fn meadowBandShare', vsStart);
  const vsBody = draw.slice(vsStart, vsEnd);
  assert.match(vsBody, /else\s+if\s*\(S\s*==\s*1u\)\s*\{[\s\S]*?tangent\s*=\s*reach;/, '1-segment far splats use straight chord tangent = reach instead of vertical Bezier control point');
  assert.match(vsBody, /splatPad\s*=\s*mix\(1\.0,/, 'magnified 1-segment far splats centre and pad carrier triangle around foot');
});

test('meadow compute and draw WGSL obey TBDR rules, binding limits, and pruneWGSLFunctions preservation', () => {
  const compute = meadowBladesComputeWGSL();
  const draw = meadowBladesDrawWGSL();

  for (const [label, src] of [['compute', compute], ['draw', draw]]) {
    assert.doesNotMatch(src, /\bdiscard\b/, `${label} must never use discard`);
    const storageCount = (src.match(/var<storage\b/g) || []).length;
    const textureCount = (src.match(/\bvar\s+\w+:\s*texture_/g) || []).length;
    assert.ok(storageCount <= 8, `${label} storage buffers (${storageCount}) must stay <= 8`);
    assert.ok(textureCount <= 16, `${label} sampled textures (${textureCount}) must stay <= 16`);
    const pruned = pruneWGSLFunctions(src);
    assert.match(pruned, /fn\s+continuumGroundLift\(/, `${label} pruned WGSL retains continuumGroundLift`);
    assert.match(pruned, /fn\s+meadowBladeDrawnGround\(/, `${label} pruned WGSL retains meadowBladeDrawnGround`);
  }

  // Verify continuumGroundAt uses textureLoad only (safe in non-uniform control flow)
  const cgStart = draw.indexOf('fn continuumGroundAt(');
  const cgEnd = draw.indexOf('fn continuumGroundLift(', cgStart);
  const cgBody = draw.slice(cgStart, cgEnd);
  assert.match(cgBody, /\btextureLoad\(continuumGroundTexture\b/, 'continuumGroundAt uses textureLoad');
  assert.doesNotMatch(cgBody, /\btextureSample\b/, 'continuumGroundAt never uses implicit-derivative textureSample');
});

test('meadow-grass.js bind group layouts and createBindGroup entries stay 1-to-1 matched including continuumGround @ binding 14', async () => {
  const src = fs.readFileSync(new URL('../js/meadow-grass.js', import.meta.url), 'utf8');
  assert.match(src, /MEADOW_BLADE_VIEW_BINDINGS\s*=\s*Object\.freeze\(\[[^\]]*13,\s*14,\s*15/, 'MEADOW_BLADE_VIEW_BINDINGS includes binding 14');

  // Exercise requestMeadowBladePrograms + createMeadowGrass + rebind against a validating mock GPUDevice
  const prevStage = globalThis.GPUShaderStage;
  const prevBufUsage = globalThis.GPUBufferUsage;
  const prevTexUsage = globalThis.GPUTextureUsage;
  globalThis.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  globalThis.GPUBufferUsage = { STORAGE: 128, UNIFORM: 64, INDIRECT: 256, COPY_SRC: 4, COPY_DST: 8, MAP_READ: 1 };
  globalThis.GPUTextureUsage = { STORAGE_BINDING: 8, TEXTURE_BINDING: 4, COPY_DST: 2 };

  try {
    const layouts = [];
    const groups = [];
    const device = {
      queue: {
        writeBuffer() {},
        writeTexture() {},
      },
      createBuffer(desc) { return { ...desc, destroy() {} }; },
      createTexture(desc) {
        return {
          ...desc,
          createView(v = {}) { return { label: desc.label, dimension: v.dimension ?? '2d', format: desc.format }; },
          destroy() {},
        };
      },
      createBindGroupLayout(desc) {
        const l = { ...desc, entryMap: new Map(desc.entries.map((e) => [e.binding, e])) };
        layouts.push(l);
        return l;
      },
      createPipelineLayout(desc) { return desc; },
      async createComputePipelineAsync(desc) { return desc; },
      async createRenderPipelineAsync(desc) { return desc; },
      createBindGroup(desc) {
        assert.ok(desc.layout?.entryMap, `bind group ${desc.label} has layout`);
        const layoutBindings = [...desc.layout.entryMap.keys()].sort((a, b) => a - b);
        const groupBindings = desc.entries.map((e) => e.binding).sort((a, b) => a - b);
        assert.deepEqual(groupBindings, layoutBindings, `bind group ${desc.label} entries match layout bindings 1-to-1`);
        for (const e of desc.entries) {
          assert.ok(e.resource !== undefined && e.resource !== null, `bind group ${desc.label} binding ${e.binding} has defined resource`);
          const layoutEntry = desc.layout.entryMap.get(e.binding);
          if (layoutEntry.texture?.viewDimension === '2d-array') {
            assert.equal(e.resource.dimension, '2d-array', `bind group ${desc.label} binding ${e.binding} supplies 2d-array view`);
          }
        }
        groups.push(desc);
        return desc;
      },
    };
    const shader = async (code, label) => ({ code, label });
    const dummyView = (label, dimension = '2d') => ({ label, dimension });
    const dummyBuf = (label) => ({ buffer: { label } });
    const dummySamp = (label) => ({ sampler: label });

    const programs = await requestMeadowBladePrograms(device, shader, 'rgba16float', 4);
    const viewLayout = programs.view;
    assert.ok(viewLayout.entryMap.has(14), 'view BindGroupLayout declares binding 14');
    assert.deepEqual(viewLayout.entryMap.get(14), {
      binding: 14,
      visibility: globalThis.GPUShaderStage.VERTEX | globalThis.GPUShaderStage.FRAGMENT,
      texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
    });

    const resources = [
      [0, dummyBuf('frame')],
      [1, dummyView('transLUT')],
      [2, dummyView('skyLUT')],
      [3, dummySamp('sampC')],
      [4, dummyView('envCube', 'cube')],
      [5, dummyView('landLight')],
      [8, dummySamp('landSampler')],
      [19, dummyBuf('landSH')],
      [20, dummyView('landSolidShadow')],
      [21, dummySamp('landShadowCompare')],
      [24, dummyBuf('landCanvasShadow')],
    ];
    const region = { x: 0, z: 0, span: 128, size: 9, biomeSize: 8 };
    const heights = new Float32Array(81).fill(15);
    const biome = new Uint8Array(64).fill(10);
    const meadow = await createMeadowGrass({
      device,
      shader,
      pack: { sward: 'portugal' },
      region,
      heights,
      biome,
      nearDomain: { label: 'nearDomain' },
      resources,
      clouds: { bindVolume: () => ({ label: 'clouds' }) },
      coverSize: 16,
      groundSize: 16,
    });
    assert.ok(meadow, 'createMeadowGrass succeeds');

    const viewGroups = groups.filter((g) => g.label.includes('blades view'));
    assert.deepEqual([...new Set(viewGroups.map((g) => g.label))], ['meadow blades view 6', 'meadow blades view 3', 'meadow blades view 1'], 'creates view bind groups for all 3 segment lists');
    for (const vg of viewGroups) {
      const b14 = vg.entries.find((e) => e.binding === 14);
      assert.equal(b14.resource.label, 'continuum ground field', `${vg.label} binds continuum ground field at binding 14`);
      assert.equal(b14.resource.dimension, '2d-array', `${vg.label} binding 14 is 2d-array view`);
    }
    const computeWithGround = groups.filter((g) => g.label.endsWith('blades cells') || g.label.endsWith('blades sow'));
    assert.ok(computeWithGround.length >= 2, 'creates cells and sow compute bind groups');
    for (const cg of computeWithGround) {
      const b13 = cg.entries.find((e) => e.binding === 13);
      assert.equal(b13.resource.label, 'continuum ground field', `${cg.label} binds continuum ground field at binding 13`);
      assert.equal(b13.resource.dimension, '2d-array', `${cg.label} binding 13 is 2d-array view`);
    }

    // Verify rebind() rebuilds all bind groups cleanly with binding 14 preserved
    const beforeRebind = groups.length;
    meadow.rebind(resources);
    const afterViewGroups = groups.slice(beforeRebind).filter((g) => g.label.includes('blades view'));
    assert.equal(afterViewGroups.length, 3, 'rebind rebuilds all 3 view bind groups');
    for (const vg of afterViewGroups) {
      const b14 = vg.entries.find((e) => e.binding === 14);
      assert.equal(b14.resource.label, 'continuum ground field', `${vg.label} after rebind binds continuum ground field at binding 14`);
    }
    meadow.destroy();
  } finally {
    if (prevStage === undefined) delete globalThis.GPUShaderStage; else globalThis.GPUShaderStage = prevStage;
    if (prevBufUsage === undefined) delete globalThis.GPUBufferUsage; else globalThis.GPUBufferUsage = prevBufUsage;
    if (prevTexUsage === undefined) delete globalThis.GPUTextureUsage; else globalThis.GPUTextureUsage = prevTexUsage;
  }
});
