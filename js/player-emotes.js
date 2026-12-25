// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Multiplayer-ready 206-Bone GPU Emote Controller, Packet Codec, Voice Command Parser,
// Nearby NPC Reaction Picker, and On-Demand Emote Tray UI.
// Matches the shared CrewFaceUniform.emotes[4] GPU contract (IDs 1..10, slot 0 = local Captain,
// slots 1..3 = reacting nearby NPCs or remote multiplayer avatars; zero per-frame allocations).
import { PLAYER_CAPTAIN_FACE_IDENTITY } from './captain-profile.js';

export const EMOTE_FLAG_FEMALE_FLAIR = 1;
export const EMOTE_FLAG_LOOP = 2;

export const PLAYER_EMOTES = Object.freeze([
  Object.freeze({ id: 1, key: 'wave', hotkey: '1', icon: '👋', label: 'Wave / Hail', duration: 2.8, loop: false }),
  Object.freeze({ id: 2, key: 'dance_jig', hotkey: '2', icon: '💃', label: 'Hornpipe Jig', duration: Infinity, loop: true }),
  Object.freeze({ id: 3, key: 'bow', hotkey: '3', icon: '🙇', label: 'Courtly Bow', duration: 3.0, loop: false }),
  Object.freeze({ id: 4, key: 'cheer', hotkey: '4', icon: '🎉', label: 'Cheer / Hurrah!', duration: 2.8, loop: false }),
  Object.freeze({ id: 5, key: 'clap', hotkey: '5', icon: '👏', label: 'Applaud', duration: 3.0, loop: false }),
  Object.freeze({ id: 6, key: 'salute', hotkey: '6', icon: '🫡', label: 'Salute', duration: 2.5, loop: false }),
  Object.freeze({ id: 7, key: 'laugh', hotkey: '7', icon: '😄', label: 'Belly Laugh', duration: 3.0, loop: false }),
  Object.freeze({ id: 8, key: 'point', hotkey: '8', icon: '👉', label: 'Point Ahead', duration: 2.6, loop: false }),
  Object.freeze({ id: 9, key: 'shrug', hotkey: '9', icon: '🤷', label: 'Shrug', duration: 2.5, loop: false }),
  Object.freeze({ id: 10, key: 'facepalm', hotkey: '0', icon: '🤦', label: 'Facepalm', duration: 2.6, loop: false }),
]);

const EMOTE_BY_ID = new Map(PLAYER_EMOTES.map((e) => [e.id, e]));
const EMOTE_BY_KEY = new Map(PLAYER_EMOTES.map((e) => [e.key, e]));
const EMOTE_BY_HOTKEY = new Map(PLAYER_EMOTES.map((e) => [e.hotkey, e]));

export function findPlayerEmote(idOrKey) {
  if (typeof idOrKey === 'number') return EMOTE_BY_ID.get(idOrKey) ?? null;
  const s = String(idOrKey ?? '').trim().toLowerCase();
  return EMOTE_BY_KEY.get(s) ?? EMOTE_BY_HOTKEY.get(s) ?? EMOTE_BY_ID.get(Number(s)) ?? null;
}

const EMOTE_VOICE_RULES = Object.freeze([
  [null, /\b(stop\s+danc\w*|stop\s+emot\w*|stand\s+at\s+ease|enough\s+danc\w*)\b/i],
  [2, /\b(dance|do\s+a\s+jig|jig|hornpipe|folia|cut\s+a\s+caper)\b/i],
  [1, /\b(wave|give\s+a\s+wave|hail\s+them)\b/i],
  [3, /\b(bow|curtsy|curtsey|take\s+a\s+bow)\b/i],
  [4, /\b(cheer|hurrah|huzzah|three\s+cheers|celebrate)\b/i],
  [5, /\b(clap|applaud|bravo)\b/i],
  [6, /\b(salute)\b/i],
  [7, /\b(laugh|chuckle|belly\s+laugh|haha)\b/i],
  [8, /\b(point\s+ahead|point\s+over|point\s+there|spy\s+ahead)\b/i],
  [9, /\b(shrug|ponder)\b/i],
  [10, /\b(facepalm|groan|sigh\s+heavily)\b/i],
]);

/**
 * Matches spoken/typed player phrases to a GPU emote action:
 * returns `{ action: 'play', emote }` or `{ action: 'stop' }` or `null`.
 */
export function parseEmoteVoiceCommand(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  for (const [id, re] of EMOTE_VOICE_RULES) {
    if (re.test(s)) {
      if (id === null) return { action: 'stop', emote: null };
      const emote = EMOTE_BY_ID.get(id);
      return emote ? { action: 'play', emote } : null;
    }
  }
  return null;
}

