// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { oldWorldCountry, registerBakedBoard } from '../js/old-world.js';
import { BOARD_POLY_FLOATS, BOARD_STAMP_WGSL, boardStampTables } from '../js/board-stamp.js';
import { ROAMING_FIELD_SPAN_M, paveCityStreets, streetEdgeAt } from '../js/town-streets.js';
import { terrainSurfaceSample } from '../js/terrain-model.js';
import { segRectDist } from '../js/old-world-city.js';
import { TERRAIN_LAND } from '../js/wgsl/terrain.js';

function loadBoard(file) {
  const baked = JSON.parse(readFileSync(new URL(`../assets/boards/${file}`, import.meta.url), 'utf8'));
  const s = baked.survey;
  const sN = Math.round(Math.sqrt(s.length));
  const n = 129;
  const heights = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    const sy = (j / (n - 1)) * (sN - 1);
    const y0 = Math.min(sN - 2, Math.floor(sy));
    const ty = sy - y0;
    for (let i = 0; i < n; i++) {
      const sx = (i / (n - 1)) * (sN - 1);
      const x0 = Math.min(sN - 2, Math.floor(sx));
      const tx = sx - x0;
      heights[j * n + i] =
        (s[y0 * sN + x0] * (1 - tx) + s[y0 * sN + x0 + 1] * tx) * (1 - ty)
        + (s[(y0 + 1) * sN + x0] * (1 - tx) + s[(y0 + 1) * sN + x0 + 1] * tx) * ty;
    }
  }
  const region = { ...baked.region, size: n, year: baked.year ?? 1550 };
  const hAt = (x, z) => terrainSurfaceSample(heights, x, z, region);
  const port = { center: { x: region.x, z: region.z }, clearRadius: 120, instances: [] };
  registerBakedBoard(baked);
  const country = oldWorldCountry(region, heights.slice(), port);
  return { baked, region, heights, hAt, country };
}

