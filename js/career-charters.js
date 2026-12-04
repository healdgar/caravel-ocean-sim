// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Living port charters and contracts driven by Castle & Commons board state,
// epistemic market intelligence, and historical port geography. Pure module: no DOM or GPU.
import { goodsInSeason, marketQuote, marketRegion } from './career-trade.js';

export const CHARTER_KINDS = Object.freeze({
  SHORTAGE: 'shortage',
  DISPATCH: 'dispatch',
  BOUNTY: 'bounty',
  BLOCKADE: 'blockade',
});
export const CHARTER_MAX_ACTIVE = 3;

const CHARTER_DAY_MS = 86400000;
const CHARTER_RAD = Math.PI / 180;

function charterHash(str) {
  let h = 2166136261;
  const text = String(str ?? '');
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

export function charterDistanceNm(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * CHARTER_RAD, p2 = lat2 * CHARTER_RAD;
  const dp = (lat2 - lat1) * CHARTER_RAD, dl = (lon2 - lon1) * CHARTER_RAD;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(Math.max(0, a)))) * 3440.065;
}

function charterDeadlineDays(distanceNm, speedKt = 4.2, minDays = 8) {
  const sailDays = distanceNm / Math.max(1, speedKt * 24);
  return Math.max(minDays, Math.ceil(sailDays * 2.1 + 5));
}

function charterAuthority(port, era) {
  const power = era?.powers?.[port?.crown] ?? null;
  if (port?.id === 'lisbon') return 'Casa da Índia';
  if (port?.id === 'seville' || port?.id === 'cadiz' || port?.id === 'sanlucar') return 'Casa de Contratación';
  if (power) return `${power} Harbour Master`;
  return 'Harbour Master';
}

export function normalizeCharters(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((c) => c && typeof c === 'object' && typeof c.id === 'string' && typeof c.kind === 'string')
    .slice(0, CHARTER_MAX_ACTIVE)
    .map((c) => ({
      id: c.id,
      kind: c.kind,
      title: String(c.title ?? 'Port Charter'),
      summary: String(c.summary ?? ''),
      issuerPortId: String(c.issuerPortId ?? ''),
      issuerPortName: String(c.issuerPortName ?? ''),
      authority: String(c.authority ?? 'Harbour Master'),
      destinationPortId: c.destinationPortId ? String(c.destinationPortId) : null,
      destinationPortName: c.destinationPortName ? String(c.destinationPortName) : null,
      destinationLat: Number.isFinite(c.destinationLat) ? Number(c.destinationLat) : null,
      destinationLon: Number.isFinite(c.destinationLon) ? Number(c.destinationLon) : null,
      goodId: c.goodId ? String(c.goodId) : null,
      goodName: c.goodName ? String(c.goodName) : null,
      tonnes: Number.isFinite(c.tonnes) ? Math.max(0, Math.round(c.tonnes)) : 0,
      deliveredTonnes: Number.isFinite(c.deliveredTonnes) ? Math.max(0, Math.round(c.deliveredTonnes)) : 0,
      reward: Math.max(10, Math.round(Number(c.reward) || 0)),
      acceptedAtMs: Number.isFinite(c.acceptedAtMs) ? Number(c.acceptedAtMs) : 0,
      deadlineMs: Number.isFinite(c.deadlineMs) ? Number(c.deadlineMs) : 0,
      daysAllowed: Math.max(1, Math.round(Number(c.daysAllowed) || 14)),
      distanceNm: Number.isFinite(c.distanceNm) ? Math.round(c.distanceNm) : 0,
      sourceTag: c.sourceTag ? String(c.sourceTag) : '',
      targetName: c.targetName ? String(c.targetName) : '',
      readyToClaim: Boolean(c.readyToClaim),
    }));
}

