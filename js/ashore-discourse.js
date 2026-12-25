// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Diegetic ashore discourse, First Mate vetting & signing terms, street-word lead wayfinding,
// and overseas market rumour intelligence. Pure, deterministic, zero DOM/GPU/network dependencies:
// works offline and on static builds in every living port using real Castle & Commons records.
import { firstMateBonuses } from './first-mate.js';
import { captainHonorifics } from './captain-profile.js';
import { goodsInSeason, marketQuote } from './career-trade.js';
import { charterDistanceNm } from './career-charters.js';
import { compassPointName, compassPointWords } from './voyage/compass.js';
import { NM_PER_LEAGUE } from './voyage/passage.js';

const AD_SEA_CALLINGS = new Set([
  'boatman', 'fisher', 'fisherman', 'sailor', 'mariner', 'pilot', 'navigator',
  'roper', 'carpenter', 'shipwright', 'caulker', 'cooper', 'sailmaker',
  'chandler', 'salter', 'gunner', 'waterman', 'ferryman', 'wharfinger',
]);

const AD_VENTURE_CALLINGS = new Set([
  'merchant', 'clerk', 'scribe', 'watch', 'guard', 'soldier', 'smith', 'carter',
  'porter', 'apothecary', 'barber', 'herbalist', 'tanner', 'drover', 'pedlar',
  'labourer', 'servant', 'apprentice', 'hawker', 'messenger', 'courier',
]);

const AD_FRAIL_RE = /\b(frail|sickly|infirm|lame|feeble|aged|blind|bedridden)\b/i;

const adClamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const adFirstName = (name) => String(name ?? '').trim().split(/\s+/)[0] || 'friend';
const adLower = (s) => String(s ?? '').trim().toLowerCase();
const adList = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const adArticle = (word) => `${/^[aeiou]/i.test(String(word ?? '')) ? 'an' : 'a'} ${word}`;

