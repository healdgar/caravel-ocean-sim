// render-human-route.mjs "<muscle name>" <joint> <deg,deg,...> out.svg : a muscle line's solved route (red), its bed (grey dots) and a slice of the bones near it, seen along the joint's axis (blue dot). Diagnostic.
import fs from 'node:fs';
const R = new URL('..', import.meta.url).pathname;
const { buildHumanBody, HB_BS } = await import(R + 'js/human-body.js'); const sim = await import(R + 'js/human-body-sim.js');
const { createRouteSolver, routePose } = await import(R + 'scripts/human-route-solver.mjs');
const json = JSON.parse(fs.readFileSync(R + 'assets/crew/human-body/body-male.json')); const body = sim.calibrateHumanBody(buildHumanBody(json)); const st = sim.createHumanState(body);
const rs = createRouteSolver(R, body, json); const [name, joint, degs, out] = process.argv.slice(2);
let m = 0; while (!body.lines[m].name.includes(name)) m++;
const line = rs.prepare(m), j = body.jointIndex(joint), a0 = body.anatomicalPose[j], M = body.data, L = body.layout;
const panels = [];
for (const deg of degs.split(',').map(Number)) {
  const to = deg / 57.3, n = Math.max(1, Math.ceil(Math.abs(to - a0) / 0.08)); let warm = null, r;
  for (let s = 0; s <= n; s++) { const q = Float64Array.from(body.anatomicalPose); q[j] = a0 + (to - a0) * s / n; routePose(st, q); r = rs.solve(st, line, warm); warm = r.offsets; }
  // view basis: joint axis in world = out of the page
  const jb = j + 1, bo = L.M_BODY + jb * HB_BS, Rw = st.R_w, q9 = jb * 9, ax = [0, 1, 2].map((k) => Rw[q9 + k * 3] * M[bo + 4] + Rw[q9 + k * 3 + 1] * M[bo + 5] + Rw[q9 + k * 3 + 2] * M[bo + 6]);
  const up = process.env.VIEW === "front" ? [0, 0, 1] : [0, 1, 0], e1 = [ax[1] * up[2] - ax[2] * up[1], ax[2] * up[0] - ax[0] * up[2], ax[0] * up[1] - ax[1] * up[0]], n1 = Math.hypot(...e1); e1.forEach((v, k) => { e1[k] = v / n1; });
  const e2 = [e1[1] * ax[2] - e1[2] * ax[1], e1[2] * ax[0] - e1[0] * ax[2], e1[0] * ax[1] - e1[1] * ax[0]];
  const org = [st.p_w[jb * 3], st.p_w[jb * 3 + 1], st.p_w[jb * 3 + 2]];
  const pr = (x, y, z) => [(x - org[0]) * e1[0] + (y - org[1]) * e1[1] + (z - org[2]) * e1[2], (x - org[0]) * e2[0] + (y - org[1]) * e2[1] + (z - org[2]) * e2[2], (x - org[0]) * ax[0] + (y - org[1]) * ax[1] + (z - org[2]) * ax[2]];
  const str = [], bed = []; let lat = 0;
  for (let i = 0; i < line.N; i++) { const p = pr(line.x[i * 3], line.x[i * 3 + 1], line.x[i * 3 + 2]); str.push(p); lat += p[2] / line.N; bed.push(pr(line.s[i * 3], line.s[i * 3 + 1], line.s[i * 3 + 2])); }
  // bone slice at the string's lateral position: grid of points in the page, tested against the chain's bones
  const bone = [], lo = [Math.min(...str.map((p) => p[0])) - 0.06, Math.min(...str.map((p) => p[1])) - 0.04], hi = [Math.max(...str.map((p) => p[0])) + 0.06, Math.max(...str.map((p) => p[1])) + 0.04];
  for (let u = lo[0]; u < hi[0]; u += 0.002) for (let v = lo[1]; v < hi[1]; v += 0.002) {
    let inside = false; for (const dl of [-0.012, 0, 0.012]) { const w = lat + dl, x = org[0] + u * e1[0] + v * e2[0] + w * ax[0], y = org[1] + u * e1[1] + v * e2[1] + w * ax[1], z = org[2] + u * e1[2] + v * e2[2] + w * ax[2]; if (rs.phi(st, line.chain, x, y, z) < 0) { inside = true; break; } }
    if (inside) bone.push([u, v]);
  }
  panels.push({ deg, str, bed, bone, lo, hi, r });
}
const S = 2400; let x0 = 10, svg = '', H = 0;
for (const p of panels) {
  const w = (p.hi[0] - p.lo[0]) * S, h = (p.hi[1] - p.lo[1]) * S; H = Math.max(H, h + 40);
  const X = (u) => (x0 + (u - p.lo[0]) * S).toFixed(1), Y = (v) => (30 + (p.hi[1] - v) * S).toFixed(1);
  svg += p.bone.map(([u, v]) => `<rect x="${X(u)}" y="${Y(v)}" width="5" height="5" fill="#d8cfa8"/>`).join('');
  svg += `<circle cx="${X(0)}" cy="${Y(0)}" r="5" fill="#06c"/>`;
  svg += p.bed.map((b) => `<circle cx="${X(b[0])}" cy="${Y(b[1])}" r="2.5" fill="#888"/>`).join('');
  svg += `<polyline points="${p.str.map((b) => `${X(b[0])},${Y(b[1])}`).join(' ')}" fill="none" stroke="#d00" stroke-width="3"/>` + p.str.map((b) => `<circle cx="${X(b[0])}" cy="${Y(b[1])}" r="2" fill="#800"/>`).join('');
  svg += `<text x="${x0}" y="20" font-size="18" font-family="sans-serif">${joint} ${p.deg} deg: length ${(p.r.length * 1000).toFixed(0)} mm, deepest ${(p.r.depth * 1000).toFixed(1)} mm</text>`;
  x0 += w + 30;
}
fs.writeFileSync(out, `<svg xmlns="http://www.w3.org/2000/svg" width="${x0}" height="${H}" style="background:#fff">${svg}</svg>`);
