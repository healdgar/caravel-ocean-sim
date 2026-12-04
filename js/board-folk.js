// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The people of a founded board, about their town. Castle and Commons' model says who lives nearest the eye, what
// each does today and the way they take along its streets (assets/board/runtime.js, `folk`). Here that plan is made
// the walkers the GPU already walks (js/wgsl/townsfolk.js): a way of samples and twelve words to each person, laid
// once when a plan arrives. Nothing here runs by the frame. Every walker is a soul of the model: its number, name,
// age, calling, what it is about and where it lives, so that whoever is seen can be asked after by name.
import {
  ROUTE_STEP_M, WALKER_VENDOR_FLAG, WALKER_WORDS, buildMarketVendorSeeds,
  detourPolylineAroundFurniture, furnitureObstacleHitAt, packRouteHalfWidthSlope, prepareFurnitureObstacles,
} from './town-streets.js';
import { buildStreetMountSeeds, STREET_MOUNT_FLAG } from './herds.js';

// How long they stay where they went and at home between goings, in seconds, by what they went for.
const FOLK_STAYS = Object.freeze({ work: [150, 420], errand: [35, 120], church: [240, 420], play: [4, 18] });
// A way is walked no farther than this from the door: the fields of a great town lie half an hour off.
export const FOLK_WAY_MOST_M = 1400;
export const WALKER_MOUNTED_FLAG = STREET_MOUNT_FLAG;
// To either hand of the line the model gives (which already keeps each to one side of the street).
const FOLK_LANE_M = 0.45;
const FOLK_PAUSE_SHARE = 0.3, FOLK_PAUSE_SECONDS = 9;

const MOUNTED_EXPLICIT_ROLES = new Set([
  'envoy', 'courier', 'messenger', 'correio', 'post', 'herald',
  'bailiff', 'sheriff', 'steward', 'warden', 'lord', 'noble', 'gentry',
  'hidalgo', 'fidalgo', 'knight', 'cavalier', 'corregedor', 'alcaide', 'justice', 'factor',
]);
const MOUNTED_AFFLUENT_ROLES = new Set([
  'merchant', 'goldsmith', 'draper', 'clothier', 'physician', 'notary', 'clerk', 'vintner', 'apothecary',
]);

