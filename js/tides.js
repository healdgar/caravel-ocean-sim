// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Global Astronomical Harmonic Tide Table & Dynamic Waterline Engine.
// Synthesizes live sea surface elevation η(t) (metres relative to Mean Sea Level), vertical flood/ebb
// rate dη/dt, local MHHW/MLLW tidal envelope, and 26-hour High/Low Water tide tables anywhere on Earth
// using 6 primary Doodson/Schureman harmonic constituents (M2, S2, N2, K2, K1, O1) with 18.6-year lunar
// nodal corrections, real coastal harmonic station anchors (NOAA / CHS / UKHO / SHOM / FES2014), and
// smooth complex-phasor interpolation over an open-ocean + enclosed-basin equilibrium baseline.

const TIDE_DEG = Math.PI / 180;
const TIDE_RAD = 180 / Math.PI;
const TIDE_J2000_MS = Date.UTC(2000, 0, 1, 12, 0, 0);
const TIDE_DAY_MS = 86400000;
const TIDE_HOUR_MS = 3600000;

// Angular speeds in degrees per mean solar hour (Schureman / NOAA CO-OPS standard).
export const TIDE_CONSTITUENTS = Object.freeze([
  { id: 'M2', speedDegHr: 28.9841042, label: 'Principal lunar semidiurnal' },
  { id: 'S2', speedDegHr: 30.0000000, label: 'Principal solar semidiurnal' },
  { id: 'N2', speedDegHr: 28.4397295, label: 'Larger lunar elliptic semidiurnal' },
  { id: 'K2', speedDegHr: 30.0821373, label: 'Luni-solar semidiurnal' },
  { id: 'K1', speedDegHr: 15.0410686, label: 'Luni-solar diurnal' },
  { id: 'O1', speedDegHr: 13.9430356, label: 'Principal lunar diurnal' },
]);

