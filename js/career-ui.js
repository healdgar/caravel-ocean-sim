// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The start-of-session choice: carry on the saved voyage or begin another.
import { formatJulianDate } from './voyage/ocean-climate.js';
import { armBeforeErasing } from './voyage/voyage-controller.js';
import {
  CAPTAIN_ANCESTRIES,
  CAPTAIN_COAT_SWATCHES,
  CAPTAIN_EYE_SWATCHES,
  CAPTAIN_FACIAL_HAIR,
  CAPTAIN_HAIR_STYLES_FEMALE,
  CAPTAIN_HAIR_STYLES_MALE,
  CAPTAIN_HAIR_SWATCHES,
  CAPTAIN_MAX_AGE,
  CAPTAIN_MIN_AGE,
  birthDateForAge,
  captainAgeAt,
  captainHonorifics,
  captainLifeStageLabel,
  normalizeCaptainProfile,
  randomizeCaptainProfile,
} from './captain-profile.js';

export function careerSaveSummary(save) {
  const voyage = save?.voyage;
  if (!voyage) return '';
  const lost = save.career?.shipsLost ?? 0;
  return [
    voyage.shipName,
    Number.isFinite(voyage.dateMs) ? formatJulianDate(voyage.dateMs) : null,
    Number.isFinite(voyage.dayAtSea) ? `day ${voyage.dayAtSea}` : null,
    lost ? `${lost} ship${lost > 1 ? 's' : ''} lost` : null,
  ].filter(Boolean).join(' · ');
}

export function showCareerPrompt(parent, { save, onContinue, onNewVoyage, onScenarios = null }) {
  const backdrop = document.createElement('div');
  backdrop.id = 'career-prompt';
  backdrop.innerHTML = `<div class="career-card" role="dialog" aria-modal="true" aria-labelledby="career-title">
    <h2 id="career-title">A voyage is laid up in the log</h2>
    <p class="career-summary"></p>
    <div class="career-actions">
      <button type="button" class="career-continue">Continue voyage</button>
      ${onScenarios ? '<button type="button" class="career-scenarios">Play scenarios</button>' : ''}
      <button type="button" class="career-new">New voyage</button>
    </div>
  </div>`;
  backdrop.querySelector('.career-summary').textContent = careerSaveSummary(save);
  const continueButton = backdrop.querySelector('.career-continue');
  const scenariosButton = backdrop.querySelector('.career-scenarios');
  const newButton = backdrop.querySelector('.career-new');
  const close = () => backdrop.remove();
  continueButton.onclick = () => {
    close();
    onContinue?.();
  };
  if (scenariosButton) {
    scenariosButton.onclick = () => {
      close();
      onScenarios?.();
    };
  }
  // Erasing a voyage takes a second, deliberate click.
  armBeforeErasing(newButton, { prompt: 'Erase saved voyage?', onConfirm: () => { close(); onNewVoyage?.(); } });
  parent.append(backdrop);
  continueButton.focus();
  return backdrop;
}

// A scene opened beside a saved voyage. The player sees a ship that is not theirs and may think the voyage lost:
// say what this is, that it saves nothing and harms nothing, and offer the way back. `port` names the port whose
// business was asked for in such a scene: the notice then says why there is none here. `onNewCareer` adds the third
// way, a new career in place of the saved one, which takes a second, deliberate click.
export function showSceneNotice(parent, { save, onContinue, onStay, onNewCareer = null, port = '' }) {
  parent.querySelector?.('#scene-notice')?.remove();
  const notice = document.createElement('section');
  notice.id = 'scene-notice';
  notice.setAttribute('aria-labelledby', 'scene-notice-title');
  notice.innerHTML = `<h2 id="scene-notice-title">This is a separate scene, not your saved voyage</h2>
    <p class="scene-what"></p>
    <p class="scene-saved"></p>
    <div class="scene-actions">
      <button type="button" class="scene-continue">Continue saved voyage</button>
      <button type="button" class="scene-new" hidden>Begin a new career</button>
      <button type="button" class="scene-stay">Stay in this scene</button>
    </div>`;
  notice.querySelector('.scene-what').textContent = port
    ? `${port} keeps its accounts with a career: its market, its yard and its hands. This scene has none, so nothing done here is saved, and your saved voyage stays exactly as you left it. You may still walk the town.`
    : 'The address you opened starts the game at a set ship, place or weather. Nothing you do here is saved, and your saved voyage stays exactly as you left it.';
  notice.querySelector('.scene-saved').textContent = `Saved voyage: ${careerSaveSummary(save)}`;
  notice.querySelector('.scene-continue').onclick = () => { notice.remove(); onContinue?.(); };
  notice.querySelector('.scene-stay').onclick = () => { notice.remove(); onStay?.(); };
  if (onNewCareer) {
    const fresh = notice.querySelector('.scene-new');
    fresh.hidden = false;
    armBeforeErasing(fresh, { prompt: 'Erase saved voyage?', onConfirm: () => { notice.remove(); onNewCareer(); } });
  }
  parent.append(notice);
  return notice;
}

const careerEl = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'action') node.dataset.action = value;
    else if (key === 'disabled') node.disabled = Boolean(value);
    else if (key === 'onclick') node.onclick = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter(Boolean));
  return node;
};
export function careerMoney(currency, amount) {
  const whole = Math.round(amount);
  return `${whole.toLocaleString('en-US')} ${whole === 1 ? currency.singular : currency.plural}`;
}
const careerButton = (label, action, disabled, onclick, extra = '') => careerEl('button', { type: 'button', class: `port-button ${extra}`.trim(), text: label, action, disabled, onclick });

// The ship's business in port. Every action goes straight through to the career port,
// which saves it, and then the panel redraws from what is now true.
// The first `most` of a town's works by name, as a list is said.
const portWorksNamed = (works, most) => {
  const names = works.slice(0, most).map((work) => work.name);
  return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);
};

