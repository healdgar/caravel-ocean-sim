// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Phase 2 career mechanics: Crown standing (5 Crowns), letters of marque & pardons,
// persistent multi-ship fleet consorts, shipyard refits & commission hulls,
// powder/shot economics, salvaged timber jury-rig repairs, intact prize bonuses,
// and uncharted coast foraging. Pure, deterministic, zero DOM/GPU dependencies.

export const CAREER_CROWNS = Object.freeze(['spain', 'portugal', 'england', 'france', 'netherlands', 'venice']);
export const FLEET_MAX_CONSORTS = 3;
export const FORAGE_COOLDOWN_DAYS = 7;

const CFS_DAY_MS = 86400000;
const cfsClamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const CFS_COLOR_TO_CROWN = Object.freeze({
  castile: 'spain',
  basque: 'spain',
  spain: 'spain',
  portugal: 'portugal',
  england: 'england',
  france: 'france',
  netherlands: 'netherlands',
  dutch: 'netherlands',
  venice: 'venice',
  venetian: 'venice',
});

export function crownFromShipColors(colors) {
  if (!colors) return null;
  const key = String(colors).toLowerCase();
  return CFS_COLOR_TO_CROWN[key] ?? null;
}

export function standingDefaults() {
  return { spain: 0, portugal: 0, england: 0, france: 0, netherlands: 0, venice: 0 };
}

export function normalizeStanding(raw) {
  const out = standingDefaults();
  if (!raw || typeof raw !== 'object') return out;
  for (const crown of CAREER_CROWNS) {
    const v = Number(raw[crown]);
    if (Number.isFinite(v)) out[crown] = Math.round(cfsClamp(v, -100, 100));
  }
  return out;
}

export function normalizeMarques(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const crown of CAREER_CROWNS) {
    if (raw[crown]) out[crown] = true;
  }
  return out;
}

export function standingTier(score = 0) {
  const s = Number.isFinite(score) ? score : 0;
  if (s >= 60) return { id: 'honoured', label: 'Honoured', buyMul: 0.92, sellMul: 1.06, hostile: false, tariffText: '−8% buy · +6% sell' };
  if (s >= 20) return { id: 'favoured', label: 'Favoured', buyMul: 0.96, sellMul: 1.03, hostile: false, tariffText: '−4% buy · +3% sell' };
  if (s > -30) return { id: 'neutral', label: 'Neutral', buyMul: 1.0, sellMul: 1.0, hostile: false, tariffText: 'Standard harbour dues' };
  if (s > -60) return { id: 'suspect', label: 'Suspect', buyMul: 1.10, sellMul: 0.92, hostile: false, tariffText: '+10% customs tariff' };
  return { id: 'hostile', label: 'Hostile', buyMul: 1.25, sellMul: 0.80, hostile: true, tariffText: 'Forts hostile · trade barred' };
}

export function adjustCrownStanding(ledger, crown, delta, reason = '') {
  if (!ledger || !crown || !CAREER_CROWNS.includes(crown) || !Number.isFinite(delta) || delta === 0) return null;
  ledger.standing = normalizeStanding(ledger.standing);
  const before = ledger.standing[crown];
  const after = Math.round(cfsClamp(before + delta, -100, 100));
  ledger.standing[crown] = after;
  return { crown, before, after, delta: after - before, reason, tier: standingTier(after) };
}

export function pardonQuote(ledger, crown) {
  if (!ledger || !crown || !CAREER_CROWNS.includes(crown)) return { needed: false, cost: 0, score: 0 };
  const score = normalizeStanding(ledger.standing)[crown];
  if (score >= -10) return { needed: false, cost: 0, score };
  const cost = Math.max(120, Math.round(Math.abs(score) * 7));
  return { needed: true, cost, score, targetScore: 0 };
}

export function letterOfMarqueQuote(ledger, crown) {
  if (!ledger || !crown || !CAREER_CROWNS.includes(crown)) return { held: false, eligible: false, cost: 350, score: 0 };
  const score = normalizeStanding(ledger.standing)[crown];
  const held = Boolean(ledger.marques?.[crown]);
  return { held, eligible: !held && score >= 10, cost: 350, score, minStanding: 10 };
}

export function isCrownHostile(ledger, crown) {
  if (!ledger || !crown || !CAREER_CROWNS.includes(crown)) return false;
  return standingTier(normalizeStanding(ledger.standing)[crown]).hostile;
}

