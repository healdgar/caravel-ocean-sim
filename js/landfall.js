import { ISLAND, LANDFALL_VIEWS, islandCoordinates, SPANISH_MAIN_1550_REGIONS, COLONIAL_ERAS, ANCIENT_ANTIQUITY_ERA, isAncientYear, formatHistoricalYear, resolveColonialEra, HISTORICAL_1550_PORTS, HISTORICAL_COLONIAL_PORTS, computeColonyGrowthProfile, INDIGENOUS_CULTURE_REGIONS, UNINHABITED_PELAGIC_ISLANDS, resolveIndigenousCultureRegion, computeIndigenousSettlementProfile, SOVEREIGN_INDIGENOUS_POLITIES, createIndigenousSovereigntyState, getActiveIndigenousSovereigntyState, setActiveIndigenousSovereigntyState, resetActiveIndigenousSovereigntyState, saveIndigenousSovereigntyToStorage, loadIndigenousSovereigntyFromStorage, serializeIndigenousSovereignty, restoreIndigenousSovereignty, resolveRegionSovereigntyRecord, applyIndigenousSupportAction, resolveGlobalCoastalRegion } from './terrain-model.js';
import { snapCoordinateToCoastlineRings } from './coastal-world.js';
export { SPANISH_MAIN_1550_REGIONS, COLONIAL_ERAS, ANCIENT_ANTIQUITY_ERA, isAncientYear, formatHistoricalYear, resolveColonialEra, HISTORICAL_1550_PORTS, HISTORICAL_COLONIAL_PORTS, computeColonyGrowthProfile, INDIGENOUS_CULTURE_REGIONS, UNINHABITED_PELAGIC_ISLANDS, resolveIndigenousCultureRegion, computeIndigenousSettlementProfile, SOVEREIGN_INDIGENOUS_POLITIES, createIndigenousSovereigntyState, getActiveIndigenousSovereigntyState, setActiveIndigenousSovereigntyState, resetActiveIndigenousSovereigntyState, saveIndigenousSovereigntyToStorage, loadIndigenousSovereigntyFromStorage, serializeIndigenousSovereignty, restoreIndigenousSovereignty, resolveRegionSovereigntyRecord, applyIndigenousSupportAction, resolveGlobalCoastalRegion } from './coastal-world.js';

export const LANDFALL_WEATHER = Object.freeze({
  clear:{sunElev:32,sunAzim:225,haze:0.8,clouds:0.3,cloudBase:1.2,cloudDepth:1.8,cloudDensity:1,cloudAnvil:0.05},
  sunset:{sunElev:7,sunAzim:275,haze:1.5,clouds:0.35,cloudBase:1.2,cloudDepth:1.8,cloudDensity:1,cloudAnvil:0.05},
  backlit:{sunElev:12,sunAzim:5,haze:1.8,clouds:0.2,cloudBase:1.2,cloudDepth:1.8,cloudDensity:1,cloudAnvil:0.05},
  mist:{sunElev:24,sunAzim:225,haze:7,clouds:0.8,cloudBase:0.35,cloudDepth:2.2,cloudDensity:1.5,cloudAnvil:0.15},
});

export const LANDFALL_SEA = Object.freeze({
  horizon:Object.freeze({swellHs:.65,windSpeed:5.5}),
  approach:Object.freeze({swellHs:.65,windSpeed:5.5}),
  coast:Object.freeze({swellDir:22,swellHs:1.2,swellLength:95,windSpeed:5.5,windDir:118}),
  harbor:Object.freeze({swellDir:22,swellHs:.55,swellLength:75,windSpeed:5.2,windDir:118}),
  dock:Object.freeze({swellDir:22,swellHs:.35,swellLength:65,windSpeed:5.0,windDir:118}),
});

// Compute natural shoreward swell and coastal breeze directions from a region's shoreward bearing.
// In the wave spectrum (js/wgsl/sim.js), direction angle theta propagates along (cos(theta), sin(theta))
// in world (X=East, Z=South), whereas compass bearing B points along (sin(B), -cos(B)) -> theta = B - 90°.
export function coastalSeaForRegion(regionSpec,stage='coast'){
  const base=LANDFALL_SEA[stage]||LANDFALL_SEA.coast;
  if(!regionSpec)return base;
  const region=typeof regionSpec==='string'||(regionSpec.latitude!==undefined&&regionSpec.shoreBearing===undefined)
    ?resolveGlobalCoastalRegion(regionSpec)
    :regionSpec;
  if(!region||region.id==='saba')return base;
  if(region.coastalArchetype==='river-corridor'){
    // Calm sunlit Nile river ripples with gentle southerly/cross-valley Etesian sailing breeze.
    return Object.freeze({...base,swellDir:90,swellHs:0.14,swellLength:28,windSpeed:5.2,windDir:175});
  }
  if(region.id==='lisbon'||region.portType==='royal-arsenal-dock'){
    // Fair Portuguese Nortada / Tagus land-breeze (from NE ~42°, propagation θ = 132°, +147° broad reach on dockHeading 255°)
    // carrying ships smoothly down the Tagus Gorge with a brisk favorable opening breeze (~12.6 kn).
    return Object.freeze({...base,swellDir:stage==='dock'?162:265,windDir:132,windSpeed:stage==='dock'?6.5:Math.max(base.windSpeed,6.2)});
  }
  const shoreBearing=Number.isFinite(region.shoreBearing)?region.shoreBearing:112;
  const swellDir=((Math.round(shoreBearing-90)%360)+360)%360;
  const windDir=stage==='dock'?((Math.round(shoreBearing-108)%360)+360)%360:(swellDir+36)%360;
  return Object.freeze({...base,swellDir,windDir});
}

// Preset yaw is absolute in free view, but boarding uses a relative look angle.
// Explicit camera links already carry their intended angle and take precedence.
export function landfallCameraYaw(stage,mode,explicitCamera,currentYaw){
  const isKnownStage=LANDFALL_VIEWS[stage]?.heading!==undefined||stage==='dock'||stage==='harbor';
  return isKnownStage&&mode==='boat'&&!explicitCamera?0:currentYaw;
}

export function landfallStageURL(href,stage,weather='clear'){
  const view=LANDFALL_VIEWS[stage]||(stage==='dock'||stage==='harbor'?LANDFALL_VIEWS.coast:null);
  if(!view)throw new RangeError('Unknown landfall stage');
  const url=new URL(href);
  for(const key of ['ocean','cam','boatX','boatZ','boatHeading','boatRudder','boatLength','boatBeam','boatEye','shipScale','state','swellDir','swellHs','swellLength','swellSpread','windSpeed','latitude','longitude','drLat','drLon'])url.searchParams.delete(key);
  url.searchParams.set('landfall',stage);url.searchParams.set('view','boat');url.searchParams.set('boat','1');
  url.searchParams.set('boatHeading',String(view.heading??0));url.searchParams.set('boatSpeed',stage==='dock'?'1.5':'4');url.searchParams.set('weather',weather);
  for(const [key,value]of Object.entries(LANDFALL_SEA[stage]||LANDFALL_SEA.coast))url.searchParams.set(key,String(value));
  return url;
}

export function coastalRegionStageURL(href,regionSpec='cartagena',stage='coast',weather='clear',year=undefined){
  const url=landfallStageURL(href,stage,weather);
  const effectiveYear=year!==undefined
    ?year
    :(typeof regionSpec==='object'&&regionSpec?.year!==undefined)
      ?regionSpec.year
      :(url.searchParams.has('year')?Number(url.searchParams.get('year')):undefined);
  const specWithYear=effectiveYear!==undefined
    ?(typeof regionSpec==='string'?{id:regionSpec,year:effectiveYear}:{...regionSpec,year:effectiveYear})
    :regionSpec;
  const region=resolveGlobalCoastalRegion(specWithYear);
  url.searchParams.set('region',region.id);
  url.searchParams.set('lat',String(region.latitude));
  url.searchParams.set('lon',String(region.longitude));
  if(effectiveYear!==undefined&&(Number(effectiveYear)!==1550||POST_1550_FEATURED_PORTS.includes(region.id))){
    url.searchParams.set('year',String(region.year));
  }else if(effectiveYear===1550){
    url.searchParams.delete('year');
  }
  const dockTurn=region.id==='lisbon'||region.portType==='royal-arsenal-dock'?100:108;
  const heading=region.coastalArchetype==='river-corridor'
    ?(stage==='dock'?348:326)
    :(stage==='dock'?(((region.shoreBearing??112)-dockTurn)%360+360)%360:(region.shoreBearing??112));
  url.searchParams.set('boatHeading',String(heading));
  const sea=coastalSeaForRegion(region,stage);
  for(const [key,value]of Object.entries(sea))url.searchParams.set(key,String(value));
  return url;
}

const POST_1550_FEATURED_PORTS = Object.freeze([
  'st-augustine',
  'rio-de-janeiro',
  'manila',
  'portobelo',
  'jamestown',
  'quebec',
  'bermuda',
  'batavia',
  'nagasaki',
  'plymouth-colony',
  'new-amsterdam',
  'st-kitts',
  'tortuga',
  'bridgetown',
  'boston',
  'curacao',
  'fort-royal-martinique',
  'cape-town',
  'port-royal',
  'nassau',
  'cap-francois',
  'charleston',
  'philadelphia',
]);

