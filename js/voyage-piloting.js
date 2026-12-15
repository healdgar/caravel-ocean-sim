// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Harbour-to-offing sea-room pilotage, shoal/coastal offing recovery, and smart landfall approach.
// Pure, deterministic, zero DOM/GPU dependencies — works for every port & coast in the world.
import { greatCircleKm, initialBearing } from './voyage/ocean-climate.js';
import { destinationPoint } from './voyage/landfall-approach.js';
import { compassPointName, compassPointWords } from './voyage/compass.js';

const VP_RAD = Math.PI / 180;
const vpWrap360 = (d) => ((d % 360) + 360) % 360;
const vpAngleDiff = (a, b) => (((a - b + 540) % 360) - 180);
const vpCleanPort = (name) => String(name || 'Harbour').split(' · ')[0].trim() || 'Harbour';

function vpCoastRayBlocked(lat, lon, brgDeg, maxKm, coastIndex, stepKm = 1.5, startKm = 1.8, allowExitFromLand = false) {
  if (!coastIndex || typeof coastIndex.isLand !== 'function' || !(maxKm > startKm)) return false;
  let exitedLand = !allowExitFromLand || !coastIndex.isLand(lat, lon);
  for (let d = startKm; d <= maxKm; d += stepKm) {
    const p = destinationPoint(lat, lon, brgDeg, d);
    const onLand = coastIndex.isLand(p.lat, p.lon);
    if (!exitedLand) {
      if (!onLand) exitedLand = true;
      continue;
    }
    if (onLand) return true;
  }
  return !exitedLand;
}

function vpTerrainRayClearM(boat, terrain, brgDeg, maxM = 9000, minDepthM = 4.2, stepM = 180) {
  if (!boat || !terrain || typeof terrain.height !== 'function') return maxM;
  const rad = brgDeg * VP_RAD;
  const sx = Math.sin(rad);
  const sz = -Math.cos(rad);
  let lastClear = 0;
  for (let d = stepM; d <= maxM; d += stepM) {
    const wx = boat.x + sx * d;
    const wz = boat.z + sz * d;
    if (typeof terrain.coverageAt === 'function' && terrain.coverageAt(wx, wz) === 'outside') {
      return maxM;
    }
    const h = terrain.height(wx, wz);
    if (Number.isFinite(h) && h > -minDepthM) return lastClear;
    lastClear = d;
  }
  return maxM;
}

/**
 * Plans a safe departure course from `fromPos` to `destination`.
 * When the direct rhumb line from a harbour, estuary, or coastal anchorage crosses land or
 * shoal water (e.g. Lisbon's Tagus south bank, Seville's river mouth, Funchal's headland),
 * inserts a clean seaward offing waypoint so `Plot` -> `Passage` sails cleanly out to open
 * water and then turns automatically onto the ocean leg.
 */
