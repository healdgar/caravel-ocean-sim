// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The start-of-session choice: carry on the saved voyage or begin another.
import { formatJulianDate } from './voyage/ocean-climate.js';
import { armBeforeErasing } from './voyage/voyage-controller.js';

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

export function showCareerPrompt(parent, { save, onContinue, onNewVoyage }) {
  const backdrop = document.createElement('div');
  backdrop.id = 'career-prompt';
  backdrop.innerHTML = `<div class="career-card" role="dialog" aria-modal="true" aria-labelledby="career-title">
    <h2 id="career-title">A voyage is laid up in the log</h2>
    <p class="career-summary"></p>
    <div class="career-actions">
      <button type="button" class="career-continue">Continue voyage</button>
      <button type="button" class="career-new">New voyage</button>
    </div>
  </div>`;
  backdrop.querySelector('.career-summary').textContent = careerSaveSummary(save);
  const continueButton = backdrop.querySelector('.career-continue');
  const newButton = backdrop.querySelector('.career-new');
  const close = () => backdrop.remove();
  continueButton.onclick = () => {
    close();
    onContinue?.();
  };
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

export function showPortPanel(parent, port, { getDateLabel = () => '', onClose = () => {} } = {}) {
  const backdrop = careerEl('div', { id: 'port-panel' });
  const card = careerEl('div', { class: 'port-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'port-panel-title' });
  backdrop.append(card);
  // Retiring erases the career, so it asks once more: not within the half second of a double-click, and
  // the question lapses if it is left alone or the captain turns to other business.
  const RETIRE_SETTLE_MS = 500, RETIRE_STAND_DOWN_MS = 6000;
  let retireArmed = false, retireArmedAt = 0, retireTimer = null;
  const standDownRetire = () => { clearTimeout(retireTimer); retireTimer = null; retireArmed = false; };
  const close = () => {
    standDownRetire();
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
    onClose();
  };
  const onKey = (event) => { if (event.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  const act = (fn) => () => { standDownRetire(); fn(); render(); };

  function marketSection(view) {
    const money = (n) => careerMoney(view.currency, n);
    const room = view.hold.capacity - view.hold.used;
    const rows = [...view.goods].sort((a, b) => Number(b.held > 0) - Number(a.held > 0) || Number(b.offered) - Number(a.offered) || a.name.localeCompare(b.name));
    const merchants = view.works?.shops?.length ? ` Dealing here: ${portWorksNamed(view.works.shops, 3)}${view.works.shops.length > 3 ? ` and ${view.works.shops.length - 3} more` : ''}.` : '';
    const section = careerEl('section', { class: 'port-section' }, careerEl('h3', { text: 'Market' }),
      careerEl('p', { class: 'port-note', text: `Per tonne: what it costs here, and what this market pays. Hold ${view.hold.used} of ${view.hold.capacity} t.${merchants}` }));
    for (const good of rows) {
      const affordable = good.buy <= view.purse && room >= 1;
      const actions = careerEl('div', { class: 'port-actions' });
      if (good.offered) {
        actions.append(careerButton('Buy 1', `buy-${good.id}`, !affordable, act(() => port.buy(good.id, 1))));
        actions.append(careerButton('Buy 5', `buy5-${good.id}`, !affordable || room < 5, act(() => port.buy(good.id, 5))));
      }
      if (good.held > 0) {
        actions.append(careerButton('Sell 1', `sell-${good.id}`, false, act(() => port.sell(good.id, 1))));
        actions.append(careerButton('Sell all', `sellall-${good.id}`, false, act(() => port.sell(good.id))));
      }
      section.append(careerEl('div', { class: 'port-row', 'data-good': good.id },
        careerEl('div', { class: 'port-good' },
          careerEl('strong', { text: good.name }),
          careerEl('span', { text: `${good.offered ? `Costs ${good.buy.toLocaleString('en-US')} · ` : ''}Pays ${good.sell.toLocaleString('en-US')}${good.held ? ` · ${good.held} t aboard` : ''}` })),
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
    const { wages, stores, crew, repair, works } = view;
    // Where each is done, by the town's own works (js/terrain.js portWorks), where its board stands.
    const tavern = works?.taverns?.[0] ?? null, keptBy = (work) => work.keeper ? `, kept by ${work.keeper}` : '';
    const storesAt = works?.stores?.length ? ` · from ${portWorksNamed(works.stores, 2)}` : '';
    const handsAt = tavern ? ` · hands are found at ${tavern.name}${keptBy(tavern)}` : '';
    const yardAt = repair.yard ? ` at ${repair.yard}` : works && !works.yard ? ' (no yard stands here)' : '';
    return careerEl('section', { class: 'port-section' }, careerEl('h3', { text: 'Ship’s business' }),
      row('Harbor pilot', 'Takes her out past the bar to open water, ready for a course',
        careerButton(`Put to sea for ${money(view.pilotFee)}`, 'put-to-sea', false, () => { close(); port.putToSea(); })),
      row('Wages', wages.due > 0 ? `${money(wages.due)} owed for ${wages.days} days` : 'The crew are paid up',
        wages.due > 0 ? careerButton(view.purse >= wages.due ? 'Pay' : 'Pay what we can', 'pay-wages', view.purse < 1, act(() => port.payWages())) : null),
      row('Stores', `Food ${Math.ceil(stores.foodDays)} days, water ${Math.ceil(stores.waterDays)} days${storesAt}`,
        stores.cost > 0 ? careerButton(`Fill for ${money(stores.cost)}`, 'provision', stores.cost > view.purse, act(() => port.provision())) : null),
      row('Hands', (crew.needed > 0 ? `${crew.able} of ${crew.total} fit for duty` : `All ${crew.total} fit for duty`) + handsAt,
        crew.needed > 0 ? careerButton(`Hire and tend for ${money(crew.cost)}`, 'hire', crew.cost > view.purse, act(() => port.hireCrew())) : null),
      row('Repairs', repair.needed
        ? `Hull ${Math.round((1 - repair.hull) * 100)}%, rig ${Math.round((1 - repair.rig) * 100)}%. ${repair.days} day${repair.days === 1 ? '' : 's'} ${repair.limit < 1 ? 'patching on the beach' : 'in the yard'}${yardAt}`
        : `Hull ${Math.round((1 - repair.hull) * 100)}%, rig ${Math.round((1 - repair.rig) * 100)}%${repair.limit < 1 ? '. No more can be done here' : ''}${repair.limit < 1 ? yardAt : ''}`,
      repair.needed ? careerButton(`Repair for ${money(repair.cost)}`, 'repair', repair.cost > view.purse, act(() => port.repair())) : null));
  }
  function yardSection(view) {
    if (!view.ships.length) return null;
    const money = (n) => careerMoney(view.currency, n);
    const builtAt = view.works?.yard?.name ? `Built at ${view.works.yard.name}. ` : '';
    const section = careerEl('section', { class: 'port-section' }, careerEl('h3', { text: 'Shipyard' }),
      careerEl('p', { class: 'port-note', text: `${builtAt}Your present hull is worth ${money(view.ships[0].tradeIn)} in part exchange.` }));
    for (const ship of view.ships) {
      section.append(careerEl('div', { class: 'port-row' },
        careerEl('div', { class: 'port-good' }, careerEl('strong', { text: ship.name }),
          careerEl('span', { text: ship.fits ? `Carries ${ship.capacity} t` : `Carries ${ship.capacity} t, less than the cargo aboard` })),
        careerEl('div', { class: 'port-actions' }, careerButton(`Buy for ${money(ship.cost)}`, `ship-${ship.id}`, !ship.fits || ship.cost > view.purse, () => port.buyShip(ship.id)))));
    }
    return section;
  }
  function retireSection(view) {
    return careerEl('section', { class: 'port-section' }, careerEl('h3', { text: 'Retire ashore' }),
      careerEl('p', { class: 'port-note', text: `All you own comes to ${careerMoney(view.currency, view.worth)}. Retiring ends this life at sea.` }),
      careerButton(retireArmed ? 'Leave the sea for good?' : 'Retire ashore', 'retire', false, () => {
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
  }
  function render() {
    const view = port.view();
    if (!view) { close(); return; }
    const focused = document.activeElement?.dataset?.action, scroll = card.scrollTop;
    card.replaceChildren(
      careerEl('header', { class: 'port-header' },
        careerEl('div', {},
          careerEl('h2', { id: 'port-panel-title', text: view.port.name }),
          careerEl('p', { class: 'port-note', text: [view.power ? `${view.power} port` : null, getDateLabel()].filter(Boolean).join(' · ') })),
        careerEl('p', { class: 'port-purse', role: 'status', text: careerMoney(view.currency, view.purse) }),
        careerEl('button', { type: 'button', class: 'port-close', 'aria-label': 'Back to the ship', text: '✕', onclick: close })),
      marketSection(view), businessSection(view), yardSection(view) ?? '', retireSection(view));
    card.scrollTop = scroll;
    const again = focused && card.querySelector(`[data-action="${focused}"]`);
    if (again && !again.disabled) again.focus();
  }
  parent.append(backdrop);
  render();
  card.querySelector('.port-close')?.focus();
  return { element: backdrop, close, refresh: render };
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
