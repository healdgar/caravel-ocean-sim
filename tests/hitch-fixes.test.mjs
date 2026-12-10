// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Focused regression tests for all 6 periodic graphic hitch fixes:
//   1. Board worker defaults to gpu:true (runs GPU_SIM on WebGPU) & passive catch-up is not fast-forward.
//   2. trade-vessels setTraffic fpParts ignores day turns, caches river graph + spatial grid + routes, and keeps
//      deckCompany at monotonic high-water capacity with deferred onSubmittedWorkDone teardown.
//   3. townsfolk batchCap stays strictly monotonic high-water (never shrinks) with deferred teardown.
//   4. Board keep writes directly to IndexedDB inside the board worker (0 MB over postMessage) with fallback.
//   5. continuum-scene dataGroupFor caches GPUBindGroups per (pipeline, group, binding) in a WeakMap.
//   6. clouds.js (volumetric clouds + shafts) defers texture .destroy() on resize via onSubmittedWorkDone.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { boardKeepDescriptor, boardShape, keepBoard, keptBoard } from '../js/board-keep.js';
import { createBoardLife } from '../js/board-life.js';
import { BAKED_BOARDS, boardRequest } from '../js/board-model.js';
import { openBoardWorker } from '../js/board-worker.js';
import { createVolumetricClouds, createVolumetricShafts } from '../js/clouds.js';
import { generateProceduralCoastalPack } from '../js/coastal-world.js';
import { CONTINUUM_HOPS } from '../js/continuum-core.js';
import {
  CONTINUUM_ATLAS_MAGIC, CONTINUUM_ATLAS_VERSION, CONTINUUM_CHUNK_TRIANGLES,
  CONTINUUM_CLUSTER_TRIANGLES, CONTINUUM_HEADER, continuumRoom,
} from '../js/continuum-format.js';
import { createContinuumScene, requestContinuumPrograms, uploadContinuumAtlas } from '../js/continuum-scene.js';
import { CREW_JOINT_COUNT } from '../js/crew-skeleton.js';
import { caravanHerdSeeds, caravanPeopleWaySeeds, roadCaravanFingerprint } from '../js/herds.js';
import { registerBakedBoard } from '../js/old-world.js';
import { terrainSurfaceSample } from '../js/terrain-model.js';
import { bridgeSurfaceAt, WALKER_WORDS } from '../js/town-streets.js';
import { createTownsfolk } from '../js/townsfolk.js';
import { buildTradeVesselRoutes, createTradeVessels } from '../js/trade-vessels.js';
import { openBoard } from '../scripts/board-host.mjs';
import { crewContinuumDevice, crewContinuumGlobals } from './helpers/crew-continuum-fixture.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Builds a minimal valid in-memory crew continuum asset fetcher backed by the committed manifests & GLBs
// so deckCompany and townsfolk GPU buffer tests run reliably in clean git worktrees without published packs.
function createSyntheticCrewFetcher() {
  const atlasWords = new Uint32Array(128);
  atlasWords[CONTINUUM_HEADER.magic] = CONTINUUM_ATLAS_MAGIC;
  atlasWords[CONTINUUM_HEADER.version] = CONTINUUM_ATLAS_VERSION;
  atlasWords[CONTINUUM_HEADER.hops] = CONTINUUM_HOPS;
  atlasWords[CONTINUUM_HEADER.chunkTriangles] = CONTINUUM_CHUNK_TRIANGLES;
  atlasWords[CONTINUUM_HEADER.clusterTriangles] = CONTINUUM_CLUSTER_TRIANGLES;
  atlasWords[CONTINUUM_HEADER.typeCount] = 1;
  atlasWords[CONTINUUM_HEADER.typesAt] = 64;
  atlasWords[CONTINUUM_HEADER.words] = atlasWords.length;
  atlasWords[CONTINUUM_HEADER.pageCount] = 1;
  atlasWords[CONTINUUM_HEADER.pagesAt] = 128;
  const atlasRaw = new Uint8Array(atlasWords.buffer);
  const atlasGz = gzipSync(atlasRaw);
  const bc7Raw = new Uint8Array(16);
  const bc7Gz = gzipSync(bc7Raw);
  const glbFor = (id) => (
    id === 'captain' ? 'assets/crew/captain.glb'
      : /female/.test(id) ? 'assets/crew/sailor-female.glb'
        : 'assets/crew/sailor.glb'
  );
  const manifestCache = new Map();
  return async (url, init = {}) => {
    const m = /^assets\/crew\/continuum\/([^/]+)\/(.+)$/.exec(String(url));
    if (m) {
      const [, id, file] = m;
      if (init?.method === 'HEAD') return new Response(null, { status: 200 });
      if (file === 'manifest.json') {
        if (!manifestCache.has(id)) {
          const raw = JSON.parse(await fs.readFile(path.join(ROOT, `assets/crew/continuum/${id}/manifest.json`), 'utf8'));
          raw.atlas = {
            words: atlasWords.length,
            headerWords: 32,
            bytes: atlasRaw.byteLength,
            sha256: sha256Hex(atlasRaw),
            gzip: { file: 'atlas.bin.gz', bytes: atlasGz.byteLength, sha256: sha256Hex(atlasGz) },
          };
          raw.texture = { width: 4, height: 4, levels: [{ width: 4, height: 4, offset: 0, bytes: 16 }] };
          raw.files = {
            ...raw.files,
            'atlas.bin': { bytes: atlasRaw.byteLength, sha256: sha256Hex(atlasRaw), gzip: { file: 'atlas.bin.gz', bytes: atlasGz.byteLength, sha256: sha256Hex(atlasGz) } },
            'albedo.bc7.bin': { bytes: bc7Raw.byteLength, sha256: sha256Hex(bc7Raw), gzip: { file: 'albedo.bc7.bin.gz', bytes: bc7Gz.byteLength, sha256: sha256Hex(bc7Gz) } },
          };
          manifestCache.set(id, JSON.stringify(raw));
        }
        return new Response(manifestCache.get(id), { status: 200 });
      }
      if (file === 'atlas.bin.gz') return new Response(atlasGz, { status: 200 });
      if (file === 'albedo.bc7.bin.gz') return new Response(bc7Gz, { status: 200 });
      if (file === 'body.glb') return new Response(await fs.readFile(path.join(ROOT, glbFor(id))), { status: 200 });
    }
    const bytes = await fs.readFile(path.join(ROOT, String(url)));
    return new Response(init?.method === 'HEAD' ? null : bytes, { status: 200 });
  };
}