export function planPortDepartureRoute({
  fromPos,
  destination,
  originPort = null,
  coastIndex = null,
  terrain = null,
  boat = null,
} = {}) {
  if (!fromPos || !destination || !Number.isFinite(fromPos.lat) || !Number.isFinite(fromPos.lon) || !Number.isFinite(destination.lat) || !Number.isFinite(destination.lon)) {
    return null;
  }
  const destWp = {
    lat: destination.lat,
    lon: destination.lon,
    name: destination.name || 'Destination',
    kind: destination.kind || 'charter',
  };
  const directBrg = initialBearing(fromPos.lat, fromPos.lon, destination.lat, destination.lon);
  const directKm = greatCircleKm(fromPos.lat, fromPos.lon, destination.lat, destination.lon);
  if (directKm < 12) {
    return { needsOffing: false, waypoints: [destWp], courseTrue: directBrg, offingWaypoint: null, summary: null };
  }

  const checkCoastKm = Math.min(48, Math.max(4, directKm - 6));
  const check3DM = Math.min(10500, directKm * 1000 * 0.6);
  const directCoastBlocked = vpCoastRayBlocked(fromPos.lat, fromPos.lon, directBrg, checkCoastKm, coastIndex, 1.4, 1.6);
  const direct3DClear = vpTerrainRayClearM(boat, terrain, directBrg, check3DM, 4.4, 200);
  const direct3DBlocked = Boolean(terrain && boat && direct3DClear < check3DM - 1);

  const nearOriginPort = Boolean(
    originPort
    && Number.isFinite(originPort.latitude)
    && Number.isFinite(originPort.longitude)
    && greatCircleKm(fromPos.lat, fromPos.lon, originPort.latitude, originPort.longitude) <= 24,
  );
  const isEnclosedPort = nearOriginPort && (
    originPort.coastalArchetype === 'estuary-bay'
    || originPort.coastalArchetype === 'river-mouth'
    || originPort.coastalArchetype === 'sheltered-bay'
    || originPort.coastalArchetype === 'harbor-channel'
    || Boolean(originPort.pilotDrop)
  );
  const anchorSeaward = Number.isFinite(originPort?.seawardBearing)
    ? vpWrap360(originPort.seawardBearing)
    : Number.isFinite(originPort?.shoreBearing)
      ? vpWrap360(originPort.shoreBearing + 180)
      : directBrg;
  // An enclosed estuary/river port heading sharply away from its seaward channel needs an offing check even before coastIndex finishes loading.
  const enclosedAngled = isEnclosedPort && Math.abs(vpAngleDiff(directBrg, anchorSeaward)) > 16;

  if (!directCoastBlocked && !direct3DBlocked && !enclosedAngled) {
    return { needsOffing: false, waypoints: [destWp], courseTrue: directBrg, offingWaypoint: null, summary: null };
  }

  const candidates = [];
  if (nearOriginPort && originPort?.pilotDrop && Number.isFinite(originPort.pilotDrop.latitude) && Number.isFinite(originPort.pilotDrop.longitude)) {
    const pLat = originPort.pilotDrop.latitude;
    const pLon = originPort.pilotDrop.longitude;
    const d1 = greatCircleKm(fromPos.lat, fromPos.lon, pLat, pLon);
    if (d1 >= 6 && d1 <= 140) {
      candidates.push({ lat: pLat, lon: pLon, brg: initialBearing(fromPos.lat, fromPos.lon, pLat, pLon), dKm: d1, isPilotDrop: true });
    }
  }

  const offsets = [0, 15, -15, 30, -30, 45, -45, 65, -65, 90, -90, 120, -120, 150, -150, 180];
  const startInCoarseLand = Boolean(coastIndex?.isLand?.(fromPos.lat, fromPos.lon));
  const distsKm = (isEnclosedPort || startInCoarseLand) ? [18, 28, 38, 52] : [12, 20, 30, 42];
  for (const off of offsets) {
    const brg = vpWrap360(anchorSeaward + off);
    for (const dKm of distsKm) {
      if (dKm >= directKm * 0.75) continue;
      const p = destinationPoint(fromPos.lat, fromPos.lon, brg, dKm);
      candidates.push({ lat: p.lat, lon: p.lon, brg, dKm, isPilotDrop: false });
    }
  }

  let best = null;
  let bestScore = Infinity;
  for (const cand of candidates) {
    if (coastIndex?.isLand?.(cand.lat, cand.lon)) continue;
    const leg1Max3D = Math.min(cand.dKm * 1000, 11000);
    const leg1Clear3D = vpTerrainRayClearM(boat, terrain, cand.brg, leg1Max3D, 4.2, 200);
    const leg1Blocked3D = Boolean(terrain && boat && leg1Clear3D < leg1Max3D - 1);
    // Inside carved 3D estuaries/rivers (e.g. Tagus, Guadalquivir), coarse 1:110m land.json covers the river channel:
    // allow exiting coarse land along a 3D-clear channel, while forbidding re-entering land once at sea.
    const leg1BlockedCoast = vpCoastRayBlocked(fromPos.lat, fromPos.lon, cand.brg, cand.dKm, coastIndex, 1.5, 1.8, startInCoarseLand);
    if (leg1Blocked3D || leg1BlockedCoast) continue;

    const leg2Brg = initialBearing(cand.lat, cand.lon, destination.lat, destination.lon);
    const leg2Km = greatCircleKm(cand.lat, cand.lon, destination.lat, destination.lon);
    const leg2CheckKm = Math.min(75, Math.max(4, leg2Km - 8));
    const leg2BlockedCoast = vpCoastRayBlocked(cand.lat, cand.lon, leg2Brg, leg2CheckKm, coastIndex, 2.0, 2.0);

    const nearShore = coastIndex?.nearestCoast?.(cand.lat, cand.lon, 8) ?? null;
    const coastMarginPenalty = nearShore ? Math.max(0, (8 - nearShore.distanceKm) * 8) : 0;
    const leg2Penalty = leg2BlockedCoast ? 180 : 0;
    const detourKm = (cand.dKm + leg2Km) - directKm;
    // Slightly favor seaward channel headings aligned with the port's known exit when detours are close.
    const channelBias = nearOriginPort ? Math.abs(vpAngleDiff(cand.brg, anchorSeaward)) * 0.14 : 0;
    const score = detourKm + coastMarginPenalty + leg2Penalty + channelBias - (cand.isPilotDrop ? 6 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = { ...cand, leg2Brg, leg2Km, leg2BlockedCoast };
    }
  }

  if (!best) {
    return { needsOffing: false, waypoints: [destWp], courseTrue: directBrg, offingWaypoint: null, summary: null };
  }

  const offingName = nearOriginPort && originPort?.name
    ? `Off ${vpCleanPort(originPort.name)} Bar`
    : 'Seaward Offing';
  const offingWaypoint = {
    lat: +best.lat.toFixed(4),
    lon: +best.lon.toFixed(4),
    name: offingName,
    kind: 'offing',
  };
  return {
    needsOffing: true,
    offingWaypoint,
    waypoints: [offingWaypoint, destWp],
    courseTrue: best.brg,
    leg2CourseTrue: best.leg2Brg,
    summary: `Clear ${offingName} (${compassPointName(best.brg)} ${Math.round(best.brg)}°), then ${compassPointName(best.leg2Brg)} for ${destWp.name}`,
  };
}

