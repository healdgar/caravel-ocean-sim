// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Living-sea lookout watch for nearby 3D vessels, sea-to-port hailing market intelligence,
// and First Mate celestial sight feedback. Pure & deterministic (no DOM/GPU dependencies).
import { compassPointName, relativeBearingCall, formatLatitude } from './voyage/compass.js';
import { buildMarketRumorIntel } from './ashore-discourse.js';

const vwWrap360 = (d) => ((d % 360) + 360) % 360;
const LOCAL_HARBOUR_CRAFT_RE = /\b(barca|ferry|barge|lighter|skiff|launch|waterman|boatman|shallop|passagem)\b/i;

export function isLocalHarbourCraft(tv) {
  if (!tv) return true;
  if (tv.kind === 'ferry' || tv.mode === 'river' || tv.archetype === 4 || tv.archetype === 6) return true;
  if (tv.phase === 'dock' || tv.aiState === 'docked' || tv.aiState === 'waiting_berth') return true;
  const label = `${tv.name || ''} ${tv.shipName || ''} ${tv.kind || ''} ${tv.archLabel || ''} ${tv.role || ''}`;
  return LOCAL_HARBOUR_CRAFT_RE.test(label);
}

/**
 * Tracks open-sea visual proximity to active 3D ocean-going vessels (`vessels[1..]` and open-sea `tradeVessels`)
 * so passing caravels or corsairs never glide past 500 m off the beam with zero lookout cry,
 * while never spamming interrupts for busy harbour traffic or river ferries inside ports.
 */
export function createSeaWatchTracker({ cooldownMs = 95000, globalCooldownMs = 30000, detectRangeM = 1250, minOpenCoastKm = 16 } = {}) {
  const seenAt = new Map();
  let lastGlobalAlertMs = -Infinity;

  function markSeen(key, nowMs = Date.now()) {
    if (!key) return;
    seenAt.set(String(key), nowMs);
  }

  function pollNearbySail({
    boat,
    voyage,
    vessels = [],
    tradeVessels = [],
    coastKm = Infinity,
    harbourActive = false,
    moored = false,
    battleActive = false,
    pursuitActive = false,
    nowMs = Date.now(),
  } = {}) {
    if (!boat || !voyage || voyage.passive || moored || battleActive || pursuitActive || voyage.interrupt) {
      return null;
    }
    if (nowMs - lastGlobalAlertMs < globalCooldownMs) {
      return null;
    }
    const openSea = !harbourActive && (!Number.isFinite(coastKm) || coastKm >= minOpenCoastKm);
    const candidates = [];
    for (let i = 1; i < (vessels?.length ?? 0); i++) {
      const v = vessels[i];
      const tb = v?.boat;
      if (!tb || tb.showProw === false || tb.damage?.sunk || tb.captured || v.dormantEncounter) continue;
      if (!Number.isFinite(tb.x) || !Number.isFinite(tb.z)) continue;
      const enc = v.currentEncounter ?? null;
      const hostile = Boolean(enc?.actuallyHostile || v.faction === 'enemy' || v.isPirate);
      // Routine friendly/ambient vessels only trigger open-sea "Sail ho!" interrupts well clear of harbours.
      if (!openSea && !hostile && !enc) continue;
      const distM = Math.hypot(tb.x - boat.x, tb.z - boat.z);
      if (distM > detectRangeM || distM < 25) continue;
      const key = enc?.id || `vessel:${tb.shipName || i}`;
      candidates.push({
        key,
        distM,
        x: tb.x,
        z: tb.z,
        shipName: tb.shipName || enc?.shipName || 'Strange Sail',
        flag: enc?.flag || tb.colorsLabel || tb.faction || 'unidentified colours',
        colors: enc?.colors || tb.colors || 'castile',
        actuallyHostile: hostile,
        encounter: enc,
        isAmbientTrade: false,
      });
    }

    // Only alert ambient ocean-going trade vessels well clear of harbours (> 16 km / ~3 leagues off coast),
    // and never trigger open-sea sail callouts for local harbour ferries or river barges.
    if (openSea) {
      for (const tv of tradeVessels ?? []) {
        if (!tv || isLocalHarbourCraft(tv)) continue;
        const tx = Number.isFinite(tv.worldX) ? tv.worldX : tv.x;
        const tz = Number.isFinite(tv.worldZ) ? tv.worldZ : tv.z;
        if (!Number.isFinite(tx) || !Number.isFinite(tz)) continue;
        const distM = Math.hypot(tx - boat.x, tz - boat.z);
        if (distM > detectRangeM || distM < 30) continue;
        const key = `trade:${tv.id ?? tv.name ?? tv.shipName ?? Math.round(tx)}`;
        candidates.push({
          key,
          distM,
          x: tx,
          z: tz,
          shipName: tv.name || tv.shipName || 'Merchant Sail',
          flag: tv.flag || tv.originName || tv.homePort || 'merchant colours',
          colors: tv.colors || 'portugal',
          actuallyHostile: false,
          encounter: null,
          isAmbientTrade: true,
        });
      }
    }

    candidates.sort((a, b) => a.distM - b.distM);
    for (const cand of candidates) {
      const prev = seenAt.get(cand.key);
      if (Number.isFinite(prev) && nowMs - prev < cooldownMs) continue;
      seenAt.set(cand.key, nowMs);
      lastGlobalAlertMs = nowMs;

      const dx = cand.x - boat.x;
      const dz = cand.z - boat.z;
      const bearingDeg = vwWrap360((Math.atan2(dx, -dz) * 180) / Math.PI);
      const compassBrg = vwWrap360(bearingDeg - (voyage.variation ?? 0));
      const relDeg = (((bearingDeg - (boat.heading ?? 0)) + 540) % 360) - 180;
      const callout = relativeBearingCall(relDeg);
      const distNm = +(cand.distM / 1852).toFixed(2);
      const enc = cand.encounter ?? {
        id: cand.key,
        kind: 'sail',
        shipName: cand.shipName,
        flag: cand.flag,
        colors: cand.colors,
        battleColors: cand.actuallyHostile ? 'jolly-roger' : cand.colors,
        actuallyHostile: cand.actuallyHostile,
        apparentHostile: cand.actuallyHostile,
        bearingDeg,
        compassBearingDeg: compassBrg,
        bearingPoint: compassPointName(compassBrg),
        relBearingDeg: relDeg,
        distanceNm: Math.max(0.2, distNm),
        callout,
        archetype: { title: cand.actuallyHostile ? 'Armed Corsair' : 'Passing Merchantman', rig: 'ocean-going sail' },
      };

      const priorTier = voyage?.tier && voyage.tier !== 'deck' ? voyage.tier : null;
      const holdLabel = priorTier && priorTier !== 'watch' ? 'Hold course & resume' : 'Hold course';
      return {
        type: 'sail',
        title: `¡Vela! Sail ho! ${callout}`,
        text: `The masthead lookout sings out: "Sail ${callout}!" ${cand.shipName} (${Math.round(cand.distM)} m off, bearing ${compassPointName(compassBrg)} by the compass — ${cand.flag}). What are your orders?`,
        encounter: enc,
        priorTier,
        choices: [
          { id: 'spyglass', label: "🔭 Crow's Nest & Spyglass" },
          { id: 'hail', label: '🎺 Close to hail (News & Prices)' },
          { id: 'hold', label: holdLabel },
          { id: 'fight', label: '⚔️ Clear for action!' },
          { id: 'avoid', label: 'Bear away to avoid' },
        ],
        log: `Lookout sighted ${cand.shipName} ${callout} (${Math.round(cand.distM)} m, bearing ${compassPointName(compassBrg)}).`,
      };
    }
    return null;
  }

  return { pollNearbySail, markSeen };
}

