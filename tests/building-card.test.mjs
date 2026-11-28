// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// A building's card as the model gives it, read into its name, what it is, its facts and who lives under its roof.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildingCardFacts } from '../js/building-card.js';

test('a building\'s card reads into its name, what it is, its facts and its households', () => {
  const card = buildingCardFacts([
    'Taberna da Rosa de Ouro — timber -framed tavern · Lisboa · market district',
    'Household Rodrigo Cervejeiro , 31, brewer',
    'Household Sebastião Cervejeiro , 37, brewer',
    'Worth 23.8 g a year in rent, on a lot of 260 m²',
    'Opened AD 1550, in what was a burgher house',
    'State sound',
    'Why here: 21 households within a short walk · no rival near.',
  ].join('\n'));
  assert.equal(card.name, 'Taberna da Rosa de Ouro');
  assert.equal(card.what, 'timber-framed tavern · Lisboa · market district');
  assert.deepEqual(card.households, ['Rodrigo Cervejeiro, 31, brewer', 'Sebastião Cervejeiro, 37, brewer']);
  assert.deepEqual(card.facts, { Worth: '23.8 g a year in rent, on a lot of 260 m²', Opened: 'AD 1550, in what was a burgher house', State: 'sound' });
  assert.deepEqual(card.notes, ['Why here: 21 households within a short walk · no rival near.']);
  // The longer of two headings that begin alike is the one a line is under.
  const church = buildingCardFacts('Sé de São Miguel — stone -built temple · Lisboa\nFabric fund 4 crowns\nFabric stone, in the new pointed style');
  assert.deepEqual(church.facts, { 'Fabric fund': '4 crowns', Fabric: 'stone, in the new pointed style' });
  assert.deepEqual(buildingCardFacts('hovel-built house — Lisboa · residential district\nLives here Soeiro Gândara , 27, tailor').households, ['Soeiro Gândara, 27, tailor']);
});
