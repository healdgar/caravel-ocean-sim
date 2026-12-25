// Solves every muscle line's route round this body's own bones and stores its length as a function of the joints it
// crosses (scripts/human-route-solver.mjs has the method). Runs after build-human-body.py, build-human-bone-occupancy.py
// and build-human-rest-routes.py; build-human-muscle-reach.mjs runs after it.
//
// For each line, and each joint it crosses (a joint = the one to three degrees of freedom of one segment), the joint
// is taken through a lattice over its whole range, stepping outward from the anatomical posture so that every solve
// starts from its neighbour's route and the string stays on its own side of the bones. A polynomial in the joint's
// angles is fitted to the lengths. The line's length in any posture is then
//     base + sum over its joints of that joint's polynomial,
// and its leverage at a joint is the polynomial's slope there: both solvers evaluate exactly that (js/human-body.js,
// humanRouteEval). The sum over joints is checked against direct solves in whole-body postures by
// scripts/audit-human-muscle-paths.mjs.
//   node scripts/build-human-routes.mjs [--muscle=<name part>] [--workers=8] [--fascia=0.03] [--dry]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { buildHumanBody, HB_LS, HB_XS, humanRouteSpline } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';
import { createRouteSolver, routePose } from './human-route-solver.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BODY = path.join(ROOT, 'assets/crew/human-body/body-male.json');
const STEP = 0.3;   // widest lattice step, radians

