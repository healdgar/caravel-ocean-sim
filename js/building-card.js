// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Asking after a building of a founded town. Every house, shop, inn, church and mill a board stands is one of Castle
// and Commons' model's own (js/old-world-board.js), and the model keeps a card of each: its name, who lives and works
// there, what it is worth, how it stands and what it is built of. This is that card read into facts, and the panel
// that shows it; nothing is invented. Where the model is not alive (the port stands as it was founded) the panel
// says what the board's record holds: the building's name, its kind and who keeps it.

// The lines of a building's card that are a fact about it, by how each begins (the model's inspector rows).
const BUILDING_CARD_KEYS = Object.freeze(['Owner', 'Kept by', 'Lives here', 'Household', 'Members', 'Footprint', 'Height', 'Worth', 'Built', 'Opened',
  'State', 'Castle', 'Next work', 'Fabric fund', 'Fabric', 'Congregation', 'Churchyard', 'Lodging', 'Security', 'Toll', 'Takings', 'Storage',
  'Contents', 'Custody owners', 'Protection', 'Market carriage', 'Mending', 'History']);
// A roof that shelters more than this many is told by its number; its heads are named under it and asked after first.
const BUILDING_CARD_CROWD = 6;
// The model's text puts a space where a link ended ("timber -framed", "Rodrigo Cervejeiro , 31").
const buildingCardTidy = (text) => String(text ?? '').replace(/(\S) -(\w)/g, '$1-$2').replace(/\s+([,;:])/g, '$1').trim();
const formatBuildingFactDisplay = (text) => String(text ?? '').replace(/\b(\d+(?:\.\d+)?)\s+g\b/g, (_, n) => `${Number(n) % 1 === 0 ? Math.round(Number(n)) : n} gold`);

// The model's card of a building (plain text: its title, then a line to a fact) as its name, what it is, its facts
// by name, the households under its roof and whatever else it says.
export function buildingCardFacts(text) {
  const lines = String(text ?? '').split('\n').map(buildingCardTidy).filter(Boolean), facts = {}, households = [], notes = [];
  const [name = '', what = ''] = (lines[0] ?? '').split(' — ');
  for (const line of lines.slice(1)) {
    const key = BUILDING_CARD_KEYS.filter((one) => line.startsWith(one + ' ')).sort((a, b) => b.length - a.length)[0];
    if (!key) { notes.push(line); continue; }
    const value = line.slice(key.length + 1).trim();
    if (key === 'Household' || key === 'Lives here') households.push(value); else facts[key] = facts[key] ? facts[key] + '; ' + value : value;
  }
  return { name: name.trim(), what: what.trim(), facts, households, notes };
}

/**
 * The panel. `building(ref)` answers the model's card of the building `ref` names ({card, links, name}) or null;
 * `ref` is what the record holds of it ({name, kind, place, keeper}), shown while the model is asked and whenever it
 * cannot answer. `person(id)` is asked when someone the card names is asked after.
 */
export function createBuildingCard({ building, person = null, documentRef = document, extra = null }) {
  const el = documentRef.createElement('aside');
  el.id = 'building-card'; el.className = 'folk-card'; el.hidden = true; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Building');
  documentRef.body.append(el);
  const make = (tag, className, text) => { const node = documentRef.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  let asked = 0;
  const hide = () => { el.hidden = true; asked++; };
  async function show(ref) {
    const mine = ++asked;
    el.replaceChildren();
    const close = make('button', 'folk-close', '×'); close.type = 'button'; close.setAttribute('aria-label', 'Close'); close.addEventListener('click', hide);
    const placeLabel = typeof ref.place === 'string' ? ref.place : '';
    const title = make('h2', '', ref.name || ref.kind || 'A building'), what = make('p', 'folk-what', [ref.name ? ref.kind : '', placeLabel].filter(Boolean).join(' · '));
    const said = make('p', 'folk-said', ref.keeper ? `Kept by ${ref.keeper}.` : '…');
    el.append(close, title, what, said);
    el.hidden = false;
    const more = (parsed = null, raw = null) => { try { extra?.(ref, el, parsed, raw); } catch (fault) { console.error(fault); } };
    let answer = null;
    try { answer = await building(ref); } catch { answer = null; }
    if (mine !== asked) return;
    if (!answer?.card) { said.textContent = ref.keeper ? `Kept by ${ref.keeper}.` : 'No one here can say more of it just now.'; more(null, answer); return; }
    const card = buildingCardFacts(answer.card);
    title.textContent = answer.name || card.name || title.textContent;
    what.textContent = card.what || what.textContent;
    said.remove();
    const facts = make('dl', 'folk-facts');
    for (const [key, value] of Object.entries(card.facts)) {
      const many = key === 'Members' ? value.split('; ').length : 0;
      facts.append(make('dt', '', key), make('dd', '', many > BUILDING_CARD_CROWD ? `${many} people` : formatBuildingFactDisplay(value)));
    }
    if (facts.childElementCount) el.append(facts);
    if (card.households.length) el.append(make('p', 'folk-house', (card.households.length > 1 ? 'Under its roof: ' : 'Lives here: ') + card.households.join('; ') + '.'));
    // The model's way back to its place ("← Lisboa") is the inspector's, not this card's.
    for (const note of card.notes.filter((line) => !line.startsWith('←')).slice(0, 6)) el.append(make('p', 'folk-house', note));
    // Anyone the card names can be asked after, the heads of its households first.
    const heads = new Set(card.households.map((line) => line.split(',')[0].trim()));
    const named = (answer.links ?? []).filter((link) => /^p\d+$/.test(link.code))
      .sort((a, b) => heads.has(buildingCardTidy(b.name)) - heads.has(buildingCardTidy(a.name))), seen = new Set();
    if (person && named.length) {
      const row = make('p', 'folk-kin', 'Ask after ');
      for (const link of named.slice(0, 10)) {
        if (seen.has(link.code)) continue; seen.add(link.code);
        const button = make('button', '', buildingCardTidy(link.name)); button.type = 'button';
        button.addEventListener('click', () => { hide(); person(Number(link.code.slice(1))); });
        row.append(button);
      }
      el.append(row);
    }
    more(card, answer);
  }
  documentRef.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !el.hidden) hide(); });
  return { element: el, show, hide, get open() { return !el.hidden; } };
}
