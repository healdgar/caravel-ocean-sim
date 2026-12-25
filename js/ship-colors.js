// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The colours a ship wears and the acts of wearing them. Her ensign and masthead pennant are cloth of her assembly
// (js/vessel-detail.js), flown in her pose pass and woven by her hull shader (js/wgsl/ship-colours.js) by `code`.

// Historically grounded 16th-century & Age-of-Sail naval ensigns ("ship's colors").
export const SHIP_COLORS = Object.freeze({
  portugal: Object.freeze({
    id: 'portugal',
    code: 1,
    name: 'Kingdom of Portugal (Quinas & Cross of Christ)',
    shortLabel: 'Portugal 🇵🇹',
    faction: 'portuguese',
    isHostile: false,
    isSurrender: false,
    description: 'Royal white field bearing the crimson Order of Christ cross and the five blue escutcheons (quinas) of Lisbon.',
  }),
  castile: Object.freeze({
    id: 'castile',
    code: 2,
    name: 'Crown of Castile (Cross of Burgundy)',
    shortLabel: 'Castile / Spain 🇪🇸',
    faction: 'spanish',
    isHostile: false,
    isSurrender: false,
    description: 'White naval ensign with the crimson ragged saltire of Saint Andrew (Cruz de Borgoña) flown by Spanish naos.',
  }),
  france: Object.freeze({
    id: 'france',
    code: 3,
    name: 'Kingdom of France (Pavillon Royal / Huguenot)',
    shortLabel: 'France 🇫🇷',
    faction: 'french',
    isHostile: false,
    isSurrender: false,
    description: 'Maritime blue field quartered by a white cross with gold fleurs-de-lis flown by Norman and La Rochelle vessels.',
  }),
  basque: Object.freeze({
    id: 'basque',
    code: 4,
    name: 'Señorío de Vizcaya (Biscayan Merchant Colors)',
    shortLabel: 'Vizcaya / Basque',
    faction: 'basque',
    isHostile: false,
    isSurrender: false,
    description: 'Crimson and white merchant ensign of Bilbao and San Sebastián iron-and-wool traders.',
  }),
  england: Object.freeze({
    id: 'england',
    code: 5,
    name: 'Kingdom of England (Tudor St. George Cross)',
    shortLabel: 'England 🏴󠁧󠁢󠁥󠁮󠁧󠁿',
    faction: 'english',
    isHostile: false,
    isSurrender: false,
    description: 'White field quartered by the red cross of Saint George.',
  }),
  'jolly-roger': Object.freeze({
    id: 'jolly-roger',
    code: 6,
    name: 'Jolly Roger (Pirate / Sea-Rover Colors)',
    shortLabel: 'Jolly Roger 🏴‍☠️',
    faction: 'pirate',
    isHostile: true,
    isSurrender: false,
    description: 'Black sea-rover ensign bearing a white skull and crossed bones to demand immediate surrender.',
  }),
  'blood-flag': Object.freeze({
    id: 'blood-flag',
    code: 7,
    name: 'Sans Quartier (Red Flag of No Quarter)',
    shortLabel: 'Blood Flag 🚩',
    faction: 'corsair',
    isHostile: true,
    isSurrender: false,
    description: 'Solid crimson battle banner signalling combat to the death without quarter.',
  }),
  surrender: Object.freeze({
    id: 'surrender',
    code: 8,
    name: 'White Flag of Surrender (Struck Colors)',
    shortLabel: 'Surrendered 🏳️',
    faction: 'neutral',
    isHostile: false,
    isSurrender: true,
    description: 'Plain white flag hoisted after striking national colors to signal surrender and ask for quarter.',
  }),
  'indigenous-confederacy': Object.freeze({
    id: 'indigenous-confederacy',
    code: 9,
    name: 'Sovereign Indigenous Confederacy (Wampum & Sun Zemi Banner)',
    shortLabel: 'Indigenous Confederacy ☀️',
    faction: 'indigenous',
    isHostile: false,
    isSurrender: false,
    description: 'Wampum-indigo and terracotta-ochre treaty banner bearing a golden Guanín sun disc and white shell-wampum belt.',
  }),
  netherlands: Object.freeze({
    id: 'netherlands',
    code: 10,
    name: 'States of Holland (Prinsenvlag)',
    shortLabel: 'Netherlands 🇳🇱',
    faction: 'dutch',
    isHostile: false,
    isSurrender: false,
    description: 'The Prince\'s Flag of orange, white and blue in three bands, flown by Dutch ships from the Revolt.',
  }),
  venice: Object.freeze({
    id: 'venice',
    code: 13,
    name: 'Most Serene Republic of Venice (Banner of St. Mark)',
    shortLabel: 'Venice 🦁',
    faction: 'venetian',
    isHostile: false,
    isSurrender: false,
    description: 'Crimson banner of the Serenissima bearing the golden winged Lion of St. Mark.',
  }),
  ottoman: Object.freeze({
    id: 'ottoman',
    code: 14,
    name: 'Sublime Ottoman Porte (Imperial Crescent Banner)',
    shortLabel: 'Ottoman 🌙',
    faction: 'ottoman',
    isHostile: false,
    isSurrender: false,
    description: 'Imperial crimson naval banner bearing the golden hilal crescent and star of Constantinople.',
  }),
  barbary: Object.freeze({
    id: 'barbary',
    code: 15,
    name: 'Barbary Regency Corsairs (Algiers & Salé)',
    shortLabel: 'Barbary 🌙',
    faction: 'barbary',
    isHostile: true,
    isSurrender: false,
    description: 'Emerald-green and crimson Maghrebi corsair banner bearing a white crescent and Zulfiqar twin-bladed scimitar.',
  }),
  'arab-dhow': Object.freeze({
    id: 'arab-dhow',
    code: 16,
    name: 'Arabian Sea & Swahili Monsoon Traders (Hormuz · Oman · Kilwa)',
    shortLabel: 'Arabian Sea / Swahili',
    faction: 'arab',
    isHostile: false,
    isSurrender: false,
    description: 'Carmine-crimson monsoon banner with serrated white hoist and golden crescent medallion flown by Omani, Hormuzi, and Swahili dhows.',
  }),
  gujarat: Object.freeze({
    id: 'gujarat',
    code: 17,
    name: 'Sultanate of Gujarat & Malabar Maritime League (Calicut · Diu)',
    shortLabel: 'Malabar / Gujarat',
    faction: 'malabar',
    isHostile: false,
    isSurrender: false,
    description: 'Saffron-vermilion monsoon ensign bearing a radiant eight-ray golden sun disc flown by Gujarati merchantmen and Zamorin Malabar flotillas.',
  }),
  ming: Object.freeze({
    id: 'ming',
    code: 18,
    name: 'Great Ming Maritime Fleet (Quanzhou · Macau · Nanyang)',
    shortLabel: 'Ming China 🐉',
    faction: 'asian',
    isHostile: false,
    isSurrender: false,
    description: 'Imperial gold-yellow silk banner with vermilion frame and crimson seal medallion flown by Fujian junks and Nanyang jongs.',
  }),
  japan: Object.freeze({
    id: 'japan',
    code: 19,
    name: 'Sengoku / Nanban Japan Maritime Banner (Kyushu · Nagasaki)',
    shortLabel: 'Japan 🇯🇵',
    faction: 'asian',
    isHostile: false,
    isSurrender: false,
    description: 'White silk Hinomaru crimson sun-disc ensign with deep indigo border bands flown by Kyushu and Red Seal vessels.',
  }),
  'ming-japan': Object.freeze({
    id: 'ming-japan',
    code: 18,
    name: 'East & Southeast Asian Junk Fleet (Ming · Ryukyu · Nagasaki · Malacca)',
    shortLabel: 'East Asia / Junk Fleet',
    faction: 'asian',
    isHostile: false,
    isSurrender: false,
    description: 'Imperial gold-and-vermilion trading banner flown by ocean-going Fujian junks, Malay jongs, and Kyushu Red Seal ships.',
  }),
  'ancient-egypt': Object.freeze({
    id: 'ancient-egypt',
    code: 20,
    name: 'Old Kingdom of Egypt (Royal Solar Standard of Giza)',
    shortLabel: 'Ancient Egypt ☀️',
    faction: 'egyptian',
    isHostile: false,
    isSurrender: false,
    description: 'Bleached Nile linen standard bordered in lapis-lazuli blue and ochre gold, bearing the winged solar disc of Ra.',
  }),
  norse: Object.freeze({
    id: 'norse',
    code: 21,
    name: 'Norse Sea-King Banner (Viking Age Vestfold & Fjord Fleet)',
    shortLabel: 'Norse / Viking 🪶',
    faction: 'norse',
    isHostile: false,
    isSurrender: false,
    description: 'Madder-dyed oxblood wool banner trimmed in iron grey and ochre bearing a dark raven-wing sea-king emblem.',
  }),
  usa: Object.freeze({
    id: 'usa',
    code: 22,
    name: 'United States Merchant Ensign (1851 Clipper Ship)',
    shortLabel: 'United States 🇺🇸',
    faction: 'american',
    isHostile: false,
    isSurrender: false,
    description: 'Crimson-and-white striped ensign with deep navy canton and gold star cluster flown by American extreme clippers.',
  }),
});

