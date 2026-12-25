// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Global Place-Name & Lat/Lon Water Warp.
// Lets the player type any lat/lon (decimal, cardinal, DDM, DMS) or any place name worldwide
// (offline historical ports, indigenous villages, tide stations, iconic coasts + online geocoding)
// and warp directly onto navigable water — snapping inland points to the nearest real shoreline
// and keeping open-ocean coordinates on real open sea without synthesizing fake land.

import { TIDE_STATIONS } from './tides.js';
import { OLD_WORLD_CITIES } from './old-world.js';
import { NATIVE_TOWNS } from './native-towns.js';
import { ISLAND } from './terrain-model.js';
import {
  SPANISH_MAIN_1550_REGIONS,
  HISTORICAL_COLONIAL_PORTS,
  NAMED_LANDMARK_COASTS,
  snapCoordinateToCoastlineRings,
  findNearestCoastlineInRealDEM,
} from './coastal-world.js';
import {
  INDIGENOUS_VILLAGE_PRESETS,
  landfallStageURL,
  coastalRegionStageURL,
} from './landfall.js';

const WARP_DEG_TO_RAD = Math.PI / 180;
const WARP_RAD_TO_DEG = 180 / Math.PI;
const WARP_EARTH_RADIUS_KM = 6371.0088;

// Global default gate: open while Waterworld is in free-explore / pre-lock development.
// Passing `?gameLock=1` (or flipping this once a strict campaign lock exists) disables arbitrary warps everywhere.
export const DEFAULT_GAME_WARP_LOCKED = false;

export function isFreeWarpAllowed({ gameLocked = DEFAULT_GAME_WARP_LOCKED, search = null } = {}) {
  if (gameLocked) return false;
  if (search) {
    const params = typeof search === 'string' ? new URLSearchParams(search) : search;
    if (params.get?.('gameLock') === '1' || params.get?.('strictCareer') === '1') return false;
  }
  return true;
}

function warpFold(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function warpGreatCircleKm(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * WARP_DEG_TO_RAD;
  const dLon = (lon2 - lon1) * WARP_DEG_TO_RAD;
  const a =
    Math.sin(dLat * 0.5) ** 2 +
    Math.cos(lat1 * WARP_DEG_TO_RAD) * Math.cos(lat2 * WARP_DEG_TO_RAD) * Math.sin(dLon * 0.5) ** 2;
  return 2 * WARP_EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(Math.max(0, a))));
}

export function formatWarpLatLon(lat, lon, digits = 3) {
  const aLat = Math.abs(Number(lat) || 0).toFixed(digits);
  const aLon = Math.abs(Number(lon) || 0).toFixed(digits);
  return `${aLat}° ${lat >= 0 ? 'N' : 'S'}, ${aLon}° ${lon >= 0 ? 'E' : 'W'}`;
}

function warpWrapLon(lon) {
  let x = ((lon + 180) % 360 + 360) % 360 - 180;
  if (x === -180 && lon > 0) x = 180;
  return x;
}

