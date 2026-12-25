// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// End-to-end verification of the 48-locus diploid human biometrics genome, Anatomical Parts Manifest,
// Python (forestmodeler) <-> JS <-> WebGPU WGSL parity, autosomal + XX/XY Mendelian inheritance,
// fixed-organ 24 mm oculus invariant, and full people-continuum GPU pipeline compilation & execution.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createDevServer } from '../server.mjs';
import { CREW_JOINT_NAMES } from '../js/crew-skeleton.js';
import {
  ANATOMICAL_SCALING_MODES, CREW_JOINT_TO_ANATOMY, FIXED_OCULUS_DIAMETER_M, HUMAN_ANATOMY_MANIFEST,
  classifyHumanPartAnatomy,
} from '../js/human-anatomy-manifest.js';
import {
  ANCESTRY_ALLELE_POOLS, HUMAN_GENOME_LOCI, HUMAN_GENOME_NUM_LOCI, HUMAN_GENOME_WORDS, HUMAN_PHENOTYPE_VEC4S,
  LOCUS_MODE, expressHumanPhenotype, packHumanGenome, recombineHumanGenomes, resolvePedigreeGenomes,
  sampleFounderHumanGenome, unpackHumanGenome,
} from '../js/human-genome.js';
import { buildTownGenomesData } from '../js/townsfolk.js';

let server, browser, origin;
before(async () => {
  server = createDevServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: process.env.WEBGPU_BACKEND === 'metal'
      ? ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-gpu-watchdog']
      : ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-watchdog'],
  });
});
after(async () => {
  await browser?.close();
  server?.closeAllConnections?.();
  if (server) await new Promise((r) => server.close(r));
});

test('Anatomical Parts Manifest covers all 5 scaling laws, 93 crew joints, 11 FACS muscles, and fixed 24 mm oculus', () => {
  assert.equal(Object.keys(ANATOMICAL_SCALING_MODES).length, 5);
  assert.equal(FIXED_OCULUS_DIAMETER_M, 0.024);
  for (const jointName of CREW_JOINT_NAMES) {
    const partId = CREW_JOINT_TO_ANATOMY[jointName];
    assert.ok(partId && HUMAN_ANATOMY_MANIFEST[partId], `Missing anatomical part for joint ${jointName}`);
  }
  const oculusL = classifyHumanPartAnatomy('FACIAL_L_Eye');
  const oculusR = classifyHumanPartAnatomy('FACIAL_R_Eye');
  assert.equal(oculusL.scalingMode, 'fixed-organ');
  assert.equal(oculusR.scalingMode, 'fixed-organ');
  const muscles = Object.values(HUMAN_ANATOMY_MANIFEST).filter((p) => p.category === 'musculi');
  assert.ok(muscles.length >= 11, `Expected >= 11 FACS facial muscle parts, got ${muscles.length}`);
  const manifestLoci = new Set(HUMAN_GENOME_LOCI.map((l) => l.name));
  for (const part of Object.values(HUMAN_ANATOMY_MANIFEST)) {
    for (const driver of part.genomeDrivers) {
      assert.ok(manifestLoci.has(driver), `Unknown genome driver ${driver} on part ${part.id}`);
    }
  }
});

