#!/usr/bin/env node
// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Launches the Electron/Dawn desktop app against built docs/ assets.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktopDir = path.join(root, 'desktop');
const docsIndex = path.join(root, 'docs', 'index.html');

if (!fs.existsSync(docsIndex)) {
  console.error('Missing docs/index.html — run `npm run build` first.');
  process.exit(1);
}

const binName = process.platform === 'win32' ? 'electron.cmd' : 'electron';
const electronBin = path.join(desktopDir, 'node_modules', '.bin', binName);
if (!fs.existsSync(electronBin)) {
  console.error([
    'Electron is not installed yet in desktop/.',
    'Install it once (keeps the web repo root lean):',
    '  cd desktop && npm install',
    'Optional: pre-unpack desktop continuum packs for instant cold boot:',
    '  npm run desktop:prepare',
    'Then launch:',
    '  npm run desktop',
  ].join('\n'));
  process.exit(1);
}

const child = spawn(electronBin, [path.join(desktopDir, 'main.mjs'), ...process.argv.slice(2)], {
  cwd: desktopDir,
  stdio: 'inherit',
  env: process.env,
});
child.on('exit', (code) => process.exit(code ?? 0));
