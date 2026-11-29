// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The people of a founded board, about their town. Castle and Commons' model says who lives nearest the eye, what
// each does today and the way they take along its streets (assets/board/runtime.js, `folk`). Here that plan is made
// the walkers the GPU already walks (js/wgsl/townsfolk.js): a way of samples and twelve words to each person, laid
// once when a plan arrives. Nothing here runs by the frame. Every walker is a soul of the model: its number, name,
// age, calling, what it is about and where it lives, so that whoever is seen can be asked after by name.
import { ROUTE_STEP_M, WALKER_WORDS, packRouteHalfWidthSlope } from './town-streets.js';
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
function folkWay(route, origin, heightAt, blocked, onDeckAt = null, bridgeAt = null) {
  const samples = [];
  let length = 0;
  for (let k = 2; k < route.length; k += 2) length += Math.hypot(route[k] - route[k - 2], route[k + 1] - route[k - 1]);
  const walked = Math.min(length, FOLK_WAY_MOST_M), count = Math.floor(walked / ROUTE_STEP_M) + 1;
  if (count < 3) return { route, samples, fromDoor: true, whole: length <= FOLK_WAY_MOST_M, cut: false };
  const points = new Float64Array(count * 2);
  let leg = 2, before = 0, span = Math.hypot(route[2] - route[0], route[3] - route[1]), from = 0, to = -1, run = 0;
  for (let i = 0; i < count; i++) {
    const at = i * ROUTE_STEP_M;
    while (leg + 2 < route.length && at > before + span) { before += span; leg += 2; span = Math.hypot(route[leg] - route[leg - 2], route[leg + 1] - route[leg - 1]); }
    const t = span > 0 ? Math.min(1, (at - before) / span) : 0;
    let x = origin.x + route[leg - 2] + (route[leg] - route[leg - 2]) * t;
    let z = origin.z + route[leg - 1] + (route[leg + 1] - route[leg - 1]) * t;
    // Guide walkers crossing a bridge or its physical timber/stone approach ramps cleanly inside the handrails!
    const br = bridgeAt?.(x, z);
    if (br) {
      const safeAcross = Math.max(0.25, br.halfWidth - 0.30);
      if (br.across > safeAcross) {
        const b = br.bridge;
        const ux = b.ux || 0, uz = b.uz || 1;
        const clamped = Math.sign(br.signedAcross || 1) * safeAcross;
        x = b.x + ux * br.signedAlong - uz * clamped;
        z = b.z + uz * br.signedAlong + ux * clamped;
      }
    }
    points[i * 2] = x;
    points[i * 2 + 1] = z;
    if (blocked?.(x, z)) run = i + 1; else if (i - run > to - from) { from = run; to = i; }
  }
  if (to - from < 2) return { route, samples, fromDoor: false, whole: false, cut: true };
  // Measure real walkable lateral half-width AND cross-street terrain slope so villagers & street mounts
  // stand flush on sloped hillside cobblestones even when offset laterally from the street centerline.
  const lateralInfoAt = (idx, y0) => {
    const x = points[idx * 2], z = points[idx * 2 + 1];
    const br = bridgeAt?.(x, z);
    const onBridge = Boolean(br && br.y >= y0 - 0.12);
    const onDeck = Boolean(onBridge || onDeckAt?.(x, z));
    if (onBridge) {
      const bridgeHw = Math.max(0.32, Math.min(2.25, br.halfWidth - br.across - 0.12));
      return packRouteHalfWidthSlope(bridgeHw, 0, true);
    }
    if (typeof blocked !== 'function') return packRouteHalfWidthSlope(FOLK_LANE_M, 0, onDeck);
    const i0 = Math.max(from, idx - 2), i1 = Math.min(to, idx + 3);
    const dx = points[i1 * 2] - points[i0 * 2], dz = points[i1 * 2 + 1] - points[i0 * 2 + 1];
    const len = Math.hypot(dx, dz) || 1;
    const rx = dz / len, rz = -dx / len;
    const probeSide = (sign) => {
      let clear = FOLK_LANE_M, sampleD = 0, sampleY = y0;
      for (const dist of [0.75, 1.20, 1.65, 2.10, 2.50]) {
        const px = x + rx * sign * dist, pz = z + rz * sign * dist;
        if (blocked(px, pz)) break;
        const py = heightAt(px, pz);
        if (!Number.isFinite(py) || py < 0.20 || Math.abs(py - y0) > 0.75) break;
        clear = dist - 0.25;
        sampleD = dist;
        sampleY = py;
      }
      return { clear, sampleD, sampleY };
    };
    const pos = probeSide(1), neg = probeSide(-1);
    const hw = Math.max(FOLK_LANE_M, Math.min(2.25, Math.min(pos.clear, neg.clear)));
    // Rigid stone quays, piers, and bridges are flat architectural decks (zero cross-slope, zero terrain ground-lift).
    if (onDeck) return packRouteHalfWidthSlope(hw, 0, true);
    // Measure cross-street slope right at the walker's actual walkable half-width so curbs/terraces beyond hw never skew footing.
    const probeD = Math.min(hw, 1.65);
    const yPos = heightAt(x + rx * probeD, z + rz * probeD);
    const yNeg = heightAt(x - rx * probeD, z - rz * probeD);
    const crossSlope = Number.isFinite(yPos) && Number.isFinite(yNeg) && yPos > 0.15 && yNeg > 0.15
      ? (yPos - yNeg) / (2 * probeD)
      : (pos.sampleD + neg.sampleD > 0.2 ? (pos.sampleY - neg.sampleY) / (pos.sampleD + neg.sampleD) : 0);
    return packRouteHalfWidthSlope(hw, crossSlope, false);
  };
  for (let i = from; i <= to; i++) {
    const x = points[i * 2], z = points[i * 2 + 1], y0 = heightAt(x, z);
    samples.push(x, y0, z, lateralInfoAt(i, y0));
  }
  return { route, samples, fromDoor: from === 0, whole: to === count - 1 && length <= FOLK_WAY_MOST_M, cut: from > 0 || to < count - 1 };
}
const sameWay = (a, b) => a.length === b.length && a.every((v, k) => v === b[k]);

