// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Regression tests verifying every fort/work soldier stands flush on its local terreplein deck
// (delta >= 0, <= 0.08 m), clear of every gun carriage (>= 1.6 m) and trail footprint across spawn
// and patrol waypoints, across multi-tier, sloped, river-carved, synthetic, and parapet-top works.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BAKED_BOARDS } from '../js/board-model.js';
import { generateProceduralCoastalPack } from '../js/coastal-world.js';
import { OLD_WORLD_LAND, registerBakedBoard } from '../js/old-world.js';
import { layBoardCountry } from '../js/old-world-board.js';
import {
  CITY_BUILDING_TYPES,
  CITY_TYPE,
  CITY_TYPED_FLOATS,
  cityFamilyOf,
} from '../js/old-world-buildings.js';
import { portWorkBuildings, workDeckAt } from '../js/fort-plan.js';
import {
  createFortGarrison,
  createFortificationSoldiersForInstance,
  stepFortGarrison,
} from '../js/crew.js';

function upsampleSurvey(survey, n) {
  const sN = Math.round(Math.sqrt(survey.length));
  const out = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    const sy = (j / (n - 1)) * (sN - 1);
    const y0 = Math.min(sN - 2, Math.floor(sy));
    const ty = sy - y0;
    for (let i = 0; i < n; i++) {
      const sx = (i / (n - 1)) * (sN - 1);
      const x0 = Math.min(sN - 2, Math.floor(sx));
      const tx = sx - x0;
      const a = survey[y0 * sN + x0];
      const b = survey[y0 * sN + x0 + 1];
      const c = survey[(y0 + 1) * sN + x0];
      const d = survey[(y0 + 1) * sN + x0 + 1];
      out[j * n + i] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    }
  }
  return out;
}

// Independently derive each masonry piece's true walkable deck top from CITY_BUILDING_TYPES primitives.
function primitiveDeckRise(typeId) {
  const T = CITY_BUILDING_TYPES[typeId];
  const fam = cityFamilyOf(typeId);
  if (fam === cityFamilyOf(CITY_TYPE.BATTERY)) return T.primitives.find((p) => p.name === 'battery_platform').to[1];
  if (fam === cityFamilyOf(CITY_TYPE.EARTH_BATTERY)) return T.primitives.find((p) => p.name === 'earth_bank').to[1];
  if (fam === cityFamilyOf(CITY_TYPE.EARTH_BULWARK)) return T.primitives.find((p) => p.name === 'bulwark_drum').height;
  if (fam === cityFamilyOf(CITY_TYPE.CORNER_BASTION)) return T.primitives.find((p) => p.name === 'bastion_faces').to;
  if (fam === cityFamilyOf(CITY_TYPE.GUN_TOWER_ROUND)) {
    const shaft = T.primitives.find((p) => p.name === 'tower_shaft');
    return shaft.base[1] + shaft.height;
  }
  if (fam === cityFamilyOf(CITY_TYPE.GUN_TOWER_SQUARE)) return T.primitives.find((p) => p.name === 'tower_shaft').to[1];
  if (fam === cityFamilyOf(CITY_TYPE.WALL_TOWER)) return T.primitives.find((p) => p.name === 'wall_walk').to[1];
  if (fam === cityFamilyOf(CITY_TYPE.CURTAIN)) return T.primitives.find((p) => p.name === 'curtain').to[1];
  if (fam === cityFamilyOf(CITY_TYPE.GATE)) return T.primitives.find((p) => p.name === 'gate_chamber').to[1];
  if (fam === cityFamilyOf(CITY_TYPE.TORRE_BELEM)) return 6.4;
  return null;
}