// Parse a single coordinate component in decimal, DDM (deg + min), or DMS (deg + min + sec),
// with optional prefix or suffix hemisphere letter (N/S/E/W).
function parseCoordComponent(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  // Normalize unicode signs/quotes
  s = s
    .replace(/[−–—]/g, '-')
    .replace(/[′’‘`]/g, "'")
    .replace(/[″”“]/g, '"')
    .replace(/º/g, '°')
    .replace(/^(?:lat(?:itude)?|lon(?:gitude)?|lng)\s*[:=]\s*/i, '')
    .trim();

  let hemi = null;
  const leadHemi = s.match(/^([NSEW])\s*(.+)$/i);
  if (leadHemi) {
    hemi = leadHemi[1].toUpperCase();
    s = leadHemi[2].trim();
  } else {
    const trailHemi = s.match(/^(.+?)\s*([NSEW])$/i);
    if (trailHemi) {
      hemi = trailHemi[2].toUpperCase();
      s = trailHemi[1].trim();
    }
  }

  // Strip trailing degree symbol when decimal
  const decMatch = s.match(/^([+-]?\d+(?:\.\d+)?)\s*°?$/);
  if (decMatch) {
    const rawVal = Number(decMatch[1]);
    if (!Number.isFinite(rawVal)) return null;
    const sign = hemi ? (hemi === 'S' || hemi === 'W' ? -1 : 1) : (rawVal < 0 ? -1 : 1);
    return { value: sign * Math.abs(rawVal), hemi, explicitSign: /^[+-]/.test(decMatch[1]) };
  }

  // DMS or DDM: e.g. 38° 42' 27.5" or 43°50.16' or 38d 42m 27s or 38 42 27
  const dmsMatch = s.match(
    /^([+-]?\d+)\s*(?:°|d|\s)\s*(\d+(?:\.\d+)?)\s*(?:'|m)?(?:\s*(\d+(?:\.\d+)?)\s*(?:"|s)?)?$/i
  );
  if (dmsMatch) {
    const deg = Number(dmsMatch[1]);
    const min = Number(dmsMatch[2]);
    const sec = dmsMatch[3] !== undefined ? Number(dmsMatch[3]) : 0;
    if (!Number.isFinite(deg) || !Number.isFinite(min) || !Number.isFinite(sec)) return null;
    if (min >= 60 || sec >= 60) return null;
    const mag = Math.abs(deg) + min / 60 + sec / 3600;
    const sign = hemi ? (hemi === 'S' || hemi === 'W' ? -1 : 1) : (deg < 0 || dmsMatch[1].startsWith('-') ? -1 : 1);
    return { value: sign * mag, hemi, explicitSign: /^[+-]/.test(dmsMatch[1]) };
  }

  return null;
}

/**
 * Parse a latitude/longitude string in decimal, cardinal, DDM, or DMS format.
 * Returns:
 *   - `{ latitude, longitude, formatted }` on valid coordinates
 *   - `{ error }` if the input is clearly numeric/coordinate-like but out of range
 *   - `null` if the input looks like a place name instead of coordinates
 */
export function parseLatLon(rawInput) {
  const trimmed = String(rawInput ?? '').trim();
  if (!trimmed) return null;
  // Strip wrapping parentheses/brackets
  const clean = trimmed.replace(/^[\(\[]\s*/, '').replace(/\s*[\)\]]$/, '').trim();
  // Quick reject if it contains multi-letter non-coord words (excluding lat/lon/lng/north/south/east/west)
  const wordCheck = clean
    .replace(/\b(?:lat|latitude|lon|longitude|lng|north|south|east|west)\b/gi, '')
    .replace(/[°'"′″’”dDmMsSnNeEwW0-9+\-.,:=/;\s()]/g, '');
  if (wordCheck.length > 0) return null;

  // Normalize full cardinal words to single letters
  const norm = clean
    .replace(/\bnorth\b/gi, 'N')
    .replace(/\bsouth\b/gi, 'S')
    .replace(/\beast\b/gi, 'E')
    .replace(/\bwest\b/gi, 'W');

  // Split into two candidate halves
  let parts = null;
  if (/[,;/|]/.test(norm)) {
    const split = norm.split(/\s*[,;/|]\s*/).filter(Boolean);
    if (split.length === 2) parts = split;
  }
  if (!parts) {
    // Try labeled lat=... lon=...
    const labeled = norm.match(
      /^(lat(?:itude)?\s*[:=]\s*.+?)\s+(lon(?:gitude)?|lng\s*[:=]\s*.+)$/i
    );
    if (labeled) parts = [labeled[1], labeled[2]];
  }
  if (!parts) {
    // Try splitting two leading-hemisphere components (e.g. "N 43.8 W 69.5", "S 33°51' E 151°13'")
    const leadTwo = norm.match(/^([NSEW]\s*[^NSEW]+?)\s+([NSEW]\s*[^NSEW]+)$/i);
    if (leadTwo) parts = [leadTwo[1], leadTwo[2]];
  }
  if (!parts) {
    // Try splitting right after a trailing N/S/E/W token of the first component (requires a digit before hemisphere)
    const midHemi = norm.match(/^([^NSEW]*\d[^NSEW]*[NSEW])\s+(.+)$/i);
    if (midHemi) parts = [midHemi[1], midHemi[2]];
  }
  if (!parts) {
    // Two whitespace-separated tokens (e.g. "43.836 -69.514")
    const ws = norm.split(/\s+/).filter(Boolean);
    if (ws.length === 2) parts = ws;
    else if (ws.length === 4 || ws.length === 6) {
      // Half and half for space-separated DDM ("43 50.1 -69 30.8") or DMS ("43 50 10 -69 30 50")
      const mid = ws.length / 2;
      parts = [ws.slice(0, mid).join(' '), ws.slice(mid).join(' ')];
    }
  }
  if (!parts || parts.length !== 2) return null;

  const a = parseCoordComponent(parts[0]);
  const b = parseCoordComponent(parts[1]);
  if (!a || !b) return null;

  // Reject impossible paired hemispheres (e.g. both N/S or both E/W)
  const aIsLatHemi = a.hemi === 'N' || a.hemi === 'S';
  const aIsLonHemi = a.hemi === 'E' || a.hemi === 'W';
  const bIsLatHemi = b.hemi === 'N' || b.hemi === 'S';
  const bIsLonHemi = b.hemi === 'E' || b.hemi === 'W';
  if ((aIsLatHemi && bIsLatHemi) || (aIsLonHemi && bIsLonHemi)) {
    return { error: 'Coordinates need one latitude (N/S) and one longitude (E/W).' };
  }

  let lat = a.value;
  let lon = b.value;
  if (aIsLonHemi && bIsLatHemi) {
    lat = b.value;
    lon = a.value;
  } else if (aIsLonHemi && !b.hemi) {
    lat = b.value;
    lon = a.value;
  } else if (bIsLatHemi && !a.hemi) {
    lat = b.value;
    lon = a.value;
  }

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 85) {
    return { error: `Latitude ${lat.toFixed(2)}° is outside navigable bounds (-85° to 85°).` };
  }
  if (Math.abs(lon) > 180) {
    return { error: `Longitude ${lon.toFixed(2)}° is outside valid bounds (-180° to 180°).` };
  }
  const roundedLat = Number(lat.toFixed(5));
  const roundedLon = Number(warpWrapLon(lon).toFixed(5));
  return {
    latitude: roundedLat,
    longitude: roundedLon,
    formatted: formatWarpLatLon(roundedLat, roundedLon),
  };
}

// Curated iconic coastal landmarks & open-ocean destinations not already listed as 1550 ports or tide stations.
const WARP_ICONIC_PLACES = Object.freeze([
  { id: 'pemaquid-point', name: 'Pemaquid Point', subtitle: 'Maine, USA · Rocky Headland', latitude: 43.836, longitude: -69.514, shoreBearing: 325, kind: 'coast', aliases: ['pemaquid', 'pemaquid lighthouse', 'maine'] },
  { id: 'milford-sound', name: 'Milford Sound', subtitle: 'Fiordland, New Zealand', latitude: -44.616, longitude: 167.868, shoreBearing: 130, kind: 'coast', aliases: ['piopiotahi', 'fiordland'] },
  { id: 'golden-gate', name: 'Golden Gate · San Francisco', subtitle: 'California, USA', latitude: 37.810, longitude: -122.478, shoreBearing: 75, kind: 'coast', aliases: ['san francisco', 'san francisco bay', 'sf'] },
  { id: 'big-sur', name: 'Big Sur Coast', subtitle: 'California, USA · Pacific Cliffs', latitude: 36.270, longitude: -121.855, shoreBearing: 65, kind: 'coast', aliases: ['big sur', 'monterey'] },
  { id: 'amalfi-coast', name: 'Amalfi Coast', subtitle: 'Campania, Italy · Tyrrhenian Sea', latitude: 40.631, longitude: 14.602, shoreBearing: 345, kind: 'coast', aliases: ['amalfi', 'positano', 'capri'] },
  { id: 'santorini', name: 'Santorini Caldera', subtitle: 'Cyclades, Greece · Aegean Sea', latitude: 36.416, longitude: 25.420, shoreBearing: 80, kind: 'coast', aliases: ['thera', 'oia'] },
  { id: 'bora-bora', name: 'Bora Bora', subtitle: 'Society Islands, French Polynesia', latitude: -16.500, longitude: -151.741, shoreBearing: 90, kind: 'coast', aliases: ['tahiti', 'french polynesia'] },
  { id: 'easter-island', name: 'Easter Island (Rapa Nui)', subtitle: 'South Pacific', latitude: -27.112, longitude: -109.349, shoreBearing: 110, kind: 'coast', aliases: ['rapa nui'] },
  { id: 'isle-of-skye', name: 'Isle of Skye', subtitle: 'Inner Hebrides, Scotland', latitude: 57.412, longitude: -6.196, shoreBearing: 270, kind: 'coast', aliases: ['skye', 'scotland', 'hebrides'] },
  { id: 'white-cliffs-dover', name: 'White Cliffs of Dover', subtitle: 'English Channel, UK', latitude: 51.128, longitude: 1.345, shoreBearing: 320, kind: 'coast', aliases: ['dover', 'cliffs of dover'] },
  { id: 'mont-saint-michel', name: 'Mont-Saint-Michel', subtitle: 'Normandy, France · Tidal Bay', latitude: 48.636, longitude: -1.511, shoreBearing: 165, kind: 'coast', aliases: ['mont st michel', 'saint malo'] },
  { id: 'key-west', name: 'Key West', subtitle: 'Florida Keys, USA · Coral Reef', latitude: 24.555, longitude: -81.780, shoreBearing: 25, kind: 'coast', aliases: ['florida keys'] },
  { id: 'marthas-vineyard', name: "Martha's Vineyard", subtitle: 'Massachusetts, USA', latitude: 41.380, longitude: -70.645, shoreBearing: 340, kind: 'coast', aliases: ['vineyard sound', 'cape cod'] },
  { id: 'cape-of-good-hope', name: 'Cape of Good Hope', subtitle: 'South Africa', latitude: -34.356, longitude: 18.474, shoreBearing: 25, kind: 'coast', aliases: ['cape point'] },
  { id: 'strait-of-magellan', name: 'Strait of Magellan', subtitle: 'Patagonia, Chile', latitude: -53.163, longitude: -70.908, shoreBearing: 280, kind: 'coast', aliases: ['punta arenas', 'tierra del fuego'] },
  { id: 'bosphorus', name: 'Istanbul · Bosphorus', subtitle: 'Turkey · Golden Horn', latitude: 41.015, longitude: 28.985, shoreBearing: 315, kind: 'coast', aliases: ['istanbul', 'constantinople', 'golden horn'] },
  { id: 'lofoten', name: 'Lofoten Islands', subtitle: 'Arctic Norway', latitude: 68.148, longitude: 13.610, shoreBearing: 310, kind: 'coast', aliases: ['reine', 'norway'] },
  { id: 'sargasso-sea', name: 'Sargasso Sea', subtitle: 'North Atlantic · Open Ocean', latitude: 28.000, longitude: -66.000, kind: 'ocean', aliases: ['bermuda triangle'] },
  { id: 'mid-atlantic', name: 'Mid-Atlantic Ocean', subtitle: 'Open Ocean', latitude: 30.000, longitude: -40.000, kind: 'ocean', aliases: ['atlantic', 'open ocean'] },
  { id: 'drake-passage', name: 'Drake Passage', subtitle: 'Southern Ocean · Open Sea', latitude: -58.500, longitude: -65.000, kind: 'ocean', aliases: ['southern ocean'] },
  { id: 'point-nemo', name: 'Point Nemo', subtitle: 'South Pacific · Oceanic Pole of Inaccessibility', latitude: -48.876, longitude: -123.393, kind: 'ocean', aliases: ['pacific pole'] },
]);

let _cachedWarpGazetteer = null;

export function buildWarpGazetteer() {
  if (_cachedWarpGazetteer) return _cachedWarpGazetteer;
  const entries = [];
  const byKey = new Map();

  const addEntry = (entry) => {
    const folded = warpFold(entry.name);
    if (!folded) return;
    const dedupeKey = `${folded}|${Math.round(entry.latitude * 2)},${Math.round(entry.longitude * 2)}`;
    const existing = byKey.get(dedupeKey);
    if (existing) {
      if (entry.aliases?.length) {
        existing.aliases = [...new Set([...existing.aliases, ...entry.aliases])];
        existing._searchKeys = [existing._folded, ...existing.aliases.map(warpFold).filter(Boolean)];
      }
      if (!existing.regionId && entry.regionId) existing.regionId = entry.regionId;
      return;
    }
    const aliases = Array.isArray(entry.aliases) ? [...new Set(entry.aliases.filter(Boolean))] : [];
    const rec = {
      id: entry.id || folded.replace(/\s+/g, '-'),
      name: entry.name,
      subtitle: entry.subtitle || '',
      latitude: Number(entry.latitude),
      longitude: Number(entry.longitude),
      shoreBearing: Number.isFinite(entry.shoreBearing) ? entry.shoreBearing : undefined,
      regionId: entry.regionId || null,
      year: Number.isFinite(entry.year) ? entry.year : undefined,
      kind: entry.kind || (entry.regionId ? 'preset' : 'coast'),
      badge: entry.badge || (entry.kind === 'ocean' ? 'Open Sea' : entry.regionId ? 'Port' : 'Coast'),
      priority: entry.priority ?? 0,
      aliases,
      _folded: folded,
      _subFolded: warpFold(entry.subtitle || ''),
      _searchKeys: [folded, ...aliases.map(warpFold).filter(Boolean)],
    };
    byKey.set(dedupeKey, rec);
    entries.push(rec);
  };

  // 1. Saba (hand-crafted LiDAR island)
  addEntry({
    id: 'saba',
    name: 'Saba · Wells Bay',
    subtitle: 'Lesser Antilles · Volcanic Island',
    latitude: ISLAND.latitude,
    longitude: ISLAND.longitude,
    regionId: 'saba',
    kind: 'preset',
    badge: 'Island',
    priority: 100,
    aliases: ['saba', 'wells bay', 'saba island'],
  });

  // 2. Curated 1550 Spanish Main & Iberian Hub Regions
  for (const r of Object.values(SPANISH_MAIN_1550_REGIONS)) {
    const cityAliases = [];
    if (r.id === 'lisbon') cityAliases.push('lisbon', 'lisboa', 'tagus', 'portugal');
    if (r.id === 'havana') cityAliases.push('havana', 'la habana', 'cuba');
    if (r.id === 'cartagena') cityAliases.push('cartagena', 'colombia');
    if (r.id === 'san-juan') cityAliases.push('san juan', 'puerto rico');
    if (r.id === 'veracruz') cityAliases.push('veracruz', 'mexico');
    if (r.id === 'santo-domingo') cityAliases.push('santo domingo', 'hispaniola');
    addEntry({
      id: r.id,
      name: r.name,
      subtitle: r.subtitle || r.regionGroup || '1550 Historical Port',
      latitude: r.latitude,
      longitude: r.longitude,
      shoreBearing: r.shoreBearing,
      regionId: r.id,
      year: 1550,
      kind: 'preset',
      badge: '1550 Port',
      priority: 95,
      aliases: [r.id.replace(/-/g, ' '), ...cityAliases],
    });
  }

  // 2b. Iconic Natural Maritime Landmarks (e.g., Cape Horn · Isla Hornos)
  for (const lm of NAMED_LANDMARK_COASTS) {
    addEntry({
      id: lm.id,
      name: lm.name,
      subtitle: lm.subtitle || lm.regionGroup || 'Maritime Landmark',
      latitude: lm.latitude,
      longitude: lm.longitude,
      shoreBearing: lm.shoreBearing,
      regionId: lm.id,
      year: 1851,
      kind: 'preset',
      badge: 'Landmark',
      priority: 94,
      aliases: [lm.id.replace(/-/g, ' '), ...(lm.aliases || [])],
    });
  }

  // 3. Old World Cities (aliases into their ports, e.g. Lisboa, Sevilla, Cádiz, Porto)
  for (const city of OLD_WORLD_CITIES) {
    addEntry({
      id: `city-${city.id}`,
      name: city.name,
      subtitle: `${city.culture === 'portuguese' ? 'Portugal' : 'Spain'} · Historical Port`,
      latitude: city.latitude,
      longitude: city.longitude,
      regionId: city.port,
      year: 1550,
      kind: 'preset',
      badge: '1550 Port',
      priority: 92,
      aliases: [city.id.replace(/-/g, ' '), city.port.replace(/-/g, ' ')],
    });
  }

  // 4. All Historical Colonial Ports (1492-1689)
  for (const p of HISTORICAL_COLONIAL_PORTS) {
    const aliases = [p.id.replace(/-/g, ' ')];
    if (p.id === 'new-amsterdam') aliases.push('new york', 'manhattan', 'nyc', 'new york harbor');
    if (p.id === 'boston') aliases.push('boston harbor', 'massachusetts');
    if (p.id === 'rio-de-janeiro') aliases.push('rio', 'rio de janeiro', 'guanabara');
    if (p.id === 'seville') aliases.push('seville', 'sevilla');
    if (p.id === 'cadiz') aliases.push('cadiz', 'cádiz');
    if (p.id === 'cape-town') aliases.push('cape town', 'table bay');
    if (p.id === 'port-royal') aliases.push('port royal', 'kingston', 'jamaica');
    if (p.id === 'plymouth-colony') aliases.push('plymouth massachusetts', 'plymouth colony');
    if (p.id === 'quebec') aliases.push('quebec', 'quebec city', 'stadacona');
    if (p.id === 'venice') aliases.push('venice', 'venezia', 'san marco', 'venetian lagoon', 'adriatic');
    addEntry({
      id: p.id,
      name: p.name,
      subtitle: `Founded ${p.foundedYear} (${p.crown})`,
      latitude: p.latitude,
      longitude: p.longitude,
      shoreBearing: p.shoreBearing,
      regionId: p.id,
      year: p.foundedYear > 1550 ? Math.min(1685, p.foundedYear + 15) : 1550,
      kind: 'preset',
      badge: p.foundedYear <= 1550 ? '1550 Port' : `${p.foundedYear} Port`,
      priority: 85,
      aliases,
    });
  }

  // 5. Indigenous Village Presets & Native Towns
  for (const v of INDIGENOUS_VILLAGE_PRESETS) {
    addEntry({
      id: `indigenous-${v.id}`,
      name: v.label.split(' · ')[1] || v.label,
      subtitle: v.label.split(' · ')[0] || 'Indigenous Coast',
      latitude: v.latitude,
      longitude: v.longitude,
      shoreBearing: v.shoreBearing,
      year: v.year,
      kind: 'coast',
      badge: `${v.year} Coast`,
      priority: 70,
      aliases: [v.id.replace(/-/g, ' '), v.label],
    });
  }
  for (const t of NATIVE_TOWNS) {
    addEntry({
      id: `native-${t.id}`,
      name: t.name,
      subtitle: `${t.culture} town (1550)`,
      latitude: t.latitude,
      longitude: t.longitude,
      shoreBearing: t.shoreBearing,
      regionId: t.port,
      year: 1550,
      kind: 'preset',
      badge: '1550 Town',
      priority: 72,
      aliases: [t.id],
    });
  }

  // 6. Curated Iconic Global Coasts & Seas
  for (const place of WARP_ICONIC_PLACES) {
    addEntry({
      ...place,
      badge: place.kind === 'ocean' ? 'Open Sea' : 'Coast',
      priority: 78,
    });
  }

  // 7. Global Harmonic Tide Stations (~75 real world harbors, bays & coasts)
  for (const [rawName, lat, lon] of TIDE_STATIONS) {
    const cleanName = String(rawName).replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
    const parenMatch = String(rawName).match(/\(([^)]+)\)/);
    const subtitle = parenMatch ? `${parenMatch[1]} · Tide Station` : 'Coastal Harbor';
    const splitParts = cleanName.split(/\s*\/\s*/).map((s) => s.trim()).filter(Boolean);
    const primaryName = splitParts[0] || cleanName;
    const aliases = [rawName, ...splitParts, ...(parenMatch ? [parenMatch[1]] : [])];
    const tideFoldedKeys = aliases.map(warpFold).filter(Boolean);
    // If a curated port/island preset already sits within 40 km with a matching name/alias (e.g. Lisbon/Cascais,
    // Cadiz, New York, Boston, Saba, Havana, San Juan, Cartagena, Rio, Cape Town), merge aliases into the curated preset
    // instead of creating a competing lower-fidelity non-preset entry.
    const matchingPreset = entries.find(
      (e) =>
        e.regionId &&
        warpGreatCircleKm(e.latitude, e.longitude, lat, lon) <= 45 &&
        tideFoldedKeys.some((tk) => e._searchKeys.some((ek) => ek === tk || ek.includes(tk) || tk.includes(ek)))
    );
    if (matchingPreset) {
      matchingPreset.aliases = [...new Set([...matchingPreset.aliases, ...aliases])];
      matchingPreset._searchKeys = [matchingPreset._folded, ...matchingPreset.aliases.map(warpFold).filter(Boolean)];
      continue;
    }
    addEntry({
      id: `tide-${warpFold(primaryName).replace(/\s+/g, '-')}`,
      name: primaryName,
      subtitle,
      latitude: lat,
      longitude: lon,
      kind: 'coast',
      badge: 'Harbor',
      priority: 60,
      aliases,
    });
  }

  _cachedWarpGazetteer = Object.freeze(entries);
  return _cachedWarpGazetteer;
}

export function searchLocalPlaces(query, limit = 8) {
  const q = warpFold(query);
  if (!q) return [];
  const tokens = q.split(' ').filter(Boolean);
  const catalog = buildWarpGazetteer();
  const scored = [];

  for (const item of catalog) {
    let best = 0;
    for (let i = 0; i < item._searchKeys.length; i++) {
      const key = item._searchKeys[i];
      const isPrimary = i === 0;
      if (key === q) {
        best = Math.max(best, isPrimary ? 1000 : 940);
      } else if (key.startsWith(q)) {
        best = Math.max(best, isPrimary ? 820 : 760);
      } else if (` ${key}`.includes(` ${q}`)) {
        best = Math.max(best, isPrimary ? 700 : 650);
      } else if (key.includes(q)) {
        best = Math.max(best, isPrimary ? 560 : 510);
      }
    }
    if (best === 0 && tokens.length > 1) {
      const hay = `${item._folded} ${item._subFolded} ${item._searchKeys.join(' ')}`;
      if (tokens.every((tok) => hay.includes(tok))) {
        best = 480;
      }
    } else if (best === 0 && item._subFolded.includes(q)) {
      best = 360;
    }
    if (best > 0) {
      scored.push({ item, score: best + item.priority * 0.4 });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
  // Deduplicate entries pointing within 15 km of an already-chosen higher-ranked result
  const out = [];
  for (const { item, score } of scored) {
    if (out.some((prev) => warpGreatCircleKm(prev.latitude, prev.longitude, item.latitude, item.longitude) < 12 && warpFold(prev.name) === item._folded)) {
      continue;
    }
    out.push({ ...item, matchScore: score });
    if (out.length >= limit) break;
  }
  return out;
}

// -----------------------------------------------------------------------------
// Online Global Geocoding (Nominatim + Open-Meteo, CORS-enabled, keyless)
// -----------------------------------------------------------------------------

function formatOpenMeteoResult(r) {
  if (!r || !Number.isFinite(Number(r.latitude)) || !Number.isFinite(Number(r.longitude))) return null;
  const subParts = [r.admin1, r.country].filter((s) => s && s !== r.name);
  const fc = String(r.feature_code || '');
  const isOcean = /^(OCN|SEA|STRT|GULF|BAY|SD|CHN|FJD|LGN)$/.test(fc);
  return {
    name: String(r.name),
    subtitle: subParts.join(', '),
    latitude: Number(Number(r.latitude).toFixed(5)),
    longitude: Number(Number(r.longitude).toFixed(5)),
    elevation: Number.isFinite(r.elevation) ? Number(r.elevation) : undefined,
    kind: /^(OCN|SEA)$/.test(fc) ? 'ocean' : 'coast',
    isWaterFeature: isOcean,
    badge: /^(OCN|SEA)$/.test(fc) ? 'Open Sea' : 'World',
    source: 'open-meteo',
  };
}

function formatNominatimResult(r) {
  const lat = Number(r?.lat), lon = Number(r?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const display = String(r.display_name || '');
  const rawName = String(r.name || display.split(',')[0] || '').trim();
  const rest = display
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && warpFold(s) !== warpFold(rawName));
  const subtitle = rest.slice(0, 3).join(', ');
  const cat = String(r.category || r.class || '').toLowerCase();
  const type = String(r.type || '').toLowerCase();
  const isOpenSea = (cat === 'place' && (type === 'ocean' || type === 'sea')) || (cat === 'natural' && type === 'strait');
  const isWaterFeature = isOpenSea || ['bay', 'fjord', 'sound', 'cape', 'peninsula', 'island', 'islet', 'archipelago', 'beach', 'coastline', 'harbour', 'port'].includes(type);
  return {
    name: rawName || display,
    subtitle,
    latitude: Number(lat.toFixed(5)),
    longitude: Number(lon.toFixed(5)),
    kind: isOpenSea ? 'ocean' : 'coast',
    isWaterFeature,
    badge: isOpenSea ? 'Open Sea' : 'World',
    source: 'nominatim',
  };
}

async function fetchJsonWithTimeout(url, fetchImpl, timeoutMs = 6000) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, {
      mode: 'cors',
      headers: { Accept: 'application/json' },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res?.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function geocodePlaceOnline(query, { fetchImpl = null, limit = 5, timeoutMs = 6000 } = {}) {
  const q = String(query ?? '').trim();
  const effectiveFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!q || !effectiveFetch) return [];

  const hasCommaOrLandmark =
    /,/.test(q) ||
    /\b(point|cape|bay|sound|fjord|fiord|strait|channel|island|islands|beach|cliff|cliffs|harbor|harbour|port|coast|head|headland|lighthouse|peninsula|lagoon|atoll|reef|sea|ocean|gulf|cove|inlet|river|mouth|bridge|fort)\b/i.test(q);

  const queryOpenMeteo = async () => {
    const cleanName = q.split(',')[0].trim();
    if (!cleanName) return [];
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cleanName)}&count=${Math.max(limit, 5)}&language=en&format=json`;
    const data = await fetchJsonWithTimeout(url, effectiveFetch, timeoutMs);
    if (!Array.isArray(data?.results)) return [];
    return data.results.map(formatOpenMeteoResult).filter(Boolean).slice(0, limit);
  };

  const queryNominatim = async () => {
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&limit=${Math.max(limit, 5)}&accept-language=en`;
    const data = await fetchJsonWithTimeout(url, effectiveFetch, timeoutMs);
    if (!Array.isArray(data)) return [];
    return data.map(formatNominatimResult).filter(Boolean).slice(0, limit);
  };

  if (hasCommaOrLandmark) {
    const nom = await queryNominatim();
    if (nom.length > 0) return nom;
    return await queryOpenMeteo();
  }
  const om = await queryOpenMeteo();
  if (om.length > 0) return om;
  return await queryNominatim();
}

// -----------------------------------------------------------------------------
// Coastline Polygon Helpers & Real-DEM Water / Coast Probing
// -----------------------------------------------------------------------------

let _warpRingsCache = null;

async function loadWarpCoastlineRings(fetchImpl) {
  if (_warpRingsCache) return _warpRingsCache;
  if (!fetchImpl) return null;
  try {
    const res = await fetchImpl('assets/world/land.json');
    if (res?.ok) {
      _warpRingsCache = await res.json();
      return _warpRingsCache;
    }
  } catch { /* ignore */ }
  return null;
}

export function pointInLandRings(lat, lon, rings) {
  if (!Array.isArray(rings) || rings.length === 0) return false;
  const wrappedLon = warpWrapLon(lon);
  let inside = false;
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 3) continue;
    let c = false;
    for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
      const [xa, ya] = ring[a];
      const [xb, yb] = ring[b];
      if ((ya > lat) !== (yb > lat) && wrappedLon < ((xb - xa) * (lat - ya)) / (yb - ya) + xa) {
        c = !c;
      }
    }
    if (c) inside = !inside;
  }
  return inside;
}

function warpDecodeTerrariumRgba(rgba, count) {
  const elev = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const k = i * 4;
    elev[i] = rgba[k] * 256 + rgba[k + 1] + rgba[k + 2] / 256 - 32768;
  }
  return elev;
}

async function warpLoadTerrariumTile(url, fetchImpl, signal) {
  const res = await fetchImpl(url, { mode: 'cors', ...(signal ? { signal } : {}) });
  if (res instanceof Uint8Array || res instanceof Uint8ClampedArray) return { rgba: res };
  if (!res?.ok) return null;
  if (typeof createImageBitmap !== 'function') return null;
  const bmp = await createImageBitmap(await res.blob(), {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  return { bmp };
}

function warpRasterize2x2(tiles, tx0, ty0) {
  const w = 512, h = 512;
  if (tiles.every((t) => t.rgba)) {
    const out = new Uint8ClampedArray(w * h * 4);
    for (const { tx, ty, rgba } of tiles) {
      const ox = (tx - tx0) * 256;
      const oy = (ty - ty0) * 256;
      for (let row = 0; row < 256; row++) {
        out.set(rgba.subarray(row * 256 * 4, (row + 1) * 256 * 4), ((oy + row) * w + ox) * 4);
      }
    }
    return out;
  }
  const canvas =
    typeof OffscreenCanvas === 'function'
      ? new OffscreenCanvas(w, h)
      : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  for (const { tx, ty, bmp } of tiles) {
    if (!bmp) continue;
    ctx.drawImage(bmp, (tx - tx0) * 256, (ty - ty0) * 256);
    bmp.close();
  }
  return ctx.getImageData(0, 0, w, h).data;
}

/**
 * Probe a 2x2 Zoom-10 AWS Terrarium DEM mosaic (~76 km x 76 km at ~150 m/px) around (lat, lon).
 * Classifies whether (lat, lon) is:
 *   - 'ocean'  (no land > 0.35 m within ~14 km and sea-level at center)
 *   - 'coast'  (real shoreline present; returns nearest navigable shoreline anchor & shoreBearing)
 *   - 'inland' (solid land throughout the Z10 window — needs Z8 / global coastline snap)
 */
export async function probeRealDemWater(lat, lon, { fetchImpl = null, zoom = 10, timeoutMs = 6000 } = {}) {
  const effectiveFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!effectiveFetch) return null;
  if (!fetchImpl && typeof createImageBitmap !== 'function') return null;

  const clampedLat = Math.max(-84.5, Math.min(84.5, lat));
  const wrappedLon = warpWrapLon(lon);
  const nTiles = 2 ** zoom;
  const fx = ((wrappedLon + 180) / 360) * nTiles;
  const rLat = clampedLat * WARP_DEG_TO_RAD;
  const fy = ((1 - Math.log(Math.tan(rLat) + 1 / Math.cos(rLat)) / Math.PI) / 2) * nTiles;
  const tx0 = Math.floor(fx - 0.5);
  const ty0 = Math.max(0, Math.min(nTiles - 2, Math.floor(fy - 0.5)));
  const w = 512, h = 512;

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const reqs = [];
    for (let ty = ty0; ty <= ty0 + 1; ty++) {
      for (let tx = tx0; tx <= tx0 + 1; tx++) {
        const wx = ((tx % nTiles) + nTiles) % nTiles;
        const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${zoom}/${wx}/${ty}.png`;
        reqs.push(
          warpLoadTerrariumTile(url, effectiveFetch, controller?.signal)
            .then((tile) => (tile ? { tx, ty, ...tile } : null))
            .catch(() => null)
        );
      }
    }
    const loaded = await Promise.all(reqs);
    if (!loaded.every(Boolean)) {
      for (const item of loaded) item?.bmp?.close?.();
      return null;
    }
    const rgba = warpRasterize2x2(loaded, tx0, ty0);
    const elev = warpDecodeTerrariumRgba(rgba, w * h);

    const cx = Math.max(4, Math.min(w - 5, Math.round((fx - tx0) * 256)));
    const cy = Math.max(4, Math.min(h - 5, Math.round((fy - ty0) * 256)));
    const centerElev = elev[cy * w + cx];
    const metresPerPx = (40075016.686 * Math.max(0.1, Math.cos(rLat))) / (nTiles * 256);

    // Inspect local ~14 km radius around the requested point AND search full Z10 window for true sea shoreline.
    const localRadPx = Math.max(10, Math.min(140, Math.round(14000 / Math.max(20, metresPerPx))));
    const localTileHalfPx = Math.max(8, Math.min(80, Math.round(4096 / Math.max(20, metresPerPx))));

    let localLand = 0, localWater = 0;
    let tileLand = 0, tileWater = 0;
    let sumLocalWaterDx = 0, sumLocalWaterDz = 0;
    let sumLocalLandDx = 0, sumLocalLandDz = 0;

    for (let py = Math.max(4, cy - localRadPx); py <= Math.min(h - 5, cy + localRadPx); py++) {
      const dy = py - cy;
      for (let px = Math.max(4, cx - localRadPx); px <= Math.min(w - 5, cx + localRadPx); px++) {
        const dx = px - cx;
        const e = elev[py * w + px];
        const inInnerTile = Math.abs(dx) <= localTileHalfPx && Math.abs(dy) <= localTileHalfPx;
        if (e > 0.35) {
          localLand++;
          if (inInnerTile) {
            tileLand++;
            sumLocalLandDx += dx;
            sumLocalLandDz += dy;
          }
        } else if (e <= 0.05) {
          localWater++;
          if (inInnerTile) {
            tileWater++;
            sumLocalWaterDx += dx;
            sumLocalWaterDz += dy;
          }
        }
      }
    }

    const tileTotal = Math.max(1, tileLand + tileWater);
    const tileLandRatio = tileLand / tileTotal;

    // Pure open ocean: zero land within 14 km and sea-level at center
    if (localLand === 0 && centerElev <= 0.15) {
      return { kind: 'ocean', centerElev, latitude: clampedLat, longitude: wrappedLon };
    }

    // Find nearest open-water-facing shoreline pixel in the full 512x512 Z10 window
    let bestPx = -1, bestPy = -1, bestDist2 = Infinity;
    let bestWaterDirX = 0, bestWaterDirY = 0;
    const dirs = [
      [-1, 0], [1, 0], [0, -1], [0, 1],
      [-1, -1], [1, -1], [-1, 1], [1, 1],
    ];
    for (let py = 5; py < h - 5; py++) {
      for (let px = 5; px < w - 5; px++) {
        const e = elev[py * w + px];
        if (e <= 0.35 || e > 450) continue;
        // Require adjacent sea-level water AND sustained open water 3-4 px (~500 m) seaward
        let wdx = 0, wdy = 0, seaHits = 0;
        for (const [ox, oy] of dirs) {
          if (
            elev[(py + oy) * w + (px + ox)] <= 0.05 &&
            elev[(py + oy * 3) * w + (px + ox * 3)] <= 0.05 &&
            elev[(py + oy * 4) * w + (px + ox * 4)] <= 0.05
          ) {
            wdx += ox;
            wdy += oy;
            seaHits++;
          }
        }
        if (seaHits === 0) continue;
        const dx = px - cx;
        const dy = py - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist2) {
          bestDist2 = d2;
          bestPx = px;
          bestPy = py;
          bestWaterDirX = wdx;
          bestWaterDirY = wdy;
        }
      }
    }

    if (bestPx < 0) {
      // No open sea shoreline in the entire Z10 (~76 km) window
      if (centerElev > 0.35 || localLand > localWater) {
        return { kind: 'inland', centerElev, latitude: clampedLat, longitude: wrappedLon };
      }
      return { kind: 'ocean', centerElev, latitude: clampedLat, longitude: wrappedLon };
    }

    const shoreTileX = tx0 + (bestPx + 0.5) / 256;
    const shoreTileY = ty0 + (bestPy + 0.5) / 256;
    const shoreLon = warpWrapLon((shoreTileX / nTiles) * 360 - 180);
    const nMerc = Math.PI - (2 * Math.PI * shoreTileY) / nTiles;
    const shoreLat = Math.atan(0.5 * (Math.exp(nMerc) - Math.exp(-nMerc))) * WARP_RAD_TO_DEG;
    const shoreDistKm = Math.sqrt(bestDist2) * metresPerPx / 1000;

    // Bearing from water -> land (shoreBearing): opposite of (bestWaterDirX, bestWaterDirY) in (East, South)
    let shoreBearing = undefined;
    if (tileLand > 20 && tileWater > 20 && tileLandRatio >= 0.04 && tileLandRatio <= 0.90) {
      const ldx = sumLocalLandDx / tileLand - sumLocalWaterDx / tileWater;
      const ldz = sumLocalLandDz / tileLand - sumLocalWaterDz / tileWater;
      if (Math.hypot(ldx, ldz) > 0.5) {
        shoreBearing = Math.round(((Math.atan2(ldx, -ldz) * WARP_RAD_TO_DEG) % 360 + 360) % 360);
      }
    }
    if (shoreBearing === undefined && (bestWaterDirX !== 0 || bestWaterDirY !== 0)) {
      shoreBearing = Math.round(((Math.atan2(-bestWaterDirX, bestWaterDirY) * WARP_RAD_TO_DEG) % 360 + 360) % 360);
    }

    // If the user's coordinate already sits in a well-balanced 8 km coastal tile (both real land and real sea water),
    // keep the anchor centered close to what they asked for; otherwise anchor right at the snapped shoreline so the
    // 8.192 km terrain grid holds abundant deep navigable water for safeLandfallStart.
    const keepExactCenter = tileLandRatio >= 0.04 && tileLandRatio <= 0.88 && shoreDistKm <= 2.4;
    return {
      kind: 'coast',
      centerElev,
      latitude: Number((keepExactCenter ? clampedLat : shoreLat).toFixed(4)),
      longitude: Number((keepExactCenter ? wrappedLon : shoreLon).toFixed(4)),
      shoreBearing,
      shoreDistKm,
      snappedFromInland: !keepExactCenter && centerElev > 0.5 && shoreDistKm > 1.2,
    };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Guarantee that any target (preset, place, or arbitrary lat/lon) resolves to an on-water warp destination.
 * Returns:
 *   {
 *     mode: 'preset' | 'coast' | 'ocean',
 *     name, subtitle, latitude, longitude,
 *     regionId?, year?, shoreBearing?,
 *     snappedFromInland: boolean,
 *     movedKm: number,
 *     originalLatitude, originalLongitude,
 *     note: string,
 *   }
 */
