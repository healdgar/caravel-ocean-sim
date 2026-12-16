// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// A ship's business in port: applies the trade rules to the live vessel and voyage, and
// saves the ledger after every change. The game passes in whatever touches rendering.
import {
  ensureCareerLedger, goodsInSeason, marketQuote, buyGood, sellGood, cargoLoad, wagesQuote, payWages, payPilot,
  provisionQuote, partialProvisionQuote, crewQuote, partialCrewQuote,
  setBoardMarket, getBoardMarket,
  hullValue, repairQuote, partialRepairQuote, shipOffers, careerWorth, careerEnding, CAREER_FOOD_DAYS_LIMIT, CAREER_WATER_DAYS_LIMIT, YARD_MIN_TIER,
} from './career-trade.js';
import {
  CHARTER_MAX_ACTIVE, generatePortCharters, normalizeCharters, acceptCharter,
  abandonCharter, deliverCharterAtPort, evaluateChartersOnArrival,
  recordCharterCombatVictory, charterProgressLabel, charterActiveObjective,
} from './career-charters.js';
import {
  CAREER_CROWNS, FLEET_MAX_CONSORTS, standingTier, adjustCrownStanding, pardonQuote,
  letterOfMarqueQuote, isCrownHostile, SHIP_REFITS, normalizeRefits, computeRefitBonuses,
  applyRefitsToBoat, normalizeFleet, addFleetConsort, removeFleetConsort,
  consortResaleValue, fleetCargoBonus, commissionShipOffers,
  partialOrdnanceQuote, applyOrdnanceResupply, salvageRepairQuote,
  canForageAtSite, computeForageYield, normalizeStanding, normalizeMarques, normalizeForageLog,
} from './career-fleet-standing.js';
import { firstMateBonuses } from './first-mate.js';
import { repairVessel } from './vessel-damage.js';
import { DEFAULT_DEPARTURE, voyageDateInEra } from './voyage/passage.js';
import {
  buildCaptainGenome, captainAgeAt, createHeirFromCaptain, genomeToHex, hexToGenome,
  normalizeCaptainProfile, normalizeDynasty,
} from './captain-profile.js';

const WAGES_MORALE_GAIN = 0.1;

