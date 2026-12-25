// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// A board Castle and Commons' model founded, stood up in this game: its buildings this game's Cairn types on dry
// ground, its furlongs the land's uses, its woods the forest's, its ground the colour of its geography with the
// board's parcels left to the GPU; and a city with no board founded for it has no town, never one grown in its place.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BAKED_BOARDS, BAKED_WORLDS, BOARD_RIVERS, BOARD_SURVEY_SIZE, BOARD_VERSION, bakedBoardAsset, bakedWorldAsset, boardGroundFits, boardGroundSurvey, boardRequest, resolveBakedBoardYear } from '../js/board-model.js';
import { BOARD_WAY_FLOATS, boardStampTables } from '../js/board-stamp.js';
import { BOARD_INDEX_SIZE, BOARD_STREETFRONT, BOARD_THATCHED, BOARD_WORKS, alignWaterfrontWharves, boardRoadCrossings } from '../js/old-world-board.js';
import { CITY_BLOCK_FLOATS, CITY_TREES } from '../js/old-world-city.js';
import { CITY_BUILDING_TYPES, CITY_FAMILIES, CITY_THATCH_ROOF, CITY_TYPE, CITY_TYPE_SLIGHT_FROM, CITY_TYPED_FLOATS, CITY_TYPES_OVERHEAD, CITY_TYPES_SLIGHT, CITY_TYPES_WATERSIDE, cityFamilyOf } from '../js/old-world-buildings.js';
import { WORKS_FENCE, WORKS_WHEEL } from '../js/old-world-works.js';
import { cityContinuumMaterial } from '../js/wgsl/city-continuum.js';
import { continuumModuleWGSL } from '../js/wgsl/continuum-cut.js';
import { TERRAIN_CITY } from '../js/wgsl/terrain.js';
import { OLD_WORLD_LAND, OLD_WORLD_NO_TREES, OLD_WORLD_PLACES, bakedBoardFor, oldWorldCityOf, oldWorldCountry, registerBakedBoard } from '../js/old-world.js';
import { openBoard } from '../scripts/board-host.mjs';

// The bay of tests/board-model.test.mjs, set down where Lisbon is so that the country round it is Old World.
const SPAN = 4096, SAMPLES = 129, SITE = { name: 'Porto Novo', culture: 'iberian', x: 150, z: 380 };
// A type's family: the kind it is a size of.
const keyOf = (type) => cityFamilyOf(type).key, familyTypes = (key) => { const f = CITY_FAMILIES.find((g) => g.key === key); return CITY_BUILDING_TYPES.slice(f.from, f.from + f.count); };
function bayHeight(x, z) {
  const shore = 600 + 260 * Math.cos(x / 700) - 0.00012 * x * x, inland = shore - z;
  if (inland <= 0) return Math.max(-60, inland * 0.05);
  return Math.min(180, inland * 0.07 + 18 * Math.sin(x / 310) * Math.sin(z / 270) * Math.min(1, inland / 400)
    - 9 * Math.exp(-(x * x) / (2 * 120 * 120)) * Math.min(1, inland / 300));
}
function ground(samples = SAMPLES, height = bayHeight) {
  const heights = new Float32Array(samples * samples);
  for (let j = 0; j < samples; j++) for (let i = 0; i < samples; i++) heights[j * samples + i] = height((i / (samples - 1) - 0.5) * SPAN, (j / (samples - 1) - 0.5) * SPAN);
  return heights;
}
const region = (more = {}) => ({ id: 'test-bay', latitude: 38.707, longitude: -9.136, x: 0, z: 0, span: SPAN, size: SAMPLES, biomeSize: 128, albedoSize: 256, year: 1550, ...more });
const port = () => ({ center: { x: SITE.x, z: SITE.z }, clearRadius: 120, instances: [] });

test('a ground is known again by its survey, whatever its lattice, and another ground is not', () => {
  const heights = ground(), survey = boardGroundSurvey(heights);
  assert.equal(survey.length, BOARD_SURVEY_SIZE * BOARD_SURVEY_SIZE);
  assert.ok(boardGroundFits(survey, heights));
  assert.ok(boardGroundFits(survey, ground(257)), 'the same bay made on a finer lattice');
  assert.ok(boardGroundFits(JSON.parse(JSON.stringify(survey)), heights), 'a survey read back from a file');
  assert.ok(!boardGroundFits(survey, ground(SAMPLES, (x, z) => bayHeight(-x, z) + (bayHeight(-x, z) > 0 ? 4 : 0))), 'the bay turned about and raised');
  assert.ok(!boardGroundFits(survey, ground(SAMPLES, (x, z) => bayHeight(x, z - 400))), 'the shore moved 400 m');
  assert.ok(!boardGroundFits(survey.slice(0, 100), heights) && !boardGroundFits(undefined, heights), 'no survey, no fit');
});

test('a road is bridged where it crosses a river: once, along the road, as wide as the water lies across its way', () => {
  // A river running north and south, 4 m to a side, widening to 6; a road straight across it, one askew, and one beside.
  const river = { points: [100, -200, 4, 100, 0, 4, 100, 200, 6] };
  const square = boardRoadCrossings([{ points: [0, 50, 60, 50, 200, 50] }], [river]);
  assert.equal(square.length, 1);
  assert.ok(Math.abs(square[0].x - 100) < 1e-6 && Math.abs(square[0].z - 50) < 1e-6 && Math.abs(square[0].ux - 1) < 1e-9 && Math.abs(square[0].uz) < 1e-9, JSON.stringify(square));
  assert.ok(Math.abs(square[0].span - 9) < 1e-6, `the water is 2 × 4.5 m across there: ${square[0].span}`);
  const askew = boardRoadCrossings([{ points: [0, -150, 200, 50] }], [river]);
  assert.equal(askew.length, 1);
  assert.ok(Math.abs(askew[0].span - 8 * Math.SQRT2) < 1e-6, `across at 45°: ${askew[0].span}`);
  assert.deepEqual(boardRoadCrossings([{ points: [0, -200, 0, 200] }, { points: [150, -100, 150, 100] }], [river]), [], 'a road beside a river needs none');
  // Two roads over the same crossing share its bridge; a river with no road, or none at all, has none.
  assert.equal(boardRoadCrossings([{ points: [0, 50, 200, 50] }, { points: [0, 53, 200, 51] }], [river]).length, 1);
  assert.deepEqual(boardRoadCrossings([], [river]), []); assert.deepEqual(boardRoadCrossings([{ points: [0, 0, 9, 9] }], undefined), []);
});

