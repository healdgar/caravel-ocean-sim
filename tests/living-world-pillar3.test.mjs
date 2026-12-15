// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createGunneryFireLedger, GUNNERY_FX_LIMITS } from '../js/gunnery-effects.js';
import { GUNNERY_BUILD, GUNNERY_RENDER } from '../js/wgsl/gunnery.js';
import { buildPortLocalLights, LOCAL_LIGHT_KIND } from '../js/local-lights.js';
import { layUrbanClutter, PROP_MODELS } from '../js/port-props.js';
import { layBoardCountry } from '../js/old-world-board.js';
import { OLD_WORLD_LAND } from '../js/old-world.js';
import { buildOxPlowCaravans } from '../js/herds.js';
import { ANIMAL_TYPE } from '../js/animal-continuum.js';

test('Pillar 3 GPU shaders: windmill/watermill animation, maintBits weathering, chimney smokeOnly, zero discard', () => {
  const kindsWGSL = fs.readFileSync('js/wgsl/continuum-kinds.js', 'utf8');
  const cityWGSL = fs.readFileSync('js/wgsl/city-continuum.js', 'utf8');
  const terrainWGSL = fs.readFileSync('js/wgsl/terrain.js', 'utf8');
  const gunneryBuild = GUNNERY_BUILD(GUNNERY_FX_LIMITS);
  const gunneryRender = GUNNERY_RENDER;

  assert.match(kindsWGSL, /CITY_TYPE\.WINDMILL/, 'continuumRigidPose animates WINDMILL sails across color/depth/shadow passes');
  assert.match(kindsWGSL, /F\.windP\[0\]\.z/, 'windmill sail speed reads real wind speed F.windP[0].z');
  assert.match(kindsWGSL, /CITY_TYPE\.WATERMILL/, 'continuumRigidPose animates WATERMILL paddle wheel across color/depth/shadow passes');
  assert.match(cityWGSL, /let maintBits=/, 'city-continuum unpacks maintenance bitfield');
  assert.doesNotMatch(cityWGSL, /\bdiscard\s*;/, 'city-continuum opaque shader has zero discard');

  assert.match(terrainWGSL, /let maintBits=u32/, 'terrain city shader unpacks maintenance bitfield');
  assert.match(terrainWGSL, /let isWinVacant=in\.leafUV\.x<-0\.5/, 'terrain near 3D windows shutter vacant houses');
  assert.match(terrainWGSL, /let baseTintY=floor\(in\.kind\.y\)-floor\(max\(0\.0,floor\(in\.kind\.y\)\)\/16\.0\)\*16\.0/, 'terrain preserves rain-splash weathering when maintBits > 0');

  assert.match(gunneryBuild, /isChimney=fire\.state\.z>0\.5/, 'gunneryBuildFires branches smokeOnly chimney plumes');
  assert.match(gunneryBuild, /if\(fire\.state\.z>0\.5\)\{continue;\}/, 'gunneryFireLighting skips smokeOnly chimneys');
  assert.match(gunneryRender, /isChimneySmoke=subtype>=2\.95/, 'gunneryRender shades pale blue-grey hearth woodsmoke');
});

test('createGunneryFireLedger packs smokeOnly flag into fire.state.z cleanly', () => {
  const ledger = createGunneryFireLedger(8);
  const span = ledger.sync(
    [
      { position: [10, 12, 20], intensity: 0.65, seed: 2.3, age: 5.0, smokeOnly: true },
      { position: [30, 8, 40], intensity: 1.35, seed: 4.1, age: 5.0, smokeOnly: false },
    ],
    [-1, -1],
    5.0,
  );
  assert.ok(span && span.first === 0 && span.last === 1);
  assert.equal(ledger.records[10], 1, 'slot 0 smokeOnly packs 1.0 in state.z');
  assert.equal(ledger.records[12 + 10], 0, 'slot 1 burning fire packs 0.0 in state.z');
  // Advancing simTime with matching age=simTime keeps slots stable with zero re-upload thrash!
  const steady = ledger.sync(
    [
      { position: [10, 12, 20], intensity: 0.65, seed: 2.3, age: 6.5, smokeOnly: true },
      { position: [30, 8, 40], intensity: 1.35, seed: 4.1, age: 6.5, smokeOnly: false },
    ],
    [-1, -1],
    6.5,
  );
  assert.equal(steady, null, 'steady chimney/fire records emit zero redundant GPU writes');
});