test('all 47 baked boards: zero wall punches, zero deep-sea roads/streets, zero outlier jumps, zero quay house hits, exact polygonal plazas', () => {
  const files = readdirSync(new URL('../assets/boards', import.meta.url))
    .filter((f) => f.endsWith('.json') && f !== 'partner-ports-1550.json')
    .sort();
  assert.equal(files.length, 47, 'expected all 47 baked boards');

  let wallPunches = 0;
  let deepSeaRoads = 0;
  let deepSeaStreets = 0;
  let deepSeaLanes = 0;
  let jumpChords = 0;
  let roadCoreHits = 0;
  let quayConnectors = 0;
  let quayHouseHits = 0;
  let parkStoneErrors = 0;
  let polyPavingCount = 0;
  let rawLaneSegs = 0;
  let keptLaneSegs = 0;

  for (const file of files) {
    const { baked, region, hAt, country } = loadBoard(file);
    assert.ok(country?.board && country?.plan, `${file} failed to lay board country`);

    rawLaneSegs += (baked.board.lanes?.length ?? 0) / 4;
    keptLaneSegs += (country.board.lanes?.length ?? 0) / 4;

    const nearGate = (x, z) => country.plan.gates.some((q) => Math.hypot(q.x - x, q.z - z) <= q.half + 7.5);
    const nearBridge = (x, z) => country.bridges.some((b) => {
      const dx = x - b.x;
      const dz = z - b.z;
      return Math.abs(dx * b.ux + dz * b.uz) <= b.length * 0.5 + 8 && Math.abs(dx * b.uz - dz * b.ux) <= b.halfWidth + 5;
    });

    // 1. Streets must never punch through solid closed masonry wall curtains away from gates.
    for (const st of country.plan.streets) {
      const pts = st.pts;
      for (let i = 1; i < pts.length; i++) {
        const [ax, az] = pts[i - 1];
        const [bx, bz] = pts[i];
        for (const [wx0, wz0, wx1, wz1] of country.wallCurtains) {
          const den = (bx - ax) * (wz1 - wz0) - (bz - az) * (wx1 - wx0);
          if (Math.abs(den) < 1e-9) continue;
          const t = ((wx0 - ax) * (wz1 - wz0) - (wz0 - az) * (wx1 - wx0)) / den;
          const u = ((wx0 - ax) * (bz - az) - (wz0 - az) * (bx - ax)) / den;
          if (t > 0 && t < 1 && u > 0 && u < 1) {
            const ix = ax + (bx - ax) * t;
            const iz = az + (bz - az) * t;
            if (!nearGate(ix, iz)) wallPunches++;
          }
        }
      }
    }

    // 2. Regional roads must stay on dry land (or bridges), have no outlier jump chords, and not pierce building cores.
    for (const road of country.board.roads) {
      for (const [x, z] of road) {
        if (hAt(x, z) < -0.25 && !nearBridge(x, z)) deepSeaRoads++;
      }
      if (road.length >= 6) {
        for (let i = 1; i < road.length; i++) {
          if (Math.hypot(road[i][0] - road[i - 1][0], road[i][1] - road[i - 1][1]) > 45) jumpChords++;
        }
      }
      for (let i = 1; i < road.length; i++) {
        const [ax, az] = road[i - 1];
        const [bx, bz] = road[i];
        for (const lot of country.plan.lots) {
          if (Math.hypot(lot.x - ax, lot.z - az) > 60) continue;
          if (segRectDist(lot, ax, az, bx, bz) < -0.5) roadCoreHits++;
        }
      }
    }

    // 3. Streets stay dry (or bridged); quay connectors never cut through residential houses.
    for (const st of country.plan.streets) {
      if (st.quay) {
        quayConnectors++;
        for (let i = 2; i < st.pts.length; i++) {
          const [ax, az] = st.pts[i - 1];
          const [bx, bz] = st.pts[i];
          for (const lot of country.plan.lots) {
            if (lot.isWharf) continue;
            if (segRectDist(lot, ax, az, bx, bz) < 0.2) { quayHouseHits++; break; }
          }
        }
        continue;
      }
      for (const [x, z] of st.pts) {
        if (hAt(x, z) < -0.25 && !nearBridge(x, z)) deepSeaStreets++;
      }
    }

    // 4. Rural farm tracks stay dry (or bridged) and pruned compactly.
    for (let k = 0; k + 3 < country.board.lanes.length; k += 4) {
      const ax = region.x + country.board.lanes[k];
      const az = region.z + country.board.lanes[k + 1];
      const bx = region.x + country.board.lanes[k + 2];
      const bz = region.z + country.board.lanes[k + 3];
      if ((hAt(ax, az) < -0.25 || hAt(bx, bz) < -0.25) && !nearBridge(0.5 * (ax + bx), 0.5 * (az + bz))) deepSeaLanes++;
    }

    // 5. Exact polygonal plazas in both paving SDF and GPU board-stamp tables; zero village greens stamped stone.
    for (const w of country.plan.paving) if (w.poly) polyPavingCount++;
    const tables = boardStampTables(country.board);
    assert.equal(tables.polys.length, tables.polyVertCount * BOARD_POLY_FLOATS);
    const nonParkSquares = country.board.squares.filter((sq) => sq.kind !== 'park');
    const expectedVerts = nonParkSquares.reduce((acc, sq) => acc + (Array.isArray(sq.rad) && sq.rad.length >= 3 ? sq.rad.length * 3 : 0), 0);
    if (tables.polyVertCount !== expectedVerts) parkStoneErrors++;
  }

  assert.equal(wallPunches, 0, `expected 0 wall punches across all 47 boards, got ${wallPunches}`);
  assert.equal(deepSeaRoads, 0, `expected 0 deep-sea road points across all 47 boards, got ${deepSeaRoads}`);
  assert.equal(deepSeaStreets, 0, `expected 0 deep-sea street points across all 47 boards, got ${deepSeaStreets}`);
  assert.equal(deepSeaLanes, 0, `expected 0 deep-sea lane points across all 47 boards, got ${deepSeaLanes}`);
  assert.equal(jumpChords, 0, `expected 0 outlier road jump chords across all 47 boards, got ${jumpChords}`);
  assert.equal(roadCoreHits, 0, `expected 0 road-building core hits across all 47 boards, got ${roadCoreHits}`);
  assert.ok(quayConnectors >= 80, `expected >= 80 quay connectors across 47 boards, got ${quayConnectors}`);
  assert.equal(quayHouseHits, 0, `expected 0 quay connectors piercing houses, got ${quayHouseHits}`);
  assert.equal(parkStoneErrors, 0, `expected 0 village-green stone stamping mismatches, got ${parkStoneErrors}`);
  assert.ok(polyPavingCount >= 100, `expected >= 100 polygonal market plazas in paving SDF, got ${polyPavingCount}`);
  assert.ok(keptLaneSegs < rawLaneSegs, `expected pruned lane segments (${keptLaneSegs}) < raw (${rawLaneSegs})`);
});