export function showPortPanel(parent, port, { getDateLabel = () => '', onClose = () => {}, onWalkTown = null, onPlotCharter = null, onTalkMate = null } = {}) {
  const backdrop = careerEl('div', { id: 'port-panel' });
  const card = careerEl('div', { class: 'port-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'port-panel-title' });
  backdrop.append(card);
  // Retiring erases the career, so it asks once more: not within the half second of a double-click, and
  // the question lapses if it is left alone or the captain turns to other business.
  const RETIRE_SETTLE_MS = 500, RETIRE_STAND_DOWN_MS = 6000;
  let retireArmed = false, retireArmedAt = 0, retireTimer = null;
  let refitNotice = null;
  let anchorSectionId = null;
  let heirOpen = false, heirName = '', heirSex = 'female', heirSpouseAncestry = 'iberian', heirMessage = null, scrollToHeirBox = false;
  const standDownRetire = () => { clearTimeout(retireTimer); retireTimer = null; retireArmed = false; };
  const close = () => {
    standDownRetire();
    document.removeEventListener('keydown', onKey);
    document.body?.classList?.remove('port-open');
    backdrop.remove();
    onClose();
  };
  const onKey = (event) => {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);
  const act = (fn) => () => { standDownRetire(); fn(); render(); };

  const charterKindBadge = (kind) => ({
    shortage: 'Supply',
    dispatch: 'Dispatch',
    bounty: 'Bounty',
    blockade: 'Relief',
  }[kind] ?? 'Charter');

  function mateBanner(view) {
    if (view.mate) {
      const bonusText = view.mate.bonuses?.tags?.length ? ` · ${view.mate.bonuses.tags.join(' · ')}` : '';
      const row = careerEl('div', { class: 'port-mate-banner' },
        careerEl('span', {},
          careerEl('strong', { text: `First Mate: ${view.mate.name}${view.mate.role ? ` (${view.mate.role})` : ''}` }),
          careerEl('span', { text: bonusText || ' · Keeping the watch' })));
      if (onTalkMate) {
        row.append(careerButton('Talk Live', 'talk-mate', false, () => onTalkMate()));
      }
      return row;
    }
    const row = careerEl('div', { class: 'port-mate-banner port-mate-empty' },
      careerEl('span', { text: `No First Mate signed on yet — walk ${view.port.name}, follow waterfront leads to a vetted mariner, and pay their signing advance to bring them aboard.` }));
    if (onWalkTown) {
      row.append(careerButton('Walk the town', 'walk-town', false, () => { close(); onWalkTown(); }));
    }
    return row;
  }

  function standingBanner(view) {
    const st = view.standing?.current;
    if (!st || !st.crown) return null;
    const money = (n) => careerMoney(view.currency, n);
    const bar = careerEl('div', { class: `port-standing-bar ${st.hostile ? 'is-hostile' : ''}`.trim() });
    const scoreTxt = `${st.score >= 0 ? '+' : ''}${st.score}`;
    const marqueTag = st.marque?.held ? ' · Letter of Marque ✓' : '';
    const left = careerEl('div', { class: 'port-good' },
      careerEl('strong', { text: `${st.crownName} Standing: ${st.tier.label} (${scoreTxt})${marqueTag}` }),
      careerEl('span', { text: st.tier.tariffText }));
    const actions = careerEl('div', { class: 'port-actions' });
    if (st.pardon?.needed) {
      actions.append(careerButton(
        `Buy Pardon (${money(st.pardon.cost)})`,
        'buy-pardon',
        view.purse < st.pardon.cost,
        act(() => port.buyPardon()),
        'port-primary',
      ));
    }
    if (st.marque && !st.marque.held) {
      const canBuy = st.marque.eligible && view.purse >= st.marque.cost;
      const lbl = st.marque.eligible
        ? `Letter of Marque (${money(st.marque.cost)})`
        : `Marque (needs +${st.marque.minStanding} standing)`;
      actions.append(careerButton(lbl, 'buy-marque', !canBuy, act(() => port.buyLetterOfMarque())));
    }
    bar.append(left, actions);
    const all = view.standing?.all ?? [];
    if (all.length) {
      const strip = careerEl('div', { class: 'port-crowns-strip' });
      for (const c of all) {
        const sc = `${c.score >= 0 ? '+' : ''}${c.score}`;
        strip.append(careerEl('span', {
          class: `port-crown-pill${c.crown === st.crown ? ' is-here' : ''}${c.tier.hostile ? ' is-hostile' : ''}`,
          text: `${c.name}: ${sc}${c.marque ? ' ★' : ''}`,
        }));
      }
      bar.append(strip);
    }
    return bar;
  }

  const charterRequiredTonnes = (c) => Math.max(0, (c?.tonnes ?? c?.quantity ?? 0) - (c?.deliveredTonnes ?? 0));

  const computeCharterBuyOption = (view, good, need) => {
    const freeRoom = Math.max(0, Math.floor((view.hold?.capacity ?? 0) - (view.hold?.used ?? 0)));
    const closed = Boolean(view.marketClosed || good?.closed);
    const offered = Boolean(good && good.offered && !closed);
    const liveStock = good?.live ? Math.max(0, Math.floor(good.availTonnes ?? 0)) : Infinity;
    const maxAffordable = good && good.buy > 0 ? Math.floor((view.purse ?? 0) / good.buy) : 0;
    const canBuy = offered && need > 0 ? Math.min(need, freeRoom, maxAffordable, liveStock) : 0;
    return { freeRoom, closed, offered, liveStock, maxAffordable, canBuy };
  };

  function chartersSection(view, jumpTo) {
    const money = (n) => careerMoney(view.currency, n);
    const ch = view.charters ?? { active: [], offers: [], maxActive: 3, completed: 0 };
    const section = careerEl('section', { class: 'port-section', id: 'port-sec-charters' },
      careerEl('h3', { text: `Harbour Master · Charters (${ch.active.length}/${ch.maxActive})` }),
      careerEl('p', { class: 'port-note', text: `Live commissions, royal dispatches, and warrants posted at ${view.port.name}.${ch.completed ? ` ${ch.completed} fulfilled in this career.` : ''}` }));

    if (ch.active.length) {
      for (const c of ch.active) {
        const actions = careerEl('div', { class: 'port-actions' });
        const targetTonnes = charterRequiredTonnes(c);
        const isCargoCharter = Boolean(c.goodId && targetTonnes > 0);
        const good = isCargoCharter ? (view.goods ?? []).find((g) => g.id === c.goodId) ?? null : null;
        const held = good?.held ?? 0;
        const need = isCargoCharter ? Math.max(0, targetTonnes - held) : 0;
        let cargoHintEl = null;

        if (c.canDeliver) {
          actions.append(careerButton(
            c.kind === 'bounty' ? `Claim ${money(c.reward)}` : `Deliver (+${money(c.reward)})`,
            `deliver-charter-${c.id}`,
            false,
            act(() => port.deliverCharter(c.id)),
            'port-primary',
          ));
        } else if (isCargoCharter && need > 0) {
          const opt = computeCharterBuyOption(view, good, need);
          if (opt.offered && opt.canBuy > 0) {
            actions.append(careerButton(
              `Buy ${opt.canBuy} t ${good.name} (${money(opt.canBuy * good.buy)})`,
              `buy-charter-${c.id}`,
              false,
              act(() => port.buy(c.goodId, opt.canBuy)),
              'port-primary',
            ));
            if (opt.canBuy >= need) {
              cargoHintEl = careerEl('span', { class: 'port-rumor-hint', text: `Available in this market — stow ${need} t before casting off.` });
            } else if (opt.freeRoom === opt.canBuy && opt.freeRoom < need) {
              cargoHintEl = careerEl('span', { class: 'port-rumor-hint', text: `Only ${opt.canBuy} t free in your hold — sell cargo below to stow all ${need} t.` });
            } else if (opt.liveStock === opt.canBuy && opt.liveStock < need) {
              cargoHintEl = careerEl('span', { class: 'port-rumor-hint', text: `Only ${opt.canBuy} t stocked on the quay today (${need} t needed).` });
            } else {
              cargoHintEl = careerEl('span', { class: 'port-rumor-hint', text: `Chest covers ${opt.canBuy} of ${need} t needed (${money(good.buy)}/t).` });
            }
          } else if (opt.offered && opt.canBuy === 0) {
            if (opt.freeRoom < 1) {
              actions.append(jumpTo
                ? careerButton('Hold full · Market', `market-charter-${c.id}`, false, jumpTo('port-sec-market'))
                : careerButton('Hold full', `buy-charter-${c.id}`, true, () => {}));
              cargoHintEl = careerEl('span', { class: 'port-rumor-hint', text: `Hold full (${view.hold.used}/${view.hold.capacity} t) — sell cargo in Market below to load ${good.name.toLowerCase()}.` });
            } else if (opt.liveStock < 1) {
              actions.append(careerButton('Out of stock here', `buy-charter-${c.id}`, true, () => {}));
              cargoHintEl = careerEl('span', { class: 'port-rumor-hint', text: `No ${good.name.toLowerCase()} stocked on the quay today.` });
            } else {
              actions.append(careerButton(`Need ${money(good.buy)}/t`, `buy-charter-${c.id}`, true, () => {}));
              cargoHintEl = careerEl('span', { class: 'port-rumor-hint', text: `Chest short for ${good.name.toLowerCase()} (${money(good.buy)}/t) — sell cargo or fulfil a dispatch first.` });
            }
          } else if (opt.closed) {
            cargoHintEl = careerEl('span', { class: 'port-rumor-hint', text: `Market closed — ${c.goodName || 'charter cargo'} cannot be bought until the gates reopen.` });
          } else {
            cargoHintEl = careerEl('span', { class: 'port-rumor-hint', text: `${c.goodName || 'This cargo'} is not sold at ${view.port.name} — procure ${need} t at a supplying port.` });
          }
        } else if (isCargoCharter && need === 0) {
          cargoHintEl = careerEl('span', { class: 'port-profit-hint is-gain', text: `All ${targetTonnes} t ${c.goodName || good?.name || 'cargo'} stowed aboard — ready to sail for ${c.destinationPortName || 'port'}.` });
        }

        const hasPlotTarget = Boolean(
          (c.objective && Number.isFinite(c.objective.lat) && Number.isFinite(c.objective.lon))
          || (c.kind === 'bounty' && !c.readyToClaim && Number.isFinite(c.patrolLat) && Number.isFinite(c.patrolLon))
          || (Number.isFinite(c.destinationLat) && Number.isFinite(c.destinationLon))
        );
        if (onPlotCharter && hasPlotTarget) {
          const chartLabel = c.kind === 'bounty' && !c.readyToClaim ? 'Chart patrol' : 'Plot & Chart';
          const readyToSail = !c.canDeliver && (!isCargoCharter || need === 0);
          actions.append(careerButton(chartLabel, `plot-charter-${c.id}`, false, () => { close(); onPlotCharter(c); }, readyToSail ? 'port-primary' : ''));
        }
        actions.append(careerButton('Abandon', `abandon-charter-${c.id}`, false, act(() => port.abandonCharter(c.id))));
        section.append(careerEl('div', { class: 'port-row port-charter-active', 'data-charter': c.id },
          careerEl('div', { class: 'port-good' },
            careerEl('strong', { text: `[${charterKindBadge(c.kind)}] ${c.title}` }),
            careerEl('span', { text: `${c.progressLabel} · Bonus ${money(c.reward)}` }),
            cargoHintEl),
          actions));
      }
    }

    const full = ch.active.length >= ch.maxActive;
    for (const offer of ch.offers) {
      section.append(careerEl('div', { class: 'port-row port-charter-offer', 'data-charter-offer': offer.id },
        careerEl('div', { class: 'port-good' },
          careerEl('strong', { text: `[${charterKindBadge(offer.kind)}] ${offer.title}` }),
          careerEl('span', { text: `${offer.summary} (${offer.sourceTag || offer.authority} · +${money(offer.reward)})` })),
        careerEl('div', { class: 'port-actions' },
          careerButton(full ? 'Log full' : 'Accept', `accept-charter-${offer.id}`, full, act(() => port.acceptCharter(offer.id))))));
    }
    if (!ch.active.length && !ch.offers.length) {
      section.append(careerEl('p', { class: 'port-note', text: 'No charters are posted on the quay today.' }));
    }
    return section;
  }

  function milestoneBanner(view, jumpTo) {
    const ms = view.nextMilestone;
    if (!ms) return null;
    const money = (n) => careerMoney(view.currency, n);
    const bar = careerEl('div', { class: 'port-milestone-bar' },
      careerEl('span', { class: 'port-milestone-fill' }));
    bar.firstElementChild.style.width = `${ms.progressPct}%`;
    const statusTxt = ms.ready
      ? `Ready now! (${money(ms.cost)})`
      : `${money(ms.purse)} / ${money(ms.cost)} · ${money(ms.remaining)} to go`;
    const box = careerEl('div', { class: `port-milestone-card${ms.ready ? ' is-ready' : ''}` },
      careerEl('div', { class: 'port-milestone-top' },
        careerEl('span', { class: 'port-milestone-kicker', text: 'NEXT SHIP MILESTONE' }),
        careerEl('strong', { class: 'port-milestone-title', text: ms.title }),
        careerEl('span', { class: 'port-milestone-meta', text: `${statusTxt}${ms.detail ? ` · ${ms.detail}` : ''}` })),
      bar);
    if (jumpTo && ms.sectionId) {
      const readyLabel = ms.sectionId === 'port-sec-fleet' ? 'Go to Squadron →' : 'Go to Yard →';
      box.append(careerButton(ms.ready ? readyLabel : 'View goal', 'jump-milestone', false, jumpTo(ms.sectionId), ms.ready ? 'port-primary' : ''));
    }
    return box;
  }

  function marketSection(view, jumpTo) {
    const money = (n) => careerMoney(view.currency, n);
    const room = view.hold.capacity - view.hold.used;
    const charterNeedsByGood = new Map();
    for (const c of view.charters?.active ?? []) {
      const targetT = charterRequiredTonnes(c);
      if (!c.goodId || !(targetT > 0)) continue;
      const entry = charterNeedsByGood.get(c.goodId) ?? { totalTarget: 0, dests: [] };
      entry.totalTarget += targetT;
      const dest = c.destinationPortName || c.targetName;
      if (dest && !entry.dests.includes(dest)) entry.dests.push(dest);
      charterNeedsByGood.set(c.goodId, entry);
    }
    const charterNeedFor = (good) => {
      const entry = charterNeedsByGood.get(good.id);
      return entry ? Math.max(0, entry.totalTarget - (good.held ?? 0)) : 0;
    };
    const rows = [...view.goods].sort((a, b) =>
      Number(charterNeedFor(b) > 0) - Number(charterNeedFor(a) > 0)
      || Number(b.held > 0) - Number(a.held > 0)
      || Number(Boolean(b.rumorHint)) - Number(Boolean(a.rumorHint))
      || Number(b.offered) - Number(a.offered)
      || a.name.localeCompare(b.name));
    const merchants = view.works?.shops?.length ? ` Dealing here: ${portWorksNamed(view.works.shops, 3)}${view.works.shops.length > 3 ? ` and ${view.works.shops.length - 3} more` : ''}.` : '';
    const rumorsCount = view.tradeRumors?.length ?? 0;
    const rumorNote = rumorsCount > 0
      ? ` ${rumorsCount} overseas price spread${rumorsCount === 1 ? '' : 's'} heard ashore marked below.`
      : ' Tip: ask waterfront vendors, taverners, or inspect the Market & Quay ashore to stamp overseas profit spreads.';
    const section = careerEl('section', { class: 'port-section', id: 'port-sec-market' }, careerEl('h3', { text: 'Market' }),
      careerEl('p', { class: 'port-note', text: `Per tonne: what it costs here, and what this market pays. Hold ${view.hold.used} of ${view.hold.capacity} t.${merchants}${rumorNote}` }));
    const msCard = milestoneBanner(view, jumpTo);
    if (msCard) section.append(msCard);
    if (view.marketClosed || rows.some((g) => g.closed)) {
      section.append(careerEl('p', { class: 'port-closed-banner', text: view.marketClosedReason || 'Market closed to trade — siege or quarantine in force. No buying or selling until the gates reopen.' }));
    }
    for (const good of rows) {
      const closed = Boolean(view.marketClosed || good.closed);
      const affordable = !closed && good.buy <= view.purse && room >= 1;
      const canBuy5 = affordable && room >= 5 && (!good.live || (good.availTonnes ?? 0) >= 5);
      const charterEntry = charterNeedsByGood.get(good.id) ?? null;
      const charterNeed = charterEntry ? Math.max(0, charterEntry.totalTarget - (good.held ?? 0)) : 0;
      const charterBuy = charterNeed > 0 ? computeCharterBuyOption(view, good, charterNeed).canBuy : 0;
      const actions = careerEl('div', { class: 'port-actions' });
      if (good.offered && !closed) {
        if (charterBuy > 1 && charterBuy !== 5) {
          actions.append(careerButton(`Buy ${charterBuy} (charter)`, `buy-charter-good-${good.id}`, false, act(() => port.buy(good.id, charterBuy)), 'port-primary'));
        }
        actions.append(careerButton('Buy 1', `buy-${good.id}`, !affordable, act(() => port.buy(good.id, 1)), charterBuy === 1 ? 'port-primary' : ''));
        actions.append(careerButton('Buy 5', `buy5-${good.id}`, !canBuy5, act(() => port.buy(good.id, 5)), charterBuy === 5 ? 'port-primary' : ''));
      }
      if (good.held > 0) {
        actions.append(careerButton('Sell 1', `sell-${good.id}`, closed, act(() => port.sell(good.id, 1))));
        actions.append(careerButton('Sell all', `sellall-${good.id}`, closed, act(() => port.sell(good.id))));
      }
      const stockText = good.live && !closed && good.offered ? ` · ${good.availTonnes} t stock` : '';
      let profitEl = null;
      if (good.held > 0 && Number.isFinite(good.avgCost) && Number.isFinite(good.unitProfit)) {
        const sign = good.unitProfit > 0 ? '+' : '';
        const cls = good.unitProfit > 0 ? 'port-profit-hint is-gain' : good.unitProfit < 0 ? 'port-profit-hint is-loss' : 'port-profit-hint';
        profitEl = careerEl('span', {
          class: cls,
          text: `Bought ${good.avgCost.toLocaleString('en-US')} → Pays ${good.sell.toLocaleString('en-US')} (${sign}${good.unitProfit.toLocaleString('en-US')}/t · ${sign}${good.totalProfit.toLocaleString('en-US')} ${view.currency.plural})`,
        });
      }
      let charterHintEl = null;
      if (charterNeed > 0) {
        const destLabel = charterEntry.dests.length ? ` for ${charterEntry.dests.join(' & ')}` : '';
        charterHintEl = careerEl('span', { class: 'port-rumor-hint', text: `Charter cargo: need ${charterNeed} t more${destLabel}` });
      } else if (charterEntry && good.held > 0) {
        const destLabel = charterEntry.dests.length ? ` for ${charterEntry.dests.join(' & ')}` : '';
        charterHintEl = careerEl('span', { class: 'port-profit-hint is-gain', text: `Charter cargo stowed (${good.held} t aboard${destLabel})` });
      }
      section.append(careerEl('div', { class: charterNeed > 0 ? 'port-row port-charter-active' : 'port-row', 'data-good': good.id },
        careerEl('div', { class: 'port-good' },
          careerEl('strong', { text: good.name }),
          careerEl('span', { text: `${closed ? 'Closed · ' : ''}${good.offered ? `Costs ${good.buy.toLocaleString('en-US')} · ` : ''}Pays ${good.sell.toLocaleString('en-US')}${stockText}${good.held ? ` · ${good.held} t aboard` : ''}` }),
          charterHintEl,
          profitEl,
          good.rumorHint ? careerEl('span', { class: 'port-rumor-hint', text: good.rumorHint }) : null),
        actions));
    }
    if (!rows.length) section.append(careerEl('p', { class: 'port-note', text: 'Nothing is traded here.' }));
    section.setAttribute('aria-label', `Market, purse ${money(view.purse)}`);
    return section;
  }
  function businessSection(view) {
    const money = (n) => careerMoney(view.currency, n);
    const row = (title, detail, button) => careerEl('div', { class: 'port-row' },
      careerEl('div', { class: 'port-good' }, careerEl('strong', { text: title }), careerEl('span', { text: detail })),
      careerEl('div', { class: 'port-actions' }, button));
    const { wages, stores, crew, ordnance, salvage, repair, works } = view;
    // Where each is done, by the town's own works (js/terrain.js portWorks), where its board stands.
    const tavern = works?.taverns?.[0] ?? null, keptBy = (work) => work.keeper ? `, kept by ${work.keeper}` : '';
    const storesAt = works?.stores?.length ? ` · from ${portWorksNamed(works.stores, 2)}` : '';
    const handsAt = tavern ? ` · hands are found at ${tavern.name}${keptBy(tavern)}` : '';
    const yardAt = repair.yard ? ` at ${repair.yard}` : works && !works.yard ? ' (no yard stands here)' : '';
    const salvageNote = repair.salvageSavings > 0 ? ` (−${money(repair.salvageSavings)} using ${repair.salvageTimberUsed} t salvaged timber)` : '';
    const storesLabel = stores.partial && stores.affordable
      ? `Buy +${stores.buyFood}d/+${stores.buyWater}d for ${money(stores.pay)}`
      : `Fill for ${money(stores.cost)}`;
    const crewLabel = crew.partial && crew.affordable
      ? `Hire ${crew.count} for ${money(crew.pay)}`
      : `Hire and tend for ${money(crew.cost)}`;
    const ordnanceLabel = ordnance?.partial && ordnance?.affordable
      ? `Restock ${Math.round(ordnance.frac * 100)}% for ${money(ordnance.pay)}`
      : `Restock magazine for ${money(ordnance?.cost ?? 0)}`;
    const repairLabel = repair.partial && repair.affordable
      ? `Patch ${Math.round(repair.frac * 100)}% for ${money(repair.pay)}`
      : `Repair for ${money(repair.cost)}`;
    const repairActions = [];
    if (repair.needed) repairActions.push(careerButton(repairLabel, 'repair', !repair.affordable, act(() => port.repair())));
    if (salvage?.canRepair) {
      repairActions.push(careerButton(`Jury-rig (${salvage.timberCost} t timber)`, 'jury-repair', false, act(() => port.juryRepairWithTimber())));
    }
    return careerEl('section', { class: 'port-section', id: 'port-sec-business' }, careerEl('h3', { text: 'Ship’s business' }),
      row('Harbor pilot', 'Takes her out past the bar to open water, ready for a course',
        careerButton(`Put to sea for ${money(view.pilotFee)}`, 'put-to-sea', false, () => { close(); port.putToSea(); })),
      row('Wages', wages.due > 0 ? `${money(wages.due)} owed for ${wages.days} days${wages.days > 30 ? ' (overdue — morale falling)' : ''}` : 'The crew are paid up',
        wages.due > 0 ? careerButton(view.purse >= wages.due ? 'Pay' : 'Pay what we can', 'pay-wages', view.purse < 1, act(() => port.payWages())) : null),
      row('Stores', `Food ${Math.ceil(stores.foodDays)} days, water ${Math.ceil(stores.waterDays)} days${storesAt}`,
        stores.cost > 0 ? careerButton(storesLabel, 'provision', !stores.affordable, act(() => port.provision())) : null),
      row('Hands', (crew.needed > 0 ? `${crew.able} of ${crew.total} fit for duty` : `All ${crew.total} fit for duty`) + handsAt,
        crew.needed > 0 ? careerButton(crewLabel, 'hire', !crew.affordable, act(() => port.hireCrew())) : null),
      row('Ordnance (Powder & Shot)', ordnance?.needed
        ? `Short ${ordnance.barrelsMissing} powder barrel${ordnance.barrelsMissing === 1 ? '' : 's'} & ${ordnance.shotsMissing} round${ordnance.shotsMissing === 1 ? '' : 's'} of shot`
        : 'Powder magazine and shot lockers full',
        ordnance?.needed ? careerButton(ordnanceLabel, 'resupply-ordnance', !ordnance.affordable, act(() => port.resupplyOrdnance())) : null),
      careerEl('div', { class: 'port-row' },
        careerEl('div', { class: 'port-good' },
          careerEl('strong', { text: 'Repairs' }),
          careerEl('span', { text: repair.needed
            ? `Hull ${Math.round((1 - repair.hull) * 100)}%, rig ${Math.round((1 - repair.rig) * 100)}%. ${repair.days} day${repair.days === 1 ? '' : 's'} ${repair.limit < 1 ? 'patching on the beach' : 'in the yard'}${yardAt}${salvageNote}${salvage?.timber ? ` · ${salvage.timber} t timber aboard` : ''}`
            : `Hull ${Math.round((1 - repair.hull) * 100)}%, rig ${Math.round((1 - repair.rig) * 100)}%${repair.limit < 1 ? '. No more can be done here' : ''}${repair.limit < 1 ? yardAt : ''}${salvage?.timber ? ` · ${salvage.timber} t timber aboard` : ''}` })),
        careerEl('div', { class: 'port-actions' }, ...repairActions)));
  }
  function yardSection(view) {
    const refits = view.refits ?? [];
    const commissions = view.commissions ?? [];
    if (!view.ships.length && !refits.length && !commissions.length) return null;
    const money = (n) => careerMoney(view.currency, n);
    const builtAt = view.works?.yard?.name ? `Built at ${view.works.yard.name}. ` : '';
    const tradeNote = view.ships.length ? `Your present hull is worth ${money(view.ships[0].tradeIn)} in part exchange.` : '';
    const section = careerEl('section', { class: 'port-section', id: 'port-sec-yard' }, careerEl('h3', { text: 'Shipyard & Refits' }),
      careerEl('p', { class: 'port-note', text: `${builtAt}${tradeNote || 'Permanent shipwright refits and commissioned hulls.'}` }));
    if (refitNotice) {
      section.append(careerEl('p', {
        class: 'port-refit-banner',
        role: 'status',
        text: `✓ ${refitNotice.name} fitted (${refitNotice.days} day${refitNotice.days === 1 ? '' : 's'} in yard) — ${refitNotice.desc}`,
      }));
    }
    const rb = view.refitBonuses ?? {};
    const capPills = [
      { label: `Hold ${view.hold.capacity} t`, boosted: (rb.cargoBonusTonnes ?? 0) > 0 },
      { label: `Hull ${Math.round((rb.hullEnergyMultiplier ?? 1) * 100)}%`, boosted: (rb.hullEnergyMultiplier ?? 1) > 1.001 },
      { label: (rb.dragMultiplier ?? 1) < 0.999 ? `Drag −${Math.round((1 - rb.dragMultiplier) * 100)}%` : 'Hull Drag 100%', boosted: (rb.dragMultiplier ?? 1) < 0.999 },
      { label: `Sails ${Math.round((rb.sailDriveMultiplier ?? 1) * 100)}%`, boosted: (rb.sailDriveMultiplier ?? 1) > 1.001 },
      { label: `Guns ${Math.round((rb.firepowerMultiplier ?? 1) * 100)}%`, boosted: (rb.firepowerMultiplier ?? 1) > 1.001 },
    ];
    if ((rb.medicineBonus ?? 0) > 0.001) {
      capPills.push({ label: `Scurvy −${Math.round(rb.medicineBonus * 100)}%`, boosted: true });
    }
    const capStrip = careerEl('div', { class: 'port-capabilities-strip', 'aria-label': 'Active vessel capabilities' });
    for (const pill of capPills) {
      capStrip.append(careerEl('span', { class: `port-cap-pill${pill.boosted ? ' is-boosted' : ''}`, text: pill.label }));
    }
    section.append(capStrip);
    for (const refit of refits) {
      const badge = refit.installed
        ? careerEl('span', { class: 'port-refit-installed', text: 'Installed ✓' })
        : careerButton(
            refit.available ? `Install (${money(refit.cost)} · ${refit.days}d)` : 'Needs yard',
            `refit-${refit.id}`,
            !refit.available || refit.cost > view.purse,
            act(() => {
              if (port.buyRefit(refit.id)) {
                refitNotice = { id: refit.id, name: refit.name, days: refit.days, desc: refit.desc };
                anchorSectionId = 'port-sec-yard';
              }
            }),
          );
      section.append(careerEl('div', { class: `port-row${refitNotice?.id === refit.id ? ' is-fresh-refit' : ''}`, 'data-refit': refit.id },
        careerEl('div', { class: 'port-good' },
          careerEl('strong', { text: refit.name }),
          careerEl('span', { text: refit.desc })),
        careerEl('div', { class: 'port-actions' }, badge)));
    }
    for (const ship of view.ships) {
      section.append(careerEl('div', { class: 'port-row' },
        careerEl('div', { class: 'port-good' }, careerEl('strong', { text: ship.name }),
          careerEl('span', { text: ship.fits ? `Carries ${ship.capacity} t` : `Carries ${ship.capacity} t, less than the cargo aboard` })),
        careerEl('div', { class: 'port-actions' }, careerButton(`Buy for ${money(ship.cost)}`, `ship-${ship.id}`, !ship.fits || ship.cost > view.purse, () => port.buyShip(ship.id)))));
    }
    for (const ship of commissions) {
      section.append(careerEl('div', { class: 'port-row', 'data-commission': ship.id },
        careerEl('div', { class: 'port-good' },
          careerEl('strong', { text: `Commission: ${ship.name}` }),
          careerEl('span', { text: ship.unlocked ? `${ship.note} Trade-in ${money(ship.tradeIn)}.` : `${ship.note} (${ship.lockReason})` })),
        careerEl('div', { class: 'port-actions' },
          careerButton(
            ship.unlocked ? `Commission (${money(ship.cost)})` : 'Locked',
            `commission-${ship.id}`,
            !ship.unlocked || !ship.fits || ship.cost > view.purse,
            () => port.buyCommissionShip(ship.id),
          ))));
    }
    return section;
  }
  function fleetSection(view) {
    const fl = view.fleet;
    if (!fl) return null;
    const money = (n) => careerMoney(view.currency, n);
    const section = careerEl('section', { class: 'port-section', id: 'port-sec-fleet' },
      careerEl('h3', { text: `Squadron & Consorts (${fl.consorts.length}/${fl.max})` }),
      careerEl('p', { class: 'port-note', text: fl.consorts.length
        ? `Your consorts sail in company with your flagship, adding +${fl.cargoBonus} t cargo capacity and supporting broadsides.`
        : 'Commission consort hulls here or add captured prizes at sea to sail a multi-ship squadron.' }));
    for (const c of fl.consorts) {
      section.append(careerEl('div', { class: 'port-row', 'data-consort': c.id },
        careerEl('div', { class: 'port-good' },
          careerEl('strong', { text: c.name }),
          careerEl('span', { text: `Hull ${Math.round((c.hullIntegrity ?? 1) * 100)}% · +${c.cargoBonus} t hold · Order: ${c.order}` })),
        careerEl('div', { class: 'port-actions' },
          careerButton(`Sell (${money(c.resale)})`, `sell-consort-${c.id}`, false, act(() => port.sellConsort(c.id))))));
    }
    const atCap = fl.consorts.length >= fl.max;
    for (const offer of fl.offers) {
      section.append(careerEl('div', { class: 'port-row' },
        careerEl('div', { class: 'port-good' },
          careerEl('strong', { text: `Add consort: ${offer.name}` }),
          careerEl('span', { text: `Adds +${offer.cargoBonus} t squadron cargo hold and escort broadside.` })),
        careerEl('div', { class: 'port-actions' },
          careerButton(atCap ? 'Squadron full' : `Commission (${money(offer.price)})`, `buy-consort-${offer.id}`, atCap || offer.price > view.purse, act(() => port.commissionConsort(offer.id))))));
    }
    return section;
  }
  function retireSection(view) {
    const cap = view.captainProfile ?? null;
    const capAge = Number.isFinite(view.captainAge) ? Math.round(view.captainAge) : 26;
    const capHon = cap ? captainHonorifics(cap) : { title: 'Captain' };
    const dynasty = view.dynasty ?? { generation: 1, ancestors: [] };
    const canHeir = typeof port.passHelmToHeir === 'function';
    const section = careerEl('section', { class: 'port-section', id: 'port-sec-retire' },
      careerEl('h3', { text: 'Dynasty & Retirement' }),
      careerEl('p', { class: 'port-note', text: `${cap ? `${capHon.title} ${cap.name} · Age ${capAge} (${captainLifeStageLabel(capAge)}) · Generation ${dynasty.generation}. ` : ''}All you own comes to ${careerMoney(view.currency, view.worth)}.` }));

    if (dynasty.ancestors?.length) {
      const list = careerEl('div', { class: 'port-dynasty-list' });
      for (const anc of dynasty.ancestors) {
        list.append(careerEl('div', { class: 'port-dynasty-row' },
          careerEl('strong', { text: `Gen ${anc.generation} · ${anc.name}` }),
          careerEl('span', { text: `Retired age ${Math.round(anc.ageAtRetirement ?? anc.retiredAge ?? 55)} · ${careerMoney(view.currency, anc.worth ?? 0)}` })));
      }
      section.append(list);
    }

    if (heirMessage) {
      section.append(careerEl('p', { class: 'port-note port-heir-notice', role: 'status', text: heirMessage }));
    }

    if (canHeir) {
      const box = careerEl('div', { class: 'port-heir-box' });
      const showForm = heirOpen || capAge >= 52;
      if (!showForm) {
        box.append(
          careerEl('p', { class: 'port-note', text: 'When ready, pass your vessel, squadron, refits, and purse to your heir (+18–22 years, inherited Mendelian biometrics).' }),
          careerButton('Retire & Pass Helm to Heir', 'open-heir', false, () => { heirOpen = true; heirMessage = null; scrollToHeirBox = true; render(); }, 'port-primary'),
        );
      } else {
        const surname = cap?.name ? String(cap.name).trim().split(/\s+/).slice(-1)[0] : 'Mendes';
        const nameInput = careerEl('input', {
          type: 'text',
          class: 'port-heir-input',
          value: heirName,
          placeholder: `Heir name (e.g. ${heirSex === 'female' ? 'Beatriz' : 'Afonso'} ${surname})`,
          'aria-label': 'Heir name',
        });
        nameInput.oninput = () => { heirName = nameInput.value; };

        const sexRow = careerEl('div', { class: 'port-heir-row' },
          careerEl('span', { class: 'port-heir-label', text: 'Heir' }),
          careerEl('div', { class: 'port-heir-seg' },
            careerButton('Female', 'heir-sex-female', false, () => { heirSex = 'female'; render(); }, heirSex === 'female' ? 'is-active' : ''),
            careerButton('Male', 'heir-sex-male', false, () => { heirSex = 'male'; render(); }, heirSex === 'male' ? 'is-active' : ''),
          ));

        const ancSelect = careerEl('select', { class: 'port-heir-select', 'aria-label': 'Second parent ancestry' });
        for (const a of CAPTAIN_ANCESTRIES) {
          const opt = careerEl('option', { value: a.id, text: a.label });
          if (a.id === heirSpouseAncestry) opt.selected = true;
          ancSelect.append(opt);
        }
        ancSelect.onchange = () => { heirSpouseAncestry = ancSelect.value; };
        const ancRow = careerEl('div', { class: 'port-heir-row' },
          careerEl('span', { class: 'port-heir-label', text: 'Other parent' }),
          ancSelect);

        const actions = careerEl('div', { class: 'port-actions' },
          careerButton('Pass Helm to Heir (+20 yrs)', 'confirm-heir', false, () => {
            standDownRetire();
            const res = port.passHelmToHeir({
              heirName: heirName.trim(),
              heirSex,
              spouseAncestry: heirSpouseAncestry,
            });
            if (res?.ok || res?.heirProfile) {
              const heir = res.heirProfile ?? res.heir;
              heirOpen = false;
              heirName = '';
              const nextHon = captainHonorifics(heir);
              const heirAge = Math.round(res.heirAge ?? captainAgeAt(heir, res.nextDateMs));
              const yrs = res.yearsPassed ?? res.yearsElapsed ?? 20;
              heirMessage = `Generation ${res.dynasty.generation}: ${nextHon.title} ${heir.name} (age ${heirAge}) takes the helm ${yrs} years on.`;
              anchorSectionId = 'port-sec-retire';
              render();
            }
          }, 'port-primary'),
          careerButton('Cancel', 'cancel-heir', false, () => { heirOpen = false; render(); }));

        box.append(
          careerEl('p', { class: 'port-note', text: 'Your flagship, squadron, refits, and purse pass to the next generation. Calendar advances 18–22 years and your heir inherits blended 48-locus traits.' }),
          nameInput,
          sexRow,
          ancRow,
          actions,
        );
      }
      section.append(box);
    }

    section.append(
      careerEl('p', { class: 'port-note', text: 'Or close the logbook altogether — final retirement ends this career.' }),
      careerButton(retireArmed ? 'Leave the sea for good?' : 'Retire ashore (End career)', 'retire', false, () => {
        if (!retireArmed) {
          retireArmed = true; retireArmedAt = performance.now();
          retireTimer = setTimeout(() => { standDownRetire(); render(); }, RETIRE_STAND_DOWN_MS);
          render();
          return;
        }
        if (performance.now() - retireArmedAt < RETIRE_SETTLE_MS) return;
        standDownRetire();
        document.removeEventListener('keydown', onKey);
        backdrop.remove();
        port.retire();
      }, retireArmed ? 'port-danger' : ''));
    return section;
  }
  let activeNavSection = 'port-sec-charters';
  function render() {
    const view = port.view();
    if (!view) { close(); return; }
    const focused = document.activeElement?.dataset?.action, scroll = card.scrollTop;
    const syncNavHighlight = (secId) => {
      activeNavSection = secId;
      for (const b of card.querySelectorAll('.port-nav .port-button')) {
        if (b.dataset.sec === secId) b.setAttribute('aria-current', 'true');
        else b.removeAttribute('aria-current');
      }
    };
    const jumpTo = (id) => () => {
      syncNavHighlight(id);
      const target = card.querySelector(`#${id}`);
      if (!target) return;
      const stickyH = card.querySelector('.port-sticky-chrome')?.offsetHeight ?? 120;
      if (typeof card.scrollTo === 'function') {
        card.scrollTo({ top: Math.max(0, target.offsetTop - stickyH - 2), behavior: 'smooth' });
      } else {
        target.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      }
    };
    const makeNavBtn = (label, action, secId) => {
      const b = careerButton(label, action, false, jumpTo(secId));
      b.dataset.sec = secId;
      if (activeNavSection === secId) b.setAttribute('aria-current', 'true');
      return b;
    };
    const nav = careerEl('nav', { class: 'port-nav', 'aria-label': 'Port sections' },
      makeNavBtn('Charters', 'nav-charters', 'port-sec-charters'),
      makeNavBtn('Market', 'nav-market', 'port-sec-market'),
      makeNavBtn('Ship’s business', 'nav-business', 'port-sec-business'),
      makeNavBtn('Refits & Yard', 'nav-yard', 'port-sec-yard'),
      makeNavBtn('Squadron', 'nav-fleet', 'port-sec-fleet'),
      makeNavBtn('Dynasty', 'nav-dynasty', 'port-sec-retire'));
    const prevAnchorEl = anchorSectionId ? card.querySelector(`#${anchorSectionId}`) : null;
    const prevAnchorTop = prevAnchorEl ? prevAnchorEl.offsetTop - card.scrollTop : null;
    card.replaceChildren(
      careerEl('div', { class: 'port-sticky-chrome' },
        careerEl('header', { class: 'port-header' },
          careerEl('div', {},
            careerEl('h2', { id: 'port-panel-title', text: view.port.name }),
            careerEl('p', { class: 'port-note', text: [view.power ? `${view.power} port` : null, getDateLabel()].filter(Boolean).join(' · ') })),
          careerEl('p', { class: 'port-purse', role: 'status', text: careerMoney(view.currency, view.purse) }),
          careerEl('button', { type: 'button', class: 'port-close', 'aria-label': 'Back to the ship', text: '✕', onclick: close })),
        nav),
      mateBanner(view),
      standingBanner(view) ?? '',
      chartersSection(view, jumpTo),
      marketSection(view, jumpTo),
      businessSection(view),
      yardSection(view) ?? '',
      fleetSection(view) ?? '',
      retireSection(view));
    if (anchorSectionId) {
      const nextAnchorEl = card.querySelector(`#${anchorSectionId}`);
      if (nextAnchorEl) {
        if (prevAnchorTop != null) card.scrollTop = Math.max(0, nextAnchorEl.offsetTop - prevAnchorTop);
        else nextAnchorEl.scrollIntoView?.({ block: 'start' });
      } else {
        card.scrollTop = scroll;
      }
      anchorSectionId = null;
    } else {
      card.scrollTop = scroll;
    }
    if (scrollToHeirBox) {
      scrollToHeirBox = false;
      const heirEl = card.querySelector('.port-heir-box');
      if (heirEl) {
        heirEl.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        if (typeof globalThis.requestAnimationFrame === 'function') {
          globalThis.requestAnimationFrame(() => heirEl.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }));
        }
      }
    }
    const again = focused && card.querySelector(`[data-action="${focused}"]`);
    if (again && !again.disabled) again.focus({ preventScroll: true });
  }
  parent.append(backdrop);
  document.body?.classList?.add('port-open');
  render();
  card.querySelector('.port-close')?.focus();
  return { element: backdrop, close, refresh: render };
}

