// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Everything Castle and Commons' model builds besides a house, a church and a castle, written in Cairn: its mills by
// wind and water, granaries, barns, outbuildings, dovecotes, toll houses, hovels, winepresses, tanneries and dye
// works, the stone halls of chapter, refectory, hospital, bath and guild, cloisters, courtyard houses, wharves and
// quarries; what is left of a building burnt or thrown down; and the slighter works of its country: field fences of
// rail and of dry stone, the bridges its tracks cross water by, graves, memorial cairns, the tents and standards of
// camps and hosts, and the scaffold of a work in hand. Each is a type like any house (js/old-world-buildings.js):
// x along the street, z back from it, the street front at -z, the floor at y = 0. What is 'stucco' in a type takes
// the instance's wash or paint (js/wgsl/terrain.js). The builder lays a plinth of its own under any type that names
// none, so each names what it stands on.
//
// Nothing is stretched to its plot (AGENTS.md rule 1). A work that the model builds at many lengths is written at
// each of them, in whole bays of a fixed real width (a granary's staddles, a longhouse's bays, a fence's panels, a
// bridge's arches, a palisade's stakes): each entry of CITY_WORKS is a family of such variants, and the plan stands
// the one nearest its plot (js/old-world-buildings.js cityVariant). Doors, steps and stairs are one size in all.
import { NATIVE_SLIGHT_WORKS, NATIVE_WORKS } from './native-works.js';

const WORKS_FOOT_M = 6.5;
const worksSpec = (name, width, length, height, materialKind, primitives, foundationDepth = WORKS_FOOT_M) => ({ schemaVersion: '0.4', name, width, length, height, foundationDepth, materialKind, roofPitch: 2, waterfront: false, primitives });
const worksBox = (name, from, to, material, more = {}) => ({ primitive: 'box', name, from, to, material, ...more });
const worksFoot = (hw, hd, material = 'ashlar', top = 0) => ({ primitive: 'box', partGroup: 'foundation_plinth', from: [-hw, -WORKS_FOOT_M, -hd], to: [hw, top, hd], material });
const worksDoor = (offset, width = 1.1, height = 2.1) => ({ offset, width, height, door: true });
const worksWindow = (offset, width = 0.8, height = 1, sill = 1.1) => ({ offset, width, height, sill });
// Four walls round a plot, each with its openings: front (to the street), right, back and left. `at` moves the plot.
function worksWalls(name, hw, hd, y, height, th, material, openings = {}, at = [0, 0]) {
  const [cx, cz] = at, lines = [['front', -hw, -hd + th / 2, hw, -hd + th / 2], ['right', hw - th / 2, -hd, hw - th / 2, hd], ['back', hw, hd - th / 2, -hw, hd - th / 2], ['left', -hw + th / 2, hd, -hw + th / 2, -hd]];
  return lines.filter(([side]) => openings[side] !== null).map(([side, ax, az, bx, bz]) => (
    { primitive: 'wall', name: `${name}_${side}`, from: [cx + ax, y, cz + az], to: [cx + bx, y, cz + bz], height, thickness: th, material, openings: openings[side] ?? [] }));
}
// A roof over a plot: its ridge along the street ('x') or running back from it ('z').
function worksRoof(name, hw, hd, y, rise, ridge, material = 'roof_tile', wallMaterial = 'stucco', style = 'gable', overhang = 0.35, at = [0, 0]) {
  const [cx, cz] = at, roof = { primitive: 'roof', height: rise, style, overhang, material, wallMaterial };
  return ridge === 'z' ? { ...roof, name, from: [cx - hw, y, cz - hd], to: [cx + hw, y, cz + hd] }
    : { primitive: 'group', name, position: [cx, 0, cz], rotation: [0, 90, 0], children: [{ ...roof, from: [-hd, y, -hw], to: [hd, y, hw] }] };
}
const worksPost = (name, x, z, y0, y1, half = 0.09, material = 'oak') => worksBox(name, [x - half, y0, z - half], [x + half, y1, z + half], material);
const worksEvenly = (count, from, to) => Array.from({ length: count }, (_, k) => from + (to - from) * (count === 1 ? 0.5 : k / (count - 1)));

/* ---- mills ---- */
const WORKS_WINDMILL = worksSpec('Moinho de vento (tower windmill, four sails of cloth)', 6, 6, 8, 12, [
  { primitive: 'cylinder', partGroup: 'foundation_plinth', name: 'mill_footing', base: [0, -WORKS_FOOT_M, 0], height: WORKS_FOOT_M, radius: 2.98, segments: 12, material: 'ashlar' },
  { primitive: 'cylinder', name: 'mill_tower', base: [0, 0, 0], height: 6.2, radius: 2.9, radiusTop: 2.35, segments: 12, material: 'stucco' },
  worksBox('mill_door', [-0.5, 0, -2.99], [0.5, 2, -2.6], 'recess'),
  worksBox('mill_window', [-0.3, 3.7, -2.72], [0.3, 4.4, -2.2], 'recess'),
  { primitive: 'cone', name: 'mill_cap', base: [0, 6.2, 0], height: 1.8, radius: 2.7, radiusTop: 0.08, segments: 12, material: 'timber' },
  worksBox('mill_windshaft', [-0.12, 6.0, -2.98], [0.12, 6.24, -1.4], 'oak'),
  ...[0, 1, 2, 3].map((k) => ({ primitive: 'group', name: 'mill_sails', position: [0, 6.12, -2.9], rotation: [0, 0, 45 + 90 * k], children: [
    worksBox('sail_spar', [-0.06, 0, -0.06], [0.06, 4.2, 0.06], 'oak'),
    worksBox('sail_cloth', [0.06, 0.8, -0.03], [1.12, 4.0, 0.03], 'stucco'),
  ] })),
]);
// A wheel's half-breadth, how far its paddles reach, and how far out from the wall and above the floor its axle is.
export const WORKS_WHEEL = Object.freeze({ half: 0.5, reach: 2.45, out: 0.85, axle: 1.3 });
const WORKS_WATERMILL = (() => {
  const hw = 4.5, hd = 4.5, low = 2.8, eaves = 5.6, W = WORKS_WHEEL, wx = hw + W.out;
  return worksSpec('Azenha (watermill, its wheel under a launder)', 9, 9, eaves, 11, [
    worksFoot(hw, hd),
    ...worksWalls('mill_ground', hw, hd, 0, low, 0.6, 'ashlar', { front: [worksDoor(4.5, 1.3, 2.2), worksWindow(1.8, 0.7, 0.8, 1.3)], back: [worksWindow(4.5, 0.7, 0.8, 1.3)], left: [worksWindow(4.5, 0.7, 0.8, 1.3)] }),
    ...worksWalls('mill_loft', hw, hd, low, eaves - low, 0.45, 'stucco', { front: [worksWindow(2.2), worksWindow(6.8)], back: [worksWindow(4.5)], right: [worksWindow(2)], left: [worksWindow(4.5)] }),
    worksRoof('mill_roof', hw, hd, eaves, 2.2, 'x'),
    // The wheel, on its side of the mill: two shrouds, eight paddles standing out beyond them, the axle through the wall.
    // A cylinder is closed at its top only, so each shroud is turned to show its face: the outer one outward, the
    // inner one to the wall.
    { primitive: 'group', name: 'mill_wheel', position: [wx, W.axle, 0.5], rotation: [0, 0, -90], children: [
      { primitive: 'cylinder', name: 'wheel_shroud', base: [0, W.half - 0.2, 0], height: 0.2, radius: 1.95, segments: 12, material: 'dark_wood' },
      { primitive: 'cylinder', name: 'wheel_axle', base: [0, -W.half - 0.65, 0], height: 2 * W.half + 1.15, radius: 0.24, segments: 6, material: 'oak' },
      ...Array.from({ length: 4 }, (_, k) => ({ primitive: 'group', name: 'wheel_spokes', rotation: [0, 45 * k, 0], children: [worksBox('wheel_spoke', [-1.95, -W.half + 0.08, -0.06], [1.95, W.half - 0.08, 0.06], 'oak')] })),
      ...Array.from({ length: 8 }, (_, k) => ({ primitive: 'group', name: 'wheel_paddles', rotation: [0, 45 * k, 0], children: [worksBox('wheel_paddle', [1.2, -W.half + 0.08, -0.04], [W.reach, W.half - 0.08, 0.04], 'wood')] })),
    ] },
    { primitive: 'group', name: 'mill_wheel', position: [wx, W.axle, 0.5], rotation: [0, 0, 90], children: [
      { primitive: 'cylinder', name: 'wheel_shroud', base: [0, W.half - 0.2, 0], height: 0.2, radius: 1.95, segments: 12, material: 'dark_wood' },
    ] },
    // The launder that brings the water over it, on trestles from behind the mill.
    worksBox('mill_launder', [wx - 0.42, 3.82, 0.2], [wx + 0.42, 3.9, hd + 3.4], 'wood'),
    worksBox('mill_launder', [wx - 0.46, 3.9, 0.2], [wx - 0.4, 4.16, hd + 3.4], 'wood'),
    worksBox('mill_launder', [wx + 0.4, 3.9, 0.2], [wx + 0.46, 4.16, hd + 3.4], 'wood'),
    ...[hd + 0.4, hd + 3.1].flatMap((z) => [worksPost('launder_trestle', wx - 0.5, z, -2.2, 3.82), worksPost('launder_trestle', wx + 0.5, z, -2.2, 3.82)]),
  ]);
})();