export async function resolveWaterWarpTarget(
  target,
  { fetchImpl = null, rings = null, onStatus = null, year = undefined } = {}
) {
  const effectiveFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const origLat = Number(target.latitude);
  const origLon = warpWrapLon(Number(target.longitude));
  const name = target.name || formatWarpLatLon(origLat, origLon);
  const subtitle = target.subtitle || '';

  // 1. Explicit open-ocean destination (e.g. Sargasso Sea, Point Nemo, Drake Passage)
  if (target.kind === 'ocean') {
    return {
      mode: 'ocean',
      name,
      subtitle,
      latitude: Number(origLat.toFixed(4)),
      longitude: Number(origLon.toFixed(4)),
      originalLatitude: origLat,
      originalLongitude: origLon,
      snappedFromInland: false,
      movedKm: 0,
      note: `Warping to open ocean at ${formatWarpLatLon(origLat, origLon)}…`,
    };
  }

  // 2. Explicit curated Waterworld port/island preset (preserves baked 1550 boards & verified harbor water)
  if (target.regionId) {
    return {
      mode: 'preset',
      regionId: target.regionId,
      name,
      subtitle,
      latitude: Number(origLat.toFixed(4)),
      longitude: Number(origLon.toFixed(4)),
      year: target.year ?? year,
      shoreBearing: target.shoreBearing,
      originalLatitude: origLat,
      originalLongitude: origLon,
      snappedFromInland: false,
      movedKm: 0,
      note: `Warping to ${name} (harbor water)…`,
    };
  }

  // 3. Coordinate very close to Saba's curated LiDAR island
  if (warpGreatCircleKm(origLat, origLon, ISLAND.latitude, ISLAND.longitude) <= 4.5) {
    return {
      mode: 'preset',
      regionId: 'saba',
      name: 'Saba · Wells Bay',
      subtitle: 'Lesser Antilles',
      latitude: ISLAND.latitude,
      longitude: ISLAND.longitude,
      originalLatitude: origLat,
      originalLongitude: origLon,
      snappedFromInland: false,
      movedKm: 0,
      note: 'Warping to Saba · Wells Bay…',
    };
  }

  // 4. Probe real-world Terrarium DEM (Z10) to verify water vs coast vs inland
  onStatus?.(`Checking coastline & water near ${name}…`);
  const demProbe = await probeRealDemWater(origLat, origLon, { fetchImpl: effectiveFetch });
  const loadedRings = rings || (await loadWarpCoastlineRings(effectiveFetch));

  if (demProbe?.kind === 'ocean') {
    // Guard against below-sea-level inland basins (Death Valley, Caspian depression, polders)
    const insideLand = loadedRings ? pointInLandRings(origLat, origLon, loadedRings) : false;
    if (!insideLand) {
      return {
        mode: 'ocean',
        name,
        subtitle,
        latitude: Number(origLat.toFixed(4)),
        longitude: Number(origLon.toFixed(4)),
        originalLatitude: origLat,
        originalLongitude: origLon,
        snappedFromInland: false,
        movedKm: 0,
        note: `Warping to open ocean at ${formatWarpLatLon(origLat, origLon)}…`,
      };
    }
  }

  if (demProbe?.kind === 'coast') {
    const movedKm = warpGreatCircleKm(origLat, origLon, demProbe.latitude, demProbe.longitude);
    const note = demProbe.snappedFromInland
      ? `${name} is slightly inland — placing ship on coastal water (${formatWarpLatLon(demProbe.latitude, demProbe.longitude)})…`
      : `Warping to coastal water at ${name} (${formatWarpLatLon(demProbe.latitude, demProbe.longitude)})…`;
    return {
      mode: 'coast',
      name,
      subtitle,
      latitude: demProbe.latitude,
      longitude: demProbe.longitude,
      shoreBearing: target.shoreBearing ?? demProbe.shoreBearing,
      year: target.year ?? year,
      originalLatitude: origLat,
      originalLongitude: origLon,
      snappedFromInland: Boolean(demProbe.snappedFromInland),
      movedKm: Number(movedKm.toFixed(1)),
      note,
    };
  }

  // 5. Inland (either confirmed by Z10 DEM or offline rings check) -> snap to nearest real ocean coastline
  let snapped = null;
  if (demProbe?.kind === 'inland') {
    onStatus?.(`${name} is inland — finding nearest navigable sea coast…`);
    // Pass _triedWest = true so real Asian/African coordinates are never flipped to the Americas
    snapped = await findNearestCoastlineInRealDEM(origLat, origLon, effectiveFetch, true);
    if (!snapped && loadedRings) {
      const ringSnap = snapCoordinateToCoastlineRings(origLat, origLon, loadedRings, Infinity);
      if (ringSnap) {
        const refined = await findNearestCoastlineInRealDEM(ringSnap.latitude, ringSnap.longitude, effectiveFetch, true);
        snapped = refined || ringSnap;
      }
    }
    if (snapped) {
      const movedKm = warpGreatCircleKm(origLat, origLon, snapped.latitude, snapped.longitude);
      return {
        mode: 'coast',
        name,
        subtitle,
        latitude: Number(snapped.latitude.toFixed(4)),
        longitude: Number(snapped.longitude.toFixed(4)),
        shoreBearing: snapped.shoreBearing ?? target.shoreBearing,
        year: target.year ?? year,
        originalLatitude: origLat,
        originalLongitude: origLon,
        snappedFromInland: true,
        movedKm: Number(movedKm.toFixed(1)),
        note: `${name} is inland (~${Math.round(movedKm)} km from sea) — warping to nearest coast on water (${formatWarpLatLon(snapped.latitude, snapped.longitude)})…`,
      };
    }
  }

  // 6. Offline / DEM-unavailable fallback using Natural Earth coastline rings
  if (loadedRings) {
    const onLand = pointInLandRings(origLat, origLon, loadedRings);
    if (onLand) {
      const ringSnap = snapCoordinateToCoastlineRings(origLat, origLon, loadedRings, Infinity);
      if (ringSnap) {
        const movedKm = warpGreatCircleKm(origLat, origLon, ringSnap.latitude, ringSnap.longitude);
        return {
          mode: 'coast',
          name,
          subtitle,
          latitude: Number(ringSnap.latitude.toFixed(4)),
          longitude: Number(ringSnap.longitude.toFixed(4)),
          shoreBearing: target.shoreBearing,
          year: target.year ?? year,
          originalLatitude: origLat,
          originalLongitude: origLon,
          snappedFromInland: movedKm > 1.5,
          movedKm: Number(movedKm.toFixed(1)),
          note: movedKm > 15
            ? `${name} is inland — warping to nearest coast on water (${formatWarpLatLon(ringSnap.latitude, ringSnap.longitude)})…`
            : `Warping to coastal water at ${name}…`,
        };
      }
    } else {
      const near = snapCoordinateToCoastlineRings(origLat, origLon, loadedRings, 0.35);
      if (!near) {
        return {
          mode: 'ocean',
          name,
          subtitle,
          latitude: Number(origLat.toFixed(4)),
          longitude: Number(origLon.toFixed(4)),
          originalLatitude: origLat,
          originalLongitude: origLon,
          snappedFromInland: false,
          movedKm: 0,
          note: `Warping to open ocean at ${formatWarpLatLon(origLat, origLon)}…`,
        };
      }
    }
  }

  // Final safe coastal fallback
  return {
    mode: 'coast',
    name,
    subtitle,
    latitude: Number(origLat.toFixed(4)),
    longitude: Number(origLon.toFixed(4)),
    shoreBearing: target.shoreBearing,
    year: target.year ?? year,
    originalLatitude: origLat,
    originalLongitude: origLon,
    snappedFromInland: false,
    movedKm: 0,
    note: `Warping to ${name} (${formatWarpLatLon(origLat, origLon)})…`,
  };
}

