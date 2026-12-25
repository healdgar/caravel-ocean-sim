// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Dynamic shipboard provisions, deck fittings, and cargo-hold stowage for playable ships and
// nearby AI trade vessels. Builds deterministic static slot tables once per ship layout and runs
// a single GPU compute pass (js/wgsl/vessel-cargo.js) writing ContinuumRecords directly into
// the shared prop-continuum scene (AGENTS.md rules 1-3).
import { boatRotate } from './boat.js';
import { shipContinuumTurn } from './ship-continuum.js';
import { vesselHull, vesselVerticalScale, modelDeck, modelDeckWidth } from './hull.js';
import { ADDITIONAL_DESIGNS } from './models/additional.js';
import { LATER_SAIL_DESIGNS } from './models/later-sail.js';
import { ROWING_DESIGNS } from './models/rowing.js';
import { VICTORY_DESIGN, victorySheer } from './models/victory.js';
import { PROP_MODELS } from './port-props.js';
import { propContinuumProp } from './prop-continuum.js';
import {
  VESSEL_CARGO_CAT, VESSEL_CARGO_GPU_RECORD_FLAG, VESSEL_CARGO_HULL_FLOATS, VESSEL_CARGO_MAX_HULLS, VESSEL_CARGO_MAX_SLOTS,
  VESSEL_CARGO_SLOT_FLOATS, vesselCargoPlaceWGSL,
} from './wgsl/vessel-cargo.js';

const VC_D2R = Math.PI / 180;
const VC_TRADE_CARGO_RANGE_M = 750;
const VC_TRADE_MAX_NEARBY = VESSEL_CARGO_MAX_HULLS - 1;
const VC_TRADE_SLOTS_PER_VESSEL = 12;
const VC_PLAYER_SLOT_BUDGET = 64;

const VC_COMMODITY_GRAIN_RE = /grain|wheat|barley|flour|rye|oat|biscuit|corn|maize|rice|meal/i;
const VC_COMMODITY_LIQUID_RE = /wine|oil|rum|ale|beer|vinegar|water|fish|salt|beef|pork|tallow|pitch|tar|honey/i;
const VC_COMMODITY_CLOTH_RE = /cloth|wool|linen|silk|cotton|canvas|velvet|tapestry|sail|hemp|flax|hide|leather/i;

// Convert an orthonormal right-handed 3x3 basis (columns right, up, back) to unit quaternion [x, y, z, w].
export function basisToQuaternion(right, up, back, out = new Float32Array(4)) {
  const m00 = right[0], m01 = up[0], m02 = back[0];
  const m10 = right[1], m11 = up[1], m12 = back[1];
  const m20 = right[2], m21 = up[2], m22 = back[2];
  const tr = m00 + m11 + m22;
  let x, y, z, w;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1.0);
    w = 0.25 / s;
    x = (m21 - m12) * s;
    y = (m02 - m20) * s;
    z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m00 - m11 - m22);
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m11 - m00 - m22);
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = 2.0 * Math.sqrt(1.0 + m22 - m00 - m11);
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const len = Math.hypot(x, y, z, w) || 1;
  out[0] = x / len; out[1] = y / len; out[2] = z / len; out[3] = w / len;
  return out;
}

export function shipPoseQuaternion(headingRad, pitchRad, rollRad, out = new Float32Array(4)) {
  // Use the single canonical analytic quaternion shared by vessel-continuum.js & trade-vessels.js
  // (exact boatRotate parity to 1e-15 across all 360° headings, pitches, and rolls).
  const q = shipContinuumTurn(headingRad, pitchRad, rollRad);
  out[0] = q[0]; out[1] = q[1]; out[2] = q[2]; out[3] = q[3];
  return out;
}

// Compute a 4-bit commodity class mask from a live cargo map/object ({ grain: 12, wine: 8, ... }).
export function cargoCommodityMask(cargoObj) {
  if (!cargoObj || typeof cargoObj !== 'object') return 0;
  let mask = 0;
  for (const [key, qty] of Object.entries(cargoObj)) {
    const n = typeof qty === 'number' ? qty : Number(qty?.tonnes ?? qty?.qty ?? qty?.amount ?? 0);
    if (!(n > 0)) continue;
    if (VC_COMMODITY_GRAIN_RE.test(key)) mask |= 1;
    else if (VC_COMMODITY_LIQUID_RE.test(key)) mask |= 2;
    else if (VC_COMMODITY_CLOTH_RE.test(key)) mask |= 4;
    else mask |= 8;
  }
  return mask;
}

function getVesselCargoPropIds() {
  const ids = {};
  for (const name of [
    'oak-barrel', 'cargo-crate', 'rope-coil', 'grain-sacks', 'wicker-basket', 'water-amphora',
    'chicken-coop', 'ships-chest', 'wooden-bucket', 'anchor-buoy', 'cloth-bale', 'spare-spars',
  ]) {
    ids[name] = propContinuumProp(name);
  }
  return ids;
}

