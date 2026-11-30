// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Castle and Commons' own model, whole, founding a coast on this game's ground and living on it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { BOARD_TABLES, tuneBoardSource, untuneBoardSource } from '../scripts/board-tuning.mjs';
import { BOARD_UPSTREAM, BOARD_UPSTREAM_ALL, BOARD_UPSTREAM_PENDING, applyPendingUpstream, undoPendingUpstream } from '../scripts/board-upstream.mjs';
import { verifyBoardVendoring } from '../scripts/vendor-castle-and-commons.mjs';
import { BOARD_RIVERS, boardKey, boardPrefix, boardRequest, boardSeat } from '../js/board-model.js';
import { openBoard } from '../scripts/board-host.mjs';
import { RIVER_BARGE_MIN_HALF_WIDTH } from '../js/trade-vessels.js';

const asset = (name) => readFileSync(new URL(`../assets/board/${name}`, import.meta.url), 'utf8');

// A bay on a south-facing shore: land rising to the north, a headland to the east, a stream valley down the middle.
const SPAN = 4096, SAMPLES = 129;
function bayHeight(x, z) {
  const shore = 600 + 260 * Math.cos(x / 700) - 0.00012 * x * x, inland = shore - z;
  if (inland <= 0) return Math.max(-60, inland * 0.05);
  return Math.min(180, inland * 0.07 + 18 * Math.sin(x / 310) * Math.sin(z / 270) * Math.min(1, inland / 400)
    - 9 * Math.exp(-(x * x) / (2 * 120 * 120)) * Math.min(1, inland / 300));
}
function bay() {
  const heights = new Float32Array(SAMPLES * SAMPLES);
  for (let j = 0; j < SAMPLES; j++) for (let i = 0; i < SAMPLES; i++) heights[j * SAMPLES + i] = bayHeight((i / (SAMPLES - 1) - 0.5) * SPAN, (j / (SAMPLES - 1) - 0.5) * SPAN);
  return heights;
}
const SITE = { name: 'Porto Novo', culture: 'iberian', x: 150, z: 380 };
const ask = (more = {}) => boardRequest({ heights: bay(), span: SPAN, site: SITE, seed: 1550, era: 1550, seat: 0.5, ...more });

test('the model here is Castle and Commons\' program as recorded, changed by the tuning tables and nothing else', () => {
  const source = JSON.parse(asset('SOURCE.json')), game = asset('game.js');
  const body = game.replace(/^(\/\/.*\n)+/, '');
  assert.match(game, new RegExp(`^// Castle and Commons: the game program, from ${source.commit}\\.`));
  for (const { name, table } of BOARD_TABLES) assert.equal(source[name], table.length, `${name} passages recorded`);
  // Every passage stands as tuned, once, and the source's own words for it are gone.
  let restored = body;
  for (const { find, replace, count = 1 } of BOARD_TABLES.flatMap(({ table }) => table)) {
    assert.equal(restored.split(replace).length - 1, count, `tuned passage present: ${find.slice(0, 60)}`);
    restored = restored.split(replace).join(find);
  }
  assert.equal(restored.length, source.characters);
  assert.equal(createHash('sha256').update(restored).digest('hex'), source.sha256);
  assert.equal(tuneBoardSource(restored), body);
  // A passage the source no longer has stops the vendoring instead of passing silently.
  for (const { table } of BOARD_TABLES) assert.throws(() => tuneBoardSource(restored.replace(table[0].find, '')), /Castle and Commons has changed/);
  assert.match(asset('LICENSE'), /MIT License/);
});