export function shouldHunterKillerSpawn(ledger, regionCrown) {
  if (!ledger) return null;
  const st = normalizeStanding(ledger.standing);
  if (regionCrown && CAREER_CROWNS.includes(regionCrown) && st[regionCrown] <= -55) {
    return { crown: regionCrown, score: st[regionCrown] };
  }
  let worst = null;
  for (const c of CAREER_CROWNS) {
    if (st[c] <= -65 && (!worst || st[c] < worst.score)) worst = { crown: c, score: st[c] };
  }
  return worst;
}

// --- Ship Refits (yard improvements persisted on `career.refits`) ---

export const SHIP_REFITS = Object.freeze([
  Object.freeze({
    id: 'hull-sheathing',
    name: 'Copper & Tar Sheathing',
    desc: '−12% hull drag, +25% hull structural energy against roundshot and grounding.',
    cost: 420,
    days: 3,
    requiresYard: true,
    effects: Object.freeze({ dragMultiplier: 0.88, hullEnergyMultiplier: 1.25 }),
  }),
  Object.freeze({
    id: 'fine-canvas',
    name: 'Flemish Linen & Studding Sails',
    desc: '+12% sail drive in open reaches and trade winds.',
    cost: 380,
    days: 2,
    requiresYard: false,
    effects: Object.freeze({ sailDriveMultiplier: 1.12 }),
  }),
  Object.freeze({
    id: 'bronze-culverins',
    name: 'Cast Bronze Ordnance',
    desc: '+25% shot punch, +15% crew reload rate, +35% magazine powder & shot stowage.',
    cost: 620,
    days: 4,
    requiresYard: true,
    effects: Object.freeze({ firepowerMultiplier: 1.25, reloadMultiplier: 1.15, magazineMultiplier: 1.35 }),
  }),
  Object.freeze({
    id: 'expanded-hold',
    name: 'Bulkhead Stowing & Dunnage',
    desc: '+14 tonnes additional cargo capacity in the lower hold.',
    cost: 340,
    days: 2,
    requiresYard: false,
    effects: Object.freeze({ cargoBonusTonnes: 14 }),
  }),
  Object.freeze({
    id: 'sickbay-hammocks',
    name: 'Surgeon’s Berths & Lime Casks',
    desc: 'Slows scurvy onset by 15% and hastens shore & anchorage recovery.',
    cost: 290,
    days: 1,
    requiresYard: false,
    effects: Object.freeze({ medicineBonus: 0.15 }),
  }),
]);

export function normalizeRefits(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const def of SHIP_REFITS) {
    if (raw[def.id]) out[def.id] = true;
  }
  return out;
}

export function computeRefitBonuses(refits) {
  const active = normalizeRefits(refits);
  let dragMultiplier = 1;
  let hullEnergyMultiplier = 1;
  let sailDriveMultiplier = 1;
  let firepowerMultiplier = 1;
  let reloadMultiplier = 1;
  let magazineMultiplier = 1;
  let cargoBonusTonnes = 0;
  let medicineBonus = 0;
  const installed = [];
  for (const def of SHIP_REFITS) {
    if (!active[def.id]) continue;
    installed.push(def.id);
    const e = def.effects;
    if (e.dragMultiplier) dragMultiplier *= e.dragMultiplier;
    if (e.hullEnergyMultiplier) hullEnergyMultiplier *= e.hullEnergyMultiplier;
    if (e.sailDriveMultiplier) sailDriveMultiplier *= e.sailDriveMultiplier;
    if (e.firepowerMultiplier) firepowerMultiplier *= e.firepowerMultiplier;
    if (e.reloadMultiplier) reloadMultiplier *= e.reloadMultiplier;
    if (e.magazineMultiplier) magazineMultiplier *= e.magazineMultiplier;
    if (e.cargoBonusTonnes) cargoBonusTonnes += e.cargoBonusTonnes;
    if (e.medicineBonus) medicineBonus += e.medicineBonus;
  }
  return {
    installed,
    dragMultiplier: +dragMultiplier.toFixed(3),
    hullEnergyMultiplier: +hullEnergyMultiplier.toFixed(3),
    sailDriveMultiplier: +sailDriveMultiplier.toFixed(3),
    firepowerMultiplier: +firepowerMultiplier.toFixed(3),
    reloadMultiplier: +reloadMultiplier.toFixed(3),
    magazineMultiplier: +magazineMultiplier.toFixed(3),
    cargoBonusTonnes,
    medicineBonus: +medicineBonus.toFixed(3),
  };
}

