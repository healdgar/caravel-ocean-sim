#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT.
// Stages docs/ into .cloudflare(-test)/public/<mount>/ (splitting >20 MiB and .gz
// streams into raw binary parts so Cloudflare Static Assets never rejects >25 MiB
// files or alters Content-Encoding on SHA-256 receipt-verified .gz streams) and
// deploys either:
//   --target=test (default): sixcailloux-waterworld-test -> https://www.sixcailloux.com/waterworld-test/
//   --target=prod:           sixcailloux-waterworld      -> https://www.sixcailloux.com/waterworld/
// Production is deployed only from committed sources: a bundle its build stamped `dirty` (uncommitted changes
// under js/, index.html, build.mjs or scripts/), or one with no stamp to tell by, is refused unless --allow-dirty
// is passed. The test target deploys whatever is built.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rawArgs = process.argv.slice(2);
const args = new Set(rawArgs);

const targetArg = rawArgs.find((a) => a.startsWith('--target='))?.slice('--target='.length)
  || (args.has('--prod') || args.has('--production') ? 'prod' : args.has('--test') ? 'test' : 'test');

const TARGETS = {
  test: {
    id: 'test',
    workerName: 'sixcailloux-waterworld-test',
    mountName: 'waterworld-test',
    basePath: '/waterworld-test',
    cfDirName: '.cloudflare-test',
    r2BucketName: 'waterworld-landfall-cache-test',
    r2KeyPrefix: 'test/',
  },
  prod: {
    id: 'prod',
    workerName: 'sixcailloux-waterworld',
    mountName: 'waterworld',
    basePath: '/waterworld',
    cfDirName: '.cloudflare',
    r2BucketName: 'waterworld-landfall-cache',
    r2KeyPrefix: '',
  },
};

const target = TARGETS[targetArg === 'production' ? 'prod' : targetArg];
if (!target) {
  throw new Error(`Unknown --target=${targetArg}. Expected --target=test or --target=prod.`);
}
if (target.id === 'test' && target.r2BucketName === 'waterworld-landfall-cache') {
  throw new Error('Refusing to bind production R2 bucket to test target.');
}

if (!args.has('--skip-build')) {
  execFileSync(process.execPath, [path.join(root, 'build.mjs')], { stdio: 'inherit', cwd: root });
}