test('a founded board stands in the game as its own buildings, land and woods, and only on its own ground', { timeout: 900000 }, async (t) => {
  const heights = ground();
  const open = await openBoard(boardRequest({ heights, span: SPAN, site: SITE, seed: 1550, era: 1550, seat: 0.5 }));
  const board = open.board;
  // Its buildings by the model's own names, and their keepers: a work of trade or the church by its name, a house
  // by the head of its household; and the model answers for each, by its place, kind and site, with its own card.
  const { names, name: own, keeper, keeperId } = board.buildings;
  assert.ok([own, keeper, keeperId].every((list) => list.length === board.buildings.count));
  assert.ok(own.some((k) => k >= 0) && keeper.some((k) => k >= 0) && own.concat(keeper).every((k) => k < names.length));
  const named = own.findIndex((k) => k >= 0), kindOf = board.buildings.kinds, standOf = board.buildings.stand;
  const asked = await open.hook('building', kindOf[named * 6], standOf[named * 6], standOf[named * 6 + 1], board.arches[kindOf[named * 6 + 1]]);
  assert.ok(asked && /^building:/.test(asked.code) && asked.name === names[own[named]], JSON.stringify(asked));
  const card = await open.request('view', { kind: 'ui', panel: 'advisor-inspect', code: asked.code });
  assert.ok(String(card.card).startsWith(names[own[named]] + ' — '), String(card.card).slice(0, 120));
  assert.equal(await open.hook('building', kindOf[named * 6], standOf[named * 6] + 40, standOf[named * 6 + 1], board.arches[kindOf[named * 6 + 1]]), null, 'nothing of its kind stands 40 m off');
  await open.close();
  const baked = { port: 'test-bay', year: 1550, survey: boardGroundSurvey(heights), board };
  registerBakedBoard(baked);
  assert.equal(bakedBoardFor(region()), baked);
  assert.equal(bakedBoardFor(region({ year: 1551 })), baked, 'later years resolve to the closest baked epoch <= year');
  assert.equal(bakedBoardFor(region({ year: 1500 })), baked, 'years before the earliest baked epoch fall back to the earliest');
  assert.equal(bakedBoardFor('test-bay', 1555), baked, 'also accepts (port, year) directly');
  assert.equal(bakedBoardFor(region({ id: 'unbaked-bay', year: 1650 })), null, 'a port with no registered board returns null');

  const country = oldWorldCountry(region(), heights, port()), plan = country.plan, stats = plan.stats;
  t.diagnostic(JSON.stringify({ founded: board.buildings.count, stats }));
  assert.ok(country.board, 'the board stands');
  assert.equal(country.places.length, board.places.length);
  assert.equal(country.places[0].name, SITE.name);
  // Who mans the seat goes with the country, for the port's posts.
  assert.ok(country.watch && country.watch.place === SITE.name && country.watch.day === board.day, JSON.stringify(country.watch).slice(0, 200));
  assert.equal(country.watch.garrison, board.places[0].watch.garrison); assert.deepEqual(country.watch.men, board.places[0].watch.men);
  assert.ok(country.watch.men.length > 0 && country.watch.men.length <= 96 && country.watch.men.every((one) => one.id > 0 && one.name));

  // Its wall: the model says of each stretch how its line was chosen (0 open ground, 1 a cliff that is itself the
  // wall, 2 along a bank, 3 a crest), and every stretch but a cliff is built. So the circuit stands here in stone,
  // with towers along it and a gate where the model has one, and is not taken for open where its kind is 0.
  const wall = board.places[0].wall, towers = plan.typedTypes.reduce((n, type) => n + (keyOf(type) === 'WALL_TOWER' ? 1 : 0), 0);
  t.diagnostic(JSON.stringify({ walls: board.places[0].walls, kinds: wall && [0, 1, 2, 3].map((kind) => wall.kind.filter((k) => k === kind).length), gates: stats.gates, towers }));
  assert.ok(wall && board.places[0].walls >= 2, 'the seat is walled in stone');
  assert.ok(wall.kind.filter((k) => k === 0).length > wall.kind.length / 2, 'and most of its circuit runs over open ground');
  const round = wall.rad.reduce((sum, r) => sum + r, 0) / wall.rad.length * 2 * Math.PI;
  assert.ok(stats.gates >= 1 && towers >= round / 56 * 0.5, `${towers} towers and ${stats.gates} gates on a circuit of ${Math.round(round)} m`);

  // Its poorest houses: the model roofs its tier 0 in thatch across villages, towns and the seat alike, each as a type
  // of its own; its far block is roofed in straw as it is, and no other block is.
  let hovels = 0, townHovels = 0, thatched = 0;
  for (let k = 0; k < board.buildings.count; k++) {
    if (board.buildings.kinds[k * 6 + 2] !== 0 || !BOARD_THATCHED[board.arches[board.buildings.kinds[k * 6 + 1]]]) continue;
    hovels++;
    if (board.places[board.buildings.kinds[k * 6]]?.kind !== 'village') townHovels++;
  }
  for (let i = 0; i < plan.typedCount; i++) {
    const type = plan.typedTypes[i], own = plan.typedBlocks[i * 2 + 1], straw = keyOf(type) === 'THATCH_HOUSE' || keyOf(type) === 'THATCH_LONGHOUSE';
    if (straw) thatched++;
    for (let b = 0; b < own; b++) assert.equal(plan.blocks[(plan.typedBlocks[i * 2] + b) * CITY_BLOCK_FLOATS + 8] >= CITY_THATCH_ROOF, straw || keyOf(type) === 'COT', `the far roof of building ${i}`);
  }
  t.diagnostic(JSON.stringify({ hovels, townHovels, thatched }));
  assert.equal(thatched, stats.built.thatched);
  assert.ok(hovels > 0 && townHovels > 0, 'the model has tier-0 thatch buildings in villages and in towns');
  assert.ok(thatched > hovels * 0.8 && thatched <= hovels, `${thatched} under thatch of ${hovels} tier-0 buildings across all settlements`);

  // Its inland rivers carve smooth channels into the ground, emit freshwater ribbon geometry, and place grazing herds.
  if (board.rivers.length > 0) {
    assert.ok(country.inlandWater && country.inlandWater.vertices.length >= 24 && country.inlandWater.indices.length >= 12, 'inland water ribbons built');
    let carvedCells = 0;
    const rawGround = ground();
    for (let i = 0; i < heights.length; i++) if (heights[i] < rawGround[i] - 0.05) carvedCells++;
    assert.ok(carvedCells > 10, `carved ${carvedCells} river bed cells into terrain heights`);
  }
  assert.ok(country.herds && country.herds.length >= 24 && country.herds.length % 8 === 0, `standing herds placed: ${(country.herds?.length ?? 0) / 8}`);

  // Its buildings: this game's types, nearly all of those founded, each on dry ground and none in another.
  assert.equal(plan.typed.length, plan.typedCount * CITY_TYPED_FLOATS);
  assert.equal(plan.typedTypes.length, plan.typedCount);
  assert.equal(plan.blocks.length % CITY_BLOCK_FLOATS, 0);
  // Every building the model founded stands as a house or as its own kind of work.
  const B = stats.built, stood = stats.houses + stats.churches + B.windmills + B.watermills + B.stores + B.sheds + B.halls + B.others + B.ruins;
  assert.ok(stood > board.buildings.count * 0.8, `${stood} stand of ${board.buildings.count} founded`);
  const dropped = stats.dropped.wet + stats.dropped.port + stats.dropped.steep + stats.dropped.edge;
  assert.ok(dropped < board.buildings.count * 0.1, `dropped ${JSON.stringify(stats.dropped)}`);
  // Each of them is called as the model calls it, and is known for the model's building it stands for.
  assert.equal(plan.typedRefs.length, plan.typedCount); assert.equal(plan.typedNames.length, plan.typedCount);
  let calledOwn = 0;
  for (let i = 0; i < plan.typedCount; i++) {
    const k = plan.typedRefs[i];
    if (k < 0) continue;
    assert.ok(k < board.buildings.count, `building ${i} stands for ${k}`);
    if (own[k] >= 0) { assert.equal(plan.typedNames[i], names[own[k]]); calledOwn++; }
    else if (keeper[k] >= 0) assert.equal(plan.typedNames[i], `the house of ${names[keeper[k]]}`);
  }
  assert.ok(calledOwn >= own.filter((k) => k >= 0).length * 0.8, `${calledOwn} typed things called by their own names`);
  assert.ok(stats.churches >= 1 && stats.streets >= 8, `churches ${stats.churches}, streets ${stats.streets}`);
  for (let i = 0; i < plan.typedCount; i++) {
    const at = plan.typed.subarray(i * CITY_TYPED_FLOATS, (i + 1) * CITY_TYPED_FLOATS);
    assert.ok(at.every(Number.isFinite) && plan.typedTypes[i] < CITY_BUILDING_TYPES.length, `building ${i}`);
    const key = keyOf(plan.typedTypes[i]);
    if (['SLIPWAY', 'CAREENING_SHED'].includes(key)) assert.ok(bayHeight(at[0], at[2]) > 0, `foreshore work ${i} (${key}) stands on the shore at ${at[0]}, ${at[2]}`);
    else if (!CITY_TYPES_WATERSIDE.has(plan.typedTypes[i])) assert.ok(bayHeight(at[0], at[2]) > 0.5, `building ${i} (${key}) stands in the water at ${at[0]}, ${at[2]}`);
  }
  assert.ok(stats.milliseconds < 2000, `laid in ${stats.milliseconds} ms`);

  // Its streets are furnished as the model's own towns are: a trade's front carries its pentice, sign or ale-stake,
  // fixed to the wall that faces its street; the market place has its cross and stalls; none has a block of its own.
  const trades = new Set(Object.keys(BOARD_STREETFRONT)), marketAt = board.quarters.indexOf('market');
  let tradeHouses = 0;
  for (let k = 0; k < board.buildings.count; k++) {
    const arch = board.arches[board.buildings.kinds[k * 6 + 1]];
    if (trades.has(arch) || (arch === 'burgher' && board.buildings.quarter[k] === marketAt)) tradeHouses++;
  }
  assert.equal(board.buildings.quarter.length, board.buildings.count);
  assert.ok(tradeHouses > 0 && stats.fronts > tradeHouses * 0.6 && stats.fronts <= tradeHouses, `fronts ${stats.fronts} of ${tradeHouses} houses of trade`);
  const furnished = { PENTICE: 0, SIGN: 0, SIGN_PICTURE: 0, ALE_STAKE: 0, STALL: 0, MARKET_CROSS: 0, WELL: 0 };
  for (let i = 0; i < plan.typedCount; i++) {
    const type = plan.typedTypes[i];
    // A slighter work (a length of fence, a bridge, graves, a tent) has no block either; whatever else stands has.
    if (type >= CITY_TYPE_SLIGHT_FROM) { assert.equal(plan.typedBlocks[i * 2 + 1], 0, 'a slight work has no block'); continue; }
    if (!(keyOf(type) in furnished)) { assert.ok(plan.typedBlocks[i * 2 + 1] >= 1, `building ${i} has its block`); continue; }
    furnished[keyOf(type)]++;
    assert.equal(plan.typedBlocks[i * 2 + 1], 0, 'a thing of the street has no block');
    const at = plan.typed.subarray(i * CITY_TYPED_FLOATS, (i + 1) * CITY_TYPED_FLOATS), paint = Math.floor(at[4]);
    assert.ok(paint >= 0 && paint <= (keyOf(type) === 'SIGN_PICTURE' ? 13 : 10), `painted ${paint}`);
    // A sign's picture hangs where its board does, the one after it.
    if (keyOf(type) === 'SIGN_PICTURE') assert.ok(keyOf(plan.typedTypes[i - 1]) === 'SIGN' && [0, 1, 2, 3].every((a) => plan.typed[(i - 1) * CITY_TYPED_FLOATS + a] === at[a]), 'a picture on its sign');
    if (CITY_TYPES_OVERHEAD.has(type)) {
      // Fixed above a head, on the front of a house that stands there.
      const ground = bayHeight(at[0], at[2]);
      assert.ok(at[1] - ground > 1.6 && at[1] - ground < 12, `hung ${at[1] - ground} m up`);
      assert.ok(plan.lots.some((f) => Math.hypot(f.x - at[0], f.z - at[2]) < Math.hypot(f.w, f.d) / 2 + 0.5), 'on a house');
    }
  }
  // What hangs on a house follows it in the plan and is counted as its own.
  let hung = 0;
  for (let i = 0; i < plan.typedCount; i++) {
    const own = plan.typedAttached[i];
    hung += own;
    for (let k = 1; k <= own; k++) assert.ok(CITY_TYPES_OVERHEAD.has(plan.typedTypes[i + k]) && !CITY_TYPES_OVERHEAD.has(plan.typedTypes[i]), 'a house and what hangs on it');
  }
  assert.equal(hung, furnished.PENTICE + furnished.SIGN + furnished.SIGN_PICTURE + furnished.ALE_STAKE);
  t.diagnostic(JSON.stringify({ tradeHouses, furnished }));
  assert.ok(furnished.SIGN > 0 && furnished.PENTICE > 0, 'signs and pentices');
  assert.equal(furnished.SIGN_PICTURE, furnished.SIGN, 'every sign carries its picture');
  assert.equal(furnished.STALL, stats.stalls);
  assert.ok(stats.stalls >= 4 && furnished.MARKET_CROSS >= 1, `stalls ${stats.stalls}`);

  // Whatever else the model built is stood as what it is: a mill is a mill, a granary a granary, an outbuilding
  // an outbuilding. Each kind is counted where the model has it and stood as its type nearly every time.
  const founded = {}, of = {};
  for (let k = 0; k < board.buildings.count; k++) { const arch = board.arches[board.buildings.kinds[k * 6 + 1]]; if (BOARD_WORKS[arch]) founded[BOARD_WORKS[arch][0]] = (founded[BOARD_WORKS[arch][0]] ?? 0) + 1; }
  for (let i = 0; i < plan.typedCount; i++) of[keyOf(plan.typedTypes[i])] = (of[keyOf(plan.typedTypes[i])] ?? 0) + 1;
  t.diagnostic(JSON.stringify({ founded, built: B }));
  assert.ok(Object.keys(founded).length >= 2, `the model founded ${Object.keys(founded)}`);
  for (const [key, n] of Object.entries(founded)) assert.ok((of[key] ?? 0) <= n && (of[key] ?? 0) >= Math.floor(n * 0.7), `${key}: ${of[key] ?? 0} stand of ${n} founded`);
  // Nothing is stretched to its plot: a record is where a type stands and its tint, and the type is the size of its
  // kind (its bays, its stages) that best fills the plot.
  assert.equal(CITY_TYPED_FLOATS, 5);
  // A watermill's wheel is on the side of it where the model's wheel turns.
  const wheels = board.works.wheels;
  for (let w = 0; w < wheels.length; w += 3) {
    const k = wheels[w], x = board.buildings.stand[k * 6], z = board.buildings.stand[k * 6 + 1];
    for (let i = 0; i < plan.typedCount; i++) {
      const at = plan.typed.subarray(i * CITY_TYPED_FLOATS, (i + 1) * CITY_TYPED_FLOATS);
      // The mill is its one size, stood toward its water as far as brings its wheel there.
      if (plan.typedTypes[i] !== CITY_TYPE.WATERMILL || Math.hypot(at[0] - x, at[2] - z) > Math.hypot(wheels[w + 1] - x, wheels[w + 2] - z) + 0.2) continue;
      const out = CITY_BUILDING_TYPES[CITY_TYPE.WATERMILL].width / 2 + WORKS_WHEEL.out, wx = at[0] + out * Math.cos(at[3]), wz = at[2] - out * Math.sin(at[3]);
      assert.ok(Math.hypot(wx - wheels[w + 1], wz - wheels[w + 2]) < 4.5, `a wheel ${Math.hypot(wx - wheels[w + 1], wz - wheels[w + 2])} m from its water`);
    }
  }
  // Its worked furlongs are fenced a section at a time, of rail or of dry stone as the model has them, each section on
  // dry ground and a whole number of its panels or courses; a churchyard is walled; none of these is a gun's target or
  // stops a walker.
  const fenced = board.works.fences.length / 5;
  let lengths = 0;
  for (let i = 0; i < plan.typedCount; i++) {
    const type = plan.typedTypes[i];
    if (keyOf(type) !== 'FENCE_RAIL' && keyOf(type) !== 'FENCE_STONE') continue;
    const unit = keyOf(type) === 'FENCE_RAIL' ? WORKS_FENCE.panel : WORKS_FENCE.course, units = CITY_BUILDING_TYPES[type].length / unit;
    lengths++;
    assert.ok(Math.abs(units - Math.round(units)) < 1e-6, `${CITY_BUILDING_TYPES[type].name} is ${units} of its bays`);
    assert.ok(CITY_TYPES_SLIGHT.has(type));
  }
  assert.equal(lengths, B.fences);
  assert.ok(fenced > 0 && lengths > fenced, `${lengths} lengths of fence on ${fenced} runs`);
  let miteredRuns = 0;
  for (let k = 4; k < board.works.fences.length; k += 5) if (board.works.fences[k] & 4) miteredRuns++;
  assert.equal(miteredRuns, fenced, 'every founded fence run is polyline-chained & miter-bisected in runtime.js');
  assert.ok(WORKS_FENCE.panel > 2 && board.works.yards.length === B.yards);
  assert.equal((of.FOOTBRIDGE ?? 0) + (of.STONE_BRIDGE ?? 0) + (of.STONE_BRIDGE_SPAN ?? 0), B.bridges);

  // Its land: uses only, no colour (the ground keeps its geography's; the GPU stamps the parcels on it).
  const kinds = new Set(); let woods = 0, forest = 0, town = 0, openPasture = 0, woodMargin = 0, openTilled = 0;
  for (let z = -SPAN / 2 + 40; z < SPAN / 2; z += 37) for (let x = -SPAN / 2 + 40; x < SPAN / 2; x += 37) {
    if (bayHeight(x, z) < 0.6) continue;
    const land = country.landAt(x, z, 0), trees = country.treesAt(x, z);
    assert.equal(land.r, undefined);
    assert.ok(land.vegetation >= 0 && land.vegetation <= 1);
    kinds.add(land.kind);
    if (land.kind === OLD_WORLD_LAND.CITY) { town++; assert.ok(trees === OLD_WORLD_NO_TREES || trees.spacing >= 8, 'a town tree is a planted one'); }
    if (land.kind === OLD_WORLD_LAND.WOOD) {
      woods++;
      if (country.beyondTown(x, z) > 40) assert.ok(land.vegetation > 0.9, `standing wood beyond town skirt is dense forest: ${land.vegetation}`);
      assert.ok(trees === null || trees === OLD_WORLD_NO_TREES, 'a wood keeps the forest\'s rules');
      if (trees === null) forest++;
    }
    if (land.kind === OLD_WORLD_LAND.PASTURE || land.kind === OLD_WORLD_LAND.SCRUB) {
      assert.ok(land.vegetation >= 0 && land.vegetation <= 0.27, `pasture and waste stay open except feathered wood/hedge/road margins: ${land.vegetation}`);
      if (land.vegetation === 0 && trees === OLD_WORLD_NO_TREES) openPasture++;
      else if (trees !== OLD_WORLD_NO_TREES && trees.spacing < 8) woodMargin++;
    }
    if (land.kind === OLD_WORLD_LAND.CORN || land.kind === OLD_WORLD_LAND.FALLOW || land.kind === OLD_WORLD_LAND.VINES) {
      assert.ok(land.vegetation <= 0.27, `tilled field stays open except hedge/road/wood margin: ${land.vegetation}`);
      if (land.vegetation === 0 && trees === OLD_WORLD_NO_TREES) openTilled++;
    }
  }
  for (const kind of [OLD_WORLD_LAND.CITY, OLD_WORLD_LAND.WOOD, OLD_WORLD_LAND.CORN, OLD_WORLD_LAND.PASTURE]) assert.ok(kinds.has(kind), `land of kind ${kind}; seen ${[...kinds]}`);
  assert.ok(woods > 20 && forest > woods * 0.8, `woodland handed to the forest: ${forest} of ${woods}`);
  assert.ok(openPasture > 80 && openTilled > 10 && woodMargin > 0, `open pastures/wastes (${openPasture}), feathered wood margins (${woodMargin}), open tilled fields (${openTilled})`);
  assert.ok(Array.isArray(board.loneTrees) && board.loneTrees.length >= 16 && board.loneTrees.length % 4 === 0, `model lone/copse trees exported: ${board.loneTrees?.length / 4}`);
  assert.ok(country.loneTrees instanceof Float32Array && country.loneTrees.length >= 12 && country.loneTrees.length % 4 === 0, `country lone trees placed: ${country.loneTrees?.length / 4}`);
  assert.ok(town > 20, `town ground: ${town}`);
  assert.ok(plan.standing.every(([x, z]) => plan.treesAt(x, z) !== CITY_TREES.NONE), 'every planted tree stands where a tree may');

  // What the GPU is handed: the furlong of every cell, a row for every furlong, a capsule for every way.
  const stamp = country.board, tables = boardStampTables(stamp);
  assert.equal(stamp.size, BOARD_INDEX_SIZE);
  assert.ok(stamp.index instanceof Uint16Array && stamp.index.length === BOARD_INDEX_SIZE ** 2);
  let most = 0, held = 0;
  for (let k = 0; k < stamp.index.length; k++) { most = Math.max(most, stamp.index[k]); if (stamp.index[k]) held++; }
  assert.equal(most, stamp.uses.length, 'the last furlong has its cells, and no cell names a furlong there is not');
  assert.ok(held > stamp.index.length * 0.3, `cells in a furlong: ${held}`);
  assert.equal(tables.parcels.length, (stamp.uses.length + 1) * 8);
  assert.ok(tables.parcels.subarray(0, 8).every((v) => v === 0), 'ground in no furlong is left as it is');
  assert.equal(tables.ways.length, tables.wayCount * BOARD_WAY_FLOATS);
  assert.ok(tables.wayCount > plan.houses, `ways ${tables.wayCount}: a roof for every house, and the roads, lanes and streets`);
  assert.ok(tables.parcels.every(Number.isFinite) && tables.ways.every(Number.isFinite));
  let tinted = 0, wild = 0;
  stamp.uses.forEach((use, k) => { if (tables.parcels[(k + 1) * 8 + 3] > 0) tinted++; else wild++; });
  assert.ok(tinted > 50 && wild > 0, `furlongs tinted ${tinted}, left to the ground's own colour ${wild}`);

  // A port with no board founded for it: the city has no town and its ground no country; none is grown in its place.
  assert.equal(oldWorldCountry(region({ id: 'unbaked-bay', year: 1650 }), ground(), port()), null, 'no town is grown here');
});

