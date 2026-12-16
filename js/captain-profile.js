// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Canonical Captain Identity, Live 48-Locus Diploid Genome Customizer, Continuous Aging Clock,
// and Retire-to-Heir Mendelian Dynasty Succession (AGENTS.md rules 1-3: pure physical biometrics,
// zero ancestry-branching shaders — all appearance traits express through the 64-byte GPU genome).
import {
  HUMAN_GENOME_NUM_LOCI, HUMAN_GENOME_WORDS, HUMAN_LOCUS_INDEX, LOCUS_MODE,
  sampleFounderHumanGenome, recombineHumanGenomes, packHumanGenome, unpackHumanGenome, expressHumanPhenotype,
} from './human-genome.js';
// Stable 23-bit GPU face/emote identity reserved for the player's Captain (right beside
// CREW_FACE_SPEAKER_MATE_ID = 0x3F0001; well above fort/townsfolk batch capacity so
// crewStandGenomes[slot] always resolves the player's live diploid genome).
export const PLAYER_CAPTAIN_FACE_IDENTITY = 0x3F0000;
export const CAPTAIN_DEFAULT_EPOCH_MS = Date.UTC(1550, 2, 24, 8, 0, 0);
export const CAPTAIN_YEAR_MS = 365.2425 * 86_400_000;
export const CAPTAIN_DEFAULT_AGE = 26;
export const CAPTAIN_MIN_AGE = 18;
export const CAPTAIN_MAX_AGE = 82;

// Colonial 1550 groom bitmasks (matching js/crew.js COLONIAL_* constants identically).
const CP_HAIR_CROPPED = 1 << 5;
const CP_HAIR_WAVY = 1 << 6;
const CP_BEARD_POINTED = 1 << 7;
const CP_BEARD_MARINER = 1 << 8;
const CP_BEARD_TERCIO = 1 << 9;
const CP_CAPTAIN_BUN = 1 << 10;
const CP_FEMALE_BUN = 1 << 5;
const CP_FEMALE_COIF = 1 << 6;
const CP_FEMALE_WAVY = 1 << 7;

export const CAPTAIN_ANCESTRIES = Object.freeze([
  Object.freeze({ id: 'iberian', label: 'Iberian', pool: 'iberian_atlantic', defaultSkin: 0.34, defaultCurl: 0.32 }),
  Object.freeze({ id: 'atlantic', label: 'Atlantic-European', pool: 'northern_european', defaultSkin: 0.18, defaultCurl: 0.25 }),
  Object.freeze({ id: 'west-african', label: 'West-African', pool: 'west_central_african', defaultSkin: 0.86, defaultCurl: 0.90 }),
  Object.freeze({ id: 'north-african', label: 'North-African', pool: 'iberian_atlantic', defaultSkin: 0.50, defaultCurl: 0.56 }),
  Object.freeze({ id: 'caribbean', label: 'Caribbean / Indigenous', pool: 'caribbean_taino', defaultSkin: 0.58, defaultCurl: 0.12 }),
  Object.freeze({ id: 'mixed-atlantic', label: 'Mixed-Atlantic', pool: 'mixed_atlantic', defaultSkin: 0.56, defaultCurl: 0.62 }),
]);

export const CAPTAIN_COAT_SWATCHES = Object.freeze([
  Object.freeze({ id: 'navy', label: 'Navy', hex: '#233857', shirt: Object.freeze([0.045, 0.085, 0.175]), trousers: Object.freeze([0.11, 0.10, 0.09]) }),
  Object.freeze({ id: 'crimson', label: 'Crimson', hex: '#7c2420', shirt: Object.freeze([0.23, 0.038, 0.032]), trousers: Object.freeze([0.12, 0.09, 0.075]) }),
  Object.freeze({ id: 'charcoal', label: 'Charcoal', hex: '#2c2e33', shirt: Object.freeze([0.055, 0.058, 0.066]), trousers: Object.freeze([0.09, 0.085, 0.08]) }),
  Object.freeze({ id: 'forest', label: 'Forest', hex: '#224730', shirt: Object.freeze([0.038, 0.115, 0.062]), trousers: Object.freeze([0.14, 0.11, 0.08]) }),
  Object.freeze({ id: 'ivory', label: 'Ivory', hex: '#d8ccb2', shirt: Object.freeze([0.56, 0.50, 0.39]), trousers: Object.freeze([0.13, 0.11, 0.095]) }),
  Object.freeze({ id: 'ochre-gold', label: 'Ochre-Gold', hex: '#a67428', shirt: Object.freeze([0.38, 0.21, 0.045]), trousers: Object.freeze([0.12, 0.095, 0.075]) }),
]);

export const CAPTAIN_HAIR_SWATCHES = Object.freeze([
  Object.freeze({ id: 'jet', label: 'Jet Black', hex: '#1a1715', eu: 14, red: 1 }),
  Object.freeze({ id: 'chestnut', label: 'Chestnut', hex: '#4b2f1d', eu: 10, red: 4 }),
  Object.freeze({ id: 'auburn', label: 'Auburn', hex: '#6b341e', eu: 9, red: 8 }),
  Object.freeze({ id: 'copper', label: 'Copper Ginger', hex: '#8d4322', eu: 6, red: 10 }),
  Object.freeze({ id: 'flaxen', label: 'Flaxen', hex: '#be9854', eu: 3, red: 4 }),
  Object.freeze({ id: 'silver', label: 'Silver-White', hex: '#c8c6bf', eu: 8, red: 2, earlySilver: true }),
]);

