import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAPTAIN_ANCESTRIES,
  CAPTAIN_COAT_SWATCHES,
  CAPTAIN_DEFAULT_EPOCH_MS,
  CAPTAIN_EYE_SWATCHES,
  CAPTAIN_FACIAL_HAIR,
  CAPTAIN_HAIR_STYLES_FEMALE,
  CAPTAIN_HAIR_STYLES_MALE,
  CAPTAIN_HAIR_SWATCHES,
  CAPTAIN_YEAR_MS,
  PLAYER_CAPTAIN_FACE_IDENTITY,
  ageFromBirthDate,
  applyCaptainProfileToActor,
  birthDateForAge,
  buildCaptainGenome,
  captainAgeAt,
  captainHonorifics,
  captainLifeStageLabel,
  compactProfileToUrlParam,
  createDefaultCaptainProfile,
  createHeirFromCaptain,
  genomeToHex,
  hexToGenome,
  normalizeCaptainProfile,
  parseProfileFromUrlParam,
  randomizeCaptainProfile,
} from '../js/captain-profile.js';
import {
  EMOTE_FLAG_FEMALE_FLAIR,
  EMOTE_FLAG_LOOP,
  PLAYER_EMOTES,
  createPlayerEmoteController,
  decodeEmotePacket,
  encodeEmotePacket,
  parseEmoteVoiceCommand,
  pickNearbyEmoteReactions,
} from '../js/player-emotes.js';
import { expressHumanPhenotype, HUMAN_GENOME_NUM_LOCI } from '../js/human-genome.js';
import { CAREER_SAVE_VERSION, createCareerStore, parseCareerSave } from '../js/career-save.js';
import { createCareerPort } from '../js/career-port.js';
import { NEW_WORLD_ERA } from '../js/career-era.js';
import { refreshTownsfolkAges } from '../js/board-folk.js';
import { WALKER_WORDS } from '../js/town-streets.js';
import { answerCitizenQuestion, evaluateMateCandidate } from '../js/ashore-discourse.js';

const EPOCH_1550 = CAPTAIN_DEFAULT_EPOCH_MS;

