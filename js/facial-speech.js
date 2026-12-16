// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Character-grounded Gemini 3.8 Flash TTS voice & accent director, sentiment & micro-expression classifier,
// and real-time 60 fps WebAudio acoustic viseme + eyebrow prosody + cheek-tension eye-squint driver.
// Feeds the unified GPU facial rig (`setCrewFaceState` in js/crew-continuum-draw.js -> crewContinuumStand).

export const TTS_ALLOWED_VOICES = Object.freeze([
  'Charon', 'Orus', 'Fenrir', 'Iapetus', 'Algieba', 'Puck', 'Achird', 'Umbriel',
  'Aoede', 'Kore', 'Gacrux', 'Zephyr', 'Leda', 'Vindemiatrix', 'Despina', 'Callirrhoe',
]);

const MALE_MATURE_VOICES = Object.freeze(['Charon', 'Orus', 'Fenrir', 'Iapetus']);
const MALE_YOUNG_VOICES = Object.freeze(['Puck', 'Achird', 'Algieba']);
const FEMALE_MATURE_VOICES = Object.freeze(['Aoede', 'Kore', 'Gacrux', 'Vindemiatrix']);
const FEMALE_YOUNG_VOICES = Object.freeze(['Zephyr', 'Leda', 'Despina', 'Callirrhoe']);

const TONGUE_ACCENT_PROFILES = Object.freeze({
  portuguese: {
    tongue: 'European Portuguese',
    accent: 'natural, grounded Iberian Portuguese accent',
    vocalCues: 'clearly audible European (Lisbon) Portuguese accent when speaking English — soft palatalized "sh" on final -s, reduced unstressed vowels, lightly tapped r, and authentic Lisbon European cadence (never flat American, British, or Brazilian)',
    phrases: 'Bom dia, Senhor, Ora bem, Pois é, Com licença, Deus o guarde',
  },
  iberian: {
    tongue: 'Castilian Spanish',
    accent: 'natural, grounded Iberian Spanish accent',
    vocalCues: 'clearly audible Castilian/Andalusian Spanish accent when speaking English — pure crisp vowels, lightly rolled or tapped r, and lively southern Iberian cadence (never flat American English)',
    phrases: 'Buenos días, Capitán, Por Dios, Vaya, Con permiso',
  },
  spanish: {
    tongue: 'Castilian Spanish',
    accent: 'natural, grounded Iberian Spanish accent',
    vocalCues: 'clearly audible Castilian/Andalusian Spanish accent when speaking English — pure crisp vowels, lightly rolled or tapped r, and lively southern Iberian cadence (never flat American English)',
    phrases: 'Buenos días, Capitán, Por Dios, Vaya, Con permiso',
  },
  castilian: {
    tongue: 'Castilian Spanish',
    accent: 'natural, grounded Iberian Spanish accent',
    vocalCues: 'clearly audible Castilian Spanish accent when speaking English — pure crisp vowels, tapped r, and measured Iberian cadence (never flat American English)',
    phrases: 'Buenos días, Capitán, Con permiso, Vaya con Dios',
  },
  english: {
    tongue: '16th-century maritime English',
    accent: 'grounded West Country English seafaring accent',
    vocalCues: 'clearly audible West Country English seafaring accent — burred rhotic r, warm maritime cadence, never modern General American',
    phrases: 'Good morrow, Captain, Aye, Fair winds',
  },
  scots: {
    tongue: 'Scots',
    accent: 'natural, authentic Scottish coastal accent',
    vocalCues: 'clearly audible Scottish coastal accent — rolled r, crisp northern vowels, and steady Scottish lilt (never flat American English)',
    phrases: 'Aye, Captain, Guid day, Bide a wee',
  },
  scottish: {
    tongue: 'Scots',
    accent: 'natural, authentic Scottish coastal accent',
    vocalCues: 'clearly audible Scottish coastal accent — rolled r, crisp northern vowels, and steady Scottish lilt (never flat American English)',
    phrases: 'Aye, Captain, Guid day, Bide a wee',
  },
  french: {
    tongue: 'Atlantic French',
    accent: 'believable Atlantic French mariner accent',
    vocalCues: 'clearly audible Atlantic French accent when speaking English — soft French r, light vowel colouring, and melodic French phrasing (never flat American English)',
    phrases: 'Bonjour, Capitaine, Eh bien, Pardonnez-moi',
  },
  breton: {
    tongue: 'Breton and French',
    accent: 'grounded Breton-French coastal accent',
    vocalCues: 'clearly audible Breton-French coastal accent when speaking English — grounded Atlantic French cadence and crisp consonants (never flat American English)',
    phrases: 'Bonjour, Capitaine, Kenavo, Eh bien',
  },
  norman: {
    tongue: 'Norman French',
    accent: 'grounded Norman French coastal accent',
    vocalCues: 'clearly audible Norman French coastal accent when speaking English — soft French r and maritime northern French rhythm',
    phrases: 'Bonjour, Capitaine, Eh bien',
  },
  dutch: {
    tongue: 'Dutch',
    accent: 'natural Low Countries Dutch accent',
    vocalCues: 'clearly audible Low Countries Dutch accent when speaking English — crisp consonants, rounded vowels, and steady northern cadence (never flat American English)',
    phrases: 'Goedendag, Kapitein, Welnu, Jazeker',
  },
  flemish: {
    tongue: 'Flemish',
    accent: 'natural Flemish Low Countries accent',
    vocalCues: 'clearly audible Flemish Low Countries accent when speaking English — warm rounded vowels and measured Flanders cadence',
    phrases: 'Goedendag, Kapitein, Welnu',
  },
  italian: {
    tongue: 'Italian',
    accent: 'warm Mediterranean Italian accent',
    vocalCues: 'clearly audible Mediterranean Italian accent when speaking English — open pure vowels, lightly rolled r, and expressive phrasing (never flat American English)',
    phrases: 'Buongiorno, Capitano, Ebbene, Per favore',
  },
  venetian: {
    tongue: 'Venetian Italian',
    accent: 'warm Venetian Italian accent',
    vocalCues: 'clearly audible Venetian Italian accent when speaking English — open melodic vowels, lightly rolled r, and Adriatic maritime flair',
    phrases: 'Buongiorno, Capitano, Ciao, Ebbene',
  },
  genoese: {
    tongue: 'Genoese Italian',
    accent: 'grounded Genoese Italian accent',
    vocalCues: 'clearly audible Genoese Italian accent when speaking English — crisp Ligurian phrasing and lightly rolled r',
    phrases: 'Buongiorno, Capitano, Ebbene',
  },
  german: {
    tongue: 'Low German',
    accent: 'grounded northern Hanseatic German accent',
    vocalCues: 'clearly audible northern Hanseatic German accent when speaking English — crisp consonants, clear vowels, and steady cadence (never flat American English)',
    phrases: 'Guten Tag, Kapitän, Nun gut',
  },
  arabic: {
    tongue: 'Maghrebi Arabic',
    accent: 'dignified North African Arabic accent',
    vocalCues: 'clearly audible dignified Maghrebi Arabic accent when speaking English — crisp consonants, resonant vowels, and measured North African cadence',
    phrases: 'Salam, Captain, Marhaba',
  },
  berber: {
    tongue: 'Amazigh and Maghrebi Arabic',
    accent: 'dignified North African coastal accent',
    vocalCues: 'clearly audible dignified North African coastal accent when speaking English — resonant consonants and poised cadence',
    phrases: 'Salam, Captain',
  },
  iroquoian: { tongue: 'Iroquoian', accent: 'calm, measured St. Lawrence woodland cadence with subtle second-language accent', vocalCues: 'calm, unhurried St. Lawrence woodland cadence with a subtle, respectful second-language accent' },
  massachusett: { tongue: 'Algonquian', accent: 'calm, measured Eastern Woodlands Algonquian cadence with subtle second-language accent', vocalCues: 'calm, measured Eastern Woodlands cadence with a subtle, respectful second-language accent' },
  algonquian: { tongue: 'Algonquian', accent: 'calm, measured Eastern Woodlands Algonquian cadence with subtle second-language accent', vocalCues: 'calm, measured Eastern Woodlands cadence with a subtle, respectful second-language accent' },
  lenape: { tongue: 'Lenape Algonquian', accent: 'steady, deliberate Mid-Atlantic woodland cadence with subtle second-language accent', vocalCues: 'steady, deliberate Mid-Atlantic woodland cadence with a subtle, respectful second-language accent' },
  powhatan: { tongue: 'Powhatan Algonquian', accent: 'steady, deliberate Chesapeake woodland cadence with subtle second-language accent', vocalCues: 'steady, deliberate Chesapeake woodland cadence with a subtle, respectful second-language accent' },
  taino: { tongue: 'Taíno Arawak', accent: 'warm, rhythmic Caribbean Taíno cadence with gentle second-language accent', vocalCues: 'warm, rhythmic Caribbean island cadence with a gentle, respectful second-language accent' },
  kalinago: { tongue: 'Kalinago Carib', accent: 'resonant, rhythmic Lesser Antilles island cadence', vocalCues: 'resonant, rhythmic Lesser Antilles island cadence with a grounded second-language accent' },
  maya: { tongue: 'Yucatec Maya', accent: 'poised, measured Mesoamerican Mayan cadence', vocalCues: 'poised, measured Mesoamerican cadence with a subtle, grounded second-language accent' },
  tupi: { tongue: 'Tupinambá', accent: 'warm, resonant Brazilian coastal Tupí cadence', vocalCues: 'warm, resonant Brazilian coastal cadence with a subtle, grounded second-language accent' },
  quechua: { tongue: 'Quechua', accent: 'steady, resonant Andean coastal cadence', vocalCues: 'steady, resonant Andean cadence with a subtle, grounded second-language accent' },
});

const CULTURE_TO_TONGUE = Object.freeze({
  'abenaki-algonquian': 'algonquian',
  'mid-atlantic-algonquian': 'lenape',
  'florida-gulf-chiefdoms': 'taino',
  'taino-greater-antilles': 'taino',
  'kalinago-lesser-antilles': 'kalinago',
  'maya-mesoamerica-coast': 'maya',
  'tierra-firme-carib-arawak': 'taino',
  'tupinamba-brazil-guiana': 'tupi',
  'pacific-indigenous-coast': 'quechua',
});

const PORT_TO_TONGUE = Object.freeze([
  [/lisbo|lisbon|cacilhas|almada|bel[eé]m|sintra|cascais|porto|set[uú]bal|faro|lagos|sines|tavira|coimbra|aveiro|viana|madeira|funchal|azores|a[cç]ores|angra|ceuta|goa|bahia|salvador|pernambuco/i, 'portuguese'],
  [/sevill|c[aá]diz|sanl[uú]car|palos|huelva|coru[nñ]a|bilbao|habana|havana|santo domingo|veracruz|cartagena|panam[aá]|lima|callao|canar/i, 'iberian'],
  [/edinburgh|leith|aberdeen|dundee|glasgow|orkney|shetland|scot/i, 'scots'],
  [/london|bristol|plymouth|southampton|portsmouth|dover|exeter|dartmouth|pemaquid|boston|jamestown|roanoke/i, 'english'],
  [/rochelle|bordeaux|dieppe|saint-malo|st\.?\s*malo|rouen|honfleur|nantes|brest|calais|marseille|quebec|stadacona|tadoussac/i, 'french'],
  [/antwerp|amsterdam|middelburg|rotterdam|flushing|vlissingen|dordrecht|haarlem/i, 'dutch'],
  [/venice|venezia|genoa|genova|naples|napoli|livorno|palermo|messina/i, 'italian'],
  [/hamburg|l[uü]beck|danzig|gdansk|bremen|rostock/i, 'german'],
  [/tangier|fez|algiers|tunis|sal[eé]|or[aá]n|tripoli/i, 'arabic'],
]);

