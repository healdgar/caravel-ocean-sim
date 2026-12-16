import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COMP_EXPLICIT_BEARD_BIT,
  CAPTAIN_HAIR_STYLES_FEMALE,
  CAPTAIN_HAIR_STYLES_MALE,
  CAPTAIN_FACIAL_HAIR,
  captainCompMaskForProfile,
  normalizeCaptainProfile,
  randomizeCaptainProfile,
  applyCaptainProfileToActor,
} from '../js/captain-profile.js';
import { createShipGunnery } from '../js/gunnery-control.js';
import { createCompany, stepCompany } from '../js/crew.js';
import { manGunStationsImmediate } from '../js/crew-work.js';
import { getShipModel } from '../js/ship-models.js';
import { boatHydrodynamics } from '../js/boat.js';
import {
  computeCombatBroadsideOrbit,
  computeWindSafeBroadsideHeading,
  showPrizeTakenCard,
} from '../js/combat-hud.js';
import { buildMarketRumorIntel, describePortLandmark } from '../js/ashore-discourse.js';
import { createCareerPort } from '../js/career-port.js';
import { NEW_WORLD_ERA } from '../js/career-era.js';
import { HISTORICAL_COLONIAL_PORTS } from '../js/terrain-model.js';
import { layoutChartPortLabels } from '../js/voyage/chart-drawer.js';

const EPOCH_1550 = Date.UTC(1550, 3, 12, 10, 0, 0);

function makeFakeDom() {
  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.id = '';
      this.className = '';
      this.textContent = '';
      this.hidden = false;
      this.dataset = {};
      this.style = {};
      this.attributes = {};
      this.children = [];
      this.parentNode = null;
      this.onclick = null;
    }
    setAttribute(k, v) { this.attributes[k] = String(v); }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        n.parentNode = this;
        this.children.push(n);
      }
    }
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    }
    focus() {}
    querySelector(sel) {
      const walk = (node) => {
        for (const ch of node.children) {
          if (sel.startsWith('#') && ch.id === sel.slice(1)) return ch;
          if (sel === 'button' && ch.tagName === 'BUTTON') return ch;
          if (sel.startsWith('[data-prize-action=') && ch.dataset?.prizeAction === sel.slice(20, -2)) return ch;
          const hit = walk(ch);
          if (hit) return hit;
        }
        return null;
      };
      return walk(this);
    }
  }
  const body = new FakeEl('body');
  return { body, createElement: (t) => new FakeEl(t) };
}

test('captainCompMaskForProfile encodes exact #359 female/male hair & explicit beard bit contract', () => {
  const expectedFemale = [
    ['bun', 1],
    ['wavy', 2],
    ['braids', 3],
    ['long', 4],
    ['cropped', 5],
  ];
  assert.equal(CAPTAIN_HAIR_STYLES_FEMALE.length, 5);
  for (const [style, code] of expectedFemale) {
    const mask = captainCompMaskForProfile({ sex: 'female', hairStyle: style, facialHair: 'mariner' });
    assert.equal(mask & 7, code, `female ${style} -> hairCode ${code}`);
    assert.equal(mask & (3 << 6), 0, 'female never sets beard bits');
    assert.equal(mask & COMP_EXPLICIT_BEARD_BIT, 0, 'female never sets explicit beard bit');
  }
  // Legacy 'coif' migrates cleanly to 'braids' (code 3).
  const migrated = normalizeCaptainProfile({ sex: 'female', hairStyle: 'coif' }, EPOCH_1550);
  assert.equal(migrated.hairStyle, 'braids');
  assert.equal(captainCompMaskForProfile(migrated) & 7, 3);

  const expectedMale = [
    ['wavy', 1],
    ['cropped', 2],
    ['queue', 3],
    ['long', 4],
    ['close', 5],
  ];
  const expectedBeards = [
    ['none', 0],
    ['tercio', 1],
    ['pointed', 2],
    ['mariner', 3],
  ];
  assert.equal(CAPTAIN_HAIR_STYLES_MALE.length, 5);
  assert.equal(CAPTAIN_FACIAL_HAIR.length, 4);
  for (const [style, hCode] of expectedMale) {
    for (const [beard, bCode] of expectedBeards) {
      const mask = captainCompMaskForProfile({ sex: 'male', hairStyle: style, facialHair: beard });
      assert.equal(mask & 7, hCode, `male ${style} -> hairCode ${hCode}`);
      assert.equal((mask >> 6) & 3, bCode, `male ${beard} -> beardCode ${bCode}`);
      assert.equal((mask & COMP_EXPLICIT_BEARD_BIT) !== 0, true, 'explicit beard bit 256 set for all male profiles');
    }
  }

  // applyCaptainProfileToActor stamps compMask directly onto the GPU actor.
  const actor = { role: 'Captain', shirt: [0, 0, 0], trousers: [0, 0, 0], skin: [0, 0, 0], hair: [0, 0, 0], face: [0, 0, 0, 0] };
  const prof = normalizeCaptainProfile({ sex: 'male', hairStyle: 'queue', facialHair: 'tercio' }, EPOCH_1550);
  applyCaptainProfileToActor(actor, prof, EPOCH_1550);
  assert.equal(actor.compMask, 3 | (1 << 6) | COMP_EXPLICIT_BEARD_BIT);
});

