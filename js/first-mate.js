// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The first mate ashore. The mate is one of the people of the port the captain started from: a person of the
// model, chosen there, who from then on goes where the captain goes. Aboard they are the ship's mate; when the
// captain walks a town they walk a step behind. This is that figure: one body of the same kind as stands the forts'
// posts (js/crew.js draws it, posed and skinned on the GPU), with the chosen person's name, sex and face, and the
// few numbers that say where it stands and how it walks. Each frame only those numbers change.
import { ASHORE_RUN_CLIP_S, ASHORE_RUN_STRIDE_M, ASHORE_WALK_CLIP_S, ASHORE_WALK_STRIDE_M } from './ashore-locomotion.js';
import { createDeckhand, garrisonEnlist } from './crew.js';
import { CREW_FACE_SPEAKER_MATE_ID } from './crew-continuum-draw.js';
import { crewAdvanceWalk } from './crew-motion.js';
import { gltfTRS } from './gltf.js';
import { CAPTAIN_DEFAULT_EPOCH_MS, PLAYER_CAPTAIN_FACE_IDENTITY, applyCaptainProfileToActor, birthDateForAge } from './captain-profile.js';

// A seaman's coat and breeches, in linear colour.
const MATE_COAT = Object.freeze([0.035, 0.07, 0.16]), MATE_BREECHES = Object.freeze([0.3, 0.25, 0.17]);
// The mate keeps within a few steps: sets off when the captain is this far, and stops this near.
export const MATE_SETS_OFF_M = 2.4, MATE_STOPS_M = 1.5, MATE_WALK_MS = 2.35, MATE_RUN_MS = 6.2;
// Farther than this they are not walked to but found beside the captain (who came ashore, or was carried off).
const MATE_LOST_M = 36, MATE_STUCK_S = 2.5, MATE_RECENTRE_M = 300;

// The figure of `person` ({id, name, sex: 'm' | 'f', age, role, people}, or null when walking ashore without a
// recruited first mate yet) and the captain ashore, in one small garrison. `people` is the culture of the native
// town they were chosen in (js/indigenous-dress.js portFolkCulture), or null for a colonial port's: they are drawn
// as their people are, and wear the seaman's coat only if colonial.
export function createMateFigure(person = null, shipCaptain = null) {
  let figure = null;
  if (person) {
    figure = createDeckhand();
    const people = person.people ?? null;
    Object.assign(figure, { id: 'first-mate', role: 'First mate', stationKind: 'mate', garrison: true, indigenous: people != null, cultureId: people, modelVariant: 'colonial', crewIndex: 0, faceIdentity: CREW_FACE_SPEAKER_MATE_ID,
      birthDateMs: Number.isFinite(person.birthDateMs) ? person.birthDateMs : birthDateForAge(person.age ?? 30, person.hiredAtDateMs ?? CAPTAIN_DEFAULT_EPOCH_MS),
      time: 0, walkTime: 0, walk: 0, brace: 0, work: 0, yaw: 0, visible: false, shirt: [...MATE_COAT], trousers: [...MATE_BREECHES], dress: 0, stuck: 0, placed: false });
    garrisonEnlist(figure, { ...person, of: 'mate' });
  }
  const captainFigure = createDeckhand();
  const capSex = (shipCaptain?.sex === 'm' || shipCaptain?.sex === 'male') ? 'male' : 'female';
  Object.assign(captainFigure, {
    id: shipCaptain?.id ?? 'player-captain', name: shipCaptain?.name ?? 'Captain', role: 'Captain',
    sex: capSex, stationKind: 'captain', garrison: true, indigenous: false, modelVariant: 'colonial', crewIndex: figure ? 1 : 0,
    faceIdentity: PLAYER_CAPTAIN_FACE_IDENTITY,
    birthDateMs: Number.isFinite(shipCaptain?.birthDateMs) ? shipCaptain.birthDateMs : birthDateForAge(shipCaptain?.soul?.age ?? 26, CAPTAIN_DEFAULT_EPOCH_MS),
    genome: shipCaptain?.genome ?? null,
    biometrics: shipCaptain?.biometrics ?? null,
    soul: shipCaptain?.soul ? { ...shipCaptain.soul } : { id: PLAYER_CAPTAIN_FACE_IDENTITY, name: shipCaptain?.name ?? 'Captain', sex: capSex === 'male' ? 'm' : 'f', age: 26 },
    time: 0, walkTime: 0, walk: 0, brace: 0, work: 0, yaw: 0, visible: false,
    shirt: shipCaptain?.shirt ? [...shipCaptain.shirt] : [0.06, 0.08, 0.14],
    trousers: shipCaptain?.trousers ? [...shipCaptain.trousers] : [0.12, 0.10, 0.09],
    skin: shipCaptain?.skin ? [...shipCaptain.skin] : captainFigure.skin,
    hair: shipCaptain?.hair ? [...shipCaptain.hair] : captainFigure.hair,
    hat: shipCaptain?.hat ? [...shipCaptain.hat] : captainFigure.hat,
    face: shipCaptain?.face ? [...shipCaptain.face] : captainFigure.face,
    dress: Number.isFinite(shipCaptain?.dress) ? shipCaptain.dress : 0,
    compMask: Number.isFinite(shipCaptain?.compMask) ? shipCaptain.compMask : 0,
    placed: false,
  });
  // A captain whose ship brings no look of theirs wears one of the company's faces, under their own name and post.
  if (!captainFigure.skin || !captainFigure.hair || !captainFigure.face) {
    const { name, role, stationKind, faceIdentity, birthDateMs, compMask } = captainFigure;
    garrisonEnlist(captainFigure, { id: 1, name, sex: captainFigure.sex === 'male' ? 'm' : 'f' });
    Object.assign(captainFigure, { name, role, stationKind, faceIdentity, birthDateMs, compMask });
  }
  const port = { instances: [{ prefabId: 'first-mate' }], center: { x: 0, z: 0 } };
  const garrison = { port, origin: [0, 0, 0], soldiers: figure ? [figure, captainFigure] : [captainFigure], byBuilding: new Map(), units: [], time: 0, dateMs: null, watch: null };
  port.garrison = garrison;
  return { person: person ?? null, figure, captainFigure, garrison, port };
}

