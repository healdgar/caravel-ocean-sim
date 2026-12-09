import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fitLandShadow, landShadowRadiusStep, landShadowRelief, landShadowReliefStep, LAND_SHADOW_RADII, LAND_SHADOW_RELIEF_SPANS, LAND_SHADOW_RESOLUTION } from '../js/shadows.js';
import { SHADOW_SAMPLE, SCENE_SHADOW_SAMPLE, LAND_SEA_SHADOW_BAKE, LAND_CLOTH_SHADOW } from '../js/wgsl/shadows.js';
import { TERRAIN_LAND, TERRAIN_CITY } from '../js/wgsl/terrain.js';
import { forestContinuumStandWGSL, forestContinuumMaterial } from '../js/wgsl/forest-continuum.js';
import { continuumModuleWGSL } from '../js/wgsl/continuum-cut.js';
import { TRADE_VESSEL_CONTINUUM_MATERIAL } from '../js/trade-vessels.js';

const RESOLUTION = LAND_SHADOW_RESOLUTION;
const sunAt = (elevation, azimuth = 0.7) => {
  const e = elevation * Math.PI / 180;
  return [Math.cos(e) * Math.cos(azimuth), Math.sin(e), Math.cos(e) * Math.sin(azimuth)];
};
const camera = (x, z, yaw = 0.4) => ({ x, y: 8, z, forward: [Math.cos(yaw), 0, Math.sin(yaw)] });
// Where the fitted box puts a world point: x and y from -1 to 1 across the map, z from 0 to 1 in depth.
function project(frame, [x, y, z]) {
  const p = [x - frame[16], y - frame[17], z - frame[18]];
  return [0, 1, 2].map((row) => frame[row] * p[0] + frame[row + 4] * p[1] + frame[row + 8] * p[2] + frame[row + 12]);
}
const texelOf = (frame, point) => project(frame, point).slice(0, 2).map((v) => (v * 0.5 + 0.5) * RESOLUTION);

test('the land shadow map keeps its texels on the same ground as the camera moves and turns', () => {
  const sun = sunAt(37), point = [1012.3, 4.1, -5871.9];
  const phases = [];
  // The walk crosses several of the 64 m cells the uniform's origin snaps to, and the camera turns as it goes.
  for (let step = 0; step < 40; step++) {
    const frame = fitLandShadow(new Float32Array(28), camera(940 + step * 7.3, -5900 + step * 3.1, step * 0.21), 2, sun, RESOLUTION, 185);
    phases.push(texelOf(frame, point).map((v) => v - Math.floor(v)));
  }
  for (const phase of phases) for (const axis of [0, 1]) {
    const drift = Math.abs(phase[axis] - phases[0][axis]);
    assert.ok(Math.min(drift, 1 - drift) < 0.02, `a fixed point slid ${drift.toFixed(3)} of a texel across the map`);
  }
});

test('a low sun spends the map on ground, and a high sun still holds the whole disc', () => {
  for (const [elevation, least] of [[12, 0.5], [20, 0.6], [45, 0.75], [80, 0.75]]) {
    const cam = camera(300, -200), sun = sunAt(elevation), radius = 185;
    const frame = fitLandShadow(new Float32Array(28), cam, 0, sun, RESOLUTION, radius);
    const centre = [cam.x + cam.forward[0] * radius * 0.45, 0, cam.z + cam.forward[2] * radius * 0.45];
    let low = Infinity, high = -Infinity;
    for (let i = 0; i < 64; i++) {
      const angle = i * Math.PI / 32, at = project(frame, [centre[0] + Math.cos(angle) * radius, 0, centre[2] + Math.sin(angle) * radius]);
      assert.ok(Math.abs(at[0]) <= 1.001 && Math.abs(at[1]) <= 1.001 && at[2] >= 0 && at[2] <= 1, `the disc's rim leaves the box at ${elevation} degrees`);
      low = Math.min(low, at[1]); high = Math.max(high, at[1]);
    }
    assert.ok((high - low) / 2 >= least, `level ground fills only ${((high - low) / 2 * 100).toFixed(0)}% of the rows at ${elevation} degrees`);
  }
});