// Curated playable standalone scenarios for the Scenarios browser (isolated from Career saves).
export const SCENARIO_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'all', label: 'All' }),
  Object.freeze({ id: 'battles', label: 'Battles & Sieges' }),
  Object.freeze({ id: 'voyages', label: 'Historic Voyages' }),
  Object.freeze({ id: 'world', label: 'World & Indigenous' }),
  Object.freeze({ id: 'sailing', label: 'Sailing & Rowing' }),
]);

export const LANDFALL_SCENARIOS = Object.freeze([
  // --- Battles & Sieges ---
  Object.freeze({
    id: 'castles-duel',
    category: 'battles',
    title: 'Two Castles · Havana Artillery Duel',
    yearLabel: '1600',
    shipLabel: 'Fortress Battery',
    placeLabel: 'Havana Channel',
    summary: 'Command La Punta’s cannon against El Morro across the 464 m harbor mouth — range by splash alone.',
    label: '1600 Two Castles · Havana Harbor Artillery Duel (La Punta vs El Morro)',
    castles: true,
    year: 1600,
    weather: 'sunset',
  }),
  Object.freeze({
    id: 'broadside-line-of-battle',
    category: 'battles',
    title: 'Line of Battle · First-Rate Duel',
    yearLabel: '1805',
    shipLabel: '104-Gun First-Rate',
    placeLabel: 'Open Atlantic',
    summary: 'HMS Victory yardarm-to-yardarm with the 104-gun Santísima Trinidad; full broadsides primed and ready.',
    label: '1805 Open-Ocean Line-of-Battle · HMS Victory vs Santísima Trinidad',
    ocean: true,
    year: 1805,
    ship: 'victory',
    colors: 'england',
    enemyColors: 'castile',
    enemyName: 'Santísima Trinidad',
    broadside: true,
    gunsReady: true,
    ammo: 'round',
    view: 'ship',
    weather: 'clear',
  }),
  Object.freeze({
    id: 'cartagena-siege-1586',
    category: 'battles',
    title: 'Assault on Cartagena de Indias',
    yearLabel: '1586',
    shipLabel: 'Armed Carrack',
    placeLabel: 'Cartagena, Spanish Main',
    summary: 'Lead Drake’s English squadron against Spanish defender San Mateo beneath Cartagena’s harbor walls.',
    label: '1586 Assault on Cartagena de Indias · English Raid vs Spanish Defenders',
    region: 'cartagena',
    year: 1586,
    ship: 'santa-maria',
    colors: 'england',
    fleet: 'santa-maria:enemy',
    enemyColors: 'castile',
    enemyName: 'San Mateo',
    broadside: true,
    gunsReady: true,
    ammo: 'round',
    view: 'ship',
    stage: 'coast',
    weather: 'clear',
  }),
  Object.freeze({
    id: 'san-juan-el-morro-1595',
    category: 'battles',
    title: 'Defense of San Juan · El Morro',
    yearLabel: '1595',
    shipLabel: 'Spanish Flagship',
    placeLabel: 'San Juan, Puerto Rico',
    summary: 'Defend San Juan’s headland roadstead in a balanced carrack duel against English raider HMS Defiance.',
    label: '1595 Defense of San Juan · El Morro Fortress vs English Raiders',
    region: 'san-juan',
    year: 1595,
    ship: 'santa-maria',
    colors: 'castile',
    fleet: 'santa-maria:enemy',
    enemyColors: 'england',
    enemyName: 'HMS Defiance',
    broadside: true,
    gunsReady: true,
    ammo: 'round',
    view: 'ship',
    stage: 'coast',
    weather: 'clear',
  }),
  Object.freeze({
    id: 'corsair-ambush-tortuga-1645',
    category: 'battles',
    title: 'Brethren of the Coast · Tortuga',
    yearLabel: '1645',
    shipLabel: 'Corsair Caravel',
    placeLabel: 'Île de la Tortue',
    summary: 'Load chain-shot off Tortuga to shred a Spanish treasure carrack’s rigging in golden afternoon light.',
    label: '1645 Brethren of the Coast · Corsair Ambush off Tortuga',
    region: 'tortuga',
    year: 1645,
    ship: 'pinta',
    colors: 'jolly-roger',
    fleet: 'santa-maria:enemy',
    enemyColors: 'castile',
    enemyName: 'Nuestra Señora de la Concepción',
    broadside: true,
    gunsReady: true,
    ammo: 'chain',
    view: 'ship',
    stage: 'coast',
    weather: 'clear',
    sunElev: 14,
    sunAzim: 255,
  }),
  Object.freeze({
    id: 'panama-sack-1671',
    category: 'battles',
    title: 'Morgan’s Raid · Panamá Viejo',
    yearLabel: '1671',
    shipLabel: 'Buccaneer Squadron',
    placeLabel: 'Panamá Bay',
    summary: 'Sail with a pirate consort and heated hot-shot against the Spanish guard galleon off Panamá Viejo.',
    label: '1671 Siege of Panamá Viejo · Hot-Shot Squadron Action',
    region: 'panama-viejo',
    year: 1671,
    ship: 'santa-maria',
    colors: 'jolly-roger',
    fleet: 'santa-maria:enemy,pinta:friendly',
    consortNames: 'Satisfaction',
    enemyColors: 'castile',
    enemyName: 'Galeón de Tierra Firme',
    broadside: true,
    gunsReady: true,
    ammo: 'hot',
    view: 'ship',
    stage: 'coast',
    weather: 'clear',
    sunElev: 12,
    sunAzim: 262,
  }),

  // --- Historic Voyages ---
  Object.freeze({
    id: 'ancient-nile-giza-2550bce',
    category: 'voyages',
    title: 'Ancient Nile · Oared Galley at Giza',
    yearLabel: '2550 BCE',
    shipLabel: '24-Oar River Galley',
    placeLabel: 'Giza & the Nile',
    summary: 'Row past Royal Giza Harbor, the Great Sphinx, and the gleaming white Great Pyramids under Old Kingdom skies.',
    label: '2550 BCE Ancient Nile · Sailing Past the Great Pyramids of Giza',
    region: 'giza-nile',
    year: -2550,
    ship: 'lusoria',
    colors: 'ancient-egypt',
    rowingEffort: 0.78,
    stage: 'coast',
    weather: 'clear',
    sunElev: 24,
    sunAzim: 84,
    clouds: 0.14,
    haze: 0.65,
  }),
  Object.freeze({
    id: 'ancient-nile-sunset-felucca',
    category: 'voyages',
    title: 'Ancient Nile · Golden-Hour Felucca',
    yearLabel: '2550 BCE',
    shipLabel: 'Lateen Felucca',
    placeLabel: 'Giza & the Nile',
    summary: 'Glide under lateen canvas across bronze sunset reflections with the Great Pyramids silhouetted along the bank.',
    label: '2550 BCE Ancient Nile · Golden Hour Felucca Sail by the Pyramids',
    region: 'giza-nile',
    year: -2550,
    ship: 'arab-dhow',
    colors: 'ancient-egypt',
    stage: 'coast',
    weather: 'sunset',
    view: 'ship',
    sunElev: 4.5,
    sunAzim: 266,
    clouds: 0.24,
    haze: 1.35,
  }),
  Object.freeze({
    id: 'viking-oseberg-mist',
    category: 'voyages',
    title: 'Viking Longship · Vestfold Fjord',
    yearLabel: '850',
    shipLabel: '30-Oar Longship',
    placeLabel: 'Oslofjord, Norway',
    summary: 'Pull thirty clinker-oak oars through cool Norse coastal mist along the pine-lined fjords of Vestfold.',
    label: '850 Viking Longship · Oseberg Fjord Approach in Sea Mist',
    latitude: 59.26,
    longitude: 10.45,
    shoreBearing: 290,
    year: 850,
    ship: 'oseberg',
    colors: 'norse',
    propulsion: 'oar',
    rowingEffort: 0.78,
    stage: 'coast',
    weather: 'mist',
  }),
  Object.freeze({
    id: 'columbus-1492-fleet',
    category: 'voyages',
    title: 'Columbus Landfall · Guanahaní',
    yearLabel: '1492',
    shipLabel: '3-Ship Castilian Fleet',
    placeLabel: 'Bahamas (Guanahaní)',
    summary: 'Approach the Lucayan shore on a crisp trade-wind reach aboard Santa María with Pinta and Niña in consort.',
    label: '1492 Columbus Fleet · Santa María, Pinta & Niña at Guanahaní',
    latitude: 24.05,
    longitude: -74.53,
    shoreBearing: 280,
    boatHeading: 280,
    windDir: 205,
    windSpeed: 6.5,
    year: 1492,
    ship: 'santa-maria',
    colors: 'castile',
    fleet: 'pinta:friendly,nina:friendly',
    consortNames: 'La Pinta,La Niña',
    view: 'ship',
    stage: 'coast',
    weather: 'clear',
  }),
  Object.freeze({
    id: 'palos-1492-departure',
    category: 'voyages',
    title: 'Palos de la Frontera · Departure',
    yearLabel: '1492',
    shipLabel: '3-Ship Castilian Fleet',
    placeLabel: 'Huelva, Spain',
    summary: 'Stand out from the Río Tinto estuary at golden sunset with Santa María, Pinta, and Niña bound west.',
    label: '1492 Palos de la Frontera · Columbus Expedition Departure',
    region: 'palos-huelva',
    year: 1492,
    ship: 'santa-maria',
    colors: 'castile',
    fleet: 'pinta:friendly,nina:friendly',
    consortNames: 'La Pinta,La Niña',
    view: 'ship',
    stage: 'coast',
    weather: 'sunset',
  }),
  Object.freeze({
    id: 'lisbon-carreira-1550',
    category: 'voyages',
    title: 'Carreira da Índia · Lisbon Armada',
    yearLabel: '1550',
    shipLabel: 'Portuguese Squadron',
    placeLabel: 'Lisboa · Tagus',
    summary: 'Cast off from the Ribeira das Naus royal arsenal with two Portuguese caravel escorts down the Tagus.',
    label: '1550 Carreira da Índia · Portuguese Armada at Lisbon Dock',
    region: 'lisbon',
    year: 1550,
    ship: 'santa-maria',
    colors: 'portugal',
    fleet: 'pinta:friendly,nina:friendly',
    consortNames: 'Caravela Bérrio,São Rafael',
    stage: 'dock',
    weather: 'clear',
  }),
  Object.freeze({
    id: 'treasure-flota-havana-1565',
    category: 'voyages',
    title: 'Spanish Treasure Flota · Havana',
    yearLabel: '1565',
    shipLabel: 'Flota Convoy',
    placeLabel: 'Havana Harbor',
    summary: 'Bring a three-vessel Castilian silver convoy into the fortified channel of San Cristóbal de La Habana.',
    label: '1565 Spanish Treasure Flota · Havana Harbor Convoy',
    region: 'havana',
    year: 1565,
    ship: 'santa-maria',
    colors: 'castile',
    fleet: 'pinta:friendly,nina:friendly',
    consortNames: 'San Felipe,Santa Clara',
    view: 'ship',
    stage: 'coast',
    weather: 'clear',
  }),
  Object.freeze({
    id: 'cape-town-table-bay-1679',
    category: 'voyages',
    title: 'Cape of Good Hope · Table Bay (Cape Town)',
    yearLabel: '1679',
    shipLabel: 'VOC East Indiaman',
    placeLabel: 'Table Bay, South Africa',
    summary: 'Stand into Table Bay beneath the sheer sandstone wall of Table Mountain and the pentagonal Castle of Good Hope aboard a Dutch VOC East Indiaman.',
    label: '1679 Cape Town · VOC East Indiaman Arriving in Table Bay beneath Table Mountain',
    region: 'cape-town',
    year: 1679,
    astroDate: '1679-03-14T14:30:00Z',
    ship: 'santa-maria',
    colors: 'netherlands',
    fleet: 'pinta:friendly',
    consortNames: 'VOC Jacht Goede Hoop',
    view: 'ship',
    stage: 'coast',
    weather: 'clear',
    boatHeading: 192,
    windSpeed: 8.2,
    swellHs: 1.4,
    swellLength: 108,
    sunElev: 26,
    sunAzim: 325,
    clouds: 0.44,
    cloudBase: 1.05,
    haze: 0.48,
    orbitYaw: 165,
    orbitElevation: 11,
  }),
  Object.freeze({
    id: 'shackleton-endurance-1915',
    category: 'voyages',
    title: 'Shackleton’s Endurance · Weddell Sea Ice',
    yearLabel: '1915',
    shipLabel: 'Endurance (Barquentine)',
    placeLabel: 'Weddell Sea · Elephant Island',
    summary: 'January 1915 — Con Ernest Shackleton’s polar ship through fractured Weddell Sea pack ice, turquoise tabular icebergs, and glacial growlers off Elephant Island.',
    label: '1915 Shackleton’s Endurance · Threading Weddell Sea Pack Ice & Antarctic Icebergs',
    region: 'elephant-island',
    year: 1915,
    astroDate: '1915-01-18T17:30:00Z',
    ship: 'flying-cloud',
    colors: 'england',
    view: 'ship',
    stage: 'coast',
    weather: 'clear',
    windSpeed: 9.2,
    swellHs: 1.35,
    swellLength: 118,
    sunElev: 20,
    sunAzim: 318,
    clouds: 0.46,
    cloudBase: 0.90,
    haze: 0.44,
    rain: 0.08,
    precipitation: 1,
    orbitYaw: 42,
    orbitElevation: 10,
  }),

  // --- World & Indigenous ---
  Object.freeze({
    id: 'hawaii-first-contact-1778',
    category: 'world',
    title: 'First Contact · Hawaiʻi (Waimea Bay)',
    yearLabel: '1778',
    shipLabel: 'HMS Resolution + Waʻa',
    placeLabel: 'Waimea Bay, Kauaʻi',
    summary: 'January 20, 1778 — HMS Resolution & HMS Discovery anchor off Kauaʻi’s emerald volcanic ridges as Native Hawaiian waʻa canoes paddle out from the Waimea ahupuaʻa shore.',
    label: '1778 First Contact in Hawaiʻi · HMS Resolution & Hawaiian Waʻa at Waimea Bay, Kauaʻi',
    region: 'waimea-kauai',
    year: 1778,
    astroDate: '1778-01-20T22:30:00Z',
    ship: 'santa-maria',
    colors: 'england',
    fleet: 'taino-canoe:friendly,taino-canoe:friendly,pinta:friendly',
    consortNames: 'Waʻa Kaulua,Waʻa Kaukahi,HMS Discovery',
    view: 'ship',
    stage: 'coast',
    weather: 'clear',
    windSpeed: 6.4,
    swellHs: 0.95,
    swellLength: 88,
    sunElev: 22,
    sunAzim: 248,
    clouds: 0.34,
    haze: 0.55,
    orbitYaw: 42,
    orbitElevation: 11,
  }),
  Object.freeze({
    id: 'taino-canoe-xaragua-1492',
    category: 'world',
    title: 'Taíno War Canoe · Xaraguá Coast',
    yearLabel: '1492',
    shipLabel: '30-Person Dugout',
    placeLabel: 'Hispaniola (Xaraguá)',
    summary: 'Paddle a carved ceiba dugout canoe along the palm-fringed shoreline of a thriving Taíno cacicazgo.',
    label: '1492 Taíno War Canoe · Xaraguá Coast, Hispaniola',
    latitude: 18.45,
    longitude: -72.85,
    shoreBearing: 185,
    year: 1492,
    ship: 'taino-canoe',
    colors: 'indigenous-confederacy',
    propulsion: 'oar',
    rowingEffort: 0.80,
    view: 'ship',
    stage: 'coast',
    weather: 'clear',
    swellHs: 0.42,
    swellLength: 52,
    windSpeed: 4.4,
  }),
  Object.freeze({
    id: 'rogue-liberator-wabanaki-1615',
    category: 'world',
    title: 'Defense of Wabanaki Dawnland',
    yearLabel: '1615',
    shipLabel: 'Allied Caravel',
    placeLabel: 'Casco Bay, Maine',
    summary: 'Intercept a hostile colonial brigantine off a sovereign Wabanaki birchbark village along the spruce coast.',
    label: '1615 Rogue Liberator · Defending Wabanaki Wigwam Village (Maine)',
    latitude: 43.68,
    longitude: -70.20,
    shoreBearing: 305,
    year: 1615,
    ship: 'nina',
    colors: 'indigenous-confederacy',
    fleet: 'pinta:enemy',
    enemyColors: 'england',
    enemyName: 'Colonial Brigantine',
    broadside: true,
    gunsReady: true,
    ammo: 'round',
    view: 'ship',
    sovereignPolity: 'abenaki-algonquian',
    stage: 'coast',
    weather: 'clear',
  }),
  Object.freeze({
    id: 'ming-junk-macau-1557',
    category: 'world',
    title: 'Ming Ocean Junk · Macau',
    yearLabel: '1557',
    shipLabel: 'Battened Ocean Junk',
    placeLabel: 'Macau · Pearl River',
    summary: 'Sail a multi-masted Chinese ocean junk with curved battened lugsails across Macau’s headland bay.',
    label: '1557 Ming Ocean Junk · Macau & South China Sea',
    region: 'macau',
    year: 1557,
    ship: 'asian-junk',
    colors: 'ming',
    view: 'ship',
    stage: 'coast',
    weather: 'clear',
  }),
  Object.freeze({
    id: 'ottoman-xebec-constantinople-1550',
    category: 'world',
    title: 'Ottoman Xebec · Constantinople',
    yearLabel: '1550',
    shipLabel: '3-Masted Xebec',
    placeLabel: 'Bosphorus · İstanbul',
    summary: 'Slice through the Bosphorus under three sweeping lateen yards beneath the domes of Constantinople.',
    label: '1550 Ottoman Xebec · Constantinople & the Bosphorus',
    region: 'istanbul',
    year: 1550,
    ship: 'ottoman-xebec',
    colors: 'ottoman',
    view: 'ship',
    stage: 'coast',
    weather: 'clear',
  }),
  Object.freeze({
    id: 'monsoon-dhow-hormuz-1550',
    category: 'world',
    title: 'Monsoon Dhow · Strait of Hormuz',
    yearLabel: '1550',
    shipLabel: 'Oceanic Dhow',
    placeLabel: 'Hormuz, Persian Gulf',
    summary: 'Work a swift lateen-rigged Arabian Sea dhow across the arid island roadstead of Hormuz.',
    label: '1550 Monsoon Dhow · Strait of Hormuz',
    region: 'hormuz',
    year: 1550,
    ship: 'arab-dhow',
    colors: 'arab-dhow',
    view: 'ship',
    stage: 'coast',
    weather: 'clear',
  }),

  // --- Sailing & Rowing ---
  Object.freeze({
    id: 'cape-horn-flying-cloud-1851',
    category: 'sailing',
    title: 'Rounding Cape Horn · Flying Cloud',
    yearLabel: '1851',
    shipLabel: 'Extreme Clipper',
    placeLabel: 'Cape Horn · Isla Hornos',
    summary: 'Drive the extreme clipper Flying Cloud past Cape Horn’s snow-dusted basalt cliffs in roaring July 1851 Southern Ocean gales and 5 m Drake Passage swells.',
    label: '1851 Rounding Cape Horn · Flying Cloud in the Furious Fifties',
    region: 'cape-horn',
    year: 1851,
    astroDate: '1851-07-23T15:30:00Z',
    ship: 'flying-cloud',
    colors: 'usa',
    stage: 'coast',
    view: 'ship',
    weather: 'clear',
    boatHeading: 285,
    windDir: 295,
    windSpeed: 15.5,
    swellDir: 325,
    swellHs: 4.8,
    swellLength: 175,
    choppy: 1.55,
    foam: 1.45,
    sunElev: 18,
    sunAzim: 108,
    haze: 0.65,
    clouds: 0.78,
    cloudBase: 0.74,
    cloudDepth: 2.6,
    cloudDensity: 1.35,
    cloudAnvil: 0.25,
    front: 'squall',
    rain: 0.22,
    precipitation: 2,
    orbitYaw: 52,
    orbitElevation: 10,
  }),
  Object.freeze({
    id: 'clipper-trade-winds',
    category: 'sailing',
    title: 'Extreme Clipper · Flying Cloud',
    yearLabel: '1851',
    shipLabel: 'Extreme Clipper',
    placeLabel: 'Trade-Wind Ocean',
    summary: 'Drive the 1851 Boston extreme clipper Flying Cloud at 13+ knots under towering royals and skysails.',
    label: '1851 Age of Clippers · Flying Cloud Running the Trade Winds',
    ocean: true,
    latitude: 22.0,
    longitude: -48.0,
    year: 1851,
    ship: 'flying-cloud',
    colors: 'usa',
    view: 'ship',
    weather: 'clear',
    windSpeed: 12.5,
  }),
  Object.freeze({
    id: 'gipsy-moth-solo-1966',
    category: 'sailing',
    title: 'Solo Ketch · Gipsy Moth IV',
    yearLabel: '1966',
    shipLabel: '53-ft Ocean Ketch',
    placeLabel: 'Saba, Lesser Antilles',
    summary: 'Carve a brisk beam reach past the volcanic cliffs of Saba aboard Sir Francis Chichester’s modern ketch.',
    label: '1966 Solo Ocean Ketch · Gipsy Moth IV off Saba',
    region: 'saba',
    year: 1966,
    ship: 'gipsy-moth-iv',
    colors: 'england',
    stage: 'coast',
    view: 'ship',
    weather: 'clear',
    windSpeed: 9.0,
  }),
]);

