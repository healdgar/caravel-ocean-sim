// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Pillar 5: Tiled 16x16 GPU Local Lights manager (quay/pier lamps, fort beacons, market braziers,
// street sconces, lit window pools, vessel stern/binnacle lanterns, ship fires, and broadside
// cannon muzzle flash bursts — with compute frustum/depth culling and shimmering water ribbons).
import { requestOnce } from './gpu-program-cache.js';
import {
  LOCAL_LIGHTS_MAX,
  LOCAL_LIGHT_PER_TILE,
  LOCAL_LIGHT_TILE,
  createLocalLightsApplyWGSL,
  createLocalLightsCullWGSL,
} from './wgsl/local-lights.js';

export const LOCAL_LIGHT_KIND = Object.freeze({
  LANTERN: 0,
  TORCH: 1,
  FLASH: 2,
  WINDOW: 3,
});

function llHash(seed) {
  let h = (seed | 0) * 0x9e3779b1;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Smooth twilight/night activation factor: 0 in midday (sunElev > 0.16), smoothly ramps to 1 at dusk/night.
export function localLightsDuskFactor(sunElev) {
  const s = Number.isFinite(sunElev) ? sunElev : 0.4;
  if (s >= 0.16) return 0;
  if (s <= -0.02) return 1;
  const t = (0.16 - s) / 0.18;
  return t * t * (3 - 2 * t);
}

// Deterministic static emitter layout for the active port (computed once per port load, zero per-frame CPU scan).
export function buildPortLocalLights(port, groundAt) {
  const lights = [];
  if (!port || !port.center || typeof groundAt !== 'function') return lights;

  const spacingCells = new Map();
  const cellSize = 9.0;
  const tooClose = (x, z, minD) => {
    const cx = Math.floor(x / cellSize), cz = Math.floor(z / cellSize);
    const r = Math.ceil(minD / cellSize);
    const minD2 = minD * minD;
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const list = spacingCells.get(`${cx + dx},${cz + dz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const ddx = x - list[i].x, ddz = z - list[i].z;
          if (ddx * ddx + ddz * ddz < minD2) return true;
        }
      }
    }
    return false;
  };
  const register = (x, y, z, radius, r, g, b, power, kind, phase, minDist = 0) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
    if (minDist > 0 && tooClose(x, z, minDist)) return false;
    const item = { x, y, z, radius, r, g, b, power, kind, phase: Math.max(0.01, Math.min(0.99, phase)) };
    lights.push(item);
    const key = `${Math.floor(x / cellSize)},${Math.floor(z / cellSize)}`;
    let list = spacingCells.get(key);
    if (!list) { list = []; spacingCells.set(key, list); }
    list.push(item);
    return true;
  };

  let seed = (Math.round((port.center.x ?? 0) * 17) ^ Math.round((port.center.z ?? 0) * 31)) | 0;
  const nextU = () => llHash(++seed);

  // 1. Stone quays & timber piers: tall harbor lantern posts along seaward edges (casting golden water ribbons!).
  for (const inst of port.waterfront ?? port._resolvedCountry?.waterfront ?? []) {
    if (!inst || !Number.isFinite(inst.x) || !Number.isFinite(inst.z)) continue;
    const hw = (inst.width ?? 8) * 0.5;
    const hl = (inst.length ?? 16) * 0.5;
    const c = Math.cos(inst.yaw ?? 0), s = Math.sin(inst.yaw ?? 0);
    const toW = (lx, lz) => [inst.x + lx * c + lz * s, inst.z - lx * s + lz * c];
    const deckY = (inst.y ?? 0) + (inst.deck ?? 2.15);
    if (inst.kind === 'quay') {
      const span = inst.width ?? 16;
      const count = Math.max(1, Math.min(4, Math.floor(span / 11.5) + 1));
      for (let i = 0; i < count; i++) {
        const u = count === 1 ? 0 : -1 + (2 * i) / (count - 1);
        const along = u * Math.max(0, hw - 2.6);
        const [lx, lz] = toW(along, -hl + 1.35);
        register(lx, deckY + 2.85, lz, 28, 1.0, 0.56, 0.20, 48, LOCAL_LIGHT_KIND.LANTERN, nextU(), 8.5);
      }
    } else if (inst.kind === 'pier') {
      const [hx, hz] = toW(0, -hl + 2.4);
      register(hx, deckY + 2.75, hz, 28, 1.0, 0.58, 0.22, 50, LOCAL_LIGHT_KIND.LANTERN, nextU(), 7.0);
      if ((inst.length ?? 16) >= 16) {
        const [mx, mz] = toW(-hw + 1.1, 0);
        register(mx, deckY + 2.65, mz, 22, 1.0, 0.54, 0.18, 36, LOCAL_LIGHT_KIND.LANTERN, nextU(), 7.0);
      }
    }
  }

  // 2. Harbor forts, bastions, towers & lighthouses: warm elevated flame beacons & parapet braziers.
  for (const w of port.works ?? port._resolvedCountry?.works ?? []) {
    if (!w || !Number.isFinite(w.x) || !Number.isFinite(w.z)) continue;
    const kindStr = String(w.kind ?? w.type ?? '').toLowerCase();
    const isBeacon = /fort|tower|lighthouse|bastion|keep|citadel|gate|beacon/.test(kindStr);
    if (!isBeacon) continue;
    const gy = Number.isFinite(w.y) ? w.y : groundAt(w.x, w.z);
    if (!Number.isFinite(gy)) continue;
    const h = Math.min(18, Math.max(4.5, (w.height ?? 7.5) + 1.2));
    register(w.x, gy + h, w.z, 44, 1.0, 0.46, 0.13, 86, LOCAL_LIGHT_KIND.TORCH, nextU(), 14.0);
  }

  // 3. Market squares, fountains, village wells & crosses: hanging braziers and square lanterns.
  for (const f of port.furniture ?? []) {
    if (!f || !Number.isFinite(f.x) || !Number.isFinite(f.z)) continue;
    if (f.kind !== 'well' && f.kind !== 'market_cross' && f.kind !== 'stall') continue;
    const gy = groundAt(f.x, f.z);
    if (!Number.isFinite(gy) || gy < 0.25) continue;
    const isCenter = f.kind === 'well' || f.kind === 'market_cross';
    register(
      f.x,
      gy + (isCenter ? 2.95 : 2.55),
      f.z,
      isCenter ? 24 : 18,
      1.0,
      isCenter ? 0.54 : 0.50,
      isCenter ? 0.18 : 0.15,
      isCenter ? 42 : 30,
      isCenter ? LOCAL_LIGHT_KIND.LANTERN : LOCAL_LIGHT_KIND.TORCH,
      nextU(),
      isCenter ? 9.0 : 12.5,
    );
  }

  // 4. Inner-city streets, taverns & townhouses: rhythmic wall sconces + warm window spill pools.
  const rawLots = port._resolvedCountry?.plan?.lots ?? port.instances ?? [];
  const allLots = [...rawLots, ...(port.buildings ?? []), ...(port.lots ?? [])]
    .filter((b) => b && Number.isFinite(b.x) && Number.isFinite(b.z))
    .sort((a, b) => Math.hypot(a.x - port.center.x, a.z - port.center.z) - Math.hypot(b.x - port.center.x, b.z - port.center.z));

  const maxStatic = 320;
  for (let i = 0; i < allLots.length && lights.length < maxStatic; i++) {
    const b = allLots[i];
    const hw = Math.min(14, (b.width ?? b.w ?? 6) * 0.5);
    const hd = Math.min(14, (b.length ?? b.depth ?? b.d ?? 6) * 0.5);
    const c = Math.cos(b.yaw ?? 0), s = Math.sin(b.yaw ?? 0);
    const toW = (lx, lz) => [b.x + lx * c + lz * s, b.z - lx * s + lz * c];
    const distFromCenter = Math.hypot(b.x - port.center.x, b.z - port.center.z);
    if (distFromCenter > 480) break;

    const roll = nextU();
    const isLandmark = /tavern|inn|church|cathedral|guild|hall|market|custom|exchange|warehouse|keep|tower/.test(String(b.kind ?? b.role ?? b.type ?? '').toLowerCase());
    if (!isLandmark && roll > 0.58) continue;

    // Place sconce slightly off front (-z) facade edge facing the street.
    const [sx, sz] = toW((nextU() - 0.5) * hw * 0.6, -(hd + 0.85));
    const gy = groundAt(sx, sz);
    if (!Number.isFinite(gy) || gy < 0.30) continue;

    const isWindowPool = !isLandmark && roll > 0.34;
    register(
      sx,
      gy + (isWindowPool ? 2.55 : 3.15),
      sz,
      isLandmark ? 24 : isWindowPool ? 15 : 19,
      1.0,
      isWindowPool ? 0.48 : 0.54,
      isWindowPool ? 0.14 : 0.18,
      isLandmark ? 44 : isWindowPool ? 22 : 34,
      isWindowPool ? LOCAL_LIGHT_KIND.WINDOW : LOCAL_LIGHT_KIND.LANTERN,
      nextU(),
      isLandmark ? 9.5 : 11.5,
    );
  }

  return lights;
}

export function requestLocalLightsPipelines({ device, shader, format = 'rgba16float', samples = 4 }) {
  return requestOnce(device, `local-lights:${format}:${samples}`, async () => {
    const [cullMod, applyMod] = await Promise.all([
      shader(createLocalLightsCullWGSL({ samples }), 'local lights cull'),
      shader(createLocalLightsApplyWGSL({ samples }), 'local lights apply'),
    ]);
    const [cullPipe, applyPipe] = await Promise.all([
      device.createComputePipelineAsync({
        label: 'local lights: 16x16 tile cull',
        layout: 'auto',
        compute: { module: cullMod, entryPoint: 'localLightsCull' },
      }),
      device.createRenderPipelineAsync({
        label: 'local lights: tiled HDR apply',
        layout: 'auto',
        vertex: { module: applyMod, entryPoint: 'vs' },
        fragment: {
          module: applyMod,
          entryPoint: 'fs',
          targets: [{
            format,
            blend: {
              color: { operation: 'add', srcFactor: 'one', dstFactor: 'one' },
              alpha: { operation: 'add', srcFactor: 'zero', dstFactor: 'one' },
            },
          }],
        },
        primitive: { topology: 'triangle-list' },
      }),
    ]);
    return { cullPipe, applyPipe };
  });
}

export async function createLocalLights({ device, shader, frameUBO, format = 'rgba16float', samples = 4 }) {
  const { cullPipe, applyPipe } = await requestLocalLightsPipelines({ device, shader, format, samples });
  const B = GPUBufferUsage, T = GPUTextureUsage;

  const paramsBuf = device.createBuffer({ label: 'local lights params', size: 32, usage: B.UNIFORM | B.COPY_DST });
  const lightsBuf = device.createBuffer({ label: 'local lights list', size: LOCAL_LIGHTS_MAX * 32, usage: B.STORAGE | B.COPY_DST });
  const paramsU32 = new Uint32Array(8);
  const paramsF32 = new Float32Array(paramsU32.buffer);
  const lightFloats = new Float32Array(LOCAL_LIGHTS_MAX * 8);

  let width = 0, height = 0, tilesX = 0, tilesY = 0;
  let tileCountsBuf = null, tileIndicesBuf = null, hdrCopyTex = null, hdrCopyView = null;
  let cullGroup = null, applyGroup = null;

  let cachedPort = null;
  let portLights = [];
  const flashes = [];
  const candidates = [];

  let enabled = true;
  let forceDay = false;
  let strength = 1.0;
  let activeCount = 0;
  let lastDusk = 0;
  let destroyed = false;

  const disposeTargets = () => {
    tileCountsBuf?.destroy(); tileIndicesBuf?.destroy(); hdrCopyTex?.destroy();
    tileCountsBuf = tileIndicesBuf = hdrCopyTex = hdrCopyView = null;
    cullGroup = applyGroup = null;
  };

  return {
    get enabled() { return enabled; },
    set enabled(v) { enabled = Boolean(v); },
    get forceDay() { return forceDay; },
    set forceDay(v) { forceDay = Boolean(v); },
    get strength() { return strength; },
    set strength(v) { if (Number.isFinite(v)) strength = Math.max(0, v); },
    get activeCount() { return activeCount; },
    get portLightCount() { return portLights.length; },
    get duskFactor() { return lastDusk; },
    get tiles() { return [tilesX, tilesY]; },

    emitFlash(x, y, z, intensity = 1.0) {
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
      if (flashes.length >= 24) flashes.shift();
      flashes.push({ x, y, z, intensity: Math.max(0.4, Math.min(2.8, intensity)), age: 0, life: 0.24 });
    },

    resize({ width: w, height: h, depthView }) {
      if (destroyed || !w || !h || !depthView) return;
      disposeTargets();
      width = w; height = h;
      tilesX = Math.max(1, Math.ceil(w / LOCAL_LIGHT_TILE));
      tilesY = Math.max(1, Math.ceil(h / LOCAL_LIGHT_TILE));
      const tileCount = tilesX * tilesY;

      tileCountsBuf = device.createBuffer({ label: 'local lights tile counts', size: Math.max(16, tileCount * 4), usage: B.STORAGE });
      tileIndicesBuf = device.createBuffer({ label: 'local lights tile indices', size: Math.max(64, tileCount * LOCAL_LIGHT_PER_TILE * 4), usage: B.STORAGE });
      hdrCopyTex = device.createTexture({ label: 'local lights HDR copy', size: [w, h], format, usage: T.TEXTURE_BINDING | T.COPY_DST });
      hdrCopyView = hdrCopyTex.createView();

      cullGroup = device.createBindGroup({
        label: 'local lights cull',
        layout: cullPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: frameUBO } },
          { binding: 1, resource: { buffer: paramsBuf } },
          { binding: 2, resource: depthView },
          { binding: 3, resource: { buffer: lightsBuf } },
          { binding: 4, resource: { buffer: tileCountsBuf } },
          { binding: 5, resource: { buffer: tileIndicesBuf } },
        ],
      });
      applyGroup = device.createBindGroup({
        label: 'local lights apply',
        layout: applyPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: frameUBO } },
          { binding: 1, resource: { buffer: paramsBuf } },
          { binding: 2, resource: depthView },
          { binding: 3, resource: hdrCopyView },
          { binding: 4, resource: { buffer: lightsBuf } },
          { binding: 5, resource: { buffer: tileCountsBuf } },
          { binding: 6, resource: { buffer: tileIndicesBuf } },
        ],
      });
    },

    update({ cam, sunElev = 0.4, exposure = 1.0, waterY = 0, dt = 0.016, port = null, ports = null, groundAt = null, vessels = null, tradeVessels = null, tradeFires = null } = {}) {
      if (destroyed || !enabled || !cam) { activeCount = 0; return 0; }

      // Step active muzzle flashes.
      for (let i = flashes.length - 1; i >= 0; i--) {
        flashes[i].age += Math.max(0.001, Math.min(0.1, dt));
        if (flashes[i].age >= flashes[i].life) flashes.splice(i, 1);
      }

      // Select nearest active port when an array is provided (falls back to single port).
      let activePort = port;
      if (Array.isArray(ports) && ports.length) {
        let best = null, bestD = 3600;
        for (let i = 0; i < ports.length; i++) {
          const p = ports[i];
          if (!p?.center) continue;
          const d = Math.hypot(p.center.x - cam.x, p.center.z - cam.z);
          if (d < bestD) { bestD = d; best = p; }
        }
        activePort = best ?? port;
      }

      // Rebuild static port emitter list only when active port instance changes.
      if (activePort !== cachedPort) {
        cachedPort = activePort;
        portLights = activePort && typeof groundAt === 'function' ? buildPortLocalLights(activePort, groundAt) : [];
      }

      const dusk = forceDay ? 1.0 : localLightsDuskFactor(sunElev);
      lastDusk = dusk;

      const expSafe = Math.max(0.25, Number.isFinite(exposure) ? exposure : 1.0);
      // Calibrate lantern radiance against auto-exposure so dusk & moonlit midnight stay rich amber without white clip.
      const expScale = 1.0 / Math.pow(Math.max(expSafe, 1.0), 0.78);
      const maxRange = 420;
      const maxRange2 = maxRange * maxRange;
      const D2R = Math.PI / 180;
      candidates.length = 0;

      const pushCand = (x, y, z, radius, r, g, b, power, kind, phase, prioBoost = 0) => {
        const dx = x - cam.x, dy = y - cam.y, dz = z - cam.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        // `!(d2 <= max)` also rejects NaN, so a malformed source can never upload a NaN light.
        if (!(d2 <= maxRange2) || !Number.isFinite(power)) return;
        const score = d2 - prioBoost;
        candidates.push({ x, y, z, radius, r: r * power, g: g * power, b: b * power, kind, phase, score });
      };

      // 1. Live broadside cannon muzzle flash bursts (active even in broad daylight!).
      for (let i = 0; i < flashes.length; i++) {
        const f = flashes[i];
        const u = 1.0 - f.age / f.life;
        const pwr = 165 * f.intensity * u * u * expScale;
        pushCand(f.x, f.y, f.z, 36, 1.0, 0.66, 0.28, pwr, LOCAL_LIGHT_KIND.FLASH, 0.5, 5e5);
      }

      // 2. Active ship / world fires (active even in daylight!).
      if (Array.isArray(tradeFires)) {
        for (let i = 0; i < tradeFires.length; i++) {
          const tf = tradeFires[i];
          if (!tf || !(tf.intensity > 0.02)) continue;
          // Fire records carry `position: [x, y, z]` (gunnery-control worldFires); x/y/z is a fallback.
          const p = tf.position;
          const fx = p ? p[0] : tf.x, fy = p ? p[1] : tf.y, fz = p ? p[2] : tf.z;
          pushCand(fx, fy + 1.6, fz, 46, 1.0, 0.36, 0.08, 120 * tf.intensity * expScale, LOCAL_LIGHT_KIND.TORCH, (i * 0.27) % 1, 4e5);
        }
      }

      if (dusk > 0.005) {
        const lanternPwr = dusk * expScale;

        // 3. Player ship & consort vessel stern taffrail + binnacle lanterns.
        if (Array.isArray(vessels)) {
          for (let i = 0; i < vessels.length; i++) {
            const v = vessels[i];
            const b = v?.boat;
            if (!b || !b.showProw || b.damage?.sunk) continue;
            const bx = b.x, bz = b.z;
            const by = (Number.isFinite(b.waterY) ? b.waterY : waterY) + (b.heave ?? 0) + (b.freeboard ?? 2.2);
            if (!Number.isFinite(bx) || !Number.isFinite(bz)) continue;
            const hRad = (b.heading ?? 0) * D2R;
            const fx = Math.sin(hRad), fz = -Math.cos(hRad);
            const sternDist = (b.length ?? 18) * 0.44;
            // Aft poop/stern brass lantern.
            pushCand(
              bx - fx * sternDist,
              by + 2.55,
              bz - fz * sternDist,
              28, 1.0, 0.58, 0.22, 54 * lanternPwr,
              LOCAL_LIGHT_KIND.LANTERN, (0.19 + i * 0.31) % 1, 2.5e5,
            );
            // Midships / binnacle deck lantern on player vessel for clear night deck legibility.
            if (i === 0) {
              pushCand(
                bx - fx * (sternDist * 0.22),
                by + 1.85,
                bz - fz * (sternDist * 0.22),
                18, 1.0, 0.56, 0.20, 32 * lanternPwr,
                LOCAL_LIGHT_KIND.LANTERN, 0.63, 2.5e5,
              );
            }
          }
        }

        // 4. Nearby NPC trade vessels & harbor boats: stern/masthead lanterns casting ribbons across harbor!
        if (Array.isArray(tradeVessels)) {
          for (let i = 0; i < tradeVessels.length; i++) {
            const tv = tradeVessels[i];
            if (!tv || tv.damage?.sunk) continue;
            const tx = tv.worldX ?? tv.x, tz = tv.worldZ ?? tv.z;
            if (!Number.isFinite(tx) || !Number.isFinite(tz)) continue;
            const hRad = Number.isFinite(tv.yaw) ? tv.yaw : (tv.heading ?? 0) * D2R;
            const len = tv.length ?? 16;
            const fx = Math.sin(hRad), fz = -Math.cos(hRad);
            const baseY = Number.isFinite(tv.waterY) ? tv.waterY : (Number.isFinite(tv.y) ? tv.y : waterY);
            const ly = baseY + (tv.heave ?? 0) + Math.max(2.6, Math.min(6.2, len * 0.24));
            pushCand(
              tx - fx * (len * 0.36),
              ly,
              tz - fz * (len * 0.36),
              26, 1.0, 0.56, 0.20, 44 * lanternPwr,
              LOCAL_LIGHT_KIND.LANTERN, (0.11 + i * 0.17) % 1, 8e4,
            );
          }
        }

        // 5. Static port emitters (waterfront quays/piers, fort beacons, market braziers, street sconces & windows).
        for (let i = 0; i < portLights.length; i++) {
          const pl = portLights[i];
          const boost = pl.kind === LOCAL_LIGHT_KIND.TORCH ? 4e4 : pl.kind === LOCAL_LIGHT_KIND.LANTERN ? 2e4 : 0;
          pushCand(pl.x, pl.y, pl.z, pl.radius, pl.r, pl.g, pl.b, pl.power * lanternPwr, pl.kind, pl.phase, boost);
        }
      }

      if (candidates.length > LOCAL_LIGHTS_MAX) {
        candidates.sort((a, b) => a.score - b.score);
        candidates.length = LOCAL_LIGHTS_MAX;
      }

      activeCount = candidates.length;
      if (activeCount > 0) {
        for (let i = 0; i < activeCount; i++) {
          const c = candidates[i];
          const o = i * 8;
          lightFloats[o + 0] = c.x;
          lightFloats[o + 1] = c.y;
          lightFloats[o + 2] = c.z;
          lightFloats[o + 3] = c.radius;
          lightFloats[o + 4] = c.r;
          lightFloats[o + 5] = c.g;
          lightFloats[o + 6] = c.b;
          lightFloats[o + 7] = c.kind + c.phase;
        }
        device.queue.writeBuffer(lightsBuf, 0, lightFloats, 0, activeCount * 8);
      }

      // Pack uniform params (estimate true linear pre-exposure ambient irradiance down to deep night so
      // albedo recovery preserves full RGB skin, cloth, timber, and cobblestone detail under night lanterns).
      const sunSafe = Number.isFinite(sunElev) ? sunElev : 0.4;
      const sunAmb = sunSafe > 0 ? Math.min(0.85, 0.045 + sunSafe * 1.35) : 0.045 * Math.exp(sunSafe * 32.0);
      const ambientEst = Math.max(0.00028, Math.min(0.45 / expSafe, sunAmb + 0.00032));
      paramsU32[0] = width >>> 0;
      paramsU32[1] = height >>> 0;
      paramsU32[2] = tilesX >>> 0;
      paramsU32[3] = tilesY >>> 0;
      paramsF32[4] = activeCount;
      paramsF32[5] = Number.isFinite(waterY) ? waterY : 0;
      paramsF32[6] = ambientEst;
      paramsF32[7] = strength;
      device.queue.writeBuffer(paramsBuf, 0, paramsU32);
      return activeCount;
    },

    encode(encoder, { hdrTex, hdrView, profiler } = {}) {
      if (destroyed || !enabled || activeCount <= 0 || !cullGroup || !applyGroup || !hdrTex || !hdrView || !hdrCopyTex) return false;
      encoder.copyTextureToTexture({ texture: hdrTex }, { texture: hdrCopyTex }, [width, height]);

      const cp = encoder.beginComputePass({
        label: 'local lights cull',
        timestampWrites: profiler?.writes('Local lights cull'),
      });
      cp.setPipeline(cullPipe);
      cp.setBindGroup(0, cullGroup);
      cp.dispatchWorkgroups(Math.ceil(tilesX / 8), Math.ceil(tilesY / 8));
      cp.end();

      const rp = encoder.beginRenderPass({
        label: 'local lights apply',
        colorAttachments: [{ view: hdrView, loadOp: 'load', storeOp: 'store' }],
        timestampWrites: profiler?.writes('Local lights apply'),
      });
      rp.setPipeline(applyPipe);
      rp.setBindGroup(0, applyGroup);
      rp.draw(3);
      rp.end();
      return true;
    },

    sampleActive(limit = 16) {
      return candidates.slice(0, limit).map(({ x, y, z, radius, kind }) => ({ x, y, z, radius, kind }));
    },

    destroy() {
      destroyed = true;
      disposeTargets();
      paramsBuf.destroy();
      lightsBuf.destroy();
    },
  };
}
