// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SHADOW_SAMPLE } from '../js/wgsl/shadows.js';
import { VESSEL_COLOURS_WGSL, VESSEL_ENSIGN_MATERIAL, VESSEL_PENNANT_MATERIAL } from '../js/wgsl/ship-colours.js';
import { vesselShadingWGSL } from '../js/wgsl/caravel.js';
import { VESSEL_DETAIL_STATIONS } from '../js/wgsl/vessel-detail.js';
import { shadowMeshData } from '../js/shadows.js';
import { createShipAssetCache } from '../js/ship-mesh.js';
import { sternEnsignDesignStation } from '../js/boat.js';
import { lateenClothPoint } from '../js/lateen.js';

test('ensign and pennant route to translucent canvasShadow on both player ships and trade vessels', () => {
  const vesselContSrc = fs.readFileSync('js/vessel-continuum.js', 'utf8');
  assert.match(vesselContSrc, /fn vesselContinuumShadowCanvas\([^)]*\)->bool\s*\{[^}]*29u[^}]*30u/);
  assert.match(vesselContSrc, /let isFlag=v\.material==29u\|\|v\.material==30u;/);

  const tradeSrc = fs.readFileSync('js/trade-vessels.js', 'utf8');
  assert.match(tradeSrc, /fn tradeVesselContinuumShadowCanvas\([^)]*\)->bool\s*\{[^}]*29u[^}]*30u/);
  assert.match(tradeSrc, /let isFlag=v\.material==29u\|\|v\.material==30u;/);

  // shadowMeshData also separates bunting (29, 30) into the canvas shadow draw list.
  const mesh = new Float32Array([
    0, 0, 0, 1, 0, 0, VESSEL_ENSIGN_MATERIAL, 0, 0,
    1, 0, 0, 1, 0, 0, VESSEL_ENSIGN_MATERIAL, 1, 0,
    0, 1, 0, 1, 0, 0, VESSEL_ENSIGN_MATERIAL, 0, 1,
    0, 0, 0, 1, 0, 0, VESSEL_PENNANT_MATERIAL, 0, 0,
    1, 0, 0, 1, 0, 0, VESSEL_PENNANT_MATERIAL, 1, 0,
    0, 1, 0, 1, 0, 0, VESSEL_PENNANT_MATERIAL, 0, 1,
    0, 0, 0, 0, 1, 0, 1, 0, 0,
    1, 0, 0, 0, 1, 0, 1, 1, 0,
    0, 1, 0, 0, 1, 0, 1, 0, 1,
  ]);
  const parts = shadowMeshData(mesh);
  assert.equal(parts.canvas.length, 6, 'both ensign and pennant triangles route to canvas shadow');
  assert.equal(parts.solid.length, 3, 'timber routes to solid shadow');
});

test('vesselClothShadow prevents curved sail and waving flag self-shadowing while keeping solid shadows sharp', () => {
  assert.match(SHADOW_SAMPLE, /fn vesselClothShadow\(world:vec3f,normal:vec3f,clothSlack:f32\)->vec3f/);
  assert.match(SHADOW_SAMPLE, /let cloth=textureSampleCompareLevel\(canvasShadow,shadowCompare,q,clothRef\);/);

  const caravelWGSL = vesselShadingWGSL(false, true);
  assert.match(caravelWGSL, /vesselClothShadow\(in\.world,shadowNormal,select\(0\.45,0\.65,isBuntingMat\)\)/);
  assert.match(caravelWGSL, /if\(isBuntingMat\)\s*\{[\s\S]*buntTrans/);
});

test('vesselColoursPattern uses uniform-flow uvFw analytical anti-aliasing with zero non-uniform derivatives', () => {
  assert.match(VESSEL_COLOURS_WGSL, /fn vesselColoursPattern\(u: f32, v: f32, code: i32, pennant: bool, weaveFade: f32, uvFw: vec2f\) -> vec3f/);
  assert.ok(!/\bfwidth\s*\(|\bdpdx\s*\(|\bdpdy\s*\(/.test(VESSEL_COLOURS_WGSL), 'no implicit derivatives inside non-uniform flag code branches');
  assert.match(VESSEL_COLOURS_WGSL, /fn vcBand\(/);
  assert.match(VESSEL_COLOURS_WGSL, /fn vcBox\(/);

  const caravelWGSL = vesselShadingWGSL(false, true);
  assert.match(caravelWGSL, /vesselColoursPattern\([^;]+,\s*uvFw\)/);
  const tradeSrc = fs.readFileSync('js/trade-vessels.js', 'utf8');
  assert.match(tradeSrc, /let uvFw = abs\(dpdx\(in\.uv\)\) \+ abs\(dpdy\(in\.uv\)\);/);
  assert.match(tradeSrc, /vesselColoursPattern\([^;]+,\s*uvFw\)/);
});

test('ensign hoist is pinned cleanly to the flagstaff at u = 0 and clears Niña mizzen sail across all poses', () => {
  assert.match(VESSEL_DETAIL_STATIONS, /\*\(u\*\(0\.06\+0\.16\*u\)\)/, 'player ensign flutter vanishes at hoist u=0');
  const kindsSrc = fs.readFileSync('js/wgsl/ship-kinds.js', 'utf8');
  assert.match(kindsSrc, /\*\(u\*\(0\.03\+0\.145\*u\)\)/, 'trade ensign flutter vanishes at hoist u=0');

  const nina = createShipAssetCache().get('nina');
  const stern = sternEnsignDesignStation({ modelId: 'nina', length: nina.model.runtime.length, beam: nina.model.runtime.beam });
  const s = [nina.model.runtime.beam / 3.6, 20 / 12, nina.model.runtime.length / 12];
  let minClearance = Infinity;
  for (const side of [-1, 1]) {
    for (const opening of [0.3, 0.65, 1.0, 1.15]) {
      const pose = { opening, side, dip: 0, fill: 0.95, pressure: 1.0, deployed: 1.0 };
      for (let iu = 0; iu <= 4; iu++) for (let iv = 0; iv <= 4 - iu; iv++) {
        const md = lateenClothPoint(2, iu / 4, iv / 4, pose, 0, 8, false);
        const mp = [md[0] * s[0], md[1] * s[1], md[2] * s[2]];
        const hoistY = stern.y + 1.07;
        const hoistZ = stern.z + 1.07 * 0.58;
        const ep = [0, hoistY * s[1], hoistZ * s[2]];
        minClearance = Math.min(minClearance, Math.hypot(mp[0] - ep[0], mp[1] - ep[1], mp[2] - ep[2]));
      }
    }
  }
  assert.ok(minClearance > 1.0, `expected >1 m physical clearance between mizzen sail and ensign hoist, got ${minClearance.toFixed(2)} m`);
});