test('48-locus diploid genome has zero dead loci, lossless 64-byte packing, and Mendelian autosomal + XX/XY meiosis', () => {
  assert.equal(HUMAN_GENOME_LOCI.length, HUMAN_GENOME_NUM_LOCI);
  assert.equal(HUMAN_GENOME_WORDS, 16);
  assert.equal(HUMAN_PHENOTYPE_VEC4S, 16);

  // Zero dead genes: flipping each locus from 0 to 15 on an adult XY male must change at least one phenotype output.
  const baseMat = new Uint8Array(HUMAN_GENOME_NUM_LOCI).fill(7);
  const basePat = new Uint8Array(HUMAN_GENOME_NUM_LOCI).fill(7);
  for (let i = 42; i < 46; i++) basePat[i] = 0;
  for (let i = 46; i < 48; i++) baseMat[i] = 0;
  const flatPheno = (g, age = 48) => {
    const ph = expressHumanPhenotype(g, { ageYears: age, nutrition: 1.0, activity: 0.5 });
    return [
      ph.statureM, ph.limbRatio, ph.brachialIndex, ph.cruralIndex, ph.claviculaWidth, ph.thoracicDepth,
      ph.pelvisWidth, ph.robusticity, ph.cervicalLength, ph.acralScale, ph.muscleMass, ph.adiposity,
      ph.gynoidAndroid, ph.buccalFat, ph.cephalicIndex, ph.faceHeight, ph.frontalBossing, ph.browRidge,
      ph.eyeSpacing, ph.palpebralHeight, ph.canthalEpicanthus, ph.noseBridgeHeight, ph.noseDorsumProfile,
      ph.noseTipProjection, ph.noseAlaeWidth, ph.zygomaProminence, ph.maxillaPrognathism, ph.mandibleBreadth,
      ph.chinProjection, ph.lipFullness, ph.auriculaScale, ph.facialMuscleTone,
      ...ph.skinRGB, ph.skinFreckle, ...ph.irisInnerRGB, ...ph.irisMidRGB, ph.irisLimbal,
      ...ph.hairRGB, ph.hairGrayFraction, ph.hairCurlKink, ph.hairCaliber, ph.eyebrowFullness,
      ph.hairlineRecession, ph.beardMustache, ph.beardChin, ph.beardCheekJaw, ph.dermalWrinkle,
    ];
  };
  for (const spec of HUMAN_GENOME_LOCI) {
    const loM = new Uint8Array(baseMat), loP = new Uint8Array(basePat);
    const hiM = new Uint8Array(baseMat), hiP = new Uint8Array(basePat);
    if (spec.mode === LOCUS_MODE.Y_LINKED) {
      loP[spec.index] = 0; hiP[spec.index] = 15;
    } else if (spec.mode === LOCUS_MODE.X_LINKED) {
      loM[spec.index] = 0; hiM[spec.index] = 15;
    } else {
      loM[spec.index] = 0; loP[spec.index] = 0;
      hiM[spec.index] = 15; hiP[spec.index] = 15;
    }
    const vLo = flatPheno({ maternal: loM, paternal: loP, sexXY: true });
    const vHi = flatPheno({ maternal: hiM, paternal: hiP, sexXY: true });
    let maxDiff = 0;
    for (let k = 0; k < vLo.length; k++) maxDiff = Math.max(maxDiff, Math.abs(vHi[k] - vLo[k]));
    assert.ok(maxDiff > 1e-4, `Dead locus detected: #${spec.index} ${spec.name} (${spec.geneSymbol})`);
  }

  // Exact 64-byte pack/unpack round-trip
  const mother = sampleFounderHumanGenome('west_central_african', 1550, { sexXY: false, personId: 101 });
  const father = sampleFounderHumanGenome('northern_european', 1550, { sexXY: true, personId: 102 });
  const packed = packHumanGenome(father);
  assert.equal(packed.byteLength, 64);
  const unpacked = unpackHumanGenome(packed);
  assert.equal(unpacked.sexXY, true);
  assert.equal(unpacked.personId, 102);
  assert.deepEqual([...unpacked.maternal], [...father.maternal]);
  assert.deepEqual([...unpacked.paternal], [...father.paternal]);

  // Strict XX/XY allosomal meiosis (zero mutation test)
  const daughter = recombineHumanGenomes(mother, father, 7777, { childId: 201, sexXY: false, mutationRate: 0 });
  const son = recombineHumanGenomes(mother, father, 7778, { childId: 202, sexXY: true, mutationRate: 0 });
  assert.equal(daughter.sexXY, false);
  assert.equal(son.sexXY, true);
  for (let i = 42; i < 46; i++) {
    assert.equal(daughter.paternal[i], father.maternal[i], `Daughter must inherit father's X at locus ${i}`);
    assert.equal(son.paternal[i], 0, `Son has no paternal X at locus ${i}`);
    assert.ok(son.maternal[i] === mother.maternal[i] || son.maternal[i] === mother.paternal[i]);
  }
  for (let i = 46; i < 48; i++) {
    assert.equal(daughter.paternal[i], 0, `Daughter must carry zero Y at locus ${i}`);
    assert.equal(son.paternal[i], father.paternal[i], `Son must inherit father's Y at locus ${i}`);
  }

  // Admixed children fall intermediate in epidermal eumelanin & curl between parents on average
  let meanChildSkin = 0, meanChildCurl = 0;
  const N = 40;
  for (let k = 0; k < N; k++) {
    const ch = recombineHumanGenomes(mother, father, 9000 + k, { childId: 300 + k, sexXY: (k & 1) === 0, mutationRate: 0 });
    const ph = expressHumanPhenotype(ch, { ageYears: 25 });
    meanChildSkin += ph.skinRGB[0];
    meanChildCurl += ph.hairCurlKink;
  }
  meanChildSkin /= N;
  meanChildCurl /= N;
  const mPh = expressHumanPhenotype(mother, { ageYears: 30 });
  const fPh = expressHumanPhenotype(father, { ageYears: 30 });
  assert.ok(meanChildSkin > mPh.skinRGB[0] && meanChildSkin < fPh.skinRGB[0], `Expected intermediate skin: ${mPh.skinRGB[0]} < ${meanChildSkin} < ${fPh.skinRGB[0]}`);
  assert.ok(meanChildCurl < mPh.hairCurlKink && meanChildCurl > fPh.hairCurlKink, `Expected intermediate curl: ${fPh.hairCurlKink} < ${meanChildCurl} < ${mPh.hairCurlKink}`);
});

