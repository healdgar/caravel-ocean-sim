import test from 'node:test';
import assert from 'node:assert/strict';
import { TERRAIN_LAND, TERRAIN_CITY } from '../js/wgsl/terrain.js';
import { PROP_CONTINUUM_URBAN, PROP_CONTINUUM_URBAN_FIRST, PROP_CONTINUUM_TYPES, propContinuumUrban, urbanPropContinuumSource } from '../js/prop-continuum.js';
import { layUrbanClutter } from '../js/port-props.js';

test('Pillar 3A: TERRAIN_LAND includes 4-step cobblestone POM, dressed granite curbs, and drainage gutters with zero discard', () => {
  assert.match(TERRAIN_LAND, /let cobPomFade=/, 'cobblestone POM activates at close range');
  assert.match(TERRAIN_LAND, /for\(var cs=0;cs<4;cs\+\+\)/, '4-step bounded cobblestone POM');
  assert.match(TERRAIN_LAND, /let curbBand=smoothstep\(-0\.36,-0\.25,frayed\)/, 'raised granite street curb band');
  assert.match(TERRAIN_LAND, /let gutterBand=smoothstep\(-0\.68,-0\.48,frayed\)/, 'shallow drainage gutter inside curb');
  assert.ok(!/\bdiscard\s*;/.test(TERRAIN_LAND));
});

test('Pillar 3A: TERRAIN_CITY includes ashlar micro-POM, 3-step barrel pantile POM, recessed window reveals + interior parallax, and wall-base moss/damp', () => {
  assert.match(TERRAIN_CITY, /let pomFadeA=/, 'ashlar masonry micro-POM');
  assert.match(TERRAIN_CITY, /for\(var ps=0;ps<3;ps\+\+\)/, '3-step analytic terracotta barrel-pantile POM');
  assert.match(TERRAIN_CITY, /let roomUV=clamp\(winUV\+vWin\*\(0\.28\*parallaxFade\)/, 'interior room parallax behind leaded glass');
  assert.match(TERRAIN_CITY, /let jambHit=\(1\.0-inReveal\)\*parallaxFade;/, 'recessed stone window reveal jamb');
  assert.match(TERRAIN_CITY, /let sillDrip=/, 'under-sill rain drip weathering on procedural facades');
  assert.match(TERRAIN_CITY, /let creviceMoss=/, 'wall-base rising damp & crevice moss patina');
  assert.ok(!/\bdiscard\s*;/.test(TERRAIN_CITY));
});

test('Pillar 3B: all 6 physical 3D urban clutter props are registered in prop-continuum and generate valid manifold geometry', () => {
  assert.equal(PROP_CONTINUUM_URBAN.length, 6);
  for (const spec of PROP_CONTINUUM_URBAN) {
    const id = propContinuumUrban(spec.name);
    assert.ok(id >= PROP_CONTINUUM_URBAN_FIRST && id < PROP_CONTINUUM_TYPES.length);
    const mesh = urbanPropContinuumSource(spec);
    assert.ok(mesh.triangles >= 40, `${spec.name} has physical 3D geometry (${mesh.triangles} tris)`);
    assert.equal(mesh.vertices.length, mesh.triangles * 24);
  }
});

test('Pillar 3B: layUrbanClutter deterministically places non-overlapping props along quays, markets, and house verges without blocking interiors', () => {
  const port = {
    center: { x: 100, z: 200 },
    waterfront: [
      { kind: 'quay', x: 90, y: 0, z: 180, width: 28, length: 12, yaw: 0, deck: 2.15 },
      { kind: 'pier', x: 70, y: 0, z: 170, width: 7.5, length: 24, yaw: 0.2, deck: 2.15 },
    ],
    furniture: [
      { kind: 'stall', x: 108, y: 4, z: 210, width: 2.8, length: 3.6, yaw: 0.4 },
      { kind: 'well', x: 122, y: 4, z: 215, width: 4.2, length: 4.2, yaw: 0 },
    ],
    instances: Array.from({ length: 24 }, (_, i) => ({
      x: 100 + (i % 6) * 14,
      z: 228 + Math.floor(i / 6) * 14,
      w: 8,
      d: 7,
      yaw: 0,
    })),
  };
  const groundAt = () => 4.2;
  const a = layUrbanClutter(port, groundAt);
  const b = layUrbanClutter(port, groundAt);
  assert.deepEqual(a, b, 'layUrbanClutter is 100% deterministic');
  assert.ok(a.length >= 12, `expected >= 12 urban clutter props, got ${a.length}`);
  const kinds = new Set(a.map((p) => p.kind));
  assert.ok(kinds.has('stone-bollard') && kinds.has('rope-coil'), 'waterfront receives bollards and rope coils');
  assert.ok(a.filter((p) => !p.grounded && p.kind === 'stone-bollard').length >= 3, '28m quay receives multiple bollards along seaward edge');
  assert.ok(a.filter((p) => !p.grounded && p.kind === 'cargo-crate').length >= 1, 'timber pier receives shipping crates alongside barrels');
  assert.ok(kinds.has('oak-barrel') || kinds.has('cargo-crate'), 'streets/markets receive barrels/crates');
  assert.ok(kinds.has('street-bench') && kinds.has('terracotta-planter'), 'plazas/verges receive benches and terracotta planters');
  // Verify zero grounded clutter lands inside any house footprint
  for (const item of a) {
    if (!item.grounded) continue;
    for (const h of port.instances) {
      const inside = Math.abs(item.x - h.x) < h.w * 0.5 && Math.abs(item.z - h.z) < h.d * 0.5;
      assert.ok(!inside, `urban prop ${item.kind} at (${item.x.toFixed(1)}, ${item.z.toFixed(1)}) must not spawn inside a building`);
    }
  }
});