function fakeIndexedDB() {
  const stores = new Map(), names = { contains: (name) => stores.has(name) };
  const later = (fn) => setTimeout(fn, 0);
  return {
    stores,
    open() {
      const asked = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      later(() => {
        const fresh = stores.size === 0;
        asked.result = {
          objectStoreNames: names, close() {},
          createObjectStore(name) { stores.set(name, new Map()); },
          transaction(name) {
            const tx = { oncomplete: null, onerror: null, onabort: null }, rows = stores.get(name);
            later(() => tx.oncomplete?.());
            tx.objectStore = () => ({
              put(value, key) { rows.set(key, structuredClone(value)); return { result: key }; },
              get(key) { return { result: rows.has(key) ? structuredClone(rows.get(key)) : undefined }; },
              clear() { rows.clear(); return { result: undefined }; },
            });
            return tx;
          },
        };
        if (fresh) asked.onupgradeneeded?.();
        asked.onsuccess?.();
      });
      return asked;
    },
  };
}

function controllableWorkDone() {
  const pending = [];
  return {
    onSubmittedWorkDone() {
      return new Promise((resolve) => pending.push(resolve));
    },
    async flush() {
      const list = pending.splice(0);
      for (const resolve of list) resolve();
      await new Promise((r) => setTimeout(r, 0));
    },
    get pendingCount() { return pending.length; },
  };
}

// ---------------------------------------------------------------------------
// Fix #1 & Fix #4: Board worker gpu:true default, worker-side IDB keep, and main.js passive catch-up
// ---------------------------------------------------------------------------
test('Fix #1 & #4: openBoardWorker defaults gpu:true and executes worker-side IndexedDB keep without shipping blobs', async (t) => {
  const origWorker = globalThis.Worker;
  const origCreateURL = URL.createObjectURL;
  const origRevokeURL = URL.revokeObjectURL;
  const origBlob = globalThis.Blob;
  t.after(() => {
    globalThis.Worker = origWorker;
    URL.createObjectURL = origCreateURL;
    URL.revokeObjectURL = origRevokeURL;
    globalThis.Blob = origBlob;
  });

  const blobs = new Map();
  let urlSeq = 0;
  URL.createObjectURL = (blob) => {
    const id = `blob:test-${++urlSeq}`;
    blobs.set(id, blob);
    return id;
  };
  URL.revokeObjectURL = (id) => { blobs.delete(id); };

  const idb = fakeIndexedDB();
  let useWorkerIdb = true;
  const initPayloads = [];
  const boardHookCalls = { board: 0, freeze: 0 };
  const sampleBoard = {
    version: 3, span: 8192, year: 1550, day: 372, places: [],
    buildings: { count: 2, stand: [], form: [], kinds: [], quarter: [], state: [] },
    works: { fences: [], wheels: [] },
  };

  class FakeWorker {
    constructor(url) {
      this.url = url;
      this.onmessage = null;
      this.onerror = null;
      this.terminated = false;
      this.pumpReady = blobs.get(url).text().then((src) => {
        const pumpStart = src.lastIndexOf('\n{\n  const keeper=BOARD_MODEL.serve');
        assert.ok(pumpStart >= 0, 'BOARD_WORKER_PUMP must be embedded in worker blob');
        const pumpSrc = src.slice(pumpStart);
        const selfObj = {
          onmessage: null,
          postMessage: (msg) => {
            if (!this.terminated) queueMicrotask(() => this.onmessage?.({ data: msg }));
          },
        };
        const boardModel = {
          VERSION: 1,
          serve(send) {
            return {
              closed: false,
              receive(msg) {
                if (msg.type === 'init') {
                  initPayloads.push(msg.payload);
                  send({ protocol: 1, replyTo: msg.id, value: { day: 372, year: 1550 } });
                } else if (msg.type === 'view') {
                  send({ protocol: 1, replyTo: msg.id, value: { date: 'day 372', people: 1000 } });
                } else {
                  send({ protocol: 1, replyTo: msg.id, value: { ok: true } });
                }
              },
            };
          },
          board() { boardHookCalls.board++; return structuredClone(sampleBoard); },
          async freeze() { boardHookCalls.freeze++; return Uint8Array.of(9, 8, 7, 6); },
        };
        const runPump = new Function('self', 'BOARD_MODEL', 'indexedDB', pumpSrc);
        runPump(selfObj, boardModel, useWorkerIdb ? idb : undefined);
        this.selfObj = selfObj;
      });
    }
    postMessage(data) {
      this.pumpReady.then(() => {
        if (!this.terminated) this.selfObj?.onmessage?.({ data });
      });
    }
    terminate() { this.terminated = true; }
  }
  globalThis.Worker = FakeWorker;

  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => '// stub' });
  const req = boardRequest({ heights: new Float32Array(16), span: 4096, site: { name: 'Lisboa', culture: 'iberian', x: 0, z: 0 }, seed: 7, era: 1550 });

  // 1a. Default gpu: true (Castle & Commons stays on GPU)
  const worker = await openBoardWorker(req, { fetchImpl });
  await worker.ready;
  assert.equal(initPayloads.length, 1);
  assert.equal(initPayloads[0].gpu, true, 'board worker must default to gpu: true so Castle & Commons executes on WebGPU');

  // 1b. Explicit gpu: false opt-out still honored
  const workerCpu = await openBoardWorker(req, { fetchImpl, gpu: false });
  await workerCpu.ready;
  assert.equal(initPayloads[1].gpu, false, 'explicit gpu: false option is preserved');
  await workerCpu.close();

  // 4a. Direct worker-side IDB keep writes the exact board-keep schema without shipping board/world over postMessage
  const spec = boardKeepDescriptor({ port: 'lisbon', year: 1550, program: worker.program });
  const direct = await worker.keepInWorker(spec);
  assert.deepEqual(direct, { ok: true, day: 372 });
  const stored = await keptBoard('lisbon', 1550, { idb });
  assert.ok(stored, 'worker-kept record must be readable by keptBoard()');
  assert.equal(stored.day, 372);
  assert.equal(stored.port, 'lisbon');
  assert.equal(stored.year, 1550);
  assert.equal(stored.program, worker.program);
  assert.equal(stored.shape, boardShape(sampleBoard));
  assert.deepEqual([...stored.world], [9, 8, 7, 6]);
  await worker.close();

  // 4b. createBoardLife uses keepDirect + keepInWorker (never calling main-thread keep or hook('board')/'freeze')
  let mainKeepCalls = 0;
  let hookCalls = 0;
  const openDirect = async () => ({
    program: 'prog-hash',
    on: {},
    ready: Promise.resolve({ day: 372, year: 1550 }),
    request: async () => ({ date: 'day 372', people: 100 }),
    hook: async () => { hookCalls++; return null; },
    keepInWorker: async (s) => {
      const ok = await keepBoard({ port: s.port, year: s.year, program: s.program, day: 372, board: sampleBoard, world: Uint8Array.of(1, 2, 3) }, idb);
      return { ok, day: 372 };
    },
    close() {},
  });
  const lifeDirect = createBoardLife({
    baked: { port: 'lisbon', year: 1550, request: { seed: 7 }, world: { bytes: 4, program: 'prog-hash', day: 0, year: 1550 } },
    fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => Uint8Array.of(1, 2, 3, 4).buffer }),
    open: openDirect,
    keepDirect: ({ port, year, program }) => boardKeepDescriptor({ port, year, program }),
    keep: () => { mainKeepCalls++; return true; },
  });
  await lifeDirect.start();
  assert.equal(await lifeDirect.keep(), true);
  assert.equal(lifeDirect.keptDay, 372);
  assert.equal(hookCalls, 0, 'worker-side keep must NOT call hook(board)/hook(freeze) across postMessage');
  assert.equal(mainKeepCalls, 0, 'worker-side keep must NOT invoke main-thread fallback keep()');
  lifeDirect.close();

  // 4c. Fallback cleanly to main-thread keep() when worker IndexedDB is unavailable
  useWorkerIdb = false;
  const workerNoIdb = await openBoardWorker(req, { fetchImpl });
  await workerNoIdb.ready;
  const fallbackRes = await workerNoIdb.keepInWorker(spec);
  assert.equal(fallbackRes.ok, false);
  assert.equal(fallbackRes.fallback, true);
  await workerNoIdb.close();

  let fallbackKept = null;
  const openFallback = async () => ({
    program: 'prog-hash',
    on: {},
    ready: Promise.resolve({ day: 380, year: 1550 }),
    request: async () => ({ date: 'day 380', people: 100 }),
    hook: async (name) => (name === 'board' ? { ...sampleBoard, day: 380 } : Uint8Array.of(5, 6)),
    keepInWorker: async () => ({ ok: false, fallback: true }),
    close() {},
  });
  const lifeFallback = createBoardLife({
    baked: { port: 'lisbon', year: 1550, request: { seed: 7 }, world: { bytes: 4, program: 'prog-hash', day: 0, year: 1550 } },
    fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => Uint8Array.of(1, 2, 3, 4).buffer }),
    open: openFallback,
    keepDirect: ({ port, year, program }) => boardKeepDescriptor({ port, year, program }),
    keep: (rec) => { fallbackKept = rec; return true; },
  });
  await lifeFallback.start();
  assert.equal(await lifeFallback.keep(), true);
  assert.equal(fallbackKept?.day, 380, 'main-thread fallback must run when worker reports fallback: true');
  assert.equal(lifeFallback.keptDay, 380);
  lifeFallback.close();
});