test('ground far above and below the camera stays inside the box when the relief is given', () => {
  const cam = camera(0, 0), radius = 260, sun = sunAt(28, 2.1);
  const frame = fitLandShadow(new Float32Array(28), cam, 140, sun, RESOLUTION, radius, true, 0, 420);
  const centre = [cam.x + cam.forward[0] * 115, cam.z + cam.forward[2] * 115];
  for (const height of [0, 140, 420, 460]) for (let i = 0; i < 16; i++) {
    const angle = i * Math.PI / 8, at = project(frame, [centre[0] + Math.cos(angle) * radius, height, centre[1] + Math.sin(angle) * radius]);
    assert.ok(Math.abs(at[0]) <= 1.001 && Math.abs(at[1]) <= 1.001 && at[2] >= 0 && at[2] <= 1, `height ${height} m falls outside the box`);
  }
  assert.equal(frame[26], 1, 'the frame marks itself as the land map');
  assert.ok(Math.abs(frame[23] * Math.hypot(frame[2], frame[6], frame[10]) - 1) < 1e-5, 'the stored depth is the box\'s depth in metres');
});

test('the relief is read across the whole disc ahead of the camera', () => {
  const cam = camera(100, 50, 0), radius = 185;
  const hill = (x, z) => Math.max(0, 90 - Math.hypot(x - (100 + radius * 0.45 + 150), z - 50));
  const [low, high] = landShadowRelief(hill, cam, radius);
  assert.equal(low, 0);
  assert.ok(high > 50, `a hill 150 m from the box's centre was read as ${high} m`);
  assert.deepEqual(landShadowRelief(() => NaN, cam, radius), [NaN, NaN]);
});

test('the box changes size at a few heights and does not flick between two', () => {
  assert.equal(landShadowRadiusStep(120), LAND_SHADOW_RADII[0]);
  assert.equal(landShadowRadiusStep(1000), LAND_SHADOW_RADII.at(-1));
  let held = 0, changes = 0;
  // A camera bobbing across the first step's edge.
  for (let i = 0; i < 200; i++) {
    const next = landShadowRadiusStep(185 + Math.sin(i) * 4, held);
    if (next !== held) changes++;
    held = next;
  }
  assert.ok(changes <= 2, `the radius changed ${changes} times`);
  assert.equal(landShadowRadiusStep(170, 220), 185, 'a camera that has come well down gets the finer box back');
});

test('a ship keeps its full shadow filter and the land map takes four taps', () => {
  const body = SHADOW_SAMPLE.slice(SHADOW_SAMPLE.indexOf('fn vesselShadow('), SHADOW_SAMPLE.indexOf('fn waterVesselShadow('));
  assert.match(body, /let isLand=SH\.texel\.z>0\.5;/);
  assert.match(body, /normal\*facing\*select\(0\.008,landTex\*0\.35,isLand\)\+SH\.sun\.xyz\*select\(0\.006,landTex\*0\.25,isLand\)/, 'a ship\'s receivers keep the offset they were tuned with while land receivers scale bias with shadow texel size');
  assert.match(body, /clamp\(distance\*0\.004675\/SH\.texel\.xy,vec2f\(1\.5\),vec2f\(6\.0\)\)/, 'a ship\'s penumbra is never narrower than the filter was designed for');
  assert.match(body, /corner<4u&&!isLand/, 'the land map skips the blocker search');
  assert.ok(!body.includes('if(isLand){result+=vec3f(solid*weight);continue;}'), 'the land map reads its canvas map too');
  assert.match(body, /let cloth=textureSampleCompareLevel\(canvasShadow,shadowCompare,q,depth\);/);
});

