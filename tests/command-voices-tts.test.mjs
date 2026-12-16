import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CAPTAIN_ORDER_LINES,
  GUNNERY_COMMAND_LINES,
  CREW_ACK_LINES,
  LOOKOUT_CALL_LINES,
  INDIGENOUS_GREETING_SPEC,
  isCommandVoiceClip,
  resolveCommandVoiceSpec,
  createCommandVoiceEngine,
} from '../js/command-voices.js';
import { SPOKEN_ORDERS } from '../js/voice-lines.js';
import { CREW_VOICES } from '../js/voice-assets.js';
import { createSceneAudio } from '../js/audio.js';
import { createFacialSpeech, buildCharacterVoiceProfile } from '../js/facial-speech.js';

const TTS_ALLOWED_VOICES = new Set([
  'Charon', 'Orus', 'Fenrir', 'Iapetus', 'Algieba', 'Puck', 'Achird', 'Umbriel',
  'Aoede', 'Kore', 'Gacrux', 'Zephyr', 'Leda', 'Vindemiatrix', 'Despina', 'Callirrhoe',
]);

function makeFakeAudioContext() {
  const started = [];
  const makeNode = (extra = {}) => ({
    ...extra,
    gain: {
      value: 1,
      setTargetAtTime() {},
      setValueAtTime() {},
      linearRampToValueAtTime() {},
      cancelScheduledValues() {},
    },
    pan: { value: 0 },
    frequency: { value: 0 },
    Q: { value: 1 },
    threshold: { value: 0 },
    knee: { value: 0 },
    ratio: { value: 1 },
    attack: { value: 0 },
    release: { value: 0 },
    connect(next) { return next; },
    disconnect() {},
  });
  class FakeAudioContext {
    constructor() {
      this.state = 'running';
      this.currentTime = 1.0;
      this.destination = makeNode();
    }
    resume() { this.state = 'running'; return Promise.resolve(); }
    suspend() { this.state = 'suspended'; return Promise.resolve(); }
    createGain() { return makeNode(); }
    createStereoPanner() { return makeNode(); }
    createDynamicsCompressor() { return makeNode(); }
    createBiquadFilter() { return makeNode(); }
    createBufferSource() {
      const src = {
        buffer: null,
        loop: false,
        loopEnd: 0,
        playbackRate: { value: 1 },
        onended: null,
        connect(next) { return next; },
        disconnect() {},
        start(when, offset, duration) {
          started.push({ when, offset, duration, buffer: this.buffer });
        },
        stop() {},
      };
      return src;
    }
    async decodeAudioData(buf) {
      const view = new Uint8Array(buf);
      const tag = new TextDecoder().decode(view.slice(0, 48));
      return { duration: 1.35, sampleRate: 24000, tag };
    }
  }
  return { FakeAudioContext, started };
}

function makeFakeWavBytes(label = 'WAV') {
  const bytes = new Uint8Array(128);
  bytes.set(new TextEncoder().encode(`RIFF:${label}`).slice(0, 64), 0);
  return bytes.buffer;
}

test('all spoken sailing, gunnery, crew, lookout, enemy, and indigenous clips resolve to valid Gemini TTS specs without bracket tags', () => {
  const voiceCtx = {
    captain: { id: 'cap-1', name: 'Inês Ferreira', sex: 'female', age: 33, ancestry: 'iberian', port: 'Lisboa' },
    boat: { colors: 'portugal', x: 0, z: 0 },
    windSpeed: 7,
    worldContext: { homePort: 'Lisboa' },
  };
  const allIds = [
    ...SPOKEN_ORDERS.map((o) => `captain-${o}`),
    ...Object.keys(GUNNERY_COMMAND_LINES),
    ...CREW_VOICES.map((c) => `crew-${c.id}`),
    ...Object.keys(LOOKOUT_CALL_LINES),
    'enemy-fire-order',
    'enemy-boarding-cry',
    'enemy-surrender-cry',
    ...Object.keys(INDIGENOUS_GREETING_SPEC),
  ];
  assert.equal(SPOKEN_ORDERS.length, Object.keys(CAPTAIN_ORDER_LINES).length);
  assert.equal(CREW_VOICES.length, Object.keys(CREW_ACK_LINES).length);
  for (const id of allIds) {
    assert.equal(isCommandVoiceClip(id), true, `expected ${id} to be recognized as a command voice clip`);
    const spec = resolveCommandVoiceSpec(id, voiceCtx, { boat: { colors: 'spain', shipName: 'San Mateo' } });
    assert.ok(spec, `missing spec for ${id}`);
    assert.ok(spec.text.length >= 4, `empty text for ${id}`);
    assert.ok(!/\[[^\]]+\]/.test(spec.text), `legacy ElevenLabs bracket tag leaked into ${id}: ${spec.text}`);
    assert.ok(TTS_ALLOWED_VOICES.has(spec.voice), `voice ${spec.voice} for ${id} not in Gemini /api/tts allowlist`);
    assert.ok(spec.style.length > 20, `missing style prompt for ${id}`);
  }
});

