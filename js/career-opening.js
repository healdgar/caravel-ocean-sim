// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// World-first Opening & Fitting-Out Arc ("Fitting Out at the Quay"):
// Guides a brand-new captain cleanly from mooring -> walking ashore to vet a First Mate
// and hear overseas trade rumours -> visiting the Harbour Master & Market -> clearing the bar,
// without burying the 3D harbour under duplicate cockpit panels.
import { careerMoney } from './career-ui.js';

const coEl = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'onclick') node.onclick = v;
    else if (k === 'disabled') node.disabled = Boolean(v);
    else node.setAttribute(k, v);
  }
  node.append(...children.filter(Boolean));
  return node;
};

/**
 * Pure state machine for the opening Fitting-Out Arc.
 */
export function computeOpeningProgress({
  portName = 'Port',
  year = 1550,
  purse = 300,
  currency = { singular: 'peso', plural: 'pesos' },
  firstMate = null,
  activeCharters = [],
  cargoTonnes = 0,
  heardLeads = [],
  heardRumorsCount = 0,
  moored = true,
  ashore = false,
  underway = false,
} = {}) {
  const charters = Array.isArray(activeCharters) ? activeCharters : [];
  const leads = Array.isArray(heardLeads) ? heardLeads : [];
  const mateDone = Boolean(firstMate?.name);
  const ventureDone = charters.length > 0 || (Number(cargoTonnes) || 0) > 0;
  const sailDone = Boolean(underway && !moored);
  const topLead = leads[0] ?? null;

  const stepMate = {
    id: 'mate',
    action: 'walk',
    done: mateDone,
    title: mateDone ? `First Mate: ${firstMate.name}` : 'Walk ashore & sign a First Mate',
    detail: mateDone
      ? 'Watchkeeper signed aboard'
      : topLead
        ? `Lead heard: ${topLead.name} (${topLead.role || 'mariner'})`
        : 'Talk to waterfront folk & taverners for leads',
  };

  const stepVenture = {
    id: 'venture',
    action: 'port',
    done: ventureDone,
    title: ventureDone
      ? (charters.length ? charters[0].title : `${Math.round(cargoTonnes)} t cargo stowed`)
      : 'Take a Charter or Cargo',
    detail: ventureDone
      ? (charters.length ? 'Charter signed — ready to plot' : 'Hold loaded for outward passage')
      : heardRumorsCount > 0
        ? `${heardRumorsCount} trade rumour${heardRumorsCount === 1 ? '' : 's'} logged — check the Market`
        : 'Visit Harbour Master & Market (ask ashore for price tips)',
  };

  const stepSail = {
    id: 'sail',
    action: 'sail',
    done: sailDone,
    title: 'Put to sea',
    detail: mateDone && ventureDone
      ? 'Ready to weigh — harbour pilot or cast off at helm'
      : 'Set sail whenever you choose to clear the bar',
  };

  const allPrepared = mateDone && ventureDone;
  const completed = sailDone;
  const nextAction = !mateDone ? 'walk' : !ventureDone ? 'port' : 'sail';
  const primaryLabel = nextAction === 'walk'
    ? 'Walk the town'
    : nextAction === 'port'
      ? 'Harbour Master & Market'
      : 'Put to sea';

  const cleanPort = String(portName || 'Port').split(' · ')[0];
  const headline = allPrepared ? 'Ready to Clear the Bar' : `Fitting Out at ${cleanPort}`;
  const summary = allPrepared
    ? `Your quarterdeck is manned and your venture is set. Purse: ${careerMoney(currency, purse)}.`
    : `Chest: ${careerMoney(currency, purse)} · crew wages fall due in 30 days.`;

  return {
    portName: cleanPort,
    year,
    headline,
    summary,
    steps: [stepMate, stepVenture, stepSail],
    allPrepared,
    completed,
    nextAction,
    primaryLabel,
    ashore: Boolean(ashore),
  };
}

/**
 * Compact 1-line dynamic objective & lead wayfinding cue for #ashore-hud while walking on foot.
 */
