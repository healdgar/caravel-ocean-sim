// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createMateFigure, stepMateFigure, firstMateBonuses } from '../js/first-mate.js';
import { createStoryteller } from '../js/storyteller.js';
import { createFolkCard } from '../js/folk-card.js';
import { createBuildingCard } from '../js/building-card.js';
import {
  CAREER_CROWNS, FLEET_MAX_CONSORTS, FORAGE_COOLDOWN_DAYS,
  standingTier, adjustCrownStanding, pardonQuote, letterOfMarqueQuote, isCrownHostile,
  SHIP_REFITS, computeRefitBonuses, applyRefitsToBoat,
  addFleetConsort, removeFleetConsort, fleetCargoBonus, commissionShipOffers,
  ordnanceQuote, partialOrdnanceQuote, applyOrdnanceResupply,
  prizeIntegrityBonus, salvageRepairQuote, canForageAtSite, computeForageYield,
} from '../js/career-fleet-standing.js';
import { ensureCareerLedger, marketQuote, careerWorth, cargoCapacityTonnes } from '../js/career-trade.js';
import { parseCareerSave, createCareerSave, createCareerStore, CAREER_SAVE_VERSION } from '../js/career-save.js';
import { createCareerPort } from '../js/career-port.js';
import { NEW_WORLD_ERA } from '../js/career-era.js';
import { createDockingBoardingState, BOARDING_ORDERS } from '../js/boarding-docking.js';
import { vesselDamageSnapshot, restoreVesselDamageSnapshot } from '../js/vessel-damage.js';

function makeDamage({ totalCrew = 24, maxHullEnergy = 400000 } = {}) {
  return {
    hullIntegrity: 1,
    rigIntegrity: 1,
    maxHullEnergy,
    hullDamageJoules: 0,
    floodingTonnes: 0,
    floodingFraction: 0,
    holes: [],
    craters: [],
    fires: [],
    leaks: [],
    sunk: false,
    surrendered: false,
    battleMorale: 1,
    moraleState: 'steady',
    moraleShock: 0,
    crewCasualties: { total: totalCrew, able: totalCrew, wounded: 0, killed: 0 },
  };
}

function fakeDom() {
  const listeners = new Map();
  const makeNode = (tag) => {
    const node = {
      tagName: String(tag).toUpperCase(),
      id: '',
      className: '',
      hidden: false,
      disabled: false,
      textContent: '',
      value: '',
      dataset: {},
      style: {},
      children: [],
      isConnected: true,
      attributes: new Map(),
      listeners: new Map(),
      get childElementCount() { return this.children.length; },
      get firstChild() { return this.children[0] ?? null; },
      append(...items) {
        for (const it of items) {
          if (it && typeof it === 'object') { it.parentNode = this; this.children.push(it); }
        }
      },
      replaceChildren(...items) { this.children = []; this.append(...items); },
      remove() {
        if (this.parentNode) {
          const i = this.parentNode.children.indexOf(this);
          if (i >= 0) this.parentNode.children.splice(i, 1);
          this.parentNode = null;
        }
      },
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(fn);
      },
      click() {
        this.onclick?.();
        for (const fn of this.listeners.get('click') ?? []) fn({ preventDefault() {} });
      },
    };
    return node;
  };
  const body = makeNode('body');
  const head = makeNode('head');
  return {
    head,
    body,
    createElement: makeNode,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
  };
}

function makeMemoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

test('P0: solo captain figure renders ashore in 3rd-person before any First Mate is recruited', () => {
  const solo = createMateFigure(null, { id: 'cap-1', name: 'Capt. Elena', sex: 'female' });
  assert.equal(solo.figure, null);
  assert.equal(solo.garrison.soldiers.length, 1);
  assert.equal(solo.captainFigure.stationKind, 'captain');
  assert.equal(solo.captainFigure.sex, 'female');

  const ground = () => 2.5;
  const open = () => true;
  const moved1 = stepMateFigure(solo, 1 / 60, {
    ashore: true,
    captain: { x: 12, z: -8, yaw: 0.5 },
    ground,
    open,
    firstPerson: false,
  });
  assert.equal(moved1, true);
  assert.equal(solo.captainFigure.visible, true);
  assert.equal(solo.captainFigure.position[0], 12);
  assert.equal(solo.captainFigure.position[2], -8);

  // Walking advances walk blend; switching to 1st-person hides captain body cleanly.
  stepMateFigure(solo, 0.1, { ashore: true, captain: { x: 12.6, z: -8.2, yaw: 0.5 }, ground, open, firstPerson: false });
  assert.ok(solo.captainFigure.walk > 0);
  stepMateFigure(solo, 1 / 60, { ashore: true, captain: { x: 12.6, z: -8.2, yaw: 0.5 }, ground, open, firstPerson: true });
  assert.equal(solo.captainFigure.visible, false);
});

