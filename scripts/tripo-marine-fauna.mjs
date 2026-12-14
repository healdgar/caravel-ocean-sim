#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Reconstructs all 12 shallow-water marine fauna species as sculpted HD PBR 3D meshes via Tripo HD v3.1 Ultra
// from canonical Nano Banana 3 studio reference sheets (.tripo/marine-fauna/refs/<key>.png).
//
// Usage:
//   node scripts/tripo-marine-fauna.mjs [--only=blue_tang,giant_clam] [--concurrency=3] [--dry-run] [--force]
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TRIPO_BIN = process.env.TRIPO_BIN || (existsSync('/opt/homebrew/bin/tripo') ? '/opt/homebrew/bin/tripo' : 'tripo');
const BASE_DIR = path.join(ROOT, '.tripo', 'marine-fauna');
const REFS_DIR = path.join(BASE_DIR, 'refs');

const SPECIES = [
  'blue_tang', 'parrotfish', 'sergeant_major', 'sea_bream', 'atlantic_pollock',
  'spiny_lobster', 'atlantic_lobster', 'shore_crab', 'blue_crab',
  'queen_conch', 'giant_clam', 'blue_mussel',
];

const args = process.argv.slice(2);
const option = (name, fallback) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const ONLY = option('only', '');
const MODEL = option('model', 'v3.1-20260211');
const QUALITY = option('quality', 'detailed');
const FACE_LIMIT = Number(option('face-limit', '25000'));
const CONCURRENCY = Math.max(1, Math.min(4, Number(option('concurrency', '3'))));
const DRY_RUN = args.includes('--dry-run');
const FORCE = args.includes('--force');

async function findGlb(dir) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        const sub = await findGlb(full);
        if (sub) return sub;
      } else if (e.name.endsWith('.glb')) {
        return full;
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function runOne(key) {
  const refPath = path.join(REFS_DIR, `${key}.png`);
  if (!existsSync(refPath)) {
    throw new Error(`Missing Nano Banana 3 reference image: ${refPath}`);
  }
  const outDir = path.join(BASE_DIR, key);
  if (!FORCE && !DRY_RUN) {
    const cached = await findGlb(outDir);
    if (cached) {
      const st = await fs.stat(cached);
      if (st.size > 10000) {
        console.log(`  [cache] ${key.padEnd(18)} -> ${path.relative(ROOT, cached)} (${(st.size / 1024).toFixed(0)} KB)`);
        return { key, glb: cached, cached: true };
      }
    }
  }
  await fs.mkdir(outDir, { recursive: true });
  const cliArgs = [
    'make', refPath,
    '--model', MODEL,
    '-p', 'pbr=true',
    '-p', 'texture_quality=standard',
    '-p', `geometry_quality=${QUALITY}`,
    '-p', `face_limit=${FACE_LIMIT}`,
    '-p', 'orientation=align_image',
    '-o', outDir,
    '--timeout', '420',
    '--yes', '--no-open', '--json',
  ];
  if (DRY_RUN) cliArgs.push('--dry-run');
  console.log(`  [start] ${key.padEnd(18)} (${MODEL}, ${QUALITY}, pbr=true, faces<=${FACE_LIMIT})`);
  const t0 = Date.now();
  const { stdout } = await execFileAsync(TRIPO_BIN, cliArgs, { timeout: 460000, maxBuffer: 16 * 1024 * 1024 });
  let parsed = null;
  try { parsed = JSON.parse(stdout.trim()); } catch { /* fallback to directory scan */ }
  if (DRY_RUN) {
    console.log(`  [dry]   ${key.padEnd(18)} est=${parsed?.generation_credits_estimate ?? '?'} credits`);
    return { key, dry: true, est: parsed?.generation_credits_estimate ?? null };
  }
  const glb = await findGlb(outDir);
  if (!glb) throw new Error(`Tripo finished for ${key} but no .glb was downloaded in ${outDir}`);
  const st = await fs.stat(glb);
  console.log(`  [done]  ${key.padEnd(18)} -> ${path.relative(ROOT, glb)} (${(st.size / 1024).toFixed(0)} KB, ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  return { key, glb, size: st.size, taskId: parsed?.task_id ?? parsed?.steps?.[0]?.task_id ?? null };
}

async function main() {
  const wanted = ONLY ? ONLY.split(',').map((s) => s.trim()).filter(Boolean) : SPECIES;
  for (const k of wanted) {
    if (!SPECIES.includes(k)) throw new Error(`Unknown species: ${k}`);
  }
  const balRes = await execFileAsync(TRIPO_BIN, ['balance', '--json'], { timeout: 20000 }).catch(() => null);
  if (balRes) console.log('Tripo balance before:', balRes.stdout.trim());

  const queue = [...wanted];
  const results = [];
  const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    while (queue.length) {
      const k = queue.shift();
      results.push(await runOne(k));
    }
  });
  await Promise.all(workers);

  if (!DRY_RUN) {
    const manifest = {};
    for (const k of SPECIES) {
      const g = await findGlb(path.join(BASE_DIR, k));
      if (g) manifest[k] = path.relative(ROOT, g);
    }
    await fs.writeFile(path.join(BASE_DIR, 'tripo-manifest.json'), JSON.stringify({ model: MODEL, quality: QUALITY, faceLimit: FACE_LIMIT, glbs: manifest }, null, 2) + '\n');
    const balAfter = await execFileAsync(TRIPO_BIN, ['balance', '--json'], { timeout: 20000 }).catch(() => null);
    if (balAfter) console.log('Tripo balance after:', balAfter.stdout.trim());
    console.log(`Recorded ${Object.keys(manifest).length}/${SPECIES.length} Tripo GLBs in .tripo/marine-fauna/tripo-manifest.json`);
  }
}

main().catch((err) => {
  console.error(err?.stderr || err?.message || err);
  process.exit(1);
});
