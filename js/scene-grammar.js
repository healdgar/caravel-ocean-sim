// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Unified Declarative World, Scene & Biome Grammar for Waterworld.
// Composes physical climate/orographic snowpack, geology, hydrology, fauna ecology, maritime traffic,
// urban paving/contact-AO, economy rhythm, and weather-front manifests into one inspectable blueprint
// so procedural coasts, eras, and curated landmarks share a single rule language without per-locale hacks.

export const SCENE_GRAMMAR_VERSION = 1;

export const BIOME_MANIFESTS = Object.freeze({
  'polar-sea-ice': Object.freeze({
    id: 'polar-sea-ice',
    label: 'Antarctic & Polar Pack Ice, Glacial Shelves & Tabular Bergs',
    climate: Object.freeze({
      orographicChillC: 4.5,
      lapseRateCPerM: 0.0082,
      alpineTimberlineC: 9.0,
      maxTreeSlope: 0.40,
    }),
    geology: Object.freeze({ bedrockStyle: 'volcanic-basalt', allowSyntheticDunes: false }),
    hydrology: Object.freeze({ waterClarity: 0.62, swellExposure: 0.78 }),
    seaIce: Object.freeze({ active: true, density: 0.78, tabularBergs: 18, pinnacleBergs: 14 }),
    fauna: Object.freeze({
      realm: 'subpolar-pelagic',
      deerMul: 0, deerScale: 1.0, rabbitMul: 0, pigeonMul: 0,
      gullMul: 1.85, seabirdScale: 1.60, camelMul: 0, parrotMul: 0, pelicanMul: 0,
      isTropical: false,
      approachOrbits: Object.freeze([
        Object.freeze({ along: 0, inland: -620, r: 100, alt: 14 }),
        Object.freeze({ along: -190, inland: -460, r: 112, alt: 18 }),
        Object.freeze({ along: 210, inland: -320, r: 108, alt: 22 }),
        Object.freeze({ along: -160, inland: -140, r: 115, alt: 26 }),
      ]),
    }),
  }),
  'subpolar-pelagic': Object.freeze({
    id: 'subpolar-pelagic',
    label: 'Subpolar Pelagic & Fjord Headland',
    climate: Object.freeze({
      orographicChillC: 2.8,
      lapseRateCPerM: 0.0078,
      alpineTimberlineC: 9.2,
      maxTreeSlope: 0.56,
    }),
    geology: Object.freeze({ bedrockStyle: 'volcanic-basalt', allowSyntheticDunes: false }),
    hydrology: Object.freeze({ waterClarity: 0.42, swellExposure: 1.35 }),
    fauna: Object.freeze({
      realm: 'subpolar-pelagic',
      deerMul: 0, deerScale: 1.0, rabbitMul: 0, pigeonMul: 0,
      gullMul: 1.65, seabirdScale: 1.55, camelMul: 0, parrotMul: 0, pelicanMul: 0,
      isTropical: false,
      approachOrbits: Object.freeze([
        Object.freeze({ along: 0, inland: -680, r: 105, alt: 15 }),
        Object.freeze({ along: -180, inland: -520, r: 115, alt: 20 }),
        Object.freeze({ along: 220, inland: -340, r: 110, alt: 22 }),
        Object.freeze({ along: -240, inland: -160, r: 115, alt: 26 }),
        Object.freeze({ along: 0, inland: 80, r: 85, alt: 38 }),
      ]),
    }),
  }),
  'boreal-fjord': Object.freeze({
    id: 'boreal-fjord',
    label: 'Boreal Conifer & Glaciated Coast',
    climate: Object.freeze({
      orographicChillC: 1.6,
      lapseRateCPerM: 0.0070,
      alpineTimberlineC: 9.2,
      maxTreeSlope: 0.68,
    }),
    geology: Object.freeze({ bedrockStyle: 'striated-metamorphic', allowSyntheticDunes: false }),
    hydrology: Object.freeze({ waterClarity: 0.50, swellExposure: 1.12 }),
    fauna: Object.freeze({
      realm: 'temperate',
      deerMul: 0.9, deerScale: 1.05, rabbitMul: 0.85, pigeonMul: 0.75,
      gullMul: 1.25, seabirdScale: 1.15, camelMul: 0, parrotMul: 0, pelicanMul: 0,
      isTropical: false,
    }),
  }),
  'temperate-oceanic': Object.freeze({
    id: 'temperate-oceanic',
    label: 'Temperate Oceanic & Estuarine Coast',
    climate: Object.freeze({
      orographicChillC: 0.6,
      lapseRateCPerM: 0.0065,
      alpineTimberlineC: 9.2,
      maxTreeSlope: 0.86,
    }),
    geology: Object.freeze({ bedrockStyle: 'granitic', allowSyntheticDunes: false }),
    hydrology: Object.freeze({ waterClarity: 0.56, swellExposure: 1.0 }),
    fauna: Object.freeze({
      realm: 'temperate',
      deerMul: 1.0, deerScale: 1.0, rabbitMul: 1.0, pigeonMul: 1.0,
      gullMul: 1.0, seabirdScale: 1.0, camelMul: 0, parrotMul: 0, pelicanMul: 0,
      isTropical: false,
    }),
  }),
  'mediterranean': Object.freeze({
    id: 'mediterranean',
    label: 'Mediterranean Limestone & Olive Coast',
    climate: Object.freeze({
      orographicChillC: 0.5,
      lapseRateCPerM: 0.0065,
      alpineTimberlineC: 9.5,
      maxTreeSlope: 0.88,
    }),
    geology: Object.freeze({ bedrockStyle: 'limestone', allowSyntheticDunes: false }),
    hydrology: Object.freeze({ waterClarity: 0.82, swellExposure: 0.88 }),
    fauna: Object.freeze({
      realm: 'temperate',
      deerMul: 0.85, deerScale: 0.96, rabbitMul: 1.0, pigeonMul: 1.0,
      gullMul: 1.1, seabirdScale: 1.0, camelMul: 0, parrotMul: 0, pelicanMul: 0,
      isTropical: false,
    }),
  }),
  'subtropical-humid': Object.freeze({
    id: 'subtropical-humid',
    label: 'Humid Subtropical Bay & Monsoon Headland',
    climate: Object.freeze({
      orographicChillC: 0.3,
      lapseRateCPerM: 0.0062,
      alpineTimberlineC: 9.8,
      maxTreeSlope: 0.88,
    }),
    geology: Object.freeze({ bedrockStyle: 'granitic', allowSyntheticDunes: false }),
    hydrology: Object.freeze({ waterClarity: 0.78, swellExposure: 0.94 }),
    fauna: Object.freeze({
      realm: 'tropical',
      deerMul: 0.65, deerScale: 0.84, rabbitMul: 0.60, pigeonMul: 0.85,
      gullMul: 1.20, seabirdScale: 1.0, camelMul: 0, parrotMul: 0.75, pelicanMul: 0.90,
      isTropical: true,
    }),
  }),
  'tropical-rainforest': Object.freeze({
    id: 'tropical-rainforest',
    label: 'Tropical Lagoon, Palm Strand & Ceiba Forest',
    climate: Object.freeze({
      orographicChillC: 0.2,
      lapseRateCPerM: 0.0060,
      alpineTimberlineC: 10.0,
      maxTreeSlope: 0.90,
    }),
    geology: Object.freeze({ bedrockStyle: 'carbonate-coral', allowSyntheticDunes: false }),
    hydrology: Object.freeze({ waterClarity: 0.96, swellExposure: 0.82 }),
    fauna: Object.freeze({
      realm: 'tropical',
      deerMul: 0.65, deerScale: 0.78, rabbitMul: 0.55, pigeonMul: 0.85,
      gullMul: 1.25, seabirdScale: 1.0, camelMul: 0, parrotMul: 1.0, pelicanMul: 1.0,
      isTropical: true,
    }),
  }),
  'volcanic-island': Object.freeze({
    id: 'volcanic-island',
    label: 'Steep Volcanic Island & Cloud-Forest Cone',
    climate: Object.freeze({
      orographicChillC: 1.1,
      lapseRateCPerM: 0.0068,
      alpineTimberlineC: 9.5,
      maxTreeSlope: 0.95,
    }),
    geology: Object.freeze({ bedrockStyle: 'volcanic-basalt', allowSyntheticDunes: false }),
    hydrology: Object.freeze({ waterClarity: 0.88, swellExposure: 1.15 }),
    fauna: Object.freeze({
      realm: 'oceanic-island',
      deerMul: 0, deerScale: 1.0, rabbitMul: 0.45, pigeonMul: 0.88,
      gullMul: 1.35, seabirdScale: 1.08, camelMul: 0, parrotMul: 0.75, pelicanMul: 0.85,
      isTropical: true,
    }),
  }),
  'semi-arid-steppe': Object.freeze({
    id: 'semi-arid-steppe',
    label: 'Semi-Arid Steppe & Dry Scrub Coast',
    climate: Object.freeze({
      orographicChillC: 0.4,
      lapseRateCPerM: 0.0065,
      alpineTimberlineC: 9.5,
      maxTreeSlope: 0.85,
    }),
    geology: Object.freeze({ bedrockStyle: 'red-sandstone', allowSyntheticDunes: true }),
    hydrology: Object.freeze({ waterClarity: 0.84, swellExposure: 0.96 }),
    fauna: Object.freeze({
      realm: 'semi-arid',
      deerMul: 0.20, deerScale: 0.86, rabbitMul: 0.55, pigeonMul: 0.80,
      gullMul: 1.20, seabirdScale: 1.0, camelMul: 0.75, parrotMul: 0.35, pelicanMul: 0.75,
      isTropical: false,
    }),
  }),
  'hyper-arid-desert': Object.freeze({
    id: 'hyper-arid-desert',
    label: 'Hyper-Arid Erg, Dune Field & Caliche Coast',
    climate: Object.freeze({
      orographicChillC: 0.3,
      lapseRateCPerM: 0.0065,
      alpineTimberlineC: 9.8,
      maxTreeSlope: 0.85,
    }),
    geology: Object.freeze({ bedrockStyle: 'red-sandstone', allowSyntheticDunes: true }),
    hydrology: Object.freeze({ waterClarity: 0.82, swellExposure: 0.90 }),
    fauna: Object.freeze({
      realm: 'desert',
      deerMul: 0, deerScale: 1.0, rabbitMul: 0.30, pigeonMul: 0.65,
      gullMul: 1.45, seabirdScale: 1.0, camelMul: 1.0, parrotMul: 0, pelicanMul: 1.0,
      isTropical: false,
    }),
  }),
  'river-oasis': Object.freeze({
    id: 'river-oasis',
    label: 'Irrigated Alluvial River Corridor & Desert Escarpment',
    climate: Object.freeze({
      orographicChillC: 0.2,
      lapseRateCPerM: 0.0065,
      alpineTimberlineC: 9.8,
      maxTreeSlope: 0.85,
    }),
    geology: Object.freeze({ bedrockStyle: 'limestone', allowSyntheticDunes: true }),
    hydrology: Object.freeze({ waterClarity: 0.36, swellExposure: 0.14 }),
    fauna: Object.freeze({
      realm: 'desert',
      deerMul: 0, deerScale: 1.0, rabbitMul: 0.35, pigeonMul: 0.75,
      gullMul: 1.35, seabirdScale: 1.0, camelMul: 0.85, parrotMul: 0, pelicanMul: 1.10,
      isTropical: false,
      approachOrbits: Object.freeze([
        Object.freeze({ along: -120, inland: -60, r: 65, alt: 11 }),
        Object.freeze({ along: 140, inland: -90, r: 72, alt: 13 }),
        Object.freeze({ along: -340, inland: -40, r: 78, alt: 14 }),
        Object.freeze({ along: 360, inland: -60, r: 76, alt: 12 }),
      ]),
    }),
  }),
});