// Build physical deck + hold slot specifications in hull design coordinates for any playable vessel.
// Every deck slot sits clear of crew stations, stair lanes, gun recoil, masts, and hatch coamings;
// every hold slot sits on the real framed hold sole directly visible through the open hatch grating.
export function buildPlayerVesselCargoSlots(modelId = 'nina') {
  const slots = [];
  const add = (prop, x, y, z, { yaw = 0, scale = 1, cat = VESSEL_CARGO_CAT.FITTING, threshold = 0, deck = false, variant = 0 } = {}) => {
    slots.push({ prop, x, y, z, yaw, scale, cat, threshold, deck, variant });
  };
  const CAT = VESSEL_CARGO_CAT;

  if (modelId === 'nina') {
    const dk = (z) => modelDeck('nina', z);
    const dw = (z) => modelDeckWidth('nina', z);
    const holdY = -0.32;

    // 1. Open main hatch hold interior (directly under x in [-0.44, 0.44], z in [-3.61, -2.69]).
    // Base provisions visible even on Day 0 (water & salt beef stowed low in the hold):
    add('oak-barrel', -0.22, holdY, -3.32, { yaw: 0.3, scale: 0.92, cat: CAT.PROVISION, threshold: 0.12 });
    add('oak-barrel', 0.22, holdY, -3.30, { yaw: -0.5, scale: 0.92, cat: CAT.PROVISION, threshold: 0.28 });
    add('grain-sacks', -0.26, holdY, -2.96, { yaw: 0.8, scale: 0.92, cat: CAT.PROVISION, threshold: 0.42 });
    add('water-amphora', 0.34, holdY, -2.92, { yaw: 0.2, scale: 0.90, cat: CAT.PROVISION, threshold: 0.56 });
    // Dynamic trade cargo filling the hold beneath & around the hatch grating as cargoTonnes grows:
    const holdCargo = [
      ['cargo-crate', 0.00, holdY, -3.02, 0.12, 0.92, 0.04],
      ['cloth-bale', -0.56, holdY, -3.22, 0.45, 0.88, 0.10],
      ['oak-barrel', 0.56, holdY, -3.20, -0.3, 0.92, 0.18],
      ['grain-sacks', -0.52, holdY, -2.76, 1.1, 0.92, 0.26],
      ['cargo-crate', 0.52, holdY, -2.78, -0.2, 0.90, 0.34],
      ['cloth-bale', 0.00, holdY, -3.52, 0.05, 0.88, 0.42],
      ['water-amphora', -0.28, holdY, -2.52, 0.7, 0.90, 0.50],
      ['oak-barrel', 0.28, holdY, -2.50, -0.4, 0.92, 0.58],
      // Second tier stacked squarely over the lower tier right below the oak grating (catches daylight through hatch):
      ['cargo-crate', -0.18, holdY + 0.45, -3.22, 0.25, 0.90, 0.42],
      ['cloth-bale', 0.20, holdY + 0.45, -3.14, -0.18, 0.88, 0.52],
      ['grain-sacks', 0.02, holdY + 0.44, -2.92, 0.62, 0.88, 0.62],
    ];
    holdCargo.forEach(([prop, x, y, z, yaw, scale, threshold], idx) =>
      add(prop, x, y, z, { yaw, scale, cat: CAT.CARGO, threshold, variant: idx }),
    );
    // Commodity-matched lashed deck-cargo stowed along the sunlit amidships dunnage bed (centerline
    // z in [-1.25, +0.95], strictly clear of crew lanes at |x|~1.0, masts at z=-1.92/+2.15, and quarterdeck guns)
    // plus the main hatch flanks: unmistakably visible from BOTH View: Deck and View: Ship as trade goods load!
    const deckCargo = [
      ['grain-sacks', -0.34, dk(-0.78), -0.78, 0.28, 1.15, 0.04],
      ['cargo-crate', 0.34, dk(-0.74), -0.74, -0.18, 1.12, 0.10],
      ['cloth-bale', -0.34, dk(-0.08), -0.08, 0.14, 1.14, 0.17],
      ['oak-barrel', 0.34, dk(-0.06), -0.06, -0.42, 1.08, 0.24],
      ['cargo-crate', -0.32, dk(0.58), 0.58, 0.08, 1.12, 0.32],
      ['cloth-bale', 0.32, dk(0.62), 0.62, -0.12, 1.12, 0.40],
      ['grain-sacks', -0.02, dk(-1.28), -1.28, 0.48, 1.14, 0.48],
      ['oak-barrel', -0.26, dk(0.92), 0.92, -0.30, 1.06, 0.56],
      ['cargo-crate', -(dw(0.45) - 0.30), dk(0.45), 0.45, 0.22, 1.04, 0.64],
      ['cloth-bale', -0.62, dk(-3.18), -3.18, 0.18, 1.00, 0.72],
      ['grain-sacks', 0.62, dk(-3.18), -3.18, -0.25, 1.00, 0.80],
    ];
    deckCargo.forEach(([prop, x, y, z, yaw, scale, threshold], idx) =>
      add(prop, x, y, z, { yaw, scale, cat: CAT.CARGO, threshold, deck: true, variant: 16 + idx }),
    );

    // 2. Deck provisions lashed snugly along clear waist & fore waterways — strictly clear of all 24 full-watch crew
    //    stations/patrols (incl. nina_w1..w8, catarina, joao, leonor, beatriz, duarte), shrouds, tackles, and spare spars:
    const provDeck = [
      ['oak-barrel', (dw(-2.96) - 0.32), dk(-2.96), -2.96, -0.3, 0.84, 0.15],
      ['oak-barrel', (dw(-3.44) - 0.32), dk(-3.44), -3.44, 0.5, 0.84, 0.32],
      ['oak-barrel', (dw(0.66) - 0.30), dk(0.66), 0.66, 0.2, 0.84, 0.50],
      ['oak-barrel', -(dw(-3.16) - 0.32), dk(-3.16), -3.16, -0.6, 0.84, 0.68],
      ['wicker-basket', -(dw(-3.72) - 0.32), dk(-3.72), -3.72, 0.4, 0.92, 0.45],
      ['water-amphora', (dw(1.30) - 0.34), dk(1.30), 1.30, -0.2, 0.88, 0.80],
    ];
    for (const [prop, x, y, z, yaw, scale, threshold] of provDeck) {
      add(prop, x, y, z, { yaw, scale, cat: CAT.PROVISION, threshold, deck: true });
    }

    // 3. Fixed shipboard working fittings (always aboard):
    add('chicken-coop', -0.68, dk(2.15), 2.15, { yaw: 0.08, scale: 0.92, cat: CAT.FITTING, deck: true });
    add('ships-chest', 0.72, dk(2.22), 2.22, { yaw: -0.14, scale: 0.92, cat: CAT.FITTING, deck: true });
    add('spare-spars', -(dw(0.86) - 0.18), dk(0.86), 0.86, { yaw: Math.PI * 0.5, scale: 0.88, cat: CAT.FITTING, deck: true });
    add('wooden-bucket', -0.46, dk(-4.48), -4.48, { yaw: 0.4, scale: 0.95, cat: CAT.FITTING, deck: true });
    add('wooden-bucket', 0.44, dk(0.35), 0.35, { yaw: -0.8, scale: 0.95, cat: CAT.FITTING, deck: true });
    add('anchor-buoy', 0.54, dk(-4.52), -4.52, { yaw: 0.55, scale: 0.88, cat: CAT.FITTING, deck: true });
    add('rope-coil', -0.58, dk(-3.88), -3.88, { yaw: 0.0, scale: 0.80, cat: CAT.FITTING, deck: true });
    add('rope-coil', 0.58, dk(1.48), 1.48, { yaw: 0.9, scale: 0.76, cat: CAT.FITTING, deck: true });
  } else if (modelId === 'pinta' || modelId === 'santa-maria') {
    const design = ADDITIONAL_DESIGNS[modelId];
    const dk = (z) => modelDeck(modelId, z);
    const dw = (z) => modelDeckWidth(modelId, z);
    const holdY = design.profile.levels[1] + 0.18;
    const hz = design.hatch.centre[2];

    // Hold provisions + trade cargo right under the open main hatch grating:
    add('oak-barrel', -0.22, holdY, hz - 0.24, { yaw: 0.2, scale: 0.95, cat: CAT.PROVISION, threshold: 0.12 });
    add('oak-barrel', 0.22, holdY, hz - 0.22, { yaw: -0.4, scale: 0.95, cat: CAT.PROVISION, threshold: 0.30 });
    add('grain-sacks', -0.24, holdY, hz + 0.14, { yaw: 0.7, scale: 0.95, cat: CAT.PROVISION, threshold: 0.48 });
    const holdCargo = [
      ['cargo-crate', 0.16, holdY, hz + 0.16, 0.15, 0.95, 0.04],
      ['cloth-bale', -0.58, holdY, hz - 0.10, 0.4, 0.92, 0.12],
      ['oak-barrel', 0.58, holdY, hz - 0.12, -0.3, 0.95, 0.20],
      ['grain-sacks', -0.54, holdY, hz + 0.28, 1.0, 0.95, 0.30],
      ['cargo-crate', 0.54, holdY, hz + 0.28, -0.2, 0.95, 0.40],
      ['water-amphora', 0.00, holdY, hz - 0.42, 0.5, 0.92, 0.50],
      ['cloth-bale', -0.14, holdY + 0.40, hz - 0.12, 0.18, 0.90, 0.48],
      ['cargo-crate', 0.22, holdY + 0.40, hz + 0.04, -0.22, 0.90, 0.60],
      ['grain-sacks', -0.02, holdY + 0.40, hz + 0.24, 0.6, 0.88, 0.74],
    ];
    holdCargo.forEach(([prop, x, y, z, yaw, scale, threshold], idx) =>
      add(prop, x, y, z, { yaw, scale, cat: CAT.CARGO, threshold, variant: idx }),
    );
    const deckCargo = [
      ['grain-sacks', -0.36, dk(hz + 1.05), hz + 1.05, 0.24, 1.14, 0.04],
      ['cargo-crate', 0.36, dk(hz + 1.05), hz + 1.05, -0.18, 1.12, 0.12],
      ['cloth-bale', -0.36, dk(hz + 1.75), hz + 1.75, 0.14, 1.12, 0.22],
      ['oak-barrel', 0.36, dk(hz + 1.75), hz + 1.75, -0.35, 1.08, 0.34],
      ['cargo-crate', -(dw(hz - 0.15) - 0.28), dk(hz - 0.15), hz - 0.15, 0.22, 1.04, 0.48],
      ['cloth-bale', (dw(hz - 0.15) - 0.28), dk(hz - 0.15), hz - 0.15, -0.22, 1.04, 0.64],
    ];
    deckCargo.forEach(([prop, x, y, z, yaw, scale, threshold], idx) =>
      add(prop, x, y, z, { yaw, scale, cat: CAT.CARGO, threshold, deck: true, variant: 16 + idx }),
    );

    // Waist deck provisions lashed snugly against bulwarks:
    const zWaistA = modelId === 'santa-maria' ? -1.10 : -1.15;
    const zWaistB = modelId === 'santa-maria' ? 0.45 : 0.65;
    add('oak-barrel', -(dw(zWaistA) - 0.22), dk(zWaistA), zWaistA, { yaw: 0.3, scale: 0.90, cat: CAT.PROVISION, threshold: 0.15, deck: true });
    add('oak-barrel', (dw(zWaistA) - 0.22), dk(zWaistA), zWaistA, { yaw: -0.3, scale: 0.90, cat: CAT.PROVISION, threshold: 0.35, deck: true });
    add('oak-barrel', -(dw(zWaistB) - 0.22), dk(zWaistB), zWaistB, { yaw: 0.5, scale: 0.90, cat: CAT.PROVISION, threshold: 0.55, deck: true });
    add('oak-barrel', (dw(zWaistB) - 0.22), dk(zWaistB), zWaistB, { yaw: -0.6, scale: 0.90, cat: CAT.PROVISION, threshold: 0.72, deck: true });
    add('water-amphora', -(dw(zWaistB + 0.35) - 0.24), dk(zWaistB + 0.35), zWaistB + 0.35, { yaw: 0.2, scale: 0.92, cat: CAT.PROVISION, threshold: 0.82, deck: true });

    // Fixed deck fittings:
    const aftZ = modelId === 'santa-maria' ? 1.68 : 2.28;
    add('chicken-coop', -0.78, dk(aftZ), aftZ, { yaw: 0.1, scale: 0.96, cat: CAT.FITTING, deck: true });
    add('ships-chest', 0.78, dk(aftZ), aftZ, { yaw: -0.1, scale: 0.96, cat: CAT.FITTING, deck: true });
    add('spare-spars', dw(-0.45) - 0.18, dk(-0.45), -0.45, { yaw: Math.PI * 0.5, scale: 0.95, cat: CAT.FITTING, deck: true });
    add('wooden-bucket', -0.42, dk(0.18), 0.18, { yaw: 0.3, scale: 1.0, cat: CAT.FITTING, deck: true });
    add('wooden-bucket', 0.42, dk(hz - 0.72), hz - 0.72, { yaw: -0.6, scale: 1.0, cat: CAT.FITTING, deck: true });
    add('anchor-buoy', 0.52, dk(-4.75), -4.75, { yaw: 0.4, scale: 0.94, cat: CAT.FITTING, deck: true });
    add('rope-coil', -0.56, dk(-3.92), -3.92, { yaw: 0.2, scale: 0.86, cat: CAT.FITTING, deck: true });
  } else if (modelId === 'victory') {
    const dk = (z) => modelDeck('victory', z);
    const dw = (z) => modelDeckWidth('victory', z);
    const lowerY = (z) => 0.04 + victorySheer(z);
    const midY = (z) => 0.54 + victorySheer(z);

    // Lower & middle gun deck stores directly visible through Victory's open waist hatchways (z = -1.5, 0.65):
    for (const hz of [-1.5, 0.65]) {
      add('oak-barrel', -0.14, lowerY(hz - 0.12), hz - 0.12, { yaw: 0.3, scale: 1.05, cat: CAT.PROVISION, threshold: 0.10 });
      add('oak-barrel', 0.14, lowerY(hz - 0.10), hz - 0.10, { yaw: -0.4, scale: 1.05, cat: CAT.PROVISION, threshold: 0.25 });
      add('cargo-crate', -0.14, lowerY(hz + 0.14), hz + 0.14, { yaw: 0.1, scale: 1.05, cat: CAT.CARGO, threshold: 0.06, variant: 1 });
      add('cloth-bale', 0.14, lowerY(hz + 0.14), hz + 0.14, { yaw: -0.2, scale: 1.00, cat: CAT.CARGO, threshold: 0.20, variant: 2 });
      add('grain-sacks', -0.42, midY(hz - 0.06), hz - 0.06, { yaw: 0.6, scale: 1.02, cat: CAT.CARGO, threshold: 0.36, variant: 3 });
      add('oak-barrel', 0.42, midY(hz + 0.06), hz + 0.06, { yaw: -0.5, scale: 1.02, cat: CAT.PROVISION, threshold: 0.48 });
    }
    // Weather deck naval fittings & provisions:
    add('wooden-bucket', -0.34, dk(-4.85), -4.85, { yaw: 0.2, scale: 1.05, cat: CAT.FITTING, deck: true });
    add('wooden-bucket', 0.34, dk(2.68), 2.68, { yaw: -0.7, scale: 1.05, cat: CAT.FITTING, deck: true });
    add('rope-coil', -0.54, dk(-4.35), -4.35, { yaw: 0.0, scale: 1.0, cat: CAT.FITTING, deck: true });
    add('rope-coil', 0.54, dk(1.92), 1.92, { yaw: 0.8, scale: 1.0, cat: CAT.FITTING, deck: true });
    add('anchor-buoy', 0.56, dk(-4.92), -4.92, { yaw: 0.5, scale: 1.05, cat: CAT.FITTING, deck: true });
    add('chicken-coop', -0.68, dk(1.25), 1.25, { yaw: 0.05, scale: 1.05, cat: CAT.FITTING, deck: true });
    add('ships-chest', 0.68, dk(1.25), 1.25, { yaw: -0.05, scale: 1.05, cat: CAT.FITTING, deck: true });
    add('spare-spars', dw(-0.55) - 0.20, dk(-0.55), -0.55, { yaw: Math.PI * 0.5, scale: 1.25, cat: CAT.FITTING, deck: true });
    add('oak-barrel', -(dw(-2.25) - 0.22), dk(-2.25), -2.25, { yaw: 0.2, scale: 1.05, cat: CAT.PROVISION, threshold: 0.20, deck: true });
    add('oak-barrel', (dw(-2.25) - 0.22), dk(-2.25), -2.25, { yaw: -0.3, scale: 1.05, cat: CAT.PROVISION, threshold: 0.45, deck: true });
    add('cargo-crate', -(dw(-1.55) - 0.26), dk(-1.55), -1.55, { yaw: 0.15, scale: 1.04, cat: CAT.CARGO, threshold: 0.06, deck: true, variant: 20 });
    add('cloth-bale', (dw(-1.55) - 0.26), dk(-1.55), -1.55, { yaw: -0.2, scale: 1.02, cat: CAT.CARGO, threshold: 0.18, deck: true, variant: 21 });
    add('grain-sacks', -(dw(0.42) - 0.26), dk(0.42), 0.42, { yaw: 0.45, scale: 1.04, cat: CAT.CARGO, threshold: 0.36, deck: true, variant: 22 });
    add('oak-barrel', (dw(0.42) - 0.26), dk(0.42), 0.42, { yaw: -0.4, scale: 1.04, cat: CAT.CARGO, threshold: 0.56, deck: true, variant: 23 });
  } else if (modelId === 'flying-cloud') {
    const d = LATER_SAIL_DESIGNS['flying-cloud'];
    const dk = (z) => modelDeck('flying-cloud', z);
    const dw = (z) => modelDeckWidth('flying-cloud', z);
    const holdY = Math.max(d.profile.levels[0] + 0.18, d.profile.deck - 0.44);
    const hz = d.hatch.centre[2];

    // Clipper tween-deck tea chests, silk bales & provisions under the open main hatch:
    add('oak-barrel', -0.18, holdY, hz - 0.18, { yaw: 0.2, scale: 1.05, cat: CAT.PROVISION, threshold: 0.12 });
    add('oak-barrel', 0.18, holdY, hz - 0.18, { yaw: -0.3, scale: 1.05, cat: CAT.PROVISION, threshold: 0.30 });
    const holdCargo = [
      ['cargo-crate', -0.16, holdY, hz + 0.10, 0.08, 1.05, 0.04],
      ['cargo-crate', 0.16, holdY, hz + 0.10, -0.06, 1.05, 0.14],
      ['cloth-bale', -0.44, holdY, hz - 0.04, 0.35, 1.02, 0.26],
      ['grain-sacks', 0.44, holdY, hz - 0.04, -0.4, 1.05, 0.38],
      ['cargo-crate', 0.00, holdY + 0.16, hz, 0.12, 1.00, 0.56],
      ['cloth-bale', -0.18, holdY + 0.16, hz + 0.12, -0.2, 0.98, 0.72],
    ];
    holdCargo.forEach(([prop, x, y, z, yaw, scale, threshold], idx) =>
      add(prop, x, y, z, { yaw, scale, cat: CAT.CARGO, threshold, variant: idx }),
    );
    // Clipper weather-deck fittings:
    add('spare-spars', dw(-0.9) - 0.18, dk(-0.9), -0.9, { yaw: Math.PI * 0.5, scale: 1.35, cat: CAT.FITTING, deck: true });
    add('wooden-bucket', -0.36, dk(-3.8), -3.8, { yaw: 0.3, scale: 1.05, cat: CAT.FITTING, deck: true });
    add('wooden-bucket', 0.36, dk(1.45), 1.45, { yaw: -0.5, scale: 1.05, cat: CAT.FITTING, deck: true });
    add('ships-chest', -0.52, dk(1.95), 1.95, { yaw: 0.12, scale: 1.05, cat: CAT.FITTING, deck: true });
    add('chicken-coop', 0.52, dk(1.95), 1.95, { yaw: -0.12, scale: 1.05, cat: CAT.FITTING, deck: true });
    add('rope-coil', -0.46, dk(-3.45), -3.45, { yaw: 0.0, scale: 1.0, cat: CAT.FITTING, deck: true });
    add('anchor-buoy', 0.46, dk(-4.35), -4.35, { yaw: 0.4, scale: 1.05, cat: CAT.FITTING, deck: true });
    add('oak-barrel', -(dw(-2.2) - 0.20), dk(-2.2), -2.2, { yaw: 0.2, scale: 1.05, cat: CAT.PROVISION, threshold: 0.25, deck: true });
    add('oak-barrel', (dw(-2.2) - 0.20), dk(-2.2), -2.2, { yaw: -0.2, scale: 1.05, cat: CAT.PROVISION, threshold: 0.55, deck: true });
    add('cargo-crate', -(dw(hz) - 0.24), dk(hz), hz, { yaw: 0.12, scale: 1.04, cat: CAT.CARGO, threshold: 0.06, deck: true, variant: 24 });
    add('cloth-bale', (dw(hz) - 0.24), dk(hz), hz, { yaw: -0.15, scale: 1.02, cat: CAT.CARGO, threshold: 0.20, deck: true, variant: 25 });
    add('grain-sacks', -(dw(hz + 0.65) - 0.24), dk(hz + 0.65), hz + 0.65, { yaw: 0.4, scale: 1.04, cat: CAT.CARGO, threshold: 0.40, deck: true, variant: 26 });
    add('cargo-crate', (dw(hz + 0.65) - 0.24), dk(hz + 0.65), hz + 0.65, { yaw: -0.3, scale: 1.02, cat: CAT.CARGO, threshold: 0.60, deck: true, variant: 27 });
  } else if (Object.hasOwn(ROWING_DESIGNS, modelId)) {
    // Rowing & paddling hulls: stow compact provisions cleanly on the centerline fore/aft cargo bays
    // strictly clear of rowing benches, thwarts, and inboard oar looms!
    const dk = (z) => modelDeck(modelId, z);
    const cargoZ = modelId === 'taino-canoe' ? 3.2 : 3.75;
    add('oak-barrel', 0.0, dk(cargoZ), cargoZ, { yaw: 0.2, scale: 0.68, cat: CAT.PROVISION, threshold: 0.18, deck: true });
    add('grain-sacks', 0.0, dk(cargoZ - 0.52), cargoZ - 0.52, { yaw: -0.35, scale: 0.72, cat: CAT.CARGO, threshold: 0.10, deck: true });
    add('wooden-bucket', 0.0, dk(cargoZ + 0.50), cargoZ + 0.50, { yaw: 0.0, scale: 0.82, cat: CAT.FITTING, deck: true });
    add('rope-coil', 0.0, dk(-4.2), -4.2, { yaw: 0.3, scale: 0.66, cat: CAT.FITTING, deck: true });
  } else {
    // Generic fallback for other coastal vessels: compact waist provisions + fittings.
    try {
      const dk = (z) => modelDeck(modelId, z);
      const dw = (z) => modelDeckWidth(modelId, z);
      add('oak-barrel', -(dw(0.25) * 0.45), dk(0.25), 0.25, { yaw: 0.2, scale: 0.80, cat: CAT.PROVISION, threshold: 0.18, deck: true });
      add('grain-sacks', (dw(0.25) * 0.45), dk(0.25), 0.25, { yaw: -0.4, scale: 0.80, cat: CAT.CARGO, threshold: 0.10, deck: true });
      add('wooden-bucket', 0.22, dk(0.85), 0.85, { yaw: 0.0, scale: 0.88, cat: CAT.FITTING, deck: true });
      add('rope-coil', -0.24, dk(-1.4), -1.4, { yaw: 0.3, scale: 0.72, cat: CAT.FITTING, deck: true });
    } catch {
      // Unknown hull fallback: no deck props placed.
    }
  }
  return slots.slice(0, VC_PLAYER_SLOT_BUDGET);
}