test('randomizeCaptainProfile uses ancestry-natural hair pools (zero neon copper/auburn on African/Caribbean)', () => {
  const darkPoolAncestries = ['west-african', 'north-african', 'caribbean'];
  for (const anc of darkPoolAncestries) {
    for (let seed = 1; seed <= 80; seed++) {
      const p = randomizeCaptainProfile({ sex: seed % 2 ? 'female' : 'male', ancestry: anc, dateMs: EPOCH_1550, seed: seed * 97 });
      assert.notEqual(p.hairColor, 'copper', `${anc} seed ${seed} must not pick neon copper`);
      assert.notEqual(p.hairColor, 'auburn', `${anc} seed ${seed} must not pick auburn`);
    }
  }
  const euroHair = new Set();
  for (let seed = 1; seed <= 60; seed++) {
    euroHair.add(randomizeCaptainProfile({ sex: 'female', ancestry: 'atlantic', dateMs: EPOCH_1550, seed: seed * 31 }).hairColor);
  }
  assert.ok(euroHair.size >= 3, 'atlantic randomize produces natural variety');
});

test('broadside gunnery auto-ranges with RK2 solver onto enemy hull at 180 m and 350 m', () => {
  const model = getShipModel('nina');
  const solvedElevs = [];
  for (const rangeM of [180, 350]) {
    const player = {
      id: 'player', modelId: 'nina', model,
      length: model.runtime.length, beam: model.runtime.beam,
      heading: 0, x: 0, z: 0, heave: 0, pitch: 0, roll: 0, showProw: true,
    };
    player.hydrodynamics = boatHydrodynamics(player.length, player.beam, 12, 0, 'nina');
    const enemy = {
      id: 'corsair', modelId: 'nina', model, faction: 'enemy',
      length: model.runtime.length, beam: model.runtime.beam,
      heading: 0, x: rangeM, z: 0, heave: 0, pitch: 0, roll: 0, showProw: true,
    };
    enemy.hydrodynamics = boatHydrodynamics(enemy.length, enemy.beam, 12, 0, 'nina');

    const company = createCompany(undefined, 'nina');
    const events = [];
    const guns = createShipGunnery(player, { getVessels: () => [enemy], onEvent: (e) => events.push(e) });
    assert.equal(guns.autoRange, true, 'Gunner’s Mate auto-range is ON by default');
    assert.equal(guns.readyAtQuarters('starboard'), true);
    assert.equal(manGunStationsImmediate(company, player), true);
    const arcs = guns.computeAimTrajectories({ wind: [0, 0, 0] });
    assert.ok(arcs.length > 0, `3D aiming ribbons generated at ${rangeM} m`);
    assert.ok(Number.isFinite(guns.elevation) && guns.elevation !== 0, `RK2 solver actively ranges guns at ${rangeM} m (got ${guns.elevation}°)`);
    solvedElevs.push(guns.elevation);
    assert.equal(guns.aimSummary?.hitKind, 'ship', `aim trajectory locks onto enemy ship at ${rangeM} m (got ${guns.aimSummary?.hitKind} @ ${guns.aimSummary?.rangeMeters} m)`);

    // Firing the auto-ranged broadside actually strikes the enemy hull!
    assert.equal(guns.fire('starboard'), true);
    for (let i = 0; i < 300; i++) {
      stepCompany(company, player, 1 / 60, 0);
      guns.update(1 / 60, [0, 0, 0]);
    }
    const hits = events.filter((e) => e.type === 'impact' && e.kind === 'ship');
    assert.ok(hits.length >= 1, `auto-ranged broadside at ${rangeM} m hits enemy hull (got ${hits.length} hits)`);

    // Manual elevation drag disables autoRange; trainOnTarget re-enables it.
    guns.setElevation(2.5);
    assert.equal(guns.autoRange, false);
    guns.trainOnTarget('starboard');
    assert.equal(guns.autoRange, true);
  }
  assert.ok(solvedElevs[1] > solvedElevs[0], `longer range requires higher elevation (${solvedElevs[0]}° -> ${solvedElevs[1]}°)`);
});

