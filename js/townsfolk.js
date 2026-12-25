// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The people of whichever town is nearest, drawn entirely from what the GPU works out each frame, through the one
// people continuum (AGENTS.md rule 3): the walk pass keeps who is in sight or shadows it and places each, compacted by
// body; the continuum's pose pass gives each their joints from the baked clips, and its cut and draws do the rest.
// JavaScript uploads their routes once when a town comes into reach, and touches no one after that. Under fire it
// sends a short list of where shot went, only while there is any, and never learns who that struck. What has
// befallen people lives on the GPU, for the last few towns visited, and the fallen lie a day by the game's calendar.
// It is not saved: after a reload the ruins are still there, and the people are all back on their feet.
import { requestOnce } from './gpu-program-cache.js';
import { colonialGroomMask, egyptianGroomCompMask, reconcileColonialGroomAndComp, indigenousArchetypeForCulture, CREW_ACTOR_FLOATS } from './crew.js';
import { packCrewFaceW, townComponentMaskForLook } from './crew-components.js';
import { DRESS_MASK_SCALE, indigenousDress, portFolkCulture } from './indigenous-dress.js';
import { bakeTownClips } from './town-clips.js';
import { buildStreetMountSeeds, getLivestockHerdsForDevice, STREET_MOUNT_FLAG } from './herds.js';
import { TOWN_SHOTS_WORDS, createTownShots } from './town-shots.js';
import {
  HELD_PROP_CATALOG, TOWN_FATE_WORDS, TOWN_INTENT_WORDS, TOWN_SHOT_LIMIT, TOWN_SHOT_WORDS, TOWNSFOLK_COUNT_WORDS,
  TOWNSFOLK_COUNTS_BUFFER_WORDS, TOWNSFOLK_DISPATCH_WORDS, TOWNSFOLK_LOOKS, TOWNSFOLK_MAX_ACTIVE_MOBILE_PER_BODY,
  TOWNSFOLK_MAX_ACTIVE_PER_BODY, TOWNSFOLK_MODELS, TOWNSFOLK_MOISTURE_SLOTS, TOWNSFOLK_RESET, TOWNSFOLK_WALK,
} from './wgsl/townsfolk.js';
import { propContinuumProp } from './prop-continuum.js';
import { WALKER_VENDOR_FLAG, WALKER_WORDS, unpackRouteHalfWidthSlope } from './town-streets.js';
import { continuumGroundView } from './continuum-ground.js';
import { worldBodiesForDevice } from './world-bodies.js';
import { CREW_CONTINUUM_PLACED_WORDS, crewContinuumPropStandWGSL } from './wgsl/crew-continuum.js';
import {
  createCrewContinuumBatch, createCrewContinuumPoser, createCrewContinuumWorldHull, crewContinuumBodyFor, crewContinuumRestPlaces,
  loadCrewContinuumBodies, requestCrewContinuumPipelines, requestCrewContinuumPose,
} from './crew-continuum-draw.js';
import { CREW_JOINT_COUNT } from './crew-skeleton.js';
import {
  HUMAN_GENOME_WORDS, expressHumanPhenotype, foundingPoolForPerson, packHumanGenome,
  resolvePedigreeGenomes, sampleFounderHumanGenome,
} from './human-genome.js';

const MODELS = TOWNSFOLK_MODELS;
const TOWN_JOINT_BYTES = CREW_JOINT_COUNT * 64, TOWN_ACTOR_BYTES = CREW_ACTOR_FLOATS * 4, TOWN_PLACED_BYTES = CREW_CONTINUUM_PLACED_WORDS * 4;
// The second body's people begin at a slot whose joints and actor records a bind group may start at (256 bytes).
const TOWN_SLOT_ALIGNMENT = 16;
const PORT_REACH_M = 5200;
const PORT_OFFSHORE_CULL_M = 5000;
const PORT_CHECK_FRAMES = 45;
const MOBILE_SHARE = 0.4;
const CROWD_UNIFORM_WORDS = 64;
const CROWD_WORK_CLIPS_WORD = 40;
// Where in that block the pass reads the date, in hours, and how far it must move on before it is sent again.
const CROWD_HOURS_WORD = 26;
const CROWD_WORLD_OFFSET_WORD = 32;
const CROWD_ENGAGE_WORD = 36;
const TOWN_CALENDAR_STEP_HOURS = 0.25;
// How many towns' people are remembered as they were left.
const TOWN_FATES_KEPT = 8;
// One look in this many is someone of rank, or someone dressed for an occasion.
const ELITE_LOOK_EVERY = 16;