export const ERA_CULTURE_MANIFESTS = Object.freeze({
  'ancient-egypt': Object.freeze({
    id: 'ancient-egypt',
    label: 'Old Kingdom Nile (c. 2550 BCE)',
    maritime: Object.freeze({ vesselRealm: 'ancient-nile', spawnRoadstead: false, spawnHarborShuttles: true, defaultCrown: 'egypt' }),
    urban: Object.freeze({ pavingStyle: 'limestone-quay', plazaPavedVal: 0.86, courtyardApronM: 3.0, quayApronM: 12.0, buildingContactAoM: 2.6 }),
    economy: Object.freeze({ marketIntensity: 0.75, stapleGoods: Object.freeze(['limestone', 'grain', 'linen', 'cedar', 'copper']) }),
    waterfront: Object.freeze({ quayBaySpacingM: 6.4, clusterDensity: 0.72, primaryCargo: Object.freeze(['water-amphora', 'grain-sacks', 'wicker-basket']), secondaryCargo: Object.freeze(['cloth-bale', 'rope-coil', 'wooden-bucket']) }),
  }),
  'precontact-indigenous': Object.freeze({
    id: 'precontact-indigenous',
    label: 'Pre-Contact Indigenous Coast',
    maritime: Object.freeze({ vesselRealm: 'indigenous', spawnRoadstead: false, spawnHarborShuttles: false, defaultCrown: 'indigenous' }),
    urban: Object.freeze({ pavingStyle: 'packed-earth', plazaPavedVal: 0.22, courtyardApronM: 1.6, quayApronM: 0.0, buildingContactAoM: 2.0 }),
    economy: Object.freeze({ marketIntensity: 0.65, stapleGoods: Object.freeze(['cassava', 'maize', 'cotton', 'fish', 'shell']) }),
    waterfront: Object.freeze({ quayBaySpacingM: 8.0, clusterDensity: 0.0, primaryCargo: Object.freeze(['wicker-basket']), secondaryCargo: Object.freeze(['water-amphora']) }),
  }),
  'desolate-cape': Object.freeze({
    id: 'desolate-cape',
    label: 'Uninhabited Ocean Cape',
    maritime: Object.freeze({ vesselRealm: 'desolate', spawnRoadstead: false, spawnHarborShuttles: false, defaultCrown: 'neutral' }),
    urban: Object.freeze({ pavingStyle: 'none', plazaPavedVal: 0.0, courtyardApronM: 0.0, quayApronM: 0.0, buildingContactAoM: 0.0 }),
    economy: Object.freeze({ marketIntensity: 0.0, stapleGoods: Object.freeze([]) }),
    waterfront: Object.freeze({ quayBaySpacingM: 12.0, clusterDensity: 0.0, primaryCargo: Object.freeze([]), secondaryCargo: Object.freeze([]) }),
  }),
  'iberian-atlantic-1550': Object.freeze({
    id: 'iberian-atlantic-1550',
    label: '16th-Century Atlantic & Spanish Main Port',
    maritime: Object.freeze({ vesselRealm: 'atlantic', spawnRoadstead: true, spawnHarborShuttles: true, defaultCrown: 'portugal' }),
    urban: Object.freeze({ pavingStyle: 'calcada', plazaPavedVal: 0.92, courtyardApronM: 4.5, quayApronM: 18.0, buildingContactAoM: 2.8 }),
    economy: Object.freeze({ marketIntensity: 1.0, stapleGoods: Object.freeze(['wine', 'olive-oil', 'salt', 'spices', 'cloth', 'silver']) }),
    waterfront: Object.freeze({ quayBaySpacingM: 5.4, clusterDensity: 0.96, primaryCargo: Object.freeze(['oak-barrel', 'cargo-crate', 'grain-sacks']), secondaryCargo: Object.freeze(['cloth-bale', 'wicker-basket', 'water-amphora']) }),
  }),
  'ming-nanyang-1550': Object.freeze({
    id: 'ming-nanyang-1550',
    label: 'Ming & Nanyang Trading Port',
    maritime: Object.freeze({ vesselRealm: 'asia', spawnRoadstead: true, spawnHarborShuttles: true, defaultCrown: 'ming' }),
    urban: Object.freeze({ pavingStyle: 'flagstone', plazaPavedVal: 0.88, courtyardApronM: 4.0, quayApronM: 15.0, buildingContactAoM: 2.6 }),
    economy: Object.freeze({ marketIntensity: 1.0, stapleGoods: Object.freeze(['silk', 'porcelain', 'tea', 'pepper', 'silver']) }),
    waterfront: Object.freeze({ quayBaySpacingM: 5.6, clusterDensity: 0.94, primaryCargo: Object.freeze(['cargo-crate', 'cloth-bale', 'water-amphora']), secondaryCargo: Object.freeze(['wicker-basket', 'grain-sacks', 'oak-barrel']) }),
  }),
  'indian-ocean-1550': Object.freeze({
    id: 'indian-ocean-1550',
    label: 'Monsoon Indian Ocean & Swahili Emporium',
    maritime: Object.freeze({ vesselRealm: 'indian', spawnRoadstead: true, spawnHarborShuttles: true, defaultCrown: 'oman' }),
    urban: Object.freeze({ pavingStyle: 'coral-cobble', plazaPavedVal: 0.84, courtyardApronM: 3.6, quayApronM: 14.0, buildingContactAoM: 2.5 }),
    economy: Object.freeze({ marketIntensity: 0.95, stapleGoods: Object.freeze(['pepper', 'cloves', 'cotton', 'horses', 'frankincense']) }),
    waterfront: Object.freeze({ quayBaySpacingM: 5.8, clusterDensity: 0.90, primaryCargo: Object.freeze(['cloth-bale', 'grain-sacks', 'water-amphora']), secondaryCargo: Object.freeze(['wicker-basket', 'cargo-crate', 'oak-barrel']) }),
  }),
  'ottoman-med-1550': Object.freeze({
    id: 'ottoman-med-1550',
    label: 'Mediterranean & Ottoman Maritime Hub',
    maritime: Object.freeze({ vesselRealm: 'med', spawnRoadstead: true, spawnHarborShuttles: true, defaultCrown: 'ottoman' }),
    urban: Object.freeze({ pavingStyle: 'flagstone', plazaPavedVal: 0.90, courtyardApronM: 4.2, quayApronM: 16.0, buildingContactAoM: 2.7 }),
    economy: Object.freeze({ marketIntensity: 1.0, stapleGoods: Object.freeze(['silk', 'grain', 'olive-oil', 'spices', 'wool']) }),
    waterfront: Object.freeze({ quayBaySpacingM: 5.6, clusterDensity: 0.94, primaryCargo: Object.freeze(['water-amphora', 'cloth-bale', 'oak-barrel']), secondaryCargo: Object.freeze(['grain-sacks', 'wicker-basket', 'cargo-crate']) }),
  }),
  'clipper-age-1850': Object.freeze({
    id: 'clipper-age-1850',
    label: 'Mid-19th-Century Clipper & Cape Route',
    maritime: Object.freeze({ vesselRealm: 'atlantic', spawnRoadstead: true, spawnHarborShuttles: true, defaultCrown: 'usa' }),
    urban: Object.freeze({ pavingStyle: 'calcada', plazaPavedVal: 0.92, courtyardApronM: 4.5, quayApronM: 16.0, buildingContactAoM: 2.8 }),
    economy: Object.freeze({ marketIntensity: 1.0, stapleGoods: Object.freeze(['tea', 'wool', 'gold', 'timber', 'coal']) }),
    waterfront: Object.freeze({ quayBaySpacingM: 5.4, clusterDensity: 0.96, primaryCargo: Object.freeze(['cargo-crate', 'oak-barrel', 'cloth-bale']), secondaryCargo: Object.freeze(['grain-sacks', 'rope-coil', 'wooden-bucket']) }),
  }),
});