test('P0: storyteller hides phantom mate pill when counsel.visible() is false and reveals real recruited mate', () => {
  const doc = fakeDom();
  let realMate = null;
  const door = createStoryteller({
    documentRef: doc,
    storage: makeMemoryStorage(),
    game: { mate: () => realMate, nameOf: async () => realMate?.name ?? 'The mate' },
    counsel: {
      visible: () => Boolean(realMate),
      who: () => ({ name: realMate?.name ?? 'Tomás' }),
      topics: () => [{ id: 'where', label: 'Where are we?' }],
      answer: async () => ({ text: 'Lisbon.' }),
    },
  });
  const panel = doc.createElement('div');
  doc.body.append(panel);
  door.mount(panel);

  const saysEl = doc.body.children.find((c) => c.id === 'storyteller-says');
  assert.ok(saysEl);
  assert.equal(saysEl.hidden, true, 'must stay hidden when no First Mate is recruited');

  realMate = { id: 42, name: 'Beatriz Ferreira' };
  door.refresh();
  assert.equal(saysEl.hidden, false, 'must appear once a real First Mate is recruited');
  assert.equal(saysEl.children[0].textContent, 'Beatriz Ferreira, first mate');
});

test('P0 & Phase 2: folkCard and buildingCard pass structured metadata to extra callbacks', async () => {
  const doc = fakeDom();
  let folkSeen = null;
  const folk = createFolkCard({
    documentRef: doc,
    person: async () => ({ card: 'Diogo Pires — 31, husband · boatman · Lisboa\nLearning and skills\nLearning skilled reckoning, able arms\n', links: [] }),
    extra: (soul, el, card) => { folkSeen = { id: soul.id, learning: card?.learning, hasEl: Boolean(el) }; },
  });
  await folk.show({ id: 9, name: 'Diogo Pires', age: 31, role: 'boatman' }, 'walking the quay');
  assert.equal(folkSeen?.id, 9);
  assert.equal(folkSeen?.learning, 'skilled reckoning, able arms');

  let bFallbackCalled = false;
  const bCard = createBuildingCard({
    documentRef: doc,
    building: async () => null,
    extra: (ref, el, card) => { bFallbackCalled = ref.kind === 'Tavern' && card === null && Boolean(el); },
  });
  await bCard.show({ place: -1, name: 'Taberna do Cais', kind: 'Tavern', keeper: 'Rui' });
  assert.equal(bFallbackCalled, true);
});