test('captain customization (sex, age, ship flag) and weather intensity shape Gemini TTS voice and style', () => {
  const femaleYoung = resolveCommandVoiceSpec('captain-full', {
    captain: { id: 'cap-f', name: 'Beatriz Alvares', sex: 'female', age: 23, ancestry: 'iberian', port: 'Lisboa' },
    boat: { colors: 'portugal' },
    windSpeed: 5,
  });
  const maleElder = resolveCommandVoiceSpec('captain-full', {
    captain: { id: 'cap-m', name: 'Dom Henrique', sex: 'male', age: 64, ancestry: 'iberian', port: 'Sevilla' },
    boat: { colors: 'spain' },
    windSpeed: 18,
  });
  assert.equal(femaleYoung.profile.sex, 'female');
  assert.equal(maleElder.profile.sex, 'male');
  assert.notEqual(femaleYoung.voice, maleElder.voice);
  assert.match(maleElder.style, /elderly|weathered|older|gravelly/i);
  assert.match(maleElder.style, /howling gale wind/i);
  assert.match(femaleYoung.style, /open deck/i);
  assert.ok(femaleYoung.style.length < 460, 'style prompt should not truncate mid-sentence');
  assert.match(femaleYoung.profile.tongue, /Portuguese/i);
  assert.match(maleElder.profile.tongue, /Castilian/i);
});

test('recruited Castle & Commons First Mate overrides static Tomás for deck acks and gun readiness', () => {
  const mate = {
    id: 412,
    name: 'Clara Mendes',
    sex: 'f',
    age: 29,
    role: 'navigator',
    port: 'Lisboa',
    tongue: 'portuguese',
    about: { nature: 'sharp, spirited, observant' },
  };
  const directProfile = buildCharacterVoiceProfile(mate, { homePort: 'Lisboa' }, {});
  const ackSpec = resolveCommandVoiceSpec('crew-tomas', { firstMate: mate, boat: { colors: 'portugal' }, worldContext: { homePort: 'Lisboa' } });
  const gunSpec = resolveCommandVoiceSpec('crew-guns-ready', { firstMate: mate, boat: { colors: 'portugal' }, worldContext: { homePort: 'Lisboa' } });

  assert.equal(ackSpec.isFirstMate, true);
  assert.equal(gunSpec.isFirstMate, true);
  assert.equal(ackSpec.character.name, 'Clara Mendes');
  assert.equal(gunSpec.character.name, 'Clara Mendes');
  assert.equal(ackSpec.voice, directProfile.voice, 'deck acknowledgement must use the exact same Gemini voice as First Mate dialogue');
  assert.equal(gunSpec.voice, directProfile.voice, 'gun readiness shout must use the exact same Gemini voice as First Mate dialogue');
  assert.equal(ackSpec.profile.sex, 'female');
});

test('enemy warship battle and surrender cries match the rival vessel flag (including previousColors on surrender)', () => {
  const frenchFire = resolveCommandVoiceSpec('enemy-fire-order', {}, { boat: { colors: 'france', shipName: 'La Belle' } });
  const dutchBoard = resolveCommandVoiceSpec('enemy-boarding-cry', {}, { boat: { colors: 'netherlands', shipName: 'De Leeuw' } });
  const englishFire = resolveCommandVoiceSpec('enemy-fire-order', {}, { boat: { colors: 'jolly-roger', shipName: 'Black Gull' } });
  const frenchSurrender = resolveCommandVoiceSpec('enemy-surrender-cry', {}, { boat: { colors: 'surrender', previousColors: 'france', shipName: 'La Belle' } });

  assert.match(frenchFire.profile.tongue, /French/i);
  assert.match(frenchFire.text, /Feu/i);
  assert.match(dutchBoard.profile.tongue, /Dutch/i);
  assert.match(dutchBoard.text, /Enteren/i);
  assert.match(englishFire.profile.tongue, /English/i);
  assert.match(englishFire.text, /Broadside/i);
  assert.match(frenchSurrender.profile.tongue, /French/i);
  assert.match(frenchSurrender.text, /pavillon/i);
});

