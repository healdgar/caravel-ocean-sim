import test from 'node:test';
import assert from 'node:assert/strict';
import { computeOpeningProgress, formatAshoreLeadCue, createOpeningArcController } from '../js/career-opening.js';
import { createCareerPort } from '../js/career-port.js';
import { NEW_WORLD_ERA } from '../js/career-era.js';
import { buildMarketRumorIntel } from '../js/ashore-discourse.js';

test('computeOpeningProgress guides fresh captain through mate -> venture -> put to sea', () => {
  const s0 = computeOpeningProgress({ portName: 'Lisboa · Ribeira das Naus', purse: 300 });
  assert.equal(s0.portName, 'Lisboa');
  assert.equal(s0.nextAction, 'walk');
  assert.equal(s0.primaryLabel, 'Walk the town');
  assert.equal(s0.allPrepared, false);
  assert.equal(s0.completed, false);

  const s1 = computeOpeningProgress({
    portName: 'Lisboa',
    purse: 265,
    firstMate: { name: 'Lopo Pescador' },
    heardRumorsCount: 2,
  });
  assert.equal(s1.steps[0].done, true);
  assert.equal(s1.steps[1].done, false);
  assert.equal(s1.nextAction, 'port');
  assert.equal(s1.primaryLabel, 'Harbour Master & Market');
  assert.match(s1.steps[1].detail, /2 trade rumours logged/);

  const s2 = computeOpeningProgress({
    portName: 'Lisboa',
    purse: 265,
    firstMate: { name: 'Lopo Pescador' },
    activeCharters: [{ title: 'Crown Dispatch to Funchal · Madeira' }],
  });
  assert.equal(s2.allPrepared, true);
  assert.equal(s2.nextAction, 'sail');
  assert.equal(s2.primaryLabel, 'Put to sea');
  assert.equal(s2.headline, 'Ready to Clear the Bar');

  const s3 = computeOpeningProgress({
    portName: 'Lisboa',
    purse: 253,
    firstMate: { name: 'Lopo Pescador' },
    activeCharters: [{ title: 'Crown Dispatch to Funchal · Madeira' }],
    moored: false,
    underway: true,
  });
  assert.equal(s3.completed, true);
});

test('formatAshoreLeadCue reflects live wayfinding paces, mate status, and venture readiness', () => {
  const c0 = formatAshoreLeadCue({});
  assert.match(c0, /First Mate leads/);

  const c1 = formatAshoreLeadCue({
    trackedLead: { name: 'Lopo Pescador', role: 'fisher', nav: { paces: 48, compassAbbr: 'NW', distM: 41 } },
  });
  assert.equal(c1, 'Lead: Lopo Pescador (fisher) · 48 paces NW (41 m)');

  const c2 = formatAshoreLeadCue({ firstMate: { name: 'Lopo Pescador' }, heardRumorsCount: 1 });
  assert.match(c2, /Harbour Master & Market \(1 market tip logged\)/);

  const c3 = formatAshoreLeadCue({ firstMate: { name: 'Lopo Pescador' }, cargoTonnes: 4 });
  assert.match(c3, /return aboard \[B\]/);

  const c4 = formatAshoreLeadCue({
    firstMate: { name: 'Nuno Cerieiro' },
    portId: 'funchal',
    portName: 'Funchal · Madeira',
    profitableCargoCount: 2,
  });
  assert.match(c4, /sell your profitable cargo/);

  const c5 = formatAshoreLeadCue({
    firstMate: { name: 'Nuno Cerieiro' },
    portId: 'funchal',
    portName: 'Funchal · Madeira',
  });
  assert.match(c5, /Ask Funchal folk for outward trade rumours/);
});