// Legacy scenario IDs retained as aliases so older shared links & tests continue resolving cleanly.
const LEGACY_SCENARIO_ALIASES = Object.freeze({
  'jamestown-1610': Object.freeze({ id: 'jamestown-1610', region: 'jamestown', year: 1610, ship: 'pinta', colors: 'england', fleet: 'nina:friendly', stage: 'coast', weather: 'clear' }),
  'port-royal-buccaneers-1670': Object.freeze({ id: 'port-royal-buccaneers-1670', region: 'port-royal', year: 1670, ship: 'victory', colors: 'england', fleet: 'pinta:friendly,nina:friendly', stage: 'coast', weather: 'clear' }),
  'sovereign-shawmut-1650': Object.freeze({ id: 'sovereign-shawmut-1650', latitude: 42.3601, longitude: -71.0589, shoreBearing: 275, year: 1650, ship: 'pinta', colors: 'indigenous-confederacy', sovereignPolity: 'abenaki-algonquian', stage: 'coast', weather: 'clear' }),
  'rogue-liberator-taino-1510': Object.freeze({ id: 'rogue-liberator-taino-1510', latitude: 19.95, longitude: -75.85, shoreBearing: 5, year: 1510, ship: 'nina', colors: 'indigenous-confederacy', sovereignPolity: 'taino-greater-antilles', stage: 'coast', weather: 'clear' }),
});

