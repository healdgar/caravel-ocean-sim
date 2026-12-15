import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeCardProse,
  describeMateQualities,
  evaluateMateCandidate,
  resolveWalkableMateLeads,
  computeLeadNav,
  refreshLeadsForPlayer,
  formatLeadDirection,
  buildMarketRumorIntel,
  citizenQuickTopics,
  answerCitizenQuestion,
} from '../js/ashore-discourse.js';
import { NEW_WORLD_ERA } from '../js/career-era.js';

const MARTIM_SOUL = { id: 401, name: 'Martim Pontes', age: 37, sex: 'm', role: 'brewer' };
const MARTIM_CARD = {
  facts: {
    Home: 'hovel-built burgher house in the residential quarter',
    Wife: 'Luísa Ribeiro',
    Children: 'Branca Pontes, Gonçalo Pontes, Úrsula Pontes',
    Living: 'brewer: about 24 crowns a year here',
  },
  household: [
    { name: 'Martim Pontes', age: 37 },
    { name: 'Luísa Ribeiro', age: 36 },
    { name: 'Branca Pontes', age: 1 },
    { name: 'Úrsula Pontes', age: 16 },
  ],
  skills: [{ skill: 'craft', ability: 'skilled' }],
  nature: 'frail, tall, warm, fair of face, dark-haired',
  learning: 'skilled craft',
};

const LOPO_SOUL = { id: 512, name: 'Lopo Pescador', age: 29, sex: 'm', role: 'fisher' };
const LOPO_CARD = {
  facts: {
    Home: 'timber -framed burgher house in the artisan quarter',
    Wife: 'Inês Costa',
    Living: 'fisher: about 6 crowns a year here',
  },
  household: [
    { name: 'Lopo Pescador', age: 29 },
    { name: 'Inês Costa', age: 27 },
  ],
  skills: [
    { skill: 'craft', ability: 'master' },
    { skill: 'letters', ability: 'able' },
    { skill: 'arms', ability: 'able' },
  ],
  nature: 'warm, brown-haired',
  learning: 'able letters, able arms, master craft',
};

const LISBON = { id: 'lisbon', name: 'Lisboa', latitude: 38.707, longitude: -9.136, crown: 'portugal', foundedYear: 1147, baseTier: 3 };
const FUNCHAL = { id: 'funchal', name: 'Funchal · Madeira', latitude: 32.64, longitude: -16.91, crown: 'portugal', foundedYear: 1420, baseTier: 2 };
const CADIZ = { id: 'cadiz', name: 'Cádiz', latitude: 36.53, longitude: -6.30, crown: 'spain', foundedYear: 1262, baseTier: 3 };

test('sanitizeCardProse cleans hyphen spacing and stray punctuation spaces', () => {
  assert.equal(
    sanitizeCardProse('timber -framed burgher house , in the artisan quarter'),
    'timber-framed burgher house, in the artisan quarter',
  );
});

test('settled frail family brewer declines First Mate berth instead of abandoning wife and baby for free', () => {
  const ev = evaluateMateCandidate(MARTIM_SOUL, MARTIM_CARD, { era: NEW_WORLD_ERA, portName: 'Lisboa' });
  assert.equal(ev.status, 'declines');
  assert.equal(ev.willing, false);
  assert.equal(ev.advanceCost, 0);
  assert.match(ev.declineLine, /Luísa/);
  assert.match(ev.declineLine, /Branca/);
  assert.doesNotMatch(ev.declineLine, /%|drift/i);
});

test('seasoned fisher is willing to sign on with realistic signing advance and plain nautical prose', () => {
  const ev = evaluateMateCandidate(LOPO_SOUL, LOPO_CARD, { era: NEW_WORLD_ERA, portName: 'Lisboa' });
  assert.equal(ev.status, 'willing');
  assert.equal(ev.willing, true);
  assert.equal(ev.tier, 'seasoned');
  assert.ok(ev.advanceCost >= 25 && ev.advanceCost <= 75, `expected realistic advance, got ${ev.advanceCost}`);
  assert.match(ev.termsLine, new RegExp(`${ev.advanceCost}\\s+pesos`));
  assert.match(ev.termsLine, /Inês/);
  assert.doesNotMatch(ev.vettingLine + ev.termsLine + ev.summary, /%|drift|\+\d/i);
});

test('resolveWalkableMateLeads prioritizes physically present waterfront mariners with live bearing and paces', () => {
  const leads = resolveWalkableMateLeads({
    streetEntries: [
      { soul: LOPO_SOUL, position: { x: 40, z: -30 }, doing: 'about the waterside' },
      { soul: MARTIM_SOUL, position: { x: 10, z: -5 }, doing: 'tending a spice stall' },
    ],
    shortlist: [
      { id: 999, name: 'Vasco Cordoeiro', age: 34, role: 'roper', home: 'timber -framed house', learning: 'master craft' },
    ],
    playerPos: { x: 0, z: 0 },
  });
  assert.ok(leads.length >= 2);
  assert.equal(leads[0].id, LOPO_SOUL.id, 'on-street fisher beats indoors shortlist');
  assert.equal(leads[0].onStreet, true);
  assert.ok(leads[0].nav.paces > 40 && leads[0].nav.paces < 80);
  assert.match(formatLeadDirection(leads[0]), /paces/);
  const offStreet = leads.find((l) => l.id === 999);
  assert.equal(offStreet.home, 'timber-framed house');
});

