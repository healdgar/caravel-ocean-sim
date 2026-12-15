import test from 'node:test';
import assert from 'node:assert/strict';
import { computeArrivalDebrief, createArrivalDebriefController } from '../js/voyage-arrival.js';
import { createCareerPort } from '../js/career-port.js';
import { NEW_WORLD_ERA } from '../js/career-era.js';

const LISBON = { id: 'lisbon', name: 'Lisboa', latitude: 38.707, longitude: -9.136, crown: 'portugal', foundedYear: 1147, baseTier: 4 };
const FUNCHAL = { id: 'funchal', name: 'Funchal · Madeira', latitude: 32.647, longitude: -16.908, crown: 'portugal', foundedYear: 1424, baseTier: 2 };

test('careerPort tracks weighted cargoCost across ports and computes profit preview & Arrival Debrief hooks', () => {
  let activePort = LISBON;
  const saved = { career: null };
  const store = { read: () => saved, write: (patch) => Object.assign(saved, patch), clear: () => {} };
  const boat = { modelId: 'nina', cargoTonnes: 0, provisionDays: 45, damage: { hullIntegrity: 1, rigIntegrity: 1, crewCasualties: { total: 22, able: 22, wounded: 0, killed: 0 } } };
  const voyage = { dateMs: Date.UTC(1550, 2, 24), provisions: { food: 60, water: 45 }, morale: 0.85 };
  const port = createCareerPort({
    era: NEW_WORLD_ERA,
    store,
    boat,
    getVoyage: () => voyage,
    getCompany: () => null,
    getPort: () => activePort,
    getPorts: () => [LISBON, FUNCHAL],
    capacityOf: () => 28,
    hullMassOf: () => 80000,
  });

  // Buy 5 t of salt fish in Lisbon
  const lisbonView = port.view();
  const buyGoodChoice = lisbonView.goods.find((g) => g.offered && g.buy <= 45) ?? lisbonView.goods.find((g) => g.offered);
  assert.ok(buyGoodChoice, 'Lisbon offers affordable cargo');
  const buyRes = port.buy(buyGoodChoice.id, 5);
  assert.equal(buyRes.tonnes, 5);
  assert.ok(port.ledger.cargoCost[buyGoodChoice.id] > 0, 'records weighted purchase cost basis');

  // Sail 4 days to Funchal, arrive with auto-delivered Crown Dispatch
  voyage.dateMs += 4 * 86400000;
  activePort = FUNCHAL;
  port.ledger.standing.portugal = 8; // 2 away from Royal Letter of Marque (+10)
  const funchalView = port.view();
  const heldRow = funchalView.goods.find((g) => g.id === buyGoodChoice.id);
  assert.equal(heldRow.held, 5);
  assert.equal(heldRow.avgCost, port.ledger.cargoCost[buyGoodChoice.id]);
  assert.equal(heldRow.unitProfit, heldRow.sell - heldRow.avgCost);
  assert.equal(heldRow.totalProfit, heldRow.unitProfit * 5);

  const debrief = computeArrivalDebrief({
    view: funchalView,
    arrivalMeta: { daysAtSea: 4, leaguesLogged: 153, reckoningRank: 'Piloto' },
    deliveredCharters: [{ title: 'Crown Dispatch to Funchal · Madeira', kind: 'dispatch', payout: 262 }],
  });
  assert.equal(debrief.portName, 'Funchal');
  assert.match(debrief.passageLine, /4 days at sea.*153 leagues.*Piloto/);
  assert.equal(debrief.deliveredLines.length, 1);
  assert.match(debrief.deliveredLines[0], /\+262 pesos.*\+8 Portuguese Standing/);
  assert.ok(debrief.cargoLine, 'surfaces hold cargo waiting at Market');
  assert.ok(debrief.hooks.some((h) => h.kind === 'marque' && /just \+2 more/.test(h.text)), 'surfaces Marque proximity hook');
  assert.ok(debrief.hooks.some((h) => h.kind === 'charter'), 'surfaces next voyage charter hook');

  // Selling all clears cargoCost cleanly
  port.sell(buyGoodChoice.id, 5);
  assert.equal(port.ledger.cargoCost[buyGoodChoice.id], undefined);
});

test('createArrivalDebriefController sets --arrival-card-clear and calls onLayoutChange so First Mate pill stays clear', () => {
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
    setAttribute(k, v) { this.attrs.set(k, v); },
    append(...kids) { this.children.push(...kids); },
    remove() { this.isConnected = false; },
    getBoundingClientRect() { return { top: 610, height: 272, left: 14, bottom: 882 }; },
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
    const ctrl = createArrivalDebriefController(parent, {
      documentRef: doc,
      onLayoutChange: () => { layoutCalls++; },
    });
    ctrl.show({
      kicker: 'LANDFALL LEDGER · FUNCHAL',
      headline: 'Voyage Complete at Funchal',
      passageLine: '4 days at sea · 153 leagues logged',
      purseText: 'Chest: 407 pesos',
      deliveredLines: ['✓ Crown Dispatch to Funchal: +262 pesos'],
      cargoLine: null,
      hooks: [{ kind: 'marque', text: 'Portugal Standing +8 — just +2 more for a Letter of Marque!' }],
      primaryLabel: 'Sell Hold & Harbour Master',
      walkLabel: 'Walk Funchal',
    });
    assert.equal(classes.has('arrival-card-open'), true);
    assert.equal(props.get('--arrival-card-clear'), '298px');
    assert.ok(layoutCalls >= 1);
    const renderedCard = parent.children.at(-1);
    assert.equal(renderedCard.children.includes(null), false, 'empty cargoLine must not append literal null text node');

    ctrl.dismiss();
    assert.equal(classes.has('arrival-card-open'), false);
    assert.equal(props.has('--arrival-card-clear'), false);
  } finally {
    globalThis.document = prevDoc;
    globalThis.innerHeight = prevH;
  }
});
