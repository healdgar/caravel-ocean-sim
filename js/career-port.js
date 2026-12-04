// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// A ship's business in port: applies the trade rules to the live vessel and voyage, and
// saves the ledger after every change. The game passes in whatever touches rendering.
import {
  ensureCareerLedger, goodsInSeason, marketQuote, buyGood, sellGood, cargoLoad, wagesQuote, payWages, payPilot,
  provisionQuote, partialProvisionQuote, crewQuote, partialCrewQuote,
  setBoardMarket, getBoardMarket,
  hullValue, repairQuote, partialRepairQuote, shipOffers, careerWorth, careerEnding, CAREER_FOOD_DAYS_LIMIT, CAREER_WATER_DAYS_LIMIT,
} from './career-trade.js';
import {
  CHARTER_MAX_ACTIVE, generatePortCharters, normalizeCharters, acceptCharter,
  abandonCharter, deliverCharterAtPort, evaluateChartersOnArrival,
  recordCharterCombatVictory, charterProgressLabel,
} from './career-charters.js';
import { firstMateBonuses } from './first-mate.js';
import { repairVessel } from './vessel-damage.js';
import { DEFAULT_DEPARTURE, voyageDateInEra } from './voyage/passage.js';

const WAGES_MORALE_GAIN = 0.1;