// Curated global harmonic station anchors:
// [name, lat, lon, radiusKm, [M2a, M2g, S2a, S2g, N2a, N2g, K2a, K2g, K1a, K1g, O1a, O1g]]
// Amplitudes in metres (relative to MSL); phases G in degrees Greenwich epoch (UTC).
export const TIDE_STATIONS = [
  // --- Bay of Fundy & Gulf of Maine (North America's highest tides -> Downeast rocky headlands) ---
  ['Burntcoat Head (Minas Basin)', 45.31, -63.80, 95, [5.48, 86, 0.86, 132, 1.06, 58, 0.24, 130, 0.16, 148, 0.12, 128]],
  ['Saint John (Bay of Fundy)', 45.26, -66.06, 125, [3.04, 83, 0.50, 123, 0.62, 56, 0.14, 121, 0.15, 138, 0.11, 118]],
  ['Eastport (Passamaquoddy)', 44.90, -66.98, 115, [2.61, 88, 0.43, 126, 0.54, 60, 0.12, 124, 0.15, 140, 0.11, 120]],
  ['Bar Harbor (Acadia)', 44.39, -68.20, 145, [1.59, 98, 0.25, 135, 0.35, 70, 0.07, 133, 0.14, 144, 0.11, 124]],
  ['Pemaquid / Portland ME', 43.76, -69.72, 175, [1.36, 103, 0.22, 139, 0.30, 74, 0.06, 137, 0.14, 146, 0.11, 126]],
  ['Boston MA', 42.35, -71.05, 160, [1.37, 108, 0.21, 145, 0.30, 79, 0.06, 143, 0.14, 148, 0.11, 128]],
  ['Halifax NS', 44.65, -63.58, 120, [0.63, 224, 0.14, 256, 0.14, 200, 0.04, 255, 0.10, 118, 0.05, 86]],
  ['St. John\'s NL', 47.56, -52.71, 460, [0.36, 211, 0.15, 255, 0.08, 193, 0.04, 252, 0.08, 110, 0.07, 81]],
  ['Quebec City (St. Lawrence)', 46.81, -71.20, 160, [1.82, 185, 0.40, 232, 0.32, 158, 0.11, 228, 0.24, 218, 0.20, 196]],
  ['Nantucket / Cape Cod South', 41.28, -70.10, 130, [0.44, 124, 0.08, 152, 0.11, 96, 0.02, 150, 0.08, 156, 0.07, 138]],
  ['New York Harbor', 40.70, -74.01, 220, [0.69, 216, 0.14, 240, 0.15, 196, 0.04, 238, 0.10, 174, 0.05, 178]],
  ['Chesapeake / Jamestown VA', 37.18, -76.50, 240, [0.38, 258, 0.07, 282, 0.08, 238, 0.02, 280, 0.06, 192, 0.05, 198]],
  ['Cape Hatteras NC', 35.22, -75.53, 240, [0.46, 206, 0.09, 230, 0.10, 188, 0.03, 228, 0.09, 178, 0.06, 186]],
  ['Charleston SC', 32.78, -79.93, 320, [0.78, 218, 0.13, 244, 0.18, 198, 0.04, 242, 0.11, 184, 0.08, 192]],
  ['Bermuda', 32.37, -64.70, 520, [0.36, 236, 0.08, 260, 0.09, 216, 0.02, 258, 0.07, 190, 0.05, 198]],
  ['Nassau (Bahamas)', 25.08, -77.35, 340, [0.38, 232, 0.07, 258, 0.09, 212, 0.02, 256, 0.08, 192, 0.06, 202]],

  // --- Caribbean & Gulf of Mexico (Microtidal & Diurnal Regimes) ---
  ['Saba / St. Martin (Lesser Antilles)', 17.64, -63.24, 380, [0.06, 256, 0.02, 290, 0.02, 236, 0.01, 288, 0.09, 228, 0.06, 218]],
  ['San Juan (Puerto Rico)', 18.47, -66.12, 320, [0.16, 252, 0.03, 284, 0.04, 232, 0.01, 282, 0.08, 222, 0.06, 212]],
  ['Santo Domingo (Hispaniola)', 18.47, -69.88, 320, [0.10, 260, 0.03, 290, 0.03, 240, 0.01, 286, 0.09, 232, 0.07, 222]],
  ['Havana (Cuba)', 23.14, -82.35, 340, [0.13, 264, 0.04, 290, 0.03, 245, 0.01, 288, 0.09, 262, 0.08, 252]],
  ['Kingston (Jamaica)', 17.96, -76.80, 360, [0.07, 355, 0.02, 30, 0.02, 330, 0.01, 28, 0.08, 238, 0.06, 226]],
  ['Cartagena (Colombia)', 10.40, -75.55, 420, [0.11, 342, 0.03, 20, 0.03, 320, 0.01, 18, 0.10, 236, 0.07, 224]],
  ['Barbados (Bridgetown)', 13.10, -59.62, 380, [0.24, 222, 0.08, 252, 0.05, 204, 0.02, 250, 0.10, 226, 0.07, 216]],
  ['Veracruz (Gulf of Mexico)', 19.20, -96.13, 450, [0.06, 250, 0.02, 275, 0.02, 230, 0.01, 272, 0.18, 292, 0.17, 284]],
  ['Pensacola / New Orleans', 30.25, -88.08, 480, [0.02, 240, 0.01, 265, 0.01, 220, 0.01, 262, 0.15, 296, 0.14, 286]],
  ['Colon (Panama Caribbean)', 9.36, -79.90, 180, [0.08, 352, 0.02, 28, 0.02, 332, 0.01, 26, 0.11, 240, 0.07, 228]],

  // --- English Channel, British Isles, Ireland, North Sea & Nordic ---
  ['Avonmouth (Bristol Channel)', 51.51, -2.71, 115, [4.22, 202, 1.48, 260, 0.78, 184, 0.42, 258, 0.07, 138, 0.07, 2]],
  ['St. Malo / Mont-St-Michel', 48.65, -2.03, 120, [3.68, 178, 1.42, 228, 0.72, 158, 0.40, 226, 0.09, 102, 0.08, 344]],
  ['Dover (Strait of Dover)', 51.12, 1.32, 155, [2.28, 332, 0.72, 24, 0.42, 310, 0.20, 22, 0.06, 40, 0.06, 178]],
  ['Portsmouth / Solent', 50.80, -1.11, 125, [1.38, 326, 0.44, 16, 0.27, 304, 0.12, 14, 0.09, 112, 0.05, 352]],
  ['Plymouth (Devon)', 50.37, -4.18, 160, [1.69, 154, 0.60, 205, 0.33, 134, 0.17, 202, 0.08, 108, 0.06, 350]],
  ['Liverpool (Irish Sea)', 53.45, -3.02, 155, [3.12, 322, 1.00, 6, 0.59, 298, 0.29, 4, 0.12, 192, 0.11, 44]],
  ['Dublin (Ireland)', 53.35, -6.22, 190, [1.34, 326, 0.41, 6, 0.25, 300, 0.12, 4, 0.11, 190, 0.10, 42]],
  ['Cork / Cobh (Ireland)', 51.85, -8.30, 250, [1.42, 148, 0.44, 192, 0.27, 128, 0.12, 190, 0.05, 104, 0.05, 346]],
  ['Stornoway (Isle of Lewis)', 58.21, -6.38, 240, [1.42, 198, 0.55, 232, 0.28, 176, 0.15, 230, 0.13, 138, 0.09, 344]],
  ['Aberdeen / Firth of Forth', 57.15, -2.08, 220, [1.30, 26, 0.45, 64, 0.26, 2, 0.13, 62, 0.11, 212, 0.13, 56]],
  ['Lerwick (Shetland)', 60.15, -1.14, 280, [0.58, 310, 0.21, 344, 0.12, 288, 0.06, 342, 0.08, 156, 0.07, 4]],
  ['London / Tilbury (Thames)', 51.46, 0.36, 130, [2.18, 24, 0.62, 74, 0.38, 358, 0.18, 72, 0.12, 8, 0.13, 186]],
  ['Rotterdam / Hoek van Holland', 51.98, 4.12, 190, [0.78, 62, 0.19, 118, 0.13, 38, 0.06, 116, 0.08, 358, 0.11, 184]],
  ['Hamburg / Cuxhaven', 53.87, 8.72, 240, [1.36, 342, 0.34, 48, 0.22, 316, 0.10, 46, 0.07, 36, 0.10, 226]],
  ['Bergen (Norway)', 60.40, 5.32, 340, [0.44, 294, 0.16, 332, 0.09, 270, 0.05, 330, 0.03, 168, 0.03, 16]],
  ['Tromso (Arctic Norway)', 69.65, 18.96, 520, [0.88, 12, 0.30, 52, 0.18, 348, 0.08, 50, 0.07, 214, 0.04, 62]],
  ['Reykjavik (Iceland)', 64.15, -21.93, 460, [1.32, 184, 0.51, 222, 0.26, 162, 0.14, 220, 0.11, 108, 0.08, 356]],
  ['Copenhagen (Baltic Entrance)', 55.68, 12.60, 260, [0.06, 268, 0.02, 296, 0.01, 245, 0.01, 294, 0.02, 162, 0.02, 148]],
  ['Stockholm (Baltic Sea)', 59.32, 18.07, 480, [0.02, 240, 0.01, 265, 0.01, 220, 0.00, 260, 0.01, 150, 0.01, 140]],

  // --- Iberia, France, Atlantic Islands & Mediterranean ---
  ['Brest (Brittany)', 48.38, -4.49, 210, [2.04, 109, 0.75, 148, 0.42, 90, 0.21, 146, 0.06, 76, 0.07, 328]],
  ['La Rochelle / Bay of Biscay', 46.16, -1.22, 280, [1.76, 98, 0.64, 134, 0.36, 80, 0.18, 132, 0.06, 72, 0.07, 326]],
  ['Vigo (Galicia)', 42.24, -8.73, 240, [1.09, 80, 0.38, 108, 0.23, 62, 0.11, 106, 0.07, 58, 0.06, 322]],
  ['Lisbon / Cascais (Tagus)', 38.69, -9.42, 260, [1.02, 62, 0.35, 89, 0.21, 44, 0.10, 88, 0.07, 50, 0.06, 316]],
  ['Cadiz / Guadalquivir', 36.53, -6.29, 240, [1.04, 54, 0.36, 82, 0.21, 36, 0.10, 80, 0.06, 48, 0.06, 312]],
  ['Gibraltar', 36.13, -5.35, 140, [0.31, 46, 0.12, 72, 0.07, 28, 0.03, 70, 0.03, 44, 0.02, 310]],
  ['Ponta Delgada (Azores)', 37.74, -25.67, 550, [0.49, 44, 0.17, 68, 0.10, 26, 0.05, 66, 0.05, 42, 0.04, 306]],
  ['Funchal (Madeira)', 32.64, -16.91, 450, [0.72, 34, 0.26, 58, 0.15, 16, 0.07, 56, 0.06, 38, 0.05, 302]],
  ['Las Palmas (Canary Islands)', 28.14, -15.41, 460, [0.78, 22, 0.29, 46, 0.16, 4, 0.08, 44, 0.06, 34, 0.05, 298]],
  ['Mindelo (Cape Verde)', 16.89, -24.99, 550, [0.41, 348, 0.16, 14, 0.09, 328, 0.04, 12, 0.05, 26, 0.04, 288]],
  ['Marseille / Barcelona (W. Med)', 42.30, 4.10, 480, [0.07, 224, 0.03, 248, 0.02, 206, 0.01, 246, 0.04, 178, 0.02, 132]],
  ['Algiers (Western Med)', 36.78, 3.07, 420, [0.05, 220, 0.02, 246, 0.01, 202, 0.01, 244, 0.03, 174, 0.02, 130]],
  ['Naples / Sicily (Central Med)', 40.84, 14.27, 460, [0.11, 238, 0.04, 264, 0.02, 220, 0.01, 262, 0.03, 186, 0.02, 140]],
  ['Venice (Adriatic)', 45.43, 12.34, 260, [0.24, 288, 0.14, 296, 0.04, 272, 0.04, 294, 0.18, 72, 0.06, 58]],
  ['Istanbul (Bosphorus)', 41.01, 28.98, 360, [0.04, 246, 0.02, 270, 0.01, 228, 0.01, 268, 0.02, 236, 0.01, 206]],
  ['Alexandria (Egypt)', 31.20, 29.90, 480, [0.07, 252, 0.04, 276, 0.01, 234, 0.01, 274, 0.02, 244, 0.02, 214]],
  ['Athens / Aegean (E. Med)', 37.94, 23.64, 540, [0.06, 250, 0.04, 274, 0.01, 232, 0.01, 272, 0.02, 242, 0.02, 212]],

  // --- Africa & Indian Ocean ---
  ['Dakar (Senegal)', 14.68, -17.43, 580, [0.47, 298, 0.18, 330, 0.10, 278, 0.05, 328, 0.06, 28, 0.04, 284]],
  ['Elmina (Gold Coast)', 5.08, -1.35, 520, [0.54, 132, 0.18, 168, 0.11, 112, 0.05, 166, 0.11, 340, 0.04, 288]],
  ['Lagos / Gulf of Guinea', 6.42, 3.41, 750, [0.44, 144, 0.15, 182, 0.09, 124, 0.04, 180, 0.09, 344, 0.03, 292]],
  ['Cape Town (South Africa)', -33.91, 18.43, 620, [0.50, 42, 0.21, 68, 0.11, 24, 0.06, 66, 0.06, 134, 0.02, 256]],
  ['Kilwa Kisiwani (Swahili Coast)', -8.96, 39.51, 560, [1.18, 28, 0.58, 70, 0.23, 10, 0.16, 68, 0.19, 350, 0.11, 342]],
  ['Mombasa (Swahili Coast)', -4.05, 39.67, 420, [1.20, 34, 0.61, 76, 0.24, 16, 0.16, 74, 0.20, 356, 0.12, 348]],
  ['Zanzibar / Pemba (E. Africa)', -6.16, 39.19, 680, [1.21, 32, 0.62, 74, 0.24, 14, 0.17, 72, 0.20, 354, 0.12, 346]],
  ['Aden (Red Sea Mouth)', 12.78, 44.97, 560, [0.48, 136, 0.21, 168, 0.14, 124, 0.06, 166, 0.40, 344, 0.20, 348]],
  ['Hormuz (Strait of Hormuz)', 27.10, 56.46, 560, [0.92, 232, 0.34, 274, 0.21, 208, 0.10, 270, 0.36, 358, 0.19, 326]],
  ['Mumbai (Arabian Sea)', 18.92, 72.83, 620, [1.24, 208, 0.49, 248, 0.29, 186, 0.14, 246, 0.42, 322, 0.20, 316]],
  ['Velha Goa (Konkan Coast)', 15.50, 73.83, 480, [0.58, 202, 0.22, 242, 0.13, 182, 0.06, 240, 0.30, 314, 0.15, 304]],
  ['Calicut / Cochin (Malabar)', 11.25, 75.77, 560, [0.28, 198, 0.11, 236, 0.06, 178, 0.03, 234, 0.19, 306, 0.10, 294]],
  ['Macau / Canton (South China Sea)', 22.19, 113.55, 620, [0.48, 42, 0.19, 76, 0.10, 24, 0.05, 72, 0.36, 296, 0.26, 252]],
  ['Nagasaki (East China Sea)', 32.74, 129.87, 580, [0.88, 326, 0.38, 354, 0.17, 304, 0.10, 350, 0.24, 212, 0.18, 188]],
  ['Colombo / Sri Lanka', 6.95, 79.85, 680, [0.18, 228, 0.11, 272, 0.03, 208, 0.03, 270, 0.07, 324, 0.03, 304]],
  ['Malacca (Strait of Malacca)', 2.19, 102.25, 420, [0.76, 102, 0.32, 148, 0.14, 82, 0.09, 146, 0.26, 258, 0.24, 210]],
  ['Singapore (Malacca Strait)', 1.26, 103.82, 460, [0.80, 96, 0.33, 144, 0.14, 78, 0.09, 142, 0.29, 254, 0.28, 206]],
  ['Broome (NW Australia)', -17.96, 122.22, 460, [2.86, 72, 1.65, 136, 0.46, 42, 0.46, 134, 0.25, 224, 0.16, 202]],

  // --- South America ---
  ['Belem / Amazon Mouth', -1.45, -48.50, 480, [1.34, 286, 0.42, 322, 0.26, 266, 0.12, 320, 0.11, 222, 0.09, 212]],
  ['Recife (Brazil)', -8.06, -34.87, 620, [0.76, 198, 0.28, 224, 0.15, 182, 0.08, 222, 0.06, 224, 0.05, 198]],
  ['Rio de Janeiro (Brazil)', -22.90, -43.17, 620, [0.32, 174, 0.17, 188, 0.05, 166, 0.05, 186, 0.07, 144, 0.11, 88]],
  ['Rio Gallegos (Patagonia)', -51.62, -69.21, 320, [3.65, 318, 0.98, 4, 0.72, 288, 0.28, 2, 0.28, 86, 0.22, 44]],
  ['Cape Horn / Ushuaia', -54.81, -68.30, 440, [0.64, 222, 0.17, 256, 0.16, 196, 0.05, 254, 0.22, 68, 0.17, 32]],
  ['Cape Horn (Isla Hornos)', -55.98, -67.29, 440, [0.62, 214, 0.18, 248, 0.15, 190, 0.05, 246, 0.23, 64, 0.18, 28]],
  ['Valparaiso (Chile)', -33.03, -71.63, 720, [0.46, 62, 0.15, 86, 0.10, 44, 0.04, 84, 0.15, 324, 0.10, 294]],
  ['Callao / Lima (Peru)', -12.05, -77.15, 760, [0.27, 294, 0.08, 326, 0.06, 272, 0.02, 322, 0.14, 342, 0.09, 312]],
  ['Guayaquil (Ecuador)', -2.20, -79.90, 580, [1.08, 256, 0.31, 294, 0.22, 232, 0.09, 290, 0.14, 338, 0.08, 314]],
  ['Galapagos Islands', -0.75, -90.31, 680, [0.72, 238, 0.21, 264, 0.15, 216, 0.06, 262, 0.11, 324, 0.08, 298]],
  ['Panama City (Pacific)', 8.95, -79.53, 190, [1.85, 248, 0.52, 304, 0.38, 218, 0.14, 302, 0.14, 344, 0.04, 330]],
  ['Acapulco (Pacific Mexico)', 16.85, -99.91, 680, [0.24, 244, 0.08, 278, 0.06, 224, 0.02, 274, 0.14, 108, 0.09, 76]],

  // --- Pacific Rim, Oceania & East Asia ---
  ['Manila Bay (Philippines)', 14.59, 120.97, 520, [0.21, 86, 0.07, 122, 0.04, 66, 0.02, 118, 0.30, 140, 0.27, 98]],
  ['Batavia / Jakarta (Java Sea)', -6.10, 106.88, 620, [0.06, 212, 0.05, 248, 0.02, 194, 0.02, 244, 0.28, 124, 0.14, 92]],
  ['San Francisco CA', 37.81, -122.47, 460, [0.58, 196, 0.14, 200, 0.12, 170, 0.04, 198, 0.37, 220, 0.23, 204]],
  ['Seattle (Puget Sound)', 47.60, -122.34, 320, [1.07, 266, 0.26, 296, 0.22, 238, 0.07, 294, 0.84, 256, 0.46, 236]],
  ['Anchorage (Cook Inlet AK)', 61.24, -149.89, 220, [3.55, 28, 0.98, 72, 0.68, 356, 0.28, 70, 0.67, 272, 0.39, 252]],
  ['Sitka (SE Alaska)', 57.05, -135.34, 460, [1.10, 258, 0.35, 290, 0.22, 234, 0.10, 288, 0.46, 266, 0.28, 248]],
  ['Honolulu (Hawaii)', 21.31, -157.87, 720, [0.16, 48, 0.05, 42, 0.03, 30, 0.01, 40, 0.15, 68, 0.08, 56]],
  ['Tahiti (Society Islands)', -17.53, -149.57, 720, [0.09, 26, 0.07, 342, 0.02, 12, 0.02, 340, 0.02, 262, 0.01, 238]],
  ['Tokyo Bay (Japan)', 35.65, 139.77, 480, [0.47, 234, 0.23, 262, 0.08, 224, 0.06, 260, 0.24, 346, 0.18, 326]],
  ['Osaka / Kyoto Bay (Japan)', 34.65, 135.43, 360, [0.31, 288, 0.16, 314, 0.06, 278, 0.04, 312, 0.22, 24, 0.17, 4]],
  ['Shanghai (East China Sea)', 31.38, 121.50, 420, [1.38, 136, 0.56, 178, 0.26, 114, 0.16, 176, 0.27, 48, 0.17, 6]],
  ['Incheon (Yellow Sea)', 37.45, 126.59, 260, [2.88, 228, 1.12, 280, 0.54, 202, 0.31, 278, 0.39, 108, 0.28, 72]],
  ['Hong Kong (South China Sea)', 22.30, 114.21, 520, [0.42, 24, 0.17, 52, 0.08, 6, 0.05, 50, 0.36, 174, 0.29, 124]],
  ['Sydney (Australia)', -33.86, 151.22, 650, [0.52, 304, 0.13, 332, 0.11, 288, 0.04, 330, 0.15, 244, 0.09, 206]],
  ['Auckland (New Zealand)', -36.84, 174.77, 560, [1.12, 204, 0.18, 266, 0.23, 176, 0.05, 264, 0.07, 168, 0.03, 138]],
  ['Fiordland (New Zealand)', -45.42, 167.12, 560, [0.78, 320, 0.16, 344, 0.17, 298, 0.04, 342, 0.06, 198, 0.04, 174]],
];

