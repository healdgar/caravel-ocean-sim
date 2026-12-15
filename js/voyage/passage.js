// Copyright (c) 2026 Six Cailloux, LLC. MIT.
// The Chart Course passage: a "covert" time warp.
//
// Waves, hull, sails, crew and the helmsman always run in real time (1×), so the ship still
// feels sailed. Only the *voyage clock* is warped: the sun and stars race, the weather evolves at
// the same accelerated pace, and the ship's geographic position advances by
//     Δposition = warp × (live hull velocity over the ground + ocean current) × Δt_real.
//
// Navigation is 1550 dead reckoning. The pilot plots a DR position from the COMPASS heading
// (corrected only by the variation he knew at departure) and an eyeball/sandglass estimate of
// speed. Leeway, current and changing variation are invisible to him, so DR and truth diverge.
// A noon sun sight resets latitude (± astrolabe error); longitude stays uncertain until landfall.

import {
  DAY_MS,
  METRES_PER_NM,
  sampleOceanWeather,
  oceanCurrentAt,
  magneticVariation1550,
  localSolarHours,
  solarDeclination,
  offsetLatLon,
  greatCircleKm,
  mulberry32,
  hash32,
  formatJulianDate,
  windDescription,
} from './ocean-climate.js';
import { compassPointName, compassPointWords, formatLatitude } from './compass.js';
import { boatForwardSpeed } from '../boat.js';
import { createChartSketches, normalizeChartSketches } from './chart-sketch.js';

const PASSAGE_RAD = Math.PI / 180;
const passageClamp = (v, a, b) => Math.max(a, Math.min(b, v));
const passageWrap360 = (d) => ((d % 360) + 360) % 360;
const passageWrapLon = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

/** Spanish legua used by Casa de Contratación pilots: 17½ leagues to a degree of latitude. */
export const NM_PER_LEAGUE = 60 / 17.5;

export const WARP_TIERS = Object.freeze([
  Object.freeze({ id: 'deck', label: 'On deck', rate: 1 }),
  Object.freeze({ id: 'watch', label: 'Watch', rate: 60 }),
  Object.freeze({ id: 'passage', label: 'Passage', rate: 600 }),
  Object.freeze({ id: 'crossing', label: 'Crossing', rate: 3600 }),
]);
export const warpTier = (id) => WARP_TIERS.find((t) => t.id === id) ?? WARP_TIERS[0];

/** Default departure: Lisboa · Ribeira das Naus (Tagus Estuary), spring 1550 (proleptic Gregorian UTC). */
export const DEFAULT_DEPARTURE = Object.freeze({
  name: 'Lisboa · Ribeira das Naus',
  lat: 38.707,
  lon: -9.136,
  dateMs: Date.UTC(1550, 2, 24, 8, 0, 0), // = 14 March 1550 Julian
});

/** The last year a voyage may be dated. The sky panel may show any night; the log, the markets and the colonies know only this age. */
export const VOYAGE_LAST_YEAR = 1800;
export const voyageDateInEra = (dateMs) => Number.isFinite(dateMs) && new Date(dateMs).getUTCFullYear() <= VOYAGE_LAST_YEAR;
/**
 * A voyage dated after its era sails again from the default departure, keeping its days at sea.
 * Call it where a date enters a voyage (a restored save, a shared link, a new start), never per frame.
 */
export function normaliseVoyageEra(voyage) {
  if (!voyage || !Number.isFinite(voyage.dateMs) || voyageDateInEra(voyage.dateMs)) return voyage;
  const elapsedDays = Math.max(0, (voyage.dayAtSea ?? 1) - 1);
  voyage.dateMs = DEFAULT_DEPARTURE.dateMs + elapsedDays * 86400000;
  return voyage;
}

/**
 * Create a new voyage (plain serializable data).
 */