test('auto-aim RK2 solver has zero feedback oscillation and scores volley #1 hull hits on heeling ships at 184 m and 350 m', () => {
  const model = getShipModel('nina');
  for (const rangeM of [184, 350]) {
    for (const rollRad of [-0.08, 0, 0.08]) {
      const player = {
        id: 'player', modelId: 'nina', model,
        length: model.runtime.length, beam: model.runtime.beam,
        heading: 299, x: 0, z: 0, heave: 0, pitch: 0.03, roll: rollRad, surgeVelocity: 2.7, showProw: true,
      };
      player.hydrodynamics = boatHydrodynamics(player.length, player.beam, 12, 0, 'nina');
      const enemy = {
        id: 'corsair', modelId: 'nina', model, faction: 'enemy',
        length: model.runtime.length, beam: model.runtime.beam,
        heading: 280,
        x: Math.sin((165 * Math.PI) / 180) * rangeM,
        z: -Math.cos((165 * Math.PI) / 180) * rangeM,
        heave: 0, pitch: 0, roll: 0, surgeVelocity: 2.5, showProw: true,
      };
      enemy.hydrodynamics = boatHydrodynamics(enemy.length, enemy.beam, 12, 0, 'nina');

      const company = createCompany(undefined, 'nina');
      const events = [];
      const guns = createShipGunnery(player, { getVessels: () => [enemy], onEvent: (e) => events.push(e) });
      assert.equal(guns.readyAtQuarters('port'), true);
      assert.equal(manGunStationsImmediate(company, player), true);

      // Repeated auto-range updates must converge to a rock-steady elevation (zero -2.7° <-> 0.0° flip-flop!).
      const elevSamples = [];
      for (let k = 0; k < 5; k++) {
        guns.update(0.3, [3, 0, -2]);
        elevSamples.push(guns.elevation);
      }
      const spread = Math.max(...elevSamples) - Math.min(...elevSamples);
      assert.ok(spread <= 0.11, `${rangeM}m roll=${rollRad}: auto-range must not oscillate (samples=${elevSamples.join(',')})`);

      guns.computeAimTrajectories({ wind: [3, 0, -2] });
      assert.equal(guns.aimSummary?.hitKind, 'ship', `${rangeM}m roll=${rollRad}: green arc must lock onto ship`);

      assert.equal(guns.fire('port'), true);
      for (let i = 0; i < 360; i++) {
        stepCompany(company, player, 1 / 60, 0);
        guns.update(1 / 60, [3, 0, -2]);
      }
      const shipHits = events.filter((e) => e.type === 'impact' && e.kind === 'ship');
      assert.ok(shipHits.length >= 1, `${rangeM}m roll=${rollRad}: volley #1 must score direct hit on enemy`);
      assert.ok((enemy.damage?.hullIntegrity ?? 1) < 1, `${rangeM}m roll=${rollRad}: enemy hull integrity must drop below 100% on volley #1`);
    }
  }
});