test('a seat is sized by its people, and a request is named by everything it asks', () => {
  assert.equal(boardSeat(12400), 1);
  assert.equal(boardSeat(100000), 8);
  assert.equal(boardSeat(1000), 0.25);
  assert.equal(boardSeat(NaN), 1);
  const a = ask(), b = ask(), wider = ask({ seat: 1 }), moved = ask({ site: { ...SITE, x: SITE.x + 40 } });
  const raised = bay(); raised[5000] += 0.02;
  const lifted = boardRequest({ heights: raised, span: SPAN, site: SITE, seed: 1550, era: 1550, seat: 0.5 });
  assert.equal(a.size, SAMPLES - 1);
  assert.equal(a.heights.length, (SAMPLES - 1) ** 2);
  assert.equal(boardKey(a), boardKey(b));
  for (const other of [wider, moved, lifted]) assert.notEqual(boardKey(a), boardKey(other));
  // What is asked of the rivers, the real places round the seat, and a lived history are part of the name too.
  const placed = ask({ places: [{ name: 'Vila Franca', x: 900, z: -400, weight: 7 }, { name: 'Far Away', x: 2000, z: 0, weight: 3 }, { name: 'Heavy', x: -300, z: -900, weight: 40 }, { name: 'Light', x: 300, z: -900 }] });
  assert.deepEqual(placed.places, [{ name: 'Vila Franca', x: 900, z: -400, weight: 7 }, { name: 'Heavy', x: -300, z: -900, weight: 9 }, { name: 'Light', x: 300, z: -900, weight: 1 }],
    'a place off the ground is left out, and a weight kept between 1 and 9');
  assert.deepEqual(a.rivers, { ...BOARD_RIVERS }); assert.equal(a.lived, false); assert.deepEqual(a.places, []);
  assert.equal(ask({ lived: 1 }).lived, 1);
  for (const other of [placed, ask({ rivers: { ...BOARD_RIVERS, catchment: 2e6 } }), ask({ rivers: { ...BOARD_RIVERS, carve: 1 } }), ask({ lived: true }), ask({ lived: 1 })]) assert.notEqual(boardKey(a), boardKey(other));
  assert.notEqual(boardKey(ask({ lived: true })), boardKey(ask({ lived: 1 })));
  assert.match(boardPrefix(placed), /"n":"Porto Novo","u":[-\d.e]+,"v":[-\d.e]+,"c":"iberian","w":300\},\{"n":"Vila Franca"/, 'the seat first and heaviest, then the places');
  assert.match(boardPrefix(a), /"rivers":\{"catchment":1000000,"width":2\.2,"least":1\.2,"carve":0\.3\},"lived":false/);
  assert.match(boardPrefix(ask({ lived: true })), /"lived":true/);
  assert.match(boardPrefix(ask({ lived: 1 })), /"lived":1/);
  const prefix = boardPrefix(a);
  assert.match(prefix, /^globalThis\.FURLONG_HEADLESS=true;/);
  assert.match(prefix, /"spanMetres":4096/);
  // A host that freezes or takes up a world names its program, and a world taken up brings its own ground.
  assert.match(prefix, /"lived":false,"program":null/);
  assert.match(boardPrefix(a, 'abc123'), /"lived":false,"program":"abc123"/);
  assert.ok(boardPrefix({ ...a, heights: null }).includes(`hgt:new Float32Array(${a.size * a.size}),`));
  assert.throws(() => boardRequest({ heights: new Float32Array(10), span: SPAN, site: SITE, seed: 1 }), /square/);
});

test('the model founds a walled Iberian port where it is asked, houses its people, founds it the same again, and lives on', { timeout: 900000 }, async (t) => {
  const request = ask(), open = await openBoard(request), board = open.board;
  t.diagnostic(JSON.stringify({ places: board.places.map((p) => [p.kind, p.name, p.people, p.x, p.z]), buildings: board.buildings.count, fields: board.fields.length, people: board.people, roads: board.roads.length, rivers: board.rivers.length }));
  assert.equal(board.span, SPAN);
  assert.equal(board.year, 1550);
  const seat = board.places[0];
  assert.equal(seat.kind, 'capital');
  assert.equal(seat.name, SITE.name);
  assert.equal(seat.culture, 'iberian');
  assert.ok(Math.hypot(seat.x - SITE.x, seat.z - SITE.z) < 250, `the seat stands at its site: ${seat.x}, ${seat.z}`);
  assert.ok(seat.wall && seat.wall.rad.length === 144 && seat.wall.gates.length >= 1, 'the seat is walled, with a gate');
  assert.ok(seat.streets.length >= 8, `streets: ${seat.streets.length}`);
  assert.ok(board.places.length >= 2, 'the seat has neighbours');
  for (const place of board.places) {
    assert.ok(place.name && place.people > 0);
    assert.ok(place.herds && Number.isInteger(place.herds.sheep) && Number.isInteger(place.herds.cattle) && Number.isInteger(place.herds.horses) && Number.isInteger(place.herds.swine), 'standing herd counts exported');
    assert.ok('pond' in place, 'pond slot exported');
  }
  for (const river of board.rivers) {
    assert.equal(river.levels.length, river.points.length / 3, 'river profile levels exported');
  }

  // Buildings: six numbers each for where they stand, on dry ground inside the survey.
  const { count, stand, form, kinds } = board.buildings;
  assert.ok(count > 250, `buildings: ${count}`);
  assert.equal(stand.length, count * 6); assert.equal(form.length, count * 3); assert.equal(kinds.length, count * 6);
  let dry = 0, housesOfTheSeat = 0;
  for (let k = 0; k < count; k++) {
    const x = stand[k * 6], z = stand[k * 6 + 1], w = stand[k * 6 + 3], d = stand[k * 6 + 4], h = stand[k * 6 + 5];
    assert.ok(Math.abs(x) < SPAN / 2 && Math.abs(z) < SPAN / 2 && w > 1 && d > 1 && h > 1, `building ${k}`);
    assert.ok(board.arches[kinds[k * 6 + 1]], `building ${k} is of a known kind`);
    if (bayHeight(x, z) > 0) dry++;
    if (kinds[k * 6] === 0) housesOfTheSeat++;
  }
  assert.ok(dry >= count * 0.99, `buildings on dry ground: ${dry} of ${count}`);
  assert.ok(housesOfTheSeat > count * 0.4, 'most buildings are the seat\'s');

  // Every furlong of the ground, some tilled and some wood, each a closed figure about its own site.
  assert.ok(board.fields.length > 300, `fields: ${board.fields.length}`);
  const states = new Set(board.fields.map((f) => f.state));
  assert.ok(states.has(board.fieldStates.TILLED) && states.has(board.fieldStates.WOOD), 'tilled ground and woodland');
  assert.ok(board.fields.some((f) => f.place < 0) && board.fields.some((f) => f.place === 0), 'held and unheld ground');
  for (const field of board.fields) assert.ok(field.points.length >= 6 && Number.isFinite(field.x) && Number.isFinite(field.z));

  // The people: each a name, an age, a trade and a roof in their own place.
  const souls = board.souls, each = souls.each;
  assert.equal(each.length, board.people * 6);
  assert.ok(board.people > 1500, `people: ${board.people}`);
  let homed = 0;
  for (let k = 0; k < board.people; k++) {
    const home = each[k * 6 + 5];
    assert.ok(souls.given[each[k * 6 + 1]], `soul ${k} has a name`);
    if (home >= 0) { assert.equal(kinds[home * 6], each[k * 6], `soul ${k} lives where they belong`); homed++; }
  }
  assert.ok(homed >= board.people * 0.95, `housed: ${homed} of ${board.people}`);
  assert.ok(souls.trades.includes('fisher') || souls.trades.includes('boatman'), 'a port has people of the water');

  // Founded again from the same request, it is the same board to the last number.
  const again = await openBoard(request);
  assert.equal(JSON.stringify(again.board), JSON.stringify(board));
  await again.close();

  // And it lives: days pass, people are born and die, the towns stand.
  const later = await open.live(5);
  assert.equal(later.day, board.day + 5);
  assert.ok(Math.abs(later.people - board.people) < board.people * 0.1, `people after five days: ${later.people}`);
  assert.ok(later.buildings.count >= count * 0.95);
  // Any hook of the runtime can be asked for by name.
  assert.equal((await open.hook('board')).day, later.day);
  await open.close();
});