test('captain profile defaults, live genome sliders, hex and URL round-trip', () => {
  const def = createDefaultCaptainProfile({ dateMs: EPOCH_1550 });
  assert.equal(def.sex, 'female');
  assert.equal(PLAYER_CAPTAIN_FACE_IDENTITY, 0x3F0000);
  assert.equal(Math.round(captainAgeAt(def, EPOCH_1550)), 26);
  assert.equal(CAPTAIN_ANCESTRIES.length, 6);
  assert.equal(CAPTAIN_COAT_SWATCHES.length, 6);
  assert.equal(CAPTAIN_HAIR_SWATCHES.length, 6);
  assert.equal(CAPTAIN_EYE_SWATCHES.length, 4);
  assert.ok(CAPTAIN_HAIR_STYLES_FEMALE.length >= 3);
  assert.ok(CAPTAIN_HAIR_STYLES_MALE.length >= 3);
  assert.ok(CAPTAIN_FACIAL_HAIR.length >= 4);

  const g = buildCaptainGenome(def);
  assert.equal(g.maternal.length, HUMAN_GENOME_NUM_LOCI);
  assert.equal(g.paternal.length, HUMAN_GENOME_NUM_LOCI);
  const hex = genomeToHex(g);
  const decoded = hexToGenome(hex);
  assert.ok(decoded);
  assert.deepEqual(Array.from(decoded.maternal), Array.from(g.maternal));
  assert.deepEqual(Array.from(decoded.paternal), Array.from(g.paternal));

  // Phenotype sliders drive real continuous 48-locus biometrics.
  const lightShort = normalizeCaptainProfile({ ...def, skinTone: 0.08, stature: 0.05, build: 0.1, hairCurl: 0.05, genomeHex: null }, EPOCH_1550);
  const darkTall = normalizeCaptainProfile({ ...def, skinTone: 0.94, stature: 0.96, build: 0.9, hairCurl: 0.95, genomeHex: null }, EPOCH_1550);
  const pLight = expressHumanPhenotype(buildCaptainGenome(lightShort), { ageYears: 26 });
  const pDark = expressHumanPhenotype(buildCaptainGenome(darkTall), { ageYears: 26 });
  const luma = (rgb) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  assert.ok(pDark.statureM > pLight.statureM + 0.08, `expected stature slider to raise height (${pDark.statureM} vs ${pLight.statureM})`);
  assert.ok(luma(pDark.skinRGB) < luma(pLight.skinRGB) - 0.12, `expected skin slider to deepen melanin (${luma(pDark.skinRGB)} vs ${luma(pLight.skinRGB)})`);
  assert.ok(pDark.hairCurlKink > pLight.hairCurlKink + 0.25, `expected curl slider to curl hair (${pDark.hairCurlKink} vs ${pLight.hairCurlKink})`);

  // Compact URL param round-trip preserves full customization.
  const custom = normalizeCaptainProfile({
    name: 'Beatriz Câmara',
    sex: 'female',
    birthDateMs: birthDateForAge(44, EPOCH_1550),
    ancestry: 'west-african',
    skinTone: 0.85,
    stature: 0.72,
    build: 0.61,
    hairColor: 'copper',
    hairCurl: 0.88,
    hairStyle: 'braids',
    facialHair: 'none',
    eyeColor: 'green',
    coatColor: 'crimson',
  }, EPOCH_1550);
  const encoded = compactProfileToUrlParam(custom, EPOCH_1550);
  assert.ok(encoded.length > 0 && encoded.length < 180);
  const parsed = parseProfileFromUrlParam(encoded, EPOCH_1550);
  assert.ok(parsed);
  assert.equal(parsed.name, 'Beatriz Câmara');
  assert.equal(parsed.sex, 'female');
  assert.equal(parsed.ancestry, 'west-african');
  assert.equal(parsed.coatColor, 'crimson');
  assert.equal(parsed.hairColor, 'copper');
  assert.equal(parsed.eyeColor, 'green');
  assert.equal(parsed.hairStyle, 'braids');
  assert.equal(normalizeCaptainProfile({ sex: 'female', hairStyle: 'coif' }, EPOCH_1550).hairStyle, 'braids');
  assert.equal(Math.round(captainAgeAt(parsed, EPOCH_1550)), 44);

  // Applying profile to an actor populates GPU genome, colors, dress, and identity.
  const actor = { role: 'Captain', shirt: [0, 0, 0], trousers: [0, 0, 0], skin: [0, 0, 0], hair: [0, 0, 0], face: [0, 0, 0, 0] };
  applyCaptainProfileToActor(actor, custom, EPOCH_1550);
  assert.equal(actor.sex, 'female');
  assert.equal(actor.name, 'Beatriz Câmara');
  assert.equal(actor.faceIdentity, PLAYER_CAPTAIN_FACE_IDENTITY);
  assert.equal(actor.genome.maternal.length, HUMAN_GENOME_NUM_LOCI);
  assert.equal(Math.round(actor.soul.age), 44);

  const randMale = randomizeCaptainProfile({ sex: 'male', dateMs: EPOCH_1550, seed: 4242 });
  assert.equal(randMale.sex, 'male');
  assert.ok(randMale.genomeHex.length > 0);
});

