// Records walk/run and floor get-up clips of the torque-driven captain on Metal WebGPU (headless Chrome).
// Usage: node scripts/capture-biped-clips.mjs [outDir=captures] [prefix=biped]   (run `npm run build` first)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const { chromium } = createRequire('/Users/alexwall/dev/waterworld/package.json')('playwright');

const ROOT = '/Users/alexwall/dev/waterworld';
const ART = path.resolve(process.argv[2] || path.join(ROOT, 'captures'));
const PREFIX = process.argv[3] || 'biped';
fs.mkdirSync(ART, { recursive: true });
const SCRATCH = ART;
const MIME = {
  '.html': 'text/html', '.js': 'application/javascript', '.mjs': 'application/javascript',
  '.css': 'text/css', '.json': 'application/json', '.bin': 'application/octet-stream',
  '.glb': 'model/gltf-binary', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  const filePath = path.join(ROOT, urlPath === '/' ? 'ocean.html' : urlPath);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404); res.end('not found'); return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const browser = await chromium.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: [
    '--enable-unsafe-webgpu', '--use-gl=angle', '--use-angle=metal',
    '--enable-features=Vulkan,UseSkiaRenderer,WebGPUService', '--disable-gpu-sandbox', '--no-sandbox',
  ],
});

async function startRec(page) {
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    const stream = canvas.captureStream(30);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5_000_000 });
    window.__recChunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) window.__recChunks.push(e.data); };
    window.__recDone = new Promise((resolve) => { rec.onstop = resolve; });
    window.__rec = rec;
    rec.start(100);
  });
}

