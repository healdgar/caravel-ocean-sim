// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NEW_WORLD_ERA } from '../js/career-era.js';
import { createCareerStore, createIntelLedger } from '../js/career-save.js';
import {
  ensureCareerLedger,
  marketQuote,
  partialProvisionQuote,
  partialCrewQuote,
  partialRepairQuote,
  setBoardMarket,
} from '../js/career-trade.js';
import {
  CHARTER_KINDS,
  CHARTER_MAX_ACTIVE,
  generatePortCharters,
  acceptCharter,
  abandonCharter,
  recordCharterCombatVictory,
  deliverCharterAtPort,
  evaluateChartersOnArrival,
} from '../js/career-charters.js';
import { createCareerPort } from '../js/career-port.js';
import { firstMateBonuses, formatFirstMateBonuses } from '../js/first-mate.js';
import { createVoyage, stepVoyage, takeCelestialSight, raiseInterrupt } from '../js/voyage/passage.js';
import { createVoyageController } from '../js/voyage/voyage-controller.js';
import { createVesselDamageState } from '../js/gunnery-control.js';
import { setVesselHullIntegrity } from '../js/vessel-damage.js';
import { HISTORICAL_COLONIAL_PORTS } from '../js/coastal-world.js';

const DAY_MS = 86400000;
const LISBON = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'lisbon');
const CADIZ = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'cadiz');
const FUNCHAL = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'funchal');

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

test('First Mate mechanical bonuses scale from real Castle & Commons skills and legacy learning text', () => {
  const none = firstMateBonuses(null);
  assert.equal(none.active, false);
  assert.equal(none.drFactor, 1);
  assert.equal(none.tradeBonus, 0);
  assert.equal(none.medicineFactor, 1);

  const skilled = firstMateBonuses({
    name: 'Juana Cubero',
    role: 'merchant',
    skills: [
      { skill: 'letters', ability: 'master' },
      { skill: 'reckoning', ability: 'skilled' },
      { skill: 'craft', ability: 'skilled' },
      { skill: 'arms', ability: 'able' },
      { skill: 'scripture', ability: 'skilled' },
    ],
  });
  assert.equal(skilled.active, true);
  assert.ok(skilled.drFactor < 0.80, `drFactor=${skilled.drFactor}`);
  assert.ok(skilled.tradeBonus >= 0.04, `tradeBonus=${skilled.tradeBonus}`);
  assert.ok(skilled.seamanshipBonus >= 0.08, `seamanshipBonus=${skilled.seamanshipBonus}`);
  assert.ok(skilled.combatBonus >= 0.03, `combatBonus=${skilled.combatBonus}`);
  assert.ok(skilled.medicineFactor < 0.90, `medicineFactor=${skilled.medicineFactor}`);
  assert.ok(formatFirstMateBonuses(skilled.active ? { name: 'Juana', role: 'merchant', skills: [{ skill: 'letters', ability: 'master' }] } : null).length > 0);

  // Legacy saved mate without `skills` array still parses `about.learning` + `role`.
  const legacy = firstMateBonuses({
    name: 'Diogo Cordoeiro',
    role: 'roper',
    about: { learning: 'able letters, skilled craft' },
  });
  assert.ok(legacy.drFactor < 0.95);
  assert.ok(legacy.seamanshipBonus >= 0.10);

  // Trade bonus improves spread while strictly keeping sell < buy.
  const ledger = ensureCareerLedger({}, NEW_WORLD_ERA, Date.UTC(1550, 2, 14));
  const good = NEW_WORLD_ERA.goods.find((g) => g.id === 'cloth');
  const baseQ = marketQuote(NEW_WORLD_ERA, ledger, LISBON, good, Date.UTC(1550, 2, 14));
  const mateQ = marketQuote(NEW_WORLD_ERA, ledger, LISBON, good, Date.UTC(1550, 2, 14), { tradeBonus: skilled.tradeBonus });
  assert.ok(mateQ.buy <= baseQ.buy && mateQ.sell >= baseQ.sell);
  assert.ok(mateQ.sell < mateQ.buy, 'spread never inverts into zero-risk arbitrage');
});