test('pre-1970 continuous aging clock and townsfolk GPU ageByte refresh', () => {
  const birth = birthDateForAge(26, EPOCH_1550);
  assert.ok(birth < 0, '1550 timestamps are negative ms before 1970');
  assert.equal(Math.round(ageFromBirthDate(birth, EPOCH_1550)), 26);
  const twentyYearsLater = EPOCH_1550 + 20 * CAPTAIN_YEAR_MS;
  assert.equal(Math.round(ageFromBirthDate(birth, twentyYearsLater)), 46);
  const fortyYearsLater = EPOCH_1550 + 40 * CAPTAIN_YEAR_MS;
  assert.equal(Math.round(ageFromBirthDate(birth, fortyYearsLater)), 66);

  assert.equal(captainLifeStageLabel(22), 'Young Master');
  assert.equal(captainLifeStageLabel(34), 'Prime');
  assert.equal(captainLifeStageLabel(48), 'Seasoned');
  assert.equal(captainLifeStageLabel(59), 'Veteran');
  assert.equal(captainLifeStageLabel(70), 'Elder Sea-Dog');

  // Construct synthetic streets buffer with 2 townsfolk and verify word 11 bits 8..15 update in place.
  const walkers = new Float32Array(2 * WALKER_WORDS);
  const u32 = new Uint32Array(walkers.buffer);
  const sexFlag0 = 0 | (1 << 16); // male + mount flag
  const sexFlag1 = 1 | (1 << 5);  // female + vendor/custom flag
  u32[11] = sexFlag0 | (25 << 8);
  u32[WALKER_WORDS + 11] = sexFlag1 | (40 << 8);
  const streets = {
    people: 2,
    walkers,
    souls: [
      { id: 10, name: 'João', age: 25, sex: 'm' },
      { id: 11, name: 'Maria', age: 40, sex: 'f' },
    ],
  };

  assert.equal(refreshTownsfolkAges(streets, EPOCH_1550, EPOCH_1550), false, 'no-op on initial year');
  assert.equal(refreshTownsfolkAges(streets, EPOCH_1550 + 20 * CAPTAIN_YEAR_MS, EPOCH_1550), true, 'updates on +20y');
  assert.equal(streets.souls[0].age, 45);
  assert.equal(streets.souls[1].age, 60);
  assert.equal((u32[11] >>> 8) & 0xff, 45);
  assert.equal((u32[WALKER_WORDS + 11] >>> 8) & 0xff, 60);
  // Low/high flag bits preserved intact.
  assert.equal(u32[11] & ~(0xff << 8), sexFlag0);
  assert.equal(u32[WALKER_WORDS + 11] & ~(0xff << 8), sexFlag1);
  // Repeating in same year is O(1) no-op.
  assert.equal(refreshTownsfolkAges(streets, EPOCH_1550 + 20 * CAPTAIN_YEAR_MS, EPOCH_1550), false);
});

test('Mendelian Retire-to-Heir succession preserves fleet/purse and persists in career-save v1', () => {
  const founder = createDefaultCaptainProfile({ dateMs: EPOCH_1550, sex: 'female', name: 'Inês Vasconcelos' });
  const agedDateMs = EPOCH_1550 + 34 * CAPTAIN_YEAR_MS; // age 60
  const { heirProfile: heir, dynasty, yearsPassed, nextDateMs } = createHeirFromCaptain(founder, {
    dateMs: agedDateMs,
    heirName: 'Beatriz Vasconcelos',
    heirSex: 'female',
    spouseAncestry: 'west-african',
    dynasty: { generation: 1, ancestors: [] },
    worth: 3400,
    portName: 'Lisboa',
    seed: 777,
  });
  const heirAge = Math.round(captainAgeAt(heir, nextDateMs));

  assert.ok(yearsPassed >= 18 && yearsPassed <= 22);
  assert.equal(dynasty.generation, 2);
  assert.equal(dynasty.ancestors.length, 1);
  assert.equal(dynasty.ancestors[0].name, 'Inês Vasconcelos');
  assert.equal(dynasty.ancestors[0].worth, 3400);
  assert.equal(heir.name, 'Beatriz Vasconcelos');
  assert.equal(heir.sex, 'female');
  assert.ok(heirAge >= 20 && heirAge <= 28);
  assert.ok(nextDateMs > agedDateMs + 17 * CAPTAIN_YEAR_MS);

  // Verify Mendelian allele inheritance: at every non-mutated locus, maternal/paternal allele matches founder!
  const gParent = buildCaptainGenome(founder);
  const gHeir = hexToGenome(heir.genomeHex);
  assert.ok(gHeir);
  let matchedLoci = 0;
  for (let l = 0; l < HUMAN_GENOME_NUM_LOCI; l++) {
    const pA = gParent.maternal[l], pB = gParent.paternal[l];
    const hA = gHeir.maternal[l], hB = gHeir.paternal[l];
    if (hA === pA || hA === pB || hB === pA || hB === pB) matchedLoci++;
  }
  assert.ok(matchedLoci >= HUMAN_GENOME_NUM_LOCI - 4, `expected Mendelian inheritance across 48 loci, got ${matchedLoci}/${HUMAN_GENOME_NUM_LOCI}`);

  // Full career-port + career-save round-trip.
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(k, String(v)); },
    removeItem: (k) => { mem.delete(k); },
  };
  const store = createCareerStore({ storage, session: storage });
  const voyage = { shipName: 'Niña', modelId: 'nina', dateMs: agedDateMs, dayAtSea: 120 };
  const boat = { modelId: 'nina', cargoTonnes: 0, provisionDays: 30, damage: { hullIntegrity: 1 } };
  const lisbon = { id: 'lisbon', name: 'Lisboa', latitude: 38.707, longitude: -9.136, crown: 'portugal', baseTier: 3 };
  store.claim();
  store.write({ voyage, career: { purse: 2150, refits: { 'expanded-hold': true }, captainProfile: founder } });

  let succeededEvent = null;
  let daysPassed = 0;
  const port = createCareerPort({
    era: NEW_WORLD_ERA,
    store,
    boat,
    getVoyage: () => voyage,
    getPort: () => lisbon,
    getPorts: () => [lisbon],
    capacityOf: () => 40,
    hullMassOf: () => 50000,
    passDays: (d) => { daysPassed += d; voyage.dateMs += d * 86_400_000; },
    onHeirSucceeded: (ev) => { succeededEvent = ev; },
  });

  const res = port.passHelmToHeir({ heirName: 'Duarte Vasconcelos', heirSex: 'male', spouseAncestry: 'iberian', seed: 99 });
  assert.equal(res.ok, true);
  assert.ok(succeededEvent && succeededEvent.heir.name === 'Duarte Vasconcelos');
  assert.ok(daysPassed >= 18 * 365);
  assert.equal(port.purse, 2150, 'heir inherits purse intact');
  assert.deepEqual(port.ledger.refits, { 'expanded-hold': true }, 'heir inherits refits intact');
  assert.equal(port.getDynasty().generation, 2);

  // Save serialization stays CAREER_SAVE_VERSION === 1 and round-trips profile + dynasty.
  const raw = JSON.stringify({ version: CAREER_SAVE_VERSION, voyage, career: port.ledger });
  const parsed = parseCareerSave(raw);
  const reloaded = store.read();
  assert.equal(parsed.version, CAREER_SAVE_VERSION);
  assert.equal(CAREER_SAVE_VERSION, 1);
  assert.equal(parsed.career.captainProfile.name, 'Duarte Vasconcelos');
  assert.equal(parsed.career.captainProfile.sex, 'male');
  assert.equal(parsed.career.dynasty.generation, 2);
  assert.equal(parsed.career.dynasty.ancestors.length, 1);
  assert.equal(reloaded.career.captainProfile.name, 'Duarte Vasconcelos');
  assert.equal(reloaded.career.dynasty.generation, 2);
});

