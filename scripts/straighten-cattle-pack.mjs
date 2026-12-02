#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Canonically straightens the Tripo H3.1 cattle rest mesh (species 1) in assets/wildlife/livestock-1550.bin
// so its neck and rigid skull face dead-straight (+Z, 0 deg yaw) instead of permanently looking ~35 deg left,
// and assigns uniform rigid-skull skinning weights (part = 1.98) across skull/horns/ears/muzzle so grazing
// and natural head motion deform smoothly across the neck with zero skull shear.
//
// Idempotent: measures horn-axis yaw first and exits cleanly if cattle is already straight (|yaw| < 2 deg).
// After running, rebake the GPU continuum with: node scripts/prepare-animal-continuum.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACK_PATH = path.join(ROOT, 'assets/wildlife/livestock-1550.bin');

const smoothstep = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function readRawPack(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const magic = dv.getUint32(0, true);
  if (magic !== 0x4b54534c) throw new Error('Invalid LSTK header');
  const version = dv.getUint32(4, true);
  if (version < 2) throw new Error(`Expected LSTK v2 pack, got v${version}`);
  const speciesCount = dv.getUint32(8, true);
  let off = 16;
  const species = [];
  for (let s = 0; s < speciesCount; s++) {
    const startOff = off;
    const neckPivot = [dv.getFloat32(off, true), dv.getFloat32(off + 4, true), dv.getFloat32(off + 8, true)];
    const legY = dv.getFloat32(off + 12, true);
    const frontZ = dv.getFloat32(off + 16, true);
    const backZ = dv.getFloat32(off + 20, true);
    const height = dv.getFloat32(off + 24, true);
    const padF = dv.getFloat32(off + 28, true);
    const vc = dv.getUint32(off + 32, true);
    const ic = dv.getUint32(off + 36, true);
    const padU = dv.getUint32(off + 40, true);
    const idxFlags = dv.getUint32(off + 44, true);
    off += 48;
    const vBytes = vc * 20;
    const vertOff = off;
    off += vBytes;
    const useU32 = (idxFlags & 1) !== 0;
    const iBytes = useU32 ? ic * 4 : ic * 2 + ((ic * 2) % 4);
    const idxOff = off;
    off += iBytes;
    species.push({
      index: s, startOff, endOff: off,
      neckPivot, legY, frontZ, backZ, height, padF,
      vc, ic, padU, idxFlags, useU32, vertOff, idxOff,
      rawSlice: buf.subarray(startOff, off),
    });
  }
  return { version, speciesCount, species };
}

function measureHornYaw(dv, sp) {
  let leftTip = null, rightTip = null;
  const torsoXs = [];
  for (let i = 0; i < sp.vc; i++) {
    const vo = sp.vertOff + i * 20;
    const x = dv.getInt16(vo, true) * 0.001;
    const y = dv.getInt16(vo + 2, true) * 0.001;
    const z = dv.getInt16(vo + 4, true) * 0.001;
    if (z >= -0.35 && z <= 0.45 && y >= 0.55 && y <= 1.35) {
      torsoXs.push(x);
    }
    if (y > 1.46) {
      if (x > 0.15) {
        if (!leftTip || y > leftTip.y) leftTip = { i, x, y, z };
      } else if (!rightTip || y > rightTip.y) {
        rightTip = { i, x, y, z };
      }
    }
  }
  if (!leftTip || !rightTip) {
    // When already straightened, horn tips are symmetric across x ≈ 0: split at x >= 0 vs x < 0.
    leftTip = null; rightTip = null;
    for (let i = 0; i < sp.vc; i++) {
      const vo = sp.vertOff + i * 20;
      const x = dv.getInt16(vo, true) * 0.001;
      const y = dv.getInt16(vo + 2, true) * 0.001;
      const z = dv.getInt16(vo + 4, true) * 0.001;
      if (y > 1.46) {
        if (x >= 0) {
          if (!leftTip || y > leftTip.y) leftTip = { i, x, y, z };
        } else if (!rightTip || y > rightTip.y) {
          rightTip = { i, x, y, z };
        }
      }
    }
  }
  const dx = leftTip.x - rightTip.x;
  const dz = leftTip.z - rightTip.z;
  const yawRad = Math.atan2(-dz, dx);
  torsoXs.sort((a, b) => a - b);
  const torsoMidX = torsoXs.length
    ? 0.5 * (torsoXs[Math.floor(torsoXs.length * 0.1)] + torsoXs[Math.floor(torsoXs.length * 0.9)])
    : 0;
  return { leftTip, rightTip, yawRad, yawDeg: (yawRad * 180) / Math.PI, torsoMidX };
}