const docsDir = path.join(root, 'docs');
const manifestPath = path.join(docsDir, 'assets-manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const buildInfoPath = path.join(docsDir, 'build-info.json');
const buildInfo = fs.existsSync(buildInfoPath) ? JSON.parse(fs.readFileSync(buildInfoPath, 'utf8')) : null;

// The production gate, before anything is staged or sent. `buildInfo.dirty` is build.mjs's own reading of the tree
// the bundle in docs/ was built from (with --skip-build, the tree of that earlier build).
if (target.id === 'prod' && !args.has('--stage-only') && !args.has('--allow-dirty') && (!buildInfo || buildInfo.dirty)) {
  const stamp = buildInfo ? `build #${buildInfo.build} v${buildInfo.version} (${buildInfo.commit}*)` : 'the bundle in docs/';
  console.error([
    '',
    buildInfo
      ? `Refusing to deploy to production: ${stamp} was built from a git tree with uncommitted changes under js/, index.html, build.mjs or scripts/.`
      : `Refusing to deploy to production: ${stamp} has no build stamp (docs/build-info.json), so the tree it was built from cannot be told clean.`,
    buildInfo
      ? 'Commit those changes (git status shows them) and deploy again, so that what is live is what is committed.'
      : 'Build it (node build.mjs) from a committed tree and deploy again.',
    'To ship the uncommitted state knowingly, pass --allow-dirty:',
    '  npm run deploy:prod -- --allow-dirty',
    'Nothing was staged or deployed.',
    '',
  ].join('\n'));
  process.exit(1);
}
if (target.id === 'prod' && args.has('--allow-dirty') && (!buildInfo || buildInfo.dirty)) {
  console.warn(`--allow-dirty: deploying to production ${buildInfo ? 'a bundle built from a tree with uncommitted changes' : 'a bundle with no build stamp'}.`);
}

const cfDir = path.join(root, target.cfDirName);
const outRoot = path.join(cfDir, 'public', target.mountName);
fs.rmSync(cfDir, { recursive: true, force: true });
fs.mkdirSync(outRoot, { recursive: true });

const indexHtmlPath = path.join(docsDir, 'index.html');
const indexHtmlText = fs.readFileSync(indexHtmlPath, 'utf8');
const indexHtmlSha256 = createHash('sha256').update(indexHtmlText).digest('hex');
fs.copyFileSync(indexHtmlPath, path.join(outRoot, 'index.html'));
// Stage the external content-hashed app module (`assets/app.<16hex>.js`) referenced by docs/index.html.
const appBundleMatch = indexHtmlText.match(/src="(assets\/app\.[0-9a-f]{16}\.js)"/);
if (appBundleMatch) {
  const relApp = appBundleMatch[1];
  const srcApp = path.join(docsDir, relApp);
  const destApp = path.join(outRoot, relApp);
  fs.mkdirSync(path.dirname(destApp), { recursive: true });
  fs.copyFileSync(srcApp, destApp);
}
fs.copyFileSync(manifestPath, path.join(outRoot, 'assets-manifest.json'));
if (buildInfo) {
  fs.writeFileSync(
    path.join(outRoot, 'build-info.json'),
    JSON.stringify({ ...buildInfo, target: target.id, deployedAt: new Date().toISOString() }, null, 2) + '\n',
  );
}

const BASE = target.basePath;
const MAX_PART_BYTES = 20 * 1024 * 1024;
const streamManifest = {};
let partFileCount = 0;
let directFileCount = 0;

for (const [source, record] of Object.entries(manifest)) {
  const srcPath = path.join(docsDir, record.url);
  const bytes = fs.readFileSync(srcPath);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== record.bytes || sha256 !== record.sha256) {
    throw new Error(`Asset receipt mismatch before Cloudflare staging: ${source}`);
  }
  const webPath = `${BASE}/${record.url}`;
  if (record.url.endsWith('.gz') || bytes.length > MAX_PART_BYTES) {
    const parts = [];
    for (let offset = 0, partIndex = 0; offset < bytes.length; offset += MAX_PART_BYTES, partIndex++) {
      const slice = bytes.subarray(offset, Math.min(bytes.length, offset + MAX_PART_BYTES));
      const relPart = `${record.url}.part${partIndex}.bin`;
      const destPart = path.join(outRoot, relPart);
      fs.mkdirSync(path.dirname(destPart), { recursive: true });
      fs.writeFileSync(destPart, slice);
      parts.push(`${BASE}/${relPart}`);
      partFileCount++;
    }
    streamManifest[webPath] = {
      bytes: record.bytes,
      sha256: record.sha256,
      contentType: record.url.endsWith('.gz') ? 'application/gzip' : 'application/octet-stream',
      parts,
    };
  } else {
    const dest = path.join(outRoot, record.url);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
    directFileCount++;
  }
}

// The single-file builds are released here, since Git does not track them.
for (const name of ['ocean.html', 'ocean.min.html']) {
  const bytes = fs.readFileSync(path.join(root, name));
  const parts = [];
  for (let offset = 0, partIndex = 0; offset < bytes.length; offset += MAX_PART_BYTES, partIndex++) {
    const relPart = `download/${name}.part${partIndex}.bin`;
    fs.mkdirSync(path.join(outRoot, 'download'), { recursive: true });
    fs.writeFileSync(path.join(outRoot, relPart), bytes.subarray(offset, Math.min(bytes.length, offset + MAX_PART_BYTES)));
    parts.push(`${BASE}/${relPart}`);
    partFileCount++;
  }
  streamManifest[`${BASE}/download/${name}`] = {
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    contentType: 'text/html; charset=utf-8',
    cacheControl: 'public, max-age=3600, no-transform',
    disposition: `attachment; filename="${name}"`,
    parts,
  };
}

