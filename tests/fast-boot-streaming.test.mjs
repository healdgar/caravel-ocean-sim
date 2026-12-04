// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { test } from 'node:test';
import { createPersistentAssetCache } from '../js/asset-cache.js';
import { CONTINUUM_HOPS } from '../js/continuum-core.js';
import {
  CONTINUUM_ATLAS_MAGIC, CONTINUUM_ATLAS_VERSION, CONTINUUM_CHUNK_TRIANGLES, CONTINUUM_CLUSTER_TRIANGLES,
  CONTINUUM_HEADER, CONTINUUM_HEADER_WORDS, loadContinuumAtlas,
} from '../js/continuum-format.js';
import { continuumShouldProgressiveUpgrade, setContinuumDeviceMobile } from '../js/continuum-scene.js';
import { createDesktopAssetServer } from '../desktop/asset-server.mjs';

function makeMinimalAtlas(totalWords = 1024 * 1024 + 64) {
  // >= 4 MiB raw so RAW_OPFS_MIN_BYTES triggers on desktop OPFS.
  const words = new Uint32Array(totalWords);
  words[CONTINUUM_HEADER.magic] = CONTINUUM_ATLAS_MAGIC;
  words[CONTINUUM_HEADER.version] = CONTINUUM_ATLAS_VERSION;
  words[CONTINUUM_HEADER.words] = totalWords;
  words[CONTINUUM_HEADER.hops] = CONTINUUM_HOPS;
  words[CONTINUUM_HEADER.chunkTriangles] = CONTINUUM_CHUNK_TRIANGLES;
  words[CONTINUUM_HEADER.clusterTriangles] = CONTINUUM_CLUSTER_TRIANGLES;
  words[CONTINUUM_HEADER.typeCount] = 0;
  words[CONTINUUM_HEADER.clusterCount] = 0;
  words[CONTINUUM_HEADER.typesAt] = CONTINUUM_HEADER_WORDS;
  words[CONTINUUM_HEADER.clustersAt] = CONTINUUM_HEADER_WORDS;
  words[CONTINUUM_HEADER.verticesAt] = CONTINUUM_HEADER_WORDS;
  words[CONTINUUM_HEADER.indicesAt] = CONTINUUM_HEADER_WORDS;
  words[CONTINUUM_HEADER.farAt] = CONTINUUM_HEADER_WORDS;
  words[CONTINUUM_HEADER.stepsAt] = CONTINUUM_HEADER_WORDS;
  words[CONTINUUM_HEADER.streams] = 0;
  words[CONTINUUM_HEADER.cones] = 0;
  const bytes = new Uint8Array(words.buffer);
  // Add small deterministic payload so gzip actually compresses nicely.
  for (let i = CONTINUUM_HEADER_WORDS; i < CONTINUUM_HEADER_WORDS + 32; i++) words[i] = (i * 2654435761) >>> 0;
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const gz = new Uint8Array(gzipSync(bytes));
  const gzSha = createHash('sha256').update(gz).digest('hex');
  const manifest = {
    atlas: {
      words: totalWords,
      bytes: bytes.byteLength,
      sha256,
      gzip: { file: 'atlas.bin.gz', bytes: gz.byteLength },
    },
  };
  return { words, bytes, sha256, gz, gzSha, manifest };
}

function createMemoryRawBackend() {
  const store = new Map();
  return {
    name: 'opfs',
    store,
    async read(key, expectedBytes, contentType) {
      const bytes = store.get(key);
      if (!bytes || (expectedBytes > 0 && bytes.byteLength !== expectedBytes)) return null;
      return new Response(bytes, {
        status: 200,
        headers: { 'Content-Type': contentType, 'Content-Length': String(bytes.byteLength), 'X-Waterworld-Cache': 'opfs-hit' },
      });
    },
    async writeStream(key, stream, expectedBytes) {
      const chunks = [];
      let written = 0;
      const reader = stream.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value?.byteLength) { chunks.push(value); written += value.byteLength; }
      }
      if (!(written > 0) || (expectedBytes > 0 && written !== expectedBytes)) return 0;
      const out = new Uint8Array(written);
      let off = 0;
      for (const c of chunks) { out.set(c, off); off += c.byteLength; }
      store.set(key, out);
      return written;
    },
    async readBytes(key, expectedBytes) {
      const bytes = store.get(key);
      if (!bytes || (expectedBytes > 0 && bytes.byteLength !== expectedBytes)) return null;
      return new Uint8Array(bytes);
    },
    async writeBytes(key, bytes) {
      store.set(key, new Uint8Array(bytes));
      return bytes.byteLength;
    },
    async list() { return [...store.entries()].map(([key, bytes]) => ({ key, size: bytes.byteLength })); },
    async remove(key) { store.delete(key); },
    async clear() { store.clear(); },
  };
}

