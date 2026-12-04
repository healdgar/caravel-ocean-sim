// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Electron (Chromium/Dawn WebGPU) main process for Waterworld · 1550 — The Living Sea Chronicle.
// Runs the exact same WebGPU engine against bundled local SSD assets with persistent GPU shader cache.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, shell } from 'electron';
import { createDesktopAssetServer } from './asset-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

// Enable hardware WebGPU (Dawn -> Metal-3 on macOS, D3D12 on Windows, Vulkan on Linux)
// and keep Chromium's shader cache persistent across launches.
app.commandLine.appendSwitch('enable-unsafe-webgpu');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
if (process.platform === 'darwin') {
  app.commandLine.appendSwitch('use-angle', 'metal');
}
app.commandLine.appendSwitch('disable-background-timer-throttling');

let assetServer = null;
let mainWindow = null;

function resolvePaths() {
  if (app.isPackaged) {
    const resDir = process.resourcesPath;
    const packagedRaw = path.join(resDir, 'raw-assets');
    return {
      docsDir: path.join(resDir, 'docs'),
      rawDir: fs.existsSync(packagedRaw) ? packagedRaw : path.join(app.getPath('userData'), 'raw-assets'),
      lazyUnpack: !fs.existsSync(packagedRaw),
    };
  }
  const localRaw = path.join(here, 'raw-assets');
  return {
    docsDir: path.join(repoRoot, 'docs'),
    rawDir: fs.existsSync(localRaw) ? localRaw : path.join(app.getPath('userData'), 'raw-assets'),
    lazyUnpack: true,
  };
}

async function createWindow() {
  const { docsDir, rawDir, lazyUnpack } = resolvePaths();
  assetServer = await createDesktopAssetServer({ docsDir, rawDir, lazyUnpack });

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: 'Waterworld · 1550 — The Living Sea Chronicle',
    backgroundColor: '#091820',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(assetServer.origin)) {
      shell.openExternal(url).catch(() => {});
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  const extraQuery = process.env.WATERWORLD_QUERY || '';
  const suffix = extraQuery ? (extraQuery.startsWith('?') ? extraQuery : `?${extraQuery}`) : '';
  await mainWindow.loadURL(`${assetServer.origin}/${suffix}`);

  mainWindow.on('closed', () => { mainWindow = null; });
}

app.whenReady().then(createWindow).catch((err) => {
  console.error('Waterworld desktop startup failed:', err);
  app.exit(1);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && assetServer) {
    createWindow().catch(() => {});
  }
});

app.on('will-quit', () => {
  if (assetServer) {
    assetServer.close().catch(() => {});
    assetServer = null;
  }
});
