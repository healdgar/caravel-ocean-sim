// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Verifies that crewSolveRig aligns every continuum rig's muscRest bind quaternions into the canonical
// musculoskeletal rest frame so female, Egyptian, and Indigenous bodies never inherit male-only A-pose
// leg/arm offsets (preventing overlapping feet, pigeon-toed ankles, or chest-crossing arms).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { readGLB, createSkinAnimator } from '../js/gltf.js';
import { CREW_JOINT_COUNT, CREW_JOINT_NAMES } from '../js/crew-skeleton.js';
import { crewSolveRig } from '../js/crew-solve.js';
import { buildHumanBody } from '../js/human-body.js';
import { calibrateHumanBody, createHumanState, resetHumanState, kinematics } from '../js/human-body-sim.js';

const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qconj = (q) => [-q[0], -q[1], -q[2], q[3]];
const mat3ToQuat = (m) => {
  const [r0, r1, r2, r3, r4, r5, r6, r7, r8] = m;
  const tr = r0 + r4 + r8;
  let x, y, z, w;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; w = 0.25 * s; x = (r7 - r5) / s; y = (r2 - r6) / s; z = (r3 - r1) / s; }
  else if (r0 > r4 && r0 > r8) { const s = Math.sqrt(1 + r0 - r4 - r8) * 2; w = (r7 - r5) / s; x = 0.25 * s; y = (r1 + r3) / s; z = (r2 + r6) / s; }
  else if (r4 > r8) { const s = Math.sqrt(1 + r4 - r0 - r8) * 2; w = (r2 - r6) / s; x = (r1 + r3) / s; y = 0.25 * s; z = (r5 + r7) / s; }
  else { const s = Math.sqrt(1 + r8 - r0 - r4) * 2; w = (r3 - r1) / s; x = (r2 + r6) / s; y = (r5 + r7) / s; z = 0.25 * s; }
  const l = Math.hypot(x, y, z, w) || 1;
  return [x / l, y / l, z / l, w / l];
};
const colMat4ToQuat = (m) => {
  const sx = Math.hypot(m[0], m[1], m[2]) || 1, sy = Math.hypot(m[4], m[5], m[6]) || 1, sz = Math.hypot(m[8], m[9], m[10]) || 1;
  return mat3ToQuat([m[0] / sx, m[4] / sy, m[8] / sz, m[1] / sx, m[5] / sy, m[9] / sz, m[2] / sx, m[6] / sy, m[10] / sz]);
};

test('every crew continuum rig maintains hip-width foot separation, +7 deg progression, and clear arm hang under musculoPose', () => {
  const bodyJson = JSON.parse(fs.readFileSync('assets/crew/human-body/body-male.json', 'utf8'));
  const model = calibrateHumanBody(buildHumanBody(bodyJson));
  const st = createHumanState(model, null, { skipMorph: true });
  resetHumanState(st, { q: model.anatomicalPose });
  kinematics(st);

  const qAnatOut = Object.create(null);
  bodyJson.segments.forEach((s, si) => {
    const b = model.segBody[si];
    const qW = mat3ToQuat(Array.from(st.R_w.subarray(b * 9, b * 9 + 9)));
    qAnatOut[s.name] = s.glbToPhys ? qmul(qW, s.glbToPhys) : qW;
  });

  const muscRestWordOffset = 68 + CREW_JOINT_COUNT * 20 + CREW_JOINT_COUNT * 16;
  const dirs = fs.readdirSync('assets/crew/continuum').sort().filter((d) => fs.existsSync(`assets/crew/continuum/${d}/body.glb`));
  assert.ok(dirs.length >= 10, `expected >= 10 continuum bodies, found ${dirs.length}`);

  for (const dir of dirs) {
    const buf = fs.readFileSync(`assets/crew/continuum/${dir}/body.glb`);
    const g = readGLB(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const a = createSkinAnimator(g);
    // Attach minimal measured foot/seat metadata expected by crewSolveRig when loading bare continuum GLB.
    a.sample(null, 0);
    const flNode = a.nodeIndex('foot_l'), frNode = a.nodeIndex('foot_r');
    a.footContacts = {
      l: { node: flNode, restWorld: Array.from(a.world[flNode]), ankleAboveSole: 0.068 },
      r: { node: frNode, restWorld: Array.from(a.world[frNode]), ankleAboveSole: 0.068 },
    };
    a.seatContact = { heelBelow: 0.4, heelBehind: 0.1 };
    const rig = crewSolveRig(a);
    const f = new Float32Array(rig.data);

    a.sample(null, 0);
    for (let slot = 0; slot < CREW_JOINT_COUNT; slot++) {
      const name = CREW_JOINT_NAMES[slot];
      const qW = qAnatOut[name];
      if (qW) {
        const off = muscRestWordOffset + slot * 4;
        const mRest = [f[off], f[off + 1], f[off + 2], f[off + 3]];
        const qDes = qmul(qW, mRest);
        const node = a.joints[slot];
        const p = a.parent[node];
        const qPar = p >= 0 ? colMat4ToQuat(a.world[p]) : [0, 0, 0, 1];
        a.pose[node].r.set(qmul(qconj(qPar), qDes));
      }
      a.update();
    }
    const pos = (name) => {
      const i = a.nodeIndex(name);
      return [a.world[i][12], a.world[i][13], a.world[i][14]];
    };
    const fl = pos('foot_l'), fr = pos('foot_r'), bl = pos('ball_l'), br = pos('ball_r');
    const hl = pos('hand_l'), hr = pos('hand_r');
    const footGap = fl[0] - fr[0];
    const ballGap = bl[0] - br[0];
    const handGap = hl[0] - hr[0];
    const footYawL = Math.atan2(bl[0] - fl[0], bl[2] - fl[2]) * (180 / Math.PI);

    assert.ok(footGap >= 0.16 && footGap <= 0.24, `${dir}: expected anatomical footGap 0.16..0.24 m, got ${footGap.toFixed(3)} m`);
    assert.ok(ballGap >= 0.19 && ballGap <= 0.27, `${dir}: expected anatomical ballGap 0.19..0.27 m, got ${ballGap.toFixed(3)} m`);
    assert.ok(Math.abs(footYawL - 7.0) <= 2.5, `${dir}: expected ~+7 deg foot progression, got ${footYawL.toFixed(1)} deg`);
    assert.ok(handGap >= 0.42 && handGap <= 0.64, `${dir}: expected clear arm-hang handGap 0.42..0.64 m, got ${handGap.toFixed(3)} m`);
  }
});