export function formatAshoreLeadCue({
  firstMate = null,
  activeCharters = [],
  cargoTonnes = 0,
  trackedLead = null,
  heardRumorsCount = 0,
  portId = null,
  portName = null,
  deliverableChartersCount = 0,
  profitableCargoCount = 0,
  isTouch = false,
} = {}) {
  const charters = Array.isArray(activeCharters) ? activeCharters : [];
  const cleanPort = portName ? String(portName).split(' · ')[0].trim() : 'port';
  if (!firstMate) {
    if (trackedLead) {
      if (trackedLead.nav) {
        return `Lead: ${trackedLead.name} (${trackedLead.role || 'mariner'}) · ${trackedLead.nav.paces} paces ${trackedLead.nav.compassAbbr} (${trackedLead.nav.distM} m)`;
      }
      return `Lead: ${trackedLead.name} (${trackedLead.role || 'mariner'}) · ${trackedLead.doing || 'along the waterfront'}`;
    }
    return isTouch
      ? 'Tap waterfront citizens for First Mate leads & overseas trade rumours'
      : 'Ask waterfront citizens [E / Click] for First Mate leads & overseas trade rumours';
  }
  if (deliverableChartersCount > 0 || profitableCargoCount > 0) {
    const what = deliverableChartersCount > 0 && profitableCargoCount > 0
      ? 'deliver charters & sell cargo'
      : deliverableChartersCount > 0
        ? 'deliver your charter'
        : 'sell your profitable cargo';
    return `First Mate: ${firstMate.name} beside you · Visit Harbour Master & Market to ${what}`;
  }
  const outwardCharter = charters.find((c) => !portId || c.destinationPortId !== portId) ?? null;
  const hasVenture = Boolean(outwardCharter) || (Number(cargoTonnes) || 0) > 0;
  if (!hasVenture) {
    const rumBit = heardRumorsCount > 0 ? ` (${heardRumorsCount} market tip${heardRumorsCount === 1 ? '' : 's'} logged)` : '';
    return portId
      ? `First Mate: ${firstMate.name} beside you · Ask ${cleanPort} folk for outward trade rumours or visit Harbour Master & Market${rumBit}`
      : `First Mate: ${firstMate.name} beside you · Visit Harbour Master & Market${rumBit}`;
  }
  const boardCue = isTouch ? 'tap Aboard' : 'return aboard [B]';
  if (outwardCharter?.destinationPortName) {
    const dest = String(outwardCharter.destinationPortName).split(' · ')[0];
    return `First Mate: ${firstMate.name} beside you · Bound for ${dest} — ${boardCue} and put to sea`;
  }
  return `First Mate: ${firstMate.name} beside you · Ready to ${boardCue} and put to sea`;
}

/**
 * Mounts and updates the sleek bottom-left Fitting-Out Card on a fresh career start.
 * Sets `body.opening-card-open` while visible on deck so duplicate floating center buttons stay hidden.
 */
