// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Loop 2 regression suite for @fixer:
//  1. #voyage-hud auto-expansion on Put to sea / promoteActive, honest DR uncertainty, sight morale & 'sight' event
//  2. Bare-pole warp guard (auto-set sail on warp, drop warp on furl, damp coasting momentum)
//  3. @design-architect #310 hooks: getCoastIndex, promoteActive, raiseLookoutCallout, onDangerStop, onStandInCourse, onChoice, whale callout
//  4. Quarterdeck sail setting reaches 100% (no 67% Isabel stall) while preserving >= 1.25 m camera keep-out
//  5. Night/dawn local lights: MSAA coverage, smooth normal reconstruction, binnacle power & soft-shoulder limiter
//  6. Quarters HUD layout fix, unified morale sync, mid-ocean Dock/Board hiding
//  7. Open-ocean tide gauge reads Open Atlantic · Deep water (never Lisbon 250 km offshore)
//  8. Non-immediate & angled pier docking warps snugly alongside bollards (never frozen 30 m out)
//  9. Live board economy price sanity clamp (Ironware never spikes 43x to 4,719 pesos/t)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import { createVoyageController } from '../js/voyage/voyage-controller.js';
import { createVoyage, stepVoyage, setWarpTier } from '../js/voyage/passage.js';
import { createEncounterDirector } from '../js/voyage/encounters.js';
import { createCoastlineIndex } from '../js/voyage/landfall-approach.js';
import { planPortDepartureRoute } from '../js/voyage-piloting.js';
import { createSeaWatchTracker, isLocalHarbourCraft } from '../js/voyage-watch.js';
import { getShipModel } from '../js/ship-models.js';
import { createCompany, stepCompany } from '../js/crew.js';
import { advanceSails, sailingState } from '../js/sailing.js';
import { deckCameraDesignPosition } from '../js/boat.js';
import { vesselVerticalScale } from '../js/hull.js';
import { getShipLanternAnchors } from '../js/local-lights.js';
import { createLocalLightsApplyWGSL } from '../js/wgsl/local-lights.js';
import { createHelmControls } from '../js/controls.js';
import { evaluateTide, openOceanBasinName } from '../js/tides.js';
import { createSailingInstruments } from '../js/instruments.js';
import { createDockingBoardingState } from '../js/boarding-docking.js';
import { CITY_TYPE } from '../js/old-world-buildings.js';
import { NEW_WORLD_ERA as era } from '../js/career-era.js';
import { ensureCareerLedger, marketQuote, setBoardMarket } from '../js/career-trade.js';
import { HISTORICAL_COLONIAL_PORTS } from '../js/coastal-world.js';

function makeFakeElement(tag = 'div') {
  const attrs = new Map();
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    hidden: false,
    disabled: false,
    checked: false,
    value: '',
    title: '',
    textContent: '',
    innerHTML: '',
    dataset: {},
    style: {
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; },
    },
    children: [],
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (x, f) => (f === undefined ? (classes.has(x) ? (classes.delete(x), false) : (classes.add(x), true)) : (f ? (classes.add(x), true) : (classes.delete(x), false))),
      contains: (x) => classes.has(x),
    },
    setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') this.id = String(v); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) { attrs.delete(k); },
    append(...nodes) { for (const n of nodes) if (n && typeof n === 'object') this.children.push(n); },
    prepend(...nodes) { for (const n of nodes.reverse()) if (n && typeof n === 'object') this.children.unshift(n); },
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 320, height: 84, bottom: 84, right: 320 }),
    querySelector(sel) {
      if (this._map?.has(sel)) return this._map.get(sel);
      for (const c of this.children) {
        if (sel.startsWith('#') && c.id === sel.slice(1)) return c;
        if (sel.startsWith('.') && c.className?.split(/\s+/).includes(sel.slice(1))) return c;
        const hit = c.querySelector?.(sel);
        if (hit) return hit;
      }
      if (!this._map) this._map = new Map();
      const stub = makeFakeElement('span');
      if (sel === '.voyage-callout' || sel === '.voyage-toast') stub.hidden = true;
      this._map.set(sel, stub);
      return stub;
    },
    querySelectorAll() { return []; },
  };
  return el;
}

async function withFakeDom(fn) {
  const prevDoc = globalThis.document;
  const prevMM = globalThis.matchMedia;
  const prevLS = globalThis.localStorage;
  const prevRO = globalThis.ResizeObserver;
  const prevMO = globalThis.MutationObserver;
  const body = makeFakeElement('body');
  const head = makeFakeElement('head');
  const docEl = makeFakeElement('html');
  const byId = new Map();
  const fakeDoc = {
    body,
    head,
    documentElement: docEl,
    activeElement: null,
    createElement: (t) => {
      const e = makeFakeElement(t);
      const origSet = e.setAttribute.bind(e);
      e.setAttribute = (k, v) => { origSet(k, v); if (k === 'id') byId.set(String(v), e); };
      return new Proxy(e, {
        set(target, prop, val) {
          target[prop] = val;
          if (prop === 'id' && val) byId.set(String(val), target);
          return true;
        },
      });
    },
    getElementById: (id) => byId.get(id) ?? null,
    addEventListener() {},
    removeEventListener() {},
  };
  const store = new Map();
  globalThis.document = fakeDoc;
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  try {
    return await fn(fakeDoc);
  } finally {
    globalThis.document = prevDoc;
    globalThis.matchMedia = prevMM;
    globalThis.localStorage = prevLS;
    globalThis.ResizeObserver = prevRO;
    globalThis.MutationObserver = prevMO;
  }
}

