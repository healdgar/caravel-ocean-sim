// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Unit tests for the unified GPU facial expression & lip-sync rig, character-grounded Gemini 3.8 Flash TTS
// voice/accent director, acoustic viseme & micro-expression engine, and dev server /api/tts validation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import zlib from 'node:zlib';
import {
  CONTINUUM_HEADER,
  CONTINUUM_CLUSTER_WORDS,
  CONTINUUM_VERTEX_WORDS,
  unpackContinuumVertex,
  unpackContinuumUV,
} from '../js/continuum-format.js';
import { readGLB } from '../js/gltf.js';
import { CREW_CONTINUUM_BODIES } from '../js/crew-continuum.js';
import {
  TTS_ALLOWED_VOICES,
  resolveMotherTongue,
  classifySpeechEmotion,
  buildCharacterVoiceProfile,
  buildTextVisemeTrack,
  analyzeSpeechSpectrum,
  refineVisemeCoarticulation,
  createFacialSpeech,
} from '../js/facial-speech.js';
import { createStoryteller } from '../js/storyteller.js';
import {
  LIVE_CHAT_DOCK_MINIMIZED_KEY,
  LIVE_CHAT_DOCK_WIDTH,
  LIVE_CHAT_DOCK_MINI_HEIGHT,
  computeLiveChatLayout,
  createLiveChatDock,
} from '../js/live-chat-dock.js';
import {
  assessNpcTimePressure,
  buildNpcLiveInstruction,
  buildNpcLiveTools,
  classifyNpcVoiceAuthority,
  downsampleFloat32ToInt16Base64,
  decodePcm24kBase64ToFloat32,
  createGeminiLiveController,
} from '../js/gemini-live.js';
import { TOWNSFOLK_WALK } from '../js/wgsl/townsfolk.js';
import {
  CREW_CONTINUUM_MATERIAL,
  CREW_FACE_SPEAKER_MATE_ID,
  CREW_FACE_UNIFORM_FLOATS,
  crewContinuumStandWGSL,
} from '../js/wgsl/crew-continuum.js';
import { CREW_CONTINUUM_RIG_VEC4S, crewContinuumRig } from '../js/crew-continuum.js';
import { CREW_JOINT_COUNT, CREW_SLOT } from '../js/crew-skeleton.js';
import { createDevServer } from '../server.mjs';

test('character voice director grounds voice and accent in gender, age, mother tongue, role and experience', () => {
  const lisbonMate = buildCharacterVoiceProfile(
    {
      id: 4821, name: 'Millán Bueno', sex: 'm', age: 41, role: 'boatman', port: 'Lisboa',
      about: { nature: 'steady, proud', learning: 'skilled craft' },
    },
    { now: { voyage: { daysOut: 18 } } },
    classifySpeechEmotion('The wind is fresh from the southwest, captain. She has it on the quarter: her best point.'),
  );
  assert.ok(TTS_ALLOWED_VOICES.includes(lisbonMate.voice), `valid voice: ${lisbonMate.voice}`);
  assert.match(lisbonMate.style, /41-year-old man from Lisboa/i);
  assert.match(lisbonMate.style, /Portuguese/i);
  assert.match(lisbonMate.style, /boatman/i);
  assert.match(lisbonMate.style, /skilled craft/i);
  assert.match(lisbonMate.style, /18 days out at sea/i);
  assert.match(lisbonMate.style, /steady, proud/i);

  // Female Scottish mate gets a distinct female voice + Scots accent
  const leithMate = buildCharacterVoiceProfile(
    { id: 91, name: 'Mairi Fraser', sex: 'f', age: 23, role: 'fisher', port: 'Leith' },
    {},
    classifySpeechEmotion('There is pestilence in the town: I would not linger.'),
  );
  assert.ok(['Zephyr', 'Leda', 'Despina', 'Callirrhoe', 'Aoede', 'Kore'].includes(leithMate.voice), `female voice: ${leithMate.voice}`);
  assert.match(leithMate.style, /23-year-old woman from Leith/i);
  assert.match(leithMate.style, /Scots|Scottish/i);
  assert.match(leithMate.style, /grave/i);

  // Indigenous Algonquian mate gets respectful woodlands cadence from cultureId
  const abenakiMate = buildCharacterVoiceProfile(
    { id: 77, name: 'Taignoagny', sex: 'm', age: 29, role: 'hunter', port: 'Stadacona', people: 'abenaki-algonquian' },
    {},
  );
  assert.equal(resolveMotherTongue({ people: 'abenaki-algonquian' }), 'algonquian');
  assert.match(abenakiMate.style, /Algonquian/i);

  // Deterministic voice choice for the same character across repeated calls
  const again = buildCharacterVoiceProfile(
    { id: 4821, name: 'Millán Bueno', sex: 'm', age: 41, role: 'boatman', port: 'Lisboa' },
    {},
  );
  assert.equal(again.voice, lisbonMate.voice);
});

test('sentiment classifier drives frown/furrow on warnings, Duchenne smile/squint on warmth, and brow lift on briefings', () => {
  const warning = classifySpeechEmotion('There is pestilence in the town: I would not linger. The water is the worry.');
  assert.equal(warning.mood, 'grave');
  assert.ok(warning.frown > 0.4 && warning.browFurrow > 0.5 && warning.smile === 0);

  const warm = classifySpeechEmotion('Aye, captain. She has it on the quarter: her best point, and a fair wind home!');
  assert.ok(warm.mood === 'warm' || warm.mood === 'amused');
  assert.ok(warm.smile > 0.45, 'warm smile engaged');
  assert.ok(warm.squint > 0.30, 'Duchenne cheek-tension eye squint engaged');
  assert.equal(warm.frown, 0);

  const brief = classifySpeechEmotion('By my reckoning we are in 38° 42′ N, 9° 08′ W, captain. Lisboa bears northeast.');
  assert.equal(brief.mood, 'alert');
  assert.ok(brief.browRaise > 0.25);
});