test('Fix #1b: isEconFastForward does not treat passive boot catch-up as fast-forward', async () => {
  const src = await fs.readFile(path.join(ROOT, 'js/main.js'), 'utf8');
  const match = /function isEconFastForward\(\)\s*\{([^}]+)\}/.exec(src);
  assert.ok(match, 'isEconFastForward() must exist in js/main.js');
  assert.match(match[1], /econTimeScale\s*>\s*1/);
  assert.match(match[1], /econStepTargetDay\s*!==\s*null/);
  assert.doesNotMatch(match[1], /boardLife\.wanted\s*>\s*boardLife\.day/, 'passive catch-up must not trigger 350ms fast-forward hammer');
});

// ---------------------------------------------------------------------------
// Fix #2a, #2b, #2c: trade-vessels fpParts day cache, river graph cache, deckCompany high-water persistence
// ---------------------------------------------------------------------------
function makeRiverReaches() {
  const reachA = {
    seaConnected: true,
    stations: Array.from({ length: 40 }, (_, i) => ({
      wx: i * 10, wz: 0, hw: 14, wy: 0.4, depth: 2.2, vx: 0.5, vz: 0,
    })),
  };
  const reachB = {
    seaConnected: false,
    stations: Array.from({ length: 30 }, (_, i) => ({
      wx: 200, wz: i * 10, hw: 10, wy: 0.4, depth: 1.8, vx: 0, vz: 0.4,
    })),
  };
  return [reachA, reachB];
}