test('verified raw OPFS warm cache skips gzip decompression and SHA-256 on repeat loads and evicts both copies', async () => {
  const prevLoc = globalThis.location;
  const prevCache = globalThis.__WATERWORLD_ASSET_CACHE__;
  const prevFetch = globalThis.fetch;
  const prevDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
  const atlas = makeMinimalAtlas(1024 * 1024 + 64);
  const hash16 = atlas.gzSha.slice(0, 16);
  const manifestHash16 = '1111222233334444';
  const manifestText = JSON.stringify(atlas.manifest);
  const manifestUrl = `https://www.sixcailloux.com/waterworld/assets/forest/manifest.${manifestHash16}.json`;
  const atlasUrl = `https://www.sixcailloux.com/waterworld/assets/forest/atlas.bin.${hash16}.gz`;

  let netAtlasFetches = 0;
  let digestCalls = 0;
  const backend = createMemoryRawBackend();

  globalThis.location = { href: 'https://www.sixcailloux.com/waterworld/', origin: 'https://www.sixcailloux.com', protocol: 'https:', search: '' };
  const origFetch = async (url) => {
    const s = String(url);
    if (s === manifestUrl) return new Response(manifestText, { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(manifestText)) } });
    if (s === atlasUrl) {
      netAtlasFetches++;
      return new Response(atlas.gz, { status: 200, headers: { 'Content-Type': 'application/gzip', 'Content-Length': String(atlas.gz.byteLength) } });
    }
    return new Response('missing', { status: 404 });
  };
  const cache = createPersistentAssetCache({
    origFetch,
    assetIndex: { [hash16]: atlas.gz.byteLength, [manifestHash16]: Buffer.byteLength(manifestText) },
    isMobile: false,
    backendPromise: Promise.resolve(backend),
  });
  globalThis.__WATERWORLD_ASSET_CACHE__ = cache;
  globalThis.fetch = cache.fetch;
  globalThis.crypto.subtle.digest = async (...args) => { digestCalls++; return prevDigest(...args); };

  try {
    // 1. Cold load: fetches .gz, gunzips, verifies SHA-256 ONCE, and writes verified raw OPFS copy.
    const r1 = await loadContinuumAtlas({ assets: { 'manifest.json': manifestUrl, 'atlas.bin.gz': atlasUrl }, validate: (m) => m, label: 'test' });
    assert.equal(r1.words.length, atlas.words.length);
    await cache.ready();
    assert.equal(netAtlasFetches, 1, 'cold load fetched .gz once');
    assert.equal(digestCalls, 1, 'cold load ran SHA-256 once');
    assert.equal(cache.hasFastRaw(atlasUrl), true, 'verified raw OPFS entry recorded');
    assert.equal(backend.store.has(`${hash16}.raw`), true, 'raw bytes stored in OPFS');

    // 2. Warm reload: reads .raw directly with ZERO network fetch and ZERO SHA-256!
    const r2 = await loadContinuumAtlas({ assets: { 'manifest.json': manifestUrl, 'atlas.bin.gz': atlasUrl }, validate: (m) => m, label: 'test' });
    assert.equal(r2.words.length, atlas.words.length);
    assert.equal(netAtlasFetches, 1, 'warm load made zero network fetches');
    assert.equal(digestCalls, 1, 'warm load ran zero SHA-256 digests');
    assert.equal(cache.stats.rawHits, 1, 'counted 1 raw OPFS hit');

    // 3. Eviction drops both .gz and .raw copies cleanly.
    await cache.evict(atlasUrl);
    assert.equal(backend.store.has(`${hash16}.gz`), false);
    assert.equal(backend.store.has(`${hash16}.raw`), false);
    assert.equal(cache.hasFastRaw(atlasUrl), false);
  } finally {
    globalThis.crypto.subtle.digest = prevDigest;
    globalThis.fetch = prevFetch;
    if (prevCache === undefined) delete globalThis.__WATERWORLD_ASSET_CACHE__;
    else globalThis.__WATERWORLD_ASSET_CACHE__ = prevCache;
    if (prevLoc === undefined) delete globalThis.location;
    else globalThis.location = prevLoc;
  }
});