test('Phase 2: Crown standing tariffs preserve sell < buy, hostiles block trade until pardon, marques work', () => {
  const port = { id: 'lisbon', name: 'Lisbon', crown: 'portugal', latitude: 38.7, longitude: -9.1, baseTier: 4 };
  const dateMs = Date.UTC(1550, 5, 10);
  const ledger = ensureCareerLedger({ purse: 2000 }, NEW_WORLD_ERA, dateMs);
  const good = NEW_WORLD_ERA.goods[0];

  for (const score of [-80, -40, 0, 35, 80]) {
    const tier = standingTier(score);
    const q = marketQuote(NEW_WORLD_ERA, ledger, port, good, dateMs, {
      tradeBonus: 0.06,
      standingBuyMul: tier.buyMul,
      standingSellMul: tier.sellMul,
    });
    assert.ok(q.sell < q.buy || q.buy <= 1, `no arbitrage at score ${score}: sell=${q.sell} buy=${q.buy}`);
  }

  // Career port integration: hostile blocks trade; pardon restores neutral; marque requires +10 standing.
  const store = createCareerStore({ storage: makeMemoryStorage(), session: makeMemoryStorage() });
  store.claim();
  const boat = {
    modelId: 'nina',
    cargoTonnes: 0,
    provisionDays: 60,
    rawMaterialsTonnes: 4,
    damage: makeDamage({ totalCrew: 24, maxHullEnergy: 400000 }),
    magazine: { initialPowderKg: 816, powderKg: 408, barrelMassKg: 40.8, barrelsTotal: 20, barrelsRemaining: 10, powderFraction: 0.5, initialRounds: { round: 60, hot: 10, chain: 16, grape: 16 }, rounds: { round: 30, hot: 10, chain: 12, grape: 12 } },
  };
  const voyage = { dateMs, provisions: { food: 40, water: 40 }, crewHealth: 0.7, morale: 0.8 };
  const cp = createCareerPort({
    era: NEW_WORLD_ERA,
    store,
    boat,
    getVoyage: () => voyage,
    getCompany: () => null,
    getPort: () => port,
    capacityOf: () => 25,
    hullMassOf: () => 60000,
  });
  cp.earn(2000);
  cp.adjustStanding('portugal', -70, 'Piracy');
  assert.equal(isCrownHostile(cp.ledger, 'portugal'), true);
  const blockedBuy = cp.buy(good.id, 1);
  assert.equal(blockedBuy.tonnes, 0);
  assert.equal(blockedBuy.hostile, true);

  assert.equal(cp.buyPardon(), true);
  assert.equal(cp.ledger.standing.portugal, 0);
  assert.equal(isCrownHostile(cp.ledger, 'portugal'), false);

  assert.equal(cp.buyLetterOfMarque(), false, 'marque requires +10 standing');
  cp.adjustStanding('portugal', 15, 'Escort');
  assert.equal(cp.buyLetterOfMarque(), true);
  assert.equal(cp.ledger.marques.portugal, true);
});

test('Phase 2: refits, ordnance, timber jury-rig, persistent fleet & save normalization', () => {
  const port = { id: 'lisbon', name: 'Lisbon', crown: 'portugal', latitude: 38.7, longitude: -9.1, baseTier: 4 };
  const dateMs = Date.UTC(1550, 5, 10);
  const store = createCareerStore({ storage: makeMemoryStorage(), session: makeMemoryStorage() });
  store.claim();
  const boat = {
    modelId: 'nina',
    cargoTonnes: 0,
    provisionDays: 60,
    rawMaterialsTonnes: 4,
    damage: makeDamage({ totalCrew: 24, maxHullEnergy: 400000 }),
    magazine: { initialPowderKg: 816, powderKg: 408, barrelMassKg: 40.8, barrelsTotal: 20, barrelsRemaining: 10, powderFraction: 0.5, initialRounds: { round: 60, hot: 10, chain: 16, grape: 16 }, rounds: { round: 20, hot: 10, chain: 10, grape: 10 } },
  };
  boat.damage.hullIntegrity = 0.55;
  boat.damage.rigIntegrity = 0.6;
  const voyage = { dateMs, provisions: { food: 40, water: 40 }, crewHealth: 0.7, morale: 0.8 };
  const cp = createCareerPort({
    era: NEW_WORLD_ERA,
    store,
    boat,
    getVoyage: () => voyage,
    getCompany: () => null,
    getPort: () => port,
    capacityOf: (id) => (id === 'santa-maria' ? 40 : 25),
    hullMassOf: () => 60000,
  });
  cp.earn(15000);

  // Refits apply idempotently to boat physics, hull energy, magazine, and hold capacity.
  const baseCap = cp.view().hold.capacity;
  assert.equal(cp.buyRefit('expanded-hold'), true);
  assert.equal(cp.view().hold.capacity, baseCap + 14);
  assert.equal(cp.buyRefit('bronze-culverins'), true);
  assert.equal(boat.refitFirepowerMultiplier, 1.25);
  assert.equal(boat.refitReloadMultiplier, 1.15);
  assert.equal(boat.magazine.barrelsTotal, Math.round(20 * 1.35));
  applyRefitsToBoat(boat, cp.ledger.refits);
  assert.equal(boat.magazine.barrelsTotal, Math.round(20 * 1.35), 'idempotent refit scaling');

  // Ordnance resupply fills powder & shot.
  assert.equal(cp.resupplyOrdnance(), true);
  assert.equal(boat.magazine.powderKg, boat.magazine.initialPowderKg);
  assert.equal(boat.magazine.rounds.round, boat.magazine.initialRounds.round);

  // Magazine rounds survive vesselDamageSnapshot round-trip.
  const snap = vesselDamageSnapshot(boat);
  boat.magazine.rounds.round = 3;
  restoreVesselDamageSnapshot(boat, snap);
  assert.equal(boat.magazine.rounds.round, boat.magazine.initialRounds.round);

  // Timber jury-rig spends 2 t timber and restores hull/rig.
  assert.equal(cp.juryRepairWithTimber(), true);
  assert.equal(boat.rawMaterialsTonnes, 2);
  assert.ok(boat.damage.hullIntegrity >= 0.75);

  // Persistent fleet caps at FLEET_MAX_CONSORTS and expands cargo & worth.
  assert.equal(cp.commissionConsort('nina'), true);
  assert.equal(cp.commissionConsort('pinta'), true);
  assert.equal(cp.commissionConsort('santa-maria'), true);
  assert.equal(cp.commissionConsort('nina'), false, 'cannot exceed 3 consorts');
  assert.equal(cp.ledger.fleet.length, FLEET_MAX_CONSORTS);
  assert.ok(fleetCargoBonus(cp.ledger, () => 25) > 0);
  const firstId = cp.ledger.fleet[0].id;
  assert.equal(cp.sellConsort(firstId), true);
  assert.equal(cp.ledger.fleet.length, 2);

  // Save round-trip keeps CAREER_SAVE_VERSION === 1 and restores all Phase 2 fields.
  const raw = store.read();
  assert.equal(raw.version, CAREER_SAVE_VERSION);
  const parsed = parseCareerSave(JSON.stringify(raw));
  assert.equal(parsed.career.fleet.length, 2);
  assert.equal(parsed.career.refits['bronze-culverins'], true);
  assert.ok(parsed.career.standing);
});