export function createOpeningArcController(parent, {
  onWalkTown = null,
  onOpenPort = null,
  onCastOff = null,
  onDismiss = null,
  onLayoutChange = null,
  documentRef = globalThis.document ?? null,
} = {}) {
  let card = null;
  let dismissed = false;
  let visible = false;
  let collapsed = typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia('(max-width:720px), (pointer:coarse)').matches : false;
  let lastSig = '';
  let currentProgress = null;

  const syncLayoutClearance = () => {
    const rootStyle = documentRef?.documentElement?.style;
    if (!rootStyle) return;
    if (!visible || dismissed || !card || card.hidden || !card.isConnected) {
      rootStyle.removeProperty('--opening-card-clear');
      onLayoutChange?.();
      return;
    }
    const rect = typeof card.getBoundingClientRect === 'function' ? card.getBoundingClientRect() : null;
    const winH = Number.isFinite(globalThis.innerHeight) && globalThis.innerHeight > 0 ? globalThis.innerHeight : 900;
    const clearPx = rect && rect.height > 0 ? Math.max(120, Math.ceil(winH - rect.top + 8)) : 296;
    rootStyle.setProperty('--opening-card-clear', `${clearPx}px`);
    onLayoutChange?.();
  };

  const syncBodyFlag = () => {
    documentRef?.body?.classList?.toggle('opening-card-open', Boolean(visible && !dismissed));
    syncLayoutClearance();
  };

  const triggerAction = (action) => {
    if (action === 'walk') onWalkTown?.();
    else if (action === 'port') onOpenPort?.();
    else if (action === 'sail') onCastOff?.();
  };

  const dismiss = () => {
    if (dismissed) return;
    dismissed = true;
    visible = false;
    card?.remove();
    card = null;
    lastSig = '';
    syncBodyFlag();
    onDismiss?.();
  };

  const update = (state = {}) => {
    if (!parent || !documentRef || dismissed) return null;
    const progress = computeOpeningProgress(state);
    currentProgress = progress;

    // Retire automatically once the player is underway at sea, or hide cleanly while walking ashore / in modals.
    if (progress.completed) {
      dismiss();
      return progress;
    }
    const shouldShow = !progress.ashore && !state.modalOpen && !state.diegetic;
    if (!shouldShow) {
      visible = false;
      if (card) card.hidden = true;
      syncBodyFlag();
      return progress;
    }

    const sig = `${progress.headline}|${progress.summary}|${progress.primaryLabel}|${progress.steps.map((s) => `${s.id}:${s.done ? 1 : 0}:${s.title}:${s.detail}`).join('|')}`;
    if (!card || !card.isConnected) {
      parent.querySelector?.('#career-opening-card')?.remove();
      card = coEl('aside', { id: 'career-opening-card', role: 'region', 'aria-labelledby': 'opening-log-title' });
      parent.append(card);
      lastSig = '';
    }
    card.hidden = false;
    visible = true;
    syncBodyFlag();
    if (sig === lastSig) return progress;
    lastSig = sig;

    const list = coEl('ol', { class: 'opening-checklist' });
    for (const step of progress.steps) {
      const btn = coEl('button', {
        type: 'button',
        class: `opening-step${step.done ? ' is-done' : ''}${step.action === progress.nextAction ? ' is-next' : ''}`,
        'data-opening-step': step.id,
        onclick: () => triggerAction(step.action),
      },
        coEl('span', { class: 'opening-step-mark', text: step.done ? '✓' : '○' }),
        coEl('span', { class: 'opening-step-copy' },
          coEl('strong', { text: step.title }),
          coEl('small', { text: step.detail }),
        ),
      );
      list.append(coEl('li', {}, btn));
    }

    const primaryBtn = coEl('button', {
      type: 'button',
      class: 'port-button port-primary',
      'data-action': `opening-${progress.nextAction}`,
      text: progress.primaryLabel,
      onclick: () => triggerAction(progress.nextAction),
    });
    const secondaryPortBtn = progress.nextAction !== 'port'
      ? coEl('button', {
          type: 'button',
          class: 'port-button',
          'data-action': 'opening-port',
          text: 'Market & Charters',
          onclick: () => triggerAction('port'),
        })
      : null;

    const doneCount = progress.steps.filter((s) => s.done).length;
    const toggleBtn = coEl('button', {
      type: 'button',
      class: 'opening-log-toggle',
      'aria-expanded': String(!collapsed),
      text: collapsed ? `Tasks (${doneCount}/${progress.steps.length}) ▾` : `Hide ▴`,
      onclick: () => {
        collapsed = !collapsed;
        if (card) card.classList.toggle('is-collapsed', collapsed);
        toggleBtn.setAttribute('aria-expanded', String(!collapsed));
        toggleBtn.textContent = collapsed ? `Tasks (${doneCount}/${progress.steps.length}) ▾` : `Hide ▴`;
        syncLayoutClearance();
      },
    });
    const headRight = coEl('div', { style: 'display:inline-flex;align-items:center;gap:6px;flex:none' },
      toggleBtn,
      coEl('button', { type: 'button', class: 'opening-log-close', 'aria-label': 'Dismiss fitting-out log', text: '✕', onclick: dismiss }),
    );
    card.replaceChildren(
      coEl('div', { class: 'opening-log-head' },
        coEl('span', { class: 'opening-log-kicker', text: `CAPTAIN’S LOG · ${progress.portName.toUpperCase()}, ${progress.year}` }),
        headRight),
      coEl('h2', { id: 'opening-log-title', text: progress.headline }),
      coEl('p', { class: 'opening-log-body', text: progress.summary }),
      list,
      coEl('div', { class: 'opening-log-actions' }, primaryBtn, secondaryPortBtn),
    );
    card.classList.toggle('is-collapsed', collapsed);
    card.classList.toggle('is-prepared', Boolean(progress.allPrepared));
    syncLayoutClearance();
    if (typeof globalThis.requestAnimationFrame === 'function') {
      globalThis.requestAnimationFrame(() => syncLayoutClearance());
    }
    return progress;
  };

  return {
    update,
    dismiss,
    get open() { return Boolean(visible && !dismissed); },
    get dismissed() { return dismissed; },
    get progress() { return currentProgress; },
  };
}
