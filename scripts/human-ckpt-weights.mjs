// Writes the policy weights file from a trainer checkpoint (for drawing a saved "best" state).
//   node scripts/human-ckpt-weights.mjs <checkpoint.json> <out-weights.js>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHumanBody } from '../js/human-body.js';
import { calibrateHumanBody } from '../js/human-body-sim.js';
import { humanPolicySpec } from '../js/human-policy.js';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const spec = humanPolicySpec(calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/crew/human-body/body-male.json'), 'utf8')))));
const ck = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), all = Buffer.from(ck.params, 'base64');
const f = new Float32Array(all.buffer, all.byteOffset, spec.WEIGHTS);
fs.writeFileSync(process.argv[3], `// Motor policy weights from ${path.basename(process.argv[2])} (update ${ck.updates}).\nexport const HUMAN_MOTOR_WEIGHTS = new Float32Array(Uint8Array.from(atob('${Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString('base64')}'), (c) => c.charCodeAt(0)).buffer);\n`);
console.log(`update ${ck.updates}, levels ${ck.levels.map((v) => +v.toFixed(2)).join(' ')}, score ${ck.score ?? '-'}`);