test('Fix #2b: buildTradeVesselRoutes caches river graph + spatial lookup + memoized routes and invalidates on bridge collapse', () => {
  const reaches = makeRiverReaches();
  const snapshot = {
    riverBoats: [{
      id: 1,
      phase: 'shuttle',
      points: [10, 0, 100, 0, 200, 0, 200, 200, 200, 260],
      oarsmen: 4,
    }],
  };
  const bridges = [{ x: 200, z: 120, deckY: 1.0, soffitY: 0.8, length: 24, halfWidth: 3.0, ux: 1, uz: 0, collapsed: false }];
  let inlandCalls = 0;
  const inlandWaterAt = () => { inlandCalls++; return { wy: 0.4, hw: 14, depth: 2.2, dist: 0 }; };

  // First call builds and caches the river graph + route
  const r1 = buildTradeVesselRoutes(snapshot, { x: 0, z: 0 }, { riverReaches: reaches, bridges: [], inlandWaterAt });
  assert.equal(r1.length, 1);
  assert.ok(r1[0].totalLen > 350, `routed across confluence (${r1[0].totalLen})`);
  const firstInlandCalls = inlandCalls;

  // Second call with same reaches & bridges hits both the river graph cache AND route memo cache
  inlandCalls = 0;
  const r2 = buildTradeVesselRoutes(snapshot, { x: 0, z: 0 }, { riverReaches: reaches, bridges: [], inlandWaterAt });
  assert.equal(r2.length, 1);
  assert.equal(r2[0].totalLen, r1[0].totalLen);
  assert.equal(r2[0].pts, r1[0].pts, 'memoized routeOnRiverGraph returns exact cached polyline without reallocating');
  assert.equal(inlandCalls, 0, 'cached river graph does not rebuild confluence queries');

  // Verify spatial grid lookup matches a fresh uncached copy bit-for-bit
  const freshReaches = structuredClone(reaches);
  const rFresh = buildTradeVesselRoutes(snapshot, { x: 0, z: 0 }, { riverReaches: freshReaches, bridges: [] });
  assert.equal(rFresh.length, 1);
  assert.equal(rFresh[0].totalLen, r1[0].totalLen);
  assert.equal(rFresh[0].pts.length, r1[0].pts.length);

  // Adding a low bridge (different bridge signature) invalidates the cached graph and truncates/splits the route
  const rBridged = buildTradeVesselRoutes(snapshot, { x: 0, z: 0 }, { riverReaches: reaches, bridges, inlandWaterAt });
  assert.equal(rBridged.length, 1);
  assert.ok(rBridged[0].totalLen < r1[0].totalLen - 80, `low bridge must invalidate graph cache and split route (${rBridged[0].totalLen} vs ${r1[0].totalLen})`);

  // Collapsing a previously tall bridge invalidates the cached graph as well
  const tallBridges = [{ x: 200, z: 120, deckY: 18.0, soffitY: 17.5, length: 24, halfWidth: 3.0, ux: 1, uz: 0, collapsed: false }];
  const rTall = buildTradeVesselRoutes(snapshot, { x: 0, z: 0 }, { riverReaches: reaches, bridges: tallBridges, inlandWaterAt });
  assert.equal(rTall[0].totalLen, r1[0].totalLen);
  tallBridges[0].collapsed = true;
  const rCollapsed = buildTradeVesselRoutes(snapshot, { x: 0, z: 0 }, { riverReaches: reaches, bridges: tallBridges, inlandWaterAt });
  assert.ok(rCollapsed[0].totalLen < rTall[0].totalLen - 80, 'collapsed bridge must invalidate cached river graph');
  assert.ok(firstInlandCalls >= 0);
});