test('local-lights.js registers active forgeLights and skips smokeOnly in fire light & audio loops', () => {
  const port = {
    center: { x: 0, z: 0 },
    waterfront: [],
    works: [],
    furniture: [],
    country: {
      forgeLights: [
        { x: 12, y: 5.2, z: -8, arch: 'smithy' },
        { x: -15, y: 4.8, z: 6, arch: 'bakery' },
      ],
    },
  };
  const lights = buildPortLocalLights(port, () => 3.5);
  const forges = lights.filter((l) => l.forgeGlow);
  assert.equal(forges.length, 2, 'both smithy and bakery emit warm forge doorway lights');
  assert.equal(forges[0].kind, LOCAL_LIGHT_KIND.TORCH);

  const localLightsSrc = fs.readFileSync('js/local-lights.js', 'utf8');
  assert.match(localLightsSrc, /if\s*\(!tf\s*\|\|\s*tf\.smokeOnly/, 'local-lights skips smokeOnly chimneys');
  const audioSrc = fs.readFileSync('js/audio.js', 'utf8');
  assert.match(audioSrc, /if\(!f\?\.position\|\|f\.smokeOnly/, 'audio skips smokeOnly chimneys');
});

test('layBoardCountry wires maintenance bits, burningSites, chimneys, forgeLights, true f.gf crop rotation, and motte/bailey/wallDmg', () => {
  const n = 33, span = 400;
  const heights = new Float32Array(n * n).fill(8.0);
  const grid = { n, step: span / (n - 1), x0: -200, z0: -200 };
  const heightAt = () => 8.0;
  const region = { x: 0, z: 0, span, lat: 38.7, lon: -9.1, year: 1550 };
  const wet = new Uint8Array(n * n);
  const fieldAt = () => 50;
  const distanceTo = () => new Float32Array(n * n).fill(50);

  // Meta packed:
  // b0: occupied smithy (bit 6 = 64, bit 7 = 128, bit 9 = 512)
  // b1: vacant worn house (vacYrs=5, occupied=0, roofMaintained=0 -> maintCode = 1 | 2 = 3)
  // b2: repaired house (occupied=64, repairActive=256, roofMaintained=512 -> maintCode = 4)
  // b3: burning house (state = 2 -> burningSites!)
  const meta = [
    (64 | 128 | 512) >>> 0,
    5 >>> 0,
    (64 | 256 | 512) >>> 0,
    64 >>> 0,
  ];
  const board = {
    span,
    day: 360, // yearIdx = 1 -> gf=2 with rotation=3 gives (2+1)%3===0 -> FALLOW; gf=0 gives (0+1)%3!==0 -> CORN
    places: [{
      name: 'Testburg', kind: 'town', x: 0, z: 0, radius: 60, reach: 90, paved: 50,
      walls: 2, wallDmg: [0, 0.85, 0, 0, 0, 0, 0, 0],
      infected: 4, pyres: true, storeFill: 0.85,
      wall: { rad: [70, 70, 70, 70, 70, 70, 70, 70], kind: [0, 0, 0, 0, 0, 0, 0, 0], gates: [0] },
      castle: {
        motte: { x: 25, z: -25, r: 16, summit: 10, height: 6, gate: 0 },
        bailey: { x: 25, z: -25, r: 28, rad: null },
      },
      streets: [{ kind: 'street', half: 2.8, points: [-40, 0, 40, 0] }],
      squares: [],
    }],
    arches: ['smithy', 'house', 'bakery'],
    quarters: ['', 'residential', 'artisan', 'market'],
    buildings: {
      count: 4,
      stand: [
        -16, 12, 0, 7, 6, 4,
        -2, 12, 0, 7, 6, 4,
        12, 12, 0, 7, 6, 4,
        -28, -14, 0, 7, 6, 4,
      ],
      form: [0, -1, 0.4, 0, -1, 0.5, 0, -1, 0.6, 0, -1, 0.3],
      kinds: [
        0, 0, 1, 2, 0, 0,
        0, 1, 1, 2, 0, 0,
        0, 1, 2, 2, 0, 0,
        0, 1, 1, 2, 0, 0,
      ],
      state: [0, 0, 0, 2],
      meta,
      lots: [{ b: 1, stone: 1, pts: [-6, 8, 2, 8, 2, 18, -6, 18] }],
    },
    works: {
      fences: [],
      sites: [{ kind: 'build', x: -30, z: 25, done: 0.65, stalled: false }],
    },
    roads: [{ from: 0, to: 1, cond: 0.2, points: [-150, -60, -80, -60] }],
    rivers: [],
    lanes: [],
    fields: [
      { place: 0, kind: 1, state: 2, heading: 0, strip: 10, x: -90, z: 80, points: [-120, 50, -60, 50, -60, 110, -120, 110], gf: 2, rotation: 3 },
      { place: 0, kind: 1, state: 2, heading: 0, strip: 10, x: 90, z: 80, points: [60, 50, 120, 50, 120, 110, 60, 110], gf: 0, rotation: 3 },
      { place: 0, kind: 3, state: 2, heading: 0, strip: 10, x: 0, z: 120, points: [-30, 90, 30, 90, 30, 150, -30, 150] },
    ],
    people: 40,
  };
  const country = layBoardCountry({
    baked: { port: 'test', year: 1550, board },
    region, grid, heights, heightAt,
    port: { center: { x: 0, z: 0 }, clearRadius: 80 },
    wet, LAND: OLD_WORLD_LAND, fieldAt, distanceTo,
  });

  assert.ok(country.forgeLights.some((f) => f.arch === 'smithy'), 'smithy emits a forge doorway light');
  assert.ok(country.chimneys.length >= 1, 'occupied smithy/houses emit chimney smoke');
  assert.ok(country.burningSites.length >= 2, 'burning building (state=2) + plague pyre emit active burningSites');
  assert.equal(country.constructionYards.length, 1, 'construction site exported to constructionYards');
  assert.equal(country.stamp.uses[0].kind, OLD_WORLD_LAND.FALLOW, 'field with (gf+yearIdx)%rotation===0 becomes FALLOW');
  assert.equal(country.stamp.uses[1].kind, OLD_WORLD_LAND.CORN, 'field with (gf+yearIdx)%rotation!==0 grows CORN');
  assert.equal(country.stamp.uses[2].meadow, true, 'MEADOW furlong flagged for haystacks');

  // Verify rural harvest props (haystacks + wheat stooks) + construction yard clutter are laid cleanly!
  const clutter = layUrbanClutter(
    { center: { x: 0, z: 0 }, waterfront: [], furniture: [], _resolvedCountry: country, country: { ...country, board: country.stamp } },
    heightAt,
  );
  const kinds = new Set(clutter.map((c) => c.kind));
  assert.ok(kinds.has('haystack'), 'meadow furlong spawns sculpted haystack');
  assert.ok(kinds.has('wheat-stook'), 'arable corn furlong spawns sculpted wheat-stook');
  assert.ok(
    kinds.has('firewood-stack') || kinds.has('cargo-crate') || kinds.has('wooden-bucket') || kinds.has('rope-coil'),
    'construction yard spawns working materials',
  );
  assert.ok(PROP_MODELS.some((m) => m.id === 'haystack') && PROP_MODELS.some((m) => m.id === 'wheat-stook'));

  // Verify Pillar 2C ox-plow caravan generator emits boustrophedon plow teams on fallow furlongs!
  const plowTeams = buildOxPlowCaravans(
    { center: { x: 0, z: 0 }, country: { board: country.stamp } },
    { heightAt, maxTeams: 4 },
  );
  assert.ok(plowTeams.length >= 1, 'fallow furlong spawns GPU ox-plow team');
  assert.equal(plowTeams[0].mode, 'plow');
  assert.ok(plowTeams[0].points.length >= 8, 'boustrophedon furrow route has >= 4 waypoints');
  assert.equal(ANIMAL_TYPE.woodenPlow, 14, 'sculpted wooden plow registered as ANIMAL_TYPE 14');
});

test('architectural windmill rule: relocates obstructed low-bowl windmills onto unobstructed hilltops clear of buildings and trees', () => {
  const n = 65, span = 600;
  const grid = { n, step: span / (n - 1), x0: -300, z0: -300 };
  // Create a low town basin at (0, 0) (y = 8 m) and a prominent breezy hilltop at (140, -120) (y = 34 m)!
  const hillH = (x, z) => 8.0 + 26.0 * Math.exp(-(((x - 140) ** 2 + (z + 120) ** 2) / (85 * 85)));
  const heights = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      heights[j * n + i] = hillH(grid.x0 + i * grid.step, grid.z0 + j * grid.step);
    }
  }
  const heightAt = (x, z) => hillH(x, z);
  const region = { x: 0, z: 0, span, lat: 38.7, lon: -9.1, year: 1550 };
  const wet = new Uint8Array(n * n);
  const fieldAt = () => 80;
  const distanceTo = () => new Float32Array(n * n).fill(80);
  const board = {
    span,
    day: 0,
    places: [{
      name: 'Hillport', kind: 'town', x: 0, z: 0, radius: 70, reach: 100, paved: 75,
      walls: 0, streets: [{ kind: 'street', half: 2.8, points: [-50, 0, 50, 0] }], squares: [],
    }],
    arches: ['house', 'windmill'],
    quarters: ['', 'residential'],
    buildings: {
      count: 3,
      // Two dense urban houses crowding (0, 8) + a windmill naively placed right between them in the low basin!
      stand: [
        -7, 10, 0, 6, 6, 6,
        7, 10, 0, 6, 6, 6,
        0, 10, 0, 6, 6, 8,
      ],
      form: [0, -1, 0.5, 0, -1, 0.5, 0, -1, 0.5],
      kinds: [0, 0, 1, 2, 0, 0, 0, 0, 1, 2, 0, 0, 0, 1, 1, 0, 0, 0],
    },
    works: { fences: [] },
    roads: [],
    rivers: [],
    lanes: [],
    fields: [],
    people: 20,
  };
  const country = layBoardCountry({
    baked: { port: 'hillport', year: 1550, board },
    region, grid, heights, heightAt,
    port: { center: { x: 0, z: 0 }, clearRadius: 90 },
    wet, LAND: OLD_WORLD_LAND, fieldAt, distanceTo,
  });
  assert.equal(country.windmillClearings.length, 1, 'windmill placed with protected wind-catch clearing');
  const wm = country.windmillClearings[0];
  assert.ok(heightAt(wm.x, wm.z) > 20, `windmill relocated up onto elevated hilltop (y=${heightAt(wm.x, wm.z).toFixed(1)} m, not low 8 m basin)`);
  assert.ok(Math.hypot(wm.x, wm.z) > 70, 'windmill moved clear outside dense paved urban core');
  // Verify no trees grow inside the windmill's wind-catch clearing
  assert.equal(country.plan.treesAt(wm.x, wm.z), 0, 'cityTreesAt suppresses trees inside windmill clearing');
});

