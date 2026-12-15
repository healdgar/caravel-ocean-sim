// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Unit & WGSL contract tests for Whole-Face Acting + Speech-Driven Co-Speech Gestures (GPU continuum + Gemini Live).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CO_SPEECH_GESTURE,
  HAND_POSE,
  classifyClauseCue,
  parseCoSpeechCues,
  resolveExpressiveness,
  createFacialSpeech,
} from '../js/facial-speech.js';
import { buildNpcLiveInstruction, buildNpcLiveTools } from '../js/gemini-live.js';
import { CREW_CONTINUUM_RIG_VEC4S, CREW_RIG_REST_OFFSET, crewContinuumRig } from '../js/crew-continuum.js';
import { CREW_JOINT_COUNT, CREW_SLOT } from '../js/crew-skeleton.js';
import {
  CREW_FACE_SPEAKER_MATE_ID,
  CREW_FACE_UNIFORM_FLOATS,
  crewContinuumStandWGSL,
} from '../js/wgsl/crew-continuum.js';
import { humanSkeleton206StandWGSL } from '../js/wgsl/human-skeleton-206.js';

test('classifyClauseCue maps conversational speech clauses to distinct co-speech gestures & whole-face acting', () => {
  const wave = classifyClauseCue('Bom dia, Captain! Welcome ashore!', {}, 1);
  assert.equal(wave.gesture, CO_SPEECH_GESTURE.WAVE);
  assert.equal(wave.handR, HAND_POSE.WAVE_SPREAD);
  assert.ok(wave.lidWiden > 0.2, 'greeting triggers universal eyebrow/lid flash');

  const point = classifyClauseCue('Look yonder to the west, that galleon is making sail!', {}, 1);
  assert.equal(point.gesture, CO_SPEECH_GESTURE.POINT);
  assert.equal(point.handR, HAND_POSE.POINT_INDEX);
  assert.ok(Array.isArray(point.aimDir) && point.aimDir[0] < -0.5, 'west maps to -X world compass vector');

  const shrug = classifyClauseCue('Who knows? Perhaps the tide turns soon, eh?', {}, 1);
  assert.equal(shrug.gesture, CO_SPEECH_GESTURE.SHRUG);
  assert.equal(shrug.handedness, 0, 'shrug is bilateral');
  assert.equal(shrug.handL, HAND_POSE.OPEN_PALM);
  assert.equal(shrug.handR, HAND_POSE.OPEN_PALM);
  assert.ok(Math.abs(shrug.browAsym) > 0.5, 'skeptical shrug raises a single brow');
  assert.ok(shrug.shrug > 0.5);

  const thumbs = classifyClauseCue('Aye, agreed — fair winds and a good bargain!', {}, 1);
  assert.equal(thumbs.gesture, CO_SPEECH_GESTURE.THUMBS_UP);
  assert.equal(thumbs.handR, HAND_POSE.THUMBS_UP);

  const stop = classifyClauseCue('Halt! Stand back from the powder!', {}, 1);
  assert.equal(stop.gesture, CO_SPEECH_GESTURE.PALM_STOP);
  assert.equal(stop.handR, HAND_POSE.PALM_STOP);
  assert.ok(stop.noseFlare > 0.5, 'urgent halt flares nostrils');

  const fist = classifyClauseCue('Pirates off the bow! Ready the cannons!', {}, 1);
  assert.equal(fist.gesture, CO_SPEECH_GESTURE.FIST_EMPH);
  assert.equal(fist.handR, HAND_POSE.FIST);

  const count = classifyClauseCue('Three casks of wine and two leagues to the harbor.', {}, 1);
  assert.equal(count.gesture, CO_SPEECH_GESTURE.COUNT);
  assert.equal(count.handR, HAND_POSE.COUNT_3);

  const heart = classifyClauseCue('Thank you, Captain — you have my word and my honour.', {}, 1);
  assert.equal(heart.gesture, CO_SPEECH_GESTURE.HEART_HAND);

  const think = classifyClauseCue('Let me think, I recall a quiet rumor at the tavern.', {}, 1);
  assert.equal(think.gesture, CO_SPEECH_GESTURE.THINK_CHIN);
  assert.ok(think.thinkingGlance > 0.5);
});

