// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// How many triangles the scene demands and submits, family by family and pass by pass, against the one budget
// (AGENTS.md rule 3, item 5).
//
// Counted on the GPU from the draws' own indirect arguments: after the frame's render passes, each family's indirect
// records are copied into one gather buffer and summed by one small compute pass, multiplied by each record's active
// pass-use count on this encoder (visibility, color, shadow, capture) alongside its pre-clamp view demand and any
// direct draw counts (e.g. ocean, inland water, fixed effects). A read arrives a few frames late and never stalls a
// frame, tagged with a common `frameId` and distinct GPU frame time (`gpuMs`).
//
// Kept strictly distinct on every readout:
//   - `demandTotal` (alias `total`): pre-clamp requested view triangles (for saturation detection & budget control)
//   - `shadowDemandTotal`: single-pass coarse shadow demand (unique shadow cut, before multi-cascade repeats)
//   - `submittedTotal`: total GPU-submitted triangles across every active pass (visibility + color + shadow + capture)
//   - `passes`: `{ visibility, color, shadow, capture }` (each = indirect × active uses + direct draws)
//   - `fixedTotal`: non-scalable work the shared pixel-error scalar cannot reduce (a subset of `submittedTotal`)
//   - `gpuMs`: GPU frame window duration, kept separate from triangle counts
//   - `frameId`: common frame counter shared with the HUD and independent encoder probes
import { CONTINUUM_TRIANGLE_BUDGET, continuumPixelError } from './continuum-core.js';
import { CONTINUUM_LISTS, CONTINUUM_VIEW_LISTS, CONTINUUM_SHADOW_LISTS, CONTINUUM_CAPTURE_LISTS, CONTINUUM_CARD_LIST, CONTINUUM_ENTRY_TRIANGLES } from './continuum-format.js';

const CONTINUUM_CENSUS_BUCKETS = 6;
const CONTINUUM_CENSUS_BUCKET = Object.freeze({
  demand: 0,
  visibility: 1,
  color: 2,
  shadow: 3,
  capture: 4,
  fixed: 5,
});
const CONTINUUM_CENSUS_PASS_NAMES = Object.freeze(['visibility', 'color', 'shadow', 'capture']);
const CONTINUUM_CENSUS_REGION_WORDS = 8;

const CONTINUUM_CENSUS_WGSL = /* wgsl */`
struct CensusRegion {
  first: u32,
  records: u32,
  stride: u32,
  slot: u32,
  mult: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
}
@group(0) @binding(0) var<storage, read> regions: array<CensusRegion>;
@group(0) @binding(1) var<storage, read> records: array<u32>;
@group(0) @binding(2) var<storage, read_write> totals: array<atomic<u32>>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&regions)) { return; }
  let r = regions[id.x];
  if (r.records == 0u || r.mult == 0u) { return; }
  var sum = 0u;
  for (var k = 0u; k < r.records; k++) {
    let at = r.first + k * r.stride;
    if (r.stride == 1u) { sum += records[at]; } else { sum += (records[at] / 3u) * records[at + 1u]; }
  }
  if (sum > 0u) { atomicAdd(&totals[r.slot], sum * r.mult); }
}`;

const continuumCensusLayouts = new WeakMap();
function continuumCensusBindGroupLayout(device) {
  let bgl = continuumCensusLayouts.get(device);
  if (!bgl) {
    const C = GPUShaderStage.COMPUTE;
    bgl = device.createBindGroupLayout({
      label: 'continuum census',
      entries: [
        { binding: 0, visibility: C, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: C, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: C, buffer: { type: 'storage' } },
      ],
    });
    continuumCensusLayouts.set(device, bgl);
  }
  return bgl;
}
const continuumCensusPipelines = new WeakMap();
function requestContinuumCensusPipeline(device) {
  let pending = continuumCensusPipelines.get(device);
  if (!pending) {
    const module = device.createShaderModule({ label: 'continuum census', code: CONTINUUM_CENSUS_WGSL });
    const layout = device.createPipelineLayout({ label: 'continuum census', bindGroupLayouts: [continuumCensusBindGroupLayout(device)] });
    pending = device.createComputePipelineAsync({
      label: 'continuum census', layout, compute: { module, entryPoint: 'main' },
    }).catch((err) => {
      if (continuumCensusPipelines.get(device) === pending) continuumCensusPipelines.delete(device);
      throw err;
    });
    continuumCensusPipelines.set(device, pending);
  }
  return pending;
}