export function createVoyage({
  lat = DEFAULT_DEPARTURE.lat,
  lon = DEFAULT_DEPARTURE.lon,
  dateMs = DEFAULT_DEPARTURE.dateMs,
  departureName = DEFAULT_DEPARTURE.name,
  modelId = 'nina',
  shipName = 'Niña',
  crew = 24,
  foodDays = 60,
  waterDays = 45,
  difficulty = 'pilot',
  seed = 1550,
  compassCourse = 247,
  destination = null,
} = {}) {
  const rand = mulberry32(hash32(seed, lat, lon));
  const variation = magneticVariation1550(lat, lon);
  return {
    version: 1,
    seed,
    difficulty,
    modelId,
    shipName,
    crew,
    departure: { name: departureName, lat, lon, dateMs },
    destination,
    waypoints: [],
    followingWaypoints: false,
    sketches: createChartSketches(),
    startMs: dateMs,
    dateMs,
    tier: 'deck',
    rate: 1,
    warpCap: 3600,
    true: { lat, lon },
    dr: { lat, lon },
    trueTrack: [[lat, lon, dateMs]],
    drTrack: [[lat, lon, dateMs]],
    trackSampleMs: dateMs,
    fixes: [],
    marks: [],
    log: [],
    latUncNm: 0,
    lonUncNm: 0,
    distanceLoggedNm: 0,
    distanceTrueNm: 0,
    compassCourse: passageWrap360(compassCourse),
    canvas: 'full',
    pilot: {
      // The variation the pilot believes applies (what he knew at the port of departure).
      variationEstimate: Math.round(variation),
      // Persistent eyeball bias in judging the ship's speed, plus per-watch scatter.
      logBias: 0.9 + rand() * 0.2,
      watchScatter: 1,
      watchIndex: -1,
      sightErrorSeed: Math.floor(rand() * 1e9),
    },
    provisions: { food: foodDays, water: waterDays },
    crewHealth: 1,
    morale: 0.85,
    lastSolarHours: localSolarHours(dateMs, lon),
    lastNoonDay: -1,
    dayAtSea: 0,
    noonLogNm: 0,
    weather: null,
    weatherSampleMs: -Infinity,
    current: { east: 0, north: 0, speed: 0, setBearing: 0, name: null },
    variation,
    interrupt: null,
    lastBeaufort: null,
    arrived: false,
  };
}

export function setWarpTier(voyage, id) {
  voyage.tier = warpTier(id).id;
  return voyage;
}

/**
 * Two calls wait on the captain's word and are not talked over: the ship going down, and a prize
 * taken. A sighting, a gale or a landfall raised over either would replace the only way forward
 * (the boats) or forfeit the prize. Only the wreck outranks the prize.
 */
export const interruptHoldsTheDeck = (interrupt) => interrupt?.type === 'shipwreck' || interrupt?.type === 'prize-disposition';

/** Drop the warp and raise a decision for the player (lookout call, storm, land ho…). */
export function raiseInterrupt(voyage, interrupt, dropTo = 'watch') {
  const open = voyage.interrupt;
  if (interruptHoldsTheDeck(open) && !(interrupt.type === 'shipwreck' && open.type !== 'shipwreck')) {
    if (interrupt.log) addLog(voyage, interrupt.log);
    return open;
  }
  voyage.interrupt = { ...interrupt, dateMs: voyage.dateMs };
  const target = warpTier(dropTo);
  if (warpTier(voyage.tier).rate > target.rate) voyage.tier = target.id;
  voyage.rate = Math.min(voyage.rate, target.rate);
  if (interrupt.log) addLog(voyage, interrupt.log);
  return voyage.interrupt;
}
export function clearInterrupt(voyage) {
  voyage.interrupt = null;
}

export function addLog(voyage, text, kind = 'entry') {
  voyage.log.push({ dateMs: voyage.dateMs, day: voyage.dayAtSea, text, kind });
  if (voyage.log.length > 400) voyage.log.splice(0, voyage.log.length - 400);
}
export function addMark(voyage, mark) {
  voyage.marks.push({ dateMs: voyage.dateMs, ...mark });
}

/** Sanitize a waypoint array loaded from UI or saved state. */
export function normalizeWaypoints(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (let i = 0; i < list.length && out.length < 32; i++) {
    const w = list[i];
    if (!w || !Number.isFinite(w.lat) || !Number.isFinite(w.lon)) continue;
    out.push({
      id: typeof w.id === 'string' && w.id ? w.id : `wp-${i + 1}`,
      lat: passageClamp(w.lat, -85, 85),
      lon: passageWrapLon(w.lon),
      name: typeof w.name === 'string' && w.name.trim() ? w.name.trim() : null,
      kind: typeof w.kind === 'string' ? w.kind : null,
    });
  }
  return out;
}

export function addWaypoint(voyage, wp) {
  if (!voyage || !wp || !Number.isFinite(wp.lat) || !Number.isFinite(wp.lon)) return null;
  if (!Array.isArray(voyage.waypoints)) voyage.waypoints = [];
  if (voyage.waypoints.length >= 32) return null;
  const seq = (voyage._wpSeq = (voyage._wpSeq ?? voyage.waypoints.length) + 1);
  const entry = {
    id: typeof wp.id === 'string' && wp.id ? wp.id : `wp-${seq}`,
    lat: passageClamp(wp.lat, -85, 85),
    lon: passageWrapLon(wp.lon),
    name: typeof wp.name === 'string' && wp.name.trim() ? wp.name.trim() : null,
    kind: typeof wp.kind === 'string' ? wp.kind : null,
  };
  voyage.waypoints.push(entry);
  return entry;
}