// Curated pre-colonial & Native American coastal village landfalls across all 9 culture regions.
export const INDIGENOUS_VILLAGE_PRESETS = Object.freeze([
  Object.freeze({ id: 'wabanaki-casco', label: 'Wabanaki / Abenaki Birchbark Wigwam Village · Casco Bay, Maine (1550)', latitude: 43.68, longitude: -70.20, shoreBearing: 305, year: 1550 }),
  Object.freeze({ id: 'shawmut-1550', label: 'Massachusett / Algonquian Village · Shawmut / Boston Harbor (1550)', latitude: 42.3601, longitude: -71.0589, shoreBearing: 275, year: 1550 }),
  Object.freeze({ id: 'lenape-mannahatta', label: 'Lenape / Algonquian Longhouse Village · Mannahatta / New York (1550)', latitude: 40.703, longitude: -74.014, shoreBearing: 15, year: 1550 }),
  Object.freeze({ id: 'powhatan-chesapeake', label: 'Powhatan Tsenacommacah Longhouse Town · Chesapeake Bay (1550)', latitude: 37.208, longitude: -76.778, shoreBearing: 30, year: 1550 }),
  Object.freeze({ id: 'taino-xaragua', label: 'Taíno Cacicazgo (Bohíos & Caney) · Tiburon / Hispaniola (1495)', latitude: 18.45, longitude: -72.85, shoreBearing: 185, year: 1495 }),
  Object.freeze({ id: 'kalinago-dominica', label: 'Kalinago (Island Carib) Carbet Stronghold · Waitukubuli / Dominica (1550)', latitude: 15.30, longitude: -61.38, shoreBearing: 75, year: 1550 }),
  Object.freeze({ id: 'maya-cozumel', label: 'Chontal Maya Coastal Trading Port · Cozumel, Yucatán (1518)', latitude: 20.51, longitude: -86.95, shoreBearing: 105, year: 1518 }),
  Object.freeze({ id: 'wayuu-maracaibo', label: 'Añú / Wayuu Lagoon Palafito Stilt Village · Lake Maracaibo (1550)', latitude: 10.95, longitude: -71.60, shoreBearing: 265, year: 1550 }),
  Object.freeze({ id: 'tupinamba-guanabara', label: 'Tupinambá Coastal Maloca Village · Guanabara Bay, Brazil (1545)', latitude: -22.906, longitude: -43.172, shoreBearing: 340, year: 1545 }),
  Object.freeze({ id: 'calusa-charlotte-harbor', label: 'Calusa Shell-Mound Chiefdom · Southwest Florida (1550)', latitude: 26.64, longitude: -82.18, shoreBearing: 85, year: 1550 }),
  Object.freeze({ id: 'chincha-callao', label: 'Chincha / Andean Coastal Fishing & Balsa Harbor · Peru (1532)', latitude: -13.45, longitude: -76.20, shoreBearing: 75, year: 1532 }),
]);

const SCENARIO_CLEANUP_KEYS = [
  'state', 'scenario', 'situation', 'broadside', 'broadsideSide', 'broadsideRange',
  'castles', 'mode', 'gunsReady', 'ammo', 'fleet', 'follower', 'sovereignPolity', 'propulsion',
  'enemyColors', 'enemyName', 'consortNames', 'crewCulture', 'continue', 'newVoyage', 'pilotArrived',
  'cam', 'boatX', 'boatZ', 'boatRudder', 'boatHeading', 'windDir', 'windSpeed',
  'swellDir', 'swellHs', 'swellLength', 'choppy', 'foam', 'canvas', 'astroDate',
  'boatLength', 'boatBeam', 'boatEye', 'shipScale', 'ship', 'colors', 'rowingEffort',
  'sunElev', 'sunAzim', 'clouds', 'haze', 'cloudBase', 'cloudDepth', 'cloudDensity', 'cloudAnvil',
  'front', 'frontKind', 'rain', 'precipitation', 'thunder',
  'orbitDistance', 'orbitYaw', 'orbitElevation', 'orbitPanX', 'orbitPanY', 'orbitPanZ',
];