function hashString32(str) {
  let h = 2166136261 >>> 0;
  const s = String(str ?? '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function normalizeSex(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'f' || s === 'female' || s === 'woman') return 'female';
  return 'male';
}

export function resolveMotherTongue(character = {}, worldContext = {}) {
  const direct = String(character.tongue ?? character.motherTongue ?? '').trim().toLowerCase();
  if (direct && TONGUE_ACCENT_PROFILES[direct]) return direct;
  const culture = String(character.people ?? character.cultureId ?? '').trim().toLowerCase();
  if (culture && CULTURE_TO_TONGUE[culture]) return CULTURE_TO_TONGUE[culture];
  const townTongue = String(worldContext.town?.tongue ?? worldContext.homeTongue ?? '').trim().toLowerCase();
  // Match if character's home port matches the town or no home port is recorded yet
  const portName = String(character.port ?? worldContext.homePort ?? worldContext.town?.name ?? worldContext.now?.voyage?.from ?? '').trim();
  if (portName) {
    for (const [re, tongue] of PORT_TO_TONGUE) {
      if (re.test(portName)) return tongue;
    }
  }
  if (townTongue) {
    for (const key of Object.keys(TONGUE_ACCENT_PROFILES)) {
      if (townTongue.includes(key)) return key;
    }
  }
  const realm = String(worldContext.now?.realm?.name ?? worldContext.now?.realm?.crown ?? '').trim().toLowerCase();
  if (/portug/i.test(realm)) return 'portuguese';
  if (/castil|spain|arag[oó]n|espa[nñ]/i.test(realm)) return 'iberian';
  if (/scot/i.test(realm)) return 'scots';
  if (/engl/i.test(realm)) return 'english';
  if (/fran/i.test(realm)) return 'french';
  if (/dutch|nether|flanders|burgund/i.test(realm)) return 'dutch';
  return 'portuguese';
}

/**
 * Classifies an observation or spoken line into facial expression targets, cheek-tension eye-squint,
 * brow inflection, and concise vocal delivery cues for Gemini 3.8 Flash TTS.
 */
export function classifySpeechEmotion(text, context = {}) {
  const s = String(text ?? '').trim();
  const low = s.toLowerCase();
  const hasQuestion = /\?/.test(s);
  const graveScore =
    (/\b(pestilence|plague|siege|besieged|starv|hunger|worry|must fill|must victual|in irons|no berth|too much way|restless|riot|storm|gale|squall|leak|shoal|reef|danger|warn|enemy|broadside|dead|fallen|wounded|empty|cannot say|no word|sunk|sinking)\b/i.test(low) ? 1.0 : 0) +
    (/\b(caution|careful|grim|ill|bad|short of|low on|scarce|unrest|fear|trouble|grave)\b/i.test(low) ? 0.55 : 0);
  const warmScore =
    (/\b(best point|quiet town|does well|aye,\s*captain|at your word|well met|glad|fair wind|prosper|safe|fine|good news|good fortune|warm|welcome|home|wife|husband|children|laugh|chuckle|smile|merry|hearty|cheer|plenty|full hold|rich)\b/i.test(low) ? 1.0 : 0) +
    (/\b(born|my own|they will tell you|steady|proud|kind|fetch my chest|come aboard)\b/i.test(low) ? 0.55 : 0);
  const laughCue = /\b(ha!|haha|chuckle|laugh|merry|tankard|jest|fine joke|good laugh)\b/i.test(low) ? 0.72 : (warmScore >= 1.0 && /!/.test(s) ? 0.35 : 0);
  const alertScore =
    (/\b(reckoning|leagues|bearing|bears|wind is|close-hauled|on the beam|on the quarter|pilot|moor|alongside|row ashore|talk is|sells|price|crowns|monarch|queen|king|court|palace|sail|vessel|sighted)\b/i.test(low) ? 0.75 : 0) +
    (hasQuestion ? 0.4 : 0);

  if (graveScore >= 0.9 && graveScore >= warmScore) {
    return {
      mood: 'grave',
      smile: 0.0,
      frown: Math.min(0.75, 0.45 + graveScore * 0.22),
      browRaise: 0.06,
      browFurrow: Math.min(0.85, 0.55 + graveScore * 0.22),
      squint: 0.26,
      laugh: 0.0,
      nodAmp: 0.032,
      browProsody: 0.16,
      deliveryStyle: 'grave and watchful, quiet practical urgency in the voice',
    };
  }
  if (warmScore >= 0.85) {
    const smile = Math.min(0.78, 0.48 + warmScore * 0.22);
    return {
      mood: laughCue > 0.3 ? 'amused' : 'warm',
      smile,
      frown: 0.0,
      browRaise: 0.24,
      browFurrow: 0.0,
      squint: Math.min(0.68, 0.28 + smile * 0.35 + laughCue * 0.28),
      laugh: laughCue,
      nodAmp: 0.045,
      browProsody: 0.26,
      deliveryStyle: laughCue > 0.3
        ? 'warm, hearty and amused, with a slight weathered chuckle in the voice'
        : 'warm, friendly and reassuring, slight smile in the voice',
    };
  }
  if (alertScore >= 0.65) {
    return {
      mood: 'alert',
      smile: 0.14,
      frown: 0.04,
      browRaise: 0.34,
      browFurrow: 0.12,
      squint: 0.14,
      laugh: 0.0,
      nodAmp: 0.040,
      browProsody: 0.28,
      deliveryStyle: hasQuestion
        ? 'alert and inquisitive, crisp deck-side clarity'
        : 'alert, observant and matter-of-fact, clear seafaring cadence',
    };
  }
  return {
    mood: 'steady',
    smile: 0.12,
    frown: 0.0,
    browRaise: 0.18,
    browFurrow: 0.08,
    squint: 0.10,
    laugh: 0.0,
    nodAmp: 0.034,
    browProsody: 0.20,
    deliveryStyle: 'calm, steady and practical, natural conversational cadence',
  };
}

/**
 * Builds a complete, character-grounded Gemini 3.8 Flash TTS voice selection and `speechMetadata.style`
 * prompt from real game-world character data (gender, age, background, mother tongue, role, experience)
 * plus the line's emotional delivery tone.
 */
export function buildCharacterVoiceProfile(character = {}, worldContext = {}, emotion = null) {
  const name = String(character.name ?? 'First Mate').trim();
  const sex = normalizeSex(character.sex);
  const rawAge = Number(character.age);
  const age = Number.isFinite(rawAge) && rawAge >= 14 && rawAge <= 85 ? Math.round(rawAge) : 34;
  const role = String(character.role ?? 'first mate').trim();
  const port = String(character.port ?? worldContext.homePort ?? worldContext.town?.name ?? worldContext.now?.voyage?.from ?? 'Lisboa').trim();
  const tongueKey = resolveMotherTongue(character, worldContext);
  const accentInfo = TONGUE_ACCENT_PROFILES[tongueKey] ?? TONGUE_ACCENT_PROFILES.portuguese;
  const nature = String(character.about?.nature ?? character.nature ?? '').trim();
  const learning = String(character.about?.learning ?? character.learning ?? '').trim();
  const skillsList = Array.isArray(character.skills)
    ? character.skills.filter((s) => s?.skill && /^(able|skilled|master)/i.test(String(s.ability ?? ''))).map((s) => `${s.ability} ${s.skill}`)
    : [];
  const daysOut = Number(worldContext.now?.voyage?.daysOut ?? 0);

  // Pick a deterministic prebuilt voice matching sex, age band & temperament so the character stays consistent!
  const seed = hashString32(`${character.id ?? ''}|${name}|${sex}|${port}`);
  const isYoung = age < 27;
  const pool = sex === 'female'
    ? (isYoung ? FEMALE_YOUNG_VOICES : FEMALE_MATURE_VOICES)
    : (isYoung ? MALE_YOUNG_VOICES : MALE_MATURE_VOICES);
  // Prefer Charon/Orus for older seasoned male mariners and Aoede/Kore for seasoned female mates
  let voice = pool[seed % pool.length];
  if (sex === 'male' && age >= 35 && /boatman|fisher|mate|sailor|captain|carpenter/i.test(role)) {
    voice = (seed & 1) ? 'Charon' : 'Orus';
  } else if (sex === 'female' && age >= 30 && /boatman|fisher|mate|sailor|cooper|merchant/i.test(role)) {
    voice = (seed & 1) ? 'Aoede' : 'Kore';
  }

  const ageTimbre = age < 25
    ? 'youthful, clear voice'
    : age < 40
      ? 'seasoned adult voice, grounded and steady'
      : age < 55
        ? 'weathered, seasoned salt-air timbre'
        : 'older, gravelly, deeply weathered voice';

  const expParts = [];
  if (role && /\bfirst mate\b/i.test(role)) expParts.push('experienced ship\'s first mate');
  else if (role) expParts.push(role);
  else expParts.push('experienced ship\'s first mate');
  if (learning) expParts.push(learning);
  else if (skillsList.length) expParts.push(skillsList.slice(0, 2).join(' and '));
  if (Number.isFinite(daysOut) && daysOut >= 10) expParts.push(`${Math.floor(daysOut)} days out at sea`);

  const parts = [
    `${age}-year-old ${sex === 'female' ? 'woman' : 'man'} from ${port || 'the coast'}`,
    expParts.join(', '),
    `native ${accentInfo.tongue} speaker with a ${accentInfo.vocalCues || accentInfo.accent}`,
    ageTimbre,
  ];
  if (nature) parts.push(`${nature} temperament`);
  if (emotion?.deliveryStyle) parts.push(emotion.deliveryStyle);

  // Concise director prompt for `speechMetadata.style` (never spoken aloud!)
  const style = parts.filter(Boolean).join('; ').slice(0, 540);
  return {
    voice, style, sex, age, port,
    tongue: accentInfo.tongue,
    accent: accentInfo.accent,
    vocalCues: accentInfo.vocalCues || accentInfo.accent,
    phrases: accentInfo.phrases || '',
    role,
  };
}

/**
 * Lightweight deterministic text-to-viseme & prosody timeline (used both to sharpen bilabial M/B/P closures
 * during real WebAudio FFT playback and as an automatic offline fallback when TTS audio is unavailable).
 */
export function buildTextVisemeTrack(text) {
  const clean = String(text ?? '').trim();
  if (!clean) return { events: [], durationSec: 0 };
  const events = [];
  let t = 0.04;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i].toLowerCase();
    const prev = i > 0 ? clean[i - 1].toLowerCase() : ' ';
    if (/[.!?;:]/.test(ch)) {
      events.push({ t, dur: 0.24, jaw: 0.0, round: 0.0, spread: 0.0, press: 0.10, accent: 0.0, pause: true });
      t += 0.24;
    } else if (/[,—–-]/.test(ch)) {
      events.push({ t, dur: 0.14, jaw: 0.0, round: 0.0, spread: 0.0, press: 0.06, accent: 0.0, pause: true });
      t += 0.14;
    } else if (/\s/.test(ch)) {
      t += 0.045;
    } else if (/[mbp]/.test(ch)) {
      // Bilabial closure: lips press cleanly together!
      events.push({ t, dur: 0.065, jaw: 0.02, round: 0.0, spread: 0.0, press: 0.85, accent: 0.0, pause: false });
      t += 0.065;
    } else if (/[fv]/.test(ch)) {
      events.push({ t, dur: 0.060, jaw: 0.12, round: 0.0, spread: 0.18, press: 0.55, accent: 0.0, pause: false });
      t += 0.060;
    } else if (/[ouw]/.test(ch)) {
      const startWord = /\s/.test(prev);
      events.push({ t, dur: 0.090, jaw: 0.46, round: 0.72, spread: 0.0, press: 0.0, accent: startWord ? 0.65 : 0.30, pause: false });
      t += 0.090;
    } else if (/[a]/.test(ch)) {
      const startWord = /\s/.test(prev);
      events.push({ t, dur: 0.095, jaw: 0.72, round: 0.08, spread: 0.16, press: 0.0, accent: startWord ? 0.85 : 0.45, pause: false });
      t += 0.095;
    } else if (/[eiy]/.test(ch)) {
      const startWord = /\s/.test(prev);
      events.push({ t, dur: 0.082, jaw: 0.36, round: 0.0, spread: 0.62, press: 0.0, accent: startWord ? 0.70 : 0.35, pause: false });
      t += 0.082;
    } else if (/[a-z]/.test(ch)) {
      events.push({ t, dur: 0.048, jaw: 0.22, round: 0.10, spread: 0.22, press: 0.0, accent: 0.05, pause: false });
      t += 0.048;
    }
  }
  return { events, durationSec: Math.max(0.6, t + 0.12) };
}

