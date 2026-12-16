// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import {
  CHARTER_KINDS,
  generatePortCharters,
  normalizeCharters,
  charterActiveObjective,
  charterDistanceNm,
  computeCorsairPatrolZone,
} from '../js/career-charters.js';
import { createEncounterDirector, encounterDistanceNm } from '../js/voyage/encounters.js';
import { createVoyage } from '../js/voyage/passage.js';
import { NEW_WORLD_ERA } from '../js/career-era.js';
import { HISTORICAL_COLONIAL_PORTS } from '../js/terrain-model.js';
import {
  HAIR_CONTINUUM_ASSETS,
  HAIR_CONTINUUM_MOBILE_ASSETS,
  HAIR_CONTINUUM_TYPES,
  HAIR_FAR_HANDOFF_SCALP_M,
  HAIR_FAR_HANDOFF_BEARD_M,
  HAIR_FAR_HANDOFF_LASH_M,
  HAIR_CLUSTER_ROOT_MIN_SCALP_M,
  HAIR_CLUSTER_ROOT_MIN_BEARD_M,
  HAIR_CLUSTER_ROOT_MIN_LASH_M,
  reanchorHairContinuumFarSteps,
} from '../js/hair-continuum.js';
import { CONTINUUM_CLUSTER_WORDS, CONTINUUM_HEADER, CONTINUUM_TYPE, CONTINUUM_TYPE_WORDS, CONTINUUM_VERTEX_WORDS, checkContinuumAtlas } from '../js/continuum-format.js';
import { CONTINUUM_STEP_WORDS } from '../js/continuum-core.js';
import { HAIR_CONTINUUM_MATERIAL } from '../js/wgsl/crew-continuum.js';

test('bounty charters generate offshore corsair patrol zones in open sea and auto-upgrade legacy saved warrants', () => {
  const lisbon = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'lisbon');
  assert.ok(lisbon, 'Lisbon exists in historical ports');
  // Mock coastline: anything east of -9.2° lon is land
  const isLand = (_lat, lon) => lon > -9.2;
  const offers = generatePortCharters({
    port: lisbon,
    year: 1550,
    dateMs: Date.UTC(1550, 2, 14),
    ports: HISTORICAL_COLONIAL_PORTS,
    era: NEW_WORLD_ERA,
    ledger: { purse: 300, cargo: {}, market: {} },
    isLand,
  });
  const bounty = offers.find((c) => c.kind === CHARTER_KINDS.BOUNTY);
  assert.ok(bounty, 'bounty warrant offer generated');
  assert.ok(Number.isFinite(bounty.patrolLat) && Number.isFinite(bounty.patrolLon), 'patrol zone has valid coords');
  assert.ok(!isLand(bounty.patrolLat, bounty.patrolLon), 'patrol zone avoids land');
  assert.ok(bounty.patrolRadiusNm >= 12, 'patrol radius is practical');
  assert.ok(bounty.warrantShipName && bounty.warrantShipName.length > 3, 'named warrant corsair assigned');

  const dFromPort = charterDistanceNm(lisbon.latitude, lisbon.longitude, bounty.patrolLat, bounty.patrolLon);
  assert.ok(dFromPort >= 20 && dFromPort <= 90, `patrol zone sits offshore (${dFromPort.toFixed(1)} nm)`);

  // Active objective points to the patrol zone while unfulfilled, and flips back to Lisbon once readyToClaim
  const huntObj = charterActiveObjective(bounty, null, 'lisbon');
  assert.equal(huntObj.isCorsairZone, true);
  assert.equal(huntObj.lat, bounty.patrolLat);
  assert.equal(huntObj.lon, bounty.patrolLon);

  const claimObj = charterActiveObjective({ ...bounty, readyToClaim: true }, null, 'lisbon');
  assert.equal(claimObj.isCorsairZone, false);
  assert.equal(claimObj.lat, lisbon.latitude);
  assert.equal(claimObj.lon, lisbon.longitude);

  // Legacy saved bounty without patrolLat/patrolLon is automatically upgraded by normalizeCharters
  const upgraded = normalizeCharters([{
    id: 'bnt:lisbon:legacy:1',
    kind: 'bounty',
    title: 'Coastal Corsair Warrant',
    issuerPortId: 'lisbon',
    issuerPortName: 'Lisboa',
    destinationPortId: 'lisbon',
    destinationPortName: 'Lisboa',
    destinationLat: lisbon.latitude,
    destinationLon: lisbon.longitude,
    reward: 280,
  }])[0];
  assert.ok(Number.isFinite(upgraded.patrolLat) && Number.isFinite(upgraded.patrolLon), 'legacy warrant upgraded with patrol zone');
  assert.ok(upgraded.patrolLabel.includes('Cabo da Roca'));
});