test('Phase 2: tactical boarding orders, intact prize bonus, and uncharted coast foraging cooldown', () => {
  // Intact prize earns +50% bonus; shattered wreck earns 0% bonus.
  assert.equal(prizeIntegrityBonus(400, 0.90).total, 600);
  assert.equal(prizeIntegrityBonus(400, 0.30).total, 400);

  // Tactical boarding orders + mate combatBonus.
  const playerBoat = { x: 0, z: 0, heading: 0, length: 20, beam: 6, damage: makeDamage({ totalCrew: 30 }) };
  const db = createDockingBoardingState(playerBoat, { getCombatBonus: () => 0.12 });
  const str = db.computePlayerStrength();
  assert.equal(str.mateBonus, 0.12);
  assert.equal(db.setBoardingOrder(BOARDING_ORDERS.RAKE), 'rake');
  assert.equal(db.state.boardingOrder, 'rake');
  assert.equal(BOARDING_ORDERS.PRESS, 'press');
  assert.equal(BOARDING_ORDERS.HOLD, 'hold');
  assert.equal(BOARDING_ORDERS.RAKE, 'rake');

  // Foraging & careening with 7-day per-site cooldown.
  const dateMs = Date.UTC(1550, 7, 1);
  const store = createCareerStore({ storage: makeMemoryStorage(), session: makeMemoryStorage() });
  store.claim();
  const voyage = { dateMs, provisions: { food: 12, water: 10 }, crewHealth: 0.65, morale: 0.7 };
  const boat = { modelId: 'nina', provisionDays: 10, rawMaterialsTonnes: 0, damage: makeDamage({ totalCrew: 20 }) };
  boat.damage.hullIntegrity = 0.6;
  const cp = createCareerPort({
    era: NEW_WORLD_ERA,
    store,
    boat,
    getVoyage: () => voyage,
    getCompany: () => null,
    getPort: () => null,
    capacityOf: () => 25,
    hullMassOf: () => 60000,
  });
  const first = cp.forageCoast({ lat: 18.2, lon: -66.1, climate: 'tropical', action: 'provisions' });
  assert.equal(first.ok, true);
  assert.ok(voyage.provisions.water > 20 && voyage.provisions.food > 20);
  assert.equal(first.curesScurvy, true);

  const blocked = cp.forageCoast({ lat: 18.2, lon: -66.1, climate: 'tropical', action: 'careen' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'cooldown');
  assert.equal(blocked.waitDays, FORAGE_COOLDOWN_DAYS);

  // Farther down the coast can careen & cut timber immediately.
  const careen = cp.forageCoast({ lat: 19.5, lon: -66.1, climate: 'tropical', action: 'careen' });
  assert.equal(careen.ok, true);
  assert.ok(boat.rawMaterialsTonnes >= 3);
  assert.ok(boat.damage.hullIntegrity >= 0.80);
});