// Diegetic 1-card Captain's Log opening banner shown on a fresh Career start at Lisbon dock.
export function showOpeningLogCard(parent, { portName = 'Lisbon', purse = 400, currency = { singular: 'peso', plural: 'pesos' }, onWalkTown = null, onPortBusiness = null, onCastOff = null, onCustomizeCaptain = null, onDismiss = null } = {}) {
  parent.querySelector?.('#career-opening-card')?.remove();
  const card = careerEl('aside', { id: 'career-opening-card', role: 'region', 'aria-labelledby': 'opening-log-title' });
  const dismiss = () => { card.remove(); onDismiss?.(); };
  card.append(
    careerEl('div', { class: 'opening-log-head' },
      careerEl('span', { class: 'opening-log-kicker', text: `CAPTAIN’S LOG · ${portName.toUpperCase()}, 1550` }),
      careerEl('button', { type: 'button', class: 'opening-log-close', 'aria-label': 'Dismiss log', text: '✕', onclick: dismiss })),
    careerEl('h2', { id: 'opening-log-title', text: 'A Master Without a Patron' }),
    careerEl('p', { class: 'opening-log-body', text: `Your caravel lies fast alongside Ribeira das Naus. Your chest holds ${careerMoney(currency, purse)}, crew wages fall due in thirty days, and your quarterdeck has no First Mate yet. Go ashore, talk with townsfolk and taverners to follow leads and rumours to the best mariner in port, and recruit them to serve as your First Mate.` }),
    careerEl('div', { class: 'opening-log-actions' },
      onWalkTown ? careerButton('Walk the town', 'opening-walk', false, () => { dismiss(); onWalkTown(); }, 'port-primary') : null,
      onPortBusiness ? careerButton('Harbour Master & Market', 'opening-port', false, () => { dismiss(); onPortBusiness(); }) : null,
      onCustomizeCaptain ? careerButton('Customize Captain', 'opening-customize', false, () => { dismiss(); onCustomizeCaptain(); }) : null,
      onCastOff ? careerButton('Cast off', 'opening-sail', false, () => { dismiss(); onCastOff(); }) : null));
  parent.append(card);
  return card;
}