// Physical trade-vessel deck/hold cargo template in each archetype's real hull design coordinates.
// Archetypes: 0/1 cog (pinta), 2/3 carrack (santa-maria), 4 river barge (lusoria, already carries baked hold freight),
// 5 caravel (nina), 6 harbor barque (nina).
export function buildTradeVesselCargoSlots(archIndex = 0) {
  const CAT = VESSEL_CARGO_CAT;
  const slots = [];
  const add = (prop, x, y, z, yaw, scale, cat, threshold, variant = 0) =>
    slots.push({ prop, x, y, z, yaw, scale, cat, threshold, variant });

  if (archIndex === 4) {
    // Open river barge already carries baked hold casks/bales/sacks/crates; add compact fore/aft deck fittings clear of benches & oars.
    const dk = (z) => modelDeck('lusoria', z) + 0.06;
    add('rope-coil', 0.0, dk(-4.65), -4.65, 0.0, 0.64, CAT.FITTING, 0, 0);
    add('wooden-bucket', -0.26, dk(2.85), 2.85, 0.3, 0.76, CAT.FITTING, 0, 1);
    add('water-amphora', 0.26, dk(2.85), 2.85, -0.4, 0.74, CAT.PROVISION, 0.15, 2);
    add('wicker-basket', 0.0, dk(3.45), 3.45, 0.2, 0.74, CAT.CARGO, 0.20, 3);
  } else {
    // Query each real lofted archetype hull's exact sheer-curved deck Y & half-width!
    const archModel = (archIndex === 0 || archIndex === 1) ? 'pinta'
      : (archIndex === 2 || archIndex === 3) ? 'santa-maria'
      : archIndex === 7 ? 'arab-dhow'
      : archIndex === 8 ? 'ottoman-xebec'
      : archIndex === 9 ? 'asian-junk'
      : 'nina';
    const dk = (z) => modelDeck(archModel, z);
    const dw = (z) => modelDeckWidth(archModel, z);
    const isSmall = archIndex === 6;
    const sc = isSmall ? 0.76 : 0.88;
    const inset = isSmall ? 0.28 : 0.32;
    add('oak-barrel', -(dw(0.18) - inset), dk(0.18), 0.18, 0.2, sc, CAT.PROVISION, 0.12, 0);
    add('oak-barrel', (dw(0.18) - inset), dk(0.18), 0.18, -0.3, sc, CAT.PROVISION, 0.25, 1);
    add('cargo-crate', -(dw(-0.55) - inset), dk(-0.55), -0.55, 0.1, sc, CAT.CARGO, 0.12, 2);
    add('cloth-bale', (dw(-0.55) - inset), dk(-0.55), -0.55, -0.2, sc, CAT.CARGO, 0.26, 3);
    add('grain-sacks', -(dw(0.88) - inset), dk(0.88), 0.88, 0.7, sc, CAT.CARGO, 0.42, 4);
    add('oak-barrel', (dw(0.88) - inset), dk(0.88), 0.88, -0.5, sc, CAT.CARGO, 0.58, 5);
    add('water-amphora', -(dw(-3.25) - inset), dk(-3.25), -3.25, 0.3, sc, CAT.CARGO, 0.74, 6);
    add('cargo-crate', (dw(-3.25) - inset), dk(-3.25), -3.25, -0.15, sc, CAT.CARGO, 0.86, 7);
    add('chicken-coop', -0.68, dk(1.65), 1.65, 0.08, sc, CAT.FITTING, 0, 8);
    add('spare-spars', dw(-0.15) - 0.18, dk(-0.15), -0.15, Math.PI * 0.5, sc, CAT.FITTING, 0, 9);
    add('wooden-bucket', -0.44, dk(-3.85), -3.85, 0.4, sc + 0.04, CAT.FITTING, 0, 10);
    add('rope-coil', 0.48, dk(-3.75), -3.75, 0.0, sc - 0.06, CAT.FITTING, 0, 11);
  }
  return slots.slice(0, VC_TRADE_SLOTS_PER_VESSEL);
}

