import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveDebugWorldBoard,
  extractDebugBoardRivers,
  extractDebugBoardRoads,
  extractDebugBoardStreets,
  extractDebugBoardWalls,
  createWorldDebugUI,
} from '../js/debug-world.js';

test('resolveDebugWorldBoard ignores async boardLife.board functions and resolves terrain.port.country.board', () => {
  const stamp = {
    origin: { x: 400, z: -200 },
    span: 8192,
    rivers: [[410, -190, 8, 440, -180, 9]],
    roads: [[[405, -195], [450, -170]]],
    streets: [{ pts: [[400, -200], [420, -200]], hw: 3, kind: 'street' }],
  };
  const rawBoardLife = {
    board: async () => ({ rivers: [] }),
    day: 42,
  };
  const terrain = { port: { country: { board: stamp } } };
  const resolved = resolveDebugWorldBoard(rawBoardLife, terrain);
  assert.equal(resolved, stamp);
});

test('extractDebugBoardRivers and extractDebugBoardRoads handle stood.stamp region-world schemas without double-shifting region origin', () => {
  const stamp = {
    origin: { x: 1000, z: -500 },
    rivers: [[1020, -480, 7, 1080, -460, 9]],
    roads: [[[1010, -490], [1060, -450], [1120, -430]]],
    streets: [{ pts: [[1000, -500], [1030, -495]], hw: 3.5, kind: 'wallst' }],
  };
  const woX = -300, woZ = 150;
  // offX = -(region.x + woX) = -700, offZ = -(region.z + woZ) = 350
  const offX = -(1000 + woX), offZ = -(-500 + woZ);

  const rivers = extractDebugBoardRivers(stamp, { offX, offZ, woX, woZ });
  assert.equal(rivers.length, 1);
  assert.deepEqual(rivers[0].points, [720, -330, 7, 780, -310, 9]);

  const roads = extractDebugBoardRoads(stamp, { offX, offZ, woX, woZ });
  assert.equal(roads.length, 1);
  assert.deepEqual(roads[0].points, [710, -340, 760, -300, 820, -280]);

  const streets = extractDebugBoardStreets(stamp, { offX, offZ, woX, woZ });
  assert.equal(streets.length, 1);
  assert.deepEqual(streets[0].points, [700, -350, 730, -345]);
  assert.equal(streets[0].kind, 'wallst');
});

test('extractDebugBoardRivers and extractDebugBoardRoads support raw board-local {points} objects with region + floating-origin worldOffset', () => {
  const rawBoard = {
    rivers: [{ canal: true, points: [20, -10, 5, 60, 30, 6] }],
    roads: [{ points: [10, 5, 50, 25] }],
  };
  const regionX = 200, regionZ = -100, woX = -40, woZ = 25;
  const offX = -(regionX + woX), offZ = -(regionZ + woZ);

  const rivers = extractDebugBoardRivers(rawBoard, { offX, offZ, woX, woZ });
  assert.equal(rivers.length, 1);
  assert.equal(rivers[0].canal, true);
  assert.deepEqual(rivers[0].points, [180, -85, 5, 220, -45, 6]);

  const roads = extractDebugBoardRoads(rawBoard, { offX, offZ, woX, woZ });
  assert.equal(roads.length, 1);
  assert.deepEqual(roads[0].points, [170, -70, 210, -50]);
});

test('extractDebugBoardWalls converts place wall radii into live render-space polygons with worldOffset', () => {
  const places = [{
    name: 'Lisboa',
    x: 500,
    z: -300,
    wall: {
      rad: [100, 100, 100, 100, 100, 100, 100, 100],
      kind: [0, 0, 2, 2, 1, 1, 0, 0],
    },
  }];
  const walls = extractDebugBoardWalls(places, { inRegionWorld: true, woX: -50, woZ: 40 });
  assert.equal(walls.length, 1);
  assert.equal(walls[0].cx, 450);
  assert.equal(walls[0].cz, -260);
  // k=0 -> angle 0 -> (+100, 0), kind=0 (stone curtain) -> standing=1
  assert.ok(Math.abs(walls[0].points[0] - 550) < 1e-6);
  assert.ok(Math.abs(walls[0].points[1] - -260) < 1e-6);
  assert.equal(walls[0].points[2], 1);
  // k=4 -> kind=1 (BOARD_WALL_CLIFF/open gap) -> standing=0
  assert.equal(walls[0].points[4 * 3 + 2], 0);
});