function wrapDeg(d) {
  const r = d % 360;
  return r < 0 ? r + 360 : r;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * TIDE_DEG;
  const dLon = (lon2 - lon1) * TIDE_DEG;
  const a = Math.sin(dLat * 0.5) ** 2
    + Math.cos(lat1 * TIDE_DEG) * Math.cos(lat2 * TIDE_DEG) * Math.sin(dLon * 0.5) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(Math.max(0, a))));
}

// Compute exact astronomical equilibrium arguments V0 + u (degrees) and 18.6-year lunar nodal factors f
// for UTC timestamp `dateMs` (Schureman / Meeus).
export function tideAstronomicalArguments(dateMs) {
  const ms = Number.isFinite(dateMs) ? dateMs : Date.UTC(1550, 2, 24, 10, 0, 0);
  const d = (ms - TIDE_J2000_MS) / TIDE_DAY_MS;
  const T = d / 36525;
  // Fundamental Delaunay / Brown mean longitudes (degrees)
  const s = wrapDeg(218.3164477 + 481267.88123421 * T);   // Moon's mean longitude
  const h = wrapDeg(280.46646 + 36000.76983 * T);         // Sun's mean longitude
  const p = wrapDeg(83.3532465 + 4069.0137287 * T);       // Moon's perigee
  const N = wrapDeg(125.04452 - 1934.136261 * T);         // Moon's ascending node
  const Nrad = N * TIDE_DEG;
  const cosN = Math.cos(Nrad);
  const sinN = Math.sin(Nrad);

  // Greenwich mean solar hour angle (degrees since UTC midnight)
  const utcDayFrac = (((ms % TIDE_DAY_MS) + TIDE_DAY_MS) % TIDE_DAY_MS) / TIDE_DAY_MS;
  const tG = utcDayFrac * 360;
  const tau = tG + h - s;

  // Equilibrium arguments V0 (degrees) + Schureman nodal factor f and phase offset u (degrees)
  return [
    { id: 'M2', v0u: wrapDeg(2 * tau - 2.14 * sinN), f: 1.0004 - 0.0373 * cosN },
    { id: 'S2', v0u: wrapDeg(2 * tG), f: 1.0 },
    { id: 'N2', v0u: wrapDeg(2 * tau - (s - p) - 2.14 * sinN), f: 1.0004 - 0.0373 * cosN },
    { id: 'K2', v0u: wrapDeg(2 * (tG + h) - 17.74 * sinN), f: 1.0241 + 0.2863 * cosN },
    { id: 'K1', v0u: wrapDeg(tG + h + 90 - 8.86 * sinN), f: 1.0060 + 0.1150 * cosN },
    { id: 'O1', v0u: wrapDeg(tG + h - 2 * s - 90 + 10.80 * sinN), f: 1.0089 + 0.1871 * cosN },
  ];
}