function main() {
  const buf = fs.readFileSync(PACK_PATH);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const pack = readRawPack(buf);
  const cattle = pack.species[1];
  const meas = measureHornYaw(dv, cattle);
  console.log(`Cattle current horn yaw: ${meas.yawDeg.toFixed(2)} deg (L=${JSON.stringify(meas.leftTip)}, R=${JSON.stringify(meas.rightTip)}, torsoMidX=${meas.torsoMidX.toFixed(4)})`);
  if (Math.abs(meas.yawDeg) < 2.0) {
    console.log('Cattle rest neck is already straight; nothing to do.');
    return;
  }

  const yawRad = meas.yawRad;
  const fwdX = Math.sin(yawRad), fwdZ = Math.cos(yawRad);
  const hornMidX = 0.5 * (meas.leftTip.x + meas.rightTip.x);
  const hornMidZ = 0.5 * (meas.leftTip.z + meas.rightTip.z);
  const px = meas.torsoMidX;
  const pz = hornMidZ - (hornMidX - px) / Math.tan(yawRad);
  console.log(`Unbending cattle neck by -${meas.yawDeg.toFixed(2)} deg around pivot (${px.toFixed(4)}, ${pz.toFixed(4)})`);

  const V = cattle.vc;
  const ic = cattle.ic;
  const indices = new Uint32Array(ic);
  for (let k = 0; k < ic; k++) {
    indices[k] = cattle.useU32
      ? dv.getUint32(cattle.idxOff + k * 4, true)
      : dv.getUint16(cattle.idxOff + k * 2, true);
  }

  const origP = new Float32Array(V * 3);
  const origN = new Float32Array(V * 3);
  const origPart = new Float32Array(V);
  const newP = new Float32Array(V * 3);
  const rotN = new Float32Array(V * 3);
  const bendW = new Float32Array(V);

  for (let i = 0; i < V; i++) {
    const vo = cattle.vertOff + i * 20;
    const x = dv.getInt16(vo, true) * 0.001;
    const y = dv.getInt16(vo + 2, true) * 0.001;
    const z = dv.getInt16(vo + 4, true) * 0.001;
    const nx = dv.getInt16(vo + 6, true) / 16384;
    const ny = dv.getInt16(vo + 8, true) / 16384;
    const nz = dv.getInt16(vo + 10, true) / 16384;
    const nl = Math.hypot(nx, ny, nz) || 1;
    origP[i * 3] = x; origP[i * 3 + 1] = y; origP[i * 3 + 2] = z;
    origN[i * 3] = nx / nl; origN[i * 3 + 1] = ny / nl; origN[i * 3 + 2] = nz / nl;
    origPart[i] = dv.getInt16(vo + 12, true) * 0.001;

    // Dual-plane neck un-bend: zero behind torso plane z = 0.45, 1.0 ahead of skull base hFwd = 0.22,
    // faded smoothly above foreleg/brisket y = [0.48, 0.62].
    const dx = x - px, dz = z - pz;
    const d0 = z - 0.45;
    const d1 = 0.22 - (dx * fwdX + dz * fwdZ);
    const f = d0 <= 0 ? 0 : (d1 <= 0 ? 1 : d0 / (d0 + d1));
    const w = (0.5 * f + 0.5 * f * f * (3 - 2 * f)) * smoothstep(0.48, 0.62, y);
    bendW[i] = w;
    const ang = -yawRad * w;
    const c = Math.cos(ang), s = Math.sin(ang);
    newP[i * 3] = px + dx * c + dz * s;
    newP[i * 3 + 1] = y;
    newP[i * 3 + 2] = pz - dx * s + dz * c;
    rotN[i * 3] = (nx / nl) * c + (nz / nl) * s;
    rotN[i * 3 + 1] = ny / nl;
    rotN[i * 3 + 2] = -(nx / nl) * s + (nz / nl) * c;
  }

  // Recompute smooth area-weighted normals grouped by quantized rest position (preserving UV seams),
  // then blend smoothly with rigidly rotated original normals inside the neck curve (0 < w < 1).
  const posKey = (i) => `${Math.round(origP[i * 3] * 1000)},${Math.round(origP[i * 3 + 1] * 1000)},${Math.round(origP[i * 3 + 2] * 1000)}`;
  const accN = new Map();
  let inverted = 0, degenerate = 0;
  for (let t = 0; t < ic; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    const ax = newP[a * 3], ay = newP[a * 3 + 1], az = newP[a * 3 + 2];
    const bx = newP[b * 3], by = newP[b * 3 + 1], bz = newP[b * 3 + 2];
    const cx = newP[c * 3], cy = newP[c * 3 + 1], cz = newP[c * 3 + 2];
    const fnx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const fny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const fnz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const area2 = Math.hypot(fnx, fny, fnz);
    if (area2 < 1e-8) { degenerate++; continue; }
    // Verify triangle orientation did not flip relative to its own rotated original face normal.
    const ax0 = origP[a * 3], ay0 = origP[a * 3 + 1], az0 = origP[a * 3 + 2];
    const bx0 = origP[b * 3], by0 = origP[b * 3 + 1], bz0 = origP[b * 3 + 2];
    const cx0 = origP[c * 3], cy0 = origP[c * 3 + 1], cz0 = origP[c * 3 + 2];
    const fnx0 = (by0 - ay0) * (cz0 - az0) - (bz0 - az0) * (cy0 - ay0);
    const fny0 = (bz0 - az0) * (cx0 - ax0) - (bx0 - ax0) * (cz0 - az0);
    const fnz0 = (bx0 - ax0) * (cy0 - ay0) - (by0 - ay0) * (cx0 - ax0);
    const wAvg = (bendW[a] + bendW[b] + bendW[c]) / 3;
    const angT = -yawRad * wAvg, caT = Math.cos(angT), saT = Math.sin(angT);
    const rnx = fnx0 * caT + fnz0 * saT, rny = fny0, rnz = -fnx0 * saT + fnz0 * caT;
    if (fnx * rnx + fny * rny + fnz * rnz <= 0) inverted++;
    for (const vi of [a, b, c]) {
      const k = posKey(vi);
      let s = accN.get(k);
      if (!s) { s = [0, 0, 0]; accN.set(k, s); }
      s[0] += fnx; s[1] += fny; s[2] += fnz;
    }
  }
  if (inverted > 0 || degenerate > 0) {
    throw new Error(`Refusing to write cattle pack: inverted=${inverted}, degenerate=${degenerate}`);
  }

  // Write updated cattle vertices into a copy of the binary pack (leaving sheep/swine/horse byte-identical).
  const out = Buffer.from(buf);
  const outDV = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const neckZ = cattle.neckPivot[2];
  const baseYNeck = 0.56;
  const skullZ = 0.72;

  for (let i = 0; i < V; i++) {
    const vo = cattle.vertOff + i * 20;
    const x = newP[i * 3], y = newP[i * 3 + 1], z = newP[i * 3 + 2];
    const w = bendW[i];
    let nx = rotN[i * 3], ny = rotN[i * 3 + 1], nz = rotN[i * 3 + 2];
    if (w > 1e-4 && w < 0.9999) {
      const sn = accN.get(posKey(i));
      if (sn) {
        const sl = Math.hypot(sn[0], sn[1], sn[2]) || 1;
        const mixT = Math.sin(w * Math.PI);
        nx = nx * (1 - mixT) + (sn[0] / sl) * mixT;
        ny = ny * (1 - mixT) + (sn[1] / sl) * mixT;
        nz = nz * (1 - mixT) + (sn[2] / sl) * mixT;
      }
    }
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;

    // Preserve legs (2..5) and tail (6) verbatim; reassign clean smooth neck -> rigid skull (1.98) skin weights.
    let part = origPart[i];
    if (part < 1.999) {
      if (z > neckZ && y > baseYNeck) {
        const neckFrac = Math.max(0, Math.min(1, (z - neckZ) / Math.max(0.10, skullZ - neckZ)));
        const yFade = smoothstep(baseYNeck, baseYNeck + 0.12, y);
        const skullWeight = Math.max(0.02, Math.min(0.98, neckFrac * yFade));
        part = skullWeight > 0.021 ? 1.0 + skullWeight : 0.0;
      } else {
        part = 0.0;
      }
    }

    outDV.setInt16(vo, Math.max(-32767, Math.min(32767, Math.round(x * 1000))), true);
    outDV.setInt16(vo + 2, Math.max(-32767, Math.min(32767, Math.round(y * 1000))), true);
    outDV.setInt16(vo + 4, Math.max(-32767, Math.min(32767, Math.round(z * 1000))), true);
    outDV.setInt16(vo + 6, Math.max(-16384, Math.min(16384, Math.round(nx * 16384))), true);
    outDV.setInt16(vo + 8, Math.max(-16384, Math.min(16384, Math.round(ny * 16384))), true);
    outDV.setInt16(vo + 10, Math.max(-16384, Math.min(16384, Math.round(nz * 16384))), true);
    outDV.setInt16(vo + 12, Math.max(-32767, Math.min(32767, Math.round(part * 1000))), true);
  }

  const after = measureHornYaw(outDV, cattle);
  console.log(`Cattle straightened horn yaw: ${after.yawDeg.toFixed(2)} deg (L=${JSON.stringify(after.leftTip)}, R=${JSON.stringify(after.rightTip)})`);
  if (Math.abs(after.yawDeg) > 1.5) {
    throw new Error(`Post-straightening yaw still ${after.yawDeg.toFixed(2)} deg`);
  }
  fs.writeFileSync(PACK_PATH, out);
  console.log(`Updated ${PACK_PATH} (${(out.byteLength / 1024).toFixed(1)} KB, 0 inverted, 0 degenerate)`);
}

main();