test('sailing into a bounty patrol zone guarantees spawning the named warrant corsair encounter', () => {
  const lisbon = HISTORICAL_COLONIAL_PORTS.find((p) => p.id === 'lisbon');
  const zone = computeCorsairPatrolZone(lisbon, 'unit-test');
  const charter = {
    id: 'bnt:lisbon:test:1',
    kind: 'bounty',
    title: 'Coastal Corsair Warrant',
    patrolLat: zone.patrolLat,
    patrolLon: zone.patrolLon,
    patrolRadiusNm: zone.patrolRadiusNm,
    patrolLabel: zone.patrolLabel,
    warrantShipName: 'La Salamandre',
    readyToClaim: false,
  };
  const voyage = createVoyage({
    lat: zone.patrolLat,
    lon: zone.patrolLon,
    departureName: 'Lisboa',
    dateMs: Date.UTC(1550, 2, 15),
    seed: 42,
  });
  voyage.passive = false;
  voyage.rate = 1;

  const director = createEncounterDirector({ seed: 123 });
  const boat = { heading: 260, x: 0, z: 0 };
  let sighted = null;
  let enc = null;
  // Step 3 real seconds inside patrol zone -> guaranteed spawn
  for (let i = 0; i < 6 && !enc; i++) {
    enc = director.step(voyage, boat, 0.5, {
      coastKm: 30,
      activeCharters: [charter],
      onSightVessel: (e) => { sighted = e; },
    });
  }
  assert.ok(enc, 'warrant corsair spawned inside patrol zone');
  assert.equal(enc.warrantCharterId, charter.id);
  assert.equal(enc.shipName, 'La Salamandre');
  assert.equal(enc.actuallyHostile, true);
  assert.equal(enc.apparentHostile, true);
  assert.equal(enc.disguised, false);
  assert.ok(sighted === enc, 'onSightVessel invoked with warrant corsair');
  assert.ok(encounterDistanceNm(voyage.true.lat, voyage.true.lon, zone.patrolLat, zone.patrolLon) < 1);
});

