// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Round 2 polish regression suite covering:
//  1. Hard >= 1.25 m camera keep-out cylinder + forward sight-cone across ALL playable ship models
//     (stationary quarterdeck stations, First Mate, Mizzen hand, working hands, underway & moored)
//  2. Default moored Lisbon opening heading/view framing (keeps sunlit waterfront & pier beacon in view
//     instead of whipping 74 deg south away from Lisbon at a perpendicular finger mole)
//  3. Chart Drawer pre-registered overlay boxes (heading arrow label never overlaps Funchal/port labels)
//  4. 1550 Lisbon Mate Counsel royal topic ("Where does the King keep court?" even with procedural Queen)

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  boatEyePosition,
  deckCameraDesignPosition,
  helmDesignStation,
  stepBoatView,
} from '../js/boat.js';
import { HELM_EYE_HEIGHT } from '../js/hull.js';
import { createDockingBoardingState } from '../js/boarding-docking.js';
import { createCompany, stepCompany } from '../js/crew.js';
import {
  CREW_CAMERA_CONE_FWD_M,
  CREW_CAMERA_CONE_LAT_M,
  CREW_CAMERA_HARD_M,
  crewTrafficCameraAnchor,
} from '../js/crew-traffic.js';
import { mateCounsel, mateTopics } from '../js/mate-counsel.js';
import { SHIP_MODELS, requirePlayableShipModel } from '../js/ship-models.js';
import {
  chartLabelBox,
  layoutChartPortLabels,
  pickChartLabelSlot,
} from '../js/voyage/chart-drawer.js';

function boxesOverlap(a, b) {
  const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return ox > 0 && oy > 0;
}

