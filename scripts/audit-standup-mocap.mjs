// Quick per-clip CPU diagnostic for Stage-1 standup_mocap checkpoints.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildHumanBody } from '../js/human-body.js';
import * as sim from '../js/human-body-sim.js';
import { createMuscleTeacher, stepHumanControlTeacher } from '../js/human-muscle-teacher.js';
import { humanPolicySpec, packHumanObservation, evaluateHumanPolicy, humanJointTarget, humanStiffness, expandHumanPolicyObs } from '../js/human-policy.js';
import { packHumanGetupLibrary, HUMAN_GETUP_CLIP_SPECS, HUMAN_GETUP_CORE_TRIALS } from '../js/human-pose-library.js';

const args = process.argv.slice(2);
const coreOnly = args.includes('--core');
const floorOnly = args.includes('--floor');
const riseOnly = args.includes('--rise');
const trialsArg = args.find((a) => a.startsWith('--trials='))?.split('=')[1]?.split(',').filter(Boolean) ?? null;
const posArgs = args.filter((a) => !a.startsWith('--'));
const wPath = posArgs[0] || 'js/models/human-motor-standup-mocap-v7-weights.js';
const wfs = (posArgs[1] || '0.25,0.50,0.75,1.0').split(',').map(Number);

const { HUMAN_MOTOR_WEIGHTS: W_RAW } = await import(pathToFileURL(path.resolve(wPath)).href);
const body = sim.calibrateHumanBody(buildHumanBody(JSON.parse(fs.readFileSync('assets/crew/human-body/body-male.json', 'utf8'))));
const meta = JSON.parse(fs.readFileSync('assets/mocap/human-pose-library.json', 'utf8'));
const raw = new Float32Array(fs.readFileSync('assets/mocap/human-pose-library.bin').buffer);
const lib = packHumanGetupLibrary(meta, raw, body, { coreOnly, floorOnly, riseOnly, trials: trialsArg });
const specs = trialsArg
  ? HUMAN_GETUP_CLIP_SPECS.filter((s) => trialsArg.includes(s.trial))
  : (coreOnly ? HUMAN_GETUP_CLIP_SPECS.filter((s) => HUMAN_GETUP_CORE_TRIALS.has(s.trial)) : HUMAN_GETUP_CLIP_SPECS);
const D = lib.data, L = body.layout, NJ = L.NJ, ST = 2 * NJ + 13;
const specOld = humanPolicySpec(body, { directMuscle: false, withSensors: true, withMorph: false });
const spec = humanPolicySpec(body, { directMuscle: false, withSensors: true, withMorph: true });
const W = W_RAW.length === specOld.WEIGHTS ? expandHumanPolicyObs(W_RAW, specOld, spec) : W_RAW;
const teacher = createMuscleTeacher(body);
const st = sim.createHumanState(body);
const obs = new Float32Array(spec.OBS), act = new Float32Array(spec.ACT), fa = new Float32Array(spec.ACT), tgt = new Float64Array(NJ);

const clips = []; let cur = 0;
for (let i = 0; i < D.length / ST; i++) if (D[i * ST + 2 * NJ + 11] === 0) { clips.push({ c0: cur, clen: i - cur + 1 }); cur = i + 1; }
const quatToR = (q) => { const [X, Y, Z, Wq] = q; return [1 - 2 * (Y * Y + Z * Z), 2 * (X * Y - Wq * Z), 2 * (X * Z + Wq * Y), 2 * (X * Y + Wq * Z), 1 - 2 * (X * X + Z * Z), 2 * (Y * Z - Wq * X), 2 * (X * Z - Wq * Y), 2 * (Y * Z + Wq * X), 1 - 2 * (X * X + Y * Y)]; };

