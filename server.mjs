// Minimal static dev server (no dependencies).
//   node server.mjs [port]
// Serves this folder. POST /__shot?name=foo.png stores a PNG (sent as raw body)
// into ./shots — used for automated visual checks.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TTS_ALLOWED_VOICES } from './js/facial-speech.js';

const TTS_MODEL = 'gemini-3.8-flash-tts';
const TTS_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${TTS_MODEL}:generateContent`;
const LIVE_MODEL = 'models/gemini-4-live';
const LIVE_TOKEN_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/auth_tokens';
const LIVE_WS_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const TTS_VOICE_SET = new Set(TTS_ALLOWED_VOICES);

function readLocalGeminiKey(dir) {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  for (const name of ['.env.local', '.env']) {
    try {
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      const m = text.match(/^\s*GEMINI_API_KEY\s*=\s*(.+)\s*$/m);
      if (m?.[1]) return m[1].trim().replace(/^["']|["']$/g, '');
    } catch { /* absent */ }
  }
  return '';
}

async function fetchGeminiJson(endpoint, apiKey, payload) {
  const bodyStr = JSON.stringify(payload);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: bodyStr,
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } catch (err) {
    // On corporate/proxied macOS dev shells where Node was launched without NODE_USE_ENV_PROXY=1,
    // use curl (which respects HTTPS_PROXY + SSL_CERT_FILE natively).
    return await new Promise((resolve, reject) => {
      const args = [
        '-sS', '-w', '\n%{http_code}',
        '-X', 'POST',
        '-H', 'Content-Type: application/json',
        '-H', `x-goog-api-key: ${apiKey}`,
        '--data-binary', '@-',
        endpoint,
      ];
      const child = execFile('curl', args, { maxBuffer: 32 * 1024 * 1024, timeout: 30000 }, (e, stdout) => {
        if (e) { reject(err); return; }
        const nl = stdout.lastIndexOf('\n');
        const status = Number(nl >= 0 ? stdout.slice(nl + 1).trim() : 500);
        const text = nl >= 0 ? stdout.slice(0, nl) : stdout;
        resolve({ ok: status >= 200 && status < 300, status, text });
      });
      child.stdin.end(bodyStr);
    });
  }
}

function sanitizeLiveTools(raw) {
  if (!Array.isArray(raw) || !raw.length) return null;
  const decls = [];
  for (const t of raw.slice(0, 16)) {
    const name = String(t?.name ?? '').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 64);
    const description = String(t?.description ?? '').trim().slice(0, 480);
    if (!name || !description) continue;
    const decl = { name, description, behavior: 'NON_BLOCKING' };
    if (t?.parameters && typeof t.parameters === 'object') decl.parameters = t.parameters;
    decls.push(decl);
  }
  return decls.length ? [{ functionDeclarations: decls }] : null;
}

function handleDevLiveToken(req, res, servedRoot) {
  const chunks = [];
  let bytes = 0;
  req.on('data', (c) => {
    bytes += c.length;
    if (bytes <= 65536) chunks.push(c);
  });
  req.on('end', async () => {
    if (bytes > 65536) {
      res.writeHead(413, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Payload too large' }));
      return;
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
    catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON' }));
      return;
    }
    const apiKey = readLocalGeminiKey(servedRoot);
    if (!apiKey) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Gemini Live unavailable (GEMINI_API_KEY not configured)' }));
      return;
    }
    const voice = TTS_VOICE_SET.has(body?.voice) ? body.voice : 'Charon';
    const systemText = String(body?.systemInstruction ?? '').trim().slice(0, 10000);
    const tools = sanitizeLiveTools(body?.tools);
    const now = Date.now();
    const expireTime = new Date(now + 20 * 60 * 1000).toISOString();
    const newSessionExpireTime = new Date(now + 2 * 60 * 1000).toISOString();
    const setup = {
      model: LIVE_MODEL,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    };
    if (systemText) setup.systemInstruction = { parts: [{ text: systemText }] };
    if (tools) setup.tools = tools;
    try {
      const upstream = await fetchGeminiJson(LIVE_TOKEN_ENDPOINT, apiKey, {
        uses: 1,
        expireTime,
        newSessionExpireTime,
        bidiGenerateContentSetup: setup,
      });
      if (!upstream.ok) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `Live token upstream ${upstream.status}` }));
        return;
      }
      const data = JSON.parse(upstream.text);
      if (!data?.name) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Live token missing name' }));
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify({
        token: data.name,
        model: LIVE_MODEL,
        wsUrl: LIVE_WS_URL,
        voice,
        expiresAt: expireTime,
      }));
    } catch (err) {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: String(err?.message || 'Live token failed') }));
    }
  });
}

function handleDevTts(req, res, servedRoot) {
  const chunks = [];
  let bytes = 0;
  req.on('data', (c) => {
    bytes += c.length;
    if (bytes <= 16384) chunks.push(c);
  });
  req.on('end', async () => {
    if (bytes > 16384) {
      res.writeHead(413, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Payload too large' }));
      return;
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON' }));
      return;
    }
    const text = String(body?.text ?? '').trim().slice(0, 1200);
    if (!text) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing text' }));
      return;
    }
    const voice = TTS_VOICE_SET.has(body?.voice) ? body.voice : 'Charon';
    const style = String(body?.style ?? '').trim().slice(0, 420);
    const cacheKey = createHash('sha256').update(`v1|${TTS_MODEL}|${voice}|${style}|${text}`).digest('hex');
    const cacheDir = path.join(servedRoot, '.audio', 'tts-cache');
    const cacheFile = path.join(cacheDir, `${cacheKey}.wav`);
    try {
      if (fs.existsSync(cacheFile)) {
        const cached = fs.readFileSync(cacheFile);
        res.writeHead(200, {
          'content-type': 'audio/wav',
          'content-length': cached.length,
          'cache-control': 'public, max-age=604800',
          'x-tts-cache': 'hit',
        });
        res.end(cached);
        return;
      }
    } catch { /* ignore cache read error */ }

    const apiKey = readLocalGeminiKey(servedRoot);
    if (!apiKey) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'TTS unavailable (GEMINI_API_KEY not configured)', fallback: true }));
      return;
    }
    const part = style ? { text, speechMetadata: { style } } : { text };
    const payload = {
      contents: [{ role: 'user', parts: [part] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      },
    };
    try {
      const upstream = await fetchGeminiJson(TTS_ENDPOINT, apiKey, payload);
      if (!upstream.ok) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `TTS upstream ${upstream.status}`, fallback: true }));
        return;
      }
      const data = JSON.parse(upstream.text);
      const inline = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      if (!inline?.data) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'TTS response missing audio', fallback: true }));
        return;
      }
      const wav = Buffer.from(inline.data, 'base64');
      try {
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(cacheFile, wav);
      } catch { /* non-fatal cache write */ }
      res.writeHead(200, {
        'content-type': inline.mimeType || 'audio/wav',
        'content-length': wav.length,
        'cache-control': 'public, max-age=604800',
        'x-tts-cache': 'miss',
      });
      res.end(wav);
    } catch (err) {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: String(err?.message || 'TTS failed'), fallback: true }));
    }
  });
}

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2] || process.env.PORT || 8080);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wgsl': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

// Reject private paths both before and after resolving symlinks. Git ignores
// alone do not keep credentials out of a static server's responses.
function privatePath(root, file) {
  const relative = path.relative(root, file);
  return path.isAbsolute(relative) || relative.split(path.sep).some(part => part.startsWith('.'));
}

export function createDevServer({ directory = root } = {}) {
  const servedRoot = fs.realpathSync(directory);
  return http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch { res.writeHead(400); res.end('bad request'); return; }
  if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  if (req.method === 'POST' && url.pathname === '/api/tts') {
    handleDevTts(req, res, servedRoot);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/live-token') {
    handleDevLiveToken(req, res, servedRoot);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/__shot') {
    const name = path.basename(url.searchParams.get('name') || 'shot.png');
    // '.', '..' and hidden names would resolve to a directory (EISDIR) or a private file.
    if (!name || name.startsWith('.') || name.includes('\0')) { res.writeHead(400); res.end('bad name'); return; }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const dir = path.join(servedRoot, 'shots');
      // A failed write must answer the request, never throw out of the listener and kill the server.
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, name), Buffer.concat(chunks));
      } catch (e) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end(String(e?.code || 'write failed'));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
      console.log('saved shot', name);
    });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/__log') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      console.log('[client]', Buffer.concat(chunks).toString());
      res.end('ok');
    });
    return;
  }
  let p;
  try { p = decodeURIComponent(url.pathname); }
  catch { res.writeHead(400); res.end('bad request'); return; }
  if (p.includes('\0') || p.includes('\\')) { res.writeHead(400); res.end('bad request'); return; }
  if (p.split('/').some(part => part.startsWith('.'))) { res.writeHead(403); res.end(); return; }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.resolve(servedRoot, '.' + p);
  if (privatePath(servedRoot, file)) { res.writeHead(403); res.end(); return; }
  fs.realpath(file, (err, resolved) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    if (privatePath(servedRoot, resolved)) { res.writeHead(403); res.end(); return; }
    fs.readFile(resolved, (err, data) => {
      if (err) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, {
        'content-type': types[path.extname(file)] || 'application/octet-stream',
        'content-length': data.length,
        'cache-control': 'no-store',
      });
      res.end(data);
    });
  });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  createDevServer().listen(port, () => console.log(`ocean dev server: http://localhost:${port}/`));
}
