// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The buildings a place's record pins at their sites: the crown's houses of trade, its yards, the great religious houses
// and the waterworks the views of a city show where they stood (Braun and Hogenberg's Lisbon of 1572 and Seville of
// 1588). Each is one city type of the one atlas (js/old-world-buildings.js), stood by its board's country before the
// model's houses (js/old-world-board.js layBoardCountry), and drawn, struck and walked as any other.
import { CITY_BUILDING_TYPES, CITY_PIER, CITY_QUAY, CITY_TYPE, CITY_TYPED_ROOF, cityVariant } from './old-world-buildings.js';
import { CITY_BLOCK_FLOATS, CITY_ROOF, cityMasonry, footprint, mulberry } from './old-world-city.js';
import { CITY_CONTINUUM_AS_BUILT } from './wgsl/city-continuum.js';
import { worldOfPosition } from './harbour-defences.js';

// By the coast whose board holds the city (its `port`): [name, latitude, longitude, family, built, gone, facing, to].
// `facing` 'water' turns its front (local -z) to the nearest water; a number is the bearing its front looks along, in
// degrees. `to`, a [latitude, longitude], lays it as a run of whole spans from its site to there, as an aqueduct's arches.
// Positions are to some tens of metres; where the river has since been filled, the site moves inland onto dry ground.
export const PLACE_LANDMARKS = Object.freeze({
  lisbon: Object.freeze([
    // On the Ribeira west of the Terreiro do Paço: the crown's house of the Indies trade, its storehouses, its yard.
    ['Casa da Índia', 38.7071, -9.1381, 'CUSTOMHOUSE', 1503, null, 'water'],
    ['Armazéns da Guiné e Índia', 38.7072, -9.1396, 'WAREHOUSE', 1503, null, 'water'],
    ['Ribeira das Naus', 38.7070, -9.1418, 'ARSENAL', 1500, null, 'water'],
    // Belém, over the strand the fleets of the Indies sailed from.
    ['Mosteiro dos Jerónimos', 38.6979, -9.2064, 'JERONIMOS', 1517, null, 'water'],
    // The friaries the views show above the Baixa: the Carmo on its hill, São Domingos by the Rossio, São Francisco.
    ['Convento do Carmo', 38.7121, -9.1406, 'CLOISTER', 1423, null, 'water'],
    ['Convento de São Domingos', 38.7149, -9.1384, 'CLOISTER', 1241, null, 'water'],
    ['Convento de São Francisco', 38.7098, -9.1418, 'CLOISTER', 1246, null, 'water'],
  ].map(Object.freeze)),
  seville: Object.freeze([
    // In the Alcázar's Cuarto del Almirante, by the Puerta de la Montería.
    ['Casa de la Contratación', 37.3836, -5.9917, 'CUSTOMHOUSE', 1503, null, 'water'],
    // The Reales Atarazanas, between the walls and the Arenal.
    ['Reales Atarazanas', 37.3843, -5.9961, 'ARSENAL', 1252, null, 'water'],
    // Herrera's exchange beside the cathedral, finished in 1598.
    ['Casa Lonja de Mercaderes', 37.3845, -5.9931, 'LONJA', 1598, null, 'water'],
    // The Caños de Carmona, coming in to the Puerta de Carmona along the road from Alcalá.
    ['Caños de Carmona', 37.3887, -5.9772, 'AQUEDUCT', 1172, null, 0, [37.3893, -5.9852]],
  ].map(Object.freeze)),
  porto: Object.freeze([
    // Casa do Infante (Alfândega Nova, 1325) and Convento de São Francisco above the Ribeira on the Douro.
    ['Alfândega Nova (Casa do Infante)', 41.1408, -8.6143, 'CUSTOMHOUSE', 1325, null, 'water'],
    ['Convento de São Francisco', 41.1411, -8.6157, 'CLOISTER', 1383, null, 'water'],
  ].map(Object.freeze)),
  cadiz: Object.freeze([
    ['Casa de la Aduana de Cádiz', 36.5334, -6.2921, 'CUSTOMHOUSE', 1500, null, 'water'],
    ['Atarazanas de Cádiz', 36.5318, -6.2904, 'WAREHOUSE', 1510, null, 'water'],
  ].map(Object.freeze)),
  'santo-domingo': Object.freeze([
    // Alcázar de Colón overlooking the Ozama wharf (1514) and Convento de los Dominicos (1510).
    ['Alcázar de Colón', 18.4774, -69.8829, 'LONJA', 1514, null, 'water'],
    ['Atarazanas Reales', 18.4783, -69.8832, 'ARSENAL', 1509, null, 'water'],
    ['Convento de los Dominicos', 18.4712, -69.8858, 'CLOISTER', 1510, null, 'water'],
  ].map(Object.freeze)),
  havana: Object.freeze([
    ['Casa de la Aduana de La Habana', 23.1407, -82.3490, 'CUSTOMHOUSE', 1538, null, 'water'],
    ['Atarazanas de La Habana', 23.1388, -82.3485, 'ARSENAL', 1545, null, 'water'],
  ].map(Object.freeze)),
  'san-juan': Object.freeze([
    ['Convento de Santo Tomás de Aquino', 18.4676, -66.1185, 'CLOISTER', 1523, null, 'water'],
    ['Casa de la Aduana de San Juan', 18.4642, -66.1149, 'CUSTOMHOUSE', 1530, null, 'water'],
  ].map(Object.freeze)),
  cartagena: Object.freeze([
    ['Casa de la Aduana de Cartagena', 10.4228, -75.5515, 'CUSTOMHOUSE', 1540, null, 'water'],
    ['Convento de Santo Domingo', 10.4245, -75.5529, 'CLOISTER', 1539, null, 'water'],
  ].map(Object.freeze)),
  veracruz: Object.freeze([
    ['Almacenes de San Juan de Ulúa', 19.2006, -96.1355, 'WAREHOUSE', 1535, null, 'water'],
  ].map(Object.freeze)),
  goa: Object.freeze([
    ['Ribeira Grande de Goa', 15.4994, 73.8278, 'ARSENAL', 1510, null, 'water'],
    ['Alfândega de Goa', 15.4988, 73.8274, 'CUSTOMHOUSE', 1515, null, 'water'],
    ['Basílica e Sé de Velha Goa', 15.5008, 73.8268, 'INDO_PORTUGUESE_BASILICA', 1514, null, 'water'],
    ['Caravanserai dos Mercadores de Goa', 15.4979, 73.8262, 'CARAVANSERAI', 1521, null, 'water'],
  ].map(Object.freeze)),
  malacca: Object.freeze([
    ['Feitoria & Armazéns de Malaca', 2.1939, 102.2486, 'WAREHOUSE', 1512, null, 'water'],
    ['Alfândega de Malaca', 2.1945, 102.2481, 'CUSTOMHOUSE', 1514, null, 'water'],
    ['Igreja de Nossa Senhora do Monte (São Paulo)', 2.1928, 102.2492, 'INDO_PORTUGUESE_BASILICA', 1521, null, 'water'],
    ['Masjid Agung Malaka', 2.1956, 102.2474, 'MOSQUE_MINARET', 1450, null, 'water'],
  ].map(Object.freeze)),
  venice: Object.freeze([
    ['Palazzo Ducale & Loggia di San Marco', 45.4337, 12.3404, 'VENETIAN_PALAZZO', 1340, null, 'water'],
    ['Fondaco dei Tedeschi', 45.4381, 12.3363, 'CARAVANSERAI', 1508, null, 'water'],
    ['Arsenale di Venezia', 45.4348, 12.3502, 'ARSENAL', 1104, null, 'water'],
  ].map(Object.freeze)),
  algiers: Object.freeze([
    ['Djamaa el Kebir (Great Mosque of Algiers)', 36.7851, 3.0643, 'MOSQUE_MINARET', 1097, null, 'water'],
    ['Dar el-Bahr Caravanserai', 36.7840, 3.0632, 'CARAVANSERAI', 1520, null, 'water'],
  ].map(Object.freeze)),
  alexandria: Object.freeze([
    ['Great Harbour Mosque of Alexandria', 31.2018, 29.8982, 'MOSQUE_MINARET', 1350, null, 'water'],
    ['Wikala of the Spice Merchants', 31.2005, 29.8965, 'CARAVANSERAI', 1480, null, 'water'],
  ].map(Object.freeze)),
  istanbul: Object.freeze([
    ['Süleymaniye & Golden Horn Imperial Mosque', 41.0161, 28.9642, 'MOSQUE_MINARET', 1470, null, 'water'],
    ['Balkapanı Merchant Han', 41.0168, 28.9698, 'CARAVANSERAI', 1465, null, 'water'],
    ['Tersane-i Âmire (Imperial Arsenal)', 41.0280, 28.9625, 'ARSENAL', 1455, null, 'water'],
  ].map(Object.freeze)),
  elmina: Object.freeze([
    ['Casa da Mina Trading Court', 5.0836, -1.3474, 'CARAVANSERAI', 1485, null, 'water'],
  ].map(Object.freeze)),
  kilwa: Object.freeze([
    ['Great Mosque of Kilwa Kisiwani', -8.9612, 39.5034, 'MOSQUE_MINARET', 1070, null, 'water'],
    ['Husuni Kubwa Coral-Rag Merchant Court', -8.9574, 39.5082, 'CARAVANSERAI', 1320, null, 'water'],
  ].map(Object.freeze)),
  mombasa: Object.freeze([
    ['Mandhry Mosque of Old Mombasa', -4.0585, 39.6778, 'MOSQUE_MINARET', 1540, null, 'water'],
    ['Old Harbour Coral-Rag Fondaco', -4.0596, 39.6766, 'CARAVANSERAI', 1490, null, 'water'],
  ].map(Object.freeze)),
  hormuz: Object.freeze([
    ['Great Friday Mosque of Hormuz', 27.0942, 56.4538, 'MOSQUE_MINARET', 1310, null, 'water'],
    ['Royal Hormuz Spice Caravanserai', 27.0960, 56.4548, 'CARAVANSERAI', 1420, null, 'water'],
  ].map(Object.freeze)),
  calicut: Object.freeze([
    ['Mishkal Timber Mosque & Spice Quay', 11.2488, 75.7714, 'MOSQUE_MINARET', 1340, null, 'water'],
    ['Zamorin’s Pepper Guild Caravanserai', 11.2508, 75.7722, 'CARAVANSERAI', 1450, null, 'water'],
  ].map(Object.freeze)),
  macau: Object.freeze([
    ['Igreja da Madre de Deus (São Paulo de Macau)', 22.1976, 113.5408, 'INDO_PORTUGUESE_BASILICA', 1565, null, 'water'],
    ['Feitoria da Seda de Macau', 22.1964, 113.5432, 'JAPANESE_MACHIYA_KEEP', 1557, null, 'water'],
  ].map(Object.freeze)),
  nagasaki: Object.freeze([
    ['Nagasaki Bugyōsho & Nanban Machiya Pavilion', 32.7484, 129.8772, 'JAPANESE_MACHIYA_KEEP', 1571, null, 'water'],
    ['Igreja de São Paulo de Nagasaki', 32.7506, 129.8786, 'INDO_PORTUGUESE_BASILICA', 1571, null, 'water'],
  ].map(Object.freeze)),
  'cape-town': Object.freeze([
    ['VOC Pakhuys & Table Bay Customhouse', -33.9234, 18.4238, 'CUSTOMHOUSE', 1654, null, 'water'],
    ['Compagnie’s Wharf Storehouses', -33.9226, 18.4224, 'WAREHOUSE', 1656, null, 'water'],
    ['De Kaapsche Werf (VOC Careening Yard)', -33.9218, 18.4212, 'ARSENAL', 1660, null, 'water'],
  ].map(Object.freeze)),
});