/** Updates the ashore Captain figure's live diploid genome, sex, age, coat dye, and groom mask in place. */
export function syncMateFigureAppearance(mate, profile, dateMs = CAPTAIN_DEFAULT_EPOCH_MS) {
  if (!mate?.captainFigure || !profile) return null;
  return applyCaptainProfileToActor(mate.captainFigure, profile, dateMs);
}

const mateTurn = (yaw, desired, most) => { const angle = Math.atan2(Math.sin(desired - yaw), Math.cos(desired - yaw)); return yaw + Math.max(-most, Math.min(most, angle)); };

/**
 * Walk the mate after the captain (and move the physical ashore captain figure with the player) for `dt` seconds.
 */
export function stepMateFigure(mate, dt, { ashore, captain, ground, open, firstPerson = true }) {
  const s = mate.figure, cap = mate.captainFigure, garrison = mate.garrison;
  dt = Math.max(0, Math.min(0.1, Number.isFinite(dt) ? dt : 0));
  if (!ashore || !captain) {
    if (s) { s.visible = false; s.placed = false; }
    if (cap) { cap.visible = false; cap.placed = false; }
    return false;
  }
  let moved = false;
  const anyPlaced = Boolean(s ? s.placed : cap?.placed);
  if (!anyPlaced || Math.hypot(captain.x - garrison.origin[0], captain.z - garrison.origin[2]) > MATE_RECENTRE_M) {
    garrison.origin[0] = Math.round(captain.x); garrison.origin[2] = Math.round(captain.z); mate.port.center.x = garrison.origin[0]; mate.port.center.z = garrison.origin[2];
    moved = true;
  }
  if (cap) {
    const prevX = cap.placed ? cap.x : captain.x;
    const prevZ = cap.placed ? cap.z : captain.z;
    const stepDist = Math.hypot(captain.x - prevX, captain.z - prevZ);
    const wasPlaced = cap.placed;
    cap.x = captain.x; cap.z = captain.z; cap.placed = true;
    cap.time += dt;
    const lm = captain.landMotion;
    if (lm?.active) {
      cap.yaw = Number.isFinite(captain.yaw) ? captain.yaw : cap.yaw;
      cap.walk = lm.walkWeight ?? 0;
      cap.walkTime = lm.walkTime ?? cap.walkTime;
      cap.landMotion = lm;
      const cy = (Number.isFinite(captain.y) ? captain.y : ground(cap.x, cap.z)) + 0.028;
      // Airborne jumps & landings track physical vertical position 1:1 with zero vertical lag.
      cap.y = (lm.airborne > 0.01 || !wasPlaced || moved || !Number.isFinite(cap.y))
        ? cy
        : cap.y + (cy - cap.y) * Math.min(1, dt * 22);
    } else {
      cap.landMotion = null;
      const moving = stepDist > 1e-4 && stepDist < 8.0;
      if (moving) crewAdvanceWalk(cap, stepDist);
      const lookYaw = Math.atan2(Math.sin(captain.yaw || 0), -Math.cos(captain.yaw || 0));
      const goalYaw = moving ? Math.atan2(captain.x - prevX, captain.z - prevZ) : lookYaw;
      cap.yaw = wasPlaced ? mateTurn(cap.yaw, goalYaw, dt * (moving ? 9.5 : 6.5)) : lookYaw;
      cap.walk += (Number(moving) - cap.walk) * (1 - Math.exp(-dt * 10));
      const cy = ground(cap.x, cap.z) + 0.028;
      cap.y = Number.isFinite(cap.y) && !moved && wasPlaced ? cap.y + (cy - cap.y) * Math.min(1, dt * 12) : cy;
    }
    cap.position.set([cap.x, cap.y, cap.z]);
    const ch = cap.yaw * 0.5;
    cap.rotation.set([0, Math.sin(ch), 0, Math.cos(ch)]);
    gltfTRS(cap.transform, [cap.x - garrison.origin[0], cap.y - garrison.origin[1], cap.z - garrison.origin[2]], cap.rotation, cap.scale);
    cap.visible = !firstPerson;
    cap._poseReady = lm?.active
      ? (firstPerson && lm.gaitSpeed < 0.02 && lm.airborne < 0.005 && lm.landSquash < 0.005)
      : (!(stepDist > 1e-4 && stepDist < 8.0) && cap.walk < 1e-3);
  }
  if (!s) return moved;
  const place = () => {
    // Beside the captain: behind first, then to either hand, then anywhere about them that is open.
    const back = (captain.viewYaw ?? captain.yaw ?? 0) + Math.PI;
    for (const turn of [0, 0.7, -0.7, 1.5, -1.5, 2.4, -2.4, Math.PI]) {
      const x = captain.x + Math.sin(back + turn) * MATE_STOPS_M, z = captain.z - Math.cos(back + turn) * MATE_STOPS_M;
      if (open(x, z)) { s.x = x; s.z = z; s.placed = true; s.stuck = 0; s.walk = 0; return; }
    }
    s.x = captain.x; s.z = captain.z; s.placed = true; s.stuck = 0; s.walk = 0;
  };
  if (!s.placed) place();
  let dx = captain.x - s.x, dz = captain.z - s.z, away = Math.hypot(dx, dz);
  if (away > MATE_LOST_M || s.stuck > MATE_STUCK_S) { place(); dx = captain.x - s.x; dz = captain.z - s.z; away = Math.hypot(dx, dz); }
  s.time += dt;
  s.going = s.going ? away > MATE_STOPS_M : away > MATE_SETS_OFF_M;
  let stepped = 0;
  if (s.going && dt > 0) {
    // A walk beside a walking captain, an athletic sprint to catch up to a running captain.
    const pace = Math.min(away - MATE_STOPS_M * 0.9, (away > 4.2 ? MATE_RUN_MS : MATE_WALK_MS) * dt), ux = dx / away, uz = dz / away;
    const nx = s.x + ux * pace, nz = s.z + uz * pace;
    if (open(nx, nz)) { s.x = nx; s.z = nz; stepped = pace; }
    else if (Math.abs(ux) > 0.05 && open(s.x + Math.sign(ux) * pace, s.z)) { s.x += Math.sign(ux) * pace; stepped = pace; }
    else if (Math.abs(uz) > 0.05 && open(s.x, s.z + Math.sign(uz) * pace)) { s.z += Math.sign(uz) * pace; stepped = pace; }
    s.stuck = stepped ? 0 : s.stuck + dt;
  } else s.stuck = 0;
  // They face the way they go, and the captain when they stand.
  const prevMateYaw = s.yaw;
  s.yaw = mateTurn(s.yaw, Math.atan2(dx, dz), dt * (stepped ? 8.5 : 4.2));
  const mateSpeed = dt > 1e-5 ? stepped / dt : 0;
  const targetMateRun = Math.max(0, Math.min(1, (mateSpeed - 2.65) / (MATE_RUN_MS - 2.8)));
  s._runBlend = (s._runBlend ?? 0) + (targetMateRun - (s._runBlend ?? 0)) * (1 - Math.exp(-dt * 9));
  s.walk += (Number(stepped > 0) - s.walk) * (1 - Math.exp(-dt * 8));
  if (stepped > 0) {
    const effStride = ASHORE_WALK_STRIDE_M + (ASHORE_RUN_STRIDE_M - ASHORE_WALK_STRIDE_M) * s._runBlend;
    s._stridePhase = ((s._stridePhase ?? 0) + (stepped / effStride) * Math.PI * 2) % (Math.PI * 2);
    const norm = s._stridePhase / (Math.PI * 2);
    s.walkTime = norm * (s.walkClipDuration > 0 ? s.walkClipDuration : ASHORE_WALK_CLIP_S);
    s._runTime = norm * ASHORE_RUN_CLIP_S;
  }
  const mateTurnRate = dt > 1e-5 ? Math.atan2(Math.sin(s.yaw - prevMateYaw), Math.cos(s.yaw - prevMateYaw)) / dt : 0;
  const targetMateBank = Math.max(-0.22, Math.min(0.22, mateTurnRate * Math.min(mateSpeed, MATE_RUN_MS) * 0.025));
  s._bankRoll = (s._bankRoll ?? 0) + (targetMateBank - (s._bankRoll ?? 0)) * (1 - Math.exp(-dt * 9));
  const mateBaseG = ground(s.x, s.z);
  const safeMateG = (px, pz) => {
    const h = ground(px, pz);
    return (Number.isFinite(h) && Number.isFinite(mateBaseG) && Math.abs(h - mateBaseG) <= 0.55) ? h : (Number.isFinite(mateBaseG) ? mateBaseG : 0);
  };
  const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw), lx = Math.cos(s.yaw), lz = -Math.sin(s.yaw);
  const hFwd = safeMateG(s.x + fx * 0.45, s.z + fz * 0.45), hBack = safeMateG(s.x - fx * 0.45, s.z - fz * 0.45);
  const hPX = safeMateG(s.x + lx * 0.45, s.z + lz * 0.45), hMX = safeMateG(s.x - lx * 0.45, s.z - lz * 0.45);
  const mateSlopePitch = Math.max(-0.45, Math.min(0.45, Math.atan2(hFwd - hBack, 0.9)));
  const mateSlopeRoll = Math.max(-0.38, Math.min(0.38, Math.atan2(hPX - hMX, 0.9)));
  const targetMateLean = Math.max(-0.14, Math.min(0.26, s._runBlend * 0.16 + mateSlopePitch * 0.30));
  s._leanForward = (s._leanForward ?? 0) + (targetMateLean - (s._leanForward ?? 0)) * (1 - Math.exp(-dt * 9));
  const capBearing = Math.atan2(dx, dz);
  const mateGazeYaw = Math.max(-0.75, Math.min(0.75, Math.atan2(Math.sin(capBearing - s.yaw), Math.cos(capBearing - s.yaw)) * 0.7));
  s.landMotion = {
    active: true,
    gaitSpeed: mateSpeed,
    runBlend: s._runBlend,
    walkWeight: s.walk,
    walkTime: s.walkTime,
    runTime: s._runTime ?? 0,
    leanForward: s._leanForward,
    bankRoll: s._bankRoll,
    airborne: 0,
    airVelNorm: 0,
    takeoffPulse: 0,
    landSquash: 0,
    jumpFoot: 1,
    slopePitch: mateSlopePitch,
    slopeRoll: mateSlopeRoll,
    stopWeight: 0,
    stridePhase: s._stridePhase ?? 0,
    gazeYaw: mateGazeYaw,
    gazePitch: 0,
  };
  const y = ground(s.x, s.z) + 0.028;
  s.y = Number.isFinite(s.y) && s.placed && !moved ? s.y + (y - s.y) * Math.min(1, dt * 12) : y;
  s.position.set([s.x, s.y, s.z]);
  const half = s.yaw * 0.5;
  s.rotation.set([0, Math.sin(half), 0, Math.cos(half)]);
  gltfTRS(s.transform, [s.x - garrison.origin[0], s.y - garrison.origin[1], s.z - garrison.origin[2]], s.rotation, s.scale);
  s.visible = true;
  s._poseReady = stepped === 0 && s.walk < 1e-3 && (s._runBlend ?? 0) < 1e-3;
  return moved;
}

