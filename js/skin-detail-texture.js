// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Seamless tileable RGBA8 mipmapped dermal micro-pore & Langer skin-crease normal/cavity/roughness texture
// generated deterministically once per GPUDevice (zero disk bloat, hardware anisotropic mip-filtering at all distances).
//   R, G: tangent-space micro-normal (nx * 0.5 + 0.5, ny * 0.5 + 0.5)
//   B:    pore & dermatoglyphic sulcus cavity AO [0..1] (attenuates diffuse & specular inside deep pore pits)
//   A:    micro-roughness / sebum sheen variation [0..1]

function skinDetailHash2(ix, iy, period, salt) {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(salt, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function periodicValueNoise(u, v, period, salt) {
  const gx = u * period, gy = v * period;
  const ix = Math.floor(gx), iy = Math.floor(gy);
  const fx = gx - ix, fy = gy - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const n00 = skinDetailHash2(ix, iy, period, salt);
  const n10 = skinDetailHash2(ix + 1, iy, period, salt);
  const n01 = skinDetailHash2(ix, iy + 1, period, salt);
  const n11 = skinDetailHash2(ix + 1, iy + 1, period, salt);
  return (n00 * (1 - sx) + n10 * sx) * (1 - sy) + (n01 * (1 - sx) + n11 * sx) * sy;
}

// Evaluates periodic Voronoi cell distance & pore-depth/rim profile on [0, 1)^2.
function periodicVoronoiPores(u, v, cells, salt) {
  const gx = u * cells, gy = v * cells;
  const ix = Math.floor(gx), iy = Math.floor(gy);
  const fx = gx - ix, fy = gy - iy;
  let d1 = 9, d2 = 9, hBest = 0.5;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx, cy = iy + dy;
      const jx = 0.14 + 0.72 * skinDetailHash2(cx, cy, cells, salt);
      const jy = 0.14 + 0.72 * skinDetailHash2(cx, cy, cells, salt + 17);
      const rx = dx + jx - fx;
      const ry = dy + jy - fy;
      const d = Math.hypot(rx, ry);
      if (d < d1) {
        d2 = d1;
        d1 = d;
        hBest = skinDetailHash2(cx, cy, cells, salt + 31);
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  return { d1, d2, edge: d2 - d1, hBest };
}

export function buildSkinDetailTextureData(size = 256) {
  const height = new Float32Array(size * size);
  const cavity = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  const TAU = Math.PI * 2;
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      // Gentle periodic warp so dermatoglyphic skin lines curve organically instead of forming rigid grids
      const wX = (periodicValueNoise(u, v, 8, 101) - 0.5) * 0.032 + (periodicValueNoise(u, v, 16, 131) - 0.5) * 0.014;
      const wY = (periodicValueNoise(u, v, 8, 157) - 0.5) * 0.032 + (periodicValueNoise(u, v, 16, 193) - 0.5) * 0.014;
      const uw = ((u + wX) % 1 + 1) % 1;
      const vw = ((v + wY) % 1 + 1) % 1;

      // 1. Primary sebaceous dermal pores (22x22 cells -> ~0.35 mm physical pitch on face)
      const p1 = periodicVoronoiPores(uw, vw, 22, 11);
      // Organic pore aperture: deep concave pit at cell center + subtle raised follicular shoulder ring
      const poreSize1 = 0.16 + 0.16 * p1.hBest;
      const pit1 = Math.exp(-((p1.d1 / poreSize1) ** 2));
      const rim1 = Math.exp(-(((p1.d1 - poreSize1 * 1.35) / (poreSize1 * 0.65)) ** 2)) * 0.24;
      // Voronoi cell boundaries naturally form the crisscrossing dermal micro-sulci connecting pores!
      const sulcus1 = Math.exp(-((p1.edge / 0.095) ** 2)) * 0.34;

      // 2. Secondary fine epidermal pores & micro-polygons (44x44 cells -> ~0.18 mm physical pitch)
      const p2 = periodicVoronoiPores(uw, vw, 44, 53);
      const poreSize2 = 0.18 + 0.14 * p2.hBest;
      const pit2 = Math.exp(-((p2.d1 / poreSize2) ** 2)) * 0.52;
      const sulcus2 = Math.exp(-((p2.edge / 0.11) ** 2)) * 0.24;

      // 3. Fine crisscrossing Langer skin-tension micro-lines (periodic integer frequencies)
      const langA = 0.5 - 0.5 * Math.cos(TAU * (uw * 14 + vw * 10));
      const langB = 0.5 - 0.5 * Math.cos(TAU * (uw * 12 - vw * 15));
      const crease = (Math.pow(langA, 4) * 0.16 + Math.pow(langB, 4) * 0.13);

      // 4. Broad organic dermal undulation
      const undul = (periodicValueNoise(u, v, 12, 241) - 0.5) * 0.28 + (periodicValueNoise(u, v, 24, 277) - 0.5) * 0.14;

      const hVal = undul + rim1 - pit1 * 0.92 - pit2 * 0.50 - sulcus1 - sulcus2 - crease;
      const idx = y * size + x;
      height[idx] = hVal;
      cavity[idx] = Math.max(0.32, Math.min(1.0, 1.0 - pit1 * 0.52 - pit2 * 0.22 - sulcus1 * 0.35 - crease * 0.25));
      rough[idx] = Math.max(0.0, Math.min(1.0, 0.48 + (periodicValueNoise(u, v, 16, 311) - 0.5) * 0.46 + pit1 * 0.32 - rim1 * 0.40));
    }
  }

  // Build mip 0 RGBA8 from exact periodic central differences of `height`
  const mip0 = new Uint8Array(size * size * 4);
  const strength = 2.65;
  for (let y = 0; y < size; y++) {
    const ym = ((y - 1 + size) % size) * size;
    const y0 = y * size;
    const yp = ((y + 1) % size) * size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const dhdx = (height[y0 + xp] - height[y0 + xm]) * 0.5 * strength;
      const dhdy = (height[yp + x] - height[ym + x]) * 0.5 * strength;
      const invL = 1 / Math.hypot(dhdx, dhdy, 1);
      const nx = -dhdx * invL;
      const ny = -dhdy * invL;
      const o = (y0 + x) * 4;
      mip0[o] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      mip0[o + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      mip0[o + 2] = Math.max(0, Math.min(255, Math.round(cavity[y0 + x] * 255)));
      mip0[o + 3] = Math.max(0, Math.min(255, Math.round(rough[y0 + x] * 255)));
    }
  }

  // Generate full mip pyramid with Toksvig normal-variance roughness preservation so distant skin retains true micro-surface
  // matte diffusion instead of turning glossy/plastic when fine pore normals average toward neutral!
  const mips = [{ size, data: mip0 }];
  let prev = mip0, curSize = size;
  while (curSize > 1) {
    const nextSize = curSize >> 1;
    const next = new Uint8Array(nextSize * nextSize * 4);
    for (let y = 0; y < nextSize; y++) {
      for (let x = 0; x < nextSize; x++) {
        let sx = 0, sy = 0, sz = 0, sc = 0, sr = 0;
        for (let oy = 0; oy < 2; oy++) {
          for (let ox = 0; ox < 2; ox++) {
            const p = ((y * 2 + oy) * curSize + (x * 2 + ox)) * 4;
            const nx = (prev[p] / 255) * 2 - 1;
            const ny = (prev[p + 1] / 255) * 2 - 1;
            const nz = Math.sqrt(Math.max(0.01, 1 - nx * nx - ny * ny));
            sx += nx;
            sy += ny;
            sz += nz;
            sc += prev[p + 2];
            sr += prev[p + 3];
          }
        }
        const mx = sx * 0.25, my = sy * 0.25, mz = sz * 0.25;
        const meanLen = Math.hypot(mx, my, mz);
        const invL = meanLen > 1e-4 ? 1 / meanLen : 1;
        // Toksvig variance: shortened mean normal vector encodes sub-pixel slope dispersion -> raise roughness!
        const toksvigVar = Math.max(0, Math.min(0.28, (1 - Math.min(1, meanLen)) * 2.4));
        const rBase = (sr * 0.25) / 255;
        const rOut = Math.min(1, Math.sqrt(rBase * rBase + toksvigVar));
        const o = (y * nextSize + x) * 4;
        next[o] = Math.max(0, Math.min(255, Math.round((mx * invL * 0.5 + 0.5) * 255)));
        next[o + 1] = Math.max(0, Math.min(255, Math.round((my * invL * 0.5 + 0.5) * 255)));
        next[o + 2] = Math.round(sc * 0.25);
        next[o + 3] = Math.max(0, Math.min(255, Math.round(rOut * 255)));
      }
    }
    mips.push({ size: nextSize, data: next });
    prev = next;
    curSize = nextSize;
  }
  return mips;
}

const skinDetailCache = new WeakMap();

export function getSkinDetailTexture(device) {
  let cached = skinDetailCache.get(device);
  if (cached) return cached;
  const size = 256;
  const mips = buildSkinDetailTextureData(size);
  const texture = device.createTexture({
    label: 'human dermal micro-pore detail',
    size: [size, size, 1],
    mipLevelCount: mips.length,
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  for (let level = 0; level < mips.length; level++) {
    const m = mips[level];
    device.queue.writeTexture(
      { texture, mipLevel: level },
      m.data,
      { bytesPerRow: m.size * 4, rowsPerImage: m.size },
      [m.size, m.size, 1],
    );
  }
  const sampler = device.createSampler({
    label: 'human dermal micro-pore sampler',
    addressModeU: 'repeat',
    addressModeV: 'repeat',
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    maxAnisotropy: 8,
  });
  cached = { texture, view: texture.createView(), sampler, size, mipLevelCount: mips.length };
  skinDetailCache.set(device, cached);
  return cached;
}
