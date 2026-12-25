// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Living port charters and contracts driven by Castle & Commons board state,
// epistemic market intelligence, and historical port geography. Pure module: no DOM or GPU.
import { goodsInSeason, marketQuote, marketRegion } from './career-trade.js';
import { openOceanBasinName } from './tides.js';
import { NM_PER_LEAGUE } from './voyage/passage.js';

const charterLeagues = (nm) => Math.max(1, Math.round(nm / NM_PER_LEAGUE));

export const CHARTER_KINDS = Object.freeze({
  SHORTAGE: 'shortage',
  DISPATCH: 'dispatch',
  BOUNTY: 'bounty',
  BLOCKADE: 'blockade',
});
export const CHARTER_MAX_ACTIVE = 3;

const CHARTER_DAY_MS = 86400000;
const CHARTER_RAD = Math.PI / 180;
// Historical 1550 dates are negative Unix timestamps (ms before 1970-01-01), so zero/non-finite means no deadline.
const hasCharterDeadline = (ms) => Number.isFinite(ms) && ms !== 0;

/**
 * Stable semantic identity for a charter independent of rotating `dayBucket` offer IDs,
 * preventing refit/repair time advances from spawning duplicate copies of an already-active commission.
 */
export function charterSemanticKey(charter) {
  if (!charter || !charter.kind) return '';
  if (charter.kind === CHARTER_KINDS.BOUNTY) {
    return `bounty:${charter.issuerPortId ?? ''}:${charter.warrantShipName || charter.targetName || ''}`;
  }
  return `${charter.kind}:${charter.issuerPortId ?? ''}:${charter.destinationPortId ?? ''}:${charter.goodId ?? ''}`;
}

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