const workerCode = `// Generated by scripts/deploy-cloudflare.mjs (target=${target.id}, base=${BASE}, bucket=${target.r2BucketName})
import { handleDmApi } from './dm-stats-api.mjs';
const BASE = ${JSON.stringify(BASE)};
const KEY_PREFIX = ${JSON.stringify(target.r2KeyPrefix)};
const STREAM_MANIFEST = ${JSON.stringify(streamManifest)};

const ROBOTS_HEADER = 'noindex, nofollow, noarchive';
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable, no-transform';
const INDEX_HTML_ETAG = '"${indexHtmlSha256.slice(0, 16)}"';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, HEAD, PUT, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Range',
          'X-Robots-Tag': ROBOTS_HEADER,
        },
      });
    }
    if (url.pathname === BASE) {
      return Response.redirect(url.origin + BASE + '/' + url.search, 308);
    }

    // The dungeon master's figures (mcp/dm-stats-api.mjs): counts and the game's numbers under a Caiioo account, never what is said.
    if (url.pathname.startsWith(BASE + '/api/dm/')) {
      return handleDmApi(request, env, ctx, { apiBase: BASE + '/api/dm/', keyPrefix: KEY_PREFIX });
    }

    // Character-grounded Gemini 3.8 Flash TTS API (with R2 WAV cache so repeated lines cost $0 and 0 ms)
    if (url.pathname === BASE + '/api/tts' && request.method === 'POST') {
      const ttsCors = { 'Access-Control-Allow-Origin': '*', 'X-Robots-Tag': ROBOTS_HEADER };
      let body;
      try { body = await request.json(); }
      catch { return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers: { ...ttsCors, 'Content-Type': 'application/json' } }); }
      const text = String(body?.text ?? '').trim().slice(0, 1200);
      if (!text) return new Response(JSON.stringify({ error: 'Missing text' }), { status: 400, headers: { ...ttsCors, 'Content-Type': 'application/json' } });
      const allowedVoices = new Set(['Charon', 'Orus', 'Fenrir', 'Iapetus', 'Algieba', 'Puck', 'Achird', 'Umbriel', 'Aoede', 'Kore', 'Gacrux', 'Zephyr', 'Leda', 'Vindemiatrix', 'Despina', 'Callirrhoe']);
      const voice = allowedVoices.has(body?.voice) ? body.voice : 'Charon';
      const style = String(body?.style ?? '').trim().slice(0, 420);
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('v1|gemini-3.8-flash-tts|' + voice + '|' + style + '|' + text));
      const hashHex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
      const r2Key = KEY_PREFIX + 'tts/' + hashHex + '.wav';
      if (env.LANDFALL_CACHE) {
        const cached = await env.LANDFALL_CACHE.get(r2Key);
        if (cached) {
          return new Response(cached.body, {
            status: 200,
            headers: { ...ttsCors, 'Content-Type': 'audio/wav', 'Cache-Control': 'public, max-age=604800', 'X-TTS-Cache': 'hit' },
          });
        }
      }
      if (!env.GEMINI_API_KEY) {
        return new Response(JSON.stringify({ error: 'TTS not configured', fallback: true }), { status: 503, headers: { ...ttsCors, 'Content-Type': 'application/json' } });
      }
      const part = style ? { text, speechMetadata: { style } } : { text };
      const up = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [part] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
          },
        }),
      });
      if (!up.ok) {
        return new Response(JSON.stringify({ error: 'TTS upstream ' + up.status, fallback: true }), { status: 502, headers: { ...ttsCors, 'Content-Type': 'application/json' } });
      }
      const data = await up.json();
      const inline = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (!inline?.data) {
        return new Response(JSON.stringify({ error: 'TTS response missing audio', fallback: true }), { status: 502, headers: { ...ttsCors, 'Content-Type': 'application/json' } });
      }
      const binStr = atob(inline.data);
      const wav = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) wav[i] = binStr.charCodeAt(i);
      if (env.LANDFALL_CACHE) {
        ctx.waitUntil(env.LANDFALL_CACHE.put(r2Key, wav, { httpMetadata: { contentType: 'audio/wav' } }));
      }
      return new Response(wav, {
        status: 200,
        headers: { ...ttsCors, 'Content-Type': inline.mimeType || 'audio/wav', 'Cache-Control': 'public, max-age=604800', 'X-TTS-Cache': 'miss' },
      });
    }

    // Short-lived single-use ephemeral auth token for browser Gemini 4 Live NPC voice conversations (API key never leaves Worker)
    if (url.pathname === BASE + '/api/live-token' && request.method === 'POST') {
      const liveCors = { 'Access-Control-Allow-Origin': '*', 'X-Robots-Tag': ROBOTS_HEADER, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
      let body;
      try { body = await request.json(); }
      catch { return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers: liveCors }); }
      if (!env.GEMINI_API_KEY) {
        return new Response(JSON.stringify({ error: 'Gemini Live not configured' }), { status: 503, headers: liveCors });
      }
      const allowedVoices = new Set(['Charon', 'Orus', 'Fenrir', 'Iapetus', 'Algieba', 'Puck', 'Achird', 'Umbriel', 'Aoede', 'Kore', 'Gacrux', 'Zephyr', 'Leda', 'Vindemiatrix', 'Despina', 'Callirrhoe']);
      const voice = allowedVoices.has(body?.voice) ? body.voice : 'Charon';
      const systemText = String(body?.systemInstruction ?? '').trim().slice(0, 10000);
      const decls = Array.isArray(body?.tools) ? body.tools.slice(0, 16).map((t) => {
        const name = String(t?.name ?? '').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 64);
        const description = String(t?.description ?? '').trim().slice(0, 480);
        if (!name || !description) return null;
        const d = { name, description, behavior: 'NON_BLOCKING' };
        if (t?.parameters && typeof t.parameters === 'object') d.parameters = t.parameters;
        return d;
      }).filter(Boolean) : [];
      const now = Date.now();
      const expireTime = new Date(now + 20 * 60 * 1000).toISOString();
      const newSessionExpireTime = new Date(now + 2 * 60 * 1000).toISOString();
      const setup = {
        model: 'models/gemini-4-live',
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      };
      if (systemText) setup.systemInstruction = { parts: [{ text: systemText }] };
      if (decls.length) setup.tools = [{ functionDeclarations: decls }];
      const up = await fetch('https://generativelanguage.googleapis.com/v1beta/auth_tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
        body: JSON.stringify({ uses: 1, expireTime, newSessionExpireTime, bidiGenerateContentSetup: setup }),
      });
      if (!up.ok) {
        return new Response(JSON.stringify({ error: 'Live token upstream ' + up.status }), { status: 502, headers: liveCors });
      }
      const data = await up.json();
      if (!data?.name) {
        return new Response(JSON.stringify({ error: 'Live token missing name' }), { status: 502, headers: liveCors });
      }
      return new Response(JSON.stringify({
        token: data.name,
        model: 'models/gemini-4-live',
        wsUrl: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained',
        voice,
        expiresAt: expireTime,
      }), { status: 200, headers: liveCors });
    }

    // Shared 1550 Historical Landfall Discovery & Cache API (backed by Cloudflare R2)
    if (url.pathname.startsWith(BASE + '/api/') && env.LANDFALL_CACHE) {
      const apiPath = url.pathname.slice(BASE.length);
      const corsJson = {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': ROBOTS_HEADER,
      };
      const rawCell = (url.searchParams.get('cell') || '').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 64);

      if (apiPath === '/api/landfall-discovery' && request.method === 'GET') {
        if (!rawCell) return new Response(JSON.stringify({ error: 'Missing cell' }), { status: 400, headers: corsJson });
        const metaKey = KEY_PREFIX + 'cells/' + rawCell + '/meta.json';
        const orthoKey = KEY_PREFIX + 'orthophotos/' + rawCell + '.jpg';
        const [metaObj, orthoHead] = await Promise.all([
          env.LANDFALL_CACHE.get(metaKey),
          env.LANDFALL_CACHE.head(orthoKey),
        ]);
        const hasOrthophoto = Boolean(orthoHead);
        if (metaObj) {
          const meta = await metaObj.json();
          if (meta.status === 'ready') {
            meta.visits = (Number(meta.visits) || 1) + 1;
            meta.lastVisited = new Date().toISOString();
            ctx.waitUntil(env.LANDFALL_CACHE.put(metaKey, JSON.stringify(meta), { httpMetadata: { contentType: 'application/json' } }));
            return new Response(JSON.stringify({
              status: 'cached',
              firstExplorer: false,
              cellId: rawCell,
              visits: meta.visits,
              discoveredAt: meta.discoveredAt,
              hasOrthophoto,
            }), { status: 200, headers: corsJson });
          }
        }
        return new Response(JSON.stringify({
          status: 'first_explorer',
          firstExplorer: true,
          cellId: rawCell,
          visits: 1,
          discoveredAt: new Date().toISOString(),
          hasOrthophoto,
        }), { status: 200, headers: corsJson });
      }

      if (apiPath === '/api/landfall-pack' && request.method === 'GET') {
        if (!rawCell) return new Response('Missing cell', { status: 400 });
        const packObj = await env.LANDFALL_CACHE.get(KEY_PREFIX + 'cells/' + rawCell + '/pack.bin');
        if (!packObj) return new Response('Not found', { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } });
        return new Response(packObj.body, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'public, max-age=60, must-revalidate',
            'X-Robots-Tag': ROBOTS_HEADER,
          },
        });
      }

      if (apiPath === '/api/landfall-pack' && request.method === 'PUT') {
        if (!rawCell) return new Response(JSON.stringify({ error: 'Missing cell' }), { status: 400, headers: corsJson });
        const buf = await request.arrayBuffer();
        if (buf.byteLength < 16 || buf.byteLength > 2 * 1024 * 1024) {
          return new Response(JSON.stringify({ error: 'Invalid pack size' }), { status: 400, headers: corsJson });
        }
        const view = new DataView(buf);
        if (view.getUint32(0, false) !== 0x57573135) {
          return new Response(JSON.stringify({ error: 'Invalid pack header' }), { status: 400, headers: corsJson });
        }
        const lat = Number(url.searchParams.get('lat')) || 0;
        const lon = Number(url.searchParams.get('lon')) || 0;
        const name = (url.searchParams.get('name') || 'Uncharted Coast').slice(0, 80);
        const now = new Date().toISOString();
        const metaKey = KEY_PREFIX + 'cells/' + rawCell + '/meta.json';
        const existingObj = await env.LANDFALL_CACHE.get(metaKey);
        const existing = existingObj ? await existingObj.json() : null;
        const meta = {
          cellId: rawCell,
          name,
          lat,
          lon,
          status: 'ready',
          visits: existing?.visits || 1,
          discoveredAt: existing?.discoveredAt || now,
          lastVisited: now,
          bytes: buf.byteLength,
        };
        await Promise.all([
          env.LANDFALL_CACHE.put(KEY_PREFIX + 'cells/' + rawCell + '/pack.bin', buf, { httpMetadata: { contentType: 'application/octet-stream' } }),
          env.LANDFALL_CACHE.put(metaKey, JSON.stringify(meta), { httpMetadata: { contentType: 'application/json' } }),
        ]);
        ctx.waitUntil((async () => {
          try {
            const popKey = KEY_PREFIX + 'index/popular.json';
            const popObj = await env.LANDFALL_CACHE.get(popKey);
            const list = popObj ? await popObj.json() : [];
            const idx = list.findIndex((item) => item.cellId === rawCell);
            if (idx >= 0) list[idx] = meta;
            else list.push(meta);
            list.sort((a, b) => (b.visits || 0) - (a.visits || 0));
            await env.LANDFALL_CACHE.put(popKey, JSON.stringify(list.slice(0, 200)), { httpMetadata: { contentType: 'application/json' } });
          } catch {}
        })());
        return new Response(JSON.stringify({ ok: true, meta }), { status: 200, headers: corsJson });
      }

      if (apiPath === '/api/landfall-orthophoto' && request.method === 'GET') {
        if (!rawCell) return new Response('Missing cell', { status: 400 });
        const orthoObj = await env.LANDFALL_CACHE.get(KEY_PREFIX + 'orthophotos/' + rawCell + '.jpg');
        if (!orthoObj) return new Response('Not found', { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } });
        return new Response(orthoObj.body, {
          status: 200,
          headers: {
            'Content-Type': 'image/jpeg',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': IMMUTABLE_CACHE,
            'X-Robots-Tag': ROBOTS_HEADER,
          },
        });
      }

      if (apiPath === '/api/popular-landfalls' && request.method === 'GET') {
        const popObj = await env.LANDFALL_CACHE.get(KEY_PREFIX + 'index/popular.json');
        const list = popObj ? await popObj.json() : [];
        return new Response(JSON.stringify({ count: list.length, destinations: list }), { status: 200, headers: corsJson });
      }
    }
    const streamEntry = STREAM_MANIFEST[url.pathname];
    if (streamEntry) {
      const headers = new Headers({
        'Content-Type': streamEntry.contentType,
        'Content-Length': String(streamEntry.bytes),
        'Cache-Control': streamEntry.cacheControl ?? IMMUTABLE_CACHE,
        'Access-Control-Allow-Origin': '*',
        'X-Robots-Tag': ROBOTS_HEADER,
        'ETag': '"' + streamEntry.sha256.slice(0, 16) + '"',
      });
      if (streamEntry.disposition) headers.set('Content-Disposition', streamEntry.disposition);
      if (request.method === 'HEAD') {
        return new Response(null, { status: 200, headers });
      }
      if (streamEntry.parts.length === 1) {
        const partRes = await env.ASSETS.fetch(new Request(new URL(streamEntry.parts[0], url.origin)));
        if (!partRes.ok) return new Response('Asset part missing', { status: 404 });
        return new Response(partRes.body, { status: 200, headers });
      }
      const { readable, writable } = new TransformStream();
      ctx.waitUntil((async () => {
        try {
          let nextPartPromise = env.ASSETS.fetch(new Request(new URL(streamEntry.parts[0], url.origin)));
          for (let i = 0; i < streamEntry.parts.length; i++) {
            const partPromise = nextPartPromise;
            nextPartPromise = i + 1 < streamEntry.parts.length
              ? env.ASSETS.fetch(new Request(new URL(streamEntry.parts[i + 1], url.origin)))
              : null;
            const partRes = await partPromise;
            if (!partRes.ok || !partRes.body) throw new Error('Missing asset part ' + i);
            await partRes.body.pipeTo(writable, { preventClose: i < streamEntry.parts.length - 1 });
          }
        } catch (err) {
          try { await writable.abort(err); } catch {}
        }
      })());
      return new Response(readable, { status: 200, headers });
    }

    let assetUrl = new URL(url.toString());
    const isHtmlEntry = url.pathname === BASE + '/' || url.pathname === BASE + '/index.html';
    if (assetUrl.pathname === BASE + '/index.html') {
      assetUrl.pathname = BASE + '/';
    }
    if (isHtmlEntry && request.headers.get('If-None-Match') === INDEX_HTML_ETAG) {
      return new Response(null, {
        status: 304,
        headers: {
          'ETag': INDEX_HTML_ETAG,
          'Cache-Control': 'no-cache, must-revalidate',
          'X-Robots-Tag': ROBOTS_HEADER,
        },
      });
    }
    const res = await env.ASSETS.fetch(new Request(assetUrl, request));
    const headers = new Headers(res.headers);
    headers.set('X-Robots-Tag', ROBOTS_HEADER);
    if (url.pathname.startsWith(BASE + '/assets/')) {
      headers.set('Access-Control-Allow-Origin', '*');
      headers.set('Cache-Control', IMMUTABLE_CACHE);
    } else if (isHtmlEntry) {
      headers.set('Cache-Control', 'no-cache, must-revalidate');
      headers.set('ETag', INDEX_HTML_ETAG);
    } else if (url.pathname === BASE + '/build-info.json') {
      headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      headers.set('CDN-Cache-Control', 'no-store');
    }
    return new Response(res.body, { status: res.status, headers });
  },
};
`;