test('land is shaded by whichever light the map was drawn from', () => {
  for (const src of [TERRAIN_LAND, TERRAIN_CITY]) {
    const finish = src.slice(src.indexOf('fn landFinishShadowed('), src.indexOf('fn landFinish('));
    assert.match(finish, /shadowVis:vec3f\)->vec4f/, 'the canvas between colours the light');
    assert.match(finish, /sunIlluminance\(\)\*sunlight\*solarShadowVisibility\(shadowVis\)/);
    assert.match(finish, /lunarSurface\([^;]*lunarShadowVisibility\(shadowVis\)\);/);
    // The land draws no trees of its own: every tree casts through the forest's cluster cut (below).
    assert.ok(!/treeShadowVS|treeVS|treeWorld/.test(src));
  }
  const canopy = TERRAIN_LAND.slice(TERRAIN_LAND.indexOf('let beyondShadowMap='), TERRAIN_LAND.indexOf('let diffuse=', TERRAIN_LAND.indexOf('let beyondShadowMap=')));
  assert.match(canopy, /1\.0-landShadowCoverage\(world\)/, 'the stand-in canopy shade applies only where the map does not reach');
  assert.match(canopy, /beyondShadowMap>0\.0\)\{[^}]*vegetationMask/, 'and its texture is read only there');
});

