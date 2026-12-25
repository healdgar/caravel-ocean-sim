// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Ocean-going merchant ships (cogs, carracks, caravels, harbor barques) and inland river trade barges
// built from the canonical boat-part system (ship-mesh, ship-part-taxonomy, part-assembly, ship-fracture,
// ship-collider) with real oak/canvas PBR optics and full cannon destructibility.
import { FRAME_WGSL, ATMO_CORE_WGSL, CASCADES, HULL_HOLE_LIMIT, HULL_CRATER_LIMIT, NOISE_WGSL } from './wgsl/common.js';
import { coastalWaterComputeWGSL } from './wgsl/terrain.js';
import { RAIN_WEATHER_STUB } from './wgsl/celestial.js';
import { SKY_RENDER_FUNCS } from './wgsl/sky.js';
import { RAIN_SURFACE_WGSL } from './wgsl/rain-surface.js';
import { SHADOW_FRAME, LAND_CLOTH_SHADOW } from './wgsl/shadows.js';
import { VESSEL_LIGHTING, CANVAS_OPTICS } from './wgsl/vessel.js';
import { SURFACE_WAVE_SAMPLE } from './wgsl/surface-waves.js';
import { SHIP_FRACTURE_POSE_UPDATE } from './wgsl/ship-fracture.js';
import { CREW_JOINT_COUNT } from './crew-skeleton.js';
import { terrainSurfaceSample } from './terrain-model.js';
import { createShipAssetCache } from './ship-mesh.js';
import { getShipModel } from './ship-models.js';
import { createAdditionalAssetPose } from './additional-ships.js';
import { rowingDesign, rowingDeck, rowingHullDeck, rowingHullWidth } from './models/rowing.js';
import { boatHydrodynamics } from './boat.js';
import { createWaterOptics } from './water-optics.js';
import { computeArchetypeScaleSpec } from './ship-part-taxonomy.js';
import { createPartAssemblyCatalog, bakeVesselImpactMarks } from './part-assembly.js';
import { prepareShipFracture, requestShipFracturePipeline, shipFractureAssets, shipFractureGPU, releaseShipFractureAssets } from './ship-fracture.js';
import { createShipCollider } from './ship-collider.js';
import { sceneMaritimeProfile } from './scene-grammar.js';
import { createVesselDamageState, stepVesselDamage } from './gunnery-control.js';
import { HULL_DAMAGE_UNIFORM_BYTES, writeHullFloodUniform, writeHullCraters } from './hull-flood.js';
import { addHullHole, stepHullHoles } from './hull-holes.js';
import { packCrewCompMask, packCrewFaceW } from './crew-components.js';
import { colonialGroomMask, reconcileColonialGroomAndComp, CREW_ACTOR_FLOATS } from './crew.js';
import { DRESS_MASK_SCALE } from './indigenous-dress.js';
import {
  createCrewContinuumBatch, createCrewContinuumPoser, createCrewContinuumWorldHull, crewContinuumBodyFor, crewContinuumRestPlaces,
  loadCrewContinuumBody, requestCrewContinuumPipelines, requestCrewContinuumPose,
} from './crew-continuum-draw.js';
import { CREW_CONTINUUM_LOOK_WORDS, CREW_CONTINUUM_ORDER_IMPORTANT, CREW_CONTINUUM_PLACED_WGSL, CREW_CONTINUUM_PLACED_WORDS } from './wgsl/crew-continuum.js';
import { bakeTownClips, bakeWorkStationClip } from './town-clips.js';
import { poseSeatedCrew, solveCrewLimb, turnBone, seatedWristGoal, orientSeatedGripHand } from './crew-pose.js';
import { poseCrewFingers } from './crew-physics.js';
import { sharedNeuralPbrBank } from './neural-pbr.js';
import { withNeuralPbrTradeVessels } from './wgsl/neural-pbr.js';
import { SHIP_CONTINUUM_BODIES, SHIP_CONTINUUM_MATERIAL, SHIP_CONTINUUM_TURN_WGSL, loadShipContinuum, shipContinuumTurn, uploadShipClusterClasses, createShipClusterPartition } from './ship-continuum.js';
import { CONTINUUM_KIND, CONTINUUM_DAMAGED, CONTINUUM_IMPORTANT_FLAG, CONTINUUM_HEADER, CONTINUUM_TYPE, CONTINUUM_TYPE_WORDS, continuumAtlasMetaWords, continuumRoom } from './continuum-format.js';
import { CONTINUUM_RECORD_WGSL } from './wgsl/continuum-cut.js';
import { VESSEL_COLOURS_WGSL, VESSEL_COLOURS_QUARANTINE, VESSEL_COLOURS_EXPEDITION } from './wgsl/ship-colours.js';
import { DEFAULT_SHIP_COLORS, crownShipColors, getShipColorsInfo } from './ship-colors.js';
import { portCrownByName } from './coastal-world.js';
import { SHIP_RIDER_HEADER, SHIP_DRAPED_SAILS, SHIP_DRAPED_OARS, SHIP_DRAPED_BLOCK, SHIP_DRAPED_CANVAS, SHIP_DRAPED_OARED, SHIP_DRAPED_HELM } from './wgsl/ship-kinds.js';
import { requestContinuumPrograms, requestContinuumView, requestContinuumCapture, continuumCaptureDraw, uploadContinuumAtlas, createContinuumScene } from './continuum-scene.js';
import { CONTINUUM_CARD_TINT_VESSEL } from './wgsl/continuum-cards.js';
import { requestContinuumCardRenderer, createContinuumCardSceneBindings, bakeContinuumCardAtlas } from './continuum-cards.js';

export const TRADE_VESSEL_VERTEX_FLOATS = 9; // pos(3), norm(3), material(1), uv(2)
export const TRADE_VESSEL_INSTANCE_FLOATS = 12; // posYaw(4), attitudeScaleArch(4), animSink(4)
export const TRADE_VESSEL_ARCHETYPES = 10; // 0: cog sail, 1: cog moored, 2: carrack sail, 3: carrack moored, 4: river barge, 5: lateen caravel, 6: harbor barque, 7: arab dhow, 8: ottoman xebec, 9: asian junk
export const MAX_TRADE_VESSELS = 84;
export const MAX_DECK_STATIONS_PER_VESSEL = 10;
// The fastest one hull is set apart from those overlapping her: a hull's sideways drift in metres per second, so that
// separation is a motion at any step length and never a jump (updateAllVessels).
const TRADE_VESSEL_SEPARATION_DRIFT_MPS = 2.0;

// Hull separation's broad phase (updateAllVessels). The hulls in play are hashed by the cell each lies in, a cell as
// wide as the widest berth any two of them keep of each other, so a hull is weighed only against those of her own
// cell and the eight about it: the work is linear in the fleet while its traffic is sparse. A cell's hulls are chained
// in rising order and a hull's neighbours merged in rising order, so each pair is met once, in the order a loop over
// every pair meets it, and the summed asks are the same to the bit. The scratch is the module's, grown only when a
// fleet outgrows it: a step allocates nothing.
const tvSepScratch = {
  capacity: 0, slots: 0,
  askX: null, askZ: null, // what the overlaps ask of each hull, summed: metres east and south
  x: null, z: null, length: null, kind: null, // each hull in play: 1 free, 2 docked or anchored; 0 out of play
  cellX: null, cellZ: null, slotOf: null, next: null, // her cell, its slot in the hash, the next hull of her cell
  slotX: null, slotZ: null, slotHead: null, // a slot's cell and its first hull: -1 none left, -2 never claimed
  cursor: new Int32Array(9),
};

function tvSepReserve(count) {
  const s = tvSepScratch;
  if (s.slotHead && count <= s.capacity) return s;
  const capacity = Math.max(MAX_TRADE_VESSELS, count * 2);
  let slots = 256;
  while (slots < capacity * 3) slots *= 2;
  s.capacity = capacity;
  s.slots = slots;
  s.askX = new Float64Array(capacity);
  s.askZ = new Float64Array(capacity);
  s.x = new Float64Array(capacity);
  s.z = new Float64Array(capacity);
  s.length = new Float64Array(capacity);
  s.kind = new Uint8Array(capacity);
  s.cellX = new Int32Array(capacity);
  s.cellZ = new Int32Array(capacity);
  s.slotOf = new Int32Array(capacity);
  s.next = new Int32Array(capacity);
  s.slotX = new Int32Array(slots);
  s.slotZ = new Int32Array(slots);
  s.slotHead = new Int32Array(slots);
  return s;
}

// The slot of a cell in the hash, or -1 where it has none; `claim` gives it one.
function tvSepSlot(s, cx, cz, claim) {
  const mask = s.slots - 1, head = s.slotHead, sx = s.slotX, sz = s.slotZ;
  let at = (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) & mask;
  while (head[at] !== -2) {
    if (sx[at] === cx && sz[at] === cz) return at;
    at = (at + 1) & mask;
  }
  if (!claim) return -1;
  sx[at] = cx;
  sz[at] = cz;
  head[at] = -1;
  return at;
}

// Sums what every overlap asks of each hull into the scratch's askX and askZ, by the hull's place in `vessels`.
// External vessels in `avoidVessels` (such as the player ship) participate as fixed immovable hulls (`kind = 2`)
// so live trade vessels smoothly clear them without ever pushing the player or inducing stationary yaw spin.
export function tradeVesselSeparationAsks(vessels, sepBlend, avoidVessels = null, worldOffsetX = 0, worldOffsetZ = 0) {
  const n = vessels.length;
  const extCount = Array.isArray(avoidVessels) ? avoidVessels.length : 0;
  const total = n + extCount;
  const s = tvSepReserve(total);
  const { askX, askZ, x, z, length, kind, cellX, cellZ, slotOf, next, slotHead, cursor } = s;
  let longest = 0;
  for (let i = 0; i < n; i++) {
    const v = vessels[i];
    askX[i] = 0;
    askZ[i] = 0;
    kind[i] = 0;
    if (!v || v.route?.mode === 'river' || v.boat?.damage?.sunk || v.ai.state === 'sunk') continue;
    // A hull with no place presses on none and is pressed by none.
    const px = v.ai.x, pz = v.ai.z;
    if (!Number.isFinite(px) || !Number.isFinite(pz)) continue;
    const len = v.boat.length || 18;
    x[i] = px;
    z[i] = pz;
    length[i] = len;
    kind[i] = v.ai.state === 'docked' || v.ai.state === 'anchored' ? 2 : 1;
    if (len > longest) longest = len;
  }
  for (let e = 0; e < extCount; e++) {
    const idx = n + e;
    const ext = avoidVessels[e];
    askX[idx] = 0;
    askZ[idx] = 0;
    kind[idx] = 0;
    if (!ext || ext.damage?.sunk) continue;
    const px = (ext.x ?? NaN) - worldOffsetX;
    const pz = (ext.z ?? NaN) - worldOffsetZ;
    if (!Number.isFinite(px) || !Number.isFinite(pz)) continue;
    const len = ext.length || 18;
    x[idx] = px;
    z[idx] = pz;
    length[idx] = len;
    kind[idx] = 2; // immovable obstacle (e.g., player vessel)
    if (len > longest) longest = len;
  }
  // No two hulls in play keep more than this of each other; the millimetre over it keeps a pair at the very limit,
  // whatever the rounding of its cells, within one cell of each other.
  const cell = Math.max(22, (longest + longest) * 0.56) + 0.001;
  slotHead.fill(-2);
  for (let i = total - 1; i >= 0; i--) {
    if (!kind[i]) continue;
    const cx = Math.floor(x[i] / cell) | 0, cz = Math.floor(z[i] / cell) | 0;
    const at = tvSepSlot(s, cx, cz, true);
    cellX[i] = cx;
    cellZ[i] = cz;
    slotOf[i] = at;
    next[i] = slotHead[at];
    slotHead[at] = i;
  }
  for (let i = 0; i < total; i++) {
    if (!kind[i]) continue;
    // She leaves her cell, so whoever is left in any cell comes after her.
    slotHead[slotOf[i]] = next[i];
    let open = 0;
    for (let oz = -1; oz <= 1; oz++) {
      for (let ox = -1; ox <= 1; ox++) {
        const at = tvSepSlot(s, (cellX[i] + ox) | 0, (cellZ[i] + oz) | 0, false);
        if (at >= 0 && slotHead[at] >= 0) cursor[open++] = slotHead[at];
      }
    }
    const fixedA = kind[i] === 2;
    while (open > 0) {
      let least = 0;
      for (let c = 1; c < open; c++) if (cursor[c] < cursor[least]) least = c;
      const j = cursor[least];
      if (next[j] >= 0) cursor[least] = next[j];
      else cursor[least] = cursor[--open];
      const fixedB = kind[j] === 2;
      if (fixedA && fixedB) continue;
      const dx = x[j] - x[i];
      const dz = z[j] - z[i];
      const sep = Math.hypot(dx, dz);
      const minSep = Math.max(22, (length[i] + length[j]) * 0.56);
      if (sep >= minSep) continue;
      const ux = sep > 1e-3 ? dx / sep : Math.cos((i * 1.7 + j * 2.3));
      const uz = sep > 1e-3 ? dz / sep : Math.sin((i * 1.7 + j * 2.3));
      const ask = (minSep - sep) * sepBlend;
      const shareA = fixedA ? 0 : (fixedB ? 1 : 0.5);
      const shareB = fixedB ? 0 : (fixedA ? 1 : 0.5);
      askX[i] -= ux * ask * shareA;
      askZ[i] -= uz * ask * shareA;
      askX[j] += ux * ask * shareB;
      askZ[j] += uz * ask * shareB;
    }
  }
  return s;
}

// Zero-allocation 2D spatial hash grid for O(N) COLREG & river-channel peer avoidance in stepTradeVesselAutopilot.
// Cell size 128 m guarantees the 3x3 neighborhood covers max COLREG safeR (~125 m for two 32 m carracks) and river spacing (48 m).
const TV_PEER_CELL_M = 128;
const tvPeerGridScratch = {
  capacity: 0, slots: 0, count: 0, cell: TV_PEER_CELL_M,
  items: null, next: null,
  slotX: null, slotZ: null, slotHead: null,
};

function tvPeerReserve(count) {
  const g = tvPeerGridScratch;
  if (g.slotHead && count <= g.capacity) return g;
  const capacity = Math.max(MAX_TRADE_VESSELS + 16, count * 2);
  let slots = 256;
  while (slots < capacity * 3) slots *= 2;
  g.capacity = capacity;
  g.slots = slots;
  g.next = new Int32Array(capacity);
  g.slotX = new Int32Array(slots);
  g.slotZ = new Int32Array(slots);
  g.slotHead = new Int32Array(slots);
  return g;
}

function tvPeerSlot(g, cx, cz, claim) {
  const mask = g.slots - 1, head = g.slotHead, sx = g.slotX, sz = g.slotZ;
  let at = (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) & mask;
  while (head[at] !== -2) {
    if (sx[at] === cx && sz[at] === cz) return at;
    at = (at + 1) & mask;
  }
  if (!claim) return -1;
  sx[at] = cx;
  sz[at] = cz;
  head[at] = -1;
  return at;
}

function buildPeerSpatialGrid(peerTargets) {
  const n = peerTargets.length;
  const g = tvPeerReserve(n);
  g.items = peerTargets;
  g.count = n;
  g.slotHead.fill(-2);
  const invCell = 1 / g.cell;
  for (let i = n - 1; i >= 0; i--) {
    const other = peerTargets[i];
    if (!other || other.damage?.sunk) continue;
    const ox = other.x, oz = other.z;
    if (!Number.isFinite(ox) || !Number.isFinite(oz)) continue;
    const cx = Math.floor(ox * invCell) | 0;
    const cz = Math.floor(oz * invCell) | 0;
    const at = tvPeerSlot(g, cx, cz, true);
    g.next[i] = g.slotHead[at];
    g.slotHead[at] = i;
  }
  return g;
}

// Reusable scratch containers for assignHarborBerthsAndQueue & stepTradeVesselAutopilot (zero per-frame GC churn).
const tvBerthScratch = {
  berthByKey: new Map(),
  berthList: [],
  occupiedKeys: new Map(),
  berthHolders: [],
  displacedHolders: [],
  waiting: [],
};
const tvBargeCurScratch = { segIdx: 1, u: 0, segLen: 1, cx: 0, cz: 0, tx: 0, tz: -1, snx: 1, snz: 0, hw: 3.5, wy: 0, vx: 0, vz: 0, seaMouth: false, estuaryT: 0, dyAlong: 0 };
const tvBargeLookScratch = { segIdx: 1, u: 0, segLen: 1, cx: 0, cz: 0, tx: 0, tz: -1, snx: 1, snz: 0, hw: 3.5, wy: 0, vx: 0, vz: 0, seaMouth: false, estuaryT: 0, dyAlong: 0 };
const tvRiverFlowScratch = { wy: 0, hw: 3.5, depth: 1.2, vx: 0, vz: 0, estuaryT: 0, dist: 0 };
const tvPolarScratch = {
  windSpeed: 0, offWindRad: Math.PI * 0.5, beta: 0, upwindAngle: 0,
  inNoGoZone: false, targetSpeed: 0, targetSailSet: 1, heel: 0, leewayRad: 0,
  leewayDir: [0, 0], windTo: [0, 0],
};
const tvPolarOptsScratch = { storm: false, sailSet: 1.0, out: tvPolarScratch };
const tvAvoidScratch = {
  avoidTurn: 0,
  targetSpeedCap: Infinity,
  passingUrgency: 0,
  speedMul: 1.0,
  brakeMul: 1.0,
  boostMul: 1.0,
  bestThreatUrgency: 0,
  bestThreatTurn: 0,
};

function tvApplyRiverPeerAvoid(other, routeId, aiX, aiZ, worldOffsetX, worldOffsetZ, tx, tz, length, localHalfWidth, minFollowM, stopDistM, acc) {
  if (!other || other.id === routeId || other.damage?.sunk) return;
  const oxOther = (other.x ?? 0) - worldOffsetX;
  const ozOther = (other.z ?? 0) - worldOffsetZ;
  const dxO = oxOther - aiX, dzO = ozOther - aiZ;
  const sepSq = dxO * dxO + dzO * dzO;
  if (sepSq > 56 * 56) return;
  const obx = Math.sin(other.yaw ?? 0), obz = -Math.cos(other.yaw ?? 0);
  const sameHeading = tx * obx + tz * obz;
  // Deterministic tie-breaker if two barges ever coincide (`sepSq < 1e-4`): leader pulls ahead, follower holds.
  if (sepSq < 1e-4) {
    if (String(routeId ?? '') > String(other.id ?? '')) acc.brakeMul = 0.0;
    else acc.boostMul = Math.max(acc.boostMul, 1.25);
    return;
  }
  const sep = Math.sqrt(sepSq);
  const fwd = dxO * tx + dzO * tz;
  const lat = Math.abs(-dxO * tz + dzO * tx);
  if (lat > Math.max(7.5, localHalfWidth * 1.15)) return;
  if (sameHeading > 0.35) {
    if (fwd > 0.05 && sep < stopDistM + 22.0) {
      const m = sep <= stopDistM ? 0.0 : Math.max(0.0, (sep - stopDistM) / 22.0);
      if (m < acc.brakeMul) acc.brakeMul = m;
    } else if (Math.abs(fwd) <= 0.05 && sep < stopDistM) {
      if (String(routeId ?? '') > String(other.id ?? '')) acc.brakeMul = 0.0;
      else acc.boostMul = Math.max(acc.boostMul, 1.22);
    } else if (fwd < -0.05 && sep < minFollowM) {
      acc.boostMul = Math.max(acc.boostMul, 1.18);
    }
  } else if (fwd > -length) {
    acc.passingUrgency = Math.max(acc.passingUrgency, 1 - sep / 56);
    // In narrow river channels where two hulls cannot pass abeam, yield cleanly instead of ghosting head-on.
    const otherBeam = other.beam ?? 3.0;
    const minPassHw = Math.max(3.4, (otherBeam + 3.0) * 0.62);
    if (fwd > 0 && sep < stopDistM && (localHalfWidth < minPassHw || lat < Math.max(2.2, otherBeam * 0.72))) {
      const otherSpd = Number.isFinite(other.speed) ? other.speed : 0;
      const yieldToOther = otherSpd < 0.15 || String(routeId ?? '') > String(other.id ?? '');
      if (yieldToOther) {
        const m = sep <= Math.max(14, length * 1.15) ? 0.0 : Math.max(0.0, (sep - Math.max(14, length * 1.15)) / Math.max(6, stopDistM - Math.max(14, length * 1.15)));
        if (m < acc.brakeMul) acc.brakeMul = m;
      }
    }
  }
}

function tvIsDockingHullBlocked(other, routeId, testX, testZ, worldOffsetX, worldOffsetZ, bx, bz, rx, rz, length, beam) {
  if (!other || other.id === routeId || other.damage?.sunk) return false;
  const ox = (other.x ?? 0) - worldOffsetX;
  const oz = (other.z ?? 0) - worldOffsetZ;
  const dx = ox - testX, dz = oz - testZ;
  const otherLen = other.length ?? 16;
  const otherBeam = other.beam ?? 4.8;
  const maxCheck = (length + otherLen) * 0.65 + 8;
  const sepSq = dx * dx + dz * dz;
  if (sepSq >= maxCheck * maxCheck) return false;
  if (sepSq <= 0.0625) return true;
  const sep = Math.sqrt(sepSq);
  const ux = dx / sep, uz = dz / sep;
  const oYaw = other.yaw ?? 0;
  const obx = Math.sin(oYaw), obz = -Math.cos(oYaw);
  const orx = -obz, orz = obx;
  const myExtU = Math.abs(ux * bx + uz * bz) * (length * 0.5) + Math.abs(ux * rx + uz * rz) * (beam * 0.5);
  const oExtU = Math.abs(ux * obx + uz * obz) * (otherLen * 0.5) + Math.abs(ux * orx + uz * orz) * (otherBeam * 0.5);
  const hullGap = sep - myExtU - oExtU;
  return hullGap < Math.max(4.5, (beam + otherBeam) * 0.55);
}

function tvApplySeaColregAvoid(other, routeId, aiX, aiZ, worldOffsetX, worldOffsetZ, bx, bz, rx, rz, myVx, myVz, length, beam, avoidGain, acc) {
  if (!other || other.id === routeId || other.damage?.sunk) return;
  const ox = (other.x ?? 0) - worldOffsetX;
  const oz = (other.z ?? 0) - worldOffsetZ;
  const dx = ox - aiX, dz = oz - aiZ;
  const otherLen = other.length ?? 16;
  const safeR = Math.max(48, (length + otherLen) * 1.95);
  const sepSq = dx * dx + dz * dz;
  if (sepSq >= safeR * safeR) return;
  if (sepSq <= 0.0625) {
    acc.targetSpeedCap = 0;
    return;
  }
  const sep = Math.sqrt(sepSq);
  const ux = dx / sep, uz = dz / sep;
  const otherBeam = other.beam ?? 4.8;
  const myHL = length * 0.5, myHB = beam * 0.5;
  const oHL = otherLen * 0.5, oHB = otherBeam * 0.5;
  const oYaw = other.yaw ?? 0;
  const obx = Math.sin(oYaw), obz = -Math.cos(oYaw);
  const orx = -obz, orz = obx;

  // Oriented hull OBB/capsule projections in own-ship bow/starboard frame and along center-to-center axis:
  // catches broadside vessels crossing the bow (`oProjLat` includes full `otherLen * 0.5`) as well as head-on peers.
  const fwd = dx * bx + dz * bz;
  const stbd = dx * rx + dz * rz;
  const oProjFwd = Math.abs(obx * bx + obz * bz) * oHL + Math.abs(orx * bx + orz * bz) * oHB;
  const oProjLat = Math.abs(obx * rx + obz * rz) * oHL + Math.abs(orx * rx + orz * rz) * oHB;
  const myExtU = Math.abs(ux * bx + uz * bz) * myHL + Math.abs(ux * rx + uz * rz) * myHB;
  const oExtU = Math.abs(ux * obx + uz * obz) * oHL + Math.abs(ux * orx + uz * orz) * oHB;
  const hullGap = sep - myExtU - oExtU;
  const bowGap = fwd - myHL - oProjFwd;
  const latEdgeDist = Math.abs(stbd) - (myHB + oProjLat);
  const latMargin = Math.max(3.5, beam * 0.75);
  const stopGap = Math.max(8.0, (length + otherLen) * 0.28);
  const brakeBand = Math.max(22.0, length * 1.15);

  const oSpd = Number.isFinite(other.speed) ? other.speed : 0;
  const ovx = Number.isFinite(other.vx) ? other.vx : obx * oSpd;
  const ovz = Number.isFinite(other.vz) ? other.vz : obz * oSpd;
  const rvx = myVx - ovx, rvz = myVz - ovz;
  const rv2 = rvx * rvx + rvz * rvz;
  const tCpa = rv2 > 1e-4 ? Math.max(0, Math.min(14, (dx * rvx + dz * rvz) / rv2)) : 0;
  const cpaSep = Math.hypot(dx - rvx * tCpa, dz - rvz * tCpa);
  const cpaHullGap = cpaSep - myExtU - oExtU;
  const closing = (dx * rvx + dz * rvz) > 0.15;

  const inBowCorridor = fwd > -myHL * 0.35 && latEdgeDist < latMargin;
  const imminentHullHit = hullGap < stopGap && fwd > -myHL * 0.25;

  if (fwd > -myHL * 0.9 || hullGap < stopGap + 8) {
    const gapSpan = Math.max(12, safeR - myExtU - oExtU);
    const urgency = Math.max(
      Math.max(0, 1 - Math.max(0, hullGap) / gapSpan),
      closing ? Math.max(0, 1 - Math.max(0, cpaHullGap) / Math.max(10, gapSpan * 0.65)) : 0,
    );
    // Dominant-threat resolution: pick the single highest-urgency threat turn rather than summing opposing
    // port/starboard neighbors whose turns cancel to zero in crowded harbors.
    let turnDir;
    if (Math.abs(stbd) < (myHB + oProjLat) * 0.65) {
      turnDir = 1; // head-on / dead-ahead broadside: alter course to starboard (COLREG port-to-port)
    } else {
      turnDir = stbd > 0 ? -1 : 1; // steer decisively away from occupied side
    }
    const threatScore = inBowCorridor ? (urgency * 1.35 + 0.18) : (imminentHullHit ? (urgency * 1.25 + 0.12) : urgency);
    if (threatScore > acc.bestThreatUrgency) {
      acc.bestThreatUrgency = threatScore;
      acc.bestThreatTurn = turnDir * (0.95 * Math.min(1.25, urgency) * avoidGain);
    }

    if (inBowCorridor) {
      if (bowGap <= stopGap || hullGap <= stopGap) {
        acc.targetSpeedCap = 0; // Full stop — never creep through a T-boned or dead-ahead hull
      } else if (bowGap < stopGap + brakeBand) {
        acc.targetSpeedCap = Math.min(acc.targetSpeedCap, ((bowGap - stopGap) / brakeBand) * 1.6);
      }
    } else if (imminentHullHit) {
      if (hullGap <= Math.max(3.5, stopGap * 0.55) || closing) {
        acc.targetSpeedCap = 0;
      } else {
        const frac = Math.max(0, (hullGap - 3.5) / Math.max(2, stopGap - 3.5));
        acc.targetSpeedCap = Math.min(acc.targetSpeedCap, frac * 0.85);
      }
    } else if (closing && cpaHullGap < stopGap * 0.85 && tCpa < 8 && fwd > 0) {
      acc.targetSpeedCap = Math.min(acc.targetSpeedCap, Math.max(0, (cpaHullGap / Math.max(1, stopGap)) * 1.4));
    }
  }
}

// Zero-allocation O(1) 2D spatial hash grid for `port.waterfront` stone quays, piers, quay-turns, slipways, and sheds.
const TV_WATERFRONT_CELL_M = 32;
const tvWaterfrontGridCache = new WeakMap();
const tvWaterfrontScratch = { hit: false, dist: Infinity, clearance: Infinity, nx: 0, nz: 0, kind: '' };
const makeProbeScratch = () => ({ shoal: 0, wall: 0, total: 0, wnx: 0, wnz: 0 });
const tvProbeNearC = makeProbeScratch();
const tvProbeNearL = makeProbeScratch();
const tvProbeNearR = makeProbeScratch();
const tvProbeFarC = makeProbeScratch();
const tvProbeFarL = makeProbeScratch();
const tvProbeFarR = makeProbeScratch();
const tvProbeWideL = makeProbeScratch();
const tvProbeWideR = makeProbeScratch();

function extractPortWaterfront(port) {
  if (!port) return null;
  if (Array.isArray(port.waterfront) && port.waterfront.length > 0) return port.waterfront;
  if (Array.isArray(port.country?.waterfront) && port.country.waterfront.length > 0) return port.country.waterfront;
  if (Array.isArray(port.works) && port.works.length > 0) {
    return port.works.filter((w) => w && (
      w.kind === 'pier' || w.kind === 'quay' || w.kind === 'quay-turn' || w.kind === 'slipway' || w.kind === 'careening'
    ));
  }
  return null;
}

/**
 * Spatial-grid-indexed 2D OBB obstacle index for `port.waterfront` stone quays, piers, quay-turns,
 * slipways, and careening sheds (`CELL = 32 m`, open-addressing hash table, zero per-query allocation).
 */
export function buildWaterfrontObstacleGrid(waterfront, ox = 0, oz = 0, offX = 0, offZ = 0) {
  if (!Array.isArray(waterfront) || waterfront.length === 0) return null;
  const cached = tvWaterfrontGridCache.get(waterfront);
  if (cached && cached.sourceLen === waterfront.length && cached.ox === ox && cached.oz === oz && cached.offX === offX && cached.offZ === offZ) {
    return cached.grid;
  }
  const items = [];
  for (let i = 0; i < waterfront.length; i++) {
    const w = waterfront[i];
    if (!w || !Number.isFinite(w.x) || !Number.isFinite(w.z)) continue;
    const width = Number.isFinite(w.width) && w.width > 0 ? w.width : 0;
    const length = Number.isFinite(w.length) && w.length > 0 ? w.length : 0;
    if (width <= 0.25 || length <= 0.25) continue;
    const wx = w.x, wz = w.z;
    const yaw = Number.isFinite(w.yaw) ? w.yaw : 0;
    items.push({
      x: wx,
      z: wz,
      c: Number.isFinite(w._cosNegYaw) ? w._cosNegYaw : Math.cos(yaw),
      s: Number.isFinite(w._sinNegYaw) ? w._sinNegYaw : Math.sin(yaw),
      hw: width * 0.5,
      hl: length * 0.5,
      boundR: Math.hypot(width, length) * 0.5,
      kind: w.kind || 'quay',
    });
  }
  const count = items.length;
  if (count === 0) {
    tvWaterfrontGridCache.set(waterfront, { sourceLen: waterfront.length, ox, oz, offX, offZ, grid: null });
    return null;
  }

  const cxArr = new Float64Array(count);
  const czArr = new Float64Array(count);
  const cosArr = new Float64Array(count);
  const sinArr = new Float64Array(count);
  const hwArr = new Float32Array(count);
  const hlArr = new Float32Array(count);
  const boundRArr = new Float32Array(count);
  const kindArr = new Array(count);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;

  const cell = TV_WATERFRONT_CELL_M;
  const invCell = 1 / cell;
  const cellMap = new Map();
  let totalEntries = 0;

  for (let i = 0; i < count; i++) {
    const it = items[i];
    cxArr[i] = it.x;
    czArr[i] = it.z;
    cosArr[i] = it.c;
    sinArr[i] = it.s;
    hwArr[i] = it.hw;
    hlArr[i] = it.hl;
    boundRArr[i] = it.boundR;
    kindArr[i] = it.kind;
    if (it.x - it.boundR < minX) minX = it.x - it.boundR;
    if (it.x + it.boundR > maxX) maxX = it.x + it.boundR;
    if (it.z - it.boundR < minZ) minZ = it.z - it.boundR;
    if (it.z + it.boundR > maxZ) maxZ = it.z + it.boundR;

    const ix0 = Math.floor((it.x - it.boundR) * invCell) | 0;
    const ix1 = Math.floor((it.x + it.boundR) * invCell) | 0;
    const iz0 = Math.floor((it.z - it.boundR) * invCell) | 0;
    const iz1 = Math.floor((it.z + it.boundR) * invCell) | 0;
    for (let gz = iz0; gz <= iz1; gz++) {
      for (let gx = ix0; gx <= ix1; gx++) {
        const key = `${gx},${gz}`;
        let list = cellMap.get(key);
        if (!list) { list = []; cellMap.set(key, list); }
        list.push(i);
        totalEntries++;
      }
    }
  }

  let slots = 64;
  while (slots < cellMap.size * 3) slots *= 2;
  const mask = slots - 1;
  const slotX = new Int32Array(slots);
  const slotZ = new Int32Array(slots);
  const slotStart = new Int32Array(slots).fill(-1);
  const slotCount = new Int32Array(slots);
  const indices = new Int32Array(totalEntries);
  let cursor = 0;
  for (const [key, list] of cellMap.entries()) {
    const comma = key.indexOf(',');
    const gx = Number(key.slice(0, comma)) | 0;
    const gz = Number(key.slice(comma + 1)) | 0;
    let at = (Math.imul(gx, 73856093) ^ Math.imul(gz, 19349663)) & mask;
    while (slotStart[at] !== -1) at = (at + 1) & mask;
    slotX[at] = gx;
    slotZ[at] = gz;
    slotStart[at] = cursor;
    slotCount[at] = list.length;
    for (let k = 0; k < list.length; k++) indices[cursor++] = list[k];
  }

  const grid = {
    count, cell, invCell, mask,
    minX, maxX, minZ, maxZ,
    cx: cxArr, cz: czArr, cos: cosArr, sin: sinArr,
    hw: hwArr, hl: hlArr, boundR: boundRArr, kind: kindArr,
    slotX, slotZ, slotStart, slotCount, indices,
    stamp: new Uint32Array(count),
    stampVal: 0,
  };
  tvWaterfrontGridCache.set(waterfront, { sourceLen: waterfront.length, ox, oz, offX, offZ, grid });
  return grid;
}

/**
 * O(1) signed OBB clearance query against `port.waterfront` stone masonry/piers.
 * Populates `out` (`{ hit, dist, clearance, nx, nz, kind }`) where `dist` is signed distance outside
 * masonry (`<= 0` inside structure), `clearance = dist - margin`, and `(nx, nz)` points outward to water.
 */
export function queryWaterfrontObstacle(grid, px, pz, margin = 0, out = tvWaterfrontScratch) {
  out.hit = false;
  out.dist = Infinity;
  out.clearance = Infinity;
  out.nx = 0;
  out.nz = 0;
  out.kind = '';
  if (!grid || grid.count === 0) return out;
  if (px < grid.minX - margin || px > grid.maxX + margin || pz < grid.minZ - margin || pz > grid.maxZ + margin) {
    return out;
  }
  const { invCell, mask, slotX, slotZ, slotStart, slotCount, indices, cx, cz, cos, sin, hw, hl, boundR, kind, stamp } = grid;
  let sv = (grid.stampVal + 1) >>> 0;
  if (sv === 0) { stamp.fill(0); sv = 1; }
  grid.stampVal = sv;

  const ix0 = Math.floor((px - margin) * invCell) | 0;
  const ix1 = Math.floor((px + margin) * invCell) | 0;
  const iz0 = Math.floor((pz - margin) * invCell) | 0;
  const iz1 = Math.floor((pz + margin) * invCell) | 0;

  let bestDist = Infinity;
  let bestNx = 0, bestNz = 0, bestKind = '';

  for (let gz = iz0; gz <= iz1; gz++) {
    for (let gx = ix0; gx <= ix1; gx++) {
      let at = (Math.imul(gx, 73856093) ^ Math.imul(gz, 19349663)) & mask;
      while (slotStart[at] !== -1) {
        if (slotX[at] === gx && slotZ[at] === gz) {
          const start = slotStart[at];
          const end = start + slotCount[at];
          for (let k = start; k < end; k++) {
            const idx = indices[k];
            if (stamp[idx] === sv) continue;
            stamp[idx] = sv;
            const dx = px - cx[idx];
            const dz = pz - cz[idx];
            const rLim = boundR[idx] + margin;
            if (dx * dx + dz * dz > rLim * rLim) continue;
            const c = cos[idx], s = sin[idx];
            const lx = dx * c - dz * s;
            const lz = dx * s + dz * c;
            const hwi = hw[idx], hli = hl[idx];
            const clx = lx < -hwi ? -hwi : (lx > hwi ? hwi : lx);
            const clz = lz < -hli ? -hli : (lz > hli ? hli : lz);
            const ex = lx - clx;
            const ez = lz - clz;
            let dist, nlx, nlz;
            if (ex !== 0 || ez !== 0) {
              dist = Math.hypot(ex, ez);
              const invD = 1 / dist;
              nlx = ex * invD;
              nlz = ez * invD;
            } else {
              const dxFace = hwi - Math.abs(lx);
              const dzFace = hli - Math.abs(lz);
              if (dxFace < dzFace) {
                dist = -dxFace;
                nlx = lx >= 0 ? 1 : -1;
                nlz = 0;
              } else {
                dist = -dzFace;
                nlx = 0;
                nlz = lz >= 0 ? 1 : -1;
              }
            }
            if (dist < bestDist) {
              bestDist = dist;
              bestNx = nlx * c + nlz * s;
              bestNz = -nlx * s + nlz * c;
              bestKind = kind[idx];
            }
          }
          break;
        }
        at = (at + 1) & mask;
      }
    }
  }

  if (bestDist < margin) {
    out.hit = true;
    out.dist = bestDist;
    out.clearance = bestDist - margin;
    out.nx = bestNx;
    out.nz = bestNz;
    out.kind = bestKind;
  }
  return out;
}

/**
 * Spatial-grid-indexed river reach channel sampler (`CELL = 64 m`, flat open-addressing hash table).
 * Matches exact closest-ratio segment semantics in O(1) cell lookups with zero per-query allocations when `out` is passed.
 */
export function buildReachChannelSampler(reaches) {
  const valid = Array.isArray(reaches)
    ? reaches.filter((r) => Array.isArray(r?.points) && r.points.length >= 2)
    : [];
  if (!valid.length) return null;

  let segCount = 0;
  for (let ri = 0; ri < valid.length; ri++) segCount += valid[ri].points.length - 1;
  if (segCount <= 0) return null;

  const ax = new Float64Array(segCount);
  const az = new Float64Array(segCount);
  const dxArr = new Float64Array(segCount);
  const dzArr = new Float64Array(segCount);
  const lenSqArr = new Float64Array(segCount);
  const hwA = new Float32Array(segCount);
  const dHw = new Float32Array(segCount);
  const wyA = new Float32Array(segCount);
  const dWy = new Float32Array(segCount);
  const depthA = new Float32Array(segCount);
  const dDepth = new Float32Array(segCount);
  const vxA = new Float32Array(segCount);
  const dVx = new Float32Array(segCount);
  const vzA = new Float32Array(segCount);
  const dVz = new Float32Array(segCount);
  const estA = new Float32Array(segCount);
  const dEst = new Float32Array(segCount);

  const CELL = 64;
  const INV_CELL = 1 / CELL;
  const cellMap = new Map();
  const globalSegs = [];
  let si = 0;

  for (let ri = 0; ri < valid.length; ri++) {
    const pts = valid[ri].points;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const x0 = a[0], z0 = a[1], x1 = b[0], z1 = b[1];
      const ddx = x1 - x0, ddz = z1 - z0;
      const h0 = a[2] ?? 3.5, h1 = b[2] ?? 3.5;
      const y0 = a[3] ?? 0, y1 = b[3] ?? 0;
      const dp0 = a[4] ?? 1.2, dp1 = b[4] ?? 1.2;
      const vx0 = a[5] ?? 0, vx1 = b[5] ?? 0;
      const vz0 = a[6] ?? 0, vz1 = b[6] ?? 0;
      const hasEst = Number.isFinite(a[8]) && Number.isFinite(b[8]);
      const e0 = hasEst ? a[8] : 0, e1 = hasEst ? b[8] : 0;

      ax[si] = x0;
      az[si] = z0;
      dxArr[si] = ddx;
      dzArr[si] = ddz;
      lenSqArr[si] = ddx * ddx + ddz * ddz;
      hwA[si] = h0;
      dHw[si] = h1 - h0;
      wyA[si] = y0;
      dWy[si] = y1 - y0;
      depthA[si] = dp0;
      dDepth[si] = dp1 - dp0;
      vxA[si] = vx0;
      dVx[si] = vx1 - vx0;
      vzA[si] = vz0;
      dVz[si] = vz1 - vz0;
      estA[si] = e0;
      dEst[si] = e1 - e0;

      const maxHw = Math.max(0.5, h0, h1);
      const pad = maxHw * 0.92 + 0.05;
      const cx0 = Math.floor((Math.min(x0, x1) - pad) * INV_CELL) | 0;
      const cx1 = Math.floor((Math.max(x0, x1) + pad) * INV_CELL) | 0;
      const cz0 = Math.floor((Math.min(z0, z1) - pad) * INV_CELL) | 0;
      const cz1 = Math.floor((Math.max(z0, z1) + pad) * INV_CELL) | 0;
      const spanCells = (cx1 - cx0 + 1) * (cz1 - cz0 + 1);
      if (spanCells > 1024 || !Number.isFinite(spanCells)) {
        globalSegs.push(si);
      } else {
        for (let cz = cz0; cz <= cz1; cz++) {
          for (let cx = cx0; cx <= cx1; cx++) {
            const key = `${cx},${cz}`;
            let bucket = cellMap.get(key);
            if (!bucket) {
              bucket = { cx, cz, segs: [] };
              cellMap.set(key, bucket);
            }
            bucket.segs.push(si);
          }
        }
      }
      si++;
    }
  }

  let tableSize = 64;
  while (tableSize < cellMap.size * 2 + 8) tableSize *= 2;
  const tableMask = tableSize - 1;
  const tableX = new Int32Array(tableSize);
  const tableZ = new Int32Array(tableSize);
  const tableStart = new Int32Array(tableSize);
  const tableEnd = new Int32Array(tableSize);
  tableStart.fill(-1);

  let totalEntries = 0;
  for (const bucket of cellMap.values()) totalEntries += bucket.segs.length;
  const cellSegs = new Int32Array(totalEntries);
  let cursor = 0;
  for (const bucket of cellMap.values()) {
    const cx = bucket.cx | 0, cz = bucket.cz | 0;
    let at = (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) & tableMask;
    while (tableStart[at] !== -1) at = (at + 1) & tableMask;
    tableX[at] = cx;
    tableZ[at] = cz;
    tableStart[at] = cursor;
    const segs = bucket.segs;
    for (let k = 0; k < segs.length; k++) cellSegs[cursor++] = segs[k];
    tableEnd[at] = cursor;
  }
  const globalSegArr = globalSegs.length ? Int32Array.from(globalSegs) : null;

  const sampler = (wx, wz, out = null) => {
    const cx = Math.floor(wx * INV_CELL) | 0;
    const cz = Math.floor(wz * INV_CELL) | 0;
    let at = (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) & tableMask;
    let start = -1, end = -1;
    while (tableStart[at] !== -1) {
      if (tableX[at] === cx && tableZ[at] === cz) {
        start = tableStart[at];
        end = tableEnd[at];
        break;
      }
      at = (at + 1) & tableMask;
    }
    if (start < 0 && !globalSegArr) return null;

    let bestRatio = Infinity;
    let bestSeg = -1;
    let bestU = 0;
    let bestHw = 3.5;
    let bestDist = 0;

    for (let k = start; k < end; k++) {
      const s = cellSegs[k];
      const x0 = ax[s], z0 = az[s], ddx = dxArr[s], ddz = dzArr[s], lsq = lenSqArr[s];
      let u = lsq > 1e-6 ? ((wx - x0) * ddx + (wz - z0) * ddz) / lsq : 0;
      if (u < 0) u = 0; else if (u > 1) u = 1;
      const px = x0 + ddx * u, pz = z0 + ddz * u;
      const dist = Math.hypot(wx - px, wz - pz);
      const hw = Math.max(0.5, hwA[s] + dHw[s] * u);
      if (dist > hw * 0.92) continue;
      const ratio = dist / hw;
      if (ratio < bestRatio) {
        bestRatio = ratio;
        bestSeg = s;
        bestU = u;
        bestHw = hw;
        bestDist = dist;
      }
    }

    if (globalSegArr) {
      for (let k = 0; k < globalSegArr.length; k++) {
        const s = globalSegArr[k];
        const x0 = ax[s], z0 = az[s], ddx = dxArr[s], ddz = dzArr[s], lsq = lenSqArr[s];
        let u = lsq > 1e-6 ? ((wx - x0) * ddx + (wz - z0) * ddz) / lsq : 0;
        if (u < 0) u = 0; else if (u > 1) u = 1;
        const px = x0 + ddx * u, pz = z0 + ddz * u;
        const dist = Math.hypot(wx - px, wz - pz);
        const hw = Math.max(0.5, hwA[s] + dHw[s] * u);
        if (dist > hw * 0.92) continue;
        const ratio = dist / hw;
        if (ratio < bestRatio) {
          bestRatio = ratio;
          bestSeg = s;
          bestU = u;
          bestHw = hw;
          bestDist = dist;
        }
      }
    }

    if (bestSeg < 0) return null;
    const wy = wyA[bestSeg] + dWy[bestSeg] * bestU;
    const depth = Math.max(0.45, depthA[bestSeg] + dDepth[bestSeg] * bestU);
    const vx = vxA[bestSeg] + dVx[bestSeg] * bestU;
    const vz = vzA[bestSeg] + dVz[bestSeg] * bestU;
    const estuaryT = estA[bestSeg] + dEst[bestSeg] * bestU;
    if (out) {
      out.wy = wy;
      out.hw = bestHw;
      out.depth = depth;
      out.vx = vx;
      out.vz = vz;
      out.estuaryT = estuaryT;
      out.dist = bestDist;
      return out;
    }
    return { wy, hw: bestHw, depth, vx, vz, estuaryT, dist: bestDist };
  };
  sampler._acceptsOut = true;
  return sampler;
}

const TV_HULL_FLOOD_WORDS = 4 * (2 + 2 * HULL_HOLE_LIMIT);
const BARGE_Y_LIFT = 0.0;
const BARGE_FLOOR_LIFT_METRES = 0.26;
const BARGE_BENCH_LIFT_METRES = 0.19;
const BARGE_CRUTCH_LIFT_METRES = 0.255;
const BARGE_PIVOT_AFT_SHIFT_M = 0.21;
const BARGE_INBOARD_LEVER_METRES = 0.88;
const BARGE_OAR_SLOPE_M = -0.37;
const BARGE_SEAT_INBOARD_FROM_PIVOT_M = 0.72;

const ARCHETYPE_SPECS = Object.freeze([
  Object.freeze({ index: 0, label: 'Underway Cog', modelId: 'pinta', length: 18.6, beam: 5.7, furlSails: false, unmasted: false, addCargo: false }),
  Object.freeze({ index: 1, label: 'Anchored Cog', modelId: 'pinta', length: 18.6, beam: 5.7, furlSails: true, unmasted: false, addCargo: false }),
  Object.freeze({ index: 2, label: 'Underway Carrack', modelId: 'santa-maria', length: 23.6, beam: 7.9, furlSails: false, unmasted: false, addCargo: false }),
  Object.freeze({ index: 3, label: 'Anchored Carrack', modelId: 'santa-maria', length: 23.6, beam: 7.9, furlSails: true, unmasted: false, addCargo: false }),
  Object.freeze({ index: 4, label: 'River Trade Barge', modelId: 'lusoria', length: 13.0, beam: 3.0, furlSails: true, unmasted: true, addCargo: true }),
  Object.freeze({ index: 5, label: 'Lateen Caravel', modelId: 'nina', length: 16.2, beam: 4.9, furlSails: false, unmasted: false, addCargo: false }),
  Object.freeze({ index: 6, label: 'Harbor Barque', modelId: 'nina', length: 10.6, beam: 3.3, furlSails: false, unmasted: false, addCargo: false }),
  Object.freeze({ index: 7, label: 'Arab Baghlah Dhow', modelId: 'arab-dhow', length: 19.5, beam: 5.4, furlSails: false, unmasted: false, addCargo: false, regionalStyle: 'dhow' }),
  Object.freeze({ index: 8, label: 'Ottoman Barbary Xebec', modelId: 'ottoman-xebec', length: 22.0, beam: 5.2, furlSails: false, unmasted: false, addCargo: false, regionalStyle: 'xebec' }),
  Object.freeze({ index: 9, label: 'East Asian Batten Junk', modelId: 'asian-junk', length: 24.0, beam: 7.0, furlSails: false, unmasted: false, addCargo: false, regionalStyle: 'junk' }),
]);

function effectiveTaxonomyLength(spec, model) {
  if (spec.modelId === 'pinta' && !spec.unmasted) {
    return Math.max(spec.length, (model?.runtime?.length || 25.908) * 0.80);
  }
  return spec.length;
}

let sharedAssetCache = null;
const archetypeCache = new Array(TRADE_VESSEL_ARCHETYPES).fill(null);
const archetypeLiteCache = new Array(TRADE_VESSEL_ARCHETYPES).fill(null);

function mkStaticDeckStation(station, role, poseKind, x, y, z, yaw, oarPhaseOffset = 0, oarSide, oarStationIdx, seatHeightMetres) {
  const s = { station, role, poseKind, x, y, z, yaw, oarPhaseOffset, localMetres: Object.freeze([x, y, z]) };
  if (oarSide !== undefined) {
    s.oarSide = oarSide;
    s.oarStationIdx = oarStationIdx;
    s.seatHeightMetres = seatHeightMetres;
  }
  return Object.freeze(s);
}

// Pre-measured deterministic air-draft and deck-station metadata for the 7 static trade vessel archetypes
// (matching STATIC_SAIL_BRAIL_SPECS). Lets createTradeVessels spawn and render fleets straight from the baked
// Continuum atlas without synchronously constructing all 7 full procedural CPU ship meshes (~2.8 GB churn).
// Physical collider, partAssembly, and fracture remain 100% full-mesh truth via lazy getters on first combat/hit.
const STATIC_TRADE_ARCHETYPE_META = Object.freeze({
  0: Object.freeze({ maxAirDraftMetres: 16.4314, deckStations: Object.freeze([
    mkStaticDeckStation("captain", "captain", "brace", 0.665, 2.1098, 5.1925, 2.82),
    mkStaticDeckStation("crew:0", "pilot", "helm", -0.44333, 2.15822, 6.5875, 3.02159),
    mkStaticDeckStation("merchant", "merchant", "merchant", 1.39333, 1.15152, -1.7825, 2.35),
    mkStaticDeckStation("crew:1", "crew", "idle", 0.6175, 1.92481, -6.82, 3.06159),
    mkStaticDeckStation("crew:2", "crew", "brace", -1.45667, 1.1868, -3.0225, 0.78),
  ]) }),
  1: Object.freeze({ maxAirDraftMetres: 16.4298, deckStations: Object.freeze([
    mkStaticDeckStation("captain", "captain", "brace", 0.665, 2.1098, 5.1925, 2.82),
    mkStaticDeckStation("crew:0", "pilot", "helm", -0.44333, 2.15822, 6.5875, 3.02159),
    mkStaticDeckStation("merchant", "merchant", "merchant", 1.39333, 1.15152, -1.7825, 2.35),
    mkStaticDeckStation("crew:1", "crew", "idle", 0.6175, 1.92481, -6.82, 3.06159),
    mkStaticDeckStation("crew:2", "crew", "brace", -1.45667, 1.1868, -3.0225, 0.78),
  ]) }),
  2: Object.freeze({ maxAirDraftMetres: 20.1328, deckStations: Object.freeze([
    mkStaticDeckStation("captain", "captain", "brace", 0.92167, 3.00396, 5.99833, 2.82),
    mkStaticDeckStation("crew:0", "pilot", "helm", -0.76806, 3.06541, 7.70933, 3.02159),
    mkStaticDeckStation("merchant", "merchant", "merchant", 2.01889, 1.41822, -2.16333, 2.35),
    mkStaticDeckStation("crew:1", "crew", "idle", 0.79, 2.65869, -8.94833, 3.06159),
    mkStaticDeckStation("crew:2", "crew", "brace", -2.08472, 1.44719, -3.73667, 0.78),
    mkStaticDeckStation("crew:3", "crew", "brace", -1.71167, 1.40415, 1.416, 2.55),
    mkStaticDeckStation("crew:4", "crew", "idle", -1.14111, 4.36357, 10.12833, 2.89159),
  ]) }),
  3: Object.freeze({ maxAirDraftMetres: 20.1199, deckStations: Object.freeze([
    mkStaticDeckStation("captain", "captain", "brace", 0.92167, 3.00396, 5.99833, 2.82),
    mkStaticDeckStation("crew:0", "pilot", "helm", -0.76806, 3.06541, 7.70933, 3.02159),
    mkStaticDeckStation("merchant", "merchant", "merchant", 2.01889, 1.41822, -2.16333, 2.35),
    mkStaticDeckStation("crew:1", "crew", "idle", 0.79, 2.65869, -8.94833, 3.06159),
    mkStaticDeckStation("crew:2", "crew", "brace", -2.08472, 1.44719, -3.73667, 0.78),
    mkStaticDeckStation("crew:3", "crew", "brace", -1.71167, 1.40415, 1.416, 2.55),
    mkStaticDeckStation("crew:4", "crew", "idle", -1.14111, 4.36357, 10.12833, 2.89159),
  ]) }),
  4: Object.freeze({ maxAirDraftMetres: 2.25, deckStations: Object.freeze([
    mkStaticDeckStation("pilot", "pilot", "helm", 0.2, 0.40747, 4.67884, 2.98159),
    mkStaticDeckStation("merchant", "merchant", "merchant", 0, 0.36947, -3.51508, 0.14),
    mkStaticDeckStation("crew:0", "oarsman", "row", -0.71315, 0.35756, -3.05298, 0, 0.16, -1, 2, 0.23788),
    mkStaticDeckStation("crew:1", "oarsman", "row", 0.71315, 0.35756, -3.05298, 0, 0.16, 1, 3, 0.23788),
    mkStaticDeckStation("crew:2", "oarsman", "row", -0.77801, 0.32595, -1.07077, 0, 0.64, -1, 8, 0.23788),
    mkStaticDeckStation("crew:3", "oarsman", "row", 0.77801, 0.32595, -1.07077, 0, 0.64, 1, 9, 0.23788),
    mkStaticDeckStation("crew:4", "oarsman", "row", -0.77462, 0.32451, 0.87791, 0, 1.12, -1, 14, 0.23788),
    mkStaticDeckStation("crew:5", "oarsman", "row", 0.77462, 0.32451, 0.87791, 0, 1.12, 1, 15, 0.23788),
    mkStaticDeckStation("crew:6", "oarsman", "row", -0.66137, 0.35297, 2.85409, 0, 1.6, -1, 20, 0.23788),
    mkStaticDeckStation("crew:7", "oarsman", "row", 0.66137, 0.35297, 2.85409, 0, 1.6, 1, 21, 0.23788),
  ]) }),
  5: Object.freeze({ maxAirDraftMetres: 14.872, deckStations: Object.freeze([
    mkStaticDeckStation("captain", "captain", "brace", -0.6125, 3.11775, 4.6575, 2.82),
    mkStaticDeckStation("crew:0", "pilot", "helm", -0.65333, 3.11775, 5.643, 3.02159),
    mkStaticDeckStation("merchant", "merchant", "merchant", -0.84389, 0.95697, 1.1475, 2.35),
    mkStaticDeckStation("crew:1", "crew", "idle", -0.49, 1.13208, -5.6025, 3.06159),
  ]) }),
  6: Object.freeze({ maxAirDraftMetres: 10.632, deckStations: Object.freeze([
    mkStaticDeckStation("captain", "captain", "helm", -0.20167, 2.14667, 3.40083, 3.00159),
    mkStaticDeckStation("merchant", "merchant", "merchant", -0.50417, 0.65758, -1.10417, 2.35),
    mkStaticDeckStation("crew:0", "crew", "idle", -0.23833, 0.78617, -3.63933, 3.06159),
  ]) }),
  7: Object.freeze({ maxAirDraftMetres: 17.2283, deckStations: Object.freeze([
    mkStaticDeckStation("captain", "captain", "brace", 0.63, 2.05253, 5.44375, 2.82),
    mkStaticDeckStation("crew:0", "pilot", "helm", -0.42, 2.14693, 6.90625, 3.02159),
    mkStaticDeckStation("merchant", "merchant", "merchant", 1.32, 1.03493, -1.86875, 2.35),
    mkStaticDeckStation("crew:1", "crew", "idle", 0.585, 1.34715, -7.15, 3.06159),
  ]) }),
  8: Object.freeze({ maxAirDraftMetres: 19.251, deckStations: Object.freeze([
    mkStaticDeckStation("captain", "captain", "brace", 0.60667, 1.94794, 6.14167, 2.82),
    mkStaticDeckStation("crew:0", "pilot", "helm", -0.40444, 2.04876, 7.79167, 3.02159),
    mkStaticDeckStation("merchant", "merchant", "merchant", 1.27111, 0.93635, -2.10833, 2.35),
    mkStaticDeckStation("crew:1", "crew", "idle", 0.56333, 1.20923, -8.06667, 3.06159),
  ]) }),
  9: Object.freeze({ maxAirDraftMetres: 22.4021, deckStations: Object.freeze([
    mkStaticDeckStation("captain", "captain", "brace", 0.81667, 2.72081, 6.7, 2.82),
    mkStaticDeckStation("crew:0", "pilot", "helm", -0.54444, 4.16959, 8.5, 3.02159),
    mkStaticDeckStation("merchant", "merchant", "merchant", 1.71111, 1.28922, -2.3, 2.35),
    mkStaticDeckStation("crew:1", "crew", "idle", 0.75833, 1.55982, -8.8, 3.06159),
  ]) }),
});
const STATIC_BARGE_INBOARD_TIPS = Object.freeze({
  '-1': Object.freeze([-0.74161, 0.85154, -0.67135]),
  '1': Object.freeze([0.74161, 0.85154, -0.66901]),
});

function archetypeDesignScale(spec, model) {
  const frame = model?.designFrame ?? { length: 12, beam: 3.6, verticalScale: 1 };
  const rtLen = model?.runtime?.length || spec.length || 12;
  const rtBeam = model?.runtime?.beam || spec.beam || 3.6;
  const hullYRatio = Math.max(0.56, Math.min(1.08, Math.sqrt((spec.length / rtLen) * (spec.beam / rtBeam))));
  return [
    spec.beam / (frame.beam || 3.6),
    (frame.verticalScale || 1) * hullYRatio,
    spec.length / (frame.length || 12),
  ];
}

function warpSectionZ(z, kWaist) {
  const uZ = Math.max(-1, Math.min(1, z / 6.0));
  return z + kWaist * z * (1.0 - uZ * uZ);
}

// Appends a single triangle into a flat 9-float stream (computing analytic normal when omitted).
function pushTri9(verts, inds, a, b, c, matId, uvs = null, na = null, nb = null, nc = null) {
  let nx, ny, nz;
  if (!na || !nb || !nc) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    nx = uy * vz - uz * vy;
    ny = uz * vx - ux * vz;
    nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-8) return;
    nx /= len; ny /= len; nz /= len;
  }
  const baseV = Math.floor(verts.length / 9);
  const n0 = na ?? [nx, ny, nz];
  const n1 = nb ?? [nx, ny, nz];
  const n2 = nc ?? [nx, ny, nz];
  const planarUV = (pt) => {
    const ax = Math.abs(n0[0]), ay = Math.abs(n0[1]), az = Math.abs(n0[2]);
    if (ay >= ax && ay >= az) return [pt[0] * 0.96, pt[2] * 0.36];
    if (az >= ax) return [pt[1] * 0.96, pt[0] * 0.36];
    return [pt[1] * 0.96, pt[2] * 0.36];
  };
  const uv0 = uvs?.[0] ?? planarUV(a);
  const uv1 = uvs?.[1] ?? planarUV(b);
  const uv2 = uvs?.[2] ?? planarUV(c);
  verts.push(
    a[0], a[1], a[2], n0[0], n0[1], n0[2], matId, uv0[0], uv0[1],
    b[0], b[1], b[2], n1[0], n1[1], n1[2], matId, uv1[0], uv1[1],
    c[0], c[1], c[2], n2[0], n2[1], n2[2], matId, uv2[0], uv2[1],
  );
  inds.push(baseV, baseV + 1, baseV + 2);
}

function pushQuad9(verts, inds, a, b, c, d, matId, uv = [[0, 0], [1, 0], [1, 1], [0, 1]]) {
  pushTri9(verts, inds, a, b, c, matId, [uv[0], uv[1], uv[2]]);
  pushTri9(verts, inds, a, c, d, matId, [uv[0], uv[2], uv[3]]);
}

// Appends a tapered horizontal or vertical cylindrical drum/bundle between p0 and p1 in design space (indexed rings for compact GPU vertex count).
function appendTaperedCylinder(verts, inds, p0, p1, rMid, rEnd, sides, matId, bulgeProfile = 0, radialScale = [1, 1]) {
  const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-5) return;
  const ax = [dx / len, dy / len, dz / len];
  const ref = Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let ux = ax[1] * ref[2] - ax[2] * ref[1];
  let uy = ax[2] * ref[0] - ax[0] * ref[2];
  let uz = ax[0] * ref[1] - ax[1] * ref[0];
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen; uy /= uLen; uz /= uLen;
  const vx = ax[1] * uz - ax[2] * uy;
  const vy = ax[2] * ux - ax[0] * uz;
  const vz = ax[0] * uy - ax[1] * ux;
  const rings = bulgeProfile > 0 ? 4 : 1;
  const circumScale = Math.max(0.18, 2 * Math.PI * Math.max(rMid, rEnd) * 0.96);
  const axialScale = Math.max(0.12, len * 0.42);
  const baseV = Math.floor(verts.length / 9);
  const ringPts = [];
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const rad = rEnd + (rMid - rEnd) * Math.sin(t * Math.PI);
    const cx = p0[0] + dx * t, cy = p0[1] + dy * t, cz = p0[2] + dz * t;
    const pts = [];
    for (let s = 0; s <= sides; s++) {
      const ang = ((s % sides) / sides) * Math.PI * 2;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const rx = ca * rad * radialScale[0];
      const ry = sa * rad * radialScale[1];
      const px = cx + ux * rx + vx * ry;
      const py = cy + uy * rx + vy * ry;
      const pz = cz + uz * rx + vz * ry;
      let nx = ux * (ca / Math.max(0.05, radialScale[0])) + vx * (sa / Math.max(0.05, radialScale[1]));
      let ny = uy * (ca / Math.max(0.05, radialScale[0])) + vy * (sa / Math.max(0.05, radialScale[1]));
      let nz = uz * (ca / Math.max(0.05, radialScale[0])) + vz * (sa / Math.max(0.05, radialScale[1]));
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      verts.push(px, py, pz, nx, ny, nz, matId, (s / sides) * circumScale, t * axialScale);
      if (s < sides) pts.push([px, py, pz]);
    }
    ringPts.push(pts);
  }
  const stride = sides + 1;
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < sides; s++) {
      const i00 = baseV + r * stride + s;
      const i10 = baseV + (r + 1) * stride + s;
      const i11 = i10 + 1;
      const i01 = i00 + 1;
      inds.push(i00, i10, i11, i00, i11, i01);
    }
  }
  // End caps
  for (const [endIdx, sign] of [[0, -1], [rings, 1]]) {
    const center = endIdx === 0 ? p0 : p1;
    const pts = ringPts[endIdx];
    const cIdx = Math.floor(verts.length / 9);
    const nCap = [ax[0] * sign, ax[1] * sign, ax[2] * sign];
    verts.push(center[0], center[1], center[2], nCap[0], nCap[1], nCap[2], matId, 0.5, 0.5);
    const rimStart = Math.floor(verts.length / 9);
    for (let s = 0; s < sides; s++) {
      const pt = pts[s];
      verts.push(pt[0], pt[1], pt[2], nCap[0], nCap[1], nCap[2], matId, 0.5, 0.5);
    }
    for (let s = 0; s < sides; s++) {
      const ns = (s + 1) % sides;
      if (endIdx === 0) inds.push(cIdx, rimStart + ns, rimStart + s);
      else inds.push(cIdx, rimStart + s, rimStart + ns);
    }
  }
}

function appendFurledSailBundle(verts, inds, minP, maxP, matCanvas = 9, matRope = 12, mastHead = null) {
  const sx = maxP[0] - minP[0], sy = maxP[1] - minP[1], sz = maxP[2] - minP[2];
  const span = Math.hypot(sx, sy, sz);
  if (span < 0.25) return;
  const rDrop = Math.min(0.155, span * 0.048);
  // Hang compactly beneath the yard centerline with a stout midships bunt.
  const trim = 0.08;
  const p0 = [
    minP[0] + sx * trim,
    minP[1] + sy * trim - rDrop * 0.9,
    minP[2] + sz * trim,
  ];
  const p1 = [
    maxP[0] - sx * trim,
    maxP[1] - sy * trim - rDrop * 0.9,
    maxP[2] - sz * trim,
  ];
  // Main furled canvas bunt (bulges thicker amidships like stowed sailcloth)
  appendTaperedCylinder(verts, inds, p0, p1, rDrop * 1.24, rDrop * 0.42, 10, matCanvas, 1);
  // Secondary tucked fold underneath for cloth depth
  appendTaperedCylinder(verts, inds, [p0[0] + sx * 0.12, p0[1] - rDrop * 0.28, p0[2] + sz * 0.12],
    [p1[0] - sx * 0.12, p1[1] - rDrop * 0.28, p1[2] - sz * 0.12], rDrop * 0.72, rDrop * 0.28, 8, matCanvas, 1);
  // Tightly wound rope gasket lashings along the yard
  for (const frac of [0.10, 0.24, 0.38, 0.5, 0.62, 0.76, 0.90]) {
    const gx0 = p0[0] + (p1[0] - p0[0]) * (frac - 0.014);
    const gy0 = p0[1] + (p1[1] - p0[1]) * (frac - 0.014);
    const gz0 = p0[2] + (p1[2] - p0[2]) * (frac - 0.014);
    const gx1 = p0[0] + (p1[0] - p0[0]) * (frac + 0.014);
    const gy1 = p0[1] + (p1[1] - p0[1]) * (frac + 0.014);
    const gz1 = p0[2] + (p1[2] - p0[2]) * (frac + 0.014);
    const bandR = rDrop * (0.48 + 0.78 * Math.sin(frac * Math.PI));
    appendTaperedCylinder(verts, inds, [gx0, gy0, gz0], [gx1, gy1, gz1], bandR, bandR, 8, matRope, 0);
  }
  // Keep standing yard lifts supporting braced yardarms when moored.
  if (mastHead) {
    for (const endP of [p0, p1]) {
      if (Math.hypot(mastHead[0] - endP[0], mastHead[1] - endP[1], mastHead[2] - endP[2]) > 0.4) {
        appendTaperedCylinder(verts, inds, mastHead, endP, 0.012, 0.012, 5, matRope, 0);
      }
    }
  }
}

function appendRoundedBox9(verts, inds, cx, cy, cz, hx, hy, hz, matId, bulge = 0.06, includeBottom = true) {
  const b = (s) => 1 + bulge * (1 - Math.abs(s));
  const corners = [
    [cx - hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz - hz],
    [cx + hx, cy + hy, cz - hz], [cx - hx, cy + hy, cz - hz],
    [cx - hx, cy - hy, cz + hz], [cx + hx, cy - hy, cz + hz],
    [cx + hx * b(0), cy + hy, cz + hz * b(0)], [cx - hx * b(0), cy + hy, cz + hz * b(0)],
  ];
  const [c0, c1, c2, c3, c4, c5, c6, c7] = corners;
  const ux = Math.max(0.08, hx * 2 * 0.96), uy = Math.max(0.08, hy * 2 * 0.96), uz = Math.max(0.08, hz * 2 * 0.42);
  const boxUV = (su, sv) => [[0, 0], [su, 0], [su, sv], [0, sv]];
  pushQuad9(verts, inds, c4, c5, c6, c7, matId, boxUV(uy, ux)); // +z
  pushQuad9(verts, inds, c1, c0, c3, c2, matId, boxUV(uy, ux)); // -z
  pushQuad9(verts, inds, c5, c1, c2, c6, matId, boxUV(uy, uz)); // +x
  pushQuad9(verts, inds, c0, c4, c7, c3, matId, boxUV(uy, uz)); // -x
  pushQuad9(verts, inds, c7, c6, c2, c3, matId, boxUV(ux, uz)); // +y
  if (includeBottom) {
    pushQuad9(verts, inds, c0, c1, c5, c4, matId, boxUV(ux, uz)); // -y
  }
}

function appendLusoriaCargo(verts, inds, groups, modelId = 'lusoria', designScale = [0.833333, 1.319496, 1.083333]) {
  const d = rowingDesign(modelId);
  const sxBase = d.runtime.beam / d.frame.beam;
  const floorLiftDesign = BARGE_FLOOR_LIFT_METRES / (designScale[1] || 1);
  const dunnageClearDesign = 0.015 / (designScale[1] || 1);
  const crutchLiftDesign = BARGE_CRUTCH_LIFT_METRES / (designScale[1] || 1);
  const raisedDeckAt = (z) => rowingDeck(modelId, z) + floorLiftDesign;
  const hullInnerHalfW = (z, y, margin = 0.014) => Math.max(0.0, rowingHullWidth(modelId, z, y) - d.shellThicknessMetres / sxBase - margin);
  const nextGroup = (id, nodeId, fn) => {
    const startIdx = inds.length;
    fn();
    if (inds.length > startIdx) {
      groups.push({ id, nodeId, firstVertex: startIdx, vertexCount: inds.length - startIdx });
    }
  };
  // Watertight tarred oak bilge ceiling pan beneath floorboards + raised timber fore/aft cuddy decks capping bow & stern bays
  nextGroup('hull.sole.ceiling', 'hull', () => {
    const zStops = [-4.76, -3.60, -2.40, -1.20, 0.0, 1.20, 2.40, 3.60, 4.76];
    for (let s = 0; s + 1 < zStops.length; s++) {
      const z0 = zStops[s], z1 = zStops[s + 1];
      const y0 = raisedDeckAt(z0) - 0.022;
      const y1 = raisedDeckAt(z1) - 0.022;
      const w0 = hullInnerHalfW(z0, y0, 0.016);
      const w1 = hullInnerHalfW(z1, y1, 0.016);
      if (w0 < 0.02 && w1 < 0.02) continue;
      pushQuad9(verts, inds, [-w0, y0, z0], [w0, y0, z0], [w1, y1, z1], [-w1, y1, z1], 14, [[0, 0], [1, 0], [1, 1], [0, 1]]);
    }
  });
  for (const [endTag, zStops, bulkZ, bulkN] of [
    ['fore', [-5.88, -5.56, -5.22, -4.92, -4.68], -4.68, 1],
    ['aft', [4.68, 4.92, 5.22, 5.56, 5.88], 4.68, -1],
  ]) {
    nextGroup(`hull.cuddy.${endTag}`, 'hull', () => {
      for (let s = 0; s + 1 < zStops.length; s++) {
        const z0 = zStops[s], z1 = zStops[s + 1];
        const y0 = raisedDeckAt(z0) + 0.018;
        const y1 = raisedDeckAt(z1) + 0.018;
        const w0 = hullInnerHalfW(z0, y0, 0.014);
        const w1 = hullInnerHalfW(z1, y1, 0.014);
        if (w0 < 0.012 && w1 < 0.012) continue;
        pushQuad9(verts, inds, [-w0, y0, z0], [w0, y0, z0], [w1, y1, z1], [-w1, y1, z1], 0, [[0, 0], [1, 0], [1, 1], [0, 1]]);
      }
      const yTop = raisedDeckAt(bulkZ) + 0.018;
      const yBot = rowingDeck(modelId, bulkZ) - 0.02;
      const wTop = hullInnerHalfW(bulkZ, yTop, 0.014);
      const wBot = hullInnerHalfW(bulkZ, yBot, 0.018);
      if (wTop > 0.04) {
        if (bulkN > 0) {
          pushQuad9(verts, inds, [-wBot, yBot, bulkZ], [wBot, yBot, bulkZ], [wTop, yTop, bulkZ], [-wTop, yTop, bulkZ], 1);
        } else {
          pushQuad9(verts, inds, [wBot, yBot, bulkZ], [-wBot, yBot, bulkZ], [-wTop, yTop, bulkZ], [wTop, yTop, bulkZ], 1);
        }
      }
    });
  }
  // Structural oak coamings, fender rub-strakes, gunwale oarlock chocks (escalameiras), mooring bitts & raised dunnage
  for (const [side, tag] of [[-1, 'port'], [1, 'starboard']]) {
    nextGroup(`hull.coaming.${tag}`, 'hull', () => {
      for (let k = 0; k < 6; k++) {
        const z0 = -2.95 + k * 0.98;
        const z1 = z0 + 0.98;
        const w0 = Math.max(0.32, rowingHullWidth(modelId, z0, rowingHullDeck(modelId, z0)) - 0.16);
        const w1 = Math.max(0.32, rowingHullWidth(modelId, z1, rowingHullDeck(modelId, z1)) - 0.16);
        const y0 = rowingHullDeck(modelId, z0) + 0.032;
        const y1 = rowingHullDeck(modelId, z1) + 0.032;
        appendTaperedCylinder(verts, inds, [side * w0, y0, z0], [side * w1, y1, z1], 0.026, 0.024, 6, 17, 0);
      }
    });
    nextGroup(`hull.rubrail.${tag}`, 'hull', () => {
      for (let k = 0; k < 8; k++) {
        const z0 = -4.2 + k * 1.05;
        const z1 = z0 + 1.05;
        const y0 = rowingHullDeck(modelId, z0) - 0.065;
        const y1 = rowingHullDeck(modelId, z1) - 0.065;
        const w0 = Math.max(0.18, rowingHullWidth(modelId, z0, y0) + 0.014);
        const w1 = Math.max(0.18, rowingHullWidth(modelId, z1, y1) + 0.014);
        appendTaperedCylinder(verts, inds, [side * w0, y0, z0], [side * w1, y1, z1], 0.022, 0.020, 6, 16, 0);
      }
    });
    for (const [zBitt, endTag] of [[-4.35, 'fore'], [4.82, 'aft']]) {
      nextGroup(`hull.bitt.${endTag}.${tag}`, 'hull', () => {
        const yb = raisedDeckAt(zBitt) + 0.012 / (designScale[1] || 1);
        const xb = side * Math.max(0.16, rowingHullWidth(modelId, zBitt, yb) * 0.52);
        appendRoundedBox9(verts, inds, xb, yb + 0.12, zBitt, 0.034, 0.12, 0.034, 1, 0.02, false);
        appendTaperedCylinder(verts, inds, [xb - 0.065, yb + 0.19, zBitt], [xb + 0.065, yb + 0.19, zBitt], 0.018, 0.018, 6, 3, 0);
      });
    }
  }
  // Carved oak gunwale rowlock blocks (escalameiras) & twin hardwood tholepins for the 4 active sweep pairs
  for (const st of d.stations) {
    const pairIdx = st.index >> 1;
    if (!ACTIVE_BARGE_OAR_PAIRS.has(pairIdx)) continue;
    const side = st.side;
    const pz = st.pivot[2] + BARGE_PIVOT_AFT_SHIFT_M / (designScale[2] || 1);
    const railY = rowingHullDeck(modelId, pz);
    const px = side * rowingHullWidth(modelId, pz, railY);
    const pivY = railY + 0.065 / d.frame.verticalScale + crutchLiftDesign;
    const midY = (railY - 0.03 + (pivY - 0.028)) * 0.5;
    const halfH = Math.max(0.04, (pivY - 0.028 - (railY - 0.03)) * 0.5);
    const sideName = side < 0 ? 'port' : 'starboard';
    const pairTag = String(pairIdx + 1).padStart(2, '0');
    nextGroup(`hull.oarlock.${sideName}.${pairTag}`, 'hull', () => {
      appendRoundedBox9(verts, inds, px - side * 0.028, midY, pz, 0.048, halfH, 0.095, 1, 0.02, false);
      for (const zSign of [-1, 1]) {
        appendTaperedCylinder(
          verts, inds,
          [px, pivY - 0.045, pz + zSign * 0.052],
          [px, pivY + 0.075, pz + zSign * 0.052],
          0.014, 0.012, 6, 17, 0,
        );
      }
    });
  }
  // Raised oak dunnage battens strictly in the 3 open hold bays between benches #2, #5, #8, #11 (zero -y bottom face)
  const dunnageHalfH = 0.016;
  for (const [dTag, z0, z1] of [['fore', -2.30, -1.30], ['mid', -0.42, 0.56], ['aft', 1.38, 2.34]]) {
    nextGroup(`deck.dunnage.${dTag}`, 'deck.main', () => {
      const zm = (z0 + z1) * 0.5;
      const ym = raisedDeckAt(zm) + dunnageClearDesign + dunnageHalfH;
      for (const bx of [-0.24, 0.0, 0.24]) {
        appendRoundedBox9(verts, inds, bx, ym, zm, 0.030, dunnageHalfH, (z1 - z0) * 0.5, 1, 0, false);
      }
    });
  }
  const cargoBaseAt = (z) => raisedDeckAt(z) + dunnageClearDesign + dunnageHalfH * 2;
  // 1. Staved oak wine & olive oil casks with iron hoops (fore hold bay, |x*ds0| <= 0.30 m)
  nextGroup('cargo.casks', 'deck.main', () => {
    const caskSpots = [
      [-0.21, -2.02, 0.005], [0.21, -2.02, 0.005],
      [-0.21, -1.52, 0.005], [0.21, -1.52, 0.005],
      [0.0, -1.78, 0.215],
    ];
    for (const [cx, cz, liftY] of caskSpots) {
      const halfL = 0.23, rMid = 0.132, rEnd = 0.104;
      const yc = cargoBaseAt(cz) + rMid + liftY;
      appendTaperedCylinder(verts, inds, [cx, yc, cz - halfL], [cx, yc, cz + halfL], rMid, rEnd, 10, 1, 1);
      for (const hOff of [-0.15, 0.15]) {
        appendTaperedCylinder(
          verts, inds,
          [cx, yc, cz + hOff - 0.020], [cx, yc, cz + hOff + 0.020],
          rMid * 0.96, rMid * 0.96, 10, 3, 0,
        );
      }
    }
  });
  // 2. Corded cloth & raw-wool merchant bales with hemp lashings (midships hold bay, |x*ds0| <= 0.36 m)
  nextGroup('cargo.bales', 'deck.main', () => {
    const baleSpots = [
      [-0.20, 0.04, 0.20, 0.15, 0.22, 0.0],
      [0.20, 0.06, 0.20, 0.15, 0.22, 0.0],
      [0.0, 0.34, 0.24, 0.15, 0.20, 0.0],
      [0.0, 0.16, 0.19, 0.13, 0.20, 0.29],
    ];
    for (const [bx, bz, hx, hy, hz, liftY] of baleSpots) {
      const cy = cargoBaseAt(bz) + hy + liftY;
      appendRoundedBox9(verts, inds, bx, cy, bz, hx, hy, hz, 9, 0.08, false);
      for (const lOff of [-hz * 0.45, hz * 0.45]) {
        appendTaperedCylinder(verts, inds, [bx - hx * 1.03, cy, bz + lOff], [bx + hx * 1.03, cy, bz + lOff], 0.018, 0.018, 6, 12, 0, [1, hy / hx]);
      }
    }
  });
  // 3. Stacked plump grain sacks (aft hold bay, |x*ds0| <= 0.35 m)
  nextGroup('cargo.sacks', 'deck.main', () => {
    const sackSpots = [
      [-0.22, 1.64, 0.005], [0.0, 1.66, 0.005], [0.22, 1.64, 0.005],
      [-0.12, 1.88, 0.165], [0.13, 1.86, 0.165],
    ];
    for (const [sx, sz, liftY] of sackSpots) {
      const cy = cargoBaseAt(sz) + 0.095 + liftY;
      appendTaperedCylinder(verts, inds, [sx, cy, sz - 0.19], [sx, cy, sz + 0.19], 0.125, 0.068, 8, 13, 1, [1.15, 0.85]);
      appendTaperedCylinder(verts, inds, [sx, cy, sz + 0.15], [sx, cy, sz + 0.20], 0.048, 0.048, 6, 12, 0);
    }
  });
  // 4. Pine merchant crates, olive-oil amphorae & coiled hemp mooring hawsers (clear of all 4 benches & crew)
  nextGroup('cargo.crates.fore', 'deck.main', () => {
    for (const [cx, cz] of [[-0.17, -3.92], [0.17, -3.88]]) {
      const yd = raisedDeckAt(cz) + 0.015 / (designScale[1] || 1) + 0.10;
      appendRoundedBox9(verts, inds, cx, yd, cz, 0.14, 0.10, 0.17, 1, 0.02, false);
    }
  });
  nextGroup('cargo.crates.aft', 'deck.main', () => {
    for (const [cx, cz] of [[-0.17, 2.16], [0.17, 2.18]]) {
      const yd = cargoBaseAt(cz) + 0.095;
      appendRoundedBox9(verts, inds, cx, yd, cz, 0.14, 0.095, 0.16, 1, 0.02, false);
    }
  });
  nextGroup('cargo.amphorae', 'deck.main', () => {
    for (const [ax, az] of [[-0.15, -0.32], [0.0, -0.34], [0.15, -0.31]]) {
      const yd = cargoBaseAt(az);
      appendTaperedCylinder(verts, inds, [ax, yd + 0.01, az], [ax, yd + 0.27, az], 0.080, 0.036, 8, 24, 1);
    }
  });
  for (const [cTag, cz] of [['fore', -4.22], ['aft', 3.18]]) {
    nextGroup(`cargo.coil.${cTag}`, 'deck.main', () => {
      const yd = raisedDeckAt(cz) + 0.025;
      appendTaperedCylinder(verts, inds, [0, yd + 0.004, cz], [0, yd + 0.046, cz], 0.13, 0.11, 10, 12, 0);
    });
  }
}

function probeDeckPlankY(verts, targetX, targetZ, radX, radZ, fallbackY, maxY = Infinity) {
  let best = -Infinity;
  for (const mul of [1, 1.85]) {
    const rx = radX * mul, rz = radZ * mul;
    for (let i = 0; i < verts.length; i += 9) {
      if (Math.floor(verts[i + 6]) !== 0) continue;
      if (Math.abs(verts[i + 4]) < 0.72) continue;
      const x = verts[i], y = verts[i + 1], z = verts[i + 2];
      if (y > maxY) continue;
      if (Math.abs(x - targetX) <= rx && Math.abs(z - targetZ) <= rz && y > best) {
        best = y;
      }
    }
    if (Number.isFinite(best)) return best;
  }
  return fallbackY;
}

// Exact vertical barycentric raycast onto horizontal deck plank triangles (mat === 0, |ny| >= 0.72) at (targetX, targetZ).
// Accepts both +Y and inverted -Y plank normals (e.g. Niña's `deck.quarter.planks`) and never snags adjacent higher decks.
function raycastDeckPlankY(verts, inds, targetX, targetZ, fallbackY, maxY = Infinity) {
  if (!inds || inds.length < 3) {
    return probeDeckPlankY(verts, targetX, targetZ, 0.35, 0.45, fallbackY, maxY);
  }
  let best = -Infinity;
  for (let t = 0; t + 2 < inds.length; t += 3) {
    const i0 = inds[t] * 9, i1 = inds[t + 1] * 9, i2 = inds[t + 2] * 9;
    if (Math.floor(verts[i0 + 6]) !== 0) continue;
    const nyAvg = (verts[i0 + 4] + verts[i1 + 4] + verts[i2 + 4]) / 3;
    if (Math.abs(nyAvg) < 0.72) continue;
    const ax = verts[i0], ay = verts[i0 + 1], az = verts[i0 + 2];
    const bx = verts[i1], by = verts[i1 + 1], bz = verts[i1 + 2];
    const cx = verts[i2], cy = verts[i2 + 1], cz = verts[i2 + 2];
    if (ax < targetX && bx < targetX && cx < targetX) continue;
    if (ax > targetX && bx > targetX && cx > targetX) continue;
    if (az < targetZ && bz < targetZ && cz < targetZ) continue;
    if (az > targetZ && bz > targetZ && cz > targetZ) continue;
    const v0x = cx - ax, v0z = cz - az;
    const v1x = bx - ax, v1z = bz - az;
    const denom = v0x * v0x * (v1x * v1x + v1z * v1z) + v0z * v0z * (v1x * v1x + v1z * v1z) - (v0x * v1x + v0z * v1z) * (v0x * v1x + v0z * v1z);
    if (Math.abs(denom) < 1e-10) continue;
    const d00 = v0x * v0x + v0z * v0z;
    const d01 = v0x * v1x + v0z * v1z;
    const d11 = v1x * v1x + v1z * v1z;
    const v2x = targetX - ax, v2z = targetZ - az;
    const d20 = v2x * v0x + v2z * v0z;
    const d21 = v2x * v1x + v2z * v1z;
    const u = (d11 * d20 - d01 * d21) / denom;
    const w = (d00 * d21 - d01 * d20) / denom;
    if (u >= -1e-4 && w >= -1e-4 && u + w <= 1.0001) {
      const hy = (1 - u - w) * ay + w * by + u * cy;
      if (hy <= maxY && hy > best) best = hy;
    }
  }
  return Number.isFinite(best) ? best : probeDeckPlankY(verts, targetX, targetZ, 0.35, 0.45, fallbackY, maxY);
}

function appendDeckStowedCargo9(verts, inds, origin, designScale, countScale = 1) {
  const invX = 1 / (designScale[0] || 1);
  const invY = 1 / (designScale[1] || 1);
  const invZ = 1 / (designScale[2] || 1);
  const [ox, oy, oz] = origin;
  // Hooped oak wine/spice casks (matId 1 staves + matId 3 wrought-iron hoops)
  const rMid = 0.21, halfL = 0.32;
  const caskOffsets = countScale >= 2
    ? [[-0.22, 0, -0.22], [0.22, 0, -0.20], [0.0, rMid * 1.72, -0.21]]
    : [[-0.16, 0, -0.18]];
  for (const [lx, ly, lz] of caskOffsets) {
    const cx = ox + lx * invX;
    const cy = oy + (rMid + ly) * invY;
    const cz = oz + lz * invZ;
    appendTaperedCylinder(verts, inds, [cx, cy, cz - halfL * invZ], [cx, cy, cz + halfL * invZ], rMid * invX, rMid * 0.82 * invX, 9, 1, 1, [1, (rMid * invY) / Math.max(1e-4, rMid * invX)]);
    for (const hOff of [-0.19, 0.19]) {
      appendTaperedCylinder(
        verts, inds,
        [cx, cy, cz + (hOff - 0.022) * invZ], [cx, cy, cz + (hOff + 0.022) * invZ],
        rMid * 0.97 * invX, rMid * 0.97 * invX, 9, 3, 0,
        [1, (rMid * invY) / Math.max(1e-4, rMid * invX)],
      );
    }
  }
  // Corded linen/wool merchant bale (matId 23 burlap + matId 12 hemp rope lashings — immune to sail furl)
  const bx = ox + 0.04 * invX;
  const by = oy + 0.20 * invY;
  const bz = oz + 0.28 * invZ;
  const hx = 0.28 * invX, hy = 0.20 * invY, hz = 0.24 * invZ;
  appendRoundedBox9(verts, inds, bx, by, bz, hx, hy, hz, 23, 0.08);
  for (const lOff of [-hz * 0.45, hz * 0.45]) {
    appendTaperedCylinder(verts, inds, [bx - hx * 1.03, by, bz + lOff], [bx + hx * 1.03, by, bz + lOff], 0.022 * invX, 0.022 * invX, 6, 12, 0);
  }
}

const ACTIVE_BARGE_OAR_PAIRS = new Set([1, 4, 7, 10]);

// Appends only physical stowed waist casks/bales (no duplicate steering oars/tillers on lusoria or nina).
function appendDeckFixtures(verts, inds, groups, spec, scaleSpec, model) {
  if (spec.index === 4 && spec.modelId === 'lusoria') {
    return;
  }
  const designScale = archetypeDesignScale(spec, model);
  const addGroup = (id, nodeId, fn) => {
    const startIdx = inds.length;
    fn();
    if (inds.length > startIdx) {
      groups.push({ id, nodeId, firstVertex: startIdx, vertexCount: inds.length - startIdx });
    }
  };

  let waistDeckY = 0.72, bestWaistY = -Infinity;
  for (let i = 0; i < verts.length; i += 9) {
    if (Math.floor(verts[i + 6]) !== 0 || verts[i + 4] < 0.72) continue;
    const x = verts[i], y = verts[i + 1], z = verts[i + 2];
    if (Math.abs(x) < 1.05 && z > -2.2 && z < 1.1 && y < 1.16 && y > bestWaistY) {
      bestWaistY = y;
      waistDeckY = y;
    }
  }
  const isLarge = spec.index === 2 || spec.index === 3;
  const isMedium = spec.index === 0 || spec.index === 1;
  const isCaravel = spec.index === 5;
  const isBarque = spec.index === 6;
  const waistMaxY = waistDeckY + 0.30;

  const cargoX = isBarque ? -0.58 : isCaravel ? 0.20 : 0.22;
  const cargoZ = isBarque ? 0.85 : isCaravel ? 0.42 : -1.72;
  const cargoY = raycastDeckPlankY(verts, inds, cargoX, cargoZ, waistDeckY, waistMaxY);
  addGroup('cargo.deck', 'hull', () => {
    appendDeckStowedCargo9(verts, inds, [cargoX, cargoY, cargoZ], designScale, isLarge || isMedium ? 2 : 1);
  });
}

// Pure deck-crew station metadata (zero mesh triangles) driving both GPU-skinned crew-skeleton humans and locate() inspection.
export function buildTradeDeckStations(verts, spec, scaleSpec, model, inds = null) {
  const designScale = archetypeDesignScale(spec, model);
  const deckStations = [];
  const recordStation = (station, role, poseKind, originDesign, yaw, oarPhaseOffset = 0, extra = null) => {
    const x = originDesign[0] * designScale[0];
    const y = originDesign[1] * designScale[1];
    const z = originDesign[2] * designScale[2];
    deckStations.push(Object.freeze({
      station,
      role,
      poseKind,
      x,
      y,
      z,
      yaw,
      oarPhaseOffset,
      localMetres: Object.freeze([x, y, z]),
      ...(extra || {}),
    }));
  };

  if (spec.modelId === 'taino-canoe') {
    for (let i = 0; i < 4; i++) {
      const zDes = -1.6 + i * 1.1;
      recordStation(`crew:${i}`, 'paddler', 'paddle', [i % 2 === 0 ? -0.16 : 0.16, 0.18, zDes], Math.PI, i * 0.28);
    }
    return deckStations;
  }

  if (spec.index === 4 && spec.modelId === 'lusoria') {
    const d = rowingDesign('lusoria');
    const pivots = bargeOarPivotsForWGSL();
    const floorLiftDesign = BARGE_FLOOR_LIFT_METRES / (designScale[1] || 1);
    const benchLiftDesign = BARGE_BENCH_LIFT_METRES / (designScale[1] || 1);
    const helmZ = warpSectionZ(4.42, scaleSpec.waistWarpK);
    const helmY = rowingDeck('lusoria', 4.42) + floorLiftDesign + BARGE_Y_LIFT;
    recordStation('pilot', 'pilot', 'helm', [0.24, helmY, helmZ], Math.PI - 0.16, 0);

    const factorRawZ = -3.36;
    const factorZ = warpSectionZ(factorRawZ, scaleSpec.waistWarpK);
    const factorY = rowingDeck('lusoria', factorRawZ) + floorLiftDesign + BARGE_Y_LIFT;
    recordStation('merchant', 'merchant', 'merchant', [0.0, factorY, factorZ], 0.14, 0);

    let oarIdx = 0;
    for (const st of d.stations) {
      const pairIdx = st.index >> 1;
      if (!ACTIVE_BARGE_OAR_PAIRS.has(pairIdx)) continue;
      if (deckStations.length >= MAX_DECK_STATIONS_PER_VESSEL) break;
      const stIdx = st.index | 0;
      const px = pivots[stIdx * 4 + 0];
      const side = pivots[stIdx * 4 + 3] || st.side;
      // Seat each oarsman squarely atop his physical wooden thwart plank facing straight aft (+Z, yaw === 0).
      const sx = px - side * (BARGE_SEAT_INBOARD_FROM_PIVOT_M / designScale[0]);
      const sz = warpSectionZ(st.seat[2], scaleSpec.waistWarpK);
      const soleY = rowingDeck('lusoria', st.seat[2]) + floorLiftDesign + BARGE_Y_LIFT;
      const benchTopY = st.seat[1] + benchLiftDesign + BARGE_Y_LIFT;
      const seatHeightMetres = Math.max(0.22, (benchTopY - soleY) * designScale[1]);
      recordStation(`crew:${oarIdx}`, 'oarsman', 'row', [sx, soleY, sz], 0, pairIdx * 0.16, {
        oarSide: side,
        oarStationIdx: stIdx,
        seatHeightMetres,
      });
      oarIdx++;
    }
    return deckStations;
  }

  let sternDeckY = 1.15, bestSternY = -Infinity, deckMaxZ = 3.2;
  let foreDeckY = 0.95, bestForeY = -Infinity, foreZ = -2.3;
  let waistDeckY = 0.72, bestWaistY = -Infinity;
  for (let i = 0; i < verts.length; i += 9) {
    if (Math.floor(verts[i + 6]) !== 0 || Math.abs(verts[i + 4]) < 0.72) continue;
    const x = verts[i], y = verts[i + 1], z = verts[i + 2];
    if (Math.abs(x) < 0.75 && z > 2.4 && z < 4.5 && y > bestSternY) {
      bestSternY = y;
      sternDeckY = y;
      deckMaxZ = z;
    }
    if (Math.abs(x) < 0.6 && z < -1.0 && z > -4.8 && y > bestForeY) {
      bestForeY = y;
      foreDeckY = y;
      foreZ = Math.max(-4.65, Math.min(-2.1, z + 0.35));
    }
    if (Math.abs(x) < 1.05 && z > -2.2 && z < 1.1 && y < 1.16 && y > bestWaistY) {
      bestWaistY = y;
      waistDeckY = y;
    }
  }
  const isLarge = spec.index === 2 || spec.index === 3;
  const isMedium = spec.index === 0 || spec.index === 1;
  const isCaravel = spec.index === 5;
  const isBarque = spec.index === 6;
  const deckYAt = (x, z, fallback, maxY = Infinity) => raycastDeckPlankY(verts, inds, x, z, fallback, maxY);

  if (isBarque) {
    // Harbor Barque (10.6 x 3.3 m): captain stands atop open quarterdeck (never buried under deck.quarter.planks),
    // merchant on port fore-waist clear of midships mast/cargo/lateen sail, and bow hand clear of hatch & bitts.
    const captX = -0.22, captZ = 3.85;
    recordStation('captain', 'captain', 'helm', [captX, deckYAt(captX, captZ, sternDeckY), captZ], Math.PI - 0.14, 0);

    const merchX = -0.55, merchZ = -1.25;
    recordStation('merchant', 'merchant', 'merchant', [merchX, deckYAt(merchX, merchZ, waistDeckY, waistDeckY + 0.30), merchZ], 2.35, 0);

    const lookX = -0.26, lookZ = -4.12;
    recordStation('crew:0', 'crew', 'idle', [lookX, deckYAt(lookX, lookZ, foreDeckY, foreDeckY + 0.30), lookZ], Math.PI - 0.08, 0);
    return deckStations;
  }

  if (isCaravel) {
    // Lateen Caravel (16.2 x 4.9 m): captain & pilot stand atop open quarterdeck (clear of mizzen mast & +X sails),
    // merchant on port waist clear of starboard stairs & cargo, bow lookout clear of hatch & fore bitts.
    const captX = -0.45, captZ = 3.45;
    recordStation('captain', 'captain', 'brace', [captX, deckYAt(captX, captZ, sternDeckY), captZ], 2.82, 0);

    const helmX = -0.48, helmZ = 4.18;
    recordStation('crew:0', 'pilot', 'helm', [helmX, deckYAt(helmX, helmZ, sternDeckY), helmZ], Math.PI - 0.12, 0);

    const merchX = -0.62, merchZ = 0.85;
    recordStation('merchant', 'merchant', 'merchant', [merchX, deckYAt(merchX, merchZ, waistDeckY, waistDeckY + 0.30), merchZ], 2.35, 0);

    const lookX = -0.36, lookZ = -4.15;
    recordStation('crew:1', 'crew', 'idle', [lookX, deckYAt(lookX, lookZ, foreDeckY, foreDeckY + 0.30), lookZ], Math.PI - 0.08, 0);
    return deckStations;
  }

  // Cog (pinta: Arch 0, 1) & Carrack (santa-maria: Arch 2, 3): every station raycasted onto its exact open deck,
  // stepped cleanly outboard of hatches/coamings, forecastle/quarterdeck bulkheads, stairs, and masts.
  const captX = 0.42, captZ = isLarge ? 3.05 : 3.35;
  recordStation('captain', 'captain', 'brace', [captX, deckYAt(captX, captZ, sternDeckY), captZ], 2.82, 0);

  const helmX = isLarge ? -0.35 : -0.28, helmZ = isLarge ? 3.92 : 4.25;
  recordStation('crew:0', 'pilot', 'helm', [helmX, deckYAt(helmX, helmZ, sternDeckY), helmZ], Math.PI - 0.12, 0);

  const merchX = isLarge ? 0.92 : 0.88;
  const merchZ = isLarge ? -1.10 : -1.15;
  recordStation('merchant', 'merchant', 'merchant', [merchX, deckYAt(merchX, merchZ, waistDeckY, waistDeckY + 0.30), merchZ], 2.35, 0);

  const lookX = isLarge ? 0.36 : 0.39, lookZ = isLarge ? -4.55 : -4.40;
  recordStation('crew:1', 'crew', 'idle', [lookX, deckYAt(lookX, lookZ, foreDeckY), lookZ], Math.PI - 0.08, 0);

  if (isMedium || isLarge) {
    const bosunX = isLarge ? -0.95 : -0.92;
    const bosunZ = isLarge ? -1.90 : -1.95;
    recordStation('crew:2', 'crew', 'brace', [bosunX, deckYAt(bosunX, bosunZ, waistDeckY, waistDeckY + 0.30), bosunZ], 0.78, 0);
  }

  if (isLarge) {
    const aftWaistX = -0.78, aftWaistZ = 0.72;
    recordStation('crew:3', 'crew', 'brace', [aftWaistX, deckYAt(aftWaistX, aftWaistZ, waistDeckY, waistDeckY + 0.30), aftWaistZ], 2.55, 0);

    // Poop deck hand stands squarely atop `deck.poop.planks` (z in [4.59, 6.00]), clear of poop stairs and mizzen mast.
    const poopHandX = -0.52, poopHandZ = 5.15;
    recordStation('crew:4', 'crew', 'idle', [poopHandX, deckYAt(poopHandX, poopHandZ, sternDeckY), poopHandZ], Math.PI - 0.25, 0);
  }
  return deckStations;
}

// Resolves each triangle to its innermost leaf group index, drops unwanted groups, compacts
// vertices/indices, and emits non-overlapping contiguous group ranges for fracture/collider/assembly.
function filterAndCompactMesh(vertices, indices, groups, dropRegex = null) {
  const triCount = Math.floor(indices.length / 3);
  const validGroups = groups.map((g, idx) => ({
    idx,
    id: String(g.id ?? 'hull'),
    nodeId: String(g.nodeId ?? 'hull'),
    motion: g.motion ?? null,
    first: Math.max(0, g.firstVertex ?? 0),
    count: Math.max(0, g.vertexCount ?? 0),
  })).filter((g) => g.count > 0);
  // Smallest-span group wins per triangle (same rule as part-assembly.js & ship-fracture.js).
  validGroups.sort((a, b) => b.count - a.count || a.idx - b.idx);
  const triGroup = new Int32Array(triCount).fill(-1);
  for (let i = 0; i < validGroups.length; i++) {
    const g = validGroups[i];
    const t0 = Math.floor(g.first / 3);
    const t1 = Math.min(triCount, Math.floor((g.first + g.count) / 3));
    if (t1 > t0) triGroup.fill(i, t0, t1);
  }

  // Group kept triangles by leaf group so contiguous group ranges stay clean without splitting into hundreds of slices.
  const buckets = new Map();
  for (let t = 0; t < triCount; t++) {
    const gi = triGroup[t];
    const g = gi >= 0 ? validGroups[gi] : { id: 'hull.outer', nodeId: 'hull', motion: null };
    if (dropRegex && dropRegex.test(g.id)) continue;
    const i0 = indices[t * 3], i1 = indices[t * 3 + 1], i2 = indices[t * 3 + 2];
    const a0 = i0 * 9, a1 = i1 * 9, a2 = i2 * 9;
    // Skip zero-area / collapsed triangles (from invisible parts in applyToVertices)
    const d01 = Math.hypot(vertices[a1] - vertices[a0], vertices[a1 + 1] - vertices[a0 + 1], vertices[a1 + 2] - vertices[a0 + 2]);
    const d02 = Math.hypot(vertices[a2] - vertices[a0], vertices[a2 + 1] - vertices[a0 + 1], vertices[a2 + 2] - vertices[a0 + 2]);
    if (d01 < 1e-5 || d02 < 1e-5) continue;
    let list = buckets.get(g.id);
    if (!list) {
      list = { meta: g, tris: [] };
      buckets.set(g.id, list);
    }
    list.tris.push(i0, i1, i2);
  }

  const oldToNew = new Int32Array(Math.floor(vertices.length / 9)).fill(-1);
  const newVerts = [];
  const newInds = [];
  const newGroups = [];
  let nextV = 0;
  for (const { meta, tris } of buckets.values()) {
    const firstVertex = newInds.length;
    for (let k = 0; k < tris.length; k++) {
      const oldIdx = tris[k];
      let mapped = oldToNew[oldIdx];
      if (mapped < 0) {
        mapped = nextV++;
        oldToNew[oldIdx] = mapped;
        const at = oldIdx * 9;
        for (let f = 0; f < 9; f++) newVerts.push(vertices[at + f]);
      }
      newInds.push(mapped);
    }
    newGroups.push({
      id: meta.id,
      nodeId: meta.nodeId,
      firstVertex,
      vertexCount: newInds.length - firstVertex,
      ...(meta.motion ? { motion: meta.motion } : {}),
    });
  }
  return {
    vertices: new Float32Array(newVerts),
    indices: new Uint32Array(newInds),
    groups: newGroups,
  };
}

function groupDesignBounds(vertices, indices, group) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const end = Math.min(indices.length, group.firstVertex + group.vertexCount);
  for (let i = group.firstVertex; i < end; i++) {
    const at = indices[i] * 9;
    for (let c = 0; c < 3; c++) {
      const v = vertices[at + c];
      if (v < min[c]) min[c] = v;
      if (v > max[c]) max[c] = v;
    }
  }
  return { min, max };
}

// Computes lusoria active oar pivot locks (up to 24 design coords: [px, py, pz, side]) for WGSL animation.
function buildBargeOarPivots(scaleSpec) {
  const pivots = new Float32Array(24 * 4);
  const d = rowingDesign('lusoria');
  const s4 = ARCHETYPE_SPECS[4];
  const model4 = getShipModel(s4.modelId);
  const ds4 = archetypeDesignScale(s4, model4);
  const crutchLiftDesign = BARGE_CRUTCH_LIFT_METRES / (ds4[1] || 1);
  for (const s of d.stations) {
    const idx = s.index | 0;
    if (idx < 0 || idx >= 24) continue;
    const rawPz = s.pivot[2] + BARGE_PIVOT_AFT_SHIFT_M / (ds4[2] || 1);
    const railY = rowingHullDeck('lusoria', rawPz);
    const px = s.side * rowingHullWidth('lusoria', rawPz, railY);
    const pz = warpSectionZ(rawPz, scaleSpec.waistWarpK);
    pivots[idx * 4 + 0] = px;
    pivots[idx * 4 + 1] = railY + 0.065 / d.frame.verticalScale + crutchLiftDesign + BARGE_Y_LIFT;
    pivots[idx * 4 + 2] = pz;
    pivots[idx * 4 + 3] = s.side;
  }
  return pivots;
}

let cachedBargeOarPivots = null;
export function bargeOarPivotsForWGSL() {
  if (cachedBargeOarPivots) return cachedBargeOarPivots;
  const s4 = ARCHETYPE_SPECS[4];
  const spec = computeArchetypeScaleSpec({ modelId: s4.modelId, length: s4.length, beam: s4.beam });
  cachedBargeOarPivots = buildBargeOarPivots(spec);
  return cachedBargeOarPivots;
}

// A material's mean linear albedo, for the far body's vertex colours and the splat (scripts/prepare-ship-continuum.mjs).
export function tradeMaterialLinearColor(matId) {
  const m = Math.floor(matId);
  if (m === 9 || m === 13) return [0.82, 0.75, 0.62]; // Baltic canvas
  if (m === 16 || m === 15 || m === 6) return [0.34, 0.25, 0.16]; // decks / spars / oars
  if (m === 2 || m === 12 || m === 19) return [0.36, 0.28, 0.18]; // cordage
  if (m === 3 || m === 4 || m === 8 || m === 11) return [0.16, 0.15, 0.15]; // ironwork / gunwales
  if (m === 29 || m === 30) return [0.84, 0.70, 0.64]; // bunting: a white field and its crimson, as most crowns here fly
  return [0.27, 0.18, 0.11]; // oak hull & castles
}

// Where a vertex of archetype `archIndex` stands in a pose, in design units: the same motion the GPU gives it (the
// DRAPED kind's oar, helm, brail and colours, js/wgsl/ship-kinds.js, and a damaged vessel's rest pose pass), for the continuum's bake to measure each
// cluster's error and bound in every pose a vessel takes. `time` stands for the frame clock (F.camPos.w).
export function poseTradeVesselPoint(archIndex, position, normal, material, uv, { time = 0, phase = 0, motion = 0, furl = 0, wind = 0, seed = 0 } = {}) {
  let [px, py, pz] = position;
  let [nx, ny, nz] = normal;
  const mInt = Math.floor(Math.max(0, material));
  const oarCode = Math.round((material - 16) * 64);
  if (material > 5.5 && mInt === 16 && oarCode >= 1 && archIndex === 4) {
    const station = Math.min(23, oarCode - 1);
    const pivots = bargeOarPivotsForWGSL();
    const pivot = [pivots[station * 4], pivots[station * 4 + 1], pivots[station * 4 + 2]], side = pivots[station * 4 + 3];
    const cyc = motion > 0.035 ? time * 2.15 + phase + (station >> 1) * 0.16 : Math.PI;
    const sweep = Math.sin(cyc) * 0.30, dip = -Math.cos(cyc) * 0.12;
    const scale = getTradeVesselArchetypeLite(4).designScale;
    let d = [px - pivot[0], py - pivot[1], pz - pivot[2]], n = [nx, ny, nz];
    const shaft = [side / scale[0], BARGE_OAR_SLOPE_M / scale[1], 0], shaftLength = Math.hypot(...shaft);
    const u = shaft.map((v) => v / shaftLength);
    const feather = Math.max(0, -Math.cos(cyc)) * 0.65;
    const turn = (v, c, s) => {
      const along = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
      const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      return [0, 1, 2].map((k) => u[k] * along + (v[k] - u[k] * along) * c + cross[k] * s);
    };
    if (feather > 0.001) { const c = Math.cos(feather), s = Math.sin(feather) * side; d = turn(d, c, s); n = turn(n, c, s); }
    const cy = Math.cos(sweep * side), sy = Math.sin(sweep * side), cr = Math.cos(dip * side), sr = Math.sin(dip * side);
    const swing = (v) => { const y = [v[0] * cy - v[2] * sy, v[1], v[0] * sy + v[2] * cy]; return [y[0] * cr - y[1] * sr, y[0] * sr + y[1] * cr, y[2]]; };
    const pd = swing(d);
    [px, py, pz] = [pivot[0] + pd[0], pivot[1] + pd[1], pivot[2] + pd[2]];
    [nx, ny, nz] = swing(n);
  } else if (mInt === 28 && motion > 0.05 && (archIndex === 4 || archIndex === 6)) {
    px += Math.sin(time * 1.45 + phase) * 0.075 * Math.min(motion, 1.4);
  }
  const f = Math.min(1, Math.max(0, furl));
  if (f > 0.002 && archIndex !== 1 && archIndex !== 3 && archIndex !== 4 && (mInt === 9 || mInt === 13 || mInt === 19)) {
    const code = Math.min(15, Math.round(Math.max(0, (material - Math.floor(material)) * 64)));
    const rec = getTradeVesselArchetypeLite(archIndex).sailBrailSpecs?.[code];
    if (rec) {
      const nLength = Math.max(Math.hypot(nx, ny, nz), 1e-5);
      const u = Math.min(1, Math.max(0, uv[0])), v = Math.min(1, Math.max(0, uv[1]));
      const gate = Math.min(1, Math.max(0, v * 20));
      const blend = (a, b, t) => a + (b - a) * t;
      const unit = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
      let fold;
      if (rec.isLateen) {
        const brail = Math.min(1, Math.max(0, u + v * 0.34)), sag = (0.045 + 0.085 * Math.sin(brail * Math.PI)) * v;
        const yard = [0, 1, 2].map((k) => blend(rec.peak[k], rec.tack[k], brail) - (k === 1 ? sag : 0));
        const w = f * 0.96 * gate;
        [px, py, pz] = [blend(px, yard[0], w), blend(py, yard[1], w), blend(pz, yard[2], w)];
        fold = unit(0.88, -0.36 * v - 0.08, 0.22 * Math.sin(u * 12.566));
      } else {
        const drop = (0.055 + 0.115 * Math.sin(u * Math.PI)) * v;
        const targetY = Math.min(rec.yardY, rec.yardY - drop), targetZ = rec.yardZ - (0.04 + 0.075 * Math.sin(u * Math.PI)) * v;
        py = blend(py, targetY, f * 0.96 * gate);
        pz = blend(pz, targetZ, f * 0.92 * gate);
        px *= 1 - 0.16 * f * v;
        fold = unit((u - 0.5) * 0.25, -0.48 * v, -0.86);
      }
      const bent = unit(...[nx, ny, nz].map((c, k) => blend(c / nLength, fold[k], f * 0.52 * gate)));
      [nx, ny, nz] = bent.map((c) => c * nLength);
    }
  }
  if (mInt === 29 || mInt === 30) {
    // Her colours flown (js/wgsl/ship-kinds.js shipDrapedColours): `wind` the frame's wind speed, `seed` her record's.
    const scale = getTradeVesselArchetypeLite(archIndex).designScale;
    const beat = time * (3.2 + 0.38 * Math.min(22, Math.max(1.5, wind))) + ((seed >>> 0) & 1023) * 0.37;
    const u = Math.min(1, Math.max(0, uv[0])), v = Math.min(1, Math.max(0, uv[1])), wave = beat - u * 6.8 + v * 0.9;
    px += (Math.sin(wave) + 0.38 * Math.sin(wave * 2.3 + 1.1)) * (0.06 + 0.16 * u * u) * Math.max(0.85, scale[0]) / scale[0];
    const face = nx >= 0 ? 1 : -1, tilt = -Math.cos(wave) * 0.272 * u, l = Math.hypot(1, 0.12, tilt);
    [nx, ny, nz] = [face / l, (0.12 * face) / l, (tilt * face) / l];
  }
  return { position: [px, py, pz], normal: [nx, ny, nz] };
}

function recomputeClothNormalsInPlace(verts, inds, matFloorSet) {
  const vCount = Math.floor(verts.length / 9);
  const accX = new Float64Array(vCount);
  const accY = new Float64Array(vCount);
  const accZ = new Float64Array(vCount);
  const touched = new Uint8Array(vCount);
  for (let i = 0; i + 2 < inds.length; i += 3) {
    const i0 = inds[i], i1 = inds[i + 1], i2 = inds[i + 2];
    if (i0 === i1 || i1 === i2 || i0 === i2) continue;
    const m0 = Math.floor(verts[i0 * 9 + 6]);
    if (!matFloorSet.has(m0)) continue;
    if (Math.floor(verts[i1 * 9 + 6]) !== m0 || Math.floor(verts[i2 * 9 + 6]) !== m0) continue;
    const ax = verts[i0 * 9], ay = verts[i0 * 9 + 1], az = verts[i0 * 9 + 2];
    const bx = verts[i1 * 9], by = verts[i1 * 9 + 1], bz = verts[i1 * 9 + 2];
    const cx = verts[i2 * 9], cy = verts[i2 * 9 + 1], cz = verts[i2 * 9 + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const origDot = nx * (verts[i0 * 9 + 3] + verts[i1 * 9 + 3] + verts[i2 * 9 + 3])
      + ny * (verts[i0 * 9 + 4] + verts[i1 * 9 + 4] + verts[i2 * 9 + 4])
      + nz * (verts[i0 * 9 + 5] + verts[i1 * 9 + 5] + verts[i2 * 9 + 5]);
    if (origDot < 0) { nx = -nx; ny = -ny; nz = -nz; }
    accX[i0] += nx; accY[i0] += ny; accZ[i0] += nz; touched[i0] = 1;
    accX[i1] += nx; accY[i1] += ny; accZ[i1] += nz; touched[i1] = 1;
    accX[i2] += nx; accY[i2] += ny; accZ[i2] += nz; touched[i2] = 1;
  }
  for (let v = 0; v < vCount; v++) {
    if (!touched[v]) continue;
    const len = Math.hypot(accX[v], accY[v], accZ[v]);
    if (len > 1e-8) {
      const o = v * 9;
      const prevLen = Math.hypot(verts[o + 3], verts[o + 4], verts[o + 5]) || 1;
      verts[o + 3] = (accX[v] / len) * prevLen;
      verts[o + 4] = (accY[v] / len) * prevLen;
      verts[o + 5] = (accZ[v] / len) * prevLen;
    }
  }
}

function appendNeutralBargeSweepOars(verts, inds, groups, designScale) {
  const d = rowingDesign('lusoria');
  const pivots = bargeOarPivotsForWGSL();
  const sx = designScale[0] || 1, sy = designScale[1] || 1;
  for (const st of d.stations) {
    const pairIdx = st.index >> 1;
    if (!ACTIVE_BARGE_OAR_PAIRS.has(pairIdx)) continue;
    const stIdx = st.index | 0;
    const px = pivots[stIdx * 4 + 0];
    const py = pivots[stIdx * 4 + 1];
    const pz = pivots[stIdx * 4 + 2];
    const side = pivots[stIdx * 4 + 3] || st.side;
    // Station + 1, so plain material 16 (the rubrails) is never taken for an oar.
    const matId = 16 + (stIdx + 1) / 64;
    const startIdx = inds.length;

    // Exact 3D collinear sweep ray through pivot (px, py, pz) at physical slope m = BARGE_OAR_SLOPE_M (-0.34): 0.000 mm kink.
    const ptOnRay = (rMetres) => [
      px + side * (rMetres / sx),
      py + (rMetres * BARGE_OAR_SLOPE_M) / sy,
      pz,
    ];
    const tipIn = ptOnRay(-BARGE_INBOARD_LEVER_METRES);
    const collarIn = ptOnRay(-0.065);
    const collarOut = ptOnRay(0.085);
    const neckEnd = ptOnRay(1.88);
    const bladeTip = ptOnRay(2.68);

    // Ergonomic tapered wooden loom, leather tholepin collar seated on (px,py,pz), and straight outboard sweep shaft
    appendTaperedCylinder(verts, inds, tipIn, collarIn, 0.025, 0.021, 8, matId, 0);
    appendTaperedCylinder(verts, inds, collarIn, collarOut, 0.036, 0.035, 8, matId, 0);
    appendTaperedCylinder(verts, inds, collarOut, neckEnd, 0.031, 0.023, 8, matId, 0);

    // Closed 6-face 3D tapered wooden river-sweep blade (perpendicular athwartships at Z === pz, dipping into water)
    const axX = bladeTip[0] - neckEnd[0], axY = bladeTip[1] - neckEnd[1];
    const axLen = Math.hypot(axX, axY) || 1;
    const nX = -axY / axLen * side, nY = axX / axLen * side;
    const halfThk = 0.010;
    const halfWRoot = 0.052, halfWTip = 0.082;
    const mkCorner = (base, hw, sZ, sN) => [
      base[0] + nX * halfThk * sN,
      base[1] + nY * halfThk * sN,
      base[2] + hw * sZ,
    ];
    const f0 = mkCorner(neckEnd, halfWRoot, -1, 1);
    const f1 = mkCorner(bladeTip, halfWTip, -1, 1);
    const f2 = mkCorner(bladeTip, halfWTip, 1, 1);
    const f3 = mkCorner(neckEnd, halfWRoot, 1, 1);
    const b0 = mkCorner(neckEnd, halfWRoot, -1, -1);
    const b1 = mkCorner(bladeTip, halfWTip, -1, -1);
    const b2 = mkCorner(bladeTip, halfWTip, 1, -1);
    const b3 = mkCorner(neckEnd, halfWRoot, 1, -1);
    pushQuad9(verts, inds, f0, f1, f2, f3, matId);
    pushQuad9(verts, inds, b3, b2, b1, b0, matId);
    pushQuad9(verts, inds, f0, b0, b1, f1, matId);
    pushQuad9(verts, inds, f1, b1, b2, f2, matId);
    pushQuad9(verts, inds, f2, b2, b3, f3, matId);
    pushQuad9(verts, inds, f3, b3, b0, f0, matId);

    if (inds.length > startIdx) {
      groups.push({
        id: `rowing.propulsor.${st.id}`,
        nodeId: `rowing.${st.id}`,
        firstVertex: startIdx,
        vertexCount: inds.length - startIdx,
        motion: { type: 'rowing-blade', stationId: st.id },
      });
    }
  }
}

function appendBargeSteeringSweep(verts, inds, groups) {
  // Aft starboard quarter oak crutch block + twin hardwood tholepins mounted on top of the gunwale (z = 4.86)
  const zCrutch = 4.86;
  const railY = rowingHullDeck('lusoria', zCrutch);
  const railX = rowingHullWidth('lusoria', zCrutch, railY);
  const pCrutch = [railX + 0.025, railY + 0.145, zCrutch];

  const crutchStart = inds.length;
  appendRoundedBox9(verts, inds, railX - 0.015, railY + 0.042, zCrutch, 0.052, 0.052, 0.095, 1, 0.02, false);
  for (const zSign of [-1, 1]) {
    appendTaperedCylinder(
      verts, inds,
      [railX + 0.015, railY + 0.065, zCrutch + zSign * 0.054],
      [railX + 0.015, railY + 0.185, zCrutch + zSign * 0.054],
      0.015, 0.013, 6, 17, 0,
    );
  }
  if (inds.length > crutchStart) {
    groups.push({
      id: 'hull.steering-crutch',
      nodeId: 'hull',
      firstVertex: crutchStart,
      vertexCount: inds.length - crutchStart,
    });
  }

  // Straight collinear stern steering sweep (matId = 28) resting OVER the starboard gunwale crutch (strictly > railY)
  const sweepStart = inds.length;
  const dX = 0.22, dY = -0.82, dZ = 0.72;
  const sweepPt = (t) => [pCrutch[0] + dX * t, pCrutch[1] + dY * t, pCrutch[2] + dZ * t];
  const loomHead = sweepPt(-0.44);
  const collarIn = sweepPt(-0.08);
  const collarOut = sweepPt(0.10);
  const neckEnd = sweepPt(0.68);
  const bladeTip = sweepPt(0.98);

  appendTaperedCylinder(verts, inds, loomHead, collarIn, 0.026, 0.030, 8, 28, 0);
  appendTaperedCylinder(verts, inds, collarIn, collarOut, 0.038, 0.037, 8, 28, 0);
  appendTaperedCylinder(verts, inds, collarOut, neckEnd, 0.032, 0.025, 8, 28, 0);
  // Mortised athwartships hardwood tiller bar extending inboard from loomHead to pilot station
  appendTaperedCylinder(verts, inds, loomHead, [0.20, loomHead[1] - 0.015, loomHead[2] - 0.06], 0.020, 0.017, 7, 28, 0);

  // Closed 6-face 3D tapered wooden steering blade aligned fore-and-aft in the river wake
  const halfThk = 0.012;
  const halfWRoot = 0.056, halfWTip = 0.095;
  const mkBlade = (base, hw, sChord, sSide) => [
    base[0] + halfThk * sSide,
    base[1] + hw * 0.62 * sChord,
    base[2] + hw * 0.78 * sChord,
  ];
  const f0 = mkBlade(neckEnd, halfWRoot, -1, 1);
  const f1 = mkBlade(bladeTip, halfWTip, -1, 1);
  const f2 = mkBlade(bladeTip, halfWTip, 1, 1);
  const f3 = mkBlade(neckEnd, halfWRoot, 1, 1);
  const b0 = mkBlade(neckEnd, halfWRoot, -1, -1);
  const b1 = mkBlade(bladeTip, halfWTip, -1, -1);
  const b2 = mkBlade(bladeTip, halfWTip, 1, -1);
  const b3 = mkBlade(neckEnd, halfWRoot, 1, -1);
  pushQuad9(verts, inds, f0, f1, f2, f3, 28);
  pushQuad9(verts, inds, b3, b2, b1, b0, 28);
  pushQuad9(verts, inds, f0, b0, b1, f1, 28);
  pushQuad9(verts, inds, f1, b1, b2, f2, 28);
  pushQuad9(verts, inds, f2, b2, b3, f3, 28);
  pushQuad9(verts, inds, f3, b3, b0, f0, 28);

  if (inds.length > sweepStart) {
    groups.push({
      id: 'helm.steering-oar',
      nodeId: 'helm.rudder',
      firstVertex: sweepStart,
      vertexCount: inds.length - sweepStart,
    });
  }
}

function collectGroupUniqueVerts(inds, group) {
  const set = new Set();
  const end = Math.min(inds.length, group.firstVertex + group.vertexCount);
  for (let i = group.firstVertex; i < end; i++) set.add(inds[i]);
  return set;
}

function measureYardEndpoints(verts, inds, yg) {
  const bounds = groupDesignBounds(verts, inds, yg);
  if (!Number.isFinite(bounds.min[0])) return null;
  const spanX = bounds.max[0] - bounds.min[0];
  const spanZ = bounds.max[2] - bounds.min[2];
  const uniq = collectGroupUniqueVerts(inds, yg);
  if (spanX >= spanZ) {
    let y0 = 0, z0 = 0, n0 = 0, y1 = 0, z1 = 0, n1 = 0;
    const tol = Math.max(0.08, spanX * 0.06);
    for (const vi of uniq) {
      const x = verts[vi * 9], y = verts[vi * 9 + 1], z = verts[vi * 9 + 2];
      if (x <= bounds.min[0] + tol) { y0 += y; z0 += z; n0++; }
      if (x >= bounds.max[0] - tol) { y1 += y; z1 += z; n1++; }
    }
    const cy = (bounds.min[1] + bounds.max[1]) * 0.5;
    const cz = (bounds.min[2] + bounds.max[2]) * 0.5;
    return {
      isLateen: false,
      p0: [bounds.min[0], n0 ? y0 / n0 : cy, n0 ? z0 / n0 : cz],
      p1: [bounds.max[0], n1 ? y1 / n1 : cy, n1 ? z1 / n1 : cz],
      cy,
      cz,
    };
  }
  let x0 = 0, y0 = 0, n0 = 0, x1 = 0, y1 = 0, n1 = 0;
  const tol = Math.max(0.10, spanZ * 0.05);
  for (const vi of uniq) {
    const x = verts[vi * 9], y = verts[vi * 9 + 1], z = verts[vi * 9 + 2];
    if (z <= bounds.min[2] + tol) { x0 += x; y0 += y; n0++; }
    if (z >= bounds.max[2] - tol) { x1 += x; y1 += y; n1++; }
  }
  const cx = (bounds.min[0] + bounds.max[0]) * 0.5;
  const cy = (bounds.min[1] + bounds.max[1]) * 0.5;
  const cz = (bounds.min[2] + bounds.max[2]) * 0.5;
  return {
    isLateen: true,
    p0: [n0 ? x0 / n0 : cx, n0 ? y0 / n0 : bounds.min[1], bounds.min[2]],
    p1: [n1 ? x1 / n1 : cx, n1 ? y1 / n1 : bounds.max[1], bounds.max[2]],
    cy,
    cz,
  };
}

function poseArchetypeSailsAndRig(warpedVerts, strippedInds, strippedGroups, spec, scaleSpec = null) {
  const vCount = Math.floor(warpedVerts.length / 9);
  const mastCenterZ = (mastId) => {
    const mg = strippedGroups.find((g) => g.id === `mast.${mastId}`);
    if (!mg) return 0;
    const mb = groupDesignBounds(warpedVerts, strippedInds, mg);
    return Number.isFinite(mb.min[2]) ? (mb.min[2] + mb.max[2]) * 0.5 : 0;
  };

  // Harbor Barque (Arch 6): undo double vertical compression (`archetypeDesignScale` already applies `hullYRatio`,
  // while `part-assembly` applied `rigHeightScale=0.633` a second time on top of Niña's smaller middle mast),
  // step single mainmast forward to midships balance, and restore authentic single-mast lateen proportions (~8 m mast, ~35 m² sail).
  if (spec.index === 6) {
    const zMastOrig = mastCenterZ('main') || 1.95;
    const deckRefY = scaleSpec?.deckRefY ?? 0.82;
    const dZ = -2.10;
    const mastScaleY = 1.98;
    const sailScaleY = 2.08;
    const sailScaleZ = 1.58;
    const sailFootRefY = 1.38;

    const mastVerts = new Set();
    for (const g of strippedGroups) {
      if (g.id === 'mast.main' || g.id === 'mast.main.cut') {
        for (const vi of collectGroupUniqueVerts(strippedInds, g)) mastVerts.add(vi);
      }
    }
    for (const vi of mastVerts) {
      const o = vi * 9;
      if (warpedVerts[o + 1] > deckRefY) {
        warpedVerts[o + 1] = deckRefY + (warpedVerts[o + 1] - deckRefY) * mastScaleY;
      }
      warpedVerts[o + 2] += dZ;
    }

    const sailRigVerts = new Set();
    for (const g of strippedGroups) {
      if (g.id === 'yard.main' || g.id === 'sail.main.canvas' || g.id === 'sail.main.edge') {
        for (const vi of collectGroupUniqueVerts(strippedInds, g)) sailRigVerts.add(vi);
      }
    }
    for (const vi of sailRigVerts) {
      const o = vi * 9;
      warpedVerts[o + 1] = sailFootRefY + (warpedVerts[o + 1] - sailFootRefY) * sailScaleY;
      warpedVerts[o + 2] = (zMastOrig + dZ) + (warpedVerts[o + 2] - zMastOrig) * sailScaleZ;
    }
  }

  // 1. Square sails & stitched bolt-ropes (m == 9 & m == 19 on pinta / santa-maria, surfCode in {1, 2, 4, 5}):
  //    3D windward forward (-Z) aerodynamic belly + subtle upward foot roach while keeping v=0 on yard and clews pinned.
  if (!spec.furlSails && !spec.unmasted && (spec.modelId === 'pinta' || spec.modelId === 'santa-maria')) {
    const sqBounds = new Map();
    for (let v = 0; v < vCount; v++) {
      const m = warpedVerts[v * 9 + 6];
      const kind = Math.floor(m);
      if (kind !== 9 && kind !== 19) continue;
      const code = Math.round((m - kind) * 64);
      if (code === 3 || code <= 0) continue;
      const y = warpedVerts[v * 9 + 1];
      let b = sqBounds.get(code);
      if (!b) { b = { minY: Infinity, maxY: -Infinity }; sqBounds.set(code, b); }
      if (y < b.minY) b.minY = y;
      if (y > b.maxY) b.maxY = y;
    }
    for (let v = 0; v < vCount; v++) {
      const o = v * 9;
      const m = warpedVerts[o + 6];
      const kind = Math.floor(m);
      if (kind !== 9 && kind !== 19) continue;
      const code = Math.round((m - kind) * 64);
      const b = sqBounds.get(code);
      if (!b) continue;
      const spanY = Math.max(0.6, b.maxY - b.minY);
      const belly = Math.max(0.42, Math.min(0.85, spanY * 0.135));
      const u = Math.max(0, Math.min(1, warpedVerts[o + 7]));
      const vv = Math.max(0, Math.min(1, warpedVerts[o + 8]));
      const sinU = Math.sin(Math.PI * u);
      const sinV = Math.sin(Math.PI * Math.pow(vv, 0.85));
      const dz = -belly * (sinV * (0.42 + 0.58 * sinU) + 0.28 * vv * vv * sinU) + (u - 0.5) * vv * 0.06;
      const dy = spanY * 0.032 * vv * vv * sinU;
      warpedVerts[o + 1] += dy;
      warpedVerts[o + 2] += dz;
    }
  }

  // 2. Lateen yards & lateen sails + bolt-ropes (Arch 0..3 mizzen-lateen & Arch 5..6 fore/main/mizzen):
  //    Lateral mast clearance (xOffset = +0.40 design) + 3D leeward aerodynamic belly so zero spars/sails slice masts at X = 0.
  const lateenConfigs = [];
  if (spec.modelId === 'pinta' || spec.modelId === 'santa-maria') {
    lateenConfigs.push({ yardId: 'yard.mizzen-lateen', code: 3, mastId: 'mizzen', belly: 0.54, xOff: 0.40 });
  } else if (spec.modelId === 'nina') {
    if (spec.index === 5 || spec.index === 8) {
      lateenConfigs.push(
        { yardId: 'yard.fore', code: 4, mastId: 'fore', belly: spec.index === 8 ? 0.88 : 0.82, xOff: 0.42 },
        { yardId: 'yard.main', code: 8, mastId: 'main', belly: spec.index === 8 ? 0.74 : 0.68, xOff: 0.40 },
        { yardId: 'yard.mizzen', code: 12, mastId: 'mizzen', belly: spec.index === 8 ? 0.56 : 0.50, xOff: 0.38 },
      );
    } else if (spec.index === 7) {
      // Two-masted Arab/Swahili baghlah dhow: towering fore-main settee + aft mizzen lateen.
      lateenConfigs.push(
        { yardId: 'yard.fore', code: 4, mastId: 'fore', belly: 0.90, xOff: 0.44 },
        { yardId: 'yard.main', code: 8, mastId: 'main', belly: 0.72, xOff: 0.40 },
      );
    } else if (spec.index === 6) {
      lateenConfigs.push({ yardId: 'yard.main', code: 8, mastId: 'main', belly: 0.70, xOff: 0.40 });
    }
  }

  for (const cfg of lateenConfigs) {
    const zMast = mastCenterZ(cfg.mastId);
    const yardShiftAtZ = (z) => cfg.xOff - 0.025 * (z - zMast);
    const yg = strippedGroups.find((g) => g.id === cfg.yardId);
    if (yg && yg.vertexCount > 0) {
      for (const vi of collectGroupUniqueVerts(strippedInds, yg)) {
        const z = warpedVerts[vi * 9 + 2];
        warpedVerts[vi * 9] += yardShiftAtZ(z);
      }
    }
    if (spec.furlSails || spec.unmasted) continue;

    let zPeak = zMast + 1.8, zTack = zMast - 1.8, nPeak = 0, nTack = 0;
    let yClew = 2.0, zClew = zMast + 2.2, nClew = 0;
    for (let v = 0; v < vCount; v++) {
      const o = v * 9;
      const m = warpedVerts[o + 6];
      const kind = Math.floor(m);
      if ((kind !== 13 && kind !== 19) || Math.round((m - kind) * 64) !== cfg.code) continue;
      const u = warpedVerts[o + 7], vv = warpedVerts[o + 8];
      if (u <= 0.03 && vv <= 0.03) { zPeak = (zPeak * nPeak + warpedVerts[o + 2]) / (nPeak + 1); nPeak++; }
      if (u >= 0.97 && vv <= 0.03) { zTack = (zTack * nTack + warpedVerts[o + 2]) / (nTack + 1); nTack++; }
      if (u <= 0.03 && vv >= 0.97) {
        yClew = (yClew * nClew + warpedVerts[o + 1]) / (nClew + 1);
        zClew = (zClew * nClew + warpedVerts[o + 2]) / (nClew + 1);
        nClew++;
      }
    }
    const xPeak = yardShiftAtZ(zPeak);
    const xTack = yardShiftAtZ(zTack);
    const xClew = cfg.xOff + 0.24;

    for (let v = 0; v < vCount; v++) {
      const o = v * 9;
      const m = warpedVerts[o + 6];
      const kind = Math.floor(m);
      if ((kind !== 13 && kind !== 19) || Math.round((m - kind) * 64) !== cfg.code) continue;
      const u = Math.max(0, Math.min(1, warpedVerts[o + 7]));
      const vv = Math.max(0, Math.min(1, warpedVerts[o + 8]));
      const w = Math.max(0, 1 - u - vv);
      const yardX = xPeak + (xTack - xPeak) * u;
      const footT = u < 0.999 ? Math.min(1, vv / Math.max(1e-4, 1 - u)) : 0;
      const xCloth = (1 - vv) * yardX + vv * xClew
        + cfg.belly * (6.2 * u * vv * w + 0.38 * Math.sin(Math.PI * vv) * (1 - u) + 0.32 * Math.sin(Math.PI * u) * footT);
      const tubeOff = kind === 19 ? Math.max(-0.018, Math.min(0.018, warpedVerts[o])) : 0;
      warpedVerts[o] = xCloth + tubeOff;
    }

    // Keep attached running halyard/tack/sheet endpoints connected to the laterally offset lateen spar & clew
    for (const rg of strippedGroups) {
      const isMizzenRun = (spec.modelId === 'pinta' || spec.modelId === 'santa-maria') && rg.id === 'rig.running';
      const isNinaRun = spec.modelId === 'nina' && /^rope\.\d+\.(?:halyard|tack|sheet)$/i.test(rg.id) && rg.nodeId === `mast.${cfg.mastId}`;
      if (!isMizzenRun && !isNinaRun) continue;
      for (const vi of collectGroupUniqueVerts(strippedInds, rg)) {
        const o = vi * 9;
        const x = warpedVerts[o], y = warpedVerts[o + 1], z = warpedVerts[o + 2];
        if (Math.abs(x) > 0.08) continue;
        if (isMizzenRun && z < zTack - 0.35) continue;
        if (Math.hypot(y - yClew, z - zClew) < 0.32) {
          warpedVerts[o] += xClew;
        } else if (y > 1.6 && z >= Math.min(zTack, zPeak) - 0.35 && z <= Math.max(zTack, zPeak) + 0.35) {
          warpedVerts[o] += yardShiftAtZ(z);
        }
      }
    }
  }

  if (!spec.furlSails && !spec.unmasted) {
    recomputeClothNormalsInPlace(warpedVerts, strippedInds, new Set([9, 13]));
  }
}

function appendHarborBarqueRigging(verts, inds, groups) {
  const mastGroup = groups.find((g) => g.id === 'mast.main');
  const yardGroup = groups.find((g) => g.id === 'yard.main');
  if (!mastGroup || !yardGroup) return;
  const mb = groupDesignBounds(verts, inds, mastGroup);
  const zMast = (mb.min[2] + mb.max[2]) * 0.5;
  const yHound = mb.min[1] + (mb.max[1] - mb.min[1]) * 0.86;
  const hound = [0, yHound, zMast - 0.04];

  // Probe stemhead & port/starboard gunwale sheer rails from actual hull geometry
  let zStem = -5.6, yStem = 1.25;
  let railY = 1.05, railHalfX = 1.48;
  for (let i = 0; i < verts.length; i += 9) {
    const m = Math.floor(verts[i + 6]);
    const x = verts[i], y = verts[i + 1], z = verts[i + 2];
    if ((m === 1 || m === 5 || m === 16 || m === 15) && Math.abs(x) < 0.25 && z < zStem && y > 0.65) {
      zStem = z;
      yStem = Math.max(yStem, y);
    }
    if ((m === 15 || m === 17 || m === 1) && Math.abs(z - zMast) < 0.55 && y > 0.80 && y < 1.65 && Math.abs(x) > 0.9) {
      railHalfX = Math.max(railHalfX, Math.abs(x) - 0.08);
      railY = Math.max(railY, Math.min(1.42, y));
    }
  }
  const stemAnchor = [0, Math.min(1.55, yStem - 0.05), Math.max(-6.15, zStem + 0.32)];

  let pTack = [0.45, 1.9, zMast - 2.4];
  let pSling = [0.40, 5.2, zMast + 0.2];
  let pClew = [0.64, 2.4, zMast + 2.6];
  const ye = measureYardEndpoints(verts, inds, yardGroup);
  if (ye) {
    pTack = ye.p0;
    pSling = [(ye.p0[0] + ye.p1[0]) * 0.5, (ye.p0[1] + ye.p1[1]) * 0.5, (ye.p0[2] + ye.p1[2]) * 0.5];
  }
  for (let i = 0; i < verts.length; i += 9) {
    const m = verts[i + 6];
    if (Math.floor(m) === 13 && Math.round((m - 13) * 64) === 8 && verts[i + 7] <= 0.03 && verts[i + 8] >= 0.97) {
      pClew = [verts[i], verts[i + 1], verts[i + 2]];
      break;
    }
  }

  const standStart = inds.length;
  appendTaperedCylinder(verts, inds, hound, stemAnchor, 0.020, 0.018, 6, 2, 0);
  appendTaperedCylinder(verts, inds, [0, yHound - 0.05, zMast - 0.04], [0, yHound + 0.05, zMast - 0.04], 0.095, 0.090, 8, 16, 0);
  for (const side of [-1, 1]) {
    for (const zOff of [-0.18, 0.36]) {
      const chX = side * railHalfX;
      const chZ = zMast + zOff;
      const upperDead = [chX * 0.94, railY + 0.26, chZ];
      const lowerDead = [chX, railY + 0.04, chZ];
      appendTaperedCylinder(verts, inds, [side * 0.06, yHound, zMast], upperDead, 0.015, 0.014, 6, 2, 0);
      appendTaperedCylinder(verts, inds, upperDead, lowerDead, 0.028, 0.028, 6, 16, 0);
    }
  }
  if (inds.length > standStart) {
    groups.push({ id: 'rig.standing.barque', nodeId: 'mast.main', firstVertex: standStart, vertexCount: inds.length - standStart });
  }

  const runStart = inds.length;
  appendTaperedCylinder(verts, inds, pTack, [0.06, 0.98, Math.max(stemAnchor[2] + 0.55, pTack[2] - 0.25)], 0.013, 0.012, 5, 12, 0);
  appendTaperedCylinder(verts, inds, pSling, [0.10, yHound + 0.08, zMast + 0.04], 0.014, 0.013, 5, 12, 0);
  appendTaperedCylinder(verts, inds, [0.08, yHound + 0.06, zMast + 0.06], [-0.18, 0.95, zMast + 0.18], 0.012, 0.012, 5, 12, 0);
  appendTaperedCylinder(verts, inds, pClew, [Math.min(railHalfX * 0.85, 1.15), 2.34, Math.min(4.8, pClew[2] + 0.55)], 0.013, 0.012, 5, 12, 0);
  if (inds.length > runStart) {
    groups.push({ id: 'rig.running.barque', nodeId: 'mast.main', firstVertex: runStart, vertexCount: inds.length - runStart });
  }
}

function measureArchetypeSailBrailSpecs(verts) {
  const byCode = new Map();
  const vCount = Math.floor(verts.length / 9);
  for (let i = 0; i < vCount; i++) {
    const o = i * 9;
    const m = verts[o + 6];
    const kind = Math.floor(m);
    if (kind !== 9 && kind !== 13) continue;
    const code = Math.min(15, Math.max(0, Math.round((m - kind) * 64)));
    let rec = byCode.get(code);
    if (!rec) {
      rec = {
        isLateen: kind === 13,
        minX: Infinity, maxX: -Infinity,
        minY: Infinity, maxY: -Infinity,
        minZ: Infinity, maxZ: -Infinity,
        yardYSum: 0, yardZSum: 0, yardN: 0,
        peakSum: [0, 0, 0], peakN: 0,
        tackSum: [0, 0, 0], tackN: 0,
        lugPeakSum: [0, 0, 0], lugPeakN: 0,
        lugTackSum: [0, 0, 0], lugTackN: 0,
      };
      byCode.set(code, rec);
    }
    const x = verts[o], y = verts[o + 1], z = verts[o + 2];
    const u = verts[o + 7], v = verts[o + 8];
    if (x < rec.minX) rec.minX = x;
    if (x > rec.maxX) rec.maxX = x;
    if (y < rec.minY) rec.minY = y;
    if (y > rec.maxY) rec.maxY = y;
    if (z < rec.minZ) rec.minZ = z;
    if (z > rec.maxZ) rec.maxZ = z;
    if (kind === 9) {
      if (v <= 0.025) {
        rec.yardYSum += y; rec.yardZSum += z; rec.yardN++;
        if (u >= 0.94) { rec.lugPeakSum[0] += x; rec.lugPeakSum[1] += y; rec.lugPeakSum[2] += z; rec.lugPeakN++; }
        if (u <= 0.06) { rec.lugTackSum[0] += x; rec.lugTackSum[1] += y; rec.lugTackSum[2] += z; rec.lugTackN++; }
      }
    } else {
      if (u <= 0.03 && v <= 0.03) { rec.peakSum[0] += x; rec.peakSum[1] += y; rec.peakSum[2] += z; rec.peakN++; }
      if (u >= 0.97 && v <= 0.03) { rec.tackSum[0] += x; rec.tackSum[1] += y; rec.tackSum[2] += z; rec.tackN++; }
    }
  }
  const out = {};
  for (const [code, r] of byCode.entries()) {
    const isForeAftLug = !r.isLateen && (r.maxZ - r.minZ) > (r.maxX - r.minX) * 1.15 && r.lugPeakN > 0 && r.lugTackN > 0;
    if (r.isLateen) {
      const peak = r.peakN ? r.peakSum.map((s) => s / r.peakN) : [0.35, r.maxY, 3.0];
      const tack = r.tackN ? r.tackSum.map((s) => s / r.tackN) : [0.45, r.minY, -1.0];
      out[code] = Object.freeze({ isLateen: true, peak: Object.freeze(peak), tack: Object.freeze(tack) });
    } else if (isForeAftLug) {
      // Fore-and-aft balanced Chinese junk lugsail: u=0 is throat (tack end of yard), u=1 is aft peak;
      // pass tack as a (u=0) and peak as b (u=1) so shipDrapedBrail mix(a, b, u) tracks the oblique yard 1:1.
      const throat = r.lugTackSum.map((s) => s / r.lugTackN);
      const peak = r.lugPeakSum.map((s) => s / r.lugPeakN);
      out[code] = Object.freeze({ isLateen: true, peak: Object.freeze(throat), tack: Object.freeze(peak) });
    } else {
      const yardY = r.yardN ? r.yardYSum / r.yardN : r.maxY;
      const yardZ = r.yardN ? r.yardZSum / r.yardN : 0;
      out[code] = Object.freeze({ isLateen: false, yardY, yardZ, footY: r.minY });
    }
  }
  return Object.freeze(out);
}

function buildArchetypeData(index) {
  const spec = ARCHETYPE_SPECS[index] ?? ARCHETYPE_SPECS[0];
  if (!sharedAssetCache) sharedAssetCache = createShipAssetCache();
  const base = sharedAssetCache.get(spec.modelId);
  const model = getShipModel(spec.modelId);
  const taxLength = effectiveTaxonomyLength(spec, model);
  const scaleSpec = computeArchetypeScaleSpec({ modelId: spec.modelId, length: taxLength, beam: spec.beam });
  const designScale0 = archetypeDesignScale(spec, model);

  let sourceVerts = base.vertices;
  if (!spec.furlSails && !spec.unmasted && (spec.modelId === 'asian-junk' || spec.modelId === 'arab-dhow' || spec.modelId === 'ottoman-xebec')) {
    const posed = new Float32Array(base.vertices);
    const poseFn = createAdditionalAssetPose(base);
    const isJunk = spec.modelId === 'asian-junk';
    const boatPose = isJunk
      ? { sailState: { windForward: 2.0, windSide: 4.8, set: [1, 1, 1], rig: [{ fill: 0.94, yaw: 0.34 }, { fill: 0.98, yaw: 0.42 }, { fill: 0.92, yaw: 0.28 }] }, rudder: 0, hatchesClosed: 1 }
      : { sailState: { windForward: 2.0, windSide: 4.6, tack: -1, set: [1, 1, 1], rig: [{ fill: 0.94, deployed: 1, side: 1, opening: 0.36 }, { fill: 0.94, deployed: 1, side: 1, opening: 0.34 }, { fill: 0.92, deployed: 1, side: 1, opening: 0.32 }] }, rudder: 0, hatchesClosed: 1 };
    poseFn(boatPose, 0, 5.2, posed);
    sourceVerts = posed;
  }

  let vertsArr = Array.from(sourceVerts);
  let indsArr = Array.from(base.indices);
  let groupsArr = base.groups.map((g) => ({ ...g }));

  // Anchored cogs/carracks replace spread square/lateen sails and running gear with furled linen bundles under each active yard.
  // River barges drop masts, standing/running rigging, unused benches, and all old galley oar geometry (rebuilt in neutral sweep=0 rest pose).
  let dropRegex = null;
  if (spec.index === 4) {
    dropRegex = /^(?:(?:mast|yard|sail|rig|lookout|flag|anchor)(?:\.|$)|hull\.mast-partner(?:\.|$)|helm\.steering-oar|rowing\.(?:station|propulsor)\.rower\.)/i;
    const d = rowingDesign('lusoria');
    const sxBase = d.runtime.beam / d.frame.beam;
    const floorLiftDesign = BARGE_FLOOR_LIFT_METRES / (designScale0[1] || 1);
    const benchLiftDesign = BARGE_BENCH_LIFT_METRES / (designScale0[1] || 1);
    const activeSeatZs = [...ACTIVE_BARGE_OAR_PAIRS].map((p) => d.stations[p * 2].seat[2]);

    // 1. Raise interior floorboards (+0.26 m hull metres) & clamp strictly inside hull.outer so tips never poke through stems
    const floorGroup = groupsArr.find((g) => g.id === 'deck.floorboards');
    if (floorGroup) {
      const wNewByVert = new Map();
      for (const vi of collectGroupUniqueVerts(indsArr, floorGroup)) {
        const o = vi * 9;
        const yOld = vertsArr[o + 1], z = vertsArr[o + 2];
        const yNew = yOld + floorLiftDesign;
        const wOld = Math.max(0.06, rowingHullWidth('lusoria', z, yOld) - d.shellThicknessMetres / sxBase);
        const wNew = Math.max(0.0, rowingHullWidth('lusoria', z, yNew) - d.shellThicknessMetres / sxBase - 0.012);
        vertsArr[o] *= (wNew / wOld);
        vertsArr[o + 1] = yNew;
        wNewByVert.set(vi, wNew);
      }
      const fEnd = Math.min(indsArr.length, floorGroup.firstVertex + floorGroup.vertexCount);
      for (let t = floorGroup.firstVertex; t + 2 < fEnd; t += 3) {
        const i0 = indsArr[t], i1 = indsArr[t + 1], i2 = indsArr[t + 2];
        if ((wNewByVert.get(i0) ?? 0) < 0.015 || (wNewByVert.get(i1) ?? 0) < 0.015 || (wNewByVert.get(i2) ?? 0) < 0.015) {
          indsArr[t] = indsArr[t + 1] = indsArr[t + 2] = 0;
        }
      }
    }

    // 1b. Drop coplanar stem centerline triangles in `hull.inner` where port & starboard inner() clamped to x === 0
    const innerGroup = groupsArr.find((g) => g.id === 'hull.inner');
    if (innerGroup) {
      const iEnd = Math.min(indsArr.length, innerGroup.firstVertex + innerGroup.vertexCount);
      for (let t = innerGroup.firstVertex; t + 2 < iEnd; t += 3) {
        const i0 = indsArr[t], i1 = indsArr[t + 1], i2 = indsArr[t + 2];
        if (Math.abs(vertsArr[i0 * 9]) < 0.004 && Math.abs(vertsArr[i1 * 9]) < 0.004 && Math.abs(vertsArr[i2 * 9]) < 0.004) {
          indsArr[t] = indsArr[t + 1] = indsArr[t + 2] = 0;
        }
      }
    }

    // 2. Filter `rowing.benches` so ONLY the 4 active wooden thwarts (#2, #5, #8, #11) remain; drop all 10 unused benches!
    const benchGroup = groupsArr.find((g) => g.id === 'rowing.benches');
    if (benchGroup) {
      const end = Math.min(indsArr.length, benchGroup.firstVertex + benchGroup.vertexCount);
      const keptBenchVerts = new Set();
      for (let t = benchGroup.firstVertex; t + 2 < end; t += 3) {
        const i0 = indsArr[t], i1 = indsArr[t + 1], i2 = indsArr[t + 2];
        const cz = (vertsArr[i0 * 9 + 2] + vertsArr[i1 * 9 + 2] + vertsArr[i2 * 9 + 2]) / 3;
        const cy = (vertsArr[i0 * 9 + 1] + vertsArr[i1 * 9 + 1] + vertsArr[i2 * 9 + 1]) / 3;
        const ny = (vertsArr[i0 * 9 + 4] + vertsArr[i1 * 9 + 4] + vertsArr[i2 * 9 + 4]) / 3;
        const isActiveBench = activeSeatZs.some((sz) => Math.abs(cz - sz) < 0.24);
        const isBottomLegCap = ny < -0.82 && cy < rowingDeck('lusoria', cz) + 0.08;
        if (!isActiveBench || isBottomLegCap) {
          indsArr[t] = indsArr[t + 1] = indsArr[t + 2] = 0;
        } else {
          keptBenchVerts.add(i0); keptBenchVerts.add(i1); keptBenchVerts.add(i2);
        }
      }
      for (const vi of keptBenchVerts) {
        const o = vi * 9;
        const yOld = vertsArr[o + 1], z = vertsArr[o + 2];
        const soleOrig = rowingDeck('lusoria', z);
        if (yOld > soleOrig + 0.10) {
          const yNew = yOld + benchLiftDesign;
          const wOld = Math.max(0.12, rowingHullWidth('lusoria', z, yOld) - d.shellThicknessMetres / sxBase);
          const wNew = Math.max(0.12, rowingHullWidth('lusoria', z, yNew) - d.shellThicknessMetres / sxBase);
          vertsArr[o] *= (wNew / wOld);
          vertsArr[o + 1] = yNew;
        } else {
          vertsArr[o + 1] = soleOrig + floorLiftDesign + 0.004;
        }
      }
    }

    // 3. Offset `deck.stores` (+0.012 m clear of raised floorboards), omitting bottom -y faces & bailer box under Bench #11
    const storesGroup = groupsArr.find((g) => g.id === 'deck.stores');
    if (storesGroup) {
      const end = Math.min(indsArr.length, storesGroup.firstVertex + storesGroup.vertexCount);
      const keptStoreVerts = new Set();
      for (let t = storesGroup.firstVertex; t + 2 < end; t += 3) {
        const i0 = indsArr[t], i1 = indsArr[t + 1], i2 = indsArr[t + 2];
        const cz = (vertsArr[i0 * 9 + 2] + vertsArr[i1 * 9 + 2] + vertsArr[i2 * 9 + 2]) / 3;
        const cy = (vertsArr[i0 * 9 + 1] + vertsArr[i1 * 9 + 1] + vertsArr[i2 * 9 + 1]) / 3;
        const ny = (vertsArr[i0 * 9 + 4] + vertsArr[i1 * 9 + 4] + vertsArr[i2 * 9 + 4]) / 3;
        const underBench11 = cz > 2.45 && cz < 3.05;
        const coplanarBottom = ny < -0.82 && cy < rowingDeck('lusoria', cz) + 0.05;
        if (underBench11 || coplanarBottom) {
          indsArr[t] = indsArr[t + 1] = indsArr[t + 2] = 0;
        } else {
          keptStoreVerts.add(i0); keptStoreVerts.add(i1); keptStoreVerts.add(i2);
        }
      }
      const storesLift = floorLiftDesign + 0.012 / (designScale0[1] || 1);
      for (const vi of keptStoreVerts) {
        vertsArr[vi * 9 + 1] += storesLift;
      }
    }
  } else if (spec.unmasted) {
    dropRegex = /^(?:mast|yard|sail|rig|lookout|flag)(?:\.|$)/i;
  } else if (spec.furlSails) {
    dropRegex = /^(?:sail\.(?!furled\.)|rig\.running(?:\.|$))/i;
  } else if (spec.index === 6) {
    // Harbor Barque: prune 3-mast caravel bowsprit overhang (z < -4.2), detached stay-attachments, 3-mast ropes,
    // and foremast crow's nest / masthead pennant (small single-mast coastal barques carry no fighting top).
    dropRegex = /^(?:rig\.stay-attachments|tackle\.|rope\.|lookout\.|rig\.pennant)/i;
    const bowGrp = groupsArr.find((g) => g.id === 'bow.structure');
    if (bowGrp) {
      const end = Math.min(indsArr.length, bowGrp.firstVertex + bowGrp.vertexCount);
      for (let t = bowGrp.firstVertex; t + 2 < end; t += 3) {
        const i0 = indsArr[t], i1 = indsArr[t + 1], i2 = indsArr[t + 2];
        const minZ = Math.min(vertsArr[i0 * 9 + 2], vertsArr[i1 * 9 + 2], vertsArr[i2 * 9 + 2]);
        if (minZ < -4.2) indsArr[t] = indsArr[t + 1] = indsArr[t + 2] = 0;
      }
    }
    const mainMastGrp = groupsArr.find((g) => g.id === 'mast.main');
    if (mainMastGrp) {
      const end = Math.min(indsArr.length, mainMastGrp.firstVertex + mainMastGrp.vertexCount);
      for (let t = mainMastGrp.firstVertex; t + 2 < end; t += 3) {
        const i0 = indsArr[t], i1 = indsArr[t + 1], i2 = indsArr[t + 2];
        const maxAbsX = Math.max(Math.abs(vertsArr[i0 * 9]), Math.abs(vertsArr[i1 * 9]), Math.abs(vertsArr[i2 * 9]));
        if (maxAbsX > 0.36) indsArr[t] = indsArr[t + 1] = indsArr[t + 2] = 0;
      }
    }
  }

  // Eliminate 0.000 mm coplanar stern z-fighting on Cog (pinta: Arch 0, 1) & Carrack (santa-maria: Arch 2, 3)
  if (spec.modelId === 'pinta' || spec.modelId === 'santa-maria') {
    for (const bulwarkId of ['bulwark.port', 'bulwark.starboard']) {
      const bg = groupsArr.find((g) => g.id === bulwarkId);
      if (!bg) continue;
      const bEnd = Math.min(indsArr.length, bg.firstVertex + bg.vertexCount);
      for (let t = bg.firstVertex; t + 2 < bEnd; t += 3) {
        const i0 = indsArr[t], i1 = indsArr[t + 1], i2 = indsArr[t + 2];
        const cz = (vertsArr[i0 * 9 + 2] + vertsArr[i1 * 9 + 2] + vertsArr[i2 * 9 + 2]) / 3;
        const nz = (vertsArr[i0 * 9 + 5] + vertsArr[i1 * 9 + 5] + vertsArr[i2 * 9 + 5]) / 3;
        if (cz > 5.992 && Math.abs(nz) > 0.90) {
          indsArr[t] = indsArr[t + 1] = indsArr[t + 2] = 0;
        }
      }
    }

    const winGrp = groupsArr.find((g) => g.id === 'stern.windows');
    if (winGrp) {
      const wEnd = Math.min(indsArr.length, winGrp.firstVertex + winGrp.vertexCount);
      const parent = new Map();
      const findRoot = (v) => {
        let r = v;
        while (parent.get(r) !== r) r = parent.get(r);
        let cur = v;
        while (cur !== r) {
          const nxt = parent.get(cur);
          parent.set(cur, r);
          cur = nxt;
        }
        return r;
      };
      const unionVerts = (a, b) => {
        const ra = findRoot(a), rb = findRoot(b);
        if (ra !== rb) parent.set(rb, ra);
      };
      for (let t = winGrp.firstVertex; t + 2 < wEnd; t += 3) {
        const i0 = indsArr[t], i1 = indsArr[t + 1], i2 = indsArr[t + 2];
        for (const vi of [i0, i1, i2]) if (!parent.has(vi)) parent.set(vi, vi);
        unionVerts(i0, i1);
        unionVerts(i0, i2);
      }
      const comps = new Map();
      for (let t = winGrp.firstVertex; t + 2 < wEnd; t += 3) {
        const i0 = indsArr[t], i1 = indsArr[t + 1], i2 = indsArr[t + 2];
        const root = findRoot(i0);
        let comp = comps.get(root);
        if (!comp) {
          comp = {
            tris: [],
            verts: new Set(),
            minX: Infinity, maxX: -Infinity,
            minY: Infinity, maxY: -Infinity,
            minZ: Infinity, maxZ: -Infinity,
            mat: Math.floor(vertsArr[i0 * 9 + 6]),
          };
          comps.set(root, comp);
        }
        comp.tris.push(t);
        for (const vi of [i0, i1, i2]) {
          comp.verts.add(vi);
          const vx = vertsArr[vi * 9], vy = vertsArr[vi * 9 + 1], vz = vertsArr[vi * 9 + 2];
          if (vx < comp.minX) comp.minX = vx;
          if (vx > comp.maxX) comp.maxX = vx;
          if (vy < comp.minY) comp.minY = vy;
          if (vy > comp.maxY) comp.maxY = vy;
          if (vz < comp.minZ) comp.minZ = vz;
          if (vz > comp.maxZ) comp.maxZ = vz;
        }
      }
      for (const comp of comps.values()) {
        // Drop Santa María's central 5th window at x = 0 so hull.sternpost & helm.rudder stock never impale it
        if (spec.modelId === 'santa-maria' && Math.abs(comp.minX) < 0.14 && Math.abs(comp.maxX) < 0.14 && comp.maxY < 1.95) {
          for (const t of comp.tris) indsArr[t] = indsArr[t + 1] = indsArr[t + 2] = 0;
          continue;
        }
        const spanX = comp.maxX - comp.minX;
        const spanY = comp.maxY - comp.minY;
        if (comp.mat === 11 && comp.maxZ < 6.05) {
          // Shift stern window crown-glass aft (+0.014 design Z: 6.008 -> 6.022) clear of 6.008 oak casing box
          for (const vi of comp.verts) vertsArr[vi * 9 + 2] += 0.014;
        } else if ((comp.mat === 1 || comp.mat === 17) && comp.minZ > 6.005 && comp.maxZ < 6.035 && (spanX < 0.04 || spanY < 0.04)) {
          // Shift muntin bars aft (+0.020 vertical / +0.024 horizontal design Z) clear of glass & crossing muntins
          const dz = spanX < spanY ? 0.020 : 0.024;
          for (const vi of comp.verts) vertsArr[vi * 9 + 2] += dz;
        }
      }
    }
  }

  if (spec.addCargo && spec.modelId === 'lusoria') {
    appendLusoriaCargo(vertsArr, indsArr, groupsArr, spec.modelId, designScale0);
  }

  // First compaction drops stripped masts/sails/orphan benches cleanly before non-rubberband scaling.
  const stripped = filterAndCompactMesh(
    vertsArr instanceof Float32Array ? vertsArr : new Float32Array(vertsArr),
    indsArr instanceof Uint32Array ? indsArr : new Uint32Array(indsArr),
    groupsArr,
    dropRegex,
  );

  // Apply Universal Boat Part Taxonomy non-rubberband warping, discrete mast/oar pruning, and rig-height scaling.
  const tmpCatalog = createPartAssemblyCatalog({
    domain: 'ship',
    modelId: spec.modelId,
    vertices: stripped.vertices,
    vertexStride: 9,
    indices: stripped.indices,
    groups: stripped.groups,
  });
  const tmpState = tmpCatalog.createState();
  tmpState.syncVesselDamage(null, { modelId: spec.modelId, length: taxLength, beam: spec.beam });
  const warpedVerts = tmpState.applyToVertices(stripped.vertices);

  if (spec.index === 4) {
    for (let i = 0; i < warpedVerts.length; i += 9) {
      warpedVerts[i + 1] += BARGE_Y_LIFT;
    }
  } else {
    poseArchetypeSailsAndRig(warpedVerts, stripped.indices, stripped.groups, spec, scaleSpec);
  }

  let preCompactVerts = warpedVerts;
  let preCompactInds = stripped.indices;
  let preCompactGroups = stripped.groups;
  const deckStations = buildTradeDeckStations(warpedVerts, spec, scaleSpec, model, stripped.indices);
  {
    const fixVerts = Array.from(warpedVerts);
    const fixInds = Array.from(stripped.indices);
    const fixGroups = stripped.groups.map((g) => ({ ...g }));

    if (spec.index === 4) {
      appendNeutralBargeSweepOars(fixVerts, fixInds, fixGroups, designScale0);
      appendBargeSteeringSweep(fixVerts, fixInds, fixGroups);
    } else if (spec.index === 6) {
      appendHarborBarqueRigging(fixVerts, fixInds, fixGroups);
    } else if (spec.furlSails && !spec.unmasted) {
      const yardGroups = fixGroups.filter((g) => /^yard\./i.test(g.id) && g.vertexCount > 0);
      const mastHeads = fixGroups.filter((g) => /^mast\.(?:fore|main|mizzen)$/i.test(g.id) && g.vertexCount > 0).map((mg) => {
        const mb = groupDesignBounds(warpedVerts, stripped.indices, mg);
        return Number.isFinite(mb.max[1]) ? [(mb.min[0] + mb.max[0]) * 0.5, mb.max[1] * 0.92, (mb.min[2] + mb.max[2]) * 0.5] : null;
      }).filter(Boolean);
      for (const yg of yardGroups) {
        const ye = measureYardEndpoints(warpedVerts, stripped.indices, yg);
        if (!ye) continue;
        let mastHead = null;
        if (!ye.isLateen && !/spritsail/i.test(yg.id)) {
          let bestD = Infinity;
          for (const mh of mastHeads) {
            const d = Math.hypot(mh[2] - ye.cz, (mh[1] - ye.cy) * 0.35);
            if (d < bestD) { bestD = d; mastHead = mh; }
          }
        }
        const startIdx = fixInds.length;
        appendFurledSailBundle(fixVerts, fixInds, ye.p0, ye.p1, 9, 12, mastHead);
        if (fixInds.length > startIdx) {
          fixGroups.push({
            id: `sail.furled.${yg.id.slice(5)}`,
            nodeId: yg.nodeId || yg.id,
            firstVertex: startIdx,
            vertexCount: fixInds.length - startIdx,
          });
        }
      }
    }

    appendDeckFixtures(fixVerts, fixInds, fixGroups, spec, scaleSpec, model);
    preCompactVerts = new Float32Array(fixVerts);
    preCompactInds = new Uint32Array(fixInds);
    preCompactGroups = fixGroups;
  }

  // Second compaction eliminates triangles collapsed by discrete pruning (e.g., Harbor Barque pruned masts or reduced oar pairs).
  const finalMesh = filterAndCompactMesh(preCompactVerts, preCompactInds, preCompactGroups, null);
  const sailBrailSpecs = measureArchetypeSailBrailSpecs(finalMesh.vertices);

  const preFracture = prepareShipFracture({
    modelId: spec.modelId,
    model,
    vertices: finalMesh.vertices,
    indices: finalMesh.indices,
    groups: finalMesh.groups,
  });

  const frame = model.designFrame;
  const designScale = archetypeDesignScale(spec, model);
  const yRatio0 = designScale[1] / (frame.verticalScale || 1);

  let maxYDesign = -Infinity;
  for (let i = 1; i < preFracture.vertices.length; i += 9) {
    if (preFracture.vertices[i] > maxYDesign) maxYDesign = preFracture.vertices[i];
  }
  const maxAirDraftMetres = spec.modelId === 'lusoria'
    ? Math.max(1.95, Math.min(2.25, maxYDesign * designScale[1] + 1.05))
    : Math.max(0.5, maxYDesign * designScale[1]);

  let cachedPartAssembly = null;
  let cachedCollider = null;
  const getPartAssembly = () => {
    if (!cachedPartAssembly) {
      cachedPartAssembly = createPartAssemblyCatalog({
        domain: 'ship',
        modelId: spec.modelId,
        vertices: preFracture.vertices,
        vertexStride: 9,
        indices: preFracture.indices,
        groups: preFracture.groups,
      });
    }
    return cachedPartAssembly;
  };
  const getCollider = () => {
    if (!cachedCollider) {
      const rawCollider = createShipCollider({
        model,
        vertices: preFracture.vertices,
        indices: preFracture.indices,
        groups: preFracture.groups,
        fracture: preFracture.fracture,
      });
      cachedCollider = {
        ...rawCollider,
        frame: {
          ...rawCollider.frame,
          verticalScale: designScale[1],
        },
      };
    }
    return cachedCollider;
  };

  const baseHydro = spec.modelId === 'lusoria'
    ? rowingDesign('lusoria')
    : boatHydrodynamics(spec.length, spec.beam, 14, 0, spec.modelId);

  const draft = spec.modelId === 'lusoria'
    ? 0.305
    : Math.max(0.85, (baseHydro.draft - baseHydro.sinkage) * yRatio0);
  const freeboard = spec.modelId === 'lusoria'
    ? 0.55 * yRatio0
    : Math.max(0.55, (baseHydro.freeboard + baseHydro.sinkage) * yRatio0);

  return Object.freeze({
    index: spec.index,
    label: spec.label,
    modelId: spec.modelId,
    model,
    length: spec.length,
    beam: spec.beam,
    draft,
    freeboard,
    designScale,
    scaleSpec,
    maxAirDraftMetres,
    vertices: preFracture.vertices,
    indices: preFracture.indices,
    groups: preFracture.groups,
    get partAssembly() { return getPartAssembly(); },
    fracture: preFracture.fracture,
    get collider() { return getCollider(); },
    vertexCount: Math.floor(preFracture.vertices.length / 9),
    indexCount: preFracture.indices.length,
    triangleCount: Math.floor(preFracture.indices.length / 3),
    deckStations,
    sailBrailSpecs,
    baseHydro,
  });
}

export function getTradeVesselArchetype(index) {
  const idx = Math.max(0, Math.min(TRADE_VESSEL_ARCHETYPES - 1, index | 0));
  if (!archetypeCache[idx]) archetypeCache[idx] = buildArchetypeData(idx);
  return archetypeCache[idx];
}

export function getTradeVesselArchetypeLite(index) {
  const idx = Math.max(0, Math.min(TRADE_VESSEL_ARCHETYPES - 1, index | 0));
  if (archetypeCache[idx]) return archetypeCache[idx];
  if (!archetypeLiteCache[idx]) {
    const spec = ARCHETYPE_SPECS[idx] ?? ARCHETYPE_SPECS[0];
    const model = getShipModel(spec.modelId);
    const designScale = archetypeDesignScale(spec, model);
    const yRatio0 = designScale[1] / (model.designFrame.verticalScale || 1);
    const baseHydro = spec.modelId === 'lusoria'
      ? rowingDesign('lusoria')
      : boatHydrodynamics(spec.length, spec.beam, 14, 0, spec.modelId);
    const draft = spec.modelId === 'lusoria'
      ? 0.305
      : Math.max(0.85, (baseHydro.draft - baseHydro.sinkage) * yRatio0);
    const freeboard = spec.modelId === 'lusoria'
      ? 0.55 * yRatio0
      : Math.max(0.55, (baseHydro.freeboard + baseHydro.sinkage) * yRatio0);
    const taxLength = effectiveTaxonomyLength(spec, model);
    const scaleSpec = computeArchetypeScaleSpec({ modelId: spec.modelId, length: taxLength, beam: spec.beam });
    const staticMeta = STATIC_TRADE_ARCHETYPE_META[idx];
    archetypeLiteCache[idx] = Object.freeze({
      index: spec.index,
      label: spec.label,
      modelId: spec.modelId,
      model,
      length: spec.length,
      beam: spec.beam,
      unmasted: Boolean(spec.unmasted),
      draft,
      freeboard,
      designScale,
      scaleSpec,
      maxAirDraftMetres: staticMeta?.maxAirDraftMetres ?? (idx === 4 ? 2.25 : 16.5),
      deckStations: staticMeta?.deckStations ?? [],
      sailBrailSpecs: STATIC_SAIL_BRAIL_SPECS[idx] ?? {},
      baseHydro,
      get vertices() { return getTradeVesselArchetype(idx).vertices; },
      get indices() { return getTradeVesselArchetype(idx).indices; },
      get groups() { return getTradeVesselArchetype(idx).groups; },
      get partAssembly() { return getTradeVesselArchetype(idx).partAssembly; },
      get fracture() { return getTradeVesselArchetype(idx).fracture; },
      get collider() { return getTradeVesselArchetype(idx).collider; },
    });
  }
  return archetypeLiteCache[idx];
}

export function inspectTradeVesselArchetypes() {
  return Array.from({ length: TRADE_VESSEL_ARCHETYPES }, (_, i) => getTradeVesselArchetype(i));
}

function hashU32(a, b = 0) {
  let x = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
  x = Math.imul(x ^ (x >>> 13), 1274126177) | 0;
  return (x ^ (x >>> 16)) >>> 0;
}

function buildPolylineRoute(rawPts, origin, elevationAt = null) {
  const pts = [];
  let total = 0;
  for (let i = 0; i < rawPts.length; i++) {
    const p = rawPts[i];
    const x = origin.x + p.x;
    const z = origin.z + p.z;
    const y = Number.isFinite(p.wy) ? p.wy : (elevationAt ? elevationAt(x, z) : 0);
    if (pts.length) {
      const prev = pts[pts.length - 1];
      const seg = Math.hypot(x - prev.x, z - prev.z);
      if (seg < 0.5 && i < rawPts.length - 1) continue;
      total += seg;
    }
    pts.push({
      x,
      y,
      z,
      vx: Number.isFinite(p.vx) ? p.vx : NaN,
      vz: Number.isFinite(p.vz) ? p.vz : NaN,
      acc: total,
    });
  }
  return pts.length >= 2 && total > 1 ? { pts, totalLen: total } : null;
}

function evalPolylineAt(pts, dist) {
  const flowAt = (a, b, u, dx, dz, len2) => {
    const hasA = Number.isFinite(a?.vx) && Number.isFinite(a?.vz);
    const hasB = Number.isFinite(b?.vx) && Number.isFinite(b?.vz);
    if (hasA && hasB) return [a.vx + (b.vx - a.vx) * u, a.vz + (b.vz - a.vz) * u];
    if (hasA) return [a.vx, a.vz];
    if (hasB) return [b.vx, b.vz];
    return [(dx / len2) * 0.85, (dz / len2) * 0.85];
  };
  if (dist <= 0) {
    const dx = pts[1].x - pts[0].x, dy = pts[1].y - pts[0].y, dz = pts[1].z - pts[0].z;
    const len2 = Math.hypot(dx, dz) || 1;
    const [vx, vz] = flowAt(pts[0], pts[1], 0, dx, dz, len2);
    return { x: pts[0].x, y: pts[0].y, z: pts[0].z, tx: dx / len2, ty: dy / len2, tz: dz / len2, vx, vz };
  }
  const last = pts[pts.length - 1];
  if (dist >= last.acc) {
    const prev = pts[pts.length - 2];
    const dx = last.x - prev.x, dy = last.y - prev.y, dz = last.z - prev.z;
    const len2 = Math.hypot(dx, dz) || 1;
    const [vx, vz] = flowAt(prev, last, 1, dx, dz, len2);
    return { x: last.x, y: last.y, z: last.z, tx: dx / len2, ty: dy / len2, tz: dz / len2, vx, vz };
  }
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].acc >= dist) {
      const a = pts[i - 1], b = pts[i], span = Math.max(1e-4, b.acc - a.acc), u = (dist - a.acc) / span;
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, len2 = Math.hypot(dx, dz) || 1;
      const [vx, vz] = flowAt(a, b, u, dx, dz, len2);
      return {
        x: a.x + dx * u,
        y: a.y + dy * u,
        z: a.z + dz * u,
        tx: dx / len2,
        ty: dy / len2,
        tz: dz / len2,
        vx,
        vz,
      };
    }
  }
  return { x: last.x, y: last.y, z: last.z, tx: 0, ty: 0, tz: -1, vx: 0, vz: 0 };
}

/**
 * Returns true if segment `(ax, az) -> (bx, bz)` (or point when `bx === ax && bz === az`)
 * crosses a collapsed bridge, stone pier constriction, or bridge deck soffit lower than `surfY + requiredAirDraft`.
 */
export function blockedByLowBridge(
  ax,
  az,
  bx = ax,
  bz = az,
  surfY = 0,
  requiredAirDraft = 16,
  requiredHalfBeam = 1.6,
  bridges = [],
) {
  if (!Array.isArray(bridges) || bridges.length === 0) return false;
  const segDx = bx - ax, segDz = bz - az;
  const segLen = Math.hypot(segDx, segDz);
  const steps = Math.max(1, Math.min(48, Math.ceil(segLen / 5.0)));
  const minClearance = Math.max(0.5, requiredAirDraft) + 0.30;
  for (let bi = 0; bi < bridges.length; bi++) {
    const b = bridges[bi];
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.z)) continue;
    const deckY = Number.isFinite(b.deckY) ? b.deckY : -999;
    const hasAxis = Number.isFinite(b.ux) && Number.isFinite(b.uz) && (Math.abs(b.ux) + Math.abs(b.uz) > 0.1);
    const ux = hasAxis ? b.ux : Math.cos(b.yaw || 0);
    const uz = hasAxis ? b.uz : Math.sin(b.yaw || 0);
    const halfSpan = Math.max(7, (b.length || 14) * 0.56) + requiredHalfBeam;
    const halfDeckW = Math.max(3.0, (b.halfWidth || 2.4)) + requiredHalfBeam + 2.5;
    const radialReach = Math.max(8.5, (b.length || 14) * 0.56 + requiredHalfBeam);
    // Quick bounding-circle reject against segment midpoint
    const midX = (ax + bx) * 0.5, midZ = (az + bz) * 0.5;
    if (Math.hypot(midX - b.x, midZ - b.z) > segLen * 0.5 + radialReach + halfDeckW + 6) continue;

    let crossesFootprint = false;
    for (let s = 0; s <= steps; s++) {
      const u = steps > 0 ? s / steps : 0;
      const px = ax + segDx * u;
      const pz = az + segDz * u;
      const dx = px - b.x, dz = pz - b.z;
      if (hasAxis || Number.isFinite(b.yaw)) {
        const alongSpan = Math.abs(dx * ux + dz * uz);
        const acrossDeck = Math.abs(-dx * uz + dz * ux);
        if (alongSpan <= halfSpan && acrossDeck <= halfDeckW) {
          crossesFootprint = true;
          break;
        }
      } else if (Math.hypot(dx, dz) <= radialReach) {
        crossesFootprint = true;
        break;
      }
    }
    if (!crossesFootprint) continue;
    if (b.collapsed) return true;
    if (Number.isFinite(b.archSpan) && b.archSpan < requiredHalfBeam * 2.15) return true;
    const soffitY = Number.isFinite(b.soffitY) ? b.soffitY : (deckY - 0.35);
    if ((soffitY - surfY) < minClearance - 0.30 || (deckY - surfY) < minClearance) return true;
  }
  return false;
}

/**
 * Searches concentric rings up to `maxRadius` for safe water where `bed <= minDepth` with lateral `clearance`.
 * Returns `{ x, z }` on success, or `null` if no safe deep water exists within `maxRadius` (never returns raw inland coords).
 */
export function nearestSafeWater(
  wx,
  wz,
  minDepth = -2.6,
  minR = 0,
  maxRadius = 1800,
  clearance = 16,
  isSafeWaterFn = null,
) {
  if (typeof isSafeWaterFn !== 'function') return { x: wx, z: wz };
  if (minR <= 0 && isSafeWaterFn(wx, wz, minDepth, clearance)) return { x: wx, z: wz };
  const stepR = 22;
  for (let r = Math.max(stepR, minR); r <= maxRadius; r += stepR) {
    const samples = Math.max(16, Math.min(56, Math.ceil((2 * Math.PI * r) / 42)));
    for (let k = 0; k < samples; k++) {
      const ang = (k / samples) * Math.PI * 2;
      const cx = wx + Math.cos(ang) * r;
      const cz = wz + Math.sin(ang) * r;
      if (isSafeWaterFn(cx, cz, minDepth, clearance)) return { x: cx, z: cz };
    }
  }
  return null;
}

// The narrowest water a river barge (archetype 4, 3 m in the beam) works: half its beam at the sim's largest scale and
// room off either bank. The board's river corridors (assets/board/runtime.js, riverEconomicCorridors) send its boats
// only where every station is at least this wide, so none it sends is lost here for want of water.
export const RIVER_BARGE_MIN_HALF_WIDTH = 2.2;

const RIVER_GRAPH_CELL_SIZE = 64;
const RIVER_ROUTE_CACHE_LIMIT = 512;

function bridgesSignature(normBridges) {
  if (!normBridges.length) return '';
  let sig = `${normBridges.length}`;
  for (let i = 0; i < normBridges.length; i++) {
    const b = normBridges[i];
    sig += `|${Math.round((b.x || 0) * 10)},${Math.round((b.z || 0) * 10)},${Math.round((b.deckY ?? -999) * 10)},${Math.round((b.soffitY ?? -999) * 10)},${Math.round((b.length || 0) * 10)},${Math.round((b.halfWidth || 0) * 10)},${Math.round((b.archSpan ?? -1) * 10)},${Math.round((b.ux ?? 0) * 1000)},${Math.round((b.uz ?? 0) * 1000)},${Math.round((b.yaw ?? 0) * 1000)},${b.collapsed ? 1 : 0}`;
  }
  return sig;
}

const parsedReachChainsCache = new WeakMap();
function getParsedReachChains(effectiveReaches, ox, oz, offX, offZ, seaLevel, reachStationsFn) {
  if (!effectiveReaches.length) return { chains: [], bounds: [], riverGraphsByWater: null, riverGraphsNoWater: null };
  let cached = parsedReachChainsCache.get(effectiveReaches);
  if (
    cached
    && cached.len === effectiveReaches.length
    && cached.ox === ox && cached.oz === oz
    && cached.offX === offX && cached.offZ === offZ
    && cached.seaLevel === seaLevel
  ) {
    return cached;
  }
  const chains = effectiveReaches.map((r) => reachStationsFn(r)).filter((sts) => sts.length >= 2);
  // Precompute per-chain AABB (padded by max half-width) so riverSampleAt skips 98% of chains in O(1) during setTraffic.
  const bounds = chains.map((sts) => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, maxHw = 1;
    for (let i = 0; i < sts.length; i++) {
      const s = sts[i];
      if (s.wx < minX) minX = s.wx;
      if (s.wx > maxX) maxX = s.wx;
      if (s.wz < minZ) minZ = s.wz;
      if (s.wz > maxZ) maxZ = s.wz;
      if (s.hw > maxHw) maxHw = s.hw;
    }
    const pad = maxHw * 0.95 + 1;
    return { minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad };
  });
  cached = {
    len: effectiveReaches.length, ox, oz, offX, offZ, seaLevel, chains, bounds,
    riverGraphsByWater: new WeakMap(),
    riverGraphsNoWater: new Map(),
  };
  parsedReachChainsCache.set(effectiveReaches, cached);
  return cached;
}

// Selects authentic regional maritime traffic family via the unified Scene & Biome Grammar
// ('ancient-nile', 'indigenous', 'desolate', 'asia', 'indian', 'med', 'atlantic').
export function regionalVesselStyleFor(region = null, port = null) {
  return sceneMaritimeProfile(region, port).vesselRealm;
}

// Regional 1550 vessel naming catalogs for ocean merchantmen, roadstead traffic, harbor shuttles, ferries, and
// river/creek craft. Prevents anachronistic Dutch/Flemish/French partner-port ships (e.g. `Sint Nicolaas` of Antwerp)
// and Lisbon-specific Tagus craft (`Barca do Tejo`, `São Pedro de Alfama`, `Bom Jesus do Tejo`) from leaking into
// Persian Gulf, Indian Ocean, East Asian, Maghrebi, Swahili, West African, Caribbean, or non-Lisbon harbors.
const TRADE_VESSEL_DUTCH_FRENCH_NAMES_RE = /^(?:de\s+gulden\s+leeuw|sint\s+joris|de\s+vliegende\s+zwaan|vrouwe\s+van\s+antwerpen|de\s+witte\s+valk|sint\s+nicolaas|la\s+belle\s+marie|saint-michel\s+de\s+gironde|le\s+faucon\s+blanc|notre-dame\s+de\s+bordeaux|l[’']?[eé]toile\s+d[’']?aquitaine|saint-jacques)\b/i;
const TRADE_VESSEL_VENETIAN_NAMES_RE = /^(?:san\s+marco|santa\s+maria\s+della\s+salute|leone\s+d[’']?oro|san\s+giorgio\s+maggiore|la\s+serenissima|stella\s+maris)\b/i;
const TRADE_VESSEL_TAGUS_LOCAL_RE = /^(?:nossa\s+senhora\s+da\s+guia|s[aã]o\s+pedro\s+de\s+alfama|bom\s+jesus\s+do\s+tejo|flor\s+da\s+ribeira|santa\s+maria\s+de\s+bel[eé]m|s[aã]o\s+rafael|barca\s+do\s+tejo)\b/i;
const TRADE_VESSEL_GENERIC_LOCAL_RE = /^(?:barca\s+de\s+pesca|barca\s+do\s+rio|barca\s+de\s+passagem|barca\s+de\s+pasaje|barca\s+di\s+passo|veerschuit|f[aä]hre|bac\s+\d+|ferry\s+\d+|barca\s+.+\s*#\d+)\b/i;
const TRADE_VESSEL_PORTUGUESE_PARTNER_RE = /^(?:s[aã]o\s+jo[aã]o\s+baptista|nossa\s+senhora\s+da\s+gra[cç]a|flor\s+do\s+douro|s[aã]o\s+pedro\s+de\s+miragaia|bom\s+jesus|santa\s+catarina|s[aã]o\s+crist[oó]v[aã]o|nossa\s+senhora\s+da\s+luz)\b/i;
const TRADE_VESSEL_SPANISH_PARTNER_RE = /^(?:nuestra\s+se[nñ]ora\s+de\s+regla|san\s+crist[oó]bal|santa\s+mar[ií]a\s+del\s+guadalquivir|san\s+telmo|la\s+concepci[oó]n|esp[ií]ritu\s+santo)\b/i;
const TRADE_VESSEL_EURO_PARTNER_PORTS_RE = /(?:^|[^a-z])(?:antwerp|bruges|l[uü]beck|hamburg|danzig|bergen|bordeaux|bristol|la\s+rochelle|nantes|rouen|london|venice|venezia|genoa|genova|ragusa|naples|porto|set[uú]bal|la\s+coru[nñ]a|viana|sevilla|seville|c[aá]diz|sanl[uú]car|palos|huelva|lisboa|lisbon|ribatejo)(?:$|[^a-z])/i;
const TRADE_VESSEL_SPANISH_HOME_PORTS_RE = /(?:^|[^a-z])(?:sevilla|seville|c[aá]diz|sanl[uú]car|palos|huelva|la\s+habana|havana|santo\s+domingo|san\s+juan|cartagena|veracruz|campeche|panam[aá]|nombre\s+de\s+dios|acapulco|callao|lima|santa\s+marta|cuman[aá]|coro|trujillo)(?:$|[^a-z])/i;
const TRADE_VESSEL_PORTUGUESE_HOME_PORTS_RE = /(?:^|[^a-z])(?:lisboa|lisbon|porto|set[uú]bal|funchal|angra|ribeira\s+grande|s[aã]o\s+salvador|salvador|bahia|olinda|recife|s[aã]o\s+vicente|goa|malaca|malacca|macau)(?:$|[^a-z])/i;

const TRADE_VESSEL_REGIONAL_FLEETS = Object.freeze({
  'ancient-egypt': Object.freeze({
    mode: 'full',
    defaultHomePort: 'Men-nefer (Memphis)',
    defaultCrown: 'egypt',
    ocean: Object.freeze([
      Object.freeze({ name: 'Barque of Ra', homePort: 'Men-nefer', crown: 'egypt', kind: 'royal barque' }),
      Object.freeze({ name: 'Nefer-Kemet', homePort: 'Giza Harbor', crown: 'egypt', kind: 'Nile felucca' }),
      Object.freeze({ name: 'Star of Heliopolis', homePort: 'Iunu (Heliopolis)', crown: 'egypt', kind: 'cedar barque' }),
      Object.freeze({ name: 'Hapi’s Bounty', homePort: 'Tura Quarries', crown: 'egypt', kind: 'limestone lighter' }),
      Object.freeze({ name: 'Cedar of Byblos', homePort: 'Men-nefer', crown: 'egypt', kind: 'Nile felucca' }),
      Object.freeze({ name: 'Ibis of Saqqara', homePort: 'Saqqara', crown: 'egypt', kind: 'river barque' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Tura Limestone Lighter', homePort: 'Tura', crown: 'egypt', kind: 'oared barge' }),
      Object.freeze({ name: 'Nile Felucca of Giza', homePort: 'Giza Royal Harbor', crown: 'egypt', kind: 'felucca' }),
      Object.freeze({ name: 'Papyrus Barque of Kemet', homePort: 'Men-nefer', crown: 'egypt', kind: 'oared barque' }),
      Object.freeze({ name: 'Scribe’s Skiff of Iunu', homePort: 'Heliopolis', crown: 'egypt', kind: 'felucca' }),
      Object.freeze({ name: 'Granary Lighter of Memphis', homePort: 'Men-nefer', crown: 'egypt', kind: 'oared barge' }),
      Object.freeze({ name: 'Wind of the Delta', homePort: 'Giza Royal Harbor', crown: 'egypt', kind: 'felucca' }),
    ]),
    riverPrefix: 'Nile Barque of Giza',
    ferryPrefix: 'Kemet Ferry',
  }),
  hormuz: Object.freeze({
    mode: 'full',
    defaultHomePort: 'Hormuz',
    defaultCrown: 'oman',
    ocean: Object.freeze([
      Object.freeze({ name: 'Fath al-Bahr', homePort: 'Muscat', crown: 'oman', kind: 'baghlah dhow' }),
      Object.freeze({ name: 'Al-Mansur', homePort: 'Basra', crown: 'oman', kind: 'baghlah dhow' }),
      Object.freeze({ name: 'Qamar al-Khalij', homePort: 'Bahrain', crown: 'oman', kind: 'baghlah dhow' }),
      Object.freeze({ name: 'Nossa Senhora da Índia', homePort: 'Goa', crown: 'portugal', kind: 'carrack' }),
      Object.freeze({ name: 'Nur al-Hurmuz', homePort: 'Qishm', crown: 'oman', kind: 'baghlah dhow' }),
      Object.freeze({ name: 'Bahr al-Fars', homePort: 'Bandar Kong', crown: 'oman', kind: 'baghlah dhow' }),
      Object.freeze({ name: 'São Tiago de Ormuz', homePort: 'Diu', crown: 'portugal', kind: 'caravel' }),
      Object.freeze({ name: 'Al-Razzaq', homePort: 'Suhar', crown: 'oman', kind: 'baghlah dhow' }),
      Object.freeze({ name: 'Shams al-Bahr', homePort: 'Aden', crown: 'oman', kind: 'baghlah dhow' }),
      Object.freeze({ name: 'Flor da Carreira', homePort: 'Cochin', crown: 'portugal', kind: 'carrack' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Sambuk Jarun', homePort: 'Hormuz', crown: 'oman', kind: 'sambuk' }),
      Object.freeze({ name: 'Jalbut al-Lulu', homePort: 'Bahrain', crown: 'oman', kind: 'jalbut' }),
      Object.freeze({ name: 'Zaruk al-Qishm', homePort: 'Qishm', crown: 'oman', kind: 'zaruk' }),
      Object.freeze({ name: 'Battil al-Khalij', homePort: 'Hormuz', crown: 'oman', kind: 'battil' }),
      Object.freeze({ name: 'Badan of Muscat', homePort: 'Muscat', crown: 'oman', kind: 'badan' }),
      Object.freeze({ name: 'Mushuwah of Jarun', homePort: 'Hormuz', crown: 'oman', kind: 'sambuk' }),
    ]),
    riverPrefix: 'Jalbut of Jarun',
    ferryPrefix: 'Abrat al-Mina',
  }),
  algiers: Object.freeze({
    mode: 'full',
    defaultHomePort: 'Al-Jaza’ir',
    defaultCrown: 'barbary',
    ocean: Object.freeze([
      Object.freeze({ name: 'Al-Mansur al-Bahri', homePort: 'Al-Jaza’ir', crown: 'barbary', kind: 'xebec' }),
      Object.freeze({ name: 'Qamar al-Maghrib', homePort: 'Tunis', crown: 'barbary', kind: 'xebec' }),
      Object.freeze({ name: 'Bahr al-Gharb', homePort: 'Oran', crown: 'barbary', kind: 'fusta' }),
      Object.freeze({ name: 'Al-Ghazi', homePort: 'Tripoli', crown: 'ottoman', kind: 'xebec' }),
      Object.freeze({ name: 'Hilal al-Jaza’ir', homePort: 'Béjaïa', crown: 'barbary', kind: 'galiot' }),
      Object.freeze({ name: 'Najm al-Bahr', homePort: 'Tétouan', crown: 'barbary', kind: 'xebec' }),
      Object.freeze({ name: 'Fath al-Islam', homePort: 'Alexandria', crown: 'ottoman', kind: 'xebec' }),
      Object.freeze({ name: 'Reis Murad’s Xebec', homePort: 'Al-Jaza’ir', crown: 'barbary', kind: 'xebec' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Fusta of Bab el-Bahr', homePort: 'Al-Jaza’ir', crown: 'barbary', kind: 'fusta' }),
      Object.freeze({ name: 'Sandali al-Mina', homePort: 'Al-Jaza’ir', crown: 'barbary', kind: 'sandali' }),
      Object.freeze({ name: 'Galiot al-Qasbah', homePort: 'Al-Jaza’ir', crown: 'barbary', kind: 'galiot' }),
      Object.freeze({ name: 'Qarib al-Jaza’ir', homePort: 'Al-Jaza’ir', crown: 'barbary', kind: 'felucca' }),
      Object.freeze({ name: 'Felucca of the Mole', homePort: 'Al-Jaza’ir', crown: 'barbary', kind: 'felucca' }),
      Object.freeze({ name: 'Sandal of the Regency', homePort: 'Al-Jaza’ir', crown: 'barbary', kind: 'sandali' }),
    ]),
    riverPrefix: 'Qarib al-Wadi',
    ferryPrefix: 'Ma’addiyya al-Mina',
  }),
  alexandria: Object.freeze({
    mode: 'full',
    defaultHomePort: 'Alexandria',
    defaultCrown: 'ottoman',
    ocean: Object.freeze([
      Object.freeze({ name: 'Al-Qahira', homePort: 'Alexandria', crown: 'ottoman', kind: 'xebec' }),
      Object.freeze({ name: 'Nahr al-Nil', homePort: 'Rosetta', crown: 'ottoman', kind: 'djerm' }),
      Object.freeze({ name: 'Mir’at al-Bahr', homePort: 'Damietta', crown: 'ottoman', kind: 'xebec' }),
      Object.freeze({ name: 'Karamürsel al-Sharq', homePort: 'Konstantiniyye', crown: 'ottoman', kind: 'karamürsel' }),
      Object.freeze({ name: 'Bahr al-Rum', homePort: 'Rhodes', crown: 'ottoman', kind: 'xebec' }),
      Object.freeze({ name: 'San Marco di Levante', homePort: 'Venice', crown: 'venice', kind: 'merchant galley' }),
      Object.freeze({ name: 'Al-Mubarak', homePort: 'Beirut', crown: 'ottoman', kind: 'xebec' }),
      Object.freeze({ name: 'Qamar al-Iskandariyya', homePort: 'Alexandria', crown: 'ottoman', kind: 'xebec' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Djerm of Pharos', homePort: 'Alexandria', crown: 'ottoman', kind: 'djerm' }),
      Object.freeze({ name: 'Felucca al-Sharqiya', homePort: 'Alexandria', crown: 'ottoman', kind: 'felucca' }),
      Object.freeze({ name: 'Qarib of Qaitbay', homePort: 'Alexandria', crown: 'ottoman', kind: 'felucca' }),
      Object.freeze({ name: 'Ma’ash of Rosetta', homePort: 'Rosetta', crown: 'ottoman', kind: 'djerm' }),
      Object.freeze({ name: 'Sandal of Eastern Harbour', homePort: 'Alexandria', crown: 'ottoman', kind: 'sandal' }),
      Object.freeze({ name: 'Gaiassa of the Delta', homePort: 'Damietta', crown: 'ottoman', kind: 'gaiassa' }),
    ]),
    riverPrefix: 'Nile Djerm',
    ferryPrefix: 'Ma’addiyya of Pharos',
  }),
  istanbul: Object.freeze({
    mode: 'full',
    defaultHomePort: 'Konstantiniyye',
    defaultCrown: 'ottoman',
    ocean: Object.freeze([
      Object.freeze({ name: 'Hilal-ı Bahri', homePort: 'Konstantiniyye', crown: 'ottoman', kind: 'kadırga' }),
      Object.freeze({ name: 'Kızıl Elma', homePort: 'Gelibolu', crown: 'ottoman', kind: 'xebec' }),
      Object.freeze({ name: 'Fethiye', homePort: 'İzmir', crown: 'ottoman', kind: 'karamürsel' }),
      Object.freeze({ name: 'Süleymaniye', homePort: 'Konstantiniyye', crown: 'ottoman', kind: 'mavna' }),
      Object.freeze({ name: 'Bahr-ı Sefid', homePort: 'Rodos', crown: 'ottoman', kind: 'xebec' }),
      Object.freeze({ name: 'Derya Kaptanı', homePort: 'Selanik', crown: 'ottoman', kind: 'karamürsel' }),
      Object.freeze({ name: 'Yıldız-ı Marmara', homePort: 'Bursa', crown: 'ottoman', kind: 'çektirme' }),
      Object.freeze({ name: 'Galea di Galata', homePort: 'Venice', crown: 'venice', kind: 'merchant galley' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Karamürsel of Eminönü', homePort: 'Konstantiniyye', crown: 'ottoman', kind: 'karamürsel' }),
      Object.freeze({ name: 'Mavna of the Golden Horn', homePort: 'Konstantiniyye', crown: 'ottoman', kind: 'mavna' }),
      Object.freeze({ name: 'Çektirme of Galata', homePort: 'Galata', crown: 'ottoman', kind: 'çektirme' }),
      Object.freeze({ name: 'Pereme of Üsküdar', homePort: 'Üsküdar', crown: 'ottoman', kind: 'pereme' }),
      Object.freeze({ name: 'Kaik of Sarayburnu', homePort: 'Konstantiniyye', crown: 'ottoman', kind: 'kaik' }),
      Object.freeze({ name: 'Şayka of the Bosphorus', homePort: 'Konstantiniyye', crown: 'ottoman', kind: 'şayka' }),
    ]),
    riverPrefix: 'Golden Horn Pereme',
    ferryPrefix: 'Pereme Ferry',
  }),
  swahili: Object.freeze({
    mode: 'full',
    defaultHomePort: 'Kilwa',
    defaultCrown: 'swahili',
    ocean: Object.freeze([
      Object.freeze({ name: 'Mtepe wa Kilwa', homePort: 'Kilwa', crown: 'swahili', kind: 'mtepe dhow' }),
      Object.freeze({ name: 'Nyota ya Bahari', homePort: 'Mombasa', crown: 'swahili', kind: 'baghlah dhow' }),
      Object.freeze({ name: 'Jahazi la Mvita', homePort: 'Malindi', crown: 'swahili', kind: 'jahazi dhow' }),
      Object.freeze({ name: 'Suhar al-Hind', homePort: 'Muscat', crown: 'oman', kind: 'baghlah dhow' }),
      Object.freeze({ name: 'Simba wa Pwani', homePort: 'Zanzibar', crown: 'swahili', kind: 'jahazi dhow' }),
      Object.freeze({ name: 'Al-Bahr al-Zanj', homePort: 'Mogadishu', crown: 'swahili', kind: 'baghlah dhow' }),
      Object.freeze({ name: 'Dhahabu ya Sofala', homePort: 'Sofala', crown: 'swahili', kind: 'mtepe dhow' }),
      Object.freeze({ name: 'São Lourenço da Costa', homePort: 'Moçambique', crown: 'portugal', kind: 'caravel' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Mashua ya Kisiwani', homePort: 'Kilwa', crown: 'swahili', kind: 'mashua' }),
      Object.freeze({ name: 'Dau la Mvita', homePort: 'Mombasa', crown: 'swahili', kind: 'dhow' }),
      Object.freeze({ name: 'Ngalawa of the Reef', homePort: 'Kilwa', crown: 'swahili', kind: 'ngalawa' }),
      Object.freeze({ name: 'Jahazi ya Nyali', homePort: 'Mombasa', crown: 'swahili', kind: 'jahazi' }),
      Object.freeze({ name: 'Mtepe Mdogo', homePort: 'Malindi', crown: 'swahili', kind: 'mtepe' }),
      Object.freeze({ name: 'Dau la Bandari', homePort: 'Zanzibar', crown: 'swahili', kind: 'dhow' }),
    ]),
    riverPrefix: 'Swahili Mashua',
    ferryPrefix: 'Dau la Kivuko',
  }),
  calicut: Object.freeze({
    mode: 'full',
    defaultHomePort: 'Calicut',
    defaultCrown: 'malabar',
    ocean: Object.freeze([
      Object.freeze({ name: 'Samudri of Kozhikode', homePort: 'Calicut', crown: 'malabar', kind: 'uru dhow' }),
      Object.freeze({ name: 'Kunjali’s Paroe', homePort: 'Ponnani', crown: 'malabar', kind: 'paroe' }),
      Object.freeze({ name: 'Ganj-i-Sawai', homePort: 'Surat', crown: 'gujarat', kind: 'kotia' }),
      Object.freeze({ name: 'Uru of Beypore', homePort: 'Calicut', crown: 'malabar', kind: 'uru dhow' }),
      Object.freeze({ name: 'Surya of Diu', homePort: 'Diu', crown: 'gujarat', kind: 'kotia' }),
      Object.freeze({ name: 'Al-Malabari', homePort: 'Cannanore', crown: 'malabar', kind: 'baghlah dhow' }),
      Object.freeze({ name: 'Kotia of Cambay', homePort: 'Cambay', crown: 'gujarat', kind: 'kotia' }),
      Object.freeze({ name: 'Vayu-Putra', homePort: 'Cochin', crown: 'malabar', kind: 'pattamar' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Pattamar of Kozhikode', homePort: 'Calicut', crown: 'malabar', kind: 'pattamar' }),
      Object.freeze({ name: 'Odam of Beypore', homePort: 'Calicut', crown: 'malabar', kind: 'odam' }),
      Object.freeze({ name: 'Paroe of Kuttichira', homePort: 'Calicut', crown: 'malabar', kind: 'paroe' }),
      Object.freeze({ name: 'Thoni of Malabar', homePort: 'Calicut', crown: 'malabar', kind: 'thoni' }),
      Object.freeze({ name: 'Machwa of the Spice Quay', homePort: 'Calicut', crown: 'malabar', kind: 'machwa' }),
      Object.freeze({ name: 'Kettuvallam of Kallayi', homePort: 'Calicut', crown: 'malabar', kind: 'kettuvallam' }),
    ]),
    riverPrefix: 'Malabar Kettuvallam',
    ferryPrefix: 'Malabar Thoni',
  }),
  goa: Object.freeze({
    mode: 'full',
    defaultHomePort: 'Goa',
    defaultCrown: 'portugal',
    ocean: Object.freeze([
      Object.freeze({ name: 'Nossa Senhora da Índia', homePort: 'Goa', crown: 'portugal', kind: 'carrack' }),
      Object.freeze({ name: 'Flor de la Mar', homePort: 'Goa', crown: 'portugal', kind: 'carrack' }),
      Object.freeze({ name: 'São Bento da Carreira', homePort: 'Cochin', crown: 'portugal', kind: 'carrack' }),
      Object.freeze({ name: 'Kotia of Cambay', homePort: 'Cambay', crown: 'gujarat', kind: 'kotia' }),
      Object.freeze({ name: 'Pattamar of Konkan', homePort: 'Chaul', crown: 'gujarat', kind: 'pattamar' }),
      Object.freeze({ name: 'Al-Hurmuzi', homePort: 'Hormuz', crown: 'oman', kind: 'baghlah dhow' }),
      Object.freeze({ name: 'Espírito Santo de Goa', homePort: 'Diu', crown: 'portugal', kind: 'caravel' }),
      Object.freeze({ name: 'Saraswati of Mangalore', homePort: 'Mangalore', crown: 'malabar', kind: 'pattamar' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Pattamar of Pangim', homePort: 'Goa', crown: 'portugal', kind: 'pattamar' }),
      Object.freeze({ name: 'Machwa of the Mandovi', homePort: 'Goa', crown: 'portugal', kind: 'machwa' }),
      Object.freeze({ name: 'Manchua da Ribeira', homePort: 'Goa', crown: 'portugal', kind: 'manchua' }),
      Object.freeze({ name: 'Toninha de Goa', homePort: 'Goa', crown: 'portugal', kind: 'toninha' }),
      Object.freeze({ name: 'Galveta do Mandovi', homePort: 'Goa', crown: 'portugal', kind: 'galveta' }),
      Object.freeze({ name: 'Padau of Bardez', homePort: 'Goa', crown: 'gujarat', kind: 'padau' }),
    ]),
    riverPrefix: 'Mandovi Machwa',
    ferryPrefix: 'Mandovi Toninha',
  }),
  malacca: Object.freeze({
    mode: 'full',
    defaultHomePort: 'Malacca',
    defaultCrown: 'portugal',
    ocean: Object.freeze([
      Object.freeze({ name: 'Laksamana Jong', homePort: 'Melaka', crown: 'aceh', kind: 'jong' }),
      Object.freeze({ name: 'Bintang Melaka', homePort: 'Melaka', crown: 'aceh', kind: 'jong' }),
      Object.freeze({ name: 'Nanyang Fu-Chuan', homePort: 'Quanzhou', crown: 'ming', kind: 'junk' }),
      Object.freeze({ name: 'Nossa Senhora de Malaca', homePort: 'Goa', crown: 'portugal', kind: 'carrack' }),
      Object.freeze({ name: 'Jong Demak', homePort: 'Banten', crown: 'aceh', kind: 'jong' }),
      Object.freeze({ name: 'Perahu Banda', homePort: 'Ternate', crown: 'aceh', kind: 'perahu' }),
      Object.freeze({ name: 'Kling Merchantman', homePort: 'Nagapattinam', crown: 'gujarat', kind: 'kotia' }),
      Object.freeze({ name: 'São Paulo das Molucas', homePort: 'Malacca', crown: 'portugal', kind: 'caravel' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Lancaran of Upeh', homePort: 'Melaka', crown: 'aceh', kind: 'lancaran' }),
      Object.freeze({ name: 'Penjajap of the Strait', homePort: 'Melaka', crown: 'aceh', kind: 'penjajap' }),
      Object.freeze({ name: 'Perahu Melaka', homePort: 'Melaka', crown: 'aceh', kind: 'perahu' }),
      Object.freeze({ name: 'Kakap of the River Mouth', homePort: 'Melaka', crown: 'aceh', kind: 'kakap' }),
      Object.freeze({ name: 'Sampan Panjang', homePort: 'Melaka', crown: 'ming', kind: 'sampan' }),
      Object.freeze({ name: 'Koleh of Bandar Melaka', homePort: 'Melaka', crown: 'aceh', kind: 'koleh' }),
    ]),
    riverPrefix: 'Perahu Sungai',
    ferryPrefix: 'Perahu Tambang',
  }),
  macau: Object.freeze({
    mode: 'full',
    defaultHomePort: 'Macau',
    defaultCrown: 'ming',
    ocean: Object.freeze([
      Object.freeze({ name: 'Hai Long of Quanzhou', homePort: 'Quanzhou', crown: 'ming', kind: 'fuchuan junk' }),
      Object.freeze({ name: 'Nau do Trato de Macau', homePort: 'Macau', crown: 'portugal', kind: 'carrack' }),
      Object.freeze({ name: 'Fuchuan of Zhangzhou', homePort: 'Zhangzhou', crown: 'ming', kind: 'fuchuan junk' }),
      Object.freeze({ name: 'Nan Hai Bao-Chuan', homePort: 'Canton', crown: 'ming', kind: 'junk' }),
      Object.freeze({ name: 'Santa Cruz de Macau', homePort: 'Malacca', crown: 'portugal', kind: 'carrack' }),
      Object.freeze({ name: 'Jin Feng (Golden Phoenix)', homePort: 'Fuzhou', crown: 'ming', kind: 'junk' }),
      Object.freeze({ name: 'Shun Feng (Fair Wind)', homePort: 'Ningbo', crown: 'ming', kind: 'junk' }),
      Object.freeze({ name: 'Nossa Senhora da Madre de Deus', homePort: 'Goa', crown: 'portugal', kind: 'carrack' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Lorcha of Porto Interior', homePort: 'Macau', crown: 'portugal', kind: 'lorcha' }),
      Object.freeze({ name: 'Guangdong Sampan', homePort: 'Canton', crown: 'ming', kind: 'sampan' }),
      Object.freeze({ name: 'Tanka Boat of Nam Van', homePort: 'Macau', crown: 'ming', kind: 'sampan' }),
      Object.freeze({ name: 'Jongko of the Pearl River', homePort: 'Macau', crown: 'ming', kind: 'junk' }),
      Object.freeze({ name: 'Fujian Coastal Junk', homePort: 'Quanzhou', crown: 'ming', kind: 'junk' }),
      Object.freeze({ name: 'Barca da Praia Grande', homePort: 'Macau', crown: 'portugal', kind: 'barque' }),
    ]),
    riverPrefix: 'Pearl River Sampan',
    ferryPrefix: 'A-Ma Crossing Sampan',
  }),
  nagasaki: Object.freeze({
    mode: 'full',
    defaultHomePort: 'Nagasaki',
    defaultCrown: 'japan',
    ocean: Object.freeze([
      Object.freeze({ name: 'Kyūshū Maru', homePort: 'Hakata', crown: 'japan', kind: 'bezaisen' }),
      Object.freeze({ name: 'Ōmura Maru', homePort: 'Nagasaki', crown: 'japan', kind: 'sengokubune' }),
      Object.freeze({ name: 'Tōsen of Ningbo', homePort: 'Ningbo', crown: 'ming', kind: 'fuchuan junk' }),
      Object.freeze({ name: 'Nau do Trato (Kurofune)', homePort: 'Macau', crown: 'portugal', kind: 'carrack' }),
      Object.freeze({ name: 'Sakai Shōsen', homePort: 'Sakai', crown: 'japan', kind: 'bezaisen' }),
      Object.freeze({ name: 'Hirado-Maru', homePort: 'Hirado', crown: 'japan', kind: 'sekibune' }),
      Object.freeze({ name: 'Ryūkyū-Sen', homePort: 'Naha', crown: 'ming', kind: 'junk' }),
      Object.freeze({ name: 'Bungo Maru', homePort: 'Funai', crown: 'japan', kind: 'sengokubune' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Kobaya of Nagasaki Bay', homePort: 'Nagasaki', crown: 'japan', kind: 'kobaya' }),
      Object.freeze({ name: 'Wasen of Ōmura', homePort: 'Nagasaki', crown: 'japan', kind: 'wasen' }),
      Object.freeze({ name: 'Tenmasen Lighter', homePort: 'Nagasaki', crown: 'japan', kind: 'tenmasen' }),
      Object.freeze({ name: 'Higaki-Kaisen of Kyushu', homePort: 'Hakata', crown: 'japan', kind: 'kaisen' }),
      Object.freeze({ name: 'Isabune of the Cove', homePort: 'Nagasaki', crown: 'japan', kind: 'wasen' }),
      Object.freeze({ name: 'Sekibune of Hirado', homePort: 'Hirado', crown: 'japan', kind: 'sekibune' }),
    ]),
    riverPrefix: 'Kawase-Bune',
    ferryPrefix: 'Watashi-Bune',
  }),
  'west-africa': Object.freeze({
    mode: 'full',
    defaultHomePort: 'São Jorge da Mina',
    defaultCrown: 'portugal',
    ocean: Object.freeze([
      Object.freeze({ name: 'Caravela da Mina', homePort: 'São Jorge da Mina', crown: 'portugal', kind: 'caravel' }),
      Object.freeze({ name: 'São Jorge da Guiné', homePort: 'Ribeira Grande', crown: 'portugal', kind: 'caravel' }),
      Object.freeze({ name: 'Santa Maria de Cabo Verde', homePort: 'Ribeira Grande', crown: 'portugal', kind: 'carrack' }),
      Object.freeze({ name: 'Nossa Senhora da Conceição da Mina', homePort: 'Lisboa', crown: 'portugal', kind: 'carrack' }),
      Object.freeze({ name: 'Cayor Trading Pirogue', homePort: 'Gorée', crown: 'portugal', kind: 'pirogue' }),
      Object.freeze({ name: 'Fante Asafo Canoe', homePort: 'Edina', crown: 'portugal', kind: 'surf canoe' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Edina Surf-Canoe', homePort: 'Elmina', crown: 'portugal', kind: 'surf canoe' }),
      Object.freeze({ name: 'Lebou Fishing Pirogue', homePort: 'Gorée', crown: 'portugal', kind: 'pirogue' }),
      Object.freeze({ name: 'Benya Lagoon Canoe', homePort: 'Elmina', crown: 'portugal', kind: 'canoe' }),
      Object.freeze({ name: 'Cap-Vert Pirogue', homePort: 'Gorée', crown: 'portugal', kind: 'pirogue' }),
      Object.freeze({ name: 'Lancha da Mina', homePort: 'Elmina', crown: 'portugal', kind: 'barque' }),
      Object.freeze({ name: 'Barca de Cabo Verde', homePort: 'Ribeira Grande', crown: 'portugal', kind: 'barque' }),
    ]),
    riverPrefix: 'Coastal Pirogue',
    ferryPrefix: 'Harbour Pirogue',
  }),
  caribbean: Object.freeze({
    mode: 'spanish-indies',
    defaultHomePort: 'La Habana',
    defaultCrown: 'spain',
    ocean: Object.freeze([
      Object.freeze({ name: 'Nuestra Señora de la Concepción', homePort: 'Sevilla', crown: 'spain', kind: 'carrack' }),
      Object.freeze({ name: 'San Cristóbal de Indias', homePort: 'La Habana', crown: 'spain', kind: 'carrack' }),
      Object.freeze({ name: 'Santa María del Caribe', homePort: 'Santo Domingo', crown: 'spain', kind: 'caravel' }),
      Object.freeze({ name: 'San Telmo de la Flota', homePort: 'Cádiz', crown: 'spain', kind: 'carrack' }),
      Object.freeze({ name: 'Santiago de Cartagena', homePort: 'Cartagena', crown: 'spain', kind: 'carrack' }),
      Object.freeze({ name: 'Nuestra Señora del Rosario', homePort: 'Veracruz', crown: 'spain', kind: 'carrack' }),
      Object.freeze({ name: 'San Pedro del Callao', homePort: 'El Callao', crown: 'spain', kind: 'carrack' }),
      Object.freeze({ name: 'La Magdalena de Indias', homePort: 'Sanlúcar', crown: 'spain', kind: 'caravel' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Patache del Puerto', homePort: 'La Habana', crown: 'spain', kind: 'patache' }),
      Object.freeze({ name: 'Zabra de Barlovento', homePort: 'Santo Domingo', crown: 'spain', kind: 'zabra' }),
      Object.freeze({ name: 'Bergantín de la Costa', homePort: 'Cartagena', crown: 'spain', kind: 'bergantín' }),
      Object.freeze({ name: 'Piragua de Carga', homePort: 'La Habana', crown: 'spain', kind: 'piragua' }),
      Object.freeze({ name: 'Chalupa del Muelle', homePort: 'Veracruz', crown: 'spain', kind: 'chalupa' }),
      Object.freeze({ name: 'Barca Costera de Indias', homePort: 'San Juan', crown: 'spain', kind: 'barque' }),
    ]),
    riverPrefix: 'Piragua del Río',
    ferryPrefix: 'Chalupa de Pasaje',
  }),
  brazil: Object.freeze({
    mode: 'brazil',
    defaultHomePort: 'São Salvador',
    defaultCrown: 'portugal',
    ocean: Object.freeze([
      Object.freeze({ name: 'Nossa Senhora da Bahia', homePort: 'São Salvador', crown: 'portugal', kind: 'carrack' }),
      Object.freeze({ name: 'São Salvador do Brasil', homePort: 'Lisboa', crown: 'portugal', kind: 'carrack' }),
      Object.freeze({ name: 'Flor de Pernambuco', homePort: 'Olinda', crown: 'portugal', kind: 'caravel' }),
      Object.freeze({ name: 'Santa Cruz de Vera Cruz', homePort: 'Funchal', crown: 'portugal', kind: 'carrack' }),
      Object.freeze({ name: 'São Vicente do Mar', homePort: 'São Vicente', crown: 'portugal', kind: 'caravel' }),
      Object.freeze({ name: 'Bom Jesus do Açúcar', homePort: 'Porto', crown: 'portugal', kind: 'carrack' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Saveiro da Baía', homePort: 'São Salvador', crown: 'portugal', kind: 'saveiro' }),
      Object.freeze({ name: 'Caravelão do Açúcar', homePort: 'Olinda', crown: 'portugal', kind: 'caravelão' }),
      Object.freeze({ name: 'Jangada de Olinda', homePort: 'Olinda', crown: 'portugal', kind: 'jangada' }),
      Object.freeze({ name: 'Lancha do Trapiche', homePort: 'São Salvador', crown: 'portugal', kind: 'barque' }),
      Object.freeze({ name: 'Barcaça do Engenho', homePort: 'São Vicente', crown: 'portugal', kind: 'barcaça' }),
      Object.freeze({ name: 'Canoa da Barra', homePort: 'São Salvador', crown: 'portugal', kind: 'canoa' }),
    ]),
    riverPrefix: 'Saveiro do Rio',
    ferryPrefix: 'Saveiro de Passagem',
  }),
  'north-america': Object.freeze({
    mode: 'full',
    defaultHomePort: 'Harbour',
    defaultCrown: 'england',
    ocean: Object.freeze([
      Object.freeze({ name: 'Coastal Kanawa', homePort: 'Bay Shore', crown: 'england', kind: 'pinnace' }),
      Object.freeze({ name: 'Harbour Shallop', homePort: 'Bay Shore', crown: 'england', kind: 'shallop' }),
      Object.freeze({ name: 'Discovery Pinnace', homePort: 'Jamestown', crown: 'england', kind: 'pinnace' }),
      Object.freeze({ name: 'Coastwise Ketch', homePort: 'Boston', crown: 'england', kind: 'ketch' }),
    ]),
    shuttle: Object.freeze([
      Object.freeze({ name: 'Harbour Shallop', homePort: 'Bay Shore', crown: 'england', kind: 'shallop' }),
      Object.freeze({ name: 'Coastal Dugout', homePort: 'Bay Shore', crown: 'england', kind: 'canoe' }),
      Object.freeze({ name: 'Estuary Pinnace', homePort: 'Bay Shore', crown: 'england', kind: 'pinnace' }),
      Object.freeze({ name: 'Bay Workboat', homePort: 'Bay Shore', crown: 'england', kind: 'barque' }),
    ]),
    riverPrefix: 'River Shallop',
    ferryPrefix: 'Harbour Ferry',
  }),
  // European local-craft profiles (leave European ocean merchantmen untouched; only replace Tagus-specific leaks).
  lisbon: Object.freeze({
    mode: 'europe',
    defaultHomePort: 'Lisboa',
    defaultCrown: 'portugal',
    riverPrefix: 'Barca do Tejo',
    ferryPrefix: 'Barca de Passagem',
  }),
  porto: Object.freeze({
    mode: 'europe',
    defaultHomePort: 'Porto',
    defaultCrown: 'portugal',
    shuttle: Object.freeze([
      Object.freeze({ name: 'Barco Rabelo da Ribeira', homePort: 'Porto', crown: 'portugal', kind: 'barque' }),
      Object.freeze({ name: 'Caravela do Douro', homePort: 'Porto', crown: 'portugal', kind: 'caravel' }),
      Object.freeze({ name: 'Nossa Senhora da Foz', homePort: 'Porto', crown: 'portugal', kind: 'barque' }),
      Object.freeze({ name: 'São Pedro de Miragaia', homePort: 'Porto', crown: 'portugal', kind: 'caravel' }),
    ]),
    riverPrefix: 'Barco Rabelo',
    ferryPrefix: 'Barca de Passagem',
  }),
  seville: Object.freeze({
    mode: 'europe',
    defaultHomePort: 'Sevilla',
    defaultCrown: 'spain',
    shuttle: Object.freeze([
      Object.freeze({ name: 'Barca del Arenal', homePort: 'Sevilla', crown: 'spain', kind: 'barque' }),
      Object.freeze({ name: 'Chalupa del Guadalquivir', homePort: 'Sevilla', crown: 'spain', kind: 'chalupa' }),
      Object.freeze({ name: 'Carabela de Triana', homePort: 'Sevilla', crown: 'spain', kind: 'caravel' }),
      Object.freeze({ name: 'Patache de Sanlúcar', homePort: 'Sanlúcar', crown: 'spain', kind: 'patache' }),
    ]),
    riverPrefix: 'Barca del Guadalquivir',
    ferryPrefix: 'Barca de Pasaje',
  }),
  'iberia-spain': Object.freeze({
    mode: 'europe',
    defaultHomePort: 'Cádiz',
    defaultCrown: 'spain',
    shuttle: Object.freeze([
      Object.freeze({ name: 'Barca de la Bahía', homePort: 'Cádiz', crown: 'spain', kind: 'barque' }),
      Object.freeze({ name: 'Chalupa Costera', homePort: 'Cádiz', crown: 'spain', kind: 'chalupa' }),
      Object.freeze({ name: 'Carabela Andaluza', homePort: 'Sanlúcar', crown: 'spain', kind: 'caravel' }),
      Object.freeze({ name: 'Patache de la Barra', homePort: 'Huelva', crown: 'spain', kind: 'patache' }),
    ]),
    riverPrefix: 'Barca de Ribera',
    ferryPrefix: 'Barca de Pasaje',
  }),
  'iberia-portugal': Object.freeze({
    mode: 'europe',
    defaultHomePort: 'Setúbal',
    defaultCrown: 'portugal',
    shuttle: Object.freeze([
      Object.freeze({ name: 'Barca Costeira', homePort: 'Setúbal', crown: 'portugal', kind: 'barque' }),
      Object.freeze({ name: 'Caravela das Ilhas', homePort: 'Funchal', crown: 'portugal', kind: 'caravel' }),
      Object.freeze({ name: 'Galeão do Sado', homePort: 'Setúbal', crown: 'portugal', kind: 'barque' }),
      Object.freeze({ name: 'Lancha do Porto', homePort: 'Angra', crown: 'portugal', kind: 'barque' }),
    ]),
    riverPrefix: 'Barca do Rio',
    ferryPrefix: 'Barca de Passagem',
  }),
  venice: Object.freeze({
    mode: 'europe',
    defaultHomePort: 'Venezia',
    defaultCrown: 'venice',
    shuttle: Object.freeze([
      Object.freeze({ name: 'Bragozzo di San Marco', homePort: 'Venezia', crown: 'venice', kind: 'bragozzo' }),
      Object.freeze({ name: 'Peota della Laguna', homePort: 'Venezia', crown: 'venice', kind: 'peota' }),
      Object.freeze({ name: 'Trabaccolo Veneto', homePort: 'Venezia', crown: 'venice', kind: 'trabaccolo' }),
      Object.freeze({ name: 'Marciliana di Malamocco', homePort: 'Venezia', crown: 'venice', kind: 'marciliana' }),
    ]),
    riverPrefix: 'Burchio della Laguna',
    ferryPrefix: 'Traghetto di San Marco',
  }),
});

export function regionalVesselNamingProfileFor(region = null, port = null) {
  if (regionalVesselStyleFor(region, port) === 'ancient-nile') return 'ancient-egypt';
  const key = [port?.id, port?.regionId, region?.id, region?.name, port?.name]
    .filter(Boolean)
    .map((v) => String(v))
    .join(' ')
    .toLowerCase();
  if (/hormuz|ormuz|jarun|muscat|aden|jeddah|basra|bandar/.test(key)) return 'hormuz';
  if (/algiers|al-jaza|tunis|oran|tangier|ceuta|sal[eé]|tripoli|maghreb|barbary/.test(key)) return 'algiers';
  if (/alexandria|iskandariyya|cairo|rosetta|damietta|beirut/.test(key)) return 'alexandria';
  if (/istanbul|konstantiniyye|constantinople|galata|izmir|smyrna|rhodes/.test(key)) return 'istanbul';
  if (/kilwa|mombasa|mvita|sofala|malindi|zanzibar|mogadishu/.test(key)) return 'swahili';
  if (/calicut|kozhikode|cochin|kochi|diu|surat|cambay|khambhat|malabar/.test(key)) return 'calicut';
  if (/(?:^|[^a-z])goa(?:$|[^a-z])|pangim|panaji|velha goa/.test(key)) return 'goa';
  if (/malacca|melaka|malaca|aceh|banten|batavia|ternate|tidore|manila/.test(key)) return 'malacca';
  if (/macau|macao|canton|guangzhou|quanzhou|ningbo|fuzhou/.test(key)) return 'macau';
  if (/nagasaki|hirado|sakai|hakata|kyushu|kyoto|edo/.test(key)) return 'nagasaki';
  if (/gor[eé]e|ilha de palma|elmina|s[aã]o jorge da mina|edina|ribeira-grande|ribeira grande|cabo-verde|cape-verde|dakar|guinea|luanda/.test(key)) return 'west-africa';
  if (/salvador|bahia|olinda|recife|s[aã]o-vicente|sao-vicente|s[aã]o vicente|rio-de-janeiro|rio de janeiro/.test(key)) return 'brazil';
  if (/havana|habana|santo-domingo|santo domingo|san-juan|san juan|cartagena|veracruz|buitr[oó]n|campeche|nombre-de-dios|nombre de dios|panama|acapulco|santa-marta|santa marta|cuman[aá]|coro|santiago-de-cuba|santiago de cuba|trujillo|callao|lima|portobelo|(?:^|[^a-z])saba(?:$|[^a-z])/.test(key)) return 'caribbean';
  if (/jamestown|boston|plymouth-colony|new-amsterdam|philadelphia|quebec|bermuda|charleston|st-augustine/.test(key)) return 'north-america';
  if (/lisbon|lisboa|tagus|tejo/.test(key)) return 'lisbon';
  if (/porto|douro/.test(key)) return 'porto';
  if (/seville|sevilla|guadalquivir/.test(key)) return 'seville';
  if (/venice|venezia/.test(key)) return 'venice';
  if (/c[aá]diz|sanl[uú]car|huelva|palos|coru[nñ]a|las-palmas|tenerife/.test(key)) return 'iberia-spain';
  if (/set[uú]bal|funchal|angra/.test(key)) return 'iberia-portugal';
  const lat = Number(region?.latitude ?? port?.latitude ?? port?.lat);
  const lon = Number(region?.longitude ?? port?.longitude ?? port?.lon);
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    if (lon >= 123 && lat >= 26 && lat <= 45) return 'nagasaki';
    if (lon >= 106 && lon < 123 && lat >= 16 && lat <= 32) return 'macau';
    if (lon >= 92 && lon < 130 && lat >= -12 && lat < 17) return 'malacca';
    if (lon >= 66 && lon < 92 && lat >= 4 && lat <= 28) return 'calicut';
    if (lon >= 42 && lon < 66 && lat >= 10 && lat <= 32) return 'hormuz';
    if (lon >= 25 && lon < 42 && lat >= 36 && lat <= 44) return 'istanbul';
    if (lon >= 24 && lon < 37 && lat >= 28 && lat < 36) return 'alexandria';
    if (lon >= -10 && lon < 24 && lat >= 24 && lat <= 35.5) return 'algiers';
    if (lon >= 34 && lon < 52 && lat >= -20 && lat <= 12) return 'swahili';
    if (lon >= -25 && lon < 16 && lat >= -16 && lat <= 18) return 'west-africa';
    if (lon >= -52 && lon <= -33 && lat >= -26 && lat <= 6) return 'brazil';
    if (lon >= -106 && lon <= -58 && lat >= -20 && lat <= 26) return 'caribbean';
    if (lon >= -85 && lon <= -55 && lat > 26 && lat <= 52) return 'north-america';
  }
  return null;
}

export function localizeTradeVesselIdentity(
  { shipName = '', homePort = '', from = '', to = '', kind = '' } = {},
  { role = 'ocean', region = null, port = null, seed = 0, number = 1, archIdx = 0, usedNames = null } = {},
) {
  const profileKey = regionalVesselNamingProfileFor(region, port);
  const fleet = profileKey ? TRADE_VESSEL_REGIONAL_FLEETS[profileKey] : null;
  const rawName = String(shipName || '').trim();
  const rawHome = String(homePort || '').trim();
  const rawFrom = String(from || '').trim();
  const rawTo = String(to || '').trim();
  const rawKind = String(kind || '').trim();

  const claimUnique = (baseName) => {
    if (!usedNames || !baseName) return baseName;
    if (!usedNames.has(baseName)) { usedNames.add(baseName); return baseName; }
    const romans = ['II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'];
    for (const r of romans) {
      const cand = `${baseName} ${r}`;
      if (!usedNames.has(cand)) { usedNames.add(cand); return cand; }
    }
    let n = 2;
    while (usedNames.has(`${baseName} #${n}`)) n++;
    const cand = `${baseName} #${n}`;
    usedNames.add(cand);
    return cand;
  };

  // Riverboats: `Barca do Tejo` belongs ONLY to Lisbon/Tagus; elsewhere use regional river craft (or `River Barge`).
  if (role === 'river') {
    const isTagusLeak = !rawName || /^barca\s+do\s+tejo\b/i.test(rawName);
    const isForeignRiverLeak = isTagusLeak
      || (fleet && fleet.mode !== 'europe' && (TRADE_VESSEL_GENERIC_LOCAL_RE.test(rawName) || TRADE_VESSEL_TAGUS_LOCAL_RE.test(rawName) || TRADE_VESSEL_DUTCH_FRENCH_NAMES_RE.test(rawName) || TRADE_VESSEL_VENETIAN_NAMES_RE.test(rawName) || TRADE_VESSEL_PORTUGUESE_PARTNER_RE.test(rawName) || TRADE_VESSEL_SPANISH_PARTNER_RE.test(rawName)));
    if (profileKey === 'lisbon') {
      return { shipName: rawName || `Barca do Tejo ${number}`, homePort: rawHome || 'Lisboa', from: rawFrom, to: rawTo, kind: rawKind || 'river barge', crown: null };
    }
    if (!fleet) {
      return { shipName: isTagusLeak ? `River Barge ${number}` : rawName, homePort: rawHome, from: rawFrom, to: rawTo, kind: rawKind || 'river barge', crown: null };
    }
    if (isForeignRiverLeak) {
      const prefix = profileKey === 'caribbean' && /callao|lima/i.test(`${port?.id ?? ''} ${region?.id ?? ''} ${region?.name ?? ''}`)
        ? 'Balsa del Callao'
        : (fleet.riverPrefix || 'River Barge');
      const localHome = rawHome && !TRADE_VESSEL_EURO_PARTNER_PORTS_RE.test(rawHome) ? rawHome : fleet.defaultHomePort;
      return {
        shipName: claimUnique(`${prefix} ${number}`),
        homePort: fleet.mode === 'europe' ? (rawHome || fleet.defaultHomePort) : localHome,
        from: rawFrom && fleet.mode !== 'europe' && TRADE_VESSEL_EURO_PARTNER_PORTS_RE.test(rawFrom) ? localHome : rawFrom,
        to: rawTo && fleet.mode !== 'europe' && TRADE_VESSEL_EURO_PARTNER_PORTS_RE.test(rawTo) ? localHome : rawTo,
        kind: rawKind || 'river barge',
        crown: fleet.mode === 'europe' ? null : fleet.defaultCrown,
      };
    }
    return { shipName: rawName, homePort: rawHome, from: rawFrom, to: rawTo, kind: rawKind || 'river barge', crown: null };
  }

  // No regional profile (unspecified/synthetic test regions) or Lisbon: preserve board names untouched.
  if (!fleet || profileKey === 'lisbon') {
    return { shipName: rawName, homePort: rawHome, from: rawFrom, to: rawTo, kind: rawKind, crown: null };
  }

  // European non-Lisbon ports: preserve ocean ships & ferries; only swap Lisbon-specific Tagus/Alfama/Belém shuttles.
  if (fleet.mode === 'europe') {
    if (role === 'shuttle' && fleet.shuttle?.length && (!rawName || TRADE_VESSEL_TAGUS_LOCAL_RE.test(rawName))) {
      const idx = hashU32(seed | 0, 131) % fleet.shuttle.length;
      const pick = fleet.shuttle[idx];
      return {
        shipName: claimUnique(pick.name),
        homePort: rawHome && !/lisbo|porto|tejo|alfama|bel[eé]m/i.test(rawHome) ? rawHome : pick.homePort,
        from: rawFrom,
        to: rawTo,
        kind: pick.kind || rawKind,
        crown: pick.crown || null,
      };
    }
    return { shipName: rawName, homePort: rawHome, from: rawFrom, to: rawTo, kind: rawKind, crown: null };
  }

  // Ferries in non-European harbors: localize leaked European ferry labels (`Barca di Passo`, `Barca de Passagem`, etc.).
  if (role === 'ferry') {
    const needsLocal = !rawName || TRADE_VESSEL_GENERIC_LOCAL_RE.test(rawName) || TRADE_VESSEL_TAGUS_LOCAL_RE.test(rawName);
    if (!needsLocal) {
      return { shipName: rawName, homePort: rawHome, from: rawFrom, to: rawTo, kind: rawKind || 'ferry', crown: fleet.defaultCrown };
    }
    const localHome = rawHome && !TRADE_VESSEL_EURO_PARTNER_PORTS_RE.test(rawHome) ? rawHome : fleet.defaultHomePort;
    return {
      shipName: claimUnique(`${fleet.ferryPrefix || 'Harbour Ferry'} ${number}`),
      homePort: localHome,
      from: rawFrom && TRADE_VESSEL_EURO_PARTNER_PORTS_RE.test(rawFrom) ? localHome : rawFrom,
      to: rawTo && TRADE_VESSEL_EURO_PARTNER_PORTS_RE.test(rawTo) ? localHome : rawTo,
      kind: rawKind || 'ferry',
      crown: fleet.defaultCrown,
    };
  }

  // Determine whether this ocean/roadstead/shuttle/caravan vessel carries an anachronistic European name or home port.
  const isSpanishIndies = fleet.mode === 'spanish-indies';
  const isBrazil = fleet.mode === 'brazil';
  const isForeignLeak = (() => {
    if (!rawName) return true;
    if (TRADE_VESSEL_DUTCH_FRENCH_NAMES_RE.test(rawName) || TRADE_VESSEL_TAGUS_LOCAL_RE.test(rawName) || TRADE_VESSEL_GENERIC_LOCAL_RE.test(rawName)) {
      return true;
    }
    if (TRADE_VESSEL_VENETIAN_NAMES_RE.test(rawName)) return true;
    if (isSpanishIndies) {
      if (TRADE_VESSEL_PORTUGUESE_PARTNER_RE.test(rawName)) return true;
      if (rawHome && TRADE_VESSEL_EURO_PARTNER_PORTS_RE.test(rawHome) && !TRADE_VESSEL_SPANISH_HOME_PORTS_RE.test(rawHome)) return true;
      return false;
    }
    if (isBrazil) {
      if (TRADE_VESSEL_SPANISH_PARTNER_RE.test(rawName) || /douro|miragaia|tejo/i.test(rawName)) return true;
      if (rawHome && TRADE_VESSEL_EURO_PARTNER_PORTS_RE.test(rawHome) && !TRADE_VESSEL_PORTUGUESE_HOME_PORTS_RE.test(rawHome)) return true;
      return false;
    }
    // Full non-European realm (Hormuz, Algiers, Alexandria, Istanbul, Kilwa, Mombasa, Calicut, Goa, Malacca, Macau, Nagasaki, West Africa, North America):
    if (TRADE_VESSEL_PORTUGUESE_PARTNER_RE.test(rawName) || TRADE_VESSEL_SPANISH_PARTNER_RE.test(rawName)) return true;
    if (rawHome && TRADE_VESSEL_EURO_PARTNER_PORTS_RE.test(rawHome)) return true;
    return false;
  })();

  if (!isForeignLeak) {
    return { shipName: rawName, homePort: rawHome, from: rawFrom, to: rawTo, kind: rawKind, crown: null };
  }

  const pool = (role === 'shuttle' && fleet.shuttle?.length) ? fleet.shuttle : fleet.ocean;
  if (!pool || !pool.length) {
    return { shipName: rawName, homePort: rawHome, from: rawFrom, to: rawTo, kind: rawKind, crown: fleet.defaultCrown };
  }
  const baseIdx = hashU32(seed | 0, role === 'shuttle' ? 197 : 151) % pool.length;
  let chosen = pool[baseIdx];
  if (usedNames) {
    for (let step = 0; step < pool.length; step++) {
      const cand = pool[(baseIdx + step) % pool.length];
      if (!usedNames.has(cand.name)) { chosen = cand; break; }
    }
  }
  const outName = claimUnique(chosen.name);
  const outHome = chosen.homePort || fleet.defaultHomePort;
  const fixPortEndpoint = (ep) => {
    if (!ep) return '';
    if (isSpanishIndies && TRADE_VESSEL_SPANISH_HOME_PORTS_RE.test(ep)) return ep;
    if (isBrazil && TRADE_VESSEL_PORTUGUESE_HOME_PORTS_RE.test(ep)) return ep;
    return TRADE_VESSEL_EURO_PARTNER_PORTS_RE.test(ep) ? outHome : ep;
  };
  const outKind = chosen.kind || (archIdx === 7 ? 'baghlah dhow' : archIdx === 8 ? 'xebec' : archIdx === 9 ? 'junk' : rawKind);
  return {
    shipName: outName,
    homePort: outHome,
    from: fixPortEndpoint(rawFrom),
    to: fixPortEndpoint(rawTo),
    kind: outKind,
    crown: chosen.crown || fleet.defaultCrown,
  };
}

/**
 * Normalizes live board merchant ships (`W.ships`), sea/river caravans, and navigable `riverReaches`
 * into an ordered list of vessel route records for rendering or CPU verification.
 */
export function buildTradeVesselRoutes(
  snapshot,
  origin = { x: 0, z: 0 },
  {
    riverReaches = [],
    places = [],
    seaLevel = 0,
    heights = null,
    region = null,
    port = null,
    bridges = [],
    terrain = null,
    worldOffset = null,
    inlandWaterAt = null,
  } = {},
) {
  const routes = [];
  const ox = origin.x || 0, oz = origin.z || 0;
  const wOff = worldOffset || terrain?.getWorldOffset?.() || { x: 0, z: 0 };
  const offX = Number.isFinite(wOff?.x) ? wOff.x : 0;
  const offZ = Number.isFinite(wOff?.z) ? wOff.z : 0;
  const effInlandWaterAt = typeof inlandWaterAt === 'function'
    ? inlandWaterAt
    : (typeof terrain?.inlandWaterAt === 'function' ? (wx, wz) => terrain.inlandWaterAt(wx, wz) : null);
  const effectiveReaches = (Array.isArray(riverReaches) && riverReaches.length > 0)
    ? riverReaches
    : (Array.isArray(port?.country?.riverReaches) ? port.country.riverReaches : []);

  const hasHeightGrid = Boolean(heights && region && Number.isFinite(region.span) && region.span > 0);
  const bedRegion = hasHeightGrid
    ? (region.size ? region : { ...region, size: Math.round(Math.sqrt(heights.length)) })
    : null;
  // Align region lookup regardless of whether `region.x/z` was stored in land-local coords (matching `origin`)
  // or camera-world coords (`origin + worldOffset`).
  const regionUsesShiftedWorld = Boolean(
    bedRegion
    && (Math.abs(offX) > 1e-3 || Math.abs(offZ) > 1e-3)
    && Math.hypot((ox + offX) - (bedRegion.x || 0), (oz + offZ) - (bedRegion.z || 0))
       + 1 < Math.hypot(ox - (bedRegion.x || 0), oz - (bedRegion.z || 0)),
  );
  const hasBedSampler = Boolean(terrain?.height || terrain?.groundSample || (bedRegion && bedRegion.size));

  // Evaluates riverbed/seabed elevation at route-local coordinates `(lx, lz)` (where world = `(lx + offX, lz + offZ)`).
  const bedElevationAt = (lx, lz) => {
    if (terrain?.height) {
      const y = terrain.height(lx + offX, lz + offZ);
      if (Number.isFinite(y)) return y;
    }
    if (terrain?.groundSample) {
      const y = terrain.groundSample(lx + offX, lz + offZ);
      if (Number.isFinite(y)) return y;
    }
    if (!bedRegion || !bedRegion.size) return -12;
    const qx = regionUsesShiftedWorld ? lx + offX : lx;
    const qz = regionUsesShiftedWorld ? lz + offZ : lz;
    const half = bedRegion.span * 0.5 - 0.5;
    if (Math.abs(qx - bedRegion.x) > half + 2 || Math.abs(qz - bedRegion.z) > half + 2) {
      // Outside local terrain heightmap: open sea stays deep when coastal side is wet, inland stays clamped to edge height.
      const cx = Math.max(bedRegion.x - half, Math.min(bedRegion.x + half, qx));
      const cz = Math.max(bedRegion.z - half, Math.min(bedRegion.z + half, qz));
      const edgeY = terrainSurfaceSample(heights, cx, cz, bedRegion);
      return Number.isFinite(edgeY) ? edgeY : -12;
    }
    const y = terrainSurfaceSample(heights, qx, qz, bedRegion);
    return Number.isFinite(y) ? y : -12;
  };

  // Bridge list in land-local coordinates `(lx, lz)` matching `origin` (`port.country.bridges` is always land-local).
  const normBridges = (bridges ?? []).filter((b) => b && Number.isFinite(b.x) && Number.isFinite(b.z));

  const rawWaterfront = extractPortWaterfront(port);
  const waterfrontGrid = buildWaterfrontObstacleGrid(rawWaterfront, ox, oz, offX, offZ);

  const dockBerth = port?.dockBerth || null;
  const berthX = dockBerth ? (dockBerth.wx ?? dockBerth.x ?? NaN) : NaN;
  const berthZ = dockBerth ? (dockBerth.wz ?? dockBerth.z ?? NaN) : NaN;

  const parseFlatPairs = (arr) => {
    const out = [];
    for (let i = 0; i + 1 < arr.length; i += 2) out.push({ x: arr[i], z: arr[i + 1] });
    return out;
  };
  const reachStations = (r) => {
    const seaConn = Boolean(r?.seaConnected);
    const normStation = (wxRaw, wzRaw, hwRaw, wyRaw, depthRaw, vx, vz, thalwegB, estuaryTRaw, seaMouthRaw) => {
      const wx = wxRaw, wz = wzRaw;
      const hw = Number.isFinite(hwRaw) ? hwRaw : (r?.minHalfWidth ?? 2.5);
      const wy = Number.isFinite(wyRaw) ? wyRaw : seaLevel;
      const depth = Number.isFinite(depthRaw) ? depthRaw : Math.max(0.85, hw * 0.42);
      const estuaryT = Number.isFinite(estuaryTRaw)
        ? estuaryTRaw
        : (seaConn && wy <= seaLevel + 0.35 ? Math.max(0, 1 - Math.max(0, wy - seaLevel) / 0.35) : 0);
      const seaMouth = Boolean(seaMouthRaw ?? (seaConn && (estuaryT > 0.45 || wy <= seaLevel + 0.08)));
      return {
        wx,
        wz,
        hw,
        wy: seaMouth && estuaryT > 0.72 ? seaLevel + (wy - seaLevel) * Math.max(0, (1 - estuaryT) / 0.28) : wy,
        depth,
        thalweg: Number.isFinite(thalwegB) ? thalwegB : 0,
        vx: Number.isFinite(vx) ? vx : NaN,
        vz: Number.isFinite(vz) ? vz : NaN,
        estuaryT,
        seaMouth,
      };
    };
    if (Array.isArray(r?.stations)) {
      return r.stations.map((s) => normStation(
        s.wx ?? s.x, s.wz ?? s.z, s.hw, s.wy ?? s.y, s.depth, s.vx, s.vz, s.thalweg, s.estuaryT, s.seaMouth,
      ));
    }
    if (Array.isArray(r?.points)) {
      return r.points.map(([wx, wz, hw, wy, p4, vx, vz, thalwegB, estuaryT]) =>
        normStation(wx, wz, hw, wy, p4, vx, vz, thalwegB, estuaryT, undefined));
    }
    return [];
  };
  const parsedReachEntry = getParsedReachChains(
    effectiveReaches, ox, oz, offX, offZ, seaLevel, reachStations,
  );
  const { chains: parsedReachChains, bounds: parsedReachBounds } = parsedReachEntry;
  const riverSampleAt = (lx, lz) => {
    if (effInlandWaterAt) {
      const iw = effInlandWaterAt(lx + offX, lz + offZ);
      if (iw && Number.isFinite(iw.wy)) {
        if (!Number.isFinite(iw.hw) || !Number.isFinite(iw.dist) || iw.dist <= iw.hw * 0.92) {
          return iw;
        }
      }
    }
    let bestFrac = Infinity, bestSample = null;
    for (let ci = 0; ci < parsedReachChains.length; ci++) {
      const bb = parsedReachBounds[ci];
      if (lx < bb.minX || lx > bb.maxX || lz < bb.minZ || lz > bb.maxZ) continue;
      const sts = parsedReachChains[ci];
      for (let i = 1; i < sts.length; i++) {
        const a = sts[i - 1], b = sts[i];
        const segHw = Math.max(0.5, a.hw, b.hw);
        if (lx < Math.min(a.wx, b.wx) - segHw || lx > Math.max(a.wx, b.wx) + segHw || lz < Math.min(a.wz, b.wz) - segHw || lz > Math.max(a.wz, b.wz) + segHw) continue;
        const dx = b.wx - a.wx, dz = b.wz - a.wz;
        const lenSq = dx * dx + dz * dz;
        const u = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((lx - a.wx) * dx + (lz - a.wz) * dz) / lenSq)) : 0;
        const px = a.wx + dx * u, pz = a.wz + dz * u;
        const dist = Math.hypot(lx - px, lz - pz);
        const hw = Math.max(0.5, a.hw + (b.hw - a.hw) * u);
        if (dist <= hw * 0.92) {
          const frac = dist / hw;
          if (frac < bestFrac) {
            bestFrac = frac;
            const wy = a.wy + (b.wy - a.wy) * u;
            const depth = a.depth + (b.depth - a.depth) * u;
            const vx = (Number.isFinite(a.vx) && Number.isFinite(b.vx)) ? a.vx + (b.vx - a.vx) * u : (Number.isFinite(a.vx) ? a.vx : b.vx);
            const vz = (Number.isFinite(a.vz) && Number.isFinite(b.vz)) ? a.vz + (b.vz - a.vz) * u : (Number.isFinite(a.vz) ? a.vz : b.vz);
            const estuaryT = a.estuaryT + (b.estuaryT - a.estuaryT) * u;
            bestSample = { wy, hw, depth, vx, vz, estuaryT, dist, seaMouth: Boolean(a.seaMouth || b.seaMouth) };
          }
        }
      }
    }
    return bestSample;
  };
  const riverYAt = (lx, lz) => {
    const rs = riverSampleAt(lx, lz);
    return rs && Number.isFinite(rs.wy) ? rs.wy : seaLevel;
  };

  // True when `(lx, lz)` has deep open/estuary water (`bed <= minDepth`, clear of port masonry/piers and narrow upland rivers).
  // Player `dockBerth` exclusion is enforced on berth/anchorage placement, never on passing sea lanes or ferry crossings.
  const isSafeWater = (lx, lz, minDepth = -2.6, clearance = 16) => {
    if (waterfrontGrid && waterfrontGrid.count > 0) {
      const wfMargin = Math.max(4.4, Math.min(10.5, clearance * 0.45));
      if (queryWaterfrontObstacle(waterfrontGrid, lx, lz, wfMargin, tvWaterfrontScratch).hit) {
        return false;
      }
    }
    if (!hasBedSampler) {
      // Without a terrain sampler, still reject narrow/perched inland river channels for sea ships.
      const rs = riverSampleAt(lx, lz);
      if (rs && ((rs.wy > seaLevel + 0.35) || (Number.isFinite(rs.hw) && rs.hw < Math.max(12, clearance)))) {
        return false;
      }
      return true;
    }
    const bed = bedElevationAt(lx, lz);
    if (bed > minDepth) return false;
    // Reject perched river channels (`wy > seaLevel + 0.45 m` or narrow `hw < clearance`) even if thalweg was carved deeply.
    const rs = riverSampleAt(lx, lz);
    if (rs && ((rs.wy > seaLevel + 0.45) || (Number.isFinite(rs.hw) && rs.hw < Math.max(12, clearance * 0.85)))) {
      return false;
    }
    if (clearance > 0) {
      const diag = clearance * 0.7071;
      if (bedElevationAt(lx + clearance, lz) > minDepth + 0.35) return false;
      if (bedElevationAt(lx - clearance, lz) > minDepth + 0.35) return false;
      if (bedElevationAt(lx, lz + clearance) > minDepth + 0.35) return false;
      if (bedElevationAt(lx, lz - clearance) > minDepth + 0.35) return false;
      if (bedElevationAt(lx + diag, lz + diag) > minDepth + 0.45) return false;
      if (bedElevationAt(lx - diag, lz + diag) > minDepth + 0.45) return false;
      if (bedElevationAt(lx + diag, lz - diag) > minDepth + 0.45) return false;
      if (bedElevationAt(lx - diag, lz - diag) > minDepth + 0.45) return false;
    }
    return true;
  };

  // Directional quay/pier berth safety check: checks true hull footprint & seaward flank depth without
  // probing 20 m inland into the stone quay wall (which otherwise shoves every quay berth 40-100 m offshore).
  const isSafeBerthWater = (lx, lz, rot = 0, minDepth = -2.4, reqHalfBeam = 2.6, reqLength = 22, appX = 0, appZ = 0) => {
    if (waterfrontGrid && waterfrontGrid.count > 0) {
      const wfMargin = Math.max(4.4, reqHalfBeam + 1.8);
      if (queryWaterfrontObstacle(waterfrontGrid, lx, lz, wfMargin, tvWaterfrontScratch).hit) {
        return false;
      }
    }
    const rs = riverSampleAt(lx, lz);
    if (rs && ((rs.wy > seaLevel + 0.45) || (Number.isFinite(rs.hw) && rs.hw < Math.max(10, reqHalfBeam * 3.5)))) {
      return false;
    }
    if (!hasBedSampler) return true;
    const bed = bedElevationAt(lx, lz);
    if (bed > minDepth) return false;
    const bx = Math.sin(rot), bz = -Math.cos(rot);
    const rx = -bz, rz = bx;
    const halfL = Math.max(6, reqLength * 0.45);
    const halfB = Math.max(2.2, reqHalfBeam + 0.9);
    if (bedElevationAt(lx + bx * halfL, lz + bz * halfL) > minDepth + 0.25) return false;
    if (bedElevationAt(lx - bx * halfL, lz - bz * halfL) > minDepth + 0.25) return false;
    if (bedElevationAt(lx + rx * halfB, lz + rz * halfB) > minDepth + 0.35) return false;
    if (bedElevationAt(lx - rx * halfB, lz - rz * halfB) > minDepth + 0.35) return false;
    const appL = Math.hypot(appX, appZ);
    if (appL > 0.1) {
      const ux = appX / appL, uz = appZ / appL;
      if (bedElevationAt(lx + ux * 16, lz + uz * 16) > minDepth + 0.20) return false;
      if (bedElevationAt(lx + ux * 30, lz + uz * 30) > minDepth + 0.20) return false;
    }
    return true;
  };

  const findNearestSafeWater = (lx, lz, minDepth = -2.6, minR = 0, maxRadius = 1800, clearance = 16) =>
    nearestSafeWater(lx, lz, minDepth, minR, maxRadius, clearance, isSafeWater);

  const findNearestBerthWater = (lx, lz, rot = 0, minDepth = -2.4, reqHalfBeam = 2.6, reqLength = 22, appX = 0, appZ = 0, fallbackClear = 16) => {
    if (isSafeBerthWater(lx, lz, rot, minDepth, reqHalfBeam, reqLength, appX, appZ)) {
      return { x: lx, z: lz };
    }
    // Try gentle seaward step off the quay/pier face first (6..26 m) so ships stay moored alongside real masonry.
    const appL = Math.hypot(appX, appZ);
    if (appL > 0.1) {
      const ux = appX / appL, uz = appZ / appL;
      for (let d = 3; d <= 28; d += 3) {
        const cx = lx + ux * d, cz = lz + uz * d;
        if (isSafeBerthWater(cx, cz, rot, minDepth, reqHalfBeam, reqLength, ux, uz)) {
          return { x: cx, z: cz };
        }
      }
    }
    return findNearestSafeWater(lx, lz, minDepth, 0, 1800, fallbackClear);
  };

  const isSegmentSafeWater = (a, b, minDepth = -1.8, clearance = 14) => {
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(4, Math.min(96, Math.ceil(dist / 18)));
    for (let k = 0; k <= steps; k++) {
      const u = k / steps;
      if (!isSafeWater(a.x + (b.x - a.x) * u, a.z + (b.z - a.z) * u, minDepth, clearance)) return false;
    }
    return true;
  };

  const archAirDraft = (archIdx, scale = 1) => {
    const a = getTradeVesselArchetypeLite(archIdx);
    return (a?.maxAirDraftMetres ?? (archIdx === 4 ? 2.15 : 18.0)) * (scale || 1);
  };
  const archHalfBeam = (archIdx, scale = 1) => {
    const a = getTradeVesselArchetypeLite(archIdx);
    return Math.max(1.2, (a?.beam ?? 4.8) * 0.5 * (scale || 1));
  };

  /**
   * Clamps a sea polyline to deep, bridge-clear water:
   * - Drops/truncates any inland endpoint or segment where `nearestSafeWater` returns `null`,
   *   where `isSegmentSafeWater` fails across sandbars/land, OR where `blockedByLowBridge` triggers!
   */
  const clampSeaPolyToSafeWater = (
    poly,
    minDepth = -2.4,
    clearance = 16,
    airDraft = 18.0,
    halfBeam = 2.8,
  ) => {
    if (!poly || !Array.isArray(poly.pts) || poly.pts.length < 2) return null;
    const rawPts = poly.pts;
    const segMinDepth = Math.min(-1.5, minDepth + 0.35);
    const segClearance = Math.max(8, clearance * 0.72);

    const traceFrom = (ordered) => {
      const kept = [];
      let started = false;
      for (let i = 0; i < ordered.length; i++) {
        const p = ordered[i];
        const snapR = !started ? 1800 : 420;
        const safe = findNearestSafeWater(p.x, p.z, minDepth, 0, snapR, clearance);
        if (!safe) {
          if (started) break;
          continue;
        }
        const surfY = Math.max(seaLevel, riverYAt(safe.x, safe.z) - 0.04);
        if (blockedByLowBridge(safe.x, safe.z, safe.x, safe.z, surfY, airDraft, halfBeam, normBridges)) {
          if (started) break;
          continue;
        }
        if (!started) {
          kept.push({ x: safe.x, y: seaLevel, z: safe.z });
          started = true;
          continue;
        }
        const prev = kept[kept.length - 1];
        const d = Math.hypot(safe.x - prev.x, safe.z - prev.z);
        if (d < 0.75 && i < ordered.length - 1) continue;
        const segSurfY = Math.max(seaLevel, riverYAt((prev.x + safe.x) * 0.5, (prev.z + safe.z) * 0.5) - 0.04);
        const segOk = isSegmentSafeWater(prev, safe, segMinDepth, segClearance)
          && !blockedByLowBridge(prev.x, prev.z, safe.x, safe.z, segSurfY, airDraft, halfBeam, normBridges);
        if (segOk) {
          kept.push({ x: safe.x, y: seaLevel, z: safe.z });
        } else {
          // Try a lateral deep-water detour around a corner shoal or headland before truncating the route!
          let detoured = false;
          if (d >= 18) {
            const mx = (prev.x + safe.x) * 0.5, mz = (prev.z + safe.z) * 0.5;
            const nx = -(safe.z - prev.z) / d, nz = (safe.x - prev.x) / d;
            const detourOffsets = [45, -45, 95, -95, 165, -165, 260, -260];
            for (let di = 0; di < detourOffsets.length; di++) {
              const offD = detourOffsets[di];
              const det = { x: mx + nx * offD, y: seaLevel, z: mz + nz * offD };
              const dSurf = Math.max(seaLevel, riverYAt(det.x, det.z) - 0.04);
              if (isSafeWater(det.x, det.z, segMinDepth, segClearance)
                  && isSegmentSafeWater(prev, det, segMinDepth, segClearance)
                  && isSegmentSafeWater(det, safe, segMinDepth, segClearance)
                  && !blockedByLowBridge(prev.x, prev.z, det.x, det.z, dSurf, airDraft, halfBeam, normBridges)
                  && !blockedByLowBridge(det.x, det.z, safe.x, safe.z, dSurf, airDraft, halfBeam, normBridges)) {
                kept.push(det);
                kept.push({ x: safe.x, y: seaLevel, z: safe.z });
                detoured = true;
                break;
              }
            }
          }
          if (detoured) continue;
          // Binary-search furthest safe point along `prev -> safe` right before shoal / bridge mouth and truncate!
          let lo = 0, hi = 1;
          for (let it = 0; it < 7; it++) {
            const mid = (lo + hi) * 0.5;
            const cand = { x: prev.x + (safe.x - prev.x) * mid, z: prev.z + (safe.z - prev.z) * mid };
            const cSurf = Math.max(seaLevel, riverYAt(cand.x, cand.z) - 0.04);
            if (isSafeWater(cand.x, cand.z, segMinDepth, segClearance)
                && isSegmentSafeWater(prev, cand, segMinDepth, segClearance)
                && !blockedByLowBridge(prev.x, prev.z, cand.x, cand.z, cSurf, airDraft, halfBeam, normBridges)) {
              lo = mid;
            } else {
              hi = mid;
            }
          }
          if (lo > 0.08) {
            const stopX = prev.x + (safe.x - prev.x) * lo;
            const stopZ = prev.z + (safe.z - prev.z) * lo;
            if (Math.hypot(stopX - prev.x, stopZ - prev.z) >= 8) {
              kept.push({ x: stopX, y: seaLevel, z: stopZ });
            }
          }
          break;
        }
      }
      return kept;
    };

    // Walk from whichever end starts in open safe water so inland river tails are truncated cleanly.
    const firstSafe = isSafeWater(rawPts[0].x, rawPts[0].z, minDepth, clearance);
    const lastSafe = isSafeWater(rawPts[rawPts.length - 1].x, rawPts[rawPts.length - 1].z, minDepth, clearance);
    let finalPts;
    if (!firstSafe && lastSafe) {
      finalPts = traceFrom(rawPts.slice().reverse()).reverse();
    } else {
      finalPts = traceFrom(rawPts);
      if (finalPts.length < 2 && lastSafe) {
        finalPts = traceFrom(rawPts.slice().reverse()).reverse();
      }
    }
    if (!finalPts || finalPts.length < 2) return null;
    let acc = 0;
    const pts = finalPts.map((p, idx) => {
      if (idx > 0) acc += Math.hypot(p.x - finalPts[idx - 1].x, p.z - finalPts[idx - 1].z);
      return { x: p.x, y: seaLevel, z: p.z, acc };
    });
    return acc >= 24 ? { pts, totalLen: acc } : null;
  };

  /**
   * Enforces bridge air-draft, horizontal span clearance, and wet river bed across fallback river routes
   * (used only in synthetic tests when `effectiveReaches` is empty).
   */
  const clampRiverPolyToSafeChannel = (poly, airDraft = 2.15, halfBeam = 1.5) => {
    if (!poly || !Array.isArray(poly.pts) || poly.pts.length < 2) return null;
    const runs = [];
    let cur = [];
    const flushRun = () => {
      if (cur.length >= 2) {
        let len = 0;
        const built = cur.map((p, idx) => {
          if (idx > 0) len += Math.hypot(p.x - cur[idx - 1].x, p.z - cur[idx - 1].z);
          return { ...p, acc: len };
        });
        if (len >= 65) runs.push({ pts: built, totalLen: len });
      }
      cur = [];
    };
    for (let i = 0; i < poly.pts.length; i++) {
      const p = poly.pts[i];
      const surfY = Number.isFinite(p.y) ? p.y : riverYAt(p.x, p.z);
      const ptBlocked = blockedByLowBridge(p.x, p.z, p.x, p.z, surfY, airDraft, halfBeam, normBridges)
        || (hasBedSampler && !riverSampleAt(p.x, p.z) && bedElevationAt(p.x, p.z) > surfY - 0.35);
      if (ptBlocked) {
        flushRun();
        continue;
      }
      if (cur.length > 0) {
        const prev = cur[cur.length - 1];
        const midSurfY = Math.max(prev.y ?? surfY, surfY, riverYAt((prev.x + p.x) * 0.5, (prev.z + p.z) * 0.5));
        if (blockedByLowBridge(prev.x, prev.z, p.x, p.z, midSurfY, airDraft, halfBeam, normBridges)) {
          flushRun();
          cur.push({ ...p, y: surfY });
          continue;
        }
      }
      cur.push({ ...p, y: surfY });
    }
    flushRun();
    if (!runs.length) return null;
    runs.sort((a, b) => b.totalLen - a.totalLen);
    return runs[0];
  };

  // Build (or reuse cached) topological graph of rendered `riverReaches` stations (pruning reaches narrower than
  // RIVER_BARGE_MIN_HALF_WIDTH or shallower than `depth < 0.55 m`, subdividing to dense `<= 3.2 m` spacing, and
  // indexing each component in a 64 m spatial cell grid for O(1) nearest-node lookup + memoized path routing).
  const MIN_RIVER_HW = RIVER_BARGE_MIN_HALF_WIDTH;
  const MIN_RIVER_DEPTH = 0.55;
  const DENSE_RIVER_STEP = 3.2;
  const minNavScale = 0.62;
  const minNavAir = archAirDraft(4, minNavScale);
  const minNavHalfBeam = archHalfBeam(4, minNavScale);

  const interpReachStation = (a, b, u) => {
    const estuaryT = a.estuaryT + (b.estuaryT - a.estuaryT) * u;
    const seaMouth = Boolean(a.seaMouth || b.seaMouth || estuaryT > 0.72);
    const rawWy = a.wy + (b.wy - a.wy) * u;
    const wy = seaMouth && estuaryT > 0.72
      ? seaLevel + (rawWy - seaLevel) * Math.max(0, (1 - estuaryT) / 0.28)
      : rawWy;
    return {
      wx: a.wx + (b.wx - a.wx) * u,
      wz: a.wz + (b.wz - a.wz) * u,
      hw: a.hw + (b.hw - a.hw) * u,
      wy,
      depth: a.depth + (b.depth - a.depth) * u,
      thalweg: a.thalweg + (b.thalweg - a.thalweg) * u,
      vx: (Number.isFinite(a.vx) && Number.isFinite(b.vx)) ? a.vx + (b.vx - a.vx) * u : (Number.isFinite(a.vx) ? a.vx : b.vx),
      vz: (Number.isFinite(a.vz) && Number.isFinite(b.vz)) ? a.vz + (b.vz - a.vz) * u : (Number.isFinite(a.vz) ? a.vz : b.vz),
      estuaryT,
      seaMouth,
    };
  };

  let riverGraph = null;
  if (parsedReachChains.length > 0) {
    const bridgeSig = bridgesSignature(normBridges);
    const waterKey = (typeof inlandWaterAt === 'function' ? inlandWaterAt : (terrain ?? null));
    let byBridge = null;
    if (waterKey && (typeof waterKey === 'object' || typeof waterKey === 'function') && parsedReachEntry.riverGraphsByWater) {
      byBridge = parsedReachEntry.riverGraphsByWater.get(waterKey);
      if (!byBridge) {
        byBridge = new Map();
        parsedReachEntry.riverGraphsByWater.set(waterKey, byBridge);
      }
    } else if (parsedReachEntry.riverGraphsNoWater) {
      byBridge = parsedReachEntry.riverGraphsNoWater;
    }
    riverGraph = byBridge?.get(bridgeSig) ?? null;
    if (!riverGraph) {
      const navSubChains = [];
      const riverGraphNodes = [];
      for (let ci = 0; ci < parsedReachChains.length; ci++) {
        const rawSts = parsedReachChains[ci];
        const dense = [];
        for (let i = 0; i < rawSts.length; i++) {
          if (i === 0) {
            dense.push(rawSts[0]);
            continue;
          }
          const a = rawSts[i - 1], b = rawSts[i];
          const segD = Math.hypot(b.wx - a.wx, b.wz - a.wz);
          const nSteps = Math.max(1, Math.ceil(segD / DENSE_RIVER_STEP));
          for (let k = 1; k <= nSteps; k++) {
            dense.push(k === nSteps ? b : interpReachStation(a, b, k / nSteps));
          }
        }
        let curSeg = [];
        const flushSub = () => {
          if (curSeg.length >= 3) {
            let len = 0, minHw = Infinity;
            for (let i = 0; i < curSeg.length; i++) {
              minHw = Math.min(minHw, curSeg[i].hw);
              if (i > 0) len += Math.hypot(curSeg[i].wx - curSeg[i - 1].wx, curSeg[i].wz - curSeg[i - 1].wz);
            }
            if (len >= 65) {
              const subIdx = navSubChains.length;
              const nodeIds = [];
              for (let i = 0; i < curSeg.length; i++) {
                const nid = riverGraphNodes.length;
                riverGraphNodes.push({
                  id: nid,
                  subIdx,
                  ...curSeg[i],
                  adj: [],
                  comp: -1,
                });
                nodeIds.push(nid);
                if (i > 0) {
                  const prevId = nodeIds[i - 1];
                  const w = Math.hypot(curSeg[i].wx - curSeg[i - 1].wx, curSeg[i].wz - curSeg[i - 1].wz);
                  riverGraphNodes[prevId].adj.push({ to: nid, w });
                  riverGraphNodes[nid].adj.push({ to: prevId, w });
                }
              }
              navSubChains.push({ stations: curSeg.slice(), nodeIds, length: len, minHw });
            }
          }
          curSeg = [];
        };
        for (let i = 0; i < dense.length; i++) {
          const s = dense[i];
          const prev = curSeg.length > 0 ? curSeg[curSeg.length - 1] : s;
          const midWy = Math.max(prev.wy, s.wy);
          const navOk = s.hw >= MIN_RIVER_HW
            && s.depth >= MIN_RIVER_DEPTH
            && !blockedByLowBridge(prev.wx, prev.wz, s.wx, s.wz, midWy, minNavAir, minNavHalfBeam, normBridges);
          if (navOk) curSeg.push(s);
          else flushSub();
        }
        flushSub();
      }

      // Link river confluences & junctions strictly where water ribbons overlap without crossing dry banks.
      for (let si = 0; si < navSubChains.length; si++) {
        const cA = navSubChains[si];
        const endCandidates = [cA.nodeIds[0], cA.nodeIds[cA.nodeIds.length - 1]];
        for (const aId of endCandidates) {
          const a = riverGraphNodes[aId];
          let bestId = -1, bestD = Infinity;
          for (let sj = 0; sj < navSubChains.length; sj++) {
            if (sj === si) continue;
            const cB = navSubChains[sj];
            for (let k = 0; k < cB.nodeIds.length; k++) {
              const bId = cB.nodeIds[k];
              const b = riverGraphNodes[bId];
              const d = Math.hypot(b.wx - a.wx, b.wz - a.wz);
              const maxJoin = Math.min(18, (a.hw + b.hw) * 0.95);
              if (d < bestD && d <= maxJoin && Math.abs(b.wy - a.wy) <= 1.2) {
                const mx = (a.wx + b.wx) * 0.5, mz = (a.wz + b.wz) * 0.5;
                if ((d <= 3.6 || riverSampleAt(mx, mz))
                    && !blockedByLowBridge(a.wx, a.wz, b.wx, b.wz, Math.max(a.wy, b.wy), minNavAir, minNavHalfBeam, normBridges)) {
                  bestD = d;
                  bestId = bId;
                }
              }
            }
          }
          if (bestId >= 0) {
            a.adj.push({ to: bestId, w: Math.max(0.1, bestD) });
            riverGraphNodes[bestId].adj.push({ to: aId, w: Math.max(0.1, bestD) });
          }
        }
      }

      const riverGraphComponents = [];
      for (let i = 0; i < riverGraphNodes.length; i++) {
        if (riverGraphNodes[i].comp >= 0) continue;
        const compId = riverGraphComponents.length;
        const queue = [i];
        riverGraphNodes[i].comp = compId;
        const members = [];
        let edgeSum = 0;
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (let q = 0; q < queue.length; q++) {
          const u = queue[q];
          members.push(u);
          const nu = riverGraphNodes[u];
          if (nu.wx < minX) minX = nu.wx;
          if (nu.wx > maxX) maxX = nu.wx;
          if (nu.wz < minZ) minZ = nu.wz;
          if (nu.wz > maxZ) maxZ = nu.wz;
          for (const e of nu.adj) {
            edgeSum += e.w;
            if (riverGraphNodes[e.to].comp < 0) {
              riverGraphNodes[e.to].comp = compId;
              queue.push(e.to);
            }
          }
        }
        const approxLen = edgeSum * 0.5;
        let cells = null;
        if (approxLen >= 65) {
          cells = new Map();
          for (let mi = 0; mi < members.length; mi++) {
            const nid = members[mi];
            const n = riverGraphNodes[nid];
            const cx = Math.floor(n.wx / RIVER_GRAPH_CELL_SIZE);
            const cz = Math.floor(n.wz / RIVER_GRAPH_CELL_SIZE);
            const cellKey = (cx + 32768) * 65536 + (cz + 32768);
            let bucket = cells.get(cellKey);
            if (!bucket) {
              bucket = [];
              cells.set(cellKey, bucket);
            }
            bucket.push(nid);
          }
        }
        riverGraphComponents.push({ id: compId, nodes: members, approxLen, minX, maxX, minZ, maxZ, cells });
      }

      riverGraph = { navSubChains, riverGraphNodes, riverGraphComponents, routeCache: new Map() };
      if (byBridge) {
        if (byBridge.size >= 8) byBridge.delete(byBridge.keys().next().value);
        byBridge.set(bridgeSig, riverGraph);
      }
    }
  }
  const riverGraphNodes = riverGraph?.riverGraphNodes ?? [];
  const riverGraphComponents = riverGraph?.riverGraphComponents ?? [];
  const riverRouteCache = riverGraph?.routeCache ?? null;

  const dijkstraRiverFrom = (startId) => {
    const N = riverGraphNodes.length;
    const dist = new Float64Array(N).fill(Infinity);
    const prev = new Int32Array(N).fill(-1);
    const visited = new Uint8Array(N);
    dist[startId] = 0;
    // Binary min-heap: O((V + E) log V) instead of O(V^2) linear scan (~700x faster on large river networks).
    const heapNode = [startId];
    const heapDist = [0];
    while (heapNode.length > 0) {
      const u = heapNode[0];
      const best = heapDist[0];
      const lastN = heapNode.pop();
      const lastD = heapDist.pop();
      if (heapNode.length > 0) {
        let i = 0;
        const len = heapNode.length;
        for (;;) {
          const l = (i << 1) + 1;
          if (l >= len) break;
          const r = l + 1;
          const c = (r < len && heapDist[r] < heapDist[l]) ? r : l;
          if (heapDist[c] >= lastD) break;
          heapNode[i] = heapNode[c];
          heapDist[i] = heapDist[c];
          i = c;
        }
        heapNode[i] = lastN;
        heapDist[i] = lastD;
      }
      if (visited[u]) continue;
      visited[u] = 1;
      const adj = riverGraphNodes[u].adj;
      for (let ei = 0; ei < adj.length; ei++) {
        const e = adj[ei];
        const nd = best + e.w;
        if (nd < dist[e.to]) {
          dist[e.to] = nd;
          prev[e.to] = u;
          let i = heapNode.length;
          heapNode.push(e.to);
          heapDist.push(nd);
          while (i > 0) {
            const p = (i - 1) >> 1;
            if (heapDist[p] <= nd) break;
            heapNode[i] = heapNode[p];
            heapDist[i] = heapDist[p];
            i = p;
          }
          heapNode[i] = e.to;
          heapDist[i] = nd;
        }
      }
    }
    return { dist, prev };
  };

  const buildDenseRouteFromNodePath = (nodePath, desiredScale) => {
    if (!nodePath || nodePath.length < 2) return null;
    const expanded = [];
    let minHw = Infinity;
    for (let i = 0; i < nodePath.length; i++) {
      const cur = riverGraphNodes[nodePath[i]];
      minHw = Math.min(minHw, cur.hw);
      if (i === 0) {
        expanded.push(cur);
        continue;
      }
      const prev = riverGraphNodes[nodePath[i - 1]];
      const segD = Math.hypot(cur.wx - prev.wx, cur.wz - prev.wz);
      const steps = Math.max(1, Math.ceil(segD / DENSE_RIVER_STEP));
      for (let k = 1; k <= steps; k++) {
        expanded.push(k === steps ? cur : interpReachStation(prev, cur, k / steps));
      }
    }
    const bargeBaseBeam = getTradeVesselArchetypeLite(4).beam || 3.0;
    const maxBeamScale = Math.max(0.58, (minHw - 0.55) / (bargeBaseBeam * 0.5));
    const effScale = Math.max(0.58, Math.min(desiredScale, maxBeamScale));
    const reqAir = archAirDraft(4, effScale);
    const reqHalfBeam = archHalfBeam(4, effScale);

    const runs = [];
    let curRun = [];
    const flush = () => {
      if (curRun.length >= 2) {
        let acc = 0;
        const pts = curRun.map((s, idx) => {
          if (idx > 0) acc += Math.hypot(s.wx - curRun[idx - 1].wx, s.wz - curRun[idx - 1].wz);
          return {
            x: s.wx,
            y: s.wy,
            z: s.wz,
            hw: s.hw,
            depth: s.depth,
            vx: s.vx,
            vz: s.vz,
            estuaryT: s.estuaryT,
            seaMouth: Boolean(s.seaMouth),
            acc,
          };
        });
        if (acc >= 65) runs.push({ pts, totalLen: acc, scale: effScale });
      }
      curRun = [];
    };
    for (let i = 0; i < expanded.length; i++) {
      const s = expanded[i];
      const prev = curRun.length > 0 ? curRun[curRun.length - 1] : s;
      const surfY = Math.max(prev.wy, s.wy);
      if (blockedByLowBridge(prev.wx, prev.wz, s.wx, s.wz, surfY, reqAir, reqHalfBeam, normBridges)) {
        flush();
        if (!blockedByLowBridge(s.wx, s.wz, s.wx, s.wz, s.wy, reqAir, reqHalfBeam, normBridges)) {
          curRun.push(s);
        }
      } else {
        curRun.push(s);
      }
    }
    flush();
    if (!runs.length) return null;
    runs.sort((a, b) => b.totalLen - a.totalLen);
    return runs[0];
  };

  const routeOnRiverGraph = (rawPairs, desiredScale = 0.96) => {
    if (!riverGraphNodes.length || !Array.isArray(rawPairs) || rawPairs.length < 2) return null;
    let routeKey = null;
    if (riverRouteCache) {
      const keyParts = [Math.round(desiredScale * 1e4), rawPairs.length];
      for (let i = 0; i < rawPairs.length; i++) {
        keyParts.push(Math.round(rawPairs[i].x * 10), Math.round(rawPairs[i].z * 10));
      }
      routeKey = keyParts.join(',');
      if (riverRouteCache.has(routeKey)) return riverRouteCache.get(routeKey);
    }
    const memo = (result) => {
      if (riverRouteCache && routeKey !== null) {
        if (riverRouteCache.size >= RIVER_ROUTE_CACHE_LIMIT) {
          riverRouteCache.delete(riverRouteCache.keys().next().value);
        }
        riverRouteCache.set(routeKey, result);
      }
      return result;
    };
    const worldPairs = rawPairs.map((p) => ({ x: ox + p.x, z: oz + p.z }));
    const sx = worldPairs[0].x, sz = worldPairs[0].z;
    const ex = worldPairs[worldPairs.length - 1].x, ez = worldPairs[worldPairs.length - 1].z;

    // Project a world point onto its closest node in `comp` within `maxR` using the 64 m spatial cell grid (O(1)).
    const closestInComp = (comp, wx, wz, maxR = 360) => {
      if (!comp.nodes.length || !comp.cells) return { nid: -1, d: Infinity };
      const dxBox = wx < comp.minX ? comp.minX - wx : (wx > comp.maxX ? wx - comp.maxX : 0);
      const dzBox = wz < comp.minZ ? comp.minZ - wz : (wz > comp.maxZ ? wz - comp.maxZ : 0);
      if (dxBox * dxBox + dzBox * dzBox > maxR * maxR) return { nid: -1, d: Infinity };
      const cx0 = Math.floor(wx / RIVER_GRAPH_CELL_SIZE);
      const cz0 = Math.floor(wz / RIVER_GRAPH_CELL_SIZE);
      const maxRing = Math.ceil(maxR / RIVER_GRAPH_CELL_SIZE) + 1;
      let bestId = -1;
      let bestDistSq = (maxR + 1e-6) * (maxR + 1e-6);
      const cells = comp.cells;
      for (let r = 0; r <= maxRing; r++) {
        for (let dz = -r; dz <= r; dz++) {
          for (let dx = -r; dx <= r; dx++) {
            if (r > 0 && Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
            const bucket = cells.get(((cx0 + dx + 32768) * 65536) + (cz0 + dz + 32768));
            if (!bucket) continue;
            for (let bi = 0; bi < bucket.length; bi++) {
              const nid = bucket[bi];
              const n = riverGraphNodes[nid];
              const ddx = n.wx - wx, ddz = n.wz - wz;
              const dSq = ddx * ddx + ddz * ddz;
              if (dSq < bestDistSq || (dSq === bestDistSq && (bestId < 0 || nid < bestId))) {
                bestDistSq = dSq;
                bestId = nid;
              }
            }
          }
        }
        if (bestId >= 0) {
          const minOuter = r * RIVER_GRAPH_CELL_SIZE;
          if (bestDistSq <= minOuter * minOuter) break;
        }
      }
      return bestId >= 0 ? { nid: bestId, d: Math.sqrt(bestDistSq) } : { nid: -1, d: Infinity };
    };

    // Keep snapped endpoints strictly bounded within the boat's `[pairs[0], pairs[last]]` corridor
    // rather than overshooting to dead-end tips of a reach.
    let bestComp = null;
    let bestScore = Infinity;
    for (let ci = 0; ci < riverGraphComponents.length; ci++) {
      const comp = riverGraphComponents[ci];
      if (comp.approxLen < 65) continue;
      const sHit = closestInComp(comp, sx, sz, 360);
      const eHit = closestInComp(comp, ex, ez, 360);
      let sNode = sHit.nid, sD = sHit.d;
      let eNode = eHit.nid, eD = eHit.d;
      // If a narrow/bridged end of the sim polyline lies slightly outside the navigable sub-reach,
      // clamp the start/end station strictly inward along `worldPairs` (never outward past the endpoints).
      if (sD > 260 || eD > 260) {
        const step = Math.max(1, Math.floor(worldPairs.length / 48));
        let firstIn = null, lastIn = null;
        for (let k = 0; k < worldPairs.length; k += step) {
          const hit = closestInComp(comp, worldPairs[k].x, worldPairs[k].z, 220);
          if (hit.d <= 220) {
            if (!firstIn) firstIn = hit;
            lastIn = hit;
          }
        }
        const tailHit = closestInComp(comp, ex, ez, 220);
        if (tailHit.d <= 220) {
          if (!firstIn) firstIn = tailHit;
          lastIn = tailHit;
        }
        if (firstIn && lastIn && firstIn.nid !== lastIn.nid) {
          sNode = firstIn.nid; sD = firstIn.d;
          eNode = lastIn.nid; eD = lastIn.d;
        }
      }
      if (sD > 360 || eD > 360 || sNode < 0 || eNode < 0 || sNode === eNode) continue;
      const score = sD + eD;
      if (score < bestScore) {
        bestScore = score;
        bestComp = { comp, compIdx: ci, sNode, eNode, sD, eD };
      }
    }
    if (!bestComp) return memo(null);

    const { dist, prev } = dijkstraRiverFrom(bestComp.sNode);
    const targetNode = bestComp.eNode;
    if (!Number.isFinite(dist[targetNode]) || dist[targetNode] < 65) return memo(null);

    const nodePath = [];
    const subIndices = new Set();
    for (let cur = targetNode; cur >= 0; cur = prev[cur]) {
      nodePath.push(cur);
      if (Number.isInteger(riverGraphNodes[cur]?.subIdx)) subIndices.add(riverGraphNodes[cur].subIdx);
      if (cur === bestComp.sNode) break;
    }
    if (nodePath[nodePath.length - 1] !== bestComp.sNode) return memo(null);
    nodePath.reverse();
    const built = buildDenseRouteFromNodePath(nodePath, desiredScale);
    if (!built) return memo(null);
    return memo({ ...built, compIdx: bestComp.compIdx, subIndices });
  };

  const harborBySlot = new Map();
  for (const h of snapshot?.harborFleet ?? []) {
    if (h?.slot) harborBySlot.set(h.slot, h);
  }

  // Track occupied sea berths & build a shared deduplicated harbor berth pool so multiple ships
  // never spawn on top of each other and inbound ships can reserve distinct docks or queue cleanly.
  const MIN_DOCK_BERTH_SPACING = 48.0;
  const occupiedBerths = [];
  const sharedHarborBerths = [];
  if (dockBerth && Number.isFinite(berthX) && Number.isFinite(berthZ)) {
    occupiedBerths.push({ x: berthX, z: berthZ, length: 22 });
  }
  const resolveUnoccupiedBerth = (rawX, rawZ, rot = 0, minDepth = -2.6, clearance = 16, reqAir = 16, reqHalfBeam = 2.5, minSpacing = MIN_DOCK_BERTH_SPACING, extraTaken = null, reqLength = 18) => {
    const pairClear = (b, cx, cz) => {
      const reqSep = Math.max(minSpacing, (reqLength + (b.length ?? 18)) * 1.1);
      return Math.hypot(b.x - cx, b.z - cz) >= reqSep;
    };
    const isClearSpot = (cx, cz) => (
      !blockedByLowBridge(cx, cz, cx, cz, seaLevel, reqAir, reqHalfBeam, normBridges)
      && occupiedBerths.every((b) => pairClear(b, cx, cz))
      && (!extraTaken || extraTaken.every((b) => pairClear(b, cx, cz)))
    );
    const safe0 = findNearestSafeWater(rawX, rawZ, minDepth, 0, 1800, clearance);
    if (safe0 && isClearSpot(safe0.x, safe0.z)) return safe0;
    const baseX = safe0 ? safe0.x : rawX;
    const baseZ = safe0 ? safe0.z : rawZ;
    const baseAng = rot || 0;
    const ring0 = Math.max(52, minSpacing + 4);
    for (const dist of [ring0, ring0 * 1.85, ring0 * 2.8, ring0 * 3.8, ring0 * 5.0, ring0 * 6.5, ring0 * 8.2]) {
      for (let a = 0; a < 16; a++) {
        // Alternate along-quay directions (+/-rot) first before fanning outward into the anchorage
        const step = (a & 1) ? -((a + 1) >> 1) : (a >> 1);
        const ang = baseAng + (step / 16) * Math.PI * 2;
        const qx = baseX + Math.sin(ang) * dist;
        const qz = baseZ - Math.cos(ang) * dist;
        if (isSafeWater(qx, qz, minDepth, clearance) && isClearSpot(qx, qz)) {
          return { x: qx, z: qz };
        }
        const nudged = findNearestSafeWater(qx, qz, minDepth, 0, 95, clearance);
        if (nudged && isClearSpot(nudged.x, nudged.z)) {
          return nudged;
        }
      }
    }
    return null;
  };
  const boardRotToShipYaw = (rawRot) => (Number.isFinite(rawRot) ? rawRot : 0);
  const seawardNormalForBerth = (bx, bz, rot = 0, hintX = 0, hintZ = 0) => {
    const hl = Math.hypot(hintX, hintZ);
    if (hl > 0.1) return { appX: hintX / hl, appZ: hintZ / hl };
    if (waterfrontGrid && waterfrontGrid.count > 0) {
      const wf = queryWaterfrontObstacle(waterfrontGrid, bx, bz, 30, tvWaterfrontScratch);
      if (wf.hit && (Math.abs(wf.nx) > 0.05 || Math.abs(wf.nz) > 0.05)) {
        return { appX: wf.nx, appZ: wf.nz };
      }
    }
    // Fall back to deeper-water side perpendicular to berth heading.
    const tx = Math.sin(rot), tz = -Math.cos(rot);
    const rx = -tz, rz = tx;
    if (hasBedSampler) {
      const dPos = bedElevationAt(bx + rx * 28, bz + rz * 28);
      const dNeg = bedElevationAt(bx - rx * 28, bz - rz * 28);
      if (dNeg < dPos) return { appX: -rx, appZ: -rz };
    }
    return { appX: rx, appZ: rz };
  };
  const registerHarborBerth = (rawX, rawZ, rot = 0, shore = true, berthClear = 18, reqAir = 16, reqHalfBeam = 2.5, reqLength = 22, appHintX = 0, appHintZ = 0, placeIdx = -1) => {
    if (!Number.isFinite(rawX) || !Number.isFinite(rawZ)) return null;
    const safe0 = findNearestBerthWater(rawX, rawZ, rot, -2.5, reqHalfBeam, reqLength, appHintX, appHintZ, berthClear);
    if (!safe0 || blockedByLowBridge(safe0.x, safe0.z, safe0.x, safe0.z, seaLevel, reqAir, reqHalfBeam, normBridges)) return null;
    const existing = sharedHarborBerths.find((b) => Math.hypot(b.x - safe0.x, b.z - safe0.z) < Math.max(MIN_DOCK_BERTH_SPACING, (reqLength + (b.length ?? 22)) * 1.1));
    if (existing) return existing;
    const norm = seawardNormalForBerth(safe0.x, safe0.z, rot, appHintX, appHintZ);
    // Keep clear of the player's primary dock berth
    if (dockBerth && Number.isFinite(berthX) && Number.isFinite(berthZ) && Math.hypot(berthX - safe0.x, berthZ - safe0.z) < MIN_DOCK_BERTH_SPACING) {
      const alt = resolveUnoccupiedBerth(safe0.x, safe0.z, rot, -2.5, berthClear, reqAir, reqHalfBeam, MIN_DOCK_BERTH_SPACING, sharedHarborBerths, reqLength);
      if (!alt) return null;
      const altNorm = seawardNormalForBerth(alt.x, alt.z, rot, appHintX, appHintZ);
      const rec = {
        key: `berth:${Math.round(alt.x)}:${Math.round(alt.z)}`,
        x: alt.x, y: seaLevel, z: alt.z, rot: rot || 0, shore: Boolean(shore),
        length: reqLength, appX: altNorm.appX, appZ: altNorm.appZ, place: placeIdx,
      };
      sharedHarborBerths.push(rec);
      return rec;
    }
    const rec = {
      key: `berth:${Math.round(safe0.x)}:${Math.round(safe0.z)}`,
      x: safe0.x, y: seaLevel, z: safe0.z, rot: rot || 0, shore: Boolean(shore),
      length: reqLength, appX: norm.appX, appZ: norm.appZ, place: placeIdx,
    };
    sharedHarborBerths.push(rec);
    return rec;
  };

  // Seed harbor berth pool from port waterfront piers/quays (`port.waterfront`, never `port.works` forts) and board ship berths.
  for (const w of rawWaterfront ?? []) {
    if (!w || (w.kind !== 'pier' && w.kind !== 'quay')) continue;
    if (w.kind === 'quay' && w.arches) continue;
    if (!Number.isFinite(w.x) || !Number.isFinite(w.z)) continue;
    const wx = w.x, wz = w.z;
    const yaw = Number.isFinite(w.yaw) ? w.yaw : 0;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const placeIdx = Number.isInteger(w.place) ? w.place : 0;
    if (w.kind === 'pier') {
      // Pier local +Z = (s, c) points inland, -Z = (-s, -c) points seaward; ships lie alongside flanks facing seaward.
      const sideOff = (w.width || 6) * 0.5 + 8.5;
      const lz = -(w.length || 20) * 0.18;
      const shipRot = wrapAnglePi(-yaw);
      for (const side of [-1, 1]) {
        const lx = side * sideOff;
        // Outward normal from pier flank is `side * (c, -s)`
        registerHarborBerth(wx + lx * c + lz * s, wz - lx * s + lz * c, shipRot, true, 16, 16, 2.5, 22, side * c, -side * s, placeIdx);
      }
    } else {
      // Quay face lies at local -Z; berth sits right seaward of masonry with ship heading parallel to quay local +X = (c, -s).
      const lz = -((w.length || 8) * 0.5 + 8.5);
      const shipRot = wrapAnglePi(Math.PI * 0.5 - yaw);
      // Outward seaward normal from quay face is local -Z = (-s, -c)
      registerHarborBerth(wx + lz * s, wz + lz * c, shipRot, true, 16, 16, 2.5, 22, -s, -c, placeIdx);
    }
  }
  for (const sh of snapshot?.ships ?? []) {
    const shPlace = Number.isInteger(sh.place) ? sh.place : (Number.isInteger(sh.port) ? sh.port : -1);
    if (Array.isArray(sh.portBerths)) {
      for (const b of sh.portBerths) registerHarborBerth(ox + b.x, oz + b.z, boardRotToShipYaw(b.rot), Boolean(b.shore), 18, 16, 2.5, 22, 0, 0, shPlace);
    }
    if (sh.berth) {
      registerHarborBerth(ox + sh.berth.x, oz + sh.berth.z, boardRotToShipYaw(sh.berth.rot), Boolean(sh.berth.shore), 18, 16, 2.5, 22, 0, 0, shPlace);
    }
  }

  const regionalRealm = regionalVesselStyleFor(region, port);
  const usedVesselNames = new Set();
  const pickRegionalSeaArch = (baseArch, seedNum, docked = false) => {
    if (regionalRealm === 'ancient-nile') return (seedNum % 2) === 0 ? 4 : 7;
    if (docked) return baseArch;
    if (regionalRealm === 'asia') return (seedNum % 5) < 3 ? 9 : baseArch;
    if (regionalRealm === 'indian') return (seedNum % 5) < 3 ? 7 : baseArch;
    if (regionalRealm === 'med') return (seedNum % 2) === 0 ? 8 : baseArch;
    return baseArch;
  };
  for (const sh of snapshot?.ships ?? []) {
    if (routes.length >= MAX_TRADE_VESSELS) break;
    const carrack = sh.kind === 'carrack' || sh.kind === 'hulk';
    const scale = sh.kind === 'carrack' ? 1.08 : sh.kind === 'hulk' ? 0.98 : sh.kind === 'great cog' ? 0.96 : 0.88;
    const baseArch = sh.phase === 'dock' ? (carrack ? 3 : 1) : (carrack ? 2 : 0);
    const archIdx = pickRegionalSeaArch(baseArch, Math.abs(sh.id | 0), sh.phase === 'dock');
    const reqAir = archAirDraft(archIdx, scale);
    const reqHalfBeam = archHalfBeam(archIdx, scale);
    const reqLength = (ARCHETYPE_SPECS[archIdx]?.length ?? 18) * scale;
    const minDepth = carrack ? -2.8 : -2.4;
    const clearance = carrack ? 20 : 14;
    const berthClear = carrack ? 22 : 16;
    const rawPoly = Array.isArray(sh.points) && sh.points.length >= 4
      ? buildPolylineRoute(parseFlatPairs(sh.points), { x: ox, z: oz }, () => seaLevel)
      : null;
    const poly = rawPoly ? clampSeaPolyToSafeWater(rawPoly, minDepth, clearance, reqAir, reqHalfBeam) : null;
    const shipBerths = [];
    const shPlace = Number.isInteger(sh.place) ? sh.place : (Number.isInteger(sh.port) ? sh.port : -1);
    const destAnchor = poly?.pts?.length ? poly.pts[poly.pts.length - 1] : (sh.berth ? { x: ox + sh.berth.x, z: oz + sh.berth.z } : null);
    if (Array.isArray(sh.portBerths)) {
      for (const b of sh.portBerths) {
        const reg = registerHarborBerth(ox + b.x, oz + b.z, boardRotToShipYaw(b.rot), Boolean(b.shore), berthClear, reqAir, reqHalfBeam, reqLength, 0, 0, shPlace);
        if (reg && !shipBerths.some((e) => e.key === reg.key)) shipBerths.push({ ...reg });
      }
    }
    for (const reg of sharedHarborBerths) {
      if (shipBerths.some((e) => e.key === reg.key)) continue;
      // Only include berths belonging to this destination harbor (within 1.4 km of destination or same board place).
      const samePlace = shPlace >= 0 && Number.isInteger(reg.place) && reg.place >= 0 ? (reg.place === shPlace) : true;
      const nearDest = !destAnchor || Math.hypot(reg.x - destAnchor.x, reg.z - destAnchor.z) < 1400;
      if (samePlace || nearDest) shipBerths.push({ ...reg });
    }
    if (!shipBerths.length) {
      for (const reg of sharedHarborBerths) shipBerths.push({ ...reg });
    }
    const portBerths = shipBerths;
    const shipIdent = localizeTradeVesselIdentity(
      { shipName: sh.shipName || '', homePort: sh.homePort || sh.from || '', from: sh.from || '', to: sh.to || '', kind: sh.kind || 'cog' },
      { role: 'ocean', region, port, seed: (sh.id | 0) + 17, archIdx, usedNames: usedVesselNames },
    );
    const shipMeta = {
      shipName: shipIdent.shipName,
      homePort: shipIdent.homePort,
      from: shipIdent.from,
      to: shipIdent.to,
      place: shPlace,
      kind: shipIdent.kind || sh.kind || 'cog',
      ...(shipIdent.crown ? { crown: shipIdent.crown } : {}),
      tonnage: sh.tonnage || 0,
      cargo: sh.cargo ? { ...sh.cargo } : {},
      load: sh.load ? { ...sh.load } : {},
      captain: sh.captain ?? null,
      merchant: sh.merchant ?? null,
      crew: Array.isArray(sh.crew) ? sh.crew : [],
      pilot: sh.captain ?? null,
      ...(Number.isFinite(sh.hullCond) ? { hullCond: sh.hullCond } : {}),
      ...(Number.isFinite(sh.voyageDays) ? { voyageDays: sh.voyageDays } : {}),
      ...(sh.quarantined ? { quarantined: true } : {}),
      ...(sh.expedition ? { expedition: true } : {}),
      ...(Number.isFinite(sh.houseHue) ? { houseHue: sh.houseHue } : {}),
    };
    if (sh.quarantined) {
      // Hold quarantined ships strictly in the outer roadstead anchorage flying the yellow-and-black Quarantine Jack.
      const qAnchor = sh.berth ? { x: ox + sh.berth.x, z: oz + sh.berth.z } : (destAnchor ?? { x: ox, z: oz });
      let qSpot = null;
      for (let dist = 210; dist <= 520 && !qSpot; dist += 65) {
        for (let a = 0; a < 16 && !qSpot; a++) {
          const ang = (a / 16) * Math.PI * 2 + (hashU32(sh.id | 0, 73) % 16) * 0.39;
          const ax = qAnchor.x + Math.cos(ang) * dist, az = qAnchor.z + Math.sin(ang) * dist;
          if (!isSafeWater(ax, az, minDepth, berthClear)) continue;
          if (occupiedBerths.some((e) => Math.hypot(e.x - ax, e.z - az) < 55)) continue;
          qSpot = { x: ax, z: az, rot: ang + Math.PI * 0.5 };
        }
      }
      if (qSpot) {
        occupiedBerths.push({ x: qSpot.x, z: qSpot.z, length: reqLength });
        routes.push({
          id: `ship:${sh.id}`, shipId: sh.id, mode: 'sea', phase: 'dock',
          archetype: carrack ? 3 : 1,
          scale,
          depart: sh.t0 ?? 0, arrive: sh.t1 ?? 1, until: sh.until ?? 0, waited: sh.waited ?? 0, bi: sh.bi ?? -1,
          berth: { key: `quarantine:${sh.id}`, x: qSpot.x, y: seaLevel, z: qSpot.z, rot: qSpot.rot, shore: false, anchored: true, length: reqLength, appX: 0, appZ: 0, place: shPlace },
          portBerths,
          pts: poly?.pts ?? null, totalLen: poly?.totalLen ?? 0,
          phaseOffset: (hashU32(sh.id | 0, 17) % 1000) / 1000,
          ...shipMeta,
        });
        continue;
      }
    }
    if (sh.phase === 'dock' && sh.berth) {
      const berthYaw = boardRotToShipYaw(sh.berth.rot);
      const safeB = resolveUnoccupiedBerth(
        ox + sh.berth.x, oz + sh.berth.z, berthYaw, -2.5, berthClear, reqAir, reqHalfBeam, MIN_DOCK_BERTH_SPACING, null, reqLength,
      );
      if (!safeB) continue;
      occupiedBerths.push({ x: safeB.x, z: safeB.z, length: reqLength });
      const matched = portBerths.find((b) => Math.hypot(b.x - safeB.x, b.z - safeB.z) < 36) || null;
      const bNorm = matched
        ? { appX: matched.appX ?? 0, appZ: matched.appZ ?? 0 }
        : seawardNormalForBerth(safeB.x, safeB.z, berthYaw);
      const matchedKey = matched?.key ?? `berth:${Math.round(safeB.x)}:${Math.round(safeB.z)}`;
      routes.push({
        id: `ship:${sh.id}`, shipId: sh.id, mode: 'sea', phase: 'dock',
        archetype: archIdx,
        scale,
        depart: sh.t0 ?? 0, arrive: sh.t1 ?? 1, until: sh.until ?? 0, waited: sh.waited ?? 0, bi: sh.bi ?? -1,
        berth: {
          key: matchedKey, x: safeB.x, y: seaLevel, z: safeB.z,
          rot: matched ? matched.rot : berthYaw, shore: Boolean(sh.berth.shore),
          length: reqLength, appX: bNorm.appX, appZ: bNorm.appZ, place: shPlace,
        },
        portBerths,
        pts: poly?.pts ?? null, totalLen: poly?.totalLen ?? 0,
        phaseOffset: (hashU32(sh.id | 0, 17) % 1000) / 1000,
        ...shipMeta,
      });
      continue;
    }
    if (!poly) continue;
    routes.push({
      id: `ship:${sh.id}`, shipId: sh.id, mode: 'sea', phase: sh.phase === 'out' ? 'out' : 'in',
      archetype: archIdx,
      scale,
      depart: sh.t0 ?? 0, arrive: sh.t1 ?? 1, until: sh.until ?? 0, waited: sh.waited ?? 0, bi: sh.bi ?? -1,
      berth: null,
      portBerths,
      pts: poly.pts, totalLen: poly.totalLen,
      phaseOffset: (hashU32(sh.id | 0, 29) % 1000) / 1000,
      ...shipMeta,
    });
  }

  // Synthesize primary deep-water harbor roadstead moorings & local shuttles BEFORE inland caravans/riverboats
  // so every loop strictly obeys `routes.length < MAX_TRADE_VESSELS` without evicting harbor vessels.
  const harbors = (places ?? []).filter((p) => p && (p.harbor || p.harbour));
  const fallbackCoastal = harbors.length === 0
    ? (places ?? []).filter((p) =>
        p && !p.riverside && (p.kind === 'capital' || p.kind === 'town')
        && findNearestSafeWater(p.x, p.z, -2.6, 0, 420, 16) !== null)
    : [];
  const seaHarbors = harbors.length ? harbors : fallbackCoastal;
  const primary = seaHarbors[0]
    || (dockBerth && Number.isFinite(berthX) && Number.isFinite(berthZ) ? { x: berthX, z: berthZ, kind: 'town', harbor: true } : null);
  if (primary && routes.length < MAX_TRADE_VESSELS) {
    const hx = primary.x, hz = primary.z;
    if (regionalRealm !== 'ancient-nile' && regionalRealm !== 'indigenous' && regionalRealm !== 'desolate') {
      let addedAnchor = 0;
      const anchorSpots = [];
      for (let dist = 190; dist <= 640 && addedAnchor < 4 && routes.length < MAX_TRADE_VESSELS; dist += 90) {
        for (let a = 0; a < 16 && addedAnchor < 4 && routes.length < MAX_TRADE_VESSELS; a++) {
          const ang = (a / 16) * Math.PI * 2 + dist * 0.017;
          const ax = hx + Math.cos(ang) * dist;
          const az = hz + Math.sin(ang) * dist;
          const baseRoadArch = (addedAnchor % 2 === 0) ? 3 : 1;
          const arch = pickRegionalSeaArch(baseRoadArch, addedAnchor + 1, false);
          const archScale = arch === 3 ? 1.04 : arch >= 7 ? 0.96 : 0.94;
          if (!isSafeWater(ax, az, -3.0, 22)) continue;
          if (blockedByLowBridge(ax, az, ax, az, seaLevel, archAirDraft(arch, archScale), archHalfBeam(arch, archScale), normBridges)) continue;
          if (dockBerth && Number.isFinite(berthX) && Number.isFinite(berthZ) && Math.hypot(berthX - ax, berthZ - az) < 85) continue;
          if (occupiedBerths.some((e) => Math.hypot(e.x - ax, e.z - az) < 60)) continue;
          if (anchorSpots.some((e) => Math.hypot(e.x - ax, e.z - az) < 80)) continue;
          anchorSpots.push({ x: ax, z: az });
          occupiedBerths.push({ x: ax, z: az });
          const slotId = `roadstead:${addedAnchor}`;
          const hf = harborBySlot.get(slotId);
          const roadIdent = localizeTradeVesselIdentity(
            { shipName: hf?.shipName || '', homePort: hf?.homePort || '', kind: arch === 3 ? 'carrack' : 'great cog' },
            { role: 'ocean', region, port, seed: addedAnchor + 311, archIdx: arch, usedNames: usedVesselNames },
          );
          routes.push({
            id: slotId, mode: 'sea', phase: 'dock',
            archetype: arch, scale: archScale,
            depart: 0, arrive: 1,
            berth: { x: ax, y: seaLevel, z: az, rot: ang + Math.PI * 0.5 + (addedAnchor * 0.35) },
            pts: null, totalLen: 0,
            phaseOffset: ((hashU32(addedAnchor + 11, 71) % 1000) / 1000),
            shipName: roadIdent.shipName,
            homePort: roadIdent.homePort,
            kind: roadIdent.kind || (arch === 3 ? 'carrack' : 'great cog'),
            ...(roadIdent.crown ? { crown: roadIdent.crown } : {}),
            captain: hf?.captain ?? null,
            merchant: hf?.merchant ?? null,
            crew: Array.isArray(hf?.crew) ? hf.crew : [],
            pilot: hf?.captain ?? null,
          });
          addedAnchor++;
        }
      }
    }

    const harborShuttleCount = routes.filter((r) => r.id.startsWith('harbor:')).length;
    if (regionalRealm !== 'indigenous' && regionalRealm !== 'desolate' && harborShuttleCount < 4 && routes.length < MAX_TRADE_VESSELS) {
      const candidateTracks = [];
      if (regionalRealm === 'ancient-nile' && region) {
        // Synthesize calm north-south Nile fairway lanes (staggered laterally across the broad channel)
        // for Old Kingdom oared barques (arch 4) and lateen Nile feluccas (arch 7).
        const sRad = ((region.shoreBearing ?? 270) * Math.PI) / 180;
        const inX = Math.sin(sRad), inZ = -Math.cos(sRad);
        const alX = Math.cos(sRad), alZ = Math.sin(sRad);
        const lanes = [
          { off: -92, a0: -1750, a1: 1750, dir: 1 },
          { off: 78, a0: 1750, a1: -1750, dir: -1 },
          { off: -28, a0: -1600, a1: 1650, dir: 1 },
          { off: 112, a0: 1400, a1: -1550, dir: -1 },
          { off: -125, a0: -1450, a1: 1550, dir: 1 },
          { off: 34, a0: 1550, a1: -1650, dir: -1 },
        ];
        for (const lane of lanes) {
          const pts = [];
          const steps = 14;
          for (let s = 0; s <= steps; s++) {
            const along = lane.a0 + (lane.a1 - lane.a0) * (s / steps);
            const cIn = -120 + 180 * Math.sin(along / 1280) + 65 * Math.cos(along / 640);
            const inland = cIn + lane.off;
            const wx = (region.x ?? 0) + alX * along + inX * inland;
            const wz = (region.z ?? 0) + alZ * along + inZ * inland;
            if (isSafeWater(wx, wz, -2.0, 14)) pts.push({ x: wx, z: wz });
          }
          if (pts.length >= 4) candidateTracks.push(pts);
        }
      }
      for (let i = 0; i < seaHarbors.length; i++) {
        for (let j = i + 1; j < seaHarbors.length; j++) {
          const a = findNearestSafeWater(seaHarbors[i].x, seaHarbors[i].z, -2.0, 70, 520, 14);
          const b = findNearestSafeWater(seaHarbors[j].x, seaHarbors[j].z, -2.0, 70, 520, 14);
          if (!a || !b) continue;
          const mid = findNearestSafeWater((a.x + b.x) * 0.5, (a.z + b.z) * 0.5, -2.2, 0, 420, 14);
          if (!mid) continue;
          if (Math.hypot(b.x - a.x, b.z - a.z) >= 240
              && isSegmentSafeWater(a, mid, -1.8, 12)
              && isSegmentSafeWater(mid, b, -1.8, 12)
              && !blockedByLowBridge(a.x, a.z, mid.x, mid.z, seaLevel, 16.0, 2.5, normBridges)
              && !blockedByLowBridge(mid.x, mid.z, b.x, b.z, seaLevel, 16.0, 2.5, normBridges)) {
            candidateTracks.push([a, mid, b]);
          }
        }
      }
      for (let band = 0; band < 6 && candidateTracks.length < 7; band++) {
        const radius = 260 + band * 165;
        const arc0 = (band * 0.95) - 1.2;
        const rawWaypoints = [];
        for (let step = 0; step < 5; step++) {
          const ang = arc0 + step * 0.42;
          const wx = hx + Math.cos(ang) * radius;
          const wz = hz + Math.sin(ang) * radius;
          if (isSafeWater(wx, wz, -2.0, 14) && !blockedByLowBridge(wx, wz, wx, wz, seaLevel, 16.0, 2.5, normBridges)) {
            rawWaypoints.push({ x: wx, z: wz });
          }
        }
        const safeTrack = [];
        for (const wp of rawWaypoints) {
          const prev = safeTrack[safeTrack.length - 1];
          if (!prev || (isSegmentSafeWater(prev, wp, -1.8, 12) && !blockedByLowBridge(prev.x, prev.z, wp.x, wp.z, seaLevel, 16.0, 2.5, normBridges))) {
            safeTrack.push(wp);
          }
        }
        if (safeTrack.length >= 2) candidateTracks.push(safeTrack);
      }

      let addedShuttles = 0;
      const maxShuttles = regionalRealm === 'ancient-nile' ? 6 : 5;
      for (let ti = 0; ti < candidateTracks.length && addedShuttles < maxShuttles && routes.length < MAX_TRADE_VESSELS; ti++) {
        const raw = candidateTracks[ti];
        const baseShuttleArch = (ti % 2 === 0) ? 6 : 5;
        const arch = pickRegionalSeaArch(baseShuttleArch, ti + 1, false);
        const archScale = arch === 4 ? 1.04 : arch === 5 ? 0.96 : arch >= 7 ? 0.86 : 1.0;
        const reqAir = archAirDraft(arch, archScale);
        const reqHalfBeam = archHalfBeam(arch, archScale);
        let acc = 0;
        let bridgeBlocked = false;
        const linePts = raw.map((p, idx) => {
          if (idx > 0) {
            acc += Math.hypot(p.x - raw[idx - 1].x, p.z - raw[idx - 1].z);
            if (blockedByLowBridge(raw[idx - 1].x, raw[idx - 1].z, p.x, p.z, seaLevel, reqAir, reqHalfBeam, normBridges)) {
              bridgeBlocked = true;
            }
          }
          return { x: p.x, y: seaLevel, z: p.z, acc };
        });
        if (bridgeBlocked || acc < 120) continue;
        const slotId = `harbor:${ti}`;
        const hf = harborBySlot.get(slotId) || harborBySlot.get(`harbor:${ti % 6}`);
        const shuttleIdent = localizeTradeVesselIdentity(
          { shipName: hf?.shipName || '', homePort: hf?.homePort || '', kind: arch === 6 ? 'barque' : 'caravel' },
          { role: 'shuttle', region, port, seed: ti + 503, archIdx: arch, usedNames: usedVesselNames },
        );
        routes.push({
          id: slotId, mode: 'sea', phase: 'shuttle',
          archetype: arch, scale: archScale,
          depart: 0, arrive: 1, berth: null,
          pts: linePts, totalLen: acc,
          phaseOffset: ((hashU32(ti + 5, 97) % 1000) / 1000),
          shipName: shuttleIdent.shipName,
          homePort: shuttleIdent.homePort,
          kind: shuttleIdent.kind || (arch === 6 ? 'barque' : 'caravel'),
          ...(shuttleIdent.crown ? { crown: shuttleIdent.crown } : {}),
          captain: hf?.captain ?? null,
          merchant: hf?.merchant ?? null,
          crew: Array.isArray(hf?.crew) ? hf.crew : [],
          pilot: hf?.captain ?? null,
        });
        addedShuttles++;
      }
    }
  }

  // The board's ferries (`snapshot.ferries`, W.ferries) on their crossings between harbours the roads go far round: a
  // harbour barque each, along the sea route the model gave her, kept to water she floats in and bridges she clears.
  const unroutedFerries = [];
  for (const f of Array.isArray(snapshot?.ferries) ? snapshot.ferries : []) {
    if (routes.length >= MAX_TRADE_VESSELS) break;
    if (!f || !Array.isArray(f.points) || f.points.length < 4) continue;
    const arch = 6, archScale = 0.9;
    const rawPoly = buildPolylineRoute(parseFlatPairs(f.points), { x: ox, z: oz }, () => seaLevel);
    const poly = rawPoly ? clampSeaPolyToSafeWater(rawPoly, -1.8, 10, archAirDraft(arch, archScale), archHalfBeam(arch, archScale)) : null;
    if (!poly || !(poly.totalLen >= 120)) { unroutedFerries.push(f.id); continue; }
    const ferryIdent = localizeTradeVesselIdentity(
      { shipName: f.shipName || '', homePort: f.homePort || '', from: f.from || '', to: f.to || '', kind: 'ferry' },
      { role: 'ferry', region, port, seed: (f.id | 0) + 701, number: f.id ?? (routes.length + 1), archIdx: arch, usedNames: usedVesselNames },
    );
    routes.push({
      id: `ferry:${f.id}`, ferryId: f.id, caravanKey: f.key ?? null, mode: 'sea', phase: 'shuttle',
      archetype: arch, scale: archScale,
      depart: f.depart ?? 0, arrive: Math.max((f.depart ?? 0) + 0.25, f.arrive ?? 1),
      berth: null,
      shipName: ferryIdent.shipName,
      homePort: ferryIdent.homePort,
      from: ferryIdent.from,
      to: ferryIdent.to,
      kind: ferryIdent.kind || 'ferry',
      ...(ferryIdent.crown ? { crown: ferryIdent.crown } : {}),
      cargo: f.cargo && typeof f.cargo === 'object' ? { ...f.cargo } : (f.good ? { [f.good]: f.qty || 1 } : {}),
      captain: f.pilot ?? null,
      merchant: null,
      crew: Array.isArray(f.crew) ? f.crew : [],
      pilot: f.pilot ?? null,
      pts: poly.pts, totalLen: poly.totalLen,
      phaseOffset: Number.isFinite(f.phaseOffset) ? f.phaseOffset : (hashU32((f.id ?? 0) + 9, 83) % 1000) / 1000,
    });
  }
  if (unroutedFerries.length && typeof console !== 'undefined' && typeof console.debug === 'function') {
    console.debug(`trade-vessels: ${unroutedFerries.length} of the board's ferries find no safe water on their crossing (${unroutedFerries.slice(0, 6).join(', ')})`);
  }

  const coveredRiverSubIndices = new Set();
  const coveredRiverComps = new Map(); // compKey -> count of board river boats on this component/channel

    const coveredSeaCorridors = new Map();
    const offsetSeaPolyLateral = (basePoly, lateralM, reqAir, reqHalfBeam) => {
      if (!basePoly || !Array.isArray(basePoly.pts) || basePoly.pts.length < 3 || Math.abs(lateralM) < 4) return basePoly;
      const src = basePoly.pts;
      const total = Math.max(1, basePoly.totalLen || 1);
      const outPts = [];
      let acc = 0;
      for (let i = 0; i < src.length; i++) {
        const p = src[i];
        const prev = src[Math.max(0, i - 1)];
        const next = src[Math.min(src.length - 1, i + 1)];
        const dx = next.x - prev.x, dz = next.z - prev.z;
        const len = Math.hypot(dx, dz) || 1;
        const nx = -dz / len, nz = dx / len;
        const u = Math.max(0, Math.min(1, (p.acc ?? 0) / total));
        // Taper smoothly to zero at harbor approaches/endpoints while spreading open-sea tracks naturally.
        const taper = Math.sin(Math.PI * u);
        const shift = lateralM * taper * taper;
        let px = p.x + nx * shift, pz = p.z + nz * shift;
        if (Math.abs(shift) >= 2 && (!isSafeWater(px, pz, -2.2, 14) || blockedByLowBridge(px, pz, px, pz, seaLevel, reqAir, reqHalfBeam, normBridges))) {
          px = p.x; pz = p.z;
        }
        if (i > 0) acc += Math.hypot(px - outPts[i - 1].x, pz - outPts[i - 1].z);
        outPts.push({ x: px, y: p.y, z: pz, acc });
      }
      return { pts: outPts, totalLen: acc };
    };
    const seaCorridorKey = (c, poly) => (c.origin != null && c.dest != null)
      ? `sea:${c.origin}>${c.dest}`
      : `sea:${Math.round(poly.pts[0].x / 100)},${Math.round(poly.pts[0].z / 100)}>${Math.round(poly.pts[poly.pts.length - 1].x / 100)},${Math.round(poly.pts[poly.pts.length - 1].z / 100)}`;

    for (const c of snapshot?.list ?? []) {
      if (routes.length >= MAX_TRADE_VESSELS) break;
      if (c.mode !== 'sea' && c.mode !== 'river') continue;
      if (!Array.isArray(c.points) || c.points.length < 4) continue;
      const isRiver = c.mode === 'river';
      const stableKeyStr = String(c.key ?? `${c.from ?? ''}>${c.to ?? ''}:${c.depart ?? c.index ?? 0}`);
      let stableKeyHash = 2166136261;
      for (let ki = 0; ki < stableKeyStr.length; ki++) {
        stableKeyHash = Math.imul(stableKeyHash ^ stableKeyStr.charCodeAt(ki), 16777619) >>> 0;
      }
      const seaArchetype = [5, 0, 2, 5][hashU32(stableKeyHash, 41) & 3];
      const archIdx = isRiver ? 4 : seaArchetype;
      let scale = isRiver ? (0.94 + (hashU32(stableKeyHash, 43) % 7) * 0.01) : seaArchetype === 5 ? 0.92 : 0.94;
      const pairs = parseFlatPairs(c.points);
      let poly = null;
      const reqAir = archAirDraft(archIdx, scale);
      const reqHalfBeam = archHalfBeam(archIdx, scale);
      if (isRiver && parsedReachChains.length > 0) {
        poly = routeOnRiverGraph(pairs, scale);
        if (poly?.scale) scale = poly.scale;
      } else {
        const rawPoly = buildPolylineRoute(pairs, { x: ox, z: oz }, isRiver ? riverYAt : () => seaLevel);
        poly = rawPoly
          ? (isRiver
              ? clampRiverPolyToSafeChannel(rawPoly, reqAir, reqHalfBeam)
              : clampSeaPolyToSafeWater(rawPoly, -2.2, 14, reqAir, reqHalfBeam))
          : null;
      }
      if (!poly) continue;
      let phaseOffset = Number.isFinite(c.phaseOffset) ? c.phaseOffset : (hashU32(stableKeyHash, 53) % 1000) / 1000;
      let convoyGroup = null;
      let convoySlot = -1;
      if (isRiver) {
        if (poly.subIndices) for (const si of poly.subIndices) coveredRiverSubIndices.add(si);
        convoyGroup = Number.isInteger(poly.compIdx)
          ? `comp:${poly.compIdx}`
          : `poly:${Math.round(poly.pts[0].x / 25)},${Math.round(poly.pts[0].z / 25)}:${Math.round(poly.pts[poly.pts.length - 1].x / 25)},${Math.round(poly.pts[poly.pts.length - 1].z / 25)}`;
        convoySlot = coveredRiverComps.get(convoyGroup) ?? 0;
        coveredRiverComps.set(convoyGroup, convoySlot + 1);
        phaseOffset = (phaseOffset + convoySlot * 0.381966) % 1.0;
      } else {
        convoyGroup = seaCorridorKey(c, poly);
        convoySlot = coveredSeaCorridors.get(convoyGroup) ?? 0;
        coveredSeaCorridors.set(convoyGroup, convoySlot + 1);
        if (convoySlot > 0) {
          const laneSide = (convoySlot & 1) ? 1 : -1;
          const laneBand = Math.ceil(convoySlot / 2);
          const latM = laneSide * Math.min(85, 28 * laneBand + ((stableKeyHash % 13) - 6));
          poly = offsetSeaPolyLateral(poly, latM, reqAir, reqHalfBeam);
          phaseOffset = (phaseOffset + convoySlot * 0.381966) % 1.0;
        }
      }
      const cargoObj = (c.cargo && typeof c.cargo === 'object')
        ? { ...c.cargo }
        : (c.good ? { [c.good]: c.qty || 1 } : {});
      const caravanKeys = Array.isArray(c.caravanKeys) && c.caravanKeys.length > 0
        ? c.caravanKeys.slice()
        : (c.key != null ? [c.key] : []);
      const caravanIdent = localizeTradeVesselIdentity(
        {
          shipName: c.shipName || '',
          homePort: c.homePort || '',
          from: c.from || '',
          to: c.to || '',
          kind: isRiver ? 'river barge' : seaArchetype === 5 ? 'caravel' : seaArchetype === 2 ? 'carrack' : 'cog',
        },
        {
          role: isRiver ? 'river' : 'ocean',
          region,
          port,
          seed: stableKeyHash,
          number: (convoySlot >= 0 ? convoySlot : 0) + 1,
          archIdx,
          usedNames: usedVesselNames,
        },
      );
      routes.push({
        id: `caravan:${c.key ?? c.index}`, caravanKey: c.key ?? null, caravanKeys, mode: c.mode, phase: 'caravan',
        archetype: archIdx,
        scale,
        depart: c.depart ?? 0, arrive: Math.max((c.depart ?? 0) + 0.1, c.arrive ?? 1),
        berth: null,
        shipName: caravanIdent.shipName,
        homePort: caravanIdent.homePort,
        ...(caravanIdent.from ? { from: caravanIdent.from } : {}),
        ...(caravanIdent.to ? { to: caravanIdent.to } : {}),
        kind: caravanIdent.kind || (isRiver ? 'river barge' : seaArchetype === 5 ? 'caravel' : seaArchetype === 2 ? 'carrack' : 'cog'),
        ...(caravanIdent.crown ? { crown: caravanIdent.crown } : {}),
        cargo: cargoObj,
        captain: c.captain ?? null,
        merchant: c.merchant ?? null,
        crew: Array.isArray(c.crew) ? c.crew : [],
        pilot: c.pilot ?? c.captain ?? null,
        oarsmen: Number.isFinite(c.oarsmen) ? c.oarsmen : 0,
        pts: poly.pts, totalLen: poly.totalLen,
        phaseOffset,
        convoyGroup,
        convoySlot,
      });
    }

  // Canonical sim-driven manned river boats (`snapshot.riverBoats` from BOARD_MODEL), snapped & routed strictly
  // along rendered `riverReaches` centerlines (`<= 3.2 m` spacing) whenever `parsedReachChains` is present.
  const simRiverBoats = Array.isArray(snapshot?.riverBoats) ? snapshot.riverBoats : [];
  const unroutedRiverBoats = [];
  for (let ri = 0; ri < simRiverBoats.length && routes.length < MAX_TRADE_VESSELS; ri++) {
    const rb = simRiverBoats[ri];
    if (!rb || !Array.isArray(rb.points) || rb.points.length < 4) continue;
    let rbScale = Number.isFinite(rb.scale) ? Math.max(0.92, Math.min(1.04, rb.scale)) : 0.96;
    const pairs = parseFlatPairs(rb.points);
    let poly = null;
    if (parsedReachChains.length > 0) {
      poly = routeOnRiverGraph(pairs, rbScale);
      if (poly?.scale) rbScale = poly.scale;
    } else {
      const reqAir = archAirDraft(4, rbScale);
      const reqHalfBeam = archHalfBeam(4, rbScale);
      const rawPoly = buildPolylineRoute(pairs, { x: ox, z: oz }, riverYAt);
      poly = rawPoly ? clampRiverPolyToSafeChannel(rawPoly, reqAir, reqHalfBeam) : null;
    }
    if (!poly) { unroutedRiverBoats.push(rb.id ?? ri); continue; }
    let phaseOffset = Number.isFinite(rb.phaseOffset)
      ? rb.phaseOffset
      : ((hashU32((rb.id ?? ri) + 3, 61) % 1000) / 1000);
    if (poly.subIndices) for (const si of poly.subIndices) coveredRiverSubIndices.add(si);
    const convoyGroup = Number.isInteger(poly.compIdx)
      ? `comp:${poly.compIdx}`
      : `poly:${Math.round(poly.pts[0].x / 25)},${Math.round(poly.pts[0].z / 25)}:${Math.round(poly.pts[poly.pts.length - 1].x / 25)},${Math.round(poly.pts[poly.pts.length - 1].z / 25)}`;
    const convoySlot = coveredRiverComps.get(convoyGroup) ?? 0;
    coveredRiverComps.set(convoyGroup, convoySlot + 1);
    phaseOffset = (phaseOffset + convoySlot * 0.381966) % 1.0;
    const rbCargo = rb.cargo && typeof rb.cargo === 'object'
      ? { ...rb.cargo }
      : (rb.good ? { [rb.good]: rb.qty || 2 } : {});
    const rbNumber = rb.id ?? (ri + 1);
    const riverIdent = localizeTradeVesselIdentity(
      { shipName: rb.shipName || '', homePort: rb.homePort || '', from: rb.from || '', to: rb.to || '', kind: 'river barge' },
      { role: 'river', region, port, seed: (rb.id ?? ri) + 907, number: rbNumber, archIdx: 4, usedNames: usedVesselNames },
    );
    routes.push({
      id: `riverBoat:${rb.id ?? ri}`,
      riverBoatId: rb.id ?? ri,
      caravanKey: rb.key ?? null,
      mode: 'river',
      phase: rb.phase || 'shuttle',
      archetype: 4,
      scale: rbScale,
      depart: rb.depart ?? 0,
      arrive: Math.max((rb.depart ?? 0) + 0.25, rb.arrive ?? 1),
      berth: null,
      shipName: riverIdent.shipName,
      homePort: riverIdent.homePort,
      from: riverIdent.from,
      to: riverIdent.to,
      kind: riverIdent.kind || 'river barge',
      ...(riverIdent.crown ? { crown: riverIdent.crown } : {}),
      cargo: rbCargo,
      captain: rb.captain ?? null,
      merchant: rb.merchant ?? null,
      crew: Array.isArray(rb.crew) ? rb.crew : [],
      pilot: rb.pilot ?? null,
      oarsmen: Number.isFinite(rb.oarsmen) ? rb.oarsmen : 4,
      pts: poly.pts,
      totalLen: poly.totalLen,
      phaseOffset,
      convoyGroup,
      convoySlot,
    });
  }
  // Stamp per-component river convoy counts so `sampleTradeVesselState` spaces same-reach barges smoothly in single file.
  for (let i = 0; i < routes.length; i++) {
    const r = routes[i];
    if (r.mode === 'river' && r.convoyGroup != null) {
      r.convoyCount = coveredRiverComps.get(r.convoyGroup) ?? 1;
    }
  }
  // The board's boats go only where a barge has water (RIVER_BARGE_MIN_HALF_WIDTH); one that finds no way here is
  // stopped by a bridge too low for her, or the model and the drawn rivers disagree.
  if (unroutedRiverBoats.length && typeof console !== 'undefined' && typeof console.debug === 'function') {
    console.debug(`trade-vessels: ${unroutedRiverBoats.length} of the board's river boats find no navigable water (${unroutedRiverBoats.slice(0, 6).join(', ')})`);
  }

  // Each flies the colours of her home port's crown; one whose home port no record holds, those of the port she lies at.
  const localCrown = portCrownByName(port?.id) ?? portCrownByName(region?.id) ?? region?.crown ?? portCrownByName(region?.name) ?? null;
  for (const route of routes) route.colours = tradeVesselColoursCode(route, localCrown);
  return routes.slice(0, MAX_TRADE_VESSELS);
}

// The code of the colours a trade vessel wears (js/ship-colors.js SHIP_COLORS): quarantine jack if quarantined,
// war expedition banner if sailing on an expedition, else her regional or home port's crown's, else `localCrown`'s.
export function tradeVesselColoursCode(route, localCrown = null) {
  if (route?.quarantined) return VESSEL_COLOURS_QUARANTINE;
  if (route?.expedition) return VESSEL_COLOURS_EXPEDITION;
  const crown = route?.crown ?? portCrownByName(route?.homePort) ?? portCrownByName(route?.from) ?? localCrown;
  return (crownShipColors(crown) ?? getShipColorsInfo(DEFAULT_SHIP_COLORS)).code;
}

// Baseline sea-voyage hull & sail weathering [0..1] from C&C `vessel.hull` condition and elapsed `voyageDays`.
export function computeTradeVesselSeaWear(route) {
  const cond = Number.isFinite(route?.hullCond) ? Math.max(0.15, Math.min(1, route.hullCond)) : 1;
  const days = Number.isFinite(route?.voyageDays) ? Math.max(0, route.voyageDays) : 0;
  return Math.max(0, Math.min(1, (1 - cond) * 0.85 + Math.min(0.28, (days / 35) * 0.28)));
}

/**
 * Computes world pose `{ x, y, z, yaw, heading, pitch, roll, bowDir, scale, phase, archetype, motion, speed, dist }`
 * using canonical `-Z` bow orientation (`yaw = Math.atan2(tx, -tz)` so `boatRotate(0,0,-1, yaw, 0, 0) === (tx, 0, tz)`).
 */
export function sampleTradeVesselState(route, boardDay, daysPerSecond, elapsedSec, overrideDist = null) {
  const phaseRad = (route.phaseOffset || 0) * Math.PI * 2;
  if (route.phase === 'dock' && route.berth) {
    const yaw = route.berth.rot || 0;
    return {
      x: route.berth.x,
      y: route.berth.y ?? 0,
      z: route.berth.z,
      vx: 0,
      vz: 0,
      yaw,
      heading: (yaw * 180) / Math.PI,
      pitch: 0,
      roll: 0,
      bowDir: [Math.sin(yaw), -Math.cos(yaw)],
      scale: route.scale,
      phase: phaseRad,
      archetype: route.archetype,
      motion: 0,
      speed: 0,
      dist: 0,
    };
  }
  const L = Math.max(1, route.totalLen);
  const days = Math.max(0.01, route.arrive - route.depart);
  const minSpeed = route.mode === 'river' ? 1.15 : 2.25;
  const maxHullSpeed = TRADE_VESSEL_HANDLING[Math.max(0, Math.min(TRADE_VESSEL_HANDLING.length - 1, route.archetype | 0))]?.hullMax ?? (route.mode === 'river' ? 2.8 : 5.4);
  const calSpeed = route.phase === 'shuttle' ? 0 : (L / days) * Math.max(0, daysPerSecond || 0);
  const speed = Math.min(maxHullSpeed, Math.max(calSpeed, minSpeed));

  let signedDist;
  if (overrideDist !== null && Number.isFinite(overrideDist)) {
    signedDist = overrideDist;
  } else if (route.phase === 'shuttle') {
    signedDist = (route.phaseOffset * L + minSpeed * elapsedSec);
  } else if (route.phase === 'caravan') {
    const rawShare = (boardDay - route.depart) / days;
    const inWindow = rawShare >= 0 && rawShare <= 1;
    const po = Number.isFinite(route.phaseOffset) ? (((route.phaseOffset % 1) + 1) % 1) : 0;
    const vFloor = calSpeed < minSpeed ? Math.max(0, minSpeed - calSpeed) : 0;
    if (route.mode === 'river') {
      // Preserve per-barge longitudinal convoy stagger even when rawShare is in [0, 1] so same-route
      // same-day barges cruise cleanly in spaced single file instead of stacking at identical signedDist.
      const hullLen = (ARCHETYPE_SPECS[route.archetype]?.length ?? 13.0) * (route.scale || 1);
      const margin = Math.min(3.0, L * 0.05);
      const spanSafe = Math.max(1, L - margin * 2);
      const baseFrac = inWindow ? rawShare : 0;
      let baseDist;
      if (Number.isInteger(route.convoySlot) && route.convoySlot >= 0) {
        const minGapM = Math.max(32.0, hullLen * 2.2);
        const count = Math.max(1, route.convoyCount || (route.convoySlot + 1));
        const slotStepM = (count * minGapM <= spanSafe)
          ? Math.max(minGapM, Math.min(96.0, spanSafe / count))
          : (spanSafe / count);
        const offsetM = route.convoySlot * slotStepM;
        const folded = (((baseFrac * spanSafe + offsetM) % spanSafe) + spanSafe) % spanSafe;
        baseDist = L > 6 ? (margin + folded) : Math.max(0, Math.min(L, baseFrac * L));
      } else {
        const share = inWindow
          ? (po > 0 ? ((rawShare + po) % 1) : rawShare)
          : (po * 1.65);
        baseDist = L > 6 ? (margin + (((share % 1) + 1) % 1) * spanSafe) : (share * L);
      }
      signedDist = baseDist + vFloor * elapsedSec;
    } else {
      const share = inWindow
        ? (po > 0 ? ((rawShare + po) % 1) : rawShare)
        : po;
      signedDist = share * L + vFloor * elapsedSec;
    }
  } else {
    const share = Math.max(0, Math.min(1, (boardDay - route.depart) / days));
    const baseDist = (route.phase === 'out' ? 1 - share : share) * L;
    const vFloor = calSpeed < minSpeed ? Math.max(0, minSpeed - calSpeed) : 0;
    signedDist = baseDist + (route.phase === 'out' ? -1 : 1) * vFloor * elapsedSec;
  }

  let dist, forwardSign = 1;
  if (route.phase === 'shuttle' || route.phase === 'caravan') {
    const span = L * 2;
    const m = ((signedDist % span) + span) % span;
    if (m <= L) { dist = m; forwardSign = 1; }
    else { dist = span - m; forwardSign = -1; }
  } else {
    const cycle = L + 60;
    const wrapped = ((signedDist % cycle) + cycle) % cycle;
    dist = wrapped > L ? L : wrapped;
    if (route.phase === 'out') forwardSign = -1;
  }

  const at = evalPolylineAt(route.pts, Math.max(0, Math.min(L, dist)));
  const tx = at.tx * forwardSign, tz = at.tz * forwardSign;
  const ty = Math.max(-0.22, Math.min(0.22, (at.ty || 0) * forwardSign));
  // Bow is -Z: boatRotate(0, 0, -1, yaw, 0, 0) = (+sin(yaw), 0, -cos(yaw)).
  const yaw = Math.atan2(tx, -tz);
  const slopePitch = Math.asin(ty);

  return {
    x: at.x,
    y: at.y,
    z: at.z,
    vx: tx * speed,
    vz: tz * speed,
    yaw,
    heading: (yaw * 180) / Math.PI,
    pitch: slopePitch,
    roll: 0,
    bowDir: [Math.sin(yaw), -Math.cos(yaw)],
    scale: route.scale,
    phase: phaseRad,
    archetype: route.archetype,
    motion: speed / minSpeed,
    speed,
    dist: signedDist,
  };
}

function wrapAnglePi(a) {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

// Physical handling & sailing polar parameters per trade vessel archetype (matching ARCHETYPE_SPECS displacement,
// length/beam, rig geometry, and js/boat.js stepBoatSteering rudder-lag / yaw-inertia laws).
export const TRADE_VESSEL_HANDLING = Object.freeze([
  // 0: Underway Cog (18.6 x 5.7 m, 3-mast square + mizzen lateen)
  Object.freeze({ hullMax: 4.15, betaDeg: 64, maxTurnRate: 0.072, tauYaw: 3.2, rudderRate: 0.72, tauAccel: 14.0, tauDecel: 9.0, heelCoeff: 0.085, leewayCoeff: 1.12, lateen: false }),
  // 1: Anchored Cog
  Object.freeze({ hullMax: 4.15, betaDeg: 64, maxTurnRate: 0.072, tauYaw: 3.2, rudderRate: 0.72, tauAccel: 14.0, tauDecel: 9.0, heelCoeff: 0.085, leewayCoeff: 1.12, lateen: false }),
  // 2: Underway Carrack (23.6 x 7.9 m, heavy deep-sea freighter with tall castles)
  Object.freeze({ hullMax: 4.55, betaDeg: 68, maxTurnRate: 0.052, tauYaw: 4.6, rudderRate: 0.58, tauAccel: 20.0, tauDecel: 12.0, heelCoeff: 0.100, leewayCoeff: 1.25, lateen: false }),
  // 3: Anchored Carrack
  Object.freeze({ hullMax: 4.55, betaDeg: 68, maxTurnRate: 0.052, tauYaw: 4.6, rudderRate: 0.58, tauAccel: 20.0, tauDecel: 12.0, heelCoeff: 0.100, leewayCoeff: 1.25, lateen: false }),
  // 4: River Trade Barge (13.0 x 3.0 m, 8 oars + stern sweep)
  Object.freeze({ hullMax: 1.35, betaDeg: 0, maxTurnRate: 0.28, tauYaw: 1.6, rudderRate: 1.10, tauAccel: 4.5, tauDecel: 3.5, heelCoeff: 0.0, leewayCoeff: 0.0, lateen: false }),
  // 5: Lateen Caravel (16.2 x 4.9 m, sleek 3-mast caravela latina)
  Object.freeze({ hullMax: 5.05, betaDeg: 47, maxTurnRate: 0.095, tauYaw: 2.4, rudderRate: 0.85, tauAccel: 10.0, tauDecel: 7.5, heelCoeff: 0.095, leewayCoeff: 0.78, lateen: true }),
  // 6: Harbor Barque (10.6 x 3.3 m, nimble single-mast lateen)
  Object.freeze({ hullMax: 3.85, betaDeg: 45, maxTurnRate: 0.120, tauYaw: 1.7, rudderRate: 0.95, tauAccel: 7.0, tauDecel: 5.5, heelCoeff: 0.105, leewayCoeff: 0.72, lateen: true }),
  // 7: Arab / Swahili Baghlah Dhow (17.5 x 5.0 m, fast twin-settee monsoon reacher)
  Object.freeze({ hullMax: 5.20, betaDeg: 44, maxTurnRate: 0.092, tauYaw: 2.3, rudderRate: 0.86, tauAccel: 9.5, tauDecel: 7.0, heelCoeff: 0.092, leewayCoeff: 0.75, lateen: true }),
  // 8: Ottoman / Barbary Xebec-Fusta (19.4 x 4.6 m, swift narrow 3-mast lateen cruiser)
  Object.freeze({ hullMax: 5.45, betaDeg: 43, maxTurnRate: 0.098, tauYaw: 2.1, rudderRate: 0.90, tauAccel: 9.0, tauDecel: 6.8, heelCoeff: 0.088, leewayCoeff: 0.70, lateen: true }),
  // 9: East Asian / Malay Batten-Sail Junk (22.0 x 6.4 m, weatherly 3-mast balanced-lug rig)
  Object.freeze({ hullMax: 4.85, betaDeg: 52, maxTurnRate: 0.068, tauYaw: 3.4, rudderRate: 0.76, tauAccel: 14.5, tauDecel: 9.5, heelCoeff: 0.078, leewayCoeff: 0.92, lateen: false }),
]);

/**
 * Computes physical point-of-sail performance for a hull at `bowYaw` under horizontal `windVec`
 * (direction wind blows TOWARD, matching frameWind). Returns beat limits, polar target speed,
 * storm reefing sailSet, rotationally invariant leeward heel, and abeam leeway vector.
 */
export function computeSailingPolar(bowYaw, windVec = [8, 0], archIndex = 0, { storm = false, sailSet = 1.0, out = null } = {}) {
  const wx = windVec?.[0] ?? 0;
  const wz = windVec?.[1] ?? 0;
  const windSpeed = Math.hypot(wx, wz);
  const spec = TRADE_VESSEL_HANDLING[Math.max(0, Math.min(TRADE_VESSEL_HANDLING.length - 1, archIndex | 0))] ?? TRADE_VESSEL_HANDLING[0];
  if (archIndex === 4) {
    if (out) {
      out.windSpeed = windSpeed;
      out.offWindRad = Math.PI * 0.5;
      out.beta = 0;
      out.upwindAngle = 0;
      out.inNoGoZone = false;
      out.targetSpeed = spec.hullMax;
      out.targetSailSet = 0;
      out.heel = 0;
      out.leewayRad = 0;
      out.leewayDir[0] = 0; out.leewayDir[1] = 0;
      out.windTo[0] = 0; out.windTo[1] = 0;
      return out;
    }
    return {
      windSpeed,
      offWindRad: Math.PI * 0.5,
      beta: 0,
      upwindAngle: 0,
      inNoGoZone: false,
      targetSpeed: spec.hullMax,
      targetSailSet: 0,
      heel: 0,
      leewayRad: 0,
      leewayDir: [0, 0],
    };
  }
  const lateen = spec.lateen;
  const hullMax = spec.hullMax;
  const beta = spec.betaDeg * (Math.PI / 180);

  if (windSpeed < 0.35) {
    // Dead calm: sails hang slack and a sailing ship has no engine (gentle wind-fade to 0).
    const calmFrac = Math.max(0, (windSpeed - 0.12) / 0.23);
    const calmSpd = hullMax * 0.04 * calmFrac * calmFrac;
    if (out) {
      out.windSpeed = windSpeed;
      out.offWindRad = Math.PI * 0.5;
      out.beta = beta;
      out.upwindAngle = 0;
      out.inNoGoZone = false;
      out.targetSpeed = calmSpd;
      out.targetSailSet = 1.0;
      out.heel = 0;
      out.leewayRad = 0;
      out.leewayDir[0] = 0; out.leewayDir[1] = 0;
      out.windTo[0] = 0; out.windTo[1] = 0;
      return out;
    }
    return {
      windSpeed,
      offWindRad: Math.PI * 0.5,
      beta,
      upwindAngle: 0,
      inNoGoZone: false,
      targetSpeed: calmSpd,
      targetSailSet: 1.0,
      heel: 0,
      leewayRad: 0,
      leewayDir: [0, 0],
      windTo: [0, 0],
    };
  }

  const invW = 1 / windSpeed;
  // Wind blows TOWARD (wx, wz); UPWIND comes FROM (-wx, -wz).
  const upX = -wx * invW;
  const upZ = -wz * invW;
  const upwindAngle = Math.atan2(upX, -upZ);
  // Bow unit vector (local -Z rotated by yaw) and starboard unit vector (local +X rotated by yaw).
  const bx = Math.sin(bowYaw);
  const bz = -Math.cos(bowYaw);
  const stbdX = -bz; // cos(bowYaw)
  const stbdZ = bx;  // sin(bowYaw)
  const cosOff = Math.max(-1, Math.min(1, bx * upX + bz * upZ));
  const offWindRad = Math.acos(cosOff);
  // Rotationally invariant projection of upwind onto starboard beam:
  // > 0 when wind strikes the starboard side -> pushes ship to port (positive roll in shipContinuumTurn).
  const upwindOnStbd = stbdX * upX + stbdZ * upZ;

  const heavyWind = storm || windSpeed > 14;
  // True wind-speed curve: gentle linear/sqrt build from 0.35 m/s up to hull speed around 9-10 m/s, reefed in gales.
  const windNorm = Math.min(1.30, Math.pow(windSpeed / 9.0, 0.85));
  const effWind = windNorm * (heavyWind ? 0.80 : 1.0);
  const targetSailSet = heavyWind ? 0.45 : 1.0;
  const effSail = Math.max(0.08, Math.min(1.0, sailSet));

  // Point-of-sail polar: zero thrust dead in irons (< 0.55 rad), smooth climb into close-hauled beat,
  // peak speed on a beam-to-broad reach, slight dip on a dead run (stronger dip for lateen sails).
  const ironsLim = 0.55;
  let polarGain;
  if (offWindRad <= ironsLim) {
    polarGain = 0.0;
  } else if (offWindRad < beta) {
    const t = (offWindRad - ironsLim) / Math.max(0.05, beta - ironsLim);
    const s = t * t * (3 - 2 * t);
    polarGain = s * (lateen ? 0.68 : 0.52);
  } else if (offWindRad < 1.57) {
    const t = (offWindRad - beta) / Math.max(0.05, 1.57 - beta);
    const low = lateen ? 0.68 : 0.52;
    const beamPeak = lateen ? 1.04 : 0.92;
    polarGain = low + t * (beamPeak - low);
  } else if (offWindRad < 2.35) {
    const t = (offWindRad - 1.57) / (2.35 - 1.57);
    const beamPeak = lateen ? 1.04 : 0.92;
    polarGain = beamPeak + Math.sin(t * Math.PI) * 0.12 + t * (lateen ? 0.04 : 0.14);
  } else {
    const t = (offWindRad - 2.35) / Math.max(0.05, Math.PI - 2.35);
    polarGain = (lateen ? 1.08 : 1.06) - t * (lateen ? 0.26 : 0.10);
  }

  const targetSpeed = Math.max(0, hullMax * effWind * polarGain * (0.18 + 0.82 * effSail));
  // Leeward heel proportional to beam wind pressure, active canvas, and archetype stiffness (tall castles heel more).
  const windPressure = Math.min(1.45, (windSpeed * windSpeed) / 81.0);
  const heelMag = Math.abs(upwindOnStbd) * windPressure * spec.heelCoeff * (0.25 + 0.75 * effSail) * (heavyWind ? 1.25 : 1.0);
  const heel = Math.sign(upwindOnStbd || 0) * Math.min(0.26, heelMag);
  // True hydrodynamic leeway acts abeam toward leeward, strongest when close-hauled or beam-reaching.
  const leeSign = upwindOnStbd >= 0 ? -1 : 1; // wind from starboard pushes hull toward port (-stbd)
  const leewayRad = Math.abs(upwindOnStbd) * Math.sin(offWindRad) * (heavyWind ? 0.085 : 0.045) * spec.leewayCoeff;

  if (out) {
    out.windSpeed = windSpeed;
    out.offWindRad = offWindRad;
    out.beta = beta;
    out.upwindAngle = upwindAngle;
    out.inNoGoZone = offWindRad < beta * 0.96;
    out.targetSpeed = targetSpeed;
    out.targetSailSet = targetSailSet;
    out.heel = heel;
    out.leewayRad = leewayRad;
    out.leewayDir[0] = stbdX * leeSign;
    out.leewayDir[1] = stbdZ * leeSign;
    out.windTo[0] = wx * invW;
    out.windTo[1] = wz * invW;
    return out;
  }

  return {
    windSpeed,
    offWindRad,
    beta,
    upwindAngle,
    inNoGoZone: offWindRad < beta * 0.96,
    targetSpeed,
    targetSailSet,
    heel,
    leewayRad,
    leewayDir: [stbdX * leeSign, stbdZ * leeSign],
    windTo: [wx * invW, wz * invW],
  };
}

/**
 * Initializes persistent physical autopilot state from a route descriptor without locking
 * future motion to calendar timestamps.
 */
export function createVesselAutopilotState(route, archIndex, seedState, simTime = 0) {
  const phaseRad = (route.phaseOffset || 0) * Math.PI * 2;
  const pts = route.pts;
  const isAnchored = route.id?.startsWith('roadstead:') || (route.phase === 'dock' && !route.shipId);
  let state = 'shuttle';
  let wpIndex = pts ? Math.min(pts.length - 1, 1) : 0;
  let dirSign = 1;
  let sailSet = archIndex === 4 || archIndex === 1 || archIndex === 3 ? 0.05 : 1.0;

  if (route.phase === 'dock') {
    state = isAnchored ? 'anchored' : 'docked';
    sailSet = archIndex === 1 || archIndex === 3 ? 0.05 : 0.05;
  } else if (route.phase === 'in') {
    state = 'inbound';
    dirSign = 1;
    if (pts && pts.length >= 2) {
      wpIndex = 1;
      for (let i = 1; i < pts.length; i++) {
        wpIndex = i;
        if (pts[i].acc >= (seedState?.dist ?? 0)) break;
      }
    }
  } else if (route.phase === 'out') {
    state = 'outbound';
    dirSign = -1;
    if (pts && pts.length >= 2) {
      wpIndex = pts.length - 2;
      const dTarget = Math.max(0, Math.min(route.totalLen || 0, seedState?.dist ?? (route.totalLen || 0)));
      for (let i = pts.length - 2; i >= 0; i--) {
        wpIndex = i;
        if (pts[i].acc <= dTarget) break;
      }
    }
  } else if (route.phase === 'caravan') {
    state = 'caravan';
    const lenSafe = Math.max(1, route.totalLen || 1);
    const span = lenSafe * 2;
    const rawD = (((seedState?.dist ?? 0) % span) + span) % span;
    dirSign = rawD <= lenSafe ? 1 : -1;
    const d = dirSign > 0 ? rawD : span - rawD;
    if (pts && pts.length >= 2) {
      if (dirSign > 0) {
        wpIndex = 1;
        for (let i = 1; i < pts.length; i++) { wpIndex = i; if (pts[i].acc >= d) break; }
      } else {
        wpIndex = pts.length - 2;
        for (let i = pts.length - 2; i >= 0; i--) { wpIndex = i; if (pts[i].acc <= d) break; }
      }
    }
  } else if (route.phase === 'shuttle') {
    state = 'shuttle';
    const span = Math.max(1, route.totalLen || 1) * 2;
    const rawD = (((seedState?.dist ?? 0) % span) + span) % span;
    dirSign = rawD <= (route.totalLen || 1) ? 1 : -1;
    const d = dirSign > 0 ? rawD : span - rawD;
    if (pts && pts.length >= 2) {
      if (dirSign > 0) {
        wpIndex = 1;
        for (let i = 1; i < pts.length; i++) { wpIndex = i; if (pts[i].acc >= d) break; }
      } else {
        wpIndex = pts.length - 2;
        for (let i = pts.length - 2; i >= 0; i--) { wpIndex = i; if (pts[i].acc <= d) break; }
      }
    }
  }

  return {
    state,
    archIndex,
    x: seedState?.x ?? (route.berth?.x ?? 0),
    y: seedState?.y ?? (route.berth?.y ?? 0),
    z: seedState?.z ?? (route.berth?.z ?? 0),
    vx: state === 'docked' || state === 'anchored' ? 0 : (seedState?.vx ?? 0),
    vz: state === 'docked' || state === 'anchored' ? 0 : (seedState?.vz ?? 0),
    waterY: seedState?.y ?? (route.berth?.y ?? 0),
    channelHw: 0,
    crossTrackM: 0,
    yaw: seedState?.yaw ?? (route.berth?.rot ?? 0),
    yawRate: 0,
    rudder: 0,
    speed: state === 'docked' || state === 'anchored' ? 0 : (seedState?.speed ?? 2.5),
    motion: state === 'docked' || state === 'anchored' ? 0 : (seedState?.motion ?? 1.0),
    pitch: seedState?.pitch ?? 0,
    roll: seedState?.roll ?? 0,
    sailSet,
    wpIndex,
    dirSign,
    tackSide: ((hashU32(Math.round((phaseRad + 1) * 977), 13) & 1) === 0) ? 1 : -1,
    tackTimer: 0,
    progress: route.phase === 'dock' ? 1 : 0,
    etaDays: 0,
    tacking: false,
    heldByWeather: false,
    dirtySync: false,
    dockTarget: route.berth ? { ...route.berth } : null,
    berthKey: route.berth?.key ?? null,
    dockedYaw: route.phase === 'dock' ? (seedState?.yaw ?? (route.berth?.rot ?? NaN)) : NaN,
    queueRank: 0,
    queueEnteredAt: -1,
    dockDwellSec: 0,
    hazardStallSec: 0,
    backingTimer: 0,
    recoveringGround: false,
    ironsSec: 0,
    dockBlockTimer: 0,
    terminalDwellSec: 0,
    arrivedLeg: false,
    outboundDone: false,
    departExitX: NaN,
    departExitZ: NaN,
    phaseRad,
    simTime,
  };
}

/**
 * Coordinates live harbor dock reservations & FIFO roadstead queuing across active trade vessels
 * and any external vessels (such as the player's ship). Guarantees no two ships ever share a berth
 * and automatically promotes the front-of-queue waiting ship into the next freed dock.
 */
export function assignHarborBerthsAndQueue(vessels, {
  dt = 0,
  elapsedSec = 0,
  storm = false,
  avoidVessels = null,
  worldOffsetX = 0,
  worldOffsetZ = 0,
} = {}) {
  if (!Array.isArray(vessels) || !vessels.length) return;
  const BERTH_CLAIM_RADIUS = 38;
  const BERTH_CLAIM_R2 = BERTH_CLAIM_RADIUS * BERTH_CLAIM_RADIUS;
  const BERTH_CLEAR_RADIUS = 46;
  const BERTH_CLEAR_R2 = BERTH_CLEAR_RADIUS * BERTH_CLEAR_RADIUS;
  const BERTH_DEDUP_MIN_M = 48;
  const BERTH_DEDUP_R2 = BERTH_DEDUP_MIN_M * BERTH_DEDUP_MIN_M;

  // 1. Collect deduplicated pool of harbor berths across all active sea routes (reusing module scratch).
  const { berthByKey, berthList, occupiedKeys, berthHolders, displacedHolders, waiting } = tvBerthScratch;
  berthByKey.clear();
  berthList.length = 0;
  occupiedKeys.clear();
  berthHolders.length = 0;
  displacedHolders.length = 0;
  waiting.length = 0;

  const registerBerth = (b) => {
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.z)) return null;
    if (b.key) {
      const byKey = berthByKey.get(b.key);
      if (byKey) return byKey;
    }
    const bx = b.x, bz = b.z;
    for (let i = 0; i < berthList.length; i++) {
      const existing = berthList[i];
      const dx = existing.x - bx, dz = existing.z - bz;
      if (dx * dx + dz * dz < BERTH_DEDUP_R2) {
        if (b.key && !berthByKey.has(b.key)) berthByKey.set(b.key, existing);
        return existing;
      }
    }
    const key = b.key || `berth:${Math.round(bx)}:${Math.round(bz)}`;
    const rec = b.key ? b : {
      x: bx, y: b.y ?? 0, z: bz, rot: b.rot || 0, shore: Boolean(b.shore),
      length: b.length ?? 22, appX: b.appX ?? 0, appZ: b.appZ ?? 0, place: b.place ?? -1, key,
    };
    berthByKey.set(key, rec);
    berthList.push(rec);
    return rec;
  };
  for (let vi = 0; vi < vessels.length; vi++) {
    const v = vessels[vi];
    if (!v?.route || v.route.mode === 'river') continue;
    const pbs = v.route.portBerths;
    if (Array.isArray(pbs)) {
      for (let bi = 0; bi < pbs.length; bi++) registerBerth(pbs[bi]);
    }
    const rid = v.route.id;
    const isRoadstead = typeof rid === 'string' && rid.startsWith('roadstead:');
    if (v.route.berth && !isRoadstead) {
      registerBerth(v.route.berth);
    }
    if (v.ai?.dockTarget && !isRoadstead) {
      registerBerth(v.ai.dockTarget);
    }
  }
  if (!berthList.length) return;

  const hasAvoid = Array.isArray(avoidVessels) && avoidVessels.length > 0;
  const berthBlockedByExternal = (b) => {
    if (!hasAvoid) return false;
    const bx = b.x, bz = b.z;
    for (let i = 0; i < avoidVessels.length; i++) {
      const ext = avoidVessels[i];
      if (!ext || !Number.isFinite(ext.x) || !Number.isFinite(ext.z)) continue;
      const dx = (ext.x - worldOffsetX) - bx;
      const dz = (ext.z - worldOffsetZ) - bz;
      if (dx * dx + dz * dz < BERTH_CLAIM_R2) return true;
    }
    return false;
  };

  const assignDockTarget = (ai, target) => {
    const cur = ai.dockTarget;
    if (cur && cur.key === target.key && cur.x === target.x && cur.z === target.z && (cur.rot || 0) === (target.rot || 0)) {
      ai.berthKey = target.key;
      return;
    }
    ai.dockTarget = {
      x: target.x, y: target.y ?? 0, z: target.z, rot: target.rot || 0, shore: Boolean(target.shore),
      length: target.length ?? 22, appX: target.appX ?? 0, appZ: target.appZ ?? 0, place: target.place ?? -1, key: target.key,
    };
    ai.berthKey = target.key;
  };

  // 2. Claim berths already held by docked / docking / approaching / departing trade vessels
  // (prioritizing already-docked > docking > approaching > departing, resolving any duplicate claims).
  const stateRank = (st) => (st === 'docked' ? 0 : st === 'docking' ? 1 : st === 'approaching' ? 2 : st === 'departing' ? 3 : 4);
  for (let vi = 0; vi < vessels.length; vi++) {
    const v = vessels[vi];
    if (!v?.ai || !v.route || v.route.mode === 'river') continue;
    if (v.boat?.damage?.sunk || v.boat?.aground) continue;
    const st = v.ai.state;
    if (st === 'docked' || st === 'docking' || st === 'approaching' || st === 'departing') {
      berthHolders.push(v);
    }
  }
  if (berthHolders.length > 1) {
    berthHolders.sort((a, b) => stateRank(a.ai.state) - stateRank(b.ai.state));
  }

  const berthTooCloseToOccupied = (b, v) => {
    const myLen = v?.boat?.length || 18;
    const bx = b.x, bz = b.z;
    for (const [key, holder] of occupiedKeys.entries()) {
      if (holder === v) continue;
      const hb = berthByKey.get(key);
      if (!hb) continue;
      const reqSep = Math.max(BERTH_DEDUP_MIN_M, (myLen + (holder?.boat?.length || 18)) * 1.1);
      const dx = hb.x - bx, dz = hb.z - bz;
      if (dx * dx + dz * dz < reqSep * reqSep) return true;
    }
    return false;
  };

  const findNearestFreeBerth = (v) => {
    const pbs = v.route?.portBerths;
    const hasPortBerths = Array.isArray(pbs) && pbs.length > 0;
    const list = hasPortBerths ? pbs : berthList;
    let best = null;
    let bestDistSq = Infinity;
    const ax = v.ai.x, az = v.ai.z;
    for (let i = 0; i < list.length; i++) {
      const b = hasPortBerths ? registerBerth(list[i]) : list[i];
      if (!b || occupiedKeys.has(b.key) || berthBlockedByExternal(b) || berthTooCloseToOccupied(b, v)) continue;
      const dx = b.x - ax, dz = b.z - az;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) { bestDistSq = d2; best = b; }
    }
    return best;
  };

  // Pass 2a: First lock in every existing valid reservation so a displaced ship cannot steal another ship's active dock.
  for (let hi = 0; hi < berthHolders.length; hi++) {
    const v = berthHolders[hi];
    const ai = v.ai;
    if (ai.state === 'docked') {
      ai.dockDwellSec = (ai.dockDwellSec || 0) + Math.max(0, dt);
    }
    const target = ai.dockTarget ? registerBerth(ai.dockTarget) : (ai.berthKey ? berthByKey.get(ai.berthKey) : null);
    if (ai.state === 'departing') {
      if (target) {
        const dx = ai.x - target.x, dz = ai.z - target.z;
        if (dx * dx + dz * dz < BERTH_CLEAR_R2) {
          if (!occupiedKeys.has(target.key)) occupiedKeys.set(target.key, v);
        } else {
          ai.berthKey = null;
        }
      } else {
        ai.berthKey = null;
      }
      continue;
    }
    const usable = target && !occupiedKeys.has(target.key) && !berthBlockedByExternal(target) && !berthTooCloseToOccupied(target, v);
    if (usable) {
      occupiedKeys.set(target.key, v);
      assignDockTarget(ai, target);
    } else {
      displacedHolders.push(v);
    }
  }
  // Pass 2b: Re-route displaced vessels (duplicate berth or player moored here) to a genuinely free dock, or enqueue them.
  for (let di = 0; di < displacedHolders.length; di++) {
    const v = displacedHolders[di];
    const ai = v.ai;
    const alt = findNearestFreeBerth(v);
    if (alt && !storm) {
      occupiedKeys.set(alt.key, v);
      assignDockTarget(ai, alt);
      const dx = ai.x - alt.x, dz = ai.z - alt.z;
      const dyaw = Math.abs(wrapAnglePi((alt.rot || 0) - ai.yaw));
      // Never pivot a moored hull in place on a berth swap: unmoor cleanly to `approaching` if moved or rotated.
      if (ai.state === 'docked' && (dx * dx + dz * dz > 9 || dyaw > 0.22)) {
        ai.state = 'approaching';
        ai.dirtySync = true;
      }
    } else if (ai.state !== 'docked') {
      ai.state = 'waiting_berth';
      ai.dockTarget = null;
      ai.berthKey = null;
      if (ai.queueEnteredAt < 0) ai.queueEnteredAt = elapsedSec;
      ai.dirtySync = true;
    }
  }

  // 3. Check inbound vessels nearing the harbor mouth: assign a free berth or enqueue them in FIFO order.
  for (let vi = 0; vi < vessels.length; vi++) {
    const v = vessels[vi];
    if (!v?.ai || !v.route || v.route.mode === 'river') continue;
    const ai = v.ai;
    if (v.boat?.damage?.sunk || v.boat?.aground || ai.state !== 'inbound') continue;
    const pts = v.route.pts;
    if (!pts || pts.length < 2) continue;
    if (ai.wpIndex < Math.max(0, pts.length - 2)) continue;
    const last = pts[pts.length - 1];
    const dx = last.x - ai.x, dz = last.z - ai.z;
    if (dx * dx + dz * dz < 135 * 135) {
      const freeB = !storm ? findNearestFreeBerth(v) : null;
      if (freeB) {
        occupiedKeys.set(freeB.key, v);
        assignDockTarget(ai, freeB);
        ai.state = 'approaching';
        ai.queueEnteredAt = -1;
        ai.dirtySync = true;
      } else {
        ai.state = 'waiting_berth';
        ai.dockTarget = null;
        ai.berthKey = null;
        if (ai.queueEnteredAt < 0) ai.queueEnteredAt = elapsedSec;
        ai.dirtySync = true;
      }
    }
  }

  // 4. Maintain FIFO waiting queue and promote front-of-queue ships into newly available docks.
  for (let vi = 0; vi < vessels.length; vi++) {
    const v = vessels[vi];
    if (v?.ai && !v.boat?.damage?.sunk && !v.boat?.aground && v.route?.mode !== 'river' && v.ai.state === 'waiting_berth') {
      waiting.push(v);
    }
  }
  if (waiting.length > 1) {
    waiting.sort((a, b) => {
      const ta = a.ai.queueEnteredAt >= 0 ? a.ai.queueEnteredAt : 1e9;
      const tb = b.ai.queueEnteredAt >= 0 ? b.ai.queueEnteredAt : 1e9;
      if (ta !== tb) return ta - tb;
      const ia = String(a.route.id || '');
      const ib = String(b.route.id || '');
      return ia < ib ? -1 : ia > ib ? 1 : 0;
    });
  }

  let rank = 0;
  for (let wi = 0; wi < waiting.length; wi++) {
    const v = waiting[wi];
    const ai = v.ai;
    if (ai.queueEnteredAt < 0) ai.queueEnteredAt = elapsedSec;
    if (!storm) {
      const freeB = findNearestFreeBerth(v);
      if (freeB) {
        occupiedKeys.set(freeB.key, v);
        assignDockTarget(ai, freeB);
        ai.state = 'approaching';
        ai.queueRank = 0;
        ai.queueEnteredAt = -1;
        ai.dirtySync = true;
        continue;
      }
    }
    ai.queueRank = rank++;
  }
}

/**
 * Advances one autonomous vessel step using wind polars, tacking in headwinds, leeway/heel,
 * shoal & collision avoidance, harbor approach/docking/departure kinematics, or channel-locked river flow.
 */
export function stepTradeVesselAutopilot(ai, route, archIndex, {
  dt = 0.016,
  elapsedSec = 0,
  windVec = [8, 0],
  storm = false,
  daysPerSecond = 0,
  worldOffsetX = 0,
  worldOffsetZ = 0,
  bedAt = null,
  riverFlowAt = null,
  avoidTargets = null,
  peerGrid = null,
  waterfrontGrid = null,
  bridges = null,
  length = 17.5,
  beam = archIndex === 4 ? 2.4 : 4.8,
  draft = 1.6,
} = {}) {
  const safeDt = Math.max(0, Math.min(8, dt));
  const pts = route.pts;
  const isBarge = archIndex === 4 || route.mode === 'river';
  const handling = TRADE_VESSEL_HANDLING[Math.max(0, Math.min(TRADE_VESSEL_HANDLING.length - 1, archIndex | 0))] ?? TRADE_VESSEL_HANDLING[0];
  const activeStorm = Boolean(storm || Math.hypot(windVec?.[0] ?? 0, windVec?.[1] ?? 0) >= 14.5);
  const usePeerGrid = Boolean(peerGrid && peerGrid.count > 0);
  const hasAvoidList = !usePeerGrid && Boolean(avoidTargets && avoidTargets.length > 0);
  const hasWaterfront = Boolean(waterfrontGrid && waterfrontGrid.count > 0);
  const hasBridges = Array.isArray(bridges) && bridges.length > 0;
  const riverOutCapable = Boolean(riverFlowAt && riverFlowAt._acceptsOut);
  const routeId = route.id;
  // Normalize ETA rate so fast-forwarding econTimeScale does not blow up etaDays to hundreds of days.
  const etaRate = Math.min(Math.max(daysPerSecond || 0, 1 / 180), 1 / 30);

  let rem = safeDt;
  let steps = 0;
  do {
    const h = rem > 0.25 ? Math.min(0.25, rem) : rem;
    rem -= h;
    steps++;

    const berth = ai.dockTarget || route.berth || route.portBerths?.[0] || null;
    if (!Number.isFinite(ai.yawRate)) ai.yawRate = 0;
    if (!Number.isFinite(ai.rudder)) ai.rudder = 0;

    if (ai.state === 'sunk') {
      ai.speed = 0;
      ai.vx = 0;
      ai.vz = 0;
      ai.yawRate = 0;
      ai.rudder = 0;
      ai.motion = 0;
      ai.heldByWeather = false;
      ai.etaDays = 0;
      continue;
    }

    if (ai.state === 'anchored') {
      const anchorBerth = ai.dockTarget || route.berth;
      const targetYaw = (anchorBerth?.rot ?? ai.yaw) + Math.sin(elapsedSec * 0.14 + ai.phaseRad) * 0.05;
      ai.yaw = wrapAnglePi(ai.yaw + Math.max(-0.012 * h, Math.min(0.012 * h, wrapAnglePi(targetYaw - ai.yaw))));
      ai.yawRate = 0;
      ai.rudder = 0;
      ai.x += ((anchorBerth?.x ?? ai.x) - ai.x) * Math.min(1, h * 1.2);
      ai.z += ((anchorBerth?.z ?? ai.z) - ai.z) * Math.min(1, h * 1.2);
      ai.y = anchorBerth?.y ?? 0;
      ai.pitch = 0;
      ai.roll = 0;
      ai.speed = 0;
      ai.vx = 0;
      ai.vz = 0;
      ai.motion = 0;
      ai.sailSet += (0.04 - ai.sailSet) * (1 - Math.exp(-h * 1.6));
      ai.heldByWeather = false;
      ai.etaDays = 0;
      ai.progress = 1;
      continue;
    }

    if (ai.state === 'docked') {
      const bx = berth ? berth.x : ai.x;
      const bz = berth ? berth.z : ai.z;
      const brot = Number.isFinite(ai.dockedYaw) ? ai.dockedYaw : (berth ? (berth.rot || 0) : ai.yaw);
      ai.x += (bx - ai.x) * Math.min(1, h * 1.8);
      ai.z += (bz - ai.z) * Math.min(1, h * 1.8);
      // Never spin a moored hull in place; only gently settle minor fender alignment (< 0.24 rad) from docking handoff.
      const dockYawErr = wrapAnglePi(brot - ai.yaw);
      if (Math.abs(dockYawErr) <= 0.24) {
        ai.yaw = wrapAnglePi(ai.yaw + Math.max(-0.018 * h, Math.min(0.018 * h, dockYawErr)));
      }
      ai.yawRate = 0;
      ai.rudder = 0;
      ai.y = berth?.y ?? 0;
      ai.pitch = 0;
      ai.roll = 0;
      ai.speed = Math.max(0, ai.speed * Math.exp(-h * 3.0));
      if (ai.speed < 0.01) ai.speed = 0;
      ai.vx = 0;
      ai.vz = 0;
      ai.motion = 0;
      ai.sailSet += (0.04 - ai.sailSet) * (1 - Math.exp(-h * 1.6));
      ai.tacking = false;
      ai.hazardStallSec = 0;
      ai.backingTimer = 0;
      ai.recoveringGround = false;
      ai.heldByWeather = activeStorm;
      ai.etaDays = 0;
      ai.progress = 1;
      continue;
    }

    // River barges: monotonic 1D arc-length centerline progression (`ai.routeS`) with smooth starboard-hand lane keeping,
    // real current-vs-oar hydrodynamics, and zero segment-endpoint snagging so barges never row in place!
    if (isBarge && pts && pts.length >= 2) {
      const totalLen = Math.max(1, route.totalLen || pts[pts.length - 1]?.acc || 1);
      // Initialize monotonic arc-length `ai.routeS` from current `(ai.x, ai.z)` on first step
      if (!Number.isFinite(ai.routeS)) {
        let bestS = 0, bestD2 = Infinity;
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1], b = pts[i];
          const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
          const u = l2 > 1e-6 ? Math.max(0, Math.min(1, ((ai.x - a.x) * dx + (ai.z - a.z) * dz) / l2)) : 0;
          const px = a.x + dx * u, pz = a.z + dz * u;
          const d2 = (ai.x - px) * (ai.x - px) + (ai.z - pz) * (ai.z - pz);
          if (d2 < bestD2) { bestD2 = d2; bestS = (a.acc ?? 0) + Math.sqrt(l2) * u; }
        }
        ai.routeS = Math.max(0, Math.min(totalLen, bestS));
      }

      // Helper: sample exact centerline geometry, half-width, water Y, and flow at arc-length `s` into reusable scratch
      const sampleAtS = (sRaw, out) => {
        const s = Math.max(0, Math.min(totalLen, sRaw));
        let lo = 0, hi = pts.length - 2;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if ((pts[mid].acc ?? 0) <= s) lo = mid;
          else hi = mid - 1;
        }
        const a = pts[lo], b = pts[Math.min(pts.length - 1, lo + 1)];
        const segLen = Math.max(1e-4, (b.acc ?? 0) - (a.acc ?? 0) || Math.hypot(b.x - a.x, b.z - a.z));
        const u = Math.max(0, Math.min(1, (s - (a.acc ?? 0)) / segLen));
        const dx = b.x - a.x, dz = b.z - a.z, dl = Math.hypot(dx, dz) || 1;
        const invDl = 1 / dl;
        out.segIdx = lo + 1;
        out.u = u;
        out.segLen = segLen;
        out.cx = a.x + dx * u;
        out.cz = a.z + dz * u;
        out.tx = dx * invDl;
        out.tz = dz * invDl;
        out.snx = -dz * invDl;
        out.snz = dx * invDl;
        out.hw = (Number.isFinite(a.hw) && Number.isFinite(b.hw)) ? (a.hw + (b.hw - a.hw) * u) : (b.hw ?? a.hw ?? 3.5);
        out.wy = (Number.isFinite(a.y) && Number.isFinite(b.y)) ? (a.y + (b.y - a.y) * u) : (b.y ?? a.y ?? 0);
        out.vx = (Number.isFinite(a.vx) && Number.isFinite(b.vx)) ? (a.vx + (b.vx - a.vx) * u) : (out.tx * 0.9);
        out.vz = (Number.isFinite(a.vz) && Number.isFinite(b.vz)) ? (a.vz + (b.vz - a.vz) * u) : (out.tz * 0.9);
        out.seaMouth = Boolean(a.seaMouth || b.seaMouth);
        out.estuaryT = (Number.isFinite(a.estuaryT) && Number.isFinite(b.estuaryT)) ? (a.estuaryT + (b.estuaryT - a.estuaryT) * u) : (out.seaMouth ? 1 : 0);
        out.dyAlong = (b.y ?? 0) - (a.y ?? 0);
        return out;
      };

      const cur = sampleAtS(ai.routeS, tvBargeCurScratch);
      const slopeSign = ai.dirSign >= 0 ? 1 : -1;
      // Look 8 m ahead along the river centerline for smooth natural helm turning
      const look = sampleAtS(ai.routeS + slopeSign * Math.min(9.0, totalLen * 0.15), tvBargeLookScratch);
      const tx = look.tx * slopeSign, tz = look.tz * slopeSign;
      const localHalfWidth = cur.hw;

      let cvx = cur.vx, cvz = cur.vz;
      if (riverFlowAt) {
        const candIw = riverOutCapable
          ? riverFlowAt(cur.cx + worldOffsetX, cur.cz + worldOffsetZ, tvRiverFlowScratch)
          : riverFlowAt(cur.cx + worldOffsetX, cur.cz + worldOffsetZ);
        if (candIw && Number.isFinite(candIw.vx) && Number.isFinite(candIw.vz)) {
          cvx = candIw.vx;
          cvz = candIw.vz;
        }
      }
      const flowTrackAlong = cvx * tx + cvz * tz;
      const upstream = flowTrackAlong < -0.15;
      // Oarsmen pull harder upstream to make steady 1.0–1.5 m/s ground headway, and glide briskly downstream with the current
      const targetGroundSpeed = upstream
        ? Math.max(1.05, Math.min(1.75, 1.35 - Math.abs(flowTrackAlong) * 0.12))
        : Math.max(1.35, Math.min(2.65, 1.15 + Math.max(0, flowTrackAlong) * 0.72));

      // Longitudinal river-channel spacing & speed modulation so barges on the same leg never drive through each other
      tvAvoidScratch.passingUrgency = 0;
      tvAvoidScratch.brakeMul = 1.0;
      tvAvoidScratch.boostMul = 1.0;
      if (usePeerGrid || hasAvoidList) {
        const minFollowM = Math.max(28.0, length * 2.15);
        const stopDistM = Math.max(25.0, minFollowM * 0.90);
        if (usePeerGrid) {
          const invCell = 1 / peerGrid.cell;
          const bcx = Math.floor((ai.x + worldOffsetX) * invCell) | 0;
          const bcz = Math.floor((ai.z + worldOffsetZ) * invCell) | 0;
          const items = peerGrid.items, head = peerGrid.slotHead, nextArr = peerGrid.next;
          for (let dzc = -1; dzc <= 1; dzc++) {
            for (let dxc = -1; dxc <= 1; dxc++) {
              const at = tvPeerSlot(peerGrid, bcx + dxc, bcz + dzc, false);
              if (at < 0) continue;
              for (let idx = head[at]; idx >= 0; idx = nextArr[idx]) {
                tvApplyRiverPeerAvoid(items[idx], routeId, ai.x, ai.z, worldOffsetX, worldOffsetZ, tx, tz, length, localHalfWidth, minFollowM, stopDistM, tvAvoidScratch);
              }
            }
          }
        } else {
          for (let k = 0; k < avoidTargets.length; k++) {
            tvApplyRiverPeerAvoid(avoidTargets[k], routeId, ai.x, ai.z, worldOffsetX, worldOffsetZ, tx, tz, length, localHalfWidth, minFollowM, stopDistM, tvAvoidScratch);
          }
        }
      }
      const passingUrgency = tvAvoidScratch.passingUrgency;
      const speedMul = tvAvoidScratch.brakeMul < 1.0 ? tvAvoidScratch.brakeMul : tvAvoidScratch.boostMul;

      const desiredGroundSpeed = (ai.terminalDwellSec > 0) ? 0 : (targetGroundSpeed * speedMul);
      ai.speed += (desiredGroundSpeed - ai.speed) * (1 - Math.exp(-h * 2.4));
      if (ai.terminalDwellSec > 0) {
        ai.terminalDwellSec = Math.max(0, ai.terminalDwellSec - h);
        if (ai.speed < 0.03) ai.speed = 0;
      }
      const actualAdvance = Math.max(0, ai.speed) * h;
      ai.routeS += slopeSign * actualAdvance;
      // Clean landing dwell & turnaround at river endpoints so cargo unloads/loads before pushing back off!
      const endMargin = Math.min(2.5, totalLen * 0.05);
      if (ai.dirSign > 0 && ai.routeS >= totalLen - endMargin) {
        ai.routeS = totalLen - endMargin;
        ai.dirSign = -1;
        ai.terminalDwellSec = 5.5;
        ai.arrivedLeg = true;
        ai.dirtySync = true;
      } else if (ai.dirSign < 0 && ai.routeS <= endMargin) {
        ai.routeS = endMargin;
        ai.dirSign = 1;
        ai.terminalDwellSec = 5.5;
        ai.arrivedLeg = true;
        ai.dirtySync = true;
      }
      if (ai.terminalDwellSec <= 1e-4) ai.arrivedLeg = false;

      const next = sampleAtS(ai.routeS, tvBargeCurScratch);
      const nextSign = ai.dirSign >= 0 ? 1 : -1;
      ai.wpIndex = Math.max(0, Math.min(pts.length - 1, next.segIdx));

      const hullHalfBeam = Math.max(0.85, beam * 0.5);
      const effHw = next.hw;
      const maxLat = Math.max(0.0, Math.min(effHw * 0.88 - hullHalfBeam, effHw - hullHalfBeam - 0.25));
      const laneFrac = 0.28 + passingUrgency * 0.08;
      const targetLat = nextSign * Math.min(maxLat, laneFrac * effHw);
      ai.laneLat = Number.isFinite(ai.laneLat)
        ? (ai.laneLat + (targetLat - ai.laneLat) * Math.min(1, h * 1.8))
        : targetLat;
      const clampedLat = Math.max(-maxLat, Math.min(maxLat, ai.laneLat));

      const prevX = ai.x, prevZ = ai.z;
      ai.x = next.cx + next.snx * clampedLat;
      ai.z = next.cz + next.snz * clampedLat;
      const stepDist = Math.hypot(ai.x - prevX, ai.z - prevZ);
      const realSpd = h > 1e-4 ? (stepDist / h) : ai.speed;
      ai.vx = h > 1e-4 ? (ai.x - prevX) / h : next.tx * nextSign * ai.speed;
      ai.vz = h > 1e-4 ? (ai.z - prevZ) / h : next.tz * nextSign * ai.speed;

      // Steer hull yaw smoothly with real river-sweep angular inertia scaled to actual headway (zero stationary spin).
      // In very narrow reaches, pole the bow gently aligned during landing turnaround rather than sweeping broadside across banks.
      const look2 = sampleAtS(ai.routeS + nextSign * Math.min(14.0, totalLen * 0.16), tvBargeLookScratch);
      const desiredYaw = Math.atan2(look2.tx * nextSign, -(look2.tz * nextSign));
      const dYaw = wrapAnglePi(desiredYaw - ai.yaw);
      const bargeFlowSpd = h > 1e-4 ? Math.min(ai.speed, realSpd) : ai.speed;
      const bargeRawFlow = Math.max(0, Math.min(1, (bargeFlowSpd - 0.04) / 0.48));
      const bargeSteerFlow = bargeRawFlow * bargeRawFlow * (3 - 2 * bargeRawFlow);
      const bargeTurnCap = handling.maxTurnRate * bargeSteerFlow;
      const targetBargeYawRate = bargeTurnCap > 0
        ? Math.max(-bargeTurnCap, Math.min(bargeTurnCap, (dYaw - ai.yawRate * 0.55) * 0.85 * bargeSteerFlow))
        : 0;
      const bargeTauYaw = bargeSteerFlow < 0.05 ? Math.min(handling.tauYaw, 0.55) : handling.tauYaw;
      ai.yawRate += (targetBargeYawRate - ai.yawRate) * (1 - Math.exp(-h / bargeTauYaw));
      if (bargeSteerFlow === 0 && Math.abs(ai.yawRate) < 1e-4) ai.yawRate = 0;
      ai.yaw = wrapAnglePi(ai.yaw + ai.yawRate * h);

      // Oars ONLY row when the barge is genuinely making headway; if stopped/braking/dwelling, oars immediately rest feathered!
      ai.motion = (ai.terminalDwellSec > 0 || speedMul <= 0.04 || realSpd < 0.10)
        ? 0.0
        : (upstream ? Math.min(1.45, 1.05 + Math.abs(flowTrackAlong) * 0.28) : Math.max(0.55, 0.85))
          * Math.max(0.25, Math.min(1.15, realSpd / 1.25));
      ai.sailSet = 0;
      ai.tacking = false;
      ai.heldByWeather = false;

      let stWy = next.wy;
      if (riverFlowAt) {
        const iwCenter = riverOutCapable
          ? riverFlowAt(next.cx + worldOffsetX, next.cz + worldOffsetZ, tvRiverFlowScratch)
          : riverFlowAt(next.cx + worldOffsetX, next.cz + worldOffsetZ);
        if (iwCenter && Number.isFinite(iwCenter.wy) && (!Number.isFinite(iwCenter.dist) || !Number.isFinite(iwCenter.hw) || iwCenter.dist <= iwCenter.hw * 0.92)) {
          stWy = iwCenter.wy;
        }
      }
      if (next.seaMouth && next.estuaryT > 0.72) {
        stWy *= Math.max(0, (1 - next.estuaryT) / 0.28);
      }
      ai.y = stWy;
      ai.waterY = stWy;
      ai.channelHw = effHw;
      ai.crossTrackM = Math.abs(clampedLat);
      ai.pitch = Math.max(-0.14, Math.min(0.14, Math.asin(Math.max(-0.18, Math.min(0.18, (next.dyAlong * nextSign) / next.segLen)))));
      ai.roll = 0;

      const remSegs = ai.dirSign > 0 ? Math.max(0, totalLen - ai.routeS) : Math.max(0, ai.routeS);
      ai.progress = ai.arrivedLeg ? 1.0 : Math.max(0, Math.min(1, 1 - remSegs / totalLen));
      ai.etaDays = ai.arrivedLeg ? 0 : Math.min(8, (remSegs / Math.max(0.55, ai.speed)) * etaRate);
      continue;
    }

    // Sea sailing vessel autopilot
    let targetX = ai.x, targetZ = ai.z;
    let targetSpeedCap = Infinity;
    let sailTarget = activeStorm ? 0.45 : 1.0;

    // Helper: choose nearest reciprocal berth heading (bow-in OR stern-in parallel to quay, never spinning 180° in a slip).
    const nearestParallelYaw = (brot, refYaw) => {
      const a0 = wrapAnglePi(brot);
      const a1 = wrapAnglePi(brot + Math.PI);
      return Math.abs(wrapAnglePi(a0 - refYaw)) <= Math.abs(wrapAnglePi(a1 - refYaw)) ? a0 : a1;
    };
    const isClearSeaPoint = (qx, qz, padM = Math.max(4.5, beam * 0.85)) => {
      if (bedAt && bedAt(qx + worldOffsetX, qz + worldOffsetZ) > -(draft + 0.65)) return false;
      if (hasWaterfront && queryWaterfrontObstacle(waterfrontGrid, qx, qz, padM, tvWaterfrontScratch).hit) return false;
      return true;
    };

    if (ai.state === 'waiting_berth') {
      const last = pts?.[pts.length - 1] || berth;
      const prev = pts?.[Math.max(0, pts.length - 2)] || last;
      const lx = last ? last.x : ai.x, lz = last ? last.z : ai.z;
      const px0 = prev ? prev.x : lx, pz0 = prev ? prev.z : lz;
      const inDx = px0 - lx, inDz = pz0 - lz;
      const inL = Math.hypot(inDx, inDz) || 1;
      const ax = inDx / inL, az = inDz / inL;
      const px = -az, pz = ax;
      const qRank = Math.max(0, ai.queueRank | 0);
      const standoff = 115 + qRank * 58;
      const latSlot = qRank === 0 ? 0 : ((qRank & 1) ? 1 : -1) * Math.ceil(qRank / 2) * 46;
      // Wide, stately roadstead holding oval (patrol speed ~0.75 m/s) verified against shoals & masonry.
      const patrolA = Math.max(46, length * 2.2);
      const patrolB = Math.max(26, length * 1.2);
      const patrolAng = elapsedSec * 0.016 + ai.phaseRad;
      const cxWait = lx + ax * standoff + px * latSlot;
      const czWait = lz + az * standoff + pz * latSlot;
      let candX = cxWait + px * Math.sin(patrolAng) * patrolA + ax * Math.cos(patrolAng) * patrolB;
      let candZ = czWait + pz * Math.sin(patrolAng) * patrolA + az * Math.cos(patrolAng) * patrolB;
      if ((bedAt || hasWaterfront) && !isClearSeaPoint(candX, candZ)) {
        // Pull back toward safe channel axis or seaward standoff so waiting ships never steer onto headlands/quays.
        const fallbacks = [
          [cxWait, czWait],
          [lx + ax * standoff, lz + az * standoff],
          [lx + ax * (standoff + 70), lz + az * (standoff + 70)],
          [lx, lz],
        ];
        for (let fi = 0; fi < fallbacks.length; fi++) {
          if (isClearSeaPoint(fallbacks[fi][0], fallbacks[fi][1])) {
            candX = fallbacks[fi][0];
            candZ = fallbacks[fi][1];
            break;
          }
        }
      }
      targetX = candX;
      targetZ = candZ;
      targetSpeedCap = 1.25;
      sailTarget = 0.26;
      ai.heldByWeather = activeStorm;
      ai.etaDays = 0.25 + qRank * 0.12;
    } else if (ai.state === 'approaching') {
      const dest = berth || pts?.[pts.length - 1] || null;
      const bxD = dest ? dest.x : ai.x;
      const bzD = dest ? dest.z : ai.z;
      const distBerth = Math.hypot(bxD - ai.x, bzD - ai.z);
      const brot = (dest && Number.isFinite(dest.rot)) ? dest.rot : ai.yaw;
      const appX = dest?.appX ?? 0, appZ = dest?.appZ ?? 0;
      const hasAppNorm = Math.hypot(appX, appZ) > 0.1;
      // 2-stage seaward lead-in: if off-axis or approaching from behind a quay/pier, line up seaward parallel to berth first.
      if (hasAppNorm && distBerth > 24) {
        const alignYaw = nearestParallelYaw(brot, Math.atan2(bxD - ai.x, -(bzD - ai.z)));
        const tx = Math.sin(alignYaw), tz = -Math.cos(alignYaw);
        const relX = ai.x - bxD, relZ = ai.z - bzD;
        const alongOff = relX * tx + relZ * tz; // negative means astern of berth (ideal approach side)
        const seawardOff = relX * appX + relZ * appZ;
        if (seawardOff < 10 || alongOff > -8) {
          const leadX = bxD + appX * 30 - tx * 24;
          const leadZ = bzD + appZ * 30 - tz * 24;
          const altLeadX = bxD + appX * 32;
          const altLeadZ = bzD + appZ * 32;
          if (isClearSeaPoint(leadX, leadZ)) {
            targetX = leadX;
            targetZ = leadZ;
          } else if (isClearSeaPoint(altLeadX, altLeadZ)) {
            targetX = altLeadX;
            targetZ = altLeadZ;
          } else {
            targetX = bxD;
            targetZ = bzD;
          }
        } else {
          targetX = bxD;
          targetZ = bzD;
        }
      } else {
        targetX = bxD;
        targetZ = bzD;
      }
      targetSpeedCap = distBerth < 45 ? 1.35 : distBerth < 85 ? 2.0 : 2.9;
      sailTarget = activeStorm ? 0.30 : 0.42;
      ai.etaDays = 0.08;
      if (distBerth <= 26) {
        ai.state = 'docking';
        ai.dockBlockTimer = 0;
        ai.dirtySync = true;
      }
    } else if (ai.state === 'docking') {
      targetX = berth ? berth.x : ai.x;
      targetZ = berth ? berth.z : ai.z;
      const distBerth = Math.hypot(targetX - ai.x, targetZ - ai.z);
      const brotRaw = (berth && Number.isFinite(berth.rot)) ? berth.rot : ai.yaw;
      const brot = nearestParallelYaw(brotRaw, ai.yaw);
      targetSpeedCap = Math.max(0.45, Math.min(1.4, distBerth * 0.12));
      sailTarget = 0.06;
      ai.etaDays = 0.04;
      if (distBerth <= 4.5) {
        // Final mooring warp alongside berth — STILL enforces peer/player hull & masonry clearance (zero avoidance bypass).
        const pull = 1 - Math.exp(-h * 0.55);
        const stepX = (targetX - ai.x) * pull;
        const stepZ = (targetZ - ai.z) * pull;
        const candX = ai.x + stepX;
        const candZ = ai.z + stepZ;
        const dbx = Math.sin(ai.yaw), dbz = -Math.cos(ai.yaw);
        const drx = -dbz, drz = dbx;
        let dockingBlocked = false;
        if (usePeerGrid) {
          const invCell = 1 / peerGrid.cell;
          const scx = Math.floor((candX + worldOffsetX) * invCell) | 0;
          const scz = Math.floor((candZ + worldOffsetZ) * invCell) | 0;
          const items = peerGrid.items, head = peerGrid.slotHead, nextArr = peerGrid.next;
          for (let dzc = -1; dzc <= 1 && !dockingBlocked; dzc++) {
            for (let dxc = -1; dxc <= 1 && !dockingBlocked; dxc++) {
              const at = tvPeerSlot(peerGrid, scx + dxc, scz + dzc, false);
              if (at < 0) continue;
              for (let idx = head[at]; idx >= 0; idx = nextArr[idx]) {
                if (tvIsDockingHullBlocked(items[idx], routeId, candX, candZ, worldOffsetX, worldOffsetZ, dbx, dbz, drx, drz, length, beam)) {
                  dockingBlocked = true;
                  break;
                }
              }
            }
          }
        } else if (hasAvoidList) {
          for (let k = 0; k < avoidTargets.length; k++) {
            if (tvIsDockingHullBlocked(avoidTargets[k], routeId, candX, candZ, worldOffsetX, worldOffsetZ, dbx, dbz, drx, drz, length, beam)) {
              dockingBlocked = true;
              break;
            }
          }
        }
        if (!dockingBlocked && hasWaterfront) {
          const dockMargin = Math.max(1.8, beam * 0.38);
          const curWf = queryWaterfrontObstacle(waterfrontGrid, ai.x, ai.z, dockMargin, tvWaterfrontScratch);
          const curDist = curWf.hit ? curWf.dist : Infinity;
          const nextWf = queryWaterfrontObstacle(waterfrontGrid, candX, candZ, dockMargin, tvWaterfrontScratch);
          if (nextWf.hit && nextWf.dist < curDist - 0.02 && nextWf.dist < Math.max(1.8, beam * 0.36)) {
            dockingBlocked = true;
          }
        }
        if (dockingBlocked) {
          ai.dockBlockTimer = (ai.dockBlockTimer || 0) + h;
          ai.speed = 0;
          ai.vx = 0;
          ai.vz = 0;
          ai.rudder = 0;
          ai.yawRate *= Math.exp(-h * 3.0);
          if (Math.abs(ai.yawRate) < 1e-4) ai.yawRate = 0;
          ai.sailSet += (sailTarget - ai.sailSet) * (1 - Math.exp(-h * 0.65));
          ai.y = berth?.y ?? 0;
          // If persistently blocked (> 12 s), yield the berth and re-queue cleanly instead of deadlocking forever.
          if (ai.dockBlockTimer > 12.0) {
            ai.state = 'waiting_berth';
            ai.dockTarget = null;
            ai.berthKey = null;
            ai.dockBlockTimer = 0;
            ai.backingTimer = 3.5;
            ai.dirtySync = true;
          }
          continue;
        }
        ai.dockBlockTimer = 0;
        const desiredDockYaw = distBerth < 2.6 ? brot : Math.atan2(targetX - ai.x, -(targetZ - ai.z));
        const dYaw = wrapAnglePi(desiredDockYaw - ai.yaw);
        const dockTurnCap = handling.maxTurnRate * 1.15;
        const targetDockRate = Math.max(-dockTurnCap, Math.min(dockTurnCap, (dYaw - ai.yawRate * 0.8) * 0.65));
        ai.yawRate += (targetDockRate - ai.yawRate) * (1 - Math.exp(-h / Math.max(1.2, handling.tauYaw * 0.7)));
        ai.yaw = wrapAnglePi(ai.yaw + ai.yawRate * h);
        ai.x = candX;
        ai.z = candZ;
        ai.vx = h > 1e-4 ? stepX / h : 0;
        ai.vz = h > 1e-4 ? stepZ / h : 0;
        ai.speed = Math.min(ai.speed, distBerth * 0.4);
        if (distBerth <= 2.4 && Math.abs(wrapAnglePi(brot - ai.yaw)) < 0.28) {
          ai.state = 'docked';
          ai.dockedYaw = brot;
          ai.yawRate = 0;
          ai.rudder = 0;
          ai.dirtySync = true;
        }
        ai.sailSet += (sailTarget - ai.sailSet) * (1 - Math.exp(-h * 0.65));
        ai.y = berth?.y ?? 0;
        continue;
      }
    } else if (ai.state === 'departing') {
      const mouthIdx = pts && pts.length >= 2 ? Math.max(0, pts.length - 2) : 0;
      const wp = pts?.[mouthIdx] || null;
      const appX = berth?.appX ?? 0, appZ = berth?.appZ ?? 0;
      const hasAppNorm = Math.hypot(appX, appZ) > 0.1;
      const distOut = berth ? Math.hypot(ai.x - berth.x, ai.z - berth.z) : 999;
      if (hasAppNorm && distOut < 18) {
        // Gently warp/clear seaward off the stone quay face before swinging bow toward the harbor mouth.
        targetX = berth.x + appX * 32;
        targetZ = berth.z + appZ * 32;
      } else if (wp) {
        targetX = wp.x;
        targetZ = wp.z;
      } else {
        // Synthesize a verified seaward deep-water exit target when `pts === null` so departing ships never sail onto land.
        if (!Number.isFinite(ai.departExitX) || !Number.isFinite(ai.departExitZ)) {
          let bestX = ai.x - Math.sin(ai.yaw) * 140;
          let bestZ = ai.z + Math.cos(ai.yaw) * 140;
          let bestBed = Infinity;
          for (let k = 0; k < 8; k++) {
            const ang = (k / 8) * Math.PI * 2;
            const qx = ai.x + Math.sin(ang) * 160, qz = ai.z - Math.cos(ang) * 160;
            if (hasWaterfront && queryWaterfrontObstacle(waterfrontGrid, qx, qz, 10, tvWaterfrontScratch).hit) continue;
            const b = bedAt ? bedAt(qx + worldOffsetX, qz + worldOffsetZ) : -12;
            if (b < bestBed) { bestBed = b; bestX = qx; bestZ = qz; }
          }
          ai.departExitX = bestX;
          ai.departExitZ = bestZ;
        }
        targetX = ai.departExitX;
        targetZ = ai.departExitZ;
      }
      targetSpeedCap = 2.6;
      sailTarget = activeStorm ? 0.38 : 0.60;
      if (distOut > 52 || Math.hypot(targetX - ai.x, targetZ - ai.z) < 28) {
        ai.state = 'outbound';
        ai.dirSign = -1;
        ai.outboundDone = false;
        ai.wpIndex = Math.max(0, mouthIdx - 1);
      }
    } else if (pts && pts.length >= 2) {
      // Handle physical terminal loading/unloading dwell for ferries & coastal caravans.
      if (ai.terminalDwellSec > 0 && (route.phase === 'shuttle' || route.phase === 'caravan')) {
        ai.terminalDwellSec = Math.max(0, ai.terminalDwellSec - h);
        targetX = ai.x;
        targetZ = ai.z;
        targetSpeedCap = 0;
        sailTarget = 0.08;
        if (ai.terminalDwellSec <= 1e-4) {
          ai.arrivedLeg = false;
        }
      } else {
        let wp = pts[Math.max(0, Math.min(pts.length - 1, ai.wpIndex))];
        let distWp = Math.hypot(wp.x - ai.x, wp.z - ai.z);
        const prevIdxForSeg = Math.max(0, Math.min(pts.length - 1, ai.wpIndex - (ai.dirSign >= 0 ? 1 : -1)));
        const segLenLocal = Math.hypot(wp.x - pts[prevIdxForSeg].x, wp.z - pts[prevIdxForSeg].z) || 40;
        const isTerminalWp = (ai.dirSign > 0 && ai.wpIndex >= pts.length - 1) || (ai.dirSign < 0 && ai.wpIndex <= 0);
        const advanceR = isTerminalWp
          ? Math.max(18, Math.min(34, length * 1.35))
          : Math.max(22, Math.min(Math.max(42, length * 2.2), segLenLocal * 0.48));
        if (distWp < advanceR) {
          if (ai.dirSign > 0) {
            if (ai.wpIndex < pts.length - 1) {
              ai.wpIndex++;
            } else if (ai.state === 'inbound' && route.phase === 'in') {
              if (ai.dockTarget && !activeStorm) {
                ai.state = 'approaching';
              } else {
                ai.state = 'waiting_berth';
              }
              ai.dirtySync = true;
            } else if (route.phase === 'shuttle' || route.phase === 'caravan') {
              ai.dirSign = -1;
              ai.wpIndex = Math.max(0, pts.length - 2);
              ai.terminalDwellSec = 6.5;
              ai.arrivedLeg = true;
              ai.dirtySync = true;
            }
          } else {
            if (ai.wpIndex > 0) {
              ai.wpIndex--;
            } else if (ai.state === 'outbound' || route.phase === 'out') {
              if (!ai.outboundDone) {
                ai.outboundDone = true;
                ai.dirtySync = true;
              }
            } else if (route.phase === 'shuttle' || route.phase === 'caravan') {
              ai.dirSign = 1;
              ai.wpIndex = Math.min(pts.length - 1, 1);
              ai.terminalDwellSec = 6.5;
              ai.arrivedLeg = true;
              ai.dirtySync = true;
            }
          }
          wp = pts[Math.max(0, Math.min(pts.length - 1, ai.wpIndex))];
          distWp = Math.hypot(wp.x - ai.x, wp.z - ai.z);
        }
        if (ai.outboundDone && (ai.state === 'outbound' || route.phase === 'out')) {
          // Hold steady seaward heading past horizon boundary instead of orbiting pts[0] forever.
          const p0 = pts[0], p1 = pts[Math.min(pts.length - 1, 1)];
          const ex = p0.x - p1.x, ez = p0.z - p1.z;
          const el = Math.hypot(ex, ez) || 1;
          targetX = ai.x + (ex / el) * 200;
          targetZ = ai.z + (ez / el) * 200;
        } else {
          // Smooth pure-pursuit lookahead clamped to segment length so heavy ships round headlands cleanly without cutting shoals.
          const nextIdx = ai.wpIndex + (ai.dirSign >= 0 ? 1 : -1);
          const lookAheadM = Math.max(32, Math.min(Math.max(52, length * 2.6), segLenLocal * 0.65));
          if (nextIdx >= 0 && nextIdx < pts.length && distWp < lookAheadM) {
            const nextWp = pts[nextIdx];
            const segDx = nextWp.x - wp.x, segDz = nextWp.z - wp.z;
            const segL = Math.hypot(segDx, segDz) || 1;
            const lead = Math.min(segL * 0.55, lookAheadM - distWp);
            targetX = wp.x + (segDx / segL) * lead;
            targetZ = wp.z + (segDz / segL) * lead;
          } else {
            targetX = wp.x;
            targetZ = wp.z;
          }
        }

        // Also transition early if close to harbor mouth on inbound leg (requires a reserved dockTarget to approach).
        if (ai.state === 'inbound' && ai.wpIndex >= pts.length - 1 && distWp < 88) {
          if (ai.dockTarget && !activeStorm) {
            ai.state = 'approaching';
          } else {
            ai.state = 'waiting_berth';
          }
          ai.dirtySync = true;
        }
      }
    } else if (ai.state === 'outbound' && Number.isFinite(ai.departExitX) && Number.isFinite(ai.departExitZ)) {
      targetX = ai.departExitX;
      targetZ = ai.departExitZ;
    }

    const dxT = targetX - ai.x;
    const dzT = targetZ - ai.z;
    const distT = Math.hypot(dxT, dzT);
    const desiredCourse = distT > 0.5 ? Math.atan2(dxT, -dzT) : ai.yaw;

    // Windward polar & autonomous headwind tacking (clamped to actual safe lateral channel & masonry width)
    tvPolarOptsScratch.storm = activeStorm;
    tvPolarOptsScratch.sailSet = ai.sailSet;
    const polarDesired = computeSailingPolar(desiredCourse, windVec, archIndex, tvPolarOptsScratch);
    let steerYaw = desiredCourse;
    let narrowHeadwindWarp = false;
    ai.tackTimer += h;
    const allowTack = ai.state === 'inbound' || ai.state === 'outbound' || ai.state === 'caravan' || ai.state === 'shuttle';
    const isHarborManeuver = ai.state === 'waiting_berth' || ai.state === 'approaching' || ai.state === 'docking' || ai.state === 'departing';
    if (allowTack && polarDesired.inNoGoZone && polarDesired.windSpeed >= 0.8) {
      let xtrack = 0;
      let maxTackCorridor = 95;
      if (pts && pts.length >= 2) {
        const aIdx = Math.max(0, Math.min(pts.length - 1, ai.wpIndex - ai.dirSign));
        const bIdx = Math.max(0, Math.min(pts.length - 1, ai.wpIndex));
        const a = pts[aIdx], b = pts[bIdx];
        const sx = b.x - a.x, sz = b.z - a.z;
        const sl = Math.hypot(sx, sz) || 1;
        const nx = -sz / sl, nz = sx / sl;
        xtrack = (ai.x - a.x) * nx + (ai.z - a.z) * nz;
        if (bedAt || hasWaterfront) {
          const reqBed = (Number.isFinite(ai.waterY) ? ai.waterY : 0) - (draft + 0.65);
          const wfPad = Math.max(5.0, beam * 0.9);
          let freeNeg = 0, freePos = 0;
          for (let d = 10; d <= 105; d += 10) {
            const qx = ai.x - nx * d, qz = ai.z - nz * d;
            const bedOk = !bedAt || bedAt(qx + worldOffsetX, qz + worldOffsetZ) <= reqBed;
            const wfOk = !hasWaterfront || !queryWaterfrontObstacle(waterfrontGrid, qx, qz, wfPad, tvWaterfrontScratch).hit;
            if (bedOk && wfOk) freeNeg = d;
            else break;
          }
          for (let d = 10; d <= 105; d += 10) {
            const qx = ai.x + nx * d, qz = ai.z + nz * d;
            const bedOk = !bedAt || bedAt(qx + worldOffsetX, qz + worldOffsetZ) <= reqBed;
            const wfOk = !hasWaterfront || !queryWaterfrontObstacle(waterfrontGrid, qx, qz, wfPad, tvWaterfrontScratch).hit;
            if (bedOk && wfOk) freePos = d;
            else break;
          }
          const safeHalf = Math.max(0, Math.min(freeNeg, freePos) - Math.max(8, length * 0.52));
          maxTackCorridor = Math.min(95, safeHalf);
        }
      }
      if (maxTackCorridor < 22) {
        // Channel too narrow to tack under sail: shorten canvas and warp/tow slowly along channel centerline.
        ai.tacking = false;
        narrowHeadwindWarp = true;
        steerYaw = desiredCourse;
        sailTarget = Math.min(sailTarget, 0.25);
        targetSpeedCap = Math.min(targetSpeedCap, 0.85);
      } else {
        if ((Math.abs(xtrack) > maxTackCorridor && ai.tackTimer > 14.0) || ai.tackTimer > 42.0) {
          ai.tackSide = -ai.tackSide;
          ai.tackTimer = 0;
        }
        steerYaw = wrapAnglePi(polarDesired.upwindAngle + ai.tackSide * polarDesired.beta);
        ai.tacking = true;
      }
    } else {
      ai.tacking = false;
    }

    // Near + far shoal and `port.waterfront` stone seawall / quay / pier avoidance (strictly higher priority than COLREG).
    const bx = Math.sin(ai.yaw), bz = -Math.cos(ai.yaw);
    const rx = -bz, rz = bx; // starboard vector
    let shoreAvoidTurn = 0;
    let shoreUrgent = false;
    const minDepth = (Number.isFinite(ai.waterY) ? ai.waterY : 0) - (draft + 0.65);
    if (bedAt || hasWaterfront) {
      const hullMargin = ai.state === 'docking' ? Math.max(2.2, beam * 0.50) : Math.max(3.6, beam * 0.72);
      const nearDist = Math.max(10, length * 0.72);
      const farDist = Math.max(26, length * 2.1);

      let curWallHit = false, curWnx = 0, curWnz = 0;
      if (hasWaterfront) {
        const curWf = queryWaterfrontObstacle(waterfrontGrid, ai.x, ai.z, hullMargin, tvWaterfrontScratch);
        if (curWf.hit) {
          curWallHit = true;
          curWnx = curWf.nx;
          curWnz = curWf.nz;
        }
      }

      const probeRay = (angOffset, minD, maxD, margin, out) => {
        out.shoal = 0;
        out.wall = 0;
        out.total = 0;
        out.wnx = 0;
        out.wnz = 0;
        const a = ai.yaw + angOffset;
        const ux = Math.sin(a), uz = -Math.cos(a);
        const stepsN = maxD > minD + 1e-3 ? 3 : 1;
        for (let si = 0; si < stepsN; si++) {
          const d = stepsN === 1 ? minD : (minD + (maxD - minD) * (si / (stepsN - 1)));
          const qx = ai.x + ux * d;
          const qz = ai.z + uz * d;
          if (bedAt && out.shoal === 0) {
            const b = bedAt(qx + worldOffsetX, qz + worldOffsetZ);
            if (b > minDepth) out.shoal = Math.max(0.25, b - minDepth);
          }
          if (hasWaterfront && out.wall === 0) {
            const wf = queryWaterfrontObstacle(waterfrontGrid, qx, qz, margin, tvWaterfrontScratch);
            if (wf.hit) {
              out.wall = Math.max(0.35, -wf.clearance);
              let wnx = wf.nx, wnz = wf.nz;
              // Guard against thin-quay/pier overshoot past centerline: normal must face back toward the ship's water side.
              if (wnx * (-ux) + wnz * (-uz) < 0) {
                wnx = -wnx;
                wnz = -wnz;
              }
              out.wnx = wnx;
              out.wnz = wnz;
            }
          }
          if (out.shoal > 0 && (out.wall > 0 || !hasWaterfront)) break;
          if (out.wall > 0 && (out.shoal > 0 || !bedAt)) break;
        }
        out.total = out.shoal + out.wall * 2.0;
        return out;
      };

      const nearC = probeRay(0, Math.min(nearDist, length * 0.45), nearDist, hullMargin, tvProbeNearC);
      const nearL = probeRay(-0.45, nearDist, nearDist, hullMargin * 0.9, tvProbeNearL);
      const nearR = probeRay(0.45, nearDist, nearDist, hullMargin * 0.9, tvProbeNearR);
      const farC = probeRay(0, nearDist + 4, farDist * 0.85, hullMargin, tvProbeFarC);
      const farL = probeRay(-0.42, nearDist + 4, farDist, hullMargin, tvProbeFarL);
      const farR = probeRay(0.42, nearDist + 4, farDist, hullMargin, tvProbeFarR);
      const wideL = probeRay(-0.85, nearDist, farDist * 0.72, hullMargin * 0.85, tvProbeWideL);
      const wideR = probeRay(0.85, nearDist, farDist * 0.72, hullMargin * 0.85, tvProbeWideR);

      const leftHazard = nearL.total * 2.0 + farL.total + wideL.total * 0.7;
      const rightHazard = nearR.total * 2.0 + farR.total + wideR.total * 0.7;
      const nearCHit = nearC.total > 0;
      const farCHit = farC.total > 0;
      const anyFlankHit = nearL.total > 0 || nearR.total > 0 || farL.total > 0 || farR.total > 0;

      if (curWallHit || nearCHit) {
        shoreUrgent = true;
        let shoreDir = 0;
        if (curWallHit || nearC.wall > 0) {
          const wnx = curWallHit ? curWnx : nearC.wnx;
          const wnz = curWallHit ? curWnz : nearC.wnz;
          const outStbd = wnx * rx + wnz * rz;
          if (Math.abs(outStbd) > 0.12) shoreDir = outStbd > 0 ? 1 : -1;
        }
        if (shoreDir === 0) {
          if (leftHazard > rightHazard + 0.12) shoreDir = 1;
          else if (rightHazard > leftHazard + 0.12) shoreDir = -1;
          else shoreDir = ai.tackSide || 1;
        }
        shoreAvoidTurn = shoreDir * 1.15;
        if (ai.tacking && ai.tackTimer > 3) {
          ai.tackSide = shoreDir;
          ai.tackTimer = 0;
        }
        // Emergency full stop before stone masonry or near-field dry land/shoal (never capping at 1.6 m/s into a seawall).
        const wallAhead = nearC.wall > 0 || (curWallHit && (bx * curWnx + bz * curWnz) < 0.25);
        const shoalAhead = nearC.shoal > 0 && !(ai.state === 'docking' && distT < 14);
        if (wallAhead || shoalAhead) {
          targetSpeedCap = 0;
          if (Math.abs(ai.speed) < 0.14) {
            ai.hazardStallSec = (ai.hazardStallSec || 0) + h;
            if (ai.hazardStallSec >= 2.2) {
              ai.backingTimer = Math.max(ai.backingTimer || 0, 4.2);
              ai.hazardStallSec = 0;
            }
          }
        } else {
          ai.hazardStallSec = Math.max(0, (ai.hazardStallSec || 0) - h * 2);
          if (curWallHit) targetSpeedCap = Math.min(targetSpeedCap, 0.75);
        }
      } else if (farCHit || anyFlankHit) {
        ai.hazardStallSec = Math.max(0, (ai.hazardStallSec || 0) - h * 2);
        shoreUrgent = farCHit;
        let shoreDir;
        if (farC.wall > 0 && Math.abs(farC.wnx * rx + farC.wnz * rz) > 0.15) {
          shoreDir = (farC.wnx * rx + farC.wnz * rz) > 0 ? 1 : -1;
        } else if (leftHazard > rightHazard + 0.12) {
          shoreDir = 1;
        } else if (rightHazard > leftHazard + 0.12) {
          shoreDir = -1;
        } else {
          shoreDir = ai.tackSide || 1;
        }
        shoreAvoidTurn = shoreDir * (farCHit ? 0.95 : 0.72);
        if (ai.tacking && ai.tackTimer > 4) {
          ai.tackSide = shoreDir;
          ai.tackTimer = 0;
        }
        targetSpeedCap = Math.min(targetSpeedCap, farCHit ? 0.95 : 1.45);
      } else {
        ai.hazardStallSec = Math.max(0, (ai.hazardStallSec || 0) - h * 2);
      }
    }

    // Live runtime bridge avoidance for masted sea vessels (prevents tacking/COLREG deviations into low or collapsed bridges).
    if (hasBridges && !ARCHETYPE_SPECS[archIndex]?.unmasted) {
      const airNeed = (ARCHETYPE_SPECS[archIndex]?.maxAirDraftMetres ?? 16) * (route.scale || 1);
      const surfY = Number.isFinite(ai.waterY) ? ai.waterY : 0;
      const lookBridge = Math.max(48, length * 2.6);
      for (let bi = 0; bi < bridges.length; bi++) {
        const br = bridges[bi];
        if (!br || !Number.isFinite(br.x) || !Number.isFinite(br.z)) continue;
        if (!br.collapsed && Number.isFinite(br.deckY) && br.deckY >= surfY + airNeed + 0.8) continue;
        const dxB = br.x - ai.x, dzB = br.z - ai.z;
        const distB = Math.hypot(dxB, dzB);
        const reach = (br.length || 16) * 0.55 + lookBridge;
        if (distB > reach) continue;
        const fwdB = dxB * bx + dzB * bz;
        if (fwdB < -length * 0.4) continue;
        const stbdB = dxB * rx + dzB * rz;
        const turnAway = stbdB >= 0 ? -1 : 1;
        shoreUrgent = true;
        shoreAvoidTurn = turnAway * 1.15;
        if (distB < (br.length || 16) * 0.5 + Math.max(14, length * 0.85)) {
          targetSpeedCap = 0;
          if (Math.abs(ai.speed) < 0.14) {
            ai.hazardStallSec = (ai.hazardStallSec || 0) + h;
            if (ai.hazardStallSec >= 2.2) {
              ai.backingTimer = Math.max(ai.backingTimer || 0, 4.0);
              ai.hazardStallSec = 0;
            }
          }
        } else {
          targetSpeedCap = Math.min(targetSpeedCap, 0.95);
        }
        break;
      }
    }

    // Grounded vessel recovery triggers physical kedging / backing maneuver off the shoal into deep water.
    if (ai.recoveringGround) {
      ai.backingTimer = Math.max(ai.backingTimer || 0, 2.5);
    }

    // Traffic & player vessel COLREG-style avoidance with live CPA, oriented OBB/capsule clearance & dominant-threat turns (O(1) spatial grid).
    let colregTurn = 0;
    if (usePeerGrid || hasAvoidList) {
      const avoidGain = ai.state === 'docking' ? 0.55 : ai.state === 'departing' ? 0.80 : 1.0;
      const myVx = Number.isFinite(ai.vx) ? ai.vx : bx * ai.speed;
      const myVz = Number.isFinite(ai.vz) ? ai.vz : bz * ai.speed;
      tvAvoidScratch.avoidTurn = 0;
      tvAvoidScratch.bestThreatUrgency = 0;
      tvAvoidScratch.bestThreatTurn = 0;
      tvAvoidScratch.targetSpeedCap = targetSpeedCap;
      if (usePeerGrid) {
        const invCell = 1 / peerGrid.cell;
        const scx = Math.floor((ai.x + worldOffsetX) * invCell) | 0;
        const scz = Math.floor((ai.z + worldOffsetZ) * invCell) | 0;
        const items = peerGrid.items, head = peerGrid.slotHead, nextArr = peerGrid.next;
        for (let dzc = -1; dzc <= 1; dzc++) {
          for (let dxc = -1; dxc <= 1; dxc++) {
            const at = tvPeerSlot(peerGrid, scx + dxc, scz + dzc, false);
            if (at < 0) continue;
            for (let idx = head[at]; idx >= 0; idx = nextArr[idx]) {
              tvApplySeaColregAvoid(items[idx], routeId, ai.x, ai.z, worldOffsetX, worldOffsetZ, bx, bz, rx, rz, myVx, myVz, length, beam, avoidGain, tvAvoidScratch);
            }
          }
        }
      } else {
        for (let k = 0; k < avoidTargets.length; k++) {
          tvApplySeaColregAvoid(avoidTargets[k], routeId, ai.x, ai.z, worldOffsetX, worldOffsetZ, bx, bz, rx, rz, myVx, myVz, length, beam, avoidGain, tvAvoidScratch);
        }
      }
      colregTurn = tvAvoidScratch.bestThreatTurn;
      targetSpeedCap = tvAvoidScratch.targetSpeedCap;
    }

    // Priority arbitration: shore/seawall avoidance strictly outranks COLREG turns so traffic never drives a vessel into masonry.
    let avoidTurn = 0;
    if (shoreAvoidTurn !== 0) {
      if (colregTurn * shoreAvoidTurn > 0) {
        avoidTurn = Math.sign(shoreAvoidTurn) * Math.max(Math.abs(shoreAvoidTurn), Math.abs(colregTurn));
      } else {
        avoidTurn = shoreAvoidTurn;
      }
    } else {
      avoidTurn = colregTurn;
    }

    // Physical rudder lag, headway-coupled steerageway (strictly 0 at zero speed), and displacement yaw inertia (matching js/boat.js).
    const baseCourseTurn = wrapAnglePi(steerYaw - ai.yaw);
    let desiredTurn;
    if (shoreUrgent) {
      desiredTurn = (baseCourseTurn * shoreAvoidTurn > 0)
        ? Math.sign(shoreAvoidTurn) * Math.max(Math.abs(shoreAvoidTurn), Math.abs(baseCourseTurn))
        : shoreAvoidTurn;
    } else if (shoreAvoidTurn !== 0 && baseCourseTurn * shoreAvoidTurn < 0) {
      desiredTurn = shoreAvoidTurn;
    } else {
      desiredTurn = baseCourseTurn + avoidTurn;
    }

    tvPolarOptsScratch.storm = activeStorm;
    tvPolarOptsScratch.sailSet = ai.sailSet;
    const actualPolar = computeSailingPolar(ai.yaw, windVec, archIndex, tvPolarOptsScratch);

    // Open-water dead-in-irons recovery (boxhauling: back foretopsail for gentle sternway to fall off onto beam reach).
    const inOpenIrons = allowTack && !shoreUrgent && targetSpeedCap > 0.45
      && actualPolar.inNoGoZone && polarDesired.windSpeed >= 0.8 && Math.abs(ai.speed) < 0.25;
    if (inOpenIrons) {
      ai.ironsSec = (ai.ironsSec || 0) + h;
    } else if (!actualPolar.inNoGoZone || ai.speed > 0.55) {
      ai.ironsSec = 0;
    }
    const boxhaulRecover = (ai.ironsSec || 0) >= 4.0;
    if (boxhaulRecover) {
      const escapeYaw = wrapAnglePi(polarDesired.upwindAngle + (ai.tackSide || 1) * Math.max(polarDesired.beta + 0.30, 1.38));
      desiredTurn = wrapAnglePi(escapeYaw - ai.yaw);
    }

    const backingActive = (ai.backingTimer || 0) > 0;
    if (backingActive) {
      ai.backingTimer = Math.max(0, ai.backingTimer - h);
      if (!shoreUrgent && !ai.recoveringGround && ai.backingTimer < 2.2) {
        ai.backingTimer = 0;
      }
    }

    const dampedErr = desiredTurn - ai.yawRate * (handling.tauYaw * 0.65);
    const cmdRudder = Math.max(-1, Math.min(1, dampedErr / 0.55));
    const maxRudderStep = handling.rudderRate * h;
    ai.rudder += Math.max(-maxRudderStep, Math.min(maxRudderStep, cmdRudder - ai.rudder));
    const steerageRef = Math.max(0.95, handling.hullMax * 0.34);
    const speedDeadband = 0.04;
    const absFlowSpeed = Math.abs(ai.speed);
    const rawFlow = Math.max(0, Math.min(1, (absFlowSpeed - speedDeadband) / Math.max(0.25, steerageRef - speedDeadband)));
    // Physical steerageway: strictly 0 at zero headway (`|speed| <= 0.04 m/s`), climbing smoothly with real flow (ahead OR astern).
    const steerageFlow = rawFlow > 0 ? Math.pow(rawFlow, 0.72) : 0;
    const lenScale = Math.max(0.75, Math.min(1.20, (ARCHETYPE_SPECS[archIndex]?.length ?? 18) / Math.max(8, length)));
    const maxTurnRate = handling.maxTurnRate * lenScale;
    const targetYawRate = Math.max(-maxTurnRate, Math.min(maxTurnRate, ai.rudder * maxTurnRate * steerageFlow));
    const effTauYaw = steerageFlow < 0.05 ? Math.min(handling.tauYaw, 0.70) : handling.tauYaw;
    ai.yawRate += (targetYawRate - ai.yawRate) * (1 - Math.exp(-h / effTauYaw));
    if (steerageFlow === 0 && Math.abs(ai.yawRate) < 1e-4) ai.yawRate = 0;
    ai.yaw = wrapAnglePi(ai.yaw + ai.yawRate * h);

    // Harbor vessels use gentle oar/longboat-tow headway (`>= 0.85 m/s`) when wind-bound in irons so they never stall dead-stopped.
    const harborHeadwindWarp = isHarborManeuver && (polarDesired.inNoGoZone || actualPolar.inNoGoZone || actualPolar.targetSpeed < 0.55);
    const turnDrag = 1.0 - 0.18 * ai.rudder * ai.rudder;
    const rawTargetSpeed = (narrowHeadwindWarp || harborHeadwindWarp)
      ? Math.max(actualPolar.targetSpeed, 0.85)
      : actualPolar.targetSpeed;
    let desSpeed = Math.min(targetSpeedCap, rawTargetSpeed * turnDrag);
    let kedgeDirX = 0, kedgeDirZ = 0, kedgeMag = 0;
    if (backingActive) {
      // Check if water directly astern is clear/deeper; if so back topsails astern, else kedge down bed gradient to deep water.
      const astX = ai.x - bx * Math.max(10, length * 0.55);
      const astZ = ai.z - bz * Math.max(10, length * 0.55);
      const curBed = bedAt ? bedAt(ai.x + worldOffsetX, ai.z + worldOffsetZ) : -12;
      const astBed = bedAt ? bedAt(astX + worldOffsetX, astZ + worldOffsetZ) : -12;
      const astWfHit = hasWaterfront && queryWaterfrontObstacle(waterfrontGrid, astX, astZ, Math.max(3.0, beam * 0.55), tvWaterfrontScratch).hit;
      if (!astWfHit && (astBed <= minDepth || astBed < curBed - 0.05)) {
        desSpeed = -0.68;
      } else if (bedAt || hasWaterfront) {
        // Wedged stern-to or stranded on shoal: kedge gently along deepest clear direction into navigable water.
        let bestKx = -bx, bestKz = -bz, bestScore = -1e9;
        for (let k = 0; k < 8; k++) {
          const ang = (k / 8) * Math.PI * 2;
          const ux = Math.sin(ang), uz = -Math.cos(ang);
          const qx = ai.x + ux * 16, qz = ai.z + uz * 16;
          if (hasWaterfront && queryWaterfrontObstacle(waterfrontGrid, qx, qz, Math.max(3.5, beam * 0.65), tvWaterfrontScratch).hit) continue;
          const depthScore = bedAt ? -bedAt(qx + worldOffsetX, qz + worldOffsetZ) : 10;
          if (depthScore > bestScore) { bestScore = depthScore; bestKx = ux; bestKz = uz; }
        }
        kedgeDirX = bestKx;
        kedgeDirZ = bestKz;
        kedgeMag = 0.62;
        desSpeed = -0.45;
      }
    } else if (boxhaulRecover) {
      desSpeed = -0.38;
    }
    const emergencyBrake = !backingActive && !boxhaulRecover && targetSpeedCap <= 0.05;
    const accelTau = (backingActive || boxhaulRecover)
      ? 1.4
      : ((narrowHeadwindWarp || harborHeadwindWarp) ? Math.min(handling.tauAccel, 9.0) : handling.tauAccel);
    const surgeTau = emergencyBrake
      ? 1.1
      : (desSpeed >= ai.speed ? accelTau : handling.tauDecel);
    ai.speed += (desSpeed - ai.speed) * (1 - Math.exp(-h / Math.max(0.25, surgeTau)));
    if (emergencyBrake && Math.abs(ai.speed) < 0.02) ai.speed = 0;
    const finalSail = backingActive ? 0.12 : Math.min(sailTarget, actualPolar.targetSailSet);
    ai.sailSet += (finalSail - ai.sailSet) * (1 - Math.exp(-h * 0.55));

    const bowX = Math.sin(ai.yaw), bowZ = -Math.cos(ai.yaw);
    const leeDir = actualPolar.leewayDir;
    const leeMag = Math.max(0, ai.speed) * actualPolar.leewayRad;
    const gvx = kedgeMag > 0 ? kedgeDirX * kedgeMag : (bowX * ai.speed + leeDir[0] * leeMag);
    const gvz = kedgeMag > 0 ? kedgeDirZ * kedgeMag : (bowZ * ai.speed + leeDir[1] * leeMag);
    ai.x += gvx * h;
    ai.z += gvz * h;
    ai.vx = gvx;
    ai.vz = gvz;
    ai.y = 0;
    ai.pitch += (0 - ai.pitch) * Math.min(1, h * 2.2);
    // Combine windward sail heel with outward centrifugal heel in turns (positive yawRate starboard -> positive roll port).
    const turnHeel = ai.yawRate * ai.speed * 0.08;
    const targetRoll = Math.max(-0.28, Math.min(0.28, actualPolar.heel + turnHeel));
    ai.roll += (targetRoll - ai.roll) * (1 - Math.exp(-h * 1.4));
    ai.motion = Math.min(1.6, Math.abs(ai.speed) / 2.25);
    ai.heldByWeather = Boolean(activeStorm && (ai.tacking || actualPolar.targetSpeed < 1.8));

    // Remaining distance & realistic VMG-based ETA for board sync (normalized so fast-forward never explodes ETA).
    const L = Math.max(1, route.totalLen || 1);
    let remDist = distT;
    if (pts && pts.length >= 2) {
      if (ai.dirSign > 0) remDist = distT + Math.max(0, (pts[pts.length - 1].acc || 0) - (pts[ai.wpIndex]?.acc || 0));
      else remDist = distT + (pts[ai.wpIndex]?.acc || 0);
    }
    if (ai.outboundDone || ai.arrivedLeg) {
      ai.progress = 1.0;
      ai.etaDays = 0;
    } else if (ai.state === 'docking' || ai.state === 'approaching') {
      ai.progress = 0.96;
      ai.etaDays = ai.state === 'docking' ? 0.04 : 0.08;
    } else {
      ai.progress = Math.max(0, Math.min(0.99, 1 - remDist / L));
      const vmg = Math.max(0.55, (bowX * (distT > 0.5 ? dxT / distT : bowX) + bowZ * (distT > 0.5 ? dzT / distT : bowZ)) * Math.max(0, ai.speed));
      ai.etaDays = Math.min(10, (remDist / vmg) * etaRate);
    }
  } while (rem > 1e-6 && steps < 32);

  return ai;
}

function archetypeMetricsLite(index) {
  const spec = ARCHETYPE_SPECS[index];
  const model = getShipModel(spec.modelId);
  const designScale = archetypeDesignScale(spec, model);
  const yRatio0 = designScale[1] / (model.designFrame.verticalScale || 1);
  const baseHydro = spec.modelId === 'lusoria'
    ? rowingDesign('lusoria')
    : boatHydrodynamics(spec.length, spec.beam, 14, 0, spec.modelId);
  const draft = spec.modelId === 'lusoria'
    ? 0.305
    : Math.max(0.85, (baseHydro.draft - baseHydro.sinkage) * yRatio0);
  return { designScale, draft };
}

function buildArchetypeScaleWGSL() {
  const rows = [];
  for (let i = 0; i < TRADE_VESSEL_ARCHETYPES; i++) {
    const a = archetypeMetricsLite(i);
    rows.push(`vec4f(${a.designScale[0].toFixed(6)}, ${a.designScale[1].toFixed(6)}, ${a.designScale[2].toFixed(6)}, ${a.draft.toFixed(4)})`);
  }
  return `const ARCHETYPE_SCALES = array<vec4f, ${TRADE_VESSEL_ARCHETYPES}>(\n  ${rows.join(',\n  ')}\n);`;
}

function buildBargeOarPivotsWGSL() {
  const pivots = bargeOarPivotsForWGSL();
  const rows = [];
  for (let i = 0; i < 24; i++) {
    const o = i * 4;
    rows.push(`vec4f(${pivots[o].toFixed(5)}, ${pivots[o + 1].toFixed(5)}, ${pivots[o + 2].toFixed(5)}, ${pivots[o + 3].toFixed(2)})`);
  }
  return `const BARGE_OAR_PIVOTS = array<vec4f, 24>(\n  ${rows.join(',\n  ')}\n);`;
}

const BARGE_ROW_SWEEP_RAD = 0.30;
const BARGE_ROW_DIP_RAD = 0.12;

// Pre-measured deterministic sail brail yard/peak/tack coordinates for the 7 static trade vessel archetypes.
// Keeping these as static constants avoids synchronously building all 7 full ship assemblies (~480–850 MB CPU RAM
// and ~8.5 s on WebKit) at top-level module evaluation time before WebGPU even initializes.
const STATIC_SAIL_BRAIL_SPECS = Object.freeze({
  0: {
    1: { isLateen: false, yardY: 6.2130, yardZ: -3.2969, footY: 1.3590 },
    2: { isLateen: false, yardY: 8.3419, yardZ: -0.2121, footY: 1.3590 },
    3: { isLateen: true, peak: [0.3531, 7.4904, 5.5740], tack: [0.4514, 2.6364, 1.6437] },
  },
  1: {
    0: { isLateen: false, yardY: 5.6761, yardZ: -0.4648, footY: 2.7490 },
  },
  2: {
    1: { isLateen: false, yardY: 5.8670, yardZ: -3.8024, footY: 1.6554 },
    2: { isLateen: false, yardY: 7.0954, yardZ: -0.2814, footY: 2.0941 },
    3: { isLateen: true, peak: [0.3708, 6.5689, 5.6834], tack: [0.4196, 2.5328, 3.7320] },
    4: { isLateen: false, yardY: 9.2012, yardZ: -0.2134, footY: 7.6219 },
    5: { isLateen: false, yardY: 1.7870, yardZ: -7.3000, footY: 0.7341 },
  },
  3: {
    0: { isLateen: false, yardY: 5.1884, yardZ: -1.5283, footY: 1.5031 },
  },
  4: {
    0: { isLateen: false, yardY: 0.4177, yardZ: 0.1856, footY: 0.2871 },
  },
  5: {
    4: { isLateen: true, peak: [0.3230, 10.8145, 2.0128], tack: [0.5213, 1.9670, -5.9197] },
    8: { isLateen: true, peak: [0.3346, 7.9561, 4.7082], tack: [0.4682, 1.7969, -0.6352] },
    12: { isLateen: true, peak: [0.3441, 5.8123, 6.2337], tack: [0.4223, 2.3073, 3.1059] },
  },
  6: {
    8: { isLateen: true, peak: [0.3334, 6.0781, 3.0697], tack: [0.4639, 1.5398, -2.1525] },
  },
  7: {
    1: { isLateen: true, peak: [0.0000, 10.2000, 2.1500], tack: [0.0000, 2.4500, -5.5500] },
    2: { isLateen: true, peak: [0.0000, 7.8500, 5.4500], tack: [0.0000, 2.3500, 0.1500] },
  },
  8: {
    1: { isLateen: true, peak: [0.0000, 8.1000, -0.3500], tack: [0.0000, 2.0500, -6.9500] },
    2: { isLateen: true, peak: [0.0000, 10.0000, 3.4500], tack: [0.0000, 2.3500, -3.6500] },
    3: { isLateen: true, peak: [0.0000, 7.0500, 5.8500], tack: [0.0000, 2.1500, 1.6500] },
  },
  9: {
    1: { isLateen: false, yardY: 7.5000, yardZ: -3.6500, footY: 1.9500 },
    2: { isLateen: false, yardY: 10.2000, yardZ: -0.1200, footY: 2.2500 },
    3: { isLateen: false, yardY: 7.1000, yardZ: 3.7000, footY: 2.3500 },
  },
});

function buildSailBrailWGSL() {
  const rowsA = [];
  const rowsB = [];
  for (let a = 0; a < TRADE_VESSEL_ARCHETYPES; a++) {
    const specs = STATIC_SAIL_BRAIL_SPECS[a] || {};
    for (let s = 0; s < 16; s++) {
      const rec = specs[s];
      if (!rec) {
        rowsA.push('vec4f(-1.0, 0.0, 0.0, 0.0)');
        rowsB.push('vec4f(0.0, 0.0, 0.0, 0.0)');
      } else if (rec.isLateen) {
        rowsA.push(`vec4f(1.0, ${rec.peak[0].toFixed(4)}, ${rec.peak[1].toFixed(4)}, ${rec.peak[2].toFixed(4)})`);
        rowsB.push(`vec4f(1.0, ${rec.tack[0].toFixed(4)}, ${rec.tack[1].toFixed(4)}, ${rec.tack[2].toFixed(4)})`);
      } else {
        rowsA.push(`vec4f(0.0, ${rec.yardY.toFixed(4)}, ${rec.yardZ.toFixed(4)}, ${rec.footY.toFixed(4)})`);
        rowsB.push('vec4f(0.0, 0.0, 0.0, 0.0)');
      }
    }
  }
  return /* wgsl */ `
const SAIL_BRAIL_A = array<vec4f, ${TRADE_VESSEL_ARCHETYPES * 16}>(
  ${rowsA.join(',\n  ')}
);
const SAIL_BRAIL_B = array<vec4f, ${TRADE_VESSEL_ARCHETYPES * 16}>(
  ${rowsB.join(',\n  ')}
);

fn animateTradeSailBrail(pIn: vec3f, nIn: vec3f, material: f32, uv: vec2f, furlRaw: f32, archIdx: u32) -> array<vec3f, 2> {
  let furl = clamp(furlRaw, 0.0, 1.0);
  if (furl <= 0.002 || archIdx == 1u || archIdx == 3u || archIdx == 4u) { return array<vec3f, 2>(pIn, nIn); }
  let mFloor = floor(material);
  let m = u32(max(0.0, mFloor));
  if (m != 9u && m != 13u && m != 19u) { return array<vec3f, 2>(pIn, nIn); }
  let surfCode = min(15u, u32(max(0.0, round((material - mFloor) * 64.0))));
  let idx = min(${TRADE_VESSEL_ARCHETYPES - 1}u, archIdx) * 16u + surfCode;
  let infoA = SAIL_BRAIL_A[idx];
  if (infoA.x < -0.5) { return array<vec3f, 2>(pIn, nIn); }

  var p = pIn;
  var n = nIn;
  let nLen = max(length(nIn), 1e-5);
  let u = clamp(uv.x, 0.0, 1.0);
  let v = clamp(uv.y, 0.0, 1.0);

  if (infoA.x > 0.5) {
    // Lateen sail canvas (13u) & stitched bolt-ropes (19u): uv.y == 0 IS the oblique yard line from peak (u=0) to tack (u=1).
    let peakP = infoA.yzw;
    let tackP = SAIL_BRAIL_B[idx].yzw;
    let uBrail = clamp(u + v * 0.34, 0.0, 1.0);
    let buntSag = (0.045 + 0.085 * sin(uBrail * 3.14159265)) * v;
    let yardPt = mix(peakP, tackP, uBrail) - vec3f(0.0, buntSag, 0.0);
    let vGate = clamp(v * 20.0, 0.0, 1.0);
    let wBrail = furl * 0.96 * vGate;
    p = mix(p, yardPt, wBrail);
    let foldN = normalize(vec3f(0.88, -0.36 * v - 0.08, 0.22 * sin(u * 12.566)));
    n = normalize(mix(nIn / nLen, foldN, furl * 0.52 * vGate)) * nLen;
  } else {
    // Square sail canvas (9u) & stitched bolt-ropes (19u): lift foot smoothly up beneath exact yardY (never above yardY!).
    let yardY = infoA.y;
    let yardZ = infoA.z;
    let vGate = clamp(v * 20.0, 0.0, 1.0);
    let buntDrop = (0.055 + 0.115 * sin(u * 3.14159265)) * v;
    let targetY = min(yardY, yardY - buntDrop);
    let targetZ = yardZ - (0.04 + 0.075 * sin(u * 3.14159265)) * v;
    p.y = mix(p.y, targetY, furl * 0.96 * vGate);
    p.z = mix(p.z, targetZ, furl * 0.92 * vGate);
    p.x *= (1.0 - 0.16 * furl * v);
    let foldN = normalize(vec3f((u - 0.5) * 0.25, -0.48 * v, -0.86));
    n = normalize(mix(nIn / nLen, foldN, furl * 0.52 * vGate)) * nLen;
  }
  return array<vec3f, 2>(p, n);
}
`;
}

const SAIL_BRAIL_WGSL = /* @__PURE__ */ buildSailBrailWGSL();

// A damaged vessel's posed assembly, written into her slot of the scene's pose buffer (js/wgsl/ship-kinds.js, RIDER)
// before her fracture pass flies its shards (js/ship-fracture.js): each vertex of her own scarred copy, her oars swept
// through their stroke and her helm swung by her motion on the frame's clock, then her canvas brailed by her furl, as
// the DRAPED kind poses a whole vessel. Every normal keeps its length: past 1 it is the damage the RIDER kind reads.
export const REST_TO_POSED_WGSL = FRAME_WGSL + /* wgsl */ `
struct SourceVertex { px: f32, py: f32, pz: f32, nx: f32, ny: f32, nz: f32, mat: f32, u: f32, v: f32 };
struct PosedVertex { position: vec4f, normal: vec4f };
struct PoseUniform { phase: f32, motion: f32, archetype: f32, furl: f32 };

${buildArchetypeScaleWGSL()}
${buildBargeOarPivotsWGSL()}
${SAIL_BRAIL_WGSL}

@group(0) @binding(0) var<storage, read> srcVerts: array<SourceVertex>;
@group(0) @binding(1) var<storage, read_write> dstPosed: array<PosedVertex>;
@group(0) @binding(2) var<uniform> P: PoseUniform;
@group(0) @binding(3) var<uniform> F: Frame;

// An oar through its stroke about its thole, feathered about its own shaft on the recovery; the helm swung.
fn restPoseRowed(pos: vec3f, norm: vec3f, material: f32, archIdx: u32) -> array<vec3f, 2> {
  var p = pos;
  var n = norm;
  let m = u32(max(0.0, floor(material)));
  let oarCode = round((material - 16.0) * 64.0);
  if (archIdx == 4u && m == 16u && oarCode >= 1.0) {
    let station = min(23u, u32(oarCode) - 1u);
    let piv = BARGE_OAR_PIVOTS[station];
    let side = piv.w;
    let cyc = select(3.14159265, F.camPos.w * 2.15 + P.phase + f32(station >> 1u) * 0.16, P.motion > 0.035);
    let sweep = sin(cyc) * ${BARGE_ROW_SWEEP_RAD.toFixed(4)};
    let dip = -cos(cyc) * ${BARGE_ROW_DIP_RAD.toFixed(4)};
    var d = p - piv.xyz;
    let scBarge = ARCHETYPE_SCALES[4u];
    let uShaft = normalize(vec3f(side / scBarge.x, (${BARGE_OAR_SLOPE_M.toFixed(6)}) / scBarge.y, 0.0));
    let feather = max(0.0, -cos(cyc)) * 0.65;
    if (feather > 0.001) {
      let cf = cos(feather); let sf = sin(feather);
      let dPar = uShaft * dot(uShaft, d);
      d = dPar + (d - dPar) * cf + cross(uShaft, d) * (sf * side);
      let nPar = uShaft * dot(uShaft, n);
      n = nPar + (n - nPar) * cf + cross(uShaft, n) * (sf * side);
    }
    let cy = cos(sweep * side); let sy = sin(sweep * side);
    let dYaw = vec3f(d.x * cy - d.z * sy, d.y, d.x * sy + d.z * cy);
    let cr = cos(dip * side); let sr = sin(dip * side);
    p = piv.xyz + vec3f(dYaw.x * cr - dYaw.y * sr, dYaw.x * sr + dYaw.y * cr, dYaw.z);
    let nYaw = vec3f(n.x * cy - n.z * sy, n.y, n.x * sy + n.z * cy);
    n = vec3f(nYaw.x * cr - nYaw.y * sr, nYaw.x * sr + nYaw.y * cr, nYaw.z);
  } else if (m == 28u && P.motion > 0.05 && (archIdx == 4u || archIdx == 6u)) {
    p.x += sin(F.camPos.w * 1.45 + P.phase) * 0.075 * min(P.motion, 1.4);
  }
  return array<vec3f, 2>(p, n);
}

@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let idx = id.x;
  if (idx >= arrayLength(&srcVerts) || idx >= arrayLength(&dstPosed)) { return; }
  let sv = srcVerts[idx];
  let archIdx = min(${TRADE_VESSEL_ARCHETYPES - 1}u, u32(max(0.0, round(P.archetype))));
  let rowed = restPoseRowed(vec3f(sv.px, sv.py, sv.pz), vec3f(sv.nx, sv.ny, sv.nz), sv.mat, archIdx);
  let brailed = animateTradeSailBrail(rowed[0], rowed[1], sv.mat, vec2f(sv.u, sv.v), P.furl, archIdx);
  dstPosed[idx].position = vec4f(brailed[0], 0.0);
  dstPosed[idx].normal = vec4f(brailed[1], 0.0);
}
`;

// ============================================================================
// The trade vessels' material in the one continuum's pipeline family (js/wgsl/continuum-cut.js)
// ============================================================================
// Every trade vessel is one record of one scene of the one cut (js/continuum-scene.js), of the type her archetype's
// body is (js/ship-continuum.js). Whole, the DRAPED kind poses her from her record's spare words (phase, motion, furl);
// damaged, the RIDER kind carries her clusters on her own posed assembly in her slot of the scene's pose buffer, which
// her rest pose pass and her fracture pass write, and the cut draws her clusters alone. This is only how her surface is
// worn and lit: oak, pitch, iron, hemp and canvas where her clusters are drawn, her far body's and her splat's own
// colour beyond them, her scars from her slot's hull damage, and what shot has holed, parted or torn taken out of her
// samples by the material's mask (rule 2: no discard). Every vessel of the fleet has a slot to take when she is damaged.

// Group 0: the frame, the sky's light and the land's shadow set, as the near terrain binds them. Group 1 (in the
// material's own text): the oak, the damaged slots' hull damage and the neural material bank. Group 2: the scene.
const tradeVesselContinuumPreludeWGSL = () => FRAME_WGSL + ATMO_CORE_WGSL + RAIN_SURFACE_WGSL + SKY_RENDER_FUNCS + SHADOW_FRAME + VESSEL_LIGHTING + CANVAS_OPTICS + /* wgsl */ `
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var transLUT: texture_2d<f32>;
@group(0) @binding(2) var skyLUT: texture_2d<f32>;
@group(0) @binding(3) var sampC: sampler;
@group(0) @binding(4) var envCube: texture_cube<f32>;
@group(0) @binding(19) var<uniform> landSH: ShadowFrame;
@group(0) @binding(20) var landSolidShadow: texture_depth_2d;
@group(0) @binding(21) var landShadowCompare: sampler_comparison;
@group(0) @binding(25) var<uniform> landNearSH: ShadowFrame;
@group(0) @binding(26) var landNearShadow: texture_depth_2d;
` + LAND_CLOTH_SHADOW;

const tradeVesselContinuumRawWGSL = () => VESSEL_COLOURS_WGSL + /* wgsl */ `
@group(1) @binding(0) var oakAlbedo: texture_2d<f32>;
@group(1) @binding(1) var oakSampler: sampler;
struct HullCrater { at: vec3f, packed: u32 };
struct HullDamage {
  scale: vec4f,
  level: vec4f,
  holes: array<vec4f, ${HULL_HOLE_LIMIT}>,
  flows: array<vec4f, ${HULL_HOLE_LIMIT}>,
  craters: array<HullCrater, ${HULL_CRATER_LIMIT}>,
};
// Each damaged slot's hull damage (js/hull-flood.js), one HULL_DAMAGE_UNIFORM_BYTES apart, a slot for every vessel.
@group(1) @binding(2) var<storage, read> hullDamage: array<HullDamage>;

${buildArchetypeScaleWGSL()}

// What a corner of a vessel hands her fragments: where it stands on her at rest, in design units, and its normal
// there; its material, UV and damage; her archetype and colours, her damaged slot (0 when whole) and scale; her turn; and the far
// body's or the splat's own colour (sqrt-encoded rgb8: the far body's in its triangle's word, the splat's in her type's
// material block).
fn tradeVesselContinuumVarying(s: ContinuumSurface, v: ptr<function, ContinuumVarying>) {
  let designScale = max(vec3f(continuumTypeF(s.model, ${SHIP_CONTINUUM_MATERIAL.designScale}u), continuumTypeF(s.model, ${SHIP_CONTINUUM_MATERIAL.designScale + 1}u), continuumTypeF(s.model, ${SHIP_CONTINUUM_MATERIAL.designScale + 2}u)), vec3f(1e-4));
  let pointed = s.vertex != CONTINUUM_NO_VERTEX;
  let rides = select(0u, shipRiderVertex(s.vertex), pointed);
  let ridden = continuumPointAt(s.model, rides);
  let material = select(0.0, bitcast<f32>(ridden.word), pointed);
  (*v).local = select(s.local, ridden.position, pointed) / designScale;
  let unturned = continuumQuat(vec4f(-s.record.turn.xyz, s.record.turn.w), s.normal);
  (*v).normalLocal = normalize(unturned * designScale + vec3f(0.0, 1e-6, 0.0));
  (*v).uv = select(vec2f(0.5), continuumUV(rides), pointed);
  // How far off her own surface the coarse cut's shadow of her may stand: where her far body casts in the land's map
  // (its texels too coarse for her clusters), its step's error and swell at her scale. The map is weighed that much
  // nearer the sun on her, so the wrap round her canvas and planking never shades the canvas and planking it wraps.
  let held = continuumState(s.instance).y >> 16u;
  let slack = select(0.0, (bitcast<f32>(continuumStepWord(s.model, held, 1u)) + bitcast<f32>(continuumStepWord(s.model, held, 2u))) * continuumScale(s.record), continuumShadowShare(s.instance) > 0u);
  (*v).state = vec3f(s.wear, material, slack);
  let identity = u32(max(bitcast<f32>(s.record.spare.x), 0.0));
  // Archetype (bits 0..7), 6-bit flag colours code (bits 8..13 from identity bits 10..15), baseline sea-wear nibble (bits 14..17 from identity bits 6..9).
  (*v).ids = vec4u(
    u32(max(0.0, floor(material))),
    min(s.model, ${TRADE_VESSEL_ARCHETYPES - 1}u) | (((identity >> 10u) & 63u) << 8u) | (((identity >> 6u) & 15u) << 14u),
    identity >> 16u,
    bitcast<u32>(max(s.record.place.w, 0.25))
  );
  (*v).turn = s.record.turn;
  let word = select(continuumType(s.model, ${SHIP_CONTINUUM_MATERIAL.splat}u), s.word, s.what == CONTINUUM_FAR_ENTRY);
  let colour = vec3f(f32(word & 255u), f32((word >> 8u) & 255u), f32((word >> 16u) & 255u)) / 255.0;
  (*v).colour = colour * colour;
}

fn tradeNearShadowSample(world: vec3f, nSun: vec3f, sinA: f32, slack: f32) -> vec4f {
  if (landNearSH.origin.w < 0.5) { return vec4f(1.0, 1.0, 1.0, 0.0); }
  let nTex = max(landNearSH.texel.x, 0.025);
  let nOffset = nSun * (0.015 + nTex * 0.35 + nTex * 0.45 * sinA) + landNearSH.sun.xyz * (0.015 + nTex * 0.25);
  let pN = landNearSH.lightView * vec4f(world - landNearSH.origin.xyz + nOffset, 1.0);
  let uvN = pN.xy * vec2f(0.5, -0.5) + 0.5;
  let edgeN = min(min(uvN.x, 1.0 - uvN.x), min(uvN.y, 1.0 - uvN.y));
  let nearFade = smoothstep(0.0, 0.12, edgeN) * step(0.0, pN.z) * step(pN.z, 1.0);
  if (nearFade <= 0.001) { return vec4f(1.0, 1.0, 1.0, 0.0); }
  let nearDepth = max(landNearSH.sun.w, 1.0);
  let refN = min(pN.z - (max(0.028, nTex * 0.72) + slack) / nearDepth, 0.99999);
  let dimN = vec2i(textureDimensions(landNearShadow));
  let fDimN = max(vec2f(dimN), vec2f(1.0));
  let stepN = 0.85 / fDimN;
  var nSum = 0.0;
  let kW = array<f32, 3>(0.25, 0.5, 0.25);
  for (var ky = 0; ky < 3; ky++) {
    let oy = f32(ky - 1) * stepN.y;
    for (var kx = 0; kx < 3; kx++) {
      let ox = f32(kx - 1) * stepN.x;
      nSum += textureSampleCompareLevel(landNearShadow, landShadowCompare, uvN + vec2f(ox, oy), refN) * (kW[kx] * kW[ky]);
    }
  }
  let nearClothZ = min(pN.z - (0.05 + max(slack, 1.8 * nTex)) / nearDepth, 0.99999);
  let nearCloth = landNearClothShadow(uvN, nearClothZ);
  return vec4f(nSum * nearCloth, nearFade);
}

// The land's map at a point of her: what the solid casters leave of the sun, coloured by any canvas between, hers or
// another's (LAND_CLOTH_SHADOW). slack: how far off her surface her own shadow's caster may stand (her varying).
// Uses the high-resolution near cascade (~5 cm solid + ~7.6 cm C1 B-spline cloth) within 38 m, smoothly blending
// to the 4-tap PCF far cascade outside it.
fn tradeShadowVis(world: vec3f, normal: vec3f, slack: f32) -> vec3f {
  if (landSH.origin.w < 0.5) { return vec3f(1.0); }
  let nl = dot(normal, landSH.sun.xyz);
  let facing = select(-1.0, 1.0, nl >= 0.0);
  let nSun = normal * facing;
  let sinA = sqrt(max(1.0 - min(abs(nl), 1.0) * min(abs(nl), 1.0), 0.0));
  let texelM = max(landSH.texel.x, landSH.texel.y);
  let offset = nSun * (0.04 + texelM * 0.42 * sinA) + landSH.sun.xyz * (0.04 + texelM * 0.22);
  let p = landSH.lightView * vec4f(world - landSH.origin.xyz + offset, 1.0);
  let at = p.xy * vec2f(0.5, -0.5) + 0.5;
  let edge = min(min(at.x, 1.0 - at.x), min(at.y, 1.0 - at.y));
  let fade = smoothstep(0.0, 0.06, edge) * step(0.0, p.z) * step(p.z, 1.0);
  if (fade <= 0.0) { return vec3f(1.0); }
  let nearRes = tradeNearShadowSample(world, nSun, sinA, slack);
  if (nearRes.w >= 0.999) {
    return mix(vec3f(1.0), nearRes.rgb, fade);
  }
  let uv = clamp(at, vec2f(0.001), vec2f(0.999));
  let depth = max(landSH.sun.w, 1.0);
  let refZ = min(p.z - (0.08 + slack + texelM * 0.30) / depth, 0.99999);
  let dim = vec2f(textureDimensions(landSolidShadow));
  let stepUV = 0.65 / max(dim, vec2f(1.0));
  var s = 0.0;
  s += textureSampleCompareLevel(landSolidShadow, landShadowCompare, uv + vec2f(-stepUV.x, -stepUV.y), refZ) * 0.25;
  s += textureSampleCompareLevel(landSolidShadow, landShadowCompare, uv + vec2f(stepUV.x, -stepUV.y), refZ) * 0.25;
  s += textureSampleCompareLevel(landSolidShadow, landShadowCompare, uv + vec2f(-stepUV.x, stepUV.y), refZ) * 0.25;
  s += textureSampleCompareLevel(landSolidShadow, landShadowCompare, uv + vec2f(stepUV.x, stepUV.y), refZ) * 0.25;
  // The canvas map's texels are twice the solid map's, and a sail weighed against its own canvas there would shade
  // itself in blocks of them; so canvas is weighed at least two cloth texels nearer the sun. A sail takes no
  // shadow of its own, and the deck and hull under it, metres off, take its colour whole.
  let clothZ = min(p.z - (0.12 + max(slack, 4.0 * texelM)) / depth, 0.99999);
  let farVis = s * landClothShadow(uv, clothZ);
  return mix(vec3f(1.0), mix(farVis, nearRes.rgb, nearRes.w), fade);
}

fn isWoodMat(m: u32) -> bool {
  return m == 0u || m == 1u || m == 5u || m == 6u || m == 7u || m == 10u || m == 14u || m == 15u || m == 16u || m == 17u || m == 18u || m == 28u;
}
fn isRopeMat(m: u32) -> bool { return m == 2u || m == 12u || m == 19u; }
fn isSailMat(m: u32) -> bool { return m == 9u || m == 13u; }

// A damaged slot's shot holes about a point at rest (design units): below 0 inside one, else how near its rim.
fn hullHoleRim(slot: u32, p: vec3f) -> f32 {
  var rim = 0.0;
  let metres = p * hullDamage[slot].scale.xyz;
  let holes = min(u32(hullDamage[slot].scale.w), ${HULL_HOLE_LIMIT}u);
  for (var i = 0u; i < holes; i++) {
    let hole = hullDamage[slot].holes[i];
    let d = metres - hole.xyz;
    if (abs(d.x) > 1.2) { continue; }
    let distance = length(d.yz * vec2f(1.0, 0.82));
    if (distance > hole.w * 1.8 + 0.08) { continue; }
    let around = d.yz / max(length(d.yz), 0.0001);
    let ragged = 0.84 + 0.55 * gnoise(around * 1.7 + hole.xz * 9.0) + 0.2 * gnoise(vec2f(metres.z * 22.0, metres.y * 48.0));
    let edge = hole.w * ragged;
    if (distance < edge) { return -1.0; }
    rim = max(rim, 1.0 - smoothstep(edge, edge * 1.3 + 0.035, distance));
  }
  return rim;
}
fn ropeParted(p: vec3f, dmg: f32) -> bool {
  return dmg > 0.58 && gnoise(vec2f((p.x + p.z) * 32.0, p.y * 48.0)) > 1.18 - dmg * 0.65;
}
fn canvasTearMask(uv: vec2f, p: vec3f, mat: u32, dmg: f32) -> f32 {
  let warpTear = gnoise(vec2f(uv.x * 42.0 + floor(uv.x * 10.0) * 3.7, uv.y * 8.5));
  let shotTear = gnoise(vec2f(uv.x * 16.0 + p.x * 2.1, uv.y * 16.0 + p.y * 1.9));
  let fray = gnoise(vec2f(uv.x * 170.0, uv.y * 55.0));
  let sqEdge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let triEdge = min(min(uv.x, uv.y), (1.0 - uv.x - uv.y) * 0.70710678);
  let keepRim = (1.0 - smoothstep(0.0, 0.035, select(sqEdge, triEdge, mat == 13u))) * 0.35;
  let val = warpTear * 0.48 + shotTear * 0.34 + fray * 0.18 - keepRim;
  let thr = clamp(0.96 - dmg * 0.56, 0.24, 0.92);
  return val - thr;
}

// Her clusters' surface, as her parts are built: shaded wherever she is drawn, and kept where her clusters are.
fn tvShadeFragment(in: ContinuumVarying, front: bool) -> vec4f {
  let stateVal = in.state.x;
  let rawMat = in.state.y;
  let aIdx = min(in.ids.y & 255u, ${TRADE_VESSEL_ARCHETYPES - 1}u);
  let sc4 = ARCHETYPE_SCALES[aIdx];
  let draftRatio = max(sc4.w, 0.4);
  let tvTurn = in.turn;
  let tvEye = continuumEye();
  let tvScaleMul = bitcast<f32>(in.ids.w);
  let tvScaleMetres = sc4.xyz * tvScaleMul;
  let p = in.local;
  let tvMetres = p * tvScaleMetres;
  let tvNpbrMarker = 1;
  let matFrac = fract(rawMat);
  let m = in.ids.x;
  let isLusoria = aIdx == 4u;
  let isLusoriaOar = (m == 16u && isLusoria && matFrac > 0.004);
  let isLusoriaSweep = (m == 17u && isLusoria);
  let isGunwaleTube = isLusoria && m == 15u && abs(in.normalLocal.y) > 0.58;

  // Metric oak grain UVs matching Niña's 0.96 across-grain × 0.36 along-grain density across all 7 archetypes.
  // Continuum UVs are unorm16-packed in [0, 1] for sails, so all hull/wood/trim/rope coordinates derive strictly
  // from metric hull position tvMetres (never clamped in.uv) so upper hull strakes and transoms never stretch.
  let transomFace = abs(in.normalLocal.z) > 0.72;
  let alongHull = select(tvMetres.z, tvMetres.x, transomFace);
  let course = tvMetres.y / 0.22;
  let courseBoard = floor(course);
  let tvPaintedWoodMat = (m == 20u || m == 21u || m == 24u || m == 26u);
  var oakUV = in.uv;
  if (m == 15u) {
    oakUV = select(
      vec2f(course * 0.24 + courseBoard * 0.37, alongHull * 0.36 + fract(sin(courseBoard * 17.1) * 437.5)),
      vec2f(tvMetres.x * 0.96, tvMetres.z * 0.36),
      isGunwaleTube
    );
  } else if (m == 10u || isLusoriaOar || isLusoriaSweep) {
    let upSpar = abs(in.normalLocal.y) < 0.55 && !isLusoriaOar && !isLusoriaSweep;
    let sparAng = atan2(in.normalLocal.x, in.normalLocal.z);
    oakUV = select(
      vec2f((tvMetres.y + tvMetres.z) * 0.96, tvMetres.x * 0.42),
      vec2f(sparAng * 0.35, tvMetres.y * 0.45),
      upSpar
    );
  } else if (m == 0u) {
    oakUV = vec2f(tvMetres.x * 0.96, tvMetres.z * 0.33);
  } else if (isWoodMat(m) || m == 28u || tvPaintedWoodMat) {
    let horiz = abs(in.normalLocal.y) > 0.65;
    oakUV = select(
      select(vec2f(tvMetres.y * 0.96, tvMetres.z * 0.35), vec2f(tvMetres.y * 0.96, tvMetres.x * 0.35), transomFace),
      vec2f(tvMetres.x * 0.96, tvMetres.z * 0.35),
      horiz
    );
  }

  // Uniform control flow: sample oak albedo and evaluate screen-space derivatives before any branches.
  let timberRaw = pow(textureSample(oakAlbedo, oakSampler, oakUV).rgb, vec3f(2.2));
  let relief = dot(timberRaw, vec3f(0.2126, 0.7152, 0.0722));
  let broad = gnoise(vec2f(oakUV.x * 18.0, oakUV.y * 0.7));
  let grain = gnoise(vec2f(oakUV.x * 180.0 + broad * 3.0, oakUV.y * 5.0));
  let oakFootprint = max(length(dpdx(oakUV)), length(dpdy(oakUV)));
  let courseAA = max(fwidth(course), 0.001);
  let deckPlankStep = select(0.145, 0.17, isLusoria);
  let deckCourse = (tvMetres.x + 2.4) / deckPlankStep;
  let deckPlankId = floor(deckCourse);
  let deckAA = max(fwidth(deckCourse), 0.002);
  let deckButtCoord = (tvMetres.z + fract(deckPlankId * 0.413) * 2.0) / 2.6;
  let deckButtAA = max(fwidth(deckButtCoord), 0.001);
  let buttCoord = (alongHull + fract(sin(courseBoard * 73.17) * 4321.1) * 2.6) / 2.6;
  let buttAA = max(fwidth(buttCoord), 0.0005);
  let sailDepth = canvasThickness(in.uv, m);
  let clothSeam = abs(fract(in.uv.x * 10.0) - 0.5);
  let clothAA = max(fwidth(clothSeam), 0.001);
  let uvFw = abs(dpdx(in.uv)) + abs(dpdy(in.uv));
  let weaveAA = max(fwidth(in.uv.x + in.uv.y), 0.001);
  let reefDist = min(abs(in.uv.y - 0.26), abs(in.uv.y - 0.52));
  let reefAA = max(fwidth(in.uv.y), 0.0005);
  let dxW = dpdx(in.world);
  let dyW = dpdy(in.world);
  let metFootprint = max(length(dpdx(tvMetres)), length(dpdy(tvMetres)));

  let nBase = normalize(in.normal) * select(-1.0, 1.0, front);
  var n = nBase;
  let sx = cross(dyW, nBase);
  let sy = cross(nBase, dxW);
  let det = dot(dxW, sx);
  let triAreaW = length(cross(dxW, dyW));
  let bumpConf = smoothstep(0.08, 0.25, abs(det) / max(triAreaW, 1e-12));
  let invDet = sign(det) / max(abs(det), max(triAreaW * 0.08, 1e-6));

  let timber = timberRaw * vec3f(1.02, 0.98, 0.88);
  let strakeEdge = min(fract(course), 1.0 - fract(course));
  let seam = select(1.0 - smoothstep(0.008, 0.035 + courseAA, strakeEdge), 0.0, isGunwaleTube);
  let buttEdge = min(fract(buttCoord), 1.0 - fract(buttCoord));
  let buttSeam = select(1.0 - smoothstep(0.001, 0.004 + buttAA, buttEdge), 0.0, isGunwaleTube);
  let deckEdge = min(fract(deckCourse), 1.0 - fract(deckCourse));
  let deckSeam = 1.0 - smoothstep(0.014, 0.038 + deckAA, deckEdge);
  let deckButtEdge = min(fract(deckButtCoord), 1.0 - fract(deckButtCoord));
  let deckButtSeam = 1.0 - smoothstep(0.001, 0.004 + deckButtAA, deckButtEdge);
  let deckCaulk = max(deckSeam, deckButtSeam * 0.85);
  let boardHash = 0.88 + 0.16 * fract(sin(courseBoard * 74.17) * 4321.1);

  // Authentic Cog/Carrack castle framing ONLY on elevated Cog (0,1) & Carrack (2,3) fore/aft castle bulkheads (never lower hull strakes)
  let isCogOrCarrack = aIdx <= 3u;
  let isCarrack = aIdx == 2u || aIdx == 3u;
  let castleForeZ = select(-3.85, -3.55, isCarrack);
  let castleAftZ = select(2.35, 1.95, isCarrack);
  let isCastleWall = isCogOrCarrack && m == 15u && p.y > 1.85 && abs(in.normalLocal.x) > 0.32 && (p.z > castleAftZ || p.z < castleForeZ);
  let castleMoulding = select(0.0, 1.0 - smoothstep(0.14, 0.22, abs(fract(course * 0.3333) - 0.5) * 3.0), isCastleWall);
  let castleFuttock = select(0.0, 1.0 - smoothstep(0.038, 0.062, abs(fract(p.z / 0.62) - 0.5)), isCastleWall && isCarrack && castleMoulding < 0.5);
  let castleRelief = castleMoulding * 0.0024 + castleFuttock * 0.0018;

  let plankedWall = !isGunwaleTube && (m == 15u || (m == 1u && abs(in.normalLocal.y) < 0.35));
  let woodJoin = select(select(0.0, deckCaulk * 0.85, m == 0u), max(seam, buttSeam * 0.8), plankedWall);
  let grainFiltered = mix(0.5, grain, 1.0 - smoothstep(0.0004, 0.0018, oakFootprint));
  let woodBump = relief * 0.00045 * (1.0 - smoothstep(0.0015, 0.006, oakFootprint)) - woodJoin * 0.0014 + castleRelief;
  let woodGrad = (dpdx(woodBump) * sx + dpdy(woodBump) * sy) * invDet;

  // Sail canvas 10-panel pillowing, seam puckering & reef-band relief
  let panelPillow = sin(fract(in.uv.x * 10.0 + 0.5) * 3.14159265);
  let seamPucker = sin(in.uv.y * 95.0 + floor(in.uv.x * 10.0) * 2.3) * (1.0 - smoothstep(0.0, 0.08, clothSeam));
  let reefBand = select(0.0, 1.0 - smoothstep(0.007, 0.014 + reefAA, reefDist), m == 9u);
  let canvasRelief = (panelPillow * 0.0032 + seamPucker * 0.0011 + reefBand * 0.0018) * (1.0 - smoothstep(0.004, 0.025, weaveAA));
  let canvasGrad = (dpdx(canvasRelief) * sx + dpdy(canvasRelief) * sy) * invDet;

  // Cast-iron micro-oxide & pit relief
  let ironCoarse = gnoise(vec2f(tvMetres.z * 9.0 + tvMetres.x * 5.0, tvMetres.y * 9.0));
  let ironPits = gnoise(vec2f(tvMetres.z * 68.0, tvMetres.y * 68.0 + tvMetres.x * 34.0));
  let ironRelief = (ironCoarse * 0.0016 - smoothstep(0.62, 0.92, ironPits) * 0.0014) * (1.0 - smoothstep(0.008, 0.045, metFootprint));
  let ironGrad = (dpdx(ironRelief) * sx + dpdy(ironRelief) * sy) * invDet;

  // Dynamic waterline wave-splash capillary meniscus
  let tvWet = clamp((1.0 - smoothstep(0.0, 0.34, abs(in.world.y))) * select(0.0, 0.62, in.world.y < 1.6 && abs(in.normalLocal.x) > 0.22), 0.0, 0.85);

  var albedo = timber * boardHash;
  var rough = clamp(0.86 + (0.2 - relief) * 0.20 + (grainFiltered - 0.5) * 0.06, 0.78, 0.95);
  var metal = 0.0;
  var isSail = false;
  var isBunting = false;
  var emitGlow = vec3f(0.0);

  if (isWoodMat(m) || m == 28u) {
    n = normalize(nBase - clamp(woodGrad, vec3f(-0.14), vec3f(0.14)) * bumpConf);
  }

  if (m == 0u) {
    // Weathered caulked deck planks matching Niña deck joinery
    let plankSalt = 0.88 + 0.16 * fract(sin(deckPlankId * 74.17) * 4321.1);
    let endJoint = abs(fract(deckButtCoord) - 0.5);
    albedo = timber * plankSalt * mix(0.32, 1.0, smoothstep(0.001, 0.004 + deckButtAA, endJoint));
    albedo = mix(albedo, vec3f(0.015, 0.011, 0.008), deckCaulk * 0.86);
    rough = mix(rough, 0.94, deckCaulk);
  } else if (m == 15u) {
    // Exterior hull planking: caulked strakes, castle mouldings & waterproof Stockholm pitch-tar below waterline
    let tar = select(1.0 - smoothstep(-0.22 * draftRatio, 0.02, p.y), 0.0, isGunwaleTube);
    albedo = timber * boardHash * 0.93 * (1.0 - max(seam, buttSeam * 0.8) * 0.58);
    albedo = mix(albedo, vec3f(0.025, 0.022, 0.018), tar * 0.90);
    rough = mix(rough, 0.78, tar);
    if (isCastleWall) {
      let frameWeight = clamp(castleMoulding + castleFuttock * 0.88, 0.0, 1.0);
      if (frameWeight > 0.01) {
        albedo = mix(albedo, timber * vec3f(0.20, 0.18, 0.15), frameWeight);
        rough = mix(rough, 0.90, frameWeight);
      }
    }
  } else if (m == 10u) {
    // Pine masts & yards with longitudinal checking + dark wrought-iron mast hoops
    let sparHoriz2 = dot(in.normalLocal.xz, in.normalLocal.xz);
    let sparAngle = select(0.0, atan2(in.normalLocal.x, in.normalLocal.z), sparHoriz2 > 1e-8);
    let sparGrain = 0.92 + 0.08 * sin(sparAngle * 24.0 + gnoise(vec2f(p.y * 6.0, p.z * 6.0)) * 4.0);
    let checkCrack = smoothstep(0.86, 0.95, sin(sparAngle * 11.0 + p.y * 2.5));
    let band = select(0.0, 1.0 - smoothstep(0.036, 0.075, abs(fract(p.y * 0.65) - 0.5)), sparHoriz2 > 0.35);
    albedo = mix(timber * vec3f(1.08, 0.92, 0.68) * sparGrain * (1.0 - checkCrack * 0.28), vec3f(0.032, 0.031, 0.029), band * 0.78);
    metal = mix(0.0, 0.45, band * 0.78);
    rough = mix(clamp(0.74 + (1.0 - sparGrain) * 0.14 + checkCrack * 0.12, 0.68, 0.90), 0.58, band);
  } else if (m == 16u && !isLusoriaOar) {
    // Tarred wales, stempost, deadeyes & stay collars matching Niña (caravel.js:558)
    albedo = timber * vec3f(0.20, 0.18, 0.15) * (1.0 - seam * 0.30);
    rough = 0.90;
  } else if (m == 17u && !isLusoriaSweep) {
    // Warm ochre painted cap rails, catheads, transom mouldings & balustrade rails matching Niña (caravel.js:559)
    albedo = timber * vec3f(1.10, 1.00, 0.80) * (1.0 - seam * 0.25);
    rough = clamp(rough - 0.04, 0.74, 0.90);
  } else if (m == 1u || m == 5u || m == 6u || m == 7u || m == 14u || m == 16u || m == 17u || m == 18u || m == 28u) {
    // Oak frames, oars, steering sweeps/tillers, casks, benches & sternpost
    let isKeelOrPost = (abs(p.x) < 0.068 && p.y < -0.46) || (abs(p.x) < 0.055 && p.z > 5.25 && p.y < 1.05);
    let isCapRail = p.y > 0.58 && in.normalLocal.y > 0.52 && abs(p.x) > 0.32 && m == 1u;
    let baseOak = select(select(vec3f(0.88, 0.84, 0.76), vec3f(1.06, 0.94, 0.74), isLusoriaOar || isLusoriaSweep || m == 28u), vec3f(1.10, 1.00, 0.80), isCapRail);
    albedo = mix(timber * baseOak * (1.0 - woodJoin * 0.45), timber * vec3f(0.20, 0.18, 0.15), select(0.0, 0.88, isKeelOrPost));
    if (m == 14u) { albedo *= 0.62; }
  } else if (m == 3u || m == 8u) {
    // Cast & wrought iron anchors, ordnance, pintle straps, chainplates & barrel hoops
    let oxide = smoothstep(0.56, 0.88, ironCoarse);
    albedo = mix(vec3f(0.038, 0.037, 0.036), vec3f(0.085, 0.042, 0.024), oxide * 0.38);
    rough = mix(0.48, 0.78, oxide);
    metal = mix(0.76, 0.18, oxide);
    n = normalize(nBase - clamp(ironGrad, vec3f(-0.18), vec3f(0.18)));
  } else if (m == 4u) {
    albedo = vec3f(0.018, 0.014, 0.011);
    rough = 0.92;
  } else if (m == 2u || m == 12u || m == 19u) {
    // 3D Helical 3-strand laid hemp shrouds (2u), running lines (12u) & bolt-ropes (19u)
    let rLoc = normalize(in.normalLocal);
    let ropeLenM = select(tvMetres.y, tvMetres.z + tvMetres.x, abs(in.normalLocal.y) > 0.55);
    let ropeAz = atan2(rLoc.x, rLoc.z + rLoc.y * 0.35);
    let layPhase = ropeLenM * 52.0 + ropeAz * 3.0;
    let layFade = 1.0 - smoothstep(0.6, 2.6, metFootprint * 52.0);
    let strandCos = abs(cos(layPhase * 0.5));
    let groove = 1.0 - strandCos;
    let yarnRipple = sin(ropeLenM * 220.0 - ropeAz * 9.0) * 0.06 * layFade;
    let baseCord = select(vec3f(0.29, 0.22, 0.135), vec3f(0.036, 0.030, 0.024), m == 2u);
    albedo = baseCord * mix(1.0, 0.58 + 0.52 * strandCos + yarnRipple, layFade);
    rough = select(0.88, 0.76, m == 2u) + groove * 0.08 * layFade;
    let twistTilt = sin(layPhase) * 0.24 * layFade;
    n = normalize(nBase + continuumQuat(tvTurn, vec3f(0.0, twistTilt, twistTilt * 0.5)));
  } else if (m == 9u || m == 13u) {
    // Woven flax/hemp Baltic canvas with stitched 10-panel seams, per-panel aging, bolt-rope hem shadow,
    // reef bands, subtle corner tabling & analytic wind-belly cloth pillowing;
    // East Asian Ming junk (aIdx == 9u) carries sun-tanned ochre-tanbark woven bamboo-matting sails.
    isSail = true;
    let warpWeft = 0.94 + 0.055 * gnoise(in.uv * vec2f(95.0, 82.0)) * (1.0 - smoothstep(0.004, 0.022, weaveAA));
    let agedCloth = 0.93 + 0.055 * gnoise(in.uv * vec2f(18.0, 14.0));
    let panelTone = 0.97 + 0.055 * fract(sin(floor(in.uv.x * 10.0) * 91.7) * 43758.5);
    let seamLine = 1.0 - smoothstep(0.006, 0.022 + clothAA, clothSeam);
    let sqEdge = min(min(in.uv.x, 1.0 - in.uv.x), min(in.uv.y, 1.0 - in.uv.y));
    let triEdge = min(min(in.uv.x, in.uv.y), (1.0 - in.uv.x - in.uv.y) * 0.70710678);
    let hemLine = 1.0 - smoothstep(0.008, 0.024 + max(uvFw.x, uvFw.y), select(sqEdge, triEdge, m == 13u));
    let cornerD = min(min(length(in.uv), length(in.uv - vec2f(1.0, 0.0))), min(length(in.uv - vec2f(0.0, 1.0)), length(in.uv - vec2f(1.0, 1.0))));
    let cornerTab = 1.0 - smoothstep(0.05, 0.09, cornerD);
    // Subtle vertical & horizontal belly curvature shading so trade square sails never read as flat paper boards
    let bellyGrad = 0.92 + 0.11 * sin(clamp(in.uv.y, 0.0, 1.0) * 3.14159265) * (0.65 + 0.35 * sin(clamp(in.uv.x, 0.0, 1.0) * 3.14159265));
    let isJunk = aIdx == 9u;
    let battenShade = select(1.0, 1.0 - 0.15 * (1.0 - smoothstep(0.0, 0.08, abs(fract(in.uv.y * 6.0) - 0.5))), isJunk);
    let baseTint = select(vec3f(0.54, 0.49, 0.40), vec3f(0.51, 0.45, 0.36), m == 13u && p.y < 1.3);
    let tint = select(baseTint, vec3f(0.54, 0.39, 0.22), isJunk);
    albedo = tint * agedCloth * panelTone * warpWeft * battenShade * bellyGrad * (1.0 - seamLine * 0.18 - hemLine * 0.12 - reefBand * 0.12 - cornerTab * 0.08) * clamp(1.06 - (sailDepth - 1.0) * 0.18, 0.72, 1.04);
    rough = mix(0.93, 0.85, max(max(seamLine, reefBand), hemLine));
    let clothTan = normalize(cross(vec3f(0.0, 1.0, 0.0), nBase) + vec3f(0.001, 0.0, 0.0));
    let bellyPitch = cos(clamp(in.uv.y, 0.0, 1.0) * 3.14159265) * 0.12;
    let clothUp = normalize(cross(nBase, clothTan));
    n = normalize(nBase - clamp(canvasGrad, vec3f(-0.28), vec3f(0.28)) + clothUp * bellyPitch);
  } else if (m == 11u) {
    // Recessed crown-glass cabin mullions & glowing stern poop lanterns matching Niña (caravel.js:520)
    let mxEdge = min(fract(p.x * 11.0), 1.0 - fract(p.x * 11.0));
    let myEdge = min(fract(p.y * 10.0), 1.0 - fract(p.y * 10.0));
    let paneMask = smoothstep(0.06, 0.14, min(mxEdge, myEdge));
    let muntinCol = vec3f(0.42, 0.24, 0.055);
    let glassCol = vec3f(0.014, 0.028, 0.032);
    albedo = mix(muntinCol, glassCol, paneMask);
    rough = mix(0.52, 0.07, paneMask);
    metal = mix(0.35, 0.22, paneMask);
    if (p.z > 5.75 && abs(p.x) < 0.22) {
      let dusk = smoothstep(0.35, -0.05, F.sunDir.y);
      emitGlow = vec3f(1.35, 0.72, 0.22) * (0.28 + 0.95 * dusk);
    }
  } else if (m == 20u) {
    albedo = vec3f(0.020, 0.019, 0.017) * mix(0.86, 1.08, relief) * (1.0 - max(seam, buttSeam * 0.8) * 0.52);
    rough = clamp(0.52 + (0.22 - relief) * 0.18 + max(seam, buttSeam * 0.8) * 0.30, 0.40, 0.88);
    n = normalize(nBase - clamp(woodGrad * 0.85, vec3f(-0.25), vec3f(0.25)));
  } else if (m == 21u || m == 25u) {
    albedo = vec3f(0.48, 0.28, 0.065);
    rough = select(0.84, 0.42, m == 25u);
    metal = select(0.0, 0.68, m == 25u);
  } else if (m == 22u) {
    albedo = vec3f(0.32, 0.13, 0.065);
    rough = 0.48;
    metal = 0.70;
  } else if (m == 23u) {
    // Stowed corded merchant wool/linen burlap bales
    let baleWeave = 0.88 + 0.18 * gnoise(in.uv * 42.0 + tvMetres.xz * 18.0);
    albedo = vec3f(0.48, 0.41, 0.29) * baleWeave;
    rough = 0.93;
    n = normalize(nBase - clamp(canvasGrad * 0.8, vec3f(-0.20), vec3f(0.20)));
  } else if (m == 24u) {
    // Un-glazed kiln-fired Baetican terracotta olive-oil amphorae & red pigment trim
    let clayVar = 0.90 + 0.16 * gnoise(vec2f((tvMetres.x + tvMetres.z) * 28.0, tvMetres.y * 34.0));
    albedo = select(vec3f(0.28, 0.032, 0.020), vec3f(0.44, 0.19, 0.095) * clayVar, isLusoria);
    rough = select(0.83, 0.79, isLusoria);
  } else if (m == 26u) {
    albedo = vec3f(0.020, 0.042, 0.10);
  } else if (m == 29u || m == 30u) {
    // Her colours: the bunting of her ensign (29) and masthead pennant (30), woven in her crown's or quarantine/expedition pattern.
    isBunting = true;
    albedo = vesselColoursPattern(clamp(in.uv.x, 0.0, 1.0), clamp(in.uv.y, 0.0, 1.0), i32((in.ids.y >> 8u) & 63u), m == 30u, 1.0 - smoothstep(0.35, 1.2, weaveAA * 120.0), uvFw);
    rough = 0.86;
  }
  // Baseline sea-voyage weathering from sim hull condition & voyage length (salt-bleached planking, algae line, salt-stained canvas).
  let seaWear = f32((in.ids.y >> 14u) & 15u) / 15.0;
  if (seaWear > 0.04) {
    if (isWoodMat(m)) {
      let algaeMask = smoothstep(0.65, -0.15, tvMetres.y - draftRatio * 0.4) * seaWear;
      albedo = mix(albedo, vec3f(0.115, 0.102, 0.086), seaWear * 0.42);
      albedo = mix(albedo, vec3f(0.042, 0.072, 0.036), algaeMask * 0.48);
      rough = mix(rough, 0.94, seaWear * 0.45);
    } else if (isSail) {
      albedo = mix(albedo, vec3f(0.31, 0.26, 0.19), seaWear * 0.45);
      rough = mix(rough, 0.96, seaWear * 0.30);
    }
  }

  if (tvWet > 0.01 && m != 3u && m != 8u && m != 11u && m != 22u && m != 25u) {
    albedo *= mix(1.0, 0.62, tvWet);
    rough = mix(rough, 0.34, tvWet * 0.55);
  }
  // What the rain leaves on her: canvas, cordage, bunting and bales drink it, her timber well, her iron, glass and
  // gilding not at all (js/wgsl/rain-surface.js).
  {
    var rainDrinks = 0.6;
    if (m == 2u || m == 9u || m == 12u || m == 13u || m == 19u || m == 24u || m == 29u || m == 30u) { rainDrinks = 0.85; }
    if (m == 3u || m == 8u || m == 11u || m == 22u || m == 25u) { rainDrinks = 0.0; }
    let rained = rainWetSurface(albedo, rough, n, in.world, rainPixelFoot(in.world), rainDrinks, 1.0, 0.0, 0.0);
    albedo = rained.albedo;
    rough = rained.roughness;
  }

  let tvSlot = in.ids.z;
  if (tvSlot > 0u) {
    let slot = min(tvSlot - 1u, arrayLength(&hullDamage) - 1u);
    var holeRim = 0.0;
    if (isWoodMat(m) && u32(hullDamage[slot].scale.w) > 0u) {
      holeRim = max(hullHoleRim(slot, p), 0.0);
    }
    if (holeRim > 0.0) {
      let splinter = 0.58 + 0.85 * gnoise(vec2f(p.z * 90.0, p.y * 140.0));
      albedo = mix(albedo, vec3f(0.45, 0.32, 0.19) * splinter, holeRim);
      rough = mix(rough, 0.96, holeRim);
      metal *= (1.0 - holeRim);
    }
    let craterCount = min(u32(hullDamage[slot].level.w), ${HULL_CRATER_LIMIT}u);
    if (craterCount > 0u && isWoodMat(m)) {
      var scorch = 0.0;
      for (var ci = 0u; ci < craterCount; ci++) {
        let cr = hullDamage[slot].craters[ci];
        let crRad = max(0.06, f32(cr.packed & 0xFFFu) / 4000.0);
        let dCr = length((p - cr.at) * vec3f(0.85, 1.15, 1.0));
        scorch = max(scorch, 1.0 - smoothstep(crRad * 0.45, crRad * 2.2 + 0.12, dCr));
      }
      albedo = mix(albedo, vec3f(0.032, 0.025, 0.020), scorch * 0.88);
      rough = mix(rough, 0.98, scorch);
    }
  }
  if (stateVal > 0.04) {
    let charMix = clamp(stateVal * 0.58, 0.0, 0.82);
    albedo = mix(albedo, vec3f(0.045, 0.035, 0.026), charMix);
    rough = max(rough, 0.92);
  }

  let sunDir = normalize(F.sunDir.xyz);
  let viewDir = normalize(tvEye - in.world);
  let tvShadow = tradeShadowVis(in.world, n, in.state.z + select(0.0, 0.24, isSail || isBunting));
  let sunVis = solarShadowVisibility(tvShadow);
  let sunRad = sunIlluminance() * sunVis;
  let nDotL = max(dot(n, sunDir), 0.0);
  let skyCol = skyAtmo(normalize(vec3f(n.x * 0.35, max(n.y, 0.14), n.z * 0.35)));
  let skyZen = skyAtmo(vec3f(0.0, 0.25, 0.0));
  let seaIrr = skyZen * 0.85 + sunIlluminance() * max(sunDir.y, 0.0) * 0.28 + lunarIlluminance() * max(lunarDirection().y, 0.0) * 0.28;
  let seaCol = skyZen * 0.45 + F.waterCol.rgb * seaIrr * 0.65;
  let amb = vesselAmbient(n, skyCol, seaCol);

  let diffTint = albedo * (1.0 - metal);
  let f0 = mix(vec3f(0.04), albedo, metal);
  var direct = (diffTint / PI) * sunRad * nDotL;
  if (isSail) {
    let backCos = max(dot(-n, sunDir), 0.0);
    let trans = canvasTransmission(sailDepth, max(backCos, 0.20));
    direct += albedo * sunRad * trans * backCos * 0.42;
  }
  if (isBunting) {
    // Wool bunting lets the sun through, its colours lit from behind.
    direct += albedo * sunRad * max(dot(-n, sunDir), 0.0) * 0.30;
  }
  let spec = select(vec3f(0.0), vesselSpecular(n, viewDir, sunDir, rough, f0) * sunRad * nDotL, nDotL > 0.0);
  let refl = reflect(-viewDir, n);
  let envCol = textureSampleLevel(envCube, sampC, refl, rough * 7.0).rgb;
  let envSpec = envCol * vesselEnvironment(n, viewDir, rough, f0) * select(0.28, 0.85, metal > 0.1 || rough < 0.25);
  let moonLit = lunarSurface(n, viewDir, diffTint, rough, f0, lunarShadowVisibility(tvShadow));

  let lit = diffTint * amb * 0.82 + direct + spec + envSpec + moonLit + emitGlow;
  return vec4f(continuumAir(lit, in.world), 1.0);
}

// The far body and the splat: their own colour, lit as the vessel is. A splat faces the eye whichever way it is wound.
fn tvFarShade(in: ContinuumVarying, front: bool) -> vec4f {
  let n = normalize(in.normal) * select(select(-1.0, 1.0, front), 1.0, in.coverage.x == CONTINUUM_SPLAT_ENTRY);
  let farSun = normalize(F.sunDir.xyz);
  let farView = normalize(continuumEye() - in.world);
  let farShadow = tradeShadowVis(in.world, n, in.state.z);
  let sunRad = sunIlluminance() * solarShadowVisibility(farShadow);
  let nDotL = max(dot(n, farSun), 0.0);
  // The sun and sky her optical moments say reach what is seen of her: her canvas lets some through.
  let reach = continuumOpticLight(n, farSun, in.optics);
  let skyCol = skyAtmo(normalize(vec3f(n.x * 0.35, max(n.y, 0.14), n.z * 0.35))) * reach.z;
  let skyZen = skyAtmo(vec3f(0.0, 0.25, 0.0));
  let seaIrr = skyZen * 0.85 + sunIlluminance() * max(farSun.y, 0.0) * 0.28 + lunarIlluminance() * max(lunarDirection().y, 0.0) * 0.28;
  let seaCol = (skyZen * 0.45 + F.waterCol.rgb * seaIrr * 0.65) * reach.z;
  let amb = vesselAmbient(n, skyCol, seaCol);
  // Far, the rain darkens and films her as it does her clusters (js/wgsl/rain-surface.js).
  let rained = rainWetSurface(in.colour, 0.86, n, in.world, rainPixelFoot(in.world), 0.7, 1.0, 0.0, 0.0);
  let rough = rained.roughness;
  let f0 = vec3f(0.04);
  let direct = (rained.albedo / PI) * sunRad * (nDotL * reach.x + reach.y);
  let spec = select(vec3f(0.0), vesselSpecular(n, farView, farSun, rough, f0) * sunRad * nDotL, nDotL > 0.0);
  let envSpec = textureSampleLevel(envCube, sampC, reflect(-farView, n), rough * 7.0).rgb * vesselEnvironment(n, farView, rough, f0) * 0.28;
  let moonLit = lunarSurface(n, farView, rained.albedo, rough, f0, lunarShadowVisibility(farShadow));
  return vec4f(continuumAir(rained.albedo * amb * 0.82 + direct + spec + envSpec + moonLit, in.world), 1.0);
}

// Cluster shading runs in uniform control flow (sampling oak and derivatives); far-body / splat only runs past the cluster cut.
// Under water the capture keeps her samples by her mask as her view does (js/wgsl/continuum-cut.js), so her holes
// read from below as from above.
fn tradeVesselContinuumShade(in: ContinuumVarying, front: bool) -> vec4f {
  let near = tvShadeFragment(in, front);
  if (in.coverage.x == CONTINUUM_CLUSTER_ENTRY) { return near; }
  return tvFarShade(in, front);
}

// The samples a damaged vessel's clusters keep: none where shot has holed her timber, parted her rope or torn her canvas.
fn tradeVesselContinuumMask(in: ContinuumVarying, front: bool) -> u32 {
  let tvSlot = in.ids.z;
  if (tvSlot == 0u || (in.coverage.x != CONTINUUM_CLUSTER_ENTRY)) { return 0xffffffffu; }
  let slot = min(tvSlot - 1u, arrayLength(&hullDamage) - 1u);
  let m = in.ids.x;
  let dmg = in.state.x;
  if (isWoodMat(m) && u32(hullDamage[slot].scale.w) > 0u && hullHoleRim(slot, in.local) < 0.0) { return 0u; }
  if (isRopeMat(m) && ropeParted(in.local, dmg)) { return 0u; }
  if (isSailMat(m) && dmg > 0.04 && canvasTearMask(in.uv, in.local, m, dmg) > 0.0) { return 0u; }
  return 0xffffffffu;
}
`;

// The trade vessels' material (js/wgsl/continuum-cut.js), its view drawn by requestContinuumView and, under water, its
// capture by requestContinuumCapture. Its shading is composed once, the neural material bank's evaluation laid into it
// (js/wgsl/neural-pbr.js withNeuralPbrTradeVessels).
let tradeVesselContinuumShading = null;
// Her shadow (js/wgsl/continuum-cut.js, a material's shadow), as the player's ship's (js/vessel-continuum.js): her
// canvas apart from the rest, its depth into the land's canvas map with what it lets through of the sun by its weave,
// seams and hems (js/wgsl/vessel.js CANVAS_OPTICS), and all else, her far body and splat too, into the solid map. Her
// canvas is told by her assembly's material, which the vertex she rides carries (js/wgsl/ship-kinds.js).
const TRADE_VESSEL_CONTINUUM_SHADOW = Object.freeze({
  prelude: () => CANVAS_OPTICS,
  own: false, canvas: true,
  varyings: [['uv', 'vec2f'], ['material', 'u32', true]],
  wgsl: () => /* wgsl */`
fn tradeVesselContinuumShadowVarying(s:ContinuumSurface,v:ptr<function,ContinuumShadowVarying>) {
  (*v).uv=vec2f(0.5);(*v).material=0u;
  if(s.what!=CONTINUUM_CLUSTER_ENTRY){
    if(s.what==CONTINUUM_FAR_ENTRY&&(s.word>>24u)==1u){(*v).material=9u;}
    return;
  }
  if(s.vertex==CONTINUUM_NO_VERTEX||(shipRiderWord(s.vertex)&SHIP_RIDER_LINE)!=0u){return;}
  (*v).material=u32(max(bitcast<f32>(s.word),0.0));
  (*v).uv=continuumUV(s.vertex);
}
fn tradeVesselContinuumShadowCanvas(v:ContinuumShadowVarying)->bool { return v.material==9u||v.material==13u||v.material==29u||v.material==30u; }
fn tradeVesselContinuumShadowTransmit(v:ContinuumShadowVarying)->vec3f {
  let sailThick=canvasThickness(v.uv,v.material);
  let flagEdge=min(min(v.uv.x,1.0-v.uv.x),min(v.uv.y,1.0-v.uv.y));
  let flagThick=0.72+0.35*(1.0-smoothstep(0.0,0.025,flagEdge));
  let isFlag=v.material==29u||v.material==30u;
  return canvasTransmission(select(sailThick,flagThick,isFlag),abs(dot(normalize(v.normal),SH.sun.xyz)));
}
`,
});
// Octahedral G-buffer card bake hook (js/continuum-cards.js): bakes pure unlit oak/pine/iron/rigging/canvas albedo,
// local normal, and matFlag (1 = canvas sail for live backlit glow, 0 = hull/spars/rigging) directly from oakTex.
const TRADE_VESSEL_CARD_BAKE = Object.freeze({
  prelude: () => /* wgsl */`
@group(0) @binding(0) var tvCardOakTex:texture_2d<f32>;
@group(0) @binding(1) var tvCardOakSamp:sampler;
`,
  varyings: [['uv', 'vec2f'], ['material', 'u32', true]],
  wgsl: () => /* wgsl */`
fn tradeVesselContinuumCardBakeVarying(s:ContinuumSurface,v:ptr<function,ContinuumCardBakeVarying>) {
  (*v).uv=continuumUV(s.vertex);
  (*v).material=u32(max(bitcast<f32>(s.word),0.0));
}
fn tradeVesselContinuumCardBake(v:ContinuumCardBakeVarying,front:bool)->ContinuumCardSample {
  let rawOak=textureSampleGrad(tvCardOakTex,tvCardOakSamp,v.uv,dpdx(v.uv),dpdy(v.uv)).rgb;
  let timber=pow(max(rawOak,vec3f(0.01)),vec3f(2.2))*vec3f(0.56,0.51,0.45);
  let m=v.material;
  var albedo=timber*0.88;
  var isSail=0.0;
  if(m==0u){
    let tar=1.0-smoothstep(-0.35,0.05,v.local.y);
    albedo=mix(timber*0.93,vec3f(0.025,0.022,0.018),tar*0.88);
  }else if(m==10u){
    albedo=timber*vec3f(1.08,0.92,0.68);
  }else if(m==16u){
    albedo=timber*vec3f(0.20,0.18,0.15);
  }else if(m==17u){
    albedo=timber*vec3f(1.10,1.00,0.80);
  }else if(m==1u||m==5u||m==6u||m==7u||m==14u||m==18u||m==28u){
    albedo=timber*vec3f(0.88,0.84,0.76)*select(1.0,0.62,m==14u);
  }else if(m==3u||m==8u||m==20u){
    albedo=vec3f(0.038,0.037,0.036);
  }else if(m==4u){
    albedo=vec3f(0.018,0.014,0.011);
  }else if(m==2u||m==12u||m==19u){
    albedo=select(vec3f(0.29,0.22,0.135),vec3f(0.036,0.030,0.024),m==2u);
  }else if(m==9u||m==13u){
    isSail=1.0;
    albedo=select(vec3f(0.64,0.59,0.49),vec3f(0.58,0.52,0.41),m==13u&&v.local.y<1.3);
  }else if(m==11u){
    albedo=vec3f(0.040,0.045,0.048);
  }else if(m==21u||m==25u){
    albedo=vec3f(0.48,0.28,0.065);
  }else if(m==22u){
    albedo=vec3f(0.32,0.13,0.065);
  }else if(m==23u){
    albedo=vec3f(0.48,0.41,0.29);
  }else if(m==24u){
    albedo=vec3f(0.44,0.19,0.095);
  }else if(m==26u){
    albedo=vec3f(0.020,0.042,0.10);
  }else if(m==29u||m==30u){
    isSail=1.0;
    albedo=vec3f(0.84,0.70,0.64);
  }
  let n=normalize(v.normal+vec3f(0.0,1e-6,0.0))*select(-1.0,1.0,front);
  return ContinuumCardSample(albedo,1.0,n,isSail);
}
`,
});

// In-pass TBDR masked visibility prepass for trade vessels (AGENTS.md rule 2): intact vessels short-circuit in the
// vertex stage and return 0xffffffffu immediately; damaged vessels evaluate only hole/rope/tear survival (zero textures,
// zero lighting) with writeMask: 0 so main shading runs at depthCompare: 'equal' with zero @builtin(sample_mask).
const TRADE_VESSEL_CONTINUUM_VISIBILITY_MASK = Object.freeze({
  prelude: () => NOISE_WGSL + /* wgsl */`
struct TvVisCrater { at: vec3f, packed: u32 };
struct TvVisDamage {
  scale: vec4f,
  level: vec4f,
  holes: array<vec4f, ${HULL_HOLE_LIMIT}>,
  flows: array<vec4f, ${HULL_HOLE_LIMIT}>,
  craters: array<TvVisCrater, ${HULL_CRATER_LIMIT}>,
};
@group(2) @binding(0) var<storage, read> tvVisHullDamage: array<TvVisDamage>;
`,
  own: true,
  varyings: [['local', 'vec3f'], ['uv', 'vec2f'], ['dmg', 'f32'], ['ids', 'vec2u', true]],
  wgsl: () => /* wgsl */`
fn tradeVesselContinuumVisibilityVarying(s: ContinuumSurface, v: ptr<function, ContinuumVisibilityVarying>) {
  let identity = u32(max(bitcast<f32>(s.record.spare.x), 0.0));
  let tvSlot = identity >> 16u;
  (*v).local = vec3f(0.0);
  (*v).uv = vec2f(0.5);
  (*v).dmg = 0.0;
  (*v).ids = vec2u(0u, tvSlot);
  if (tvSlot == 0u || s.what != CONTINUUM_CLUSTER_ENTRY || s.vertex == CONTINUUM_NO_VERTEX) { return; }
  let designScale = max(vec3f(continuumTypeF(s.model, ${SHIP_CONTINUUM_MATERIAL.designScale}u), continuumTypeF(s.model, ${SHIP_CONTINUUM_MATERIAL.designScale + 1}u), continuumTypeF(s.model, ${SHIP_CONTINUUM_MATERIAL.designScale + 2}u)), vec3f(1e-4));
  let rides = shipRiderVertex(s.vertex);
  let ridden = continuumPointAt(s.model, rides);
  let material = bitcast<f32>(ridden.word);
  (*v).local = ridden.position / designScale;
  (*v).uv = continuumUV(rides);
  (*v).dmg = s.wear;
  (*v).ids = vec2u(u32(max(0.0, floor(material))), tvSlot);
}
fn tvVisWood(m: u32) -> bool {
  return m == 0u || m == 1u || m == 5u || m == 6u || m == 7u || m == 10u || m == 14u || m == 15u || m == 16u || m == 17u || m == 18u || m == 28u;
}
fn tvVisInHole(slot: u32, p: vec3f) -> bool {
  let holes = min(u32(tvVisHullDamage[slot].scale.w), ${HULL_HOLE_LIMIT}u);
  if (holes == 0u) { return false; }
  let metres = p * tvVisHullDamage[slot].scale.xyz;
  for (var i = 0u; i < holes; i++) {
    let hole = tvVisHullDamage[slot].holes[i];
    let d = metres - hole.xyz;
    if (abs(d.x) > 1.2) { continue; }
    let distance = length(d.yz * vec2f(1.0, 0.82));
    if (distance > hole.w * 1.8 + 0.08) { continue; }
    let around = d.yz / max(length(d.yz), 0.0001);
    let ragged = 0.84 + 0.55 * gnoise(around * 1.7 + hole.xz * 9.0) + 0.2 * gnoise(vec2f(metres.z * 22.0, metres.y * 48.0));
    if (distance < hole.w * ragged) { return true; }
  }
  return false;
}
fn tvVisCanvasTorn(uv: vec2f, p: vec3f, mat: u32, dmg: f32) -> bool {
  let warpTear = gnoise(vec2f(uv.x * 42.0 + floor(uv.x * 10.0) * 3.7, uv.y * 8.5));
  let shotTear = gnoise(vec2f(uv.x * 16.0 + p.x * 2.1, uv.y * 16.0 + p.y * 1.9));
  let fray = gnoise(vec2f(uv.x * 170.0, uv.y * 55.0));
  let sqEdge = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  let triEdge = min(min(uv.x, uv.y), (1.0 - uv.x - uv.y) * 0.70710678);
  let keepRim = (1.0 - smoothstep(0.0, 0.035, select(sqEdge, triEdge, mat == 13u))) * 0.35;
  let val = warpTear * 0.48 + shotTear * 0.34 + fray * 0.18 - keepRim;
  let thr = clamp(0.96 - dmg * 0.56, 0.24, 0.92);
  return val > thr;
}
fn tradeVesselContinuumVisibilityMask(v: ContinuumVisibilityVarying, front: bool) -> u32 {
  let tvSlot = v.ids.y;
  if (tvSlot == 0u || v.coverage.x != CONTINUUM_CLUSTER_ENTRY) { return 0xffffffffu; }
  let slot = min(tvSlot - 1u, arrayLength(&tvVisHullDamage) - 1u);
  let m = v.ids.x;
  let dmg = v.dmg;
  if (tvVisWood(m) && tvVisInHole(slot, v.local)) { return 0u; }
  if ((m == 2u || m == 12u || m == 19u) && dmg > 0.58 && gnoise(vec2f((v.local.x + v.local.z) * 32.0, v.local.y * 48.0)) > 1.18 - dmg * 0.65) { return 0u; }
  if ((m == 9u || m == 13u) && dmg > 0.04 && tvVisCanvasTorn(v.uv, v.local, m, dmg)) { return 0u; }
  return 0xffffffffu;
}
`,
});

export const TRADE_VESSEL_CONTINUUM_MATERIAL = Object.freeze({
  name: 'tradeVesselContinuum', prelude: tradeVesselContinuumPreludeWGSL, core: false, data: Object.freeze({ group: 2, binding: 0 }),
  varyings: [['local', 'vec3f'], ['normalLocal', 'vec3f'], ['uv', 'vec2f'], ['state', 'vec3f'], ['colour', 'vec3f'], ['ids', 'vec4u', true], ['turn', 'vec4f', true]],
  wgsl: () => (tradeVesselContinuumShading ??= withNeuralPbrTradeVessels(tradeVesselContinuumRawWGSL())),
  salt: 5,
  // Sails, awnings and planking are open shells, lit from whichever side is seen.
  cullMode: 'none', air: true, capture: true, mask: true, visibility: true,
  visibilityMask: TRADE_VESSEL_CONTINUUM_VISIBILITY_MASK, shadow: TRADE_VESSEL_CONTINUUM_SHADOW,
  cardBake: TRADE_VESSEL_CARD_BAKE,
});

// Each archetype's DRAPED block (js/wgsl/ship-kinds.js), SHIP_DRAPED_BLOCK + 1 vec4f an archetype in archetype order:
// her design scale and what moves on her; a row unread; her sixteen sails' yard rows (-1: none; 0: square, its yard's
// y and z and its foot's y; 1: lateen, its peak) and their tack rows (a lateen's tack); the barge's twenty-four oar
// pivots (x, y, z, side); and the stroke (sweep, dip, the oar's slope in metres).
export function tradeVesselDrapedBlocks() {
  const rows = SHIP_DRAPED_BLOCK + 1, out = new Float32Array(TRADE_VESSEL_ARCHETYPES * rows * 4);
  const pivots = bargeOarPivotsForWGSL();
  for (let a = 0; a < TRADE_VESSEL_ARCHETYPES; a++) {
    const arch = getTradeVesselArchetypeLite(a), at = a * rows * 4, specs = arch.sailBrailSpecs || {};
    const moves = (a === 1 || a === 3 || a === 4 ? 0 : SHIP_DRAPED_CANVAS) | (a === 4 ? SHIP_DRAPED_OARED : 0) | (a === 4 || a === 6 ? SHIP_DRAPED_HELM : 0);
    out.set([arch.designScale[0], arch.designScale[1], arch.designScale[2], moves], at);
    for (let s = 0; s < SHIP_DRAPED_SAILS; s++) {
      const rec = specs[s], sail = at + (2 + s) * 4, tack = at + (2 + SHIP_DRAPED_SAILS + s) * 4;
      if (!rec) out[sail] = -1;
      else if (rec.isLateen) { out.set([1, rec.peak[0], rec.peak[1], rec.peak[2]], sail); out.set([1, rec.tack[0], rec.tack[1], rec.tack[2]], tack); }
      else out.set([0, rec.yardY, rec.yardZ, rec.footY], sail);
    }
    out.set(pivots.subarray(0, SHIP_DRAPED_OARS * 4), at + (2 + SHIP_DRAPED_SAILS * 2) * 4);
    out.set([BARGE_ROW_SWEEP_RAD, BARGE_ROW_DIP_RAD, BARGE_OAR_SLOPE_M, 0], at + SHIP_DRAPED_BLOCK * 4);
  }
  return out;
}

const TRADE_SHARED_TYPES_WGSL = /* wgsl */ `
struct TradeNearDomain { domain: vec4f, grid: vec4f };
struct TradeInstance {
  posYaw: vec4f,
  attScaleArch: vec4f,
  animSink: vec4f,
};
`;

// ============================================================================
// GPU Multi-Point Ocean & River Wave Buoyancy Compute Pass (Zero CPU Readbacks)
// ============================================================================
// Each vessel's heave, pitch and roll are stood into her continuum record (her place's height and her turn) and her
// deck crew's instance, so neither the cut nor the crew waits on the CPU for her pose.
export const TRADE_VESSEL_WAVE_WGSL = FRAME_WGSL + SURFACE_WAVE_SAMPLE + coastalWaterComputeWGSL(1) + TRADE_SHARED_TYPES_WGSL + CONTINUUM_RECORD_WGSL + SHIP_CONTINUUM_TURN_WGSL + /* wgsl */ `
struct TradeWaveParams {
  ctrl: vec4u,   // x: activeCount, y: maxSlots, z: hasSeaDisp, w: pad
  timing: vec4f, // x: dt, y: elapsedSec, z: windX, w: windZ
  extra: vec4f,  // x: extrapDt (seconds since last sparse order update), yzw: pad
};
struct VesselWaveInput {
  posYaw: vec4f,   // x: localX, y: baseWaterY, z: localZ, w: yaw
  spans: vec4f,    // x: zSpan, y: xSpan, z: totalSinkage, w: minKeelY
  weights: vec4f,  // x: seaShare, y: wakeWeight, z: basePitch, w: baseRoll
  slots: vec4u,    // x: stateSlot, y: intactSlot, z: crewSlot, w: flags (bit0: groundedOrSunk, bit1: isRiver, bit2: reset, bit3: isDocked)
  velPhase: vec4f, // x: vx, y: vz, z: yawRate, w: basePhase (at sparse order time)
};
struct VesselHydroState {
  pose: vec4f,    // x: heaveY, y: pitch, z: roll, w: initialized
  vel: vec4f,     // x: heaveVel, y: pitchVel, z: rollVel, w: yawOffVel
  horiz: vec4f,   // x: waveOffX, y: waveOffZ, z: waveYawOff, w: pad
  hvel: vec4f,    // x: waveVelX, y: waveVelZ, z: pad, w: pad
};

@group(0) @binding(0) var<uniform> waveP: TradeWaveParams;
@group(0) @binding(1) var<uniform> F: Frame;
@group(0) @binding(2) var<uniform> nearTerrain: TradeNearDomain;
@group(0) @binding(3) var<storage, read> waveIn: array<VesselWaveInput>;
@group(0) @binding(4) var<storage, read_write> hydroState: array<VesselHydroState>;
@group(0) @binding(5) var<storage, read_write> vesselRecords: array<ContinuumRecord>;
@group(0) @binding(6) var<storage, read_write> crewInstances: array<TradeInstance>;
@group(0) @binding(7) var seaDispTex: texture_2d_array<f32>;
@group(0) @binding(8) var seaSamp: sampler;
@group(0) @binding(9) var wakeSamp: sampler;
@group(0) @binding(10) var<uniform> SW: SurfaceWaveUniform;
@group(0) @binding(11) var surfaceWaveTex: texture_2d_array<f32>;

// Exact coastal-ocean wave displacement matching OCEAN_VS (coastalWaveState + coastalRefractDisp + dispOffset).
fn tvSeaDispCoastal(p: vec2f, footprint: f32) -> vec4f {
  let cws = coastalWaveState(p);
  var d = vec3f(0.0);
  let seaSize = f32(textureDimensions(seaDispTex).x);
  for (var c = 0u; c < ${CASCADES}u; c++) {
    let invL = F.cascInvL[c >> 2u][c & 3u];
    let texel = max(1.0 / (max(invL, 1e-4) * max(seaSize, 1.0)), 1e-4);
    let lod = select(0.0, clamp(log2(max(footprint / texel, 1.0)), 0.0, 6.0), seaSize > 1.5);
    let w = select(1.0, clamp(1.0 - smoothstep(2.0, 5.5, footprint * invL), 0.0, 1.0), seaSize > 1.5);
    let cw = select(cws.chopScale, cws.swellScale, c <= 1u);
    var dc = textureSampleLevel(seaDispTex, seaSamp, p * invL, i32(c), lod).xyz * (w * cw);
    if (c <= 1u) { dc = coastalRefractDisp(dc, cws); }
    d += dc;
  }
  d += cws.dispOffset;
  let sweCoastV = (1.0 - smoothstep(5.0, 14.0, max(0.0, -cws.bed))) * smoothstep(0.18, 0.72, cws.swellScale);
  return vec4f(d, sweCoastV);
}

// Returns vec3f(dispX, totalWaterYOffset, dispZ) using 5-step damped Gerstner inversion matching OCEAN_VS.
fn tvSampleWaterSurface(p: vec2f, footprint: f32, seaShare: f32, wakeWeight: f32, isRiver: bool, elapsedSec: f32) -> vec3f {
  var seaY = 0.0;
  var seaXZ = vec2f(0.0);
  if (seaShare > 0.001) {
    if (waveP.ctrl.z > 0u) {
      var q = p;
      for (var it = 0; it < 5; it++) {
        let d = tvSeaDispCoastal(q, footprint);
        q += (p - q - d.xz) * 0.62;
      }
      let finalD = tvSeaDispCoastal(q, footprint);
      let sweY = select(0.0, clamp(shallowWaterAt(p).x, -2.5, 2.5) * finalD.w, finalD.w > 0.001);
      seaY = (finalD.y + sweY) * seaShare;
      seaXZ = finalD.xz * seaShare;
    } else {
      let wv = waveP.timing.zw;
      let wSpd = length(wv);
      let wDir = select(vec2f(1.0, 0.0), wv / max(wSpd, 1e-3), wSpd > 1e-3);
      let hs = min(1.45, 0.07 + wSpd * wSpd * 0.0046);
      seaY = hs * (
        0.64 * sin(dot(p, wDir) * 0.055 - elapsedSec * 0.735)
        + 0.36 * sin(dot(p, vec2f(wDir.x * 0.82 - wDir.y * 0.57, wDir.y * 0.82 + wDir.x * 0.57)) * 0.098 - elapsedSec * 0.98)
      ) * seaShare;
    }
  }
  let wakeCap = select(1.25, 0.25, isRiver);
  let rawWakeSample = surfaceWaveAt(p).x;
  let safeWakeSample = select(0.0, rawWakeSample, (rawWakeSample == rawWakeSample) && ((bitcast<u32>(rawWakeSample) & 0x7fffffffu) < 0x7f800000u) && abs(rawWakeSample) <= 1e4);
  let wakeY = clamp(safeWakeSample * wakeWeight, -wakeCap, wakeCap);
  var chopY = 0.0;
  if (isRiver && wakeWeight > 0.001) {
    chopY = (
      sin(dot(p, vec2f(0.41, 0.29)) - elapsedSec * 2.15) * 0.013
      + sin(dot(p, vec2f(-0.27, 0.53)) + elapsedSec * 1.65) * 0.009
    ) * wakeWeight;
  }
  let totalY = seaY + wakeY + chopY;
  let out = vec3f(seaXZ.x, totalY, seaXZ.y);
  let okEq = all(out == out) && !any(out != out);
  let okBits = all((bitcast<vec3u>(out) & vec3u(0x7fffffffu)) < vec3u(0x7f800000u));
  if (!okEq || !okBits || any(abs(out) > vec3f(1e4))) {
    return vec3f(0.0);
  }
  return out;
}

fn tvFiniteVec4(v: vec4f) -> bool {
  let okEq = all(v == v) && !any(v != v);
  let okBits = all((bitcast<vec4u>(v) & vec4u(0x7fffffffu)) < vec4u(0x7f800000u));
  return okEq && okBits && all(abs(v) <= vec4f(1e4));
}

fn tvStepDampedSpring(x: f32, v: f32, goal: f32, omega: f32, zeta: f32, dt: f32) -> vec2f {
  let k = omega * omega;
  let c = 2.0 * zeta * omega;
  let denom = 1.0 + c * dt + k * dt * dt;
  let nv = (v + dt * k * (goal - x)) / denom;
  let nx = x + dt * nv;
  return vec2f(nx, nv);
}

@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= waveP.ctrl.x) { return; }
  let inp = waveIn[i];
  let maxSlots = waveP.ctrl.y;
  let stateSlot = min(inp.slots.x, max(1u, maxSlots) - 1u);
  let intactSlot = inp.slots.y;
  let crewSlot = inp.slots.z;
  let flags = inp.slots.w;
  let groundedOrSunk = (flags & 1u) != 0u;
  let isRiver = (flags & 2u) != 0u;
  let forceReset = (flags & 4u) != 0u;
  let isDocked = (flags & 8u) != 0u;

  let extrapDt = select(clamp(waveP.extra.x, 0.0, 0.5), 0.0, groundedOrSunk || forceReset);
  let curX = inp.posYaw.x + inp.velPhase.x * extrapDt;
  let curZ = inp.posYaw.z + inp.velPhase.y * extrapDt;
  let yaw = inp.posYaw.w + inp.velPhase.z * extrapDt;
  let curPhase = inp.velPhase.w + extrapDt * 1.35;
  let bow = vec2f(sin(yaw), -cos(yaw));
  let stbd = vec2f(cos(yaw), sin(yaw));
  let zSpan = max(1.8, inp.spans.x);
  let xSpan = max(0.75, inp.spans.y);
  let totalSinkage = inp.spans.z;
  let minKeelY = inp.spans.w;
  let seaShare = inp.weights.x;
  let wakeWeight = inp.weights.y;
  let basePitch = inp.weights.z;
  let baseRoll = inp.weights.w;
  let elapsedSec = select(F.camPos.w, waveP.timing.y, abs(waveP.timing.y) > 1e-5);
  let footprint = max(1.0, xSpan * 0.90);

  let pMid = vec2f(curX, curZ) + nearTerrain.grid.yz;
  let sMid = tvSampleWaterSurface(pMid, footprint, seaShare, wakeWeight, isRiver, elapsedSec);
  let sBow = tvSampleWaterSurface(pMid + bow * zSpan, footprint, seaShare, wakeWeight, isRiver, elapsedSec);
  let sStern = tvSampleWaterSurface(pMid - bow * zSpan, footprint, seaShare, wakeWeight, isRiver, elapsedSec);
  let sPort = tvSampleWaterSurface(pMid - stbd * xSpan, footprint, seaShare, wakeWeight, isRiver, elapsedSec);
  let sStbd = tvSampleWaterSurface(pMid + stbd * xSpan, footprint, seaShare, wakeWeight, isRiver, elapsedSec);

  let tideBaseY = inp.posYaw.y + seaLevel() * seaShare;
  var targetY = max(minKeelY, tideBaseY - totalSinkage);
  var targetPitch = basePitch;
  var targetRoll = baseRoll;
  var targetOffXZ = vec2f(0.0);
  var targetYawOff = 0.0;
  if (!groundedOrSunk) {
    let waveMeanY = (sBow.y + sStern.y + sPort.y + sStbd.y + 2.0 * sMid.y) / 6.0;
    let pitchGain = select(1.0, 0.78, isRiver);
    let rollGain = select(1.0, 0.72, isRiver);
    let wavePitch = atan2(sBow.y - sStern.y, 2.0 * zSpan) * pitchGain;
    let waveRoll = atan2(sStbd.y - sPort.y, 2.0 * xSpan) * rollGain;
    targetY = max(minKeelY, tideBaseY + waveMeanY - totalSinkage);
    targetPitch = basePitch + clamp(wavePitch, -0.58, 0.58);
    targetRoll = baseRoll + clamp(waveRoll, -0.78, 0.78);
    // Horizontal wave orbital surge/sway & quartering-sea broaching yaw (moored dock craft stay tethered to quays).
    let meanDispXZ = (sBow.xz + sStern.xz + sPort.xz + sStbd.xz + 2.0 * sMid.xz) / 6.0;
    let horizScale = select(select(0.85, 0.25, isRiver), 0.14, isDocked);
    let horizCap = select(select(4.5, 0.65, isRiver), 0.30, isDocked);
    targetOffXZ = clamp(meanDispXZ * horizScale, vec2f(-horizCap), vec2f(horizCap));
    let yawScale = select(select(1.45, 0.25, isRiver), 0.15, isDocked);
    let yawCap = select(0.34, 0.05, isDocked);
    targetYawOff = clamp(-sin(wavePitch) * sin(waveRoll) * yawScale - wavePitch * sin(waveRoll) * 0.45 * select(1.0, 0.12, isDocked), -yawCap, yawCap);
  }

  var st = hydroState[stateSlot];
  let dt = clamp(waveP.timing.x, 0.0, 0.05);
  let stCorrupt = !tvFiniteVec4(st.pose) || !tvFiniteVec4(st.vel) || !tvFiniteVec4(st.horiz) || !tvFiniteVec4(st.hvel)
    || abs(st.pose.x - targetY) > 12.0 || dot(st.horiz.xy, st.horiz.xy) > 64.0;
  if (forceReset || st.pose.w < 0.5 || groundedOrSunk || stCorrupt) {
    st.pose = vec4f(targetY, targetPitch, targetRoll, 1.0);
    st.vel = vec4f(0.0);
    st.horiz = vec4f(targetOffXZ.x, targetOffXZ.y, targetYawOff, 0.0);
    st.hvel = vec4f(0.0);
  } else if (dt > 1e-5) {
    // Physical hull-dimension-derived natural frequencies & underdamped wooden-ship seakeeping ratios:
    // small fishing barques pitch and roll briskly; large carracks roll deeply with genuine resonance.
    let omegaH = clamp(4.2 / sqrt(max(zSpan * 0.20, 0.45)), 2.2, 5.2);
    let omegaP = clamp(3.6 / sqrt(max(zSpan * 0.22, 0.45)), 1.9, 4.5);
    let omegaR = clamp(2.8 / sqrt(max(xSpan * 0.48, 0.40)), 1.4, 3.8);
    let zetaH = select(0.42, 0.65, isRiver);
    let zetaP = select(0.30, 0.58, isRiver);
    let zetaR = select(0.24, 0.48, isRiver);
    let hs = tvStepDampedSpring(st.pose.x, st.vel.x, targetY, omegaH, zetaH, dt);
    let ps = tvStepDampedSpring(st.pose.y, st.vel.y, targetPitch, omegaP, zetaP, dt);
    let rs = tvStepDampedSpring(st.pose.z, st.vel.z, targetRoll, omegaR, zetaR, dt);
    let ox = tvStepDampedSpring(st.horiz.x, st.hvel.x, targetOffXZ.x, 2.0, 0.45, dt);
    let oz = tvStepDampedSpring(st.horiz.y, st.hvel.y, targetOffXZ.y, 2.0, 0.45, dt);
    let oy = tvStepDampedSpring(st.horiz.z, st.vel.w, targetYawOff, 1.6, 0.32, dt);
    st.pose = vec4f(max(minKeelY, hs.x), clamp(ps.x, -0.64, 0.64), clamp(rs.x, -0.76, 0.76), 1.0);
    st.vel = vec4f(hs.y, ps.y, rs.y, oy.y);
    st.horiz = vec4f(ox.x, oz.x, oy.x, 0.0);
    st.hvel = vec4f(ox.y, oz.y, 0.0, 0.0);
    if (!tvFiniteVec4(st.pose) || !tvFiniteVec4(st.vel) || !tvFiniteVec4(st.horiz) || !tvFiniteVec4(st.hvel)) {
      st.pose = vec4f(targetY, targetPitch, targetRoll, 1.0);
      st.vel = vec4f(0.0);
      st.horiz = vec4f(targetOffXZ.x, targetOffXZ.y, targetYawOff, 0.0);
      st.hvel = vec4f(0.0);
    }
  } else {
    st.pose.x = max(minKeelY, st.pose.x);
  }
  hydroState[stateSlot] = st;

  let effX = curX + st.horiz.x;
  let effZ = curZ + st.horiz.y;
  let effYaw = yaw + st.horiz.z;
  if (intactSlot < maxSlots && intactSlot < arrayLength(&vesselRecords)) {
    vesselRecords[intactSlot].place = vec4f(effX, st.pose.x, effZ, vesselRecords[intactSlot].place.w);
    vesselRecords[intactSlot].turn = shipContinuumTurn(effYaw, st.pose.y, st.pose.z);
    vesselRecords[intactSlot].spare.y = bitcast<u32>(curPhase);
  }
  if (crewSlot < maxSlots && crewSlot < arrayLength(&crewInstances)) {
    crewInstances[crewSlot].posYaw = vec4f(effX, st.pose.x, effZ, effYaw);
    crewInstances[crewSlot].attScaleArch.x = st.pose.y;
    crewInstances[crewSlot].attScaleArch.y = st.pose.z;
    crewInstances[crewSlot].animSink.x = curPhase;
  }
}
`;

// ============================================================================
// Deck hands, placed on the GPU and drawn through the people continuum (AGENTS.md rule 3)
// ============================================================================
// Each soul at a vessel's deck station is placed each frame by one compute pass, from the vessel's pose on the GPU
// and the station's clip, as a CrewPlaced record (js/wgsl/crew-continuum.js) compacted by the body they wear. The
// continuum's pose pass, cut and draws do the rest, as for the townsfolk; nothing on the CPU touches them a frame.
// Bodies a ship may carry: hands of either sex, captains and factors, and the paddlers of an island canoe.
const DECK_CREW_BODY_LIMIT = 8;
// Each body's run of slots begins where a bind group may (256 bytes of joints and actors).
const DECK_CREW_SLOT_ALIGNMENT = 16;
// The counts the placing pass keeps: each body's indirect dispatch (count, 1, 1, unused).
export const DECK_CREW_DISPATCH_WORDS = 4;
export const DECK_CREW_COUNT_WORDS = DECK_CREW_BODY_LIMIT * DECK_CREW_DISPATCH_WORDS;
// A station: where on the deck and which way (4 floats), what it does (4 words), and who stands there (4 words).
export const DECK_CREW_STATION_WORDS = 12;
// The pass's uniform: its counts (4 words), and each body's first slot, room, and work clip (4 words each).
export const DECK_CREW_CONFIG_BYTES = 16 + DECK_CREW_BODY_LIMIT * 16;
// Moisture slots the drawing reads (four): dry but for the rain.
const DECK_CREW_MOISTURE_SLOTS = 4;
const DECK_CREW_LOOK_WORDS = CREW_CONTINUUM_LOOK_WORDS;
const DECK_CREW_MAX_TOTAL = MAX_TRADE_VESSELS * MAX_DECK_STATIONS_PER_VESSEL;
const DECK_CREW_JOINT_FLOATS = CREW_JOINT_COUNT * 16;
const DECK_CREW_JOINT_BYTES = CREW_JOINT_COUNT * 64;
const DECK_CREW_ACTOR_BYTES = CREW_ACTOR_FLOATS * 4;
const DECK_CREW_PLACED_BYTES = CREW_CONTINUUM_PLACED_WORDS * 4;

// The body a soul at a station wears: captains, and factors who are men, the captain's; island paddlers their own pair.
export function deckCrewBodyFor(role, female) {
  return crewContinuumBodyFor({
    sex: female ? 'female' : 'male',
    role: role === 'captain' || (role === 'merchant' && !female) ? 'captain' : 'hand',
    culture: role === 'paddler' ? 'caribbean' : null,
  });
}

const DECK_CREW_SHIRTS = Object.freeze([
  [0.58, 0.53, 0.43], [0.20, 0.28, 0.36], [0.42, 0.14, 0.09], [0.30, 0.32, 0.20],
  [0.48, 0.36, 0.20], [0.16, 0.21, 0.31], [0.54, 0.49, 0.38], [0.25, 0.18, 0.13],
]);
const DECK_CREW_COATS_ELITE = Object.freeze([
  [0.11, 0.15, 0.26], [0.36, 0.08, 0.07], [0.16, 0.12, 0.08], [0.12, 0.21, 0.16],
  [0.26, 0.17, 0.09], [0.22, 0.11, 0.20],
]);
const DECK_CREW_TROUSERS = Object.freeze([
  [0.11, 0.09, 0.075], [0.09, 0.11, 0.14], [0.16, 0.12, 0.08], [0.19, 0.15, 0.11],
  [0.07, 0.07, 0.08], [0.22, 0.11, 0.07],
]);
// Atlantic maritime deck-crew complexion & feature palette (linear RGB skin/hair): reflects 1550s Iberian,
// Mediterranean, Northern European, and West/Central African & Afro-Atlantic mariners working harbor & ocean craft.
const DECK_CREW_PEOPLE = Object.freeze([
  { skin: [0.74, 0.45, 0.31], hair: [0.048, 0.024, 0.014], face: [0.98, 1.02, 0.003, 1.00] },
  { skin: [0.66, 0.38, 0.23], hair: [0.012, 0.009, 0.008], face: [1.03, 0.98, -0.004, 0.96] },
  { skin: [0.036, 0.015, 0.009], hair: [0.006, 0.005, 0.005], face: [1.05, 1.04, -0.003, 1.00] },
  { skin: [0.56, 0.30, 0.17], hair: [0.016, 0.011, 0.009], face: [1.04, 1.00, 0.002, 0.98] },
  { skin: [0.39, 0.18, 0.10], hair: [0.010, 0.007, 0.006], face: [1.04, 1.02, 0.004, 0.94] },
  { skin: [0.062, 0.025, 0.014], hair: [0.007, 0.006, 0.005], face: [1.05, 1.03, -0.002, 0.99] },
  { skin: [0.80, 0.52, 0.36], hair: [0.31, 0.065, 0.016], face: [0.99, 0.96, 0.002, 1.02] },
  { skin: [0.61, 0.33, 0.20], hair: [0.030, 0.016, 0.011], face: [1.01, 1.00, 0.004, 0.98] },
  { skin: [0.098, 0.041, 0.023], hair: [0.008, 0.006, 0.006], face: [1.04, 1.02, -0.002, 0.97] },
  { skin: [0.46, 0.22, 0.12], hair: [0.011, 0.008, 0.007], face: [1.04, 1.01, 0.003, 0.93] },
]);
const DECK_CREW_INDIGENOUS = Object.freeze([
  { skin: [0.39, 0.18, 0.10], hair: [0.008, 0.006, 0.006], face: [1.04, 1.02, 0.004, 0.94] },
  { skin: [0.46, 0.22, 0.12], hair: [0.009, 0.007, 0.006], face: [1.04, 1.01, 0.003, 0.95] },
]);

// Resolves who mans a physical deck station aboard any active trade, coastal, ocean, ferry, fishing, or river vessel.
// Guarantees every non-sunk ship has a real helmsman/captain and deck/oar crew (zero unmanned ghost ships).
export function resolveTradeDeckStationSoul(route, st, stationIndex = 0) {
  if (!route || !st) return null;
  const crewList = Array.isArray(route.crew) && route.crew.length
    ? route.crew
    : (Array.isArray(route.oarsmen) ? route.oarsmen : []);
  if (st.station === 'captain') {
    return route.captain ?? route.pilot ?? {
      id: null,
      syntheticSeed: deckCrewStringHash(`${route.id ?? 'vessel'}:captain:${stationIndex}`),
      sex: 'm',
      role: st.role || 'captain',
    };
  }
  if (st.station === 'pilot') {
    return route.pilot ?? route.captain ?? {
      id: null,
      syntheticSeed: deckCrewStringHash(`${route.id ?? 'vessel'}:pilot:${stationIndex}`),
      sex: 'm',
      role: st.role || 'pilot',
    };
  }
  if (st.station === 'merchant') {
    if (route.merchant) return route.merchant;
    const hasCargo = (Array.isArray(route.cargo) && route.cargo.length > 0) || (route.tonnage ?? 0) > 15;
    if (hasCargo) {
      return {
        id: null,
        syntheticSeed: deckCrewStringHash(`${route.id ?? 'vessel'}:merchant:${stationIndex}`),
        sex: 'm',
        role: 'merchant',
      };
    }
    return null;
  }
  if (typeof st.station === 'string' && st.station.startsWith('crew:')) {
    const ci = Number(st.station.slice(5)) | 0;
    if (crewList[ci]) return crewList[ci];
    const seed = deckCrewStringHash(`${route.id ?? 'vessel'}:crew:${ci}`);
    const female = st.role !== 'oarsman' && deckCrewHash(seed, 17) < 0.08;
    return { id: null, syntheticSeed: seed, sex: female ? 'f' : 'm', role: st.role || 'mariner' };
  }
  return null;
}

function deckCrewHash(a, b = 0) {
  let h = (Math.imul((a | 0) + 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b | 0) + 0x7f4a7c15, 0xc2b2ae35)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

function deckCrewStringHash(str) {
  const s = String(str ?? '');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h | 0;
}

// Bakes 7 crew-skeleton deck station clips once at init:
// 0: Idle (from bakeTownClips), 1: Work/Watch, 2: Helm, 3: Merchant (holding raised codex in hand_l),
// 4: Seated Port Sweep Row (side = -1), 5: Seated Starboard Sweep Row (side = +1), 6: Seated Paddle (taino-canoe).
export function bakeDeckCrewClips(a) {
  const town = bakeTownClips(a);
  const idleStart = town.layout[0];
  const idleCount = Math.min(28, Math.max(1, town.layout[1]));
  const idleDur = a.clips.get('Idle')?.duration ?? 1.6;
  const braceCount = 20;
  const helmCount = 20;
  const merchCount = 24;
  const rowCount = 24;
  const paddleCount = 20;

  const counts = [idleCount, braceCount, helmCount, merchCount, rowCount, rowCount, paddleCount];
  const layout = new Uint32Array(counts.length * 2);
  let totalFrames = 0;
  for (let c = 0; c < counts.length; c++) {
    layout[c * 2] = totalFrames;
    layout[c * 2 + 1] = counts[c];
    totalFrames += counts[c];
  }
  const palettes = new Float32Array(totalFrames * DECK_CREW_JOINT_FLOATS);

  // Clip 0: Idle (copied from bakeTownClips clip 0)
  palettes.set(
    town.palettes.subarray(idleStart * DECK_CREW_JOINT_FLOATS, (idleStart + idleCount) * DECK_CREW_JOINT_FLOATS),
    layout[0] * DECK_CREW_JOINT_FLOATS,
  );

  // Clip 1: Deckhand Work / Watch (upright standing sailor tending lines & deck gear; never combat-crouch 'Brace')
  bakeWorkStationClip(a, braceCount, idleDur, (f) => {
    palettes.set(a.palette, (layout[2] + f) * DECK_CREW_JOINT_FLOATS);
  });

  // Clip 2: Helm (both hands gripping tiller / wheel forward with natural downward elbows & subtle steering sway)
  const spine2 = a.nodeIndex ? a.nodeIndex('spine_02') : -1;
  const neck1 = a.nodeIndex ? a.nodeIndex('neck_01') : -1;
  const dummyStanding = { position: [0, 0, 0], yaw: 0, pitch: 0, roll: 0, climbPitch: 0, scale: [1, 1, 1] };
  for (let f = 0; f < helmCount; f++) {
    const ang = (f / helmCount) * Math.PI * 2;
    const sway = Math.sin(ang) * 0.04;
    a.sample('Idle', (f / helmCount) * idleDur);
    if (spine2 >= 0) turnBone(a, spine2, [0, 1, 0], [sway * 0.25, Math.cos(0.08), Math.sin(0.08)]);
    const chest = spine2 >= 0 ? Array.from(a.world[spine2].subarray(12, 15)) : [0, 1.22, 0];
    solveCrewLimb(a, ['upperarm_l', 'lowerarm_l', 'hand_l'], [chest[0] + 0.16 + sway, chest[1] - 0.12, chest[2] + 0.28], [0.68, -0.35, -0.45]);
    solveCrewLimb(a, ['upperarm_r', 'lowerarm_r', 'hand_r'], [chest[0] - 0.16 + sway, chest[1] - 0.14, chest[2] + 0.26], [-0.68, -0.35, -0.45]);
    poseCrewFingers(a, dummyStanding, 0.88, 0.88);
    a.update();
    palettes.set(a.palette, (layout[4] + f) * DECK_CREW_JOINT_FLOATS);
  }

  // Clip 3: Merchant / Supercargo (left hand cradling open 3D leather codex at chest, right hand reckoning cargo)
  for (let f = 0; f < merchCount; f++) {
    const ang = (f / merchCount) * Math.PI * 2;
    const breathe = Math.sin(ang) * 0.012;
    const tally = Math.sin(ang) * 0.045;
    const nod = Math.cos(ang) * 0.035;
    a.sample('Idle', (f / merchCount) * idleDur);
    if (spine2 >= 0) turnBone(a, spine2, [0, 1, 0], [0, Math.cos(0.06), Math.sin(0.06)]);
    if (neck1 >= 0) turnBone(a, neck1, [0, 1, 0], [0.03 * Math.sin(ang), Math.cos(0.16 + nod), Math.sin(0.16 + nod)]);
    const chest = spine2 >= 0 ? Array.from(a.world[spine2].subarray(12, 15)) : [0, 1.22, 0];
    solveCrewLimb(a, ['upperarm_l', 'lowerarm_l', 'hand_l'], [chest[0] + 0.13, chest[1] - 0.05 + breathe, chest[2] + 0.25], [0.68, -0.35, -0.45]);
    solveCrewLimb(a, ['upperarm_r', 'lowerarm_r', 'hand_r'], [chest[0] - 0.12 - tally * 0.4, chest[1] - 0.01 + tally, chest[2] + 0.27], [-0.68, -0.35, -0.45]);
    a.update();
    palettes.set(a.palette, (layout[6] + f) * DECK_CREW_JOINT_FLOATS);
  }

  // Clips 4 & 5: Port (side = -1) & Starboard (side = +1) Sweep-Oar Rowing
  // Computed directly from Archetype 4's actual warped inboard oar shaft centerline & BARGE_OAR_PIVOTS
  // using the exact same R_roll(dip*side) * R_yaw(sweep*side) rotation as `animateTradeOar` in WGSL.
  const dummySeated = { position: [0, 0, 0], yaw: 0, pitch: 0, roll: 0, climbPitch: 0, scale: [1, 1, 1] };
  const bargeArch = getTradeVesselArchetypeLite(4);
  const pivots = bargeOarPivotsForWGSL();
  const ds = bargeArch.designScale;
  const measureInboardTipDesign = (stIdx, side, px, py, pz) => {
    const pre = STATIC_BARGE_INBOARD_TIPS[String(side)];
    if (pre) return pre;
    const bv = bargeArch.vertices;
    let bestInboardX = Infinity;
    const oarPts = [];
    for (let i = 0; i < bv.length; i += 9) {
      const m = bv[i + 6];
      if (Math.floor(m) === 16 && Math.round((m - 16) * 64) === stIdx + 1) {
        const vx = bv[i], vy = bv[i + 1], vz = bv[i + 2];
        if ((vx - px) * side <= 0) {
          oarPts.push([vx, vy, vz]);
          if (vx * side < bestInboardX) bestInboardX = vx * side;
        }
      }
    }
    const endRing = oarPts.filter((q) => q[0] * side <= bestInboardX + 0.035);
    if (!endRing.length) return [px - side * 0.635, py + 0.068, pz + 0.755];
    let sx = 0, sy = 0, sz = 0;
    for (const q of endRing) { sx += q[0]; sy += q[1]; sz += q[2]; }
    return [sx / endRing.length, sy / endRing.length, sz / endRing.length];
  };

  for (const [clipSlot, side] of [[8, -1], [10, 1]]) {
    const sideStations = bargeArch.deckStations.filter((s) => s.role === 'oarsman' && s.oarSide === side);
    const refSt = sideStations.find((s) => (s.oarStationIdx >> 1) === 4)
      || sideStations[0]
      || bargeArch.deckStations.find((s) => s.role === 'oarsman');
    const stIdx = refSt?.oarStationIdx ?? (side < 0 ? 8 : 9);
    const px = pivots[stIdx * 4 + 0];
    const py = pivots[stIdx * 4 + 1];
    const pz = pivots[stIdx * 4 + 2];
    const tip = measureInboardTipDesign(stIdx, side, px, py, pz);
    const dxTip = tip[0] - px, dyTip = tip[1] - py, dzTip = tip[2] - pz;
    // Average pivot-from-seat vector across all 4 active thwarts on this side so every oarsman grips within <1.5 cm of his shaft
    let relPivX = side * BARGE_SEAT_INBOARD_FROM_PIVOT_M;
    let relPivY = 0.38;
    let relPivZ = 0.39;
    let seatY = Number.isFinite(refSt?.seatHeightMetres) ? refSt.seatHeightMetres : 0.238;
    if (sideStations.length > 0) {
      let sumX = 0, sumY = 0, sumZ = 0, sumSeat = 0;
      for (const s of sideStations) {
        const si = s.oarStationIdx;
        sumX += pivots[si * 4 + 0] * ds[0] - s.localMetres[0];
        sumY += pivots[si * 4 + 1] * ds[1] - s.localMetres[1];
        sumZ += pivots[si * 4 + 2] * ds[2] - s.localMetres[2];
        sumSeat += Number.isFinite(s.seatHeightMetres) ? s.seatHeightMetres : 0.238;
      }
      relPivX = sumX / sideStations.length;
      relPivY = sumY / sideStations.length;
      relPivZ = sumZ / sideStations.length;
      seatY = sumSeat / sideStations.length;
    }
    const stYaw = refSt?.yaw ?? 0;
    const cSt = Math.cos(stYaw), sSt = Math.sin(stYaw);

    const gripPointLocal = (frac, ang) => {
      const sweep = Math.sin(ang) * BARGE_ROW_SWEEP_RAD;
      const dip = -Math.cos(ang) * BARGE_ROW_DIP_RAD;
      const dx = dxTip * frac, dy = dyTip * frac, dz = dzTip * frac;
      const cy = Math.cos(sweep * side), sy = Math.sin(sweep * side);
      const dYawX = dx * cy - dz * sy;
      const dYawY = dy;
      const dYawZ = dx * sy + dz * cy;
      const cr = Math.cos(dip * side), sr = Math.sin(dip * side);
      const rx = dYawX * cr - dYawY * sr;
      const ry = dYawX * sr + dYawY * cr;
      const rz = dYawZ;
      const wx = relPivX + rx * ds[0];
      const wy = relPivY + ry * ds[1];
      const wz = relPivZ + rz * ds[2];
      return [
        wx * cSt - wz * sSt,
        wy,
        wx * sSt + wz * cSt,
      ];
    };

    for (let f = 0; f < rowCount; f++) {
      const ang = (f / rowCount) * Math.PI * 2;
      const innerGrip = gripPointLocal(0.90, ang);
      const outerGrip = gripPointLocal(0.72, ang);
      // Character faces straight aft (+Z, yaw === 0): +X is left arm (`hand_l`), -X is right arm (`hand_r`).
      // Port (`side = -1`): `innerGrip` is closer to +X (`hand_l`), `outerGrip` is closer to -X (`hand_r`).
      // Starboard (`side = +1`): `outerGrip` is closer to +X (`hand_l`), `innerGrip` is closer to -X (`hand_r`).
      const hands = side < 0 ? [innerGrip, outerGrip] : [outerGrip, innerGrip];
      const strokeFwd = -Math.sin(ang);
      const recovDip = Math.max(0, -Math.cos(ang));
      const lean = 0.13 + 0.21 * strokeFwd;
      const seatZ = 0.08 + 0.145 * strokeFwd;
      const seatX = side * 0.04 * Math.max(0, strokeFwd);
      a.sample('Idle', 0);
      poseSeatedCrew(a, dummySeated, {
        seat: [seatX, seatY, seatZ],
        feet: [[0.13, 0.0, 0.46], [-0.13, 0.0, 0.46]],
        hands: [[seatX + 0.16, seatY + 0.48, seatZ + 0.18], [seatX - 0.16, seatY + 0.48, seatZ + 0.18]],
        body: { lean },
      });
      const bSpan = [hands[0][0] - hands[1][0], hands[0][1] - hands[1][1], hands[0][2] - hands[1][2]];
      const bSpanLen = Math.hypot(bSpan[0], bSpan[1], bSpan[2]);
      const bShaftDir = bSpanLen > 0.04 ? [bSpan[0] / bSpanLen, bSpan[1] / bSpanLen, bSpan[2] / bSpanLen] : [1, 0, 0];
      for (const [hi, hSide, hSgn] of [[0, 'l', 1], [1, 'r', -1]]) {
        const shN = a.nodeIndex('upperarm_' + hSide);
        const shP = shN >= 0 ? Array.from(a.world[shN].subarray(12, 15)) : [hSgn * 0.18, seatY + 0.65, seatZ];
        const wGoal = seatedWristGoal(hands[hi], bShaftDir, shP, hSide);
        solveCrewLimb(a, ['upperarm_' + hSide, 'lowerarm_' + hSide, 'hand_' + hSide], wGoal, [shP[0] + hSgn * 0.85, shP[1] - 0.28, shP[2] - 0.18]);
        orientSeatedGripHand(a, hSide, hands[hi], bShaftDir, shP);
      }
      poseCrewFingers(a, dummySeated, 1.85, 1.85);
      a.update();
      palettes.set(a.palette, (layout[clipSlot] + f) * DECK_CREW_JOINT_FLOATS);
    }
  }

  // Clip 6: Seated Paddle (for taino-canoe)
  for (let f = 0; f < paddleCount; f++) {
    const ang = (f / paddleCount) * Math.PI * 2;
    const stroke = Math.sin(ang);
    const lift = Math.cos(ang);
    const lean = 0.20 * stroke + 0.08;
    a.sample('Idle', 0);
    poseSeatedCrew(a, dummySeated, {
      seat: [0, 0.24, -0.04],
      feet: [[0.13, 0.02, 0.38], [-0.13, 0.02, 0.38]],
      hands: [
        [0.12, 1.08 - 0.06 * stroke, 0.24 + 0.12 * stroke],
        [-0.24, 0.64 + 0.07 * lift, 0.34 + 0.20 * stroke],
      ],
      body: { lean },
    });
    poseCrewFingers(a, dummySeated, 0.90, 0.90);
    a.update();
    palettes.set(a.palette, (layout[12] + f) * DECK_CREW_JOINT_FLOATS);
  }

  a.sample('Idle', 0);
  return { palettes, layout };
}

// The pass that places every deck hand, and the one that empties its counts before it. One module, two entry points.
export const DECK_CREW_PLACE_WGSL = FRAME_WGSL + RAIN_WEATHER_STUB + '\n' + SHADOW_FRAME + TRADE_SHARED_TYPES_WGSL + CREW_CONTINUUM_PLACED_WGSL + /* wgsl */ `
struct DeckCrewConfig {
  ctrl: vec4u,                                    // vessels, stations a vessel, bodies, looks
  runs: array<vec4u, ${DECK_CREW_BODY_LIMIT}>,    // each body's first slot, room, and work clip's first frame and length
};
struct DeckStation {
  localPosYaw: vec4f, // metres on the deck, and the way they face
  work: vec4u,        // active | body << 1 | clip << 4, the clip's first frame | its length << 16, look, phase (f32 bits)
  who: vec4u,         // identity, unused, unused, unused
};
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<uniform> nearTerrain: TradeNearDomain;
@group(0) @binding(2) var<uniform> deckCfg: DeckCrewConfig;
@group(0) @binding(3) var<storage, read> srcInstances: array<TradeInstance>;
@group(0) @binding(4) var<storage, read> stations: array<DeckStation>;
@group(0) @binding(5) var<storage, read_write> placed: array<CrewPlaced>;
@group(0) @binding(6) var<storage, read_write> counts: array<atomic<u32>>;
@group(0) @binding(7) var<uniform> landSH: ShadowFrame;
@group(0) @binding(8) var<storage, read_write> moisture: array<vec2f>;

fn rotateDeckShip(v: vec3f, heading: f32, pitch: f32, roll: f32) -> vec3f {
  let cr = cos(roll); let sr = sin(roll);
  let cp = cos(pitch); let sp = sin(pitch);
  let ch = cos(heading); let sh = sin(heading);
  let xx = cr * v.x - sr * v.y;
  let yy = sr * v.x + cr * v.y;
  let yp = cp * yy - sp * v.z;
  let zp = sp * yy + cp * v.z;
  return vec3f(ch * xx - sh * zp, yp, sh * xx + ch * zp);
}

@compute @workgroup_size(${DECK_CREW_BODY_LIMIT}) fn deckCrewReset(@builtin(local_invocation_index) body: u32) {
  atomicStore(&counts[body * ${DECK_CREW_DISPATCH_WORDS}u], 0u);
}

@compute @workgroup_size(64) fn deckCrewPlace(@builtin(global_invocation_id) id: vec3u) {
  // Drive deck-crew moisture from persistent rain surface film (F.weather.x via rainWeather().x)
  // so hands dry smoothly after rain stops instead of snapping dry when precipitation ceases.
  if (id.x == 0u) {
    let rain = clamp(rainWeather().x, 0.0, 1.0);
    for (var i = 0u; i < ${DECK_CREW_MOISTURE_SLOTS}u; i++) { moisture[i] = vec2f(rain * 0.65, rain * 0.75); }
  }
  let vesselSlot = id.x / max(deckCfg.ctrl.y, 1u);
  if (vesselSlot >= deckCfg.ctrl.x) { return; }
  let st = stations[id.x];
  let flags = st.work.x;
  if ((flags & 1u) == 0u) { return; }

  let inst = srcInstances[vesselSlot];
  let yaw = inst.posYaw.w;
  let pitch = inst.attScaleArch.x;
  let roll = inst.attScaleArch.y;
  let scaleMul = max(inst.attScaleArch.z, 0.25);
  let shipWorld = inst.posYaw.xyz + vec3f(nearTerrain.grid.y, 0.0, nearTerrain.grid.z);
  let body = min((flags >> 1u) & 7u, ${DECK_CREW_BODY_LIMIT - 1}u);
  let clipKind = (flags >> 4u) & 7u;
  let isSeated = clipKind >= 4u;

  // Where they stand, carried with the vessel. The station scales with the hull; an adult never does.
  let crewBodyScale = 1.0;
  let cY = cos(st.localPosYaw.w);
  let sY = sin(st.localPosYaw.w);
  let origin = shipWorld + rotateDeckShip(st.localPosYaw.xyz * scaleMul, yaw, pitch, roll);
  let transform = mat4x4f(
    vec4f(rotateDeckShip(vec3f(cY, 0.0, -sY), yaw, pitch, roll) * crewBodyScale, 0.0),
    vec4f(rotateDeckShip(vec3f(0.0, 1.0, 0.0), yaw, pitch, roll) * crewBodyScale, 0.0),
    vec4f(rotateDeckShip(vec3f(sY, 0.0, cY), yaw, pitch, roll) * crewBodyScale, 0.0),
    vec4f(origin, 1.0),
  );

  // Kept if in sight, or near enough to cast a shadow into it.
  let centre = origin + transform[1].xyz * select(0.87, 0.64, isSeated);
  let toCam = centre - F.camPos.xyz;
  var kept = false;
  if (landSH.origin.w > 0.5 && length(toCam) < 360.0) {
    let shP = landSH.lightView * vec4f(centre - landSH.origin.xyz, 1.0);
    kept = abs(shP.x) <= 1.12 && abs(shP.y) <= 1.12 && shP.z >= -0.15 && shP.z <= 1.12;
  }
  let clip = F.viewProj * vec4f(earthCurve(toCam, F.camPos.y), 1.0);
  let tanX = max(length(F.camRight.xyz), 0.15);
  let tanY = max(length(F.camUp.xyz), 0.15);
  let wEff = max(clip.w, 1.0);
  kept = kept || !(clip.w < -1.6 || abs(clip.x) > wEff * 1.16 + 1.4 / tanX || abs(clip.y) > wEff * 1.16 + 1.4 / tanY);
  if (!kept) { return; }

  // The station's clip: oarsmen and paddlers pull with the vessel's stroke, and rest when it does not row.
  let clipFirst = st.work.y & 0xFFFFu;
  let clipLen = max(1u, st.work.y >> 16u);
  let phase = bitcast<f32>(st.work.w);
  var cycle = fract(F.camPos.w * 0.42 + phase);
  if (isSeated) {
    cycle = select(0.5, fract((F.camPos.w * 2.15 + inst.animSink.x + phase) / 6.2831853), inst.animSink.y > 0.035);
  }
  let exact = clamp(cycle * f32(clipLen), 0.0, max(0.0, f32(clipLen) - 1e-3));
  let f0 = min(u32(exact), clipLen - 1u);
  let f1 = (f0 + 1u) % clipLen;
  // Those standing lean into the work as the deck rolls under them; those already at it, and the seated, do not.
  let run = deckCfg.runs[body];
  let brace = select(clamp((abs(roll) - 0.14) * 2.2, 0.0, 0.45), 0.0, isSeated || clipKind == 1u);
  let braceLen = max(run.w, 1u);
  let braceFrame = run.z + u32(fract(F.camPos.w * 0.38 + phase) * f32(braceLen)) % braceLen;

  let rank = atomicAdd(&counts[body * ${DECK_CREW_DISPATCH_WORDS}u], 1u);
  if (rank >= run.y) { return; }
  // The people of a vessel taking water are cut finer, as anything damaged is.
  // Bit 16 flags seated rowers/paddlers so crewContinuumPose applies damped seated torso sway instead of standing crouch.
  let important = select(0u, ${CREW_CONTINUUM_ORDER_IMPORTANT}u, inst.animSink.z > 0.001) | select(0u, 0x10000u, isSeated);
  placed[run.x + rank] = CrewPlaced(
    transform,
    vec4u(clipFirst + f0, clipFirst + f1, braceFrame, st.work.z),
    vec4f(fract(exact), brace, 0.0, 0.0),
    vec4u(st.who.x, 0u, important, 0u),
  );
}
`;

const tradePipelineCache = new WeakMap();

function getPipelineEntry(device, cacheKey, builder) {
  let map = tradePipelineCache.get(device);
  if (!map) {
    map = new Map();
    tradePipelineCache.set(device, map);
  }
  if (!map.has(cacheKey)) {
    const p = builder().catch((err) => {
      map.delete(cacheKey);
      throw err;
    });
    map.set(cacheKey, p);
  }
  return map.get(cacheKey);
}

// Every trade vessel is drawn through the one continuum (AGENTS.md rule 3): one scene of the one cut, cut by the select
// and cast by the shadow program every family shares, its view (and its capture under water) composed from the
// vessels' material. Asked early, the programs are ready when the vessels are.
export function requestTradeVesselsPipelines({
  device,
  shader,
  format = 'rgba16float',
  samples = 1,
  shadowFormat = 'depth32float',
} = {}) {
  if (!device || !shader) return Promise.resolve(null);
  return Promise.all([
    requestContinuumPrograms({ device, shader, shadowFormat }),
    requestContinuumView({ device, shader, material: TRADE_VESSEL_CONTINUUM_MATERIAL, format, samples }),
  ]).then(([programs, view]) => ({ programs, view }));
}

function createPlaceholderOak(device) {
  const S = 64;
  const data = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const wave = Math.sin(x * 0.55 + Math.sin(y * 0.18) * 2.2) * 0.5 + 0.5;
      const pore = Math.sin(y * 1.9 + x * 3.1) > 0.82 ? -14 : 0;
      const grain = (wave - 0.5) * 24 + pore;
      const off = (y * S + x) * 4;
      data[off] = Math.max(40, Math.min(220, Math.round(146 + grain)));
      data[off + 1] = Math.max(28, Math.min(180, Math.round(108 + grain * 0.78)));
      data[off + 2] = Math.max(16, Math.min(130, Math.round(70 + grain * 0.55)));
      data[off + 3] = 255;
    }
  }
  const tex = device.createTexture({
    label: 'trade vessel oak fallback',
    size: [S, S],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture: tex }, data, { bytesPerRow: S * 4 }, [S, S]);
  const sampler = device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', magFilter: 'linear', minFilter: 'linear' });
  return { tex, view: tex.createView(), sampler };
}

export async function createTradeVessels({
  device,
  format = 'rgba16float',
  samples = 1,
  shader,
  computePipe = null,
  oceanBridge = null,
  coastalField = null,
  resources,
  clouds = null,
  shadowUniform = null,
  shadowFormat = 'depth32float',
  sharedCrew = null,
  waterOptics = null,
  submerged = null,
  fetchAsset = fetch,
  isMobile = false,
} = {}) {
  if (!device || !shader || !resources) return null;

  let destroyed = false;
  let lastContext = null;
  let contextRiverAt = null;

  const archs = Array.from({ length: TRADE_VESSEL_ARCHETYPES }, (_, i) => getTradeVesselArchetypeLite(i));
  // Each archetype's body, baked offline from this same assembly (scripts/prepare-ship-continuum.mjs), in archetype
  // order: an instance's archetype is its body. Manifests & gzip streams are SHA-256 verified without eagerly building
  // all 7 full procedural CPU ship meshes (~2.8 GB churn); collider/fracture/partAssembly materialize lazily on combat.
  const shipBodyIds = SHIP_CONTINUUM_BODIES.filter((b) => b.family === 'trade').sort((a, b) => a.archetype - b.archetype).map((b) => b.id);
  const shipDataPromise = loadShipContinuum({ ids: shipBodyIds, sources: null, label: 'trade vessel continuum', fetchAsset, lazyAssemblies: Boolean(isMobile) });

  // The deck crew's instances: each vessel's pose as the wave pass leaves it, for the crew's placing pass.
  const NEAR_SLICE_BYTES = MAX_TRADE_VESSELS * TRADE_VESSEL_INSTANCE_FLOATS * 4;
  const U_VERTEX = GPUBufferUsage.VERTEX ?? 32;
  const U_INDEX = GPUBufferUsage.INDEX ?? 16;
  const U_UNIFORM = GPUBufferUsage.UNIFORM ?? 64;
  const U_STORAGE = GPUBufferUsage.STORAGE ?? 128;
  const U_INDIRECT = GPUBufferUsage.INDIRECT ?? 256;
  const U_COPY_DST = GPUBufferUsage.COPY_DST ?? 8;
  const U_COPY_SRC = GPUBufferUsage.COPY_SRC ?? 4;

  const waveParamsBuf = new ArrayBuffer(48);
  const waveParamsU32 = new Uint32Array(waveParamsBuf, 0, 4);
  const waveParamsF32 = new Float32Array(waveParamsBuf, 16, 4);
  const waveParamsExtraF32 = new Float32Array(waveParamsBuf, 32, 4);
  waveParamsU32[0] = 0;
  waveParamsU32[1] = MAX_TRADE_VESSELS;
  waveParamsU32[2] = oceanBridge?.dispView ? 1 : 0;
  waveParamsU32[3] = 0;
  const waveInputBuf = new ArrayBuffer(MAX_TRADE_VESSELS * 80);
  const waveInputF32 = new Float32Array(waveInputBuf);
  const waveInputU32 = new Uint32Array(waveInputBuf);
  const waveParamsBuffer = device.createBuffer({ label: 'trade vessel wave params', size: 48, usage: U_UNIFORM | U_COPY_DST });
  device.queue.writeBuffer(waveParamsBuffer, 0, waveParamsBuf);
  const vesselWaveInputBuffer = device.createBuffer({ label: 'trade vessel wave inputs', size: waveInputBuf.byteLength, usage: U_STORAGE | U_COPY_DST });
  const VESSEL_HYDRO_STATE_BYTES = 64; // 4 x vec4f: pose, vel, horiz, hvel (matches VesselHydroState in TRADE_VESSEL_WAVE_WGSL)
  const vesselHydroStateBuffer = device.createBuffer({ label: 'trade vessel hydro state', size: MAX_TRADE_VESSELS * VESSEL_HYDRO_STATE_BYTES, usage: U_STORAGE | U_COPY_DST });

  const T_BINDING = globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 4;
  const seaDispFallbackTex = device.createTexture({
    label: 'trade vessel sea disp fallback',
    size: [1, 1, CASCADES],
    format: 'rgba16float',
    usage: T_BINDING,
  });
  const seaDispFallbackView = seaDispFallbackTex.createView({ dimension: '2d-array' });
  const swFallbackTex = device.createTexture({
    label: 'trade vessel surface wave fallback',
    size: [1, 1, 3],
    format: 'rgba16float',
    usage: T_BINDING,
  });
  const swFallbackView = swFallbackTex.createView({ dimension: '2d-array' });
  const swUniformFallbackBuffer = device.createBuffer({ label: 'trade vessel sw uniform fallback', size: 64, usage: U_UNIFORM | U_COPY_DST });
  const coastalFallbackTex = coastalField?.waterGroup ? null : device.createTexture({
    label: 'trade vessel coastal fallback',
    size: [1, 1],
    format: 'rgba16float',
    usage: T_BINDING,
  });
  const coastalFallbackView = coastalFallbackTex ? coastalFallbackTex.createView() : null;
  const coastalWindowFallbackBuffer = coastalField?.waterGroup ? null : device.createBuffer({
    label: 'trade vessel coastal window fallback',
    size: 32,
    usage: U_UNIFORM | U_COPY_DST,
  });
  const waveRepeatSampler = oceanBridge?.simSampler ?? device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', magFilter: 'linear', minFilter: 'linear' });
  const waveClampSampler = device.createSampler({ addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', magFilter: 'linear', minFilter: 'linear' });

  const oakFallback = createPlaceholderOak(device);
  let oakView = oakFallback.view;
  const oakSampler = oceanBridge?.oakSampler ?? oakFallback.sampler;

  const canCompute = typeof computePipe === 'function' || typeof device.createComputePipelineAsync === 'function';
  const makeCompute = computePipe || (canCompute
    ? (src, lbl) => device.createComputePipelineAsync({
        label: lbl,
        layout: 'auto',
        compute: { module: device.createShaderModule({ code: src }), entryPoint: 'main' },
      })
    : null);

  const wavePromise = canCompute
    ? getPipelineEntry(device, `wave:${Boolean(computePipe)}`, () => Promise.resolve(makeCompute(TRADE_VESSEL_WAVE_WGSL, 'trade vessel wave hydro')))
    : Promise.resolve(null);
  // A damaged vessel's passes, her rest pose and her shards' flight, compiled with the fleet: a vessel struck is posed
  // and drawn struck in the frame the blow lands, never whole while they compile.
  const damagedPipesPromise = canCompute
    ? Promise.all([
        getPipelineEntry(device, `damagedRest:${Boolean(computePipe)}`, () => Promise.resolve(makeCompute(REST_TO_POSED_WGSL, 'trade vessel rest pose'))),
        getPipelineEntry(device, `damagedFracture:${Boolean(computePipe)}`, () => Promise.resolve(requestShipFracturePipeline(makeCompute))),
      ]).then(([restPosePipe, fracturePipe]) => ({ restPosePipe, fracturePipe }))
    : Promise.resolve(null);

  const surfaceWavesPromise = oceanBridge?.surfaceWaves
    ? Promise.resolve(oceanBridge.surfaceWaves).catch(() => null)
    : Promise.resolve(null);
  const waterOpticsPromise = waterOptics?.capture
    ? Promise.resolve(waterOptics)
    : submerged?.capture
      ? Promise.resolve(submerged)
      : oceanBridge?.waterOptics
        ? Promise.resolve(oceanBridge.waterOptics).catch(() => null)
        : (oceanBridge?.dispView && oceanBridge?.simSampler)
          ? surfaceWavesPromise.then((sw) => createWaterOptics({
              device,
              shader,
              seaView: oceanBridge.dispView,
              seaSampler: oceanBridge.simSampler,
              format,
              surfaceWaves: sw,
            })).catch(() => null)
          : Promise.resolve(null);

  const [pipes, wavePipe, shipData, resolvedSurfaceWaves, resolvedWaterOptics, damagedPipes] = await Promise.all([
    requestTradeVesselsPipelines({ device, shader, format, samples, shadowFormat }),
    wavePromise,
    shipDataPromise,
    surfaceWavesPromise,
    waterOpticsPromise,
    damagedPipesPromise,
  ]);
  // Seen from under the water, a vessel is her coarse cut (the shadow map's lists) through the water's own capture.
  const capture = await requestContinuumCapture(resolvedWaterOptics?.capture ? resolvedWaterOptics : null, TRADE_VESSEL_CONTINUUM_MATERIAL).catch((err) => {
    console.warn('[trade-vessels submerged]', err);
    return null;
  });
  if (destroyed) {
    for (const b of [waveParamsBuffer, vesselWaveInputBuffer, vesselHydroStateBuffer, swUniformFallbackBuffer]) b.destroy();
    seaDispFallbackTex.destroy();
    swFallbackTex.destroy();
    oakFallback.tex.destroy();
    return null;
  }
  const { programs, view } = pipes;

  // The trade bodies' atlas, type a being archetype a; and each body's bounding radius (metres at scale 1), which a
  // damaged vessel's flying shards reach beyond.
  const atlasWords = shipData.words;
  const atlas = uploadContinuumAtlas(device, atlasWords, 'trade vessel');
  const shipClusterClasses = uploadShipClusterClasses(device, atlasWords, 'trade vessel');
  const atlasMetaWords = continuumAtlasMetaWords(atlasWords);
  const atlasFloats = new Float32Array(atlasMetaWords.buffer, atlasMetaWords.byteOffset, atlasMetaWords.length);
  const typeRadius = atlas.types.map((_, t) => atlasFloats[atlasMetaWords[CONTINUUM_HEADER.typesAt] + t * CONTINUUM_TYPE_WORDS + CONTINUUM_TYPE.sphere + 3]);
  shipData.words = atlasMetaWords;

  // The scene's pose buffer (js/wgsl/ship-kinds.js): each archetype's DRAPED block, then a RIDER header for each slot
  // (where her posed assembly begins and its stride; her design scale), then each slot's posed assembly, each run
  // 256-aligned so her rest pose and fracture passes bind it alone. Any vessel may be damaged, every one at once, so
  // there is a slot for each: the fleet is no larger than the slots this device's largest storage binding holds, and
  // the buffer grows by whole slots as vessels are struck (growPoses), never short of one.
  const drapedRows = SHIP_DRAPED_BLOCK + 1;
  const headersAt = TRADE_VESSEL_ARCHETYPES * drapedRows;
  const align256 = (bytes) => Math.ceil(bytes / 256) * 256;
  const slotsAt = align256((headersAt + MAX_TRADE_VESSELS * SHIP_RIDER_HEADER) * 16);
  const slotBytes = align256(Math.max(1, ...shipData.assemblies.map((a) => a?.vertexCount ?? 0)) * 32);
  const poseLimit = Math.min(device.limits?.maxBufferSize ?? Infinity, device.limits?.maxStorageBufferBindingSize ?? Infinity);
  const fleetCapacity = Math.max(0, Math.min(MAX_TRADE_VESSELS, Math.floor((poseLimit - slotsAt) / slotBytes)));
  const posesOf = (slots) => device.createBuffer({ label: 'trade vessel poses', size: slotsAt + slots * slotBytes, usage: U_STORAGE | U_COPY_DST | U_COPY_SRC });
  // The slots the buffer holds now: a few at first, so the fleet's first blows lay nothing again.
  // On mobile start with 1 slot (3 MB vs 12.2 MB) and grow on demand only if multiple vessels take damage simultaneously.
  let slotRoom = Math.min(fleetCapacity, isMobile ? 1 : 4);
  let poses = posesOf(slotRoom);
  device.queue.writeBuffer(poses, 0, tradeVesselDrapedBlocks());
  if (fleetCapacity > 0) {
    const riderHeaders = new Float32Array(fleetCapacity * SHIP_RIDER_HEADER * 4);
    for (let k = 0; k < fleetCapacity; k++) riderHeaders.set([(slotsAt + k * slotBytes) / 16, 2, 0, 0, 1, 1, 1, 0], k * SHIP_RIDER_HEADER * 4);
    device.queue.writeBuffer(poses, headersAt * 16, riderHeaders);
  }
  // Each slot's hull damage (js/hull-flood.js), which her material scars and holes her by: one for every vessel.
  const hullDamageBuffer = device.createBuffer({ label: 'trade vessel hull damage', size: Math.max(1, fleetCapacity) * HULL_DAMAGE_UNIFORM_BYTES, usage: U_STORAGE | U_COPY_DST });
  const visibilityOwn = [{ binding: 0, resource: { buffer: hullDamageBuffer } }];

  // One scene of the one cut holds every vessel, each list's room as any mix of the archetypes may fill it.
  const { room } = continuumRoom(atlas.types, atlas.types.map(() => MAX_TRADE_VESSELS));
  const bufferOf = (curResources, binding) => curResources.find(([b]) => b === binding)?.[1]?.buffer ?? null;
  let tvCards = null;
  const makeScene = (curResources) => {
    const made = createContinuumScene({
      device, atlas, programs, capacity: MAX_TRADE_VESSELS, room, view, poses,
      frame: bufferOf(curResources, 0), shadowUniform: shadowUniform ?? bufferOf(curResources, 19), samples, label: 'trade vessel', profile: 'tradeVessels',
    });
    if (tvCards) made.setCards(tvCards.atlas, tvCards.renderer, tvCards.bindings);
    return made;
  };
  let scene = makeScene(resources);
  let shadowPartition = createShipClusterPartition({ device, scene, clusterClasses: shipClusterClasses, mode: 'shadow', label: 'trade vessel' });
  if (clouds) {
    Promise.all([
      requestContinuumCardRenderer({ device, shader, format, samples, pages: atlas.pages.length }),
      Promise.resolve(oceanBridge?.oakTex ?? null).catch(() => null),
    ]).then(async ([cardRenderer, resolvedOak]) => {
      if (destroyed) return;
      if (resolvedOak && oakView === oakFallback.view) {
        oakView = resolvedOak.createView();
        regroup();
      }
      const cardBindings = createContinuumCardSceneBindings({ device, renderer: cardRenderer, resources, clouds });
      const cardAtlas = await bakeContinuumCardAtlas({
        device, shader, renderer: cardRenderer, atlas, words: atlasMetaWords, material: view.material,
        typeIds: Array.from({ length: TRADE_VESSEL_ARCHETYPES }, (_, i) => i),
        bakeGroup0Entries: [{ binding: 0, resource: oakView }, { binding: 1, resource: oakSampler }],
        cellSize: isMobile ? 32 : 128, batchSize: 1, tintMode: CONTINUUM_CARD_TINT_VESSEL, salt: 5,
        isCancelled: () => destroyed, label: 'trade vessel cards',
      });
      if (!cardAtlas) return;
      if (destroyed) { cardAtlas.destroy(); return; }
      tvCards = { atlas: cardAtlas, renderer: cardRenderer, bindings: cardBindings };
      scene?.setCards(cardAtlas, cardRenderer, cardBindings);
    }).catch((err) => console.error('Trade vessel octahedral card bake failed:', err));
  }
  let sceneFrame = bufferOf(resources, 0), sceneShadow = bufferOf(resources, 19);
  // The records the scene last sent, which its cut reads.
  let sentIntact = 0;

  // The material's groups: the frame, the sky's light and the land's shadow set (far + near cascades + packed cloth) (0);
  // the oak, the damaged slots' hull damage and the neural material bank (1). The scene binds its own (2).
  const SEEN_BINDINGS = [0, 1, 2, 3, 4, 19, 20, 21, 24, 25, 26];
  let nearShadowFallbackBuf = null;
  const neuralPbr = sharedNeuralPbrBank(device, { autoLoad: typeof location !== 'undefined' });
  const seenEntries = (curResources) => {
    const byBinding = new Map(curResources);
    return SEEN_BINDINGS.map((binding) => {
      let resource = byBinding.get(binding);
      if (resource === undefined && binding === 25) {
        nearShadowFallbackBuf ??= device.createBuffer({ label: 'trade vessel near shadow fallback', size: 112, usage: U_UNIFORM | U_COPY_DST });
        resource = { buffer: nearShadowFallbackBuf };
      } else if (resource === undefined && binding === 26) {
        resource = byBinding.get(20);
      }
      return { binding, resource };
    });
  };
  const group1For = (pipeline) => device.createBindGroup({
    layout: pipeline.getBindGroupLayout(1),
    entries: [
      { binding: 0, resource: oakView },
      { binding: 1, resource: oakSampler },
      { binding: 2, resource: { buffer: hullDamageBuffer } },
      ...neuralPbr.vesselBindings(3, 4),
    ],
  });
  let sceneGroup = null, shadeGroup = null, under = null;
  const regroup = () => {
    const entries = seenEntries(resources);
    sceneGroup = device.createBindGroup({ label: 'trade vessel continuum', layout: view.pipeline.getBindGroupLayout(0), entries });
    shadeGroup = group1For(view.pipeline);
    under = continuumCaptureDraw(capture, entries, { bind: group1For });
  };
  regroup();

  // ==========================================================================
  // Deck hands: the stations and looks the placing pass reads, and the counts it keeps
  // ==========================================================================
  const CREW_LOOK_CAP = Math.max(64, DECK_CREW_MAX_TOTAL);
  const deckConfigBuf = new ArrayBuffer(DECK_CREW_CONFIG_BYTES);
  const deckConfigU32 = new Uint32Array(deckConfigBuf);
  const crewStationsBuf = new ArrayBuffer(DECK_CREW_MAX_TOTAL * DECK_CREW_STATION_WORDS * 4);
  const crewStationsF32 = new Float32Array(crewStationsBuf);
  const crewStationsU32 = new Uint32Array(crewStationsBuf);
  const crewLooksF32 = new Float32Array(CREW_LOOK_CAP * DECK_CREW_LOOK_WORDS);
  const crewSrcInstancesScratch = new Float32Array(MAX_TRADE_VESSELS * TRADE_VESSEL_INSTANCE_FLOATS);

  const crewConfigBuffer = device.createBuffer({ label: 'trade deck crew config', size: DECK_CREW_CONFIG_BYTES, usage: U_UNIFORM | U_COPY_DST });
  const crewSrcInstancesBuffer = device.createBuffer({ label: 'trade deck crew src instances', size: NEAR_SLICE_BYTES, usage: U_STORAGE | U_COPY_DST });
  const crewStationsBuffer = device.createBuffer({ label: 'trade deck crew stations', size: crewStationsBuf.byteLength, usage: U_STORAGE | U_COPY_DST });
  const crewLooksBuffer = device.createBuffer({ label: 'trade deck crew looks', size: crewLooksF32.byteLength, usage: U_STORAGE | U_COPY_DST });
  // INDIRECT: each body's pose pass and cut are dispatched from it, and its old body drawn. COPY_SRC: read back by tests.
  const crewCountsBuffer = device.createBuffer({ label: 'trade deck crew counts', size: DECK_CREW_COUNT_WORDS * 4, usage: U_STORAGE | U_INDIRECT | U_COPY_DST | U_COPY_SRC });
  const crewMoistureBuffer = device.createBuffer({ label: 'trade deck crew moisture', size: DECK_CREW_MOISTURE_SLOTS * 8, usage: U_STORAGE });

  const makeWaveBindGroups = (curResources = resources) => {
    if (!wavePipe) return null;
    const byBinding = new Map(curResources.map(([b, r]) => [b, r]));
    const frameRes = byBinding.get(0);
    const nearRes = byBinding.get(12);
    if (!frameRes || !nearRes) return null;
    const swUniformRes = resolvedSurfaceWaves?.uniform
      ? { buffer: resolvedSurfaceWaves.uniform }
      : { buffer: swUniformFallbackBuffer };
    const mk = (swView) => device.createBindGroup({
      layout: wavePipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: waveParamsBuffer } },
        { binding: 1, resource: frameRes },
        { binding: 2, resource: nearRes },
        { binding: 3, resource: { buffer: vesselWaveInputBuffer } },
        { binding: 4, resource: { buffer: vesselHydroStateBuffer } },
        { binding: 5, resource: { buffer: scene.records } },
        { binding: 6, resource: { buffer: crewSrcInstancesBuffer } },
        { binding: 7, resource: oceanBridge?.dispView ?? seaDispFallbackView },
        { binding: 8, resource: waveRepeatSampler },
        { binding: 9, resource: waveClampSampler },
        { binding: 10, resource: swUniformRes },
        { binding: 11, resource: swView },
      ],
    });
    if (resolvedSurfaceWaves?.views?.length >= 2) {
      return [mk(resolvedSurfaceWaves.views[0]), mk(resolvedSurfaceWaves.views[1])];
    }
    return [mk(swFallbackView)];
  };
  let waveBindGroups = makeWaveBindGroups(resources);
  const makeWaveCoastalGroup = () => {
    if (!wavePipe) return null;
    if (coastalField?.waterGroup) return coastalField.waterGroup(wavePipe, 1);
    return device.createBindGroup({
      label: 'trade vessel coastal fallback',
      layout: wavePipe.getBindGroupLayout(1),
      entries: [
        { binding: 0, resource: coastalFallbackView },
        { binding: 1, resource: coastalFallbackView },
        { binding: 2, resource: waveRepeatSampler },
        { binding: 3, resource: { buffer: coastalWindowFallbackBuffer } },
      ],
    });
  };
  let waveCoastalGroup = makeWaveCoastalGroup();
  let activeWaveVesselCount = 0;

  // What the people continuum draws deck hands with (setPeople: the scene's frame, lights and shadow set), the crew's
  // shared assets (the painted faces' picture and its sampler), and this device's deck-crew programs.
  let deckDrawing = null;
  let deckShared = null;
  let deckPrograms = null;
  let deckProgramsAsked = null;
  // Each continuum body by id once fetched: null while it comes, false if it cannot be had (its people are not drawn).
  const deckBodies = new Map();
  // Each rig's deck clips and rest places, baked once.
  const deckRigs = new Map();
  const deckOwned = [];
  let deckHull = null;
  // The company drawn: each body's run of slots, its buffers, batches and passes. Laid again when the runs change.
  let deckCompany = null;
  let activeCrewVessels = 0;
  let activeDeckSoulCount = 0;
  let crewStationsDirty = true;
  let crewEncoded = false;

  const deckOwnedBuffer = (label, data, usage) => {
    const buf = device.createBuffer({ label, size: Math.max(16, data.byteLength), usage: usage | U_COPY_DST });
    device.queue.writeBuffer(buf, 0, data);
    deckOwned.push(buf);
    return buf;
  };
  const deckWaterOptics = resolvedWaterOptics?.capture ? resolvedWaterOptics : null;
  const requestDeckCrewPrograms = () => getPipelineEntry(device, `deckCrew:${format}:${samples}:${deckWaterOptics ? 1 : 0}`, async () => {
    const module = await shader(DECK_CREW_PLACE_WGSL, 'trade deck crew place');
    const [place, reset, pose, continuum] = await Promise.all([
      device.createComputePipelineAsync({ label: 'trade deck crew place', layout: 'auto', compute: { module, entryPoint: 'deckCrewPlace' } }),
      device.createComputePipelineAsync({ label: 'trade deck crew reset', layout: 'auto', compute: { module, entryPoint: 'deckCrewReset' } }),
      requestCrewContinuumPose({ device, shader }),
      requestCrewContinuumPipelines({ device, shader, format, samples, waterOptics: deckWaterOptics, fetchAsset }),
    ]);
    return { place, reset, pose, continuum };
  });
  // A continuum body, asked for the first time a soul wears it; the tables are laid again when it comes.
  const deckBodyOf = (id) => {
    if (!deckPrograms?.continuum) return null;
    if (!deckBodies.has(id)) {
      deckBodies.set(id, null);
      loadCrewContinuumBody(device, id, { fetchAsset }).then((body) => {
        if (destroyed) return;
        deckBodies.set(id, body);
        crewStationsDirty = true;
      }).catch((error) => {
        // People are drawn through the continuum alone: a body that cannot be had is said, and its people not drawn.
        deckBodies.set(id, false);
        console.error(`Trade deck crews: the ${id} body cannot be had, so its people are not drawn`, error);
      });
    }
    return deckBodies.get(id) || null;
  };
  const deckRigOf = (animator) => {
    let rig = deckRigs.get(animator);
    if (!rig) {
      const { palettes, layout } = bakeDeckCrewClips(animator);
      rig = {
        layout,
        palette: deckOwnedBuffer('trade deck crew clips', palettes, U_STORAGE),
        rest: deckOwnedBuffer('trade deck crew rest places', crewContinuumRestPlaces(animator), U_STORAGE),
      };
      deckRigs.set(animator, rig);
    }
    return rig;
  };

  function writeDeckCrewLook(lookIdx, role, stationSeed, female) {
    const h0 = deckCrewHash(stationSeed, 11);
    const h1 = deckCrewHash(stationSeed, 23);
    const h2 = deckCrewHash(stationSeed, 37);
    const h3 = deckCrewHash(stationSeed, 53);
    const h4 = deckCrewHash(stationSeed, 71);
    const h5 = deckCrewHash(stationSeed, 89);

    const isIndig = role === 'paddler';
    const person = isIndig
      ? DECK_CREW_INDIGENOUS[Math.floor(h0 * DECK_CREW_INDIGENOUS.length) % DECK_CREW_INDIGENOUS.length]
      : DECK_CREW_PEOPLE[Math.floor(h0 * DECK_CREW_PEOPLE.length) % DECK_CREW_PEOPLE.length];
    const isElite = role === 'captain' || role === 'merchant';
    const shirt = isElite
      ? DECK_CREW_COATS_ELITE[Math.floor(h1 * DECK_CREW_COATS_ELITE.length) % DECK_CREW_COATS_ELITE.length]
      : DECK_CREW_SHIRTS[Math.floor(h1 * DECK_CREW_SHIRTS.length) % DECK_CREW_SHIRTS.length];
    const trousers = DECK_CREW_TROUSERS[Math.floor(h2 * DECK_CREW_TROUSERS.length) % DECK_CREW_TROUSERS.length];

    // The pieces they put on (hair, hat, beard, garment), packed with the face.
    const hairPool = female ? [2, 3, 4, 5] : [0, 1, 2, 3];
    const hair = hairPool[Math.floor(h3 * hairPool.length) % hairPool.length];
    let hat = 0;
    if (role === 'captain') {
      hat = female ? 2 : (h4 < 0.62 ? 4 : 2);
    } else if (role === 'merchant') {
      hat = female ? (h4 < 0.55 ? 3 : 2) : (h4 < 0.52 ? 2 : (h4 < 0.82 ? 1 : 4));
    } else if (role === 'pilot') {
      hat = female ? 2 : (h4 < 0.58 ? 2 : 1);
    } else if (role !== 'paddler') {
      hat = female ? [0, 1, 2, 3][Math.floor(h4 * 4) % 4] : [0, 1, 2, 0][Math.floor(h4 * 4) % 4];
    }
    const beard = (female || role === 'paddler')
      ? 0
      : (isElite ? [1, 2, 2, 3][Math.floor(h5 * 4) % 4] : [0, 1, 2, 3][Math.floor(h5 * 4) % 4]);
    let garment = 0;
    if (female) {
      garment = isElite ? 3 : [1, 3, 4, 2][Math.floor(h2 * 4) % 4];
    } else if (isElite) {
      garment = h3 < 0.78 ? 1 : 4;
    } else if (role === 'pilot') {
      garment = h3 < 0.65 ? 1 : 4;
    } else if (role !== 'paddler') {
      garment = [0, 1, 4, 2][Math.floor((h2 + h3) * 2) % 4];
    }
    const build = role === 'merchant'
      ? (h5 < 0.45 ? 3 : 0)
      : (role === 'oarsman' ? (h5 < 0.60 ? 2 : 0) : (Math.floor(h5 * 4) & 3));
    const accent = isElite ? (h1 < 0.55 ? 1 : 2) : (Math.floor(h4 * 4) & 3);
    const rawCompMask = packCrewCompMask({ hair, hat, beard, garment, build, accent });
    const sex = female ? 'female' : 'male';
    const reconciled = isIndig
      ? { dress: 0, compMask: 0 }
      : reconcileColonialGroomAndComp(
          colonialGroomMask(sex, lookIdx, { isCaptain: role === 'captain' && hat === 0 }),
          rawCompMask,
          sex,
          { seed: lookIdx },
        );

    const at = lookIdx * DECK_CREW_LOOK_WORDS;
    crewLooksF32.set([shirt[0], shirt[1], shirt[2], 0], at);
    crewLooksF32.set([trousers[0], trousers[1], trousers[2], 0], at + 4);
    crewLooksF32.set([person.skin[0], person.skin[1], person.skin[2], female ? 1 : 0], at + 8);
    crewLooksF32.set([person.hair[0], person.hair[1], person.hair[2], reconciled.dress / DRESS_MASK_SCALE], at + 12);
    crewLooksF32.set([person.face[0], person.face[1], person.face[2], packCrewFaceW(person.face[3], reconciled.compMask, isIndig)], at + 16);
  }

  function resolveStationSoul(route, st, stationIndex) {
    return resolveTradeDeckStationSoul(route, st, stationIndex);
  }

  // Who stands at each station, which body they wear and which clip they work: laid out on the CPU when the traffic,
  // a body, or the drawing changes, never a frame.
  function syncDeckCrewStationTables() {
    crewStationsU32.fill(0);
    crewStationsDirty = false;
    const clipIndexForStation = (st) => {
      const poseKind = st.poseKind;
      if (poseKind === 'brace') return 1;
      if (poseKind === 'helm') return 2;
      if (poseKind === 'merchant') return 3;
      if (poseKind === 'row') return (st.oarSide ?? -1) > 0 ? 5 : 4;
      if (poseKind === 'paddle') return 6;
      return 0;
    };

    const souls = [];
    let slot = 0;
    for (let vi = 0; vi < vessels.length && slot < MAX_TRADE_VESSELS; vi++) {
      const v = vessels[vi];
      if (v.boat?.damage?.sunk) continue;
      v.crewSlot = slot;
      const stations = Array.isArray(v.arch?.deckStations) ? v.arch.deckStations : [];
      const r = v.route;
      for (let si = 0; si < stations.length && si < MAX_DECK_STATIONS_PER_VESSEL; si++) {
        const st = stations[si];
        const soul = resolveStationSoul(r, st, si);
        if (!soul) continue;
        const seedBase = soul.id != null
          ? (Number(soul.id) || deckCrewStringHash(String(soul.id)))
          : (soul.syntheticSeed ?? deckCrewStringHash(`${r.id}:${st.station}`));
        const sexStr = String(soul.sex || '').toLowerCase();
        const female = sexStr === 'f' || sexStr === 'female';
        souls.push({ v, st, si, gid: slot * MAX_DECK_STATIONS_PER_VESSEL + si, seedBase, female, body: deckCrewBodyFor(st.role, female) });
      }
      slot++;
    }
    activeCrewVessels = slot;
    activeDeckSoulCount = souls.length;

    // Monotonic high-water persistent deck crew company: allocate each body's slot run with 1.5x headroom
    // (min 128 slots, aligned to DECK_CREW_SLOT_ALIGNMENT) and NEVER shrink. Whenever active counts fit inside
    // the existing `deckCompany`, update `crewConfigBuffer`/`crewStationsBuffer`/`crewLooksBuffer` in place via
    // `writeBuffer` with zero GPU teardown; any growth teardown is deferred via `onSubmittedWorkDone()`.
    const DECK_CREW_MIN_CAPACITY = 128;
    const nextDeckCapacity = (people, prevCap = 0) => Math.max(
      prevCap,
      DECK_CREW_MIN_CAPACITY,
      Math.ceil((people * 1.5) / DECK_CREW_SLOT_ALIGNMENT) * DECK_CREW_SLOT_ALIGNMENT,
    );
    const drawn = Boolean(deckDrawing && deckPrograms && (deckDrawing.shared ?? deckShared)?.captainTexView);
    const neededByBody = new Map();
    if (drawn) {
      for (const soul of souls) {
        neededByBody.set(soul.body, (neededByBody.get(soul.body) ?? 0) + 1);
      }
      for (const bodyId of neededByBody.keys()) deckBodyOf(bodyId);
    }

    let canReuse = Boolean(drawn && deckCompany && deckCompany.drawing === deckDrawing && deckCompany.runs.length > 0);
    if (canReuse) {
      for (const [bodyId, people] of neededByBody) {
        const existing = deckCompany.runById.get(bodyId);
        if (existing) {
          if (people > existing.capacity) { canReuse = false; break; }
        } else {
          const loaded = deckBodyOf(bodyId);
          if (loaded?.standIn?.animator && deckCompany.runs.length < DECK_CREW_BODY_LIMIT) {
            canReuse = false;
            break;
          }
        }
      }
    }

    let runs;
    let runOf;
    let slots = 0;
    if (canReuse) {
      runs = deckCompany.runs;
      runOf = deckCompany.runById;
      for (const run of runs) run.people = neededByBody.get(run.id) ?? 0;
    } else {
      runs = [];
      runOf = new Map();
      if (drawn) {
        // Keep every previously allocated body run (monotonic high-water capacity) so a body whose count
        // temporarily drops to 0 does not force buffer teardown/rebuild when the next ship arrives.
        for (const prevRun of deckCompany?.runs ?? []) {
          const run = {
            id: prevRun.id,
            index: runs.length,
            body: prevRun.body,
            rig: prevRun.rig,
            people: neededByBody.get(prevRun.id) ?? 0,
            prevCap: prevRun.capacity,
          };
          runOf.set(run.id, run);
          runs.push(run);
        }
        for (const [bodyId, people] of neededByBody) {
          if (runOf.has(bodyId)) continue;
          if (runs.length >= DECK_CREW_BODY_LIMIT) { runOf.set(bodyId, null); continue; }
          const body = deckBodyOf(bodyId);
          const animator = body?.standIn?.animator ?? null;
          const run = animator ? { id: bodyId, index: runs.length, body, rig: deckRigOf(animator), people, prevCap: 0 } : null;
          runOf.set(bodyId, run);
          if (run) runs.push(run);
        }
        for (let i = 0; i < runs.length; i++) {
          const run = runs[i];
          run.index = i;
          run.first = slots;
          run.capacity = nextDeckCapacity(run.people, run.prevCap ?? 0);
          slots += run.capacity;
        }
      }
    }

    let looks = 0;
    for (const soul of souls) {
      const run = runOf.get(soul.body);
      if (!run) continue;
      const { st, si, gid, seedBase } = soul;
      const clipIdx = clipIndexForStation(st);
      const clipFirst = run.rig.layout[clipIdx * 2];
      const clipLen = Math.max(1, run.rig.layout[clipIdx * 2 + 1]);
      const lookIdx = Math.min(CREW_LOOK_CAP - 1, looks++);
      writeDeckCrewLook(lookIdx, st.role, seedBase ^ (si * 7919), soul.female);
      const phaseVal = st.poseKind === 'row' || st.poseKind === 'paddle'
        ? (st.oarPhaseOffset || 0)
        : deckCrewHash(seedBase, 97);
      const invScale = 1 / Math.max(0.25, soul.v.scaleMul || 1);
      const stLocalY = (st.poseKind === 'row' && Number.isFinite(st.seatHeightMetres))
        ? (st.localMetres[1] + st.seatHeightMetres * (1 - invScale))
        : st.localMetres[1];
      const wOff = gid * DECK_CREW_STATION_WORDS;
      crewStationsF32.set([st.localMetres[0], stLocalY, st.localMetres[2], st.yaw || 0], wOff);
      crewStationsU32[wOff + 4] = (1 | (run.index << 1) | ((clipIdx & 7) << 4)) >>> 0;
      crewStationsU32[wOff + 5] = ((clipFirst & 0xFFFF) | ((clipLen & 0xFFFF) << 16)) >>> 0;
      crewStationsU32[wOff + 6] = lookIdx >>> 0;
      crewStationsF32[wOff + 7] = phaseVal;
      // Who they are, for the thinning and the sample mask: the same soul keeps the same seed wherever they stand.
      crewStationsU32[wOff + 8] = ((seedBase >>> 0) % 0x3fffffff) >>> 0;
    }

    deckConfigU32.fill(0);
    deckConfigU32.set([activeCrewVessels, MAX_DECK_STATIONS_PER_VESSEL, runs.length, Math.max(1, looks)], 0);
    // Each body's work clip is what its standing people brace into as the deck rolls.
    runs.forEach((run, b) => deckConfigU32.set([run.first, run.capacity, run.rig.layout[2], run.rig.layout[3]], 4 + b * 4));
    device.queue.writeBuffer(crewConfigBuffer, 0, deckConfigBuf);
    if (activeCrewVessels > 0) {
      device.queue.writeBuffer(crewStationsBuffer, 0, crewStationsBuf, 0, activeCrewVessels * MAX_DECK_STATIONS_PER_VESSEL * DECK_CREW_STATION_WORDS * 4);
    }
    if (looks) device.queue.writeBuffer(crewLooksBuffer, 0, crewLooksF32, 0, looks * DECK_CREW_LOOK_WORDS);

    if (!canReuse && runs.length > 0) {
      const key = runs.map((run) => `${run.id}:${run.capacity}`).join('|');
      buildDeckCompany(runs, slots, key);
    }
  }

  const pendingRetires = new Set();
  function flushRetired() {
    for (const run of [...pendingRetires]) run();
  }
  function retire(release, immediate = false) {
    let done = false;
    const run = () => {
      if (done) return;
      done = true;
      pendingRetires.delete(run);
      release();
    };
    if (immediate || typeof device.queue?.onSubmittedWorkDone !== 'function') {
      run();
      return;
    }
    pendingRetires.add(run);
    const p = device.queue.onSubmittedWorkDone();
    if (p && typeof p.then === 'function') p.then(run, run);
    else run();
  }

  function disposeDeckCompany(immediate = false) {
    if (!deckCompany) return;
    const old = deckCompany;
    deckCompany = null;
    retire(() => {
      for (const b of [old.placed, old.joints, old.actors]) b.destroy();
      for (const made of [...old.posers, ...old.batches]) made?.destroy?.();
    }, immediate);
  }

  // The company's buffers and passes: one continuum batch a body, posed, cut and drawn on the GPU.
  function buildDeckCompany(runs, slots, key) {
    disposeDeckCompany(false);
    const d = deckDrawing;
    const shared = d.shared ?? deckShared;
    const P = deckPrograms;
    const placed = device.createBuffer({ label: 'trade deck crew placed', size: slots * DECK_CREW_PLACED_BYTES, usage: U_STORAGE });
    const joints = device.createBuffer({ label: 'trade deck crew joints', size: slots * DECK_CREW_JOINT_BYTES, usage: U_STORAGE });
    const actors = device.createBuffer({ label: 'trade deck crew actors', size: slots * DECK_CREW_ACTOR_BYTES, usage: U_STORAGE });
    const countWords = new Uint32Array(DECK_CREW_COUNT_WORDS);
    for (let b = 0; b < DECK_CREW_BODY_LIMIT; b++) countWords.set([0, 1, 1, 0], b * DECK_CREW_DISPATCH_WORDS);
    device.queue.writeBuffer(crewCountsBuffer, 0, countWords);
    deckHull ??= createCrewContinuumWorldHull(device, 'trade deck crew world frame');
    const main = [
      { buffer: d.frameUBO }, { buffer: deckHull }, { buffer: joints }, { buffer: actors }, d.transView, d.sampClamp, d.envCubeView,
      { buffer: d.sunVisBuf }, { buffer: crewMoistureBuffer }, d.skyView,
      { binding: 13, resource: shared.captainTexView }, { binding: 14, resource: shared.captainSampler },
    ];
    const countedOf = (b) => ({ buffer: crewCountsBuffer, offset: b * DECK_CREW_DISPATCH_WORDS * 4 });
    const batches = runs.map((run, b) => createCrewContinuumBatch({
      device, pipelines: P.continuum, body: run.body, capacity: run.capacity, first: run.first, samples,
      frame: d.frameUBO, hull: deckHull, bones: joints, actor: actors, main, shadows: d.shadows, counted: countedOf(b),
    }));
    const posers = runs.map((run, b) => createCrewContinuumPoser({
      device, pipeline: P.pose, placed, palettes: run.rig.palette, looks: crewLooksBuffer, rest: run.rig.rest, joints, actors,
      orders: batches[b].orders, first: run.first, counted: countedOf(b),
    }));
    deckCompany = {
      key, drawing: d, runs, runById: new Map(runs.map((run) => [run.id, run])), placed, joints, actors, batches, posers,
      resetGroup: device.createBindGroup({ label: 'trade deck crew reset', layout: P.reset.getBindGroupLayout(0), entries: [{ binding: 6, resource: { buffer: crewCountsBuffer } }] }),
      placeGroup: null,
    };
    rebuildDeckCrewPlaceGroup(resources);
  }

  function rebuildDeckCrewPlaceGroup(curResources = resources) {
    if (!deckCompany) return;
    const byBinding = new Map(curResources.map(([b, r]) => [b, r]));
    deckCompany.placeGroup = device.createBindGroup({
      label: 'trade deck crew place',
      layout: deckPrograms.place.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: byBinding.get(0) },
        { binding: 1, resource: byBinding.get(12) },
        { binding: 2, resource: { buffer: crewConfigBuffer } },
        { binding: 3, resource: { buffer: crewSrcInstancesBuffer } },
        { binding: 4, resource: { buffer: crewStationsBuffer } },
        { binding: 5, resource: { buffer: deckCompany.placed } },
        { binding: 6, resource: { buffer: crewCountsBuffer } },
        { binding: 7, resource: byBinding.get(19) },
        { binding: 8, resource: { buffer: crewMoistureBuffer } },
      ],
    });
  }

  async function installSharedCrew(nextShared) {
    const resolved = await Promise.resolve(nextShared).catch(() => null);
    if (destroyed || !resolved) return null;
    deckShared = resolved;
    crewStationsDirty = true;
    return resolved;
  }
  // What the people continuum draws with, from the scene: its frame and lights, the land's shadow set, and the crew's
  // shared assets. Deck hands are drawn once it is given.
  function setDeckPeople(drawing) {
    if (!drawing || drawing === deckDrawing || !canCompute || destroyed) return deckProgramsAsked;
    deckDrawing = drawing;
    if (drawing.shared) deckShared = drawing.shared;
    crewStationsDirty = true;
    deckProgramsAsked ??= requestDeckCrewPrograms().then((programs) => {
      if (destroyed) return null;
      deckPrograms = programs;
      crewStationsDirty = true;
      return programs;
    }).catch((error) => {
      console.error('[trade-vessels deck crew]', error);
      return null;
    });
    return deckProgramsAsked;
  }

  // A damaged vessel (cannon hit, grounding, a bridge struck) takes a slot of the scene's pose buffer at once, and is
  // posed there by her rest pose and fracture passes from the frame she is struck.
  // The vessel posed in each slot, or null.
  const damagedSlots = [];
  // Each archetype's fracture assets (her shards' table), made the first time one of hers is struck.
  const fractureAssetsByArch = new Map();
  const fractureAssetsOf = (archIndex) => {
    if (!fractureAssetsByArch.has(archIndex)) fractureAssetsByArch.set(archIndex, shipFractureAssets(device, damagedPipes.fracturePipe, drawnFractureOf(archIndex)));
    return fractureAssetsByArch.get(archIndex);
  };
  // The scene laid again over its frame, shadow set and pose buffer as they now are, its records carried across, and
  // every group that reads it made again. The old scene is retired once the queue has done with it.
  function relayScene() {
    const old = scene;
    const oldPartition = shadowPartition;
    scene = makeScene(resources);
    shadowPartition = createShipClusterPartition({ device, scene, clusterClasses: shipClusterClasses, mode: 'shadow', label: 'trade vessel' });
    sceneFrame = bufferOf(resources, 0);
    sceneShadow = bufferOf(resources, 19);
    scene.words.set(old.words);
    scene.send(0, sentIntact);
    scene.setCount(sentIntact);
    retire(() => { oldPartition?.destroy(); old.destroy(); });
    regroup();
    waveBindGroups = makeWaveBindGroups(resources);
  }
  // The pose buffer grown to hold at least `need` slots (doubling, to the fleet's capacity): every run copied across
  // in order behind whatever the queue already holds for it, the scene laid again over it, and each damaged vessel's
  // passes bound to her run in it.
  function growPoses(need) {
    const room = Math.min(fleetCapacity, Math.max(need, slotRoom * 2));
    const old = poses;
    poses = posesOf(room);
    const encoder = device.createCommandEncoder({ label: 'trade vessel poses grown' });
    encoder.copyBufferToBuffer(old, 0, poses, 0, old.size);
    device.queue.submit([encoder.finish()]);
    slotRoom = room;
    relayScene();
    for (const v of vessels) {
      if (!v.damaged) continue;
      bindDamagedPose(v);
      v.damaged.fractureGPU.rebind(poses);
    }
    retire(() => old.destroy());
  }

  // Her rest pose pass's group: her own scarred copy of the assembly posed into her slot's run of the pose buffer, on
  // the frame's clock.
  let visualOverride = null;
  function bindDamagedPose(v) {
    const d = v.damaged;
    if (!d) return;
    d.poseBindGroup = device.createBindGroup({
      layout: damagedPipes.restPosePipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: d.sourceBuffer } },
        { binding: 1, resource: { buffer: poses, offset: d.posedOffset, size: d.posedSize } },
        { binding: 2, resource: { buffer: d.poseUniform } },
        { binding: 3, resource: { buffer: bufferOf(resources, 0) } },
      ],
    });
  }

  function promoteDamagedBoat(v) {
    if (v.damaged || destroyed || !damagedPipes) return;
    // Her own copy of the assembly her body was baked with (the riders name its vertices), to take her scars; and her
    // RIDER header's design scale. On mobile, vertices.bin + shards.bin stream on demand on first hit.
    const drawn = shipData.assemblies[v.archIndex];
    if (!drawn?.vertices) {
      shipData.loadAssembly?.(v.archIndex).catch(() => {});
      return;
    }
    let slot = damagedSlots.indexOf(null);
    if (slot < 0) slot = damagedSlots.length;
    // The fleet is no larger than its slots, and each vessel holds at most one.
    if (slot >= fleetCapacity) throw Error(`trade vessel damaged slot ${slot} past the fleet's ${fleetCapacity}`);
    if (slot >= slotRoom) growPoses(slot + 1);
    damagedSlots[slot] = v;
    const meshCopy = drawn.vertices.slice();
    const sourceBuffer = device.createBuffer({
      label: `trade vessel damaged src ${v.route.id}`,
      size: meshCopy.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(sourceBuffer, 0, meshCopy);
    const scale = archs[v.archIndex].designScale;
    device.queue.writeBuffer(poses, (headersAt + slot * SHIP_RIDER_HEADER + 1) * 16, new Float32Array([scale[0], scale[1], scale[2], 0]));
    const poseUniform = device.createBuffer({
      label: `trade vessel pose uniform ${v.route.id}`,
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const posedOffset = slotsAt + slot * slotBytes, posedSize = drawn.vertexCount * 32;
    const dmgState = {
      // This frame's update has written her uniforms: her run is posed by this frame's encode, before any cut reads it.
      ready: false,
      meshCopy,
      sourceBuffer,
      // Her slot, and her run of the pose buffer (bytes).
      slot,
      posedOffset,
      posedSize,
      hullData: new Float32Array(TV_HULL_FLOOD_WORDS),
      craterData: new Float32Array(HULL_CRATER_LIMIT * 4),
      craterRevision: -1,
      poseUniform,
      poseData: new Float32Array(4),
      poseBindGroup: null,
      fractureGPU: shipFractureGPU(fractureAssetsOf(v.archIndex), { posedBuffer: poses, posedOffset, posedSize }),
      needsRestCopy: true,
      // Her oars or helm moved last frame, so she is posed once more as they come to rest.
      moving: false,
    };
    v.damaged = dmgState;
    bindDamagedPose(v);
  }
  const ensureDamagedSlot = promoteDamagedBoat;
  // An archetype's fracture as its body's vertices fly: its shards, with each baked vertex's.
  const drawnFractures = new Map();
  const drawnFractureOf = (archIndex) => {
    if (!drawnFractures.has(archIndex)) drawnFractures.set(archIndex, Object.freeze({ ...archs[archIndex].fracture, vertexShards: shipData.assemblies[archIndex].vertexShards }));
    return drawnFractures.get(archIndex);
  };

  if (oceanBridge?.oakTex) {
    Promise.resolve(oceanBridge.oakTex).then((tex) => {
      if (!tex || destroyed) return;
      oakView = tex.createView();
      regroup();
    }).catch(() => {});
  }

  let routes = [];
  let vessels = [];
  let boardDay = 0, daysPerSecond = 0, simElapsedSec = 0, hasSimClock = false;
  let worldOffsetX = 0, worldOffsetZ = 0;
  let lastUploadTime = -Infinity;
  let lastOrderTime = -Infinity;
  let orderAccumDt = 0;
  let totalIntact = 0;
  // Once the wave pass has posed the vessels on the GPU, the CPU stops sampling the swell for those it leaves to it.
  let hasEncodedGpuOnce = false;
  let dirtySyncFlag = false;
  let cachedReachesRef = null, cachedReachesLen = -1;
  let cachedPlacesRef = null, cachedPortRef = null, cachedRegionRef = null, cachedBridgesRef = null, cachedHeightsRef = null;
  let lastTrafficFingerprint = '';
  let lastSnapshot = null;
  let lastEnv = { windVec: [8, 0], storm: false, avoidVessels: null };
  const wakeCandPool = Array.from({ length: MAX_TRADE_VESSELS }, () => ({
    dSq: 0,
    desc: { x: 0, z: 0, vx: 0, vz: 0, length: 0, beam: 0, draft: 0, displacement: 0, isRiver: false },
  }));
  const wakeCandActive = [];
  const wakeOutScratch = [];
  // Pre-allocated scratch buffers & caches for zero-GC sparse steps, spatial avoidance, and hot getters.
  const peerTargetsScratch = [];
  const targetVesselsScratch = [];
  const cargoStatesScratch = [];
  const worldFiresScratch = [];
  const makeColScratch = () => ({
    bedY: -12, iw: null, hasInland: false, waterY: 0, waterDepth: 12,
    iwScratch: { wy: 0, hw: 3.5, depth: 1.2, vx: 0, vz: 0, estuaryT: 0, dist: 0 },
  });
  const colMidScratch = makeColScratch();
  const colBowScratch = makeColScratch();
  const colSternScratch = makeColScratch();
  const colTmpAScratch = makeColScratch();
  const colTmpBScratch = makeColScratch();
  const colTmpCScratch = makeColScratch();
  const berthOptsScratch = { dt: 0, elapsedSec: 0, storm: false, avoidVessels: null, worldOffsetX: 0, worldOffsetZ: 0 };
  const autopilotOptsScratch = {
    dt: 0, elapsedSec: 0, windVec: null, storm: false, daysPerSecond: 0,
    worldOffsetX: 0, worldOffsetZ: 0, bedAt: null, riverFlowAt: null,
    avoidTargets: null, peerGrid: null, waterfrontGrid: null, bridges: null, length: 17.5, beam: 4.8, draft: 1.6,
  };
  let berthQueueDirty = true;
  let lastBerthStorm = false;
  let lastBerthAvoidCount = 0;
  let lastBerthAvoidX = NaN;
  let lastBerthAvoidZ = NaN;
  let wasAvoidNearBerths = false;
  let hasHarborBerths = false;
  let berthMinX = Infinity, berthMaxX = -Infinity, berthMinZ = Infinity, berthMaxZ = -Infinity;
  let cachedBedTerrain = null, cachedBedMethod = null, cachedBedHeights = null, cachedBedFn = null;
  let cachedRiverSource = null, cachedRiverMethod = null, cachedRiverFn = null;
  let cachedShelterTerrain = null, cachedShelterMethod = null, cachedShelterFn = null;

  if (sharedCrew) {
    await installSharedCrew(sharedCrew);
  }

  const compatibleArch = (a, b) => a === b || (a <= 1 && b <= 1) || ((a === 2 || a === 3) && (b === 2 || b === 3));

  const freeHydroSlots = Array.from({ length: MAX_TRADE_VESSELS }, (_, i) => MAX_TRADE_VESSELS - 1 - i);
  const allocHydroSlot = () => {
    if (freeHydroSlots.length > 0) return freeHydroSlots.pop();
    const used = new Set(vessels.map((v) => v?.hydroSlot));
    for (let s = 0; s < MAX_TRADE_VESSELS; s++) if (!used.has(s)) return s;
    return MAX_TRADE_VESSELS - 1;
  };
  const freeHydroSlot = (slot) => {
    if (Number.isInteger(slot) && slot >= 0 && slot < MAX_TRADE_VESSELS && !freeHydroSlots.includes(slot)) {
      freeHydroSlots.push(slot);
    }
  };

  function sumCargoUnits(bag) {
    if (!bag || typeof bag !== 'object') return 0;
    let s = 0;
    for (const val of Object.values(bag)) {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) s += n;
    }
    return s;
  }

  function computeVesselHydrostatics(arch, scaleMul, route) {
    const inUnits = sumCargoUnits(route?.cargo);
    const outUnits = sumCargoUnits(route?.load);
    const qtyUnits = Number(route?.qty) > 0 ? Number(route.qty) : 0;
    // Never double-count unloaded inbound `cargo` alongside newly loaded outbound `load`!
    const cargoUnits = route?.phase === 'out'
      ? (outUnits + qtyUnits)
      : route?.phase === 'dock'
        ? (outUnits > 0 ? outUnits : inUnits * 0.45) + qtyUnits
        : (inUnits + qtyUnits);
    const capUnits = Math.max(8, Number(route?.tonnage) > 0 ? Number(route.tonnage) * 0.75 : (arch.unmasted ? 10 : 36));
    const hasBoardManifest = route?.shipId != null;
    const phaseDefaultFill = hasBoardManifest ? 0.05 : (route?.phase === 'dock' ? 0.52 : (route?.phase === 'in' ? 0.82 : 0.68));
    const fill = cargoUnits > 0 ? Math.max(0.05, Math.min(1.0, cargoUnits / capUnits)) : phaseDefaultFill;

    let refL = arch.length;
    let refB = arch.beam;
    let provDays = 16;
    let cargoTonnes = 12;
    if (arch.index === 0 || arch.index === 1) {
      provDays = 18 + 14 * fill;
      cargoTonnes = 14 + 20 * fill;
    } else if (arch.index === 2 || arch.index === 3) {
      provDays = 22 + 16 * fill;
      cargoTonnes = 40 + 34 * fill;
    } else if (arch.index === 4) {
      provDays = 2 + 2 * fill;
      cargoTonnes = 0.35 + 0.55 * fill;
    } else if (arch.index === 5) {
      provDays = 12 + 12 * fill;
      cargoTonnes = 5 + 15 * fill;
    } else {
      refL = 16.2;
      refB = 4.9;
      provDays = 10 + 10 * fill;
      cargoTonnes = 5 + 12 * fill;
    }

    const baseH = boatHydrodynamics(refL, refB, provDays, cargoTonnes, arch.modelId);
    const refToArch = arch.length / Math.max(1, refL);
    const yRatio = arch.designScale[1] / Math.max(0.1, arch.model?.designFrame?.verticalScale || 1);
    const effScale = refToArch * scaleMul;
    const lightDraft = arch.draft * scaleMul;
    let hydroSinkage = Math.max(0, (baseH.sinkage || 0) * yRatio * effScale);
      if (arch.index === 4) {
      // Loaded river barges sit 0.24-0.34 m deep in the river while keeping sole-boards dry
      hydroSinkage = Math.max(0.024 * scaleMul, Math.min(0.042 * scaleMul, hydroSinkage));
      hydroSinkage = Math.min(hydroSinkage, Math.max(0.018, 0.340 - lightDraft));
      hydroSinkage = Math.max(hydroSinkage, Math.max(0.018, 0.245 - lightDraft));
    } else {
      // Loaded ocean ships & harbor barques immerse 0.14-0.46 m deeper at their true waterline
      hydroSinkage = Math.max(0.14, Math.min(0.46, hydroSinkage));
    }
    const loadedDraft = lightDraft + hydroSinkage;
    const loadedFreeboard = Math.max(0.05, arch.freeboard * scaleMul - hydroSinkage);
    const volScale3 = Math.pow(effScale, 3);
    const massKg = Math.max(650, (baseH.mass || 8000) * volScale3);
    const wpArea = Math.max(2.5, (baseH.waterplaneArea || refL * refB * 0.72) * effScale * effScale);
    return {
      fill,
      lightDraft,
      hydroSinkage,
      draft: loadedDraft,
      freeboard: loadedFreeboard,
      massKg,
      hydrodynamics: {
        mass: massKg,
        addedMass: Math.max(80, (baseH.addedMass || massKg * 0.12) * volScale3),
        centreOfGravity: (baseH.centreOfGravity ?? -lightDraft * 0.4) * effScale,
        sinkage: hydroSinkage,
        pitchInertia: Math.max(400, (baseH.pitchInertia || massKg * (refL * refL) / 14) * Math.pow(effScale, 5)),
        rollInertia: Math.max(150, (baseH.rollInertia || massKg * (refB * refB) / 10) * Math.pow(effScale, 5)),
        draft: loadedDraft,
        freeboard: loadedFreeboard,
        waterplaneArea: wpArea,
      },
    };
  }

  function scaledColliderFor(arch, scaleMul) {
    if (Math.abs(scaleMul - 1) < 1e-5) return arch.collider;
    return Object.freeze({
      ...arch.collider,
      frame: Object.freeze({
        ...arch.collider.frame,
        verticalScale: arch.designScale[1] * scaleMul,
      }),
    });
  }

  function destroyVesselDamaged(v) {
    const d = v.damaged;
    if (!d) return;
    if (d.slot >= 0 && damagedSlots[d.slot] === v) damagedSlots[d.slot] = null;
    d.sourceBuffer?.destroy?.();
    d.poseUniform?.destroy?.();
    d.fractureGPU?.destroy?.();
    v.damaged = null;
  }

  function bindLazyVesselMeshProps(boat, getArch, getScale) {
    let cachedKey = '';
    let cachedCol = null;
    Object.defineProperties(boat, {
      collider: {
        configurable: true,
        enumerable: true,
        get() {
          const a = getArch();
          const sc = getScale();
          const k = `${a.index}:${sc}`;
          if (cachedKey !== k) {
            cachedKey = k;
            cachedCol = scaledColliderFor(a, sc);
          }
          return cachedCol;
        },
        set(val) {
          cachedKey = '__override__';
          cachedCol = val;
        },
      },
      partAssembly: {
        configurable: true,
        enumerable: true,
        get() { return getArch().partAssembly; },
        set(val) {
          Object.defineProperty(boat, 'partAssembly', { value: val, writable: true, enumerable: true, configurable: true });
        },
      },
      fracture: {
        configurable: true,
        enumerable: true,
        get() { return getArch().fracture; },
        set(val) {
          Object.defineProperty(boat, 'fracture', { value: val, writable: true, enumerable: true, configurable: true });
        },
      },
    });
  }

  function makeTradeVesselRecord(route) {
    const aIdx = Math.max(0, Math.min(TRADE_VESSEL_ARCHETYPES - 1, route.archetype | 0));
    const arch = archs[aIdx];
    const scaleMul = route.scale || 1;
    const length = arch.length * scaleMul;
    const beam = arch.beam * scaleMul;
    const hydro = computeVesselHydrostatics(arch, scaleMul, route);
    const boat = {
      id: route.id,
      archetype: aIdx,
      modelId: arch.modelId,
      model: arch.model,
      length,
      beam,
      draft: hydro.draft,
      lightDraft: hydro.lightDraft,
      freeboard: hydro.freeboard,
      maxAirDraft: Math.max(0.35, (arch.maxAirDraftMetres ?? 2.15) * scaleMul - hydro.hydroSinkage),
      mass: hydro.massKg,
      hydrodynamics: hydro.hydrodynamics,
      cargoFill: hydro.fill,
      x: 0,
      z: 0,
      heave: 0,
      yaw: 0,
      heading: 0,
      pitch: 0,
      roll: 0,
      aground: false,
      groundingRoll: 0,
      groundingPitch: 0,
      dismastedByBridge: false,
      waterY: 0,
      bedY: -12,
      waterDepth: 12,
      sailFore: arch.index === 1 || arch.index === 3 || arch.index === 4 ? 0 : 1,
      sailMain: arch.index === 1 || arch.index === 3 || arch.index === 4 ? 0 : 1,
      sailMizzen: arch.index === 1 || arch.index === 3 || arch.index === 4 || arch.index === 6 ? 0 : 1,
      showProw: true,
      target: { heave: 0, pitch: 0, roll: 0 },
      damage: null,
    };
    let liveArch = arch;
    let liveScale = scaleMul;
    boat._syncArchScale = (nextArch, nextScale) => { liveArch = nextArch; liveScale = nextScale; };
    bindLazyVesselMeshProps(boat, () => liveArch, () => liveScale);
    boat.damage = createVesselDamageState(boat);

    // Pass 0 elapsed for brand-new voyages (`phase !== 'shuttle'` when `simElapsedSec > 2`) so newly created
    // inbound ships start at `pts[0]` offshore instead of teleporting `vFloor * simElapsedSec` meters into harbors.
    const initElapsed = route.phase === 'shuttle' ? simElapsedSec : 0;
    const s0 = sampleTradeVesselState(route, boardDay, daysPerSecond, initElapsed);
    const ai = createVesselAutopilotState(route, aIdx, s0, simElapsedSec);
    boat.x = ai.x + worldOffsetX;
    boat.z = ai.z + worldOffsetZ;
    boat.vx = ai.vx;
    boat.vz = ai.vz;
    boat.speed = ai.speed;
    boat.heave = ai.y - hydro.hydroSinkage;
    boat.waterY = ai.y;
    boat.target.heave = ai.y;
    boat.yaw = ai.yaw;
    boat.heading = (ai.yaw * 180) / Math.PI;
    const hydroSlot = allocHydroSlot();
    if (vesselHydroStateBuffer && device?.queue?.writeBuffer) {
      // VesselHydroState is 64 bytes (4 x vec4f: pose, vel, horiz, hvel); write full 64-byte record at hydroSlot * 64!
      const initHydro = new Float32Array([
        boat.heave, s0.pitch || 0, s0.roll || 0, 1.0,
        0, 0, 0, 0,
        0, 0, 0, 0,
        0, 0, 0, 0,
      ]);
      device.queue.writeBuffer(vesselHydroStateBuffer, hydroSlot * VESSEL_HYDRO_STATE_BYTES, initHydro);
    }
    return {
      route,
      arch,
      archIndex: aIdx,
      scaleMul,
      spawnedAtSec: simElapsedSec,
      hydroSinkage: hydro.hydroSinkage,
      lightDraft: hydro.lightDraft,
      hydroSlot,
      hydroInitialized: false,
      intactSlot: 0xFFFFFFFF >>> 0,
      boat,
      ai,
      crewSlot: -1,
      lastState: s0,
      lastPoseFurl: -1,
      damaged: null,
    };
  }
  const makeLiveVessel = makeTradeVesselRecord;

  // Recoverable undamaged groundings must NOT lock fleet slots permanently or block route/phase sync.
  const isVesselDamaged = (v) => Boolean(
    (v.boat.damage?.hits ?? 0) > 0
    || (v.boat.damage?.holes?.length ?? 0) > 0
    || (v.boat.damage?.floodingTonnes ?? 0) > 0
    || v.boat.dismastedByBridge
    || v.boat.damage?.sunk
  );
  const isDeepSettledWreck = (v) => Boolean(
    v.boat.damage?.settledWreck && v.boat.heave < (v.boat.target?.heave ?? 0) - 12
  );

  function rebuildVesselsFromRoutes() {
    const cappedRoutes = routes.slice(0, fleetCapacity);
    const prevById = new Map(vessels.map((v) => [v.route.id, v]));
    const orphanReachBarges = vessels.filter((v) => String(v.route.id || '').startsWith('reach:') && !cappedRoutes.some((r) => r.id === v.route.id));
    const kept = new Set();
    const matchedPrev = new Array(cappedRoutes.length).fill(null);

    // Pass 1: Match existing vessels & preserve damaged wrecks BEFORE allocating any new hydroSlots so allocHydroSlot() never wraps to 0.
    for (let ri = 0; ri < cappedRoutes.length; ri++) {
      const route = cappedRoutes[ri];
      let prev = prevById.get(route.id);
      const aIdx = Math.max(0, Math.min(TRADE_VESSEL_ARCHETYPES - 1, route.archetype | 0));
      if (!prev && aIdx === 4 && String(route.id || '').startsWith('riverBoat:') && orphanReachBarges.length > 0 && Array.isArray(route.pts) && route.pts.length >= 2) {
        let bestIdx = -1, bestDist = 260;
        for (let oi = 0; oi < orphanReachBarges.length; oi++) {
          const cand = orphanReachBarges[oi];
          if (kept.has(cand)) continue;
          let minRouteDist = Infinity;
          for (let pi = 0; pi < route.pts.length; pi += Math.max(1, Math.floor(route.pts.length / 16))) {
            const d = Math.hypot(route.pts[pi].x - cand.ai.x, route.pts[pi].z - cand.ai.z);
            if (d < minRouteDist) minRouteDist = d;
          }
          if (minRouteDist < bestDist) { bestDist = minRouteDist; bestIdx = oi; }
        }
        if (bestIdx >= 0) prev = orphanReachBarges[bestIdx];
      }
      if (prev && compatibleArch(prev.archIndex, aIdx) && !kept.has(prev)) {
        prev.retiring = false;
        prev.retireStartedAtSec = NaN;
        kept.add(prev);
        matchedPrev[ri] = prev;
      }
    }

    // Pass 1b: Seamlessly re-adopt unkept undamaged corridor vessels already sailing on the same sea/river corridor
    // when consignment keys rotate, eliminating mid-water disappearing/reappearing pops.
    for (let ri = 0; ri < cappedRoutes.length; ri++) {
      if (matchedPrev[ri]) continue;
      const route = cappedRoutes[ri];
      if (route.phase !== 'caravan' || !Array.isArray(route.pts) || route.pts.length < 2) continue;
      const aIdx = Math.max(0, Math.min(TRADE_VESSEL_ARCHETYPES - 1, route.archetype | 0));
      let bestCand = null, bestDist = route.mode === 'river' ? 180 : 280;
      for (const cand of vessels) {
        if (kept.has(cand) || isVesselDamaged(cand)) continue;
        if (cand.route.mode !== route.mode || !compatibleArch(cand.archIndex, aIdx)) continue;
        if (cand.route.phase !== 'caravan') continue;
        if (route.convoyGroup && cand.route.convoyGroup && cand.route.convoyGroup === route.convoyGroup) {
          bestCand = cand;
          bestDist = 0;
          break;
        }
        const stride = Math.max(1, Math.floor(route.pts.length / 16));
        let minD = Infinity;
        for (let pi = 0; pi < route.pts.length; pi += stride) {
          const d = Math.hypot(route.pts[pi].x - cand.ai.x, route.pts[pi].z - cand.ai.z);
          if (d < minD) minD = d;
        }
        if (minD < bestDist) { bestDist = minD; bestCand = cand; }
      }
      if (bestCand) {
        bestCand.retiring = false;
        bestCand.retireStartedAtSec = NaN;
        kept.add(bestCand);
        matchedPrev[ri] = bestCand;
      }
    }

    const extraDamaged = [];
    for (const oldV of vessels) {
      if (!kept.has(oldV) && isVesselDamaged(oldV) && !isDeepSettledWreck(oldV) && cappedRoutes.length + extraDamaged.length < fleetCapacity) {
        kept.add(oldV);
        extraDamaged.push(oldV);
      }
    }

    // Pass 1c: Never vaporize live underway ships mid-water during live play when a board consignment completes —
    // mark them `retiring` so they finish sailing cleanly toward port/horizon (up to 90 s) before retiring.
    const extraRetiring = [];
    if (simElapsedSec > 1.0) {
      for (const oldV of vessels) {
        if (kept.has(oldV)) continue;
        if (cappedRoutes.length + extraDamaged.length + extraRetiring.length >= fleetCapacity) break;
        const rid = String(oldV.route?.id ?? '');
        if (rid.startsWith('roadstead:') || rid.startsWith('harbor:') || rid.startsWith('reach:')) continue;
        if ((simElapsedSec - (oldV.spawnedAtSec ?? 0)) <= 0.5) continue;
        const st = oldV.ai?.state;
        if (st === 'sunk' || st === 'docked' || st === 'anchored' || oldV.ai?.arrivedLeg || oldV.ai?.outboundDone) continue;
        const started = Number.isFinite(oldV.retireStartedAtSec) ? oldV.retireStartedAtSec : simElapsedSec;
        if (simElapsedSec - started > 90) continue;
        oldV.retiring = true;
        oldV.retireStartedAtSec = started;
        kept.add(oldV);
        extraRetiring.push(oldV);
      }
    }

    // Free all unkept hydroSlots upfront before `makeLiveVessel` allocates any new slot.
    for (const oldV of vessels) {
      if (!kept.has(oldV)) {
        freeHydroSlot(oldV.hydroSlot);
        destroyVesselDamaged(oldV);
      }
    }

    // Pass 2: Update matched vessels in place and spawn new vessels into freed hydroSlots,
    // guaranteeing non-overlapping initial positions against all existing ships and the player.
    const takenSpawns = [];
    if (Array.isArray(lastEnv?.avoidVessels)) {
      for (const b of lastEnv.avoidVessels) {
        if (b && Number.isFinite(b.x) && Number.isFinite(b.z)) {
          takenSpawns.push({ x: b.x - worldOffsetX, z: b.z - worldOffsetZ, length: b.length || 20, river: false });
        }
      }
    }
    for (const prev of matchedPrev) {
      if (prev) takenSpawns.push({ x: prev.ai.x, z: prev.ai.z, length: prev.boat.length || 18, river: prev.route.mode === 'river' });
    }
    for (const oldV of extraDamaged) {
      takenSpawns.push({ x: oldV.ai.x, z: oldV.ai.z, length: oldV.boat.length || 18, river: oldV.route.mode === 'river' });
    }
    for (const oldV of extraRetiring) {
      takenSpawns.push({ x: oldV.ai.x, z: oldV.ai.z, length: oldV.boat.length || 18, river: oldV.route.mode === 'river' });
    }
    const spawnBedAt = makeBedSampler(lastContext?.terrain ?? null);
    const spawnPort = lastContext?.terrain?.port ?? lastContext?.port ?? null;
    const spawnReg = lastContext?.region ?? lastContext?.terrain?.baseRegion ?? null;
    const spawnWfGrid = buildWaterfrontObstacleGrid(
      extractPortWaterfront(spawnPort),
      Number(spawnReg?.x ?? 0),
      Number(spawnReg?.z ?? 0),
      worldOffsetX,
      worldOffsetZ,
    );
    const minSepToTaken = (x, z) => {
      let best = Infinity;
      for (let i = 0; i < takenSpawns.length; i++) {
        const o = takenSpawns[i];
        const d = Math.hypot(x - o.x, z - o.z);
        if (d < best) best = d;
      }
      return best;
    };
    const isSpawnClear = (x, z, len, isRiver) => {
      if (!isRiver && spawnWfGrid && spawnWfGrid.count > 0) {
        if (queryWaterfrontObstacle(spawnWfGrid, x, z, Math.max(4.5, len * 0.28), tvWaterfrontScratch).hit) {
          return false;
        }
      }
      for (let i = 0; i < takenSpawns.length; i++) {
        const o = takenSpawns[i];
        const minSep = isRiver
          ? Math.max(26, (len + o.length) * 1.15)
          : Math.max(40, (len + o.length) * 1.15);
        if (Math.hypot(x - o.x, z - o.z) < minSep) return false;
      }
      return true;
    };

    const nextVessels = cappedRoutes.map((route, ri) => {
      const prev = matchedPrev[ri];
      const aIdx = Math.max(0, Math.min(TRADE_VESSEL_ARCHETYPES - 1, route.archetype | 0));
      if (prev) {
        if (!isVesselDamaged(prev)) {
          if (prev.archIndex !== aIdx && route.phase !== 'dock' && (prev.archIndex === 1 || prev.archIndex === 3)) {
            const upIdx = prev.archIndex === 1 ? 0 : 2;
            const nextArch = archs[upIdx];
            prev.archIndex = upIdx;
            prev.arch = nextArch;
            prev.boat.archetype = upIdx;
            prev.boat.model = nextArch.model;
            prev.boat._syncArchScale?.(nextArch, prev.scaleMul);
          }
          const prevPhase = prev.route.phase;
          const ai = prev.ai;
          if (prevPhase !== route.phase) {
            if (route.phase === 'dock') {
              ai.dockTarget = route.berth ? { ...route.berth } : (ai.dockTarget || null);
              ai.berthKey = route.berth?.key ?? ai.berthKey ?? null;
              if (ai.state !== 'docked' && ai.state !== 'docking') ai.state = ai.dockTarget ? 'approaching' : 'waiting_berth';
            } else if (route.phase === 'out') {
              ai.state = 'departing';
              ai.dirSign = -1;
            } else if (route.phase === 'in') {
              if (ai.state !== 'approaching' && ai.state !== 'docking' && ai.state !== 'waiting_berth') {
                ai.state = 'inbound';
                ai.dirSign = 1;
              }
            }
          }
          if (route.berth && route.phase === 'dock') {
            // Never yank an already-moored, docking, or anchored roadstead ship sideways when board sync shifts berths!
            const keepCurrentBerth = (ai.state === 'docked' || ai.state === 'docking' || ai.state === 'anchored')
              && ai.dockTarget
              && Math.hypot((ai.dockTarget.x ?? 0) - route.berth.x, (ai.dockTarget.z ?? 0) - route.berth.z) > (ai.state === 'anchored' ? 4 : 12);
            if (!keepCurrentBerth) {
              ai.dockTarget = { ...route.berth };
              ai.berthKey = route.berth.key ?? ai.berthKey;
            }
          }
          // Never teleport an active matched river/sea vessel when board sync reverses or reassigns `route.pts`:
          // re-project `ai.routeS` & `ai.wpIndex` onto the new polyline if nearby, or retain the live polyline until finished.
          let nextRoute = route;
          if (Array.isArray(route.pts) && route.pts.length >= 2 && Array.isArray(prev.route?.pts) && prev.route.pts.length >= 2) {
            let bestIdx = 0, bestDistSq = Infinity;
            for (let pi = 0; pi < route.pts.length; pi++) {
              const p = route.pts[pi];
              const dSq = (p.x - ai.x) * (p.x - ai.x) + (p.z - ai.z) * (p.z - ai.z);
              if (dSq < bestDistSq) { bestDistSq = dSq; bestIdx = pi; }
            }
            const bestDist = Math.sqrt(bestDistSq);
            if (route.mode === 'river') {
              if (bestDist <= 65) {
                ai.routeS = route.pts[bestIdx].acc ?? 0;
                ai.wpIndex = Math.max(0, Math.min(route.pts.length - 1, bestIdx));
              } else {
                // New route is on a different reach (>65 m away): keep current physical reach geometry so barge never teleports!
                nextRoute = { ...route, pts: prev.route.pts, totalLen: prev.route.totalLen };
              }
            } else if (bestDist <= 220) {
              ai.wpIndex = Math.max(0, Math.min(route.pts.length - 1, bestIdx));
            }
          }
          prev.route = nextRoute;
          prev.boat.id = nextRoute.id;
          prev.scaleMul = route.scale || 1;
          prev.boat.length = prev.arch.length * prev.scaleMul;
          prev.boat.beam = prev.arch.beam * prev.scaleMul;
          prev.boat._syncArchScale?.(prev.arch, prev.scaleMul);
          const hydro = computeVesselHydrostatics(prev.arch, prev.scaleMul, route);
          prev.hydroSinkage = hydro.hydroSinkage;
          prev.lightDraft = hydro.lightDraft;
          prev.boat.draft = hydro.draft;
          prev.boat.lightDraft = hydro.lightDraft;
          prev.boat.freeboard = hydro.freeboard;
          prev.boat.mass = hydro.massKg;
          prev.boat.hydrodynamics = hydro.hydrodynamics;
          prev.boat.maxAirDraft = Math.max(0.35, (prev.arch.maxAirDraftMetres ?? 2.15) * prev.scaleMul - hydro.hydroSinkage);
        }
        return prev;
      }
      const fresh = makeLiveVessel(route);
      const isRiver = route.mode === 'river';
      const len = fresh.boat.length || 18;
      if (!isSpawnClear(fresh.ai.x, fresh.ai.z, len, isRiver)) {
        let resolved = false;
        let displacedToWaiting = false;
        const origSpawnX = fresh.ai.x, origSpawnZ = fresh.ai.z;
        // 1. Docked/anchored ship: try another free dock berth before entering the offshore waiting queue.
        if (fresh.ai.state === 'docked' || fresh.ai.state === 'anchored') {
          for (const b of route.portBerths ?? []) {
            if (isSpawnClear(b.x, b.z, len, false)) {
              fresh.ai.x = b.x;
              fresh.ai.z = b.z;
              fresh.ai.yaw = b.rot || fresh.ai.yaw;
              fresh.ai.dockTarget = { ...b };
              fresh.ai.berthKey = b.key ?? null;
              resolved = true;
              break;
            }
          }
          if (!resolved && fresh.ai.state === 'docked') {
            fresh.ai.state = 'waiting_berth';
            fresh.ai.dockTarget = null;
            fresh.ai.berthKey = null;
            fresh.ai.queueEnteredAt = simElapsedSec;
            displacedToWaiting = true;
          }
        }
        // 2. Route-following ship: stagger along the route polyline until clear of all existing ships.
        if (!resolved && Array.isArray(route.pts) && route.pts.length >= 2 && route.totalLen > 20) {
          const totalLen = route.totalLen;
          const margin = isRiver ? Math.min(3.0, totalLen * 0.05) : 0;
          const spanSafe = Math.max(1, totalLen - margin * 2);
          const rawBaseDist = Number.isFinite(fresh.lastState?.dist) ? fresh.lastState.dist : 0;
          const baseDist = Math.max(margin, Math.min(totalLen - margin, ((rawBaseDist % totalLen) + totalLen) % totalLen));
          const stepM = isRiver ? Math.max(32, len * 2.3) : Math.max(52, len * 2.4);
          const maxTries = isRiver
            ? Math.max(24, Math.ceil(spanSafe / stepM) + 2)
            : Math.min(18, Math.ceil(totalLen / stepM) + 2);
          let bestFallback = null;
          let bestFallbackSep = -1;
          for (let k = 1; k <= maxTries && !resolved; k++) {
            for (const dir of [-1, 1]) {
              const candDist = isRiver
                ? (margin + ((((baseDist - margin) + dir * k * stepM) % spanSafe) + spanSafe) % spanSafe)
                : Math.max(0, Math.min(totalLen, baseDist + dir * k * stepM));
              const sCand = sampleTradeVesselState(route, boardDay, daysPerSecond, 0, candDist);
              if (isSpawnClear(sCand.x, sCand.z, len, isRiver)) {
                fresh.ai.x = sCand.x;
                fresh.ai.y = sCand.y;
                fresh.ai.z = sCand.z;
                fresh.ai.yaw = sCand.yaw;
                if (isRiver) {
                  fresh.ai.routeS = candDist;
                  fresh.ai.dirSign = 1;
                }
                fresh.lastState = sCand;
                resolved = true;
                break;
              }
              if (isRiver) {
                const sep = minSepToTaken(sCand.x, sCand.z);
                if (sep > bestFallbackSep) {
                  bestFallbackSep = sep;
                  bestFallback = { sCand, candDist };
                }
              }
            }
          }
          // Even on a heavily saturated short reach, pick the maximally-separated slot instead of stacking at 0.00 m.
          if (!resolved && isRiver && bestFallback && bestFallbackSep > minSepToTaken(fresh.ai.x, fresh.ai.z)) {
            const { sCand, candDist } = bestFallback;
            fresh.ai.x = sCand.x;
            fresh.ai.y = sCand.y;
            fresh.ai.z = sCand.z;
            fresh.ai.yaw = sCand.yaw;
            fresh.ai.routeS = candDist;
            fresh.ai.dirSign = 1;
            fresh.lastState = sCand;
            resolved = true;
          }
        }
        // 3. Fallback: radial deep-water offset clear of every other ship and waterfront masonry.
        if (!resolved && !isRiver) {
          const bx = fresh.ai.x, bz = fresh.ai.z;
          const minBed = -(fresh.boat.draft + 1.0);
          for (const rad of [55, 95, 145, 200]) {
            for (let a = 0; a < 12 && !resolved; a++) {
              const ang = (a / 12) * Math.PI * 2 + ri * 0.43;
              const cx = bx + Math.cos(ang) * rad;
              const cz = bz + Math.sin(ang) * rad;
              const okDepth = !spawnBedAt || spawnBedAt(cx + worldOffsetX, cz + worldOffsetZ) <= minBed;
              if (okDepth && isSpawnClear(cx, cz, len, false)) {
                fresh.ai.x = cx;
                fresh.ai.z = cz;
                resolved = true;
              }
            }
          }
        }
        // Align newly displaced `waiting_berth` ships to their initial course with proper underway speed & canvas
        // (never spawning them at speed = 0, sailSet = 0.05 facing a quay to spin in place).
        if (displacedToWaiting && fresh.ai.state === 'waiting_berth') {
          if (fresh.archIndex === 1 || fresh.archIndex === 3) {
            const upIdx = fresh.archIndex === 1 ? 0 : 2;
            const nextArch = archs[upIdx];
            fresh.archIndex = upIdx;
            fresh.arch = nextArch;
            fresh.boat.archetype = upIdx;
            fresh.boat.model = nextArch.model;
            fresh.boat._syncArchScale?.(nextArch, fresh.scaleMul);
          }
          let courseDx = fresh.ai.x - origSpawnX;
          let courseDz = fresh.ai.z - origSpawnZ;
          if (Array.isArray(route.pts) && route.pts.length >= 2) {
            const last = route.pts[route.pts.length - 1];
            const prev = route.pts[route.pts.length - 2];
            const inDx = prev.x - last.x, inDz = prev.z - last.z;
            const inL = Math.hypot(inDx, inDz) || 1;
            const waitX = last.x + (inDx / inL) * 115;
            const waitZ = last.z + (inDz / inL) * 115;
            const wdx = waitX - fresh.ai.x, wdz = waitZ - fresh.ai.z;
            if (Math.hypot(wdx, wdz) > 6) {
              courseDx = wdx;
              courseDz = wdz;
            }
          }
          if (Math.hypot(courseDx, courseDz) > 1e-2) {
            fresh.ai.yaw = Math.atan2(courseDx, -courseDz);
          }
          const initSpd = 1.1;
          fresh.ai.speed = initSpd;
          fresh.ai.vx = Math.sin(fresh.ai.yaw) * initSpd;
          fresh.ai.vz = -Math.cos(fresh.ai.yaw) * initSpd;
          fresh.ai.sailSet = 0.26;
          fresh.ai.motion = initSpd / 2.25;
          fresh.ai.yawRate = 0;
          fresh.ai.rudder = 0;
        }
        fresh.boat.x = fresh.ai.x + worldOffsetX;
        fresh.boat.z = fresh.ai.z + worldOffsetZ;
        fresh.boat.vx = fresh.ai.vx;
        fresh.boat.vz = fresh.ai.vz;
        fresh.boat.speed = fresh.ai.speed;
        fresh.boat.yaw = fresh.ai.yaw;
        fresh.boat.heading = (fresh.ai.yaw * 180) / Math.PI;
      }
      takenSpawns.push({ x: fresh.ai.x, z: fresh.ai.z, length: len, river: isRiver });
      return fresh;
    });
    for (const oldV of extraDamaged) nextVessels.push(oldV);
    for (const oldV of extraRetiring) nextVessels.push(oldV);
    vessels = nextVessels;
    // Refresh harbor berth bounding box once per traffic rebuild for O(1) event-driven berth-queue gating.
    berthMinX = Infinity; berthMaxX = -Infinity; berthMinZ = Infinity; berthMaxZ = -Infinity;
    for (let vi = 0; vi < vessels.length; vi++) {
      const r = vessels[vi]?.route;
      if (!r || r.mode === 'river') continue;
      const pbs = r.portBerths;
      if (Array.isArray(pbs)) {
        for (let bi = 0; bi < pbs.length; bi++) {
          const b = pbs[bi];
          if (b && Number.isFinite(b.x) && Number.isFinite(b.z)) {
            if (b.x < berthMinX) berthMinX = b.x;
            if (b.x > berthMaxX) berthMaxX = b.x;
            if (b.z < berthMinZ) berthMinZ = b.z;
            if (b.z > berthMaxZ) berthMaxZ = b.z;
          }
        }
      }
      const rid = r.id;
      const isRoadstead = typeof rid === 'string' && rid.startsWith('roadstead:');
      if (!isRoadstead && r.berth && Number.isFinite(r.berth.x) && Number.isFinite(r.berth.z)) {
        if (r.berth.x < berthMinX) berthMinX = r.berth.x;
        if (r.berth.x > berthMaxX) berthMaxX = r.berth.x;
        if (r.berth.z < berthMinZ) berthMinZ = r.berth.z;
        if (r.berth.z > berthMaxZ) berthMaxZ = r.berth.z;
      }
    }
    hasHarborBerths = berthMinX <= berthMaxX && berthMinZ <= berthMaxZ;
    berthQueueDirty = true;
    crewStationsDirty = true;
    updateAllVessels(0, simElapsedSec, lastContext?.terrain ?? null, true, lastEnv);
  }

  function makeBedSampler(terrain) {
    if (typeof terrain?.height === 'function') {
      if (cachedBedTerrain === terrain && cachedBedMethod === terrain.height) return cachedBedFn;
      cachedBedTerrain = terrain;
      cachedBedMethod = terrain.height;
      cachedBedHeights = null;
      cachedBedFn = (wx, wz) => terrain.height(wx, wz);
      return cachedBedFn;
    }
    if (typeof terrain?.groundSample === 'function') {
      if (cachedBedTerrain === terrain && cachedBedMethod === terrain.groundSample) return cachedBedFn;
      cachedBedTerrain = terrain;
      cachedBedMethod = terrain.groundSample;
      cachedBedHeights = null;
      cachedBedFn = (wx, wz) => terrain.groundSample(wx, wz);
      return cachedBedFn;
    }
    if (lastContext?.heights && lastContext?.region) {
      if (cachedBedTerrain === null && cachedBedMethod === null && cachedBedHeights === lastContext.heights) return cachedBedFn;
      const reg = lastContext.region.size ? lastContext.region : { ...lastContext.region, size: Math.round(Math.sqrt(lastContext.heights.length)) };
      const h = lastContext.heights;
      cachedBedTerrain = null;
      cachedBedMethod = null;
      cachedBedHeights = h;
      cachedBedFn = (wx, wz) => terrainSurfaceSample(h, wx - worldOffsetX, wz - worldOffsetZ, reg);
      return cachedBedFn;
    }
    return null;
  }

  function sampleOceanSwellElevation(wx, wz, elapsedSec, windVec, stormFlag, waveProbeFn) {
    if (typeof waveProbeFn === 'function') {
      const p = waveProbeFn(wx, wz, elapsedSec);
      if (typeof p === 'number' && Number.isFinite(p)) return p;
      if (p && typeof p === 'object') {
        const y = p.y ?? p.heave ?? p.height;
        if (Number.isFinite(y)) return y;
      }
    }
    const wvx = windVec?.[0] ?? 8;
    const wvz = windVec?.[1] ?? 0;
    const wSpd = Math.hypot(wvx, wvz);
    const ux = wSpd > 1e-3 ? wvx / wSpd : 1;
    const uz = wSpd > 1e-3 ? wvz / wSpd : 0;
    const sx = ux * 0.82 - uz * 0.57;
    const sz = uz * 0.82 + ux * 0.57;
    const cx = ux * 0.64 + uz * 0.77;
    const cz = uz * 0.64 - ux * 0.77;
    const hs = Math.min(1.55, 0.07 + wSpd * wSpd * 0.0048) * (stormFlag ? 1.42 : 1.0);
    // Dispersive deep-water gravity wave superposition (omega^2 = g * k)
    const k1 = 0.052, w1 = Math.sqrt(9.81 * k1);
    const k2 = 0.094, w2 = Math.sqrt(9.81 * k2);
    const k3 = 0.165, w3 = Math.sqrt(9.81 * k3);
    return hs * (
      0.56 * Math.sin((wx * ux + wz * uz) * k1 - elapsedSec * w1)
      + 0.29 * Math.sin((wx * sx + wz * sz) * k2 - elapsedSec * w2 + 1.37)
      + 0.15 * Math.sin((wx * cx + wz * cz) * k3 - elapsedSec * w3 + 2.81)
    );
  }

  function hasInteractiveOrDamagedVessel(list, avoidList) {
    const px = avoidList?.[0]?.x, pz = avoidList?.[0]?.z;
    const hasPlayer = Number.isFinite(px) && Number.isFinite(pz);
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      if (!v) continue;
      if ((v.boat?.damage?.hits ?? 0) > 0 || v.damaged?.ready) return true;
      if (hasPlayer) {
        const dx = (v.ai.x + worldOffsetX) - px, dz = (v.ai.z + worldOffsetZ) - pz;
        if (dx * dx + dz * dz < 140 * 140) return true;
      }
    }
    return false;
  }

  function updateAllVessels(dt, elapsedSec, terrain = null, forceUpload = false, env = lastEnv) {
    if (!vessels.length) {
      totalIntact = 0;
      sentIntact = 0;
      activeCrewVessels = 0;
      activeWaveVesselCount = 0;
      activeDeckSoulCount = 0;
      lastOrderTime = -Infinity;
      orderAccumDt = 0;
      deckConfigU32[0] = 0;
      device.queue.writeBuffer(crewConfigBuffer, 0, deckConfigU32, 0, 4);
      waveParamsU32[0] = 0;
      device.queue.writeBuffer(waveParamsBuffer, 0, waveParamsU32, 0, 4);
      crewEncoded = false;
      return;
    }
    const off = terrain?.getWorldOffset?.() ?? lastContext?.worldOffset ?? null;
    if (off && Number.isFinite(off.x) && Number.isFinite(off.z)) {
      if (off.x !== worldOffsetX || off.z !== worldOffsetZ) {
        lastOrderTime = -Infinity;
        worldOffsetX = off.x;
        worldOffsetZ = off.z;
        // Re-sync live world coordinates immediately so peerGrid never sees 1-step stale OLD_worldOffset hulls!
        for (let i = 0; i < vessels.length; i++) {
          vessels[i].boat.x = vessels[i].ai.x + worldOffsetX;
          vessels[i].boat.z = vessels[i].ai.z + worldOffsetZ;
        }
      }
    }

    const clampedDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.25, dt) : 0;
    orderAccumDt += clampedDt;
    const windVec = env?.windVec ?? [8, 0];
    const stormFlag = Boolean(env?.storm);

    // Intact cruising trade vessels advance continuously in GPU compute (TRADE_VESSEL_WAVE_WGSL);
    // JavaScript only steps sparse AI/berth/separation orders (~5 Hz, or live for nearby/damaged ships).
    const needSparseOrder = forceUpload
      || lastOrderTime === -Infinity
      || crewStationsDirty
      || orderAccumDt >= 0.20
      || activeWaveVesselCount === 0
      || hasInteractiveOrDamagedVessel(vessels, env?.avoidVessels);
    if (!needSparseOrder) {
      waveParamsU32[0] = activeWaveVesselCount;
      waveParamsU32[1] = MAX_TRADE_VESSELS;
      waveParamsU32[2] = oceanBridge?.dispView ? 1 : 0;
      waveParamsU32[3] = 0;
      waveParamsF32[0] = Math.max(0, Math.min(0.05, clampedDt));
      waveParamsF32[1] = Number.isFinite(elapsedSec) ? elapsedSec : 0;
      waveParamsF32[2] = (windVec?.[0] ?? 8) * (stormFlag ? 1.25 : 1.0);
      waveParamsF32[3] = (windVec?.[1] ?? 0) * (stormFlag ? 1.25 : 1.0);
      waveParamsExtraF32[0] = Math.max(0, Math.min(0.5, elapsedSec - lastOrderTime));
      device.queue.writeBuffer(waveParamsBuffer, 0, waveParamsBuf);
      crewEncoded = false;
      return;
    }
    const simDt = lastOrderTime === -Infinity ? clampedDt : Math.min(0.5, orderAccumDt);
    orderAccumDt = 0;
    lastOrderTime = elapsedSec;

    const bedAt = makeBedSampler(terrain);
    let riverFlowAt = null;
    if (typeof terrain?.inlandWaterAt === 'function') {
      if (cachedRiverSource === terrain && cachedRiverMethod === terrain.inlandWaterAt) {
        riverFlowAt = cachedRiverFn;
      } else {
        cachedRiverSource = terrain;
        cachedRiverMethod = terrain.inlandWaterAt;
        cachedRiverFn = (wx, wz) => terrain.inlandWaterAt(wx, wz);
        riverFlowAt = cachedRiverFn;
      }
    } else if (typeof lastContext?.inlandWaterAt === 'function') {
      if (cachedRiverSource === lastContext && cachedRiverMethod === lastContext.inlandWaterAt) {
        riverFlowAt = cachedRiverFn;
      } else {
        cachedRiverSource = lastContext;
        cachedRiverMethod = lastContext.inlandWaterAt;
        cachedRiverFn = (wx, wz) => lastContext.inlandWaterAt(wx, wz);
        riverFlowAt = cachedRiverFn;
      }
    } else if (contextRiverAt) {
      // `contextRiverAt` indexes land-local reaches, so subtract current `worldOffset` on world-space queries.
      if (cachedRiverSource !== contextRiverAt || cachedRiverMethod !== contextRiverAt) {
        cachedRiverSource = contextRiverAt;
        cachedRiverMethod = contextRiverAt;
        cachedRiverFn = (wx, wz, out) => contextRiverAt(wx - worldOffsetX, wz - worldOffsetZ, out);
        cachedRiverFn._acceptsOut = Boolean(contextRiverAt._acceptsOut);
      }
      riverFlowAt = cachedRiverFn;
    }
    const riverFlowAcceptsOut = Boolean(riverFlowAt && riverFlowAt._acceptsOut);
    const hasTerrainProbe = Boolean(bedAt || riverFlowAt);
    const waveProbeFn = terrain?.waveProbe ?? oceanBridge?.waveProbe ?? terrain?.sampleWave ?? null;
    let waveShelterFn = null;
    if (typeof terrain?.waveShelter === 'function') {
      if (cachedShelterTerrain === terrain && cachedShelterMethod === terrain.waveShelter) {
        waveShelterFn = cachedShelterFn;
      } else {
        cachedShelterTerrain = terrain;
        cachedShelterMethod = terrain.waveShelter;
        cachedShelterFn = terrain.waveShelter.bind(terrain);
        waveShelterFn = cachedShelterFn;
      }
    }
    const activeBridges = terrain?.bridges ?? lastContext?.bridges ?? null;

    // `terrain.region` ALREADY includes worldOffset (`js/terrain.js:3021`); always base `nearCx/Cz` on `baseRegion` to avoid double-shifting!
    const nearReg = terrain?.baseRegion ?? lastContext?.region ?? terrain?.region ?? null;
    const nearHalfSpan = Number.isFinite(nearReg?.span) ? nearReg.span * 0.498 : Infinity;
    const nearRegAlreadyShifted = Boolean(!terrain?.baseRegion && terrain?.region && nearReg === terrain.region);
    const nearCx = Number(nearReg?.x ?? 0) + (nearRegAlreadyShifted ? 0 : worldOffsetX);
    const nearCz = Number(nearReg?.z ?? 0) + (nearRegAlreadyShifted ? 0 : worldOffsetZ);

    const sampleColumnInto = (out, qx, qz, riverFallbackY, minRiverDepth) => {
      const rawBed = bedAt ? bedAt(qx, qz) : -12;
      const bY = Number.isFinite(rawBed) ? rawBed : -12;
      const inNear = !nearReg || (Math.abs(qx - nearCx) <= nearHalfSpan && Math.abs(qz - nearCz) <= nearHalfSpan);
      const iw = (inNear && riverFlowAt)
        ? (riverFlowAcceptsOut ? riverFlowAt(qx, qz, out.iwScratch) : riverFlowAt(qx, qz))
        : null;
      const iwDepth = Number.isFinite(iw?.depth) ? iw.depth : 0;
      const hwMargin = riverFallbackY !== null ? 1.15 : 0.92;
      const hasInland = Boolean(
        iw
        && Number.isFinite(iw.wy)
        && (!Number.isFinite(iw.dist) || !Number.isFinite(iw.hw) || iw.dist <= iw.hw * hwMargin)
        && (iwDepth > 0.04 || iw.wy > bY + 0.02)
      );
      if (riverFallbackY !== null) {
        if (hasInland) {
          const carvedBed = iwDepth > 0.04 ? (iw.wy - iwDepth) : (iw.wy - Math.max(0.45, minRiverDepth * 0.55));
          const effBed = Math.min(bY, carvedBed);
          out.bedY = effBed;
          out.iw = iw;
          out.hasInland = true;
          out.waterY = iw.wy;
          out.waterDepth = iw.wy - effBed;
          return out;
        }
        // Only fall back to sea level (y = 0) in tidal estuaries (riverFallbackY <= 1.5 m), NEVER plunge upland
        // river barges (y = +10..+80 m) down to y = 0 or -999 when they skirt a river bend or region edge!
        if (bY < 0.25 && (!Number.isFinite(riverFallbackY) || riverFallbackY <= 1.5)) {
          const effBed = Math.min(bY, -Math.max(0.55, minRiverDepth * 0.6));
          out.bedY = effBed;
          out.iw = null;
          out.hasInland = false;
          out.waterY = 0;
          out.waterDepth = -effBed;
          return out;
        }
        const wY = Number.isFinite(riverFallbackY) ? riverFallbackY : Math.max(0, bY);
        const effBed = !riverFlowAt
          ? (bedAt ? bY : (wY - Math.max(0.8, minRiverDepth)))
          : Math.min(bY, wY - 0.15);
        out.bedY = effBed;
        out.iw = null;
        out.hasInland = !riverFlowAt;
        out.waterY = wY;
        out.waterDepth = !riverFlowAt ? (wY - effBed) : Math.max(0.15, Math.min(minRiverDepth * 0.65, wY - effBed));
        return out;
      }
      const wY = hasInland ? iw.wy : (bY < 0.2 ? 0 : -999);
      const effBed = hasInland ? Math.min(bY, iw.wy - Math.max(0.05, iwDepth)) : bY;
      out.bedY = effBed;
      out.iw = iw;
      out.hasInland = hasInland;
      out.waterY = wY;
      out.waterDepth = wY - effBed;
      return out;
    };

    const avoidList = Array.isArray(env?.avoidVessels) ? env.avoidVessels : null;
    peerTargetsScratch.length = 0;
    if (avoidList) {
      for (let i = 0; i < avoidList.length; i++) {
        const b = avoidList[i];
        if (b) peerTargetsScratch.push(b);
      }
    }
    for (let i = 0; i < vessels.length; i++) peerTargetsScratch.push(vessels[i].boat);

    totalIntact = 0;
    const swellDirRad = Number.isFinite(env?.swellDir) ? env.swellDir : Math.atan2(windVec?.[1] ?? 0, windVec?.[0] ?? 8);

    // Event-driven harbor dock reservation & FIFO queue assignment: only runs on arrival/departure/state/storm/berth-proximity changes.
    let needBerthAssign = berthQueueDirty || stormFlag !== lastBerthStorm;
    const avoidCount = avoidList ? avoidList.length : 0;
    let avoidNearBerthsNow = false;
    let avoidLeadX = 0, avoidLeadZ = 0, avoidLeadN = 0;
    if (hasHarborBerths && avoidCount > 0) {
      for (let i = 0; i < avoidCount; i++) {
        const ext = avoidList[i];
        if (!ext || !Number.isFinite(ext.x) || !Number.isFinite(ext.z)) continue;
        const lx = ext.x - worldOffsetX, lz = ext.z - worldOffsetZ;
        if (lx >= berthMinX - 50 && lx <= berthMaxX + 50 && lz >= berthMinZ - 50 && lz <= berthMaxZ + 50) {
          avoidNearBerthsNow = true;
          avoidLeadX += lx;
          avoidLeadZ += lz;
          avoidLeadN++;
        }
      }
    }
    avoidLeadX = avoidLeadN > 0 ? avoidLeadX / avoidLeadN : NaN;
    avoidLeadZ = avoidLeadN > 0 ? avoidLeadZ / avoidLeadN : NaN;
    if (!needBerthAssign && hasHarborBerths) {
      if (avoidCount !== lastBerthAvoidCount) {
        needBerthAssign = true;
      } else if (avoidNearBerthsNow || wasAvoidNearBerths) {
        const movedSq = Number.isFinite(avoidLeadX) && Number.isFinite(lastBerthAvoidX)
          ? ((avoidLeadX - lastBerthAvoidX) * (avoidLeadX - lastBerthAvoidX) + (avoidLeadZ - lastBerthAvoidZ) * (avoidLeadZ - lastBerthAvoidZ))
          : Infinity;
        if (movedSq >= 16 || avoidNearBerthsNow !== wasAvoidNearBerths) needBerthAssign = true;
      }
    }
    if (!needBerthAssign && hasHarborBerths) {
      for (let vi = 0; vi < vessels.length; vi++) {
        const v = vessels[vi];
        const ai = v?.ai;
        if (!ai || !v.route || v.route.mode === 'river') continue;
        const st = ai.state;
        if (st !== v._lastBerthState) { needBerthAssign = true; break; }
        if (v.boat?.damage?.sunk) continue;
        if (st === 'inbound') {
          const pts = v.route.pts;
          if (pts && pts.length >= 2 && ai.wpIndex >= Math.max(0, pts.length - 2)) {
            const last = pts[pts.length - 1];
            const dx = last.x - ai.x, dz = last.z - ai.z;
            if (dx * dx + dz * dz < 145 * 145) { needBerthAssign = true; break; }
          }
        } else if (st === 'departing' && ai.berthKey) {
          const bt = ai.dockTarget;
          if (!bt) { needBerthAssign = true; break; }
          const dx = ai.x - bt.x, dz = ai.z - bt.z;
          if (dx * dx + dz * dz >= 46 * 46) { needBerthAssign = true; break; }
        }
      }
    }
    if (needBerthAssign) {
      berthOptsScratch.dt = simDt;
      berthOptsScratch.elapsedSec = elapsedSec;
      berthOptsScratch.storm = stormFlag;
      berthOptsScratch.avoidVessels = avoidList;
      berthOptsScratch.worldOffsetX = worldOffsetX;
      berthOptsScratch.worldOffsetZ = worldOffsetZ;
      assignHarborBerthsAndQueue(vessels, berthOptsScratch);
      berthQueueDirty = false;
      lastBerthStorm = stormFlag;
      lastBerthAvoidCount = avoidCount;
      lastBerthAvoidX = avoidLeadX;
      lastBerthAvoidZ = avoidLeadZ;
      wasAvoidNearBerths = avoidNearBerthsNow;
      for (let vi = 0; vi < vessels.length; vi++) {
        const v = vessels[vi];
        if (v?.ai) v._lastBerthState = v.ai.state;
      }
    } else if (simDt > 0) {
      for (let vi = 0; vi < vessels.length; vi++) {
        const v = vessels[vi];
        if (v?.ai && v.ai.state === 'docked' && !v.boat?.damage?.sunk && v.route?.mode !== 'river') {
          v.ai.dockDwellSec = (v.ai.dockDwellSec || 0) + simDt;
        }
      }
    }

    // Cached O(1) waterfront stone masonry / pier spatial grid for separation, autopilot lookahead, and hard masonry guard.
    const activePort = terrain?.port ?? lastContext?.port ?? null;
    const wfReg = terrain?.baseRegion ?? lastContext?.region ?? null;
    const waterfrontGrid = buildWaterfrontObstacleGrid(
      extractPortWaterfront(activePort),
      Number(wfReg?.x ?? 0),
      Number(wfReg?.z ?? 0),
      worldOffsetX,
      worldOffsetZ,
    );

    // Water-safe hull separation between live sea vessels and external hulls (including the player ship), as a motion
    // and never a jump: every overlap asks each free hull to give way, the asks on a hull are summed, and she is moved
    // by their sum no faster than a hull drifts sideways (TRADE_VESSEL_SEPARATION_DRIFT_MPS x simDt), whatever the
    // length of the step and however many press on her, and only onto deep water clear of waterfront masonry. Nothing
    // moves while paused. Which hulls overlap is found through a grid of cells (tradeVesselSeparationAsks).
    if ((vessels.length > 1 || (vessels.length > 0 && avoidCount > 0)) && simDt > 0) {
      const maxPush = TRADE_VESSEL_SEPARATION_DRIFT_MPS * simDt;
      const { askX, askZ } = tradeVesselSeparationAsks(vessels, 1 - Math.exp(-3.5 * simDt), avoidList, worldOffsetX, worldOffsetZ);
      for (let i = 0; i < vessels.length; i++) {
        const v = vessels[i];
        if (!v) continue;
        const asked = Math.hypot(askX[i], askZ[i]);
        if (!(asked > 1e-6)) continue;
        const give = Math.min(1, maxPush / asked);
        const nx = v.ai.x + askX[i] * give;
        const nz = v.ai.z + askZ[i] * give;
        const depthOk = !bedAt || bedAt(nx + worldOffsetX, nz + worldOffsetZ) <= -(v.boat.draft + 0.5);
        const wfOk = !waterfrontGrid || !queryWaterfrontObstacle(waterfrontGrid, nx, nz, Math.max(3.5, v.boat.beam * 0.65), tvWaterfrontScratch).hit;
        if (depthOk && wfOk) {
          v.ai.x = nx;
          v.ai.z = nz;
          v.boat.x = nx + worldOffsetX;
          v.boat.z = nz + worldOffsetZ;
        }
      }
    }

    // Build 2D spatial hash grid once per sparse step after separation so all autopilots perform O(1) peer avoidance.
    const peerGrid = buildPeerSpatialGrid(peerTargetsScratch);
    autopilotOptsScratch.elapsedSec = elapsedSec;
    autopilotOptsScratch.windVec = windVec;
    autopilotOptsScratch.storm = stormFlag;
    autopilotOptsScratch.daysPerSecond = daysPerSecond;
    autopilotOptsScratch.worldOffsetX = worldOffsetX;
    autopilotOptsScratch.worldOffsetZ = worldOffsetZ;
    autopilotOptsScratch.bedAt = bedAt;
    autopilotOptsScratch.riverFlowAt = riverFlowAt;
    autopilotOptsScratch.avoidTargets = peerTargetsScratch;
    autopilotOptsScratch.peerGrid = peerGrid;
    autopilotOptsScratch.waterfrontGrid = waterfrontGrid;
    autopilotOptsScratch.bridges = activeBridges;

    for (let vi = 0; vi < vessels.length; vi++) {
      const v = vessels[vi];
      const dmg = v.boat.damage;
      const ai = v.ai;
      v.intactSlot = 0xFFFFFFFF >>> 0;
      if (dmg.sunk && ai.state !== 'sunk') {
        ai.state = 'sunk';
        berthQueueDirty = true;
        dirtySyncFlag = true;
        crewStationsDirty = true;
      }

      const prevAiState = ai.state;
      const prevAiX = ai.x;
      const prevAiZ = ai.z;
      const prevAiYaw = ai.yaw;
      const prevSpeed = ai.speed || 0;

      const rigFactor = dmg.hits > 0 ? Math.max(0.06, dmg.rigIntegrity ?? 1) : 1;
      const sinkFrac = Math.min(1, (dmg.floodingSinkage ?? 0) / Math.max(0.4, v.boat.freeboard));
      const canRecoverGround = Boolean(v.boat.aground && !dmg.sunk && (dmg.floodingTonnes ?? 0) < 6 && v.route?.mode !== 'river');
      ai.recoveringGround = canRecoverGround;
      const stepDt = (dmg.sunk || (v.boat.aground && !canRecoverGround)) ? 0 : simDt;
      autopilotOptsScratch.dt = stepDt;
      autopilotOptsScratch.length = v.boat.length;
      autopilotOptsScratch.beam = v.boat.beam;
      autopilotOptsScratch.draft = v.boat.draft;
      stepTradeVesselAutopilot(ai, v.route, v.archIndex, autopilotOptsScratch);
      if (ai.state !== prevAiState) berthQueueDirty = true;
      if (stepDt > 1e-4 && !dmg.sunk && (!v.boat.aground || canRecoverGround) && !v.damaged?.ready && ai.state !== 'docked' && ai.state !== 'anchored') {
        let dyaw = ai.yaw - prevAiYaw;
        while (dyaw > Math.PI) dyaw -= 2 * Math.PI;
        while (dyaw < -Math.PI) dyaw += 2 * Math.PI;
        v._gpuVx = Math.max(-16, Math.min(16, (ai.x - prevAiX) / stepDt));
        v._gpuVz = Math.max(-16, Math.min(16, (ai.z - prevAiZ) / stepDt));
        const movingForGpuYaw = Math.hypot(v._gpuVx, v._gpuVz) >= 0.04 || ai.state === 'docking';
        const smoothYawRate = movingForGpuYaw ? (Number.isFinite(ai.yawRate) ? ai.yawRate : (dyaw / stepDt)) : 0;
        v._gpuYawRate = Math.max(-0.35, Math.min(0.35, smoothYawRate));
      } else {
        v._gpuVx = 0;
        v._gpuVz = 0;
        v._gpuYawRate = 0;
      }
      if (dmg.hits > 0 || (dmg.floodingTonnes ?? 0) > 0) {
        ai.speed *= rigFactor * Math.max(0.20, 1 - 0.68 * sinkFrac);
      }
      if (ai.dirtySync) {
        dirtySyncFlag = true;
        ai.dirtySync = false;
      }

      const bowX = Math.sin(ai.yaw), bowZ = -Math.cos(ai.yaw);
      const stbdX = Math.cos(ai.yaw), stbdZ = Math.sin(ai.yaw);
      const halfL = v.boat.length * 0.44;
      const halfB = v.boat.beam * 0.45;

      const isRiverRoute = v.route?.mode === 'river';
      const riverFallbackY = isRiverRoute ? ai.y : null;
      const minRiverChannelDepth = isRiverRoute ? Math.max(v.boat.draft * 1.8, 0.55) : 0;
      const probeHalfL = isRiverRoute ? v.boat.length * 0.18 : halfL;

      let wx = ai.x + worldOffsetX;
      let wz = ai.z + worldOffsetZ;

      let colMid, colBow, colStern;
      if (hasTerrainProbe) {
        colMid = sampleColumnInto(colMidScratch, wx, wz, riverFallbackY, minRiverChannelDepth);
        colBow = sampleColumnInto(colBowScratch, wx + bowX * probeHalfL, wz + bowZ * probeHalfL, riverFallbackY, minRiverChannelDepth);
        colStern = sampleColumnInto(colSternScratch, wx - bowX * probeHalfL, wz - bowZ * probeHalfL, riverFallbackY, minRiverChannelDepth);
      } else {
        colMidScratch.bedY = -12;
        colMidScratch.iw = null;
        colMidScratch.hasInland = false;
        colMidScratch.waterY = ai.y;
        colMidScratch.waterDepth = ai.y + 12;
        colMid = colMidScratch;
        colBow = colMidScratch;
        colStern = colMidScratch;
      }
      if (isRiverRoute && colMid.waterY > -500) {
        ai.y = colMid.waterY;
        ai.waterY = colMid.waterY;
      }

      // 1. Physical Bridge Collision (mast dismasting when deckY < waterY + maxAirDraft, pier/soffit/collapsed rubble halt & breach)
      if (!dmg.sunk && Array.isArray(activeBridges) && activeBridges.length > 0) {
        const surfForBridge = colMid.waterY > -500 ? colMid.waterY : 0;
        const maxAirDraft = v.boat.maxAirDraft ?? ((v.arch.maxAirDraftMetres ?? 2.15) * v.scaleMul);
        for (const br of activeBridges) {
          if (!br || (!br.collapsed && !Number.isFinite(br.deckY))) continue;
          const ux = Number.isFinite(br.ux) ? br.ux : 0;
          const uz = Number.isFinite(br.uz) ? br.uz : 1;
          // `terrain.bridges` coordinates are land-local (matching `ai.x, ai.z`), NEVER shifted by `worldOffset`!
          const dx = ai.x - (br.x ?? 0);
          const dz = ai.z - (br.z ?? 0);
          const alongSpan = dx * ux + dz * uz;
          const acrossChan = -dx * uz + dz * ux;
          const halfSpan = (br.length || 16) * 0.5;
          const bridgeHalfW = (br.halfWidth || 2.2) + 1.1;
          if (Math.abs(alongSpan) > halfSpan + halfB + 2.4 || Math.abs(acrossChan) > bridgeHalfW + halfL * 0.42) continue;

          const curMastInt = typeof dmg.mastIntegrity === 'number'
            ? dmg.mastIntegrity
            : Math.max(dmg.mastIntegrity?.fore ?? 1, dmg.mastIntegrity?.main ?? 1, dmg.mastIntegrity?.mizzen ?? 1);
          if (!br.collapsed && !v.arch.unmasted && curMastInt > 0 && br.deckY < surfForBridge + maxAirDraft) {
            if (dmg.mastIntegrity && typeof dmg.mastIntegrity === 'object') {
              dmg.mastIntegrity.fore = 0;
              dmg.mastIntegrity.main = 0;
              dmg.mastIntegrity.mizzen = 0;
            } else {
              dmg.mastIntegrity = 0;
            }
            if (dmg.mastState && typeof dmg.mastState === 'object') {
              dmg.mastState.fore = 2;
              dmg.mastState.main = 2;
              dmg.mastState.mizzen = 2;
            }
            if (dmg.partDamage) {
              dmg.partDamage['mast.fore'] = 1;
              dmg.partDamage['mast.main'] = 1;
              dmg.partDamage['mast.mizzen'] = 1;
            }
            dmg.rigIntegrity = 0;
            dmg.foreMastDown = true;
            dmg.mainMastDown = true;
            dmg.mizzenMastDown = true;
            dmg.hits = (dmg.hits ?? 0) + 1;
            dmg.revision = (dmg.revision ?? 0) + 1;
            v.boat.dismastedByBridge = true;
            ai.sailSet = 0;
            ai.speed *= 0.20;
            ensureDamagedSlot(v);
            dirtySyncFlag = true;
          }

          const bridgeSpans = Array.isArray(br.cityIndices) && br.cityIndices.length > 0 ? br.cityIndices.length : ((br.length || 0) >= 28 ? 2 : 1);
          const hitsAbutmentPier = !isRiverRoute && Math.abs(alongSpan) >= Math.max(1.6, halfSpan - halfB - 1.15);
          const hitsCenterPier = !isRiverRoute && bridgeSpans >= 2 && (bridgeSpans % 2) === 0 && Math.abs(alongSpan) <= halfB + 1.15;
          const hitsLowSoffit = Boolean(br.collapsed) || br.deckY < surfForBridge + Math.max(1.05, v.boat.freeboard * 0.92);
          if ((hitsAbutmentPier || hitsCenterPier || hitsLowSoffit) && Math.abs(acrossChan) <= bridgeHalfW + halfL * 0.30) {
            const impactSpeed = Math.max(prevSpeed, ai.speed || 0);
            const signOut = acrossChan >= 0 ? 1 : -1;
            const pushDist = (bridgeHalfW + halfL * 0.32) - Math.abs(acrossChan);
            if (pushDist > 0) {
              ai.x += (-uz * signOut) * pushDist;
              ai.z += (ux * signOut) * pushDist;
              wx = ai.x + worldOffsetX;
              wz = ai.z + worldOffsetZ;
            } else {
              ai.x = prevAiX;
              ai.z = prevAiZ;
              wx = ai.x + worldOffsetX;
              wz = ai.z + worldOffsetZ;
            }
            ai.speed = 0;
            ai.vx = 0;
            ai.vz = 0;
            ai.motion = 0;
            if (impactSpeed > 0.55) {
              ensureDamagedSlot(v);
              dmg.hits = (dmg.hits ?? 0) + 1;
              const holeY = -Math.max(0.22, v.boat.draft * 0.45);
              const holeZ = -halfL * 0.82;
              const scInv = 1 / Math.max(0.35, v.scaleMul);
              addHullHole(dmg, {
                design: [0, holeY / Math.max(0.2, v.arch.designScale[1] * v.scaleMul), holeZ * scInv],
                local: [0, holeY, holeZ],
                radius: Math.max(0.11, Math.min(0.34, 0.08 + impactSpeed * 0.065)),
                side: 1,
                compartment: 'foreStarboard',
              });
              dmg.floodingTonnes = (dmg.floodingTonnes ?? 0) + Math.max(0.25, impactSpeed * 0.55);
            }
            if (hasTerrainProbe) {
              colMid = sampleColumnInto(colMidScratch, wx, wz, riverFallbackY, minRiverChannelDepth);
              colBow = sampleColumnInto(colBowScratch, wx + bowX * probeHalfL, wz + bowZ * probeHalfL, riverFallbackY, minRiverChannelDepth);
              colStern = sampleColumnInto(colSternScratch, wx - bowX * probeHalfL, wz - bowZ * probeHalfL, riverFallbackY, minRiverChannelDepth);
            }
          }
        }
      }

      // 1b. Hard Stone Quay / Seawall / Pier Masonry Boundary Guard (prevents sea hulls from clipping into stone waterfront).
      if (!dmg.sunk && !isRiverRoute && waterfrontGrid && waterfrontGrid.count > 0) {
        const wfPad = Math.max(1.8, halfB * 0.72);
        const wfHit = queryWaterfrontObstacle(waterfrontGrid, ai.x, ai.z, wfPad, tvWaterfrontScratch);
        if (wfHit.hit) {
          const pushOut = Math.max(0.05, -wfHit.clearance + 0.05);
          ai.x += wfHit.nx * pushOut;
          ai.z += wfHit.nz * pushOut;
          wx = ai.x + worldOffsetX;
          wz = ai.z + worldOffsetZ;
          ai.speed = 0;
          ai.vx = 0;
          ai.vz = 0;
          ai.yawRate = 0;
          ai.motion = 0;
          v._gpuVx = 0;
          v._gpuVz = 0;
          v._gpuYawRate = 0;
          if (hasTerrainProbe) {
            colMid = sampleColumnInto(colMidScratch, wx, wz, riverFallbackY, minRiverChannelDepth);
            colBow = sampleColumnInto(colBowScratch, wx + bowX * probeHalfL, wz + bowZ * probeHalfL, riverFallbackY, minRiverChannelDepth);
            colStern = sampleColumnInto(colSternScratch, wx - bowX * probeHalfL, wz - bowZ * probeHalfL, riverFallbackY, minRiverChannelDepth);
          }
        }
      }

      // 2. Real Grounding & Bottom Hull Breaches (`waterDepth < draft * 0.92`)
      // Sea-going ships check full bow/mid/stern keel span; flat-bottomed river skiffs check in-channel midships depth.
      const groundThreshold = v.boat.draft * (isRiverRoute ? 0.45 : 0.92);
      const minHullDepth = isRiverRoute
        ? colMid.waterDepth
        : Math.min(colMid.waterDepth, colBow.waterDepth, colStern.waterDepth);
      if (!dmg.sunk && hasTerrainProbe && minHullDepth < groundThreshold) {
        const wasAground = Boolean(v.boat.aground);
        const impactSpeed = Math.max(prevSpeed, Math.abs(ai.speed || 0));

        // Allow an already-grounded vessel executing its physical backing/kedging maneuver to move toward DEEPER water!
        const movedDist = Math.hypot(ai.x - prevAiX, ai.z - prevAiZ);
        let advancingToDeeper = false;
        if (wasAground && canRecoverGround && movedDist > 1e-4) {
          const pM = sampleColumnInto(colTmpAScratch, prevAiX + worldOffsetX, prevAiZ + worldOffsetZ, riverFallbackY, minRiverChannelDepth);
          const pB = sampleColumnInto(colTmpBScratch, prevAiX + worldOffsetX + bowX * probeHalfL, prevAiZ + worldOffsetZ + bowZ * probeHalfL, riverFallbackY, minRiverChannelDepth);
          const pS = sampleColumnInto(colTmpCScratch, prevAiX + worldOffsetX - bowX * probeHalfL, prevAiZ + worldOffsetZ - bowZ * probeHalfL, riverFallbackY, minRiverChannelDepth);
          const prevMinDepth = isRiverRoute ? pM.waterDepth : Math.min(pM.waterDepth, pB.waterDepth, pS.waterDepth);
          if (minHullDepth > prevMinDepth + 0.004) {
            advancingToDeeper = true;
          }
        }
        if (movedDist > 1e-4 && !advancingToDeeper) {
          const prevWCol = sampleColumnInto(colTmpAScratch, prevAiX + worldOffsetX, prevAiZ + worldOffsetZ, riverFallbackY, minRiverChannelDepth);
          if (prevWCol.waterDepth >= groundThreshold) {
            let lo = 0, hi = 1;
            for (let it = 0; it < 6; it++) {
              const mid = (lo + hi) * 0.5;
              const tx = prevAiX + (ai.x - prevAiX) * mid + worldOffsetX;
              const tz = prevAiZ + (ai.z - prevAiZ) * mid + worldOffsetZ;
              const cM = sampleColumnInto(colTmpAScratch, tx, tz, riverFallbackY, minRiverChannelDepth);
              const cB = sampleColumnInto(colTmpBScratch, tx + bowX * probeHalfL, tz + bowZ * probeHalfL, riverFallbackY, minRiverChannelDepth);
              const cS = sampleColumnInto(colTmpCScratch, tx - bowX * probeHalfL, tz - bowZ * probeHalfL, riverFallbackY, minRiverChannelDepth);
              const dTest = isRiverRoute ? cM.waterDepth : Math.min(cM.waterDepth, cB.waterDepth, cS.waterDepth);
              if (dTest >= groundThreshold) lo = mid;
              else hi = mid;
            }
            const stopU = Math.min(1, lo + 0.12 * (hi - lo));
            ai.x = prevAiX + (ai.x - prevAiX) * stopU;
            ai.z = prevAiZ + (ai.z - prevAiZ) * stopU;
            wx = ai.x + worldOffsetX;
            wz = ai.z + worldOffsetZ;
          } else {
            ai.x = prevAiX;
            ai.z = prevAiZ;
            wx = ai.x + worldOffsetX;
            wz = ai.z + worldOffsetZ;
          }
        }

        // If placed on dry land (`waterY <= -500` or `waterDepth <= 0.05`), push sea ships outward down bed gradient to wet shoreline edge
        colMid = sampleColumnInto(colMidScratch, wx, wz, riverFallbackY, minRiverChannelDepth);
        if (!isRiverRoute && colMid.waterDepth <= 0.05) {
          for (let step = 0; step < 6 && colMid.waterDepth <= 0.08; step++) {
            const bE = sampleColumnInto(colTmpAScratch, wx + 4, wz, riverFallbackY, minRiverChannelDepth).bedY;
            const bW = sampleColumnInto(colTmpAScratch, wx - 4, wz, riverFallbackY, minRiverChannelDepth).bedY;
            const bN = sampleColumnInto(colTmpAScratch, wx, wz + 4, riverFallbackY, minRiverChannelDepth).bedY;
            const bS = sampleColumnInto(colTmpAScratch, wx, wz - 4, riverFallbackY, minRiverChannelDepth).bedY;
            const gx = bE - bW, gz = bN - bS;
            const gl = Math.hypot(gx, gz);
            if (gl < 1e-4) break;
            ai.x -= (gx / gl) * 3.5;
            ai.z -= (gz / gl) * 3.5;
            wx = ai.x + worldOffsetX;
            wz = ai.z + worldOffsetZ;
            colMid = sampleColumnInto(colMidScratch, wx, wz, riverFallbackY, minRiverChannelDepth);
          }
        }
        colBow = sampleColumnInto(colBowScratch, wx + bowX * probeHalfL, wz + bowZ * probeHalfL, riverFallbackY, minRiverChannelDepth);
        colStern = sampleColumnInto(colSternScratch, wx - bowX * probeHalfL, wz - bowZ * probeHalfL, riverFallbackY, minRiverChannelDepth);

        if (!advancingToDeeper) {
          ai.speed = 0;
          ai.vx = 0;
          ai.vz = 0;
          ai.motion = 0;
        }
        if (!wasAground) berthQueueDirty = true;
        v.boat.aground = true;
        if (!v.boat.groundingContact) v.boat.groundingContact = { substrate: 'shoal' };

        const colPort = sampleColumnInto(colTmpAScratch, wx - stbdX * halfB, wz - stbdZ * halfB, riverFallbackY, minRiverChannelDepth);
        const colStbd = sampleColumnInto(colTmpBScratch, wx + stbdX * halfB, wz + stbdZ * halfB, riverFallbackY, minRiverChannelDepth);
        const shoalSeverity = Math.max(0.18, Math.min(1.0, (v.boat.draft - Math.max(0, colMid.waterDepth)) / Math.max(0.35, v.boat.draft)));
        const rawSlopeRoll = Math.atan2(colStbd.bedY - colPort.bedY, Math.max(1.8, halfB * 2));
        const bilgeHeel = Math.abs(rawSlopeRoll) < 0.05 ? (ai.tackSide || 1) * 0.16 * shoalSeverity : 0;
        const targetGroundRoll = Math.max(-0.42, Math.min(0.42, rawSlopeRoll * 0.85 + bilgeHeel));
        const targetGroundPitch = Math.max(-0.24, Math.min(0.24, Math.atan2(colBow.bedY - colStern.bedY, Math.max(3.5, halfL * 2)) * 0.78));
        const settleRate = simDt > 0 ? (1 - Math.exp(-simDt * 3.2)) : 1;
        v.boat.groundingRoll = (v.boat.groundingRoll ?? 0) + (targetGroundRoll - (v.boat.groundingRoll ?? 0)) * settleRate;
        v.boat.groundingPitch = (v.boat.groundingPitch ?? 0) + (targetGroundPitch - (v.boat.groundingPitch ?? 0)) * settleRate;

        const breachThreshold = isRiverRoute ? 4.2 : 1.15;
        if (!wasAground && impactSpeed > breachThreshold) {
          ensureDamagedSlot(v);
          const foreStrike = colBow.waterDepth <= colStern.waterDepth;
          const holeZ = foreStrike ? -halfL * 0.72 : halfL * 0.65;
          const holeX = (colStbd.bedY >= colPort.bedY ? 1 : -1) * halfB * 0.26;
          const comp = `${foreStrike ? 'fore' : 'aft'}${holeX >= 0 ? 'Starboard' : 'Port'}`;
          const holeY = -Math.max(0.24, (v.lightDraft ?? v.boat.draft) * 0.82);
          const holeRadius = Math.max(0.11, Math.min(0.38, 0.085 + (impactSpeed - 1.15) * 0.075));
          const sxInv = 1 / Math.max(0.25, v.arch.designScale[0] * v.scaleMul);
          const syInv = 1 / Math.max(0.25, v.arch.designScale[1] * v.scaleMul);
          const szInv = 1 / Math.max(0.25, v.arch.designScale[2] * v.scaleMul);
          addHullHole(dmg, {
            design: [holeX * sxInv, holeY * syInv, holeZ * szInv],
            local: [holeX, holeY, holeZ],
            radius: holeRadius,
            side: holeX >= 0 ? 1 : -1,
            compartment: comp,
          });
          if (impactSpeed > 2.15) {
            addHullHole(dmg, {
              design: [-holeX * 0.6 * sxInv, holeY * 0.94 * syInv, 0],
              local: [-holeX * 0.6, holeY * 0.94, 0],
              radius: holeRadius * 0.78,
              side: holeX >= 0 ? -1 : 1,
              compartment: holeX >= 0 ? 'midPort' : 'midStarboard',
            });
          }
          dmg.waterlineBreachArea = (dmg.waterlineBreachArea ?? 0) + Math.PI * holeRadius * holeRadius * 0.55;
          dmg.hits = (dmg.hits ?? 0) + 1;
          dmg.floodingTonnes = (dmg.floodingTonnes ?? 0) + Math.max(0.35, (impactSpeed - 1.0) * 0.85);
          dirtySyncFlag = true;
        }
      } else if (v.boat.aground && (!hasTerrainProbe || minHullDepth >= v.boat.draft * 1.02)) {
        v.boat.aground = false;
        ai.recoveringGround = false;
        ai.backingTimer = 0;
        berthQueueDirty = true;
      }
      if (!v.boat.aground && ((v.boat.groundingRoll ?? 0) !== 0 || (v.boat.groundingPitch ?? 0) !== 0)) {
        const relax = simDt > 0 ? Math.exp(-simDt * 2.5) : 0;
        v.boat.groundingRoll = (v.boat.groundingRoll ?? 0) * relax;
        v.boat.groundingPitch = (v.boat.groundingPitch ?? 0) * relax;
        if (Math.abs(v.boat.groundingRoll) < 1e-4) v.boat.groundingRoll = 0;
        if (Math.abs(v.boat.groundingPitch) < 1e-4) v.boat.groundingPitch = 0;
      }

      // 3. Real Water Surface Elevation, Loaded Hydrostatic Sinkage & Wave Attitude
      const meanWaterY = colMid.waterY;
      const estuaryT = colMid.hasInland
        ? (Number.isFinite(colMid.iw?.estuaryT)
            ? colMid.iw.estuaryT
            : (colMid.waterY < 0.35 && colMid.waterDepth > 2.0 ? Math.max(0, 1 - colMid.waterY / 0.35) : 0))
        : (colMid.waterY > -500 ? 1.0 : 0.0);

      const hasGpuCoastal = Boolean(coastalField?.waterGroup && oceanBridge?.dispView);
      let rawShelter = 1.0;
      if (!hasGpuCoastal && waveShelterFn) {
        if (
          !Number.isFinite(v._cachedShelter) ||
          v._shelterTerrain !== terrain ||
          (wx - v._shelterX) * (wx - v._shelterX) + (wz - v._shelterZ) * (wz - v._shelterZ) >= 64 ||
          Math.abs(swellDirRad - v._shelterSwellDir) > 0.05
        ) {
          v._cachedShelter = waveShelterFn(wx, wz, swellDirRad);
          v._shelterX = wx;
          v._shelterZ = wz;
          v._shelterSwellDir = swellDirRad;
          v._shelterTerrain = terrain;
        }
        rawShelter = v._cachedShelter;
      }
      const shelterMod = Number.isFinite(rawShelter) ? Math.max(0.18, Math.min(1.0, rawShelter)) : 1.0;
      // When GPU coastalField is bound to TRADE_VESSEL_WAVE_WGSL, coastalWaveState applies the exact rendered
      // breakwater shelter & Green's-law shoaling directly on the GPU — pass pure estuary/sea water share only.
      const seaShare = (estuaryT > 0.15 && meanWaterY > -500 && !v.boat.aground && !dmg.sunk)
        ? Math.max(0, Math.min(1, (estuaryT - 0.15) / 0.85))
        : 0.0;
      const swellWeight = hasGpuCoastal ? seaShare : seaShare * shelterMod;
      const wakeWeight = (meanWaterY > -500 && !v.boat.aground && !dmg.sunk)
        ? (isRiverRoute ? 0.85 : Math.max(0.45, shelterMod))
        : 0.0;
      const zSpan = Math.max(1.8, v.boat.length * 0.42);
      const xSpan = Math.max(0.75, v.boat.beam * 0.44);

      const refBoat = env?.avoidVessels?.[0] ?? null;
      const hasPlayerRef = Boolean(refBoat && Number.isFinite(refBoat.x) && Number.isFinite(refBoat.z));
      const hasAnyDamage = (dmg.hits ?? 0) > 0 || (dmg.holes?.length ?? 0) > 0 || (dmg.floodingTonnes ?? 0) > 0 || v.boat.aground || dmg.sunk;
      const skipCpuWaveSample = hasEncodedGpuOnce
        && Boolean(wavePipe && waveBindGroups)
        && !hasAnyDamage
        && typeof waveProbeFn !== 'function'
        && (!hasPlayerRef || ((wx - refBoat.x) * (wx - refBoat.x) + (wz - refBoat.z) * (wz - refBoat.z) > 14400));

      let waveHeave = 0;
      let wavePitch = 0;
      let waveRoll = 0;
      if (swellWeight > 0.001 && !skipCpuWaveSample) {
        const hMid = sampleOceanSwellElevation(wx, wz, elapsedSec, windVec, stormFlag, waveProbeFn);
        const hBow = sampleOceanSwellElevation(wx + bowX * zSpan, wz + bowZ * zSpan, elapsedSec, windVec, stormFlag, waveProbeFn);
        const hStern = sampleOceanSwellElevation(wx - bowX * zSpan, wz - bowZ * zSpan, elapsedSec, windVec, stormFlag, waveProbeFn);
        const hPort = sampleOceanSwellElevation(wx - stbdX * xSpan, wz - stbdZ * xSpan, elapsedSec, windVec, stormFlag, waveProbeFn);
        const hStbd = sampleOceanSwellElevation(wx + stbdX * xSpan, wz + stbdZ * xSpan, elapsedSec, windVec, stormFlag, waveProbeFn);
        waveHeave = ((hBow + hStern + hPort + hStbd + 2 * hMid) / 6) * swellWeight;
        wavePitch = Math.atan2(hBow - hStern, zSpan * 2) * swellWeight;
        waveRoll = Math.atan2(hStbd - hPort, xSpan * 2) * swellWeight;
      }

      const baseWaterY = meanWaterY > -500 ? meanWaterY : (colMid.bedY + v.boat.draft * 0.15);
      const surfY = baseWaterY + waveHeave;
      v.boat.target.heave = meanWaterY > -500 ? meanWaterY : -999;
      v.boat.target.pitch = wavePitch;
      v.boat.target.roll = waveRoll;
      v.boat.waterY = meanWaterY;
      v.boat.bedY = colMid.bedY;
      v.boat.waterDepth = colMid.waterDepth;

      const hydroSinkage = v.hydroSinkage ?? 0;
      const lightDraft = v.lightDraft ?? (v.arch.draft * v.scaleMul);
      const minKeelHeave = hasTerrainProbe ? (colMid.bedY + lightDraft * 0.88) : -Infinity;
      const basePitchNoWave = (estuaryT > 0.20 ? ai.pitch * 0.35 : ai.pitch) + (v.boat.groundingPitch ?? 0);
      const baseRollNoWave = ai.roll + (v.boat.groundingRoll ?? 0);

      // Pre-populate current hull pose & live velocity before stepping hydrostatic hole inflow & damage
      const preSinkage = hydroSinkage + (dmg.floodingSinkage ?? 0);
      const preMoving = !dmg.sunk && !v.boat.aground && ai.state !== 'docked' && ai.state !== 'anchored';
      v.boat.x = wx;
      v.boat.z = wz;
      v.boat.vx = preMoving && Number.isFinite(ai.vx) ? ai.vx : 0;
      v.boat.vz = preMoving && Number.isFinite(ai.vz) ? ai.vz : 0;
      v.boat.speed = preMoving && Number.isFinite(ai.speed) ? ai.speed : 0;
      v.boat.yaw = ai.yaw;
      v.boat.heave = Math.max(minKeelHeave, surfY - preSinkage);
      v.boat.pitch = basePitchNoWave + wavePitch + (dmg.floodingPitch ?? 0);
      v.boat.roll = baseRollNoWave + waveRoll + (dmg.floodingRoll ?? 0);

      // 4. Step Hydrostatic Flooding, Hull Holes & Sinking every frame when holed, flooding, hit, grounded, or sunk
      const needsDamageStep = hasAnyDamage;
      if (needsDamageStep) {
        if ((dmg.hits ?? 0) > 0 || (dmg.holes?.length ?? 0) > 0 || (dmg.floodingTonnes ?? 0) > 0 || dmg.sunk) {
          ensureDamagedSlot(v);
        }
        if (dt > 0) {
          const prevTonnes = dmg.floodingTonnes ?? 0;
          const prevPlugSum = (dmg.holes ?? []).reduce((s, h) => s + (h.plug ?? 0), 0);
          const relTerrain = bedAt
            ? { height: (qx, qz) => bedAt(qx, qz) - (meanWaterY > -500 ? meanWaterY : 0) }
            : null;
          stepVesselDamage(v.boat, dt, relTerrain);
          if (dmg.sunk && ai.state !== 'sunk') {
            ai.state = 'sunk';
            dirtySyncFlag = true;
            crewStationsDirty = true;
          }

          const afterPlugSum = (dmg.holes ?? []).reduce((s, h) => s + (h.plug ?? 0), 0);
          const holeRes = (dmg.holes?.length ?? 0) > 0 && Math.abs(afterPlugSum - prevPlugSum) < 1e-6
            ? stepHullHoles(v.boat, dmg, dt)
            : stepHullHoles(v.boat, dmg, 0);

          // Guarantee physical hydrostatic flooding integration whenever holes admit water and stepVesselDamage didn't already advance tonnes
          if (holeRes.totalFlow > 0 && !dmg.sunk && Math.abs((dmg.floodingTonnes ?? 0) - prevTonnes) < 1e-5) {
            dmg.floodingTonnes = prevTonnes + holeRes.totalFlow * dt;
            const wpArea = Math.max(4, v.boat.hydrodynamics?.waterplaneArea ?? (v.boat.length * v.boat.beam * 0.72));
            dmg.floodingSinkage = Math.max(dmg.floodingSinkage ?? 0, dmg.floodingTonnes / (1.025 * wpArea));
            const bowFlow = holeRes.byCompartment.bow ?? 0;
            const sternFlow = holeRes.byCompartment.stern ?? 0;
            const trimDelta = ((bowFlow - sternFlow) * dt) / Math.max(12, (v.boat.mass / 1000) * 0.35);
            dmg.floodingPitch = Math.max(-0.38, Math.min(0.38, (dmg.floodingPitch ?? 0) - trimDelta));
            let sideTorque = 0;
            for (const h of dmg.holes ?? []) sideTorque += (h.side || 0) * (h.flow || 0);
            dmg.floodingRoll = Math.max(-0.55, Math.min(0.55, (dmg.floodingRoll ?? 0) + (sideTorque * dt) / Math.max(8, (v.boat.mass / 1000) * 0.22)));
            if (dmg.floodingSinkage >= v.boat.freeboard * 1.02 + v.boat.draft * 0.25) {
              dmg.sunk = true;
              ai.state = 'sunk';
              dirtySyncFlag = true;
              crewStationsDirty = true;
            }
          }
        } else if ((dmg.holes?.length ?? 0) > 0) {
          stepHullHoles(v.boat, dmg, 0);
        }
      }

      const floodSinkage = dmg.floodingSinkage ?? 0;
      const totalSinkage = hydroSinkage + floodSinkage;
      const effY = Math.max(minKeelHeave, surfY - totalSinkage);
      const basePitch = basePitchNoWave + (dmg.floodingPitch ?? 0);
      const baseRoll = baseRollNoWave + (dmg.floodingRoll ?? 0);
      const effPitch = basePitch + wavePitch;
      const effRoll = baseRoll + waveRoll;
      const headingDeg = (ai.yaw * 180) / Math.PI;
      const liveMoving = !dmg.sunk && !v.boat.aground && ai.state !== 'docked' && ai.state !== 'anchored';
      v.boat.x = wx;
      v.boat.z = wz;
      v.boat.vx = liveMoving && Number.isFinite(ai.vx) ? ai.vx : 0;
      v.boat.vz = liveMoving && Number.isFinite(ai.vz) ? ai.vz : 0;
      v.boat.speed = liveMoving && Number.isFinite(ai.speed) ? ai.speed : 0;
      v.boat.heave = effY;
      v.boat.yaw = ai.yaw;
      v.boat.heading = headingDeg;
      v.boat.pitch = effPitch;
      v.boat.roll = effRoll;

      const wm = (v._waveMeta ??= {
        baseWaterY: 0, zSpan: 0, xSpan: 0, totalSinkage: 0, minKeelY: -1e6,
        swellWeight: 0, wakeWeight: 0, basePitch: 0, baseRoll: 0, flags: 0,
      });
      wm.baseWaterY = baseWaterY;
      wm.zSpan = zSpan;
      wm.xSpan = xSpan;
      wm.totalSinkage = totalSinkage;
      wm.minKeelY = Number.isFinite(minKeelHeave) ? minKeelHeave : -1e6;
      wm.swellWeight = swellWeight;
      wm.wakeWeight = wakeWeight;
      wm.basePitch = basePitch;
      wm.baseRoll = baseRoll;
      wm.flags = ((v.boat.aground || dmg.sunk || meanWaterY <= -500) ? 1 : 0)
        | (isRiverRoute ? 2 : 0)
        | (!v.hydroInitialized ? 4 : 0)
        | (ai.state === 'docked' ? 8 : 0);

      const fixedFurledOrBarge = v.archIndex === 1 || v.archIndex === 3 || v.archIndex === 4;
      const mastIntScalar = typeof dmg.mastIntegrity === 'number'
        ? dmg.mastIntegrity
        : Math.max(dmg.mastIntegrity?.fore ?? 1, dmg.mastIntegrity?.main ?? 1, dmg.mastIntegrity?.mizzen ?? 1);
      const effSailSet = v.boat.dismastedByBridge || mastIntScalar <= 0 ? 0 : (ai.sailSet ?? 1);
      const furl = fixedFurledOrBarge ? 0 : Math.max(0, Math.min(1, 1 - effSailSet));
      v.boat.sailFore = fixedFurledOrBarge ? 0 : effSailSet;
      v.boat.sailMain = fixedFurledOrBarge ? 0 : effSailSet;
      v.boat.sailMizzen = (fixedFurledOrBarge || v.archIndex === 6 || v.archIndex === 7) ? 0 : effSailSet;

      const motion = (dmg.sunk || v.boat.aground) ? 0 : ai.motion * Math.max(0.15, dmg.hits > 0 ? (dmg.rigIntegrity ?? 1) : 1);
      const phaseAnim = ai.phaseRad + elapsedSec * 1.35;
      const ls = (v.lastState ??= {
        x: 0, y: 0, z: 0, yaw: 0, heading: 0, pitch: 0, roll: 0,
        bowDir: [0, -1], scale: 1, phase: 0, archetype: 0, motion: 0, speed: 0, sailSet: 1,
      });
      ls.x = ai.x;
      ls.y = surfY;
      ls.z = ai.z;
      ls.yaw = ai.yaw;
      ls.heading = headingDeg;
      ls.pitch = effPitch;
      ls.roll = effRoll;
      ls.bowDir[0] = bowX;
      ls.bowDir[1] = bowZ;
      ls.scale = v.scaleMul;
      ls.phase = ai.phaseRad;
      ls.archetype = v.archIndex;
      ls.motion = motion;
      ls.speed = ai.speed;
      ls.sailSet = effSailSet;

      if (v.damaged) {
        const d = v.damaged;
        const pending = dmg.pendingBakes;
        if (pending.length > 0) {
          const batch = pending.splice(0, 6);
          d.fractureGPU.apply(dmg, batch, elapsedSec, v.boat);
          const range = bakeVesselImpactMarks(d.meshCopy, batch, 9);
          if (range) {
            device.queue.writeBuffer(d.sourceBuffer, range.byteOffset, d.meshCopy.buffer, d.meshCopy.byteOffset + range.byteOffset, range.byteLength);
            d.needsRestCopy = true;
          }
        }
        if (d.fractureGPU.sync(dmg, v.boat)) d.needsRestCopy = true;
        d.fractureGPU.tick(dmg, elapsedSec, v.boat);
        // Her oars and helm (the barge's, the river boat's helm) swing with her motion: posed each frame they move,
        // and once more as they come to rest.
        const moving = (v.archIndex === 4 || v.archIndex === 6) && motion > 0.05;
        if (moving || d.moving) d.needsRestCopy = true;
        d.moving = moving;
        if (Math.abs(v.lastPoseFurl - furl) > 0.004) {
          v.lastPoseFurl = furl;
          d.needsRestCopy = true;
        }

        const hullAt = d.slot * HULL_DAMAGE_UNIFORM_BYTES;
        writeHullFloodUniform(d.hullData, v.boat);
        d.hullData[1] = v.arch.designScale[1] * v.scaleMul;
        device.queue.writeBuffer(hullDamageBuffer, hullAt, d.hullData);
        const rev = dmg.cratersRevision ?? dmg.revision ?? 0;
        if (rev !== d.craterRevision) {
          d.craterRevision = rev;
          writeHullCraters(d.craterData, dmg.craters ?? []);
          device.queue.writeBuffer(hullDamageBuffer, hullAt + TV_HULL_FLOOD_WORDS * 4, d.craterData);
        }

        d.poseData[0] = phaseAnim;
        d.poseData[1] = motion;
        d.poseData[2] = v.archIndex;
        d.poseData[3] = furl;
        device.queue.writeBuffer(d.poseUniform, 0, d.poseData);

        d.ready = true;
      }

      // Every vessel is one record of the scene. Whole, the DRAPED kind poses her from her record (her phase, motion and
      // furl); damaged, the RIDER kind carries her clusters on her slot's run, which this frame's encode poses before
      // the cut (her shards in flight, her canvas brailed), and the cut draws her clusters alone, her slot in her
      // identity's high bits for her material. A vessel hit or flooding is cut finer; lying at anchor or resting on a
      // shoal is no reason to (rule 3, item 5).
      const wreck = v.damaged;
      const drawnDamaged = Boolean(wreck?.ready);
      const important = (dmg.hits ?? 0) > 0 || floodSinkage > 0;
      v.identity ??= deckCrewStringHash(v.route.id) & 32767;
      if (totalIntact < fleetCapacity) {
        // Assign intactSlot for BOTH whole and damaged vessels so GPU wave hydro continues riding real waves while flooding.
        v.intactSlot = totalIntact >>> 0;
        const ovFlags = visualOverride;
        const baseColours = (ovFlags?.quarantineFleet || (ovFlags?.quarantineIndex === vi))
          ? VESSEL_COLOURS_QUARANTINE
          : (ovFlags?.expeditionIndex === vi ? VESSEL_COLOURS_EXPEDITION : (v.route.colours ?? 0));
        const seaWear = Number.isFinite(ovFlags?.seaWear) ? Math.max(0, Math.min(1, ovFlags.seaWear)) : computeTradeVesselSeaWear(v.route);
        const wearNibble = Math.round(seaWear * 15) & 15;
        scene.place(totalIntact, {
          position: [ai.x, effY, ai.z], scale: v.scaleMul, turn: shipContinuumTurn(ai.yaw, effPitch, effRoll), type: v.archIndex,
          kind: drawnDamaged ? CONTINUUM_KIND.RIDER : CONTINUUM_KIND.DRAPED,
          flags: (important ? CONTINUUM_IMPORTANT_FLAG : 0) | (drawnDamaged ? CONTINUUM_DAMAGED : 0),
          pose: drawnDamaged ? headersAt + wreck.slot * SHIP_RIDER_HEADER : v.archIndex * drapedRows,
          seed: v.identity,
          reach: drawnDamaged ? typeRadius[v.archIndex] * v.scaleMul + 20 : 0,
          // Her identity word: hash low 6 bits (bits 0..5), baseline sea-wear nibble (bits 6..9),
          // 6-bit flag colours code (bits 10..15), and damaged slot (bits 16..23).
          identity: (v.identity & 63) + wearNibble * 64 + (baseColours & 63) * 1024 + (drawnDamaged ? (wreck.slot + 1) * 65536 : 0), phase: phaseAnim, motion, furl,
        });
        totalIntact++;
      }
    }

    if (crewStationsDirty) {
      syncDeckCrewStationTables();
    }
    let crewSlotCursor = 0;
    for (let vi = 0; vi < vessels.length; vi++) {
      const v = vessels[vi];
      // Never spawn floating deck crew on vessels omitted from the hull record list (e.g. 128 MiB fleetCapacity cap).
      if (v.boat?.damage?.sunk || v.intactSlot === (0xFFFFFFFF >>> 0) || crewSlotCursor >= MAX_TRADE_VESSELS) {
        v.crewSlot = -1;
        continue;
      }
      v.crewSlot = crewSlotCursor;
      const ls = v.lastState;
      const dmg = v.boat.damage;
      const fixedFurledOrBarge = v.archIndex === 1 || v.archIndex === 3 || v.archIndex === 4;
      const effSailSet = v.boat.dismastedByBridge || (dmg.mastIntegrity ?? 1) <= 0 ? 0 : (ls?.sailSet ?? v.ai.sailSet ?? 1);
      const furl = fixedFurledOrBarge ? 0 : Math.max(0, Math.min(1, 1 - effSailSet));
      const cOff = crewSlotCursor * TRADE_VESSEL_INSTANCE_FLOATS;
      crewSrcInstancesScratch[cOff + 0] = v.ai.x;
      crewSrcInstancesScratch[cOff + 1] = v.boat.heave;
      crewSrcInstancesScratch[cOff + 2] = v.ai.z;
      crewSrcInstancesScratch[cOff + 3] = v.ai.yaw;
      crewSrcInstancesScratch[cOff + 4] = v.boat.pitch;
      crewSrcInstancesScratch[cOff + 5] = v.boat.roll;
      crewSrcInstancesScratch[cOff + 6] = v.scaleMul;
      crewSrcInstancesScratch[cOff + 7] = v.archIndex;
      crewSrcInstancesScratch[cOff + 8] = v.ai.phaseRad + elapsedSec * 1.35;
      crewSrcInstancesScratch[cOff + 9] = ls?.motion ?? 0;
      crewSrcInstancesScratch[cOff + 10] = dmg.floodingSinkage ?? 0;
      crewSrcInstancesScratch[cOff + 11] = furl;
      crewSlotCursor++;
    }

    let waveCount = 0;
    for (let vi = 0; vi < vessels.length && waveCount < MAX_TRADE_VESSELS; vi++) {
      const v = vessels[vi];
      const wm = v._waveMeta;
      if (!wm) continue;
      const wOff = waveCount * 20;
      waveInputF32[wOff + 0] = v.ai.x;
      waveInputF32[wOff + 1] = wm.baseWaterY;
      waveInputF32[wOff + 2] = v.ai.z;
      waveInputF32[wOff + 3] = v.ai.yaw;
      waveInputF32[wOff + 4] = wm.zSpan;
      waveInputF32[wOff + 5] = wm.xSpan;
      waveInputF32[wOff + 6] = wm.totalSinkage;
      waveInputF32[wOff + 7] = wm.minKeelY;
      waveInputF32[wOff + 8] = wm.swellWeight;
      waveInputF32[wOff + 9] = wm.wakeWeight;
      waveInputF32[wOff + 10] = wm.basePitch;
      waveInputF32[wOff + 11] = wm.baseRoll;
      waveInputU32[wOff + 12] = (v.hydroSlot ?? waveCount) >>> 0;
      waveInputU32[wOff + 13] = (v.intactSlot ?? 0xFFFFFFFF) >>> 0;
      waveInputU32[wOff + 14] = (v.crewSlot >= 0 ? v.crewSlot : 0xFFFFFFFF) >>> 0;
      waveInputU32[wOff + 15] = wm.flags >>> 0;
      waveInputF32[wOff + 16] = v._gpuVx ?? 0;
      waveInputF32[wOff + 17] = v._gpuVz ?? 0;
      waveInputF32[wOff + 18] = v._gpuYawRate ?? 0;
      waveInputF32[wOff + 19] = v.ai.phaseRad + elapsedSec * 1.35;
      waveCount++;
    }
    activeWaveVesselCount = waveCount;

    if (forceUpload || Math.abs(elapsedSec - lastUploadTime) >= 1 / 65) {
      lastUploadTime = elapsedSec;
      waveParamsU32[0] = activeWaveVesselCount;
      waveParamsU32[1] = MAX_TRADE_VESSELS;
      waveParamsU32[2] = oceanBridge?.dispView ? 1 : 0;
      waveParamsU32[3] = 0;
      waveParamsF32[0] = Math.max(0, Math.min(0.05, clampedDt));
      waveParamsF32[1] = Number.isFinite(elapsedSec) ? elapsedSec : 0;
      waveParamsF32[2] = (windVec?.[0] ?? 8) * (stormFlag ? 1.25 : 1.0);
      waveParamsF32[3] = (windVec?.[1] ?? 0) * (stormFlag ? 1.25 : 1.0);
      waveParamsExtraF32[0] = 0;
      device.queue.writeBuffer(waveParamsBuffer, 0, waveParamsBuf);
      if (activeWaveVesselCount > 0) {
        device.queue.writeBuffer(vesselWaveInputBuffer, 0, waveInputBuf, 0, activeWaveVesselCount * 80);
      }
      scene.send(0, totalIntact);
      sentIntact = totalIntact;
      if (crewSlotCursor > 0) {
        device.queue.writeBuffer(crewSrcInstancesBuffer, 0, crewSrcInstancesScratch, 0, crewSlotCursor * TRADE_VESSEL_INSTANCE_FLOATS);
      }
      crewEncoded = false;
    }
  }

  return {
    get count() { return routes.length; },
    get deckCrewCount() { return activeDeckSoulCount; },
    get activeWaveCount() { return activeWaveVesselCount; },
    setSharedCrew(nextSharedCrew) {
      return installSharedCrew(nextSharedCrew);
    },
    // What deck hands are drawn with through the people continuum: { frameUBO, transView, skyView, sampClamp,
    // envCubeView, sunVisBuf, shadows (the land's), shared (the crew's assets) }, from the scene that owns them.
    setPeople(drawing) {
      return setDeckPeople(drawing);
    },
    setTraffic(snapshot, origin, riverReaches = [], places = [], context = null) {
      if (context) lastContext = context;
      if (snapshot != null) lastSnapshot = snapshot;
      else if (context?.preserveSnapshot && lastSnapshot != null) snapshot = lastSnapshot;
      const sameArrRef = (a, b) => a === b || ((!a || a.length === 0) && (!b || b.length === 0));
      const effReaches = (Array.isArray(riverReaches) && riverReaches.length > 0)
        ? riverReaches
        : (Array.isArray(lastContext?.port?.country?.riverReaches) ? lastContext.port.country.riverReaches : []);
      const reachesChanged = cachedReachesLen < 0 || !sameArrRef(effReaches, cachedReachesRef) || effReaches.length !== cachedReachesLen;
      if (reachesChanged) {
        contextRiverAt = buildReachChannelSampler(effReaches);
        cachedReachesRef = effReaches;
        cachedReachesLen = effReaches.length;
      }
      const ox = origin?.x ?? 0, oz = origin?.z ?? 0;
      const wOffX = lastContext?.worldOffset?.x ?? 0, wOffZ = lastContext?.worldOffset?.z ?? 0;
      // Intentionally omit `snapshot.day` from `fpParts`: route geometry does not depend on the board day, so
      // unchanged day turns hit this cache in O(1) and only update `boardDay`.
      const fpParts = [
        snapshot ? 1 : 0,
        Math.round(ox * 10), Math.round(oz * 10),
        Math.round(wOffX * 10), Math.round(wOffZ * 10),
        effReaches.length, places?.length ?? 0,
      ];
      if (Array.isArray(snapshot?.harborFleet)) {
        fpParts.push('H', snapshot.harborFleet.length);
        for (let i = 0; i < snapshot.harborFleet.length; i++) {
          const h = snapshot.harborFleet[i];
          if (!h) continue;
          fpParts.push(h.slot ?? i, h.id ?? '', h.shipName ?? '', h.captain?.id ?? '', h.crew?.length ?? 0);
        }
      }
      if (Array.isArray(snapshot?.ships)) {
        fpParts.push('S', snapshot.ships.length);
        for (let i = 0; i < snapshot.ships.length; i++) {
          const s = snapshot.ships[i];
          if (!s) continue;
          fpParts.push(
            s.id ?? i, s.phase ?? '', s.arch ?? s.archetype ?? s.kind ?? '',
            s.t0 ?? s.depart ?? '', s.t1 ?? s.arrive ?? '', s.until ?? '', s.waited ?? 0,
            s.tonnage ?? s.tonnes ?? s.qty ?? 0, sumCargoUnits(s.cargo), sumCargoUnits(s.load),
            s.crew?.length ?? 0, s.captain?.id ?? '', s.merchant?.id ?? '',
            s.berth ? `${Math.round(s.berth.x ?? 0)},${Math.round(s.berth.z ?? 0)}` : '',
            s.from ?? '', s.to ?? '', s.points?.length ?? 0,
          );
        }
      }
      if (Array.isArray(snapshot?.ferries)) {
        fpParts.push('F', snapshot.ferries.length);
        for (let i = 0; i < snapshot.ferries.length; i++) {
          const f = snapshot.ferries[i];
          if (!f) continue;
          fpParts.push(
            f.id ?? i, f.key ?? '', f.depart ?? '', f.arrive ?? '',
            f.pilot?.id ?? '', f.crew?.length ?? 0, f.phaseOffset ?? '',
            f.points?.length ?? 0, f.points?.[0] ?? '', f.points?.[1] ?? '',
          );
        }
      }
      if (Array.isArray(snapshot?.list)) {
        for (let i = 0; i < snapshot.list.length; i++) {
          const c = snapshot.list[i];
          if (!c || (c.mode !== 'sea' && c.mode !== 'river')) continue;
          fpParts.push(
            'L', c.key ?? i, c.mode, c.depart ?? '', c.arrive ?? '',
            c.qty ?? 0, c.phaseOffset ?? 0, c.points?.length ?? 0, c.points?.[0] ?? '', c.points?.[1] ?? '',
          );
        }
      }
      if (Array.isArray(snapshot?.riverBoats)) {
        fpParts.push('R', snapshot.riverBoats.length);
        for (let i = 0; i < snapshot.riverBoats.length; i++) {
          const b = snapshot.riverBoats[i];
          if (!b) continue;
          fpParts.push(
            b.id ?? i, b.riverIdx ?? b.reach ?? '', b.phase ?? '', b.depart ?? '', b.arrive ?? '',
            b.good ?? '', b.qty ?? 0, b.from ?? '', b.to ?? '',
            b.pilot?.id ?? '', b.crew?.length ?? 0, b.points?.length ?? 0,
          );
        }
      }
      if (Array.isArray(lastContext?.bridges) && lastContext.bridges.length > 0) {
        fpParts.push('B', bridgesSignature(lastContext.bridges));
      }
      const nextFp = fpParts.join('|');
      const sameRefs = !reachesChanged
        && sameArrRef(places, cachedPlacesRef)
        && (lastContext?.port ?? null) === cachedPortRef
        && (lastContext?.region ?? null) === cachedRegionRef
        && sameArrRef(lastContext?.bridges ?? null, cachedBridgesRef)
        && (lastContext?.heights ?? null) === cachedHeightsRef;
      if (nextFp === lastTrafficFingerprint && sameRefs && routes.length > 0 && vessels.length > 0) {
        if (Number.isFinite(snapshot?.day)) boardDay = snapshot.day;
        return;
      }
      lastTrafficFingerprint = nextFp;
      cachedPlacesRef = places;
      cachedPortRef = lastContext?.port ?? null;
      cachedRegionRef = lastContext?.region ?? null;
      cachedBridgesRef = lastContext?.bridges ?? null;
      cachedHeightsRef = lastContext?.heights ?? null;
      routes = buildTradeVesselRoutes(snapshot, origin, { riverReaches: effReaches, places, ...(lastContext || {}) });
      lastUploadTime = -Infinity;
      lastOrderTime = -Infinity;
      orderAccumDt = 0;
      if (Number.isFinite(snapshot?.day)) boardDay = snapshot.day;
      rebuildVesselsFromRoutes();
    },
    locate() {
      const rotLocal = (lx, ly, lz, yaw, pitch, roll) => {
        const cr = Math.cos(roll), sr = Math.sin(roll);
        const cp = Math.cos(pitch), sp = Math.sin(pitch);
        const ch = Math.cos(yaw), sh = Math.sin(yaw);
        const xx = cr * lx - sr * ly;
        const yy = sr * lx + cr * ly;
        const yp = cp * yy - sp * lz;
        const zp = sp * yy + cp * lz;
        return [ch * xx - sh * zp, yp, sh * xx + ch * zp];
      };
      return vessels.map((v) => {
        const effY = Number.isFinite(v.boat?.heave) ? v.boat.heave : v.ai.y;
        const effPitch = Number.isFinite(v.boat?.pitch) ? v.boat.pitch : v.ai.pitch;
        const effRoll = Number.isFinite(v.boat?.roll) ? v.boat.roll : v.ai.roll;
        const r = v.route;
        const shipLabel = r.shipName || r.id;
        const portSuffix = r.homePort ? ` of ${r.homePort}` : '';
        const actionVerb = v.boat?.aground
          ? 'stranded aground aboard'
          : r.phase === 'dock'
            ? 'at anchor aboard'
            : r.phase === 'out'
              ? 'putting to sea aboard'
              : r.mode === 'river'
                ? 'working river passage aboard'
                : 'sailing aboard';
        const deckPeople = [];
        if (!v.boat?.damage?.sunk && Array.isArray(v.arch?.deckStations)) {
          const crewList = Array.isArray(r.crew) && r.crew.length
            ? r.crew
            : (Array.isArray(r.oarsmen) ? r.oarsmen : []);
          for (const st of v.arch.deckStations) {
            let soul = null;
            let duty = '';
            if (st.station === 'captain') {
              soul = r.captain ?? r.pilot ?? null;
              duty = `commanding ${shipLabel}${portSuffix}`;
            } else if (st.station === 'pilot') {
              soul = r.pilot ?? r.captain ?? null;
              duty = `piloting ${shipLabel}${portSuffix}`;
            } else if (st.station === 'merchant') {
              soul = r.merchant ?? null;
              duty = `tending cargo manifest ${actionVerb} ${shipLabel}${portSuffix}`;
            } else if (st.station.startsWith('crew:')) {
              const ci = Number(st.station.slice(5)) | 0;
              soul = crewList[ci] ?? null;
              duty = `${soul?.role || 'mariner'} ${actionVerb} ${shipLabel}${portSuffix}`;
            }
            if (!soul || soul.id == null) continue;
            const [wx, wy, wz] = rotLocal(
              st.localMetres[0] * v.scaleMul,
              st.localMetres[1] * v.scaleMul,
              st.localMetres[2] * v.scaleMul,
              v.ai.yaw,
              effPitch,
              effRoll,
            );
            deckPeople.push({
              soul,
              station: st.station,
              role: st.role,
              poseKind: st.poseKind,
              vesselId: r.id,
              shipName: shipLabel,
              homePort: r.homePort || '',
              shipKind: r.kind || v.arch.label,
              phase: r.phase,
              x: v.ai.x + wx,
              y: effY + wy,
              z: v.ai.z + wz,
              doing: duty,
            });
          }
        }
        const dmg = v.boat?.damage;
        return {
          x: v.ai.x,
          y: effY,
          z: v.ai.z,
          worldX: v.boat?.x ?? (v.ai.x + worldOffsetX),
          worldZ: v.boat?.z ?? (v.ai.z + worldOffsetZ),
          yaw: v.ai.yaw,
          heading: (v.ai.yaw * 180) / Math.PI,
          pitch: effPitch,
          roll: effRoll,
          bowDir: [Math.sin(v.ai.yaw), -Math.cos(v.ai.yaw)],
          scale: v.scaleMul,
          archetype: v.archIndex,
          archLabel: v.arch.label,
          speed: v.ai.speed,
          motion: v.ai.motion,
          sailSet: v.ai.sailSet,
          aiState: v.ai.state,
          tacking: v.ai.tacking,
          etaDays: v.ai.etaDays,
          id: r.id,
          mode: r.mode,
          phase: r.phase,
          phaseRad: v.ai.phaseRad,
          shipName: r.shipName || '',
          homePort: r.homePort || '',
          kind: r.kind || v.arch.label,
          tonnage: r.tonnage || 0,
          draft: v.boat?.draft ?? v.arch.draft,
          lightDraft: +(v.lightDraft ?? v.arch.draft).toFixed(3),
          sinkage: +(v.hydroSinkage ?? 0).toFixed(3),
          maxAirDraft: v.boat?.maxAirDraft ?? v.arch.maxAirDraftMetres,
          waterY: v.boat?.waterY ?? effY,
          bedY: v.boat?.bedY ?? -12,
          waterDepth: v.boat?.waterDepth ?? 12,
          channelHw: Number.isFinite(v.ai.channelHw) ? +v.ai.channelHw.toFixed(3) : null,
          crossTrackM: Number.isFinite(v.ai.crossTrackM) ? +v.ai.crossTrackM.toFixed(3) : 0,
          aground: Boolean(v.boat?.aground),
          dismastedByBridge: Boolean(v.boat?.dismastedByBridge),
          mastIntegrity: typeof dmg?.mastIntegrity === 'number'
            ? dmg.mastIntegrity
            : Math.max(dmg?.mastIntegrity?.fore ?? 1, dmg?.mastIntegrity?.main ?? 1, dmg?.mastIntegrity?.mizzen ?? 1),
          floodingTonnes: +(dmg?.floodingTonnes ?? 0).toFixed(2),
          holesCount: dmg?.holes?.length ?? 0,
          sunk: Boolean(dmg?.sunk),
          cargo: r.cargo ?? {},
          load: r.load ?? {},
          captain: r.captain ?? null,
          merchant: r.merchant ?? null,
          crew: Array.isArray(r.crew) ? r.crew : [],
          pilot: r.pilot ?? null,
          oarsmen: r.oarsmen ?? 0,
          deckPeople,
        };
      });
    },
    getWakeSources(center = null, maxCount = 24) {
      const cap = Math.max(0, Math.min(24, maxCount | 0));
      wakeOutScratch.length = 0;
      if (!cap || !vessels.length) return wakeOutScratch;
      const cx = Number(center?.x ?? center?.[0]);
      const cz = Number(center?.z ?? center?.[2] ?? center?.[1]);
      const hasCenter = Number.isFinite(cx) && Number.isFinite(cz);
      wakeCandActive.length = 0;
      let poolIdx = 0;
      for (let i = 0; i < vessels.length && poolIdx < wakeCandPool.length; i++) {
        const v = vessels[i];
        const dmg = v.boat?.damage;
        if (dmg?.sunk || v.boat?.aground || (v.boat?.waterY ?? 0) <= -500) continue;
        let vx = Number.isFinite(v.ai.vx) ? v.ai.vx : Math.sin(v.ai.yaw) * (v.ai.speed || 0);
        let vz = Number.isFinite(v.ai.vz) ? v.ai.vz : -Math.cos(v.ai.yaw) * (v.ai.speed || 0);
        let speed = Math.hypot(vx, vz);
        if (speed < 1e-4 && (v.ai.speed || 0) > 0.20) {
          vx = Math.sin(v.ai.yaw) * v.ai.speed;
          vz = -Math.cos(v.ai.yaw) * v.ai.speed;
          speed = v.ai.speed;
        }
        if (speed <= 0.20) continue;
        const wx = v.boat?.x ?? (v.ai.x + worldOffsetX);
        const wz = v.boat?.z ?? (v.ai.z + worldOffsetZ);
        if (!Number.isFinite(wx) || !Number.isFinite(wz)) continue;
        const slot = wakeCandPool[poolIdx++];
        slot.dSq = hasCenter ? ((wx - cx) * (wx - cx) + (wz - cz) * (wz - cz)) : i;
        const d = slot.desc;
        d.x = wx;
        d.z = wz;
        d.vx = vx;
        d.vz = vz;
        d.length = v.boat.length;
        d.beam = v.boat.beam;
        d.draft = v.boat.draft;
        d.displacement = +((v.boat.mass || 12000) / 1000).toFixed(2);
        d.isRiver = v.route?.mode === 'river';
        wakeCandActive.push(slot);
      }
      if (hasCenter && wakeCandActive.length > 1) {
        wakeCandActive.sort((a, b) => a.dSq - b.dSq);
      }
      for (let i = 0; i < wakeCandActive.length && i < cap; i++) wakeOutScratch.push(wakeCandActive[i].desc);
      return wakeOutScratch;
    },
    consumeDirtySync() {
      const dirty = dirtySyncFlag;
      dirtySyncFlag = false;
      return dirty;
    },
    getMaritimeReport() {
      const ships = [];
      const caravans = [];
      const riverBoats = [];
      const ferries = [];
      for (const v of vessels) {
        if (v.retiring) continue;
        const entry = {
          state: v.ai.state,
          progress: v.ai.progress,
          etaDays: v.ai.etaDays,
          heldByWeather: v.ai.heldByWeather,
          aground: Boolean(v.boat.aground),
          sunk: Boolean(v.boat.damage?.sunk),
          arrivedLeg: Boolean(v.ai.arrivedLeg),
          dockDwellSec: v.ai.dockDwellSec || 0,
          ...(v.route.pilot ? { pilot: v.route.pilot } : {}),
        };
        if (v.route.shipId != null) {
          ships.push({ ...entry, id: v.route.shipId, berthIndex: v.route.bi ?? -1 });
        } else if (v.route.ferryId != null) {
          ferries.push({ ...entry, id: v.route.ferryId, key: v.route.caravanKey ?? null });
        } else if (v.route.riverBoatId != null) {
          riverBoats.push({ ...entry, id: v.route.riverBoatId });
        } else if (Array.isArray(v.route.caravanKeys) && v.route.caravanKeys.length > 0) {
          for (const ck of v.route.caravanKeys) caravans.push({ ...entry, key: ck });
        } else if (v.route.caravanKey != null) {
          caravans.push({ ...entry, key: v.route.caravanKey });
        }
      }
      const wv = lastEnv?.windVec ?? [8, 0];
      return {
        ...(boardDay > 0 ? { day: Math.floor(boardDay) } : {}),
        storm: Boolean(lastEnv?.storm),
        windSpeed: Math.hypot(wv[0] ?? 0, wv[1] ?? 0),
        ships,
        caravans,
        riverBoats,
        ferries,
      };
    },
    getTargetVessels() {
      targetVesselsScratch.length = 0;
      for (let i = 0; i < vessels.length; i++) {
        const v = vessels[i];
        const dmg = v.boat.damage;
        if (dmg.settledWreck && v.boat.heave < (v.boat.target?.heave ?? 0) - 12) continue;
        targetVesselsScratch.push(v.boat);
      }
      return targetVesselsScratch;
    },
    getCargoVesselStates() {
      const out = cargoStatesScratch;
      let n = 0;
      for (let i = 0; i < vessels.length; i++) {
        const v = vessels[i];
        const b = v?.boat;
        if (!b || !v.arch) continue;
        const sunk = Boolean(b.damage?.sunk || b.damage?.settledWreck || v.ai?.state === 'sunk');
        if (sunk) continue;
        let rec = out[n];
        if (!rec) rec = out[n] = { x: 0, z: 0, heave: 0, heading: 0, pitch: 0, roll: 0, sx: 1, sy: 1, sz: 1, archIndex: 0, intactSlot: -1, provFill: 0.65, cargoFill: 0.55, cargoMask: 0, sunk: false, seed: 0 };
        const sm = v.scaleMul ?? 1;
        const ds = v.arch.designScale ?? [1, 1, 1];
        rec.x = b.x ?? 0;
        rec.z = b.z ?? 0;
        rec.heave = b.heave ?? 0;
        rec.heading = b.heading ?? 0;
        rec.pitch = b.pitch ?? 0;
        rec.roll = b.roll ?? 0;
        rec.sx = ds[0] * sm;
        rec.sy = ds[1] * sm;
        rec.sz = ds[2] * sm;
        rec.archIndex = v.archIndex ?? v.arch.index ?? 0;
        rec.intactSlot = (v.intactSlot != null && v.intactSlot !== (0xFFFFFFFF >>> 0)) ? v.intactSlot : -1;
        const fill = Number.isFinite(b.cargoFill) ? b.cargoFill : 0.6;
        rec.cargoFill = fill;
        rec.provFill = Math.max(0.25, Math.min(1.0, 0.35 + 0.6 * fill));
        rec.cargoMask = 0;
        rec.sunk = false;
        rec.seed = (i * 131 + 17) & 0xffff;
        n++;
      }
      out.length = n;
      return out;
    },
    getCargoRecordsBinding() {
      return { buffer: scene?.records ?? null, worldOffsetX, worldOffsetZ };
    },
    getWorldFires() {
      worldFiresScratch.length = 0;
      for (let i = 0; i < vessels.length; i++) {
        const wf = vessels[i].boat.damage?.worldFires;
        if (wf?.length) {
          for (let j = 0; j < wf.length; j++) worldFiresScratch.push(wf[j]);
        }
      }
      return worldFiresScratch;
    },
    setVisualOverride(ov = null) {
      visualOverride = ov ? { ...ov } : null;
    },
    setBoardClock(day, rate, elapsedSec = NaN) {
      if (Number.isFinite(day)) boardDay = day;
      if (Number.isFinite(rate)) daysPerSecond = rate;
      if (Number.isFinite(elapsedSec)) { simElapsedSec = elapsedSec; hasSimClock = true; }
    },
    stepSimulation(dt, simTime, windOrEnv = 8, terrain = null) {
      if (Number.isFinite(simTime)) { simElapsedSec = simTime; hasSimClock = true; }
      if (typeof windOrEnv === 'number') {
        lastEnv = { windVec: [windOrEnv, 0], storm: windOrEnv >= 15, avoidVessels: null };
      } else if (windOrEnv && typeof windOrEnv === 'object') {
        const spd = windOrEnv.windSpeed ?? 8;
        const dir = windOrEnv.windDir ?? 0;
        const wv = Array.isArray(windOrEnv.windVec) ? windOrEnv.windVec : [Math.cos(dir) * spd, Math.sin(dir) * spd];
        lastEnv = {
          windVec: wv,
          storm: Boolean(windOrEnv.storm ?? spd >= 15),
          avoidVessels: windOrEnv.avoidVessels ?? null,
          ...(Number.isFinite(windOrEnv.swellDir) ? { swellDir: windOrEnv.swellDir } : {}),
        };
      }
      updateAllVessels(dt, simElapsedSec, terrain, true, lastEnv);
    },
    setWorldOffset(nx = 0, nz = 0) {
      const fx = Number.isFinite(nx) ? nx : 0;
      const fz = Number.isFinite(nz) ? nz : 0;
      if (fx === worldOffsetX && fz === worldOffsetZ) return;
      worldOffsetX = fx;
      worldOffsetZ = fz;
      lastOrderTime = -Infinity;
      for (let i = 0; i < vessels.length; i++) {
        vessels[i].boat.x = vessels[i].ai.x + worldOffsetX;
        vessels[i].boat.z = vessels[i].ai.z + worldOffsetZ;
      }
      scene?.setWorldOffset(worldOffsetX, worldOffsetZ);
    },
    resetWaves() {
      for (let i = 0; i < vessels.length; i++) vessels[i].hydroInitialized = false;
      lastOrderTime = -Infinity;
      lastUploadTime = -Infinity;
    },
    rebind(nextResources) {
      resources = nextResources;
      if (tvCards && clouds) {
        tvCards.bindings = createContinuumCardSceneBindings({ device, renderer: tvCards.renderer, resources, clouds });
      }
      // A new frame or land shadow uniform: the scene is laid again over them, its records carried across.
      if (bufferOf(resources, 0) !== sceneFrame || bufferOf(resources, 19) !== sceneShadow) relayScene();
      else {
        regroup();
        if (tvCards) scene?.setCards(tvCards.atlas, tvCards.renderer, tvCards.bindings);
        waveBindGroups = makeWaveBindGroups(resources);
      }
      rebuildDeckCrewPlaceGroup(resources);
      for (const v of vessels) {
        if (v.damaged) bindDamagedPose(v);
      }
    },
    encode(pass) {
      // Each damaged vessel's run of the pose buffer: her scarred assembly posed (oars, helm, canvas), then her shards
      // flown from it. The fracture pass moves the posed vertices in place, so the rest pose comes first whenever it runs.
      for (const v of vessels) {
        const d = v.damaged;
        if (!d?.ready) continue;
        if (!d.needsRestCopy && !d.fractureGPU.active) continue;
        d.needsRestCopy = false;
        pass.setPipeline(damagedPipes.restPosePipe);
        pass.setBindGroup(0, d.poseBindGroup);
        pass.dispatchWorkgroups(Math.ceil(shipData.assemblies[v.archIndex].vertexCount / 64));
        d.fractureGPU.encode(pass);
      }
      if (wavePipe && waveBindGroups && waveCoastalGroup && activeWaveVesselCount > 0) {
        const swIdx = resolvedSurfaceWaves?.views?.length >= 2 ? (resolvedSurfaceWaves.current & 1) : 0;
        const wbg = waveBindGroups[swIdx] ?? waveBindGroups[0];
        if (wbg) {
          pass.setPipeline(wavePipe);
          pass.setBindGroup(0, wbg);
          pass.setBindGroup(1, waveCoastalGroup);
          pass.dispatchWorkgroups(Math.ceil(activeWaveVesselCount / 64));
          for (let vi = 0; vi < vessels.length; vi++) {
            vessels[vi].hydroInitialized = true;
          }
          hasEncodedGpuOnce = true;
        }
      }
      // Every vessel cut from the records the wave pass just stood: each into the lists the draws read.
      scene.setWorldOffset(worldOffsetX, worldOffsetZ);
      scene.setCount(sentIntact);
      scene.encode(pass);
      shadowPartition?.encode(pass);
      // Deck hands: their counts emptied, everyone in sight placed from the vessels the wave pass just posed, each body's
      // people posed, then each body's cut, as many workgroups as the placing pass kept.
      if (deckCompany?.placeGroup && activeDeckSoulCount > 0) {
        const c = deckCompany;
        c.batches.forEach((batch, b) => batch?.update(c.runs[b].people));
        pass.setPipeline(deckPrograms.reset);
        pass.setBindGroup(0, c.resetGroup);
        pass.dispatchWorkgroups(1);
        pass.setPipeline(deckPrograms.place);
        pass.setBindGroup(0, c.placeGroup);
        pass.dispatchWorkgroups(Math.ceil(activeCrewVessels * MAX_DECK_STATIONS_PER_VESSEL / 64));
        for (const poser of c.posers) poser.encode(pass);
        for (const batch of c.batches) batch?.encodeSelect(pass);
        crewEncoded = true;
      }
    },
    // Seen from under the water: every vessel and her deck crew through the water's own capture.
    drawSubmerged(pass, above = false) {
      under?.draw(pass, [scene], above);
      if (crewEncoded && deckCompany?.batches?.length) {
        for (const batch of deckCompany.batches) batch?.drawSubmerged?.(pass, above);
      }
    },
    draw(pass, elapsedSec = NaN) {
      const t = Number.isFinite(elapsedSec) ? elapsedSec : (hasSimClock ? simElapsedSec : performance.now() * 0.001);
      if (!hasSimClock || Number.isFinite(elapsedSec)) {
        updateAllVessels(0, t, null, false, lastEnv);
      }
      // Opaque, with no discard: masked visibility prepass lays exact per-sample depth (with damaged holes/tears cut),
      // then shading runs at depthCompare: 'equal' with zero @builtin(sample_mask) and full hardware Early-Z/HSR.
      scene.draw(pass, sceneGroup, shadeGroup, visibilityOwn);

      // Deck hands, opaque with the rest: no discard, so the GPU shades only what shows.
      if (crewEncoded && deckCompany) {
        for (const batch of deckCompany.batches) batch.drawOpaque(pass);
      }
    },
    // The indirect draws draw() submits in the main scene pass this frame, for the continuum census
    // (js/continuum-census.js). Every vessel is drawn through them; none is sized on the CPU.
    continuumDraws() {
      return [...scene.continuumDraws(), ...(shadowPartition ? shadowPartition.continuumDraws() : [])];
    },
    // The scene and its buffers, for whoever reads them back (tests): its records, lists, draws and pose buffer.
    get continuum() {
      return { scene, records: scene.records, list: scene.list, draws: scene.draws, lists: scene.lists, poses, count: sentIntact, bodies: shipBodyIds };
    },
    // The deck hands' own draws, for the census's one family of people (js/main.js).
    peopleDraws() {
      return crewEncoded && deckCompany ? deckCompany.batches.flatMap((batch) => batch.continuumDraws()) : [];
    },
    // The deck hands' bodies (each that has come, drawn through the continuum), and the counts their placing pass
    // keeps, for whoever reads them back.
    get deckCrew() {
      return deckCompany
        ? { bodies: deckCompany.runs.map((run) => ({ id: run.id, continuum: true, first: run.first, capacity: run.capacity })), counts: crewCountsBuffer }
        : null;
    },
    // Every vessel's coarse cut casts her shadow, a damaged one's clusters on her posed run: with `cloth` her canvas into
    // the land's canvas map, else all the rest of her, then the deck hands', into its solid map (js/shadows.js).
    drawShadow(pass, cloth = false) {
      scene.drawShadow(pass, {
        part: cloth ? 'canvas' : 'solid',
        drawClusters: shadowPartition ? (p) => shadowPartition.draw(p, cloth ? 'shadowCanvas' : 'shadowSolid', 'shadow') : null,
      });
      if (!cloth && crewEncoded && deckCompany) {
        for (const batch of deckCompany.batches) batch.drawShadow(pass);
      }
    },
    // Whether any vessel is out to cast canvas.
    get casting() { return Boolean(scene.count); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const v of vessels) destroyVesselDamaged(v);
      shadowPartition?.destroy();
      shipClusterClasses?.destroy();
      for (const assets of fractureAssetsByArch.values()) releaseShipFractureAssets(assets);
      fractureAssetsByArch.clear();
      disposeDeckCompany(true);
      flushRetired();
      for (const b of deckOwned) b?.destroy?.();
      deckOwned.length = 0;
      deckHull?.destroy?.();
      tvCards?.atlas?.destroy?.();
      tvCards = null;
      scene.destroy();
      for (const b of [
        atlas, poses, hullDamageBuffer, waveParamsBuffer, vesselWaveInputBuffer, vesselHydroStateBuffer, swUniformFallbackBuffer, coastalWindowFallbackBuffer, nearShadowFallbackBuf,
        crewConfigBuffer, crewSrcInstancesBuffer, crewStationsBuffer, crewLooksBuffer,
        crewCountsBuffer, crewMoistureBuffer,
      ]) b?.destroy?.();
      seaDispFallbackTex?.destroy?.();
      swFallbackTex?.destroy?.();
      coastalFallbackTex?.destroy?.();
      oakFallback.tex?.destroy?.();
      routes = [];
      vessels = [];
    },
  };
}
