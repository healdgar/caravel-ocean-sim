// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Regression suite for Round 1 architectural fixes:
//  - Moored Voyage HUD collapse, immediate --voyage-hud-bottom sync, and Plot -> Helm steering across cast-off/pilotOut
//  - Charter NM_PER_LEAGUE parity and Chart port label de-overlapping
//  - Afloat mariner attire, Town Model bio hair parity, and first-person deck camera keep-out
//  - Snug immediate pier berthing and shroud-free moored quarterdeck vantage
//  - Offline/static 404 hygiene for Live token, TTS, live-chat-dock, and 1550 Crown counsel accuracy

import test from 'node:test';
import assert from 'node:assert/strict';

import { createVoyageController } from '../js/voyage/voyage-controller.js';
import { NM_PER_LEAGUE } from '../js/voyage/passage.js';
import { layoutChartPortLabels, nmToLeagues } from '../js/voyage/chart-drawer.js';
import { generatePortCharters, charterDistanceNm } from '../js/career-charters.js';
import { NEW_WORLD_ERA } from '../js/career-era.js';
import { HISTORICAL_COLONIAL_PORTS } from '../js/terrain-model.js';
import { mateTopics, mateCounsel } from '../js/mate-counsel.js';
import { crewContinuumBodyFor } from '../js/crew-continuum-draw.js';
import { createCompany, createDeckhand, garrisonEnlist, parseBioHairSpec, stepDeckhand } from '../js/crew.js';
import { HUMAN_LOCUS_INDEX } from '../js/human-genome.js';
import { CREW_CAMERA_HARD_M } from '../js/crew-traffic.js';
import { createDockingBoardingState } from '../js/boarding-docking.js';
import { boatEyePosition, stepBoatView } from '../js/boat.js';
import { HELM_EYE_HEIGHT } from '../js/hull.js';
import { createGeminiLiveController } from '../js/gemini-live.js';
import { createLiveChatDock } from '../js/live-chat-dock.js';
import { createFacialSpeech } from '../js/facial-speech.js';

function makeMinimalDom() {
  const attrs = new WeakMap();
  const styles = new WeakMap();
  const makeStyle = () => {
    const map = new Map();
    return {
      setProperty(k, v) { map.set(k, String(v)); },
      getPropertyValue(k) { return map.get(k) ?? ''; },
      removeProperty(k) { map.delete(k); },
    };
  };
  const makeClassList = () => {
    const set = new Set();
    return {
      add(...xs) { xs.forEach((x) => set.add(x)); },
      remove(...xs) { xs.forEach((x) => set.delete(x)); },
      toggle(x, f) { if (f === undefined) { if (set.has(x)) set.delete(x); else set.add(x); } else if (f) set.add(x); else set.delete(x); },
      contains(x) { return set.has(x); },
    };
  };
  const makeEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      hidden: false,
      textContent: '',
      value: '',
      checked: false,
      dataset: {},
      children: [],
      classList: makeClassList(),
      style: makeStyle(),
      setAttribute(k, v) { let m = attrs.get(el); if (!m) attrs.set(el, (m = new Map())); m.set(k, String(v)); },
      getAttribute(k) { return attrs.get(el)?.get(k) ?? null; },
      append(...nodes) { for (const n of nodes) if (n && typeof n === 'object') { n.parentNode = el; el.children.push(n); } },
      replaceChildren(...nodes) { el.children = []; el.append(...nodes); },
      addEventListener() {},
      removeEventListener() {},
      focus() {},
      closest() { return null; },
      getBoundingClientRect() {
        const toast = el.querySelector?.('.voyage-toast');
        const expanded = el.dataset.expanded === 'true';
        const h = el.hidden ? 0 : (expanded ? 220 : (toast && !toast.hidden ? 68 : 38));
        return { top: 10, left: 400, right: 900, bottom: 10 + h, width: 500, height: h };
      },
      querySelector(sel) {
        const parts = String(sel).trim().split(/\s+/);
        const matchOne = (node, tok) => {
          if (tok.startsWith('.')) return String(node.className || '').split(/\s+/).includes(tok.slice(1));
          return node.tagName?.toLowerCase() === tok.toLowerCase();
        };
        const findFrom = (rootNode, idx) => {
          for (const ch of rootNode.children || []) {
            if (matchOne(ch, parts[idx])) {
              if (idx === parts.length - 1) return ch;
              const deeper = findFrom(ch, idx + 1);
              if (deeper) return deeper;
            }
            const nested = findFrom(ch, idx);
            if (nested) return nested;
          }
          return null;
        };
        return findFrom(el, 0);
      },
      set innerHTML(html) {
        el.children = [];
        // Create stub descendants referenced by buildHud so Voyage controller DOM wiring works in Node.
        const classes = ['voyage-clock', 'voyage-date', 'voyage-watch', 'voyage-warp', 'voyage-canvas',
          'voyage-course-left', 'voyage-course', 'voyage-course-right', 'voyage-keep', 'voyage-tack',
          'voyage-sight', 'voyage-beat', 'voyage-reset', 'voyage-pos', 'voyage-helmsman', 'voyage-wind',
          'voyage-stores', 'voyage-crew-state', 'voyage-callout', 'voyage-toast'];
        for (const c of classes) {
          const child = makeEl(c === 'voyage-canvas' ? 'select' : c === 'voyage-beat' ? 'label' : 'div');
          child.className = c;
          if (c === 'voyage-callout' || c === 'voyage-toast') child.hidden = true;
          if (c === 'voyage-beat') {
            const inp = makeEl('input');
            child.append(inp);
          }
          el.append(child);
        }
      },
    };
    return el;
  };
  const body = makeEl('body');
  const docEl = makeEl('html');
  styles.set(docEl, docEl.style);
  return {
    documentElement: docEl,
    body,
    createElement: makeEl,
    getElementById: () => null,
  };
}