test('Voyage controller expands HUD on promoteActive underway, guards bare-pole warp, formats DR uncertainty, awards sight morale, and wires all #310 hooks', async () => {
  await withFakeDom(async (doc) => {
    const rt = getShipModel('nina').runtime;
    const boat = {
      enabled: true, modelId: 'nina', length: rt.length, beam: rt.beam,
      x: 0, z: 0, heading: 240, propulsion: 'sail',
      sailFore: 0, sailMain: 0, sailMizzen: 0,
      surgeVelocity: 3.1, leewayVelocity: 0,
      mooringRestraint: 1,
    };
    let moored = true;
    const dangerStops = [];
    const sightEvents = [];
    let standInCalled = null;

    const ctrl = createVoyageController({
      boat,
      P: { windSpeed: 8, windDir: 30, cloudCover: 0.1 },
      astronomy: null,
      hudParent: doc.body,
      isMoored: () => moored,
      loadLandRings: async () => [[[-9.5, 37.0], [-7.0, 37.0], [-7.0, 42.0], [-9.5, 42.0], [-9.5, 37.0]]],
      onDangerStop: (info) => dangerStops.push(info),
      onStandInCourse: (info) => { standInCalled = info; return { bearingTrue: 198, warpTier: 'passage' }; },
      getAstronomySight: () => ({
        polaris: { visible: true, estimatedLatitude: 35.1, sextantAltitude: 35.1 },
        solar: { visible: false, altitude: -18, localSolarHours: 2.0 },
      }),
    });

    ctrl.start({ passive: true, lat: 38.7, lon: -9.14, departureName: 'Lisboa', dateMs: Date.UTC(1550, 2, 15, 2, 0) });
    assert.equal(ctrl.hud.dataset.expanded, 'false', 'HUD starts folded while moored');

    // Cast off & promoteActive -> HUD expands immediately to show warp/course/sight
    moored = false;
    boat.mooringRestraint = 0;
    ctrl.promoteActive();
    assert.equal(ctrl.hud.dataset.expanded, 'true', 'HUD expands on Put to sea / promoteActive underway');

    // Wait one microtask for loadLandRings -> getCoastIndex()
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(ctrl.getCoastIndex() && typeof ctrl.getCoastIndex().forwardCoast === 'function', 'getCoastIndex() exposes loaded coastline index');

    // Place vessel in open Atlantic well clear of fake Iberian ring for open-ocean warp & encounter tests
    ctrl.voyage.true.lat = 35.0;
    ctrl.voyage.true.lon = -14.0;
    ctrl.voyage.dr.lat = 35.0;
    ctrl.voyage.dr.lon = -14.0;

    // Bare-pole warp guard: striking sails + hitting Crossing auto-sets plain sail instead of ghost-sailing bare poles
    ctrl.orderCanvas('furl');
    assert.equal(ctrl.voyage.canvas, 'furl');
    ctrl.setWarp('crossing');
    assert.equal(ctrl.voyage.canvas, 'full', 'warping with furled sails automatically sets plain canvas');
    assert.ok(boat.sailFore > 0.9 && boat.sailMain > 0.9, 'sail targets raised on warp');

    // Striking all sail while warping drops cleanly to 1x deck watch
    ctrl.orderCanvas('furl');
    assert.equal(ctrl.voyage.tier, 'deck', 'furling sails while warping returns to deck watch');
    assert.equal(ctrl.voyage.rate, 1);

    // DR uncertainty formatting + takeSight() morale boost & 'sight' event
    ctrl.voyage.latUncNm = 24;
    ctrl.voyage.lonUncNm = 45;
    ctrl.voyage.morale = 0.80;
    ctrl.subscribe((type, payload) => { if (type === 'sight') sightEvents.push(payload); });
    const sightRes = ctrl.takeSight();
    assert.equal(sightRes.ok, true, 'manual Polaris sight succeeds');
    assert.equal(sightEvents.length, 1, 'emits sight event');
    assert.ok(Math.abs(ctrl.voyage.morale - 0.82) < 1e-6, 'manual sight awards +2% morale');
    assert.equal(boat.voyageMorale, ctrl.voyage.morale, 'syncs boat.voyageMorale');
    const posTxt = ctrl.hud.querySelector('.voyage-pos').textContent;
    assert.match(posTxt, /^DR .*±\d+ lg.*±\d+ lg/, `DR uncertainty shown in HUD: ${posTxt}`);

    // raiseLookoutCallout + custom onChoice callback
    let picked = null;
    ctrl.raiseLookoutCallout({
      type: 'piloting',
      title: 'Shoal ahead',
      text: 'Steer clear.',
      choices: [{ id: 'clear-wsw', label: 'Steer WSW' }],
      onChoice: (id) => { picked = id; },
    }, 'deck');
    assert.equal(ctrl.voyage.interrupt?.type, 'piloting');
    ctrl.resolveInterrupt('clear-wsw');
    assert.equal(picked, 'clear-wsw', 'custom callout onChoice callback executes');

    // land-ho stand-in clears hove canvas & honors cfg.onStandInCourse
    ctrl.orderCanvas('hove');
    ctrl.raiseLookoutCallout({
      type: 'land-ho',
      title: '¡Tierra!',
      text: 'Land ahead',
      bearing: 235,
      choices: [{ id: 'stand-in', label: 'Stand in toward the land' }],
    }, 'deck');
    ctrl.resolveInterrupt('stand-in');
    assert.ok(standInCalled, 'onStandInCourse called on stand-in');
    assert.equal(ctrl.voyage.canvas, 'full', 'stand-in clears hove-to canvas');
    const expectedCompass = ((198 - ctrl.voyage.variation) % 360 + 360) % 360;
    assert.ok(Math.abs(((ctrl.helmsman.compassCourse - expectedCompass + 540) % 360) - 180) < 0.5, 'steers custom stand-in bearing');

    // Whale encounter during warp raises callout; 'watch' drops to 1x +3% morale; 'resume' restores warp
    const dir = createEncounterDirector({ seed: 7 });
    ctrl.setWarp('crossing');
    ctrl.voyage.rate = 3600;
    const preMorale = ctrl.voyage.morale;
    dir.spawnWhaleEncounter(ctrl.voyage, boat, { onInterrupt: () => {} });
    assert.equal(ctrl.voyage.interrupt?.type, 'whale', 'whale encounter during warp raises interactive callout');
    assert.equal(ctrl.voyage.tier, 'watch', 'whale callout drops warp from crossing to watch');
    ctrl.resolveInterrupt('watch');
    assert.equal(ctrl.voyage.tier, 'deck', 'watching whale drops to 1x On deck');
    assert.ok(Math.abs(ctrl.voyage.morale - Math.min(1, preMorale + 0.03)) < 1e-6, 'watching whale grants +3% morale');

    ctrl.setWarp('crossing');
    ctrl.voyage.rate = 3600;
    dir.spawnWhaleEncounter(ctrl.voyage, boat, { onInterrupt: () => {} });
    ctrl.resolveInterrupt('resume');
    assert.equal(ctrl.voyage.tier, 'crossing', 'resuming after whale restores prior warp tier');
  });
});