for (const wf of wfs) {
  console.log(`\n=== ${path.basename(wPath)} @ winFrac=${wf.toFixed(3)} (${coreOnly ? 'core' : 'all'}${floorOnly ? ',floor' : ''}) ===`);
  let nOk = 0;
  for (let c = 0; c < clips.length; c += 2) {
    const { c0, clen } = clips[c];
    const endH = D[(c0 + clen - 1) * ST + 2 * NJ + 10];
    const isFloorClip = endH < 0.72;
    const fStart = wf >= 0.999 ? 0 : Math.max(0, Math.min(clen - 5, clen - 1 - Math.floor(wf * (clen - 1))));
    const o0 = (c0 + fStart) * ST;
    const q0 = new Float64Array(NJ); for (let j = 0; j < NJ; j++) q0[j] = D[o0 + j];
    sim.resetHumanState(st, { q: q0, quat: [D[o0 + NJ], D[o0 + NJ + 1], D[o0 + NJ + 2], D[o0 + NJ + 3]] });
    for (let j = 0; j < NJ; j++) st.qd[j] = D[o0 + NJ + 4 + j];
    for (let i = 0; i < 6; i++) st.v0[i] = D[o0 + 2 * NJ + 4 + i];
    sim.kinematics(st);
    const y0 = st.pos[1]; fa.fill(0);
    const maxSteps = Math.min(720, (clen - 1 - fStart) * 14 + 110);
    let cursor = fStart, failStep = -1, failWhy = '', stood = 0, divCnt = 0, maxY = y0;
    for (let step = 0; step < maxSteps; step++) {
      const fLook = Math.min(clen - 1, cursor + 0.75);
      const i0 = Math.floor(fLook), i1 = Math.min(clen - 1, i0 + 1), fr = fLook - i0;
      const a = (c0 + i0) * ST, b = (c0 + i1) * ST;
      const qRef = new Float64Array(NJ); for (let j = 0; j < NJ; j++) qRef[j] = D[a + j] * (1 - fr) + D[b + j] * fr;
      const Ra = quatToR([D[a + NJ], D[a + NJ + 1], D[a + NJ + 2], D[a + NJ + 3]]);
      const Rb = quatToR([D[b + NJ], D[b + NJ + 1], D[b + NJ + 2], D[b + NJ + 3]]);
      const gRef = [Ra[3] * (1 - fr) + Rb[3] * fr, Ra[4] * (1 - fr) + Rb[4] * fr, Ra[5] * (1 - fr) + Rb[5] * fr];
      const gn = Math.hypot(gRef[0], gRef[1], gRef[2]) || 1; gRef[0] /= gn; gRef[1] /= gn; gRef[2] /= gn;

      const ci0 = Math.floor(cursor), ci1 = Math.min(clen - 1, ci0 + 1), cfr = cursor - ci0;
      const ca = (c0 + ci0) * ST, cb = (c0 + ci1) * ST;
      const yRef = D[ca + 2 * NJ + 10] * (1 - cfr) + D[cb + 2 * NJ + 10] * cfr;
      const Rca = quatToR([D[ca + NJ], D[ca + NJ + 1], D[ca + NJ + 2], D[ca + NJ + 3]]);
      const Rcb = quatToR([D[cb + NJ], D[cb + NJ + 1], D[cb + NJ + 2], D[cb + NJ + 3]]);
      const cG = [Rca[3] * (1 - cfr) + Rcb[3] * cfr, Rca[4] * (1 - cfr) + Rcb[4] * cfr, Rca[5] * (1 - cfr) + Rcb[5] * cfr];
      const cgn = Math.hypot(cG[0], cG[1], cG[2]) || 1; cG[0] /= cgn; cG[1] /= cgn; cG[2] /= cgn;
      const oriCos = st.R_w[3] * cG[0] + st.R_w[4] * cG[1] + st.R_w[5] * cG[2];
      const dh = Math.abs(st.pos[1] - yRef);
      maxY = Math.max(maxY, st.pos[1]);
      const isDone = isFloorClip
        ? (Math.abs(st.pos[1] - endH) < 0.16 && oriCos > 0.76 && st.pos[1] > 0.34)
        : (st.pos[1] > 0.80 && st.R_w[4] > 0.88);
      const atEnd = cursor >= clen - 1.5 || (cursor >= clen - 5.5 && isDone);
      const endFail = isFloorClip ? (st.pos[1] < 0.26 || oriCos < 0.35) : (st.pos[1] < 0.55 || st.R_w[4] < 0.50);
      if (step >= 16 && (oriCos < 0.25 || dh > 0.32 || (atEnd && endFail))) divCnt++; else divCnt = Math.max(0, divCnt - 1);
      if (divCnt >= 16) { failStep = step; failWhy = `@${step} cos=${oriCos.toFixed(2)} y=${st.pos[1].toFixed(2)}/ref=${yRef.toFixed(2)} maxY=${maxY.toFixed(2)} cur=${cursor.toFixed(1)}/${clen - 1}`; break; }
      if (atEnd && isDone) stood++;
      const cmd = { task: 3, pose: { q: qRef, up: gRef, stepsLeft: 25 } };
      packHumanObservation(spec, st, cmd, obs); obs[spec.O_TIME] = 1.0;
      evaluateHumanPolicy(spec, obs, W, act);
      for (let j = 0; j < spec.ACT; j++) fa[j] = 0.65 * Math.max(-1.15, Math.min(1.15, act[j])) + 0.35 * fa[j];
      for (let j = 0; j < NJ; j++) tgt[j] = humanJointTarget(spec, j, Math.max(-1, Math.min(1, fa[j])), qRef);
      const stiff = Math.max(0.40, Math.min(2.80, 1.60 + 1.00 * fa[spec.ACT_STIFF]));
      stepHumanControlTeacher(teacher, st, tgt, { stiffness: stiff }, { maxIter: 4 });
      const tt = Math.max(0, Math.min(1, 1 - Math.max(0, 1 - oriCos) / 0.28)) * Math.max(0, Math.min(1, 1 - dh / 0.22));
      cursor = Math.min(clen - 1, cursor + (isDone && cursor >= clen - 6.5 ? 0.12 : (0.015 + 0.075 * tt)));
    }
    const ok = failStep < 0 && stood >= 25;
    if (ok) nOk++;
    const sp = specs[c >> 1];
    console.log(`${(sp.trial + '(' + sp.kind + ')').padEnd(15)} f=${String(fStart).padStart(2)}/${clen} y0=${y0.toFixed(2)} ${ok ? `OK held=${stood} endY=${st.pos[1].toFixed(2)}` : `FAIL ${failWhy || `noGoal endY=${st.pos[1].toFixed(2)}`}`}`);
  }
  console.log(`SUMMARY wf=${wf}: ${nOk}/${specs.length}`);
}
