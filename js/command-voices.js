// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Unified character-grounded Gemini 3.8 Flash TTS engine for ALL shipboard orders, crew acknowledgements,
// gunnery commands, masthead lookout hails, enemy vessel battle shouts, and coastal greetings.
// Uses the exact same `buildCharacterVoiceProfile` voice/accent/age/sex director as live NPC dialogue
// (js/facial-speech.js) so the player's customized/aging Captain, recruited First Mate, named deckhands,
// and foreign enemy captains all sound like who they actually are — with 0 ms AudioBuffer caching,
// Cloudflare R2 WAV cache alignment, non-blocking background pre-warming, and automatic offline fallback.
import { buildCharacterVoiceProfile } from './facial-speech.js';

// Canonical clean spoken lines (no legacy ElevenLabs `[shouts]` bracket tags).
export const CAPTAIN_ORDER_LINES = Object.freeze({
  full: 'Make full sail!',
  reduced: 'Reef the sails!',
  furl: 'Furl all sails!',
  weather: 'Shorten sail! Batten down the hatches!',
  watch: 'Resume the sea watch!',
  transfer: 'Hands to the yards! Transfer to leeward!',
  'drop-anchor': 'Let go the anchor!',
  'weigh-anchor': 'All hands, weigh anchor! Heave away!',
});

export const GUNNERY_COMMAND_LINES = Object.freeze({
  'captain-guns-prepare': 'Hands to the guns! Load round shot!',
  'captain-guns-fire-port': 'Port battery! Fire!',
  'captain-guns-fire-starboard': 'Starboard battery! Fire!',
  'captain-guns-lay-port-depress': 'Port battery, depress two degrees! Ready, steady on the roll!',
  'captain-guns-lay-port-point-blank': 'Port battery, quoins to point-blank! Ready, steady on the roll!',
  'captain-guns-lay-port-elev-2': 'Port battery, elevate two degrees! Ready, steady on the roll!',
  'captain-guns-lay-port-elev-5': 'Port battery, elevate five degrees! Ready, steady on the roll!',
  'captain-guns-lay-port-elev-8': 'Port battery, elevate eight degrees! Ready, steady on the roll!',
  'captain-guns-lay-starboard-depress': 'Starboard battery, depress two degrees! Ready, steady on the roll!',
  'captain-guns-lay-starboard-point-blank': 'Starboard battery, quoins to point-blank! Ready, steady on the roll!',
  'captain-guns-lay-starboard-elev-2': 'Starboard battery, elevate two degrees! Ready, steady on the roll!',
  'captain-guns-lay-starboard-elev-5': 'Starboard battery, elevate five degrees! Ready, steady on the roll!',
  'captain-guns-lay-starboard-elev-8': 'Starboard battery, elevate eight degrees! Ready, steady on the roll!',
  'captain-guns-give-fire': 'As she bears, give fire!',
  'captain-guns-cease': 'Cease fire!',
  'crew-guns-ready': 'Guns ready, Captain!',
});

export const CREW_ACK_LINES = Object.freeze({
  tomas: 'Aye, aye, Captain!',
  beatriz: 'Aye, Captain! Hands to it!',
  duarte: 'Aye, aye, Captain!',
  joao: 'Aye, Captain!',
  catarina: 'Aye, aye, Captain!',
  leonor: 'Aye, Captain!',
  rui: 'Aye, aye, Captain!',
  maria: 'Aye, Captain!',
  afonso: 'Aye, aye, Captain!',
  isabel: 'Aye, Captain!',
  pedro: 'Aye, aye, Captain!',
  ines: 'Aye, Captain!',
});

export const LOOKOUT_CALL_LINES = Object.freeze({
  'lookout-sail-ho': 'Sail ho! Strange sail on the horizon!',
  'lookout-land-ho': 'Land ho! Land on the bow!',
  'lookout-whale-ho': 'There she blows! Whale off the bow!',
});