export function applyRefitsToBoat(boat, refits) {
  if (!boat) return computeRefitBonuses(refits);
  const b = computeRefitBonuses(refits);
  boat.refitDragMultiplier = b.dragMultiplier;
  boat.refitSailDriveMultiplier = b.sailDriveMultiplier;
  boat.refitFirepowerMultiplier = b.firepowerMultiplier;
  boat.refitReloadMultiplier = b.reloadMultiplier;
  boat.refitMagazineMultiplier = b.magazineMultiplier;
  if (boat.damage && Number.isFinite(boat.damage.maxHullEnergy)) {
    if (!Number.isFinite(boat.damage.baseMaxHullEnergy)) {
      boat.damage.baseMaxHullEnergy = boat.damage.maxHullEnergy;
    }
    const nextMax = Math.round(boat.damage.baseMaxHullEnergy * b.hullEnergyMultiplier);
    if (nextMax > 0 && nextMax !== boat.damage.maxHullEnergy) {
      const frac = Number.isFinite(boat.damage.hullIntegrity) ? boat.damage.hullIntegrity : 1;
      boat.damage.maxHullEnergy = nextMax;
      boat.damage.hullDamageJoules = Math.max(0, (1 - frac) * nextMax);
    }
  }
  if (boat.magazine && Number.isFinite(boat.magazine.initialPowderKg)) {
    if (!Number.isFinite(boat.magazine.baseBarrelsTotal)) {
      boat.magazine.baseBarrelsTotal = boat.magazine.barrelsTotal;
      boat.magazine.baseInitialRounds = boat.magazine.initialRounds ? { ...boat.magazine.initialRounds } : null;
    }
    const nextBarrels = Math.round(boat.magazine.baseBarrelsTotal * b.magazineMultiplier);
    if (nextBarrels !== boat.magazine.barrelsTotal) {
      const addedBarrels = Math.max(0, nextBarrels - boat.magazine.barrelsTotal);
      boat.magazine.barrelsTotal = nextBarrels;
      boat.magazine.initialPowderKg = +(nextBarrels * (boat.magazine.barrelMassKg || 40.8)).toFixed(1);
      boat.magazine.powderKg = +(Math.min(boat.magazine.initialPowderKg, boat.magazine.powderKg + addedBarrels * (boat.magazine.barrelMassKg || 40.8))).toFixed(1);
      boat.magazine.barrelsRemaining = Math.ceil(boat.magazine.powderKg / (boat.magazine.barrelMassKg || 40.8));
      boat.magazine.powderFraction = boat.magazine.initialPowderKg > 0 ? +(boat.magazine.powderKg / boat.magazine.initialPowderKg).toFixed(4) : 0;
    }
    if (boat.magazine.baseInitialRounds && boat.magazine.initialRounds) {
      for (const k of ['round', 'hot', 'chain', 'grape']) {
        const nextCap = Math.round((boat.magazine.baseInitialRounds[k] ?? 0) * b.magazineMultiplier);
        const added = Math.max(0, nextCap - (boat.magazine.initialRounds[k] ?? 0));
        boat.magazine.initialRounds[k] = nextCap;
        if (boat.magazine.rounds && added > 0) boat.magazine.rounds[k] = Math.min(nextCap, (boat.magazine.rounds[k] ?? 0) + added);
      }
    }
  }
  return b;
}

// --- Persistent Multi-Ship Fleet (`career.fleet`) ---

export function normalizeFleet(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || !item.modelId) continue;
    const id = String(item.id || `consort-${out.length + 1}`);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: String(item.name || item.modelId),
      modelId: String(item.modelId),
      colors: item.colors ? String(item.colors) : null,
      hullIntegrity: Number.isFinite(item.hullIntegrity) ? cfsClamp(item.hullIntegrity, 0.15, 1) : 1,
      rigIntegrity: Number.isFinite(item.rigIntegrity) ? cfsClamp(item.rigIntegrity, 0.15, 1) : 1,
      order: item.order ? String(item.order) : 'escort',
      acquiredAtMs: Number.isFinite(item.acquiredAtMs) ? Number(item.acquiredAtMs) : 0,
    });
    if (out.length >= FLEET_MAX_CONSORTS) break;
  }
  return out;
}

