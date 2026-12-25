// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Packs all trained musculoskeletal specialist policies (js/models/human-motor-<skill>-weights.js)
// into one flat binary buffer + manifest under assets/crew/human-body/ so the live WebGPU runtime
// loads every skill in a single cacheable fetch with zero HTML base64 bloat.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { buildHumanBody } from '../js/human-body.js';
import { calibrateHumanBody } from '../js/human-body-sim.js';
import { humanPolicySpec, expandHumanPolicyObs } from '../js/human-policy.js';

export const HUMAN_MOTOR_POLICY_SKILLS = Object.freeze([
  'walk', 'stand', 'run', 'sprint', 'stand-brake', 'standup', 'onefoot', 'crawl', 'rise',
  'brace', 'emote', 'carry', 'haul', 'tiller', 'sword',
]);

export async function packHumanMotorPolicies(root) {
  const bodyPath = path.join(root, 'assets/crew/human-body/body-male.json');
  const model = calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(bodyPath, 'utf8'))));
  const poseSpec = humanPolicySpec(model, { directMuscle: false, withSensors: true, withMorph: true });
  const poseSpec383 = humanPolicySpec(model, { directMuscle: false, withSensors: true, withMorph: false });
  const poseSpec359 = humanPolicySpec(model, { directMuscle: false, withSensors: false, withMorph: false });
  const muscleSpec = humanPolicySpec(model, { directMuscle: true, withSensors: true, withMorph: true });
  const muscleSpec383 = humanPolicySpec(model, { directMuscle: true, withSensors: true, withMorph: false });
  const muscleSpec359 = humanPolicySpec(model, { directMuscle: true, withSensors: false, withMorph: false });
  // Support heterogeneous per-skill packing: pure 299-muscle (C_MODE=0) skills coexist seamlessly with
  // legacy 105-output pose-teacher skills inside one flat motor-policies.bin buffer, and any pre-sensor (359-obs)
  // or pre-morph (383-obs) weight files are losslessly zero-padded to the 406-obs Sensors+Morphology bus.
  const slots = {};
  const slotOffsets = [];
  const slotDirectMuscle = [];
  const arrays = [];
  let totalFloats = 0;
  for (const skill of HUMAN_MOTOR_POLICY_SKILLS) {
    const file = path.join(root, `js/models/human-motor-${skill}-weights.js`);
    if (!fs.existsSync(file)) continue;
    const mod = await import(`${pathToFileURL(file).href}?t=${fs.statSync(file).mtimeMs}`);
    let w = mod.HUMAN_MOTOR_WEIGHTS;
    const isMuscle = !!mod.HUMAN_MOTOR_DIRECT_MUSCLE || w?.length === muscleSpec.WEIGHTS || w?.length === muscleSpec383.WEIGHTS || w?.length === muscleSpec359.WEIGHTS;
    const spec = isMuscle ? muscleSpec : poseSpec;
    const old383 = isMuscle ? muscleSpec383 : poseSpec383;
    const old359 = isMuscle ? muscleSpec359 : poseSpec359;
    if (w instanceof Float32Array && w.length === old383.WEIGHTS) {
      w = expandHumanPolicyObs(w, old383, spec);
    } else if (w instanceof Float32Array && w.length === old359.WEIGHTS) {
      w = expandHumanPolicyObs(w, old359, spec);
    }
    if (!(w instanceof Float32Array) || w.length !== spec.WEIGHTS) {
      throw new Error(`human-motor-${skill}-weights.js has ${w?.length ?? 0} floats, expected ${spec.WEIGHTS}`);
    }
    slots[skill] = arrays.length;
    slotOffsets.push(totalFloats);
    slotDirectMuscle.push(isMuscle ? 1 : 0);
    arrays.push(w);
    totalFloats += w.length;
  }
  if (!arrays.length) throw new Error('No musculoskeletal specialist weights found in js/models/human-motor-*-weights.js');
  const allMuscle = slotDirectMuscle.every((m) => m === 1);
  const anyMuscle = slotDirectMuscle.some((m) => m === 1);
  const packed = new Float32Array(totalFloats);
  arrays.forEach((w, i) => packed.set(w, slotOffsets[i]));
  const outDir = path.join(root, 'assets/crew/human-body');
  const binPath = path.join(outDir, 'motor-policies.bin');
  const jsonPath = path.join(outDir, 'motor-policies.json');
  const binBuf = Buffer.from(packed.buffer, packed.byteOffset, packed.byteLength);
  const primarySpec = allMuscle ? muscleSpec : poseSpec;
  const manifest = JSON.stringify({
    version: 3,
    withMorph: true,
    directMuscle: allMuscle,
    anyDirectMuscle: anyMuscle,
    obs: primarySpec.OBS,
    h1: primarySpec.H1,
    h2: primarySpec.H2,
    act: primarySpec.ACT,
    weightFloats: primarySpec.WEIGHTS,
    totalFloats,
    count: arrays.length,
    slotOffsets,
    slotDirectMuscle,
    skills: slots,
  }, null, 2) + '\n';
  const manifestBuf = Buffer.from(manifest, 'utf8');
  if (!fs.existsSync(binPath) || !binBuf.equals(fs.readFileSync(binPath))) fs.writeFileSync(binPath, binBuf);
  if (!fs.existsSync(jsonPath) || !manifestBuf.equals(fs.readFileSync(jsonPath))) fs.writeFileSync(jsonPath, manifestBuf);
  return { binPath, jsonPath, skills: slots, slotDirectMuscle, totalFloats, bytes: binBuf.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const res = await packHumanMotorPolicies(root);
  const names = Object.entries(res.skills).map(([k, i]) => `${k}${res.slotDirectMuscle[i] ? '(299m)' : '(pose)'}`);
  console.log(`packed ${names.length} musculoskeletal policies (${names.join(', ')}): ${(res.bytes / 1024).toFixed(0)} KB -> ${path.relative(root, res.binPath)}`);
}