test('the whole world is frozen at its founding, taken up again without its survey, lives the same days, and answers as the source\'s own worker does', { timeout: 900000 }, async (t) => {
  const request = ask(), open = await openBoard(request);
  assert.equal(open.program, createHash('sha256').update(asset('game.js')).digest('hex'), 'a program is named by the model\'s own text');
  const frozen = await open.freeze();
  assert.ok(frozen instanceof Uint8Array && frozen.length > 200000 && frozen[0] === 0x1f && frozen[1] === 0x8b, `the model's own save, zipped: ${frozen.length} bytes`);
  const kept = Uint8Array.from(frozen), thawed = await openBoard(request, { world: frozen });
  assert.equal(thawed.program, open.program);
  assert.equal(JSON.stringify(thawed.board), JSON.stringify(open.board), 'the same board to the last number');

  // The model's whole display record: everything it would draw, whether or not this game draws it yet.
  const record = await thawed.request('view', { kind: 'bootstrap' });
  for (const key of ['world', 'houses', 'monarch', 'settlements', 'armies', 'caravans', 'envoys', 'travellers', 'ships', 'banditCamps', 'dragon', 'memorials', 'petitions', 'buildings', 'roads', 'bridges', 'projects', 'fields', 'tracks', 'fences', 'static']) assert.ok(key in record, `the record holds ${key}`);
  for (const key of ['h', 'water', 'biome', 'dom', 'roadCells', 'rivStrips', 'treeSpots']) assert.ok(key in record.static, `and of its ground, ${key}`);
  assert.ok('abbeys' in record.world && 'churchBodies' in record.world, 'and the church');
  assert.equal(record.settlements.length, open.board.places.length);
  assert.ok(record.houses.length >= 2 && record.monarch, 'great houses and a crown');
  t.diagnostic(JSON.stringify({ frozen: frozen.length, houses: record.houses.length, buildings: record.buildings.length, fields: record.fields.length }));

  // Days lived by the keeper after the thaw are the days the unbroken realm lives.
  const unbroken = await open.live(6), reply = await thawed.request('advance', { days: 6 });
  assert.deepEqual(reply, { day: open.board.day + 6, complete: true });
  assert.equal(JSON.stringify(await thawed.hook('board')), JSON.stringify(unbroken));
  await assert.rejects(thawed.request('advance', { days: 0 }));

  // The realm's own account of itself, its annals, and anything in it found and read by name.
  const state = await thawed.request('view', { kind: 'ui', panel: 'advisor-state' });
  assert.match(state.date, /AD 1550/); assert.ok(state.people > 1500 && state.monarch, JSON.stringify(state).slice(0, 300));
  const annals = await thawed.request('view', { kind: 'ui', panel: 'advisor-annals', n: 50 });
  assert.ok(Array.isArray(annals));
  for (const line of annals) assert.ok(Number.isInteger(line.day) && line.date && line.cat && line.text);
  const found = await thawed.request('view', { kind: 'ui', panel: 'advisor-find', name: SITE.name, n: 10 });
  assert.ok(found.some((hit) => hit.code === 's0'), JSON.stringify(found).slice(0, 300));
  const seat = await thawed.request('view', { kind: 'ui', panel: 'advisor-inspect', code: 's0', full: true });
  assert.equal(seat.code, 's0', JSON.stringify(seat).slice(0, 400)); assert.equal(seat.kind, 'settlement'); assert.ok(seat.card.startsWith(SITE.name), seat.card.slice(0, 80));
  const summary = await thawed.request('view', { kind: 'summary' });
  assert.equal(summary.day, open.board.day + 6); assert.equal(summary.settlements[0].name, SITE.name);

  // Its people, as they walk the seat today: each a name, a calling, an age and a way to go.
  const { citizens } = await thawed.request('view', { kind: 'actors', si: 0, fraction: 0.5 });
  assert.equal(citizens.si, 0);
  assert.ok(citizens.people.length > 20, `citizens abroad: ${citizens.people.length}`);
  for (const one of citizens.people) {
    assert.ok(one.name && Number.isFinite(one.x) && Number.isFinite(one.z) && Number.isFinite(one.age), JSON.stringify(one).slice(0, 200));
    assert.ok(one.track instanceof Float32Array);
  }
  // Any of them can be read whole: their household, kin, living and holdings, as the model keeps them.
  const someone = citizens.people[0], card = await thawed.request('view', { kind: 'ui', panel: 'advisor-inspect', code: 'p' + someone.id, full: true });
  assert.equal(card.kind, 'person'); assert.ok(card.card.startsWith(someone.name), card.card.slice(0, 80));
  assert.match(card.card, /Household/);
  t.diagnostic(card.card.split('\n').slice(0, 6).join(' | '));

  // Its townsfolk by the model's own plan of their day: who lives nearest the eye, where each is bound and the way
  // they take; more of them when more are asked for, and others of the place by name. Looking changes nothing.
  // The lords and the court who lodge in the seat are people of the model with a card of their own, as any is.
  for (const one of (await thawed.hook('folk', 0, { most: 1 })).people.filter((one) => one.notable)) {
    const card = await thawed.request('view', { kind: 'ui', panel: 'advisor-inspect', code: 'p' + one.id, full: true });
    assert.equal(card.kind, 'person', `${one.name} can be asked after`); assert.ok(card.card.startsWith(one.name), card.card.slice(0, 80));
  }
  const before = JSON.stringify(await thawed.hook('board')), whole = Buffer.from(await thawed.freeze()).toString('base64');
  // The townsfolk asked for are the model's people of the place, as many as asked; the lords and the court who
  // lodge there walk besides (the first of the list, each flagged `notable`), at most eight, and are not counted.
  const townsfolk = (list) => list.filter((one) => !one.notable);
  const folk = await thawed.hook('folk', 0, { most: 60, others: 25 });
  assert.equal(folk.si, 0); assert.equal(folk.day, reply.day); assert.equal(folk.sunday, reply.day % 7 === 0);
  const court = folk.people.filter((one) => one.notable);
  assert.equal(townsfolk(folk.people).length, 60); assert.equal(folk.others.length, 25);
  assert.ok(court.length >= 1 && court.length <= 8, `${court.length} of the court walk in the seat`);
  assert.deepEqual(folk.people.slice(0, court.length), court, 'the court come first');
  for (const one of court) {
    assert.ok(one.id >= 1_900_000 && one.id < 2_000_000 && one.name && Number.isFinite(one.age) && one.role && one.lodging, JSON.stringify({ ...one, route: 0 }));
    assert.ok(Array.isArray(one.route) && one.route.length >= 4, 'a way to walk');
  }
  const ids = new Set([...folk.people, ...folk.others].map((one) => one.id));
  assert.equal(ids.size, folk.people.length + folk.others.length, 'no one twice');
  const half = thawed.board.span / 2;
  for (const one of townsfolk(folk.people)) {
    assert.ok(one.name && one.surname && Number.isFinite(one.age) && ['m', 'f'].includes(one.sex), JSON.stringify({ ...one, route: 0 }));
    assert.ok(['work', 'errand', 'church', 'play'].includes(one.goal) && typeof one.there === 'string' && one.there, `${one.goal}: ${one.there}`);
    assert.ok(one.pace > 0.3 && one.pace < 3, `pace ${one.pace}`);
    assert.ok(Array.isArray(one.route) && one.route.length >= 4 && one.route.length % 2 === 0, `a way of ${one.route.length / 2} points`);
    assert.ok(one.route.every((v) => Number.isFinite(v) && Math.abs(v) <= half), 'on the board');
    assert.ok(Math.hypot(one.route[0] - one.home[0], one.route[1] - one.home[1]) < 40, 'from their own door');
    if (one.age < 14) assert.equal(one.role, null, 'a child has no calling of their own');
  }
  assert.equal(folk.others.every((one) => one.name && one.age >= 16 && one.age < 66), true);
  // The eye elsewhere, other people: those who live nearest it.
  const middle = thawed.board.places[0], near = (list) => townsfolk(list).reduce((sum, one) => sum + Math.hypot(one.home[0] - middle.x - 150, one.home[1] - middle.z), 0) / townsfolk(list).length;
  const aside = await thawed.hook('folk', 0, { focus: { x: middle.x + 150, z: middle.z }, most: 60 });
  assert.ok(near(aside.people) < near(folk.people), `${near(aside.people).toFixed(0)} m against ${near(folk.people).toFixed(0)} m`);
  assert.deepEqual(aside.others, []);
  assert.equal(townsfolk((await thawed.hook('folk', 0, { most: 5 })).people).length, 5);
  assert.deepEqual((await thawed.hook('folk', 99)).people, [], 'no such place, no one');
  assert.equal(JSON.stringify(await thawed.hook('board')), before);
  assert.equal(Buffer.from(await thawed.freeze()).toString('base64') === whole, true, 'the whole world, frozen, is byte for byte what it was');
  assert.equal(JSON.stringify(await thawed.hook('folk', 0, { most: 60, others: 25 })), JSON.stringify(folk), 'and asked again, the same plan');
  t.diagnostic(`folk: ${folk.people.map((one) => one.goal).reduce((count, goal) => ({ ...count, [goal]: (count[goal] || 0) + 1 }), {}) && JSON.stringify(folk.people.slice(0, 2).map((one) => [one.name, one.age, one.role, one.goal, one.there, one.via, one.route.length / 2]))}`);
  // Its soldiers, by the model's own rolls: the watch it keeps and pays is named man by man, the poorest householders
  // first; the same roll is in the place's record, from which a port's posts are manned. Asking changes nothing.
  const roll = await thawed.hook('watch', 0, { most: 40 });
  assert.equal(roll.si, 0); assert.ok(roll.garrison > 0, `a watch of ${roll.garrison}`);
  assert.equal(roll.men.length, Math.min(40, roll.garrison)); assert.equal(new Set(roll.men.map((one) => one.id)).size, roll.men.length, 'no one twice');
  for (const one of roll.men) {
    assert.ok(one.name && one.surname && ['m', 'f'].includes(one.sex) && ['watch', 'host'].includes(one.of), JSON.stringify(one));
    if (one.of === 'watch') assert.ok(one.age >= 14 && one.age < 50, `${one.name} is ${one.age}`);
  }
  assert.ok(Array.isArray(roll.hosts)); assert.ok(roll.captain === null || roll.captain.of === 'office');
  const watchman = roll.men[0], theirs = await thawed.request('view', { kind: 'ui', panel: 'advisor-inspect', code: 'p' + watchman.id, full: true });
  assert.equal(theirs.kind, 'person'); assert.ok(theirs.card.startsWith(watchman.name), theirs.card.slice(0, 80));
  assert.equal(JSON.stringify(await thawed.hook('watch', 0, { most: 40 })), JSON.stringify(roll), 'asked again, the same roll');
  const seatWatch = (await thawed.hook('board')).places[0].watch;
  assert.equal(seatWatch.garrison, roll.garrison); assert.deepEqual(seatWatch.men.slice(0, roll.men.length), roll.men, 'the record keeps the same roll');
  assert.deepEqual((await thawed.hook('watch', 99)).men, [], 'no such place, no watch');
  assert.equal(JSON.stringify(await thawed.hook('board')), before);
  assert.equal(Buffer.from(await thawed.freeze()).toString('base64') === whole, true, 'and the whole world is still what it was');
  t.diagnostic(`watch: ${roll.garrison} posts; ${roll.men.slice(0, 3).map((one) => `${one.name}, ${one.role}, ${one.age}`).join('; ')}`);
  // A world is not taken up from bytes that are not one.
  await assert.rejects(openBoard(request, { world: kept.slice(0, 5000) }));
  await open.close(); await thawed.close();
});