/** Multiplayer-ready compact wire codec (fits cleanly over WebSocket/WebRTC DataChannel). */
export function encodeEmotePacket(record) {
  if (!record || !Number.isFinite(record.identity)) return null;
  const emoteId = Math.max(0, Math.min(10, Math.round(Number(record.emoteId) || 0)));
  return {
    v: 1,
    id: (record.identity >>> 0),
    e: emoteId,
    f: (Number(record.flags) || 0) >>> 0,
    t: Number.isFinite(record.startedAtSec) ? +record.startedAtSec.toFixed(3) : 0,
  };
}

export function decodeEmotePacket(pkt) {
  if (!pkt || typeof pkt !== 'object' || pkt.v !== 1) return null;
  const emoteId = Number(pkt.e);
  if (!Number.isInteger(emoteId) || emoteId < 0 || emoteId > 10) return null;
  const identity = Number(pkt.id);
  if (!Number.isInteger(identity) || identity < 0) return null;
  return {
    identity: identity >>> 0,
    emoteId,
    flags: (Number(pkt.f) || 0) >>> 0,
    startedAtSec: Number.isFinite(pkt.t) ? Number(pkt.t) : 0,
  };
}

const EMOTE_REACTION_MAP = Object.freeze({
  1: [1, 1, 5],   // wave -> wave back / warm clap
  2: [5, 4, 2],   // dance_jig -> clap along, cheer, or dance along!
  3: [3, 5, 1],   // bow -> bow back / applaud / wave
  4: [4, 5, 7],   // cheer -> cheer / clap / laugh
  5: [5, 3, 1],   // clap -> clap / bow / wave
  6: [6, 6, 1],   // salute -> crisp salute back!
  7: [7, 5, 1],   // laugh -> laugh along / clap
  8: [8, 1, 9],   // point -> look & point / wave
  9: [9, 7, 1],   // shrug -> shrug / chuckle
  10: [9, 7, 5],  // facepalm -> sympathetic shrug / chuckle
});

/**
 * Selects up to `maxReactors` (<= 3) nearest crew/townsfolk/mate within `maxDistM`
 * to react organically in slots 1..3 of `CrewFaceUniform.emotes`.
 */
export function pickNearbyEmoteReactions(playerEmoteId, nearbyActors = [], { maxReactors = 3, maxDistM = 11 } = {}) {
  const table = EMOTE_REACTION_MAP[playerEmoteId];
  if (!table || !Array.isArray(nearbyActors) || !nearbyActors.length) return [];
  const cap = Math.max(0, Math.min(3, maxReactors));
  const sorted = nearbyActors
    .filter((a) => a && Number.isInteger(a.identity) && a.identity >= 0 && Number.isFinite(a.distM) && a.distM <= maxDistM)
    .sort((a, b) => a.distM - b.distM)
    .slice(0, cap);
  return sorted.map((actor, idx) => {
    const reactId = table[idx % table.length];
    const spec = EMOTE_BY_ID.get(reactId) ?? EMOTE_BY_ID.get(1);
    const flags = (actor.sex === 'female' ? EMOTE_FLAG_FEMALE_FLAIR : 0) | (spec.loop ? EMOTE_FLAG_LOOP : 0);
    return {
      identity: actor.identity >>> 0,
      emoteId: reactId,
      delaySec: 0.28 + idx * 0.22,
      duration: spec.loop ? 5.2 : spec.duration,
      flags,
    };
  });
}

function peEnvelope(elapsed, duration, loop) {
  if (elapsed < 0) return 0;
  const fadeIn = Math.min(1, elapsed / 0.22);
  if (loop && !Number.isFinite(duration)) return fadeIn;
  if (elapsed >= duration) return 0;
  const fadeOut = Math.min(1, (duration - elapsed) / 0.32);
  return Math.max(0, Math.min(fadeIn, fadeOut));
}

/**
 * Stateful emote controller driving slot 0 (local Captain) + slots 1..3 (reacting NPCs or remote peers).
 * `sample(nowSec)` reuses 4 pre-allocated slot records — strictly zero per-frame allocations!
 */
