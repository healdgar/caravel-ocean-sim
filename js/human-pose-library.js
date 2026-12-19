// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The human pose library (scripts/build-human-pose-library.mjs: joint angles, pelvis quaternion and position per
// captured pose) packed as the records the gym's pose task reads, with velocities worked out between poses.

/** Stride of a packed record for a body of NJ joints. */
export const humanPoseStride = (NJ) => 2 * NJ + 13;

/**
 * meta: the library's JSON; raw: Float32Array of its .bin; subjects: optional list of capture subjects. Returns { data: Float32Array of meta.poses.length records,
 * heights: pelvis heights of the poses that can start an episode, ascending }. Record slot 2NJ+12 of row k is the index
 * of the k-th lowest such pose, so drawing k below a count picks a start pose under a height ceiling.
 */
export function packHumanPoseLibrary(meta, raw, NJ, { subjects = null } = {}) {
  // GPU record per pose: joint angles, pelvis quaternion, joint rates, pelvis velocity (angular then linear, in the
  // pelvis frame), pelvis height, poses left in its clip. Rates are differences to the clip's next pose (0.2 s on).
  const n = meta.poses.length, ST = 2 * NJ + 13, RS = meta.stride, dt = (meta.every ?? 24) / 120;
  const poses = new Float32Array(n * ST);
  for (let i = n - 1; i >= 0; i--) {
    const o = i * ST, a = i * RS, next = i + 1 < n && meta.poses[i + 1].trial === meta.poses[i].trial;
    poses.set(raw.subarray(a, a + NJ + 4), o);
    poses[o + 2 * NJ + 10] = raw[a + NJ + 5];
    poses[o + 2 * NJ + 11] = next ? Math.min(10, poses[(i + 1) * ST + 2 * NJ + 11] + 1) : 0;
    if (!next) continue;   // a clip's last pose is only ever a goal
    const b = a + RS;
    for (let j = 0; j < NJ; j++) poses[o + NJ + 4 + j] = (raw[b + j] - raw[a + j]) / dt;
    const q0 = raw.subarray(a + NJ, a + NJ + 4), q1 = raw.subarray(b + NJ, b + NJ + 4);
    // Pelvis-frame angular velocity: conj(q0) * q1 as a rotation vector over dt.
    let dx = q0[3] * q1[0] - q0[0] * q1[3] - q0[1] * q1[2] + q0[2] * q1[1], dy = q0[3] * q1[1] + q0[0] * q1[2] - q0[1] * q1[3] - q0[2] * q1[0];
    let dz = q0[3] * q1[2] - q0[0] * q1[1] + q0[1] * q1[0] - q0[2] * q1[3], dw = q0[3] * q1[3] + q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2];
    if (dw < 0) { dx = -dx; dy = -dy; dz = -dz; dw = -dw; }
    const sn = Math.hypot(dx, dy, dz), ang = 2 * Math.atan2(sn, dw), k = sn > 1e-9 ? ang / sn / dt : 0;
    poses[o + 2 * NJ + 4] = dx * k; poses[o + 2 * NJ + 5] = dy * k; poses[o + 2 * NJ + 6] = dz * k;
    // Pelvis-frame linear velocity: R0^T (p1 - p0) / dt.
    const vx = (raw[b + NJ + 4] - raw[a + NJ + 4]) / dt, vy = (raw[b + NJ + 5] - raw[a + NJ + 5]) / dt, vz = (raw[b + NJ + 6] - raw[a + NJ + 6]) / dt;
    const [X, Y, Z, W] = q0;
    const R = [1 - 2 * (Y * Y + Z * Z), 2 * (X * Y - W * Z), 2 * (X * Z + W * Y), 2 * (X * Y + W * Z), 1 - 2 * (X * X + Z * Z), 2 * (Y * Z - W * X), 2 * (X * Z - W * Y), 2 * (Y * Z + W * X), 1 - 2 * (X * X + Y * Y)];
    poses[o + 2 * NJ + 7] = R[0] * vx + R[3] * vy + R[6] * vz; poses[o + 2 * NJ + 8] = R[1] * vx + R[4] * vy + R[7] * vz; poses[o + 2 * NJ + 9] = R[2] * vx + R[5] * vy + R[8] * vz;
  }
  const starts = [];
  // `subjects`: capture subjects whose clips episodes may start in (all when null); goals stay within the clip.
  for (let i = 0; i < n; i++) if (poses[i * ST + 2 * NJ + 11] >= 1 && (!subjects || subjects.includes(meta.poses[i].subject))) starts.push(i);
  starts.sort((a, b) => poses[a * ST + 2 * NJ + 10] - poses[b * ST + 2 * NJ + 10]);
  starts.forEach((i, k) => { poses[k * ST + 2 * NJ + 12] = i; });
  return { data: poses, heights: Float32Array.from(starts, (i) => poses[i * ST + 2 * NJ + 10]) };
}