test('buildMarketRumorIntel finds real profitable overseas spread from Lisbon', () => {
  const dateMs = Date.UTC(1550, 2, 24);
  const rumors = buildMarketRumorIntel({
    port: LISBON,
    ports: [LISBON, FUNCHAL, CADIZ],
    era: NEW_WORLD_ERA,
    dateMs,
  });
  assert.ok(rumors.length >= 1, 'should find at least one profitable regional trade rumour');
  for (const r of rumors) {
    assert.ok(r.spread >= 6 && r.destSell > r.localBuy);
    assert.match(r.hintTag, /^Rumour:/);
    assert.match(r.spokenLine, /leagues out/);
  }
});

test('answerCitizenQuestion responds offline to named lead lookup, vetting, trade rumours, and news without stat dumps', () => {
  const leads = resolveWalkableMateLeads({
    streetEntries: [{ soul: LOPO_SOUL, position: { x: -35, z: -35 }, doing: 'about the waterside' }],
    playerPos: { x: 0, z: 0 },
  });
  const rumors = buildMarketRumorIntel({
    port: LISBON,
    ports: [LISBON, FUNCHAL, CADIZ],
    era: NEW_WORLD_ERA,
    dateMs: Date.UTC(1550, 2, 24),
  });

  const loc = answerCitizenQuestion({
    question: 'Where can I find Lopo Pescador?',
    soul: MARTIM_SOUL,
    card: MARTIM_CARD,
    portName: 'Lisboa',
    leads,
    playerPos: { x: 0, z: 0 },
    era: NEW_WORLD_ERA,
  });
  assert.equal(loc.intent, 'locate-lead');
  assert.match(loc.text, /Lopo Pescador/);
  assert.match(loc.text, /paces/);
  assert.equal(loc.discoveredLeads[0].id, LOPO_SOUL.id);

  const vet = answerCitizenQuestion({
    question: 'Will you sign on as my First Mate?',
    soul: MARTIM_SOUL,
    card: MARTIM_CARD,
    portName: 'Lisboa',
    leads,
    era: NEW_WORLD_ERA,
  });
  assert.equal(vet.intent, 'vet-decline');
  assert.match(vet.text, /Luísa/);
  assert.match(vet.text, /Lopo Pescador/);

  const trade = answerCitizenQuestion({
    question: 'What sells well in Funchal?',
    soul: MARTIM_SOUL,
    card: MARTIM_CARD,
    portName: 'Lisboa',
    marketRumors: rumors,
    era: NEW_WORLD_ERA,
  });
  assert.equal(trade.intent, 'trade');
  assert.ok(trade.discoveredRumors.length >= 1);

  const qTopics = citizenQuickTopics({ soul: LOPO_SOUL, mateEval: evaluateMateCandidate(LOPO_SOUL, LOPO_CARD, { era: NEW_WORLD_ERA }), firstMate: null });
  assert.ok(qTopics.some((t) => t.id === 'vet-mate'));
  assert.ok(qTopics.some((t) => t.id === 'trade-rumor'));

  const qual = describeMateQualities(LOPO_SOUL, LOPO_CARD);
  assert.doesNotMatch(qual.summary, /%|drift/i);
});

test('spoken lead referrals and computeLeadNav stay 1:1 synced to live walker and player positions', () => {
  const NEAR_MARINER = { id: 601, name: 'Vasco Cerieiro', age: 31, sex: 'm', role: 'boatman' };
  const FAR_MARINER = { id: 602, name: 'Diogo Barqueiro', age: 33, sex: 'm', role: 'mariner' };
  const streetNow = [
    { soul: NEAR_MARINER, position: { x: 25, z: -18 }, doing: 'along the quay' },
    { soul: FAR_MARINER, position: { x: -240, z: 165 }, doing: 'in the upper quarter' },
  ];
  // Simulate stale leads cached from an earlier pier position (0, 0).
  const staleLeads = resolveWalkableMateLeads({
    streetEntries: [
      { soul: NEAR_MARINER, position: { x: 200, z: 200 }, doing: 'earlier' },
      { soul: FAR_MARINER, position: { x: 200, z: 200 }, doing: 'earlier' },
    ],
    playerPos: { x: 0, z: 0 },
  });

  // Player walked to (5, 2): spoken reply MUST recompute live paces from streetNow & playerPos!
  const playerPos = { x: 5, z: 2 };
  const refreshed = refreshLeadsForPlayer(staleLeads, streetNow, playerPos);
  assert.notEqual(refreshed[0].nav.paces, refreshed[1].nav.paces, 'distinct citizens never share aliased paces');

  const sortedLive = resolveWalkableMateLeads({ streetEntries: streetNow, playerPos });
  assert.equal(sortedLive[0].id, NEAR_MARINER.id, 'nearby waterfront mariner beats 290 m distant mariner');

  const reply = answerCitizenQuestion({
    topicId: 'mate-leads',
    soul: MARTIM_SOUL,
    card: MARTIM_CARD,
    portName: 'Lisboa',
    leads: staleLeads,
    streetEntries: streetNow,
    playerPos,
    era: NEW_WORLD_ERA,
  });
  const hudNav0 = computeLeadNav(playerPos, streetNow[0].position);
  const hudNav1 = computeLeadNav(playerPos, streetNow[1].position);
  assert.equal(reply.discoveredLeads[0].id, NEAR_MARINER.id);
  assert.equal(reply.discoveredLeads[0].nav.paces, hudNav0.paces, 'spoken primary lead paces match #ashore-hud exactly');
  assert.equal(reply.discoveredLeads[0].nav.compassAbbr, hudNav0.compassAbbr);
  assert.match(reply.text, new RegExp(`about ${hudNav0.paces} paces ${hudNav0.compassWord}`));
  assert.match(reply.text, new RegExp(`about ${hudNav1.paces} paces ${hudNav1.compassWord}`));
});
