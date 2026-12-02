// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Village croft redesign tests: deterministic subplot partitioning (js/croft-layout.js), orchard & olive-grove
// grid spacing and insets, board-stamp garden flags (js/board-stamp.js), meadow garden mix & subplot baking
// (js/meadow-crops.js), and removal of random wild forest trees from temperate gardens & olive groves (js/old-world.js).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  CROFT_CELL_L, CROFT_CELL_W, CROFT_ORCHARD_INSET, CROFT_PATH_HALF, CROFT_SUBPLOT, CROFT_SUBPLOT_WGSL,
  croftHash, croftOrchardGridPoints, croftRowStagger, croftSubplotAt, croftSubplotsInParcel, croftVineCloseFilter,
} from '../js/croft-layout.js';
import { BOARD_STAMP_WGSL, boardStampTables } from '../js/board-stamp.js';
import { BAKED_BOARDS, BOARD_SURVEY_SIZE } from '../js/board-model.js';
import { MEADOW_GROUND, bakeMeadowGroundFields, meadowCropMixes } from '../js/meadow-crops.js';
import { MEADOW_SWARDS, packMeadowSward } from '../js/meadow-grass.js';
import { OLD_WORLD_LAND, OLD_WORLD_NO_TREES, oldWorldCountry, registerBakedBoard } from '../js/old-world.js';

const rectPoly = (x0, z0, x1, z1) => new Float64Array([x0, z0, x1, z0, x1, z1, x0, z1]);