const townLinear = (byte) => { const v = byte / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const linearRGB = (rgb) => rgb.map(townLinear);
// Undyed and cheaply dyed cloth: linen, wool, ochre, madder, indigo, and whatever had faded.
const TOWN_SHIRTS = Object.freeze([[.62,.57,.46],[.55,.50,.40],[.46,.40,.30],[.40,.31,.20],[.50,.36,.17],[.42,.14,.09],[.16,.22,.31],[.30,.30,.28],[.58,.52,.36],[.24,.17,.12]]);
const TOWN_LOWER = Object.freeze([[.11,.09,.075],[.09,.10,.12],[.16,.12,.08],[.20,.16,.11],[.07,.07,.08],[.24,.11,.07],[.13,.15,.19]]);
// Destitute / villein coarse undyed homespun wool & burlap (slots 16..23).
const TOWN_POOR_SHIRTS = Object.freeze([[.42,.38,.31],[.36,.31,.25],[.31,.27,.22],[.46,.41,.33]]);
const TOWN_POOR_LOWER = Object.freeze([[.10,.085,.070],[.085,.075,.062],[.12,.10,.080],[.075,.068,.058]]);
// Clerical & academic vestments (slots 24..29): Benedictine, Franciscan, Cistercian, Parish Priest, Bishop/Prelate, Scholar.
const TOWN_CLERGY_PALETTE = Object.freeze([
  { shirt: [.044, .043, .046], lower: [.035, .034, .038], elite: false, tonsure: true },  // 24: Benedictine monk / nun
  { shirt: [.135, .092, .056], lower: [.092, .064, .040], elite: false, tonsure: true },  // 25: Franciscan friar / Poor Clare
  { shirt: [.54, .49, .40],    lower: [.40, .36, .29],    elite: false, tonsure: true },  // 26: Cistercian / Carthusian
  { shirt: [.048, .048, .052], lower: [.038, .038, .042], elite: false, tonsure: false }, // 27: Parish priest / chaplain
  { shirt: [.24, .056, .145],  lower: [.15, .040, .092],  elite: true,  tonsure: false }, // 28: Bishop / abbot / prelate
  { shirt: [.076, .090, .135], lower: [.052, .060, .086], elite: false, tonsure: false }, // 29: Scholar / physician
]);
// Noble / Magistrate house-hue broadcloth & velvet livery (slots 30..35, indexed by houseHue / 60°).
const TOWN_NOBLE_PALETTE = Object.freeze([
  { shirt: [.32, .062, .052], lower: [.11, .042, .040] }, // 30: Madder crimson (0° / military order)
  { shirt: [.34, .23, .068],  lower: [.14, .10, .052] },  // 31: Venetian ochre-gold (60°)
  { shirt: [.085, .19, .095], lower: [.055, .095, .058] },// 32: Lincoln emerald wool (120°)
  { shirt: [.072, .16, .185], lower: [.048, .085, .10] }, // 33: Verdigris teal silk (180°)
  { shirt: [.075, .115, .24], lower: [.048, .065, .13] }, // 34: Woad sapphire velvet (240°)
  { shirt: [.22, .072, .165], lower: [.10, .045, .088] }, // 35: Murrey plum damask (300°)
]);
// Royalty & Sovereign court brocade (slots 36..39).
const TOWN_ROYAL_PALETTE = Object.freeze([
  { shirt: [.38, .055, .058], lower: [.18, .040, .045] }, // 36: Royal crimson & gold
  { shirt: [.068, .105, .28], lower: [.045, .060, .14] }, // 37: Royal azure velvet
  { shirt: [.24, .052, .19],  lower: [.11, .035, .095] }, // 38: Imperial Tyrian purple
  { shirt: [.38, .27, .072],  lower: [.16, .11, .048] },  // 39: Sovereign gold damask
]);
// C&C genetic hair bands (p.hair: 0=dark, 1=brown, 2=fair, 3=red) for European residents.
const TOWN_HAIR_BY_CODE = Object.freeze([
  [24, 20, 18],   // 0: dark / raven
  [66, 44, 28],   // 1: chestnut brown
  [168, 134, 82], // 2: fair / honey blonde
  [148, 66, 26],  // 3: auburn / red
]);
const TOWN_PEOPLE_EUROPEAN = Object.freeze([
  { skin: [226, 178, 148], hair: [62, 41, 28], face: [.98, 1.02, .003, 1] },
  { skin: [214, 164, 124], hair: [24, 20, 18], face: [1.03, .98, -.004, .96] },
  { skin: [198, 146, 104], hair: [28, 22, 18], face: [1.04, 1, .002, .98] },
  { skin: [182, 128, 92], hair: [22, 18, 16], face: [1.04, 1.02, .004, .95] },
  { skin: [235, 190, 162], hair: [150, 70, 28], face: [.99, .96, .002, 1.02] },
  { skin: [206, 154, 116], hair: [46, 32, 24], face: [1.01, 1, .004, .98] },
]);
// West & Central African residents (enslaved and freed): Cristóvão Rodrigues de Oliveira's 1551 Sumário
// recorded ~9,950 people of African descent among Lisbon's ~100,000 residents (~10%).
const TOWN_PEOPLE_AFRICAN = Object.freeze([
  { skin: [52, 31, 22], hair: [14, 12, 11], face: [1.05, 1.04, -.003, 1.00] },
  { skin: [66, 40, 28], hair: [15, 12, 11], face: [1.05, 1.03, -.002, .99] },
  { skin: [82, 50, 34], hair: [16, 13, 12], face: [1.04, 1.02, -.002, .97] },
  { skin: [98, 60, 42], hair: [18, 15, 14], face: [1.04, 1.02, -.002, .96] },
]);

const TOWN_PEOPLE_INDIGENOUS_COLONIAL = Object.freeze([
  { skin: [168, 104, 68], hair: [16, 13, 12], face: [1.04, 1.02, .004, .94] },
  { skin: [156, 94, 60], hair: [15, 12, 11], face: [1.05, 1.01, .003, .92] },
  { skin: [178, 114, 76], hair: [18, 14, 12], face: [1.03, 1.00, .005, .95] },
  { skin: [148, 88, 56], hair: [16, 13, 12], face: [1.04, 1.01, .003, .93] },
]);
// Authentic 1550s regional appearance pools (Mediterranean/Ottoman/Maghreb/Arabian, South Asian, East Asian).
const TOWN_PEOPLE_MED_ORIENTAL = Object.freeze([
  { skin: [194, 144, 106], hair: [20, 16, 14], face: [1.02, 1.00, .003, .98] },
  { skin: [176, 126, 90],  hair: [18, 14, 13], face: [1.03, 1.01, .004, .96] },
  { skin: [160, 110, 76],  hair: [16, 13, 12], face: [1.04, 1.00, .002, .95] },
  { skin: [186, 136, 98],  hair: [22, 18, 15], face: [1.01, 1.02, .003, .99] },
]);
const TOWN_PEOPLE_EGYPTIAN = Object.freeze([
  { skin: [176, 118, 82], hair: [14, 12, 11], face: [1.02, 1.00, .003, .98] },
  { skin: [162, 106, 72], hair: [12, 11, 10], face: [1.03, 1.01, .004, .97] },
  { skin: [186, 128, 90], hair: [15, 13, 12], face: [1.01, 1.00, .002, .99] },
  { skin: [144, 92, 62],  hair: [12, 11, 10], face: [1.04, 1.01, .003, .96] },
  { skin: [112, 70, 48],  hair: [12, 11, 10], face: [1.05, 1.02, .002, .96] },
  { skin: [168, 112, 78], hair: [14, 12, 11], face: [1.02, 1.01, .003, .98] },
]);
const TOWN_PEOPLE_SOUTH_ASIAN = Object.freeze([
  { skin: [132, 82, 54], hair: [14, 12, 11], face: [1.03, 1.02, .003, .96] },
  { skin: [116, 70, 46], hair: [14, 11, 10], face: [1.04, 1.02, .002, .95] },
  { skin: [146, 94, 62], hair: [16, 13, 12], face: [1.02, 1.01, .004, .97] },
  { skin: [104, 62, 40], hair: [14, 12, 11], face: [1.04, 1.03, .002, .94] },
]);
const TOWN_PEOPLE_EAST_ASIAN = Object.freeze([
  { skin: [212, 172, 134], hair: [15, 13, 12], face: [1.05, .98, .005, .94] },
  { skin: [200, 158, 120], hair: [14, 12, 11], face: [1.06, .97, .004, .93] },
  { skin: [188, 146, 108], hair: [16, 14, 13], face: [1.04, .99, .005, .95] },
  { skin: [220, 180, 144], hair: [15, 13, 12], face: [1.05, .98, .004, .95] },
]);

// Authentic 1550s regional dyed cloth & vestment palettes (linear RGB, used for non-European global maritime cities).
const TOWN_REGIONAL_ATTIRE = Object.freeze({
  ottoman: Object.freeze({
    weave: 1,
    shirts: [[.54,.08,.07],[.08,.26,.16],[.12,.22,.38],[.64,.58,.46],[.52,.36,.10],[.28,.08,.18],[.60,.54,.42],[.14,.30,.32]],
    lowers: [[.09,.12,.19],[.16,.07,.09],[.10,.14,.11],[.14,.11,.08],[.22,.16,.09],[.07,.07,.10]],
    clergy: [{ shirt: [.64,.60,.52], lower: [.14,.24,.16] }, { shirt: [.08,.24,.14], lower: [.07,.12,.09] }, { shirt: [.10,.14,.28], lower: [.08,.10,.18] }],
    noble:  [{ shirt: [.46,.05,.06], lower: [.16,.05,.06] }, { shirt: [.08,.28,.16], lower: [.06,.14,.09] }, { shirt: [.48,.34,.08], lower: [.18,.12,.05] }],
  }),
  maghreb: Object.freeze({
    weave: 1,
    shirts: [[.68,.63,.52],[.12,.24,.42],[.56,.40,.14],[.48,.12,.10],[.58,.52,.40],[.18,.28,.22],[.46,.32,.18],[.62,.58,.50]],
    lowers: [[.14,.18,.28],[.22,.16,.11],[.12,.10,.08],[.30,.24,.17],[.16,.11,.08],[.08,.11,.18]],
    clergy: [{ shirt: [.70,.66,.58], lower: [.56,.52,.44] }, { shirt: [.12,.22,.38], lower: [.10,.14,.22] }, { shirt: [.16,.28,.18], lower: [.12,.18,.12] }],
    noble:  [{ shirt: [.12,.26,.46], lower: [.58,.52,.42] }, { shirt: [.50,.10,.10], lower: [.22,.14,.08] }, { shirt: [.54,.38,.10], lower: [.14,.16,.24] }],
  }),
  hormuz: Object.freeze({
    weave: 1,
    shirts: [[.66,.60,.48],[.54,.36,.11],[.14,.28,.36],[.46,.10,.09],[.60,.54,.40],[.10,.26,.18],[.44,.22,.10],[.64,.58,.46]],
    lowers: [[.14,.16,.24],[.20,.14,.09],[.10,.14,.14],[.28,.22,.15],[.14,.08,.07],[.08,.10,.14]],
    clergy: [{ shirt: [.68,.64,.56], lower: [.52,.48,.40] }, { shirt: [.09,.24,.15], lower: [.08,.14,.10] }, { shirt: [.14,.16,.24], lower: [.10,.11,.16] }],
    noble:  [{ shirt: [.52,.36,.08], lower: [.16,.06,.07] }, { shirt: [.10,.28,.34], lower: [.48,.42,.32] }, { shirt: [.44,.07,.10], lower: [.18,.12,.06] }],
  }),
  swahili: Object.freeze({
    weave: 2,
    shirts: [[.72,.68,.60],[.66,.62,.54],[.54,.14,.10],[.12,.24,.40],[.56,.38,.12],[.70,.66,.58],[.42,.18,.10],[.16,.30,.24]],
    lowers: [[.14,.22,.34],[.44,.12,.09],[.46,.32,.12],[.18,.14,.10],[.12,.24,.18],[.28,.14,.09]],
    clergy: [{ shirt: [.74,.70,.64], lower: [.62,.58,.50] }, { shirt: [.68,.64,.56], lower: [.14,.22,.32] }, { shirt: [.66,.62,.52], lower: [.22,.16,.10] }],
    noble:  [{ shirt: [.74,.70,.62], lower: [.46,.10,.08] }, { shirt: [.14,.26,.42], lower: [.52,.36,.10] }, { shirt: [.52,.12,.10], lower: [.64,.58,.48] }],
  }),
  'west-african': Object.freeze({
    weave: 2,
    shirts: [[.12,.22,.38],[.66,.60,.48],[.54,.36,.12],[.46,.14,.09],[.60,.52,.38],[.16,.28,.34],[.48,.26,.11],[.70,.64,.54]],
    lowers: [[.10,.16,.28],[.36,.24,.10],[.40,.12,.08],[.18,.13,.09],[.14,.22,.18],[.24,.18,.12]],
    clergy: [{ shirt: [.70,.66,.58], lower: [.14,.22,.34] }, { shirt: [.12,.24,.40], lower: [.60,.54,.44] }, { shirt: [.58,.50,.36], lower: [.20,.14,.09] }],
    noble:  [{ shirt: [.10,.22,.44], lower: [.52,.36,.10] }, { shirt: [.54,.36,.10], lower: [.14,.20,.32] }, { shirt: [.48,.10,.09], lower: [.56,.44,.22] }],
  }),
  indian: Object.freeze({
    weave: 3,
    shirts: [[.68,.44,.08],[.58,.12,.09],[.70,.66,.58],[.10,.30,.34],[.56,.26,.09],[.14,.22,.40],[.66,.56,.36],[.46,.10,.22]],
    lowers: [[.64,.60,.50],[.50,.10,.08],[.52,.34,.09],[.12,.22,.32],[.42,.18,.10],[.14,.26,.22]],
    clergy: [{ shirt: [.66,.34,.06], lower: [.58,.28,.05] }, { shirt: [.72,.68,.60], lower: [.64,.60,.52] }, { shirt: [.54,.12,.08], lower: [.62,.56,.46] }],
    noble:  [{ shirt: [.62,.40,.07], lower: [.48,.08,.09] }, { shirt: [.54,.08,.12], lower: [.58,.42,.10] }, { shirt: [.08,.30,.36], lower: [.56,.40,.10] }],
  }),
  malay: Object.freeze({
    weave: 3,
    shirts: [[.12,.24,.38],[.50,.12,.10],[.54,.34,.10],[.10,.28,.20],[.64,.58,.46],[.38,.16,.10],[.16,.30,.34],[.46,.12,.20]],
    lowers: [[.40,.14,.10],[.14,.24,.32],[.44,.28,.10],[.16,.24,.16],[.32,.14,.12],[.12,.16,.24]],
    clergy: [{ shirt: [.68,.64,.56], lower: [.14,.24,.18] }, { shirt: [.12,.26,.22], lower: [.46,.32,.12] }, { shirt: [.64,.58,.48], lower: [.14,.18,.28] }],
    noble:  [{ shirt: [.56,.38,.08], lower: [.46,.08,.09] }, { shirt: [.09,.28,.22], lower: [.52,.36,.10] }, { shirt: [.48,.09,.12], lower: [.12,.22,.36] }],
  }),
  'east-asian': Object.freeze({
    weave: 4,
    shirts: [[.12,.20,.34],[.22,.32,.28],[.16,.17,.20],[.46,.20,.11],[.58,.54,.44],[.14,.24,.38],[.32,.26,.20],[.42,.12,.10]],
    lowers: [[.08,.11,.18],[.12,.12,.14],[.18,.14,.11],[.10,.16,.16],[.24,.16,.10],[.09,.12,.20]],
    clergy: [{ shirt: [.18,.17,.16], lower: [.11,.11,.12] }, { shirt: [.44,.32,.14], lower: [.20,.16,.10] }, { shirt: [.58,.54,.46], lower: [.14,.16,.20] }],
    noble:  [{ shirt: [.48,.10,.09], lower: [.10,.14,.24] }, { shirt: [.50,.38,.10], lower: [.12,.16,.26] }, { shirt: [.12,.24,.38], lower: [.36,.28,.12] }],
  }),
  venetian: Object.freeze({
    weave: 5,
    shirts: [[.44,.07,.07],[.46,.32,.10],[.10,.18,.34],[.09,.24,.22],[.06,.06,.07],[.56,.48,.36],[.30,.08,.18],[.14,.24,.16]],
    lowers: [[.07,.07,.09],[.16,.06,.06],[.09,.12,.20],[.18,.13,.08],[.08,.12,.12],[.14,.08,.10]],
    clergy: [{ shirt: [.05,.05,.06], lower: [.04,.04,.05] }, { shirt: [.36,.06,.07], lower: [.18,.04,.05] }, { shirt: [.08,.10,.16], lower: [.05,.06,.10] }],
    noble:  [{ shirt: [.46,.05,.06], lower: [.09,.04,.05] }, { shirt: [.09,.16,.36], lower: [.06,.08,.16] }, { shirt: [.44,.30,.08], lower: [.14,.09,.05] }],
  }),
  'ancient-egypt': Object.freeze({
    weave: 0,
    // Old Kingdom Egyptian sun-bleached white & natural flax linen kalasiris & shendyt kilts (real sculpted usekh collar carries turquoise/lapis/gold).
    shirts: [[.85,.82,.75],[.81,.77,.68],[.77,.72,.61],[.88,.85,.79],[.74,.68,.57],[.83,.79,.71],[.79,.74,.65],[.71,.64,.52]],
    lowers: [[.85,.82,.75],[.81,.77,.68],[.77,.72,.61],[.88,.85,.79],[.75,.69,.58],[.83,.79,.71]],
    clergy: [{ shirt: [.90,.88,.82], lower: [.88,.86,.80] }, { shirt: [.86,.83,.76], lower: [.84,.81,.74] }, { shirt: [.88,.85,.78], lower: [.86,.83,.76] }],
    noble:  [{ shirt: [.90,.87,.80], lower: [.88,.85,.78] }, { shirt: [.86,.83,.75], lower: [.84,.80,.72] }, { shirt: [.88,.85,.77], lower: [.86,.82,.74] }],
  }),
});

export function regionalCultureForPort(port) {
  if (!port) return 'european';
  const crown = String(port?.crown ?? '').toLowerCase();
  const idKey = String(port?.regionId ?? port?.id ?? '').toLowerCase();
  if (crown === 'egypt' || idKey === 'giza-nile') return 'ancient-egypt';
  const yr = Number(port?.year ?? port?.era);
  const latPre = Number(port?.latitude ?? port?.lat), lonPre = Number(port?.longitude ?? port?.lon);
  if (Number.isFinite(yr) && yr < 0 && Number.isFinite(latPre) && Number.isFinite(lonPre) && latPre >= 22 && latPre <= 32 && lonPre >= 25 && lonPre <= 35) {
    return 'ancient-egypt';
  }
  if (crown === 'venice') return 'venetian';
  if (crown === 'barbary') return 'maghreb';
  if (crown === 'swahili') return 'swahili';
  const lat = Number(port?.latitude ?? port?.lat), lon = Number(port?.longitude ?? port?.lon);
  // Primary geographic coordinate classification (works uniformly for every historical and procedural coast worldwide)
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    if (lon >= 105 && lat >= 16) return 'east-asian';
    if (lon >= 92 && lon < 130 && lat >= -12 && lat < 16) return 'malay';
    if (lon >= 66 && lon < 92 && lat >= 4 && lat <= 28) return 'indian';
    if (lon >= 42 && lon < 66 && lat >= 10 && lat <= 32) return 'hormuz';
    if (lon >= 25 && lon < 42 && lat >= 34 && lat <= 44) return 'ottoman';
    if (lon >= -10 && lon < 36 && lat >= 24 && lat <= 37.5 && !(lat > 35.8 && lon < -2)) return 'maghreb';
    if (lon >= 34 && lon < 52 && lat >= -20 && lat <= 12) return 'swahili';
    if (lon >= -26 && lon < 18 && lat >= -16 && lat <= 18) return 'west-african';
    if (lon >= 11 && lon <= 19 && lat >= 42 && lat <= 46) return 'venetian';
    if (crown === 'ottoman') return 'ottoman';
    return 'european';
  }
  // Fallback for coordinate-less test or name-only descriptors
  const key = String(port?.regionId ?? port?.id ?? port?.name ?? '').toLowerCase();
  if (crown === 'ottoman' || /istanbul|constantinople|galata|izmir|smyrna|lepanto|rhodes|cyprus|beirut/.test(key)) return 'ottoman';
  if (/algiers|tunis|alexandria|tangier|ceuta|oran|fez|salé|sale|tripoli|cairo|maghreb|barbary/.test(key)) return 'maghreb';
  if (/hormuz|muscat|aden|jeddah|basra|bandar/.test(key)) return 'hormuz';
  if (/kilwa|mombasa|sofala|malindi|zanzibar|mozambique|mogadishu/.test(key)) return 'swahili';
  if (/elmina|goree|dakar|luanda|benin|guinea|accra|sao-tome|ribeira-grande|cabo-verde|cape-verde/.test(key)) return 'west-african';
  if (/goa|calicut|cochin|kochi|diu|surat|cambay|khambhat|bombay|madras|ceylon|colombo/.test(key)) return 'indian';
  if (/malacca|melaka|aceh|banten|batavia|ternate|tidore|manila|spices/.test(key)) return 'malay';
  if (/nagasaki|hirado|macau|macao|canton|guangzhou|ningbo|quanzhou|fuzhou|sakai|kyoto|edo/.test(key)) return 'east-asian';
  if (/venice|venezia|ragusa|dubrovnik|candia/.test(key)) return 'venetian';
  return 'european';
}