export const CAPTAIN_EYE_SWATCHES = Object.freeze([
  Object.freeze({ id: 'dark-brown', label: 'Dark Brown', hex: '#382214', mel: 14, ring: 7 }),
  Object.freeze({ id: 'hazel', label: 'Amber Hazel', hex: '#7a5926', mel: 8, ring: 12 }),
  Object.freeze({ id: 'green', label: 'Sea Green', hex: '#466b4c', mel: 4, ring: 13 }),
  Object.freeze({ id: 'blue', label: 'Atlantic Blue', hex: '#3b648c', mel: 2, ring: 4 }),
]);

// Shared compMask Hair & Beard Contract (verified against js/hair-continuum.js types 0..11):
//   Bits 0..2 = hairCode (1..5), Bits 6..7 = beardCode (0..3), Bit 8 (256) = explicit beard flag.
export const COMP_EXPLICIT_BEARD_BIT = 256;

export const CAPTAIN_HAIR_STYLES_FEMALE = Object.freeze([
  Object.freeze({ id: 'bun', label: 'Mariner Bun', code: 1 }),
  Object.freeze({ id: 'wavy', label: 'Wavy Loose', code: 2 }),
  Object.freeze({ id: 'braids', label: 'Crown Braids', code: 3 }),
  Object.freeze({ id: 'long', label: 'Long Flowing', code: 4 }),
  Object.freeze({ id: 'cropped', label: 'Short Cropped', code: 5 }),
]);

export const CAPTAIN_HAIR_STYLES_MALE = Object.freeze([
  Object.freeze({ id: 'wavy', label: 'Wavy Shoulder', code: 1 }),
  Object.freeze({ id: 'cropped', label: 'Cropped Sailor', code: 2 }),
  Object.freeze({ id: 'queue', label: 'Mariner Queue', code: 3 }),
  Object.freeze({ id: 'long', label: 'Long Locks', code: 4 }),
  Object.freeze({ id: 'close', label: 'Close Shorn', code: 5 }),
]);

export const CAPTAIN_FACIAL_HAIR = Object.freeze([
  Object.freeze({ id: 'none', label: 'Clean-Shaven', code: 0 }),
  Object.freeze({ id: 'tercio', label: 'Tercio Mustache', code: 1 }),
  Object.freeze({ id: 'pointed', label: 'Pointed Vandyke', code: 2 }),
  Object.freeze({ id: 'mariner', label: 'Full Mariner', code: 3 }),
]);

const CP_FIRST_NAMES_FEMALE = Object.freeze([
  'Inês', 'Beatriz', 'Catarina', 'Leonor', 'Maria', 'Isabel', 'Margarida', 'Constança', 'Guiomar', 'Helena', 'Clara', 'Joana',
]);
const CP_FIRST_NAMES_MALE = Object.freeze([
  'Diogo', 'Duarte', 'Fernão', 'Vasco', 'Gonçalo', 'Álvaro', 'Nuno', 'Tomás', 'Rui', 'Afonso', 'Pedro', 'Martim',
]);
const CP_SURNAMES = Object.freeze([
  'Vasconcelos', 'Almeida', 'Mendes', 'Teixeira', 'Nogueira', 'Fonseca', 'Azevedo', 'Cabral', 'Pacheco', 'Moura', 'Ribeiro', 'Câmara',
]);

const cpClamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const cpAllele = (v) => Math.max(0, Math.min(15, Math.round(v))) | 0;
const cpHash = (seed, salt = 0) => {
  let h = (Math.imul((seed | 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((salt | 0) + 17, 0xc2b2ae35)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0x297a2d39) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
};

export function ageFromBirthDate(birthDateMs, dateMs = CAPTAIN_DEFAULT_EPOCH_MS, fallback = CAPTAIN_DEFAULT_AGE) {
  if (!Number.isFinite(birthDateMs) || !Number.isFinite(dateMs)) return fallback;
  const yrs = (dateMs - birthDateMs) / CAPTAIN_YEAR_MS;
  return cpClamp(Math.floor(yrs + 1e-6), 1, 99);
}

export function birthDateForAge(ageYears, dateMs = CAPTAIN_DEFAULT_EPOCH_MS) {
  const safeDate = Number.isFinite(dateMs) ? dateMs : CAPTAIN_DEFAULT_EPOCH_MS;
  const age = cpClamp(Number(ageYears) || CAPTAIN_DEFAULT_AGE, 1, 95);
  return Math.round(safeDate - age * CAPTAIN_YEAR_MS);
}

export function captainAgeAt(profile, dateMs = CAPTAIN_DEFAULT_EPOCH_MS) {
  return ageFromBirthDate(profile?.birthDateMs, dateMs, CAPTAIN_DEFAULT_AGE);
}

export function captainHonorifics(profile) {
  const female = profile?.sex !== 'male';
  return {
    sex: female ? 'female' : 'male',
    title: female ? 'Capitã' : 'Capitão',
    address: female ? 'Ma’am' : 'Sir',
    pronounSubj: female ? 'she' : 'he',
    pronounObj: female ? 'her' : 'him',
    pronounPoss: female ? 'her' : 'his',
    voiceHint: female ? 'female' : 'male',
  };
}

export function captainLifeStageLabel(age) {
  const a = Number(age) || CAPTAIN_DEFAULT_AGE;
  if (a < 23) return 'Young Master';
  if (a < 36) return 'Prime';
  if (a < 54) return 'Seasoned';
  if (a < 68) return 'Veteran';
  return 'Elder Sea-Dog';
}

export function genomeToHex(genome) {
  const words = packHumanGenome(genome);
  let hex = '';
  for (let i = 0; i < HUMAN_GENOME_WORDS; i++) {
    hex += (words[i] >>> 0).toString(16).padStart(8, '0');
  }
  return hex;
}

export function hexToGenome(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-fA-F]{128}$/.test(hex)) return null;
  const words = new Uint32Array(HUMAN_GENOME_WORDS);
  for (let i = 0; i < HUMAN_GENOME_WORDS; i++) {
    words[i] = parseInt(hex.slice(i * 8, i * 8 + 8), 16) >>> 0;
  }
  return unpackHumanGenome(words, 0);
}

function cpSetLocus(genome, locusName, val01, spread = 0) {
  const idx = HUMAN_LOCUS_INDEX[locusName];
  if (idx == null) return;
  const target = cpClamp(val01, 0, 1) * 15;
  const lo = cpAllele(target - spread);
  const hi = cpAllele(target + spread);
  genome.maternal[idx] = lo;
  genome.paternal[idx] = genome.sexXY && idx >= 42 && idx <= 45 ? 0 : hi;
}

function cpSampleAncestryGenome(ancestryId, seed, sexXY) {
  if (ancestryId === 'mixed-atlantic') {
    const mo = sampleFounderHumanGenome('iberian_atlantic', seed ^ 0x1357, { sexXY: false, personId: 1 });
    const fa = sampleFounderHumanGenome('west_central_african', seed ^ 0x2468, { sexXY: true, personId: 2 });
    return recombineHumanGenomes(mo, fa, seed ^ 0x9abc, { childId: 10, sexXY, mutationRate: 0.005 });
  }
  const entry = CAPTAIN_ANCESTRIES.find((a) => a.id === ancestryId) ?? CAPTAIN_ANCESTRIES[0];
  const g = sampleFounderHumanGenome(entry.pool, seed, { sexXY, personId: 10 });
  if (ancestryId === 'north-african') {
    // Maghreb / Andalusi allele profile within the standard 48-locus diploid table.
    cpSetLocus(g, 'skin_eumelanin_a', 0.48, 1);
    cpSetLocus(g, 'skin_eumelanin_b', 0.50, 1);
    cpSetLocus(g, 'hair_eumelanin', 0.88, 1);
    cpSetLocus(g, 'hair_curl_kink', 0.56, 1);
    cpSetLocus(g, 'iris_eumelanin', 0.82, 1);
  }
  return g;
}

/**
 * Builds or updates a 48-locus diploid genome matching the captain's customizer sliders,
 * preserving inherited facial/skeletal alleles when `baseGenome` is supplied (e.g. for an Heir!).
 */