export const INDIGENOUS_GREETING_SPEC = Object.freeze({
  'indigenous-taino': Object.freeze({
    text: 'Mabrika, guaribo! Guakia Baba, Taíno.',
    character: Object.freeze({ id: 'taino-greeter', name: 'Caonabo', sex: 'male', age: 36, role: 'coastal scout', tongue: 'taino', people: 'taino-greater-antilles', port: 'Borikén' }),
  }),
  'indigenous-kalinago': Object.freeze({
    text: 'Mabrika! Karifuna Waitukubuli, banaré!',
    character: Object.freeze({ id: 'kalinago-greeter', name: 'Waitukubuli Scout', sex: 'male', age: 34, role: 'coastal warrior', tongue: 'kalinago', people: 'kalinago-lesser-antilles', port: 'Waitukubuli' }),
  }),
  'indigenous-algonquian': Object.freeze({
    text: 'Wingapo, netop! Aquene!',
    character: Object.freeze({ id: 'algonquian-greeter', name: 'Samoset', sex: 'male', age: 38, role: 'coastal guide', tongue: 'algonquian', people: 'abenaki-algonquian', port: 'Pemaquid' }),
  }),
  'indigenous-tupinamba': Object.freeze({
    text: "Pa'i, kori! Iané retama, Tupinambá!",
    character: Object.freeze({ id: 'tupinamba-greeter', name: 'Cunhambebe', sex: 'male', age: 35, role: 'coastal scout', tongue: 'tupi', people: 'tupinamba-brazil-guiana', port: 'Guanabara' }),
  }),
  'indigenous-maya': Object.freeze({
    text: "Bix a beel! Ki'imak in óol, ko'ox!",
    character: Object.freeze({ id: 'maya-greeter', name: 'Ixchel', sex: 'female', age: 32, role: 'harbor keeper', tongue: 'maya', people: 'maya-mesoamerica-coast', port: 'Campeche' }),
  }),
});

// Grounded metadata for the 12 canonical deck crew identities when no C&C soul overrides them.
export const DEFAULT_CREW_PERSONAS = Object.freeze({
  ines: Object.freeze({ id: 'ines', name: 'Inês', sex: 'female', age: 34, role: 'Captain', nature: 'steady, commanding, calm under pressure' }),
  tomas: Object.freeze({ id: 'tomas', name: 'Tomás', sex: 'male', age: 42, role: 'first mate', nature: 'warm, seasoned, dependable' }),
  beatriz: Object.freeze({ id: 'beatriz', name: 'Beatriz', sex: 'female', age: 46, role: 'boatswain', nature: 'brisk, sharp, seasoned' }),
  duarte: Object.freeze({ id: 'duarte', name: 'Duarte', sex: 'male', age: 25, role: 'foremast hand', nature: 'rough, energetic, eager' }),
  joao: Object.freeze({ id: 'joao', name: 'João', sex: 'male', age: 22, role: 'mainmast hand', nature: 'clear, lively, agile' }),
  catarina: Object.freeze({ id: 'catarina', name: 'Catarina', sex: 'female', age: 24, role: 'mainmast hand', nature: 'clear, lively, resolute' }),
  leonor: Object.freeze({ id: 'leonor', name: 'Leonor', sex: 'female', age: 35, role: 'sailmaker', nature: 'measured, practical, steady' }),
  rui: Object.freeze({ id: 'rui', name: 'Rui', sex: 'male', age: 48, role: 'carpenter', nature: 'gravelly, stoic, weathered' }),
  maria: Object.freeze({ id: 'maria', name: 'Maria', sex: 'female', age: 23, role: 'lookout', nature: 'bright, keen-eyed, quick' }),
  afonso: Object.freeze({ id: 'afonso', name: 'Afonso', sex: 'male', age: 39, role: 'foredeck hand', nature: 'deep, steady, stalwart' }),
  isabel: Object.freeze({ id: 'isabel', name: 'Isabel', sex: 'female', age: 31, role: 'mizzen hand', nature: 'warm, matter-of-fact, composed' }),
  pedro: Object.freeze({ id: 'pedro', name: 'Pedro', sex: 'male', age: 37, role: 'helmsman', nature: 'precise, calm, watchful' }),
});

