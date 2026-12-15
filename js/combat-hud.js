// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Tactical Naval Combat HUD: Enemy Target Telemetry (range, broadside arc, hull/rig/crew bars,
// surrender/fire/flood badges), Gunner Shot Hit/Miss/Splash Callout Strip, and Broadside/Deck
// camera toggle. Strictly diff-throttled for zero per-frame DOM thrash or JS allocations.
import { compassPointName } from './voyage/compass.js';

const CH_RAD = Math.PI / 180;
const CH_UPDATE_MS = 120;
const CH_FEEDBACK_TTL_MS = 5500;
const chWrap360 = (d) => ((d % 360) + 360) % 360;
const chRelAngle = (brg, hdg) => (((brg - hdg + 540) % 360) - 180);
const chClamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * Pure telemetry snapshot for the active enemy or engaged target vessel.
 */
export function computeCombatTelemetry({
  playerBoat = null,
  targetVessel = null,
  gunnery = null,
  rangeLimitM = 1400,
} = {}) {
  const tb = targetVessel?.boat ?? targetVessel ?? null;
  if (!playerBoat || !tb || tb.showProw === false || targetVessel?.dormantEncounter) return null;
  if (!Number.isFinite(tb.x) || !Number.isFinite(tb.z) || !Number.isFinite(playerBoat.x) || !Number.isFinite(playerBoat.z)) {
    return null;
  }
  const dx = tb.x - playerBoat.x;
  const dz = tb.z - playerBoat.z;
  const distM = Math.round(Math.hypot(dx, dz));
  if (distM > rangeLimitM) return null;

  const bearingDeg = chWrap360((Math.atan2(dx, -dz) * 180) / Math.PI);
  const relDeg = chRelAngle(bearingDeg, playerBoat.heading ?? 0);
  const broadsideSide = relDeg >= 0 ? 'starboard' : 'port';
  const sideLabel = broadsideSide === 'starboard' ? 'Starboard' : 'Port';
  const arcHalfDeg = gunnery?.isSwivelBattery ? 52 : 42;
  const offBeam = Math.abs(Math.abs(relDeg) - 90);
  const inBroadsideArc = offBeam <= arcHalfDeg;

  const dmg = tb.damage ?? {};
  const hullPct = Math.round(chClamp(Number.isFinite(dmg.hullIntegrity) ? dmg.hullIntegrity : 1, 0, 1) * 100);
  const rigPct = Math.round(chClamp(Number.isFinite(dmg.rigIntegrity) ? dmg.rigIntegrity : 1, 0, 1) * 100);
  const cas = dmg.crewCasualties ?? null;
  const crewTotal = cas?.total ?? targetVessel?.company?.members?.length ?? 20;
  const crewAble = cas?.able ?? crewTotal;
  const moralePct = Math.round(chClamp(Number.isFinite(dmg.battleMorale) ? dmg.battleMorale : 1, 0, 1) * 100);
  const fires = Number.isFinite(dmg.activeFires) ? dmg.activeFires : (dmg.fireIntensity > 0.05 ? 1 : 0);
  const flooding = Boolean((dmg.floodingRate ?? 0) > 0.002 || (dmg.floodingTonnes ?? 0) > 0.8);
  const surrendered = Boolean(dmg.surrendered || tb.surrendered);
  const sunk = Boolean(dmg.sunk);
  const canBoard = distM <= 36 && !sunk;

  let arcHint;
  if (sunk) {
    arcHint = 'Enemy foundering!';
  } else if (surrendered) {
    arcHint = canBoard ? 'Struck colors — board to claim prize!' : 'Struck colors — close within 35 m to board';
  } else if (distM > 540) {
    arcHint = `Closing to cannon range (${distM} m)`;
  } else if (inBroadsideArc) {
    arcHint = `${sideLabel} broadside bears ✓`;
  } else if (Math.abs(relDeg) < 90 - arcHalfDeg) {
    const turnDir = relDeg >= 0 ? 'port' : 'starboard';
    arcHint = `Off the bow — turn ${turnDir} to unmask ${sideLabel.toLowerCase()} guns`;
  } else {
    arcHint = `Off the quarter — wear round to unmask ${sideLabel.toLowerCase()} guns`;
  }

  return {
    shipName: tb.shipName || targetVessel?.currentEncounter?.shipName || 'Hostile Sail',
    flag: targetVessel?.currentEncounter?.flag || (targetVessel?.isPirate ? 'Corsair Raider' : 'Enemy Vessel'),
    distM,
    bearingDeg: Math.round(bearingDeg),
    bearingPoint: compassPointName(bearingDeg),
    relDeg: Math.round(relDeg),
    broadsideSide,
    inBroadsideArc,
    arcHint,
    hullPct,
    rigPct,
    crewAble,
    crewTotal,
    moralePct,
    fires,
    flooding,
    surrendered,
    sunk,
    canBoard,
  };
}