test('baked board epoch fallback resolves exact, closest <= year, and earliest epochs for 1551+ rollovers', () => {
  assert.equal(resolveBakedBoardYear('lisbon', 1550), 1550);
  assert.equal(resolveBakedBoardYear('lisbon', 1551), 1550);
  assert.equal(resolveBakedBoardYear('lisbon', 1649), 1550);
  assert.equal(resolveBakedBoardYear('lisbon', 1650), 1650);
  assert.equal(resolveBakedBoardYear('lisbon', 1655), 1650);
  assert.equal(resolveBakedBoardYear('lisbon', 1750), 1650);
  assert.equal(resolveBakedBoardYear('lisbon', 1500), 1550);
  assert.equal(resolveBakedBoardYear('havana', 1551), 1550);
  assert.equal(resolveBakedBoardYear('havana', 1599), 1550);
  assert.equal(resolveBakedBoardYear('havana', 1600), 1600);
  assert.equal(resolveBakedBoardYear('havana', 1680), 1600);
  assert.equal(resolveBakedBoardYear('jamestown', 1606), 1550);
  assert.equal(resolveBakedBoardYear('jamestown', 1607), 1607);
  assert.equal(resolveBakedBoardYear('jamestown', 1630), 1607);
  assert.equal(resolveBakedBoardYear('cadiz', 1551), 1550);
  assert.equal(resolveBakedBoardYear('cadiz', 1689), 1550);
  assert.equal(resolveBakedBoardYear('cadiz', 1492), 1550);
  assert.equal(resolveBakedBoardYear('nowhere', 1550), null);
  assert.equal(resolveBakedBoardYear('', 1550), null);
  assert.equal(resolveBakedBoardYear('lisbon', null), null);
  assert.equal(bakedBoardAsset('cadiz', 1551), BAKED_BOARDS['cadiz:1550']);
  assert.equal(bakedBoardAsset('lisbon', 1551), BAKED_BOARDS['lisbon:1550']);
  assert.equal(bakedBoardAsset('lisbon', 1650), BAKED_BOARDS['lisbon:1650']);
  assert.equal(bakedBoardAsset('lisbon', 1750), BAKED_BOARDS['lisbon:1650']);
  assert.equal(bakedBoardAsset('lisbon', 1750, { exact: true }), null);
  assert.equal(bakedBoardAsset('nowhere', 1550), null);
  assert.equal(bakedWorldAsset('cadiz', 1551), BAKED_WORLDS['cadiz:1550']);
  assert.equal(bakedWorldAsset('lisbon', 1551), BAKED_WORLDS['lisbon:1550']);
  assert.equal(bakedWorldAsset('lisbon', 1750), BAKED_WORLDS['lisbon:1650']);
  assert.equal(bakedWorldAsset('lisbon', 1750, { exact: true }), null);
  assert.equal(bakedWorldAsset('nowhere', 1550), null);

  // Registered multi-epoch boards in old-world.js also select closest <= year, falling back to earliest.
  const b1550 = { port: 'epoch-test', year: 1550, board: { span: 4096 } };
  const b1600 = { port: 'epoch-test', year: 1600, board: { span: 4096 } };
  registerBakedBoard(b1550);
  registerBakedBoard(b1600);
  assert.equal(bakedBoardFor({ id: 'epoch-test', year: 1500 }), b1550);
  assert.equal(bakedBoardFor({ id: 'epoch-test', year: 1550 }), b1550);
  assert.equal(bakedBoardFor({ id: 'epoch-test', year: 1551 }), b1550);
  assert.equal(bakedBoardFor({ id: 'epoch-test', year: 1599 }), b1550);
  assert.equal(bakedBoardFor({ id: 'epoch-test', year: 1600 }), b1600);
  assert.equal(bakedBoardFor({ id: 'epoch-test', year: 1655 }), b1600);
  assert.equal(bakedBoardFor('epoch-test', 1551), b1550);
  assert.equal(bakedBoardFor('epoch-test', 1625), b1600);
  assert.equal(bakedBoardFor('unknown-port', 1551), null);
});

