# Waterworld 1550 — Desktop Executable (Electron / Dawn WebGPU)

Runs the exact same WebGPU engine (`docs/`) inside Electron (Chromium + Dawn: Metal-3 on macOS, D3D12 on Windows, Vulkan on Linux) with local SSD streaming and persistent GPU shader caches.

## Quick Start

1. Build the web assets from the repository root:
   ```bash
   npm run build
   ```
2. Install Electron once inside `desktop/` (keeps the root web repo lean):
   ```bash
   cd desktop && npm install && cd ..
   ```
3. *(Optional, recommended for instant cold boot)* Pre-unpack desktop continuum `.gz` atlases to raw verified SSD files (`desktop/raw-assets/`):
   ```bash
   npm run desktop:prepare
   ```
   Even without step 3, the local asset server (`desktop/asset-server.mjs`) lazily unpacks continuum atlases in the background on first launch so every subsequent launch streams raw uncompressed geometry straight off SSD (`X-Waterworld-Raw: 1`, `X-Waterworld-Verified: 1`) with zero gzip decompression and zero SHA-256 re-hashing.
4. Launch the desktop app:
   ```bash
   npm run desktop
   ```

## Packaging Installers

From `desktop/`:
```bash
npm run dist:mac     # macOS .dmg / .app (arm64 + x64)
npm run dist:win     # Windows NSIS .exe
npm run dist:linux   # Linux AppImage
```