test('sterncastle parallax & depression headroom lock green ship/hull arcs and hit stern-on turning targets at 150 m, 184 m, 215 m', () => {
  const model = getShipModel('nina');
  for (const rangeM of [150, 184, 215]) {
    for (const rollRad of [-0.08, 0, 0.08]) {
      const player = {
        id: 'player', modelId: 'nina', model,
        length: model.runtime.length, beam: model.runtime.beam,
        heading: 342, x: 0, z: 0, heave: 0, pitch: 0.02, roll: rollRad,
        surgeVelocity: 2.06, yawRate: 0.06, showProw: true,
      };
      player.hydrodynamics = boatHydrodynamics(player.length, player.beam, 12, 0, 'nina');
      const brg = (74 * Math.PI) / 180;
      const enemy = {
        id: 'santa-cruz', modelId: 'nina', model, faction: 'enemy',
        length: model.runtime.length, beam: model.runtime.beam,
        heading: 74, // stern-on narrow 6 m target (exact p4v2_02 geometry!)
        x: Math.sin(brg) * rangeM, z: -Math.cos(brg) * rangeM,
        heave: 0, pitch: 0, roll: 0, surgeVelocity: 2.0, showProw: true,
      };
      enemy.hydrodynamics = boatHydrodynamics(enemy.length, enemy.beam, 12, 0, 'nina');

      const company = createCompany(undefined, 'nina');
      const events = [];
      const guns = createShipGunnery(player, { getVessels: () => [enemy], onEvent: (e) => events.push(e) });
      assert.ok(guns.elevationRange.min <= -7, 'swivel depression headroom allows >= 7° below horizontal');
      assert.equal(guns.readyAtQuarters('starboard'), true);
      assert.equal(manGunStationsImmediate(company, player), true);
      assert.ok(guns.elevation > guns.elevationRange.min + 1, `${rangeM}m roll=${rollRad}: elevation (${guns.elevation}°) must not slam floor`);

      guns.computeAimTrajectories({ wind: [3, 0, -2] });
      assert.equal(guns.aimSummary?.hitKind, 'ship', `${rangeM}m roll=${rollRad}: stern-on preview arc must lock onto ship`);

      assert.equal(guns.fire('starboard'), true);
      for (let i = 0; i < 360; i++) {
        const dt = 1 / 60;
        player.heading = (player.heading + (player.yawRate * 180) / Math.PI * dt) % 360;
        player.x += Math.sin((player.heading * Math.PI) / 180) * player.surgeVelocity * dt;
        player.z += -Math.cos((player.heading * Math.PI) / 180) * player.surgeVelocity * dt;
        enemy.x += Math.sin((enemy.heading * Math.PI) / 180) * enemy.surgeVelocity * dt;
        enemy.z += -Math.cos((enemy.heading * Math.PI) / 180) * enemy.surgeVelocity * dt;
        stepCompany(company, player, dt, 0);
        guns.update(dt, [3, 0, -2]);
      }
      const shipHits = events.filter((e) => e.type === 'impact' && e.kind === 'ship');
      assert.ok(shipHits.length >= 1, `${rangeM}m roll=${rollRad}: stern-on turning volley #1 must hit hull`);
      assert.ok((enemy.damage?.hullIntegrity ?? 1) < 1, `${rangeM}m roll=${rollRad}: enemy hull integrity must drop below 100%`);
    }
  }
});

test('computeCombatBroadsideOrbit aims camera forward directly toward enemy across all 4 cardinal bearings', () => {
  const targets = [
    { label: 'East (+X)', x: 220, z: 0 },
    { label: 'West (-X)', x: -220, z: 0 },
    { label: 'North (-Z)', x: 0, z: -220 },
    { label: 'South (+Z)', x: 0, z: 220 },
  ];
  for (const t of targets) {
    const orb = computeCombatBroadsideOrbit({
      playerBoat: { x: 0, z: 0, heading: 0 },
      targetBoat: t,
    });
    assert.ok(orb);
    // Match js/camera.js placeOrbitCamera: camera.yaw = -orbit.yaw, forward = (sin(yaw), -cos(yaw)).
    const camYaw = -orb.yaw;
    const fwdX = Math.sin(camYaw);
    const fwdZ = -Math.cos(camYaw);
    const len = Math.hypot(t.x, t.z);
    const dot = fwdX * (t.x / len) + fwdZ * (t.z / len);
    assert.ok(dot > 0.9, `${t.label}: broadside camera must face enemy (dot=${dot.toFixed(3)})`);
  }
});