const COLORS_TO_TONGUE_PORT = Object.freeze({
  portugal: Object.freeze({ tongue: 'portuguese', port: 'Lisboa' }),
  spain: Object.freeze({ tongue: 'castilian', port: 'Sevilla' }),
  castile: Object.freeze({ tongue: 'castilian', port: 'Cádiz' }),
  england: Object.freeze({ tongue: 'english', port: 'Plymouth' }),
  britain: Object.freeze({ tongue: 'english', port: 'Portsmouth' }),
  scotland: Object.freeze({ tongue: 'scots', port: 'Leith' }),
  france: Object.freeze({ tongue: 'french', port: 'La Rochelle' }),
  netherlands: Object.freeze({ tongue: 'dutch', port: 'Amsterdam' }),
  holland: Object.freeze({ tongue: 'dutch', port: 'Rotterdam' }),
  venice: Object.freeze({ tongue: 'venetian', port: 'Venezia' }),
  genoa: Object.freeze({ tongue: 'genoese', port: 'Genova' }),
  ottoman: Object.freeze({ tongue: 'ottoman', port: 'İstanbul' }),
  barbary: Object.freeze({ tongue: 'arabic', port: 'Salé' }),
  morocco: Object.freeze({ tongue: 'arabic', port: 'Salé' }),
  'arab-dhow': Object.freeze({ tongue: 'arabic', port: 'Hormuz' }),
  oman: Object.freeze({ tongue: 'arabic', port: 'Muscat' }),
  swahili: Object.freeze({ tongue: 'swahili', port: 'Kilwa' }),
  gujarat: Object.freeze({ tongue: 'malabar', port: 'Calicut' }),
  malabar: Object.freeze({ tongue: 'malabar', port: 'Calicut' }),
  aceh: Object.freeze({ tongue: 'malay', port: 'Malacca' }),
  malay: Object.freeze({ tongue: 'malay', port: 'Malacca' }),
  'ming-japan': Object.freeze({ tongue: 'mandarin', port: 'Quanzhou' }),
  ming: Object.freeze({ tongue: 'mandarin', port: 'Quanzhou' }),
  japan: Object.freeze({ tongue: 'japanese', port: 'Nagasaki' }),
  hanseatic: Object.freeze({ tongue: 'german', port: 'Lübeck' }),
  'jolly-roger': Object.freeze({ tongue: 'english', port: 'Port Royal' }),
  'blood-flag': Object.freeze({ tongue: 'english', port: 'Tortuga' }),
});