/**
 * Full end-to-end query resolver: raw user string -> coordinate OR local place OR online geocode -> guaranteed water target.
 */
export async function resolveWarpQuery(
  rawQuery,
  { fetchImpl = null, rings = null, year = undefined, onStatus = null, selectedCandidate = null } = {}
) {
  if (selectedCandidate) {
    return resolveWaterWarpTarget(selectedCandidate, { fetchImpl, rings, year, onStatus });
  }
  const q = String(rawQuery ?? '').trim();
  if (!q) throw new Error('Enter a place name or latitude, longitude.');

  // 1. Direct coordinate parse
  const parsed = parseLatLon(q);
  if (parsed?.error) throw new Error(parsed.error);
  if (parsed) {
    return resolveWaterWarpTarget(
      {
        name: parsed.formatted,
        latitude: parsed.latitude,
        longitude: parsed.longitude,
        kind: 'coord',
      },
      { fetchImpl, rings, year, onStatus }
    );
  }

  // 2. Strong local gazetteer match (exact name/alias match, or strong prefix match when query has no comma)
  const localMatches = searchLocalPlaces(q, 5);
  const topLocal = localMatches[0];
  if (topLocal && (topLocal.matchScore >= 900 || (!/,/.test(q) && topLocal.matchScore >= 820))) {
    return resolveWaterWarpTarget(topLocal, { fetchImpl, rings, year, onStatus });
  }

  // 3. Online global geocoder
  onStatus?.(`Searching the globe for “${q}”…`);
  const online = await geocodePlaceOnline(q, { fetchImpl, limit: 5 });
  if (online.length > 0) {
    // If an online result lands right on a curated Waterworld preset (e.g. "Lisbon, Portugal" or "Havana, Cuba"),
    // prefer the curated port so baked 1550 boards & landmarks are preserved.
    const best = online[0];
    const catalog = buildWarpGazetteer();
    const nearbyPreset = catalog.find(
      (c) => c.regionId && warpGreatCircleKm(best.latitude, best.longitude, c.latitude, c.longitude) <= 12
    );
    if (nearbyPreset) {
      return resolveWaterWarpTarget(nearbyPreset, { fetchImpl, rings, year, onStatus });
    }
    return resolveWaterWarpTarget(best, { fetchImpl, rings, year, onStatus });
  }

  // 4. Fallback to fuzzy local match if online geocoder was unavailable or returned empty
  if (topLocal) {
    return resolveWaterWarpTarget(topLocal, { fetchImpl, rings, year, onStatus });
  }

  throw new Error(`Could not locate “${q}”. Try a city, bay, island, or lat, lon (e.g. 43.836, -69.514).`);
}