function assertWorkGarrisonFlushAndClear(label, inst, city, soldiers) {
  const w = inst.work;
  assert.ok(soldiers.length > 0, `${label}: spawns garrison soldiers`);

  // Every gun's recorded Y and rendered carriage Y match its supporting masonry piece's floor + rise.
  if (city && w?.guns?.length) {
    for (const gun of w.guns) {
      if (gun.on >= 0 && Number.isFinite(gun.rise)) {
        const expected = city.typed[gun.on * CITY_TYPED_FLOATS + 1] + gun.rise;
        assert.ok(
          Math.abs(gun.y - expected) < 1e-4,
          `${label}: gun.y (${gun.y}) matches supporting piece (${expected})`,
        );
        if (gun.piece >= 0) {
          const pieceY = city.typed[gun.piece * CITY_TYPED_FLOATS + 1];
          assert.ok(
            Math.abs(pieceY - expected) < 1e-4,
            `${label}: gun carriage typed Y (${pieceY}) matches gun.y (${expected})`,
          );
        }
      }
    }
  }

  const cosY = Math.cos(inst.yaw ?? 0);
  const sinY = Math.sin(inst.yaw ?? 0);

  for (const s of soldiers) {
    const z0 = Math.min(s.routeZ[0], s.routeZ[1]);
    const z1 = Math.max(s.routeZ[0], s.routeZ[1]);
    const samples = z1 - z0 > 0.05 ? [z0, (z0 + z1) * 0.5, z1] : [s.lz];

    for (const lz of samples) {
      const hit = workDeckAt(inst.trace, s.lx, lz, { includePortal: s.stationKind === 'gate-portal' });
      assert.ok(hit.y !== null, `${label} ${s.role} (${s.stationKind}) stands on a walkable deck at (${s.lx.toFixed(2)}, ${lz.toFixed(2)})`);

      const deckWorldY = (inst.y ?? 0) + hit.y;
      const delta = s.position[1] - deckWorldY;
      assert.ok(
        delta >= 0 && delta <= 0.08,
        `${label} ${s.role} (${s.stationKind}) deck delta=${delta.toFixed(4)} m (must be in [0, 0.08])`,
      );

      // Independently cross-check against the underlying Cairn masonry primitive top.
      if (city && hit.deck && hit.deck.piece >= 0) {
        const typeId = city.typedTypes[hit.deck.piece];
        const rise = primitiveDeckRise(typeId);
        assert.ok(rise !== null, `${label}: known primitive rise for piece ${hit.deck.piece}`);
        const primTop = city.typed[hit.deck.piece * CITY_TYPED_FLOATS + 1] + rise;
        const primDelta = s.position[1] - primTop;
        assert.ok(
          primDelta >= 0 && primDelta <= 0.08,
          `${label} ${s.role} primitive deck delta=${primDelta.toFixed(4)} m (must be in [0, 0.08])`,
        );
      }

      // Clear of every gun carriage origin (>= 1.6 m) and trail footprint.
      const wx = (inst.x ?? 0) + s.lx * cosY + lz * sinY;
      const wz = (inst.z ?? 0) - s.lx * sinY + lz * cosY;
      for (const gun of inst.trace.guns ?? []) {
        const d = Math.hypot(s.lx - gun.x, lz - gun.z);
        assert.ok(
          d >= 1.6,
          `${label} ${s.role} too close to gun carriage: ${d.toFixed(3)} m at local (${s.lx.toFixed(2)}, ${lz.toFixed(2)})`,
        );
        if (Math.abs((gun.y + (inst.y ?? 0)) - s.ly) < 2.2) {
          const dx = s.lx - gun.x;
          const dz = lz - gun.z;
          const back = -(dx * gun.nx + dz * gun.nz);
          const side = Math.abs(dx * gun.nz - dz * gun.nx);
          const trail = gun.trail ?? 1.6;
          assert.ok(
            !(back > -1.3 && back < trail + 0.1 && side < 0.85),
            `${label} ${s.role} overlaps gun carriage trail (back=${back.toFixed(2)}, side=${side.toFixed(2)}, world=${wx.toFixed(1)},${wz.toFixed(1)})`,
          );
        }
      }
    }
  }
}