test('living port charters generate from board state/intel, enforce max-3 cap, and resolve dispatch, cargo delivery, and bounties', () => {
  const dateMs = Date.UTC(1550, 3, 1, 12, 0, 0);
  const ledger = ensureCareerLedger({ purse: 400 }, NEW_WORLD_ERA, dateMs);
  const intel = createIntelLedger();
  intel.ports[FUNCHAL.id] = {
    portId: FUNCHAL.id,
    portName: FUNCHAL.name,
    asOfDateMs: dateMs - 3 * DAY_MS,
    town: { besieged: true, plague: false, hunger: 0.4 },
    market: [],
  };
  const boardState = {
    petitions: [{ title: 'Famine in the lower parish', text: 'Grain stores are thin' }],
    camps: [{ king: 'Rui do Mato', members: 18, raids: 4 }],
    envoys: [{ about: 'the spice tariff at Seville', to: 'Seville' }],
  };
  const offers = generatePortCharters({
    port: LISBON,
    year: 1550,
    dateMs,
    ports: HISTORICAL_COLONIAL_PORTS,
    era: NEW_WORLD_ERA,
    ledger,
    boardState,
    intelLedger: intel,
    capacity: 28,
  });
  assert.ok(offers.length >= 3 && offers.length <= 4, `expected 3-4 charters, got ${offers.length}`);
  assert.ok(offers.some((c) => c.kind === CHARTER_KINDS.BLOCKADE && c.destinationPortId === FUNCHAL.id), 'crisis port spawns relief blockade run');
  assert.ok(offers.some((c) => c.kind === CHARTER_KINDS.DISPATCH), 'envoy spawns dispatch charter');
  assert.ok(offers.some((c) => c.kind === CHARTER_KINDS.BOUNTY && c.title.includes('Rui do Mato')), 'live Bandit King named in warrant');

  // Accept up to CHARTER_MAX_ACTIVE, reject 4th.
  for (let i = 0; i < CHARTER_MAX_ACTIVE; i++) {
    assert.equal(acceptCharter(ledger, offers[i], dateMs).ok, true);
  }
  if (offers[3]) {
    assert.equal(acceptCharter(ledger, offers[3], dateMs).reason, 'max-active');
  }

  // Dispatch auto-completes on arrival at destination port.
  const dispatch = ledger.charters.find((c) => c.kind === CHARTER_KINDS.DISPATCH);
  if (dispatch) {
    const purseBefore = ledger.purse;
    const arrived = evaluateChartersOnArrival(ledger, { portId: dispatch.destinationPortId, dateMs: dateMs + 4 * DAY_MS });
    assert.equal(arrived.completed.length, 1);
    assert.equal(ledger.purse, purseBefore + dispatch.reward);
    assert.equal(ledger.completedCharters, 1);
  }

  // Bounty becomes claimable after combat victory, then pays out at Harbour Master.
  const bountyOffer = offers.find((c) => c.kind === CHARTER_KINDS.BOUNTY);
  if (!ledger.charters.some((c) => c.id === bountyOffer.id)) {
    abandonCharter(ledger, ledger.charters[0].id);
    assert.equal(acceptCharter(ledger, bountyOffer, dateMs).ok, true);
  }
  assert.equal(deliverCharterAtPort(ledger, bountyOffer.id, { portId: LISBON.id, dateMs }).reason, 'unfulfilled');
  assert.equal(recordCharterCombatVictory(ledger, { shipName: 'Corsair Xebec' }).length, 1);
  const pursePreBounty = ledger.purse;
  const claimed = deliverCharterAtPort(ledger, bountyOffer.id, { portId: LISBON.id, dateMs: dateMs + 3 * DAY_MS });
  assert.equal(claimed.ok, true);
  assert.equal(ledger.purse, pursePreBounty + bountyOffer.reward);

  // Cargo relief/shortage delivery pulls cargo from hold and pays market + bonus.
  const relief = ledger.charters.find((c) => c.kind === CHARTER_KINDS.BLOCKADE || c.kind === CHARTER_KINDS.SHORTAGE);
  if (relief) {
    ledger.cargo[relief.goodId] = relief.tonnes;
    let deltaStow = 0;
    const pursePre = ledger.purse;
    const res = deliverCharterAtPort(ledger, relief.id, {
      portId: relief.destinationPortId,
      dateMs: dateMs + 5 * DAY_MS,
      sellPricePerTonne: 25,
      stowCargo: (d) => { deltaStow += d; },
    });
    assert.equal(res.ok, true);
    assert.equal(deltaStow, -relief.tonnes);
    assert.equal(ledger.cargo[relief.goodId], undefined);
    assert.equal(ledger.purse, pursePre + relief.reward + relief.tonnes * 25);
  }
});