const WARP_STRIP_PARAMS = [
  'ocean', 'landfall', 'region', 'regionName', 'shoreBearing',
  'lat', 'lon', 'latitude', 'longitude', 'drLat', 'drLon',
  'cam', 'boatX', 'boatZ', 'boatHeading', 'boatRudder', 'boatSpeed',
  'boatLength', 'boatBeam', 'boatEye',
  'sailFore', 'sailMain', 'sailMizzen', 'canvas', 'course', 'autopilot', 'warp', 'day',
  'rowingEffort', 'rowingTurn',
  'state', 'scenarioPreset', 'fleet', 'follower', 'broadside', 'broadsideSide',
  'gunsReady', 'ammo', 'sovereignPolity', 'continue', 'pilotArrived', 'reset', 'newVoyage',
  'astroDate', 'astroLat', 'astroLon', 'swellDir', 'swellHs', 'swellLength', 'swellSpread', 'windSpeed', 'windDir',
];

export function buildWarpURL(
  href,
  resolved,
  { stage = 'coast', weather = 'clear', year = undefined, protectSavedCareer = false } = {}
) {
  const effectiveYear = resolved.year ?? year;
  // Strip stale dock/voyage/sail overrides first so warping away from a moored dock starts cleanly under sail.
  const baseUrl = new URL(href);
  for (const k of WARP_STRIP_PARAMS) baseUrl.searchParams.delete(k);
  let url;

  if (resolved.mode === 'ocean') {
    url = baseUrl;
    url.searchParams.set('ocean', '1');
    url.searchParams.set('lat', String(resolved.latitude));
    url.searchParams.set('lon', String(resolved.longitude));
    url.searchParams.set('view', 'boat');
    url.searchParams.set('boat', '1');
    url.searchParams.set('weather', weather || 'clear');
    if (resolved.name && !/°\s*[NS],/.test(resolved.name)) {
      url.searchParams.set('regionName', resolved.name);
    }
  } else if (resolved.mode === 'preset' && resolved.regionId === 'saba') {
    const sabaStage = stage === 'dock' ? 'coast' : (stage || 'coast');
    url = landfallStageURL(baseUrl.href, sabaStage, weather || 'clear');
    for (const k of ['region', 'regionName', 'shoreBearing', 'lat', 'lon', 'latitude', 'longitude', 'drLat', 'drLon']) {
      url.searchParams.delete(k);
    }
  } else if (resolved.mode === 'preset' && resolved.regionId) {
    const presetStage = stage === 'dock' ? 'coast' : (stage || 'coast');
    url = coastalRegionStageURL(baseUrl.href, resolved.regionId, presetStage, weather || 'clear', effectiveYear);
    url.searchParams.delete('regionName');
    url.searchParams.delete('shoreBearing');
  } else {
    const coastStage = stage === 'dock' ? 'coast' : (stage || 'coast');
    url = coastalRegionStageURL(
      baseUrl.href,
      {
        latitude: resolved.latitude,
        longitude: resolved.longitude,
        ...(Number.isFinite(resolved.shoreBearing) ? { shoreBearing: resolved.shoreBearing } : {}),
        ...(effectiveYear !== undefined ? { year: effectiveYear } : {}),
      },
      coastStage,
      weather || 'clear',
      effectiveYear
    );
    if (resolved.name && !/°\s*[NS],/.test(resolved.name)) {
      url.searchParams.set('regionName', resolved.name);
    } else {
      url.searchParams.delete('regionName');
    }
    if (Number.isFinite(resolved.shoreBearing)) {
      url.searchParams.set('shoreBearing', String(Math.round(resolved.shoreBearing)));
    } else {
      url.searchParams.delete('shoreBearing');
    }
  }

  if (protectSavedCareer) {
    url.searchParams.set('newVoyage', '1');
  }
  return url;
}

