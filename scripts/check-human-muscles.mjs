// Which way does each major muscle act? Measures every muscle's moment arm at the joints it should move (how much its
// line lengthens per radian, force-weighted over its lines) in the anatomical posture, and holds the sign against
// textbook action. Usage: node scripts/check-human-muscles.mjs
import fs from 'node:fs';
const R = new URL('..', import.meta.url).pathname;
const { buildHumanBody } = await import(R + 'js/human-body.js');
const sim = await import(R + 'js/human-body-sim.js');
const body = sim.calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync(R + 'assets/crew/human-body/body-male.json'))));
const L = body.layout, st = sim.createHumanState(body);
// [muscle (left side), joint, +1 if it should turn the joint positive, -1 negative]
const EXPECT = [
  ['gluteus maximus', 'thigh_l.flex', -1], ['iliacus', 'thigh_l.flex', 1], ['psoas major', 'thigh_l.flex', 1], ['rectus femoris', 'thigh_l.flex', 1], ['rectus femoris', 'calf_l.flex', -1],
  ['vastus lateralis', 'calf_l.flex', -1], ['vastus medialis', 'calf_l.flex', -1], ['vastus intermedius', 'calf_l.flex', -1],
  ['long head of biceps femoris', 'thigh_l.flex', -1], ['long head of biceps femoris', 'calf_l.flex', 1], ['short head of biceps femoris', 'calf_l.flex', 1],
  ['semitendinosus', 'thigh_l.flex', -1], ['semitendinosus', 'calf_l.flex', 1], ['semimembranosus', 'thigh_l.flex', -1], ['semimembranosus', 'calf_l.flex', 1],
  ['medial head of gastrocnemius', 'calf_l.flex', 1], ['medial head of gastrocnemius', 'foot_l.dorsiflex', -1], ['lateral head of gastrocnemius', 'foot_l.dorsiflex', -1],
  ['soleus', 'foot_l.dorsiflex', -1], ['tibialis anterior', 'foot_l.dorsiflex', 1], ['tibialis posterior', 'foot_l.dorsiflex', -1], ['fibularis longus', 'foot_l.dorsiflex', -1],
  ['extensor digitorum longus', 'foot_l.dorsiflex', 1], ['flexor hallucis longus', 'foot_l.dorsiflex', -1],
  ['gluteus medius', 'thigh_l.abduct', 1], ['gluteus minimus', 'thigh_l.abduct', 1], ['tensor fasciae latae', 'thigh_l.abduct', 1], ['adductor longus', 'thigh_l.abduct', -1], ['adductor magnus', 'thigh_l.abduct', -1], ['gracilis', 'thigh_l.abduct', -1],
  ['sartorius', 'thigh_l.flex', 1], ['sartorius', 'calf_l.flex', 1],
  ['long head of biceps brachii', 'lowerarm_l.flex', 1], ['short head of biceps brachii', 'lowerarm_l.flex', 1], ['brachialis', 'lowerarm_l.flex', 1], ['brachioradialis', 'lowerarm_l.flex', 1],
  ['long head of triceps brachii', 'lowerarm_l.flex', -1], ['lateral head of triceps brachii', 'lowerarm_l.flex', -1], ['medial head of triceps brachii', 'lowerarm_l.flex', -1],
  ['acromial part of deltoid', 'upperarm_l.abduct', 1], ['supraspinatus', 'upperarm_l.abduct', 1], ['sternocostal part of pectoralis major', 'upperarm_l.abduct', -1], ['teres major', 'upperarm_l.abduct', -1],
  ['clavicular part of deltoid', 'upperarm_l.forward', 1], ['spinal part of deltoid', 'upperarm_l.forward', -1], ['clavicular part of pectoralis major', 'upperarm_l.forward', 1],
  ['teres major', 'upperarm_l.forward', -1], ['long head of triceps brachii', 'upperarm_l.forward', -1],
  ['flexor carpi radialis', 'hand_l.flex', 1], ['extensor carpi radialis longus', 'hand_l.flex', -1], ['extensor carpi ulnaris', 'hand_l.flex', -1],
  ['flexor digitorum profundus', 'hand_l.flex', 1], ['extensor digitorum', 'hand_l.flex', -1],
  ['extensor carpi ulnaris', 'hand_l.deviate', 1], ['extensor carpi radialis longus', 'hand_l.deviate', -1],
  ['pronator quadratus', 'radius_l.pronate', 1], ['humeral head of pronator teres', 'radius_l.pronate', 1], ['supinator', 'radius_l.pronate', -1],
  ['latissimus dorsi', 'upperarm_l.forward', -1], ['latissimus dorsi', 'upperarm_l.abduct', -1], ['rectus abdominis', 'spine_01.flex', 1], ['rectus abdominis', 'spine_02.flex', 1], ['multifidus', 'spine_01.flex', -1], ['internal oblique', 'spine_02.flex', 1],
  ['iliocostalis lumborum', 'spine_01.flex', -1], ['longissimus thoracis', 'spine_02.flex', -1], ['external oblique', 'spine_02.flex', 1],
];
const nameOf = (base) => {
  for (const n of [`left ${base}`, base.replace(' of ', ' of left '), base.replace(/^(\w+ (head|part) of )/, '$1left ')]) if (body.groupIndex(n) != null) return n;
  return body.groups.map((g) => g.name).find((n) => n.includes('left') && n.replace('left ', '') === base) ?? null;
};
const lengthsAt = (q) => { sim.resetHumanState(st, { q, y: 2 }); return body.lines.map((_, m) => sim.humanLineLength(st, m)); };
let ok = 0, bad = 0, missing = 0;
const rows = [];
for (const [base, joint, want] of EXPECT) {
  const name = nameOf(base), j = body.jointIndex(joint);
  if (name == null) { missing++; rows.push(`  absent   ${base}`); continue; }
  const g = body.groupIndex(name), q = Float64Array.from(body.anatomicalPose), h = 0.02;
  q[j] += h; const up = lengthsAt(q); q[j] -= 2 * h; const dn = lengthsAt(q);
  let arm = 0, f = 0;
  body.lines.forEach((l, m) => { if (l.group === g) { arm += l.fmax * (up[m] - dn[m]) / (2 * h); f += l.fmax; } });
  arm /= f;
  const acts = -Math.sign(arm), pass = Math.abs(arm) > 0.002 && acts === want;
  pass ? ok++ : bad++;
  rows.push(`  ${pass ? 'ok   ' : 'WRONG'}    ${base.padEnd(40)} ${joint.padEnd(18)} moment arm ${(Math.abs(arm) * 100).toFixed(1).padStart(5)} cm, turns it ${acts > 0 ? 'positive' : 'negative'}${pass ? '' : ` (should be ${want > 0 ? 'positive' : 'negative'})`}`);
}
console.log(rows.join('\n'));
console.log(`${ok} right, ${bad} wrong, ${missing} absent of ${EXPECT.length} checks`);