export function buildCaptainGenome(profile, baseGenome = null) {
  const sexXY = profile?.sex === 'male';
  const seed = Number.isInteger(profile?.seed) ? profile.seed : 15501;
  const g = baseGenome
    ? {
        ...baseGenome,
        maternal: new Uint8Array(baseGenome.maternal),
        paternal: new Uint8Array(baseGenome.paternal),
        sexXY,
      }
    : cpSampleAncestryGenome(profile?.ancestry ?? 'iberian', seed, sexXY);

  // Align sex chromosomes cleanly if sex was toggled.
  g.sexXY = sexXY;
  for (let i = 42; i <= 45; i++) {
    if (sexXY) {
      g.paternal[i] = 0;
    } else if (g.paternal[i] === 0) {
      g.paternal[i] = g.maternal[i];
    }
  }
  for (let i = 46; i <= 47; i++) {
    g.maternal[i] = 0;
    g.paternal[i] = sexXY ? Math.max(6, g.paternal[i] || 9) : 0;
  }

  // Map appearance controls cleanly into physical diploid loci (zero ancestry branches in GPU shaders).
  if (Number.isFinite(profile?.skinTone)) {
    const sk = cpClamp(profile.skinTone, 0.05, 0.96);
    cpSetLocus(g, 'skin_eumelanin_a', sk, 0.6);
    cpSetLocus(g, 'skin_eumelanin_b', cpClamp(sk * 0.96 + 0.02, 0.04, 0.96), 0.6);
  }
  if (Number.isFinite(profile?.stature)) {
    const st = cpClamp(profile.stature, 0, 1);
    cpSetLocus(g, 'stature_axial', st, 0.5);
    cpSetLocus(g, 'limb_allometry', cpClamp(0.25 + st * 0.55, 0, 1), 0.5);
  }
  if (Number.isFinite(profile?.build)) {
    const bd = cpClamp(profile.build, 0, 1);
    cpSetLocus(g, 'mesomorphy_muscle', cpClamp(0.2 + bd * 0.72, 0, 1), 0.6);
    cpSetLocus(g, 'endomorphy_adiposity', cpClamp(0.15 + bd * 0.65, 0, 1), 0.6);
    cpSetLocus(g, 'skeletal_robusticity', cpClamp(0.2 + bd * 0.65, 0, 1), 0.6);
  }
  const hairSw = CAPTAIN_HAIR_SWATCHES.find((h) => h.id === profile?.hairColor);
  if (hairSw) {
    cpSetLocus(g, 'hair_eumelanin', hairSw.eu / 15, 0);
    cpSetLocus(g, 'hair_pheomelanin_red', hairSw.red / 15, 0);
    if (hairSw.earlySilver) {
      cpSetLocus(g, 'canities_graying_onset', 0.0, 0);
    }
  }
  if (Number.isFinite(profile?.hairCurl)) {
    cpSetLocus(g, 'hair_curl_kink', cpClamp(profile.hairCurl, 0, 1), 0.4);
  }
  const eyeSw = CAPTAIN_EYE_SWATCHES.find((e) => e.id === profile?.eyeColor);
  if (eyeSw) {
    cpSetLocus(g, 'iris_eumelanin', eyeSw.mel / 15, 0);
    cpSetLocus(g, 'iris_pheomelanin_ring', eyeSw.ring / 15, 0);
  }
  // Male facial hair intensity influences androgen beard locus cleanly.
  if (sexXY) {
    const fh = profile?.facialHair ?? 'pointed';
    const bVal = fh === 'none' ? 0.08 : fh === 'tercio' ? 0.55 : fh === 'pointed' ? 0.75 : 0.92;
    cpSetLocus(g, 'x_facial_hair_pattern', bVal, 0);
  }
  return g;
}

export function captainGroomMaskForProfile(profile) {
  const female = profile?.sex !== 'male';
  if (female) {
    const st = profile?.hairStyle ?? 'bun';
    if (st === 'wavy' || st === 'long') return CP_FEMALE_WAVY;
    if (st === 'braids' || st === 'coif') return CP_FEMALE_COIF;
    if (st === 'cropped') return 0;
    return CP_CAPTAIN_BUN;
  }
  let mask = 0;
  const st = profile?.hairStyle ?? 'wavy';
  if (st === 'wavy' || st === 'long' || st === 'queue') mask |= CP_HAIR_WAVY;
  else if (st === 'cropped') mask |= CP_HAIR_CROPPED;
  const fh = profile?.facialHair ?? 'pointed';
  if (fh === 'pointed') mask |= CP_BEARD_POINTED;
  else if (fh === 'mariner') mask |= CP_BEARD_MARINER;
  else if (fh === 'tercio') mask |= CP_BEARD_TERCIO;
  return mask;
}

/**
 * Encodes live Captain hair & beard choices into the shared 15-bit GPU `compMask`:
 *   bits 0..2 = hairCode (1..5), bits 6..7 = beardCode (0..3), bit 8 (256) = explicit beard flag.
 * Matches `crewContinuumHairStand` in `js/wgsl/crew-continuum.js` & `js/hair-continuum.js` types 0..11.
 */
export function captainCompMaskForProfile(profile) {
  const male = profile?.sex === 'male';
  const styles = male ? CAPTAIN_HAIR_STYLES_MALE : CAPTAIN_HAIR_STYLES_FEMALE;
  const rawStyle = profile?.hairStyle === 'coif' ? 'braids' : profile?.hairStyle;
  const hairEntry = styles.find((s) => s.id === rawStyle) ?? styles[0];
  const hairCode = (hairEntry?.code ?? 1) & 7;
  if (!male) return hairCode;
  const fhEntry = CAPTAIN_FACIAL_HAIR.find((f) => f.id === profile?.facialHair) ?? CAPTAIN_FACIAL_HAIR[0];
  const beardCode = (fhEntry?.code ?? 0) & 3;
  return (hairCode | (beardCode << 6) | COMP_EXPLICIT_BEARD_BIT) >>> 0;
}

export function captainCoatColors(coatColorId = 'navy') {
  return CAPTAIN_COAT_SWATCHES.find((c) => c.id === coatColorId) ?? CAPTAIN_COAT_SWATCHES[0];
}

