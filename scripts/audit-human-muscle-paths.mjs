// Audit of every muscle line's route against the real bones, across the range of every joint it crosses.
//
// For each line and each joint degree of freedom it spans, that joint is taken through its whole range (the rest of
// the body in the anatomical posture) and the line's route there, solved round the bones (human-route-solver.mjs), is
// measured for:
//   - depth inside bone (signed distance to the BodyParts3D bones, 3 mm cells; the first and last 20 mm of the line,
//     where it attaches, left out). 5 mm or deeper counts as through bone;
//   - whether the physics agrees with the route: the length the solvers use (the stored lattice) against the solved
//     length, and the leverage they use against the slope of the solved lengths;
//   - leverage reversing or collapsing across the range (listed; a reversal can be real anatomy at a ball joint).
// Postures in which the bones themselves run into each other by 5 mm or more (joint-range ends no body reaches) are
// counted apart. With --straight the old straight-chord lines are measured instead, for comparison.
//   node scripts/audit-human-muscle-paths.mjs [--muscle=<name part>] [--list=40] [--straight] [--workers=N]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { buildHumanBody, HB_LS, HB_XS } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';
import { createRouteSolver, routePose } from './human-route-solver.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BODY = path.join(ROOT, 'assets/crew/human-body/body-male.json');
const THROUGH = 0.005, STEP = 0.1;

function sweep(lines, straight) {
  const json = JSON.parse(fs.readFileSync(BODY, 'utf8'));
  if (straight) for (const m of json.muscles) delete m.route;
  const body = sim.calibrateHumanBody(buildHumanBody(json)), L = body.layout, M = body.data, st = sim.createHumanState(body), rs = createRouteSolver(ROOT, body, json), rows = [];
  const anat = body.anatomicalPose;
  for (const m of lines) {
    const o = L.M_LINE + m * HB_LS, nj = M[o + 7] | 0, j0 = M[o + 8] | 0, line = rs.prepare(m), name = body.lines[m].name;
    routePose(st, Float64Array.from(anat)); const r0 = rs.solve(st, line, null);
    for (let x = 0; x < nj; x++) {
      const j = (M[L.M_LJ + (j0 + x) * HB_XS] | 0) - 1, lo = body.joints[j].min, hi = body.joints[j].max; if (hi - lo < 0.15) continue;
      const samples = [];
      for (const end of [lo, hi]) {
        const n = Math.max(1, Math.ceil(Math.abs(end - anat[j]) / STEP)); let warm = r0.offsets;
        for (let s = end === lo ? 1 : 0; s <= n; s++) {
          const q = Float64Array.from(anat); q[j] = anat[j] + (end - anat[j]) * s / n; routePose(st, q);
          let r;
          if (straight) { r = rs.straight(st, line); } else { r = rs.solve(st, line, warm); warm = r.offsets; }
          sim.stepHumanSubstep(st, null, { gravity: [0, 0, 0], dt: 1e-7 });
          samples.push({ q: q[j], solved: r.length, depth: r.depth, clash: Math.max(r.clash, rs.boneClash(st, line)), used: sim.humanLineLength(st, m), arm: st.arm[j0 + x] });
        }
      }
      samples.sort((a, b) => a.q - b.q);
      const ok = samples.filter((s) => s.clash < THROUGH);
      let deep = 0, deepAt = 0, lenErr = 0, armErr = 0, armMin = Infinity, armMax = -Infinity;
      for (const s of ok) { if (s.depth > deep) { deep = s.depth; deepAt = s.q; } lenErr = Math.max(lenErr, Math.abs((s.used - samples.find((v) => v.q === anat[j] || true).used) - 0)); armMin = Math.min(armMin, s.arm); armMax = Math.max(armMax, s.arm); }
      // Physics against route: length change from the anatomical posture, and leverage against the slope of the solved lengths.
      const ref = samples.reduce((a, s) => (Math.abs(s.q - anat[j]) < Math.abs(a.q - anat[j]) ? s : a), samples[0]);
      lenErr = 0;
      for (let i = 0; i < samples.length; i++) {
        const s = samples[i]; if (s.clash >= THROUGH) continue;
        lenErr = Math.max(lenErr, Math.abs((s.used - ref.used) - (s.solved - ref.solved)));
        if (i > 0 && i + 1 < samples.length && samples[i - 1].clash < THROUGH && samples[i + 1].clash < THROUGH) armErr = Math.max(armErr, Math.abs(s.arm - (samples[i + 1].solved - samples[i - 1].solved) / (samples[i + 1].q - samples[i - 1].q)));
      }
      const big = Math.max(Math.abs(armMin), Math.abs(armMax)), reverses = armMin < -0.004 && armMax > 0.004, collapses = !reverses && big > 0.008 && Math.min(Math.abs(armMin), Math.abs(armMax)) < 0.3 * big;
      rows.push({ line: m, muscle: name.replace(/\b(left|right) /, ''), joint: body.joints[j].name, fmax: M[o + 1], armMinMm: +(armMin * 1000).toFixed(1), armMaxMm: +(armMax * 1000).toFixed(1), reverses, collapses,
        deepMm: +(deep * 1000).toFixed(1), deepAtDeg: Math.round(deepAt * 57.3), lenErrMm: +(lenErr * 1000).toFixed(2), armErrMm: +(armErr * 1000).toFixed(1), clashes: samples.length - ok.length, samples: samples.length });
    }
  }
  return rows;
}