async function stopRecToMp4(page, outBase) {
  const b64 = await page.evaluate(async () => {
    window.__rec.stop();
    await window.__recDone;
    const blob = new Blob(window.__recChunks, { type: 'video/webm' });
    const u8 = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(bin);
  });
  const webmPath = path.join(SCRATCH, `${outBase}.webm`);
  const mp4Path = path.join(ART, `${outBase}.mp4`);
  fs.writeFileSync(webmPath, Buffer.from(b64, 'base64'));
  execFileSync('ffmpeg', ['-y', '-i', webmPath, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30', '-crf', '22', '-movflags', '+faststart', mp4Path], { stdio: 'pipe' });
  fs.unlinkSync(webmPath);
  return Math.round(fs.statSync(mp4Path).size / 1024);
}

try {
  // === PAGE 1: Full Head-to-Toe Side-Profile STAND -> WALK -> SPRINT -> STOP along Lisbon quay ===
  {
    const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
    const url = `http://127.0.0.1:${port}/ocean.html?region=lisbon&lat=38.70574&lon=-9.13703&boat=1&view=ship&swellHs=0.5&windSpeed=6.0&sunElev=34&sunAzim=215`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => Boolean(window.oceanCaptain && window.oceanPhotoMode), null, { timeout: 60000 });
    await page.waitForTimeout(1800);
    await page.evaluate(() => {
      window.oceanCaptain.walk();
      for (const el of document.body.children) if (el.tagName !== 'CANVAS') el.style.display = 'none';
    });
    await page.waitForTimeout(1200);

    await page.evaluate(() => {
      if (!window.oceanCaptain.thirdPerson) window.oceanCaptain.toggleView();
      for (let i = 0; i < 30 && window.oceanCaptain.camDistTarget < 3.45; i++) window.oceanCaptain.zoom(+120);
      for (let i = 0; i < 30 && window.oceanCaptain.camDistTarget > 3.70; i++) window.oceanCaptain.zoom(-120);
      window.oceanCaptain.look(3.15, -0.04);
    });
    await page.waitForTimeout(600);

    const standStat = await page.evaluate(() => window.oceanCaptain.torque);
    await startRec(page);
    await page.waitForTimeout(600);
    // Walk right along the long flat quay
    await page.keyboard.down('KeyD');
    await page.waitForTimeout(1800);
    await page.screenshot({ path: path.join(ART, `${PREFIX}_walk.png`) });
    const walkStat = await page.evaluate(() => window.oceanCaptain.torque);
    await page.waitForTimeout(700);
    // Sprint right along the long flat quay
    await page.keyboard.down('ShiftLeft');
    await page.waitForTimeout(2100);
    await page.screenshot({ path: path.join(ART, `${PREFIX}_sprint.png`) });
    const sprintStat = await page.evaluate(() => window.oceanCaptain.torque);
    await page.waitForTimeout(900);
    await page.keyboard.up('KeyD');
    await page.keyboard.up('ShiftLeft');
    await page.waitForTimeout(1100);
    const stopStat = await page.evaluate(() => window.oceanCaptain.torque);
    const gaitKB = await stopRecToMp4(page, `${PREFIX}_gait`);
    console.log('GAIT_REPORT:', JSON.stringify({
      gaitKB,
      standSpd: standStat?.speed?.toFixed(2), standFallen: standStat?.fallen,
      walkSpd: walkStat?.speed?.toFixed(2), walkFallen: walkStat?.fallen,
      sprintSpd: sprintStat?.speed?.toFixed(2), sprintFallen: sprintStat?.fallen,
      stopSpd: stopStat?.speed?.toFixed(2), stopFallen: stopStat?.fallen,
    }));
    await page.close();
  }

  // === PAGE 2: Fresh flat quay spawn -> Passive Collapse -> Flat-Palm Push-Up -> Downward Dog -> Stand ===
  {
    const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
    const url = `http://127.0.0.1:${port}/ocean.html?region=lisbon&lat=38.70574&lon=-9.13703&boat=1&view=ship&swellHs=0.5&windSpeed=6.0&sunElev=34&sunAzim=215`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => Boolean(window.oceanCaptain && window.oceanPhotoMode), null, { timeout: 60000 });
    await page.waitForTimeout(1800);
    await page.evaluate(() => {
      window.oceanCaptain.walk();
      for (const el of document.body.children) if (el.tagName !== 'CANVAS') el.style.display = 'none';
    });
    await page.waitForTimeout(1000);
    await page.evaluate(() => {
      if (!window.oceanCaptain.thirdPerson) window.oceanCaptain.toggleView();
      for (let i = 0; i < 30 && window.oceanCaptain.camDistTarget < 3.15; i++) window.oceanCaptain.zoom(+120);
      for (let i = 0; i < 30 && window.oceanCaptain.camDistTarget > 3.35; i++) window.oceanCaptain.zoom(-120);
      window.oceanCaptain.look(3.15, -0.06);
    });
    await page.waitForTimeout(350);

    await startRec(page);
    await page.keyboard.down('KeyD');
    await page.waitForTimeout(450);
    await page.keyboard.up('KeyD');
    await page.evaluate(() => window.oceanCaptain.setTorquePassive(true));
    await page.waitForTimeout(1100);
    await page.evaluate(() => window.oceanCaptain.setTorquePassive(false));
    let sawPushup = false, sawDog = false, stoodTimeMs = -1;
    const t0 = Date.now();
    const stagesSeen = [];
    while (Date.now() - t0 < 10500) {
      const tq = await page.evaluate(() => window.oceanCaptain.torque);
      if (stagesSeen[stagesSeen.length - 1] !== tq.stage) stagesSeen.push(tq.stage);
      if (!sawPushup && tq.stage === 4) {
        sawPushup = true;
        await page.waitForTimeout(250);
        await page.screenshot({ path: path.join(ART, `${PREFIX}_palms_pushup.png`) });
      }
      if (!sawDog && tq.stage === 5) {
        sawDog = true;
        await page.waitForTimeout(280);
        await page.screenshot({ path: path.join(ART, `${PREFIX}_palms_dog.png`) });
      }
      if (!tq.fallen && stoodTimeMs < 0 && Date.now() - t0 > 1500) {
        stoodTimeMs = Date.now() - t0;
        await page.waitForTimeout(1100);
        break;
      }
      await page.waitForTimeout(90);
    }
    const endGetupStat = await page.evaluate(() => window.oceanCaptain.torque);
    const getupKB = await stopRecToMp4(page, `${PREFIX}_getup`);
    console.log('GETUP_REPORT:', JSON.stringify({
      getupKB, stagesSeen, stoodTimeMs, endFallen: endGetupStat?.fallen, endClearance: endGetupStat?.clearance?.toFixed(2),
    }));
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