export function scenarioStageURL(href, scenarioOrId, fallbackStage = 'coast', fallbackWeather = 'clear') {
  const cleanId = typeof scenarioOrId === 'string' ? scenarioOrId.replace(/^scenario:/, '') : null;
  const sc = typeof scenarioOrId === 'string'
    ? (LANDFALL_SCENARIOS.find(s => s.id === cleanId) || LEGACY_SCENARIO_ALIASES[cleanId])
    : scenarioOrId;
  if (!sc) throw new RangeError(`Unknown landfall scenario: ${scenarioOrId}`);
  const stage = sc.stage || fallbackStage || 'coast';
  const weather = sc.weather || fallbackWeather || 'clear';
  let url;
  if (sc.castles) {
    url = new URL(href);
    for (const k of [...SCENARIO_CLEANUP_KEYS, 'landfall', 'region', 'lat', 'lon', 'latitude', 'longitude', 'ocean', 'view', 'boat', 'boatSpeed', 'windSpeed', 'swellDir', 'swellHs', 'swellLength']) {
      url.searchParams.delete(k);
    }
    url.searchParams.set('castles', '1');
    url.searchParams.set('weather', weather);
  } else if (sc.ocean) {
    url = new URL(href);
    for (const k of [...SCENARIO_CLEANUP_KEYS, 'landfall', 'region', 'lat', 'lon', 'latitude', 'longitude', 'swellDir', 'swellHs', 'swellLength']) {
      url.searchParams.delete(k);
    }
    url.searchParams.set('ocean', '1');
    url.searchParams.set('weather', weather);
    if (sc.latitude !== undefined && sc.longitude !== undefined) {
      url.searchParams.set('lat', String(sc.latitude));
      url.searchParams.set('lon', String(sc.longitude));
    }
  } else if (sc.region === 'saba') {
    url = landfallStageURL(href, stage === 'dock' ? 'coast' : stage, weather);
    for (const k of [...SCENARIO_CLEANUP_KEYS, 'region', 'lat', 'lon', 'latitude', 'longitude']) url.searchParams.delete(k);
  } else {
    const regionSpec = sc.region
      ? sc.region
      : { latitude: sc.latitude, longitude: sc.longitude, shoreBearing: sc.shoreBearing, year: sc.year };
    url = coastalRegionStageURL(href, regionSpec, stage, weather, sc.year);
    const computedHeading = url.searchParams.get('boatHeading');
    const computedWindDir = url.searchParams.get('windDir');
    const computedWindSpeed = url.searchParams.get('windSpeed');
    const computedSwellDir = url.searchParams.get('swellDir');
    const computedSwellHs = url.searchParams.get('swellHs');
    const computedSwellLength = url.searchParams.get('swellLength');
    for (const k of SCENARIO_CLEANUP_KEYS) url.searchParams.delete(k);
    if (computedHeading) url.searchParams.set('boatHeading', computedHeading);
    if (computedWindDir) url.searchParams.set('windDir', computedWindDir);
    if (computedWindSpeed) url.searchParams.set('windSpeed', computedWindSpeed);
    if (computedSwellDir) url.searchParams.set('swellDir', computedSwellDir);
    if (computedSwellHs) url.searchParams.set('swellHs', computedSwellHs);
    if (computedSwellLength) url.searchParams.set('swellLength', computedSwellLength);
  }
  url.searchParams.set('scenarioPreset', sc.id);
  if (sc.year !== undefined) url.searchParams.set('year', String(sc.year));
  if (sc.ship) url.searchParams.set('ship', sc.ship);
  if (sc.colors) url.searchParams.set('colors', sc.colors);
  if (sc.enemyColors) url.searchParams.set('enemyColors', sc.enemyColors);
  if (sc.enemyName) url.searchParams.set('enemyName', sc.enemyName);
  if (sc.consortNames) url.searchParams.set('consortNames', sc.consortNames);
  if (sc.propulsion) url.searchParams.set('propulsion', sc.propulsion);
  if (sc.rowingEffort !== undefined) url.searchParams.set('rowingEffort', String(sc.rowingEffort));
  if (sc.fleet) {
    url.searchParams.set('fleet', sc.fleet);
    url.searchParams.set('follower', '1');
  } else if (!sc.broadside && !sc.castles) {
    url.searchParams.set('follower', '0');
  }
  if (sc.broadside) url.searchParams.set('broadside', '1');
  if (sc.gunsReady) url.searchParams.set('gunsReady', '1');
  if (sc.ammo) url.searchParams.set('ammo', sc.ammo);
  if (sc.sovereignPolity) url.searchParams.set('sovereignPolity', sc.sovereignPolity);
  if (sc.view) {
    url.searchParams.set('view', sc.view);
    url.searchParams.set('boat', sc.view === 'boat' ? '1' : '0');
  }
  if (sc.boatHeading !== undefined) url.searchParams.set('boatHeading', String(sc.boatHeading));
  if (sc.windDir !== undefined) url.searchParams.set('windDir', String(sc.windDir));
  if (sc.windSpeed !== undefined) url.searchParams.set('windSpeed', String(sc.windSpeed));
  if (sc.swellDir !== undefined) url.searchParams.set('swellDir', String(sc.swellDir));
  if (sc.swellHs !== undefined) url.searchParams.set('swellHs', String(sc.swellHs));
  if (sc.swellLength !== undefined) url.searchParams.set('swellLength', String(sc.swellLength));
  if (sc.choppy !== undefined) url.searchParams.set('choppy', String(sc.choppy));
  if (sc.foam !== undefined) url.searchParams.set('foam', String(sc.foam));
  if (sc.canvas !== undefined) url.searchParams.set('canvas', String(sc.canvas));
  if (sc.astroDate !== undefined) url.searchParams.set('astroDate', String(sc.astroDate));
  if (sc.sunElev !== undefined) url.searchParams.set('sunElev', String(sc.sunElev));
  if (sc.sunAzim !== undefined) url.searchParams.set('sunAzim', String(sc.sunAzim));
  if (sc.clouds !== undefined) url.searchParams.set('clouds', String(sc.clouds));
  if (sc.haze !== undefined) url.searchParams.set('haze', String(sc.haze));
  if (sc.cloudBase !== undefined) url.searchParams.set('cloudBase', String(sc.cloudBase));
  if (sc.cloudDepth !== undefined) url.searchParams.set('cloudDepth', String(sc.cloudDepth));
  if (sc.cloudDensity !== undefined) url.searchParams.set('cloudDensity', String(sc.cloudDensity));
  if (sc.cloudAnvil !== undefined) url.searchParams.set('cloudAnvil', String(sc.cloudAnvil));
  if (sc.front !== undefined) url.searchParams.set('front', String(sc.front));
  if (sc.rain !== undefined) url.searchParams.set('rain', String(sc.rain));
  if (sc.precipitation !== undefined) url.searchParams.set('precipitation', String(sc.precipitation));
  if (sc.thunder !== undefined) url.searchParams.set('thunder', String(sc.thunder));
  if (sc.orbitYaw !== undefined) url.searchParams.set('orbitYaw', String(sc.orbitYaw));
  if (sc.orbitElevation !== undefined) url.searchParams.set('orbitElevation', String(sc.orbitElevation));
  if (sc.orbitDistance !== undefined) url.searchParams.set('orbitDistance', String(sc.orbitDistance));
  return url;
}