// A site is moved inland up to this far to find dry ground no other building holds, a step at a time.
const LANDMARK_SLIDE_M = 160, LANDMARK_STEP_M = 4;
// Ground that falls more than this across a building's footprint is too steep to stand it on.
const LANDMARK_STEEP_M = 9;

/**
 * Stands the landmarks the record pins for `port` in `year` on its board's ground. `inlandAt(x, z)` answers the distance
 * inland of the water's edge, `heightAt` the ground; `inside(x, z, pad)` whether a point is on the board; `taken(f, gap)`
 * whether a footprint meets anything stood. The masons' seatBlock, pushBlock and pushTyped stand each type; keep and
 * occupy mark its footprint. Answers the records, each { name, key, type, piece, x, y, z, yaw, width, length }.
 */
export function layPlaceLandmarks({ port, year, region, heightAt, inlandAt, inside, taken, blocked = null, keep, occupy, seatBlock, pushBlock, pushTyped, typedTypes, rr = Math.random }) {
  const out = [];
  const list = PLACE_LANDMARKS[port];
  if (!list || !region) return out;
  // The way to the water at a point: down the slope of the distance inland.
  const toWater = (x, z) => {
    const e = 4, gx = inlandAt(x + e, z) - inlandAt(x - e, z), gz = inlandAt(x, z + e) - inlandAt(x, z - e), L = Math.hypot(gx, gz);
    return L > 1e-4 ? [-gx / L, -gz / L] : null;
  };
  // Its footprint at (x, z) turned to `yaw`, if the ground there is dry, not too steep, on the board and free.
  const site = (T, x, z, yaw) => {
    if (!inside(x, z, Math.hypot(T.width, T.length) / 2 + 8)) return null;
    const f = footprint(x, z, T.width, T.length, yaw);
    let lo = Infinity, hi = -Infinity;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const lx = i * T.width / 2, lz = j * T.length / 2, h = heightAt(x + lx * f.c + lz * f.s, z - lx * f.s + lz * f.c);
      lo = Math.min(lo, h); hi = Math.max(hi, h);
    }
    if (lo < 0.4 || hi - lo > LANDMARK_STEEP_M || taken(f, 1.5)) return null;
    return f;
  };
  const stand = (name, key, type, T, f) => {
    const front = heightAt(f.x - f.s * (f.d / 2), f.z - f.c * (f.d / 2));
    const base = seatBlock(f, front), tone = 0.86 + 0.1 * rr();
    pushBlock(f, T.height, 0, CITY_ROOF.FLAT + CITY_TYPED_ROOF, T.materialKind === 12 ? 12 : 11, tone, base);
    pushTyped(type, f.x, base.floor, f.z, f.yaw, tone);
    keep(f); occupy(f);
    out.push({ name, key, type, piece: typedTypes.length - 1, x: f.x, y: base.floor, z: f.z, yaw: f.yaw, width: T.width, length: T.length });
  };
  const yawFacing = (facing, x, z) => {
    if (facing === 'water') {
      const w = toWater(x, z);
      return w ? Math.atan2(-w[0], -w[1]) : 0;
    }
    // Its front (local -z) looks along the bearing: local +z is (sin yaw, cos yaw), north is -z.
    return -(facing * Math.PI) / 180;
  };

  for (const [name, latitude, longitude, key, built, gone, facing, to] of list) {
    if (year < built || (gone != null && year >= gone)) continue;
    const type = CITY_TYPE[key], T = CITY_BUILDING_TYPES[type];
    const at = worldOfPosition(region, latitude, longitude);
    if (to) {
      // A run of whole spans, end to end along its line, each on its own ground; a span the ground refuses is left out.
      const end = worldOfPosition(region, to[0], to[1]), L = Math.hypot(end.x - at.x, end.z - at.z);
      if (L < T.width) continue;
      const ux = (end.x - at.x) / L, uz = (end.z - at.z) / L, yaw = Math.atan2(-uz, ux), spans = Math.floor(L / T.width);
      for (let k = 0; k < spans; k++) {
        const t = (k + 0.5) * T.width, f = site(T, at.x + ux * t, at.z + uz * t, yaw);
        if (f) stand(name, key, type, T, f);
      }
      continue;
    }
    // Its site, or the nearest dry and free ground inland or laterally along shore clear of roads & rivers (with fallback).
    let [x, z] = [at.x, at.z], fallback = null, placedMark = false;
    for (let moved = 0; moved <= LANDMARK_SLIDE_M && !placedMark; moved += LANDMARK_STEP_M) {
      const w = toWater(x, z);
      const tryOffsets = w ? [0, 12, -12, 24, -24, 36, -36] : [0];
      for (const lat of tryOffsets) {
        const cx = lat && w ? x - w[1] * lat : x;
        const cz = lat && w ? z + w[0] * lat : z;
        const f = site(T, cx, cz, yawFacing(facing, cx, cz));
        if (!f) continue;
        if (!blocked || !blocked(f)) {
          stand(name, key, type, T, f);
          fallback = null;
          placedMark = true;
          break;
        }
        if (!fallback && lat === 0) fallback = f;
      }
      if (!w) break;
      x -= w[0] * LANDMARK_STEP_M; z -= w[1] * LANDMARK_STEP_M;
    }
    if (!placedMark && fallback) stand(name, key, type, T, fallback);
  }
  return out;
}