test('createSceneAudio routes orders & gunnery through /api/tts, caches decoded AudioBuffers, skips legacy voice MP3s, and notifies lip-sync hook', async () => {
  const prevAudio = globalThis.AudioContext;
  const prevFetch = globalThis.fetch;
  const { FakeAudioContext, started } = makeFakeAudioContext();
  globalThis.AudioContext = FakeAudioContext;

  const assetFetches = [];
  const ttsCalls = [];
  const spokenEvents = [];

  globalThis.fetch = async (url) => {
    assetFetches.push(String(url));
    return new Response(makeFakeWavBytes(String(url)), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
  };
  const ttsFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    ttsCalls.push({ url, body });
    return new Response(makeFakeWavBytes(`TTS:${body.voice}:${body.text}`), {
      status: 200,
      headers: { 'Content-Type': 'audio/wav' },
    });
  };

  try {
    const audio = createSceneAudio({
      ttsEnabled: true,
      ttsEndpoint: '/api/tts',
      ttsFetch,
      getVoiceContext: () => ({
        captain: { id: 'cap-ana', name: 'Ana de Sousa', sex: 'female', age: 36, ancestry: 'iberian', port: 'Lisboa' },
        firstMate: { id: 77, name: 'Mateus Costa', sex: 'm', age: 44, role: 'first mate', port: 'Porto' },
        boat: { colors: 'portugal', x: 0, z: 0 },
        windSpeed: 8,
      }),
      onVoiceSpoken: (ev) => spokenEvents.push(ev),
    });

    await audio.enable();
    // Flush background warm queue microtasks
    await new Promise((r) => setTimeout(r, 25));

    // Legacy command MP3s must NOT be eagerly fetched when Gemini TTS is active!
    assert.equal(
      assetFetches.some((u) => /\/(captain-|crew-|lookout-|enemy-|indigenous-)/.test(u)),
      false,
      'legacy voice MP3s should not be eagerly fetched when Gemini TTS is active',
    );
    assert.ok(ttsCalls.length >= 1, 'expected essential commands to pre-warm via /api/tts');

    const beforeOrderCalls = ttsCalls.length;
    const startedBefore = started.length;

    // Warmed command (`captain-full`) must play synchronously with ZERO extra network calls!
    const ok = audio.order('full', { boat: { x: 0, z: 0 } });
    assert.equal(ok, true);
    assert.equal(ttsCalls.length, beforeOrderCalls, 'pre-warmed captain-full should hit AudioBuffer cache with 0 network latency');
    assert.ok(started.length > startedBefore, 'pre-warmed captain-full should start immediately');
    assert.ok(spokenEvents.some((e) => e.id === 'captain-full' && e.speakerRole === 'captain' && e.character.name === 'Ana de Sousa'));

    // Cold gunnery lay command (`fire-port` at +5° elevation) fetches via /api/tts once, then hits cache on repeat!
    const gunBefore = ttsCalls.length;
    const gunBoat = { x: 0, z: 0, gunneryElevation: 5 };
    audio.gunneryOrder('fire-port', gunBoat);
    await new Promise((r) => setTimeout(r, 25));
    const layCalls = ttsCalls.slice(gunBefore).filter((c) => /elevate five degrees/i.test(c.body.text));
    assert.equal(layCalls.length, 1, 'cold gunnery command should hit /api/tts exactly once');
    assert.equal(layCalls[0].body.voice, spokenEvents.find((e) => e.id === 'captain-full').voice);

    // Advance gunnery clock past the order duration (~4.5 s), then repeat -> 0 extra /api/tts fetches!
    const dummyFrame = new Float32Array(24);
    dummyFrame[20] = 1;
    audio.update(6.5, { soundVolume: 0.7, windSpeed: 8 }, { x: 0, z: 0, length: 20, showProw: true }, dummyFrame, { intensity: 0, type: 0 });
    const startedBeforeRepeat = started.length;
    audio.gunneryOrder('fire-port', gunBoat);
    await new Promise((r) => setTimeout(r, 15));
    const layCallsAfter = ttsCalls.slice(gunBefore).filter((c) => /elevate five degrees/i.test(c.body.text));
    assert.equal(layCallsAfter.length, 1, 'cached gunnery command must not re-fetch /api/tts');
    assert.ok(started.length > startedBeforeRepeat, 'cached gunnery command should play synchronously from AudioBuffer cache');
  } finally {
    globalThis.AudioContext = prevAudio;
    globalThis.fetch = prevFetch;
  }
});