test('partial port purchases work for low purses without breaking zero-purse rejection or closed-market guards', () => {
  const store = createCareerStore({ storage: memStorage(), session: memStorage() });
  store.claim();
  const boat = {
    modelId: 'nina',
    cargoTonnes: 0,
    provisionDays: 10,
    damage: createVesselDamageState({ modelId: 'nina', crewTotal: 20 }),
  };
  const voyage = createVoyage({ dateMs: Date.UTC(1550, 2, 14) });
  voyage.provisions = { food: 10, water: 10 };
  const port = createCareerPort({
    era: NEW_WORLD_ERA,
    store,
    boat,
    getVoyage: () => voyage,
    getCompany: () => null,
    getPort: () => LISBON,
    getPorts: () => HISTORICAL_COLONIAL_PORTS,
    capacityOf: () => 28,
    hullMassOf: () => 60000,
  });

  // Partial provisions: purse of 30 pesos is less than full 120d/90d bill, yet buys partial food/water.
  port.ledger.purse = 30;
  const provQ = partialProvisionQuote(NEW_WORLD_ERA, voyage.provisions, 20, 30);
  assert.equal(provQ.partial, true);
  assert.equal(provQ.affordable, true);
  assert.equal(port.provision(), true);
  assert.ok(voyage.provisions.food > 10 && voyage.provisions.food < 120);
  assert.ok(port.purse < 30);

  // Partial crew hire: 3 killed hands, purse covers 1 hand.
  const c = boat.damage.crewCasualties;
  c.killed = 3; c.able = c.total - 3;
  port.ledger.purse = NEW_WORLD_ERA.costs.handBounty + 2;
  const crewQ = partialCrewQuote(NEW_WORLD_ERA, c, port.purse);
  assert.equal(crewQ.partial, true);
  assert.equal(crewQ.count, 1);
  assert.equal(port.hireCrew(), true);
  assert.equal(c.killed, 2);
  assert.equal(c.able, c.total - 2);

  // Partial repair: 50% hull damage, purse covers partial patch.
  setVesselHullIntegrity(boat.damage, 0.5);
  port.ledger.purse = 120;
  const repQ = partialRepairQuote(LISBON, 1500, boat.damage, 120);
  assert.equal(repQ.partial, true);
  assert.equal(repQ.affordable, true);
  assert.equal(port.repair(), true);
  assert.ok(boat.damage.hullIntegrity > 0.5 && boat.damage.hullIntegrity < 1);

  // Closed board market exposes marketClosed and refuses both buy & sell.
  port.ledger.purse = 1000;
  port.ledger.cargo.cloth = 4;
  setBoardMarket(port.ledger, LISBON.id, { closed: true, goods: { cloth: { price: 2.5, onMarket: 50 } } });
  const v = port.view();
  assert.equal(v.marketClosed, true);
  assert.equal(port.buy('cloth', 1).tonnes, 0);
  assert.equal(port.sell('cloth', 1).tonnes, 0);
});

test('survival bite, overdue wages, and manual celestial sights work in passage.js', () => {
  const voyage = createVoyage({ dateMs: Date.UTC(1550, 2, 14, 12, 0, 0), passive: false });
  voyage.distanceTrueNm = 20;
  voyage.provisions = { food: 0, water: 0 };
  voyage.crewHealth = 0.24;
  voyage.morale = 0.21;
  voyage.rate = 3600;
  voyage.tier = 'crossing';
  voyage.warpCap = 3600;
  const boat = { heading: 270, surgeVelocity: 3, leewayVelocity: 0, provisionDays: 0 };

  let sawCrewLoss = false, sawMutiny = false;
  for (let i = 0; i < 420; i++) {
    const evs = stepVoyage(voyage, 0.25, { boat, ignoreCurrent: true, unpaidWageDays: 60 });
    for (const e of evs) {
      if (e.type === 'crew-loss') sawCrewLoss = true;
      if (e.type === 'mutiny') sawMutiny = true;
    }
  }
  assert.equal(sawCrewLoss, true, 'starvation/dehydration triggers crew-loss event');
  assert.equal(sawMutiny, true, 'low morale + overdue wages triggers mutiny parley');
  assert.ok((voyage.crewEfficiency ?? 1) < 0.75, `degraded crewEfficiency=${voyage.crewEfficiency}`);

  // Manual Polaris sight shrinks latUncNm and records polaris fix; overcast sky refuses sight.
  const v2 = createVoyage({ dateMs: Date.UTC(1550, 2, 14, 23, 0, 0) });
  v2.latUncNm = 42;
  const overcast = takeCelestialSight(v2, { polaris: { visible: true, estimatedLatitude: 38.7, sextantAltitude: 38.9 }, solar: { visible: false, altitude: -20 } }, { cloudCover: 0.9 });
  assert.equal(overcast.ok, false);
  const fix = takeCelestialSight(v2, { polaris: { visible: true, estimatedLatitude: 38.7, sextantAltitude: 38.9 }, solar: { visible: false, altitude: -20 } }, { cloudCover: 0.2, mateDrFactor: 0.75 });
  assert.equal(fix.ok, true);
  assert.equal(fix.kind, 'polaris');
  assert.ok(v2.latUncNm < 12, `latUncNm shrunk to ${v2.latUncNm}`);
  assert.equal(v2.fixes.at(-1).kind, 'polaris');
});