test('croftSubplotAt produces authentic 1550 rural proportions, organic row stagger, and footpath baulks', () => {
  const counts = new Array(6).fill(0);
  let onPath = 0, total = 0;
  for (let parcelId = 0; parcelId < 40; parcelId++) {
    const heading = parcelId * 0.41;
    // Adjacent rows must be organically staggered (never aligned into a rigid chessboard).
    for (let row = -3; row <= 3; row++) {
      const diff = Math.abs(croftRowStagger(parcelId, row) - croftRowStagger(parcelId, row + 1));
      assert.ok(diff >= 4.0, `adjacent rows ${row}/${row + 1} staggered by ${diff.toFixed(2)} m`);
    }
    for (let k = 0; k < 250; k++) {
      const wx = ((k * 37.3 + parcelId * 113.7) % 1600) - 800;
      const wz = ((k * 53.9 - parcelId * 89.1) % 1600) - 800;
      const s = croftSubplotAt(parcelId, heading, wx, wz);
      const again = croftSubplotAt(parcelId, heading, wx, wz);
      assert.deepEqual(s, again, 'deterministic across calls');
      assert.equal(s.cellW, CROFT_CELL_W);
      assert.equal(s.cellL, CROFT_CELL_L);
      assert.ok(s.localU >= 0 && s.localU < CROFT_CELL_L);
      assert.ok(s.localV >= 0 && s.localV < CROFT_CELL_W);
      assert.equal(s.onPath, s.pathDist < CROFT_PATH_HALF);
      assert.ok(s.plotHeading >= 0 && s.plotHeading < Math.PI);
      counts[s.kind]++;
      if (s.onPath) onPath++;
      total++;
    }
  }
  const share = (k) => counts[k] / total;
  assert.ok(share(CROFT_SUBPLOT.ORCHARD_APPLE) > 0.24 && share(CROFT_SUBPLOT.ORCHARD_APPLE) < 0.32, `apple=${share(0)}`);
  assert.ok(share(CROFT_SUBPLOT.ORCHARD_FIG) > 0.11 && share(CROFT_SUBPLOT.ORCHARD_FIG) < 0.17, `fig=${share(1)}`);
  assert.ok(share(CROFT_SUBPLOT.KITCHEN_BEDS) > 0.20 && share(CROFT_SUBPLOT.KITCHEN_BEDS) < 0.28, `beds=${share(2)}`);
  assert.ok(share(CROFT_SUBPLOT.PADDOCK) > 0.18 && share(CROFT_SUBPLOT.PADDOCK) < 0.26, `paddock=${share(3)}`);
  assert.ok(share(CROFT_SUBPLOT.VINE_CLOSE) > 0.04 && share(CROFT_SUBPLOT.VINE_CLOSE) < 0.085, `vine=${share(4)}`);
  assert.ok(share(CROFT_SUBPLOT.OLIVE_CLOSE) > 0.04 && share(CROFT_SUBPLOT.OLIVE_CLOSE) < 0.085, `olive=${share(5)}`);
  const pathFrac = onPath / total;
  assert.ok(pathFrac > 0.08 && pathFrac < 0.125, `pathFrac=${pathFrac}`);

  // Alternating KITCHEN_BEDS subplots rotate plotHeading by 90 degrees.
  let seenBase = false, seenRot = false;
  const heading = 0.3;
  for (let j = -12; j <= 12; j++) {
    for (let i = -12; i <= 12; i++) {
      const u = croftRowStagger(7, j) + (i + 0.5) * CROFT_CELL_L;
      const v = (j + 0.5) * CROFT_CELL_W;
      const wx = u * Math.cos(heading) - v * Math.sin(heading);
      const wz = u * Math.sin(heading) + v * Math.cos(heading);
      const s = croftSubplotAt(7, heading, wx, wz);
      if (s.kind !== CROFT_SUBPLOT.KITCHEN_BEDS) continue;
      if (((s.subI + s.subJ) & 1) === 0) {
        assert.ok(Math.abs(s.plotHeading - heading) < 1e-6);
        seenBase = true;
      } else {
        assert.ok(Math.abs(s.plotHeading - (heading + Math.PI * 0.5)) < 1e-6);
        seenRot = true;
      }
    }
  }
  assert.ok(seenBase && seenRot, 'both base and 90-degree-rotated kitchen beds observed');

  // Tropical coasts map temperate orchard/vine/olive closes to open tropical garden turf (PADDOCK), keeping KITCHEN_BEDS.
  const tropCounts = new Array(6).fill(0);
  for (let k = 0; k < 2000; k++) {
    const s = croftSubplotAt(k % 17, 0.25, k * 19.7 - 1000, k * 31.1 - 1000, true);
    tropCounts[s.kind]++;
  }
  assert.equal(tropCounts[CROFT_SUBPLOT.ORCHARD_APPLE], 0);
  assert.equal(tropCounts[CROFT_SUBPLOT.ORCHARD_FIG], 0);
  assert.equal(tropCounts[CROFT_SUBPLOT.VINE_CLOSE], 0);
  assert.equal(tropCounts[CROFT_SUBPLOT.OLIVE_CLOSE], 0);
  assert.ok(tropCounts[CROFT_SUBPLOT.KITCHEN_BEDS] > 350 && tropCounts[CROFT_SUBPLOT.PADDOCK] > 1200);
});