export function regionalWeaveCodeForCulture(culture) {
  return TOWN_REGIONAL_ATTIRE[culture]?.weave ?? 0;
}

export function africanDescentShareForPort(port) {
  const lat = Number(port?.latitude ?? port?.lat), lon = Number(port?.longitude ?? port?.lon);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    // Sub-Saharan Africa, Cape Verde, Guinea & Swahili Coast
    if (lat >= -22 && lat <= 22 && lon >= -26 && lon <= 50) return 0.75;
    // Caribbean, Tierra Firme & Atlantic Brazil plantation/maritime circuits
    if ((lat >= 8 && lat <= 26 && lon >= -98 && lon <= -58) || (lat >= -26 && lat <= 6 && lon >= -52 && lon <= -33)) return 0.28;
    // Pacific Spanish Americas (Peru, Panama Pacific, Acapulco)
    if (lat >= -20 && lat <= 20 && lon >= -106 && lon < -70) return 0.18;
    // North Africa, Red Sea, Persian Gulf & Malabar maritime trade ports
    if (lat >= 8 && lat <= 37.5 && lon >= -8 && lon <= 82 && !(lat >= 36 && lon <= 26)) return 0.14;
    // Southern Iberia & Atlantic Islands (Lisbon, Seville, Cádiz, Madeira, Azores, Canaries)
    if (lat >= 27 && lat <= 40.2 && lon >= -32 && lon <= -4.5) return 0.10;
    // Northern Europe, Northern Med, Levant & East/SE Asia
    if (lat >= 40.2 || lon > 82) return 0.03;
    return 0.08;
  }
  const key = String(port?.regionId ?? port?.id ?? port?.name ?? '').toLowerCase();
  if (/ribeira-grande|cabo-verde|cape-verde|elmina|goree|luanda|kilwa|mombasa|zanzibar/.test(key)) return 0.75;
  if (/havana|santo-domingo|cartagena|bahia|salvador|olinda|rio-de-janeiro|veracruz|campeche|san-juan|caribbean|saba/.test(key)) return 0.28;
  if (/callao|lima|acapulco/.test(key)) return 0.18;
  if (/algiers|tunis|alexandria|hormuz|goa|calicut/.test(key)) return 0.14;
  if (/lisbon|seville|cadiz|funchal|angra|las-palmas|tenerife/.test(key)) return 0.10;
  if (/porto|bordeaux|london|bristol|plymouth|antwerp|amsterdam|venice|istanbul|malacca|macau|nagasaki|manila/.test(key)) return 0.03;
  return 0.08;
}

// Historical Indigenous & mestizo presence inside colonial New World ports (where portFolkCulture returns null
// because a colonial town stands on the ground, yet native townsfolk, artisans and traders remained a large part
// of the living street crowd — especially in Peru, New Spain, Tierra Firme and Brazil).
export function colonialIndigenousShareForPort(port) {
  if (!port || port.hasColonialPort === false) return 0;
  const lat = Number(port?.latitude ?? port?.lat), lon = Number(port?.longitude ?? port?.lon);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    if (lon > -33 || lon < -135 || lat < -45 || lat > 58) return 0;
    // Mainland Spanish Americas (New Spain, Tierra Firme, Isthmus, Peru)
    if ((lat >= -20 && lat <= 22 && lon >= -106 && lon <= -64) && !(lat >= 17 && lon >= -85 && lon <= -64)) return 0.42;
    // Portuguese Brazil
    if (lat >= -26 && lat <= 4 && lon >= -52 && lon <= -33) return 0.30;
    // Greater/Lesser Antilles & Florida
    if (lat >= 10 && lat <= 31 && lon >= -86 && lon <= -58) return 0.18;
    // North American colonial coast
    if (lat > 31) return 0.14;
    return port?.hasIndigenousSettlement ? 0.24 : 0.18;
  }
  if (port?.hasIndigenousSettlement && port?.hasColonialPort) return 0.24;
  const key = String(port?.regionId ?? port?.id ?? port?.name ?? '').toLowerCase();
  if (/callao|lima|veracruz|campeche|acapulco|panama|cartagena/.test(key)) return 0.42;
  if (/salvador|bahia|olinda|rio-de-janeiro/.test(key)) return 0.30;
  if (/santo-domingo|havana|san-juan|st-augustine/.test(key)) return 0.18;
  if (/jamestown|plymouth|boston|quebec|new-amsterdam/.test(key)) return 0.14;
  return 0;
}

export function northernDescentShareForPort(port) {
  const lat = Number(port?.latitude ?? port?.lat), lon = Number(port?.longitude ?? port?.lon);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    if (lat >= 43 && lon >= -76 && lon <= 32) return 0.78;
    if (lat >= 36 && lat < 43 && lon >= -12 && lon <= 20) return 0.06;
    return 0.04;
  }
  const key = String(port?.regionId ?? port?.id ?? port?.name ?? '').toLowerCase();
  if (/pemaquid|maine|plymouth|london|bristol|scotland|ireland|england|antwerp|amsterdam|hamburg|danzig|baltic|norway|sweden|denmark/.test(key)) return 0.80;
  if (/lisbon|seville|cadiz|porto|bordeaux|venice|genoa|marseille/.test(key)) return 0.06;
  return 0.04;
}

function townWorldSeedForPort(port) {
  const key = String(port?.regionId ?? port?.id ?? port?.name ?? 'lisbon-1550');
  let h = 1550;
  for (let i = 0; i < key.length; i++) h = (Math.imul(h, 131) + key.charCodeAt(i)) >>> 0;
  return h || 1550;
}

