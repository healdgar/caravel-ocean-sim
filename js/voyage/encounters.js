// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
//
// Open-ocean encounter director (1550 era):
// - Whale sightings that trigger the live 3D humpback whale system (`marineLife`)
//   with masthead lookout callouts.
// - Strange-sail sightings (Spanish Flota merchantmen, Portuguese Carreira da
//   Índia naus, French corsairs of Dieppe/La Rochelle, Basque whalers, and
//   distressed caravels) with interactive tactical orders via `raiseInterrupt`:
//     • Bear away to avoid
//     • Hold course
//     • Close to hail (compare dead reckoning, news, provisions)
//     • Clear for action (spawn/position live 3D ship encounter at 1× On deck)

import { compassPointName, relativeBearingCall, formatLatitude, formatLongitude } from './compass.js';
import { addLog, addMark, raiseInterrupt, interruptHoldsTheDeck } from './passage.js';
import { mulberry32 } from './ocean-climate.js';
import { resolveIndigenousCultureRegion } from '../coastal-world.js';
import {
  applyIndigenousSupportAction,
  getActiveIndigenousSovereigntyState,
} from '../indigenous-sovereignty.js';

const encounterWrap360 = (d) => ((d % 360) + 360) % 360;
const ENCOUNTER_RAD = Math.PI / 180;

export function encounterDistanceNm(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * ENCOUNTER_RAD, p2 = lat2 * ENCOUNTER_RAD;
  const dp = (lat2 - lat1) * ENCOUNTER_RAD, dl = (lon2 - lon1) * ENCOUNTER_RAD;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(Math.max(0, a)))) * 3440.065;
}