const ENEMY_LINES_BY_TONGUE = Object.freeze({
  castilian: Object.freeze({
    fire: '¡Fuego! ¡Descargad la batería!',
    boarding: '¡Al abordaje! ¡Tomad la cubierta!',
    surrender: '¡Arriad la bandera! ¡Nos rendimos, cuartel!',
  }),
  portuguese: Object.freeze({
    fire: 'Fogo! Descarregai a bateria!',
    boarding: 'À abordagem! Tomai o convés!',
    surrender: 'Arriai a bandeira! Rendemo-nos!',
  }),
  french: Object.freeze({
    fire: 'Feu! Lâchez la bordée!',
    boarding: "À l'abordage! Prenez le pont!",
    surrender: 'Amenez le pavillon! Quartier!',
  }),
  dutch: Object.freeze({
    fire: 'Vuur! Geef de volle laag!',
    boarding: 'Enteren! Aan boord!',
    surrender: 'Strijk de vlag! Kwartier!',
  }),
  venetian: Object.freeze({
    fire: 'Fuoco! Scaricate la bordata!',
    boarding: "All'arrembaggio! Sul ponte!",
    surrender: 'Ammainate la bandiera! Ci arrendiamo!',
  }),
  genoese: Object.freeze({
    fire: 'Fuoco! Scaricate la bordata!',
    boarding: "All'arrembaggio!",
    surrender: 'Ammainate la bandiera! Ci arrendiamo!',
  }),
  english: Object.freeze({
    fire: 'Broadside! Give them fire!',
    boarding: 'Boarders away! Take her deck!',
    surrender: 'Strike the colors! Quarter!',
  }),
  scots: Object.freeze({
    fire: 'Broadside! Give them fire!',
    boarding: 'Boarders away! Take her!',
    surrender: 'Strike the colors! Quarter!',
  }),
  german: Object.freeze({
    fire: 'Feuer! Gebt die Breitseite!',
    boarding: 'Entern! An Deck!',
    surrender: 'Streicht die Flagge! Gnade!',
  }),
  ottoman: Object.freeze({
    fire: 'Ateş! Topları boşaltın!',
    boarding: 'Bordaya! Güverteyi alın!',
    surrender: 'Sancağı indirin! Aman dileriz!',
  }),
  arabic: Object.freeze({
    fire: 'Atliqu al-madafi! Nar!',
    boarding: 'Ila al-iqtiham! Fawk al-sath!',
    surrender: 'Anzilu al-raya! Al-aman!',
  }),
  swahili: Object.freeze({
    fire: 'Piga mizinga! Moto!',
    boarding: 'Pandeni merikebu! Shambulieni!',
    surrender: 'Shusheni bendera! Tunaomba amani!',
  }),
  malabar: Object.freeze({
    fire: 'Pīranki veykkuka! Tī!',
    boarding: 'Kappalil kayaruka!',
    surrender: 'Kodi tāzhttuka! Abhayam!',
  }),
  malay: Object.freeze({
    fire: 'Tembak meriam! Lepaskan api!',
    boarding: 'Naik ke geladak! Serang!',
    surrender: 'Turunkan panji! Kami menyerah!',
  }),
  mandarin: Object.freeze({
    fire: 'Fàng pào! Kāi huǒ!',
    boarding: 'Shàng chuán! Duó jiǎbǎn!',
    surrender: 'Xià qí! Wǒmen tóuxiáng!',
  }),
  japanese: Object.freeze({
    fire: 'Hōgeki seyo! Uchikate!',
    boarding: 'Norikome! Kanpan wo ubae!',
    surrender: 'Hata wo orose! Kōsan itasu!',
  }),
});

export function isCommandVoiceClip(id) {
  return typeof id === 'string' && /^(captain-|crew-|lookout-|enemy-|indigenous-)/.test(id);
}

export function resolveShipTongueAndPort(boat = null, worldContext = {}) {
  const rawColor = String(boat?.battleColors || boat?.colors || '').trim().toLowerCase();
  const colorKey = rawColor === 'surrender'
    ? String(boat?.previousColors || '').trim().toLowerCase()
    : rawColor;
  if (colorKey && COLORS_TO_TONGUE_PORT[colorKey]) return COLORS_TO_TONGUE_PORT[colorKey];
  if (boat?.modelId === 'taino-canoe' || boat?.indigenousAttire) {
    return { tongue: 'taino', port: worldContext?.homePort || 'Borikén' };
  }
  const port = String(worldContext?.homePort || worldContext?.town?.name || worldContext?.now?.voyage?.from || 'Lisboa').trim();
  const realm = String(worldContext?.now?.realm?.name || worldContext?.now?.realm?.crown || '').toLowerCase();
  if (/castil|spain|arag/i.test(realm)) return { tongue: 'castilian', port: port || 'Sevilla' };
  if (/engl/i.test(realm)) return { tongue: 'english', port: port || 'Plymouth' };
  if (/scot/i.test(realm)) return { tongue: 'scots', port: port || 'Leith' };
  if (/fran/i.test(realm)) return { tongue: 'french', port: port || 'La Rochelle' };
  if (/dutch|nether|flanders/i.test(realm)) return { tongue: 'dutch', port: port || 'Amsterdam' };
  if (/venet|venic/i.test(realm)) return { tongue: 'venetian', port: port || 'Venezia' };
  return { tongue: 'portuguese', port: port || 'Lisboa' };
}