test('Lisbon\'s board of 1550 is baked from this model, fitted to its ground and its real places', () => {
  assert.equal(bakedBoardAsset('lisbon', 1550), BAKED_BOARDS['lisbon:1550']);
  assert.equal(bakedBoardAsset('lisbon', 1650), BAKED_BOARDS['lisbon:1650']);
  assert.equal(bakedBoardAsset('lisbon', 1750), BAKED_BOARDS['lisbon:1650']);
  const path = new URL('../' + BAKED_BOARDS['lisbon:1550'], import.meta.url);
  assert.ok(existsSync(path));
  const baked = JSON.parse(readFileSync(path, 'utf8')), board = baked.board;
  assert.equal(baked.port, 'lisbon'); assert.equal(baked.year, 1550);
  assert.equal(board.version, BOARD_VERSION);
  assert.equal(board.span, 8192); assert.equal(baked.region.span, 8192);
  assert.match(baked.key, /^[0-9a-f]{16}$/);
  assert.equal(baked.survey.length, BOARD_SURVEY_SIZE ** 2);
  assert.ok(baked.survey.some((h) => h < 0) && baked.survey.some((h) => h > 60), 'a survey of sea and hills');
  assert.deepEqual(baked.request.rivers, { ...BOARD_RIVERS });
  assert.equal(baked.request.lived, 1);
  // The valleys' streams, not a brook to every hectare.
  assert.ok(board.rivers.length >= 2 && board.rivers.length <= 12, `rivers: ${board.rivers.length}`);
  // Its places are the real ones.
  const real = new Set(OLD_WORLD_PLACES.lisbon.map(([name]) => name)), named = board.places.filter((p) => real.has(p.name));
  assert.equal(board.places[0].kind, 'capital'); assert.equal(board.places[0].name, 'Lisboa');
  assert.ok(named.length >= 6, `real places: ${named.map((p) => p.name)}`);
  assert.ok(board.people > 18000 && board.places[0].people > 6000 && board.buildings.count > 4000, `${board.people} total people (${board.places[0].people} in Lisboa), ${board.buildings.count} buildings`);
  const lisbonHerds = board.places.reduce((s, p) => s + (p.herds?.sheep || 0) + (p.herds?.cattle || 0) + (p.herds?.horses || 0) + (p.herds?.swine || 0), 0);
  assert.ok(lisbonHerds > 1000, `Lisbon lived herds: ${lisbonHerds}`);
  // Castle & Commons standing forests (B.FOREST, B.PINE, LS.WOOD, forested LS.WILD) are exported cell-by-cell.
  assert.equal(typeof board.woods, 'string');
  const woodBytes = Buffer.from(board.woods, 'base64');
  assert.equal(woodBytes.length, (board.grid * board.grid) / 4);
  let standingCells = 0, scrubCells = 0;
  for (let i = 0; i < board.grid * board.grid; i++) {
    const code = (woodBytes[i >> 2] >> ((i & 3) * 2)) & 3;
    if (code === 1 || code === 2) standingCells++;
    else if (code === 3) scrubCells++;
  }
  assert.ok(standingCells > 6000 && scrubCells >= 0, `Lisbon standing forest cells: ${standingCells}, scrub: ${scrubCells}`);
  assert.ok(Array.isArray(board.loneTrees) && board.loneTrees.length >= 400 && board.loneTrees.length <= 20000 && board.loneTrees.length % 4 === 0, `Lisbon sparse lone/copse trees: ${board.loneTrees?.length / 4}`);
  assert.ok(board.fields.filter((f) => (f.wood ?? 0) >= 0.5).length > 100, 'heavily wooded furlongs recorded');
  // And the page is given it.
  const build = readFileSync(new URL('../build.mjs', import.meta.url), 'utf8');
  assert.ok(build.includes(`'${BAKED_BOARDS['lisbon:1550']}'`), 'the build publishes the baked board');
});