test('text viseme track separates bilabial closures from open vowels and speech spectrum produces bounded visemes', () => {
  const track = buildTextVisemeTrack('By my reckoning, boom! Port helm.');
  assert.ok(track.events.length > 10 && track.durationSec > 1.0);
  assert.ok(track.events.some((e) => e.press > 0.7 && e.jaw < 0.05), 'bilabial M/B/P closes lips cleanly');
  assert.ok(track.events.some((e) => e.round > 0.5), 'rounded O/U vowels detected');
  assert.ok(track.events.some((e) => e.pause), 'punctuation pauses close mouth');

  const silence = analyzeSpeechSpectrum(new Uint8Array(256), new Uint8Array(512).fill(128));
  assert.equal(silence.jawOpen, 0);
  const loudFreq = new Uint8Array(256);
  for (let i = 3; i < 25; i++) loudFreq[i] = 210; // strong vowel formants
  const loudTime = new Uint8Array(512);
  for (let i = 0; i < 512; i++) loudTime[i] = Math.round(128 + 90 * Math.sin(i * 0.25));
  const voiced = analyzeSpeechSpectrum(loudFreq, loudTime, 48000);
  assert.ok(voiced.jawOpen > 0.45 && voiced.jawOpen <= 0.85, `bounded jawOpen: ${voiced.jawOpen}`);
  assert.ok(voiced.stress > 0.3);
});

test('createFacialSpeech gracefully falls back to text visemes and drives eyebrows/squint when TTS is offline', async () => {
  const speech = createFacialSpeech({
    fetchFn: async () => ({ ok: false, status: 503 }),
    enabled: true,
  });
  const res = await speech.speak({
    speakerIdentity: CREW_FACE_SPEAKER_MATE_ID,
    text: 'Aye, captain! Fair wind and a quiet town ahead.',
    character: { id: 1, name: 'Tomás', sex: 'm', age: 38, role: 'first mate', port: 'Lisboa' },
    nowSec: 10.0,
  });
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'fallback-text');
  let maxJaw = 0, maxSmile = 0, maxSquint = 0, maxBrow = 0;
  for (let i = 0; i < 60; i++) {
    const s = speech.sample(10.0 + i * (1 / 30), 1 / 30);
    assert.ok(s && s.identity === CREW_FACE_SPEAKER_MATE_ID);
    maxJaw = Math.max(maxJaw, s.viseme.jawOpen);
    maxSmile = Math.max(maxSmile, s.expr.smile);
    maxSquint = Math.max(maxSquint, s.squint);
    maxBrow = Math.max(maxBrow, s.expr.browRaise);
  }
  assert.ok(maxJaw > 0.25, `jaw moves during speech (${maxJaw})`);
  assert.ok(maxSmile > 0.4, `smile engaged (${maxSmile})`);
  assert.ok(maxSquint > 0.25, `cheek-tension squint engaged (${maxSquint})`);
  assert.ok(maxBrow > 0.20, `eyebrows active during speech (${maxBrow})`);
});

test('GPU facial rig WGSL, rig pivot table, and oral-cavity shading honor TBDR & Pillar 4 contracts', () => {
  const ashore = crewContinuumStandWGSL(true);
  const afloat = crewContinuumStandWGSL(false);
  for (const wgsl of [ashore, afloat]) {
    assert.match(wgsl, /struct\s+CrewFaceUniform/);
    assert.match(wgsl, /@binding\(11\)\s+var<uniform>\s+crewStandFace:CrewFaceUniform;/);
    assert.match(wgsl, /crewStandFaceW/);
    assert.match(wgsl, /j>=10u&&j<=22u/);
    // Count storage buffers in compute stand: must remain <= 8 (AGENTS.md rule 2)
    const storageCount = (wgsl.match(/var<storage,/g) || []).length;
    assert.ok(storageCount <= 8, `storage buffers (${storageCount}) <= 8`);
    // Explicit speaker identity guard so untagged deckhands never mirror a townsperson's speech
    assert.match(wgsl, /let\s+isSpk0\s*=\s*idRaw0!=0u&&/);
  }
  // Afloat stand MUST remain Frame-binding-free (Pillar 4 contract)
  assert.ok(!/@binding\(0\)\s+var<uniform>\s+F:Frame;/.test(afloat));
  assert.equal(CREW_FACE_UNIFORM_FLOATS, 96);

  const mat = CREW_CONTINUUM_MATERIAL.wgsl();
  assert.match(mat, /let\s+inMouthUV\s*=/);
  assert.match(mat, /let\s+isTeeth\s*=/);
  assert.ok(!/\bdiscard\b/.test(mat.replace(/\/\/[^\n]*/g, '')), 'zero discard in fragment shader');

  // Rig uniform includes exact 13 facial joint rest pivots + all 93 per-body bind-space joint rest pivots
  assert.equal(CREW_CONTINUUM_RIG_VEC4S, 1 + CREW_JOINT_COUNT + 13 + CREW_JOINT_COUNT);
  const fakeManifest = {
    rig: { slack: 0.25, spheres: Array.from({ length: CREW_JOINT_COUNT }, (_, j) => [j * 0.01, 1.5, 0.02, 0.1]) },
  };
  const restPlaces = new Float32Array(CREW_JOINT_COUNT * 4);
  restPlaces.set([0.005, 1.602, 0.041, 1], CREW_SLOT.FACIAL_C_Jaw * 4);
  const rig = crewContinuumRig(fakeManifest, restPlaces);
  assert.equal(rig.length, CREW_CONTINUUM_RIG_VEC4S * 4);
  const jawPivotOff = (1 + CREW_JOINT_COUNT) * 4;
  assert.ok(Math.abs(rig[jawPivotOff] - 0.005) < 1e-6);
  assert.ok(Math.abs(rig[jawPivotOff + 1] - 1.602) < 1e-6);
  assert.ok(Math.abs(rig[jawPivotOff + 2] - 0.041) < 1e-6);
});