/* ---- stores ---- */
// A granary is as many staddle bays to a side as it holds: two or three, each this wide.
const WORKS_STADDLE_BAY_M = 2.2;
const WORKS_GRANARY = [2, 3].map((bays) => {
  const hw = bays * WORKS_STADDLE_BAY_M / 2 + 0.9, hd = hw, floor = 0.95, eaves = 4.6, staddles = worksEvenly(bays + 1, -bays * WORKS_STADDLE_BAY_M / 2, bays * WORKS_STADDLE_BAY_M / 2);
  return worksSpec(`Celeiro (granary raised on staddle stones, ${bays} bays to a side)`, 2 * hw, 2 * hd, eaves, 10, [
    worksFoot(hw - 0.4, hd - 0.4, 'ashlar', 0.25),
    ...staddles.flatMap((x) => staddles.flatMap((z) => [
      { primitive: 'cylinder', name: 'staddle', base: [x, 0.25, z], height: 0.56, radius: 0.3, radiusTop: 0.2, segments: 6, material: 'limestone' },
      worksBox('staddle_cap', [x - 0.42, 0.81, z - 0.42], [x + 0.42, floor, z + 0.42], 'limestone'),
    ])),
    worksBox('granary_floor', [-hw, floor, -hd], [hw, floor + 0.2, hd], 'oak'),
    ...worksWalls('granary', hw, hd, floor + 0.2, eaves - floor - 0.2, 0.25, 'wood', { front: [worksDoor(hw, 1.2, 1.9)], left: [worksWindow(hd, 0.5, 0.5, 2.2)], right: [worksWindow(hd, 0.5, 0.5, 2.2)] }),
    ...[-hw, hw].flatMap((x) => [-hd, hd].map((z) => worksPost('granary_corner', x - Math.sign(x) * 0.1, z - Math.sign(z) * 0.1, floor, eaves, 0.13))),
    { primitive: 'pyramid', name: 'granary_roof', from: [-hw - 0.2, eaves, -hd - 0.2], to: [hw + 0.2, eaves, hd + 0.2], height: 0.29 * 2 * hw, material: 'roof_tile' },
    worksBox('granary_step', [-0.9, 0, -hd - 0.64], [0.9, 0.36, -hd - 0.32], 'limestone'),
    worksBox('granary_step', [-0.9, 0, -hd - 0.32], [0.9, 0.72, -hd + 0.02], 'limestone'),
  ]);
});
const WORKS_SHED = (() => {
  // The size the model gives its sheds.
  const hw = 2.1, hd = 2.4, eaves = 2.3;
  return worksSpec('Telheiro (outbuilding, open to its yard)', 2 * hw, 2 * hd, eaves, 10, [
    worksFoot(hw, hd, 'stone'),
    ...worksWalls('shed', hw, hd, 0, eaves, 0.2, 'wood', { front: null, right: [worksWindow(hd, 0.5, 0.5, 1.3)] }),
    worksPost('shed_post', -hw + 0.1, -hd + 0.1, 0, eaves, 0.1), worksPost('shed_post', hw - 0.1, -hd + 0.1, 0, eaves, 0.1), worksPost('shed_post', 0, -hd + 0.1, 0, eaves, 0.08),
    worksBox('shed_plate', [-hw, eaves - 0.16, -hd], [hw, eaves, -hd + 0.2], 'oak'),
    worksRoof('shed_roof', hw, hd, eaves, 0.95, 'x', 'roof_tile', 'wood', 'gable', 0.3),
  ]);
})();
const WORKS_BARN = (() => {
  const hw = 6, hd = 6, eaves = 4.6, th = 0.6;
  return worksSpec('Celeiro grande (barn or storehouse, great doors to the street)', 12, 12, eaves, 12, [
    worksFoot(hw, hd),
    ...worksWalls('barn', hw, hd, 0, eaves, th, 'stucco', {
      front: [worksDoor(6, 2.8, 3.4), worksWindow(1.8, 0.35, 1.1, 2.3), worksWindow(10.2, 0.35, 1.1, 2.3)],
      back: [worksWindow(3, 0.35, 1.1, 2.3), worksWindow(9, 0.35, 1.1, 2.3)], left: [worksWindow(6, 0.35, 1.1, 2.3)], right: [worksWindow(6, 0.35, 1.1, 2.3)] }),
    worksBox('barn_door_head', [-1.7, 3.4, -hd - 0.08], [1.7, 3.72, -hd + 0.1], 'limestone'),
    worksBox('barn_door_jamb', [-1.72, 0, -hd - 0.06], [-1.4, 3.4, -hd + 0.1], 'limestone'), worksBox('barn_door_jamb', [1.4, 0, -hd - 0.06], [1.72, 3.4, -hd + 0.1], 'limestone'),
    ...[[-hw - 0.03, -hw + 0.4], [hw - 0.4, hw + 0.03]].map(([x0, x1]) => worksBox('barn_quoins', [x0, 0, -hd - 0.05], [x1, eaves, -hd + 0.35], 'limestone')),
    worksRoof('barn_roof', hw, hd, eaves, 3.1, 'x'),
  ]);
})();
const WORKS_DOVECOTE = worksSpec('Pombal (dovecote)', 6, 6, 7, 12, [
  { primitive: 'cylinder', partGroup: 'foundation_plinth', name: 'dovecote_footing', base: [0, -WORKS_FOOT_M, 0], height: WORKS_FOOT_M, radius: 2.6, segments: 12, material: 'ashlar' },
  { primitive: 'cylinder', name: 'dovecote_tower', base: [0, 0, 0], height: 5.4, radius: 2.5, radiusTop: 2.3, segments: 12, material: 'stucco' },
  { primitive: 'cylinder', name: 'dovecote_ledge', base: [0, 3.9, 0], height: 0.14, radius: 2.72, segments: 12, material: 'limestone' },
  worksBox('dovecote_door', [-0.4, 0, -2.56], [0.4, 1.6, -2.2], 'recess'),
  ...[-24, -8, 8, 24].map((deg) => ({ primitive: 'group', name: 'dovecote_holes', rotation: [0, deg, 0], children: [worksBox('dovecote_hole', [-0.12, 4.10, -2.38], [0.12, 4.44, -2.02], 'recess')] })),
  { primitive: 'cone', name: 'dovecote_roof', base: [0, 5.4, 0], height: 1.6, radius: 2.75, radiusTop: 0.5, segments: 12, material: 'roof_tile' },
  { primitive: 'cylinder', name: 'dovecote_lantern', base: [0, 7, 0], height: 0.5, radius: 0.45, segments: 8, material: 'timber' },
  { primitive: 'cone', name: 'dovecote_cap', base: [0, 7.5, 0], height: 0.45, radius: 0.7, radiusTop: 0.08, segments: 8, material: 'roof_tile' },
]);