// -----------------------------------------------------------------------------
// Reusable Warp Box & Top-Dock Quick-Warp Popover UI
// -----------------------------------------------------------------------------

const WARP_QUICK_CHIPS = Object.freeze([
  { label: 'Lisbon', query: 'Lisbon' },
  { label: 'Pemaquid Point', query: 'Pemaquid Point' },
  { label: 'Venice', query: 'Venice' },
  { label: 'Bay of Fundy', query: 'Burntcoat Head' },
  { label: 'Saba', query: 'Saba' },
  { label: 'Milford Sound', query: 'Milford Sound' },
  { label: 'Mid-Atlantic', query: '30.0, -40.0' },
]);

/**
 * Mounts a unified Place-Name / Lat-Lon Water Warp input + live autocomplete + status bar inside `container`.
 */
export function mountWarpBox(container, {
  idPrefix = 'warp',
  placeholder = 'Place name or lat, lon (e.g. Venice, 43.836, -69.514)',
  showQuickChips = false,
  isAllowed = () => isFreeWarpAllowed({ search: typeof location !== 'undefined' ? location.search : '' }),
  getYear = () => undefined,
  getWeather = () => 'clear',
  getStage = () => 'coast',
  shouldProtectSavedCareer = () => false,
  onNavigate = (url) => location.assign(url.href),
  onCoordinatePreview = null,
} = {}) {
  const locked = !isAllowed();
  const root = document.createElement('div');
  root.className = 'warp-box';
  root.innerHTML = `
    <form class="warp-form" autocomplete="off">
      <input
        id="${idPrefix}-query"
        class="warp-input"
        type="search"
        placeholder="${placeholder}"
        aria-label="Place name or latitude, longitude"
        autocomplete="off"
        spellcheck="false"
        ${locked ? 'disabled' : ''}
      />
      <button type="submit" id="${idPrefix}-submit" class="warp-submit" ${locked ? 'disabled' : ''}>Warp</button>
    </form>
    <div id="${idPrefix}-suggestions" class="warp-suggestions" role="listbox" hidden></div>
    ${showQuickChips ? `<div class="warp-chips" aria-label="Quick destinations"></div>` : ''}
    <div id="${idPrefix}-status" class="warp-status" role="status" aria-live="polite">${locked ? 'Free warp is locked during this game.' : ''}</div>
  `;
  container.append(root);

  const form = root.querySelector('.warp-form');
  const input = root.querySelector('.warp-input');
  const submitBtn = root.querySelector('.warp-submit');
  const listEl = root.querySelector('.warp-suggestions');
  const statusEl = root.querySelector('.warp-status');
  const chipsEl = root.querySelector('.warp-chips');

  let currentOptions = [];
  let activeIdx = -1;
  let busy = false;

  const setStatus = (msg, kind = '') => {
    statusEl.textContent = msg || '';
    statusEl.dataset.kind = kind;
  };

  const hideList = () => {
    listEl.hidden = true;
    listEl.innerHTML = '';
    currentOptions = [];
    activeIdx = -1;
  };

  const updateActiveRow = () => {
    const rows = listEl.querySelectorAll('.warp-option');
    rows.forEach((row, idx) => {
      row.setAttribute('aria-selected', String(idx === activeIdx));
    });
  };

  const executeWarp = async (rawQuery, selectedCandidate = null) => {
    if (busy) return;
    if (!isAllowed()) {
      setStatus('Free warp is locked while this game is active.', 'error');
      return;
    }
    busy = true;
    input.disabled = true;
    submitBtn.disabled = true;
    hideList();
    try {
      const resolved = await resolveWarpQuery(rawQuery, {
        selectedCandidate,
        year: getYear(),
        onStatus: (msg) => setStatus(msg, 'busy'),
      });
      setStatus(resolved.note || `Warping to ${resolved.name}…`, 'ok');
      if (onCoordinatePreview) onCoordinatePreview(resolved.latitude, resolved.longitude);
      const url = buildWarpURL(location.href, resolved, {
        stage: getStage(),
        weather: getWeather(),
        year: getYear(),
        protectSavedCareer: Boolean(shouldProtectSavedCareer()),
      });
      onNavigate(url, resolved);
    } catch (err) {
      setStatus(err?.message || 'Could not resolve that destination.', 'error');
      busy = false;
      input.disabled = !isAllowed();
      submitBtn.disabled = !isAllowed();
      input.focus();
    }
  };

  const renderSuggestions = () => {
    const q = input.value.trim();
    if (!q || locked || busy) {
      hideList();
      return;
    }
    const parsed = parseLatLon(q);
    const items = [];
    if (parsed && !parsed.error) {
      items.push({
        kind: 'coord',
        name: parsed.formatted,
        subtitle: 'Direct coordinate · lands on water',
        latitude: parsed.latitude,
        longitude: parsed.longitude,
        badge: 'Lat/Lon',
      });
    } else if (!parsed) {
      const locals = searchLocalPlaces(q, 6);
      for (const loc of locals) items.push(loc);
      items.push({
        kind: 'geocode-action',
        name: `Search world for “${q}”`,
        subtitle: 'Global place lookup · snaps to navigable water',
        rawQuery: q,
        badge: 'Globe',
      });
    }

    if (!items.length) {
      hideList();
      return;
    }
    currentOptions = items;
    activeIdx = -1;
    listEl.innerHTML = '';
    items.forEach((opt, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'warp-option';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', 'false');
      const coordsText = Number.isFinite(opt.latitude) && Number.isFinite(opt.longitude)
        ? formatWarpLatLon(opt.latitude, opt.longitude, 2)
        : '';
      btn.innerHTML = `
        <span class="warp-opt-main">
          <strong></strong>
          <small></small>
        </span>
        <span class="warp-opt-meta">
          <span class="warp-opt-badge"></span>
          <span class="warp-opt-coords"></span>
        </span>
      `;
      btn.querySelector('strong').textContent = opt.name;
      btn.querySelector('small').textContent = opt.subtitle || '';
      btn.querySelector('.warp-opt-badge').textContent = opt.badge || '';
      btn.querySelector('.warp-opt-coords').textContent = coordsText;
      btn.addEventListener('mousedown', (ev) => {
        // Prevent input blur before click registers
        ev.preventDefault();
      });
      btn.addEventListener('click', () => {
        if (opt.kind === 'geocode-action') {
          executeWarp(opt.rawQuery, null);
        } else {
          input.value = opt.name;
          executeWarp(opt.name, opt);
        }
      });
      btn.addEventListener('mouseenter', () => {
        activeIdx = idx;
        updateActiveRow();
      });
      listEl.append(btn);
    });
    listEl.hidden = false;
  };

  if (chipsEl && !locked) {
    for (const chip of WARP_QUICK_CHIPS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'warp-chip';
      b.textContent = chip.label;
      b.onclick = () => {
        input.value = chip.query;
        executeWarp(chip.query);
      };
      chipsEl.append(b);
    }
  }

  input.addEventListener('input', () => {
    setStatus('');
    renderSuggestions();
  });
  input.addEventListener('focus', () => {
    if (input.value.trim()) renderSuggestions();
  });
  input.addEventListener('keydown', (e) => {
    if (listEl.hidden || !currentOptions.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % currentOptions.length;
      updateActiveRow();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + currentOptions.length) % currentOptions.length;
      updateActiveRow();
    } else if (e.key === 'Escape') {
      hideList();
    }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (activeIdx >= 0 && currentOptions[activeIdx]) {
      const chosen = currentOptions[activeIdx];
      if (chosen.kind === 'geocode-action') {
        executeWarp(chosen.rawQuery, null);
      } else {
        executeWarp(chosen.name, chosen);
      }
      return;
    }
    executeWarp(input.value);
  });

  const refreshLockState = () => {
    const allowed = isAllowed();
    input.disabled = busy || !allowed;
    submitBtn.disabled = busy || !allowed;
    if (!allowed) {
      hideList();
      if (chipsEl) chipsEl.hidden = true;
      setStatus('Free warp is locked during this game.', '');
    } else if (chipsEl) {
      chipsEl.hidden = false;
    }
  };

  return {
    root,
    input,
    executeWarp,
    hideList,
    refreshLockState,
    focus: () => { if (!input.disabled) { input.focus(); input.select(); } },
  };
}