test('forest shadow casters are stood from every tree against the light box, not only from the camera\'s view', () => {
  // The forest's stand (js/wgsl/forest-continuum.js) lists each tree for the one cut, which casts every record in the
  // light box whether it is seen or not (js/wgsl/continuum-cut.js continuumSelect).
  const stand = forestContinuumStandWGSL();
  const roots = stand.slice(stand.indexOf('fn forestStandRoots('), stand.indexOf('fn forestStandBlockBuild('));
  assert.ok(roots.length > 200);
  assert.match(roots, /if\(i<forestStand\.counts\.x\)\{/, 'it walks every visible/shadowed block root');
  assert.match(roots, /inView\|\|inShadow/, 'a tree out of the camera\'s view still stands while it lies in the light box');
  assert.match(roots, /!forestStandOutside\([^;]*\)\|\|\(forestStand\.counts\.z!=0u&&forestStandShadowed\(/, 'a tree out of the camera\'s view is kept while it lies in the light box');
  const light = stand.slice(stand.indexOf('fn forestStandShadowed('), stand.indexOf('fn forestStandReach(', stand.indexOf('fn forestStandShadowed(')));
  assert.match(light, /SH\.lightView/);
  assert.ok(!/F\.viewProj/.test(light), 'the light box test must not depend on what the camera can see');
});

test('the land shadow map is 2048 square on desktop (1024 on mobile): 16 MiB, not 64; its canvas map half as fine', () => {
  assert.equal(LAND_SHADOW_RESOLUTION, 2048);
  assert.equal(LAND_SHADOW_RESOLUTION ** 2 * 4 / 2 ** 20, 16);
  // Canvas depth (4 bytes), what it lets through (8) and both packed for the land's receivers (8), a quarter the texels.
  assert.equal((LAND_SHADOW_RESOLUTION / 2) ** 2 * (4 + 8 + 8) / 2 ** 20, 20);
  const main = fs.readFileSync(new URL('../js/main.js', import.meta.url), 'utf8');
  assert.match(main, /const SHADOW_RES = isMobile \? 1024 : 2048;/);
  assert.match(main, /createLandShadows\(device,\s*SHADOW_RES\)/, 'the game uses the bounded SHADOW_RES');
});

test('hilly camera panning keeps texel grid, height, and depth locked via relief-span hysteresis', () => {
  const sun = sunAt(34, 0.9);
  const hilly = (x, z) => Math.max(0, 58 + 52 * Math.sin(x * 0.011) * Math.cos(z * 0.009));
  let heldSpan = 0;
  const point = [120.4, 38.2, -84.7];
  const frames = [];
  for (let step = 0; step < 36; step++) {
    const yaw = step * (Math.PI * 2 / 36);
    const cam = camera(100, -100, yaw);
    const groundY = hilly(cam.x, cam.z);
    const [low, high] = landShadowRelief(hilly, cam, 185);
    const floor = Math.floor(Math.min(groundY, low) / 16) * 16 - 2;
    const top = Math.ceil((Math.max(groundY, high) + 48) / 16) * 16;
    heldSpan = landShadowReliefStep(top - floor, heldSpan);
    frames.push(fitLandShadow(new Float32Array(28), cam, groundY, sun, RESOLUTION, 185, true, low, high, heldSpan));
  }
  // After initial settle on step 0..1, spinning 360° over hills must keep tx, ty, depth and sub-texel phase locked.
  const ref = frames[2];
  const refPhase = texelOf(ref, point).map((v) => v - Math.floor(v));
  for (let i = 3; i < frames.length; i++) {
    assert.equal(frames[i][24], ref[24], `tx stayed constant on yaw step ${i}`);
    assert.equal(frames[i][25], ref[25], `ty stayed constant on yaw step ${i}`);
    assert.ok(Math.abs(frames[i][23] - ref[23]) < 1e-3, `depth stayed constant on yaw step ${i}`);
    const ph = texelOf(frames[i], point).map((v) => v - Math.floor(v));
    for (const axis of [0, 1]) {
      const drift = Math.abs(ph[axis] - refPhase[axis]);
      assert.ok(Math.min(drift, 1 - drift) < 0.02, `fixed world point drifted ${drift.toFixed(4)} texels on yaw step ${i}`);
    }
  }
  assert.ok(LAND_SHADOW_RELIEF_SPANS.length >= 4);
});

test('continuum shadow masks hash world-anchored light texels (never v.position.xy), decouple land shadow cuts from camera turns/focal while coupling to shared budget, and avoid mixed-triangle canvas spikes', () => {
  const selectCode = continuumModuleWGSL({ pass: 'select' });
  assert.match(selectCode, /let lightShadowErr=\(CONTINUUM_SHADOW_TEXELS\*SH\.texel\.x\/lightPerspective\)\*shadowBudgetScale;/);
  assert.match(selectCode, /let viewShadowErr=select\(CONTINUUM_SHADOW_COARSER\*pixels\*away\/focal,CONTINUUM_SHADOW_COARSER\*shadowBasePx\*away\/360\.0,SH\.texel\.z>0\.5\);/);
  assert.match(selectCode, /let splatErr=select\(min\(basePixels,CONTINUUM_BASE_PIXEL_ERROR\*1\.5\),CONTINUUM_BASE_PIXEL_ERROR,hasCards\);/, 'octahedral card handoffs pin to the base error and splat handoffs stay Nyquist-bounded when livePixelError rises');

  const forestShadow = continuumModuleWGSL({ pass: 'shadow', material: forestContinuumMaterial('') });
  assert.match(forestShadow, /@location\(2\) shadowCell:vec2f/);
  assert.match(forestShadow, /continuumMask\(v\.coverage,continuumShadowPixel\(v\.shadowCell\)/);
  assert.match(forestShadow, /let cell=continuumShadowPixel\(v\.shadowCell\);/);
  assert.doesNotMatch(forestShadow, /forestLeafSampleMask\([^)]*v\.position\.xy/, 'leaf shadow coverage must not hash camera-moving shadow-map pixel coords');
  assert.doesNotMatch(forestShadow, /continuumMask\([^)]*v\.position\.xy/, 'shadow handoff must not hash camera-moving shadow-map pixel coords');

  for (const part of ['solid', 'canvas']) {
    const shipShadow = continuumModuleWGSL({ pass: 'shadow', material: TRADE_VESSEL_CONTINUUM_MATERIAL, part });
    assert.doesNotMatch(shipShadow, /ShadowCanvas\(out\)\)\{out\.position=CONTINUUM_HIDDEN/, `${part} shadow pass must not tear mixed triangles via per-vertex CONTINUUM_HIDDEN`);
    assert.match(shipShadow, /tradeVesselContinuumShadowCanvas\(v\)/, `${part} shadow pass partitions solid/canvas in fragment sample_mask`);
  }

  const shipView = continuumModuleWGSL({ pass: 'view', material: TRADE_VESSEL_CONTINUUM_MATERIAL });
  assert.match(shipView, /let facing = select\(-1\.0, 1\.0, nl >= 0\.0\);/, 'tradeShadowVis offsets backlit sails toward the sun');
  assert.match(shipView, /stepUV\.x,\s*-stepUV\.y/, 'tradeShadowVis uses 4-tap PCF');
  assert.match(SCENE_SHADOW_SAMPLE, /seaSurfaceLandShadow\(world\)/, 'ocean surface receives baked land/trade-vessel shadows');
  assert.match(SCENE_SHADOW_SAMPLE, /seaBodyLandShadow\(world,normal,view,variance\)/, 'ocean body receives baked land/trade-vessel shadows');
  assert.match(LAND_SEA_SHADOW_BAKE, /textureDimensions\(canvasShadow\)/, 'land sea shadow bake indexes half-res canvasShadow with its own dimensions');
});

test('near-cascade cloth and solid shadows refine trade vessels and nearby masonry with zero extra cloth textures', () => {
  assert.match(LAND_CLOTH_SHADOW, /fn landNearClothShadow\(uv:vec2f,depth:f32\)->vec3f/, 'shared WGSL exposes near-cascade cloth shadow lookup');
  assert.match(LAND_CLOTH_SHADOW, /let base=1\+side\*side;/, 'near cloth shares the packed storage buffer right after header + far cloth');
  assert.match(LAND_CLOTH_SHADOW, /0\.75-t\.x\*t\.x/, 'near cloth uses a C1 quadratic B-spline 3x3 filter');

  const shipView = continuumModuleWGSL({ pass: 'view', material: TRADE_VESSEL_CONTINUUM_MATERIAL });
  assert.match(shipView, /@group\(0\) @binding\(25\) var<uniform> landNearSH: ShadowFrame;/, 'trade vessels bind near shadow frame');
  assert.match(shipView, /@group\(0\) @binding\(26\) var landNearShadow: texture_depth_2d;/, 'trade vessels bind near shadow depth map');
  assert.match(shipView, /fn tradeNearShadowSample\(/, 'trade vessels sample the high-res near cascade');
  assert.match(shipView, /landNearClothShadow\(uvN,\s*nearClothZ\)/, 'trade vessels sample C1 near cloth shadows for flags and sails');
  assert.match(shipView, /if \(nearRes\.w >= 0\.999\)/, 'trade vessels skip far-cascade reads when fully inside the near cascade');

  for (const src of [TERRAIN_LAND, TERRAIN_CITY]) {
    assert.match(src, /let nearCloth=landNearClothShadow\(uvN,refN\);/, 'land and city near cascade includes crisp cloth shadows');
    assert.match(src, /if\(nearRes\.w>=0\.999\)\{/, 'land and city skip far-cascade reads inside the near cascade');
  }

  const selectCode = continuumModuleWGSL({ pass: 'select' });
  assert.match(selectCode, /let nearCascadeMix=select\(0\.0,1\.0-smoothstep\(24\.0,42\.0,nearDist\),SH\.texel\.z>0\.5\);/, 'near cascade refines shadow caster clusters radially without depending on camera yaw or focal length');

  const terrainJs = fs.readFileSync(new URL('../js/terrain.js', import.meta.url), 'utf8');
  assert.match(terrainJs, /createTradeVessels\(\{[^}]*shadowUniform:activeLandShadows\.uniform/, 'trade vessels bind activeLandShadows.uniform so near-cascade shadow passes project with nearUniform');

  const shadowsJs = fs.readFileSync(new URL('../js/shadows.js', import.meta.url), 'utf8');
  assert.match(shadowsJs, /nearClothPacked = castCloth\(encoder, profiler, drawCloth, true, false\);/, 'land shadows cast near cloth before switching uniform to farUniform');
  assert.match(shadowsJs, /size: \(1 \+ clothTexels \* 2\) \* 8,/, 'packed cloth buffer holds header + far + near cascades in one storage buffer');
});
