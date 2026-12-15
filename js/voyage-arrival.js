// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Port Arrival Debrief & Voyage #2 Hook Card ("Landfall Ledger"):
// Celebrates a completed sea crossing without blocking the 3D harbour, surfaces auto-delivered
// charters, highlights live buy-vs-sell hold profits waiting at Market, and pulls the captain
// naturally toward Voyage #2 (Crown Marque milestones, Shipyard Refits, outward charters).
import { careerMoney } from './career-ui.js';

const vaEl = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'onclick') node.onclick = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.filter(Boolean));
  return node;
};

/**
 * Pure computation of the Port Arrival Debrief & Voyage #2 Hook summary.
 */
export function computeArrivalDebrief({
  view = null,
  arrivalMeta = null,
  deliveredCharters = [],
} = {}) {
  if (!view?.port) return null;
  const currency = view.currency ?? { singular: 'peso', plural: 'pesos' };
  const money = (n) => careerMoney(currency, n);
  const cleanPort = String(view.port.name || 'Port').split(' · ')[0].trim();

  // 1. Crossing header & reckoning summary
  const days = Number.isFinite(arrivalMeta?.daysAtSea) ? Math.max(0, Math.round(arrivalMeta.daysAtSea)) : null;
  const leagues = Number.isFinite(arrivalMeta?.leaguesLogged) ? Math.max(0, Math.round(arrivalMeta.leaguesLogged)) : null;
  const rank = arrivalMeta?.reckoningRank ? String(arrivalMeta.reckoningRank) : null;
  const passageBits = [];
  if (days != null && days > 0) passageBits.push(`${days} day${days === 1 ? '' : 's'} at sea`);
  if (leagues != null && leagues > 0) passageBits.push(`${leagues} leagues logged`);
  if (rank) passageBits.push(`${rank} reckoning`);
  const passageLine = passageBits.length
    ? passageBits.join(' · ')
    : `Moored safely at ${view.port.name}.`;

  // 2. Auto-delivered charters & Crown standing payday
  const completed = Array.isArray(deliveredCharters) ? deliveredCharters : [];
  const dispatchPayout = completed.reduce((s, c) => s + (Number(c.payout ?? c.reward) || 0), 0);
  const deliveredLines = completed.map((c) => {
    const pay = Number(c.payout ?? c.reward) || 0;
    const standingDelta = c.kind === 'blockade' ? 12 : 8;
    const crownTag = view.power ? ` · +${standingDelta} ${view.power} Standing` : '';
    return `✓ ${c.title}: +${money(pay)}${crownTag}`;
  });

  // 3. Hold cargo profit preview waiting at Market
  const heldGoods = (view.goods ?? []).filter((g) => (g.held ?? 0) > 0);
  let totalHoldRevenue = 0;
  let totalHoldProfit = 0;
  let hasProfitBasis = false;
  const holdHighlights = [];
  for (const g of heldGoods) {
    const rev = Math.round(g.held * (g.sell ?? 0));
    totalHoldRevenue += rev;
    if (Number.isFinite(g.avgCost) && g.avgCost > 0) {
      hasProfitBasis = true;
      const unitProfit = (g.sell ?? 0) - g.avgCost;
      const net = Math.round(unitProfit * g.held);
      totalHoldProfit += net;
      if (unitProfit > 0) {
        holdHighlights.push(`${g.held} t ${g.name} (bought ${g.avgCost} → pays ${g.sell}, +${money(net)} profit)`);
      }
    }
  }
  const projectedPurse = Math.round((view.purse ?? 0) + totalHoldRevenue);
  const cargoLine = heldGoods.length
    ? (holdHighlights.length
      ? `Hold waiting at Market: ${holdHighlights.slice(0, 2).join('; ')}${heldGoods.length > 2 ? '…' : ''}.`
      : `${view.hold?.used ?? 0} t cargo aboard worth ~${money(totalHoldRevenue)} at this Market.`)
    : null;

  // 4. Voyage #2 Rising Hooks (Crown Marque, Refits, Next Outward Charter)
  const hooks = [];
  const st = view.standing?.current;
  if (st?.crown && st.marque && !st.marque.held) {
    const need = Math.max(0, (st.marque.minStanding ?? 10) - (st.score ?? 0));
    if (st.marque.eligible) {
      hooks.push({
        kind: 'marque',
        text: `${st.crownName} Letter of Marque unlocked (${money(st.marque.cost)})!`,
      });
    } else if (need > 0 && need <= 6) {
      hooks.push({
        kind: 'marque',
        text: `${st.crownName} Standing +${st.score} — just +${need} more for a Royal Letter of Marque!`,
      });
    }
  }

  const nextRefit = (view.refits ?? [])
    .filter((r) => !r.installed && r.available && Number.isFinite(r.cost))
    .sort((a, b) => a.cost - b.cost)[0] ?? null;
  if (nextRefit && projectedPurse >= nextRefit.cost) {
    const readyNow = (view.purse ?? 0) >= nextRefit.cost;
    hooks.push({
      kind: 'refit',
      text: readyNow
        ? `Shipyard Refit affordable: ${nextRefit.name} (${money(nextRefit.cost)})`
        : `Sell hold (~${money(projectedPurse)}) to unlock ${nextRefit.name} (${money(nextRefit.cost)})`,
    });
  }

  const topOffer = (view.charters?.offers ?? [])[0] ?? null;
  if (topOffer) {
    hooks.push({
      kind: 'charter',
      text: `Next voyage posted: ${topOffer.title} (+${money(topOffer.reward)})`,
    });
  }

  return {
    portId: view.port.id,
    portName: cleanPort,
    fullPortName: view.port.name,
    kicker: `LANDFALL LEDGER · ${cleanPort.toUpperCase()}`,
    headline: completed.length ? `Voyage Complete at ${cleanPort}` : `Arrived at ${cleanPort}`,
    passageLine,
    purseText: `Chest: ${money(view.purse ?? 0)}${totalHoldRevenue > 0 ? ` · ~${money(projectedPurse)} after selling hold` : ''}`,
    dispatchPayout,
    deliveredLines,
    cargoLine,
    totalHoldRevenue,
    totalHoldProfit: hasProfitBasis ? totalHoldProfit : null,
    hooks: hooks.slice(0, 3),
    primaryLabel: heldGoods.length || (view.charters?.active?.some((c) => c.canDeliver))
      ? 'Sell Hold & Harbour Master'
      : 'Harbour Master & Market',
    walkLabel: `Walk ${cleanPort}`,
  };
}

