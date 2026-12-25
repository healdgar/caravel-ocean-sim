// Muscle routes round the real bones.
//
// A muscle line's route in any posture is found as a taut string: its two attachments ride their bones, the string
// between them may not enter bone (signed distance to the BodyParts3D bones, scripts/build-human-bone-occupancy.py),
// and it shortens as far as that and its fascia allow. Fascia: the muscle's bed is the course its flesh takes over the
// bones in the anatomical posture, carried by those bones; the string is held, weakly, to the nearest part of that bed
// and slides freely along it (a tendon slides in its tunnel as the muscle lengthens), so it cannot slip round a bone
// end or out of its groove, while it may still lift off where it is pulled straight. FASCIA is the length over which
// the string can deviate from its bed; in the sheaths of the hand and foot it is held five times more closely.
// The kneecap: the quadriceps' lines end on it, and it is not fixed to either bone. It lies in the groove of the femur
// (the plane it lies in at rest), bridging the two condyles at the clearance from bone it has at rest, at the length
// of the patellar ligament (which does not stretch) from the tibial tuberosity. Its place is found from those three
// measured things in every posture, so all four heads pull on one kneecap; the line's length is the string to it plus
// the ligament.
// The route's length, as a function of the joints it crosses, is what the physics uses (build-human-routes.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { HB_LS, HB_XS, HB_PS, HB_BS } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';

export const ROUTE_SPACING = 0.01, ROUTE_CLEAR = 0.003, FASCIA = 0.03, SHEATH = 0.006;
const FAR = 0.07;