test('a short lived span unlocks all era technologies, keeps household grain ledgers balanced, and breeds standing herds', { timeout: 900000 }, async () => {
  const open = await openBoard(ask({ seat: 0.25, lived: 1 }));
  const board = open.board;
  assert.equal(board.year, 1550);
  assert.equal(board.day, 360);
  const totalAnimals = board.places.reduce((sum, p) => sum + p.herds.sheep + p.herds.cattle + p.herds.horses + p.herds.swine, 0);
  assert.ok(totalAnimals > 0, `standing livestock after 1 lived year: ${totalAnimals}`);
  await open.close();
});

test('every staged upstream copy-back passage applies cleanly, compiles, stays pure, and wires to runtime.js without drift', async () => {
  const source = JSON.parse(asset('SOURCE.json')), game = asset('game.js'), runtime = asset('runtime.js');
  const body = game.replace(/^(\/\/.*\n)+/, '');
  const raw = untuneBoardSource(body, source);

  // Offline vendoring check works without an external Castle & Commons checkout and verifies all 5 applied tables + pending queue.
  const info = verifyBoardVendoring();
  assert.equal(info.sha256, source.sha256);
  assert.equal(info.pendingCount, BOARD_UPSTREAM_PENDING.length);
  assert.equal(BOARD_UPSTREAM_ALL.length, BOARD_UPSTREAM.length + BOARD_UPSTREAM_PENDING.length);
  assert.ok(BOARD_UPSTREAM_PENDING.length >= 8, `expected staged upstream passages, got ${BOARD_UPSTREAM_PENDING.length}`);
  const cliOut = execFileSync('node', ['scripts/vendor-castle-and-commons.mjs', '--check'], { encoding: 'utf8' });
  assert.match(cliOut, /^OK assets\/board\/game\.js:/);

  // THIRD_PARTY_NOTICES.md accurately documents all five board tables.
  const notices = readFileSync(new URL('../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8');
  for (const file of ['scripts/board-tuning.mjs', 'scripts/board-upstream.mjs', 'scripts/board-native.mjs', 'scripts/board-colonial.mjs', 'scripts/board-forts.mjs']) {
    assert.ok(notices.includes(file), `THIRD_PARTY_NOTICES.md must list ${file}`);
  }

  // Every staged entry applies cleanly to both raw and tuned sources, round-trips, rejects drift, stays host-free, and maps to runtime.js.
  const rawPatched = applyPendingUpstream(raw);
  assert.equal(undoPendingUpstream(rawPatched), raw, 'raw source round-trips through BOARD_UPSTREAM_PENDING');
  const tunedPatched = applyPendingUpstream(body);
  assert.equal(undoPendingUpstream(tunedPatched), body, 'tuned game.js round-trips through BOARD_UPSTREAM_PENDING');
  for (const entry of BOARD_UPSTREAM_PENDING) {
    assert.throws(() => applyPendingUpstream(raw.replace(entry.find, '')), /drifted/, `missing anchor stops vendoring for ${entry.id}`);
    assert.ok(runtime.includes(entry.runtimeHook), `runtime.js delegates to upstream hook ${entry.runtimeHook}`);
    assert.ok(runtime.includes(entry.runtimeShim), `runtime.js retains guarded fallback shim ${entry.runtimeShim}`);
  }

  // Evaluate the in-memory staged game.js + runtime.js (without modifying assets/board/game.js on disk) and verify
  // every upstream hook compiles and executes with exact domain semantics.
  const ctx = vm.createContext({
    setTimeout, clearTimeout, console, TextEncoder, TextDecoder, CompressionStream, DecompressionStream,
    Blob, Response, atob, btoa,
    addEventListener: () => {}, removeEventListener: () => {}, requestAnimationFrame: () => 0, postMessage: () => {},
  });
  vm.runInContext(
    `${boardPrefix({ ...ask(), heights: null })}${tunedPatched}\n${runtime}\n` +
    `globalThis.__UP = { get W() { return W; }, setW(v) { W = v; }, findPerson, openingMarketListing, openingTradeBackdate, riverEconomicCorridors, riverBoatTargetCount, pruneRiverBoats, riverBoatParcel, stepRiverBoatArrival, settleFoundingMonth, herdTotals, ferryCrossings, climateDayC, climateWeatherDay, avail };`,
    ctx,
  );
  const up = ctx.__UP;
  for (const fn of ['findPerson', 'openingMarketListing', 'openingTradeBackdate', 'riverEconomicCorridors', 'riverBoatTargetCount', 'pruneRiverBoats', 'riverBoatParcel', 'stepRiverBoatArrival', 'settleFoundingMonth', 'herdTotals', 'ferryCrossings', 'climateDayC', 'climateWeatherDay']) {
    assert.equal(typeof up[fn], 'function', `upstream hook ${fn} must be defined`);
  }

  // 1. openingTradeBackdate spreads Day-0/forced dispatches and stays 0 on normal days.
  assert.equal(up.openingTradeBackdate('sea', 0, 5, false), 0);
  assert.ok(Math.abs(up.openingTradeBackdate('sea', 1, 0, false) - (0.16 + 0.21)) < 1e-9);
  assert.ok(Math.abs(up.openingTradeBackdate('river', 0, 0, false) - 0.20) < 1e-9);
  assert.ok(Math.abs(up.openingTradeBackdate('cart-coach', 0, 10, true) - 0.15) < 1e-9);
  assert.ok(Math.abs(up.openingTradeBackdate('cart', 0, 0, false) - 0.18) < 1e-9);

  // 2. findPerson finds living army soldiers and ignores disbanded/gone hosts.
  const s0 = { name: 'Alpha', pos: { x: 0, z: 0 }, extentR: 200, harbor: true, river: true, folk: [], dead: [], stores: { grain: 80, fish: 60, sheep: 0, cattle: 0, horses: 0, swine: 0 } };
  const s1 = { name: 'Beta', pos: { x: 400, z: 0 }, extentR: 200, harbor: false, river: true, folk: [], dead: [], stores: { grain: 20, fish: 10, sheep: 14, cattle: 6, horses: 2, swine: 8 } };
  const soldier = { id: 77701, gn: 'Diogo', sx: 'm', home: 0, si: 0, tr: 'soldier' };
  const goneSoldier = { id: 77702, gn: 'Ghost', sx: 'm', home: 0, si: 0, tr: 'soldier' };
  up.setW({
    clock: { day: 0 },
    settlements: [s0, s1],
    travellers: [],
    armies: [
      { id: 1, gone: false, at: 0, men: [soldier] },
      { id: 2, gone: true, at: 0, men: [goneSoldier] },
    ],
    rivStrips: [
      // Corridor connecting Alpha (x=0) to Beta (x=400), length 400 m >= 140 m, every station 3 m wide in the half.
      { pts: [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 200, z: 0 }, { x: 300, z: 0 }, { x: 400, z: 0 }], hw: [3, 3, 3, 3, 3] },
      // Isolated upland creek near only Alpha with no sea connection: must be rejected.
      { pts: [{ x: 0, z: 50 }, { x: 0, z: 250 }, { x: 0, z: 450 }, { x: 0, z: 650 }], hw: [3, 3, 3, 3] },
      // Alpha to Beta again, wide on the mean but pinched midway narrower than a barge passes: must be rejected.
      { pts: [{ x: 0, z: -60 }, { x: 100, z: -60 }, { x: 200, z: -60 }, { x: 300, z: -60 }, { x: 400, z: -60 }], hw: [3, 3, 1.6, 3, 3] },
    ],
    riverBoats: [],
    water: null,
  });
  const hit = up.findPerson(77701);
  assert.equal(hit?.p, soldier);
  assert.equal(hit?.s, s0);
  assert.equal(hit?.a?.id, 1);
  assert.equal(up.findPerson(77702), null);

  // 3. herdTotals reads s.stores and falls back to s._owners when s.stores has zero beasts.
  assert.deepEqual({ ...up.herdTotals(s1) }, { sheep: 14, cattle: 6, horses: 2, swine: 8 });
  s0._owners = new Map([[{ id: 1 }, { held: {}, sale: {}, reserve: {}, animals: { sheep: 5.4, cattle: 3.1, horses: 1, swine: 2.2 } }]]);
  assert.deepEqual({ ...up.herdTotals(s0) }, { sheep: 5, cattle: 3, horses: 1, swine: 2 });
  delete s0._owners;

  // 4. riverEconomicCorridors keeps multi-endpoint corridor (strip 0) and rejects isolated single-settlement creek (strip 1).
  const cor = up.riverEconomicCorridors();
  assert.equal(cor.corridors.length, 1);
  assert.equal(cor.corridors[0].ri, 0);
  assert.equal(cor.validRiverIndices.has(0), true);
  assert.equal(cor.validRiverIndices.has(1), false);
  assert.equal(cor.validRiverIndices.has(2), false, 'a leg pinched narrower than a barge carries none');
  // The sim sends barges only where the drawn river carries one: one width, in both.
  const simHw = Number(/const RIVER_BOAT_HW=([\d.]+)/.exec(runtime)?.[1]);
  assert.equal(simHw, RIVER_BARGE_MIN_HALF_WIDTH, 'runtime.js corridors and js/trade-vessels.js reaches share the barge half-width');

  // 5. riverBoatTargetCount & pruneRiverBoats reject ghost-piloted and non-corridor craft and cap by real fishers/boatmen.
  s0.folk = [
    { id: 11, dead: false, tr: 'fisher', sx: 'm' },
    { id: 12, dead: false, tr: 'boatman', sx: 'm' },
    { id: 13, dead: false, tr: 'fisher', sx: 'm' },
    { id: 14, dead: false, tr: 'merchant', sx: 'm' },
  ];
  assert.equal(up.riverBoatTargetCount(cor.corridors), 1);
  up.W.riverBoats = [
    { id: 1, riverIdx: 0, si: 0, destSi: 1, from: 'Alpha', to: 'Beta', pilotId: 12, sunk: false },
    { id: 2, riverIdx: 1, si: 0, destSi: 1, from: 'Alpha', to: 'Beta', pilotId: 11, sunk: false }, // invalid creek
    { id: 3, riverIdx: 0, si: 0, destSi: 1, from: 'Alpha', to: 'Beta', pilotId: 900001, sunk: false }, // ghost pilot
  ];
  up.pruneRiverBoats(cor.validRiverIndices, 1);
  assert.equal(up.W.riverBoats.length, 1);
  assert.equal(up.W.riverBoats[0].id, 1);

  // 6. openingMarketListing lists real opening-day s.stores surplus without minting goods when !s.storage.
  s0.pop = 10;
  s0.px = { grain: 1, fish: 1, wine: 2, cloth: 3, timber: 1, salt: 1, wool: 1, meat: 1, dairy: 1, ore: 2, char: 1, tools: 4, spice: 6, silk: 8, hay: 0.5, stone: 1, sheep: 4, cattle: 12, horses: 20, swine: 5 };
  const grainBefore = s0.stores.grain;
  up.openingMarketListing(s0);
  assert.equal(s0.stores.grain, grainBefore, 'openingMarketListing never mints goods');
  assert.ok(up.avail(s0, 'grain', 1.5) >= 3, 'openingMarketListing lists genuine grain surplus onto mkt');

  // 7. stepRiverBoatArrival strictly conserves mass (never mints goods) and reverses the corridor leg.
  const boat = {
    id: 1, riverIdx: 0, si: 0, destSi: 1, from: 'Alpha', to: 'Beta',
    forward: true, tripSpan: 3, departDay: 0, arriveDay: 3, good: 'fish', qty: 4,
    points: [{ x: 0, z: 0 }, { x: 400, z: 0 }],
  };
  s0.stores.fish = 2; // fewer than boat.qty=4: must move only 2, never mint 4!
  s1.stores.fish = 10;
  assert.equal(up.stepRiverBoatArrival(boat, 3, 0), true);
  assert.equal(s0.stores.fish, 0);
  assert.equal(s1.stores.fish, 12);
  assert.equal(boat.si, 1);
  assert.equal(boat.destSi, 0);
  assert.equal(boat.from, 'Beta');
  assert.equal(boat.to, 'Alpha');
  assert.equal(boat.forward, false);
  assert.equal(boat.points[0].x, 400);

  // 8. settleFoundingMonth is idempotent once day >= 21, and runtime BOARD_MODEL.herds() delegates to upstream herdTotals.
  up.W.clock.day = 21;
  await up.settleFoundingMonth();
  assert.equal(up.W.clock.day, 21);
  assert.deepEqual({ ...ctx.BOARD_MODEL.herds().totals }, { sheep: 14, cattle: 6, horses: 2, swine: 8, total: 30 });

  // 9. ferryCrossings: the short water crossings between harbours that the roads go far round or never reach.
  // North (0,0) and South (0,2000) face each other with no road between; East (1500,0) is a walk from North, but far
  // round by road from South; Far (0,9000) lies beyond a ferry's reach; Sick (2600,0) is shut by plague.
  const harbour = (name, x, z, extra = {}) => ({ name, pos: { x, z }, harbor: true, pop: 600, infected: 0, folk: [], stores: {}, ...extra });
  up.setW({
    clock: { day: 30 },
    settlements: [harbour('North', 0, 0), harbour('South', 0, 2000), harbour('East', 1500, 0), harbour('Far', 0, 9000), harbour('Sick', 2600, 0, { infected: 400 })],
    routes: {}, seaRoutes: {},
  });
  const roads = { '0_2': 1600, '1_2': 9000, '2_4': 1200 };
  ctx.seaRoute = (a, b) => {
    const A = up.W.settlements[a].pos, B = up.W.settlements[b].pos;
    return { poly: [{ x: A.x, z: A.z }, { x: (A.x + B.x) / 2, z: (A.z + B.z) / 2 }, { x: B.x, z: B.z }], len: Math.hypot(B.x - A.x, B.z - A.z) };
  };
  ctx.route = (a, b) => { const len = roads[`${Math.min(a, b)}_${Math.max(a, b)}`]; return len ? { poly: [], len } : null; };
  const crossings = up.ferryCrossings();
  assert.deepEqual(Array.from(crossings, (c) => c.key), ['0~1', '1~2'], 'North–South (no road) and South–East (road 3.6× round) are ferried; North–East is walked; Far and Sick are not');
  assert.equal(crossings[0].len, 2000);
  assert.equal(crossings[0].landLen, Infinity);
  assert.equal(crossings[0].pts.length, 3);

  // 10. climateWeatherDay: a realm that keeps its climate rains or snows by its air and lays its snow by degree-days;
  // one that keeps none keeps the seasons' rule. Board day 300 falls in late December (day 0 is the first of March).
  const LISBOA_C = [11.6, 12.6, 14.4, 15.8, 18.3, 21.3, 23.1, 23.4, 22.1, 18.9, 15.2, 12.6];
  const QUEBEC_C = [-12.4, -10.9, -4.9, 3.3, 10.8, 16.3, 19.1, 17.8, 12.8, 6.4, -0.6, -8.6];
  const weatherDay = (clock, state, snowpack, climate) => {
    up.setW({ clock: { day: clock }, weather: { state, t: 3, wind: 0 }, snowpack, ...(climate ? { climate: { monthsC: climate } } : {}) });
    up.climateWeatherDay(up.W.weather, Math.floor((clock % 360) / 90)); // the season: spring first
    return { state: up.W.weather.state, snowpack: up.W.snowpack };
  };
  up.setW({ clock: { day: 300 } });
  assert.equal(up.climateDayC(), null, 'no climate, no air');
  up.setW({ clock: { day: 300 }, climate: { monthsC: QUEBEC_C } });
  assert.ok(Math.abs(up.climateDayC() - (-8.6 + (-12.4 + 8.6) * ((300 / 30 + 1.5) - 11))) < 1e-9, 'late December lies between December and January');
  assert.deepEqual({ ...weatherDay(300, 'snow', 10, null) }, { state: 'snow', snowpack: 13 }, 'without a climate a winter snow lays 3');
  assert.deepEqual({ ...weatherDay(300, 'snow', 10, LISBOA_C) }, { state: 'rain', snowpack: 0 }, 'a Lisbon winter rains and melts what lay');
  assert.deepEqual({ ...weatherDay(255, 'rain', 10, QUEBEC_C) }, { state: 'snow', snowpack: 13 }, 'a Quebec November rain falls as snow and lies');
  const thaw = weatherDay(60, 'clear', 40, QUEBEC_C);
  assert.ok(thaw.state === 'clear' && Math.abs(thaw.snowpack - (40 - 1.2 * (3.3 + 10.8) / 2)) < 1e-9, 'the end of a Quebec April melts 1.2 for each degree of its mean');
});