test('careerPort pays First Mate signing advance and surfaces heard trade rumours in market view', () => {
  const lisbon = { id: 'lisbon', name: 'Lisboa', latitude: 38.707, longitude: -9.136, crown: 'portugal', foundedYear: 1147, baseTier: 3 };
  const funchal = { id: 'funchal', name: 'Funchal · Madeira', latitude: 32.64, longitude: -16.91, crown: 'portugal', foundedYear: 1420, baseTier: 2 };
  const saved = { career: null };
  const store = { read: () => saved, write: (patch) => Object.assign(saved, patch), clear: () => {} };
  const boat = { modelId: 'nina', cargoTonnes: 0, provisionDays: 45, damage: { hullIntegrity: 1, rigIntegrity: 1, crewCasualties: { total: 24, able: 24, wounded: 0, killed: 0 } } };
  const voyage = { dateMs: Date.UTC(1550, 2, 24), provisions: { food: 60, water: 45 }, morale: 0.85 };
  const port = createCareerPort({
    era: NEW_WORLD_ERA,
    store,
    boat,
    getVoyage: () => voyage,
    getCompany: () => null,
    getPort: () => lisbon,
    getPorts: () => [lisbon, funchal],
    capacityOf: () => 28,
    hullMassOf: () => 80000,
  });

  const beforePurse = port.purse;
  assert.equal(port.paySigningAdvance(9999).ok, false, 'refuses advance exceeding purse');
  assert.equal(port.purse, beforePurse);

  const paid = port.paySigningAdvance(35);
  assert.equal(paid.ok, true);
  assert.equal(paid.paid, 35);
  assert.equal(port.purse, beforePurse - 35);

  const rumors = buildMarketRumorIntel({ port: lisbon, ports: [lisbon, funchal], era: NEW_WORLD_ERA, ledger: port.ledger, dateMs: voyage.dateMs });
  assert.ok(rumors.length >= 1);
  port.recordTradeRumors(rumors.slice(0, 1));
  const view = port.view();
  assert.equal(view.tradeRumors.length, 1);
  const hintedGood = view.goods.find((g) => g.id === rumors[0].goodId);
  assert.ok(hintedGood?.rumorHint, 'market view exposes heard rumour hint on matching good');
  assert.match(hintedGood.rumorHint, /^Rumour:/);
});

test('createOpeningArcController publishes --opening-card-clear and invokes onLayoutChange so First Mate pill stays uncovered', () => {
  const props = new Map();
  const classes = new Set();
  let layoutCalls = 0;
  const makeNode = (tag) => ({
    tag,
    hidden: false,
    isConnected: true,
    children: [],
    className: '',
    textContent: '',
    attrs: new Map(),
    classList: {
      toggle: () => {},
    },
    setAttribute(k, v) { this.attrs.set(k, v); },
    append(...kids) { this.children.push(...kids); },
    replaceChildren(...kids) { this.children = [...kids]; },
    remove() { this.isConnected = false; },
    getBoundingClientRect() { return { top: 640, height: 242, left: 14, bottom: 882 }; },
  });
  const doc = {
    documentElement: {
      style: {
        setProperty: (k, v) => props.set(k, v),
        removeProperty: (k) => props.delete(k),
      },
    },
    body: {
      classList: {
        toggle: (cls, force) => { if (force) classes.add(cls); else classes.delete(cls); },
      },
    },
    createElement: (tag) => makeNode(tag),
  };
  const parent = {
    children: [],
    querySelector: () => null,
    append(n) { this.children.push(n); },
  };
  const prevDoc = globalThis.document;
  const prevH = globalThis.innerHeight;
  globalThis.document = doc;
  globalThis.innerHeight = 900;
  try {
    const ctrl = createOpeningArcController(parent, {
      documentRef: doc,
      onLayoutChange: () => { layoutCalls++; },
    });
    ctrl.update({ portName: 'Lisboa', firstMate: { name: 'Vasco Cerieiro' }, activeCharters: [{ title: 'Funchal' }], moored: true });
    assert.equal(classes.has('opening-card-open'), true);
    assert.equal(props.get('--opening-card-clear'), '268px');
    assert.ok(layoutCalls >= 1);

    ctrl.update({ portName: 'Lisboa', firstMate: { name: 'Vasco Cerieiro' }, ashore: true, moored: true });
    assert.equal(classes.has('opening-card-open'), false);
    assert.equal(props.has('--opening-card-clear'), false, 'clears offset when hidden ashore');

    ctrl.dismiss();
    assert.equal(ctrl.dismissed, true);
  } finally {
    globalThis.document = prevDoc;
    globalThis.innerHeight = prevH;
  }
});
