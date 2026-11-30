// Copyright (c) 2026 Six Cailloux, LLC. MIT.
// How much of each tree's twigs (bark whose map wraps round a stem under 6 mm in radius, js/forest-bark.js) and of its
// leaves a pack's cluster cut keeps at a given error, the type's metres: the band over which a bare crown's twigs leave
// the cut is CONTINUUM_TWIG_CUT (js/wgsl/continuum-wind.js), past which its leaves stand for them.
//   node scripts/measure-forest-twig-cut.mjs [pack]
import fs from 'node:fs';
import zlib from 'node:zlib';
import { CONTINUUM_HEADER as H, CONTINUUM_TYPE as T, CONTINUUM_TYPE_WORDS, CONTINUUM_CLUSTER_WORDS, CONTINUUM_VERTEX_WORDS } from '../js/continuum-format.js';
import { FOREST_CONTINUUM_MATERIAL as M } from '../js/forest-continuum.js';
import { FOREST_BARK } from '../js/forest-bark.js';

const pack = process.argv[2] ?? 'northern';
const root = new URL(`../assets/forest-scenery/${pack}/`, import.meta.url);
const atlas = zlib.gunzipSync(fs.readFileSync(new URL('continuum/atlas.bin.gz', root)));
const u = new Uint32Array(atlas.buffer, atlas.byteOffset, atlas.byteLength / 4), f = new Float32Array(u.buffer, u.byteOffset, u.length);
const source = JSON.parse(fs.readFileSync(new URL('manifest.json', root), 'utf8'));
const TWIG_RADIUS = 0.006;
const ERRORS = [0, 0.005, 0.01, 0.02, 0.04, 0.08, 0.16, 0.32];
const sub = (a, b) => a.map((x, i) => x - b[i]);

for (let t = 0; t < u[H.typeCount]; t++) {
  const ta = u[H.typesAt] + t * CONTINUUM_TYPE_WORDS, low = [f[ta], f[ta + 1], f[ta + 2]], span = f[ta + T.span];
  const first = u[ta + T.clusterFirst], count = u[ta + T.clusterCount];
  const uvLow = [f[ta + M.uvLow], f[ta + M.uvLow + 1]], uvScale = [f[ta + M.uvScale], f[ta + M.uvScale + 1]];
  const proto = source.prototypes[t], wraps = FOREST_BARK[proto.species]?.wraps ?? 1;
  const word = (v, k) => u[u[H.verticesAt] + v * CONTINUUM_VERTEX_WORDS + k];
  const pos = (v) => { const a = word(v, 0), b = word(v, 1); return [low[0] + (a & 65535) / 65535 * span, low[1] + (a >>> 16) / 65535 * span, low[2] + (b & 65535) / 65535 * span]; };
  const uv = (v) => { const w = u[u[H.uv] + v]; return [uvLow[0] + (w & 65535) / 65535 * uvScale[0], uvLow[1] + (w >>> 16) / 65535 * uvScale[1]]; };
  const clusters = [];
  for (let c = first; c < first + count; c++) {
    const ca = u[H.clustersAt] + c * CONTINUUM_CLUSTER_WORDS, index = u[ca + 14], tris = u[ca + 15] & 255;
    let twig = 0, leaf = 0;
    for (let k = 0; k < tris; k++) {
      const vs = [0, 1, 2].map((j) => u[u[H.indicesAt] + index + k * 3 + j]);
      const p = vs.map(pos), q = vs.map(uv), e1 = sub(p[1], p[0]), e2 = sub(p[2], p[0]);
      const area = Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]) / 2;
      const high = word(vs[0], 1) >>> 16;
      if ((high >> 4) & 1) { leaf += area; continue; }
      if ((high & 15) !== 0) continue; // a kind's layer 0 is its bark
      const d1 = sub(q[1], q[0]), d2 = sub(q[2], q[0]), det = d1[0] * d2[1] - d1[1] * d2[0];
      if (Math.abs(det) < 1e-12) continue;
      const around = e1.map((x, i) => (x * d2[1] - e2[i] * d1[1]) / det);
      if (Math.hypot(...around) * wraps / (2 * Math.PI) < TWIG_RADIUS) twig += area;
    }
    clusters.push({ error: f[ca + 12], parent: f[ca + 13], twig, leaf });
  }
  const at = (e) => clusters.filter((c) => c.error <= e && e < c.parent).reduce((s, c) => ({ twig: s.twig + c.twig, leaf: s.leaf + c.leaf }), { twig: 0, leaf: 0 });
  const whole = at(0), pct = (a, b) => (b > 0 ? Math.round(a / b * 100) : '-');
  console.log(`${proto.species.padEnd(10)} ${String(proto.cohort).padEnd(8)} twigs kept ` + ERRORS.map((e) => `${e}:${pct(at(e).twig, whole.twig)}`).join(' ')
    + '  leaves kept ' + ERRORS.filter((_, i) => i % 2).map((e) => `${e}:${pct(at(e).leaf, whole.leaf)}`).join(' '));
}
