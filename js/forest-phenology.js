// Copyright (c) 2026 Six Cailloux, LLC. MIT.
// When a deciduous tree is in leaf: its buds break in the spring and its leaves come out over a few weeks, they turn
// their autumn colour, brown and fall, and it stands bare through the winter. One calendar for every tree of a kind,
// moved by the climate it grows in, read by the forest's stand pass (js/wgsl/forest-continuum.js, from the season
// table below) and by the meadow's litter (js/meadow-crops.js meadowLitterMixes); each leaf's own share of it is the
// wind kind's (js/wgsl/continuum-wind.js continuumLeafSeason), so a leaf, a crown, a card and the litter agree.
//
// The dates are forestmodeler's (gardenplans/phenology.py and plan.py, the four breakpoints of `foliage_fraction`:
// budburst, full leaf, leaf fall, bare), placed there for southern New England, in the shape Harvard Forest's HF003
// leaf-colour and leaf-drop series measure, not fitted per species. A tree grown elsewhere keeps their shape and moves
// with its climate's warmth against that reference: its spring earlier by FOREST_SPRING_DAYS_PER_C for each degree
// its late winter and spring are warmer, its autumn later by FOREST_AUTUMN_DAYS_PER_C for each degree its late summer
// is warmer; south of the line half a year round. Where no month is cold (a coldest month past 15 °C, a subtropical
// winter; Lisbon's sea-tempered 13 °C still strips its oaks) a temperate kind keeps more of its leaves the year round,
// evergreen where none is colder than 23 °C.
import { climateDayTempC } from './weather-state.js';

const FOREST_PHENOLOGY_DAY = 86400000;
const FOREST_PHENOLOGY_YEAR = 365.2425;
// forestmodeler's own: day of the year of budburst, full leaf, leaf fall and bare; the share of the crown it keeps
// through the winter; its autumn colour (linear albedo of a turned leaf, a range a tree is somewhere in), from its plan's
// description (oak red and russet, chestnut plain yellow, maple scarlet, elm bright yellow, birch yellow, blueberry
// vivid red, larch gold, ceiba yellowing in the dry season). An evergreen has no entry.
export const FOREST_PHENOLOGY = Object.freeze({
  oak: { days: [130, 150, 275, 310], floor: 0, autumn: [[0.20, 0.075, 0.025], [0.15, 0.072, 0.032]] },
  chestnut: { days: [130, 150, 275, 310], floor: 0, autumn: [[0.40, 0.30, 0.06], [0.30, 0.19, 0.05]] },
  birch: { days: [130, 150, 275, 310], floor: 0, autumn: [[0.47, 0.37, 0.06], [0.42, 0.27, 0.05]] },
  blueberry: { days: [130, 150, 275, 310], floor: 0, autumn: [[0.33, 0.035, 0.03], [0.24, 0.03, 0.04]] },
  maple: { days: [118, 138, 262, 292], floor: 0, autumn: [[0.38, 0.045, 0.025], [0.45, 0.16, 0.03]] },
  elm: { days: [118, 142, 270, 296], floor: 0, autumn: [[0.45, 0.36, 0.06], [0.38, 0.27, 0.05]] },
  larch: { days: [120, 140, 285, 315], floor: 0, autumn: [[0.44, 0.30, 0.06], [0.40, 0.22, 0.05]] },
  ceiba: { days: [95, 118, 310, 340], floor: 0.25, autumn: [[0.32, 0.27, 0.07], [0.26, 0.19, 0.06]], tropical: true },
});
// The reference the dates are placed for: Harvard Forest at Petersham, Massachusetts, its monthly mean air, °C
// (approximate recent normals).
const FOREST_PHENOLOGY_REFERENCE = Object.freeze({ monthlyTempC: [-5.8, -4.3, 0.0, 6.6, 12.8, 17.4, 20.0, 19.2, 15.0, 8.8, 3.2, -2.6], latitude: 42.5 });
// How far a degree warmer moves the spring (earlier) and the autumn (later), days, and how far either may move.
export const FOREST_SPRING_DAYS_PER_C = 4;
export const FOREST_AUTUMN_DAYS_PER_C = 4;
const FOREST_SPRING_SHIFT = [-75, 45], FOREST_AUTUMN_SHIFT = [-40, 60];
// The warmth that moves a date is the mean of the 60 days before it.
const FOREST_PHENOLOGY_WINDOW = 60;
// The coldest month's mean past which a winter no longer strips a temperate tree, °C.
const FOREST_SUBTROPICAL_WINTER_C = 15;
// The most kinds of tree a pack holds (js/forest-scenery.js), and a kind's rows of the season table.
export const FOREST_SEASON_TYPES = 32;
export const FOREST_SEASON_ROWS = 3;