test('F9 radar zoom uses -/= in capture phase and does not hijack [/] helm keys', () => {
  const listeners = [];
  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type, fn, opts) { listeners.push({ type, fn, opts }); },
    removeEventListener(type, fn, opts) {
      const cap = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const idx = listeners.findIndex((l) => l.type === type && l.fn === fn && (typeof l.opts === 'boolean' ? l.opts : Boolean(l.opts?.capture)) === cap);
      if (idx >= 0) listeners.splice(idx, 1);
    },
  };
  const ctl = createWorldDebugUI({
    windowRef: fakeWindow,
    documentRef: null,
    getTerrain: () => null,
    getBoardLife: () => null,
  });
  const kd = listeners.find((l) => l.type === 'keydown');
  assert.ok(kd, 'keydown listener registered');
  assert.equal(kd.opts, true, 'keydown listener registered in capture phase');

  // Open F9 overlay
  let prevented = false, stopped = false;
  kd.fn({ code: 'F9', key: 'F9', preventDefault() { prevented = true; } });
  assert.equal(ctl.isOverlayOpen(), true);
  assert.equal(prevented, true);

  // Bracket keys must NOT be consumed by F9 overlay (reserved for helm alterCourse)
  prevented = false; stopped = false;
  kd.fn({ code: 'BracketLeft', key: '[', preventDefault() { prevented = true; }, stopImmediatePropagation() { stopped = true; } });
  assert.equal(prevented, false);
  assert.equal(stopped, false);

  // Equal/Minus zoom keys MUST be consumed when F9 overlay is open
  prevented = false; stopped = false;
  kd.fn({ code: 'Equal', key: '=', preventDefault() { prevented = true; }, stopImmediatePropagation() { stopped = true; } });
  assert.equal(prevented, true);
  assert.equal(stopped, true);

  ctl.destroy();
  assert.equal(listeners.length, 0);
});

test('createWorldDebugUI refreshTelemetry synchronizes floating-origin worldOffset across settlements, sections, and stood.stamp geometry', () => {
  const stamp = {
    origin: { x: 400, z: -200 },
    span: 8192,
    rivers: [[420, -180, 6, 460, -160, 8]],
    roads: [[[410, -190], [450, -150]]],
    streets: [{ pts: [[405, -195], [435, -185]], hw: 3, kind: 'street' }],
  };
  const places = [{
    name: 'Lisboa',
    x: 332,
    z: -129,
    wall: { rad: [120, 120, 120, 120, 120, 120, 120, 120], kind: [2, 2, 2, 2, 2, 2, 2, 2] },
  }];
  const terrain = {
    region: { x: 400, z: -200, span: 8192 },
    getWorldOffset: () => ({ x: -120, z: 80 }),
    port: { country: { board: stamp, places } },
  };
  const rawBoardLife = {
    board: async () => ({ rivers: [] }),
    day: 12,
  };
  const ctl = createWorldDebugUI({
    windowRef: null,
    documentRef: null,
    getTerrain: () => terrain,
    getBoardLife: () => rawBoardLife,
  });
  const st = ctl.refreshTelemetry({});
  // boardOrigin = region + worldOffset = (400 - 120, -200 + 80) = (280, -120) -> off = (-280, 120)
  assert.equal(st.offX, -280);
  assert.equal(st.offZ, 120);
  assert.equal(st.board, stamp);
  assert.equal(st.mapRivers.length, 1);
  assert.deepEqual(st.mapRivers[0].points, [300, -100, 6, 340, -80, 8]);
  assert.equal(st.mapRoads.length, 1);
  assert.deepEqual(st.mapRoads[0].points, [290, -110, 330, -70]);
  assert.equal(st.mapStreets.length, 1);
  assert.equal(st.mapWalls.length, 1);
  assert.equal(st.mapWalls[0].cx, 212);
  assert.equal(st.mapWalls[0].cz, -49);
  // Fallback center section also aligns with region + worldOffset
  assert.equal(st.sections.length, 1);
  assert.equal(st.sections[0].minX, 280 - 4096);
  assert.equal(st.sections[0].maxX, 280 + 4096);
  assert.equal(st.sections[0].minZ, -120 - 4096);
  assert.equal(st.sections[0].maxZ, -120 + 4096);
  ctl.destroy();
});

