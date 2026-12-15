// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  CHARTER_KINDS,
  charterSemanticKey,
  acceptCharter,
  charterProgressLabel,
  evaluateChartersOnArrival,
  deliverCharterAtPort,
} from '../js/career-charters.js';
import { createShipGunnery } from '../js/gunnery-control.js';
import { createHelmControls } from '../js/controls.js';
import { createGunneryControls } from '../js/gunnery-ui.js';
import { createVoyageController } from '../js/voyage/voyage-controller.js';
import { placeChartOverlayLabel, chartLabelBox } from '../js/voyage/chart-drawer.js';
import { resolveAshoreCameraPullback } from '../js/camera.js';
import { createOpticalDoFWGSL } from '../js/wgsl/optical-dof.js';
import { createFolkCard, folkCardFacts, folkSpeech } from '../js/folk-card.js';
import { sanitizeCardProse } from '../js/ashore-discourse.js';
import { getShipModel } from '../js/ship-models.js';
import { sailingState, advanceSails } from '../js/sailing.js';
import { buildForestTrunkGrid, sweepForestTrunks } from '../js/forest-trunks.js';
import { bakeMeadowGroundFields, clearMeadowLitter, layMeadowLitter, MEADOW_GROUND, MEADOW_LITTER } from '../js/meadow-crops.js';
import { OLD_WORLD_LAND } from '../js/old-world.js';

function makeTestBoat(modelId = 'nina') {
  const model = getShipModel(modelId);
  return {
    modelId,
    model,
    x: 0,
    z: 0,
    heave: 0,
    heading: 0,
    pitch: 0,
    roll: 0,
    rollVelocity: 0,
    rudder: 0,
    rudderTarget: 0,
    yawRate: 0,
    speed: 0,
    propulsion: 'sail',
    sailFore: 1,
    sailMain: 1,
    sailMizzen: 1,
    length: model?.designFrame?.length ?? 20,
    beam: model?.designFrame?.beam ?? 5.8,
    showProw: true,
    damage: { hullIntegrity: 1, rigIntegrity: 1, sunk: false, surrendered: false, worldFires: [] },
    magazine: { powderKg: 500, barrelsRemaining: 12, exploded: false, rounds: { round: 200, chain: 40, grape: 40, hot: 20 } },
  };
}