// Resolve every resident's 48-locus diploid genome (real autosomal + XX/XY meiosis from Castle & Commons mother/father
// pedigrees where known; deterministic regional founding allele pools otherwise) and pack 64 bytes/person for GPU.
export function buildTownGenomesData(streets, people, { indigenous = false, folkCulture = null, port = null } = {}) {
  const count = Math.max(1, people | 0);
  const out = new Uint32Array(count * HUMAN_GENOME_WORDS);
  const africanShare = indigenous ? 0 : africanDescentShareForPort(port);
  const colonialIndigenousShare = indigenous ? 0 : colonialIndigenousShareForPort(port);
  const colonialCultureId = port?.indigenousSettlement?.cultureId ?? null;
  const northernShare = indigenous ? 0 : northernDescentShareForPort(port);
  const regionalCulture = indigenous ? 'european' : regionalCultureForPort(port);
  const worldSeed = townWorldSeedForPort(port);
  const souls = streets?.souls;
  const pedigreeMap = Array.isArray(souls) && souls.length
    ? resolvePedigreeGenomes(souls, { worldSeed, indigenous, cultureId: folkCulture, africanShare, northernShare, regionalCulture })
    : null;
  const walkerFloats = streets?.walkers;
  const walkerWords = walkerFloats?.length
    ? new Uint32Array(walkerFloats.buffer, walkerFloats.byteOffset, Math.min(count * WALKER_WORDS, walkerFloats.length))
    : null;
  for (let i = 0; i < count; i++) {
    const soul = Array.isArray(souls) ? souls[i] : null;
    let genome = (soul && Number.isInteger(soul.id) && pedigreeMap?.get(soul.id)) || null;
    if (!genome) {
      const flags = walkerWords && (i * WALKER_WORDS + 11) < walkerWords.length ? walkerWords[i * WALKER_WORDS + 11] : 0;
      const sexXY = soul ? (soul.sex !== 'f' && soul.sex !== 'female') : ((flags & 1) === 0);
      const pid = (soul && Number.isInteger(soul.id)) ? soul.id : (i + 1);
      const fam = (soul && Number.isInteger(soul.familyId)) ? soul.familyId : -1;
      const indRoll = colonialIndigenousShare > 0 ? (((pid * 2654435761) >>> 0) / 4294967296) : 1;
      const useColonialIndigenous = !indigenous && colonialIndigenousShare > 0 && indRoll < colonialIndigenousShare;
      const pool = foundingPoolForPerson({
        personId: pid,
        familyId: fam,
        indigenous: indigenous || useColonialIndigenous,
        cultureId: indigenous ? folkCulture : (useColonialIndigenous ? colonialCultureId : null),
        africanShare: useColonialIndigenous ? 0 : africanShare,
        northernShare: useColonialIndigenous ? 0 : northernShare,
        regionalCulture: useColonialIndigenous ? 'european' : regionalCulture,
      });
      genome = sampleFounderHumanGenome(pool, worldSeed, { sexXY, personId: pid });
    }
    if (soul) {
      // Gently align diploid stature alleles with real C&C person genetics (without mutating cached pedigree objects).
      if (Number.isFinite(soul.stature) && genome.maternal && genome.paternal) {
        const stBias = Math.round((soul.stature - 5) * 0.45);
        if (stBias !== 0) {
          const mat = genome.maternal.slice(), pat = genome.paternal.slice();
          for (let li = 0; li < 4; li++) {
            mat[li] = Math.max(0, Math.min(15, mat[li] + stBias));
            pat[li] = Math.max(0, Math.min(15, pat[li] + stBias));
          }
          genome = { ...genome, maternal: mat, paternal: pat };
        }
      }
      soul.genome = genome;
      const fedN = Number.isFinite(soul.fed) && soul.fed > 0 ? Math.max(0.78, Math.min(1.12, 0.86 + 0.16 * soul.fed)) : 1.0;
      const hungerPenalty = Number.isFinite(soul.hunger) && soul.hunger > 0 ? (1 - Math.min(0.32, soul.hunger * 0.32)) : 1.0;
      const sickPenalty = soul.sick ? 0.90 : 1.0;
      const nutr = Math.max(0.72, Math.min(1.12, fedN * hungerPenalty * sickPenalty));
      soul.biometrics = expressHumanPhenotype(genome, { ageYears: soul.age ?? 28, nutrition: nutr });
    }
    packHumanGenome(genome, out, i * HUMAN_GENOME_WORDS);
  }
  return out;
}

// Maps a real Castle & Commons person onto their semantic look slot (0..47) in `townLooks` so social rank,
// noble house livery, monastic/clerical vestments, widow mourning, C&C hair genetics, and illness/hunger show live.
export function resolveTownLookSlot(soul, seed = 0, { indigenous = false } = {}) {
  const s = Math.abs(seed | 0);
  if (indigenous) {
    const voc = String(soul?.vocation ?? soul?.role ?? '').toLowerCase();
    const isChief = Boolean(
      soul && (soul.monarch || soul.royal || soul.notable || (soul.socialTier ?? 0) >= 5 || /cacique|sachem|miko|chief|morubixaba|tlahtoani/.test(voc))
    );
    if (isChief) return (s % Math.max(1, Math.floor(TOWNSFOLK_LOOKS / ELITE_LOOK_EVERY))) * ELITE_LOOK_EVERY;
    if (soul && (soul.sick || (Number.isFinite(soul.hunger) && soul.hunger > 0.65))) return 44 + (s & 3);
    if (/priest|monk|friar|bishop|scholar|shaman|paje|behique|powwaw|healer/.test(voc)) {
      return [8, 24, 40][s % 3];
    }
    const raw = s % 44;
    return (raw % ELITE_LOOK_EVERY) === 0 || raw === 8 || raw === 24 || raw === 40 ? ((raw + 1) % 44) : raw;
  }
  if (!soul) return s % 16;
  const hair = Number.isInteger(soul.hair) ? (soul.hair & 3) : (s & 3);
  const voc = typeof soul.vocation === 'string' ? soul.vocation.toLowerCase() : '';
  if (voc === 'bishop') return 28;
  if (voc === 'friar') return 25;
  if (voc === 'monk' || voc === 'nun') return (s % 3 === 0) ? 26 : 24;
  if (voc === 'priest') return 27;
  if (voc === 'scholar') return 29;
  if (voc === 'knight-order') return 30;
  if (soul.monarch || soul.royal || (Number.isInteger(soul.socialTier) && soul.socialTier >= 7)) {
    return 36 + (s & 3);
  }
  if ((Number.isInteger(soul.socialTier) && soul.socialTier >= 5) || soul.notable) {
    if (Number.isFinite(soul.houseHue)) {
      return 30 + (Math.round((((soul.houseHue % 360) + 360) % 360) / 60) % 6);
    }
    return 30 + (s % 6);
  }
  if (soul.widowed) return 40 + hair;
  if (soul.sick || (Number.isFinite(soul.hunger) && soul.hunger > 0.65)) return 44 + hair;
  if (Number.isInteger(soul.socialTier) && soul.socialTier <= 1) return 16 + ((s & 1) * 4) + hair;
  return ((s & 3) * 4) + hair;
}

export function townLooks(random, indigenous, cultureId, port = null) {
  const data = new Float32Array(MODELS * TOWNSFOLK_LOOKS * 20);
  const africanShare = indigenous ? 0 : africanDescentShareForPort(port);
  const colonialIndigenousShare = indigenous ? 0 : colonialIndigenousShareForPort(port);
  const regionalCulture = indigenous ? 'european' : regionalCultureForPort(port);
  const regionalAttire = TOWN_REGIONAL_ATTIRE[regionalCulture] ?? null;
  const regionalWeave = regionalAttire?.weave ?? 0;
  const africanCount = Math.max(0, Math.min(TOWNSFOLK_LOOKS, Math.round(TOWNSFOLK_LOOKS * africanShare)));
  const colonialIndigenousCount = Math.max(
    0,
    Math.min(TOWNSFOLK_LOOKS - africanCount, Math.round(TOWNSFOLK_LOOKS * colonialIndigenousShare))
  );
  const colonialNativeCulture = port?.indigenousSettlement?.cultureId ?? 'taino-greater-antilles';
  for (let model = 0; model < MODELS; model++) for (let i = 0; i < TOWNSFOLK_LOOKS; i++) {
    const at = (model * TOWNSFOLK_LOOKS + i) * 20;
    if (indigenous) {
      const isEliteSlot = i % ELITE_LOOK_EVERY === 0;
      const isCeremonialSlot = i === 8 || i === 24 || i === 40;
      const isWanSlot = i >= 44;
      const person = indigenousDress(cultureId, model ? 'female' : 'male', i, { elite: isEliteSlot || isCeremonialSlot });
      let shirt = person.shirt;
      let trousers = person.trousers;
      let skin = person.skin;
      if (isWanSlot) {
        shirt = [shirt[0] * 0.72 + 0.08, shirt[1] * 0.72 + 0.07, shirt[2] * 0.72 + 0.06];
        trousers = [trousers[0] * 0.74 + 0.05, trousers[1] * 0.74 + 0.05, trousers[2] * 0.74 + 0.04];
        const luma = skin[0] * 0.299 + skin[1] * 0.587 + skin[2] * 0.114;
        skin = [skin[0] * 0.78 + luma * 0.16, skin[1] * 0.80 + luma * 0.16, skin[2] * 0.82 + luma * 0.14];
      }
      data.set(shirt, at);
      data.set(trousers, at + 4);
      data.set(skin, at + 8);
      data[at + 11] = model;
      data.set(person.hair, at + 12);
      data[at + 15] = person.mask / DRESS_MASK_SCALE;
      data.set(person.face, at + 16);
      continue;
    }
    const pick = (list) => list[Math.floor(random() * list.length) % list.length];
    // Deterministic evenly-spaced demographic slots across 0..47 so census share matches the port's historical records.
    const isAfricanSlot = africanCount > 0 && (((i * africanCount) % TOWNSFOLK_LOOKS) < africanCount);
    const isColonialIndigenousSlot = !isAfricanSlot && colonialIndigenousCount > 0
      && ((((i + 5) * colonialIndigenousCount) % TOWNSFOLK_LOOKS) < colonialIndigenousCount);
    const isAncientEgypt = regionalCulture === 'ancient-egypt';
    const regionalPeoplePool = isAncientEgypt
      ? TOWN_PEOPLE_EGYPTIAN
      : (regionalCulture === 'ottoman' || regionalCulture === 'maghreb' || regionalCulture === 'hormuz' || regionalCulture === 'swahili')
        ? TOWN_PEOPLE_MED_ORIENTAL
        : regionalCulture === 'indian'
          ? TOWN_PEOPLE_SOUTH_ASIAN
          : (regionalCulture === 'east-asian' || regionalCulture === 'malay')
            ? ((regionalCulture === 'malay' && (i & 1)) ? TOWN_PEOPLE_SOUTH_ASIAN : TOWN_PEOPLE_EAST_ASIAN)
            : TOWN_PEOPLE_EUROPEAN;
    const isRegionalLocal = !isAfricanSlot && !isColonialIndigenousSlot && regionalPeoplePool !== TOWN_PEOPLE_EUROPEAN && (isAncientEgypt || (i % 12 !== 11));
    const person = isAfricanSlot
      ? TOWN_PEOPLE_AFRICAN[i % TOWN_PEOPLE_AFRICAN.length]
      : isColonialIndigenousSlot
        ? TOWN_PEOPLE_INDIGENOUS_COLONIAL[i % TOWN_PEOPLE_INDIGENOUS_COLONIAL.length]
        : isRegionalLocal
          ? regionalPeoplePool[i % regionalPeoplePool.length]
          : pick(TOWN_PEOPLE_EUROPEAN);
    let shirt = pick(regionalAttire ? regionalAttire.shirts : TOWN_SHIRTS);
    let lower = pick(regionalAttire ? regionalAttire.lowers : TOWN_LOWER);
    if (isColonialIndigenousSlot && i < 24) {
      const nativePalette = indigenousDress(colonialNativeCulture, model ? 'female' : 'male', i, { elite: false });
      shirt = nativePalette.shirt;
      lower = nativePalette.trousers;
    }
    let skinLin = linearRGB(person.skin);
    let hairRgb = (isAfricanSlot || isColonialIndigenousSlot || isRegionalLocal) ? person.hair : TOWN_HAIR_BY_CODE[i & 3];
    let isElite = false;
    let isTonsure = false;
    if (i >= 16 && i < 24) {
      // Destitute / villein poor: coarse undyed homespun (or raw unbleached flax linen in Old Kingdom Egypt).
      shirt = isAncientEgypt ? [.72, .66, .55] : TOWN_POOR_SHIRTS[i % TOWN_POOR_SHIRTS.length];
      lower = isAncientEgypt ? [.70, .64, .53] : TOWN_POOR_LOWER[i % TOWN_POOR_LOWER.length];
    } else if (i >= 24 && i < 30) {
      // Monastic, clerical, ulema & scholarly vestments.
      if (regionalAttire?.clergy?.length) {
        const cl = regionalAttire.clergy[(i - 24) % regionalAttire.clergy.length];
        shirt = cl.shirt;
        lower = cl.lower;
        isElite = i === 28;
        isTonsure = false;
      } else {
        const cl = TOWN_CLERGY_PALETTE[i - 24];
        shirt = cl.shirt;
        lower = cl.lower;
        isElite = cl.elite;
        isTonsure = cl.tonsure && model === 0;
      }
    } else if (i >= 30 && i < 36) {
      // Burghers, magistrates, effendis, merchants & nobles (regional brocade or European house-hue livery).
      const nb = regionalAttire?.noble?.length
        ? regionalAttire.noble[(i - 30) % regionalAttire.noble.length]
        : TOWN_NOBLE_PALETTE[i - 30];
      shirt = nb.shirt;
      lower = nb.lower;
      isElite = true;
    } else if (i >= 36 && i < 40) {
      // Royalty & sovereign court brocade.
      const ry = regionalAttire?.noble?.length
        ? regionalAttire.noble[(i - 36) % regionalAttire.noble.length]
        : TOWN_ROYAL_PALETTE[i - 36];
      shirt = ry.shirt;
      lower = ry.lower;
      isElite = true;
    } else if (i >= 40 && i < 44) {
      // Widows & widowers: mourning cloth (white/ivory in Ancient Egypt, East Asia & India; black `luto` in Europe/Venice).
      if (isAncientEgypt || regionalCulture === 'east-asian' || regionalCulture === 'indian') {
        shirt = [.76, .73, .66];
        lower = [.72, .68, .60];
      } else {
        shirt = [.044, .042, .045];
        lower = [.034, .033, .036];
      }
    } else if (i >= 44) {
      // Sick / famished citizens: visibly wan, desaturated complexion & threadbare worn cloth.
      shirt = isAncientEgypt ? [.66, .61, .51] : [.34, .32, .27];
      lower = isAncientEgypt ? [.62, .57, .48] : [.09, .085, .078];
      if (!isAfricanSlot) {
        const luma = skinLin[0] * 0.299 + skinLin[1] * 0.587 + skinLin[2] * 0.114;
        skinLin = [
          Math.max(0.22, skinLin[0] * 0.72 + luma * 0.22),
          Math.max(0.18, skinLin[1] * 0.78 + luma * 0.20),
          Math.max(0.14, skinLin[2] * 0.80 + luma * 0.18),
        ];
      }
    }
    data.set(shirt, at);
    data.set(lower, at + 4);
    data[at + 7] = (i >= 16 && i < 24) || i >= 44 ? 0 : regionalWeave;
    data.set(skinLin, at + 8);
    data[at + 11] = model;
    data.set(linearRGB(hairRgb), at + 12);
    const sex = model ? 'female' : 'male';
    const { dress, compMask } = isAncientEgypt
      ? { dress: 0, compMask: egyptianGroomCompMask(sex, i) }
      : reconcileColonialGroomAndComp(isTonsure ? 0 : colonialGroomMask(sex, i), townComponentMaskForLook(model, i, null, isElite), sex, { seed: i });
    data[at + 15] = dress / DRESS_MASK_SCALE;
    data.set(person.face, at + 16);
    data[at + 19] = packCrewFaceW(person.face[3], compMask, false);
  }
  return data;
}