export const ENCOUNTER_ARCHETYPES = Object.freeze([
  {
    id: 'spanish-merchant-nao',
    title: 'Spanish Merchant Nao',
    modelId: 'santa-maria',
    names: ['Nuestra Señora de la Concepción', 'San Juan Bautista', 'Santa María de Begoña', 'San Nicolás'],
    flag: 'Crown of Castile (Cross of Burgundy)',
    colors: 'castile',
    battleColors: 'castile',
    rig: 'three-masted nao',
    hostile: false,
    speedKts: 5.2,
    weight(lat, lon) {
      if (lat >= 8 && lat <= 38 && lon >= -92 && lon <= -10) return 1.4;
      return 0.45;
    },
  },
  {
    id: 'portuguese-carreira',
    title: 'Portuguese Caravel / Nau',
    modelId: 'nina',
    names: ['São Bento', 'Espírito Santo', 'Santa Cruz de Lisboa', 'São Pantaleão'],
    flag: 'Kingdom of Portugal (Order of Christ & Quinas)',
    colors: 'portugal',
    battleColors: 'portugal',
    rig: 'lateen caravela redonda',
    hostile: false,
    speedKts: 6.1,
    weight(lat, lon) {
      if (lat >= -36 && lat <= 42 && lon >= -48 && lon <= 25) return 1.35;
      return 0.5;
    },
  },
  {
    id: 'french-corsair',
    title: 'French Huguenot Corsair',
    modelId: 'pinta',
    names: ['Le Faucon de Dieppe', 'La Reine des Mers', 'La Salamandre', 'Le Cerf Volant'],
    flag: 'French privateer / Jolly Roger',
    colors: 'france',
    battleColors: 'jolly-roger',
    rig: 'weatherly flush-decked patache',
    hostile: true,
    disguisedChance: 0.45,
    speedKts: 7.4,
    weight(lat, lon) {
      if (lat >= 10 && lat <= 28 && lon >= -85 && lon <= -58) return 1.3;
      if (lat >= 34 && lat <= 50 && lon >= -32 && lon <= -2) return 1.1;
      return 0.4;
    },
  },
  {
    id: 'basque-whaler',
    title: 'Basque Whaling Nao',
    modelId: 'santa-maria',
    names: ['Santa Catalina de Pasajes', 'San Sebastián', 'María de Zumaya'],
    flag: 'Guipúzcoa / Señorío de Vizcaya',
    colors: 'basque',
    battleColors: 'basque',
    rig: 'stout Biscayan nao',
    hostile: false,
    speedKts: 4.8,
    weight(lat, lon) {
      if (lat >= 38 && lat <= 62 && lon >= -62 && lon <= -1) return 1.8;
      return 0.15;
    },
  },
  {
    id: 'distressed-caravel',
    title: 'Becalmed Caravel in Distress',
    modelId: 'nina',
    names: ['Santiago el Menor', 'Todos los Santos', 'Madre de Dios'],
    flag: 'Merchant caravel (sprung fore-topmast)',
    colors: 'portugal',
    battleColors: 'portugal',
    rig: 'two-masted caravel',
    hostile: false,
    distressed: true,
    speedKts: 2.5,
    weight(lat, lon) {
      const absLat = Math.abs(lat);
      if (absLat < 12 || (absLat > 24 && absLat < 33)) return 1.1;
      return 0.35;
    },
  },
  {
    id: 'english-sea-dog',
    title: 'English Race-Built Galleon / West Indiaman',
    modelId: 'pinta',
    names: ['Golden Hind', 'Revenge', 'Swiftsure', 'Constant Warwick', 'Royal Sovereign'],
    flag: 'Cross of St George / English Red Ensign',
    colors: 'england',
    battleColors: 'england',
    rig: 'race-built English galleon',
    hostile: false,
    minYear: 1577,
    speedKts: 6.8,
    weight(lat, lon, year = 1550) {
      if (year < 1577) return 0;
      if (lat >= 10 && lat <= 55 && lon >= -85 && lon <= 2) return year >= 1625 ? 1.45 : 0.95;
      return 0.35;
    },
  },
  {
    id: 'dutch-fluyt',
    title: 'Dutch VOC / WIC Fluyt',
    modelId: 'santa-maria',
    names: ['Duyfken', 'Halve Maen', 'Batavia', 'Zeven Provinciën', 'Gouden Leeuw'],
    flag: 'Dutch Statenvertaling / Prinsenvlag',
    colors: 'netherlands',
    battleColors: 'netherlands',
    rig: 'pear-hulled Dutch fluyt',
    hostile: false,
    minYear: 1595,
    speedKts: 6.0,
    weight(lat, lon, year = 1550) {
      if (year < 1595) return 0;
      if ((lat >= -36 && lat <= 56 && lon >= -76 && lon <= 25) || (lat >= -15 && lat <= 25 && lon >= 95 && lon <= 135)) {
        return year >= 1620 ? 1.4 : 0.9;
      }
      return 0.4;
    },
  },
  {
    id: 'buccaneer-sloop',
    title: 'Brethren of the Coast Buccaneer',
    modelId: 'pinta',
    names: ['Satisfaction', 'La Trompeuse', 'Oxford', "Bachelor's Delight", 'Cinque Ports'],
    flag: 'Brethren of the Coast / Bloody Flag',
    colors: 'france',
    battleColors: 'jolly-roger',
    rig: 'raking Jamaica sloop-of-war',
    hostile: true,
    minYear: 1625,
    disguisedChance: 0.5,
    speedKts: 8.2,
    weight(lat, lon, year = 1550) {
      if (year < 1625) return 0;
      if (lat >= 7 && lat <= 32 && lon >= -90 && lon <= -58) return year >= 1655 ? 2.1 : 1.35;
      if (lat >= -15 && lat <= 25 && lon >= -110 && lon <= -75 && year >= 1668) return 1.4; // South Sea buccaneers
      return 0.35;
    },
  },
  {
    id: 'colonial-raiding-armada',
    title: 'Colonial Slaver & Encomienda Raiding Nao',
    modelId: 'santa-maria',
    names: ['San Bartolomé de Indias', 'El Conquistador', 'Santiago de la Encomienda', 'Nuestra Señora de la Victoria'],
    flag: 'Colonial Raiding Squadron (Encomienda / Slaver)',
    colors: 'castile',
    battleColors: 'castile',
    rig: 'armed colonial raiding nao',
    hostile: true,
    colonialRaider: true,
    speedKts: 5.9,
    weight(lat, lon) {
      if (lat >= -34 && lat <= 48 && lon >= -98 && lon <= -34) return 0.95;
      return 0;
    },
  },
  {
    id: 'indigenous-war-canoe',
    title: 'Sovereign Indigenous Sea Piragua / Kanawa',
    modelId: 'taino-canoe',
    names: ['Guarionex', 'Caonabo', 'Anacaona', 'Madockawando', 'Uanambé'],
    flag: 'Sovereign Indigenous Confederacy (Wampum & Guanín Sun)',
    colors: 'indigenous-confederacy',
    battleColors: 'indigenous-confederacy',
    rig: 'ocean-going carved cedar/mahogany piragua under cotton sail',
    hostile: false,
    indigenousAlly: true,
    speedKts: 6.4,
    weight(lat, lon) {
      if (lat >= -34 && lat <= 48 && lon >= -98 && lon <= -34) return 0.75;
      return 0;
    },
  },
  {
    id: 'venetian-galley',
    title: 'Venetian Merchant Galley / Nave',
    modelId: 'ottoman-xebec',
    names: ['San Marco', 'Leone d’Oro', 'Santa Maria della Salute', 'Galea di Fiandra'],
    flag: 'Most Serene Republic of Venice (Banner of St. Mark)',
    colors: 'venice',
    battleColors: 'venice',
    rig: 'two-masted lateen Venetian merchant galley',
    hostile: false,
    speedKts: 6.6,
    weight(lat, lon) {
      if (lat >= 30 && lat <= 46 && lon >= -2 && lon <= 36) return 1.8;
      if (lat >= 35 && lat <= 51 && lon >= -12 && lon < -2) return 0.35;
      return 0;
    },
  },
  {
    id: 'ottoman-galley',
    title: 'Ottoman Imperial Kadırga Galley',
    modelId: 'ottoman-xebec',
    names: ['Kızıl Elma', 'Reis Piri', 'Hilal-ı Bahri', 'Fethiye'],
    flag: 'Sublime Ottoman Porte (Imperial Crescent Banner)',
    colors: 'ottoman',
    battleColors: 'ottoman',
    rig: 'twin-lateen Ottoman war galley',
    hostile: true,
    disguisedChance: 0.25,
    speedKts: 7.5,
    weight(lat, lon) {
      if (lat >= 30 && lat <= 43 && lon >= 10 && lon <= 38) return 1.75;
      if (lat >= 12 && lat <= 30 && lon >= 32 && lon <= 62) return 0.95; // Ottoman Red Sea / Persian Gulf squadron
      return 0;
    },
  },
  {
    id: 'barbary-xebec',
    title: 'Barbary Corsair Xebec / Galeota',
    modelId: 'ottoman-xebec',
    names: ['Al-Mansur of Salé', 'Reis Dragut’s Fusta', 'Qamar of Algiers', 'Bahr al-Maghrib'],
    flag: 'Barbary Regency Corsairs (Algiers & Salé)',
    colors: 'barbary',
    battleColors: 'barbary',
    rig: 'three-masted lateen Barbary xebec with sweeps',
    hostile: true,
    disguisedChance: 0.4,
    speedKts: 8.1,
    weight(lat, lon) {
      if (lat >= 27 && lat <= 41 && lon >= -22 && lon <= 16) return 1.65;
      return 0;
    },
  },
  {
    id: 'arab-swahili-dhow',
    title: 'Arab / Swahili Ocean-Going Baghlah Dhow',
    modelId: 'arab-dhow',
    names: ['Al-Fath of Hormuz', 'Nur al-Bahr', 'Mtepe of Kilwa', 'Suhar of Oman', 'Bahr al-Hind'],
    flag: 'Arabian Sea & Swahili Monsoon Traders',
    colors: 'arab-dhow',
    battleColors: 'arab-dhow',
    rig: 'twin-masted settee-rigged baghlah dhow',
    hostile: false,
    speedKts: 6.9,
    weight(lat, lon) {
      if (lat >= -22 && lat <= 28 && lon >= 32 && lon <= 78) return 2.4;
      return 0;
    },
  },
  {
    id: 'malabar-monsoon-merchant',
    title: 'Malabar / Gujarati Monsoon Vessel',
    modelId: 'arab-dhow',
    names: ['Kunjali’s Paroe', 'Ganj-i-Sawai', 'Surya of Diu', 'Samudri of Calicut'],
    flag: 'Sultanate of Gujarat & Malabar Maritime League',
    colors: 'gujarat',
    battleColors: 'gujarat',
    rig: 'lateen-rigged Gujarati kotia / Malabar paroe',
    hostile: false,
    speedKts: 6.5,
    weight(lat, lon) {
      if (lat >= 4 && lat <= 26 && lon >= 58 && lon <= 95) return 2.2;
      return 0;
    },
  },
  {
    id: 'east-asian-junk',
    title: 'East Asian Batten-Sail Junk / Malay Jong',
    modelId: 'asian-junk',
    names: ['Hai Long of Quanzhou', 'Laksamana Jong', 'Shuinsen Maru', 'Nanyang Fu-Chuan', 'Bintang Malaka'],
    flag: 'East & Southeast Asian Junk Fleet',
    colors: 'ming-japan',
    battleColors: 'ming-japan',
    rig: 'three-masted bamboo-battened lug-sail junk',
    hostile: false,
    speedKts: 6.3,
    weight(lat, lon) {
      if (lat >= -12 && lat <= 40 && lon >= 94 && lon <= 145) return 2.6;
      return 0;
    },
  },
]);