test('Voyage HUD collapses when moored, syncs --voyage-hud-bottom on toast, and preserves Plot course across cast-off & pilotOut', () => {
  const prevDoc = globalThis.document;
  const prevMM = globalThis.matchMedia;
  const prevRO = globalThis.ResizeObserver;
  const prevMO = globalThis.MutationObserver;
  try {
    const doc = makeMinimalDom();
    globalThis.document = doc;
    globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    globalThis.MutationObserver = class { observe() {} disconnect() {} };

    let moored = true;
    const boat = {
      modelId: 'nina', heading: 255, x: 0, z: 0, speed: 0, surgeVelocity: 0, leewayVelocity: 0,
      sailFore: 0, sailMain: 0, sailMizzen: 0, rudderTarget: 0, mooringRestraint: 1.0,
      length: 20, beam: 6, hydrodynamics: { draft: 2.1 },
    };
    const P = { windSpeed: 7, windDir: 118, sunElev: 30, sunAzim: 130 };
    const ctrl = createVoyageController({
      boat,
      P,
      hudParent: doc.body,
      storage: null,
      isMoored: () => moored,
      getTerrain: () => ({ region: { latitude: 38.707, longitude: -9.136, shoreBearing: 355, name: 'Lisbon' }, getWorldOffset: () => ({ x: 0, z: 0 }) }),
      regionLatLon: () => ({ latitude: 38.707, longitude: -9.136 }),
    });

    ctrl.start({ passive: true });
    assert.equal(ctrl.hud.dataset.expanded, 'false', 'Voyage HUD starts folded to 1-line date pill while moored/passive');
    const baseBottom = parseInt(doc.documentElement.style.getPropertyValue('--voyage-hud-bottom'), 10);
    assert.ok(baseBottom >= 40 && baseBottom <= 60, `initial --voyage-hud-bottom reflects collapsed pill (${baseBottom}px)`);

    // Showing a toast immediately pushes --voyage-hud-bottom down so #ashore-hud never overlaps it.
    ctrl.showToast('Martim Pontes signed on as First Mate.', 2);
    const toastBottom = parseInt(doc.documentElement.style.getPropertyValue('--voyage-hud-bottom'), 10);
    assert.ok(toastBottom > baseBottom + 15, `toast immediately updates --voyage-hud-bottom (${toastBottom}px > ${baseBottom}px)`);

    // Plot course to Funchal while moored: engages helmsman, updates compassCourse, survives syncToTerrainBoat & moored rudder press.
    const funchal = { lat: 32.65, lon: -16.9, name: 'Funchal · Madeira', kind: 'charter', charterId: 'c1' };
    ctrl.layCourse(229, funchal);
    const plottedCompass = ctrl.helmsman.compassCourse;
    assert.ok(Math.abs(((plottedCompass - (229 - ctrl.voyage.pilot.variationEstimate) + 540) % 360) - 180) < 1.5, 'layCourse sets compass course toward Funchal');
    assert.equal(ctrl.helmsman.engaged, true, 'layCourse engages helmsman');
    assert.equal(ctrl.hud.dataset.expanded, 'false', 'Voyage HUD stays sleekly collapsed while still moored');

    // Pressing A/D while moored or running syncToTerrainBoat must NOT clear the plotted course!
    ctrl.manualSteering(true);
    ctrl.syncToTerrainBoat();
    assert.equal(ctrl.helmsman.engaged, true, 'moored rudder tap does not disengage plotted course');
    assert.ok(Math.abs(((ctrl.helmsman.compassCourse - plottedCompass + 540) % 360) - 180) < 0.5, 'syncToTerrainBoat preserves plotted course');

    // Cast off -> underway auto-expands the HUD and steers toward Funchal!
    moored = false;
    boat.mooringRestraint = 0;
    boat.surgeVelocity = 3.2;
    ctrl.steer(0.1);
    assert.ok(boat.rudderTarget < -1, `after cast-off helmsman puts rudder to port to turn from 255° toward 229° (rudder=${boat.rudderTarget})`);
    ctrl.update(0.1, 100);
    assert.equal(ctrl.hud.dataset.expanded, 'true', 'casting off auto-expands Voyage HUD underway');

    // Pilot out from Lisbon also preserves plotted destination course instead of raw seaward bearing.
    ctrl.pilotOut({});
    const postPilotTrue = (ctrl.helmsman.compassCourse + ctrl.voyage.pilot.variationEstimate + 360) % 360;
    assert.ok(Math.abs(((postPilotTrue - 226 + 540) % 360) - 180) < 12, `pilotOut keeps course shaped toward Funchal (got true ${postPilotTrue.toFixed(1)}°)`);
  } finally {
    globalThis.document = prevDoc;
    globalThis.matchMedia = prevMM;
    globalThis.ResizeObserver = prevRO;
    globalThis.MutationObserver = prevMO;
  }
});