export function addFleetConsort(ledger, entry) {
  if (!ledger || !entry?.modelId) return { ok: false, reason: 'invalid' };
  ledger.fleet = normalizeFleet(ledger.fleet);
  if (ledger.fleet.length >= FLEET_MAX_CONSORTS) return { ok: false, reason: 'fleet-full' };
  const id = String(entry.id || `consort-${Date.now().toString(36)}-${ledger.fleet.length + 1}`);
  const consort = {
    id,
    name: String(entry.name || entry.modelId),
    modelId: String(entry.modelId),
    colors: entry.colors ? String(entry.colors) : null,
    hullIntegrity: Number.isFinite(entry.hullIntegrity) ? cfsClamp(entry.hullIntegrity, 0.2, 1) : 1,
    rigIntegrity: Number.isFinite(entry.rigIntegrity) ? cfsClamp(entry.rigIntegrity, 0.2, 1) : 1,
    order: entry.order ? String(entry.order) : 'escort',
    acquiredAtMs: Number.isFinite(entry.acquiredAtMs) ? Number(entry.acquiredAtMs) : 0,
  };
  ledger.fleet.push(consort);
  return { ok: true, consort };
}

export function removeFleetConsort(ledger, consortId) {
  if (!ledger || !Array.isArray(ledger.fleet)) return null;
  const idx = ledger.fleet.findIndex((c) => c.id === consortId);
  if (idx < 0) return null;
  const [removed] = ledger.fleet.splice(idx, 1);
  return removed;
}

export function consortHullPrice(era, modelId, hullMassOf) {
  const listed = era?.ships?.find((s) => s.id === modelId);
  if (listed) return listed.price;
  const commission = COMMISSION_HULLS.find((s) => s.id === modelId);
  if (commission) return commission.price;
  const mass = typeof hullMassOf === 'function' ? Number(hullMassOf(modelId)) : 120000;
  return Math.max(400, Math.round(12 * ((Number.isFinite(mass) ? mass : 120000) / 1000)));
}

export function consortResaleValue(era, consort, hullMassOf) {
  const base = consortHullPrice(era, consort.modelId, hullMassOf);
  return Math.round(base * (0.45 + 0.35 * (consort.hullIntegrity ?? 1)));
}

export function fleetCargoBonus(ledger, capacityOf) {
  if (!ledger?.fleet?.length || typeof capacityOf !== 'function') return 0;
  let total = 0;
  for (const c of ledger.fleet) {
    total += Math.max(0, Math.round((Number(capacityOf(c.modelId)) || 0) * 0.75));
  }
  return total;
}

export function fleetWorth(era, ledger, hullMassOf) {
  if (!ledger?.fleet?.length) return 0;
  let total = 0;
  for (const c of ledger.fleet) total += consortResaleValue(era, c, hullMassOf);
  return total;
}

// Late-era / Admiralty commission hulls kept cleanly separate from base `shipOffers()` so existing era tests stay exact.
export const COMMISSION_HULLS = Object.freeze([
  Object.freeze({
    id: 'flying-cloud',
    name: 'Fast Galleon / Clipper Hull (Flying Cloud)',
    price: 18500,
    minStanding: 25,
    minWorth: 9000,
    requiresMajorPort: true,
    note: 'Commissioned ocean racer: extreme speed and 100 t hold.',
  }),
  Object.freeze({
    id: 'victory',
    name: 'First-Rate Ship of the Line (HMS Victory)',
    price: 56904,
    minStanding: 50,
    minWorth: 28000,
    requiresMajorPort: true,
    note: 'Admiralty flagship: 104 heavy guns and 100 t hold.',
  }),
]);

export function commissionShipOffers(era, port, { currentId, currentValue, hullIntegrity = 1, cargoTonnes = 0, standing = 0, worth = 0, capacityOf, works = null } = {}) {
  if (!port || (works ? !works.yard : port.tier === 'anchorage')) return [];
  const tradeIn = Math.round((currentValue ?? 0) * (0.45 + 0.35 * hullIntegrity));
  const major = port.tier === 'major' || Boolean(works?.yard);
  return COMMISSION_HULLS
    .filter((s) => s.id !== currentId && (!s.requiresMajorPort || major))
    .map((s) => {
      const cap = typeof capacityOf === 'function' ? capacityOf(s.id) : 100;
      const unlocked = standing >= s.minStanding || worth >= s.minWorth;
      const cost = Math.max(0, s.price - tradeIn);
      return {
        ...s,
        capacity: cap,
        tradeIn,
        cost,
        fits: cargoTonnes <= cap,
        unlocked,
        lockReason: unlocked ? null : `Requires Crown Standing ≥ ${s.minStanding} or Worth ≥ ${s.minWorth.toLocaleString('en-US')}`,
      };
    });
}