export function pickEncounterArchetype(lat, lon, rand = Math.random, year = 1550) {
  const simYear = Number.isFinite(Number(year)) ? Number(year) : 1550;
  let total = 0;
  const active = [];
  const weights = [];
  for (const a of ENCOUNTER_ARCHETYPES) {
    if (a.minYear && simYear < a.minYear) continue;
    const rawW = a.weight(lat, lon, simYear);
    if (rawW <= 0) continue;
    const w = Math.max(0.05, rawW);
    active.push(a);
    weights.push(w);
    total += w;
  }
  let r = rand() * total;
  for (let i = 0; i < active.length; i++) {
    r -= weights[i];
    if (r <= 0) return active[i];
  }
  return active[0] || ENCOUNTER_ARCHETYPES[0];
}

export function describeEncounterThroughSpyglass(enc, targetVessel = null) {
  if (!enc) return 'Horizon clear through the glass.';
  enc.spyglassInspected = true;
  if (enc.disguised) {
    enc.apparentHostile = enc.actuallyHostile;
  }
  const tb = targetVessel?.boat ?? targetVessel ?? null;
  const crewCount = targetVessel?.company?.members?.length ?? tb?.crewCompany?.members?.length ?? (enc.actuallyHostile ? 24 : 18);
  const hullPct = Math.round(((tb?.damage?.hullIntegrity ?? 1) || 1) * 100);
  const gunCount = tb?.gunnery?.guns?.length ?? 4;
  const archTitle = enc.archetype?.title || 'strange vessel';
  const archRig = enc.archetype?.rig || 'square-rigged';
  const bearing = enc.bearingPoint || 'dead ahead';
  const flag = enc.flag || 'unknown colours';
  const speedKts = enc.speedKts ?? 5;
  if (enc.disguised) {
    return `Through the brass spyglass from the crow's nest: "${enc.shipName}" (${archRig}, bearing ${bearing}) is a disguised ${archTitle}! Beneath her worn merchant canvas you spot ${gunCount} run-out cannon and ~${crewCount} corsairs in brown & black jerkins crouched along the bulwarks (${hullPct}% hull, making ~${speedKts} kts).`;
  }
  if (enc.actuallyHostile) {
    return `Through the spyglass from the crow's nest: "${enc.shipName}" — ${archTitle} (${archRig}, bearing ${bearing}). Flying ${flag}, ${gunCount} guns run out, ~${crewCount} hands in brown & black fighting gear on deck (${hullPct}% hull, ~${speedKts} kts).`;
  }
  if (enc.distressed) {
    return `Through the spyglass from the crow's nest: "${enc.shipName}" — ${archTitle} (${archRig}, bearing ${bearing}). Sprung fore-topmast, ~${crewCount} weary hands signalling from the quarterdeck (${hullPct}% hull, ~${speedKts} kts).`;
  }
  return `Through the spyglass from the crow's nest: "${enc.shipName}" — ${archTitle} (${archRig}, bearing ${bearing}). Flying ${flag}, ~${crewCount} hands at stations, ${gunCount} broadside pieces (${hullPct}% hull, ~${speedKts} kts).`;
}

const ENCOUNTER_DAY_MS = 86_400_000;