/* ---- by the road and on the land ---- */
const WORKS_TOLL = (() => {
  const hw = 3, hd = 3, eaves = 3.2;
  return worksSpec('Portagem (toll house, its bar swung back along the wall)', 6, 6, eaves, 11, [
    worksFoot(hw, hd),
    ...worksWalls('toll', hw, hd, 0, eaves, 0.5, 'ashlar', { front: [worksDoor(1.6), worksWindow(4.2, 0.9, 0.9, 1.1)], right: [worksWindow(3, 0.7, 0.9, 1.1)], left: [worksWindow(3, 0.7, 0.9, 1.1)] }),
    worksRoof('toll_roof', hw, hd, eaves, 1.6, 'x', 'roof_tile', 'ashlar'),
    worksPost('toll_bar_pivot', hw - 0.3, -hd - 0.36, -1, 1.25, 0.1),
    worksBox('toll_bar', [-hw - 0.5, 1.0, -hd - 0.43], [hw + 0.3, 1.14, -hd - 0.29], 'stucco'),
    worksBox('toll_bar_weight', [hw + 0.02, 0.86, -hd - 0.52], [hw + 0.34, 1.2, -hd - 0.2], 'stone'),
  ]);
})();
const WORKS_COT = (() => {
  const hw = 2.5, hd = 2.25, eaves = 1.9;
  return worksSpec('Choça (cottar\'s hovel under thatch)', 5, 4.5, eaves, 12, [
    worksFoot(hw, hd, 'stone'),
    ...worksWalls('cot', hw, hd, 0, eaves, 0.3, 'plaster', { front: [worksDoor(1.6, 0.85, 1.7), worksWindow(3.7, 0.5, 0.5, 0.95)], back: [worksWindow(2.5, 0.45, 0.45, 1)] }),
    worksRoof('cot_thatch', hw, hd, eaves, 2.0, 'x', 'thatch', 'plaster', 'gable', 0.5),
    worksBox('cot_smoke_hole', [-0.3, eaves + 1.72, -0.2], [0.3, eaves + 2.06, 0.2], 'timber'),
  ]);
})();
// The house of the model's poorest building as it stands in a village: the model roofs it in thatch, steep and low
// at the eaves. A town of this country roofs even its poor in tile, so these stand only outside one. Its front is in
// the bays of a town house (WORKS_BAY_M), two to four of them, and it is one room deep or a room and a half.
export const WORKS_BAY_M = 2.2;
const WORKS_THATCH_DEPTHS = [6.4, 8];
const WORKS_THATCH_HOUSE = [2, 3, 4].flatMap((bays) => WORKS_THATCH_DEPTHS.map((depth) => {
  const hw = bays * WORKS_BAY_M / 2, hd = depth / 2, eaves = 2.3, rise = 0.45 * depth, door = bays > 2 ? 1 : 0;
  const front = [worksDoor((door + 0.5) * WORKS_BAY_M, 0.95, 1.85), worksWindow((bays - 0.5) * WORKS_BAY_M, 0.6, 0.6, 1.05)];
  return worksSpec(`Casa de colmo (villager's house under thatch, ${bays} bays, ${depth} m deep)`, 2 * hw, depth, eaves, 12, [
    worksFoot(hw, hd, 'stone'),
    ...worksWalls('colmo', hw, hd, 0, eaves, 0.4, 'stucco', { front, back: [worksWindow(hw, 0.5, 0.5, 1.1)], right: [worksWindow(hd, 0.5, 0.5, 1.1)] }),
    worksRoof('colmo_thatch', hw, hd, eaves, rise, 'x', 'thatch', 'stucco', 'gable', 0.55),
    worksBox('colmo_smoke_hole', [-0.35, eaves + rise - 0.42, -0.25], [0.35, eaves + rise + 0.02, 0.25], 'timber'),
  ]);
}));
// A longhouse: the family's end and the byre's under one roof, four to seven bays long.
const WORKS_THATCH_LONGHOUSE = [4, 5, 6, 7].map((bays) => {
  const hw = bays * WORKS_BAY_M / 2, hd = 3.2, eaves = 2.3, rise = 3.0, at = (bay) => (bay + 0.5) * WORKS_BAY_M;
  return worksSpec(`Casal comprido de colmo (longhouse under thatch, its byre at one end, ${bays} bays)`, 2 * hw, 2 * hd, eaves, 12, [
    worksFoot(hw, hd, 'stone'),
    ...worksWalls('casal', hw, hd, 0, eaves, 0.4, 'stucco', { front: [worksDoor(at(1), 0.95, 1.85), worksWindow(at(2), 0.6, 0.6, 1.05), worksDoor(at(bays - 1), 1.5, 1.9)], back: [worksWindow(at(1), 0.5, 0.5, 1.1), worksWindow(at(bays - 2), 0.5, 0.5, 1.1)] }),
    worksRoof('casal_thatch', hw, hd, eaves, rise, 'x', 'thatch', 'stucco', 'gable', 0.55),
    worksBox('casal_smoke_hole', [-hw + at(1) - 0.35, eaves + rise - 0.42, -0.25], [-hw + at(1) + 0.35, eaves + rise + 0.02, 0.25], 'timber'),
  ]);
});
const WORKS_WINEPRESS = (() => {
  const hw = 4.5, hd = 4, eaves = 3.4;
  return worksSpec('Lagar (winepress under its roof, open to the yard)', 9, 8, eaves, 11, [
    worksFoot(hw, hd),
    ...worksWalls('press_house', hw, hd, 0, eaves, 0.55, 'stone', { front: null, back: [worksWindow(2.2, 0.5, 0.7, 1.6), worksWindow(6.8, 0.5, 0.7, 1.6)] }),
    ...[-hw + 0.14, -1.5, 1.5, hw - 0.14].map((x) => worksPost('press_post', x, -hd + 0.14, 0, eaves, 0.14)),
    worksBox('press_plate', [-hw, eaves - 0.24, -hd], [hw, eaves, -hd + 0.28], 'oak'),
    worksRoof('press_roof', hw, hd, eaves, 2.0, 'x', 'roof_tile', 'stone'),
    // The press: a stone trough, the great beam over it between two cheeks, the screw at its free end.
    worksBox('press_trough', [-3.2, 0, -0.6], [-0.4, 0.55, 1.8], 'limestone'), worksBox('press_must', [-3.0, 0.5, -0.4], [-0.6, 0.57, 1.6], 'recess'),
    worksPost('press_cheek', -3.4, 0.6, 0, 2.5, 0.13), worksPost('press_cheek', -0.2, 0.6, 0, 2.5, 0.13),
    worksBox('press_beam', [-3.6, 1.7, 0.42], [3.4, 2.05, 0.78], 'oak'),
    { primitive: 'cylinder', name: 'press_screw', base: [3.0, 0, 0.6], height: 2.4, radius: 0.13, segments: 6, material: 'oak' },
    { primitive: 'cylinder', name: 'press_weight', base: [3.0, 0, 0.6], height: 0.6, radius: 0.5, segments: 8, material: 'limestone' },
    { primitive: 'cylinder', name: 'press_vat', base: [1.2, 0, -1.6], height: 0.95, radius: 0.85, radiusTop: 0.95, segments: 10, material: 'wood' },
  ]);
})();
const WORKS_VATS = (() => {
  const hw = 7, hd = 4, eaves = 3.0, vat = (x, z) => [
    { primitive: 'cylinder', name: 'vat', base: [x, 0, z], height: 0.75, radius: 0.85, radiusTop: 0.95, segments: 10, material: 'wood' },
    { primitive: 'cylinder', name: 'vat_liquor', base: [x, 0.7, z], height: 0.07, radius: 0.84, segments: 10, material: 'recess' }];
  return worksSpec('Oficina de curtidor ou tintureiro (tannery or dye works: vats in the yard, cloths on the frames)', 14, 8, eaves, 10, [
    worksFoot(hw, hd, 'stone'),
    // The shed along the back of the plot, open to its yard.
    ...worksWalls('works_shed', hw, 2, 0, eaves, 0.22, 'wood', { front: null }, [0, 2]),
    ...worksEvenly(5, -hw + 0.12, hw - 0.12).map((x) => worksPost('works_post', x, 0.12, 0, eaves, 0.11)),
    worksBox('works_plate', [-hw, eaves - 0.18, 0], [hw, eaves, 0.24], 'oak'),
    worksRoof('works_roof', hw, 2, eaves, 1.1, 'x', 'roof_tile', 'wood', 'gable', 0.3, [0, 2]),
    ...vat(-5.4, -2.1), ...vat(-3.2, -2.3), ...vat(-4.3, -0.6), ...vat(-1.6, -0.8),
    // The drying frames: a rail on posts, three lengths hung over it.
    ...[-2.9, -1.5].flatMap((z) => [
      worksPost('frame_post', 0.6, z, -0.5, 2.1, 0.06), worksPost('frame_post', 3.5, z, -0.5, 2.1, 0.06), worksPost('frame_post', 6.4, z, -0.5, 2.1, 0.06),
      worksBox('frame_rail', [0.5, 2.04, z - 0.04], [6.5, 2.12, z + 0.04], 'oak'),
      ...[[0.9, 2.5], [2.8, 4.3], [4.6, 6.1]].map(([x0, x1], k) => worksBox('frame_cloth', [x0, 0.55 + 0.12 * k, z - 0.07], [x1, 2.16, z + 0.07], 'stucco')),
    ]),
  ]);
})();

/* ---- of stone: the halls of chapter, refectory, hospital, bath and guild; cloister and courtyard house ---- */
// A stone hall is as long as its bays, each between two buttresses.
const WORKS_HALL_BAY_M = 3.2;
const WORKS_STONE_HALL = [4, 5, 6, 7].map((bays) => {
  const bay = WORKS_HALL_BAY_M, hw = bays * bay / 2, hd = 5, low = 3.1, eaves = 6.4, th = 0.7, door = Math.floor(bays / 2);
  const upper = Array.from({ length: bays }, (_, k) => worksWindow((k + 0.5) * bay, 0.8, 1.9, 0.7));
  return worksSpec(`Casa de pedra (stone hall: chapter house, refectory, hospital, bath, guildhall; ${bays} bays)`, 2 * hw, 2 * hd, eaves, 11, [
    worksFoot(hw, hd),
    ...worksWalls('hall_ground', hw, hd, 0, low, th, 'ashlar', {
      front: Array.from({ length: bays }, (_, k) => k === door ? worksDoor((k + 0.5) * bay, 1.6, 2.5) : worksWindow((k + 0.5) * bay, 0.5, 1.2, 1.1)),
      back: [worksWindow(1.25 * bay, 0.5, 1.2, 1.1), worksWindow((bays - 1.25) * bay, 0.5, 1.2, 1.1)], left: [worksWindow(hd, 0.5, 1.2, 1.1)], right: [worksWindow(hd, 0.5, 1.2, 1.1)] }),
    ...worksWalls('hall_upper', hw, hd, low, eaves - low, th, 'ashlar', { front: upper, back: upper, left: [worksWindow(hd, 1.2, 2.2, 0.6)], right: [worksWindow(hd, 1.2, 2.2, 0.6)] }),
    // A buttress at each bay line of the front and back, stepped once.
    ...Array.from({ length: bays + 1 }, (_, k) => -hw + k * bay).flatMap((x) => [-1, 1].flatMap((side) => {
      const z0 = side < 0 ? -hd - 0.62 : hd, z1 = side < 0 ? -hd : hd + 0.62, x0 = Math.max(-hw, x - 0.3), x1 = Math.min(hw, x + 0.3);
      return [worksBox('hall_buttress', [x0, 0, z0], [x1, low + 0.4, z1], 'limestone'), worksBox('hall_buttress', [x0, low + 0.4, side < 0 ? -hd - 0.34 : hd], [x1, eaves - 0.5, side < 0 ? -hd : hd + 0.34], 'limestone')];
    })),
    worksBox('hall_string_course', [-hw - 0.03, low - 0.08, -hd - 0.06], [hw + 0.03, low + 0.08, -hd + 0.02], 'limestone'),
    worksRoof('hall_roof', hw, hd, eaves, 3.2, 'x', 'roof_tile', 'ashlar'),
  ]);
});
// The cloister's walk is this wide, under a pent roof falling from the outer wall to the arcade.
const WORKS_CLOISTER = (() => {
  const hw = 9.6, hd = 11, wall = 3.5, walk = 3, arcade = 2.5, ix = hw - walk, iz = hd - walk, slope = Math.atan2(wall - 0.3 - arcade, walk) * 180 / Math.PI;
  const run = Math.hypot(walk + 0.3, wall - 0.3 - arcade), parts = [
    worksFoot(hw, hd),
    ...worksWalls('cloister_wall', hw, hd, 0, wall, 0.6, 'ashlar', { front: [worksDoor(hw, 1.6, 2.5)], back: [worksWindow(hw, 0.6, 1.2, 1.4)] }),
    worksBox('cloister_garth', [-ix, -0.3, -iz], [ix, 0.04, iz], 'earth'),
    { primitive: 'cylinder', name: 'cloister_well', base: [0, 0, 0], height: 0.8, radius: 0.85, segments: 10, material: 'ashlar' },
    { primitive: 'cylinder', name: 'cloister_well_mouth', base: [0, 0.74, 0], height: 0.08, radius: 0.6, segments: 10, material: 'recess' },
  ];
  // The arcade about the garth: a low wall, a column to each bay, the beam they carry.
  const columns = (name, ax, az, bx, bz) => {
    const L = Math.hypot(bx - ax, bz - az), n = Math.max(2, Math.round(L / 2.6));
    for (let k = 0; k <= n; k++) parts.push({ primitive: 'cylinder', name: 'cloister_columns', base: [ax + (bx - ax) * k / n, 0.5, az + (bz - az) * k / n], height: arcade - 0.5, radius: 0.15, segments: 6, material: 'limestone' });
    parts.push(worksBox(name + '_sill', [Math.min(ax, bx) - 0.2, 0, Math.min(az, bz) - 0.2], [Math.max(ax, bx) + 0.2, 0.5, Math.max(az, bz) + 0.2], 'limestone'));
    parts.push(worksBox(name + '_beam', [Math.min(ax, bx) - 0.2, arcade, Math.min(az, bz) - 0.2], [Math.max(ax, bx) + 0.2, arcade + 0.22, Math.max(az, bz) + 0.2], 'limestone'));
  };
  columns('arcade_front', -ix, -iz, ix, -iz); columns('arcade_back', -ix, iz, ix, iz); columns('arcade_left', -ix, -iz, -ix, iz); columns('arcade_right', ix, -iz, ix, iz);
  // The pent roofs: each a sheet of tiles hinged on the outer wall and let down to the arcade.
  for (const [name, x, z, turn, half] of [['walk_front', 0, -hd + 0.3, 0, hw], ['walk_right', hw - 0.3, 0, -90, hd], ['walk_back', 0, hd - 0.3, 180, hw], ['walk_left', -hw + 0.3, 0, 90, hd]]) {
    parts.push({ primitive: 'group', name: `${name}_roof`, position: [x, wall - 0.3, z], rotation: [0, turn, 0], children: [
      { primitive: 'group', rotation: [slope, 0, 0], children: [worksBox('walk_tiles', [-half + 0.3, 0, 0], [half - 0.3, 0.1, run], 'roof_tile')] }] });
  }
  return worksSpec('Claustro (cloister: a covered walk about its garth)', 19.2, 22, wall, 11, parts);
})();
const WORKS_COURT = (() => {
  const hw = 8, hd = 8, storey = 3, eaves = 6, range = 4.5, ix = hw - range, iz = hd - range, th = 0.5;
  const row = (length, n, w = 0.85, h = 1.2, sill = 1) => Array.from({ length: n }, (_, k) => worksWindow((k + 0.5) * length / n, w, h, sill));
  const front0 = row(16, 5).map((o, k) => k === 2 ? worksDoor(8, 2.4, 2.8) : o);
  return worksSpec('Casa de pátio (courtyard house: four ranges about a court, a gateway to the street)', 16, 16, eaves, 12, [
    worksFoot(hw, hd),
    ...worksWalls('court_ground', hw, hd, 0, storey, th, 'stucco', { front: front0, back: row(16, 4), left: row(16, 4), right: row(16, 4) }),
    ...worksWalls('court_upper', hw, hd, storey, storey, th, 'stucco', { front: row(16, 5, 0.95, 1.5, 0.75), back: row(16, 4), left: row(16, 4), right: row(16, 4) }),
    // The court's own four walls, a gallery of timber along the back of it.
    worksBox('court_inner_front', [-ix, 0, -iz - 0.4], [ix, eaves, -iz], 'stucco'), worksBox('court_inner_back', [-ix, 0, iz], [ix, eaves, iz + 0.4], 'stucco'),
    worksBox('court_inner_left', [-ix - 0.4, 0, -iz], [-ix, eaves, iz], 'stucco'), worksBox('court_inner_right', [ix, 0, -iz], [ix + 0.4, eaves, iz], 'stucco'),
    worksBox('court_passage', [-1.2, 0, -iz - 0.42], [1.2, 2.8, -iz + 0.02], 'recess'),
    worksBox('court_gallery', [-ix, storey - 0.14, iz - 1.1], [ix, storey, iz], 'oak'), worksBox('court_gallery_rail', [-ix, storey + 0.86, iz - 1.1], [ix, storey + 0.94, iz - 1.02], 'oak'),
    ...worksEvenly(4, -ix + 0.1, ix - 0.1).map((x) => worksPost('court_gallery_post', x, iz - 1.0, 0, eaves, 0.08)),
    worksBox('court_paving', [-ix, -0.3, -iz], [ix, 0.03, iz], 'cobble'),
    worksBox('court_gate_head', [-1.5, 2.8, -hd - 0.08], [1.5, 3.12, -hd + 0.1], 'limestone'),
    worksBox('court_gate_jamb', [-1.52, 0, -hd - 0.06], [-1.2, 2.8, -hd + 0.1], 'limestone'), worksBox('court_gate_jamb', [1.2, 0, -hd - 0.06], [1.52, 2.8, -hd + 0.1], 'limestone'),
    worksRoof('court_roof_front', hw, range / 2, eaves, 1.5, 'x', 'roof_tile', 'stucco', 'gable', 0.3, [0, -hd + range / 2]),
    worksRoof('court_roof_back', hw, range / 2, eaves, 1.5, 'x', 'roof_tile', 'stucco', 'gable', 0.3, [0, hd - range / 2]),
    worksRoof('court_roof_left', range / 2, hd, eaves, 1.5, 'z', 'roof_tile', 'stucco', 'gable', 0.3, [-hw + range / 2, 0]),
    worksRoof('court_roof_right', range / 2, hd, eaves, 1.5, 'z', 'roof_tile', 'stucco', 'gable', 0.3, [hw - range / 2, 0]),
  ]);
})();