/**
 * Mounts a sleek, non-blocking bottom-left Arrival Debrief card on completing a voyage.
 * Sets `body.arrival-card-open` and `--arrival-card-clear` so `#storyteller-says` floats above it.
 */
export function createArrivalDebriefController(parent, {
  onOpenMarket = null,
  onWalkTown = null,
  onDismiss = null,
  onLayoutChange = null,
  documentRef = globalThis.document ?? null,
} = {}) {
  let card = null;
  let visible = false;

  const syncClearance = () => {
    const rootStyle = documentRef?.documentElement?.style;
    documentRef?.body?.classList?.toggle('arrival-card-open', Boolean(visible && card && !card.hidden && card.isConnected));
    if (!rootStyle) return;
    if (!visible || !card || card.hidden || !card.isConnected) {
      rootStyle.removeProperty('--arrival-card-clear');
      onLayoutChange?.();
      return;
    }
    const rect = typeof card.getBoundingClientRect === 'function' ? card.getBoundingClientRect() : null;
    const winH = Number.isFinite(globalThis.innerHeight) && globalThis.innerHeight > 0 ? globalThis.innerHeight : 900;
    const clearPx = rect && rect.height > 0 ? Math.max(140, Math.ceil(winH - rect.top + 8)) : 310;
    rootStyle.setProperty('--arrival-card-clear', `${clearPx}px`);
    onLayoutChange?.();
  };

  const dismiss = () => {
    if (!visible && !card) return;
    visible = false;
    card?.remove();
    card = null;
    syncClearance();
    onDismiss?.();
  };

  const show = (debrief) => {
    if (!parent || !documentRef || !debrief) return null;
    parent.querySelector?.('#voyage-arrival-card')?.remove();
    card = vaEl('aside', {
      id: 'voyage-arrival-card',
      role: 'region',
      'aria-labelledby': 'arrival-debrief-title',
    });

    const deliveredList = debrief.deliveredLines.length
      ? vaEl('ul', { class: 'arrival-paydays' },
        ...debrief.deliveredLines.map((line) => vaEl('li', { text: line })))
      : null;

    const cargoNote = debrief.cargoLine
      ? vaEl('p', { class: 'arrival-cargo-note', text: debrief.cargoLine })
      : null;

    const hookList = debrief.hooks.length
      ? vaEl('ul', { class: 'arrival-hooks' },
        ...debrief.hooks.map((h) => vaEl('li', { class: `arrival-hook is-${h.kind}`, text: h.text })))
      : null;

    card.append(...[
      vaEl('div', { class: 'opening-log-head' },
        vaEl('span', { class: 'opening-log-kicker', text: debrief.kicker }),
        vaEl('button', { type: 'button', class: 'opening-log-close', 'aria-label': 'Dismiss arrival debrief', text: '✕', onclick: dismiss })),
      vaEl('h2', { id: 'arrival-debrief-title', text: debrief.headline }),
      vaEl('p', { class: 'arrival-passage-meta', text: debrief.passageLine }),
      vaEl('p', { class: 'opening-log-body', text: debrief.purseText }),
      deliveredList,
      cargoNote,
      hookList,
      vaEl('div', { class: 'opening-log-actions' },
        vaEl('button', {
          type: 'button',
          class: 'port-button port-primary',
          'data-action': 'arrival-open-market',
          text: debrief.primaryLabel,
          onclick: () => { dismiss(); onOpenMarket?.(); },
        }),
        vaEl('button', {
          type: 'button',
          class: 'port-button',
          'data-action': 'arrival-walk-town',
          text: debrief.walkLabel,
          onclick: () => { dismiss(); onWalkTown?.(); },
        })),
    ].filter(Boolean));

    parent.append(card);
    visible = true;
    syncClearance();
    if (typeof globalThis.requestAnimationFrame === 'function') {
      globalThis.requestAnimationFrame(() => syncClearance());
    }
    return card;
  };

  return {
    show,
    dismiss,
    get open() { return Boolean(visible && card && !card.hidden && card.isConnected); },
  };
}