/**
 * Top-dock Quick-Warp button + floating glassmorphic popover.
 */
export function createWarpPanelUI({
  dock,
  beforeEl = null,
  iconFn = null,
  isAllowed = () => isFreeWarpAllowed({ search: typeof location !== 'undefined' ? location.search : '' }),
  getCurrentGeo = () => null,
  getYear = () => undefined,
  getWeather = () => 'clear',
  getStage = () => 'coast',
  shouldProtectSavedCareer = () => false,
  onOpen = () => {},
  onNavigate = (url) => location.assign(url.href),
} = {}) {
  const button = document.createElement('button');
  button.id = 'warp-button';
  button.textContent = 'Warp';
  if (iconFn) {
    iconFn(button, 'warp', 'Warp to place or lat/lon (L)');
  } else {
    button.type = 'button';
    button.title = 'Warp to place or lat/lon (L)';
    button.setAttribute('aria-label', 'Warp to place or lat/lon (L)');
  }
  button.setAttribute('aria-controls', 'warp-panel');
  button.setAttribute('aria-expanded', 'false');

  const panel = document.createElement('section');
  panel.id = 'warp-panel';
  panel.hidden = true;
  panel.setAttribute('aria-labelledby', 'warp-panel-title');
  panel.innerHTML = `
    <div class="panel-header">
      <div style="display:flex;align-items:center;gap:7px">
        <strong id="warp-panel-title">Warp to Water</strong>
        <span class="warp-badge-pill">Free Explore</span>
      </div>
      <button type="button" class="icon-button warp-close" aria-label="Hide warp" title="Hide warp">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
      </button>
    </div>
    <div class="panel-body">
      <p class="warp-help">Enter any place name or lat, lon anywhere on Earth. Your vessel always spawns on navigable water.</p>
      <div class="warp-box-slot"></div>
      <p class="warp-here" id="warp-current-pos"></p>
    </div>
  `;

  const box = mountWarpBox(panel.querySelector('.warp-box-slot'), {
    idPrefix: 'quick-warp',
    showQuickChips: true,
    isAllowed,
    getYear,
    getWeather,
    getStage,
    shouldProtectSavedCareer,
    onNavigate,
  });

  const posEl = panel.querySelector('#warp-current-pos');
  const updatePos = () => {
    const geo = getCurrentGeo?.();
    if (geo && Number.isFinite(geo.latitude) && Number.isFinite(geo.longitude)) {
      const label = geo.name ? `${geo.name} · ` : '';
      posEl.textContent = `Current water: ${label}${formatWarpLatLon(geo.latitude, geo.longitude)}`;
    } else {
      posEl.textContent = '';
    }
  };

  const setOpen = (open) => {
    if (open && !isAllowed()) return;
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('warp-open', open);
    if (open) {
      onOpen();
      if (document.pointerLockElement) document.exitPointerLock();
      box.refreshLockState();
      updatePos();
      box.focus();
    } else {
      box.hideList();
    }
  };

  button.onclick = () => setOpen(panel.hidden);
  panel.querySelector('.warp-close').onclick = () => {
    setOpen(false);
    button.focus();
  };

  const syncVisibility = () => {
    const allowed = isAllowed();
    button.hidden = !allowed;
    if (!allowed && !panel.hidden) setOpen(false);
    box.refreshLockState();
  };
  syncVisibility();

  if (dock) {
    if (beforeEl && beforeEl.parentNode === dock) dock.insertBefore(button, beforeEl);
    else dock.append(button);
  }
  document.body.append(panel);

  return {
    button,
    panel,
    box,
    open: () => setOpen(true),
    close: () => setOpen(false),
    toggle: () => setOpen(panel.hidden),
    isOpen: () => !panel.hidden,
    syncVisibility,
    warpTo: (query) => box.executeWarp(query),
  };
}