export const ENCOUNTER_ORIGIN_PORTS = Object.freeze({
  portugal: [
    { id: 'lisbon', name: 'Lisboa', lat: 38.707, lon: -9.136 },
    { id: 'porto', name: 'Porto', lat: 41.140, lon: -8.613 },
    { id: 'funchal', name: 'Funchal', lat: 32.641, lon: -16.908 },
    { id: 'ponta-delgada', name: 'Ponta Delgada', lat: 37.740, lon: -25.668 },
    { id: 'ribeira-grande', name: 'Ribeira Grande', lat: 14.916, lon: -23.605 },
  ],
  castile: [
    { id: 'seville', name: 'Sevilla', lat: 37.386, lon: -5.995 },
    { id: 'cadiz', name: 'Cádiz', lat: 36.530, lon: -6.295 },
    { id: 'santo-domingo', name: 'Santo Domingo', lat: 18.473, lon: -69.882 },
    { id: 'havana', name: 'La Habana', lat: 23.136, lon: -82.358 },
    { id: 'lisbon', name: 'Lisboa', lat: 38.707, lon: -9.136 },
  ],
  basque: [
    { id: 'pasajes', name: 'Pasajes', lat: 43.326, lon: -1.918 },
    { id: 'bordeaux', name: 'Bordeaux', lat: 44.841, lon: -0.569 },
    { id: 'lisbon', name: 'Lisboa', lat: 38.707, lon: -9.136 },
  ],
  france: [
    { id: 'dieppe', name: 'Dieppe', lat: 49.925, lon: 1.077 },
    { id: 'bordeaux', name: 'Bordeaux', lat: 44.841, lon: -0.569 },
  ],
  england: [
    { id: 'bristol', name: 'Bristol', lat: 51.453, lon: -2.597 },
    { id: 'plymouth', name: 'Plymouth', lat: 50.366, lon: -4.142 },
  ],
  netherlands: [
    { id: 'antwerp', name: 'Antwerp', lat: 51.221, lon: 4.400 },
    { id: 'amsterdam', name: 'Amsterdam', lat: 52.378, lon: 4.900 },
  ],
  venice: [
    { id: 'venice', name: 'Venezia', lat: 45.432, lon: 12.340 },
    { id: 'alexandria', name: 'Alexandria', lat: 31.200, lon: 29.900 },
  ],
  ottoman: [
    { id: 'istanbul', name: 'Constantinople · İstanbul', lat: 41.015, lon: 28.980 },
    { id: 'alexandria', name: 'Alexandria', lat: 31.200, lon: 29.900 },
    { id: 'algiers', name: 'Algiers', lat: 36.775, lon: 3.060 },
  ],
  barbary: [
    { id: 'algiers', name: 'Algiers', lat: 36.775, lon: 3.060 },
    { id: 'sale', name: 'Salé', lat: 34.033, lon: -6.830 },
    { id: 'tunis', name: 'Tunis', lat: 36.806, lon: 10.181 },
  ],
  'arab-dhow': [
    { id: 'hormuz', name: 'Hormuz', lat: 27.095, lon: 56.455 },
    { id: 'kilwa', name: 'Kilwa Kisiwani', lat: -8.960, lon: 39.505 },
    { id: 'mombasa', name: 'Mombasa', lat: -4.060, lon: 39.675 },
    { id: 'goa', name: 'Velha Goa', lat: 15.498, lon: 73.828 },
  ],
  gujarat: [
    { id: 'calicut', name: 'Calicut (Kozhikode)', lat: 11.250, lon: 75.770 },
    { id: 'goa', name: 'Velha Goa', lat: 15.498, lon: 73.828 },
    { id: 'hormuz', name: 'Hormuz', lat: 27.095, lon: 56.455 },
  ],
  'ming-japan': [
    { id: 'malacca', name: 'Malacca', lat: 2.193, lon: 102.249 },
    { id: 'macau', name: 'Macau', lat: 22.198, lon: 113.545 },
    { id: 'nagasaki', name: 'Nagasaki', lat: 32.750, lon: 129.867 },
    { id: 'manila', name: 'Manila', lat: 14.589, lon: 120.974 },
  ],
});

const ENCOUNTER_MASTERS = Object.freeze({
  portugal: ['Pero Álvares', 'Rui Gonçalves', 'Simão Lopes', 'Fernão Mendes', 'Gaspar Correia', 'Martim Afonso'],
  castile: ['Rodrigo de Triana', 'Alonso de Ojeda', 'Juan de la Cosa', 'Pedro de Arana', 'Sancho de Tovar'],
  basque: ['Joanes de Suhigaraychipi', 'Martín de Oyarzábal', 'Domingo de Echeveste'],
  france: ['Jean Ango', 'Pierre Crignon', 'Guillaume Le Testu'],
  england: ['John Hawkins', 'Christopher Newport', 'William Borough'],
  netherlands: ['Willem Janszoon', 'Cornelis de Houtman', 'Dirck Gerritsz'],
  venice: ['Marco Contarini', 'Alvise Mocenigo', 'Sebastiano Venier', 'Niccolò Zen'],
  ottoman: ['Turgut Reis', 'Piri Reis', 'Salih Reis', 'Murat Reis'],
  barbary: ['Kheireddin al-Jazairi', 'Yusuf al-Salawi', 'Hassan ibn Ali', 'Tariq al-Maghribi'],
  'arab-dhow': ['Ahmad ibn Majid', 'Sulayman al-Mahri', 'Ali ibn Hassan al-Kilwi', 'Rashid al-Omani'],
  gujarat: ['Kunjali Marakkar', 'Malik Ayaz', 'Ismail of Calicut', 'Narasimha of Diu'],
  'ming-japan': ['Wang Zhi', 'Lin Daoqian', 'Nakhoda Ahmad', 'Suetsugu Heizō', 'Zheng He-lin'],
});

export function pickEncounter({
  id = 'sail-1',
  lat = 36.2,
  lon = -11.4,
  headingDeg = 0,
  variation = 0,
  dateMs = Date.UTC(1550, 2, 15),
  rand = Math.random,
  archetype = null,
  originPort = null,
  destPort = null,
  transitDays = null,
  shipName: givenShipName = null,
  masterName: givenMasterName = null,
} = {}) {
  const voyageYear = Number.isFinite(dateMs) ? new Date(dateMs).getUTCFullYear() : 1550;
  const arch = archetype || pickEncounterArchetype(lat, lon, rand, voyageYear);
  const shipName = givenShipName || arch.names[Math.floor(rand() * arch.names.length)];
  const relSide = rand() < 0.5 ? -1 : 1;
  const relDeg = relSide * (15 + rand() * 65);
  const bearingDeg = encounterWrap360((headingDeg || 0) + relDeg);
  const compassBrg = encounterWrap360(bearingDeg - (variation || 0));
  const callout = relativeBearingCall(relDeg);
  const distNm = +(3.2 + rand() * 2.8).toFixed(1);
  const disguised = Boolean(arch.hostile && rand() < (arch.disguisedChance ?? 0));

  const nationKey = ENCOUNTER_ORIGIN_PORTS[arch.colors] ? arch.colors : 'portugal';
  const pool = ENCOUNTER_ORIGIN_PORTS[nationKey] || ENCOUNTER_ORIGIN_PORTS.portugal;
  const nearLisbon = Math.hypot(lat - 38.707, lon - (-9.136)) < 14;
  const fromPort = originPort
    ? { ...originPort }
    : (nearLisbon && (nationKey === 'portugal' || rand() < 0.55))
      ? { ...ENCOUNTER_ORIGIN_PORTS.portugal[0] }
      : { ...pool[Math.floor(rand() * pool.length)] };
  const otherPool = pool.filter((p) => p.id !== fromPort.id);
  const toPort = destPort
    ? { ...destPort }
    : (otherPool.length ? { ...otherPool[Math.floor(rand() * otherPool.length)] } : { id: 'funchal', name: 'Funchal', lat: 32.641, lon: -16.908 });
  const masters = ENCOUNTER_MASTERS[nationKey] || ENCOUNTER_MASTERS.portugal;
  const masterName = givenMasterName || masters[Math.floor(rand() * masters.length)];
  const daysOut = Number.isFinite(transitDays)
    ? Math.max(0.5, Number(transitDays))
    : Math.max(1, Math.round(2 + rand() * (nearLisbon ? 7 : 16)));
  const departedDateMs = Math.round(dateMs - daysOut * ENCOUNTER_DAY_MS);

  return {
    id,
    kind: 'sail',
    archetype: arch,
    modelId: arch.modelId ?? 'nina',
    shipName,
    masterName,
    originPort: fromPort,
    fromPort,
    destPort: toPort,
    toPort,
    transitDays: daysOut,
    departedDateMs,
    flag: disguised ? 'Unidentified merchant colors (suspicious trim)' : arch.flag,
    colors: disguised ? 'castile' : (arch.colors ?? 'castile'),
    battleColors: arch.battleColors ?? arch.colors ?? 'jolly-roger',
    apparentHostile: arch.hostile && !disguised,
    actuallyHostile: Boolean(arch.hostile),
    disguised,
    distressed: Boolean(arch.distressed),
    relBearingDeg: relDeg,
    bearingDeg,
    compassBearingDeg: compassBrg,
    bearingPoint: compassPointName(compassBrg),
    distanceNm: distNm,
    speedKts: arch.speedKts,
    callout,
    title: `¡Vela! Sail ho! ${callout}`,
    text: `The masthead lookout sings out: "Sail ${callout}!" A ${arch.rig} (${distNm} nm off, bearing ${compassPointName(compassBrg)} by the compass) — ${
      disguised
        ? 'flying worn merchant colors, though her ports sit low and weatherly'
        : arch.hostile
        ? `${arch.title} standing down upon us`
        : `${arch.title} out of ${fromPort.name} (${arch.flag})`
    }. What are your orders?`,
  };
}