test('all board fort/work forms stand every soldier flush on its local terreplein deck and >= 1.6 m clear of every gun carriage', { timeout: 300000 }, () => {
  // Covers every work form: stone battery, stone enclosed (gun towers + wall towers + curtains + gate),
  // sloped 4-bastion trace italienne, multi-tier artillery-tower + battery, and earth-and-timber stockade fort.
  const keys = ['lisbon:1550', 'lisbon:1650', 'havana:1600', 'san-juan:1550', 'jamestown:1607'];
  for (const key of keys) {
    const baked = JSON.parse(readFileSync(new URL('../' + BAKED_BOARDS[key], import.meta.url), 'utf8'));
    const region = { ...baked.region, size: 257, biomeSize: 64, albedoSize: 64, vegetationCandidates: 100, year: baked.year };
    registerBakedBoard(baked);
    const { port, city } = generateProceduralCoastalPack(region, {}, upsampleSurvey(baked.survey, region.size));
    const buildings = portWorkBuildings(port);
    assert.ok(buildings.length >= 1, `${key}: has armed works`);

    for (const inst of buildings) {
      const unit = createFortificationSoldiersForInstance(inst, 0);
      assertWorkGarrisonFlushAndClear(`${key} / ${inst.label}`, inst, city, unit);

      // Verify all corner salients of bastioned/enclosed works are distinct (not collapsed to one vertex).
      if (inst.work.salients?.length >= 3) {
        assert.equal(
          new Set(inst.trace.salients).size,
          inst.work.salients.length,
          `${key} / ${inst.label}: salients map to distinct local outline vertices`,
        );
      }
    }

    // Also verify patrolling garrison stays flush and clear after stepping forward.
    const garrison = createFortGarrison(port);
    for (const s of garrison.soldiers) s.wait = 0;
    for (let step = 0; step < 60; step++) stepFortGarrison(garrison, 0.05);
    for (const inst of buildings) {
      const liveUnit = inst.garrisonSoldiers ?? [];
      if (liveUnit.length) assertWorkGarrisonFlushAndClear(`${key} / ${inst.label} (after patrol)`, inst, city, liveUnit);
    }
  }
});

test('river carving beneath a fort re-syncs work.guns[k].y, gun carriage typed Y, and work.decks[k].y with carved masonry', () => {
  const lisbon = JSON.parse(readFileSync(new URL('../' + BAKED_BOARDS['lisbon:1550'], import.meta.url), 'utf8'));
  const cloned = structuredClone(lisbon);
  // Keep a single coastal battery directly straddling a carved river channel so river carving shifts its masonry down.
  const span = 1024;
  const n = 65;
  const step = span / (n - 1);
  const x0 = -span / 2;
  const z0 = -span / 2;
  const heights = new Float32Array(n * n).fill(14);
  const sampleField = (arr, g, x, z) => {
    const fx = Math.max(0, Math.min(g.n - 1.001, (x - g.x0) / g.step));
    const fz = Math.max(0, Math.min(g.n - 1.001, (z - g.z0) / g.step));
    const i = Math.floor(fx), j = Math.floor(fz);
    const tx = fx - i, tz = fz - j;
    const a = arr[j * g.n + i], b = arr[j * g.n + i + 1];
    const c = arr[(j + 1) * g.n + i], d = arr[(j + 1) * g.n + i + 1];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  };
  const grid = { n, x0, z0, step };
  grid.at = (x, z) => sampleField(heights, grid, x, z);

  cloned.board.span = span;
  cloned.board.rivers = [{ points: [0, -240, 14, 0, 0, 14, 0, 240, 14] }];
  cloned.board.roads = [];
  cloned.board.lanes = [];
  cloned.board.fields = [];
  cloned.board.woods = '';
  cloned.board.buildings = { count: 0, stand: [], form: [], kinds: [], arches: [] };
  cloned.board.works = {};
  cloned.board.places = [{
    ...cloned.board.places[0],
    x: -200,
    z: -200,
    streets: [],
    squares: [],
    wall: null,
    castle: null,
    works: [{
      kind: 'battery',
      form: 'battery',
      name: 'Riverbank Test Battery',
      x: 0,
      z: 0,
      turn: 0,
      w: 32,
      d: 12,
      role: 'river',
      side: '',
    }],
  }];

  const wet = new Uint8Array(n * n);
  const country = layBoardCountry({
    baked: cloned,
    region: { id: 'river-carve-fort', x: 0, z: 0, span, size: n, year: 1550 },
    grid,
    heights,
    heightAt: grid.at,
    port: { center: { x: -200, z: -200 }, clearRadius: 30, instances: [] },
    wet,
    LAND: OLD_WORLD_LAND,
    fieldAt: sampleField,
    distanceTo: () => new Float32Array(n * n).fill(80),
  });

  assert.equal(country.works.length, 1, 'stands the riverbank battery');
  const work = country.works[0];
  const { plan } = country;
  assert.ok(work.guns.length >= 4, 'battery has guns');

  // Verify the river genuinely carved beneath the battery and dropped its masonry floor below the uncarved 14 m level.
  const baseFloor = plan.typed[work.guns[0].on * CITY_TYPED_FLOATS + 1];
  assert.ok(baseFloor < 13.5, `river carving shifted battery masonry down from 14 m (got ${baseFloor.toFixed(2)} m)`);

  // Verify work.guns[k].y, gun carriage typed Y, work.decks[k].y, and spawned soldiers all match the carved masonry.
  const port = { center: { x: 0, z: 0 }, works: country.works };
  const [inst] = portWorkBuildings(port);
  const unit = createFortificationSoldiersForInstance(inst, 0);
  assertWorkGarrisonFlushAndClear('river-carved battery', inst, plan, unit);
});