test('croftOrchardGridPoints respects subplot species, >= 4 m insets, non-overlap spacing, and filters', () => {
  const gardenFig = rectPoly(-160, -160, 160, 160);
  const oliveFig = rectPoly(200, -120, 380, 120);
  const board = {
    size: 64,
    span: 1024,
    origin: { x: 0, z: 0 },
    index: new Uint16Array(64 * 64).fill(1),
    uses: [
      { kind: OLD_WORLD_LAND.GARDEN, wild: false, heading: 0.42 },
      { kind: OLD_WORLD_LAND.OLIVES, wild: false, heading: 1.15 },
    ],
    figures: [gardenFig, oliveFig],
  };
  const blocked = (x, z) => Math.hypot(x - 10, z - 10) < 22;
  const pts = croftOrchardGridPoints(board, { isBlocked: blocked, heightAt: () => 12, tropical: false });
  assert.ok(pts.length > 150, `expected substantial orchard + olive population, got ${pts.length}`);

  const gardenPts = pts.filter((p) => p.parcelId === 0);
  const olivePts = pts.filter((p) => p.parcelId === 1);
  assert.ok(gardenPts.some((p) => p.species === 'apple'), 'apple trees in ORCHARD_APPLE subplots');
  assert.ok(gardenPts.some((p) => p.species === 'fig'), 'fig trees in ORCHARD_FIG subplots');
  assert.ok(gardenPts.some((p) => p.species === 'olive'), 'olive trees in OLIVE_CLOSE subplots');
  assert.ok(olivePts.length > 100 && olivePts.every((p) => p.species === 'olive'), 'olive grove points');

  for (const p of gardenPts) {
    assert.ok(!blocked(p.x, p.z), 'respects isBlocked');
    assert.ok(Math.abs(p.x) <= 160 - CROFT_ORCHARD_INSET + 1e-6 && Math.abs(p.z) <= 160 - CROFT_ORCHARD_INSET + 1e-6, 'inset >= 4 m from parcel edge');
    const sub = croftSubplotAt(0, 0.42, p.x, p.z, false);
    assert.ok(!sub.onPath && sub.pathDist >= CROFT_PATH_HALF + CROFT_ORCHARD_INSET - 1e-6, `inset >= 4 m from footpath edge (pathDist=${sub.pathDist})`);
    const expectedSpecies = sub.kind === CROFT_SUBPLOT.ORCHARD_APPLE ? 'apple'
      : sub.kind === CROFT_SUBPLOT.ORCHARD_FIG ? 'fig'
        : sub.kind === CROFT_SUBPLOT.OLIVE_CLOSE ? 'olive' : null;
    assert.equal(p.species, expectedSpecies, 'zero trees in KITCHEN_BEDS, PADDOCK, or VINE_CLOSE');
    assert.ok(p.scale >= 0.8 && p.scale <= 1.2 && Number.isFinite(p.heading));
  }

  // Non-overlap spacing checks inside both domestic orchards and Mediterranean olive groves.
  let minGardenDist = Infinity;
  for (let a = 0; a < gardenPts.length; a++) {
    for (let b = a + 1; b < gardenPts.length; b++) {
      const d = Math.hypot(gardenPts[a].x - gardenPts[b].x, gardenPts[a].z - gardenPts[b].z);
      if (d < minGardenDist) minGardenDist = d;
    }
  }
  assert.ok(minGardenDist >= 6.0, `domestic orchard trees stay cleanly spaced (min=${minGardenDist.toFixed(2)} m)`);

  let minOliveDist = Infinity;
  for (let a = 0; a < olivePts.length; a++) {
    for (let b = a + 1; b < olivePts.length; b++) {
      const d = Math.hypot(olivePts[a].x - olivePts[b].x, olivePts[a].z - olivePts[b].z);
      if (d < minOliveDist) minOliveDist = d;
    }
  }
  assert.ok(minOliveDist >= 7.0, `olive grove trees stay cleanly spaced (min=${minOliveDist.toFixed(2)} m)`);

  // Tropical mode emits zero temperate orchard/olive trees.
  assert.equal(croftOrchardGridPoints(board, { tropical: true }).length, 0);

  // Steep slope & underwater rejection.
  assert.equal(croftOrchardGridPoints(board, { heightAt: () => 0.4 }).length, 0);
  assert.equal(croftOrchardGridPoints(board, { heightAt: (x) => 20 + x * 0.7 }).length, 0);

  // Vine close helper matches croftSubplotsInParcel.
  const vinePlots = croftSubplotsInParcel(0, 0.42, gardenFig, { kinds: [CROFT_SUBPLOT.VINE_CLOSE] });
  assert.ok(vinePlots.length > 0, 'large garden furlong contains at least one domestic VINE_CLOSE');
  const vp = vinePlots[0];
  const midU = 0.5 * (vp.u0 + vp.u1), midV = 0.5 * (vp.v0 + vp.v1);
  const cx = midU * Math.cos(0.42) - midV * Math.sin(0.42);
  const cz = midU * Math.sin(0.42) + midV * Math.cos(0.42);
  assert.equal(croftVineCloseFilter(0, 0.42, cx, cz), true);
  assert.equal(croftVineCloseFilter(0, 0.42, cx, cz, { tropical: true }), false);
  // Point right on the subplot boundary is rejected.
  const ex = vp.u0 * Math.cos(0.42) - midV * Math.sin(0.42);
  const ez = vp.u0 * Math.sin(0.42) + midV * Math.cos(0.42);
  assert.equal(croftVineCloseFilter(0, 0.42, ex, ez), false);
});