function resolveCaptainCharacter(voiceCtx = {}) {
  const cap = voiceCtx.captain ?? null;
  const { tongue: shipTongue, port: shipPort } = resolveShipTongueAndPort(voiceCtx.boat, voiceCtx.worldContext);
  const ancestry = String(cap?.ancestry ?? '').toLowerCase();
  let tongue = cap?.tongue || shipTongue;
  if (!cap?.tongue && ancestry === 'caribbean') tongue = 'taino';
  else if (!cap?.tongue && ancestry === 'north-african') tongue = 'arabic';
  else if (!cap?.tongue && ancestry === 'atlantic' && shipTongue === 'portuguese') tongue = 'english';
  return {
    id: cap?.id || `captain-${cap?.name || 'player'}-${cap?.sex || 'male'}`,
    name: cap?.name || 'Captain',
    sex: cap?.sex || 'male',
    age: Number.isFinite(cap?.age) ? Math.round(cap.age) : 28,
    role: 'ship captain',
    port: cap?.port || shipPort,
    tongue,
    nature: cap?.nature || 'commanding, resolute',
  };
}

function resolveCrewCharacter(crewId, voiceCtx = {}) {
  const { tongue: shipTongue, port: shipPort } = resolveShipTongueAndPort(voiceCtx.boat, voiceCtx.worldContext);
  const firstMate = voiceCtx.firstMate ?? null;
  const roster = Array.isArray(voiceCtx.crew) ? voiceCtx.crew : [];
  // Whenever the First Mate responds (`tomas` slot or `guns-ready`), honor the recruited C&C First Mate's real persona!
  if ((crewId === 'tomas' || crewId === 'mate') && firstMate) {
    return {
      id: firstMate.id ?? 'first-mate',
      name: firstMate.name || 'First Mate',
      sex: firstMate.sex || 'male',
      age: Number.isFinite(firstMate.age) ? Math.round(firstMate.age) : 34,
      role: firstMate.role || 'first mate',
      port: firstMate.port || shipPort,
      tongue: firstMate.tongue || firstMate.motherTongue || undefined,
      about: firstMate.about,
      nature: firstMate.about?.nature || firstMate.nature || 'steady, capable first mate',
      skills: firstMate.skills,
    };
  }
  const live = roster.find((s) => s && s.role !== 'Captain' && (
    s.id === crewId ||
    s.identityId === crewId ||
    ((crewId === 'lookout' || crewId === 'maria') && /lookout/i.test(String(s.role ?? '')))
  ));
  const fallback = DEFAULT_CREW_PERSONAS[crewId] ?? DEFAULT_CREW_PERSONAS.beatriz;
  const age = Number.isFinite(live?.age) ? Math.round(live.age) : fallback.age;
  return {
    id: live?.id || fallback.id,
    name: live?.name || fallback.name,
    sex: live?.sex || fallback.sex,
    age,
    role: live?.role || fallback.role,
    port: live?.port || shipPort,
    tongue: live?.tongue || shipTongue,
    nature: live?.about?.nature || fallback.nature,
    skills: live?.skills,
  };
}

function resolveEnemyCharacter(extra = {}, voiceCtx = {}) {
  const boat = extra.boat ?? null;
  const { tongue, port } = resolveShipTongueAndPort(boat, voiceCtx.worldContext);
  const shipKey = String(boat?.shipName || boat?.id || boat?.colors || 'enemy-vessel');
  return {
    tongue,
    character: {
      id: `enemy-captain-${shipKey}`,
      name: `Captain of ${boat?.shipName || 'Enemy Vessel'}`,
      sex: 'male',
      age: 41,
      role: 'rival warship captain',
      port,
      tongue,
      nature: 'fierce, weathered, hardened naval commander',
    },
  };
}

/**
 * Resolves any spoken game vocal clip ID (`captain-*`, `crew-*`, `lookout-*`, `enemy-*`, `indigenous-*`)
 * into a complete character-grounded Gemini 3.8 Flash TTS request `{ text, voice, style, profile, character, speakerRole, crewId }`.
 */