export function showForageCard(parent, { coastName = 'Uncharted Coast', climateLabel = 'Temperate shore', cooldownDays = 0, provisionsPreview = '', careenPreview = '', onProvisions = null, onCareen = null, onClose = null } = {}) {
  parent.querySelector?.('#forage-card')?.remove();
  const card = careerEl('aside', { id: 'forage-card', role: 'dialog', 'aria-labelledby': 'forage-card-title' });
  const close = () => { card.remove(); onClose?.(); };
  card.append(
    careerEl('div', { class: 'opening-log-head' },
      careerEl('span', { class: 'opening-log-kicker', text: `SHORE PARTY · ${String(coastName).toUpperCase()}` }),
      careerEl('button', { type: 'button', class: 'opening-log-close', 'aria-label': 'Close shore party', text: '✕', onclick: close })),
    careerEl('h2', { id: 'forage-card-title', text: 'Send Boats Ashore' }),
    careerEl('p', { class: 'opening-log-body', text: cooldownDays > 0
      ? `This stretch of coast (${climateLabel}) was recently foraged. Wait ${cooldownDays} day${cooldownDays === 1 ? '' : 's'} or sail farther along the littoral.`
      : `${climateLabel}. Send the ship’s boat ashore for fresh springs and wild greens to stem scurvy, or fell spars to careen the hull.` }),
    careerEl('div', { class: 'opening-log-actions' },
      careerButton(provisionsPreview || 'Forage Water & Wild Produce (0.5d)', 'forage-provisions', cooldownDays > 0, () => { close(); onProvisions?.(); }, 'port-primary'),
      careerButton(careenPreview || 'Cut Timber & Careen Hull (1d)', 'forage-careen', cooldownDays > 0, () => { close(); onCareen?.(); })),
  );
  parent.append(card);
  return card;
}