// What the mate is at, for whoever asks after them.
export const mateDoing = (mate) => (mate?.figure?.going ? 'following the captain' : 'with the captain, as first mate');

const MATE_SKILL_LEVELS = Object.freeze({ untaught: 0, able: 1, skilled: 2, master: 3 });

function mateExtractSkills(mate) {
  const levels = Object.create(null);
  if (!mate) return levels;
  if (Array.isArray(mate.skills)) {
    for (const s of mate.skills) {
      const key = String(s?.skill ?? '').trim().toLowerCase();
      const lvl = MATE_SKILL_LEVELS[String(s?.ability ?? '').trim().toLowerCase()] ?? 0;
      if (key && lvl > (levels[key] ?? 0)) levels[key] = lvl;
    }
  }
  const learning = String(mate.about?.learning ?? '');
  if (learning) {
    for (const part of learning.split(',')) {
      const m = part.trim().match(/^(able|skilled|master)\s+([a-z]+)$/i);
      if (!m) continue;
      const lvl = MATE_SKILL_LEVELS[m[1].toLowerCase()] ?? 0;
      const key = m[2].toLowerCase();
      if (lvl > (levels[key] ?? 0)) levels[key] = lvl;
    }
  }
  return levels;
}

/**
 * Mechanical sea & port bonuses derived from the recruited First Mate's real Castle & Commons
 * skills (`letters`, `reckoning`, `craft`, `arms`, `courtesy`, `scripture`, `husbandry`, `law`)
 * and prior calling (`role`). Returns neutral multipliers when no mate is aboard.
 */