test('206-bone GPU emote controller, contract IDs 1..10, zero-alloc sample, packet codec, reactions, and voice parser', () => {
  // Exact cross-branch GPU emote ID contract (#347).
  const expectedKeys = ['wave', 'dance_jig', 'bow', 'cheer', 'clap', 'salute', 'laugh', 'point', 'shrug', 'facepalm'];
  assert.equal(PLAYER_EMOTES.length, 10);
  PLAYER_EMOTES.forEach((em, idx) => {
    assert.equal(em.id, idx + 1);
    assert.equal(em.key, expectedKeys[idx]);
  });
  assert.equal(PLAYER_EMOTES[1].loop, true, 'dance_jig loops until canceled');

  const nearby = [
    { identity: 101, sex: 'male', distM: 3.2 },
    { identity: 102, sex: 'female', distM: 5.5 },
    { identity: 103, sex: 'male', distM: 8.1 },
    { identity: 104, sex: 'female', distM: 10.5 },
    { identity: 105, sex: 'male', distM: 25.0 },
  ];
  const reacted = pickNearbyEmoteReactions(4, nearby, { maxReactors: 3, maxDistM: 11 });
  assert.equal(reacted.length, 3, 'caps nearby reactions at 3 slots (slots 1..3)');
  assert.equal(reacted[0].identity, 101);

  const sentPackets = [];
  const ctl = createPlayerEmoteController({
    getCaptainIdentity: () => PLAYER_CAPTAIN_FACE_IDENTITY,
    getCaptainSex: () => 'female',
    getNearbyActors: () => nearby,
    onEmotePacket: (pkt) => sentPackets.push(pkt),
  });

  ctl.trigger('dance_jig', 10.0);
  assert.equal(ctl.isActive(), true);
  assert.equal(sentPackets.length, 1);

  // Packet round-trip for future multiplayer sync.
  const decoded = decodeEmotePacket(sentPackets[0]);
  assert.ok(decoded);
  assert.equal(decoded.identity, PLAYER_CAPTAIN_FACE_IDENTITY);
  assert.equal(decoded.emoteId, 2);
  assert.equal(Boolean(decoded.flags & EMOTE_FLAG_FEMALE_FLAIR), true);
  assert.equal(Boolean(decoded.flags & EMOTE_FLAG_LOOP), true);

  // Zero per-frame allocation check: repeated sample() reuses same array and slot objects.
  const s1 = ctl.sample(11.0);
  assert.ok(s1.length >= 1 && s1.length <= 4);
  assert.equal(s1[0].identity, PLAYER_CAPTAIN_FACE_IDENTITY);
  assert.equal(s1[0].emoteId, 2);
  assert.ok(s1[0].intensity > 0.9);
  const refArr = s1;
  const refSlot0 = s1[0];
  const s2 = ctl.sample(11.5);
  assert.strictEqual(s2, refArr, 'reuses output array without per-frame allocation');
  assert.strictEqual(s2[0], refSlot0, 'reuses pre-allocated slot object');

  // Remote peer packet joins slot 1..3 alongside local captain.
  const remotePkt = encodeEmotePacket({ identity: 0x3E1234, emoteId: 6, flags: 0, startedAtSec: 12.0 });
  assert.equal(ctl.applyRemotePacket(remotePkt, 12.0), true);
  const s3 = ctl.sample(12.5);
  assert.ok(s3.some((r) => r.identity === 0x3E1234 && r.emoteId === 6));

  // Cancel clears local active emote.
  assert.equal(ctl.cancel(13.0), true);
  assert.equal(ctl.isActive(), false);

  // Spoken/typed voice command parser.
  assert.equal(parseEmoteVoiceCommand('Dance a hornpipe jig!')?.emote?.key, 'dance_jig');
  assert.equal(parseEmoteVoiceCommand('Wave hello to the quay')?.emote?.key, 'wave');
  assert.equal(parseEmoteVoiceCommand('Salute the governor')?.emote?.key, 'salute');
  assert.equal(parseEmoteVoiceCommand('Cheer hurrah for the prize!')?.emote?.key, 'cheer');
  assert.equal(parseEmoteVoiceCommand('Give a courtly bow')?.emote?.key, 'bow');
  assert.equal(parseEmoteVoiceCommand('Facepalm')?.emote?.key, 'facepalm');
  assert.equal(parseEmoteVoiceCommand('Stop dancing')?.action, 'stop');
  assert.equal(parseEmoteVoiceCommand('Sail southwest toward Madeira'), null);
});