test('Deck camera keep-out clears lens clipping without teleporting crew when turning camera or walking up', () => {
  assert.ok(CREW_CAMERA_HARD_M >= 0.55 && CREW_CAMERA_HARD_M <= 0.75, `hard lens keep-out (${CREW_CAMERA_HARD_M} m) must be realistic personal space`);
  const ids = Object.keys(SHIP_MODELS);
  assert.ok(ids.length >= 6);

  for (const id of ids) {
    let model;
    try { model = requirePlayableShipModel(id); } catch { continue; }
    for (const [label, setup] of [
      ['underway-port', { eyeSide: -1, mooringRestraint: 0, sailState: { tack: -1, set: [1, 1, 1], rig: [{ side: 1 }, { side: 1 }, { side: 1 }] } }],
      ['underway-stbd', { eyeSide: 1, mooringRestraint: 0, sailState: { tack: 1, set: [1, 1, 1], rig: [{ side: -1 }, { side: -1 }, { side: -1 }] } }],
      ['moored-stbd', { eyeSide: 1, mooringRestraint: 1, mooringSide: 'starboard', mooringCameraBlend: 1, sailFore: 0, sailMain: 0, sailMizzen: 0, sailState: { tack: 1, set: [0, 0, 0], rig: [{ side: -1 }, { side: -1 }, { side: -1 }] } }],
    ]) {
      const boat = {
        modelId: model.id,
        model,
        length: model.runtime.length,
        beam: model.runtime.beam,
        enabled: true,
        viewStation: 'deck',
        heading: 227,
        pitch: 0,
        roll: 0,
        heave: 0,
        x: 0,
        z: 0,
        sailFore: 1,
        sailMain: 1,
        sailMizzen: 1,
        ...setup,
      };
      const h = helmDesignStation(boat);
      const viewYaw = boat.eyeSide * 15 * (Math.PI / 180);
      boat.playerCaptain = { x: h.baseX, z: h.baseZ, y: null, viewYaw, ashore: false, firstPerson: true };

      const company = createCompany(undefined, model.id, { fullWatch: true, boat });
      for (const steps of [1, 45]) {
        for (let i = 0; i < (steps === 1 ? 1 : 44); i++) stepCompany(company, boat, 1 / 30, 5);
        const anchor = crewTrafficCameraAnchor(boat);
        assert.ok(anchor, `${model.id} ${label} has camera anchor`);
        for (const s of company.crew) {
          if (s.visible === false || s.role === 'Captain' || s.role === 'Helmsman' || s.seatedPose) continue;
          const dx = s.position[0] - anchor.x;
          const dy = s.position[1] - anchor.y;
          const dz = s.position[2] - anchor.z;
          if (Math.abs(dy) > 1.25) continue;
          const d = Math.hypot(dx, dz);
          assert.ok(
            d >= CREW_CAMERA_HARD_M - 0.05,
            `${model.id} ${label} step=${steps}: ${s.id} (${s.role}) clips into lens (${d.toFixed(2)} m < ${CREW_CAMERA_HARD_M} m)`,
          );
          if (anchor.atHelmWatch) {
            const fwd = dx * anchor.fx + dz * anchor.fz;
            const lat = dx * anchor.rx + dz * anchor.rz;
            const inCone = fwd > -0.10 && fwd < CREW_CAMERA_CONE_FWD_M && Math.abs(lat) < CREW_CAMERA_CONE_LAT_M - 0.05;
            assert.ok(
              !inCone,
              `${model.id} ${label} step=${steps}: ${s.id} (${s.role}) blocks helm sight-cone (fwd=${fwd.toFixed(2)} m, lat=${lat.toFixed(2)} m)`,
            );
          }
        }
      }
    }
  }

  // Anti-teleport regression: walking up or rotating the camera toward a sailor 0.90 m away NEVER teleports them!
  const model = requirePlayableShipModel('nina');
  const h = helmDesignStation({ modelId: 'nina', model, length: model.runtime.length, beam: model.runtime.beam });
  const boat = {
    modelId: 'nina', model, length: model.runtime.length, beam: model.runtime.beam,
    enabled: true, viewStation: 'deck', heading: 0, pitch: 0, roll: 0, heave: 0, x: 0, z: 0,
    eyeSide: 1, deckWalkX: 0.4, deckWalkZ: -0.6,
    playerCaptain: { x: h.baseX + 0.4, z: h.baseZ - 0.6, y: null, viewYaw: Math.PI, ashore: false, firstPerson: true },
  };
  const company = createCompany(undefined, 'nina', { fullWatch: true, boat });
  stepCompany(company, boat, 1 / 30, 3);
  const joao = company.crew.find((s) => s.id === 'joao');
  assert.ok(joao);
  const sx = boat.beam / 3.6, sz = boat.length / 12;
  // Place João 0.95 m directly in front of the player's camera gaze while inspecting him
  joao.x = boat.playerCaptain.x;
  joao.z = boat.playerCaptain.z + 0.95 / sz;
  joao.home = [joao.x, joao.z];
  joao.navigationPath = null;
  joao.job = null;
  joao.wait = 10;
  joao._cameraSpawnSettled = true;
  const startX = joao.x * sx, startZ = joao.z * sz;
  for (let i = 0; i < 30; i++) {
    stepCompany(company, boat, 1 / 30, 3);
  }
  const gazeDisp = Math.hypot(joao.x * sx - startX, joao.z * sz - startZ);
  assert.ok(gazeDisp < 0.08, `looking closely at João at 0.95 m must NOT push or teleport him away (moved ${gazeDisp.toFixed(3)} m)`);

  // Walking right into chest contact (0.32 m) triggers smooth human-paced stepping (<= 0.06 m/frame, ZERO teleport!)
  joao.x = boat.playerCaptain.x + 0.25 / sx;
  joao.z = boat.playerCaptain.z + 0.20 / sz;
  joao.home = [joao.x, joao.z];
  joao.wait = 10;
  let maxSingleStep = 0;
  for (let i = 0; i < 35; i++) {
    const px = joao.x * sx, pz = joao.z * sz;
    stepCompany(company, boat, 1 / 30, 3);
    const stepM = Math.hypot(joao.x * sx - px, joao.z * sz - pz);
    if (stepM > maxSingleStep) maxSingleStep = stepM;
  }
  assert.ok(maxSingleStep <= 0.065, `live close-approach yield must walk smoothly without teleporting (max single-frame step ${maxSingleStep.toFixed(3)} m <= 0.065 m)`);
});