export function hasMonumentalSitePlan(region) {
  return Boolean(region && region.id === 'giza-nile');
}

/**
 * Builds a complete physical One-Continuum monumental complex and waterfront for curated historical/ancient sites
 * that do not come from a 1550 Castle & Commons `.world` board (such as Old Kingdom Giza along the Ancient Nile).
 * Returns the exact country schema consumed by `dressProceduralCoastalPack`, `oldWorldCityOf`, `settlePortOnWaterfront`,
 * `layTownStreets`, `paveCityStreets`, `townsfolk.js`, and `trade-vessels.js`.
 */
export function buildMonumentalSiteCity({ region, heightAt, worldFromFrame, riverCenterAt = null }) {
  if (!hasMonumentalSitePlan(region)) return null;
  const rr = mulberry((region.vegetationSeed ?? 2550) ^ 0x517cc1b7);
  const blocks = [];
  const typed = [];
  const typedTypes = [];
  const typedBlocks = [];
  const typedSlopes = [];
  const typedNames = [];
  const waterfront = [];
  const furniture = [];
  const landmarks = [];
  const lots = [];
  const paving = [];
  const keep = (f) => { lots.push(f); };
  const masons = cityMasonry({ heightAt, blocks, typed, typedTypes, typedBlocks, typedSlopes, gates: [], keep, rr });
  const AS_BUILT = CITY_CONTINUUM_AS_BUILT;
  const EAST_YAW = -Math.PI / 2; // local -Z faces East (+X) toward the Nile when shoreBearing = 270°
  const placeFixed = (typeId, name, inland, along, yaw, { floor = null, wallKind = 11, tone = AS_BUILT, recordLandmark = false, recordFurniture = false } = {}) => {
    const T = CITY_BUILDING_TYPES[typeId];
    if (!T) return null;
    const p = worldFromFrame(region, along, inland);
    const f = footprint(p.x, p.z, T.width, T.length, yaw);
    const base = floor !== null ? { floor, plinth: 0.4, range: 0 } : masons.seatBlock(f, heightAt(p.x, p.z));
    masons.pushBlock(f, T.height, 0, CITY_ROOF.FLAT + CITY_TYPED_ROOF, wallKind, tone, base);
    masons.pushTyped(typeId, f.x, base.floor, f.z, f.yaw, tone);
    const piece = typedTypes.length - 1;
    typedNames[piece] = name;
    keep(f);
    if (recordLandmark) {
      landmarks.push({ name, type: typeId, piece, x: f.x, y: base.floor, z: f.z, yaw: f.yaw, width: T.width, length: T.length });
    }
    if (recordFurniture) {
      furniture.push({ kind: 'stall', type: typeId, piece, x: f.x, y: base.floor, z: f.z, yaw: f.yaw, width: T.width, length: T.length });
    }
    return { piece, x: f.x, y: base.floor, z: f.z, yaw: f.yaw, width: T.width, length: T.length };
  };

  // 1. The Three Great Pyramids of Giza (true cardinal alignment: yaw = 0 -> North chevron entrance faces -Z, East Mortuary Temple faces +X)
  placeFixed(CITY_TYPE.GIZA_PYRAMID_KHUFU, 'Great Pyramid of Khufu (Akhet Khufu)', 980, 280, 0, { recordLandmark: true });
  placeFixed(CITY_TYPE.GIZA_PYRAMID_KHAFRE, 'Pyramid of Khafre (Wer-Khafre)', 1340, -140, 0, { recordLandmark: true });
  placeFixed(CITY_TYPE.GIZA_PYRAMID_MENKAURE, 'Pyramid of Menkaure (Netjer-er-Menkaure)', 1610, -590, 0, { recordLandmark: true });

  // 2. Queens' Satellite Pyramids (east of Khufu & south of Menkaure)
  placeFixed(CITY_TYPE.GIZA_QUEEN_PYRAMID, 'Queen’s Pyramid of Hetepheres I', 808, 305, 0, { recordLandmark: true });
  placeFixed(CITY_TYPE.GIZA_QUEEN_PYRAMID, 'Queen’s Pyramid of Meritites I', 808, 245, 0, { recordLandmark: true });
  placeFixed(CITY_TYPE.GIZA_QUEEN_PYRAMID, 'Queen’s Pyramid of Henutsen', 808, 185, 0, { recordLandmark: true });
  placeFixed(CITY_TYPE.GIZA_QUEEN_PYRAMID, 'Queen’s Pyramid of Khamerernebty II', 1615, -708, 0, { recordLandmark: true });
  placeFixed(CITY_TYPE.GIZA_QUEEN_PYRAMID, 'South Satellite Pyramid of Menkaure (G3-b)', 1555, -708, 0, { recordLandmark: true });
  placeFixed(CITY_TYPE.GIZA_QUEEN_PYRAMID, 'West Satellite Pyramid of Menkaure (G3-c)', 1675, -708, 0, { recordLandmark: true });

  // 3. Great Sphinx of Giza (sculpted Nano Banana 3 -> Tripo HD v3.1 mesh, facing due East over the Valley Temple and Nile)
  placeFixed(CITY_TYPE.GIZA_SPHINX, 'Great Sphinx of Giza (Hor-em-Akhet)', 600, -110, EAST_YAW, { recordLandmark: true });

  // 4. Valley Temple of Khafre, Khufu Mortuary Temple & Twin Pairs of Pink-Granite Obelisks flanking the Royal Quay landing
  const valleyTempleRec = placeFixed(CITY_TYPE.EGYPTIAN_VALLEY_TEMPLE, 'Valley Temple of Khafre', 415, -85, EAST_YAW, { recordLandmark: true });
  if (valleyTempleRec) {
    waterfront.push({ kind: 'careening', type: CITY_TYPE.EGYPTIAN_VALLEY_TEMPLE, piece: valleyTempleRec.piece, x: valleyTempleRec.x, y: valleyTempleRec.y, z: valleyTempleRec.z, yaw: EAST_YAW, width: valleyTempleRec.width, length: valleyTempleRec.length });
  }
  placeFixed(CITY_TYPE.EGYPTIAN_VALLEY_TEMPLE, 'Mortuary Temple of Khufu', 842, 280, EAST_YAW, { recordLandmark: true });
  placeFixed(CITY_TYPE.EGYPTIAN_OBELISK, 'North Temple Obelisk of Ra', 382, -64, EAST_YAW, { wallKind: 12, recordLandmark: true });
  placeFixed(CITY_TYPE.EGYPTIAN_OBELISK, 'South Temple Obelisk of Ra', 382, -106, EAST_YAW, { wallKind: 12, recordLandmark: true });
  placeFixed(CITY_TYPE.EGYPTIAN_OBELISK, 'North Royal Quay Obelisk', 352, -48, EAST_YAW, { wallKind: 12, recordLandmark: true });
  placeFixed(CITY_TYPE.EGYPTIAN_OBELISK, 'South Royal Quay Obelisk', 352, -122, EAST_YAW, { wallKind: 12, recordLandmark: true });

  // 5. Royal Giza Limestone Quay (3 contiguous 7-bay stone quay sections + twin cedar landing piers projecting into the harbor basin)
  const quayType = cityVariant(CITY_TYPE.QUAY, 28, CITY_QUAY.depth);
  const QT = CITY_BUILDING_TYPES[quayType];
  for (const alongQ of [-113, -85, -57]) {
    const rec = placeFixed(quayType, 'Royal Limestone Quay of Giza', 338, alongQ, EAST_YAW, { floor: 0, wallKind: 11, tone: 0.90 });
    if (rec) {
      waterfront.push({
        kind: 'quay',
        type: quayType,
        piece: rec.piece,
        x: rec.x,
        y: 0,
        z: rec.z,
        yaw: EAST_YAW,
        width: QT.width,
        length: QT.length,
        deck: CITY_QUAY.deck,
        arches: false,
      });
    }
  }
  const pierType = cityVariant(CITY_TYPE.PIER, CITY_PIER.width, 5 * CITY_PIER.bent);
  const PT = CITY_BUILDING_TYPES[pierType];
  const pierInland = 338 - CITY_QUAY.depth * 0.5 - PT.length * 0.5;
  for (const [alongP, pName] of [[-105, 'South Royal Cedar Landing Jetty'], [-65, 'North Royal Cedar Landing Jetty']]) {
    const rec = placeFixed(pierType, pName, pierInland, alongP, EAST_YAW, { floor: 0, wallKind: 10, tone: 0.84 });
    if (rec) {
      waterfront.push({
        kind: 'pier',
        type: pierType,
        piece: rec.piece,
        x: rec.x,
        y: 0,
        z: rec.z,
        yaw: EAST_YAW,
        width: PT.width,
        length: PT.length,
        deck: CITY_PIER.deck,
        head: -4.5,
      });
    }
  }

  // 6. Living Old Kingdom Nile Villages (palm-shaded mudbrick courtyard houses, granaries & market stalls
  // positioned north and south of the Royal Harbor Basin so the monumental sightline stays 100% clear)
  const hamletPlots = [
    // South: Workers' Town of Heit el-Ghurab ("Wall of the Crow" settlement)
    [262, -238, EAST_YAW], [288, -242, EAST_YAW + 0.06], [314, -244, EAST_YAW - 0.05],
    [256, -274, EAST_YAW + 0.04], [284, -278, EAST_YAW], [312, -280, EAST_YAW - 0.04],
    [248, -310, EAST_YAW - 0.06], [276, -314, EAST_YAW], [306, -318, EAST_YAW + 0.05],
    [244, -346, EAST_YAW], [272, -350, EAST_YAW - 0.03], [300, -354, EAST_YAW + 0.04],
    // North: Nile Priests' & Quarrymen's Landing Hamlet
    [254, 138, EAST_YAW - 0.04], [282, 144, EAST_YAW], [312, 148, EAST_YAW + 0.05],
    [260, 178, EAST_YAW + 0.03], [290, 182, EAST_YAW], [320, 186, EAST_YAW - 0.05],
    [266, 218, EAST_YAW], [298, 224, EAST_YAW + 0.04], [328, 228, EAST_YAW - 0.03],
    [274, 260, EAST_YAW - 0.04], [304, 264, EAST_YAW],
  ];
  let houses = 0;
  for (const [inlandH, alongH, yawH] of hamletPlots) {
    const p = worldFromFrame(region, alongH, inlandH);
    if (heightAt(p.x, p.z) < 0.85) continue;
    const hRec = placeFixed(CITY_TYPE.EGYPTIAN_MUDBRICK_HOUSE, 'Old Kingdom Mudbrick Courtyard House', inlandH, alongH, yawH, { wallKind: 12 });
    if (hRec) {
      waterfront.push({ kind: 'house', type: CITY_TYPE.EGYPTIAN_MUDBRICK_HOUSE, piece: hRec.piece, x: hRec.x, y: hRec.y, z: hRec.z, yaw: yawH, width: hRec.width, length: hRec.length });
    }
    houses++;
  }
  // Royal Granaries & Nile Linen/Grain Market Stalls
  const granaryType = cityVariant(CITY_TYPE.GRANARY, 12, 8);
  const stallType = cityVariant(CITY_TYPE.STALL, 3.2, 3.6);
  for (const [inlandG, alongG] of [[342, -256], [346, 162]]) {
    const p = worldFromFrame(region, alongG, inlandG);
    if (heightAt(p.x, p.z) >= 0.9) {
      const gRec = placeFixed(granaryType, 'Royal Granary of Giza', inlandG, alongG, EAST_YAW, { wallKind: 12, tone: 0.88 });
      if (gRec) {
        waterfront.push({ kind: 'careening', type: granaryType, piece: gRec.piece, x: gRec.x, y: gRec.y, z: gRec.z, yaw: EAST_YAW, width: gRec.width, length: gRec.length });
      }
    }
  }
  for (const [inlandS, alongS, yawS] of [
    [355, -162, EAST_YAW], [355, -174, EAST_YAW], [355, -142, EAST_YAW], [355, -130, EAST_YAW],
    [352, -32, EAST_YAW], [352, -20, EAST_YAW], [352, -8, EAST_YAW], [352, 4, EAST_YAW],
  ]) {
    const p = worldFromFrame(region, alongS, inlandS);
    if (heightAt(p.x, p.z) >= 0.9) {
      placeFixed(stallType, 'Nile Linen & Grain Market Stall', inlandS, alongS, yawS, { wallKind: 12, tone: 0.86, recordFurniture: true });
    }
  }
  // Open-air Old Kingdom civic, quay & ceremonial plazas so priests, porters, scribes & townsfolk actively
  // circulate across the Royal Limestone Quay, Obelisk Court, Valley Temple Forecourt, Khafre Causeway & Sphinx Plaza.
  for (const [inlandPl, alongPl] of [
    [350, -56],   // Royal Quay North Promenade
    [350, -114],  // Royal Quay South Promenade
    [378, -85],   // Obelisk & Valley Temple Forecourt
    [455, -88],   // Khafre Processional Causeway Gate
    [548, -104],  // Great Sphinx & Dream Stele Sanctuary Forecourt
    [292, -260],  // Heit el-Ghurab Workers' Village Square
    [298, 162],   // Northern Priests' Landing Square
  ]) {
    const p = worldFromFrame(region, alongPl, inlandPl);
    const py = heightAt(p.x, p.z);
    if (py >= 0.45) {
      waterfront.push({ kind: 'plaza', x: p.x, y: py, z: p.z, yaw: EAST_YAW, width: 6, length: 6 });
    }
  }

  // 7. Ceremonial Limestone Causeways stamped across the desert plateau
  const causewayPoints = (coords, w) => coords.map(([inlandC, alongC]) => {
    const p = worldFromFrame(region, alongC, inlandC);
    return [p.x, p.z, w];
  });
  paving.push(
    // Khafre Ceremonial Processional Causeway: Royal Quay -> Valley Temple -> Great Sphinx -> Pyramid of Khafre
    { kind: 'street', points: causewayPoints([[344, -85], [392, -85], [452, -85], [538, -96], [660, -114], [880, -126], [1195, -138]], 8.5) },
    // Khufu Eastern Causeway rising from the northern landing toward the Great Pyramid
    { kind: 'street', points: causewayPoints([[330, 195], [485, 225], [665, 252], [845, 272]], 8.5) },
    // Nile Riverbank Quay Road linking Heit el-Ghurab, Royal Harbor, and the Northern Hamlet
    { kind: 'street', points: causewayPoints([[280, -345], [312, -260], [350, -165], [352, -85], [350, 5], [318, 125], [295, 235]], 5.6) },
  );

  const harborWorld = worldFromFrame(region, -85, 220);
  const southNileWorld = worldFromFrame(region, -1200, typeof riverCenterAt === 'function' ? riverCenterAt(-1200) : -120);
  const northNileWorld = worldFromFrame(region, 1200, typeof riverCenterAt === 'function' ? riverCenterAt(1200) : -120);
  const seat = { name: 'Giza Royal Harbor (Akhet Khufu)', x: harborWorld.x, z: harborWorld.z, harbor: true, harbour: true, kind: 'capital', people: 6400 };
  const places = [
    seat,
    { name: 'Men-nefer (Memphis Approach)', x: southNileWorld.x, z: southNileWorld.z, harbor: true, harbour: true, kind: 'town', people: 12000 },
    { name: 'Iunu (Heliopolis Reach)', x: northNileWorld.x, z: northNileWorld.z, harbor: true, harbour: true, kind: 'town', people: 4200 },
  ];

  const blockCount = blocks.length / CITY_BLOCK_FLOATS;
  const plan = {
    blocks: new Float32Array(blocks),
    count: blockCount,
    houses,
    streets: [],
    places: [],
    gates: [],
    churches: [],
    lots,
    paving,
    standing: null,
    typed: new Float32Array(typed),
    typedTypes: new Uint32Array(typedTypes),
    typedCount: typedTypes.length,
    typedBlocks: new Uint32Array(typedBlocks),
    typedSlopes: new Float32Array(typedSlopes),
    typedAttached: new Uint8Array(typedTypes.length),
    typedRefs: new Int32Array(typedTypes.length).fill(-1),
    typedNames,
    boardBuildings: null,
    stats: {
      blocks: blockCount,
      typed: typedTypes.length,
      houses,
      streets: paving.length,
      churches: 0,
      gates: 0,
      lanes: 0,
      squares: 0,
      places: places.length,
      furlongs: 0,
      people: 6400,
      day: 0,
    },
  };

  // Tree clearance & Nile desert exclusion matching `oldWorldCountry.treesAt(x, z)`:
  // returns `{ none: true }` on the arid Giza Limestone Plateau, Saharan dunes, eastern hills, and Royal Sightline,
  // and `null` on the lush irrigated Kemet Nile floodplain banks so date/royal palms flourish beside the river.
  const shoreRad = ((region.shoreBearing ?? 270) * Math.PI) / 180;
  const inX = Math.sin(shoreRad), inZ = -Math.cos(shoreRad);
  const alX = Math.cos(shoreRad), alZ = Math.sin(shoreRad);
  const rx0 = region.x ?? 0, rz0 = region.z ?? 0;
  const treesAt = (x, z) => {
    const dx = x - rx0, dz = z - rz0;
    const inland = dx * inX + dz * inZ;
    const along = dx * alX + dz * alZ;
    const h = heightAt(x, z);
    if (inland > 455 || inland < -1720 || h > 7.8) return { none: true };
    if (inland > 180 && inland < 560 && along > -195 && along < 45) return { none: true };
    return null;
  };

  return {
    plan,
    treesAt,
    board: null,
    places,
    seat,
    inlandWater: null,
    ponds: [],
    herds: null,
    rebuildHerds: null,
    bridges: [],
    riverReaches: [],
    riverCut: null,
    chimneys: [],
    burningSites: [],
    forgeLights: [],
    constructionYards: [],
    windmillClearings: [],
    wallCurtains: [],
    watch: null,
    works: [],
    circuits: [],
    waterfront,
    furniture,
    landmarks,
  };
}