test('hair continuum re-anchors far-shell handoff before strands thin out and boosts sub-pixel coverage', () => {
  // Desktop pack re-anchoring in memory (must be idempotent, reset farFirst = 0, and scale cluster roots)
  const deskRaw = zlib.gunzipSync(fs.readFileSync(HAIR_CONTINUUM_ASSETS['atlas.bin.gz']));
  const deskWords = new Uint32Array(deskRaw.buffer, deskRaw.byteOffset, deskRaw.byteLength / 4);
  reanchorHairContinuumFarSteps(deskWords);
  const deskSnapshot = new Uint32Array(deskWords);
  reanchorHairContinuumFarSteps(deskWords);
  assert.equal(
    Buffer.compare(
      Buffer.from(deskWords.buffer, deskWords.byteOffset, deskWords.byteLength),
      Buffer.from(deskSnapshot.buffer, deskSnapshot.byteOffset, deskSnapshot.byteLength),
    ),
    0,
    'reanchorHairContinuumFarSteps is strictly bit-exact idempotent',
  );
  checkContinuumAtlas(deskWords, 'desktop hair reanchored');
  const f32d = new Float32Array(deskWords.buffer, deskWords.byteOffset, deskWords.length);
  const typesAt = deskWords[CONTINUUM_HEADER.typesAt];
  const clustersAt = deskWords[CONTINUUM_HEADER.clustersAt];
  HAIR_CONTINUUM_TYPES.forEach((spec, ti) => {
    const to = typesAt + ti * CONTINUUM_TYPE_WORDS;
    const stepsAt = deskWords[to + CONTINUUM_TYPE.steps];
    const farFirst = deskWords[to + CONTINUUM_TYPE.farFirst];
    assert.equal(farFirst, 0, `${spec.id} farFirst resets to 0 (full sculpted far shell)`);
    const err0 = f32d[stepsAt + farFirst * CONTINUUM_STEP_WORDS + 1];
    const expected = spec.slot === 'lashbrow'
      ? HAIR_FAR_HANDOFF_LASH_M
      : (spec.slot === 'beard' ? HAIR_FAR_HANDOFF_BEARD_M : HAIR_FAR_HANDOFF_SCALP_M);
    assert.ok(Math.abs(err0 - expected) < 1e-5, `${spec.id} farErr0 re-anchored to ${expected}, got ${err0}`);
    const cFirst = deskWords[to + CONTINUUM_TYPE.clusterFirst];
    const cCount = deskWords[to + CONTINUUM_TYPE.clusterCount];
    let rootErr = 0, rootCount = 0;
    for (let k = 0; k < cCount; k++) {
      const co = clustersAt + (cFirst + k) * CONTINUUM_CLUSTER_WORDS;
      if (f32d[co + 13] >= 1e20) {
        rootCount++;
        rootErr = Math.max(rootErr, f32d[co + 12]);
      }
    }
    assert.ok(rootCount > 0, `${spec.id} has >= 1 root cluster`);
    if (spec.slot === 'lashbrow') {
      assert.equal(rootErr, 0, `${spec.id} detail-layer roots preserve error=0 out to handoff`);
    } else {
      const minRoot = spec.slot === 'beard' ? HAIR_CLUSTER_ROOT_MIN_BEARD_M : HAIR_CLUSTER_ROOT_MIN_SCALP_M;
      assert.ok(rootErr >= minRoot - 1e-5, `${spec.id} rootError scaled to >= ${minRoot}, got ${rootErr}`);
    }
  });

  // Desktop scalp far shells cover male temples cleanly (never flat-sliced back to midZ + 0.032)
  const vertsAt = deskWords[CONTINUUM_HEADER.verticesAt];
  for (const ti of [0, 1, 2]) {
    const to = typesAt + ti * CONTINUUM_TYPE_WORDS;
    const lx = f32d[to], ly = f32d[to + 1], lz = f32d[to + 2], span = f32d[to + 3];
    const cv = deskWords[to + CONTINUUM_TYPE.chainVertices];
    const cvc = deskWords[to + CONTINUUM_TYPE.chainVertexCount];
    let maxZTemple = -9;
    for (let i = 0; i < cvc; i++) {
      const vo = vertsAt + (cv + i) * CONTINUUM_VERTEX_WORDS;
      const w0 = deskWords[vo], w1 = deskWords[vo + 1];
      const x = lx + ((w0 & 0xffff) / 65535) * span;
      const y = ly + ((w0 >>> 16) / 65535) * span;
      const z = lz + ((w1 & 0xffff) / 65535) * span;
      if (Math.hypot(x, y - 1.681, z - 0.027) >= 0.06 && Math.abs(x) > 0.04 && y > 1.67 && y < 1.74) {
        maxZTemple = Math.max(maxZTemple, z);
      }
    }
    assert.ok(maxZTemple >= 0.085, `male groom ${ti} far shell covers temples forward to >= 0.085 (got ${maxZTemple.toFixed(3)})`);
  }

  // Mobile pack re-anchors cleanly at load time and carries >= 360 base far-shell triangles on scalp grooms
  const mobRaw = zlib.gunzipSync(fs.readFileSync(HAIR_CONTINUUM_MOBILE_ASSETS['atlas.bin.gz']));
  const mobWords = new Uint32Array(mobRaw.buffer, mobRaw.byteOffset, mobRaw.byteLength / 4);
  reanchorHairContinuumFarSteps(mobWords);
  checkContinuumAtlas(mobWords, 'mobile hair');
  const f32m = new Float32Array(mobWords.buffer, mobWords.byteOffset, mobWords.length);
  const mTypesAt = mobWords[CONTINUUM_HEADER.typesAt];
  for (let ti = 0; ti < 9; ti++) {
    const to = mTypesAt + ti * CONTINUUM_TYPE_WORDS;
    const stepsAt = mobWords[to + CONTINUUM_TYPE.steps];
    const farFirst = mobWords[to + CONTINUUM_TYPE.farFirst];
    const baseTris = mobWords[stepsAt + farFirst * CONTINUUM_STEP_WORDS];
    const err0 = f32m[stepsAt + farFirst * CONTINUUM_STEP_WORDS + 1];
    assert.equal(farFirst, 0, `mobile scalp groom ${ti} farFirst=0`);
    assert.ok(baseTris >= 360, `mobile scalp groom ${ti} far shell has >= 360 tris (got ${baseTris})`);
    assert.ok(Math.abs(err0 - HAIR_FAR_HANDOFF_SCALP_M) < 1e-5, `mobile scalp groom ${ti} farErr0=${err0}`);
  }

  // Hair WGSL measures crossFw in uniform control flow, fills thin ribbons without discard, and decodes baked far along
  const wgsl = HAIR_CONTINUUM_MATERIAL.wgsl();
  assert.match(wgsl, /fn hairContinuumCoverage[\s\S]*?let crossFw=max\(fwidth\(v\.strand\.y\),1e-4\);/);
  assert.match(wgsl, /let thinFill=smoothstep\(0\.40,0\.92,crossFw\);/);
  assert.match(wgsl, /if\(v\.coverage\.x==CONTINUUM_SPLAT_ENTRY\)\{return 0u;\}/);
  assert.match(wgsl, /if\(v\.coverage\.x!=CONTINUUM_CLUSTER_ENTRY\)\{return 0xffffffffu;\}/);
  assert.doesNotMatch(wgsl.replace(/\/\/[^\n]*/g, ''), /\bdiscard\b/);

  // Desktop hair manifest far shells are voxel-calculated directly from 3D strands (zero hand-made spheres/ellipsoids)
  const hairManifest = JSON.parse(fs.readFileSync(HAIR_CONTINUUM_ASSETS['manifest.json'], 'utf8'));
  for (const t of hairManifest.types) {
    assert.ok(t.chain.cell > 0 && t.chain.cell <= 0.005, `${t.id} far shell voxel-calculated at <= 5mm (got ${t.chain.cell})`);
    assert.ok(t.chain.outward <= 0.015, `${t.id} far shell tightly fits strands (outward=${t.chain.outward}m)`);
    assert.equal(t.chain.farFirst, 0, `${t.id} far shell begins at full base step 0`);
  }
});

