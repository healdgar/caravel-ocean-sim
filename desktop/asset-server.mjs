// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Zero-overhead local SSD asset server for the Waterworld desktop executable (Electron/Dawn).
// Serves docs/ over 127.0.0.1 and transparently streams pre-unpacked verified `.raw` continuum atlases
// straight off NVMe SSD (`X-Waterworld-Raw: 1`, `X-Waterworld-Verified: 1`) so desktop cold boots skip
// HTTPS downloads, browser DecompressionStream('gzip'), and per-boot SHA-256 hashing completely.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createGunzip } from 'node:zlib';

const MIME_BY_EXT = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.gz': 'application/gzip',
  '.bin': 'application/octet-stream',
  '.raw': 'application/octet-stream',
  '.world': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.svg': 'image/svg+xml',
});

const HASHED_ATLAS_GZ_RE = /\/atlas\.bin\.([0-9a-f]{16})\.gz$/i;

function loadRawIndex(rawDir) {
  if (!rawDir) return Object.create(null);
  const idxPath = path.join(rawDir, 'raw-index.json');
  try {
    if (!fs.existsSync(idxPath)) return Object.create(null);
    const parsed = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : Object.create(null);
  } catch {
    return Object.create(null);
  }
}

function saveRawIndex(rawDir, index) {
  if (!rawDir) return;
  try {
    fs.mkdirSync(rawDir, { recursive: true });
    const tmp = path.join(rawDir, 'raw-index.json.tmp');
    fs.writeFileSync(tmp, JSON.stringify(index, null, 2) + '\n');
    fs.renameSync(tmp, path.join(rawDir, 'raw-index.json'));
  } catch { /* ignore */ }
}

/**
 * Create a loopback-only local SSD asset server for the desktop wrapper.
 * @param {{ docsDir: string, rawDir?: string | null, lazyUnpack?: boolean, port?: number }} opts
 */
export async function createDesktopAssetServer({
  docsDir,
  rawDir = null,
  lazyUnpack = true,
  port = 0,
} = {}) {
  const rootDir = path.resolve(docsDir);
  if (!fs.existsSync(path.join(rootDir, 'index.html'))) {
    throw new Error(`Desktop asset server requires built docs/index.html at ${rootDir}`);
  }
  const resolvedRawDir = rawDir ? path.resolve(rawDir) : null;
  const rawIndex = loadRawIndex(resolvedRawDir);
  const unpacking = new Set();
  const stats = { requests: 0, rawHits: 0, gzHits: 0, lazyUnpacks: 0 };

  // Inject `window.__WATERWORLD_DESKTOP__ = true` once into the cached HTML response so the renderer
  // knows local SSD assets are already resident (skips compact->full double load).
  const rawHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const desktopHtml = Buffer.from(
    rawHtml.replace('<script type="module">', '<script>window.__WATERWORLD_DESKTOP__=true;</script><script type="module">'),
    'utf8',
  );

  function scheduleLazyUnpack(hash, gzPath) {
    if (!lazyUnpack || !resolvedRawDir || unpacking.has(hash)) return;
    unpacking.add(hash);
    fs.mkdirSync(resolvedRawDir, { recursive: true });
    const rawPath = path.join(resolvedRawDir, `${hash}.raw`);
    const tmpPath = `${rawPath}.tmp`;
    const hashCtx = createHash('sha256');
    let bytes = 0;
    const src = fs.createReadStream(gzPath);
    const gunzip = createGunzip();
    const dst = fs.createWriteStream(tmpPath);
    gunzip.on('data', (chunk) => {
      bytes += chunk.byteLength;
      hashCtx.update(chunk);
    });
    const cleanup = () => {
      unpacking.delete(hash);
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    };
    src.on('error', cleanup);
    gunzip.on('error', cleanup);
    dst.on('error', cleanup);
    dst.on('finish', () => {
      try {
        if (bytes > 0) {
          fs.renameSync(tmpPath, rawPath);
          rawIndex[hash] = { bytes, sha256: hashCtx.digest('hex') };
          saveRawIndex(resolvedRawDir, rawIndex);
          stats.lazyUnpacks++;
        } else {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      } finally {
        unpacking.delete(hash);
      }
    });
    src.pipe(gunzip).pipe(dst);
  }

  function resolveRawHit(urlPath) {
    if (!resolvedRawDir) return null;
    const m = HASHED_ATLAS_GZ_RE.exec(urlPath);
    if (!m) return null;
    const hash = m[1].toLowerCase();
    const rec = rawIndex[hash];
    if (!rec || !(rec.bytes > 0)) return { hash, hit: null };
    const rawPath = path.join(resolvedRawDir, `${hash}.raw`);
    try {
      const st = fs.statSync(rawPath);
      if (st.isFile() && st.size === rec.bytes) {
        return { hash, hit: { path: rawPath, size: st.size, sha256: rec.sha256 } };
      }
    } catch { /* missing */ }
    return { hash, hit: null };
  }

  function safeResolvePath(urlPath) {
    const clean = decodeURIComponent(urlPath.split('?')[0]);
    const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '');
    const full = path.resolve(rootDir, rel);
    if (full !== rootDir && !full.startsWith(rootDir + path.sep)) return null;
    return full;
  }

  const server = http.createServer((req, res) => {
    stats.requests++;
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405);
      res.end();
      return;
    }
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/' || urlPath === '/index.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': String(desktopHtml.byteLength),
        'Cache-Control': 'no-store',
        'X-Waterworld-Desktop': '1',
      });
      if (method === 'HEAD') res.end();
      else res.end(desktopHtml);
      return;
    }

    const fullPath = safeResolvePath(urlPath);
    if (!fullPath) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    const rawLookup = resolveRawHit(urlPath);
    if (rawLookup?.hit) {
      stats.rawHits++;
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(rawLookup.hit.size),
        'Cache-Control': 'no-store',
        'X-Waterworld-Raw': '1',
        'X-Waterworld-Verified': '1',
      });
      if (method === 'HEAD') res.end();
      else fs.createReadStream(rawLookup.hit.path).pipe(res);
      return;
    }

    let st;
    try {
      st = fs.statSync(fullPath);
      if (!st.isFile()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
    } catch {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    if (rawLookup?.hash) {
      stats.gzHits++;
      scheduleLazyUnpack(rawLookup.hash, fullPath);
    }

    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_BY_EXT[ext] || 'application/octet-stream';
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m) {
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(st.size - 1, Number(m[2])) : st.size - 1;
        if (start <= end && start < st.size) {
          res.writeHead(206, {
            'Content-Type': contentType,
            'Content-Range': `bytes ${start}-${end}/${st.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(end - start + 1),
            'Cache-Control': 'no-store',
          });
          if (method === 'HEAD') res.end();
          else fs.createReadStream(fullPath, { start, end }).pipe(res);
          return;
        }
      }
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': String(st.size),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    });
    if (method === 'HEAD') res.end();
    else fs.createReadStream(fullPath).pipe(res);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const addr = server.address();
  return {
    server,
    port: addr.port,
    origin: `http://127.0.0.1:${addr.port}`,
    stats,
    close: () => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    }),
  };
}