/**
 * Formats a gunnery damage or splash report into a crisp, unmistakable Gunner's Callout.
 */
export function formatCombatShotEvent(report, { isOwnHit = false, targetName = 'Enemy' } = {}) {
  if (!report) return null;
  if (isOwnHit) {
    const hull = Number.isFinite(report.hullIntegrity) ? ` (Hull ${Math.round(report.hullIntegrity * 100)}%)` : '';
    const fire = report.fires ? ' · Fire started!' : '';
    return { tone: 'danger', text: `⚠ STRUCK! Enemy shot hit our ${report.hitZone === 'rigging' ? 'rigging' : 'hull'}${hull}${fire}` };
  }
  if (report.kind === 'ship' || report.kind === 'hit') {
    const name = report.targetName || targetName;
    if (report.surrendered) {
      return { tone: 'victory', text: `🏳️ ${name} STRUCK HER COLORS! Close to take your prize!` };
    }
    if (report.sunk) {
      return { tone: 'victory', text: `⚓ ${name} IS FOUNDERING! Enemy hull broke below the waterline!` };
    }
    if (report.magazineExploded) {
      return { tone: 'hit', text: `💥 MAGAZINE EXPLOSION aboard ${name}! (${report.magazineExplosionYieldMj} MJ)` };
    }
    const extras = [];
    if (report.breaches) extras.push(`${report.breaches} breach${report.breaches > 1 ? 'es' : ''}`);
    if (report.fires) extras.push(`${report.fires} fire${report.fires > 1 ? 's' : ''}`);
    if (report.casualtiesKilled || report.casualtiesWounded) {
      extras.push(`${(report.casualtiesKilled || 0) + (report.casualtiesWounded || 0)} crew hit`);
    }
    const extraBit = extras.length ? ` · ${extras.join(', ')}` : '';
    if (report.hitZone === 'rigging') {
      const rig = Number.isFinite(report.rigIntegrity) ? ` (${Math.round(report.rigIntegrity * 100)}% rig)` : '';
      return { tone: 'hit', text: `⛵ RIG HIT! ${name} ${report.mastGroup || 'main'} rigging${rig}${extraBit}` };
    }
    const hull = Number.isFinite(report.hullIntegrity) ? ` (${Math.round(report.hullIntegrity * 100)}% hull)` : '';
    return { tone: 'hit', text: `💥 DIRECT HIT! ${name} hull${hull}${extraBit}` };
  }
  if (report.kind === 'splash') {
    const shortM = Number(report.shortByM);
    if (Number.isFinite(shortM) && Math.abs(shortM) >= 12) {
      return shortM > 0
        ? { tone: 'miss', text: `💦 Splash ${Math.round(shortM)} m short — raise elevation +1°` }
        : { tone: 'miss', text: `💦 Splash ${Math.round(Math.abs(shortM))} m over — lower elevation −1°` };
    }
    const rng = Number.isFinite(report.rangeM) ? ` at ${Math.round(report.rangeM)} m` : '';
    return { tone: 'miss', text: `💦 Shot splashed wide${rng} — adjust train or close range` };
  }
  if (report.kind === 'building') {
    const pct = Number.isFinite(report.integrity) ? `${Math.round(report.integrity * 100)}%` : '';
    return { tone: 'hit', text: `💥 Struck ${report.buildingName || 'shore fort'} (${pct}${report.silenced ? ' · SILENCED' : ''})` };
  }
  return null;
}