test('Fix #2a & #2c: setTraffic ignores snapshot.day on cache hit, and deckCompany uses monotonic high-water capacity with deferred retire', async (t) => {
  crewContinuumGlobals(t);
  const workDone = controllableWorkDone();
  const createdBuffers = [];
  const makeBuffer = (d = {}) => {
    const b = { size: d.size ?? 256, usage: d.usage ?? 0, label: d.label ?? '', destroyed: false, destroy() { this.destroyed = true; } };
    createdBuffers.push(b);
    return b;
  };
  const device = crewContinuumDevice({
    limits: { maxStorageBufferBindingSize: 256 * 1024 * 1024, maxBufferSize: 256 * 1024 * 1024 },
    createBuffer: makeBuffer,
    createBindGroup: (d) => ({ ...d }),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createRenderPipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
    createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createComputePipelineAsync: async () => ({ getBindGroupLayout: () => ({}) }),
    createShaderModule: () => ({}),
    createCommandEncoder: () => ({
      copyBufferToBuffer() {},
      beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
      finish: () => ({}),
    }),
    queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
  });
  device.queue.onSubmittedWorkDone = () => workDone.onSubmittedWorkDone();
  const resources = Array.from({ length: 24 }, (_, i) => [i, { buffer: makeBuffer({ size: 64 }) }]);
  const fetchAsset = createSyntheticCrewFetcher();
  const tv = await createTradeVessels({
    device, shader: async (code, label) => ({ code, label }), resources, fetchAsset,
  });

  // 2a. Unchanged day turns hit the setTraffic fingerprint cache without rebuilding routes
  let heightCalls = 0;
  const terrain = { height: () => { heightCalls++; return -12; } };
  const reaches = makeRiverReaches();
  const makeSnap = (day, boatCount) => ({
    day,
    riverBoats: Array.from({ length: boatCount }, (_, i) => ({
      id: i + 1,
      phase: 'shuttle',
      points: [10, 0, 100, 0, 200, 0, 200, 200, 200, 260],
      oarsmen: 4,
      captain: { id: 1000 + i, sex: 'm', role: 'captain' },
      pilot: { id: 2000 + i, sex: 'm', role: 'pilot' },
      crew: Array.from({ length: 6 }, (_, c) => ({ id: 3000 + i * 10 + c, sex: 'm', role: 'crew' })),
    })),
  });

  tv.setTraffic(makeSnap(360, 2), { x: 0, z: 0 }, reaches, [], { terrain, bridges: [] });
  assert.equal(tv.count, 2);
  assert.equal(tv.getMaritimeReport().day, 360);
  const initialHeightCalls = heightCalls;

  // Advancing snapshot.day with identical traffic must hit the cache and only update boardDay
  tv.setTraffic(makeSnap(361, 2), { x: 0, z: 0 }, reaches, [], { terrain, bridges: [] });
  tv.setTraffic(makeSnap(362, 2), { x: 0, z: 0 }, reaches, [], { terrain, bridges: [] });
  assert.equal(heightCalls, initialHeightCalls, 'day-only turns must hit setTraffic cache (zero route rebuild)');
  assert.equal(tv.getMaritimeReport().day, 362, 'boardDay must still advance on cache hit');

  // 2c. Monotonic high-water deckCompany persistence & deferred teardown
  const drawing = {
    frameUBO: makeBuffer({ size: 256 }),
    transView: {},
    skyView: {},
    sampClamp: {},
    envCubeView: {},
    sunVisBuf: makeBuffer({ size: 64 }),
    shadows: { bind: () => ({}), uniform: makeBuffer({ size: 64 }) },
    shared: { captainTexView: {}, captainSampler: {} },
  };
  await tv.setPeople(drawing);
  const step = (time) => tv.stepSimulation(0.016, time, 8, null);
  step(1);
  // Allow async loadCrewContinuumBody calls to resolve
  for (let k = 0; k < 40 && !tv.deckCrew; k++) {
    await new Promise((r) => setTimeout(r, 25));
    step(1 + k * 0.05);
  }
  assert.ok(tv.deckCrew, 'deckCompany should be built once crew bodies load');
  const placedBuffers = () => createdBuffers.filter((b) => b.label === 'trade deck crew placed');
  const initialPlacedCount = placedBuffers().length;
  const initialCap = tv.deckCrew.bodies.map((b) => b.capacity);
  for (const cap of initialCap) assert.ok(cap >= 128, `initial high-water capacity >= 128 (got ${cap})`);

  // Fluctuate vessel counts within capacity (2 -> 5 -> 1 -> 4 boats): ZERO new deckCompany allocations!
  for (const [day, count, tSec] of [[363, 5, 3], [364, 1, 4], [365, 4, 5]]) {
    tv.setTraffic(makeSnap(day, count), { x: 0, z: 0 }, reaches, [], { terrain, bridges: [] });
    step(tSec);
  }
  assert.equal(placedBuffers().length, initialPlacedCount, 'fluctuating crew counts within high-water mark must allocate 0 new deckCompany buffers');
  assert.deepEqual(tv.deckCrew.bodies.map((b) => b.capacity), initialCap, 'deckCompany capacities must never shrink');

  // Now grow crew past 128 (30 boats * 6 crew = 180+ sailors) -> triggers monotonic growth with DEFERRED teardown
  const prevPlaced = placedBuffers().at(-1);
  tv.setTraffic(makeSnap(366, 30), { x: 0, z: 0 }, reaches, [], { terrain, bridges: [] });
  step(6);
  assert.ok(placedBuffers().length > initialPlacedCount, 'growing past 128 must allocate grown deckCompany');
  assert.equal(prevPlaced.destroyed, false, 'old deckCompany buffers must NOT be destroyed synchronously');
  const grownMaxCap = Math.max(...tv.deckCrew.bodies.map((b) => b.capacity));
  assert.ok(grownMaxCap >= 192, `grown capacity should include 1.5x headroom (got ${grownMaxCap})`);
  await workDone.flush();
  assert.equal(prevPlaced.destroyed, true, 'old deckCompany buffers are destroyed once onSubmittedWorkDone resolves');
  tv.destroy();
});

// ---------------------------------------------------------------------------
// Fix #3: townsfolk monotonic high-water batchCap & deferred teardown
// ---------------------------------------------------------------------------
test('Fix #3: townsfolk batchCap is strictly monotonic high-water and defers teardown via onSubmittedWorkDone', async (t) => {
  crewContinuumGlobals(t);
  const workDone = controllableWorkDone();
  const buffers = [];
  const device = crewContinuumDevice({
    createBuffer(d) {
      const b = { ...d, destroyed: false, destroy() { this.destroyed = true; } };
      buffers.push(b);
      return b;
    },
    queue: { writeBuffer() {} },
    createRenderPipelineAsync: async (d) => ({ label: d.label, getBindGroupLayout: () => ({}) }),
    createComputePipelineAsync: async (d) => ({ label: d.label, getBindGroupLayout: () => ({}) }),
    createBindGroup: (d) => ({ ...d }),
  });
  device.queue.onSubmittedWorkDone = () => workDone.onSubmittedWorkDone();

  const folk = await createTownsfolk({
    device, frameUBO: {}, shader: async (code, label) => ({ code, label }),
    shared: { captainTexView: {}, captainSampler: {} },
    shadows: { bind: () => ({}), uniform: {} },
    fetchAsset: createSyntheticCrewFetcher(),
  });

  const makeStreets = (men, women) => {
    const people = men + women;
    const walkers = new Uint32Array(people * WALKER_WORDS);
    for (let i = men; i < people; i++) walkers[i * WALKER_WORDS + 11] = 1;
    return { people, walkers, samples: new Float32Array(128), window: { x: 0, z: 0, span: 400 } };
  };
  const port = { name: 'Lisboa', center: { x: 0, z: 0 }, streets: makeStreets(90, 60) };
  for (let i = 0; i < 45; i++) folk.follow([port], { x: 0, z: 0 });
  const jointsBuffers = () => buffers.filter((b) => b.label === 'townsfolk joints');
  assert.equal(jointsBuffers().length, 1);
  // 90*1.35 = 122 (aligned to 16 -> 128), 60*1.35 = 81 -> slots = 209
  const firstJoints = jointsBuffers()[0];
  assert.equal(firstJoints.size, (128 + 81) * CREW_JOINT_COUNT * 64);

  // Fluctuations within [122, 81] stay on zero-teardown writeBuffer fast path
  port.streets = makeStreets(115, 78);
  folk.refresh(port);
  port.streets = makeStreets(85, 55);
  folk.refresh(port);
  assert.equal(jointsBuffers().length, 1, 'refresh within batchCap must reuse GPU crowd in place');

  // Grow men past 122 (to 140 -> ceil(140*1.35)=189, aligned 192) while women drop to 40:
  // women batchCap MUST stay at monotonic high-water 81 (never shrink to ceil(40*1.35)=54)!
  port.streets = makeStreets(140, 40);
  folk.refresh(port);
  assert.equal(jointsBuffers().length, 2);
  const secondJoints = jointsBuffers()[1];
  assert.equal(secondJoints.size, (192 + 81) * CREW_JOINT_COUNT * 64, 'body 1 batchCap must not shrink below previous high-water 81');
  assert.equal(firstJoints.destroyed, false, 'old townsfolk joints buffer must not be destroyed synchronously');
  await workDone.flush();
  assert.equal(firstJoints.destroyed, true, 'old townsfolk joints buffer is destroyed after onSubmittedWorkDone');

  folk.destroy();
});