export function generatePortCharters({
  port,
  year = 1550,
  dateMs = 0,
  ports = [],
  era = null,
  ledger = null,
  boardState = null,
  intelLedger = null,
  capacity = 28,
} = {}) {
  if (!port || !era) return [];
  const dayBucket = Math.floor((Number(dateMs) || 0) / (7 * CHARTER_DAY_MS));
  const authority = charterAuthority(port, era);
  const seasonGoods = goodsInSeason(era, year);
  const candidates = (Array.isArray(ports) ? ports : [])
    .filter((p) => p && p.id !== port.id && (p.foundedYear ?? 0) <= year && Number.isFinite(p.latitude) && Number.isFinite(p.longitude))
    .map((p) => ({ port: p, distanceNm: charterDistanceNm(port.latitude, port.longitude, p.latitude, p.longitude) }))
    .filter((x) => x.distanceNm >= 35)
    .sort((a, b) => a.distanceNm - b.distanceNm);

  const nearPorts = candidates.filter((x) => x.distanceNm <= 1500);
  const midPorts = candidates.filter((x) => x.distanceNm > 200 && x.distanceNm <= 4200);
  const pickPool = nearPorts.length ? nearPorts : candidates;
  if (!pickPool.length) return [];

  const offers = [];
  const usedDest = new Set();

  // 1. Live Siege / Plague / Famine Blockade-Run if any charted port (or board state) has an active crisis.
  const intelPorts = intelLedger?.ports ?? {};
  const crisisPort = candidates.find(({ port: p }) => {
    const rec = intelPorts[p.id];
    const t = rec?.town;
    return t && (t.besieged || t.plague || (t.hunger ?? 0) >= 0.25);
  }) ?? null;

  const localCrisisPetition = (Array.isArray(boardState?.petitions) ? boardState.petitions : []).find((pet) =>
    /famine|hunger|plague|siege|grain|bread|war|outlaw|bandit|pirat/i.test(`${pet?.title ?? ''} ${pet?.text ?? ''}`),
  ) ?? null;

  if (crisisPort) {
    const rec = intelPorts[crisisPort.port.id];
    const t = rec.town;
    const reason = t.besieged ? 'under siege' : t.plague ? 'under quarantine' : 'facing famine';
    const reliefGood = seasonGoods.find((g) => ['salt-fish', 'ironware', 'cloth', 'wine'].includes(g.id)) ?? seasonGoods[0];
    if (reliefGood) {
      const tonnes = Math.max(4, Math.min(Math.floor(capacity * 0.45), 10));
      const days = charterDeadlineDays(crisisPort.distanceNm, 4.4, 10);
      const quote = marketQuote(era, ledger ?? { cargo: {}, market: {} }, crisisPort.port, reliefGood, dateMs);
      const reward = Math.max(180, Math.round(tonnes * quote.sell * 0.95 + crisisPort.distanceNm * 0.35));
      usedDest.add(crisisPort.port.id);
      offers.push({
        id: `blk:${port.id}:${crisisPort.port.id}:${reliefGood.id}:${dayBucket}`,
        kind: CHARTER_KINDS.BLOCKADE,
        title: `Relief Run to ${crisisPort.port.name}`,
        summary: `${crisisPort.port.name} is reported ${reason}. Deliver ${tonnes} t of ${reliefGood.name.toLowerCase()} within ${days} days for a hazard bonus.`,
        issuerPortId: port.id,
        issuerPortName: port.name,
        authority,
        destinationPortId: crisisPort.port.id,
        destinationPortName: crisisPort.port.name,
        destinationLat: crisisPort.port.latitude,
        destinationLon: crisisPort.port.longitude,
        goodId: reliefGood.id,
        goodName: reliefGood.name,
        tonnes,
        deliveredTonnes: 0,
        reward,
        acceptedAtMs: 0,
        deadlineMs: dateMs + days * CHARTER_DAY_MS,
        daysAllowed: days,
        distanceNm: Math.round(crisisPort.distanceNm),
        sourceTag: t.besieged ? 'Siege relief' : t.plague ? 'Quarantine relief' : 'Famine relief',
        targetName: crisisPort.port.name,
        readyToClaim: false,
      });
    }
  }

  // 2. Shortage / Merchant Supply Charter (grounded in stocked, reachable local supply -> destination demand spread).
  const captainPurse = Math.max(250, Number(ledger?.purse) || 300);
  const supplyCandidates = seasonGoods.filter((g) => {
    const q = marketQuote(era, ledger ?? { cargo: {}, market: {} }, port, g, dateMs);
    if (!q.offered || q.closed) return false;
    if (q.live && (q.availTonnes ?? 0) < 2) return false;
    return true;
  });
  const affordableSupply = supplyCandidates.filter((g) => {
    const q = marketQuote(era, ledger ?? { cargo: {}, market: {} }, port, g, dateMs);
    return q.buy <= Math.max(120, captainPurse * 0.45);
  });
  const baseGoods = affordableSupply.length ? affordableSupply : (supplyCandidates.length ? supplyCandidates : seasonGoods);
  let bestShortage = null;
  for (const cand of pickPool.slice(0, 10)) {
    if (usedDest.has(cand.port.id)) continue;
    for (const good of baseGoods) {
      const localQ = marketQuote(era, ledger ?? { cargo: {}, market: {} }, port, good, dateMs);
      const destQ = marketQuote(era, ledger ?? { cargo: {}, market: {} }, cand.port, good, dateMs);
      const spread = destQ.sell - localQ.buy;
      const jitter = (charterHash(`${port.id}|${cand.port.id}|${good.id}|${dayBucket}`) - 0.5) * 14;
      const score = spread + jitter + (marketRegion(era, port) !== marketRegion(era, cand.port) ? 18 : 0);
      if (!bestShortage || score > bestShortage.score) {
        bestShortage = { cand, good, localQ, destQ, score };
      }
    }
  }
  if (bestShortage) {
    const { cand, good, localQ, destQ } = bestShortage;
    const maxBudgetT = Math.max(3, Math.floor((captainPurse * 1.1) / Math.max(1, localQ.buy)));
    const rawT = Math.round(5 + charterHash(`t:${port.id}:${cand.port.id}:${dayBucket}`) * 7);
    const tonnes = Math.max(3, Math.min(Math.floor(capacity * 0.4), maxBudgetT, rawT));
    const days = charterDeadlineDays(cand.distanceNm, 4.0, 12);
    const perTonneBonus = Math.max(10, Math.min(55, destQ.sell * 0.30));
    const reward = Math.max(110, Math.round(tonnes * perTonneBonus + cand.distanceNm * 0.22));
    const petitionHook = localCrisisPetition ? ` (petition: ${localCrisisPetition.title})` : '';
    usedDest.add(cand.port.id);
    offers.push({
      id: `chg:${port.id}:${cand.port.id}:${good.id}:${dayBucket}`,
      kind: CHARTER_KINDS.SHORTAGE,
      title: `Supply Charter · ${good.name} to ${cand.port.name}`,
      summary: `Carry ${tonnes} t of ${good.name.toLowerCase()} to ${cand.port.name} (${Math.round(cand.distanceNm / 3)} leagues) within ${days} days${petitionHook}.`,
      issuerPortId: port.id,
      issuerPortName: port.name,
      authority,
      destinationPortId: cand.port.id,
      destinationPortName: cand.port.name,
      destinationLat: cand.port.latitude,
      destinationLon: cand.port.longitude,
      goodId: good.id,
      goodName: good.name,
      tonnes,
      deliveredTonnes: 0,
      reward,
      acceptedAtMs: 0,
      deadlineMs: dateMs + days * CHARTER_DAY_MS,
      daysAllowed: days,
      distanceNm: Math.round(cand.distanceNm),
      sourceTag: localCrisisPetition ? 'Civic petition' : 'Port shortage',
      targetName: cand.port.name,
      readyToClaim: false,
    });
  }

  // 3. Crown Dispatch / Envoy Passage (zero cargo space, pure sailing & navigation deadline).
  const liveEnvoy = (Array.isArray(boardState?.envoys) ? boardState.envoys : []).find((e) => e && (e.about || e.to)) ?? null;
  const crownPool = pickPool.filter((x) => !usedDest.has(x.port.id) && x.port.crown === port.crown);
  const dispatchPool = crownPool.length ? crownPool : pickPool.filter((x) => !usedDest.has(x.port.id));
  if (dispatchPool.length) {
    const idx = Math.floor(charterHash(`dsp:${port.id}:${dayBucket}`) * Math.min(dispatchPool.length, 5));
    const picked = dispatchPool[idx];
    const days = charterDeadlineDays(picked.distanceNm, 4.8, 7);
    const reward = Math.max(140, Math.round(115 + picked.distanceNm * 0.28));
    const aboutText = liveEnvoy?.about ? ` concerning ${String(liveEnvoy.about).toLowerCase()}` : '';
    const who = liveEnvoy ? 'a royal envoy’s sealed dispatch' : 'sealed Crown dispatches';
    usedDest.add(picked.port.id);
    offers.push({
      id: `dsp:${port.id}:${picked.port.id}:${dayBucket}`,
      kind: CHARTER_KINDS.DISPATCH,
      title: `Crown Dispatch to ${picked.port.name}`,
      summary: `Carry ${who}${aboutText} to the factor at ${picked.port.name} (${Math.round(picked.distanceNm / 3)} leagues) within ${days} days. Takes no hold space.`,
      issuerPortId: port.id,
      issuerPortName: port.name,
      authority,
      destinationPortId: picked.port.id,
      destinationPortName: picked.port.name,
      destinationLat: picked.port.latitude,
      destinationLon: picked.port.longitude,
      goodId: null,
      goodName: null,
      tonnes: 0,
      deliveredTonnes: 0,
      reward,
      acceptedAtMs: 0,
      deadlineMs: dateMs + days * CHARTER_DAY_MS,
      daysAllowed: days,
      distanceNm: Math.round(picked.distanceNm),
      sourceTag: liveEnvoy ? 'Royal envoy' : 'Sealed packet',
      targetName: picked.port.name,
      readyToClaim: false,
    });
  }

  // 4. Outlaw / Corsair Bounty (grounded in live W.banditCamps or regional sea raiders).
  const liveCamp = (Array.isArray(boardState?.camps) ? boardState.camps : []).find((c) => c && (c.king || c.members > 0)) ?? null;
  const kingName = liveCamp?.king ? String(liveCamp.king) : null;
  const bountyDays = 45;
  const bountyReward = liveCamp ? Math.min(600, 260 + Math.round((liveCamp.raids ?? 0) * 25 + (liveCamp.members ?? 10) * 6)) : 280;
  offers.push({
    id: `bnt:${port.id}:${kingName || 'corsair'}:${dayBucket}`,
    kind: CHARTER_KINDS.BOUNTY,
    title: kingName ? `Warrant · ${kingName}’s Sea Raiders` : `Coastal Corsair Warrant`,
    summary: kingName
      ? `Outlaws under ${kingName} (${liveCamp.members ?? 'armed'} men) have been fencing raided goods off ${port.name}. Defeat or capture a hostile vessel at sea and report back for ${bountyReward} ${era.currency.plural}.`
      : `Hostile corsairs have been sighted off ${port.name}’s approaches. Defeat or take a hostile ship at sea and report back to ${authority}.`,
    issuerPortId: port.id,
    issuerPortName: port.name,
    authority,
    destinationPortId: port.id,
    destinationPortName: port.name,
    destinationLat: port.latitude,
    destinationLon: port.longitude,
    goodId: null,
    goodName: null,
    tonnes: 0,
    deliveredTonnes: 0,
    reward: bountyReward,
    acceptedAtMs: 0,
    deadlineMs: dateMs + bountyDays * CHARTER_DAY_MS,
    daysAllowed: bountyDays,
    distanceNm: 0,
    sourceTag: kingName ? 'Bandit King warrant' : 'Admiralty warrant',
    targetName: kingName || 'Hostile sail',
    readyToClaim: false,
  });

  // 5. Optional longer Atlantic / Basin Venture if we only have 3 offers so far and mid-range ports exist.
  if (offers.length < 4 && midPorts.length) {
    const longCand = midPorts.find((x) => !usedDest.has(x.port.id) && x.distanceNm >= 600);
    const longGood = baseGoods.find((g) => g.id !== bestShortage?.good?.id) ?? baseGoods[0];
    if (longCand && longGood) {
      const localLongQ = marketQuote(era, ledger ?? { cargo: {}, market: {} }, port, longGood, dateMs);
      const maxLongT = Math.max(4, Math.floor((captainPurse * 1.2) / Math.max(1, localLongQ.buy)));
      const tonnes = Math.max(4, Math.min(Math.floor(capacity * 0.45), maxLongT, 10));
      const days = charterDeadlineDays(longCand.distanceNm, 4.3, 25);
      const destQ = marketQuote(era, ledger ?? { cargo: {}, market: {} }, longCand.port, longGood, dateMs);
      const perTonneLong = Math.max(14, Math.min(65, destQ.sell * 0.36));
      const reward = Math.max(220, Math.round(tonnes * perTonneLong + longCand.distanceNm * 0.16));
      offers.push({
        id: `vnt:${port.id}:${longCand.port.id}:${longGood.id}:${dayBucket}`,
        kind: CHARTER_KINDS.SHORTAGE,
        title: `Ocean Venture · ${longGood.name} to ${longCand.port.name}`,
        summary: `Long-haul venture: deliver ${tonnes} t of ${longGood.name.toLowerCase()} across ${Math.round(longCand.distanceNm / 3)} leagues to ${longCand.port.name} within ${days} days.`,
        issuerPortId: port.id,
        issuerPortName: port.name,
        authority,
        destinationPortId: longCand.port.id,
        destinationPortName: longCand.port.name,
        destinationLat: longCand.port.latitude,
        destinationLon: longCand.port.longitude,
        goodId: longGood.id,
        goodName: longGood.name,
        tonnes,
        deliveredTonnes: 0,
        reward,
        acceptedAtMs: 0,
        deadlineMs: dateMs + days * CHARTER_DAY_MS,
        daysAllowed: days,
        distanceNm: Math.round(longCand.distanceNm),
        sourceTag: 'Long venture',
        targetName: longCand.port.name,
        readyToClaim: false,
      });
    }
  }

  return offers.slice(0, 4);
}