/**
 * Computes an elevated broadside tactical orbit framing both the player's engaged rail
 * and the enemy target cleanly without the mainsail blocking the view.
 */
export function computeCombatBroadsideOrbit({ playerBoat, targetBoat, fallbackSide = 'starboard' } = {}) {
  if (!playerBoat) return null;
  let relDeg = fallbackSide === 'port' ? -90 : 90;
  let distM = 220;
  if (targetBoat && Number.isFinite(targetBoat.x) && Number.isFinite(targetBoat.z)) {
    const dx = targetBoat.x - playerBoat.x;
    const dz = targetBoat.z - playerBoat.z;
    distM = Math.hypot(dx, dz);
    const brg = chWrap360((Math.atan2(dx, -dz) * 180) / Math.PI);
    relDeg = chRelAngle(brg, playerBoat.heading ?? 0);
  }
  // Place orbit camera behind the OPPOSITE quarter looking across our smoking guns directly toward the enemy!
  const targetBrgRad = targetBoat
    ? Math.atan2(targetBoat.x - playerBoat.x, -(targetBoat.z - playerBoat.z))
    : ((playerBoat.heading ?? 0) + relDeg) * CH_RAD;
  const sideSign = relDeg >= 0 ? 1 : -1;
  // Slight aft-quarter offset (0.34 rad) shows our hull, deck crew & firing guns cleanly beside the enemy!
  const yaw = targetBrgRad - sideSign * 0.34;
  return {
    yaw,
    elevation: 0.29,
    distance: chClamp(28 + distM * 0.04, 28, 44),
  };
}

/**
 * Mounts and updates `#combat-target-hud` with strict DOM diffing & throttling.
 */