// Minimal headless DOM stub for controls / voyage HUD / folk-card unit verification
function createFakeDom() {
  const listeners = new Map();
  class FakeClassList {
    constructor(el) { this.el = el; this._set = new Set(); }
    add(...cls) { for (const c of cls) if (c) this._set.add(c); this.el.className = [...this._set].join(' '); }
    remove(...cls) { for (const c of cls) this._set.delete(c); this.el.className = [...this._set].join(' '); }
    toggle(c, force) {
      const next = force === undefined ? !this._set.has(c) : Boolean(force);
      if (next) this._set.add(c); else this._set.delete(c);
      this.el.className = [...this._set].join(' ');
      return next;
    }
    contains(c) { return this._set.has(c); }
  }
  class FakeEl {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this.hidden = false;
      this.disabled = false;
      this.title = '';
      this.value = '';
      this.type = '';
      this._id = '';
      this._text = '';
      this._innerHTML = '';
      this._listeners = new Map();
      this.classList = new FakeClassList(this);
    }
    get id() { return this._id; }
    set id(v) { this._id = String(v); }
    get className() { return [...this.classList._set].join(' '); }
    set className(v) {
      this.classList._set = new Set(String(v ?? '').split(/\s+/).filter(Boolean));
    }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v ?? ''); }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(v) { this._innerHTML = String(v ?? ''); }
    get childElementCount() { return this.children.length; }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'id') this._id = String(v);
      if (k === 'class') this.className = String(v);
    }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === 'object') {
          n.parentNode = this;
          this.children.push(n);
        }
      }
    }
    prepend(...nodes) {
      for (const n of nodes.reverse()) {
        if (n && typeof n === 'object') {
          n.parentNode = this;
          this.children.unshift(n);
        }
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    click() {
      this.onclick?.({ preventDefault() {}, target: this });
      for (const fn of this._listeners.get('click') ?? []) fn({ preventDefault() {}, target: this });
    }
    focus() {}
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
    querySelectorAll(sel) {
      const out = [];
      const matchOne = (el, s) => {
        if (s.startsWith('#')) return el.id === s.slice(1);
        if (s.startsWith('.')) return el.classList.contains(s.slice(1));
        if (s.startsWith('[') && s.endsWith(']')) {
          const inner = s.slice(1, -1);
          const [k, rawVal] = inner.split('=');
          if (k.startsWith('data-')) {
            const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            return rawVal === undefined ? camel in el.dataset : String(el.dataset[camel]) === rawVal.replace(/^['"]|['"]$/g, '');
          }
          return rawVal === undefined ? el.attributes.has(k) : el.attributes.get(k) === rawVal.replace(/^['"]|['"]$/g, '');
        }
        return el.tagName === s.toUpperCase();
      };
      const walk = (node) => {
        for (const ch of node.children) {
          if (matchOne(ch, sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
  }
  const head = new FakeEl('head');
  const body = new FakeEl('body');
  const doc = {
    head,
    body,
    activeElement: null,
    createElement(tag) {
      const el = new FakeEl(tag);
      // Support simple innerHTML stubs for createHelmControls root
      if (tag === 'section') {
        const origSetter = Object.getOwnPropertyDescriptor(FakeEl.prototype, 'innerHTML').set;
        Object.defineProperty(el, 'innerHTML', {
          set(html) {
            origSetter.call(this, html);
            if (html.includes('helm-rudder')) {
              const rudderDiv = new FakeEl('div'); rudderDiv.className = 'helm-rudder';
              const kicker = new FakeEl('span'); kicker.id = 'helm-rudder-kicker';
              const meta = new FakeEl('span'); meta.className = 'helm-meta';
              const angle = new FakeEl('output'); angle.id = 'rudder-angle';
              meta.append(angle);
              const slider = new FakeEl('input'); slider.id = 'boat-rudder'; slider.type = 'range';
              const bPort = new FakeEl('button'); bPort.id = 'rudder-port';
              const bCentre = new FakeEl('button'); bCentre.id = 'rudder-centre';
              const bStbd = new FakeEl('button'); bStbd.id = 'rudder-starboard';
              rudderDiv.append(kicker, meta, slider, bPort, bCentre, bStbd);

              const sailsDiv = new FakeEl('div'); sailsDiv.className = 'helm-sails';
              const sKicker = new FakeEl('span'); sKicker.id = 'helm-sails-kicker';
              const sMeta = new FakeEl('span'); sMeta.id = 'helm-sails-meta';
              const canvasOut = new FakeEl('output'); canvasOut.id = 'helm-canvas';
              sMeta.append(canvasOut);
              for (const val of ['0', '0.5', '1']) {
                const sb = new FakeEl('button'); sb.dataset.sail = val;
                sailsDiv.append(sb);
              }
              sailsDiv.append(sKicker, sMeta);
              this.replaceChildren(rudderDiv, sailsDiv);
            }
          },
          get() { return this._innerHTML; },
        });
      }
      return el;
    },
    getElementById(id) {
      return head.querySelector(`#${id}`) ?? body.querySelector(`#${id}`);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
  };
  return doc;
}

// -----------------------------------------------------------------------------
// 1. 1550 negative Unix timestamp charter deadlines & semantic deduplication
// -----------------------------------------------------------------------------
test('charter deadlines count down and expire accurately for pre-1970 (1550 AD) negative timestamps', () => {
  const march19 = Date.UTC(1550, 2, 19, 12, 0, 0);
  const march22 = Date.UTC(1550, 2, 22, 12, 0, 0);
  const april20 = Date.UTC(1550, 3, 20, 12, 0, 0);
  assert.ok(march19 < 0, '1550 AD timestamp is negative');

  const ledger = { purse: 300, cargo: { sugar: 5 }, charters: [] };
  const offer = {
    id: 'chg:funchal:lisbon:sugar:bucket1',
    kind: CHARTER_KINDS.SHORTAGE,
    issuerPortId: 'funchal',
    issuerPortName: 'Funchal',
    destinationPortId: 'lisbon',
    destinationPortName: 'Lisbon',
    goodId: 'sugar',
    goodName: 'Sugar',
    tonnes: 6,
    daysAllowed: 17,
    reward: 303,
  };
  const acc = acceptCharter(ledger, offer, march19);
  assert.equal(acc.ok, true);

  // After 3-day refit (19 -> 22 March), progress label must show 14d left (never stale 17d!)
  const lbl22 = charterProgressLabel(ledger.charters[0], ledger, 'funchal', march22);
  assert.match(lbl22, /14d left/, `expected 14d left after 3 days, got: ${lbl22}`);

  // Semantic duplicate with a new dayBucket ID must be rejected cleanly
  const dupOffer = { ...offer, id: 'chg:funchal:lisbon:sugar:bucket2' };
  assert.equal(charterSemanticKey(offer), charterSemanticKey(dupOffer));
  const dupRes = acceptCharter(ledger, dupOffer, march22);
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.reason, 'already-active');

  // Past deadline in 1550 must actually expire in deliverCharterAtPort and evaluateChartersOnArrival
  const ledger2 = { purse: 300, cargo: { sugar: 6 }, charters: [{ ...ledger.charters[0] }] };
  const delRes = deliverCharterAtPort(ledger2, offer.id, { portId: 'lisbon', dateMs: april20, sellPricePerTonne: 100 });
  assert.equal(delRes.ok, false);
  assert.equal(delRes.reason, 'expired');

  const evalRes = evaluateChartersOnArrival(ledger, { portId: 'lisbon', dateMs: april20 });
  assert.equal(evalRes.expired.length, 1);
  assert.equal(ledger.charters.length, 0);
});

// -----------------------------------------------------------------------------
// 2. Gunnery prepare(otherSide), splash telemetry, and UI controls fixes
// -----------------------------------------------------------------------------
test('prepare(port) switches cleanly even while starboard has pending/queued fire, and records splash shortByM', () => {
  const boat = makeTestBoat('nina');
  boat.x = 0; boat.z = 0; boat.heading = 0;
  boat.gunneryAttendance = new Set();
  const enemyBoat = makeTestBoat('nina');
  enemyBoat.shipName = 'Le Cerf Volant';
  enemyBoat.x = 600;
  enemyBoat.z = 0;
  const enemy = { faction: 'enemy', boat: enemyBoat };
  const guns = createShipGunnery(boat, {
    getVessels: () => [{ boat }, enemy],
    deferSeaCollision: false,
    waterHeight: () => 0,
  });
  for (const g of guns.state.guns) boat.gunneryAttendance.add(g.id);

  // Ready starboard and begin firing order (sets pending)
  guns.readyAtQuarters('starboard');
  assert.equal(guns.fire('starboard'), true);
  assert.equal(guns.ordered, 'starboard');

  // Switching to PORT via prepare('port') must NOT stay stuck at 2 secured!
  assert.equal(guns.prepare('port'), true);
  assert.equal(guns.selectedSide, 'port');
  assert.equal(guns.ordered, null);
  assert.equal(guns.summary('port').loading, guns.summary('port').total);

  // Fire a low-elevation starboard shot so it splashes short of the enemy at 600m
  guns.readyAtQuarters('starboard');
  guns.setElevation(-3);
  assert.equal(guns.fire('starboard'), true);
  for (let i = 0; i < 60; i++) guns.update(0.1, [0, 0, 0]);
  assert.ok(guns.lastShotReport, 'lastShotReport populated after water splash');
  assert.equal(guns.lastShotReport.kind, 'splash');
  assert.equal(guns.lastShotReport.targetName, 'Le Cerf Volant');
  assert.equal(guns.lastShotReport.targetRangeM, 600);
  assert.ok(guns.lastShotReport.shortByM > 100, `expected shortByM > 100 for short splash, got ${guns.lastShotReport.shortByM}`);
});

test('Quarters auto-preps facing broadside, deduplicates Board button, gates boarding by grapple range, and shortens stall text', () => {
  const prevDoc = globalThis.document;
  const fakeDoc = createFakeDom();
  globalThis.document = fakeDoc;
  try {
    const boat = makeTestBoat('nina');
    boat.x = 0; boat.z = 0; boat.heading = 0;
    const enemy = {
      faction: 'enemy',
      boat: { shipName: 'Le Cerf Volant', x: 234, z: 0, beam: 5.5, length: 20, showProw: true, damage: { hullIntegrity: 1, sunk: false } },
    };
    const guns = createShipGunnery(boat, { getVessels: () => [{ boat }, enemy], deferSeaCollision: false });
    const helm = createHelmControls(boat, () => {}, () => {}, {
      gunnery: guns,
      getVessels: () => [{ boat }, enemy],
      getDockingBoarding: () => ({ state: { mooringPhase: 'clear', boardingPhase: 'none' }, lineTarget: () => null }),
      onBoardVessel: () => {},
    });

    // Enemy in range triggers inBattleState -> auto-preps facing starboard broadside
    assert.equal(helm.inBattle, true);
    assert.equal(guns.selectedSide, 'starboard');
    assert.ok(guns.summary('starboard').loading > 0, 'facing broadside auto-prepped on combat entry');

    // Duplicate lower-bar board button is hidden in battle; Quarters Board is disabled at 234m with clear reason
    const lowerBoard = fakeDoc.getElementById('helm-board-btn');
    const battleBoard = fakeDoc.getElementById('helm-battle-board');
    assert.equal(lowerBoard.hidden, true);
    assert.equal(battleBoard.disabled, true);
    assert.match(battleBoard.title, /Close within \d+ m to board Le Cerf Volant \(currently 234 m\)/);

    // Move enemy within grapple range (22m) -> Quarters Board enables!
    enemy.boat.x = 22;
    helm.update(performance.now() + 200, true);
    assert.equal(battleBoard.disabled, false);

    // Battery status text must use compact 'manning' instead of truncated '2 guns awaiting crew'
    boat.gunneryAttendance = new Set();
    helm.update(performance.now() + 400, true);
    const stbdStatus = fakeDoc.getElementById('helm-guns-starboard-status');
    assert.match(stbdStatus.textContent, /manning/);
    assert.ok(!stbdStatus.textContent.includes('awaiting crew'), 'compact status avoids ellipsis truncation');
    assert.match(stbdStatus.title, /awaiting crew/);

    // Gunnery secondary UI keeps PORT Prepare enabled even when STARBOARD is ordered
    const guiHost = fakeDoc.createElement('div');
    fakeDoc.body.append(guiHost);
    const gui = createGunneryControls(guiHost, guns);
    guns.readyAtQuarters('starboard');
    for (const g of guns.state.guns) boat.gunneryAttendance.add(g.id);
    guns.fire('starboard');
    gui.update();
    const portPrep = fakeDoc.getElementById('guns-prepare-port');
    assert.equal(portPrep.disabled, false, 'port prepare remains clickable while starboard is ordered');
  } finally {
    globalThis.document = prevDoc;
  }
});

// -----------------------------------------------------------------------------
// 3. Pilot departure log origin guard, setHudExpanded, and combat lateen trim
// -----------------------------------------------------------------------------
test('pilotOut clears stale origin-port destination instead of turning back toward origin, and steer auto-trims backed lateen in combat', () => {
  const boat = makeTestBoat('nina');
  boat.heading = 180;
  const funchal = { lat: 32.648, lon: -16.908, name: 'Funchal · Madeira' };
  const terrain = {
    region: { id: 'funchal', name: 'Funchal · Madeira', latitude: funchal.lat, longitude: funchal.lon, shoreBearing: 0 },
  };
  let inBattle = true;
  const ctl = createVoyageController({
    boat,
    P: { windDir: 20, windSpeed: 10 },
    getTerrain: () => terrain,
    isBattleActive: () => inBattle,
  });
  ctl.start({ lat: funchal.lat, lon: funchal.lon, dateMs: Date.UTC(1550, 2, 22, 12, 0, 0) });
  ctl.setDestination({ lat: funchal.lat, lon: funchal.lon, name: 'Funchal · Madeira' });
  assert.equal(typeof ctl.setHudExpanded, 'function');

  const out = ctl.pilotOut();
  assert.ok(out && Number.isFinite(out.lat));
  assert.equal(ctl.voyage.destination, null, 'stale origin destination cleared on pilotOut');
  const lastLog = ctl.voyage.log.at(-1)?.text ?? '';
  assert.ok(!lastLog.includes('Funchal'), `departure log must not name origin port: ${lastLog}`);

  // Combat lateen yard auto-transfer under manual helm (Bear turn)
  ctl.manualSteering(true);
  boat.sailFore = 1; boat.sailMain = 1; boat.sailMizzen = 1;
  const ss = sailingState(boat);
  // Step once on a beam reach, then deliberately back the lateen yards onto the windward side
  advanceSails(boat, 0.2, 10, Math.PI * 0.5);
  ss.area = 1;
  ss.apparentSpeed = 8;
  ss.apparentAngle = Math.PI * 0.55;
  ss.tack = 1;
  ss.canvasTack = -1;
  for (const r of ss.rig) { r.side = 1; r.deployed = 1; }
  ss.maneuver = null;
  // Advance 1.4s in manual combat -> steer() should initiate yard transfer automatically
  ctl.steer(0.7);
  ctl.steer(0.7);
  assert.ok(ss.maneuver !== null || ss.rig.every((r) => r.side === -ss.tack), 'backed lateen yards auto-transfer during manual combat turns');
});

// -----------------------------------------------------------------------------
// 4. Chart overlay label de-overlap
// -----------------------------------------------------------------------------
test('placeChartOverlayLabel prevents overlapping ship log, fix, and patrol labels', () => {
  const viewport = { width: 1000, height: 700 };
  const occupied = [chartLabelBox(500, 350, 60, 14, 'left')];
  const placed = [];
  // 10 dense log pins clustered around the same coordinate (like Madeira arrival corridor)
  for (let i = 0; i < 10; i++) {
    const slot = placeChartOverlayLabel(502 + (i % 3) * 2, 350 + Math.floor(i / 3) * 2, 74, 12, occupied, viewport, { offset: 9, mustShow: false });
    if (slot) placed.push(slot);
  }
  assert.ok(placed.length >= 2 && placed.length < 10, `crowded pins place cleanly into open slots and thin excess (placed ${placed.length})`);
  // Verify ZERO pairwise overlap among all placed boxes
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i].box, b = placed[j].box;
      const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      assert.ok(ox <= 0 || oy <= 0, `placed labels ${i} and ${j} must not overlap`);
    }
  }
});

// -----------------------------------------------------------------------------
// 5. O(1) ashore canopy camera pullback & optical DoF 3rd-person guard
// -----------------------------------------------------------------------------
test('resolveAshoreCameraPullback pulls 3rd-person camera clear of tree canopies while ignoring low vines and felled trees', () => {
  // Build a real 1-tree forest trunk grid at (0, 0, 2.5)
  const roots = new Float32Array(12);
  roots[0] = 0; roots[1] = 0; roots[2] = 2.5;
  roots[3] = 1.0; roots[4] = 0; roots[8] = 0; roots[11] = 0; // standing oak
  const grid = buildForestTrunkGrid(roots, 1, ['oak']);
  assert.ok(grid && grid.trees === 1);

  // Camera ray from captain at (0, 1.8, 0) backward to (0, 1.8, 3.2) runs straight into the tree canopy at z=2.5
  const fracBlocked = resolveAshoreCameraPullback(0, 1.8, 0, 0, 1.8, 3.2, () => true, grid, null, null, 0.22);
  assert.ok(fracBlocked < 0.75, `expected camera pullback ahead of canopy, got safeFrac=${fracBlocked}`);

  // When tree is felled (identity.w < 0), camera should NOT pull back
  roots[11] = -10;
  const fracFelled = resolveAshoreCameraPullback(0, 1.8, 0, 0, 1.8, 3.2, () => true, grid, null, null, 0.22);
  assert.equal(fracFelled, 1, 'felled tree does not block camera');

  // Optical DoF WGSL protects 3rd-person dialogue focus from foreground occlusion & has zero discard
  const wgsl = createOpticalDoFWGSL({ samples: 4 });
  assert.ok(wgsl.includes('hintZ * 0.78'), 'dofAutoFocusDialogue ignores foreground captain closer than 0.78 * hintZ');
  assert.ok(!/\bdiscard\b/.test(wgsl), 'optical DoF compute shader never uses discard');
});

// -----------------------------------------------------------------------------
// 6. Folk-card minimize toggle & Town Model prose cleanup
// -----------------------------------------------------------------------------
test('folk-card cleans awkward hovel-built burgher house prose and provides a working minimize toggle', async () => {
  assert.equal(
    sanitizeCardProse('hovel-built burgher house in the residential quarter'),
    'timber-framed burgher house in the residential quarter',
  );
  assert.equal(sanitizeCardProse('hovel-built merchant house'), 'timber-framed merchant house');
  assert.equal(sanitizeCardProse('hovel-built house'), 'hovel-built house');

  const rawCard = [
    'Bento Cordoeiro — 35, husband · roper · Funchal',
    'Home hovel-built burgher house in the residential quarter',
    'Living roper: about 9 crowns a year here',
  ].join('\n');
  const parsed = folkCardFacts(rawCard);
  assert.equal(parsed.facts.Home, 'timber-framed burgher house in the residential quarter');
  const line = folkSpeech({ id: 1, name: 'Bento Cordoeiro', age: 35, role: 'roper' }, parsed, 'about the waterside');
  assert.ok(!line.includes('hovel-built'), `speech must not contain hovel-built: ${line}`);
  assert.ok(line.includes('timber-framed burgher house'));

  const fakeDoc = createFakeDom();
  const card = createFolkCard({
    person: async () => ({ card: rawCard, links: [] }),
    documentRef: fakeDoc,
  });
  await card.show({ id: 1, name: 'Bento Cordoeiro', age: 35, role: 'roper' }, 'about the waterside');
  assert.equal(card.open, true);
  assert.equal(card.minimized, false);
  const minBtn = card.element.querySelector('.folk-minimize');
  assert.ok(minBtn, 'minimize button rendered on #folk-card');
  minBtn.click();
  assert.equal(card.minimized, true);
  assert.equal(card.element.classList.contains('is-minimized'), true);
  minBtn.click();
  assert.equal(card.minimized, false);
  assert.ok(fakeDoc.getElementById('folk-card-polish'), 'scroll & minimize polish stylesheet injected');
});

// -----------------------------------------------------------------------------
// 7. Loop 3 Round 2 — Lisbon Ashore Heap Discipline & Zero Rebuild Thrash
// -----------------------------------------------------------------------------
test('forest trunk grid sizes cell hash table to unique occupied cells (not 2x tree count) and preserves exact hits', () => {
  // 8,000 trees packed into a 16x16 grid of 16 m cells (256 unique cells): old sizing allocated 16,384 slots;
  // unique-cell sizing allocates <= 1,024 slots while keeping load factor <= 0.5 and 100% exact sweep accuracy.
  const count = 8000;
  const roots = new Float32Array(count * 12);
  for (let i = 0; i < count; i++) {
    const cx = i & 15;
    const cz = (i >> 4) & 15;
    const jitterX = ((i >> 8) % 7) * 1.9 + 0.8;
    const jitterZ = (Math.floor((i >> 8) / 7) % 7) * 1.9 + 0.8;
    const at = i * 12;
    roots[at] = cx * 16 + jitterX;
    roots[at + 1] = 2;
    roots[at + 2] = cz * 16 + jitterZ;
    roots[at + 3] = 1.0;
    roots[at + 4] = 0;
    roots[at + 5] = 1; roots[at + 6] = 1; roots[at + 7] = 1;
    roots[at + 8] = 0;
    roots[at + 9] = 0;
    roots[at + 10] = -2;
    roots[at + 11] = 0;
  }
  const grid = buildForestTrunkGrid(roots, count, ['oak']);
  assert.equal(grid.trees, count);
  const tableSize = grid.mask + 1;
  assert.ok(tableSize <= 1024, `expected unique-cell table <= 1024 slots for 256 occupied cells, got ${tableSize}`);
  assert.ok(tableSize >= 512, `expected load factor <= 0.5 (>= 512 slots), got ${tableSize}`);
  for (const idx of [0, 137, 4095, count - 1]) {
    const x = roots[idx * 12], y = roots[idx * 12 + 1] + 1.0, z = roots[idx * 12 + 2];
    const hit = sweepForestTrunks(grid, [x - 2, y, z], [x + 2, y, z], 0.08);
    assert.ok(hit && hit.fraction < 0.75, `expected exact trunk hit for tree ${idx}`);
  }
});

test('clearMeadowLitter resets litter in-place without disturbing baked crop fields or cloning 64 MB buffers', () => {
  const region = { x: 0, z: 0, span: 256 };
  const board = {
    size: 32, span: 256, origin: { x: 0, z: 0 }, index: new Uint16Array(32 * 32).fill(1),
    uses: [{ kind: OLD_WORLD_LAND.VINES, wild: false, heading: Math.PI / 4 }],
    figures: [new Float64Array([-40, -40, 40, -40, 40, 40, -40, 40])],
  };
  const map = bakeMeadowGroundFields({ region, board, size: 128 });
  const snapshotBeforeLitter = map.slice();
  const trees = {
    prototypes: [{ species: 'oak', crownRadius: 8 }],
    sections: [{
      parts: [new Float32Array([
        0, 5, 0, 1, 0, 1, 1, 1, 0, 0, 1, 0,
        // Far outside region bounds (fast-culled):
        9000, 5, 9000, 1, 0, 1, 1, 1, 0, 0, 1, 0,
      ])],
    }],
  };
  const laid = layMeadowLitter(map, { region, size: 128, trees });
  assert.ok(laid > 0, 'in-bounds oak lays litter');
  const centerIdx = (64 * 128 + 64) * 4;
  assert.equal(map[centerIdx] & 15, MEADOW_GROUND.VINES, 'crop low nibble preserved under litter');
  assert.equal(map[centerIdx] >> 4, MEADOW_LITTER.oak, 'oak litter high nibble written');
  assert.ok(map[centerIdx + 3] > 150, 'litter thickness alpha written');

  clearMeadowLitter(map);
  assert.deepEqual(map, snapshotBeforeLitter, 'in-place clearMeadowLitter restores exact crop bytes with zero buffer clone');
});

test('forest-scenery, meadow-grass, old-world-board, and terrain enforce bounded Lisbon ashore heap contracts', () => {
  const forestSrc = fs.readFileSync(new URL('../js/forest-scenery.js', import.meta.url), 'utf8');
  assert.match(forestSrc, /TRUNK_GRID_BUILD_RADIUS_M\s*=\s*4200/);
  assert.match(forestSrc, /TRUNK_GRID_EVICT_RADIUS_M\s*=\s*5600/);
  assert.match(forestSrc, /setFocus\(x,z\)/);
  assert.match(forestSrc, /slabs\.clear\(\);grids\.clear\(\);/);

  const meadowSrc = fs.readFileSync(new URL('../js/meadow-grass.js', import.meta.url), 'utf8');
  assert.doesNotMatch(meadowSrc, /fields\.slice\(\)/, 'meadow-grass must never clone 64 MB fields on tree updates');
  assert.match(meadowSrc, /clearMeadowLitter\(map\)/);
  assert.match(meadowSrc, /if\s*\(fields\s*===\s*map\)\s*fields\s*=\s*null;/);
  assert.match(meadowSrc, /meadowTreePartIds\s*=\s*new WeakMap\(\)/);

  const boardSrc = fs.readFileSync(new URL('../js/old-world-board.js', import.meta.url), 'utf8');
  assert.match(boardSrc, /waterVerts\.length\s*=\s*0;\s*waterIdx\.length\s*=\s*0;/);
  assert.match(boardSrc, /bankVerts\.length\s*=\s*0;\s*bankIndices\.length\s*=\s*0;/);
  assert.match(boardSrc, /uncarved\s*=\s*null;\s*origAt\s*=\s*null;/);

  const terrainSrc = fs.readFileSync(new URL('../js/terrain.js', import.meta.url), 'utf8');
  assert.match(terrainSrc, /forest\?\.setFocus\?\.\(localCam\.x,localCam\.z\)/);
  assert.match(terrainSrc, /initialMocksSeeding/);
  assert.match(terrainSrc, /if\(maxHeightDiff>0\.05\)\{\s*adjRec\._cachedForestPlanted=null;\s*\}/);
  assert.match(terrainSrc, /const climateChanged=liveClimate\.koppenCode!==prevKoppen\|\|densityDiff>=0\.08;/);
});