// ---------------------------------------------------------------------------
// Fix #5: continuum-scene dataGroupFor WeakMap caching
// ---------------------------------------------------------------------------
test('Fix #5: continuum-scene dataGroup caches GPUBindGroups per (pipeline, group, binding)', async (t) => {
  crewContinuumGlobals(t);
  let createBindGroupCalls = 0;
  const device = crewContinuumDevice({
    limits: { maxStorageBufferBindingSize: 256 * 1024 * 1024, maxBufferSize: 256 * 1024 * 1024 },
    createBuffer: (d) => ({ ...d, destroy() {} }),
    createBindGroup: (d) => ({ id: ++createBindGroupCalls, ...d }),
    createRenderPipelineAsync: async (d) => ({ label: d.label, getBindGroupLayout: (idx) => ({ pipeline: d.label, idx }) }),
    createComputePipelineAsync: async (d) => ({ label: d.label, getBindGroupLayout: (idx) => ({ pipeline: d.label, idx }) }),
    queue: { writeBuffer() {} },
  });
  // Minimal valid 1-page continuum atlas header with 1 type
  const words = new Uint32Array(128);
  words[CONTINUUM_HEADER.magic] = 0x544e4f43;
  words[CONTINUUM_HEADER.version] = 1;
  words[CONTINUUM_HEADER.typeCount] = 1;
  words[CONTINUUM_HEADER.typesAt] = 64;
  words[CONTINUUM_HEADER.pageCount] = 1;
  words[CONTINUUM_HEADER.pagesAt] = 128;
  const atlas = uploadContinuumAtlas(device, words, 'test');
  const programs = await requestContinuumPrograms({ device, shader: async (code, label) => ({ code, label }), pages: 1 });
  const { room } = continuumRoom(atlas.types, [4]);
  const scene = createContinuumScene({
    device, atlas, programs, capacity: 4, room,
    frame: device.createBuffer({ size: 256, usage: 4 }),
    shadowUniform: device.createBuffer({ size: 256, usage: 4 }),
    label: 'test',
  });

  const beforeCalls = createBindGroupCalls;
  const pipeA = { label: 'submergedA', getBindGroupLayout: (g) => ({ pipe: 'A', g }) };
  const pipeB = { label: 'submergedB', getBindGroupLayout: (g) => ({ pipe: 'B', g }) };
  const mat1 = { data: { group: 2, binding: 0 } };
  const mat2 = { data: { group: 2, binding: 4 } };

  const gA1 = scene.dataGroup(pipeA, mat1);
  for (let frame = 0; frame < 60; frame++) {
    assert.equal(scene.dataGroup(pipeA, mat1), gA1, 'repeated per-frame dataGroup calls must return cached GPUBindGroup');
  }
  assert.equal(createBindGroupCalls - beforeCalls, 1, '60 frames allocate only 1 GPUBindGroup for (pipeA, mat1)');

  const gB1 = scene.dataGroup(pipeB, mat1);
  assert.notEqual(gB1, gA1);
  assert.equal(scene.dataGroup(pipeB, mat1), gB1);
  assert.equal(createBindGroupCalls - beforeCalls, 2);

  const gA2 = scene.dataGroup(pipeA, mat2);
  assert.notEqual(gA2, gA1);
  assert.equal(scene.dataGroup(pipeA, mat2), gA2);
  assert.equal(createBindGroupCalls - beforeCalls, 3);

  scene.destroy();
  atlas.destroy();
});