test('computeWindSafeBroadsideHeading NEVER luffs within 54° of wind across 360° sweeps', () => {
  const minOffWindDeg = 54;
  for (let windDirDeg = 0; windDirDeg < 360; windDirDeg += 30) {
    const windFromDeg = ((windDirDeg - 90) % 360 + 360) % 360;
    for (let brgDeg = 0; brgDeg < 360; brgDeg += 30) {
      const rad = (brgDeg * Math.PI) / 180;
      const sol = computeWindSafeBroadsideHeading({
        playerBoat: { x: 0, z: 0, heading: 15 },
        targetBoat: { x: Math.sin(rad) * 200, z: -Math.cos(rad) * 200 },
        windDirDeg,
        minOffWindDeg,
      });
      assert.ok(sol);
      const diff = Math.abs((((sol.headingDeg - windFromDeg) + 540) % 360) - 180);
      assert.ok(
        diff >= minOffWindDeg - 1,
        `windDir=${windDirDeg} brg=${brgDeg}: heading ${sol.headingDeg}° was ${diff.toFixed(1)}° off wind-from ${windFromDeg}° (< ${minOffWindDeg}°)!`,
      );
    }
  }
});

test('showPrizeTakenCard presents Commission, Ransom & Plunder, and Sink & Salvage cleanly', () => {
  const doc = makeFakeDom();
  let chosen = null;
  const modal = showPrizeTakenCard(doc.body, {
    documentRef: doc,
    shipName: 'Corsair Xebec',
    flag: 'Corsair Raider',
    hullPct: 68,
    plunder: { scuttleHullRepair: 0.25, cargoTonnes: 10 },
    canCommissionConsort: true,
    consortCount: 1,
    consortMax: 3,
    coinLabel: '140 cruzados',
    onCommission: () => { chosen = 'commission'; },
    onRansomPlunder: () => { chosen = 'ransom'; },
    onSinkSalvage: () => { chosen = 'salvage'; },
  });
  assert.ok(modal);
  assert.ok(doc.body.querySelector('#prize-taken-modal'));
  const commBtn = doc.body.querySelector('[data-prize-action="commission"]');
  const ransomBtn = doc.body.querySelector('[data-prize-action="ransom"]');
  const salvageBtn = doc.body.querySelector('[data-prize-action="salvage"]');
  assert.ok(commBtn && ransomBtn && salvageBtn, 'all 3 prize disposition buttons rendered');
  commBtn.onclick();
  assert.equal(chosen, 'commission');
  assert.equal(doc.body.querySelector('#prize-taken-modal'), null, 'modal closes cleanly after selection');
});

test('describePortLandmark provides rich 1550s lore across landmarks and stamps market trade spreads', () => {
  const lisbon = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'lisbon');
  const rumors = buildMarketRumorIntel({
    era: NEW_WORLD_ERA,
    ports: HISTORICAL_COLONIAL_PORTS,
    port: lisbon,
    dateMs: EPOCH_1550,
  });
  assert.ok(rumors.length >= 1);
  assert.ok(rumors[0].multiplier >= 1.1, 'market rumor carries spread multiplier');
  assert.match(rumors[0].hintTag, /×/, 'hintTag displays multiplier spread');

  const kinds = [
    { kind: 'wall_tower', name: 'Wall tower' },
    { kind: 'market_stall', name: 'Market stall' },
    { kind: 'quay', name: 'Stone quay' },
    { kind: 'shipyard', name: 'Ribeira shipyard' },
    { kind: 'church', name: 'Chapel of São Paulo' },
    { kind: 'tavern', name: 'Taberna do Cais' },
    { kind: 'gate', name: 'Harbour gate' },
    { kind: 'townhouse', name: 'Merchant house' },
  ];
  for (const ref of kinds) {
    const res = describePortLandmark({ ref, portName: 'Lisbon', marketRumors: rumors });
    assert.ok(res.text.length > 40, `${ref.kind} yields substantive lore`);
    assert.doesNotMatch(res.text, /no one here can say more/i, `${ref.kind} never falls back to dead placeholder`);
  }
  const mkt = describePortLandmark({ ref: { kind: 'market_stall', name: 'Market stall' }, portName: 'Lisbon', marketRumors: rumors });
  assert.equal(mkt.openMarket, true);
  assert.ok(mkt.discoveredRumors.length >= 1, 'inspecting market stall stamps live trade rumour');
});