// Assigns ~8% of eligible non-pier street walkers in 1550 Old World & Colonial towns to mounted sela à gineta
// riders (`STREET_MOUNT_FLAG`), and strictly clears any mounted flag in pre-contact Indigenous settlements.
export function assignStreetMountsToWalkers(streets, { indigenous = false, maxPeople = Infinity } = {}) {
  if (!streets?.walkers?.length) {
    return { routes: new Float32Array(0), seeds: new Float32Array(0), count: 0, walkerIndices: [] };
  }
  const f = streets.walkers instanceof Float32Array
    ? streets.walkers
    : new Float32Array(streets.walkers.buffer, streets.walkers.byteOffset, Math.floor(streets.walkers.byteLength / 4));
  const w = new Uint32Array(f.buffer, f.byteOffset, f.length);
  const people = Math.min(streets.people ?? Math.floor(f.length / WALKER_WORDS), Math.floor(f.length / WALKER_WORDS), maxPeople);

  if (indigenous) {
    for (let i = 0; i < people; i++) {
      w[i * WALKER_WORDS + 11] &= ~STREET_MOUNT_FLAG;
    }
    return { routes: new Float32Array(0), seeds: new Float32Array(0), count: 0, walkerIndices: [] };
  }

  let existing = 0;
  for (let i = 0; i < people; i++) {
    const fl = w[i * WALKER_WORDS + 11];
    if ((fl & STREET_MOUNT_FLAG) !== 0 && (fl & 32) === 0) existing++;
  }
  if (existing === 0 && people >= 16 && !streets.folk && streets.samples?.length >= 12) {
    for (let i = 0; i < people; i++) {
      if (((i * 7 + 3) % 12) !== 0) continue;
      const at = i * WALKER_WORDS;
      const count = w[at + 1];
      const flags = w[at + 11];
      const lengthM = f[at + 8];
      if (count < 12 || lengthM < 35 || (flags & (8 | 32 | WALKER_VENDOR_FLAG)) !== 0) continue;
      // Keep fallback procedural mounts off narrow alleys & zero-width building pinches.
      const first = w[at];
      if ((first + count) * 4 <= streets.samples.length) {
        let minHw = Infinity, maxHw = 0, sumHw = 0;
        for (let k = 0; k < count; k++) {
          const [hw] = unpackRouteHalfWidthSlope(streets.samples[(first + k) * 4 + 3]);
          if (hw < minHw) minHw = hw;
          if (hw > maxHw) maxHw = hw;
          sumHw += hw;
        }
        if (maxHw > 0.01 && (minHw < 0.65 || (sumHw / count) < 1.15)) continue;
      }
      w[at + 11] = flags | STREET_MOUNT_FLAG;
      f[at + 3] = 2.45 + 0.35 * ((i % 5) / 4);
      f[at + 5] = 0;
      f[at + 6] = 0;
    }
  }
  return buildStreetMountSeeds(streets, { indigenous: false, maxPeople: people });
}

// The town's own passes, once a device: the walk that places everyone, the reset of its counts, and the continuum's
// pose pass that gives each person kept their joints.
export function requestTownsfolkPipelines({ device, shader }) {
  return requestOnce(device, 'townsfolk v7', async () => {
    const propIds = HELD_PROP_CATALOG.map((id) => (id ? propContinuumProp(id) : 0));
    const [walkModule, resetModule, propStandModule] = await Promise.all([
      shader(TOWNSFOLK_WALK, 'townsfolk walk'),
      shader(TOWNSFOLK_RESET, 'townsfolk reset'),
      shader(crewContinuumPropStandWGSL({ propIds }), 'townsfolk prop stand'),
    ]);
    const [intent, walk, reset, pose, propStand] = await Promise.all([
      device.createComputePipelineAsync({ label: 'townsfolk intent', layout: 'auto', compute: { module: walkModule, entryPoint: 'intent' } }),
      device.createComputePipelineAsync({ label: 'townsfolk walk', layout: 'auto', compute: { module: walkModule, entryPoint: 'main' } }),
      device.createComputePipelineAsync({ label: 'townsfolk reset', layout: 'auto', compute: { module: resetModule, entryPoint: 'main' } }),
      requestCrewContinuumPose({ device, shader }),
      device.createComputePipelineAsync({ label: 'townsfolk prop stand', layout: 'auto', compute: { module: propStandModule, entryPoint: 'crewContinuumPropStand' } }),
    ]);
    return { intent, walk, reset, pose, propStand };
  });
}

// The pair of continuum bodies a town wears, a man's and a woman's: its culture's (js/crew.js,
// indigenousArchetypeForCulture), or with none named a colonial town's.
export function townsfolkBodiesFor(culture = null) {
  return ['male', 'female'].map((sex) => crewContinuumBodyFor({ sex, role: 'townsfolk', culture }));
}