test('stepVoyage damps stale 1x coasting speed when warping under bare furled poles', () => {
  const voyage = createVoyage({ lat: 36.0, lon: -12.0, seed: 11, compassCourse: 225 });
  voyage.canvas = 'furl';
  setWarpTier(voyage, 'crossing');
  voyage.rate = 3600;
  const boat = {
    propulsion: 'sail',
    heading: 225,
    surgeVelocity: 3.1,
    leewayVelocity: 0.4,
    sailFore: 0,
    sailMain: 0,
    sailMizzen: 0,
    rowingEffort: 0,
    sailState: { area: 0 },
  };
  for (let i = 0; i < 6; i++) stepVoyage(voyage, 0.05, { boat });
  assert.ok(boat.surgeVelocity < 0.05, `bare-pole warp coasting velocity decays to near zero (got ${boat.surgeVelocity.toFixed(3)} m/s)`);
});

test('Nina reaches 100% full canvas (no 67% Isabel mizzen stall) on both eyeSides while keeping >= 1.25 m camera clearance', () => {
  for (const eyeSide of [1, -1]) {
    const rt = getShipModel('nina').runtime;
    const boat = {
      enabled: true, modelId: 'nina', length: rt.length, beam: rt.beam, eyeSide,
      sailFore: 0, sailMain: 0, sailMizzen: 0,
      heading: 225, surgeVelocity: 0, leewayVelocity: 0,
    };
    const ss = sailingState(boat);
    ss.set[0] = 0; ss.set[1] = 0; ss.set[2] = 0;
    const company = createCompany(undefined, 'nina');
    for (let i = 0; i < 40; i++) stepCompany(company, boat, 0.05, 8);
    boat.sailFore = 1; boat.sailMain = 1; boat.sailMizzen = 1;

    let minCamDist = Infinity;
    const sx = boat.beam / 3.6, sz = boat.length / 12;
    for (let i = 0; i < 260; i++) {
      stepCompany(company, boat, 0.05, 8);
      advanceSails(boat, 0.05, 8, 225);
      const cam = deckCameraDesignPosition(boat);
      for (const s of company.crew) {
        if (s.role === 'Helmsman' || s.id === 'ines' || !s.position) continue;
        if (Math.abs(s.position[1] - 2.3 * vesselVerticalScale(boat)) > 1.1) continue;
        const d = Math.hypot(s.position[0] - cam.x * sx, s.position[2] - cam.z * sz);
        if (d < minCamDist) minCamDist = d;
      }
    }
    assert.ok(ss.set[0] > 0.99 && ss.set[1] > 0.99 && ss.set[2] > 0.99, `eyeSide=${eyeSide} reaches 100% on all three sails (got ${[...ss.set]})`);
    assert.equal(boat.sailHoldReason, null, `eyeSide=${eyeSide} clears sailHoldReason`);
    assert.ok(minCamDist >= 1.25, `eyeSide=${eyeSide} preserves >= 1.25 m camera keep-out (min=${minCamDist.toFixed(2)} m)`);
  }
});