/**
 * Turns hailing a friendly sail at sea into concrete ashore & navigation value (CAREER.md):
 * logs real overseas market price rumours into the captain's ledger AND reconciles dead reckoning.
 */
export function buildHailSeaRumorOutcome({
  intelPacket = null,
  encounter = null,
  voyage = null,
  ports = [],
  era = null,
  ledger = null,
} = {}) {
  let drTightened = false;
  if (voyage && Number.isFinite(voyage.latUncNm) && Number.isFinite(voyage.lonUncNm)) {
    const before = Math.hypot(voyage.latUncNm, voyage.lonUncNm);
    if (before > 6) {
      voyage.latUncNm = Math.max(3, voyage.latUncNm * 0.65);
      voyage.lonUncNm = Math.max(4, voyage.lonUncNm * 0.65);
      // Comparing reckonings with a passing master also pulls dead reckoning 35% closer to truth.
      if (voyage.dr && voyage.true) {
        voyage.dr.lat += (voyage.true.lat - voyage.dr.lat) * 0.35;
        voyage.dr.lon += (voyage.true.lon - voyage.dr.lon) * 0.35;
      }
      drTightened = true;
    }
  }

  const originId = intelPacket?.originPort?.id ?? encounter?.originPort?.id ?? null;
  const destId = intelPacket?.destPort?.id ?? encounter?.destPort?.id ?? null;
  const dateMs = Number.isFinite(voyage?.dateMs) ? voyage.dateMs : Date.UTC(1550, 2, 24);
  const originPort = (ports ?? []).find((p) => p.id === originId) ?? null;
  const destPort = (ports ?? []).find((p) => p.id === destId) ?? null;

  let rumors = [];
  if (originPort && era && ports?.length) {
    rumors = buildMarketRumorIntel({ port: originPort, ports, era, ledger, dateMs, maxRumors: 2 });
  }
  if (!rumors.length && destPort && era && ports?.length) {
    rumors = buildMarketRumorIntel({ port: destPort, ports, era, ledger, dateMs, maxRumors: 2 });
  }

  const shipName = intelPacket?.shipName ?? encounter?.shipName ?? 'Passing sail';
  const bits = [`Spoke ${shipName}.`];
  if (rumors.length) bits.push(`Trade word logged: ${rumors[0].hintTag}.`);
  if (drTightened) bits.push('Compared reckonings — chart drift narrowed.');
  return {
    rumors,
    drTightened,
    summary: bits.join(' '),
  };
}

/**
 * Produces a rewarding First Mate commentary line whenever the captain shoots a celestial sight.
 */
export function formatSightCelebration({ sightRes, firstMateName = null } = {}) {
  if (!sightRes?.ok) return '';
  const who = firstMateName ? `${firstMateName}: ` : 'Pilot: ';
  const body = sightRes.kind === 'polaris' ? 'Polaris' : 'the meridian sun';
  const errLg = Math.max(1, Math.round((Number(sightRes.latUncNm) || 6) / 3.43));
  return `${who}"Good sight on ${body}, Captain — latitude fixed at ${formatLatitude(sightRes.lat)} (±${errLg} lg). Morale lifted on deck."`;
}