test('continuumShouldProgressiveUpgrade gates cold web vs warm OPFS, desktop app, mobile, and URL flags', () => {
  const prevLoc = globalThis.location;
  const prevCache = globalThis.__WATERWORLD_ASSET_CACHE__;
  const prevDesktop = globalThis.__WATERWORLD_DESKTOP__;
  const fakeDevice = { id: 'dev1' };
  const url = 'https://www.sixcailloux.com/waterworld/assets/forest-scenery/portugal/continuum/atlas.bin.c9710a48a8d71d32.gz';
  try {
    globalThis.location = { href: 'https://www.sixcailloux.com/waterworld/', origin: 'https://www.sixcailloux.com', protocol: 'https:', search: '' };
    delete globalThis.__WATERWORLD_DESKTOP__;

    // Without asset cache (synthetic unit test page): false.
    delete globalThis.__WATERWORLD_ASSET_CACHE__;
    assert.equal(continuumShouldProgressiveUpgrade(fakeDevice, url), false);

    // Cold web visit with asset cache (not raw-cached yet): true.
    globalThis.__WATERWORLD_ASSET_CACHE__ = { hasFastRaw: () => false };
    assert.equal(continuumShouldProgressiveUpgrade(fakeDevice, url), true);

    // Warm OPFS raw hit: false (boot full directly off SSD!).
    globalThis.__WATERWORLD_ASSET_CACHE__ = { hasFastRaw: () => true };
    assert.equal(continuumShouldProgressiveUpgrade(fakeDevice, url), false);

    // Desktop Electron app: false (boot full directly off local SSD!).
    globalThis.__WATERWORLD_ASSET_CACHE__ = { hasFastRaw: () => false };
    globalThis.__WATERWORLD_DESKTOP__ = true;
    assert.equal(continuumShouldProgressiveUpgrade(fakeDevice, url), false);
    delete globalThis.__WATERWORLD_DESKTOP__;

    // Mobile device: false (mobile stays compact).
    setContinuumDeviceMobile(fakeDevice, true);
    assert.equal(continuumShouldProgressiveUpgrade(fakeDevice, url), false);
    setContinuumDeviceMobile(fakeDevice, false);

    // Explicit URL opt-out: false.
    globalThis.location = { ...globalThis.location, search: '?fullContinuum=1' };
    assert.equal(continuumShouldProgressiveUpgrade(fakeDevice, url), false);
  } finally {
    if (prevLoc === undefined) delete globalThis.location; else globalThis.location = prevLoc;
    if (prevCache === undefined) delete globalThis.__WATERWORLD_ASSET_CACHE__; else globalThis.__WATERWORLD_ASSET_CACHE__ = prevCache;
    if (prevDesktop === undefined) delete globalThis.__WATERWORLD_DESKTOP__; else globalThis.__WATERWORLD_DESKTOP__ = prevDesktop;
  }
});

test('desktop asset server injects __WATERWORLD_DESKTOP__, lazy-unpacks .gz, and serves raw SSD headers cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-desktop-test-'));
  const docsDir = path.join(tmpDir, 'docs');
  const rawDir = path.join(tmpDir, 'raw');
  const atlasDir = path.join(docsDir, 'assets', 'test-pack');
  fs.mkdirSync(atlasDir, { recursive: true });

  const atlas = makeMinimalAtlas(2048);
  const hash16 = atlas.gzSha.slice(0, 16);
  fs.writeFileSync(path.join(docsDir, 'index.html'), '<!doctype html><html><head></head><body><script type="module">console.log(1)</script></body></html>');
  fs.writeFileSync(path.join(atlasDir, 'manifest.json'), JSON.stringify(atlas.manifest));
  fs.writeFileSync(path.join(atlasDir, `atlas.bin.${hash16}.gz`), atlas.gz);

  const srv = await createDesktopAssetServer({ docsDir, rawDir, lazyUnpack: true });
  try {
    // 1. HTML injects __WATERWORLD_DESKTOP__ = true
    const htmlRes = await fetch(`${srv.origin}/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get('X-Waterworld-Desktop'), '1');
    const htmlText = await htmlRes.text();
    assert.ok(htmlText.includes('window.__WATERWORLD_DESKTOP__=true;'));

    // 2. Path traversal blocked (raw HTTP path bypassing fetch URL normalization)
    const badStatus = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: srv.port, path: '/../package.json' }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    assert.equal(badStatus, 403);

    // 3. First atlas fetch serves .gz and triggers background lazy unpack
    const atlasUrl = `${srv.origin}/assets/test-pack/atlas.bin.${hash16}.gz`;
    const manifestUrl = `${srv.origin}/assets/test-pack/manifest.json`;
    const r1 = await fetch(atlasUrl);
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('X-Waterworld-Raw'), null);
    await r1.arrayBuffer();

    // Wait briefly for lazy unpack to finish writing <hash16>.raw
    for (let i = 0; i < 40 && srv.stats.lazyUnpacks === 0; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(srv.stats.lazyUnpacks, 1, 'lazy unpack completed');

    // 4. Second fetch serves uncompressed raw directly with X-Waterworld-Raw + X-Waterworld-Verified
    const r2 = await fetch(atlasUrl);
    assert.equal(r2.status, 200);
    assert.equal(r2.headers.get('X-Waterworld-Raw'), '1');
    assert.equal(r2.headers.get('X-Waterworld-Verified'), '1');
    const rawBuf = new Uint8Array(await r2.arrayBuffer());
    assert.deepEqual(rawBuf, atlas.bytes);

    // 5. loadContinuumAtlas consumes trusted raw response with zero gunzip & zero SHA-256
    const loaded = await loadContinuumAtlas({
      assets: { 'manifest.json': manifestUrl, 'atlas.bin.gz': atlasUrl },
      validate: (m) => m,
      label: 'desktop-test',
      fetchAsset: fetch,
    });
    assert.equal(loaded.words.length, atlas.words.length);
    assert.equal(srv.stats.rawHits >= 2, true);
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('dead ground-cover meadow packs are pruned from docs/assets-manifest.json', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../docs/assets-manifest.json', import.meta.url), 'utf8'));
  const keys = Object.keys(manifest);
  const dead = keys.filter((k) => k.startsWith('assets/ground-cover/') || /assets\/mobile-continuum\/.*meadow/.test(k));
  assert.deepEqual(dead, [], 'zero dead ground-cover meadow packs published in docs/');
});
