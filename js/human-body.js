// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The musculoskeletal human body as the solvers see it. Reads assets/crew/human-body/body-*.json (measured from the
// game's rig, its 206-bone skeleton and the BodyParts3D scan by scripts/build-human-body.py) and lays it out as one
// flat table used unchanged by the CPU solver (js/human-body-sim.js) and the GPU solver (js/wgsl/human-body-physics.js):
//   bodies    one per joint degree of freedom, in a tree; a segment's mass rides the last of its joint's bodies
//   joints    range, end-stop and disc stiffness, damping
//   contacts  skin points with the depth of tissue over bone beneath them
//   lines     muscle lines of action: points fixed to bodies, strength, fibre and tendon length
//   groups    one excitation per muscle (all its lines)
const HB_GRAV = 9.80665;

export const HB_BS = 48;   // body: parent, offset[3], axis[3], mass, com[3], segment, I6[36]
export const HB_JS = 8;    // joint: min, max, stop stiffness, armature, disc stiffness, damping, segment, pad
export const HB_CS = 16;   // contact: body, l[3], radius, ks, kb, hs, cn, kt, ctD, isFoot, isToe, isPalm, side, isHand
export const HB_LS = 14;   // line: group, fmax, fibre, tendon, cos(pennation), nPoints, firstPoint, nJoints, firstJoint, fibres' share of stretch, 1 muscle / 0 ligament, route base length, first route joint, route joints (0: length from the points)
export const HB_GS = 8;    // route joint: number of angles, which of the line's joints each is (3), lattice size along each (3), where its table starts in the data
export const HB_PS = 4;    // point: body, local[3]
export const HB_XS = 2;    // line joint: body whose joint the line spans, bitmask of the line's points beyond that joint
export const HB_CAPS = 8;  // volumetric flesh+muscle self-collision capsule: body, a[3], b[3], radius
export const HB_PAIRS = 2; // non-adjacent capsule pair: capA, capB
export const HB_SEGS = 9;  // per-segment morph metadata: centre[3], fBone, fMuscle, fFat, firstBody, segBody, parentSeg
export const HB_CAPM = 2;  // per-capsule morph metadata: segIdx, regionTag (0=head, 1=arm/hand, 2=torso/pelvis, 3=leg/foot)
export const HB_MAX_POINTS = 20;

/**
 * A muscle route's length over one joint (js/human-body.js packs these; scripts/build-human-routes.mjs solves them):
 * a lattice of n[0] x n[1] x n[2] control values over the joint's one to three angles, each angle's range mapped to
 * 0..n-1 (n at least 3), read as a quadratic B-spline, so the length and its slopes (the muscle's leverage) are
 * continuous.
 * t: lattice coordinate of each angle (clamped here to the range). Writes the length's slope per lattice unit of each
 * angle into d and returns the length. The GPU solver's routeSpline (js/wgsl/human-body-physics.js) is the same.
 */