test('Night local-lights pass scales by MSAA sample coverage, smooths close normals, caps binnacle glare, and keeps zero discard', () => {
  const wgsl4 = createLocalLightsApplyWGSL({ samples: 4 });
  const wgsl1 = createLocalLightsApplyWGSL({ samples: 1 });
  assert.match(wgsl4, /fn llSampleCoverage\(/);
  assert.match(wgsl1, /fn llSampleCoverage\(/);
  assert.match(wgsl4, /surfCov/);
  assert.match(wgsl4, /nearSpecDamp/);
  assert.match(wgsl4, /wrapNdl/);
  assert.match(wgsl4, /2\.45/);
  assert.ok(!/\bdiscard\b/.test(wgsl4.replace(/\/\/[^\n]*/g, '')), 'zero discard in TBDR apply shader');
  assert.ok(!/\bmeta\b/.test(wgsl4.replace(/\/\/[^\n]*/g, '')), 'no WGSL reserved keyword meta');
  for (const id of ['nina', 'pinta', 'santa-maria', 'victory', 'flying-cloud', 'gipsy-moth-iv']) {
    const binnacle = getShipLanternAnchors(id).binnacle;
    assert.ok(binnacle && binnacle.power <= 12, `${id} binnacle power calibrated <= 12 (got ${binnacle?.power})`);
  }
});

test('Quarters HUD injects wrap/truncation styles, syncs voyage morale, and hides Dock/Board in empty mid-Atlantic', async () => {
  await withFakeDom((doc) => {
    const boat = {
      enabled: true, modelId: 'nina', length: 20, beam: 6,
      x: 0, z: 0, heading: 225, propulsion: 'sail',
      rudder: 0, rudderTarget: 0,
      sailFore: 1, sailMain: 1, sailMizzen: 1,
      voyageMorale: 0.84,
      damage: {
        hullIntegrity: 1, rigIntegrity: 1, battleMorale: 1.0,
        crewCasualties: { able: 22, total: 22 },
      },
    };
    const distantConsort = { dormantEncounter: false, boat: { showProw: true, x: 1800, z: 0, damage: { sunk: false } } };
    const closeShip = { dormantEncounter: false, boat: { showProw: true, x: 140, z: 0, damage: { sunk: false } } };
    let vessels = [{ boat }, distantConsort];
    let target = null;
    let phase = 'clear';
    const gunnery = {
      selectedSide: 'starboard',
      ordered: null,
      ammo: 'round',
      elevation: 0,
      traverse: 0,
      state: { guns: [{ stage: 'ready' }], projectiles: [] },
      summary: () => ({ ready: 2, total: 2, loading: 0, spent: 0, queued: 0, dismounted: 0 }),
      blockedReason: () => null,
      canFire: () => true,
      canFireLoaded: () => true,
      prepare() {},
      fire() { return true; },
      standDown() {},
      magazine: { barrelsRemaining: 10, rounds: { round: 60 } },
    };

    const ctrl = createHelmControls(boat, () => {}, () => {}, {
      gunnery,
      getVessels: () => vessels,
      getDockingBoarding: () => ({ state: { mooringPhase: phase, boardingPhase: 'none' }, lineTarget: () => target }),
    });
    ctrl.update(1000, true);

    assert.ok(doc.getElementById('helm-quarters-layout-fix'), 'injects scoped Quarters layout stylesheet');
    const vit = doc.getElementById('helm-ship-vitality');
    assert.match(vit.textContent, /Morale 84%/, `Quarters morale syncs with voyage morale (got "${vit.textContent}")`);
    const dockBtn = doc.getElementById('helm-dock-btn');
    const boardBtn = doc.getElementById('helm-board-btn');
    assert.equal(dockBtn.hidden, true, 'Dock hidden in open ocean with no pier or vessel in reach');
    assert.equal(boardBtn.hidden, true, 'Board & Fight hidden when other ship is 1800 m away');

    // Bring ship into boardable range and pier into line reach (Quarters open deduplicates lower Board pill)
    vessels = [{ boat }, closeShip];
    target = 'pier';
    ctrl.update(2000, true);
    assert.equal(dockBtn.hidden, false, 'Dock appears when a pier is within line reach');
    const battleBoardBtn = doc.getElementById('helm-battle-board');
    assert.equal(boardBtn.hidden, true, 'Lower Board & Fight deduplicated while Quarters is open');
    assert.ok(battleBoardBtn && battleBoardBtn.title.includes('close') || battleBoardBtn?.title?.length > 0, 'Quarters Board carries clear tooltip');
  });
});

test('Open-ocean tide gauge displays Open Atlantic · Deep water 250 km offshore instead of Lisbon / Cascais', async () => {
  const lisbonTide = evaluateTide(38.71, -9.14, Date.UTC(1550, 2, 15, 12, 0));
  assert.ok(lisbonTide.stationKm < 25, `Lisbon stationKm=${lisbonTide.stationKm}`);
  const midAtlanticTide = evaluateTide(36.8, -11.5, Date.UTC(1550, 2, 15, 12, 0));
  assert.ok(midAtlanticTide.stationKm > 150, `mid-Atlantic stationKm=${midAtlanticTide.stationKm}`);
  assert.equal(openOceanBasinName(36.8, -11.5), 'Open Atlantic');

  await withFakeDom((doc) => {
    const controls = doc.createElement('div');
    const boat = {
      enabled: true, modelId: 'nina', heading: 225, propulsion: 'sail',
      surgeVelocity: 2.5, leewayVelocity: 0,
      tide: midAtlanticTide,
      liveDepthM: undefined,
    };
    const inst = createSailingInstruments(boat, new URLSearchParams(), controls);
    inst.update(1000, true);
    const tideText = inst.root.querySelector('#sailing-tide').textContent;
    assert.match(tideText, /Open Atlantic · Deep water/, `mid-Atlantic tide label: ${tideText}`);
    assert.ok(!/Lisbon/i.test(tideText), 'must not display Lisbon 250 km out at sea');

    boat.tide = lisbonTide;
    boat.liveDepthM = 8.4;
    inst.update(2000, true);
    const portText = inst.root.querySelector('#sailing-tide').textContent;
    assert.match(portText, /Lisbon \/ Cascais/, `coastal Lisbon tide label: ${portText}`);
  });
});

test('Non-immediate pier docking from 28 m offshore continues warping smoothly snug alongside bollards', () => {
  const boat = {
    id: 'player', modelId: 'nina', length: 20, beam: 6,
    x: 0, z: 0, heading: 90, surgeVelocity: 0, leewayVelocity: 0,
    hydrodynamics: { draft: 2.1 },
  };
  // Stone quay running East-West 28 m to starboard (south, +z = 31, length 6 -> face at z = 28)
  const quay = { kind: 'quay', type: CITY_TYPE.QUAY, x: 0, y: 0, z: 31, yaw: 0, width: 80, length: 6, deck: 2.0 };
  const terrain = {
    region: { shoreBearing: 180 },
    port: { waterfront: [quay] },
    height: () => -11.0,
    constrain: () => false,
    getWorldOffset: () => ({ x: 0, z: 0 }),
  };
  const db = createDockingBoardingState(boat);
  const res = db.dockAtPier({ terrain, portLabel: 'Funchal quay' });
  assert.equal(res.ok, true);
  // Step enough time for lines to go over, make fast, and finish warping 24 m at <= 1.45 m/s
  for (let i = 0; i < 240; i++) db.step(0.1);
  assert.equal(db.state.mooringPhase, 'moored');
  const distToQuayFace = Math.abs(28 - boat.z);
  assert.ok(distToQuayFace <= 5.0, `hull warped snugly alongside Funchal quay (dist=${distToQuayFace.toFixed(2)} m, not stranded 28 m offshore)`);
});

test('Live board market quotes stay sanity-clamped relative to era baseline (no 4,719 pesos/t Ironware)', () => {
  const lisbon = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'lisbon');
  const ironware = era.goods.find((g) => g.id === 'ironware');
  const ledger = ensureCareerLedger({}, era, Date.UTC(1550, 2, 15));
  // Simulate extreme C&C shortage spike on tools (590 * 8 = 4,720 raw)
  setBoardMarket(ledger, 'lisbon', {
    day: 100,
    closed: false,
    goods: { tools: { price: 590, base: 14, store: 40, onMarket: 40 } },
  });
  const q = marketQuote(era, ledger, lisbon, ironware, Date.UTC(1550, 2, 15));
  assert.ok(q.buy <= 420 && q.buy >= 80, `Lisbon Ironware stays sanity-clamped (got ${q.buy} pesos/t, not 4,719)`);
  assert.equal(q.live, true);
});

test('Loop 2 R2 #1: Curved 3D Lisbon estuary still plots Off Lisbon Bar offing route instead of direct SW into Tagus south bank', () => {
  const landRings = JSON.parse(fs.readFileSync(new URL('../assets/world/land.json', import.meta.url), 'utf8'));
  const ci = createCoastlineIndex(landRings);
  const lisbon = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'lisbon');
  const funchal = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'funchal');
  // Simulate a curving 9x9 Tagus estuary where NO single straight 11 km ray clears both banks:
  // inner reach runs 255° for 4.5 km before bending SW past Bugio/Trafaria.
  const curvedTagus = {
    coverageAt: () => 'known',
    height(x, z) {
      const brg = ((Math.atan2(x, -z) * 180) / Math.PI + 360) % 360;
      const d = Math.hypot(x, z);
      if (d < 400) return -12;
      if (d <= 4800 && brg >= 248 && brg <= 264) return -18;
      return 12; // curved banks block every single straight 11 km ray!
    },
  };
  const route = planPortDepartureRoute({
    fromPos: { lat: lisbon.latitude, lon: lisbon.longitude },
    destination: { lat: funchal.latitude, lon: funchal.longitude, name: funchal.name },
    originPort: lisbon,
    coastIndex: ci,
    terrain: curvedTagus,
    boat: { x: 0, z: 0 },
  });
  assert.equal(route.needsOffing, true, 'curved estuary still inserts offing pilotage instead of collapsing to direct SW');
  assert.ok(route.waypoints.length >= 2 && route.waypoints.some((w) => /Off Lisbon Bar/i.test(w.name)), 'includes Off Lisbon Bar waypoint');
  assert.ok(route.courseTrue >= 245 && route.courseTrue <= 268, `initial channel heading steers WSW down Tagus (${route.courseTrue.toFixed(1)}°)`);
});