/* ---- at the water and in the hill ---- */
const WORKS_WHARF = (() => {
  const hw = 3.5, hd = 15, rows = worksEvenly(7, -hd + 0.6, hd - 0.6);
  return worksSpec('Cais de madeira (timber wharf on its piles)', 7, 30, 1, 10, [
    worksBox('wharf_deck', [-hw, -0.28, -hd - 0.04], [hw, 0, hd + 0.04], 'wood', { partGroup: 'foundation_plinth' }),
    ...rows.flatMap((z) => [-hw + 0.3, 0, hw - 0.3].map((x) => ({ primitive: 'cylinder', name: 'wharf_piles', base: [x, -WORKS_FOOT_M, z], height: WORKS_FOOT_M - 0.28, radius: 0.19, segments: 6, material: 'timber' }))),
    ...rows.filter((_, k) => k % 2 === 0).flatMap((z) => [-hw + 0.3, hw - 0.3].map((x) => ({ primitive: 'cylinder', name: 'wharf_bollards', base: [x, 0, z], height: 0.85, radius: 0.17, segments: 6, material: 'timber' }))),
    worksBox('wharf_kerb', [-hw, 0, -hd - 0.04], [-hw + 0.2, 0.18, hd + 0.04], 'oak'), worksBox('wharf_kerb', [hw - 0.2, 0, -hd - 0.04], [hw, 0.18, hd + 0.04], 'oak'),
    worksBox('wharf_bales', [-1.4, 0, 6.2], [0.2, 0.9, 8.4], 'stucco'), worksBox('wharf_casks', [0.6, 0, 9.2], [2.2, 1.0, 10.4], 'wood'),
  ]);
})();
const WORKS_QUARRY = (() => {
  const hw = 10, hd = 7, legs = 4.8, lean = 13;
  return worksSpec('Pedreira (quarry: the worked face, cut stone, shear-legs)', 20, 14, 3, 11, [
    worksBox('quarry_face', [-hw, -WORKS_FOOT_M, 1.5], [hw, 1.3, hd], 'stone', { partGroup: 'foundation_plinth' }),
    worksBox('quarry_bench', [-hw + 1.5, 1.3, 3.6], [hw - 2.5, 2.5, hd], 'stone'),
    worksBox('quarry_bench', [-hw + 4, 2.5, 5.4], [hw - 6, 3.4, hd], 'dark_stone'),
    worksBox('quarry_floor', [-hw, -WORKS_FOOT_M, -hd], [hw, 0.04, 1.5], 'earth'),
    ...[[-6.5, -3.2, 1.3, 0.7, 0.8], [-4.6, -4.4, 1.1, 0.6, 0.7], [-5.4, -1.2, 1.5, 0.75, 0.8], [2.2, -4.8, 1.2, 0.65, 0.7], [4.4, -3.6, 1.2, 0.65, 0.9], [3.3, -3.9, 1.0, 1.25, 0.7], [7.2, -1.0, 1.4, 0.7, 0.8]]
      .map(([x, z, w, h, d]) => worksBox('quarry_blocks', [x - w / 2, 0, z - d / 2], [x + w / 2, h, z + d / 2], 'limestone')),
    // Shear-legs over the floor: two spars lashed at the head, the block hanging from them, a windlass at the foot.
    ...[-1, 1].map((side) => ({ primitive: 'group', name: 'shear_legs', position: [side * legs * Math.sin(lean * Math.PI / 180), 0, -1.6], rotation: [0, 0, side * lean], children: [worksBox('shear_leg', [-0.08, -0.4, -0.08], [0.08, legs, 0.08], 'timber')] })),
    worksBox('shear_rope', [-0.03, 1.5, -1.63], [0.03, legs * Math.cos(lean * Math.PI / 180), -1.57], 'oak'),
    worksBox('shear_load', [-0.5, 0.85, -2.0], [0.5, 1.5, -1.2], 'limestone'),
    worksBox('shear_windlass', [-1.5, 0.5, -0.2], [1.5, 0.66, -0.04], 'oak'), worksPost('shear_windlass_post', -1.4, -0.12, -0.3, 0.8, 0.07), worksPost('shear_windlass_post', 1.4, -0.12, -0.3, 0.8, 0.07),
  ]);
})();

/* ---- what is left of a building: burnt to its walls, or thrown down ---- */
// A ruin stands on a house's plot, so it is as many bays across and as deep as a house (js/old-world-buildings.js
// CITY_HOUSE_DEPTHS); what is left of each length of its walls is thrown by dice of its own, the same on every machine.
export const WORKS_HOUSE_DEPTHS = Object.freeze([6.6, 9.9, 13.2]);
const WORKS_RUIN = [2, 3, 4].flatMap((bays) => WORKS_HOUSE_DEPTHS.map((depth) => {
  let seed = (0x6e1d + bays * 131 + Math.round(depth * 10) * 17) >>> 0;
  const dice = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const hw = bays * WORKS_BAY_M / 2, hd = depth / 2, th = 0.5, broken = (name, x0, z0, x1, z1) => {
    const run = Math.max(Math.abs(x1 - x0), Math.abs(z1 - z0)), pieces = Math.max(2, Math.round(run / 1.6));
    return Array.from({ length: pieces }, (_, k) => {
      const a = k / pieces, b = (k + 1) / pieces, h = 0.9 + 3.1 * dice();
      return worksBox(name, [x0 + (x1 - x0) * (x1 - x0 > th ? a : 0), 0, z0 + (z1 - z0) * (z1 - z0 > th ? a : 0)], [x1 - x0 > th ? x0 + (x1 - x0) * b : x1, h, z1 - z0 > th ? z0 + (z1 - z0) * b : z1], 'stucco');
    });
  };
  return worksSpec(`Ruína (a house burnt to its walls, ${bays} bays, ${depth} m deep)`, 2 * hw, depth, 4, 12, [
    worksFoot(hw, hd, 'stone'),
    ...broken('ruin_front', -hw, -hd, hw, -hd + th), ...broken('ruin_back', -hw, hd - th, hw, hd),
    ...broken('ruin_left', -hw, -hd + th, -hw + th, hd - th), ...broken('ruin_right', hw - th, -hd + th, hw, hd - th),
    worksBox('ruin_door', [-0.55, 0, -hd - 0.02], [0.55, 2.0, -hd + th + 0.02], 'recess'),
    ...[[-0.55, -0.35, 28], [0.15, 0.2, -22], [0.52, -0.5, 40]].map(([x, z, tilt], k) => ({ primitive: 'group', name: 'ruin_beams', position: [x * hw, 0.0, z * hd], rotation: [0, 35 * k, tilt], children: [worksBox('charred_beam', [-0.1, -0.25, -0.1], [0.1, 3.4, 0.1], 'dark_wood')] })),
    ...[[-0.35, 0.4, 1.2, 0.5], [0.38, 0.55, 0.9, 0.4], [0.05, -0.48, 1.4, 0.6], [-0.65, -0.05, 0.8, 0.45]].map(([x, z, w, h]) => worksBox('ruin_fallen', [x * hw - w / 2, 0, z * hd - w / 2], [x * hw + w / 2, h, z * hd + w / 2], 'stone')),
  ]);
}));
const WORKS_RUBBLE = worksSpec('Entulho (the heap where a building stood)', 8, 8, 1.4, 11, [
  worksFoot(3.6, 3.6, 'stone', 0.2),
  ...[[-1.6, -1.2, 2.4, 0.9], [1.3, -0.8, 2.0, 1.2], [0.2, 1.5, 2.8, 0.8], [-2.2, 1.6, 1.6, 1.1], [2.3, 1.9, 1.5, 0.7], [-0.3, -2.4, 1.8, 0.6]].map(([x, z, r, h], k) => (
    { primitive: 'cone', name: 'rubble_heap', base: [x, 0.2, z], height: h, radius: r / 2 + 0.5, radiusTop: 0.3, segments: 6, material: k % 2 ? 'stone' : 'dark_stone' })),
  ...[[-0.8, 0.4, 62], [1.6, 0.6, -70]].map(([x, z, tilt], k) => ({ primitive: 'group', name: 'rubble_beams', position: [x, 0.5, z], rotation: [0, 50 + 70 * k, tilt], children: [worksBox('charred_beam', [-0.09, -0.6, -0.09], [0.09, 2.6, 0.09], 'dark_wood')] })),
]);