test('dev server /api/tts rejects empty text and malformed JSON cleanly', async () => {
  const srv = createDevServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  const post = (body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/tts', method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(body);
  });
  try {
    const badJson = await post('not-json');
    assert.equal(badJson.status, 400);
    const empty = await post(JSON.stringify({ text: '   ' }));
    assert.equal(empty.status, 400);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('all 15 human continuum bodies carry physical 3D eyeballs and physical 3D mouths', () => {
  assert.equal(CREW_CONTINUUM_BODIES.length, 15);
  for (const { id } of CREW_CONTINUUM_BODIES) {
    const manifest = JSON.parse(readFileSync(`assets/crew/continuum/${id}/manifest.json`, 'utf8'));
    assert.equal(manifest.has3DEyeballs, true, `${id} must have physical 3D eyeballs`);
    assert.equal(manifest.has3DMouth, true, `${id} must have physical 3D mouth, teeth & tongue`);
  }
});

test('Gemini 4 Live persona grounding, PCM codecs, non-blocking tools, and live facial stream', async () => {
  const { profile, systemInstruction } = buildNpcLiveInstruction({
    character: { id: 77, name: 'Inês Ferreira', sex: 'f', age: 29, role: 'cooper', port: 'Lisboa' },
    card: {
      facts: { Home: 'Alfama quarter', Husband: 'Diogo', Living: 'about 14 crowns a year' },
      household: [{ name: 'Inês Ferreira', age: 29, place: 'wife' }, { name: 'Diogo', age: 33, place: 'husband' }],
      skills: [{ skill: 'cooperage', ability: 'skilled' }],
      nature: 'sharp-witted and warm',
      life: ['Born spring 1521, AD 1521'],
    },
    doing: 'walking toward the Ribeira quay',
    worldContext: { town: { name: 'Lisboa', ruler: 'King João III' }, now: { date: 'May 1550', stores: { waterDays: 12, foodDays: 14 } } },
  });
  assert.equal(profile.sex, 'female');
  assert.equal(profile.tongue, 'European Portuguese');
  assert.match(systemInstruction, /Inês Ferreira/);
  assert.match(systemInstruction, /Alfama quarter/);
  assert.match(systemInstruction, /sharp-witted and warm/);
  assert.match(systemInstruction, /King João III/);
  assert.match(systemInstruction, /Iberian Portuguese accent/);

  // Role-gated voice authority & tool sets:
  // 1. First Mate: ALL navigation, mooring/cast-off, turning, waypoints, time warp, sights, views & gunnery
  const mateAuth = classifyNpcVoiceAuthority({ role: 'First mate', isFirstMate: true, hasLivePort: true });
  assert.equal(mateAuth.kind, 'first-mate');
  assert.equal(mateAuth.canNavigate, true);
  assert.equal(mateAuth.canWarp, true);
  const mateTools = buildNpcLiveTools({ authority: mateAuth });
  const mateToolNames = new Set(mateTools.map((t) => t.name));
  for (const req of ['get_world_status', 'cast_off_or_dock', 'set_sail_trim', 'steer_helm', 'navigate_to_place', 'set_time_warp', 'take_celestial_sight', 'open_or_close_view']) {
    assert.ok(mateToolNames.has(req), `First Mate should have tool ${req}`);
  }
  for (const t of mateTools) assert.equal(t.behavior, 'NON_BLOCKING');

  // 2. Regular Crew Mate (Sailmaker / Boatswain / Carpenter / Helmsman): specific job ONLY, NEVER ship navigation or warp!
  const sailmakerAuth = classifyNpcVoiceAuthority({ role: 'Sailmaker', isCrew: true });
  assert.equal(sailmakerAuth.kind, 'crew');
  assert.equal(sailmakerAuth.canSails, true);
  assert.equal(sailmakerAuth.canNavigate, false);
  assert.equal(sailmakerAuth.canWarp, false);
  const sailTools = new Set(buildNpcLiveTools({ authority: sailmakerAuth }).map((t) => t.name));
  assert.ok(sailTools.has('set_sail_trim'));
  assert.ok(!sailTools.has('navigate_to_place'), 'regular crew cannot navigate ship');
  assert.ok(!sailTools.has('set_time_warp'), 'regular crew cannot warp passage');

  const carpenterAuth = classifyNpcVoiceAuthority({ role: 'Carpenter', isCrew: true });
  const carpTools = new Set(buildNpcLiveTools({ authority: carpenterAuth }).map((t) => t.name));
  assert.ok(carpTools.has('ship_maintenance'));
  assert.ok(!carpTools.has('navigate_to_place'));

  // 3. Ashore Merchant / Tradesperson: verbal buy/sell cargo + provisions + First Mate town leads!
  const merchantAuth = classifyNpcVoiceAuthority({ role: 'spicer', hasLivePort: true, isAshore: true, canRecruitMate: true });
  assert.equal(merchantAuth.canTrade, true);
  assert.equal(merchantAuth.canNavigate, false);
  const merchTools = new Set(buildNpcLiveTools({ authority: merchantAuth }).map((t) => t.name));
  assert.ok(merchTools.has('trade_cargo'));
  assert.ok(merchTools.has('buy_provisions'));
  assert.ok(merchTools.has('get_port_market'));
  assert.ok(merchTools.has('get_first_mate_leads'));
  assert.ok(merchTools.has('sign_on_as_first_mate'));

  // 4. First Mate leads injected into townsfolk instructions when no First Mate recruited yet
  const leadPrompt = buildNpcLiveInstruction({
    character: { id: 9, name: 'Vasco', sex: 'm', age: 40, role: 'taverner', port: 'Lisboa' },
    authority: classifyNpcVoiceAuthority({ role: 'taverner', hasLivePort: true, isAshore: true }),
    worldContext: {
      hasFirstMate: false,
      mateLeads: [{ id: 55, name: 'Diogo Martins', age: 31, role: 'boatman', home: 'Ribeira', onStreet: true, summary: 'steady · skilled reckoning' }],
    },
  }).systemInstruction;
  assert.match(leadPrompt, /Diogo Martins/);
  assert.match(leadPrompt, /First Mate prospects/);

  // 48 kHz -> 16 kHz Int16LE base64 downsampler + 24 kHz decoder roundtrip
  const pcmIn = new Float32Array(480);
  for (let i = 0; i < pcmIn.length; i++) pcmIn[i] = Math.sin((i / 48) * Math.PI * 2) * 0.5;
  const b64 = downsampleFloat32ToInt16Base64(pcmIn, 48000, 16000);
  assert.ok(b64.length > 0);
  const decoded = decodePcm24kBase64ToFloat32(b64);
  assert.equal(decoded.length, 160);
  assert.ok(Math.max(...decoded.map(Math.abs)) > 0.45);

  // Live stream mode in createFacialSpeech drives attentive listening + dynamic emotion
  const fs = createFacialSpeech({ fetchFn: null, enabled: false });
  fs.beginLiveStream({ speakerIdentity: 42, character: { name: 'Inês', sex: 'f', age: 29, port: 'Lisboa' } });
  fs.updateLiveStream({ listening: true, speaking: false });
  const listen = fs.sample(1.0, 0.05);
  assert.equal(listen.identity, 42);
  assert.equal(listen.active, 2);
  assert.ok(listen.expr.browRaise > 0.05, 'attentive brow raise while listening');
  fs.updateLiveStream({ transcriptDelta: 'Ha! Good fortune and fair wind, captain!', speaking: false });
  const warm = fs.sample(1.3, 0.1);
  assert.ok(warm.expr.smile > 0.15, 'live transcript updates smile emotion');
  fs.endLiveStream();

  // GPU townsfolk stop-and-face engagement contract in WGSL (uncapped hitch hold + zero lateral drift)
  assert.match(TOWNSFOLK_WALK, /engage:vec4f/);
  assert.match(TOWNSFOLK_WALK, /let\s+isEngaged\s*=/);
  assert.match(TOWNSFOLK_WALK, /fate\.clock-=engageHoldDt/);
  assert.match(TOWNSFOLK_WALK, /finalLatM=curLatM/);

  // Controller rejects missing transport cleanly
  const ctrl = createGeminiLiveController({ fetchFn: null, WebSocketCtor: null });
  const bad = await ctrl.connect({ speakerIdentity: 1, character: { name: 'Test' } });
  assert.equal(bad.ok, false);
});

test('Gemini Live stays engaged across multiple turns until dismissed, angered, or pressed for time', async () => {
  // Every role includes end_conversation and stays within the 16-tool server cap
  for (const spec of [
    { role: 'First mate', isFirstMate: true, hasLivePort: true, isAshore: true },
    { role: 'Sailmaker', isCrew: true },
    { role: 'spicer', hasLivePort: true, isAshore: true, canRecruitMate: true },
    { role: 'shipwright', hasLivePort: true, isAshore: true, canRecruitMate: true },
    { role: 'taverner', hasLivePort: true, isAshore: true },
    { role: 'harbourmaster', hasLivePort: true, isAshore: true },
    { role: 'carter', hasLivePort: true, isAshore: true, canRecruitMate: true },
  ]) {
    const auth = classifyNpcVoiceAuthority(spec);
    const tools = buildNpcLiveTools({ authority: auth });
    assert.ok(tools.length <= 16, `${auth.kind} tools (${tools.length}) must stay <= 16`);
    const endTool = tools.find((t) => t.name === 'end_conversation');
    assert.ok(endTool, `${auth.kind} must expose end_conversation`);
    assert.deepEqual(endTool.parameters.properties.reason.enum, ['dismissed', 'angered', 'pressed_for_time']);
  }

  // Time pressure assessment differentiates unhurried vs pressed errands & tracks recentlyAngered memory
  const mateP = assessNpcTimePressure({
    role: 'First mate',
    authority: classifyNpcVoiceAuthority({ role: 'First mate', isFirstMate: true }),
  });
  assert.equal(mateP.level, 'unhurried');

  const hurriedP = assessNpcTimePressure({
    role: 'carter',
    doing: 'hauling a load down to the quay',
    card: { nature: 'hasty and brisk' },
    worldContext: { now: { date: { hour: 19 } }, recentlyAngered: true },
    authority: classifyNpcVoiceAuthority({ role: 'carter', hasLivePort: true, isAshore: true }),
  });
  assert.equal(hurriedP.level, 'pressed');
  assert.equal(hurriedP.recentlyAngered, true);

  const instr = buildNpcLiveInstruction({
    character: { id: 44, name: 'Gil Carter', sex: 'm', age: 35, role: 'carter', port: 'Lisboa' },
    card: { nature: 'hasty and brisk' },
    doing: 'hauling casks down to the quay',
    worldContext: { now: { date: { hour: 19 } }, recentlyAngered: true },
    authority: classifyNpcVoiceAuthority({ role: 'carter', hasLivePort: true, isAshore: true }),
  }).systemInstruction;
  assert.match(instr, /NEVER end the conversation or walk away after your first response/);
  assert.match(instr, /dismissed/);
  assert.match(instr, /angered/);
  assert.match(instr, /pressed_for_time/);
  assert.match(instr, /angered you just moments ago/);

  // Mock WebSocket to verify multi-turn persistence + deferred end_conversation after turnComplete
  let liveSocket = null;
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.sent = [];
      liveSocket = this;
      queueMicrotask(() => {
        this.onopen?.();
        this.onmessage?.({ data: JSON.stringify({ setupComplete: {} }) });
      });
    }
    send(msg) { this.sent.push(JSON.parse(msg)); }
    close() { this.readyState = 3; }
  }
  const states = [];
  let endedEvent = null;
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ token: 'tok', wsUrl: 'wss://example.invalid/live', model: 'models/gemini-4-live' }),
  });
  const ctrl = createGeminiLiveController({
    fetchFn: fakeFetch,
    WebSocketCtor: FakeWebSocket,
    onState: (s) => states.push(s),
  });
  const res = await ctrl.connect({
    speakerIdentity: 7,
    character: { id: 7, name: 'Leonor', sex: 'f', age: 36, role: 'fisher', port: 'Lisboa' },
    tools: buildNpcLiveTools({ role: 'fisher', hasLivePort: true, isAshore: true }),
    onTool: (name, args) => {
      if (name === 'end_conversation') {
        ctrl.scheduleEndAfterTurn({
          reason: args.reason,
          farewellNote: args.farewellNote,
          onEnded: (ev) => { endedEvent = ev; },
        });
        return { ok: true, ending: true, reason: args.reason };
      }
      return { ok: true };
    },
    greetingText: 'Hello!',
  });
  assert.equal(res.ok, true);
  assert.equal(ctrl.state, 'connected');

  // Turn 1 completes -> session MUST remain connected and engaged!
  liveSocket.onmessage({ data: JSON.stringify({ serverContent: { outputTranscription: { text: 'Good day, captain.' }, turnComplete: true } }) });
  assert.equal(ctrl.state, 'connected', 'session stays open after first response');
  assert.equal(endedEvent, null);

  // Turn 2 completes -> session STILL stays connected!
  assert.equal(ctrl.sendText('Where can I find a First Mate?'), true);
  liveSocket.onmessage({ data: JSON.stringify({ serverContent: { outputTranscription: { text: 'Ask down at the Ribeira.' }, turnComplete: true } }) });
  assert.equal(ctrl.state, 'connected', 'session stays open after second response');
  assert.equal(endedEvent, null);

  // Turn 3: NPC gets angered and calls end_conversation -> waits for turnComplete before disconnecting!
  liveSocket.onmessage({
    data: JSON.stringify({
      toolCall: { functionCalls: [{ id: 'c1', name: 'end_conversation', args: { reason: 'angered', farewellNote: 'stormed off' } }] },
    }),
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ctrl.state, 'connected', 'still connected while speaking parting rebuke');
  assert.equal(endedEvent, null, 'not ended before turnComplete');
  liveSocket.onmessage({ data: JSON.stringify({ serverContent: { outputTranscription: { text: 'Speak to me no more, you cur!' }, turnComplete: true } }) });
  await new Promise((r) => setTimeout(r, 380));
  assert.equal(ctrl.state, 'idle', 'disconnects cleanly after closing turn finishes');
  assert.deepEqual(endedEvent, { reason: 'angered', farewellNote: 'stormed off' });
  assert.equal(states.at(-1).endedBy, 'angered');
});