test('Loop 2 R2 #2: onDangerStop First Mate sea-room callout fires on BOTH setWarp refusal and mid-warp danger stop', async () => {
  await withFakeDom(async (doc) => {
    const boat = {
      enabled: true, modelId: 'nina', length: 20, beam: 6,
      x: 0, z: 0, heading: 225, propulsion: 'sail',
      sailFore: 1, sailMain: 1, sailMizzen: 1,
      surgeVelocity: 2.5, leewayVelocity: 0,
      mooringRestraint: 0, hydrodynamics: { draft: 2.1 },
    };
    // Shoal wall 200 m ahead along SW (225°)
    const shoalTerrain = {
      region: { x: 0, z: 0, span: 8192, latitude: 38.7, longitude: -9.14 },
      coverageAt: () => 'known',
      height: (x, z) => (Math.hypot(x, z) > 150 ? -0.8 : -10),
      getWorldOffset: () => ({ x: 0, z: 0 }),
      setWorldOffset() {},
      commitWorldOffset() {},
    };
    const stops = [];
    let chosen = null;
    const ctrl = createVoyageController({
      boat,
      P: { windSpeed: 8, windDir: 30, cloudCover: 0.1 },
      astronomy: null,
      hudParent: doc.body,
      getTerrain: () => shoalTerrain,
      isMoored: () => false,
      onDangerStop: (info) => {
        stops.push(info);
        return {
          type: 'danger-offing',
          title: 'Shoal water ahead — Clear Sea Room',
          text: 'Steer WSW for clear water.',
          choices: [{ id: 'steer-offing', label: 'Steer WSW (255°) & Make Sail' }],
          onChoice: (id) => { chosen = id; },
        };
      },
    });
    ctrl.start({ passive: false, lat: 38.7, lon: -9.14, departureName: 'Lisboa', dateMs: Date.UTC(1550, 2, 15, 12, 0) });
    // Path 1: clicking Watch while stopped at 1x facing shoal (setWarp refusal) raises actionable sea-room callout!
    ctrl.setWarp('watch');
    assert.equal(stops.length, 1, 'onDangerStop invoked on setWarp refusal');
    assert.equal(ctrl.voyage.interrupt?.type, 'danger-offing', 'First Mate sea-room callout raised on setWarp refusal');
    ctrl.resolveInterrupt('steer-offing');
    assert.equal(chosen, 'steer-offing', 'one-click Steer & Make Sail callback runs');

    // Path 2: mid-warp shoal stop also raises actionable sea-room callout!
    chosen = null;
    ctrl.voyage.tier = 'passage';
    ctrl.voyage.rate = 600;
    ctrl.update(0.05, 1000);
    assert.ok(stops.length >= 2, 'onDangerStop invoked on mid-warp shoal stop');
    assert.equal(ctrl.voyage.interrupt?.type, 'danger-offing', 'First Mate sea-room callout raised on mid-warp stop');
  });
});