test('earthwork coastal redoubts (EARTH_BATTERY) and Torre de Belém (TORRE_BELEM) stand every soldier flush on deck and clear of cannons', () => {
  const lisbon = JSON.parse(readFileSync(new URL('../' + BAKED_BOARDS['lisbon:1550'], import.meta.url), 'utf8'));
  const cloned = structuredClone(lisbon);
  const span = 1024, n = 33, step = span / (n - 1), x0 = -span / 2, z0 = -span / 2;
  const heights = new Float32Array(n * n).fill(5);
  const grid = { n, x0, z0, step, at: () => 5 };

  cloned.board.span = span;
  cloned.board.rivers = [];
  cloned.board.roads = [];
  cloned.board.lanes = [];
  cloned.board.fields = [];
  cloned.board.woods = '';
  cloned.board.buildings = { count: 0, stand: [], form: [], kinds: [], arches: [] };
  cloned.board.works = {};
  cloned.board.places = [{
    ...cloned.board.places[0],
    x: -200,
    z: -200,
    streets: [],
    squares: [],
    wall: null,
    castle: null,
    works: [
      { kind: 'battery', form: 'battery', earth: true, indigenous: true, cultureId: 'powhatan', name: 'Powhatan Coastal Redoubt', x: -80, z: 0, turn: 0.35, w: 22.4, d: 12, role: 'waterfront', side: '' },
      { kind: 'tower', form: 'artillery-tower', landmark: 'torre_de_belem_manuelina', name: 'Torre de São Vicente de Belém', x: 80, z: 0, turn: -0.4, w: 18, d: 28, role: 'mouth', side: '' },
    ],
  }];

  const country = layBoardCountry({
    baked: cloned,
    region: { id: 'special-works-test', x: 0, z: 0, span, size: n, year: 1550 },
    grid,
    heights,
    heightAt: grid.at,
    port: { center: { x: -200, z: -200 }, clearRadius: 30, instances: [] },
    wet: new Uint8Array(n * n),
    LAND: OLD_WORLD_LAND,
    fieldAt: () => 0,
    distanceTo: () => new Float32Array(n * n).fill(80),
  });

  const buildings = portWorkBuildings({ center: { x: 0, z: 0 }, works: country.works });
  assert.equal(buildings.length, 2, 'stands both earthwork redoubt and Torre de Belém');
  for (const inst of buildings) {
    const unit = createFortificationSoldiersForInstance(inst, 0);
    assertWorkGarrisonFlushAndClear(inst.label, inst, country.plan, unit);
  }
});

