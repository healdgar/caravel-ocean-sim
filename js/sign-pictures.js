// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The pictures a town's signs carry. Castle and Commons' model names a house of trade after its sign, in its town's
// own tongue ("Taberna da Rosa de Ouro", "Zum Goldenen Hirsch", "The Black Bull"): a picture and the colour it is
// painted or gilt in. Where the name is its master's ("Ferraria de João") or a promise ("Fair Dealing"), the sign is
// the trade's own token: the smith's anvil, the baker's loaf, the mercer's scales. Each picture is carved and laid on
// both faces of the sign board (js/old-world-buildings.js SIGN_PICTURE), a relief a few centimetres proud, in steps.
//
// A picture is drawn as a carver lays it out: discs, ellipses, outlines and strokes of the knife, some cut away,
// some mirrored about its middle, on a field 128 wide and 100 high (y down). Each step of the relief (`lift`) stands
// only on the one below, inset from its edge. The drawing is filled on a fine grid once, the first time the picture
// is built, and traced back into outlines (with any holes through them) for js/cairn-primitives.js 'plate'.

const SIGN_FIELD_W = 128, SIGN_FIELD_H = 100;
// Grid cells to a unit of the field, and how far (in cells) a step of the relief stands in from the one below.
const SIGN_GRID = 4, SIGN_STEP_INSET = 7;
// How far a traced outline may stray from the grid's (units), and the least area an outline or hole keeps.
const SIGN_TRACE_TOLERANCE = 0.3, SIGN_LEAST_AREA = 5;

/* ---------------------------------------------------------------------------------------------- drawing */
// A path written as an SVG path is ('M x y L x y H x V y Q cx cy x y C c1x c1y c2x c2y x y Z', absolute): its
// outlines as points.
function signPath(d) {
  const tokens = String(d).match(/[MLHVQCZ]|-?\d*\.?\d+(?:e-?\d+)?/gi) ?? [], loops = [];
  let i = 0, at = [0, 0], loop = null, cmd = 'M';
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/^[MLHVQCZ]$/i.test(tokens[i])) cmd = tokens[i++].toUpperCase();
    if (cmd === 'Z') { if (loop) loops.push(loop); loop = null; continue; }
    if (cmd === 'M') { if (loop) loops.push(loop); at = [num(), num()]; loop = [at]; cmd = 'L'; continue; }
    if (!loop) loop = [at];
    if (cmd === 'L') at = [num(), num()];
    else if (cmd === 'H') at = [num(), at[1]];
    else if (cmd === 'V') at = [at[0], num()];
    else if (cmd === 'Q') {
      const c = [num(), num()], e = [num(), num()], s = at;
      for (let k = 1; k <= 12; k++) { const t = k / 12, u = 1 - t; loop.push([u * u * s[0] + 2 * u * t * c[0] + t * t * e[0], u * u * s[1] + 2 * u * t * c[1] + t * t * e[1]]); }
      at = e; continue;
    } else if (cmd === 'C') {
      const c1 = [num(), num()], c2 = [num(), num()], e = [num(), num()], s = at;
      for (let k = 1; k <= 16; k++) {
        const t = k / 16, u = 1 - t;
        loop.push([u * u * u * s[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * e[0], u * u * u * s[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * e[1]]);
      }
      at = e; continue;
    } else break;
    loop.push(at);
  }
  if (loop) loops.push(loop);
  return loops;
}
// The marks a picture is drawn with. Each is a shape; `cut` takes it away instead.
const SIGN_MARK = {
  disc: (x, y, r) => ({ disc: [x, y, r] }),
  oval: (x, y, rx, ry, deg = 0) => ({ oval: [x, y, rx, ry, deg * Math.PI / 180] }),
  box: (x0, y0, x1, y1) => ({ fill: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]] }),
  poly: (...points) => ({ fill: [points] }),
  path: (d) => ({ fill: signPath(d) }),
  // A stroke of even width along a path's outline (open: not closed back to its start).
  line: (d, width) => ({ line: [signPath(d).flat(), width / 2, width / 2] }),
  // A stroke that narrows (or swells) from `w0` at its start to `w1` at its end: a horn, a tail, a tine.
  taper: (d, w0, w1) => ({ line: [signPath(d).flat(), w0 / 2, w1 / 2] }),
  ring: (x, y, r, w) => ({ ring: [x, y, r, w / 2] }),
  cut: (mark) => ({ ...mark, cut: true }),
};

// A field of cells, filled where the picture stands.
const signField = () => new Uint8Array(SIGN_FIELD_W * SIGN_GRID * SIGN_FIELD_H * SIGN_GRID);
function signMark(field, mark) {
  const W = SIGN_FIELD_W * SIGN_GRID, H = SIGN_FIELD_H * SIGN_GRID, value = mark.cut ? 0 : 1;
  const cells = (x0, y0, x1, y1, inside) => {
    const i0 = Math.max(0, Math.floor(x0 * SIGN_GRID)), i1 = Math.min(W - 1, Math.ceil(x1 * SIGN_GRID));
    const j0 = Math.max(0, Math.floor(y0 * SIGN_GRID)), j1 = Math.min(H - 1, Math.ceil(y1 * SIGN_GRID));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (inside((i + 0.5) / SIGN_GRID, (j + 0.5) / SIGN_GRID)) field[j * W + i] = value;
  };
  if (mark.disc) { const [x, y, r] = mark.disc; cells(x - r, y - r, x + r, y + r, (px, py) => (px - x) ** 2 + (py - y) ** 2 <= r * r); }
  if (mark.ring) { const [x, y, r, h] = mark.ring; cells(x - r - h, y - r - h, x + r + h, y + r + h, (px, py) => Math.abs(Math.hypot(px - x, py - y) - r) <= h); }
  if (mark.oval) {
    const [x, y, rx, ry, a] = mark.oval, c = Math.cos(a), s = Math.sin(a), R = Math.max(rx, ry);
    cells(x - R, y - R, x + R, y + R, (px, py) => { const u = (px - x) * c + (py - y) * s, v = -(px - x) * s + (py - y) * c; return (u / rx) ** 2 + (v / ry) ** 2 <= 1; });
  }
  if (mark.fill) {
    // Even-odd, row by row, over every outline of the mark together (so an inner outline is a hole).
    const edges = mark.fill.flatMap((loop) => loop.map((p, k) => [p, loop[(k + 1) % loop.length]]));
    let y0 = Infinity, y1 = -Infinity;
    for (const loop of mark.fill) for (const [, y] of loop) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    for (let j = Math.max(0, Math.floor(y0 * SIGN_GRID)); j <= Math.min(H - 1, Math.ceil(y1 * SIGN_GRID)); j++) {
      const py = (j + 0.5) / SIGN_GRID, xs = [];
      for (const [[ax, ay], [bx, by]] of edges) if ((ay <= py) !== (by <= py)) xs.push(ax + (py - ay) / (by - ay) * (bx - ax));
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        for (let i = Math.max(0, Math.ceil(xs[k] * SIGN_GRID - 0.5)); i <= Math.min(W - 1, Math.floor(xs[k + 1] * SIGN_GRID - 0.5)); i++) field[j * W + i] = value;
      }
    }
  }
  if (mark.line) {
    const [P, h0, h1] = mark.line;
    let total = 0;
    const lengths = P.map((p, k) => (k ? (total += Math.hypot(p[0] - P[k - 1][0], p[1] - P[k - 1][1])) : 0));
    for (let k = 1; k < P.length; k++) {
      const [ax, ay] = P[k - 1], [bx, by] = P[k], ha = h0 + (h1 - h0) * lengths[k - 1] / (total || 1), hb = h0 + (h1 - h0) * lengths[k] / (total || 1), H2 = Math.max(ha, hb);
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1e-9;
      cells(Math.min(ax, bx) - H2, Math.min(ay, by) - H2, Math.max(ax, bx) + H2, Math.max(ay, by) + H2, (px, py) => {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
        return Math.hypot(px - ax - t * dx, py - ay - t * dy) <= ha + (hb - ha) * t;
      });
    }
  }
}
// The field mirrored about the picture's middle, and joined with itself.
function signMirror(field) {
  const W = SIGN_FIELD_W * SIGN_GRID, H = SIGN_FIELD_H * SIGN_GRID;
  for (let j = 0; j < H; j++) for (let i = 0; i < W / 2; i++) { const a = j * W + i, b = j * W + (W - 1 - i), v = field[a] | field[b]; field[a] = v; field[b] = v; }
}
// The field stood in by `n` cells from every edge (a disc's reach).
function signInset(field, n) {
  const W = SIGN_FIELD_W * SIGN_GRID, H = SIGN_FIELD_H * SIGN_GRID, out = new Uint8Array(field.length);
  const reach = [];
  for (let dj = -n; dj <= n; dj++) for (let di = -n; di <= n; di++) if (di * di + dj * dj <= n * n) reach.push([di, dj]);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    if (!field[j * W + i]) continue;
    out[j * W + i] = reach.every(([di, dj]) => { const x = i + di, y = j + dj; return x >= 0 && y >= 0 && x < W && y < H && field[y * W + x]; }) ? 1 : 0;
  }
  return out;
}