// A number in [0, 1) that is a soul's own, the same wherever and whenever it is asked.
export function folkRoll(id, salt) {
  let h = (Math.imul(id | 0, 2654435761) ^ Math.imul((salt | 0) + 1, 40503)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0; h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0; h ^= h >>> 16;
  return (h >>> 8) / 16777216;
}

export function isMountedSoul(person, { indigenous = false, crowdCount = 0, routeMetres = 60, onPier = false } = {}) {
  if (indigenous || onPier || !person) return false;
  const age = person.age ?? 30;
  if (age < 16 || age > 65 || person.goal === 'play') return false;
  const role = String(person.role ?? '').toLowerCase();
  const trade = String(person.trade ?? '').toLowerCase();
  const office = String(person.office ?? '').toLowerCase();
  if (person.mounted === true || MOUNTED_EXPLICIT_ROLES.has(role) || MOUNTED_EXPLICIT_ROLES.has(trade) || MOUNTED_EXPLICIT_ROLES.has(office)) {
    return routeMetres >= 15;
  }
  if (crowdCount < 16 || routeMetres < 35) return false;
  const r = folkRoll(person.id ?? 0, 19);
  const share = (MOUNTED_AFFLUENT_ROLES.has(role) || MOUNTED_AFFLUENT_ROLES.has(trade)) ? 0.22 : 0.08;
  return r < share;
}

// A way of the model's (x, z pairs on the board) as the walkers' samples: a point every ROUTE_STEP_M with its ground
// and the room to either hand. The model's streets were laid before the port's own buildings were known to it, and
// some run through them: where `blocked(x, z)` says a point stands in one, the way is walked only along its
// longest stretch in the open, and whoever takes it goes in at that building's wall. Returns the samples (none for
// a way too short to walk), whether they begin at the door, and whether they reach the far end.
const LATERAL_PROBE_STRIDE = 4; // 4 * 1.25 m = 5.0 m between full cross-street probes (endpoints & deck/bridge transitions exact)
const LATERAL_DISTS = Object.freeze([0.75, 1.20, 1.65, 2.10, 2.50]);

function isWaterBlockedPoint(wx, wz, wy, inlandWaterAt) {
  if (!Number.isFinite(wy) || wy < 0.25) return true;
  if (inlandWaterAt) {
    const iw = inlandWaterAt(wx, wz);
    if (iw && Number.isFinite(iw.wy)) {
      if (wy < iw.wy - 0.15) return true;
      // Real river/canal/pond samplers only return non-null inside the water channel (`dist <= hw + margin`),
      // where fine carved banks sit at or below `iw.wy` even if a coarse heightmap smears slightly above it.
      if ((iw.kind === 'river' || iw.kind === 'canal' || iw.kind === 'pond') && wy < iw.wy + 2.0) return true;
    }
  }
  return false;
}

function folkWay(route, origin, heightAt, blocked, onDeckAt = null, bridgeAt = null, inlandWaterAt = null, { furniturePrep = null, personId = 0, obstacleMargin = 0.72 } = {}) {
  const samples = [];
  let workRoute = route;
  if (furniturePrep && route.length >= 4) {
    const rawPts = [];
    for (let k = 0; k < route.length; k += 2) rawPts.push([origin.x + route[k], origin.z + route[k + 1]]);
    const detoured = detourPolylineAroundFurniture(rawPts, furniturePrep, {
      margin: obstacleMargin,
      trimTermini: false,
      reanchorTermini: true,
      staggerSeed: folkRoll(personId, 47),
      isWetOrBlocked: (wx, wz) => {
        if (blocked?.(wx, wz)) return true;
        if (bridgeAt?.(wx, wz)) return false;
        const wy = heightAt(wx, wz);
        if (onDeckAt?.(wx, wz)) return !Number.isFinite(wy) || wy < 0.25;
        return isWaterBlockedPoint(wx, wz, wy, inlandWaterAt);
      },
      preservePoint: bridgeAt ? (wx, wz) => Boolean(bridgeAt(wx, wz)) : null,
    });
    if (detoured && detoured !== rawPts && detoured.length >= 2) {
      workRoute = new Array(detoured.length * 2);
      for (let k = 0; k < detoured.length; k++) {
        workRoute[k * 2] = detoured[k][0] - origin.x;
        workRoute[k * 2 + 1] = detoured[k][1] - origin.z;
      }
    }
  }
  let length = 0;
  for (let k = 2; k < workRoute.length; k += 2) length += Math.hypot(workRoute[k] - workRoute[k - 2], workRoute[k + 1] - workRoute[k - 1]);
  const walked = Math.min(length, FOLK_WAY_MOST_M), count = Math.floor(walked / ROUTE_STEP_M) + 1;
  if (count < 3) return { route, samples, fromDoor: true, whole: length <= FOLK_WAY_MOST_M, cut: false, furnId: furniturePrep?.id ?? 0 };
  const points = new Float64Array(count * 2);
  const rawYs = new Float64Array(count);
  const rawDecks = new Uint8Array(count);
  let bridgesAt = null;
  let leg = 2, before = 0, span = Math.hypot(workRoute[2] - workRoute[0], workRoute[3] - workRoute[1]), from = 0, to = -1, run = 0;
  for (let i = 0; i < count; i++) {
    const at = i * ROUTE_STEP_M;
    while (leg + 2 < workRoute.length && at > before + span) { before += span; leg += 2; span = Math.hypot(workRoute[leg] - workRoute[leg - 2], workRoute[leg + 1] - workRoute[leg - 1]); }
    const t = span > 0 ? Math.min(1, (at - before) / span) : 0;
    let x = origin.x + workRoute[leg - 2] + (workRoute[leg] - workRoute[leg - 2]) * t;
    let z = origin.z + workRoute[leg - 1] + (workRoute[leg + 1] - workRoute[leg - 1]) * t;
    // Guide walkers crossing a bridge or its physical timber/stone approach ramps cleanly inside the handrails!
    const br = bridgeAt?.(x, z);
    if (br) {
      const safeAcross = Math.max(0.25, br.halfWidth - 0.30);
      let across = br.across;
      if (across > safeAcross) {
        const b = br.bridge;
        const rawUx = Number.isFinite(b.ux) ? b.ux : 0, rawUz = Number.isFinite(b.uz) ? b.uz : 1;
        const uLen = Math.hypot(rawUx, rawUz);
        const ux = uLen > 1e-6 ? rawUx / uLen : 0, uz = uLen > 1e-6 ? rawUz / uLen : 1;
        const clamped = Math.sign(br.signedAcross || 1) * safeAcross;
        x = b.x + ux * br.signedAlong - uz * clamped;
        z = b.z + uz * br.signedAlong + ux * clamped;
        across = safeAcross;
      }
      if (!bridgesAt) bridgesAt = new Array(count);
      bridgesAt[i] = { y: br.y, halfWidth: br.halfWidth, across };
    }
    points[i * 2] = x;
    points[i * 2 + 1] = z;
    let ptBlocked = Boolean(blocked?.(x, z));
    let y0 = NaN;
    let dFlag = 0;
    if (!ptBlocked) {
      y0 = heightAt(x, z);
      if (br) {
        if (!Number.isFinite(y0) || br.y > y0) y0 = br.y;
        if (br.y >= y0 - 0.12) dFlag = 2;
      } else if (onDeckAt?.(x, z)) {
        dFlag = 1;
        if (!Number.isFinite(y0) || y0 < 0.25) ptBlocked = true;
      } else if (isWaterBlockedPoint(x, z, y0, inlandWaterAt)) {
        ptBlocked = true;
      }
    }
    rawYs[i] = y0;
    rawDecks[i] = dFlag;
    if (ptBlocked) run = i + 1; else if (i - run > to - from) { from = run; to = i; }
  }
  if (to - from < 2) return { route, samples, fromDoor: false, whole: false, cut: true };
  const nWalk = to - from + 1;
  const ys = new Float64Array(nWalk);
  const deckFlags = onDeckAt || bridgesAt ? new Uint8Array(nWalk) : null;
  for (let k = 0; k < nWalk; k++) {
    const idx = from + k;
    ys[k] = rawYs[idx];
    if (deckFlags) deckFlags[k] = rawDecks[idx];
  }
  const hasBlocked = typeof blocked === 'function' || typeof inlandWaterAt === 'function' || Boolean(furniturePrep);
  // Measure real walkable lateral half-width AND cross-street terrain slope so villagers & street mounts
  // stand flush on sloped hillside cobblestones even when offset laterally from the street centerline.
  const measureLateral = (k) => {
    const idx = from + k, y0 = ys[k];
    const dFlag = deckFlags ? deckFlags[k] : 0;
    if (dFlag === 2) {
      const br = bridgesAt[idx];
      return { hw: Math.max(0.18, Math.min(2.25, br.halfWidth - br.across - 0.12)), slope: 0, onDeck: true };
    }
    const onDeck = dFlag === 1;
    if (!hasBlocked) return { hw: FOLK_LANE_M, slope: 0, onDeck };
    const x = points[idx * 2], z = points[idx * 2 + 1];
    const i0 = Math.max(from, idx - 2), i1 = Math.min(to, idx + 3);
    const dx = points[i1 * 2] - points[i0 * 2], dz = points[i1 * 2 + 1] - points[i0 * 2 + 1];
    const len = Math.hypot(dx, dz) || 1;
    const rx = dz / len, rz = -dx / len;
    const probeSide = (sign) => {
      let clear = FOLK_LANE_M, sampleD = 0, sampleY = y0, waterNear = false;
      for (let d = 0; d < LATERAL_DISTS.length; d++) {
        const dist = LATERAL_DISTS[d];
        const px = x + rx * sign * dist, pz = z + rz * sign * dist;
        if (blocked?.(px, pz) || (furniturePrep && furnitureObstacleHitAt(furniturePrep, px, pz, 0.28))) break;
        const py = heightAt(px, pz);
        if (!onDeck && isWaterBlockedPoint(px, pz, py, inlandWaterAt)) {
          if (d === 0) waterNear = true;
          break;
        }
        if (!Number.isFinite(py) || py < 0.25 || Math.abs(py - y0) > 0.75) {
          if (d === 0 && (!Number.isFinite(py) || py < 0.25)) waterNear = true;
          break;
        }
        clear = dist - 0.25;
        sampleD = dist;
        sampleY = py;
      }
      if (waterNear && sampleD === 0) clear = 0.15;
      return { clear, sampleD, sampleY };
    };
    const pos = probeSide(1), neg = probeSide(-1);
    const hw = Math.max(0.15, Math.min(2.25, Math.min(pos.clear, neg.clear)));
    // Rigid stone quays, piers, and bridges are flat architectural decks (zero cross-slope, zero terrain ground-lift).
    if (onDeck) return { hw: Math.max(FOLK_LANE_M, hw), slope: 0, onDeck: true };
    // Measure cross-street slope right at the walker's actual walkable half-width so curbs/terraces beyond hw never skew footing.
    const probeD = Math.min(hw, 1.65);
    const pxPos = x + rx * probeD, pzPos = z + rz * probeD;
    const pxNeg = x - rx * probeD, pzNeg = z - rz * probeD;
    const yPos = heightAt(pxPos, pzPos);
    const yNeg = heightAt(pxNeg, pzNeg);
    const posOk = !isWaterBlockedPoint(pxPos, pzPos, yPos, inlandWaterAt);
    const negOk = !isWaterBlockedPoint(pxNeg, pzNeg, yNeg, inlandWaterAt);
    const slope = posOk && negOk
      ? (yPos - yNeg) / (2 * probeD)
      : (pos.sampleD + neg.sampleD > 0.2 ? (pos.sampleY - neg.sampleY) / (pos.sampleD + neg.sampleD) : 0);
    return { hw, slope, onDeck: false };
  };
  // Sample lateral clearance/slope at anchor points every LATERAL_PROBE_STRIDE steps (plus endpoints & any
  // bridge/deck transitions) and linearly interpolate in between — ~4x fewer probes with exact deck/bridge edges.
  if (!hasBlocked) {
    for (let k = 0; k < nWalk; k++) {
      const idx = from + k;
      const lat = measureLateral(k);
      samples.push(points[idx * 2], ys[k], points[idx * 2 + 1], packRouteHalfWidthSlope(lat.hw, lat.slope, lat.onDeck));
    }
  } else {
    let anchorK = 0;
    let anchorLat = measureLateral(0);
    for (let k = 0; k < nWalk; k++) {
      const idx = from + k;
      let lat;
      if (k === 0) {
        lat = anchorLat;
      } else if (k === nWalk - 1 || (deckFlags && (deckFlags[k] !== 0 || deckFlags[k] !== deckFlags[k - 1]))) {
        anchorK = k;
        anchorLat = measureLateral(k);
        lat = anchorLat;
      } else {
        let nextK = Math.min(nWalk - 1, anchorK + LATERAL_PROBE_STRIDE);
        if (deckFlags) {
          for (let j = k; j < nextK; j++) {
            if (deckFlags[j] !== 0) { nextK = j; break; }
          }
        }
        if (k >= nextK) {
          anchorK = k;
          anchorLat = measureLateral(k);
          lat = anchorLat;
        } else {
          // Lazily measure the span's end anchor once and interpolate through it.
          const spanEnd = nextK;
          const endLat = measureLateral(spanEnd);
          const invSpan = 1 / Math.max(1, spanEnd - anchorK);
          for (let j = k; j < spanEnd; j++) {
            const u = (j - anchorK) * invSpan;
            const jIdx = from + j;
            const hw = anchorLat.hw + (endLat.hw - anchorLat.hw) * u;
            const sl = anchorLat.slope + (endLat.slope - anchorLat.slope) * u;
            samples.push(points[jIdx * 2], ys[j], points[jIdx * 2 + 1], packRouteHalfWidthSlope(hw, sl, anchorLat.onDeck && endLat.onDeck));
          }
          anchorK = spanEnd;
          anchorLat = endLat;
          k = spanEnd;
          const eIdx = from + spanEnd;
          samples.push(points[eIdx * 2], ys[spanEnd], points[eIdx * 2 + 1], packRouteHalfWidthSlope(endLat.hw, endLat.slope, endLat.onDeck));
          continue;
        }
      }
      samples.push(points[idx * 2], ys[k], points[idx * 2 + 1], packRouteHalfWidthSlope(lat.hw, lat.slope, lat.onDeck));
    }
  }
  return { route, samples, fromDoor: from === 0, whole: to === count - 1 && length <= FOLK_WAY_MOST_M, cut: from > 0 || to < count - 1, furnId: furniturePrep?.id ?? 0 };
}
const sameWay = (a, b) => a.length === b.length && a.every((v, k) => v === b[k]);

function prepareFolkState({ plan: asked, origin, heightAt, base = null, kept = null, blocked = null, away = null, indigenous = null, onDeckAt = null, bridgeAt = null, inlandWaterAt = null, furniture = null }) {
  const isIndigenous = Boolean(indigenous ?? base?.indigenous ?? asked?.indigenous);
  const about = (list) => (Array.isArray(list) ? (away?.size ? list.filter((person) => !away.has(person.id)) : list) : []);
  const plan = { ...asked, people: about(asked.people), others: about(asked.others), vendors: about(asked.vendors) };
  const furniturePrep = prepareFurnitureObstacles(furniture);
  // Extract only non-vendor walkers from `base` so static stall vendors from `layTownStreets` are cleanly
  // replaced by live board-soul stall vendors without duplication.
  const ownIndices = [];
  if (base?.people > 0 && base.walkers && base.samples && plan.others.length > 0) {
    const baseTotal = Math.min(base.people, Math.floor(base.walkers.length / WALKER_WORDS));
    const baseU32 = new Uint32Array(base.walkers.buffer, base.walkers.byteOffset, baseTotal * WALKER_WORDS);
    for (let i = 0; i < baseTotal && ownIndices.length < plan.others.length; i++) {
      if ((baseU32[i * WALKER_WORDS + 11] & WALKER_VENDOR_FLAG) !== 0) continue;
      ownIndices.push(i);
    }
  }
  const own = ownIndices.length;
  const ownSamples = own ? base.samples.length / 4 : 0;
  return {
    isIndigenous, plan, origin, heightAt, base, kept, blocked, onDeckAt, bridgeAt, inlandWaterAt,
    furniture, furniturePrep,
    own, ownIndices, ownSamples, samples: [], ways: [], taken: kept ? new Map() : null, cut: 0,
  };
}

function stepFolkPerson(state, person) {
  const before = state.kept?.get(person.id);
  const wantFurnId = state.furniturePrep?.id ?? 0;
  const way = before && (before.furnId ?? 0) === wantFurnId && sameWay(before.route, person.route)
    ? before
    : folkWay(person.route, state.origin, state.heightAt, state.blocked, state.onDeckAt, state.bridgeAt, state.inlandWaterAt, {
        furniturePrep: state.furniturePrep,
        personId: person.id ?? 0,
        obstacleMargin: person.mounted ? 1.35 : 1.05,
      });
  state.taken?.set(person.id, way);
  const first = state.samples.length / 4, count = way.samples.length / 4;
  if (way.cut) state.cut++;
  if (!count) return;
  for (let k = 0; k < way.samples.length; k++) state.samples.push(way.samples[k]);
  state.ways.push({ person, first, count, whole: way.whole, fromDoor: way.fromDoor });
}

function finalizeFolkStreets(state) {
  const { isIndigenous, plan, origin, heightAt, base, kept, blocked, furniture, own, ownIndices, ownSamples, samples, ways, taken, cut } = state;
  if (kept) { kept.clear(); for (const [id, way] of taken) kept.set(id, way); }
  // Build physical GPU-posed stall vendors for every market stall in the region using genuine settlement souls.
  const vendorSeeds = buildMarketVendorSeeds(furniture, {
    heightAt,
    blocked,
    soulsPool: [...(plan.vendors ?? []), ...(plan.others ?? [])],
    seedKey: `board:${plan.day ?? 0}`,
    indigenous: isIndigenous,
  });
  const vendorCount = vendorSeeds.people;
  const vendorSampleCount = vendorSeeds.samples.length / 4;
  // Exclude any `others` souls assigned to stalls so nobody is duplicated.
  const remainingOthers = vendorSeeds.usedSoulIds.size
    ? plan.others.filter((s) => !vendorSeeds.usedSoulIds.has(s.id))
    : plan.others;
  const effOwn = Math.min(own, remainingOthers.length);
  const effOwnSamples = effOwn > 0 ? ownSamples : 0;
  const people = vendorCount + ways.length + effOwn;
  const buffer = new ArrayBuffer(people * WALKER_WORDS * 4), words = new Uint32Array(buffer), floats = new Float32Array(buffer), souls = new Array(people);
  const here = (point) => [origin.x + point[0], origin.z + point[1]];
  let mountedCount = 0;

  // 1. Prepend market stall vendors at indices 0 .. vendorCount - 1 so they stay priority in worldBodies & mobile caps.
  if (vendorCount > 0) {
    const vU32 = new Uint32Array(vendorSeeds.walkers.buffer, vendorSeeds.walkers.byteOffset, vendorCount * WALKER_WORDS);
    words.set(vU32, 0);
    for (let i = 0; i < vendorCount; i++) souls[i] = vendorSeeds.souls[i];
  }

  // 2. Planned Castle & Commons walkers (samples begin at vendorSampleCount + effOwnSamples).
  const waysSampleBase = vendorSampleCount + effOwnSamples;
  ways.forEach(({ person, first, count, whole, fromDoor }, w) => {
    const wi = vendorCount + w;
    const at = wi * WALKER_WORDS, id = person.id, roll = (salt) => folkRoll(id, salt);
    const lengthM = (count - 1) * ROUTE_STEP_M;
    const mounted = isMountedSoul(person, { indigenous: isIndigenous, crowdCount: people, routeMetres: lengthM, onPier: false });
    const stays = FOLK_STAYS[person.goal] ?? FOLK_STAYS.work;
    const pauses = !mounted && person.goal !== 'play' && roll(5) < FOLK_PAUSE_SHARE;
    words[at] = waysSampleBase + first; words[at + 1] = count;
    floats[at + 2] = roll(1);
    floats[at + 3] = mounted
      ? (2.45 + 0.45 * roll(21))
      : Math.max(0.7, Math.min(2.4, person.pace * (person.run ? 1.5 : 1)));
    floats[at + 4] = 0.25 + 0.75 * roll(2);
    floats[at + 5] = pauses ? 0.2 + 0.6 * roll(3) : 0;
    floats[at + 6] = pauses ? FOLK_PAUSE_SECONDS * (0.5 + roll(4)) : 0;
    floats[at + 7] = stays[0] + (stays[1] - stays[0]) * roll(6);
    floats[at + 8] = lengthM;
    // Children are in before dark; the rest keep their own hours.
    floats[at + 9] = person.age < 14 ? 0.55 + 0.45 * roll(7) : roll(7);
    words[at + 10] = Math.floor(roll(8) * 0xffff);
    // The far end is in the open where the work is, if the way reaches it; play is in the open at both. An end
    // cut short at a building's wall is gone in at. Bits 8..15 pack exact board age (1..99) so the GPU renders
    // children, youths, adults, and elders at their true age (zero age/model mismatch!).
    const ageByte = Math.max(1, Math.min(99, Math.round(person.age ?? 28))) & 0xff;
    words[at + 11] = (person.sex === 'f' ? 1 : 0)
      | (person.goal === 'play' && fromDoor ? 2 : 0)
      | (whole && (person.open || person.goal === 'play') ? 4 : 0)
      | (mounted ? WALKER_MOUNTED_FLAG : 0)
      | (ageByte << 8);
    const last = person.route.length - 2;
    const soulRec = {
      id, name: person.name, surname: person.surname, sex: person.sex, age: person.age, role: person.role,
      goal: person.goal, there: person.there, via: person.via,
      home: here(person.home), to: here([person.route[last], person.route[last + 1]]), planned: true,
      ...(person.settlement ? { settlement: person.settlement } : {}),
      ...(Number.isInteger(person.si) ? { si: person.si } : {}),
    };
    if (mounted) {
      soulRec.mounted = true;
      mountedCount++;
    }
    souls[wi] = soulRec;
  });

  // 3. Waterfront walkers from `base` (skipping static vendors, sample indices shifted by vendorSampleCount).
  if (effOwn) {
    const from = new Uint32Array(base.walkers.buffer, base.walkers.byteOffset, Math.floor(base.walkers.length / WALKER_WORDS) * WALKER_WORDS);
    for (let k = 0; k < effOwn; k++) {
      const srcIdx = ownIndices[k];
      const dstIdx = vendorCount + ways.length + k;
      const srcAt = srcIdx * WALKER_WORDS;
      const at = dstIdx * WALKER_WORDS;
      words.set(from.subarray(srcAt, srcAt + WALKER_WORDS), at);
      words[at] += vendorSampleCount;
      const soul = remainingOthers[k];
      const baseFlags = words[at + 11] & ~(WALKER_MOUNTED_FLAG | WALKER_VENDOR_FLAG);
      const onPier = (baseFlags & 8) !== 0;
      const lengthM = floats[at + 8];
      const mounted = isMountedSoul(soul, { indigenous: isIndigenous, crowdCount: people, routeMetres: lengthM, onPier });
      if (mounted) {
        floats[at + 3] = 2.45 + 0.45 * folkRoll(soul.id, 21);
        floats[at + 5] = 0;
        floats[at + 6] = 0;
        mountedCount++;
      }
      const ownAgeByte = Math.max(1, Math.min(99, Math.round(soul.age ?? 28))) & 0xff;
      words[at + 10] = Math.floor(folkRoll(soul.id, 8) * 0xffff);
      words[at + 11] = ((baseFlags & ~1) & 0xff) | (soul.sex === 'f' ? 1 : 0) | (mounted ? WALKER_MOUNTED_FLAG : 0) | (ownAgeByte << 8);
      const soulRec = { ...soul, goal: 'about', there: 'about the waterside', via: '', home: null, to: null, planned: false };
      if (mounted) soulRec.mounted = true;
      souls[dstIdx] = soulRec;
    }
  }
  const all = new Float32Array((vendorSampleCount + effOwnSamples) * 4 + samples.length);
  if (vendorCount > 0) all.set(vendorSeeds.samples, 0);
  if (effOwn) all.set(base.samples, vendorSampleCount * 4);
  all.set(samples, (vendorSampleCount + effOwnSamples) * 4);
  const out = {
    ...(base ?? {}),
    samples: all,
    walkers: floats,
    people,
    vendorCount,
    souls,
    folk: { day: plan.day, date: plan.date, sunday: plan.sunday, planned: ways.length, own: effOwn, ...(vendorCount ? { vendors: vendorCount } : {}), cut },
  };
  if (isIndigenous) {
    out.indigenous = true;
    out.mountSeeds = { routes: new Float32Array(0), seeds: new Float32Array(0), count: 0, walkerIndices: [] };
  } else if (mountedCount > 0) {
    out.mountSeeds = buildStreetMountSeeds(out, { indigenous: false });
  }
  return out;
}

/**
 * The streets of a port with the model's people on them. `plan` is what the model's `folk` answered; `origin` the
 * middle of the board's ground in the streets' own coordinates; `heightAt(x, z)` the ground there; `base` the port's
 * streets as they were laid (its ways, doors and those who walk between its own buildings), or null.
 */
export function boardFolkStreets(options) {
  const state = prepareFolkState(options);
  for (const person of state.plan.people) stepFolkPerson(state, person);
  return finalizeFolkStreets(state);
}

/**
 * Time-sliced asynchronous version of `boardFolkStreets` for live gameplay (`tendFolk`): builds routes across
 * animation frames in bounded `budgetMs` slices so refreshing 480 residents never blocks rAF or causes a hitch.
 * Returns `null` if cancelled mid-flight (e.g. port/terrain changed).
 */
export async function boardFolkStreetsAsync(options, { budgetMs = 2.5, isCancelled = null } = {}) {
  const state = prepareFolkState(options);
  const people = state.plan.people;
  const yieldSlice = () => new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(resolve);
    else setTimeout(resolve, 0);
  });
  let sliceStart = performance.now();
  for (let i = 0; i < people.length; i++) {
    stepFolkPerson(state, people[i]);
    if (i + 1 < people.length && performance.now() - sliceStart >= budgetMs) {
      await yieldSlice();
      if (isCancelled?.()) return null;
      sliceStart = performance.now();
    }
  }
  if (isCancelled?.()) return null;
  return finalizeFolkStreets(state);
}