test('Pedigree resolver and buildTownGenomesData propagate real Castle & Commons family genetics', () => {
  const souls = [
    { id: 10, sex: 'f', age: 42, familyId: 1, motherId: 0, fatherId: 0 },
    { id: 11, sex: 'm', age: 44, familyId: 1, motherId: 0, fatherId: 0 },
    { id: 12, sex: 'm', age: 16, familyId: 1, motherId: 10, fatherId: 11 },
    { id: 13, sex: 'f', age: 11, familyId: 1, motherId: 10, fatherId: 11 },
  ];
  const map = resolvePedigreeGenomes(souls, { worldSeed: 1550, africanShare: 0.1 });
  assert.equal(map.get(12).motherId, 10);
  assert.equal(map.get(12).fatherId, 11);
  assert.equal(map.get(13).generation, 1);
  const packed = buildTownGenomesData({ souls, walkers: new Float32Array(0) }, souls.length, { port: { name: 'Lisbon' } });
  assert.equal(packed.length, souls.length * HUMAN_GENOME_WORDS);
  assert.ok(souls[2].genome && souls[2].biometrics.statureM > 1.35);
  assert.ok(souls[3].biometrics.statureM < souls[0].biometrics.statureM, '11yo daughter must be shorter than 42yo mother');
});

test('Bit-exact parity between forestmodeler Python and waterworld JS phenotype evaluation', (t) => {
  const fmDir = '/Users/alexwall/dev/forestmodeler';
  if (!fs.existsSync(`${fmDir}/gardenplans/human_genome.py`)) {
    t.skip('forestmodeler repo not present on this host');
    return;
  }
  const sample = sampleFounderHumanGenome('iberian_atlantic', 2026, { sexXY: true, personId: 42 });
  const jsPacked = Array.from(packHumanGenome(sample));
  const jsPheno = expressHumanPhenotype(sample, { ageYears: 46.5, nutrition: 0.96, activity: 0.72 });
  const pyOut = execFileSync('uv', [
    'run', 'python', '-c',
    `import json
from gardenplans.human_genome import HumanGenome, pack_genome_u32x16, express_phenotype
g = HumanGenome(maternal=tuple(${JSON.stringify(Array.from(sample.maternal))}), paternal=tuple(${JSON.stringify(Array.from(sample.paternal))}), sex_xy=True, person_id=42, mother_id=0, father_id=0, generation=0, mutation_salt=${sample.mutationSalt})
p = express_phenotype(g, age_years=46.5, nutrition=0.96, activity=0.72)
print(json.dumps({
  "packed": [int(x) for x in pack_genome_u32x16(g)],
  "statureM": p.stature_m, "statureScale": p.stature_scale,
  "limbRatio": p.limb_ratio, "claviculaWidth": p.clavicula_width,
  "cephalicIndex": p.cephalic_index, "noseBridgeHeight": p.nose_bridge_height,
  "skinRGB": list(p.skin_rgb), "skinFreckle": p.skin_freckle,
  "irisInnerRGB": list(p.iris_inner_rgb), "irisMidRGB": list(p.iris_mid_rgb),
  "hairRGB": list(p.hair_rgb), "hairGrayFraction": p.hair_gray_fraction,
  "hairCurlKink": p.hair_curl_kink, "beardChin": p.beard_chin, "dermalWrinkle": p.dermal_wrinkle,
}))`,
  ], { cwd: fmDir, encoding: 'utf8' });
  const py = JSON.parse(pyOut.trim());
  assert.deepEqual(jsPacked, py.packed, '64-byte HumanGenomePacked must be bit-exact between Python and JS');
  for (const key of ['statureM', 'statureScale', 'limbRatio', 'claviculaWidth', 'cephalicIndex', 'noseBridgeHeight', 'skinFreckle', 'hairGrayFraction', 'hairCurlKink', 'beardChin', 'dermalWrinkle']) {
    assert.ok(Math.abs(jsPheno[key] - py[key]) < 1e-5, `Parity drift on ${key}: JS=${jsPheno[key]} vs Py=${py[key]}`);
  }
  for (const vecKey of ['skinRGB', 'irisInnerRGB', 'irisMidRGB', 'hairRGB']) {
    for (let c = 0; c < 3; c++) {
      assert.ok(Math.abs(jsPheno[vecKey][c] - py[vecKey][c]) < 1e-5, `Parity drift on ${vecKey}[${c}]`);
    }
  }
});