test('Loop 2 R2 #3: Deep open water off Lisbon (38°35N 9°23W) allows Watch/Passage/Crossing without false Land close ahead lock', async () => {
  const landRings = JSON.parse(fs.readFileSync(new URL('../assets/world/land.json', import.meta.url), 'utf8'));
  const ci = createCoastlineIndex(landRings);
  assert.equal(ci.forwardCoast(38.5833, -9.3833, 230, { maxKm: 180, halfAngle: 22 }), null, 'SW heading exits coarse chord into open Atlantic');
  assert.equal(ci.forwardCoast(38.5833, -9.3833, 273, { maxKm: 180, halfAngle: 22 }), null, 'W heading exits coarse chord into open Atlantic');
  assert.ok(ci.forwardCoast(38.5833, -9.3833, 90, { maxKm: 180, halfAngle: 22 }), 'East heading into Iberia still detects land');

  await withFakeDom(async (doc) => {
    const boat = {
      enabled: true, modelId: 'nina', length: 20, beam: 6,
      x: 0, z: 0, heading: 230, propulsion: 'sail',
      sailFore: 1, sailMain: 1, sailMizzen: 1,
      surgeVelocity: 3.0, leewayVelocity: 0, mooringRestraint: 0,
    };
    const ctrl = createVoyageController({
      boat,
      P: { windSpeed: 8, windDir: 30, cloudCover: 0.1 },
      astronomy: null,
      hudParent: doc.body,
      isMoored: () => false,
      loadLandRings: async () => landRings,
      loadTile: async () => null,
    });
    ctrl.start({ passive: false, lat: 38.5833, lon: -9.3833, departureName: 'Off Cascais', dateMs: Date.UTC(1550, 2, 15, 12, 0) });
    await new Promise((r) => setTimeout(r, 15));
    ctrl.setWarp('crossing');
    assert.equal(ctrl.voyage.tier, 'crossing', 'Crossing warp engages cleanly at 38°35N 9°23W heading SW 230°');
    assert.ok(ctrl.voyage.rate > 100, `warp rate runs freely (got ${ctrl.voyage.rate})`);
  });
});

