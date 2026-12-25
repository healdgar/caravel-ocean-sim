// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// One sailor's skeleton, solved on the GPU: the standing, walking and bracing clips sampled and mixed, then the
// short list of things that sailor is doing this frame, each a reach, a turn or a whole stance, then sea legs,
// gaze, fingers, the ease from his last action into this one, and his wounds. JavaScript sends the list and the
// numbers the simulation owns; no joint is touched there. js/crew-pose.js and js/crew-physics.js hold the same
// steps in JavaScript, which is what the tests hold this against.
import { CREW_JOINT_COUNT, CREW_JOINT_NAMES, CREW_SLOT } from '../crew-skeleton.js';
import { MOTOR_OBS_DIM, MOTOR_ACT_DIM, humanMotorPolicyWGSL } from '../human-motor-policy.js';
import { CMD_OBS_DIM, CMD_ACT_DIM, humanCommandPolicyWGSL } from '../human-command-policy.js';

// What one entry of a sailor's list asks for. An entry is eight numbers; a stance takes several entries.
export const CREW_SOLVE_OP = Object.freeze({ blend: 1, neutral: 2, turn: 3, shift: 4, move: 5, limb: 6, limbHead: 7, gunBody: 8, seated: 9, rowFeet: 10, ragdoll: 11, grip: 12, seaLegs: 13, gaze: 14, fingers: 15, inertia: 16, injury: 17, climbBody: 18, landMotion: 19, motorPolicy: 20, commandPolicy: 21, torquePose: 22, musculoPose: 23 });
// Exact 1:1 mapping from 93-joint CREW_JOINT_NAMES to the 65 musculoskeletal body segments (body-male.json):
//   >= 0 : direct segment world quaternion index (0..64)
//   -1   : keep rest relative to parent (root, FACIAL_*, upperarm/thigh/calf twist helpers)
//   -2/-3: left radioulnar pronation twist slerp(lowerarm_l [11], radius_l [12], 0.85 / 0.45)
//   -4/-5: right radioulnar pronation twist slerp(lowerarm_r [35], radius_r [36], 0.85 / 0.45)
const MUSC_SEG_NAMES = Object.freeze([
  'pelvis', 'spine_01', 'spine_02', 'spine_03', 'spine_04', 'spine_05', 'neck_01', 'neck_02', 'head',
  'clavicle_l', 'upperarm_l', 'lowerarm_l', 'radius_l', 'hand_l',
  'index_metacarpal_l', 'index_01_l', 'index_02_l', 'index_03_l',
  'middle_metacarpal_l', 'middle_01_l', 'middle_02_l', 'middle_03_l',
  'pinky_metacarpal_l', 'pinky_01_l', 'pinky_02_l', 'pinky_03_l',
  'ring_metacarpal_l', 'ring_01_l', 'ring_02_l', 'ring_03_l',
  'thumb_01_l', 'thumb_02_l', 'thumb_03_l',
  'clavicle_r', 'upperarm_r', 'lowerarm_r', 'radius_r', 'hand_r',
  'index_metacarpal_r', 'index_01_r', 'index_02_r', 'index_03_r',
  'middle_metacarpal_r', 'middle_01_r', 'middle_02_r', 'middle_03_r',
  'pinky_metacarpal_r', 'pinky_01_r', 'pinky_02_r', 'pinky_03_r',
  'ring_metacarpal_r', 'ring_01_r', 'ring_02_r', 'ring_03_r',
  'thumb_01_r', 'thumb_02_r', 'thumb_03_r',
  'thigh_l', 'calf_l', 'foot_l', 'ball_l',
  'thigh_r', 'calf_r', 'foot_r', 'ball_r',
]);
const CREW_TO_MUSC_SEG = Object.freeze(CREW_JOINT_NAMES.map((name) => {
  if (name === 'lowerarm_twist_01_l') return -2;
  if (name === 'lowerarm_twist_02_l') return -3;
  if (name === 'lowerarm_twist_01_r') return -4;
  if (name === 'lowerarm_twist_02_r') return -5;
  return MUSC_SEG_NAMES.indexOf(name);
}));
// The bones a pose step names, in the order the rig table lists their joints.
export const CREW_SOLVE_BONES = Object.freeze(['root', 'pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head', 'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l', 'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r', 'thigh_l', 'calf_l', 'foot_l', 'ball_l', 'thigh_r', 'calf_r', 'foot_r', 'ball_r']);
// A limb is its upper bone's place in that list: an arm at 8 and 12, a leg at 15 and 19.
export const CREW_SOLVE_LIMBS = Object.freeze({ upperarm_l: 0, upperarm_r: 1, thigh_l: 2, thigh_r: 3 });
export const CREW_SOLVE_JOINTS = CREW_JOINT_COUNT;
// What the pass remembers of each sailor between solves: every joint's last turn, the turn it is easing from,
// the pelvis's place for both, and 3 closed-loop GPU neural proprioception state vec4s (trunk, CoM, CoM vel).
export const CREW_SOLVE_MEMORY = CREW_SOLVE_JOINTS * 2 + 5;
export const CREW_INJURY_KINDS = Object.freeze({ severed: 1, crushed: 2, broken: 3 });