export { boardFolkStreets as crowdFromBoard };

// What a soul is doing, in words, from where its walker is on its way (js/audio.js townWalkerStride gives `stride`,
// null while they are indoors or home after dark).
export function folkDoing(soul, stride, length) {
  if (!soul) return '';
  if (soul.vendor || soul.goal === 'vendor') return stride ? (soul.there || 'tending a stall at the market') : 'at home';
  if (!soul.planned) return soul.there;
  if (!stride) return soul.goal === 'play' ? 'at home' : 'indoors';
  if (stride.stopped && stride.walked >= length - 0.5 && !stride.back) return soul.there;
  if (soul.goal === 'play') return soul.there;
  const by = soul.via ? ` by ${/^(the|a) /i.test(soul.via) ? '' : 'the '}${soul.via.toLowerCase()}` : '';
  if (soul.mounted) {
    return (stride.back ? 'riding home' : soul.goal === 'church' ? 'riding to mass' : soul.goal === 'errand' ? 'riding on an errand' : 'riding to work') + by;
  }
  return (stride.back ? 'walking home' : soul.goal === 'church' ? 'walking to mass' : soul.goal === 'errand' ? 'out on an errand' : 'walking to work') + by;
}

// What one of the model's people at a port's post is at, in words that may follow "You find me".
const WATCH_WORKS = Object.freeze({ city_fort: 'the fort', city_battery: 'the battery', city_watchtower: 'the watchtower', city_town_wall: 'the town wall', city_castle_wall: 'the castle walls', city_citadel: 'the citadel' });
const WATCH_POSTS = Object.freeze({ embrasure: 'at a gun of', crown: 'on the crown of', bastion: 'on a bastion of', 'gate-roof': 'over the gate of', 'gate-portal': 'at the gate of', plinth: 'at the foot of', parade: 'before the gate of', citadel: 'in the yard of' });
export function watchDoing(soldier) {
  const soul = soldier?.soul ?? {}, work = soldier?.building ?? {};
  const named = String(work.label || work.cairnSpec?.name || '').split(/\s+(?:[(·&]|Watchtower\b)/)[0].trim();
  const where = named ? `the ${named}` : WATCH_WORKS[soldier?.buildingPrefabId] || 'the fort';
  const duty = soul.of === 'host' ? `on guard with ${soul.host || 'the host'}` : soul.of === 'office' ? 'holding the place' : 'on watch';
  return `${duty} ${WATCH_POSTS[soldier?.stationKind] ?? 'on the walls of'} ${where}`;
}
