// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The generated, textured models about the nearest port, and the iron in the air, drawn through the one continuum
// (js/continuum-scene.js), worn by the props' material (js/wgsl/prop-continuum.js): every frame the GPU cuts each by
// projected error, from its own mesh, cluster by cluster, through its far body to a single splat. JavaScript uploads a port's props once when it comes into reach.
// After that it sends only what changes: a prop when what it stood on has gone, and a prop's shard flights when a shot
// breaks it and again as each shard comes to rest. A broken prop is drawn as its shards (the SHARDED pose kind,
// js/wgsl/continuum-kinds.js), each a cut of its own clusters riding its flight. The balls are placed each update by the gunnery effects (js/gunnery-effects.js shot).
// The models' physics (js/port-props.js) is read from the same files the atlas was baked from, and their textures,
// decoded by the browser, are loaded only once a port needs them.
import { PROP_MODELS, preparePortJetties, propDrawRadius, propOwner, readPropModel, stepJettyFracture } from './port-props.js';
import { SIM_CLOCK_LOOP_S } from './wgsl/common.js';
import { LAND_SHADOW_FORMAT } from './shadows.js';
import { GUNNERY_FX_LIMITS } from './gunnery-effects.js';
import { sharedNeuralPbrBank } from './neural-pbr.js';
import { PROP_CONTINUUM_SHOT, PROP_CONTINUUM_TYPES, PROP_CONTINUUM_PIGMENT_SIZE, loadPropContinuum, propContinuumUrban } from './prop-continuum.js';
import { createVesselCargoGPU } from './vessel-cargo.js';
import { VESSEL_CARGO_MAX_SLOTS } from './wgsl/vessel-cargo.js';
import { PROP_CONTINUUM_MATERIAL_SPEC } from './wgsl/prop-continuum.js';
import { CONTINUUM_BROKEN, CONTINUUM_GONE, CONTINUUM_KIND, continuumRoom } from './continuum-format.js';
import { CONTINUUM_GROUNDED } from './continuum-ground.js';
import { requestContinuumAtlas, requestContinuumPrograms, requestContinuumView, requestContinuumCapture, continuumCaptureDraw, createContinuumScene } from './continuum-scene.js';
import { requestContinuumCardRenderer, createContinuumCardSceneBindings, bakeContinuumCardAtlas } from './continuum-cards.js';
import { CONTINUUM_CARD_TINT_NONE } from './wgsl/continuum-cards.js';

const PROP_REACH_M = 3600;
const PROP_CHECK_FRAMES = 30;
// A prop's block in the shard records, as the SHARDED kind reads it: one vec4f for its clock and its shard count, then
// each shard's flight (four vec4f), then a float of wear a shard.
const BLOCK_HEAD_FLOATS = 4;
const SHARD_FLOATS = 16;
const propBlockFloats = (records) => { const shards = records.length / SHARD_FLOATS; return BLOCK_HEAD_FLOATS + records.length + Math.ceil(shards / 4) * 4; };