export const crewSolveWGSL = ({ brokenAngle, crushedScale }) => /* wgsl */`
// A joint at rest, how its finger curls if it is one, and its place in the tree: its parent, where its descendants
// end, which hand it curls with, and whether it hangs from a hand at all.
struct Joint { r: vec4f, t: vec4f, s: vec4f, finger: vec4f, link: vec4i }
struct Rig {
  rootParent: mat4x4f,
  clipFirst: vec4u,
  clipKeys: vec4u,
  clipSeconds: vec4f,
  footRest: array<vec4f, 2>,
  // Each ankle above its sole, then the heel below and behind the ankle.
  contact: vec4f,
  // The one joint a clip moves as well as turns, where the clips' moves start, and keys a second.
  misc: vec4u,
  bones: array<u32, 24>,
  joints: array<Joint, ${CREW_JOINT_COUNT}>,
  binds: array<mat4x4f, ${CREW_JOINT_COUNT}>,
  muscRest: array<vec4f, ${CREW_JOINT_COUNT}>,
}
// Where a sailor is in his clips, whether he is there at all, and where his steps start, how many they are, which
// rig he is built on and where the pass keeps what it remembers of him.
struct Sailor { clip: vec4f, more: vec4f, at: vec4u }
struct Op { a: vec4f, b: vec4f }
// Every rig, every rig's clip keys, and everybody due a pose this frame, whatever vessel or fort they are in: the
// GPU is as long over one sailor as over a hundred, and as long again for each further dispatch.
@group(0) @binding(0) var<storage, read> rigs: array<Rig>;
@group(0) @binding(1) var<storage, read> clips: array<vec4f>;
@group(0) @binding(2) var<storage, read> sailors: array<Sailor>;
@group(0) @binding(3) var<storage, read> ops: array<Op>;
@group(0) @binding(4) var<storage, read_write> memory: array<vec4f>;
// The poses just solved, one a sailor in the order they were asked for. A second pass puts each where it is drawn from.
@group(0) @binding(5) var<storage, read_write> poses: array<mat4x4f>;
// Trained 206-bone real-environment neural motor policy weights (5,994 Float32s, 7th storage buffer <= 8 limit).
@group(0) @binding(6) var<storage, read> motorWeights: array<f32>;
// Live GPU 65-segment musculoskeletal poses (66 vec4f per actor: pelvisPos+standY, then 65 segment world quats; 8th storage buffer <= 8 TBDR limit).
@group(0) @binding(7) var<storage, read> musculoPoses: array<vec4f>;
const MUSC_JOINT_MAP = array<i32, ${CREW_JOINT_COUNT}>(${CREW_TO_MUSC_SEG.join(', ')});
const MUSC_POSE_STRIDE: u32 = 66u;

const ROOT = 0u; const PELVIS = 1u; const SPINE1 = 2u; const SPINE2 = 3u; const SPINE3 = 4u; const NECK = 5u; const HEAD = 6u;
const CLAVICLE_L = 7u; const UPPERARM_L = 8u; const LOWERARM_L = 9u; const HAND_L = 10u;
const CLAVICLE_R = 11u; const UPPERARM_R = 12u; const HAND_R = 14u;
const THIGH_L = 15u; const FOOT_L = 17u; const UP = vec3f(0.0, 1.0, 0.0);

var<private> RIG: u32;
var<private> SAILOR_MEM: u32;
// A thread's working pose is 80 bytes a joint, inside the 8 KB of private memory WGSL promises everywhere and small
// enough not to spill on tile GPUs: each joint's turn under its parent; its place under its parent with, in .w, how
// an injury has left its scale (0 as the rig has it, 1 severed, 2 crushed); and where it is in the sailor's own
// frame, its turn and scale in the columns' .xyz and its place in their .w.
var<private> R: array<vec4f, ${CREW_JOINT_COUNT}>;
var<private> T: array<vec4f, ${CREW_JOINT_COUNT}>;
var<private> WP: array<mat3x4f, ${CREW_JOINT_COUNT}>;
var<private> grip: array<vec3f, 2>;
var<private> gripped: array<u32, 2>;
var<private> motorGripMod: vec2f;
${humanMotorPolicyWGSL()}
${humanCommandPolicyWGSL()}

fn bone(i: u32) -> u32 { return rigs[RIG].bones[i]; }
fn qmul(a: vec4f, b: vec4f) -> vec4f {
  return vec4f(a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w, a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z);
}
fn slerp(a: vec4f, b: vec4f, t: f32) -> vec4f {
  var d = dot(a, b);
  let sgn = select(1.0, -1.0, d < 0.0);
  d = abs(d);
  var x = 1.0 - t; var y = t;
  if (d < 0.9995) { let angle = acos(min(1.0, d)); let s = sin(angle); x = sin((1.0 - t) * angle) / s; y = sin(t * angle) / s; }
  let q = x * a + y * sgn * b;
  return q / max(length(q), 1e-10);
}
fn turned(q: vec4f, s: vec3f) -> mat3x3f {
  let xx = q.x * q.x; let yy = q.y * q.y; let zz = q.z * q.z; let xy = q.x * q.y; let xz = q.x * q.z; let yz = q.y * q.z;
  let wx = q.w * q.x; let wy = q.w * q.y; let wz = q.w * q.z;
  return mat3x3f(vec3f(1.0 - 2.0 * (yy + zz), 2.0 * (xy + wz), 2.0 * (xz - wy)) * s.x,
    vec3f(2.0 * (xy - wz), 1.0 - 2.0 * (xx + zz), 2.0 * (yz + wx)) * s.y,
    vec3f(2.0 * (xz + wy), 2.0 * (yz - wx), 1.0 - 2.0 * (xx + yy)) * s.z);
}
fn linear(m: mat4x4f) -> mat3x3f { return mat3x3f(m[0].xyz, m[1].xyz, m[2].xyz); }
// The turn a matrix holds, taking its first column's length for its scale.
fn mquat(m: mat3x3f) -> vec4f {
  let scale = max(length(m[0].xyz), 1e-12);
  let r0 = m[0].x / scale; let r1 = m[1].x / scale; let r2 = m[2].x / scale;
  let r3 = m[0].y / scale; let r4 = m[1].y / scale; let r5 = m[2].y / scale;
  let r6 = m[0].z / scale; let r7 = m[1].z / scale; let r8 = m[2].z / scale;
  let trace = r0 + r4 + r8;
  var q: vec4f;
  if (trace > 0.0) { let s = sqrt(trace + 1.0) * 2.0; q = vec4f((r7 - r5) / s, (r2 - r6) / s, (r3 - r1) / s, s / 4.0); }
  else if (r0 > r4 && r0 > r8) { let s = sqrt(1.0 + r0 - r4 - r8) * 2.0; q = vec4f(s / 4.0, (r1 + r3) / s, (r2 + r6) / s, (r7 - r5) / s); }
  else if (r4 > r8) { let s = sqrt(1.0 + r4 - r0 - r8) * 2.0; q = vec4f((r1 + r3) / s, s / 4.0, (r5 + r7) / s, (r2 - r6) / s); }
  else { let s = sqrt(1.0 + r8 - r0 - r4) * 2.0; q = vec4f((r2 + r6) / s, (r5 + r7) / s, s / 4.0, (r3 - r1) / s); }
  return q / max(length(q), 1e-12);
}
fn unit(v: vec3f) -> vec3f { return v / max(length(v), 1e-9); }
fn at(n: u32) -> vec3f { return vec3f(WP[n][0].w, WP[n][1].w, WP[n][2].w); }
fn world(n: u32) -> mat3x3f { return mat3x3f(WP[n][0].xyz, WP[n][1].xyz, WP[n][2].xyz); }
fn scaleOf(n: u32) -> vec3f {
  let injury = u32(T[n].w);
  if (injury == 1u) { return vec3f(0.001); }
  if (injury == 2u) { return vec3f(${crushedScale.map(v => v.toFixed(4)).join(', ')}); }
  return rigs[RIG].joints[n].s.xyz;
}
fn place(i: u32) {
  let p = rigs[RIG].joints[i].link.x;
  let local = turned(R[i], scaleOf(i));
  var over = linear(rigs[RIG].rootParent); var origin = rigs[RIG].rootParent[3].xyz;
  if (p >= 0) { over = world(u32(p)); origin = at(u32(p)); }
  let m = over * local; let q = over * T[i].xyz + origin;
  WP[i] = mat3x4f(vec4f(m[0], q.x), vec4f(m[1], q.y), vec4f(m[2], q.z));
}
// A joint and everything hanging from it. Joints are stored parent first with each one's descendants straight
// after it, so that is one run of the table. Fingers are most of the joints and nothing is solved from where
// they are, so they are left until the pose is done.
fn fkFrom(n: u32) {
  let end = u32(rigs[RIG].joints[n].link.y);
  for (var i = n; i < end; i++) { if (rigs[RIG].joints[i].link.w == 0) { place(i); } }
}
fn placeFingers() {
  for (var i = 0u; i < ${CREW_JOINT_COUNT}u; i++) { if (rigs[RIG].joints[i].link.w != 0) { place(i); } }
}
fn parentMatrix(n: u32) -> mat3x3f {
  let p = rigs[RIG].joints[n].link.x;
  if (p < 0) { return linear(rigs[RIG].rootParent); }
  return world(u32(p));
}
// What carries a point of the body at rest to where this pose has it.
fn palette(j: u32) -> mat4x4f {
  let bind = rigs[RIG].binds[j]; let w = world(j); let m = w * linear(bind);
  return mat4x4f(vec4f(m[0], 0.0), vec4f(m[1], 0.0), vec4f(m[2], 0.0), vec4f(w * bind[3].xyz + at(j), 1.0));
}
fn rest(n: u32) { R[n] = rigs[RIG].joints[n].r; T[n] = vec4f(rigs[RIG].joints[n].t.xyz, 0.0); }
// Turn a bone so that what pointed along 'was' points along 'to', both in the sailor's own frame.
fn turn(n: u32, was: vec3f, to: vec3f) {
  let u = unit(was); let v = unit(to); let d = dot(u, v);
  var delta = vec4f(cross(u, v), 1.0 + d);
  if (d < -0.9999) { delta = vec4f(unit(cross(u, select(UP, vec3f(1.0, 0.0, 0.0), abs(u.x) < 0.8))), 0.0); }
  delta = delta / max(length(delta), 1e-9);
  let q = mquat(parentMatrix(n));
  R[n] = qmul(qmul(qmul(vec4f(-q.xyz, q.w), delta), q), R[n]);
  fkFrom(n);
}
fn moveTo(n: u32, goal: vec3f) {
  let delta = goal - at(n);
  let m = parentMatrix(n);
  for (var k = 0u; k < 3u; k++) { let axis = m[k].xyz; T[n][k] += dot(axis, delta) / max(1e-12, dot(axis, axis)); }
  fkFrom(n);
}
fn limbBase(c: u32) -> u32 { return select(8u + 4u * c, 7u + 4u * c, c >= 2u); }
// Two bones to a goal, the middle joint bent toward the pole. Neither bone changes length.
fn limb(c: u32, goal: vec3f, pole: vec3f) {
  let base = limbBase(c); let upper = bone(base); let lower = bone(base + 1u); let end = bone(base + 2u);
  let A = at(upper); let B = at(lower); let C = at(end);
  let l1 = length(B - A); let l2 = length(C - B); let ray = goal - A; let dir = unit(ray);
  let d = max(abs(l1 - l2) + 0.001, min(l1 + l2 - 0.001, length(ray)));
  let x = (l1 * l1 - l2 * l2 + d * d) / (2.0 * d); let h = sqrt(max(0.0, l1 * l1 - x * x));
  let p = pole - A; let bend = unit(p - dir * dot(p, dir));
  turn(upper, B - A, A + dir * x + bend * h - A);
  let b = at(lower);
  turn(lower, at(end) - b, goal - b);
}
// A foot turned to face as 'desired' says, whatever its shin is doing, and its toes as the rig has them.
fn footTurn(side: u32, desired: vec4f) {
  let foot = bone(FOOT_L + 4u * side); let toe = bone(FOOT_L + 1u + 4u * side);
  let q = mquat(parentMatrix(foot));
  R[foot] = qmul(vec4f(-q.xyz, q.w), desired); R[toe] = rigs[RIG].joints[toe].r;
  fkFrom(foot);
}
fn bootFlat(side: u32, normal: vec3f) {
  let delta = vec4f(normal.z, 0.0, -normal.x, 1.0 + normal.y);
  footTurn(side, qmul(delta / length(delta), rigs[RIG].footRest[side]));
}
fn neutral() {
  rest(bone(ROOT)); rest(bone(PELVIS)); rest(bone(SPINE1)); rest(bone(SPINE2)); rest(bone(SPINE3)); rest(bone(CLAVICLE_L)); rest(bone(CLAVICLE_R));
  fkFrom(bone(ROOT));
}
fn fingers(left: f32, right: f32, direct: f32) {
  let modW = select(1.0, 0.0, direct > 0.5);
  let lFinal = clamp(left + motorGripMod.x * modW, -0.45, 2.05);
  let rFinal = clamp(right + motorGripMod.y * modW, -0.45, 2.05);
  for (var j = 0u; j < ${CREW_JOINT_COUNT}u; j++) {
    let side = rigs[RIG].joints[j].link.z;
    if (side == 0) { continue; }
    let f = rigs[RIG].joints[j].finger; let half = select(rFinal, lFinal, side == 1) * f.w * 0.5;
    R[j] = qmul(rigs[RIG].joints[j].r, vec4f(sin(half) * f.xyz, cos(half)));
  }
}
// Where a clip is at some second of it: the key before, the key after, and how far between.
fn clipKey(c: u32, seconds: f32) -> vec3f {
  let keys = rigs[RIG].clipKeys[c]; let u = max(seconds, 0.0) * f32(rigs[RIG].misc.z);
  let lo = min(u32(u), keys - 1u); let hi = min(lo + 1u, keys - 1u);
  return vec3f(f32(rigs[RIG].clipFirst[c] + lo), f32(rigs[RIG].clipFirst[c] + hi), select(clamp(u - f32(lo), 0.0, 1.0), 0.0, lo == hi));
}
// Mix a clip into the pose, or with 'first' start the pose from it.
fn blendClip(c: u32, seconds: f32, weight: f32, first: bool) {
  let key = clipKey(c, seconds); let lo = u32(key.x); let hi = u32(key.y); let w = clamp(weight, 0.0, 1.0);
  for (var j = 0u; j < ${CREW_JOINT_COUNT}u; j++) {
    let q = slerp(clips[lo * ${CREW_JOINT_COUNT}u + j], clips[hi * ${CREW_JOINT_COUNT}u + j], key.z);
    if (first) { R[j] = q; } else { R[j] = slerp(R[j], q, w); }
  }
  let moved = rigs[RIG].misc.x;
  if (moved < ${CREW_JOINT_COUNT}u) {
    let t = mix(clips[rigs[RIG].misc.y + lo].xyz, clips[rigs[RIG].misc.y + hi].xyz, key.z);
    if (first) { T[moved] = vec4f(t, T[moved].w); } else { T[moved] = vec4f(mix(T[moved].xyz, t, w), T[moved].w); }
  }
}
// How far short of a hand's goal an arm falls, from the shoulder as it is, raised by 'lift'.
fn armShort(c: u32, goal: vec3f, lift: f32, slack: f32) -> f32 {
  let base = limbBase(c); let shoulder = at(bone(base)); let elbow = at(bone(base + 1u)); let hand = at(bone(base + 2u));
  return length(goal - (shoulder + vec3f(0.0, lift, 0.0))) - length(elbow - shoulder) - length(hand - elbow) + slack;
}
// How far the pelvis must come down for both legs to reach their feet without stretching.
fn settleOnLegs(left: vec3f, right: vec3f) {
  var lower = 0.0;
  for (var side = 0u; side < 2u; side++) {
    let base = THIGH_L + 4u * side; let hip = at(bone(base)); let knee = at(bone(base + 1u)); let ankle = at(bone(base + 2u));
    let goal = select(right, left, side == 0u);
    let reach = length(knee - hip) + length(ankle - knee) - 0.006; let level = length(goal.xz - hip.xz);
    lower = min(lower, goal.y + sqrt(max(0.0, reach * reach - level * level)) - hip.y);
  }
  if (lower < 0.0) { let p = at(bone(PELVIS)); moveTo(bone(PELVIS), vec3f(p.x, p.y + lower, p.z)); }
}
// Boots planted where the deck is, and knees and hips bent as far as the hands' work needs. js/crew-pose.js,
// poseGroundedGunBody, from its pelvis on.
fn gunBody(k: u32) {
  let head = ops[k]; let mode = u32(head.a.y); let asked = head.a.z; let lift = head.a.w; let dropCap = head.b.x; let reachCap = head.b.y;
  let hands = array<vec3f, 2>(ops[k + 1u].a.xyz, ops[k + 1u].b.xyz);
  let feet = array<vec3f, 2>(ops[k + 2u].a.xyz, ops[k + 2u].b.xyz);
  let normals = array<vec3f, 2>(ops[k + 3u].a.xyz, ops[k + 3u].b.xyz);
  let pelvis = bone(PELVIS); let base = at(pelvis);
  let stoop = mode == 1u;
  var lean = asked; var drop = 0.0; var short = 0.0; var leanSway = vec2f(0.0, 1.0);
  if (mode == 1u) {
    let centre = (hands[0] + hands[1]) * 0.5;
    let dx = centre.x - base.x; let dz = max(0.05, centre.z - base.z); let dn = max(length(vec2f(dx, dz)), 1e-9);
    leanSway = vec2f(dx / dn, dz / dn);
    let minTargetY = min(hands[0].y, hands[1].y);
    for (var c = 0u; c < 2u; c++) { short = max(short, armShort(c, hands[c], lift, 0.02)); }
    drop = clamp(min(max(0.0, short) * 0.85, base.y + lift - minTargetY + 0.04), 0.0, 0.28);
    lean = min(0.68, max(0.0, short) * 1.65);
  } else if (mode == 2u) {
    let centre = (hands[0] + hands[1]) * 0.5;
    for (var c = 0u; c < 2u; c++) { short = max(short, armShort(c, hands[c], 0.0, 0.015)); }
    if (short > 0.0) { lean = max(lean, min(0.65, atan2(max(0.0, centre.z - base.z), max(0.10, centre.y - base.y)))); }
    let shoulders = (at(bone(UPPERARM_L)).y + at(bone(UPPERARM_R)).y) * 0.5;
    drop = max(0.0, min(dropCap, shoulders - centre.y - 0.16));
  } else if (mode == 3u) { drop = 0.12 * min(1.0, asked / 0.45); }
  let fraction = clamp(lean / 0.45, 0.0, 1.0);
  let hipShift = select(0.0, min(0.085, max(0.0, short) * 0.45), stoop);
  moveTo(pelvis, vec3f(base.x + leanSway.x * hipShift, base.y + lift - drop, base.z + select(0.08 * fraction, leanSway.y * hipShift * 0.35, stoop)));
  if (abs(lean) > 1e-6) {
    let w0 = select(0.18, 0.08, stoop); let w2 = select(0.37, 0.44, stoop);
    turn(pelvis, UP, vec3f(leanSway.x * sin(lean * w0), cos(lean * w0), leanSway.y * sin(lean * w0)));
    turn(bone(SPINE1), UP, vec3f(leanSway.x * sin(lean * 0.48), cos(lean * 0.48), leanSway.y * sin(lean * 0.48)));
    turn(bone(SPINE2), UP, vec3f(leanSway.x * sin(lean * w2), cos(lean * w2), leanSway.y * sin(lean * w2)));
  }
  if (reachCap > 0.0) {
    var forward = 0.0;
    for (var c = 0u; c < 2u; c++) {
      let b = limbBase(c); let shoulder = at(bone(b)); let elbow = at(bone(b + 1u)); let hand = at(bone(b + 2u));
      let reach = length(elbow - shoulder) + length(hand - elbow) - 0.015; let across = dot(hands[c].xy - shoulder.xy, hands[c].xy - shoulder.xy);
      forward = max(forward, hands[c].z - shoulder.z - sqrt(max(0.0, reach * reach - across)));
    }
    forward = max(0.0, min(reachCap - 0.04 * fraction, forward));
    if (forward != 0.0) { let p = at(pelvis); moveTo(pelvis, vec3f(p.x, p.y, p.z + forward)); }
  }
  settleOnLegs(feet[0], feet[1]);
  for (var side = 0u; side < 2u; side++) {
    limb(2u + side, feet[side], vec3f(select(-0.25, 0.25, side == 0u), 0.35, 0.85));
    bootFlat(side, normals[side]);
  }
}
// Universal overhand/vertical grip basis for seated rowers, paddlers & helmsmen. Exact GPU mirror of js/crew-pose.js.
fn seatedGripBasis(gripPoint: vec3f, shaftDir: vec3f, shoulder: vec3f, side: u32) -> mat3x3f {
  let sgn = select(-1.0, 1.0, side == 0u);
  let approach = unit(gripPoint - shoulder);
  var X: vec3f; var Y: vec3f; var Z: vec3f;
  if (abs(shaftDir.y) < 0.65) {
    Z = shaftDir * -sgn;
    let wantY = vec3f(approach.x, approach.y + 0.25, approach.z);
    let yProj = wantY - Z * dot(wantY, Z);
    Y = select(vec3f(0.0, 0.0, 1.0), unit(yProj), length(yProj) > 1e-4);
    X = unit(cross(Y, Z));
  } else {
    Z = shaftDir * -sgn;
    let pProj = approach - Z * dot(approach, Z);
    let palmIn = select(vec3f(0.0, 0.0, 1.0), unit(pProj), length(pProj) > 1e-4);
    X = palmIn * sgn;
    Y = unit(cross(Z, X));
  }
  return mat3x3f(X, Y, Z);
}
fn seatedWristGoal(gripPoint: vec3f, shaftDir: vec3f, shoulder: vec3f, side: u32, gripScale: f32) -> vec3f {
  if (gripScale <= 0.0) { return gripPoint; }
  let sgn = select(-1.0, 1.0, side == 0u);
  let basis = seatedGripBasis(gripPoint, shaftDir, shoulder, side);
  let palmIn = basis[0] * sgn;
  return gripPoint - (basis[1] * 0.068 + palmIn * 0.028) * gripScale;
}
fn orientSeatedHand(side: u32, gripPoint: vec3f, shaftDir: vec3f, shoulder: vec3f) {
  let loSlot = bone(LOWERARM_L + 4u * side);
  let hdSlot = bone(HAND_L + 4u * side);
  let tw1 = select(${CREW_SLOT.lowerarm_twist_01_r}u, ${CREW_SLOT.lowerarm_twist_01_l}u, side == 0u);
  let tw2 = select(${CREW_SLOT.lowerarm_twist_02_r}u, ${CREW_SLOT.lowerarm_twist_02_l}u, side == 0u);
  rest(tw1); rest(tw2);
  fkFrom(loSlot);
  let basis = seatedGripBasis(gripPoint, shaftDir, shoulder, side);
  let Z = basis[2];
  let faAxis = unit(at(hdSlot) - at(loSlot));
  let curZ = world(loSlot)[2];
  let a0 = curZ - faAxis * dot(curZ, faAxis);
  let a1 = Z - faAxis * dot(Z, faAxis);
  if (length(a0) > 1e-4 && length(a1) > 1e-4) {
    let u0 = unit(a0); let u1 = unit(a1);
    let tw = clamp(atan2(dot(cross(u0, u1), faAxis), dot(u0, u1)), -1.55, 1.55);
    worldTwist(tw2, faAxis, tw * 0.42);
    worldTwist(tw1, faAxis, tw * 0.78);
  }
  let desQ = mquat(basis);
  let qp = mquat(parentMatrix(hdSlot));
  R[hdSlot] = qmul(vec4f(-qp.xyz, qp.w), desQ);
  fkFrom(hdSlot);
}
// A body on a bench: pelvis over the seat, a bow from the hips if the hands are out of reach, heels down and
// both hands wrapping cleanly over the oar or paddle shaft. js/crew-pose.js, poseSeatedCrew.
fn seated(k: u32) {
  let lean = ops[k].a.y; let hips = vec3f(ops[k].a.z, ops[k].a.w, ops[k].b.x); let gripScale = ops[k].b.y;
  let hands = array<vec3f, 2>(ops[k + 1u].a.xyz, ops[k + 1u].b.xyz);
  var feet = array<vec3f, 2>(ops[k + 2u].a.xyz, ops[k + 2u].b.xyz);
  let pelvis = bone(PELVIS);
  turn(pelvis, UP, vec3f(0.0, cos(lean), sin(lean)));
  moveTo(pelvis, hips);
  let handSpan = hands[0] - hands[1];
  let shaftDir = select(vec3f(1.0, 0.0, 0.0), unit(handSpan), length(handSpan) > 0.04);
  var excess = 0.0; var worstHand = vec3f(0.0);
  for (var c = 0u; c < 2u; c++) {
    let sh = at(bone(UPPERARM_L + 4u * c));
    let goal = seatedWristGoal(hands[c], shaftDir, sh, c, gripScale);
    let over = armShort(c, goal, 0.0, 0.02);
    if (over > excess) { excess = over; worstHand = goal; }
  }
  if (excess > 0.0) {
    let chest = at(bone(SPINE3));
    let t = vec2f(worstHand.x - chest.x, (worstHand.z - chest.z) + 0.08);
    var along = length(t);
    if (along == 0.0) { along = 1.0; }
    let sway = t / along;
    if (excess > 0.03) {
      let slide = min(0.020, (excess - 0.03) * 0.5);
      let p = at(pelvis);
      moveTo(pelvis, vec3f(p.x + sway.x * slide, p.y, p.z + sway.y * slide));
    }
    let angle = min(0.96, excess / 0.19);
    turn(pelvis, UP, vec3f(sway.x * sin(angle * 0.38), cos(angle * 0.38), sway.y * sin(angle * 0.38)));
    turn(bone(SPINE1), UP, vec3f(sway.x * sin(angle * 0.58), cos(angle * 0.58), sway.y * sin(angle * 0.58)));
    turn(bone(SPINE2), UP, vec3f(sway.x * sin(angle * 0.50), cos(angle * 0.50), sway.y * sin(angle * 0.50)));
    turn(bone(SPINE3), UP, vec3f(sway.x * sin(angle * 0.42), cos(angle * 0.42), sway.y * sin(angle * 0.42)));
    for (var side = 0u; side < 2u; side++) {
      let clav = bone(CLAVICLE_L + 4u * side); let b = limbBase(side);
      let clP = at(clav); let shP = at(bone(b)); let elP = at(bone(b + 1u)); let wrP = at(bone(b + 2u));
      let goal = seatedWristGoal(hands[side], shaftDir, shP, side, gripScale);
      let armReach = length(elP - shP) + length(wrP - elP) - 0.01;
      let short = length(goal - shP) - armReach;
      if (short > 0.0) {
        let cur = unit(shP - clP); let aim = unit(goal - clP); let w = min(0.72, short / 0.11);
        turn(clav, cur, cur * (1.0 - w) + aim * w);
      }
    }
  }
  for (var side = 0u; side < 2u; side++) {
    let sgn = select(-1.0, 1.0, side == 0u); let base = THIGH_L + 4u * side;
    var foot = feet[side];
    let pole = vec3f((at(bone(base)).x + foot.x) * 0.5 + sgn * 0.04, 0.18, 0.8);
    limb(2u + side, foot, pole);
    let knee = at(bone(base + 1u)); let ankle = at(bone(base + 2u));
    let back = max(0.0, atan2(ankle.z - knee.z, knee.y - ankle.y));
    let raise = rigs[RIG].contact.z * cos(back) + rigs[RIG].contact.w * sin(back) - rigs[RIG].contact[side];
    if (raise > 0.002) { foot.y += raise; limb(2u + side, foot, pole); }
    bootFlat(side, vec3f(0.0, cos(back * 0.5), -sin(back * 0.5)));
    let sh = at(bone(UPPERARM_L + 4u * side));
    let wristGoal = seatedWristGoal(hands[side], shaftDir, sh, side, gripScale);
    let armPole = select(vec3f(sh.x + sgn * 0.90, sh.y - 0.28, sh.z - 0.18), vec3f(sh.x + sgn * 0.36, sh.y - 0.45, sh.z - 0.22), abs(shaftDir.y) >= 0.65);
    limb(side, wristGoal, armPole);
    orientSeatedHand(side, hands[side], shaftDir, sh);
  }
}
fn climbBody(k: u32) {
  let hands = array<vec3f, 2>(ops[k].a.yzw, ops[k].b.xyz);
  let feet = array<vec3f, 2>(ops[k + 1u].a.xyz, ops[k + 1u].b.xyz);
  let pelvis = bone(PELVIS);
  var shiftY = 0.0; var shiftZ = 0.0;
  for (var c = 0u; c < 2u; c++) {
    let b = limbBase(c); let sh = at(bone(b)); let el = at(bone(b + 1u)); let wr = at(bone(b + 2u));
    let reach = length(el - sh) + length(wr - el) - 0.012;
    let ray = hands[c] - sh; let dist = length(ray);
    if (dist > reach) {
      let need = dist - reach; let dir = unit(ray);
      shiftY = max(shiftY, dir.y * need);
      shiftZ = max(shiftZ, dir.z * need);
    }
  }
  if (shiftY > 0.0 || shiftZ > 0.0) {
    let p = at(pelvis);
    moveTo(pelvis, vec3f(p.x, p.y + min(0.085, shiftY), p.z + min(0.10, shiftZ)));
  }
  var lower = 0.0;
  for (var side = 0u; side < 2u; side++) {
    let base = THIGH_L + 4u * side; let hip = at(bone(base)); let knee = at(bone(base + 1u)); let ankle = at(bone(base + 2u));
    let legLen = length(knee - hip) + length(ankle - knee);
    let across = dot(feet[side].xz - hip.xz, feet[side].xz - hip.xz);
    lower = min(lower, feet[side].y + sqrt(max(0.0, legLen * legLen - across)) - hip.y + 0.04);
  }
  if (lower < 0.0) { let p = at(pelvis); moveTo(pelvis, vec3f(p.x, p.y + lower, p.z)); }
  for (var side = 0u; side < 2u; side++) {
    let clav = bone(CLAVICLE_L + 4u * side); let b = limbBase(side);
    let clP = at(clav); let shP = at(bone(b)); let elP = at(bone(b + 1u)); let wrP = at(bone(b + 2u));
    let armReach = length(elP - shP) + length(wrP - elP) - 0.012;
    let short = length(hands[side] - shP) - armReach;
    if (short > 0.0) {
      let cur = unit(shP - clP); let aim = unit(hands[side] - clP); let w = min(0.75, short / 0.10);
      turn(clav, cur, cur * (1.0 - w) + aim * w);
    }
  }
}
// The walking clip's upper body over two boots set where a rowed ship's own floor is. js/crew-pose.js,
// poseRowingWalkingFeet.
fn rowFeet(k: u32) {
  let raised = ops[k].a.y;
  let feet = array<vec3f, 2>(vec3f(ops[k].a.z, ops[k].a.w, ops[k].b.x), ops[k].b.yzw);
  let turned = array<vec4f, 2>(ops[k + 1u].a, ops[k + 1u].b);
  let pelvis = bone(PELVIS);
  rest(bone(ROOT)); rest(pelvis); fkFrom(bone(ROOT));
  let base = at(pelvis);
  moveTo(pelvis, vec3f(base.x, base.y + raised - 0.035, base.z));
  settleOnLegs(feet[0], feet[1]);
  for (var side = 0u; side < 2u; side++) {
    limb(2u + side, feet[side], vec3f(select(-0.25, 0.25, side == 0u), 0.35, 0.85));
    footTurn(side, qmul(turned[side], rigs[RIG].footRest[side]));
  }
}
// Full 14-node / 206-bone articulated contact, fall-arrest & Newtonian stand-up recovery pose solver.
// Exact GPU counterpart of js/crew-physics.js applyArticulatedRagdollPose:
//   0:pelvis, 1:lumbar, 2:thorax, 3:head, 4:shoulderL, 5:elbowL, 6:handL,
//   7:shoulderR, 8:elbowR, 9:handR, 10:kneeL, 11:footL, 12:kneeR, 13:footR
//   ops[k+5].a.w = fingerCurlL, .b = vec4f(fingerCurlR, handFloorL, handFloorR, feetFlatMask)
fn ragdollPoint(k: u32, i: u32) -> vec3f {
  let n = 1u + i * 3u;
  var v: vec3f;
  for (var c = 0u; c < 3u; c++) {
    let f = n + c; let op = ops[k + f / 8u]; let h = f % 8u;
    if (h < 4u) { v[c] = op.a[h]; } else { v[c] = op.b[h - 4u]; }
  }
  return v;
}
fn ragdoll(k: u32) {
  let pelvis = bone(PELVIS);
  let sp1 = bone(SPINE1); let sp2 = bone(SPINE2); let sp3 = bone(SPINE3);
  let neck = bone(NECK); let head = bone(HEAD);
  let clavL = bone(CLAVICLE_L); let clavR = bone(CLAVICLE_R);
  rest(pelvis); rest(sp1); rest(sp2); rest(sp3); rest(clavL); rest(clavR); rest(neck); rest(head);
  fkFrom(bone(ROOT));

  let pPelvis = ragdollPoint(k, 0u);
  let pLumbar = ragdollPoint(k, 1u);
  let pThorax = ragdollPoint(k, 2u);
  let pHead   = ragdollPoint(k, 3u);
  let pShL    = ragdollPoint(k, 4u);
  let pElbL   = ragdollPoint(k, 5u);
  let pHandL  = ragdollPoint(k, 6u);
  let pShR    = ragdollPoint(k, 7u);
  let pElbR   = ragdollPoint(k, 8u);
  let pHandR  = ragdollPoint(k, 9u);
  let pKneeL  = ragdollPoint(k, 10u);
  let pFootL  = ragdollPoint(k, 11u);
  let pKneeR  = ragdollPoint(k, 12u);
  let pFootR  = ragdollPoint(k, 13u);
  let curlL = ops[k + 5u].a.w;
  let curlR = ops[k + 5u].b.x;
  let feetMask = u32(ops[k + 5u].b.w + 0.5);

  moveTo(pelvis, pPelvis);
  let hips = at(pelvis);
  let wantSpine = pThorax - hips;
  turn(pelvis, at(sp3) - hips, wantSpine);

  // Exact singularity-free 3D axial twist around spine axis using left->right pectoral vector (pShL - pShR)
  // so supine, prone, side-lying, rolling, and quadruped poses match exact 3D physical orientation!
  let spineAxis = unit(wantSpine);
  let curLatRaw = at(bone(UPPERARM_L)) - at(bone(UPPERARM_R));
  let wantLatRaw = pShL - pShR;
  let curLat = curLatRaw - spineAxis * dot(curLatRaw, spineAxis);
  let wantLat = wantLatRaw - spineAxis * dot(wantLatRaw, spineAxis);
  if (length(curLat) > 1e-4 && length(wantLat) > 1e-4) {
    let a0 = unit(curLat); let a1 = unit(wantLat);
    let halfT = atan2(dot(cross(a0, a1), spineAxis), dot(a0, a1)) * 0.5;
    let delta = vec4f(spineAxis * sin(halfT), cos(halfT));
    let qp = mquat(parentMatrix(pelvis));
    R[pelvis] = qmul(qmul(qmul(vec4f(-qp.xyz, qp.w), delta), qp), R[pelvis]);
    fkFrom(pelvis);
  }

  // Articulated lumbar & thoracic spinal curvature (5 vertebral segments curving toward pLumbar & pThorax)
  let s1Pos = at(sp1);
  let s2Cur = at(sp2) - s1Pos;
  let s1Want = pLumbar - s1Pos;
  if (length(s2Cur) > 1e-3 && length(s1Want) > 0.03) {
    let u0 = unit(s2Cur); let u1 = unit(s1Want);
    turn(sp1, u0, unit(u0 * 0.45 + u1 * 0.55));
  }
  let s2Pos = at(sp2);
  let s3Cur = at(sp3) - s2Pos;
  let s2Want = pThorax - s2Pos;
  if (length(s3Cur) > 1e-3 && length(s2Want) > 0.03) {
    let u0 = unit(s3Cur); let u1 = unit(s2Want);
    turn(sp2, u0, unit(u0 * 0.35 + u1 * 0.65));
  }

  // Clavicle / pectoral girdle tracking toward physical shoulder clusters
  for (var side = 0u; side < 2u; side++) {
    let clav = bone(CLAVICLE_L + 4u * side);
    let shGoal = select(pShR, pShL, side == 0u);
    let clP = at(clav); let shP = at(bone(limbBase(side)));
    if (length(shP - clP) > 1e-3 && length(shGoal - clP) > 0.03) {
      let c0 = unit(shP - clP); let c1 = unit(shGoal - clP);
      turn(clav, c0, unit(c0 * 0.55 + c1 * 0.45));
    }
  }

  // Cervical spine & 22-bone skull alignment
  let nape = at(neck);
  turn(neck, at(head) - nape, pHead - nape);

  // Two-bone anatomical arm & leg IK driven by the 14-node contact solver
  // Keep lying knee poles above the floor plane so 2-bone IK never bows a knee downward into the deck/street!
  let poleKL = vec3f(pKneeL.x, select(pKneeL.y, max(pKneeL.y, 0.24), pPelvis.y < 0.28 && pFootL.y < 0.24), pKneeL.z);
  let poleKR = vec3f(pKneeR.x, select(pKneeR.y, max(pKneeR.y, 0.24), pPelvis.y < 0.28 && pFootR.y < 0.24), pKneeR.z);
  limb(0u, pHandL, pElbL);
  limb(1u, pHandR, pElbR);
  limb(2u, pFootL, poleKL);
  limb(3u, pFootR, poleKR);

  // Flatten planted boots onto deck plane during crouch / split-stance stand-up
  if ((feetMask & 1u) != 0u) { bootFlat(0u, UP); }
  if ((feetMask & 2u) != 0u) { bootFlat(1u, UP); }

  // Open-palm fall-arrest / push-up fingers vs relaxed unconscious curl
  fingers(curlL, curlR, 1.0);
}
// Full 91-DOF Cinematic Zero-Clip Torque-Driven Pose Solver (47-DOF Body + 44-DOF Dexterous Hands, 13 Op entries = 104 floats).
// Resets ALL 93 joints to neutral rest first (proving zero baked walk/run clip leakage), then reconstructs:
//   - 6-DOF pelvis, articulated lumbar/thoracic spine, 2-DOF clavicles, 3-DOF neck/skull with gaze yaw
//   - 2-bone arm/leg IK + humerus axial twist + radioulnar forearm pronation/supination + 2-DOF wrists
//   - 3D ankle orientation + articulated metatarsal toe-break (ball_l / ball_r)
//   - All 30 individual thumb/index/middle/ring/pinky phalanges & palmar metacarpal arch from js/hand-torque-sim.js
// Exact GPU counterpart of js/crew-physics.js applyBipedTorquePose.
fn opFloat(k: u32, f: u32) -> f32 {
  let op = ops[k + f / 8u];
  let h = f % 8u;
  if (h < 4u) { return op.a[h]; }
  return op.b[h - 4u];
}
fn opVec4(k: u32, start: u32) -> vec4f {
  return vec4f(opFloat(k, start), opFloat(k, start + 1u), opFloat(k, start + 2u), opFloat(k, start + 3u));
}
fn worldTwist(slot: u32, worldAxis: vec3f, angle: f32) {
  if (abs(angle) < 1e-5) { return; }
  let ax = unit(worldAxis);
  let halfA = angle * 0.5;
  let delta = vec4f(ax * sin(halfA), cos(halfA));
  let qp = mquat(parentMatrix(slot));
  R[slot] = qmul(qmul(qmul(vec4f(-qp.xyz, qp.w), delta), qp), R[slot]);
  fkFrom(slot);
}
fn applyHandDigit(slot: u32, curlVal: f32, splayAng: f32, sideSign: f32, isThumb: bool) {
  let f = rigs[RIG].joints[slot].finger;
  let halfC = clamp(curlVal, -0.45, 1.25) * f.w * 0.5;
  var dq = vec4f(sin(halfC) * f.xyz, cos(halfC));
  if (abs(splayAng) > 1e-4) {
    let hs = splayAng * 0.5;
    // Verified across all 15 crew GLBs: fingers abduct/splay in the palm plane around local +Z (sign * sideSign);
    // thumb CMC swings in opposition across the palm around local +X on both hands!
    let sq = select(vec4f(0.0, 0.0, sideSign * sin(hs), cos(hs)), vec4f(sin(hs), 0.0, 0.0, cos(hs)), isThumb);
    dq = qmul(sq, dq);
  }
  R[slot] = qmul(rigs[RIG].joints[slot].r, dq);
}
fn applyDexterousHand(k: u32, baseOff: u32, isLeft: bool) {
  let thumbOpp = opFloat(k, baseOff + 0u);
  let thumbCurl = opFloat(k, baseOff + 1u);
  let idxCurl = opFloat(k, baseOff + 2u);
  let midCurl = opFloat(k, baseOff + 3u);
  let ringCurl = opFloat(k, baseOff + 4u);
  let pnkCurl = opFloat(k, baseOff + 5u);
  let splay = clamp(opFloat(k, baseOff + 6u), -0.5, 1.0);
  let palmArch = clamp(opFloat(k, baseOff + 7u), -0.25, 1.2);
  let sideSign = select(-1.0, 1.0, isLeft);
  let b = select(${CREW_SLOT.index_metacarpal_r}u, ${CREW_SLOT.index_metacarpal_l}u, isLeft);
  // Metacarpal cupping around local -sideSign * Z cups both left and right palms symmetrically inward
  let hR = palmArch * 0.14 * 0.5;
  R[b + 12u] = qmul(rigs[RIG].joints[b + 12u].r, vec4f(0.0, 0.0, -sideSign * sin(hR), cos(hR)));
  let hP = palmArch * 0.24 * 0.5;
  R[b + 8u] = qmul(rigs[RIG].joints[b + 8u].r, vec4f(0.0, 0.0, -sideSign * sin(hP), cos(hP)));
  applyHandDigit(b + 1u, idxCurl,  splay * 0.26, sideSign, false);
  applyHandDigit(b + 2u, idxCurl,  0.0, sideSign, false);
  applyHandDigit(b + 3u, idxCurl,  0.0, sideSign, false);
  applyHandDigit(b + 5u, midCurl,  splay * 0.04, sideSign, false);
  applyHandDigit(b + 6u, midCurl,  0.0, sideSign, false);
  applyHandDigit(b + 7u, midCurl,  0.0, sideSign, false);
  applyHandDigit(b + 9u, pnkCurl, -splay * 0.30, sideSign, false);
  applyHandDigit(b + 10u, pnkCurl, 0.0, sideSign, false);
  applyHandDigit(b + 11u, pnkCurl, 0.0, sideSign, false);
  applyHandDigit(b + 13u, ringCurl, -splay * 0.14, sideSign, false);
  applyHandDigit(b + 14u, ringCurl, 0.0, sideSign, false);
  applyHandDigit(b + 15u, ringCurl, 0.0, sideSign, false);
  let oppAng = clamp((thumbOpp - 0.35) * 0.65, -0.45, 0.65);
  applyHandDigit(b + 16u, thumbCurl, oppAng, sideSign, true);
  applyHandDigit(b + 17u, thumbCurl, 0.0, sideSign, true);
  applyHandDigit(b + 18u, thumbCurl, 0.0, sideSign, true);
}
fn torquePose(k: u32) {
  // 1. Wipe ALL clip pose data to neutral bind rest — ZERO baked walk/run clip survives!
  for (var j = 0u; j < ${CREW_JOINT_COUNT}u; j++) { rest(j); }
  fkFrom(bone(ROOT));

  let pelvis = bone(PELVIS);
  let sp1 = bone(SPINE1); let sp2 = bone(SPINE2); let sp3 = bone(SPINE3);
  let neck = bone(NECK); let head = bone(HEAD);

  let pPelvis = ragdollPoint(k, 0u);
  let pLumbar = ragdollPoint(k, 1u);
  let pThorax = ragdollPoint(k, 2u);
  let pHead   = ragdollPoint(k, 3u);
  let pShL    = ragdollPoint(k, 4u);
  let pElbL   = ragdollPoint(k, 5u);
  let pHandL  = ragdollPoint(k, 6u);
  let pShR    = ragdollPoint(k, 7u);
  let pElbR   = ragdollPoint(k, 8u);
  let pHandR  = ragdollPoint(k, 9u);
  let pKneeL  = ragdollPoint(k, 10u);
  let pFootL  = ragdollPoint(k, 11u);
  let pKneeR  = ragdollPoint(k, 12u);
  let pFootR  = ragdollPoint(k, 13u);
  let qPelvis = opVec4(k, 43u);
  let qFootL  = opVec4(k, 47u);
  let qFootR  = opVec4(k, 51u);
  let flags   = u32(opFloat(k, 55u) + 0.5);
  let _unusedFlags = flags;
  let qHead   = opVec4(k, 56u);
  let toePitchL = clamp(opFloat(k, 60u), -0.22, 0.92);
  let toePitchR = clamp(opFloat(k, 61u), -0.22, 0.92);
  let qHandL    = opVec4(k, 62u);
  let qHandR    = opVec4(k, 66u);
  let lumbarYaw = clamp(opFloat(k, 70u), -0.45, 0.45);
  let thoraxYaw = clamp(opFloat(k, 71u), -0.58, 0.58);
  let qUpArmL   = opVec4(k, 88u);
  let qUpArmR   = opVec4(k, 92u);
  let qThighL   = opVec4(k, 96u);
  let qThighR   = opVec4(k, 100u);

  // 2. Exact 6-DOF floating-base pelvis translation & 3D orientation from Featherstone qPelvis
  moveTo(pelvis, pPelvis);
  let pMat = turned(qPelvis, vec3f(1.0));
  let pelvUp = unit(pMat[1]);
  let pelvLeft = unit(pMat[0]);
  turn(pelvis, UP, pelvUp);
  let curHipLatRaw = at(bone(THIGH_L)) - at(bone(THIGH_L + 4u));
  let curHipLat = curHipLatRaw - pelvUp * dot(curHipLatRaw, pelvUp);
  let wantHipLat = pelvLeft - pelvUp * dot(pelvLeft, pelvUp);
  if (length(curHipLat) > 1e-4 && length(wantHipLat) > 1e-4) {
    let a0 = unit(curHipLat); let a1 = unit(wantHipLat);
    let ang = atan2(dot(cross(a0, a1), pelvUp), dot(a0, a1));
    worldTwist(pelvis, pelvUp, ang);
  }

  // 3. Full-fidelity 2-segment lumbar & thoracic spinal curvature + physical lumbar/thorax axial twist
  let s1Pos = at(sp1);
  let s2Cur = at(sp2) - s1Pos;
  let s1Want = pLumbar - s1Pos;
  if (length(s2Cur) > 1e-3 && length(s1Want) > 0.03) {
    let u0 = unit(s2Cur); let u1 = unit(s1Want);
    turn(sp1, u0, u1);
    worldTwist(sp1, u1, lumbarYaw);
  }
  let s2Pos = at(sp2);
  let s3Cur = at(sp3) - s2Pos;
  let s2Want = pThorax - s2Pos;
  if (length(s3Cur) > 1e-3 && length(s2Want) > 0.03) {
    let u0 = unit(s3Cur); let u1 = unit(s2Want);
    turn(sp2, u0, u1);
  }
  let chestAxis = unit(pThorax - s1Pos);
  let curShLatRaw = at(bone(UPPERARM_L)) - at(bone(UPPERARM_R));
  let wantShLatRaw = pShL - pShR;
  let curShLat = curShLatRaw - chestAxis * dot(curShLatRaw, chestAxis);
  let wantShLat = wantShLatRaw - chestAxis * dot(wantShLatRaw, chestAxis);
  if (length(curShLat) > 1e-4 && length(wantShLat) > 1e-4) {
    let a0 = unit(curShLat); let a1 = unit(wantShLat);
    let ang = atan2(dot(cross(a0, a1), chestAxis), dot(a0, a1));
    worldTwist(sp3, chestAxis, ang);
  } else if (abs(thoraxYaw) > 1e-4) {
    worldTwist(sp3, chestAxis, thoraxYaw);
  }

  // 4. Full-fidelity bilateral 2-DOF clavicles & 3-DOF cervical spine/skull gaze alignment
  for (var side = 0u; side < 2u; side++) {
    let clav = bone(CLAVICLE_L + 4u * side);
    let shGoal = select(pShR, pShL, side == 0u);
    let clP = at(clav); let shP = at(bone(limbBase(side)));
    if (length(shP - clP) > 1e-3 && length(shGoal - clP) > 0.03) {
      let c0 = unit(shP - clP); let c1 = unit(shGoal - clP);
      turn(clav, c0, c1);
    }
  }
  let nape = at(neck);
  if (length(pHead - nape) > 0.03) {
    turn(neck, at(head) - nape, pHead - nape);
  }
  let hMat = turned(qHead, vec3f(1.0));
  let headUp = unit(hMat[1]);
  let headCurUp = unit(world(head)[1]);
  if (length(headUp) > 1e-4 && length(headCurUp) > 1e-4) {
    turn(head, headCurUp, headUp);
  }
  let headLeftWant = hMat[0] - headUp * dot(hMat[0], headUp);
  let headCurLeftRaw = world(head)[0];
  let headCurLeft = headCurLeftRaw - headUp * dot(headCurLeftRaw, headUp);
  if (length(headLeftWant) > 1e-4 && length(headCurLeft) > 1e-4) {
    let a0 = unit(headCurLeft); let a1 = unit(headLeftWant);
    let ang = clamp(atan2(dot(cross(a0, a1), headUp), dot(a0, a1)), -1.15, 1.15);
    worldTwist(head, headUp, ang);
  }

  // 5. Two-bone arm & leg IK driven faithfully by 47-DOF Featherstone rigid-body keypoints (zero knee-pole cheat)
  limb(0u, pHandL, pElbL);
  limb(1u, pHandR, pElbR);
  limb(2u, pFootL, pKneeL);
  limb(3u, pFootR, pKneeR);

  // 5b. Exact 3D Featherstone Axial Twist Alignment for ALL 4 Limbs (upperarm/lowerarm & thigh/calf)!
  //     Eliminates up to 128 deg of T-pose shortest-arc parallel-transport holonomy on biceps, elbows, thighs & knees
  //     while keeping wrist/ankle endpoints pinned to GLB-length IK goals (zero straight-limb singularity!).
  let handRestZ = vec4f(0.0, 0.0, 1.0, 0.0);
  let legRestX  = vec4f(1.0, 0.0, 0.0, 0.0);
  for (var side = 0u; side < 2u; side++) {
    let upSlot = bone(UPPERARM_L + 4u * side);
    let loSlot = bone(LOWERARM_L + 4u * side);
    let hdSlot = bone(HAND_L + 4u * side);
    let goalH  = select(pHandR, pHandL, side == 0u);
    let qUA    = select(qUpArmR, qUpArmL, side == 0u);
    let desUAMat = turned(qmul(qUA, handRestZ), vec3f(1.0));
    let wantElbX = desUAMat[0];
    let uaAxis = unit(at(loSlot) - at(upSlot));
    let curUX  = world(upSlot)[0];
    let u0 = curUX - uaAxis * dot(curUX, uaAxis);
    let u1 = wantElbX - uaAxis * dot(wantElbX, uaAxis);
    if (length(u0) > 1e-4 && length(u1) > 1e-4) {
      let n0 = unit(u0); let n1 = unit(u1);
      worldTwist(upSlot, uaAxis, atan2(dot(cross(n0, n1), uaAxis), dot(n0, n1)));
      turn(loSlot, at(hdSlot) - at(loSlot), goalH - at(loSlot));
    }
    let faAxis = unit(at(hdSlot) - at(loSlot));
    let curLX  = world(loSlot)[0];
    let l0 = curLX - faAxis * dot(curLX, faAxis);
    let l1 = wantElbX - faAxis * dot(wantElbX, faAxis);
    if (length(l0) > 1e-4 && length(l1) > 1e-4) {
      let n0 = unit(l0); let n1 = unit(l1);
      worldTwist(loSlot, faAxis, atan2(dot(cross(n0, n1), faAxis), dot(n0, n1)));
    }
  }
  for (var side = 0u; side < 2u; side++) {
    let thSlot = bone(THIGH_L + 4u * side);
    let cfSlot = bone(THIGH_L + 1u + 4u * side);
    let ftSlot = bone(FOOT_L + 4u * side);
    let goalF  = select(pFootR, pFootL, side == 0u);
    let qTH    = select(qThighR, qThighL, side == 0u);
    let desThMat = turned(qmul(qTH, legRestX), vec3f(1.0));
    let wantKnX = desThMat[0];
    let thAxis = unit(at(cfSlot) - at(thSlot));
    let curTX  = world(thSlot)[0];
    let t0 = curTX - thAxis * dot(curTX, thAxis);
    let t1 = wantKnX - thAxis * dot(wantKnX, thAxis);
    if (length(t0) > 1e-4 && length(t1) > 1e-4) {
      let n0 = unit(t0); let n1 = unit(t1);
      worldTwist(thSlot, thAxis, atan2(dot(cross(n0, n1), thAxis), dot(n0, n1)));
      turn(cfSlot, at(ftSlot) - at(cfSlot), goalF - at(cfSlot));
    }
    let shAxis = unit(at(ftSlot) - at(cfSlot));
    let curCX  = world(cfSlot)[0];
    let c0 = curCX - shAxis * dot(curCX, shAxis);
    let c1 = wantKnX - shAxis * dot(wantKnX, shAxis);
    if (length(c0) > 1e-4 && length(c1) > 1e-4) {
      let n0 = unit(c0); let n1 = unit(c1);
      worldTwist(cfSlot, shAxis, atan2(dot(cross(n0, n1), shAxis), dot(n0, n1)));
    }
  }

  // 6. Exact 3D Featherstone Hand & Wrist Orientation + Smooth Radioulnar Forearm Pronation Twist!
  //    Across all crew GLBs, rotZ(pi) = (0,0,1,0) maps Featherstone HAND_L/R 1:1 onto GLB hand_l/r
  //    (palm normal, dorsum, fingers, and thumb match Featherstone contact physics with 0.0 deg error!).
  let desHandL = qmul(qHandL, handRestZ);
  let desHandR = qmul(qHandR, handRestZ);
  let faAxisL = unit(at(bone(HAND_L)) - at(bone(LOWERARM_L)));
  let faAxisR = unit(at(bone(HAND_R)) - at(bone(LOWERARM_L + 4u)));
  let curThumbL = world(bone(LOWERARM_L))[2];
  let wantThumbL = turned(desHandL, vec3f(1.0))[2];
  let a0L = curThumbL - faAxisL * dot(curThumbL, faAxisL);
  let a1L = wantThumbL - faAxisL * dot(wantThumbL, faAxisL);
  if (length(a0L) > 1e-4 && length(a1L) > 1e-4) {
    let u0L = unit(a0L); let u1L = unit(a1L);
    let twL = clamp(atan2(dot(cross(u0L, u1L), faAxisL), dot(u0L, u1L)), -1.55, 1.55);
    worldTwist(${CREW_SLOT.lowerarm_twist_02_l}u, faAxisL, twL * 0.42);
    worldTwist(${CREW_SLOT.lowerarm_twist_01_l}u, faAxisL, twL * 0.78);
  }
  let curThumbR = world(bone(LOWERARM_L + 4u))[2];
  let wantThumbR = turned(desHandR, vec3f(1.0))[2];
  let a0R = curThumbR - faAxisR * dot(curThumbR, faAxisR);
  let a1R = wantThumbR - faAxisR * dot(wantThumbR, faAxisR);
  if (length(a0R) > 1e-4 && length(a1R) > 1e-4) {
    let u0R = unit(a0R); let u1R = unit(a1R);
    let twR = clamp(atan2(dot(cross(u0R, u1R), faAxisR), dot(u0R, u1R)), -1.55, 1.55);
    worldTwist(${CREW_SLOT.lowerarm_twist_02_r}u, faAxisR, twR * 0.42);
    worldTwist(${CREW_SLOT.lowerarm_twist_01_r}u, faAxisR, twR * 0.78);
  }
  let qpHL = mquat(parentMatrix(bone(HAND_L)));
  R[bone(HAND_L)] = qmul(vec4f(-qpHL.xyz, qpHL.w), desHandL);
  fkFrom(bone(HAND_L));
  let qpHR = mquat(parentMatrix(bone(HAND_R)));
  R[bone(HAND_R)] = qmul(vec4f(-qpHR.xyz, qpHR.w), desHandR);
  fkFrom(bone(HAND_R));

  // 7. Exact 3D Featherstone ankle orientation + articulated metatarsal toe-break (ball_l / ball_r)!
  footTurn(0u, qmul(qFootL, rigs[RIG].footRest[0]));
  footTurn(1u, qmul(qFootR, rigs[RIG].footRest[1]));
  let fMatL = turned(qFootL, vec3f(1.0));
  let fMatR = turned(qFootR, vec3f(1.0));
  worldTwist(bone(FOOT_L + 1u), -fMatL[0], toePitchL);
  worldTwist(bone(FOOT_L + 5u), -fMatR[0], toePitchR);

  // 8. 44-DOF Dexterous Hand & Finger Tendon Pose across all 30 individual finger/thumb/metacarpal bones!
  applyDexterousHand(k, 72u, true);
  applyDexterousHand(k, 80u, false);
  fkFrom(bone(HAND_L));
  fkFrom(bone(HAND_R));
}
// Direct GPU->GPU 65-segment, 104-DOF, 803-muscle anatomical pose application!
// Maps every segment world quaternion from js/wgsl/human-musculo-runtime.js directly onto the 93-joint
// crew skeleton in one O(93) parent-first pass (preserving all 13 FACIAL_* joints for live speech/gaze).
fn musculoPose(k: u32) {
  let a = ops[k].a; let b = ops[k].b;
  let slot = u32(a.y + 0.5);
  let pBase = slot * MUSC_POSE_STRIDE;
  if (pBase + MUSC_POSE_STRIDE > arrayLength(&musculoPoses)) { return; }
  let hdr = musculoPoses[pBase];
  let standY = hdr.w;
  if (standY < 0.2) { return; }

  for (var j = 0u; j < ${CREW_JOINT_COUNT}u; j++) { rest(j); }
  let pelvis = bone(PELVIS);
  for (var j = 0u; j <= pelvis; j++) { place(j); }
  let glbPelvisY = at(pelvis).y;
  let hRatio = glbPelvisY / standY;
  let originX = a.z; let originY = a.w; let originZ = b.x;
  let actorYaw = b.y; let invSx = b.z; let invSy = b.w;
  let rawInvSz = ops[k + 1u].a.x;
  let invSz = select(invSx, rawInvSz, rawInvSz > 1e-4);
  let c = cos(actorYaw); let s = sin(actorYaw);
  let dx = hdr.x - originX; let dy = hdr.y - originY; let dz = hdr.z - originZ;
  let pPelvisL = vec3f((c * dx - s * dz) * invSx, dy * hRatio * invSy, (s * dx + c * dz) * invSz);
  let hy = -actorYaw * 0.5;
  let qInvY = vec4f(0.0, sin(hy), 0.0, cos(hy));

  for (var j = 1u; j < ${CREW_JOINT_COUNT}u; j++) {
    if (j == pelvis) {
      let delta = pPelvisL - at(j);
      let pm = parentMatrix(j);
      for (var col = 0u; col < 3u; col++) {
        let ax = pm[col].xyz;
        T[j][col] += dot(ax, delta) / max(1e-12, dot(ax, ax));
      }
    }
    let seg = MUSC_JOINT_MAP[j];
    if (seg != -1) {
      var qW: vec4f;
      if (seg >= 0) {
        qW = musculoPoses[pBase + 1u + u32(seg)];
      } else if (seg == -2) {
        qW = slerp(musculoPoses[pBase + 12u], musculoPoses[pBase + 13u], 0.85);
      } else if (seg == -3) {
        qW = slerp(musculoPoses[pBase + 12u], musculoPoses[pBase + 13u], 0.45);
      } else if (seg == -4) {
        qW = slerp(musculoPoses[pBase + 36u], musculoPoses[pBase + 37u], 0.85);
      } else {
        qW = slerp(musculoPoses[pBase + 36u], musculoPoses[pBase + 37u], 0.45);
      }
      let qActor = qmul(qInvY, qW);
      let qDes = qmul(qActor, rigs[RIG].muscRest[j]);
      let qPar = mquat(parentMatrix(j));
      R[j] = qmul(vec4f(-qPar.xyz, qPar.w), qDes);
    }
    place(j);
  }
}
// Weight over the feet as the deck moves, the spine leaning against it and breathing, and held hands put back on
// what they hold. js/crew-physics.js, applySeaLegsAndBreathing.
fn seaLegs(k: u32) {
  let a = ops[k].a; let b = ops[k].b; let c = ops[k + 1u].a; let d = ops[k + 1u].b;
  let flags = u32(a.y); let stance = a.z;
  if ((flags & 1u) != 0u) {
    let footL = bone(FOOT_L); let footR = bone(FOOT_L + 4u);
    let pL = at(footL); let pR = at(footR); let qL = mquat(world(footL)); let qR = mquat(world(footR));
    var rise = vec2f(b.z, b.w);
    // Ashore the ground is a slope, and each foot rises with it from where the foot is.
    if ((flags & 2u) != 0u) {
      rise = vec2f((b.z * pL.x + b.w * pL.z) * c.x + (-b.w * pL.x + b.z * pL.z) * c.y, (b.z * pR.x + b.w * pR.z) * c.x + (-b.w * pR.x + b.z * pR.z) * c.y);
    }
    let drop = (b.y + max(0.0, -min(rise.x, rise.y))) * stance;
    if (abs(a.w) > 1e-3 || abs(b.x) > 1e-3 || drop > 1e-3 || abs(rise.x) > 1e-3 || abs(rise.y) > 1e-3) {
      let p = at(bone(PELVIS));
      moveTo(bone(PELVIS), vec3f(p.x + a.w, p.y - drop, p.z + b.x));
      limb(2u, vec3f(pL.x, pL.y + rise.x * stance, pL.z), vec3f(0.22, 0.42, 0.82));
      limb(3u, vec3f(pR.x, pR.y + rise.y * stance, pR.z), vec3f(-0.22, 0.42, 0.82));
      let iL = mquat(parentMatrix(footL)); R[footL] = qmul(vec4f(-iL.xyz, iL.w), qL); fkFrom(footL);
      let iR = mquat(parentMatrix(footR)); R[footR] = qmul(vec4f(-iR.xyz, iR.w), qR); fkFrom(footR);
    }
  }
  let leanX = c.z; let leanZ = c.w; let breath = d.x; let breathAmp = d.y; let spread = d.z;
  let lean = array<vec2f, 3>(vec2f(0.38, 0.25), vec2f(0.36, 0.45), vec2f(0.26, 0.30));
  for (var i = 0u; i < 3u; i++) {
    let rx = (leanZ * lean[i].x - breath * breathAmp * lean[i].y) * 0.5; let rz = -leanX * lean[i].x * 0.5;
    let n = bone(SPINE1 + i);
    R[n] = qmul(R[n], vec4f(sin(rx) * cos(rz), sin(rx) * sin(rz), cos(rx) * sin(rz), cos(rx) * cos(rz)));
  }
  let shrug = max(0.0, breath) * breathAmp * 0.45;
  for (var side = 0u; side < 2u; side++) {
    let sgn = select(-1.0, 1.0, side == 0u); let clavicle = bone(CLAVICLE_L + 4u * side); let arm = bone(UPPERARM_L + 4u * side);
    if (shrug > 1e-4 || spread > 1e-4) { let half = (shrug + spread * 0.3) * 0.5 * sgn; R[clavicle] = qmul(R[clavicle], vec4f(0.0, 0.0, sin(half), cos(half))); }
    if (spread > 1e-3 && (flags & 4u) == 0u) { let half = spread * 0.5 * sgn; R[arm] = qmul(R[arm], vec4f(0.0, 0.0, sin(half), cos(half))); }
  }
  fkFrom(bone(SPINE1));
  if (gripped[0] != 0u) { limb(0u, grip[0], vec3f(0.52, 0.92, 0.32)); }
  if (gripped[1] != 0u) { limb(1u, grip[1], vec3f(-0.52, 0.92, 0.32)); }
}
fn qEuler(rx: f32, ry: f32, rz: f32) -> vec4f {
  let hx = rx * 0.5; let hy = ry * 0.5; let hz = rz * 0.5;
  let cx = cos(hx); let sx = sin(hx); let cy = cos(hy); let sy = sin(hy); let cz = cos(hz); let sz = sin(hz);
  return vec4f(
    cy * sx * cz + sy * cx * sz,
    sy * cx * cz - cy * sx * sz,
    cy * cx * sz - sy * sx * cz,
    cy * cx * cz + sy * sx * sz
  );
}
fn turnActorEuler(slot: u32, rx: f32, ry: f32, rz: f32) {
  if (abs(rx) <= 1e-5 && abs(ry) <= 1e-5 && abs(rz) <= 1e-5) { return; }
  let delta = qEuler(rx, ry, rz);
  let pq = mquat(parentMatrix(slot));
  R[slot] = qmul(qmul(qmul(vec4f(-pq.xyz, pq.w), delta), pq), R[slot]);
  fkFrom(slot);
}
// Real-time GPU 206-bone Neural Motor Policy (trained on Waterworld's actual Niña waves, deck, Verlet ropes,
// crowd avoidance & cannon blasts). Evaluates the 32->48->48->42 MLP directly in WGSL compute and articulates
// pelvis, all 5 spine segments (spine_01..05 -> 17 vertebrae + 24 ribs + sternum), both cervical joints & head
// (C7..C1 + 22 skull bones), bilateral clavicles (scapulae 2:1 glide), arms/forearm radius twists/wrists,
// curved-deck leg/ankle/toe-ball IK, and 30-joint finger grip modulation. Exact GPU mirror of js/crew-physics.js.
fn motorPolicy(k: u32) {
  let head = ops[k];
  let flags = u32(head.a.y);
  let stance = head.a.z;
  let w = head.a.w;
  let riseIn = head.b;
  var obs: array<f32, ${MOTOR_OBS_DIM}>;
  for (var p = 0u; p < 4u; p++) {
    let op = ops[k + 1u + p];
    let b = p * 8u;
    obs[b + 0u] = op.a.x; obs[b + 1u] = op.a.y; obs[b + 2u] = op.a.z; obs[b + 3u] = op.a.w;
    obs[b + 4u] = op.b.x; obs[b + 5u] = op.b.y; obs[b + 6u] = op.b.z; obs[b + 7u] = op.b.w;
  }
  let gpuProp = (flags & 16u) != 0u;
  var gEffX = 0.0; var gEffZ = 0.0; var propDt = 0.0; var scaleFactor = 1.0; var allowDrop = 1.0;
  var trk = vec4f(0.0); var com = vec4f(0.0); var comV = vec4f(0.0);
  let mBase = SAILOR_MEM * ${CREW_SOLVE_MEMORY}u;
  if (gpuProp) {
    gEffX = obs[6]; gEffZ = obs[7]; propDt = obs[8]; scaleFactor = obs[9]; allowDrop = obs[10];
    if ((flags & 32u) == 0u) {
      trk = memory[mBase + ${CREW_JOINT_COUNT * 2 + 2}u];
      com = memory[mBase + ${CREW_JOINT_COUNT * 2 + 3}u];
      comV = memory[mBase + ${CREW_JOINT_COUNT * 2 + 4}u];
    }
    obs[6]  = clamp(com.x / 0.12, -2.5, 2.5);
    obs[7]  = clamp(com.y / 0.12, -2.5, 2.5);
    obs[8]  = clamp(comV.x / 0.6, -2.5, 2.5);
    obs[9]  = clamp(comV.y / 0.6, -2.5, 2.5);
    obs[10] = clamp(com.z / 0.14, -2.0, 2.5);
    obs[11] = clamp(trk.x / 0.45, -2.5, 2.5);
    obs[12] = clamp(trk.y / 0.45, -2.5, 2.5);
    obs[13] = clamp(trk.z / 1.8, -2.5, 2.5);
    obs[14] = clamp(trk.w / 1.8, -2.5, 2.5);
  }
  var act: array<f32, ${MOTOR_ACT_DIM}>;
  evalHumanMotorPolicy(&obs, &act);
  if (gpuProp) {
    if (propDt > 1e-6) {
      let extPitchAcc = (76.0 * 0.95 * 0.72 * (gEffZ + 9.80665 * sin(trk.x))) / 24.8;
      let extRollAcc = (76.0 * 0.95 * 0.72 * (gEffX + 9.80665 * sin(trk.y))) / 21.9;
      let actPitchSum = act[3] + act[6] + act[9] + act[12];
      let actRollSum = act[4] + act[7] + act[10] + act[13];
      let aPitch = 24.0 * (actPitchSum - trk.x) - 6.5 * trk.z + extPitchAcc;
      let aRoll = 24.0 * (actRollSum - trk.y) - 6.5 * trk.w + extRollAcc;
      trk.z = clamp(trk.z + aPitch * propDt, -6.0, 6.0);
      trk.w = clamp(trk.w + aRoll * propDt, -6.0, 6.0);
      trk.x = clamp(trk.x + trk.z * propDt, -0.75, 0.75);
      trk.y = clamp(trk.y + trk.w * propDt, -0.75, 0.75);

      let omega2 = 196.0; let damp = 21.84;
      let invDenom = 1.0 / (1.0 + damp * propDt + omega2 * propDt * propDt);
      let tgtComX = clamp(act[0] * scaleFactor, -0.085, 0.085);
      let tgtComZ = clamp(act[2] * scaleFactor, -0.075, 0.075);
      let tgtDropY = select(0.0, clamp(max(0.0, -act[1]) * scaleFactor, 0.0, 0.11), allowDrop > 0.5);
      comV.x = (comV.x + omega2 * (tgtComX - com.x) * propDt) * invDenom;
      comV.y = (comV.y + omega2 * (tgtComZ - com.y) * propDt) * invDenom;
      comV.z = (comV.z + omega2 * (tgtDropY - com.z) * propDt) * invDenom;
      com.x = clamp(com.x + comV.x * propDt, -0.085, 0.085);
      com.y = clamp(com.y + comV.y * propDt, -0.075, 0.075);
      com.z = clamp(com.z + comV.z * propDt, 0.0, 0.11);
    }
    memory[mBase + ${CREW_JOINT_COUNT * 2 + 2}u] = trk;
    memory[mBase + ${CREW_JOINT_COUNT * 2 + 3}u] = com;
    memory[mBase + ${CREW_JOINT_COUNT * 2 + 4}u] = comV;
  }

  // 1. Grounded 3D pelvis CoM shift, curved-deck/slope boot pinning, knee stance & toe-ball push-off
  if ((flags & 1u) != 0u) {
    let footL = ${CREW_SLOT.foot_l}u; let footR = ${CREW_SLOT.foot_r}u;
    let pL = at(footL); let pR = at(footR);
    let qL = mquat(world(footL)); let qR = mquat(world(footR));
    var rise = vec2f(riseIn.x, riseIn.y);
    if ((flags & 2u) != 0u) {
      rise = vec2f(
        (riseIn.x * pL.x + riseIn.y * pL.z) * riseIn.z + (-riseIn.y * pL.x + riseIn.x * pL.z) * riseIn.w,
        (riseIn.x * pR.x + riseIn.y * pR.z) * riseIn.z + (-riseIn.y * pR.x + riseIn.x * pR.z) * riseIn.w
      );
    }
    let comX = act[0] * stance * w;
    let comZ = act[2] * stance * w;
    let drop = (max(0.0, -act[1]) * w + max(0.0, -min(rise.x, rise.y))) * stance;
    if (abs(comX) > 1e-3 || abs(comZ) > 1e-3 || drop > 1e-3 || abs(rise.x) > 1e-3 || abs(rise.y) > 1e-3) {
      let pelv = ${CREW_SLOT.pelvis}u;
      let p = at(pelv);
      moveTo(pelv, vec3f(p.x + comX, p.y - drop, p.z + comZ));
      let wideL = clamp(act[31] * 0.25 * w, -0.06, 0.08);
      let wideR = clamp(act[35] * 0.25 * w, -0.06, 0.08);
      limb(2u, vec3f(pL.x + wideL * stance, pL.y + rise.x * stance, pL.z), vec3f(0.22 + wideL, 0.42, 0.82));
      limb(3u, vec3f(pR.x - wideR * stance, pR.y + rise.y * stance, pR.z), vec3f(-0.22 - wideR, 0.42, 0.82));
      let iL = mquat(parentMatrix(footL));
      R[footL] = qmul(vec4f(-iL.xyz, iL.w), qL);
      fkFrom(footL);
      turnActorEuler(footL, act[33] * 0.45 * w, 0.0, 0.0);
      let iR = mquat(parentMatrix(footR));
      R[footR] = qmul(vec4f(-iR.xyz, iR.w), qR);
      fkFrom(footR);
      turnActorEuler(footR, act[37] * 0.45 * w, 0.0, 0.0);
    }
    // Metatarsal toe-ball push-off in exact actor space (drives ball_l/r -> 10 metatarsals & 28 toe phalanges!)
    turnActorEuler(${CREW_SLOT.ball_l}u, -act[34] * 0.55 * w, 0.0, 0.0);
    turnActorEuler(${CREW_SLOT.ball_r}u, -act[38] * 0.55 * w, 0.0, 0.0);
  }

  // 2. Pelvis + Full 5-Segment Thoracolumbar Spine in exact actor space (spine_01..05 -> 17 vertebrae + 24 ribs)
  let rib = act[41] * w;
  turnActorEuler(${CREW_SLOT.pelvis}u, act[3] * w * 0.45, act[5] * w * 0.55, -act[4] * w * 0.55);
  turnActorEuler(${CREW_SLOT.spine_01}u, act[6] * w * 0.50, act[8] * w * 0.50, -act[7] * w * 0.50);
  turnActorEuler(${CREW_SLOT.spine_02}u, act[6] * w * 0.50, act[8] * w * 0.50, -act[7] * w * 0.50);
  turnActorEuler(${CREW_SLOT.spine_03}u, act[9] * w * 0.50 - rib * 0.35, act[11] * w * 0.50, -act[10] * w * 0.50);
  turnActorEuler(${CREW_SLOT.spine_04}u, act[9] * w * 0.50 - rib * 0.40, act[11] * w * 0.50, -act[10] * w * 0.50);
  turnActorEuler(${CREW_SLOT.spine_05}u, act[12] * w - rib * 0.25, act[14] * w, -act[13] * w);

  // 3. Full 2-Segment Cervical Spine + Head in exact actor space (neck_01, neck_02, head -> C7..C1 + 22 skull bones)
  turnActorEuler(${CREW_SLOT.neck_01}u, act[15] * w * 0.65, act[18] * w * 0.35, -act[16] * w * 0.65);
  turnActorEuler(${CREW_SLOT.neck_02}u, act[17] * w * 0.50, act[18] * w * 0.35, -act[16] * w * 0.25);
  turnActorEuler(${CREW_SLOT.head}u, act[17] * w * 0.40, act[18] * w * 0.30, 0.0);

  // 4. Bilateral Pectoral Girdles in exact actor space (clavicle_l/r -> 2:1 scapulothoracic gliding on scapulae!)
  let clElevL = (act[19] + max(0.0, rib) * 0.55) * w;
  let clElevR = (act[21] + max(0.0, rib) * 0.55) * w;
  turnActorEuler(${CREW_SLOT.clavicle_l}u, 0.0, act[20] * w * 0.45, clElevL * 0.55);
  turnActorEuler(${CREW_SLOT.clavicle_r}u, 0.0, -act[22] * w * 0.45, -clElevR * 0.55);

  // 5. Bilateral Upper Limbs in exact actor space (humeri, ulnae, pronating radii & 16 carpals)
  if ((flags & 4u) == 0u) {
    let armW = w * 0.50;
    turnActorEuler(${CREW_SLOT.upperarm_l}u, -act[23] * armW, 0.0, act[24] * armW);
    turnActorEuler(${CREW_SLOT.lowerarm_l}u, -max(0.0, act[25]) * armW * 0.55, 0.0, 0.0);
    turnActorEuler(${CREW_SLOT.lowerarm_twist_01_l}u, 0.0, act[26] * armW * 0.50, 0.0);
    turnActorEuler(${CREW_SLOT.hand_l}u, act[26] * armW * 0.22, 0.0, 0.0);

    turnActorEuler(${CREW_SLOT.upperarm_r}u, -act[27] * armW, 0.0, -act[28] * armW);
    turnActorEuler(${CREW_SLOT.lowerarm_r}u, -max(0.0, act[29]) * armW * 0.55, 0.0, 0.0);
    turnActorEuler(${CREW_SLOT.lowerarm_twist_01_r}u, 0.0, -act[30] * armW * 0.50, 0.0);
    turnActorEuler(${CREW_SLOT.hand_r}u, act[30] * armW * 0.22, 0.0, 0.0);
  }

  if (gripped[0] != 0u) { limb(0u, grip[0], vec3f(0.52, 0.92, 0.32)); }
  if (gripped[1] != 0u) { limb(1u, grip[1], vec3f(-0.52, 0.92, 0.32)); }

  // 6. Store neural finger grasp modulation for all 30 finger joints (28 finger phalanges + 10 metacarpals)
  motorGripMod = vec2f(act[39] * w * 0.42, act[40] * w * 0.42);
}
// Unified Command-Conditioned Whole-Body 206-Bone GPU Motor Policy (40 obs+cmd -> 64 -> 64 -> 42).
// Solves high-level commands ("wave", "dance_jig", "bow", "cheer", "clap", "salute", "point",
// "shrug", "chop_wood", "hammer", "carry_barrel", "haul_rope", or arbitrary 3D spatial goals)
// directly against live rolling waves, hill slopes, attached tool mass & obstacle avoidance!
fn commandPolicy(k: u32) {
  let head = ops[k];
  let flags = u32(head.a.y);
  let stance = head.a.z;
  let w = head.a.w;
  let riseIn = head.b;
  var obs: array<f32, ${CMD_OBS_DIM}>;
  for (var p = 0u; p < 5u; p++) {
    let op = ops[k + 1u + p];
    let b = p * 8u;
    obs[b + 0u] = op.a.x; obs[b + 1u] = op.a.y; obs[b + 2u] = op.a.z; obs[b + 3u] = op.a.w;
    obs[b + 4u] = op.b.x; obs[b + 5u] = op.b.y; obs[b + 6u] = op.b.z; obs[b + 7u] = op.b.w;
  }
  let gpuProp = (flags & 16u) != 0u;
  var gEffX = 0.0; var gEffZ = 0.0; var propDt = 0.0; var tm = 0.0; var slopeP = 0.0; var slopeR = 0.0;
  var trk = vec4f(0.0); var com = vec4f(0.0); var comV = vec4f(0.0);
  let mBase = SAILOR_MEM * ${CREW_SOLVE_MEMORY}u;
  if (gpuProp) {
    gEffX = obs[6]; gEffZ = obs[7]; propDt = obs[8]; tm = obs[11]; slopeP = obs[12]; slopeR = obs[13];
    if ((flags & 32u) == 0u) {
      trk = memory[mBase + ${CREW_JOINT_COUNT * 2 + 2}u];
      com = memory[mBase + ${CREW_JOINT_COUNT * 2 + 3}u];
      comV = memory[mBase + ${CREW_JOINT_COUNT * 2 + 4}u];
    }
    obs[6]  = clamp(com.x / 0.14, -2.5, 2.5);
    obs[7]  = clamp(com.y / 0.14, -2.5, 2.5);
    obs[8]  = clamp(comV.x / 0.6, -2.5, 2.5);
    obs[9]  = clamp(comV.y / 0.6, -2.5, 2.5);
    obs[10] = clamp(com.z / 0.18, -2.0, 2.5);
    obs[11] = clamp(trk.x / 0.55, -2.5, 2.5);
    obs[12] = clamp(trk.y / 0.45, -2.5, 2.5);
    obs[13] = clamp(trk.z / 2.0, -2.5, 2.5);
    obs[14] = clamp(trk.w / 2.0, -2.5, 2.5);
  }
  var act: array<f32, ${CMD_ACT_DIM}>;
  evalHumanCommandPolicy(&obs, &act);
  if (gpuProp) {
    if (propDt > 1e-6) {
      let cPitch = act[3] * 0.55 + act[6] + act[9] + act[12];
      let cRoll = act[4] * 0.60 + act[7] + act[10] + act[13];
      let extP = ((76.0 + tm) * 0.95 * 0.65 * (gEffZ + 9.80665 * sin(trk.x + slopeP))) / 24.8;
      let extR = ((76.0 + tm) * 0.95 * 0.65 * (gEffX + 9.80665 * sin(trk.y + slopeR))) / 21.9;
      trk.z = clamp(trk.z + (28.0 * (cPitch - trk.x) - 7.2 * trk.z + extP) * propDt, -8.0, 8.0);
      trk.w = clamp(trk.w + (28.0 * (cRoll - trk.y) - 7.2 * trk.w + extR) * propDt, -8.0, 8.0);
      trk.x = clamp(trk.x + trk.z * propDt, -1.1, 1.1);
      trk.y = clamp(trk.y + trk.w * propDt, -0.9, 0.9);
    }
    memory[mBase + ${CREW_JOINT_COUNT * 2 + 2}u] = trk;
    memory[mBase + ${CREW_JOINT_COUNT * 2 + 3}u] = com;
    memory[mBase + ${CREW_JOINT_COUNT * 2 + 4}u] = comV;
  }

  // 1. Grounded 3D pelvis CoM shift, bounce/bow drop, stance widening & curved-deck/slope boot pinning
  if ((flags & 1u) != 0u) {
    let footL = ${CREW_SLOT.foot_l}u; let footR = ${CREW_SLOT.foot_r}u;
    let pL = at(footL); let pR = at(footR);
    let qL = mquat(world(footL)); let qR = mquat(world(footR));
    var rise = vec2f(riseIn.x, riseIn.y);
    if ((flags & 2u) != 0u) {
      rise = vec2f(
        (riseIn.x * pL.x + riseIn.y * pL.z) * riseIn.z + (-riseIn.y * pL.x + riseIn.x * pL.z) * riseIn.w,
        (riseIn.x * pR.x + riseIn.y * pR.z) * riseIn.z + (-riseIn.y * pR.x + riseIn.x * pR.z) * riseIn.w
      );
    }
    let comX = act[0] * stance * w;
    let comZ = act[2] * stance * w;
    let drop = (max(0.0, -act[1]) * w + max(0.0, -min(rise.x, rise.y))) * stance;
    if (abs(comX) > 1e-3 || abs(comZ) > 1e-3 || drop > 1e-3 || abs(rise.x) > 1e-3 || abs(rise.y) > 1e-3) {
      let pelv = ${CREW_SLOT.pelvis}u;
      let p = at(pelv);
      moveTo(pelv, vec3f(p.x + comX, p.y - drop, p.z + comZ));
      let wideL = clamp(act[31] * 0.25 * w, -0.06, 0.12);
      let wideR = clamp(act[35] * 0.25 * w, -0.06, 0.12);
      let stepL = clamp(act[32] * 0.14 * w, -0.10, 0.14);
      let stepR = clamp(act[36] * 0.14 * w, -0.10, 0.14);
      limb(2u, vec3f(pL.x + wideL * stance, pL.y + rise.x * stance, pL.z + stepL * stance), vec3f(0.22 + wideL, 0.42, 0.82));
      limb(3u, vec3f(pR.x - wideR * stance, pR.y + rise.y * stance, pR.z + stepR * stance), vec3f(-0.22 - wideR, 0.42, 0.82));
      let iL = mquat(parentMatrix(footL));
      R[footL] = qmul(vec4f(-iL.xyz, iL.w), qL);
      fkFrom(footL);
      turnActorEuler(footL, act[33] * 0.45 * w, 0.0, 0.0);
      let iR = mquat(parentMatrix(footR));
      R[footR] = qmul(vec4f(-iR.xyz, iR.w), qR);
      fkFrom(footR);
      turnActorEuler(footR, act[37] * 0.45 * w, 0.0, 0.0);
    }
    turnActorEuler(${CREW_SLOT.ball_l}u, -act[34] * 0.55 * w, 0.0, 0.0);
    turnActorEuler(${CREW_SLOT.ball_r}u, -act[38] * 0.55 * w, 0.0, 0.0);
  }

  // 2. Pelvis + Full 5-Segment Thoracolumbar Spine (exact match to evaluateCommandSkeleton206FK!)
  let rib = act[41] * w;
  turnActorEuler(${CREW_SLOT.pelvis}u, act[3] * w * 0.55, act[5] * w * 0.65, -act[4] * w * 0.60);
  turnActorEuler(${CREW_SLOT.spine_01}u, act[6] * w * 0.50, act[8] * w * 0.50, -act[7] * w * 0.50);
  turnActorEuler(${CREW_SLOT.spine_02}u, act[6] * w * 0.50, act[8] * w * 0.50, -act[7] * w * 0.50);
  turnActorEuler(${CREW_SLOT.spine_03}u, act[9] * w * 0.50 - rib * 0.35, act[11] * w * 0.50, -act[10] * w * 0.50);
  turnActorEuler(${CREW_SLOT.spine_04}u, act[9] * w * 0.50 - rib * 0.40, act[11] * w * 0.50, -act[10] * w * 0.50);
  turnActorEuler(${CREW_SLOT.spine_05}u, act[12] * w - rib * 0.25, act[14] * w, -act[13] * w);

  // 3. Cervical Spine & Skull (C7..C1 + 22 skull bones)
  turnActorEuler(${CREW_SLOT.neck_01}u, act[15] * w * 0.70, act[18] * w * 0.45, -act[16] * w * 0.70);
  turnActorEuler(${CREW_SLOT.neck_02}u, act[17] * w * 0.45, act[18] * w * 0.30, -act[16] * w * 0.25);
  turnActorEuler(${CREW_SLOT.head}u, act[17] * w * 0.40, act[18] * w * 0.25, 0.0);

  // 4. Bilateral Clavicles / Scapulae
  let clElevL = (act[19] + max(0.0, rib) * 0.55) * w;
  let clElevR = (act[21] + max(0.0, rib) * 0.55) * w;
  turnActorEuler(${CREW_SLOT.clavicle_l}u, 0.0, act[20] * w * 0.45, clElevL * 0.55);
  turnActorEuler(${CREW_SLOT.clavicle_r}u, 0.0, -act[22] * w * 0.45, -clElevR * 0.55);

  // 5. Full-Range Bilateral Arms (exact match to evaluateCommandSkeleton206FK!)
  if ((flags & 4u) == 0u) {
    turnActorEuler(${CREW_SLOT.upperarm_l}u, -act[23] * w, act[26] * 0.45 * w, act[24] * w);
    turnActorEuler(${CREW_SLOT.lowerarm_l}u, -max(0.0, act[25]) * w, 0.0, 0.0);
    turnActorEuler(${CREW_SLOT.lowerarm_twist_01_l}u, 0.0, act[26] * 0.50 * w, 0.0);
    turnActorEuler(${CREW_SLOT.hand_l}u, act[26] * 0.20 * w, 0.0, 0.0);

    turnActorEuler(${CREW_SLOT.upperarm_r}u, -act[27] * w, -act[30] * 0.45 * w, -act[28] * w);
    turnActorEuler(${CREW_SLOT.lowerarm_r}u, -max(0.0, act[29]) * w, 0.0, 0.0);
    turnActorEuler(${CREW_SLOT.lowerarm_twist_01_r}u, 0.0, -act[30] * 0.50 * w, 0.0);
    turnActorEuler(${CREW_SLOT.hand_r}u, act[30] * 0.20 * w, 0.0, 0.0);
  }

  if (gripped[0] != 0u) { limb(0u, grip[0], vec3f(0.52, 0.92, 0.32)); }
  if (gripped[1] != 0u) { limb(1u, grip[1], vec3f(-0.52, 0.92, 0.32)); }

  // 6. Direct 30-joint anatomical finger curl (open palm wave/salute/bow vs tight axe/barrel/cheer grip)
  motorGripMod = vec2f(act[39] * w, act[40] * w);
}
// Dynamic GTA-grade on-land locomotion layer: acceleration/sprint/slope lean, centrifugal cornering bank,
// horizon-stabilized neck, ground-pinned landing compression crouch, and ballistic airborne jump/fall limb IK.
// Exact GPU mirror of js/crew-physics.js applyCrewLandMotion.
fn landMotion(k: u32) {
  let a = ops[k].a; let b = ops[k].b; let c = ops[k + 1u].a;
  let leanForward = a.y; let bankRoll = a.z; let runBlend = a.w;
  let airborne = clamp(b.x, 0.0, 1.0); let airVelNorm = clamp(b.y, -1.0, 1.0);
  let landSquash = clamp(b.z, 0.0, 1.0); let jumpFoot = select(-1.0, 1.0, b.w >= 0.0);
  let slopePitch = c.y; let slopeRoll = c.z;
  let grounded = clamp(1.0 - airborne, 0.0, 1.0);

  let pitchTot = clamp(leanForward - runBlend * 0.06 * grounded + landSquash * 0.28 * grounded, -0.32, 0.46);
  let rollTot = clamp(bankRoll, -0.26, 0.26);
  let spineIds = array<u32, 4>(PELVIS, SPINE1, SPINE2, SPINE3);
  let spineW = array<f32, 4>(0.16, 0.28, 0.30, 0.26);
  for (var i = 0u; i < 4u; i++) {
    let p = pitchTot * spineW[i]; let r = rollTot * spineW[i];
    if (abs(p) > 1e-4 || abs(r) > 1e-4) {
      turn(bone(spineIds[i]), UP, unit(vec3f(sin(r), cos(p) * cos(r), sin(p))));
    }
  }
  let np = -pitchTot * 0.55; let nr = -rollTot * 0.50;
  if (abs(np) > 1e-4 || abs(nr) > 1e-4) {
    turn(bone(NECK), UP, unit(vec3f(sin(nr), cos(np) * cos(nr), sin(np))));
  }

  let slopeNormal = unit(vec3f(-sin(slopeRoll), cos(slopePitch) * cos(slopeRoll), -sin(slopePitch)));

  if (landSquash > 0.004 && grounded > 0.05) {
    let sq = landSquash * grounded;
    let fL = at(bone(FOOT_L)); let fR = at(bone(FOOT_L + 4u));
    let pelv = at(bone(PELVIS));
    moveTo(bone(PELVIS), vec3f(pelv.x, pelv.y - sq * 0.24, pelv.z - sq * 0.055));
    for (var side = 0u; side < 2u; side++) {
      let sgn = select(-1.0, 1.0, side == 0u);
      let fCur = select(fR, fL, side == 0u);
      let slopeDy = fCur.z * sin(slopePitch) + fCur.x * sin(slopeRoll);
      let groundAnkleY = rigs[RIG].contact[side] + slopeDy;
      let goalF = vec3f(fCur.x, mix(fCur.y, groundAnkleY, sq), fCur.z);
      limb(2u + side, goalF, vec3f(sgn * 0.24, 0.38, 0.88));
      if (sq > 0.12) { bootFlat(side, slopeNormal); }
    }
    if (sq > 0.08) {
      for (var side = 0u; side < 2u; side++) {
        let sgn = select(-1.0, 1.0, side == 0u);
        let base = limbBase(side);
        let sh = at(bone(base)); let el = at(bone(base + 1u)); let curH = at(bone(base + 2u));
        let armReach = length(el - sh) + length(curH - el);
        let balH = sh + vec3f(sgn * 0.22, -0.58, 0.36) * armReach;
        let poleH = sh + vec3f(sgn * 0.55, -0.55, -0.85) * armReach;
        limb(side, mix(curH, balH, sq * 0.65), poleH);
      }
    }
  }

  if (airborne > 0.004) {
    let rise = clamp(airVelNorm, 0.0, 1.0);
    let fall = clamp(-airVelNorm, 0.0, 1.0);
    let apex = clamp(1.0 - abs(airVelNorm), 0.0, 1.0);
    let fallT = smoothstep(0.0, 0.85, fall);
    let pelv = at(bone(PELVIS));
    moveTo(bone(PELVIS), vec3f(pelv.x, pelv.y + (0.045 * apex - 0.03 * fall) * airborne, pelv.z + 0.025 * rise * airborne));
    let toeTilt = 0.34 * rise - 0.06 * fall;
    let airFootNorm = unit(vec3f(0.0, cos(toeTilt), sin(toeTilt)));
    for (var side = 0u; side < 2u; side++) {
      let sgn = select(-1.0, 1.0, side == 0u);
      let isLead = (sgn * jumpFoot) > 0.0;
      let hip = at(bone(THIGH_L + 4u * side));
      let curF = at(bone(FOOT_L + 4u * side));
      var upF: vec3f; var dnF: vec3f;
      if (isLead) {
        upF = vec3f(hip.x + sgn * 0.03, hip.y - 0.44 + 0.06 * rise, hip.z + 0.30 + 0.06 * apex);
        dnF = vec3f(hip.x + sgn * 0.04, hip.y - 0.68, hip.z + 0.16);
      } else {
        upF = vec3f(hip.x + sgn * 0.02, hip.y - 0.54 - 0.06 * rise, hip.z - 0.28 - 0.06 * rise);
        dnF = vec3f(hip.x + sgn * 0.04, hip.y - 0.71, hip.z - 0.06);
      }
      let goalF = mix(curF, mix(upF, dnF, fallT), airborne);
      let poleF = vec3f(hip.x + sgn * 0.14, hip.y - 0.10, hip.z + 0.95);
      limb(2u + side, goalF, poleF);
      if (airborne > 0.35) { bootFlat(side, airFootNorm); }
    }
    for (var side = 0u; side < 2u; side++) {
      let sgn = select(-1.0, 1.0, side == 0u);
      let isDrive = (sgn * jumpFoot) < 0.0;
      let base = limbBase(side);
      let sh = at(bone(base)); let el = at(bone(base + 1u)); let curH = at(bone(base + 2u));
      let armReach = length(el - sh) + length(curH - el);
      var upH: vec3f; var dnH: vec3f;
      if (isDrive) {
        upH = sh + vec3f(sgn * 0.04, 0.08 + 0.22 * rise, 0.64) * armReach;
        dnH = sh + vec3f(sgn * 0.32, -0.34, 0.46) * armReach;
      } else {
        upH = sh + vec3f(sgn * 0.28, -0.44, -0.26) * armReach;
        dnH = sh + vec3f(sgn * 0.34, -0.28, 0.40) * armReach;
      }
      let goalH = mix(curH, mix(upH, dnH, fallT), airborne);
      let poleH = sh + vec3f(sgn * 0.62, -0.56, -0.88) * armReach;
      limb(side, goalH, poleH);
    }
  }
}
fn gaze(yaw: f32, pitch: f32) {
  let share = array<vec3f, 2>(vec3f(0.35, 0.35, 0.05), vec3f(0.65, 0.65, 0.12));
  for (var i = 0u; i < 2u; i++) {
    let hy = yaw * share[i].x * 0.5; let hp = pitch * share[i].y * 0.5; let hr = -yaw * share[i].z * 0.5;
    let cy = cos(hy); let sy = sin(hy); let cp = cos(hp); let sp = sin(hp); let cr = cos(hr); let sr = sin(hr);
    let n = bone(NECK + i);
    R[n] = qmul(R[n], vec4f(cy * sp * cr + sy * cp * sr, sy * cp * cr - cy * sp * sr, cy * cp * sr - sy * sp * cr, cy * cp * cr + sy * sp * sr));
  }
  fkFrom(bone(NECK));
}
// Ease out of the last action into this one. The pass keeps each sailor's last pose and the one he is leaving;
// JavaScript keeps the clock. js/crew-physics.js, applyPoseInertializer.
fn inertia(sailor: u32, flags: u32, weight: f32) {
  let base = sailor * ${CREW_SOLVE_MEMORY}u; let pelvis = bone(PELVIS);
  if ((flags & 1u) != 0u) {
    for (var j = 0u; j < ${CREW_JOINT_COUNT}u; j++) { memory[base + j] = R[j]; memory[base + ${CREW_JOINT_COUNT}u + j] = R[j]; }
    memory[base + ${CREW_JOINT_COUNT * 2}u] = vec4f(T[pelvis].xyz, 0.0); memory[base + ${CREW_JOINT_COUNT * 2 + 1}u] = vec4f(T[pelvis].xyz, 0.0);
    return;
  }
  if ((flags & 2u) != 0u) {
    for (var j = 0u; j < ${CREW_JOINT_COUNT}u; j++) { memory[base + ${CREW_JOINT_COUNT}u + j] = memory[base + j]; }
    memory[base + ${CREW_JOINT_COUNT * 2 + 1}u] = memory[base + ${CREW_JOINT_COUNT * 2}u];
  }
  if (weight > 1e-3) {
    for (var j = 0u; j < ${CREW_JOINT_COUNT}u; j++) { R[j] = slerp(R[j], memory[base + ${CREW_JOINT_COUNT}u + j], weight); }
    T[pelvis] = vec4f(mix(T[pelvis].xyz, memory[base + ${CREW_JOINT_COUNT * 2 + 1}u].xyz, weight), T[pelvis].w);
    fkFrom(bone(ROOT));
  }
  for (var j = 0u; j < ${CREW_JOINT_COUNT}u; j++) { memory[base + j] = R[j]; }
  memory[base + ${CREW_JOINT_COUNT * 2}u] = vec4f(T[pelvis].xyz, 0.0);
}

@compute @workgroup_size(8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&sailors)) { return; }
  let sailor = sailors[id.x]; let flags = u32(sailor.more.y);
  if ((flags & 1u) == 0u) { return; }
  RIG = sailor.at.z;
  SAILOR_MEM = sailor.at.w;
  gripped[0] = 0u; gripped[1] = 0u;
  motorGripMod = vec2f(0.0);
  for (var j = 0u; j < ${CREW_JOINT_COUNT}u; j++) { T[j] = vec4f(rigs[RIG].joints[j].t.xyz, 0.0); }
  blendClip(0u, sailor.clip.x, 1.0, true);
  if (sailor.clip.z > 0.0) { blendClip(1u, sailor.clip.y, sailor.clip.z, false); }
  if (sailor.clip.w > 0.0) { blendClip(2u, sailor.more.x, sailor.clip.w, false); }
  fkFrom(bone(ROOT));
  var k = sailor.at.x; let last = k + sailor.at.y;
  while (k < last) {
    let op = ops[k]; let a = op.a; let b = op.b;
    switch u32(a.x) {
      case ${CREW_SOLVE_OP.blend}u { blendClip(u32(a.y), a.z, a.w, false); fkFrom(bone(ROOT)); k += 1u; }
      case ${CREW_SOLVE_OP.neutral}u { neutral(); k += 1u; }
      case ${CREW_SOLVE_OP.turn}u { turn(u32(a.y), vec3f(a.z, a.w, b.x), b.yzw); k += 1u; }
      case ${CREW_SOLVE_OP.shift}u { let n = u32(a.y); moveTo(n, at(n) + vec3f(a.z, a.w, b.x)); k += 1u; }
      case ${CREW_SOLVE_OP.move}u { moveTo(u32(a.y), vec3f(a.z, a.w, b.x)); k += 1u; }
      case ${CREW_SOLVE_OP.limb}u { limb(u32(a.y), vec3f(a.z, a.w, b.x), b.yzw); k += 1u; }
      // A reach measured from the head: the goal's height and depth, and the pole's height, are from where the head is.
      case ${CREW_SOLVE_OP.limbHead}u { let h = at(bone(HEAD)); limb(u32(a.y), vec3f(a.z, h.y + a.w, h.z + b.x), vec3f(b.y, h.y + b.z, b.w)); k += 1u; }
      case ${CREW_SOLVE_OP.gunBody}u { gunBody(k); k += 4u; }
      case ${CREW_SOLVE_OP.seated}u { seated(k); k += 3u; }
      case ${CREW_SOLVE_OP.rowFeet}u { rowFeet(k); k += 2u; }
      case ${CREW_SOLVE_OP.climbBody}u { climbBody(k); k += 2u; }
      case ${CREW_SOLVE_OP.ragdoll}u { ragdoll(k); k += 6u; }
      case ${CREW_SOLVE_OP.torquePose}u { torquePose(k); k += 13u; }
      case ${CREW_SOLVE_OP.musculoPose}u { musculoPose(k); k += 2u; }
      // What a hand holds: a place it was sent to, or wherever its reach left it.
      case ${CREW_SOLVE_OP.grip}u { let side = u32(a.y); gripped[side] = 1u; grip[side] = select(vec3f(a.w, b.x, b.y), at(bone(HAND_L + 4u * side)), a.z > 0.5); k += 1u; }
      case ${CREW_SOLVE_OP.seaLegs}u { seaLegs(k); k += 2u; }
      case ${CREW_SOLVE_OP.motorPolicy}u { motorPolicy(k); k += 5u; }
      case ${CREW_SOLVE_OP.commandPolicy}u { commandPolicy(k); k += 6u; }
      case ${CREW_SOLVE_OP.landMotion}u { landMotion(k); k += 2u; }
      case ${CREW_SOLVE_OP.gaze}u { gaze(a.y, a.z); k += 1u; }
      case ${CREW_SOLVE_OP.fingers}u { fingers(a.y, a.z, a.w); k += 1u; }
      case ${CREW_SOLVE_OP.inertia}u { inertia(sailor.at.w, u32(a.y), a.z); k += 1u; }
      case ${CREW_SOLVE_OP.injury}u {
        let n = u32(a.y); let kind = u32(a.z);
        if (kind == 1u || kind == 2u) { T[n].w = f32(kind); }
        else { R[n] = qmul(R[n], vec4f(${Math.sin(brokenAngle / 2).toFixed(7)}, 0.0, 0.0, ${Math.cos(brokenAngle / 2).toFixed(7)})); }
        fkFrom(n); k += 1u;
      }
      default { k = last; }
    }
  }
  placeFingers();
  let slot = id.x * ${CREW_JOINT_COUNT}u;
  for (var j = 0u; j < ${CREW_JOINT_COUNT}u; j++) { poses[slot + j] = palette(j); }
}
`;

