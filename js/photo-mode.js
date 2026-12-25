// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Cinema-grade Photo & Movie Mode Studio for Waterworld:
//   - Clears every game panel, dashboard, prompt, toast, and center crosshair (body.photo-mode / body.clean-capture-mode)
//   - Drives real WebGPU camera FOV, 3D roll, 16-tap Vogel optical DoF, AgX film grading, manual sun lighting, and slow-mo
//   - Provides smooth A->B cinematic dolly/pan keyframe tracks for effortless 60 FPS MediaRecorder movies
//   - Captures pure native-resolution PNG stills directly from the WebGPU swapchain (zero UI ever baked in)

import { lookAtAngles, sampleSplineShot } from './camera.js';

const PHOTO_D2R = Math.PI / 180;
const PHOTO_R2D = 180 / Math.PI;

export const PHOTO_LOOK_PRESETS = Object.freeze({
  natural: Object.freeze({
    id: 'natural', label: 'Natural',
    ev: 0, saturation: 1.0, contrast: 1.0, warmth: 0, vignette: 0.10, bloomMul: 1.0,
  }),
  dutch: Object.freeze({
    id: 'dutch', label: 'Dutch Master',
    ev: -0.15, saturation: 0.90, contrast: 1.12, warmth: 0.055, vignette: 0.28, bloomMul: 1.15,
  }),
  cinema: Object.freeze({
    id: 'cinema', label: 'Cinema Gold',
    ev: 0.05, saturation: 1.12, contrast: 1.08, warmth: 0.032, vignette: 0.22, bloomMul: 1.25,
  }),
  vivid: Object.freeze({
    id: 'vivid', label: 'Kodachrome Sun',
    ev: 0.12, saturation: 1.26, contrast: 1.06, warmth: 0.020, vignette: 0.14, bloomMul: 1.10,
  }),
  silver: Object.freeze({
    id: 'silver', label: 'Silver Plate (B&W)',
    ev: 0.0, saturation: 0.0, contrast: 1.18, warmth: 0.015, vignette: 0.34, bloomMul: 0.85,
  }),
});

export const PHOTO_GUIDE_MODES = Object.freeze(['off', 'thirds', 'golden', 'scope']);

function photoStamp() {
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}

function photoTriggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 12000);
}

function photoLerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  return a + diff * t;
}

function photoEase(t, mode) {
  const u = Math.max(0, Math.min(1, t));
  if (mode === 'linear') return u;
  return u * u * u * (u * (u * 6 - 15) + 10); // C2 quintic ease-in-out
}

function photoFovToMm(fovDeg) {
  // 36x24 mm full-frame equivalent focal length from vertical FOV
  const rad = Math.max(8, Math.min(120, fovDeg)) * PHOTO_D2R;
  return Math.round(12 / Math.tan(rad * 0.5));
}

