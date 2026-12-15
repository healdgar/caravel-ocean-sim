// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeCombatTelemetry,
  formatCombatShotEvent,
  computeCombatBroadsideOrbit,
  createCombatHudController,
} from '../js/combat-hud.js';

function fakeDom() {
  const makeNode = (tag) => ({
    tagName: String(tag).toUpperCase(),
    id: '',
    className: '',
    hidden: false,
    textContent: '',
    type: '',
    dataset: {},
    style: {},
    children: [],
    classList: {
      set: new Set(),
      add(c) { this.set.add(c); },
      remove(c) { this.set.delete(c); },
      contains(c) { return this.set.has(c); },
    },
    attributes: new Map(),
    setAttribute(k, v) { this.attributes.set(k, String(v)); },
    getAttribute(k) { return this.attributes.get(k) ?? null; },
    append(...items) {
      for (const it of items) {
        if (it && typeof it === 'object') { it.parentNode = this; this.children.push(it); }
      }
    },
    querySelector(sel) {
      if (sel.startsWith('#')) {
        const id = sel.slice(1);
        const walk = (n) => {
          if (n.id === id) return n;
          for (const c of n.children ?? []) { const r = walk(c); if (r) return r; }
          return null;
        };
        return walk(this);
      }
      return null;
    },
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    },
  });
  const body = makeNode('body');
  return { body, createElement: makeNode };
}

test('computeCombatTelemetry reports range, broadside arc, bow/quarter turn hints, and boarding readiness', () => {
  const player = { x: 0, z: 0, heading: 0 };
  // Target 180 m due East (bearing 90°, right on starboard beam)
  const target = {
    dormantEncounter: false,
    isPirate: true,
    boat: {
      x: 180,
      z: 0,
      showProw: true,
      shipName: 'Al-Rais Corsair',
      damage: {
        hullIntegrity: 0.72,
        rigIntegrity: 0.85,
        crewCasualties: { able: 19, total: 24 },
        battleMorale: 0.65,
        activeFires: 1,
        floodingRate: 0.01,
        surrendered: false,
        sunk: false,
      },
    },
  };

  const tel = computeCombatTelemetry({ playerBoat: player, targetVessel: target });
  assert.ok(tel);
  assert.equal(tel.shipName, 'Al-Rais Corsair');
  assert.equal(tel.distM, 180);
  assert.equal(tel.bearingDeg, 90);
  assert.equal(tel.broadsideSide, 'starboard');
  assert.equal(tel.inBroadsideArc, true);
  assert.match(tel.arcHint, /Starboard broadside bears/i);
  assert.equal(tel.hullPct, 72);
  assert.equal(tel.rigPct, 85);
  assert.equal(tel.crewAble, 19);
  assert.equal(tel.fires, 1);
  assert.equal(tel.flooding, true);
  assert.equal(tel.canBoard, false);

  // Target dead ahead (bearing 10° off bow) -> should prompt turn to port to unmask starboard guns
  target.boat.x = 30;
  target.boat.z = -200;
  const bowTel = computeCombatTelemetry({ playerBoat: player, targetVessel: target });
  assert.equal(bowTel.inBroadsideArc, false);
  assert.match(bowTel.arcHint, /Off the bow/i);

  // Surrendered target within 30 m -> boardable!
  target.boat.x = 25;
  target.boat.z = 0;
  target.boat.damage.surrendered = true;
  const prizeTel = computeCombatTelemetry({ playerBoat: player, targetVessel: target });
  assert.equal(prizeTel.surrendered, true);
  assert.equal(prizeTel.canBoard, true);
  assert.match(prizeTel.arcHint, /board to claim prize/i);

  // Dormant vessel returns null
  target.dormantEncounter = true;
  assert.equal(computeCombatTelemetry({ playerBoat: player, targetVessel: target }), null);
});