export function createScenariosUI({
  dock,
  activeScenarioId = null,
  isCareerSession = false,
  savedCareerSummary = '',
  onContinueCareer = null,
  onStartCareer = null,
  onOpenLandfall = null,
  onOpen = () => {},
}) {
  const button = document.createElement('button');
  button.id = 'scenarios-button';
  button.type = 'button';
  button.className = 'icon-button dock-core-btn';
  button.title = 'Play standalone scenarios without career mode';
  button.setAttribute('aria-controls', 'scenarios-panel');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-label', 'Scenarios');
  button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 2 14.8 8.2 21.5 9 16.5 13.6 17.9 20.3 12 16.9 6.1 20.3 7.5 13.6 2.5 9 9.2 8.2 12 2z"/></svg><span class="dock-label">Scenarios</span>`;

  const backdrop = document.createElement('div');
  backdrop.id = 'scenarios-backdrop';
  backdrop.hidden = true;

  const panel = document.createElement('section');
  panel.id = 'scenarios-panel';
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', 'scenarios-title');

  const modeBadge = activeScenarioId
    ? 'Scenario Mode · Career Safe'
    : isCareerSession
      ? 'In Career · Scenarios Never Touch Save'
      : 'Free Sail · Career Safe';

  panel.innerHTML = `
    <div class="scenarios-header">
      <div class="scenarios-title-wrap">
        <strong id="scenarios-title">Play Scenarios</strong>
        <span class="scenarios-mode-badge">${modeBadge}</span>
      </div>
      <button type="button" class="icon-button scenarios-close" aria-label="Close scenarios" title="Close">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
      </button>
    </div>
    <div class="scenarios-toolbar">
      <div class="scenarios-tabs" role="tablist" aria-label="Scenario categories"></div>
      <input type="search" class="scenarios-search" id="scenarios-search" placeholder="Filter scenarios, ships, eras…" aria-label="Filter scenarios">
    </div>
    <div class="scenarios-scroll">
      <div class="scenarios-grid" id="scenarios-grid" role="list"></div>
    </div>
    <div class="scenarios-footer">
      <div class="scenarios-career-actions"></div>
      <button type="button" class="scenarios-landfall-link">Custom Port / Coordinates…</button>
    </div>
  `;

  const tabsEl = panel.querySelector('.scenarios-tabs');
  const searchEl = panel.querySelector('#scenarios-search');
  const gridEl = panel.querySelector('#scenarios-grid');
  const careerActionsEl = panel.querySelector('.scenarios-career-actions');
  let activeCategory = 'all';

  const renderCards = () => {
    const q = searchEl.value.trim().toLowerCase();
    gridEl.replaceChildren();
    const list = LANDFALL_SCENARIOS.filter((sc) => {
      if (activeCategory !== 'all' && sc.category !== activeCategory) return false;
      if (!q) return true;
      const hay = `${sc.title || sc.label} ${sc.yearLabel || ''} ${sc.shipLabel || ''} ${sc.placeLabel || ''} ${sc.summary || ''}`.toLowerCase();
      return hay.includes(q);
    });
    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'scenarios-empty';
      empty.textContent = 'No scenarios match that filter.';
      gridEl.append(empty);
      return;
    }
    for (const sc of list) {
      const isCurrent = activeScenarioId === sc.id;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `scenario-card${isCurrent ? ' is-active' : ''}`;
      card.dataset.scenarioId = sc.id;
      card.innerHTML = `
        <div class="scenario-card-top">
          <span class="scenario-year">${sc.yearLabel || (sc.year != null ? formatHistoricalYear(sc.year) : '1550')}</span>
          <span class="scenario-ship">${sc.shipLabel || sc.ship || 'Vessel'}</span>
          ${isCurrent ? '<span class="scenario-playing">Playing</span>' : ''}
        </div>
        <strong class="scenario-card-title">${sc.title || sc.label}</strong>
        <span class="scenario-card-place">${sc.placeLabel || ''}</span>
        <span class="scenario-card-summary">${sc.summary || ''}</span>
      `;
      card.onclick = () => {
        setOpen(false);
        location.assign(scenarioStageURL(location.href, sc).href);
      };
      gridEl.append(card);
    }
  };

  for (const cat of SCENARIO_CATEGORIES) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = `scenarios-tab${cat.id === activeCategory ? ' is-active' : ''}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(cat.id === activeCategory));
    tab.textContent = cat.label;
    tab.onclick = () => {
      activeCategory = cat.id;
      for (const b of tabsEl.querySelectorAll('.scenarios-tab')) {
        const on = b === tab;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', String(on));
      }
      renderCards();
    };
    tabsEl.append(tab);
  }
  searchEl.oninput = renderCards;

  if (savedCareerSummary && typeof onContinueCareer === 'function') {
    const contBtn = document.createElement('button');
    contBtn.type = 'button';
    contBtn.className = 'scenarios-career-btn is-primary';
    contBtn.textContent = 'Continue Career';
    contBtn.title = savedCareerSummary;
    contBtn.onclick = () => { setOpen(false); onContinueCareer(); };
    careerActionsEl.append(contBtn);
  }
  if (!isCareerSession && typeof onStartCareer === 'function') {
    const startBtn = document.createElement('button');
    startBtn.type = 'button';
    startBtn.className = 'scenarios-career-btn';
    startBtn.textContent = savedCareerSummary ? 'Career Menu' : 'Start Career (Lisboa 1550)';
    startBtn.onclick = () => { setOpen(false); onStartCareer(); };
    careerActionsEl.append(startBtn);
  }
  panel.querySelector('.scenarios-landfall-link').onclick = () => {
    setOpen(false);
    onOpenLandfall?.();
  };

  const setOpen = (open) => {
    panel.hidden = !open;
    backdrop.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('scenarios-open', open);
    if (open) {
      onOpen();
      renderCards();
      if (document.pointerLockElement) document.exitPointerLock();
      panel.querySelector('.scenarios-close')?.focus({ preventScroll: true });
    }
  };
  button.onclick = () => setOpen(panel.hidden);
  backdrop.onclick = () => setOpen(false);
  panel.querySelector('.scenarios-close').onclick = () => setOpen(false);
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) {
      e.preventDefault();
      setOpen(false);
      button.focus();
    }
  });

  dock?.append(button);
  document.body.append(backdrop, panel);
  renderCards();

  return {
    button,
    panel,
    open: () => setOpen(true),
    close: () => setOpen(false),
    isOpen: () => !panel.hidden,
  };
}

export function createLandfallUI({dock,active,stage,weather,region=ISLAND,discovery=null,onUpgradeApplied=null,onIndigenousAction=null,onOpenScenarios=null,onWeather,onOpen,getPosition,getVoyage=null,getBoat=null,mountWarp=null,onWarpCoords=null,isWarpAllowed=null}){
  const button=document.createElement('button');button.textContent='Landfall';button.id='landfall-button';
  button.setAttribute('aria-controls','landfall-panel');button.setAttribute('aria-expanded','false');
  const panel=document.createElement('section');panel.id='landfall-panel';panel.hidden=true;
  panel.setAttribute('aria-labelledby','landfall-title');
  const isSaba=!region||region.id==='saba';
  const simYear=Number.isFinite(region?.year)?region.year:1550;
  const simYearLabel=formatHistoricalYear(simYear);
  const eraInfo=resolveColonialEra(simYear);
  const growth=region?.colonyGrowth||(isSaba?null:computeColonyGrowthProfile(region,simYear));
  const indigenous=region?.indigenousSettlement||(isSaba?null:computeIndigenousSettlementProfile(region,simYear));
  const indigenousCulture=resolveIndigenousCultureRegion(region?.latitude,region?.longitude);
  const isWilderness=!isSaba&&region.hasColonialPort===false;
  const hasIndigenousVillage=Boolean(isWilderness&&indigenous?.hasIndigenousSettlement);
  const stageBadge=growth?.stage?growth.stage.replace(/-/g,' '):(isWilderness?'wilderness':'settlement');
  const titleText=isSaba?'Saba · Lesser Antilles':`${region.name} (${simYearLabel})${region.subtitle?' · '+region.subtitle:hasIndigenousVillage?` · ${indigenous.polityName||indigenous.cultureName}`:isWilderness?` · ${simYearLabel} Wilderness Coast`:''}`;
  const introText=isSaba
    ?'Volcanic steep-to shores, steep terraced slopes, and open roadsteads off Wells Bay.'
    :isWilderness
      ?`${region.name} (${region.latitude.toFixed(3)}°, ${region.longitude.toFixed(3)}°) in ${simYearLabel} (${eraInfo.label}) — uncharted natural coastline and estuaries with no European colonial port established.${hasIndigenousVillage?` Inhabited by ${indigenous.cultureName} (${indigenous.settlementStyle}; est. ~${indigenous.estimatedVillagePopulation} residents). ${indigenous.historicalNote}`:''}${growth?.historicalNote?' '+growth.historicalNote+'.':''}`
      :`${region.name} (${region.latitude.toFixed(3)}°, ${region.longitude.toFixed(3)}°) in ${simYearLabel} (${eraInfo.label} · ${stageBadge}) — historic harbour approaches, waterfront quays, and living coastal hinterland.${growth?.historicalNote?' '+growth.historicalNote+'.':''}`;
  panel.innerHTML=`<div class="panel-header"><strong id="landfall-title">${titleText}</strong><button class="icon-button" aria-label="Hide landfall" title="Hide landfall"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div>
    <div class="panel-body"><p class="landfall-intro">${introText}</p>
    <div id="landfall-discovery-card" hidden></div>
    <div id="landfall-indigenous-sovereignty" hidden></div>
    <div class="landfall-destinations" style="display:grid;gap:6px;margin:8px 0">
      <button type="button" id="landfall-open-scenarios" class="landfall-scenarios-shortcut" hidden>★ Browse Curated Scenarios →</button>
      <div class="landfall-warp-group" id="landfall-warp-group" hidden><span>Warp to Place or Coordinates (on water)</span><div id="landfall-warp-slot"></div></div>
      <label style="display:grid;gap:4px"><span>Historical Port or Indigenous Coast</span><select id="landfall-region" aria-label="Coastal region"></select></label>
      <div style="display:grid;grid-template-columns:minmax(0,1fr) 82px;gap:6px;align-items:end">
        <label style="display:grid;gap:2px"><span>Historical Era</span><select id="landfall-era" aria-label="Historical era"></select></label>
        <label style="display:grid;gap:2px"><span>Year</span><input id="landfall-year" type="number" min="-3500" max="2026" step="1" value="${simYear}"></label>
      </div>
      <div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px;align-items:end">
        <label style="display:grid;gap:2px"><span>Latitude (°N)</span><input id="landfall-lat" type="number" min="-85" max="85" step="0.001" value="${region.latitude.toFixed(3)}"></label>
        <label style="display:grid;gap:2px"><span>Longitude (°E)</span><input id="landfall-lon" type="number" min="-180" max="180" step="0.001" value="${region.longitude.toFixed(3)}"></label>
      </div>
      <button type="button" id="landfall-goto" style="width:100%">Sail to coordinates</button>
    </div>
    <div class="landfall-stages" role="group" aria-label="Landfall starting point"></div>
    <p>Approach from the horizon, outer roadstead, or ${isSaba ? 'off Wells Bay' : 'harbour quay'}. Sailing physics remain at normal speed.</p>
    <div class="landfall-weather" role="group" aria-label="Landfall weather"></div>
    <div id="landfall-sun-sliders" class="landfall-sun-sliders"></div>
    <p id="landfall-position"></p><details><summary>World map & sources</summary><div id="landfall-chart"></div>
    <p>World overview · Click any coastline on the chart to set coordinates.</p>
    <p class="landfall-credit">Relief and aerial imagery: Beeldmateriaal Nederland, Saba 2023 LiDAR / Saba RGB (CC BY 4.0), AWS Terrarium SRTM Z13/Z14, and Esri World Imagery, downsampled, reprojected and modified for 1550–1689 terrain, colour and vegetation seeds. Wells Bay shoreline: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>, ODbL1.0; modified coastal data and reconstruction recipe are in the public project repository. World outline: Natural Earth (public domain).</p></details>
    <button id="landfall-ocean">Return to open ocean</button></div>`;
  const regionSelect=panel.querySelector('#landfall-region');
  const eraSelect=panel.querySelector('#landfall-era');
  const yearInput=panel.querySelector('#landfall-year');
  const latInput=panel.querySelector('#landfall-lat');
  const lonInput=panel.querySelector('#landfall-lon');
  for(const era of [ANCIENT_ANTIQUITY_ERA,...Object.values(COLONIAL_ERAS)]){
    const opt=document.createElement('option');
    opt.value=String(era.defaultYear);
    opt.textContent=`${era.label} (${formatHistoricalYear(era.startYear)}–${formatHistoricalYear(era.endYear)})`;
    if(era.id===eraInfo.id)opt.selected=true;
    eraSelect.append(opt);
  }
  const spanishMainIds=new Set(Object.keys(SPANISH_MAIN_1550_REGIONS));
  const extra1550Ports=HISTORICAL_1550_PORTS
    .filter(p=>!spanishMainIds.has(p.id))
    .map(p=>[p.id,`${p.name} · ${p.foundedYear < 0 ? formatHistoricalYear(p.foundedYear) : `Founded ${p.foundedYear}`} (${p.crown})`]);
  const post1550Entries=POST_1550_FEATURED_PORTS
    .map(id=>HISTORICAL_COLONIAL_PORTS.find(p=>p.id===id))
    .filter(Boolean)
    .map(p=>[p.id,`${p.name} · Founded ${p.foundedYear} (${p.crown})`]);
  const allPresetIds=new Set([
    ...Object.keys(SPANISH_MAIN_1550_REGIONS),
    ...HISTORICAL_1550_PORTS.map(p=>p.id),
    ...POST_1550_FEATURED_PORTS,
  ]);

  const appendGroup=(groupLabel,entries)=>{
    const group=document.createElement('optgroup');
    group.label=groupLabel;
    for(const [id,label] of entries){
      const opt=document.createElement('option');
      opt.value=id;
      opt.textContent=label;
      group.append(opt);
    }
    regionSelect.append(group);
  };

  const openScenariosBtn = panel.querySelector('#landfall-open-scenarios');
  if (openScenariosBtn && typeof onOpenScenarios === 'function') {
    openScenariosBtn.hidden = false;
    openScenariosBtn.onclick = () => { setOpen(false); onOpenScenarios(); };
  }
  appendGroup('🏰 1550 Spanish Main & Iberian Hub Ports',
    Object.values(SPANISH_MAIN_1550_REGIONS).map(r=>[r.id,`${r.name} · ${r.subtitle||r.regionGroup||'1550 Port'}`])
  );
  appendGroup('🛶 Native American & Indigenous Villages (1492–1620)',
    INDIGENOUS_VILLAGE_PRESETS.map(v=>[`indigenous:${v.id}`,v.label])
  );
  appendGroup('⚓ 1550 New World, Atlantic & East Indies Ports',extra1550Ports);
  appendGroup('🏴‍☠️ 1565–1689 Colonial Foundations & Buccaneer Havens',post1550Entries);

  const matchedIndigenousPreset=INDIGENOUS_VILLAGE_PRESETS.find(
    v=>Math.abs((region?.latitude??0)-v.latitude)<0.03&&Math.abs((region?.longitude??0)-v.longitude)<0.03&&simYear===v.year
  );
  if(matchedIndigenousPreset){
    regionSelect.value=`indigenous:${matchedIndigenousPreset.id}`;
  }else if(!isSaba&&!allPresetIds.has(region.id)){
    const opt=document.createElement('option');opt.value='custom';opt.textContent=`Custom (${region.latitude.toFixed(3)}°, ${region.longitude.toFixed(3)}° · ${isWilderness?`${simYearLabel} Wilderness Coast`:`${simYearLabel} ${stageBadge}`})`;regionSelect.append(opt);
    regionSelect.value='custom';
  }else{
    regionSelect.value=isSaba?'saba':region.id;
  }
  const getSelectedYear=()=>{
    const y=Number(yearInput.value);
    if(!Number.isFinite(y))return simYear;
    if(y<1492)return Math.max(-3500,Math.round(y));
    return Math.min(2026,Math.round(y));
  };
  const stripScenarioOverrides=(url)=>{
    for(const k of ['scenarioPreset',...SCENARIO_CLEANUP_KEYS])url.searchParams.delete(k);
    return url;
  };
  const navigateToSelected=(targetYear)=>{
    const val=regionSelect.value;
    if(val.startsWith('scenario:')){
      location.assign(scenarioStageURL(location.href,val.slice(9),stage||'coast',weather).href);
      return;
    }
    if(val.startsWith('indigenous:')){
      const ind=INDIGENOUS_VILLAGE_PRESETS.find(v=>v.id===val.slice(11));
      if(ind){
        const effectiveY=targetYear!==undefined?targetYear:ind.year;
        const url=stripScenarioOverrides(coastalRegionStageURL(location.href,{latitude:ind.latitude,longitude:ind.longitude,shoreBearing:ind.shoreBearing},stage==='dock'?'coast':(stage||'coast'),weather,effectiveY));
        location.assign(url.href);
        return;
      }
    }
    if(val==='saba'){
      const sabaStage=stage==='dock'?'coast':(stage||'coast');
      const url=stripScenarioOverrides(landfallStageURL(location.href,sabaStage,weather));
      for(const k of ['region','lat','lon','latitude','longitude','drLat','drLon'])url.searchParams.delete(k);
      location.assign(url.href);
    }else if(allPresetIds.has(val)){
      const portMeta=HISTORICAL_COLONIAL_PORTS.find(p=>p.id===val);
      const effectiveY=targetYear!==undefined?targetYear:(portMeta&&portMeta.foundedYear>getSelectedYear()?Math.min(1685,portMeta.foundedYear+15):getSelectedYear());
      const url=stripScenarioOverrides(coastalRegionStageURL(location.href,val,stage||'coast',weather,effectiveY));
      location.assign(url.href);
    }else{
      const lat=Number(latInput.value),lon=Number(lonInput.value);
      if(!Number.isFinite(lat)||!Number.isFinite(lon))return;
      const url=stripScenarioOverrides(coastalRegionStageURL(location.href,{latitude:lat,longitude:lon},stage||'coast',weather,targetYear??getSelectedYear()));
      location.assign(url.href);
    }
  };
  regionSelect.onchange=()=>navigateToSelected(undefined);
  eraSelect.onchange=()=>{
    const y=Number(eraSelect.value);
    if(Number.isFinite(y)){
      yearInput.value=String(y);
      navigateToSelected(y);
    }
  };
  yearInput.onchange=()=>navigateToSelected(getSelectedYear());
  panel.querySelector('#landfall-goto').onclick=()=>{
    const lat=Number(latInput.value),lon=Number(lonInput.value);
    if(!Number.isFinite(lat)||!Number.isFinite(lon))return;
    if(typeof onWarpCoords==='function'){
      onWarpCoords(lat,lon,{stage:stage||'coast',weather,year:getSelectedYear()});
      return;
    }
    location.assign(coastalRegionStageURL(location.href,{latitude:lat,longitude:lon},stage||'coast',weather,getSelectedYear()).href);
  };
  let landfallWarpBox=null;
  if(typeof mountWarp==='function'){
    const warpGroup=panel.querySelector('#landfall-warp-group');
    const warpSlot=panel.querySelector('#landfall-warp-slot');
    if(warpGroup&&warpSlot){
      warpGroup.hidden=false;
      landfallWarpBox=mountWarp(warpSlot,{
        idPrefix:'landfall-warp',
        getYear:()=>getSelectedYear(),
        getWeather:()=>weather,
        getStage:()=>stage==='dock'?'coast':(stage||'coast'),
        onCoordinatePreview:(lat,lon)=>{
          latInput.value=Number(lat).toFixed(3);
          lonInput.value=Number(lon).toFixed(3);
        },
      });
    }
  }
  const syncLandfallWarpLock=()=>{
    if(typeof isWarpAllowed!=='function')return;
    const allowed=Boolean(isWarpAllowed());
    latInput.disabled=!allowed;
    lonInput.disabled=!allowed;
    const gotoBtn=panel.querySelector('#landfall-goto');
    if(gotoBtn)gotoBtn.disabled=!allowed;
    landfallWarpBox?.refreshLockState?.();
  };
  syncLandfallWarpLock();
  const setOpen=open=>{panel.hidden=!open;button.setAttribute('aria-expanded',String(open));document.body.classList.toggle('landfall-open',open);
    if(open){onOpen();syncLandfallWarpLock();if(document.pointerLockElement)document.exitPointerLock();panel.querySelector('.panel-header button')?.focus({preventScroll:true});}};
  button.onclick=()=>setOpen(panel.hidden);panel.querySelector('.panel-header button').onclick=()=>setOpen(false);
  addEventListener('keydown',e=>{if(e.key==='Escape'&&!panel.hidden){setOpen(false);button.focus();}});
  const stageButtons=[
    ['horizon','Horizon'],
    ['approach','Approach'],
    ['coast',isSaba?'Wells Bay approach':isWilderness?'Wilderness coast approach':'Harbor / coast approach'],
    ...(!isSaba&&!isWilderness?[['dock',region.id==='lisbon'?'Lisbon departure dock':'Harbor dock']]:[]),
  ];
  for(const [id,label] of stageButtons){
    const b=document.createElement('button');b.textContent=label;b.setAttribute('aria-pressed',String(active&&stage===id));
    b.onclick=()=>{
      if(isSaba){
        const url=landfallStageURL(location.href,id,weather);
        for(const k of ['region','lat','lon','latitude','longitude','drLat','drLon'])url.searchParams.delete(k);
        location.assign(url.href);
      }else if(allPresetIds.has(region.id)){
        location.assign(coastalRegionStageURL(location.href,region.id,id,weather,getSelectedYear()).href);
      }else{
        location.assign(coastalRegionStageURL(location.href,{latitude:region.latitude,longitude:region.longitude},id,weather,getSelectedYear()).href);
      }
    };
    panel.querySelector('.landfall-stages').append(b);
  }
  const weatherButtons=new Map();
  for(const [id,label] of [['clear','Clear'],['sunset','Sunset'],['backlit','Backlit'],['mist','Sea mist']]){
    const b=document.createElement('button');b.textContent=label;b.disabled=!active;b.setAttribute('aria-pressed',String(weather===id));
    b.onclick=()=>{weather=id;onWeather(LANDFALL_WEATHER[id]);for(const [key,control] of weatherButtons)control.setAttribute('aria-pressed',String(key===id));
      const url=new URL(location.href);url.searchParams.set('weather',id);
      for(const key of Object.keys(LANDFALL_WEATHER[id]))url.searchParams.delete(key);
      history.replaceState(null,'',url);};
    weatherButtons.set(id,b);panel.querySelector('.landfall-weather').append(b);
  }
  panel.querySelector('#landfall-ocean').onclick=()=>{const url=new URL(location.href);for(const k of ['landfall','weather','cam','region','lat','lon'])url.searchParams.delete(k);url.searchParams.set('ocean','1');location.assign(url.href);};
  let chartLoaded=false;
  panel.querySelector('details').addEventListener('toggle',async e=>{
    if(!e.target.open||chartLoaded)return;chartLoaded=true;
    const target=panel.querySelector('#landfall-chart');
    try{
      const response=await fetch('assets/world/land.json');if(!response.ok)throw new Error('Map unavailable');
      const rings=await response.json();const ns='http://www.w3.org/2000/svg';
      const svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 720 360');svg.setAttribute('role','img');svg.setAttribute('aria-label',`World map locating ${region?.name||'the selected coast'}`);
      svg.style.cursor='crosshair';
      const path=document.createElementNS(ns,'path');path.setAttribute('d',rings.map(r=>r.map(([x,y],i)=>`${i?'L':'M'}${((x+180)*2).toFixed(2)},${((90-y)*2).toFixed(2)}`).join(' ')+'Z').join(' '));
      path.setAttribute('fill','#627e77');svg.append(path);
      const dot=document.createElementNS(ns,'circle');dot.setAttribute('cx',(region.longitude+180)*2);dot.setAttribute('cy',(90-region.latitude)*2);dot.setAttribute('r','6');dot.setAttribute('fill','#f5bf77');dot.setAttribute('stroke','#fff');svg.append(dot);
      svg.addEventListener('click',ev=>{
        const rect=svg.getBoundingClientRect();if(!rect.width||!rect.height)return;
        const x=(ev.clientX-rect.left)/rect.width*720,y=(ev.clientY-rect.top)/rect.height*360;
        let lat=Math.max(-85,Math.min(85,90-y/2)),lon=Math.max(-180,Math.min(180,x/2-180));
        const snapped=snapCoordinateToCoastlineRings(lat,lon,rings,3.5);
        if(snapped){lat=snapped.latitude;lon=snapped.longitude;}
        latInput.value=lat.toFixed(3);lonInput.value=lon.toFixed(3);
        dot.setAttribute('cx',String((lon+180)*2));dot.setAttribute('cy',String((90-lat)*2));
      });
      target.append(svg);
    }catch{target.textContent='World map could not load. Close and reopen to retry.';chartLoaded=false;}
  });
  dock.append(button);document.body.append(panel);

  const sovContainer=panel.querySelector('#landfall-indigenous-sovereignty');
  let lastSovMessage='';
  const renderIndigenousSovereigntyCard=()=>{
    if(!sovContainer||!indigenousCulture){
      if(sovContainer)sovContainer.hidden=true;
      return;
    }
    sovContainer.hidden=false;
    const sovState=getActiveIndigenousSovereigntyState();
    const rec=resolveRegionSovereigntyRecord(indigenousCulture.id,region);
    const liveProfile=computeIndigenousSettlementProfile({
      ...region,
      year:getSelectedYear(),
      hasColonialPort:rec.resistsColonization?false:region.hasColonialPort,
    },getSelectedYear());
    const strengthPct=Math.round((rec.strengthScore??0)*100);
    const retPct=Math.round((liveProfile.retention??0)*100);
    const isRogue=sovState.allegiance==='rogue-liberator';
    sovContainer.style.cssText='margin:8px 0;padding:10px;border-radius:8px;border:1px solid rgba(224,176,96,0.38);background:rgba(20,30,28,0.82);display:grid;gap:6px;font-size:12px';
    sovContainer.innerHTML=`
      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
        <strong style="color:#f5bf77">${rec.polityName}</strong>
        <span style="padding:2px 6px;border-radius:4px;background:${rec.isSovereignPolity?'rgba(56,158,108,0.35)':rec.resistsColonization?'rgba(212,148,58,0.32)':'rgba(255,255,255,0.1)'};font-size:11px">${rec.polityTierLabel}</span>
      </div>
      <div style="opacity:0.9">
        Allegiance: <strong>${isRogue?'🛡️ Rogue Indigenous Liberator':'👑 European Crown'}</strong> · Strength: <strong>${strengthPct}%</strong> · Pop. Persistence: <strong>${retPct}%</strong> (~${liveProfile.estimatedRegionalPop.toLocaleString()} in region)
      </div>
      <div style="opacity:0.82;font-size:11px">
        Trades: ${rec.tradeCount} · Cannon Supplied: ${rec.suppliedCannon} · Quarantine: ${rec.medicalQuarantine?'Active':'None'} · Repelled Colonizers: ${rec.repelledExpeditions}
      </div>
      ${lastSovMessage?`<div style="color:#9fe6b8;font-size:11px">${lastSovMessage}</div>`:''}
      <div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:2px">
        <button type="button" data-sov-action="go-rogue">🛡️ Go Rogue &amp; Ally</button>
        <button type="button" data-sov-action="trade">🤝 Trade Fairly</button>
        <button type="button" data-sov-action="share-medicine">🌿 Quarantine &amp; Medicine</button>
        <button type="button" data-sov-action="arm-settlement">💣 Arm &amp; Fortify</button>
        <button type="button" data-sov-action="proclaim-sovereignty">👑 Proclaim Sovereign Polity</button>
      </div>
    `;
    for(const btn of sovContainer.querySelectorAll('[data-sov-action]')){
      btn.onclick=()=>{
        const action=btn.getAttribute('data-sov-action');
        const res=applyIndigenousSupportAction(indigenousCulture.id,action,{
          state:sovState,
          voyage:typeof getVoyage==='function'?getVoyage():null,
          boat:typeof getBoat==='function'?getBoat():null,
          year:getSelectedYear(),
        });
        saveIndigenousSovereigntyToStorage(sovState);
        lastSovMessage=res.summary;
        renderIndigenousSovereigntyCard();
        onIndigenousAction?.(res);
      };
    }
  };
  renderIndigenousSovereigntyCard();

  const discoveryBanner=document.createElement('aside');
  discoveryBanner.id='landfall-discovery-banner';
  discoveryBanner.hidden=true;
  discoveryBanner.setAttribute('role','status');
  discoveryBanner.setAttribute('aria-live','polite');
  document.body.append(discoveryBanner);
  const discoveryCard=panel.querySelector('#landfall-discovery-card');
  let bannerDismissedForState='';
  let appliedHideTimer=null;

  const triggerSwap=()=>{
    if(!discovery)return;
    const ship=typeof getPosition==='function'?getPosition():null;
    if(discovery.swapToUpgraded(ship)){
      onUpgradeApplied?.();
    }
  };
  const triggerRevert=()=>{
    if(!discovery?.revertToBase)return;
    const ship=typeof getPosition==='function'?getPosition():null;
    if(discovery.revertToBase(ship)){
      onUpgradeApplied?.();
    }
  };

  if(discovery&&discovery.enabled){
    discovery.subscribe(()=>{
      if(appliedHideTimer){clearTimeout(appliedHideTimer);appliedHideTimer=null;}
      discoveryBanner.hidden=true;
      if(discoveryCard)discoveryCard.hidden=true;
    });
  }

  let last=0;return {open:()=>setOpen(true),close:()=>setOpen(false),update(now){if(!active||panel.hidden||now-last<1000)return;last=now;
    const p=getPosition(),geo=islandCoordinates(p.x,p.z,region);
    const ns=geo.latitude>=0?'N':'S',ew=geo.longitude>=0?'E':'W';
    const groundNote=p.aground||p.coastBlocked?' · Run aground':p.shoalScraping?' · Scraping shoal':'';
    panel.querySelector('#landfall-position').textContent=`${Math.abs(geo.latitude).toFixed(3)}° ${ns} · ${Math.abs(geo.longitude).toFixed(3)}° ${ew}${groundNote}`;
  }};
}
