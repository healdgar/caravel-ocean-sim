// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createCareerPort } from '../js/career-port.js';
import { createCareerStore } from '../js/career-save.js';
import { NEW_WORLD_ERA } from '../js/career-era.js';

function makeMemoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

test('installing a 3-day shipyard refit across a 7-day charter bucket NEVER duplicates active charters', () => {
  const funchal = { id: 'funchal', name: 'Funchal', crown: 'portugal', latitude: 32.64, longitude: -16.9, baseTier: 3 };
  const lisbon = { id: 'lisbon', name: 'Lisbon', crown: 'portugal', latitude: 38.71, longitude: -9.14, baseTier: 4 };
  const cadiz = { id: 'cadiz', name: 'Cadiz', crown: 'spain', latitude: 36.53, longitude: -6.29, baseTier: 4 };
  const allPorts = [funchal, lisbon, cadiz];

  // Start 1 day before a 7-day bucket boundary so a 3-day refit crosses the bucket!
  const DAY_MS = 86400000;
  const startBucket = Math.floor(Date.UTC(1550, 5, 10) / (7 * DAY_MS));
  const dateBeforeBoundary = (startBucket + 1) * (7 * DAY_MS) - DAY_MS;

  const store = createCareerStore({ storage: makeMemoryStorage(), session: makeMemoryStorage() });
  store.claim();
  const voyage = { dateMs: dateBeforeBoundary, provisions: { food: 40, water: 40 }, crewHealth: 1, morale: 0.9 };
  const boat = {
    modelId: 'nina',
    cargoTonnes: 0,
    provisionDays: 40,
    damage: { hullIntegrity: 1, rigIntegrity: 1, maxHullEnergy: 400000, crewCasualties: { total: 24, able: 24, wounded: 0, killed: 0 } },
    magazine: { initialPowderKg: 816, powderKg: 816, barrelMassKg: 40.8, barrelsTotal: 20, barrelsRemaining: 20, initialRounds: { round: 60 }, rounds: { round: 60 } },
  };
  const cp = createCareerPort({
    era: NEW_WORLD_ERA,
    store,
    boat,
    getVoyage: () => voyage,
    getCompany: () => null,
    getPort: () => funchal,
    getPorts: () => allPorts,
    capacityOf: () => 28,
    hullMassOf: () => 60000,
    passDays: (days) => { voyage.dateMs += days * DAY_MS; },
  });
  cp.earn(2000);

  const before = cp.view();
  assert.ok(before.charters.offers.length >= 2, 'Funchal should offer charters');
  const accepted = before.charters.offers.slice(0, 2);
  for (const offer of accepted) {
    assert.equal(cp.acceptCharter(offer.id).ok, true);
  }
  assert.equal(cp.view().charters.active.length, 2);

  // Install 3-day Copper & Tar Sheathing refit (crosses 7-day dayBucket boundary!)
  const bucketBefore = Math.floor(voyage.dateMs / (7 * DAY_MS));
  assert.equal(cp.buyRefit('hull-sheathing'), true);
  const bucketAfter = Math.floor(voyage.dateMs / (7 * DAY_MS));
  assert.notEqual(bucketAfter, bucketBefore, '3-day refit must cross 7-day dayBucket boundary');

  const after = cp.view();
  // Active vessel capabilities / refitBonuses exposed cleanly
  assert.ok(after.refitBonuses);
  assert.ok(after.refitBonuses.hullEnergyMultiplier > 1.2);
  assert.ok(after.refitBonuses.dragMultiplier < 0.9);
  assert.equal(boat.cargoCapacityTonnes, 28);

  // Zero semantic duplicates of active charters may appear in offers!
  const semKey = (c) => (c.kind === 'bounty' ? `bounty|${c.issuerPortId ?? ''}` : `${c.kind ?? ''}|${c.destinationPortId ?? ''}|${c.goodId ?? ''}`);
  const activeKeys = new Set(after.charters.active.map(semKey));
  for (const offer of after.charters.offers) {
    assert.equal(
      activeKeys.has(semKey(offer)),
      false,
      `Offer "${offer.title}" (${semKey(offer)}) duplicates an active charter after refit time advance!`,
    );
  }

  // Installing expanded-hold updates boat.cargoCapacityTonnes to 42 t for vessel-cargo visibility
  assert.equal(cp.buyRefit('expanded-hold'), true);
  assert.equal(boat.cargoCapacityTonnes, 42);
  assert.equal(cp.view().refitBonuses.cargoBonusTonnes, 14);
});