export function moveWaypoint(voyage, index, { lat, lon } = {}) {
  if (!voyage || !Array.isArray(voyage.waypoints)) return null;
  const wp = voyage.waypoints[index];
  if (!wp || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  wp.lat = passageClamp(lat, -85, 85);
  wp.lon = passageWrapLon(lon);
  return wp;
}

export function removeWaypoint(voyage, index) {
  if (!voyage || !Array.isArray(voyage.waypoints)) return null;
  if (index < 0 || index >= voyage.waypoints.length) return null;
  const [removed] = voyage.waypoints.splice(index, 1);
  if (voyage.waypoints.length === 0) voyage.followingWaypoints = false;
  return removed;
}

export function clearWaypoints(voyage) {
  if (!voyage) return;
  voyage.waypoints = [];
  voyage.followingWaypoints = false;
}

export function setWaypoints(voyage, list) {
  if (!voyage) return [];
  voyage.waypoints = normalizeWaypoints(list);
  if (voyage.waypoints.length === 0) voyage.followingWaypoints = false;
  return voyage.waypoints;
}

export function advanceWaypoint(voyage) {
  if (!voyage || !Array.isArray(voyage.waypoints) || voyage.waypoints.length === 0) {
    if (voyage) voyage.followingWaypoints = false;
    return { reached: null, next: null };
  }
  const reached = voyage.waypoints.shift();
  const next = voyage.waypoints[0] ?? null;
  if (!next) voyage.followingWaypoints = false;
  return { reached, next };
}

/** Ground-referenced hull velocity (east, north m/s) from the live vessel. */
export function hullVelocity(boat) {
  const h = (boat.heading ?? 0) * PASSAGE_RAD;
  const s = boatForwardSpeed(boat);
  const surge = Number.isFinite(s) ? s : 0;
  const rawSway = Number.isFinite(boat.leewayVelocity) ? boat.leewayVelocity : 0;
  const maxSway = Math.max(0, surge) * 0.08;
  const sway = surge > 0.05 ? Math.max(-maxSway, Math.min(maxSway, rawSway)) : rawSway;
  return { east: Math.sin(h) * surge + Math.cos(h) * sway, north: Math.cos(h) * surge - Math.sin(h) * sway, surge };
}

/**
 * Advance the voyage by one real-time frame.
 * @returns {Array} events: {type:'noon'|'day'|'weather'|'provisions'|'storm', ...}
 */
export function stepVoyage(voyage, realDt, { boat, weatherIntervalMs = 15 * 60000, ignoreCurrent = false, mateBonuses = null, unpaidWageDays = 0 } = {}) {
  const events = [];
  voyage.lastStep = { eastM: 0, northM: 0, gameDt: 0 };
  if (!boat || !(realDt > 0)) return events;
  realDt = Math.min(realDt, 0.25);
  // Ease the effective rate toward min(tier, governor) so the sky never jerks.
  const target = Math.min(warpTier(voyage.tier).rate, voyage.warpCap ?? 3600);
  const k = 1 - Math.exp(-realDt * (target < voyage.rate ? 4 : 2.2));
  voyage.rate = voyage.rate + (target - voyage.rate) * k;
  if (Math.abs(voyage.rate - target) < 0.5) voyage.rate = target;
  const gameDt = realDt * voyage.rate;
  const prevMs = voyage.dateMs;
  voyage.dateMs += gameDt * 1000;

  // --- True track: real hull motion over the water + ocean current, warped.
  // If warping under bare furled poles (zero sail area and no rowing effort), damp stale 1× coasting momentum
  // proportionally to warped time so a struck-sail hull never ghost-sails across the ocean at 6 kn.
  if (voyage.rate > 1.5 && boat && voyage.canvas === 'furl' && boat.propulsion === 'sail' && (boat.rowingEffort ?? 0) <= 0.01) {
    const sailArea = boat.sailState?.area ?? 0;
    const targetSum = (boat.sailFore ?? 0) + (boat.sailMain ?? 0) + (boat.sailMizzen ?? 0);
    if (sailArea < 0.05 && targetSum <= 0.02) {
      const coastDecay = Math.exp(-Math.min(gameDt, 600) * 0.018);
      if (Number.isFinite(boat.surgeVelocity)) boat.surgeVelocity *= coastDecay;
      if (Number.isFinite(boat.leewayVelocity)) boat.leewayVelocity *= coastDecay;
    }
  }
  const v = hullVelocity(boat);
  const cur = oceanCurrentAt(voyage.true.lat, voyage.true.lon);
  voyage.current = cur;
  // Near a streamed coast at 1× the local frame is authoritative and has no current field.
  const curScale = ignoreCurrent ? 0 : Math.min(1, Math.max(0, v.surge) / 2.2);
  const ce = cur.east * curScale, cn = cur.north * curScale;
  const eastM = (v.east + ce) * gameDt, northM = (v.north + cn) * gameDt;
  voyage.lastStep = { eastM, northM, gameDt };
  const np = offsetLatLon(voyage.true.lat, voyage.true.lon, eastM, northM);
  voyage.distanceTrueNm += Math.hypot(eastM, northM) / METRES_PER_NM;
  voyage.true.lat = np.lat;
  voyage.true.lon = np.lon;
  voyage.variation = magneticVariation1550(np.lat, np.lon);

  // --- Dead reckoning: compass heading + believed variation, eyeballed speed, no leeway/current.
  const drFactor = Math.max(0.65, Math.min(1, Number(mateBonuses?.drFactor) || 1));
  const watch = Math.floor((voyage.dateMs - voyage.startMs) / (4 * 3600000));
  if (watch !== voyage.pilot.watchIndex) {
    voyage.pilot.watchIndex = watch;
    const r = mulberry32(hash32(voyage.seed, watch, 17));
    voyage.pilot.watchScatter = 0.94 + r() * 0.12;
  }
  const compassHeading = passageWrap360((boat.heading ?? 0) - voyage.variation);
  const drBearing = passageWrap360(compassHeading + voyage.pilot.variationEstimate);
  const effBias = 1 + (voyage.pilot.logBias - 1) * drFactor;
  const effScatter = 1 + (voyage.pilot.watchScatter - 1) * drFactor;
  const estSpeed = Math.max(0, v.surge) * effBias * effScatter;
  const drDist = estSpeed * gameDt;
  const dp = offsetLatLon(voyage.dr.lat, voyage.dr.lon, Math.sin(drBearing * PASSAGE_RAD) * drDist, Math.cos(drBearing * PASSAGE_RAD) * drDist);
  voyage.dr.lat = dp.lat;
  voyage.dr.lon = dp.lon;
  const loggedNm = drDist / METRES_PER_NM;
  voyage.distanceLoggedNm += loggedNm;
  voyage.noonLogNm += loggedNm;
  // Uncertainty grows with distance run and with time (unknown set & drift), tempered by a lettered First Mate.
  const hours = gameDt / 3600;
  voyage.latUncNm += (loggedNm * 0.05 + hours * 0.12) * drFactor;
  voyage.lonUncNm += (loggedNm * 0.07 + hours * 0.18) * drFactor;

  // A date set backward (the sky panel can do it) leaves both sampling clocks in her future, where neither would
  // fire again until the calendar caught them up: bring them back, so the track and the weather keep running.
  if (voyage.trackSampleMs > voyage.dateMs) voyage.trackSampleMs = voyage.dateMs - 30 * 60000;
  if (voyage.weatherSampleMs > voyage.dateMs) voyage.weatherSampleMs = -Infinity;

  // --- Track sampling (every 30 voyage-minutes, and always on the first sample).
  if (voyage.dateMs - voyage.trackSampleMs >= 30 * 60000) {
    voyage.trackSampleMs = voyage.dateMs;
    voyage.trueTrack.push([voyage.true.lat, voyage.true.lon, voyage.dateMs]);
    voyage.drTrack.push([voyage.dr.lat, voyage.dr.lon, voyage.dateMs]);
    const cap = 6000;
    if (voyage.trueTrack.length > cap) { voyage.trueTrack = passageDecimate(voyage.trueTrack); voyage.drTrack = passageDecimate(voyage.drTrack); }
  }

  // --- Weather (sampled on voyage time so it evolves exactly as fast as the sun moves).
  if (voyage.dateMs - voyage.weatherSampleMs >= weatherIntervalMs || !voyage.weather) {
    voyage.weatherSampleMs = voyage.dateMs;
    const w = sampleOceanWeather(voyage.true.lat, voyage.true.lon, voyage.dateMs, { seed: voyage.seed });
    const prevB = voyage.lastBeaufort;
    voyage.weather = w;
    voyage.lastBeaufort = w.beaufort;
    if (prevB !== null && Math.abs(w.beaufort - prevB) >= 2) {
      events.push({ type: 'weather', from: prevB, to: w.beaufort, weather: w });
    }
    if (!voyage.passive && voyage.distanceTrueNm > 5 && w.nearestSystem && w.nearestSystem.intensity > 0.35 && w.nearestSystem.distanceKm < w.nearestSystem.radiusKm * 1.1 && !voyage.stormWarned) {
      voyage.stormWarned = true;
      events.push({ type: 'storm', system: w.nearestSystem, weather: w });
    } else if (!w.nearestSystem || w.nearestSystem.distanceKm > w.nearestSystem.radiusKm * 1.6) {
      voyage.stormWarned = false;
    }
  }

  // --- Provisions, health and morale (per voyage day).
  const days = gameDt / 86400;
  voyage.provisions.food = Math.max(0, voyage.provisions.food - days);
  voyage.provisions.water = Math.max(0, voyage.provisions.water - days);
  if (boat && Number.isFinite(boat.provisionDays)) {
    boat.provisionDays = Math.min(120, Math.max(0, Math.round(Math.min(voyage.provisions.food, voyage.provisions.water))));
  }
  // Scurvy comes of weeks without fresh food: it is counted from the last port that filled the stores.
  const medFactor = Math.max(0.6, Math.min(1, Number(mateBonuses?.medicineFactor) || 1));
  const elapsedDays = (voyage.dateMs - (voyage.freshStoresMs ?? voyage.startMs)) / DAY_MS;
  const scurvy = elapsedDays > 56 ? (elapsedDays - 56) * 0.004 * medFactor : 0;
  const thirst = voyage.provisions.water <= 0 ? 0.06 : 0;
  const hunger = voyage.provisions.food <= 0 ? 0.03 : 0;
  voyage.crewHealth = passageClamp(voyage.crewHealth - (scurvy + thirst + hunger) * days, 0, 1);
  const wageOverdue = Math.max(0, (Number(unpaidWageDays) || 0) - 30);
  const wageDrain = wageOverdue > 0 ? Math.min(0.024, (wageOverdue / 30) * 0.012) : 0;
  const moraleDrift = -0.004 - (voyage.provisions.water < 7 ? 0.02 : 0) - (voyage.provisions.food < 7 ? 0.012 : 0) - (voyage.crewHealth < 0.7 ? 0.015 : 0) - wageDrain;
  voyage.morale = passageClamp(voyage.morale + moraleDrift * days, 0, 1);
  const seamBonus = Math.max(0, Math.min(0.15, Number(mateBonuses?.seamanshipBonus) || 0));
  voyage.crewEfficiency = +(passageClamp(0.55 + 0.30 * voyage.crewHealth + 0.15 * voyage.morale + seamBonus * 0.5, 0.5, 1.12)).toFixed(3);
  // Real survival bite: prolonged dehydration/starvation costs hands; severe disaffection sparks a mutiny parley.
  if (!voyage.passive && voyage.crewHealth <= 0.25 && (voyage.provisions.water <= 0 || voyage.provisions.food <= 0 || scurvy > 0.04)) {
    voyage.sicknessLossAccum = (voyage.sicknessLossAccum ?? 0) + days;
    if (voyage.sicknessLossAccum >= 3.5) {
      voyage.sicknessLossAccum -= 3.5;
      const cause = voyage.provisions.water <= 0 ? 'thirst' : voyage.provisions.food <= 0 ? 'starvation' : 'scurvy';
      events.push({ type: 'crew-loss', cause, text: `A hand has died of ${cause} below decks. Make landfall and take on fresh stores!` });
    }
  } else {
    voyage.sicknessLossAccum = Math.max(0, (voyage.sicknessLossAccum ?? 0) - days * 0.5);
  }
  if (!voyage.passive && voyage.distanceTrueNm > 5 && voyage.morale <= 0.22 && (voyage.dateMs - (voyage.lastMutinyMs ?? -Infinity)) >= 14 * DAY_MS) {
    voyage.lastMutinyMs = voyage.dateMs;
    const grievance = wageOverdue > 0 ? 'long-unpaid wages' : voyage.provisions.water < 7 ? 'the dry water casks' : 'sickness and salt-rotted stores';
    events.push({ type: 'mutiny', grievance, text: `The hands gather abaft the mainmast, sullen over ${grievance}. They demand your answer, Captain.` });
  }
  for (const [key, label] of [['water', 'water'], ['food', 'biscuit and salt meat']]) {
    for (const threshold of [14, 7, 3]) {
      const flag = `${key}${threshold}`;
      if (voyage.provisions[key] <= threshold && !voyage[flag]) {
        voyage[flag] = true;
        events.push({ type: 'provisions', key, days: threshold, text: `The steward reports ${threshold} days of ${label} remaining.` });
      } else if (voyage[flag] && voyage.provisions[key] > threshold + 1) {
        // Stores taken aboard since: the steward will speak again the next time they run this low.
        voyage[flag] = false;
      }
    }
  }

  // --- Local apparent noon: sun sight and the ship's day (which ran noon to noon).
  const solar = localSolarHours(voyage.dateMs, voyage.true.lon);
  const crossedNoon = gameDt < 20 * 3600 && voyage.lastSolarHours < 12 && solar >= 12 && solar - voyage.lastSolarHours < 12;
  voyage.lastSolarHours = solar;
  if (crossedNoon) events.push(...takeNoonSight(voyage, boat));
  void prevMs;
  return events;
}

/** Noon routine: astrolabe sight (weather permitting) and the day's log entry. */
export function takeNoonSight(voyage, boat = null) {
  const events = [];
  voyage.dayAtSea += 1;
  const w = voyage.weather;
  const overcast = w && (w.clouds > 0.86 || w.rain > 0.45);
  // Sun altitude at noon decides whether an astrolabe sight is even possible (sun too high
  // near the zenith is awkward but workable; we just widen the error).
  const dec = solarDeclination(voyage.dateMs);
  const zenithDistance = Math.abs(voyage.true.lat - dec);
  let fixText;
  if (!overcast) {
    const r = mulberry32(hash32(voyage.pilot.sightErrorSeed, voyage.dayAtSea));
    const sigma = zenithDistance < 6 ? 0.45 : 0.22; // degrees
    const gauss = Math.sqrt(-2 * Math.log(Math.max(1e-9, r()))) * Math.cos(2 * Math.PI * r());
    const observedLat = voyage.true.lat + gauss * sigma * (w?.beaufort >= 7 ? 1.8 : 1);
    voyage.dr.lat = observedLat;
    voyage.latUncNm = sigma * 60;
    voyage.fixes.push({ kind: 'noon', lat: observedLat, lon: voyage.dr.lon, dateMs: voyage.dateMs });
    fixText = `Noon sun by the astrolabe gives ${formatLatitude(observedLat)}`;
    events.push({ type: 'noon', fix: true, lat: observedLat });
  } else {
    fixText = 'Sky overcast at noon; no sun to be had';
    events.push({ type: 'noon', fix: false });
  }
  const wind = w ? `Wind ${compassPointName(w.windFrom)}, ${windDescription(w.windSpeed)}` : 'Wind variable';
  const leagues = voyage.noonLogNm / NM_PER_LEAGUE;
  const course = `steering ${compassPointWords(voyage.compassCourse)} by the compass`;
  const morale = voyage.morale > 0.7 ? 'The men are content.' : voyage.morale > 0.45 ? 'The men grumble at the length of the voyage.' : 'The men are sullen and talk of turning back.';
  addLog(voyage, `${formatJulianDate(voyage.dateMs)}, day ${voyage.dayAtSea} at sea. ${wind}; ${course}. Made good by reckoning ${leagues.toFixed(0)} leagues. ${fixText}. ${morale}`, 'day');
  voyage.noonLogNm = 0;
  events.push({ type: 'day', day: voyage.dayAtSea });
  void boat;
  return events;
}

/** Manual celestial sight using the live astrolabe / cross-staff astronomy solution (Polaris at night, Sun near meridian). */
export function takeCelestialSight(voyage, sight, { cloudCover = 0, mateDrFactor = 1 } = {}) {
  if (!voyage || !sight) return { ok: false, reason: 'No celestial ephemeris available.' };
  const clouds = Number.isFinite(cloudCover) ? cloudCover : (voyage.weather?.clouds ?? 0);
  if (clouds > 0.78) return { ok: false, reason: 'Heavy cloud cover hides both sun and Pole Star.' };
  const drFactor = Math.max(0.65, Math.min(1, Number(mateDrFactor) || 1));
  const polaris = sight.polaris;
  const solar = sight.solar;
  const nearNoon = Boolean(solar?.visible && Number.isFinite(solar.meridianLatitude) && Math.abs((solar.localSolarHours ?? 0) - 12) <= 1.5);
  const canPolaris = Boolean(polaris?.visible && Number.isFinite(polaris.estimatedLatitude) && (!solar?.visible || (solar.altitude ?? 0) < -4));

  let kind = null, measuredLat = NaN, altDeg = NaN, label = '';
  if (canPolaris) {
    kind = 'polaris';
    measuredLat = polaris.estimatedLatitude;
    altDeg = polaris.sextantAltitude ?? polaris.geometricAltitude;
    label = 'Cross-staff on Polaris';
  } else if (nearNoon) {
    kind = 'noon';
    measuredLat = solar.meridianLatitude;
    altDeg = solar.sextantAltitude ?? solar.geometricAltitude;
    label = 'Astrolabe meridian sight';
  } else {
    const solarHr = Number.isFinite(solar?.localSolarHours) ? solar.localSolarHours : localSolarHours(voyage.dateMs, voyage.true.lon);
    return {
      ok: false,
      reason: solar?.visible
        ? `Sun is off the meridian (${solarHr.toFixed(1)} h local). Shoot the sun near noon (10:30–13:30) or wait for dark to sight Polaris.`
        : 'Polaris lies below the horizon at this latitude. Wait for local noon to shoot the sun.',
    };
  }

  const lastKey = kind === 'polaris' ? 'lastPolarisSightMs' : 'lastSolarSightMs';
  if (voyage.dateMs - (voyage[lastKey] ?? -Infinity) < 4 * 3600000) {
    return { ok: false, reason: `A ${kind === 'polaris' ? 'Polaris' : 'meridian'} sight is already entered on this watch.` };
  }
  voyage[lastKey] = voyage.dateMs;

  const r = mulberry32(hash32(voyage.pilot.sightErrorSeed, Math.floor(voyage.dateMs / 3600000), kind === 'polaris' ? 73 : 37));
  const sigmaDeg = (kind === 'polaris' ? 0.14 : 0.12) * drFactor * ((voyage.weather?.beaufort ?? 3) >= 7 ? 1.5 : 1);
  const gauss = Math.sqrt(-2 * Math.log(Math.max(1e-9, r()))) * Math.cos(2 * Math.PI * r());
  const observedLat = passageClamp(measuredLat + gauss * sigmaDeg, -85, 85);
  voyage.dr.lat = observedLat;
  voyage.latUncNm = Math.max(3, Math.round(sigmaDeg * 60));
  voyage.fixes.push({ kind, lat: observedLat, lon: voyage.dr.lon, dateMs: voyage.dateMs, altDeg: Number.isFinite(altDeg) ? +altDeg.toFixed(2) : undefined });
  const summary = `${label} (${Number.isFinite(altDeg) ? `alt ${altDeg.toFixed(1)}°` : 'horizon fix'}) puts us at ${formatLatitude(observedLat)} (±${Math.max(1, Math.round(voyage.latUncNm / NM_PER_LEAGUE))} leagues N/S).`;
  addLog(voyage, summary, 'sight');
  return { ok: true, kind, lat: observedLat, altDeg, latUncNm: voyage.latUncNm, summary };
}

/** Reconcile DR with truth (landfall, recognised headland). Returns the reckoning error. */
export function revealTruePosition(voyage, reason = 'landfall') {
  const errorKm = greatCircleKm(voyage.dr.lat, voyage.dr.lon, voyage.true.lat, voyage.true.lon);
  const errorLeagues = errorKm / 1.852 / NM_PER_LEAGUE;
  voyage.fixes.push({ kind: reason, lat: voyage.true.lat, lon: voyage.true.lon, dateMs: voyage.dateMs, errorLeagues });
  voyage.dr = { ...voyage.true };
  voyage.latUncNm = 0;
  voyage.lonUncNm = 0;
  return { errorKm, errorLeagues };
}

/** Pilot's verdict on the reckoning error at landfall. */
export function reckoningVerdict(errorLeagues, daysAtSea) {
  const perDay = errorLeagues / Math.max(1, daysAtSea);
  if (errorLeagues < 8) return { rank: 'Piloto Mayor', text: 'A masterful reckoning — worthy of the Casa de Contratación.' };
  if (perDay < 1.2) return { rank: 'Piloto', text: 'A sound reckoning. The pilots of Seville would sign your chart.' };
  if (perDay < 2.5) return { rank: 'Marinero', text: 'An honest reckoning, though the sea carried you further than you knew.' };
  return { rank: 'Grumete', text: 'The currents made sport of your reckoning. Trust the noon sun, and watch the set of the sea.' };
}

/** Compact data for the chart drawer. Hides the true position unless revealed/easy. */
export function voyageSnapshot(voyage) {
  const revealTrue = voyage.difficulty === 'easy' || voyage.arrived;
  return {
    date: new Date(voyage.dateMs).toISOString(),
    dateMs: voyage.dateMs,
    dateLabel: `${formatJulianDate(voyage.dateMs)} · day ${voyage.dayAtSea} at sea`,
    drPos: { ...voyage.dr },
    drTrack: voyage.drTrack.map(([a, b]) => [a, b]),
    revealTrue,
    truePos: revealTrue ? { ...voyage.true } : undefined,
    trueTrack: revealTrue ? voyage.trueTrack.map(([a, b]) => [a, b]) : undefined,
    fixes: voyage.fixes.map((f) => ({ ...f, date: new Date(f.dateMs).toISOString() })),
    uncertaintyNm: Math.hypot(voyage.latUncNm, voyage.lonUncNm),
    latUncNm: voyage.latUncNm,
    lonUncNm: voyage.lonUncNm,
    courseCompass: voyage.compassCourse,
    courseTrue: passageWrap360(voyage.compassCourse + voyage.pilot.variationEstimate),
    destination: voyage.destination,
    waypoints: Array.isArray(voyage.waypoints) ? voyage.waypoints.map((w) => ({ ...w })) : [],
    followingWaypoints: Boolean(voyage.followingWaypoints && voyage.waypoints?.length),
    sketches: voyage.sketches ?? null,
    marks: voyage.marks,
    discoveries: voyage.discoveries ?? [],
    warp: voyage.rate,
    tier: voyage.tier,
    warpTiers: WARP_TIERS,
    log: voyage.log.map((e) => ({ date: new Date(e.dateMs).toISOString(), text: e.text, kind: e.kind })),
    provisions: { daysFood: voyage.provisions.food, daysWater: voyage.provisions.water },
    crewHealth: voyage.crewHealth,
    morale: voyage.morale,
    crewEfficiency: voyage.crewEfficiency ?? 1,
    ship: { name: voyage.shipName, modelId: voyage.modelId },
    distanceLoggedLeagues: voyage.distanceLoggedNm / NM_PER_LEAGUE,
    weather: voyage.weather ? { windFrom: voyage.weather.windFrom, windSpeed: voyage.weather.windSpeed, description: voyage.weather.description } : null,
  };
}

export function serializeVoyage(voyage) {
  // The open call is never restored, and a prize's holds the live vessel, which cannot be written.
  const { weather, interrupt, ...rest } = voyage;
  void weather; void interrupt;
  return JSON.stringify(rest);
}
export function restoreVoyage(json) {
  const v = typeof json === 'string' ? JSON.parse(json) : json;
  if (!v || v.version !== 1 || !v.true || !v.dr) return null;
  normaliseVoyageEra(v);
  v.weather = null;
  v.weatherSampleMs = -Infinity;
  v.interrupt = null;
  v.rate = 1;
  v.tier = 'deck';
  v.waypoints = normalizeWaypoints(v.waypoints);
  v.followingWaypoints = Boolean(v.followingWaypoints && v.waypoints.length > 0);
  v.sketches = normalizeChartSketches(v.sketches);
  return v;
}

function passageDecimate(track) {
  return track.filter((_, i) => i % 2 === 0 || i === track.length - 1);
}

// ---------------------------------------------------------------------------------------------
// Weather driver: eases the renderer/physics settings toward the voyage weather.
// ---------------------------------------------------------------------------------------------
export const PASSAGE_SKY_KEYS = ['clouds', 'rain', 'thunder', 'haze', 'cloudBase', 'cloudDepth', 'cloudDensity', 'cloudAnvil', 'cirrus', 'altocumulus', 'frontStrength'];
// Ease the sky's settings a share k of the way to a weather's; returns how far they moved.
export function easeSky(P, weather, k) {
  let moved = 0;
  for (const key of PASSAGE_SKY_KEYS) {
    if (weather[key] === undefined) continue;
    const before = P[key] ?? weather[key];
    P[key] = before + (weather[key] - before) * k;
    moved += Math.abs(P[key] - before);
  }
  return moved;
}
// The time a weather takes to come on, in real seconds, at a clock running `rate` times the real one.
export const weatherEaseSeconds = (rate, { gameTauHours = 1.2, minTauSeconds = 1.5 } = {}) =>
  Math.max(minTauSeconds, (gameTauHours * 3600) / Math.max(1, rate));

/**
 * Creates a driver that writes voyage weather into the live settings object `P` each frame.
 * Wind used by the sails eases continuously; the FFT wave spectrum (which resets the sea when
 * regenerated) is only refreshed when the sea state has drifted noticeably, and at most every
 * `minSpectrumSeconds` of real time. Returns { update(P, weather, rate, realDt) -> {spectrum, env} }.
 */
export function createWeatherDriver({ minSpectrumSeconds = 9, gameTauHours = 1.2, minTauSeconds = 1.5 } = {}) {
  let sinceSpectrum = Infinity;
  let spectrumWind = null, spectrumDir = null, spectrumSwell = null;
  return {
    // sky false: the wind and sea only, where the sky follows a weather of its own (a living board's port).
    update(P, weather, rate, realDt, { sky = true } = {}) {
      const result = { spectrum: false };
      if (!weather || !(realDt > 0)) return result;
      sinceSpectrum += realDt;
      const tau = weatherEaseSeconds(rate, { gameTauHours, minTauSeconds });
      const k = 1 - Math.exp(-realDt / tau);
      P.windSpeed = Number((P.windSpeed + (weather.windSpeed - P.windSpeed) * k).toFixed(3));
      let dd = ((weather.windDir - P.windDir + 540) % 360) - 180;
      P.windDir = Number((((P.windDir + dd * k) % 360 + 360) % 360).toFixed(2));
      // The cloud field and the light rebake from the sky in steps of their own (js/weather-state.js cloudFieldSky).
      if (sky) easeSky(P, weather, k);
      if (spectrumWind === null) { spectrumWind = P.windSpeed; spectrumDir = P.windDir; spectrumSwell = P.swellHs ?? weather.swellHs; }
      const swellTarget = weather.swellHs;
      const dirDrift = Math.abs(((P.windDir - spectrumDir + 540) % 360) - 180);
      const drifted = Math.abs(P.windSpeed - spectrumWind) >= 1.5 || dirDrift >= 14 || Math.abs((P.swellHs ?? swellTarget) - swellTarget) >= 0.6;
      if (drifted && sinceSpectrum >= minSpectrumSeconds) {
        sinceSpectrum = 0;
        spectrumWind = P.windSpeed;
        spectrumDir = P.windDir;
        P.swellHs = Number(((P.swellHs ?? swellTarget) + (swellTarget - (P.swellHs ?? swellTarget)) * 0.7).toFixed(2));
        P.swellDir = Math.round(weather.swellDir);
        P.swellLength = Math.round(weather.swellLength);
        spectrumSwell = P.swellHs;
        result.spectrum = true;
      }
      void spectrumSwell;
      return result;
    },
    reset() { sinceSpectrum = Infinity; spectrumWind = spectrumDir = spectrumSwell = null; },
  };
}