// `shared` is the crew's shared assets: the captain's picture its group 0 names. `fetchAsset` fetches the bodies' files.
export async function createTownsfolk({ device, frameUBO, transView, skyView, sampClamp, envCubeView, sunVisBuf, shadows, shader, format = 'rgba16float', samples = 4, shared = null, herds = null, props = null, isMobile = false, waterOptics = null, fetchAsset }) {
  const B = GPUBufferUsage;
  const buffer = (label, data, usage) => {
    const b = device.createBuffer({ label, size: Math.max(16, data.byteLength), usage: usage | B.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  };
  // People are drawn through the continuum alone. A colonial town's pair is had now, so that a body that is not baked
  // fails the load, naming its missing files; each culture's is fetched when a town of it first comes into reach.
  const bodyLoad = { fetchAsset };
  const [{ intent: intentPipeline, walk: walkPipeline, reset: resetPipeline, pose: posePipeline, propStand: propStandPipeline }, continuum, colonial] = await Promise.all([
    requestTownsfolkPipelines({ device, shader }),
    requestCrewContinuumPipelines({ device, shader, format, samples, waterOptics, fetchAsset }),
    loadCrewContinuumBodies(device, townsfolkBodiesFor(), bodyLoad),
  ]);
  // Ashore the frame people are drawn in is the world's own.
  const hull = createCrewContinuumWorldHull(device, 'townsfolk ship stand-in');
  // Dry but for the rain, and in the sea: the walk pass writes both each frame.
  const moisture = device.createBuffer({ label: 'townsfolk moisture', size: TOWNSFOLK_MOISTURE_SLOTS * 8, usage: B.STORAGE });
  const worldBodies = worldBodiesForDevice(device);

  // Each body's clips and rest places, baked from its own rig when a town first wants them.
  const rigs = new Map();
  const rigOf = (animator) => {
    if (rigs.has(animator)) return rigs.get(animator);
    const { palettes, layout: clips, rideFrames } = bakeTownClips(animator, { includeRide: true, includeWork: true });
    const rig = { clips, rideFrames, palette: buffer('townsfolk clips', palettes, B.STORAGE), rest: buffer('townsfolk rest places', crewContinuumRestPlaces(animator), B.STORAGE) };
    rigs.set(animator, rig);
    return rig;
  };
  // Each culture's pair of continuum bodies, fetched once. A town of it is not drawn until its pair has come, and is
  // laid then. A pair that is not baked is an error that names its files, and that town's people are not drawn.
  const pairs = new Map([['', { bodies: colonial, error: null }]]);
  const cultureOf = (port) => {
    if (regionalCultureForPort(port) === 'ancient-egypt') return 'egyptian';
    const people = portFolkCulture(port);
    return people == null ? null : indigenousArchetypeForCulture(people);
  };
  const pairFor = (culture) => {
    const key = culture ?? '';
    if (!pairs.has(key)) {
      const entry = { bodies: null, error: null };
      pairs.set(key, entry);
      loadCrewContinuumBodies(device, townsfolkBodiesFor(culture), bodyLoad)
        .then((bodies) => { entry.bodies = bodies; if (activePort && cultureOf(activePort) === culture && !crowd) buildCrowd(activePort); })
        .catch((error) => { entry.error = error; console.error(`Townsfolk: the ${culture} town's people cannot be drawn.`, error); });
    }
    return pairs.get(key).bodies;
  };

  let activePort = null, crowd = null, frameCount = 0, lastCameraX = NaN, lastCameraZ = NaN;
  let worldOffsetX = 0, worldOffsetZ = 0, simPlagueQuiet = 0;
  let engagedIdx = -1, engagedX = 0, engagedZ = 0;
  const portDistanceTo = (port, x, z) => {
    const lx = x - worldOffsetX, lz = z - worldOffsetZ;
    const c = port?.center;
    let best = c && Number.isFinite(c.x) && Number.isFinite(c.z) ? Math.hypot(c.x - lx, c.z - lz) : Infinity;
    const places = port?.country?.places;
    if (Array.isArray(places)) {
      for (let i = 0; i < places.length; i++) {
        const p = places[i];
        if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) {
          const d = Math.hypot(p.x - lx, p.z - lz);
          if (d < best) best = d;
        }
      }
    }
    return best;
  };
  const withinPortReach = () => {
    if (!crowd) return false;
    if (!Number.isFinite(lastCameraX) || !Number.isFinite(lastCameraZ)) return true;
    return portDistanceTo(crowd.port, lastCameraX, lastCameraZ) <= PORT_OFFSHORE_CULL_M;
  };
  const linkedHerds = () => herds ?? getLivestockHerdsForDevice(device);
  const pendingRetire = new Set();
  const retireResource = (fn, immediate = false) => {
    if (!immediate && typeof device.queue?.onSubmittedWorkDone === 'function') {
      const run = () => { if (!pendingRetire.delete(run)) return; fn(); };
      pendingRetire.add(run);
      device.queue.onSubmittedWorkDone().then(run, run);
    } else {
      fn();
    }
  };
  const flushRetired = () => { for (const run of [...pendingRetire]) run(); };
  const makeWalkGroups = (walkers, route, placed, counts, uniform, shots, fates, intents) => ({
    intentGroup: device.createBindGroup({
      label: 'townsfolk intent', layout: intentPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: frameUBO } },
        { binding: 1, resource: { buffer: walkers } },
        { binding: 2, resource: { buffer: route } },
        { binding: 4, resource: { buffer: counts } },
        { binding: 5, resource: { buffer: uniform } },
        { binding: 7, resource: { buffer: fates } },
        { binding: 10, resource: { buffer: intents } },
        { binding: 11, resource: { buffer: worldBodies.buffer } },
      ],
    }),
    walkGroup: device.createBindGroup({
      label: 'townsfolk walk', layout: walkPipeline.getBindGroupLayout(0),
      entries: [...[frameUBO, walkers, route, placed, counts, uniform, shots, fates, moisture].map((b, binding) => ({ binding, resource: { buffer: b } })),
        // The ground the land draws, which they are drawn walking on (js/continuum-ground.js).
        { binding: 9, resource: continuumGroundView(device) },
        { binding: 10, resource: { buffer: intents } },
        { binding: 11, resource: { buffer: worldBodies.buffer } }],
    }),
  });
  // What has befallen each town's people, kept while the town is out of reach so that the fallen are still lying there
  // on coming back. Each is a buffer on the GPU, so only the last few towns are remembered.
  const fatesOfTowns = new Map();
  const townKeyOf = (port) => String(port?.regionId ?? port?.id ?? port?.name ?? '') || port;
  function fatesFor(port, people) {
    const key = townKeyOf(port);
    let record = fatesOfTowns.get(key);
    if (record && record.people !== people) {
      const staleBuf = record.buffer;
      if (staleBuf === crowd?.fates) retireResource(() => staleBuf.destroy(), false);
      else staleBuf.destroy();
      record = null;
    }
    record ??= { buffer: device.createBuffer({ label: 'townsfolk fates', size: people * TOWN_FATE_WORDS * 4, usage: B.STORAGE | B.COPY_DST }), people, epochMs: null };
    // Most lately used last, and the oldest let go.
    fatesOfTowns.delete(key);
    fatesOfTowns.set(key, record);
    for (const [old, stale] of fatesOfTowns) {
      if (fatesOfTowns.size <= TOWN_FATES_KEPT) break;
      fatesOfTowns.delete(old);
      if (stale.buffer === crowd?.fates) retireResource(() => stale.buffer.destroy(), false);
      else stale.buffer.destroy();
    }
    return record;
  }
  function dispose(clearMounts = true, immediate = false) {
    if (!crowd) {
      if (clearMounts) linkedHerds()?.setStreetMounts?.(null);
      return;
    }
    const old = crowd;
    crowd = null;
    delete old.port.townsfolkWatch;
    if (clearMounts) linkedHerds()?.setStreetMounts?.(null);
    old.heldPropsScene?.setCount?.(0);
    worldBodies.setWalkerCount(0);
    retireResource(() => {
      for (const b of [old.walkers, old.route, old.looks, old.genomes, old.placed, old.counts, old.joints, old.actors, old.uniform, old.shots, old.intents, ...(old.propRunBufs ?? [])]) b?.destroy();
      for (const made of [...old.posers, ...old.batches]) made.destroy();
    }, immediate);
  }
  function buildCrowd(port) {
    const streets = port?.streets;
    if (!streets?.people) { dispose(true); return; }
    const folkCulture = portFolkCulture(port), indigenous = folkCulture != null, cultureKey = cultureOf(port) ?? '';
    // Laid when its pair comes.
    const bodies = pairFor(cultureOf(port));
    if (!bodies) { dispose(true); return; }
    const rigsOfTown = bodies.map((body) => rigOf(body.standIn.animator));
    let keepPrefix = 0;
    if (streets.walkers?.length) {
      const scanCap = Math.min(streets.people, Math.floor(streets.walkers.length / WALKER_WORDS));
      const scanU32 = new Uint32Array(streets.walkers.buffer, streets.walkers.byteOffset, scanCap * WALKER_WORDS);
      for (let i = 0; i < scanCap; i++) {
        if ((scanU32[i * WALKER_WORDS + 11] & (32 | WALKER_VENDOR_FLAG)) !== 0) keepPrefix = i + 1;
      }
    }
    const people = Math.max(1, keepPrefix, Math.round(streets.people * (isMobile ? MOBILE_SHARE : 1)));
    worldBodies.setWalkerCount(people);
    const mountSeeds = assignStreetMountsToWalkers(streets, { indigenous: indigenous || regionalCultureForPort(port) === 'ancient-egypt', maxPeople: people });
    port.streetMounts = mountSeeds;
    // How many wear each body, decoupled from the fixed visible-and-shadow posed pool so 100,000+ residents simulate
    // cleanly on the GPU in ~40 MB VRAM while keeping <= 4,096 simultaneously posed & shadowed bodies (2,048/body).
    const walkerFloats = streets.walkers.subarray(0, people * WALKER_WORDS);
    const walkerWords = new Uint32Array(walkerFloats.buffer, walkerFloats.byteOffset, walkerFloats.length);
    const capacity = [0, 0];
    for (let i = 0; i < people; i++) capacity[walkerWords[i * WALKER_WORDS + 11] & 1]++;
    const maxActivePerBody = isMobile ? TOWNSFOLK_MAX_ACTIVE_MOBILE_PER_BODY : TOWNSFOLK_MAX_ACTIVE_PER_BODY;
    const activeCapacity = [Math.min(capacity[0], maxActivePerBody), Math.min(capacity[1], maxActivePerBody)];
    const countWords = new Uint32Array(TOWNSFOLK_COUNT_WORDS);
    for (let m = 0; m < MODELS; m++) countWords.set([0, 1, 1, 0], m * TOWNSFOLK_DISPATCH_WORDS);
    // Map each real C&C citizen's `walker.look` (word 10) directly to their authentic semantic look slot
    // (social rank, noble house livery, monastic/clerical vestments, widow mourning, C&C hair genetics & illness/hunger).
    if (Array.isArray(streets.souls) && streets.souls.length) {
      const lookW = new Uint32Array(walkerFloats.buffer, walkerFloats.byteOffset, Math.min(people * WALKER_WORDS, walkerFloats.length));
      for (let i = 0; i < people && i < streets.souls.length; i++) {
        const soul = streets.souls[i];
        if (!soul) continue;
        const seedVal = Number.isInteger(soul.id) ? soul.id : (lookW[i * WALKER_WORDS + 10] || i);
        lookW[i * WALKER_WORDS + 10] = resolveTownLookSlot(soul, seedVal, { indigenous });
      }
    }
    const genomesData = buildTownGenomesData(streets, people, { indigenous, folkCulture, port });

    // Reuse persistent GPU buffers, posed pool, batches, and posers in place whenever existing capacity fits,
    // updating walker/route data via writeBuffer instead of tearing down ~40 MB VRAM on every 120 m move or day turn.
    if (
      crowd
      && crowd.cultureKey === cultureKey
      && activeCapacity[0] <= crowd.batchCap[0]
      && activeCapacity[1] <= crowd.batchCap[1]
    ) {
      let rebind = false;
      if (crowd.genomes && genomesData.byteLength <= crowd.genomes.size) {
        device.queue.writeBuffer(crowd.genomes, 0, genomesData);
      } else {
        const oldGenomes = crowd.genomes;
        const nextBytes = Math.max(HUMAN_GENOME_WORDS * 4, Math.ceil(genomesData.byteLength * 1.25 / 16) * 16);
        const nextGenomes = device.createBuffer({ label: 'townsfolk genomes', size: nextBytes, usage: B.STORAGE | B.COPY_DST });
        device.queue.writeBuffer(nextGenomes, 0, genomesData);
        crowd.genomes = nextGenomes;
        for (const batch of crowd.batches) batch.setGenomes(nextGenomes);
        if (oldGenomes) retireResource(() => oldGenomes.destroy());
      }
      if (walkerFloats.byteLength <= crowd.walkers.size) {
        device.queue.writeBuffer(crowd.walkers, 0, walkerFloats);
      } else {
        const oldWalkers = crowd.walkers;
        const nextBytes = Math.max(16, Math.ceil(walkerFloats.byteLength * 1.25 / 16) * 16);
        const nextWalkers = device.createBuffer({ label: 'townsfolk walkers', size: nextBytes, usage: B.STORAGE | B.COPY_DST });
        device.queue.writeBuffer(nextWalkers, 0, walkerFloats);
        crowd.walkers = nextWalkers;
        retireResource(() => oldWalkers.destroy());
        rebind = true;
      }
      if (streets.samples.byteLength <= crowd.route.size) {
        device.queue.writeBuffer(crowd.route, 0, streets.samples);
      } else {
        const oldRoute = crowd.route;
        const nextBytes = Math.max(16, Math.ceil(Math.max(streets.samples.byteLength, crowd.route.size * 1.5) / 16) * 16);
        const nextRoute = device.createBuffer({ label: 'townsfolk routes', size: nextBytes, usage: B.STORAGE | B.COPY_DST });
        device.queue.writeBuffer(nextRoute, 0, streets.samples);
        crowd.route = nextRoute;
        retireResource(() => oldRoute.destroy());
        rebind = true;
      }
      const neededIntents = Math.max(48, people * TOWN_INTENT_WORDS * 4);
      if (neededIntents > crowd.intents.size) {
        const oldIntents = crowd.intents;
        const nextBytes = Math.max(48, Math.ceil(Math.max(neededIntents, crowd.intents.size * 1.25) / 16) * 16);
        crowd.intents = device.createBuffer({ label: 'townsfolk intents', size: nextBytes, usage: B.STORAGE });
        retireResource(() => oldIntents.destroy());
        rebind = true;
      }
      const fateRecord = fatesFor(port, people);
      if (fateRecord.buffer !== crowd.fates) {
        crowd.fates = fateRecord.buffer;
        rebind = true;
      }
      if (crowd.fateRecord !== fateRecord) {
        crowd.fateRecord = fateRecord;
        crowd.hours = NaN;
      }
      if (crowd.port !== port || crowd.indigenous !== indigenous || crowd.folkCulture !== folkCulture) {
        let seed = 12345;
        const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
        device.queue.writeBuffer(crowd.looks, 0, townLooks(random, indigenous, folkCulture, port));
        if (crowd.port !== port) delete crowd.port.townsfolkWatch;
      }
      device.queue.writeBuffer(crowd.counts, 0, countWords);
      crowd.crowdWords[28] = activeCapacity[0];
      crowd.crowdWords[29] = activeCapacity[1];
      crowd.crowdWords[30] = people;
      device.queue.writeBuffer(crowd.uniform, 0, crowd.crowdWords);
      crowd.shotLog = createTownShots(streets);
      port.townsfolkWatch = crowd.shotLog.note;
      crowd.port = port;
      crowd.people = people;
      crowd.capacity = capacity;
      crowd.activeCapacity = activeCapacity;
      crowd.indigenous = indigenous;
      crowd.folkCulture = folkCulture;
      if (rebind) {
        const groups = makeWalkGroups(crowd.walkers, crowd.route, crowd.placed, crowd.counts, crowd.uniform, crowd.shots, crowd.fates, crowd.intents);
        crowd.intentGroup = groups.intentGroup;
        crowd.walkGroup = groups.walkGroup;
      }
      linkedHerds()?.setStreetMounts?.(indigenous ? null : mountSeeds);
      return;
    }

    // Capture previous high-water capacities BEFORE deferred disposal so neither body ever shrinks on growth.
    const prevBatchCap = crowd && crowd.cultureKey === cultureKey ? crowd.batchCap : null;
    dispose(false);
    linkedHerds()?.setStreetMounts?.(indigenous ? null : mountSeeds);
    // Give real live ports 1.35x monotonic high-water batch headroom so dynamic multi-settlement folk & caravan merges
    // stay on the zero-teardown writeBuffer fast path instead of rebuilding ~40 MB VRAM on +/- walker count shifts.
    const headroom = (activeCapacity[0] + activeCapacity[1]) >= 120 ? 1.35 : 1;
    const batchCap = [
      Math.min(maxActivePerBody, Math.max(prevBatchCap?.[0] ?? 0, 1, Math.ceil(activeCapacity[0] * headroom))),
      Math.min(maxActivePerBody, Math.max(prevBatchCap?.[1] ?? 0, 1, Math.ceil(activeCapacity[1] * headroom))),
    ];
    const firsts = [0, Math.ceil(batchCap[0] / TOWN_SLOT_ALIGNMENT) * TOWN_SLOT_ALIGNMENT];
    const slots = firsts[1] + batchCap[1];
    let seed = 12345;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    const sizedBuffer = (label, data, usage, mul) => {
      if (!(mul > 1)) return buffer(label, data, usage);
      const size = Math.max(16, Math.ceil((data.byteLength * mul) / 16) * 16);
      const b = device.createBuffer({ label, size, usage: usage | B.COPY_DST });
      device.queue.writeBuffer(b, 0, data);
      return b;
    };
    const walkers = sizedBuffer('townsfolk walkers', walkerFloats, B.STORAGE, headroom > 1 ? 1.25 : 1);
    const route = sizedBuffer('townsfolk routes', streets.samples, B.STORAGE, headroom > 1 ? 1.5 : 1);
    const looks = buffer('townsfolk looks', townLooks(random, indigenous, folkCulture, port), B.STORAGE);
    const genomes = sizedBuffer('townsfolk genomes', genomesData, B.STORAGE, headroom > 1 ? 1.25 : 1);
    const placed = device.createBuffer({ label: 'townsfolk placed', size: slots * TOWN_PLACED_BYTES, usage: B.STORAGE });
    const joints = device.createBuffer({ label: 'townsfolk joints', size: slots * TOWN_JOINT_BYTES, usage: B.STORAGE });
    const actors = device.createBuffer({ label: 'townsfolk actors', size: slots * TOWN_ACTOR_BYTES, usage: B.STORAGE });
    // Each body's indirect dispatch at words 0..7, followed by the 4096-bucket GPU spatial hash grid heads (cleared
    // every frame by TOWNSFOLK_RESET so zero extra storage buffers are bound).
    const counts = device.createBuffer({ label: 'townsfolk counts', size: TOWNSFOLK_COUNTS_BUFFER_WORDS * 4, usage: B.STORAGE | B.INDIRECT | B.COPY_DST });
    device.queue.writeBuffer(counts, 0, countWords);
    const crowdWords = new Uint32Array(CROWD_UNIFORM_WORDS);
    const crowdFloats = new Float32Array(crowdWords.buffer);
    for (let m = 0; m < MODELS; m++) {
      crowdWords.set(rigsOfTown[m].clips.subarray(0, 12), m * 12);
      if (rigsOfTown[m].clips.length >= 24) {
        crowdWords.set(rigsOfTown[m].clips.subarray(14, 24), CROWD_WORK_CLIPS_WORD + m * 12);
      }
    }
    crowdWords[24] = firsts[1]; crowdWords[25] = TOWNSFOLK_LOOKS;
    crowdWords[27] = ((rigsOfTown[0]?.rideFrames ?? 0) & 0xffff) | (((rigsOfTown[1]?.rideFrames ?? 0) & 0xffff) << 16);
    crowdWords[28] = activeCapacity[0]; crowdWords[29] = activeCapacity[1]; crowdWords[30] = people; crowdWords[31] = 0;
    crowdFloats[CROWD_WORLD_OFFSET_WORD] = worldOffsetX;
    crowdFloats[CROWD_WORLD_OFFSET_WORD + 1] = worldOffsetZ;
    crowdFloats[CROWD_WORLD_OFFSET_WORD + 2] = simPlagueQuiet;
    crowdFloats[CROWD_WORLD_OFFSET_WORD + 3] = 0;
    crowdFloats[CROWD_ENGAGE_WORD] = engagedIdx >= 0 ? (engagedIdx + 1) : 0;
    crowdFloats[CROWD_ENGAGE_WORD + 1] = engagedX;
    crowdFloats[CROWD_ENGAGE_WORD + 2] = engagedZ;
    crowdFloats[CROWD_ENGAGE_WORD + 3] = engagedIdx >= 0 ? 1 : 0;
    const uniform = buffer('townsfolk crowd', crowdWords, B.UNIFORM);
    const shots = device.createBuffer({ label: 'townsfolk shots', size: TOWN_SHOTS_WORDS * 4, usage: B.UNIFORM | B.COPY_DST });
    const fateRecord = fatesFor(port, people), fates = fateRecord.buffer;
    const rawIntentsBytes = Math.max(48, people * TOWN_INTENT_WORDS * 4);
    const intentsBytes = headroom > 1 ? Math.ceil((rawIntentsBytes * 1.25) / 16) * 16 : rawIntentsBytes;
    const intents = device.createBuffer({ label: 'townsfolk intents', size: intentsBytes, usage: B.STORAGE });
    const shotLog = createTownShots(streets), shotBytes = new ArrayBuffer(TOWN_SHOTS_WORDS * 4);
    port.townsfolkWatch = shotLog.note;
    const resetGroup = device.createBindGroup({ label: 'townsfolk reset', layout: resetPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: counts } }] });
    const { intentGroup, walkGroup } = makeWalkGroups(walkers, route, placed, counts, uniform, shots, fates, intents);
    const countedOf = (m) => ({ buffer: counts, offset: m * TOWNSFOLK_DISPATCH_WORDS * 4 });
    const main = [{ buffer: frameUBO }, { buffer: hull }, { buffer: joints }, { buffer: actors }, transView, sampClamp, envCubeView, { buffer: sunVisBuf }, { buffer: moisture }, skyView, { binding: 13, resource: shared.captainTexView }, { binding: 14, resource: shared.captainSampler }];
    // One batch for each body, cut and drawn through the continuum from the slots its people were posed into. They are
    // ashore, on the ground the walk already set them on.
    const batches = bodies.map((body, m) => createCrewContinuumBatch({ device, pipelines: continuum, body, capacity: batchCap[m], first: firsts[m], samples, frame: frameUBO, hull, bones: joints, actor: actors, main, shadows, counted: countedOf(m), sea: false, genomes }));
    const posers = rigsOfTown.map((rig, m) => createCrewContinuumPoser({ device, pipeline: posePipeline, placed, palettes: rig.palette, looks, rest: rig.rest, joints, actors, orders: batches[m].orders, first: firsts[m], counted: countedOf(m) }));
    const propRunBufs = [0, 1].map((m) => buffer(`townsfolk prop run ${m}`, new Uint32Array([firsts[m], batchCap[m], m * TOWNSFOLK_DISPATCH_WORDS, 0]), B.UNIFORM));
    crowd = {
      port, cultureKey, indigenous, folkCulture, people, capacity, activeCapacity, batchCap, firsts, slots, rigsOfTown, walkers, route, looks, genomes, placed, counts, joints, actors, uniform, crowdWords, crowdHours: new Float32Array(crowdWords.buffer), hours: NaN,
      shots, fates, intents, fateRecord, shotLog, shotWords: new Uint32Array(shotBytes), shotFloats: new Float32Array(shotBytes), shotsSent: 0, resetGroup, intentGroup, walkGroup, batches, posers,
      propRunBufs, heldPropsScene: null, propStandGroups: null,
    };
  }
  const ensureHeldPropStand = () => {
    if (!crowd || !props?.requestHeldPropsScene || crowd.propStandGroups) return;
    const heldScene = props.requestHeldPropsScene(crowd.slots);
    if (!heldScene) return;
    crowd.heldPropsScene = heldScene;
    crowd.propStandGroups = crowd.rigsOfTown.map((rig, m) => device.createBindGroup({
      label: `townsfolk prop stand ${m}`,
      layout: propStandPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: crowd.placed } },
        { binding: 1, resource: { buffer: crowd.joints } },
        { binding: 2, resource: { buffer: rig.rest } },
        { binding: 3, resource: { buffer: crowd.counts } },
        { binding: 4, resource: { buffer: heldScene.records } },
        { binding: 5, resource: { buffer: crowd.propRunBufs[m] } },
      ],
    }));
  };

  return {
    get people() { return crowd?.people ?? 0; },
    get activeCapacity() { return crowd ? [...crowd.activeCapacity] : [0, 0]; },
    // Why a town's people are not drawn: the error that its pair of bodies is not baked, naming the missing files.
    get error() { return pairs.get(activePort ? cultureOf(activePort) ?? '' : '')?.error ?? null; },
    // The town whose people are drawn, and its people laid again when its streets are given new walkers (a board's
    // people as its model plans their day, js/board-folk.js).
    get port() { return activePort; },
    refresh(port) { if (port && port === activePort) buildCrowd(port); },
    clear() {
      activePort = null;
      frameCount = 0;
      dispose(true);
    },
    // Whichever town with ways is nearest the eye, once in a while.
    // The share of each town's people that is drawn, for whoever must agree with the picture: their footsteps.
    share: isMobile ? MOBILE_SHARE : 1,
    setWorldOffset(x = 0, z = 0) {
      const nx = Number.isFinite(x) ? x : 0, nz = Number.isFinite(z) ? z : 0;
      if (nx === worldOffsetX && nz === worldOffsetZ) return;
      worldOffsetX = nx; worldOffsetZ = nz;
      if (crowd) {
        crowd.crowdHours[CROWD_WORLD_OFFSET_WORD] = nx;
        crowd.crowdHours[CROWD_WORLD_OFFSET_WORD + 1] = nz;
        crowd.crowdHours[CROWD_WORLD_OFFSET_WORD + 2] = simPlagueQuiet;
        device.queue.writeBuffer(crowd.uniform, CROWD_WORLD_OFFSET_WORD * 4, crowd.crowdWords, CROWD_WORLD_OFFSET_WORD, 4);
      }
    },
    // Live town atmosphere mood (plague/quarantine quiets streets via crowd.worldOffset.z on GPU).
    setSimMood({ plagueQuiet = 0 } = {}) {
      const pq = Math.max(0, Math.min(0.75, Number.isFinite(plagueQuiet) ? plagueQuiet : 0));
      if (Math.abs(pq - simPlagueQuiet) < 0.015) return;
      simPlagueQuiet = pq;
      if (crowd) {
        crowd.crowdHours[CROWD_WORLD_OFFSET_WORD] = worldOffsetX;
        crowd.crowdHours[CROWD_WORLD_OFFSET_WORD + 1] = worldOffsetZ;
        crowd.crowdHours[CROWD_WORLD_OFFSET_WORD + 2] = pq;
        device.queue.writeBuffer(crowd.uniform, CROWD_WORLD_OFFSET_WORD * 4, crowd.crowdWords, CROWD_WORLD_OFFSET_WORD, 4);
      }
    },
    setEngaged(walkerIndex = -1, targetX = 0, targetZ = 0) {
      const idx = Number.isInteger(walkerIndex) && walkerIndex >= 0 ? walkerIndex : -1;
      const tx = Number.isFinite(targetX) ? targetX : 0;
      const tz = Number.isFinite(targetZ) ? targetZ : 0;
      if (idx === engagedIdx && Math.abs(tx - engagedX) < 0.05 && Math.abs(tz - engagedZ) < 0.05) return;
      engagedIdx = idx; engagedX = tx; engagedZ = tz;
      if (crowd) {
        crowd.crowdHours[CROWD_ENGAGE_WORD] = idx >= 0 ? (idx + 1) : 0;
        crowd.crowdHours[CROWD_ENGAGE_WORD + 1] = tx;
        crowd.crowdHours[CROWD_ENGAGE_WORD + 2] = tz;
        crowd.crowdHours[CROWD_ENGAGE_WORD + 3] = idx >= 0 ? 1 : 0;
        device.queue.writeBuffer(crowd.uniform, CROWD_ENGAGE_WORD * 4, crowd.crowdWords, CROWD_ENGAGE_WORD, 4);
      }
    },
    follow(ports, camera, worldOffset = null) {
      if (worldOffset) {
        const nx = Number.isFinite(worldOffset.x) ? worldOffset.x : 0;
        const nz = Number.isFinite(worldOffset.z) ? worldOffset.z : 0;
        if (nx !== worldOffsetX || nz !== worldOffsetZ) {
          worldOffsetX = nx; worldOffsetZ = nz;
          if (crowd) {
            crowd.crowdHours[CROWD_WORLD_OFFSET_WORD] = nx;
            crowd.crowdHours[CROWD_WORLD_OFFSET_WORD + 1] = nz;
            device.queue.writeBuffer(crowd.uniform, CROWD_WORLD_OFFSET_WORD * 4, crowd.crowdWords, CROWD_WORLD_OFFSET_WORD, 4);
          }
        }
      }
      if (camera && Number.isFinite(camera.x) && Number.isFinite(camera.z)) {
        lastCameraX = camera.x;
        lastCameraZ = camera.z;
      }
      if (frameCount++ % PORT_CHECK_FRAMES) return;
      let best = null, bestDistance = PORT_REACH_M;
      for (const port of ports ?? []) {
        if (!port?.streets?.people) continue;
        const d = portDistanceTo(port, camera.x, camera.z);
        if (d < bestDistance) { bestDistance = d; best = port; }
      }
      if (best !== activePort) { activePort = best; buildCrowd(best); }
    },
    // `dateMs` is the game's date. The fallen lie a day by it, each from when they fell, and the pass that lays them
    // out is what counts the day: it is told the hour, measured from when this town's record began so that a
    // 32-bit float holds it, and only when the hour has moved on.
    encode(pass, dateMs = Date.now()) {
      if (!withinPortReach()) {
        crowd?.heldPropsScene?.setCount?.(0);
        return;
      }
      crowd.batches.forEach((batch, m) => batch.update(crowd.activeCapacity[m]));
      pass.setPipeline(resetPipeline);
      pass.setBindGroup(0, crowd.resetGroup);
      pass.dispatchWorkgroups(1);
      if (Number.isFinite(dateMs)) {
        const hours = (dateMs - (crowd.fateRecord.epochMs ??= dateMs)) / 3600000;
        if (!(Math.abs(hours - crowd.hours) < TOWN_CALENDAR_STEP_HOURS)) {
          crowd.crowdHours[CROWD_HOURS_WORD] = crowd.hours = hours;
          device.queue.writeBuffer(crowd.uniform, 0, crowd.crowdWords);
        }
      }
      // Nothing while nothing flies, and once more after the last of it to say so.
      const shotCount = crowd.shotLog.collect(crowd.shotWords, crowd.shotFloats);
      if (shotCount || crowd.shotsSent) {
        device.queue.writeBuffer(crowd.shots, 0, crowd.shotWords, 0, TOWN_SHOTS_WORDS - TOWN_SHOT_WORDS * (TOWN_SHOT_LIMIT - shotCount));
        crowd.shotsSent = shotCount;
      }
      pass.setPipeline(intentPipeline);
      pass.setBindGroup(0, crowd.intentGroup);
      pass.dispatchWorkgroups(Math.ceil(crowd.people / 64));
      pass.setPipeline(walkPipeline);
      pass.setBindGroup(0, crowd.walkGroup);
      pass.dispatchWorkgroups(Math.ceil(crowd.people / 64));
      // Everyone kept, posed; then each body's held tools/parcels stand and body cut.
      for (const poser of crowd.posers) poser.encode(pass);
      ensureHeldPropStand();
      if (crowd.propStandGroups && crowd.heldPropsScene) {
        const heldCount = Math.min(crowd.slots, crowd.heldPropsScene.capacity);
        crowd.heldPropsScene.setCount(heldCount);
        pass.setPipeline(propStandPipeline);
        for (let m = 0; m < crowd.propStandGroups.length; m++) {
          const wgs = Math.ceil(crowd.batchCap[m] / 64);
          if (wgs > 0) {
            pass.setBindGroup(0, crowd.propStandGroups[m]);
            pass.dispatchWorkgroups(wgs);
          }
        }
      }
      for (const batch of crowd.batches) batch.encodeSelect(pass);
    },
    // With the other opaque bodies: no discard, so the GPU shades only what shows.
    draw(pass) {
      if (!withinPortReach()) return;
      for (const batch of crowd.batches) batch.drawOpaque(pass);
    },
    drawShadow(pass) {
      if (!withinPortReach()) return;
      for (const batch of crowd.batches) batch.drawShadow(pass);
    },
    drawSubmerged(pass, above = false) {
      if (!withinPortReach()) return;
      for (const batch of crowd.batches) batch.drawSubmerged?.(pass, above);
    },
    // For the continuum census: each body's indirect draws.
    continuumDraws() { return withinPortReach() ? crowd.batches.flatMap((batch) => batch.continuumDraws()) : []; },
    destroy() {
      dispose(true, true);
      flushRetired();
      // A pair that comes after this lays no town.
      activePort = null;
      for (const record of fatesOfTowns.values()) record.buffer.destroy();
      fatesOfTowns.clear();
      for (const rig of rigs.values()) { rig.palette.destroy(); rig.rest.destroy(); }
      rigs.clear();
      hull.destroy();
      moisture.destroy();
    },
  };
}