export function createPlayerEmoteController({
  getCaptainIdentity = () => PLAYER_CAPTAIN_FACE_IDENTITY,
  getCaptainSex = () => 'female',
  getNearbyActors = () => [],
  onEmotePacket = null,
  onChange = null,
  onStateChange = null,
} = {}) {
  let active = null; // { emoteId, key, startedAtSec, duration, loop, flags }
  let reactions = []; // up to 3 reacting nearby NPCs
  const remotePeers = new Map(); // identity -> { identity, emoteId, startedAtSec, duration, loop, flags }

  // Pre-allocated output scratch (4 slots max) for zero per-frame GC churn.
  const outSlots = Array.from({ length: 4 }, () => ({
    identity: 0, emoteId: 0, intensity: 0, phase: 0, elapsed: 0, flags: 0,
  }));
  const outActive = [];

  function notify() {
    const snap = active ? { ...active } : null;
    onChange?.(snap);
    onStateChange?.(snap);
  }

  function trigger(idOrKey, nowSec = performance.now() * 0.001) {
    const spec = findPlayerEmote(idOrKey);
    if (!spec) return null;
    const identity = (getCaptainIdentity() >>> 0);
    const female = getCaptainSex() !== 'male';
    const flags = (female ? EMOTE_FLAG_FEMALE_FLAIR : 0) | (spec.loop ? EMOTE_FLAG_LOOP : 0);
    active = {
      identity,
      emoteId: spec.id,
      key: spec.key,
      label: spec.label,
      startedAtSec: nowSec,
      duration: spec.duration,
      loop: spec.loop,
      flags,
    };
    const nearby = getNearbyActors() ?? [];
    reactions = pickNearbyEmoteReactions(spec.id, nearby, { maxReactors: 3, maxDistM: 11 })
      .map((r) => ({ ...r, startedAtSec: nowSec + r.delaySec }));
    onEmotePacket?.(encodeEmotePacket(active));
    notify();
    return active;
  }

  function cancel(nowSec = performance.now() * 0.001) {
    if (!active) return false;
    const id = active.identity;
    active = null;
    reactions = [];
    onEmotePacket?.(encodeEmotePacket({ identity: id, emoteId: 0, flags: 0, startedAtSec: nowSec }));
    notify();
    return true;
  }

  function toggle(idOrKey, nowSec = performance.now() * 0.001) {
    const spec = findPlayerEmote(idOrKey);
    if (!spec) return null;
    if (active && active.emoteId === spec.id) {
      cancel(nowSec);
      return null;
    }
    return trigger(spec.id, nowSec);
  }

  function applyRemotePacket(pkt, nowSec = performance.now() * 0.001) {
    const dec = decodeEmotePacket(pkt);
    if (!dec) return false;
    if (dec.emoteId === 0) {
      remotePeers.delete(dec.identity);
      return true;
    }
    const spec = EMOTE_BY_ID.get(dec.emoteId);
    if (!spec) return false;
    remotePeers.set(dec.identity, {
      identity: dec.identity,
      emoteId: dec.emoteId,
      startedAtSec: nowSec,
      duration: spec.duration,
      loop: spec.loop,
      flags: dec.flags,
    });
    return true;
  }

  function sample(nowSec = performance.now() * 0.001) {
    outActive.length = 0;
    let count = 0;

    if (active) {
      const elapsed = Math.max(0, nowSec - active.startedAtSec);
      const intensity = peEnvelope(elapsed, active.duration, active.loop);
      if (intensity <= 0 && !active.loop && elapsed >= active.duration) {
        active = null;
        reactions = [];
        notify();
      } else if (intensity > 0) {
        const s = outSlots[count++];
        s.identity = active.identity >>> 0;
        s.emoteId = active.emoteId;
        s.intensity = intensity;
        s.phase = active.loop ? (elapsed % 1.6) / 1.6 : Math.min(1, elapsed / Math.max(0.1, active.duration));
        s.elapsed = elapsed;
        s.flags = active.flags;
        outActive.push(s);
      }
    }

    // Slots 1..3: remote multiplayer avatars first, then nearby reacting crew/townsfolk.
    for (const [id, peer] of remotePeers) {
      if (count >= 4) break;
      const elapsed = Math.max(0, nowSec - peer.startedAtSec);
      const intensity = peEnvelope(elapsed, peer.duration, peer.loop);
      if (intensity <= 0 && !peer.loop && elapsed >= peer.duration) {
        remotePeers.delete(id);
        continue;
      }
      if (intensity > 0) {
        const s = outSlots[count++];
        s.identity = peer.identity >>> 0;
        s.emoteId = peer.emoteId;
        s.intensity = intensity;
        s.phase = peer.loop ? (elapsed % 1.6) / 1.6 : Math.min(1, elapsed / Math.max(0.1, peer.duration));
        s.elapsed = elapsed;
        s.flags = peer.flags;
        outActive.push(s);
      }
    }

    for (let i = 0; i < reactions.length && count < 4; i++) {
      const r = reactions[i];
      const elapsed = nowSec - r.startedAtSec;
      if (elapsed < 0) continue;
      const intensity = peEnvelope(elapsed, r.duration, false);
      if (intensity <= 0) continue;
      const s = outSlots[count++];
      s.identity = r.identity >>> 0;
      s.emoteId = r.emoteId;
      s.intensity = intensity;
      s.phase = Math.min(1, elapsed / Math.max(0.1, r.duration));
      s.elapsed = elapsed;
      s.flags = r.flags;
      outActive.push(s);
    }

    return outActive;
  }

  return {
    trigger,
    cancel,
    toggle,
    applyRemotePacket,
    sample,
    isActive: () => Boolean(active),
    get active() { return active; },
    get reactionCount() { return reactions.length; },
  };
}