function solveLines(lines, fascia) {
  const json = JSON.parse(fs.readFileSync(BODY, 'utf8')), body = sim.calibrateHumanBody(buildHumanBody(json)), L = body.layout, M = body.data, st = sim.createHumanState(body);
  const rs = createRouteSolver(ROOT, body, json, { fascia }), out = [];
  for (const m of lines) {
    const o = L.M_LINE + m * HB_LS, nj = M[o + 7] | 0, j0 = M[o + 8] | 0, line = rs.prepare(m);
    const groups = new Map();
    for (let x = 0; x < nj; x++) { const j = (M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1, jn = body.joints[j].name, g = jn.split('.')[0]; if (!groups.has(g)) groups.set(g, []); groups.get(g).push({ j, name: jn, lo: body.joints[j].min, hi: body.joints[j].max }); }
    const anat = body.anatomicalPose;
    routePose(st, Float64Array.from(anat));
    const r0 = rs.solve(st, line, null);
    const rec = { line: m, source: body.lines[m].source, anatLength: r0.length, groups: [], depth: r0.depth, depthAt: 'the anatomical posture', jump: 0, solves: 1, clashes: 0, held: 0, edges: 0 };
    for (const dofs of groups.values()) {
      const nd = dofs.length, n = dofs.map((d) => Math.max(3, Math.ceil((d.hi - d.lo) / (nd === 1 ? STEP / 2.5 : STEP)) + 1)), total = n.reduce((a, c) => a * c, 1);
      const val = (d, i) => dofs[d].lo + (dofs[d].hi - dofs[d].lo) * i / (n[d] - 1), idx = (c) => c.reduce((a, v, d) => a * n[d] + v, 0);
      const len = new Float64Array(total).fill(NaN), ok = new Uint8Array(total), seen = new Uint8Array(total), warm = new Array(total), far = new Float64Array(total * nd), depthOf = new Int32Array(total);
      const stride = n.map((_, d) => n.slice(d + 1).reduce((a, w) => a * w, 1));
      const start = dofs.map((d, k) => Math.max(0, Math.min(n[k] - 1, Math.round((anat[d.j] - d.lo) / (d.hi - d.lo) * (n[k] - 1)))));
      const solveAt = (c, w) => { const q = Float64Array.from(anat); c.forEach((v, d) => { q[dofs[d].j] = val(d, v); }); routePose(st, q); const r = rs.solve(st, line, w); rec.solves++; if (r.clash >= 0.005) rec.clashes++; else if (r.depth > rec.depth) { rec.depth = r.depth; rec.depthAt = c.map((v, d) => `${dofs[d].name} ${(val(d, v) * 57.3).toFixed(0)}`).join(', '); } r.ok = r.clash < 0.005; r.far = dofs.map((d) => rs.reach(st, line, d.j + 1)); return r; };
      const queue = [start]; { const si = idx(start), r = solveAt(start, r0.offsets); seen[si] = 1; len[si] = r.length; ok[si] = 1; warm[si] = r.offsets; r.far.forEach((v, d) => { far[si * nd + d] = v; }); }
      for (let h = 0; h < queue.length; h++) {
        const c = queue[h], ci = idx(c);
        for (let d = 0; d < nd; d++) for (const sg of [-1, 1]) {
          const e = c.slice(); e[d] += sg; if (e[d] < 0 || e[d] >= n[d]) continue;
          const ei = idx(e); if (seen[ei]) continue;
          seen[ei] = 1;
          const r = solveAt(e, warm[ci]);
          if (r.ok) {
            len[ei] = r.length; ok[ei] = 1; warm[ei] = r.offsets; queue.push(e); depthOf[ei] = depthOf[ci] + 1; r.far.forEach((v, k) => { far[ei * nd + k] = v; });
            rec.jump = Math.max(rec.jump, Math.abs(r.length - len[ci]) / ((dofs[d].hi - dofs[d].lo) / (n[d] - 1)));
          }
        }
        warm[ci] = null;
      }
      // A muscle's leverage at a joint cannot exceed the furthest its route lies from that joint's axis. Where the
      // lengths of two neighbouring clean postures differ by more than that allows, the route has snapped from one
      // side of a bone to the other between them; the one further from the anatomical posture is brought back within it.
      for (let pass = 0; pass < 30; pass++) {
        let changed = 0;
        for (let t = 0; t < total; t++) {
          if (!ok[t]) continue;
          let v = t;
          for (let d = nd - 1; d >= 0; d--) {
            const i = v % n[d]; v = (v - i) / n[d]; if (i + 1 >= n[d]) continue;
            const u = t + stride[d]; if (!ok[u]) continue;
            const cap = 1.2 * Math.max(far[t * nd + d], far[u * nd + d]) * (dofs[d].hi - dofs[d].lo) / (n[d] - 1), gap = len[u] - len[t];
            if (pass === 0) rec.edges++;
            if (Math.abs(gap) <= cap + 1e-9) continue;
            if (pass === 0) rec.held++;
            if (depthOf[u] >= depthOf[t]) len[u] = len[t] + Math.sign(gap) * cap; else len[t] = len[u] - Math.sign(gap) * cap;
            changed++;
          }
        }
        if (!changed) break;
      }
      // Clashing corner postures (where one bone drove into another's bed >= 5 mm) were set aside above rather than
      // baked into the spline. Fill them smoothly outward from the clean interior by reach-clamped linear extrapolation
      // so leverage continues cleanly to the joint stop instead of spiking or reversing sign.
      const filled = Uint8Array.from(ok);
      let rem = 0; for (let t = 0; t < total; t++) if (!filled[t]) rem++;
      while (rem > 0) {
        const wave = [];
        for (let t = 0; t < total; t++) {
          if (filled[t]) continue;
          let sum = 0, cnt = 0; const fSum = new Float64Array(nd);
          let v = t; const coord = new Int32Array(nd);
          for (let d = nd - 1; d >= 0; d--) { coord[d] = v % n[d]; v = (v - coord[d]) / n[d]; }
          for (let d = 0; d < nd; d++) {
            const stepRad = (dofs[d].hi - dofs[d].lo) / (n[d] - 1);
            for (const sg of [-1, 1]) {
              const i1 = coord[d] + sg; if (i1 < 0 || i1 >= n[d]) continue;
              const u1 = t + sg * stride[d]; if (!filled[u1]) continue;
              const cap = 1.2 * far[u1 * nd + d] * stepRad;
              const i2 = coord[d] + 2 * sg, u2 = t + 2 * sg * stride[d];
              const pred = (i2 >= 0 && i2 < n[d] && filled[u2]) ? len[u1] + Math.max(-cap, Math.min(cap, len[u1] - len[u2])) : len[u1];
              sum += pred; cnt++;
              for (let k = 0; k < nd; k++) fSum[k] += far[u1 * nd + k];
            }
          }
          if (cnt > 0) wave.push([t, sum / cnt, fSum.map((val) => val / cnt)]);
        }
        if (!wave.length) break;
        for (const [t, val, fm] of wave) { len[t] = val; filled[t] = 1; for (let k = 0; k < nd; k++) far[t * nd + k] = fm[k]; }
        rem -= wave.length;
      }
      // The solved lengths are the spline's control values (it smooths over one lattice step, which also takes out
      // the solver's sub-millimetre noise), shifted so the joint adds nothing in the anatomical posture.
      const c = len, d3 = [0, 0, 0];
      const at = humanRouteSpline(c, 0, nd, n, dofs.map((d, k) => (anat[d.j] - d.lo) / (d.hi - d.lo) * (n[k] - 1)), d3);
      rec.groups.push({ joints: dofs.map((d) => d.name), n, table: Array.from(c, (v) => +(v - at).toFixed(6)) });
    }
    out.push(rec);
  }
  return out;
}

if (!isMainThread) {
  parentPort.postMessage(solveLines(workerData.lines, workerData.fascia));
} else {
  const opt = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
  const json = JSON.parse(fs.readFileSync(BODY, 'utf8')), body = buildHumanBody(json), L = body.layout, M = body.data;
  const only = opt('muscle', ''), missingOnly = process.argv.includes('--missing'), fascia = +opt('fascia', 0.03), K = Math.max(1, Math.min(+opt('workers', Math.max(1, os.cpus().length - 2)), 16));
  const lines = [];
  for (let m = 0; m < L.NM; m++) {
    if (M[L.M_LINE + m * HB_LS + 10] === 0) continue;
    if (missingOnly && json.muscles[body.lines[m].source].route) continue;
    if (only && !body.lines[m].name.includes(only)) continue;
    lines.push(m);
  }
  // Longest jobs first, dealt round the workers.
  const cost = (m) => { let c = 1; const o = L.M_LINE + m * HB_LS, nj = M[o + 7] | 0, j0 = M[o + 8] | 0; const g = new Map(); for (let x = 0; x < nj; x++) { const j = (M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1, k = body.joints[j].name.split('.')[0]; g.set(k, (g.get(k) || 1) * Math.max(3, Math.ceil((body.joints[j].max - body.joints[j].min) / STEP) + 1)); } for (const v of g.values()) c += v; return c * (M[o + 5] + 4); };
  lines.sort((a, b) => cost(b) - cost(a));
  const t0 = Date.now();
  const parts = Array.from({ length: K }, (_, k) => lines.filter((_, i) => i % K === k));
  const results = (await Promise.all(parts.map((p) => new Promise((res, rej) => { const w = new Worker(fileURLToPath(import.meta.url), { workerData: { lines: p, fascia } }); w.on('message', res); w.on('error', rej); })))).flat();
  let solves = 0, deep = 0, jumpy = 0, clashes = 0, held = 0, edges = 0;
  for (const r of results) {
    solves += r.solves; clashes += r.clashes; held += r.held; edges += r.edges; if (r.depth >= 0.005) deep++; if (r.jump > 0.2) jumpy++;
    json.muscles[r.source].route = { anatLength: +r.anatLength.toFixed(6), fascia, groups: r.groups, check: { depthMm: +(r.depth * 1000).toFixed(1), depthAt: r.depthAt, held: r.held, clashes: r.clashes, solves: r.solves } };
  }
  console.log(`routes: ${results.length} muscle lines, ${solves} solves in ${((Date.now() - t0) / 1000).toFixed(0)} s on ${K} workers (fascia ${fascia * 1000} mm)`);
  console.log(`  ${clashes} solves (${(100 * clashes / solves).toFixed(1)}%) set aside: the posture itself drives the muscle's bed on one bone 5 mm or more into another`);
  console.log(`  in the rest, deepest point of any route inside bone: ${(Math.max(...results.map((r) => r.depth)) * 1000).toFixed(1)} mm; lines 5 mm or deeper somewhere: ${deep}`);
  console.log(`  ${held} of ${edges} neighbouring posture pairs (${(100 * held / edges).toFixed(2)}%) differed by more than the route's distance from the joint allows (a route snapped across a bone) and were held to that limit, in ${results.filter((r) => r.held).length} lines`);
  const worst = results.slice().sort((a, b) => b.depth - a.depth).slice(0, 10);
  console.log('  deepest: ' + worst.map((r) => `${body.lines[r.line].name} ${(r.depth * 1000).toFixed(0)} mm at ${r.depthAt}`).join('; '));
  if (!process.argv.includes('--dry') && (!only || process.argv.includes('--update'))) fs.writeFileSync(BODY, JSON.stringify(json));
  if (only) for (const r of results) console.log(`  ${body.lines[r.line].name}: rest length ${r.anatLength.toFixed(4)}, deepest ${(r.depth * 1000).toFixed(1)} mm at ${r.depthAt}, steepest ${r.jump.toFixed(3)}, clashes ${r.clashes}/${r.solves}, joints ${r.groups.map((g) => `${g.joints.join('+')} ${g.n.join('x')}`).join('; ')}`);
}
