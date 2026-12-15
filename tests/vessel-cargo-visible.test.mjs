// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPlayerVesselCargoSlots,
  vesselDeckCargoObstacles,
  cargoCommodityMask,
} from '../js/vessel-cargo.js';
import { VESSEL_CARGO_CAT, vesselCargoPlaceWGSL } from '../js/wgsl/vessel-cargo.js';

test('vesselCargoPlaceWGSL uses native u32 packedMeta with zero f32 bitcast subnormal hazards on Metal', () => {
  const wgsl = vesselCargoPlaceWGSL({
    propIds: { 'oak-barrel': 3, 'cargo-crate': 4, 'grain-sacks': 9, 'water-amphora': 11, 'cloth-bale': 19 },
  });
  assert.match(wgsl, /packedMeta:\s*u32/);
  assert.match(wgsl, /cargoMask:\s*u32/);
  assert.ok(!/bitcast<u32>\s*\(\s*s\.slotInfo/.test(wgsl), 'must never bitcast subnormal f32 slotInfo on Metal');
});

test('all playable ships have commodity-matched lashed deck cargo slots within the 64-slot GPU budget', () => {
  for (const modelId of ['nina', 'pinta', 'santa-maria', 'victory', 'flying-cloud']) {
    const slots = buildPlayerVesselCargoSlots(modelId);
    assert.ok(slots.length > 0 && slots.length <= 64, `${modelId} slot count ${slots.length} must be <= 64`);
    const deckCargo = slots.filter((s) => s.cat === VESSEL_CARGO_CAT.CARGO && s.deck === true);
    const holdCargo = slots.filter((s) => s.cat === VESSEL_CARGO_CAT.CARGO && !s.deck);
    assert.ok(deckCargo.length >= 4, `${modelId} must have >= 4 visible lashed deck cargo slots (found ${deckCargo.length})`);
    assert.ok(holdCargo.length >= 4, `${modelId} must keep >= 4 hold cargo slots (found ${holdCargo.length})`);
    // Earliest deck cargo slot must appear as soon as the player buys even a small load (~4-8% of hold)
    const minThresh = Math.min(...deckCargo.map((s) => s.threshold));
    assert.ok(minThresh <= 0.08, `${modelId} earliest deck cargo threshold ${minThresh} should appear on small loads`);
  }
  // Niña must place >= 6 sunlit central waist deck cargo slots cleanly visible from both View: Deck & View: Ship
  const ninaWaist = buildPlayerVesselCargoSlots('nina').filter(
    (s) => s.cat === VESSEL_CARGO_CAT.CARGO && s.deck === true && s.z >= -1.4 && s.z <= 1.2,
  );
  assert.ok(ninaWaist.length >= 6, `nina sunlit waist deck cargo count ${ninaWaist.length} should be >= 6`);
});

test('vesselDeckCargoObstacles activates deck cargo dynamically based on cargoTonnes and real hold capacity', () => {
  const emptyBoat = { modelId: 'nina', length: 20, beam: 6, provisionDays: 30, cargoTonnes: 0, cargoCapacityTonnes: 28 };
  const loadedBoat = { modelId: 'nina', length: 20, beam: 6, provisionDays: 30, cargoTonnes: 15, cargoCapacityTonnes: 28 };
  const emptyObs = vesselDeckCargoObstacles(emptyBoat);
  const loadedObs = vesselDeckCargoObstacles(loadedBoat);
  assert.ok(
    loadedObs.length >= emptyObs.length + 3,
    `loading 15 t / 28 t hold should populate visible deck cargo obstacles (empty=${emptyObs.length}, loaded=${loadedObs.length})`,
  );
});

test('cargoCommodityMask maps grain, liquid/salt, cloth, and sugar/crates cleanly', () => {
  assert.equal(cargoCommodityMask({ flour: 10 }), 1);
  assert.equal(cargoCommodityMask({ salt: 8 }), 2);
  assert.equal(cargoCommodityMask({ cloth: 5 }), 4);
  assert.equal(cargoCommodityMask({ sugar: 12 }), 8);
  assert.equal(cargoCommodityMask({ flour: 10, salt: 5, cloth: 3, sugar: 4 }), 1 | 2 | 4 | 8);
  assert.equal(cargoCommodityMask({ flour: 0 }), 0);
});