test('Immediate mooring at a perpendicular Lisbon finger mole frames sunlit Lisbon waterfront instead of whipping to 181 deg', () => {
  const boat = {
    modelId: 'nina',
    x: 0,
    z: 0,
    heave: 0,
    heading: 255,
    pitch: 0,
    roll: 0,
    length: 20,
    beam: 6,
    eye: HELM_EYE_HEIGHT,
    hydrodynamics: { draft: 2.1 },
    sailFore: 0,
    sailMain: 0,
    sailMizzen: 0,
    surgeVelocity: 0,
    leewayVelocity: 0,
  };
  // Perpendicular N-S finger mole (pierHeading = 180 deg) lying to the west/northwest of the caravel,
  // with Lisbon's sunlit shore north at shoreBearing = 355 deg.
  const fingerPier = { kind: 'pier', x: -12, z: -14, width: 8, length: 34, yaw: 0, deck: 1.35 };
  const terrain = {
    region: { id: 'lisbon', name: 'Lisbon · Tagus Estuary', shoreBearing: 355, seawardBearing: 245 },
    port: { waterfront: [fingerPier] },
    getWorldOffset: () => ({ x: 0, z: 0 }),
    height: () => -6.5,
    constrain: () => false,
  };
  const db = createDockingBoardingState(boat);
  const res = db.dockAtPier({ terrain, portLabel: 'Lisbon · Tagus Estuary' }, { immediate: true });
  assert.equal(res.ok, true);
  assert.equal(db.state.mooringPhase, 'moored');
  assert.ok(db.state.pier.distance <= 6.0, `hauled snug alongside pier (${db.state.pier.distance.toFixed(2)} m)`);
  assert.equal(boat.mooringSide, 'starboard');
  // Must stay aimed down the Tagus estuary with Lisbon & pier beacon framed on starboard (~235..255 deg), NEVER 181 deg!
  assert.ok(boat.heading >= 230 && boat.heading <= 260, `moored Lisbon heading (${boat.heading.toFixed(1)}°) stays aimed along channel framing sunlit Lisbon, not 181°`);

  stepBoatView(boat, 0);
  const camDesign = deckCameraDesignPosition(boat);
  const eye = new Float64Array(3);
  boatEyePosition(eye, boat);
  assert.ok(camDesign.x > 0.9 && camDesign.z < 3.0, 'moored camera uses starboard quarterdeck break rail clear of shrouds');
  assert.ok(Number.isFinite(eye[0]) && Number.isFinite(eye[1]) && Number.isFinite(eye[2]));

  // Meanwhile a parallel quay (pierHeading = 262 deg, within 35 deg of 255 deg) still aligns flush parallel!
  const boatQuay = { ...boat, x: 0, z: 0, heading: 255 };
  // For kind === 'quay', pierHeading = (-yawDeg + 90) mod 360 -> yawDeg = -172 deg gives pierHeading = 262 deg
  const parallelQuay = { kind: 'quay', x: -2, z: -18, width: 40, length: 8, yaw: (-172 * Math.PI) / 180, deck: 1.35 };
  const dbQuay = createDockingBoardingState(boatQuay);
  dbQuay.dockAtPier({ terrain: { ...terrain, port: { waterfront: [parallelQuay] } } }, { immediate: true });
  const quayErr = Math.abs(((boatQuay.heading - 262 + 540) % 360) - 180);
  assert.ok(quayErr <= 1.0, `parallel stone quay still aligns flush (${boatQuay.heading.toFixed(1)}° vs 262°)`);
});