test('Havana rectangular plaza SDF, Porto disconnected lanes, Lisbon urban lane paving, and shader/grass/terrain contracts', () => {
  // Havana: exact non-circular plaza SDF matches star polygon (no circular bulging outside edges).
  const { country: havana } = loadBoard('havana-1550.json');
  const sq = havana.board.squares.find((s) => s.kind === 'square');
  assert.ok(sq && sq.rad.length === 20, 'Havana has 20-vertex colonial plaza');
  const streets = paveCityStreets(null, havana.plan.paving);
  assert.ok(streetEdgeAt(streets, sq.x, sq.z) < -10, 'center of Havana plaza is well inside paved SDF');
  // Find minimum-radius bearing of rectangular plaza: point 2 m beyond min radius (still inside mean radius!) must NOT be inside plaza!
  let minIdx = 0;
  for (let i = 1; i < sq.rad.length; i++) if (sq.rad[i] < sq.rad[minIdx]) minIdx = i;
  const ang = (minIdx / sq.rad.length) * 2 * Math.PI;
  const probeR = sq.rad[minIdx] + 2.5;
  assert.ok(probeR < sq.mean, `probe ${probeR.toFixed(1)} m lies inside circular mean ${sq.mean.toFixed(1)} m`);
  const px = sq.x + Math.cos(ang) * probeR;
  const pz = sq.z + Math.sin(ang) * probeR;
  // Compare against the plaza polygon itself (ignoring streets entering along that axis if any)
  const polyEntry = havana.plan.paving.find((w) => w.poly && Math.hypot(w.poly.x - sq.x, w.poly.z - sq.z) < 1);
  assert.ok(polyEntry, 'Havana plaza emitted as exact poly in paving');
  const onlyPlaza = paveCityStreets(null, [polyEntry]);
  assert.ok(streetEdgeAt(onlyPlaza, px, pz) > 1.5, 'exact polygonal plaza SDF stays outside narrow side where circle would bulge');

  // Lisbon: urban lanes inside place.paved are cobbled (>= 0.85), never 0.5 muddy cart ruts!
  const { country: lisbon } = loadBoard('lisbon-1550.json');
  const seat = lisbon.places[0];
  const innerLanes = lisbon.plan.streets.filter(
    (s) => s.place === 0 && (s.kind === 'lane' || s.kind === 'alley')
      && s.pts.some(([x, z]) => Math.hypot(x - seat.x, z - seat.z) < seat.paved - 20),
  );
  assert.ok(innerLanes.length > 20, `Lisbon has ${innerLanes.length} inner urban lanes/alleys`);
  for (const lane of innerLanes) {
    assert.ok(lane.vertexPaved?.length === lane.pts.length, 'per-vertex pavedness exported');
    for (let i = 0; i < lane.pts.length; i++) {
      const d = Math.hypot(lane.pts[i][0] - seat.x, lane.pts[i][1] - seat.z);
      if (d < seat.paved - 5) {
        assert.ok(lane.vertexPaved[i] >= 0.85, `inner urban lane vertex must be cobbled (>= 0.85), got ${lane.vertexPaved[i]}`);
      } else if (d > seat.paved + 5) {
        assert.ok(lane.vertexPaved[i] <= 0.30, `outer rural lane vertex must be trodden earth (<= 0.30, never 0.5 ruts), got ${lane.vertexPaved[i]}`);
      }
    }
  }

  // Porto: zero disconnected floating lane islands > 45 m from roads/streets!
  const { country: porto, region: pReg } = loadBoard('porto-1550.json');
  const wayPts = [];
  for (const r of porto.board.roads) for (const p of r) wayPts.push(p);
  for (const st of porto.plan.streets) for (const p of st.pts) wayPts.push(p);
  const L = porto.board.lanes;
  const segs = [];
  for (let k = 0; k + 3 < L.length; k += 4) segs.push([pReg.x + L[k], pReg.z + L[k + 1], pReg.x + L[k + 2], pReg.z + L[k + 3]]);
  const seen = new Uint8Array(segs.length);
  for (let i = 0; i < segs.length; i++) {
    if (seen[i]) continue;
    const q = [i];
    seen[i] = 1;
    let minD = Infinity;
    while (q.length) {
      const u = q.pop();
      const a = segs[u];
      for (const [x, z] of [[a[0], a[1]], [a[2], a[3]]]) {
        for (const w of wayPts) {
          const d = Math.hypot(x - w[0], z - w[1]);
          if (d < minD) minD = d;
        }
        for (let j = 0; j < segs.length; j++) {
          if (seen[j]) continue;
          const b = segs[j];
          if (Math.hypot(x - b[0], z - b[1]) < 4 || Math.hypot(x - b[2], z - b[3]) < 4) { seen[j] = 1; q.push(j); }
        }
      }
    }
    assert.ok(minD <= 45, `Porto lane component stranded ${minD.toFixed(1)} m from roads/streets`);
  }

  // Contracts: roaming SDF <= 800 m, WGSL TBDR-clean & narrow rut band, boardStamp polyVS/polyFS, grass per-point widths, refreshBoardFabric clears streetsTown.
  assert.ok(ROAMING_FIELD_SPAN_M <= 800, `ROAMING_FIELD_SPAN_M (${ROAMING_FIELD_SPAN_M}) <= 800`);
  assert.match(TERRAIN_LAND, /smoothstep\(\.06,\.14,abs\(way\.g-\.5\)\)\)\*smoothstep\(\.15,\.55,-frayed\)/);
  assert.doesNotMatch(BOARD_STAMP_WGSL, /\bdiscard\b/);
  assert.match(BOARD_STAMP_WGSL, /@vertex fn polyVS/);
  assert.match(readFileSync(new URL('../js/terrain.js', import.meta.url), 'utf8'), /portObj\.streetsTown=null;/);
  assert.match(readFileSync(new URL('../js/meadow-grass.js', import.meta.url), 'utf8'), /carveStarPoly\(sq/);
});