export function resolveCommandVoiceSpec(id, voiceCtx = {}, extra = {}) {
  if (!isCommandVoiceClip(id)) return null;
  const worldContext = voiceCtx.worldContext ?? {};
  const stormWind = Number(voiceCtx.windSpeed ?? 6) >= 13 || Number(voiceCtx.weather?.intensity ?? 0) >= 0.45;
  const windPhrase = stormWind ? 'shouting over howling gale wind' : 'calling crisply across the open deck';

  // 1. Captain sailing & anchor orders
  if (id.startsWith('captain-') && !id.startsWith('captain-guns-')) {
    const orderId = id.slice('captain-'.length);
    const text = CAPTAIN_ORDER_LINES[orderId];
    if (!text) return null;
    const character = resolveCaptainCharacter(voiceCtx);
    const deliveryStyle = orderId === 'weather'
      ? `urgent order, ${windPhrase}, sharp projection`
      : `crisp sea officer command, ${windPhrase}, dry voice`;
    const profile = buildCharacterVoiceProfile(character, worldContext, { deliveryStyle });
    return { id, text, voice: profile.voice, style: profile.style, profile, character, speakerRole: 'captain', crewId: 'captain', slotId: 'captain', isFirstMate: false };
  }

  // 2. Captain gunnery & gun-laying commands
  if (id.startsWith('captain-guns-')) {
    const text = GUNNERY_COMMAND_LINES[id];
    if (!text) return null;
    const character = resolveCaptainCharacter(voiceCtx);
    const urgentFire = id.includes('fire') || id === 'captain-guns-prepare';
    const deliveryStyle = urgentFire
      ? `urgent battle shout, ${windPhrase}, fierce projection`
      : `disciplined gunnery command, ${windPhrase}, steady cadence`;
    const profile = buildCharacterVoiceProfile(character, worldContext, { deliveryStyle });
    return { id, text, voice: profile.voice, style: profile.style, profile, character, speakerRole: 'captain', crewId: 'captain', slotId: 'captain', isFirstMate: false };
  }

  // 3. Gun-crew readiness shout ("Guns ready, Captain!")
  if (id === 'crew-guns-ready') {
    const text = GUNNERY_COMMAND_LINES[id];
    const hasMate = Boolean(voiceCtx.firstMate);
    const character = hasMate
      ? resolveCrewCharacter('tomas', voiceCtx)
      : resolveCrewCharacter('beatriz', voiceCtx);
    const deliveryStyle = `loud battle report, ${windPhrase}, eager discipline`;
    const profile = buildCharacterVoiceProfile(character, worldContext, { deliveryStyle });
    return { id, text, voice: profile.voice, style: profile.style, profile, character, speakerRole: 'crew', crewId: character.id, slotId: hasMate ? 'tomas' : 'beatriz', isFirstMate: hasMate };
  }

  // 4. Named crew order acknowledgement ("Aye, aye, Captain!")
  if (id.startsWith('crew-')) {
    const crewId = id.slice('crew-'.length);
    const text = CREW_ACK_LINES[crewId] ?? 'Aye, aye, Captain!';
    const character = resolveCrewCharacter(crewId, voiceCtx);
    const deliveryStyle = `brisk sailor reply, ${windPhrase}, crisp loyal cadence`;
    const profile = buildCharacterVoiceProfile(character, worldContext, { deliveryStyle });
    return { id, text, voice: profile.voice, style: profile.style, profile, character, speakerRole: 'crew', crewId: character.id, slotId: crewId, isFirstMate: crewId === 'tomas' && Boolean(voiceCtx.firstMate) };
  }

  // 5. Masthead lookout sightings ("Sail ho!", "Land ho!", "There she blows!")
  if (id.startsWith('lookout-')) {
    const text = LOOKOUT_CALL_LINES[id];
    if (!text) return null;
    const character = resolveCrewCharacter('maria', voiceCtx);
    const deliveryStyle = 'loud carrying masthead hail from aloft, bright urgent call';
    const profile = buildCharacterVoiceProfile(character, worldContext, { deliveryStyle });
    return { id, text, voice: profile.voice, style: profile.style, profile, character, speakerRole: 'lookout', crewId: character.id, slotId: 'maria', isFirstMate: false };
  }

  // 6. Enemy vessel commands grounded in that ship's actual flag/nationality
  if (id.startsWith('enemy-')) {
    const { tongue, character } = resolveEnemyCharacter(extra, voiceCtx);
    const lines = ENEMY_LINES_BY_TONGUE[tongue] ?? ENEMY_LINES_BY_TONGUE.castilian;
    const action = id === 'enemy-boarding-cry' ? 'boarding' : id === 'enemy-surrender-cry' ? 'surrender' : 'fire';
    const text = lines[action];
    const deliveryStyle = action === 'surrender'
      ? 'desperate battle shout across open water, urgent plea for quarter'
      : 'fierce loud battle command shouted across open water';
    const profile = buildCharacterVoiceProfile(character, worldContext, { deliveryStyle });
    return { id, text, voice: profile.voice, style: profile.style, profile, character, speakerRole: 'enemy', crewId: character.id, slotId: 'enemy', isFirstMate: false };
  }

  // 7. Indigenous shore greetings grounded in local coastal culture & tongue
  if (id.startsWith('indigenous-')) {
    const spec = INDIGENOUS_GREETING_SPEC[id] ?? INDIGENOUS_GREETING_SPEC['indigenous-taino'];
    const deliveryStyle = 'warm carrying coastal greeting called across calm harbor air';
    const profile = buildCharacterVoiceProfile(spec.character, worldContext, { deliveryStyle });
    return { id, text: spec.text, voice: profile.voice, style: profile.style, profile, character: spec.character, speakerRole: 'indigenous', crewId: spec.character.id, slotId: id, isFirstMate: false };
  }

  return null;
}