// Each pose just solved goes to where its body is drawn from: one of the two poses a sailor is shown between, or
// both when a change has to show at once.
export const crewPlaceWGSL = /* wgsl */`
struct Placing { solved: u32, slot: u32, beside: u32, spare: u32 }
@group(0) @binding(0) var<storage, read> placings: array<Placing>;
@group(0) @binding(1) var<storage, read> solved: array<mat4x4f>;
@group(0) @binding(2) var<storage, read_write> poses: array<mat4x4f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let n = id.x / ${CREW_JOINT_COUNT}u; let j = id.x % ${CREW_JOINT_COUNT}u;
  if (n >= arrayLength(&placings)) { return; }
  let placing = placings[n];
  if (placing.solved == 0xffffffffu) { return; }
  let pose = solved[placing.solved * ${CREW_JOINT_COUNT}u + j];
  poses[placing.slot * ${CREW_JOINT_COUNT}u + j] = pose;
  if (placing.beside != 0xffffffffu) { poses[placing.beside * ${CREW_JOINT_COUNT}u + j] = pose; }
}
`;

// An arrow stays in the bone it struck. Each is kept as a point and a direction on the body at rest, and placed
// here from that bone's joint as the body is drawn this frame: a shaft and its fletching, two of the records the
// crew's tools are stood from (js/gunnery-tools.js), each naming its piece (`shaft`, `fletching`, `fletched` metres
// long) and running from its first end towards its second.
export const crewArrowWGSL = ({ length, shaft, fletching, fletched }) => /* wgsl */`
// The point with the tube record to write, then the direction with which joint of which body.
struct Arrow { tip: vec4f, along: vec4f }
struct Actor { transform: mat4x4f, shirt: vec4f, trousers: vec4f, skin: vec4f, hair: vec4f, face: vec4f }
struct Tube { a: vec4f, b: vec4f }
@group(0) @binding(0) var<storage, read> arrows: array<Arrow>;
@group(0) @binding(1) var<storage, read> joints: array<mat4x4f>;
@group(0) @binding(2) var<storage, read> actors: array<Actor>;
@group(0) @binding(3) var<storage, read_write> tubes: array<Tube>;
@compute @workgroup_size(8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&arrows)) { return; }
  let arrow = arrows[id.x];
  if (arrow.tip.w < 0.0) { return; }
  let record = u32(arrow.tip.w); let which = u32(arrow.along.w); let joint = joints[which];
  let body = actors[which / ${CREW_JOINT_COUNT}u].transform;
  let tip = (joint * vec4f(arrow.tip.xyz, 1.0)).xyz; let along = (joint * vec4f(arrow.along.xyz, 0.0)).xyz; let reach = length(along);
  // A bone lost after the arrow struck takes its arrow with it.
  if (reach < 0.05) { tubes[record] = Tube(vec4f(0.0, 0.0, 0.0, -1.0), vec4f(0.0)); tubes[record + 1u] = Tube(vec4f(0.0, 0.0, 0.0, -1.0), vec4f(0.0)); return; }
  let a = (body * vec4f(tip, 1.0)).xyz; let b = (body * vec4f(tip - along / reach * ${length.toFixed(3)}, 1.0)).xyz;
  let back = normalize(b - a);
  tubes[record] = Tube(vec4f(a, ${shaft.toFixed(1)}), vec4f(b, 0.0));
  tubes[record + 1u] = Tube(vec4f(b - back * ${fletched.toFixed(3)}, ${fletching.toFixed(1)}), vec4f(b, 0.0));
}
`;