test('Loop 2 R2 #4: SeaWatchTracker silences Lisbon harbour ferries/traffic and enforces global spacing between alerts', () => {
  assert.equal(isLocalHarbourCraft({ shipName: 'Barca de Passagem 3', kind: 'ferry' }), true);
  assert.equal(isLocalHarbourCraft({ shipName: 'Tagus Barge', mode: 'river', archetype: 4 }), true);
  assert.equal(isLocalHarbourCraft({ shipName: 'San Nicolás', kind: 'caravel', mode: 'sea', archetype: 1 }), false);

  const tracker = createSeaWatchTracker({ cooldownMs: 95000, globalCooldownMs: 30000, detectRangeM: 1250 });
  const boat = { x: 0, z: 0, heading: 250 };
  const voyage = { passive: false, variation: 8, interrupt: null };
  const ferry = { id: 'f3', shipName: 'Barca de Passagem 3', kind: 'ferry', x: 400, z: 200 };
  const merchant1 = { id: 'm1', shipName: 'Santa Ana', kind: 'caravel', mode: 'sea', archetype: 1, x: 500, z: 100 };
  const merchant2 = { id: 'm2', shipName: 'San Pedro', kind: 'caravel', mode: 'sea', archetype: 1, x: 600, z: -100 };

  // Inside Lisbon harbour (coastKm = 2 / harbourActive = true): zero interrupts for harbour traffic!
  assert.equal(tracker.pollNearbySail({ boat, voyage, tradeVessels: [ferry, merchant1], coastKm: 2, harbourActive: true, nowMs: 1000 }), null);
  // In open sea: local ferry still ignored, ocean-going merchant1 fires, and merchant2 respects global 30 s cooldown!
  const hit1 = tracker.pollNearbySail({ boat, voyage, tradeVessels: [ferry, merchant1, merchant2], coastKm: 40, harbourActive: false, nowMs: 2000 });
  assert.ok(hit1 && /Santa Ana/.test(hit1.text), 'alerts ocean-going caravel in open sea');
  const hit2 = tracker.pollNearbySail({ boat, voyage, tradeVessels: [merchant2], coastKm: 40, harbourActive: false, nowMs: 10000 });
  assert.equal(hit2, null, 'global cooldown prevents immediate back-to-back Sail ho! spam');
});

test('Loop 2 R2 #5: Warp autopilot converges turns cleanly without spiral, auto-transfers backed lateen yards, and brakes at destination pilot range', async () => {
  await withFakeDom(async (doc) => {
    const funchal = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'funchal');
    const boat = {
      enabled: true, modelId: 'nina', length: 20, beam: 6,
      x: 0, z: 0, heading: 90, propulsion: 'sail',
      sailFore: 1, sailMain: 1, sailMizzen: 1,
      surgeVelocity: 3.0, leewayVelocity: 0, yawRate: 0, mooringRestraint: 0,
    };
    const ss = sailingState(boat);
    // Force backed lateen yards (side === +tack instead of -tack) with broad wind
    ss.tack = 1; ss.apparentAngle = 1.6; ss.apparentSpeed = 6; ss.area = 18;
    for (const p of ss.rig) { p.side = 1; p.pressure = -0.8; }

    let pilotInPort = null;
    const ctrl = createVoyageController({
      boat,
      P: { windSpeed: 8, windDir: 0, cloudCover: 0.1 },
      astronomy: null,
      hudParent: doc.body,
      isMoored: () => false,
      getPilotablePort: () => pilotInPort,
      loadTile: async () => null,
    });
    ctrl.start({ passive: false, lat: 35.0, lon: -14.0, departureName: 'Open Sea', dateMs: Date.UTC(1550, 2, 18, 12, 0) });
    ctrl.layCourse(225, { lat: funchal.latitude, lon: funchal.longitude, name: funchal.name });
    ctrl.setWarp('crossing');
    ctrl.voyage.rate = 3600;

    // 1. Crisp turn convergence under warp + backed lateen yards auto-trimmed leeward
    for (let i = 0; i < 12; i++) ctrl.steer(0.1);
    const remainErr = Math.abs((((ctrl.helmsman.steeredTrue - boat.heading + 540) % 360) - 180));
    assert.ok(remainErr < 25, `warp autopilot converges 135° turn cleanly without spiraling (remaining ${remainErr.toFixed(1)}°)`);
    assert.ok(ss.rig.every((p) => p.side === -ss.tack), 'backed lateen yards automatically trimmed leeward under warp');

    // 2. Destination pilot range brake drops Crossing -> deck (1x) so player never overshoots Funchal
    ctrl.voyage.distanceTrueNm = 450;
    ctrl.voyage.true.lat = funchal.latitude + 0.15; // ~16.7 km north of Funchal
    ctrl.voyage.true.lon = funchal.longitude;
    pilotInPort = funchal;
    ctrl.voyage.tier = 'crossing';
    ctrl.voyage.rate = 3600;
    ctrl.update(0.05, 2000);
    assert.equal(ctrl.voyage.tier, 'deck', 'auto-steps warp down to On deck when entering destination pilot range');
    assert.equal(ctrl.voyage.rate, 1);
  });
});