test('voyage controller, chart sidebar, and hail button guard against Round 1 regressions', () => {
  const vc = fs.readFileSync('js/voyage/voyage-controller.js', 'utf8');
  assert.doesNotMatch(vc, /\bsaveState\s*\(/, 'no nonexistent saveState() call in voyage-controller.js');
  assert.match(vc, /function setDestination[\s\S]*?persistNow\(\);/, 'setDestination calls persistNow()');
  assert.match(vc, /if\s*\(\s*isDepartureTerrain\s*&&\s*terrain\s*&&/, 'runApproach guards terrain null after departure disposal');

  const html = fs.readFileSync('index.html', 'utf8');
  assert.match(html, /\.chart-charters-list\s*\{[^}]*grid-template-columns:minmax\(0,1fr\)/, 'chart charters list constrains track width');
  assert.match(html, /\.chart-charter-item\s*\{[^}]*min-width:0/, 'chart charter items allow flex shrink without clipping Plot button');

  const mainSrc = fs.readFileSync('js/main.js', 'utf8');
  assert.match(mainSrc, /!voyageCtl\?\.voyage\?\.interrupt\s*\?\s*findHailableShip/, 'hail-sail button hides during active voyage callout interrupts');
  // Pilot-out / harbor departure clears hail-sail, exits ashore mode, lays up stale harbor encounter vessels, and syncs HUD
  const updatePortCallBody = mainSrc.slice(mainSrc.indexOf('const updatePortCall=()=>{'), mainSrc.indexOf('updatePortCallRef=updatePortCall;'));
  assert.ok(updatePortCallBody.indexOf('hailSailButton.hidden=!hailable') < updatePortCallBody.indexOf('if(!port)return;'),
    'hailSailButton updates BEFORE !port early return so leaving port clears hail button');
  assert.match(mainSrc, /onPilotOut:\(\)=>\{[\s\S]*?layUpEncounterVessel\(\);[\s\S]*?updatePortCallRef\?\.\(\);/,
    'onPilotOut retires stale encounter vessels and syncs port/hail buttons');
  assert.match(mainSrc, /onPutToSea:port=>\{[\s\S]*?if\(ashore\.on\)\{setCameraMode\('boat'\);/,
    'onPutToSea exits ashore walking mode before taking a pilot out');
  assert.match(mainSrc, /function disposeTerrainLate[\s\S]*?clearHailedShips\(\);[\s\S]*?terrain=null;[\s\S]*?updatePortCallRef\?\.\(\);/,
    'disposeTerrainLate clears hailed ship memory and refreshes port/hail HUD buttons when harbor terrain is cleared');
  assert.match(mainSrc, /function findHailableShip[\s\S]*?isShipHailed\(key,nowMs\)/,
    'findHailableShip skips already-hailed vessels so the hail button disappears immediately after hailing');
  assert.match(mainSrc, /function hailNearbyShip[\s\S]*?hailedShips\.set\(found\.key,nowMs\);[\s\S]*?updatePortCallRef\?\.\(\);/,
    'hailNearbyShip records the hailed ship and immediately hides/refreshes the hail button');
  assert.match(mainSrc, /triggerHailNearby=\(\)=>\{[\s\S]*?updatePortCall\(\);/,
    'triggerHailNearby refreshes port/hail button visibility immediately on click or Y keypress');
});