test('formatCombatShotEvent handles direct hits, rig hits, surrender, splash coaching, and own hits', () => {
  const hit = formatCombatShotEvent({ kind: 'ship', targetName: 'Corsair', hullIntegrity: 0.64, breaches: 1, fires: 1 });
  assert.equal(hit.tone, 'hit');
  assert.match(hit.text, /DIRECT HIT! Corsair hull \(64% hull\).*1 breach, 1 fire/);

  const fixerHit = formatCombatShotEvent({ kind: 'hit', targetName: 'Barbary Xebec', hullIntegrity: 0.8 });
  assert.equal(fixerHit.tone, 'hit');
  assert.match(fixerHit.text, /Barbary Xebec/);

  const rig = formatCombatShotEvent({ kind: 'ship', hitZone: 'rigging', targetName: 'Corsair', rigIntegrity: 0.52, mastGroup: 'fore' });
  assert.equal(rig.tone, 'hit');
  assert.match(rig.text, /RIG HIT!.*52% rig/);

  const shortSplash = formatCombatShotEvent({ kind: 'splash', rangeM: 185, targetRangeM: 225, shortByM: 40 });
  assert.equal(shortSplash.tone, 'miss');
  assert.match(shortSplash.text, /40 m short.*raise elevation \+1°/);

  const overSplash = formatCombatShotEvent({ kind: 'splash', rangeM: 260, targetRangeM: 215, shortByM: -45 });
  assert.equal(overSplash.tone, 'miss');
  assert.match(overSplash.text, /45 m over.*lower elevation −1°/);

  const ownHit = formatCombatShotEvent({ kind: 'ship', hullIntegrity: 0.88, fires: 1 }, { isOwnHit: true });
  assert.equal(ownHit.tone, 'danger');
  assert.match(ownHit.text, /STRUCK!.*Hull 88%.*Fire started/);

  const surr = formatCombatShotEvent({ kind: 'ship', targetName: 'Corsair', surrendered: true });
  assert.equal(surr.tone, 'victory');
  assert.match(surr.text, /STRUCK HER COLORS/);
});

test('computeCombatBroadsideOrbit frames enemy cleanly from an elevated aft-quarter angle', () => {
  const orb = computeCombatBroadsideOrbit({
    playerBoat: { x: 0, z: 0, heading: 0 },
    targetBoat: { x: 200, z: 0 },
  });
  assert.ok(orb);
  assert.ok(orb.elevation >= 0.25 && orb.elevation <= 0.35);
  assert.ok(orb.distance >= 28 && orb.distance <= 44);
  assert.ok(Number.isFinite(orb.yaw));
});

test('createCombatHudController throttles updates, preserves hit priority over trailing splashes, and toggles cleanly', () => {
  const doc = fakeDom();
  let viewToggled = 0;
  let boarded = 0;
  const hud = createCombatHudController(doc.body, {
    documentRef: doc,
    onToggleCombatView: () => { viewToggled += 1; },
    onBoardTarget: () => { boarded += 1; },
  });
  const player = { x: 0, z: 0, heading: 0, damage: { hullIntegrity: 1 }, magazine: { shotsFired: 0 } };
  const target = {
    dormantEncounter: false,
    boat: {
      x: 160,
      z: 0,
      showProw: true,
      shipName: 'Corsair Xebec',
      damage: { hullIntegrity: 1, rigIntegrity: 1, crewCasualties: { able: 20, total: 20 } },
    },
  };
  const gunnery = { lastDamageReport: null, lastShotReport: null };

  hud.sync({ active: true, playerBoat: player, targetVessel: target, gunnery, cameraMode: 'ship', nowMs: 1000, force: true });
  assert.equal(hud.visible, true);
  assert.equal(doc.body.classList.contains('combat-hud-open'), true);

  // High-priority DIRECT HIT must NOT be clobbered by a trailing water splash 100 ms later.
  hud.pushFeedback('💥 DIRECT HIT! Corsair Xebec hull (82% hull)', 'hit', 1100);
  hud.pushFeedback('💦 Splash 18 m short — raise elevation +1°', 'miss', 1200);
  const root = doc.body.querySelector('#combat-target-hud');
  const feedEl = root.children[3];
  assert.equal(feedEl.dataset.tone, 'hit');
  assert.match(feedEl.textContent, /DIRECT HIT/);

  // After grace window expires, subsequent splash updates normally.
  hud.pushFeedback('💦 Splash 18 m short — raise elevation +1°', 'miss', 3000);
  assert.equal(feedEl.dataset.tone, 'miss');

  // Click view & board buttons
  const actions = root.children[0].children[1];
  actions.children[0].onclick();
  actions.children[1].onclick();
  assert.equal(boarded, 1);
  assert.equal(viewToggled, 1);

  // Hide cleanly when combat ends
  hud.sync({ active: false, playerBoat: player, targetVessel: target, gunnery, nowMs: 3500, force: true });
  assert.equal(hud.visible, false);
  assert.equal(doc.body.classList.contains('combat-hud-open'), false);
});