test('Loop 2 R2 #6: main.js initiates caravel-oak-albedo fetch before WebGPU adapter await with matching preload mode/credentials', () => {
  const src = fs.readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const fetchIdx = src.indexOf("fetch('assets/caravel-oak-albedo.webp'");
  const adapterIdx = src.indexOf('await requestWebGPUAdapter');
  assert.ok(fetchIdx > 0 && adapterIdx > 0 && fetchIdx < adapterIdx, 'oak albedo fetch starts before await requestWebGPUAdapter to consume <link rel="preload"> immediately');
});

test('Loop 2 R2 #4a/#4b/Sail-Hold: Ledger refreshes on live board market, Tools wraps without squashing #voyage-hud, and Sail Hold resumes prior warp', async () => {
  // 4a: main.js calls refreshArrivalDebrief() inside both syncBoardMarket and onBoardTrade right next to portPanel.refresh()
  const mainSrc = fs.readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  const refreshCalls = mainSrc.match(/refreshArrivalDebrief\?\.\(\)/g) || [];
  assert.ok(refreshCalls.length >= 2, `expected refreshArrivalDebrief() in syncBoardMarket and onBoardTrade (found ${refreshCalls.length})`);

  // 4b: index.html wraps expanded #camera-dock tools onto row 2 (max-width <= 410px) and enables flex-wrap + nowrap buttons on .voyage-warp
  const htmlSrc = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(htmlSrc, /#camera-dock\[data-tools-open="1"\]\s*\{[^}]*max-width:\s*min\(410px/);
  assert.match(htmlSrc, /#camera-dock\[data-tools-open="1"\]\s*\.dock-tools-group\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(htmlSrc, /#voyage-hud\s+\.voyage-warp\s*\{[^}]*flex-wrap:\s*wrap/);

  // Sail Hold course resumes prior Crossing warp tier cleanly (matching whale Hold course & resume)
  await withFakeDom(async (doc) => {
    const boat = {
      enabled: true, modelId: 'nina', length: 20, beam: 6,
      x: 0, z: 0, heading: 225, propulsion: 'sail',
      sailFore: 1, sailMain: 1, sailMizzen: 1,
      surgeVelocity: 3.0, leewayVelocity: 0, mooringRestraint: 0,
    };
    const ctrl = createVoyageController({
      boat,
      P: { windSpeed: 8, windDir: 30, cloudCover: 0.1 },
      astronomy: null,
      hudParent: doc.body,
      isMoored: () => false,
      loadTile: async () => null,
    });
    ctrl.start({ passive: false, lat: 35.0, lon: -14.0, departureName: 'Open Sea', dateMs: Date.UTC(1550, 2, 18, 12, 0) });
    ctrl.setWarp('crossing');
    assert.equal(ctrl.voyage.tier, 'crossing');
    const tracker = createSeaWatchTracker({ cooldownMs: 60000, globalCooldownMs: 0 });
    const call = tracker.pollNearbySail({
      boat,
      voyage: ctrl.voyage,
      vessels: [{ boat }, { dormantEncounter: false, faction: 'friendly', boat: { x: 400, z: 200, showProw: true, shipName: 'San Nicolás', damage: { sunk: false } } }],
      coastKm: 120,
      nowMs: 1000,
    });
    assert.equal(call.priorTier, 'crossing', 'proximity sail callout records prior Crossing warp tier');
    ctrl.raiseLookoutCallout(call, 'watch');
    assert.equal(ctrl.voyage.tier, 'watch', 'sail callout drops warp to watch while deciding');
    ctrl.resolveInterrupt('hold');
    assert.equal(ctrl.voyage.tier, 'crossing', 'choosing Hold course on mid-ocean sail resumes prior Crossing warp');
  });
});