export function createCareerPort({
  era, store, boat, getVoyage, getCompany, getPort, getWorks = () => null,
  getMate = () => null, getPorts = () => [], getBoardState = () => null, isLand = null,
  capacityOf, hullMassOf, saveVoyage = () => {}, passDays = () => {},
  onPutToSea = () => {}, onRepaired = () => {}, onCrewRestored = () => {},
  onShipBought = () => {}, onRetired = () => {}, onBoardTrade = () => {}, onCharterEvent = () => {},
  onStandingChanged = () => {}, onRefitBought = () => {}, onFleetChanged = () => {},
  onOrdnanceResupplied = () => {}, onForaged = () => {},
  onCaptainProfileChanged = () => {}, onHeirSucceeded = () => {},
}) {
  let ledger = null;
  let cachedBoardState = null;
  const boardMarkets = Object.create(null);
  // The voyage keeps its own date inside the era (normaliseVoyageEra); only a ship with no voyage needs a date lent to her.
  const dateMs = () => {
    const raw = getVoyage()?.dateMs;
    return voyageDateInEra(raw) ? raw : DEFAULT_DEPARTURE.dateMs;
  };
  const load = () => {
    ledger ??= ensureCareerLedger(store.read()?.career ?? {}, era, dateMs());
    ledger.charters = normalizeCharters(ledger.charters);
    ledger.fleet = normalizeFleet(ledger.fleet);
    ledger.refits = normalizeRefits(ledger.refits);
    ledger.standing = normalizeStanding(ledger.standing);
    ledger.marques = normalizeMarques(ledger.marques);
    ledger.forageLog = normalizeForageLog(ledger.forageLog);
    ledger.captainProfile = normalizeCaptainProfile(ledger.captainProfile, dateMs());
    ledger.dynasty = normalizeDynasty(ledger.dynasty);
    for (const [portId, snapshot] of Object.entries(boardMarkets)) setBoardMarket(ledger, portId, snapshot);
    return ledger;
  };
  const save = () => {
    const voyage = getVoyage();
    // Business done in port is worth keeping, even before a course has been laid.
    if (voyage) voyage.keepSaved = true;
    store.write({ career: ledger });
    saveVoyage();
  };
  const year = () => new Date(dateMs()).getUTCFullYear();
  const casualties = () => boat.damage?.crewCasualties;
  const hands = () => casualties()?.able ?? 0;
  const capacity = () => {
    const current = load();
    return capacityOf(boat.modelId) + computeRefitBonuses(current.refits).cargoBonusTonnes + fleetCargoBonus(current, capacityOf);
  };
  const syncFlagshipCapacity = (current) => {
    if (!boat) return;
    const baseCap = Number(capacityOf(boat.modelId)) || 28;
    const bonus = computeRefitBonuses(current?.refits).cargoBonusTonnes || 0;
    boat.cargoCapacityTonnes = Math.max(12, baseCap + bonus);
  };
  const value = () => hullValue(era, boat.modelId, hullMassOf(boat.modelId));
  const goodById = (id) => goodsInSeason(era, year()).find((g) => g.id === id);
  const stowCargo = (delta) => { boat.cargoTonnes = Math.max(0, (boat.cargoTonnes ?? 0) + delta); };
  const mateTradeBonus = () => firstMateBonuses(getMate()).tradeBonus;
  const portHasYard = (port, works, need = 'builds') => (works ? Boolean(works.yard?.[need]) : (port?.baseTier ?? 2) >= YARD_MIN_TIER);
  const portStandingInfo = (current, port) => {
    const crown = port?.crown && CAREER_CROWNS.includes(port.crown) ? port.crown : null;
    const score = crown ? (current.standing?.[crown] ?? 0) : 0;
    const tier = standingTier(score);
    return {
      crown,
      crownName: crown ? (era.powers[crown] ?? crown) : null,
      score,
      tier,
      hostile: Boolean(crown && tier.hostile),
      pardon: crown ? pardonQuote(current, crown) : { needed: false, cost: 0, score: 0 },
      marque: crown ? letterOfMarqueQuote(current, crown) : { held: false, eligible: false, cost: 350, score: 0 },
    };
  };
  const charterSemanticKey = (c) => {
    if (!c) return '';
    if (c.kind === 'bounty') return `bounty|${c.issuerPortId ?? ''}`;
    return `${c.kind ?? ''}|${c.destinationPortId ?? ''}|${c.goodId ?? ''}`;
  };
  const currentOffers = (port) => {
    if (!port) return [];
    const current = load();
    const bState = cachedBoardState ?? getBoardState();
    const raw = generatePortCharters({
      port,
      year: year(),
      dateMs: dateMs(),
      ports: getPorts(),
      era,
      ledger: current,
      boardState: bState,
      intelLedger: current.intelLedger,
      capacity: capacity(),
      isLand,
    });
    const active = current.charters ?? [];
    const activeIds = new Set(active.map((c) => c.id));
    const activeKeys = new Set(active.map(charterSemanticKey).filter(Boolean));
    const seenOfferKeys = new Set();
    return raw.filter((c) => {
      if (activeIds.has(c.id)) return false;
      const key = charterSemanticKey(c);
      if (key && (activeKeys.has(key) || seenOfferKeys.has(key))) return false;
      if (key) seenOfferKeys.add(key);
      return true;
    });
  };

  return {
    era,
    get ledger() { return load(); },
    get here() { return getPort(); },
    // A new life in the same tab starts from whatever the save now says.
    reset() { ledger = null; cachedBoardState = null; },
    get purse() { return load().purse; },
    getCaptainProfile() { return load().captainProfile; },
    getDynasty() { return load().dynasty; },
    setCaptainProfile(patch) {
      const current = load();
      const prev = current.captainProfile;
      const mergedRaw = { ...prev, ...(patch ?? {}) };
      const resetBaseGenome = patch?.ancestry != null && patch.ancestry !== prev.ancestry
        || (Number.isInteger(patch?.seed) && patch.seed !== prev.seed);
      const baseGenome = resetBaseGenome ? null : hexToGenome(prev.genomeHex);
      if (patch?.genomeHex && /^[0-9a-fA-F]{128}$/.test(patch.genomeHex)) {
        mergedRaw.genomeHex = patch.genomeHex;
      } else {
        const nextPre = normalizeCaptainProfile({ ...mergedRaw, genomeHex: '' }, dateMs());
        mergedRaw.genomeHex = genomeToHex(buildCaptainGenome(nextPre, baseGenome));
      }
      const next = normalizeCaptainProfile(mergedRaw, dateMs());
      current.captainProfile = next;
      save();
      onCaptainProfileChanged(next);
      return next;
    },
    passHelmToHeir({ heirName = null, heirSex = null, spouseAncestry = null, seed = null } = {}) {
      const port = getPort();
      const current = load();
      const nowMs = dateMs();
      const worth = careerWorth(era, current, { value: value(), hullIntegrity: boat.damage?.hullIntegrity ?? 1, hullMassOf });
      const res = createHeirFromCaptain(current.captainProfile, {
        dateMs: nowMs,
        heirName,
        heirSex,
        spouseAncestry,
        dynasty: current.dynasty,
        portName: port?.name ?? 'Lisbon',
        worth,
        portsVisited: current.portsVisited?.length ?? 1,
        prizesTaken: current.prizesTaken ?? 0,
        seed,
      });
      passDays(Math.round(res.yearsPassed * 365.2425));
      current.captainProfile = res.heirProfile;
      current.dynasty = res.dynasty;
      current.wagesPaidMs = dateMs();
      save();
      onCaptainProfileChanged(res.heirProfile);
      const out = { ok: true, ...res, heir: res.heirProfile, heirAge: Math.round(captainAgeAt(res.heirProfile, dateMs())), port };
      onHeirSucceeded(out);
      return out;
    },
    // Coin that comes aboard at sea, such as a prize's strongbox.
    earn(amount, { prize = false } = {}) {
      load().purse += amount;
      if (prize) ledger.prizesTaken += 1;
      save();
    },
    // Signing advance paid from the chest to a newly engaged First Mate's household.
    paySigningAdvance(amount) {
      const cost = Math.max(0, Math.round(Number(amount) || 0));
      const current = load();
      if (cost <= 0) return { ok: true, paid: 0, purse: current.purse };
      if (current.purse < cost) return { ok: false, reason: 'short-purse', cost, purse: current.purse };
      current.purse -= cost;
      save();
      return { ok: true, paid: cost, purse: current.purse };
    },
    // Record overseas market rumours heard from merchants, taverners, and mariners ashore.
    recordTradeRumors(rumors = []) {
      if (!Array.isArray(rumors) || !rumors.length) return [];
      const current = load();
      current.intelLedger ??= { lastDepartedPortId: null, ports: {}, seaRumors: [] };
      const list = Array.isArray(current.intelLedger.tradeRumors) ? [...current.intelLedger.tradeRumors] : [];
      const nowMs = dateMs();
      let changed = false;
      for (const r of rumors) {
        if (!r || !r.goodId || !r.destPortName) continue;
        const id = String(r.id || `rumor:${r.originPortId ?? ''}:${r.destPortId ?? ''}:${r.goodId}`);
        const entry = {
          id,
          originPortId: r.originPortId ?? null,
          destPortId: r.destPortId ?? null,
          destPortName: String(r.destPortName),
          goodId: String(r.goodId),
          goodName: String(r.goodName ?? r.goodId),
          localBuy: Number(r.localBuy) || 0,
          destSell: Number(r.destSell) || 0,
          spread: Number(r.spread) || 0,
          leagues: Number(r.leagues) || 0,
          hintTag: String(r.hintTag || `Rumour: ${r.destPortName} pays ~${Math.round(Number(r.destSell) || 0)}`),
          heardAtMs: nowMs,
        };
        const idx = list.findIndex((x) => x.id === id);
        if (idx >= 0) list[idx] = entry;
        else list.push(entry);
        changed = true;
      }
      if (changed) {
        current.intelLedger.tradeRumors = list.slice(-12);
        save();
      }
      return current.intelLedger.tradeRumors ?? [];
    },
    setBoardState(state) {
      cachedBoardState = state ?? null;
    },
    adjustStanding(crown, delta, reason = '') {
      const current = load();
      const res = adjustCrownStanding(current, crown, delta, reason);
      if (res && res.delta !== 0) {
        save();
        onStandingChanged(res);
      }
      return res;
    },
    recordVisit(port) {
      const current = load();
      let changed = false;
      if (!current.portsVisited.includes(port.id)) { current.portsVisited.push(port.id); changed = true; }
      const evalRes = evaluateChartersOnArrival(current, { portId: port.id, dateMs: dateMs() });
      if (evalRes.completed.length || evalRes.expired.length) {
        changed = true;
        for (const c of evalRes.completed) {
          if (port.crown && CAREER_CROWNS.includes(port.crown)) {
            const stRes = adjustCrownStanding(current, port.crown, c.kind === 'blockade' ? 12 : 8, `Fulfilled ${c.title}`);
            if (stRes?.delta) onStandingChanged(stRes);
          }
          onCharterEvent({ kind: 'completed', charter: c, payout: c.payout });
        }
        for (const c of evalRes.expired) onCharterEvent({ kind: 'expired', charter: c });
      }
      if (changed) save();
      return evalRes;
    },
    recordCombatVictory(info = {}) {
      const current = load();
      const updated = recordCharterCombatVictory(current, info);
      if (updated.length) {
        save();
        for (const c of updated) onCharterEvent({ kind: 'bounty-ready', charter: c });
      }
      return updated;
    },
    acceptCharter(charterId) {
      const port = getPort();
      if (!port) return { ok: false, reason: 'no-port' };
      const offer = currentOffers(port).find((c) => c.id === charterId);
      if (!offer) return { ok: false, reason: 'not-found' };
      const res = acceptCharter(load(), offer, dateMs());
      if (res.ok) {
        save();
        onCharterEvent({ kind: 'accepted', charter: res.charter });
      }
      return res;
    },
    abandonCharter(charterId) {
      const current = load();
      const target = (current.charters ?? []).find((c) => c.id === charterId) ?? null;
      const ok = abandonCharter(current, charterId);
      if (ok) {
        save();
        if (target) onCharterEvent({ kind: 'abandoned', charter: target });
      }
      return ok;
    },
    deliverCharter(charterId) {
      const port = getPort();
      if (!port) return { ok: false, reason: 'no-port' };
      const current = load();
      const st = portStandingInfo(current, port);
      const active = (current.charters ?? []).find((c) => c.id === charterId);
      let sellPrice = 0;
      if (active?.goodId) {
        const good = goodById(active.goodId) ?? era.goods.find((g) => g.id === active.goodId);
        if (good) sellPrice = marketQuote(era, current, port, good, dateMs(), { tradeBonus: mateTradeBonus(), standingBuyMul: st.tier.buyMul, standingSellMul: st.tier.sellMul }).sell;
      }
      const res = deliverCharterAtPort(current, charterId, {
        portId: port.id,
        dateMs: dateMs(),
        sellPricePerTonne: sellPrice,
        stowCargo,
      });
      if (res.ok || res.reason === 'expired') {
        if (res.ok && active?.goodId && !(current.cargo?.[active.goodId] > 0) && current.cargoCost) {
          delete current.cargoCost[active.goodId];
        }
        if (res.ok && port.crown && CAREER_CROWNS.includes(port.crown)) {
          const bonus = res.charter?.kind === 'bounty' || res.charter?.kind === 'blockade' ? 12 : 8;
          const stRes = adjustCrownStanding(current, port.crown, bonus, `Delivered ${res.charter?.title ?? 'charter'}`);
          if (stRes?.delta) onStandingChanged(stRes);
        }
        save();
        if (res.ok) onCharterEvent({ kind: 'completed', charter: res.charter, payout: res.payout });
        else onCharterEvent({ kind: 'expired', charter: res.charter });
      }
      return res;
    },
    view() {
      const port = getPort();
      if (!port) return null;
      const current = load();
      const date = dateMs(), voyage = getVoyage(), damage = boat.damage, works = getWorks();
      const mate = getMate(), mateBonuses = firstMateBonuses(mate), tradeBonus = mateBonuses.tradeBonus;
      const st = portStandingInfo(current, port);
      const timberTonnes = Math.max(0, Math.floor(boat.rawMaterialsTonnes ?? 0));
      const baseRepair = partialRepairQuote(port, value(), damage, current.purse, works);
      // Salvaged timber aboard offsets up to 30% of yard repair costs (15% per tonne, max 2 t).
      const salvageUsed = baseRepair.needed && timberTonnes > 0 ? Math.min(2, timberTonnes) : 0;
      const discountedCost = salvageUsed > 0 ? Math.max(1, Math.round(baseRepair.cost * (1 - salvageUsed * 0.15))) : baseRepair.cost;
      const repair = salvageUsed > 0
        ? {
            ...baseRepair,
            cost: discountedCost,
            pay: Math.min(discountedCost, current.purse >= discountedCost ? discountedCost : Math.floor(current.purse)),
            affordable: current.purse >= discountedCost || (baseRepair.partial && current.purse / Math.max(1, discountedCost) >= 0.05),
            partial: current.purse < discountedCost,
            frac: current.purse >= discountedCost ? 1 : Math.min(1, Math.floor(current.purse) / Math.max(1, discountedCost)),
            salvageTimberUsed: salvageUsed,
            salvageSavings: Math.max(0, baseRepair.cost - discountedCost),
          }
        : { ...baseRepair, salvageTimberUsed: 0, salvageSavings: 0 };
      const wages = wagesQuote(era, current, hands(), date);
      const stores = partialProvisionQuote(era, voyage?.provisions, hands(), current.purse);
      const crew = partialCrewQuote(era, casualties(), current.purse);
      const ordnance = partialOrdnanceQuote(boat.magazine, current.purse);
      const salvage = salvageRepairQuote(boat);
      const tradeRumors = Array.isArray(current.intelLedger?.tradeRumors) ? current.intelLedger.tradeRumors : [];
      const rumorByGood = new Map();
      for (const r of tradeRumors) {
        if (!r?.goodId) continue;
        if (r.originPortId && r.originPortId !== port.id) continue;
        const prev = rumorByGood.get(r.goodId);
        if (!prev || (r.spread ?? 0) > (prev.spread ?? 0)) rumorByGood.set(r.goodId, r);
      }
      const goods = goodsInSeason(era, year()).map((good) => {
        const q = marketQuote(era, current, port, good, date, {
          tradeBonus,
          standingBuyMul: st.tier.buyMul,
          standingSellMul: st.tier.sellMul,
        });
        const rum = rumorByGood.get(good.id) ?? null;
        const avgCost = q.held > 0 && Number.isFinite(current.cargoCost?.[good.id]) && current.cargoCost[good.id] > 0
          ? Math.round(current.cargoCost[good.id])
          : null;
        const unitProfit = avgCost != null ? (q.sell - avgCost) : null;
        const totalProfit = unitProfit != null ? Math.round(unitProfit * q.held) : null;
        return {
          ...q,
          ...(rum ? { rumorHint: rum.hintTag, rumorDest: rum.destPortName } : {}),
          ...(avgCost != null ? { avgCost, unitProfit, totalProfit } : {}),
        };
      });
      const marketClosed = Boolean(getBoardMarket(current, port.id)?.closed) || st.hostile;
      const marketClosedReason = st.hostile
        ? `Hostile standing with ${st.crownName} (${st.score}) — merchants and customs are barred until you purchase a Crown pardon.`
        : Boolean(getBoardMarket(current, port.id)?.closed)
          ? 'Market closed to trade — siege or quarantine in force. No buying or selling until the gates reopen.'
          : null;
      const activeCharters = (current.charters ?? []).map((c) => {
        const held = c.goodId ? (current.cargo?.[c.goodId] ?? 0) : 0;
        const need = Math.max(0, (c.tonnes ?? 0) - (c.deliveredTonnes ?? 0));
        const canDeliver = (c.kind === 'bounty' && c.readyToClaim)
          || (c.kind === 'dispatch' && c.destinationPortId === port.id)
          || ((c.kind === 'shortage' || c.kind === 'blockade') && c.destinationPortId === port.id && held >= need);
        return {
          ...c,
          canDeliver,
          objective: charterActiveObjective(c, current, port.id),
          progressLabel: charterProgressLabel(c, current, port.id, date),
        };
      });
      const worth = careerWorth(era, current, { value: value(), hullIntegrity: damage?.hullIntegrity ?? 1, hullMassOf });
      const canCareen = portHasYard(port, works, 'careens');
      const canBuild = portHasYard(port, works, 'builds');
      const refitBonuses = computeRefitBonuses(current.refits);
      syncFlagshipCapacity(current);
      const refits = SHIP_REFITS.map((def) => ({
        ...def,
        installed: Boolean(current.refits?.[def.id]),
        available: !def.requiresYard || canCareen,
      }));
      const consorts = current.fleet.map((c) => ({
        ...c,
        resale: consortResaleValue(era, c, hullMassOf),
        cargoBonus: Math.max(0, Math.round((Number(capacityOf(c.modelId)) || 0) * 0.75)),
      }));
      const consortOffers = canBuild
        ? era.ships.map((s) => ({
            id: s.id,
            name: s.name,
            price: s.price,
            cargoBonus: Math.max(0, Math.round((Number(capacityOf(s.id)) || 0) * 0.75)),
          }))
        : [];
      const commissions = commissionShipOffers(era, port, {
        currentId: boat.modelId,
        currentValue: value(),
        hullIntegrity: damage?.hullIntegrity ?? 1,
        cargoTonnes: cargoLoad(current),
        standing: st.score,
        worth,
        capacityOf,
        works,
      });
      const ships = shipOffers(era, port, { currentId: boat.modelId, currentValue: value(), hullIntegrity: damage?.hullIntegrity ?? 1, cargoTonnes: cargoLoad(current), capacityOf, works });
      // Compute the player's next aspirational Ship / Refit / Squadron Milestone so Market & Shipyard
      // always connect today's trade run straight to the next exciting hull or fleet upgrade.
      const nextMilestone = (() => {
        const purse = current.purse;
        const nextRefit = refits.filter((r) => !r.installed && r.available).sort((a, b) => a.cost - b.cost)[0] ?? null;
        const nextShip = ships.filter((s) => s.fits && s.cost > 0).sort((a, b) => a.cost - b.cost)[0] ?? null;
        const nextConsort = consorts.length < FLEET_MAX_CONSORTS
          ? (consortOffers.slice().sort((a, b) => a.price - b.price)[0] ?? null)
          : null;
        const nextComm = commissions.filter((s) => s.fits).sort((a, b) => a.cost - b.cost)[0] ?? null;
        const pick = (kind, title, cost, sectionId, detail) => {
          const remaining = Math.max(0, Math.round(cost - purse));
          const progressPct = cost > 0 ? Math.max(0, Math.min(100, Math.round((purse / cost) * 100))) : 100;
          return { kind, title, cost, purse, remaining, progressPct, ready: purse >= cost, sectionId, detail };
        };
        if (nextRefit && Object.keys(current.refits ?? {}).length === 0) {
          return pick('refit', nextRefit.name, nextRefit.cost, 'port-sec-yard', nextRefit.desc);
        }
        if (nextShip) {
          return pick('ship', `Upgrade hull: ${nextShip.name}`, nextShip.cost, 'port-sec-yard', `${nextShip.capacity} t hold · trade-in included`);
        }
        if (nextConsort) {
          return pick('consort', `Add Squadron Consort: ${nextConsort.name}`, nextConsort.price, 'port-sec-fleet', `+${nextConsort.cargoBonus} t fleet hold & escort broadside`);
        }
        if (nextRefit) {
          return pick('refit', nextRefit.name, nextRefit.cost, 'port-sec-yard', nextRefit.desc);
        }
        if (nextComm) {
          return pick('commission', `Commission ${nextComm.name}`, nextComm.cost, 'port-sec-yard', nextComm.unlocked ? 'Crown commission unlocked' : 'Raise Crown standing & worth');
        }
        return null;
      })();
      return {
        port,
        power: era.powers[port.crown] ?? null,
        purse: current.purse,
        currency: era.currency,
        hold: { used: cargoLoad(current), capacity: capacity() },
        goods,
        tradeRumors: [...rumorByGood.values()],
        nextMilestone,
        marketClosed,
        marketClosedReason,
        wages,
        stores: { ...stores, foodDays: voyage?.provisions?.food ?? 0, waterDays: voyage?.provisions?.water ?? 0 },
        crew: { ...crew, able: hands(), total: casualties()?.total ?? 0 },
        ordnance,
        salvage,
        repair,
        pilotFee: era.costs.pilotFee,
        ships,
        commissions,
        refits,
        refitBonuses,
        fleet: {
          consorts,
          max: FLEET_MAX_CONSORTS,
          offers: consortOffers,
          cargoBonus: fleetCargoBonus(current, capacityOf),
        },
        standing: {
          current: st,
          all: CAREER_CROWNS.map((crown) => ({
            crown,
            name: era.powers[crown] ?? crown,
            score: current.standing?.[crown] ?? 0,
            tier: standingTier(current.standing?.[crown] ?? 0),
            marque: Boolean(current.marques?.[crown]),
          })),
        },
        // The town's own works the business is done at, as its board stands them (null where none stands).
        works,
        mate: mate?.name ? { name: mate.name, role: mate.role || null, bonuses: mateBonuses } : null,
        charters: {
          active: activeCharters,
          offers: currentOffers(port),
          maxActive: CHARTER_MAX_ACTIVE,
          completed: current.completedCharters ?? 0,
        },
        captainProfile: current.captainProfile,
        captainAge: captainAgeAt(current.captainProfile, date),
        dynasty: current.dynasty,
        worth,
      };
    },
    setBoardMarket(portId, snapshot) {
      if (!portId) return;
      if (snapshot) boardMarkets[portId] = snapshot;
      else delete boardMarkets[portId];
      if (ledger) setBoardMarket(ledger, portId, snapshot);
    },
    buy(goodId, tonnes) {
      const good = goodById(goodId), port = getPort();
      if (!good || !port) return { tonnes: 0, cost: 0 };
      const current = load();
      const st = portStandingInfo(current, port);
      if (st.hostile) return { tonnes: 0, cost: 0, hostile: true };
      const prevHeld = current.cargo[good.id] ?? 0;
      const result = buyGood(current, era, port, good, tonnes, {
        dateMs: dateMs(),
        capacity: capacity(),
        tradeBonus: mateTradeBonus(),
        standingBuyMul: st.tier.buyMul,
        standingSellMul: st.tier.sellMul,
      });
      if (result.tonnes) {
        current.cargoCost ??= {};
        const prevAvg = Number.isFinite(current.cargoCost[good.id]) && current.cargoCost[good.id] > 0 ? current.cargoCost[good.id] : 0;
        const nextHeld = prevHeld + result.tonnes;
        current.cargoCost[good.id] = nextHeld > 0 ? Math.round(((prevHeld * prevAvg) + result.cost) / nextHeld) : 0;
        stowCargo(result.tonnes);
        save();
        if (good.boardGood && getBoardMarket(current, port.id)) {
          onBoardTrade({
            port, good, act: 'buy', tonnes: result.tonnes, cost: result.cost,
            boardGood: good.boardGood, perTonne: good.boardPerTonne || 10,
            qty: result.tonnes * (good.boardPerTonne || 10),
          });
        }
      }
      return result;
    },
    sell(goodId, tonnes = Infinity) {
      const good = goodById(goodId) ?? era.goods.find((g) => g.id === goodId), port = getPort();
      if (!good || !port) return { tonnes: 0, income: 0 };
      const current = load();
      const st = portStandingInfo(current, port);
      if (st.hostile) return { tonnes: 0, income: 0, hostile: true };
      const result = sellGood(current, era, port, good, tonnes, {
        dateMs: dateMs(),
        tradeBonus: mateTradeBonus(),
        standingBuyMul: st.tier.buyMul,
        standingSellMul: st.tier.sellMul,
      });
      if (result.tonnes) {
        if (!(current.cargo[good.id] > 0) && current.cargoCost) delete current.cargoCost[good.id];
        stowCargo(-result.tonnes);
        save();
        if (good.boardGood && getBoardMarket(current, port.id)) {
          onBoardTrade({
            port, good, act: 'sell', tonnes: result.tonnes, income: result.income,
            boardGood: good.boardGood, perTonne: good.boardPerTonne || 10,
            qty: result.tonnes * (good.boardPerTonne || 10),
          });
        }
      }
      return result;
    },
    // Reconcile asynchronous board worker rejection or partial fill so purse & hold never diverge from the live board.
    reconcileBoardTrade({ good, act, tonnes = 0, cost = 0, income = 0, perTonne = 10, res = null }) {
      if (!good || !(tonnes > 0) || !res) return false;
      const current = load();
      const gotTonnes = res.ok ? Math.min(tonnes, Math.max(0, Math.round((Number(res.qty) || 0) / Math.max(1, perTonne)))) : 0;
      const diff = tonnes - gotTonnes;
      if (diff <= 0) return false;
      const frac = diff / tonnes;
      if (act === 'buy') {
        const held = current.cargo[good.id] ?? 0;
        const removeT = Math.min(held, diff);
        if (removeT > 0) {
          current.cargo[good.id] = held - removeT;
          if (current.cargo[good.id] <= 0) {
            delete current.cargo[good.id];
            if (current.cargoCost) delete current.cargoCost[good.id];
          }
          current.purse += Math.round(cost * (removeT / tonnes));
          current.tonnesTraded = Math.max(0, (current.tonnesTraded ?? 0) - removeT);
          stowCargo(-removeT);
          save();
          return true;
        }
      } else if (act === 'sell') {
        current.cargo[good.id] = (current.cargo[good.id] ?? 0) + diff;
        current.purse = Math.max(0, current.purse - Math.round(income * frac));
        current.tonnesTraded = Math.max(0, (current.tonnesTraded ?? 0) - diff);
        stowCargo(diff);
        save();
        return true;
      }
      return false;
    },
    buyPardon() {
      const port = getPort();
      if (!port) return false;
      const current = load();
      const st = portStandingInfo(current, port);
      if (!st.crown || !st.pardon.needed || current.purse < st.pardon.cost) return false;
      current.purse -= st.pardon.cost;
      const before = current.standing[st.crown] ?? 0;
      current.standing[st.crown] = 0;
      save();
      onStandingChanged({ crown: st.crown, before, after: 0, delta: -before, reason: 'Crown pardon purchased', tier: standingTier(0) });
      return true;
    },
    buyLetterOfMarque() {
      const port = getPort();
      if (!port) return false;
      const current = load();
      const st = portStandingInfo(current, port);
      if (!st.crown || !st.marque.eligible || current.purse < st.marque.cost) return false;
      current.purse -= st.marque.cost;
      current.marques[st.crown] = true;
      save();
      onStandingChanged({ crown: st.crown, before: st.score, after: st.score, delta: 0, reason: `Letter of Marque issued by ${st.crownName}`, tier: st.tier });
      return true;
    },
    resupplyOrdnance() {
      const current = load();
      const quote = partialOrdnanceQuote(boat.magazine, current.purse);
      if (!quote.affordable) return false;
      current.purse -= quote.pay;
      applyOrdnanceResupply(boat.magazine, quote.frac);
      onOrdnanceResupplied(quote);
      save();
      return true;
    },
    juryRepairWithTimber() {
      const current = load();
      const q = salvageRepairQuote(boat);
      if (!q.canRepair) return false;
      boat.rawMaterialsTonnes = Math.max(0, (boat.rawMaterialsTonnes ?? 0) - q.timberCost);
      repairVessel(boat, { minHull: q.targetHull, minRig: q.targetRig, leaks: true, flooding: true, guns: false, fires: true, structure: false });
      passDays(0.5);
      onRepaired(false);
      save();
      return true;
    },
    buyRefit(refitId) {
      const port = getPort();
      if (!port) return false;
      const current = load();
      const def = SHIP_REFITS.find((r) => r.id === refitId);
      if (!def || current.refits?.[def.id]) return false;
      if (def.requiresYard && !portHasYard(port, getWorks(), 'careens')) return false;
      if (current.purse < def.cost) return false;
      current.purse -= def.cost;
      current.refits[def.id] = true;
      applyRefitsToBoat(boat, current.refits);
      syncFlagshipCapacity(current);
      passDays(def.days);
      onRefitBought(def);
      save();
      return true;
    },
    commissionConsort(modelId) {
      const port = getPort();
      if (!port || !portHasYard(port, getWorks(), 'builds')) return false;
      const current = load();
      if (current.fleet.length >= FLEET_MAX_CONSORTS) return false;
      const ship = era.ships.find((s) => s.id === modelId);
      if (!ship || current.purse < ship.price) return false;
      current.purse -= ship.price;
      const res = addFleetConsort(current, {
        modelId: ship.id,
        name: `${ship.name} (${port.name})`,
        colors: port.crown || null,
        hullIntegrity: 1,
        rigIntegrity: 1,
        order: 'escort',
        acquiredAtMs: dateMs(),
      });
      if (!res.ok) { current.purse += ship.price; return false; }
      onFleetChanged({ kind: 'added', consort: res.consort });
      save();
      return true;
    },
    addPrizeConsort(entry) {
      const current = load();
      const res = addFleetConsort(current, { ...entry, acquiredAtMs: dateMs() });
      if (!res.ok) return res;
      onFleetChanged({ kind: 'added', consort: res.consort });
      save();
      return res;
    },
    sellConsort(consortId) {
      const current = load();
      const target = current.fleet.find((c) => c.id === consortId);
      if (!target) return false;
      const resale = consortResaleValue(era, target, hullMassOf);
      const removed = removeFleetConsort(current, consortId);
      if (!removed) return false;
      current.purse += resale;
      onFleetChanged({ kind: 'removed', consort: removed, resale });
      save();
      return true;
    },
    forageCoast({ lat = 0, lon = 0, climate = 'temperate', action = 'provisions' } = {}) {
      const current = load();
      const nowMs = dateMs();
      const gate = canForageAtSite(current, lat, lon, nowMs);
      if (!gate.ok) return { ok: false, reason: 'cooldown', waitDays: gate.waitDays };
      const res = computeForageYield({ climate, latitude: lat, mateBonuses: firstMateBonuses(getMate()), action });
      const voyage = getVoyage();
      if (voyage?.provisions) {
        voyage.provisions.water = Math.min(CAREER_WATER_DAYS_LIMIT, (voyage.provisions.water ?? 0) + res.waterDays);
        voyage.provisions.food = Math.min(CAREER_FOOD_DAYS_LIMIT, (voyage.provisions.food ?? 0) + res.foodDays);
        if (res.curesScurvy) voyage.freshStoresMs = voyage.dateMs;
        voyage.crewHealth = Math.min(1, (voyage.crewHealth ?? 1) + res.healthGain);
        voyage.morale = Math.min(1, (voyage.morale ?? 0.85) + res.moraleGain);
        boat.provisionDays = Math.min(CAREER_FOOD_DAYS_LIMIT, Math.round(Math.min(voyage.provisions.food, voyage.provisions.water)));
      }
      if (res.timberGain > 0) {
        boat.rawMaterialsTonnes = Math.min(20, (boat.rawMaterialsTonnes ?? 0) + res.timberGain);
      }
      if (res.action === 'careen') {
        repairVessel(boat, { minHull: res.minHull, minRig: res.minRig, leaks: true, flooding: true, guns: false, fires: true, structure: false });
        onRepaired(false);
      }
      current.forageLog[gate.key] = nowMs;
      passDays(res.days);
      onForaged(res);
      save();
      return { ok: true, ...res };
    },
    payWages() {
      const result = payWages(era, load(), hands(), dateMs());
      if (result.paid > 0) {
        const voyage = getVoyage();
        if (voyage && result.cleared) voyage.morale = Math.min(1, (voyage.morale ?? 0.85) + WAGES_MORALE_GAIN);
        save();
      }
      return result;
    },
    provision() {
      const voyage = getVoyage();
      if (!voyage?.provisions) return false;
      const current = load();
      const quote = partialProvisionQuote(era, voyage.provisions, hands(), current.purse);
      if (!quote.affordable) return false;
      current.purse -= quote.pay;
      if (!quote.partial) {
        voyage.provisions.food = CAREER_FOOD_DAYS_LIMIT;
        voyage.provisions.water = CAREER_WATER_DAYS_LIMIT;
      } else {
        voyage.provisions.food = Math.min(CAREER_FOOD_DAYS_LIMIT, (voyage.provisions.food ?? 0) + quote.buyFood);
        voyage.provisions.water = Math.min(CAREER_WATER_DAYS_LIMIT, (voyage.provisions.water ?? 0) + quote.buyWater);
      }
      // Keep physical hull hydrostatics synced with provisions loaded aboard!
      boat.provisionDays = Math.min(CAREER_FOOD_DAYS_LIMIT, Math.round(Math.min(voyage.provisions.food, voyage.provisions.water)));
      // Fresh food ashore is the cure for scurvy, and its clock starts again from here.
      if (quote.buyFood >= 5 || !quote.partial) {
        voyage.freshStoresMs = voyage.dateMs;
        voyage.crewHealth = Math.min(1, (voyage.crewHealth ?? 1) + (quote.partial ? 0.35 : 1));
      }
      save();
      return true;
    },
    hireCrew() {
      const c = casualties(), current = load();
      const quote = partialCrewQuote(era, c, current.purse);
      if (!c || !quote.affordable) return false;
      current.purse -= quote.pay;
      if (!quote.partial) {
        current.handsLost += c.killed;
        c.killed = 0; c.wounded = 0; c.able = c.total;
      } else {
        let left = quote.count;
        const healWounded = Math.min(c.wounded ?? 0, left);
        c.wounded = Math.max(0, (c.wounded ?? 0) - healWounded);
        left -= healWounded;
        const replaceKilled = Math.min(c.killed ?? 0, left);
        c.killed = Math.max(0, (c.killed ?? 0) - replaceKilled);
        current.handsLost += replaceKilled;
        c.able = Math.min(c.total, (c.able ?? 0) + healWounded + replaceKilled);
      }
      if (boat.damage && c.able >= c.total) { boat.damage.moraleShock = 0; boat.damage.battleMorale = 1; boat.damage.moraleState = 'steady'; }
      onCrewRestored(getCompany());
      save();
      return true;
    },
    repair() {
      const port = getPort();
      if (!port) return false;
      const current = load();
      const baseQuote = partialRepairQuote(port, value(), boat.damage, current.purse, getWorks());
      const timberTonnes = Math.max(0, Math.floor(boat.rawMaterialsTonnes ?? 0));
      const salvageUsed = baseQuote.needed && timberTonnes > 0 ? Math.min(2, timberTonnes) : 0;
      const discountedCost = salvageUsed > 0 ? Math.max(1, Math.round(baseQuote.cost * (1 - salvageUsed * 0.15))) : baseQuote.cost;
      const affordable = baseQuote.needed && (current.purse >= discountedCost || (current.purse / Math.max(1, discountedCost) >= 0.05));
      if (!affordable) return false;
      const partial = current.purse < discountedCost;
      const pay = partial ? Math.floor(current.purse) : discountedCost;
      const frac = partial ? Math.min(1, pay / Math.max(1, discountedCost)) : 1;
      current.purse -= pay;
      if (salvageUsed > 0) boat.rawMaterialsTonnes = Math.max(0, (boat.rawMaterialsTonnes ?? 0) - salvageUsed);
      if (!partial) {
        const whole = baseQuote.limit >= 1;
        repairVessel(boat, { minHull: baseQuote.limit, minRig: baseQuote.limit, leaks: true, flooding: true, guns: true, fires: true, structure: whole });
        if (whole && boat.damage) { boat.damage.hullCracked = false; boat.damage.bendingStrain = 0; }
        passDays(baseQuote.days);
        onRepaired(whole);
      } else {
        const curHull = boat.damage?.hullIntegrity ?? 1;
        const curRig = boat.damage?.rigIntegrity ?? 1;
        const nextHull = Math.min(baseQuote.limit, curHull + Math.max(0, baseQuote.limit - curHull) * frac);
        const nextRig = Math.min(baseQuote.limit, curRig + Math.max(0, baseQuote.limit - curRig) * frac);
        repairVessel(boat, { minHull: nextHull, minRig: nextRig, leaks: true, flooding: true, guns: false, fires: true, structure: false });
        passDays(Math.max(1, Math.ceil(baseQuote.days * frac)));
        onRepaired(false);
      }
      save();
      return true;
    },
    buyShip(modelId) {
      const port = getPort();
      const current = load();
      const offer = port && shipOffers(era, port, { currentId: boat.modelId, currentValue: value(), hullIntegrity: boat.damage?.hullIntegrity ?? 1, cargoTonnes: cargoLoad(current), capacityOf, works: getWorks() }).find((s) => s.id === modelId);
      if (!offer || !offer.fits || offer.cost > current.purse) return false;
      current.purse -= offer.cost;
      const voyage = getVoyage();
      if (voyage) {
        voyage.modelId = modelId;
        voyage.shipName = offer.name;
      }
      store.write({ career: current, vessel: { modelId, cargoTonnes: cargoLoad(current), provisionDays: boat.provisionDays } });
      onShipBought(modelId, port);
      return true;
    },
    buyCommissionShip(modelId) {
      const port = getPort();
      if (!port) return false;
      const current = load();
      const st = portStandingInfo(current, port);
      const worth = careerWorth(era, current, { value: value(), hullIntegrity: boat.damage?.hullIntegrity ?? 1, hullMassOf });
      const offer = commissionShipOffers(era, port, {
        currentId: boat.modelId,
        currentValue: value(),
        hullIntegrity: boat.damage?.hullIntegrity ?? 1,
        cargoTonnes: cargoLoad(current),
        standing: st.score,
        worth,
        capacityOf,
        works: getWorks(),
      }).find((s) => s.id === modelId);
      if (!offer || !offer.unlocked || !offer.fits || offer.cost > current.purse) return false;
      current.purse -= offer.cost;
      const voyage = getVoyage();
      if (voyage) {
        voyage.modelId = modelId;
        voyage.shipName = offer.name;
      }
      store.write({ career: current, vessel: { modelId, cargoTonnes: cargoLoad(current), provisionDays: boat.provisionDays } });
      onShipBought(modelId, port);
      return true;
    },
    // Whichever way the pilot takes her, the fee comes out of the purse.
    hirePilot() {
      const paid = payPilot(era, load());
      save();
      return paid;
    },
    putToSea() {
      const port = getPort();
      if (!port) return false;
      this.hirePilot();
      onPutToSea(port);
      return true;
    },
    retire() {
      const port = getPort(), date = dateMs();
      if (!port) return null;
      const ending = careerEnding(era, load(), { portName: port.name, dateMs: date, value: value(), hullIntegrity: boat.damage?.hullIntegrity ?? 1, hullMassOf });
      // Nothing may write this life back into the save after it has ended.
      const voyage = getVoyage();
      if (voyage) { voyage.passive = true; voyage.keepSaved = false; }
      store.clear();
      onRetired(ending);
      return ending;
    },
  };
}