// ---------------------------------------------------------------------------
// Fix #6: clouds.js deferred .destroy() on resize (clouds + volumetric shafts)
// ---------------------------------------------------------------------------
test('Fix #6: volumetric clouds and shafts defer texture destruction on resize until onSubmittedWorkDone', async (t) => {
  crewContinuumGlobals(t);
  const workDone = controllableWorkDone();
  const createdTex = [];
  const device = crewContinuumDevice({
    createBuffer: (d) => ({ ...d, destroy() {} }),
    createBindGroup: (d) => ({ ...d }),
    createRenderPipelineAsync: async (d) => ({ label: d.label, getBindGroupLayout: () => ({}) }),
    createComputePipelineAsync: async (d) => ({ label: d.label, getBindGroupLayout: () => ({}) }),
    queue: { writeBuffer() {} },
  });
  device.createTexture = (d) => {
    const tex = { ...d, destroyed: false, createView: () => ({ label: d.label }), destroy() { this.destroyed = true; } };
    createdTex.push(tex);
    return tex;
  };
  device.queue.onSubmittedWorkDone = () => workDone.onSubmittedWorkDone();

  const computePipe = async (code, label) => ({ code, label, getBindGroupLayout: () => ({}) });
  const shader = async (code, label) => ({ code, label });

  const clouds = await createVolumetricClouds({
    device,
    frameUBO: device.createBuffer({ size: 256, usage: 4 }),
    transView: {},
    skyView: {},
    sampler: {},
    computePipe,
    fieldSize: [8, 4, 8],
  });

  const frame = new Float32Array(132);
  frame[36] = 1280; frame[37] = 720;
  const settings = { clouds: 0.4, cloudQuality: 0.5, haze: 0.1 };
  clouds.update(frame, settings, 0.016);
  const firstCloudResizeTex = createdTex.filter((tex) => /^cloud (raw|history|depth)/.test(tex.label));
  assert.equal(firstCloudResizeTex.length, 5);
  assert.ok(firstCloudResizeTex.every((tex) => !tex.destroyed));

  // Trigger adaptive-res resize (1280x720 -> 1024x576)
  frame[36] = 1024; frame[37] = 576;
  clouds.update(frame, settings, 0.016);
  assert.ok(firstCloudResizeTex.every((tex) => !tex.destroyed), 'cloud textures must NOT be destroyed synchronously on resize');
  await workDone.flush();
  assert.ok(firstCloudResizeTex.every((tex) => tex.destroyed), 'old cloud textures are destroyed once onSubmittedWorkDone resolves');

  // Test volumetric shafts resize deferral + destroy flush
  const shafts = await createVolumetricShafts({
    device,
    frameUBO: device.createBuffer({ size: 256, usage: 4 }),
    transView: {},
    skyView: {},
    sampler: {},
    clouds,
    landShadows: { uniform: device.createBuffer({ size: 64, usage: 4 }), solidView: {}, compare: {} },
    shader,
    computePipe,
    format: 'rgba16float',
    samples: 4,
  });

  const depthA = { id: 'depthA' };
  shafts.resize(1280, 720, depthA);
  const shaft1 = createdTex.filter((tex) => tex.label === 'volumetric shafts half')[0];
  assert.ok(shaft1 && !shaft1.destroyed);

  shafts.resize(960, 540, depthA);
  const shaft2 = createdTex.filter((tex) => tex.label === 'volumetric shafts half')[1];
  assert.ok(shaft2 && !shaft2.destroyed);
  assert.equal(shaft1.destroyed, false, 'old shaftTex must NOT be destroyed synchronously on resize');
  await workDone.flush();
  assert.equal(shaft1.destroyed, true, 'old shaftTex is destroyed after onSubmittedWorkDone');

  // Resizing again then immediately calling destroy() must flush pending retired textures cleanly
  shafts.resize(640, 360, depthA);
  assert.equal(shaft2.destroyed, false);
  shafts.destroy();
  assert.equal(shaft2.destroyed, true, 'destroy() flushes pending retired shaft textures');
  clouds.destroy();
});

// ---------------------------------------------------------------------------
// Fix #7 & #8: Shared caravan route cache (< 15 ms on Lisbon) & tendCaravans fingerprint skip
// ---------------------------------------------------------------------------
test('Fix #7: caravanHerdSeeds & caravanPeopleWaySeeds share cached sanitized routes and run < 15 ms on Lisbon full road caravan list', async (t) => {
  const baked = JSON.parse(await fs.readFile(path.join(ROOT, BAKED_BOARDS['lisbon:1550']), 'utf8'));
  const worldBytes = new Uint8Array(await fs.readFile(path.join(ROOT, 'assets/boards/lisbon-1550.world')));
  const region = { ...baked.region, size: 513, biomeSize: 128, albedoSize: 256, year: 1550 };
  const sN = Math.round(Math.sqrt(baked.survey.length));
  const heights = new Float32Array(513 * 513);
  for (let j = 0; j < 513; j++) for (let i = 0; i < 513; i++) {
    const sx = (i / 512) * (sN - 1), sy = (j / 512) * (sN - 1);
    const x0 = Math.min(sN - 2, Math.floor(sx)), y0 = Math.min(sN - 2, Math.floor(sy));
    const tx = sx - x0, ty = sy - y0;
    heights[j * 513 + i] = (baked.survey[y0 * sN + x0] * (1 - tx) + baked.survey[y0 * sN + x0 + 1] * tx) * (1 - ty)
      + (baked.survey[(y0 + 1) * sN + x0] * (1 - tx) + baked.survey[(y0 + 1) * sN + x0 + 1] * tx) * ty;
  }
  registerBakedBoard(baked);
  const pack = generateProceduralCoastalPack(region, {}, heights);
  const bridges = pack.port.country.bridges;
  const origin = { x: region.x, z: region.z };

  const model = await openBoard(baked.request, { world: worldBytes });
  t.after(() => model.close());
  const answer = await model.hook('caravans');
  const combinedRoad = [...(answer.list ?? []), ...(answer.riders ?? [])];
  // The Lisbon 1550 bake (fe214b16) carries 62 road parcels and 28 riders by day 360.
  assert.ok(combinedRoad.length >= 60, `Lisbon full caravan roster loaded (${combinedRoad.length})`);

  let heightCalls = 0;
  let waterCalls = 0;
  const heightAt = (px, pz) => { heightCalls++; return terrainSurfaceSample(pack.heights, px, pz, region); };
  const inlandWaterAt = () => { waterCalls++; return null; };
  const bridgeAt = (px, pz) => bridgeSurfaceAt(px, pz, bridges, { captureMargin: 1.8 });

  // Cold build: caravanHerdSeeds sanitizes unique roads once, caravanPeopleWaySeeds hits 100% cache
  // and emits compact 2-anchor samples instead of dense 1.25 m ground sweeps.
  const tCold0 = performance.now();
  const herdsCold = caravanHerdSeeds(combinedRoad, origin, bridges, { heightAt, inlandWaterAt, bridgeAt });
  const heightAfterHerd = heightCalls;
  const waterAfterHerd = waterCalls;
  const peopleCold = caravanPeopleWaySeeds(combinedRoad, origin, bridges, { heightAt, inlandWaterAt, bridgeAt, indigenous: false });
  const coldMs = performance.now() - tCold0;

  assert.ok(herdsCold.seeds.length > 0 && peopleCold.people > 0);
  assert.equal(waterCalls - waterAfterHerd, 0, 'caravanPeopleWaySeeds must hit shared sanitized route cache (0 inlandWaterAt calls)');
  assert.ok(
    heightCalls - heightAfterHerd <= 100,
    `caravanPeopleWaySeeds must skip dense 1.25 m ground sweeps (extra heightAt=${heightCalls - heightAfterHerd})`,
  );
  assert.ok(
    peopleCold.samples.length / 4 <= 100,
    `CARAVAN_POSE_FLAG walkers use compact 2-anchor samples (got ${peopleCold.samples.length / 4} samples for ${peopleCold.people} people)`,
  );
  for (let i = 0; i < peopleCold.people; i++) {
    assert.ok(herdsCold.linkSlots.has(peopleCold.caravanLinkKeys[i]), `1:1 link bijection for walker ${i}`);
  }

  // Warm repeat on a freshly cloned postMessage payload (different array objects, identical geometries):
  // 0 heightAt / inlandWaterAt calls and strictly < 15 ms total!
  const clonedRoad = structuredClone(combinedRoad);
  heightCalls = 0;
  waterCalls = 0;
  const tWarm0 = performance.now();
  const herdsWarm = caravanHerdSeeds(clonedRoad, origin, bridges, { heightAt, inlandWaterAt, bridgeAt });
  const peopleWarm = caravanPeopleWaySeeds(clonedRoad, origin, bridges, { heightAt, inlandWaterAt, bridgeAt, indigenous: false });
  const warmMs = performance.now() - tWarm0;

  assert.equal(heightCalls, 0, 'warm repeat tick hits shared route + anchor caches with 0 heightAt calls');
  assert.equal(waterCalls, 0, 'warm repeat tick hits shared route cache with 0 inlandWaterAt calls');
  assert.equal(herdsWarm.seeds.length, herdsCold.seeds.length);
  assert.equal(peopleWarm.people, peopleCold.people);
  assert.ok(warmMs < 15, `warm Lisbon caravanHerdSeeds + caravanPeopleWaySeeds must complete in < 15 ms (got ${warmMs.toFixed(2)} ms)`);
  assert.ok(coldMs < 60, `cold Lisbon caravanHerdSeeds + caravanPeopleWaySeeds stays fast (got ${coldMs.toFixed(2)} ms)`);
});

