// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VESSEL_CARGO_CAT, VESSEL_CARGO_MAX_HULLS, VESSEL_CARGO_MAX_SLOTS, vesselCargoPlaceWGSL,
} from '../js/wgsl/vessel-cargo.js';
import {
  basisToQuaternion, buildPlayerVesselCargoSlots, buildTradeVesselCargoSlots, cargoCommodityMask, vesselDeckCargoObstacles,
} from '../js/vessel-cargo.js';
import { PROP_MODELS } from '../js/port-props.js';
import { PROP_CONTINUUM_TYPES, propContinuumProp } from '../js/prop-continuum.js';
import {
  HELD_PROP_CATALOG, TOWNSFOLK_WALK, WALKER_PROP_ATTACH, WALKER_WORK_CLIP, packWalkerWorkFlags,
} from '../js/wgsl/townsfolk.js';
import { crewContinuumPoseWGSL, crewContinuumPropStandWGSL } from '../js/wgsl/crew-continuum.js';

test('Pillar 1: all 6 sculpted shipboard PBR props + 2 rural harvest props + 6 tools are registered in PROP_MODELS & prop-continuum', () => {
  const required = [
    'chicken-coop', 'ships-chest', 'wooden-bucket', 'anchor-buoy', 'cloth-bale', 'spare-spars',
    'haystack', 'wheat-stook',
    'tool-hammer', 'tool-scythe', 'tool-hoe', 'tool-axe', 'tool-bread-peel', 'tool-shepherd-crook',
  ];
  for (const id of required) {
    const idx = propContinuumProp(id);
    assert.ok(idx >= 3 && idx < PROP_MODELS.length && idx < PROP_CONTINUUM_TYPES.length, `${id} registered at ${idx}`);
    assert.equal(PROP_MODELS[idx].id, id);
  }
});

test('Pillar 1: vesselCargoPlaceWGSL builds valid zero-discard GPU compute shader handling fittings, provisions & cargo mask', () => {
  const propIds = Object.fromEntries(
    ['oak-barrel', 'cargo-crate', 'grain-sacks', 'water-amphora', 'cloth-bale'].map((id) => [id, propContinuumProp(id)]),
  );
  const src = vesselCargoPlaceWGSL({ propIds });
  assert.match(src, /fn vesselCargoPlace/);
  assert.match(src, /fn vcSelectCargoProp/);
  assert.ok(!/\bdiscard\b/i.test(src), 'strictly zero discard in vessel-cargo compute shader');
});

test('Pillar 1: every player hull & AI trade vessel archetype has deck fittings, provisions, and hold/deck cargo slots', () => {
  for (const id of ['nina', 'pinta', 'santa-maria', 'victory', 'flying-cloud']) {
    const slots = buildPlayerVesselCargoSlots(id);
    assert.ok(slots.length >= 12, `${id} has >= 12 shipboard slots (${slots.length})`);
    const cats = new Set(slots.map((s) => s.cat));
    assert.ok(cats.has(VESSEL_CARGO_CAT.FITTING), `${id} has fittings`);
    assert.ok(cats.has(VESSEL_CARGO_CAT.PROVISION), `${id} has provisions`);
    assert.ok(cats.has(VESSEL_CARGO_CAT.CARGO), `${id} has hold/deck cargo`);
    assert.ok(slots.length <= VESSEL_CARGO_MAX_SLOTS);
  }
  for (let arch = 0; arch < 7; arch++) {
    const tSlots = buildTradeVesselCargoSlots(arch);
    assert.ok(tSlots.length >= 4, `AI trade arch ${arch} has cargo/provision slots (${tSlots.length})`);
  }
  assert.ok(VESSEL_CARGO_MAX_HULLS >= 16);
  const obs = vesselDeckCargoObstacles({ modelId: 'nina', scaleX: 1, scaleY: 1, scaleZ: 1 });
  assert.ok(Array.isArray(obs) && obs.length >= 2, 'deck fittings export obstacle footprint for crew nav');
  const mask = cargoCommodityMask({ wheat: 4, wine: 2, cloth: 3, pepper: 1 });
  assert.equal(mask, 0b1111, 'all 4 commodity classes packed into 4-bit GPU mask');
  const q = basisToQuaternion([1, 0, 0], [0, 1, 0], [0, 0, 1]);
  assert.ok(Math.abs(q[3] - 1) < 1e-5 && Math.hypot(q[0], q[1], q[2]) < 1e-5, 'identity basis produces identity quaternion');
});

test('Pillar 2A: crewContinuumPropStandWGSL & packWalkerWorkFlags wire all 12 held tools/parcels with zero discard', () => {
  assert.equal(HELD_PROP_CATALOG.length, 13); // 0 = null, 1..12 tools & parcels
  const propIds = HELD_PROP_CATALOG.map((id) => (id ? propContinuumProp(id) : 0));
  for (let i = 1; i < propIds.length; i++) {
    assert.ok(propIds[i] >= 3 && propIds[i] < PROP_MODELS.length, `catalog[${i}] (${HELD_PROP_CATALOG[i]}) resolves`);
  }
  const standSrc = crewContinuumPropStandWGSL({ propIds });
  assert.match(standSrc, /fn crewContinuumPropStand/);
  assert.match(standSrc, /fn propBasisQuat/);
  assert.ok(!/\bdiscard\b/i.test(standSrc), 'zero discard in prop stand');
  const poseSrc = crewContinuumPoseWGSL();
  assert.match(poseSrc, /graspCode/);
  const flags = packWalkerWorkFlags(WALKER_WORK_CLIP.SWING, 1, WALKER_PROP_ATTACH.HAND_R, true);
  assert.equal((flags >>> 16) & 15, WALKER_WORK_CLIP.SWING);
  assert.equal((flags >>> 20) & 63, 1);
  assert.equal((flags >>> 26) & 3, WALKER_PROP_ATTACH.HAND_R);
  assert.equal((flags >>> 28) & 1, 1);
  assert.equal((flags >>> 8) & 0xff, 0, 'bits 8..15 stay strictly clean for board age');
  assert.match(TOWNSFOLK_WALK, /workClips:array<vec4u,6>/);
});