function sampleVisemeTrack(track, progress01) {
  const evs = track?.events;
  if (!evs || !evs.length || !(track.durationSec > 0)) {
    return { jaw: 0, round: 0, spread: 0, press: 0, accent: 0, pause: true };
  }
  const targetT = Math.max(0, Math.min(1, progress01)) * track.durationSec;
  let lo = 0, hi = evs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (evs[mid].t <= targetT) lo = mid;
    else hi = mid - 1;
  }
  const cur = evs[lo];
  const next = evs[Math.min(evs.length - 1, lo + 1)];
  const frac = cur.dur > 1e-4 ? Math.max(0, Math.min(1, (targetT - cur.t) / cur.dur)) : 0;
  const s = frac * frac * (3 - 2 * frac);
  const blend = (a, b) => a + (b - a) * s * 0.45;
  return {
    jaw: blend(cur.jaw, next.jaw),
    round: blend(cur.round, next.round),
    spread: blend(cur.spread, next.spread),
    press: blend(cur.press, next.press),
    accent: blend(cur.accent, next.accent),
    pause: cur.pause,
  };
}

/**
 * Computes acoustic visemes (jawOpen, lipRound, lipSpread, lipPress, stress) from a WebAudio
 * AnalyserNode's FFT frequency magnitudes & time-domain waveform.
 */
export function analyzeSpeechSpectrum(freqData, timeData, sampleRate = 48000) {
  if (!freqData || !freqData.length) return { rms: 0, jawOpen: 0, lipRound: 0, lipSpread: 0, lipPress: 0, stress: 0 };
  let sumSq = 0;
  if (timeData && timeData.length) {
    for (let i = 0; i < timeData.length; i++) {
      const v = (timeData[i] - 128) / 128;
      sumSq += v * v;
    }
  }
  const rms = timeData && timeData.length ? Math.sqrt(sumSq / timeData.length) : 0;
  const binHz = (sampleRate * 0.5) / freqData.length;
  const bandMean = (loHz, hiHz) => {
    const a = Math.max(0, Math.floor(loHz / binHz));
    const b = Math.min(freqData.length - 1, Math.ceil(hiHz / binHz));
    if (b < a) return 0;
    let acc = 0;
    for (let i = a; i <= b; i++) acc += freqData[i] / 255;
    return acc / (b - a + 1);
  };
  const lowF = bandMean(160, 620);     // F1 fundamental & rounded O/U resonance
  const midF = bandMean(650, 1850);    // Open vowel A/E formant energy
  const highF = bandMean(2100, 5200);  // Spread E/I & sibilants S/T/F
  const voiceEnergy = Math.min(1, Math.max(0, (rms - 0.015) * 5.2));
  const jawOpen = Math.min(0.84, Math.max(0, voiceEnergy * 0.58 + midF * 0.44 + lowF * 0.18));
  const rawRound = Math.min(0.80, Math.max(0, (lowF - highF * 0.65) * 1.15) * voiceEnergy);
  const rawSpread = Math.min(0.75, Math.max(0, (highF * 0.95 + midF * 0.25 - lowF * 0.35) * 1.10) * voiceEnergy);
  // Natural vowel coarticulation: wide-open vowels relax extreme corner pursing, and opposing round/spread don't fight
  const lipRound = rawRound * (1 - 0.25 * jawOpen) * (1 - 0.55 * rawSpread);
  const lipSpread = rawSpread * (1 - 0.55 * rawRound);
  const lipPress = voiceEnergy < 0.08 ? 0.15 : 0.0;
  const stress = Math.min(1, Math.max(0, (midF * 0.6 + lowF * 0.4) * voiceEnergy * 1.45));
  return { rms, jawOpen, lipRound, lipSpread, lipPress, stress };
}

/**
 * Enforces anatomical coarticulation bounds so opposing viseme channels never fight or pinch the lower lip
 * during rapid speech transitions (e.g., wide jaw + extreme round, simultaneous round + spread, or press + open jaw).
 */
export function refineVisemeCoarticulation(jaw, round, spread, press) {
  const p = Math.max(0, Math.min(1, press || 0));
  const sealDamp = p > 0.35 ? Math.min(1, (p - 0.35) / 0.45) : 0;
  const j = Math.max(0, Math.min(0.84, (jaw || 0) * (1 - 0.85 * sealDamp)));
  const r0 = Math.max(0, Math.min(0.80, (round || 0) * (1 - 0.70 * sealDamp)));
  const s0 = Math.max(0, Math.min(0.76, spread || 0));
  // Opposing lip purse (orbicularis) vs lateral stretch (risorius) softly yield to the dominant cue
  const r = r0 * (1 - 0.60 * s0) * (1 - 0.20 * j);
  const s = s0 * (1 - 0.60 * r0);
  return { jaw: j, round: r, spread: s, press: p };
}

/**
 * Live speech & facial performance controller.
 * Fetches character-prompted Gemini 3.8 Flash TTS WAV audio from `/api/tts`, plays it through WebAudio
 * with a live `AnalyserNode`, and outputs smooth 60 fps `CrewFaceUniform` state (visemes, smile/frown,
 * prosody-driven eyebrows, cheek-tension eye-squint, head nod/tilt, and conversational gaze).
 */
export const CO_SPEECH_GESTURE = Object.freeze({
  NONE: 0,
  BEAT: 1,        // rhythmic prosodic forearm/wrist speech beats
  OPEN_PALM: 2,   // welcoming / explaining open upturned palms in chest gesture space
  POINT: 3,       // deictic index pointing (can aim at real world compass / landmark vector!)
  SHRUG: 4,       // bilateral clavicle+scapula shrug + upturned palms + skeptical brow arch
  WAVE: 5,        // friendly overhead/chest greeting or farewell wave
  THUMBS_UP: 6,   // emphatic approval / agreement thumbs-up gesture
  PALM_STOP: 7,   // defensive / cautionary raised open palm halt + head shake
  FIST_EMPH: 8,   // stern warning / anger clenched fist emphasis + forward lean
  COUNT: 9,       // enumerating fingers (1 -> 2 -> 3) during lists/numbers
  THINK_CHIN: 10, // pensive hand near chin/chest + brief thinking-gaze aversion
  HEART_HAND: 11, // sincere hand over chest (gratitude, oath, apology)
});

export const HAND_POSE = Object.freeze({
  RELAXED: 0,
  OPEN_PALM: 1,
  POINT_INDEX: 2,
  THUMBS_UP: 3,
  FIST: 4,
  PINCH: 5,
  PALM_STOP: 6,
  WAVE_SPREAD: 7,
  COUNT_2: 8,
  COUNT_3: 9,
});

const GESTURE_BY_NAME = Object.freeze({
  none: CO_SPEECH_GESTURE.NONE,
  beat: CO_SPEECH_GESTURE.BEAT,
  open_palm: CO_SPEECH_GESTURE.OPEN_PALM,
  explain: CO_SPEECH_GESTURE.OPEN_PALM,
  point: CO_SPEECH_GESTURE.POINT,
  shrug: CO_SPEECH_GESTURE.SHRUG,
  wave: CO_SPEECH_GESTURE.WAVE,
  greet: CO_SPEECH_GESTURE.WAVE,
  thumbs_up: CO_SPEECH_GESTURE.THUMBS_UP,
  approve: CO_SPEECH_GESTURE.THUMBS_UP,
  stop: CO_SPEECH_GESTURE.PALM_STOP,
  palm_stop: CO_SPEECH_GESTURE.PALM_STOP,
  refuse: CO_SPEECH_GESTURE.PALM_STOP,
  fist: CO_SPEECH_GESTURE.FIST_EMPH,
  warn: CO_SPEECH_GESTURE.FIST_EMPH,
  anger: CO_SPEECH_GESTURE.FIST_EMPH,
  count: CO_SPEECH_GESTURE.COUNT,
  think: CO_SPEECH_GESTURE.THINK_CHIN,
  heart: CO_SPEECH_GESTURE.HEART_HAND,
  salute: CO_SPEECH_GESTURE.HEART_HAND,
  bow: CO_SPEECH_GESTURE.HEART_HAND,
  thank: CO_SPEECH_GESTURE.HEART_HAND,
});

const COMPASS_DIRS = Object.freeze({
  north: [0, 0.08, -1],
  northeast: [0.70, 0.08, -0.70],
  northwest: [-0.70, 0.08, -0.70],
  south: [0, 0.08, 1],
  southeast: [0.70, 0.08, 0.70],
  southwest: [-0.70, 0.08, 0.70],
  east: [1, 0.08, 0],
  west: [-1, 0.08, 0],
});

/**
 * Derives a grounded cultural, role & age gesture expressiveness multiplier in [0.58 .. 1.28]
 * plus natural handedness (+1 right, -1 left) from a character's existing profile.
 */