test('careerPort.view() exposes nextMilestone linking trade purse to Shipyard & Squadron goals', () => {
  const lisbon = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'lisbon');
  const saved = { career: { purse: 180, cargo: {}, refits: [], fleet: [] } };
  const store = { read: () => saved, write: (patch) => Object.assign(saved, patch), clear: () => {} };
  const boat = { modelId: 'nina', cargoTonnes: 0, provisionDays: 45, damage: { hullIntegrity: 1, rigIntegrity: 1, crewCasualties: { total: 24, able: 24, wounded: 0, killed: 0 } } };
  const voyage = { dateMs: EPOCH_1550, provisions: { food: 60, water: 45 }, morale: 0.85 };
  const port = createCareerPort({
    era: NEW_WORLD_ERA,
    store,
    boat,
    getVoyage: () => voyage,
    getCompany: () => null,
    getPort: () => lisbon,
    getPorts: () => HISTORICAL_COLONIAL_PORTS,
    capacityOf: () => 28,
    hullMassOf: () => 80000,
  });
  const v1 = port.view();
  assert.ok(v1.nextMilestone, 'nextMilestone present on port.view()');
  assert.ok(v1.nextMilestone.cost > 0);
  assert.ok(v1.nextMilestone.progressPct >= 0 && v1.nextMilestone.progressPct <= 100);
  assert.ok(v1.nextMilestone.sectionId === 'port-sec-yard' || v1.nextMilestone.sectionId === 'port-sec-fleet');

  // Rich captain sees ready milestone when purse covers the target.
  port.ledger.purse = 20000;
  const v2 = port.view();
  assert.equal(v2.nextMilestone.ready, true);
  assert.equal(v2.nextMilestone.progressPct, 100);
});

test('layoutChartPortLabels separates clustered Iberian ports and respects cartouche/toolbar occupied rects', () => {
  const occupied = [
    { x0: 10, y0: 6, x1: 730, y1: 52 }, // top toolbar
    { x0: 14, y0: 54, x1: 294, y1: 96 }, // cartouche
  ];
  const entries = [
    { id: 'cadiz', name: 'Cádiz', x: 410, y: 310, width: 42, height: 14, priority: 3, mustShow: true },
    { id: 'sanlucar', name: 'Sanlúcar', x: 404, y: 300, width: 62, height: 14, priority: 2, mustShow: true },
    { id: 'sevilla', name: 'Sevilla', x: 418, y: 284, width: 48, height: 14, priority: 3, mustShow: true },
    { id: 'lisbon', name: 'Lisboa', x: 342, y: 266, width: 48, height: 14, priority: 4, mustShow: true },
    { id: 'lagos', name: 'Lagos', x: 355, y: 304, width: 44, height: 14, priority: 2, mustShow: true },
  ];
  const placed = layoutChartPortLabels(entries, {
    viewport: { width: 1200, height: 760 },
    occupied,
  });
  assert.equal(placed.length, entries.length, 'all clustered Iberian labels placed');
  const overlaps = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
  for (let i = 0; i < placed.length; i++) {
    for (const occ of occupied) {
      assert.equal(overlaps(placed[i].box, occ), false, `${placed[i].name} must not overlap toolbar/cartouche`);
    }
    for (let j = i + 1; j < placed.length; j++) {
      assert.equal(
        overlaps(placed[i].box, placed[j].box),
        false,
        `${placed[i].name} and ${placed[j].name} labels must not overlap`,
      );
    }
  }
});
