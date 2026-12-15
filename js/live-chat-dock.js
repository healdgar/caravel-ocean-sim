// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Unified, non-blocking, minimizable live conversation dock (#live-chat-dock).
// Serves First Mate, crew hands, merchants, harbour masters, and townsfolk across every screen
// (sailing/helm, ashore walking, Chart navigation, Port trading, settings drawers, and Diegetic mode)
// without covering controls or dropping the active dialogue when switching screens.

export const LIVE_CHAT_DOCK_MINIMIZED_KEY = 'waterworld.liveChat.minimized';
export const LIVE_CHAT_DOCK_MAX_LINES = 60;
export const LIVE_CHAT_DOCK_WIDTH = 312;
export const LIVE_CHAT_DOCK_MINI_HEIGHT = 38;
export const LIVE_CHAT_DOCK_SPLIT_MIN_WIDTH = 960;

/**
 * Pure deterministic layout solver for #live-chat-dock and active full-screen overlays
 * (#chart-drawer / #port-panel). Guarantees zero bounding-box overlap across desktop and mobile.
 */
export function computeLiveChatLayout({
  viewportWidth = 1280,
  viewportHeight = 800,
  minimized = false,
  chartOpen = false,
  portOpen = false,
  expandedWidth = LIVE_CHAT_DOCK_WIDTH,
  topCeiling = 12,
  bottomObstacles = [],
  safeTop = 0,
  safeBottom = 0,
  safeLeft = 0,
  safeRight = 0,
  viewTop = 0,
  keyboardInset = 0,
} = {}) {
  const PAD = 12;
  const GAP = 10;
  const MINI_H = LIVE_CHAT_DOCK_MINI_HEIGHT;
  const vw = Math.max(320, Math.round(Number(viewportWidth) || 1280));
  const vh = Math.max(240, Math.round(Number(viewportHeight) || 800));
  const padL = Math.max(PAD, Math.round(safeLeft || 0));
  const padR = Math.max(PAD, Math.round(safeRight || 0));
  const padT = Math.max(PAD, Math.round(safeTop || 0)) + Math.round(viewTop || 0);
  const padB = Math.max(PAD, Math.round(safeBottom || 0)) + Math.round(keyboardInset || 0);
  const overlayOpen = Boolean(chartOpen || portOpen);

  if (overlayOpen) {
    if (minimized) {
      const maxW = Math.min(expandedWidth, Math.max(200, vw - padL - padR));
      return {
        mode: 'overlay-pill',
        left: padL,
        right: null,
        top: null,
        bottom: padB,
        width: maxW,
        maxHeight: MINI_H,
        overlayLeftInset: 0,
        overlayBottomInset: MINI_H + GAP,
        reservedLeftBottom: padB + MINI_H + GAP,
      };
    }
    if (vw >= LIVE_CHAT_DOCK_SPLIT_MIN_WIDTH) {
      const colW = Math.min(expandedWidth, Math.max(260, Math.floor(vw * 0.30)));
      return {
        mode: 'split-left',
        left: padL,
        right: null,
        top: padT,
        bottom: padB,
        width: colW,
        maxHeight: null,
        overlayLeftInset: colW + GAP,
        overlayBottomInset: 0,
        reservedLeftBottom: vh,
      };
    }
    const usableH = Math.max(160, vh - padT - padB);
    const panelH = Math.max(140, Math.min(240, Math.round(usableH * 0.36)));
    return {
      mode: 'split-bottom',
      left: padL,
      right: padR,
      top: null,
      bottom: padB,
      width: null,
      maxHeight: panelH,
      overlayLeftInset: 0,
      overlayBottomInset: panelH + GAP,
      reservedLeftBottom: padB + panelH + GAP,
    };
  }

  const effW = Math.min(minimized ? 300 : expandedWidth, Math.max(200, vw - padL - padR));
  const dockLeft = padL;
  const dockRight = dockLeft + effW;
  const ceilY = Math.max(padT, Math.round(Number(topCeiling) || 0) + GAP);
  let bottom = padB;

  for (const obs of bottomObstacles || []) {
    if (!obs) continue;
    const w = (obs.right ?? 0) - (obs.left ?? 0);
    const h = (obs.bottom ?? 0) - (obs.top ?? 0);
    if (w <= 1 || h <= 1) continue;
    // Skip elements fully clear to the right or left of our dock column.
    if (obs.left >= dockRight + GAP || obs.right <= dockLeft - 2) continue;
    // Only lift above obstacles anchored below the top HUD band.
    if (obs.top <= ceilY + MINI_H) continue;
    const needed = Math.round(vh - obs.top + GAP);
    if (needed > bottom) bottom = needed;
  }

  const avail = Math.round(vh - bottom - ceilY);
  if (minimized) {
    // Even if cramped vertically, keep the 38px pill within the viewport below top ceiling.
    if (avail < MINI_H) {
      bottom = Math.max(padB, Math.round(vh - ceilY - MINI_H));
    }
    return {
      mode: 'world-mini',
      left: dockLeft,
      right: null,
      top: null,
      bottom,
      width: effW,
      maxHeight: MINI_H,
      overlayLeftInset: 0,
      overlayBottomInset: 0,
      reservedLeftBottom: bottom + MINI_H + GAP,
    };
  }

  const maxH = Math.max(128, Math.min(340, Math.max(128, avail)));
  return {
    mode: 'world-expanded',
    left: dockLeft,
    right: null,
    top: null,
    bottom,
    width: effW,
    maxHeight: maxH,
    overlayLeftInset: 0,
    overlayBottomInset: 0,
    reservedLeftBottom: bottom + maxH + GAP,
  };
}