/* ---- the slighter works: a length of fence, a track's bridge, graves, a cairn, a tent, a standard, a scaffold ---- */
// A fence is stood a section at a time, each a whole number of its own bays: a post-and-rail fence's panel between
// two posts, a dry-stone wall's length of two copes. A section of rails owns the post at its start and those within
// it; the post that ends a run is a type of its own.
export const WORKS_FENCE = Object.freeze({ panel: 2.5, panels: [1, 2, 3, 4], course: 1.25, courses: [2, 3, 4, 5, 6, 7, 8] });
const WORKS_FENCE_POST = worksSpec('Moirão de cerca (the post that ends a fence)', 0.3, 0.3, 1.26, 10, [
  worksBox('fence_post_shaft', [-0.10, -1.3, -0.10], [0.10, 1.22, 0.10], 'timber', { partGroup: 'foundation_plinth' }),
  worksBox('fence_post_cap', [-0.12, 1.22, -0.12], [0.12, 1.28, 0.12], 'dark_wood'),
], 1.3);
const WORKS_FENCE_RAIL = WORKS_FENCE.panels.map((panels) => {
  const half = panels * WORKS_FENCE.panel / 2;
  return worksSpec(`Cerca (post-and-rail fence, ${panels} panel${panels > 1 ? 's' : ''})`, 0.3, 2 * half, 1.2, 10, [
    ...Array.from({ length: panels }, (_, k) => -half + k * WORKS_FENCE.panel).flatMap((z, k) => k === 0
      ? [worksBox('fence_post', [-0.09, -1.3, z], [0.09, 1.20, z + 0.15], 'timber', { partGroup: 'foundation_plinth' }), worksBox('fence_post_cap', [-0.105, 1.20, z - 0.015], [0.105, 1.25, z + 0.165], 'dark_wood')]
      : [worksBox('fence_post', [-0.085, -1.3, z - 0.085], [0.085, 1.18, z + 0.085], 'timber')]),
    worksBox('fence_rail', [-0.04, 0.42, -half + 0.02], [0.04, 0.56, half], 'wood'),
    worksBox('fence_rail', [-0.04, 0.90, -half + 0.02], [0.04, 1.04, half], 'wood'),
  ], 1.3);
});
const WORKS_FENCE_STONE = WORKS_FENCE.courses.map((courses) => {
  const half = courses * WORKS_FENCE.course / 2, copes = 2 * courses;
  return worksSpec(`Muro de pedra solta (dry-stone wall, ${2 * half} m)`, 0.7, 2 * half, 1.15, 11, [
    worksBox('drystone_base', [-0.35, -1.3, -half], [0.35, 0.46, half], 'stone', { partGroup: 'foundation_plinth' }),
    worksBox('drystone_upper', [-0.30, 0.46, -half], [0.30, 1.00, half], 'stone'),
    ...Array.from({ length: copes }, (_, k) => -half + (k + 0.5) * half * 2 / copes).map((z, k) => worksBox('drystone_cope', [-0.31, 1.00, z - 0.3], [0.31, 1.11 + 0.04 * (k % 2), z + 0.3], 'dark_stone')),
  ], 1.3);
});
// A timber bridge stands on bents of piles this far apart, as many as its crossing needs, a ramp at each end; a stone
// bridge is a row of arches, each of one of three spans, as wide as a track's or a road's. Its deck is the floor.
export const WORKS_BRIDGE = Object.freeze({ bent: 2.8, bents: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], ends: 3.4, arches: [7, 9, 11], widths: [4.2, 6], rampDrops: [0.9, 1.5, 2.2, 3.0] });
const WORKS_FOOTBRIDGE = WORKS_BRIDGE.bents.map((bents) => {
  const deck = (bents - 1) * WORKS_BRIDGE.bent / 2 + 0.6, half = deck + 1.1, rails = Math.max(2, Math.round(2 * half / 2.15) + 1);
  const at = Array.from({ length: bents }, (_, k) => -(bents - 1) * WORKS_BRIDGE.bent / 2 + k * WORKS_BRIDGE.bent);
  return worksSpec(`Pontão (timber bridge of a track, ${bents} bents)`, 3.2, 2 * half, 6.2, 10, [
    worksBox('bridge_deck', [-1.5, -0.26, -deck], [1.5, 0.06, deck], 'wood'),
    worksBox('bridge_ramp_n', [-1.5, -0.35, -half], [1.5, -0.02, -deck + 0.05], 'wood'),
    worksBox('bridge_ramp_s', [-1.5, -0.35, deck - 0.05], [1.5, -0.02, half], 'wood'),
    worksBox('bridge_beam', [-1.32, -0.56, -half + 0.05], [-0.98, -0.24, half - 0.05], 'oak'),
    worksBox('bridge_beam', [0.98, -0.56, -half + 0.05], [1.32, -0.24, half - 0.05], 'oak'),
    ...at.flatMap((z) => [-1.15, 1.15].flatMap((x) => [
      { primitive: 'cylinder', name: 'bridge_footing', base: [x, -5.8, z], height: 3.6, radius: 0.19, segments: 6, material: 'timber', partGroup: 'foundation_plinth' },
      { primitive: 'cylinder', name: 'bridge_piles', base: [x, -2.2, z], height: 1.7, radius: 0.18, segments: 6, material: 'timber' },
    ])),
    ...at.map((z) => worksBox('bridge_bent_cap', [-1.45, -0.78, z - 0.16], [1.45, -0.52, z + 0.16], 'oak')),
    ...[-1.42, 1.42].flatMap((x) => [...worksEvenly(rails, -half + 0.2, half - 0.2).map((z) => worksPost('bridge_rail_post', x, z, 0, 1.02, 0.07)), worksBox('bridge_rail', [x - 0.05, 0.94, -half + 0.05], [x + 0.05, 1.04, half - 0.05], 'oak')]),
  ], 5.2);
});
// Physical timber approach ramp descending from an elevated footbridge end (z = -run/2, y = 0) down to the riverbank
// road (z = +run/2, y = -drop), with sloped deck/stringers/rails, vertical rail posts, and grounded timber bents.
const WORKS_FOOTBRIDGE_RAMP = WORKS_BRIDGE.rampDrops.map((drop) => {
  const run = +(drop * 4.4 + 1.0).toFixed(2), half = run / 2;
  const pitch = Math.atan2(drop, run) * 180 / Math.PI;
  const slopeLen = Math.hypot(run, drop) + 0.95;
  const yAt = (z) => -((z + half) / run) * drop;
  const nPosts = Math.max(2, Math.round(run / 2.15) + 1);
  const postZs = worksEvenly(nPosts, -half + 0.4, half - 0.2);
  const bentZs = [];
  for (let d = 2.4; d < run - 1.3; d += 2.6) bentZs.push(-half + d);
  return worksSpec(`Rampa de pontão (timber bridge approach ramp, ${drop.toFixed(1)} m drop)`, 3.2, run, +(drop + 1.2).toFixed(2), 10, [
    { primitive: 'group', name: 'bridge_ramp_slope', position: [0, 0, -half], rotation: [pitch, 0, 0], children: [
      worksBox('bridge_ramp_deck', [-1.5, -0.26, -0.35], [1.5, 0.06, slopeLen], 'wood'),
      worksBox('bridge_beam', [-1.32, -0.56, -0.20], [-0.98, -0.24, slopeLen], 'oak'),
      worksBox('bridge_beam', [0.98, -0.56, -0.20], [1.32, -0.24, slopeLen], 'oak'),
      worksBox('bridge_rail', [-1.47, 0.94, -0.15], [-1.37, 1.04, slopeLen - 0.85], 'oak'),
      worksBox('bridge_rail', [1.37, 0.94, -0.15], [1.47, 1.04, slopeLen - 0.85], 'oak'),
    ] },
    ...[-1.42, 1.42].flatMap((x) => postZs.map((z) => worksPost('bridge_rail_post', x, z, yAt(z), yAt(z) + 1.02, 0.07))),
    ...bentZs.flatMap((z) => {
      const yTop = yAt(z) - 0.48, yBot = -drop - 3.2, h = Math.max(0.4, yTop - yBot);
      return [
        worksBox('bridge_bent_cap', [-1.45, yTop - 0.26, z - 0.16], [1.45, yTop, z + 0.16], 'oak'),
        ...[-1.15, 1.15].map((x) => ({ primitive: 'cylinder', name: 'bridge_piles', base: [x, yBot, z], height: h, radius: 0.18, segments: 6, material: 'timber', partGroup: 'foundation_plinth' })),
      ];
    }),
    worksBox('bridge_sill', [-1.56, -drop - 1.4, half - 0.55], [1.56, -drop + 0.02, half + 0.65], 'dark_stone', { partGroup: 'foundation_plinth' }),
  ], drop + 2.8);
});
// Physical masonry approach ramp descending from an elevated stone bridge end down to the riverbank road.
const WORKS_STONE_BRIDGE_RAMP = WORKS_BRIDGE.widths.flatMap((width) => WORKS_BRIDGE.rampDrops.map((drop) => {
  const w = width / 2, run = +(drop * 4.4 + 1.0).toFixed(2), half = run / 2;
  const pitch = Math.atan2(drop, run) * 180 / Math.PI;
  const slopeLen = Math.hypot(run, drop) + 0.95;
  const segs = Math.max(3, Math.ceil(run / 2.2));
  const segLen = run / segs;
  const yAt = (z) => -((z + half) / run) * drop;
  return worksSpec(`Rampa de pedra (stone bridge approach ramp, ${width} m wide, ${drop.toFixed(1)} m drop)`, width, run, +(drop + 1.2).toFixed(2), 11, [
    { primitive: 'group', name: 'bridge_ramp_slope', position: [0, 0, -half], rotation: [pitch, 0, 0], children: [
      worksBox('bridge_deck', [-w + 0.2, -0.45, -0.35], [w - 0.2, 0.10, slopeLen], 'limestone'),
      ...[-1, 1].flatMap((side) => [
        worksBox('bridge_parapet', [side < 0 ? -w + 0.08 : w - 0.42, 0.02, -0.25], [side < 0 ? -w + 0.42 : w - 0.08, 0.92, slopeLen - 0.75], 'ashlar'),
        worksBox('bridge_coping', [side < 0 ? -w + 0.04 : w - 0.46, 0.92, -0.25], [side < 0 ? -w + 0.46 : w - 0.04, 1.04, slopeLen - 0.75], 'dark_stone'),
      ]),
    ] },
    ...Array.from({ length: segs }, (_, k) => {
      const z0 = -half + k * segLen, z1 = z0 + segLen + 0.06, yTop = yAt((z0 + z1) * 0.5) - 0.12;
      return worksBox('bridge_abutment', [-w + 0.05, -drop - 3.6, z0], [w - 0.05, yTop, z1], 'ashlar', { partGroup: 'foundation_plinth' });
    }),
  ], drop + 3.2);
}));
// One arch of a stone bridge `span` long and `width` wide: its piers and their cutwaters, its parapets; its crown
// keeps under the deck whatever its span.
function worksStoneArch(span, width) {
  const h = span / 2, w = width / 2, open = h - 1.35, rise = 0.56 * 2 * open, bollards = Math.max(2, Math.round((span - 0.8) / 2.05) + 1);
  return [
    { primitive: 'group', name: 'bridge_arch', rotation: [0, 90, 0], children: [
      { primitive: 'arch', name: 'bridge_arch', from: [-open, -0.3 - rise, 0], to: [open, -0.3 - rise, 0], height: rise, thickness: width - 0.35, voussoirs: Math.max(7, Math.round(open * 3.5) | 1), pierWidth: 0.95, openThrough: true, material: 'ashlar' }] },
    ...[-1, 1].flatMap((side) => {
      const z0 = side < 0 ? -h : h - 1.45, z1 = side < 0 ? -h + 1.45 : h;
      return [
        worksBox('bridge_footing', [-w + 0.05, -6.2, z0], [w - 0.05, -2.2, z1], 'ashlar', { partGroup: 'foundation_plinth' }),
        worksBox('bridge_abutment', [-w + 0.05, -2.2, z0], [w - 0.05, -0.35, z1], 'ashlar'),
      ];
    }),
    ...[-(h - 1.3), h - 1.3].flatMap((z) => [-1, 1].flatMap((side) => {
      const x0 = side < 0 ? -w - 0.25 : w - 0.25, x1 = side < 0 ? -w + 0.25 : w + 0.25;
      return [
        worksBox('bridge_footing', [x0, -6.2, z - 0.5], [x1, -2.2, z + 0.5], 'stone', { partGroup: 'foundation_plinth' }),
        worksBox('bridge_cutwater', [x0, -2.2, z - 0.5], [x1, -0.15, z + 0.5], 'stone', { topInset: 0.18 }),
      ];
    })),
    ...[-1, 1].flatMap((side) => [
      worksBox('bridge_parapet', [side < 0 ? -w + 0.08 : w - 0.42, 0.02, -h], [side < 0 ? -w + 0.42 : w - 0.08, 0.92, h], 'ashlar'),
      worksBox('bridge_coping', [side < 0 ? -w + 0.04 : w - 0.46, 0.92, -h - 0.02], [side < 0 ? -w + 0.46 : w - 0.04, 1.04, h + 0.02], 'dark_stone'),
      ...worksEvenly(bollards, -h + 0.4, h - 0.4).map((z) => worksBox('bridge_bollard', [side < 0 ? -w + 0.02 : w - 0.48, 0.02, z - 0.18], [side < 0 ? -w + 0.48 : w - 0.02, 1.14, z + 0.18], 'limestone')),
    ]),
  ];
}
// A bridge of one arch, ramped down to its banks; and an arch of a longer bridge, its deck level from pier to pier.
const WORKS_STONE_BRIDGE = WORKS_BRIDGE.widths.flatMap((width) => WORKS_BRIDGE.arches.map((span) => worksSpec(`Ponte de pedra (stone bridge of one ${span} m arch, ${width} m wide, ramped to its banks)`, width, span, 6.5, 11, [
  worksBox('bridge_deck', [-width / 2 + 0.2, -0.4, -span / 2 + 1.1], [width / 2 - 0.2, 0.12, span / 2 - 1.1], 'limestone'),
  worksBox('bridge_ramp_n', [-width / 2 + 0.2, -0.55, -span / 2], [width / 2 - 0.2, -0.04, -span / 2 + 1.15], 'dark_stone'),
  worksBox('bridge_ramp_s', [-width / 2 + 0.2, -0.55, span / 2 - 1.15], [width / 2 - 0.2, -0.04, span / 2], 'dark_stone'),
  ...worksStoneArch(span, width),
], 5.5)));
const WORKS_STONE_BRIDGE_SPAN = WORKS_BRIDGE.widths.flatMap((width) => WORKS_BRIDGE.arches.map((span) => worksSpec(`Ponte de pedra (a ${span} m arch of a longer bridge, ${width} m wide, its deck level)`, width, span, 6.5, 11, [
  worksBox('bridge_deck', [-width / 2 + 0.2, -0.4, -span / 2], [width / 2 - 0.2, 0.12, span / 2], 'limestone'),
  ...worksStoneArch(span, width),
], 5.5)));
// Sculpted upright churchyard headstone with deep stepped plinth, shouldered arch crown, and subtle weathered tilt.
const worksHeadstone = (name, x, z, h, w, material, tiltZ = 0, tiltX = 0, withMound = true) => ({
  primitive: 'group',
  name,
  position: [x, 0, z],
  rotation: [tiltX, 0, tiltZ],
  children: [
    worksBox(`${name}_plinth`, [-w * 0.62, -0.75, -0.18], [w * 0.62, 0.14, 0.18], 'stone', { partGroup: 'foundation_plinth' }),
    worksBox(`${name}_slab`, [-w * 0.5, 0.12, -0.10], [w * 0.5, h * 0.78, 0.10], material),
    worksBox(`${name}_shoulder`, [-w * 0.34, h * 0.76, -0.10], [w * 0.34, h * 0.92, 0.10], material),
    worksBox(`${name}_crown`, [-w * 0.20, h * 0.90, -0.09], [w * 0.20, h, 0.09], material),
    ...(withMound ? [worksBox(`${name}_mound`, [-w * 0.55, -0.55, 0.14], [w * 0.55, 0.15, 1.35], 'earth')] : []),
  ],
});
const WORKS_GRAVES = worksSpec('Campas (churchyard gravestones, chest tomb & cross)', 4.2, 4.0, 1.5, 11, [
  // Row 1: arched limestone headstone + raised carved ashlar table/chest tomb.
  worksHeadstone('headstone_w', -1.25, -1.15, 1.24, 0.60, 'limestone', 3.5, 1.5, true),
  worksBox('tomb_plinth', [0.18, -0.75, -1.55], [1.26, 0.16, 0.28], 'stone', { partGroup: 'foundation_plinth' }),
  worksBox('tomb_chest', [0.26, 0.14, -1.46], [1.18, 0.62, 0.20], 'limestone'),
  worksBox('tomb_ledger', [0.20, 0.60, -1.52], [1.24, 0.74, 0.26], 'stone'),
  // Row 2: pedimented granite headstone, churchyard stone cross on 2-stepped pedestal, and weathered slate marker.
  worksHeadstone('headstone_sw', -1.20, 0.85, 1.18, 0.56, 'stone', -4.0, -1.0, false),
  worksBox('cross_step1', [-0.26, -0.75, 0.56], [0.50, 0.18, 1.32], 'stone', { partGroup: 'foundation_plinth' }),
  worksBox('cross_step2', [-0.12, 0.16, 0.70], [0.36, 0.38, 1.18], 'stone'),
  worksBox('cross_shaft', [0.02, 0.36, 0.85], [0.22, 1.48, 1.03], 'limestone'),
  worksBox('cross_arms', [-0.28, 0.96, 0.86], [0.52, 1.14, 1.02], 'limestone'),
  worksHeadstone('headstone_se', 1.25, 0.80, 1.04, 0.52, 'dark_stone', 4.5, 1.0, false),
], 0.75);
const WORKS_CAIRN = worksSpec('Moledro (memorial cairn)', 2.4, 2.4, 1.7, 11, [
  { primitive: 'cone', partGroup: 'foundation_plinth', name: 'cairn_heap', base: [0, -0.6, 0], height: 1.7, radius: 1.2, radiusTop: 0.3, segments: 7, material: 'stone' },
  worksBox('cairn_cross', [-0.06, 1.0, -0.05], [0.06, 1.7, 0.05], 'oak'), worksBox('cairn_cross', [-0.25, 1.36, -0.05], [0.25, 1.46, 0.05], 'oak'),
], 0.6);
// The tent's door lies in the cloth: the cone is turned half a facet so a face, not a seam, looks down -z, and the
// door is laid on that face's slope rather than stood upright, where it would stand clear of the cloth above.
const WORKS_TENT_FORM = Object.freeze({ base: -0.3, height: 2.8, radius: 1.9, radiusTop: 0.1, facets: 8, doorWidth: 0.6, doorHeight: 1.2 });
const worksTentApothem = (y) => (WORKS_TENT_FORM.radius - ((WORKS_TENT_FORM.radius - WORKS_TENT_FORM.radiusTop) * (y - WORKS_TENT_FORM.base)) / WORKS_TENT_FORM.height) * Math.cos(Math.PI / WORKS_TENT_FORM.facets);
const worksTentLean = Math.atan(worksTentApothem(0) - worksTentApothem(1));
const WORKS_TENT = worksSpec('Tenda (a tent of a camp)', 3.8, 3.8, 2.6, 10, [
  { primitive: 'cone', partGroup: 'foundation_plinth', name: 'tent_cloth', base: [0, WORKS_TENT_FORM.base, 0], height: WORKS_TENT_FORM.height, radius: WORKS_TENT_FORM.radius, radiusTop: WORKS_TENT_FORM.radiusTop, segments: WORKS_TENT_FORM.facets, rotation: [0, 180 / WORKS_TENT_FORM.facets, 0], material: 'stucco' },
  worksPost('tent_pole', 0, 0, 2.3, 2.6, 0.04),
  { primitive: 'group', name: 'tent_doorway', position: [0, 0, -worksTentApothem(0)], rotation: [(worksTentLean * 180) / Math.PI, 0, 0], children: [
    worksBox('tent_door', [-WORKS_TENT_FORM.doorWidth / 2, 0, -0.03], [WORKS_TENT_FORM.doorWidth / 2, WORKS_TENT_FORM.doorHeight / Math.cos(worksTentLean), 0.02], 'recess')] },
], 0.3);
const WORKS_STANDARD = worksSpec('Estandarte (the standard of a host)', 1.9, 0.2, 6, 10, [
  worksBox('standard_staff', [-0.05, -1, -0.05], [0.05, 6, 0.05], 'oak', { partGroup: 'foundation_plinth' }),
  worksBox('standard_cloth', [0.05, 4.5, -0.02], [1.85, 5.8, 0.02], 'stucco'),
], 1);
// Two-variant construction works family:
//   0 (canonical): 2-tier mason's scaffold with properly leaning front ladder (+18 deg onto the y=4 m ledger),
//      diagonal bracing, guardrails, and an upper outrigger pulley hoist lifting dressed stone.
//   1 (tall crane): 16th-century wooden construction crane (Guindaste de Obra) with spoked treadwheel windlass,
//      diagonal oak jib boom, upper & lower block-and-tackle wooden pulley sheaves, taut double hoist ropes,
//      slung ashlar limestone block, heavy ballasted ground crib, and 3-tier braced scaffold for tall buildings.
const worksPulleyWheel = (name, x, y, z, radius, thickness, axis = 'z', material = 'dark_wood') => {
  const half = thickness / 2;
  const rotA = axis === 'x' ? [0, 0, 90] : [90, 0, 0];
  const rotB = axis === 'x' ? [0, 0, -90] : [-90, 0, 0];
  return [
    { primitive: 'group', name, position: [x, y, z], rotation: rotA, children: [
      { primitive: 'cylinder', name: `${name}_a`, base: [0, 0, 0], height: half, radius, segments: 12, material },
    ] },
    { primitive: 'group', name, position: [x, y, z], rotation: rotB, children: [
      { primitive: 'cylinder', name: `${name}_b`, base: [0, 0, 0], height: half, radius, segments: 12, material },
    ] },
  ];
};
const WORKS_SCAFFOLD_LOW = worksSpec('Andaime (a work in hand: braced scaffold, leaning ladder, pulley hoist, stone and timber)', 6, 6, 6, 10, [
  worksBox('scaffold_stack', [-2.9, -0.7, -2.8], [-1.1, 0.9, -1.4], 'limestone', { partGroup: 'foundation_plinth' }),
  ...[-2.4, 2.4].flatMap((x) => [0.2, 2.6].map((z) => worksPost('scaffold_pole', x, z, -0.9, 6.0, 0.075, 'timber'))),
  ...[2, 4].flatMap((y) => [
    worksBox('scaffold_boards', [-2.6, y, 0.1], [2.6, y + 0.08, 2.7], 'wood'),
    worksBox('scaffold_ledger', [-2.6, y - 0.14, 0.14], [2.6, y, 0.26], 'timber'),
    worksBox('scaffold_ledger', [-2.6, y - 0.14, 2.54], [2.6, y, 2.66], 'timber'),
    ...[-2.4, 0, 2.4].map((x) => worksBox('scaffold_putlog', [x - 0.06, y - 0.14, 0.12], [x + 0.06, y, 2.68], 'timber')),
  ]),
  // Upper guardrails & diagonal wind brace
  worksBox('scaffold_guardrail', [-2.46, 4.86, 0.15], [0.95, 4.98, 0.25], 'timber'),
  worksPost('scaffold_guard_post', 0.95, 0.2, 4.0, 5.05, 0.055, 'timber'),
  worksBox('scaffold_guardrail_l', [-2.46, 4.86, 0.15], [-2.34, 4.98, 2.65], 'timber'),
  worksBox('scaffold_guardrail_r', [2.34, 4.86, 0.15], [2.46, 4.98, 2.65], 'timber'),
  { primitive: 'group', name: 'scaffold_brace', position: [-2.4, 0.2, 0.2], rotation: [0, 0, -30], children: [
    worksBox('brace_spar', [-0.05, 0, -0.05], [0.05, 4.4, 0.05], 'timber'),
  ] },
  // Ladder leaned FORWARD (+18 deg) so its upper rails rest squarely on the y=4.0 m front deck ledger (z=0.14..0.26)
  { primitive: 'group', name: 'scaffold_ladder', position: [1.55, -0.2, -1.25], rotation: [18, 0, 0], children: [
    worksBox('ladder_rail', [-0.28, 0, -0.04], [-0.22, 4.9, 0.04], 'oak'),
    worksBox('ladder_rail', [0.22, 0, -0.04], [0.28, 4.9, 0.04], 'oak'),
    ...worksEvenly(9, 0.45, 4.35).map((y) => worksBox('ladder_rung', [-0.24, y, -0.03], [0.24, y + 0.05, 0.03], 'oak')),
  ] },
  // Outrigger mason's pulley hoist arm & suspended stone block
  worksBox('hoist_beam', [-2.48, 5.55, -1.35], [-2.32, 5.73, 0.38], 'oak'),
  { primitive: 'group', name: 'hoist_knee', position: [-2.4, 4.7, 0.16], rotation: [-45, 0, 0], children: [
    worksBox('hoist_knee_spar', [-0.06, 0, -0.06], [0.06, 1.25, 0.06], 'oak'),
  ] },
  worksBox('hoist_yoke', [-2.5, 5.18, -1.21], [-2.3, 5.6, -1.09], 'iron'),
  ...worksPulleyWheel('hoist_sheave', -2.4, 5.34, -1.15, 0.17, 0.1, 'x', 'dark_wood'),
  worksBox('hoist_axle', [-2.52, 5.31, -1.18], [-2.28, 5.37, -1.12], 'iron'),
  { primitive: 'cylinder', name: 'hoist_rope', base: [-2.4, 1.85, -1.26], height: 3.55, radius: 0.025, segments: 6, material: 'wood' },
  { primitive: 'cylinder', name: 'hoist_haul_rope', base: [-2.4, 0.85, -1.03], height: 4.55, radius: 0.022, segments: 6, material: 'wood' },
  worksBox('hoist_hook', [-2.44, 1.82, -1.3], [-2.36, 2.02, -1.22], 'iron'),
  worksBox('hoist_stone', [-2.68, 1.42, -1.52], [-2.12, 1.88, -1.0], 'limestone'),
  worksBox('scaffold_timber', [0.4, -0.5, -2.9], [2.8, 0.5, -2.1], 'timber'),
], 0.8);
const WORKS_SCAFFOLD_TALL = worksSpec('Guindaste de obra (16th-century wooden construction crane with pulleys, windlass and 3-tier scaffold)', 7.4, 7.0, 12.2, 10, [
  // Heavy crossed oak ground sill crib & stone ballast anchoring the crane mast
  worksBox('crane_sill_x', [-3.1, -0.7, -1.15], [-0.1, 0.24, -0.65], 'oak', { partGroup: 'foundation_plinth' }),
  worksBox('crane_sill_z', [-1.85, -0.7, -2.4], [-1.35, 0.24, 0.6], 'oak', { partGroup: 'foundation_plinth' }),
  worksBox('crane_ballast', [-3.2, -0.7, -2.6], [-0.4, 1.05, -1.25], 'limestone', { partGroup: 'foundation_plinth' }),
  worksBox('scaffold_timber', [0.8, -0.6, -2.8], [3.2, 0.55, -1.9], 'timber'),
  // 3-tier braced mason's scaffold frame (y = 2, 4, 6 m)
  ...[-2.8, 0.1, 3.0].flatMap((x) => [0.25, 2.65].map((z) => worksPost('scaffold_pole', x, z, -0.9, 7.4, 0.08, 'timber'))),
  ...[2, 4, 6].flatMap((y) => [
    worksBox('scaffold_boards', [-3.0, y, 0.12], [3.2, y + 0.08, 2.78], 'wood'),
    worksBox('scaffold_ledger', [-3.0, y - 0.14, 0.16], [3.2, y, 0.3], 'timber'),
    worksBox('scaffold_ledger', [-3.0, y - 0.14, 2.58], [3.2, y, 2.72], 'timber'),
    ...[-2.8, 0.1, 3.0].map((x) => worksBox('scaffold_putlog', [x - 0.07, y - 0.14, 0.14], [x + 0.07, y, 2.74], 'timber')),
  ]),
  worksBox('scaffold_guardrail', [-2.86, 6.9, 0.18], [1.35, 7.02, 0.28], 'timber'),
  worksPost('scaffold_guard_post', 1.35, 0.25, 6.0, 7.1, 0.055, 'timber'),
  worksBox('scaffold_guardrail_l', [-2.86, 6.9, 0.18], [-2.74, 7.02, 2.72], 'timber'),
  worksBox('scaffold_guardrail_r', [2.94, 6.9, 0.18], [3.06, 7.02, 2.72], 'timber'),
  { primitive: 'group', name: 'scaffold_brace_a', position: [-2.8, 0.2, 0.25], rotation: [0, 0, -28], children: [
    worksBox('brace_spar_a', [-0.055, 0, -0.055], [0.055, 6.5, 0.055], 'timber'),
  ] },
  { primitive: 'group', name: 'scaffold_brace_b', position: [0.1, 0.2, 0.25], rotation: [0, 0, -28], children: [
    worksBox('brace_spar_b', [-0.055, 0, -0.055], [0.055, 4.4, 0.055], 'timber'),
  ] },
  // Lower front ladder leaning forward (+18 deg) onto Deck 2 front ledger, plus upper deck-to-deck ladder
  { primitive: 'group', name: 'scaffold_ladder_low', position: [1.85, -0.25, -1.2], rotation: [18, 0, 0], children: [
    worksBox('ladder_rail', [-0.28, 0, -0.04], [-0.22, 4.95, 0.04], 'oak'),
    worksBox('ladder_rail', [0.22, 0, -0.04], [0.28, 4.95, 0.04], 'oak'),
    ...worksEvenly(9, 0.45, 4.35).map((y) => worksBox('ladder_rung', [-0.24, y, -0.03], [0.24, y + 0.05, 0.03], 'oak')),
  ] },
  { primitive: 'group', name: 'scaffold_ladder_high', position: [2.35, 2.02, 0.45], rotation: [16, 0, 0], children: [
    worksBox('ladder_rail', [-0.26, 0, -0.04], [-0.2, 4.6, 0.04], 'oak'),
    worksBox('ladder_rail', [0.2, 0, -0.04], [0.26, 4.6, 0.04], 'oak'),
    ...worksEvenly(8, 0.45, 4.05).map((y) => worksBox('ladder_rung', [-0.22, y, -0.03], [0.22, y + 0.05, 0.03], 'oak')),
  ] },
  // Octagonal oak king-post crane mast, 4 raking struts, and scaffold tie-beam
  { primitive: 'cylinder', name: 'crane_mast', base: [-1.6, -0.9, -0.9], height: 11.4, radius: 0.24, radiusTop: 0.2, segments: 8, material: 'oak' },
  worksBox('crane_mast_cap', [-1.84, 10.3, -1.14], [-1.36, 10.56, -0.66], 'iron'),
  { primitive: 'group', name: 'crane_strut_px', position: [-0.25, 0.15, -0.9], rotation: [0, 0, 24], children: [
    worksBox('crane_strut_spar', [-0.09, 0, -0.09], [0.09, 3.5, 0.09], 'oak'),
  ] },
  { primitive: 'group', name: 'crane_strut_nx', position: [-2.95, 0.15, -0.9], rotation: [0, 0, -24], children: [
    worksBox('crane_strut_spar', [-0.09, 0, -0.09], [0.09, 3.5, 0.09], 'oak'),
  ] },
  { primitive: 'group', name: 'crane_strut_pz', position: [-1.6, 0.15, 0.45], rotation: [-24, 0, 0], children: [
    worksBox('crane_strut_spar', [-0.09, 0, -0.09], [0.09, 3.5, 0.09], 'oak'),
  ] },
  { primitive: 'group', name: 'crane_strut_nz', position: [-1.6, 0.15, -2.25], rotation: [24, 0, 0], children: [
    worksBox('crane_strut_spar', [-0.09, 0, -0.09], [0.09, 3.5, 0.09], 'oak'),
  ] },
  worksBox('crane_scaffold_tie', [-1.72, 5.88, -0.95], [-1.48, 6.08, 0.35], 'oak'),
  // Windlass drum & spoked wooden treadwheel on the crane mast
  worksBox('windlass_cheek_l', [-1.76, 2.52, -1.48], [-1.44, 2.78, -0.32], 'oak'),
  worksBox('windlass_axle', [-2.14, 2.58, -1.42], [-1.12, 2.72, -1.28], 'iron'),
  ...worksPulleyWheel('windlass_drum', -1.55, 2.65, -1.35, 0.24, 0.72, 'x', 'wood'),
  ...worksPulleyWheel('crane_treadwheel', -2.02, 2.65, -1.35, 0.94, 0.14, 'x', 'dark_wood'),
  ...Array.from({ length: 4 }, (_, k) => ({
    primitive: 'group', name: 'treadwheel_spoke', position: [-2.02, 2.65, -1.35], rotation: [45 * k, 0, 0], children: [
      worksBox('spoke_bar', [-0.1, -0.96, -0.05], [0.1, 0.96, 0.05], 'oak'),
    ],
  })),
  // Diagonal oak jib boom & horizontal crown tie-beam
  { primitive: 'group', name: 'crane_jib', position: [-1.6, 7.1, -0.9], rotation: [0, 0, -38], children: [
    worksBox('crane_jib_spar', [-0.11, 0, -0.11], [0.11, 6.2, 0.11], 'oak'),
  ] },
  worksBox('crane_crown_tie', [-1.7, 10.14, -1.0], [0.98, 10.36, -0.8], 'oak'),
  // Mast crown guide pulley, jib-tip upper pulley block, double tackle ropes, lower block & slung limestone ashlar
  ...worksPulleyWheel('mast_guide_sheave', -1.36, 10.42, -0.9, 0.16, 0.12, 'z', 'dark_wood'),
  worksBox('mast_guide_axle', [-1.4, 10.38, -1.04], [-1.32, 10.46, -0.76], 'iron'),
  { primitive: 'cylinder', name: 'crane_haul_rope', base: [-1.42, 2.6, -1.18], height: 7.82, radius: 0.028, segments: 6, material: 'wood' },
  { primitive: 'group', name: 'crane_jib_rope', position: [-1.42, 10.42, -0.9], rotation: [0, 0, -72.1], children: [
    { primitive: 'cylinder', name: 'jib_rope_seg', base: [0, 0, 0], height: 3.66, radius: 0.028, segments: 6, material: 'wood' },
  ] },
  worksBox('upper_pulley_strap', [1.99, 11.3, -1.04], [2.11, 11.92, -0.76], 'iron'),
  worksBox('upper_pulley_cheek_a', [1.92, 11.18, -1.06], [2.18, 11.62, -0.98], 'oak'),
  worksBox('upper_pulley_cheek_b', [1.92, 11.18, -0.82], [2.18, 11.62, -0.74], 'oak'),
  ...worksPulleyWheel('upper_pulley_sheave', 2.05, 11.38, -0.9, 0.22, 0.14, 'z', 'dark_wood'),
  worksBox('upper_pulley_axle', [2.01, 11.34, -1.1], [2.09, 11.42, -0.7], 'iron'),
  { primitive: 'cylinder', name: 'tackle_rope_l', base: [1.94, 6.75, -0.9], height: 4.68, radius: 0.026, segments: 6, material: 'wood' },
  { primitive: 'cylinder', name: 'tackle_rope_r', base: [2.16, 6.75, -0.9], height: 4.68, radius: 0.026, segments: 6, material: 'wood' },
  worksBox('lower_pulley_cheek_a', [1.92, 6.55, -1.04], [2.18, 6.95, -0.97], 'oak'),
  worksBox('lower_pulley_cheek_b', [1.92, 6.55, -0.83], [2.18, 6.95, -0.76], 'oak'),
  ...worksPulleyWheel('lower_pulley_sheave', 2.05, 6.75, -0.9, 0.18, 0.12, 'z', 'dark_wood'),
  worksBox('lower_pulley_axle', [2.01, 6.71, -1.07], [2.09, 6.79, -0.73], 'iron'),
  worksBox('lower_pulley_hook', [2.0, 6.24, -0.95], [2.1, 6.62, -0.85], 'iron'),
  worksBox('crane_stone_band', [1.98, 5.48, -1.28], [2.12, 6.32, -0.52], 'iron'),
  worksBox('crane_hoisted_stone', [1.62, 5.52, -1.25], [2.48, 6.28, -0.55], 'limestone'),
], 0.9);
const WORKS_SCAFFOLD = [WORKS_SCAFFOLD_LOW, WORKS_SCAFFOLD_TALL];