// --- Ordnance Economics, Intact Prize Bonus & Timber Salvage ---

export function ordnanceQuote(magazine) {
  if (!magazine || !(magazine.initialPowderKg > 0)) {
    return { needed: false, cost: 0, powderMissingKg: 0, barrelsMissing: 0, shotsMissing: 0, missingRounds: { round: 0, hot: 0, chain: 0, grape: 0 } };
  }
  const barrelMass = magazine.barrelMassKg || 40.8;
  const powderMissingKg = Math.max(0, +(magazine.initialPowderKg - (magazine.powderKg ?? 0)).toFixed(1));
  const barrelsMissing = powderMissingKg > 1 ? Math.ceil(powderMissingKg / barrelMass) : 0;
  const missingRounds = { round: 0, hot: 0, chain: 0, grape: 0 };
  let shotsMissing = 0;
  let shotCost = 0;
  const unitPrices = { round: 1.0, chain: 2.0, grape: 1.8, hot: 2.5 };
  for (const k of ['round', 'hot', 'chain', 'grape']) {
    const cap = magazine.initialRounds?.[k] ?? 0;
    const have = magazine.rounds?.[k] ?? cap;
    const diff = Math.max(0, cap - have);
    missingRounds[k] = diff;
    shotsMissing += diff;
    shotCost += diff * unitPrices[k];
  }
  const explodedPenalty = magazine.exploded ? 120 : 0;
  const cost = Math.ceil(barrelsMissing * 4 + shotCost + explodedPenalty);
  return {
    needed: cost > 0 && (barrelsMissing > 0 || shotsMissing > 0 || Boolean(magazine.exploded)),
    cost,
    powderMissingKg,
    barrelsMissing,
    shotsMissing,
    missingRounds,
  };
}

export function partialOrdnanceQuote(magazine, purse = 0) {
  const full = ordnanceQuote(magazine);
  if (!full.needed) return { ...full, affordable: false, partial: false, pay: 0, frac: 0 };
  const avail = Math.max(0, Math.floor(purse));
  if (avail >= full.cost) return { ...full, affordable: true, partial: false, pay: full.cost, frac: 1 };
  if (avail < 4) return { ...full, affordable: false, partial: false, pay: 0, frac: 0 };
  const frac = cfsClamp(avail / Math.max(1, full.cost), 0.1, 0.99);
  return { ...full, affordable: true, partial: true, pay: avail, frac };
}

export function applyOrdnanceResupply(magazine, frac = 1) {
  if (!magazine || !(frac > 0)) return false;
  const f = cfsClamp(frac, 0, 1);
  if (f >= 0.999) {
    magazine.powderKg = magazine.initialPowderKg;
    magazine.exploded = false;
    magazine.deflagrated = false;
    magazine.detonationCause = null;
    if (magazine.rounds && magazine.initialRounds) {
      for (const k of ['round', 'hot', 'chain', 'grape']) magazine.rounds[k] = magazine.initialRounds[k] ?? 0;
    }
  } else {
    magazine.powderKg = +Math.min(magazine.initialPowderKg, (magazine.powderKg ?? 0) + (magazine.initialPowderKg - (magazine.powderKg ?? 0)) * f).toFixed(1);
    if (magazine.rounds && magazine.initialRounds) {
      for (const k of ['round', 'hot', 'chain', 'grape']) {
        const cap = magazine.initialRounds[k] ?? 0;
        const have = magazine.rounds[k] ?? cap;
        magazine.rounds[k] = Math.min(cap, have + Math.ceil((cap - have) * f));
      }
    }
  }
  magazine.powderFraction = magazine.initialPowderKg > 0 ? +(magazine.powderKg / magazine.initialPowderKg).toFixed(4) : 0;
  magazine.barrelsRemaining = Math.ceil(magazine.powderKg / (magazine.barrelMassKg || 40.8));
  return true;
}

export function prizeIntegrityBonus(baseCoin, hullIntegrity = 1) {
  const h = cfsClamp(Number.isFinite(hullIntegrity) ? hullIntegrity : 1, 0, 1);
  // Intact captures (>= 85% hull) earn up to +50% prize premium; shattered wrecks (< 35%) earn base coin only.
  const mul = h <= 0.35 ? 1 : 1 + Math.min(0.5, ((h - 0.35) / 0.50) * 0.5);
  return { total: Math.round(baseCoin * mul), bonus: Math.round(baseCoin * (mul - 1)), multiplier: +mul.toFixed(2) };
}