export function humanRouteSpline(table, off, nd, n, t, d) {
  const idx = [0, 0, 0, 0, 0, 0, 0, 0, 0], w = [1, 0, 0, 1, 0, 0, 1, 0, 0], dw = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let k = 0; k < nd; k++) {
    const tk = Math.max(0, Math.min(n[k] - 1, t[k])), i = Math.min(n[k] - 1, Math.floor(tk + 0.5)), f = tk - i;
    idx[k * 3] = Math.max(0, i - 1); idx[k * 3 + 1] = i; idx[k * 3 + 2] = Math.min(n[k] - 1, i + 1);
    w[k * 3] = 0.5 * (0.5 - f) * (0.5 - f); w[k * 3 + 1] = 0.75 - f * f; w[k * 3 + 2] = 0.5 * (0.5 + f) * (0.5 + f);
    dw[k * 3] = f - 0.5; dw[k * 3 + 1] = -2 * f; dw[k * 3 + 2] = f + 0.5;
    // At either end of the range the lattice is carried on in a straight line (the value one step outside is
    // 2 * last - the one before), so the slope at the end of a joint's range is the true one, not half of it.
    if (i === 0) { w[k * 3 + 2] -= w[k * 3]; w[k * 3] *= 2; dw[k * 3 + 2] -= dw[k * 3]; dw[k * 3] *= 2; }
    if (i === n[k] - 1) { w[k * 3] -= w[k * 3 + 2]; w[k * 3 + 2] *= 2; dw[k * 3] -= dw[k * 3 + 2]; dw[k * 3 + 2] *= 2; }
  }
  const n1 = nd > 1 ? n[1] : 1, n2 = nd > 2 ? n[2] : 1, e1 = nd > 1 ? 3 : 1, e2 = nd > 2 ? 3 : 1;
  let v = 0; d[0] = 0; d[1] = 0; d[2] = 0;
  for (let a = 0; a < 3; a++) for (let b = 0; b < e1; b++) for (let c = 0; c < e2; c++) {
    const y = table[off + (idx[a] * n1 + (nd > 1 ? idx[3 + b] : 0)) * n2 + (nd > 2 ? idx[6 + c] : 0)];
    const wa = w[a], wb = nd > 1 ? w[3 + b] : 1, wc = nd > 2 ? w[6 + c] : 1;
    v += y * wa * wb * wc; d[0] += y * dw[a] * wb * wc;
    if (nd > 1) d[1] += y * wa * dw[3 + b] * wc;
    if (nd > 2) d[2] += y * wa * wb * dw[6 + c];
  }
  return v;
}

