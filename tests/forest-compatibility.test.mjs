import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { continuumAtlasFitsDevice } from '../js/continuum-format.js';
import { preflightForestContinuum, PORTUGAL_FOREST_CONTINUUM_ASSETS, NORTHERN_FOREST_CONTINUUM_ASSETS, PORTUGAL_FOREST_CONTINUUM_MOBILE_ASSETS, NORTHERN_FOREST_CONTINUUM_MOBILE_ASSETS } from '../js/forest-continuum.js';
import { selectForestContinuumPlan } from '../js/forest-scenery.js';
import { acquireManagedResource, managedResourceKeys } from '../js/gpu-program-cache.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const MiB = 1024 * 1024;

function makeMockDevice(storageMiB, bufferMiB = storageMiB) {
  let workDoneCalls = 0;
  return {
    limits: {
      maxStorageBufferBindingSize: storageMiB * MiB,
      maxBufferSize: bufferMiB * MiB,
    },
    queue: {
      onSubmittedWorkDone: async () => { workDoneCalls++; },
    },
    get workDoneCalls() { return workDoneCalls; },
  };
}

function makeDiskFetcher(fetchedPaths) {
  return async (assetPath) => {
    fetchedPaths.push(assetPath);
    if (assetPath.endsWith('.bin.gz')) {
      throw Error(`Unexpected full binary download during preflight: ${assetPath}`);
    }
    const full = path.join(REPO_ROOT, assetPath);
    const text = await fs.readFile(full, 'utf8');
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  };
}

test('continuumAtlasFitsDevice checks both maxStorageBufferBindingSize and maxBufferSize with power-of-two pages and cone words', () => {
  // 256 MiB storage + 512 MiB buffer => page size 256 MiB => 4 pages = 1024 MiB cap
  const asym1 = continuumAtlasFitsDevice(makeMockDevice(256, 512), { words: 271_112_268, clusters: 245_311, needsCones: false });
  assert.equal(asym1.fits, false);
  assert.equal(asym1.pageBytes, 256 * MiB);
  assert.equal(asym1.pagesNeeded, 5);

  // 512 MiB storage + 256 MiB buffer => maxBufferSize limits page to 256 MiB => 5 pages > 4
  const asym2 = continuumAtlasFitsDevice(makeMockDevice(512, 256), { words: 271_112_268, clusters: 245_311, needsCones: false });
  assert.equal(asym2.fits, false);
  assert.equal(asym2.pageBytes, 256 * MiB);
  assert.equal(asym2.pagesNeeded, 5);

  // 384 MiB floors to power-of-two 256 MiB pages => 4 pages = 1024 MiB => Portugal (1034.2 MiB) needs 5 pages
  const floor384 = continuumAtlasFitsDevice(makeMockDevice(384, 384), { words: 271_112_268, clusters: 245_311, needsCones: false });
  assert.equal(floor384.fits, false);
  assert.equal(floor384.pageBytes, 256 * MiB);
  assert.equal(floor384.pagesNeeded, 5);

  // Cones can push a boundary atlas across the 4-page ceiling (1023.5 MiB + 1.0 MiB cones = 1024.5 MiB > 1024 MiB)
  const boundaryWords = Math.floor((1023.5 * MiB) / 4);
  const withoutCones = continuumAtlasFitsDevice(makeMockDevice(256, 256), { words: boundaryWords, clusters: 262_144, needsCones: false });
  const withCones = continuumAtlasFitsDevice(makeMockDevice(256, 256), { words: boundaryWords, clusters: 262_144, needsCones: true });
  assert.equal(withoutCones.fits, true);
  assert.equal(withCones.fits, false);
  assert.equal(withCones.coneWords, 262_144);
});

test('shipped Portugal and Northern forest manifests preflight accurately at 128, 256, 384, and 512 MiB without fetching atlas.bin.gz', async () => {
  const cases = [
    { name: 'portugal', assets: PORTUGAL_FOREST_CONTINUUM_ASSETS, expectedPages: { 128: 9, 256: 5, 384: 5, 512: 3 } },
    { name: 'northern', assets: NORTHERN_FOREST_CONTINUUM_ASSETS, expectedPages: { 128: 12, 256: 6, 384: 6, 512: 3 } },
  ];
  for (const { name, assets, expectedPages } of cases) {
    for (const limitMiB of [128, 256, 384, 512]) {
      const fetched = [];
      const pf = await preflightForestContinuum(makeMockDevice(limitMiB), { assets, fetchAsset: makeDiskFetcher(fetched) });
      assert.deepEqual(fetched, [assets['manifest.json']], `${name} @ ${limitMiB} MiB must only fetch manifest.json`);
      assert.equal(pf.pagesNeeded, expectedPages[limitMiB], `${name} @ ${limitMiB} MiB page count`);
      assert.equal(pf.fits, limitMiB === 512, `${name} @ ${limitMiB} MiB fit expectation`);
      if (!pf.fits) assert.ok(pf.reason && pf.reason.includes('pages'), 'incompatible preflight must explain why');
    }
  }
});