export function hailEncounter(enc, { voyage = null, nowDateMs = null, portIntelSource = null } = {}) {
  if (!enc) return { ok: false, hostile: false, intelPacket: null, summary: 'No sail within hail.' };
  if (enc.actuallyHostile) {
    return {
      ok: false,
      hostile: true,
      combatStarted: true,
      intelPacket: null,
      summary: `Treachery! As we closed to hail, ${enc.shipName} ran out her battery and opened fire!`,
    };
  }
  const nowMs = Number.isFinite(nowDateMs)
    ? nowDateMs
    : (Number.isFinite(voyage?.dateMs) ? voyage.dateMs : Date.UTC(1550, 2, 15));
  const originPort = enc.originPort || enc.fromPort || { id: 'lisbon', name: 'Lisboa' };
  const destPort = enc.destPort || enc.toPort || { id: 'funchal', name: 'Funchal' };
  const transitDays = Number.isFinite(enc.transitDays)
    ? Math.max(0.5, enc.transitDays)
    : Math.max(1, Math.round((nowMs - (enc.departedDateMs ?? (nowMs - 4 * ENCOUNTER_DAY_MS))) / ENCOUNTER_DAY_MS));
  const departedDateMs = Number.isFinite(enc.departedDateMs)
    ? enc.departedDateMs
    : Math.round(nowMs - transitDays * ENCOUNTER_DAY_MS);
  const sourced = typeof portIntelSource === 'function' ? (portIntelSource(originPort, departedDateMs, enc) || {}) : {};
  const marketSnapshot = enc.marketSnapshot ?? sourced.marketSnapshot ?? null;
  const realmSnapshot = enc.realmSnapshot ?? sourced.realmSnapshot ?? null;
  const townSnapshot = enc.townSnapshot ?? sourced.townSnapshot ?? null;
  const newsItems = enc.newsItems ?? sourced.newsItems ?? [];
  const masterName = enc.masterName || 'her master';
  const rumor = enc.rumor
    || sourced.rumor
    || `Master ${masterName} of ${enc.shipName} (${Math.round(transitDays)} days out of ${originPort.name} bound for ${destPort.name}) reports ${newsItems[0]?.text || `clear anchorage off ${originPort.name}`}.`;

  const intelPacket = {
    originPort: { ...originPort },
    destPort: { ...destPort },
    departedDateMs,
    transitDays,
    shipName: enc.shipName || 'Passing Sail',
    shipKind: enc.archetype?.rig || enc.shipKind || 'caravel',
    masterName,
    marketSnapshot,
    realmSnapshot,
    townSnapshot,
    newsItems,
    rumor,
  };
  enc.intelPacket = intelPacket;
  return {
    ok: true,
    hostile: false,
    combatStarted: false,
    intelPacket,
    summary: `Hailed ${enc.shipName} (Master ${masterName}, ${Math.round(transitDays)} days out of ${originPort.name} bound for ${destPort.name}).`,
  };
}