export function buildHumanBody(json) {
  const segs = json.segments;
  const bodies = [], joints = [];
  const segBody = new Array(segs.length); // last body of each segment
  const segFirstBody = new Array(segs.length); // first DOF body of each segment (carries offset from parent)
  bodies.push({ parent: -1, offset: [0, 0, 0], axis: [0, 0, 0], seg: 0, name: 'pelvis' });
  segBody[0] = 0;
  segFirstBody[0] = 0;
  for (let si = 1; si < segs.length; si++) {
    const s = segs[si], ps = segs[s.parent];
    let parent = segBody[s.parent];
    segFirstBody[si] = bodies.length;
    s.dofs.forEach((d, k) => {
      const offset = k === 0 ? [s.centre[0] - ps.centre[0], s.centre[1] - ps.centre[1], s.centre[2] - ps.centre[2]] : [0, 0, 0];
      bodies.push({ parent, offset, axis: d.axis, seg: si, name: `${s.name}.${d.name}` });
      joints.push({ name: `${s.name}.${d.name}`, min: d.min, max: d.max, seg: si, ...s.passive });
      parent = bodies.length - 1;
    });
    segBody[si] = parent;
  }
  const NB = bodies.length, NJ = NB - 1;
  const ancestor = (a, b) => { for (let x = b; x >= 0; x = bodies[x].parent) if (x === a) return true; return false; };
  const contacts = [];
  segs.forEach((s, si) => {
    const body = segBody[si], side = s.name.endsWith('_l') ? 1 : (s.name.endsWith('_r') ? -1 : 0);
    const foot = /^(foot|ball)_/.test(s.name), hand = /^(hand|index|middle|ring|pinky|thumb)/.test(s.name);
    for (const c of s.contacts) {
      const ks = 1.0e4 * Math.max(0.3, Math.min(2.0, c.area / 0.012)) * (foot ? 3.0 : 1.0);
      contacts.push({
        body, l: [c.p[0] - s.centre[0], c.p[1] - s.centre[1], c.p[2] - s.centre[2]], radius: c.radius,
        ks, kb: 30 * ks, hs: Math.max(0.003, Math.min(0.03, c.depth)), cn: 0.062 * ks, kt: 0.667 * ks, ctD: 0.0343 * ks,
        isFoot: foot ? 1 : 0, isToe: s.name.startsWith('ball_') ? 1 : 0, isPalm: hand && c.normal[1] < 0.5 ? 1 : 0,   // every hand contact but those on the back of the hand or fingers (tips and edges bear weight as the palm does)
         isHand: hand ? 1 : 0, side, seg: si,
      });
    }
  });
  const groupIdx = new Map(), groups = [];
  const lines = [], points = [], lineJoints = [], routeJoints = [];
  let routeCells = 0;
  // Muscles first, each muscle's lines together (the solvers walk a muscle's lines as one run), ligaments last.
  const ordered = json.muscles.map((m, i) => [m, i]).sort((x, y) => (x[0].ligament ? 1 : 0) - (y[0].ligament ? 1 : 0) || (x[0].name < y[0].name ? -1 : x[0].name > y[0].name ? 1 : x[1] - y[1])).map(([m]) => m);
  for (const m of ordered) {
    // A ligament has no fibres to excite: it joins no muscle group and gets no place in the policy's output.
    if (!m.ligament && !groupIdx.has(m.name)) { groupIdx.set(m.name, groups.length); groups.push({ name: m.name, side: m.side, lines: 0, fmax: 0 }); }
    const g = m.ligament ? 0 : groupIdx.get(m.name);
    const pts = m.points.slice(0, HB_MAX_POINTS).map((p) => ({ body: segBody[p.seg], l: [p.p[0] - segs[p.seg].centre[0], p.p[1] - segs[p.seg].centre[1], p.p[2] - segs[p.seg].centre[2]] }));
    // Joints the line spans: every body on the tree path between two consecutive points.
    const span = new Set();
    for (let i = 0; i + 1 < pts.length; i++) {
      let a = pts[i].body, b = pts[i + 1].body;
      while (a !== b) { if (a > b) { span.add(a); a = bodies[a].parent; } else { span.add(b); b = bodies[b].parent; } }
    }
    if (span.size === 0) continue;
    const firstJoint = lineJoints.length;
    for (const jb of [...span].sort((x, y) => x - y)) {
      let mask = 0;
      pts.forEach((p, i) => { if (ancestor(jb, p.body)) mask |= 1 << i; });
      lineJoints.push({ body: jb, mask });
    }
    // The line's solved route (scripts/build-human-routes.mjs): its length at rest and, per joint it crosses, a
    // lattice of how that joint changes it. A line without one (a ligament) takes its length from its points.
    let firstRoute = 0, nRoute = 0;
    if (m.route) {
      const order = [...span].sort((x, y) => x - y).map((jb) => joints[jb - 1].name);
      firstRoute = routeJoints.length; nRoute = m.route.groups.length;
      for (const gr of m.route.groups) { routeJoints.push({ x: gr.joints.map((n) => order.indexOf(n)), n: gr.n, table: gr.table, cell: routeCells }); routeCells += gr.table.length; if (gr.joints.some((n) => !order.includes(n))) throw new Error(`route of ${m.name} names a joint the line does not cross`); }
    }
    lines.push({ routeBase: m.route ? m.route.anatLength : 0, firstRoute, nRoute, group: g, fmax: m.fmax, fibre: m.fibre, tendon: m.tendon, cosPen: Math.cos(m.pennation), nPoints: pts.length, firstPoint: points.length, nJoints: span.size, firstJoint, source: json.muscles.indexOf(m), reach: m.reach ?? 0, name: m.name, ligament: !!m.ligament });
    points.push(...pts);
    if (!m.ligament) { groups[g].lines++; groups[g].fmax += m.fmax; }
  }
  const NC = contacts.length, NM = lines.length, NG = groups.length, NP = points.length, NX = lineJoints.length;
  const NSEG = segs.length;
  const capRegionTag = (name) => {
    if (/^(upperarm|lowerarm|hand)_/.test(name)) return 1;
    if (/^(pelvis|spine_)/.test(name)) return 2;
    if (/^(thigh|calf|foot)_/.test(name)) return 3;
    return 0;
  };
  const capsules = (json.capsules ?? []).map((c) => ({
    name: c.name, seg: c.seg, body: segBody[c.seg], a: c.a, b: c.b, radius: c.radius,
    region: capRegionTag(c.name),
  }));
  const selfPairs = (json.selfPairs ?? []).filter(([i, j]) => i >= 0 && j >= 0 && i < capsules.length && j < capsules.length);
  const NCAP = capsules.length, NPAIR = selfPairs.length;
  // Track polyline-point offsets (only nr == 0 lines, e.g. 6 plantar fascia ligaments x 3 pts = 18 pts).
  const polyPtMap = new Int32Array(NM).fill(-1);
  let NPOLY_PT = 0;
  for (let m = 0; m < NM; m++) {
    if (lines[m].nRoute === 0) { polyPtMap[m] = NPOLY_PT; NPOLY_PT += lines[m].nPoints; }
  }
  const L = {
    NB, NJ, NC, NM, NG, NP, NX, NCAP, NPAIR, NSEG, NPOLY_PT,
    M_HEAD: 0, M_BODY: 16, M_JOINT: 16 + NB * HB_BS,
  };
  L.M_CT = L.M_JOINT + NJ * HB_JS; L.M_LINE = L.M_CT + NC * HB_CS; L.M_PT = L.M_LINE + NM * HB_LS; L.M_LJ = L.M_PT + NP * HB_PS;
  // First line of each muscle group (NG + 1 entries), then the pose teacher's joint spring, damper and strength (3 per joint).
  L.M_GRP = L.M_LJ + NX * HB_XS; L.M_TEACH = L.M_GRP + NG + 1; L.M_RJ = L.M_TEACH + NJ * 3; L.NR = routeJoints.length; L.M_RT = L.M_RJ + Math.max(1, L.NR) * HB_GS;
  L.M_CAP = L.M_RT + Math.max(1, routeCells);
  L.M_PAIR = L.M_CAP + Math.max(1, NCAP) * HB_CAPS;
  L.M_SEG = L.M_PAIR + Math.max(1, NPAIR) * HB_PAIRS;
  L.M_CAPM = L.M_SEG + NSEG * HB_SEGS;
  L.M_POLYMAP = L.M_CAPM + Math.max(1, NCAP) * HB_CAPM;
  L.MS = L.M_POLYMAP + NM;
  const M = new Float32Array(L.MS);
  M[0] = json.totalMass;
  bodies.forEach((b, i) => {
    const o = L.M_BODY + i * HB_BS;
    M[o] = Math.max(0, b.parent); M.set(b.offset, o + 1); M.set(b.axis, o + 4); M[o + 11] = b.seg;
  });
  segs.forEach((s, si) => {
    const o = L.M_BODY + segBody[si] * HB_BS, m = s.mass;
    const c = [s.com[0] - s.centre[0], s.com[1] - s.centre[1], s.com[2] - s.centre[2]];
    M[o + 7] = m; M.set(c, o + 8);
    const I = s.inertia, cc = c[0] * c[0] + c[1] * c[1] + c[2] * c[2];
    const I6 = o + 12;
    for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) M[I6 + r * 6 + k] = I[r * 3 + k] + m * ((r === k ? cc : 0) - c[r] * c[k]);
    const cx = [[0, -c[2], c[1]], [c[2], 0, -c[0]], [-c[1], c[0], 0]];
    for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) { M[I6 + r * 6 + 3 + k] = m * cx[r][k]; M[I6 + (3 + r) * 6 + k] = m * cx[k][r]; }
    for (let r = 0; r < 3; r++) M[I6 + (3 + r) * 6 + 3 + r] = m;
  });
  joints.forEach((j, i) => { const o = L.M_JOINT + i * HB_JS; M[o] = j.min; M[o + 1] = j.max; M[o + 2] = j.stop; M[o + 3] = j.armature; M[o + 4] = j.disc; M[o + 5] = j.damping; M[o + 6] = j.seg; });
  contacts.forEach((c, i) => {
    const o = L.M_CT + i * HB_CS;
    M[o] = c.body; M.set(c.l, o + 1); M[o + 4] = c.radius; M[o + 5] = c.ks; M[o + 6] = c.kb; M[o + 7] = c.hs; M[o + 8] = c.cn; M[o + 9] = c.kt; M[o + 10] = c.ctD;
    M[o + 11] = c.isFoot; M[o + 12] = c.isToe; M[o + 13] = c.isPalm; M[o + 14] = c.side; M[o + 15] = c.isHand;
  });
  lines.forEach((l, i) => { const o = L.M_LINE + i * HB_LS; M.set([l.group, l.fmax, l.fibre, l.tendon, l.cosPen, l.nPoints, l.firstPoint, l.nJoints, l.firstJoint, 1, l.ligament ? 0 : 1, l.routeBase, l.firstRoute, l.nRoute], o); });
  routeJoints.forEach((r, i) => { const o = L.M_RJ + i * HB_GS; M[o] = r.x.length; for (let k = 0; k < 3; k++) { M[o + 1 + k] = r.x[k] ?? 0; M[o + 4 + k] = r.n[k] ?? 1; } M[o + 7] = L.M_RT + r.cell; M.set(r.table, L.M_RT + r.cell); });
  points.forEach((p, i) => { const o = L.M_PT + i * HB_PS; M[o] = p.body; M.set(p.l, o + 1); });
  lineJoints.forEach((x, i) => { const o = L.M_LJ + i * HB_XS; M[o] = x.body; M[o + 1] = x.mask; });
  capsules.forEach((c, i) => {
    const o = L.M_CAP + i * HB_CAPS; M[o] = c.body; M.set(c.a, o + 1); M.set(c.b, o + 4); M[o + 7] = c.radius;
    const mo = L.M_CAPM + i * HB_CAPM; M[mo] = c.seg; M[mo + 1] = c.region;
  });
  selfPairs.forEach((p, i) => { const o = L.M_PAIR + i * HB_PAIRS; M[o] = p[0]; M[o + 1] = p[1]; });
  segs.forEach((s, si) => {
    const o = L.M_SEG + si * HB_SEGS;
    const t = s.tissue ?? [0.18, 0.42, 0.40];
    const tSum = (t[0] + t[1] + t[2]) || 1;
    M.set(s.centre, o); M[o + 3] = t[0] / tSum; M[o + 4] = t[1] / tSum; M[o + 5] = t[2] / tSum;
    M[o + 6] = segFirstBody[si]; M[o + 7] = segBody[si]; M[o + 8] = s.parent;
  });
  for (let m = 0; m < NM; m++) M[L.M_POLYMAP + m] = polyPtMap[m];
  { let g = -1; lines.forEach((l, i) => { if (!l.ligament && l.group !== g) { if (l.group !== g + 1) throw new Error('muscle lines are not grouped in order'); g = l.group; M[L.M_GRP + g] = i; } }); M[L.M_GRP + NG] = lines.findIndex((l) => l.ligament) < 0 ? NM : lines.findIndex((l) => l.ligament); }
  // Left/right mirror maps for an exactly symmetric policy.
  const swap = (n) => n.replace(/_l(\.|$)/, '_R$1').replace(/_r(\.|$)/, '_l$1').replace(/_R(\.|$)/, '_l$1'.replace('_l', '_r'));
  const swapName = (n) => (/_l(\.|$)/.test(n) ? n.replace(/_l(\.|$)/, '_r$1') : (/_r(\.|$)/.test(n) ? n.replace(/_r(\.|$)/, '_l$1') : n));
  const jIdx = new Map(joints.map((j, i) => [j.name, i]));
  const jointMirror = joints.map((j) => jIdx.get(swapName(j.name)));
  // Exact 3D reflection across X = 0 maps rotation axis pseudovector (ax, ay, az) -> (+ax, -ay, -az):
  // mirrorSign = +1 when the mirrored joint's axis aligns with that reflected pseudovector, -1 when opposite.
  const jointMirrorSign = joints.map((_, j) => {
    const a = bodies[j + 1].axis, b = bodies[jointMirror[j] + 1].axis;
    return (a[0] * b[0] - a[1] * b[1] - a[2] * b[2]) >= 0 ? 1 : -1;
  });
  const gIdx = new Map(groups.map((g, i) => [g.name, i]));
  const groupMirror = groups.map((g) => gIdx.get(g.name.includes('left') ? g.name.replace('left', 'right') : g.name.replace('right', 'left')) ?? gIdx.get(g.name));
  void swap;
  return {
    json, layout: L, data: M, bodies, joints, contacts, lines, groups, segBody, segFirstBody, points, lineJoints, capsules, selfPairs, polyPtMap,
    jointMirror, jointMirrorSign, groupMirror, totalMass: json.totalMass, weight: json.totalMass * HB_GRAV,
    jointIndex: (name) => jIdx.get(name), groupIndex: (name) => gIdx.get(name),
    standHeight: segs[0].centre[1],
  };
}