// How a life at sea ended. Only what the game actually tracked is shown.
export function showCareerEnding(parent, ending, { onNewLife = () => {} } = {}) {
  const money = careerMoney(ending.currency, ending.worth);
  const lines = [
    ['Worth', money],
    ['Years at sea', ending.years.toFixed(1)],
    ['Ports of call', String(ending.ports)],
    ['Tonnes traded', Math.round(ending.tonnesTraded).toLocaleString('en-US')],
    ['Prizes taken', String(ending.prizesTaken)],
    ['Ships lost', String(ending.shipsLost)],
    ['Hands lost', String(ending.handsLost)],
  ];
  const list = careerEl('dl', { class: 'career-ending-lines' });
  for (const [term, value] of lines) list.append(careerEl('div', {}, careerEl('dt', { text: term }), careerEl('dd', { text: value })));
  const again = careerEl('button', { type: 'button', class: 'career-continue', text: 'Begin a new life', onclick: onNewLife });
  const backdrop = careerEl('div', { id: 'career-prompt', class: 'career-ending' },
    careerEl('div', { class: 'career-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'career-ending-title' },
      careerEl('h2', { id: 'career-ending-title', text: ending.title }),
      careerEl('p', { class: 'career-summary', text: `Retired ashore at ${ending.portName}, ${formatJulianDate(ending.dateMs)}.` }),
      list,
      careerEl('div', { class: 'career-actions' }, again)));
  parent.append(backdrop);
  again.focus();
  return backdrop;
}

// Persistent collapsible Active Charters HUD strip docked cleanly beneath #sailing-instruments (top-left).
export function createMissionTracker(parent, { onPlot = () => {}, onOpenChart = () => {} } = {}) {
  const root = careerEl('aside', { id: 'mission-hud', 'aria-label': 'Active Charters', hidden: true });
  const headerBtn = careerEl('button', { type: 'button', class: 'mission-hud-head', 'aria-expanded': 'true' });
  const titleEl = careerEl('span', { class: 'mission-hud-title', text: 'CHARTERS' });
  const chevEl = careerEl('span', { class: 'mission-hud-chev', text: '▾' });
  headerBtn.append(titleEl, chevEl);
  const listEl = careerEl('div', { class: 'mission-hud-list' });
  let collapsed = false;
  headerBtn.onclick = () => {
    collapsed = !collapsed;
    headerBtn.setAttribute('aria-expanded', String(!collapsed));
    listEl.hidden = collapsed;
    chevEl.textContent = collapsed ? '▸' : '▾';
  };
  root.append(headerBtn, listEl);
  parent.append(root);

  let lastSig = '';
  function update(items = []) {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) {
      if (!root.hidden) root.hidden = true;
      lastSig = '';
      return;
    }
    root.hidden = false;
    const sig = list.map((it) => `${it.id}|${it.badge}|${it.title}|${it.detail}|${it.navLine}|${it.tracked ? 1 : 0}|${it.inZone ? 1 : 0}|${it.ready ? 1 : 0}`).join('||');
    if (sig === lastSig) return;
    lastSig = sig;
    titleEl.textContent = `CHARTERS (${list.length}/3)`;
    listEl.replaceChildren(...list.map((it) => {
      const row = careerEl('div', {
        class: `mission-hud-row${it.isCorsairZone ? ' is-corsair' : ''}${it.inZone ? ' is-in-zone' : ''}${it.ready ? ' is-ready' : ''}${it.tracked ? ' is-tracked' : ''}`,
        'data-charter-id': it.id,
      });
      const main = careerEl('div', { class: 'mission-hud-main' },
        careerEl('strong', { text: `${it.glyph} ${it.title}` }),
        careerEl('span', { class: 'mission-hud-detail', text: it.detail }),
        careerEl('span', { class: 'mission-hud-nav', text: it.navLine }),
      );
      const btns = careerEl('div', { class: 'mission-hud-actions' });
      const plotBtn = careerEl('button', { type: 'button', text: 'Plot', title: 'Lay compass course for the helmsman' });
      plotBtn.onclick = (e) => { e.stopPropagation(); onPlot(it.charter); };
      const chartBtn = careerEl('button', { type: 'button', text: 'Chart', title: 'Plot course and open Carta de Marear' });
      chartBtn.onclick = (e) => { e.stopPropagation(); onOpenChart(it.charter); };
      btns.append(plotBtn, chartBtn);
      row.onclick = () => onPlot(it.charter);
      row.append(main, btns);
      return row;
    }));
  }

  return { root, update };
}