/**
 * Scans 16+ bearings around the ship using live 3D terrain depths and/or coastline index
 * to recommend an immediate safe open-water offing course when shoal water or coast halts warp.
 */
export function suggestSeaRoomHeading({
  boat = null,
  terrain = null,
  coastIndex = null,
  fromPos = null,
  headingDeg = 0,
  destination = null,
  variation = 0,
} = {}) {
  const destBrg = fromPos && destination && Number.isFinite(fromPos.lat) && Number.isFinite(destination.lat)
    ? initialBearing(fromPos.lat, fromPos.lon, destination.lat, destination.lon)
    : null;
  const candidateBearings = [];
  for (let k = 0; k < 16; k++) candidateBearings.push(k * 22.5);
  if (Number.isFinite(destBrg)) candidateBearings.push(vpWrap360(destBrg));

  let best = null;
  let bestScore = -Infinity;
  const max3DM = 3200;
  const maxCoastKm = 22;

  const startInCoarseLand = Boolean(coastIndex && fromPos && Number.isFinite(fromPos.lat) && coastIndex.isLand?.(fromPos.lat, fromPos.lon));
  for (const brg of candidateBearings) {
    const clear3DM = vpTerrainRayClearM(boat, terrain, brg, max3DM, 5.2, 120);
    let clearCoastKm = maxCoastKm;
    if (coastIndex && typeof coastIndex.isLand === 'function' && fromPos && Number.isFinite(fromPos.lat) && Number.isFinite(fromPos.lon)) {
      if (startInCoarseLand) {
        // Inside an estuary covered by coarse land.json: reward bearings that reach open sea soonest.
        let exitKm = 48;
        for (let d = 2; d <= 48; d += 2) {
          const p = destinationPoint(fromPos.lat, fromPos.lon, brg, d);
          if (!coastIndex.isLand(p.lat, p.lon)) { exitKm = d; break; }
        }
        clearCoastKm = Math.max(0, maxCoastKm * (1 - exitKm / 52));
      } else {
        clearCoastKm = 0;
        for (let d = 1.5; d <= maxCoastKm; d += 1.5) {
          const p = destinationPoint(fromPos.lat, fromPos.lon, brg, d);
          if (coastIndex.isLand(p.lat, p.lon)) break;
          clearCoastKm = d;
        }
      }
    }
    // Check flank breathing room (±22°) so we steer into open water rather than skimming a narrow spit.
    const left3D = vpTerrainRayClearM(boat, terrain, vpWrap360(brg - 22), 1400, 4.5, 180);
    const right3D = vpTerrainRayClearM(boat, terrain, vpWrap360(brg + 22), 1400, 4.5, 180);
    const flankMin = Math.min(left3D, right3D);

    const destAlign = Number.isFinite(destBrg) ? Math.cos(vpAngleDiff(brg, destBrg) * VP_RAD) * 18 : 0;
    const currentPenalty = Math.abs(vpAngleDiff(brg, headingDeg)) < 18 && clear3DM < 1400 ? -60 : 0;
    const score = (clear3DM / max3DM) * 110 + (flankMin / 1400) * 32 + (clearCoastKm / maxCoastKm) * 65 + destAlign + currentPenalty;
    if (score > bestScore) {
      bestScore = score;
      best = { courseTrue: vpWrap360(brg), clear3DM, clearCoastKm };
    }
  }

  const courseTrue = best?.courseTrue ?? vpWrap360(headingDeg + 90);
  const compassCourse = vpWrap360(courseTrue - (Number(variation) || 0));
  return {
    courseTrue,
    compassCourse,
    compassName: compassPointName(compassCourse),
    compassWords: compassPointWords(compassCourse),
    clear3DM: best?.clear3DM ?? 0,
    clearCoastKm: best?.clearCoastKm ?? 0,
  };
}