export const DEFAULT_SHIP_COLORS = 'portugal';

// The colours a crown's ships wear (a port's record names its crown: js/coastal-world.js).
export const CROWN_SHIP_COLORS = Object.freeze({
  spain: 'castile',
  portugal: 'portugal',
  england: 'england',
  france: 'france',
  netherlands: 'netherlands',
  venice: 'venice',
  ottoman: 'ottoman',
  barbary: 'barbary',
  morocco: 'barbary',
  oman: 'arab-dhow',
  egypt: 'arab-dhow',
  swahili: 'arab-dhow',
  gujarat: 'gujarat',
  malabar: 'gujarat',
  aceh: 'arab-dhow',
  ming: 'ming',
  japan: 'japan',
});
export const crownShipColors = (crown) => SHIP_COLORS[CROWN_SHIP_COLORS[crown] ?? ''] ?? null;

export function getShipColorsInfo(colorsId) {
  return SHIP_COLORS[colorsId] ?? SHIP_COLORS[DEFAULT_SHIP_COLORS];
}

export function setVesselColors(boat, colorsId) {
  if (!boat) return getShipColorsInfo(DEFAULT_SHIP_COLORS);
  const info = getShipColorsInfo(colorsId);
  boat.colors = info.id;
  if (info.isSurrender) {
    if (boat.damage) boat.damage.surrendered = true;
  } else if (boat.damage && boat.damage.surrendered && colorsId !== 'surrender') {
    boat.damage.surrendered = false;
    boat.damage.surrenderReason = null;
  }
  return info;
}

export function hoistBattleColors(boat, battleColorsId = 'jolly-roger') {
  if (!boat || boat.damage?.surrendered) return getShipColorsInfo(boat?.colors);
  if (!boat.falseColors && boat.colors && boat.colors !== battleColorsId) {
    boat.falseColors = boat.colors;
  }
  return setVesselColors(boat, battleColorsId);
}

export function strikeVesselColors(boat, reason = 'Struck colors') {
  if (!boat) return null;
  if (boat.colors && boat.colors !== 'surrender') {
    boat.previousColors = boat.colors;
  }
  boat.colors = 'surrender';
  boat.sailSet = 0;
  boat.targetSpeed = 0;
  if (boat.damage) {
    const alreadySurrendered = Boolean(boat.damage.surrendered);
    boat.damage.surrendered = true;
    boat.damage.surrenderReason = reason;
    boat.damage.moraleState = 'broken';
    if (!alreadySurrendered) {
      boat.onSurrender?.(boat, boat.damage, reason);
    }
  }
  return SHIP_COLORS.surrender;
}