test('parseCoSpeechCues builds an ordered multi-clause timeline over a speech utterance', () => {
  const cues = parseCoSpeechCues('Bom dia, Captain! Look to the west, and tell me — who knows what flags they fly?', {}, 1);
  assert.ok(cues.length >= 2, `expected multi-clause cue timeline, got ${cues.length}`);
  assert.equal(cues[0].gesture, CO_SPEECH_GESTURE.WAVE);
  let prevEnd = 0;
  for (const c of cues) {
    assert.ok(c.p0 >= prevEnd - 1e-6 && c.p1 > c.p0 && c.p1 <= 1.0001);
    prevEnd = c.p1;
  }
});

test('resolveExpressiveness modulates gesture amplitude by culture/role/age and assigns deterministic handedness', () => {
  const lisbonMerchant = resolveExpressiveness({ tongueKey: 'portuguese' }, { name: 'Diogo', role: 'Spice Merchant', age: 26 });
  const northernGuard = resolveExpressiveness({ tongueKey: 'dutch' }, { name: 'Willem', role: 'Guard', age: 62 });
  assert.ok(lisbonMerchant.amp > northernGuard.amp, `Iberian merchant (${lisbonMerchant.amp}) more expressive than elderly guard (${northernGuard.amp})`);
  assert.ok(lisbonMerchant.handedness === 1 || lisbonMerchant.handedness === -1);
  assert.equal(lisbonMerchant.handedness, resolveExpressiveness({ tongueKey: 'portuguese' }, { name: 'Diogo', role: 'Spice Merchant', age: 26 }).handedness);
});

test('createFacialSpeech drives co-speech gestures, explicit triggerBeat, and listener backchanneling', async () => {
  const speech = createFacialSpeech({ enabled: false });
  await speech.speak({
    speakerIdentity: CREW_FACE_SPEAKER_MATE_ID,
    text: 'Bom dia, Captain! Look yonder to the north — who knows what sails approach?',
    character: { name: 'Diogo', origin: 'Lisbon', role: 'First Mate', age: 34 },
    nowSec: 1.0,
  });
  let maxGestInt = 0;
  let sawWave = false;
  let sawPointOrShrug = false;
  let maxBreathPrep = 0;
  for (let i = 0; i < 160; i++) {
    const s = speech.sample(1.0 + i * 0.03, 0.03);
    assert.ok(s && s.faceAsym && s.gesture);
    maxGestInt = Math.max(maxGestInt, s.gesture.intensity);
    maxBreathPrep = Math.max(maxBreathPrep, s.gesture.breathPrep);
    if (s.gesture.id === CO_SPEECH_GESTURE.WAVE) sawWave = true;
    if (s.gesture.id === CO_SPEECH_GESTURE.POINT || s.gesture.id === CO_SPEECH_GESTURE.SHRUG) sawPointOrShrug = true;
  }
  assert.ok(maxGestInt > 0.35, `speech drives gesture intensity (${maxGestInt})`);
  assert.ok(sawWave, 'initial greeting clause drives WAVE');
  assert.ok(sawPointOrShrug, 'subsequent clauses transition into POINT/SHRUG');
  assert.ok(maxBreathPrep > 0.1, 'pre-speech chest breathPrep fires on utterance onset');

  // Explicit triggerBeat (e.g. from Gemini Live perform_beat tool)
  speech.beginLiveStream({
    speakerIdentity: 42,
    character: { name: 'Ines', origin: 'Lisbon', role: 'Fishmonger', age: 29 },
  });
  const res = speech.triggerBeat({ gesture: 'point', emotion: 'surprised', aimDir: [0, 0.2, -1], intensity: 0.95, holdSec: 2.0, nowSec: 10.0 });
  assert.equal(res.ok, true);
  assert.equal(res.gesture, CO_SPEECH_GESTURE.POINT);
  let ptSample = null;
  for (let i = 0; i < 30; i++) ptSample = speech.sample(10.0 + i * 0.03, 0.03);
  assert.equal(ptSample.gesture.id, CO_SPEECH_GESTURE.POINT);
  assert.ok(ptSample.gesture.intensity > 0.5, `triggerBeat intensity (${ptSample.gesture.intensity})`);
  assert.ok(ptSample.gesture.aimWeight > 0.5, `triggerBeat aimWeight (${ptSample.gesture.aimWeight})`);

  // Active listener backchanneling while player speaks into mic
  speech.beginLiveStream({
    speakerIdentity: 43,
    character: { name: 'Vasco', origin: 'Porto', role: 'Shipwright', age: 40 },
  });
  speech.updateLiveStream({ speaking: false, listening: true, userVoiceEnergy: 0.85 });
  let listenSample = null;
  for (let i = 0; i < 25; i++) listenSample = speech.sample(20 + i * 0.03, 0.03);
  assert.ok(listenSample.gesture.torsoLean > 0.02, `listening NPC leans in subtly (${listenSample.gesture.torsoLean})`);
});

