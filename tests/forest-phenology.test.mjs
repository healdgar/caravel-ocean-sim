// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// When a deciduous tree is in leaf (js/forest-phenology.js): its calendar moved by the climate it grows in, a warm
// winter keeping leaves only where no month is cold, the south half a year round, and the season table the forest's
// stand pass reads.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FOREST_PHENOLOGY, FOREST_SEASON_ROWS, FOREST_SEASON_TYPES, forestLeafCalendar, forestLitterCalendar, forestSeasonTable,
  forestYearPhase,
} from '../js/forest-phenology.js';

// Monthly mean air, °C: Lisbon as NASA POWER has it (a sea-tempered cell), Québec, a Caribbean island, and Lisbon's
// mirror south of the line.
const LISBON = { latitude: 38.71, monthlyTempC: [12.9, 12.8, 13.8, 15, 16.9, 18.9, 19.9, 20.5, 20, 18.6, 15.5, 13.5] };
const QUEBEC = { latitude: 46.81, monthlyTempC: [-13.9, -12.3, -7.1, 1.4, 9.8, 15.2, 18.1, 17.2, 13.1, 5.8, -1.5, -9.3] };
const SABA = { latitude: 17.63, monthlyTempC: [25.4, 25.2, 25.4, 25.9, 26.7, 27.5, 27.7, 28, 28, 27.7, 27, 26] };
const SOUTH = { latitude: -38.71, monthlyTempC: [...LISBON.monthlyTempC.slice(6), ...LISBON.monthlyTempC.slice(0, 6)] };

test('every deciduous kind has four ordered dates, a floor and two autumn colours; an evergreen none', () => {
  for (const [species, kind] of Object.entries(FOREST_PHENOLOGY)) {
    const [a, b, c, d] = kind.days;
    assert.ok(a < b && b < c && c < d && d < 365, species);
    assert.ok(kind.floor >= 0 && kind.floor < 1, species);
    assert.equal(kind.autumn.length, 2, species);
  }
  for (const species of ['fir', 'palm', 'royal_palm', 'mangrove']) assert.equal(forestLeafCalendar(species, LISBON), null, species);
});

test('a tree leafs earlier and keeps its leaves later where it is warmer, and a mild coast still strips it bare', () => {
  for (const species of ['oak', 'maple', 'birch', 'chestnut', 'elm', 'larch', 'blueberry']) {
    const lisbon = forestLeafCalendar(species, LISBON), quebec = forestLeafCalendar(species, QUEBEC);
    assert.ok(lisbon.budburst < quebec.budburst - 30, `${species} breaks bud a month and more sooner in Lisbon`);
    assert.ok(lisbon.leafFall > quebec.leafFall + 15, `${species} holds its leaves longer in Lisbon`);
    assert.ok(lisbon.leafFall >= lisbon.leafFull + 40, `${species} keeps its leaves a month and more`);
    // Lisbon's coldest month is 12.8 °C: its oaks and chestnuts stand bare in January all the same.
    assert.equal(lisbon.floor, 0, `${species} drops all its leaves in Lisbon`);
    assert.equal(quebec.floor, 0, `${species} drops all its leaves in Québec`);
  }
  // Where no month is cold a temperate kind is evergreen.
  assert.equal(forestLeafCalendar('oak', SABA).floor, 1);
  // A tropical kind keeps its own dates and floor wherever it grows.
  const ceiba = forestLeafCalendar('ceiba', SABA);
  assert.deepEqual([ceiba.budburst, ceiba.leafFull, ceiba.floor], [...FOREST_PHENOLOGY.ceiba.days.slice(0, 2), FOREST_PHENOLOGY.ceiba.floor]);
});

test('the season table gives each deciduous kind its clock and dates, and an evergreen or a warm-winter kind a zero row', () => {
  const kinds = ['oak', 'fir', 'maple'];
  const row = (table, i, r) => [...table.subarray((i * FOREST_SEASON_ROWS + r) * 4, (i * FOREST_SEASON_ROWS + r) * 4 + 4)];
  const table = forestSeasonTable(kinds, LISBON);
  assert.equal(table.length, FOREST_SEASON_TYPES * FOREST_SEASON_ROWS * 4);
  const oak = forestLeafCalendar('oak', LISBON);
  const [mid, budburst, spring, fall] = row(table, 0, 0);
  // Its clock starts half-way between bare and the next budburst, so the year's turn falls nowhere in its leaves.
  assert.ok(Math.abs(mid * 365 - ((oak.leafBare + oak.budburst + 365) / 2) % 365) < 1e-3 * 365);
  assert.ok(budburst > 0 && fall > budburst + spring && fall + row(table, 0, 1)[3] < 1);
  assert.ok(Math.abs(spring * 365 - (oak.leafFull - oak.budburst)) < 1e-3);
  assert.deepEqual(row(table, 1, 0), [0, 0, 0, 0], 'a fir is always in leaf');
  assert.equal(row(table, 0, 2)[3], 0, 'no winter floor in Lisbon');
  assert.ok(row(table, 2, 0)[2] > 0, 'a maple has its own row');
  assert.ok(forestSeasonTable(kinds, SABA).every((v) => v === 0), 'Saba\'s winter strips nothing');
});

test('south of the line the year is half round, and the litter keeps the same dates', () => {
  const north = forestLeafCalendar('oak', LISBON), south = forestLeafCalendar('oak', SOUTH);
  // The dates are the north's; the table moves them half a year, so the south's clock reads the same at a date half a
  // year on.
  assert.ok(Math.abs(north.budburst - south.budburst) < 3 && Math.abs(north.leafFall - south.leafFall) < 3);
  const n = forestSeasonTable(['oak'], LISBON), s = forestSeasonTable(['oak'], SOUTH);
  assert.ok(Math.abs(((s[0] - n[0] - 182 / 365) % 1 + 1.5) % 1 - 0.5) < 0.01);
  const litter = forestLitterCalendar({ oak: 1, maple: 2, fir: 3 }, LISBON);
  assert.deepEqual(litter.get(1), { fall: north.leafFall, bare: north.leafBare, floor: 0 });
  assert.ok(litter.has(2) && !litter.has(3));
});

test('the year phase is the share of the year a date stands at', () => {
  assert.equal(forestYearPhase(Date.UTC(1550, 0, 1)), 0);
  assert.ok(Math.abs(forestYearPhase(Date.UTC(1550, 6, 2, 12)) - 0.5) < 0.01);
  assert.equal(forestYearPhase(NaN), 0.5);
});