export function createDefaultCaptainProfile({
  dateMs = CAPTAIN_DEFAULT_EPOCH_MS,
  sex = 'female',
  name = null,
  ancestry = 'iberian',
  seed = 15501,
} = {}) {
  const isMale = sex === 'male';
  const anc = CAPTAIN_ANCESTRIES.find((a) => a.id === ancestry) ?? CAPTAIN_ANCESTRIES[0];
  const base = {
    name: name || (isMale ? 'Diogo Vasconcelos' : 'Inês Vasconcelos'),
    sex: isMale ? 'male' : 'female',
    birthDateMs: birthDateForAge(CAPTAIN_DEFAULT_AGE, dateMs),
    ancestry: anc.id,
    skinTone: anc.defaultSkin,
    stature: 0.52,
    build: 0.48,
    hairColor: 'jet',
    hairCurl: anc.defaultCurl,
    hairStyle: isMale ? 'wavy' : 'bun',
    facialHair: isMale ? 'pointed' : 'none',
    eyeColor: 'dark-brown',
    coatColor: 'navy',
    seed: Number.isInteger(seed) ? seed : 15501,
    genomeHex: '',
  };
  const g = buildCaptainGenome(base);
  base.genomeHex = genomeToHex(g);
  return base;
}

export function randomizeCaptainProfile({
  dateMs = CAPTAIN_DEFAULT_EPOCH_MS,
  seed = Math.floor(Math.random() * 1e9),
  sex = null,
  ancestry = null,
} = {}) {
  const pick = (arr, salt) => arr[cpHash(seed, salt) % arr.length];
  const chosenSex = sex === 'male' || sex === 'female' ? sex : (cpHash(seed, 1) % 2 === 0 ? 'female' : 'male');
  const anc = (ancestry && CAPTAIN_ANCESTRIES.find((a) => a.id === ancestry)) || pick(CAPTAIN_ANCESTRIES, 2);
  const firstPool = chosenSex === 'male' ? CP_FIRST_NAMES_MALE : CP_FIRST_NAMES_FEMALE;
  const name = `${pick(firstPool, 3)} ${pick(CP_SURNAMES, 4)}`;
  const age = 22 + (cpHash(seed, 5) % 26); // 22..47
  const skinJitter = ((cpHash(seed, 6) % 21) - 10) * 0.014;
  const curlJitter = ((cpHash(seed, 7) % 21) - 10) * 0.018;
  const styles = chosenSex === 'male' ? CAPTAIN_HAIR_STYLES_MALE : CAPTAIN_HAIR_STYLES_FEMALE;
  const pickWeighted = (pairs, salt) => {
    const total = pairs.reduce((s, p) => s + p[1], 0);
    let r = (cpHash(seed, salt) % total);
    for (const [id, w] of pairs) {
      r -= w;
      if (r < 0) return id;
    }
    return pairs[0][0];
  };
  const hairPools = {
    'west-african': [['jet', 92], ['chestnut', 8]],
    'caribbean': [['jet', 92], ['chestnut', 8]],
    'north-african': [['jet', 68], ['chestnut', 32]],
    'mixed-atlantic': [['jet', 56], ['chestnut', 34], ['auburn', 10]],
    'iberian': [['jet', 42], ['chestnut', 38], ['auburn', 12], ['flaxen', 8]],
    'atlantic': [['chestnut', 32], ['flaxen', 26], ['auburn', 18], ['jet', 16], ['copper', 8]],
  };
  const eyePools = {
    'west-african': [['dark-brown', 95], ['hazel', 5]],
    'caribbean': [['dark-brown', 95], ['hazel', 5]],
    'north-african': [['dark-brown', 74], ['hazel', 22], ['green', 4]],
    'mixed-atlantic': [['dark-brown', 62], ['hazel', 28], ['green', 10]],
    'iberian': [['dark-brown', 55], ['hazel', 30], ['green', 11], ['blue', 4]],
    'atlantic': [['blue', 32], ['hazel', 26], ['green', 22], ['dark-brown', 20]],
  };
  const hairId = pickWeighted(hairPools[anc.id] ?? hairPools.iberian, 8);
  const eyeId = pickWeighted(eyePools[anc.id] ?? eyePools.iberian, 9);
  const hairSw = CAPTAIN_HAIR_SWATCHES.find((h) => h.id === hairId) ?? CAPTAIN_HAIR_SWATCHES[0];
  const eyeSw = CAPTAIN_EYE_SWATCHES.find((e) => e.id === eyeId) ?? CAPTAIN_EYE_SWATCHES[0];
  const prof = {
    name,
    sex: chosenSex,
    birthDateMs: birthDateForAge(age, dateMs),
    ancestry: anc.id,
    skinTone: +cpClamp(anc.defaultSkin + skinJitter, 0.08, 0.94).toFixed(2),
    stature: +(0.25 + (cpHash(seed, 10) % 55) * 0.01).toFixed(2),
    build: +(0.25 + (cpHash(seed, 11) % 55) * 0.01).toFixed(2),
    hairColor: hairSw.id,
    hairCurl: +cpClamp(anc.defaultCurl + curlJitter, 0.05, 0.95).toFixed(2),
    hairStyle: pick(styles, 12).id,
    facialHair: chosenSex === 'male' ? pick(CAPTAIN_FACIAL_HAIR, 13).id : 'none',
    eyeColor: eyeSw.id,
    coatColor: pick(CAPTAIN_COAT_SWATCHES, 14).id,
    seed: (seed | 0) || 15501,
    genomeHex: '',
  };
  prof.genomeHex = genomeToHex(buildCaptainGenome(prof));
  return prof;
}

