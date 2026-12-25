// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The colour of the sea by where you are. Open water is blue almost everywhere: bluest in the clear
// low-latitude gyres, turning greyer and greener at high latitudes. Turquoise belongs only over
// pale shallow sand in clear tropical water; cold northern coasts (Gulf of Maine, Bay of Fundy,
// North Atlantic) carry CDOM humic tannins and phytoplankton that absorb blue faster than green,
// and rivers leave estuaries murky at any latitude.
const SEA_DEEP_TROPICS = [0.0010, 0.0100, 0.0400];
const SEA_DEEP_TEMPERATE = [0.0014, 0.0088, 0.0218];
const SEA_DEEP_HIGH = [0.0018, 0.0074, 0.0084];
// Antarctic Circumpolar / Weddell Sea Case-1 polar water: zero terrestrial forest tannins, deep icy slate-cobalt.
const SEA_DEEP_ANTARCTIC = [0.0010, 0.0072, 0.0245];
const SEA_SSS_TROPICS = [0.026, 0.118, 0.112];
const SEA_SSS_COLD = [0.012, 0.056, 0.036];
const SEA_SSS_ANTARCTIC = [0.012, 0.078, 0.104];
const SEA_SSS_MURKY = [0.022, 0.048, 0.026];
const SEA_TEMPERATE_LATITUDE = 38;
const SEA_HIGH_LATITUDE = 62;
const SEA_TROPICS_END = 24;
const SEA_SUBTROPICS_END = 36;
const SEA_COLD_CDOM_LATITUDE = 46;
const SEA_CLEAREST_TURBIDITY = 0.3;
const SEA_MURKY_TURBIDITY = 1.5;
const MURKY_COASTS = /estuary|river|harbor-channel/;

const seaMix = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);
const seaStep = (edge0, edge1, x) => { const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0))); return t * t * (3 - 2 * t); };

// Body colour of deep water, before turbidity.
export function deepSeaColour(latitude) {
  const north = Math.abs(latitude);
  if (north <= SEA_TEMPERATE_LATITUDE) return seaMix(SEA_DEEP_TROPICS, SEA_DEEP_TEMPERATE, seaStep(SEA_TROPICS_END, SEA_TEMPERATE_LATITUDE, north));
  const base = seaMix(SEA_DEEP_TEMPERATE, SEA_DEEP_HIGH, seaStep(SEA_TEMPERATE_LATITUDE, SEA_HIGH_LATITUDE, north));
  const antarctic = seaStep(54, 60, -latitude);
  return antarctic > 0 ? seaMix(base, SEA_DEEP_ANTARCTIC, antarctic) : base;
}
// 1 where shallows run clear over pale sand, 0 where they do not.
export function coastalClarity(latitude, archetype = '') {
  if (MURKY_COASTS.test(archetype)) return 0;
  const base = 1 - seaStep(SEA_TROPICS_END, SEA_SUBTROPICS_END, Math.abs(latitude));
  const antarctic = seaStep(55, 60, -latitude);
  return Math.max(base, antarctic * 0.58);
}
// How much this coast scales how fast water hides what lies under it.
export function coastalTurbidityScale(latitude, archetype = '') {
  if (MURKY_COASTS.test(archetype)) return SEA_MURKY_TURBIDITY;
  return 1 + (SEA_CLEAREST_TURBIDITY - 1) * coastalClarity(latitude, archetype);
}
// Bio-optical CDOM (humic tannins) + coastal phytoplankton index [0..1.4]: 0 in clear tropical
// Case-1 waters, rising across productive cold northern shelves (Maine, Nova Scotia, North Sea)
// and highest in river estuaries and macro-tidal basins where blue light is absorbed faster than green.
// Antarctic Circumpolar / Weddell waters lack terrestrial humic rivers and stay ultra-clear polar Case-1 blue.
export function coastalCdom(latitude, archetype = '') {
  const antarctic = seaStep(54, 60, -latitude);
  const latCdom = 0.90 * seaStep(SEA_TROPICS_END, SEA_COLD_CDOM_LATITUDE, Math.abs(latitude)) * (1 - 0.88 * antarctic);
  if (MURKY_COASTS.test(archetype)) return Math.min(1.40, Math.max(latCdom + 0.42, 0.90));
  return latCdom;
}
// Subsurface scattering tint of thin backlit wave crests & aerated surf by climate/bio-optics.
export function seaSubsurfaceColour(latitude, archetype = '') {
  const clarity = coastalClarity(latitude, archetype);
  const cdom = coastalCdom(latitude, archetype);
  const antarctic = seaStep(54, 60, -latitude);
  const coldTint = antarctic > 0 ? seaMix(SEA_SSS_COLD, SEA_SSS_ANTARCTIC, antarctic) : SEA_SSS_COLD;
  const coldOrTrop = seaMix(coldTint, SEA_SSS_TROPICS, clarity * (1 - 0.65 * antarctic));
  const murkyT = seaStep(0.85, 1.30, cdom);
  return seaMix(coldOrTrop, SEA_SSS_MURKY, murkyT);
}