const forestPhenologyClamp = (v, a, b) => Math.max(a, Math.min(b, v));
// A day of the year as a date in a non-leap year, ms.
const forestPhenologyDate = (day) => Date.UTC(1551, 0, 1) + ((day % 365) + 365) % 365 * FOREST_PHENOLOGY_DAY;
// The mean air over the window before `day` (of the climate's own calendar), °C.
function forestPhenologyWarmth(climate, day, latitude) {
  let sum = 0;
  for (let k = 0; k < FOREST_PHENOLOGY_WINDOW; k += 5) sum += climateDayTempC(climate, forestPhenologyDate(day - k), latitude);
  return sum / Math.ceil(FOREST_PHENOLOGY_WINDOW / 5);
}
// Half a year round south of the line.
export const forestHemisphereDays = (latitude) => (latitude < 0 ? 182 : 0);

// A kind's calendar where it grows: its four dates, days of the year as the north has them (forestHemisphereDays moves
// them to the south's own), its winter floor and its autumn range; null for an evergreen.
export function forestLeafCalendar(species, climate, latitude = climate?.latitude ?? 40) {
  const kind = FOREST_PHENOLOGY[species];
  if (!kind) return null;
  const [budburst, leafFull, leafFall, leafBare] = kind.days;
  let spring = 0, autumn = 0, floor = kind.floor;
  if (climate) {
    const south = forestHemisphereDays(latitude), ref = FOREST_PHENOLOGY_REFERENCE;
    if (!kind.tropical) {
      const warmer = (day) => forestPhenologyWarmth(climate, day + south, latitude) - forestPhenologyWarmth(ref, day, ref.latitude);
      spring = forestPhenologyClamp(-FOREST_SPRING_DAYS_PER_C * warmer(budburst), ...FOREST_SPRING_SHIFT);
      autumn = forestPhenologyClamp(FOREST_AUTUMN_DAYS_PER_C * warmer(leafFall), ...FOREST_AUTUMN_SHIFT);
      // No winter to drop for: the coldest month's warmth past 15 °C keeps the crown in leaf, wholly past 23 °C.
      let coldest = Infinity;
      for (let m = 0; m < 12; m++) coldest = Math.min(coldest, climateDayTempC(climate, forestPhenologyDate(15 + m * 30.4), latitude));
      floor = Math.max(floor, forestPhenologyClamp((coldest - FOREST_SUBTROPICAL_WINTER_C) / 8, 0, 1));
    }
  }
  const b = budburst + spring, f = leafFull + spring;
  // However warm the autumn, the leaves stay out a month and more after they are full.
  const s = Math.max(leafFall + autumn, f + 40), e = s + (leafBare - leafFall);
  return { budburst: b, leafFull: f, leafFall: s, leafBare: e, floor, autumn: kind.autumn };
}

// The fraction of the year a date stands at, 0 on 1 January (the forest's frame, js/forest-scenery.js setSeason).
export function forestYearPhase(dateMs) {
  if (!Number.isFinite(dateMs)) return 0.5;
  const year = new Date(dateMs).getUTCFullYear();
  const t = (dateMs - Date.UTC(year, 0, 1)) / (FOREST_PHENOLOGY_DAY * FOREST_PHENOLOGY_YEAR);
  return t - Math.floor(t);
}

// The season table of a pack's kinds, FOREST_SEASON_ROWS vec4 a kind (js/wgsl/forest-continuum.js ForestStand.seasons):
// its clock's start (mid-winter, half-way from bare to budburst, as a fraction of the year) and its dates from it
// (budburst, budburst to full, leaf fall); its turned colours and its leaf fall to bare; its winter floor. An
// evergreen's row is all zero, which the stand pass reads as always in leaf.
export function forestSeasonTable(speciesList, climate, latitude = climate?.latitude ?? 40) {
  const table = new Float32Array(FOREST_SEASON_TYPES * FOREST_SEASON_ROWS * 4);
  speciesList.slice(0, FOREST_SEASON_TYPES).forEach((species, i) => {
    const c = forestLeafCalendar(species, climate, latitude);
    if (!c || c.floor >= 1) return;
    const south = forestHemisphereDays(latitude), year = 365;
    const mid = (c.leafBare + (c.budburst + year)) / 2 + south;
    const from = (day) => ((day + south - mid) % year + year) % year / year;
    const at = i * FOREST_SEASON_ROWS * 4;
    table.set([(((mid % year) + year) % year) / year, from(c.budburst), (c.leafFull - c.budburst) / year, from(c.leafFall)], at);
    table.set([...c.autumn[0], (c.leafBare - c.leafFall) / year], at + 4);
    table.set([...c.autumn[1], c.floor], at + 8);
  });
  return table;
}

// The litter's calendar (js/meadow-crops.js MEADOW_LITTER slots): when each deciduous kind's leaves start to fall and
// are all down, days of the year as the north has them; the meadow's own day moves the south's (meadowGrowthDay).
export function forestLitterCalendar(slots, climate, latitude = climate?.latitude ?? 40) {
  const out = new Map();
  for (const [species, slot] of Object.entries(slots)) {
    if (out.has(slot)) continue;
    const c = forestLeafCalendar(species, climate, latitude);
    if (c) out.set(slot, { fall: c.leafFall, bare: c.leafBare, floor: c.floor });
  }
  return out;
}