export function normalizeCaptainProfile(raw, dateMs = CAPTAIN_DEFAULT_EPOCH_MS) {
  const def = createDefaultCaptainProfile({ dateMs });
  if (!raw || typeof raw !== 'object') return def;
  const sex = raw.sex === 'male' ? 'male' : 'female';
  const anc = CAPTAIN_ANCESTRIES.some((a) => a.id === raw.ancestry) ? raw.ancestry : def.ancestry;
  const validStyles = sex === 'male' ? CAPTAIN_HAIR_STYLES_MALE : CAPTAIN_HAIR_STYLES_FEMALE;
  const migratedStyle = raw.hairStyle === 'coif' ? 'braids' : raw.hairStyle;
  const hairStyle = validStyles.some((s) => s.id === migratedStyle) ? migratedStyle : validStyles[0].id;
  const facialHair = sex === 'male' && CAPTAIN_FACIAL_HAIR.some((f) => f.id === raw.facialHair)
    ? raw.facialHair
    : (sex === 'male' ? 'pointed' : 'none');
  const hairColor = CAPTAIN_HAIR_SWATCHES.some((h) => h.id === raw.hairColor) ? raw.hairColor : def.hairColor;
  const eyeColor = CAPTAIN_EYE_SWATCHES.some((e) => e.id === raw.eyeColor) ? raw.eyeColor : def.eyeColor;
  const coatColor = CAPTAIN_COAT_SWATCHES.some((c) => c.id === raw.coatColor) ? raw.coatColor : def.coatColor;
  const birthDateMs = Number.isFinite(raw.birthDateMs)
    ? Math.round(raw.birthDateMs)
    : birthDateForAge(Number.isFinite(raw.age) ? raw.age : CAPTAIN_DEFAULT_AGE, dateMs);
  const name = typeof raw.name === 'string' && raw.name.trim()
    ? raw.name.trim().slice(0, 42)
    : (sex === 'male' ? 'Diogo Vasconcelos' : 'Inês Vasconcelos');
  const out = {
    name,
    sex,
    birthDateMs,
    ancestry: anc,
    skinTone: Number.isFinite(raw.skinTone) ? +cpClamp(raw.skinTone, 0.05, 0.96).toFixed(2) : def.skinTone,
    stature: Number.isFinite(raw.stature) ? +cpClamp(raw.stature, 0, 1).toFixed(2) : def.stature,
    build: Number.isFinite(raw.build) ? +cpClamp(raw.build, 0, 1).toFixed(2) : def.build,
    hairColor,
    hairCurl: Number.isFinite(raw.hairCurl) ? +cpClamp(raw.hairCurl, 0, 1).toFixed(2) : def.hairCurl,
    hairStyle,
    facialHair,
    eyeColor,
    coatColor,
    seed: Number.isInteger(raw.seed) ? raw.seed : def.seed,
    genomeHex: typeof raw.genomeHex === 'string' && /^[0-9a-fA-F]{128}$/.test(raw.genomeHex) ? raw.genomeHex : '',
  };
  if (!out.genomeHex) out.genomeHex = genomeToHex(buildCaptainGenome(out));
  return out;
}

export function normalizeDynasty(raw) {
  const gen = Number.isFinite(raw?.generation) ? Math.max(1, Math.round(raw.generation)) : 1;
  const ancestors = Array.isArray(raw?.ancestors)
    ? raw.ancestors.filter((a) => a && typeof a === 'object' && a.name).slice(-16).map((a) => ({
        name: String(a.name).slice(0, 42),
        sex: a.sex === 'male' ? 'male' : 'female',
        generation: Number.isFinite(a.generation) ? Math.max(1, Math.round(a.generation)) : 1,
        birthYear: Number.isFinite(a.birthYear) ? Math.round(a.birthYear) : 1524,
        retiredYear: Number.isFinite(a.retiredYear) ? Math.round(a.retiredYear) : 1550,
        ageAtRetirement: Number.isFinite(a.ageAtRetirement) ? Math.round(a.ageAtRetirement) : 45,
        portName: String(a.portName ?? 'Lisbon'),
        worth: Number.isFinite(a.worth) ? Math.round(a.worth) : 0,
        portsVisited: Number.isFinite(a.portsVisited) ? Math.round(a.portsVisited) : 0,
        prizesTaken: Number.isFinite(a.prizesTaken) ? Math.round(a.prizesTaken) : 0,
        genomeHex: typeof a.genomeHex === 'string' ? a.genomeHex : '',
      }))
    : [];
  return { generation: Math.max(gen, ancestors.length + 1), ancestors };
}

function cpInferHairSwatch(genome) {
  const hEu = 0.5 * (genome.maternal[HUMAN_LOCUS_INDEX.hair_eumelanin] + genome.paternal[HUMAN_LOCUS_INDEX.hair_eumelanin]);
  const hRed = 0.5 * (genome.maternal[HUMAN_LOCUS_INDEX.hair_pheomelanin_red] + genome.paternal[HUMAN_LOCUS_INDEX.hair_pheomelanin_red]);
  if (hEu >= 12) return 'jet';
  if (hRed >= 11 && hEu <= 6) return 'copper';
  if (hRed >= 8 && hEu <= 9) return 'auburn';
  if (hEu <= 4.5) return 'flaxen';
  return 'chestnut';
}