// Physical AABB obstacles in metres (vessel-local frame) for active deck cargo/fittings so crew
// navigation and ship-collider agree with rendered deck stores.
export function vesselDeckCargoObstacles(boat) {
  const id = boat?.modelId ?? 'nina';
  const h = (() => { try { return vesselHull(id); } catch { return null; } })();
  if (!h) return [];
  const sx = (boat.beam ?? h.runtime.beam) / h.frame.beam;
  const sy = vesselVerticalScale(boat);
  const sz = (boat.length ?? h.runtime.length) / h.frame.length;
  const provFill = Math.max(0, Math.min(1, (boat.provisionDays ?? 45) / 60));
  const cargoCap = Math.max(12, Math.min(100, Number(boat.cargoCapacityTonnes) || (boat.length ?? 20) * (boat.beam ?? 6) * 0.24));
  const cargoFill = Math.max(0, Math.min(1, Math.max(0, Number(boat.cargoTonnes ?? 0)) / cargoCap));
  const out = [];
  for (const [idx, s] of buildPlayerVesselCargoSlots(id).entries()) {
    if (!s.deck) continue;
    if (s.cat === VESSEL_CARGO_CAT.PROVISION && provFill < s.threshold) continue;
    if (s.cat === VESSEL_CARGO_CAT.CARGO && cargoFill < s.threshold) continue;
    const spec = PROP_MODELS.find((m) => m.id === s.prop);
    const half = Math.max(0.18, (spec?.metres ?? 0.7) * s.scale * 0.38);
    const height = Math.max(0.28, (spec?.metres ?? 0.7) * s.scale * 0.85);
    const px = s.x * sx, py = s.y * sy, pz = s.z * sz;
    out.push(Object.freeze({
      id: `deck.cargo.${idx}.${s.prop}`,
      kind: 'cargo',
      prop: s.prop,
      min: Object.freeze([px - half, py, pz - half]),
      max: Object.freeze([px + half, py + height, pz + half]),
      reservation: 'fixed',
    }));
  }
  return out;
}