export const WEATHER_FRONT_MANIFESTS = Object.freeze({
  clear: Object.freeze({ id: 'clear', clouds: 0.24, rain: 0, thunder: 0, haze: 1.0, frontKind: 0, frontStrength: 0 }),
  'trade-breeze': Object.freeze({ id: 'trade-breeze', clouds: 0.36, rain: 0, thunder: 0, haze: 0.85, frontKind: 0, frontStrength: 0.15 }),
  'golden-sunset': Object.freeze({ id: 'golden-sunset', clouds: 0.42, rain: 0, thunder: 0, haze: 0.92, frontKind: 0, frontStrength: 0.10 }),
  overcast: Object.freeze({ id: 'overcast', clouds: 0.86, rain: 0, thunder: 0, haze: 1.6, frontKind: 1, frontStrength: 0.65 }),
  mist: Object.freeze({ id: 'mist', clouds: 0.68, rain: 0.08, thunder: 0, haze: 1.75, frontKind: 1, frontStrength: 0.45 }),
  squall: Object.freeze({ id: 'squall', clouds: 0.82, rain: 0.34, thunder: 0.25, haze: 0.95, frontKind: 2, frontStrength: 0.78 }),
  'furious-fifties-gale': Object.freeze({ id: 'furious-fifties-gale', clouds: 0.78, rain: 0.22, thunder: 0, haze: 0.65, frontKind: 2, frontStrength: 0.85, precipitation: 2 }),
});