function cpInferEyeSwatch(genome) {
  const mel = 0.5 * (genome.maternal[HUMAN_LOCUS_INDEX.iris_eumelanin] + genome.paternal[HUMAN_LOCUS_INDEX.iris_eumelanin]);
  const ring = 0.5 * (genome.maternal[HUMAN_LOCUS_INDEX.iris_pheomelanin_ring] + genome.paternal[HUMAN_LOCUS_INDEX.iris_pheomelanin_ring]);
  if (mel >= 10) return 'dark-brown';
  if (mel >= 6) return 'hazel';
  return ring >= 8 ? 'green' : 'blue';
}

/**
 * Performs true biological 48-locus Mendelian meiosis (`recombineHumanGenomes`) between the
 * retiring Captain and a spouse, advancing the calendar until the Heir comes of age (20–24).
 */
export function createHeirFromCaptain(retiringProfile, {
  dateMs = CAPTAIN_DEFAULT_EPOCH_MS,
  heirName = null,
  heirSex = null,
  spouseAncestry = null,
  dynasty = null,
  portName = 'Lisbon',
  worth = 0,
  portsVisited = 0,
  prizesTaken = 0,
  seed = null,
} = {}) {
  const normCap = normalizeCaptainProfile(retiringProfile, dateMs);
  const normDyn = normalizeDynasty(dynasty);
  const capGenome = hexToGenome(normCap.genomeHex) ?? buildCaptainGenome(normCap);
  const crossSeed = Number.isInteger(seed) ? seed : ((normCap.seed ^ (normDyn.generation * 2654435761)) >>> 0);
  const spAnc = spouseAncestry && CAPTAIN_ANCESTRIES.some((a) => a.id === spouseAncestry)
    ? spouseAncestry
    : normCap.ancestry;
  const spouseSexXY = normCap.sex !== 'male';
  const spouseGenome = cpSampleAncestryGenome(spAnc, crossSeed ^ 0x51a7, spouseSexXY);
  const chosenSex = heirSex === 'male' || heirSex === 'female'
    ? heirSex
    : (cpHash(crossSeed, 31) % 2 === 0 ? 'female' : 'male');

  const mother = normCap.sex === 'female' ? capGenome : spouseGenome;
  const father = normCap.sex === 'male' ? capGenome : spouseGenome;
  const childGenome = recombineHumanGenomes(mother, father, crossSeed, {
    childId: normDyn.generation + 100,
    sexXY: chosenSex === 'male',
    mutationRate: 0.015,
  });

  // Fast-forward 18..22 years until the Heir comes of age at 20..24.
  const yearsPassed = 18 + (cpHash(crossSeed, 37) % 5);
  const nextDateMs = Math.round(dateMs + yearsPassed * CAPTAIN_YEAR_MS);
  const heirAge = 20 + (cpHash(crossSeed, 41) % 4);

  const surname = normCap.name.trim().split(/\s+/).slice(-1)[0] || 'Vasconcelos';
  const firstPool = chosenSex === 'male' ? CP_FIRST_NAMES_MALE : CP_FIRST_NAMES_FEMALE;
  const pickFirst = firstPool[cpHash(crossSeed, 43) % firstPool.length];
  const resolvedName = (typeof heirName === 'string' && heirName.trim())
    ? heirName.trim().slice(0, 42)
    : `${pickFirst} ${surname}`;

  // Extract visible slider equivalents directly from the recombined diploid child genome.
  const avg01 = (locusName) => {
    const idx = HUMAN_LOCUS_INDEX[locusName];
    return cpClamp((childGenome.maternal[idx] + childGenome.paternal[idx]) / 30, 0, 1);
  };
  const heirSkin = +cpClamp(0.54 * avg01('skin_eumelanin_a') + 0.46 * avg01('skin_eumelanin_b'), 0.05, 0.96).toFixed(2);
  const heirStature = +avg01('stature_axial').toFixed(2);
  const heirBuild = +cpClamp(0.55 * avg01('mesomorphy_muscle') + 0.45 * avg01('endomorphy_adiposity'), 0, 1).toFixed(2);
  const heirCurl = +avg01('hair_curl_kink').toFixed(2);
  const heirProfile = {
    name: resolvedName,
    sex: chosenSex,
    birthDateMs: birthDateForAge(heirAge, nextDateMs),
    ancestry: spAnc === normCap.ancestry ? normCap.ancestry : 'mixed-atlantic',
    skinTone: heirSkin,
    stature: heirStature,
    build: heirBuild,
    hairColor: cpInferHairSwatch(childGenome),
    hairCurl: heirCurl,
    hairStyle: chosenSex === 'male' ? 'wavy' : 'bun',
    facialHair: chosenSex === 'male' ? 'pointed' : 'none',
    eyeColor: cpInferEyeSwatch(childGenome),
    coatColor: normCap.coatColor,
    seed: (crossSeed + 7919) | 0,
    genomeHex: genomeToHex(childGenome),
  };

  const retYear = new Date(dateMs).getUTCFullYear();
  const birthYear = new Date(normCap.birthDateMs).getUTCFullYear();
  const ancestor = {
    name: normCap.name,
    sex: normCap.sex,
    generation: normDyn.generation,
    birthYear,
    retiredYear: retYear,
    ageAtRetirement: captainAgeAt(normCap, dateMs),
    portName: String(portName || 'Lisbon'),
    worth: Math.round(worth),
    portsVisited: Math.round(portsVisited),
    prizesTaken: Math.round(prizesTaken),
    genomeHex: normCap.genomeHex,
  };
  const nextDynasty = {
    generation: normDyn.generation + 1,
    ancestors: [...normDyn.ancestors, ancestor].slice(-16),
  };
  return { heirProfile, ancestor, dynasty: nextDynasty, yearsPassed, nextDateMs };
}