function photoPickVideoMime() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  const prefs = [
    'video/mp4;codecs=avc1.4d002a',
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  return prefs.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

export function createPhotoMode({
  canvas,
  cam,
  params,
  getCameraMode,
  setCameraMode,
  getSimPaused,
  setSimPaused,
  opticalDoF,
  getAstronomyMode,
  setAstronomyManual,
  restoreAstronomy,
  closePanels,
  requestCanvasPNG,
  groundHeightAt = null,
  resolveCamera = null,
  discoverAnchors = null,
  onEnter = null,
  onExit = null,
}) {
  let active = false;
  let uiHidden = false;
  let cleanMode = false;
  let openTab = null; // null (compact bar only) | 'lens' | 'light' | 'track' | 'frame'
  let guideMode = 'off';
  let bakeLetterbox = false;
  let timeScale = 1.0;

  // Real GPU AgX grading state (neutral defaults match Waterworld's native AgX look 1:1)
  const grade = {
    preset: 'natural',
    ev: 0.0,
    saturation: 1.0,
    contrast: 1.0,
    warmth: 0.0,
    vignette: 0.10,
    bloomMul: 1.0,
  };

  // Real GPU Optical DoF state inside Photo Mode
  const dof = {
    enabled: false,
    strength: 0.65,
    focus: 2.2,
    mode: 'dialogue',
  };

  // Cinematic A -> B keyframe track state
  const track = {
    a: null,
    b: null,
    duration: 8.0,
    easing: 'smooth',
    playing: false,
    autoStopRecord: false,
    elapsed: 0,
  };

  // Multi-waypoint MCP / Director Catmull-Rom spline flyover state
  const spline = {
    waypoints: null,
    duration: 10.0,
    easing: 'smooth',
    minClearM: 1.8,
    playing: false,
    autoStopRecord: false,
    elapsed: 0,
    onDone: null,
  };

  // Recording state
  let recorder = null;
  let recChunks = [];
  let recStream = null;
  let recStartMs = 0;
  let recTimerId = null;
  let recMime = '';

  // Saved state to restore cleanly when exiting Photo Mode
  let saved = null;
  let sunTouched = false;
  let shutterBusy = false;

  // --------------------------------------------------------------------------- DOM Construction
  const root = document.createElement('div');
  root.id = 'photo-studio-root';
  root.hidden = true;
  root.setAttribute('aria-label', 'Photo and Movie Studio');

  // Composition guide overlay (pure viewport hairline guide, NEVER baked into canvas capture!)
  const guideLayer = document.createElement('div');
  guideLayer.id = 'photo-studio-guides';
  guideLayer.setAttribute('aria-hidden', 'true');
  guideLayer.dataset.mode = 'off';
  guideLayer.innerHTML = `
    <div class="ps-grid ps-thirds"><i></i><i></i><i></i><i></i></div>
    <div class="ps-grid ps-golden"><i></i><i></i><i></i><i></i></div>
    <div class="ps-scope-top"></div>
    <div class="ps-scope-bot"></div>
  `;

  // Subtle camera shutter flash
  const flashEl = document.createElement('div');
  flashEl.id = 'photo-studio-flash';
  flashEl.setAttribute('aria-hidden', 'true');

  // Minimal floating REC badge (visible even when studio UI is hidden, outside <canvas> so never recorded!)
  const recBadge = document.createElement('div');
  recBadge.id = 'photo-rec-badge';
  recBadge.hidden = true;
  recBadge.innerHTML = '<span class="ps-rec-dot"></span><span class="ps-rec-time">REC 00:00</span>';
  const recTimeLabel = recBadge.querySelector('.ps-rec-time');

  // Floating corner restore pill when Studio UI is hidden (`H`)
  const revealPill = document.createElement('button');
  revealPill.id = 'photo-reveal-pill';
  revealPill.type = 'button';
  revealPill.textContent = 'H · Show Studio · Enter · Snap · R · Rec · O · Exit';
  revealPill.title = 'Restore Photo Studio bar (H)';

  // Mini photo preview toast after snapping a still
  const toastEl = document.createElement('div');
  toastEl.id = 'photo-snap-toast';
  toastEl.hidden = true;
  let toastTimer = null;

  // Expandable control drawer above the compact bottom action bar
  const drawer = document.createElement('section');
  drawer.id = 'photo-studio-drawer';
  drawer.hidden = true;

  // Compact bottom dock bar
  const bar = document.createElement('div');
  bar.id = 'photo-studio-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Photo and Movie controls');

  const mkBtn = (label, { cls = '', title = '', onClick = null } = {}) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `ps-btn ${cls}`.trim();
    b.textContent = label;
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  };

  const snapBtn = mkBtn('📷 Snap', { cls: 'ps-btn-primary', title: 'Capture full-resolution PNG without UI (Enter)', onClick: () => capturePNG({ download: true }) });
  const recBtn = mkBtn('⏺ Movie', { cls: 'ps-btn-rec', title: 'Start / stop 60 FPS borderless movie recording (R)', onClick: () => toggleRecording() });
  const pauseBtn = mkBtn('⏸ Freeze', { title: 'Freeze / resume waves, ships & townsfolk (P)', onClick: () => toggleFreeze() });

  const tabBtns = new Map();
  for (const [id, label, tip] of [
    ['lens', 'Lens & DoF', 'Focal length, camera roll, fly speed & optical bokeh'],
    ['light', 'Light & Film', 'Sun angle, AgX exposure, vignette & film looks'],
    ['track', 'Dolly A→B', 'Smooth keyframe camera motion for cinematic movies'],
    ['frame', 'Guides', 'Rule of thirds, golden ratio & 2.39:1 scope guides'],
  ]) {
    const b = mkBtn(label, { cls: 'ps-tab', title: tip, onClick: () => setOpenTab(openTab === id ? null : id) });
    tabBtns.set(id, b);
  }

  const hideUiBtn = mkBtn('Hide UI', { title: 'Hide Photo Studio bar for pure canvas (H)', onClick: () => setUIHidden(true) });
  const exitBtn = mkBtn('✕ Exit', { cls: 'ps-btn-exit', title: 'Exit Photo Mode and restore HUD (O / Esc)', onClick: () => exit() });

  bar.append(snapBtn, recBtn, pauseBtn, ...tabBtns.values(), hideUiBtn, exitBtn);
  root.append(guideLayer, flashEl, recBadge, revealPill, toastEl, drawer, bar);
  document.body.append(root);

  // Helper to build a labeled range row inside the drawer
  function mkSlider(label, { min, max, step, value, fmt = (v) => String(v), onInput }) {
    const row = document.createElement('label');
    row.className = 'ps-slider-row';
    const name = document.createElement('span');
    name.className = 'ps-slider-label';
    name.textContent = label;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    const out = document.createElement('output');
    out.textContent = fmt(value);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      out.textContent = fmt(v);
      onInput(v);
    });
    row.append(name, input, out);
    return {
      row, input, out,
      set(v) { input.value = String(v); out.textContent = fmt(v); },
    };
  }

  // --------------------------------------------------------------------------- Drawer Panes
  const panes = {};

  // --- Pane 1: Lens & Optical Bokeh DoF ---
  const lensPane = document.createElement('div');
  lensPane.className = 'ps-pane';
  const fovSlider = mkSlider('Focal Length', {
    min: 18, max: 90, step: 0.5, value: 58,
    fmt: (v) => `${photoFovToMm(v)}mm (${v.toFixed(0)}°)`,
    onInput: (v) => { cam.fovY = v * PHOTO_D2R; },
  });
  const rollSlider = mkSlider('Camera Roll', {
    min: -45, max: 45, step: 0.5, value: 0,
    fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}°`,
    onInput: (v) => { cam.roll = v * PHOTO_D2R; },
  });
  const speedSlider = mkSlider('Fly Speed', {
    min: 0.4, max: 45, step: 0.2, value: 4.2,
    fmt: (v) => `${v.toFixed(1)} m/s`,
    onInput: (v) => { cam.speed = v; },
  });
  const dofRow = document.createElement('div');
  dofRow.className = 'ps-chip-row';
  const dofToggleBtn = mkBtn('Bokeh DoF: Off', {
    onClick: () => {
      dof.enabled = !dof.enabled;
      syncDoF();
      syncUI();
    },
  });
  const lensPresetsRow = document.createElement('div');
  lensPresetsRow.className = 'ps-chip-row';
  for (const [label, deg] of [['24mm Wide', 74], ['35mm Film', 54], ['50mm Std', 40], ['85mm Portrait', 25], ['Level Roll', null]]) {
    lensPresetsRow.append(mkBtn(label, {
      cls: 'ps-chip',
      onClick: () => {
        if (deg === null) { cam.roll = 0; rollSlider.set(0); }
        else { cam.fovY = deg * PHOTO_D2R; fovSlider.set(deg); }
      },
    }));
  }
  const dofStrengthSlider = mkSlider('Bokeh Blur', {
    min: 0, max: 1, step: 0.02, value: dof.strength,
    fmt: (v) => `${Math.round(v * 100)}%`,
    onInput: (v) => { dof.strength = v; if (v > 0.01) dof.enabled = true; syncDoF(); syncUI(); },
  });
  // Logarithmic focus distance slider [0..1] -> [0.6 m .. 60 m] for razor-sharp close-up portrait focus
  const focusToU = (m) => Math.log(Math.max(0.6, Math.min(60, m)) / 0.6) / Math.log(60 / 0.6);
  const uToFocus = (u) => 0.6 * Math.pow(60 / 0.6, Math.max(0, Math.min(1, u)));
  const dofFocusSlider = mkSlider('Focus Dist', {
    min: 0, max: 1, step: 0.005, value: focusToU(dof.focus),
    fmt: (u) => { const m = uToFocus(u); return m < 10 ? `${m.toFixed(2)} m` : `${m.toFixed(1)} m`; },
    onInput: (u) => { dof.focus = uToFocus(u); if (!dof.enabled) dof.enabled = true; syncDoF(); syncUI(); },
  });
  dofRow.append(dofToggleBtn);
  lensPane.append(lensPresetsRow, fovSlider.row, rollSlider.row, speedSlider.row, dofRow, dofStrengthSlider.row, dofFocusSlider.row);
  panes.lens = lensPane;

  // --- Pane 2: Light, Time Speed & AgX Film Grading ---
  const lightPane = document.createElement('div');
  lightPane.className = 'ps-pane';
  const lookRow = document.createElement('div');
  lookRow.className = 'ps-chip-row';
  const lookBtns = new Map();
  for (const preset of Object.values(PHOTO_LOOK_PRESETS)) {
    const b = mkBtn(preset.label, { cls: 'ps-chip', onClick: () => applyLookPreset(preset.id) });
    lookBtns.set(preset.id, b);
    lookRow.append(b);
  }
  const sunPresetsRow = document.createElement('div');
  sunPresetsRow.className = 'ps-chip-row';
  for (const [label, elev, az] of [
    ['Golden Hour', 10, 115],
    ['High Noon', 56, 165],
    ['Crimson Sunset', 3.5, 255],
    ['Blue Hour', -2.5, 275],
  ]) {
    sunPresetsRow.append(mkBtn(label, {
      cls: 'ps-chip',
      onClick: () => {
        sunTouched = true;
        setAstronomyManual?.(elev, az);
        sunElevSlider.set(elev);
        sunAzSlider.set(az);
      },
    }));
  }
  const sunElevSlider = mkSlider('Sun Height', {
    min: -6, max: 75, step: 0.5, value: params.sunElev ?? 28,
    fmt: (v) => `${v.toFixed(1)}°`,
    onInput: (v) => { sunTouched = true; setAstronomyManual?.(v, params.sunAzim); },
  });
  const sunAzSlider = mkSlider('Sun Angle', {
    min: 0, max: 360, step: 1, value: params.sunAzim ?? 145,
    fmt: (v) => `${Math.round(v)}°`,
    onInput: (v) => { sunTouched = true; setAstronomyManual?.(params.sunElev, v); },
  });
  const evSlider = mkSlider('Exposure EV', {
    min: -2.0, max: 2.0, step: 0.05, value: 0,
    fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`,
    onInput: (v) => { grade.ev = v; grade.preset = 'custom'; syncUI(); },
  });
  const vigSlider = mkSlider('Vignette', {
    min: 0, max: 0.70, step: 0.02, value: grade.vignette,
    fmt: (v) => `${Math.round((v / 0.70) * 100)}%`,
    onInput: (v) => { grade.vignette = v; grade.preset = 'custom'; syncUI(); },
  });
  const satSlider = mkSlider('Saturation', {
    min: 0, max: 1.8, step: 0.02, value: grade.saturation,
    fmt: (v) => `${Math.round(v * 100)}%`,
    onInput: (v) => { grade.saturation = v; grade.preset = 'custom'; syncUI(); },
  });
  const conSlider = mkSlider('Contrast', {
    min: 0.75, max: 1.35, step: 0.01, value: grade.contrast,
    fmt: (v) => `${Math.round(v * 100)}%`,
    onInput: (v) => { grade.contrast = v; grade.preset = 'custom'; syncUI(); },
  });
  const warmSlider = mkSlider('Warmth', {
    min: -0.18, max: 0.18, step: 0.005, value: grade.warmth,
    fmt: (v) => `${v >= 0 ? '+' : ''}${Math.round(v * 100)}`,
    onInput: (v) => { grade.warmth = v; grade.preset = 'custom'; syncUI(); },
  });
  const speedRow = document.createElement('div');
  speedRow.className = 'ps-chip-row';
  const speedLabel = document.createElement('span');
  speedLabel.className = 'ps-inline-label';
  speedLabel.textContent = 'Motion:';
  speedRow.append(speedLabel);
  const timeScaleBtns = new Map();
  for (const sc of [0.1, 0.25, 0.5, 1.0]) {
    const b = mkBtn(`${sc}×`, {
      cls: 'ps-chip',
      onClick: () => {
        timeScale = sc;
        if (getSimPaused()) setSimPaused(false);
        syncUI();
      },
    });
    timeScaleBtns.set(sc, b);
    speedRow.append(b);
  }
  lightPane.append(lookRow, sunPresetsRow, sunElevSlider.row, sunAzSlider.row, evSlider.row, vigSlider.row, satSlider.row, conSlider.row, warmSlider.row, speedRow);
  panes.light = lightPane;

  // --- Pane 3: Cinematic A -> B Dolly / Pan Track ---
  const trackPane = document.createElement('div');
  trackPane.className = 'ps-pane';
  const trackInfo = document.createElement('p');
  trackInfo.className = 'ps-help';
  trackInfo.textContent = 'Fly to Start pose (Set A), fly to End pose (Set B), then Preview or Record a smooth 60 FPS tracking shot.';
  const trackRow1 = document.createElement('div');
  trackRow1.className = 'ps-chip-row';
  const setABtn = mkBtn('Set A (1)', { cls: 'ps-chip', onClick: () => setTrackA() });
  const setBBtn = mkBtn('Set B (2)', { cls: 'ps-chip', onClick: () => setTrackB() });
  const goABtn = mkBtn('Go A', { cls: 'ps-chip', onClick: () => jumpToPose(track.a) });
  const goBBtn = mkBtn('Go B', { cls: 'ps-chip', onClick: () => jumpToPose(track.b) });
  trackRow1.append(setABtn, setBBtn, goABtn, goBBtn);

  const trackDurRow = document.createElement('div');
  trackDurRow.className = 'ps-chip-row';
  const durLbl = document.createElement('span');
  durLbl.className = 'ps-inline-label';
  durLbl.textContent = 'Duration:';
  trackDurRow.append(durLbl);
  const durBtns = new Map();
  for (const sec of [4, 8, 15, 30]) {
    const b = mkBtn(`${sec}s`, { cls: 'ps-chip', onClick: () => { track.duration = sec; syncUI(); } });
    durBtns.set(sec, b);
    trackDurRow.append(b);
  }
  const easeBtn = mkBtn('Ease: Smooth', {
    cls: 'ps-chip',
    onClick: () => { track.easing = track.easing === 'smooth' ? 'linear' : 'smooth'; syncUI(); },
  });
  trackDurRow.append(easeBtn);

  const trackRow2 = document.createElement('div');
  trackRow2.className = 'ps-chip-row';
  const previewTrackBtn = mkBtn('▶ Preview A→B (3)', { cls: 'ps-chip', onClick: () => playTrack({ record: false }) });
  const recordTrackBtn = mkBtn('⏺ Record A→B Movie', { cls: 'ps-chip ps-btn-rec', onClick: () => playTrack({ record: true }) });
  const stopTrackBtn = mkBtn('⏹ Stop Track', { cls: 'ps-chip', onClick: () => stopTrack() });
  trackRow2.append(previewTrackBtn, recordTrackBtn, stopTrackBtn);
  trackPane.append(trackInfo, trackRow1, trackDurRow, trackRow2);
  panes.track = trackPane;

  // --- Pane 4: Guides & Framing ---
  const framePane = document.createElement('div');
  framePane.className = 'ps-pane';
  const guideRow = document.createElement('div');
  guideRow.className = 'ps-chip-row';
  const guideBtns = new Map();
  for (const [m, lbl] of [['off', 'No Grid'], ['thirds', 'Rule of Thirds'], ['golden', 'Golden Ratio'], ['scope', '2.39:1 Scope']]) {
    const b = mkBtn(lbl, { cls: 'ps-chip', onClick: () => setGuide(m) });
    guideBtns.set(m, b);
    guideRow.append(b);
  }
  const letterboxLabel = document.createElement('label');
  letterboxLabel.className = 'ps-check-row';
  const letterboxCheck = document.createElement('input');
  letterboxCheck.type = 'checkbox';
  letterboxCheck.checked = bakeLetterbox;
  letterboxCheck.addEventListener('change', () => { bakeLetterbox = letterboxCheck.checked; });
  const letterboxTxt = document.createElement('span');
  letterboxTxt.textContent = 'Crop PNG stills to 2.39:1 Cinemascope aspect ratio';
  letterboxLabel.append(letterboxCheck, letterboxTxt);
  const frameHelp = document.createElement('p');
  frameHelp.className = 'ps-help';
  frameHelp.textContent = 'Shortcuts: WASD fly · Q/E down/up · Drag look · Enter snap PNG · R record movie · P freeze · H hide UI · G guides · O/Esc exit.';
  framePane.append(guideRow, letterboxLabel, frameHelp);
  panes.frame = framePane;

  revealPill.addEventListener('click', () => setUIHidden(false));

  // --------------------------------------------------------------------------- Core Helpers
  function syncDoF() {
    if (!opticalDoF) return;
    if (active && dof.enabled) {
      opticalDoF.manualMode = dof.mode;
      opticalDoF.manualStrength = dof.strength;
      opticalDoF.manualFocus = dof.focus;
    } else if (active) {
      opticalDoF.manualMode = null;
      opticalDoF.manualStrength = 0;
      opticalDoF.manualFocus = null;
    }
  }

  function applyLookPreset(id) {
    const p = PHOTO_LOOK_PRESETS[id] || PHOTO_LOOK_PRESETS.natural;
    grade.preset = p.id;
    grade.ev = p.ev;
    grade.saturation = p.saturation;
    grade.contrast = p.contrast;
    grade.warmth = p.warmth;
    grade.vignette = p.vignette;
    grade.bloomMul = p.bloomMul;
    evSlider.set(grade.ev);
    vigSlider.set(grade.vignette);
    satSlider.set(grade.saturation);
    conSlider.set(grade.contrast);
    warmSlider.set(grade.warmth);
    syncUI();
  }

  function setGuide(mode) {
    guideMode = PHOTO_GUIDE_MODES.includes(mode) ? mode : 'off';
    guideLayer.dataset.mode = guideMode;
    syncUI();
  }

  function setOpenTab(id) {
    openTab = id && panes[id] ? id : null;
    drawer.innerHTML = '';
    if (openTab) {
      drawer.append(panes[openTab]);
      drawer.hidden = false;
    } else {
      drawer.hidden = true;
    }
    syncUI();
  }

  function setUIHidden(hidden) {
    uiHidden = Boolean(hidden);
    document.body.classList.toggle('photo-ui-hidden', active && uiHidden);
    if (uiHidden) setOpenTab(null);
    syncUI();
  }

  function setCleanMode(on) {
    cleanMode = Boolean(on);
    document.body.classList.toggle('clean-capture-mode', cleanMode);
    if (cleanMode) closePanels?.();
    return cleanMode;
  }

  function snapshotPose() {
    return {
      x: cam.x, y: cam.y, z: cam.z,
      yaw: cam.yaw, pitch: cam.pitch, roll: cam.roll || 0,
      fovY: cam.fovY, dofFocus: dof.focus,
    };
  }

  function jumpToPose(pose) {
    if (!pose) return;
    cam.x = pose.x; cam.y = pose.y; cam.z = pose.z;
    cam.yaw = pose.yaw; cam.pitch = pose.pitch; cam.roll = pose.roll || 0;
    cam.fovY = pose.fovY;
    dof.focus = pose.dofFocus ?? dof.focus;
    fovSlider.set(cam.fovY * PHOTO_R2D);
    rollSlider.set((cam.roll || 0) * PHOTO_R2D);
    dofFocusSlider.set(focusToU(dof.focus));
    syncDoF();
  }

  function setTrackA() { track.a = snapshotPose(); syncUI(); showToast('Keyframe A saved'); }
  function setTrackB() { track.b = snapshotPose(); syncUI(); showToast('Keyframe B saved'); }

  function playTrack({ record = false } = {}) {
    if (!track.a || !track.b) {
      showToast('Set both A and B poses first');
      return;
    }
    track.elapsed = 0;
    track.playing = true;
    track.autoStopRecord = Boolean(record);
    jumpToPose(track.a);
    if (record && !recorder) {
      startRecording();
      setUIHidden(true);
    }
    syncUI();
  }

  function stopTrack() {
    track.playing = false;
    if (track.autoStopRecord && recorder) {
      track.autoStopRecord = false;
      stopRecording();
      setUIHidden(false);
    }
    syncUI();
  }

  function toggleFreeze() {
    setSimPaused(!getSimPaused());
    syncUI();
  }

  function showToast(msg, imgUrl = null) {
    if (toastTimer) clearTimeout(toastTimer);
    toastEl.innerHTML = '';
    if (imgUrl) {
      const img = document.createElement('img');
      img.src = imgUrl;
      img.alt = 'Captured photo thumbnail';
      toastEl.append(img);
    }
    const span = document.createElement('span');
    span.textContent = msg;
    toastEl.append(span);
    toastEl.hidden = false;
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
      if (imgUrl) URL.revokeObjectURL(imgUrl);
    }, 3200);
  }

  function triggerShutterFlash() {
    flashEl.classList.remove('is-flashing');
    void flashEl.offsetWidth;
    flashEl.classList.add('is-flashing');
  }

  // --------------------------------------------------------------------------- PNG Photo Capture
  async function capturePNG({ download = false, letterbox = bakeLetterbox, filename = null } = {}) {
    if (shutterBusy) return null;
    shutterBusy = true;
    try {
      if (active && download) triggerShutterFlash();
      let blob, width, height;
      if (typeof requestCanvasPNG === 'function') {
        const res = await requestCanvasPNG({ letterbox });
        blob = res.blob;
        width = res.width;
        height = res.height;
      } else {
        blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        width = canvas.width;
        height = canvas.height;
      }
      if (!blob) return null;
      const outName = filename || `waterworld-photo-${photoStamp()}.png`;
      if (download) {
        photoTriggerDownload(blob, outName);
        if (active) showToast(`Saved ${width}×${height} PNG`, URL.createObjectURL(blob));
      }
      return { blob, width, height, filename: outName };
    } finally {
      shutterBusy = false;
    }
  }

  // --------------------------------------------------------------------------- 60 FPS Movie Recording
  function updateRecTimer() {
    if (!recorder) return;
    const sec = Math.max(0, Math.floor((performance.now() - recStartMs) / 1000));
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    recTimeLabel.textContent = `REC ${mm}:${ss}`;
  }

  function startRecording({ fps = 60, bitsPerSecond = 18_000_000 } = {}) {
    if (recorder) return true;
    if (typeof canvas.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
      showToast('Video recording unsupported in this browser');
      return false;
    }
    try {
      recStream = canvas.captureStream(fps);
      recMime = photoPickVideoMime();
      recChunks = [];
      const opts = recMime ? { mimeType: recMime, videoBitsPerSecond: bitsPerSecond } : { videoBitsPerSecond: bitsPerSecond };
      recorder = new MediaRecorder(recStream, opts);
      recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) recChunks.push(ev.data); };
      recorder.onstop = () => {
        const mime = recMime || 'video/webm';
        const ext = mime.includes('mp4') ? 'mp4' : 'webm';
        const blob = new Blob(recChunks, { type: mime });
        const outName = `waterworld-movie-${photoStamp()}.${ext}`;
        if (blob.size > 0) {
          photoTriggerDownload(blob, outName);
          showToast(`Saved movie (${(blob.size / (1024 * 1024)).toFixed(1)} MB)`);
        }
        recStream?.getTracks?.().forEach((t) => t.stop());
        recStream = null;
        recChunks = [];
        recorder = null;
        if (recTimerId) { clearInterval(recTimerId); recTimerId = null; }
        recBadge.hidden = true;
        syncUI();
      };
      recorder.start(250);
      recStartMs = performance.now();
      recBadge.hidden = false;
      updateRecTimer();
      recTimerId = setInterval(updateRecTimer, 250);
      syncUI();
      return true;
    } catch (err) {
      recorder = null;
      recStream?.getTracks?.().forEach((t) => t.stop());
      recStream = null;
      showToast(`Recording failed: ${err?.message || err}`);
      return false;
    }
  }

  function stopRecording() {
    if (!recorder) return;
    try { if (recorder.state !== 'inactive') recorder.stop(); } catch {}
  }

  function toggleRecording() {
    if (recorder) stopRecording();
    else startRecording();
  }

  // --------------------------------------------------------------------------- UI Sync
  function syncUI() {
    const paused = Boolean(getSimPaused());
    pauseBtn.textContent = paused ? '▶ Resume' : '⏸ Freeze';
    pauseBtn.classList.toggle('is-active', paused);
    recBtn.textContent = recorder ? '⏹ Stop' : '⏺ Movie';
    recBtn.classList.toggle('is-recording', Boolean(recorder));
    for (const [id, b] of tabBtns) b.classList.toggle('is-active', openTab === id);
    dofToggleBtn.textContent = dof.enabled ? 'Bokeh DoF: On' : 'Bokeh DoF: Off';
    dofToggleBtn.classList.toggle('is-active', dof.enabled);
    for (const [id, b] of lookBtns) b.classList.toggle('is-active', grade.preset === id);
    for (const [sc, b] of timeScaleBtns) b.classList.toggle('is-active', !paused && Math.abs(timeScale - sc) < 0.01);
    for (const [m, b] of guideBtns) b.classList.toggle('is-active', guideMode === m);
    setABtn.classList.toggle('is-active', Boolean(track.a));
    setBBtn.classList.toggle('is-active', Boolean(track.b));
    goABtn.disabled = !track.a;
    goBBtn.disabled = !track.b;
    previewTrackBtn.disabled = !(track.a && track.b) || track.playing;
    recordTrackBtn.disabled = !(track.a && track.b) || track.playing;
    stopTrackBtn.disabled = !track.playing;
    for (const [sec, b] of durBtns) b.classList.toggle('is-active', track.duration === sec);
    easeBtn.textContent = `Ease: ${track.easing === 'smooth' ? 'Smooth' : 'Linear'}`;
  }

  // --------------------------------------------------------------------------- Lifecycle
  function enter(opts = {}) {
    if (!active) {
      saved = {
        cameraMode: getCameraMode(),
        x: cam.x, y: cam.y, z: cam.z,
        yaw: cam.yaw, pitch: cam.pitch, roll: cam.roll || 0,
        fovY: cam.fovY, speed: cam.speed,
        paused: getSimPaused(),
        astroMode: getAstronomyMode?.() ?? 'manual',
        sunElev: params.sunElev,
        sunAzim: params.sunAzim,
        dofStrength: opticalDoF?.manualStrength ?? null,
        dofFocus: opticalDoF?.manualFocus ?? null,
        dofMode: opticalDoF?.manualMode ?? null,
      };
      sunTouched = false;
      active = true;
      closePanels?.();
      // Transition cleanly into damped free camera right from the current world eye position
      if (getCameraMode() !== 'free') setCameraMode('free');
      document.body.classList.add('photo-mode');
      root.hidden = false;
      fovSlider.set(cam.fovY * PHOTO_R2D);
      rollSlider.set((cam.roll || 0) * PHOTO_R2D);
      speedSlider.set(cam.speed);
      sunElevSlider.set(params.sunElev ?? 28);
      sunAzSlider.set(params.sunAzim ?? 145);
      onEnter?.();
    }
    if (opts.fov !== undefined) { cam.fovY = Math.max(12, Math.min(110, Number(opts.fov))) * PHOTO_D2R; fovSlider.set(cam.fovY * PHOTO_R2D); }
    if (opts.roll !== undefined) { cam.roll = Number(opts.roll) * PHOTO_D2R; rollSlider.set(cam.roll * PHOTO_R2D); }
    if (opts.speed !== undefined) { cam.speed = Number(opts.speed); speedSlider.set(cam.speed); }
    if (opts.dofStrength !== undefined) { dof.strength = Number(opts.dofStrength); dof.enabled = dof.strength > 0.001; dofStrengthSlider.set(dof.strength); }
    if (opts.dofFocus !== undefined) { dof.focus = Number(opts.dofFocus); dofFocusSlider.set(focusToU(dof.focus)); }
    if (opts.look) applyLookPreset(opts.look);
    if (opts.ev !== undefined) { grade.ev = Number(opts.ev); evSlider.set(grade.ev); }
    if (opts.sun !== undefined || opts.az !== undefined) {
      sunTouched = true;
      setAstronomyManual?.(opts.sun ?? params.sunElev, opts.az ?? params.sunAzim);
      sunElevSlider.set(params.sunElev);
      sunAzSlider.set(params.sunAzim);
    }
    if (opts.paused !== undefined) setSimPaused(Boolean(opts.paused));
    if (opts.timeScale !== undefined) timeScale = Math.max(0.05, Math.min(2.0, Number(opts.timeScale) || 1.0));
    if (opts.guide) setGuide(opts.guide);
    setUIHidden(Boolean(opts.hideUI));
    syncDoF();
    syncUI();
    return true;
  }

  function exit({ keepLighting = false } = {}) {
    if (!active) return false;
    stopTrack();
    if (recorder) stopRecording();
    active = false;
    uiHidden = false;
    timeScale = 1.0;
    setOpenTab(null);
    document.body.classList.remove('photo-mode', 'photo-ui-hidden');
    root.hidden = true;
    cam.roll = 0;
    if (saved) {
      cam.fovY = saved.fovY;
      cam.speed = saved.speed;
      if (opticalDoF) {
        opticalDoF.manualStrength = saved.dofStrength;
        opticalDoF.manualFocus = saved.dofFocus;
        opticalDoF.manualMode = saved.dofMode;
      }
      if (sunTouched && !keepLighting) {
        restoreAstronomy?.(saved.astroMode, saved.sunElev, saved.sunAzim);
      }
      if (saved.paused !== getSimPaused()) setSimPaused(saved.paused);
      if (saved.cameraMode !== getCameraMode()) setCameraMode(saved.cameraMode);
      saved = null;
    }
    onExit?.();
    return false;
  }

  function applyShotPose(shot, { allowWallClip = false } = {}) {
    if (!shot) return null;
    if (getCameraMode() !== 'free') setCameraMode('free');
    let ex = shot.eye[0], ey = shot.eye[1], ez = shot.eye[2];
    if (!allowWallClip && typeof resolveCamera === 'function') {
      const safe = resolveCamera(ex, ey, ez, cam.x, cam.y, cam.z);
      if (safe) { ex = safe.x; ey = safe.y; ez = safe.z; }
    }
    cam.x = ex;
    cam.y = ey;
    cam.z = ez;
    if (shot.target) {
      const a = lookAtAngles([ex, ey, ez], shot.target);
      cam.yaw = a.yaw;
      cam.pitch = a.pitch;
    } else {
      cam.yaw = shot.yaw;
      cam.pitch = shot.pitch;
    }
    cam.roll = (shot.roll ?? 0) * PHOTO_D2R;
    if (Number.isFinite(shot.fov)) {
      cam.fovY = Math.max(12, Math.min(110, shot.fov)) * PHOTO_D2R;
      fovSlider.set(cam.fovY * PHOTO_R2D);
    }
    rollSlider.set((cam.roll || 0) * PHOTO_R2D);
    if (Number.isFinite(shot.dofStrength)) {
      dof.strength = Math.max(0, Math.min(1, shot.dofStrength));
      dof.enabled = dof.strength > 0.001;
      dofStrengthSlider.set(dof.strength);
    }
    if (Number.isFinite(shot.dofFocus)) {
      dof.focus = Math.max(0.6, Math.min(600, shot.dofFocus));
      dofFocusSlider.set(focusToU(Math.min(60, dof.focus)));
    }
    if (Number.isFinite(shot.dofStrength) || Number.isFinite(shot.dofFocus)) syncDoF();
    return shot;
  }

  function lookAt(eye, target, { fov, roll = 0, dofFocus, dofStrength } = {}) {
    if (!Array.isArray(eye) || !Array.isArray(target)) return null;
    const { yaw, pitch } = lookAtAngles(eye, target);
    return applyShotPose({ eye, target, yaw, pitch, fov, roll, dofFocus, dofStrength });
  }

  function setSpline(waypoints, { duration = 10.0, easing = 'smooth', minClearM = 1.8 } = {}) {
    if (!Array.isArray(waypoints) || waypoints.length < 2) return false;
    spline.waypoints = waypoints.map((w) => ({
      eye: [Number(w.eye[0]), Number(w.eye[1]), Number(w.eye[2])],
      target: [Number(w.target[0]), Number(w.target[1]), Number(w.target[2])],
      ...(Number.isFinite(w.fov) ? { fov: Number(w.fov) } : {}),
      ...(Number.isFinite(w.roll) ? { roll: Number(w.roll) } : {}),
      ...(Number.isFinite(w.dofFocus) ? { dofFocus: Number(w.dofFocus) } : {}),
      ...(Number.isFinite(w.dofStrength) ? { dofStrength: Number(w.dofStrength) } : {}),
    }));
    spline.duration = Math.max(0.5, Number(duration) || 10.0);
    spline.easing = easing;
    spline.minClearM = Math.max(0, Number(minClearM) || 0);
    spline.elapsed = 0;
    spline.playing = false;
    return true;
  }

  function seekSpline(u) {
    if (!spline.waypoints?.length) return null;
    const clamped = Math.max(0, Math.min(1, Number(u) || 0));
    spline.elapsed = clamped * spline.duration;
    const shot = sampleSplineShot(spline.waypoints, clamped, {
      easing: spline.easing,
      groundHeightAt,
      minClearM: spline.minClearM,
      resolveCamera,
    });
    return applyShotPose(shot);
  }

  function seekSplineSeconds(sec) {
    return seekSpline((Number(sec) || 0) / Math.max(0.5, spline.duration));
  }

  function stopSpline() {
    const wasAuto = spline.autoStopRecord;
    const cb = spline.onDone;
    spline.playing = false;
    spline.autoStopRecord = false;
    spline.onDone = null;
    if (wasAuto && recorder) stopRecording();
    cb?.();
  }

  function playSpline({ record = false, onDone = null } = {}) {
    if (!spline.waypoints?.length) return false;
    if (!active) enter({ hideUI: true });
    stopTrack();
    spline.elapsed = 0;
    spline.playing = true;
    spline.autoStopRecord = Boolean(record);
    spline.onDone = typeof onDone === 'function' ? onDone : null;
    seekSpline(0);
    if (record && !recorder) startRecording();
    return true;
  }

  function state() {
    return {
      active,
      uiHidden,
      cleanMode,
      cameraMode: getCameraMode(),
      eye: [cam.x, cam.y, cam.z],
      yaw: cam.yaw,
      pitch: cam.pitch,
      rollDeg: (cam.roll || 0) * PHOTO_R2D,
      fovDeg: cam.fovY * PHOTO_R2D,
      look: { ...grade },
      dof: { ...dof },
      sunElev: params.sunElev,
      sunAzim: params.sunAzim,
      recording: Boolean(recorder),
      spline: {
        count: spline.waypoints?.length ?? 0,
        duration: spline.duration,
        playing: spline.playing,
        progress: spline.duration > 0 ? Math.min(1, spline.elapsed / spline.duration) : 0,
      },
    };
  }

  function step(realDt) {
    if (spline.playing && spline.waypoints?.length) {
      spline.elapsed += Math.max(0, Math.min(0.1, realDt));
      const rawT = spline.elapsed / Math.max(0.5, spline.duration);
      seekSpline(rawT);
      if (rawT >= 1.0) stopSpline();
      return;
    }
    if (!active || !track.playing || !track.a || !track.b) return;
    track.elapsed += Math.max(0, Math.min(0.1, realDt));
    const rawT = track.elapsed / Math.max(0.5, track.duration);
    const t = photoEase(rawT, track.easing);
    const a = track.a, b = track.b;
    const prevX = cam.x, prevY = cam.y, prevZ = cam.z;
    let nx = a.x + (b.x - a.x) * t;
    let ny = a.y + (b.y - a.y) * t;
    let nz = a.z + (b.z - a.z) * t;
    if (typeof resolveCamera === 'function') {
      const safe = resolveCamera(nx, ny, nz, prevX, prevY, prevZ);
      if (safe) { nx = safe.x; ny = safe.y; nz = safe.z; }
    }
    cam.x = nx;
    cam.y = ny;
    cam.z = nz;
    cam.yaw = photoLerpAngle(a.yaw, b.yaw, t);
    cam.pitch = a.pitch + (b.pitch - a.pitch) * t;
    cam.roll = (a.roll || 0) + ((b.roll || 0) - (a.roll || 0)) * t;
    cam.fovY = a.fovY + (b.fovY - a.fovY) * t;
    if (dof.enabled && Number.isFinite(a.dofFocus) && Number.isFinite(b.dofFocus)) {
      dof.focus = a.dofFocus + (b.dofFocus - a.dofFocus) * t;
      syncDoF();
    }
    if (rawT >= 1.0) {
      stopTrack();
    }
  }

  function applyCompositeGrading(compData) {
    if (!active) return;
    if (Math.abs(grade.ev) > 1e-4) compData[0] *= Math.pow(2, grade.ev);
    compData[1] *= grade.bloomMul;
    compData[3] = grade.vignette;
    compData[4] *= grade.saturation;
    compData[5] *= grade.contrast;
    compData[6] += grade.warmth;
  }

  function handleKeyDown(e) {
    if (!active) return false;
    if (e.code === 'Escape') {
      e.preventDefault();
      if (uiHidden) setUIHidden(false);
      else if (openTab) setOpenTab(null);
      else exit();
      return true;
    }
    if (e.code === 'KeyO' && !e.repeat) { e.preventDefault(); exit(); return true; }
    if (e.code === 'KeyH' && !e.repeat) { e.preventDefault(); setUIHidden(!uiHidden); return true; }
    if (e.code === 'Enter' && !e.repeat) { e.preventDefault(); capturePNG({ download: true }); return true; }
    if (e.code === 'KeyR' && !e.repeat) { e.preventDefault(); toggleRecording(); return true; }
    if (e.code === 'KeyP' && !e.repeat) { e.preventDefault(); toggleFreeze(); return true; }
    if (e.code === 'KeyG' && !e.repeat) {
      e.preventDefault();
      const idx = (PHOTO_GUIDE_MODES.indexOf(guideMode) + 1) % PHOTO_GUIDE_MODES.length;
      setGuide(PHOTO_GUIDE_MODES[idx]);
      return true;
    }
    if (e.code === 'Digit1' && !e.repeat) { e.preventDefault(); setTrackA(); return true; }
    if (e.code === 'Digit2' && !e.repeat) { e.preventDefault(); setTrackB(); return true; }
    if (e.code === 'Digit3' && !e.repeat) { e.preventDefault(); if (track.playing) stopTrack(); else playTrack({ record: false }); return true; }
    return false;
  }

  return {
    get active() { return active; },
    get uiHidden() { return uiHidden; },
    get cleanMode() { return cleanMode; },
    get recording() { return Boolean(recorder); },
    get timeScale() { return active ? timeScale : 1.0; },
    get guideMode() { return guideMode; },
    get look() { return { ...grade }; },
    get dof() { return { ...dof }; },
    enter,
    exit,
    toggle(opts) { return active ? exit() : enter(opts); },
    setUIHidden,
    setCleanMode,
    setGuide,
    setLook: applyLookPreset,
    setTrackA,
    setTrackB,
    playTrack,
    stopTrack,
    lookAt,
    setSpline,
    seekSpline,
    seekSplineSeconds,
    playSpline,
    stopSpline,
    discoverAnchors: () => (typeof discoverAnchors === 'function' ? discoverAnchors() : null),
    state,
    capturePNG,
    startRecording,
    stopRecording,
    toggleRecording,
    step,
    applyCompositeGrading,
    handleKeyDown,
    destroy() {
      exit();
      root.remove();
    },
  };
}