function liveChatDockVisibleRect(el, win) {
  if (!el || el.hidden) return null;
  const cs = win?.getComputedStyle?.(el);
  if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0)) return null;
  const r = el.getBoundingClientRect?.();
  if (!r || r.width < 2 || r.height < 2) return null;
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

/**
 * Mounts and manages the single persistent #live-chat-dock panel.
 */
export function createLiveChatDock({
  documentRef = globalThis.document ?? null,
  windowRef = globalThis.window ?? null,
  storage = null,
  onToggleMic = null,
  onSendText = null,
  onEnd = null,
  onShowUI = null,
  onLayout = null,
} = {}) {
  let active = false;
  let minimized = false;
  let unread = 0;
  let speakerName = '';
  let speakerRole = '';
  let connState = 'idle';
  let everConnected = false;
  let micActive = false;
  let speaking = false;
  let voiceLabel = '';
  let statusNote = '';
  let diegeticOn = false;
  let lastOverlayOpen = false;
  let lastLayout = null;
  const lines = [];

  try {
    minimized = storage?.getItem?.(LIVE_CHAT_DOCK_MINIMIZED_KEY) === '1';
  } catch {
    minimized = false;
  }

  let root = null;
  let speakerBtn = null;
  let dotEl = null;
  let whoEl = null;
  let badgeEl = null;
  let unreadEl = null;
  let micBtn = null;
  let uiBtn = null;
  let minBtn = null;
  let endBtn = null;
  let bodyEl = null;
  let subEl = null;
  let logEl = null;
  let formEl = null;
  let inputEl = null;
  let curNpcLi = null;
  let curUserLi = null;
  let resizeObs = null;
  let mutObs = null;

  const make = (tag, cls, text) => {
    const node = documentRef.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function syncBodyClasses() {
    if (!documentRef?.body) return;
    const cl = documentRef.body.classList;
    cl.toggle('live-chat-active', active);
    cl.toggle('live-chat-dock-open', active && !minimized);
    cl.toggle('live-chat-dock-mini', active && minimized);
  }

  function clearCssVars() {
    const css = documentRef?.documentElement?.style;
    if (!css) return;
    css.removeProperty('--live-chat-overlay-left');
    css.removeProperty('--live-chat-overlay-bottom');
    css.removeProperty('--live-chat-reserved-bottom');
  }

  function renderHeader() {
    if (!root) return;
    const stateMode = connState === 'connecting' ? 'connecting'
      : connState === 'error' ? 'error'
      : connState === 'paused' ? 'paused'
      : speaking ? 'speaking'
      : micActive ? 'listening'
      : connState === 'connected' ? 'ready'
      : 'idle';
    root.dataset.state = stateMode;
    root.dataset.minimized = minimized ? '1' : '0';
    if (whoEl) whoEl.textContent = speakerName || 'Live conversation';
    const shortBadge = stateMode === 'connecting' ? 'Connecting…'
      : stateMode === 'speaking' ? 'Speaking'
      : stateMode === 'paused' ? 'Paused'
      : stateMode === 'error' ? 'Error'
      : (stateMode === 'ready' && !minimized) ? 'Live'
      : '';
    if (badgeEl) {
      badgeEl.textContent = shortBadge;
      badgeEl.hidden = !shortBadge;
    }
    if (unreadEl) {
      const showUnread = minimized && unread > 0;
      unreadEl.hidden = !showUnread;
      unreadEl.textContent = showUnread ? (unread > 9 ? '9+' : `+${unread}`) : '';
    }
    if (micBtn) {
      const connected = connState === 'connected';
      micBtn.hidden = !connected;
      micBtn.textContent = micActive ? 'Mic On' : 'Mic';
      micBtn.title = micActive ? 'Microphone live — click to mute' : 'Enable live microphone';
      micBtn.setAttribute('aria-pressed', String(Boolean(connected && micActive)));
      micBtn.classList.toggle('is-listening', Boolean(connected && micActive));
    }
    if (uiBtn) {
      // Keep the compact header uncluttered when minimized; top-right #diegetic-restore-pill is always visible.
      uiBtn.hidden = !(diegeticOn && !minimized);
    }
    if (minBtn) {
      minBtn.textContent = minimized ? '▴' : '—';
      minBtn.title = minimized ? 'Expand live chat' : 'Minimize live chat (keeps dialogue running)';
      minBtn.setAttribute('aria-label', minimized ? 'Expand live chat' : 'Minimize live chat');
      minBtn.setAttribute('aria-expanded', String(!minimized));
    }
    if (bodyEl) {
      bodyEl.hidden = minimized;
    }
    if (subEl) {
      const bits = [];
      if (speakerRole) bits.push(speakerRole);
      if (voiceLabel) bits.push(voiceLabel);
      if (statusNote) bits.push(statusNote);
      const txt = bits.join(' · ');
      subEl.textContent = txt;
      subEl.hidden = !txt;
    }
  }

  function layout() {
    if (!root || !documentRef) return null;
    if (!active) {
      clearCssVars();
      lastLayout = null;
      return null;
    }
    const win = windowRef ?? globalThis;
    const vv = win?.visualViewport;
    const vw = vv?.width ?? win?.innerWidth ?? 1280;
    const vh = vv?.height ?? win?.innerHeight ?? 800;
    const viewTop = vv?.offsetTop ?? 0;
    const fullH = win?.innerHeight ?? vh;
    const keyboardInset = Math.max(0, Math.round(fullH - viewTop - vh));
    const chartEl = documentRef.getElementById('chart-drawer');
    const portEl = documentRef.getElementById('port-panel');
    const chartOpen = Boolean((chartEl && !chartEl.hidden) || documentRef.body?.classList?.contains('chart-open'));
    const portOpen = Boolean(portEl || documentRef.body?.classList?.contains('port-open'));

    const topIds = ['sailing-instruments', 'mission-hud', 'camera-dock'];
    let topCeiling = 12;
    const dockSpan = LIVE_CHAT_DOCK_WIDTH + 24;
    for (const id of topIds) {
      const r = liveChatDockVisibleRect(documentRef.getElementById(id), win);
      if (r && r.left < dockSpan) {
        topCeiling = Math.max(topCeiling, Math.round(r.bottom));
      }
    }

    const bottomIds = ['helm-controls', 'port-call', 'shore-walk', 'ashore-interact', 'forage-shore', 'hail-sail', 'boarding-live-bar', 'forage-card'];
    const bottomObstacles = [];
    for (const id of bottomIds) {
      const r = liveChatDockVisibleRect(documentRef.getElementById(id), win);
      if (r) bottomObstacles.push(r);
    }
    const fcmLeft = documentRef.querySelector?.('#free-cam-controls .fcm-left');
    const fcmRect = liveChatDockVisibleRect(fcmLeft, win);
    if (fcmRect) bottomObstacles.push(fcmRect);

    const spec = computeLiveChatLayout({
      viewportWidth: vw,
      viewportHeight: vh,
      minimized,
      chartOpen,
      portOpen,
      topCeiling,
      bottomObstacles,
      viewTop,
      keyboardInset,
    });
    lastLayout = spec;

    root.dataset.layoutMode = spec.mode;
    root.style.left = `${spec.left}px`;
    root.style.bottom = `${spec.bottom}px`;
    root.style.top = spec.top !== null ? `${spec.top}px` : 'auto';
    root.style.right = spec.right !== null ? `${spec.right}px` : 'auto';
    if (spec.mode === 'overlay-pill' || spec.mode === 'world-mini') {
      root.style.width = 'max-content';
      root.style.maxWidth = `${spec.width}px`;
      root.style.height = 'auto';
      root.style.maxHeight = 'none';
    } else if (spec.mode === 'split-left') {
      root.style.width = `${spec.width}px`;
      root.style.maxWidth = `${spec.width}px`;
      root.style.height = 'auto';
      root.style.maxHeight = 'none';
    } else if (spec.mode === 'split-bottom') {
      root.style.width = 'auto';
      root.style.maxWidth = 'none';
      root.style.height = `${spec.maxHeight}px`;
      root.style.maxHeight = `${spec.maxHeight}px`;
    } else {
      root.style.width = `${spec.width}px`;
      root.style.maxWidth = `calc(100vw - 24px)`;
      root.style.height = 'auto';
      root.style.maxHeight = `${spec.maxHeight}px`;
    }

    const css = documentRef.documentElement?.style;
    if (css) {
      css.setProperty('--live-chat-overlay-left', `${spec.overlayLeftInset}px`);
      css.setProperty('--live-chat-overlay-bottom', `${spec.overlayBottomInset}px`);
      const actualH = root.getBoundingClientRect?.().height || (minimized ? LIVE_CHAT_DOCK_MINI_HEIGHT : spec.maxHeight || 280);
      css.setProperty('--live-chat-reserved-bottom', `${Math.round(spec.bottom + actualH + 12)}px`);
    }
    try { onLayout?.(spec); } catch (err) { console.error(err); }
    return spec;
  }

  function setMinimized(next, { persist = true } = {}) {
    const val = Boolean(next);
    minimized = val;
    if (!minimized) unread = 0;
    if (persist) {
      try { storage?.setItem?.(LIVE_CHAT_DOCK_MINIMIZED_KEY, minimized ? '1' : '0'); } catch { /* ignore */ }
    }
    syncBodyClasses();
    renderHeader();
    layout();
    if (!minimized && logEl) {
      logEl.scrollTop = logEl.scrollHeight;
    }
    return minimized;
  }

  function openSession({
    speakerName: name = '',
    role = '',
    voiceLabel: vLabel = '',
    clearHistory = false,
    expand = false,
  } = {}) {
    if (clearHistory) {
      lines.length = 0;
      curNpcLi = null;
      curUserLi = null;
      unread = 0;
      if (logEl) logEl.replaceChildren();
    }
    if (name) speakerName = name;
    speakerRole = role || '';
    if (vLabel !== undefined) voiceLabel = vLabel || '';
    statusNote = '';
    everConnected = false;
    active = true;
    if (expand) minimized = false;
    if (root) {
      root.hidden = false;
      if (inputEl) {
        const first = String(speakerName || 'them').split(' ')[0];
        inputEl.placeholder = `Speak aloud or write to ${first}…`;
      }
    }
    syncBodyClasses();
    renderHeader();
    layout();
  }

  function closeSession({ clearHistory = true } = {}) {
    active = false;
    connState = 'idle';
    everConnected = false;
    micActive = false;
    speaking = false;
    statusNote = '';
    unread = 0;
    curNpcLi = null;
    curUserLi = null;
    if (clearHistory) {
      lines.length = 0;
      if (logEl) logEl.replaceChildren();
    }
    if (root) root.hidden = true;
    syncBodyClasses();
    clearCssVars();
    lastLayout = null;
  }

  function setConnectionState({
    state = connState,
    micActive: nextMic = micActive,
    speaking: nextSpeak = speaking,
    speakerName: nextName,
    role: nextRole,
    voiceLabel: nextVoice,
    statusNote: nextNote,
    unavailable = false,
  } = {}) {
    if (state === 'connected') everConnected = true;
    // Never strand a dead error dock on screen when a live connection never opened (e.g. static host 404).
    const hasConversation = lines.some((l) => l.role === 'user' || l.role === 'npc');
    if (active && !everConnected && !hasConversation && (unavailable || state === 'error' || state === 'unavailable')) {
      closeSession({ clearHistory: true });
      return;
    }
    connState = state;
    micActive = Boolean(nextMic);
    speaking = Boolean(nextSpeak);
    if (nextName !== undefined) speakerName = nextName;
    if (nextRole !== undefined) speakerRole = nextRole;
    if (nextVoice !== undefined) voiceLabel = nextVoice;
    if (nextNote !== undefined) statusNote = nextNote;
    renderHeader();
    if (active) layout();
  }

  function appendTurn({ role = 'npc', who = speakerName, text = '', final = false } = {}) {
    const clean = String(text ?? '').trim();
    if (!clean) return;
    if (role === 'system') {
      curNpcLi = null;
      curUserLi = null;
      const entry = { role: 'system', who: '', text: clean, final: true, at: Date.now() };
      lines.push(entry);
      if (lines.length > LIVE_CHAT_DOCK_MAX_LINES) lines.shift();
      if (logEl) {
        const li = make('li', 'lcd-line lcd-sys', clean);
        logEl.append(li);
        while (logEl.childElementCount > LIVE_CHAT_DOCK_MAX_LINES) logEl.firstElementChild.remove();
        logEl.scrollTop = logEl.scrollHeight;
      }
      if (speakerBtn) speakerBtn.title = clean;
      return;
    }

    if (role === 'user') {
      curNpcLi = null;
      if (final) {
        lines.push({ role: 'user', who: 'You', text: clean, final: true, at: Date.now() });
        if (lines.length > LIVE_CHAT_DOCK_MAX_LINES) lines.shift();
      }
      if (logEl) {
        if (!curUserLi || !curUserLi.isConnected) {
          curUserLi = make('li', 'lcd-line lcd-user');
          logEl.append(curUserLi);
          while (logEl.childElementCount > LIVE_CHAT_DOCK_MAX_LINES) logEl.firstElementChild.remove();
        }
        curUserLi.replaceChildren(make('b', '', 'You: '), `“${clean}”`);
        logEl.scrollTop = logEl.scrollHeight;
        if (final) curUserLi = null;
      }
      return;
    }

    // NPC speech turn
    curUserLi = null;
    const label = who || speakerName || 'Speaker';
    if (final) {
      lines.push({ role: 'npc', who: label, text: clean, final: true, at: Date.now() });
      if (lines.length > LIVE_CHAT_DOCK_MAX_LINES) lines.shift();
    }
    if (logEl) {
      if (!curNpcLi || !curNpcLi.isConnected) {
        curNpcLi = make('li', 'lcd-line lcd-npc');
        logEl.append(curNpcLi);
        while (logEl.childElementCount > LIVE_CHAT_DOCK_MAX_LINES) logEl.firstElementChild.remove();
      }
      curNpcLi.replaceChildren(make('b', '', `${label}: `), `“${clean}”`);
      logEl.scrollTop = logEl.scrollHeight;
      if (final) curNpcLi = null;
    }
    if (speakerBtn) speakerBtn.title = `${label}: “${clean}”`;
    // NEVER force-reopen when minimized! Show a clean unread counter pill instead.
    if (minimized && final) {
      unread++;
      renderHeader();
    }
  }

  function setDiegeticMode(on) {
    diegeticOn = Boolean(on);
    renderHeader();
    if (active) layout();
  }

  function notifyScreenChange({ chartOpen = null, portOpen = null } = {}) {
    if (!documentRef) return;
    const isChart = chartOpen !== null ? Boolean(chartOpen) : Boolean(documentRef.body?.classList?.contains('chart-open'));
    const isPort = portOpen !== null ? Boolean(portOpen) : Boolean(documentRef.getElementById('port-panel') || documentRef.body?.classList?.contains('port-open'));
    const nowOverlay = isChart || isPort;
    const vw = windowRef?.innerWidth ?? 1280;
    if (active && nowOverlay && !lastOverlayOpen && !minimized && vw < LIVE_CHAT_DOCK_SPLIT_MIN_WIDTH) {
      setMinimized(true, { persist: false });
    }
    lastOverlayOpen = nowOverlay;
    if (active) layout();
  }

  function focusInput() {
    if (!active) return;
    if (minimized) setMinimized(false);
    inputEl?.focus?.();
  }

  function mount(parent = documentRef?.body) {
    if (!documentRef || !parent || root) return;
    root = make('aside');
    root.id = 'live-chat-dock';
    root.hidden = true;
    root.dataset.minimized = minimized ? '1' : '0';
    root.dataset.state = 'idle';
    root.setAttribute('aria-label', 'Live voice conversation');

    const head = make('div', 'lcd-head');
    speakerBtn = make('button', 'lcd-speaker-btn');
    speakerBtn.type = 'button';
    speakerBtn.title = 'Click to minimize or expand live conversation';
    dotEl = make('span', 'lcd-dot');
    dotEl.setAttribute('aria-hidden', 'true');
    whoEl = make('span', 'lcd-who', '');
    badgeEl = make('span', 'lcd-badge', '');
    unreadEl = make('span', 'lcd-unread', '');
    unreadEl.hidden = true;
    speakerBtn.append(dotEl, whoEl, badgeEl, unreadEl);
    speakerBtn.addEventListener('click', () => setMinimized(!minimized));

    const controls = make('div', 'lcd-controls');
    micBtn = make('button', 'lcd-btn lcd-mic', 'Mic');
    micBtn.type = 'button';
    micBtn.hidden = true;
    micBtn.addEventListener('click', () => onToggleMic?.());

    uiBtn = make('button', 'lcd-btn lcd-ui', 'UI');
    uiBtn.type = 'button';
    uiBtn.hidden = !diegeticOn;
    uiBtn.title = 'Restore HUD controls (U)';
    uiBtn.setAttribute('aria-label', 'Show HUD controls');
    uiBtn.addEventListener('click', () => onShowUI?.());

    minBtn = make('button', 'lcd-btn lcd-min', minimized ? '▴' : '—');
    minBtn.type = 'button';
    minBtn.addEventListener('click', () => setMinimized(!minimized));

    endBtn = make('button', 'lcd-btn lcd-end', '×');
    endBtn.type = 'button';
    endBtn.title = 'End live conversation';
    endBtn.setAttribute('aria-label', 'End live conversation');
    endBtn.addEventListener('click', () => onEnd?.());

    controls.append(micBtn, uiBtn, minBtn, endBtn);
    head.append(speakerBtn, controls);

    bodyEl = make('div', 'lcd-body');
    bodyEl.hidden = minimized;
    subEl = make('p', 'lcd-sub', '');
    subEl.hidden = true;
    logEl = make('ol', 'lcd-log');
    logEl.setAttribute('aria-live', 'polite');

    formEl = make('form', 'lcd-form');
    inputEl = make('input', 'lcd-input');
    inputEl.type = 'text';
    inputEl.maxLength = 400;
    inputEl.autocomplete = 'off';
    inputEl.placeholder = 'Speak aloud or type…';
    inputEl.setAttribute('aria-label', 'Write in live conversation');
    const sendBtn = make('button', 'lcd-send', 'Say');
    sendBtn.type = 'submit';
    formEl.append(inputEl, sendBtn);
    formEl.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const msg = inputEl.value.trim();
      if (!msg) return;
      inputEl.value = '';
      onSendText?.(msg);
    });

    // Keep typing & Escape inside the dock isolated from Chart, Port Market, and ship hotkeys.
    root.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        if (documentRef.activeElement === inputEl) inputEl.blur();
        if (!minimized) setMinimized(true);
        return;
      }
      if (ev.target === inputEl && ev.key !== 'Tab') {
        ev.stopPropagation();
      }
    });

    bodyEl.append(subEl, logEl, formEl);
    root.append(head, bodyEl);
    parent.append(root);

    const win = windowRef ?? globalThis;
    if (typeof win?.addEventListener === 'function') {
      win.addEventListener('resize', layout);
      win.visualViewport?.addEventListener?.('resize', layout);
    }
    if (typeof win?.ResizeObserver === 'function') {
      resizeObs = new win.ResizeObserver(() => { if (active) layout(); });
      for (const id of ['helm-controls', 'sailing-instruments', 'mission-hud', 'camera-dock']) {
        const node = documentRef.getElementById(id);
        if (node) resizeObs.observe(node);
      }
      resizeObs.observe(root);
    }
    if (typeof win?.MutationObserver === 'function' && documentRef.body) {
      mutObs = new win.MutationObserver(() => { if (active) notifyScreenChange(); });
      mutObs.observe(documentRef.body, { attributes: true, attributeFilter: ['class'] });
    }
    renderHeader();
  }

  function destroy() {
    closeSession({ clearHistory: true });
    resizeObs?.disconnect?.();
    mutObs?.disconnect?.();
    const win = windowRef ?? globalThis;
    win?.removeEventListener?.('resize', layout);
    win?.visualViewport?.removeEventListener?.('resize', layout);
    root?.remove?.();
    root = null;
  }

  return {
    mount,
    destroy,
    openSession,
    closeSession,
    setMinimized,
    toggleMinimized: () => setMinimized(!minimized),
    expand: () => setMinimized(false),
    minimize: () => setMinimized(true),
    setConnectionState,
    appendTurn,
    setDiegeticMode,
    notifyScreenChange,
    layout,
    focusInput,
    get element() { return root; },
    get active() { return active; },
    get minimized() { return minimized; },
    get unread() { return unread; },
    get mode() { return lastLayout?.mode ?? null; },
    get layoutSpec() { return lastLayout ? { ...lastLayout } : null; },
    get speakerName() { return speakerName; },
    get lines() { return lines.map((l) => ({ ...l })); },
  };
}