/* ---------------------------------------------------------------------------------------------- tracing */
// The field's outlines: smoothed, traced where it is half full, closed loops in field units (y down).
function signTrace(field) {
  const W = SIGN_FIELD_W * SIGN_GRID, H = SIGN_FIELD_H * SIGN_GRID, GW = W + 2, GH = H + 2;
  // A border of empty cells all round, so that every outline closes, then two passes of a 3x3 mean.
  let f = new Float32Array(GW * GH);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) f[(j + 1) * GW + i + 1] = field[j * W + i];
  for (let pass = 0; pass < 2; pass++) {
    const g = new Float32Array(GW * GH);
    for (let j = 1; j < GH - 1; j++) for (let i = 1; i < GW - 1; i++) {
      let s = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) s += f[(j + dj) * GW + i + di];
      g[j * GW + i] = s / 9;
    }
    f = g;
  }
  // Marching squares: a cell's corners (i, j) (i+1, j) (i+1, j+1) (i, j+1); a crossing on an edge is keyed by it.
  const at = (i, j) => f[j * GW + i], points = new Map(), links = new Map();
  const cross = (key, ax, ay, bx, by) => {
    if (!points.has(key)) { const va = at(ax, ay), vb = at(bx, by), t = (0.5 - va) / (vb - va); points.set(key, [ax + (bx - ax) * t, ay + (by - ay) * t]); }
    return key;
  };
  const link = (a, b) => { (links.get(a) ?? links.set(a, []).get(a)).push(b); (links.get(b) ?? links.set(b, []).get(b)).push(a); };
  for (let j = 0; j < GH - 1; j++) for (let i = 0; i < GW - 1; i++) {
    const a = at(i, j) > 0.5, b = at(i + 1, j) > 0.5, c = at(i + 1, j + 1) > 0.5, d = at(i, j + 1) > 0.5;
    const n = (a ? 8 : 0) | (b ? 4 : 0) | (c ? 2 : 0) | (d ? 1 : 0);
    if (n === 0 || n === 15) continue;
    const T = () => cross(`h${i},${j}`, i, j, i + 1, j), B = () => cross(`h${i},${j + 1}`, i, j + 1, i + 1, j + 1);
    const L = () => cross(`v${i},${j}`, i, j, i, j + 1), R = () => cross(`v${i + 1},${j}`, i + 1, j, i + 1, j + 1);
    const middle = (at(i, j) + at(i + 1, j) + at(i + 1, j + 1) + at(i, j + 1)) / 4 > 0.5;
    switch (n) {
      case 1: case 14: link(L(), B()); break;
      case 2: case 13: link(B(), R()); break;
      case 3: case 12: link(L(), R()); break;
      case 4: case 11: link(T(), R()); break;
      case 6: case 9: link(T(), B()); break;
      case 7: case 8: link(L(), T()); break;
      case 5: if (middle) { link(L(), T()); link(B(), R()); } else { link(L(), B()); link(T(), R()); } break;
      case 10: if (middle) { link(L(), B()); link(T(), R()); } else { link(L(), T()); link(B(), R()); } break;
    }
  }
  const seen = new Set(), loops = [];
  for (const start of links.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let prev = null, here = start;
    while (here && !seen.has(here)) {
      seen.add(here); loop.push(points.get(here));
      const next = links.get(here).find((k) => k !== prev && !seen.has(k)) ?? null;
      prev = here; here = next;
    }
    // Back to field units, the border taken off.
    if (loop.length >= 3) loops.push(loop.map(([x, y]) => [(x - 1 + 0.5) / SIGN_GRID, (y - 1 + 0.5) / SIGN_GRID]));
  }
  return loops;
}
// Twice the signed area of a loop (positive anticlockwise with y up, i.e. clockwise as the field is drawn).
const signArea = (loop) => { let s = 0; for (let k = 0; k < loop.length; k++) { const [ax, ay] = loop[k], [bx, by] = loop[(k + 1) % loop.length]; s += ax * by - bx * ay; } return s; };
function signInside([x, y], loop) {
  let inside = false;
  for (let k = 0, m = loop.length - 1; k < loop.length; m = k++) {
    const [ax, ay] = loop[k], [bx, by] = loop[m];
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}
// A closed loop with as few points as keep it within `tolerance` of itself (Douglas and Peucker, from its two
// farthest points).
function signSimplify(loop, tolerance) {
  const keep = new Uint8Array(loop.length);
  const span = (a, b) => {
    const [ax, ay] = loop[a], [bx, by] = loop[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-9;
    let far = -1, most = tolerance;
    for (let k = (a + 1) % loop.length; k !== b; k = (k + 1) % loop.length) {
      const d = Math.abs((loop[k][0] - ax) * dy - (loop[k][1] - ay) * dx) / L;
      if (d > most) { most = d; far = k; }
    }
    if (far >= 0) { keep[far] = 1; span(a, far); span(far, b); }
  };
  let a = 0, b = 0, most = -1;
  for (let k = 0; k < loop.length; k++) { const d = Math.hypot(loop[k][0] - loop[0][0], loop[k][1] - loop[0][1]); if (d > most) { most = d; b = k; } }
  keep[a] = keep[b] = 1;
  span(a, b); span(b, a);
  return loop.filter((_, k) => keep[k]);
}
// A field's outlines as solids: each outer outline (anticlockwise, y up, centred on the picture's middle) with the
// holes through it (clockwise).
function signShapes(field) {
  const loops = signTrace(field).map((loop) => signSimplify(loop, SIGN_TRACE_TOLERANCE))
    .map((loop) => loop.map(([x, y]) => [x - SIGN_FIELD_W / 2, SIGN_FIELD_H / 2 - y]))
    .filter((loop) => loop.length >= 3 && Math.abs(signArea(loop)) / 2 >= SIGN_LEAST_AREA);
  const depth = loops.map((loop, k) => loops.reduce((n, other, m) => n + (m !== k && signInside(loop[0], other) ? 1 : 0), 0));
  const shapes = [];
  loops.forEach((loop, k) => {
    if (depth[k] % 2) return;
    const outer = signArea(loop) > 0 ? loop : loop.slice().reverse();
    const holes = loops.filter((hole, m) => depth[m] === depth[k] + 1 && signInside(hole[0], loop))
      .map((hole) => (signArea(hole) < 0 ? hole : hole.slice().reverse()));
    shapes.push({ outer, holes });
  });
  return shapes;
}

/* ---------------------------------------------------------------------------------------------- the pictures */
const { disc, oval, box, poly, path, line, taper, ring, cut } = SIGN_MARK;
// Marks set round a centre: `n` copies of `make(angle)` (radians from straight up, clockwise).
const signRound = (n, make, from = 0) => Array.from({ length: n }, (_, k) => make(from + k * 2 * Math.PI / n));
const signAt = (cx, cy, r, a) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
// A star of `n` points from radius `r` to `R`, its first point straight up (turned by `turn` radians).
const signStar = (cx, cy, n, R, r, turn = 0) => poly(...Array.from({ length: 2 * n }, (_, k) => signAt(cx, cy, k % 2 ? r : R, turn + k * Math.PI / n)));

// Each picture: what it is called, the colour it is painted in when its name gives none, and its steps of relief
// (`mirror`: its `marks` mirrored about the middle, then its `also` laid on as they are). The order is the types'
// order: append only.
export const SIGN_PICTURES = Object.freeze({
  rose: { label: 'a rose', tincture: 'red', steps: [
    { marks: [...signRound(5, (a) => disc(...signAt(64, 50, 17, a), 17)), disc(64, 50, 20),
      ...signRound(5, (a) => poly(signAt(64, 50, 26, a - 0.2), signAt(64, 50, 47, a), signAt(64, 50, 26, a + 0.2)), Math.PI / 5)] },
    { marks: [...signRound(5, (a) => disc(...signAt(64, 50, 9, a), 9.5), Math.PI / 5), disc(64, 50, 10)] },
    { marks: [disc(64, 50, 6), ...signRound(6, (a) => cut(disc(...signAt(64, 50, 4, a), 1.1)))] },
  ] },
  sun: { label: 'the sun', tincture: 'gold', steps: [
    { marks: [disc(64, 50, 24), ...signRound(16, (a) => poly(signAt(64, 50, 20, a - 0.16), signAt(64, 50, 48, a), signAt(64, 50, 20, a + 0.16))),
      ...signRound(16, (a) => taper(`M${signAt(64, 50, 22, a)} Q${signAt(64, 50, 32, a + 0.16)} ${signAt(64, 50, 40, a)}`, 4, 1), Math.PI / 16)] },
    { marks: [disc(64, 50, 18)] },
    { marks: [oval(57, 46, 3, 2), oval(71, 46, 3, 2), path('M58,58 Q64,62 70,58 Q64,60 58,58 Z'), line('M64,48 L63,54 L65,55', 1.6)] },
  ] },
  star: { label: 'a star', tincture: 'gold', steps: [
    { marks: [signStar(64, 50, 8, 47, 21)] },
    { marks: [signStar(64, 50, 8, 26, 11, Math.PI / 8)] },
  ] },
  moon: { label: 'the moon', tincture: 'silver', steps: [
    { marks: [disc(64, 56, 40), cut(disc(64, 40, 34))] },
    { marks: [disc(64, 56, 40), cut(disc(64, 40, 34))] },
  ] },
  crown: { label: 'a crown', tincture: 'gold', steps: [
    { mirror: true, marks: [box(64, 64, 102, 82), poly([64, 24], [72, 46], [88, 26], [100, 62], [64, 62]), disc(64, 20, 5.5), disc(89, 22, 5.5),
      path('M64,64 L102,64 L104,62 L64,60 Z')] },
    { mirror: true, marks: [box(64, 66, 102, 70), disc(64, 75, 4.5), disc(84, 75, 3.5), disc(64, 20, 3), disc(89, 22, 3)] },
  ] },
  key: { label: 'a key', tincture: 'gold', steps: [
    { marks: [disc(32, 50, 19), cut(oval(32, 50, 9, 10)), box(48, 45.5, 106, 54.5), box(47, 41, 54, 59),
      path('M88,54 L88,74 L95,74 L95,66 L99,66 L99,74 L106,74 L106,54 Z')] },
    { marks: [box(56, 47.5, 104, 52.5), disc(32, 50, 15), cut(oval(32, 50, 9, 10))] },
  ] },
  anchor: { label: 'an anchor', tincture: 'silver', steps: [
    { mirror: true, marks: [ring(64, 13, 7, 4.5), box(60, 19, 68, 84), box(38, 24, 90, 31), disc(90, 27.5, 4),
      line('M64,86 Q88,86 98,64', 8), poly([90, 70], [106, 54], [104, 72])] },
    { mirror: true, marks: [box(62, 33, 66, 80)] },
  ] },
  bell: { label: 'a bell', tincture: 'bronze', steps: [
    { mirror: true, marks: [path('M64,18 L70,18 Q82,20 84,36 L86,58 Q88,72 102,80 L102,84 L64,84 Z'), ring(64, 12, 5, 3.5), disc(64, 90, 6)] },
    { mirror: true, marks: [box(64, 74, 100, 78), box(64, 30, 84, 33)] },
  ] },
  cross: { label: 'a cross', tincture: 'red', steps: [
    { mirror: true, marks: [path('M64,38 L69,38 L76,10 L64,10 Z'), path('M64,46 L69,46 L76,94 L64,94 Z'), path('M68,34 L100,26 L100,58 L68,50 Z'), box(60, 34, 68, 50)] },
    { mirror: true, marks: [box(64, 16, 68, 88), box(64, 39, 94, 45)] },
  ] },
  lion: { label: 'a lion rampant', tincture: 'gold', steps: [
    { marks: [signStar(50, 26, 15, 19, 13.5, 0.1), poly([50, 10], [56, 1], [60, 12]), oval(35, 24, 9, 5.5, -10), oval(37, 33, 7, 3.6, 12), cut(poly([24, 28.5], [42, 29], [24, 31])),
      oval(58, 42, 14, 13), oval(70, 58, 12, 24, -28), oval(81, 73, 12, 14, -15),
      taper('M56,38 Q44,40 32,34', 9, 7), disc(27, 33, 5.5), poly([20, 28], [24, 31], [19, 33], [24, 35], [21, 39], [27, 37]),
      taper('M60,50 Q46,60 34,57', 8.5, 6.5), disc(30, 56, 5), poly([23, 52], [27, 55], [22, 57], [27, 59], [24, 62], [30, 60]),
      taper('M78,78 Q68,84 60,93', 10, 7), oval(55, 95, 9, 3.4), taper('M86,80 Q94,86 96,93', 9, 7), oval(101, 95, 8, 3.2),
      taper('M90,64 Q112,62 108,44 Q104,30 114,22', 6, 3), oval(116, 16, 5.5, 9, 30), poly([112, 10], [118, 4], [122, 12])] },
    { marks: [signStar(50, 26, 15, 15, 11, 0.1), oval(58, 43, 10, 9), oval(70, 58, 8, 19, -28), oval(81, 73, 8, 10, -15)] },
    { marks: [oval(36, 24, 5, 3, -10), disc(46, 21, 2.6), cut(disc(46, 21, 1.2))] },
  ] },
  bull: { label: 'a bull’s head', tincture: 'black', steps: [
    { mirror: true, marks: [oval(64, 54, 19, 27), oval(64, 78, 16, 11), oval(87, 44, 11, 5, -20),
      path('M74,38 Q90,36 98,22 Q102,12 98,6 Q106,14 104,26 Q98,42 76,46 Z'), cut(disc(73, 52, 3)), cut(oval(70, 81, 2.6, 3.2))] },
    { mirror: true, marks: [oval(64, 78, 12, 7.5), oval(64, 40, 10, 8)] },
  ] },
  stag: { label: 'a stag’s head', tincture: 'gold', steps: [
    { mirror: true, marks: [oval(64, 60, 12, 24), oval(64, 81, 9.5, 8), oval(82, 46, 10, 4.2, -28),
      taper('M70,40 Q86,32 90,10', 6, 3), taper('M84,24 Q96,24 104,14', 4.5, 2), taper('M88,16 Q96,8 98,2', 4, 2), taper('M78,33 Q90,36 102,32', 4, 2),
      taper('M87,20 Q80,12 80,6', 3.5, 1.6), cut(disc(70, 58, 2.6))] },
    { mirror: true, marks: [oval(64, 80, 6.5, 5.5), oval(64, 50, 6, 10)] },
  ] },
  cockerel: { label: 'a cockerel', tincture: 'red', steps: [
    { marks: [oval(62, 58, 21, 15, 12), line('M50,54 Q44,42 44,32', 13), disc(44, 27, 8), disc(39, 19.5, 3.8), disc(44.5, 17, 4), disc(50, 19.5, 3.6),
      poly([37, 26], [26, 29], [37, 32]), oval(40, 36, 3.2, 6), oval(82, 52, 11, 8, -30),
      taper('M80,52 Q98,38 92,14', 10, 3), taper('M84,56 Q108,46 108,22', 9, 3), taper('M86,60 Q114,60 118,38', 8, 2.5), taper('M84,64 Q106,74 116,58', 6, 2),
      line('M58,70 L56,87', 3.8), line('M68,70 L70,87', 3.8), line('M56,87 L48,92', 2.8), line('M56,87 L63,92', 2.8), line('M70,87 L62,92', 2.8), line('M70,87 L78,92', 2.8)] },
    { marks: [oval(64, 58, 14, 9, 12), oval(74, 52, 12, 6, 30), taper('M84,54 Q100,42 96,22', 5, 1.5), taper('M88,58 Q108,50 108,30', 4.5, 1.5), cut(disc(42, 26, 1.6))] },
  ] },
  swan: { label: 'a swan', tincture: 'silver', steps: [
    { marks: [oval(72, 68, 30, 13), poly([96, 64], [112, 52], [102, 72]), line('M52,66 Q38,54 46,38 Q54,24 44,18', 8.5), disc(42, 17, 6), poly([37, 15], [26, 19], [37, 21]),
      path('M58,60 Q66,34 98,30 Q90,42 100,44 Q86,52 92,56 Q78,64 58,60 Z')] },
    { marks: [path('M64,58 Q72,40 92,36 Q86,46 92,50 Q80,56 64,58 Z'), cut(disc(41, 16, 1.5))] },
  ] },
  ship: { label: 'a ship', tincture: 'gold', steps: [
    { marks: [path('M14,58 L114,58 Q106,80 92,84 L36,84 Q20,80 14,58 Z'), box(16, 48, 34, 60), box(90, 44, 112, 60), box(43.5, 14, 46.5, 60), box(62.5, 6, 65.5, 60), box(86.5, 18, 89.5, 46),
      path('M30,22 Q45,28 60,22 L58,44 Q45,50 32,44 Z'), path('M50,14 Q64,22 78,14 L76,46 Q64,52 52,46 Z'), poly([88, 19], [106, 44], [88, 45]),
      poly([46, 14], [54, 11], [46, 9]), poly([65, 6], [74, 3], [65, 0.5]), line('M18,58 L4,50', 2.5)] },
    { marks: [box(16, 64, 112, 68), path('M52,18 Q64,25 76,18 L74,42 Q64,47 54,42 Z')] },
  ] },
  mermaid: { label: 'a mermaid', tincture: 'silver', steps: [
    { marks: [disc(56, 15, 8), oval(57, 25, 11.5, 14), path('M47,30 Q56,26 65,30 L67,52 Q56,56 45,52 Z'),
      line('M48,32 Q38,28 34,18', 5.5), disc(31, 12, 6.5), line('M64,32 Q74,30 80,22', 5.5), box(77, 13, 92, 20), cut(box(79, 17.5, 80, 20)), cut(box(83, 17.5, 84, 20)), cut(box(87, 17.5, 88, 20)),
      taper('M56,50 Q58,74 78,80 Q98,84 104,66', 20, 7), poly([102, 68], [116, 52], [110, 70], [122, 76])] },
    { marks: [oval(56, 42, 7, 10), taper('M57,56 Q60,72 78,76 Q94,78 100,68', 10, 4), disc(31, 12, 4)] },
    { marks: [...[[58, 62], [64, 70], [72, 74], [82, 75], [92, 72]].map(([x, y]) => oval(x, y, 3, 2.2))] },
  ] },
  bear: { label: 'a bear', tincture: 'black', steps: [
    { marks: [oval(70, 58, 27, 15), oval(52, 49, 15, 12), disc(34, 52, 10.5), oval(22, 57, 8.5, 5.5, 12), disc(37, 41, 4.6), disc(29, 43, 3.6),
      line('M46,64 L45,86', 10.5), oval(42, 88, 7, 3), line('M58,66 L60,86', 9.5), oval(58, 88, 7, 3), line('M82,66 L82,86', 10.5), oval(80, 88, 7, 3),
      line('M91,62 L95,86', 10), oval(94, 88, 7, 3), oval(98, 52, 5, 3, -30)] },
    { marks: [oval(70, 57, 20, 10), oval(52, 49, 10, 8), disc(34, 52, 7), cut(disc(31, 49, 1.6))] },
  ] },
  eagle: { label: 'an eagle', tincture: 'black', steps: [
    { mirror: true, marks: [oval(64, 56, 10.5, 22), taper('M68,44 Q86,36 104,10', 10, 5),
      ...[[74, 42, 80, 64], [80, 39, 90, 62], [86, 34, 100, 58], [92, 28, 108, 50], [97, 21, 114, 40], [101, 14, 118, 28]].map(([x0, y0, x1, y1]) => taper(`M${x0},${y0} L${x1},${y1}`, 8, 3.5)),
      line('M68,74 L76,86', 4.5), poly([74, 86], [83, 92], [79, 85], [87, 85]), path('M64,72 L72,72 L80,94 L64,89 Z')],
      also: [oval(62, 33, 6.5, 7), disc(60, 23, 8.5), poly([53, 19], [41, 24], [52, 28]), poly([62, 14], [70, 8], [68, 17])] },
    { mirror: true, marks: [oval(64, 56, 6.5, 15), taper('M70,44 Q86,37 100,16', 5, 2.5)], also: [disc(60, 24, 5.5)] },
    { marks: [cut(disc(58, 21, 1.4)), disc(58, 21, 2.4), cut(disc(58, 21, 1.2))] },
  ] },
  lamb: { label: 'a lamb and its banner', tincture: 'silver', steps: [
    { marks: [oval(68, 60, 24, 13), ...signRound(9, (a) => disc(...signAt(68, 60, 15, a * 0.6 - 1.7), 7)), oval(42, 46, 8.5, 7, -15), oval(47, 39, 5, 2.4, -30),
      line('M52,70 L50,90', 4), line('M60,72 L61,90', 4), line('M80,72 L80,90', 4), line('M88,70 L91,90', 4), taper('M91,58 Q98,62 98,70', 4, 2),
      line('M64,58 L76,8', 2.6), path('M76,9 L100,12 L93,18 L100,24 L74,22 Z')] },
    { marks: [oval(68, 60, 17, 8), cut(disc(39, 45, 1.5))] },
  ] },
  unicorn: { label: 'a unicorn’s head', tincture: 'silver', steps: [
    { marks: [path('M58,22 Q76,20 84,40 Q92,62 96,92 L60,92 Q62,74 52,66 Q42,70 34,68 Q26,62 30,56 Q40,42 50,30 Z'),
      poly([60, 24], [64, 10], [70, 24]), taper('M58,26 L84,4', 5.5, 1.2), path('M72,24 L80,30 L86,28 L86,38 L92,40 L90,50 L96,54 L94,64 L100,70 L96,92 L88,92 Q84,58 72,24 Z')] },
    { marks: [path('M58,30 Q70,30 76,44 Q82,60 84,86 L66,86 Q66,70 56,62 Q46,64 40,62 Q36,58 38,54 Q46,44 54,34 Z'), cut(disc(56, 38, 2))] },
  ] },
  wheel: { label: 'a wheel', tincture: 'gold', steps: [
    { marks: [ring(64, 50, 38, 9), disc(64, 50, 10), ...signRound(8, (a) => line(`M64,50 L${signAt(64, 50, 38, a)}`, 5))] },
    { marks: [ring(64, 50, 38, 4.5), disc(64, 50, 5.5)] },
  ] },
  sheaf: { label: 'a sheaf of wheat', tincture: 'gold', steps: [
    { mirror: true, marks: [...[0, 6, 12, 18, 24].map((dx) => line(`M64,60 Q${64 + dx * 0.5},36 ${64 + dx},20`, 3)),
      ...[0, 6, 12, 18, 24].map((dx) => oval(64 + dx, 16, 3.6, 9, dx * 1.2)), ...[0, 5, 10, 15].map((dx) => line(`M64,62 L${64 + dx},94`, 3.2)), oval(64, 61, 13, 5)] },
    { mirror: true, marks: [oval(64, 61, 11, 3)] },
  ] },
  boar: { label: 'a boar’s head', tincture: 'black', steps: [
    { marks: [path('M18,58 Q20,50 30,50 Q40,36 62,30 Q86,26 96,38 L96,78 Q80,82 60,78 Q44,76 34,68 Q24,70 18,64 Z'), oval(17, 58, 5, 7.5),
      poly([30, 64], [22, 48], [36, 60]), poly([64, 32], [74, 12], [82, 34]),
      poly([46, 38], [52, 26], [58, 34], [62, 21], [69, 31], [74, 19], [80, 30], [87, 22], [92, 34]), cut(path('M22,66 Q34,66 44,70 L44,72 Q32,69 22,68 Z'))] },
    { marks: [path('M30,52 Q42,40 62,36 Q84,32 92,42 L92,74 Q78,76 60,72 Q46,70 38,64 Q32,60 30,52 Z'), cut(disc(48, 46, 2))] },
  ] },
  dragon: { label: 'a dragon', tincture: 'green', steps: [
    { marks: [oval(64, 58, 17, 12, -20), taper('M54,52 Q42,40 36,26', 11, 7), oval(31, 21, 10, 6.5, -15), poly([24, 22], [14, 28], [26, 27]), poly([33, 15], [38, 6], [40, 16]),
      path('M64,48 L72,10 L82,20 L92,10 L98,24 L110,22 L104,40 L88,46 Z'), line('M58,68 L52,86', 5), line('M70,68 L74,86', 5),
      line('M52,86 L44,90', 3), line('M74,86 L82,90', 3), taper('M76,62 Q104,78 92,92 Q84,98 100,96', 7, 2), poly([98, 92], [110, 96], [100, 100])] },
    { marks: [path('M68,44 L74,20 L82,28 L90,20 L94,30 L102,30 L98,40 L86,44 Z'), oval(64, 58, 11, 7, -20), cut(disc(32, 19, 1.6))] },
  ] },
  pheasant: { label: 'a pheasant', tincture: 'gold', steps: [
    { marks: [oval(56, 58, 18, 11, 6), line('M44,52 L40,42', 8), disc(39, 39, 6.5), poly([34, 38], [27, 40], [34, 42]), oval(38, 44, 2.5, 4),
      taper('M70,54 Q94,46 120,34', 7, 1.4), taper('M72,58 Q96,54 118,44', 5, 1.2), line('M52,68 L50,86', 3), line('M60,68 L62,86', 3)] },
    { marks: [oval(58, 58, 11, 6.5, 6), cut(disc(38, 37.5, 1.4))] },
  ] },
  fleece: { label: 'the golden fleece', tincture: 'gold', steps: [
    { marks: [ring(64, 14, 8, 4.5), line('M64,22 L64,48', 4.5), path('M24,58 Q30,44 64,46 Q98,44 104,58 Q106,70 96,72 L32,72 Q22,70 24,58 Z'),
      ...[30, 42, 54, 66, 78, 90, 100].map((x) => disc(x, 52 - Math.sin((x - 24) / 80 * Math.PI) * 4, 6.5)), ...[34, 46, 58, 70, 82, 94].map((x) => disc(x, 70, 5.5)),
      oval(24, 76, 7, 11, 20), poly([20, 70], [12, 64], [22, 66]), line('M40,72 L38,90', 4.5), line('M50,72 L50,90', 4.5), line('M82,72 L82,90', 4.5), line('M92,70 L96,88', 4.5)] },
    { marks: [path('M30,60 Q36,52 64,53 Q92,52 98,60 Q98,66 92,67 L36,67 Q30,66 30,60 Z')] },
  ] },
  goose: { label: 'a goose', tincture: 'silver', steps: [
    { marks: [oval(70, 58, 26, 14, 5), poly([92, 54], [108, 46], [98, 66]), line('M50,56 Q44,44 46,32', 9), disc(46, 28, 7), poly([40, 26], [30, 30], [41, 31]),
      line('M64,70 L62,88', 3.2), line('M74,70 L76,88', 3.2), poly([62, 88], [54, 92], [66, 92]), poly([76, 88], [70, 92], [82, 92])] },
    { marks: [path('M58,52 Q74,40 96,48 Q84,56 60,60 Z'), cut(disc(45, 26, 1.5))] },
  ] },
  grapes: { label: 'a bunch of grapes', tincture: 'blue', steps: [
    { marks: [...[[64, 30], [52, 32], [76, 32], [46, 42], [58, 42], [70, 42], [82, 42], [52, 52], [64, 52], [76, 52], [58, 62], [70, 62], [64, 72], [64, 82]].map(([x, y]) => disc(x, y, 7)),
      line('M64,24 Q66,16 72,10', 3), path('M66,18 Q78,4 94,10 Q88,16 92,22 Q80,24 66,18 Z')] },
    { marks: [...[[64, 30], [52, 32], [76, 32], [46, 42], [58, 42], [70, 42], [82, 42], [52, 52], [64, 52], [76, 52], [58, 62], [70, 62], [64, 72], [64, 82]].map(([x, y]) => disc(x - 1.2, y - 1.2, 3.8))] },
  ] },
  jug: { label: 'a jug', tincture: 'silver', steps: [
    { marks: [path('M50,18 L78,18 L76,26 Q92,40 90,62 Q88,82 76,88 L52,88 Q40,82 38,62 Q36,40 52,26 Z'), poly([50, 18], [40, 14], [50, 24]),
      path('M88,34 Q106,34 106,52 Q106,68 88,74 L88,66 Q98,62 98,52 Q98,42 88,42 Z')] },
    { marks: [box(40, 44, 90, 48), box(38, 70, 90, 74)] },
  ] },
  hat: { label: 'a hat', tincture: 'black', steps: [
    { marks: [oval(64, 70, 50, 10), path('M42,70 L44,30 Q64,20 84,30 L86,70 Z')] },
    { marks: [box(43, 56, 85, 64)] },
  ] },
  shield: { label: 'a shield', tincture: 'gold', steps: [
    { mirror: true, marks: [path('M64,8 L98,8 L98,46 Q98,76 64,94 Z')] },
    { mirror: true, marks: [path('M64,14 L92,14 L92,46 Q92,72 64,87 Z'), cut(path('M64,14 L64,87 L60,87 L60,14 Z'))] },
  ] },
  apple: { label: 'an apple', tincture: 'red', steps: [
    { mirror: true, marks: [path('M64,30 Q76,20 90,28 Q104,40 98,62 Q90,88 72,88 Q68,86 64,86 Z'), line('M64,30 Q62,20 58,12', 3)] },
    { marks: [path('M66,22 Q78,8 92,14 Q84,24 66,22 Z')] },
  ] },
  moor: { label: 'a Moor’s head', tincture: 'black', steps: [
    { marks: [path('M70,10 Q92,10 96,34 Q100,60 88,76 L88,92 L52,92 L54,80 Q46,80 44,72 Q40,70 42,66 L40,62 Q36,60 40,56 L36,50 L44,46 Q42,26 52,16 Q60,10 70,10 Z')] },
    { marks: [path('M44,30 Q70,18 96,28 L96,36 Q70,28 44,38 Z'), cut(disc(52, 44, 1.8))] },
  ] },
  lily: { label: 'a lily', tincture: 'gold', steps: [
    { mirror: true, marks: [path('M64,6 Q78,26 72,52 L64,58 Z'), path('M70,52 Q78,30 94,30 Q104,32 104,44 Q102,54 94,52 Q96,42 88,42 Q80,44 76,58 Z'),
      box(64, 56, 90, 64), path('M64,64 L72,64 Q74,80 84,88 L64,92 Z')] },
    { mirror: true, marks: [box(64, 58, 88, 62)] },
  ] },
  well: { label: 'a well', tincture: 'blue', steps: [
    { mirror: true, marks: [box(64, 58, 94, 90), box(88, 24, 93, 60), poly([64, 8], [100, 26], [64, 26]), line('M64,36 L95,36', 3), line('M64,36 L64,46', 1.8), box(64, 46, 70, 56)] },
    { mirror: true, marks: [box(64, 66, 92, 69), box(64, 79, 92, 82)] },
  ] },
  horn: { label: 'a horn', tincture: 'gold', steps: [
    { marks: [taper('M26,40 Q40,74 76,70 Q96,66 100,46', 6, 16), oval(100, 42, 10, 6, 10), ring(64, 46, 22, 2.5), cut(box(0, 47, 128, 100)), taper('M26,40 Q40,74 76,70 Q96,66 100,46', 6, 16), oval(100, 42, 10, 6, 10)] },
    { marks: [oval(100, 42, 6, 3.5, 10), box(56, 62, 62, 76)] },
  ] },
  horse: { label: 'a horse’s head', tincture: 'silver', steps: [
    { marks: [path('M58,18 Q76,16 84,36 Q92,60 96,92 L60,92 Q62,74 52,66 Q42,70 34,68 Q26,62 30,56 Q40,42 50,28 Z'), poly([58, 22], [62, 6], [68, 20]),
      path('M70,20 L78,26 L84,24 L84,34 L90,36 L88,46 L94,50 L92,60 L98,66 L96,92 L88,92 Q84,56 70,20 Z')] },
    { marks: [path('M58,26 Q70,26 76,40 Q82,56 84,86 L66,86 Q66,70 56,62 Q46,64 40,62 Q36,58 38,54 Q46,42 54,32 Z'), cut(disc(56, 36, 2))] },
  ] },
  herring: { label: 'a herring', tincture: 'silver', steps: [
    { marks: [path('M14,50 Q40,32 84,44 L104,36 L98,50 L104,64 L84,56 Q40,68 14,50 Z'), poly([46, 40], [56, 32], [62, 42]), poly([52, 60], [58, 66], [62, 58])] },
    { marks: [path('M22,50 Q42,40 80,47 L80,53 Q42,60 22,50 Z'), cut(disc(24, 48, 1.8))] },
  ] },
  fish: { label: 'a salmon', tincture: 'red', steps: [
    { marks: [path('M16,62 Q36,30 80,38 L104,22 L100,44 L112,58 L84,52 Q46,72 16,62 Z'), poly([50, 36], [60, 26], [66, 38]), poly([56, 62], [64, 70], [66, 58])] },
    { marks: [path('M24,60 Q42,40 78,44 L80,50 Q46,64 24,60 Z'), cut(disc(26, 56, 1.8))] },
  ] },
  mill: { label: 'a windmill', tincture: 'silver', steps: [
    { mirror: true, marks: [path('M64,40 L76,40 L82,92 L64,92 Z'), poly([64, 30], [78, 40], [64, 40]), line('M64,36 L102,4', 5), line('M64,36 L102,68', 5),
      poly([90, 10], [104, 6], [110, 20], [96, 24]), poly([90, 62], [96, 50], [110, 54], [104, 68])] },
    { mirror: true, marks: [box(64, 70, 70, 92), disc(64, 36, 4)] },
  ] },
  hand: { label: 'a hand', tincture: 'red', steps: [
    { marks: [path('M44,56 Q44,90 64,94 Q84,92 86,66 L86,52 L44,52 Z'), line('M47,54 L45,24', 8.5), line('M57,52 L57,16', 9), line('M68,52 L70,18', 9), line('M78,54 L82,28', 8),
      line('M84,66 Q96,56 104,46', 8.5)] },
    { marks: [path('M50,58 Q52,84 64,88 Q78,86 80,66 L80,58 Z')] },
  ] },
  tree: { label: 'a tree', tincture: 'green', steps: [
    { mirror: true, marks: [box(64, 60, 70, 92), path('M64,92 L78,94 L70,86 Z'), disc(64, 34, 24), disc(84, 44, 16), disc(78, 22, 14), disc(64, 14, 10)] },
    { mirror: true, marks: [disc(64, 36, 16), disc(80, 44, 10)] },
  ] },
  raven: { label: 'a raven', tincture: 'black', steps: [
    { marks: [oval(64, 54, 24, 14, -14), disc(42, 40, 9.5), poly([36, 38], [22, 42], [36, 45]), poly([84, 58], [108, 70], [104, 62], [88, 54]),
      line('M60,66 L58,86', 3), line('M68,66 L70,86', 3), line('M50,88 L80,88', 3)] },
    { marks: [path('M54,50 Q70,40 90,52 Q74,58 56,58 Z'), cut(disc(41, 38, 1.6))] },
  ] },
  harp: { label: 'a harp', tincture: 'gold', steps: [
    { marks: [path('M36,90 L42,90 Q56,48 96,22 L98,14 Q100,8 94,8 Q84,12 82,20 Q52,36 36,90 Z'), path('M36,90 L36,84 L92,84 L98,14 L94,12 L88,80 L36,80 Z'),
      ...[0, 1, 2, 3, 4, 5].map((k) => line(`M${48 + k * 7.5},${76 - k * 0.5} L${48 + k * 7.5},${60 - k * 7.2}`, 1.6))] },
    { marks: [path('M36,90 L42,90 Q56,48 96,22 L96,18 Q56,42 36,86 Z')] },
  ] },
  plough: { label: 'a plough', tincture: 'brown', steps: [
    { marks: [line('M14,52 L92,62', 5), line('M72,58 L104,22', 4.5), line('M86,60 L114,30', 4.5), line('M72,58 L62,82', 6), poly([56, 80], [92, 82], [62, 88]),
      disc(24, 76, 12), line('M24,64 L28,54', 3)] },
    { marks: [ring(24, 76, 8, 3)] },
  ] },
  // The trades' own tokens.
  anvil: { label: 'an anvil', tincture: 'black', steps: [
    { marks: [path('M12,30 Q36,30 46,30 L106,30 L106,44 L98,44 Q88,46 86,56 L86,66 L102,72 L102,82 L30,82 L30,72 L46,66 L46,56 Q44,46 34,44 Q20,40 12,30 Z')] },
    { marks: [box(46, 30, 106, 34)] },
  ] },
  hammer: { label: 'a hammer', tincture: 'black', steps: [
    { marks: [path('M32,18 L80,18 L84,24 L84,32 L80,38 L32,38 Q26,34 22,26 Q26,20 32,18 Z'), line('M58,36 L58,94', 7)] },
    { marks: [box(32, 22, 80, 34)] },
  ] },
  horseshoe: { label: 'a horseshoe', tincture: 'black', steps: [
    { mirror: true, marks: [line('M64,86 Q94,86 94,52 Q94,22 84,12', 15), cut(box(80, 36, 86, 40)), cut(box(84, 58, 90, 62)), cut(box(74, 76, 80, 80))] },
    { mirror: true, marks: [line('M64,86 Q94,86 94,52 Q94,22 84,12', 7)] },
  ] },
  scales: { label: 'a pair of scales', tincture: 'gold', steps: [
    { mirror: true, marks: [line('M64,20 L64,88', 4.5), oval(64, 90, 18, 4), line('M64,24 L104,24', 3.5), disc(64, 22, 4.5), disc(104, 24, 3),
      line('M104,24 L92,58', 1.6), line('M104,24 L116,58', 1.6), path('M88,58 L120,58 Q118,70 104,70 Q90,70 88,58 Z')] },
    { mirror: true, marks: [path('M92,60 L116,60 Q114,66 104,66 Q94,66 92,60 Z'), oval(64, 89, 12, 2.4)] },
  ] },
  loaf: { label: 'a loaf', tincture: 'brown', steps: [
    { marks: [path('M22,78 Q20,40 64,34 Q108,40 106,78 Q64,86 22,78 Z')] },
    { marks: [path('M22,78 Q20,40 64,34 Q108,40 106,78 Q64,86 22,78 Z'), cut(line('M44,46 L52,74', 3)), cut(line('M60,40 L66,76', 3)), cut(line('M78,42 L82,74', 3))] },
  ] },
  tankard: { label: 'a tankard', tincture: 'silver', steps: [
    { marks: [path('M40,28 L84,28 L88,88 L36,88 Z'), path('M38,28 Q62,14 86,28 L86,32 L38,32 Z'), poly([84, 22], [96, 14], [92, 26]),
      path('M86,40 Q106,40 106,58 Q106,76 87,80 L86,72 Q98,70 98,58 Q98,48 86,48 Z')] },
    { marks: [box(38, 40, 86, 44), box(37, 76, 87, 80)] },
  ] },
  barrel: { label: 'a barrel', tincture: 'brown', steps: [
    { marks: [path('M30,20 Q22,50 30,80 L98,80 Q106,50 98,20 Z')] },
    { marks: [path('M30,20 Q22,50 30,80 L98,80 Q106,50 98,20 Z'), cut(box(0, 28, 128, 31)), cut(box(0, 69, 128, 72)), cut(line('M64,20 L64,80', 1.4))] },
  ] },
  shears: { label: 'a pair of shears', tincture: 'silver', steps: [
    { marks: [path('M56,40 L104,12 L108,16 L64,48 Z'), path('M56,48 L104,80 L100,84 L60,58 Z'), disc(58, 47, 6), ring(36, 34, 10, 5), ring(36, 62, 10, 5),
      line('M42,40 L56,46', 5), line('M42,56 L56,50', 5)] },
    { marks: [disc(58, 47, 3)] },
  ] },
  bale: { label: 'a bale', tincture: 'linen', steps: [
    { marks: [path('M22,30 Q20,24 28,22 L100,22 Q108,24 106,30 L106,78 Q106,84 98,84 L30,84 Q22,84 22,78 Z'), poly([22, 26], [12, 18], [18, 30])] },
    { marks: [path('M22,30 Q20,24 28,22 L100,22 Q108,24 106,30 L106,78 Q106,84 98,84 L30,84 Q22,84 22,78 Z'), cut(line('M48,22 L48,84', 2.5)), cut(line('M80,22 L80,84', 2.5)), cut(line('M22,52 L106,52', 2.5))] },
    { marks: [line('M58,38 L58,66', 3), line('M58,38 L70,46', 3), line('M58,52 L70,46', 3), line('M50,66 L66,66', 3)] },
  ] },
  // The tokens of the trades that keep a shop: what the shopkeeper sells.
  boot: { label: 'a boot', tincture: 'black', steps: [
    { marks: [path('M40,10 L74,10 L74,58 Q76,66 94,70 Q114,74 114,84 L114,88 L60,88 L60,94 L38,94 L38,72 Q42,42 40,10 Z')] },
    { marks: [box(36, 8, 78, 20), box(36, 82, 116, 96)] },
  ] },
  glove: { label: 'a glove', tincture: 'gold', steps: [
    { marks: [path('M46,74 L46,44 Q46,38 52,38 L84,38 Q90,38 90,44 L90,74 Z'), line('M52,42 L52,16', 9), line('M62,40 L62,9', 9), line('M72,40 L72,11', 9),
      line('M82,42 L82,19', 9), taper('M50,64 L34,48 L27,36', 11, 8), poly([44, 72], [92, 72], [100, 96], [36, 96])] },
    { marks: [poly([44, 72], [92, 72], [100, 96], [36, 96])] },
  ] },
  candle: { label: 'a candle', tincture: 'white', steps: [
    { mirror: true, marks: [box(56, 28, 72, 70), path('M64,5 Q73,15 71,21 Q69,26 64,26 Q59,26 57,21 Q55,15 64,5 Z'), oval(64, 72, 24, 4.5), box(60, 72, 68, 86),
      path('M38,95 Q42,84 64,84 Q86,84 90,95 Z')] },
    { mirror: true, marks: [box(56, 28, 72, 70), path('M38,95 Q42,84 64,84 Q86,84 90,95 Z')] },
  ] },
  shuttle: { label: 'a weaver’s shuttle', tincture: 'brown', steps: [
    { marks: [path('M6,50 Q30,30 64,30 Q98,30 122,50 Q98,70 64,70 Q30,70 6,50 Z'), cut(box(40, 41, 88, 59)), box(45, 46, 83, 54), line('M83,50 Q102,74 120,90', 2)] },
    { marks: [path('M6,50 Q30,30 64,30 Q98,30 122,50 Q98,70 64,70 Q30,70 6,50 Z'), cut(box(36, 37, 92, 63))] },
  ] },
  mortar: { label: 'a mortar and pestle', tincture: 'bronze', steps: [
    { marks: [path('M28,48 L100,48 Q100,80 76,86 L52,86 Q28,80 28,48 Z'), box(22, 42, 106, 50), box(46, 84, 82, 95), taper('M72,46 L98,8', 9, 13)] },
    { marks: [box(22, 42, 106, 50), box(44, 84, 84, 95)] },
  ] },
  bow: { label: 'a bow and arrow', tincture: 'brown', steps: [
    { marks: [line('M44,6 Q92,50 44,94', 7), line('M44,6 L44,94', 1.8), line('M18,50 L106,50', 3), poly([104, 41], [124, 50], [104, 59]),
      poly([22, 50], [10, 40], [17, 40], [30, 50]), poly([22, 50], [10, 60], [17, 60], [30, 50])] },
    { marks: [line('M44,6 Q92,50 44,94', 4)] },
  ] },
  basin: { label: 'a barber’s basin', tincture: 'bronze', steps: [
    { marks: [disc(64, 52, 40), cut(disc(64, 8, 16))] },
    { marks: [disc(64, 52, 32), cut(disc(64, 8, 22))] },
    { marks: [disc(64, 56, 20)] },
  ] },
});
export const SIGN_PICTURE_KEYS = Object.freeze(Object.keys(SIGN_PICTURES));

/**
 * A picture's steps of relief as solids: for each step (the first on the board), its outlines in field units
 * (anticlockwise, y up, about the picture's middle) and the holes through them. Filled and traced the first time.
 */
const signShapesMade = new Map();
export function signPictureShapes(key) {
  if (signShapesMade.has(key)) return signShapesMade.get(key);
  const picture = SIGN_PICTURES[key];
  if (!picture) throw Error(`No sign picture "${key}"`);
  const steps = [];
  let below = null;
  for (const step of picture.steps) {
    let field = signField();
    for (const mark of step.marks) signMark(field, mark);
    if (step.mirror) signMirror(field);
    for (const mark of step.also ?? []) signMark(field, mark);
    if (below) { const room = signInset(below, SIGN_STEP_INSET); for (let k = 0; k < field.length; k++) field[k] &= room[k]; }
    steps.push(signShapes(field));
    below = field;
  }
  const made = Object.freeze(steps);
  signShapesMade.set(key, made);
  return made;
}

/* ---------------------------------------------------------------------------------------------- reading a name */
// Every word of the model's signs (assets/board/game.js SIGNS, each culture's inns and trades) for a picture, in its
// own tongue, lower case.
const SIGN_PICTURE_WORDS = {
  rose: ['rose', 'rosa', 'růže'],
  sun: ['sun', 'sonne', 'soleil', 'sole', 'sol'],
  star: ['star', 'stern', 'étoile', 'stella', 'estrella', 'estrela', 'stjerne', 'ster', 'hvězdy'],
  moon: ['moon', 'mond', 'luna', 'lua', 'croissant'],
  crown: ['crown', 'crowns', 'krone', 'couronne', 'corona', 'coroa', 'kroon', 'koruny', 're'],
  key: ['key', 'clef', 'chiave', 'llave', 'chave', 'sleutel'],
  anchor: ['anchor', 'anker', 'ankeret', 'ancre', 'ancora', 'âncora', 'kotvy'],
  bell: ['bell', 'glocke', 'cloche', 'campana', 'klok'],
  cross: ['cross', 'kreuz', 'croix', 'cruz', 'chequers'],
  lion: ['lion', 'löwen', 'leone', 'león', 'leão', 'løve', 'leeuw', 'lva', 'llew'],
  bull: ['bull', 'ochsen', 'toro', 'touro'],
  stag: ['hart', 'stag', 'hirsch', 'cerf', 'cervo', 'ciervo', 'hjort', 'hert', 'jelena'],
  cockerel: ['cockerel', 'cock', 'coq', 'gallo', 'galo', 'hane', 'haan', 'kohouta'],
  swan: ['swan', 'schwan', 'cygne', 'cigno', 'cisne', 'svane', 'zwaan', 'labutě'],
  ship: ['ship', 'navio', 'skib', 'schip'],
  mermaid: ['mermaid', 'sereia'],
  bear: ['bear', 'bären', 'bjørn', 'bjørnens', 'beer', 'medvěda', 'medvídků'],
  eagle: ['eagle', 'adler', 'aquila', 'ørn', 'arend', 'orla'],
  lamb: ['lamb', 'lamm', 'mouton', 'lam', 'beránka'],
  unicorn: ['unicorn', 'einhorn'],
  wheel: ['wheel', 'rad'],
  sheaf: ['sheaf', 'wheatsheaf'],
  boar: ['boar'],
  dragon: ['dragon'],
  pheasant: ['pheasant'],
  fleece: ['fleece'],
  goose: ['gans'],
  grapes: ['traube', 'hroznu'],
  jug: ['kanne', 'flagon'],
  hat: ['chapeau'],
  shield: ['écu', 'wapen'],
  apple: ['pomme', 'apple'],
  moor: ['moro', 'saracen', 'tête'],
  lily: ['giglio', 'lilie', 'lilií'],
  well: ['studny'],
  horn: ['horn', 'hoorn'],
  horse: ['paard', 'cheval', 'koníčka', 'arrieros', 'almocreves'],
  herring: ['haring', 'haringen'],
  fish: ['salmon'],
  mill: ['molen'],
  hand: ['hand'],
  tree: ['baum', 'stromu'],
  raven: ['ravnens', 'raven'],
  harp: ['harp'],
  plough: ['plough'],
  anvil: ['anvil', 'yunque', 'bigorna', 'hearth', 'tongs'],
  hammer: ['hammer'],
  horseshoe: ['horseshoe'],
  scales: ['scales', 'measure', 'balanza', 'balança'],
  loaf: ['loaf', 'crust', 'crumb', 'batch', 'bun', 'oven', 'pan', 'pão'],
  tankard: ['tankard'],
  barrel: ['barrel'],
  shears: ['needle', 'thimble', 'bolt'],
  bale: ['alhóndiga', 'celeiro', 'staple'],
  boot: ['boot', 'stiefel', 'bota', 'botte'],
  glove: ['glove', 'handschuh', 'luva', 'gant'],
  candle: ['candle', 'kerze', 'chandelle'],
  shuttle: ['shuttle'],
  mortar: ['mortar', 'mörser', 'almofariz'],
  bow: ['bow', 'bogen'],
};
// The colours a name gives its sign, in each tongue.
const SIGN_TINCTURE_WORDS = {
  gold: ['golden', 'goldenen', 'goldene', 'gouden', 'vergulde', 'gyldne', 'or', 'oro', 'ouro', 'zlatého', 'zlaté', 'gold'],
  silver: ['silver', 'silbernen', 'zilveren', 'argent', 'argento', 'plata', 'prata'],
  bronze: ['bronze', 'bronzo', 'bronce'],
  red: ['red', 'roten', 'rote', 'rouge', 'rode', 'røde', 'červeného', 'červené'],
  white: ['white', 'weißen', 'weiße', 'witte', 'hvide', 'bílého', 'bílé', 'blanc', 'blanche'],
  black: ['black', 'schwarzen', 'zwarte', 'sorte', 'černého', 'černé', 'noire', 'du'],
  green: ['green', 'grünen', 'groene', 'grønne', 'zeleného', 'zelené'],
  blue: ['blue', 'blauen', 'blauwe', 'blå', 'modrého', 'modré'],
  yellow: ['jaune'],
};
const signWordIndex = (table) => new Map(Object.entries(table).flatMap(([key, words]) => words.map((word) => [word, key])));
const SIGN_PICTURE_OF_WORD = signWordIndex(SIGN_PICTURE_WORDS), SIGN_TINCTURE_OF_WORD = signWordIndex(SIGN_TINCTURE_WORDS);
// A trade's own token, where its name shows no picture.
export const SIGN_TRADE_TOKENS = Object.freeze({
  smithy: 'anvil', bakery: 'loaf', shop: 'scales', burgher: 'scales', tavern: 'tankard', inn: 'tankard', warehouse: 'bale', bath: 'basin',
  hospital: 'cross', toll: 'key', guildhall: 'shield',
});
// A shop sells what its keeper makes or deals in (the model's trades, assets/board/game.js TRADES): its sign shows that,
// where its name shows no picture of its own. A keeper of no trade that sells at a counter leaves the mercer's scales.
export const SIGN_SHOP_ARCHES = Object.freeze(['shop', 'burgher']);
export const SIGN_WARES = Object.freeze({
  merchant: 'scales', spicer: 'mortar', chandler: 'candle', tailor: 'shears', shoemaker: 'boot', glover: 'glove', weaver: 'shuttle',
  dyer: 'bale', salter: 'bale', cooper: 'barrel', potter: 'jug', baker: 'loaf', brewer: 'tankard', cook: 'jug', butcher: 'bull', smith: 'horseshoe',
  wheelwright: 'wheel', miller: 'mill', bowyer: 'bow', fletcher: 'bow', fisher: 'fish', hunter: 'horn',
});
export const SIGN_TINCTURES = Object.freeze(Object.keys(SIGN_TINCTURE_WORDS).concat('brown', 'linen'));

/**
 * The picture a house of trade's sign carries, read from its name as the model gave it: `{ picture, tincture,
 * named }`, `named` when the name shows it; else, for a shop, the token of what its keeper's `trade` sells; else the
 * token of `arch`, in its own colour. Null where the trade hangs no sign.
 */
export function signPictureOf(name, arch, trade = null) {
  const words = String(name ?? '').toLowerCase().normalize('NFC').split(/[^\p{L}]+/u).filter(Boolean);
  const picture = words.map((word) => SIGN_PICTURE_OF_WORD.get(word)).find(Boolean) ?? null;
  const tincture = words.map((word) => SIGN_TINCTURE_OF_WORD.get(word)).find(Boolean) ?? null;
  const wares = SIGN_SHOP_ARCHES.includes(arch) ? SIGN_WARES[trade] ?? null : null;
  const key = picture ?? wares ?? SIGN_TRADE_TOKENS[arch] ?? null;
  if (!key) return null;
  return { picture: key, tincture: tincture ?? SIGN_PICTURES[key].tincture, named: Boolean(picture) };
}