export function acceptCharter(ledger, charter, dateMs) {
  if (!ledger || !charter?.id) return { ok: false, reason: 'invalid' };
  ledger.charters = normalizeCharters(ledger.charters);
  if (ledger.charters.some((c) => c.id === charter.id)) return { ok: false, reason: 'already-active' };
  if (ledger.charters.length >= CHARTER_MAX_ACTIVE) return { ok: false, reason: 'max-active' };
  const active = {
    ...charter,
    acceptedAtMs: dateMs,
    deadlineMs: dateMs + (charter.daysAllowed || 14) * CHARTER_DAY_MS,
    deliveredTonnes: 0,
    readyToClaim: false,
  };
  ledger.charters.push(active);
  return { ok: true, charter: active };
}

export function abandonCharter(ledger, charterId) {
  if (!ledger || !Array.isArray(ledger.charters)) return false;
  const before = ledger.charters.length;
  ledger.charters = ledger.charters.filter((c) => c.id !== charterId);
  return ledger.charters.length < before;
}

export function recordCharterCombatVictory(ledger, { shipName = 'Hostile sail' } = {}) {
  if (!ledger || !Array.isArray(ledger.charters)) return [];
  const updated = [];
  for (const c of ledger.charters) {
    if (c.kind === CHARTER_KINDS.BOUNTY && !c.readyToClaim) {
      c.readyToClaim = true;
      c.targetName = shipName || c.targetName;
      updated.push(c);
    }
  }
  return updated;
}