function vcPackSlotMetaU32(hullIdx, cat, variant) {
  return ((hullIdx & 0xff) | ((cat & 0xff) << 8) | ((variant & 0xff) << 16)) >>> 0;
}

export async function createVesselCargoGPU({ device, shader, scene = null, playerScene = null, tradeScene = null }) {
  const B = GPUBufferUsage;
  const splitScenes = Boolean(playerScene && tradeScene);
  const pScene = splitScenes ? playerScene : scene;
  const tScene = splitScenes ? tradeScene : null;
  const propIds = getVesselCargoPropIds();
  const module = await shader(vesselCargoPlaceWGSL({ propIds }), 'vessel cargo place');
  const pipeline = await device.createComputePipelineAsync({
    label: 'vessel cargo place',
    layout: 'auto',
    compute: { module, entryPoint: 'vesselCargoPlace' },
  });

  const paramsData = new ArrayBuffer(32);
  const paramsU32 = new Uint32Array(paramsData);
  const paramsF32 = new Float32Array(paramsData);
  const paramsBuf = device.createBuffer({ label: 'vessel cargo params', size: 32, usage: B.UNIFORM | B.COPY_DST });

  const tradeParamsData = new ArrayBuffer(32);
  const tradeParamsU32 = new Uint32Array(tradeParamsData);
  const tradeParamsF32 = new Float32Array(tradeParamsData);
  const tradeParamsBuf = splitScenes
    ? device.createBuffer({ label: 'vessel cargo trade params', size: 32, usage: B.UNIFORM | B.COPY_DST })
    : null;

  const hullRaw = new ArrayBuffer(VESSEL_CARGO_MAX_HULLS * VESSEL_CARGO_HULL_FLOATS * 4);
  const hullData = new Float32Array(hullRaw);
  const hullU32 = new Uint32Array(hullRaw);
  const hullBuf = device.createBuffer({ label: 'vessel cargo hulls', size: hullRaw.byteLength, usage: B.STORAGE | B.COPY_DST });

  const slotRaw = new ArrayBuffer(VESSEL_CARGO_MAX_SLOTS * VESSEL_CARGO_SLOT_FLOATS * 4);
  const slotData = new Float32Array(slotRaw);
  const slotU32 = new Uint32Array(slotRaw);
  const slotBuf = device.createBuffer({ label: 'vessel cargo slots', size: slotRaw.byteLength, usage: B.STORAGE | B.COPY_DST });

  const dummyTradeRecords = device.createBuffer({ label: 'vessel cargo trade records fallback', size: 64, usage: B.STORAGE });
  const layout = pipeline.getBindGroupLayout(0);
  const makeBindGroup = (pBuf, recBuf, tvRecBuf, label) => device.createBindGroup({
    label,
    layout,
    entries: [
      { binding: 0, resource: { buffer: pBuf } },
      { binding: 1, resource: { buffer: hullBuf } },
      { binding: 2, resource: { buffer: slotBuf } },
      { binding: 3, resource: { buffer: recBuf } },
      { binding: 4, resource: { buffer: tvRecBuf ?? dummyTradeRecords } },
    ],
  });

  let boundTradeBuf = dummyTradeRecords;
  let bindGroup = makeBindGroup(paramsBuf, pScene.records, dummyTradeRecords, 'vessel cargo place');
  let tradeBindGroup = splitScenes
    ? makeBindGroup(tradeParamsBuf, tScene.records, dummyTradeRecords, 'vessel cargo trade place')
    : null;

  function syncTradeRecordsBuffer(tvBuf) {
    const next = tvBuf ?? dummyTradeRecords;
    if (next === boundTradeBuf) return;
    boundTradeBuf = next;
    if (splitScenes) {
      tradeBindGroup = makeBindGroup(tradeParamsBuf, tScene.records, next, 'vessel cargo trade place');
    } else {
      bindGroup = makeBindGroup(paramsBuf, pScene.records, next, 'vessel cargo place');
    }
  }

  // Pre-build static trade vessel slot templates per archetype.
  const tradeTemplates = Array.from({ length: 10 }, (_, a) => buildTradeVesselCargoSlots(a));
  const tradeAssignedArch = new Int8Array(VC_TRADE_MAX_NEARBY).fill(-1);

  let playerModelId = null;
  let playerSlotCount = 0;
  let tradeSlotCount = 0;
  let totalSlotCount = 0;
  let slotsDirty = true;
  const quatScratch = new Float32Array(4);
  const nearbyScratch = [];

  function writeSlot(idx, hullIdx, s) {
    const o = idx * VESSEL_CARGO_SLOT_FLOATS;
    slotData[o] = s.x;
    slotData[o + 1] = s.y;
    slotData[o + 2] = s.z;
    slotData[o + 3] = s.scale ?? 1;
    slotData[o + 4] = s.yaw ?? 0;
    slotU32[o + 5] = (propIds[s.prop] ?? propIds['oak-barrel']) >>> 0;
    slotU32[o + 6] = vcPackSlotMetaU32(hullIdx, s.cat ?? 0, s.variant ?? 0);
    slotData[o + 7] = s.threshold ?? 0;
  }

  function rebuildPlayerSlots(modelId) {
    playerModelId = modelId;
    const list = buildPlayerVesselCargoSlots(modelId);
    playerSlotCount = Math.min(list.length, VC_PLAYER_SLOT_BUDGET);
    for (let i = 0; i < playerSlotCount; i++) writeSlot(i, 0, list[i]);
    // Mark unused player budget slots inactive (hullIdx = 255) so zero phantom origin props ever draw.
    for (let i = playerSlotCount; i < VC_PLAYER_SLOT_BUDGET; i++) {
      writeSlot(i, 255, { prop: 'oak-barrel', x: 0, y: -999, z: 0, scale: 0.1, cat: 0, threshold: 2 });
    }
    // Also populate trade slots immediately after VC_PLAYER_SLOT_BUDGET so slot indices never shift.
    for (let t = 0; t < VC_TRADE_MAX_NEARBY; t++) {
      const archIdx = tradeAssignedArch[t] >= 0 ? tradeAssignedArch[t] : 0;
      const tpl = tradeTemplates[archIdx] ?? tradeTemplates[0];
      const base = VC_PLAYER_SLOT_BUDGET + t * VC_TRADE_SLOTS_PER_VESSEL;
      for (let j = 0; j < VC_TRADE_SLOTS_PER_VESSEL; j++) {
        if (j < tpl.length) writeSlot(base + j, t + 1, tpl[j]);
        else {
          writeSlot(base + j, 255, { prop: 'oak-barrel', x: 0, y: -999, z: 0, scale: 0.1, cat: 0, threshold: 2 });
        }
      }
    }
    totalSlotCount = Math.min(VESSEL_CARGO_MAX_SLOTS, VC_PLAYER_SLOT_BUDGET + VC_TRADE_MAX_NEARBY * VC_TRADE_SLOTS_PER_VESSEL);
    tradeSlotCount = Math.max(0, totalSlotCount - VC_PLAYER_SLOT_BUDGET);
    slotsDirty = true;
  }

  function update({ boat, tradeVessels = null, camera = null, worldOffsetX = 0, worldOffsetZ = 0, cargoLedger = null }) {
    const modelId = boat?.modelId ?? 'nina';
    if (modelId !== playerModelId) rebuildPlayerSlots(modelId);

    // 1. Hull 0: Player vessel
    hullU32.fill(0);
    if (boat && boat.showProw !== false && !(boat.damage?.settledWreck)) {
      const h = (() => { try { return vesselHull(modelId); } catch { return null; } })();
      const sx = h ? (boat.beam ?? h.runtime.beam) / h.frame.beam : 1;
      const sy = vesselVerticalScale(boat);
      const sz = h ? (boat.length ?? h.runtime.length) / h.frame.length : 1;
      shipPoseQuaternion((boat.heading ?? 0) * VC_D2R, boat.pitch ?? 0, boat.roll ?? 0, quatScratch);
      const provFill = Math.max(0, Math.min(1, (boat.provisionDays ?? 45) / 60));
      const cargoCap = Math.max(12, Math.min(100, Number(boat.cargoCapacityTonnes) || (boat.length ?? 20) * (boat.beam ?? 6) * 0.24));
      const ledgerObj = cargoLedger ?? boat.cargo ?? boat.tradeCargo ?? null;
      let ledgerTonnes = 0;
      if (ledgerObj && typeof ledgerObj === 'object') {
        for (const qty of Object.values(ledgerObj)) {
          const n = typeof qty === 'number' ? qty : Number(qty?.tonnes ?? qty?.qty ?? qty?.amount ?? 0);
          if (n > 0) ledgerTonnes += n;
        }
      }
      const cargoTonnes = Math.max(0, Number(boat.cargoTonnes ?? 0), ledgerTonnes);
      const cargoFill = Math.max(0, Math.min(1, cargoTonnes / cargoCap));
      const mask = cargoCommodityMask(ledgerObj);
      hullData[0] = boat.x ?? 0;
      hullData[1] = boat.heave ?? 0;
      hullData[2] = boat.z ?? 0;
      hullData[3] = 1.0;
      hullData[4] = quatScratch[0]; hullData[5] = quatScratch[1]; hullData[6] = quatScratch[2]; hullData[7] = quatScratch[3];
      hullData[8] = sx; hullData[9] = sy; hullData[10] = sz; hullData[11] = provFill;
      hullData[12] = cargoFill; hullU32[13] = mask >>> 0; hullU32[14] = 0; hullU32[15] = 101;
    }

    // 2. Hulls 1..23: Nearest visible AI trade vessels within VC_TRADE_CARGO_RANGE_M
    const tvBinding = tradeVessels?.getCargoRecordsBinding?.() ?? null;
    syncTradeRecordsBuffer(tvBinding?.buffer ?? null);
    const tradeOffX = Number.isFinite(tvBinding?.worldOffsetX) ? tvBinding.worldOffsetX : 0;
    const tradeOffZ = Number.isFinite(tvBinding?.worldOffsetZ) ? tvBinding.worldOffsetZ : 0;
    const liveList = tradeVessels?.getCargoVesselStates?.() ?? null;
    if (liveList?.length && camera) {
      nearbyScratch.length = 0;
      const cx = camera.x ?? 0, cz = camera.z ?? 0;
      for (let i = 0; i < liveList.length; i++) {
        const tv = liveList[i];
        if (!tv || tv.sunk) continue;
        const dx = tv.x - cx, dz = tv.z - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 > VC_TRADE_CARGO_RANGE_M * VC_TRADE_CARGO_RANGE_M) continue;
        nearbyScratch.push({ tv, d2 });
      }
      if (nearbyScratch.length > VC_TRADE_MAX_NEARBY) {
        nearbyScratch.sort((a, b) => a.d2 - b.d2);
        nearbyScratch.length = VC_TRADE_MAX_NEARBY;
      }
      for (let t = 0; t < nearbyScratch.length; t++) {
        const tv = nearbyScratch[t].tv;
        const archIdx = tv.archIndex ?? 0;
        if (tradeAssignedArch[t] !== archIdx) {
          tradeAssignedArch[t] = archIdx;
          const tpl = tradeTemplates[archIdx] ?? tradeTemplates[0];
          const base = VC_PLAYER_SLOT_BUDGET + t * VC_TRADE_SLOTS_PER_VESSEL;
          for (let j = 0; j < VC_TRADE_SLOTS_PER_VESSEL; j++) {
            if (j < tpl.length) writeSlot(base + j, t + 1, tpl[j]);
            else writeSlot(base + j, 255, { prop: 'oak-barrel', x: 0, y: -999, z: 0, scale: 0.1, cat: 0, threshold: 2 });
          }
          slotsDirty = true;
        }
        shipPoseQuaternion((tv.heading ?? 0) * VC_D2R, tv.pitch ?? 0, tv.roll ?? 0, quatScratch);
        const o = (t + 1) * VESSEL_CARGO_HULL_FLOATS;
        hullData[o] = tv.x;
        hullData[o + 1] = tv.heave ?? 0;
        hullData[o + 2] = tv.z;
        hullData[o + 3] = 1.0;
        hullData[o + 4] = quatScratch[0]; hullData[o + 5] = quatScratch[1]; hullData[o + 6] = quatScratch[2]; hullData[o + 7] = quatScratch[3];
        hullData[o + 8] = tv.sx ?? 1; hullData[o + 9] = tv.sy ?? 1; hullData[o + 10] = tv.sz ?? 1;
        hullData[o + 11] = tv.provFill ?? 0.65;
        hullData[o + 12] = tv.cargoFill ?? 0.55;
        hullU32[o + 13] = (tv.cargoMask ?? 0) >>> 0;
        // Read live GPU wave-hydrostatic heave, pitch, roll, surge, sway, and broach directly from tradeRecords[intactSlot]!
        hullU32[o + 14] = (tvBinding?.buffer && tv.intactSlot >= 0)
          ? ((VESSEL_CARGO_GPU_RECORD_FLAG | (tv.intactSlot & 0x7fffffff)) >>> 0)
          : 0;
        hullU32[o + 15] = ((tv.seed ?? (t + 17)) & 0xffff) >>> 0;
      }
    }

    if (slotsDirty) {
      device.queue.writeBuffer(slotBuf, 0, slotRaw, 0, totalSlotCount * VESSEL_CARGO_SLOT_FLOATS * 4);
      if (splitScenes) {
        pScene.setCount(VC_PLAYER_SLOT_BUDGET);
        tScene.setCount(tradeSlotCount);
      } else {
        pScene.setCount(totalSlotCount);
      }
      slotsDirty = false;
    }
    paramsU32[0] = splitScenes ? VC_PLAYER_SLOT_BUDGET : totalSlotCount;
    paramsU32[1] = 0;
    paramsU32[2] = 0;
    paramsU32[3] = 0;
    paramsF32[4] = 0;
    paramsF32[5] = 0;
    paramsF32[6] = tradeOffX;
    paramsF32[7] = tradeOffZ;
    device.queue.writeBuffer(paramsBuf, 0, paramsData);
    if (splitScenes && tradeParamsBuf) {
      tradeParamsU32[0] = tradeSlotCount;
      tradeParamsU32[1] = VC_PLAYER_SLOT_BUDGET;
      tradeParamsU32[2] = 0;
      tradeParamsU32[3] = 0;
      tradeParamsF32[4] = 0;
      tradeParamsF32[5] = 0;
      tradeParamsF32[6] = tradeOffX;
      tradeParamsF32[7] = tradeOffZ;
      device.queue.writeBuffer(tradeParamsBuf, 0, tradeParamsData);
    }
    device.queue.writeBuffer(hullBuf, 0, hullRaw);
  }

  function encode(pass) {
    if (!totalSlotCount) return;
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil((splitScenes ? VC_PLAYER_SLOT_BUDGET : totalSlotCount) / 64));
    if (splitScenes && tradeBindGroup && tradeSlotCount > 0) {
      pass.setBindGroup(0, tradeBindGroup);
      pass.dispatchWorkgroups(Math.ceil(tradeSlotCount / 64));
    }
  }

  function destroy() {
    paramsBuf.destroy();
    tradeParamsBuf?.destroy();
    hullBuf.destroy();
    slotBuf.destroy();
    dummyTradeRecords.destroy();
  }

  return {
    update,
    encode,
    destroy,
    get slotCount() { return totalSlotCount; },
    get playerSlotCount() { return playerSlotCount; },
  };
}