export function salvageRepairQuote(boat) {
  const timber = Math.max(0, Math.floor(boat?.rawMaterialsTonnes ?? 0));
  const hull = boat?.damage?.hullIntegrity ?? 1;
  const rig = boat?.damage?.rigIntegrity ?? 1;
  const holes = boat?.damage?.holes?.length ?? 0;
  const needed = hull < 0.85 || rig < 0.85 || holes > 0;
  const timberCost = 2;
  return {
    timber,
    timberCost,
    needed,
    canRepair: needed && timber >= timberCost,
    targetHull: Math.min(0.85, +(hull + 0.22).toFixed(2)),
    targetRig: Math.min(0.85, +(rig + 0.25).toFixed(2)),
  };
}

// --- Uncharted Coast Foraging ---

export function forageSiteKey(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return '0.00,0.00';
  const rLat = Math.round(lat * 4) / 4;
  const rLon = Math.round(lon * 4) / 4;
  return `${rLat.toFixed(2)},${rLon.toFixed(2)}`;
}

export function normalizeForageLog(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  const entries = Object.entries(raw).filter(([, v]) => Number.isFinite(v)).slice(-32);
  for (const [k, v] of entries) out[String(k)] = Number(v);
  return out;
}

export function canForageAtSite(ledger, lat, lon, dateMs) {
  const key = forageSiteKey(lat, lon);
  const lastMs = ledger?.forageLog?.[key];
  if (!Number.isFinite(lastMs) || !Number.isFinite(dateMs)) return { ok: true, key, waitDays: 0 };
  const elapsedDays = (dateMs - lastMs) / CFS_DAY_MS;
  if (elapsedDays >= FORAGE_COOLDOWN_DAYS || elapsedDays < 0) return { ok: true, key, waitDays: 0 };
  return { ok: false, key, waitDays: Math.ceil(FORAGE_COOLDOWN_DAYS - elapsedDays) };
}

export function computeForageYield({ climate = 'temperate', latitude = 35, mateBonuses = null, action = 'provisions' } = {}) {
  const c = String(climate || '').toLowerCase();
  const absLat = Math.abs(Number(latitude) || 35);
  const isTropical = /tropic|equator|caribbean|monsoon|subtrop/.test(c) || absLat < 24;
  const isArid = /arid|desert|steppe|dry/.test(c);
  const isPolar = /polar|tundra|subarctic|arctic/.test(c) || absLat > 60;
  const medBoost = 1 + Math.max(0, 1 - (Number(mateBonuses?.medicineFactor) || 1)) * 1.4;
  const seamBoost = 1 + (Number(mateBonuses?.seamanshipBonus) || 0) * 1.5;

  if (action === 'careen') {
    const timberGain = isArid || isPolar ? 2 : isTropical ? 4 : 5;
    return {
      action: 'careen',
      days: 1.0,
      timberGain: Math.round(timberGain * seamBoost),
      minHull: 0.80,
      minRig: 0.85,
      waterDays: isArid ? 2 : 5,
      foodDays: 0,
      healthGain: 0.05,
      moraleGain: 0.06,
      curesScurvy: false,
      label: isArid ? 'Driftwood & dry beach careen' : isTropical ? 'Hardwood timber & cove careen' : 'Pine spars & tidal careen',
    };
  }

  const waterDays = Math.round((isArid ? 7 : isPolar ? 10 : isTropical ? 20 : 16) * medBoost);
  const foodDays = Math.round((isArid ? 4 : isPolar ? 6 : isTropical ? 15 : 10) * medBoost);
  const healthGain = +(cfsClamp((isTropical ? 0.26 : isArid ? 0.10 : 0.18) * medBoost, 0.08, 0.35)).toFixed(2);
  const moraleGain = +(isTropical ? 0.14 : isArid ? 0.06 : 0.10);
  const flavor = isTropical
    ? 'Fresh stream water, wild citrus, and coastal greens — scurvy abates.'
    : isArid
      ? 'Brackish spring water and dry scrub forage gathered along the shore.'
      : isPolar
        ? 'Meltwater streams, seabird eggs, and scurvy-grass gathered along the strand.'
        : 'Clear coastal springs, shellfish, and wild herbs brought aboard.';
  return {
    action: 'provisions',
    days: 0.5,
    timberGain: 0,
    waterDays,
    foodDays,
    healthGain,
    moraleGain,
    curesScurvy: !isArid,
    label: flavor,
  };
}