export function resolveSceneBiomeKey(region = null, climateProfile = null) {
  const lat = Number(region?.latitude ?? climateProfile?.latitude);
  const arch = String(region?.coastalArchetype ?? '').toLowerCase();
  const koppen = String(climateProfile?.koppenCode ?? region?.koppenCode ?? region?.climate?.koppenCode ?? '');
  const clim = String(climateProfile?.climate ?? region?.climate?.climate ?? region?.climate ?? '').toLowerCase();
  if (arch === 'river-corridor' && (clim === 'arid' || koppen === 'BWh' || koppen === 'BWk' || region?.id === 'giza-nile')) {
    return 'river-oasis';
  }
  if (Boolean(region?.seaIce) || koppen === 'EF' || (Number.isFinite(lat) && (lat <= -59.5 || lat >= 72))) {
    return 'polar-sea-ice';
  }
  if ((Number.isFinite(lat) && Math.abs(lat) >= 48 && (clim === 'subpolar' || arch === 'fjord-cliff' || lat <= -48)) || koppen === 'ET') {
    return 'subpolar-pelagic';
  }
  if (clim === 'subpolar' || clim === 'boreal' || koppen === 'Dfc' || (Number.isFinite(lat) && Math.abs(lat) >= 54)) {
    return 'boreal-fjord';
  }
  if (koppen === 'BWh' || koppen === 'BWk' || Boolean(climateProfile?.isHyperAridDesert)) {
    return 'hyper-arid-desert';
  }
  if (koppen === 'BSh' || koppen === 'BSk' || clim === 'arid') {
    return 'semi-arid-steppe';
  }
  if (arch === 'volcanic-island') {
    return 'volcanic-island';
  }
  if (clim === 'tropical' || koppen === 'Af' || koppen === 'Am' || koppen === 'Aw') {
    return 'tropical-rainforest';
  }
  if (clim === 'subtropical' || koppen === 'Cfa' || koppen === 'Cwa') {
    return 'subtropical-humid';
  }
  if (clim === 'mediterranean' || koppen === 'Csa' || koppen === 'Csb') {
    return 'mediterranean';
  }
  return 'temperate-oceanic';
}

