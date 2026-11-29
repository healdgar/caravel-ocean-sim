// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The pictures a sign carries: every emblem and token of the model's signs is drawn, each drawing traces to closed
// outlines whose lifted steps lie on the ground under them, the outlines close into triangles of their own area, and
// a name reads into its picture and tincture.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SIGN_PICTURES, SIGN_PICTURE_KEYS, SIGN_TINCTURES, SIGN_TRADE_TOKENS, SIGN_WARES, signPictureOf, signPictureShapes } from '../js/sign-pictures.js';
import { cairnOutlineTriangles } from '../js/cairn-primitives.js';
import { CITY_PAINT, CITY_TYPE, CITY_TYPES_OVERHEAD, cityFamilyOf, citySignPictureType } from '../js/old-world-buildings.js';
import { boardSignPaints } from '../js/old-world-board.js';

const area = (P) => { let a = 0; for (let i = 0; i < P.length; i++) { const [ax, ay] = P[i], [bx, by] = P[(i + 1) % P.length]; a += ax * by - bx * ay; } return a / 2; };
const within = ([x, y], P) => {
  let inside = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i][1] > y) !== (P[j][1] > y) && x < P[i][0] + (y - P[i][1]) * (P[j][0] - P[i][0]) / (P[j][1] - P[i][1])) inside = !inside;
  return inside;
};

// The model's own sign tables (assets/board/game.js SIGNS), read as it holds them.
function modelSigns() {
  const source = readFileSync(new URL('../assets/board/game.js', import.meta.url), 'utf8');
  const from = source.indexOf('const SIGNS={'), to = source.indexOf('\n};', from);
  return new Function(`return ${source.slice(from + 'const SIGNS='.length, to + 2)}`)();
}

test('every emblem of the model\'s signs, and every trade\'s token, has its picture', () => {
  const signs = modelSigns(), missing = [];
  for (const [tongue, table] of Object.entries(signs)) {
    for (const emblem of table.emb ?? []) if (!signPictureOf(emblem, null)?.named) missing.push(`${tongue}: ${emblem}`);
  }
  assert.deepEqual(missing, []);
  for (const key of Object.values(SIGN_TRADE_TOKENS)) assert.ok(SIGN_PICTURES[key], key);
  for (const [trade, key] of Object.entries(SIGN_WARES)) assert.ok(SIGN_PICTURES[key], `${trade}: ${key}`);
  for (const key of SIGN_PICTURE_KEYS) assert.ok(SIGN_TINCTURES.includes(SIGN_PICTURES[key].tincture), `${key} is in a tincture`);
});

test('a name reads into its picture and tincture, else its trade\'s token', () => {
  assert.deepEqual(signPictureOf('Taberna da Rosa de Ouro', 'tavern'), { picture: 'rose', tincture: 'gold', named: true });
  assert.deepEqual(signPictureOf('El Yunque', 'smithy'), { picture: 'anvil', tincture: SIGN_PICTURES.anvil.tincture, named: true });
  assert.deepEqual(signPictureOf('The Red Lion', 'inn'), { picture: 'lion', tincture: 'red', named: true });
  assert.deepEqual(signPictureOf('Ferraria de Pedro', 'smithy'), { picture: 'anvil', tincture: SIGN_PICTURES.anvil.tincture, named: false });
  assert.deepEqual(signPictureOf('Loja Estêvão', 'burgher'), { picture: 'scales', tincture: SIGN_PICTURES.scales.tincture, named: false });
  // A shop shows what its keeper sells, unless its name shows a picture; a smithy keeps its anvil whoever keeps it.
  assert.deepEqual(signPictureOf('Loja Estêvão', 'shop', 'shoemaker'), { picture: 'boot', tincture: SIGN_PICTURES.boot.tincture, named: false });
  assert.deepEqual(signPictureOf('Loja Duarte', 'burgher', 'weaver'), { picture: 'shuttle', tincture: SIGN_PICTURES.shuttle.tincture, named: false });
  assert.deepEqual(signPictureOf('Loja da Sereia de Ouro', 'burgher', 'glover'), { picture: 'mermaid', tincture: 'gold', named: true });
  assert.deepEqual(signPictureOf('Ferraria de Pedro', 'smithy', 'merchant'), { picture: 'anvil', tincture: SIGN_PICTURES.anvil.tincture, named: false });
  assert.deepEqual(signPictureOf('Loja Egas', 'shop', 'reeve'), { picture: 'scales', tincture: SIGN_PICTURES.scales.tincture, named: false });
  assert.equal(signPictureOf('Tinturaria', 'dyer'), null);
});

test('each picture traces to closed outlines, its steps on its ground, closing into triangles of their own area', () => {
  for (const key of SIGN_PICTURE_KEYS) {
    const steps = signPictureShapes(key);
    assert.ok(steps.length >= 1 && steps[0].length >= 1, `${key} has a ground`);
    steps.forEach((shapes, s) => shapes.forEach((shape) => {
      assert.ok(area(shape.outer) > 0, `${key}[${s}] runs counter-clockwise`);
      for (const hole of shape.holes) assert.ok(area(hole) < 0 && hole.every((p) => within(p, shape.outer)), `${key}[${s}] has its holes inside it`);
      if (s) assert.ok(shape.outer.every((p) => steps[s - 1].some((below) => within(p, below.outer))), `${key}[${s}] lies on the step under it`);
      const want = area(shape.outer) + shape.holes.reduce((n, hole) => n + area(hole), 0);
      const tris = cairnOutlineTriangles(shape.outer, shape.holes);
      assert.ok(tris.every((t) => area(t) > 0), `${key}[${s}] closes in counter-clockwise triangles`);
      assert.ok(Math.abs(tris.reduce((n, t) => n + area(t), 0) - want) < 1e-6 * want, `${key}[${s}] closes in its own area`);
    }));
  }
});

test('a picture is a type of the street, hung with its sign, its paint blazoned against the board\'s', () => {
  const family = cityFamilyOf(CITY_TYPE.SIGN_PICTURE);
  assert.equal(family.count, SIGN_PICTURE_KEYS.length);
  SIGN_PICTURE_KEYS.forEach((key, k) => assert.equal(citySignPictureType(key), family.from + k));
  assert.ok(CITY_TYPES_OVERHEAD.has(citySignPictureType('anvil')));
  // Metal on colour, colour on metal: a gold rose keeps a green field, a black anvil on a dark one is given a metal.
  assert.deepEqual(boardSignPaints(CITY_PAINT.GREEN, 'gold', 0.5), { field: CITY_PAINT.GREEN, ink: CITY_PAINT.GILT });
  const { field, ink } = boardSignPaints(CITY_PAINT.DARK, 'black', 0.2);
  assert.equal(ink, CITY_PAINT.DARK);
  assert.ok([CITY_PAINT.GOLD, CITY_PAINT.LINEN].includes(field));
  assert.ok([CITY_PAINT.RED, CITY_PAINT.BLUE, CITY_PAINT.GREEN, CITY_PAINT.DARK].includes(boardSignPaints(CITY_PAINT.GOLD, 'silver', 0.9).field));
});