test('Lisbon\'s whole founded world is frozen beside its board, by the program that is here', () => {
  assert.equal(bakedWorldAsset('lisbon', 1550), BAKED_WORLDS['lisbon:1550']);
  assert.equal(bakedWorldAsset('lisbon', 1650), BAKED_WORLDS['lisbon:1650']);
  assert.equal(bakedWorldAsset('lisbon', 1750), BAKED_WORLDS['lisbon:1650']);
  const baked = JSON.parse(readFileSync(new URL('../' + BAKED_BOARDS['lisbon:1550'], import.meta.url), 'utf8')), world = baked.world;
  const bytes = readFileSync(new URL('../' + BAKED_WORLDS['lisbon:1550'], import.meta.url));
  assert.equal(bytes.length, world.bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), world.sha256);
  assert.ok(bytes[0] === 0x1f && bytes[1] === 0x8b, 'the model\'s own save, zipped');
  // A world is taken up only by the program that froze it: the model's text as it stands here.
  assert.equal(world.program, createHash('sha256').update(readFileSync(new URL('../assets/board/game.js', import.meta.url), 'utf8')).digest('hex'));
  assert.equal(world.day, baked.board.day); assert.equal(world.year, 1550);
  // Everything is kept, whether or not the game draws it yet.
  const holds = world.holds;
  assert.equal(holds.settlements, baked.board.places.length);
  // Its seat's watch is in the record by name: more men than the port has posts.
  const kept = baked.board.places[0].watch;
  assert.ok(kept.garrison > 500 && kept.men.length === 96 && new Set(kept.men.map((one) => one.id)).size === 96, `a watch of ${kept.garrison}, ${kept.men.length} named`);
  // Every building the board stands, and in a lived world those its years pulled down, which the board leaves out.
  assert.ok(holds.buildings >= baked.board.buildings.count && holds.buildings <= baked.board.buildings.count * 1.05, `${holds.buildings} kept, ${baked.board.buildings.count} standing`);
  assert.ok(holds.houses >= 4 && holds.fields > 1500 && holds.roads >= 4 && holds.trees > 1000, JSON.stringify(holds));
  for (const key of ['armies', 'ships', 'caravans', 'abbeys', 'churchBodies', 'projects', 'tracks', 'fences']) assert.ok(Number.isInteger(holds[key]), `it counts its ${key}`);
  // And the page is given the world and the program that lives it, fetched when wanted and never embedded.
  const build = readFileSync(new URL('../build.mjs', import.meta.url), 'utf8');
  for (const path of [BAKED_WORLDS['lisbon:1550'], 'assets/board/game.js', 'assets/board/runtime.js']) assert.ok(build.split(`'${path}'`).length >= 3, `the build publishes ${path} and leaves it outside a downloaded page`);
});

