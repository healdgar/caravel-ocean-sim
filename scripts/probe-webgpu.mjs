import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';

const srv = http.createServer((_req, res) => { res.end('<!doctype html>'); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;

const chromeWin = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const edgeWin = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const cases = process.platform === 'win32' ? [
  ['chrome-headless-new-d3d12', { executablePath: chromeWin, headless: true, args: ['--headless=new', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-features=WebGPUService', '--disable-gpu-sandbox'] }],
  ['chrome-headless-new-d3d11', { executablePath: chromeWin, headless: true, args: ['--headless=new', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=d3d11', '--enable-features=WebGPUService'] }],
  ['chrome-headless-new-vulkan', { executablePath: chromeWin, headless: true, args: ['--headless=new', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan,WebGPUService'] }],
  ['chrome-channel-new', { channel: 'chrome', headless: true, args: ['--headless=new', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] }],
  ['edge-headless-new', fs.existsSync(edgeWin) ? { executablePath: edgeWin, headless: true, args: ['--headless=new', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] } : null],
  ['chrome-headful-offscreen', { executablePath: chromeWin, headless: false, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--window-position=-2400,-2400', '--window-size=200,200'] }],
].filter((x) => x[1]) : [
  ['mac-metal', { executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--enable-features=WebGPUService'] }],
];

for (const [label, opts] of cases) {
  try {
    const b = await chromium.launch(opts);
    const p = await b.newPage();
    await p.goto(`http://127.0.0.1:${port}/`);
    const info = await p.evaluate(async () => {
      const a = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
      return a ? { vendor: a.info?.vendor, arch: a.info?.architecture, device: a.info?.device, desc: a.info?.description, maxBuf: a.limits.maxStorageBufferBindingSize } : { gpu: !!navigator.gpu, adapter: null };
    });
    console.log(label.padEnd(28), JSON.stringify(info));
    await b.close();
  } catch (e) {
    console.log(label.padEnd(28), 'ERR:', e.message.split('\n')[0].slice(0, 120));
  }
}
srv.close();