export function resolveSceneEraKey(region = null, port = null, yearOverride = null) {
  const id = String(port?.id ?? port?.regionId ?? region?.id ?? '').toLowerCase();
  const crown = String(port?.crown ?? region?.crown ?? '').toLowerCase();
  const yr = Number(yearOverride ?? region?.year ?? port?.year);
  if (id === 'giza-nile' || crown === 'egypt' || (Number.isFinite(yr) && yr < 0 && region?.coastalArchetype === 'river-corridor')) {
    return 'ancient-egypt';
  }
  const hasColonial = Boolean(port?.hasColonialPort || region?.hasColonialPort);
  const hasIndig = Boolean(port?.hasIndigenousSettlement || region?.hasIndigenousSettlement || region?.indigenous);
  if (hasIndig && !hasColonial) {
    return 'precontact-indigenous';
  }
  if (id === 'cape-horn' || id === 'elephant-island' || Boolean(region?.seaIce) || (region?.coastalArchetype === 'fjord-cliff' && !hasColonial && !port?.hasTown && !hasIndig)) {
    return 'desolate-cape';
  }
  const lon = Number(region?.longitude ?? port?.longitude ?? port?.lon);
  const lat = Number(region?.latitude ?? port?.latitude ?? port?.lat);
  if (/malacca|macau|nagasaki|manila|batavia/.test(id) || (Number.isFinite(lon) && Number.isFinite(lat) && lon >= 94 && lat >= -18 && lat <= 45)) {
    return 'ming-nanyang-1550';
  }
  if (/goa|calicut|hormuz|kilwa|mombasa/.test(id) || (Number.isFinite(lon) && Number.isFinite(lat) && lon >= 32 && lon < 94 && lat >= -26 && lat <= 30)) {
    return 'indian-ocean-1550';
  }
  if (/venice|algiers|alexandria|istanbul/.test(id) || (Number.isFinite(lon) && Number.isFinite(lat) && lon >= -2 && lon <= 38 && lat >= 30 && lat <= 46)) {
    return 'ottoman-med-1550';
  }
  if (Number.isFinite(yr) && yr >= 1825) {
    return 'clipper-age-1850';
  }
  return 'iberian-atlantic-1550';
}