test('Gemini Live tools expose non-blocking perform_beat and prompt NPCs to use whole-body acting', () => {
  const tools = buildNpcLiveTools({ role: 'Merchant', hasLivePort: true, isAshore: true });
  const beatTool = tools.find((t) => t.name === 'perform_beat');
  assert.ok(beatTool, 'perform_beat tool declared');
  assert.equal(beatTool.behavior, 'NON_BLOCKING');
  assert.ok(beatTool.parameters.properties.gesture.enum.includes('shrug'));
  assert.ok(beatTool.parameters.properties.gesture.enum.includes('thumbs_up'));
  assert.ok(beatTool.parameters.properties.target.enum.includes('ship'));

  const { systemInstruction } = buildNpcLiveInstruction({
    character: { name: 'Mateus', role: 'First Mate', origin: 'Lisbon', age: 36 },
  });
  assert.match(systemInstruction, /perform_beat/);
});

test('GPU co-speech WGSL & 206-bone skeleton stand honor 256-byte uniform, rig rest pivots, and TBDR rules', () => {
  assert.equal(CREW_FACE_UNIFORM_FLOATS, 64);
  assert.equal(CREW_RIG_REST_OFFSET, 1 + CREW_JOINT_COUNT + 13);
  assert.equal(CREW_CONTINUUM_RIG_VEC4S, CREW_RIG_REST_OFFSET + CREW_JOINT_COUNT);

  const fakeManifest = {
    rig: { slack: 0.25, spheres: Array.from({ length: CREW_JOINT_COUNT }, () => [0, 1, 0, 0.1]) },
  };
  const restPlaces = new Float32Array(CREW_JOINT_COUNT * 4);
  restPlaces.set([0.427, 1.414, -0.101, 1], CREW_SLOT.lowerarm_l * 4);
  const rig = crewContinuumRig(fakeManifest, restPlaces);
  const elOff = (CREW_RIG_REST_OFFSET + CREW_SLOT.lowerarm_l) * 4;
  assert.ok(Math.abs(rig[elOff] - 0.427) < 1e-6);
  assert.ok(Math.abs(rig[elOff + 1] - 1.414) < 1e-6);

  for (const wgsl of [crewContinuumStandWGSL(true), crewContinuumStandWGSL(false), humanSkeleton206StandWGSL()]) {
    const storageCount = (wgsl.match(/var<storage,/g) || []).length;
    assert.ok(storageCount <= 8, `storage buffers (${storageCount}) <= 8`);
    assert.ok(!/\bdiscard\b/.test(wgsl.replace(/\/\/[^\n]*/g, '')), 'zero discard in compute stand');
    assert.match(wgsl, /faceAsym:vec4f/);
    assert.match(wgsl, /gest0:vec4f/);
    assert.match(wgsl, /gest1:vec4f/);
    assert.match(wgsl, /gestAim:vec4f/);
    assert.match(wgsl, /gestListen:vec4f/);
  }
  const ashore = crewContinuumStandWGSL(true);
  assert.match(ashore, /fn\s+humanHandPoseAngles/);
  assert.match(ashore, /fn\s+crewGestArmAngles/);
  assert.ok(!/\bvar\s+F\s*=/.test(ashore), 'must not shadow Frame uniform F');
});