// Smooth equilibrium + enclosed-basin baseline for open ocean and coastlines far from a station anchor.
function openOceanBaselineConstituents(lat, lon) {
  const absLat = Math.min(85, Math.abs(lat));
  const cosLat = Math.cos(absLat * TIDE_DEG);
  const sin2Lat = Math.sin(2 * absLat * TIDE_DEG);
  // Check major semi-enclosed microtidal basins (Mediterranean, Black Sea, Baltic, Caribbean)
  const inMed = lat > 30 && lat < 46 && lon > -5.5 && lon < 37;
  const inBaltic = lat > 53.5 && lat < 66 && lon > 10 && lon < 30.5;
  const inCarib = lat > 9 && lat < 23 && lon > -88 && lon < -60;
  const basinScale = inMed ? 0.18 : inBaltic ? 0.09 : inCarib ? 0.26 : 1.0;

  const m2Amp = Math.max(0.03, (0.36 + 0.28 * cosLat * cosLat) * basinScale);
  const s2Amp = m2Amp * 0.34;
  const n2Amp = m2Amp * 0.20;
  const k2Amp = s2Amp * 0.28;
  const k1Amp = Math.max(0.02, (0.08 + 0.09 * sin2Lat) * (inBaltic ? 0.2 : inMed ? 0.35 : 1.0));
  const o1Amp = k1Amp * 0.72;

  // Westward-propagating cotidal baseline phase tied smoothly to longitude
  const m2G = wrapDeg(-2 * lon + 45);
  const s2G = wrapDeg(m2G + 26);
  const n2G = wrapDeg(m2G - 18);
  const k2G = wrapDeg(s2G - 2);
  const k1G = wrapDeg(-lon + 120);
  const o1G = wrapDeg(k1G - 24);
  return [
    { id: 'M2', amp: m2Amp, phaseDeg: m2G },
    { id: 'S2', amp: s2Amp, phaseDeg: s2G },
    { id: 'N2', amp: n2Amp, phaseDeg: n2G },
    { id: 'K2', amp: k2Amp, phaseDeg: k2G },
    { id: 'K1', amp: k1Amp, phaseDeg: k1G },
    { id: 'O1', amp: o1Amp, phaseDeg: o1G },
  ];
}