export function resolveExpressiveness(profile = {}, character = {}) {
  const tongue = String(profile.tongueKey ?? character.tongue ?? '').toLowerCase();
  const role = String(character.role ?? '').toLowerCase();
  const age = Number.isFinite(character.age) ? character.age : 32;
  let amp = 0.92;
  if (/italian|venetian|genoese|portuguese|iberian|spanish|castilian|taino|kalinago|tupi/.test(tongue)) amp += 0.18;
  else if (/french|breton|norman|arabic|berber/.test(tongue)) amp += 0.08;
  else if (/scots|scottish|german|dutch|flemish/.test(tongue)) amp -= 0.12;
  if (/merchant|tavern|bard|child|boy|girl|lookout/.test(role)) amp += 0.12;
  else if (/captain|admiral|guard|soldier|priest|magistrate/.test(role)) amp -= 0.08;
  if (age < 16) amp += 0.16;
  else if (age > 55) amp -= 0.14;
  const h = hashString32(String(character.name ?? profile.voice ?? 'crew'));
  const hand = (h & 7) === 0 ? -1 : 1; // ~12.5% left-handed, 87.5% right-handed!
  return {
    amp: Math.max(0.58, Math.min(1.28, amp)),
    handedness: hand,
    seed: (h % 1000) / 1000,
  };
}

function defaultHandsForGesture(gesture, handedness = 1, countNum = 1) {
  const domR = handedness >= 0;
  switch (gesture) {
    case CO_SPEECH_GESTURE.POINT:
      return domR ? [HAND_POSE.RELAXED, HAND_POSE.POINT_INDEX] : [HAND_POSE.POINT_INDEX, HAND_POSE.RELAXED];
    case CO_SPEECH_GESTURE.SHRUG:
      return [HAND_POSE.OPEN_PALM, HAND_POSE.OPEN_PALM];
    case CO_SPEECH_GESTURE.WAVE:
      return domR ? [HAND_POSE.RELAXED, HAND_POSE.WAVE_SPREAD] : [HAND_POSE.WAVE_SPREAD, HAND_POSE.RELAXED];
    case CO_SPEECH_GESTURE.THUMBS_UP:
      return domR ? [HAND_POSE.RELAXED, HAND_POSE.THUMBS_UP] : [HAND_POSE.THUMBS_UP, HAND_POSE.RELAXED];
    case CO_SPEECH_GESTURE.PALM_STOP:
      return domR ? [HAND_POSE.OPEN_PALM, HAND_POSE.PALM_STOP] : [HAND_POSE.PALM_STOP, HAND_POSE.OPEN_PALM];
    case CO_SPEECH_GESTURE.FIST_EMPH:
      return domR ? [HAND_POSE.RELAXED, HAND_POSE.FIST] : [HAND_POSE.FIST, HAND_POSE.RELAXED];
    case CO_SPEECH_GESTURE.COUNT: {
      const p = countNum >= 3 ? HAND_POSE.COUNT_3 : (countNum === 2 ? HAND_POSE.COUNT_2 : HAND_POSE.POINT_INDEX);
      return domR ? [HAND_POSE.OPEN_PALM, p] : [p, HAND_POSE.OPEN_PALM];
    }
    case CO_SPEECH_GESTURE.THINK_CHIN:
      return domR ? [HAND_POSE.RELAXED, HAND_POSE.PINCH] : [HAND_POSE.PINCH, HAND_POSE.RELAXED];
    case CO_SPEECH_GESTURE.HEART_HAND:
      return domR ? [HAND_POSE.RELAXED, HAND_POSE.OPEN_PALM] : [HAND_POSE.OPEN_PALM, HAND_POSE.RELAXED];
    case CO_SPEECH_GESTURE.OPEN_PALM:
      return [HAND_POSE.OPEN_PALM, HAND_POSE.OPEN_PALM];
    case CO_SPEECH_GESTURE.BEAT:
      return [HAND_POSE.PINCH, HAND_POSE.OPEN_PALM];
    default:
      return [HAND_POSE.RELAXED, HAND_POSE.RELAXED];
  }
}

/**
 * Classifies one clause or streaming transcript chunk into a communicative co-speech gesture &
 * whole-face acting cue (brow asymmetry, wry smirk, nostril flare, lid widen, torso lean, shrug, compass aim).
 */