export function firstMateBonuses(mate) {
  if (!mate || !mate.name) {
    return {
      active: false,
      drFactor: 1,
      tradeBonus: 0,
      seamanshipBonus: 0,
      combatBonus: 0,
      medicineFactor: 1,
      tags: [],
    };
  }
  const sk = mateExtractSkills(mate);
  const role = String(mate.role ?? '').trim().toLowerCase();

  const navPts = (sk.letters ?? 0) + (sk.reckoning ?? 0) + (/pilot|navigator|clerk|scribe/.test(role) ? 2 : /boatman|fisher/.test(role) ? 1 : 0);
  const tradePts = (sk.reckoning ?? 0) + (sk.courtesy ?? 0) + (sk.law ?? 0) * 0.5 + (/merchant|chandler|cooper|spicer|draper/.test(role) ? 2 : 0);
  const seamPts = (sk.craft ?? 0) + (/boatman|fisher|roper|carpenter|sailor/.test(role) ? 2 : /carter|cooper/.test(role) ? 1 : 0);
  const armsPts = (sk.arms ?? 0) + (sk.riding ?? 0) * 0.5 + (/soldier|watch|guard|smith|bowyer|fletcher/.test(role) ? 2 : 0);
  const medPts = (sk.scripture ?? 0) + (sk.husbandry ?? 0) * 0.75 + (/apothecary|herbalist|physician|salter|barber|monk|priest/.test(role) ? 2 : 0);

  // Even an unlettered local mate contributes a small baseline watchkeeping hand; skilled mates shine.
  const drFactor = Math.max(0.72, +(1 - Math.min(0.28, 0.04 + navPts * 0.045)).toFixed(3));
  const tradeBonus = +Math.min(0.06, tradePts * 0.012).toFixed(3);
  const seamanshipBonus = +Math.min(0.15, 0.03 + seamPts * 0.028).toFixed(3);
  const combatBonus = +Math.min(0.15, armsPts * 0.032).toFixed(3);
  const medicineFactor = Math.max(0.68, +(1 - Math.min(0.32, medPts * 0.065)).toFixed(3));

  const tags = [];
  if (drFactor < 0.96) tags.push(`Reckoning −${Math.round((1 - drFactor) * 100)}% drift`);
  if (tradeBonus >= 0.01) tags.push(`Trade +${Math.round(tradeBonus * 100)}%`);
  if (seamanshipBonus >= 0.05) tags.push(`Seamanship +${Math.round(seamanshipBonus * 100)}%`);
  if (combatBonus >= 0.03) tags.push(`Arms +${Math.round(combatBonus * 100)}%`);
  if (medicineFactor < 0.95) tags.push(`Scurvy −${Math.round((1 - medicineFactor) * 100)}%`);
  if (!tags.length) tags.push('Watchkeeping +3%');

  return { active: true, drFactor, tradeBonus, seamanshipBonus, combatBonus, medicineFactor, tags };
}

export function formatFirstMateBonuses(mate) {
  return firstMateBonuses(mate).tags;
}