test('waterfront wharves chain continuously along shoreline contours and roadside/hillside fences stay watertight & terrain-sheared', () => {
  // 1. Fence & dry-stone wall architecture, a section of whole bays at a time: a rail section owns the post at its
  // start and one at each panel line within it, its rails between them; a post of its own ends a run. A dry-stone
  // section is whole courses, plumb at its ends, abutting the next.
  const posts = familyTypes('FENCE_POST');
  assert.ok(posts.length === 1 && posts[0].primitives.length >= 2, 'a post of its own ends a run of rails');
  for (const rail of familyTypes('FENCE_RAIL')) {
    const half = rail.length / 2, railPosts = rail.primitives.filter((p) => p.name === 'fence_post');
    assert.equal(railPosts.length, Math.round(rail.length / WORKS_FENCE.panel), `${rail.name}: a post to each panel`);
    assert.ok(railPosts.some((p) => p.from[2] <= -half + 1e-6), `${rail.name} owns the post at its start`);
    for (const r of rail.primitives.filter((p) => p.name === 'fence_rail')) assert.ok(r.from[2] >= -half && r.to[2] <= half + 1e-6, 'rails within their section');
  }
  for (const stone of familyTypes('FENCE_STONE')) {
    const half = stone.length / 2;
    for (const sp of stone.primitives.filter((p) => p.name.startsWith('drystone_') && p.name !== 'drystone_cope')) {
      assert.equal(sp.topInset, undefined, 'dry-stone wall avoids 4-sided batter V-notches along Z');
      assert.ok(sp.from[2] <= -half + 1e-6 && sp.to[2] >= half - 1e-6, 'plumb ends, abutting the next section');
    }
    assert.ok(stone.primitives.some((p) => p.from[1] <= -0.30), 'dry-stone wall base embeds >= 0.30 m into ground');
  }

  // 2. Curved harbor/river shoreline wharf chaining (`alignWaterfrontWharves`): corner-to-corner joints & unified deck height.
  const curvedInlandAt = (x, z) => z - 40 * Math.sin(x / 180);
  const curvedHeightAt = (x, z) => {
    const inl = curvedInlandAt(x, z);
    return inl <= 0 ? inl * 0.12 : 1.35 + inl * 0.04;
  };
  const wharfCluster = [
    { index: 10, place: 0, x: -28, z: 3 + 40 * Math.sin(-28 / 180), rot: 0.4, w: 7.2, d: 30 },
    { index: 11, place: 0, x: 2, z: 4 + 40 * Math.sin(2 / 180), rot: -0.2, w: 7.2, d: 30 },
    { index: 12, place: 0, x: 31, z: 2 + 40 * Math.sin(31 / 180), rot: 0.9, w: 7.2, d: 30 },
  ];
  const aligned = alignWaterfrontWharves(wharfCluster, { inlandAt: curvedInlandAt, heightAt: curvedHeightAt });
  assert.equal(aligned.size, 3);
  const ordered = [aligned.get(10), aligned.get(11), aligned.get(12)];
  for (let i = 0; i < ordered.length; i++) {
    const w = ordered[i];
    assert.equal(w.chained, true);
    assert.ok(w.w / 7 > 0.79 && w.w / 7 < 1.36 && w.d / 30 > 0.79 && w.d / 30 < 1.36, `wharf ${i} fits BOARD_FIT`);
    assert.ok(Math.abs(curvedInlandAt(w.x, w.z) - curvedInlandAt(ordered[0].x, ordered[0].z)) < 2.2, 'follows shoreline contour');
    if (i > 0) {
      const prev = ordered[i - 1];
      const jointGap = Math.hypot(prev.jointEnd[0] - w.jointStart[0], prev.jointEnd[1] - w.jointStart[1]);
      assert.ok(jointGap < 1e-6, `adjacent wharves chain corner-to-corner (gap=${jointGap})`);
      assert.equal(w.floor, prev.floor, 'chained wharves share unified level deck height');
    }
  }

  // 3. Lisbon 1550 roadside verge preservation, and hillside sections each stood on their own ground.
  const baked = JSON.parse(readFileSync(new URL('../' + BAKED_BOARDS['lisbon:1550'], import.meta.url), 'utf8'));
  const sN = BOARD_SURVEY_SIZE, tN = 257, heights = new Float32Array(tN * tN);
  for (let j = 0; j < tN; j++) {
    const sy = (j / (tN - 1)) * (sN - 1), y0 = Math.min(sN - 2, Math.floor(sy)), ty = sy - y0;
    for (let i = 0; i < tN; i++) {
      const sx = (i / (tN - 1)) * (sN - 1), x0 = Math.min(sN - 2, Math.floor(sx)), tx = sx - x0;
      heights[j * tN + i] = (baked.survey[y0 * sN + x0] * (1 - tx) + baked.survey[y0 * sN + x0 + 1] * tx) * (1 - ty)
        + (baked.survey[(y0 + 1) * sN + x0] * (1 - tx) + baked.survey[(y0 + 1) * sN + x0 + 1] * tx) * ty;
    }
  }
  registerBakedBoard(baked);
  const lisbonReg = { ...baked.region, size: tN, biomeSize: 128, albedoSize: 256, year: 1550 };
  // The final terrain after rivers and ponds are cut into it: every fence/stone-wall section hugs the rendered ground.
  const gs = (tN - 1) / lisbonReg.span, gx0 = lisbonReg.x - lisbonReg.span / 2, gz0 = lisbonReg.z - lisbonReg.span / 2;
  const finalAt = (x, z) => {
    const u = Math.max(0, Math.min(tN - 1.0001, (x - gx0) * gs)), v = Math.max(0, Math.min(tN - 1.0001, (z - gz0) * gs)), i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, k = j * tN + i;
    return (heights[k] * (1 - a) + heights[k + 1] * a) * (1 - b) + (heights[k + tN] * (1 - a) + heights[k + tN + 1] * a) * b;
  };
  const lisbonCountry = oldWorldCountry(lisbonReg, heights, { center: { x: lisbonReg.x, z: lisbonReg.z }, clearRadius: 120, instances: [] });
  const lPlan = lisbonCountry.plan;
  // Previously 99.38% of Lisbon's 5,185 roadside fences were killed; now contiguous roadside & field runs stand intact.
  assert.ok(lPlan.stats.built.fences > 8000, `Lisbon roadside + field fence bays preserved: ${lPlan.stats.built.fences}`);
  // Each fence/stone-wall section sits at the midpoint elevation between its ends and records its exact dy/dz slope
  // shear in typedSlopes so adjacent sections join flush along hillsides without stair-stepping while staying plumb.
  assert.equal(lPlan.typedSlopes?.length, lPlan.typedCount, 'plan carries per-instance typedSlopes matching typedCount');
  assert.equal(oldWorldCityOf(lPlan).typedSlopes?.length, lPlan.typedCount, 'oldWorldCityOf preserves typedSlopes for GPU continuum & targets');
  let hillside = 0, slopedWalls = 0, contiguousJoints = 0;
  for (let i = 0; i < lPlan.typedCount; i++) {
    const t = lPlan.typedTypes[i];
    if (keyOf(t) !== 'FENCE_RAIL' && keyOf(t) !== 'FENCE_STONE') continue;
    const at = lPlan.typed.subarray(i * CITY_TYPED_FLOATS, (i + 1) * CITY_TYPED_FLOATS), half = CITY_BUILDING_TYPES[t].length / 2, ux = Math.sin(at[3]), uz = Math.cos(at[3]);
    const a = finalAt(at[0] - ux * half, at[2] - uz * half), b = finalAt(at[0] + ux * half, at[2] + uz * half);
    const slope = lPlan.typedSlopes[i];
    assert.ok(Math.abs(slope) <= 1.201, `fence section ${i} slope stays bounded (${slope})`);
    const y0 = at[1] - half * slope, y1 = at[1] + half * slope;
    const clampedSlope = Math.abs(b - a) / (2 * half) > 1.19;
    assert.ok(clampedSlope || (Math.abs(y0 - a) < 0.05 && Math.abs(y1 - b) < 0.05), `sheared fence section ${i} hugs contour at both ends (${y0 - a}, ${y1 - b})`);
    if (Math.abs(a - b) > 0.08) hillside++;
    if (Math.abs(slope) > 0.03) slopedWalls++;
    if (i > 0 && keyOf(lPlan.typedTypes[i - 1]) === keyOf(t)) {
      const prev = lPlan.typed.subarray((i - 1) * CITY_TYPED_FLOATS, i * CITY_TYPED_FLOATS), pHalf = CITY_BUILDING_TYPES[lPlan.typedTypes[i - 1]].length / 2;
      const pux = Math.sin(prev[3]), puz = Math.cos(prev[3]);
      const gapXZ = Math.hypot((prev[0] + pux * pHalf) - (at[0] - ux * half), (prev[2] + puz * pHalf) - (at[2] - uz * half));
      if (gapXZ < 0.05) {
        const prevEndY = prev[1] + pHalf * lPlan.typedSlopes[i - 1];
        assert.ok(Math.abs(prevEndY - y0) < 0.02, `consecutive fence sections ${i - 1}->${i} meet flush without stepping (Δy=${prevEndY - y0})`);
        contiguousJoints++;
      }
    }
  }
  assert.ok(hillside > 500 && slopedWalls > 500 && contiguousJoints > 500, `contour-following hillside fences: hillside=${hillside}, sloped=${slopedWalls}, joints=${contiguousJoints}`);
  // The city's records are its types at their own size: its material reads no stretch; and the horizon's sections are
  // thinned through the shared core's area-preserving hash, not a copy of it.
  const CITY_RENDER = continuumModuleWGSL({ pass: 'view', material: cityContinuumMaterial(TERRAIN_CITY) }), CITY_SELECT = continuumModuleWGSL({ pass: 'select' });
  assert.doesNotMatch(cityContinuumMaterial(TERRAIN_CITY).wgsl(), /continuumStretch|keepProb|continuumThin|continuumProfileThin/);
  assert.match(CITY_SELECT, /splatScale=continuumProfileThin\(span,/);
});

test('all 58 baked boards match current game.js, have zero freestanding wallhouse perimeter rings, and no collapsed Old World capitals', () => {
  const programHash = createHash('sha256')
    .update(readFileSync(new URL('../assets/board/game.js', import.meta.url), 'utf8'))
    .digest('hex');
  const nativeLayouts = new Set(['square', 'rows', 'dispersed', 'plaza', 'compound', 'circle', 'cluster']);
  const keys = Object.keys(BAKED_BOARDS);
  assert.equal(keys.length, 58);

  for (const key of keys) {
    const baked = JSON.parse(readFileSync(new URL('../' + BAKED_BOARDS[key], import.meta.url), 'utf8'));
    const board = baked.board;
    assert.equal(baked.world?.program, programHash, `${key}: world.program matches assets/board/game.js`);

    // 1. Zero wallhouse chronicle lines or freestanding d=6.5 ribbon chains (len >= 8 at ~10.5 m step).
    for (const pl of board.places) {
      for (const entry of pl.past || []) {
        const line = Array.isArray(entry) ? entry[1] : String(entry);
        assert.ok(!/built into what was left of it/i.test(line), `${key} (${pl.name}): legacy wallhouse chronicle entry found`);
      }
    }
    const stand = board.buildings.stand;
    const d65 = [];
    for (let i = 0; i < board.buildings.count; i++) {
      if (Math.abs(stand[i * 6 + 4] - 6.5) < 0.05) d65.push(i);
    }
    if (d65.length >= 8) {
      const seen = new Set();
      let maxChain = 0;
      for (const start of d65) {
        if (seen.has(start)) continue;
        const q = [start]; seen.add(start);
        for (let qi = 0; qi < q.length; qi++) {
          const a = q[qi], ax = stand[a * 6], az = stand[a * 6 + 1];
          for (const b of d65) {
            if (seen.has(b)) continue;
            const d = Math.hypot(stand[b * 6] - ax, stand[b * 6 + 1] - az);
            if (d > 7 && d < 14) { seen.add(b); q.push(b); }
          }
        }
        if (q.length > maxChain) maxChain = q.length;
      }
      assert.ok(maxChain < 8, `${key}: freestanding d=6.5 wallhouse ribbon chain of length ${maxChain}`);
    }

    // 2. No collapsed Old World or Colonial capital (e.g. Porto gorge collapse).
    const p0 = board.places[0];
    let p0Count = 0;
    for (let i = 0; i < board.buildings.count; i++) {
      const bx = stand[i * 6], bz = stand[i * 6 + 1];
      let best = 0, bestD = Infinity;
      for (let pi = 0; pi < board.places.length; pi++) {
        const d = Math.hypot(bx - board.places[pi].x, bz - board.places[pi].z);
        if (d < bestD) { bestD = d; best = pi; }
      }
      if (best === 0) p0Count++;
    }
    if (!nativeLayouts.has(p0.layout) && p0.people >= 200) {
      const pplPerBld = p0.people / Math.max(1, p0Count);
      assert.ok(pplPerBld <= 12, `${key} (${p0.name}): collapsed capital (${p0.people} people in ${p0Count} buildings = ${pplPerBld.toFixed(1)} ppl/bld)`);
    }
    if (key === 'porto:1550') {
      assert.equal(p0.name, 'Porto');
      assert.ok(p0Count >= 400, `porto:1550 capital Porto has ${p0Count} buildings (expected >= 400)`);
    }
  }
});