export function evaluateChartersOnArrival(ledger, { portId, dateMs }) {
  if (!ledger || !Array.isArray(ledger.charters) || !ledger.charters.length) {
    return { completed: [], expired: [], totalReward: 0 };
  }
  const completed = [], expired = [], remaining = [];
  let totalReward = 0;
  for (const c of ledger.charters) {
    if (c.deadlineMs > 0 && dateMs > c.deadlineMs) {
      expired.push(c);
      continue;
    }
    if (c.kind === CHARTER_KINDS.DISPATCH && c.destinationPortId === portId) {
      ledger.purse += c.reward;
      ledger.completedCharters = (ledger.completedCharters ?? 0) + 1;
      totalReward += c.reward;
      completed.push({ ...c, payout: c.reward });
      continue;
    }
    remaining.push(c);
  }
  ledger.charters = remaining;
  return { completed, expired, totalReward };
}

export function deliverCharterAtPort(ledger, charterId, { portId, dateMs, sellPricePerTonne = 0, stowCargo = null } = {}) {
  if (!ledger || !Array.isArray(ledger.charters)) return { ok: false, reason: 'none' };
  const idx = ledger.charters.findIndex((c) => c.id === charterId);
  if (idx < 0) return { ok: false, reason: 'not-found' };
  const c = ledger.charters[idx];
  if (c.deadlineMs > 0 && dateMs > c.deadlineMs) {
    ledger.charters.splice(idx, 1);
    return { ok: false, reason: 'expired', charter: c };
  }
  if (c.kind === CHARTER_KINDS.BOUNTY) {
    if (!c.readyToClaim) return { ok: false, reason: 'unfulfilled' };
    ledger.purse += c.reward;
    ledger.completedCharters = (ledger.completedCharters ?? 0) + 1;
    ledger.charters.splice(idx, 1);
    return { ok: true, charter: c, payout: c.reward, cargoSold: 0 };
  }
  if (c.kind === CHARTER_KINDS.DISPATCH) {
    if (c.destinationPortId !== portId) return { ok: false, reason: 'wrong-port' };
    ledger.purse += c.reward;
    ledger.completedCharters = (ledger.completedCharters ?? 0) + 1;
    ledger.charters.splice(idx, 1);
    return { ok: true, charter: c, payout: c.reward, cargoSold: 0 };
  }
  if (c.kind === CHARTER_KINDS.SHORTAGE || c.kind === CHARTER_KINDS.BLOCKADE) {
    if (c.destinationPortId !== portId) return { ok: false, reason: 'wrong-port' };
    const need = Math.max(0, c.tonnes - (c.deliveredTonnes ?? 0));
    const held = ledger.cargo?.[c.goodId] ?? 0;
    if (held < need) return { ok: false, reason: 'short-cargo', held, need };
    if (need > 0) {
      ledger.cargo[c.goodId] = held - need;
      if (ledger.cargo[c.goodId] <= 0) delete ledger.cargo[c.goodId];
      ledger.tonnesTraded = (ledger.tonnesTraded ?? 0) + need;
      stowCargo?.(-need);
    }
    const cargoValue = Math.round(need * Math.max(0, sellPricePerTonne));
    const payout = c.reward + cargoValue;
    ledger.purse += payout;
    ledger.completedCharters = (ledger.completedCharters ?? 0) + 1;
    ledger.charters.splice(idx, 1);
    return { ok: true, charter: c, payout, cargoSold: need, cargoValue };
  }
  return { ok: false, reason: 'unsupported' };
}