test('Charter distance text uses NM_PER_LEAGUE (matching Chart Drawer) instead of /3', () => {
  const lisbon = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'lisbon');
  const funchal = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'funchal');
  assert.ok(lisbon && funchal);
  const distNm = charterDistanceNm(lisbon.latitude, lisbon.longitude, funchal.latitude, funchal.longitude);
  const expectedLeagues = Math.round(nmToLeagues(distNm));
  const offers = generatePortCharters({
    port: lisbon,
    year: 1550,
    dateMs: Date.UTC(1550, 2, 14),
    ports: [lisbon, funchal],
    era: NEW_WORLD_ERA,
    ledger: { purse: 300, cargo: {}, market: {} },
  });
  const toFunchal = offers.find((o) => o.destinationPortId === 'funchal');
  assert.ok(toFunchal, 'generated Funchal charter');
  const m = /(\d+)\s+leagues/.exec(toFunchal.summary);
  assert.ok(m, `summary mentions leagues: ${toFunchal.summary}`);
  assert.equal(Number(m[1]), expectedLeagues, `charter leagues (${m[1]}) matches Chart Drawer NM_PER_LEAGUE (${expectedLeagues}), not /3 (${Math.round(distNm / 3)})`);
  assert.ok(Math.abs(NM_PER_LEAGUE - 60 / 17.5) < 1e-9);
});

test('Chart port label layout eliminates overlaps across tightly clustered Iberian/Atlantic ports', () => {
  const cluster = [
    { id: 'lisbon', name: 'Lisboa', x: 300, y: 200, width: 38, height: 12, priority: 700, mustShow: true },
    { id: 'cadiz', name: 'Cádiz', x: 322, y: 214, width: 34, height: 12, priority: 300, mustShow: true },
    { id: 'seville', name: 'Sevilla', x: 325, y: 205, width: 38, height: 12, priority: 260, mustShow: false },
    { id: 'sanlucar', name: 'Sanlúcar', x: 320, y: 210, width: 46, height: 12, priority: 200, mustShow: false },
    { id: 'funchal', name: 'Funchal · Madeira', x: 265, y: 245, width: 92, height: 13, priority: 720, mustShow: true },
  ];
  const placed = layoutChartPortLabels(cluster, { viewport: { width: 800, height: 600 } });
  assert.ok(placed.some((p) => p.id === 'lisbon'));
  assert.ok(placed.some((p) => p.id === 'funchal'));
  assert.ok(placed.some((p) => p.id === 'cadiz'));
  // No two placed labels may overlap each other!
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i].box, b = placed[j].box;
      const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      assert.ok(!(ox > 0 && oy > 0), `placed labels ${placed[i].name} and ${placed[j].name} must not overlap`);
    }
  }
});