const constituentCache = new Map();

// Resolve geographically accurate harmonic constituents, tidal regime, and spring/mean envelopes at (lat, lon).
export function tidalConstituentsAt(lat, lon) {
  const cLat = Number.isFinite(lat) ? Math.max(-85, Math.min(85, lat)) : 38.7;
  const cLon = Number.isFinite(lon) ? ((((lon + 180) % 360) + 360) % 360) - 180 : -9.4;
  const key = `${Math.round(cLat * 20)},${Math.round(cLon * 20)}`;
  const cached = constituentCache.get(key);
  if (cached) return cached;

  const base = openOceanBaselineConstituents(cLat, cLon);
  let wSum = 0;
  let nearestName = 'Open Ocean Equilibrium';
  let nearestKm = Infinity;

  // Accumulate amplitude and unit-phasor sums so nearby coastal ports preserve full amplitude while phases wrap cleanly.
  const ampNum = new Float64Array(6);
  const cosNum = new Float64Array(6);
  const sinNum = new Float64Array(6);

  for (let i = 0; i < TIDE_STATIONS.length; i++) {
    const [name, sLat, sLon, radKm, coeffs] = TIDE_STATIONS[i];
    // Fast bounding reject before haversine
    if (Math.abs(cLat - sLat) > (radKm * 3.4) / 111) continue;
    const distKm = haversineKm(cLat, cLon, sLat, sLon);
    if (distKm < nearestKm) {
      nearestKm = distKm;
      nearestName = name;
    }
    if (distKm > radKm * 3.2) continue;
    const u = distKm / radKm;
    // Smooth compact Gaussian-like IDW weight: dominates near the port, fades smoothly to baseline offshore
    const w = Math.exp(-u * u * 1.45) / (0.04 + u * u);
    wSum += w;
    for (let c = 0; c < 6; c++) {
      const a = coeffs[c * 2];
      const gRad = coeffs[c * 2 + 1] * TIDE_DEG;
      ampNum[c] += w * a;
      cosNum[c] += w * (a + 0.02) * Math.cos(gRad);
      sinNum[c] += w * (a + 0.02) * Math.sin(gRad);
    }
  }

  // Blend smoothly with open-ocean baseline only offshore (near a known station, let the station govern full range)
  const baseWeight = 0.45 / (1 + wSum * 0.45);
  const totalW = wSum + baseWeight;
  const constituents = new Array(6);
  for (let c = 0; c < 6; c++) {
    const bAmp = base[c].amp;
    const bRad = base[c].phaseDeg * TIDE_DEG;
    const amp = (ampNum[c] + baseWeight * bAmp) / totalW;
    const cx = cosNum[c] + baseWeight * (bAmp + 0.02) * Math.cos(bRad);
    const sy = sinNum[c] + baseWeight * (bAmp + 0.02) * Math.sin(bRad);
    const phaseDeg = wrapDeg(Math.atan2(sy, cx) * TIDE_RAD);
    constituents[c] = Object.freeze({ id: TIDE_CONSTITUENTS[c].id, amp, phaseDeg });
  }

  const m2 = constituents[0].amp;
  const s2 = constituents[1].amp;
  const n2 = constituents[2].amp;
  const k2 = constituents[3].amp;
  const k1 = constituents[4].amp;
  const o1 = constituents[5].amp;

  const formFactor = (k1 + o1) / Math.max(m2 + s2, 0.015);
  const meanHighWaterM = m2 + 0.38 * k1 + 0.28 * o1;
  const meanLowWaterM = -meanHighWaterM;
  const springHighWaterM = m2 + s2 + 0.58 * (k1 + o1) + 0.25 * n2;
  const springLowWaterM = -springHighWaterM;
  const hatM = 1.03 * (m2 + s2 + n2 + k2 + k1 + o1);
  const latM = -hatM;
  const meanRangeM = meanHighWaterM - meanLowWaterM;
  const springRangeM = springHighWaterM - springLowWaterM;

  let regime = 'semidiurnal';
  if (formFactor >= 3.0) regime = 'diurnal';
  else if (springRangeM < 0.55) regime = 'microtidal';
  else if (formFactor >= 1.5) regime = 'mixed-diurnal';
  else if (formFactor >= 0.25) regime = 'mixed-semidiurnal';

  const result = Object.freeze({
    lat: cLat,
    lon: cLon,
    station: nearestKm <= 520 ? nearestName : 'Open Ocean Equilibrium',
    stationKm: Number.isFinite(nearestKm) ? nearestKm : 9999,
    regime,
    formFactor,
    constituents: Object.freeze(constituents),
    meanHighWaterM,
    meanLowWaterM,
    springHighWaterM,
    springLowWaterM,
    hatM,
    latM,
    meanRangeM,
    springRangeM,
  });

  if (constituentCache.size > 512) constituentCache.clear();
  constituentCache.set(key, result);
  return result;
}