test('bakeMeadowGroundFields partitions GARDEN furlongs by subplot and meadowGardenMix uses warm segmented beds', () => {
  const region = { x: 0, z: 0, span: 256 };
  const heading = 0.35;
  const board = {
    size: 32,
    span: 256,
    origin: { x: 0, z: 0 },
    index: new Uint16Array(32 * 32).fill(1),
    uses: [{ kind: OLD_WORLD_LAND.GARDEN, wild: false, heading }],
    figures: [rectPoly(-110, -110, 110, 110)],
  };
  const size = 256;
  const map = bakeMeadowGroundFields({ region, board, size, tropical: false });
  const seen = { beds: 0, orchard: 0, paddock: 0, vine: 0, path: 0 };
  const bedHeadings = new Set();
  const step = 256 / size;
  for (let j = 28; j < size - 28; j += 2) {
    const wz = -128 + (j + 0.5) * step;
    for (let i = 28; i < size - 28; i += 2) {
      const wx = -128 + (i + 0.5) * step;
      const sub = croftSubplotAt(0, heading, wx, wz, false);
      const o = (j * size + i) * 4;
      const code = map[o] & 15;
      if (sub.onPath) {
        assert.equal(code, MEADOW_GROUND.NONE, 'footpaths stay free of crop codes');
        assert.equal(map[o + 1], 0, 'footpath edge distance is 0');
        seen.path++;
      } else if (sub.kind === CROFT_SUBPLOT.KITCHEN_BEDS) {
        assert.equal(code, MEADOW_GROUND.GARDEN);
        bedHeadings.add(map[o + 2]);
        seen.beds++;
      } else if (sub.kind === CROFT_SUBPLOT.PADDOCK) {
        assert.equal(code, MEADOW_GROUND.NONE);
        seen.paddock++;
      } else if (sub.kind === CROFT_SUBPLOT.VINE_CLOSE) {
        assert.equal(code, MEADOW_GROUND.VINES);
        seen.vine++;
      } else {
        assert.equal(code, MEADOW_GROUND.OLIVES, 'orchard/olive closes get short orchard turf, never kale rows');
        seen.orchard++;
      }
    }
  }
  assert.ok(seen.beds > 50 && seen.orchard > 100 && seen.paddock > 50 && seen.vine > 10 && seen.path > 20, JSON.stringify(seen));
  assert.ok(bedHeadings.size >= 2, `alternating kitchen garden subplots rotate 90 deg: ${[...bedHeadings]}`);

  // Tropical garden furlong: only MEADOW_GROUND.GARDEN (kitchen beds) and MEADOW_GROUND.NONE (paddocks & paths).
  const tropMap = bakeMeadowGroundFields({ region, board, size, tropical: true });
  let tropGarden = 0, tropNone = 0;
  for (let o = 0; o < tropMap.length; o += 4) {
    const c = tropMap[o] & 15;
    assert.ok(c === MEADOW_GROUND.NONE || c === MEADOW_GROUND.GARDEN, `unexpected tropical garden code ${c}`);
    if (c === MEADOW_GROUND.GARDEN) tropGarden++; else tropNone++;
  }
  assert.ok(tropGarden > 1000 && tropNone > tropGarden * 2);

  // Warm natural kitchen-garden palette (zero blue-cyan kale cast) + segmented bed cross-paths.
  for (const day of [30, 150, 210, 320]) {
    const garden = meadowCropMixes(day)[MEADOW_GROUND.GARDEN - 1];
    assert.ok(garden.rows[0] > 1.4 && garden.rows[0] < 2.2, `bed spacing: ${garden.rows[0]}`);
    assert.ok(garden.plants[0] < -4.5 && garden.plants[0] > -8.0, `segmented bed period along row: ${garden.plants[0]}`);
    assert.ok(garden.plants[1] > 0.7 && garden.plants[1] < 0.92, `cross-path breaks: ${garden.plants[1]}`);
    for (const sp of garden.species) {
      assert.ok(sp.foot[0] > sp.foot[2], `warm foot (R > B): ${sp.foot}`);
      assert.ok(sp.tip[0] > sp.tip[2], `warm tip (R > B): ${sp.tip}`);
    }
    // Both sward packs fit cleanly within MEADOW_SPECIES_MOST.
    assert.ok(packMeadowSward(MEADOW_SWARDS.portugal, day).species <= 96);
    assert.ok(packMeadowSward(MEADOW_SWARDS.tropical, day).species <= 96);
  }
});

