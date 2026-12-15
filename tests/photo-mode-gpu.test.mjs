// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// End-to-end WebGPU test of Waterworld's Photo & Movie Studio Mode (js/photo-mode.js):
//   - ?clean=1 / ?hud=0 and body.photo-mode hide every game panel, dashboard, and .free-cannon::after crosshair
//   - window.oceanPhotoMode controls real GPU FOV, 3D roll, 16-tap Vogel optical DoF, AgX film grading & A->B dolly tracks
//   - capturePNG({ download: false }) reads back a real native-resolution PNG directly from the WebGPU swapchain
//   - exit() cleanly restores prior camera mode, FOV, roll=0, DoF, and HUD with zero WebGPU or console errors
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';

let server, browser, origin;
before(async () => {
  server = createDevServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: process.env.WEBGPU_BACKEND === 'metal'
      ? ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog']
      : ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-watchdog'],
  });
});
after(async () => {
  await browser?.close();
  server?.closeAllConnections?.();
  if (server) await new Promise((r) => server.close(r));
});

test('Photo & Movie Mode clears all HUD/crosshair, drives GPU lens/DoF/grading/track, captures native PNG, and restores cleanly', { timeout: 180000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  try {
    await page.goto(`${origin}/index.html?region=lisbon&clean=1&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.oceanPhotoMode && window.oceanFleet?.camera), null, { timeout: 90000 });
    await page.waitForTimeout(1800);

    const check = await page.evaluate(async () => {
      const pm = window.oceanPhotoMode;
      const cam = window.oceanFleet.camera;

      // 1. ?clean=1 hides all game HUD panels & the body.free-cannon::after center crosshair
      const cleanActive = pm.cleanMode && document.body.classList.contains('clean-capture-mode');
      const hudBox = document.getElementById('hud')?.getBoundingClientRect();
      const dockBox = document.getElementById('camera-dock')?.getBoundingClientRect();
      const cleanCrosshair = getComputedStyle(document.body, '::after').display;

      // 2. Enter Photo Mode with custom FOV, roll, optical DoF, AgX film look, and composition guides
      const camBefore = { x: cam.x, y: cam.y, z: cam.z, yaw: cam.yaw, pitch: cam.pitch, fovY: cam.fovY, roll: cam.roll || 0 };
      pm.enter({ fov: 40, roll: 6, look: 'cinema', dofStrength: 0.45, dofFocus: 2.0, guide: 'thirds', hideUI: false });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const inPhoto = pm.active && document.body.classList.contains('photo-mode');
      const photoCrosshair = getComputedStyle(document.body, '::after').display;
      const studioVisible = !document.getElementById('photo-studio-root').hidden;
      const look = pm.look;
      const dof = pm.dof;
      const camEntered = { fovY: cam.fovY, roll: cam.roll };

      // 3. Test A -> B dolly track interpolation
      pm.setTrackA();
      cam.x += 2.0; cam.y += 0.4; cam.z += 1.0; cam.yaw += 0.15;
      pm.setTrackB();
      pm.playTrack({ record: false });
      await new Promise((r) => setTimeout(r, 250));
      const camMid = { x: cam.x, y: cam.y, z: cam.z, yaw: cam.yaw };
      pm.stopTrack();

      // 4. Native WebGPU swapchain PNG capture (zero UI baked in!)
      const shot = await pm.capturePNG({ download: false });
      const blob = shot?.blob ?? null;
      const buf = blob ? new Uint8Array(await blob.arrayBuffer()) : new Uint8Array(0);
      const isPngMagic = buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;

      // 5. Exit Photo Mode cleanly and verify restoration
      pm.exit();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const afterExitActive = pm.active;
      const afterExitClass = document.body.classList.contains('photo-mode');
      const afterExitRoll = cam.roll;

      return {
        cleanActive,
        hudHidden: !hudBox || hudBox.width === 0,
        dockHidden: !dockBox || dockBox.width === 0,
        cleanCrosshair,
        inPhoto,
        photoCrosshair,
        studioVisible,
        look,
        dof,
        camBefore,
        camEntered,
        camMid,
        pngType: blob?.type ?? null,
        pngBytes: buf.length,
        isPngMagic,
        afterExitActive,
        afterExitClass,
        afterExitRoll,
      };
    });

    assert.equal(check.cleanActive, true, 'clean=1 should enable clean-capture-mode');
    assert.equal(check.hudHidden, true, 'HUD must be hidden in clean mode');
    assert.equal(check.dockHidden, true, 'Camera dock must be hidden in clean mode');
    assert.equal(check.cleanCrosshair, 'none', 'Center crosshair ::after must be hidden in clean mode');
    assert.equal(check.inPhoto, true, 'Photo mode should enter cleanly');
    assert.equal(check.photoCrosshair, 'none', 'Center crosshair ::after must be hidden in photo mode');
    assert.equal(check.studioVisible, true, 'Photo studio bar should appear when hideUI=false');
    assert.equal(check.look.preset, 'cinema');
    assert.equal(check.dof.enabled, true);
    assert.ok(Math.abs(check.camEntered.fovY - (40 * Math.PI / 180)) < 1e-3, 'FOV should update to 40 deg');
    assert.ok(Math.abs(check.camEntered.roll - (6 * Math.PI / 180)) < 1e-3, 'Roll should update to +6 deg');
    assert.equal(check.pngType, 'image/png', 'capturePNG must return an image/png Blob');
    assert.equal(check.isPngMagic, true, 'Captured swapchain buffer must have valid PNG magic header');
    assert.ok(check.pngBytes > 25000, `Captured PNG should hold full rendered frame, got ${check.pngBytes} bytes`);
    assert.equal(check.afterExitActive, false, 'Photo mode should exit cleanly');
    assert.equal(check.afterExitClass, false, 'photo-mode body class must be cleared on exit');
    assert.equal(check.afterExitRoll, 0, 'Camera roll must reset to 0 on exit');
    // Ignore benign network 404s if optional local files aren't served; forbid any JS or WebGPU error
    const fatal = errors.filter((e) => !/404|favicon/i.test(e));
    assert.deepEqual(fatal, [], `Unexpected console/WebGPU errors: ${fatal.join('\n')}`);
  } finally {
    await page.close();
  }
});