export function openOceanBasinName(lat, lon) {
  const cLat = Number.isFinite(lat) ? lat : 35;
  const cLon = Number.isFinite(lon) ? ((((lon + 180) % 360) + 360) % 360) - 180 : -20;
  if (cLat <= -53.5 && cLat >= -63.0 && cLon >= -75.0 && cLon <= -55.0) return 'Drake Passage';
  if (cLat <= -50.0) return 'Southern Ocean';
  if (cLat >= 22 && cLat <= 31.2 && cLon >= 29.8 && cLon <= 32.8) return 'Nile River';
  if (cLat >= 30 && cLat <= 46 && cLon > -5.6 && cLon <= 37) return 'Mediterranean Sea';
  if (cLat >= 23.5 && cLat <= 30.5 && cLon >= 47 && cLon <= 57.5) return 'Persian Gulf';
  if (cLat >= 0 && cLat <= 25 && cLon >= 104 && cLon <= 122) return 'South China Sea';
  if (cLat > 25 && cLat <= 36 && cLon >= 118 && cLon <= 132) return 'East China Sea';
  if (cLat >= 8 && cLat <= 24 && cLon >= -88 && cLon <= -59) return 'Caribbean Sea';
  // South & Central America Pacific littoral lies east of -80°W (Peru -77°W, Chile -71°W, Panama Pacific -79.5°W)
  if ((cLat < 9 && cLon < -69) || (cLat >= 9 && cLat <= 16 && cLon < -83)) return 'Pacific Ocean';
  if (cLon >= -80 && cLon <= 20) return 'Open Atlantic';
  if (cLon > 20 && cLon <= 104 && cLat <= 32) return 'Indian Ocean';
  if (cLon > 120 || cLon < -80) return 'Pacific Ocean';
  return 'Open Ocean';
}

