// Audit of every muscle line of action against the real bones, across the range of every joint it crosses.
// For each line and each joint degree of freedom it spans, that joint is swept through its range (the rest of the body
// in the anatomical posture) and at each step the line is measured for:
//   - depth inside bone (assets/crew/human-body/bone-occupancy-male: signed distance to the BodyParts3D bones, 3 mm
//     cells). A real tendon goes round bone; a line 5 mm or more inside it has the wrong route and leverage there;
//   - lifting off the bones (bowstringing): its farthest point from bone, against the same in the anatomical posture.
//     A real tendon is held down by retinacula and sheaths; a line that springs 20 mm further out has too much leverage;
//   - its leverage at that joint reversing, or collapsing below 30% of its largest. (A reversal can be real anatomy at a
//     ball joint; it is listed, and counted as a fault only together with one of the two above.)
// The first and last 8 mm of a line (its attachments sit on bone) are left out.
//   node scripts/audit-human-muscle-paths.mjs [--muscle=<name part>] [--list=60]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHumanBody, HB_LS, HB_XS, HB_PS } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const opt = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
const json = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8'));
const body = sim.calibrateHumanBody(buildHumanBody(json)), L = body.layout, M = body.data, st = sim.createHumanState(body);
const occ = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/bone-occupancy-male.json'), 'utf8'));
const sdf = new Int8Array(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/bone-occupancy-male.bin')).buffer.slice(0)), PITCH = occ.pitch, FAR = 45;
const segOfBody = new Int32Array(L.NB).fill(-1); body.segBody.forEach((b, si) => { segOfBody[b] = si; });
// Signed distance (mm) from world point to the bone of body b: negative inside. FAR when outside that body's grid.
const boneDist = (b, x, y, z) => {
  const si = segOfBody[b], g = si >= 0 ? occ.segments[si] : null; if (!g) return FAR;
  const R = st.R_w, r = b * 9, dx = x - st.p_w[b * 3], dy = y - st.p_w[b * 3 + 1], dz = z - st.p_w[b * 3 + 2], c = json.segments[si].centre;
  const lx = R[r] * dx + R[r + 3] * dy + R[r + 6] * dz + c[0], ly = R[r + 1] * dx + R[r + 4] * dy + R[r + 7] * dz + c[1], lz = R[r + 2] * dx + R[r + 5] * dy + R[r + 8] * dz + c[2];
  const i = Math.round(lx / PITCH) - g.origin[0], j = Math.round(ly / PITCH) - g.origin[1], k = Math.round(lz / PITCH) - g.origin[2];
  if (i < 0 || j < 0 || k < 0 || i >= g.dims[0] || j >= g.dims[1] || k >= g.dims[2]) return FAR;
  return Math.min(FAR, sdf[g.offset + (i * g.dims[1] + j) * g.dims[2] + k]);
};
const pose = (q) => { sim.resetHumanState(st, { q, y: 2 }); sim.kinematics(st); sim.stepHumanSubstep(st, null, { gravity: [0, 0, 0], dt: 1e-7 }); };

// Check of the test itself: in a bent posture, points known to be inside each bone must read as inside, and each
// line's two ends (attachments) must lie at a bone surface.
{
  const q = Float64Array.from(body.anatomicalPose); for (let j = 0; j < L.NJ; j++) q[j] = body.joints[j].min + 0.7 * (body.joints[j].max - body.joints[j].min);
  pose(q);
  let inside = 0, tried = 0;
  for (let b = 0; b < L.NB; b++) {
    const si = segOfBody[b], g = si >= 0 ? occ.segments[si] : null; if (!g) continue;
    const c = json.segments[si].centre, R = st.R_w, r = b * 9;
    for (let n = 0; n < g.bytes; n += 997) {
      if (sdf[g.offset + n] > -3) continue;
      const k = n % g.dims[2], j = ((n - k) / g.dims[2]) % g.dims[1], i = ((n - k) / g.dims[2] - j) / g.dims[1];
      const lx = (i + g.origin[0]) * PITCH - c[0], ly = (j + g.origin[1]) * PITCH - c[1], lz = (k + g.origin[2]) * PITCH - c[2];
      const x = st.p_w[b * 3] + R[r] * lx + R[r + 1] * ly + R[r + 2] * lz, y = st.p_w[b * 3 + 1] + R[r + 3] * lx + R[r + 4] * ly + R[r + 5] * lz, z = st.p_w[b * 3 + 2] + R[r + 6] * lx + R[r + 7] * ly + R[r + 8] * lz;
      tried++; if (boneDist(b, x, y, z) <= -2) inside++;
    }
  }
  pose(Float64Array.from(body.anatomicalPose));
  let ends = 0, near = 0;
  for (let m = 0; m < L.NM; m++) {
    const o = L.M_LINE + m * HB_LS; if (M[o + 10] === 0) continue;
    const np0 = M[o + 5] | 0, p0 = M[o + 6] | 0, lp = sim.humanLinePoints(st, m);
    for (const [k, own] of [[0, 0], [lp.n - 1, np0 - 1]]) { const b = M[L.M_PT + (p0 + own) * HB_PS] | 0; ends++; if (Math.abs(boneDist(b, lp.points[k * 3], lp.points[k * 3 + 1], lp.points[k * 3 + 2])) <= 8) near++; }
  }
  console.log(`check of the test: ${inside} of ${tried} points known to be inside bone read as inside in a bent posture; ${near} of ${ends} line ends lie within 8 mm of their bone's surface`);
}

const STEPS = 9, only = opt('muscle', '');
const measure = (m, chain) => {
  const lp = sim.humanLinePoints(st, m), P = lp.points;
  let total = 0; for (let i = 0; i + 1 < lp.n; i++) total += Math.hypot(P[i * 3 + 3] - P[i * 3], P[i * 3 + 4] - P[i * 3 + 1], P[i * 3 + 5] - P[i * 3 + 2]);
  let at = 0, deep = 0, off = 0, bone = -1;
  for (let i = 0; i + 1 < lp.n; i++) {
    const ax = P[i * 3], ay = P[i * 3 + 1], az = P[i * 3 + 2], dx = P[i * 3 + 3] - ax, dy = P[i * 3 + 4] - ay, dz = P[i * 3 + 5] - az, d = Math.hypot(dx, dy, dz), n = Math.max(1, Math.ceil(d / 0.002));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n, along = at + d * t; if (along < 0.008 || along > total - 0.008) continue;
      let dm = FAR, bb = -1;
      for (const b of chain) { const v = boneDist(b, ax + dx * t, ay + dy * t, az + dz * t); if (v < dm) { dm = v; bb = b; } }
      if (-dm > deep) { deep = -dm; bone = bb; }
      if (dm > off) off = dm;
    }
    at += d;
  }
  return { deep, off, bone };
};
const rows = [], rest = new Map();
for (let m = 0; m < L.NM; m++) {
  const o = L.M_LINE + m * HB_LS; if (M[o + 10] === 0) continue;
  const name = body.lines[m].name; if (only && !name.includes(only)) continue;
  const nj = M[o + 7] | 0, j0 = M[o + 8] | 0, np0 = M[o + 5] | 0, p0 = M[o + 6] | 0;
  const chain = new Set();
  for (let i = 0; i < np0; i++) chain.add(M[L.M_PT + (p0 + i) * HB_PS] | 0);
  for (let x = 0; x < nj; x++) { const jb = M[L.M_LJ + (j0 + x) * HB_XS] | 0; chain.add(jb); chain.add(M[L.M_BODY + jb * 48] | 0); }
  pose(Float64Array.from(body.anatomicalPose));
  const r0 = measure(m, chain); rest.set(m, r0);
  for (let x = 0; x < nj; x++) {
    const jb = M[L.M_LJ + (j0 + x) * HB_XS] | 0, j = jb - 1, lo = body.joints[j].min, hi = body.joints[j].max;
    if (hi - lo < 0.15) continue;
    let armMin = Infinity, armMax = -Infinity, deep = 0, deepAt = 0, bone = -1, off = 0, offAt = 0;
    for (let s = 0; s < STEPS; s++) {
      const q = Float64Array.from(body.anatomicalPose); q[j] = lo + (hi - lo) * s / (STEPS - 1); pose(q);
      const arm = -st.arm[j0 + x]; armMin = Math.min(armMin, arm); armMax = Math.max(armMax, arm);
      const r = measure(m, chain);
      if (r.deep > deep) { deep = r.deep; deepAt = q[j]; bone = r.bone; }
      if (r.off > off) { off = r.off; offAt = q[j]; }
    }
    const big = Math.max(Math.abs(armMin), Math.abs(armMax)), reverses = armMin < -0.004 && armMax > 0.004, collapses = !reverses && big > 0.008 && Math.min(Math.abs(armMin), Math.abs(armMax)) < 0.3 * big;
    rows.push({ line: m, muscle: name.replace(/\b(left|right) /, ''), side: /\bleft /.test(name) ? 'l' : (/\bright /.test(name) ? 'r' : ''), joint: body.joints[j].name, fmax: M[o + 1],
      armMinMm: +(armMin * 1000).toFixed(1), armMaxMm: +(armMax * 1000).toFixed(1), reverses, collapses, deepMm: deep, deepAtDeg: Math.round(deepAt * 57.3), bone: bone >= 0 ? json.segments[segOfBody[bone]].name : '', restDeepMm: r0.deep,
      liftMm: Math.max(0, off - r0.off), liftSaturated: off >= FAR, liftAtDeg: Math.round(offAt * 57.3), wrapped: (M[o + 11] | 0) > 0 });
  }
}
const THROUGH = 5, LIFT = 20;
const fault = (r) => r.deepMm >= THROUGH || r.liftMm >= LIFT;
const region = (jn) => (/^(spine|neck|head)/.test(jn) ? 'spine and neck' : /^(clavicle|upperarm)/.test(jn) ? 'shoulder' : /^(lowerarm|radius)/.test(jn) ? 'elbow and forearm' : /^hand/.test(jn) ? 'wrist' : /^(thumb|index|middle|ring|pinky)/.test(jn) ? 'fingers' : /^thigh/.test(jn) ? 'hip' : /^calf/.test(jn) ? 'knee' : /^(foot|ball)/.test(jn) ? 'ankle and toes' : 'other');
// Folded left and right: per muscle, per region.
const lines = new Set(rows.map((r) => r.line)), linesBad = new Set(rows.filter(fault).map((r) => r.line));
const muscles = new Map();
for (const r of rows) { const e = muscles.get(r.muscle) || { lines: new Set(), bad: new Set(), fmax: 0, deep: 0, lift: 0, rest: 0, regions: new Set() }; e.lines.add(r.line); if (fault(r)) { e.bad.add(r.line); e.regions.add(region(r.joint)); } e.deep = Math.max(e.deep, r.deepMm); e.lift = Math.max(e.lift, r.liftMm); e.rest = Math.max(e.rest, r.restDeepMm); muscles.set(r.muscle, e); }
const mBad = [...muscles.values()].filter((e) => e.bad.size > 0).length, mRest = [...muscles.values()].filter((e) => e.rest >= THROUGH).length;
let fAll = 0, fBad = 0; for (const m of lines) { const f = M[L.M_LINE + m * HB_LS + 1]; fAll += f; if (linesBad.has(m)) fBad += f; }
console.log(`${lines.size} muscle lines of ${muscles.size} muscles (left and right folded), ${rows.length} line-and-joint sweeps`);
console.log(`  lines that pass ${THROUGH} mm or deeper inside bone, or lift ${LIFT} mm further off it than at rest, somewhere in a joint's range: ${linesBad.size} of ${lines.size} (${(100 * fBad / fAll).toFixed(0)}% of all muscle force)`);
console.log(`  muscles with at least one such line: ${mBad} of ${muscles.size}; already ${THROUGH} mm inside bone in the anatomical posture itself: ${mRest}`);
console.log('\nby region (line-and-joint sweeps):  through bone | lifts off | leverage reverses | collapses | clean');
const regs = new Map();
for (const r of rows) { const k = region(r.joint), e = regs.get(k) || { n: 0, through: 0, lift: 0, rev: 0, col: 0, clean: 0 }; e.n++; if (r.deepMm >= THROUGH) e.through++; if (r.liftMm >= LIFT) e.lift++; if (r.reverses) e.rev++; if (r.collapses) e.col++; if (!fault(r) && !r.reverses && !r.collapses) e.clean++; regs.set(k, e); }
for (const [k, e] of regs) console.log(`  ${k.padEnd(20)} ${String(e.n).padStart(5)} sweeps: ${String(e.through).padStart(4)} (${(100 * e.through / e.n).toFixed(0)}%) | ${String(e.lift).padStart(4)} (${(100 * e.lift / e.n).toFixed(0)}%) | ${String(e.rev).padStart(4)} | ${String(e.col).padStart(4)} | ${String(e.clean).padStart(4)} (${(100 * e.clean / e.n).toFixed(0)}%)`);
// Worst sweep per muscle and joint.
const worst = new Map();
const sev = (r) => r.fmax * (Math.max(0, r.deepMm - THROUGH + 1) + Math.max(0, r.liftMm - LIFT + 1) * 0.5) * (r.reverses ? 2 : 1);
for (const r of rows) { const k = `${r.muscle}|${r.joint.replace(/_[lr]\./, '.')}`, w = worst.get(k); if (!w || sev(r) > sev(w)) worst.set(k, r); }
const list = [...worst.values()].filter(fault).sort((a, b) => sev(b) - sev(a));
console.log(`\nworst ${opt('list', 40)} by force x fault (muscle line force | joint | leverage across the range, mm | fault)`);
for (const r of list.slice(0, +opt('list', 40))) console.log(`  ${r.muscle.padEnd(38)} ${String(Math.round(r.fmax)).padStart(5)} N  ${r.joint.replace(/_[lr]\./, '.').padEnd(18)} ${String(r.armMinMm).padStart(6)} .. ${String(r.armMaxMm).padEnd(6)} ${r.deepMm >= THROUGH ? `${r.deepMm} mm inside ${r.bone.replace(/_[lr]$/, '')} at ${r.deepAtDeg} deg (${r.restDeepMm} at rest)` : ''}${r.liftMm >= LIFT ? ` lifts ${r.liftMm}${r.liftSaturated ? '+' : ''} mm at ${r.liftAtDeg} deg` : ''}${r.reverses ? ' REVERSES' : ''}${r.collapses ? ' COLLAPSES' : ''}${r.wrapped ? ' (wrapped)' : ''}`);
if (!only) fs.writeFileSync(path.join(ROOT, 'assets/crew/musculature/path-audit.json'), JSON.stringify({ thresholds: { throughMm: THROUGH, liftMm: LIFT, steps: STEPS }, summary: { lines: lines.size, linesWithFault: linesBad.size, forceShareWithFault: +(fBad / fAll).toFixed(3), muscles: muscles.size, musclesWithFault: mBad, musclesInsideBoneAtRest: mRest }, regions: Object.fromEntries(regs), sweeps: rows }));