test('createSceneAudio gracefully falls back to bundled legacy MP3s when /api/tts returns 503', async () => {
  const prevAudio = globalThis.AudioContext;
  const prevFetch = globalThis.fetch;
  const { FakeAudioContext, started } = makeFakeAudioContext();
  globalThis.AudioContext = FakeAudioContext;

  const legacyFetches = [];
  globalThis.fetch = async (url) => {
    legacyFetches.push(String(url));
    return new Response(makeFakeWavBytes(`LEGACY:${url}`), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
  };
  const failingTtsFetch = async () => new Response('TTS unavailable', { status: 503 });

  try {
    const audio = createSceneAudio({
      ttsEnabled: true,
      ttsEndpoint: '/api/tts-offline-test',
      ttsFetch: failingTtsFetch,
    });
    await audio.enable();
    await new Promise((r) => setTimeout(r, 25));

    const startedBefore = started.length;
    audio.order('full', { boat: { x: 0, z: 0 } });
    await new Promise((r) => setTimeout(r, 25));

    assert.ok(legacyFetches.some((u) => u.endsWith('/captain-full.mp3')), 'expected fallback fetch of legacy captain-full.mp3');
    assert.ok(started.length > startedBefore, 'expected fallback legacy MP3 to play');
    assert.equal(audio.commandVoicesActive, false, 'engine should mark unavailable endpoint so later clips fall back immediately');
  } finally {
    globalThis.AudioContext = prevAudio;
    globalThis.fetch = prevFetch;
  }
});

test('facialSpeech.pulseDeckLipSync drives deck lip movement when idle and never interrupts live conversation', () => {
  const fs = createFacialSpeech({ enabled: false });
  const r1 = fs.pulseDeckLipSync({
    speakerIdentity: 0x3F0000,
    text: 'Make full sail!',
    durationSec: 1.2,
    character: { id: 'cap', name: 'Inês', sex: 'female', age: 30 },
    nowSec: 10.0,
  });
  assert.equal(r1.ok, true);
  const frame = fs.sample(10.35, 0.05);
  assert.ok(frame);
  assert.equal(frame.identity, 0x3F0000);
  assert.equal(frame.active, 1);
  assert.ok(frame.viseme.jawOpen > 0.02, 'expected jaw viseme motion during deck shout');

  // Start an active live conversation -> deck pulse MUST NOT interrupt it!
  fs.beginLiveStream({ speakerIdentity: 0x400001, character: { id: 'mate', name: 'Tomás', sex: 'male', age: 40 }, nowSec: 11.0 });
  const r2 = fs.pulseDeckLipSync({
    speakerIdentity: 0x3F0000,
    text: 'Reef the sails!',
    durationSec: 1.2,
    nowSec: 11.1,
  });
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'busy');
  assert.equal(fs.active.identity, 0x400001);
});

test('createCommandVoiceEngine onProfileChanged refreshes warm queue when captain sex or First Mate changes', () => {
  let ctx = {
    captain: { id: 'c1', name: 'Henrique', sex: 'male', age: 30, port: 'Lisboa' },
    firstMate: null,
    boat: { colors: 'portugal' },
  };
  const fetched = [];
  const engine = createCommandVoiceEngine({
    enabled: true,
    endpoint: '/api/tts-profile-test',
    getContext: () => ({ decodeAudioData: async () => ({ duration: 1.1 }) }),
    getVoiceContext: () => ctx,
    fetchFn: async (_url, init) => {
      fetched.push(JSON.parse(init.body));
      return new Response(makeFakeWavBytes('ok'), { status: 200, headers: { 'Content-Type': 'audio/wav' } });
    },
  });
  const specMale = engine.resolve('captain-full').spec;
  ctx = {
    ...ctx,
    captain: { id: 'c2', name: 'Beatriz', sex: 'female', age: 58, port: 'Lisboa' },
  };
  const specFemale = engine.resolve('captain-full').spec;
  assert.notEqual(specMale.voice, specFemale.voice);
  engine.onProfileChanged();
  assert.equal(engine.active, true);
});