// Collapsible live Captain Appearance customizer mounted inside #captain-panel.
// Every slider/swatch/toggle writes directly into the captain's 48-locus diploid genome
// and GPU age/sex state with zero page reload and zero DOM teardown during drags.
export function mountCaptainCustomizer(parent, {
  getProfile = () => normalizeCaptainProfile(),
  getDateMs = () => Date.UTC(1550, 2, 24, 8, 0, 0),
  getDynasty = () => ({ generation: 1, ancestors: [] }),
  onChange = () => {},
  onOpenPreview = null,
  onClosePreview = null,
} = {}) {
  const details = careerEl('details', { id: 'captain-customizer', class: 'cc-panel' });
  const summaryTitle = careerEl('span', { class: 'cc-summary-title', text: 'Captain Identity & Appearance' });
  const summaryMeta = careerEl('span', { class: 'cc-summary-meta', text: '' });
  const summary = careerEl('summary', { class: 'cc-summary' }, summaryTitle, summaryMeta);
  const body = careerEl('div', { class: 'cc-body' });
  details.append(summary, body);

  let lastSexRendered = null;
  let randCounter = 1;

  const current = () => normalizeCaptainProfile(getProfile?.(), getDateMs());
  const emitPatch = (patch) => {
    const base = current();
    const next = normalizeCaptainProfile({ ...base, ...patch }, getDateMs());
    onChange(next);
    syncControls(next);
  };

  // Name + Randomize row
  const nameInput = careerEl('input', { type: 'text', class: 'cc-name-input', 'aria-label': 'Captain name', maxlength: '40' });
  nameInput.oninput = () => {
    const v = nameInput.value.trim();
    if (v) emitPatch({ name: v });
  };
  const randBtn = careerEl('button', { type: 'button', class: 'cc-rand-btn', text: 'Randomize' });
  randBtn.onclick = () => {
    const base = current();
    const next = randomizeCaptainProfile({
      sex: base.sex,
      dateMs: getDateMs(),
      seed: ((Date.now() ^ (randCounter++ * 2654435761)) >>> 0) || 1,
    });
    onChange(next);
    syncControls(next);
  };
  const nameRow = careerEl('div', { class: 'cc-row cc-name-row' }, nameInput, randBtn);

  // Female / Male live physical body toggle
  const femaleBtn = careerEl('button', { type: 'button', class: 'cc-seg-btn', text: 'Female (Capitã)', 'data-sex': 'female' });
  const maleBtn = careerEl('button', { type: 'button', class: 'cc-seg-btn', text: 'Male (Capitão)', 'data-sex': 'male' });
  femaleBtn.onclick = () => {
    const base = current();
    if (base.sex === 'female') return;
    const patch = { sex: 'female', hairStyle: 'bun', facialHair: 'none', genomeHex: null };
    if (base.name === 'Diogo Vasconcelos') patch.name = 'Inês Vasconcelos';
    emitPatch(patch);
  };
  maleBtn.onclick = () => {
    const base = current();
    if (base.sex === 'male') return;
    const patch = { sex: 'male', hairStyle: 'wavy', genomeHex: null };
    if (base.name === 'Inês Vasconcelos') patch.name = 'Diogo Vasconcelos';
    emitPatch(patch);
  };
  const sexGroup = careerEl('div', { class: 'cc-seg-group', role: 'group', 'aria-label': 'Captain body' }, femaleBtn, maleBtn);

  // Helper to build a labeled live range slider without rebuilding DOM on drag
  const makeSlider = ({ id, label, min, max, step = 1, format = (v) => String(v), onInput }) => {
    const valEl = careerEl('span', { class: 'cc-slider-val' });
    const input = careerEl('input', { type: 'range', id, class: 'cc-range', min: String(min), max: String(max), step: String(step) });
    input.oninput = () => {
      const n = Number(input.value);
      valEl.textContent = format(n);
      onInput(n);
    };
    const row = careerEl('label', { class: 'cc-slider-row', for: id },
      careerEl('span', { class: 'cc-slider-head' }, careerEl('span', { text: label }), valEl),
      input);
    return { row, input, valEl, format };
  };

  const ageSlider = makeSlider({
    id: 'cc-age',
    label: 'Age',
    min: CAPTAIN_MIN_AGE,
    max: CAPTAIN_MAX_AGE,
    step: 1,
    format: (v) => `${Math.round(v)} · ${captainLifeStageLabel(v)}`,
    onInput: (age) => emitPatch({ birthDateMs: birthDateForAge(age, getDateMs()) }),
  });

  // Ancestry select
  const ancestrySelect = careerEl('select', { id: 'cc-ancestry', class: 'cc-select', 'aria-label': 'Ancestry' });
  for (const a of CAPTAIN_ANCESTRIES) ancestrySelect.append(careerEl('option', { value: a.id, text: a.label }));
  ancestrySelect.onchange = () => {
    const anc = CAPTAIN_ANCESTRIES.find((a) => a.id === ancestrySelect.value) ?? CAPTAIN_ANCESTRIES[0];
    emitPatch({ ancestry: anc.id, skinTone: anc.defaultSkin, hairCurl: anc.defaultCurl, genomeHex: null });
  };
  const ancestryRow = careerEl('label', { class: 'cc-field-row', for: 'cc-ancestry' },
    careerEl('span', { class: 'cc-label', text: 'Ancestry' }),
    ancestrySelect);

  const skinSlider = makeSlider({
    id: 'cc-skin',
    label: 'Complexion',
    min: 0,
    max: 100,
    format: (v) => `${Math.round(v)}%`,
    onInput: (v) => emitPatch({ skinTone: v / 100, genomeHex: null }),
  });
  const heightSlider = makeSlider({
    id: 'cc-height',
    label: 'Stature',
    min: 0,
    max: 100,
    format: (v) => `${Math.round(156 + v * 0.34)} cm`,
    onInput: (v) => emitPatch({ stature: v / 100, genomeHex: null }),
  });
  const buildSlider = makeSlider({
    id: 'cc-build',
    label: 'Build',
    min: 0,
    max: 100,
    format: (v) => (v < 30 ? 'Lean' : v < 70 ? 'Athletic' : 'Broad'),
    onInput: (v) => emitPatch({ build: v / 100, genomeHex: null }),
  });
  const curlSlider = makeSlider({
    id: 'cc-curl',
    label: 'Hair curl',
    min: 0,
    max: 100,
    format: (v) => (v < 25 ? 'Straight' : v < 60 ? 'Wavy' : 'Coiled'),
    onInput: (v) => emitPatch({ hairCurl: v / 100, genomeHex: null }),
  });

  const makeSwatches = (label, list, key, clearGenome = true) => {
    const wrap = careerEl('div', { class: 'cc-swatch-list' });
    const btns = new Map();
    for (const item of list) {
      const btn = careerEl('button', {
        type: 'button',
        class: 'cc-swatch',
        title: item.label,
        'aria-label': `${label}: ${item.label}`,
        'data-swatch': item.id,
      });
      btn.style.backgroundColor = item.hex;
      btn.onclick = () => emitPatch(clearGenome ? { [key]: item.id, genomeHex: null } : { [key]: item.id });
      btns.set(item.id, btn);
      wrap.append(btn);
    }
    const row = careerEl('div', { class: 'cc-swatch-row' },
      careerEl('span', { class: 'cc-label', text: label }),
      wrap);
    return {
      row,
      setActive: (id) => {
        for (const [k, btn] of btns) {
          const on = k === id;
          btn.classList.toggle('is-active', on);
          btn.setAttribute('aria-pressed', String(on));
        }
      },
    };
  };

  const hairSwatches = makeSwatches('Hair', CAPTAIN_HAIR_SWATCHES, 'hairColor', true);
  const eyeSwatches = makeSwatches('Eyes', CAPTAIN_EYE_SWATCHES, 'eyeColor', true);
  const coatSwatches = makeSwatches('Coat', CAPTAIN_COAT_SWATCHES, 'coatColor', false);

  const hairStyleWrap = careerEl('div', { class: 'cc-pill-list' });
  const hairStyleRow = careerEl('div', { class: 'cc-field-row cc-pill-row' },
    careerEl('span', { class: 'cc-label', text: 'Hair style' }),
    hairStyleWrap);

  const beardWrap = careerEl('div', { class: 'cc-pill-list' });
  const beardRow = careerEl('div', { class: 'cc-field-row cc-pill-row' },
    careerEl('span', { class: 'cc-label', text: 'Beard' }),
    beardWrap);

  const dynastyFoot = careerEl('div', { class: 'cc-dynasty-foot' });

  body.append(
    nameRow,
    sexGroup,
    ageSlider.row,
    ancestryRow,
    skinSlider.row,
    heightSlider.row,
    buildSlider.row,
    curlSlider.row,
    hairSwatches.row,
    eyeSwatches.row,
    coatSwatches.row,
    hairStyleRow,
    beardRow,
    dynastyFoot,
  );

  function rebuildStylePills(profile) {
    const styles = profile.sex === 'female' ? CAPTAIN_HAIR_STYLES_FEMALE : CAPTAIN_HAIR_STYLES_MALE;
    hairStyleWrap.replaceChildren(...styles.map((st) => {
      const btn = careerEl('button', {
        type: 'button',
        class: `cc-pill${profile.hairStyle === st.id ? ' is-active' : ''}`,
        text: st.label,
        'data-hair-style': st.id,
        'aria-pressed': String(profile.hairStyle === st.id),
      });
      btn.onclick = () => emitPatch({ hairStyle: st.id });
      return btn;
    }));

    beardRow.hidden = profile.sex !== 'male';
    if (profile.sex === 'male') {
      beardWrap.replaceChildren(...CAPTAIN_FACIAL_HAIR.map((fh) => {
        const btn = careerEl('button', {
          type: 'button',
          class: `cc-pill${profile.facialHair === fh.id ? ' is-active' : ''}`,
          text: fh.label,
          'data-facial-hair': fh.id,
          'aria-pressed': String(profile.facialHair === fh.id),
        });
        btn.onclick = () => emitPatch({ facialHair: fh.id });
        return btn;
      }));
    }
    lastSexRendered = profile.sex;
  }

  function syncControls(profile = current()) {
    const age = Math.round(captainAgeAt(profile, getDateMs()));
    const hon = captainHonorifics(profile);
    const dyn = getDynasty?.() ?? { generation: 1, ancestors: [] };
    summaryMeta.textContent = `${hon.title} ${profile.name} · ${age}`;

    if (document.activeElement !== nameInput) nameInput.value = profile.name;
    femaleBtn.classList.toggle('is-active', profile.sex === 'female');
    femaleBtn.setAttribute('aria-pressed', String(profile.sex === 'female'));
    maleBtn.classList.toggle('is-active', profile.sex === 'male');
    maleBtn.setAttribute('aria-pressed', String(profile.sex === 'male'));

    ageSlider.input.value = String(age);
    ageSlider.valEl.textContent = ageSlider.format(age);
    ancestrySelect.value = profile.ancestry;

    const sk = Math.round(profile.skinTone * 100);
    skinSlider.input.value = String(sk);
    skinSlider.valEl.textContent = skinSlider.format(sk);

    const ht = Math.round(profile.stature * 100);
    heightSlider.input.value = String(ht);
    heightSlider.valEl.textContent = heightSlider.format(ht);

    const bd = Math.round(profile.build * 100);
    buildSlider.input.value = String(bd);
    buildSlider.valEl.textContent = buildSlider.format(bd);

    const cr = Math.round(profile.hairCurl * 100);
    curlSlider.input.value = String(cr);
    curlSlider.valEl.textContent = curlSlider.format(cr);

    hairSwatches.setActive(profile.hairColor);
    eyeSwatches.setActive(profile.eyeColor);
    coatSwatches.setActive(profile.coatColor);

    if (lastSexRendered !== profile.sex) {
      rebuildStylePills(profile);
    } else {
      for (const btn of hairStyleWrap.querySelectorAll('.cc-pill')) {
        const on = btn.dataset.hairStyle === profile.hairStyle;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-pressed', String(on));
      }
      for (const btn of beardWrap.querySelectorAll('.cc-pill')) {
        const on = btn.dataset.facialHair === profile.facialHair;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-pressed', String(on));
      }
    }

    dynastyFoot.textContent = dyn.generation > 1
      ? `House lineage · Generation ${dyn.generation} (${dyn.ancestors?.length ?? 0} predecessor${(dyn.ancestors?.length ?? 0) === 1 ? '' : 's'})`
      : 'Generation 1 · Live 48-locus physical genome';
  }

  details.addEventListener('toggle', () => {
    if (details.open) {
      syncControls();
      onOpenPreview?.();
    } else {
      onClosePreview?.();
    }
  });

  parent.prepend ? parent.prepend(details) : parent.append(details);
  syncControls();

  return {
    root: details,
    open() {
      if (!details.open) {
        details.open = true;
      } else {
        syncControls();
        onOpenPreview?.();
      }
    },
    close() {
      if (details.open) details.open = false;
    },
    isOpen: () => Boolean(details.open),
    sync: () => syncControls(),
  };
}