/**
 * Mounts the compact on-demand Emote Tray (`G` toggles; `1–9, 0` triggers while open).
 */
export function mountPlayerEmoteTray(parent, {
  controller,
  onTrigger = null,
  onCancel = null,
  documentRef = globalThis.document ?? null,
} = {}) {
  if (!parent || !documentRef || !controller) {
    return { open: false, setOpen() {}, toggle() {}, close() {}, isOpen: () => false, sync() {}, handleKeyDown: () => false };
  }
  parent.querySelector?.('#emote-tray')?.remove();
  const tray = documentRef.createElement('aside');
  tray.id = 'emote-tray';
  tray.className = 'emote-tray';
  tray.hidden = true;
  tray.setAttribute('aria-label', 'Captain emotes');

  const head = documentRef.createElement('div');
  head.className = 'emote-tray-head';
  const title = documentRef.createElement('strong');
  const isCoarseTouch = typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(pointer:coarse)').matches;
  title.textContent = isCoarseTouch ? 'Emotes' : 'Emotes (1–9, 0)';
  const stopBtn = documentRef.createElement('button');
  stopBtn.type = 'button';
  stopBtn.className = 'emote-stop-btn';
  stopBtn.textContent = 'Stop';
  stopBtn.hidden = true;
  stopBtn.onclick = () => {
    controller.cancel();
    onCancel?.();
    sync();
  };
  const closeBtn = documentRef.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'emote-close-btn';
  closeBtn.textContent = '✕';
  closeBtn.setAttribute('aria-label', 'Close emotes');
  closeBtn.onclick = () => setOpen(false);
  head.append(title, stopBtn, closeBtn);

  const grid = documentRef.createElement('div');
  grid.className = 'emote-grid';
  const buttons = new Map();
  for (const em of PLAYER_EMOTES) {
    const btn = documentRef.createElement('button');
    btn.type = 'button';
    btn.className = 'emote-btn';
    btn.dataset.emote = em.key;
    btn.dataset.emoteId = String(em.id);
    btn.setAttribute('aria-pressed', 'false');
    btn.innerHTML = `<span class="emote-ico">${em.icon}</span><span class="emote-lbl">${em.label}</span><kbd class="emote-key">${em.hotkey}</kbd>`;
    btn.onclick = () => {
      const res = controller.toggle(em.id);
      if (res) onTrigger?.(em, res);
      else onCancel?.();
      sync();
    };
    buttons.set(em.id, btn);
    grid.append(btn);
  }
  tray.append(head, grid);
  parent.append(tray);

  let isOpen = false;
  function setOpen(next) {
    isOpen = Boolean(next);
    tray.hidden = !isOpen;
    documentRef.body?.classList?.toggle?.('emote-tray-open', isOpen);
    sync();
  }
  function sync() {
    const act = controller.active;
    stopBtn.hidden = !act;
    for (const [id, btn] of buttons) {
      const on = Boolean(act && act.emoteId === id);
      btn.setAttribute('aria-pressed', String(on));
      btn.classList.toggle('is-active', on);
    }
  }
  function handleKeyDown(e) {
    if (!e || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.code === 'KeyG' && !e.repeat) {
      setOpen(!isOpen);
      return true;
    }
    if (!isOpen) return false;
    if (e.key === 'Escape') {
      setOpen(false);
      return true;
    }
    const em = EMOTE_BY_HOTKEY.get(e.key);
    if (em && !e.repeat) {
      const res = controller.toggle(em.id);
      if (res) onTrigger?.(em, res);
      else onCancel?.();
      sync();
      return true;
    }
    return false;
  }

  return {
    get open() { return isOpen; },
    setOpen,
    toggle: () => setOpen(!isOpen),
    close: () => setOpen(false),
    isOpen: () => isOpen,
    sync,
    handleKeyDown,
    element: tray,
  };
}