test('WebGPU WGSL humanEvalPhenotype matches JS CPU parity, preserves 24 mm oculus, and compiles full crew/hair/garment continuum', { timeout: 180000 }, async () => {
  const page = await browser.newPage();
  await page.route('**/__human-biometrics', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`${origin}/__human-biometrics`);
  try {
    const result = await page.evaluate(async () => {
      const { sampleFounderHumanGenome, recombineHumanGenomes, packHumanGenome, expressHumanPhenotype, HUMAN_GENOME_WORDS, HUMAN_PHENOTYPE_VEC4S } = await import('/js/human-genome.js');
      const { HUMAN_GENOME_WGSL } = await import('/js/wgsl/human-genome.js');
      const { HUMAN_MORPH_WGSL } = await import('/js/wgsl/human-morph.js');
      const { requestCrewContinuumPipelines, requestCrewContinuumPose } = await import('/js/crew-continuum-draw.js');
      const { withCelestialFrame } = await import('/js/wgsl/celestial.js');
      const { withSceneShadowCount } = await import('/js/wgsl/shadows.js');
      const { pruneWGSLFunctions } = await import('/js/wgsl-prune.js');
      const { createGPUProgramCache } = await import('/js/gpu-program-cache.js');
      const { CREW_CONTINUUM_MATERIAL, HAIR_CONTINUUM_MATERIAL } = await import('/js/wgsl/crew-continuum.js');
      const { continuumModuleWGSL } = await import('/js/wgsl/continuum-cut.js');

      const adapter = await navigator.gpu.requestAdapter();
      const device = await adapter.requestDevice({
        requiredLimits: {
          maxStorageBuffersPerShaderStage: adapter.limits.maxStorageBuffersPerShaderStage,
          maxSampledTexturesPerShaderStage: adapter.limits.maxSampledTexturesPerShaderStage,
        },
      });
      const errors = [];
      device.addEventListener('uncapturederror', (e) => errors.push(e.error.message));

      // 1. Compile ALL crew/hair/garment/stand/pose continuum pipelines and verify zero WGSL errors & zero discard.
      const compiled = [];
      const { shader } = createGPUProgramCache({
        device,
        prepare: (code) => pruneWGSLFunctions(withCelestialFrame(withSceneShadowCount(code, 1))),
        report: (messages, code, label) => {
          for (const m of messages) if (m.type === 'error') compiled.push(`${label}:${m.lineNum}:${m.linePos} ${m.message} | ${code.split('\n')[m.lineNum - 1]?.trim()}`);
        },
      });
      let P = null, pose = null;
      try {
        P = await requestCrewContinuumPipelines({ device, shader, fetchAsset: null });
        pose = await requestCrewContinuumPose({ device, shader });
      } catch (err) {
        return { errors, compiled, compileThrown: String(err?.message || err) };
      }

      // 2. Run GPU compute evaluation of humanEvalPhenotype + 24 mm oculus fixed-organ test on a 4-person pedigree.
      const mother = sampleFounderHumanGenome('west_central_african', 1550, { sexXY: false, personId: 1 });
      const father = sampleFounderHumanGenome('northern_european', 1550, { sexXY: true, personId: 2 });
      const daughter = recombineHumanGenomes(mother, father, 1551, { childId: 3, sexXY: false, mutationRate: 0 });
      const son = recombineHumanGenomes(mother, father, 1552, { childId: 4, sexXY: true, mutationRate: 0 });
      const fam = [
        { g: mother, age: 34.0 },
        { g: father, age: 58.0 },
        { g: daughter, age: 10.0 },
        { g: son, age: 21.0 },
      ];
      const packed = new Uint32Array(fam.length * HUMAN_GENOME_WORDS);
      const ages = new Float32Array(fam.length);
      fam.forEach((f, i) => { packHumanGenome(f.g, packed, i * HUMAN_GENOME_WORDS); ages[i] = f.age; });

      const testWGSL = HUMAN_MORPH_WGSL + HUMAN_GENOME_WGSL + /* wgsl */`
@group(0) @binding(0) var<storage,read> genomes:array<HumanGenomePacked>;
@group(0) @binding(1) var<storage,read> ages:array<f32>;
@group(0) @binding(2) var<storage,read_write> outPheno:array<vec4f>;
@group(0) @binding(3) var<storage,read_write> outEyeDiam:array<f32>;
@group(0) @binding(4) var<storage,read_write> outPed:array<vec4f>;
@compute @workgroup_size(4) fn main(@builtin(global_invocation_id) gid:vec3u) {
  let i = gid.x;
  if (i >= arrayLength(&genomes)) { return; }
  let ev = humanEvalPhenotype(genomes[i], ages[i], 1.0, 0.5, vec4f(0.2, 0.1, 0.3, 0.0), vec4f(0.8, 0.0, 0.4, 0.0), vec4f(0.0, 0.3, 0.0, 0.0), 0.1);
  for (var k = 0u; k < 16u; k++) { outPheno[i * 16u + k] = ev[k]; }
  // Fixed-organ 24 mm oculus test: measure morphed diameter across left eyeball (+X/-X poles 24 mm apart)!
  let female = (genomes[i].hdr.x & 1u) == 0u;
  let faceRef = select(vec4f(-0.0074, 1.6477, 0.1204, 0.0379), vec4f(-0.0037, 1.5867, 0.0528, 0.0330), female);
  let spareZ = humanMorphPackZ(i + 1u, female);
  let spareW = humanMorphPackW(0.0, 0.0, false) | HUMAN_MORPH_PHENO_TAIL_BIT;
  var bio = HumanBiometricsGPU(ev[0], ev[1], ev[2], ev[3], ev[4], ev[5], ev[6], ev[7], ev[14], ev[15], faceRef, vec4f(0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0));
  bio.p4.z = 1.0; // extreme interocular spacing!
  let pL = humanBiometricsMorphPoint(vec3f(faceRef.x + faceRef.w - 0.012, faceRef.y, faceRef.z), spareZ, spareW, bio);
  let pR = humanBiometricsMorphPoint(vec3f(faceRef.x + faceRef.w + 0.012, faceRef.y, faceRef.z), spareZ, spareW, bio);
  outEyeDiam[i] = length(pR - pL);

  // Pediatric craniofacial morphogenesis audit on lane 0 (adult childness=0 vs 8yo childness=0.72 on sailor-male landmarks):
  if (i == 0u) {
    let ec = vec3f(-0.0074, 1.6477, 0.1204);
    let refM = vec4f(ec, 0.0379);
    let szM = humanMorphPackZ(7u, false);
    let swA = humanMorphPackW(0.0, 0.0, false) | HUMAN_MORPH_PHENO_TAIL_BIT;
    let swC = humanMorphPackW(0.72, 0.0, false) | HUMAN_MORPH_PHENO_TAIL_BIT;
    var neutralBio: HumanBiometricsGPU;
    neutralBio.p0 = vec4f(1.0, 0.0, 0.0, 0.0);
    neutralBio.p1 = vec4f(0.0); neutralBio.p2 = vec4f(0.0); neutralBio.p3 = vec4f(0.0);
    neutralBio.p4 = vec4f(0.0); neutralBio.p5 = vec4f(0.0); neutralBio.p6 = vec4f(0.0);
    neutralBio.p7 = vec4f(0.0, 0.0, 0.0, 0.85);
    neutralBio.auA = vec4f(0.0); neutralBio.auB = vec4f(0.0); neutralBio.faceRef = refM;
    let nosePt = ec + vec3f(0.0, -0.040, 0.050);
    let earTop = ec + vec3f(0.092, 0.012, -0.105);
    let earBot = ec + vec3f(0.092, -0.030, -0.105);
    let cheekPt = ec + vec3f(0.042, -0.055, 0.010);
    let jawPt = ec + vec3f(0.057, -0.078, -0.033);
    let chinPt = ec + vec3f(0.0, -0.103, 0.022);
    let browPt = ec + vec3f(0.020, 0.023, 0.029);
    let forePt = ec + vec3f(0.0, 0.054, 0.019);
    let eyePt = ec + vec3f(0.0379, 0.0, 0.0);
    let eyeA = humanBiometricsMorphPoint(eyePt, szM, swA, neutralBio);
    let eyeC = humanBiometricsMorphPoint(eyePt, szM, swC, neutralBio);
    let noseA = humanBiometricsMorphPoint(nosePt, szM, swA, neutralBio) - eyeA;
    let noseC = humanBiometricsMorphPoint(nosePt, szM, swC, neutralBio) - eyeC;
    let earHA = humanBiometricsMorphPoint(earTop, szM, swA, neutralBio).y - humanBiometricsMorphPoint(earBot, szM, swA, neutralBio).y;
    let earHC = humanBiometricsMorphPoint(earTop, szM, swC, neutralBio).y - humanBiometricsMorphPoint(earBot, szM, swC, neutralBio).y;
    let earXA = humanBiometricsMorphPoint(earTop, szM, swA, neutralBio).x - eyeA.x;
    let earXC = humanBiometricsMorphPoint(earTop, szM, swC, neutralBio).x - eyeC.x;
    let cheekA = humanBiometricsMorphPoint(cheekPt, szM, swA, neutralBio) - eyeA;
    let cheekC = humanBiometricsMorphPoint(cheekPt, szM, swC, neutralBio) - eyeC;
    let jawA = humanBiometricsMorphPoint(jawPt, szM, swA, neutralBio) - eyeA;
    let jawC = humanBiometricsMorphPoint(jawPt, szM, swC, neutralBio) - eyeC;
    let chinA = humanBiometricsMorphPoint(chinPt, szM, swA, neutralBio) - eyeA;
    let chinC = humanBiometricsMorphPoint(chinPt, szM, swC, neutralBio) - eyeC;
    let browA = humanBiometricsMorphPoint(browPt, szM, swA, neutralBio) - eyeA;
    let browC = humanBiometricsMorphPoint(browPt, szM, swC, neutralBio) - eyeC;
    let foreA = humanBiometricsMorphPoint(forePt, szM, swA, neutralBio) - eyeA;
    let foreC = humanBiometricsMorphPoint(forePt, szM, swC, neutralBio) - eyeC;
    // Normalize child relative coordinates by head scale factor (1 + 0.15 * 0.72^0.84 ≈ 1.1139) so we measure pure SHAPE!
    let hs = 1.0 + 0.15 * pow(0.72, 0.84);
    outPed[0] = vec4f(noseA.z, noseC.z / hs, noseA.y, noseC.y / hs);
    outPed[1] = vec4f(earHA, earHC / hs, earXA, earXC / hs);
    outPed[2] = vec4f(cheekA.x, cheekC.x / hs, cheekA.z, cheekC.z / hs);
    outPed[3] = vec4f(jawA.x, jawC.x / hs, chinA.z, chinC.z / hs);
    outPed[4] = vec4f(chinA.y, chinC.y / hs, browA.z - foreA.z, (browC.z - foreC.z) / hs);
  }
}
`;
      const mod = device.createShaderModule({ code: testWGSL });
      const info = await mod.getCompilationInfo();
      const testMsgs = info.messages.filter((m) => m.type === 'error').map((m) => `${m.lineNum}:${m.message}`);
      const pipe = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: mod, entryPoint: 'main' } });
      const B = GPUBufferUsage;
      const gBuf = device.createBuffer({ size: packed.byteLength, usage: B.STORAGE | B.COPY_DST });
      const aBuf = device.createBuffer({ size: ages.byteLength, usage: B.STORAGE | B.COPY_DST });
      const oBuf = device.createBuffer({ size: fam.length * HUMAN_PHENOTYPE_VEC4S * 16, usage: B.STORAGE | B.COPY_SRC });
      const eBuf = device.createBuffer({ size: fam.length * 4, usage: B.STORAGE | B.COPY_SRC });
      const pBuf = device.createBuffer({ size: 5 * 16, usage: B.STORAGE | B.COPY_SRC });
      const oRead = device.createBuffer({ size: oBuf.size, usage: B.COPY_DST | B.MAP_READ });
      const eRead = device.createBuffer({ size: eBuf.size, usage: B.COPY_DST | B.MAP_READ });
      const pRead = device.createBuffer({ size: pBuf.size, usage: B.COPY_DST | B.MAP_READ });
      device.queue.writeBuffer(gBuf, 0, packed);
      device.queue.writeBuffer(aBuf, 0, ages);
      const bg = device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [gBuf, aBuf, oBuf, eBuf, pBuf].map((buffer, binding) => ({ binding, resource: { buffer } })),
      });
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(pipe);
      pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(1);
      pass.end();
      enc.copyBufferToBuffer(oBuf, 0, oRead, 0, oBuf.size);
      enc.copyBufferToBuffer(eBuf, 0, eRead, 0, eBuf.size);
      enc.copyBufferToBuffer(pBuf, 0, pRead, 0, pBuf.size);
      device.queue.submit([enc.finish()]);
      await oRead.mapAsync(GPUMapMode.READ);
      await eRead.mapAsync(GPUMapMode.READ);
      await pRead.mapAsync(GPUMapMode.READ);
      const gpuOut = new Float32Array(oRead.getMappedRange().slice(0));
      const eyeDiams = Array.from(new Float32Array(eRead.getMappedRange().slice(0)));
      const ped = Array.from(new Float32Array(pRead.getMappedRange().slice(0)));
      oRead.unmap();
      eRead.unmap();
      pRead.unmap();

      // Compare every GPU vec4f against JS CPU expressHumanPhenotype!
      let maxDrift = 0, worstField = '';
      fam.forEach(({ g, age }, i) => {
        const cpu = expressHumanPhenotype(g, { ageYears: age, nutrition: 1.0, activity: 0.5 });
        const expected = [
          cpu.statureScale, cpu.limbRatio, cpu.brachialIndex, cpu.cruralIndex,
          cpu.claviculaWidth, cpu.thoracicDepth, cpu.pelvisWidth, cpu.robusticity,
          cpu.cervicalLength, cpu.acralScale, cpu.muscleMass, cpu.adiposity,
          cpu.gynoidAndroid, cpu.buccalFat, cpu.cephalicIndex, cpu.faceHeight,
          cpu.frontalBossing, cpu.browRidge, cpu.eyeSpacing, cpu.palpebralHeight,
          cpu.canthalEpicanthus, cpu.noseBridgeHeight, cpu.noseDorsumProfile, cpu.noseTipProjection,
          cpu.noseAlaeWidth, cpu.zygomaProminence, cpu.maxillaPrognathism, cpu.mandibleBreadth,
          cpu.chinProjection, cpu.lipFullness, cpu.auriculaScale, cpu.facialMuscleTone,
          ...cpu.skinRGB, cpu.skinFreckle,
          ...cpu.irisInnerRGB, cpu.irisLimbal,
          ...cpu.irisMidRGB, cpu.irisRayleigh,
          ...cpu.hairRGB, cpu.hairGrayFraction,
          cpu.hairCurlKink, cpu.hairCaliber, cpu.eyebrowFullness, cpu.hairlineRecession,
          cpu.beardMustache, cpu.beardChin, cpu.beardCheekJaw, cpu.dermalWrinkle,
        ];
        for (let k = 0; k < expected.length; k++) {
          const d = Math.abs(gpuOut[i * 64 + k] - expected[k]);
          if (d > maxDrift) { maxDrift = d; worstField = `person=${i} slot=${k} gpu=${gpuOut[i * 64 + k]} cpu=${expected[k]}`; }
        }
      });

      const crewViewWGSL = continuumModuleWGSL({ pass: 'view', material: CREW_CONTINUUM_MATERIAL }).replace(/\/\/.*$/gm, '');
      const hairViewWGSL = continuumModuleWGSL({ pass: 'view', material: HAIR_CONTINUUM_MATERIAL }).replace(/\/\/.*$/gm, '');
      await device.queue.onSubmittedWorkDone();
      return {
        errors, compiled, testMsgs, maxDrift, worstField, eyeDiams, ped,
        allCompiled: Boolean(P.view.pipeline && P.stand.afloat && P.stand.ashore && P.hairView.pipeline && P.hairStand && P.garmentStand && pose),
        crewDiscards: /\bdiscard\b/.test(crewViewWGSL),
        hairDiscards: /\bdiscard\b/.test(hairViewWGSL),
        auZygomaticus: gpuOut[15 * 4 + 0], // person 0 auB.x (smile = 0.8 * muscleTone)
      };
    });
    assert.deepEqual(result.compiled, [], `Pipeline WGSL errors: ${result.compiled.join('\n')}`);
    assert.deepEqual(result.testMsgs, [], `Test shader errors: ${result.testMsgs.join('\n')}`);
    assert.deepEqual(result.errors, [], `WebGPU uncaptured errors: ${result.errors.join('\n')}`);
    assert.equal(result.allCompiled, true);
    assert.equal(result.crewDiscards, false, 'Zero discard in crew continuum render pass');
    assert.equal(result.hairDiscards, false, 'Zero discard in hair continuum render pass');
    assert.ok(result.maxDrift < 1e-4, `GPU WGSL vs JS CPU phenotype drift too large: ${result.maxDrift} (${result.worstField})`);
    for (const diam of result.eyeDiams) {
      assert.ok(Math.abs(diam - FIXED_OCULUS_DIAMETER_M) < 0.0018, `Oculus diameter stretched off 24 mm: ${(diam * 1000).toFixed(2)} mm`);
    }
    assert.ok(result.auZygomaticus > 0.4, `Expected live FACS zygomaticus activation > 0.4, got ${result.auZygomaticus}`);
    // Verify genuine pediatric craniofacial morphogenesis (smaller nose, smaller ears, rounder cheeks, compressed chin/jaw, convex forehead)
    const [noseZA, noseZC, noseYA, noseYC, earHA, earHC, earXA, earXC, cheekXA, cheekXC, cheekZA, cheekZC, jawXA, jawXC, chinZA, chinZC, chinYA, chinYC, browOverA, browOverC] = result.ped;
    assert.ok(noseZC < noseZA - 0.008, `Child nose tip must recess significantly: adult=${noseZA.toFixed(4)} child=${noseZC.toFixed(4)}`);
    assert.ok(noseYC > noseYA + 0.005, `Child nose tip must lift/upturn: adult=${noseYA.toFixed(4)} child=${noseYC.toFixed(4)}`);
    assert.ok(earHC < earHA * 0.85, `Child ear height must be proportionately smaller: adult=${earHA.toFixed(4)} child=${earHC.toFixed(4)}`);
    assert.ok(earXC < earXA - 0.003, `Child ears must tuck closer to head: adult=${earXA.toFixed(4)} child=${earXC.toFixed(4)}`);
    assert.ok(cheekXC > cheekXA + 0.006 && cheekZC > cheekZA + 0.006, `Child buccal cheeks must be fuller: X(${cheekXA.toFixed(4)}->${cheekXC.toFixed(4)}) Z(${cheekZA.toFixed(4)}->${cheekZC.toFixed(4)})`);
    assert.ok(jawXC < jawXA - 0.006, `Child jaw corners must narrow: adult=${jawXA.toFixed(4)} child=${jawXC.toFixed(4)}`);
    assert.ok(chinZC < chinZA - 0.008 && chinYC > chinYA + 0.015, `Child chin must recess & compress vertically: Z(${chinZA.toFixed(4)}->${chinZC.toFixed(4)}) Y(${chinYA.toFixed(4)}->${chinYC.toFixed(4)})`);
    assert.ok(browOverC < browOverA - 0.010, `Child forehead must be smoother/less brow-overhanging: adult=${browOverA.toFixed(4)} child=${browOverC.toFixed(4)}`);
  } finally {
    await page.close();
  }
});