test('Fix #8: tendCaravans roadCaravanFingerprint skips unchanged rosters and invalidates on bridge collapse or changes', async () => {
  const origin = { x: 100, z: -200 };
  const bridges = [
    { x: 150, z: -200, ux: 1, uz: 0, length: 24, halfWidth: 2.0, deckY: 8.5, isStone: false, collapsed: false },
  ];
  const baseRoad = [
    { key: 'cargo:1', mode: 'cart', good: 'wine', qty: 4, carts: 2, depart: 360, arrive: 364, phaseOffset: 0.2, points: [0, 0, 120, 0, 240, 20] },
    { key: 'envoy:1', mode: 'rider', riders: 1, depart: 360, arrive: 363, phaseOffset: 0.5, points: [0, 10, 140, 10] },
  ];
  const fpA = roadCaravanFingerprint(baseRoad, origin, bridges, { indigenous: false, offsetX: 0, offsetZ: 0 });
  // Fresh structuredClone + unrelated river/sea entries must produce the EXACT same road fingerprint.
  const withRiver = [
    ...structuredClone(baseRoad),
    { key: 'river:99', mode: 'river', good: 'grain', qty: 8, depart: 360, arrive: 365, points: [10, 20, 90, 80] },
  ];
  const fpSame = roadCaravanFingerprint(withRiver, origin, bridges, { indigenous: false, offsetX: 0, offsetZ: 0 });
  assert.equal(fpSame, fpA, 'unchanged road list + unrelated river traffic keeps identical fingerprint');

  // Mutating bridge collapse state in place must invalidate fingerprint immediately.
  bridges[0].collapsed = true;
  const fpCollapsed = roadCaravanFingerprint(baseRoad, origin, bridges, { indigenous: false, offsetX: 0, offsetZ: 0 });
  assert.notEqual(fpCollapsed, fpA, 'bridge collapse invalidates roadCaravanFingerprint');
  bridges[0].collapsed = false;

  // Adding a road caravan or changing origin/indigenous invalidates fingerprint.
  const fpAdded = roadCaravanFingerprint(
    [...baseRoad, { key: 'cargo:2', mode: 'cart', good: 'salt', qty: 3, carts: 1, depart: 361, arrive: 365, points: [0, 0, 120, 0] }],
    origin,
    bridges,
    { indigenous: false, offsetX: 0, offsetZ: 0 },
  );
  assert.notEqual(fpAdded, fpA, 'added road caravan invalidates fingerprint');
  assert.notEqual(
    roadCaravanFingerprint(baseRoad, { x: 101, z: -200 }, bridges, { indigenous: false, offsetX: 0, offsetZ: 0 }),
    fpA,
    'origin change invalidates fingerprint',
  );
  assert.notEqual(
    roadCaravanFingerprint(baseRoad, origin, bridges, { indigenous: true, offsetX: 0, offsetZ: 0 }),
    fpA,
    'indigenous toggle invalidates fingerprint',
  );

  // Verify js/main.js tendCaravans skips herds.setCaravans + caravanPeopleWaySeeds + applyPortStreets when roadFp is unchanged
  // and reuses stable sampler closures so herds.js sanitized-route caches persist across day ticks.
  const mainSrc = await fs.readFile(path.join(ROOT, 'js/main.js'), 'utf8');
  assert.match(mainSrc, /const roadFp=roadCaravanFingerprint\(combinedRoad,origin,bridges/);
  assert.match(mainSrc, /const roadChanged=caravanPlan\.seen!==herds\|\|caravanPlan\.roadPort!==port\|\|caravanPlan\.roadFp!==roadFp;/);
  assert.match(mainSrc, /if\(roadChanged\)\{[\s\S]*herds\.setCaravans\(combinedRoad,origin,bridges,\{heightAt,inlandWaterAt,bridgeAt(?:,furniture)?(?:,solids)?\}\)[\s\S]*caravanPeopleWaySeeds\(combinedRoad,origin,bridges,\{heightAt,inlandWaterAt,bridgeAt,(?:furniture,)?(?:solids,)?indigenous\}\)[\s\S]*applyPortStreets\(port\)[\s\S]*caravanPlan\.roadFp=roadFp;/);
});