test('facial rig prevents lower-lip V-pinch via lever-normalized jaw, commissure coupling, and viseme coarticulation', () => {
  const wgsl = crewContinuumStandWGSL({ ground: true });
  assert.match(wgsl, /let jawLever=clamp\(pLipL\.z-pJaw\.z/, 'normalizes jaw pitch per character TMJ-to-lip lever arm');
  assert.match(wgsl, /let MjawCor=crewStandMatPivot\(/, 'couples lip corners to mandible opening arc');
  assert.match(wgsl, /D=MjawCor\*crewStandMatTrans\(/, 'lip corners inherit partial jaw rotation');
  assert.match(wgsl, /crewStandFaceW\[3\]\.w>0\.5/, 'active speakers receive continuum importance priority');

  // Bilabial press cleanly damps jawOpen and lipRound so lips close without lower-lip shear
  const sealed = refineVisemeCoarticulation(0.75, 0.70, 0.10, 0.85);
  assert.ok(sealed.jaw < 0.16, `bilabial seal damps jaw: ${sealed.jaw}`);
  assert.ok(sealed.round < 0.25, `bilabial seal damps round: ${sealed.round}`);

  // Antagonistic lipRound & lipSpread soften each other instead of fighting on corners
  const mixed = refineVisemeCoarticulation(0.65, 0.75, 0.70, 0.0);
  assert.ok(mixed.round < 0.45 && mixed.spread < 0.45, `opposing round/spread softly resolved: ${JSON.stringify(mixed)}`);
});

test('all 12 human continuum atlases (desktop + mobile) have zero mouth UV-jumps, zero Face/Oral UV bridging, and zero neck bleed on lips/eyes', () => {
  const isOralUV = (u) => u[0] >= 0.455 && u[0] <= 0.965 && u[1] >= 0.785 && u[1] <= 0.995;
  const auditAtlas = (atlasPath, bodyGlbPath, requireFullOralParts) => {
    const raw = zlib.gunzipSync(readFileSync(atlasPath));
    const words = new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
    const f32 = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
    const tAt = words[CONTINUUM_HEADER.typesAt];
    const low = [f32[tAt], f32[tAt + 1], f32[tAt + 2]];
    const span = f32[tAt + 3];
    const cAt = words[CONTINUUM_HEADER.clustersAt];
    const cCnt = words[CONTINUUM_HEADER.clusterCount];
    const vAt = words[CONTINUUM_HEADER.verticesAt];
    const iAt = words[CONTINUUM_HEADER.indicesAt];
    const skinAt = words[CONTINUUM_HEADER.skin];
    const uvAt = words[CONTINUUM_HEADER.uv];

    // Read exact per-model mouth & eye landmarks from body.glb IBMs
    const glb = readGLB(readFileSync(bodyGlbPath));
    const skin0 = glb.json.skins[0];
    const acc = glb.json.accessors[skin0.inverseBindMatrices];
    const bv = glb.json.bufferViews[acc.bufferView];
    const ibms = new Float32Array(glb.bin.buffer, glb.bin.byteOffset + (bv.byteOffset || 0) + (acc.byteOffset || 0), acc.count * 16);
    const jPos = (j) => {
      const o = j * 16;
      const r00 = ibms[o], r10 = ibms[o + 1], r20 = ibms[o + 2];
      const r01 = ibms[o + 4], r11 = ibms[o + 5], r21 = ibms[o + 6];
      const r02 = ibms[o + 8], r12 = ibms[o + 9], r22 = ibms[o + 10];
      const tx = ibms[o + 12], ty = ibms[o + 13], tz = ibms[o + 14];
      return [-(r00 * tx + r10 * ty + r20 * tz), -(r01 * tx + r11 * ty + r21 * tz), -(r02 * tx + r12 * ty + r22 * tz)];
    };
    const pLipL = jPos(11), pLipU = jPos(12), pCorL = jPos(13), pCorR = jPos(14), pEyeL = jPos(15);
    const xm = 0.5 * (pCorL[0] + pCorR[0]);
    const ym = 0.5 * (pLipL[1] + pLipU[1]);
    const zm = pLipL[2];
    const ye = pEyeL[1];

    let minLv = 255;
    for (let c = 0; c < cCnt; c++) {
      const lv = (words[cAt + c * CONTINUUM_CLUSTER_WORDS + 15] >>> 8) & 255;
      if (lv < minLv) minLv = lv;
    }

    let uvJumps = 0, mixedOral = 0, neckLip = 0, neckEye = 0, teethTris = 0, tongueTris = 0, cavTris = 0;
    const seen = new Set();
    for (let c = 0; c < cCnt; c++) {
      const b = cAt + c * CONTINUUM_CLUSTER_WORDS;
      const meta = words[b + 15], tris = meta & 255, lv = (meta >>> 8) & 255;
      if (lv !== minLv) continue;
      // Sphere pre-filter around face box
      const sx = f32[b + 8], sy = f32[b + 9], sz = f32[b + 10], sr = f32[b + 11];
      if (Math.abs(sx - xm) > 0.08 + sr || sy + sr < ym - 0.03 || sy - sr > ye + 0.04 || sz + sr < zm - 0.06) continue;
      const i0 = words[b + 14];
      for (let t = 0; t < tris; t++) {
        const a = words[iAt + i0 + t * 3], d = words[iAt + i0 + t * 3 + 1], e = words[iAt + i0 + t * 3 + 2];
        const pa = unpackContinuumVertex(words, vAt + a * CONTINUUM_VERTEX_WORDS, { low, span }).position;
        const pb = unpackContinuumVertex(words, vAt + d * CONTINUUM_VERTEX_WORDS, { low, span }).position;
        const pc = unpackContinuumVertex(words, vAt + e * CONTINUUM_VERTEX_WORDS, { low, span }).position;
        const cx = (pa[0] + pb[0] + pc[0]) / 3, cy = (pa[1] + pb[1] + pc[1]) / 3, cz = (pa[2] + pb[2] + pc[2]) / 3;
        if (Math.abs(cx - xm) < 0.032 && Math.abs(cy - ym) < 0.022 && cz > zm - 0.052) {
          const uva = unpackContinuumUV(words[uvAt + a]);
          const uvb = unpackContinuumUV(words[uvAt + d]);
          const uvc = unpackContinuumUV(words[uvAt + e]);
          const du = Math.max(Math.abs(uva[0] - uvb[0]), Math.abs(uvb[0] - uvc[0]), Math.abs(uvc[0] - uva[0]));
          const dv = Math.max(Math.abs(uva[1] - uvb[1]), Math.abs(uvb[1] - uvc[1]), Math.abs(uvc[1] - uva[1]));
          if (du > 0.15 || dv > 0.20) uvJumps++;
          const oa = isOralUV(uva), ob = isOralUV(uvb), oc = isOralUV(uvc);
          if ((oa || ob || oc) && !(oa && ob && oc)) mixedOral++;
          if (oa && ob && oc) {
            const um = (uva[0] + uvb[0] + uvc[0]) / 3;
            if (um < 0.648) teethTris++;
            else if (um < 0.812) tongueTris++;
            else cavTris++;
          }
        }
        for (const vi of [a, d, e]) {
          if (seen.has(vi)) continue;
          seen.add(vi);
          const p = unpackContinuumVertex(words, vAt + vi * CONTINUUM_VERTEX_WORDS, { low, span }).position;
          const inLip = Math.abs(p[0] - xm) < 0.026 && Math.abs(p[1] - ym) < 0.015 && p[2] > zm - 0.030;
          const inEye = Math.abs(p[0] - xm) < 0.052 && Math.abs(p[1] - ye) < 0.016 && p[2] > zm - 0.045;
          if (!inLip && !inEye) continue;
          const sw0 = words[skinAt + vi * 2], sw1 = words[skinAt + vi * 2 + 1];
          for (let k = 0; k < 4; k++) {
            const j = (sw0 >>> (k * 8)) & 255, w = ((sw1 >>> (k * 8)) & 255) / 255;
            if ((j === 7 || j === 8) && w > 0.005) {
              if (inLip) neckLip++;
              if (inEye) neckEye++;
              break;
            }
          }
        }
      }
    }
    assert.equal(uvJumps, 0, `${atlasPath}: expected 0 mouth UV-jump tris, got ${uvJumps}`);
    assert.equal(mixedOral, 0, `${atlasPath}: expected 0 mixed Face/Oral UV tris, got ${mixedOral}`);
    assert.equal(neckLip, 0, `${atlasPath}: expected 0 neck_01/02 verts on lips, got ${neckLip}`);
    assert.equal(neckEye, 0, `${atlasPath}: expected 0 neck_01/02 verts on eyes, got ${neckEye}`);
    if (requireFullOralParts) {
      assert.ok(teethTris > 200 && tongueTris > 50 && cavTris > 200,
        `${atlasPath}: expected full 3D oral parts (teeth=${teethTris}, tongue=${tongueTris}, cav=${cavTris})`);
    }
  };

  for (const { id } of CREW_CONTINUUM_BODIES) {
    const deskMan = JSON.parse(readFileSync(`assets/crew/continuum/${id}/manifest.json`, 'utf8'));
    const mobMan = JSON.parse(readFileSync(`assets/mobile-continuum/crew/${id}/manifest.json`, 'utf8'));
    assert.equal(deskMan.has3DMouth, true, `${id} desktop manifest has3DMouth`);
    assert.equal(deskMan.has3DEyeballs, true, `${id} desktop manifest has3DEyeballs`);
    assert.equal(mobMan.has3DMouth, true, `${id} mobile manifest has3DMouth`);
    assert.equal(mobMan.has3DEyeballs, true, `${id} mobile manifest has3DEyeballs`);

    const mobAtlas = `assets/mobile-continuum/crew/${id}/atlas.bin.gz`;
    const mobBody = `assets/mobile-continuum/crew/${id}/body.glb`;
    if (existsSync(mobAtlas) && existsSync(mobBody)) {
      auditAtlas(mobAtlas, mobBody, false);
    }
    const deskAtlas = `assets/crew/continuum/${id}/atlas.bin.gz`;
    const deskBody = `assets/crew/continuum/${id}/body.glb`;
    if (existsSync(deskAtlas) && existsSync(deskBody)) {
      auditAtlas(deskAtlas, deskBody, true);
    }
  }
});

test('dev server /api/live-token validates malformed JSON cleanly', async () => {
  const srv = createDevServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  const post = (body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/live-token', method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(body);
  });
  try {
    const badJson = await post('{broken');
    assert.equal(badJson.status, 400);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('computeLiveChatLayout keeps zero overlap across sailing, battle quarters, mobile, chart, and port screens', () => {
  // 1. Desktop sailing (1280x800): centered 560px helm leaves bottom-left open -> bottom = 12, clear of instruments
  const sailDesk = computeLiveChatLayout({
    viewportWidth: 1280,
    viewportHeight: 800,
    minimized: false,
    topCeiling: 108,
    bottomObstacles: [{ left: 360, top: 688, right: 920, bottom: 788 }],
  });
  assert.equal(sailDesk.mode, 'world-expanded');
  assert.equal(sailDesk.left, 12);
  assert.equal(sailDesk.bottom, 12);
  assert.ok(sailDesk.left + sailDesk.width + 10 <= 360, 'clear horizontally of centered helm');
  assert.ok(800 - sailDesk.bottom - sailDesk.maxHeight >= 108 + 10, 'clear vertically below top-left instruments');

  // 2. Desktop battle quarters (940px wide helm spans x=170..1110): lifts cleanly above helm
  const battle = computeLiveChatLayout({
    viewportWidth: 1280,
    viewportHeight: 800,
    minimized: false,
    topCeiling: 240, // instruments + mission HUD
    bottomObstacles: [{ left: 170, top: 620, right: 1110, bottom: 788 }],
  });
  assert.equal(battle.mode, 'world-expanded');
  assert.ok(800 - battle.bottom <= 620 - 10, `dock foot (${800 - battle.bottom}) clears battle helm top (620)`);
  assert.ok(800 - battle.bottom - battle.maxHeight >= 240 + 10, 'dock head clears mission HUD');

  // 3. Mobile sailing (390x844): lifts above helm + port-call button
  const mobile = computeLiveChatLayout({
    viewportWidth: 390,
    viewportHeight: 844,
    minimized: false,
    topCeiling: 164,
    bottomObstacles: [
      { left: 8, top: 668, right: 382, bottom: 836 },
      { left: 110, top: 604, right: 280, bottom: 648 },
    ],
  });
  assert.ok(844 - mobile.bottom <= 604 - 10, 'mobile dock sits cleanly above port-call and helm');

  // 4. Chart / Port open on desktop expanded -> dedicated split-left column, 0 overlap
  const chartSplit = computeLiveChatLayout({ viewportWidth: 1280, viewportHeight: 800, minimized: false, chartOpen: true });
  assert.equal(chartSplit.mode, 'split-left');
  assert.equal(chartSplit.width, LIVE_CHAT_DOCK_WIDTH);
  assert.equal(chartSplit.overlayLeftInset, LIVE_CHAT_DOCK_WIDTH + 10);
  assert.equal(chartSplit.overlayBottomInset, 0);

  // 5. Chart / Port open minimized -> compact pill underneath full-width overlay, 0 overlap
  const portMini = computeLiveChatLayout({ viewportWidth: 1280, viewportHeight: 800, minimized: true, portOpen: true });
  assert.equal(portMini.mode, 'overlay-pill');
  assert.equal(portMini.overlayLeftInset, 0);
  assert.equal(portMini.overlayBottomInset, LIVE_CHAT_DOCK_MINI_HEIGHT + 10);

  // 6. Narrow mobile Chart/Port expanded -> clean split-bottom drawer, 0 overlap
  const mobileChart = computeLiveChatLayout({ viewportWidth: 420, viewportHeight: 844, minimized: false, chartOpen: true });
  assert.equal(mobileChart.mode, 'split-bottom');
  assert.equal(mobileChart.overlayLeftInset, 0);
  assert.equal(mobileChart.overlayBottomInset, mobileChart.maxHeight + 10);
});

test('createLiveChatDock persists minimize, never auto-reopens on speech, isolates Escape, and storyteller respects manual collapse', () => {
  const makeFakeDom = () => {
    const byId = new Map();
    const classSet = () => {
      const s = new Set();
      return {
        add: (...xs) => xs.forEach((x) => s.add(x)),
        remove: (...xs) => xs.forEach((x) => s.delete(x)),
        toggle: (x, force) => (force === undefined ? (s.has(x) ? (s.delete(x), false) : (s.add(x), true)) : (force ? (s.add(x), true) : (s.delete(x), false))),
        contains: (x) => s.has(x),
      };
    };
    const makeEl = (tag) => {
      const listeners = new Map();
      const attrs = new Map();
      const styleMap = new Map();
      const el = {
        tagName: tag.toUpperCase(),
        _id: '',
        get id() { return this._id; },
        set id(v) { if (this._id) byId.delete(this._id); this._id = v; if (v) byId.set(v, this); },
        className: '',
        classList: classSet(),
        dataset: {},
        hidden: false,
        disabled: false,
        value: '',
        textContent: '',
        children: [],
        get childElementCount() { return this.children.length; },
        get firstElementChild() { return this.children[0] ?? null; },
        get firstChild() { return this.children[0] ?? null; },
        isConnected: true,
        scrollTop: 0,
        scrollHeight: 100,
        style: {
          setProperty: (k, v) => styleMap.set(k, String(v)),
          removeProperty: (k) => styleMap.delete(k),
          getPropertyValue: (k) => styleMap.get(k) ?? '',
        },
        append(...nodes) {
          for (const n of nodes) {
            if (typeof n === 'string') { this.textContent += n; continue; }
            if (n) { n.parentNode = this; this.children.push(n); }
          }
        },
        replaceChildren(...nodes) { this.children = []; this.textContent = ''; this.append(...nodes); },
        remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this); if (this._id) byId.delete(this._id); },
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.get(k) ?? null; },
        addEventListener(type, fn) { (listeners.get(type) ?? (listeners.set(type, []), listeners.get(type))).push(fn); },
        dispatch(type, ev = {}) { for (const fn of listeners.get(type) ?? []) fn(ev); },
        focus() { doc.activeElement = this; },
        blur() { if (doc.activeElement === this) doc.activeElement = null; },
        getBoundingClientRect: () => ({ left: 12, top: 750, right: 324, bottom: 788, width: 312, height: 38 }),
      };
      return el;
    };
    const doc = {
      head: makeEl('head'),
      body: makeEl('body'),
      documentElement: makeEl('html'),
      activeElement: null,
      createElement: makeEl,
      getElementById: (id) => byId.get(id) ?? null,
      querySelector: () => null,
      addEventListener: () => {},
    };
    return doc;
  };

  const kept = new Map();
  const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
  const doc = makeFakeDom();
  const win = { innerWidth: 1280, innerHeight: 800, addEventListener: () => {}, removeEventListener: () => {}, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) };

  let endedCount = 0;
  const dock = createLiveChatDock({ documentRef: doc, windowRef: win, storage, onEnd: () => { endedCount++; } });
  dock.mount(doc.body);
  dock.openSession({ speakerName: 'Juana Cubero', role: 'First Mate', clearHistory: true, expand: true });
  assert.equal(dock.active, true);
  assert.equal(dock.minimized, false);
  assert.equal(doc.body.classList.contains('live-chat-active'), true);
  assert.equal(doc.body.classList.contains('live-chat-dock-open'), true);

  // Minimize -> persists, switches body classes, and incoming NPC speech NEVER auto-reopens!
  dock.minimize();
  assert.equal(dock.minimized, true);
  assert.equal(kept.get(LIVE_CHAT_DOCK_MINIMIZED_KEY), '1');
  assert.equal(doc.body.classList.contains('live-chat-dock-mini'), true);
  dock.appendTurn({ role: 'npc', who: 'Juana Cubero', text: 'Bearing south-southwest for Madeira, captain.', final: true });
  assert.equal(dock.minimized, true, 'must stay minimized when NPC speaks');
  assert.equal(dock.unread, 1, 'tracks unread count while minimized');

  // Expand clears unread count; Escape inside dock minimizes & stops propagation (never closes Chart/Port)
  dock.expand();
  assert.equal(dock.unread, 0);
  let prevented = false, stopped = false;
  dock.element.dispatch('keydown', { key: 'Escape', preventDefault: () => { prevented = true; }, stopPropagation: () => { stopped = true; } });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(dock.minimized, true, 'Escape inside dock minimizes it cleanly');

  // Opening Chart on narrow screen auto-minimizes without overwriting saved preference
  dock.expand();
  win.innerWidth = 420;
  dock.notifyScreenChange({ chartOpen: true });
  assert.equal(dock.minimized, true);
  assert.equal(kept.get(LIVE_CHAT_DOCK_MINIMIZED_KEY), '0', 'auto-minimize on narrow screen does not overwrite desktop preference');

  // Closing session resets classes and CSS vars
  dock.closeSession();
  assert.equal(dock.active, false);
  assert.equal(doc.body.classList.contains('live-chat-active'), false);
  assert.equal(endedCount, 0);

  // Storyteller panel respects manual user collapse and does not pop open on subsequent lines
  const parent = doc.createElement('div');
  const door = createStoryteller({
    game: { mate: () => ({ id: 42, name: 'Juana Cubero' }), nameOf: async () => 'Juana Cubero' },
    counsel: { who: () => ({ name: 'Juana Cubero' }), topics: () => [], answer: async () => ({ text: 'Aye.' }) },
    documentRef: doc,
    storage,
  });
  door.mount(parent);
  door.setOpen(true, { byUser: true });
  assert.equal(door.open, true);
  door.setOpen(false, { byUser: true });
  assert.equal(door.open, false);
  door.show({ kind: 'say', who: 'Juana Cubero', person: 42, text: 'Wind shifting west.' });
  assert.equal(door.open, false, 'storyteller stays minimized after user collapsed it');
  assert.equal(doc.getElementById('storyteller-says').dataset.unread, '1');
});