test('boardStampTables flags GARDEN parcels for GPU croft patchwork with zero 9 m stripes and TBDR-clean WGSL', () => {
  const baseBoard = {
    size: 16,
    span: 256,
    origin: { x: 0, z: 0 },
    index: new Uint16Array(16 * 16),
    uses: [
      { kind: OLD_WORLD_LAND.GARDEN, wild: false, heading: 0.5, shade: 0.5, hedged: true },
      { kind: OLD_WORLD_LAND.GARDEN, wild: true, heading: 0.5, shade: 0.5, hedged: false },
      { kind: OLD_WORLD_LAND.CORN, wild: false, heading: 0.2, shade: 0.5, hedged: false },
    ],
    roads: [], lanes: [], rivers: [], streets: [], squares: [], lots: [],
  };
  const temp = boardStampTables(baseBoard);
  assert.equal(temp.parcels[8 + 6], -1, 'temperate garden flagged with lie.z = -1 (no 9 m stripes)');
  assert.equal(temp.parcels[8 + 7], 1, 'hedged flag preserved in lie.w');
  assert.equal(temp.parcels[16 + 3], 0, 'wild garden cover = 0');
  assert.equal(temp.parcels[16 + 6], 0, 'wild garden lie.z = 0');
  assert.equal(temp.parcels[24 + 6], 14, 'corn keeps 14 m plough strips');

  const trop = boardStampTables({ ...baseBoard, tropical: true });
  assert.equal(trop.parcels[8 + 6], -2, 'tropical garden flagged with lie.z = -2');

  assert.match(BOARD_STAMP_WGSL, /fn croftSubplotEval\(/);
  assert.match(BOARD_STAMP_WGSL, /fn croftGroundTint\(/);
  assert.doesNotMatch(BOARD_STAMP_WGSL, /\bdiscard\b/, 'TBDR-clean: zero discard in board stamp pass');
  assert.equal(croftHash(12, -3, 7) >>> 0, croftHash(12, -3, 7));
  assert.ok(CROFT_SUBPLOT_WGSL.includes('fn croftHash'));
});

test('oldWorldCountry keeps random wild forest trees out of temperate gardens & olive groves while keeping hedgerows and tropical shade', () => {
  const loadBakedCountry = (key) => {
    const baked = JSON.parse(readFileSync(new URL('../' + BAKED_BOARDS[key], import.meta.url), 'utf8'));
    const sN = BOARD_SURVEY_SIZE, tN = 129, heights = new Float32Array(tN * tN);
    for (let j = 0; j < tN; j++) {
      const sy = (j / (tN - 1)) * (sN - 1), y0 = Math.min(sN - 2, Math.floor(sy)), ty = sy - y0;
      for (let i = 0; i < tN; i++) {
        const sx = (i / (tN - 1)) * (sN - 1), x0 = Math.min(sN - 2, Math.floor(sx)), tx = sx - x0;
        heights[j * tN + i] = (baked.survey[y0 * sN + x0] * (1 - tx) + baked.survey[y0 * sN + x0 + 1] * tx) * (1 - ty)
          + (baked.survey[(y0 + 1) * sN + x0] * (1 - tx) + baked.survey[(y0 + 1) * sN + x0 + 1] * tx) * ty;
      }
    }
    registerBakedBoard(baked);
    const reg = { ...baked.region, size: tN, biomeSize: 128, albedoSize: 256, year: baked.year };
    const country = oldWorldCountry(reg, heights, { center: { x: reg.x, z: reg.z }, clearRadius: 120, instances: [] });
    return { country, reg };
  };

  // Lisbon (temperate, 38.7 N): zero wild forest trees inside garden & olive interiors; hedgerows & roadsides preserved.
  const { country: lisbon, reg: lReg } = loadBakedCountry('lisbon:1550');
  assert.equal(lisbon.board.tropical, false);
  let gardenOpen = 0, oliveOpen = 0, gardenZeroVeg = 0, oliveZeroVeg = 0, gardenHedgeOrRoad = 0;
  for (let z = -lReg.span / 2 + 60; z < lReg.span / 2 - 60; z += 29) {
    for (let x = -lReg.span / 2 + 60; x < lReg.span / 2 - 60; x += 29) {
      const land = lisbon.landAt(x, z, 0);
      if (land.kind !== OLD_WORLD_LAND.GARDEN && land.kind !== OLD_WORLD_LAND.OLIVES) continue;
      const tr = lisbon.treesAt(x, z);
      if (tr === OLD_WORLD_NO_TREES) {
        if (land.kind === OLD_WORLD_LAND.GARDEN) {
          gardenOpen++;
          if (land.vegetation === 0) gardenZeroVeg++;
        } else {
          oliveOpen++;
          if (land.vegetation === 0) oliveZeroVeg++;
        }
      } else {
        // Any tree allowed in a temperate garden/olive parcel must be a hedgerow or roadside wild boundary tree.
        assert.equal(tr?.wild, true, `expected only HEDGEROW/ROADSIDE boundary tree in temperate ${land.kind}, got ${JSON.stringify(tr)}`);
        gardenHedgeOrRoad++;
      }
    }
  }
  assert.ok(gardenOpen > 150 && gardenZeroVeg > 100, `Lisbon open garden interior samples: ${gardenOpen} (veg=0: ${gardenZeroVeg})`);
  assert.ok(oliveOpen > 100 && oliveZeroVeg > 80, `Lisbon open olive interior samples: ${oliveOpen} (veg=0: ${oliveZeroVeg})`);
  assert.ok(gardenHedgeOrRoad > 0, `hedgerow/roadside trees preserved on parcel borders: ${gardenHedgeOrRoad}`);

  // Havana (tropical, 23.1 N): tropical flag set and native garden shade trees preserved.
  const { country: havana, reg: hReg } = loadBakedCountry('havana:1550');
  assert.equal(havana.board.tropical, true);
  let tropShade = 0;
  for (let z = -hReg.span / 2 + 60; z < hReg.span / 2 - 60; z += 29) {
    for (let x = -hReg.span / 2 + 60; x < hReg.span / 2 - 60; x += 29) {
      const land = havana.landAt(x, z, 0);
      if (land.kind !== OLD_WORLD_LAND.GARDEN && land.kind !== OLD_WORLD_LAND.OLIVES) continue;
      const tr = havana.treesAt(x, z);
      if (land.vegetation > 0 && tr !== OLD_WORLD_NO_TREES && tr && !tr.wild) tropShade++;
    }
  }
  assert.ok(tropShade > 10, `Havana tropical gardens keep shade trees: ${tropShade}`);
});
