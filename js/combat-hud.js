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
  const canBoard = !sunk && (distM <= 36 || (surrendered && distM <= 240));
  const aimOnTarget = gunnery?.aimSummary?.hitKind === 'ship';
  const autoRangeOn = Boolean(gunnery?.autoRange);

  let arcHint;
  if (sunk) {
    arcHint = 'Enemy foundering!';
  } else if (surrendered) {
    arcHint = canBoard ? 'Struck colors — board to claim prize!' : 'Struck colors — close within 240 m to board to claim prize';
  } else if (distM > 540) {
    arcHint = `Closing to cannon range (${distM} m)`;
  } else if (inBroadsideArc) {
    arcHint = gunnery?.ordered === broadsideSide
      ? `🔥 ${sideLabel} broadside laying & bearing — stand by!`
      : aimOnTarget
        ? `🎯 ${sideLabel} guns ON TARGET (${distM} m) — give fire!`
        : `${sideLabel} broadside bears ✓`;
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
    aimOnTarget,
    autoRangeOn,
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
 * Computes an elevated broadside tactical orbit framing BOTH ships:
 * camera sits behind our opposite aft-quarter looking across our manned gun deck
 * straight at the enemy hull (`placeOrbitCamera` sets `camera.yaw = -orbit.yaw`, so
 * `orbit.yaw = -targetBrgRad + sideSign * 0.24` aims directly toward `targetBoat`).
 */
export function computeCombatBroadsideOrbit({ playerBoat, targetBoat, fallbackSide = 'starboard', aspect = 1.6 } = {}) {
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
  const targetBrgRad = targetBoat
    ? Math.atan2(targetBoat.x - playerBoat.x, -(targetBoat.z - playerBoat.z))
    : ((playerBoat.heading ?? 0) + relDeg) * CH_RAD;
  const sideSign = relDeg >= 0 ? 1 : -1;
  // Negate targetBrgRad to match placeOrbitCamera's `camera.yaw = -orbit.yaw`,
  // then offset slightly aft (+sideSign * 0.24) so our engaged gun deck frames the foreground!
  const yaw = -targetBrgRad + sideSign * 0.24;
  const portraitScale = (Number.isFinite(aspect) && aspect > 0 && aspect < 1)
    ? Math.min(1.85, 1.08 / Math.max(0.45, aspect))
    : 1;
  return {
    yaw,
    elevation: 0.26,
    distance: chClamp((28 + distM * 0.035) * portraitScale, 28, 76),
  };
}

/**
 * Computes a wind-safe broadside sailing heading (`>= 54°` off true wind) so `Bear`
 * brings our guns cleanly to bear on a beam/broad reach and NEVER luffs the ship into irons.
 * Note: `P.windDir` blows toward `(cos(w), sin(w))`, so wind-FROM compass heading is `(windDirDeg - 90 + 360) % 360`.
 */
export function computeWindSafeBroadsideHeading({
  playerBoat = null,
  targetBoat = null,
  windDirDeg = 118,
  preferredSide = null,
  minOffWindDeg = 54,
} = {}) {
  if (!playerBoat || !targetBoat) return null;
  const dx = (targetBoat.x ?? 0) - (playerBoat.x ?? 0);
  const dz = (targetBoat.z ?? 0) - (playerBoat.z ?? 0);
  const bearingDeg = chWrap360((Math.atan2(dx, -dz) * 180) / Math.PI);
  const curHeading = chWrap360(playerBoat.heading ?? 0);
  const windFromDeg = chWrap360((Number.isFinite(windDirDeg) ? windDirDeg : 118) - 90);

  const evalCandidate = (side) => {
    const rawHdg = chWrap360(side === 'starboard' ? bearingDeg - 90 : bearingDeg + 90);
    const windRel = chRelAngle(rawHdg, windFromDeg);
    let safeHdg = rawHdg;
    let clamped = false;
    if (Math.abs(windRel) < minOffWindDeg) {
      clamped = true;
      // Push to the edge of the sailing cone that keeps the enemy best inside the broadside arc.
      const plusHdg = chWrap360(windFromDeg + minOffWindDeg);
      const minusHdg = chWrap360(windFromDeg - minOffWindDeg);
      const errPlus = Math.abs(chRelAngle(plusHdg, rawHdg));
      const errMinus = Math.abs(chRelAngle(minusHdg, rawHdg));
      safeHdg = errPlus <= errMinus ? plusHdg : minusHdg;
    }
    const turnDiff = chRelAngle(safeHdg, curHeading);
    const angleOffWindDeg = Math.abs(chRelAngle(safeHdg, windFromDeg));
    const arcErrorDeg = Math.abs(chRelAngle(safeHdg, rawHdg));
    // Prefer un-clamped clean reaches, then smaller turn, with gentle tie-break for preferredSide.
    const score = (clamped ? 90 : 0) + arcErrorDeg * 1.4 + Math.abs(turnDiff) * 0.45 - (preferredSide === side ? 12 : 0);
    return { side, headingDeg: Math.round(safeHdg), turnDiff, angleOffWindDeg: Math.round(angleOffWindDeg), clamped, score };
  };

  const stbd = evalCandidate('starboard');
  const port = evalCandidate('port');
  const best = stbd.score <= port.score ? stbd : port;
  const rudderDeg = Math.max(-30, Math.min(30, Math.round(best.turnDiff * 0.85 * 2) / 2));
  return {
    side: best.side,
    headingDeg: best.headingDeg,
    rudderDeg,
    angleOffWindDeg: best.angleOffWindDeg,
    inIronsAvoided: stbd.clamped || port.clamped,
  };
}

/**
 * Mounts and updates `#combat-target-hud` with strict DOM diffing & throttling.
 */
export function createCombatHudController(parent, {
  onToggleCombatView = null,
  onBoardTarget = null,
  onToggleAutoRange = null,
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
  const autoBtn = el('button', 'cth-btn cth-auto', 'Auto-Aim: ON');
  autoBtn.type = 'button';
  autoBtn.title = 'Toggle Gunner’s Mate live ballistic ranging';
  autoBtn.onclick = () => onToggleAutoRange?.();
  const viewBtn = el('button', 'cth-btn cth-view', 'Broadside View');
  viewBtn.type = 'button';
  viewBtn.onclick = () => onToggleCombatView?.();
  btnWrap.append(boardBtn, viewBtn, autoBtn);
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
  let cName = '', cRange = '', cArc = '', cArcBear = '', cView = '', cAuto = '', cBoardLbl = '', cHullTxt = '', cHullW = '', cRigTxt = '', cRigW = '', cCrewTxt = '', cCrewW = '', cTags = '', cFeed = '', cFeedTone = '';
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

    const compact = (documentRef.defaultView?.innerWidth ?? globalThis.innerWidth ?? 1200) <= 520;
    const fullRange = `${tel.distM} m · ${tel.bearingPoint} (${tel.bearingDeg}°)`;
    cName = setText(nameEl, cName, `⚔ ${tel.shipName}`);
    cRange = setText(rangeEl, cRange, compact ? `${tel.distM} m · ${tel.bearingPoint}` : fullRange);
    if (rangeEl.title !== fullRange) rangeEl.title = fullRange;
    cArc = setText(arcEl, cArc, tel.arcHint);
    const bearFlag = (tel.surrendered || tel.sunk) ? 'victory' : tel.inBroadsideArc ? 'ready' : 'turn';
    if (cArcBear !== bearFlag) { cArcBear = bearFlag; arcEl.dataset.state = bearFlag; }

    const nextViewLbl = cameraMode === 'ship' ? (compact ? 'Deck' : '⇄ Deck View') : (compact ? 'Broadside' : '⇄ Broadside View');
    cView = setText(viewBtn, cView, nextViewLbl);
    const viewTip = cameraMode === 'ship' ? 'Return to first-person deck view' : 'Switch to elevated broadside tactical view';
    if (viewBtn.title !== viewTip) viewBtn.title = viewTip;
    const nextAutoLbl = tel.autoRangeOn ? (compact ? 'Aim: ON' : 'Auto-Aim: ON') : (compact ? 'Aim: OFF' : 'Auto-Aim: OFF');
    cAuto = setText(autoBtn, cAuto, nextAutoLbl);
    if (tel.autoRangeOn) autoBtn.classList?.add?.('is-on');
    else autoBtn.classList?.remove?.('is-on');
    autoBtn.setAttribute('aria-pressed', String(tel.autoRangeOn));
    const hideBoard = !tel.canBoard;
    if (cBoardHidden !== hideBoard) { cBoardHidden = hideBoard; boardBtn.hidden = hideBoard; }
    const nextBoardLbl = tel.surrendered ? (compact ? '🏳️ Prize' : '🏳️ Claim Prize') : (compact ? '🪝 Board' : '🪝 Board Prize');
    cBoardLbl = setText(boardBtn, cBoardLbl, nextBoardLbl);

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

/**
 * Rewarding Prize Taken! disposition card when an enemy strikes colors or is boarded:
 * Commission into Squadron (when consort slot open), Ransom & Plunder Purse, or Sink & Salvage.
 */
export function showPrizeTakenCard(parent, {
  shipName = 'Captured Vessel',
  flag = 'Hostile Sail',
  hullPct = 75,
  plunder = {},
  canCommissionConsort = false,
  consortCount = 0,
  consortMax = 3,
  coinLabel = '',
  onCommission = null,
  onRansomPlunder = null,
  onSinkSalvage = null,
  onClose = null,
  documentRef = globalThis.document ?? null,
} = {}) {
  if (!parent || !documentRef) return null;
  parent.querySelector?.('#prize-taken-modal')?.remove();

  const el = (tag, cls = '', text = '') => {
    const n = documentRef.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  };

  const backdrop = el('div', 'prize-backdrop');
  backdrop.id = 'prize-taken-modal';
  const card = el('div', 'prize-card');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-labelledby', 'prize-taken-title');

  const close = () => { backdrop.remove(); onClose?.(); };
  const kicker = el('div', 'prize-kicker', `VICTORY AT SEA · ${String(flag).toUpperCase()}`);
  const title = el('h2', 'prize-title', `⚔️ Prize Taken: ${shipName}`);
  title.id = 'prize-taken-title';
  const repairPct = Math.round((plunder?.scuttleHullRepair ?? 0.25) * 100);
  const cargoT = Math.max(4, Math.round(plunder?.cargoTonnes ?? 8));
  const summary = el(
    'p',
    'prize-summary',
    `${shipName} (${Math.round(hullPct)}% hull remaining) has yielded to your colours. ${coinLabel ? `Her strongbox & ransom value: ${coinLabel}. ` : ''}Choose how to dispose of your prize:`,
  );

  const actions = el('div', 'prize-actions');
  if (canCommissionConsort && onCommission) {
    const btn = el('button', 'prize-btn prize-btn-primary', `🏴 Commission into Squadron (${consortCount}/${consortMax} consorts)`);
    btn.type = 'button';
    btn.dataset.prizeAction = 'commission';
    btn.onclick = () => { close(); onCommission(); };
    actions.append(btn);
  }
  if (onRansomPlunder) {
    const btn = el('button', `prize-btn${canCommissionConsort ? '' : ' prize-btn-primary'}`, `💰 Ransom & Plunder Purse (${coinLabel || '+coin'} · +${cargoT} t cargo & standing)`);
    btn.type = 'button';
    btn.dataset.prizeAction = 'ransom';
    btn.onclick = () => { close(); onRansomPlunder(); };
    actions.append(btn);
  }
  if (onSinkSalvage) {
    const btn = el('button', 'prize-btn', `🔨 Sink & Salvage (+${repairPct}% hull/rig repair & stores)`);
    btn.type = 'button';
    btn.dataset.prizeAction = 'salvage';
    btn.onclick = () => { close(); onSinkSalvage(); };
    actions.append(btn);
  }

  card.append(kicker, title, summary, actions);
  backdrop.append(card);
  parent.append(backdrop);
  actions.querySelector('button')?.focus?.();
  return { element: backdrop, close };
}