fs.writeFileSync(path.join(cfDir, 'worker.mjs'), workerCode);
// The worker's one import and what that imports, beside it for the bundler.
for (const name of ['dm-stats-api.mjs', 'dm-telemetry.mjs']) fs.copyFileSync(path.join(root, 'mcp', name), path.join(cfDir, name));

const wranglerConfig = {
  name: target.workerName,
  account_id: 'a3a03834d087613a6568830ecd18e90d',
  main: 'worker.mjs',
  compatibility_date: '2026-10-22',
  workers_dev: false,
  preview_urls: false,
  routes: [
    { pattern: `sixcailloux.com${BASE}`, zone_name: 'sixcailloux.com' },
    { pattern: `sixcailloux.com${BASE}/*`, zone_name: 'sixcailloux.com' },
    { pattern: `www.sixcailloux.com${BASE}`, zone_name: 'sixcailloux.com' },
    { pattern: `www.sixcailloux.com${BASE}/*`, zone_name: 'sixcailloux.com' },
  ],
  assets: {
    directory: './public',
    binding: 'ASSETS',
    run_worker_first: true,
  },
  r2_buckets: [
    {
      bucket_name: target.r2BucketName,
      binding: 'LANDFALL_CACHE',
    },
  ],
};

const configPath = path.join(cfDir, 'wrangler.jsonc');
fs.writeFileSync(configPath, JSON.stringify(wranglerConfig, null, 2) + '\n');

console.log(`Staged Cloudflare [${target.id}] (${target.workerName} -> https://www.sixcailloux.com${BASE}/, R2=${target.r2BucketName}${target.r2KeyPrefix ? ` prefix=${target.r2KeyPrefix}` : ''}): ${directFileCount} direct assets, ${Object.keys(streamManifest).length} streamed assets (${partFileCount} <=20MiB parts)`);
if (buildInfo) {
  console.log(`Build stamp: #${buildInfo.build} v${buildInfo.version} (${buildInfo.commit}${buildInfo.dirty ? '*' : ''})`);
}

if (!args.has('--stage-only')) {
  const localWrangler = '/Users/alexwall/dev/sixcailloux/services/support/node_modules/.bin/wrangler';
  const cmd = fs.existsSync(localWrangler) ? localWrangler : 'npx';
  const cmdArgs = fs.existsSync(localWrangler)
    ? ['deploy', '--config', configPath]
    : ['--yes', 'wrangler@4', 'deploy', '--config', configPath];
  execFileSync(cmd, cmdArgs, {
    stdio: 'inherit',
    cwd: cfDir,
    env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: 'a3a03834d087613a6568830ecd18e90d' },
  });
}