test('spyglass inspection preserves indigenous encounter choices and never promotes Attack to choice index 0', () => {
  const boat = { x: 0, z: 0, heading: 90, surgeVelocity: 3, leewayVelocity: 0, rudderTarget: 0, sailFore: 1, sailMain: 1, sailMizzen: 1 };
  const ctrl = createVoyageController({
    boat,
    P: { windDir: 270, windSpeed: 7, cloudCover: 0.2 },
    getVessels: () => [boat],
  });
  ctrl.start({ passive: false });
  const v = ctrl.voyage;
  raiseInterrupt(v, {
    type: 'sail',
    title: 'Sail ho!',
    text: 'A colonial caravel bears down on a coastal canoe flotilla.',
    encounter: {
      shipName: 'San Mateo',
      actuallyHostile: true,
      apparentHostile: true,
      archetype: { title: 'Castilian Caravel', rig: 'lateen caravel' },
      bearingPoint: 'WSW',
      flag: 'Castile',
      speedKts: 5,
    },
    choices: [
      { id: 'defend-indigenous', label: 'Defend the indigenous flotilla' },
      { id: 'trade-indigenous', label: 'Trade peacefully with the flotilla' },
      { id: 'spyglass', label: 'Inspect through spyglass' },
      { id: 'hold', label: 'Hold course' },
      { id: 'fight', label: 'Clear for action!' },
    ],
  }, 'watch');

  ctrl.resolveInterrupt('spyglass');
  const ids = v.interrupt.choices.map((c) => c.id);
  assert.ok(ids.includes('defend-indigenous'), 'defend-indigenous preserved after spyglass');
  assert.ok(ids.includes('trade-indigenous'), 'trade-indigenous preserved after spyglass');
  assert.notEqual(ids[0], 'fight', 'Attack is never promoted to index 0 after spyglass');
  assert.equal(ids.at(-1), 'spyglass', 'Re-aim Spyglass sits at the end');
});

test('a prize answers only the warrant whose patrol zone she was taken in, and only one', () => {
  const dateMs = Date.UTC(1550, 5, 1);
  const ledger = ensureCareerLedger({ purse: 300 }, NEW_WORLD_ERA, dateMs);
  const warrants = ['lisbon', 'seville', 'havana'].map((id) => {
    const port = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === id);
    const bounty = generatePortCharters({ port, year: 1550, dateMs, ports: HISTORICAL_COLONIAL_PORTS, era: NEW_WORLD_ERA, ledger })
      .find((c) => c.kind === CHARTER_KINDS.BOUNTY);
    assert.equal(acceptCharter(ledger, bounty, dateMs).ok, true);
    return bounty;
  });
  const [lisbon, , havana] = warrants;
  // A merchant taken in mid-ocean, far outside every red zone, answers no warrant.
  assert.deepEqual(recordCharterCombatVictory(ledger, { shipName: 'Santa Catalina', lat: 30, lon: -40 }), []);
  assert.equal(ledger.charters.filter((c) => c.readyToClaim).length, 0);
  // The corsair taken inside Havana's zone completes Havana's warrant and no other.
  const taken = recordCharterCombatVictory(ledger, { shipName: 'Corsair Xebec', lat: havana.patrolLat, lon: havana.patrolLon });
  assert.deepEqual(taken.map((c) => c.id), [havana.id]);
  assert.deepEqual(ledger.charters.filter((c) => c.readyToClaim).map((c) => c.id), [havana.id]);
  assert.equal(taken[0].targetName, havana.warrantShipName, 'the warrant still names whom it was for');
  assert.equal(taken[0].takenShipName, 'Corsair Xebec');
  // A capture with no known position answers one warrant, never all of them.
  assert.equal(recordCharterCombatVictory(ledger, { shipName: 'Hostile sail' }).length, 1);
  assert.equal(ledger.charters.filter((c) => c.readyToClaim).length, 2);
  assert.ok(ledger.charters.find((c) => c.id === lisbon.id));
});

test('a relief run to a hungry or besieged port carries food the era actually trades', () => {
  const dateMs = Date.UTC(1550, 5, 1);
  for (const town of [{ hunger: 0.6 }, { besieged: true }]) {
    const intelLedger = createIntelLedger();
    intelLedger.ports.porto = { portId: 'porto', town, market: [] };
    const offers = generatePortCharters({ port: LISBON, year: 1550, dateMs, ports: HISTORICAL_COLONIAL_PORTS, era: NEW_WORLD_ERA, intelLedger, capacity: 28 });
    const relief = offers.find((c) => c.kind === CHARTER_KINDS.BLOCKADE);
    assert.ok(relief, JSON.stringify(town));
    assert.equal(relief.goodId, 'fish', `salt fish feeds ${JSON.stringify(town)}`);
  }
});