test('Afloat mariner attire, bio hair parity in garrisonEnlist, and deck camera keep-out', () => {
  assert.equal(crewContinuumBodyFor({ sex: 'female', role: 'hand', afloat: true }), 'sailor-male', 'female ship hands wear 1550 mariner attire afloat');
  assert.equal(crewContinuumBodyFor({ sex: 'female', role: 'hand', afloat: false }), 'villager-female', 'ashore townswomen keep village dress');
  assert.equal(crewContinuumBodyFor({ sex: 'female', role: 'hand', culture: 'caribbean', afloat: true }), 'caribbean-female', 'indigenous ship hands keep culture attire');

  // Bio hair parity: dark-haired Martim Pontes must NOT receive red hair on CPU or diploid genome!
  const spec = parseBioHairSpec('frail, tall, warm, fair of face, dark-haired');
  assert.equal(spec?.key, 'dark');
  for (let id = 0; id < 20; id++) {
    const fig = createDeckhand();
    fig.garrison = true;
    garrisonEnlist(fig, { id, name: 'Martim Pontes', sex: 'm', age: 37, about: { nature: 'frail, tall, warm, fair of face, dark-haired' } });
    assert.ok(fig.hair[0] < 0.05 && fig.hair[1] < 0.04, `dark-haired mate #${id} has dark linear hair, not red (${fig.hair})`);
    assert.ok(fig.genome.maternal[HUMAN_LOCUS_INDEX.hair_eumelanin] >= 11, 'genome encodes dark hair eumelanin');
    assert.ok(fig.genome.maternal[HUMAN_LOCUS_INDEX.hair_pheomelanin_red] <= 3, 'genome suppresses MC1R red pigment');
  }

  // Camera keep-out: a hand standing 0.28 m from the first-person captain's lens steps clear automatically!
  const company = createCompany(undefined, 'nina', { fullWatch: true });
  const boat = {
    modelId: 'nina', enabled: true, viewStation: 'deck', length: 20, beam: 6, heading: 0, pitch: 0, roll: 0,
    eyeSide: 1, deckWalkX: 0, deckWalkZ: 0,
    playerCaptain: { x: 0.78, z: 3.60, ashore: false, firstPerson: true },
  };
  const hand = company.crew.find((s) => s.id === 'beatriz');
  assert.ok(hand);
  // Place hand 0.25 m from the camera eye
  hand.x = 0.78 - 0.15;
  hand.z = 3.60 - 0.05;
  for (let f = 0; f < 35; f++) stepDeckhand(hand, boat, 1 / 30, 5, company);
  const dx = (hand.x - 0.78) * (boat.beam / 3.6);
  const dz = (hand.z - 3.60) * (boat.length / 12);
  const finalDist = Math.hypot(dx, dz);
  assert.ok(finalDist >= CREW_CAMERA_HARD_M - 0.02, `deckhand stepped clear of first-person camera (${finalDist.toFixed(2)} m >= ${CREW_CAMERA_HARD_M} m)`);
});

test('Immediate pier docking closes 28 m standoff snugly alongside pier and frames moored deck camera clear of shrouds', () => {
  const boat = {
    modelId: 'nina', x: 0, z: 0, heave: 0, heading: 255, pitch: 0, roll: 0,
    length: 20, beam: 6, eye: HELM_EYE_HEIGHT, hydrodynamics: { draft: 2.1 },
    sailFore: 0, sailMain: 0, sailMizzen: 0, surgeVelocity: 0, leewayVelocity: 0,
  };
  // Pier lying 26 m to starboard (north-northwest of a 255°-heading caravel)
  const pier = { kind: 'pier', x: -6.5, z: -25.0, width: 8, length: 34, yaw: (15 * Math.PI) / 180, deck: 1.35 };
  const terrain = {
    port: { waterfront: [pier] },
    getWorldOffset: () => ({ x: 0, z: 0 }),
    height: () => -6.5,
    constrain: () => false,
  };
  const db = createDockingBoardingState(boat);
  const res = db.dockAtPier({ terrain, portLabel: 'Ribeira das Naus' }, { immediate: true });
  assert.equal(res.ok, true);
  assert.equal(db.state.mooringPhase, 'moored');
  assert.ok(db.state.pier.distance <= 6.0, `caravel hauled snug alongside pier (${db.state.pier.distance.toFixed(2)} m <= 6.0 m, not 26 m!)`);
  assert.equal(boat.mooringSide, db.state.mooringSide);

  // Verify moored deck camera stands outboard/forward on the quarterdeck break clear of mainmast shrouds (x=0.65, z=2.36)
  stepBoatView(boat, 0);
  const eyeMoored = new Float64Array(3);
  boatEyePosition(eyeMoored, { ...boat, x: 0, z: 0, heading: 0, pitch: 0, roll: 0 });
  const eyeUnderway = new Float64Array(3);
  boatEyePosition(eyeUnderway, { ...boat, x: 0, z: 0, heading: 0, pitch: 0, roll: 0, mooringRestraint: 0, mooringCameraBlend: 0 });
  assert.ok(eyeMoored[2] < eyeUnderway[2] - 0.8, 'moored camera steps forward toward quarterdeck break clear of shroud bundle');
  assert.ok(Math.abs(eyeMoored[0]) > Math.abs(eyeUnderway[0]) + 0.3, 'moored camera steps outboard toward pier rail');
});