export function sceneSeaIceProfile(region = null, climateProfile = null) {
  const biomeKey = resolveSceneBiomeKey(region, climateProfile);
  const spec = region?.seaIce ?? BIOME_MANIFESTS[biomeKey]?.seaIce ?? null;
  if (!spec || spec.active === false) {
    return Object.freeze({ active: false, density: 0, tabularBergs: 0, pinnacleBergs: 0 });
  }
  return Object.freeze({
    active: true,
    density: Number.isFinite(spec.density) ? spec.density : 0.72,
    tabularBergs: Number.isFinite(spec.tabularBergs) ? spec.tabularBergs : 14,
    pinnacleBergs: Number.isFinite(spec.pinnacleBergs) ? spec.pinnacleBergs : 10,
  });
}

export function sceneOrographicSnowProfile(region = null, climateProfile = null) {
  const biomeKey = resolveSceneBiomeKey(region, climateProfile);
  const base = BIOME_MANIFESTS[biomeKey]?.climate ?? BIOME_MANIFESTS['temperate-oceanic'].climate;
  const exposedIslandBoost = region?.steepIslandDem ? 0.65 : 0;
  return Object.freeze({
    biomeKey,
    orographicChillC: base.orographicChillC + exposedIslandBoost,
    lapseRateCPerM: base.lapseRateCPerM,
    alpineTimberlineC: base.alpineTimberlineC,
    maxTreeSlope: base.maxTreeSlope,
  });
}