// The works in the order their numbers follow the street's: what stands on a footing as a house does, then the
// slighter things. `key` is each one's name in CITY_TYPE; then its variants (one spec, or a list of them), and which
// of them the name stands for (its canonical size, the one the plan asks for when it has no plot to fit). The houses
// and palisade of the peoples of the Americas (js/native-works.js) follow the Old World's own of each.
const CITY_WORKS_OLD_BUILT = [
  ['WINDMILL', WORKS_WINDMILL], ['WATERMILL', WORKS_WATERMILL], ['GRANARY', WORKS_GRANARY, 1], ['SHED', WORKS_SHED], ['BARN', WORKS_BARN], ['DOVECOTE', WORKS_DOVECOTE], ['TOLL', WORKS_TOLL], ['COT', WORKS_COT], ['THATCH_HOUSE', WORKS_THATCH_HOUSE, 3], ['THATCH_LONGHOUSE', WORKS_THATCH_LONGHOUSE, 2],
  ['WINEPRESS', WORKS_WINEPRESS], ['VATS', WORKS_VATS], ['STONE_HALL', WORKS_STONE_HALL, 1], ['CLOISTER', WORKS_CLOISTER], ['COURT', WORKS_COURT], ['WHARF', WORKS_WHARF], ['QUARRY', WORKS_QUARRY], ['RUIN', WORKS_RUIN, 4], ['RUBBLE', WORKS_RUBBLE],
];
export const CITY_WORKS = Object.freeze([
  ...CITY_WORKS_OLD_BUILT, ...NATIVE_WORKS,
  ['FENCE_RAIL', WORKS_FENCE_RAIL, 1], ['FENCE_POST', WORKS_FENCE_POST], ['FENCE_STONE', WORKS_FENCE_STONE, 2], ['FOOTBRIDGE', WORKS_FOOTBRIDGE, 1], ['STONE_BRIDGE', WORKS_STONE_BRIDGE, 1], ['STONE_BRIDGE_SPAN', WORKS_STONE_BRIDGE_SPAN, 1],
  ['GRAVES', WORKS_GRAVES], ['CAIRN', WORKS_CAIRN], ['TENT', WORKS_TENT], ['STANDARD', WORKS_STANDARD], ['SCAFFOLD', WORKS_SCAFFOLD, 0],
  ...NATIVE_SLIGHT_WORKS,
  ['FOOTBRIDGE_RAMP', WORKS_FOOTBRIDGE_RAMP, 1], ['STONE_BRIDGE_RAMP', WORKS_STONE_BRIDGE_RAMP, 1],
]);
// How many of them stand on a footing as a house does; the rest are the slighter works.
export const CITY_WORKS_BUILT = CITY_WORKS_OLD_BUILT.length + NATIVE_WORKS.length;