// Evaluate height (m rel MSL) and vertical rate (m/hr) from a resolved constituent profile at UTC `dateMs`.
export function evaluateTideFromProfile(profile, dateMs) {
  const args = tideAstronomicalArguments(dateMs);
  let heightM = 0;
  let rateMph = 0;
  for (let c = 0; c < 6; c++) {
    const { amp, phaseDeg } = profile.constituents[c];
    const { v0u, f } = args[c];
    const argRad = (v0u - phaseDeg) * TIDE_DEG;
    const effAmp = f * amp;
    const omegaRadHr = TIDE_CONSTITUENTS[c].speedDegHr * TIDE_DEG;
    heightM += effAmp * Math.cos(argRad);
    rateMph -= effAmp * omegaRadHr * Math.sin(argRad);
  }
  const rateMps = rateMph / 3600;
  const slackTol = Math.max(0.012, profile.springRangeM * 0.008);
  let state = 'rising';
  if (Math.abs(rateMph) <= slackTol) {
    state = heightM >= 0 ? 'high-slack' : 'low-slack';
  } else {
    state = rateMph > 0 ? 'rising' : 'falling';
  }
  // Instantaneous spring-neap alignment index [0 = neap, 1 = spring] from M2 vs S2 phase alignment
  const m2Arg = (args[0].v0u - profile.constituents[0].phaseDeg) * TIDE_DEG;
  const s2Arg = (args[1].v0u - profile.constituents[1].phaseDeg) * TIDE_DEG;
  const springFactor = 0.5 + 0.5 * Math.cos(m2Arg - s2Arg);
  const springNeap = springFactor >= 0.72 ? 'spring' : springFactor <= 0.28 ? 'neap' : 'moderate';

  return {
    dateMs,
    heightM,
    rateMph,
    rateMps,
    state,
    springFactor,
    springNeap,
    highWaterM: profile.springHighWaterM,
    lowWaterM: profile.springLowWaterM,
    meanHighWaterM: profile.meanHighWaterM,
    meanLowWaterM: profile.meanLowWaterM,
    hatM: profile.hatM,
    latM: profile.latM,
    meanRangeM: profile.meanRangeM,
    springRangeM: profile.springRangeM,
    regime: profile.regime,
    station: profile.station,
    stationName: profile.station,
    stationKm: profile.stationKm,
    profile,
  };
}