export function charterProgressLabel(charter, ledger, portId, dateMs) {
  if (!charter) return '';
  const daysLeft = charter.deadlineMs > 0 ? Math.max(0, Math.ceil((charter.deadlineMs - dateMs) / CHARTER_DAY_MS)) : charter.daysAllowed;
  if (charter.kind === CHARTER_KINDS.BOUNTY) {
    return charter.readyToClaim
      ? `Prize claimed — collect bounty here (${daysLeft}d left)`
      : `Defeat a hostile vessel at sea · ${daysLeft}d left`;
  }
  if (charter.kind === CHARTER_KINDS.DISPATCH) {
    return charter.destinationPortId === portId
      ? `Arrived at ${charter.destinationPortName} — ready to deliver!`
      : `Sail to ${charter.destinationPortName} · ${daysLeft}d left`;
  }
  const held = ledger?.cargo?.[charter.goodId] ?? 0;
  const need = Math.max(0, charter.tonnes - (charter.deliveredTonnes ?? 0));
  if (charter.destinationPortId === portId) {
    return held >= need
      ? `At ${charter.destinationPortName} with ${held}/${need} t ${charter.goodName} — ready to deliver!`
      : `At ${charter.destinationPortName} · need ${need} t ${charter.goodName} (${held} t aboard)`;
  }
  return `${Math.min(held, need)}/${need} t ${charter.goodName} aboard · to ${charter.destinationPortName} · ${daysLeft}d left`;
}