export function createContinuumCensus(device, { maxFamilies = 32 } = {}) {
  const STORAGE = GPUBufferUsage.STORAGE, COPY_DST = GPUBufferUsage.COPY_DST, COPY_SRC = GPUBufferUsage.COPY_SRC;
  const totalWords = maxFamilies * CONTINUUM_CENSUS_BUCKETS;
  const names = [];
  const totals = device.createBuffer({ label: 'continuum census totals', size: totalWords * 4, usage: STORAGE | COPY_SRC | COPY_DST });
  let stagingWordsCap = Math.max(totalWords, 256);
  let staging = device.createBuffer({ label: 'continuum census read', size: stagingWordsCap * 4, usage: GPUBufferUsage.MAP_READ | COPY_DST });
  const bgl = continuumCensusBindGroupLayout(device);
  let pipeline = null, destroyed = false;
  requestContinuumCensusPipeline(device).then((compiled) => { if (!destroyed && !pipeline) pipeline = compiled; }, () => {});
  const ensurePipeline = () => {
    if (!pipeline) {
      // Fallback only if a synchronous test calls encode() directly without waiting for .idle.
      const module = device.createShaderModule({ label: 'continuum census', code: CONTINUUM_CENSUS_WGSL });
      const layout = device.createPipelineLayout({ label: 'continuum census', bindGroupLayouts: [bgl] });
      pipeline = device.createComputePipeline({ label: 'continuum census', layout, compute: { module, entryPoint: 'main' } });
    }
    return pipeline;
  };
  let gather = null, gatherCapWords = 0, regionBuffer = null, regionCapWords = 0, group = null;
  let regionSig = '', regionCount = 0, prevRegionWords = 0;
  let copies = [], sceneCopies = [], sceneWordsTotal = 0, directItems = [];
  let reading = false, copiedThisFrame = false, latest = null;
  let copiedPixels = 0, copiedScenes = [], copiedWords = totalWords, copiedAux = null, copiedDirect = [], copiedFrameId = null, copiedGpuMs = null;

  const familyOf = (name) => {
    let at = names.indexOf(name);
    if (at < 0) { if (names.length >= maxFamilies) throw Error(`continuum census holds ${maxFamilies} families`); at = names.push(name) - 1; }
    return at;
  };

  // Lays the frame's indirect draws out in the gather buffer and emits per-pass regions with exact active pass counts.
  function layout(sources, aux) {
    const regions = [];
    copies = [];
    sceneCopies = [];
    directItems = [];
    const seenScene = new Map();
    let words = 0, sceneWords = 0;

    const pushRegion = (first, records, stride, family, bucket, mult) => {
      if (!(records > 0) || !(mult > 0)) return;
      regions.push(first, records, stride, family * CONTINUUM_CENSUS_BUCKETS + bucket, mult, 0, 0, 0);
    };

    for (const { name, draws } of sources) {
      const family = familyOf(name);
      for (const d of draws || []) {
        if (!d) continue;
        if (d.direct > 0) {
          const bName = d.bucket ?? 'color';
          const bucket = CONTINUUM_CENSUS_BUCKET[bName] ?? CONTINUUM_CENSUS_BUCKET.color;
          directItems.push({ family, bucket, triangles: Math.round(d.direct), fixed: Boolean(d.fixed), isDemand: Boolean(d.isDemand) });
          continue;
        }
        if (!d.buffer || !(d.records > 0)) continue;
        const stride = d.stride === 4 || d.stride === 1 ? d.stride : 5;
        const cs = d.continuumScene;
        if (cs?.buffer && cs.words >= 24) {
          // 1. Pre-clamp real view demand words (stride 1).
          const demandAt = words;
          copies.push({ buffer: d.buffer, offset: d.offset | 0, at: demandAt * 4, bytes: d.records * stride * 4 });
          words += d.records * stride;
          pushRegion(demandAt, d.records, stride, family, CONTINUUM_CENSUS_BUCKET.demand, 1);

          // 2. Actual hardware indirect records for every continuum list, multiplied on the GPU by active pass uses.
          let listWordsAt = seenScene.get(cs.buffer);
          if (listWordsAt === undefined) {
            listWordsAt = words;
            const drawRecWords = CONTINUUM_LISTS.length * 4;
            copies.push({ buffer: cs.buffer, offset: 0, at: listWordsAt * 4, bytes: drawRecWords * 4 });
            words += drawRecWords;
            seenScene.set(cs.buffer, listWordsAt);
            sceneCopies.push({
              family, name, buffer: cs.buffer, words: cs.words | 0, wordOffset: sceneWords,
              capacity: cs.capacity | 0, lists: cs.lists ?? [], label: cs.label ?? name, people: d.people ?? 0,
            });
            sceneWords += cs.words | 0;
          }
          const lu = cs.listUses;
          if (lu) {
            for (let list = 0; list < CONTINUUM_LISTS.length; list++) {
              const first = listWordsAt + list * 4;
              const vu = lu.visibility?.[list] | 0;
              const cu = lu.color?.[list] | 0;
              const su = lu.shadow?.[list] | 0;
              const capu = lu.capture?.[list] | 0;
              if (vu > 0) pushRegion(first, 1, 4, family, CONTINUUM_CENSUS_BUCKET.visibility, vu);
              if (cu > 0) pushRegion(first, 1, 4, family, CONTINUUM_CENSUS_BUCKET.color, cu);
              if (su > 0) pushRegion(first, 1, 4, family, CONTINUUM_CENSUS_BUCKET.shadow, su);
              if (capu > 0) pushRegion(first, 1, 4, family, CONTINUUM_CENSUS_BUCKET.capture, capu);
            }
          } else {
            // Fallback when a caller provides a continuumScene without per-pass listUses.
            for (let list = 0; list < CONTINUUM_LISTS.length; list++) {
              const first = listWordsAt + list * 4;
              if (list < CONTINUUM_VIEW_LISTS || list === CONTINUUM_CARD_LIST) {
                pushRegion(first, 1, 4, family, CONTINUUM_CENSUS_BUCKET.color, 1);
              } else if (CONTINUUM_SHADOW_LISTS.includes(list)) {
                pushRegion(first, 1, 4, family, CONTINUUM_CENSUS_BUCKET.shadow, 1);
              } else if (CONTINUUM_CAPTURE_LISTS.includes(list)) {
                pushRegion(first, 1, 4, family, CONTINUUM_CENSUS_BUCKET.capture, 1);
              }
            }
          }
          continue;
        }
        // Plain GPU indirect records (landContinuum, meadow blades, gunnery volumes, or unit-test buffers).
        const at = words;
        copies.push({ buffer: d.buffer, offset: d.offset | 0, at: at * 4, bytes: d.records * stride * 4 });
        words += d.records * stride;
        const uses = d.uses === undefined ? 1 : (d.uses | 0);
        const bucket = CONTINUUM_CENSUS_BUCKET[d.bucket ?? 'color'] ?? CONTINUUM_CENSUS_BUCKET.color;
        if (d.isDemand !== false) pushRegion(at, d.records, stride, family, CONTINUUM_CENSUS_BUCKET.demand, 1);
        if (uses > 0) {
          pushRegion(at, d.records, stride, family, bucket, uses);
          if (d.fixed) pushRegion(at, d.records, stride, family, CONTINUUM_CENSUS_BUCKET.fixed, uses);
        }
      }
    }

    if (aux?.direct) {
      for (const item of aux.direct) {
        if (!item || !(item.triangles > 0)) continue;
        const family = familyOf(item.family || 'fixed');
        const bucket = CONTINUUM_CENSUS_BUCKET[item.bucket ?? 'color'] ?? CONTINUUM_CENSUS_BUCKET.color;
        directItems.push({ family, bucket, triangles: Math.round(item.triangles), fixed: Boolean(item.fixed), isDemand: Boolean(item.isDemand) });
      }
    }

    sceneWordsTotal = sceneWords;
    regionCount = regions.length / CONTINUUM_CENSUS_REGION_WORDS;
    const needGather = Math.max(16, words);
    const needRegions = Math.max(CONTINUUM_CENSUS_REGION_WORDS, regions.length);
    let rebind = !group;
    if (needGather > gatherCapWords || !gather) {
      gather?.destroy();
      gatherCapWords = Math.max(needGather * 2, 256);
      gather = device.createBuffer({ label: 'continuum census records', size: gatherCapWords * 4, usage: STORAGE | COPY_DST });
      rebind = true;
    }
    if (needRegions > regionCapWords || !regionBuffer) {
      regionBuffer?.destroy();
      regionCapWords = Math.max(needRegions * 2, 256);
      regionBuffer = device.createBuffer({ label: 'continuum census regions', size: regionCapWords * 4, usage: STORAGE | COPY_DST });
      regionSig = '';
      prevRegionWords = 0;
      rebind = true;
    }
    if (rebind) {
      group = device.createBindGroup({
        layout: bgl,
        entries: [
          { binding: 0, resource: { buffer: regionBuffer } },
          { binding: 1, resource: { buffer: gather } },
          { binding: 2, resource: { buffer: totals } },
        ],
      });
    }
    const sig = regions.join(',');
    if (sig !== regionSig) {
      regionSig = sig;
      const writeLen = Math.max(regions.length, prevRegionWords);
      if (writeLen > 0) {
        const padded = new Uint32Array(writeLen);
        padded.set(regions, 0);
        device.queue.writeBuffer(regionBuffer, 0, padded);
      }
      prevRegionWords = regions.length;
    }
  }

  return {
    get budget() { return CONTINUUM_TRIANGLE_BUDGET; },
    // No read is in flight and the async pipeline has compiled: a count encoded now is read back with zero compile stall.
    get idle() { return !reading && !destroyed && Boolean(pipeline); },
    // Latest GPU readout with distinct demand, pass-accurate submitted, fixed work, GPU time, and common frame ID.
    get latest() { return latest; },
    // After the frame's render passes: copy each family's indirect records and sum them on the GPU.
    encode(encoder, sources, aux = null) {
      copiedThisFrame = false;
      layout(sources, aux);
      encoder.clearBuffer(totals);
      if (regionCount) {
        const activePipe = ensurePipeline();
        for (const c of copies) encoder.copyBufferToBuffer(c.buffer, c.offset, gather, c.at, c.bytes);
        const pass = encoder.beginComputePass({ label: 'continuum census' });
        pass.setPipeline(activePipe); pass.setBindGroup(0, group); pass.dispatchWorkgroups(Math.ceil(regionCount / 64));
        pass.end();
      }
      if (!reading) {
        const neededWords = totalWords + sceneWordsTotal;
        if (neededWords > stagingWordsCap) {
          staging.destroy();
          stagingWordsCap = Math.max(neededWords * 2, 256);
          staging = device.createBuffer({ label: 'continuum census read', size: stagingWordsCap * 4, usage: GPUBufferUsage.MAP_READ | COPY_DST });
        }
        encoder.copyBufferToBuffer(totals, 0, staging, 0, totalWords * 4);
        for (const sc of sceneCopies) {
          encoder.copyBufferToBuffer(sc.buffer, 0, staging, (totalWords + sc.wordOffset) * 4, sc.words * 4);
        }
        copiedScenes = sceneCopies.slice();
        copiedWords = neededWords;
        copiedDirect = directItems.slice();
        copiedAux = aux ? { ...aux } : null;
        copiedFrameId = aux?.frameId ?? null;
        copiedGpuMs = Number.isFinite(aux?.gpuMs) ? aux.gpuMs : null;
        copiedThisFrame = true;
        copiedPixels = continuumPixelError();
      }
    },
    // After the frame is submitted: start reading this frame's count if it was copied out.
    afterSubmit() {
      if (!copiedThisFrame || reading) return;
      reading = true; copiedThisFrame = false;
      const pixels = copiedPixels, scenesSnap = copiedScenes, wordsCount = copiedWords;
      const auxSnap = copiedAux, directSnap = copiedDirect, frameId = copiedFrameId, gpuMs = copiedGpuMs;
      staging.mapAsync(GPUMapMode.READ, 0, wordsCount * 4).then(() => {
        const words = new Uint32Array(staging.getMappedRange(0, wordsCount * 4).slice(0));
        staging.unmap();
        const families = {}, breakdown = {};
        for (let i = 0; i < names.length; i++) {
          const name = names[i];
          const off = i * CONTINUUM_CENSUS_BUCKETS;
          const demanded = words[off + CONTINUUM_CENSUS_BUCKET.demand];
          const visibility = words[off + CONTINUUM_CENSUS_BUCKET.visibility];
          const color = words[off + CONTINUUM_CENSUS_BUCKET.color];
          const shadow = words[off + CONTINUUM_CENSUS_BUCKET.shadow];
          const capture = words[off + CONTINUUM_CENSUS_BUCKET.capture];
          const fixed = words[off + CONTINUUM_CENSUS_BUCKET.fixed];
          families[name] = demanded;
          breakdown[name] = {
            demanded,
            visibilitySubmitted: visibility,
            colorSubmitted: color,
            shadowSubmitted: shadow,
            captureSubmitted: capture,
            shadowDemand: 0,
            fixedSubmitted: fixed,
            submitted: visibility + color + shadow + capture,
            liveInstances: 0,
            capacity: 0,
            scenes: 0,
            entries: CONTINUUM_LISTS.map(() => 0),
            room: CONTINUUM_LISTS.map(() => 0),
            maxFill: 0,
            clamped: [],
          };
        }
        for (const item of directSnap) {
          const name = names[item.family];
          const b = breakdown[name];
          if (!b) continue;
          if (item.isDemand) { b.demanded += item.triangles; families[name] = b.demanded; }
          if (item.bucket === CONTINUUM_CENSUS_BUCKET.visibility) b.visibilitySubmitted += item.triangles;
          else if (item.bucket === CONTINUUM_CENSUS_BUCKET.color) b.colorSubmitted += item.triangles;
          else if (item.bucket === CONTINUUM_CENSUS_BUCKET.shadow) b.shadowSubmitted += item.triangles;
          else if (item.bucket === CONTINUUM_CENSUS_BUCKET.capture) b.captureSubmitted += item.triangles;
          if (item.fixed) b.fixedSubmitted += item.triangles;
          b.submitted = b.visibilitySubmitted + b.colorSubmitted + b.shadowSubmitted + b.captureSubmitted;
        }
        // Per-scene list saturation, live instances, and single-pass shadow cut demand.
        const CONTINUUM_CENSUS_LIVE_WORD = CONTINUUM_LISTS.length * 4 + CONTINUUM_VIEW_LISTS;
        for (const sc of scenesSnap) {
          const b = breakdown[sc.name];
          if (!b) continue;
          const base = totalWords + sc.wordOffset;
          b.scenes++;
          b.capacity += sc.capacity;
          if (sc.words > CONTINUUM_CENSUS_LIVE_WORD) b.liveInstances += words[base + CONTINUUM_CENSUS_LIVE_WORD];
          for (let list = 0; list < CONTINUUM_LISTS.length; list++) {
            const count = words[base + list * 4 + 1] ?? 0;
            const room = sc.lists?.[list]?.[1] ?? 0;
            b.entries[list] += count;
            b.room[list] += room;
            if (CONTINUUM_SHADOW_LISTS.includes(list)) {
              b.shadowDemand += count * CONTINUUM_ENTRY_TRIANGLES[list];
            }
            if (room > 0) {
              const fill = count / room;
              if (fill > b.maxFill) b.maxFill = fill;
              if (count >= room && !b.clamped.includes(CONTINUUM_LISTS[list])) b.clamped.push(CONTINUUM_LISTS[list]);
            }
          }
        }
        let demandTotal = 0, shadowDemandTotal = 0, fixedTotal = 0;
        let visibilityTotal = 0, colorTotal = 0, shadowTotal = 0, captureTotal = 0;
        const clampedFamilies = [];
        for (const [name, b] of Object.entries(breakdown)) {
          demandTotal += b.demanded;
          shadowDemandTotal += b.shadowDemand;
          visibilityTotal += b.visibilitySubmitted;
          colorTotal += b.colorSubmitted;
          shadowTotal += b.shadowSubmitted;
          captureTotal += b.captureSubmitted;
          fixedTotal += b.fixedSubmitted;
          if (b.clamped.length) clampedFamilies.push(`${name}(${b.clamped.join(',')})`);
        }
        const submittedTotal = visibilityTotal + colorTotal + shadowTotal + captureTotal;
        const passes = { visibility: visibilityTotal, color: colorTotal, shadow: shadowTotal, capture: captureTotal };
        // Keep pre-clamp demand (`demandTotal + shadowDemandTotal`), actual pass-multiplied submissions
        // (`submittedTotal`), fixed unscalable work (`fixedTotal`), and GPU time (`gpuMs`) strictly distinct.
        latest = {
          frameId,
          gpuMs,
          families,
          total: demandTotal,
          demandTotal,
          shadowDemandTotal,
          submittedTotal,
          scalableSubmittedTotal: Math.max(0, submittedTotal - fixedTotal),
          fixedTotal,
          passes,
          shadowTotal,
          captureTotal,
          budgeted: demandTotal + shadowDemandTotal,
          clampedFamilies,
          breakdown,
          aux: auxSnap,
          budget: CONTINUUM_TRIANGLE_BUDGET,
          pixels,
        };
      }).catch(() => {}).finally(() => { reading = false; });
    },
    destroy() { destroyed = true; gather?.destroy(); regionBuffer?.destroy(); totals.destroy(); staging.destroy(); },
  };
}