const COMMAND_TTS_UNAVAILABLE_ENDPOINTS = new Set();
const MAX_CACHED_BUFFERS = 96;

/**
 * Runtime Gemini 3.8 Flash TTS cache + background pre-warmer shared by `createSceneAudio`.
 * - 0 ms synchronous playback when an AudioBuffer is already decoded in memory.
 * - Matches `/api/tts` SHA-256 R2 cache key so repeated commands cost $0 across sessions.
 * - Automatically detects offline/`file://`/unavailable endpoints and lets `sceneAudio` fall back
 *   to bundled MP3s without errors or console spam.
 */
export function createCommandVoiceEngine({
  endpoint = './api/tts',
  fetchFn = typeof fetch === 'function' ? fetch.bind(globalThis) : null,
  enabled = null,
  getContext = () => null,
  getVoiceContext = () => ({}),
} = {}) {
  // Default ON in real http(s) browser sessions; default OFF in headless Node mocks (unless explicitly enabled) or file://.
  const autoEnabled = typeof location !== 'undefined' && (location.protocol === 'http:' || location.protocol === 'https:');
  const active = enabled === null ? autoEnabled : Boolean(enabled);
  const isDefaultFetch = typeof globalThis.fetch === 'function' && fetchFn === globalThis.fetch;

  let unavailable = false;
  const decodedCache = new Map(); // cacheKey -> AudioBuffer
  const inFlight = new Map();     // cacheKey -> Promise<AudioBuffer|null>
  const warmQueue = [];
  let warming = false;
  let lastCaptainKey = '';

  const isUsable = () => active && !unavailable && Boolean(fetchFn) && !(isDefaultFetch && COMMAND_TTS_UNAVAILABLE_ENDPOINTS.has(endpoint));
  const keyOf = (spec) => `${spec.voice}|${spec.style}|${spec.text}`;

  function touchCache(key, buffer) {
    if (decodedCache.has(key)) decodedCache.delete(key);
    decodedCache.set(key, buffer);
    while (decodedCache.size > MAX_CACHED_BUFFERS) {
      const oldest = decodedCache.keys().next().value;
      if (oldest !== undefined) decodedCache.delete(oldest);
      else break;
    }
  }

  function resolve(id, extra = {}) {
    if (!isUsable()) return null;
    const voiceCtx = getVoiceContext?.() ?? {};
    const spec = resolveCommandVoiceSpec(id, voiceCtx, extra);
    if (!spec) return null;
    const key = keyOf(spec);
    return { spec, key, buffer: decodedCache.get(key) ?? null };
  }

  async function fetchAndDecode(spec, key) {
    if (!isUsable()) return null;
    if (decodedCache.has(key)) return decodedCache.get(key);
    if (inFlight.has(key)) return inFlight.get(key);
    const job = (async () => {
      try {
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: spec.text, voice: spec.voice, style: spec.style }),
        });
        if (!res.ok) {
          if (res.status === 404 || res.status === 503) {
            unavailable = true;
            if (isDefaultFetch) COMMAND_TTS_UNAVAILABLE_ENDPOINTS.add(endpoint);
          }
          return null;
        }
        const ct = String(res.headers?.get?.('content-type') ?? '').toLowerCase();
        if (ct && !ct.includes('audio/') && !ct.includes('octet-stream')) {
          // Guard against HTML/text static-host responses or mock text fetchers
          unavailable = true;
          if (isDefaultFetch) COMMAND_TTS_UNAVAILABLE_ENDPOINTS.add(endpoint);
          return null;
        }
        const ctx = getContext?.();
        if (!ctx || typeof ctx.decodeAudioData !== 'function') return null;
        const wavBytes = await res.arrayBuffer();
        if (!wavBytes || wavBytes.byteLength < 64) return null;
        const buffer = await ctx.decodeAudioData(wavBytes.slice(0));
        if (!buffer || !(buffer.duration > 0)) return null;
        touchCache(key, buffer);
        return buffer;
      } catch {
        return null;
      } finally {
        inFlight.delete(key);
      }
    })();
    inFlight.set(key, job);
    return job;
  }

  async function pumpWarmQueue() {
    if (warming || !isUsable()) return;
    warming = true;
    try {
      while (warmQueue.length && isUsable()) {
        const ctx = getContext?.();
        if (!ctx) break;
        const item = warmQueue.shift();
        const resolved = resolve(item.id, item.extra);
        if (!resolved || resolved.buffer) continue;
        await fetchAndDecode(resolved.spec, resolved.key);
      }
    } finally {
      warming = false;
    }
  }

  function warmIds(ids, extra = {}) {
    if (!isUsable() || !Array.isArray(ids)) return;
    for (const id of ids) {
      if (!isCommandVoiceClip(id)) continue;
      if (warmQueue.some((w) => w.id === id)) continue;
      warmQueue.push({ id, extra });
    }
    pumpWarmQueue();
  }

  const ageBand = (age) => (age < 14 ? 'child' : age < 20 ? 'youth' : age >= 60 ? 'elder' : age >= 46 ? 'mature' : 'adult');
  function profileKeyOf(ctx = {}) {
    const cap = resolveCaptainCharacter(ctx);
    const mate = ctx.firstMate;
    return `${cap.name}|${cap.sex}|${ageBand(cap.age)}|${cap.tongue}|${mate?.id ?? ''}|${mate?.name ?? ''}|${mate?.sex ?? ''}|${ageBand(mate?.age ?? 34)}`;
  }

  function warmEssential() {
    const ctx = getVoiceContext?.() ?? {};
    lastCaptainKey = profileKeyOf(ctx);
    warmIds(['captain-full', 'captain-reduced', 'captain-furl', 'captain-drop-anchor', 'crew-tomas', 'crew-beatriz', 'crew-duarte']);
  }

  function warmBattle() {
    warmIds(['captain-guns-prepare', 'captain-guns-fire-port', 'captain-guns-fire-starboard', 'captain-guns-give-fire', 'captain-guns-cease', 'crew-guns-ready']);
  }

  function onProfileChanged() {
    if (!isUsable()) return;
    const ctx = getVoiceContext?.() ?? {};
    const nextKey = profileKeyOf(ctx);
    if (nextKey === lastCaptainKey) return;
    lastCaptainKey = nextKey;
    warmQueue.length = 0;
    warmEssential();
  }

  return {
    get active() { return isUsable(); },
    get cacheSize() { return decodedCache.size; },
    resolve,
    fetchAndDecode,
    warmIds,
    warmEssential,
    warmBattle,
    onProfileChanged,
    resetUnavailable() { unavailable = false; COMMAND_TTS_UNAVAILABLE_ENDPOINTS.delete(endpoint); },
  };
}
