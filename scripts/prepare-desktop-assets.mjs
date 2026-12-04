#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Pre-unpacks desktop continuum `.gz` atlases from docs/assets/ into desktop/raw-assets/<hash16>.raw
// and writes raw-index.json with verified SHA-256 digests so the packaged desktop app streams
// uncompressed geometry straight off SSD with zero gunzip and zero SHA-256 hashing on boot.
//
// Usage:
//   node scripts/prepare-desktop-assets.mjs           # unpack desktop atlases only (skip mobile-continuum)
//   node scripts/prepare-desktop-assets.mjs --all     # unpack all continuum atlases
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docsDir = path.join(root, 'docs');
const rawDir = path.join(root, 'desktop', 'raw-assets');
const includeAll = process.argv.includes('--all');

const manifestPath = path.join(docsDir, 'assets-manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error('Missing docs/assets-manifest.json — run `npm run build` first.');
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
fs.mkdirSync(rawDir, { recursive: true });
const indexPath = path.join(rawDir, 'raw-index.json');
const rawIndex = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, 'utf8')) : {};

const HASH_RE = /\.([0-9a-f]{16})\.gz$/i;
const targets = Object.entries(manifest).filter(([src, rec]) => {
  if (!rec?.url?.endsWith('.gz')) return false;
  if (!src.endsWith('/atlas.bin.gz')) return false;
  if (!includeAll && src.startsWith('assets/mobile-continuum/')) return false;
  return HASH_RE.test(rec.url);
});

const keepHashes = new Set();
let unpacked = 0, skipped = 0, totalRawBytes = 0;

for (const [src, rec] of targets) {
  const hash = HASH_RE.exec(rec.url)[1].toLowerCase();
  keepHashes.add(hash);
  const outPath = path.join(rawDir, `${hash}.raw`);
  const existing = rawIndex[hash];
  if (existing && fs.existsSync(outPath) && fs.statSync(outPath).size === existing.bytes) {
    skipped++;
    totalRawBytes += existing.bytes;
    continue;
  }
  const gzPath = path.join(docsDir, rec.url);
  const tmpPath = `${outPath}.tmp`;
  const hasher = createHash('sha256');
  let bytes = 0;
  const gunzip = createGunzip();
  gunzip.on('data', (chunk) => {
    bytes += chunk.byteLength;
    hasher.update(chunk);
  });
  await pipeline(fs.createReadStream(gzPath), gunzip, fs.createWriteStream(tmpPath));
  const sha256 = hasher.digest('hex');

  // Cross-check against the paired manifest.json receipt if present.
  const pairManifestSrc = src.replace(/atlas\.bin\.gz$/, 'manifest.json');
  const pairRec = manifest[pairManifestSrc];
  if (pairRec) {
    const pairJson = JSON.parse(fs.readFileSync(path.join(docsDir, pairRec.url), 'utf8'));
    if (pairJson?.atlas?.sha256 && pairJson.atlas.sha256 !== sha256) {
      fs.unlinkSync(tmpPath);
      throw new Error(`SHA-256 mismatch while unpacking ${src}`);
    }
    if (pairJson?.atlas?.bytes && pairJson.atlas.bytes !== bytes) {
      fs.unlinkSync(tmpPath);
      throw new Error(`Byte size mismatch while unpacking ${src}: got ${bytes}, expected ${pairJson.atlas.bytes}`);
    }
  }

  fs.renameSync(tmpPath, outPath);
  rawIndex[hash] = { source: src, bytes, sha256 };
  unpacked++;
  totalRawBytes += bytes;
  console.log(`unpacked ${src} -> ${hash}.raw (${(bytes / 1048576).toFixed(1)} MiB)`);
}

// Prune stale .raw files no longer referenced by current docs/assets-manifest.json.
for (const entry of fs.readdirSync(rawDir)) {
  const m = /^([0-9a-f]{16})\.raw$/.exec(entry);
  if (m && !keepHashes.has(m[1])) {
    fs.unlinkSync(path.join(rawDir, entry));
    delete rawIndex[m[1]];
  }
}

fs.writeFileSync(indexPath, JSON.stringify(rawIndex, null, 2) + '\n');
console.log(`Desktop raw SSD cache ready: ${unpacked} unpacked, ${skipped} reused, ${(totalRawBytes / 1048576).toFixed(1)} MiB total in desktop/raw-assets/`);