// Parse optional URL or UI override ('auto' | 'low' | 'high' | 'mid' | numeric metres).
export function parseTideOverride(raw) {
  if (raw == null || raw === '' || raw === 'auto') return null;
  const s = String(raw).trim().toLowerCase();
  if (s === 'low' || s === 'lw' || s === 'ebb') return { mode: 'low' };
  if (s === 'high' || s === 'hw' || s === 'flood') return { mode: 'high' };
  if (s === 'mid' || s === 'msl' || s === 'mean') return { mode: 'mid' };
  const n = Number(s);
  if (Number.isFinite(n)) return { mode: 'fixed', heightM: n };
  return null;
}

// Live tide state at (lat, lon, dateMs), honoring optional manual/URL override for inspection or tide slider.
export function evaluateTide(lat, lon, dateMs, override = null) {
  const profile = tidalConstituentsAt(lat, lon);
  const live = evaluateTideFromProfile(profile, dateMs);
  const rawOverride = override && typeof override === 'object' && Object.hasOwn(override, 'override') ? override.override : override;
  if (!rawOverride) return live;
  const parsed = typeof rawOverride === 'string' || typeof rawOverride === 'number' ? parseTideOverride(rawOverride) : rawOverride;
  if (!parsed) return live;
  let heightM = live.heightM;
  let rateMph = live.rateMph;
  let state = live.state;
  if (parsed.mode === 'low') {
    heightM = profile.springLowWaterM;
    rateMph = -Math.max(0.08, profile.springRangeM * 0.08); // just finished ebbing so wet rockweed stays combed & damp
    state = 'low-slack';
  } else if (parsed.mode === 'high') {
    heightM = profile.springHighWaterM;
    rateMph = Math.max(0.04, profile.springRangeM * 0.04);
    state = 'high-slack';
  } else if (parsed.mode === 'mid') {
    heightM = 0;
    rateMph = 0;
    state = 'mid-tide';
  } else if (parsed.mode === 'fixed' && Number.isFinite(parsed.heightM)) {
    heightM = Math.max(profile.latM - 0.6, Math.min(profile.hatM + 0.6, parsed.heightM));
    rateMph = heightM < 0 ? -0.15 : 0.15;
    state = heightM < 0 ? 'falling' : 'rising';
  }
  return {
    ...live,
    heightM,
    rateMph,
    rateMps: rateMph / 3600,
    state,
    overridden: true,
  };
}

// Compute a full High Water / Low Water tide table and hourly curve over [dateMs - 6h, dateMs + hours].
export function computeTideTable(lat, lon, dateMs, hours = 26) {
  const spanHours = typeof hours === 'object' && hours !== null ? (hours.hours ?? 26) : hours;
  const profile = tidalConstituentsAt(lat, lon);
  const current = evaluateTideFromProfile(profile, dateMs);
  const startMs = dateMs - 6 * TIDE_HOUR_MS;
  const endMs = dateMs + Math.max(12, spanHours) * TIDE_HOUR_MS;
  const stepMs = 15 * 60 * 1000;

  const events = [];
  let prevMs = startMs;
  let prevEval = evaluateTideFromProfile(profile, prevMs);

  for (let t = startMs + stepMs; t <= endMs; t += stepMs) {
    const curEval = evaluateTideFromProfile(profile, t);
    if ((prevEval.rateMph > 0 && curEval.rateMph <= 0) || (prevEval.rateMph < 0 && curEval.rateMph >= 0)) {
      const isHigh = prevEval.rateMph > 0;
      let lo = prevMs, hi = t;
      for (let it = 0; it < 12; it++) {
        const mid = 0.5 * (lo + hi);
        const midRate = evaluateTideFromProfile(profile, mid).rateMph;
        if ((isHigh && midRate > 0) || (!isHigh && midRate < 0)) lo = mid;
        else hi = mid;
      }
      const peakMs = 0.5 * (lo + hi);
      const peak = evaluateTideFromProfile(profile, peakMs);
      events.push({
        type: isHigh ? 'HW' : 'LW',
        dateMs: peakMs,
        timeMs: peakMs,
        heightM: peak.heightM,
      });
    }
    prevMs = t;
    prevEval = curEval;
  }

  const nextEvent = events.find((e) => e.dateMs > dateMs) ?? null;
  let prevEvent = null;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].dateMs <= dateMs) { prevEvent = events[i]; break; }
  }

  // 25-point curve over [dateMs - 6h, dateMs + 18h] for UI tide-gauge plotting
  const curve = [];
  for (let k = 0; k <= 24; k++) {
    const t = dateMs + (k - 6) * TIDE_HOUR_MS;
    curve.push({ offsetHr: k - 6, timeMs: t, heightM: evaluateTideFromProfile(profile, t).heightM });
  }

  return { profile, current, events, nextEvent, prevEvent, curve };
}

// Regional tidal deck-clearance helper for quays, piers, jetties, and terrestrial vegetation floors.
export function regionalTideEnvelope(lat, lon) {
  const p = tidalConstituentsAt(lat, lon);
  return {
    highWaterM: p.springHighWaterM,
    lowWaterM: p.springLowWaterM,
    springHighWaterM: p.springHighWaterM,
    springLowWaterM: p.springLowWaterM,
    hatM: p.hatM,
    latM: p.latM,
    springRangeM: p.springRangeM,
    regime: p.regime,
    station: p.station,
  };
}