test('ashore discourse honors Capitã/Capitão, veteran age, and dynasty lineage while staying backward-compatible', () => {
  const soul = { id: 512, name: 'Lopo Pescador', age: 29, sex: 'm', role: 'fisher' };
  const card = {
    facts: { Home: 'timber-framed house', Wife: 'Inês Costa', Living: 'fisher: about 6 crowns a year here' },
    household: [{ name: 'Lopo Pescador', age: 29 }, { name: 'Inês Costa', age: 27 }],
    skills: [{ skill: 'craft', ability: 'master' }],
    nature: 'warm',
    learning: 'master craft',
  };

  assert.equal(captainHonorifics({ sex: 'female' }).title, 'Capitã');
  assert.equal(captainHonorifics({ sex: 'male' }).title, 'Capitão');

  const femGreeting = answerCitizenQuestion({
    question: 'Good morning',
    soul,
    card,
    portName: 'Lisboa',
    era: NEW_WORLD_ERA,
    captain: { name: 'Inês Vasconcelos', sex: 'female', age: 62, generation: 1 },
  });
  assert.match(femGreeting.text, /Capitã/);
  assert.match(femGreeting.text, /silver|seasoned/i);

  const maleHeirGreeting = answerCitizenQuestion({
    question: 'Good morning',
    soul,
    card,
    portName: 'Lisboa',
    era: NEW_WORLD_ERA,
    captain: { name: 'Duarte Vasconcelos', sex: 'male', age: 24, generation: 2 },
  });
  assert.match(maleHeirGreeting.text, /Capitão/);
  assert.match(maleHeirGreeting.text, /house’s pennant/i);

  const defaultEv = evaluateMateCandidate({ ...soul, age: 62 }, card, { era: NEW_WORLD_ERA, portName: 'Lisboa' });
  assert.match(defaultEv.declineLine, /captain/);
});