/**
 * Applies a Captain profile onto a live ship or ashore actor (genome, biometrics, age, coat dye,
 * skin/hair RGB, groom mask, and reserved PLAYER_CAPTAIN_FACE_IDENTITY).
 */
export function applyCaptainProfileToActor(actor, profile, dateMs = CAPTAIN_DEFAULT_EPOCH_MS) {
  if (!actor || !profile) return null;
  const norm = normalizeCaptainProfile(profile, dateMs);
  const genome = hexToGenome(norm.genomeHex) ?? buildCaptainGenome(norm);
  const age = captainAgeAt(norm, dateMs);
  const bio = expressHumanPhenotype(genome, { ageYears: age, activity: 0.72 });
  const coat = captainCoatColors(norm.coatColor);
  const groom = captainGroomMaskForProfile(norm);
  const compMask = captainCompMaskForProfile(norm);

  actor.name = norm.name;
  actor.sex = norm.sex;
  actor.birthDateMs = norm.birthDateMs;
  actor.genome = genome;
  actor.biometrics = bio;
  actor.soul = { ...(actor.soul ?? {}), id: PLAYER_CAPTAIN_FACE_IDENTITY, name: norm.name, sex: norm.sex === 'male' ? 'm' : 'f', age, genome };
  actor.faceIdentity = PLAYER_CAPTAIN_FACE_IDENTITY;
  actor.shirt = [...coat.shirt];
  actor.trousers = [...coat.trousers];
  actor.skin = [...bio.skinRGB];
  actor.hair = [...bio.hairRGB];
  actor.dress = groom;
  actor.compMask = compMask;
  actor.face = [
    +(1 + 0.04 * bio.cephalicIndex).toFixed(3),
    +(1 + 0.04 * bio.mandibleBreadth).toFixed(3),
    +(0.004 * bio.noseTipProjection).toFixed(4),
    +(0.92 + 0.08 * bio.palpebralHeight).toFixed(3),
  ];
  return { profile: norm, genome, biometrics: bio, age };
}

/** Compact URL query serialization (`cap=`) for shareable captain looks. */
export function compactProfileToUrlParam(profile, dateMs = CAPTAIN_DEFAULT_EPOCH_MS) {
  if (!profile) return '';
  const p = normalizeCaptainProfile(profile, dateMs);
  const age = captainAgeAt(p, dateMs);
  return [
    p.sex === 'male' ? 'm' : 'f',
    age,
    p.ancestry,
    Math.round(p.skinTone * 100),
    Math.round(p.stature * 100),
    Math.round(p.build * 100),
    p.hairColor,
    Math.round(p.hairCurl * 100),
    p.hairStyle,
    p.facialHair,
    p.eyeColor,
    p.coatColor,
    encodeURIComponent(p.name),
  ].join('.');
}

export function parseProfileFromUrlParam(str, dateMs = CAPTAIN_DEFAULT_EPOCH_MS) {
  if (typeof str !== 'string' || !str.trim()) return null;
  const parts = str.split('.');
  if (parts.length < 12) return null;
  const [sx, ageStr, ancestry, sk, st, bd, hairColor, hc, hairStyle, facialHair, eyeColor, coatColor, ...nameParts] = parts;
  let name = '';
  try { name = decodeURIComponent(nameParts.join('.')); } catch { name = nameParts.join('.'); }
  const age = cpClamp(Number(ageStr) || CAPTAIN_DEFAULT_AGE, CAPTAIN_MIN_AGE, CAPTAIN_MAX_AGE);
  return normalizeCaptainProfile({
    sex: sx === 'm' ? 'male' : 'female',
    birthDateMs: birthDateForAge(age, dateMs),
    ancestry,
    skinTone: (Number(sk) || 34) / 100,
    stature: (Number(st) || 52) / 100,
    build: (Number(bd) || 48) / 100,
    hairColor,
    hairCurl: (Number(hc) || 32) / 100,
    hairStyle,
    facialHair,
    eyeColor,
    coatColor,
    name: name || undefined,
  }, dateMs);
}