test('selectForestContinuumPlan forces compact across cold, warm-cache, and Electron desktop entry paths at 128, 256, and 384 MiB, and allows full at 512 MiB', async () => {
  const origDesktop = globalThis.__WATERWORLD_DESKTOP__;
  const origCache = globalThis.__WATERWORLD_ASSET_CACHE__;
  const origLocation = globalThis.location;

  const packs = [
    {
      name: 'portugal',
      packManifest: { bake: { pack: 'portugal' }, prototypes: [{ species: 'oak', cohort: 'mature' }] },
      fullAssets: PORTUGAL_FOREST_CONTINUUM_ASSETS,
      compactAssets: PORTUGAL_FOREST_CONTINUUM_MOBILE_ASSETS,
    },
    {
      name: 'northern',
      packManifest: { bake: { pack: 'northern' }, prototypes: [{ species: 'fir' }] },
      fullAssets: NORTHERN_FOREST_CONTINUUM_ASSETS,
      compactAssets: NORTHERN_FOREST_CONTINUUM_MOBILE_ASSETS,
    },
  ];
  const entryPaths = [
    {
      name: 'cold-web',
      setup() {
        globalThis.__WATERWORLD_DESKTOP__ = false;
        globalThis.location = { protocol: 'https:', search: '' };
        globalThis.__WATERWORLD_ASSET_CACHE__ = { hasFastRaw: () => false };
      },
      expect512Progressive: true,
    },
    {
      name: 'warm-cache',
      setup() {
        globalThis.__WATERWORLD_DESKTOP__ = false;
        globalThis.location = { protocol: 'https:', search: '' };
        globalThis.__WATERWORLD_ASSET_CACHE__ = { hasFastRaw: () => true };
      },
      expect512Progressive: false,
    },
    {
      name: 'electron-desktop',
      setup() {
        globalThis.__WATERWORLD_DESKTOP__ = true;
        globalThis.location = { protocol: 'https:', search: '' };
        globalThis.__WATERWORLD_ASSET_CACHE__ = { hasFastRaw: () => false };
      },
      expect512Progressive: false,
    },
  ];

  try {
    for (const pack of packs) {
      for (const entry of entryPaths) {
        entry.setup();
        for (const limitMiB of [128, 256, 384, 512]) {
          const fetched = [];
          const plan = await selectForestContinuumPlan(makeMockDevice(limitMiB), pack.packManifest, {
            isMobile: false,
            fetchAsset: makeDiskFetcher(fetched),
          });
          assert.deepEqual(fetched, [pack.fullAssets['manifest.json']], `${pack.name}/${entry.name}@${limitMiB} must never download atlas.bin.gz during planning`);
          if (limitMiB < 512) {
            assert.equal(plan.fullFits, false, `${pack.name}/${entry.name}@${limitMiB} must reject full`);
            assert.equal(plan.initialAssets, pack.compactAssets, `${pack.name}/${entry.name}@${limitMiB} must select compact`);
            assert.equal(plan.progressive, false, `${pack.name}/${entry.name}@${limitMiB} must not schedule incompatible upgrade`);
            assert.ok(plan.fallbackReason, `${pack.name}/${entry.name}@${limitMiB} must record fallbackReason`);
          } else {
            assert.equal(plan.fullFits, true, `${pack.name}/${entry.name}@512 must fit full`);
            assert.equal(plan.progressive, entry.expect512Progressive, `${pack.name}/${entry.name}@512 progressive flag`);
            assert.equal(plan.initialAssets, entry.expect512Progressive ? pack.compactAssets : pack.fullAssets);
            assert.equal(plan.fallbackReason, null);
          }
        }
      }
    }
  } finally {
    globalThis.__WATERWORLD_DESKTOP__ = origDesktop;
    globalThis.__WATERWORLD_ASSET_CACHE__ = origCache;
    if (origLocation === undefined) delete globalThis.location;
    else globalThis.location = origLocation;
  }
});

test('acquireManagedResource shares concurrent uploads and plateaus GPU memory across repeated region transitions', async () => {
  const device = makeMockDevice(512);
  let liveBytes = 0;
  let peakBytes = 0;
  let uploads = 0;
  let destroys = 0;
  const sizes = { portugal: 1084 * MiB, northern: 1558 * MiB, saba: 257 * MiB };

  const acquireRegion = (region) => acquireManagedResource(
    device,
    `forest ${region}`,
    async () => {
      uploads++;
      const bytes = sizes[region];
      liveBytes += bytes;
      peakBytes = Math.max(peakBytes, liveBytes);
      return { region, bytes, destroyed: false };
    },
    (val) => {
      if (!val.destroyed) {
        val.destroyed = true;
        destroys++;
        liveBytes -= val.bytes;
      }
    },
  );

  // Two concurrent holders of Portugal share a single GPU allocation.
  const [h1, h2] = await Promise.all([acquireRegion('portugal'), acquireRegion('portugal')]);
  assert.equal(uploads, 1);
  assert.equal(liveBytes, sizes.portugal);
  h1.release();
  await Promise.resolve();
  assert.equal(liveBytes, sizes.portugal, 'still held by second owner');
  h2.release();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(liveBytes, 0, 'evicted once last owner released');
  assert.deepEqual(managedResourceKeys(device), []);

  // Repeated transitions Portugal -> Northern -> Saba -> Portugal -> Northern plateau memory cleanly.
  const sequence = ['portugal', 'northern', 'saba', 'portugal', 'northern', 'portugal'];
  let active = null;
  for (const region of sequence) {
    const prev = active;
    active = await acquireRegion(region);
    prev?.release();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(liveBytes, sizes[region], `live bytes must equal only active region ${region}`);
    assert.deepEqual(managedResourceKeys(device), [`forest ${region}`]);
  }
  active.release();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(liveBytes, 0);
  assert.equal(destroys, uploads);
  assert.ok(peakBytes <= sizes.portugal + sizes.northern, 'peak memory bounded to at most one handoff pair');
});