export function createCareerPort({
  era, store, boat, getVoyage, getCompany, getPort, getWorks = () => null,
  getMate = () => null, getPorts = () => [], getBoardState = () => null,
  capacityOf, hullMassOf, saveVoyage = () => {}, passDays = () => {},
  onPutToSea = () => {}, onRepaired = () => {}, onCrewRestored = () => {},
  onShipBought = () => {}, onRetired = () => {}, onBoardTrade = () => {}, onCharterEvent = () => {},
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
  const capacity = () => capacityOf(boat.modelId);
  const value = () => hullValue(era, boat.modelId, hullMassOf(boat.modelId));
  const goodById = (id) => goodsInSeason(era, year()).find((g) => g.id === id);
  const stowCargo = (delta) => { boat.cargoTonnes = Math.max(0, (boat.cargoTonnes ?? 0) + delta); };
  const mateTradeBonus = () => firstMateBonuses(getMate()).tradeBonus;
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
    });
    const activeIds = new Set((current.charters ?? []).map((c) => c.id));
    return raw.filter((c) => !activeIds.has(c.id));
  };

  return {
    era,
    get ledger() { return load(); },
    get here() { return getPort(); },
    // A new life in the same tab starts from whatever the save now says.
    reset() { ledger = null; cachedBoardState = null; },
    get purse() { return load().purse; },
    // Coin that comes aboard at sea, such as a prize's strongbox.
    earn(amount, { prize = false } = {}) {
      load().purse += amount;
      if (prize) ledger.prizesTaken += 1;
      save();
    },
    setBoardState(state) {
      cachedBoardState = state ?? null;
    },
    recordVisit(port) {
      const current = load();
      let changed = false;
      if (!current.portsVisited.includes(port.id)) { current.portsVisited.push(port.id); changed = true; }
      const evalRes = evaluateChartersOnArrival(current, { portId: port.id, dateMs: dateMs() });
      if (evalRes.completed.length || evalRes.expired.length) {
        changed = true;
        for (const c of evalRes.completed) onCharterEvent({ kind: 'completed', charter: c, payout: c.payout });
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
      const ok = abandonCharter(load(), charterId);
      if (ok) save();
      return ok;
    },
    deliverCharter(charterId) {
      const port = getPort();
      if (!port) return { ok: false, reason: 'no-port' };
      const current = load();
      const active = (current.charters ?? []).find((c) => c.id === charterId);
      let sellPrice = 0;
      if (active?.goodId) {
        const good = goodById(active.goodId) ?? era.goods.find((g) => g.id === active.goodId);
        if (good) sellPrice = marketQuote(era, current, port, good, dateMs(), { tradeBonus: mateTradeBonus() }).sell;
      }
      const res = deliverCharterAtPort(current, charterId, {
        portId: port.id,
        dateMs: dateMs(),
        sellPricePerTonne: sellPrice,
        stowCargo,
      });
      if (res.ok || res.reason === 'expired') {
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
      const repair = partialRepairQuote(port, value(), damage, current.purse, works);
      const wages = wagesQuote(era, current, hands(), date);
      const stores = partialProvisionQuote(era, voyage?.provisions, hands(), current.purse);
      const crew = partialCrewQuote(era, casualties(), current.purse);
      const goods = goodsInSeason(era, year()).map((good) => marketQuote(era, current, port, good, date, { tradeBonus }));
      const marketClosed = Boolean(getBoardMarket(current, port.id)?.closed);
      const activeCharters = (current.charters ?? []).map((c) => {
        const held = c.goodId ? (current.cargo?.[c.goodId] ?? 0) : 0;
        const need = Math.max(0, (c.tonnes ?? 0) - (c.deliveredTonnes ?? 0));
        const canDeliver = (c.kind === 'bounty' && c.readyToClaim)
          || (c.kind === 'dispatch' && c.destinationPortId === port.id)
          || ((c.kind === 'shortage' || c.kind === 'blockade') && c.destinationPortId === port.id && held >= need);
        return {
          ...c,
          canDeliver,
          progressLabel: charterProgressLabel(c, current, port.id, date),
        };
      });
      return {
        port,
        power: era.powers[port.crown] ?? null,
        purse: current.purse,
        currency: era.currency,
        hold: { used: cargoLoad(current), capacity: capacity() },
        goods,
        marketClosed,
        wages,
        stores: { ...stores, foodDays: voyage?.provisions?.food ?? 0, waterDays: voyage?.provisions?.water ?? 0 },
        crew: { ...crew, able: hands(), total: casualties()?.total ?? 0 },
        repair,
        pilotFee: era.costs.pilotFee,
        ships: shipOffers(era, port, { currentId: boat.modelId, currentValue: value(), hullIntegrity: damage?.hullIntegrity ?? 1, cargoTonnes: cargoLoad(current), capacityOf, works }),
        // The town's own works the business is done at, as its board stands them (null where none stands).
        works,
        mate: mate?.name ? { name: mate.name, role: mate.role || null, bonuses: mateBonuses } : null,
        charters: {
          active: activeCharters,
          offers: currentOffers(port),
          maxActive: CHARTER_MAX_ACTIVE,
          completed: current.completedCharters ?? 0,
        },
        worth: careerWorth(era, current, { value: value(), hullIntegrity: damage?.hullIntegrity ?? 1 }),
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
      const result = buyGood(current, era, port, good, tonnes, { dateMs: dateMs(), capacity: capacity(), tradeBonus: mateTradeBonus() });
      if (result.tonnes) {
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
      const result = sellGood(current, era, port, good, tonnes, { dateMs: dateMs(), tradeBonus: mateTradeBonus() });
      if (result.tonnes) {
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
          if (current.cargo[good.id] <= 0) delete current.cargo[good.id];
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
      const quote = partialRepairQuote(port, value(), boat.damage, current.purse, getWorks());
      if (!quote.affordable) return false;
      current.purse -= quote.pay;
      if (!quote.partial) {
        const whole = quote.limit >= 1;
        repairVessel(boat, { minHull: quote.limit, minRig: quote.limit, leaks: true, flooding: true, guns: true, fires: true, structure: whole });
        if (whole && boat.damage) { boat.damage.hullCracked = false; boat.damage.bendingStrain = 0; }
        passDays(quote.days);
        onRepaired(whole);
      } else {
        const curHull = boat.damage?.hullIntegrity ?? 1;
        const curRig = boat.damage?.rigIntegrity ?? 1;
        const nextHull = Math.min(quote.limit, curHull + Math.max(0, quote.limit - curHull) * quote.frac);
        const nextRig = Math.min(quote.limit, curRig + Math.max(0, quote.limit - curRig) * quote.frac);
        repairVessel(boat, { minHull: nextHull, minRig: nextRig, leaks: true, flooding: true, guns: false, fires: true, structure: false });
        passDays(quote.partialDays);
        onRepaired(false);
      }
      save();
      return true;
    },
    buyShip(modelId) {
      const port = getPort();
      const offer = port && shipOffers(era, port, { currentId: boat.modelId, currentValue: value(), hullIntegrity: boat.damage?.hullIntegrity ?? 1, cargoTonnes: cargoLoad(load()), capacityOf, works: getWorks() }).find((s) => s.id === modelId);
      if (!offer || !offer.fits || offer.cost > ledger.purse) return false;
      ledger.purse -= offer.cost;
      const voyage = getVoyage();
      if (voyage) {
        voyage.modelId = modelId;
        voyage.shipName = offer.name;
      }
      store.write({ career: ledger, vessel: { modelId, cargoTonnes: cargoLoad(ledger), provisionDays: boat.provisionDays } });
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
      const ending = careerEnding(era, load(), { portName: port.name, dateMs: date, value: value(), hullIntegrity: boat.damage?.hullIntegrity ?? 1 });
      // Nothing may write this life back into the save after it has ended.
      const voyage = getVoyage();
      if (voyage) { voyage.passive = true; voyage.keepSaved = false; }
      store.clear();
      onRetired(ending);
      return ending;
    },
  };
}