// Every model's image in its own layer of one array, each fitted to the same square, in half-size steps to one texel.
async function uploadPigments(device, models, size = PROP_CONTINUUM_PIGMENT_SIZE) {
  const levels = Math.log2(size) + 1;
  const texture = device.createTexture({ label: 'prop pigments', size: [size, size, models.length], mipLevelCount: levels, format: 'rgba8unorm-srgb', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
  for (const [layer, model] of models.entries()) {
    const bitmap = await createImageBitmap(new Blob([model.image], { type: model.mime }), { colorSpaceConversion: 'none' });
    for (let level = 0; level < levels; level++) {
      const side = Math.max(1, size >> level);
      const source = await createImageBitmap(bitmap, { resizeWidth: side, resizeHeight: side, resizeQuality: 'high', colorSpaceConversion: 'none' });
      device.queue.copyExternalImageToTexture({ source }, { texture, mipLevel: level, origin: [0, 0, layer] }, [side, side, 1]);
      source.close();
    }
    bitmap.close();
  }
  return texture;
}

export function createProps({ device, frameUBO, transView, skyView, sampClamp, envCubeView, sunVisBuf, shadows, playerShadows = null, shader, format = 'rgba16float', samples = 4, waterOptics = null, resources = null, clouds = null, isMobile = false }) {
  const B = GPUBufferUsage;
  const neuralPbr = sharedNeuralPbrBank(device);
  const buffer = (label, data, usage) => { const b = device.createBuffer({ label, size: Math.max(4, data.byteLength), usage: usage | B.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };
  // The shader shared with hulls looks up a ship for its gun flashes. There is none ashore.
  const hullData = new Float32Array(52);
  hullData.set([1, 0, 0, 1], 0); hullData.set([0, 1, 0, 0], 4); hullData.set([0, 0, -1, 0], 8); hullData.set([3.6, 12, 1, 1], 12);
  const hull = buffer('prop ship stand-in', hullData, B.UNIFORM);
  const sampler = device.createSampler({ label: 'prop pigment', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 8 });
  // Shot is plain iron and reads no pigment: until a port's are loaded the array is one empty texel.
  let pigment = device.createTexture({ label: 'prop pigments (none yet)', size: [1, 1, 1], format: 'rgba8unorm-srgb', usage: GPUTextureUsage.TEXTURE_BINDING });
  let ready = null, sceneGroup = null, kit = null, kitLoading = null, unavailable = false, activePort = null, scene = null, clutter = null, shot = null, frameCount = 0, destroyed = false;
  let playerCargoScene = null, vesselCargoScene = null, vesselCargoGPU = null, vesselCargoStarting = false, lastCargoArgs = null;
  let heldPropsScene = null;
  let shotPlaced = null, submerged = null, under = null;
  let worldOffsetX = 0, worldOffsetZ = 0;
  let cardResources = resources, cardClouds = clouds, propCards = null, cardsBaking = false;

  function maybeBakeCards() {
    if (destroyed || propCards || cardsBaking || !ready || !kit || !cardResources || !cardClouds) return;
    cardsBaking = true;
    requestContinuumCardRenderer({ device, shader, format, samples, pages: ready.atlas.pages.length }).then(async (cardRenderer) => {
      if (destroyed) { cardsBaking = false; return; }
      const cardAtlas = await bakeContinuumCardAtlas({
        device, shader, renderer: cardRenderer, atlas: ready.atlas, words: ready.atlas.words,
        material: PROP_CONTINUUM_MATERIAL_SPEC,
        typeIds: PROP_MODELS.map((_, i) => i),
        bakeGroup0Entries: [{ binding: 0, resource: pigment.createView({ dimension: '2d-array' }) }, { binding: 1, resource: sampler }],
        cellSize: isMobile ? 32 : 64, batchSize: isMobile ? 1 : 2, tintMode: CONTINUUM_CARD_TINT_NONE, salt: PROP_CONTINUUM_MATERIAL_SPEC.salt,
        isCancelled: () => destroyed, label: 'prop cards',
      });
      cardsBaking = false;
      if (!cardAtlas) return;
      if (destroyed) { cardAtlas.destroy(); return; }
      const cardBindings = (cardResources && cardClouds)
        ? createContinuumCardSceneBindings({ device, renderer: cardRenderer, resources: cardResources, clouds: cardClouds })
        : null;
      propCards = { atlas: cardAtlas, renderer: cardRenderer, bindings: cardBindings };
      if (cardBindings) {
        scene?.continuum.setCards(cardAtlas, cardRenderer, cardBindings);
        clutter?.setCards(cardAtlas, cardRenderer, cardBindings);
        playerCargoScene?.setCards(cardAtlas, cardRenderer, cardBindings);
        vesselCargoScene?.setCards(cardAtlas, cardRenderer, cardBindings);
        heldPropsScene?.setCards(cardAtlas, cardRenderer, cardBindings);
      }
    }).catch((err) => { cardsBaking = false; console.warn('Prop octahedral card bake failed:', err); });
  }

  function makeSceneGroup() {
    if (!ready) return;
    const entries = [
      [0, { buffer: frameUBO }], [1, { buffer: hull }], [4, transView], [5, sampClamp], [6, envCubeView], [7, { buffer: sunVisBuf }], [9, skyView],
      [11, pigment.createView({ dimension: '2d-array' })], [12, sampler], ...neuralPbr.propResources,
    ].map(([binding, resource]) => ({ binding, resource }));
    sceneGroup = device.createBindGroup({ label: 'prop continuum', layout: ready.view.pipeline.getBindGroupLayout(0), entries });
    under = continuumCaptureDraw(submerged, entries, shadows);
  }
  // Under water, a jetty's pilings and whatever else stands in the sea, through the water's own capture.
  requestContinuumCapture(waterOptics, PROP_CONTINUUM_MATERIAL_SPEC).then((capture) => { if (destroyed || !capture) return; submerged = capture; makeSceneGroup(); }, (error) => console.warn('props under water', error));

  // One scene of the one cut, of `counts` instances of each type at most.
  const propScene = (counts, label, poses = null, profile = 'props', written = false, shadowUniformOverride = null) => {
    const { capacity, room } = continuumRoom(ready.atlas.types, counts);
    return createContinuumScene({ device, atlas: ready.atlas, programs: ready.programs, capacity, room, view: ready.view, poses, frame: frameUBO, shadowUniform: shadowUniformOverride ?? shadows.uniform, samples, label, profile, written });
  };
  function ensureVesselCargo() {
    if (destroyed || unavailable || vesselCargoGPU || vesselCargoStarting || !ready || !kit) return;
    vesselCargoStarting = true;
    // Split player vessel cargo (receiving & casting into the player vessel's 1 cm shadow map) from
    // AI trade-vessel cargo (receiving & casting into landShadows alongside all AI trade hulls).
    const playerCounts = PROP_CONTINUUM_TYPES.map((_, t) => (t >= 3 && t <= 20 ? 12 : 0));
    const tradeCounts = PROP_CONTINUUM_TYPES.map((_, t) => (t >= 3 && t <= 20 ? Math.ceil(VESSEL_CARGO_MAX_SLOTS / 4) : 0));
    const pCont = propScene(playerCounts, 'player vessel cargo', null, 'props', true, (playerShadows ?? shadows).uniform);
    const tCont = propScene(tradeCounts, 'trade vessel cargo', null, 'props', true, shadows.uniform);
    createVesselCargoGPU({ device, shader, playerScene: pCont, tradeScene: tCont }).then((gpu) => {
      vesselCargoStarting = false;
      if (destroyed) { gpu.destroy(); pCont.destroy(); tCont.destroy(); return; }
      playerCargoScene = pCont;
      vesselCargoScene = tCont;
      vesselCargoGPU = gpu;
      if (propCards?.bindings) {
        playerCargoScene.setCards(propCards.atlas, propCards.renderer, propCards.bindings);
        vesselCargoScene.setCards(propCards.atlas, propCards.renderer, propCards.bindings);
      }
      if (lastCargoArgs) vesselCargoGPU.update(lastCargoArgs);
    }).catch((err) => {
      vesselCargoStarting = false;
      pCont.destroy();
      tCont.destroy();
      console.warn('Vessel cargo GPU init failed:', err);
    });
  }
  // The atlas and the programs are wanted from the start: a ball may be fired anywhere.
  Promise.all([
    requestContinuumAtlas(device, 'prop', () => loadPropContinuum()),
    requestContinuumPrograms({ device, shader, shadowFormat: LAND_SHADOW_FORMAT }),
    requestContinuumView({ device, shader, material: PROP_CONTINUUM_MATERIAL_SPEC, format, samples }),
  ]).then(([atlas, programs, view]) => {
    if (destroyed) return;
    ready = {
      atlas, programs, view,
      lighting: shadows.bind(view.pipeline),
      playerLighting: playerShadows ? playerShadows.bind(view.pipeline) : null,
    };
    makeSceneGroup();
    shot = propScene(PROP_CONTINUUM_TYPES.map((_, t) => (t === PROP_CONTINUUM_SHOT ? GUNNERY_FX_LIMITS.projectiles : 0)), 'shot', null, null);
    if (shotPlaced) placeShot(...shotPlaced);
    ensureVesselCargo();
    maybeBakeCards();
  }).catch((error) => { unavailable = true; console.warn(error.message); });

  // Nothing of a port's costs anything until a port is near, and a failed download only leaves the port as it was.
  function loadKit() {
    kitLoading ??= (async () => {
      const models = await Promise.all(PROP_MODELS.map(async (spec) => {
        const response = await fetch(spec.file);
        if (!response.ok) throw Error(`Prop asset unavailable: ${spec.file}`);
        return readPropModel(new Uint8Array(await response.arrayBuffer()), spec);
      }));
      const pigments = await uploadPigments(device, models, isMobile ? 256 : PROP_CONTINUUM_PIGMENT_SIZE);
      if (destroyed) { pigments.destroy(); return; }
      pigment.destroy();
      pigment = pigments;
      kit = { models };
      makeSceneGroup();
      ensureVesselCargo();
      maybeBakeCards();
    })().catch((error) => { unavailable = true; console.warn(error.message); });
    return kitLoading;
  }

  const pendingRetire = new Set();
  const flushRetired = () => { for (const run of [...pendingRetire]) run(); };
  function dispose(immediate = false) {
    const old = scene, oldClutter = clutter;
    scene = null;
    clutter = null;
    if (!old && !oldClutter) return;
    if (old) for (const item of old.entries) if (item.prop.fracture?.onStruck === item.struck) item.prop.fracture.onStruck = null;
    const drop = () => {
      old?.continuum.destroy(); old?.records.destroy();
      oldClutter?.destroy();
    };
    if (!immediate && typeof device.queue?.onSubmittedWorkDone === 'function') {
      const run = () => { if (!pendingRetire.delete(run)) return; drop(); };
      pendingRetire.add(run);
      device.queue.onSubmittedWorkDone().then(run, run);
    } else {
      drop();
    }
  }

  const ownerGone = (inst) => { const state = inst?.damageState?.state; return state === 'ruined' || state === 'breached'; };
  const ownerStateOf = (item) => item.owner?.inst?.damageState?.state ?? null;
  // A prop as it now stands: gone with what it stood on or when nothing of it is left; broken, its shards flying on
  // their own records, once a shot has moved any; and how far past its model's sphere its timber may lie. One laid on
  // the land itself (`grounded`) stands on the ground the land draws; none laid today is (js/port-props.js: cleats on
  // piers and quays, jetties over the water).
  function placeProp(item) {
    const { prop, at } = item, model = kit.models[prop.model], radius = propDrawRadius(prop, model, ownerStateOf(item)), broken = Boolean(prop.fracture?.damaged);
    scene.continuum.place(at, {
      position: [prop.x, prop.y ?? model.standsAt, prop.z], yaw: prop.yaw ?? 0, type: prop.model,
      kind: broken ? CONTINUUM_KIND.SHARDED : CONTINUUM_KIND.RIGID,
      flags: (radius > 0 ? 0 : CONTINUUM_GONE) | (broken ? CONTINUUM_BROKEN : 0) | (prop.grounded ? CONTINUUM_GROUNDED : 0),
      pose: item.block / 4, reach: Math.max(0, radius - model.radius), seed: at,
    });
  }

  function buildClutter(port) {
    if (clutter) {
      const oldClutter = clutter;
      clutter = null;
      if (typeof device.queue?.onSubmittedWorkDone === 'function') {
        const run = () => { if (!pendingRetire.delete(run)) return; oldClutter.destroy(); };
        pendingRetire.add(run);
        device.queue.onSubmittedWorkDone().then(run, run);
      } else {
        oldClutter.destroy();
      }
    }
    const items = port?.urbanClutter;
    if (!items?.length || !ready || !kit) return;
    const counts = PROP_CONTINUUM_TYPES.map(() => 0);
    const resolved = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const type = propContinuumUrban(it.kind);
      counts[type]++;
      resolved.push({ it, type });
    }
    const cont = propScene(counts, 'urban clutter', null, 'props');
    for (let i = 0; i < resolved.length; i++) {
      const { it, type } = resolved[i];
      cont.place(i, {
        position: [it.x, it.y ?? 0, it.z],
        yaw: it.yaw ?? 0,
        scale: it.scale ?? 1,
        type,
        kind: CONTINUUM_KIND.RIGID,
        flags: it.grounded ? CONTINUUM_GROUNDED : 0,
        seed: i + 4096,
      });
    }
    cont.send(0, resolved.length);
    cont.setCount(resolved.length);
    cont.setWorldOffset(worldOffsetX, worldOffsetZ);
    if (propCards?.bindings) cont.setCards(propCards.atlas, propCards.renderer, propCards.bindings);
    clutter = cont;
  }

  function buildScene(port) {
    dispose();
    if (!ready) return;
    buildClutter(port);
    const placed = port?.props;
    if (!placed?.length || !kit) return;
    // Every prop has its shards and its flight records from here on, as saved damage left them if there was any.
    preparePortJetties(port, kit.models);
    let recordFloats = 0;
    const entries = placed.map((prop, at) => {
      const item = { at, prop, owner: null, block: recordFloats, struck: null };
      recordFloats += propBlockFloats(prop.fracture.flight.records);
      return item;
    });
    const recordData = new Float32Array(recordFloats), struck = new Set(), owners = new Map();
    const records = buffer('prop shard records', recordData, B.STORAGE);
    const continuum = propScene(PROP_CONTINUUM_TYPES.map((_, t) => placed.filter((p) => p.model === t).length), 'props', records);
    scene = { port, count: placed.length, continuum, records, recordData, entries, owners, struck, flying: new Set() };
    for (const item of entries) {
      const state = item.prop.fracture;
      recordData[item.block + 1] = state.flight.records.length / SHARD_FLOATS;
      recordData.set(state.flight.records, item.block + BLOCK_HEAD_FLOATS);
      state.flight.dirty.clear();
      item.struck = () => struck.add(item);
      state.onStruck = item.struck;
      // Timber still in the air from before this port was last out of reach: the first frame sets its clock.
      if (state.flight.flying.size) struck.add(item);
      // The piece it stands on, by its index among the city's types: a building of the port's own once a shot strikes it.
      if (item.prop.owner >= 0) {
        if (!owners.has(item.prop.owner)) owners.set(item.prop.owner, { inst: propOwner(port, item.prop), gone: false, items: [] });
        item.owner = owners.get(item.prop.owner);
        item.owner.items.push(item);
        item.owner.gone = ownerGone(item.owner.inst);
      }
      placeProp(item);
    }
    device.queue.writeBuffer(records, 0, recordData);
    continuum.send(0, placed.length);
    continuum.setCount(placed.length);
    continuum.setWorldOffset(worldOffsetX, worldOffsetZ);
    if (propCards?.bindings) continuum.setCards(propCards.atlas, propCards.renderer, propCards.bindings);
  }

  function sendProp(item) { placeProp(item); scene.continuum.send(item.at, 1); }
  // A prop's flights as they now stand, with the frame time at which its debris clock read zero.
  function sendFlights(item, simTime) {
    const state = item.prop.fracture, flight = state.flight, data = scene.recordData, length = BLOCK_HEAD_FLOATS + flight.records.length;
    if (simTime !== null) data[item.block] = (((simTime - (state.now - flight.epoch)) % SIM_CLOCK_LOOP_S) + SIM_CLOCK_LOOP_S) % SIM_CLOCK_LOOP_S;
    data.set(flight.records, item.block + BLOCK_HEAD_FLOATS);
    flight.dirty.clear();
    device.queue.writeBuffer(scene.records, item.block * 4, data, item.block, length);
  }
  // What stood on a pier goes when the pier does. A pier is asked, not each thing on it; it is found among the port's
  // own once struck.
  function followOwners() {
    for (const owner of scene.owners.values()) {
      owner.inst ??= propOwner(scene.port, owner.items[0].prop);
      const gone = ownerGone(owner.inst);
      if (gone === owner.gone) continue;
      owner.gone = gone;
      for (const item of owner.items) sendProp(item);
    }
  }
  // Only props a shot has broken are visited, and only while their timber is in the air or going under.
  function stepDebris(dt, simTime) {
    if (dt > 0) for (const item of scene.flying) {
      const flight = item.prop.fracture.flight, flying = stepJettyFracture(item.prop, dt);
      if (flight.dirty.size) sendFlights(item, null);
      if (!flying) { scene.flying.delete(item); sendProp(item); }
    }
    if (!scene.struck.size) return;
    for (const item of scene.struck) {
      scene.flying.add(item);
      sendFlights(item, simTime);
      sendProp(item);
    }
    scene.struck.clear();
  }

  // Each ball an iron sphere at its own radius (hot shot, a negative one, glows), on its own seed.
  function placeShot(balls, seeds, n) {
    shotPlaced = [balls, seeds, n];
    if (!shot) return;
    const count = Math.min(n, shot.capacity);
    for (let i = 0; i < count; i++) {
      const r = balls[i * 4 + 3], size = Math.abs(r);
      shot.place(i, { position: [balls[i * 4], balls[i * 4 + 1], balls[i * 4 + 2]], scale: size, identity: r < 0 ? 1 : 0, type: PROP_CONTINUUM_SHOT, seed: seeds[i] });
    }
    shot.send(0, count);
    shot.setCount(count);
  }

  return {
    get count() { return scene?.count ?? 0; },
    get clutterCount() { return clutter?.count ?? 0; },
    get placed() { return activePort?.props ?? []; },
    get port() { return activePort; },
    get models() { return kit?.models ?? []; },
    // Where the gunnery effects place the balls in the air (js/gunnery-effects.js shot).
    shot: { place: placeShot },
    // The continuum's scenes, for reading back: the port's props and the shot.
    get continuum() { return { props: scene?.continuum ?? null, shot }; },
    updateVesselCargo(args) {
      if (destroyed || unavailable || !args?.boat) return;
      lastCargoArgs = args;
      if (!kit) loadKit();
      if (!vesselCargoGPU) ensureVesselCargo();
      if (vesselCargoGPU) vesselCargoGPU.update(args);
    },
    // Allow Pillar 2 (townsfolk GPU held tools / parcels) to share the exact same prop-continuum atlas & pigments.
    // Records live in live camera-world space (TOWNSFOLK_WALK already applies crowd.worldOffset), so heldPropsScene
    // stays permanently at worldOffset (0, 0).
    requestHeldPropsScene(minCapacity = 512) {
      if (destroyed || unavailable || !ready) return null;
      if (!kit) loadKit();
      if (!heldPropsScene) {
        const cap = Math.max(minCapacity, isMobile ? 544 : 4128);
        const roomCounts = PROP_CONTINUUM_TYPES.map((_, t) => (t >= 3 && t < PROP_MODELS.length ? (isMobile ? 8 : 24) : 0));
        const { room } = continuumRoom(ready.atlas.types, roomCounts);
        heldPropsScene = createContinuumScene({
          device, atlas: ready.atlas, programs: ready.programs, capacity: cap, room,
          view: ready.view, poses: null, frame: frameUBO, shadowUniform: shadows.uniform,
          samples, label: 'held props', profile: 'props', written: true,
        });
        if (propCards?.bindings) heldPropsScene.setCards(propCards.atlas, propCards.renderer, propCards.bindings);
      }
      return heldPropsScene;
    },
    setWorldOffset(x = 0, z = 0) {
      const nx = Number.isFinite(x) ? x : 0, nz = Number.isFinite(z) ? z : 0;
      if (nx === worldOffsetX && nz === worldOffsetZ) return;
      worldOffsetX = nx; worldOffsetZ = nz;
      scene?.continuum.setWorldOffset(nx, nz);
      clutter?.setWorldOffset(nx, nz);
    },
    follow(ports, camera, worldOffset = null) {
      if (worldOffset) {
        const nx = Number.isFinite(worldOffset.x) ? worldOffset.x : 0;
        const nz = Number.isFinite(worldOffset.z) ? worldOffset.z : 0;
        if (nx !== worldOffsetX || nz !== worldOffsetZ) {
          worldOffsetX = nx; worldOffsetZ = nz;
          scene?.continuum.setWorldOffset(nx, nz);
          clutter?.setWorldOffset(nx, nz);
        }
      }
      if (frameCount++ % PROP_CHECK_FRAMES || unavailable) return;
      let best = null, bestDistance = PROP_REACH_M;
      for (const port of ports ?? []) {
        if (!port?.props?.length && !port?.urbanClutter?.length) continue;
        const d = Math.hypot((port.center.x + worldOffsetX) - camera.x, (port.center.z + worldOffsetZ) - camera.z);
        if (d < bestDistance) { bestDistance = d; best = port; }
      }
      if (best && !kit && (best.props?.length || best.urbanClutter?.length)) loadKit();
      if (best !== activePort || (best && kit && ((!scene && best.props?.length) || (!clutter && best.urbanClutter?.length)) && ready)) {
        activePort = best;
        buildScene(best);
      }
      if (scene) followOwners();
    },
    // `dt` and `simTime` are the simulation's: paused, debris hangs where it is, as the sea does. In the frame's
    // compute pass, before any pass draws.
    encode(pass, dt = 0, simTime = 0) {
      if (scene && (scene.struck.size || scene.flying.size)) stepDebris(dt, simTime);
      vesselCargoGPU?.encode(pass);
      playerCargoScene?.encode(pass);
      vesselCargoScene?.encode(pass);
      heldPropsScene?.encode(pass);
      scene?.continuum.encode(pass);
      clutter?.encode(pass);
      shot?.encode(pass);
    },
    draw(pass) {
      if (!ready || !sceneGroup) return;
      playerCargoScene?.draw(pass, sceneGroup, ready.playerLighting ?? ready.lighting);
      vesselCargoScene?.draw(pass, sceneGroup, ready.lighting);
      heldPropsScene?.draw(pass, sceneGroup, ready.lighting);
      scene?.continuum.draw(pass, sceneGroup, ready.lighting);
      clutter?.draw(pass, sceneGroup, ready.lighting);
      shot?.draw(pass, sceneGroup, ready.lighting);
    },
    drawPlayerVesselCargoShadow(pass) {
      playerCargoScene?.drawShadow(pass);
    },
    drawShadow(pass) {
      vesselCargoScene?.drawShadow(pass);
      heldPropsScene?.drawShadow(pass);
      scene?.continuum.drawShadow(pass);
      clutter?.drawShadow(pass);
      shot?.drawShadow(pass);
    },
    // Under water, single-sampled through the water's own capture: the coarse cut the shadow map's lists hold.
    drawSubmerged(pass, above = false) { under?.draw(pass, [playerCargoScene, vesselCargoScene, heldPropsScene, scene?.continuum, clutter, shot], above); },
    // For the continuum census (js/continuum-census.js).
    continuumSources() {
      return [['props', scene?.continuum], ['clutter', clutter], ['player-cargo', playerCargoScene], ['vessel-cargo', vesselCargoScene], ['held-props', heldPropsScene], ['shot', shot]].map(([name, family]) => ({ name, draws: family?.continuumDraws() ?? [] })).filter((source) => source.draws.length);
    },
    clear() {
      activePort = null;
      frameCount = 0;
      dispose();
    },
    // Optional late attachment of terrain finish resources + clouds so port props bake octahedral G-buffer cards.
    attachCardLighting(nextResources, nextClouds) {
      if (destroyed || !nextResources || !nextClouds) return;
      cardResources = nextResources;
      cardClouds = nextClouds;
      if (propCards) {
        propCards.bindings = createContinuumCardSceneBindings({ device, renderer: propCards.renderer, resources: cardResources, clouds: cardClouds });
        scene?.continuum.setCards(propCards.atlas, propCards.renderer, propCards.bindings);
        clutter?.setCards(propCards.atlas, propCards.renderer, propCards.bindings);
        playerCargoScene?.setCards(propCards.atlas, propCards.renderer, propCards.bindings);
        vesselCargoScene?.setCards(propCards.atlas, propCards.renderer, propCards.bindings);
        heldPropsScene?.setCards(propCards.atlas, propCards.renderer, propCards.bindings);
      } else {
        maybeBakeCards();
      }
    },
    // Detach terrain-owned lighting/uniform bind groups before terrain disposal prevents destroyed-resource UAF.
    detachCardLighting() {
      cardResources = null;
      cardClouds = null;
      if (propCards) propCards.bindings = null;
      scene?.continuum.setCards(null, null, null);
      clutter?.setCards(null, null, null);
      playerCargoScene?.setCards(null, null, null);
      vesselCargoScene?.setCards(null, null, null);
      heldPropsScene?.setCards(null, null, null);
    },
    destroy() { destroyed = true; dispose(true); flushRetired(); vesselCargoGPU?.destroy(); vesselCargoGPU = null; playerCargoScene?.destroy(); playerCargoScene = null; vesselCargoScene?.destroy(); vesselCargoScene = null; heldPropsScene?.destroy(); heldPropsScene = null; propCards?.atlas.destroy(); propCards = null; shot?.destroy(); shot = null; hull.destroy(); pigment.destroy(); },
  };
}