function adHash(text) {
  let h = 2166136261;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/**
 * Cleans up minor spacing/punctuation artifacts from generated Town Model prose
 * (e.g. "timber -framed" -> "timber-framed", stray spaces before commas).
 */
export function sanitizeCardProse(text) {
  return String(text ?? '')
    .replace(/\s+-\s*/g, '-')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\bhovel-built\s+(burgher|merchant|guild|stone|brick|noble)\b/gi, 'timber-framed $1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function adParseAnnualCrowns(livingText) {
  const m = /about\s+([\d,.]+)\s+crowns?\s+a\s+year/i.exec(String(livingText ?? ''));
  if (!m) return NaN;
  const n = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(n) ? n : NaN;
}

function adParseYoungChildren(card) {
  if (!card) return { count: 0, names: [] };
  const hh = Array.isArray(card.household) ? card.household : [];
  const childField = String(card.facts?.Children ?? '');
  const childFirstNames = new Set(
    childField.split(/\s*,\s*/).map((s) => adFirstName(s).toLowerCase()).filter(Boolean),
  );
  const young = [];
  for (const member of hh) {
    if (!member || !Number.isFinite(member.age)) continue;
    if (member.age <= 6 && (!childFirstNames.size || childFirstNames.has(adFirstName(member.name).toLowerCase()))) {
      young.push(adFirstName(member.name));
    }
  }
  return { count: young.length, names: young };
}

/**
 * Translates a candidate's real Town Model skills & calling into plain 16th-century
 * nautical prose — NEVER raw percentage/spreadsheet stat dumps.
 */
export function describeMateQualities(soul, card = null) {
  const bonuses = firstMateBonuses({
    name: soul?.name ?? 'Mariner',
    role: soul?.role ?? '',
    skills: card?.skills ?? soul?.skills ?? [],
    about: { learning: card?.learning ?? soul?.about?.learning ?? soul?.learning ?? '' },
  });
  const phrases = [];
  if (bonuses.drFactor <= 0.84) phrases.push('sure with chart, compass, and astrolabe');
  else if (bonuses.drFactor < 0.94) phrases.push('keeps a clean log and reckoning');

  if (bonuses.seamanshipBonus >= 0.11) phrases.push('seasoned in hull, tackle, and tide');
  else if (bonuses.seamanshipBonus >= 0.06) phrases.push('handy with sheets and deck work');

  if (bonuses.tradeBonus >= 0.03) phrases.push('sharp at harbour weights and bargains');
  else if (bonuses.tradeBonus >= 0.012) phrases.push('knows the merchants and factors');

  if (bonuses.combatBonus >= 0.06) phrases.push('steady under iron and fire');
  else if (bonuses.combatBonus >= 0.03) phrases.push('knows blade and watch-duty');

  if (bonuses.medicineFactor <= 0.85) phrases.push('mindful of stores, herbs, and sick hands');

  if (!phrases.length) phrases.push('willing to stand a watch and learn the ropes');
  return {
    phrases,
    summary: phrases.slice(0, 2).join('; '),
    bonuses,
  };
}

/**
 * Authentically vets a Town Model citizen as a potential First Mate.
 * Settled landlubbers with young families or prosperous trades decline in-character and refer
 * the captain toward waterfront mariners; sea-ready or willing hands state a real Signing Advance
 * paid from the captain's chest to leave with their household.
 */
export function evaluateMateCandidate(soul, card = null, { era = null, firstMate = null, portName = 'the harbour', captain = null } = {}) {
  const currency = era?.currency ?? { singular: 'peso', plural: 'pesos' };
  const moneyWord = (n) => `${Math.round(n)} ${Math.round(n) === 1 ? currency.singular : currency.plural}`;
  const capAddress = captain ? captainHonorifics(captain).title : 'captain';
  const name = String(soul?.name ?? 'Townsperson');
  const role = adLower(soul?.role);
  const age = Number.isFinite(soul?.age) ? Math.floor(soul.age) : 28;
  const facts = card?.facts ?? {};
  const nature = sanitizeCardProse(card?.nature ?? soul?.nature ?? '');
  const living = sanitizeCardProse(facts.Living ?? '');
  const annualCrowns = adParseAnnualCrowns(living);
  const spouse = sanitizeCardProse(facts.Wife || facts.Husband || '');
  const hasSpouse = Boolean(spouse);
  const childrenText = sanitizeCardProse(facts.Children ?? '');
  const hasChildren = Boolean(childrenText);
  const youngKids = adParseYoungChildren(card);
  const isSeaCalling = AD_SEA_CALLINGS.has(role);
  const isVentureCalling = !role || AD_VENTURE_CALLINGS.has(role);
  const isFrail = AD_FRAIL_RE.test(nature);
  const qualities = describeMateQualities(soul, card);

  if (firstMate && Number.isFinite(soul?.id) && firstMate.id === soul.id) {
    return {
      status: 'already-mate',
      willing: false,
      tier: 'signed',
      advanceCost: 0,
      isSeaCalling,
      qualities: qualities.phrases,
      summary: qualities.summary,
      declineReason: null,
      declineLine: '',
      vettingLine: `I have already signed your articles, ${capAddress} — ${qualities.summary}.`,
      termsLine: 'My sea chest is aboard; give the word whenever you are ready to weigh.',
    };
  }

  if (age < 16) {
    return {
      status: 'declines',
      willing: false,
      tier: 'youth',
      advanceCost: 0,
      isSeaCalling,
      qualities: qualities.phrases,
      summary: 'too young for a mate’s berth',
      declineReason: 'Too young for a First Mate’s berth',
      declineLine: `I am only ${age}, ${capAddress} — still under my family’s roof. Ask the boatmen and fishers along the waterfront for a seasoned mate.`,
      vettingLine: `I watch the caravels from the quay, ${capAddress}, though I am too young to stand a watch as mate.`,
      termsLine: '',
    };
  }

  if (age >= 56 || (age >= 50 && !isSeaCalling)) {
    return {
      status: 'declines',
      willing: false,
      tier: 'elder',
      advanceCost: 0,
      isSeaCalling,
      qualities: qualities.phrases,
      summary: 'settled ashore',
      declineReason: 'Past sea-going years',
      declineLine: `At ${age}, my ocean crossings are behind me, ${capAddress}. Look for a younger waterman or roper down by the quay.`,
      vettingLine: `I have seen enough winters ashore in ${portName} to know the sea belongs to younger knees.`,
      termsLine: '',
    };
  }

  if (isFrail && !isSeaCalling) {
    const familyHook = spouse
      ? `Leave ${adFirstName(spouse)}${youngKids.names.length ? ` and little ${youngKids.names[0]}` : ''}`
      : 'Go out past the bar with my frame';
    return {
      status: 'declines',
      willing: false,
      tier: 'unfit',
      advanceCost: 0,
      isSeaCalling,
      qualities: qualities.phrases,
      summary: 'settled ashore',
      declineReason: 'Settled trade & frail health',
      declineLine: `${familyHook}, when I am neither stout of health nor bred to the sea? No, ${capAddress} — ask along the waterfront for a boatman, fisher, or carpenter.`,
      vettingLine: `I keep my trade ashore here in ${portName}; a blue-water watch would break me before we cleared the headland.`,
      termsLine: '',
    };
  }

  // Settled non-mariner householders with a good living or an infant at home decline realistically.
  const settledFamilyShop = !isSeaCalling && (
    (hasSpouse && youngKids.count > 0 && (!Number.isFinite(annualCrowns) || annualCrowns >= 8))
    || (Number.isFinite(annualCrowns) && annualCrowns >= 15 && (hasSpouse || hasChildren))
    || (Number.isFinite(annualCrowns) && annualCrowns >= 26)
    || (!isVentureCalling && (hasSpouse || (Number.isFinite(annualCrowns) && annualCrowns >= 10)))
  );
  if (settledFamilyShop) {
    const kinBit = spouse
      ? (youngKids.names.length ? `${adFirstName(spouse)} and little ${youngKids.names[0]}` : adFirstName(spouse))
      : (youngKids.names.length ? `little ${youngKids.names[0]}` : 'my household');
    const livingBit = Number.isFinite(annualCrowns) ? ` and a ${role || 'town'}’s living of ${Math.round(annualCrowns)} crowns a year` : '';
    return {
      status: 'declines',
      willing: false,
      tier: 'settled',
      advanceCost: 0,
      isSeaCalling,
      qualities: qualities.phrases,
      summary: 'settled in town trade',
      declineReason: 'Will not leave settled household & trade',
      declineLine: `Leave ${kinBit}${livingBit}? I am a ${role || 'townsman'}, ${capAddress}, not a deep-water mate. Try the waterfront — the fishers, boatmen, and ropers know who is looking for a berth.`,
      vettingLine: `My living stands here in ${portName}${livingBit}; I have no business commanding a watch at sea.`,
      termsLine: '',
    };
  }

  // Willing candidate! Compute authentic Signing Advance (paid to leave with kin / outfit sea chest).
  const b = qualities.bonuses;
  const skillStrength = Math.round(
    (1 - b.drFactor) * 55
    + b.seamanshipBonus * 90
    + b.tradeBonus * 120
    + b.combatBonus * 70
    + (1 - b.medicineFactor) * 40,
  );
  const familyNeed = (hasSpouse ? 10 : 0) + (hasChildren ? 5 : 0);
  const callingBase = isSeaCalling ? 25 : 18;
  const rawAdvance = callingBase + Math.round(skillStrength * 0.65) + familyNeed;
  const advanceCost = Math.round(adClamp(rawAdvance, 20, 75) / 5) * 5;
  const tier = isSeaCalling || skillStrength >= 24 ? 'seasoned' : (skillStrength >= 12 ? 'able' : 'green');

  const roleDesc = role ? adArticle(role) : 'a free hand';
  const kinReason = spouse
    ? `to leave with ${adFirstName(spouse)} while we are out`
    : hasChildren
      ? 'to keep my household while I am at sea'
      : 'for a sea chest, oilskin, and settling my debts ashore';

  const vettingLine = isSeaCalling
    ? `I have worked as ${roleDesc} here in ${portName} — ${qualities.summary}. Put me on your quarterdeck and I will keep your watch honest.`
    : `I have made my way as ${roleDesc}, ${capAddress}, not a master mariner, yet I am ${qualities.summary}. Give me a berth and I will earn my keep.`;

  const termsLine = `Sign me on for ${moneyWord(advanceCost)} advance ${kinReason}, and I will fetch my gear and follow you aboard at once.`;

  return {
    status: 'willing',
    willing: true,
    tier,
    advanceCost,
    isSeaCalling,
    qualities: qualities.phrases,
    summary: qualities.summary,
    declineReason: null,
    declineLine: '',
    vettingLine,
    termsLine,
  };
}

function adBearingAndPaces(fromPos, toPos) {
  if (!fromPos || !toPos || !Number.isFinite(fromPos.x) || !Number.isFinite(fromPos.z) || !Number.isFinite(toPos.x) || !Number.isFinite(toPos.z)) {
    return null;
  }
  const dx = toPos.x - fromPos.x;
  const dz = toPos.z - fromPos.z;
  const distM = Math.hypot(dx, dz);
  // World +X is east, -Z is north (standard Waterworld right-handed coordinates).
  const bearingDeg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
  const paces = Math.max(1, Math.round(distM / 0.85));
  return {
    distM: Math.round(distM),
    paces,
    bearingDeg: Math.round(bearingDeg),
    compassAbbr: compassPointName(bearingDeg),
    compassWord: compassPointWords(bearingDeg),
  };
}

/**
 * Single shared bearing/pace computation for both spoken referrals and #ashore-hud.
 */
export function computeLeadNav(fromPos, toPos) {
  return adBearingAndPaces(fromPos, toPos);
}

/**
 * Refreshes an existing lead list against live street walker positions and the captain's
 * live `(x, z)` so spoken directions and #ashore-hud always report identical bearing & paces.
 */
export function refreshLeadsForPlayer(leads = [], streetEntries = [], playerPos = null) {
  const byId = new Map();
  for (const entry of Array.isArray(streetEntries) ? streetEntries : []) {
    const id = entry?.soul?.id;
    const p = entry?.position;
    if (!Number.isFinite(id) || !p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
    byId.set(id, {
      position: { x: p.x, z: p.z },
      doing: entry.doing ? sanitizeCardProse(entry.doing) : '',
    });
  }
  return (Array.isArray(leads) ? leads : []).map((lead) => {
    if (!lead || !Number.isFinite(lead.id)) return lead;
    const live = byId.get(lead.id);
    if (live) {
      const nav = adBearingAndPaces(playerPos, live.position);
      return {
        ...lead,
        onStreet: true,
        position: live.position,
        doing: live.doing || lead.doing,
        nav,
      };
    }
    const pos = lead.position && Number.isFinite(lead.position.x) && Number.isFinite(lead.position.z)
      ? { x: lead.position.x, z: lead.position.z }
      : null;
    return {
      ...lead,
      position: pos,
      nav: pos ? adBearingAndPaces(playerPos, pos) : null,
    };
  });
}

/**
 * Resolves real, findable First Mate leads for the current port.
 * Strongly prioritizes qualified sea-calling / willing citizens who are PHYSICALLY present on
 * the town's streets right now so following a rumour leads directly to a real 3D person!
 */
export function resolveWalkableMateLeads({
  streetEntries = [],
  shortlist = [],
  playerPos = null,
  excludeIds = null,
  maxLeads = 5,
} = {}) {
  const excluded = excludeIds instanceof Set ? excludeIds : new Set(excludeIds ?? []);
  const byId = new Map();

  for (const entry of streetEntries) {
    const soul = entry?.soul;
    if (!soul || !Number.isFinite(soul.id) || excluded.has(soul.id)) continue;
    const age = Number.isFinite(soul.age) ? soul.age : 28;
    if (age < 16 || age > 54) continue;
    const role = adLower(soul.role);
    const isSea = AD_SEA_CALLINGS.has(role);
    const isVenture = AD_VENTURE_CALLINGS.has(role) || !role;
    if (!isSea && !isVenture) continue;
    const pos = entry.position && Number.isFinite(entry.position.x) && Number.isFinite(entry.position.z)
      ? { x: entry.position.x, z: entry.position.z }
      : null;
    const nav = pos ? adBearingAndPaces(playerPos, pos) : null;
    const qual = describeMateQualities(soul);
    const distScore = nav ? Math.round(Math.max(0, 48 - Math.min(48, nav.distM * 0.28))) : 0;
    const score = (isSea ? 60 : 22) + (pos ? 35 : 0) + distScore + Math.round((1 - qual.bonuses.drFactor) * 40 + qual.bonuses.seamanshipBonus * 60);
    byId.set(soul.id, {
      id: soul.id,
      name: soul.name,
      age: Math.floor(age),
      sex: soul.sex ?? null,
      role: soul.role || 'waterfront hand',
      home: null,
      doing: sanitizeCardProse(entry.doing || soul.there || 'about the waterfront'),
      qualities: qual.summary,
      onStreet: Boolean(pos),
      position: pos,
      nav,
      score,
    });
  }

  for (const cand of shortlist) {
    if (!cand || !Number.isFinite(cand.id) || excluded.has(cand.id)) continue;
    const existing = byId.get(cand.id);
    const qual = describeMateQualities(cand, { learning: cand.learning });
    const home = cand.home ? sanitizeCardProse(cand.home) : null;
    if (existing) {
      existing.home = home ?? existing.home;
      existing.qualities = qual.summary;
      existing.score += 18;
    } else {
      const role = adLower(cand.role);
      const isSea = AD_SEA_CALLINGS.has(role);
      byId.set(cand.id, {
        id: cand.id,
        name: cand.name,
        age: Math.floor(cand.age ?? 28),
        sex: cand.sex ?? null,
        role: cand.role || 'mariner',
        home,
        doing: home ? `near ${home}` : 'about the port',
        qualities: qual.summary,
        onStreet: false,
        position: null,
        nav: null,
        score: (isSea ? 40 : 12) + Math.round((1 - qual.bonuses.drFactor) * 40 + qual.bonuses.seamanshipBonus * 60),
      });
    }
  }

  return [...byId.values()]
    .sort((a, b) => Number(b.onStreet) - Number(a.onStreet) || b.score - a.score || a.id - b.id)
    .slice(0, Math.max(1, maxLeads));
}

export function formatLeadDirection(lead) {
  if (!lead) return '';
  if (lead.nav) {
    const area = lead.doing && !/^indoors$/i.test(lead.doing) ? ` (${lead.doing})` : '';
    return `about ${lead.nav.paces} paces ${lead.nav.compassWord}${area}`;
  }
  if (lead.home) return `near ${sanitizeCardProse(lead.home)}`;
  return lead.doing ? sanitizeCardProse(lead.doing) : 'down along the waterfront';
}

/**
 * Generates real, economically grounded overseas market rumours from reachable ports so
 * asking citizens/merchants/taverners ashore teaches profitable routes and feeds the Market UI.
 */
export function buildMarketRumorIntel({
  port,
  ports = [],
  era = null,
  ledger = null,
  dateMs = 0,
  maxRumors = 4,
} = {}) {
  if (!port || !era || !Array.isArray(ports) || !ports.length) return [];
  const year = Number.isFinite(dateMs) && dateMs !== 0 ? new Date(dateMs).getUTCFullYear() : (era.startYear ?? 1550);
  const seasonGoods = goodsInSeason(era, year);
  const safeLedger = ledger ?? { cargo: {}, market: {} };
  const currency = era.currency ?? { singular: 'peso', plural: 'pesos' };

  const localOffered = seasonGoods
    .map((good) => ({ good, quote: marketQuote(era, safeLedger, port, good, dateMs) }))
    .filter((x) => x.quote.offered && !x.quote.closed);
  if (!localOffered.length) return [];

  const nearbyPorts = ports
    .filter((p) => p && p.id !== port.id && (p.foundedYear ?? 0) <= year && Number.isFinite(p.latitude) && Number.isFinite(p.longitude))
    .map((p) => ({ port: p, distanceNm: charterDistanceNm(port.latitude, port.longitude, p.latitude, p.longitude) }))
    .filter((x) => x.distanceNm >= 35 && x.distanceNm <= 2200)
    .sort((a, b) => a.distanceNm - b.distanceNm)
    .slice(0, 12);

  const candidates = [];
  for (const dest of nearbyPorts) {
    for (const { good, quote: localQ } of localOffered) {
      const destQ = marketQuote(era, safeLedger, dest.port, good, dateMs);
      const spread = destQ.sell - localQ.buy;
      const pct = localQ.buy > 0 ? spread / localQ.buy : 0;
      if (spread < 6 || pct < 0.14) continue;
      const leagues = Math.max(1, Math.round(dest.distanceNm / NM_PER_LEAGUE));
      const multiplier = +(destQ.sell / Math.max(1, localQ.buy)).toFixed(1);
      const score = spread + pct * 30 - dest.distanceNm * 0.008;
      candidates.push({
        id: `rumor:${port.id}:${dest.port.id}:${good.id}`,
        originPortId: port.id,
        destPortId: dest.port.id,
        destPortName: dest.port.name,
        goodId: good.id,
        goodName: good.name,
        localBuy: localQ.buy,
        destSell: destQ.sell,
        spread,
        multiplier,
        leagues,
        score,
        hintTag: `Rumour: ${dest.port.name} pays ${multiplier}× (~${destQ.sell}, +${spread}/t)`,
        spokenLine: `Word off the last caravel from ${dest.port.name} (${leagues} leagues out): they are paying ${multiplier}× — near ${destQ.sell} ${currency.plural} a tonne for ${good.name.toLowerCase()}, when merchants here let it go for ${localQ.buy}.`,
      });
    }
  }

  const picked = [];
  const usedGood = new Set();
  const usedDest = new Set();
  for (const c of candidates.sort((a, b) => b.score - a.score)) {
    if (usedGood.has(c.goodId) && picked.length < maxRumors) continue;
    if (usedDest.has(c.destPortId) && candidates.length > maxRumors) continue;
    usedGood.add(c.goodId);
    usedDest.add(c.destPortId);
    picked.push(c);
    if (picked.length >= maxRumors) break;
  }
  // Fill remaining slots if distinct-dest filter was too strict.
  if (picked.length < Math.min(2, maxRumors)) {
    for (const c of candidates.sort((a, b) => b.score - a.score)) {
      if (picked.some((p) => p.goodId === c.goodId)) continue;
      picked.push(c);
      if (picked.length >= Math.min(2, maxRumors)) break;
    }
  }
  return picked;
}

/**
 * Contextual quick dialogue chips for any citizen card ashore.
 */
export function citizenQuickTopics({ soul, mateEval, firstMate = null } = {}) {
  const topics = [];
  const isMyMate = Boolean(firstMate && Number.isFinite(soul?.id) && firstMate.id === soul.id);
  if (!isMyMate && !firstMate) {
    if (mateEval?.willing) {
      topics.push({ id: 'vet-mate', label: 'Ask about seamanship & terms' });
      topics.push({ id: 'mate-leads', label: 'Who else on the quay?' });
    } else {
      topics.push({ id: 'mate-leads', label: 'Ask about a First Mate' });
      topics.push({ id: 'vet-mate', label: 'Sound out for a berth' });
    }
  } else if (!isMyMate) {
    topics.push({ id: 'landmarks', label: 'Ask about the town' });
  }
  topics.push({ id: 'trade-rumor', label: 'Ask for trade rumours' });
  topics.push({ id: 'harbour-news', label: 'Ask for harbour news' });
  return topics;
}

/**
 * Deterministic, in-character offline discourse handler for any Town Model citizen.
 * Handles both free-typed questions ("Where can I find Lopo Pescador?", "What sells in Funchal?")
 * and quick topic clicks, returning `{ text, intent, discoveredLeads, discoveredRumors }`.
 */
export function answerCitizenQuestion({
  question = '',
  topicId = null,
  soul = null,
  card = null,
  doing = '',
  portName = 'the port',
  news = [],
  leads = [],
  streetEntries = [],
  playerPos = null,
  mateEval = null,
  marketRumors = [],
  works = null,
  era = null,
  firstMate = null,
  captain = null,
} = {}) {
  const q = String(question ?? '').trim();
  const qLow = q.toLowerCase();
  const speakerId = Number.isFinite(soul?.id) ? soul.id : 0;
  const capAddress = captain ? captainHonorifics(captain).title : 'captain';
  const capAge = Number.isFinite(captain?.age) ? captain.age : null;
  const capGen = Number.isFinite(captain?.generation) ? captain.generation : 1;
  const evaluation = mateEval ?? evaluateMateCandidate(soul, card, { era, firstMate, portName, captain });
  const pickIdx = (len, salt = 0) => (len > 0 ? Math.floor(adHash(`${speakerId}:${salt}:${qLow}`) * len) % len : 0);
  const liveLeads = refreshLeadsForPlayer(leads, streetEntries, playerPos);

  // 1. Asking for directions to a specific named person (e.g. "Where can I find Lopo Pescador?")
  if (!topicId && qLow) {
    const namedLead = liveLeads.find((l) => {
      const full = adLower(l.name);
      const first = adFirstName(l.name).toLowerCase();
      return (full && qLow.includes(full)) || (first.length >= 4 && new RegExp(`\\b${first}\\b`, 'i').test(qLow));
    });
    if (namedLead && namedLead.id !== speakerId) {
      const dir = formatLeadDirection(namedLead);
      return {
        intent: 'locate-lead',
        discoveredLeads: [namedLead],
        discoveredRumors: [],
        text: `${namedLead.name}, the ${namedLead.role}? ${namedLead.onStreet ? `Look ${dir} — you should spot them out in the open right now.` : `Try ${dir}; they are ${namedLead.qualities}.`}`,
      };
    }
    const namedStreet = streetEntries.find((entry) => {
      const s = entry?.soul;
      if (!s || s.id === speakerId) return false;
      const full = adLower(s.name);
      const first = adFirstName(s.name).toLowerCase();
      return (full && qLow.includes(full)) || (first.length >= 4 && new RegExp(`\\b${first}\\b`, 'i').test(qLow));
    });
    if (namedStreet) {
      const nav = adBearingAndPaces(playerPos, namedStreet.position);
      return {
        intent: 'locate-person',
        discoveredLeads: [],
        discoveredRumors: [],
        text: nav
          ? `${namedStreet.soul.name}? Just about ${nav.paces} paces ${nav.compassWord} of where we stand.`
          : `${namedStreet.soul.name} is somewhere about ${portName} today, ${capAddress}.`,
      };
    }
  }

  // 2. Vetting / sounding out the speaker themselves
  const asksSelfBerth = topicId === 'vet-mate'
    || /\b(sign\s*on|join\s*(my|our|the)?\s*(ship|crew|caravel)|come\s*aboard|be\s*my\s*(first\s*)?mate|your\s*terms|advance|seamanship|reckoning|what\s*do\s*you\s*know)\b/i.test(qLow);
  if (asksSelfBerth) {
    if (evaluation.willing) {
      return {
        intent: 'vet-mate',
        discoveredLeads: [],
        discoveredRumors: [],
        text: `${evaluation.vettingLine} ${evaluation.termsLine}`,
      };
    }
    const altLeads = liveLeads.filter((l) => l.id !== speakerId).slice(0, 2);
    const referral = altLeads.length
      ? ` Try ${altLeads.map((l) => `${l.name} (${l.role}, ${formatLeadDirection(l)})`).join(' or ')}.`
      : '';
    return {
      intent: 'vet-decline',
      discoveredLeads: altLeads,
      discoveredRumors: [],
      text: `${evaluation.declineLine}${referral}`,
    };
  }

  // 3. Asking about First Mate leads / mariners / crew
  const asksLeads = topicId === 'mate-leads'
    || /\b(first\s*mate|mate|mariner|sailor|pilot|navigator|recruit|hire|berth|who\s*(here|can|should)|recommend|lead)\b/i.test(qLow);
  if (asksLeads) {
    const others = liveLeads.filter((l) => l.id !== speakerId);
    if (others.length) {
      // Favor genuinely nearby, walkable on-street leads so following word-of-mouth stays crisp and direct.
      const nearbyStreet = others.filter((l) => l.onStreet && (!l.nav || l.nav.distM <= 140));
      const primaryPool = nearbyStreet.length ? nearbyStreet.slice(0, Math.min(2, nearbyStreet.length)) : others.slice(0, 1);
      const primary = primaryPool[pickIdx(primaryPool.length, 11)];
      const rest = others.filter((l) => l.id !== primary.id);
      const secondPool = rest.slice(0, Math.min(3, rest.length));
      const picked = [primary];
      if (secondPool.length) picked.push(secondPool[pickIdx(secondPool.length, 17)]);
      const parts = picked.map((l) => `${l.name}, ${adArticle(l.role)} (${l.qualities}) — ${formatLeadDirection(l)}`);
      return {
        intent: 'leads',
        discoveredLeads: picked,
        discoveredRumors: [],
        text: `Looking for a First Mate, ${capAddress}? Ask after ${parts.join('; or ')}.`,
      };
    }
    if (evaluation.willing) {
      return {
        intent: 'vet-mate',
        discoveredLeads: [],
        discoveredRumors: [],
        text: `No better hand right in front of you than myself, ${capAddress}. ${evaluation.vettingLine} ${evaluation.termsLine}`,
      };
    }
    return {
      intent: 'leads',
      discoveredLeads: [],
      discoveredRumors: [],
      text: `Walk down along the ${portName} waterfront and market stalls, ${capAddress} — the boatmen, fishers, and ropers gather there by the tide.`,
    };
  }

  // 4. Asking about trade, cargo, market, prices, or a destination port
  const matchingPortRumor = qLow
    ? marketRumors.find((r) => qLow.includes(adLower(r.destPortName)) || qLow.includes(adLower(r.destPortId)) || qLow.includes(adLower(r.goodName)))
    : null;
  const asksTrade = topicId === 'trade-rumor'
    || Boolean(matchingPortRumor)
    || /\b(trade|cargo|market|price|prices|sell|sells|buy|profit|merchant|goods|charter|dispatch|coin|money|peso|funchal|madeira|seville|cadiz|porto|azores)\b/i.test(qLow);
  if (asksTrade) {
    const chosen = matchingPortRumor ?? (marketRumors.length ? marketRumors[pickIdx(marketRumors.length, 23)] : null);
    if (chosen) {
      const shopNote = works?.shops?.length ? ` You can strike your bargain through the Harbour Master & Market by ${works.shops[0].name}.` : '';
      return {
        intent: 'trade',
        discoveredLeads: [],
        discoveredRumors: [chosen],
        text: `${chosen.spokenLine}${shopNote}`,
      };
    }
    return {
      intent: 'trade',
      discoveredLeads: [],
      discoveredRumors: [],
      text: `Check the Harbour Master & Market at the quay, ${capAddress} — oil, flour, wine, and cloth leave ${portName} cheap and pay best across the sea lanes.`,
    };
  }

  // 5. Asking about town landmarks, tavern, shipyard, harbour master, church
  const asksLandmarks = topicId === 'landmarks'
    || /\b(where|tavern|inn|yard|shipyard|arsenal|market|harbour|harbor|quay|church|palace|king|queen|castle|quarter|street|way|direction)\b/i.test(qLow);
  if (asksLandmarks) {
    const bits = [];
    if (works?.taverns?.length) {
      const t = works.taverns[0];
      bits.push(`Sailors and rumours gather at ${t.name}${t.keeper ? `, kept by ${t.keeper}` : ''}`);
    }
    if (works?.yard?.name) bits.push(`the yard works at ${works.yard.name}`);
    if (works?.shops?.length) bits.push(`merchants trade around ${adList(works.shops.slice(0, 2).map((s) => s.name))}`);
    const base = bits.length
      ? `Here in ${portName}, ${bits.join('; ')}.`
      : `Follow the waterfront quay of ${portName} into the market plaza — you will find merchants, watermen, and the Harbour Master’s office close by the ships.`;
    return {
      intent: 'landmarks',
      discoveredLeads: [],
      discoveredRumors: [],
      text: base,
    };
  }

  // 6. Asking about harbour news / rumours / annals
  const asksNews = topicId === 'harbour-news'
    || /\b(news|rumou?r|word|talk|happening|lately|chronicle|war|plague|corsair|pirate|fleet)\b/i.test(qLow);
  if (asksNews) {
    const latest = (Array.isArray(news) ? news : []).filter((n) => n?.text).slice(-3).reverse();
    if (latest.length) {
      const entry = latest[pickIdx(latest.length, 31)];
      return {
        intent: 'news',
        discoveredLeads: [],
        discoveredRumors: [],
        text: `Word along the quay? ${entry.date ? `${entry.date}: ` : ''}${sanitizeCardProse(entry.text)}`,
      };
    }
    return {
      intent: 'news',
      discoveredLeads: [],
      discoveredRumors: [],
      text: `A brisk spring tide at ${portName} today, ${capAddress} — the Harbour Master has fresh charters posted on the quay.`,
    };
  }

  // 7. Asking about the person themselves (who are you, family, work, life)
  const asksSelf = /\b(who\s*are\s*you|your\s*name|family|wife|husband|children|home|house|live|living|work|trade|born|age)\b/i.test(qLow);
  if (asksSelf && card) {
    const bits = [`I am ${soul?.name ?? 'a citizen'}${soul?.role ? `, ${adArticle(soul.role)}` : ''} of ${portName}.`];
    if (card.facts?.Home) bits.push(`My roof is ${sanitizeCardProse(card.facts.Home)}.`);
    if (card.facts?.Wife) bits.push(`My wife is ${card.facts.Wife}.`);
    else if (card.facts?.Husband) bits.push(`My husband is ${card.facts.Husband}.`);
    if (card.facts?.Living) bits.push(`${sanitizeCardProse(card.facts.Living)}.`);
    return {
      intent: 'self',
      discoveredLeads: [],
      discoveredRumors: [],
      text: bits.join(' '),
    };
  }

  // 8. Warm, grounded period fallback
  const doingBit = doing && doing !== 'indoors' ? ` I am ${sanitizeCardProse(doing)} just now.` : '';
  const pedigreeBit = capGen >= 2
    ? ' Your house’s pennant is well remembered along this quay.'
    : (capAge != null && capAge >= 55 ? ' Salt and silver in your hair — a seasoned commander of the ocean lanes.' : '');
  const hintBit = !firstMate
    ? (evaluation.willing
      ? ` If you seek a First Mate for your caravel, ask my terms.`
      : ` If you are hunting a First Mate or word on cargoes out of ${portName}, just ask.`)
    : ` Ask me for trade word or harbour news if you need it, ${capAddress}.`;
  return {
    intent: 'greeting',
    discoveredLeads: [],
    discoveredRumors: [],
    text: `Good day, ${capAddress} — ${soul?.name ?? 'at your service'}${soul?.role ? `, ${soul.role}` : ''}.${pedigreeBit}${doingBit}${hintBit}`,
  };
}

/**
 * Generates authentic, historically grounded 1550s architectural, civic, and port-trade prose
 * whenever a player inspects a landmark (`Wall tower`, `Market`, `Quay`, `Church`, `Shipyard`,
 * `Town gate`, etc.) whose board record has no household occupants — never dead-ending in
 * "No one here can say more of it just now."
 */
export function describePortLandmark({
  ref = null,
  portName = 'the harbour',
  works = null,
  marketRumors = [],
  news = [],
  year = null,
  region = null,
  indigenous = false,
} = {}) {
  const name = sanitizeCardProse(ref?.name || '');
  const kind = sanitizeCardProse(ref?.kind || '');
  const tag = `${kind} ${ref?.prefabId || ''} ${name}`.toLowerCase();
  const topRumor = Array.isArray(marketRumors) && marketRumors.length ? marketRumors[0] : null;
  const latestNews = (Array.isArray(news) ? news : []).filter((n) => n?.text).at(-1) ?? null;
  const displayYear = Number.isFinite(year ?? region?.year) ? Math.round(year ?? region.year) : 1550;
  const lon = Number(region?.longitude);
  const lat = Number(region?.latitude);
  const seaName = Number.isFinite(lon)
    ? (lon > 95 ? 'China Sea' : lon > 35 ? 'Indian Ocean' : (lon > -5 && lat >= 30 && lat <= 46) ? 'Mediterranean' : lon < -75 && lat < 16 ? 'Pacific' : (lon < -58 && lat >= 8 && lat <= 27) ? 'Caribbean' : 'Atlantic')
    : 'Atlantic';
  const threatLabel = seaName === 'Indian Ocean' || seaName === 'China Sea'
    ? 'armed monsoon traders and sea-raiders'
    : seaName === 'Caribbean' || seaName === 'Pacific'
      ? 'privateers and rival squadrons'
      : 'Barbary corsairs and rival sails';

  if (indigenous || /longhouse|wetu|bohio|caney|maloca|palisade|sweat|charnel|canoe/.test(tag)) {
    if (/palisade|redoubt|battery|wall|fort/.test(tag)) {
      return {
        category: 'defence',
        title: name || kind || 'Timber Palisade & Watch',
        text: `Split-log palisade and watch earthwork defending ${portName}’s approaches from coastal raiders.`,
        discoveredRumors: [],
        openMarket: false,
        openYard: false,
      };
    }
    if (/canoe|landing|weir|wharf|pier/.test(tag)) {
      return {
        category: 'quay',
        title: name || kind || 'Canoe Landing & Fish Weirs',
        text: `Sheltered foreshore canoe landing at ${portName}, lined with dugouts, paddles, and woven tidal fish weirs.`,
        discoveredRumors: [],
        openMarket: true,
        openYard: false,
      };
    }
    return {
      category: 'town',
      title: name || kind || `${portName} Dwelling`,
      text: `Timber, bark, and thatch dwelling of ${portName} in ${displayYear}, built for communal households and seasonal fishing along the shore.`,
      discoveredRumors: [],
      openMarket: false,
      openYard: false,
    };
  }

  if (/wall|tower|bastion|fort|citadel|castle|keep|watch|rampart|barbican|battery/.test(tag)) {
    const newsBit = latestNews
      ? ` The wardens repeat the quay’s latest word: ${sanitizeCardProse(latestNews.text)}`
      : ` From the parapet, lookouts keep glass on the approaches for returning ships and ${threatLabel}.`;
    return {
      category: 'defence',
      title: name || kind || 'Harbour Wall Tower',
      text: `Dressed stone curtain masonry guarding ${portName}’s seaward approaches, pierced for demi-culverins and watch-bells.${newsBit}`,
      discoveredRumors: [],
      openMarket: false,
      openYard: false,
    };
  }
  if (/market|stall|plaza|square|exchange|casa|custom|warehouse|store|shop|mercer|factor|bazaar/.test(tag)) {
    const shops = works?.shops?.length
      ? ` Active stalls around this square include ${adList(works.shops.slice(0, 2).map((s) => s.name))}.`
      : '';
    const rumorBit = topRumor
      ? ` Factors chalk fresh rates on slate: ${topRumor.destPortName} is paying ${topRumor.multiplier ?? (topRumor.destSell / Math.max(1, topRumor.localBuy)).toFixed(1)}× for ${topRumor.goodName} (+${topRumor.spread}/t).`
      : ` Weigh-masters and factors bargain here daily over salt fish, wine, spice, and cloth for outward passages.`;
    return {
      category: 'market',
      title: name || kind || 'Harbour Market',
      text: `The commercial heart of ${portName}, where overseas cargoes are weighed, taxed, and tallied for outgoing ships.${shops}${rumorBit}`,
      discoveredRumors: topRumor ? [topRumor] : [],
      openMarket: true,
      openYard: false,
    };
  }
  if (/shipyard|yard|arsenal|ribeira|slipway|dock|ropewalk|careen/.test(tag)) {
    const yardName = works?.yard?.name ? `${works.yard.name} works` : 'Master shipwrights work';
    return {
      category: 'yard',
      title: name || kind || 'Shipyard & Slipway',
      text: `${yardName} along the tide-line of ${portName} — seasoned ribs, pitch cauldrons, and hemp cordage ready for hull refits, bronze ordnance, and new commissions.`,
      discoveredRumors: [],
      openMarket: false,
      openYard: true,
    };
  }
  if (/quay|wharf|pier|jetty|crane|landing|harbour|harbor/.test(tag)) {
    const rumorBit = topRumor
      ? ` Stevedores loading lighters say ${topRumor.destPortName} is hungry for ${topRumor.goodName} (${topRumor.hintTag}).`
      : ` Harbour pilots and lightermen gather along the bollards at every slack tide.`;
    return {
      category: 'quay',
      title: name || kind || 'Waterfront Quay',
      text: `Broad lading quay of ${portName}, where vessels warp alongside to discharge casks and sign fresh hands.${rumorBit}`,
      discoveredRumors: topRumor ? [topRumor] : [],
      openMarket: true,
      openYard: false,
    };
  }
  if (/church|cathedral|chapel|abbey|convent|monastery|shrine|belfry/.test(tag)) {
    return {
      category: 'church',
      title: name || kind || 'Parish Church',
      text: `Whitewashed sanctuary of ${portName}, its stone nave hung with painted ex-voto vessels gifted by crews who survived ${seaName} gales. Its bells mark the watches across the anchorage.`,
      discoveredRumors: [],
      openMarket: false,
      openYard: false,
    };
  }
  if (/gate|arch|bridge|aqueduct|fountain|well/.test(tag)) {
    return {
      category: 'civic',
      title: name || kind || 'Town Gate',
      text: `Stone-arched passage linking ${portName}’s waterfront wards with the upper town; carters and porters pay their toll here hauling provisions, timber, and cargoes down to the waiting ships.`,
      discoveredRumors: [],
      openMarket: false,
      openYard: false,
    };
  }
  if (/tavern|inn|alehouse|taberna|posada/.test(tag)) {
    const rumorBit = topRumor
      ? ` Over jugs of wine, coasting masters whisper that ${topRumor.destPortName} pays ${topRumor.multiplier ?? (topRumor.destSell / Math.max(1, topRumor.localBuy)).toFixed(1)}× for ${topRumor.goodName}.`
      : ` Sailors, pilots, and watermen trade port gossip and look for berths here between voyages.`;
    return {
      category: 'tavern',
      title: name || kind || 'Waterside Tavern',
      text: `A timber-beamed sailors’ house smelling of salt fish, resin, and lamp oil.${rumorBit}`,
      discoveredRumors: topRumor ? [topRumor] : [],
      openMarket: false,
      openYard: false,
    };
  }
  const rumorBit = topRumor
    ? ` Neighbours along this street trade word that ${topRumor.destPortName} is paying well for ${topRumor.goodName}.`
    : '';
  return {
    category: 'town',
    title: name || kind || `${portName} Quarter`,
    text: `Townhouse of ${displayYear} ${portName}, shutters tilted against the ${seaName} glare while merchants and artisans ply their craft below.${rumorBit}`,
    discoveredRumors: topRumor ? [topRumor] : [],
    openMarket: false,
    openYard: false,
  };
}