export function classifyClauseCue(clauseText, emotion = {}, handedness = 1, worldContext = {}) {
  const raw = String(clauseText ?? '').trim();
  const s = raw.toLowerCase();
  if (!s) return null;
  let gesture = CO_SPEECH_GESTURE.NONE;
  let intensity = 0.72;
  let handOverride = handedness;
  let browAsym = 0;
  let smirkAsym = 0;
  let noseFlare = 0;
  let lidWiden = 0;
  let torsoLean = 0.02;
  let shrug = 0;
  let shake = 0;
  let countNum = 1;
  let thinkingGlance = 0;
  let aimDir = null;
  let holdSec = 1.65;

  // Resolve real world compass aim if spoken!
  for (const [word, vec] of Object.entries(COMPASS_DIRS)) {
    if (new RegExp(`\\b${word}\\b`).test(s)) { aimDir = vec; break; }
  }
  if (!aimDir && worldContext?.pointTargetDir && /\b(ship|vessel|caravel|galleon|fort|castle|harbor|harbour|port|island|shore|dock|quay|market|tavern|church)\b/.test(s)) {
    aimDir = worldContext.pointTargetDir;
  }

  if (/\b(bom dia|buenos d[ií]as|ahoy|good morrow|good day|bonjour|goedendag|buongiorno|guten tag|salam|welcome|hail|farewell|goodbye|godspeed|adeus|adi[oó]s)\b/.test(s)) {
    gesture = CO_SPEECH_GESTURE.WAVE;
    intensity = 0.92;
    lidWiden = 0.38; // universal human 180ms greeting eyebrow/lid flash!
    torsoLean = 0.04;
    holdSec = 1.85;
  } else if (/\b(beware|stand back|halt|stop|never|madness|fool|scoundrel|thief|pirate|pirates|cannon|cannons|broadside|fire!|mutiny|treason|storm|squall|shoal|rocks|danger)\b/.test(s)) {
    const isHalt = /\b(stop|halt|stand back|never|no,|no!|don't|do not|wait)\b/.test(s);
    gesture = isHalt ? CO_SPEECH_GESTURE.PALM_STOP : CO_SPEECH_GESTURE.FIST_EMPH;
    intensity = 0.95;
    noseFlare = 0.78;
    lidWiden = 0.25;
    torsoLean = 0.10;
    shake = isHalt ? 0.55 : 0.22;
    holdSec = 1.9;
  } else if (/\b(look|yonder|over there|see there|behold|that ship|that vessel|starboard|larboard|port side|horizon|point|north|south|east|west|northeast|northwest|southeast|southwest)\b/.test(s)) {
    gesture = CO_SPEECH_GESTURE.POINT;
    intensity = 0.94;
    lidWiden = 0.22;
    torsoLean = 0.06;
    holdSec = 2.0;
  } else if (/\b(perhaps|maybe|who knows|cannot say|hard to tell|i wonder|unsure|strange|odd|peculiar|doubt|unlikely|really\?|eh\?)\b/.test(s) || (/\?$/.test(s) && s.length < 48)) {
    gesture = CO_SPEECH_GESTURE.SHRUG;
    intensity = 0.88;
    handOverride = 0; // bilateral shrug
    browAsym = handedness >= 0 ? 0.82 : -0.82; // authentic skeptical single-brow raise!
    smirkAsym = handedness >= 0 ? 0.28 : -0.28;
    shrug = 0.85;
    torsoLean = -0.02;
    thinkingGlance = 0.45;
    holdSec = 1.8;
  } else if (/\b(aye|yes|indeed|agreed|well said|fair winds|bravo|splendid|done|deal|good bargain|right you are|certainly|gladly|very well)\b/.test(s)) {
    gesture = CO_SPEECH_GESTURE.THUMBS_UP;
    intensity = 0.86;
    smirkAsym = handedness >= 0 ? 0.22 : -0.22;
    lidWiden = 0.16;
    torsoLean = 0.04;
    holdSec = 1.7;
  } else if (/\b(thank|thanks|obrigado|gracias|honor|honour|swear|my word|my heart|mercy|pardon|forgive|sorry|apologies|excuse me|com licen[cç]a)\b/.test(s)) {
    gesture = CO_SPEECH_GESTURE.HEART_HAND;
    intensity = 0.85;
    torsoLean = 0.06;
    holdSec = 1.8;
  } else if (/\b(first|second|third|one|two|three|four|five|leagues|pesos|ducats|barrels|casks|days|hours|knots)\b/.test(s)) {
    gesture = CO_SPEECH_GESTURE.COUNT;
    countNum = /\b(three|third|four|five)\b/.test(s) ? 3 : (/\b(two|second)\b/.test(s) ? 2 : 1);
    intensity = 0.82;
    browAsym = handedness >= 0 ? 0.24 : -0.24;
    torsoLean = 0.04;
    holdSec = 1.6;
  } else if (/\b(let me think|remember|recall|whisper|secret|rumor|rumour|heard tell|reckon|suppose|hmmm|hmm)\b/.test(s)) {
    gesture = CO_SPEECH_GESTURE.THINK_CHIN;
    intensity = 0.82;
    browAsym = handedness >= 0 ? -0.45 : 0.45;
    thinkingGlance = 0.90;
    torsoLean = 0.05;
    holdSec = 1.9;
  } else if (/\b(no\b|not\b|never|nothing|none|refuse|impossible|wrong|rubbish|nonsense)\b/.test(s)) {
    gesture = CO_SPEECH_GESTURE.PALM_STOP;
    intensity = 0.78;
    shake = 0.65;
    noseFlare = 0.35;
    smirkAsym = handedness >= 0 ? -0.30 : 0.30;
    holdSec = 1.6;
  } else if (/\b(wide|huge|great|vast|all|every|together|cargo|spices|silk|gold|silver|open|free|wind|sea|ocean)\b/.test(s)) {
    gesture = CO_SPEECH_GESTURE.OPEN_PALM;
    handOverride = 0; // bilateral expressive sweep
    intensity = 0.80;
    lidWiden = 0.14;
    torsoLean = 0.04;
    holdSec = 1.65;
  } else {
    // Organic conversational prosody beat so speech always feels embodied and clearly visible at chest height!
    const isGrave = emotion?.mood === 'grave';
    gesture = isGrave ? CO_SPEECH_GESTURE.BEAT : (raw.length > 18 ? CO_SPEECH_GESTURE.OPEN_PALM : CO_SPEECH_GESTURE.BEAT);
    handOverride = gesture === CO_SPEECH_GESTURE.OPEN_PALM ? 0 : handedness;
    intensity = 0.84;
    noseFlare = isGrave ? 0.28 : 0;
    smirkAsym = emotion?.mood === 'amused' ? (handedness >= 0 ? 0.45 : -0.45) : 0;
    torsoLean = 0.04;
    holdSec = 1.65;
  }

  const [handL, handR] = defaultHandsForGesture(gesture, handOverride === 0 ? handedness : handOverride, countNum);
  return {
    gesture,
    intensity,
    handedness: handOverride,
    handL,
    handR,
    browAsym,
    smirkAsym,
    noseFlare,
    lidWiden,
    torsoLean,
    shrug,
    shake,
    thinkingGlance,
    aimDir,
    holdSec,
  };
}

/**
 * Parses an entire TTS utterance into clause-timed co-speech performance cues along progress [0..1].
 */
export function parseCoSpeechCues(text, emotion = {}, handedness = 1, worldContext = {}) {
  const clean = String(text ?? '').trim();
  if (!clean) return [];
  const clauses = clean.split(/(?<=[.!?,;:\u2014])\s+/).filter(Boolean);
  const totalChars = Math.max(1, clauses.reduce((acc, c) => acc + c.length, 0));
  const out = [];
  let cursor = 0;
  for (let i = 0; i < clauses.length; i++) {
    const c = clauses[i];
    const p0 = cursor / totalChars;
    cursor += c.length;
    const p1 = cursor / totalChars;
    const cue = classifyClauseCue(c, emotion, handedness, worldContext);
    if (cue) out.push({ ...cue, p0, p1, text: c });
  }
  return out;
}

const FACIAL_SPEECH_UNAVAILABLE_ENDPOINTS = new Set();

export function createFacialSpeech({
  endpoint = './api/tts',
  fetchFn = typeof fetch === 'function' ? fetch.bind(globalThis) : null,
  getAudioContext = null,
  enabled = true,
  onStatus = null,
} = {}) {
  let voiceEnabled = Boolean(enabled);
  let ttsUnavailable = false;
  const isDefaultFetch = typeof globalThis.fetch === 'function' && fetchFn === globalThis.fetch;
  let audioCtx = null;
  let activeSource = null;
  let analyser = null;
  let gainNode = null;
  let freqBuf = null;
  let timeBuf = null;
  let requestSeq = 0;
  const audioCache = new Map(); // cacheKey -> ArrayBuffer (raw WAV bytes)

  // Live performance state
  let activeSpeaker = null;
  let holdUntilSec = 0;
  let lastNowSec = 0;
  let manualOverride = null; // optional debug/test expression override

  // Smooth damped state for 60 fps natural muscle inertia (zero jerky popping!)
  const cur = {
    jawOpen: 0, lipRound: 0, lipSpread: 0, lipPress: 0,
    smile: 0, frown: 0, browRaise: 0, browFurrow: 0,
    squint: 0, nod: 0, tilt: 0, gazeOffX: 0, gazeOffY: 0,
    browAsym: 0, smirkAsym: 0, noseFlare: 0, lidWiden: 0,
    gestureId: 0, gestInt: 0, gestPhase: 0, gestHand: 1,
    handL: 0, handR: 0, torsoLean: 0, shrug: 0,
    aimX: 0, aimY: 0, aimZ: 0, aimW: 0,
    breathPrep: 0, shakePhase: 0,
    prevRms: 0, prosodyPulse: 0, laughPhase: 0,
    userVoiceEnergy: 0,
  };

  function ensureAudio() {
    if (!audioCtx && typeof getAudioContext === 'function') {
      try { audioCtx = getAudioContext(); } catch { audioCtx = null; }
    }
    if (!audioCtx && typeof globalThis !== 'undefined') {
      const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (Ctx) audioCtx = new Ctx();
    }
    if (!audioCtx) return null;
    if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
      audioCtx.resume().catch(() => {});
    }
    if (!analyser) {
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.52;
      gainNode = audioCtx.createGain();
      gainNode.gain.value = 0.92;
      analyser.connect(gainNode);
      gainNode.connect(audioCtx.destination);
      freqBuf = new Uint8Array(analyser.frequencyBinCount);
      timeBuf = new Uint8Array(analyser.fftSize);
    }
    return audioCtx;
  }

  function stopAudio() {
    if (activeSource) {
      try { activeSource.onended = null; activeSource.stop(); } catch { /* already ended */ }
      try { activeSource.disconnect(); } catch { /* ignore */ }
      activeSource = null;
    }
  }

  function beginLiveStream({ speakerIdentity, character = {}, worldContext = {}, profile = null } = {}) {
    if (speakerIdentity == null) return null;
    requestSeq++;
    stopAudio();
    const emotion = classifySpeechEmotion('', worldContext);
    const prof = profile || buildCharacterVoiceProfile(character, worldContext, emotion);
    const exprStyle = resolveExpressiveness(prof, character);
    const ctx = ensureAudio();
    const tNow = lastNowSec || performance.now() * 0.001;
    activeSpeaker = {
      identity: speakerIdentity >>> 0,
      text: '',
      emotion,
      profile: prof,
      exprStyle,
      track: null,
      cues: [],
      liveCue: null,
      liveCueStartSec: tNow,
      liveCueEndSec: 0,
      livePendingText: '',
      mode: 'live',
      liveSpeaking: false,
      liveListening: false,
      liveUserEnergy: 0,
      liveWorldContext: worldContext,
      speechOnsetSec: tNow,
      startSec: tNow,
      audioStartSec: tNow,
      audioDurationSec: 0,
    };
    onStatus?.({ speaking: false, live: true, mode: 'live', profile: prof, emotion });
    return { audioCtx: ctx, analyser, profile: prof };
  }

  function triggerBeat({
    gesture = 'open_palm',
    emotion: beatEmo = null,
    intensity = 0.92,
    browAsym = null,
    smirkAsym = null,
    noseFlare = null,
    lidWiden = null,
    torsoLean = null,
    shrug = null,
    shake = null,
    aimDir = null,
    durationSec = null,
    holdSec = null,
    nowSec = null,
    handedness = null,
  } = {}) {
    if (!activeSpeaker) return { ok: false, reason: 'no_active_speaker' };
    const tNow = Number.isFinite(nowSec) ? nowSec : (lastNowSec || performance.now() * 0.001);
    const holdDur = Number.isFinite(durationSec) ? durationSec : (Number.isFinite(holdSec) ? holdSec : 2.0);
    const gId = typeof gesture === 'number'
      ? Math.max(0, Math.min(11, Math.round(gesture)))
      : (GESTURE_BY_NAME[String(gesture ?? '').trim().toLowerCase()] ?? CO_SPEECH_GESTURE.OPEN_PALM);
    const h = handedness != null ? handedness : (gId === CO_SPEECH_GESTURE.SHRUG || gId === CO_SPEECH_GESTURE.OPEN_PALM ? 0 : (activeSpeaker.exprStyle?.handedness ?? 1));
    const [handL, handR] = defaultHandsForGesture(gId, h === 0 ? (activeSpeaker.exprStyle?.handedness ?? 1) : h, 2);
    const cue = {
      gesture: gId,
      intensity: Math.max(0.2, Math.min(1.0, Number(intensity) || 0.9)),
      handedness: h,
      handL,
      handR,
      browAsym: browAsym != null ? Number(browAsym) : (gId === CO_SPEECH_GESTURE.SHRUG ? 0.80 : (gId === CO_SPEECH_GESTURE.THINK_CHIN ? -0.45 : 0)),
      smirkAsym: smirkAsym != null ? Number(smirkAsym) : (gId === CO_SPEECH_GESTURE.THUMBS_UP ? 0.28 : 0),
      noseFlare: noseFlare != null ? Number(noseFlare) : (gId === CO_SPEECH_GESTURE.FIST_EMPH ? 0.72 : (gId === CO_SPEECH_GESTURE.PALM_STOP ? 0.42 : 0)),
      lidWiden: lidWiden != null ? Number(lidWiden) : (gId === CO_SPEECH_GESTURE.WAVE ? 0.36 : (gId === CO_SPEECH_GESTURE.POINT ? 0.22 : 0)),
      torsoLean: torsoLean != null ? Number(torsoLean) : (gId === CO_SPEECH_GESTURE.FIST_EMPH ? 0.11 : (gId === CO_SPEECH_GESTURE.HEART_HAND ? 0.07 : 0.04)),
      shrug: shrug != null ? Number(shrug) : (gId === CO_SPEECH_GESTURE.SHRUG ? 0.88 : 0),
      shake: shake != null ? Number(shake) : (gId === CO_SPEECH_GESTURE.PALM_STOP ? 0.55 : 0),
      thinkingGlance: gId === CO_SPEECH_GESTURE.THINK_CHIN ? 0.85 : (gId === CO_SPEECH_GESTURE.SHRUG ? 0.35 : 0),
      aimDir: Array.isArray(aimDir) && aimDir.length >= 3 ? aimDir : null,
      holdSec: Math.max(0.6, Math.min(4.5, Number(holdDur) || 2.0)),
    };
    activeSpeaker.liveCue = cue;
    activeSpeaker.liveCueStartSec = tNow;
    activeSpeaker.liveCueEndSec = tNow + cue.holdSec;
    if (beatEmo && typeof beatEmo === 'string') {
      const m = beatEmo.toLowerCase();
      const base = activeSpeaker.emotion || classifySpeechEmotion('');
      if (/laugh|amuse|joy|happy|warm/.test(m)) activeSpeaker.emotion = { ...base, mood: 'amused', smile: 0.78, squint: 0.58, laugh: 0.65, browRaise: 0.34, frown: 0, browFurrow: 0 };
      else if (/angry|stern|warn|grave|fear/.test(m)) activeSpeaker.emotion = { ...base, mood: 'grave', frown: 0.58, browFurrow: 0.78, smile: 0, laugh: 0 };
      else if (/skeptic|doubt|curious|surprise/.test(m)) activeSpeaker.emotion = { ...base, mood: 'curious', browRaise: 0.52, smile: 0.12, frown: 0.08, browFurrow: 0.10 };
    }
    return { ok: true, gesture: gId };
  }

  function updateLiveStream({ transcriptDelta = '', fullTranscript = null, speaking = undefined, listening = undefined, userVoiceEnergy = undefined, emotion = null } = {}) {
    if (!activeSpeaker || activeSpeaker.mode !== 'live') return;
    const tNow = lastNowSec || performance.now() * 0.001;
    if (fullTranscript != null) activeSpeaker.text = String(fullTranscript);
    else if (transcriptDelta) activeSpeaker.text = (activeSpeaker.text + transcriptDelta).slice(-480);
    if (emotion && typeof emotion === 'object') {
      activeSpeaker.emotion = { ...(activeSpeaker.emotion || {}), ...emotion };
    } else if (transcriptDelta || fullTranscript != null) {
      activeSpeaker.emotion = classifySpeechEmotion(activeSpeaker.text, activeSpeaker.liveWorldContext || {});
    }
    // Live streaming discourse trigger detection: react immediately as words arrive from Gemini Live!
    if (transcriptDelta) {
      activeSpeaker.livePendingText = ((activeSpeaker.livePendingText || '') + transcriptDelta).slice(-140);
      const pending = activeSpeaker.livePendingText;
      const hitBoundary = /[.!?,;:\u2014]/.test(transcriptDelta) || pending.length >= 12;
      if (hitBoundary) {
        const hand = activeSpeaker.exprStyle?.handedness ?? 1;
        const cue = classifyClauseCue(pending, activeSpeaker.emotion, hand, activeSpeaker.liveWorldContext || {});
        if (cue && (cue.gesture !== CO_SPEECH_GESTURE.BEAT || tNow >= (activeSpeaker.liveCueEndSec || 0))) {
          activeSpeaker.liveCue = cue;
          activeSpeaker.liveCueStartSec = tNow;
          activeSpeaker.liveCueEndSec = tNow + cue.holdSec;
        }
        if (/[.!?,;:\u2014]/.test(transcriptDelta)) activeSpeaker.livePendingText = '';
      }
    }
    if (speaking !== undefined) {
      const nextSpk = Boolean(speaking);
      if (nextSpk && !activeSpeaker.liveSpeaking) {
        activeSpeaker.speechOnsetSec = tNow; // triggers subtle 220ms pre-speech inhale & lid lift!
        // Kick off an immediate conversational gesture on speech onset even before the first transcript token arrives!
        if (!activeSpeaker.liveCue || tNow >= (activeSpeaker.liveCueEndSec || 0)) {
          const hand = activeSpeaker.exprStyle?.handedness ?? 1;
          activeSpeaker.liveCue = classifyClauseCue('open', activeSpeaker.emotion, hand, activeSpeaker.liveWorldContext || {});
          activeSpeaker.liveCueStartSec = tNow;
          activeSpeaker.liveCueEndSec = tNow + 1.85;
        }
      }
      activeSpeaker.liveSpeaking = nextSpk;
    }
    if (listening !== undefined) activeSpeaker.liveListening = Boolean(listening);
    if (Number.isFinite(userVoiceEnergy)) activeSpeaker.liveUserEnergy = Math.max(0, Math.min(1, userVoiceEnergy));
    onStatus?.({
      speaking: activeSpeaker.liveSpeaking,
      listening: activeSpeaker.liveListening,
      live: true,
      mode: 'live',
      profile: activeSpeaker.profile,
      emotion: activeSpeaker.emotion,
      text: activeSpeaker.text,
    });
  }

  function endLiveStream() {
    if (!activeSpeaker || activeSpeaker.mode !== 'live') return;
    activeSpeaker.liveSpeaking = false;
    activeSpeaker.liveListening = false;
    activeSpeaker.mode = 'linger';
    holdUntilSec = (lastNowSec || performance.now() * 0.001) + 1.0;
    onStatus?.({ speaking: false, live: false, mode: 'linger', profile: activeSpeaker.profile });
  }
  function stop() {
    requestSeq++;
    stopAudio();
    if (activeSpeaker) {
      activeSpeaker.liveSpeaking = false;
      activeSpeaker.liveListening = false;
      activeSpeaker.mode = 'linger';
      holdUntilSec = lastNowSec + 0.9;
    }
    onStatus?.({ speaking: false, mode: 'idle' });
  }

  async function speak({ speakerIdentity, text, character = {}, worldContext = {}, nowSec = lastNowSec } = {}) {
    const cleanText = String(text ?? '').trim();
    if (!cleanText || speakerIdentity == null) return { ok: false, reason: 'empty' };
    const seq = ++requestSeq;
    stopAudio();

    const emotion = classifySpeechEmotion(cleanText, worldContext);
    const profile = buildCharacterVoiceProfile(character, worldContext, emotion);
    const exprStyle = resolveExpressiveness(profile, character);
    const track = buildTextVisemeTrack(cleanText);
    const cues = parseCoSpeechCues(cleanText, emotion, exprStyle.handedness, worldContext);
    const startSec = Number.isFinite(nowSec) && nowSec > 0 ? nowSec : (lastNowSec || performance.now() * 0.001);
    if (Number.isFinite(nowSec) && nowSec > 0) lastNowSec = nowSec;

    // Begin expressive face immediately (soft anticipatory breath & brow while TTS fetches ~0.4-0.8s!)
    activeSpeaker = {
      identity: speakerIdentity >>> 0,
      text: cleanText,
      emotion,
      profile,
      exprStyle,
      track,
      cues,
      liveCue: null,
      liveCueStartSec: startSec,
      liveCueEndSec: 0,
      mode: 'preparing',
      speechOnsetSec: startSec,
      startSec,
      audioStartSec: startSec,
      audioDurationSec: track.durationSec,
    };
    holdUntilSec = startSec + track.durationSec + 1.6;
    onStatus?.({ speaking: true, mode: 'preparing', profile, emotion, text: cleanText });

    // If voice audio is muted, file:// origin, or endpoint already returned 404/unavailable, run silent lip-sync immediately.
    const isFileOrigin = typeof location !== 'undefined' && location.protocol === 'file:';
    if (!voiceEnabled || !fetchFn || isFileOrigin || ttsUnavailable || (isDefaultFetch && FACIAL_SPEECH_UNAVAILABLE_ENDPOINTS.has(endpoint))) {
      activeSpeaker.mode = 'text';
      activeSpeaker.audioStartSec = lastNowSec || startSec;
      activeSpeaker.audioDurationSec = track.durationSec;
      holdUntilSec = activeSpeaker.audioStartSec + track.durationSec + 1.4;
      onStatus?.({ speaking: true, mode: 'text', profile, emotion, text: cleanText });
      return { ok: true, mode: 'text', profile, emotion };
    }

    try {
      const cacheKey = `${profile.voice}|${profile.style}|${cleanText}`;
      let wavBytes = audioCache.get(cacheKey);
      if (!wavBytes) {
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: cleanText, voice: profile.voice, style: profile.style }),
        });
        if (seq !== requestSeq) return { ok: false, reason: 'superseded' };
        if (res.status === 404 || res.status === 405 || res.status === 501) {
          ttsUnavailable = true;
          if (isDefaultFetch) FACIAL_SPEECH_UNAVAILABLE_ENDPOINTS.add(endpoint);
          const fbNow = lastNowSec || performance.now() * 0.001;
          activeSpeaker.mode = 'text';
          activeSpeaker.audioStartSec = fbNow;
          activeSpeaker.audioDurationSec = track.durationSec;
          holdUntilSec = fbNow + track.durationSec + 1.4;
          onStatus?.({ speaking: true, mode: 'text', profile, emotion, text: cleanText });
          return { ok: true, mode: 'text', unavailable: true, profile, emotion };
        }
        if (!res.ok) {
          throw new Error(`TTS HTTP ${res.status}`);
        }
        wavBytes = await res.arrayBuffer();
        if (audioCache.size > 48) {
          const oldest = audioCache.keys().next().value;
          audioCache.delete(oldest);
        }
        audioCache.set(cacheKey, wavBytes);
      }
      if (seq !== requestSeq) return { ok: false, reason: 'superseded' };

      const ctx = ensureAudio();
      if (!ctx) throw new Error('WebAudio unavailable');
      // Slice a fresh copy because decodeAudioData detaches the passed ArrayBuffer in browsers!
      const decoded = await ctx.decodeAudioData(wavBytes.slice(0));
      if (seq !== requestSeq) return { ok: false, reason: 'superseded' };

      const src = ctx.createBufferSource();
      src.buffer = decoded;
      src.connect(analyser);
      activeSource = src;
      const playNow = lastNowSec || performance.now() * 0.001;
      activeSpeaker.mode = 'audio';
      activeSpeaker.audioStartSec = playNow;
      activeSpeaker.audioDurationSec = Math.max(0.25, decoded.duration);
      holdUntilSec = playNow + decoded.duration + 1.5;
      src.onended = () => {
        if (seq !== requestSeq) return;
        activeSource = null;
        if (activeSpeaker) {
          activeSpeaker.mode = 'linger';
          holdUntilSec = (lastNowSec || performance.now() * 0.001) + 1.3;
        }
        onStatus?.({ speaking: false, mode: 'linger', profile, emotion, text: cleanText });
      };
      src.start(0);
      onStatus?.({ speaking: true, mode: 'audio', profile, emotion, durationSec: decoded.duration, text: cleanText });
      return { ok: true, mode: 'audio', profile, emotion, durationSec: decoded.duration };
    } catch (err) {
      if (seq !== requestSeq) return { ok: false, reason: 'superseded' };
      // Graceful automatic fallback to silent text-phoneme lip-sync + full facial expressions!
      const fbNow = lastNowSec || performance.now() * 0.001;
      activeSpeaker.mode = 'text';
      activeSpeaker.audioStartSec = fbNow;
      activeSpeaker.audioDurationSec = track.durationSec;
      holdUntilSec = fbNow + track.durationSec + 1.3;
      onStatus?.({ speaking: true, mode: 'fallback-text', profile, emotion, error: String(err?.message || err), text: cleanText });
      return { ok: true, mode: 'fallback-text', profile, emotion };
    }
  }

  /**
   * Samples smooth 60 fps GPU `speaker0` state for `setCrewFaceState(device, ...)`.
   */
  function sample(nowSec, dtSec = 1 / 60) {
    const dt = Math.max(0.001, Math.min(0.08, Number.isFinite(dtSec) ? dtSec : 1 / 60));
    lastNowSec = Number.isFinite(nowSec) ? nowSec : (lastNowSec + dt);

    if (manualOverride && manualOverride.active) {
      return manualOverride;
    }

    if (!activeSpeaker) return null;
    const spk = activeSpeaker;
    const emo = spk.emotion;

    let tJaw = 0, tRound = 0, tSpread = 0, tPress = 0;
    let tSmile = emo.smile, tFrown = emo.frown;
    let tBrowUp = emo.browRaise, tBrowFur = emo.browFurrow;
    let tSquint = emo.squint, tNod = 0, tTilt = 0;
    let tGazeX = 0, tGazeY = 0;
    let tBrowAsym = 0, tSmirkAsym = 0, tNoseFlare = 0, tLidWiden = 0;
    let tGestId = CO_SPEECH_GESTURE.NONE, tGestInt = 0, tGestPhase = 0;
    let tGestHand = spk.exprStyle?.handedness ?? 1;
    let tHandL = HAND_POSE.RELAXED, tHandR = HAND_POSE.RELAXED;
    let tTorsoLean = 0, tShrug = 0, tBreathPrep = 0;
    let tAimX = 0, tAimY = 0, tAimZ = 0, tAimW = 0;
    let speakingNow = false;
    let activeCue = null;
    let cueLocalPhase = 0;
    const styleAmp = spk.exprStyle?.amp ?? 0.95;

    // Helper: pick active clause cue for timed TTS ('audio'/'text') or live streaming ('live')
    const resolveActiveCue = (prog01) => {
      // Explicit triggerBeat or live streaming cue takes priority while active
      if (spk.liveCue && lastNowSec < (spk.liveCueEndSec || 0)) {
        const dur = Math.max(0.25, spk.liveCueEndSec - spk.liveCueStartSec);
        return { cue: spk.liveCue, phase: Math.max(0, Math.min(1, (lastNowSec - spk.liveCueStartSec) / dur)) };
      }
      if (prog01 != null && Array.isArray(spk.cues) && spk.cues.length) {
        for (let i = 0; i < spk.cues.length; i++) {
          const c = spk.cues[i];
          if (prog01 >= c.p0 && prog01 <= c.p1 + 0.02) {
            const p = (prog01 - c.p0) / Math.max(0.04, c.p1 - c.p0);
            return { cue: c, phase: Math.max(0, Math.min(1, p)) };
          }
        }
      }
      return null;
    };

    if (spk.mode === 'audio' && analyser && activeSource) {
      speakingNow = true;
      analyser.getByteFrequencyData(freqBuf);
      analyser.getByteTimeDomainData(timeBuf);
      const spec = analyzeSpeechSpectrum(freqBuf, timeBuf, audioCtx?.sampleRate ?? 48000);
      const prog = (lastNowSec - spk.audioStartSec) / Math.max(0.1, spk.audioDurationSec);
      const txt = sampleVisemeTrack(spk.track, prog);

      // Fuse live WebAudio FFT (72%) with text-phoneme closure/vowel cues (28%) for razor-accurate lip-sync!
      const bilabialSeal = txt.press > 0.55 ? txt.press : 0;
      tJaw = Math.max(0, spec.jawOpen * 0.75 + txt.jaw * 0.25) * (1 - bilabialSeal * 0.85);
      tRound = Math.min(0.85, spec.lipRound * 0.65 + txt.round * 0.35);
      tSpread = Math.min(0.80, spec.lipSpread * 0.65 + txt.spread * 0.35);
      tPress = Math.max(spec.lipPress, bilabialSeal * 0.88);

      // Syllabic stress prosody -> organic eyebrow lift/knit + conversational head nod & slight tilt!
      const dRms = Math.max(0, spec.rms - cur.prevRms);
      cur.prevRms = spec.rms;
      cur.prosodyPulse = Math.max(cur.prosodyPulse * Math.exp(-dt * 6.5), Math.min(1, dRms * 11 + spec.stress * 0.55));
      const pros = cur.prosodyPulse;
      if (emo.mood === 'grave') {
        tBrowFur = Math.min(0.95, emo.browFurrow + pros * emo.browProsody);
        tBrowUp = emo.browRaise + pros * 0.08;
      } else {
        tBrowUp = Math.min(0.92, emo.browRaise + pros * emo.browProsody);
        tBrowFur = Math.max(0, emo.browFurrow - pros * 0.05);
      }
      // Cheek-tension eye squint on warm smiles, laughter & emphatic vocal peaks!
      if (emo.laugh > 0.1 || emo.smile > 0.35) {
        cur.laughPhase += dt * 11.5;
        const chuckle = emo.laugh > 0.1 ? (0.5 + 0.5 * Math.sin(cur.laughPhase)) * emo.laugh * (0.4 + 0.6 * spec.stress) : 0;
        tSmile = Math.min(0.95, emo.smile + chuckle * 0.20 + spec.stress * 0.08);
        tSquint = Math.min(0.85, emo.squint + chuckle * 0.32 + spec.stress * emo.smile * 0.20);
      }
      tNod = Math.sin(lastNowSec * 3.8) * emo.nodAmp * (0.35 + 0.65 * pros) + pros * 0.022;
      tTilt = Math.sin(lastNowSec * 1.15) * 0.042 * (emo.mood === 'warm' || emo.mood === 'amused' ? 1.25 : 0.8);
      // Brief natural mid-phrase glance while recalling details, returning warmly to eye contact
      const glanceWave = Math.sin(lastNowSec * 0.95) * Math.sin(lastNowSec * 0.37);
      tGazeX = glanceWave > 0.55 ? (glanceWave - 0.55) * 0.14 : 0;
      tGazeY = glanceWave > 0.65 ? (glanceWave - 0.65) * 0.06 : 0;
      const rc = resolveActiveCue(prog);
      if (rc) { activeCue = rc.cue; cueLocalPhase = rc.phase; }
    } else if (spk.mode === 'live') {
      if (spk.liveSpeaking && analyser) {
        speakingNow = true;
        analyser.getByteFrequencyData(freqBuf);
        analyser.getByteTimeDomainData(timeBuf);
        const spec = analyzeSpeechSpectrum(freqBuf, timeBuf, audioCtx?.sampleRate ?? 48000);
        if (spec.rms < 0.012) {
          tJaw = 0; tRound = 0; tSpread = 0; tPress = 0.08;
        } else {
          tJaw = Math.min(0.82, spec.jawOpen * 1.05);
          tRound = Math.min(0.76, spec.lipRound);
          tSpread = Math.min(0.74, spec.lipSpread);
          tPress = spec.lipPress;
        }
        const dRms = Math.max(0, spec.rms - cur.prevRms);
        cur.prevRms = spec.rms;
        cur.prosodyPulse = Math.max(cur.prosodyPulse * Math.exp(-dt * 6.5), Math.min(1, dRms * 12 + spec.stress * 0.58));
        const pros = cur.prosodyPulse;
        if (emo.mood === 'grave') {
          tBrowFur = Math.min(0.94, emo.browFurrow + pros * emo.browProsody);
          tBrowUp = emo.browRaise + pros * 0.08;
        } else {
          tBrowUp = Math.min(0.90, emo.browRaise + pros * emo.browProsody);
          tBrowFur = Math.max(0, emo.browFurrow - pros * 0.05);
        }
        if (emo.laugh > 0.1 || emo.smile > 0.30) {
          cur.laughPhase += dt * 11.5;
          const chuckle = emo.laugh > 0.1 ? (0.5 + 0.5 * Math.sin(cur.laughPhase)) * emo.laugh * (0.4 + 0.6 * spec.stress) : 0;
          tSmile = Math.min(0.95, emo.smile + chuckle * 0.22 + spec.stress * 0.08);
          tSquint = Math.min(0.85, emo.squint + chuckle * 0.34 + spec.stress * emo.smile * 0.22);
        }
        tNod = Math.sin(lastNowSec * 3.8) * emo.nodAmp * (0.35 + 0.65 * pros) + pros * 0.022;
        tTilt = Math.sin(lastNowSec * 1.15) * 0.044 * (emo.mood === 'warm' || emo.mood === 'amused' ? 1.25 : 0.85);
        const glanceWave = Math.sin(lastNowSec * 0.92) * Math.sin(lastNowSec * 0.35);
        tGazeX = glanceWave > 0.58 ? (glanceWave - 0.58) * 0.13 : 0;
        tGazeY = glanceWave > 0.68 ? (glanceWave - 0.68) * 0.05 : 0;
        const rc = resolveActiveCue(null);
        if (rc) {
          activeCue = rc.cue; cueLocalPhase = rc.phase;
        } else {
          // Sustained organic conversational cadence while speaking between semantic keywords (never drops arms between syllables!)
          const phraseIdx = Math.floor(lastNowSec * 0.42) & 1;
          const isOpen = phraseIdx === 0;
          activeCue = {
            gesture: isOpen ? CO_SPEECH_GESTURE.OPEN_PALM : CO_SPEECH_GESTURE.BEAT,
            intensity: 0.74 + 0.24 * pros,
            handedness: isOpen ? 0 : (spk.exprStyle?.handedness ?? 1),
            handL: isOpen ? HAND_POSE.OPEN_PALM : HAND_POSE.PINCH,
            handR: HAND_POSE.OPEN_PALM,
            browAsym: 0, smirkAsym: 0, noseFlare: emo.mood === 'grave' ? 0.25 : 0, lidWiden: pros * 0.14,
            torsoLean: 0.04 + pros * 0.03, shrug: 0, shake: 0, thinkingGlance: 0, aimDir: null,
          };
          cueLocalPhase = 0.25 + 0.50 * (0.5 + 0.5 * Math.sin(lastNowSec * 3.8));
        }
      } else if (spk.liveListening) {
        // Active attentive listening backchanneling while the player speaks into the mic!
        cur.userVoiceEnergy += ((spk.liveUserEnergy || 0) - cur.userVoiceEnergy) * (1 - Math.exp(-dt * 9));
        const uE = cur.userVoiceEnergy;
        tSmile = Math.max(0.14, emo.smile * 0.55 + uE * 0.12);
        tFrown = emo.frown * 0.45;
        tBrowUp = 0.16 + 0.08 * Math.sin(lastNowSec * 0.95) + uE * 0.22;
        tBrowFur = emo.browFurrow * 0.35;
        tSquint = Math.max(0.06, emo.squint * 0.45 + uE * 0.08);
        tNod = (0.024 + uE * 0.045) * Math.sin(lastNowSec * (1.5 + uE * 1.6));
        tTilt = 0.035 * Math.sin(lastNowSec * 0.65);
        tTorsoLean = 0.035 + uE * 0.045; // leans in gently as the captain speaks!
        tBrowAsym = 0.18 * Math.sin(lastNowSec * 0.72) * (0.4 + 0.6 * uE);
        const rc = resolveActiveCue(null);
        if (rc) { activeCue = rc.cue; cueLocalPhase = rc.phase; }
      } else {
        // Engaged pause between turns: warm attentive eye contact
        tSmile = Math.max(0.10, emo.smile * 0.65);
        tFrown = emo.frown * 0.55;
        tBrowUp = Math.max(0.06, emo.browRaise * 0.55);
        tBrowFur = emo.browFurrow * 0.5;
        tSquint = emo.squint * 0.55;
        tTilt = 0.022 * Math.sin(lastNowSec * 0.55);
        const rc = resolveActiveCue(null);
        if (rc) { activeCue = rc.cue; cueLocalPhase = rc.phase; }
      }
    } else if (spk.mode === 'text') {
      const elapsed = lastNowSec - spk.audioStartSec;
      const prog = elapsed / Math.max(0.1, spk.audioDurationSec);
      if (prog >= 1.0) {
        spk.mode = 'linger';
        holdUntilSec = lastNowSec + 1.2;
        onStatus?.({ speaking: false, mode: 'linger', profile: spk.profile, emotion: emo, text: spk.text });
      } else {
        speakingNow = true;
        const txt = sampleVisemeTrack(spk.track, prog);
        const mod = 0.82 + 0.18 * Math.sin(elapsed * 19.0);
        tJaw = txt.jaw * mod;
        tRound = txt.round;
        tSpread = txt.spread;
        tPress = txt.press;
        const pros = txt.accent;
        cur.prosodyPulse = Math.max(cur.prosodyPulse * Math.exp(-dt * 6.5), pros);
        tBrowUp = Math.min(0.90, emo.browRaise + pros * emo.browProsody);
        tBrowFur = emo.mood === 'grave' ? Math.min(0.92, emo.browFurrow + pros * 0.14) : emo.browFurrow;
        tSquint = Math.min(0.80, emo.squint + emo.smile * pros * 0.22);
        tNod = Math.sin(elapsed * 4.2) * emo.nodAmp * (0.4 + 0.6 * pros);
        tTilt = Math.sin(elapsed * 1.1) * 0.038;
        const rc = resolveActiveCue(prog);
        if (rc) { activeCue = rc.cue; cueLocalPhase = rc.phase; }
      }
    } else if (spk.mode === 'preparing') {
      // Gentle anticipatory breath-in & brow lift while waiting <0.5s for TTS audio!
      const waitT = lastNowSec - spk.startSec;
      if (waitT > 8.0) {
        spk.mode = 'text';
        spk.audioStartSec = lastNowSec;
      }
      tSmile = emo.smile * 0.65;
      tFrown = emo.frown * 0.65;
      tBrowUp = emo.browRaise * 0.8 + 0.10;
      tBrowFur = emo.browFurrow * 0.65;
      tSquint = emo.squint * 0.5;
      tLidWiden = 0.22 * Math.min(1, waitT * 3.0);
      tBreathPrep = Math.min(1, waitT * 3.5);
      if (spk.cues?.length) {
        const c0 = spk.cues[0];
        activeCue = { ...c0, intensity: Math.min(0.45, (c0.intensity || 0.8) * 0.45) };
        cueLocalPhase = Math.min(0.18, waitT * 0.4);
      }
    } else if (spk.mode === 'linger') {
      const rem = holdUntilSec - lastNowSec;
      if (rem <= 0) {
        activeSpeaker = null;
        return null;
      }
      const fade = Math.max(0, Math.min(1, rem / 1.3));
      tSmile = emo.smile * fade;
      tFrown = emo.frown * fade;
      tBrowUp = emo.browRaise * fade * 0.5;
      tBrowFur = emo.browFurrow * fade;
      tSquint = emo.squint * fade * 0.6;
    }

    // Apply active co-speech gesture & whole-face acting cue (McNeill prep -> stroke -> hold -> retract envelope!)
    if (speakingNow) {
      const onsetAge = Math.max(0, lastNowSec - (spk.speechOnsetSec ?? spk.audioStartSec ?? lastNowSec));
      if (onsetAge < 0.28) {
        const prep = Math.sin((onsetAge / 0.28) * Math.PI);
        tBreathPrep = Math.max(tBreathPrep, prep * 0.85);
        tLidWiden = Math.max(tLidWiden, prep * 0.20);
      }
    }
    if (activeCue) {
      // Smooth McNeill gesture envelope: brisk prep (0..0.18), sustained expressive stroke+hold (0.18..0.80), smooth retract (0.80..1.0)
      const p = cueLocalPhase;
      const env = p < 0.18 ? (p / 0.18) : (p > 0.80 ? Math.max(0, (1 - p) / 0.20) : 1.0);
      const smoothEnv = env * env * (3 - 2 * env);
      const prosBoost = 0.85 + 0.24 * cur.prosodyPulse;
      tGestId = activeCue.gesture;
      tGestInt = Math.min(1.0, activeCue.intensity * smoothEnv * styleAmp * prosBoost);
      // Stroke wave synced to syllabic prosody + smooth gesture progression
      tGestPhase = Math.max(0, Math.min(1, 0.5 + 0.5 * Math.sin(p * Math.PI * 2.5 - 0.6) * (0.55 + 0.45 * cur.prosodyPulse)));
      tGestHand = activeCue.handedness;
      tHandL = activeCue.handL;
      tHandR = activeCue.handR;
      tBrowAsym = (activeCue.browAsym || 0) * smoothEnv;
      tSmirkAsym = (activeCue.smirkAsym || 0) * smoothEnv;
      tNoseFlare = Math.min(1.0, (activeCue.noseFlare || 0) * smoothEnv * (0.7 + 0.3 * cur.prosodyPulse));
      tLidWiden = Math.max(tLidWiden, (activeCue.lidWiden || 0) * smoothEnv);
      tTorsoLean = (activeCue.torsoLean || 0) * smoothEnv * styleAmp;
      tShrug = (activeCue.shrug || 0) * smoothEnv * styleAmp;
      if ((activeCue.shake || 0) > 0.05) {
        cur.shakePhase += dt * 11.5;
        tGazeX += Math.sin(cur.shakePhase) * 0.08 * activeCue.shake * smoothEnv;
        tTilt += Math.cos(cur.shakePhase) * 0.045 * activeCue.shake * smoothEnv;
      }
      if ((activeCue.thinkingGlance || 0) > 0.1 && p < 0.55) {
        // Real human thinking-gaze aversion: eyes flick briefly up-left while recalling, then lock back on the listener!
        const gEnv = Math.sin((p / 0.55) * Math.PI);
        tGazeX = (tGestHand >= 0 ? -0.20 : 0.20) * activeCue.thinkingGlance * gEnv;
        tGazeY = 0.11 * activeCue.thinkingGlance * gEnv;
      }
      if (Array.isArray(activeCue.aimDir) && activeCue.aimDir.length >= 3) {
        const al = Math.hypot(activeCue.aimDir[0], activeCue.aimDir[1], activeCue.aimDir[2]) || 1;
        tAimX = activeCue.aimDir[0] / al;
        tAimY = activeCue.aimDir[1] / al;
        tAimZ = activeCue.aimDir[2] / al;
        tAimW = smoothEnv;
      }
    }

    // Enforce smooth anatomical coarticulation across all speech modes before low-pass smoothing
    const co = refineVisemeCoarticulation(tJaw, tRound, tSpread, tPress);
    tJaw = co.jaw; tRound = co.round; tSpread = co.spread; tPress = co.press;

    // Fast response for jaw/lips (26/s = ~38ms crisp articulation), smooth organic response for brows/cheeks/head/arms
    const aVis = 1 - Math.exp(-dt * 26);
    const aExp = 1 - Math.exp(-dt * 8.5);
    const aHead = 1 - Math.exp(-dt * 6.0);
    const aGest = 1 - Math.exp(-dt * 7.5);
    cur.jawOpen += (tJaw - cur.jawOpen) * aVis;
    cur.lipRound += (tRound - cur.lipRound) * aVis;
    cur.lipSpread += (tSpread - cur.lipSpread) * aVis;
    cur.lipPress += (tPress - cur.lipPress) * aVis;
    cur.smile += (tSmile - cur.smile) * aExp;
    cur.frown += (tFrown - cur.frown) * aExp;
    cur.browRaise += (tBrowUp - cur.browRaise) * aExp;
    cur.browFurrow += (tBrowFur - cur.browFurrow) * aExp;
    cur.squint += (tSquint - cur.squint) * aExp;
    cur.nod += (tNod - cur.nod) * aHead;
    cur.tilt += (tTilt - cur.tilt) * aHead;
    cur.gazeOffX += (tGazeX - cur.gazeOffX) * aHead;
    cur.gazeOffY += (tGazeY - cur.gazeOffY) * aHead;
    cur.browAsym += (tBrowAsym - cur.browAsym) * aExp;
    cur.smirkAsym += (tSmirkAsym - cur.smirkAsym) * aExp;
    cur.noseFlare += (tNoseFlare - cur.noseFlare) * aExp;
    cur.lidWiden += (tLidWiden - cur.lidWiden) * aExp;
    cur.breathPrep += (tBreathPrep - cur.breathPrep) * aExp;
    // Switch discrete gesture/hand IDs cleanly when active or faded out
    if (tGestInt > 0.04) {
      cur.gestureId = tGestId;
      cur.gestHand = tGestHand;
      cur.handL = tHandL;
      cur.handR = tHandR;
    } else if (cur.gestInt < 0.03) {
      cur.gestureId = CO_SPEECH_GESTURE.NONE;
      cur.handL = HAND_POSE.RELAXED;
      cur.handR = HAND_POSE.RELAXED;
    }
    cur.gestInt += (tGestInt - cur.gestInt) * aGest;
    cur.gestPhase += (tGestPhase - cur.gestPhase) * aGest;
    cur.torsoLean += (tTorsoLean - cur.torsoLean) * aHead;
    cur.shrug += (tShrug - cur.shrug) * aGest;
    cur.aimX += (tAimX - cur.aimX) * aGest;
    cur.aimY += (tAimY - cur.aimY) * aGest;
    cur.aimZ += (tAimZ - cur.aimZ) * aGest;
    cur.aimW += (tAimW - cur.aimW) * aGest;

    return {
      identity: spk.identity,
      active: speakingNow ? 1 : 2,
      viseme: { jawOpen: cur.jawOpen, lipRound: cur.lipRound, lipSpread: cur.lipSpread, lipPress: cur.lipPress },
      expr: { smile: cur.smile, frown: cur.frown, browRaise: cur.browRaise, browFurrow: cur.browFurrow },
      faceAsym: { browAsym: cur.browAsym, smirkAsym: cur.smirkAsym, noseFlare: cur.noseFlare, lidWiden: cur.lidWiden },
      gesture: {
        id: cur.gestureId,
        intensity: cur.gestInt,
        phase: cur.gestPhase,
        handedness: cur.gestHand,
        handL: cur.handL,
        handR: cur.handR,
        torsoLean: cur.torsoLean,
        shrug: cur.shrug,
        aimDir: [cur.aimX, cur.aimY, cur.aimZ],
        aimWeight: cur.aimW,
        breathPrep: cur.breathPrep,
      },
      squint: cur.squint,
      nod: cur.nod,
      tilt: cur.tilt,
      gazeWeight: 1.0,
      gazeOffX: cur.gazeOffX,
      gazeOffY: cur.gazeOffY,
      profile: spk.profile,
      emotion: emo,
      mode: spk.mode,
    };
  }

  /**
   * Drives silent text-viseme lip-sync & subtle command expression on a deck/shipboard speaker
   * (Captain, First Mate, deckhand, or lookout) whose Gemini TTS audio is played spatially by `sceneAudio`.
   * Never interrupts an active live session, Storyteller dialogue, or engaged conversation!
   */
  function pulseDeckLipSync({ speakerIdentity, text, durationSec = 1.4, character = {}, worldContext = {}, profile = null, nowSec = lastNowSec } = {}) {
    const cleanText = String(text ?? '').trim();
    if (!cleanText || speakerIdentity == null) return { ok: false, reason: 'empty' };
    if (activeSpeaker && activeSpeaker.mode !== 'linger' && !activeSpeaker.isDeckPulse) {
      return { ok: false, reason: 'busy' };
    }
    const startSec = Number.isFinite(nowSec) && nowSec > 0 ? nowSec : (lastNowSec || performance.now() * 0.001);
    if (Number.isFinite(nowSec) && nowSec > 0) lastNowSec = nowSec;
    const emotion = classifySpeechEmotion(cleanText, worldContext);
    const resolvedProfile = profile ?? buildCharacterVoiceProfile(character, worldContext, emotion);
    const exprStyle = resolveExpressiveness(resolvedProfile, character);
    const track = buildTextVisemeTrack(cleanText);
    const cues = parseCoSpeechCues(cleanText, emotion, exprStyle.handedness, worldContext);
    const dur = Math.max(0.35, Math.min(8.0, Number(durationSec) || track.durationSec || 1.4));
    activeSpeaker = {
      identity: speakerIdentity >>> 0,
      text: cleanText,
      emotion,
      profile: resolvedProfile,
      exprStyle,
      track,
      cues,
      liveCue: null,
      liveCueStartSec: startSec,
      liveCueEndSec: 0,
      livePendingText: '',
      liveWorldContext: worldContext,
      speechOnsetSec: startSec,
      mode: 'text',
      isDeckPulse: true,
      startSec,
      audioStartSec: startSec,
      audioDurationSec: dur,
      liveSpeaking: false,
      liveListening: false,
      liveUserEnergy: 0,
    };
    holdUntilSec = startSec + dur + 0.5;
    return { ok: true, identity: speakerIdentity >>> 0, durationSec: dur };
  }

  return {
    speak,
    pulseDeckLipSync,
    stop,
    sample,
    triggerBeat,
    beginLiveStream,
    updateLiveStream,
    endLiveStream,
    setActiveIdentity(nextId) {
      if (activeSpeaker && Number.isInteger(nextId) && nextId >= 0) activeSpeaker.identity = nextId >>> 0;
    },
    get enabled() { return voiceEnabled; },
    setEnabled(next) {
      voiceEnabled = Boolean(next);
      if (!voiceEnabled) stopAudio();
    },
    get active() { return activeSpeaker; },
    setOverride(next) { manualOverride = next || null; },
    clearOverride() { manualOverride = null; },
  };
}