test('Offline/static 404 hygiene: geminiLive caches 404, liveChatDock never sticks in error, facialSpeech caches 404, mateCounsel names King João III', async () => {
  // 1. geminiLive caches 404 and returns { ok: false, unavailable: true } with zero error state
  let liveCalls = 0;
  const states = [];
  const live = createGeminiLiveController({
    tokenEndpoint: './api/live-token',
    fetchFn: async () => { liveCalls++; return { ok: false, status: 404, json: async () => ({}) }; },
    WebSocketCtor: class {},
    onState: (s) => states.push(s.state),
  });
  const r1 = await live.connect({ speakerIdentity: 1, character: { name: 'Úrsula' } });
  const r2 = await live.connect({ speakerIdentity: 1, character: { name: 'Úrsula' } });
  assert.equal(r1.ok, false);
  assert.equal(r1.unavailable, true);
  assert.equal(r2.unavailable, true);
  assert.equal(liveCalls, 1, 'second connect short-circuits without repeating 404 fetch');
  assert.ok(!states.includes('error'), '404 on static host never emits sticky error state');

  // 2. liveChatDock auto-closes if error arrives before a connection ever succeeded
  const dock = createLiveChatDock({ documentRef: makeMinimalDom(), windowRef: { innerWidth: 1440, innerHeight: 900 } });
  dock.mount();
  dock.openSession({ speakerName: 'Úrsula', role: 'boatman', expand: true });
  assert.equal(dock.active, true);
  dock.setConnectionState({ state: 'error', statusNote: 'Live token HTTP 404' });
  assert.equal(dock.active, false, 'liveChatDock closes automatically instead of stranding an error box');

  // 3. facialSpeech caches 404 and runs silent text lip-sync without repeating fetches
  let ttsCalls = 0;
  const speech = createFacialSpeech({
    endpoint: './api/tts',
    fetchFn: async () => { ttsCalls++; return { ok: false, status: 404 }; },
  });
  const s1 = await speech.speak({ speakerIdentity: 1, text: 'Good morning, captain.' });
  const s2 = await speech.speak({ speakerIdentity: 1, text: 'Fair winds ahead.' });
  assert.equal(s1.ok, true);
  assert.equal(s1.mode, 'text');
  assert.equal(s2.mode, 'text');
  assert.equal(ttsCalls, 1, 'TTS 404 cached after first check so subsequent lines fire zero network requests');

  // 4. 1550 Lisbon royal counsel dynamically names King vs Queen vs Crown
  const kingTopics = mateTopics({ now: { where: { kind: 'port' }, realm: { monarch: 'King João III', palace: true } } }, 10);
  assert.ok(kingTopics.some((t) => t.id === 'royal' && t.label === 'Where does the King keep court?'));
  const queenTopics = mateTopics({ now: { where: { kind: 'port' }, realm: { monarch: 'Queen Leonor', palace: true } } }, 10);
  assert.ok(queenTopics.some((t) => t.id === 'royal' && t.label === 'Where does the Queen keep court?'));
  const crownTopics = mateTopics({ now: { where: { kind: 'port' }, realm: { palace: true } } }, 10);
  assert.ok(crownTopics.some((t) => t.id === 'royal' && t.label === 'Where does the Crown keep court?'));
  const royalReply = mateCounsel('royal', { now: { where: { kind: 'port', name: 'Lisboa' }, realm: { monarch: 'King João III', palace: true } } });
  assert.ok(royalReply.includes('King João III and Queen Catarina'), '1550 Lisbon royal answer leads with reigning King João III');
});