test('Chart heading-arrow label dodges Funchal destination box and layoutChartPortLabels respects occupied rects', () => {
  const viewport = { width: 900, height: 600 };
  const funchalNameBox = chartLabelBox(320, 340, 92, 13, 'left');
  const funchalSubBox = chartLabelBox(320, 354, 80, 12, 'left');
  const occupied = [funchalNameBox, funchalSubBox];

  // Simulate the red S · comp. 173° arrow label wanting to land right on top of Funchal · Madeira.
  const chosen = pickChartLabelSlot([
    { lx: 356, ly: 344, align: 'right', width: 76, height: 13 }, // directly collides with Funchal!
    { lx: 364, ly: 344, align: 'left', width: 76, height: 13 },  // right side of arrow tip
    { lx: 350, ly: 295, align: 'right', width: 76, height: 13 }, // shaft left
    { lx: 370, ly: 295, align: 'left', width: 76, height: 13 },  // shaft right
  ], occupied, viewport);
  assert.ok(chosen?.box, 'picked a heading arrow label slot');
  assert.equal(boxesOverlap(chosen.box, funchalNameBox), false, 'heading arrow label must not overlap Funchal name');
  assert.equal(boxesOverlap(chosen.box, funchalSubBox), false, 'heading arrow label must not overlap Funchal subtitle');

  // Register heading-arrow box as occupied before laying out nearby ports: port labels must dodge it too!
  const placed = layoutChartPortLabels([
    { id: 'setubal', name: 'Setúbal', x: chosen.lx - 6, y: chosen.ly, width: 42, height: 12, priority: 300, mustShow: true },
  ], { viewport, occupied: [...occupied, chosen.box] });
  assert.equal(placed.length, 1);
  assert.equal(boxesOverlap(placed[0].box, chosen.box), false, 'port label dodges pre-registered heading-arrow label rect');
});

test('1550 Lisbon Mate Counsel labels royal court for the King even when procedural C&C board rolls a Queen', () => {
  const lisbonInPort = {
    mate: { id: 42, name: 'Vasco Cerieiro', model: true, role: 'mariner', port: 'Lisboa' },
    now: {
      date: { text: '14 de marzo de 1550', year: 1550 },
      where: { kind: 'port', name: 'Lisboa', ashore: false, living: true },
      realm: {
        name: 'Portugal',
        monarch: 'Queen Petronila',
        palace: 'Paço da Ribeira (Terreiro do Paço) & Alcáçova Keep',
      },
    },
    town: { name: 'Lisboa', kind: 'capital', role: 'seat', palace: 'Paço da Ribeira (Terreiro do Paço) & Alcáçova Keep' },
  };
  const portTopics = mateTopics(lisbonInPort, 10);
  const portRoyal = portTopics.find((t) => t.id === 'royal');
  assert.ok(portRoyal, 'royal topic present in Lisbon');
  assert.equal(portRoyal.label, 'Where does the King keep court?', '1550 Lisbon never says "Where does the Queen keep court?"');

  const lisbonAtSea = {
    mate: lisbonInPort.mate,
    now: {
      date: { text: '14 de marzo de 1550', year: 1550 },
      where: { kind: 'sea', name: 'at sea', ashore: false, living: false },
      voyage: { from: 'Lisboa', to: 'Funchal · Madeira', daysOut: 0 },
      realm: lisbonInPort.now.realm,
    },
    town: lisbonInPort.town,
    intel: { stale: true, portName: 'Lisboa', ageDays: 0, source: { kind: 'port' } },
  };
  const seaRoyal = mateTopics(lisbonAtSea, 10).find((t) => t.id === 'royal');
  assert.equal(seaRoyal?.label, 'Where does the King keep court?', 'at sea out of 1550 Lisbon also asks for the King');

  const portReply = mateCounsel('royal', lisbonInPort);
  assert.match(portReply, /King João III/);
  assert.match(portReply, /Paço da Ribeira/);
  assert.match(portReply, /Terreiro do Paço/);

  const seaReply = mateCounsel('royal', lisbonAtSea);
  assert.match(seaReply, /earlier today/);
  assert.match(seaReply, /King João III/);
  assert.match(seaReply, /Paço da Ribeira/);
});