if (!isMainThread) {
  parentPort.postMessage(sweep(workerData.lines, workerData.straight));
} else {
  const opt = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
  const straight = process.argv.includes('--straight'), only = opt('muscle', '');
  const json = JSON.parse(fs.readFileSync(BODY, 'utf8')), body = buildHumanBody(json), L = body.layout, M = body.data;
  const lines = []; for (let m = 0; m < L.NM; m++) if (M[L.M_LINE + m * HB_LS + 10] !== 0 && (!only || body.lines[m].name.includes(only))) lines.push(m);
  const K = Math.max(1, Math.min(+opt('workers', Math.max(1, os.cpus().length - 2)), 16, lines.length));
  const rows = (await Promise.all(Array.from({ length: K }, (_, k) => lines.filter((_, i) => i % K === k)).map((p) => new Promise((res, rej) => { const w = new Worker(fileURLToPath(import.meta.url), { workerData: { lines: p, straight } }); w.on('message', res); w.on('error', rej); })))).flat();
  const fault = (r) => r.deepMm >= THROUGH * 1000;
  const region = (jn) => (/^(spine|neck|head)/.test(jn) ? 'spine and neck' : /^(clavicle|upperarm)/.test(jn) ? 'shoulder' : /^(lowerarm|radius)/.test(jn) ? 'elbow and forearm' : /^hand/.test(jn) ? 'wrist' : /^(thumb|index|middle|ring|pinky)/.test(jn) ? 'fingers' : /^thigh/.test(jn) ? 'hip' : /^calf/.test(jn) ? 'knee' : /^(foot|ball)/.test(jn) ? 'ankle and toes' : 'other');
  const all = new Set(rows.map((r) => r.line)), bad = new Set(rows.filter(fault).map((r) => r.line)), muscles = new Set(rows.map((r) => r.muscle)), mBad = new Set(rows.filter(fault).map((r) => r.muscle));
  let fAll = 0, fBad = 0; for (const m of all) { const f = M[L.M_LINE + m * HB_LS + 1]; fAll += f; if (bad.has(m)) fBad += f; }
  const samples = rows.reduce((a, r) => a + r.samples, 0), clashes = rows.reduce((a, r) => a + r.clashes, 0);
  console.log(`${straight ? 'STRAIGHT-CHORD lines (the old model)' : 'solved routes'}: ${all.size} muscle lines of ${muscles.size} muscles (left and right folded), ${rows.length} line-and-joint sweeps, ${samples} postures`);
  console.log(`  ${clashes} postures (${(100 * clashes / samples).toFixed(1)}%) set aside: the bones themselves run into each other there`);
  console.log(`  lines 5 mm or deeper inside bone somewhere in a joint's range: ${bad.size} of ${all.size} (${(100 * fBad / fAll).toFixed(0)}% of all muscle force); muscles with such a line: ${mBad.size} of ${muscles.size}`);
  if (!straight) {
    const le = rows.map((r) => r.lenErrMm).sort((a, b) => a - b), ae = rows.map((r) => r.armErrMm).sort((a, b) => a - b), pc = (v, p) => v[Math.min(v.length - 1, Math.floor(p * v.length))];
    console.log(`  physics against route, worst over each sweep: length off by median ${pc(le, 0.5)} mm, 95th percentile ${pc(le, 0.95)} mm, worst ${le[le.length - 1]} mm; leverage off by median ${pc(ae, 0.5)} mm, 95th percentile ${pc(ae, 0.95)} mm, worst ${ae[ae.length - 1]} mm`);
  }
  console.log('\nby region (line-and-joint sweeps):  through bone | leverage reverses | collapses');
  const regs = new Map();
  for (const r of rows) { const k = region(r.joint), e = regs.get(k) || { n: 0, through: 0, rev: 0, col: 0 }; e.n++; if (fault(r)) e.through++; if (r.reverses) e.rev++; if (r.collapses) e.col++; regs.set(k, e); }
  for (const [k, e] of regs) console.log(`  ${k.padEnd(20)} ${String(e.n).padStart(5)} sweeps: ${String(e.through).padStart(4)} (${(100 * e.through / e.n).toFixed(0)}%) | ${String(e.rev).padStart(4)} | ${String(e.col).padStart(4)}`);
  const list = rows.filter(fault).sort((a, b) => b.fmax * b.deepMm - a.fmax * a.deepMm), seen = new Set(), top = [];
  for (const r of list) { const k = r.muscle + r.joint.replace(/_[lr]\./, '.'); if (!seen.has(k)) { seen.add(k); top.push(r); } }
  if (top.length) console.log(`\nworst ${opt('list', 40)} still through bone (muscle line force | joint | leverage across the range, mm | depth)`);
  for (const r of top.slice(0, +opt('list', 40))) console.log(`  ${r.muscle.padEnd(38)} ${String(Math.round(r.fmax)).padStart(5)} N  ${r.joint.replace(/_[lr]\./, '.').padEnd(18)} ${String(r.armMinMm).padStart(6)} .. ${String(r.armMaxMm).padEnd(6)} ${r.deepMm} mm inside bone at ${r.deepAtDeg} deg${r.reverses ? ' REVERSES' : ''}${r.collapses ? ' COLLAPSES' : ''}`);
  if (!only) fs.writeFileSync(path.join(ROOT, `assets/crew/musculature/path-audit${straight ? '-straight' : ''}.json`), JSON.stringify({ thresholds: { throughMm: 5, stepRad: STEP }, summary: { lines: all.size, linesThroughBone: bad.size, forceShareThroughBone: +(fBad / fAll).toFixed(3), muscles: muscles.size, musclesThroughBone: mBad.size, postures: samples, posturesSetAside: clashes }, regions: Object.fromEntries(regs), sweeps: rows }));
}