export function charterBearingDeg(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * CHARTER_RAD, p2 = lat2 * CHARTER_RAD;
  const dl = (lon2 - lon1) * CHARTER_RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function charterOffsetLatLon(lat, lon, bearingDeg, distanceNm) {
  const brg = bearingDeg * CHARTER_RAD;
  const dDeg = distanceNm / 60;
  const nextLat = Math.max(-80, Math.min(80, lat + dDeg * Math.cos(brg)));
  const cosMid = Math.max(0.18, Math.cos(((lat + nextLat) * 0.5) * CHARTER_RAD));
  let nextLon = lon + (dDeg * Math.sin(brg)) / cosMid;
  if (nextLon > 180) nextLon -= 360;
  if (nextLon < -180) nextLon += 360;
  return { lat: +nextLat.toFixed(3), lon: +nextLon.toFixed(3) };
}

const CORSAIR_WARRANT_SHIPS = Object.freeze([
  'Le Faucon de Dieppe',
  'La Salamandre',
  'La Reine des Mers',
  'Le Cerf Volant',
  'L’Épervier de La Rochelle',
]);
const CORSAIR_WARRANT_SHIPS_BY_REGION = Object.freeze({
  barbary: Object.freeze(['Al-Mansur of Salé', 'Reis Dragut’s Fusta', 'Qamar of Algiers', 'Bahr al-Maghrib', 'El-Ghazi of Tunis']),
  caribbean: Object.freeze(['Le Faucon de Dieppe', 'The Sea-Hawk of Plymouth', 'La Salamandre', 'De Vliegende Draak', 'El Gavilán Negro']),
  indian: Object.freeze(['Kunjali’s Paroe', 'Al-Bahr of Calicut', 'The Malabar Galley', 'Raider of Aceh', 'Surya of Diu']),
  eastAsia: Object.freeze(['Kuroshio Wokou', 'Sea-Dragon of Hirado', 'Red Banner Junk', 'Lancang of Bantam', 'Storm-Sail of Luzon']),
});

function corsairShipsForPort(port) {
  const lat = Number(port?.latitude), lon = Number(port?.longitude);
  if (Number.isFinite(lon)) {
    if (lon > 95) return CORSAIR_WARRANT_SHIPS_BY_REGION.eastAsia;
    if (lon > 40) return CORSAIR_WARRANT_SHIPS_BY_REGION.indian;
    if (lon < -35) return CORSAIR_WARRANT_SHIPS_BY_REGION.caribbean;
    if (Number.isFinite(lat) && lat < 38.2 && lon > -10) return CORSAIR_WARRANT_SHIPS_BY_REGION.barbary;
  }
  return CORSAIR_WARRANT_SHIPS;
}

const PORT_PATROL_HINTS = Object.freeze({
  lisbon: Object.freeze({ bearing: 256, label: 'Off Cabo da Roca' }),
  porto: Object.freeze({ bearing: 272, label: 'Douro Outer Approaches' }),
  setubal: Object.freeze({ bearing: 230, label: 'Off Cabo Espichel' }),
  'la-coruna': Object.freeze({ bearing: 325, label: 'Off Cabo Finisterre' }),
  seville: Object.freeze({ bearing: 232, label: 'Gulf of Cádiz Approaches' }),
  cadiz: Object.freeze({ bearing: 236, label: 'Gulf of Cádiz Approaches' }),
  sanlucar: Object.freeze({ bearing: 234, label: 'Gulf of Cádiz Approaches' }),
  huelva: Object.freeze({ bearing: 215, label: 'Gulf of Cádiz Sea Lanes' }),
  venice: Object.freeze({ bearing: 145, label: 'Northern Adriatic Approaches' }),
  funchal: Object.freeze({ bearing: 205, label: 'South of Madeira' }),
  angra: Object.freeze({ bearing: 210, label: 'Terceira & Azores Sea Lanes' }),
  'las-palmas': Object.freeze({ bearing: 140, label: 'Canary Passage Approaches' }),
  tenerife: Object.freeze({ bearing: 165, label: 'South of Tenerife' }),
  'ponta-delgada': Object.freeze({ bearing: 215, label: 'Azores Sea Lanes' }),
  'ribeira-grande': Object.freeze({ bearing: 220, label: 'Cape Verde Approaches' }),
  'santo-domingo': Object.freeze({ bearing: 175, label: 'Mona Passage Approaches' }),
  'san-juan': Object.freeze({ bearing: 25, label: 'Puerto Rico Trench Approaches' }),
  havana: Object.freeze({ bearing: 330, label: 'Florida Straits Approaches' }),
  'santiago-de-cuba': Object.freeze({ bearing: 170, label: 'Windward Passage Approaches' }),
  veracruz: Object.freeze({ bearing: 55, label: 'Campeche Bank Approaches' }),
  campeche: Object.freeze({ bearing: 320, label: 'Yucatán Channel Approaches' }),
  cartagena: Object.freeze({ bearing: 325, label: 'Off Tierra Firme' }),
  'panama-viejo': Object.freeze({ bearing: 185, label: 'Gulf of Panama Approaches' }),
  callao: Object.freeze({ bearing: 255, label: 'Peruvian Sea Lanes' }),
  'salvador-da-bahia': Object.freeze({ bearing: 120, label: 'Bahia de Todos os Santos Approaches' }),
  olinda: Object.freeze({ bearing: 100, label: 'Off Cabo de Santo Agostinho' }),
  'rio-de-janeiro': Object.freeze({ bearing: 155, label: 'Guanabara Outer Approaches' }),
  bristol: Object.freeze({ bearing: 250, label: 'Celtic Sea Approaches' }),
  plymouth: Object.freeze({ bearing: 215, label: 'Western Channel Approaches' }),
  dieppe: Object.freeze({ bearing: 315, label: 'Channel Narrow Seas' }),
  bordeaux: Object.freeze({ bearing: 275, label: 'Bay of Biscay Approaches' }),
  antwerp: Object.freeze({ bearing: 300, label: 'North Sea Approaches' }),
  amsterdam: Object.freeze({ bearing: 295, label: 'North Sea Approaches' }),
  goa: Object.freeze({ bearing: 250, label: 'Malabar Coast Approaches' }),
  calicut: Object.freeze({ bearing: 265, label: 'Malabar Sea Lanes' }),
  hormuz: Object.freeze({ bearing: 95, label: 'Strait of Hormuz Approaches' }),
  kilwa: Object.freeze({ bearing: 85, label: 'Swahili Coast Sea Lanes' }),
  mombasa: Object.freeze({ bearing: 110, label: 'Nyali & Pemba Approaches' }),
  elmina: Object.freeze({ bearing: 175, label: 'Gold Coast Sea Lanes' }),
  goree: Object.freeze({ bearing: 245, label: 'Cape Verde & Senegal Approaches' }),
  algiers: Object.freeze({ bearing: 30, label: 'Western Mediterranean Sea Lanes' }),
  alexandria: Object.freeze({ bearing: 340, label: 'Levantine Sea Approaches' }),
  istanbul: Object.freeze({ bearing: 210, label: 'Sea of Marmara & Aegean Approaches' }),
  malacca: Object.freeze({ bearing: 235, label: 'Malacca Strait Approaches' }),
  macau: Object.freeze({ bearing: 155, label: 'Pearl River & South China Sea Lanes' }),
  nagasaki: Object.freeze({ bearing: 235, label: 'East China Sea Approaches' }),
});

/**
 * Computes a deterministic offshore corsair hunting ground in open ocean near `port`.
 * When `isLand(lat, lon)` is supplied (from `land.json` coastline index), verifies both the zone
 * center and perimeter lie in open sea so patrol zones never spawn inland.
 */
export function computeCorsairPatrolZone(port, seed = '', isLand = null, kingName = null) {
  const baseLat = Number(port?.latitude);
  const baseLon = Number(port?.longitude);
  const hint = PORT_PATROL_HINTS[port?.id] ?? null;
  const h1 = charterHash(`patrol-brg|${port?.id ?? ''}|${seed}`);
  const h2 = charterHash(`patrol-dist|${port?.id ?? ''}|${seed}`);
  const h3 = charterHash(`patrol-ship|${port?.id ?? ''}|${seed}`);
  const baseBearing = hint
    ? hint.bearing
    : Number.isFinite(Number(port?.seawardBearing))
      ? Number(port.seawardBearing)
      : (baseLon > 40 ? 225 : baseLon < -50 ? 150 : 255);
  const preferredBearing = (baseBearing + (h1 - 0.5) * (hint ? 32 : 40) + 360) % 360;
  const distNm = Math.round(28 + h2 * 18); // 28..46 nm (~9..15 leagues) offshore
  const radiusNm = 18; // ~6 leagues radius

  let chosen = Number.isFinite(baseLat) && Number.isFinite(baseLon)
    ? charterOffsetLatLon(baseLat, baseLon, preferredBearing, distNm)
    : { lat: 38.45, lon: -9.85 };

  if (typeof isLand === 'function' && Number.isFinite(baseLat) && Number.isFinite(baseLon)) {
    const isClearSea = (cLat, cLon) => {
      if (isLand(cLat, cLon)) return false;
      for (const ang of [0, 90, 180, 270]) {
        const probe = charterOffsetLatLon(cLat, cLon, ang, 10);
        if (isLand(probe.lat, probe.lon)) return false;
      }
      return true;
    };
    const offsets = [0, 22, -22, 45, -45, 70, -70, 95, -95, 125, -125, 155, -155, 180];
    let found = false;
    for (const dTry of [distNm, distNm + 18, distNm + 36]) {
      for (const dAng of offsets) {
        const cand = charterOffsetLatLon(baseLat, baseLon, (preferredBearing + dAng + 360) % 360, dTry);
        if (isClearSea(cand.lat, cand.lon)) {
          chosen = cand;
          found = true;
          break;
        }
      }
      if (found) break;
    }
  }

  const shipPool = corsairShipsForPort(port);
  const shipBase = shipPool[Math.floor(h3 * shipPool.length) % shipPool.length];
  const fallbackBasin = Number.isFinite(baseLat) && Number.isFinite(baseLon)
    ? openOceanBasinName(baseLat, baseLon)
    : null;
  return {
    patrolLat: chosen.lat,
    patrolLon: chosen.lon,
    patrolRadiusNm: radiusNm,
    patrolLabel: hint?.label ?? (fallbackBasin && fallbackBasin !== 'Open Ocean'
      ? `${fallbackBasin} Approaches`
      : `Off ${port?.name ?? 'Harbour'} Approaches`),
    warrantShipName: kingName ? `${kingName}’s ${shipBase}` : shipBase,
    distanceNm: Number.isFinite(baseLat) && Number.isFinite(baseLon)
      ? Math.round(charterDistanceNm(baseLat, baseLon, chosen.lat, chosen.lon))
      : distNm,
  };
}

/**
 * Resolves the active physical navigation objective for any charter:
 * - Unfulfilled bounty -> offshore corsair patrol zone
 * - Claimable bounty -> issuing port
 * - Dispatch / Shortage / Blockade -> destination port
 */
export function charterActiveObjective(charter, ledger = null, portId = null) {
  if (!charter) return null;
  if (charter.kind === CHARTER_KINDS.BOUNTY) {
    if (!charter.readyToClaim && Number.isFinite(charter.patrolLat) && Number.isFinite(charter.patrolLon)) {
      return {
        lat: charter.patrolLat,
        lon: charter.patrolLon,
        name: charter.patrolLabel || `Off ${charter.issuerPortName || 'Coast'} Approaches`,
        isCorsairZone: true,
        radiusNm: charter.patrolRadiusNm || 18,
        action: 'Hunt',
        ready: false,
      };
    }
    if (Number.isFinite(charter.destinationLat) && Number.isFinite(charter.destinationLon)) {
      return {
        lat: charter.destinationLat,
        lon: charter.destinationLon,
        name: charter.issuerPortName || charter.destinationPortName || 'Harbour Master',
        isCorsairZone: false,
        radiusNm: 0,
        action: 'Claim',
        ready: Boolean(charter.readyToClaim),
      };
    }
    return null;
  }
  if (!Number.isFinite(charter.destinationLat) || !Number.isFinite(charter.destinationLon)) return null;
  const atDest = Boolean(portId && charter.destinationPortId === portId);
  if (charter.kind === CHARTER_KINDS.DISPATCH) {
    return {
      lat: charter.destinationLat,
      lon: charter.destinationLon,
      name: charter.destinationPortName || 'Destination',
      isCorsairZone: false,
      radiusNm: 0,
      action: atDest ? 'Deliver' : 'Sail',
      ready: atDest,
    };
  }
  const held = ledger?.cargo?.[charter.goodId] ?? 0;
  const need = Math.max(0, (charter.tonnes ?? 0) - (charter.deliveredTonnes ?? 0));
  return {
    lat: charter.destinationLat,
    lon: charter.destinationLon,
    name: charter.destinationPortName || 'Destination',
    isCorsairZone: false,
    radiusNm: 0,
    action: atDest && held >= need ? 'Deliver' : held >= need ? 'Sail' : 'Load',
    ready: atDest && held >= need,
  };
}

function charterDeadlineDays(distanceNm, speedKt = 4.2, minDays = 8) {
  const sailDays = distanceNm / Math.max(1, speedKt * 24);
  return Math.max(minDays, Math.ceil(sailDays * 2.1 + 5));
}

function charterAuthority(port, era) {
  if (port?.hasIndigenousSettlement && !port?.hasColonialPort) {
    return port.indigenousSettlement?.polityName || 'Indigenous Council';
  }
  const crown = String(port?.crown ?? '').toLowerCase();
  const lat = Number(port?.latitude), lon = Number(port?.longitude);
  const power = era?.powers?.[port?.crown] ?? null;
  // Unique historic metropolitan seats & sovereign factories
  if (port?.id === 'lisbon') return 'Casa da Índia';
  if (port?.id === 'seville' || port?.id === 'cadiz' || port?.id === 'sanlucar') return 'Casa de Contratación';
  if (port?.id === 'calicut') return 'Zamorin of Calicut';
  if (port?.id === 'macau') return 'Senado da Câmara de Macau';
  // Broad crown + maritime-theater authority rules (generalizes to any port in each realm)
  if (crown === 'venice') return 'Signoria di Venezia';
  if (crown === 'barbary') return port?.name ? `Divan of ${String(port.name).split(' · ')[0]}` : 'Corsair Divan';
  if (crown === 'ottoman') return 'Sublime Ottoman Porte';
  if (crown === 'swahili') return 'Swahili Sultanate Council';
  if (crown === 'japan' || (Number.isFinite(lon) && lon >= 126 && Number.isFinite(lat) && lat >= 28)) return 'Bugyō & Trade Factors';
  if (crown === 'portugal' && Number.isFinite(lon)) {
    if (lon > 40) return 'Estado da Índia';
    if (lon >= -26 && Number.isFinite(lat) && lat < 20) return 'Casa da Mina';
  }
  if (power) return `${power} Harbour Master`;
  return 'Harbour Master';
}

export function normalizeCharters(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((c) => c && typeof c === 'object' && typeof c.id === 'string' && typeof c.kind === 'string')
    .slice(0, CHARTER_MAX_ACTIVE)
    .map((c) => {
      const destLat = Number.isFinite(c.destinationLat) ? Number(c.destinationLat) : null;
      const destLon = Number.isFinite(c.destinationLon) ? Number(c.destinationLon) : null;
      let patrolLat = Number.isFinite(c.patrolLat) ? Number(c.patrolLat) : null;
      let patrolLon = Number.isFinite(c.patrolLon) ? Number(c.patrolLon) : null;
      let patrolRadiusNm = Number.isFinite(c.patrolRadiusNm) ? Math.max(8, Math.round(Number(c.patrolRadiusNm))) : 0;
      let patrolLabel = c.patrolLabel ? String(c.patrolLabel) : '';
      let warrantShipName = c.warrantShipName ? String(c.warrantShipName) : '';
      if (c.kind === CHARTER_KINDS.BOUNTY && (!Number.isFinite(patrolLat) || !Number.isFinite(patrolLon)) && Number.isFinite(destLat) && Number.isFinite(destLon)) {
        const zone = computeCorsairPatrolZone({ id: c.issuerPortId, name: c.issuerPortName || c.destinationPortName, latitude: destLat, longitude: destLon }, c.id);
        patrolLat = zone.patrolLat;
        patrolLon = zone.patrolLon;
        patrolRadiusNm = zone.patrolRadiusNm;
        patrolLabel = patrolLabel || zone.patrolLabel;
        warrantShipName = warrantShipName || zone.warrantShipName;
      }
      return {
        id: c.id,
        kind: c.kind,
        title: String(c.title ?? 'Port Charter'),
        summary: String(c.summary ?? ''),
        issuerPortId: String(c.issuerPortId ?? ''),
        issuerPortName: String(c.issuerPortName ?? ''),
        authority: String(c.authority ?? 'Harbour Master'),
        destinationPortId: c.destinationPortId ? String(c.destinationPortId) : null,
        destinationPortName: c.destinationPortName ? String(c.destinationPortName) : null,
        destinationLat: destLat,
        destinationLon: destLon,
        patrolLat,
        patrolLon,
        patrolRadiusNm,
        patrolLabel,
        warrantShipName,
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
        ...(c.takenShipName ? { takenShipName: String(c.takenShipName) } : {}),
        readyToClaim: Boolean(c.readyToClaim),
      };
    });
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
  isLand = null,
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
    // Food first for a hungry or besieged town; the list's order is the priority, not the era's goods order.
    const reliefIds = t.besieged ? ['fish', 'flour', 'ironware', 'cloth'] : ['fish', 'flour', 'wine', 'cloth'];
    const reliefGood = reliefIds.map((id) => seasonGoods.find((g) => g.id === id)).find(Boolean) ?? seasonGoods[0];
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
      summary: `Carry ${tonnes} t of ${good.name.toLowerCase()} to ${cand.port.name} (${charterLeagues(cand.distanceNm)} leagues) within ${days} days${petitionHook}.`,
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
      summary: `Carry ${who}${aboutText} to the factor at ${picked.port.name} (${charterLeagues(picked.distanceNm)} leagues) within ${days} days. Takes no hold space.`,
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

  // 4. Outlaw / Corsair Bounty (grounded in live W.banditCamps or regional sea raiders) with charted offshore patrol zone.
  const liveCamp = (Array.isArray(boardState?.camps) ? boardState.camps : []).find((c) => c && (c.king || c.members > 0)) ?? null;
  const kingName = liveCamp?.king ? String(liveCamp.king) : null;
  const bountyDays = 45;
  const bountyReward = liveCamp ? Math.min(600, 260 + Math.round((liveCamp.raids ?? 0) * 25 + (liveCamp.members ?? 10) * 6)) : 280;
  const patrol = computeCorsairPatrolZone(port, `${dayBucket}|${kingName || 'corsair'}`, isLand, kingName);
  const patrolLeagues = charterLeagues(patrol.distanceNm);
  offers.push({
    id: `bnt:${port.id}:${kingName || 'corsair'}:${dayBucket}`,
    kind: CHARTER_KINDS.BOUNTY,
    title: kingName ? `Warrant · ${kingName}’s Sea Raiders` : `Coastal Corsair Warrant`,
    summary: kingName
      ? `Outlaws under ${kingName} (${liveCamp.members ?? 'armed'} men) have been raiding ${patrol.patrolLabel} (~${patrolLeagues} leagues offshore). Hunt ${patrol.warrantShipName} in the charted patrol zone and report back for ${bountyReward} ${era.currency.plural}.`
      : `Hostile corsair ${patrol.warrantShipName} has been sighted ${patrol.patrolLabel} (~${patrolLeagues} leagues offshore). Sail into the red patrol zone on your chart, defeat or capture her, and return to ${authority}.`,
    issuerPortId: port.id,
    issuerPortName: port.name,
    authority,
    destinationPortId: port.id,
    destinationPortName: port.name,
    destinationLat: port.latitude,
    destinationLon: port.longitude,
    patrolLat: patrol.patrolLat,
    patrolLon: patrol.patrolLon,
    patrolRadiusNm: patrol.patrolRadiusNm,
    patrolLabel: patrol.patrolLabel,
    warrantShipName: patrol.warrantShipName,
    goodId: null,
    goodName: null,
    tonnes: 0,
    deliveredTonnes: 0,
    reward: bountyReward,
    acceptedAtMs: 0,
    deadlineMs: dateMs + bountyDays * CHARTER_DAY_MS,
    daysAllowed: bountyDays,
    distanceNm: patrol.distanceNm,
    sourceTag: kingName ? 'Bandit King warrant' : 'Admiralty warrant',
    targetName: patrol.warrantShipName,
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
        summary: `Long-haul venture: deliver ${tonnes} t of ${longGood.name.toLowerCase()} across ${charterLeagues(longCand.distanceNm)} leagues to ${longCand.port.name} within ${days} days.`,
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
  const semKey = charterSemanticKey(charter);
  if (ledger.charters.some((c) => c.id === charter.id || (semKey && charterSemanticKey(c) === semKey))) {
    return { ok: false, reason: 'already-active' };
  }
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

// Slack on a warrant's patrol radius for a prize taken at the end of a chase that ran out of the zone.
const BOUNTY_ZONE_SLACK = 1.25;

/**
 * One prize answers one warrant: the nearest open bounty whose patrol zone holds the place of capture.
 * A capture with no position answers the first open warrant; a warrant with no charted zone takes any capture.
 */
export function recordCharterCombatVictory(ledger, { shipName = 'Hostile sail', lat = NaN, lon = NaN } = {}) {
  if (!ledger || !Array.isArray(ledger.charters)) return [];
  const located = Number.isFinite(lat) && Number.isFinite(lon);
  let best = null, bestNm = Infinity;
  for (const c of ledger.charters) {
    if (c.kind !== CHARTER_KINDS.BOUNTY || c.readyToClaim) continue;
    const zoned = Number.isFinite(c.patrolLat) && Number.isFinite(c.patrolLon);
    if (!located || !zoned) {
      if (!best) best = c;
      continue;
    }
    const nm = charterDistanceNm(lat, lon, c.patrolLat, c.patrolLon);
    if (nm <= (c.patrolRadiusNm || 18) * BOUNTY_ZONE_SLACK && nm < bestNm) {
      best = c;
      bestNm = nm;
    }
  }
  if (!best) return [];
  best.readyToClaim = true;
  best.takenShipName = shipName || best.warrantShipName || best.targetName;
  return [best];
}

export function evaluateChartersOnArrival(ledger, { portId, dateMs }) {
  if (!ledger || !Array.isArray(ledger.charters) || !ledger.charters.length) {
    return { completed: [], expired: [], totalReward: 0 };
  }
  const completed = [], expired = [], remaining = [];
  let totalReward = 0;
  for (const c of ledger.charters) {
    if (hasCharterDeadline(c.deadlineMs) && Number.isFinite(dateMs) && dateMs > c.deadlineMs) {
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
  if (hasCharterDeadline(c.deadlineMs) && Number.isFinite(dateMs) && dateMs > c.deadlineMs) {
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
  const daysLeft = hasCharterDeadline(charter.deadlineMs) && Number.isFinite(dateMs)
    ? Math.max(0, Math.ceil((charter.deadlineMs - dateMs) / CHARTER_DAY_MS))
    : charter.daysAllowed;
  if (charter.kind === CHARTER_KINDS.BOUNTY) {
    if (charter.readyToClaim) {
      return `Prize taken — report to ${charter.issuerPortName || 'Harbour Master'} to claim (${daysLeft}d left)`;
    }
    const where = charter.patrolLabel ? `${charter.patrolLabel}` : 'charted patrol zone';
    const who = charter.warrantShipName || charter.targetName || 'hostile corsair';
    return `Hunt ${who} · ${where} · ${daysLeft}d left`;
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