export function createCombatHudController(parent, {
  onToggleCombatView = null,
  onBoardTarget = null,
  documentRef = globalThis.document ?? null,
} = {}) {
  if (!parent || !documentRef) {
    return { sync() {}, pushFeedback() {}, hide() {}, get visible() { return false; } };
  }
  parent.querySelector?.('#combat-target-hud')?.remove();

  const el = (tag, cls = '', text = '') => {
    const n = documentRef.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  };

  const root = el('section', 'combat-target-hud');
  root.id = 'combat-target-hud';
  root.hidden = true;
  root.setAttribute('aria-label', 'Combat target');

  const head = el('div', 'cth-head');
  const titleWrap = el('div', 'cth-title-wrap');
  const nameEl = el('strong', 'cth-name');
  const rangeEl = el('span', 'cth-range');
  titleWrap.append(nameEl, rangeEl);

  const btnWrap = el('div', 'cth-actions');
  const boardBtn = el('button', 'cth-btn cth-board', '🪝 Board Prize');
  boardBtn.type = 'button';
  boardBtn.hidden = true;
  boardBtn.onclick = () => onBoardTarget?.();
  const viewBtn = el('button', 'cth-btn cth-view', 'Broadside View');
  viewBtn.type = 'button';
  viewBtn.onclick = () => onToggleCombatView?.();
  btnWrap.append(boardBtn, viewBtn);
  head.append(titleWrap, btnWrap);

  const arcEl = el('div', 'cth-arc');

  const bars = el('div', 'cth-bars');
  const makeBar = (label) => {
    const box = el('div', 'cth-bar');
    const lbl = el('span', 'cth-bar-lbl', label);
    const val = el('span', 'cth-bar-val', '100%');
    const track = el('div', 'cth-bar-track');
    const fill = el('div', 'cth-bar-fill');
    track.append(fill);
    box.append(lbl, val, track);
    return { box, val, fill };
  };
  const hullBar = makeBar('Hull');
  const rigBar = makeBar('Rig');
  const crewBar = makeBar('Crew');
  const tagsEl = el('div', 'cth-tags');
  bars.append(hullBar.box, rigBar.box, crewBar.box, tagsEl);

  const feedEl = el('div', 'cth-feed');
  feedEl.setAttribute('role', 'status');
  feedEl.hidden = true;

  root.append(head, arcEl, bars, feedEl);
  parent.append(root);

  let lastUpdateMs = -Infinity;
  let lastDmgRef = null;
  let lastShotRef = null;
  let lastShotsFired = -1;
  let lastTargetHull = -1;
  let lastTargetRig = -1;
  let lastOwnHull = -1;
  let feedbackText = '';
  let feedbackTone = 'info';
  let feedbackUntilMs = 0;
  let feedbackHighPriorityUntilMs = 0;

  // Cached last-written strings for zero-allocation DOM diffing
  let cName = '', cRange = '', cArc = '', cArcBear = '', cView = '', cHullTxt = '', cHullW = '', cRigTxt = '', cRigW = '', cCrewTxt = '', cCrewW = '', cTags = '', cFeed = '', cFeedTone = '';
  let cBoardHidden = true;

  const setText = (node, prev, next) => {
    if (prev !== next) node.textContent = next;
    return next;
  };
  const setWidth = (node, prev, next) => {
    if (prev !== next) node.style.width = next;
    return next;
  };

  function pushFeedback(text, tone = 'info', nowMs = performance.now()) {
    if (!text) return;
    const isHigh = tone === 'hit' || tone === 'victory' || tone === 'danger';
    // Never let a trailing water splash or info notice clobber a fresh hit/surrender/danger callout.
    if (!isHigh && nowMs < feedbackHighPriorityUntilMs) return;
    feedbackText = text;
    feedbackTone = tone;
    feedbackUntilMs = nowMs + CH_FEEDBACK_TTL_MS;
    if (isHigh) feedbackHighPriorityUntilMs = nowMs + 1600;
    if (cFeed !== text) { cFeed = text; feedEl.textContent = text; }
    if (cFeedTone !== tone) { cFeedTone = tone; feedEl.dataset.tone = tone; }
    if (feedEl.hidden) feedEl.hidden = false;
  }

  function hide() {
    if (!root.hidden) root.hidden = true;
    documentRef.body?.classList?.remove('combat-hud-open');
  }

  function sync({ active = false, playerBoat = null, targetVessel = null, gunnery = null, cameraMode = 'boat', nowMs = performance.now(), force = false } = {}) {
    if (!force && nowMs - lastUpdateMs < CH_UPDATE_MS) return;
    lastUpdateMs = nowMs;

    const tel = active ? computeCombatTelemetry({ playerBoat, targetVessel, gunnery }) : null;
    if (!tel) {
      hide();
      lastShotsFired = playerBoat?.magazine?.shotsFired ?? -1;
      lastTargetHull = -1;
      lastTargetRig = -1;
      lastOwnHull = playerBoat?.damage?.hullIntegrity ?? -1;
      return;
    }

    if (root.hidden) root.hidden = false;
    documentRef.body?.classList?.add('combat-hud-open');

    // Detect new damage, splash, own-hull hit, or fired salvo without missing a beat.
    const dmgRep = gunnery?.lastDamageReport ?? null;
    const shotRep = gunnery?.lastShotReport ?? null;
    if (dmgRep && dmgRep !== lastDmgRef) {
      lastDmgRef = dmgRep;
      const ev = formatCombatShotEvent(dmgRep, { targetName: tel.shipName });
      if (ev) pushFeedback(ev.text, ev.tone, nowMs);
    } else if (shotRep && shotRep !== lastShotRef) {
      lastShotRef = shotRep;
      const ev = formatCombatShotEvent(shotRep, { targetName: tel.shipName });
      if (ev) pushFeedback(ev.text, ev.tone, nowMs);
    }

    // Fallback delta detection so broadsides ALWAYS report hit/splash even if a report object was recycled.
    const curShots = playerBoat?.magazine?.shotsFired ?? -1;
    const curTHull = targetVessel?.boat?.damage?.hullIntegrity ?? 1;
    const curTRig = targetVessel?.boat?.damage?.rigIntegrity ?? 1;
    const curOwnHull = playerBoat?.damage?.hullIntegrity ?? 1;

    if (lastOwnHull >= 0 && curOwnHull < lastOwnHull - 0.004) {
      pushFeedback(`⚠ STRUCK! Enemy broadside hit our hull (Hull ${Math.round(curOwnHull * 100)}%)`, 'danger', nowMs);
    } else if (lastTargetHull >= 0 && curTHull < lastTargetHull - 0.004 && (!dmgRep || nowMs > feedbackUntilMs - 4800)) {
      const drop = Math.max(1, Math.round((lastTargetHull - curTHull) * 100));
      pushFeedback(`💥 HIT! ${tel.shipName} hull −${drop}% (${tel.hullPct}% hull remaining)`, 'hit', nowMs);
    } else if (lastTargetRig >= 0 && curTRig < lastTargetRig - 0.004 && (!dmgRep || nowMs > feedbackUntilMs - 4800)) {
      const drop = Math.max(1, Math.round((lastTargetRig - curTRig) * 100));
      pushFeedback(`⛵ RIG HIT! ${tel.shipName} sails/rigging −${drop}% (${tel.rigPct}% rig)`, 'hit', nowMs);
    } else if (lastShotsFired >= 0 && curShots > lastShotsFired && nowMs > feedbackUntilMs - 4600) {
      pushFeedback(`🔥 Broadside away at ${tel.distM} m — watching for splash…`, 'info', nowMs);
    }
    lastShotsFired = curShots;
    lastTargetHull = curTHull;
    lastTargetRig = curTRig;
    lastOwnHull = curOwnHull;

    if (feedbackText && nowMs > feedbackUntilMs) {
      feedbackText = '';
      if (!feedEl.hidden) feedEl.hidden = true;
    }

    cName = setText(nameEl, cName, `⚔ ${tel.shipName}`);
    cRange = setText(rangeEl, cRange, `${tel.distM} m · ${tel.bearingPoint} (${tel.bearingDeg}°)`);
    cArc = setText(arcEl, cArc, tel.arcHint);
    const bearFlag = tel.surrendered ? 'victory' : tel.inBroadsideArc ? 'ready' : 'turn';
    if (cArcBear !== bearFlag) { cArcBear = bearFlag; arcEl.dataset.state = bearFlag; }

    const nextViewLbl = cameraMode === 'ship' ? 'View: Deck' : 'Broadside View';
    cView = setText(viewBtn, cView, nextViewLbl);
    const hideBoard = !tel.canBoard;
    if (cBoardHidden !== hideBoard) { cBoardHidden = hideBoard; boardBtn.hidden = hideBoard; }

    cHullTxt = setText(hullBar.val, cHullTxt, `${tel.hullPct}%`);
    cHullW = setWidth(hullBar.fill, cHullW, `${tel.hullPct}%`);
    hullBar.fill.dataset.lvl = tel.hullPct <= 35 ? 'low' : tel.hullPct <= 70 ? 'mid' : 'hi';

    cRigTxt = setText(rigBar.val, cRigTxt, `${tel.rigPct}%`);
    cRigW = setWidth(rigBar.fill, cRigW, `${tel.rigPct}%`);
    rigBar.fill.dataset.lvl = tel.rigPct <= 35 ? 'low' : tel.rigPct <= 70 ? 'mid' : 'hi';

    const crewPct = tel.crewTotal > 0 ? Math.round((tel.crewAble / tel.crewTotal) * 100) : 100;
    cCrewTxt = setText(crewBar.val, cCrewTxt, `${tel.crewAble}/${tel.crewTotal}`);
    cCrewW = setWidth(crewBar.fill, cCrewW, `${crewPct}%`);
    crewBar.fill.dataset.lvl = crewPct <= 40 ? 'low' : crewPct <= 75 ? 'mid' : 'hi';

    const tagBits = [];
    if (tel.surrendered) tagBits.push('🏳️ STRUCK COLORS');
    if (tel.sunk) tagBits.push('⚓ FOUNDERING');
    if (tel.fires > 0) tagBits.push(`🔥 ${tel.fires} FIRE${tel.fires > 1 ? 'S' : ''}`);
    if (tel.flooding) tagBits.push('💧 TAKING WATER');
    const tagStr = tagBits.join(' · ');
    if (cTags !== tagStr) {
      cTags = tagStr;
      tagsEl.textContent = tagStr;
      tagsEl.hidden = !tagStr;
    }
  }

  return {
    sync,
    pushFeedback,
    hide,
    get visible() { return !root.hidden; },
  };
}
