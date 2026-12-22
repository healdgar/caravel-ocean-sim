// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Packs all trained musculoskeletal specialist policies (js/models/human-motor-<skill>-weights.js)
// into one flat binary buffer + manifest under assets/crew/human-body/ so the live WebGPU runtime
// loads every skill in a single cacheable fetch with zero HTML base64 bloat.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { buildHumanBody } from '../js/human-body.js';
import { calibrateHumanBody } from '../js/human-body-sim.js';
import { humanPolicySpec } from '../js/human-policy.js';

export const HUMAN_MOTOR_POLICY_SKILLS = Object.freeze([
  'walk', 'stand', 'run', 'standup', 'onefoot', 'crawl', 'rise',
  'brace', 'emote', 'carry', 'haul', 'tiller', 'sword',
]);

export async function packHumanMotorPolicies(root) {
  const bodyPath = path.join(root, 'assets/crew/human-body/body-male.json');
  const model = calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(bodyPath, 'utf8'))));
  const poseSpec = humanPolicySpec(model, { directMuscle: false });
  const muscleSpec = humanPolicySpec(model, { directMuscle: true });
  // Detect whether all packed policies are direct 299-muscle policies (C_MODE=0) or pose-teacher policies.
  let directMuscle = null;
  const slots = {};
  const arrays = [];
  for (const skill of HUMAN_MOTOR_POLICY_SKILLS) {
    const file = path.join(root, `js/models/human-motor-${skill}-weights.js`);
    if (!fs.existsSync(file)) continue;
    const mod = await import(`${pathToFileURL(file).href}?t=${fs.statSync(file).mtimeMs}`);
    const w = mod.HUMAN_MOTOR_WEIGHTS;
    const isMuscle = !!mod.HUMAN_MOTOR_DIRECT_MUSCLE || w?.length === muscleSpec.WEIGHTS;
    if (directMuscle === null) directMuscle = isMuscle;
    if (isMuscle !== directMuscle) {
      throw new Error(`Mixed policy modes: human-motor-${skill}-weights.js is ${isMuscle ? 'direct-muscle' : 'pose-teacher'}, expected ${directMuscle ? 'direct-muscle' : 'pose-teacher'}`);
    }
    const spec = directMuscle ? muscleSpec : poseSpec;
    if (!(w instanceof Float32Array) || w.length !== spec.WEIGHTS) {
      throw new Error(`human-motor-${skill}-weights.js has ${w?.length ?? 0} floats, expected ${spec.WEIGHTS}`);
    }
    slots[skill] = arrays.length;
    arrays.push(w);
  }
  if (!arrays.length) throw new Error('No musculoskeletal specialist weights found in js/models/human-motor-*-weights.js');
  const spec = directMuscle ? muscleSpec : poseSpec;
  const weightFloats = spec.WEIGHTS;
  const packed = new Float32Array(arrays.length * weightFloats);
  arrays.forEach((w, i) => packed.set(w, i * weightFloats));
  const outDir = path.join(root, 'assets/crew/human-body');
  const binPath = path.join(outDir, 'motor-policies.bin');
  const jsonPath = path.join(outDir, 'motor-policies.json');
  const binBuf = Buffer.from(packed.buffer, packed.byteOffset, packed.byteLength);
  const manifest = JSON.stringify({
    version: 1,
    directMuscle: !!directMuscle,
    obs: spec.OBS,
    h1: spec.H1,
    h2: spec.H2,
    act: spec.ACT,
    weightFloats,
    count: arrays.length,
    skills: slots,
  }, null, 2) + '\n';
  const manifestBuf = Buffer.from(manifest, 'utf8');
  if (!fs.existsSync(binPath) || !binBuf.equals(fs.readFileSync(binPath))) fs.writeFileSync(binPath, binBuf);
  if (!fs.existsSync(jsonPath) || !manifestBuf.equals(fs.readFileSync(jsonPath))) fs.writeFileSync(jsonPath, manifestBuf);
  return { binPath, jsonPath, skills: slots, weightFloats, bytes: binBuf.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const res = await packHumanMotorPolicies(root);
  console.log(`packed ${Object.keys(res.skills).length} musculoskeletal policies (${Object.keys(res.skills).join(', ')}): ${(res.bytes / 1024).toFixed(0)} KB -> ${path.relative(root, res.binPath)}`);
}