export function createEncounterDirector({ seed = 0x1550cafe, portIntelSource = null } = {}) {
  const rand = mulberry32(seed);
  const state = {
    active: null,
    nextWhaleCheckHrs: 8.0 + rand() * 10.0,
    nextSailCheckHrs: 18.0 + rand() * 18.0,
    elapsedVoyageHrs: 0,
    realCooldownSec: 0,
    warrantSearchSec: 0,
    warrantCooldownSec: 0,
    totalWhales: 0,
    totalSails: 0,
  };

  function spawnWhaleEncounter(voyage, boat, env = {}) {
    const relDeg = (rand() - 0.5) * 130;
    const callout = relativeBearingCall(relDeg);
    const distYards = Math.round(140 + rand() * 260);
    state.totalWhales += 1;

    // Trigger the live 3D humpback whale breach/blow near the player's hull
    try {
      env.marineLife?.state?.trigger?.('whale', boat, {
        terrain: env.terrain ?? null,
        vessels: env.vessels ?? [],
      });
    } catch {
      /* ignore headless test environment */
    }

    const msg = `¡Ballena! Whale spout ${callout} (~${distYards} yds).`;
    addLog(voyage, msg, 'whale');
    addMark(voyage, { kind: 'whale', lat: voyage.dr.lat, lon: voyage.dr.lon, label: 'Whale sighted' });
    if ((voyage?.rate ?? 1) > 2 && !voyage?.interrupt && !interruptHoldsTheDeck(voyage?.interrupt)) {
      const priorTier = voyage.tier && voyage.tier !== 'deck' ? voyage.tier : 'passage';
      raiseInterrupt(voyage, {
        type: 'whale',
        title: '¡Ballena! Whale spout!',
        text: `The masthead sings out: "Whale ${callout}, ~${distYards} yards off!" Great flukes rise and blow beside the hull.`,
        priorTier,
        relBearingDeg: relDeg,
        choices: [
          { id: 'watch', label: 'Watch from deck (1×, +morale)' },
          { id: 'resume', label: 'Hold course & resume' },
        ],
        log: msg,
      }, 'watch');
      env.onInterrupt?.(voyage.interrupt);
    } else {
      env.onToast?.(msg, 7);
    }
    return {
      kind: 'whale',
      message: msg,
      relBearingDeg: relDeg,
    };
  }

  function spawnSailEncounter(voyage, boat, env = {}) {
    const { lat, lon } = voyage.true;
    state.totalSails += 1;
    const enc = pickEncounter({
      id: `sail-${state.totalSails}`,
      lat,
      lon,
      headingDeg: boat?.heading ?? 0,
      variation: voyage?.variation ?? 0,
      dateMs: Number.isFinite(voyage?.dateMs) ? voyage.dateMs : Date.UTC(1550, 2, 15),
      rand,
    });
    state.active = enc;
    env.onSightVessel?.(enc);
    const arch = enc.archetype;
    const { callout, distanceNm: distNm, compassBearingDeg: compassBrg } = enc;
    addMark(voyage, { kind: 'sail', lat: voyage.dr.lat, lon: voyage.dr.lon, label: `Sail (${arch.title})` });
    const nearbyIndigenousCulture = resolveIndigenousCultureRegion(lat, lon);
    const priorTier = voyage?.tier && voyage.tier !== 'deck' ? voyage.tier : null;
    const holdLabel = priorTier && priorTier !== 'watch' ? 'Hold course & resume' : 'Hold course';
    const choices = [
      { id: 'spyglass', label: "🔭 Crow's Nest & Spyglass" },
      ...(nearbyIndigenousCulture && !arch.indigenousAlly
        ? [{ id: 'defend-indigenous', label: `🛡️ Go Rogue & Defend ${nearbyIndigenousCulture.name.split(' ')[0]} Coast!` }]
        : []),
      ...(arch.indigenousAlly
        ? [{ id: 'trade-indigenous', label: '🤝 Barter & Ally with Indigenous Mariners' }]
        : []),
      { id: 'fight', label: '⚔️ Clear for action!' },
      { id: 'board', label: '🪝 Grapple & board her!' },
      { id: 'hail', label: '🎺 Close to hail' },
      { id: 'hold', label: holdLabel },
      { id: 'avoid', label: 'Bear away to avoid' },
    ];
    raiseInterrupt(
      voyage,
      {
        type: 'sail',
        title: enc.title,
        text: enc.text,
        encounter: enc,
        priorTier,
        choices,
        log: `Sail sighted ${callout} (${arch.rig}, ${distNm} nm, bearing ${compassPointName(compassBrg)}).`,
      },
      'watch'
    );
    env.onInterrupt?.(voyage.interrupt);
    return enc;
  }

  function spawnWarrantCorsairEncounter(voyage, boat, charter, env = {}) {
    const { lat, lon } = voyage.true;
    state.totalSails += 1;
    state.warrantSearchSec = 0;
    const corsairArch = ENCOUNTER_ARCHETYPES.find((a) => a.id === 'french-corsair') || ENCOUNTER_ARCHETYPES[2];
    const baseEnc = pickEncounter({
      id: `warrant-${state.totalSails}`,
      lat,
      lon,
      headingDeg: boat?.heading ?? 0,
      variation: voyage?.variation ?? 0,
      dateMs: Number.isFinite(voyage?.dateMs) ? voyage.dateMs : Date.UTC(1550, 2, 15),
      rand,
      archetype: corsairArch,
      shipName: charter.warrantShipName || charter.targetName || undefined,
    });
    const enc = {
      ...baseEnc,
      disguised: false,
      apparentHostile: true,
      actuallyHostile: true,
      colors: 'jolly-roger',
      battleColors: 'jolly-roger',
      flag: 'Corsair Raider (Warrant Target · Jolly Roger)',
      warrantCharterId: charter.id,
      warrantTitle: charter.title,
      title: `⚔️ Warrant Target Sighted! ${baseEnc.callout}`,
      text: `The masthead lookout shouts: "Corsair ${baseEnc.callout}!" ${baseEnc.shipName} (${corsairArch.rig}, ${baseEnc.distanceNm} nm off, bearing ${compassPointName(baseEnc.compassBearingDeg)} by the compass) — the target of your ${charter.title}! What are your orders?`,
    };
    state.active = enc;
    env.onSightVessel?.(enc);
    addMark(voyage, { kind: 'sail', lat: voyage.dr.lat, lon: voyage.dr.lon, label: `⚔ ${enc.shipName}` });
    const choices = [
      { id: 'fight', label: '⚔️ Clear for action!' },
      { id: 'board', label: '🪝 Grapple & board her!' },
      { id: 'spyglass', label: "🔭 Crow's Nest & Spyglass" },
      { id: 'avoid', label: 'Bear away to avoid' },
    ];
    raiseInterrupt(
      voyage,
      {
        type: 'sail',
        title: enc.title,
        text: enc.text,
        encounter: enc,
        choices,
        log: `Warrant target sighted ${enc.callout}: ${enc.shipName} (${charter.title}, ${enc.distanceNm} nm, bearing ${compassPointName(enc.compassBearingDeg)}).`,
      },
      'watch'
    );
    env.onInterrupt?.(voyage.interrupt);
    return enc;
  }

  function step(voyage, boat, dtRealSec, env = {}) {
    if (!voyage || !Number.isFinite(dtRealSec) || dtRealSec <= 0) return null;
    // A sighting stays active until the captain answers it. One whose call is no longer the open one
    // (land, a gale or an arrival was raised over it) will never be answered, and no sail would be sighted again.
    if (state.active && voyage.interrupt?.encounter !== state.active) state.active = null;
    if (state.warrantCooldownSec > 0) state.warrantCooldownSec = Math.max(0, state.warrantCooldownSec - dtRealSec);
    if (voyage.passive || state.active || voyage.interrupt || env.battleActive) return null;

    const rate = voyage.rate ?? 1;
    const dHrs = (dtRealSec * rate) / 3600;

    // Guaranteed Warrant Corsair encounter when patrolling inside an active bounty charter's charted offshore zone.
    const activeCharters = Array.isArray(env.activeCharters) ? env.activeCharters : [];
    const matchedWarrant = activeCharters.find((c) => {
      if (!c || c.kind !== 'bounty' || c.readyToClaim) return false;
      if (!Number.isFinite(c.patrolLat) || !Number.isFinite(c.patrolLon)) return false;
      const zoneNm = Math.max(10, Number(c.patrolRadiusNm) || 18) * 1.15;
      return encounterDistanceNm(voyage.true.lat, voyage.true.lon, c.patrolLat, c.patrolLon) <= zoneNm;
    }) ?? null;

    if (matchedWarrant && state.warrantCooldownSec <= 0) {
      const clearOfHarbor = !Number.isFinite(env.coastKm) || env.coastKm >= 5;
      if (clearOfHarbor) {
        state.warrantSearchSec += dtRealSec + dHrs * 12;
        if (state.warrantSearchSec >= 2.0) {
          state.realCooldownSec = 25;
          return spawnWarrantCorsairEncounter(voyage, boat, matchedWarrant, env);
        }
      }
    } else if (!matchedWarrant) {
      state.warrantSearchSec = 0;
    }

    if (Number.isFinite(env.coastKm) && env.coastKm < 12) return null;
    const terrainReg = env.terrain?.region ?? env.terrain;
    if (terrainReg && Number.isFinite(terrainReg.x) && Number.isFinite(terrainReg.z)) {
      if (Math.hypot((boat?.x || 0) - terrainReg.x, (boat?.z || 0) - terrainReg.z) < 12000) return null;
    }

    state.elapsedVoyageHrs += dHrs;
    if (state.realCooldownSec > 0) state.realCooldownSec = Math.max(0, state.realCooldownSec - dtRealSec);

    if (state.elapsedVoyageHrs >= state.nextWhaleCheckHrs) {
      state.nextWhaleCheckHrs = state.elapsedVoyageHrs + 10.0 + rand() * 14.0;
      const absLat = Math.abs(voyage.true.lat);
      const whaleProb = absLat > 35 ? 0.55 : 0.35;
      if (rand() < whaleProb) {
        return spawnWhaleEncounter(voyage, boat, env);
      }
    }

    if (state.elapsedVoyageHrs >= state.nextSailCheckHrs && state.realCooldownSec <= 0) {
      state.nextSailCheckHrs = state.elapsedVoyageHrs + 18.0 + rand() * 24.0;
      const sailProb = 0.65;
      if (rand() < sailProb) {
        state.realCooldownSec = 25;
        return spawnSailEncounter(voyage, boat, env);
      }
    }

    return null;
  }

  function resolveDecision(choiceId, voyage, boat, helmsman, env = {}) {
    const enc = state.active ?? voyage?.interrupt?.encounter;
    state.active = null;
    if (!enc) return null;

    const shipSpeedKts = Math.hypot(boat?.surgeVelocity ?? 3.0, boat?.leewayVelocity ?? 0) * 1.943844;
    const outcome = { choice: choiceId, encounter: enc, summary: '', combatStarted: false };

    if (choiceId === 'avoid') {
      if (enc.warrantCharterId) {
        state.warrantCooldownSec = 90;
        state.warrantSearchSec = 0;
      }
      const turnDir = enc.relBearingDeg >= 0 ? -1 : 1;
      const currentCompass = encounterWrap360((boat?.heading ?? 0) - (voyage.variation ?? 0));
      const nextCompass = encounterWrap360(currentCompass + turnDir * 33.75);
      env.onOrderCompassCourse?.(nextCompass);
      const escapeChance = enc.actuallyHostile
        ? Math.max(0.25, Math.min(0.92, 0.58 + (shipSpeedKts - enc.speedKts) * 0.08))
        : 0.98;
      if (rand() < escapeChance) {
        outcome.summary = `Bore away to ${compassPointName(nextCompass)}. The ${enc.archetype.rig} dropped hull-down astern.`;
        addLog(voyage, outcome.summary, 'encounter');
      } else {
        outcome.summary = `${enc.shipName} (${enc.archetype.title}) holds the weather gauge and is overhauling us — clear for action!`;
        outcome.combatStarted = true;
        addLog(voyage, outcome.summary, 'combat');
        env.onEngageVessel?.(enc);
      }
      env.onToast?.(outcome.summary, 7);
      return outcome;
    }

    if (choiceId === 'hold') {
      if (enc.actuallyHostile && rand() < 0.75) {
        outcome.summary = `${enc.shipName} hoists French privateer colors and alters course to intercept — beat to quarters!`;
        outcome.combatStarted = true;
        addLog(voyage, outcome.summary, 'combat');
        env.onEngageVessel?.(enc);
      } else {
        outcome.summary = `Held course past ${enc.shipName}; exchanged flag salutes at ${enc.distanceNm} nm.`;
        addLog(voyage, outcome.summary, 'encounter');
      }
      env.onToast?.(outcome.summary, 6);
      return outcome;
    }

    if (choiceId === 'defend-indigenous') {
      const culture =
        resolveIndigenousCultureRegion(voyage.true?.lat ?? 18.4, voyage.true?.lon ?? -69.9) ||
        { id: 'taino-greater-antilles', name: 'Taíno Cacicazgos' };
      const sovRes = applyIndigenousSupportAction(
        culture.id,
        'defend-settlement',
        { state: getActiveIndigenousSovereigntyState(), boat, voyage }
      );
      if (boat) boat.colors = 'indigenous-confederacy';
      env.onOrderCompassCourse?.(enc.compassBearingDeg);
      outcome.summary = `🛡️ Hoisted the Sovereign Indigenous Confederacy banner! Intercepting ${enc.shipName} (${enc.archetype.title}) to defend the ${culture.name} coast (${sovRes.record.polityTierLabel}, strength ${Math.round(sovRes.record.strengthScore * 100)}%)!`;
      outcome.combatStarted = true;
      outcome.wentRogue = true;
      outcome.sovereigntyResult = sovRes;
      addLog(voyage, outcome.summary, 'combat');
      env.onEngageVessel?.(enc, { mode: 'fight', defendIndigenous: true });
      env.onToast?.(outcome.summary, 8);
      return outcome;
    }

    if (choiceId === 'trade-indigenous' || (choiceId === 'hail' && enc.archetype?.indigenousAlly)) {
      const culture =
        resolveIndigenousCultureRegion(voyage.true?.lat ?? 18.4, voyage.true?.lon ?? -69.9) ||
        { id: 'taino-greater-antilles', name: 'Taíno Cacicazgos' };
      const sovRes = applyIndigenousSupportAction(
        culture.id,
        'trade',
        { state: getActiveIndigenousSovereigntyState(), boat, voyage }
      );
      voyage.dr.lat = voyage.dr.lat * 0.25 + voyage.true.lat * 0.75;
      voyage.dr.lon = voyage.dr.lon * 0.25 + voyage.true.lon * 0.75;
      voyage.latUncNm = Math.max(1.5, voyage.latUncNm * 0.4);
      voyage.lonUncNm = Math.max(3.5, voyage.lonUncNm * 0.35);
      const posStr = `${formatLatitude(voyage.dr.lat)}, ${formatLongitude(voyage.dr.lon)}`;
      outcome.summary = `🤝 Hailed & traded fairly with Indigenous mariners aboard ${enc.shipName}! Shared coastal pilotage (${posStr}) and strengthened ${sovRes.record.polityName} (${sovRes.record.polityTierLabel}, strength ${Math.round(sovRes.record.strengthScore * 100)}%).`;
      outcome.hailed = true;
      outcome.sovereigntyResult = sovRes;
      addLog(voyage, outcome.summary, 'hail');
      env.onHailVessel?.(enc);
      env.onToast?.(outcome.summary, 8);
      return outcome;
    }

    if (choiceId === 'hail') {
      const hailRes = hailEncounter(enc, {
        voyage,
        nowDateMs: voyage?.dateMs,
        portIntelSource: env.portIntelSource ?? portIntelSource,
      });
      if (hailRes.hostile) {
        outcome.summary = hailRes.summary;
        outcome.combatStarted = true;
        addLog(voyage, outcome.summary, 'combat');
        env.onEngageVessel?.(enc);
        env.onToast?.(outcome.summary, 8);
        return outcome;
      }

      // Friendly / neutral hail: compare pilot's reckoning & exchange port intelligence!
      voyage.dr.lat = voyage.dr.lat * 0.35 + voyage.true.lat * 0.65;
      voyage.dr.lon = voyage.dr.lon * 0.35 + voyage.true.lon * 0.65;
      voyage.latUncNm = Math.max(2, voyage.latUncNm * 0.5);
      voyage.lonUncNm = Math.max(5, voyage.lonUncNm * 0.42);
      voyage.fixes.push({
        kind: 'hail',
        lat: voyage.dr.lat,
        lon: voyage.dr.lon,
        dateMs: voyage.dateMs,
        label: `Spoke ${enc.shipName}`,
      });

      const posStr = `${formatLatitude(voyage.dr.lat)}, ${formatLongitude(voyage.dr.lon)}`;
      const originLabel = hailRes.intelPacket?.originPort?.name
        ? ` (${Math.round(hailRes.intelPacket.transitDays)}d out of ${hailRes.intelPacket.originPort.name})`
        : '';
      if (enc.distressed) {
        voyage.provisions.water = Math.max(1, voyage.provisions.water - 1.5);
        voyage.morale = Math.min(1, voyage.morale + 0.08);
        outcome.summary = `Spoke the distressed caravel ${enc.shipName}${originLabel}; shared a cask of water and compared pilot charts (${posStr}).`;
      } else {
        voyage.provisions.water = Math.min(90, voyage.provisions.water + 2.5);
        voyage.provisions.food = Math.min(120, voyage.provisions.food + 2.5);
        voyage.morale = Math.min(1, voyage.morale + 0.04);
        outcome.summary = `Hailed ${enc.shipName}${originLabel} (${enc.archetype.title}) within speaking-trumpet range. Compared pilot reckoning (${posStr}) and traded fresh word & casks.`;
      }
      outcome.hailed = true;
      outcome.intelPacket = hailRes.intelPacket;
      addLog(voyage, outcome.summary, 'hail');
      env.onHailVessel?.(enc, hailRes.intelPacket);
      env.onToast?.(outcome.summary, 8);
      return outcome;
    }

    if (choiceId === 'fight') {
      env.onOrderCompassCourse?.(enc.compassBearingDeg);
      outcome.summary = `Beat to quarters! Steering ${enc.bearingPoint} to intercept ${enc.shipName} (${enc.archetype.title}) and close to cannon range!`;
      outcome.combatStarted = true;
      addLog(voyage, outcome.summary, 'combat');
      env.onEngageVessel?.(enc, { mode: 'fight' });
      env.onToast?.(outcome.summary, 7);
      return outcome;
    }

    if (choiceId === 'board') {
      env.onOrderCompassCourse?.(enc.compassBearingDeg);
      outcome.summary = `Grappling irons & boarding pikes ready! Steering ${enc.bearingPoint} to close and lay ${enc.shipName} (${enc.archetype.title}) aboard!`;
      outcome.combatStarted = true;
      outcome.boarded = true;
      addLog(voyage, outcome.summary, 'combat');
      if (env.onBoardVessel) env.onBoardVessel(enc);
      else env.onEngageVessel?.(enc, { board: true, mode: 'board' });
      env.onToast?.(outcome.summary, 8);
      return outcome;
    }

    return outcome;
  }

  return {
    state,
    step,
    spawnWhaleEncounter,
    spawnSailEncounter,
    resolveDecision,
  };
}