export function createRouteSolver(root, body, json, opts = {}) {
  const L = body.layout, M = body.data, fascia = opts.fascia || FASCIA;
  const occ = JSON.parse(fs.readFileSync(path.join(root, 'assets/crew/human-body/bone-occupancy-male.json'), 'utf8'));
  const raw = fs.readFileSync(path.join(root, 'assets/crew/human-body/bone-occupancy-male.bin')), sdf = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)), PITCH = occ.pitch, UNIT = occ.unit;
  const segOfBody = new Int32Array(L.NB).fill(-1); body.segBody.forEach((b, si) => { segOfBody[b] = si; });
  const sheathed = (b) => /^(hand|thumb|index|middle|ring|pinky|foot|ball)/.test(json.segments[segOfBody[b]].name);

  // Signed distance (m) from a point in body b's rest frame (centre already added) to that body's bone, trilinear.
  // cageOn: whether the rib cage counts as solid for the line in hand (see prepare).
  let cageOn = false;
  const local = (b, lx, ly, lz) => {
    const g0 = occ.segments[segOfBody[b]]; if (!g0) return FAR;
    const v = grid(g0, lx, ly, lz);
    return cageOn && g0.cage ? Math.min(v, grid(g0.cage, lx, ly, lz)) : v;
  };
  const grid = (g, lx, ly, lz) => {
    const fx = lx / PITCH - g.origin[0], fy = ly / PITCH - g.origin[1], fz = lz / PITCH - g.origin[2];
    const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
    if (i < 0 || j < 0 || k < 0 || i + 1 >= g.dims[0] || j + 1 >= g.dims[1] || k + 1 >= g.dims[2]) return FAR;
    const tx = fx - i, ty = fy - j, tz = fz - k, d1 = g.dims[1], d2 = g.dims[2], o = g.offset + (i * d1 + j) * d2 + k;
    const c00 = sdf[o] * (1 - tz) + sdf[o + 1] * tz, c01 = sdf[o + d2] * (1 - tz) + sdf[o + d2 + 1] * tz;
    const c10 = sdf[o + d1 * d2] * (1 - tz) + sdf[o + d1 * d2 + 1] * tz, c11 = sdf[o + d1 * d2 + d2] * (1 - tz) + sdf[o + d1 * d2 + d2 + 1] * tz;
    return Math.min(FAR, UNIT * ((c00 * (1 - ty) + c01 * ty) * (1 - tx) + (c10 * (1 - ty) + c11 * ty) * tx));
  };
  const toLocal = (st, b, x, y, z, out) => {
    const R = st.R_w, r = b * 9, dx = x - st.p_w[b * 3], dy = y - st.p_w[b * 3 + 1], dz = z - st.p_w[b * 3 + 2], c = json.segments[segOfBody[b]].centre;
    out[0] = R[r] * dx + R[r + 3] * dy + R[r + 6] * dz + c[0]; out[1] = R[r + 1] * dx + R[r + 4] * dy + R[r + 7] * dz + c[1]; out[2] = R[r + 2] * dx + R[r + 5] * dy + R[r + 8] * dz + c[2];
  };
  const tl = [0, 0, 0];
  /** Distance from world point to the nearest bone of the chain; sets phi.body. */
  const phi = (st, chain, x, y, z) => {
    let best = FAR; phi.body = -1;
    for (let n = 0; n < chain.length; n++) { const b = chain[n]; toLocal(st, b, x, y, z, tl); const v = local(b, tl[0], tl[1], tl[2]); if (v < best) { best = v; phi.body = b; } }
    return best;
  };
  const grad = (st, b, x, y, z, out) => {
    toLocal(st, b, x, y, z, tl); const lx = tl[0], ly = tl[1], lz = tl[2], h = 0.0015;
    const gx = local(b, lx + h, ly, lz) - local(b, lx - h, ly, lz), gy = local(b, lx, ly + h, lz) - local(b, lx, ly - h, lz), gz = local(b, lx, ly, lz + h) - local(b, lx, ly, lz - h);
    const R = st.R_w, r = b * 9, n = Math.hypot(gx, gy, gz) || 1;
    out[0] = (R[r] * gx + R[r + 1] * gy + R[r + 2] * gz) / n; out[1] = (R[r + 3] * gx + R[r + 4] * gy + R[r + 5] * gz) / n; out[2] = (R[r + 6] * gx + R[r + 7] * gy + R[r + 8] * gz) / n;
  };

  /** The string for muscle line m: closely spaced points, each riding a bone, from the line's own points. */
  function prepare(m) {
    const o = L.M_LINE + m * HB_LS, np = M[o + 5] | 0, p0 = M[o + 6] | 0, nj = M[o + 7] | 0, j0 = M[o + 8] | 0, src = json.muscles[body.lines[m].source];
    const chainSet = new Set();
    const pts = [];
    for (let i = 0; i < np; i++) chainSet.add(M[L.M_PT + (p0 + i) * HB_PS] | 0);
    // A muscle of the shoulder girdle or upper arm passes over the chest: for it the rib cage is a closed solid.
    const cage = [...chainSet].some((bb) => /^(clavicle|upperarm)/.test(json.segments[segOfBody[bb]].name));
    if (cage) occ.segments.forEach((g, si) => { if (g && g.cage) chainSet.add(body.segBody[si]); });
    cageOn = cage;
    for (let x = 0; x < nj; x++) { const jb = M[L.M_LJ + (j0 + x) * HB_XS] | 0; if (segOfBody[jb] >= 0) chainSet.add(jb); let pb = M[L.M_BODY + jb * HB_BS] | 0; while (pb > 0 && segOfBody[pb] < 0) pb = M[L.M_BODY + pb * HB_BS] | 0; if (segOfBody[pb] >= 0) chainSet.add(pb); }
    for (const bb of [...chainSet]) if (!occ.segments[segOfBody[bb]]) chainSet.delete(bb);
    for (let i = 0; i < np; i++) { const po = L.M_PT + (p0 + i) * HB_PS, b = M[po] | 0, c = json.segments[segOfBody[b]].centre; chainSet.add(b); const p = [M[po + 1] + c[0], M[po + 2] + c[1], M[po + 3] + c[2]], strap = src.points[i].strap;
      // A strap (the kneecap): keeps the clearance from bone, at its middle and at both sides, that it has at rest.
      let r = ROUTE_CLEAR, sw = 0, sr = 0, sa = [0, 0, 0], wide = false, fromEnd = 0.024;
      if (strap) {
        const at = (q) => Math.min(...[...chainSet].map((bb) => local(bb, q[0], q[1], q[2])));
        sa = strap.axis; sw = strap.half; wide = !!strap.wide;
        if (wide) {
          r = strap.clear || ROUTE_CLEAR; sr = strap.clear || ROUTE_CLEAR; fromEnd = strap.fromEnd ?? 0.024;
        } else {
          r = Math.max(ROUTE_CLEAR, at(p)); sr = Math.max(0.001, Math.min(at([p[0] + sw * sa[0], p[1] + sw * sa[1], p[2] + sw * sa[2]]), at([p[0] - sw * sa[0], p[1] - sw * sa[1], p[2] - sw * sa[2]])));
        }
      }
      pts.push({ b, p, r, sw, sr, sa, tall: strap ? strap.tall || 0.015 : 0, wide, fromEnd, tie: src.points[i].tie ?? null }); }
    const chain = [...chainSet];
    // A line that ends kneecap, tuberosity: the string runs to the kneecap, whose place is found in each posture.
    let kneecap = null, last = np;
    if (np >= 3 && pts[np - 2].sw > 0 && !pts[np - 2].wide) {
      const k = pts[np - 2], t = pts[np - 1], thigh = pts[np - 3].b, cT = json.segments[segOfBody[thigh]].centre, cC = json.segments[segOfBody[t.b]].centre;
      kneecap = { thigh, calf: t.b, lig: Math.hypot(k.p[0] - t.p[0], k.p[1] - t.p[1], k.p[2] - t.p[2]), clear: k.r, side: k.sr, half: k.sw, tall: k.tall,
        axis: k.sa, at: [k.p[0] - cT[0], k.p[1] - cT[1], k.p[2] - cT[2]], tub: [t.p[0] - cC[0], t.p[1] - cC[1], t.p[2] - cC[2]] };
      last = np - 1; pts[np - 2].b = thigh;
    }
    const nodes = [];
    for (let i = 0; i + 1 < last; i++) {
      const a = pts[i], b = pts[i + 1], d = Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]), n = Math.max(1, Math.ceil(d / ROUTE_SPACING));
      for (let k = i === 0 ? 0 : 1; k <= n; k++) {
        const t = k / n, p = [a.p[0] + (b.p[0] - a.p[0]) * t, a.p[1] + (b.p[1] - a.p[1]) * t, a.p[2] + (b.p[2] - a.p[2]) * t];
        let bb = t < 0.5 ? a.b : b.b;
        if (a.b !== b.b && k > 0 && k < n) {   // between two bones: the one whose surface is nearer in the rest posture
          const da = local(a.b, p[0], p[1], p[2]), db = local(b.b, p[0], p[1], p[2]);
          if (da < FAR || db < FAR) bb = da <= db ? a.b : b.b;
        }
        const c = json.segments[segOfBody[bb]].centre;
        let off = FAR; for (const cb of chainSet) off = Math.min(off, local(cb, p[0], p[1], p[2]));
        // A free tendon: where the string crosses from one bone-hugging point to the next bone and lies clear of every
        // bone (10 mm or more, as the Achilles tendon does behind the ankle), neither bone carries its course. When
        // either endpoint itself sits in soft tissue clear of bone (abdominal wall / hyoid fascia), keep the fascia
        // bed continuous rather than creating isolated single-node tie spikes amidst free nodes.
        let offA = FAR, offB = FAR;
        for (const cb of chainSet) { offA = Math.min(offA, local(cb, a.p[0], a.p[1], a.p[2])); offB = Math.min(offB, local(cb, b.p[0], b.p[1], b.p[2])); }
        const baseTie = sheathed(bb) ? SHEATH : fascia;
        const tA = a.tie ?? baseTie, tB = b.tie ?? baseTie;
        const hasLocalTie = a.tie != null || b.tie != null;
        const localTie = hasLocalTie ? ((1 - t) * tA + t * tB) : baseTie;
        const free = !hasLocalTie && a.b !== b.b && k > 0 && k < n && off >= 0.01 && (i === 0 || offA < 0.04) && (i + 1 === last - 1 || offB < 0.04);
        nodes.push({ b: bb, l: [p[0] - c[0], p[1] - c[1], p[2] - c[2]], tie: free ? Infinity : localTie });
      }
    }
    const N = nodes.length;
    const wp = pts.find((q) => q.wide);
    const strap = wp ? { sb: wp.b, sa: wp.sa, sw: wp.sw, sr: wp.sr, r: wp.r, tall: wp.tall, fromEnd: wp.fromEnd } : null;
    const tieArr = Float64Array.from(nodes.map((n) => n.tie));
    const invTie2 = Float64Array.from(tieArr, (v) => (Number.isFinite(v) ? 1 / (v * v) : 0));
    return { m, N, chain, nodes, strap, kneecap, cage, body: Int32Array.from(nodes.map((n) => n.b)), l: Float64Array.from(nodes.flatMap((n) => n.l)), r: new Float64Array(N).fill(ROUTE_CLEAR), tie: tieArr, invTie2, isStrap: new Uint8Array(N), sw: new Float64Array(N), near: new Int32Array(N),
      s: new Float64Array(N * 3), x: new Float64Array(N * 3) };
  }

  const g3 = [0, 0, 0];
  /**
   * Where the kneecap lies in the present posture: in the femur's groove plane (through its rest place, across the
   * hinge), on the circle of the patellar ligament's length round the tibial tuberosity, where its clearance from the
   * femur (middle, and both sides half a kneecap's width out) is what it is at rest; of the places that satisfy this,
   * the one nearest its previous posture's place on the femur (refLocal, falling back to rest).
   */
  function kneecapAt(st, k, refLocal) {
    const R = st.R_w, P = st.p_w, qt = k.thigh * 9, qc = k.calf * 9, w = (q, v) => [R[q] * v[0] + R[q + 1] * v[1] + R[q + 2] * v[2], R[q + 3] * v[0] + R[q + 4] * v[1] + R[q + 5] * v[2], R[q + 6] * v[0] + R[q + 7] * v[1] + R[q + 8] * v[2]];
    const ax = w(qt, k.axis), rest = w(qt, k.at).map((v, i) => v + P[k.thigh * 3 + i]), tubW = w(qc, k.tub).map((v, i) => v + P[k.calf * 3 + i]);
    const ref = refLocal ? w(qt, refLocal).map((v, i) => v + P[k.thigh * 3 + i]) : rest;
    // Circle centre: the tuberosity brought into the groove plane; its radius shrinks by the tuberosity's offset from that plane.
    const off = (tubW[0] - rest[0]) * ax[0] + (tubW[1] - rest[1]) * ax[1] + (tubW[2] - rest[2]) * ax[2], c = tubW.map((v, i) => v - off * ax[i]), rad = Math.sqrt(Math.max(1e-6, k.lig * k.lig - off * off));
    // In-plane basis: u toward the thigh's rest kneecap place from the circle centre, v across it.
    let u = rest.map((v, i) => v - c[i]); const ul = Math.hypot(...u) || 1; u = u.map((v) => v / ul);
    const v = [ax[1] * u[2] - ax[2] * u[1], ax[2] * u[0] - ax[0] * u[2], ax[0] * u[1] - ax[1] * u[0]];
    const chain = [k.thigh];
    const gap = (a) => {
      const p = [c[0] + rad * (Math.cos(a) * u[0] + Math.sin(a) * v[0]), c[1] + rad * (Math.cos(a) * u[1] + Math.sin(a) * v[1]), c[2] + rad * (Math.cos(a) * u[2] + Math.sin(a) * v[2])];
      const g = Math.min(phi(st, chain, p[0], p[1], p[2]) - k.clear, phi(st, chain, p[0] + k.half * ax[0], p[1] + k.half * ax[1], p[2] + k.half * ax[2]) - k.side, phi(st, chain, p[0] - k.half * ax[0], p[1] - k.half * ax[1], p[2] - k.half * ax[2]) - k.side);
      return [g, p];
    };
    let best = null, bestF = -Infinity, prev = gap(-Math.PI)[0];
    const STEPS = 180;
    for (let n = 1; n <= STEPS; n++) {
      const a1 = -Math.PI + 2 * Math.PI * n / STEPS, g1 = gap(a1)[0];
      if ((prev < 0) !== (g1 < 0)) {
        let lo = a1 - 2 * Math.PI / STEPS, hi = a1, glo = prev;
        for (let it = 0; it < 24; it++) { const mid = 0.5 * (lo + hi), gm = gap(mid)[0]; if ((gm < 0) === (glo < 0)) { lo = mid; glo = gm; } else hi = mid; }
        const p = gap(0.5 * (lo + hi))[1], f = -Math.hypot(p[0] - ref[0], p[1] - ref[1], p[2] - ref[2]);
        if (f > bestF) { bestF = f; best = p; }
      }
      prev = g1;
    }
    return best || ref;
  }
  /**
   * Solves the string in the state's present posture (kinematics current). `warm` is an earlier solution's offsets
   * from the bed (per point, in its bone's frame), which keeps the string on the same side of every bone as the
   * posture is moved step by step from the anatomical one. Returns { length, depth (deepest point inside bone, m),
   * clash (how far the posture drives the muscle's bed on one bone into another, m), offsets }; the path is in line.x.
   */
  function solve(st, line, warm) {
    const { N, chain, s, x, r, tie } = line, R = st.R_w, P = st.p_w;
    cageOn = line.cage;
    for (let i = 0; i < N; i++) {
      const b = line.body[i], q = b * 9, lx = line.l[i * 3], ly = line.l[i * 3 + 1], lz = line.l[i * 3 + 2];
      s[i * 3] = P[b * 3] + R[q] * lx + R[q + 1] * ly + R[q + 2] * lz; s[i * 3 + 1] = P[b * 3 + 1] + R[q + 3] * lx + R[q + 4] * ly + R[q + 5] * lz; s[i * 3 + 2] = P[b * 3 + 2] + R[q + 6] * lx + R[q + 7] * ly + R[q + 8] * lz;
      let dx = 0, dy = 0, dz = 0;
      if (warm) { const wx = warm[i * 3], wy = warm[i * 3 + 1], wz = warm[i * 3 + 2]; dx = R[q] * wx + R[q + 1] * wy + R[q + 2] * wz; dy = R[q + 3] * wx + R[q + 4] * wy + R[q + 5] * wz; dz = R[q + 6] * wx + R[q + 7] * wy + R[q + 8] * wz; }
      x[i * 3] = s[i * 3] + dx; x[i * 3 + 1] = s[i * 3 + 1] + dy; x[i * 3 + 2] = s[i * 3 + 2] + dz;
    }
    // The quadriceps tendon: the last stretch of the string before the kneecap (one and a half kneecap heights) lies in
    // the groove plane with it, since the tendon joins the kneecap's upper edge from above and cannot come at it
    // round the side of a condyle. kq: the plane's normal and a point of it.
    let kq = null, kpLocal = null;
    if (line.kneecap) {
      const k = line.kneecap, p = kneecapAt(st, k, warm && warm.kp), q = k.thigh * 9; s[N * 3 - 3] = p[0]; s[N * 3 - 2] = p[1]; s[N * 3 - 1] = p[2];
      const dx = p[0] - P[k.thigh * 3], dy = p[1] - P[k.thigh * 3 + 1], dz = p[2] - P[k.thigh * 3 + 2];
      kpLocal = [R[q] * dx + R[q + 3] * dy + R[q + 6] * dz, R[q + 1] * dx + R[q + 4] * dy + R[q + 7] * dz, R[q + 2] * dx + R[q + 5] * dy + R[q + 8] * dz];
      kq = { n: [R[q] * k.axis[0] + R[q + 1] * k.axis[1] + R[q + 2] * k.axis[2], R[q + 3] * k.axis[0] + R[q + 4] * k.axis[1] + R[q + 5] * k.axis[2], R[q + 6] * k.axis[0] + R[q + 7] * k.axis[1] + R[q + 8] * k.axis[2]], p, reach: 3 * k.tall };
    }
    x[0] = s[0]; x[1] = s[1]; x[2] = s[2]; x[N * 3 - 3] = s[N * 3 - 3]; x[N * 3 - 2] = s[N * 3 - 2]; x[N * 3 - 1] = s[N * 3 - 1];
    const sp = line.strap, near = line.near, isStrap = line.isStrap;
    for (let i = 0; i < N; i++) near[i] = i;
    let sax = 0, say = 0, saz = 0;
    if (sp) { const q = sp.sb * 9; sax = R[q] * sp.sa[0] + R[q + 1] * sp.sa[1] + R[q + 2] * sp.sa[2]; say = R[q + 3] * sp.sa[0] + R[q + 4] * sp.sa[1] + R[q + 5] * sp.sa[2]; saz = R[q + 6] * sp.sa[0] + R[q + 7] * sp.sa[1] + R[q + 8] * sp.sa[2]; }
    const push = (i) => {
      for (let k = 0; k < 3; k++) {
        let px = x[i * 3], py = x[i * 3 + 1], pz = x[i * 3 + 2];
        let d = r[i] - phi(st, chain, px, py, pz), hb = phi.body;
        if (isStrap[i]) {
          for (const sg of [-1, 1]) { const qx = x[i * 3] + sg * sp.sw * sax, qy = x[i * 3 + 1] + sg * sp.sw * say, qz = x[i * 3 + 2] + sg * sp.sw * saz, dd = line.sw[i] * sp.sr - phi(st, chain, qx, qy, qz); if (dd > d && phi.body >= 0) { d = dd; hb = phi.body; px = qx; py = qy; pz = qz; } }
        }
        if (d <= 0 || hb < 0) return;
        grad(st, hb, px, py, pz, g3);
        x[i * 3] += d * g3[0]; x[i * 3 + 1] += d * g3[1]; x[i * 3 + 2] += d * g3[2];
      }
    };
    // Nearest point of the bed (the polyline s) to string point i, searched round where it was nearest last time.
    // Linearly interpolates invTie2 along the winning segment so fascia stiffness never steps discontinuously when
    // the closest point crosses a node boundary between free and tethered spans.
    const t3 = [0, 0, 0], invTie2 = line.invTie2;
    let bedIt2 = 0;
    const bed = (i) => {
      const px = x[i * 3], py = x[i * 3 + 1], pz = x[i * 3 + 2]; let best = Infinity, bi = near[i];
      for (let e = Math.max(0, near[i] - 3); e <= Math.min(N - 2, near[i] + 3); e++) {
        const a = e * 3, ux = s[a + 3] - s[a], uy = s[a + 4] - s[a + 1], uz = s[a + 5] - s[a + 2], uu = ux * ux + uy * uy + uz * uz || 1e-12;
        const t = Math.max(0, Math.min(1, ((px - s[a]) * ux + (py - s[a + 1]) * uy + (pz - s[a + 2]) * uz) / uu));
        const cx = s[a] + ux * t, cy = s[a + 1] + uy * t, cz = s[a + 2] + uz * t, d = (px - cx) * (px - cx) + (py - cy) * (py - cy) + (pz - cz) * (pz - cz);
        if (d < best) { best = d; bi = t > 0.5 ? e + 1 : e; t3[0] = cx; t3[1] = cy; t3[2] = cz; bedIt2 = (1 - t) * invTie2[e] + t * invTie2[e + 1]; }
      }
      near[i] = Math.min(N - 2, bi);
    };
    const W = 1.5;
    for (let it = 0; it < (opts.sweeps || 6000); it++) {
      if (sp && (it & 7) === 0) {   // which points of the string are the strap now
        let len = 0; for (let i = 0; i + 1 < N; i++) len += Math.hypot(x[i * 3 + 3] - x[i * 3], x[i * 3 + 4] - x[i * 3 + 1], x[i * 3 + 5] - x[i * 3 + 2]);
        const h = len / (N - 1);
        // Full clearance over the middle of the strap, easing to the bare string's over half its height either side.
        for (let i = 0; i < N; i++) { const u = Math.abs((N - 1 - i) * h - sp.fromEnd) / sp.tall, w = u <= 0.5 ? 1 : u >= 1.5 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * (u - 0.5)); line.sw[i] = w; isStrap[i] = w > 0 ? 1 : 0; r[i] = ROUTE_CLEAR + (sp.r - ROUTE_CLEAR) * w; }
      }
      let moved = 0;
      for (let n = 1; n < N - 1; n++) {
        const i = it & 1 ? N - 1 - n : n, a = (i - 1) * 3, c = (i + 1) * 3, e = i * 3;
        const h = 0.5 * (Math.hypot(x[c] - x[e], x[c + 1] - x[e + 1], x[c + 2] - x[e + 2]) + Math.hypot(x[a] - x[e], x[a + 1] - x[e + 1], x[a + 2] - x[e + 2])) || ROUTE_SPACING;
        const ox = x[e], oy = x[e + 1], oz = x[e + 2];
        bed(i);
        const k = h * h * bedIt2;
        // The bed holds the string sideways only: along its own course the string slides freely.
        let ux = x[c] - x[a], uy = x[c + 1] - x[a + 1], uz = x[c + 2] - x[a + 2]; const un = Math.hypot(ux, uy, uz) || 1; ux /= un; uy /= un; uz /= un;
        let gx = t3[0] - ox, gy = t3[1] - oy, gz = t3[2] - oz; const al = gx * ux + gy * uy + gz * uz; gx += ox - al * ux; gy += oy - al * uy; gz += oz - al * uz;
        x[e] = ox + W * ((x[a] + x[c] + k * gx) / (2 + k) - ox); x[e + 1] = oy + W * ((x[a + 1] + x[c + 1] + k * gy) / (2 + k) - oy); x[e + 2] = oz + W * ((x[a + 2] + x[c + 2] + k * gz) / (2 + k) - oz);
        if (kq) {
          const u = (N - 1 - i) * h / kq.reach, w = u <= 0.5 ? 1 : u >= 1 ? 0 : 0.5 + 0.5 * Math.cos(2 * Math.PI * (u - 0.5));
          if (w > 0) { const off = w * ((x[e] - kq.p[0]) * kq.n[0] + (x[e + 1] - kq.p[1]) * kq.n[1] + (x[e + 2] - kq.p[2]) * kq.n[2]); x[e] -= off * kq.n[0]; x[e + 1] -= off * kq.n[1]; x[e + 2] -= off * kq.n[2]; }
        }
        push(i);
        moved = Math.max(moved, Math.abs(x[e] - ox), Math.abs(x[e + 1] - oy), Math.abs(x[e + 2] - oz));
      }
      if (moved < (opts.tol || 2e-7)) break;
    }
    // Is the posture itself impossible for this muscle: is the bed of its flesh on one bone driven inside another?
    let clash = 0;
    for (let i = 2; i < N - 2; i++) for (let n = 0; n < chain.length; n++) { const b = chain[n]; if (b === line.body[i]) continue; toLocal(st, b, s[i * 3], s[i * 3 + 1], s[i * 3 + 2], tl); clash = Math.max(clash, -local(b, tl[0], tl[1], tl[2])); }
    let length = 0, depth = 0;
    for (let i = 0; i + 1 < N; i++) {
      const a = i * 3; length += Math.hypot(x[a + 3] - x[a], x[a + 4] - x[a + 1], x[a + 5] - x[a + 2]);
      if (i > 0 && i < N - 2) depth = Math.max(depth, -phi(st, chain, 0.5 * (x[a] + x[a + 3]), 0.5 * (x[a + 1] + x[a + 4]), 0.5 * (x[a + 2] + x[a + 5])));
      if (i > 1) depth = Math.max(depth, -phi(st, chain, x[a], x[a + 1], x[a + 2]));
    }
    const offsets = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const b = line.body[i], q = b * 9, dx = x[i * 3] - s[i * 3], dy = x[i * 3 + 1] - s[i * 3 + 1], dz = x[i * 3 + 2] - s[i * 3 + 2];
      offsets[i * 3] = R[q] * dx + R[q + 3] * dy + R[q + 6] * dz; offsets[i * 3 + 1] = R[q + 1] * dx + R[q + 4] * dy + R[q + 7] * dz; offsets[i * 3 + 2] = R[q + 2] * dx + R[q + 5] * dy + R[q + 8] * dz;
    }
    if (kpLocal) offsets.kp = kpLocal;
    if (line.kneecap) length += line.kneecap.lig;
    return { length, depth, clash, offsets };
  }
  /** The line's own points joined by straight runs (the model before routes were solved), measured the same way. */
  function straight(st, line) {
    cageOn = false;
    const o = L.M_LINE + line.m * HB_LS, np = M[o + 5] | 0, p0 = M[o + 6] | 0, R = st.R_w, P = st.p_w, pts = [];
    for (let i = 0; i < np; i++) { const po = L.M_PT + (p0 + i) * HB_PS, b = M[po] | 0, q = b * 9, lx = M[po + 1], ly = M[po + 2], lz = M[po + 3]; pts.push([P[b * 3] + R[q] * lx + R[q + 1] * ly + R[q + 2] * lz, P[b * 3 + 1] + R[q + 3] * lx + R[q + 4] * ly + R[q + 5] * lz, P[b * 3 + 2] + R[q + 6] * lx + R[q + 7] * ly + R[q + 8] * lz]); }
    let total = 0; for (let i = 0; i + 1 < np; i++) total += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1], pts[i + 1][2] - pts[i][2]);
    let at = 0, depth = 0;
    for (let i = 0; i + 1 < np; i++) {
      const a = pts[i], b = pts[i + 1], d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), n = Math.max(1, Math.ceil(d / 0.002));
      for (let k = 0; k < n; k++) { const t = (k + 0.5) / n, al = at + d * t; if (al < 0.02 || al > total - 0.02) continue; depth = Math.max(depth, -phi(st, line.chain, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)); }
      at += d;
    }
    return { length: total, depth, clash: 0 };
  }

  // Points well inside each bone, to tell when a posture drives one bone into another.
  const core = new Map();
  const coreOf = (b) => {
    if (!core.has(b)) {
      const g = occ.segments[segOfBody[b]], c = json.segments[segOfBody[b]].centre, pts = [];
      if (g) for (let n = 0, step = Math.max(1, Math.floor(g.bytes / 6000)); n < g.bytes; n += step) if (sdf[g.offset + n] * UNIT <= -0.004) { const k = n % g.dims[2], j = ((n - k) / g.dims[2]) % g.dims[1], i = ((n - k) / g.dims[2] - j) / g.dims[1]; pts.push((i + g.origin[0]) * PITCH - c[0], (j + g.origin[1]) * PITCH - c[1], (k + g.origin[2]) * PITCH - c[2]); }
      core.set(b, Float64Array.from(pts));
    }
    return core.get(b);
  };
  /** How deep (m) the posture drives the inside of one of the line's bones into another of them. */
  function boneClash(st, line) {
    // For a shoulder muscle the rib cage counts: an arm driven into the chest is an impossible posture. (The cage
    // segments' own solids overlap one another, so only the other bones are tested against them.)
    cageOn = line.cage;
    const R = st.R_w, P = st.p_w; let worst = 0;
    for (const a of line.chain) {
      if (line.cage && occ.segments[segOfBody[a]].cage) continue;
      const pts = coreOf(a), q = a * 9;
      for (let i = 0; i < pts.length; i += 3) {
        const x = P[a * 3] + R[q] * pts[i] + R[q + 1] * pts[i + 1] + R[q + 2] * pts[i + 2], y = P[a * 3 + 1] + R[q + 3] * pts[i] + R[q + 4] * pts[i + 1] + R[q + 5] * pts[i + 2], z = P[a * 3 + 2] + R[q + 6] * pts[i] + R[q + 7] * pts[i + 1] + R[q + 8] * pts[i + 2];
        for (const b of line.chain) { if (b === a) continue; toLocal(st, b, x, y, z, tl); const v = -local(b, tl[0], tl[1], tl[2]); if (v > worst) worst = v; }
      }
    }
    return worst;
  }
  const isDistal = (b, jb) => {
    let cur = b;
    while (cur > 0) { if (cur === jb) return true; cur = M[L.M_BODY + cur * HB_BS] | 0; }
    return cur === jb;
  };
  /**
   * The furthest the solved string (line.x) lies from the axis of joint body jb WHERE IT CROSSES THAT JOINT: a
   * muscle's leverage at a joint can never exceed this, which is how a route that has snapped across a bone is told
   * from a true one. Measuring only the crossing span (and nodes nearest the joint origin) prevents far attachments
   * on multi-joint muscles (e.g. hip end of a hamstring) from inflating the cap to ~480 mm and hiding snaps.
   */
  function reach(st, line, jb) {
    const bo = L.M_BODY + jb * HB_BS, R = st.R_w, q = jb * 9, ax = M[bo + 4], ay = M[bo + 5], az = M[bo + 6];
    const wx = R[q] * ax + R[q + 1] * ay + R[q + 2] * az, wy = R[q + 3] * ax + R[q + 4] * ay + R[q + 5] * az, wz = R[q + 6] * ax + R[q + 7] * ay + R[q + 8] * az;
    const ox = st.p_w[jb * 3], oy = st.p_w[jb * 3 + 1], oz = st.p_w[jb * 3 + 2];
    const perpAt = (i) => { const dx = line.x[i * 3] - ox, dy = line.x[i * 3 + 1] - oy, dz = line.x[i * 3 + 2] - oz, al = dx * wx + dy * wy + dz * wz; return Math.hypot(dx - al * wx, dy - al * wy, dz - al * wz); };
    let iNear = 0, nearD = Infinity;
    for (let i = 0; i < line.N; i++) {
      const d = Math.hypot(line.x[i * 3] - ox, line.x[i * 3 + 1] - oy, line.x[i * 3 + 2] - oz);
      if (d < nearD) { nearD = d; iNear = i; }
    }
    let far = 0.012;
    const includeSpan = (center, halfWin) => {
      for (let k = Math.max(0, center - halfWin); k <= Math.min(line.N - 1, center + halfWin); k++) far = Math.max(far, perpAt(k));
    };
    includeSpan(iNear, 5);
    for (let i = 0; i + 1 < line.N; i++) {
      if (isDistal(line.body[i], jb) !== isDistal(line.body[i + 1], jb)) {
        const d = Math.hypot(line.x[i * 3] - ox, line.x[i * 3 + 1] - oy, line.x[i * 3 + 2] - oz);
        if (d <= nearD + 0.10) includeSpan(i, 5);
      }
    }
    if (line.kneecap && isDistal(line.kneecap.calf, jb) && !isDistal(line.kneecap.thigh, jb)) far = Math.max(far, perpAt(line.N - 1));
    return far;
  }
  return { prepare, solve, phi, straight, boneClash, reach };
}

/** Sets the state to joint angles q (pelvis lifted clear of the floor) with kinematics current. */
export function routePose(st, q) { sim.resetHumanState(st, { q, y: 2 }); sim.kinematics(st); }