/**
 * The streets of a port with the model's people on them. `plan` is what the model's `folk` answered; `origin` the
 * middle of the board's ground in the streets' own coordinates; `heightAt(x, z)` the ground there; `base` the port's
 * streets as they were laid (its ways, doors and those who walk between its own buildings), or null.
 */
export function boardFolkStreets({ plan: asked, origin, heightAt, base = null, kept = null, blocked = null, away = null, indigenous = null, onDeckAt = null, bridgeAt = null }) {
  const isIndigenous = Boolean(indigenous ?? base?.indigenous ?? asked?.indigenous);
  const about = (list) => away?.size ? list.filter((person) => !away.has(person.id)) : list;
  const plan = { ...asked, people: about(asked.people), others: about(asked.others) };
  const own = base?.people > 0 && base.walkers && base.samples ? Math.min(base.people, Math.floor(base.walkers.length / WALKER_WORDS), plan.others.length) : 0;
  const ownSamples = own ? base.samples.length / 4 : 0;
  const samples = [], ways = [], taken = kept ? new Map() : null;
  let cut = 0;
  for (const person of plan.people) {
    const before = kept?.get(person.id), way = before && sameWay(before.route, person.route) ? before : folkWay(person.route, origin, heightAt, blocked, onDeckAt, bridgeAt);
    taken?.set(person.id, way);
    const first = ownSamples + samples.length / 4, count = way.samples.length / 4;
    if (way.cut) cut++;
    if (!count) continue;
    for (let k = 0; k < way.samples.length; k++) samples.push(way.samples[k]);
    ways.push({ person, first, count, whole: way.whole, fromDoor: way.fromDoor });
  }
  if (kept) { kept.clear(); for (const [id, way] of taken) kept.set(id, way); }
  const people = ways.length + own;
  const buffer = new ArrayBuffer(people * WALKER_WORDS * 4), words = new Uint32Array(buffer), floats = new Float32Array(buffer), souls = new Array(people);
  const here = (point) => [origin.x + point[0], origin.z + point[1]];
  let mountedCount = 0;

  ways.forEach(({ person, first, count, whole, fromDoor }, w) => {
    const at = w * WALKER_WORDS, id = person.id, roll = (salt) => folkRoll(id, salt);
    const lengthM = (count - 1) * ROUTE_STEP_M;
    const mounted = isMountedSoul(person, { indigenous: isIndigenous, crowdCount: people, routeMetres: lengthM, onPier: false });
    const stays = FOLK_STAYS[person.goal] ?? FOLK_STAYS.work;
    const pauses = !mounted && person.goal !== 'play' && roll(5) < FOLK_PAUSE_SHARE;
    words[at] = first; words[at + 1] = count;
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
    };
    if (mounted) {
      soulRec.mounted = true;
      mountedCount++;
    }
    souls[w] = soulRec;
  });
  if (own) {
    const from = new Uint32Array(base.walkers.buffer, base.walkers.byteOffset, own * WALKER_WORDS);
    words.set(from, ways.length * WALKER_WORDS);
    for (let k = 0; k < own; k++) {
      const at = (ways.length + k) * WALKER_WORDS, soul = plan.others[k];
      const baseFlags = words[at + 11] & ~WALKER_MOUNTED_FLAG;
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
      souls[ways.length + k] = soulRec;
    }
  }
  const all = new Float32Array(ownSamples * 4 + samples.length);
  if (own) all.set(base.samples, 0);
  all.set(samples, ownSamples * 4);
  const out = { ...(base ?? {}), samples: all, walkers: floats, people, souls, folk: { day: plan.day, date: plan.date, sunday: plan.sunday, planned: ways.length, own, cut } };
  if (isIndigenous) {
    out.indigenous = true;
    out.mountSeeds = { routes: new Float32Array(0), seeds: new Float32Array(0), count: 0, walkerIndices: [] };
  } else if (mountedCount > 0) {
    out.mountSeeds = buildStreetMountSeeds(out, { indigenous: false });
  }
  return out;
}

export { boardFolkStreets as crowdFromBoard };

// What a soul is doing, in words, from where its walker is on its way (js/audio.js townWalkerStride gives `stride`,
// null while they are indoors or home after dark).
export function folkDoing(soul, stride, length) {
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