test('multi-tier synthetic board works use per-point local terreplein height and clear corner guns; parapet-top instances remain distinguished', () => {
  // 1. Multi-tier synthetic board work (no work.decks): front guns at y=3.2 m (including right at inset corner),
  // rear tower guns at y=11.5 m. Must NOT average tiers (7.35 m) and must NOT subtract 0.85/0.16 m.
  const bore = { axis: 1.07, muzzle: 1.74, breech: 1.26, calibre: 12 };
  const multiTierWork = {
    kind: 'tower',
    form: 'artillery-tower',
    name: 'Synthetic Two-Tier Fort',
    x: 0,
    y: 4.0,
    z: 0,
    turn: 0,
    w: 36,
    d: 32,
    outline: [[-18, -16], [18, -16], [18, 16], [-18, 16]],
    guns: [
      // Exact corner inset position (-18 + 2.6, -16 + 2.6) = (-15.4, -13.4) to stress-test corner-cannon clearance!
      { x: -15.4, y: 7.2, z: -13.4, nx: 0, nz: -1, wall: 0, on: 0, piece: 1 },
      { x: 0, y: 7.2, z: -13.4, nx: 0, nz: -1, wall: 0, on: 0, piece: 2 },
      { x: 15.4, y: 7.2, z: -13.4, nx: 0, nz: -1, wall: 0, on: 0, piece: 3 },
      // Upper tier guns at y = 4.0 + 11.5 = 15.5 m
      { x: -6, y: 15.5, z: 8, nx: 0, nz: -1, wall: 0, on: 4, piece: 5 },
      { x: 6, y: 15.5, z: 8, nx: 0, nz: -1, wall: 0, on: 4, piece: 6 },
    ],
    salients: [],
    gate: null,
    types: [0, 7],
    bore,
  };
  const [inst] = portWorkBuildings({ works: [multiTierWork] });
  const soldiers = createFortificationSoldiersForInstance(inst, 0);
  assertWorkGarrisonFlushAndClear('synthetic two-tier', inst, null, soldiers);

  const gateGuards = soldiers.filter((s) => s.role === 'Guardia de Puerta');
  assert.ok(gateGuards.length >= 1, 'spawns rear gate guards on upper tier');
  for (const g of gateGuards) {
    assert.ok(Math.abs(g.position[1] - (15.5 + 0.028)) < 1e-3, `rear gate guard stands on 15.5 m upper tier, got ${g.position[1]}`);
  }
  const frontLookouts = soldiers.filter((s) => s.role === 'Vigía de Garita' && s.lz < 0);
  assert.ok(frontLookouts.length >= 1, 'spawns front lookouts offset clear of corner guns');
  for (const v of frontLookouts) {
    assert.ok(Math.abs(v.position[1] - (7.2 + 0.028)) < 1e-3, `front lookout stands on 7.2 m lower tier, got ${v.position[1]}`);
  }

  // 2. Legacy parapet-top instance (not a board work: no work, no deckIsHeight, no decks, no deckY):
  // inst.height is parapet crest, so Vigía/Guardia still stand 0.85 m below crest and rampart sentries 0.16 m below.
  const parapetInst = {
    id: 'legacy_parapet_fort',
    prefabId: 'city_fort',
    x: 0,
    y: 2.0,
    z: 0,
    yaw: 0,
    height: 10.0,
    trace: {
      outline: [[-16, -16], [16, -16], [16, 16], [-16, 16]],
      kinds: ['curtain', 'curtain', 'curtain', 'curtain'],
      guns: [{ x: 0, y: 9.15, z: -13.4, nx: 0, nz: -1, wall: 0 }],
      salients: [0, 1, 2, 3],
      gate: { wall: 2, x: 0, z: 16, nx: 0, nz: 1, ux: -1, uz: 0, halfWidth: 1.9 },
    },
  };
  const legacySoldiers = createFortificationSoldiersForInstance(parapetInst, 0);
  const legacyBastion = legacySoldiers.find((s) => s.role === 'Vigía de Garita');
  const legacyRampart = legacySoldiers.find((s) => s.role === 'Centinela de Muralla' || s.role === 'Alabardero');
  const legacyGate = legacySoldiers.find((s) => s.role === 'Guardia de Puerta');
  assert.ok(legacyBastion && legacyRampart && legacyGate, 'legacy parapet-top instance spawns all roles');
  assert.ok(Math.abs(legacyBastion.position[1] - (2 + 10 - 0.85 + 0.028)) < 1e-4, 'parapet-top Vigía stands 0.85 m below crest');
  assert.ok(Math.abs(legacyGate.position[1] - (2 + 10 - 0.85 + 0.028)) < 1e-4, 'parapet-top Guardia stands 0.85 m below crest');
  assert.ok(Math.abs(legacyRampart.position[1] - (2 + 10 - 0.16 + 0.028)) < 1e-4, 'parapet-top rampart sentry stands 0.16 m below crest');
});
