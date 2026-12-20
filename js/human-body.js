// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The musculoskeletal human body as the solvers see it. Reads assets/crew/human-body/body-*.json (measured from the
// game's rig, its 206-bone skeleton and the BodyParts3D scan by scripts/build-human-body.py) and lays it out as one
// flat table used unchanged by the CPU solver (js/human-body-sim.js) and the GPU solver (js/wgsl/human-body-physics.js):
//   bodies    one per joint degree of freedom, in a tree; a segment's mass rides the last of its joint's bodies
//   joints    range, end-stop and disc stiffness, damping
//   contacts  skin points with the depth of tissue over bone beneath them
//   lines     muscle lines of action: points fixed to bodies, strength, fibre and tendon length
//   groups    one excitation per muscle (all its lines)
const G = 9.80665;

export const HB_BS = 48;   // body: parent, offset[3], axis[3], mass, com[3], segment, I6[36]
export const HB_JS = 8;    // joint: min, max, stop stiffness, armature, disc stiffness, damping, segment, pad
export const HB_CS = 16;   // contact: body, l[3], radius, ks, kb, hs, cn, kt, ctD, isFoot, isToe, isPalm, side, isHand
export const HB_LS = 12;   // line: group, fmax, fibre, tendon, cos(pennation), nPoints, firstPoint, nJoints, firstJoint, fibres' share of stretch, 1 muscle / 0 ligament
export const HB_PS = 4;    // point: body, local[3]
export const HB_XS = 2;    // line joint: body whose joint the line spans, bitmask of the line's points beyond that joint
export const HB_MAX_POINTS = 20;
export const HB_WS = 10;   // wrap: after point, 0 its body / 1 the next point's, centre[3] and axis[3] (local to that body), radius, turn (+1 / -1)

export function buildHumanBody(json) {
  const segs = json.segments;
  const bodies = [], joints = [];
  const segBody = new Array(segs.length); // last body of each segment
  bodies.push({ parent: -1, offset: [0, 0, 0], axis: [0, 0, 0], seg: 0, name: 'pelvis' });
  segBody[0] = 0;
  for (let si = 1; si < segs.length; si++) {
    const s = segs[si], ps = segs[s.parent];
    let parent = segBody[s.parent];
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
  const lines = [], points = [], lineJoints = [], wraps = [];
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
    // A wrap: between two consecutive points the tendon may not cut through a cylinder fixed to one of their bones
    // (the end of the femur with the kneecap, for the quadriceps) but runs round it. Centre and axis are given in
    // the rest frame; `turn` is the way round (+1 anticlockwise about the axis from the first point to the second).
    let wrap = 0;
    if (m.wrap && m.wrap.after + 1 < pts.length) {
      const sgi = m.points[m.wrap.after + (m.wrap.onNext ? 1 : 0)].seg, ce = segs[sgi].centre, an = Math.hypot(...m.wrap.axis);
      wraps.push({ after: m.wrap.after, onNext: m.wrap.onNext ? 1 : 0, c: [m.wrap.centre[0] - ce[0], m.wrap.centre[1] - ce[1], m.wrap.centre[2] - ce[2]], a: m.wrap.axis.map((v) => v / an), radius: m.wrap.radius, turn: m.wrap.turn });
      wrap = wraps.length;
    }
    lines.push({ wrap, group: g, fmax: m.fmax, fibre: m.fibre, tendon: m.tendon, cosPen: Math.cos(m.pennation), nPoints: pts.length, firstPoint: points.length, nJoints: span.size, firstJoint, source: json.muscles.indexOf(m), reach: m.reach ?? 0, name: m.name, ligament: !!m.ligament });
    points.push(...pts);
    if (!m.ligament) { groups[g].lines++; groups[g].fmax += m.fmax; }
  }
  const NC = contacts.length, NM = lines.length, NG = groups.length, NP = points.length, NX = lineJoints.length;
  const L = {
    NB, NJ, NC, NM, NG, NP, NX,
    M_HEAD: 0, M_BODY: 16, M_JOINT: 16 + NB * HB_BS,
  };
  L.M_CT = L.M_JOINT + NJ * HB_JS; L.M_LINE = L.M_CT + NC * HB_CS; L.M_PT = L.M_LINE + NM * HB_LS; L.M_LJ = L.M_PT + NP * HB_PS;
  // First line of each muscle group (NG + 1 entries), then the pose teacher's joint spring, damper and strength (3 per joint).
  L.M_GRP = L.M_LJ + NX * HB_XS; L.M_TEACH = L.M_GRP + NG + 1; L.M_WRAP = L.M_TEACH + NJ * 3; L.NW = wraps.length; L.MS = L.M_WRAP + Math.max(1, wraps.length) * HB_WS;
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
  lines.forEach((l, i) => { const o = L.M_LINE + i * HB_LS; M.set([l.group, l.fmax, l.fibre, l.tendon, l.cosPen, l.nPoints, l.firstPoint, l.nJoints, l.firstJoint, 1, l.ligament ? 0 : 1, l.wrap], o); });
  wraps.forEach((w, i) => { M.set([w.after, w.onNext, ...w.c, ...w.a, w.radius, w.turn], L.M_WRAP + i * HB_WS); });
  points.forEach((p, i) => { const o = L.M_PT + i * HB_PS; M[o] = p.body; M.set(p.l, o + 1); });
  lineJoints.forEach((x, i) => { const o = L.M_LJ + i * HB_XS; M[o] = x.body; M[o + 1] = x.mask; });
  { let g = -1; lines.forEach((l, i) => { if (!l.ligament && l.group !== g) { if (l.group !== g + 1) throw new Error('muscle lines are not grouped in order'); g = l.group; M[L.M_GRP + g] = i; } }); M[L.M_GRP + NG] = lines.findIndex((l) => l.ligament) < 0 ? NM : lines.findIndex((l) => l.ligament); }
  // Left/right mirror maps for an exactly symmetric policy.
  const swap = (n) => n.replace(/_l(\.|$)/, '_R$1').replace(/_r(\.|$)/, '_l$1').replace(/_R(\.|$)/, '_l$1'.replace('_l', '_r'));
  const swapName = (n) => (/_l(\.|$)/.test(n) ? n.replace(/_l(\.|$)/, '_r$1') : (/_r(\.|$)/.test(n) ? n.replace(/_r(\.|$)/, '_l$1') : n));
  const jIdx = new Map(joints.map((j, i) => [j.name, i]));
  const jointMirror = joints.map((j) => jIdx.get(swapName(j.name)));
  // A midline joint's side-bend and twist flip sign under mirroring; paired joints were built mirror-signed.
  const jointMirrorSign = joints.map((j) => (/_(l|r)\./.test(j.name) ? 1 : (/\.(bend|twist)$/.test(j.name) ? -1 : 1)));
  const gIdx = new Map(groups.map((g, i) => [g.name, i]));
  const groupMirror = groups.map((g) => gIdx.get(g.name.includes('left') ? g.name.replace('left', 'right') : g.name.replace('right', 'left')) ?? gIdx.get(g.name));
  void swap;
  return {
    json, layout: L, data: M, bodies, joints, contacts, lines, groups, segBody, points, lineJoints,
    jointMirror, jointMirrorSign, groupMirror, totalMass: json.totalMass, weight: json.totalMass * G,
    jointIndex: (name) => jIdx.get(name), groupIndex: (name) => gIdx.get(name),
    standHeight: segs[0].centre[1],
  };
}