/**
 * Computes a smart harbour-approach heading when the captain orders "Stand in toward the land"
 * at landfall. If a plotted destination lies nearby on the sighted island/coast, shapes around
 * intervening headlands toward the harbour instead of running straight into the nearest cliff.
 */
export function suggestLandfallApproachCourse({
  fromPos,
  sightingBearing = 0,
  destination = null,
  coastIndex = null,
} = {}) {
  if (!fromPos || !Number.isFinite(fromPos.lat) || !Number.isFinite(fromPos.lon)) {
    return { courseTrue: vpWrap360(sightingBearing), label: 'the sighted land', guidedToPort: false };
  }
  if (!destination || !Number.isFinite(destination.lat) || !Number.isFinite(destination.lon)) {
    return { courseTrue: vpWrap360(sightingBearing), label: 'the sighted land', guidedToPort: false };
  }
  const destKm = greatCircleKm(fromPos.lat, fromPos.lon, destination.lat, destination.lon);
  if (destKm > 140) {
    return { courseTrue: vpWrap360(sightingBearing), label: 'the sighted land', guidedToPort: false };
  }
  const destBrg = initialBearing(fromPos.lat, fromPos.lon, destination.lat, destination.lon);
  const portLabel = destination.name || 'the harbour';
  const checkKm = Math.max(0, destKm - 4);
  if (!vpCoastRayBlocked(fromPos.lat, fromPos.lon, destBrg, checkKm, coastIndex, 1.5, 1.5)) {
    return { courseTrue: destBrg, label: portLabel, guidedToPort: true };
  }
  // Intervening island/cape: pick the smallest clean deflection around the nearer point toward the harbour.
  for (const off of [20, -20, 35, -35, 50, -50, 68, -68]) {
    const candBrg = vpWrap360(destBrg + off);
    if (!vpCoastRayBlocked(fromPos.lat, fromPos.lon, candBrg, Math.min(20, Math.max(6, destKm * 0.7)), coastIndex, 1.5, 1.5)) {
      return { courseTrue: candBrg, label: `the approaches to ${portLabel}`, guidedToPort: true };
    }
  }
  return { courseTrue: destBrg, label: portLabel, guidedToPort: true };
}