export function scenePavingProfile(region = null, port = null, yearOverride = null) {
  const eraKey = resolveSceneEraKey(region, port, yearOverride);
  return ERA_CULTURE_MANIFESTS[eraKey]?.urban ?? ERA_CULTURE_MANIFESTS['iberian-atlantic-1550'].urban;
}

export function sceneMaritimeProfile(region = null, port = null, yearOverride = null) {
  const eraKey = resolveSceneEraKey(region, port, yearOverride);
  return ERA_CULTURE_MANIFESTS[eraKey]?.maritime ?? ERA_CULTURE_MANIFESTS['iberian-atlantic-1550'].maritime;
}

export function sceneWaterfrontProfile(region = null, port = null, yearOverride = null) {
  const eraKey = resolveSceneEraKey(region, port, yearOverride);
  return ERA_CULTURE_MANIFESTS[eraKey]?.waterfront ?? ERA_CULTURE_MANIFESTS['iberian-atlantic-1550'].waterfront;
}

export function composeSceneManifest({ region = null, port = null, climate = null, year = null, weather = 'clear', overrides = null } = {}) {
  const biomeKey = resolveSceneBiomeKey(region, climate);
  const eraKey = resolveSceneEraKey(region, port, year);
  const weatherKey = WEATHER_FRONT_MANIFESTS[weather] ? weather : 'clear';
  const biome = BIOME_MANIFESTS[biomeKey];
  const era = ERA_CULTURE_MANIFESTS[eraKey];
  const front = WEATHER_FRONT_MANIFESTS[weatherKey];
  return Object.freeze({
    version: SCENE_GRAMMAR_VERSION,
    biomeKey,
    eraKey,
    weatherKey,
    climate: Object.freeze({ ...biome.climate, ...(overrides?.climate ?? {}) }),
    geology: Object.freeze({ ...biome.geology, ...(overrides?.geology ?? {}) }),
    hydrology: Object.freeze({ ...biome.hydrology, ...(overrides?.hydrology ?? {}) }),
    fauna: Object.freeze({ ...biome.fauna, ...(overrides?.fauna ?? {}) }),
    maritime: Object.freeze({ ...era.maritime, ...(overrides?.maritime ?? {}) }),
    urban: Object.freeze({ ...era.urban, ...(overrides?.urban ?? {}) }),
    economy: Object.freeze({ ...era.economy, ...(overrides?.economy ?? {}) }),
    waterfront: Object.freeze({ ...era.waterfront, ...(overrides?.waterfront ?? {}) }),
    weather: Object.freeze({ ...front, ...(overrides?.weather ?? {}) }),
  });
}