test('architectural polish: rotating mill texture lock, zero-bounce pedestrian passing, unobstructed shop signs & wall-safe streets', () => {
  const cityMat = fs.readFileSync('js/wgsl/city-continuum.js', 'utf8');
  assert.match(cityMat, /texWorld/, 'city-continuum passes local-locked texWorld for rotating mill sails/wheels');
  assert.match(cityMat, /texNormal/, 'city-continuum passes local-locked texNormal for rotating mill spars/paddles');
  assert.match(cityMat, /landCitySurface\(/, 'cityContinuumShade invokes landCitySurface with rest-pose material coordinates');

  const terrainWgsl = fs.readFileSync('js/wgsl/terrain.js', 'utf8');
  assert.match(terrainWgsl, /fn landCitySurface\(in:LandVertex,pit:LandPit,texWorld:vec3f,texRawN:vec3f\)/, 'TERRAIN_CITY defines landCitySurface');
  assert.match(terrainWgsl, /sampleArchMaterialPBR\(archMatIdx,texWorld,texN,texDx,texDy/, 'TERRAIN_CITY samples architectural PBR in locked texWorld');

  const folkWgsl = fs.readFileSync('js/wgsl/townsfolk.js', 'utf8');
  assert.match(folkWgsl, /var pedSlideRightM=0\.0;/, 'pedestrian shoulder glide folds cleanly into damped lateral steering');
  assert.match(folkWgsl, /let wasBlockedStop=init&&\(fate\.how&2u\)!=0u;/, 'stop/go hysteresis bit prevents 1-frame walk/idle flicker');
  assert.match(folkWgsl, /let smoothCloseSide=sign\(closeLat\)\*smoothstep/, 'shoulder-turn yaw is continuous across closeLat==0');

  // Verify low 1-storey facing shops across a narrow lane never bury hanging signs under low pentices
  const n = 33, span = 240;
  const heights = new Float32Array(n * n).fill(8.0);
  const grid = { n, step: span / (n - 1), x0: -120, z0: -120 };
  const heightAt = () => 8.0;
  const region = { x: 0, z: 0, span, lat: 38.7, lon: -9.1, year: 1550 };
  const wet = new Uint8Array(n * n);
  const board = {
    span, day: 0,
    places: [{
      name: 'Shopville', kind: 'town', x: 0, z: 0, radius: 55, reach: 75, paved: 55, walls: 0,
      streets: [{ kind: 'lane', half: 1.5, points: [-30, 0, 30, 0] }],
      squares: [],
    }],
    arches: ['shop', 'hall'],
    quarters: ['', 'market'],
    buildings: {
      count: 3,
      // Two low 1-storey shops facing across a narrow 3 m lane + a large solid hall straddling the lane!
      stand: [
        -12, 5.5, 0, 6.6, 6.6, 3.0,
        -12, -5.5, Math.PI, 6.6, 6.6, 3.0,
        14, 0, 0, 10, 10, 8.0,
      ],
      form: [0, -1, 0.3, 0, -1, 0.3, 0, -1, 0.5],
      kinds: [
        0, 0, 1, 1, 0, 0,
        0, 0, 1, 1, 0, 0,
        0, 1, 1, 0, 0, 0,
      ],
    },
    works: { fences: [] }, roads: [], rivers: [], lanes: [], fields: [], people: 30,
  };
  const country = layBoardCountry({
    baked: { port: 'shopville', year: 1550, board },
    region, grid, heights, heightAt,
    port: { center: { x: 0, z: 0 }, clearRadius: 65 },
    wet, LAND: OLD_WORLD_LAND, fieldAt: () => 60, distanceTo: () => new Float32Array(n * n).fill(60),
  });
  const signs = [], pentices = [];
  for (let i = 0; i < country.plan.typedTypes.length; i++) {
    const t = country.plan.typedTypes[i], y = country.plan.typed[i * 5 + 1];
    if (t === 423) signs.push(y);
    if (t >= 418 && t <= 422) pentices.push(y);
  }
  assert.ok(signs.length >= 2, 'both facing shops keep visible staggered hanging trade signs');
  assert.ok(pentices.length <= 1, 'opposing shops across narrow lane never collide awnings');
  if (pentices.length > 0) {
    assert.ok(signs.every((sy) => sy - 0.90 >= pentices[0] + 0.15), 'every hanging sign clears above the pentice roof');
  }
  // Verify NO paving centerline passes through the solid hall at (14, 0)
  for (const pv of country.plan.paving ?? []) {
    for (const pt of pv.points ?? []) {
      const insideHall = Math.abs(pt[0] - 14) < 4.5 && Math.abs(pt[1]) < 4.5;
      assert.equal(insideHall, false, `paving point (${pt[0].toFixed(1)}, ${pt[1].toFixed(1)}) must not run inside blocking building`);
    }
  }
});
