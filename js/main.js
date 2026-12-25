import {getWaterworldBuild,formatBuildLabel} from './version.js';
import {installPersistentAssetCache,formatAssetCacheStatus} from './asset-cache.js';
installPersistentAssetCache();
import {forestSurfaceFeatures} from './forest-surfaces.js';
import {requestWebGPUAdapter,requestWebGPUDevice,describeMissingWebGPUAdapter} from './webgpu-adapter.js';
import {withSceneHullProfile} from './wgsl/hull.js';
import {pruneWGSLFunctions} from './wgsl-prune.js';
import {createGPUProgramCache} from './gpu-program-cache.js';
import {createOceanCDLOD,oceanCDLODBaseRange} from './ocean-cdlod.js';
import {HULL_CONTACT_QUERY} from './wgsl/hull-contact.js';
import {PART_ASSEMBLY_POSE_UPDATE} from './wgsl/part-assembly.js';
import {SHIP_FRACTURE_POSE_UPDATE} from './wgsl/ship-fracture.js';
import {createAstronomyClock,writeAstronomyFrame,celestialNavigationSight} from './astronomy.js';
import {createCelestialRenderer} from './celestial.js';
import {withCelestialFrame,CELESTIAL_FRAME_BYTES,CELESTIAL_FRAME_FLOATS,FRAME_WEATHER,FRAME_SNOW,FRAME_TIDE,FRAME_OMEN} from './wgsl/celestial.js';
import {evaluateTide,computeTideTable,parseTideOverride} from './tides.js';
import { createSailingInstruments } from './instruments.js';
import { ECON_BOARD_DAY_MS, bindEconSimControls, controlIcon, createHelmControls, keyIsForField } from './controls.js';
import { createSceneAudio, townWalkerStride } from './audio.js';
import { createShipGunnery, createPortGunnery, resolveVesselCollisions, resetVesselDamageState, sweepBuildingSegment } from './gunnery-control.js';
import { setVesselHullIntegrity, vesselDamageSnapshot, restoreVesselDamageSnapshot } from './vessel-damage.js';
import { createPortDamageStore } from './port-damage.js';
import {
  PORT_CONTACT_RANGE_M,
  PORT_ROADSTEAD_ANCHOR_RANGE_M,
  applyShipwreckRecovery,
  careerGreatCircleKm,
  checkLivePortContact,
  createCareerStore,
  mergeHailIntel,
  nearestFoundedPort,
  normalizeIntelLedger,
  resolveMateIntel,
  snapshotPortIntel,
} from './career-save.js';
import {lookoutEyeHeight} from './voyage/landfall-approach.js';
import { DEFAULT_DEPARTURE, NM_PER_LEAGUE, serializeVoyage, normaliseVoyageEra, easeSky, weatherEaseSeconds } from './voyage/passage.js';
import { resetActiveIndigenousSovereigntyState } from './indigenous-sovereignty.js';
import { coastalRegionStageURL } from './landfall.js';
import { showCareerPrompt, showSceneNotice, showPortPanel, showForageCard, showCareerEnding, createMissionTracker, careerMoney, careerSaveSummary, mountCaptainCustomizer } from './career-ui.js';
import {
  CAPTAIN_YEAR_MS,
  PLAYER_CAPTAIN_FACE_IDENTITY,
  ageFromBirthDate,
  captainAgeAt,
  captainHonorifics,
  compactProfileToUrlParam,
  createDefaultCaptainProfile,
  normalizeCaptainProfile,
  parseProfileFromUrlParam,
} from './captain-profile.js';
import {
  PLAYER_EMOTES,
  createPlayerEmoteController,
  mountPlayerEmoteTray,
  parseEmoteVoiceCommand,
} from './player-emotes.js';
import { charterActiveObjective, charterDistanceNm, charterBearingDeg } from './career-charters.js';
import { sanitizeCardProse, describeMateQualities, evaluateMateCandidate, resolveWalkableMateLeads, computeLeadNav, formatLeadDirection, buildMarketRumorIntel, citizenQuickTopics, answerCitizenQuestion, describePortLandmark } from './ashore-discourse.js';
import { createOpeningArcController, formatAshoreLeadCue } from './career-opening.js';
import { planPortDepartureRoute, suggestSeaRoomHeading, suggestLandfallApproachCourse } from './voyage-piloting.js';
import { createSeaWatchTracker, buildHailSeaRumorOutcome, formatSightCelebration } from './voyage-watch.js';
import { computeArrivalDebrief, createArrivalDebriefController } from './voyage-arrival.js';
import { createCombatHudController, computeCombatBroadsideOrbit, computeWindSafeBroadsideHeading, formatCombatShotEvent, showPrizeTakenCard } from './combat-hud.js';
import { COMPASS_POINTS_32, compassPointName } from './voyage/compass.js';
import { NEW_WORLD_ERA } from './career-era.js';
import { FLEET_MAX_CONSORTS, applyRefitsToBoat, computeRefitBonuses, isCrownHostile, crownFromShipColors, prizeIntegrityBonus, canForageAtSite, computeForageYield } from './career-fleet-standing.js';
import { createCareerPort } from './career-port.js';
import { cargoCapacityTonnes, careerTitle, careerWorth, goodsInSeason, marketQuote, wagesQuote } from './career-trade.js';
import { formatJulianDate, compassFromRendererDir, initialBearing, windDescription } from './voyage/ocean-climate.js';
import { createGunneryControls } from './gunnery-ui.js';
import { createGunneryEffects } from './gunnery-effects.js';
import { createGunnerySeaProbe } from './gunnery-sea-probe.js';
import { createGunportSafety } from './gunport-safety.js';
import { createHullContactProbe } from './hull-contact.js';
import { createGunRecoilMap } from './gunnery-models.js';
import { isArrowAmmo } from './gunnery-state.js';
import { CREW_VOICES } from './voice-assets.js';
import { createAnchorState } from './anchor-state.js';
import { createAnchorSplashRenderer, requestAnchorSplashPipeline } from './anchor.js';
import { createDolphins } from './dolphins.js';
import { createDolphinControls } from './dolphin-ui.js';
import { createDeferredMarineLife } from './marine-loader.js';
import { createMarineControls } from './marine-ui.js';
import { createSeaIceContinuum } from './sea-ice-continuum.js';
import { createWeatherState, createImpactDetector, cloudFieldSky, boardSky, PRECIPITATION_WATER, STORM_WEATHER, WARM_FRONT_WEATHER, SQUALL_FRONT_WEATHER, RAINBOW_SUNSET_WEATHER, WEATHER_TYPES, climateAirTempC, climateDayTempC, precipitationAt, createSnowpack, stepSnowpack, settleSnowpack, serializeSnowpack, restoreSnowpack } from './weather-state.js';
import { BIOME_MANIFESTS, ERA_CULTURE_MANIFESTS, WEATHER_FRONT_MANIFESTS, composeSceneManifest, sceneOrographicSnowProfile, sceneSeaIceProfile } from './scene-grammar.js';
import { CREW_FACE_SPEAKER_MATE_ID, HUMAN_SKELETON_MODE, getCrewSkeletonMode, setCrewContinuumAir, setCrewFaceState, setCrewSkeletonMode } from './crew-continuum-draw.js';
import { createWeatherRenderer, requestWeatherPipelines } from './weather.js';
import { writeLateenUniform, yardTransferAvailable } from './lateen.js';
import { packRopeChainUniform } from './rope-wave.js';
import { createVolumetricClouds, createVolumetricShafts } from './clouds.js';
import { createTerrain } from './terrain.js';
import { COASTAL_WATER, coastalWaterComputeWGSL } from './wgsl/terrain.js';
import { ISLAND, LANDFALL_VIEWS, SPANISH_MAIN_1550_REGIONS, HISTORICAL_COLONIAL_PORTS, findHistoricalColonialPort } from './terrain-model.js';
import { createLandfallUI, createScenariosUI, LANDFALL_WEATHER, LANDFALL_SEA, coastalSeaForRegion, landfallCameraYaw, loadIndigenousSovereigntyFromStorage, getActiveIndigenousSovereigntyState, setActiveIndigenousSovereigntyState, serializeIndigenousSovereignty, restoreIndigenousSovereignty, applyIndigenousSupportAction } from './landfall.js';
import { isFreeWarpAllowed, createWarpPanelUI, mountWarpBox, resolveWarpQuery, resolveWaterWarpTarget, buildWarpURL } from './warp.js';
import { createVoyageController } from './voyage/voyage-controller.js';
import { createChartDrawer, rhumbBearing, rhumbDistanceNm } from './voyage/chart-drawer.js';
import { islandCoordinates } from './terrain-model.js';
import { greatCircleKm } from './voyage/ocean-climate.js';
import { createGPUProfiler, createFrameStages, formatProfilerCopyReport } from './profiler.js';
import { createWorldDebugUI } from './debug-world.js';
import { deepSeaColour, coastalCdom, seaSubsurfaceColour } from './sea-colour.js';
import { measureIsolatedGPUStage } from './gpu-benchmark.js';
import { createAdaptiveResolution, createAdaptivePolygons, POLYGON_COMFORT } from './resolution.js';
import { continuumPixelError, setContinuumPixelError, aimContinuumPixelError, stepContinuumPixelError } from './continuum-core.js';
import { continuumProfilesSnapshot, setContinuumProfile, resetContinuumProfiles } from './continuum-profiles.js';
import { createContinuumCensus } from './continuum-census.js';
import { createContinuumHiZ, continuumHiZView, continuumHiZUniform } from './continuum-hiz.js';
import { bindVesselModel, copyVessel, createVesselProbeState, acceptVesselProbe, stepVessel } from './vessels.js';
import { createFollower, steerFollower, commandFriendlyFleet, stepVesselCombatAI } from './follower.js';
import {readyFleetModels,fleetFromSearch,fleetToSearch,fleetFormation,broadsideFormation,fleetModelCode,fleetViewBounds,createFleetWakePool,validateFleetDevice,normalizeVesselFaction,MAX_FOLLOWERS} from './fleet.js';
import {withPooledFleetWakes} from './wgsl/fleet-wakes.js';
import {SCENE_WAKE_SAMPLE} from './wgsl/surface-coupling.js';
import {withSceneShadowCount} from './wgsl/shadows.js';
import { createVesselShadows, createSceneShadows, createLandShadows } from './shadows.js';
import { createSeaShadows } from './sea-shadows.js';
import { createWaterInteraction, requestWaterEffectPipelines } from './interaction.js';
import { requestDeckWaterPipelines } from './deck.js';
import { WATER_CONTACTS, WAKE_UPDATE, SPRAY_UPDATE, SHEET_UPDATE, WATER_EFFECTS } from './wgsl/interaction.js';
import { SCENE_DECK_UPDATE, DECK_RENDER } from './wgsl/deck.js';
import { createSurfaceWaves } from './surface-waves.js';
import { createShallowWater } from './shallow-water.js';
import { createSpindrift, requestCrestSprayPipeline } from './spindrift.js';
import { SPINDRIFT_UPDATE, SPINDRIFT_RENDER } from './wgsl/spindrift.js';
import { createSurfaceWetness } from './wetness.js';
import { WET_CLEAR, WET_DEPOSIT, WET_SEA, withPosedWetnessProbes } from './wgsl/wetness.js';
import {createRowingWaterProbe} from './rowing-water.js';
import {createRowingSurfaceEvents} from './rowing-surface-events.js';
import {ROWING_DESIGNS} from './models/rowing.js';
import { createWaterOptics } from './water-optics.js';
import { createUnderwater, requestUnderwaterPipeline } from './underwater.js';
import { createNeuralLightPass, requestNeuralLightPipelines, normalizeNeuralLightMode } from './neural-post.js';
import { createScreenLighting, requestScreenLightingPipelines } from './screen-lighting.js';
import { createLocalLights } from './local-lights.js';
import { applyTAAProjectionJitter, createTemporalAA } from './temporal-aa.js';
import { createOpticalDoF } from './optical-dof.js';
import { sharedNeuralPbrBank } from './neural-pbr.js';
import { createShipAssetCache } from './ship-mesh.js';
import { createVesselPose } from './vessel-pose.js';
import { requestVesselContinuumPrograms, loadVesselContinuumBody, createVesselContinuum } from './vessel-continuum.js';
import { VESSEL_POSE_UPDATE, VESSEL_SURFACE_POSE_UPDATE } from './wgsl/vessel-pose.js';
import {getShipModel} from './ship-models.js';
import {getShipParts} from './ship-parts.js';
import {ARCHETYPE_SCALE_PRESETS, computeArchetypeScaleSpec} from './ship-part-taxonomy.js';
import {vesselVerticalScale} from './hull.js';
import { crewWorkLabel, manGunStationsImmediate } from './crew-work.js';
import { triggerCrewPhysicalKnockdown, issueCrewCommand, clearCrewCommand } from './crew-physics.js';
import { HUMAN_COMMAND_NAMES, parseHumanCommand } from './human-command-policy.js';
import { createCrew, createFortSoldiers, requestCrewPipelines, CAPTAIN_ORDERS, reviveCompany, garrisonEnlist } from './crew.js';
import { createTownsfolk, requestTownsfolkPipelines, regionalCultureForPort } from './townsfolk.js';
import { createBoardArmies } from './board-armies.js';
import { createBoardLife } from './board-life.js';
import { BOARD_KEEP_CAREER, boardKeepDescriptor, forgetKeptBoards, keepBoard, keptBoard } from './board-keep.js';
import { resolveBakedBoardYear } from './board-model.js';
import { cityFamilyOf } from './old-world-buildings.js';
import { boardFolkStreets, boardFolkStreetsAsync, folkDoing, watchDoing, refreshTownsfolkAges } from './board-folk.js';
import { createFolkCard, folkCardFacts, folkSoulOfTitle } from './folk-card.js';
import { createBuildingCard } from './building-card.js';
import { createStoryteller, mateShortlist, storytellerScene } from './storyteller.js';
import { createFacialSpeech } from './facial-speech.js';
import { buildNpcLiveTools, classifyNpcVoiceAuthority, createGeminiLiveController } from './gemini-live.js';
import { createLiveChatDock } from './live-chat-dock.js';
import { createAshoreLocomotion, resetAshoreLocomotion, stepAshoreLocomotion } from './ashore-locomotion.js';
import { createPlayerDeckPhysics, resetPlayerDeckPhysics, stepPlayerDeckPhysics, createAshoreFirstPersonState, stepAshoreFirstPersonCamera } from './player-first-person-physics.js';
import { createAshoreTorqueSamplers } from './biped-torque-controller.js';
import { createCrewSolver } from './crew-solve.js';
import { getHumanMusculoRuntime } from './human-musculo-gpu.js';
import { createMusculoController, resetMusculoController, stepMusculoController, setGlobalMusculoRuntime, setGlobalMusculoMode, setMusculoBio } from './human-musculo-controller.js';
import { bipedPelvisHeading } from './biped-torque-policy.js';
import { createMateFigure, disposeMateFigure, mateDoing, stepMateFigure, firstMateBonuses, formatFirstMateBonuses, syncMateFigureAppearance } from './first-mate.js';
import { portFolkCulture } from './indigenous-dress.js';
import { mateAbout, mateCandidateAccount, mateCandidateLine, mateCounsel, mateReply, mateTopics } from './mate-counsel.js';
import { WALKER_WORDS, bridgeSurfaceAt, townSolids } from './town-streets.js';
import { buildOxPlowCaravans, caravanPeopleWaySeeds, mergeStreetPeople, roadCaravanFingerprint } from './herds.js';
import { worldBodiesForDevice } from './world-bodies.js';
import { bakedBoardFor, runtimeBoardFor } from './old-world.js';
import { coastalRegionId, resolveColonialEra, estimateLocalClimateProfile, resolveIndigenousCultureRegion, HISTORICAL_1550_PORTS } from './coastal-world.js';
import { createProps } from './props.js';
import { HELM_EYE_Z, HELM_EYE_HEIGHT, HULL_UNIFORM_BYTES, HULL_VERTICAL_SCALE, DEFAULT_BOAT_LENGTH, DEFAULT_BOAT_BEAM } from './hull.js';
import { SAIL_KEYS, sailingState, pointOfSail } from './sailing.js';
import { WATER_FILTER } from './wgsl/caravel.js';
import { createWaterFilterHiZMip0WGSL, WATER_FILTER_HIZ_MIP0, WATER_FILTER_HIZ_MIP } from './wgsl/ssr.js';
import { createHullFlood, requestHullFloodPipelines, HULL_DAMAGE_UNIFORM_BYTES } from './hull-flood.js';
import { hullHoleDepth } from './hull-holes.js';
import { loseHandInGale } from './crew-overboard.js';
import { boatTargets, boatSpring, boatRotate, stepBoatSteering, stepBoatView, stepDeckWalk, resetDeckWalk, boatEyePosition, boatForwardSpeed, boatWaveSlope, stepBoatSurge, boatWaveAttitude, boatHydrodynamics, setBoatViewStation, deckStationLabel, helmDesignStation, crowsNestDesignStation, DEFAULT_PROVISION_DAYS, KNOT_TO_MPS } from './boat.js';
import { SHIP_COLORS, DEFAULT_SHIP_COLORS, getShipColorsInfo, setVesselColors, strikeVesselColors } from './ship-colors.js';
import { createDockingBoardingState, computeBoardingStrength, mooringLinesState, BOARDING_ORDERS } from './boarding-docking.js';
import { writeVesselDetailState, vesselDetailReach, VESSEL_DETAIL_STATE_FLOATS } from './vessel-detail.js';
import { createFreeCannon } from './free-cannon.js';
import { createCastleDuelController, CASTLE_DUEL_PLACE } from './castle-duel.js';
import { cameraModeFromLink, propulsionFromLink, createShareLink, encodeGameStateParam, decodeGameStateParam, ROUGH_SEAS } from './sharing.js';
import { ORBIT_LIMIT, ASHORE_CAMERA_ZOOM, orbitElevation, orbitDistance, panOrbit, placeOrbitCamera, resolveAshoreCameraPullback, resolveCameraBuildings, stepAshoreCameraZoom, trunkInside } from './camera.js';
import { createFreeCamMobileControls, installViewportZoomGuard } from './free-cam-mobile.js';
import { createPhotoMode } from './photo-mode.js';
// WebGPU ocean — custom renderer.
// FFT ocean (6 cascades) + CDLOD surface mesh + physically based sky + HDR post.
// All per-frame data lives in preallocated typed arrays / descriptors (no per-frame garbage
// apart from the unavoidable swap-chain view and command buffer objects).
import { N, CASCADES, SKY_W, SKY_H, ENV_SIZE, ENV_MIPS, SIM_CLOCK_LOOP_S, FRAME_FIRE_SLOTS } from './wgsl/common.js';
import { SIM_INIT, FFT_ROWS, FFT_COLS, SIM_MIPS, FOAM_TEX, RGBA8_MIPS, createSceneFoamUpdate, ARRAY16_MIPS, FOAM_RES } from './wgsl/sim.js';
import { setContinuumDeviceMobile } from './continuum-scene.js';
import { TRANS_LUT, MS_LUT, SKYVIEW_LUT, ENV_CUBE, CUBE_MIPS, SUN_VIS } from './wgsl/sky.js';
import { SKY_BG, SCENE_HEIGHT_PROBE, createSceneHeightProbe, createOpticalOcean,withFleetHullCount } from './wgsl/ocean.js';
import { OCEAN_LIGHTING, withCachedOceanLighting } from './wgsl/ocean-lighting.js';
import { BLOOM_DOWN, BLOOM_UP, COMPOSITE, createUnderwaterPost } from './wgsl/post.js';

const qs = new URLSearchParams(location.search);
loadIndigenousSovereigntyFromStorage();
if (qs.has('sovereignPolity')) {
  const polId = qs.get('sovereignPolity');
  const sov = getActiveIndigenousSovereigntyState();
  for (const action of ['go-rogue', 'share-medicine', 'arm-settlement', 'defend-settlement', 'proclaim-sovereignty']) {
    applyIndigenousSupportAction(polId, action, { state: sov });
  }
}
const careerBrowserStorage=name=>{try{return window[name];}catch{return null;}};
const careerStore=createCareerStore({storage:careerBrowserStorage('localStorage'),session:careerBrowserStorage('sessionStorage')});
// Everything a career leaves in storage, erased in one place: the save, the voyage key older
// builds wrote beside it, and the sovereignty record.
function eraseSavedCareer(){
  try{
    careerStore.clear();
    careerBrowserStorage('localStorage')?.removeItem?.('waterworld.voyage.v1');
    resetActiveIndigenousSovereigntyState({persist:true});
    // The founded worlds as that career left them go with it: the next begins from each port's founding.
    forgetKeptBoards();
  }catch{/* storage may be blocked */}
}
// Only reset=1 erases the save. newVoyage=1 starts afresh beside it and never erases anything.
if(qs.get('reset')==='1')eraseSavedCareer();
// Both are one-shot: they leave the address bar once read, so a reload, a restored tab or a copied
// link continues the career instead of erasing or restarting it. `qs` keeps them for this load.
if(qs.has('reset')||qs.has('newVoyage')){
  try{
    const stripped=new URL(location.href);stripped.searchParams.delete('reset');stripped.searchParams.delete('newVoyage');
    history.replaceState(history.state,'',stripped);
  }catch{/* a sandboxed page may refuse */}
}
const BROADSIDE_SCENARIO=qs.get('broadside')==='1'||qs.get('scenario')==='broadside'||qs.get('situation')==='broadside';
const BROADSIDE_SIDE=qs.get('broadsideSide')==='port'?'port':'starboard';
const CASTLES_SCENARIO=qs.get('castles')==='1'||qs.get('mode')==='castles';
const SCENARIO_PRESET=qs.get('scenarioPreset')||'';
const IS_STANDALONE_SCENARIO=Boolean(BROADSIDE_SCENARIO||CASTLES_SCENARIO||SCENARIO_PRESET);
// A tab owns the save if it asked to continue, or if there is nothing yet to protect. One that asks for a new voyage
// beside a save gives the save up: it would otherwise trade on the old purse and write its voyage over the old one.
// Standalone scenarios (featured presets / broadside / castles) stay completely isolated from the player's saved career.
if(qs.get('newVoyage')==='1'&&careerStore.has())careerStore.release();
if(!IS_STANDALONE_SCENARIO&&(qs.get('continue')==='1'||!careerStore.has()))careerStore.claim();
const READY_SHIPS=readyFleetModels();
const urlGameState = qs.has('state') ? decodeGameStateParam(qs.get('state')) : null;
// What ports have suffered: the career's own record when continuing it, otherwise what a shared link carries.
const continuedCareer = !IS_STANDALONE_SCENARIO && careerStore.owned() && qs.get('newVoyage') !== '1' ? careerStore.read() : null;
// Whose calendar a founded world is kept by (js/board-keep.js): the career's where this tab keeps the save, else
// this visit's alone. boardKept=off keeps and takes up nothing.
const BOARD_KEEP_WAIT_MS=8000,BOARD_KEPT=qs.get('boardKept')!=='off',BOARD_VISIT_CLOCK='visit-'+Date.now().toString(36)+Math.random().toString(36).slice(2,8);
const boardKeepClock=()=>careerStore.owned()?BOARD_KEEP_CAREER:BOARD_VISIT_CLOCK;
const portDamage = createPortDamageStore(continuedCareer?.portDamage ?? urlGameState?.portDamage, { dateMs: continuedCareer?.voyage?.dateMs ?? urlGameState?.voyage?.dateMs ?? null });
if (urlGameState) {
  if (urlGameState.sovereignty) {
    setActiveIndigenousSovereigntyState(restoreIndigenousSovereignty(urlGameState.sovereignty));
  }
  const backfill = (k, v) => { if (v !== undefined && v !== null && !qs.has(k)) qs.set(k, String(v)); };
  const p = urlGameState.pos, s = urlGameState.ship, v = urlGameState.voyage;
  if (p) {
    backfill('lat', p.lat); backfill('lon', p.lon); backfill('drLat', p.drLat); backfill('drLon', p.drLon);
    backfill('region', p.region); backfill('boatX', p.x); backfill('boatZ', p.z);
    backfill('boatHeading', p.heading); backfill('boatSpeed', p.speed); backfill('boatRudder', p.rudder);
  }
  if (s && !BROADSIDE_SCENARIO) {
    backfill('ship', s.id);
  }
  const targetShipId = READY_SHIPS.some(model=>model.id===qs.get('ship'))?qs.get('ship'):(BROADSIDE_SCENARIO?'victory':'nina');
  if (s && (!s.id || s.id === targetShipId)) {
    backfill('colors', s.colors); backfill('station', s.station);
    backfill('propulsion', s.propulsion); backfill('provisionDays', s.provisionDays); backfill('cargoTonnes', s.cargoTonnes);
    if (Array.isArray(s.sails)) {
      backfill('sailFore', s.sails[0]); backfill('sailMain', s.sails[1]); backfill('sailMizzen', s.sails[2]);
    }
  }
  if (v) {
    backfill('canvas', v.canvas); backfill('course', v.course); backfill('warp', v.warp);
  }
}
const astronomy=createAstronomyClock(qs,{x:Number(qs.get('boatX'))||0,z:Number(qs.get('boatZ'))||0});
let tideOverride=parseTideOverride(qs.get('tide'));
let liveTide=evaluateTide(astronomy.anchor.latitude,astronomy.anchor.longitude,Date.parse(astronomy.state?.date)||Date.now(),{override:tideOverride});
const SHIP_ID=READY_SHIPS.some(model=>model.id===qs.get('ship'))?qs.get('ship'):(BROADSIDE_SCENARIO?'victory':'nina');
const rawLat=qs.has('lat')?Number(qs.get('lat')):qs.has('latitude')?Number(qs.get('latitude')):NaN;
const rawLon=qs.has('lon')?Number(qs.get('lon')):qs.has('longitude')?Number(qs.get('longitude')):NaN;
const matchedSpanishMain=Number.isFinite(rawLat)&&Number.isFinite(rawLon)
  ?Object.values(SPANISH_MAIN_1550_REGIONS).find(r=>Math.abs(rawLat-r.latitude)<0.05&&Math.abs(rawLon-r.longitude)<0.05)??null
  :null;
const hasExplicitLatLon=qs.has('lat')&&qs.has('lon')&&Number.isFinite(Number(qs.get('lat')))&&Number.isFinite(Number(qs.get('lon')));
const hasFallbackLandfallCoords=!hasExplicitLatLon&&Number.isFinite(rawLat)&&Number.isFinite(rawLon)&&
  (Math.abs(rawLat-ISLAND.latitude)>0.12||Math.abs(rawLon-ISLAND.longitude)>0.12)&&
  (qs.has('landfall')||qs.has('region')||(Boolean(matchedSpanishMain)&&qs.has('boatZ')&&Math.abs(Number(qs.get('boatZ'))-ISLAND.z)<4000));
const HAS_CUSTOM_COORDS=hasExplicitLatLon||hasFallbackLandfallCoords;
const IS_HEADLESS_TEST=qs.has('w')||qs.has('h')||qs.has('shot')||Boolean(window.victoryCheck)||Boolean(window.check);
const EXPLICIT_OCEAN=qs.get('ocean')==='1';
const DEFAULT_LISBON_DOCK=!BROADSIDE_SCENARIO&&!CASTLES_SCENARIO&&!IS_HEADLESS_TEST&&!EXPLICIT_OCEAN&&!qs.has('landfall')&&!qs.has('region')&&!HAS_CUSTOM_COORDS&&!qs.has('cam')&&!qs.has('boatX')&&!qs.has('boatZ');
const HAS_COASTAL_REGION=!EXPLICIT_OCEAN&&(qs.has('region')||HAS_CUSTOM_COORDS||DEFAULT_LISBON_DOCK);
const VALID_LAND_STAGES=new Set([...Object.keys(LANDFALL_VIEWS),'harbor','dock']);
const LAND_STAGE=EXPLICIT_OCEAN?null:(qs.has('landfall')||HAS_COASTAL_REGION)?(VALID_LAND_STAGES.has(qs.get('landfall'))?qs.get('landfall'):DEFAULT_LISBON_DOCK?'dock':HAS_COASTAL_REGION?'coast':'approach'):null;
const LAND_WEATHER=Object.hasOwn(LANDFALL_WEATHER,qs.get('weather'))?qs.get('weather'):'clear';
const DBG = Number(qs.get('dbg')) || 0;
// Depth-first visibility avoids costly hidden-water shading; keep an A/B fallback.
const OCEAN_DEPTH = qs.get('oceanDepth') !== '0';
const INITIAL_NEURAL_MODE = normalizeNeuralLightMode(qs.get('neuralMode'));
const isMobile = typeof navigator !== 'undefined' && (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const isIOS = typeof navigator !== 'undefined' && (/iPhone|iPad|iPod/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const isWebKit = isIOS || (typeof navigator !== 'undefined' && /AppleWebKit/i.test(navigator.userAgent || '') && !/Chrome|Chromium|Edg|OPR/i.test(navigator.userAgent || ''));
const D2R = Math.PI / 180;
const GU = globalThis.GPUBufferUsage;
const TU = globalThis.GPUTextureUsage;

// ----------------------------------------------------------------------------------------
// Tunable parameters (UI panel edits these)
// ----------------------------------------------------------------------------------------
export const P = {
  windSpeed: 7.0,      // m/s at 10 m
  windDir: 118,        // deg, direction waves travel (90 = towards +Z, i.e. towards the viewer)
  fetchKm: 90,
  swellHs: 1.8,        // m significant height
  swellDir: 94,
  swellLength: 120,    // m peak wavelength
  swellSpread: 48,     // cos^2s exponent
  choppy: 1.25,
  turbidity: 1.6,     // sediment/plankton scatter and submerged visibility
  foam: 1.0,
  spindrift: 1.0,     // wind-stripped breaking crests, independent of boat spray
  sunElev: 2.6,        // deg
  sunAzim: 4,          // deg (0 = straight ahead of the start view)
  exposure: 1.35,
  haze: 1.8,
  clouds: 0.55,
  cloudBase: 1.5,     // km
  cloudDepth: 2.2,    // km
  cloudDensity: 1.0,
  cloudAnvil: 0.15,
  cirrus: 0.26,
  altocumulus: 0.14,
  frontKind: 0,      // 0=none/mesoscale, 1=warm front, 2=cold squall, 3=post-frontal clearing / rainbow
  frontStrength: 0,
  frontAzim: NaN,    // deg compass bearing into front/storm wall (NaN = auto from wind / antisolar)
  frontDist: NaN,    // km ahead of camera (NaN = auto)
  stormDist: 0,      // km to primary cumulonimbus supercell (0 = auto)
  stormAzim: NaN,    // deg compass bearing to storm cell (NaN = frontAzim)
  rainbowGain: 1.0,
  sunsetGlowGain: 1.0,
  cloudQuality: 0.5, // ray resolution fraction, capped at 1280 x 720
  rain: 0,           // precipitation amount; type selected independently
  precipitation: 0,  // rain, snow, sleet, hail
  thunder: 0,        // storm discharge frequency (zero disables flashes)
  soundVolume: .7,
  seabirds: .25,
  bloom: 0.10,
  neuralLight: 0.85,
  neuralPbr: 1.0,
};
if(BROADSIDE_SCENARIO){
  Object.assign(P,{windSpeed:7.5,windDir:300,swellHs:2.0,swellDir:25,swellLength:110,sunElev:14,sunAzim:155});
}
const CASC_L = [1103.0, 211.3, 39.7, 7.43, 1.393, 0.2617];

function fail(msg) {
  window.oceanStartup?.fail(msg);
  const el = document.getElementById('err');
  el.style.display = 'block';
  el.textContent = msg;
  log('FATAL ' + msg);
  throw new Error(msg);
}
const isLocalLogHost = typeof location !== 'undefined' && (location.hostname === '127.0.0.1' || location.hostname === 'localhost');
function log(msg) {
  console.log(msg);
  if (isLocalLogHost) {
    try { fetch('/__log', { method: 'POST', body: String(msg) }).catch(() => {}); } catch (e) { /* offline */ }
  }
}

// ----------------------------------------------------------------------------------------
// Small math helpers writing into preallocated arrays
// ----------------------------------------------------------------------------------------
function mat4Mul(out, a, b) {
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
    out[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
}

async function main() {
  const fleetConfig=fleetFromSearch(qs,SHIP_ID);
  if(!IS_HEADLESS_TEST&&!BROADSIDE_SCENARIO&&!qs.has('fleet')&&qs.get('follower')!=='1'){
    fleetConfig.length=0;
    const savedConsorts=Array.isArray(continuedCareer?.career?.fleet)?continuedCareer.career.fleet.slice(0,FLEET_MAX_CONSORTS):[];
    for(const c of savedConsorts){
      const mid=READY_SHIPS.some(m=>m.id===c.modelId)?c.modelId:SHIP_ID;
      fleetConfig.push({id:c.id||`consort-${fleetConfig.length+1}`,modelId:mid,enabled:true,faction:'friendly',consortMeta:c});
    }
  }
  if(BROADSIDE_SCENARIO&&fleetConfig.length){
    fleetConfig[0].enabled=true;
    fleetConfig[0].faction??='enemy';
  }
  const playerRuntimeLen=getShipModel(SHIP_ID).runtime.length;
  const maxFormationLen=fleetConfig.reduce((m,e)=>Math.max(m,e.enabled?getShipModel(e.modelId).runtime.length:0),playerRuntimeLen);
  const defaultBroadsideMeters=Math.max(66,maxFormationLen*1.25);
  const broadsideRangeLengths=qs.has('broadsideRange')&&Number.isFinite(Number(qs.get('broadsideRange')))
    ?Math.max(0.85,Number(qs.get('broadsideRange'))/maxFormationLen)
    :(defaultBroadsideMeters/maxFormationLen);
  const activeFleetSpecs=fleetConfig.flatMap((entry,index)=>{
    if(!entry.enabled)return [];
    const faction=normalizeVesselFaction(entry,{broadside:BROADSIDE_SCENARIO,index});
    return [{...entry,faction,formation:BROADSIDE_SCENARIO?broadsideFormation(index,{side:BROADSIDE_SIDE,rangeLengths:broadsideRangeLengths}):fleetFormation(index)}];
  });
  const standbyEncounterSpec=!IS_HEADLESS_TEST&&!BROADSIDE_SCENARIO&&!qs.has('fleet')&&qs.get('follower')!=='1'&&qs.get('noEncounterShip')!=='1'&&activeFleetSpecs.length<MAX_FOLLOWERS
    ?[{id:'encounter-1',modelId:SHIP_ID,faction:'friendly',dormantEncounter:true,isEncounterSlot:true,formation:fleetFormation(activeFleetSpecs.length)}]
    :[];
  const fleetSpecs=[{id:'player',modelId:SHIP_ID,faction:'friendly'},...activeFleetSpecs,...standbyEncounterSpec];
  const fleetCount=fleetSpecs.length;
  // When open-ocean encounters are enabled, include all regional encounter hull codes in the ocean exclusion profile
  // and prewarm both pose pipelines so encountering a dhow, xebec, or junk swaps cleanly with zero shader hitch.
  const ENCOUNTER_HULL_MODELS=standbyEncounterSpec.length?['nina','pinta','santa-maria','taino-canoe','arab-dhow','ottoman-xebec','asian-junk']:[];
  const sceneModelCodes=[...new Set([...fleetSpecs.map(spec=>spec.modelId),...ENCOUNTER_HULL_MODELS].map(id=>fleetModelCode(getShipModel(id))))];
  // Consume the preloaded oak planking albedo immediately at startup so it overlaps WebGPU init cleanly
  // and matches <link rel="preload" as="fetch" crossorigin="anonymous"> without triggering browser preload warnings.
  const oakFetchPromise = fetch('assets/caravel-oak-albedo.webp', { mode: 'cors', credentials: 'same-origin' });
  oakFetchPromise.catch(() => {});
  window.oceanStartup?.stage('adapter','Starting the graphics device…');
  if (!navigator.gpu) fail('WebGPU is not available in this browser.');
  const adapterResult = await requestWebGPUAdapter(navigator.gpu);
  if (!adapterResult) fail(describeMissingWebGPUAdapter({ secureContext: typeof isSecureContext === 'boolean' ? isSecureContext : true, userAgent: navigator.userAgent || '' }));
  if (adapterResult.attempt > 0 || adapterResult.option?.powerPreference !== 'high-performance') {
    log('WebGPU adapter acquired via fallback: ' + JSON.stringify({ option: adapterResult.option, attempt: adapterResult.attempt }));
  }
  const adapter = adapterResult.adapter;
  const device = await requestWebGPUDevice(adapter, [
    ...(adapter.features.has('timestamp-query') ? ['timestamp-query'] : []),
    ...forestSurfaceFeatures(adapter),
  ]);
  const hasTS = device.features.has('timestamp-query');
  validateFleetDevice(device.limits,fleetCount);
  let firstGpuError = false,oceanStartupDeviceLost=false,oceanStartupFirstFrameSubmitted=false;
  let gpuDeviceLost = false, firstFrameRendered = false, persistRecoveryState = null;
  const DEVICE_LOST_STATE_KEY = 'waterworld.deviceLostState';
  const DEVICE_LOST_RELOAD_TS_KEY = 'waterworld.deviceLostReloadAt';
  device.lost.then((info) => {
    if (info?.reason === 'destroyed') return;
    gpuDeviceLost = true;
    oceanStartupDeviceLost = true;
    const reasonText = info?.reason || 'driver reset';
    const detailText = info?.message ? ` (${info.message})` : '';
    log('device lost [' + reasonText + ']: ' + (info?.message || ''));
    if (!firstFrameRendered) {
      window.oceanStartup?.fail('The graphics device was lost during startup. ' + (info?.message || reasonText));
      return;
    }
    try { persistRecoveryState?.(); } catch {}
    const errorPanel = document.getElementById('err');
    if (errorPanel) {
      errorPanel.textContent = '';
      errorPanel.style.display = 'block';
      const msgEl = document.createElement('div');
      msgEl.textContent = `Graphics device was reset by Windows (${reasonText})${detailText}. Reloading view…`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Restore Now';
      btn.style.cssText = 'margin-top:8px;padding:6px 12px;border-radius:6px;border:1px solid rgba(255,180,180,0.6);background:rgba(255,120,120,0.18);color:#fff;cursor:pointer;font:600 13px system-ui,sans-serif;';
      btn.onclick = () => location.reload();
      errorPanel.append(msgEl, btn);
    }
    try {
      const nowMs = Date.now();
      const prevMs = Number(sessionStorage.getItem(DEVICE_LOST_RELOAD_TS_KEY) || 0);
      if (!Number.isFinite(prevMs) || nowMs - prevMs > 30000) {
        sessionStorage.setItem(DEVICE_LOST_RELOAD_TS_KEY, String(nowMs));
        setTimeout(() => location.reload(), 350);
      }
    } catch {}
  });
  device.onuncapturederror = (e) => {
    const msg = `${e.error?.constructor?.name || 'GPUError'}: ${e.error?.message || 'Graphics error (possible VRAM pressure)'}`;
    log('GPU error: ' + msg);
    if (firstGpuError) return;
    firstGpuError = true;
    if (!firstFrameRendered) {
      window.oceanStartup?.fail(msg);
      const errorPanel = document.getElementById('err');
      if (errorPanel) {
        errorPanel.style.display = 'block';
        errorPanel.textContent = msg;
      }
    } else {
      console.warn('[WebGPU uncaptured error]', msg);
    }
  };

  const canvas = document.getElementById('c');
  if (isMobile) setContinuumDeviceMobile(device, true);
  const ctx = canvas.getContext('webgpu');
  const swapFormat = navigator.gpu.getPreferredCanvasFormat();
  // Keep COPY_SRC off the swapchain during normal play so Windows D3D12 direct scanout/MPO and Apple Metal compression stay active.
  ctx.configure({ device, format: swapFormat, alphaMode: 'opaque', usage: qs.has('shot') ? (TU.RENDER_ATTACHMENT | TU.COPY_SRC) : TU.RENDER_ATTACHMENT });
  window.oceanStartup?.stage('ocean-sky','Preparing the ocean and sky…');

  const {shader,computePipe}=createGPUProgramCache({device,prepare(code){
    if(qs.get('shaderModels')!=='all')code=withSceneHullProfile(code,sceneModelCodes);
    code=withCelestialFrame(code);code=withSceneShadowCount(code,fleetCount);
    if(code.includes(SCENE_WAKE_SAMPLE))code=withPooledFleetWakes(code,fleetCount);
    return qs.get('shaderPrune')==='off'?code:pruneWGSLFunctions(code);
  },report(messages,code,label){
    for(const msg of messages)if(msg.type!=='info'){
      const line=code.split('\n')[msg.lineNum-1];
      log(`[${label}] ${msg.type} ${msg.lineNum}:${msg.linePos} ${msg.message}\n    ${line}`);
    }
    if(messages.some(msg=>msg.type==='error'))fail('Shader compile error in '+label+' (see console)');
  }});

  // --------------------------------------------------------------------------------------
  // Simulation resources
  // --------------------------------------------------------------------------------------
  const C = CASCADES;
  const SIM_MIP_COUNT = Math.log2(N) + 1;
  const specBytes = N * N * C * 16;
  const mkBuf = (size, usage, label) => device.createBuffer({ size, usage, label });
  const simUBO = mkBuf(224, GU.UNIFORM | GU.COPY_DST, 'sim ubo');
  const h0Buf = mkBuf(specBytes, GU.STORAGE, 'h0');
  const tmpA = mkBuf(specBytes, GU.STORAGE, 'tmpA');
  const tmpB = mkBuf(specBytes, GU.STORAGE, 'tmpB');

  const mkSimTex = (label) => device.createTexture({
    label, size: [N, N, C], format: 'rgba16float', mipLevelCount: SIM_MIP_COUNT,
    usage: TU.TEXTURE_BINDING | TU.STORAGE_BINDING,
  });
  const dispTex = mkSimTex('disp');
  const derivTex = mkSimTex('deriv');
  const momTex = mkSimTex('moments');
  const lvl = (t, m, dim = '2d-array') => t.createView({ dimension: dim, baseMipLevel: m, mipLevelCount: 1 });
  const fullArr = (t) => t.createView({ dimension: '2d-array' });

  // Foam micro-structure texture & world-space foam clipmaps
  const FOAM_SIZE = 512, FOAM_MIPS = 10;
  const foamTex = device.createTexture({
    label: 'foam detail', size: [FOAM_SIZE, FOAM_SIZE], format: 'rgba8unorm', mipLevelCount: FOAM_MIPS,
    usage: TU.TEXTURE_BINDING | TU.STORAGE_BINDING,
  });
  const FOAM_LEVEL_SIZE = [128.0, 1024.0];
  const FOAM_WORLD_RES = isMobile ? 256 : FOAM_RES;
  const FOAMW_MIPS = Math.log2(FOAM_WORLD_RES) + 1;
  const foamW = [0, 1].map((i) => device.createTexture({
    label: 'foam world ' + i, size: [FOAM_WORLD_RES, FOAM_WORLD_RES, 2], format: 'rgba16float', mipLevelCount: FOAMW_MIPS,
    usage: TU.TEXTURE_BINDING | TU.STORAGE_BINDING,
  }));
  const foamUBO = mkBuf(144, GU.UNIFORM | GU.COPY_DST, 'foam ubo');
  const foamUArr = new ArrayBuffer(144);
  const foamUI = new Int32Array(foamUArr);
  const foamUF = new Float32Array(foamUArr);
  const foamSnap = new Int32Array(4);  // previous camera texel per level
  let foamFirst = true;
  let foamCur = 0;
  const samplerSim = device.createSampler({
    magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat',
  });

  // --------------------------------------------------------------------------------------
  // Atmosphere resources
  // --------------------------------------------------------------------------------------
  const atmoUBO = mkBuf(16, GU.UNIFORM | GU.COPY_DST, 'atmo ubo');
  const mkLut = (w, h, label) => device.createTexture({
    label, size: [w, h], format: 'rgba16float', usage: TU.TEXTURE_BINDING | TU.STORAGE_BINDING,
  });
  const transLUT = mkLut(256, 64, 'transmittance');
  const msLUT = mkLut(32, 32, 'multiscatter');
  const skyLUT = mkLut(SKY_W, SKY_H, 'skyview');
  const envTex = device.createTexture({
    label: 'env cube', size: [ENV_SIZE, ENV_SIZE, 6], format: 'rgba16float', mipLevelCount: ENV_MIPS,
    usage: TU.TEXTURE_BINDING | TU.STORAGE_BINDING,
  });
  const envCubeView = envTex.createView({ dimension: 'cube' });
  const sampClamp = device.createSampler({
    magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear',
    addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge',
  });
  const sampRepeat = device.createSampler({
    magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear',
    addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 16,
  });
  const frameUBO = mkBuf(CELESTIAL_FRAME_BYTES, GU.UNIFORM | GU.COPY_DST, `frame ubo (celestial${CELESTIAL_FRAME_BYTES})`);
  const sunVisBuf = mkBuf(64, GU.STORAGE, 'sun visibility and ocean lighting');
  const transView = transLUT.createView();
  const msView = msLUT.createView();
  const skyView = skyLUT.createView();
  const MSAA = 4;
  const AUTO_START_PIXELS = isMobile ? 0.48e6 : 2.5e6;
  const SHADOW_RES = isMobile ? 1024 : 2048;
  const SEA_LATITUDE_UNKNOWN = 30;
  const POLYGONS_YIELD_AT = 0.45;
  const HDR = 'rgba16float';

  // Kick off all ocean, atmosphere, cloud, and landfall shader/pipeline compilations and asset fetches concurrently
  // The helm's wood grain reuses these bytes; a CSS url() of its own would download them again.
  const oakImagePromise = oakFetchPromise.then(r => r.blob()).then(b => {
    document.documentElement.style.setProperty('--nautical-wood-tex',`url("${URL.createObjectURL(b)}")`);
    return isMobile
      ? createImageBitmap(b, { resizeWidth: 512, resizeHeight: 512, resizeQuality: 'high' })
      : createImageBitmap(b);
  });
  oakImagePromise.catch(() => {});
  const rgba8MipPipePromise = computePipe(RGBA8_MIPS, 'rgba8 mips');
  const oakSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear',
    addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 8 });
  const oakTexPromise = Promise.all([oakImagePromise, rgba8MipPipePromise]).then(([oakImage, rgba8MipPipe]) => {
    const oakMips = Math.floor(Math.log2(Math.max(oakImage.width, oakImage.height))) + 1;
    const oakTex = device.createTexture({ label: 'oak planking', size: [oakImage.width, oakImage.height], format: 'rgba8unorm',
      mipLevelCount: oakMips, usage: TU.COPY_DST | TU.TEXTURE_BINDING | TU.STORAGE_BINDING | TU.RENDER_ATTACHMENT });
    device.queue.copyExternalImageToTexture({ source: oakImage }, { texture: oakTex }, [oakImage.width, oakImage.height]);
    const oakEnc = device.createCommandEncoder(); const oakPass = oakEnc.beginComputePass();
    oakPass.setPipeline(rgba8MipPipe);
    for (let m = 1; m < oakMips; m++) {
      oakPass.setBindGroup(0, device.createBindGroup({
        layout: rgba8MipPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: lvl(oakTex, m - 1, '2d') },
          { binding: 1, resource: lvl(oakTex, m, '2d') },
        ],
      }));
      oakPass.dispatchWorkgroups(Math.ceil(Math.max(1, oakImage.width >> m) / 8), Math.ceil(Math.max(1, oakImage.height >> m) / 8));
    }
    oakPass.end(); device.queue.submit([oakEnc.finish()]); oakImage.close();
    return oakTex;
  });
  oakTexPromise.catch(() => {});
  const waterFilterMip0PipePromise = computePipe(MSAA === 4 ? WATER_FILTER_HIZ_MIP0 : createWaterFilterHiZMip0WGSL({ samples: MSAA }), 'water reflections Hi-Z mip0');
  const waterFilterPipePromise = computePipe(WATER_FILTER_HIZ_MIP, 'water reflections Hi-Z mip');
  const surfaceWavesPromise = createSurfaceWaves({ device, computePipe, size: isMobile ? 256 : 512 });
  const shallowWaterPromise = surfaceWavesPromise.then(sw => createShallowWater({
    device, shader, computePipe, surfaceWaves: sw,
    frameUBO, transView, skyView, sampClamp, sunVisBuf,
    format: HDR, samples: MSAA,
  }));
  const waterOpticsPromise = surfaceWavesPromise.then(sw => createWaterOptics({ device, shader, seaView: fullArr(dispTex), seaSampler: samplerSim, format: HDR, surfaceWaves: sw }));
  const cloudsPromise = createVolumetricClouds({ device, frameUBO, transView, skyView, sampler: sampClamp, computePipe, fieldSize: isMobile ? [64, 64, 64] : [128, 64, 128] });
  const oceanBridge = {
    dispView: fullArr(dispTex),
    derivView: fullArr(derivTex),
    momView: fullArr(momTex),
    foamDetailView: foamTex.createView(),
    repeatSampler: sampRepeat,
    simSampler: samplerSim,
    sunVisBuf,
    surfaceWaves: surfaceWavesPromise,
    waterOptics: waterOpticsPromise,
    oakTex: oakTexPromise,
    oakSampler,
    waterCopyView: null,
    hiZUniform: continuumHiZUniform(device),
  };
  // 2048 square is 16 MiB on desktop; 1024 square on mobile keeps shadow VRAM 4x leaner inside iOS Jetsam limits.
  const landShadows = createLandShadows(device, SHADOW_RES);
  let releaseMobileScenery = null;
  const mobileSceneryGate = isMobile ? new Promise((resolve) => { releaseMobileScenery = resolve; }) : null;
  const terrainPromise = LAND_STAGE ? createTerrain({ waterOptics: waterOpticsPromise, oceanBridge, device, frameUBO, transView, skyView, sampler: sampClamp, envCubeView, clouds: cloudsPromise, shader, computePipe, mipPipe: rgba8MipPipePromise, format: HDR, samples: MSAA, portDamage, landShadows,
    sceneryGate: mobileSceneryGate,
    boardKept: BOARD_KEPT ? { clock: boardKeepClock(), dateMs: continuedCareer?.voyage?.dateMs ?? DEFAULT_DEPARTURE.dateMs } : null }) : Promise.resolve(null);
  const prewarmPromises = [
    ...(!isWebKit ? [
      computePipe(SCENE_DECK_UPDATE, 'deck wash'),
      shader(DECK_RENDER, 'deck water'),
      computePipe(WATER_CONTACTS, 'hull contact'),
      computePipe(WAKE_UPDATE, 'local wake'),
      computePipe(SPRAY_UPDATE, 'spray update'),
      computePipe(SHEET_UPDATE, 'impact sheets'),
      shader(WATER_EFFECTS, 'water effects'),
      computePipe(SPINDRIFT_UPDATE, 'crest spray update'),
      shader(SPINDRIFT_RENDER, 'crest spray'),
    ] : []),
    computePipe(WET_CLEAR, 'wetting grid clear'),
    computePipe(WET_DEPOSIT, 'spray deposition'),
    computePipe(WET_SEA, 'wetting sea heights'),
    computePipe(withPosedWetnessProbes(), 'surface moisture'),
    ...(sceneModelCodes.some(c => c <= 1) ? [computePipe(VESSEL_POSE_UPDATE, 'shared vessel deformation')] : []),
    ...(sceneModelCodes.some(c => c >= 2) ? [computePipe(VESSEL_SURFACE_POSE_UPDATE, 'shared vessel deformation')] : []),
  ];
  for (const p of [rgba8MipPipePromise, waterFilterMip0PipePromise, waterFilterPipePromise, surfaceWavesPromise, shallowWaterPromise, waterOpticsPromise, cloudsPromise, terrainPromise, ...prewarmPromises]) p.catch(() => {});

  // The ships, their crews, the port's people and the weather ask for their programs here as well, before anything
  // is awaited. A subsystem that waits its turn to ask adds its whole compile to the load, and on Direct3D that is
  // seconds: tests/startup-wave-gpu.test.mjs holds the line.
  // On Safari / Apple WebKit, GPUProcess compiles Metal pipelines far more serially than Chrome/Dawn, so non-frame-0
  // subsystems are deferred until after frame 0 renders and brought online in small staggered waves.
  const FLEET_SHADOW_RES=isMobile?512:SHADOW_RES;
  const sceneShadows=createSceneShadows(device,fleetCount,FLEET_SHADOW_RES),wakePool=createFleetWakePool(device,fleetCount);
  const fleetHullUBO=mkBuf(96*fleetCount,GU.UNIFORM|GU.STORAGE|GU.COPY_DST,'scene hull masks'),fleetHullData=new Float32Array(24*fleetCount);
  const seaShadowsPromise=createSeaShadows({device,computePipe,sceneShadows,count:fleetCount,landShadows});
  const dolphinsPromise=isWebKit?null:Promise.all([surfaceWavesPromise,waterOpticsPromise]).then(([surfaceWaves,waterOptics])=>createDolphins({waterOptics,surfaceWaves,device,frameUBO,transView,skyView,sampler:sampClamp,envView:envCubeView,sunVis:sunVisBuf,seaView:fullArr(dispTex),seaSampler:samplerSim,shadows:landShadows,shader,format:HDR,samples:MSAA}));
  const gunEffectsPromise=isWebKit?null:surfaceWavesPromise.then(surfaceWaves=>createGunneryEffects({surfaceWaves,hulls:fleetHullUBO,hullCount:fleetCount,device,frameUBO,transView,skyView,sampler:sampClamp,envView:envCubeView,sunVis:sunVisBuf,seaView:fullArr(dispTex),seaSampler:samplerSim,shader,format:HDR,samples:MSAA,depthSamples:MSAA}));
  const gunSeaPromise=isWebKit?null:surfaceWavesPromise.then(surfaceWaves=>createGunnerySeaProbe({surfaceWaves,device,frameUBO,seaView:fullArr(dispTex),seaSampler:samplerSim,shader,computePipe}));
  const gunportSafetyPromise=isWebKit?null:surfaceWavesPromise.then(surfaceWaves=>createGunportSafety({surfaceWaves,device,frameUBO,seaView:fullArr(dispTex),seaSampler:samplerSim,computePipe,maxAge:1.5,maxTravel:6.0}));
  const probePipePromise=computePipe(SCENE_HEIGHT_PROBE,'height probe');
  const coastalProbePipePromise=computePipe(createSceneHeightProbe(coastalWaterComputeWGSL(1)),'coastal height probe');
  const neuralPbr=sharedNeuralPbrBank(device,{strength:qs.has('neuralPbr')&&Number.isFinite(Number(qs.get('neuralPbr')))?Math.max(0,Math.min(1.5,Number(qs.get('neuralPbr')))):P.neuralPbr});
  window.oceanNeuralPbr=neuralPbr;
  // Every ship of the fleet is drawn through the ship continuum (js/vessel-continuum.js): one set of programs for all.
  const vesselProgramsPromise=requestVesselContinuumPrograms({device,shader,format:HDR,samples:MSAA,waterOptics:waterOpticsPromise});
  vesselProgramsPromise.catch(()=>{});
  const startupPrograms=[
    seaShadowsPromise,probePipePromise,coastalProbePipePromise,
    requestCrewPipelines({device,shader,format:HDR,samples:MSAA,waterOptics:waterOpticsPromise}),
    vesselProgramsPromise,
    requestNeuralLightPipelines({device,shader,swapFormat,samples:MSAA,mode:INITIAL_NEURAL_MODE}),
    requestScreenLightingPipelines({device,shader,format:HDR,samples:MSAA}),
    computePipe(PART_ASSEMBLY_POSE_UPDATE,'shared part assembly deformation'),
    computePipe(SHIP_FRACTURE_POSE_UPDATE,'ship fracture'),
    ...(!isWebKit?[
      dolphinsPromise,gunEffectsPromise,gunSeaPromise,gunportSafetyPromise,
      requestWaterEffectPipelines({device,shader}),
      requestDeckWaterPipelines({device,shader}),
      requestCrestSprayPipeline({device,shader}),
      requestWeatherPipelines({device,shader,format:HDR,samples:MSAA}),
      requestTownsfolkPipelines({device,shader}),
      requestUnderwaterPipeline({device,shader,format:HDR,samples:MSAA,cameraProbe:true,surfaceWaves:true,shadows:true,skipAir:true}),
      requestHullFloodPipelines({device,shader,format:HDR,samples:MSAA}),
      computePipe(HULL_CONTACT_QUERY,'underside incident sea contact'),
      ...(fleetSpecs.some(spec=>getShipParts(spec.modelId).equipment.anchor!==null)?[requestAnchorSplashPipeline({device,shader,format:HDR,samples:MSAA})]:[]),
    ]:[]),
  ];
  for(const p of startupPrograms)p.catch(()=>{});

  // The open sea has no coastal wave code at all. Land brings its own pipeline with it.
  const oceanPipelines=coast=>{
    const label='ocean';
    const modulePromise=shader(withCachedOceanLighting(withFleetHullCount(createOpticalOcean(coast?COASTAL_WATER:'',OCEAN_DEPTH,true,true,true),fleetCount)),coast?'coastal ocean':'open ocean');
    const vertex=module=>({module,entryPoint:'vs',buffers:[{arrayStride:16,stepMode:'instance',attributes:[{shaderLocation:0,offset:0,format:'float32x4'}]}]});
    return Promise.all([
      modulePromise.then(module=>device.createRenderPipelineAsync({
        label,layout:'auto',vertex:vertex(module),
        fragment:{module,entryPoint:'fs',targets:[{format:HDR}]},
        primitive:{topology:'triangle-list',cullMode:'none'},
        depthStencil:{format:'depth32float',depthWriteEnabled:!OCEAN_DEPTH,depthCompare:OCEAN_DEPTH?'equal':'greater'},
        multisample:{count:MSAA},
      })),
      OCEAN_DEPTH?modulePromise.then(module=>device.createRenderPipelineAsync({
        label:label+' visibility',layout:'auto',vertex:vertex(module),
        fragment:{module,entryPoint:'depthOnly',targets:[{format:HDR,writeMask:0}]},
        primitive:{topology:'triangle-list',cullMode:'none'},
        depthStencil:{format:'depth32float',depthWriteEnabled:true,depthCompare:'greater'},
        multisample:{count:MSAA},
      })):null,
    ]);
  };
  const startsCoastal = Boolean(LAND_STAGE);
  let openOceanPromise=(isWebKit&&startsCoastal)?null:oceanPipelines(false);
  let coastalOceanPromise=(isWebKit&&!startsCoastal)?null:oceanPipelines(true);
  openOceanPromise?.catch(()=>{});
  coastalOceanPromise?.catch(()=>{});
  const createMediumDownPipe = () => shader(createUnderwaterPost(BLOOM_DOWN, 'bloom'), 'medium bloom source').then(mediumDownMod => device.createRenderPipelineAsync({
    label: 'medium bloom source', layout: 'auto',
    vertex: { module: mediumDownMod, entryPoint: 'vs' }, fragment: { module: mediumDownMod, entryPoint: 'fs', targets: [{ format: HDR }] },
  }));
  const createMediumCompPipe = () => shader(createUnderwaterPost(COMPOSITE, 'composite'), 'medium composite source').then(mediumCompMod => device.createRenderPipelineAsync({
    label: 'medium composite source', layout: 'auto',
    vertex: { module: mediumCompMod, entryPoint: 'vs' }, fragment: { module: mediumCompMod, entryPoint: 'fs', targets: [{ format: swapFormat }] },
  }));
  const renderPipesPromise = Promise.all([
    shader(SKY_BG, 'sky').then(skyMod => device.createRenderPipelineAsync({
      label: 'sky', layout: 'auto',
      vertex: { module: skyMod, entryPoint: 'vs' },
      fragment: { module: skyMod, entryPoint: 'fs', targets: [{ format: HDR }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'equal' },
      multisample: { count: MSAA },
    })),
    shader(BLOOM_DOWN, 'bloom down').then(downMod => device.createRenderPipelineAsync({
      label: 'bloom down', layout: 'auto',
      vertex: { module: downMod, entryPoint: 'vs' },
      fragment: { module: downMod, entryPoint: 'fs', targets: [{ format: HDR }] },
    })),
    shader(BLOOM_UP, 'bloom up').then(upMod => device.createRenderPipelineAsync({
      label: 'bloom up', layout: 'auto',
      vertex: { module: upMod, entryPoint: 'vs' },
      fragment: {
        module: upMod, entryPoint: 'fs', constants: { bloomFoldTent: qs.get('bloomFilter') !== 'reference' },
        targets: [{ format: HDR, blend: { color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } } }],
      },
    })),
    shader(COMPOSITE, 'composite').then(compMod => device.createRenderPipelineAsync({
      label: 'composite', layout: 'auto',
      vertex: { module: compMod, entryPoint: 'vs' },
      fragment: { module: compMod, entryPoint: 'fs', targets: [{ format: swapFormat }] },
    })),
    isWebKit ? Promise.resolve(null) : createMediumDownPipe(),
    isWebKit ? Promise.resolve(null) : createMediumCompPipe(),
  ]);
  renderPipesPromise.catch(() => {});

  const [initPipe, rowsPipe, colsPipe, simMipPipe, foamGenPipe, rgba8MipPipe,
    transPipe, msPipe, skyViewPipe, envPipe, cubeMipPipe, foamUpdPipe, arr16MipPipe, sunVisPipe,
    celestial, oceanLightingPipe] = await Promise.all([
    computePipe(SIM_INIT, 'sim init'),
    computePipe(FFT_ROWS, 'fft rows'),
    computePipe(FFT_COLS, 'fft cols'),
    computePipe(SIM_MIPS, 'sim mips'),
    computePipe(FOAM_TEX, 'foam tex'),
    rgba8MipPipePromise,
    computePipe(TRANS_LUT, 'transmittance'),
    computePipe(MS_LUT, 'multiscatter'),
    computePipe(SKYVIEW_LUT, 'skyview'),
    computePipe(ENV_CUBE, 'env cube'),
    computePipe(CUBE_MIPS, 'cube mips'),
    computePipe(createSceneFoamUpdate(FOAM_WORLD_RES), 'foam update'),
    computePipe(ARRAY16_MIPS, 'array16 mips'),
    computePipe(SUN_VIS, 'sun visibility'),
    createCelestialRenderer({ device, shader, frameUBO, clock: astronomy, sampler: sampClamp, format: 'rgba16float', samples: 4, isMobile }),
    computePipe(OCEAN_LIGHTING, 'ocean frame lighting'),
  ]);

  const bg = (pipe, entries, label) => device.createBindGroup({
    label, layout: pipe.getBindGroupLayout(0),
    entries: entries.map((r, i) => ({ binding: i, resource: r })).filter(entry=>entry.resource!==null),
  });
  const bgInit = bg(initPipe, [{ buffer: simUBO }, { buffer: h0Buf }], 'init');
  const bgRows = bg(rowsPipe, [{ buffer: simUBO }, { buffer: h0Buf }, { buffer: tmpA }, { buffer: tmpB }], 'rows');
  const bgCols = bg(colsPipe, [{ buffer: tmpA }, { buffer: tmpB },
    lvl(dispTex, 0), lvl(derivTex, 0), lvl(momTex, 0)], 'cols');
  const bgSimMips = [];
  for (let m = 1; m < SIM_MIP_COUNT; m++) {
    bgSimMips.push(bg(simMipPipe, [lvl(dispTex, m - 1), lvl(derivTex, m - 1), lvl(momTex, m - 1),
      lvl(dispTex, m), lvl(derivTex, m), lvl(momTex, m)], 'simmip' + m));
  }

  {
    const enc = device.createCommandEncoder();
    const cp = enc.beginComputePass();
    cp.setPipeline(foamGenPipe);
    cp.setBindGroup(0, bg(foamGenPipe, [lvl(foamTex, 0, '2d')]));
    cp.dispatchWorkgroups(FOAM_SIZE / 8, FOAM_SIZE / 8);
    cp.setPipeline(rgba8MipPipe);
    for (let m = 1; m < FOAM_MIPS; m++) {
      const s = FOAM_SIZE >> m;
      cp.setBindGroup(0, bg(rgba8MipPipe, [lvl(foamTex, m - 1, '2d'), lvl(foamTex, m, '2d')]));
      cp.dispatchWorkgroups(Math.ceil(s / 8), Math.ceil(s / 8));
    }
    cp.end();
    device.queue.submit([enc.finish()]);
  }

  const bgFoamMips = [0, 1].map((i) => {
    const out = [];
    for (let m = 1; m < FOAMW_MIPS; m++) out.push(bg(arr16MipPipe, [lvl(foamW[i], m - 1), lvl(foamW[i], m)]));
    return out;
  });

  const bgTrans = bg(transPipe, [{ buffer: atmoUBO }, transView], 'trans');
  const bgMS = bg(msPipe, [{ buffer: atmoUBO }, transView, sampClamp, msView], 'ms');
  const bgSkyView = bg(skyViewPipe, [{ buffer: frameUBO }, transView, msView, sampClamp, skyView], 'skyview');
  const bgEnv = bg(envPipe, [{ buffer: frameUBO }, transView, skyView, sampClamp, lvl(envTex, 0), { buffer: sunVisBuf },celestial.view], 'env');
  const bgSunVis = device.createBindGroup({ label:'sunvis', layout:sunVisPipe.getBindGroupLayout(0), entries:[
    { binding:0, resource:{ buffer:frameUBO } }, { binding:4, resource:{ buffer:sunVisBuf } },
  ] });
  const bgCubeMips = [];
  for (let m = 1; m < ENV_MIPS; m++) bgCubeMips.push(bg(cubeMipPipe, [lvl(envTex, m - 1), lvl(envTex, m), { buffer: frameUBO }], 'cubemip' + m));
  const bgOceanLighting=bg(oceanLightingPipe,[{buffer:frameUBO},transView,sampClamp,envCubeView,{buffer:sunVisBuf}]);

  // --------------------------------------------------------------------------------------
  // Render pipelines
  // --------------------------------------------------------------------------------------
  const initialOceanPromise=(isWebKit&&startsCoastal)?coastalOceanPromise:openOceanPromise;
  const [[oceanPipe,oceanDepthPipe],[skyPipe,downPipe,upPipe,compPipe,initMediumDownPipe,initMediumCompPipe]]=await Promise.all([initialOceanPromise,renderPipesPromise]);
  let mediumDownPipe=initMediumDownPipe,mediumCompPipe=initMediumCompPipe;

  window.oceanStartup?.stage('ship-crew','Building the ships and loading their crew…');
  const [waterFilterMip0Pipe, waterFilterPipe, surfaceWaves, shallowWater, waterOptics] = await Promise.all([
    waterFilterMip0PipePromise,
    waterFilterPipePromise,
    surfaceWavesPromise,
    shallowWaterPromise,
    waterOpticsPromise,
  ]);
  surfaceWaves.attachShallowWater(shallowWater);
  window.oceanShallowWater = shallowWater;
  let lastSweWorldKey = '';
  const rowingSurfaceEvents=createRowingSurfaceEvents(surfaceWaves);
  const shipAssets=createShipAssetCache(),renderAssets=new Map();
  const seaShadows=await seaShadowsPromise;
  async function shipRenderAsset(modelId){
    if(renderAssets.has(modelId))return renderAssets.get(modelId);
    const asset=shipAssets.get(modelId),gpuPose=asset.gpuPose;
    if(gpuPose!==true||typeof asset.pose==='function')throw Error('Ship rendering cannot bypass shared WebGPU deformation');
    fleetModelCode(asset.model); // A future model needs an explicit hull backend.
    // Her body on the ship continuum (assets/ships/continuum/player-<model>), checked against her as built here.
    const [programs,body]=await Promise.all([vesselProgramsPromise,loadVesselContinuumBody(device,asset)]);
    const result={asset,gpuPose,programs,body,poseAssets:null};
    renderAssets.set(modelId,result);return result;
  }
  const uniqueShipAssetsPromise=Promise.all([...new Set(fleetSpecs.map(s=>s.modelId))].map(shipRenderAsset));
  uniqueShipAssetsPromise.catch(()=>{});
  const oakTex = await oakTexPromise;
  await uniqueShipAssetsPromise;
  const vessels=[];let sharedCrew=null,crewError='';
  for(const [index,spec]of fleetSpecs.entries()){
    const render=await shipRenderAsset(spec.modelId),asset=render.asset,mesh=new Float32Array(asset.vertices);
    const vertexBuffer=mkBuf(mesh.byteLength,GU.VERTEX|GU.COPY_DST|(render.gpuPose?GU.STORAGE:0),spec.id+' geometry');
    device.queue.writeBuffer(vertexBuffer,0,mesh);
    const hullUBO=mkBuf(HULL_UNIFORM_BYTES,GU.UNIFORM|GU.COPY_DST,spec.id+' hull'),hullData=new Float32Array(HULL_UNIFORM_BYTES/4);
    const holesUBO=mkBuf(HULL_DAMAGE_UNIFORM_BYTES,GU.UNIFORM|GU.COPY_DST,spec.id+' hull damage');
    const recoilMap=createGunRecoilMap(asset);
    const interactionPromise=isWebKit?null:createWaterInteraction({device,frameUBO,hullUBO,seaView:fullArr(dispTex),seaSampler:samplerSim,envView:envCubeView,transView,skyView,sunVis:sunVisBuf,shader,computePipe,surfaceWaves,wakeTargets:wakePool.layer(index)});
    const rowingWaterPromise=Object.hasOwn(ROWING_DESIGNS,spec.modelId)?createRowingWaterProbe({device,frameUBO,seaView:fullArr(dispTex),seaSampler:samplerSim,computePipe,modelId:spec.modelId,surfaceWaves}):null;
    interactionPromise?.catch(()=>{});rowingWaterPromise?.catch(()=>{});
    const pose=await createVesselPose({device,computePipe,sourceBuffer:vertexBuffer,mesh,pristineMesh:asset.vertices,vertexCount:mesh.length/9,hullUBO,shared:render.poseAssets,rigData:asset.rigGPUData??null,recoilMap,partAssembly:asset.partAssembly??null,fracture:asset.fracture??null,detail:asset.detail??null});
    if(pose)render.poseAssets=pose.assets;
    const wetnessPromise=createSurfaceWetness({device,mesh:asset.vertices,hullUBO,frameUBO,computePipe,crewCount:Object.keys(asset.model.crewStations).length+Object.keys(asset.model.supplementalCrewStations??{}).length,posed:pose});
    const shadowsPromise=wetnessPromise.then(wetness=>createVesselShadows({device,hullUBO,mesh:asset.vertices,meshIndices:asset.indices,resolution:sceneShadows.resolution,wetness,targets:sceneShadows.layer(index)}));
    const [wetness,shadows,interaction,rowingWater]=await Promise.all([
      wetnessPromise,
      shadowsPromise,
      interactionPromise,
      rowingWaterPromise,
    ]);
    const requestedRegionId=String(qs.get('region')||'').toLowerCase();
    const requestedYearNum=qs.has('year')?Number(qs.get('year')):NaN;
    const shipCrewCulture=qs.get('crewCulture')||((requestedRegionId==='giza-nile'||(Number.isFinite(requestedYearNum)&&requestedYearNum<0&&/giza|nile|egypt/.test(requestedRegionId)))?'ancient-egypt':null);
    let crew=null;
    try{crew=await createCrew({waterOptics,device,frameUBO,hullUBO,transView,skyView,sampClamp,envCubeView,sunVisBuf,shadows,wetness,shader,format:HDR,samples:MSAA,shared:sharedCrew,modelId:asset.model.id,crewCulture:shipCrewCulture});sharedCrew??=crew.assets;}
    // People are drawn through the continuum alone, so a body not baked leaves the company unseen, and says so.
    catch(error){if(index===0)crewError=error?.missing?'Crew bodies not baked':'Crew unavailable';console.error(spec.id+' crew initialization:',error);}
    interaction?.setShadows(shadows);
    // She is drawn, shadowed and seen from under the water through her own scene of the one continuum
    // (js/vessel-continuum.js), which reads her posed vertices and her own copy of the assembly. Its buffers are named
    // for her model and row ('<model> vessel <id> continuum draws'), so a frame's indirect draws say which ship they are.
    const continuum=createVesselContinuum({device,programs:render.programs,body:render.body,asset,pose,frame:frameUBO,shadows,
      holesUBO,vertexBuffer,identity:index+1,samples:MSAA,label:`${asset.model.id} vessel ${spec.id}`});
    shadows.castWith((pass,cloth)=>continuum.cast(pass,cloth));
    vessels.push({...spec,boat:null,asset,render,hullUBO,holesUBO,hullData,mesh,vertexBuffer,pose,wetness,wetnessConnected:false,shadows,crew,interaction,
      rowingWater,continuum,ownGroups:new Map(),recoilMap});
  }
  // Holed, scarred or broken: her record is flagged DAMAGED, so the cut draws her clusters alone and her material masks
  // what shot has taken away (js/vessel-continuum.js).
  const hullBelongsDamaged=v=>Boolean(v.pose?.scarred||v.boat.damage?.holes?.length||v.boat.damage?.craters?.length);
  // A vessel's own resources (group 0: her hull program's, her damage record, the neural material bank, her assembly)
  // and lighting (group 1) for her continuum's view, made once a resize.
  const vesselGroupEntries=v=>[...v.hullResources,{buffer:v.holesUBO},{buffer:neuralPbr.latentBuffer},{buffer:neuralPbr.weightBuffer},{buffer:v.vertexBuffer}];
  const vesselFarGroupEntries=v=>[v.hullResources[0],v.hullResources[1],v.hullResources[2],v.hullResources[3],null,v.hullResources[5]];
  function vesselOwnGroups(v,pipeline,far=false){
    let made=v.ownGroups.get(pipeline);
    if(!made){made=[bg(pipeline,far?vesselFarGroupEntries(v):vesselGroupEntries(v),v.id+(far?' vessel far':' vessel')),v.shadows.bind(pipeline)];v.ownGroups.set(pipeline,made);}
    return made;
  }
  // The same entries for her continuum's water capture (js/water-optics.js), omitting Neural PBR (bindings 16-17).
  const vesselCaptureEntries=v=>vesselGroupEntries(v).map((resource,binding)=>({binding,resource})).filter(e=>e.binding!==16&&e.binding!==17);
  const playerVessel=vessels[0],shipAsset=playerVessel.asset,hullUBO=playerVessel.hullUBO,crew=playerVessel.crew,shadows=playerVessel.shadows;
  const getEncounterVessel=()=>vessels.find(v=>v.isEncounterSlot)??vessels[1]??null;
  let interaction=playerVessel.interaction;
  const wakeSampler=interaction?interaction.sampler:device.createSampler({minFilter:'linear',magFilter:'linear',mipmapFilter:'linear'});
  const deckPlaceholderTex=isWebKit?device.createTexture({label:'deck water placeholder',size:[1,1],format:'rgba32float',usage:TU.TEXTURE_BINDING}):null;
  const deckPlaceholderView=deckPlaceholderTex?deckPlaceholderTex.createView():null;
  let fortSoldiers=null,mateSoldiers=null,townsfolk=null,boardArmies=null;
  window.oceanTownsfolk=null;
  window.oceanArmies=null;
  const props=createProps({device,frameUBO,transView,skyView,sampClamp,envCubeView,sunVisBuf,shadows:landShadows,playerShadows:shadows,shader,format:HDR,samples:MSAA,waterOptics,isMobile});
  window.oceanProps=props;
  // Batched WebGPU 65-segment, 104-DOF, 803-muscle live musculoskeletal runtime (streams body-male.json + packed skills in background).
  const musculoRuntime=getHumanMusculoRuntime(device,shader,createCrewSolver(device,shader));
  setGlobalMusculoRuntime(musculoRuntime);
  // Launch shore garrison, shore party (mate + captain), townsfolk, and standing armies concurrently in the background so they don't
  // stall Frame 0 serially while their 34 MiB soldier/villager atlases stream in.
  const launchShoreFolk=()=>sharedCrew?Promise.all([
    createFortSoldiers({device,frameUBO,transView,skyView,sampClamp,envCubeView,sunVisBuf,shadows:landShadows,shader,format:HDR,samples:MSAA,shared:sharedCrew,waterOptics})
      .then(r=>{fortSoldiers=r;}).catch(error=>{console.error('Fort garrison initialization:',error);}),
    createFortSoldiers({device,frameUBO,transView,skyView,sampClamp,envCubeView,sunVisBuf,shadows:landShadows,shader,format:HDR,samples:MSAA,shared:sharedCrew,waterOptics,most:2})
      .then(r=>{mateSoldiers=r;}).catch(error=>{console.error('The first mate\'s figure:',error);}),
    createTownsfolk({device,frameUBO,transView,skyView,sampClamp,envCubeView,sunVisBuf,shadows:landShadows,shader,format:HDR,samples:MSAA,shared:sharedCrew,props,waterOptics,isMobile})
      .then(r=>{townsfolk=r;window.oceanTownsfolk=r;}).catch(error=>{console.error('Townsfolk initialization:',error);}),
    ...(isIOS?[]:[createBoardArmies({device,frameUBO,transView,skyView,sampClamp,envCubeView,sunVisBuf,shadows:landShadows,shader,format:HDR,samples:MSAA,shared:sharedCrew,waterOptics})
      .then(r=>{boardArmies=r;window.oceanArmies=r;}).catch(error=>{console.error('Board armies initialization:',error);})]),
  ]):Promise.resolve();
  let resolveShoreFolkReady=null,shoreFolkDeferredPromise=null,shoreFolkStarted=false;
  const ensureShoreFolkForLand=()=>{
    if(shoreFolkStarted)return shoreFolkDeferredPromise??Promise.resolve();
    shoreFolkStarted=true;
    shoreFolkDeferredPromise=launchShoreFolk().finally(()=>resolveShoreFolkReady?.());
    return shoreFolkDeferredPromise;
  };
  const shoreFolkReadyPromise=(isWebKit||!LAND_STAGE)
    ?new Promise(resolve=>{resolveShoreFolkReady=resolve;if(!LAND_STAGE)resolve();})
    :ensureShoreFolkForLand();
  const ensureShoreFolkDeferred=()=>terrain?ensureShoreFolkForLand():Promise.resolve();
  const spindriftPromise=isWebKit?null:createSpindrift({device,frameUBO,hullUBO,seaView:fullArr(dispTex),derivView:fullArr(derivTex),seaSampler:samplerSim,envView:envCubeView,transView,sunVis:sunVisBuf,shader,computePipe,shadows});
  const weatherRendererPromise=isWebKit?null:createWeatherRenderer({device,frameUBO,hullUBO,transView,skyView,sampler:sampClamp,shader,format:HDR,samples:MSAA});
  const hullContactProbePromise=isWebKit?null:createHullContactProbe({device,frameUBO,hullUBO,seaView:fullArr(dispTex),seaSampler:samplerSim,computePipe,modelId:shipAsset.model.id});
  // Her anchor's iron and rode are her own (js/vessel-detail.js); this is the splash it throws up when let go.
  const noAnchorSplash=Object.freeze({update(){},draw(){}});
  for(const v of vessels)v.anchorSplash=noAnchorSplash;
  const anchorsPromise=isWebKit?null:Promise.all(vessels.map(async v=>{v.anchorSplash=getShipParts(v.modelId).equipment.anchor===null?noAnchorSplash:await createAnchorSplashRenderer({device,frameUBO,transView,skyView,sampler:sampClamp,envCubeView,sunVisBuf,shadows:sceneShadows,shader,format:HDR,samples:MSAA});}));
  for(const p of [spindriftPromise,weatherRendererPromise,hullContactProbePromise,anchorsPromise,shoreFolkReadyPromise])p?.catch(()=>{});
  let spindrift=isWebKit?null:await spindriftPromise;
  const tryConnectWetness=v=>{
    if(!v.wetnessConnected&&v.interaction&&spindrift){
      v.wetness.connect(v.interaction,spindrift,fullArr(dispTex),samplerSim);
      v.wetnessConnected=true;
    }
  };
  if(!isWebKit)for(const v of vessels)tryConnectWetness(v);
  const wakeIndices=[0,1,2,3],wakeIndex=()=>wakePool.current+2*surfaceWaves.current;
  const bgFoamUpd=[0,1].map(i=>wakeIndices.map(w=>bg(foamUpdPipe,[{buffer:foamUBO},lvl(foamW[1-i],0),lvl(foamW[i],0),
    fullArr(dispTex),fullArr(derivTex),samplerSim,samplerSim,{buffer:wakePool.uniform},wakePool.views[w&1],wakeSampler,
    null,null,{buffer:surfaceWaves.uniform},surfaceWaves.views[w>>1]],'foamupd'+i)));
  const clouds = await cloudsPromise;
  clouds.setSkyPipeline(skyPipe);
  const bgEnvClouds = clouds.bindVolume(envPipe);
  const bgSunClouds = clouds.bindVolume(sunVisPipe,true);
  const volumetricShaftsPromise = isWebKit ? null : createVolumetricShafts({ device, frameUBO, transView, skyView, sampler: sampClamp, clouds, landShadows, shader, computePipe, format: HDR, samples: MSAA });
  volumetricShaftsPromise?.catch(() => {});
  const oceanResources=(i,w)=>[{buffer:frameUBO},transView,skyView,sampClamp,
    fullArr(dispTex),fullArr(derivTex),fullArr(momTex),foamTex.createView(),envCubeView,sampRepeat,
    fullArr(foamW[i]),{buffer:sunVisBuf},{buffer:fleetHullUBO},{buffer:wakePool.uniform},wakePool.views[w&1],wakeSampler,
    null,null,{buffer:surfaceWaves.uniform},surfaceWaves.views[w>>1],{buffer:clouds.uniform},{buffer:clouds.shadowGrid}];
  // Automatic layouts tie bind groups to one pipeline, so each variant of the ocean keeps its own.
  const oceanVariant=([pipe,depthPipe])=>({pipe,depthPipe,shadows:sceneShadows.bindSea(pipe,seaShadows.view,landShadows),optics:null,opticsSub:null,
    groups:[0,1].map(i=>wakeIndices.map(w=>device.createBindGroup({label:'ocean'+i,layout:pipe.getBindGroupLayout(0),
      entries:oceanResources(i,w).map((resource,binding)=>({binding,resource})).filter(e=>e.resource!==null&&(!OCEAN_DEPTH||e.binding!==12))}))),
    depthGroups:OCEAN_DEPTH?wakeIndices.map(w=>device.createBindGroup({label:'ocean visibility',layout:depthPipe.getBindGroupLayout(0),
      entries:oceanResources(0,w).map((resource,binding)=>({binding,resource})).filter(e=>e.resource!==null&&[0,4,9,12,13,14,15,18,19].includes(e.binding))})):[]});
  let openOcean=(isWebKit&&startsCoastal)?null:oceanVariant([oceanPipe,oceanDepthPipe]);
  let coastalOcean=(isWebKit&&startsCoastal)?oceanVariant([oceanPipe,oceanDepthPipe]):null;
  const ensureOpenOcean=()=>{
    if(!openOceanPromise){
      openOceanPromise=oceanPipelines(false).then(pipes=>{
        if(!gpuDeviceLost)openOcean??=oceanVariant(pipes);
        return pipes;
      });
      openOceanPromise.catch(()=>{});
    }
    return openOceanPromise;
  };
  const ensureCoastalOcean=()=>{
    if(!coastalOceanPromise){
      coastalOceanPromise=oceanPipelines(true).then(pipes=>{
        if(!gpuDeviceLost)coastalOcean??=oceanVariant(pipes);
        return pipes;
      });
      coastalOceanPromise.catch(()=>{});
    }
    return coastalOceanPromise;
  };
  const bgSky=bg(skyPipe,[{buffer:frameUBO},transView,skyView,sampClamp,{buffer:sunVisBuf},celestial.view],'sky');
  window.oceanStartup?.stage('weather-wildlife','Preparing weather, scenery and wildlife…');
  const weather=createWeatherState(),cloudFieldSettings={};
  // The sky settings an address or the weather controls may set; any of them set by hand stops the sky following the world.
  const WORLD_SKY_KEYS=['clouds','rain','thunder','haze','cloudBase','cloudDepth','cloudDensity','cloudAnvil','cirrus','altocumulus','frontKind','frontStrength','front','preset','precipitation','weather'];
  const WORLD_SKY_BOARD_REACH_M=12000,WORLD_SKY_LOADING_S=25,WORLD_SKY_FRONT_S=8;
  let skyByHand=WORLD_SKY_KEYS.some(k=>qs.has(k)),worldSkyHeld=false;
  const skyByHandWatchers=[],setSkyByHand=v=>{if(skyByHand===v)return;skyByHand=v;for(const f of skyByHandWatchers)f();};
  const createDeferredDolphins=loadFn=>{
    let real=null,loading=null,enabled=true,onSurfaceEvent=null,pendingTrigger=null;
    const load=()=>{
      if(real)return Promise.resolve(real);
      if(!loading){
        loading=Promise.resolve().then(loadFn).then(r=>{
          if(gpuDeviceLost||!r)return null;
          real=r;
          if(onSurfaceEvent)real.state.onSurfaceEvent=onSurfaceEvent;
          real.state.enabled=enabled;
          if(pendingTrigger){
            const {boat:b,opts}=pendingTrigger;
            pendingTrigger=null;
            real.state.trigger(b,opts);
          }
          return real;
        }).catch(err=>{
          loading=null;
          console.error('Deferred dolphins init failed:',err);
          return null;
        });
      }
      return loading;
    };
    const state={
      get active(){return real?real.state.active:false;},
      get count(){return real?real.state.count:0;},
      get age(){return real?real.state.age:0;},
      get event(){return real?real.state.event:null;},
      get animals(){return real?real.state.animals:[];},
      get enabled(){return real?real.state.enabled:enabled;},
      set enabled(v){enabled=Boolean(v);if(real)real.state.enabled=enabled;},
      get onSurfaceEvent(){return real?real.state.onSurfaceEvent:onSurfaceEvent;},
      set onSurfaceEvent(fn){onSurfaceEvent=fn;if(real)real.state.onSurfaceEvent=fn;},
      trigger(b,opts){
        if(real)return real.state.trigger(b,opts);
        pendingTrigger={boat:b,opts};
        load();
        return false;
      },
      clear(){pendingTrigger=null;real?.state.clear();},
      shift(dx,dz){real?.state.shift?.(dx,dz);},
    };
    return {
      state,load,
      update(dt,b,settings,terr,vs){real?.update(dt,b,settings,terr,vs);},
      encode(pass){real?.encode(pass);},
      draw(pass){real?.draw(pass);},
      drawSubmerged(pass,above=false){real?.drawSubmerged(pass,above);},
      drawShadow(pass){real?.drawShadow(pass);},
      continuumDraws(){return real?.continuumDraws()??[];},
    };
  };
  let terrain,weatherRenderer=null,dolphins=null,gunEffects=null,gunSea=null,gunportSafety=null,hullContactProbe=null,probePipe,coastalProbePipe,volumetricShafts=null;
  if(isWebKit){
    [terrain,probePipe,coastalProbePipe]=await Promise.all([terrainPromise,probePipePromise,coastalProbePipePromise]);
    dolphins=createDeferredDolphins(()=>createDolphins({waterOptics,surfaceWaves,device,frameUBO,transView,skyView,sampler:sampClamp,envView:envCubeView,sunVis:sunVisBuf,seaView:fullArr(dispTex),seaSampler:samplerSim,shadows:landShadows,shader,format:HDR,samples:MSAA}));
  }else{
    [terrain,weatherRenderer,,dolphins,gunEffects,gunSea,gunportSafety,hullContactProbe,probePipe,coastalProbePipe,volumetricShafts]=await Promise.all([
      terrainPromise,
      weatherRendererPromise,
      anchorsPromise,
      dolphinsPromise,
      gunEffectsPromise,
      gunSeaPromise,
      gunportSafetyPromise,
      hullContactProbePromise,
      probePipePromise,
      coastalProbePipePromise,
      volumetricShaftsPromise,
    ]);
  }
  if(terrain?.nearResources&&clouds)props.attachCardLighting(terrain.nearResources,clouds);
  if(oceanBridge.waterCopyView)terrain?.setSSRResources?.(oceanBridge.waterCopyView,oceanBridge.hiZUniform);
  let deferredInteractionsP=null,deferredSpindriftP=null,deferredWeatherP=null,deferredHullContactP=null,deferredAnchorsP=null,deferredShaftsP=null,deferredGunEffectsP=null,deferredGunSeaP=null,deferredGunportSafetyP=null;
  const ensureInteractionsDeferred=()=>{
    if(!isWebKit||vessels.every(v=>v.interaction))return Promise.resolve();
    if(!deferredInteractionsP){
      deferredInteractionsP=Promise.all(vessels.map((v,index)=>v.interaction?Promise.resolve(v.interaction):createWaterInteraction({
        device,frameUBO,hullUBO:v.hullUBO,seaView:fullArr(dispTex),seaSampler:samplerSim,envView:envCubeView,transView,skyView,sunVis:sunVisBuf,shader,computePipe,surfaceWaves,wakeTargets:wakePool.layer(index),
      }).then(made=>{
        if(gpuDeviceLost)return null;
        v.interaction=made;
        if(v===playerVessel)interaction=made;
        made.setShadows(v.shadows);
        if(v.hullResources){v.hullResources[12]=made.deck.view;v.ownGroups=new Map();}
        tryConnectWetness(v);
        return made;
      }))).catch(err=>{deferredInteractionsP=null;console.error('Deferred water interaction init failed:',err);});
    }
    return deferredInteractionsP;
  };
  const ensureSpindriftDeferred=()=>{
    if(spindrift)return Promise.resolve(spindrift);
    if(!deferredSpindriftP){
      deferredSpindriftP=createSpindrift({device,frameUBO,hullUBO,seaView:fullArr(dispTex),derivView:fullArr(derivTex),seaSampler:samplerSim,envView:envCubeView,transView,sunVis:sunVisBuf,shader,computePipe,shadows}).then(made=>{
        if(gpuDeviceLost)return null;
        spindrift=made;
        for(const v of vessels)tryConnectWetness(v);
        return made;
      }).catch(err=>{deferredSpindriftP=null;console.error('Deferred spindrift init failed:',err);});
    }
    return deferredSpindriftP;
  };
  const ensureWeatherDeferred=()=>{
    if(weatherRenderer)return Promise.resolve(weatherRenderer);
    if(!deferredWeatherP){
      deferredWeatherP=createWeatherRenderer({device,frameUBO,hullUBO,transView,skyView,sampler:sampClamp,shader,format:HDR,samples:MSAA}).then(made=>{
        if(gpuDeviceLost)return null;
        weatherRenderer=made;
        return made;
      }).catch(err=>{deferredWeatherP=null;console.error('Deferred weather renderer init failed:',err);});
    }
    return deferredWeatherP;
  };
  const ensureHullContactDeferred=()=>{
    if(hullContactProbe)return Promise.resolve(hullContactProbe);
    if(!deferredHullContactP){
      deferredHullContactP=createHullContactProbe({device,frameUBO,hullUBO,seaView:fullArr(dispTex),seaSampler:samplerSim,computePipe,modelId:shipAsset.model.id}).then(made=>{
        if(gpuDeviceLost)return null;
        hullContactProbe=made;
        return made;
      }).catch(err=>{deferredHullContactP=null;console.error('Deferred hull contact probe init failed:',err);});
    }
    return deferredHullContactP;
  };
  const ensureAnchorsDeferred=()=>{
    if(!isWebKit)return Promise.resolve();
    if(!deferredAnchorsP){
      deferredAnchorsP=Promise.all(vessels.map(async v=>{
        if(getShipParts(v.modelId).equipment.anchor===null||v.anchorSplash!==noAnchorSplash)return;
        const made=await createAnchorSplashRenderer({device,frameUBO,transView,skyView,sampler:sampClamp,envCubeView,sunVisBuf,shadows:sceneShadows,shader,format:HDR,samples:MSAA});
        if(!gpuDeviceLost)v.anchorSplash=made;
      })).catch(err=>{deferredAnchorsP=null;console.error('Deferred anchor splash init failed:',err);});
    }
    return deferredAnchorsP;
  };
  const ensureVolumetricShaftsDeferred=()=>{
    if(volumetricShafts)return Promise.resolve(volumetricShafts);
    if(!deferredShaftsP){
      deferredShaftsP=createVolumetricShafts({device,frameUBO,transView,skyView,sampler:sampClamp,clouds,landShadows,shader,computePipe,format:HDR,samples:MSAA}).then(made=>{
        if(gpuDeviceLost)return null;
        volumetricShafts=made;
        return made;
      }).catch(err=>{deferredShaftsP=null;console.error('Deferred sun shafts init failed:',err);});
    }
    return deferredShaftsP;
  };
  const ensureGunSeaDeferred=()=>{
    if(gunSea)return Promise.resolve(gunSea);
    if(!deferredGunSeaP){
      deferredGunSeaP=createGunnerySeaProbe({surfaceWaves,device,frameUBO,seaView:fullArr(dispTex),seaSampler:samplerSim,shader,computePipe}).then(made=>{
        if(gpuDeviceLost)return null;
        gunSea=made;
        return made;
      }).catch(err=>{deferredGunSeaP=null;console.error('Deferred gunnery sea probe init failed:',err);});
    }
    return deferredGunSeaP;
  };
  const ensureGunportSafetyDeferred=()=>{
    if(gunportSafety)return Promise.resolve(gunportSafety);
    if(!deferredGunportSafetyP){
      deferredGunportSafetyP=createGunportSafety({surfaceWaves,device,frameUBO,seaView:fullArr(dispTex),seaSampler:samplerSim,computePipe,maxAge:1.5,maxTravel:6.0}).then(made=>{
        if(gpuDeviceLost)return null;
        gunportSafety=made;
        return made;
      }).catch(err=>{deferredGunportSafetyP=null;console.error('Deferred gunport safety init failed:',err);});
    }
    return deferredGunportSafetyP;
  };
  const ensureGunneryEffectsDeferred=()=>{
    if(gunEffects)return Promise.resolve(gunEffects);
    if(!deferredGunEffectsP){
      deferredGunEffectsP=createGunneryEffects({surfaceWaves,hulls:fleetHullUBO,hullCount:fleetCount,device,frameUBO,transView,skyView,sampler:sampClamp,envView:envCubeView,sunVis:sunVisBuf,seaView:fullArr(dispTex),seaSampler:samplerSim,shader,format:HDR,samples:MSAA,depthSamples:MSAA}).then(made=>{
        if(gpuDeviceLost)return null;
        made.shot=props.shot;
        gunEffects=made;
        return made;
      }).catch(err=>{deferredGunEffectsP=null;console.error('Deferred gunnery effects init failed:',err);});
    }
    return deferredGunEffectsP;
  };
  const ensureGunneryDeferred=()=>Promise.allSettled([ensureGunSeaDeferred(),ensureGunportSafetyDeferred(),ensureGunneryEffectsDeferred()]);
  // Every ball in the air is placed in the prop continuum, and drawn there.
  if(gunEffects)gunEffects.shot=props.shot;
  if(terrain&&sharedCrew)terrain.setSharedCrew?.(sharedCrew);
  // Deck hands aboard the land's vessels are drawn through the people continuum, with the scene's frame and lights.
  // Buffered through setTradePeople because tradeVessels initializes asynchronously after Frame 0.
  const peopleOfTheLand=land=>{
    if(!sharedCrew||!land)return;
    const drawing={frameUBO,transView,skyView,sampClamp,envCubeView,sunVisBuf,shadows:landShadows,shared:sharedCrew};
    if(land.setTradePeople)land.setTradePeople(drawing);
    else land.tradeVessels?.setPeople?.(drawing);
  };
  peopleOfTheLand(terrain);
  if(terrain)coastalOcean??=oceanVariant(await ensureCoastalOcean());
  else if(!openOcean)openOcean=oceanVariant(await ensureOpenOcean());
  let coastalGroup=terrain?terrain.waterGroup(coastalOcean.pipe):null;
  let coastalDepthGroup=OCEAN_DEPTH&&terrain?terrain.waterGroup(coastalOcean.depthPipe):null;
  let coastalProbeGroup=terrain?terrain.waterGroup(coastalProbePipe,1):null;
  async function spawnTerrainLate({region,placement,lat,lon,name,year}={}){
    const liveYear=Number.isFinite(year)
      ?year
      :Number.isFinite(region?.year)
        ?region.year
        :Number.isFinite(voyageCtl?.voyage?.dateMs)
          ?new Date(voyageCtl.voyage.dateMs).getUTCFullYear()
          :(terrain?.region?.year??1550);
    portDamage.snapshot(terrain?.ports);
    // Land is about to be made. If it is the living board's own port, the world is kept first, so that the port come
    // back to is laid as the model has it now; a keeping that is slow in coming is not waited for (the last stands).
    const living=window.oceanBoard;
    // The key the land about to be made will be known by (js/coastal-world.js coastalRegionId), in the year it is made in.
    const nextPortKey=coastalRegionId({id:region?.id,latitude:lat??region?.latitude,longitude:lon??region?.longitude,year:resolveColonialEra(liveYear).year});
    if(!placement&&living){
      if(BOARD_KEPT&&living.state==='alive')await Promise.race([living.keep(),new Promise(resolve=>setTimeout(resolve,BOARD_KEEP_WAIT_MS))]);
      const nextBakedYear=resolveBakedBoardYear(nextPortKey,liveYear);
      const sameLivingBoard=living.port===nextPortKey&&(nextBakedYear!=null?living.year===nextBakedYear:(living.year===liveYear||(boardKeepClock()===BOARD_KEEP_CAREER&&living.year<=liveYear)));
      if(!sameLivingBoard){living.close();if(boardLife===living)boardLife=null;}
    }
    const nextTerrain=await createTerrain({
      waterOptics,oceanBridge,device,frameUBO,transView,skyView,sampler:sampClamp,envCubeView,clouds,shader,computePipe,mipPipe:rgba8MipPipe,format:HDR,samples:MSAA,
      region:{...(typeof region==='object'?region:{}),id:region?.id,name:name??region?.name,latitude:lat??region?.latitude,longitude:lon??region?.longitude,year:liveYear},
      placement,
      options:{lateSpawn:true,sharedCrew},
      portDamage,
      landShadows,
      boardKept:BOARD_KEPT?{clock:boardKeepClock(),dateMs:gameDateMs()}:null,
    });
    if(!nextTerrain)return null;
    if(terrain&&terrain!==nextTerrain)disposeTerrainLate(terrain);
    coastalOcean??=oceanVariant(await ensureCoastalOcean());
    terrain=nextTerrain;
    ensureShoreFolkForLand();
    if(terrain?.nearResources&&clouds)props?.attachCardLighting?.(terrain.nearResources,clouds);
    if(oceanBridge.waterCopyView)terrain?.setSSRResources?.(oceanBridge.waterCopyView,oceanBridge.hiZUniform);
    continuumHiZ?.reset?.();
    peopleOfTheLand(terrain);
    // A founded port made landfall at wakes its model, if none is awake yet.
    try{wakeBoard();}catch{/* not yet at the game's own start */}
    coastalGroup=terrain.waterGroup(coastalOcean.pipe);
    coastalDepthGroup=OCEAN_DEPTH?terrain.waterGroup(coastalOcean.depthPipe):null;
    coastalProbeGroup=terrain.waterGroup(coastalProbePipe,1);
    if(typeof anchorEnvironment==='object'&&anchorEnvironment)anchorEnvironment.terrain=terrain;
    seaIce?.sync?.(terrain,boat);
    setContinuumPixelError(polygons.pixelError);
    envFull=true;
    return terrain;
  }
  let updatePortCallRef=null;
  const HAIL_SHIP_COOLDOWN_MS=12*3600*1000;
  const hailedShips=new Map();
  function clearHailedShips(){hailedShips.clear();}
  function disposeTerrainLate(oldTerrain){
    if(oldTerrain&&oldTerrain!==terrain){oldTerrain.dispose?.();return;}
    clearHailedShips();
    props?.detachCardLighting?.();
    props?.clear?.();
    townsfolk?.clear?.();
    portGunnery=null;
    activePortRef=null;
    if(boardArmies){boardArmies.setArmies({armies:[]});boardArmies.update(0);}
    folkPlan.day=-1;folkPlan.at=-Infinity;folkPlan.x=NaN;folkPlan.z=NaN;folkPlan.kept.clear();folkPlan.keptFor=null;folkPlan.solids=null;
    caravanPlan.seen=null;caravanPlan.day=-1;caravanPlan.at=-Infinity;caravanPlan.roadFp='';caravanPlan.roadPort=null;caravanPlan.samplerTerrain=null;
    armyPlan.seen=null;armyPlan.day=-1;armyPlan.at=-Infinity;armyPlan.frames=0;
    herdPlan.seen=null;herdPlan.day=-1;herdPlan.at=-Infinity;herdPlan.frames=0;
    continuumHiZ?.reset?.();
    terrain?.dispose?.();
    terrain=null;
    coastalGroup=null;
    coastalDepthGroup=null;
    coastalProbeGroup=null;
    if(!openOcean)ensureOpenOcean();
    if(typeof anchorEnvironment==='object'&&anchorEnvironment)anchorEnvironment.terrain=null;
    seaIce?.sync?.(null,boat);
    envFull=true;
    updatePortCallRef?.();
  }
  const marineLife=createDeferredMarineLife({waterOptics,surfaceWaves,device,frameUBO,transView,skyView,sampler:sampClamp,envView:envCubeView,sunVis:sunVisBuf,seaView:fullArr(dispTex),seaSampler:samplerSim,shadows:landShadows,shader,format:HDR,samples:MSAA});
  // Physical GPU One-Continuum Sea Ice & Antarctic Icebergs (lazy-loaded only in polar sea-ice scenes or ?seaIce=1).
  const seaIce=(()=>{
    let real=null,loading=null,lastKey='',pendingTerrain=null,pendingBoat=null;
    const woScratch={x:0,z:0};
    const resolveProfile=(activeTerrain)=>{
      if(qs.get('seaIce')==='1')return {active:true,density:0.78,tabularBergs:18,pinnacleBergs:14};
      return sceneSeaIceProfile(activeTerrain?.region??null,activeTerrain?.discovery?.climate??null);
    };
    const keyFor=(activeTerrain,profile)=>{
      if(!profile.active)return 'off';
      const id=activeTerrain?.region?.id??'open';
      const elevSrc=activeTerrain?.sectionAt?.(0,0)?.elevationSource??'init';
      return `${id}|${elevSrc}|${profile.density}|${profile.tabularBergs}|${profile.pinnacleBergs}`;
    };
    const applyConfig=(activeTerrain,shipBoat)=>{
      if(!real)return;
      const profile=resolveProfile(activeTerrain);
      const nextKey=keyFor(activeTerrain,profile);
      if(nextKey===lastKey)return;
      lastKey=nextKey;
      if(!profile.active){real.configure(null);return;}
      const wo=activeTerrain?.getWorldOffset?activeTerrain.getWorldOffset(woScratch):{x:0,z:0};
      real.setWorldOffset(wo.x,wo.z);
      const groundAt=activeTerrain?.height?(lx,lz)=>activeTerrain.height(lx+wo.x,lz+wo.z):null;
      real.configure({
        centerX:(shipBoat?.x??0)-wo.x,
        centerZ:(shipBoat?.z??0)-wo.z,
        headingDeg:shipBoat?.heading??0,
        density:profile.density,
        tabularBergs:profile.tabularBergs,
        pinnacleBergs:profile.pinnacleBergs,
        seed:activeTerrain?.region?.id==='elephant-island'?1915:1915+Math.round(Math.abs(activeTerrain?.region?.latitude??61)*100),
        groundAt,
      });
    };
    const sync=(activeTerrain,shipBoat)=>{
      pendingTerrain=activeTerrain??null;pendingBoat=shipBoat??null;
      const profile=resolveProfile(pendingTerrain);
      if(!profile.active){lastKey='off';real?.configure?.(null);return;}
      if(real){applyConfig(pendingTerrain,pendingBoat);return;}
      if(!loading){
        loading=createSeaIceContinuum({
          device,frameUBO,transView,skyView,sampler:sampClamp,envView:envCubeView,sunVis:sunVisBuf,
          seaView:fullArr(dispTex),seaSampler:samplerSim,shadows:landShadows,shader,format:HDR,samples:MSAA,
          waterOptics,clouds,
        }).then(made=>{
          if(gpuDeviceLost){made?.destroy?.();return null;}
          real=made;
          applyConfig(pendingTerrain,pendingBoat);
          return real;
        }).catch(err=>{loading=null;console.error('Sea ice continuum init failed:',err);return null;});
      }
    };
    return {
      get active(){return Boolean(real?.active);},
      get activeCount(){return real?.activeCount??0;},
      sync,
      update(dt,shipBoat,activeTerrain){
        sync(activeTerrain,shipBoat);
        if(!real?.active)return null;
        if(activeTerrain?.getWorldOffset){
          const wo=activeTerrain.getWorldOffset(woScratch);
          real.setWorldOffset(wo.x,wo.z);
        }
        return real.update(dt,shipBoat);
      },
      encode(pass){real?.encode(pass);},
      draw(pass){real?.draw(pass);},
      drawSubmerged(pass,above=false){real?.drawSubmerged(pass,above);},
      drawShadow(pass){real?.drawShadow(pass);},
      continuumDraws(){return real?.continuumDraws()??[];},
    };
  })();
  window.oceanSeaIce=seaIce;
  dolphins.state.onSurfaceEvent=event=>surfaceWaves.emit(event);
  marineLife.state.onSurfaceEvent=event=>surfaceWaves.emit(event);
  const impactDetector=createImpactDetector();
  const audioRead=mkBuf(72*64,GU.MAP_READ|GU.COPY_DST,'audio hull contact readback');
  let audioPending=false;

  // Water height under the inspection camera; optics use it as a coarse host
  // scheduling hint. The inspection camera may cross the surface freely.
  let waterH=liveTide.heightM;
  for(const vessel of vessels){
    const output=mkBuf(64,GU.STORAGE|GU.COPY_SRC,vessel.id+' probe output');
    const read=mkBuf(64,GU.MAP_READ|GU.COPY_DST,vessel.id+' probe read');
    const uniform=mkBuf(32,GU.UNIFORM|GU.COPY_DST,vessel.id+' probe');
    const probeEntries=w=>[{buffer:frameUBO},fullArr(dispTex),samplerSim,{buffer:output},{buffer:uniform},
      {buffer:wakePool.uniform},wakePool.views[w&1],wakeSampler,fullArr(derivTex),
      null,null,{buffer:surfaceWaves.uniform},surfaceWaves.views[w>>1]];
    const groups=wakeIndices.map(w=>bg(probePipe,probeEntries(w),vessel.id+' probe'));
    const coastalGroups=wakeIndices.map(w=>bg(coastalProbePipe,probeEntries(w),vessel.id+' coastal probe'));
    vessel.probe={output,read,uniform,groups,coastalGroups,values:new Float32Array(8),pending:false,requested:false,state:createVesselProbeState()};
  }
  // CDLOD grid mesh
  const GRID = 32;
  const LEAF = 2.0;           // finest node size (m) -> 6.25 cm vertex spacing
  const R0 = 8 * LEAF;        // LOD 0 range
  const LODS = 17;
  const MAX_DIST = 160000;
  const MAX_NODES = 8192;
  const idx = new Uint16Array(GRID * GRID * 6);
  {
    let k = 0;
    for (let j = 0; j < GRID; j++) {
      for (let i = 0; i < GRID; i++) {
        const a = i + j * (GRID + 1), b = a + 1, c = a + GRID + 1, d = c + 1;
        idx[k++] = a; idx[k++] = c; idx[k++] = d;
        idx[k++] = a; idx[k++] = d; idx[k++] = b;
      }
    }
  }
  const idxBuf = mkBuf(idx.byteLength, GU.INDEX | GU.COPY_DST, 'grid idx');
  device.queue.writeBuffer(idxBuf, 0, idx);
  const oceanCDLOD = createOceanCDLOD({ device, maxNodes: MAX_NODES, lods: LODS, leaf: LEAF, grid: GRID, maxDist: MAX_DIST });
  const instBuf = oceanCDLOD.instanceBuffer;
  const oceanIndirectBuf = oceanCDLOD.indirectBuffer;
  const oceanNodesReported = () => Math.round((continuumCensus?.latest?.breakdown?.ocean?.colorSubmitted ?? 0) / (GRID * GRID * 2));
  let liveOceanBaseRange = R0;

  // --------------------------------------------------------------------------------------
  // Screen-size dependent targets
  // --------------------------------------------------------------------------------------
  const BLOOM_LEVELS = 5;
  const linSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  const blackBloomTex = device.createTexture({ label: 'bloom off black', size: [1, 1], format: HDR, usage: TU.TEXTURE_BINDING });
  const blackBloomView = blackBloomTex.createView();
  const compUBO = mkBuf(32, GU.UNIFORM | GU.COPY_DST, 'composite ubo');
  const compData = new Float32Array(8);
  const bloomUBOs = [];
  for (let i = 0; i < BLOOM_LEVELS * 2; i++) bloomUBOs.push(mkBuf(16, GU.UNIFORM | GU.COPY_DST, 'bloom ubo'));

  let W = 0, H = 0;
  const forcedWidth = Math.max(0, Number(qs.get('w')) || 0), forcedHeight = Math.max(0, Number(qs.get('h')) || 0);
  const fixedResolution = forcedWidth > 0 || forcedHeight > 0 || !!qs.get('shot');
  const requestedResolution = qs.get('resolution') || 'auto';
  // Start near what a good GPU can hold rather than at a Retina display's full size, then climb.
  const resolution = createAdaptiveResolution(fixedResolution ? 'fixed' : ['auto','native','0.75','0.5'].includes(requestedResolution) ? requestedResolution : 'auto',
    {initial:Math.sqrt(AUTO_START_PIXELS/Math.max(1,canvas.clientWidth*canvas.clientHeight*(window.devicePixelRatio||1)**2)), minimum: isMobile ? 0.55 : 0.35});
  const fixedPolygons = fixedResolution && !qs.has('polygons');
  const polygons = createAdaptivePolygons(fixedPolygons ? 'fixed' : qs.get('polygons') || 'auto', { minimum: 0.35 });
  setContinuumPixelError(polygons.pixelError);
  let nativeWidth = 0, nativeHeight = 0;
  let colorMS, depthMS, hdrTex, bloomTex, waterCopy, hdrView;
  let submergedColor,aboveWaterColor,submergedDepth;
  const ssrDisabledHiZBuf=mkBuf(64,GU.UNIFORM|GU.COPY_DST,'ssr disabled hiz');
  const oceanOpticsGroup=(ocean,underwater=false)=>device.createBindGroup({label:underwater?'water transmission underwater':'water transmission',layout:ocean.pipe.getBindGroupLayout(3),entries:[
    {binding:0,resource:submergedColor.createView()},{binding:1,resource:linSamp},{binding:2,resource:{buffer:opticsUBO}},
    {binding:3,resource:{buffer:vessels[0].probe.output}},{binding:4,resource:underwater?aboveWaterColor.createView():waterCopy.createView()},
    {binding:5,resource:{buffer:underwater?ssrDisabledHiZBuf:continuumHiZUniform(device)}}]});
  const opticsUBO=mkBuf(16,GU.UNIFORM|GU.COPY_DST,'water extinction'),opticsData=new Float32Array(4);
  const [underwaterMediumInit, neuralPass, screenLighting, localLights, temporalAA, opticalDoF] = await Promise.all([
    isWebKit ? Promise.resolve(null) : createUnderwater({device,shader,frameUBO,opticsUBO,transView,skyView,sampler:sampClamp,sunVis:sunVisBuf,
      derivView:fullArr(derivTex),seaSampler:samplerSim,cameraProbe:vessels[0].probe.output,surfaceWaves,sceneShadows,format:HDR,samples:MSAA,skipAir:true}),
    createNeuralLightPass({device,shader,frameUBO,linSamp,swapFormat,samples:MSAA,initialMode:INITIAL_NEURAL_MODE}),
    createScreenLighting({device,shader,frameUBO,format:HDR,samples:MSAA}),
    createLocalLights({device,shader,frameUBO,format:HDR,samples:MSAA}),
    createTemporalAA({device,shader,frameUBO,format:HDR,samples:MSAA}),
    createOpticalDoF({device,shader,frameUBO,format:HDR,samples:MSAA}),
  ]);
  let underwaterMedium = underwaterMediumInit;
  window.oceanNeuralLight=neuralPass;
  // On mobile/iOS, 4x MSAA already runs — skip heavy screen-space GTAO and full-res TAA by default to save ~75 MiB VRAM & TBDR depth-store overhead.
  if(qs.get('ao')==='0'||(isMobile&&qs.get('ao')!=='1'))screenLighting.enabled=false;
  window.oceanScreenLighting=screenLighting;
  if(qs.get('lights')==='0')localLights.enabled=false;
  if(qs.get('lights')==='force')localLights.forceDay=true;
  window.oceanLocalLights=localLights;
  if(qs.get('taa')==='0'||(isMobile&&qs.get('taa')!=='1'))temporalAA.enabled=false;
  window.oceanTAA=temporalAA;
  if(qs.get('dof')==='0')opticalDoF.enabled=false;
  window.oceanDoF=opticalDoF;
  const opticsEmptyLayout=device.createBindGroupLayout({entries:[]});
  const opticsEmptyGroup=device.createBindGroup({layout:opticsEmptyLayout,entries:[]});
  const submergedPass={label:'Submerged geometry',colorAttachments:[{view:null,clearValue:{r:0,g:0,b:0,a:0},loadOp:'clear',storeOp:'store'}],
    depthStencilAttachment:{view:null,depthClearValue:0,depthLoadOp:'clear',depthStoreOp:'discard'}};
  const aboveWaterPass={label:'Above-water geometry',colorAttachments:[{view:null,clearValue:{r:0,g:0,b:0,a:0},loadOp:'clear',storeOp:'store'}],
    depthStencilAttachment:{view:null,depthClearValue:0,depthLoadOp:'clear',depthStoreOp:'discard'}};
  let waterMips = 1, waterMipGroups = [], waterSize = [1,1];
  const mainPass = {
    colorAttachments: [{ view: null, resolveTarget: null, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'discard' }],
    depthStencilAttachment: { view: null, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' },
  };
  const compPass = {
    colorAttachments: [{ view: null, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    timestampWrites: undefined,
  };
  let bloomLevels = 0, bloomPasses = [], bloomMip0View = null, bgComp = null, bgCompUnderwater = null, bgCompNoBloom = null, bgCompUnderwaterNoBloom = null, bloomZeroCleared = false;
  let bloomMeasuring=false,bloomMeasureRequested=false,bloomCameraMediumBand=false,bloomFrameReady=false;
  let neuralMeasuring=false,neuralMeasureRequested=false;

  function attachUnderwaterTargets() {
    if (!underwaterMedium || !mediumDownPipe || !mediumCompPipe || W < 1 || H < 1 || !hdrView || !depthMS || !submergedColor || !bloomMip0View) return;
    const mediumView = underwaterMedium.resize({ width: W, height: H, hdrView, depthView: depthMS.createView(), submergedView: submergedColor.createView() });
    if (bloomPasses.length > 0) {
      bloomPasses[0].underwaterPipeline = mediumDownPipe;
      bloomPasses[0].underwaterBindGroup = bg(mediumDownPipe, [mediumView, linSamp, { buffer: bloomUBOs[0] }, hdrView, { buffer: frameUBO }, { buffer: vessels[0].probe.output }]);
    }
    bgCompUnderwater = bg(mediumCompPipe, [mediumView, bloomMip0View, linSamp, { buffer: compUBO }, hdrView, { buffer: frameUBO }, { buffer: vessels[0].probe.output }]);
    bgCompUnderwaterNoBloom = bg(mediumCompPipe, [mediumView, blackBloomView, linSamp, { buffer: compUBO }, hdrView, { buffer: frameUBO }, { buffer: vessels[0].probe.output }]);
    neuralPass.resize({ width: W, height: H, hdrView, mediumView, bloomView: bloomMip0View, compUBO, cameraProbe: vessels[0].probe.output, depthView: mainPass.depthStencilAttachment.view });
  }
  let deferredUnderwaterP = null;
  const ensureUnderwaterDeferred = () => {
    if (underwaterMedium && mediumDownPipe && mediumCompPipe) return Promise.resolve();
    if (!deferredUnderwaterP) {
      deferredUnderwaterP = Promise.all([
        underwaterMedium ? Promise.resolve(underwaterMedium) : createUnderwater({
          device, shader, frameUBO, opticsUBO, transView, skyView, sampler: sampClamp, sunVis: sunVisBuf,
          derivView: fullArr(derivTex), seaSampler: samplerSim, cameraProbe: vessels[0].probe.output, surfaceWaves, sceneShadows, format: HDR, samples: MSAA, skipAir: true,
        }),
        mediumDownPipe ? Promise.resolve(mediumDownPipe) : createMediumDownPipe(),
        mediumCompPipe ? Promise.resolve(mediumCompPipe) : createMediumCompPipe(),
      ]).then(([uw, mDown, mComp]) => {
        if (gpuDeviceLost) return;
        underwaterMedium = uw;
        mediumDownPipe = mDown;
        mediumCompPipe = mComp;
        attachUnderwaterTargets();
      }).catch(err => {
        deferredUnderwaterP = null;
        console.error('Deferred underwater init failed:', err);
      });
    }
    return deferredUnderwaterP;
  };

  function resize() {
    if(bloomMeasuring||neuralMeasuring)return;
    const dpr = Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 3);
    const nw = Math.max(1, Math.round(canvas.clientWidth * dpr)), nh = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (nw !== nativeWidth || nh !== nativeHeight) { nativeWidth=nw; nativeHeight=nh; resolution.reset(); }
    const limit = device.limits.maxTextureDimension2D;
    const w = Math.max(1, Math.min(limit, Math.round(forcedWidth || nw * resolution.scale)));
    const h = Math.max(1, Math.min(limit, Math.round(forcedHeight || nh * resolution.scale)));
    if (w === W && h === H) return;
    W = w; H = h;bloomFrameReady=false;bloomZeroCleared=false;
    canvas.width = W; canvas.height = H;
    // Defer GPU render-target destruction until previously submitted frames finish on the GPU so
    // adaptive resolution steps or window resizes never synchronously drain the Metal/WebGPU queue.
    const oldTargets=[colorMS,depthMS,hdrTex,bloomTex,waterCopy,submergedColor,aboveWaterColor,submergedDepth].filter(Boolean);
    if(oldTargets.length){
      const drop=()=>{for(const t of oldTargets)t.destroy();};
      if(typeof device.queue?.onSubmittedWorkDone==='function')device.queue.onSubmittedWorkDone().then(drop,drop);
      else drop();
    }
    // Refraction blurs and bends whatever these hold, so half size is all they need.
    const captureSize=[Math.max(1,W>>1),Math.max(1,H>>1)];
    submergedColor=device.createTexture({label:'submerged radiance and eye depth',size:captureSize,format:HDR,usage:TU.RENDER_ATTACHMENT|TU.TEXTURE_BINDING});
    aboveWaterColor=device.createTexture({label:'above-water radiance and eye depth',size:captureSize,format:HDR,usage:TU.RENDER_ATTACHMENT|TU.TEXTURE_BINDING});
    submergedDepth=device.createTexture({label:'submerged visibility',size:captureSize,format:'depth32float',usage:TU.RENDER_ATTACHMENT});
    submergedPass.colorAttachments[0].view=submergedColor.createView();
    submergedPass.depthStencilAttachment.view=submergedDepth.createView();
    aboveWaterPass.colorAttachments[0].view=aboveWaterColor.createView();
    aboveWaterPass.depthStencilAttachment.view=submergedDepth.createView();
    if(openOcean){openOcean.optics=null;openOcean.opticsSub=null;}if(coastalOcean){coastalOcean.optics=null;coastalOcean.opticsSub=null;}
    colorMS = device.createTexture({ label: 'scene color MSAA', size: [W, H], format: HDR, sampleCount: MSAA, usage: TU.RENDER_ATTACHMENT });
    depthMS = device.createTexture({ label: 'scene depth MSAA', size: [W, H], format: 'depth32float', sampleCount: MSAA, usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING });
    hdrTex = device.createTexture({ label: 'scene HDR resolved', size: [W, H], format: HDR, usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING | TU.COPY_SRC | TU.COPY_DST });
    // What ship timber reflects: a filtered chain from the last frame's finished image, so the
    // whole scene can stay in one render pass. It is only ever read blurred, so half size will do.
    waterSize = [Math.max(1,W>>1),Math.max(1,H>>1)];
    waterMips = Math.min(8, Math.floor(Math.log2(Math.max(...waterSize)))+1);
    waterCopy = device.createTexture({ label: 'water reflection chain', size: waterSize, format: HDR, mipLevelCount: waterMips,
      usage: TU.TEXTURE_BINDING | TU.STORAGE_BINDING });
    const waterCopyFullView = waterCopy.createView();
    oceanBridge.waterCopyView = waterCopyFullView;
    oceanBridge.hiZUniform = continuumHiZUniform(device);
    terrain?.setSSRResources?.(waterCopyFullView, oceanBridge.hiZUniform);
    waterMipGroups = [bg(waterFilterMip0Pipe,[hdrTex.createView(),depthMS.createView(),lvl(waterCopy,0,'2d')],'water reflection Hi-Z mip0')];
    for (let m=1;m<waterMips;m++) waterMipGroups.push(bg(waterFilterPipe,
      [lvl(waterCopy,m-1,'2d'),lvl(waterCopy,m,'2d')], 'water reflection mip'));
    for(const v of vessels){
      const resources=[{buffer:frameUBO},transView,skyView,sampClamp,
        envCubeView,{buffer:sunVisBuf},{buffer:v.hullUBO},waterCopyFullView,fullArr(dispTex),samplerSim,oakTex.createView(),oakSampler,v.interaction?.deck?.view??deckPlaceholderView,
        {buffer:v.wetness.state},{buffer:v.wetness.lookup}];
      v.hullResources=resources;v.ownGroups=new Map();
    }
    const bw = Math.max(1, W >> 1), bh = Math.max(1, H >> 1);
    bloomLevels = Math.min(BLOOM_LEVELS, Math.floor(Math.log2(Math.max(bw, bh))) + 1);
    bloomTex = device.createTexture({ label: 'bloom pyramid', size: [bw, bh], format: HDR, mipLevelCount: bloomLevels, usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING });
    mainPass.colorAttachments[0].view = colorMS.createView();
    mainPass.depthStencilAttachment.view = depthMS.createView();
    hdrView = hdrTex.createView();
    const mediumView=underwaterMedium?underwaterMedium.resize({width:W,height:H,hdrView,depthView:depthMS.createView(),submergedView:submergedColor.createView()}):null;
    const bv = [];
    for (let m = 0; m < bloomLevels; m++) bv.push(bloomTex.createView({ baseMipLevel: m, mipLevelCount: 1 }));
    bloomMip0View = bv[0] ?? null;
    bloomPasses = [];
    const tmp = new Float32Array(4);
    for (let m = 0; m < bloomLevels; m++) {
      const srcW = m === 0 ? W : Math.max(1, bw >> (m - 1));
      const srcH = m === 0 ? H : Math.max(1, bh >> (m - 1));
      tmp[0] = 1 / srcW; tmp[1] = 1 / srcH; tmp[2] = m === 0 ? 1 : 0; tmp[3] = 0;
      device.queue.writeBuffer(bloomUBOs[m], 0, tmp);
      bloomPasses.push({
        pipeline: downPipe,
        underwaterPipeline:m===0&&mediumDownPipe&&mediumView?mediumDownPipe:null,
        timingName: `Bloom down ${m}`,
        bindGroup: bg(downPipe, [m === 0 ? hdrView : bv[m - 1], linSamp, { buffer: bloomUBOs[m] }]),
        underwaterBindGroup:m===0&&mediumDownPipe&&mediumView?bg(mediumDownPipe,[mediumView,linSamp,{buffer:bloomUBOs[m]},hdrView,{buffer:frameUBO},{buffer:vessels[0].probe.output}]):null,
        descriptor: { colorAttachments: [{ view: bv[m], clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] },
      });
    }
    for (let m = bloomLevels - 1; m > 0; m--) {
      const sw = Math.max(1, bw >> m), sh = Math.max(1, bh >> m);
      tmp[0] = 1 / sw; tmp[1] = 1 / sh; tmp[2] = 1.0; tmp[3] = 1.0;
      const ubo = bloomUBOs[BLOOM_LEVELS + m];
      device.queue.writeBuffer(ubo, 0, tmp);
      bloomPasses.push({
        pipeline: upPipe,
        timingName: `Bloom up ${m}`,
        bindGroup: bg(upPipe, [bv[m], linSamp, { buffer: ubo }]),
        descriptor: { colorAttachments: [{ view: bv[m - 1], loadOp: 'load', storeOp: 'store' }] },
      });
    }
    bgComp = bg(compPipe, [hdrView, bv[0], linSamp, { buffer: compUBO }]);
    bgCompUnderwater=mediumCompPipe&&mediumView?bg(mediumCompPipe,[mediumView,bv[0],linSamp,{buffer:compUBO},hdrView,{buffer:frameUBO},{buffer:vessels[0].probe.output}]):null;
    bgCompNoBloom = bg(compPipe, [hdrView, blackBloomView, linSamp, { buffer: compUBO }]);
    bgCompUnderwaterNoBloom=mediumCompPipe&&mediumView?bg(mediumCompPipe,[mediumView,blackBloomView,linSamp,{buffer:compUBO},hdrView,{buffer:frameUBO},{buffer:vessels[0].probe.output}]):null;
    neuralPass.resize({width:W,height:H,hdrView,mediumView,bloomView:bv[0],compUBO,cameraProbe:vessels[0].probe.output,depthView:mainPass.depthStencilAttachment.view});
    screenLighting.resize({width:W,height:H,depthView:mainPass.depthStencilAttachment.view});
    localLights.resize({width:W,height:H,depthView:mainPass.depthStencilAttachment.view});
    temporalAA.resize({width:W,height:H,hdrView,depthView:mainPass.depthStencilAttachment.view});
    opticalDoF.resize({width:W,height:H,hdrView,depthView:mainPass.depthStencilAttachment.view});
  }

  // --------------------------------------------------------------------------------------
  // GPU timing
  // --------------------------------------------------------------------------------------
  const profiler=createGPUProfiler(device,qs.get('profile')==='1');
  // Submitted triangles against the one scene budget (AGENTS.md rule 3, item 5), counted on the GPU whenever the last
  // count has been read and fed to the polygon governor, which holds the scene to it through the one pixel-error scalar.
  // ?census=0 turns the count, and with it the budget, off.
  const continuumCensus=qs.get('census')==='0'?null:createContinuumCensus(device);
  let censusSeen=null;
  window.oceanContinuumCensus=continuumCensus;
  let continuumHiZ=null,deferredHiZP=null;
  const hizDesired=qs.get('hiz')!=='0';
  const ensureContinuumHiZDeferred=()=>{
    if(continuumHiZ)return Promise.resolve(continuumHiZ);
    if(!deferredHiZP){
      deferredHiZP=createContinuumHiZ({device,shader,samples:MSAA}).then(h=>{
        if(gpuDeviceLost)return null;
        h.setEnabled(hizDesired);
        continuumHiZ=h;
        window.oceanHiZ=h;
        return h;
      }).catch(err=>{deferredHiZP=null;console.error('Continuum Hi-Z init failed:',err);});
    }
    return deferredHiZP;
  };
  if(!isWebKit)ensureContinuumHiZDeferred();
  let profileSummary='Waiting for frame timing…';
  const performancePanel=document.createElement('section');performancePanel.id='performance-panel';
  performancePanel.hidden=qs.get('profile')!=='1'||matchMedia('(max-width:900px), (pointer:coarse)').matches;
  performancePanel.setAttribute('aria-labelledby','performance-title');
  performancePanel.innerHTML='<div class="panel-header"><strong id="performance-title">Performance</strong><div class="panel-header-actions" style="display:flex;align-items:center;gap:6px;margin-left:auto;"></div></div><div class="panel-body"></div>';
  const copyStatsButton=document.createElement('button');
  copyStatsButton.type='button';
  copyStatsButton.id='performance-copy-stats';
  copyStatsButton.textContent='Copy stats';
  copyStatsButton.title='Copy performance, triangle census, GPU pass timings, and scene context to clipboard';
  copyStatsButton.style.cssText='padding:3px 8px;font:11px/1.25 system-ui,sans-serif;border-radius:5px;border:1px solid rgba(255,255,255,0.22);background:rgba(255,255,255,0.08);color:#eef4f8;cursor:pointer;';
  let copyStatsTimer=0;
  const buildPerformanceStatsReport=()=>{
    const bInfo=window.__WATERWORLD_BUILD_INFO__??getWaterworldBuild();
    const bLabel=bInfo?formatBuildLabel(bInfo):(document.getElementById('debug-build-banner')?.textContent?.trim()??'');
    const regId=terrain?.region?.id??P.region??'open-sea';
    const modeStr=ashore?.on?'ashore':(cameraMode??'boat');
    const wxStr=`rain=${(weather?.intensity??P.rain??0).toFixed(2)} clouds=${(P.clouds??0).toFixed(2)} wind=${(P.windSpeed??0).toFixed(1)}m/s`;
    return formatProfilerCopyReport({
      build:bLabel,
      url:typeof location!=='undefined'?location.href:'',
      adapter:adapter?.info??null,
      userAgent:typeof navigator!=='undefined'?navigator.userAgent:'',
      scene:{region:regId,mode:modeStr,ship:boat?.modelId??'nina',camPos:[cam?.x??0,cam?.y??0,cam?.z??0],weather:wxStr,msaa:MSAA},
      summary:profileSummary,
      gpuText:profiler.text(),
      gpuSnapshot:profiler.snapshot(),
      stageText:stageMeasureResult?.textContent??'',
      bloomText:bloomMeasureResult?.textContent??'',
      neuralText:neuralMeasureResult?.textContent??'',
    });
  };
  const copyTextWithFallback=async(text)=>{
    try{
      if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(text);return true;}
    }catch{/* fall through to textarea fallback */}
    try{
      const ta=document.createElement('textarea');
      ta.value=text;ta.setAttribute('readonly','');
      ta.style.cssText='position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.append(ta);ta.select();
      const ok=document.execCommand('copy');
      ta.remove();
      return ok;
    }catch{return false;}
  };
  copyStatsButton.addEventListener('click',async()=>{
    const report=buildPerformanceStatsReport();
    window.__WATERWORLD_LAST_STATS_REPORT__=report;
    const ok=await copyTextWithFallback(report);
    clearTimeout(copyStatsTimer);
    copyStatsButton.textContent=ok?'Copied!':'Copy failed';
    copyStatsTimer=setTimeout(()=>{copyStatsButton.textContent='Copy stats';},1800);
  });
  performancePanel.querySelector('.panel-header-actions').append(copyStatsButton);
  const profileDetails=document.createElement('details');profileDetails.id='gpu-profile';profileDetails.open=true;
  const profileToggle=document.createElement('summary');profileToggle.textContent='GPU pass timing';
  const deepTraceRow=document.createElement('label');deepTraceRow.style.cssText='display:flex;align-items:center;gap:6px;padding:4px 8px;font:11px/1.3 system-ui,sans-serif;cursor:pointer;';
  const deepTraceCheck=document.createElement('input');deepTraceCheck.type='checkbox';deepTraceCheck.id='gpu-deep-trace';deepTraceCheck.checked=profiler.deepTrace;
  deepTraceCheck.addEventListener('change',()=>{profiler.setDeepTrace(deepTraceCheck.checked);profilePanel.textContent=profiler.text();});
  const deepTraceText=document.createElement('span');deepTraceText.textContent='Deep per-family compute & shadow trace';
  deepTraceRow.append(deepTraceCheck,deepTraceText);
  const profilePanel=document.createElement('pre');profilePanel.id='gpu-profile-details';
  profilePanel.textContent=profiler.text();profileDetails.append(profileToggle,deepTraceRow,profilePanel);
  const performanceSummary=document.createElement('pre');performanceSummary.id='performance-summary';performanceSummary.textContent=profileSummary;
  let neuralPbrSavedStrength=P.neuralPbr>0?P.neuralPbr:1.0,neuralPbrSliderSync=null;
  const neuralPbrButton=document.createElement('button');neuralPbrButton.type='button';neuralPbrButton.id='neural-pbr-toggle';
  const syncNeuralPbrButton=()=>{
    const on=P.neuralPbr>0.001;
    neuralPbrButton.textContent=on?`Neural PBR: On (${P.neuralPbr.toFixed(2)})`:'Neural PBR: Off (0.00)';
    neuralPbrButton.setAttribute('aria-pressed',on?'true':'false');
    neuralPbrSliderSync?.(P.neuralPbr);
  };
  const setNeuralPbrEnabled=(enabled)=>{
    const on=Boolean(enabled);
    if(on){P.neuralPbr=neuralPbrSavedStrength>0.001?neuralPbrSavedStrength:1.0;}
    else{if(P.neuralPbr>0.001)neuralPbrSavedStrength=P.neuralPbr;P.neuralPbr=0;}
    neuralPbr.setStrength(P.neuralPbr);
    syncNeuralPbrButton();
    return P.neuralPbr>0.001;
  };
  neuralPbrButton.addEventListener('click',()=>setNeuralPbrEnabled(!(P.neuralPbr>0.001)));
  syncNeuralPbrButton();
  let stageMeasureRequested=false,stageMeasuring=false,stageMeasurePendingResolve=null,lastTerrainCamera=null,lastHulls=[];
  const stageMeasureButton=document.createElement('button');stageMeasureButton.type='button';stageMeasureButton.id='stage-measure-btn';stageMeasureButton.textContent='Measure GPU stage breakdown';stageMeasureButton.disabled=!hasTS;
  const stageMeasureResult=document.createElement('pre');stageMeasureResult.id='stage-measurement';stageMeasureResult.setAttribute('role','status');
  stageMeasureResult.style.cssText='margin:4px 0 8px;font:10.5px/1.45 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;';
  stageMeasureResult.textContent=hasTS?'Drains GPU between stages to measure true isolated pass costs.':'Isolated stage timing needs browser GPU timestamp support.';
  stageMeasureButton.addEventListener('click',()=>{stageMeasureRequested=true;delete stageMeasureResult.dataset.measurement;stageMeasureButton.disabled=true;stageMeasureResult.textContent='Measuring isolated GPU stages…';});
  const bloomMeasureButton=document.createElement('button');bloomMeasureButton.type='button';bloomMeasureButton.textContent='Measure bloom alone';bloomMeasureButton.disabled=!hasTS;
  const bloomMeasureResult=document.createElement('p');bloomMeasureResult.id='bloom-measurement';bloomMeasureResult.setAttribute('role','status');
  bloomMeasureResult.textContent=hasTS?'Pauses briefly to exclude earlier GPU waits.':'Separate bloom timing needs browser GPU timestamp support.';
  bloomMeasureButton.addEventListener('click',()=>{bloomMeasureRequested=true;delete bloomMeasureResult.dataset.measurement;bloomMeasureButton.disabled=true;bloomMeasureResult.textContent='Measuring bloom alone…';});
  const neuralMeasureButton=document.createElement('button');neuralMeasureButton.type='button';neuralMeasureButton.textContent='Measure neural pass alone';neuralMeasureButton.disabled=!hasTS;
  const neuralMeasureResult=document.createElement('p');neuralMeasureResult.id='neural-measurement';neuralMeasureResult.setAttribute('role','status');
  neuralMeasureResult.textContent=hasTS?'Measures isolated 1/4-res neural light compute.':'Separate neural timing needs browser GPU timestamp support.';
  neuralMeasureButton.addEventListener('click',()=>{neuralMeasureRequested=true;delete neuralMeasureResult.dataset.measurement;neuralMeasureButton.disabled=true;neuralMeasureResult.textContent='Measuring neural pass alone…';});
  performancePanel.querySelector('.panel-body').append(performanceSummary,neuralPbrButton,stageMeasureButton,stageMeasureResult,bloomMeasureButton,bloomMeasureResult,neuralMeasureButton,neuralMeasureResult,profileDetails);document.body.append(performancePanel);
  const bloomProfileWrites=(_,name)=>profiler.writes(name);
  function encodeBloom(encoder,timestamps,mediumBand=bloomCameraMediumBand){
    for(let i=0;i<bloomPasses.length;i++){
      const {descriptor,pipeline,underwaterPipeline,bindGroup,underwaterBindGroup,timingName}=bloomPasses[i];
      descriptor.timestampWrites=timestamps?.(i,timingName);
      const pass=encoder.beginRenderPass(descriptor);
      pass.setPipeline(mediumBand&&underwaterPipeline?underwaterPipeline:pipeline);
      pass.setBindGroup(0,mediumBand&&underwaterBindGroup?underwaterBindGroup:bindGroup);pass.draw(3);pass.end();
    }
  }
  async function measureBloomAlone(){
    bloomMeasuring=true;bloomMeasureRequested=false;
    try{
      const result=await measureIsolatedGPUStage({device,encode:encodeBloom,passCount:bloomPasses.length,width:W,height:H});
      bloomMeasureResult.textContent=`Bloom alone: ${result.milliseconds>0?result.milliseconds.toFixed(2)+' ms':'below timer precision'} · ${W} × ${H} · ${bloomPasses.length} passes. Median of ${result.samples.length} isolated batches; earlier GPU work excluded.`;
      bloomMeasureResult.dataset.measurement=JSON.stringify(result);
    }catch(error){bloomMeasureResult.textContent='Bloom measurement unavailable: '+(error.message||error);}
    finally{
      bloomMeasuring=false;bloomMeasureButton.disabled=!hasTS;
      last=performance.now();fpsN=0;fpsT=0;resolution.reset();requestAnimationFrame(frame);
    }
  }
  async function measureNeuralAlone(){
    neuralMeasuring=true;neuralMeasureRequested=false;
    try{
      const result=await measureIsolatedGPUStage({device,encode:neuralPass.encodeIsolated,passCount:neuralPass.passCount,width:W,height:H});
      neuralMeasureResult.textContent=`Neural pass alone (${neuralPass.mode}): ${result.milliseconds>0?result.milliseconds.toFixed(2)+' ms':'below timer precision'} · ${W} × ${H} (${neuralPass.quarterWidth} × ${neuralPass.quarterHeight} latent) · ${neuralPass.passCount} passes. Median of ${result.samples.length} isolated batches; earlier GPU work excluded.`;
      neuralMeasureResult.dataset.measurement=JSON.stringify(result);
    }catch(error){neuralMeasureResult.textContent='Neural measurement unavailable: '+(error.message||error);}
    finally{
      neuralMeasuring=false;neuralMeasureButton.disabled=!hasTS;
      last=performance.now();fpsN=0;fpsT=0;resolution.reset();requestAnimationFrame(frame);
    }
  }
  let performanceButton=null;
  function setPerformanceOpen(open){
    performancePanel.hidden=!open;profiler.setDetailed(open);
    performanceButton?.setAttribute('aria-pressed',String(open));performanceButton?.setAttribute('aria-expanded',String(open));
    document.body.classList.toggle('performance-open',open);document.body.classList.toggle('show-performance',open);
    if(open){performanceSummary.textContent=profileSummary;profilePanel.textContent=profiler.text();}
  }
  document.body.classList.toggle('performance-open',!performancePanel.hidden);

  // --------------------------------------------------------------------------------------
  // Uniform data
  // --------------------------------------------------------------------------------------
  const simF = new Float32Array(56);
  const frameF = new Float32Array(CELESTIAL_FRAME_FLOATS);
  const atmoF = new Float32Array(4);
  const proj = new Float32Array(16), view = new Float32Array(16), viewProj = new Float32Array(16);
  const jitteredProj = new Float32Array(16), jitteredViewProj = new Float32Array(16);
  const hiZCam = { pos: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], fwd: [0, 0, -1], projX: 1, projY: 1, near: 0.05 };
  const hiZWorldOffsetScratch = { x: 0, z: 0 };
  const hiZBeginFrameArgs = { camPos: hiZCam.pos, camFwd: hiZCam.fwd, worldOffset: null, projX: 1, projY: 1 };
  const LOOP = SIM_CLOCK_LOOP_S;  // s, spectrum time loop (frequencies quantised to it)
  let needSpectrum = true, envFull = true;
  // Chart Course voyage (covert time warp); created once the dock/UI exists.
  let careerPort = null, portPanel = null, shoreWay = null, voyageCtl = null, chartDrawer = null, triggerHailNearby = null, triggerAshoreInteract = null, updateAshoreHud = null, updateMissionWayfinding = null, openPortCallPanelRef = null, toggleShoreWalkRef = null, pilotInRef = null, setDiegeticMode = null, converseLiveNearest = null, startDiegeticLiveWithTarget = null, liveChatDock = null, openMateLiveFromScreenRef = null, openingArc = null, syncOpeningArc = null, arrivalDebrief = null, refreshArrivalDebrief = null, combatHud = null, placeMateBarRef = null, refreshAshoreLeadsNow = null, getActiveTrackedLead = null, getPortMarketRumors = null, recordDiscoveredLeads = null, firstMate = null, mateAshore = null, storyAsked = null, propulsionInput = null, sailInputs = [], speedRow = null, sailControls = null, note = null, helm = null, forageShoreBtnRef = null, applyPrizeDisposition = null, openPrizeTakenDisposition = null, syncWildAnchorButton = null, syncBattleQuartersUi = null, pendingWildAnchorDrop = false;
  const liveDockActions = { toggleMic: null, sendText: null, end: null };
  let captainProfile = null, captainProfileCustomized = false, captainCustomizer = null, captainPreviewSaved = null, lastAgedYear = null;
  const captainPreview = { active: false, orbitYaw: 0.28, orbitPitch: 0.04, distance: 2.05, lockedViewYaw: 0, targetScratch: [0, 0, 0], camScratch: [0, 0, 0] };
  let placeCaptainPreviewCamera = null;
  let playerEmotes = null, emoteTray = null, emoteToggleBtn = null;
  let applyLiveCaptainProfile = null, syncLivingAges = null, maybeTriggerSpokenEmote = null, captainDiscourseContext = null;
  let sessionIntelLedger = normalizeIntelLedger(continuedCareer?.career?.intelLedger);
  const boardHistoricalLog = [];
  let skySun = NaN, skyHaze = NaN, skyHeight = NaN;

  function writeSimStatic() {
    for (let c = 0; c < C; c++) {
      const L = CASC_L[c];
      simF[c] = L;
      simF[8 + c] = c === 0 ? Math.PI / L : (2 * Math.PI * 6) / L;            // kMin
      simF[16 + c] = c < C - 1 ? (2 * Math.PI * 6) / CASC_L[c + 1] : (Math.PI * N / L) * 0.98; // kMax
    }
    for (let c = 1; c < C; c++) simF[8 + c] = simF[16 + c - 1];
    simF[40] = P.windSpeed; simF[41] = P.windDir * D2R; simF[42] = P.fetchKm * 1000; simF[43] = 3.3;
    const ks = 2 * Math.PI / P.swellLength;
    simF[44] = P.swellHs; simF[45] = P.swellDir * D2R; simF[46] = Math.sqrt(9.81 * ks); simF[47] = P.swellSpread;
    simF[49] = 0.0012; simF[50] = LOOP; simF[51] = 1;
    simF[54] = 2.2; simF[55] = 1.0;
  }

  // --------------------------------------------------------------------------------------
  // Camera & input
  // --------------------------------------------------------------------------------------
  const cam = { x: 0, y: 2.4, z: 0, yaw: 0, pitch: -5.5 * D2R, roll: 0, fovY: 58 * D2R, speed: 4.2 };
  let photoMode = null;
  let photoSnapPending = null;
  // The captain ashore: physical GTA-grade on-land locomotion (stroll, walk, athletic sprint, jump,
  // wall sliding, and slope adaptation) over dry ground, with 3rd-person over-the-shoulder & FPS-ready 1st-person cameras.
  const ASHORE_EYE_M=1.68,ASHORE_DRY_M=0.35,ASHORE_BODY_M=0.35;
  const ASHORE_3P_DIST_M=ASHORE_CAMERA_ZOOM.defaultDist,ASHORE_3P_SIDE_M=0.52,ASHORE_3P_PIVOT_M=1.68;
  const ashore={on:false,x:0,y:0,z:0,thirdPerson:true,camDist:ASHORE_3P_DIST_M,camDistTarget:ASHORE_3P_DIST_M,solids:null,solidsOf:null,solidsCity:null,prevX:NaN,prevZ:NaN,loco:createAshoreLocomotion(),landMotion:null,jumpQueued:false,camSmoothY:0};
  const playerDeckPhys=createPlayerDeckPhysics();
  const playerDeckEyeWorld=[0,0,0];
  const ashoreFP=createAshoreFirstPersonState();
  const captainTorqueCtrl=createMusculoController({sex:'male'});
  const captainTorquePush=[0,0,0];
  let captainTorquePushTimer=0;
  let ashoreTorqueSamplers=null;
  function zoomAshoreCamera(opts){
    if(!ashore.on||spyglassActive)return false;
    const next=stepAshoreCameraZoom({thirdPerson:ashore.thirdPerson,distance:ashore.camDistTarget},opts);
    ashore.camDistTarget=next.distance;
    if(next.changedView){
      ashore.thirdPerson=next.thirdPerson;
      if(ashore.thirdPerson){
        ashore.camDist=Math.min(ashore.camDist,next.distance);
        cam.pitch=Math.max(-0.65,Math.min(0.45,cam.pitch));
      }else{
        placeAshoreCamera(0,true);
      }
      if(typeof updateAshoreHud==='function')updateAshoreHud();
    }
    return true;
  }
  function ashoreGround(x,z,footY=NaN){
    const g=terrain.groundSample(x,z);
    const rockY=terrain.boulderSurfaceY?.(x,z,footY);
    return Number.isFinite(rockY)&&rockY>g?rockY:g;
  }
  function ashoreOpen(x,z,footY=NaN){
    if(!terrain||!(terrain.groundSample(x,z)>=(liveTide?.heightM??0)+ASHORE_DRY_M))return false;
    const port=terrain.port,offset=terrain.getWorldOffset(),lx=x-offset.x,lz=z-offset.z;
    const cityRef=port?.city??null;
    if(ashore.solidsOf!==port||ashore.solidsCity!==cityRef){ashore.solidsOf=port;ashore.solidsCity=cityRef;ashore.solids=townSolids(port,ASHORE_BODY_M,{includeFurniture:true,cityMargin:ASHORE_BODY_M});}
    if(ashore.solids(lx,lz,0,footY))return false;
    if(terrain.cityTargets?.inside(lx,lz,ASHORE_BODY_M,footY))return false;
    if(terrain.boulderInside?.(x,z,ASHORE_BODY_M,footY))return false;
    if(trunkInside(terrain.forestTrunks,terrain.vineyardTrunks,lx,lz,ASHORE_BODY_M,footY))return false;
    return true;
  }
  const ashoreWoScratch={x:0,z:0};
  function placeAshoreCamera(dt,snap=false){
    if(!terrain)return;
    const loco=ashore.loco;
    const gy=Number.isFinite(ashore.y)?ashore.y:terrain.groundSample(ashore.x,ashore.z);
    if(!spyglassActive)cam.fovY=BASE_FOV_Y+(loco?.camFovAdd??0);
    if(!ashore.thirdPerson){
      stepAshoreFirstPersonCamera(ashoreFP,loco,mateAshore?.captainFigure?.phys,cam.yaw,snap?0.016:dt,captainTorqueCtrl);
      cam.x=ashore.x+ashoreFP.eyeOffsetWorld[0];
      cam.z=ashore.z+ashoreFP.eyeOffsetWorld[2];
      const targetY=gy+ASHORE_EYE_M+ashoreFP.eyeOffsetWorld[1];
      cam.y=snap?targetY:cam.y+(targetY-cam.y)*Math.min(1,dt*18);
      if(!photoMode?.active)cam.roll=ashoreFP.camRollRad;
      return;
    }
    if(!photoMode?.active)cam.roll=0;
    const cy=Math.cos(cam.yaw),sy=Math.sin(cam.yaw);
    const pitchClamped=Math.max(-0.65,Math.min(0.45,cam.pitch));
    const goalDist=Math.max(ASHORE_CAMERA_ZOOM.minDist,Math.min(ASHORE_CAMERA_ZOOM.maxDist,ashore.camDistTarget));
    ashore.camDist=snap?goalDist:ashore.camDist+(goalDist-ashore.camDist)*Math.min(1,dt*14);
    const dist=ashore.camDist+(loco?.camLagDist??0);
    const sideM=dist<=ASHORE_3P_DIST_M
      ?(0.34+(ASHORE_3P_SIDE_M-0.34)*Math.max(0,Math.min(1,(dist-ASHORE_CAMERA_ZOOM.minDist)/(ASHORE_3P_DIST_M-ASHORE_CAMERA_ZOOM.minDist))))
      :(ASHORE_3P_SIDE_M*(1-0.72*Math.max(0,Math.min(1,(dist-ASHORE_3P_DIST_M)/(ASHORE_CAMERA_ZOOM.maxDist-ASHORE_3P_DIST_M)))));
    const goalX=ashore.x-sy*dist+cy*sideM;
    const goalZ=ashore.z+cy*dist+sy*sideM;
    // Pull the 3rd-person camera forward along the sight ray if a wall, building, or tree canopy lies behind the captain.
    let safeFrac=1;
    if(typeof resolveAshoreCameraPullback==='function'){
      const wo=terrain.getWorldOffset?.(ashoreWoScratch)??null;
      const pivotY=(Number.isFinite(gy)?gy:0)+ASHORE_3P_PIVOT_M;
      safeFrac=resolveAshoreCameraPullback(ashore.x,pivotY,ashore.z,goalX,pivotY,goalZ,ashoreOpen,terrain.forestTrunks,terrain.vineyardTrunks,wo,0.06);
    }else{
      for(let step=1;step<=8;step++){
        const f=step/8;
        const tx=ashore.x+(goalX-ashore.x)*f,tz=ashore.z+(goalZ-ashore.z)*f;
        if(!ashoreOpen(tx,tz)){safeFrac=Math.max(0.06,(step-1)/8);break;}
      }
    }
    let cx=ashore.x+(goalX-ashore.x)*safeFrac,cz=ashore.z+(goalZ-ashore.z)*safeFrac;
    const farLift=Math.max(0,dist-4.2)*0.14*safeFrac;
    const maxPitchLift=Math.max(2.2,dist*0.72);
    const pitchLift=Math.max(-0.45,Math.min(maxPitchLift,-Math.sin(pitchClamped)*dist*safeFrac));
    const camGround=terrain.groundSample(cx,cz);
    const pivotBaseY=snap?gy:ashore.camSmoothY+(gy-ashore.camSmoothY)*Math.min(1,dt*(loco?.grounded?14:11));
    ashore.camSmoothY=pivotBaseY;
    let targetY=Math.max((Number.isFinite(camGround)?camGround:gy)+0.55,pivotBaseY+ASHORE_3P_PIVOT_M+farLift-(loco?.camLandDip??0)*0.85+pitchLift);
    const safe3p=resolveCameraBuildings(cx,targetY,cz,ashore.x,pivotBaseY+ASHORE_3P_PIVOT_M,ashore.z,terrain,0.55);
    if(safe3p.hit){cx=safe3p.x;targetY=safe3p.y;cz=safe3p.z;}
    const blend=snap?1:Math.min(1,dt*14);
    cam.x=snap?cx:cam.x+(cx-cam.x)*blend;
    cam.z=snap?cz:cam.z+(cz-cam.z)*blend;
    cam.y=snap?targetY:cam.y+(targetY-cam.y)*blend;
  }
  const activeLandViews=terrain?.views??LANDFALL_VIEWS;
  if(LAND_STAGE){const view=activeLandViews[LAND_STAGE]??LANDFALL_VIEWS[LAND_STAGE]??activeLandViews.coast??LANDFALL_VIEWS.coast;if(view){Object.assign(cam,view);cam.yaw=view.yaw*D2R;cam.pitch=view.pitch*D2R;cam.speed=4.2;}}
  if (qs.get('cam')) {
    const v = qs.get('cam').split(',').map(Number);
    if (v.length >= 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2])) {
      cam.x = v[0]; cam.y = v[1]; cam.z = v[2]; cam.yaw = (v[3] || 0) * D2R; cam.pitch = (v[4] || 0) * D2R;
    }
  }
  if (qs.get('fov')) cam.fovY = Number(qs.get('fov')) * D2R;
  const param = (key, fallback, min, max) => {
    const value = Number(qs.get(key));
    return qs.has(key) && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
  };
  let cameraMode = (BROADSIDE_SCENARIO&&!qs.has('view')&&!qs.has('boat')&&!qs.has('cam'))?'ship':cameraModeFromLink(qs);
  cam.yaw=landfallCameraYaw(LAND_STAGE,cameraMode,qs.has('cam'),cam.yaw);
  if(BROADSIDE_SCENARIO&&!qs.has('cam')){
    cam.yaw=(BROADSIDE_SIDE==='port'?-72:72)*D2R;
  }
  const propulsion = propulsionFromLink(qs);
  const defaultCanvas = BROADSIDE_SCENARIO ? 0.55 : 1;
  const scalePresetParam = ARCHETYPE_SCALE_PRESETS.find(p => p.id === qs.get('shipScale'));
  const baseBoatLength = SHIP_ID!=='nina'?shipAsset.model.runtime.length:DEFAULT_BOAT_LENGTH;
  const baseBoatBeam = SHIP_ID!=='nina'?shipAsset.model.runtime.beam:DEFAULT_BOAT_BEAM;
  const isStaleOtherShipDims = (() => {
    if (urlGameState?.ship?.id && urlGameState.ship.id !== SHIP_ID) return true;
    if (qs.has('shipScale')) return false;
    const qL = Number(qs.get('boatLength')), qB = Number(qs.get('boatBeam'));
    if (SHIP_ID !== 'nina' && ((Number.isFinite(qL) && Math.abs(qL - DEFAULT_BOAT_LENGTH) < 0.1) || (Number.isFinite(qB) && Math.abs(qB - DEFAULT_BOAT_BEAM) < 0.1))) return true;
    if (Number.isFinite(qL) && (qL / baseBoatLength < 0.50 || qL / baseBoatLength > 1.35)) return true;
    if (Number.isFinite(qB) && (qB / baseBoatBeam < 0.50 || qB / baseBoatBeam > 1.35)) return true;
    if (Number.isFinite(qL) && Number.isFinite(qB) && READY_SHIPS.some(m => m.id !== SHIP_ID && Math.abs(qL - m.runtime.length) < 0.1 && Math.abs(qB - m.runtime.beam) < 0.1)) return true;
    return false;
  })();
  if (isStaleOtherShipDims) {
    qs.delete('boatLength');
    qs.delete('boatBeam');
    qs.delete('boatEye');
  }
  const pilotArrivedOnLoad = qs.get('pilotArrived') === '1';
  const openedBareInitial = window.oceanOpenedBare ?? ![...qs.keys()].length;
  const isCareerSession = Boolean(openedBareInitial || qs.get('continue') === '1' || pilotArrivedOnLoad);
  const freshBareCareerMoor = Boolean(openedBareInitial && DEFAULT_LISBON_DOCK && !qs.has('sailFore') && !qs.has('sailMain') && !qs.has('sailMizzen') && !qs.has('canvas') && !qs.has('boatSpeed') && qs.get('voyage') !== '1');
  const moorFastOnLoad = pilotArrivedOnLoad || freshBareCareerMoor;
  const boat = {
    modelId:SHIP_ID,effects: qs.get('effects') !== '0', enabled: cameraMode === 'boat', showProw: qs.get('prow') !== '0', length: param('boatLength', scalePresetParam?+(baseBoatLength*scalePresetParam.lengthFactor).toFixed(2):baseBoatLength, 3, 100),
    beam: param('boatBeam', scalePresetParam?+(baseBoatBeam*scalePresetParam.beamFactor).toFixed(2):baseBoatBeam, 1, 24), heading: param('boatHeading', LAND_STAGE?((activeLandViews[LAND_STAGE]??LANDFALL_VIEWS[LAND_STAGE]).heading??0):BROADSIDE_SCENARIO?0:propulsion === 'sail' ? param('windDir',P.windDir,0,360) : 0, 0, 360),
    propulsion, sailFore:moorFastOnLoad?0:param('sailFore',defaultCanvas,0,1), sailMain:moorFastOnLoad?0:param('sailMain',defaultCanvas,0,1), sailMizzen:moorFastOnLoad?0:param('sailMizzen',defaultCanvas,0,1), hatchesClosed:param('hatchesClosed',1,0,1),
    speed: moorFastOnLoad ? 0 : param('boatSpeed', LAND_STAGE === 'dock' ? 1.5 : BROADSIDE_SCENARIO ? 4.2 : 6, 0, 40), eye: param('boatEye',SHIP_ID!=='nina'?shipAsset.model.nodes['helm.camera'].position[1]*shipAsset.model.designFrame.verticalScale:HELM_EYE_HEIGHT,1,25),
    provisionDays:param('provisionDays',getShipParts(SHIP_ID).loading.provisionDays,0,120),cargoTonnes:param('cargoTonnes',0,0,100),
    rowingEffort:param('rowingEffort',(!moorFastOnLoad&&Object.hasOwn(ROWING_DESIGNS,SHIP_ID))?0.72:0,0,1),rowingTurn:param('rowingTurn',0,-1,1),rowingCadence:param('rowingCadence',ROWING_DESIGNS[SHIP_ID]?.propulsion.cadence??.45,.12,ROWING_DESIGNS[SHIP_ID]?.propulsion.maxCadence??.70),
    x:param('boatX',cam.x,-1e7,1e7),z:param('boatZ',cam.z,-1e7,1e7),rudderTarget: param('boatRudder', 0, -35, 35), rudder: param('boatRudder', 0, -35, 35), yawRate: 0,
    heave: 0, pitch: 0, roll: 0, revision: 0, target: { heave: 0, pitch: 0, roll: 0 },
    waveSlopeX: 0, waveSlopeZ: 0, waveSampleTime: -1, waveRevision: -1,
  };
  bindVesselModel(boat);
  boat.hydrodynamics=boatHydrodynamics(boat.length,boat.beam,boat.provisionDays,boat.cargoTonnes,boat.modelId);
  boat.heave=-boat.hydrodynamics.sinkage;
  if(BROADSIDE_SCENARIO)boat.surgeVelocity=boat.speed*KNOT_TO_MPS;
  if(terrain&&LAND_STAGE){
    if(!qs.has('boatX')&&!qs.has('boatZ')&&!qs.has('cam')&&!qs.has('boatHeading')&&Number.isFinite(terrain.views?.[LAND_STAGE]?.heading)){
      boat.heading=terrain.views[LAND_STAGE].heading;
    }
    const start=terrain.safeStart({x:boat.x,z:boat.z,heading:boat.heading},boat);boat.x=start.x;boat.z=start.z;
    if(boat.enabled){cam.x=boat.x;cam.z=boat.z;}
    if(terrain.region&&!qs.has('astroLat')&&!qs.has('astroLon')){
      try{
        const astroPatch={latitude:terrain.region.latitude,longitude:terrain.region.longitude};
        // Align starting UTC time to ~09:30 local solar morning when no explicit ?date= was requested,
        // so Asian and American ports never boot into "First watch / Polaris sight" under a sunlit sky.
        if(!qs.has('date')&&astronomy.state?.date){
          const d0=new Date(astronomy.state.date);
          if(Number.isFinite(d0.getTime())){
            const targetUtcH=((9.5-(terrain.region.longitude||0)/15)%24+24)%24;
            const hh=Math.floor(targetUtcH),mm=Math.round((targetUtcH-hh)*60);
            d0.setUTCHours(hh,mm,0,0);
            astroPatch.date=d0.toISOString();
          }
        }
        astronomy.set(astroPatch,boat);
      }catch{/* ignore */}
    }
  }
  boat.astronomy=astronomy.state;
  const placeCompanionVesselInWater=(esc,idx)=>{
    if(!terrain||!LAND_STAGE||esc.dormantEncounter)return;
    const L=Math.max(boat.length,esc.asset.model.runtime.length),formation=esc.formation;
    const minSep=Math.max(48,(boat.length+esc.boat.length)*0.85);
    const isSeparatedFromFleet=(px,pz)=>{
      if(Math.hypot(px-boat.x,pz-boat.z)<minSep)return false;
      for(let j=1;j<=idx;j++){
        const prev=vessels[j];
        if(!prev||prev===esc||prev.dormantEncounter||!prev.boat)continue;
        if(Math.hypot(px-prev.boat.x,pz-prev.boat.z)<minSep*0.85)return false;
      }
      return true;
    };
    const baseHeading=Number.isFinite(boat.heading)?boat.heading:0;
    for(const angOff of [0,-30,30,-65,65,-105,105,150,-150,180]){
      const hRad=((baseHeading+angOff)*Math.PI)/180;
      const fwdX=Math.sin(hRad),fwdZ=-Math.cos(hRad);
      const rightX=Math.cos(hRad),rightZ=Math.sin(hRad);
      const cand={
        x:boat.x-fwdX*(L*formation.trail)+rightX*(L*formation.side),
        z:boat.z-fwdZ*(L*formation.trail)+rightZ*(L*formation.side),
        heading:baseHeading,
      };
      const start=terrain.safeStart(cand,esc.boat);
      if(isSeparatedFromFleet(start.x,start.z)){
        esc.boat.x=start.x;esc.boat.z=start.z;esc.boat.heading=baseHeading;
        return;
      }
    }
    const hRad=(baseHeading*Math.PI)/180;
    const sideSign=(formation.side??1)>=0?1:-1;
    const fallback=terrain.safeStart({
      x:boat.x+Math.cos(hRad)*sideSign*Math.max(minSep,L*1.3),
      z:boat.z+Math.sin(hRad)*sideSign*Math.max(minSep,L*1.3),
      heading:baseHeading,
    },esc.boat);
    esc.boat.x=fallback.x;esc.boat.z=fallback.z;esc.boat.heading=baseHeading;
  };
  let followerEnabled=vessels.slice(1).some(v=>!v.dormantEncounter);
  let squadronGunneryOrders=qs.get('squadronGuns')==='1'||vessels.slice(1).some(v=>!v.dormantEncounter&&v.faction==='enemy');
  const shouldSquadronObeyGunnery=()=>followerEnabled&&(squadronGunneryOrders||vessels.slice(1).some(v=>v.faction==='enemy'));
  boat.isPlayerVessel=true;
  boat.colors=qs.get('colors')||DEFAULT_SHIP_COLORS;
  if(qs.get('view')==='crows-nest')setBoatViewStation(boat,'crows-nest');
  boat.followingShip=followerEnabled;boat.fleet=fleetConfig;vessels[0].boat=boat;vessels[0].faction='friendly';
  boat.partAssembly=vessels[0].asset.partAssembly;
  const reqEnemyColors=qs.get('enemyColors')&&SHIP_COLORS[qs.get('enemyColors')]?qs.get('enemyColors'):'jolly-roger';
  const reqEnemyName=(qs.get('enemyName')||'').trim();
  const reqConsortNames=(qs.get('consortNames')||'').split(',').map(s=>s.trim()).filter(Boolean);
  let friendlyConsortIdx=0;
  const defaultFriendlyConsortName=(modelId,colorsId,seq)=>{
    if(colorsId==='jolly-roger')return seq===0?'Corsair Consort':`Corsair Consort ${seq+1}`;
    if(colorsId==='portugal')return modelId==='pinta'?'Caravela Bérrio':modelId==='nina'?'Caravela Escorta':'Nau Consorte';
    if(colorsId==='england')return modelId==='victory'?'HMS Consort':'Escort Brig';
    if(colorsId==='indigenous-confederacy')return 'Allied Consort';
    if(modelId==='arab-dhow')return 'Monsoon Dhow';
    if(modelId==='ottoman-xebec')return 'Imperial Xebec';
    if(modelId==='asian-junk')return 'Ming Junk';
    return modelId==='pinta'?'Carabela Escolta':modelId==='nina'?'Carabela Auxiliar':'Consort Vessel';
  };
  for(const [idx,v] of vessels.slice(1).entries()){
    const L=Math.max(boat.length,v.asset.model.runtime.length),formation=v.formation;
    v.faction=normalizeVesselFaction(v,{broadside:BROADSIDE_SCENARIO,index:idx});
    v.boat=copyVessel(boat,{id:v.id,modelId:v.modelId,distance:L*formation.trail,side:L*formation.side});
    v.boat.faction=v.faction;
    v.boat.colors=v.faction==='enemy'?reqEnemyColors:(boat.colors||DEFAULT_SHIP_COLORS);
    v.boat.battleColors=v.faction==='enemy'?reqEnemyColors:(boat.colors||DEFAULT_SHIP_COLORS);
    v.boat.partAssembly=v.asset.partAssembly;
    if(v.faction==='enemy'){
      if(!v.boat.shipName){
        v.boat.shipName=reqEnemyName||(v.modelId==='victory'?(reqEnemyColors==='castile'?'Santísima Trinidad':'Hostile First-Rate'):v.modelId==='santa-maria'?'Hostile Carrack':v.modelId==='pinta'?'Hostile Caravel':'Corsair Adversary');
      }
    }else if(!v.boat.shipName){
      const explicitName=reqConsortNames[friendlyConsortIdx];
      v.boat.shipName=explicitName||defaultFriendlyConsortName(v.modelId,v.boat.colors,friendlyConsortIdx);
      friendlyConsortIdx++;
    }
    if(BROADSIDE_SCENARIO){
      v.boat.surgeVelocity=boat.surgeVelocity;
    }
    if(v.dormantEncounter){
      v.boat.showProw=false;
      v.boat.x=boat.x+50000;
      v.boat.z=boat.z+50000;
    }else{
      v.boat.showProw=true;
    }
    v.boat.onSurrender=(surrenderedBoat,dmg,reason)=>{
      const shipTitle=surrenderedBoat.shipName||v.asset?.model?.name||v.id||'Enemy vessel';
      const msg=`🏳️ ${shipTitle} has struck her colors and hoisted the white flag of surrender! (${reason})`;
      sceneAudio.event?.({type:'enemy-voice',action:'surrender',position:[surrenderedBoat.x??0,(surrenderedBoat.heave??0)+2,surrenderedBoat.z??0]},surrenderedBoat);
      voyageCtl?.logExternal?.(msg,'combat');
      combatHud?.pushFeedback?.(`🏳️ ${shipTitle} STRUCK HER COLORS! Click Claim Prize (within 240 m) or close to board!`,'victory',performance.now());
      gunControls?.update?.();
      helm?.update?.(performance.now(),true);
    };
    v.follower=createFollower(formation,{
      faction:v.faction,
      salvoDelay:BROADSIDE_SCENARIO&&v.faction==='enemy'?8.0:0,
    });
    if(!v.dormantEncounter&&terrain&&LAND_STAGE)placeCompanionVesselInWater(v,idx+1);
  }
  const makeGunneryOptions=(ownerBoat,prefix='')=>({
    autoReload:true,
    deferSeaCollision:ownerBoat===boat,
    waterHeight:()=>ownerBoat.target?.heave??0,
    muzzleBlock:ownerBoat===boat?(gun,pose)=>{
      if(!gunportSafety){ensureGunportSafetyDeferred();return null;}
      const r=gunportSafety.block(gun,pose,ownerBoat.gunnery.time,ownerBoat.revision);
      return r==='Checking sea at gunports'&&(BROADSIDE_SCENARIO||ownerBoat.gunnery.queue.length>0)?null:r;
    }:()=>null,
    getVessels:()=>vessels,
    getTerrain:()=>terrain,
    onOrder:(id,b)=>{
      // The captain's recorded orders are for gun crews.
      if(ownerBoat.gunnery?.guns?.[0]?.kind!=='bow'){
        if(ownerBoat.faction==='enemy'){
          if((id==='fire-port'||id==='fire-starboard')&&Math.hypot((ownerBoat.x??0)-cam.x,(ownerBoat.z??0)-cam.z)<95&&simElapsed-(ownerBoat._lastEnemyVoiceAt??-Infinity)>=75){
            ownerBoat._lastEnemyVoiceAt=simElapsed;
            sceneAudio?.event?.({type:'enemy-voice',action:'fire',order:id,position:[ownerBoat.x??0,(ownerBoat.heave??0)+2,ownerBoat.z??0]},ownerBoat);
          }
        }else{
          sceneAudio?.gunneryOrder?.(id,b);
        }
      }
      if(BROADSIDE_SCENARIO&&ownerBoat===boat&&(id==='fire-port'||id==='fire-starboard')){
        if(typeof setCaptainOpen==='function')setCaptainOpen(false);
        for(const v of vessels.slice(1)){
          if(v.faction!=='enemy'||!v.gunnery)continue;
          if(v.follower)v.follower.salvoDelay=0;
          const oppSide=id==='fire-port'?'starboard':'port';
          if(!v.gunnery.ordered&&!v.gunnery.state.queue.length){
            v.gunnery.readyAtQuarters(oppSide);
            if(v.crew)manGunStationsImmediate(v.crew.state,v.boat);
            v.gunnery.fire(oppSide);
          }
        }
      }
    },
    onEvent:event=>{
      if(ownerBoat.faction==='enemy'&&(event.type==='give-fire'||event.type==='ready')){
        // Enemy ships do not spam vocal fire orders on every single gun discharge
      }else{
        sceneAudio.gunneryEvent(event);
      }
      // An arrow makes no smoke, plume or splinters.
      if(isArrowAmmo(event.ammo)){if(event.type==='impact'){gunControls?.update?.();helm?.update?.(performance.now(),true);}return;}
      if(!gunEffects)ensureGunneryEffectsDeferred();
      const shotKey=prefix+event.shotId;
      if(event.type==='shot'){
        gunEffects?.emitShot({...event,id:shotKey,chargeKg:event.mass*.3});
        const mp=event.position??event.muzzle;
        if(Array.isArray(mp))localLights?.emitFlash(mp[0],mp[1],mp[2],Math.min(2.2,0.9+(event.mass??4)*0.08));
      }
      else if(event.type==='impact'&&event.kind==='water'){
        gunEffects?.emitImpact({...event,id:shotKey,position:event.surfacePosition,massKg:event.mass});
        if(event.timberCrumble)gunEffects?.emitImpact({...event,id:shotKey+'-debris',position:event.surfacePosition,massKg:event.mass,kind:'ship'});
        emitCannonWaterWaves(shotKey,event,Math.max(0,ownerBoat.gunnery.time-event.time));
        if(ownerBoat===boat&&combatHud?.visible&&Array.isArray(event.surfacePosition)){
          const encV=getEncounterVessel(),tb=encV?.boat;
          if(tb&&!encV.dormantEncounter&&tb.showProw!==false){
            const shotRangeM=Math.hypot(event.surfacePosition[0]-boat.x,event.surfacePosition[2]-boat.z);
            const targetRangeM=Math.hypot((tb.x??0)-boat.x,(tb.z??0)-boat.z);
            const ev=formatCombatShotEvent({kind:'splash',rangeM:shotRangeM,targetRangeM,shortByM:targetRangeM-shotRangeM},{targetName:tb.shipName||'Enemy'});
            if(ev)combatHud.pushFeedback(ev.text,ev.tone,performance.now());
          }
        }
      }else if(event.type==='impact'){
        const rep=event.damageReport;
        const boostMass=rep?.magazineExploded?Math.max(120,event.mass*14):rep?.silenced?Math.max(45,event.mass*4):event.mass;
        gunEffects?.emitImpact({...event,id:shotKey,position:event.surfacePosition,massKg:boostMass,kind:event.kind});
        if(rep?.magazineExploded){
          for(let k=1;k<=3;k++){
            gunEffects?.emitImpact({...event,id:`${shotKey}-mag-${k}`,position:[event.surfacePosition[0]+(k-2)*3.5,event.surfacePosition[1]+k*1.8,event.surfacePosition[2]+((k%2)?2.8:-2.8)],massKg:95,kind:'building'});
          }
        }
        if(rep&&combatHud){
          if(ownerBoat===boat){
            const ev=formatCombatShotEvent(rep,{isOwnHit:false,targetName:rep.targetName||getEncounterVessel()?.boat?.shipName||'Enemy'});
            if(ev)combatHud.pushFeedback(ev.text,ev.tone,performance.now());
          }else if(rep.kind==='ship'&&(event.target===boat||rep.targetBoat===boat||rep.targetId==='player'||(Array.isArray(event.surfacePosition)&&Math.hypot(event.surfacePosition[0]-boat.x,event.surfacePosition[2]-boat.z)<Math.max(boat.length??22,28)))){
            const ev=formatCombatShotEvent(rep,{isOwnHit:true});
            if(ev)combatHud.pushFeedback(ev.text,ev.tone,performance.now());
          }
        }
        gunControls?.update?.();helm?.update?.(performance.now(),true);
      }
    },
  });
  const pendingSplashWaves=[];
  const emitCannonWaterWaves=(shotKey,event,age=0)=>{
    const sx=event.surfacePosition?.[0]??0,sz=event.surfacePosition?.[2]??0;
    const rad=Math.max(0.24,(event.radius??0.09)*2.4);
    const vy=event.velocity?.[1]??-45;
    const spd=Math.max(14,-vy,Math.hypot(event.velocity?.[0]??0,vy,event.velocity?.[2]??0)*0.65);
    const mass=event.mass??10.9;
    surfaceWaves.emit({source:'roundshot',id:shotKey,kind:'entry',x:sx,z:sz,
      radiusMetres:rad,closingSpeed:spd,velocity:event.velocity??[0,-spd,0],massKg:mass,age});
    pendingSplashWaves.push({
      dueTime:(typeof simTime==='number'?simTime:0)+0.36,
      id:shotKey+'-plume',
      x:sx,
      z:sz,
      radiusMetres:Math.max(0.32,rad*1.28),
      closingSpeed:Math.max(11,spd*0.76),
      velocity:[0,-Math.max(11,spd*0.76),0],
      massKg:mass*0.9,
    });
  };
  const shipGuns=createShipGunnery(boat,makeGunneryOptions(boat,''));
  {
    const origPrepare=shipGuns.prepare.bind(shipGuns);
    const origFire=shipGuns.fire.bind(shipGuns);
    const origFireLoaded=shipGuns.fireLoaded.bind(shipGuns);
    const origSetFireAtWill=shipGuns.setFireAtWill.bind(shipGuns);
    const origCease=shipGuns.cease.bind(shipGuns);
    const origStandDown=shipGuns.standDown.bind(shipGuns);
    const origSetAmmo=shipGuns.setAmmo.bind(shipGuns);
    const origSetElevation=shipGuns.setElevation.bind(shipGuns);
    const origSetTraverse=shipGuns.setTraverse.bind(shipGuns);
    const origTrainOnTarget=shipGuns.trainOnTarget.bind(shipGuns);
    const wakeGunnery=()=>{if(isWebKit&&(!gunEffects||!gunSea||!gunportSafety))ensureGunneryDeferred();};
    shipGuns.prepare=side=>{wakeGunnery();const ok=origPrepare(side);if(shouldSquadronObeyGunnery())commandFriendlyFleet(vessels,{type:'prepare',side});return ok;};
    shipGuns.fire=(side,opts)=>{wakeGunnery();const ok=origFire(side,opts);if(shouldSquadronObeyGunnery())commandFriendlyFleet(vessels,{type:opts?.allowPartial?'fire-loaded':'fire',side});return ok;};
    shipGuns.fireLoaded=side=>{wakeGunnery();const ok=origFireLoaded(side);if(shouldSquadronObeyGunnery())commandFriendlyFleet(vessels,{type:'fire-loaded',side});return ok;};
    shipGuns.setFireAtWill=(enabled,side)=>{if(enabled)wakeGunnery();const ok=origSetFireAtWill(enabled,side);if(shouldSquadronObeyGunnery())commandFriendlyFleet(vessels,{type:'fire-at-will',enabled,side});return ok;};
    shipGuns.cease=()=>{origCease();if(shouldSquadronObeyGunnery())commandFriendlyFleet(vessels,{type:'cease'});};
    shipGuns.standDown=()=>{origStandDown();if(shouldSquadronObeyGunnery())commandFriendlyFleet(vessels,{type:'stand-down'});};
    shipGuns.setAmmo=type=>{const next=origSetAmmo(type);if(shouldSquadronObeyGunnery())commandFriendlyFleet(vessels,{type:'ammo',ammo:next});return next;};
    shipGuns.setElevation=deg=>{const next=origSetElevation(deg);if(shouldSquadronObeyGunnery())commandFriendlyFleet(vessels,{type:'elevation',elevation:next});return next;};
    shipGuns.setTraverse=deg=>{const next=origSetTraverse(deg);if(shouldSquadronObeyGunnery())commandFriendlyFleet(vessels,{type:'traverse',traverse:next});return next;};
    shipGuns.trainOnTarget=side=>{const res=origTrainOnTarget(side);if(shouldSquadronObeyGunnery())commandFriendlyFleet(vessels,{type:'train-target',side});return res;};
  }
  vessels[0].gunnery=shipGuns;
  for(const v of vessels.slice(1)){
    v.gunnery=createShipGunnery(v.boat,makeGunneryOptions(v.boat,v.id+'-'));
    if(v.consortMeta&&v.boat){
      v.boat.shipName=v.consortMeta.name||v.boat.shipName;
      if(v.consortMeta.colors)setVesselColors(v.boat,v.consortMeta.colors);
      if(Number.isFinite(v.consortMeta.hullIntegrity)&&v.boat.damage)setVesselHullIntegrity(v.boat.damage,v.consortMeta.hullIntegrity);
    }
  }
  if(continuedCareer?.career?.refits)applyRefitsToBoat(boat,continuedCareer.career.refits);
  const isPortHostileToVessel=vessel=>Boolean(vessel===vessels[0]&&careerPort?.here?.crown&&isCrownHostile(careerPort.ledger,careerPort.here.crown));
  const showShoreShot=(prefix,event)=>{
    sceneAudio.gunneryEvent(event);
    if(!gunEffects)ensureGunneryEffectsDeferred();
    const shotKey=prefix+event.shotId;
    if(event.type==='shot'){
      gunEffects?.emitShot({...event,id:shotKey,chargeKg:event.mass*.3});
      const mp=event.position??event.muzzle;
      if(Array.isArray(mp))localLights?.emitFlash(mp[0],mp[1],mp[2],Math.min(2.2,0.9+(event.mass??4)*0.08));
    }
    else if(event.type==='impact'&&event.kind==='water'){
      gunEffects?.emitImpact({...event,id:shotKey,position:event.surfacePosition,massKg:event.mass});
      if(event.timberCrumble)gunEffects?.emitImpact({...event,id:shotKey+'-debris',position:event.surfacePosition,massKg:event.mass,kind:'ship'});
      emitCannonWaterWaves(shotKey,event,0);
    }else if(event.type==='impact'){
      gunEffects?.emitImpact({...event,id:shotKey,position:event.surfacePosition,massKg:event.mass,kind:event.kind});
    }
  };
  let activePortRef=terrain?.port??null;
  let portGunnery=activePortRef?createPortGunnery(activePortRef,{
    getVessels:()=>followerEnabled?vessels:[vessels[0]],
    getTerrain:()=>terrain,
    isHostileVessel:isPortHostileToVessel,
    onEvent:event=>showShoreShot('port-',event),
  }):null;
  const freeCannon=createFreeCannon({
    getVessels:()=>[...(followerEnabled?vessels:[vessels[0]]),...(terrain?.tradeVessels?.getTargetVessels?.()??[])],
    getTerrain:()=>terrain,
    // No muzzle smoke or flash: at the camera they would hide what is being shot at.
    onEvent:event=>{if(event.type==='shot')sceneAudio.gunneryEvent(event);else showShoreShot('free-',event);},
  });
  window.oceanFreeCannon=freeCannon;
  // A region is some 8 km across: its centre this far off leaves the ship in open water.
  const DUEL_COAST_OFFSET_M=12000;
  // The free camera's keys, left to the player while he flies it over the duel. Space and F are the duel's.
  const DUEL_FLY_KEYS=new Set(['KeyW','KeyA','KeyS','KeyD','KeyQ','KeyE','KeyC','ShiftLeft','ShiftRight']);
  const castleDuel=createCastleDuelController({
    getTerrain:()=>terrain,
    // At open sea the duel's place is raised in its year well clear of the ship, and taken away when it ends.
    ensureTerrain:place=>terrain?Promise.resolve(null):spawnTerrainLate({region:{id:place.port,name:place.name,latitude:place.latitude,longitude:place.longitude},year:place.year,placement:{x:boat.x+DUEL_COAST_OFFSET_M,z:boat.z}}),
    disposeTerrain:raised=>disposeTerrainLate(raised),
    getCamera:()=>cam,
    setCameraMode:mode=>setCameraMode(mode),
    saveScene:()=>saveDuelScene(),
    restoreScene:saved=>restoreDuelScene(saved),
    getSunElevation:()=>astronomy.mode==='astronomy'?(astronomy.state?.sun?.altitude??P.sunElev):P.sunElev,
    setSunElevation:elev=>setManualSun(elev,P.sunAzim),
    onShoreShot:showShoreShot,
    onNotice:text=>voyageCtl?.showToast?.(text,7),
  });
  window.castleDuel=castleDuel;
  if(qs.get('ammo'))for(const v of vessels)v.gunnery.setAmmo?.(qs.get('ammo'));
  if(BROADSIDE_SCENARIO&&qs.get('gunsReady')!=='0'){
    shipGuns.readyAtQuarters(BROADSIDE_SIDE);
    if(crew)manGunStationsImmediate(crew.state,boat);
    const companionSide=BROADSIDE_SIDE==='port'?'starboard':'port';
    for(const v of vessels.slice(1)){
      v.gunnery.readyAtQuarters(companionSide);
      if(v.crew)manGunStationsImmediate(v.crew.state,v.boat);
    }
  }
  // Hung on her too, so a ball meets her iron where it lies (js/gunnery-control.js shipIronWhereItLies).
  for(const v of vessels)v.boat.anchorState=v.anchor=createAnchorState(v.boat,{source:'anchor:'+v.id,onSurfaceEvent:event=>surfaceWaves.emit(event)});
  for(const v of vessels)if(v.rowingWater)v.boat.rowingWater=v.rowingWater;
  // Refresh the entry level from the latest local wave probe throughout the fall.
  let sceneAudio=null;
  const anchor=vessels[0].anchor,anchorEnvironment={terrain,settings:P,waterHeight:()=>boat.target.heave};
  const dockingBoarding=createDockingBoardingState(boat,{
    company:crew?.state??null,
    getAdditionalVessels:()=>followerEnabled?vessels.slice(1).filter(v=>v?.boat?.showProw):[],
    getCombatBonus:()=>firstMateBonuses(firstMate).combatBonus,
    onEvent:ev=>{
      sceneAudio?.event?.(ev,ev.vessel?.boat??boat);
      if(ev.type==='vessel-captured'){
        const baseCoin=NEW_WORLD_ERA.prizeCoin[ev.captureMethod==='boarded-and-fought'?'fought':'surrendered'];
        const intact=prizeIntegrityBonus(baseCoin,ev.vessel?.boat?.damage?.hullIntegrity??1);
        ev.plunder=ev.plunder||{};
        ev.plunder.coin=intact.total;
        ev.plunder.intactBonus=intact.bonus;
        ev.plunder.coinLabel=intact.bonus>0
          ?`${careerMoney(NEW_WORLD_ERA.currency,intact.total)} (+${careerMoney(NEW_WORLD_ERA.currency,intact.bonus)} intact prize)`
          :careerMoney(NEW_WORLD_ERA.currency,intact.total);
        if(typeof openPrizeTakenDisposition==='function'){
          openPrizeTakenDisposition(ev.vessel,ev.plunder);
        }else if(voyageCtl?.presentPrizeDisposition){
          voyageCtl.presentPrizeDisposition(ev.vessel,ev.plunder);
        }else if(voyageCtl?.voyage?.provisions){
          const p=ev.plunder;
          voyageCtl.voyage.provisions.water=Math.min(90,(voyageCtl.voyage.provisions.water??30)+(p?.waterDays??10));
          voyageCtl.voyage.provisions.food=Math.min(120,(voyageCtl.voyage.provisions.food??40)+(p?.foodDays??14));
        }
        voyageCtl?.logExternal?.(`🏴 ${ev.state.statusText}`,'combat');
      }else if(ev.type==='boarding-repulsed'||ev.type==='boarding-abandoned'){
        voyageCtl?.logExternal?.(`⚔️ ${ev.state.statusText}`,'combat');
      }else if(ev.type==='dock-complete'||ev.type==='cast-off-complete'){
        voyageCtl?.logExternal?.(`🪢 ${ev.state.statusText}`,'order');
      }
      if(typeof updateCrewUI==='function')updateCrewUI();
      helm?.update?.(performance.now(),true);
    },
  });
  window.oceanDockingBoarding=dockingBoarding;
  applyPrizeDisposition=(disposition,targetVessel,plunder)=>{
    const prize=targetVessel||getEncounterVessel();
    const normDisp=disposition==='plunder'?'impress-plunder':disposition==='sink'?'scuttle-repair':disposition;
    const res=dockingBoarding.resolvePrizeDisposition(prize,normDisp,{
      voyage:voyageCtl?.voyage,
      playerVessel:vessels[0],
    });
    if(res?.ok){
      if(normDisp!=='gift-indigenous'&&plunder?.coin)careerPort?.earn?.(plunder.coin,{prize:true});
      // Salvage powder and shot from the captured ship's magazine!
      if(boat.magazine&&(normDisp==='impress-plunder'||normDisp==='scuttle-repair'||normDisp==='ally')){
        boat.magazine.powderKg=+Math.min(boat.magazine.initialPowderKg,(boat.magazine.powderKg??0)+160).toFixed(1);
        boat.magazine.powderFraction=boat.magazine.initialPowderKg>0?+(boat.magazine.powderKg/boat.magazine.initialPowderKg).toFixed(4):0;
        boat.magazine.barrelsRemaining=Math.ceil(boat.magazine.powderKg/(boat.magazine.barrelMassKg||40.8));
        if(boat.magazine.rounds&&boat.magazine.initialRounds){
          for(const k of ['round','chain','grape'])boat.magazine.rounds[k]=Math.min(boat.magazine.initialRounds[k]??0,(boat.magazine.rounds[k]??0)+12);
        }
      }
      if(normDisp==='impress-plunder'){
        const extraTimber=Math.max(4,Math.round(plunder?.cargoTonnes??8));
        boat.rawMaterialsTonnes=(boat.rawMaterialsTonnes??0)+extraTimber;
      }
      // Persist prize consort in career.fleet when adding as ally!
      if(normDisp==='ally'&&prize?.boat&&careerPort){
        const added=careerPort.addPrizeConsort({
          modelId:prize.modelId||SHIP_ID,
          name:prize.boat.shipName||prize.asset?.model?.name||'Prize Consort',
          colors:boat.colors||'portugal',
          hullIntegrity:prize.boat.damage?.hullIntegrity??0.8,
          rigIntegrity:prize.boat.damage?.rigIntegrity??0.8,
        });
        if(!added?.ok&&added?.reason==='fleet-full'){
          voyageCtl?.showToast?.('Squadron already at maximum 3 consorts — prize sails independently.',6);
        }
      }
      // Crown standing adjustments for piracy, privateering under marque, or suppressing corsairs.
      if(careerPort&&prize?.boat){
        const victimCrown=crownFromShipColors(prize.boat.colors);
        if(victimCrown){
          const marques=careerPort.ledger?.marques??{};
          const rivalMarque=Object.keys(marques).find(c=>marques[c]&&c!==victimCrown);
          if(rivalMarque){
            careerPort.adjustStanding(rivalMarque,6,`Captured ${victimCrown} prize under Letter of Marque`);
            careerPort.adjustStanding(victimCrown,-15,`Privateered ${victimCrown} vessel`);
          }else{
            careerPort.adjustStanding(victimCrown,-25,`Piracy against ${victimCrown} shipping`);
          }
        }else{
          const localCrown=careerPort.here?.crown??'portugal';
          careerPort.adjustStanding(localCrown,6,'Captured corsair / hostile vessel');
        }
      }
      const takenAt=voyageCtl?.voyage?.true;
      const takenGeo=Number.isFinite(takenAt?.lat)&&Number.isFinite(takenAt?.lon)?{lat:takenAt.lat,lon:takenAt.lon}:(g=>({lat:g.latitude,lon:g.longitude}))(geoOfBoat());
      careerPort?.recordCombatVictory?.({shipName:prize?.boat?.shipName||prize?.name||'Hostile sail',...takenGeo});
      if(careerPort&&careerStore.owned())careerStore.write({career:careerPort.ledger});
      const coinNote=normDisp!=='gift-indigenous'&&plunder?.coinLabel?` · +${plunder.coinLabel}`:'';
      voyageCtl?.showToast?.(`${res.summary}${coinNote}`,9);
      combatHud?.pushFeedback?.(`${res.summary}${coinNote}`,'victory',performance.now());
      if(dockingBoarding.state.mooringPhase!=='clear')dockingBoarding.castOff();
      if(typeof refreshCrewRosterDOM==='function')refreshCrewRosterDOM();
      if(typeof updateCrewUI==='function')updateCrewUI();
      gunControls?.update?.();
      helm?.update?.(performance.now(),true);
    }
    return res;
  };
  openPrizeTakenDisposition=(targetVessel,plunder={})=>{
    const prize=targetVessel||getEncounterVessel();
    if(!prize?.boat)return null;
    const tb=prize.boat;
    const shipName=tb.shipName||prize.asset?.model?.name||'Captured Vessel';
    const flagInfo=getShipColorsInfo?.(tb.battleColors||tb.colors);
    const flag=flagInfo?.label||(tb.faction==='enemy'?'Hostile Sail':'Foreign Vessel');
    const hullPct=Math.round((tb.damage?.hullIntegrity??0.75)*100);
    const baseCoin=Number.isFinite(plunder?.coin)?plunder.coin:NEW_WORLD_ERA.prizeCoin.surrendered;
    const intact=Number.isFinite(plunder?.coin)?{total:plunder.coin,bonus:plunder.intactBonus??0}:prizeIntegrityBonus(baseCoin,tb.damage?.hullIntegrity??0.75);
    const coinLabel=plunder?.coinLabel||(intact.bonus>0
      ?`${careerMoney(NEW_WORLD_ERA.currency,intact.total)} (+${careerMoney(NEW_WORLD_ERA.currency,intact.bonus)} intact prize)`
      :careerMoney(NEW_WORLD_ERA.currency,intact.total));
    const consortCount=careerPort?.ledger?.fleet?.length??0;
    const canCommissionConsort=Boolean(consortCount<FLEET_MAX_CONSORTS);
    return showPrizeTakenCard(document.body,{
      shipName,
      flag,
      hullPct,
      plunder:{...plunder,coin:intact.total,intactBonus:intact.bonus,coinLabel},
      canCommissionConsort,
      consortCount,
      consortMax:FLEET_MAX_CONSORTS,
      coinLabel,
      onCommission:()=>applyPrizeDisposition('ally',prize,{...plunder,coin:Math.round(intact.total*0.5),coinLabel:careerMoney(NEW_WORLD_ERA.currency,Math.round(intact.total*0.5))}),
      onRansomPlunder:()=>applyPrizeDisposition('impress-plunder',prize,{...plunder,coin:intact.total,intactBonus:intact.bonus,coinLabel}),
      onSinkSalvage:()=>applyPrizeDisposition('scuttle-repair',prize,{...plunder,coin:Math.round(intact.total*0.35),coinLabel:careerMoney(NEW_WORLD_ERA.currency,Math.round(intact.total*0.35))}),
    });
  };
  dockingBoarding.state.getLineEnv=()=>({terrain,portLabel:terrain?.region?.name});
  const dolphinVessels=vessels.map(v=>v.boat),dolphinPlayer=[boat];
  window.oceanFleet={vessels,config:fleetConfig,wakes:wakePool,renderAssets};
  // For the review and perf scripts, which aim at and fire on buildings.
  Object.defineProperties(window.oceanFleet,{terrain:{get:()=>terrain},orbit:{get:()=>shipOrbit},freeCam:{value:cam},portDamage:{value:portDamage},camera:{value:cam}});

  let hullFlood=isWebKit?null:await createHullFlood({device,frameUBO,envCubeView,sampler:sampClamp,shader,format:HDR,samples:MSAA});
  if(hullFlood)for(const v of vessels)v.flood=hullFlood.vessel(v.holesUBO,v.hullUBO);
  let deferredHullFloodP=null;
  const ensureHullFloodDeferred=()=>{
    if(hullFlood)return Promise.resolve(hullFlood);
    if(!deferredHullFloodP){
      deferredHullFloodP=createHullFlood({device,frameUBO,envCubeView,sampler:sampClamp,shader,format:HDR,samples:MSAA}).then(made=>{
        if(gpuDeviceLost)return null;
        hullFlood=made;
        for(const v of vessels)v.flood??=hullFlood.vessel(v.holesUBO,v.hullUBO);
        return made;
      }).catch(err=>{deferredHullFloodP=null;console.error('Deferred hull flood init failed:',err);});
    }
    return deferredHullFloodP;
  };
  let webkitDeferredScheduled=false;
  const scheduleWebKitDeferredWaves=()=>{
    if(!isWebKit||webkitDeferredScheduled||gpuDeviceLost)return;
    webkitDeferredScheduled=true;
    const delayWave=ms=>new Promise(resolve=>{
      setTimeout(()=>{
        if(typeof requestIdleCallback==='function')requestIdleCallback(()=>resolve(),{timeout:120});
        else resolve();
      },ms);
    });
    const runWave=async tasks=>{
      if(gpuDeviceLost)return;
      await Promise.allSettled(tasks.map(fn=>Promise.resolve().then(fn)));
    };
    (async()=>{
      await delayWave(120);
      // On mobile, release the serialized scenery pipeline (forest -> meadow -> herds -> trade vessels) right after
      // Frame 0 is live on screen, and wait for forest+meadow before spawning extra post-frame waves so Jetsam peak
      // stays well below iOS limits.
      if(releaseMobileScenery){
        const release=releaseMobileScenery;releaseMobileScenery=null;release();
      }
      // Wave 1: sun shafts, Hi-Z (+ shore folk immediately on desktop; on mobile wait for scenery wave first)
      await runWave([
        ensureVolumetricShaftsDeferred,
        ensureContinuumHiZDeferred,
        ...(!isMobile?[ensureShoreFolkDeferred]:[]),
        ...(BROADSIDE_SCENARIO||CASTLES_SCENARIO?[ensureGunneryDeferred,ensureHullFloodDeferred]:[]),
      ]);
      if(isMobile){
        await Promise.resolve(terrain?.sceneryReady).catch(()=>{});
        await delayWave(250);
        await runWave([ensureShoreFolkDeferred]);
      }
      await delayWave(150);
      // Wave 2: ship water interaction, deck wash & bow spray
      await runWave([ensureInteractionsDeferred]);
      await delayWave(150);
      // Wave 3: crest spray, weather & underside hull contact audio
      await runWave([ensureSpindriftDeferred,ensureWeatherDeferred,ensureHullContactDeferred]);
      await delayWave(150);
      // Wave 4: gunnery probes & hull flooding
      await runWave([ensureGunSeaDeferred,ensureGunportSafetyDeferred,ensureHullFloodDeferred]);
      await delayWave(150);
      // Wave 5: gunnery VFX (smoke, flash, plumes, arcs, fire lights)
      await runWave([ensureGunneryEffectsDeferred]);
      await delayWave(150);
      // Wave 6: underwater medium/post & anchor splash
      await runWave([ensureUnderwaterDeferred,ensureAnchorsDeferred]);
      await delayWave(150);
      // Wave 7: dolphins wildlife & inactive ocean mode
      await runWave([()=>dolphins.load(),()=>(startsCoastal?ensureOpenOcean():ensureCoastalOcean())]);
    })();
  };
  let seaEventSerial=0;
  function seaEntry(position,{massKg=6,radiusMetres=.45,closingSpeed=4}={}){
    const id='sea-entry-'+(++seaEventSerial);
    gunEffects?.emitImpact({id,position:[position[0],0,position[2]],velocity:[0,-closingSpeed,0],massKg,kind:'water'});
    surfaceWaves.emit({source:'roundshot',id,kind:'entry',x:position[0],z:position[2],radiusMetres,closingSpeed,velocity:[0,-closingSpeed,0],massKg,age:0});
  }
  // What the rail and the sea do to a ship's people, told to whoever commands her.
  const crewSeaEvents=v=>event=>{
    const mine=v===playerVessel,name=event.sailor?.name??'A hand';
    if(event.type==='overboard-splash')seaEntry(event.position,{massKg:6,radiusMetres:.5,closingSpeed:5});
    if(event.type==='overboard'||event.type==='falling-from-aloft'||event.type==='fell-from-aloft'||event.type==='casualty-scream'||event.type==='mast-snap'){
      sceneAudio.event?.({...event,propagate:event.type==='casualty-scream'||event.type==='mast-snap'},v.boat);
    }
    if(!mine)return;
    if(event.type==='overboard'){
      const side=event.side>=0?'starboard':'larboard';
      voyageCtl?.note?.(event.alive
        ?`Man overboard! ${name} went over the ${side} side. Bring her close and slow to get a line to him.`
        :`${name}'s body went over the ${side} side.`,10);
    }else if(event.type==='fell-from-aloft'){
      const how=event.cause==='mast-fall'?'came down with the mast':'fell when the shrouds went slack';
      if(event.killed)voyageCtl?.note?.(`${name} ${how} and is dead on the deck.`,7);
      else if(event.hurt)voyageCtl?.note?.(`${name} ${how}, badly hurt.`,7);
    }else if(event.type==='hauled-aboard')voyageCtl?.note?.(`${name} hauled back aboard on a line, half drowned.`,7);
    else if(event.type==='drowned')voyageCtl?.note?.(`${name} is gone. The sea has him.`,7);
    refreshCrewRosterDOM?.();
  };
  // Water visibly working at any hole near the surface, and word to the master when she leaks.
  const holeRotation=[0,0,0];
  function updateHullHoleEffects(v,ship,dt){
    const holes=ship.damage?.holes;
    if(!holes?.length||!(dt>0))return;
    v.holeSprayIn=(v.holeSprayIn??0)-dt;
    v.leakNoticeIn=(v.leakNoticeIn??0)-dt;
    let flowing=0;
    for(const hole of holes)if(hole.flow>0)flowing++;
    if(flowing&&v===playerVessel&&v.leakNoticeIn<=0&&ship.showProw){
      v.leakNoticeIn=40;
      voyageCtl?.note?.(`She is making water through ${flowing} shot ${flowing===1?'hole':'holes'}. The carpenter's crew are plugging them.`,7);
    }
    if(v.holeSprayIn>0||!flowing||!ship.showProw)return;
    v.holeSprayIn=.5;
    let shown=0;
    for(const hole of holes){
      if(!(hole.flow>0)||Math.abs(hullHoleDepth(ship,hole))>hole.radius+.5)continue;
      boatRotate(holeRotation,hole.local[0],hole.local[1],hole.local[2],ship.heading*D2R,ship.pitch,ship.roll);
      seaEntry([ship.x+holeRotation[0],0,ship.z+holeRotation[2]],{massKg:.4,radiusMetres:hole.radius*1.6,closingSpeed:1.2});
      if(++shown>=2)break;
    }
  }

  const broadsideMidPan=BROADSIDE_SCENARIO&&followerEnabled?(vessels[1].boat.x-boat.x)*0.5:0;
  const portraitBroadsideScale=(typeof innerWidth==='number'&&typeof innerHeight==='number'&&innerWidth>0&&innerHeight>innerWidth)
    ?Math.min(1.85,1.08/Math.max(0.45,innerWidth/innerHeight)):1;
  const shipOrbit = { yaw:boat.heading*D2R+param('orbitYaw',BROADSIDE_SCENARIO?8:57.3,-360,360)*D2R,
    elevation:param('orbitElevation',BROADSIDE_SCENARIO?15:14.3,-ORBIT_LIMIT/D2R,ORBIT_LIMIT/D2R)*D2R,
    distance:param('orbitDistance',BROADSIDE_SCENARIO?Math.round(64*portraitBroadsideScale):shipAsset.model.geometry==='rowing-procedural-v1'||shipAsset.model.geometry==='later-sail-procedural-v1'?Math.max(12,shipAsset.model.runtime.length*1.6):SHIP_ID==='victory'?65:32,1,600),
    panX:param('orbitPanX',broadsideMidPan,-10000,10000),panY:param('orbitPanY',0,-10000,10000),panZ:param('orbitPanZ',0,-10000,10000),
    fleet:qs.get('fleetView')==='1',wildlife:qs.get('dolphinView')==='1',fleetZoom:1,radius:32 };
  const eyePosition = new Float32Array(3);
  const boatForward = new Float32Array(3), boatRight = new Float32Array(3), boatUp = new Float32Array(3);

  // Brass Spyglass optical zoom (4.4×) and Crow's Nest reticle overlay
  const BASE_FOV_Y = cam.fovY;
  const SPYGLASS_FOV_Y = 12.5 * D2R;
  let spyglassActive = false;
  let spyglassTracking = false;
  let spyglassYawOffset = 0;
  let spyglassPitchOffset = 0;
  let spyglassLandAim = null;
  let spyglassPrevCameraMode = null;
  let spyglassPrevStation = null;
  let spyglassPrevAshore = false;
  let spyglassPrevAshore3P = true;
  const boatViewYawOffset = () => (boat.enabled && boat.viewStation !== 'crows-nest') ? (boat.eyeSide ?? 1) * 15 * D2R : 0;

  function findSpyglassTargetVessel() {
    if (!followerEnabled) return null;
    let best = null, bestScore = Infinity;
    for (let i = 1; i < vessels.length; i++) {
      const v = vessels[i];
      if (!v || v.dormantEncounter || !v.boat?.showProw || v.boat?.damage?.sunk) continue;
      const dx = (v.boat.x ?? 0) - (boat.x ?? 0);
      const dz = (v.boat.z ?? 0) - (boat.z ?? 0);
      const dist = Math.hypot(dx, dz);
      const score = v.faction === 'enemy' ? dist : dist + 15000;
      if (score < bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  const spyglassStyle = document.createElement('style');
  spyglassStyle.textContent = `
    body.spyglass-active #voyage-hud {
      left: 14px !important;
      transform: none !important;
      right: auto !important;
      max-width: 390px !important;
      z-index: 25 !important;
    }
    body.spyglass-active #voyage-hud > .voyage-row:not(.voyage-clock) {
      display: none !important;
    }
  `;
  document.head.append(spyglassStyle);
  const spyglassOverlay = document.createElement('div');
  spyglassOverlay.id = 'spyglass-overlay';
  spyglassOverlay.hidden = true;
  spyglassOverlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:18;display:flex;flex-direction:column;justify-content:space-between;align-items:center;background:radial-gradient(circle at 50% 50%, rgba(16,24,28,0) 34%, rgba(28,20,10,0.42) 41%, rgba(8,6,4,0.92) 49%, rgba(4,3,2,0.98) 100%);';
  spyglassOverlay.innerHTML = `
    <div style="margin-top:88px;padding:6px 14px;border-radius:999px;background:rgba(18,14,9,0.82);border:1px solid rgba(218,176,96,0.55);color:#f3dfb6;font:600 12px/1.3 system-ui,sans-serif;letter-spacing:0.06em;text-transform:uppercase;box-shadow:0 4px 16px rgba(0,0,0,0.5);">🔭 Crow’s Nest Spyglass · 4.4× Optical</div>
    <div style="position:relative;width:min(72vmin,540px);height:min(72vmin,540px);border-radius:50%;border:3px solid rgba(214,168,82,0.72);box-shadow:inset 0 0 42px rgba(214,168,82,0.22), 0 0 0 2px rgba(40,28,12,0.9);">
      <div style="position:absolute;left:50%;top:8%;bottom:8%;width:1px;background:rgba(235,204,138,0.36);"></div>
      <div style="position:absolute;top:50%;left:8%;right:8%;height:1px;background:rgba(235,204,138,0.36);"></div>
      <div style="position:absolute;left:50%;top:50%;width:18px;height:18px;transform:translate(-50%,-50%);border:1px solid rgba(245,215,148,0.65);border-radius:50%;"></div>
    </div>
    <div id="spyglass-telemetry" style="margin-bottom:112px;padding:8px 16px;border-radius:10px;background:rgba(16,13,9,0.88);border:1px solid rgba(214,168,82,0.55);color:#f5e6c4;font:500 13px/1.4 system-ui,sans-serif;display:flex;gap:12px;align-items:center;pointer-events:auto;box-shadow:0 6px 20px rgba(0,0,0,0.55);">
      <span id="spyglass-readout">Scanning the horizon…</span>
      <button type="button" id="spyglass-close-btn" style="padding:4px 10px;border-radius:6px;border:1px solid rgba(214,168,82,0.6);background:rgba(214,168,82,0.18);color:#ffe9b8;cursor:pointer;font:600 12px system-ui,sans-serif;">Lower Glass (Z)</button>
    </div>
  `;
  document.body.append(spyglassOverlay);
  const spyglassReadoutEl = spyglassOverlay.querySelector('#spyglass-readout');
  const spyglassCloseBtn = spyglassOverlay.querySelector('#spyglass-close-btn');
  const spyglassTitleEl = spyglassOverlay.querySelector('div');

  function updateSpyglassReadout() {
    if (!spyglassActive || !spyglassReadoutEl) return;
    const touchSpy = isMobile || (typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches);
    if (spyglassCloseBtn) spyglassCloseBtn.textContent = touchSpy ? 'Lower Glass' : 'Lower Glass (Z)';
    const sweepHint = touchSpy ? 'Drag to sweep' : 'Drag mouse or ↑↓←→ to sweep';
    const targetV = spyglassLandAim ? null : findSpyglassTargetVessel();
    if (spyglassLandAim) {
      const dx = spyglassLandAim.x - (boat.x ?? 0), dz = spyglassLandAim.z - (boat.z ?? 0);
      const brgDeg = Math.round(((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360);
      spyglassReadoutEl.textContent = `Land · Range ${(Math.hypot(dx, dz) / 1000).toFixed(1)} km · Bearing ${brgDeg}° · Drag to sweep the coast`;
    } else if (targetV?.boat) {
      const tb = targetV.boat;
      const dx = (tb.x ?? 0) - (boat.x ?? 0), dz = (tb.z ?? 0) - (boat.z ?? 0);
      const distM = Math.round(Math.hypot(dx, dz));
      const brgDeg = Math.round(((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360);
      const hullPct = Math.round(((tb.damage?.hullIntegrity ?? 1) || 1) * 100);
      const colorsInfo = getShipColorsInfo(tb.colors);
      spyglassReadoutEl.textContent = `${tb.shipName || 'Sighted Vessel'} · ${colorsInfo.shortLabel} · Range ${distM} m · Bearing ${brgDeg}° · Hull ${hullPct}%`;
    } else if (ashore.on) {
      const lookBrg = Math.round(((cam.yaw / D2R) % 360 + 360) % 360);
      spyglassReadoutEl.textContent = `Ashore bearing ${lookBrg}° · ${sweepHint} the harbour`;
    } else {
      const lookBrg = Math.round((((boat.heading || 0) + ((cam.yaw + boatViewYawOffset()) / D2R)) % 360 + 360) % 360);
      spyglassReadoutEl.textContent = `Horizon bearing ${lookBrg}° · ${sweepHint} the horizon`;
    }
  }

  function aimCameraAtVessel(targetBoat, yawOffset = 0, pitchOffset = 0) {
    if (!targetBoat) return;
    setBoatViewStation(boat, 'crows-nest');
    if (typeof setCameraMode === 'function') setCameraMode('boat');
    else { cameraMode = 'boat'; boat.enabled = true; }
    stepBoatView(boat, 2.5);
    boatEyePosition(eyePosition, boat);
    cam.x = eyePosition[0]; cam.y = eyePosition[1]; cam.z = eyePosition[2];
    const tx = targetBoat.x ?? 0;
    const ty = targetBoat.aimY ?? (targetBoat.heave ?? 0) + Math.max(3.5, 2.2 * vesselVerticalScale(targetBoat));
    const tz = targetBoat.z ?? 0;
    const dx = tx - cam.x, dy = ty - cam.y, dz = tz - cam.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    const wx = dx / len, wy = dy / len, wz = dz / len;
    const h = (boat.heading || 0) * D2R, p = boat.pitch || 0, r = boat.roll || 0;
    const ch = Math.cos(h), sh = Math.sin(h);
    const cp = Math.cos(p), sp = Math.sin(p);
    const cr = Math.cos(r), sr = Math.sin(r);
    const xx = ch * wx + sh * wz;
    const zp = -sh * wx + ch * wz;
    const yp = wy;
    const yy = cp * yp + sp * zp;
    const fz = -sp * yp + cp * zp;
    const fx = cr * xx + sr * yy;
    const fy = -sr * xx + cr * yy;
    const viewYaw = Math.atan2(fx, -fz);
    const baseYaw = viewYaw - boatViewYawOffset();
    const basePitch = Math.asin(Math.max(-1, Math.min(1, fy)));
    cam.yaw = baseYaw + yawOffset;
    cam.pitch = Math.max(-1.25, Math.min(0.85, basePitch + pitchOffset));
  }

  function setSpyglassActive(active, targetBoat = null, { land = false } = {}) {
    const prev = spyglassActive;
    spyglassActive = Boolean(active);
    if (spyglassActive !== prev) sceneAudio.event?.({ type: 'spyglass', active: spyglassActive }, boat);
    spyglassOverlay.hidden = !spyglassActive;
    spyglassOverlay.style.display = spyglassActive ? 'flex' : 'none';
    document.body.classList.toggle('spyglass-active', spyglassActive);
    if (spyglassActive) {
      if (ashore.on) {
        if (spyglassTitleEl) spyglassTitleEl.textContent = '🔭 BRASS SPYGLASS · 4.4× OPTICAL';
        if (!prev) {
          spyglassPrevAshore = true;
          spyglassPrevAshore3P = Boolean(ashore.thirdPerson);
          spyglassPrevCameraMode = null;
          spyglassPrevStation = null;
        }
        spyglassTracking = false;
        spyglassLandAim = null;
        ashore.thirdPerson = false;
        placeAshoreCamera(0, true);
        cam.fovY = SPYGLASS_FOV_Y;
        updateSpyglassReadout();
      } else {
        if (spyglassTitleEl) spyglassTitleEl.textContent = "🔭 CROW'S NEST SPYGLASS · 4.4× OPTICAL";
        if (!prev) {
          spyglassPrevAshore = false;
          spyglassPrevCameraMode = cameraMode;
          spyglassPrevStation = boat.viewStation ?? 'deck';
        }
        spyglassYawOffset = 0;
        spyglassPitchOffset = 0;
        // Land just called opens the glass on that land, held steady against her roll.
        const vesselTarget = targetBoat ?? findSpyglassTargetVessel()?.boat ?? null;
        const sight = land || !vesselTarget ? voyageCtl?.landSightPoint?.({ eyeM: lookoutEyeHeight(boat.modelId) }) : null;
        spyglassLandAim = sight ? { x: sight.x, z: sight.z, aimY: sight.height * 0.45 } : null;
        const autoTarget = spyglassLandAim ?? vesselTarget;
        if (autoTarget) {
          spyglassTracking = true;
          aimCameraAtVessel(autoTarget, 0, 0);
        } else {
          spyglassTracking = false;
          setBoatViewStation(boat, 'crows-nest');
          if (typeof setCameraMode === 'function') setCameraMode('boat');
          else { cameraMode = 'boat'; boat.enabled = true; }
          stepBoatView(boat, 2.5);
          boatEyePosition(eyePosition, boat);
          cam.x = eyePosition[0]; cam.y = eyePosition[1]; cam.z = eyePosition[2];
          cam.pitch = 0.25 * D2R;
        }
        cam.fovY = SPYGLASS_FOV_Y;
        updateSpyglassReadout();
      }
    } else {
      spyglassTracking = false;
      spyglassLandAim = null;
      cam.fovY = BASE_FOV_Y;
      if (prev && spyglassPrevAshore) {
        spyglassPrevAshore = false;
        if (ashore.on) {
          ashore.thirdPerson = spyglassPrevAshore3P;
          placeAshoreCamera(0, true);
          if (typeof updateAshoreHud === 'function') updateAshoreHud();
        }
      } else if (prev && spyglassPrevCameraMode) {
        const restoreMode = spyglassPrevCameraMode;
        const restoreStation = spyglassPrevStation ?? 'deck';
        spyglassPrevCameraMode = null;
        spyglassPrevStation = null;
        if (cameraMode === 'boat' && boat.viewStation === 'crows-nest') {
          setBoatViewStation(boat, restoreStation);
          if (restoreMode !== 'boat' && typeof setCameraMode === 'function') {
            setCameraMode(restoreMode);
          } else {
            boatEyePosition(eyePosition, boat);
            cam.x = eyePosition[0]; cam.y = eyePosition[1]; cam.z = eyePosition[2];
          }
        }
      }
    }
    if (typeof updateHelp === 'function') updateHelp();
    helm?.update?.(performance.now(), true);
  }
  spyglassCloseBtn?.addEventListener('click', () => setSpyglassActive(false));
  const keys = Object.create(null);
  // A list chosen with the pointer hands the keyboard back to the ship; one worked from the keyboard keeps it.
  let lastInputWasKey = false;
  addEventListener('pointerdown', () => { lastInputWasKey = false; }, true);
  let shiftHeld = false;
  addEventListener('change', (e) => { if (!lastInputWasKey && e.target instanceof HTMLSelectElement) e.target.blur(); });
  addEventListener('keydown', (e) => {
    lastInputWasKey = true;
    shiftHeld = Boolean(e.shiftKey);
    if (keyIsForField(e)) return;
    // The port and the choice of career stop the game for an answer: no order reaches the ship from under them.
    if (document.getElementById('port-panel') || document.getElementById('career-prompt')) return;
    // Command, Control or Option with a key is the browser's or the system's, never an order. macOS sends no keyup for
    // a key let go while Command is down, so pressing Command lets go of everything held.
    if (e.code.startsWith('Meta') || e.code.startsWith('OS')) for (const k in keys) keys[k] = false;
    if ((e.metaKey || e.ctrlKey || (e.altKey && !(ashore.on && /^(Key[WASD]|Space|Shift)/.test(e.code)))) && !/^(Shift|Control|Alt|Meta|OS)/.test(e.code)) return;
    if (ashore.on && e.altKey && /^(Key[WASD]|Space)$/.test(e.code)) e.preventDefault();
    // The castle duel has the keyboard: none of the ship's or the voyage's keys act while it runs.
    if (castleDuel.active) { if (castleDuel.freeView && DUEL_FLY_KEYS.has(e.code)) keys[e.code] = true; return; }
    // Photo & Movie Studio hotkeys (O exit, H hide UI, Enter snap PNG, R record movie, P freeze, G guides, 1/2/3 A->B track).
    if (photoMode?.handleKeyDown(e)) return;
    // Captain Emotes tray (G toggles tray; 1-9, 0 trigger emotes while open; never steals broadside test hotkey).
    if (!BROADSIDE_SCENARIO && emoteTray?.handleKeyDown?.(e)) {
      if (emoteTray.isOpen?.() && !captainPanel.hidden) setCaptainOpen(false);
      return;
    }
    if (e.code === 'KeyO' && !e.repeat && photoMode) { photoMode.enter(); e.preventDefault(); return; }
    // Space jumps when ashore or lifts the free camera; it must not also press whichever button was clicked last.
    if (e.code === 'Space' && cameraMode === 'free') {
      e.preventDefault();
      if (ashore.on && !e.repeat) ashore.jumpQueued = true;
    }
    if (e.key === '?' && !e.repeat) { keyList.hidden = !keyList.hidden; e.preventDefault(); return; }
    if (voyageCtl?.onKey(e)) { e.preventDefault(); return; }
    if (e.code === 'KeyM' && !e.repeat && chartDrawer) { chartDrawer.toggle(); e.preventDefault(); return; }
    if (e.code === 'KeyL' && !e.repeat && warpUI && freeWarpAllowed()) { warpUI.toggle(); e.preventDefault(); return; }
    if (e.code === 'KeyY' && !e.repeat && typeof triggerHailNearby === 'function') { triggerHailNearby(); e.preventDefault(); return; }
    if (e.code === 'KeyU' && !e.repeat && typeof setDiegeticMode === 'function') { setDiegeticMode(!document.body.classList.contains('diegetic-mode')); e.preventDefault(); return; }
    if (e.code === 'KeyC' && !e.repeat && typeof converseLiveNearest === 'function') { converseLiveNearest(); e.preventDefault(); return; }
    if (e.code === 'KeyE' && !e.repeat && ashore.on && typeof triggerAshoreInteract === 'function') { triggerAshoreInteract(); e.preventDefault(); return; }
    if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.code) || (boat.enabled && ['KeyA','KeyD','KeyW','KeyS','KeyQ','KeyE','KeyX'].includes(e.code))) e.preventDefault();
    keys[e.code] = true;
    if (e.code === 'KeyH' && !e.repeat) togglePanel();
    if (e.code === 'KeyP' && !e.repeat) setSimPaused(!simPaused);
    if (e.code === 'KeyX') { voyageCtl?.manualSteering(true); boat.rudderTarget = 0; }
    if (e.code === 'KeyB' && !e.repeat) {
      if (spyglassActive) {
        spyglassPrevCameraMode = null;
        spyglassPrevStation = null;
        setSpyglassActive(false);
      }
      setCameraMode(boat.enabled ? 'free' : 'boat');
      if (typeof updateAshoreHud === 'function') updateAshoreHud();
    }
    if (e.code === 'KeyV' && !e.repeat) {
      if (ashore.on) {
        ashore.thirdPerson = !ashore.thirdPerson;
        if (ashore.thirdPerson) {
          ashore.camDistTarget = Math.max(ASHORE_CAMERA_ZOOM.minDist, ashore.camDistTarget);
          ashore.camDist = ashore.camDistTarget;
        }
        cam.pitch = ashore.thirdPerson ? -0.14 : 0;
        placeAshoreCamera(0, true);
        if (typeof updateAshoreHud === 'function') updateAshoreHud();
        voyageCtl?.showToast?.(ashore.thirdPerson ? '3rd-person ashore camera (V to toggle · scroll to zoom)' : '1st-person eye view (V to toggle · scroll to zoom out)', 3);
        return;
      }
      const nextSt = (cameraMode === 'boat' && boat.viewStation === 'crows-nest') ? 'deck' : 'crows-nest';
      if (nextSt !== 'crows-nest' && spyglassActive) {
        spyglassPrevCameraMode = null;
        spyglassPrevStation = null;
        setSpyglassActive(false);
      }
      setBoatViewStation(boat, nextSt);
      setCameraMode('boat');
      boatEyePosition(eyePosition, boat);
      cam.x = eyePosition[0]; cam.y = eyePosition[1]; cam.z = eyePosition[2];
      cam.yaw = 0;
      cam.pitch = (nextSt === 'crows-nest' ? -3.5 : -5.5) * D2R;
      updateHelp();
      helm?.update?.(performance.now(), true);
    }
    if (e.code === 'KeyZ' && !e.repeat) {
      setSpyglassActive(!spyglassActive);
    }
    if (e.code === 'KeyF' && !e.repeat && cameraMode !== 'free' && shipGuns.state.guns.length > 0) {
      const side = shipGuns.selectedSide || BROADSIDE_SIDE;
      // Shift+F skips the loading drill and G fires the other ship: rehearsal keys for the broadside scenario only.
      if (e.shiftKey && BROADSIDE_SCENARIO) {
        shipGuns.readyAtQuarters(side);
        if (crew) manGunStationsImmediate(crew.state, boat);
        shipGuns.fire(side);
      } else if (shipGuns.canFire(side)) {
        shipGuns.fire(side);
      } else if (shipGuns.canFireLoaded?.(side)) {
        shipGuns.fireLoaded(side);
      } else if (!shipGuns.ordered) {
        shipGuns.prepare(side);
      }
      gunControls?.update?.();helm?.update?.(performance.now(),true);
    }
    if (e.code === 'KeyG' && !e.repeat && BROADSIDE_SCENARIO && followerEnabled && vessels[1]?.gunnery?.state.guns.length > 0) {
      const oppSide = BROADSIDE_SIDE === 'port' ? 'starboard' : 'port';
      vessels[1].gunnery.readyAtQuarters(oppSide);
      if (vessels[1].crew) manGunStationsImmediate(vessels[1].crew.state, vessels[1].boat);
      vessels[1].gunnery.fire(oppSide);
    }
  });
  addEventListener('keyup', (e) => { keys[e.code] = false; shiftHeld = Boolean(e.shiftKey); });
  addEventListener('blur', () => { for (const k in keys) keys[k] = false; shiftHeld = false; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  let freeCamMobile = null;
  function turnView(dx,dy) {
    if (captainPreview.active) {
      captainPreview.orbitYaw -= dx * 0.006;
      captainPreview.orbitPitch = Math.max(-0.35, Math.min(0.45, captainPreview.orbitPitch + dy * 0.004));
      return;
    }
    if(cameraMode === 'ship') {
      shipOrbit.yaw -= dx * 0.005;
      shipOrbit.elevation = orbitElevation(shipOrbit.elevation+dy*0.004);
    } else if (spyglassActive && spyglassTracking) {
      spyglassYawOffset += dx * 0.00075;
      spyglassPitchOffset = Math.max(-0.4, Math.min(0.35, spyglassPitchOffset - dy * 0.00075));
    } else {
      cam.yaw += dx * 0.0022;
      cam.pitch = Math.max(-1.5, Math.min(1.5, cam.pitch - dy * 0.0022));
      if (cameraMode === 'free') freeCamMobile?.addLookOffset(dx * 0.0022, -dy * 0.0022);
    }
  }
  const lookPointers=new Map();
  const panView=(dx,dy)=>panOrbit(shipOrbit,dx,dy,shipOrbit.radius,cam.fovY,canvas.clientHeight);
  canvas.addEventListener('pointerdown',e=>{
    if(e.pointerType==='touch')freeCamMobile?.noteTouch();
    if(e.defaultPrevented||lookPointers.size>=2||![0,2].includes(e.button))return;
    if(lookPointers.size&&e.pointerType!=='touch')return;
    e.preventDefault();lookPointers.set(e.pointerId,{x:e.clientX,y:e.clientY,pan:e.button===2||e.shiftKey});canvas.setPointerCapture(e.pointerId);
    document.body.classList.add('has-looked');
  });
  canvas.addEventListener('pointermove',e=>{
    const pointer=lookPointers.get(e.pointerId);if(!pointer)return;
    const dx=e.clientX-pointer.x,dy=e.clientY-pointer.y;
    if(cameraMode==='ship'&&lookPointers.size===2){
      const other=[...lookPointers.entries()].find(([id])=>id!==e.pointerId)[1];
      const before=Math.hypot(pointer.x-other.x,pointer.y-other.y);
      const after=Math.hypot(e.clientX-other.x,e.clientY-other.y);
      panView(dx*.5,dy*.5);
      if(before>8&&after>8){
        const ratio=before/after;
        if(shipOrbit.fleet||shipOrbit.wildlife)shipOrbit.fleetZoom=Math.max(.1,Math.min(6,shipOrbit.fleetZoom*ratio));
        else shipOrbit.distance=orbitDistance(shipOrbit.distance*ratio);
      }
    }else if(cameraMode==='free'&&lookPointers.size===2){
      const other=[...lookPointers.entries()].find(([id])=>id!==e.pointerId)[1];
      const before=Math.hypot(pointer.x-other.x,pointer.y-other.y);
      const after=Math.hypot(e.clientX-other.x,e.clientY-other.y);
      if(!ashore.on){
        if(before>8&&after>8){
          cam.speed=Math.max(0.5,Math.min(400,cam.speed*(after/before)));
          freeCamMobile?.sync();
        }
        const panScale=Math.max(0.015,cam.speed*0.0022);
        const cy=Math.cos(cam.yaw),sy=Math.sin(cam.yaw);
        cam.x+=(-dx*0.5*cy)*panScale;
        cam.z+=(-dx*0.5*sy)*panScale;
        cam.y=Math.max(-500,Math.min(3000,cam.y+dy*0.5*panScale));
        if(terrain)cam.y=Math.max(cam.y,terrain.height(cam.x,cam.z)+.35);
      }else if(before>8&&after>8){
        zoomAshoreCamera({scale:before/after});
      }
    }else if(cameraMode==='ship'&&(pointer.pan||e.shiftKey))panView(dx,dy);
    else turnView(dx,dy);
    pointer.x=e.clientX;pointer.y=e.clientY;
  });
  const releaseTouch=e=>lookPointers.delete(e.pointerId);
  canvas.addEventListener('pointerup',releaseTouch);canvas.addEventListener('pointercancel',releaseTouch);canvas.addEventListener('lostpointercapture',releaseTouch);
  installViewportZoomGuard(document);
  canvas.addEventListener('wheel', (e) => {
    // Trackpad pinch arrives as Ctrl-wheel in Chromium. The scene owns this
    // gesture; allowing its browser default would also scale the HUD/panels.
    e.preventDefault();
    if (captainPreview.active) {
      captainPreview.distance = Math.max(1.15, Math.min(3.6, captainPreview.distance * (e.deltaY < 0 ? 0.92 : 1 / 0.92)));
      return;
    }
    if (ashore.on && !spyglassActive) {
      zoomAshoreCamera({ deltaY: e.deltaY, deltaMode: e.deltaMode });
      return;
    }
    if(cameraMode === 'ship'&&(shipOrbit.fleet||shipOrbit.wildlife))shipOrbit.fleetZoom=Math.max(.1,Math.min(6,shipOrbit.fleetZoom*(e.deltaY<0?.9:1/.9)));
    else if(cameraMode === 'ship') shipOrbit.distance=orbitDistance(shipOrbit.distance*(e.deltaY<0?0.9:1/0.9));
    else { cam.speed = Math.max(0.5, Math.min(400, cam.speed * (e.deltaY < 0 ? 1.15 : 1 / 1.15))); freeCamMobile?.sync(); }
  }, { passive: false });

  const deckWalkUsesAD = () => Boolean(
    boat.enabled && (
      (dockingBoarding?.state?.mooringPhase && dockingBoarding.state.mooringPhase !== 'clear')
      || Math.hypot(boat.deckWalkX || 0, boat.deckWalkZ || 0) > 0.75
    ),
  );
  function updateBoat(dt,resetSea=false){
    if(terrain&&!terrain.onGrounding){
      terrain.onGrounding=(groundedBoat,contact,report)=>{
        if(!contact||!report)return;
        const grdId=`grd-${Math.round(simTime*20)}`;
        const kind=contact.substrate==='stone'?'building':'terrain';
        const cx=contact.position?.[0]??contact.worldX??groundedBoat.x??0;
        const cz=contact.position?.[2]??contact.worldZ??groundedBoat.z??0;
        const nx=contact.normal?.[0]??contact.normalX??0;
        const nz=contact.normal?.[2]??contact.normalZ??1;
        const pen=contact.penetration??contact.overlap??0.3;
        const draftM=groundedBoat.hydrodynamics?.draft??groundedBoat.draft??1.2;
        const pos=[cx,(groundedBoat.heave??0)-Math.min(0.6,draftM)*0.3,cz];
        const energy=Math.max(25000,(report.energyKj??40)*1000);
        gunEffects?.emitImpact?.({
          type:'impact',
          id:grdId,
          kind,
          ammo:'round',
          position:pos,
          surfacePosition:pos,
          normal:[nx,0.45,nz],
          velocity:[-nx*(contact.impactSpeed??2)*12,2.5,-nz*(contact.impactSpeed??2)*12],
          mass:10.9,
          massKg:10.9,
          energy,
        });
        surfaceWaves?.emit?.({
          source:'grounding',
          id:grdId,
          kind:'entry',
          x:cx,
          z:cz,
          radiusMetres:Math.max(1.2,Math.min(4.2,1.0+pen*2.2)),
          closingSpeed:Math.max(1.0,(contact.impactSpeed??1.5)*1.4),
          velocity:[0,-1.5,0],
          massKg:120,
          age:0,
        });
        sceneAudio?.impact?.({
          x:cx,
          z:cz,
          strength:Math.min(1,Math.max(0.3,(contact.impactSpeed??1.5)/4.5)),
        });
        gunControls?.update?.();
        helm?.update?.(performance.now(),true);
      };
    }
    const fieldTime=simTime+dt,wrapped=fieldTime>LOOP;
    for(const v of vessels)if(!v.bakedWreck||resetSea)v.rowingWater?.update(v.boat,dt,{time:wrapped?fieldTime-LOOP:fieldTime,choppy:P.choppy,hidden:document.hidden,resetSea:resetSea||wrapped});
    const steering = (boat.enabled && !deckWalkUsesAD()) ? (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0) : 0;
    if(voyageCtl?.active){voyageCtl.manualSteering(steering!==0);if(steering===0)voyageCtl.steer(dt);}
    if(!vessels[0].bakedWreck||resetSea)stepVessel(boat,vessels[0].probe.state,dt,simTime,P.windSpeed,P.windDir*D2R,steering,terrain);
    if(followerEnabled){
      for(const v of vessels.slice(1)){
        if(v.dormantEncounter)continue;
        if(v.bakedWreck&&!resetSea){
          if(v.follower)v.follower.status='Sunk (wreck)';
          continue;
        }
        let steerRef=boat;
        if(v.faction==='enemy'){
          let bestDist=Infinity;
          for(const candidate of vessels){
            if((candidate.faction??'friendly')==='enemy'||candidate.boat?.damage?.sunk)continue;
            const d=Math.hypot((candidate.boat.x??0)-(v.boat.x??0),(candidate.boat.z??0)-(v.boat.z??0));
            if(d<bestDist){bestDist=d;steerRef=candidate.boat;}
          }
        }
        const followerEnv={terrain,tradeVessels:terrain?.tradeVessels?.getTargetVessels?.()??null};
        steerFollower(v.follower,v.boat,steerRef,dt,P.windSpeed,P.windDir*D2R,dolphinVessels,followerEnv);
        stepVesselCombatAI(v,{vessels,dt});
        stepVessel(v.boat,v.probe.state,dt,simTime,P.windSpeed,P.windDir*D2R,0,terrain);
      }
    }
    if(dt>0&&!resetSea&&followerEnabled&&vessels.length>1){
      resolveVesselCollisions(vessels,dt,{
        terrain,
        onCollision:ev=>{
          const colId=`col-${Math.round(simTime*20)}`;
          gunEffects?.emitImpact?.({...ev,id:colId,position:ev.surfacePosition,massKg:ev.mass,kind:'ship'});
          surfaceWaves?.emit?.({
            source:'collision',
            id:colId,
            kind:'entry',
            x:ev.surfacePosition[0],
            z:ev.surfacePosition[2],
            radiusMetres:Math.max(1.2,Math.min(4.5,ev.penetration*2+1.2)),
            closingSpeed:Math.max(1.2,ev.impactSpeed*1.6),
            velocity:ev.velocity,
            massKg:ev.mass*12,
            age:0,
          });
          sceneAudio?.impact?.({
            x:ev.surfacePosition[0],
            z:ev.surfacePosition[2],
            strength:Math.min(1,Math.max(0.35,ev.impactSpeed/5)),
          });
          gunControls?.update?.();
          helm?.update?.(performance.now(),true);
        },
      });
    }
  }
  function syncPlayerCaptain() {
    const hStation = helmDesignStation(boat);
    const cn = boat.viewStation === 'crows-nest' ? crowsNestDesignStation(boat) : null;
    const localViewYaw = boat.enabled
      ? (cam.yaw + boatViewYawOffset())
      : (cam.yaw - (boat.heading || 0) * D2R);
    boat.playerCaptain = {
      x: cn ? cn.x : (hStation.baseX + (boat.deckWalkX || 0)),
      z: cn ? cn.z : (hStation.baseZ + (boat.deckWalkZ || 0)),
      y: cn ? (cn.deckHeight / vesselVerticalScale(boat)) : null,
      viewYaw: captainPreview.active ? captainPreview.lockedViewYaw : localViewYaw,
      ashore: Boolean(ashore.on),
      firstPerson: Boolean(boat.enabled) && !captainPreview.active,
      portraitStudio: Boolean(captainPreview.active),
      torqueCtrl: cn ? null : playerDeckPhys.torqueCtrl,
    };
  }
  function updateCamera(dt) {
    const lookYaw=(keys.ArrowRight?1:0)-(keys.ArrowLeft?1:0);
    const lookPitch=(keys.ArrowDown?1:0)-(keys.ArrowUp?1:0);
    if(lookYaw||lookPitch){
      turnView(lookYaw*dt*420,lookPitch*dt*320);
      document.body.classList.add('has-looked');
    }
    if (captainPreview.active) {
      if (ashore.on && terrain) {
        if (keys.KeyW || keys.KeyS || keys.KeyA || keys.KeyD) {
          captainCustomizer?.close?.();
        } else if (!simPaused) {
          if (!ashoreTorqueSamplers) ashoreTorqueSamplers = createAshoreTorqueSamplers(ashoreGround, ashoreOpen);
          stepMusculoController(captainTorqueCtrl, {
            cmdSpeed: 0,
            desiredHeading: bipedPelvisHeading(captainTorqueCtrl.state),
            sampleSurface: ashoreTorqueSamplers.sampleSurface,
            sampleObstacle: ashoreTorqueSamplers.sampleObstacle,
          }, dt);
          const tst = captainTorqueCtrl.state;
          ashore.x = tst.pos[0]; ashore.z = tst.pos[2]; ashore.y = ashoreGround(ashore.x, ashore.z);
          ashore.loco.x = ashore.x; ashore.loco.y = ashore.y; ashore.loco.z = ashore.z;
          ashore.loco.yaw = bipedPelvisHeading(tst); ashore.loco.speed = Math.hypot(tst.comVelWorld[0], tst.comVelWorld[2]);
          ashore.loco.grounded = tst.footContactL || tst.footContactR;
          ashore.landMotion = null;
          placeCaptainPreviewCamera?.(false);
          syncPlayerCaptain();
          return;
        }
      } else {
        if (!simPaused) {
          const deckWet = Math.min(1, (P.rain || 0) * 0.85 + Math.max(0, (P.swellHs || 0) - 0.8) * 0.18);
          stepPlayerDeckPhysics(playerDeckPhys, boat, { fwd: 0, str: 0, viewYaw: captainPreview.lockedViewYaw, viewPitch: 0, sprint: false, wetDeck: deckWet }, dt);
        }
        syncPlayerCaptain();
        placeCaptainPreviewCamera?.(false);
        return;
      }
    }
    if (boat.enabled) {
      const walkFwd=(keys.KeyW?1:0)-(keys.KeyS?1:0);
      const walkStrafe=(keys.KeyE?1:0)-(keys.KeyQ?1:0)+(deckWalkUsesAD()?((keys.KeyD?1:0)-(keys.KeyA?1:0)):0);
      const deckSprint=Boolean(keys.ShiftLeft||keys.ShiftRight||shiftHeld);
      const deckWet=Math.min(1,(P.rain||0)*0.85+Math.max(0,(P.swellHs||0)-0.8)*0.18);
      if(!simPaused){
        stepPlayerDeckPhysics(playerDeckPhys,boat,{fwd:walkFwd,str:walkStrafe,viewYaw:cam.yaw+boatViewYawOffset(),viewPitch:cam.pitch,sprint:deckSprint,wetDeck:deckWet},dt);
      }
      stepBoatView(boat,dt);
      syncPlayerCaptain();
      boatEyePosition(eyePosition,boat);
      boatRotate(playerDeckEyeWorld,playerDeckPhys.eyeOffsetHull[0],playerDeckPhys.eyeOffsetHull[1],playerDeckPhys.eyeOffsetHull[2],(boat.heading||0)*D2R,boat.pitch||0,boat.roll||0);
      cam.x=eyePosition[0]+playerDeckEyeWorld[0];
      cam.y=eyePosition[1]+playerDeckEyeWorld[1];
      cam.z=eyePosition[2]+playerDeckEyeWorld[2];
      if(!photoMode?.active)cam.roll=playerDeckPhys.camRollRad;
      if(terrain)cam.y=Math.max(cam.y,terrain.height(cam.x,cam.z)+1.2);
      if (spyglassActive) {
        const trackBoat = spyglassLandAim ?? findSpyglassTargetVessel()?.boat ?? null;
        if (trackBoat && spyglassTracking) {
          aimCameraAtVessel(trackBoat, spyglassYawOffset, spyglassPitchOffset);
        }
        updateSpyglassReadout();
      }
      return;
    }
    if (cameraMode === 'ship') {
      const walkFwd=(keys.KeyW?1:0)-(keys.KeyS?1:0);
      const walkStrafe=(keys.KeyE?1:0)-(keys.KeyQ?1:0)+(keys.KeyD?1:0)-(keys.KeyA?1:0);
      const deckSprint=Boolean(keys.ShiftLeft||keys.ShiftRight||shiftHeld);
      const deckWet=Math.min(1,(P.rain||0)*0.85+Math.max(0,(P.swellHs||0)-0.8)*0.18);
      if(!simPaused){
        stepPlayerDeckPhysics(playerDeckPhys,boat,{fwd:walkFwd,str:walkStrafe,viewYaw:cam.yaw-(boat.heading||0)*D2R,viewPitch:0,sprint:deckSprint,wetDeck:deckWet},dt);
      }
      if(!photoMode?.active)cam.roll=0;
      syncPlayerCaptain();
      const fleet=shipOrbit.fleet&&followerEnabled;
      const wildlifeState=shipOrbit.marine?marineLife.state:dolphins.state;
      const wildlife=shipOrbit.wildlife&&wildlifeState.active;
      const fleetBounds=fleet?fleetViewBounds(dolphinVessels):null;
      let centreX=fleet?fleetBounds.x:boat.x,centreZ=fleet?fleetBounds.z:boat.z;
      let wildlifeRadius=0;
      if(wildlife){
        centreX=centreZ=0;const n=wildlifeState.count;
        for(let i=0;i<n;i++){centreX+=wildlifeState.animals[i].x/n;centreZ+=wildlifeState.animals[i].z/n;}
        for(let i=0;i<n;i++){const a=wildlifeState.animals[i];wildlifeRadius=Math.max(wildlifeRadius,Math.hypot(a.x-centreX,a.z-centreZ)+(shipOrbit.marine?(a.kind==='shark'?3:9):0));}
      }
      const halfFov=Math.atan(Math.tan(cam.fovY*.5)*Math.min(1,W/H));
      const fit=wildlife?(wildlifeRadius+4)/Math.sin(halfFov)*1.1:fleet?fleetBounds.radius/Math.sin(halfFov)*1.1:0;
      const radius=fleet||wildlife?fit*shipOrbit.fleetZoom:shipOrbit.distance * Math.max(0.7,Math.sqrt(boat.length/DEFAULT_BOAT_LENGTH));
      shipOrbit.radius=radius;
      placeOrbitCamera(cam,shipOrbit,centreX,wildlife?(shipOrbit.marine?2:.25):boat.heave+4*vesselVerticalScale(boat),centreZ,radius);
      if(terrain){
        cam.y=Math.max(cam.y,terrain.height(cam.x,cam.z)+.35);
        const safeOrb=resolveCameraBuildings(cam.x,cam.y,cam.z,centreX,cam.y,centreZ,terrain,0.72);
        if(safeOrb.hit){cam.x=safeOrb.x;cam.y=safeOrb.y;cam.z=safeOrb.z;}
      }
      return;
    }
    freeCamMobile?.applyGyro(cam, dt);
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    let mx = 0, my = 0, mz = 0;
    const mob = freeCamMobile?.state;
    const fwd = Math.max(-1, Math.min(1, ((keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0)) + (mob ? mob.forward : 0)));
    const str = Math.max(-1, Math.min(1, ((keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0)) + (mob ? mob.strafe : 0)));
    const fast = Boolean(keys.ShiftLeft || keys.ShiftRight || shiftHeld || mob?.boost);
    if(ashore.on&&terrain){
      // Full 29-DOF Floating-Base Featherstone Zero-Clip Torque-Driven Locomotion ashore!
      // Zero baked walk/run clips: player WASD/Shift/Space issues high-level speed & heading intent;
      // biological PD joint torques + foot-sole Coulomb friction push the 206-bone skeleton forward!
      if(!ashoreTorqueSamplers)ashoreTorqueSamplers=createAshoreTorqueSamplers(ashoreGround,ashoreOpen);
      const stroll=Boolean(keys.AltLeft||keys.AltRight);
      const moveX=fwd*sy+str*cy, moveZ=-fwd*cy+str*sy;
      const moveMag=Math.hypot(moveX,moveZ);
      const maxSpd=fast?2.80:(stroll?1.05:1.45);
      const cmdSpeed=moveMag>0.05?Math.min(1,moveMag)*maxSpd:0;
      const curHeading=bipedPelvisHeading(captainTorqueCtrl.state);
      const desiredHeading=moveMag>0.05?Math.atan2(moveX,moveZ):(!ashore.thirdPerson?Math.atan2(sy,-cy):curHeading);
      let extPush=null;
      if (!simPaused) {
        if(captainTorquePushTimer>0){
          captainTorquePushTimer=Math.max(0,captainTorquePushTimer-dt);
          extPush=captainTorquePush;
        }
        const curEmotes=playerEmotes?.sample?.(performance.now()*0.001);
        const capAct=captainTorqueCtrl._liveAction;
        if(musculoRuntime?.setActorSensors&&captainTorqueCtrl.slot>=0){
          musculoRuntime.setActorSensors(captainTorqueCtrl.slot,{
            visHazard:captainTorquePushTimer>0?1:0,
            deckVib:captainTorquePushTimer>0?0.85:0,
            painLevel:captainTorquePushTimer>0?0.45:0,
          });
        }
        stepMusculoController(captainTorqueCtrl,{
          cmdSpeed,
          desiredHeading,
          gazeHeading:moveMag>0.05?desiredHeading:(!ashore.thirdPerson?Math.atan2(sy,-cy):curHeading),
          gazePitch:!ashore.thirdPerson?cam.pitch:0,
          jumpPressed:ashore.jumpQueued,
          sampleSurface:ashoreTorqueSamplers.sampleSurface,
          sampleObstacle:ashoreTorqueSamplers.sampleObstacle,
          externalForcePelvis:extPush,
          activeEmote:curEmotes?.[0]??null,
          ...(capAct||{}),
        },dt);
      }
      ashore.jumpQueued=false;
      const tst=captainTorqueCtrl.state;
      ashore.x=tst.pos[0];
      ashore.z=tst.pos[2];
      const gyA=ashoreGround(ashore.x,ashore.z);
      ashore.y=Number.isFinite(gyA)?gyA:0;
      const spdA=Math.hypot(tst.comVelWorld[0],tst.comVelWorld[2]);
      ashore.loco.x=ashore.x; ashore.loco.y=ashore.y; ashore.loco.z=ashore.z;
      ashore.loco.vx=tst.comVelWorld[0]; ashore.loco.vy=tst.comVelWorld[1]; ashore.loco.vz=tst.comVelWorld[2];
      ashore.loco.speed=spdA;
      ashore.loco.yaw=bipedPelvisHeading(tst);
      ashore.loco.grounded=tst.footContactL||tst.footContactR;
      ashore.loco.walkWeight=Math.min(1,spdA/1.3);
      ashore.loco.runBlend=Math.max(0,Math.min(1,(spdA-2.2)/1.4));
      ashore.loco.slopePitch=captainTorqueCtrl.lastSlopePitch;
      ashore.loco.slopeRoll=captainTorqueCtrl.lastSlopeRoll;
      ashore.landMotion=null;
      if(spdA>0.45&&playerEmotes?.isActive?.())playerEmotes.cancel();
      placeAshoreCamera(dt,false);
      syncPlayerCaptain();
      return;
    }
    syncPlayerCaptain();
    if(!photoMode?.active)cam.roll=0;
    const up = Math.max(-1, Math.min(1, ((keys.KeyE || keys.Space ? 1 : 0) - (keys.KeyQ || keys.KeyC ? 1 : 0)) + (mob ? mob.up : 0)));
    mx += fwd * cp * sy + str * cy;
    my += fwd * sp + up;
    mz += -fwd * cp * cy + str * sy;
    const boost = fast ? 40 : 1;
    const v = cam.speed * boost * dt;
    const prevX = cam.x, prevY = cam.y, prevZ = cam.z;
    cam.x += mx * v; cam.y += my * v; cam.z += mz * v;
    cam.y = Math.max(-500, Math.min(3000, cam.y));
    if(terrain){
      cam.y=Math.max(cam.y,terrain.height(cam.x,cam.z)+.35);
      const safeFree=resolveCameraBuildings(cam.x,cam.y,cam.z,prevX,prevY,prevZ,terrain,0.72);
      if(safeFree.hit){
        cam.x=safeFree.x; cam.y=safeFree.y; cam.z=safeFree.z;
        cam.y=Math.max(cam.y,terrain.height(cam.x,cam.z)+.35);
      }
    }
  }

  // --------------------------------------------------------------------------------------
  // CDLOD ocean patch selection runs on GPU compute (js/ocean-cdlod.js) using projected
  // screen-space error coupled to the shared continuum pixel-error scalar.
  // --------------------------------------------------------------------------------------

  // --------------------------------------------------------------------------------------
  // Per-frame uniforms
  // --------------------------------------------------------------------------------------
  let simTime = Number(qs.get('t')) || 0;
  // Seconds simulated since the page loaded. simTime starts again every LOOP seconds, so whatever asks how long
  // ago something happened, or how long the game has run, asks this.
  let simElapsed = 0;
  let frameIndex = 0;
  let simPaused = qs.get('paused') === '1';
  let pauseButton = null;
  function setSimPaused(paused) {
    simPaused = !!paused;
    if (pauseButton) {
      controlIcon(pauseButton, simPaused ? 'play' : 'pause', 'Pause simulation');
      pauseButton.title = simPaused ? 'Resume simulation (P)' : 'Pause simulation (P)';
      pauseButton.setAttribute('aria-pressed', String(simPaused));
    }
  }

  // Where the ship really is: the voyage's position, else the sky's own observer.
  function seaLatitude(){
    const voyageLatitude=voyageCtl?.voyage?.true?.lat;
    return Number.isFinite(voyageLatitude)?voyageLatitude:terrain?.region?.latitude??astronomy.state?.observer?.latitude??SEA_LATITUDE_UNKNOWN;
  }
  // Two fire lights ride in spare slots of the frame. The GPU fills them from its own fire records after
  // this upload (gunEffects.encodeLights), so all JavaScript sends is darkness.
  function clearFireLights(f){for(const slot of FRAME_FIRE_SLOTS)f[slot]=0;}
  // The hulls near enough to the eye to brush a bank's trees as they pass (js/terrain.js pressTrees): the player's and
  // every vessel's afloat within 400 m, six at most.
  const treeHullPool=Array.from({length:6},()=>({of:null,x:0,z:0,heading:0,length:0,beam:0,heave:0}));
  const treeHullsOut=[];
  function pushTreeHull(b,x,z){
    if(!b||treeHullsOut.length>=6||!Number.isFinite(b.x)||!Number.isFinite(b.z)||Math.hypot(b.x-x,b.z-z)>400)return;
    for(let i=0;i<treeHullsOut.length;i++)if(treeHullsOut[i].of===b)return;
    const slot=treeHullPool[treeHullsOut.length];
    slot.of=b;slot.x=b.x;slot.z=b.z;slot.heading=(b.heading||0)*D2R;slot.length=b.length;slot.beam=b.beam;slot.heave=b.heave;
    treeHullsOut.push(slot);
  }
  function treeHulls(x,z){
    treeHullsOut.length=0;
    pushTreeHull(boat,x,z);
    for(let i=0;i<vessels.length&&treeHullsOut.length<6;i++)pushTreeHull(vessels[i]?.boat,x,z);
    return treeHullsOut;
  }
  const lastFiniteFrameState = { x: 0, y: 2.5, z: 0, yaw: 0, pitch: 0, fovY: 60 * D2R, waterH: 0 };
  let lastOptics0 = NaN, lastOptics1 = NaN, lastOptics2 = NaN, lastOptics3 = NaN;
  function writeFrame(time) {
    if (Number.isFinite(cam.x) && Math.abs(cam.x) < 1e7) lastFiniteFrameState.x = cam.x; else cam.x = lastFiniteFrameState.x;
    if (Number.isFinite(cam.y) && Math.abs(cam.y) < 1e5) lastFiniteFrameState.y = cam.y; else cam.y = lastFiniteFrameState.y;
    if (Number.isFinite(cam.z) && Math.abs(cam.z) < 1e7) lastFiniteFrameState.z = cam.z; else cam.z = lastFiniteFrameState.z;
    if (Number.isFinite(cam.yaw) && Math.abs(cam.yaw) < 1e6) lastFiniteFrameState.yaw = cam.yaw; else cam.yaw = lastFiniteFrameState.yaw;
    if (Number.isFinite(cam.pitch) && Math.abs(cam.pitch) < 1e3) lastFiniteFrameState.pitch = cam.pitch; else cam.pitch = lastFiniteFrameState.pitch;
    if (Number.isFinite(cam.fovY) && cam.fovY > 1e-3 && cam.fovY < 3.0) lastFiniteFrameState.fovY = cam.fovY; else cam.fovY = lastFiniteFrameState.fovY;
    if (Number.isFinite(waterH) && Math.abs(waterH) < 1e4) lastFiniteFrameState.waterH = waterH; else waterH = lastFiniteFrameState.waterH;
    const aspect = W / H;
    const tanY = Math.tan(cam.fovY * 0.5), tanX = tanY * aspect;
    const near = 0.05;
    proj.fill(0);
    proj[0] = 1 / tanX; proj[5] = 1 / tanY; proj[11] = -1; proj[14] = near;
    // Look just outside the sail envelope; manual look remains relative to this
    // forward quarter, and the bias follows the captain's smooth tack crossing.
    const viewYaw=cam.yaw+boatViewYawOffset();
    const cy = Math.cos(viewYaw), sy = Math.sin(viewYaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    let fx = cp * sy, fy = sp, fz = -cp * cy;            // forward
    let rx = cy, ry = 0, rz = sy;                          // right
    let ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx; // up = right x fwd
    if (cam.roll) {
      const cr = Math.cos(cam.roll), sr = Math.sin(cam.roll);
      const rx2 = rx * cr + ux * sr, ry2 = ry * cr + uy * sr, rz2 = rz * cr + uz * sr;
      const ux2 = -rx * sr + ux * cr, uy2 = -ry * sr + uy * cr, uz2 = -rz * sr + uz * cr;
      rx = rx2; ry = ry2; rz = rz2; ux = ux2; uy = uy2; uz = uz2;
    }
    if (boat.enabled) {
      boatRotate(boatForward, fx, fy, fz, boat.heading * D2R, boat.pitch, boat.roll);
      boatRotate(boatRight, rx, ry, rz, boat.heading * D2R, boat.pitch, boat.roll);
      boatRotate(boatUp, ux, uy, uz, boat.heading * D2R, boat.pitch, boat.roll);
      fx = boatForward[0]; fy = boatForward[1]; fz = boatForward[2];
      rx = boatRight[0]; ry = boatRight[1]; rz = boatRight[2];
      ux = boatUp[0]; uy = boatUp[1]; uz = boatUp[2];
    }
    view.fill(0);
    view[0] = rx; view[4] = ry; view[8] = rz;
    view[1] = ux; view[5] = uy; view[9] = uz;
    view[2] = -fx; view[6] = -fy; view[10] = -fz;
    view[15] = 1;
    mat4Mul(viewProj, proj, view);
    const f = frameF;
    const taaCrest = 1.35 * P.swellHs + 0.018 * P.windSpeed * P.windSpeed + 0.85;
    const taaJitterOn = Boolean(temporalAA?.enabled) && qs.get('taa') !== '0' && cam.y >= waterH + taaCrest;
    if (taaJitterOn) {
      const [jx, jy] = temporalAA.jitterFor(frameIndex, true);
      applyTAAProjectionJitter(jitteredProj, proj, jx, jy, W, H);
      mat4Mul(jitteredViewProj, jitteredProj, view);
      f.set(jitteredViewProj, 0);
    } else {
      temporalAA?.jitterFor(frameIndex, false);
      f.set(viewProj, 0);
    }
    f[16] = cam.x; f[17] = cam.y; f[18] = cam.z; f[19] = time;
    // The fourth float of each camera vector, with 54, 55, 61, 62 and 87, is a fire-light slot: those go up dark
    // (clearFireLights below) and the GPU fills them from its fire records before anything is lit.
    f[20] = rx * tanX; f[21] = ry * tanX; f[22] = rz * tanX;
    f[24] = ux * tanY; f[25] = uy * tanY; f[26] = uz * tanY;
    f[28] = fx; f[29] = fy; f[30] = fz;
    hiZCam.pos[0] = cam.x; hiZCam.pos[1] = cam.y; hiZCam.pos[2] = cam.z;
    hiZCam.right[0] = rx; hiZCam.right[1] = ry; hiZCam.right[2] = rz;
    hiZCam.up[0] = ux; hiZCam.up[1] = uy; hiZCam.up[2] = uz;
    hiZCam.fwd[0] = fx; hiZCam.fwd[1] = fy; hiZCam.fwd[2] = fz;
    hiZCam.projX = proj[0]; hiZCam.projY = proj[5]; hiZCam.near = near;
    const se = P.sunElev * D2R, sa = P.sunAzim * D2R;
    f[32] = Math.sin(sa) * Math.cos(se); f[33] = Math.sin(se); f[34] = -Math.cos(sa) * Math.cos(se); f[35] = 14.0;
    if(astronomy.mode==='astronomy')f.set(astronomy.state.sun.direction,32);
    boat.manualDaylightSky = astronomy.mode !== 'astronomy' && P.sunElev > -2;
    writeAstronomyFrame(f,astronomy);
    // Live simulation celestial omens & climate anomalies (js/wgsl/celestial.js FRAME_OMEN):
    // [solar eclipse totality 0..1, great comet intensity (0..1, >1.05 fanged), regional drought 0..1, river flood stage 0..1].
    const omenEclipse = Math.max(0, Math.min(1, simWorldPulse.curEclipse));
    const omenComet = Math.max(0, Math.min(2, simWorldPulse.curComet));
    const omenDrought = Math.max(0, Math.min(1, simWorldPulse.curDrought));
    const omenFlood = Math.max(0, Math.min(1, simWorldPulse.curFlood));
    if (omenEclipse > 0.01) {
      // Total eclipse dims direct & scattered solar light into twilight and lets bright daytime stars appear.
      f[35] *= (1 - 0.89 * omenEclipse);
      f[113] = Math.max(f[113], omenEclipse * 0.92);
    }
    f[FRAME_OMEN] = omenEclipse; f[FRAME_OMEN + 1] = omenComet; f[FRAME_OMEN + 2] = omenDrought; f[FRAME_OMEN + 3] = omenFlood;
    f[36] = W; f[37] = H; f[38] = 1 / W; f[39] = 1 / H;
    for (let c = 0; c < C; c++) { f[40 + c] = CASC_L[c]; f[48 + c] = 1 / CASC_L[c]; }
    f[46] = P.swellHs; f[47] = P.swellLength;
    f[56] = Math.cos(P.windDir * D2R); f[57] = Math.sin(P.windDir * D2R); f[58] = P.windSpeed; f[59] = P.swellDir * D2R + 2 * Math.PI;
    f[60] = boat.heading * D2R;
    f[63] = boat.showProw && qs.get('boatReflections') !== '0' ? 1 : 0;
    liveOceanBaseRange = oceanCDLODBaseRange({ baseRange: R0, screenHeight: H, fovY: cam.fovY, pixelError: continuumPixelError() });
    f[64] = liveOceanBaseRange; f[65] = GRID; f[66] = FOAM_LEVEL_SIZE[0]; f[67] = FOAM_LEVEL_SIZE[1];
    const exposure = P.exposure*(astronomy.mode==='astronomy'?astronomy.state.exposureScale:1);
    f[68] = Number.isFinite(exposure) && exposure > 0 ? exposure : 1.0; f[69] = P.bloom; f[70] = frameIndex; f[71] = DBG;
    f[72] = P.haze; f[73] = Math.max(cam.y, 10) * 0.001;
    const strike=weather.strike,dx=strike?strike.x-cam.x:0,dz=strike?strike.z-cam.z:1,range=Math.hypot(dx,dz)||1;
    f[74]=dx/range;f[75]=dz/range;
    // deep water body scatter colour for this latitude & bio-optical CDOM load, unresolved slope variance
    const seaLat = seaLatitude();
    const coastArchetype = terrain?.coastalArchetype ?? '';
    const seaColour = deepSeaColour(seaLat);
    const seaCdom = terrain?.cdom ?? coastalCdom(seaLat, coastArchetype);
    const sssCol = seaSubsurfaceColour(seaLat, coastArchetype);
    const cdomBlueDamp = Math.exp(-seaCdom * 0.62);
    const cdomGreenDamp = Math.exp(-seaCdom * 0.16);
    const cdomRedLift = 1 + seaCdom * 0.22;
    f[76] = seaColour[0] * P.turbidity * cdomRedLift;
    f[77] = seaColour[1] * P.turbidity * cdomGreenDamp;
    f[78] = seaColour[2] * P.turbidity * cdomBlueDamp;
    // Rain's rings and splashes roughen the sea below what the cascades resolve, and its glitter spreads and dulls.
    f[79] = 0.0024 * (1 + 1.5 * weather.falling);
    f[80] = sssCol[0]; f[81] = sssCol[1]; f[82] = sssCol[2]; f[83] = Math.max(1.75, 2.6 - seaCdom * 0.65);
    f[84] = 0.45; f[85] = 1.0; f[86] = Math.min(1,P.foam);
    f[88] = (5.802e-3 + 4.40e-3 * P.haze) * 1e-3;
    f[89] = (13.558e-3 + 4.40e-3 * P.haze) * 1e-3;
    f[90] = (33.1e-3 + 4.40e-3 * P.haze) * 1e-3;
    f[91] = 3.2e-5;
    f[92]=weather.intensity;f[93]=weather.type;f[94]=weather.flash;f[95]=weather.time;
    // What the rain has left on what it falls on (js/wgsl/rain-surface.js), plus coastal CDOM bio-optical load in .w.
    f[FRAME_WEATHER]=weather.film;f[FRAME_WEATHER+1]=weather.pool;f[FRAME_WEATHER+2]=weather.falling;f[FRAME_WEATHER+3]=seaCdom;
    // The snow lying at each of the pack's heights, m, and its surface: how fresh, how wet, the air at sea level, °C,
    // and the snow falling, mm of water an hour (js/wgsl/celestial.js FRAME_SNOW).
    for(let k=0;k<4;k++)f[FRAME_SNOW+k]=snowCover.bands[k].depth;
    f[FRAME_SNOW+4]=snowCover.fresh;f[FRAME_SNOW+5]=snowCover.wet;f[FRAME_SNOW+6]=snowCover.airC??10;f[FRAME_SNOW+7]=snowCover.falling;
    // Live astronomical harmonic tide state (js/tides.js, js/wgsl/celestial.js FRAME_TIDE):
    // [live sea level (m rel MSL), vertical rate (m/hr), local spring high water (m), spring low water (m)].
    f[FRAME_TIDE]=liveTide.heightM;f[FRAME_TIDE+1]=liveTide.rateMph;f[FRAME_TIDE+2]=liveTide.highWaterM;f[FRAME_TIDE+3]=liveTide.lowWaterM;
    clearFireLights(f);
    if (!Number.isFinite(f[68]) || !(f[68] > 0)) f[68] = 1.0;
    device.queue.writeBuffer(frameUBO, 0, f);
    const o0=P.turbidity*(terrain?.turbidityScale??1),o1=qs.get('waterOptics')==='0'?0:1,o2=waterH,o3=1;
    if(o0!==lastOptics0||o1!==lastOptics1||o2!==lastOptics2||o3!==lastOptics3){
      lastOptics0=o0;lastOptics1=o1;lastOptics2=o2;lastOptics3=o3;
      opticsData[0]=o0;opticsData[1]=o1;opticsData[2]=o2;opticsData[3]=o3;
      device.queue.writeBuffer(opticsUBO,0,opticsData);
    }
  }

  // --------------------------------------------------------------------------------------
  // UI
  // --------------------------------------------------------------------------------------
  const freeWarpAllowed = () => isFreeWarpAllowed({ search: qs });
  let warpUI = null;
  let scenariosUI = null;
  const panel = document.getElementById('panel');
  function setPanelOpen(open) {
    if(open){setPerformanceOpen(false);setCaptainOpen(false);landfallUI.close();warpUI?.close?.();scenariosUI?.close?.();setBoatOpen(false);setCameraOpen(false);setShareOpen(false);}
    panel.classList.toggle('hidden', !open);
    document.body.classList.toggle('sea-settings-open', open);
    seaSettingsButton.setAttribute('aria-expanded', String(open));
    if(open)hideSea.focus({preventScroll:true});
  }
  function togglePanel() { setPanelOpen(panel.classList.contains('hidden')); }
  const boatPanel = document.createElement('section');
  boatPanel.id = 'boat-panel';
  boatPanel.hidden=true;
  boatPanel.setAttribute('aria-labelledby','boat-title');
  boatPanel.innerHTML = `<div class="panel-header"><strong id="boat-title">Ship settings</strong></div>
    <div class="panel-body" id="boat-controls"></div>`;
  const boatBody=boatPanel.querySelector('.panel-body');
  panel.before(boatPanel);
  const collapseBoat = document.createElement('button');
  controlIcon(collapseBoat,'close','Hide ship settings');
  collapseBoat.onclick = () => {setBoatOpen(false);shipSettingsButton.focus();};
  boatPanel.querySelector('.panel-header').append(collapseBoat);
  function setBoatOpen(open){
    if(open){setPerformanceOpen(false);setPanelOpen(false);setCaptainOpen(false);landfallUI.close();warpUI?.close?.();scenariosUI?.close?.();setCameraOpen(false);setShareOpen(false);}
    boatPanel.hidden=!open;shipSettingsButton.setAttribute('aria-expanded',String(open));document.body.classList.toggle('ship-settings-open',open);
    if(open)collapseBoat.focus({preventScroll:true});
  }
  const prowLabel = document.createElement('label');
  prowLabel.textContent = 'Show ship';
  const prowToggle = document.createElement('input');
  prowToggle.type = 'checkbox'; prowToggle.checked = boat.showProw;
  prowToggle.addEventListener('change', () => { boat.showProw = prowToggle.checked; });
  prowLabel.append(prowToggle); boatBody.append(prowLabel);
  boat.crew=qs.get('crew')!=='0';
  const crewLabel=document.createElement('label');crewLabel.textContent='Show crew';
  const crewToggle=document.createElement('input');crewToggle.type='checkbox';crewToggle.checked=boat.crew;crewToggle.disabled=!crew;
  crewToggle.addEventListener('change',()=>{boat.crew=crewToggle.checked;});crewLabel.append(crewToggle);boatBody.append(crewLabel);
  const effectsLabel = document.createElement('label'); effectsLabel.textContent = 'Wakes & spray';
  const effectsToggle = document.createElement('input'); effectsToggle.type = 'checkbox'; effectsToggle.checked = boat.effects;
  effectsToggle.addEventListener('change', () => { boat.effects = effectsToggle.checked; });
  effectsLabel.append(effectsToggle); boatBody.append(effectsLabel);
  const fleetDraft=fleetConfig.map(entry=>({...entry}));
  const applyFleet=()=>{
    const hasActiveFollower=fleetDraft.some(entry=>entry.enabled);
    const url=new URL(location.href);
    url.searchParams.set('fleet',fleetToSearch(fleetDraft));
    url.searchParams.set('follower',hasActiveFollower?'1':'0');
    if(!hasActiveFollower&&url.searchParams.has('state')){
      const st=decodeGameStateParam(url.searchParams.get('state'));
      if(st&&st.encounter){
        delete st.encounter;
        const enc=encodeGameStateParam(st);
        if(enc)url.searchParams.set('state',enc);
        else url.searchParams.delete('state');
      }
    }
    location.assign(url.href);
  };
  const followerLabel=document.createElement('label');followerLabel.textContent='Following ships';
  const followerToggle=document.createElement('input');followerToggle.id='follower-toggle';followerToggle.type='checkbox';followerToggle.checked=followerEnabled;
  followerToggle.addEventListener('change',()=>{
    if(!fleetDraft.length&&followerToggle.checked)fleetDraft.push({modelId:SHIP_ID,enabled:true});
    for(const entry of fleetDraft)entry.enabled=followerToggle.checked;applyFleet();
  });
  followerLabel.append(followerToggle);boatBody.append(followerLabel);
  const fleetBox=document.createElement('fieldset');fleetBox.id='fleet-controls';
  const fleetLegend=document.createElement('legend');fleetLegend.textContent='Fleet';fleetBox.append(fleetLegend);
  const fleetRows=document.createElement('div');fleetBox.append(fleetRows);
  const addFollower=document.createElement('button');addFollower.id='fleet-add';addFollower.textContent='Add following ship';
  const applyFollower=document.createElement('button');applyFollower.id='fleet-apply';applyFollower.textContent='Apply fleet';applyFollower.addEventListener('click',applyFleet);
  function refreshFleetRows(){
    fleetRows.replaceChildren();addFollower.disabled=fleetDraft.length>=MAX_FOLLOWERS;
    for(const [index,entry]of fleetDraft.entries()){
      const row=document.createElement('div');row.style.cssText='display:flex;gap:6px;align-items:center;margin:6px 0;flex-wrap:wrap';
      const label=document.createElement('label');label.textContent='Ship '+(index+1);label.style.cssText='display:flex;gap:6px;align-items:center;flex:1';
      const enabled=document.createElement('input');enabled.type='checkbox';enabled.checked=entry.enabled;enabled.setAttribute('aria-label','Enable following ship '+(index+1));
      enabled.onchange=()=>entry.enabled=enabled.checked;
      const select=document.createElement('select');select.id='fleet-model-'+index;select.setAttribute('aria-label','Following ship '+(index+1)+' model');select.style.cssText='min-width:100px;max-width:100%;flex:1';
      for(const model of READY_SHIPS){const option=document.createElement('option');option.value=model.id;option.textContent=model.name;select.append(option);}
      select.value=entry.modelId;select.onchange=()=>entry.modelId=select.value;
      const factionSelect=document.createElement('select');factionSelect.id='fleet-faction-'+index;factionSelect.setAttribute('aria-label','Following ship '+(index+1)+' allegiance');
      for(const [val,text] of [['friendly','Friendly'],['enemy','Enemy']]){const option=document.createElement('option');option.value=val;option.textContent=text;factionSelect.append(option);}
      factionSelect.value=normalizeVesselFaction(entry,{broadside:BROADSIDE_SCENARIO,index});
      factionSelect.onchange=()=>{entry.faction=factionSelect.value;};
      const remove=document.createElement('button');remove.type='button';remove.textContent='Remove';remove.setAttribute('aria-label','Remove following ship '+(index+1));
      remove.onclick=()=>{fleetDraft.splice(index,1);refreshFleetRows();};
      label.append(enabled,select,factionSelect);row.append(label,remove);fleetRows.append(row);
    }
  }
  addFollower.onclick=()=>{if(fleetDraft.length<MAX_FOLLOWERS){fleetDraft.push({modelId:SHIP_ID,enabled:true,faction:'friendly'});refreshFleetRows();}};
  fleetBox.append(addFollower,applyFollower);refreshFleetRows();boatBody.append(fleetBox);
  const followerStatus=document.createElement('p');followerStatus.id='follower-status';boatBody.append(followerStatus);
  const instruments=createSailingInstruments(boat,qs,boatBody);
  const cameraDock=document.createElement('div'); cameraDock.id='camera-dock';
  cameraDock.setAttribute('role','group'); cameraDock.setAttribute('aria-label','Scene controls');
  const cameraButton=controlIcon(document.createElement('button'),'camera','Camera views');
  cameraButton.setAttribute('aria-controls','camera-panel');cameraButton.setAttribute('aria-expanded','false');
  const cameraPanel=document.createElement('section');cameraPanel.id='camera-panel';cameraPanel.hidden=true;cameraPanel.setAttribute('aria-labelledby','camera-title');
  cameraPanel.innerHTML='<div class="panel-header"><strong id="camera-title">View</strong></div><div class="panel-body camera-choices"></div>';
  const cameraBody=cameraPanel.querySelector('.panel-body');
  const cameraClose=controlIcon(document.createElement('button'),'close','Hide camera views');
  cameraClose.onclick=()=>{setCameraOpen(false);cameraButton.focus();};cameraPanel.querySelector('.panel-header').append(cameraClose);
  panel.before(cameraPanel);
  function setCameraOpen(open){
    if(open){setPerformanceOpen(false);setPanelOpen(false);setCaptainOpen(false);landfallUI.close();warpUI?.close?.();scenariosUI?.close?.();setBoatOpen(false);setShareOpen(false);}
    cameraPanel.hidden=!open;cameraButton.setAttribute('aria-expanded',String(open));document.body.classList.toggle('camera-open',open);
    if(open)cameraClose.focus({preventScroll:true});
  }
  cameraButton.onclick=()=>setCameraOpen(cameraPanel.hidden);cameraDock.append(cameraButton);
  const cameraButtons=new Map();
  for(const [mode,label] of [['boat','Boat camera'],['crows-nest',"Crow's nest"],['free','Free camera'],['ship','View ship']]) {
    const button=document.createElement('button'); button.textContent=label;
    button.addEventListener('click',()=>{
      shipOrbit.fleet=false;shipOrbit.wildlife=false;
      if(spyglassActive)setSpyglassActive(false);
      if(mode==='crows-nest'){
        setBoatViewStation(boat,'crows-nest');
        setCameraMode('boat');
        boatEyePosition(eyePosition,boat);
        cam.x=eyePosition[0];cam.y=eyePosition[1];cam.z=eyePosition[2];
        cam.yaw=0;cam.pitch=-3.5*D2R;
      }else{
        if(mode==='boat')setBoatViewStation(boat,'deck');
        setCameraMode(mode);
      }
      updateHelp();
      setCameraOpen(false);cameraButton.focus();helm?.update?.(performance.now(),true);
    });
    cameraBody.append(button); cameraButtons.set(mode,button);
  }
  const fleetViewButton=document.createElement('button');fleetViewButton.textContent='View fleet';fleetViewButton.id='view-fleet';fleetViewButton.disabled=!followerEnabled;
  fleetViewButton.onclick=()=>{setCameraMode('ship');shipOrbit.fleet=true;shipOrbit.wildlife=false;shipOrbit.fleetZoom=1;shipOrbit.elevation=.31;setCameraOpen(false);};cameraBody.append(fleetViewButton);
  const recenterView=document.createElement('button');recenterView.textContent='Centre inspection view';
  recenterView.onclick=()=>{shipOrbit.panX=shipOrbit.panY=shipOrbit.panZ=0;setCameraOpen(false);};cameraBody.append(recenterView);
  const mobilePadToggleBtn=document.createElement('button');mobilePadToggleBtn.id='camera-mobile-pad-toggle';mobilePadToggleBtn.textContent='Free-cam touch pad';mobilePadToggleBtn.setAttribute('aria-pressed','false');
  mobilePadToggleBtn.onclick=()=>{setCameraMode('free');freeCamMobile?.setManualPadEnabled(!freeCamMobile.manualPadEnabled);setCameraOpen(false);};
  const gyroPanelToggleBtn=document.createElement('button');gyroPanelToggleBtn.id='camera-gyro-toggle';gyroPanelToggleBtn.textContent='Free-cam motion look (Gyro)';gyroPanelToggleBtn.setAttribute('aria-pressed','false');
  gyroPanelToggleBtn.onclick=async()=>{setCameraMode('free');await freeCamMobile?.toggleGyro();setCameraOpen(false);};
  const photoModePanelBtn=document.createElement('button');photoModePanelBtn.id='camera-photo-mode';photoModePanelBtn.textContent='Photo & Movie Studio (O)';
  photoModePanelBtn.onclick=()=>{setCameraOpen(false);photoMode?.enter();};
  const skelModeLabels=['Skeleton: Internal (206 bones)','Skeleton: Anatomy (206 bones)','Skeleton: Día de los Muertos'];
  const skelModeBtn=document.createElement('button');skelModeBtn.id='camera-skeleton-mode';
  const syncSkelBtn=()=>{skelModeBtn.textContent=skelModeLabels[getCrewSkeletonMode()]||skelModeLabels[0];};
  syncSkelBtn();
  skelModeBtn.onclick=()=>{setCrewSkeletonMode((getCrewSkeletonMode()+1)%3);syncSkelBtn();};
  window.oceanSkeletonMode={
    get:()=>getCrewSkeletonMode(),
    set:(m)=>{const v=setCrewSkeletonMode(m);syncSkelBtn();return v;},
    cycle:()=>{const v=setCrewSkeletonMode((getCrewSkeletonMode()+1)%3);syncSkelBtn();return v;},
    modes:HUMAN_SKELETON_MODE,
  };
  window.oceanCrewPhysics={
    triggerKnockdown:(crewOrId,opts={})=>{
      const v0=vessels[0];
      const roster=v0?.crew?.state?.crew??[];
      const target=typeof crewOrId==='string'?roster.find((c)=>c.id===crewOrId):crewOrId??roster[0];
      return target?triggerCrewPhysicalKnockdown(target,v0?.boat??null,opts):null;
    },
  };
  window.oceanCommand={
    list:HUMAN_COMMAND_NAMES,
    parse:parseHumanCommand,
    issue:(crewOrId,commandInput,opts={})=>{
      const v0=vessels[0];
      const roster=v0?.crew?.state?.crew??[];
      if(crewOrId==='all'){
        return roster.filter((c)=>c.casualtyState!=='fallen').map((c)=>issueCrewCommand(c,commandInput,opts));
      }
      const target=typeof crewOrId==='string'?roster.find((c)=>c.id===crewOrId):crewOrId??roster[0];
      return target?issueCrewCommand(target,commandInput,opts):null;
    },
    clear:(crewOrId)=>{
      const v0=vessels[0];
      const roster=v0?.crew?.state?.crew??[];
      if(!crewOrId||crewOrId==='all'){for(const c of roster)clearCrewCommand(c);return true;}
      const target=typeof crewOrId==='string'?roster.find((c)=>c.id===crewOrId):crewOrId;
      clearCrewCommand(target);
      return Boolean(target);
    },
    getState:()=>{
      const roster=vessels[0]?.crew?.state?.crew??[];
      return roster.filter((c)=>c.activeCommand).map((c)=>({
        id:c.id,
        command:c.activeCommand.id,
        elapsed:+c.activeCommand.elapsed.toFixed(2),
        blend:+c.activeCommand.blend.toFixed(2),
      }));
    },
  };
  cameraBody.append(photoModePanelBtn,skelModeBtn,mobilePadToggleBtn,gyroPanelToggleBtn);
  const cameraHint=document.createElement('p');cameraHint.className='help';
  cameraHint.textContent='View ship: drag to orbit; two fingers pan and pinch to zoom. Free camera on mobile: left thumbstick moves, ▲/▼ sets altitude, pinch or −/+ sets speed, and Motion aims by tilting your device.';
  cameraBody.append(cameraHint);
  const seaSettingsButton = controlIcon(document.createElement('button'),'weather','Sea settings');
  seaSettingsButton.setAttribute('aria-controls', 'panel');
  seaSettingsButton.setAttribute('aria-expanded', 'false');
  seaSettingsButton.onclick = togglePanel;
  const captainButton=controlIcon(document.createElement('button'),'captain','Captain');
  captainButton.id='captain-button';
  const shipSettingsButton=controlIcon(document.createElement('button'),'ship','Ship settings');
  shipSettingsButton.setAttribute('aria-controls','boat-panel');shipSettingsButton.setAttribute('aria-expanded','false');
  shipSettingsButton.onclick=()=>setBoatOpen(boatPanel.hidden);
  captainButton.setAttribute('aria-controls','captain-panel');captainButton.setAttribute('aria-expanded','false');
  const captainPanel=document.createElement('section');captainPanel.id='captain-panel';captainPanel.hidden=true;
  captainPanel.setAttribute('aria-labelledby','captain-title');
  captainPanel.innerHTML='<div class="panel-header"><strong id="captain-title">Captain’s orders</strong></div><div class="panel-body"><p>Command the ship. The crew attends to its stations.</p></div>';
  panel.before(captainPanel);
  const captainBody=captainPanel.querySelector('.panel-body'),captainHide=document.createElement('button');
  const captainSound=document.createElement('button');captainSound.textContent='Enable sound';captainSound.setAttribute('aria-pressed','false');
  captainSound.onclick=()=>soundButton.click();captainBody.append(captainSound);
  controlIcon(captainHide,'close','Hide captain orders');
  captainHide.onclick=()=>{setCaptainOpen(false);captainButton.focus();};captainPanel.querySelector('.panel-header').append(captainHide);
  function setCaptainOpen(open){
    captainPanel.hidden=!open;document.body.classList.toggle('captain-open',open);captainButton.setAttribute('aria-expanded',String(open));
    if(open){try{folkCard?.hide?.();}catch{}try{buildingCard?.hide?.();}catch{}emoteTray?.close?.();setPerformanceOpen(false);setPanelOpen(false);landfallUI.close();warpUI?.close?.();scenariosUI?.close?.();setBoatOpen(false);setCameraOpen(false);setShareOpen(false);if(document.pointerLockElement)document.exitPointerLock();captainHide.focus({preventScroll:true});}
    else{captainCustomizer?.close?.();}
  }
  captainButton.onclick=()=>setCaptainOpen(captainPanel.hidden);
  addEventListener('keydown',e=>{if(e.key==='Escape'&&!captainPanel.hidden)captainHide.click();});
  // Canonical Captain identity, live 48-locus customizer, continuous aging clock, and 206-bone GPU emotes.
  {
    const safeCaptainDateMs=()=>{
      const v=voyageCtl?.voyage?.dateMs;
      if(Number.isFinite(v))return v;
      const d=Date.parse(astronomy?.state?.date);
      return Number.isFinite(d)?d:(continuedCareer?.voyage?.dateMs??DEFAULT_DEPARTURE.dateMs);
    };
    const urlCap=qs.has('cap')?parseProfileFromUrlParam(qs.get('cap'),safeCaptainDateMs()):null;
    const savedCap=continuedCareer?.career?.captainProfile?normalizeCaptainProfile(continuedCareer.career.captainProfile,safeCaptainDateMs()):null;
    captainProfile=urlCap??savedCap??createDefaultCaptainProfile({dateMs:safeCaptainDateMs()});
    captainProfileCustomized=Boolean(urlCap||savedCap);

    captainDiscourseContext=()=>{
      const p=captainProfile??createDefaultCaptainProfile({dateMs:safeCaptainDateMs()});
      const hon=captainHonorifics(p);
      const age=Math.round(captainAgeAt(p,safeCaptainDateMs()));
      const gen=careerPort?.getDynasty?.()?.generation??1;
      return {name:p.name,sex:p.sex,age,generation:gen,...hon};
    };

    placeCaptainPreviewCamera=()=>{
      const rightShift=innerWidth>=760?0.32:0;
      const targetH=1.32;
      if(ashore.on&&terrain){
        const gy=Number.isFinite(ashore.y)?ashore.y:terrain.groundSample(ashore.x,ashore.z);
        const capYaw=Number.isFinite(mateAshore?.captainFigure?.yaw)?mateAshore.captainFigure.yaw:ashore.loco.yaw;
        const theta=capYaw+captainPreview.orbitYaw;
        const dist=captainPreview.distance;
        const pitch=captainPreview.orbitPitch;
        const horizDist=Math.cos(pitch)*dist;
        const goalX=ashore.x+Math.sin(theta)*horizDist;
        const goalZ=ashore.z+Math.cos(theta)*horizDist;
        const pivotY=(Number.isFinite(gy)?gy:0)+targetH;
        let safeFrac=1;
        if(typeof resolveAshoreCameraPullback==='function'){
          const wo=terrain.getWorldOffset?.(ashoreWoScratch)??null;
          safeFrac=resolveAshoreCameraPullback(ashore.x,pivotY,ashore.z,goalX,pivotY,goalZ,ashoreOpen,terrain.forestTrunks,terrain.vineyardTrunks,wo,0.45);
        }
        const cx=ashore.x+(goalX-ashore.x)*safeFrac;
        const cz=ashore.z+(goalZ-ashore.z)*safeFrac;
        const camGround=terrain.groundSample(cx,cz);
        const cy=Math.max((Number.isFinite(camGround)?camGround:gy)+0.48,pivotY+Math.sin(pitch)*dist*safeFrac);
        const dx0=ashore.x-cx,dz0=ashore.z-cz;
        const baseYaw=Math.atan2(dx0,-dz0);
        const lookX=ashore.x+Math.cos(baseYaw)*rightShift;
        const lookZ=ashore.z+Math.sin(baseYaw)*rightShift;
        const dx=lookX-cx,dy=pivotY-cy,dz=lookZ-cz;
        const h=Math.max(0.05,Math.hypot(dx,dz));
        cam.x=cx;cam.y=cy;cam.z=cz;
        cam.yaw=Math.atan2(dx,-dz);
        cam.pitch=Math.atan2(dy,h);
        if(!spyglassActive)cam.fovY=44*D2R;
        return;
      }
      const cap=vessels[0]?.crew?.state?.crew?.find(s=>s.role==='Captain'||s.roles?.includes?.('captain'));
      if(!cap?.position)return;
      const hRad=(boat.heading||0)*D2R,pitchB=boat.pitch||0,rollB=boat.roll||0;
      const tlx=cap.position[0];
      // Use live pelvis Y (+0.36 m = upper chest/shoulders) when musculo physics is active, since cap.position[1]
      // tracks foot-deck height (~3.86 m) while pelvis sits near 3.97 m (head ~4.65 m, NOT 5.18 m!).
      const livePelvisY=cap.torqueCtrl?.state?.pos?.[1];
      const tly=Number.isFinite(livePelvisY)?(livePelvisY+0.36):(cap.position[1]+targetH);
      const tlz=cap.position[2];
      // Anchor default orbit strictly INBOARD toward open centerline deck (never outboard across bulwark cannons/shrouds).
      const inboardBaseYaw=Math.atan2(-tlx*0.95,-1.55);
      const theta=inboardBaseYaw+captainPreview.orbitYaw;
      const dist=captainPreview.distance;
      const horizDist=Math.cos(captainPreview.orbitPitch)*dist;
      const maxInboardX=Math.max(0.8,(boat.beam||6)*0.34);
      const clx=Math.max(-maxInboardX,Math.min(maxInboardX,tlx+Math.sin(theta)*horizDist));
      const cly=tly+Math.sin(captainPreview.orbitPitch)*dist+0.06;
      const clz=tlz+Math.cos(theta)*horizDist;
      // Turn the captain gently toward the preview camera so you see their face, eyes, hair, and coat front-on!
      const faceCamYaw=Math.atan2(clx-tlx,clz-tlz);
      captainPreview.lockedViewYaw=faceCamYaw;
      cap.yaw=faceCamYaw;
      boatRotate(captainPreview.targetScratch,tlx,tly,tlz,hRad,pitchB,rollB);
      const tx=captainPreview.targetScratch[0]+boat.x;
      const ty=captainPreview.targetScratch[1]+boat.heave;
      const tz=captainPreview.targetScratch[2]+boat.z;
      boatRotate(captainPreview.camScratch,clx,cly,clz,hRad,pitchB,rollB);
      const cx=captainPreview.camScratch[0]+boat.x;
      const cy=captainPreview.camScratch[1]+boat.heave;
      const cz=captainPreview.camScratch[2]+boat.z;
      const dx0=tx-cx,dz0=tz-cz;
      const baseYaw=Math.atan2(dx0,-dz0);
      const lookX=tx+Math.cos(baseYaw)*rightShift;
      const lookZ=tz+Math.sin(baseYaw)*rightShift;
      const dx=lookX-cx,dy=ty-cy,dz=lookZ-cz;
      const h=Math.max(0.05,Math.hypot(dx,dz));
      cam.x=cx;cam.y=cy;cam.z=cz;
      cam.yaw=Math.atan2(dx,-dz);
      cam.pitch=Math.atan2(dy,h);
      if(!spyglassActive)cam.fovY=44*D2R;
    };

    const openCaptainPreview=()=>{
      if(!captainPreviewSaved){
        captainPreviewSaved={
          wasAshore:Boolean(ashore.on),
          mode:cameraMode,
          orbit:{...shipOrbit},
          ashoreThirdPerson:ashore.thirdPerson,
          camX:cam.x,
          camY:cam.y,
          camZ:cam.z,
          camYaw:cam.yaw,
          camPitch:cam.pitch,
          fovY:cam.fovY,
          showProw:boat.showProw,
        };
      }
      captainPreview.active=true;
      captainPreview.orbitPitch=0.04;
      if(ashore.on){
        ashore.thirdPerson=true;
        captainPreview.distance=2.05;
        captainPreview.orbitYaw=0.28;
        updateAshoreHud?.();
      }else{
        setCameraMode('ship');
        boat.showProw=true;
        shipOrbit.fleet=false;
        shipOrbit.wildlife=false;
        captainPreview.lockedViewYaw=0;
        const cap=vessels[0]?.crew?.state?.crew?.find(s=>s.role==='Captain'||s.roles?.includes?.('captain'));
        if(cap){
          cap.yaw=Math.PI;
          cap.visible=true;
          if(cap.rotation)cap.rotation.set([0,Math.sin(Math.PI*0.5),0,Math.cos(Math.PI*0.5)]);
        }
        captainPreview.distance=1.85;
        captainPreview.orbitYaw=0;
        syncPlayerCaptain();
      }
      placeCaptainPreviewCamera();
    };
    const closeCaptainPreview=()=>{
      captainPreview.active=false;
      if(!captainPreviewSaved)return;
      const prev=captainPreviewSaved;
      captainPreviewSaved=null;
      if(!spyglassActive&&Number.isFinite(prev.fovY))cam.fovY=prev.fovY;
      if(Boolean(ashore.on)!==prev.wasAshore){
        if(ashore.on)placeAshoreCamera(0,true);
        return;
      }
      if(ashore.on){
        ashore.thirdPerson=prev.ashoreThirdPerson;
        cam.yaw=prev.camYaw;
        cam.pitch=prev.camPitch;
        placeAshoreCamera(0,true);
        updateAshoreHud?.();
      }else{
        boat.showProw=prev.showProw;
        Object.assign(shipOrbit,prev.orbit);
        cam.x=prev.camX;cam.y=prev.camY;cam.z=prev.camZ;
        cam.yaw=prev.camYaw;cam.pitch=prev.camPitch;
        if(cameraMode!==prev.mode)setCameraMode(prev.mode);
      }
    };

    applyLiveCaptainProfile=(profile,{persist=true,markCustom=true}={})=>{
      const dateMs=safeCaptainDateMs();
      const next=normalizeCaptainProfile(profile,dateMs);
      captainProfile=next;
      if(markCustom)captainProfileCustomized=true;
      if(persist&&careerPort?.setCaptainProfile)careerPort.setCaptainProfile(next);
      const capRes=vessels[0]?.crew?.syncCaptainAppearance?.(next,{dateMs});
      const mateRes=mateAshore?syncMateFigureAppearance(mateAshore,next,dateMs):null;
      if(mateAshore)mateSoldiers?.refreshAppearance?.();
      const capSex=next.sex==='female'?'female':'male';
      const capBio=capRes?.biometrics??mateRes?.biometrics??null;
      const capAge=capRes?.age??mateRes?.age??captainAgeAt(next,dateMs);
      const capOutfit=capSex==='female'?'captain-female':'captain';
      if(captainTorqueCtrl)setMusculoBio(captainTorqueCtrl,{biometrics:capBio,outfitId:capOutfit,sex:capSex,ageYears:capAge});
      if(playerDeckPhys?.torqueCtrl)setMusculoBio(playerDeckPhys.torqueCtrl,{biometrics:capBio,outfitId:capOutfit,sex:capSex,ageYears:capAge});
      captainCustomizer?.sync?.();
      sceneAudio?.onCaptainProfileChanged?.();
      if(markCustom)syncBrowserUrlState?.(performance.now(),true);
      return next;
    };

    syncLivingAges=(force=false)=>{
      const dateMs=safeCaptainDateMs();
      if(!Number.isFinite(dateMs))return;
      const yr=Math.floor(dateMs/CAPTAIN_YEAR_MS);
      if(!force&&yr===lastAgedYear)return;
      lastAgedYear=yr;
      vessels[0]?.crew?.syncAges?.(dateMs);
      if(firstMate&&Number.isFinite(firstMate.birthDateMs)){
        firstMate.age=Math.round(ageFromBirthDate(firstMate.birthDateMs,dateMs,firstMate.age??30));
      }
      if(mateAshore){
        if(mateAshore.figure?.soul&&Number.isFinite(mateAshore.figure.birthDateMs)){
          mateAshore.figure.soul.age=Math.round(ageFromBirthDate(mateAshore.figure.birthDateMs,dateMs,mateAshore.figure.soul.age??30));
        }
        if(mateAshore.captainFigure?.soul&&captainProfile){
          mateAshore.captainFigure.soul.age=Math.round(captainAgeAt(captainProfile,dateMs));
        }
        mateSoldiers?.refreshAppearance?.();
      }
      if(terrain?.port?.streets&&refreshTownsfolkAges(terrain.port.streets,dateMs)){
        townsfolk?.refresh?.(terrain.port);
      }
      captainCustomizer?.sync?.();
    };

    captainCustomizer=mountCaptainCustomizer(captainBody,{
      getProfile:()=>captainProfile,
      getDateMs:safeCaptainDateMs,
      getDynasty:()=>careerPort?.getDynasty?.()??{generation:1,ancestors:[]},
      onChange:next=>applyLiveCaptainProfile(next,{persist:true,markCustom:true}),
      onOpenPreview:openCaptainPreview,
      onClosePreview:closeCaptainPreview,
    });

    const gatherNearbyEmoteActors=()=>{
      const actors=[];
      if(ashore.on){
        if(mateAshore?.figure?.visible){
          const f=mateAshore.figure;
          actors.push({identity:CREW_FACE_SPEAKER_MATE_ID,sex:f.sex,distM:Math.hypot((f.position[0]??0)-ashore.x,(f.position[2]??0)-ashore.z)});
        }
        const entries=typeof gatherStreetEntries==='function'?gatherStreetEntries():[];
        for(let i=0;i<entries.length;i++){
          const e=entries[i];
          const p=e?.position;
          if(!p)continue;
          const d=Math.hypot(p.x-ashore.x,p.z-ashore.z);
          if(d<=12)actors.push({identity:e.index>>>0,sex:e.soul?.sex==='f'?'female':'male',distM:d});
        }
      }else{
        const crewList=vessels[0]?.crew?.state?.crew??[];
        const cap=crewList.find(s=>s.role==='Captain'||s.roles?.includes?.('captain'));
        if(cap){
          for(let i=0;i<crewList.length;i++){
            const s=crewList[i];
            if(!s||s===cap||!Number.isInteger(s.faceIdentity))continue;
            const d=Math.hypot((s.position[0]??0)-(cap.position[0]??0),(s.position[2]??0)-(cap.position[2]??0));
            if(d<=12)actors.push({identity:s.faceIdentity>>>0,sex:s.sex,distM:d});
          }
        }
      }
      return actors;
    };

    const ensureEmoteVisible=()=>{
      if(ashore.on&&!ashore.thirdPerson){
        ashore.thirdPerson=true;
        ashore.camDistTarget=Math.max(2.8,ashore.camDistTarget);
        cam.pitch=-0.14;
        placeAshoreCamera(0,true);
        updateAshoreHud?.();
      }else if(!ashore.on&&cameraMode==='boat'){
        setCameraMode('ship');
        shipOrbit.fleet=false;shipOrbit.wildlife=false;
        shipOrbit.distance=Math.min(shipOrbit.distance,8.5);
        shipOrbit.elevation=0.16;
      }
    };

    playerEmotes=createPlayerEmoteController({
      getCaptainIdentity:()=>PLAYER_CAPTAIN_FACE_IDENTITY,
      getCaptainSex:()=>captainProfile?.sex??'female',
      getNearbyActors:gatherNearbyEmoteActors,
      onStateChange:()=>{
        emoteTray?.sync?.();
        emoteToggleBtn?.classList?.toggle?.('is-active',playerEmotes.isActive());
      },
    });
    emoteTray=mountPlayerEmoteTray(document.body,{
      controller:playerEmotes,
      onTrigger:()=>ensureEmoteVisible(),
    });
    maybeTriggerSpokenEmote=text=>{
      const hit=parseEmoteVoiceCommand(text);
      if(!hit||!playerEmotes)return null;
      if(hit.action==='stop'){playerEmotes.cancel();return hit;}
      if(!hit.emote)return null;
      ensureEmoteVisible();
      return playerEmotes.trigger(hit.emote.id,performance.now()*0.001);
    };

    // Apply initial captain profile to the flagship company and GPU musculoskeletal controllers immediately
    // (skipping when a non-European historical scenario like 2550 BCE Ancient Egypt supplies its own period captain).
    const isPeriodNonEuroCrew=vessels[0]?.crew?.state?.crewCulture==='ancient-egypt';
    const initCapRes=isPeriodNonEuroCrew?null:vessels[0]?.crew?.syncCaptainAppearance?.(captainProfile,{dateMs:safeCaptainDateMs()});
    if(captainProfile&&!isPeriodNonEuroCrew){
      const initSex=captainProfile.sex==='female'?'female':'male';
      const initBio=initCapRes?.biometrics??null;
      const initAge=initCapRes?.age??captainAgeAt(captainProfile,safeCaptainDateMs());
      const initOutfit=initSex==='female'?'captain-female':'captain';
      if(captainTorqueCtrl)setMusculoBio(captainTorqueCtrl,{biometrics:initBio,outfitId:initOutfit,sex:initSex,ageYears:initAge});
      if(playerDeckPhys?.torqueCtrl)setMusculoBio(playerDeckPhys.torqueCtrl,{biometrics:initBio,outfitId:initOutfit,sex:initSex,ageYears:initAge});
    }

    window.oceanCaptainProfile={
      get:()=>captainProfile,
      set:patch=>applyLiveCaptainProfile({...captainProfile,...patch},{persist:true,markCustom:true}),
      openCustomizer:()=>{setCaptainOpen(true);captainCustomizer?.open?.();},
      closeCustomizer:()=>captainCustomizer?.close?.(),
      preview:()=>({active:captainPreview.active,orbitYaw:captainPreview.orbitYaw,orbitPitch:captainPreview.orbitPitch,distance:captainPreview.distance}),
      age:()=>captainAgeAt(captainProfile,safeCaptainDateMs()),
      dynasty:()=>careerPort?.getDynasty?.()??{generation:1,ancestors:[]},
      passHelmToHeir:opts=>careerPort?.passHelmToHeir?.(opts)??null,
    };
    window.oceanEmotes={
      list:PLAYER_EMOTES,
      trigger:id=>{
        ensureEmoteVisible();
        const res=playerEmotes.trigger(id,performance.now()*0.001);
        const cmdKey=res?.emote?.key??(typeof id==='string'?id:null);
        if(cmdKey&&parseHumanCommand(cmdKey)){
          const roster=vessels[0]?.crew?.state?.crew??[];
          // Up to 2 free nearby deckhands physically mirror/react via the 206-bone GPU neural command policy!
          const free=roster.filter((c)=>c.casualtyState!=='fallen'&&!c.job&&!c.seatedPose&&c.role!=='Helmsman').slice(0,2);
          for(const mate of free)issueCrewCommand(mate,cmdKey);
        }
        return res;
      },
      cancel:()=>{
        playerEmotes.cancel();
        window.oceanCommand?.clear('all');
      },
      toggleTray:()=>emoteTray.toggle(),
      isOpen:()=>emoteTray.isOpen(),
      sample:()=>playerEmotes.sample(performance.now()*0.001),
      applyRemotePacket:pkt=>playerEmotes.applyRemotePacket(pkt,performance.now()*0.001),
    };
  }
  const crewStatus=document.createElement('p');crewStatus.id='crew-status';crewStatus.setAttribute('role','status');crewStatus.textContent=crewError||'Sea watch · 12 aboard';captainBody.append(crewStatus);
  const orderButtons=new Map(),orders=document.createElement('div');orders.className='captain-orders';
  for(const order of CAPTAIN_ORDERS){
    const button=document.createElement('button');button.type='button';button.disabled=!crew;button.dataset.order=order.id;
    button.setAttribute('aria-label',order.label);button.setAttribute('aria-pressed',String(order.id==='watch'));
    const name=document.createElement('strong'),detail=document.createElement('span');name.textContent=order.label;detail.textContent=order.detail;button.append(name,detail);
    button.onclick=()=>{
      if(crew?.order(boat,order.id)){
        // Sail hands leave the guns only while canvas needs them; the sea watch secures the battery.
        if(order.id==='watch')shipGuns.standDown();
        commandFriendlyFleet(vessels,{type:'crew',id:order.id},{anchorEnv:anchorEnvironment});
        sceneAudio.order(order.id,{boat});
        if(['full','reduced','furl','transfer'].includes(order.id))sceneAudio.event?.({type:'sail-handling',order:order.id},boat);
        propulsionInput.value=boat.propulsion;showPropulsionControls();for(const [i,key] of SAIL_KEYS.entries())sailInputs[i].input.value=boat[key]*100;updateCrewUI();
      }
    };
    orders.append(button);orderButtons.set(order.id,button);
  }
  captainBody.append(orders);
  const anchorDrop=document.createElement('button'),anchorWeigh=document.createElement('button');
  anchorDrop.id='drop-anchor';anchorDrop.setAttribute('aria-label','Drop anchor');anchorDrop.innerHTML='<strong>Drop anchor</strong><span>Let go the port anchor near visible land.</span>';
  anchorWeigh.id='weigh-anchor';anchorWeigh.setAttribute('aria-label','Weigh anchor');anchorWeigh.innerHTML='<strong>Weigh anchor</strong><span>Haul in the rode and raise the anchor.</span>';
  anchorDrop.onclick=()=>{if(anchor.drop(boat,anchorEnvironment)){commandFriendlyFleet(vessels,{type:'crew',id:'drop-anchor'},{anchorEnv:anchorEnvironment});sceneAudio.order('drop-anchor',{boat});updateAnchorUI();}};
  anchorWeigh.onclick=()=>{if(anchor.weigh()){commandFriendlyFleet(vessels,{type:'crew',id:'weigh-anchor'},{anchorEnv:anchorEnvironment});sceneAudio.order('weigh-anchor',{boat});updateAnchorUI();}};
  const captainForageBtn=document.createElement('button');
  captainForageBtn.id='captain-forage-btn';captainForageBtn.type='button';captainForageBtn.hidden=true;
  captainForageBtn.setAttribute('aria-label','Send boats ashore to forage or careen');
  captainForageBtn.innerHTML='<strong>Send boats ashore</strong><span>Forage water, greens &amp; timber or careen the hull.</span>';
  captainForageBtn.onclick=()=>{setCaptainOpen(false);forageShoreBtnRef?.click?.();};
  orders.append(anchorDrop,anchorWeigh,captainForageBtn);
  const anchorStatus=document.createElement('p');anchorStatus.id='anchor-status';anchorStatus.setAttribute('role','status');captainBody.append(anchorStatus);
  if(followerEnabled){
    const squadronRow=document.createElement('label');squadronRow.id='squadron-orders-row';
    squadronRow.style.cssText='display:flex;gap:8px;align-items:center;margin:6px 0;font-size:.92em';
    const squadronCheck=document.createElement('input');squadronCheck.type='checkbox';squadronCheck.id='squadron-gunnery-orders';
    squadronCheck.checked=shouldSquadronObeyGunnery();
    squadronCheck.onchange=()=>{squadronGunneryOrders=squadronCheck.checked;};
    const squadronText=document.createElement('span');
    squadronText.textContent='Friendly ships obey gunnery orders (sailing & anchor orders always followed)';
    squadronRow.append(squadronCheck,squadronText);captainBody.append(squadronRow);
  }
  const gunControls=createGunneryControls(captainBody,shipGuns);
  gunControls.element.hidden=shipGuns.state.guns.length===0;
  gunControls.update();
  const colorsSection=document.createElement('section');colorsSection.className='captain-colors-section';
  colorsSection.style.cssText='margin:8px 0;padding:8px 0;border-top:1px solid rgba(255,255,255,.12);display:grid;gap:6px';
  const colorsRow=document.createElement('div');colorsRow.style.cssText='display:flex;gap:8px;align-items:center;flex-wrap:wrap';
  const colorsLabel=document.createElement('label');colorsLabel.textContent='Ship’s colors';colorsLabel.htmlFor='ship-colors-select';
  const colorsSelect=document.createElement('select');colorsSelect.id='ship-colors-select';
  for(const info of Object.values(SHIP_COLORS)){
    const opt=document.createElement('option');opt.value=info.id;opt.textContent=info.name;
    colorsSelect.append(opt);
  }
  colorsSelect.value=boat.colors??DEFAULT_SHIP_COLORS;
  const strikeBtn=document.createElement('button');strikeBtn.type='button';strikeBtn.id='strike-colors-btn';
  strikeBtn.textContent='Strike colors (Surrender 🏳️)';
  const moraleStatus=document.createElement('p');moraleStatus.id='crew-morale-status';moraleStatus.setAttribute('role','status');
  moraleStatus.style.cssText='margin:0;font-size:.9em;opacity:.92';
  colorsSelect.onchange=()=>{
    // The white flag is a surrender however it is hoisted: the list does what the button does.
    if(getShipColorsInfo(colorsSelect.value).isSurrender&&!boat.damage?.surrendered){strikeBtn.onclick();return;}
    setVesselColors(boat,colorsSelect.value);
    sceneAudio?.onCaptainProfileChanged?.();
    updateCrewUI();helm?.update?.(performance.now(),true);
  };
  strikeBtn.onclick=()=>{
    if(boat.damage?.surrendered){
      setVesselColors(boat,boat.previousColors||DEFAULT_SHIP_COLORS);
      colorsSelect.value=boat.colors;
    }else{
      strikeVesselColors(boat,'Struck colors by Captain’s order');
      sceneAudio.event?.({type:'surrender'},boat);
      shipGuns.standDown();
      for(const key of SAIL_KEYS)boat[key]=0;
      colorsSelect.value='surrender';
      voyageCtl?.logExternal?.('🏳️ Struck our colors and hoisted the white flag of truce.','combat');
    }
    updateCrewUI();helm?.update?.(performance.now(),true);
  };
  colorsRow.append(colorsLabel,colorsSelect,strikeBtn);
  colorsSection.append(colorsRow,moraleStatus);
  captainBody.append(colorsSection);

  const boardingSection=document.createElement('section');boardingSection.className='captain-boarding-section';
  boardingSection.style.cssText='margin:8px 0;padding:8px 0;border-top:1px solid rgba(255,255,255,.12);display:grid;gap:6px';
  const boardingActionsRow=document.createElement('div');boardingActionsRow.style.cssText='display:flex;gap:8px;align-items:center;flex-wrap:wrap';
  const dockPierBtn=document.createElement('button');dockPierBtn.type='button';dockPierBtn.id='dock-pier-btn';
  dockPierBtn.textContent='🪢 Throw mooring lines (Dock)';
  const castOffBtn=document.createElement('button');castOffBtn.type='button';castOffBtn.id='cast-off-btn';
  castOffBtn.textContent='🪢 Cast off lines';
  const boardShipBtn=document.createElement('button');boardShipBtn.type='button';boardShipBtn.id='board-ship-btn';
  boardShipBtn.textContent='⚔️ Grapple & board vessel';
  const sightSailBtn=document.createElement('button');sightSailBtn.type='button';sightSailBtn.id='sight-sail-btn';
  sightSailBtn.textContent='🔭 Sight Strange Sail';
  sightSailBtn.title='Spot a strange sail on the horizon and issue lookout orders (Spyglass, Attack, Board, or Hail)';
  const boardingStatus=document.createElement('p');boardingStatus.id='boarding-docking-status';boardingStatus.setAttribute('role','status');
  boardingStatus.style.cssText='margin:0;font-size:.9em;opacity:.92';
  dockPierBtn.onclick=()=>{
    const thrown=dockingBoarding.throwLines();
    if(!thrown.ok)voyageCtl?.showToast?.(thrown.reason,5);
    updateCrewUI();helm?.update?.(performance.now(),true);
  };
  castOffBtn.onclick=()=>{
    openingArc?.dismiss?.();
    arrivalDebrief?.dismiss?.();
    dockingBoarding.castOff();
    voyageCtl?.promoteActive?.();
    updateCrewUI();helm?.update?.(performance.now(),true);
  };
  // There must be a ship in sight to board: the pooled hull lying dormant over the horizon is not one.
  const boardable=()=>{const ev=getEncounterVessel();return followerEnabled&&ev&&!ev.dormantEncounter&&ev.boat?.showProw?ev:null;};
  boardShipBtn.onclick=()=>{
    const target=boardable();
    if(!target){voyageCtl?.showToast?.('No vessel in sight to board.',4);return;}
    dockingBoarding.boardVessel(target);
    updateCrewUI();helm?.update?.(performance.now(),true);
  };
  sightSailBtn.onclick=()=>{
    setCaptainOpen(false);
    voyageCtl?.triggerSailEncounter?.();
    updateCrewUI();helm?.update?.(performance.now(),true);
  };
  // Tactical boarding order controls (mounted both in captain drawer and live combat banner while melee is active).
  const makeBoardingOrdersBar=()=>{
    const bar=document.createElement('div');bar.className='boarding-orders-bar';
    const orderBtns=new Map();
    const orderLabels={press:'⚔️ Press Deck',hold:'🛡️ Hold Bulwarks',rake:'💥 Swivel Rake'};
    for(const key of [BOARDING_ORDERS.PRESS,BOARDING_ORDERS.HOLD,BOARDING_ORDERS.RAKE]){
      const b=document.createElement('button');b.type='button';b.dataset.order=key;
      b.textContent=orderLabels[key]||key;
      b.onclick=()=>{dockingBoarding.setBoardingOrder(key);updateCrewUI();};
      orderBtns.set(key,b);bar.append(b);
    }
    const qBtn=document.createElement('button');qBtn.type='button';qBtn.textContent='🏳️ Demand Quarter';
    qBtn.onclick=()=>{
      const r=dockingBoarding.demandQuarter();
      voyageCtl?.showToast?.(r.reason,5);
      updateCrewUI();helm?.update?.(performance.now(),true);
    };
    const cutBtn=document.createElement('button');cutBtn.type='button';cutBtn.textContent='🪓 Cut Grapples';
    cutBtn.onclick=()=>{
      const r=dockingBoarding.cutGrapples();
      if(r.ok)voyageCtl?.showToast?.(r.reason,5);
      updateCrewUI();helm?.update?.(performance.now(),true);
    };
    bar.append(qBtn,cutBtn);
    return {bar,orderBtns};
  };
  const drawerBoardingOrders=makeBoardingOrdersBar();
  drawerBoardingOrders.bar.hidden=true;
  const liveBoardingBar=document.createElement('aside');
  liveBoardingBar.id='boarding-live-bar';liveBoardingBar.hidden=true;
  liveBoardingBar.setAttribute('aria-label','Boarding melee orders');
  const liveBoardingTitle=document.createElement('div');liveBoardingTitle.style.cssText='font-weight:600;color:#f6d48d;margin-bottom:2px';
  const liveBoardingOrders=makeBoardingOrdersBar();
  liveBoardingBar.append(liveBoardingTitle,liveBoardingOrders.bar);
  document.body.append(liveBoardingBar);
  boardingActionsRow.append(dockPierBtn,castOffBtn,boardShipBtn,sightSailBtn);
  boardingSection.append(boardingActionsRow,drawerBoardingOrders.bar,boardingStatus);
  captainBody.append(boardingSection);
  function updateAnchorUI(){
    anchorDrop.hidden=anchorWeigh.hidden=anchor.installed===false;
    anchorDrop.disabled=anchor.active||!anchor.eligibility.allowed;anchorDrop.title=anchor.active?'Anchor already deployed':anchor.eligibility.reason;
    anchorWeigh.disabled=!anchor.active||anchor.phase==='weighing';
    const text=anchor.status+(anchor.installed===false?'':anchor.active?` · ${anchor.rode.toFixed(0)} m rode`:' · Requires visible land, safe depth and less than 1.5 knots');
    if(anchorStatus.textContent!==text)anchorStatus.textContent=text;
  }
  updateAnchorUI();
  const crewDetails=document.createElement('details'),crewSummary=document.createElement('summary');
  const companyRoster=crew?.state.crew??[],women=companyRoster.filter(person=>person.sex==='female').length,men=companyRoster.filter(person=>person.sex==='male').length;
  crewSummary.textContent='Ship’s company'+(companyRoster.length?' · '+women+' women · '+men+' men':' · unavailable');crewDetails.append(crewSummary);
  const crewList=document.createElement('ul');crewList.id='crew-roster';
  let crewRows=crew?crew.state.crew.map(s=>{const row=document.createElement('li');row.textContent=`${s.name} · ${s.role}`;crewList.append(row);return row;}):[];
  crewDetails.append(crewList);captainBody.append(crewDetails);
  function refreshCrewRosterDOM(){
    if(!crew?.state?.crew)return;
    const roster=crew.state.crew;
    const wCount=roster.filter(p=>p.sex==='female').length,mCount=roster.filter(p=>p.sex==='male').length;
    crewSummary.textContent='Ship’s company · '+wCount+' women · '+mCount+' men';
    if(crewRows.length!==roster.length){
      crewList.replaceChildren();
      crewRows=roster.map(s=>{const row=document.createElement('li');row.textContent=`${s.name} · ${s.role}`;crewList.append(row);return row;});
    }
  }
  function updateCrewUI(){
    if(colorsSelect&&document.activeElement!==colorsSelect)colorsSelect.value=boat.colors??DEFAULT_SHIP_COLORS;
    if(strikeBtn){
      const isSurr=Boolean(boat.damage?.surrendered||boat.colors==='surrender');
      strikeBtn.textContent=isSurr?'Re-hoist national colors':'Strike colors (Surrender 🏳️)';
      strikeBtn.setAttribute('aria-pressed',String(isSurr));
    }
    if(moraleStatus){
      const dmg=boat.damage;
      const cas=dmg?.crewCasualties;
      const moralePct=Math.round((dmg?.battleMorale??1)*100);
      const colorsInfo=getShipColorsInfo(boat.colors);
      const encV=getEncounterVessel();
      const enemyShip=followerEnabled&&encV?.boat?.showProw?encV.boat:null;
      const enemyColors=enemyShip?getShipColorsInfo(enemyShip.colors):null;
      const enemyMorale=enemyShip?.damage?` · Sighted ship: ${enemyShip.shipName||encV.asset?.model?.name||'Vessel'} (${enemyColors.shortLabel}, Morale ${Math.round((enemyShip.damage.battleMorale??1)*100)}%${enemyShip.damage.surrendered?' · 🏳️ SURRENDERED':''})`:'';
      const mTxt=`Colors: ${colorsInfo.shortLabel} · Crew: ${cas?`${cas.able}/${cas.total} able (${cas.wounded} wounded, ${cas.killed} fallen)`:'full complement'} · Battle morale: ${moralePct}% (${dmg?.moraleState??'steady'})${enemyMorale}`;
      if(moraleStatus.textContent!==mTxt)moraleStatus.textContent=mTxt;
    }
    if(boardingStatus){
      const dbState=dockingBoarding.state;
      const pStr=dockingBoarding.computePlayerStrength();
      const encV=getEncounterVessel();
      const targetV=followerEnabled&&encV?.boat?.showProw?encV:null;
      const tBoat=targetV?.boat;
      const isSurr=Boolean(tBoat?.damage?.surrendered||tBoat?.colors==='surrender');
      const isCap=Boolean(tBoat?.captured);
      const inMelee=dbState.boardingPhase==='boarding-melee';
      drawerBoardingOrders.bar.hidden=!inMelee;
      liveBoardingBar.hidden=!inMelee;
      if(inMelee){
        const mateBonusPct=Math.round((pStr.mateBonus??0)*100);
        liveBoardingTitle.textContent=`⚔️ Boarding Melee — ${dbState.statusText}${mateBonusPct>0?` · Mate Arms +${mateBonusPct}%`:''}`;
        for(const group of [drawerBoardingOrders.orderBtns,liveBoardingOrders.orderBtns]){
          for(const [k,b] of group)b.setAttribute('aria-pressed',String(dbState.boardingOrder===k));
        }
      }
      if(boardShipBtn){
        boardShipBtn.textContent=isCap?'🏴 Prize Captured':isSurr?'⚔️ Board & take surrendered prize':'⚔️ Grapple, board & fight';
        boardShipBtn.disabled=!boardable()||isCap||inMelee;
      }
      if(castOffBtn){
        castOffBtn.disabled=dbState.mooringPhase==='clear'||dbState.mooringPhase==='casting-off';
      }
      if(dockPierBtn){
        dockPierBtn.disabled=dbState.mooringPhase==='moored'||dbState.mooringPhase==='grappled'||dbState.mooringPhase==='making-fast'||dbState.mooringPhase==='throwing-lines'||!dockingBoarding.lineTarget();
      }
      const bTxt=`${dbState.statusText} · Boarding power: ${pStr.effectiveStrength.toFixed(1)} (${pStr.femaleHands}♀=${pStr.meanFemaleStrength.toFixed(1)}, ${pStr.maleHands}♂=${pStr.meanMaleStrength.toFixed(1)})`;
      if(boardingStatus.textContent!==bTxt)boardingStatus.textContent=bTxt;
    }
    if(!crew)return;
    const status=crew.status();if(crewStatus.textContent!==status)crewStatus.textContent=status;
    const sails=boat.sailState??sailingState(boat);
    for(const [id,button] of orderButtons){
      if(['full','reduced','furl'].includes(id))button.hidden=shipAsset.model.rig.sails.length===0;
      button.setAttribute('aria-pressed',String(id==='transfer'?!!sails.maneuver:crew.state.order===id));
      if(id==='transfer'){const possible=getShipParts(SHIP_ID).rig.transferYards;const runningAstern=Math.abs(sails.apparentAngle)>155*Math.PI/180;button.hidden=!possible;button.disabled=!possible||!yardTransferAvailable(sails);button.title=sails.maneuver?'Transfer underway':yardTransferAvailable(sails)?'Move yards to leeward':runningAstern?'Running before the wind — yards draw on either side without swapping':'Available on the bad tack, once clear of the wind';}
    }
    if(crewDetails.open)for(const [i,s] of crew.state.crew.entries())crewRows[i].textContent=`${s.name} · ${s.role} · ${crewWorkLabel(s)}`;
  }
  updateCrewUI();
  const shareButton = controlIcon(document.createElement('button'),'share','Copy share link');
  shareButton.setAttribute('aria-controls','share-panel');shareButton.setAttribute('aria-expanded','false');
  const sharePanel = document.createElement('div'); sharePanel.id = 'share-panel'; sharePanel.hidden = true;
  const shareInput = document.createElement('input');
  shareInput.type = 'url'; shareInput.readOnly = true; shareInput.setAttribute('aria-label', 'Share link');
  shareInput.addEventListener('click', () => shareInput.select());
  const closeShare = controlIcon(document.createElement('button'),'close','Close share link');
  function setShareOpen(open){if(open)setPerformanceOpen(false);sharePanel.hidden=!open;shareButton.setAttribute('aria-expanded',String(open));document.body.classList.toggle('share-open',open);}
  closeShare.onclick = () => { setShareOpen(false); shareButton.focus(); };
  const shareStatus = document.createElement('span'); shareStatus.setAttribute('role', 'status');
  sharePanel.append(shareInput, closeShare, shareStatus);
  const buildShareCameraPayload = () => {
    const v = voyageCtl?.voyage;
    const tRegion = terrain?.region;
    const geo = tRegion ? islandCoordinates(boat.x, boat.z, tRegion) : null;
    const lat = Number.isFinite(v?.true?.lat) ? v.true.lat : Number.isFinite(v?.truePos?.lat) ? v.truePos.lat : Number.isFinite(geo?.latitude) ? geo.latitude : astronomy.state?.observer?.latitude;
    const lon = Number.isFinite(v?.true?.lon) ? v.true.lon : Number.isFinite(v?.truePos?.lon) ? v.truePos.lon : Number.isFinite(geo?.longitude) ? geo.longitude : astronomy.state?.observer?.longitude;
    const drLat = Number.isFinite(v?.dr?.lat) ? v.dr.lat : lat;
    const drLon = Number.isFinite(v?.dr?.lon) ? v.dr.lon : lon;
    const num = (n, d = 4) => Number.isFinite(n) ? Number(n.toFixed(d)) : undefined;
    const vInfo = {
      lat: num(lat, 5),
      lon: num(lon, 5),
      drLat: num(drLat, 5),
      drLon: num(drLon, 5),
      region: tRegion?.id ?? null,
      canvas: v?.canvas,
      course: num(v?.compassCourse, 1),
      warp: v?.tier,
      autopilot: Boolean(!v?.passive && voyageCtl?.helmsman?.engaged),
      day: v?.dayAtSea,
    };
    const dmg = boat.damage;
    const encVessel = getEncounterVessel();
    const encActive = Boolean(followerEnabled && encVessel && !encVessel.dormantEncounter && encVessel.boat?.showProw);
    const gameState = {
      v: 1,
      pos: {
        lat: num(lat, 5),
        lon: num(lon, 5),
        drLat: num(drLat, 5),
        drLon: num(drLon, 5),
        x: num(boat.x, 2),
        z: num(boat.z, 2),
        heading: num(boat.heading, 2),
        speed: num(boatForwardSpeed(boat) / KNOT_TO_MPS, 2),
        rudder: num(boat.rudderTarget, 1),
        region: vInfo.region,
      },
      ship: {
        id: boat.modelId ?? 'nina',
        colors: boat.colors ?? DEFAULT_SHIP_COLORS,
        station: boat.viewStation ?? 'deck',
        propulsion: boat.propulsion ?? 'sail',
        sails: SAIL_KEYS.map(k => num(boat[k], 2)),
        set: (boat.sailState?.set ? Array.from(boat.sailState.set) : SAIL_KEYS.map(k => boat[k])).map(val => num(val, 2)),
        provisionDays: num(boat.provisionDays, 1),
        cargoTonnes: num(boat.cargoTonnes, 1),
      },
      voyage: v ? {
        active: !v.passive,
        day: v.dayAtSea,
        dateMs: Math.round(v.dateMs),
        canvas: v.canvas,
        course: num(v.compassCourse, 1),
        warp: v.tier,
        autopilot: Boolean(!v.passive && voyageCtl?.helmsman?.engaged),
        beat: Boolean(voyageCtl?.helmsman?.beatToWind),
        waterDays: num(v.provisions?.water ?? v.stores?.waterDays, 1),
        foodDays: num(v.provisions?.food ?? v.stores?.foodDays, 1),
        hull: num(boat.damage?.hullIntegrity ?? v.ship?.hull, 3),
        morale: num(v.morale ?? v.crew?.morale, 3),
      } : undefined,
      damage: dmg ? {
        hullIntegrity: num(dmg.hullIntegrity, 3),
        battleMorale: num(dmg.battleMorale, 3),
        surrendered: Boolean(dmg.surrendered),
        sunk: Boolean(dmg.sunk),
        casualties: dmg.crewCasualties ? {
          total: dmg.crewCasualties.total,
          able: dmg.crewCasualties.able,
          wounded: dmg.crewCasualties.wounded,
          killed: dmg.crewCasualties.killed,
        } : undefined,
      } : undefined,
      encounter: encActive ? {
        name: encVessel.boat.shipName,
        faction: encVessel.faction,
        colors: encVessel.boat.colors,
        x: num(encVessel.boat.x, 1),
        z: num(encVessel.boat.z, 1),
        heading: num(encVessel.boat.heading, 1),
        surrendered: Boolean(encVessel.boat.damage?.surrendered),
      } : undefined,
      sovereignty: serializeIndigenousSovereignty(getActiveIndigenousSovereigntyState()),
    };
    const damagedPort = portDamage.forLink(terrain?.port?.transient ? null : terrain?.port, terrain?.forestStrikeKey ?? null);
    if (damagedPort) gameState.portDamage = damagedPort;
    return { cam, orbit: shipOrbit, astronomy: astronomy.share(), voyage: vInfo, gameState };
  };
  // The ports whose damage belongs to the career: never one set up for a side game.
  const careerPorts = () => {
    const ports = terrain?.ports;
    return ports?.some(port => port.transient) ? ports.filter(port => !port.transient) : ports;
  };
  // The snow lying (followSnow, below), kept with the career so a reload goes on from it rather than the climate's mean.
  const snowCover = createSnowpack();
  if (continuedCareer?.snow) restoreSnowpack(snowCover, continuedCareer.snow);
  const careerSnapshot = () => ({
    snow: serializeSnowpack(snowCover),
    url: createShareLink(location.href, P, boat, cameraMode, buildShareCameraPayload()).toString(),
    sovereignty: serializeIndigenousSovereignty(getActiveIndigenousSovereigntyState()),
    vessel: {
      modelId: boat.modelId,
      colors: boat.colors,
      sails: SAIL_KEYS.map(k => boat[k]),
      set: boat.sailState?.set ? Array.from(boat.sailState.set) : null,
      cargoTonnes: boat.cargoTonnes,
      provisionDays: boat.provisionDays,
      plunderedCannons: boat.plunderedCannons ?? 0,
      plunderedFirepowerMultiplier: boat.plunderedFirepowerMultiplier ?? 1,
      rawMaterialsTonnes: boat.rawMaterialsTonnes ?? 0,
      damage: vesselDamageSnapshot(boat),
    },
    portDamage: portDamage.snapshot(careerPorts()),
    ...(careerPort?.ledger ? { career: { ...careerPort.ledger, intelLedger: sessionIntelLedger } } : {}),
  });
  const restoreCareerVessel = saved => {
    if (!saved) return;
    if (saved.colors && !qs.has('colors')) setVesselColors(boat, saved.colors);
    for (const key of ['cargoTonnes', 'provisionDays', 'plunderedCannons', 'plunderedFirepowerMultiplier', 'rawMaterialsTonnes']) {
      if (Number.isFinite(saved[key])) boat[key] = saved[key];
    }
    restoreVesselDamageSnapshot(boat, saved.damage);
    vessels[0].pose?.updateDamage?.(boat);
  };
  let playerWreckRaised = false;
  const withCaptainUrlParam = (rawUrl) => {
    try {
      if (!captainProfile || !captainProfileCustomized) return rawUrl;
      const u = new URL(String(rawUrl), location.href);
      const enc = compactProfileToUrlParam(captainProfile, voyageCtl?.voyage?.dateMs ?? DEFAULT_DEPARTURE.dateMs);
      if (enc) u.searchParams.set('cap', enc);
      return u.toString();
    } catch { return rawUrl; }
  };
  let lastUrlSyncMs = 0;
  const syncBrowserUrlState = (now = performance.now(), force = false) => {
    if (IS_HEADLESS_TEST && !force) return;
    if (!force && now - lastUrlSyncMs < 4000) return;
    lastUrlSyncMs = now;
    try {
      const url = withCaptainUrlParam(createShareLink(location.href, P, boat, cameraMode, buildShareCameraPayload()));
      history.replaceState(null, '', url);
      if (!sharePanel.hidden) shareInput.value = url;
    } catch { /* standalone file */ }
  };
  persistRecoveryState = () => {
    syncBrowserUrlState(performance.now(), true);
    try {
      sessionStorage.setItem(DEVICE_LOST_STATE_KEY, JSON.stringify({
        savedAt: Date.now(),
        boat: { x: boat.x, z: boat.z, heading: boat.heading, modelId: boat.modelId },
        cam: { x: cam.x, y: cam.y, z: cam.z, yaw: cam.yaw, pitch: cam.pitch, mode: cameraMode },
      }));
    } catch {}
  };
  try {
    const rawLost = sessionStorage.getItem(DEVICE_LOST_STATE_KEY);
    if (rawLost) {
      sessionStorage.removeItem(DEVICE_LOST_STATE_KEY);
      const savedLost = JSON.parse(rawLost);
      if (savedLost && Date.now() - (savedLost.savedAt || 0) < 60000 && !qs.has('x') && !qs.has('z')) {
        if (Number.isFinite(savedLost.boat?.x) && Number.isFinite(savedLost.boat?.z)) {
          boat.x = savedLost.boat.x; boat.z = savedLost.boat.z;
          if (Number.isFinite(savedLost.boat.heading)) boat.heading = savedLost.boat.heading;
        }
        if (Number.isFinite(savedLost.cam?.x) && Number.isFinite(savedLost.cam?.y) && Number.isFinite(savedLost.cam?.z)) {
          cam.x = savedLost.cam.x; cam.y = savedLost.cam.y; cam.z = savedLost.cam.z;
          if (Number.isFinite(savedLost.cam.yaw)) cam.yaw = savedLost.cam.yaw;
          if (Number.isFinite(savedLost.cam.pitch)) cam.pitch = savedLost.cam.pitch;
        }
      }
    }
  } catch {}
  shareButton.onclick = async () => {
    const url = withCaptainUrlParam(createShareLink(location.href, P, boat, cameraMode, buildShareCameraPayload()));
    setPanelOpen(false);setBoatOpen(false);setCaptainOpen(false);setCameraOpen(false);landfallUI.close();warpUI?.close?.();scenariosUI?.close?.();
    setShareOpen(true); shareInput.value = url;
    // Also leave a shareable address in the browser if clipboard access is unavailable.
    try { history.replaceState(null, '', url); lastUrlSyncMs = performance.now(); } catch { /* standalone file */ }
    try {
      await navigator.clipboard.writeText(url);
      shareStatus.textContent = 'Link copied. It includes position, ship, voyage state, sea, lighting, and camera settings.';
    } catch {
      shareInput.focus(); shareInput.select();
      shareStatus.textContent = 'Select and copy this link to share your settings.';
    }
  };
  cameraDock.append(captainButton);
  panel.before(sharePanel);
  const seaSliders = new Map();
  let initial1550AutoRepositioned=false;
  terrain?.discovery?.subscribe?.(disc=>{
    if(!initial1550AutoRepositioned&&disc.applied&&LAND_STAGE&&!qs.has('boatX')&&!qs.has('boatZ')&&!qs.has('cam')){
      initial1550AutoRepositioned=true;
      const v=terrain.views?.[LAND_STAGE];
      if(v){
        const keepHeading=qs.has('boatHeading')&&Number.isFinite(Number(qs.get('boatHeading')));
        const targetHeading=keepHeading?Number(qs.get('boatHeading')):(Number.isFinite(v.heading)?v.heading:boat.heading);
        const safe=terrain.safeStart({x:v.x,z:v.z,heading:targetHeading},boat);
        boat.x=safe.x;boat.z=safe.z;if(!keepHeading&&Number.isFinite(v.heading))boat.heading=v.heading;
        boat.aground=false;
        if(boat.enabled){cam.x=boat.x;cam.z=boat.z;}
        else if(!photoMode?.active){cam.x=v.x;cam.y=v.y;cam.z=v.z;cam.yaw=v.yaw*D2R;cam.pitch=v.pitch*D2R;}
        for(const [idx,esc] of vessels.slice(1).entries()){
          if(esc.dormantEncounter)continue;
          placeCompanionVesselInWater(esc,idx+1);
          esc.boat.aground=false;
          esc.boat.showProw=true;
        }
      }
      if(terrain.region&&terrain.region.id!=='saba'&&(!qs.has('swellDir')||Number(qs.get('swellDir'))===22)&&(!qs.has('windDir')||Number(qs.get('windDir'))===118)){
        const naturalSea=coastalSeaForRegion(terrain.region,LAND_STAGE);
        P.swellDir=naturalSea.swellDir;P.windDir=naturalSea.windDir;
        for(const k of ['swellDir','windDir']){const s=seaSliders.get(k);if(s){s.input.value=String(P[k]);s.output.textContent=String(P[k]);}}
        needSpectrum=true;
      }
      voyageCtl?.syncToTerrainBoat?.();
      if(moorFastOnLoad){
        boat.sailFore=0;boat.sailMain=0;boat.sailMizzen=0;
        boat.surgeVelocity=0;boat.leewayVelocity=0;boat.speed=0;
        if(dockingBoarding.state.mooringPhase==='clear'){
          dockingBoarding.dockAtPier({terrain,portLabel:terrain?.region?.name},{immediate:true});
        }
      }
      envFull=true;
    }
  });
  const shouldProtectSavedCareerForWarp = () => Boolean(careerStore.has());
  const landfallUI=createLandfallUI({dock:cameraDock,active:!!terrain,stage:LAND_STAGE,weather:LAND_WEATHER,region:terrain?.region??undefined,
    discovery:terrain?.discovery??null,onUpgradeApplied:()=>{envFull=true;},
    onOpenScenarios:()=>scenariosUI?.open?.(),
    isWarpAllowed:freeWarpAllowed,
    mountWarp:(slot,opts)=>mountWarpBox(slot,{
      ...opts,
      isAllowed:freeWarpAllowed,
      shouldProtectSavedCareer:shouldProtectSavedCareerForWarp,
    }),
    onWarpCoords:async (lat,lon,{stage:s,weather:w,year:y})=>{
      if(!freeWarpAllowed())return;
      const resolved=await resolveWaterWarpTarget({latitude:lat,longitude:lon,kind:'coord'});
      const url=buildWarpURL(location.href,resolved,{stage:s||'coast',weather:w||LAND_WEATHER,year:y,protectSavedCareer:shouldProtectSavedCareerForWarp()});
      location.assign(url.href);
    },
    onIndigenousAction:res=>{
      const voiceCulture=res?.cultureId??res?.polity?.cultureId??terrain?.port?.indigenousSettlement?.cultureId??terrain?.region?.id;
      sceneAudio.event?.({
        type:'indigenous-voice',
        cultureId:voiceCulture,
        position:[terrain?.port?.x??boat.x,2,terrain?.port?.z??boat.z],
      },boat);
      if(res?.colorsChangedTo){
        setVesselColors(boat,res.colorsChangedTo);
        if(colorsSelect)colorsSelect.value=res.colorsChangedTo;
      }
      const landfallVoyage=voyageCtl?.voyage;
      if(landfallVoyage?.provisions){
        landfallVoyage.provisions.food=Math.min(140,(landfallVoyage.provisions.food??45)+(res?.foodGained??0));
        landfallVoyage.provisions.water=Math.min(110,(landfallVoyage.provisions.water??40)+(res?.waterGained??0));
        landfallVoyage.morale=Math.min(1,(landfallVoyage.morale??.85)+(res?.moraleDelta??0));
      }
      // Reflect fortification / sovereignty proclamation immediately on the live port & board fabric.
      if(terrain?.port&&res?.record){
        const rec=res.record;
        if(terrain.port.indigenousSettlement){
          terrain.port.indigenousSettlement={
            ...terrain.port.indigenousSettlement,
            fortified:Boolean(rec.fortified||terrain.port.indigenousSettlement.fortified),
            isSovereignPolity:Boolean(rec.isSovereignPolity||rec.proclaimedSovereign||terrain.port.indigenousSettlement.isSovereignPolity),
            resistsColonization:Boolean(rec.resistsColonization||terrain.port.indigenousSettlement.resistsColonization),
          };
        }
        if(rec.isSovereignPolity||rec.proclaimedSovereign){
          terrain.port.sovereignPolity=true;
          terrain.port.stage='sovereign-polity';
          terrain.port.fortificationTier=Math.max(2,terrain.port.fortificationTier??0);
        }else if(rec.fortified){
          terrain.port.fortificationTier=Math.max(1,terrain.port.fortificationTier??0);
        }
        if(res.actionId==='arm-settlement'||res.actionId==='proclaim-sovereignty'||res.actionId==='defend-settlement'||res.actionId==='gift-prize'){
          refreshBoardFabricIfReady?.();
        }
      }
      if(res?.summary)voyageCtl?.showToast?.(res.summary,8);
      updateCrewUI();
      syncBrowserUrlState(performance.now(),true);
    },
    onOpen:()=>{setPerformanceOpen(false);setPanelOpen(false);setCaptainOpen(false);setBoatOpen(false);setCameraOpen(false);setShareOpen(false);warpUI?.close?.();scenariosUI?.close?.();},
    getPosition:()=>boat,getVoyage:()=>voyageCtl?.voyage??null,getBoat:()=>boat,onWeather:settings=>{Object.assign(P,settings);setSkyByHand(true);if(astronomy.mode!=='manual')applyAstronomy({mode:'manual'});for(const [key,{input,output}] of seaSliders){input.value=P[key];output.textContent=String(P[key]);}for(const k of ['sunElev','sunAzim']){const m=landfallMirrorSliders[k];if(m&&P[k]!==undefined){m.input.value=String(P[k]);m.output.textContent=String(P[k]);}}needSpectrum=true;envFull=true;}});
  controlIcon(cameraDock.querySelector('#landfall-button'),'map','Landfall');
  const peekSavedCareerForMenu = () => {
    try { return careerStore.read(); } catch { return null; }
  };
  const savedForScenarios = peekSavedCareerForMenu();
  scenariosUI = createScenariosUI({
    dock: cameraDock,
    activeScenarioId: CASTLES_SCENARIO ? 'castles-duel' : (SCENARIO_PRESET || (BROADSIDE_SCENARIO ? 'broadside-line-of-battle' : null)),
    isCareerSession,
    savedCareerSummary: savedForScenarios?.voyage ? careerSaveSummary(savedForScenarios) : '',
    onContinueCareer: savedForScenarios?.voyage ? () => {
      careerStore.claim();
      const url = new URL(savedForScenarios.url ?? location.pathname, location.href);
      url.searchParams.set('continue', '1');
      location.href = url.href;
    } : null,
    onStartCareer: () => {
      const bare = new URL(location.pathname, location.href);
      location.assign(bare.href);
    },
    onOpenLandfall: () => {
      if (cameraDock.dataset.toolsOpen !== '1') {
        cameraDock.dataset.toolsOpen = '1';
        cameraDock.querySelector('#dock-tools-toggle')?.setAttribute('aria-expanded', 'true');
      }
      landfallUI.open();
    },
    onOpen: () => {
      setPerformanceOpen(false);setPanelOpen(false);setCaptainOpen(false);setBoatOpen(false);setCameraOpen(false);setShareOpen(false);landfallUI.close();warpUI?.close?.();
    },
  });
  warpUI=createWarpPanelUI({
    dock:cameraDock,
    beforeEl:cameraDock.querySelector('#landfall-button'),
    iconFn:controlIcon,
    isAllowed:freeWarpAllowed,
    getCurrentGeo:()=>{
      if(terrain?.region){
        const c=islandCoordinates(boat.x,boat.z,terrain.region);
        return {latitude:c.latitude,longitude:c.longitude,name:terrain.region.name};
      }
      const o=astronomy.state?.observer;
      return {
        latitude:o?.latitude??astronomy.anchor.latitude,
        longitude:o?.longitude??astronomy.anchor.longitude,
        name:qs.get('regionName')||'Open Ocean',
      };
    },
    getYear:()=>terrain?.region?.year,
    getWeather:()=>LAND_WEATHER,
    getStage:()=>LAND_STAGE==='dock'?'coast':(LAND_STAGE||'coast'),
    shouldProtectSavedCareer:shouldProtectSavedCareerForWarp,
    onOpen:()=>{setPerformanceOpen(false);setPanelOpen(false);setCaptainOpen(false);setBoatOpen(false);setCameraOpen(false);setShareOpen(false);landfallUI.close();scenariosUI?.close?.();},
  });
  window.oceanWarp=async (query,opts={})=>{
    if(!freeWarpAllowed())throw new Error('Free warp is locked while this game is active.');
    const resolved=await resolveWarpQuery(query,{year:opts.year??terrain?.region?.year});
    const url=buildWarpURL(location.href,resolved,{
      stage:opts.stage||'coast',
      weather:opts.weather||LAND_WEATHER,
      year:opts.year??terrain?.region?.year,
      protectSavedCareer:shouldProtectSavedCareerForWarp(),
    });
    if(!opts.dryRun)location.assign(url.href);
    return {resolved,url:url.href};
  };
  cameraDock.append(seaSettingsButton,shipSettingsButton,shareButton);
  // ---------------------------------------------------------------- Chart Course voyage
  {
    const curatedNear=(lat,lon,maxKm=30,year=null)=>{
      const simYear=Number.isFinite(year)
        ?year
        :Number.isFinite(voyageCtl?.voyage?.dateMs)
          ?new Date(voyageCtl.voyage.dateMs).getUTCFullYear()
          :(terrain?.region?.year??1550);
      let best=null,bestKm=maxKm;
      for(const r of Object.values(SPANISH_MAIN_1550_REGIONS)){
        const km=greatCircleKm(lat,lon,r.latitude,r.longitude);
        if(km<bestKm){bestKm=km;best={...r,year:simYear};}
      }
      if(!best){
        const port=findHistoricalColonialPort(lat,lon,null,simYear,maxKm/111.195);
        if(port&&simYear>=(port.foundedYear??1500)){
          best={id:port.id,name:port.name,latitude:port.latitude,longitude:port.longitude,year:simYear};
        }
      }
      return best;
    };
    const geoOfBoat=()=>{
      if(terrain?.region)return islandCoordinates(boat.x,boat.z,terrain.region);
      const o=astronomy.state?.observer;
      return o?{latitude:o.latitude,longitude:o.longitude}:{latitude:astronomy.anchor.latitude,longitude:astronomy.anchor.longitude};
    };
    const prepareEncounterVessel=target=>{
      portGunnery?.forgetAttacker?.(target.boat);
      target.gunnery?.standDown?.();
      resetVesselDamageState(target.boat);
      Object.assign(target.boat,{captured:false,capturedBy:null,captureMethod:null,allyConsort:false,disarmedPrize:false,scuttled:false,boardingActive:false});
      if(target.follower){target.follower.captainOrder=null;target.follower.pendingCaptainFire=null;target.follower.formation=fleetFormation(0);}
      reviveCompany(target.crew?.state);
      target.pose?.restoreGeometry?.();
      target.bakedWreck=false;target.bakingWreck=false;target.entirelySubmerged=false;
      target.pose?.updateDamage?.(target.boat);
    };
    // A sail left to go her own way keeps her place on the sea: warp carries us on and she falls astern, and once she
    // is hull-down the pooled hull is laid up for the next sail.
    const PARTED_SAIL_M=6000;
    const layUpEncounterVessel=()=>{
      const target=getEncounterVessel();
      if(!target||target.dormantEncounter)return;
      target.gunnery?.standDown?.();
      target.dormantEncounter=true;target.currentEncounter=null;
      if(target.follower)target.follower.encounterMode=null;
      target.boat.showProw=false;target.boat.x=boat.x+50000;target.boat.z=boat.z+50000;
      followerEnabled=vessels.slice(1).some(v=>!v.dormantEncounter);
      boat.followingShip=followerEnabled;
      if(!followerEnabled&&shipOrbit.fleet)shipOrbit.fleet=false;
      if(fleetViewButton)fleetViewButton.disabled=!followerEnabled;
    };
    const passingSail=()=>{
      const target=getEncounterVessel();
      return target&&!target.dormantEncounter&&target.follower?.encounterMode==='sighted'&&target.faction!=='enemy'
        &&!voyageCtl?.pursuit?.active&&voyageCtl?.voyage?.interrupt?.type!=='sail'?target:null;
    };
    const carrySailAstern=(dx,dz)=>{
      const target=passingSail();
      if(!target)return;
      target.boat.x-=dx;target.boat.z-=dz;
      if(Math.hypot(target.boat.x-boat.x,target.boat.z-boat.z)>PARTED_SAIL_M)layUpEncounterVessel();
    };
    const swapEncounterVesselModel=(target,wantModelId)=>{
      if(!target||!wantModelId||target.modelId===wantModelId||target.swappingModelId===wantModelId)return;
      if(!ENCOUNTER_HULL_MODELS.includes(wantModelId)&&!Object.hasOwn(SHIP_MODELS,wantModelId))return;
      target.swappingModelId=wantModelId;
      const vIdx=vessels.indexOf(target);
      if(vIdx<0){target.swappingModelId=null;return;}
      (async()=>{
        try{
          const render=await shipRenderAsset(wantModelId),asset=render.asset,mesh=new Float32Array(asset.vertices);
          if(target.swappingModelId!==wantModelId)return;
          const vertexBuffer=mkBuf(mesh.byteLength,GU.VERTEX|GU.COPY_DST|(render.gpuPose?GU.STORAGE:0),target.id+' '+wantModelId+' geometry');
          device.queue.writeBuffer(vertexBuffer,0,mesh);
          const recoilMap=createGunRecoilMap(asset);
          const pose=await createVesselPose({device,computePipe,sourceBuffer:vertexBuffer,mesh,pristineMesh:asset.vertices,vertexCount:mesh.length/9,hullUBO:target.hullUBO,shared:render.poseAssets,rigData:asset.rigGPUData??null,recoilMap,partAssembly:asset.partAssembly??null,fracture:asset.fracture??null,detail:asset.detail??null});
          if(pose)render.poseAssets=pose.assets;
          const wetness=await createSurfaceWetness({device,mesh:asset.vertices,hullUBO:target.hullUBO,frameUBO,computePipe,crewCount:Object.keys(asset.model.crewStations).length+Object.keys(asset.model.supplementalCrewStations??{}).length,posed:pose});
          const shadows=await createVesselShadows({device,hullUBO:target.hullUBO,mesh:asset.vertices,meshIndices:asset.indices,resolution:sceneShadows.resolution,wetness,targets:sceneShadows.layer(vIdx)});
          const continuum=createVesselContinuum({device,programs:render.programs,body:render.body,asset,pose,frame:frameUBO,shadows,holesUBO:target.holesUBO,vertexBuffer,identity:vIdx+1,samples:MSAA,label:`${asset.model.id} vessel ${target.id}`});
          shadows.castWith((pass,cloth)=>continuum.cast(pass,cloth));
          let nextCrew=target.crew;
          if(sharedCrew){
            try{nextCrew=await createCrew({waterOptics,device,frameUBO,hullUBO:target.hullUBO,transView,skyView,sampClamp,envCubeView,sunVisBuf,shadows,wetness,shader,format:HDR,samples:MSAA,shared:sharedCrew,modelId:asset.model.id});}catch{}
          }
          if(target.swappingModelId!==wantModelId)return;
          target.modelId=wantModelId;target.asset=asset;target.render=render;target.mesh=mesh;
          target.vertexBuffer=vertexBuffer;target.pose=pose;target.recoilMap=recoilMap;
          target.wetness=wetness;target.wetnessConnected=false;target.shadows=shadows;
          target.continuum=continuum;target.crew=nextCrew;target.ownGroups.clear();
          target.interaction?.setShadows?.(shadows);
          if(target.boat){
            const rt=asset.model.runtime;
            target.boat.modelId=wantModelId;target.boat.length=rt.length;target.boat.beam=rt.beam;
            target.boat.hydrodynamics=boatHydrodynamics(rt.length,rt.beam,DEFAULT_PROVISION_DAYS,0,wantModelId);
            target.boat.revision=(target.boat.revision??0)+1;
          }
          target.swappingModelId=null;
        }catch(err){
          console.warn('Encounter hull swap failed for '+wantModelId+':',err);
          target.swappingModelId=null;
        }
      })();
    };
    const activateEncounterVessel=(enc,{mode='sight',keepPosition=false}={})=>{
      const target=getEncounterVessel();
      if(!target)return;
      const wasDormant=Boolean(target.dormantEncounter||!target.boat?.showProw||target.boat?.damage?.sunk||target.boat?.captured);
      // Each encounter is a new ship in this pooled hull, however the last one ended.
      if(enc&&target.currentEncounter!==enc){
        if(target.boat?.captured&&target.boat?.allyConsort&&!target.boat?.damage?.sunk){
          voyageCtl?.logExternal?.(`${target.boat.shipName??'Our prize'} parted company under her prize crew, bound for a friendly port.`,'order');
        }
        target.currentEncounter=enc;
        prepareEncounterVessel(target);
        const wantModelId=enc?.modelId??enc?.archetype?.modelId??null;
        if(wantModelId&&target.isEncounterSlot)swapEncounterVesselModel(target,wantModelId);
      }
      target.dormantEncounter=false;
      followerEnabled=true;
      boat.followingShip=true;
      if(fleetViewButton)fleetViewButton.disabled=false;
      // A sail only sighted is nobody's enemy yet, whatever she looks like: the fight begins with the captain's answer
      // or with hers to it, not while the lookout is still waiting for one.
      const isHostile=mode==='engage'?true:mode==='sight'?false:Boolean(enc?.actuallyHostile);
      target.faction=isHostile?'enemy':'friendly';
      target.isPirate=Boolean(enc?.actuallyHostile);
      if(target.follower){
        target.follower.faction=target.faction;
        target.follower.combatInitialized=false;
        if(mode==='sight'){
          const sideSign=(enc?.relBearingDeg??25)<0?-1:1;
          target.follower.encounterMode='sighted';
          target.follower.independentHeading=((enc?.bearingDeg??boat.heading)+sideSign*85+360)%360;
          target.follower.status=`Sighted (${enc?.shipName||'Strange Sail'})`;
        }else if(mode==='hail'){
          const sideSign=(enc?.relBearingDeg??25)<0?-1:1;
          target.follower.encounterMode=null;
          target.follower.formation={trail:0.12,side:sideSign*2.2};
          target.follower.status=`Hailed (${enc?.shipName||'Consort'})`;
        }else if(mode==='engage'){
          target.follower.encounterMode=null;
          target.follower.salvoDelay=1.2;
          target.follower.status=`Engaging (${enc?.shipName||'Corsair'})`;
        }
      }
      if(target.boat){
        target.boat.showProw=true;
        target.boat.faction=target.faction;
        target.boat.aiGunneryAttended=true;
        target.boat.shipName=enc?.shipName??enc?.archetype?.title??'Strange Sail';
        target.boat.battleColors=enc?.battleColors??(enc?.actuallyHostile?'jolly-roger':(enc?.colors??'castile'));
        const chosenColors=mode==='engage'&&enc?.actuallyHostile
          ?(enc?.battleColors??'jolly-roger')
          :(enc?.colors??'castile');
        setVesselColors(target.boat,chosenColors);
        const curDist=Math.hypot((target.boat.x??0)-boat.x,(target.boat.z??0)-boat.z);
        const shouldPlace=!keepPosition||wasDormant||!Number.isFinite(curDist)||curDist>1200;
        const sideSign=(enc?.relBearingDeg??25)<0?-1:1;
        if(shouldPlace){
          const brgRad=mode==='hail'
            ?((boat.heading+sideSign*78)*Math.PI)/180
            :mode==='engage'
            ?((enc?.bearingDeg??(boat.heading+sideSign*38))*Math.PI)/180
            :((enc?.bearingDeg??(boat.heading+sideSign*30))*Math.PI)/180;
          const distM=mode==='hail'?64:mode==='engage'?380:520;
          let nx=boat.x+Math.sin(brgRad)*distM;
          let nz=boat.z-Math.cos(brgRad)*distM;
          if(terrain?.height&&terrain.height(nx,nz)>-2.5){
            const oppRad=(((boat.heading-sideSign*35)*Math.PI)/180);
            const ox=boat.x+Math.sin(oppRad)*distM;
            const oz=boat.z-Math.cos(oppRad)*distM;
            if(terrain.height(ox,oz)<=-2.5){nx=ox;nz=oz;}
            else if(typeof terrain.safeStart==='function'){
              const safe=terrain.safeStart({x:nx,z:nz},target.boat);
              nx=safe.x;nz=safe.z;
            }
          }
          target.boat.x=nx;
          target.boat.z=nz;
          target.boat.heading=mode==='hail'
            ?boat.heading
            :mode==='engage'
            ?((boat.heading-sideSign*22)%360+360)%360
            :((enc?.bearingDeg??boat.heading)+sideSign*85+360)%360;
          target.boat.surgeVelocity=mode==='hail'?(boat.surgeVelocity??2.5):2.8;
          for(const k of SAIL_KEYS)target.boat[k]=0.68;
          target.boat.revision=(target.boat.revision??0)+1;
        }
        if(mode==='engage'&&isHostile&&target.gunnery){
          const initialSide=sideSign<0?'starboard':'port';
          target.gunnery.readyAtQuarters?.(initialSide);
          if(target.follower)target.follower.combatInitialized=true;
        }
        if(mode==='hail'||mode==='engage'){
          const dx=target.boat.x-boat.x,dz=target.boat.z-boat.z;
          const worldAngle=Math.atan2(dx,-dz);
          cam.yaw=worldAngle-(boat.heading||0)*D2R-(boat.eyeSide??1)*15*D2R;
        }
      }
      updateCrewUI();
      helm?.update?.(performance.now(),true);
    };
    const ARRIVAL_META_KEY='waterworld.arrival.v1';
    const seaWatchTracker=createSeaWatchTracker();
    let lastLandfallVerdict=null;
    voyageCtl=createVoyageController({
      boat,P,astronomy,hudParent:document.body,dock:cameraDock,storage:careerStore.voyageStorage,
      onHudOpen:()=>{setPerformanceOpen(false);setPanelOpen(false);setCaptainOpen(false);landfallUI.close();warpUI?.close?.();scenariosUI?.close?.();setBoatOpen(false);setCameraOpen(false);setShareOpen(false);},
      onCallout:()=>{if(chartDrawer?.isOpen)chartDrawer.close();},
      getTerrain:()=>terrain,
      getCamera:()=>cam,
      getVessels:()=>vessels.map(v=>v.boat),
      getEncounterVessel:()=>getEncounterVessel()?.boat??null,
      getAnchor:()=>anchor,
      getDockingBoarding:()=>dockingBoarding,
      isMoored:()=>dockingBoarding?.state?.mooringPhase==='moored',
      onPilotOut:()=>{
        if(ashore.on){setCameraMode('boat');updateAshoreHud?.();}
        clearHailedShips();
        layUpEncounterVessel();
        for(const v of vessels){
          v.anchor?.reset?.(v.boat);
          if(v.boat)v.boat.anchorDeployed=false;
        }
        updateAnchorUI?.();
        updatePortCallRef?.();
      },
      worldSkyHeld:()=>worldSkyHeld,
      getMarineLife:()=>marineLife,
      getDolphins:()=>dolphins,
      hasMetIndigenous:()=>{
        const sov=getActiveIndigenousSovereigntyState();
        return Boolean(sov&&(sov.allegiance==='rogue-liberator'||(sov.treatiesSigned??0)>0||(sov.totalTrades??0)>0||(sov.totalColonizersRepelled??0)>0||Object.values(sov.regions??{}).some(r=>(r.strengthScore??0)>0||(r.tradeCount??0)>0)));
      },
      // A tab that does not own the save starts afresh beside it, as newVoyage=1 always has.
      resetVoyagePrompt:()=>careerStore.owned()&&careerStore.has()?'Erase saved career?':'Abandon this voyage?',
      onResetVoyage:()=>{
        if(careerStore.owned())eraseSavedCareer();
        const url=new URL(location.pathname,location.href);
        url.searchParams.set('newVoyage','1');
        location.href=url.href;
      },
      onSightVessel:enc=>{
        seaWatchTracker.markSeen(enc?.id||(enc?.shipName?`vessel:${enc.shipName}`:null));
        activateEncounterVessel(enc,{mode:'sight'});
      },
      onDangerStop:({text,voyage:v,boat:b,terrain:t,coastIndex:ci})=>{
        const fromPos=v?.true&&Number.isFinite(v.true.lat)?v.true:geoOfBoat();
        const advice=suggestSeaRoomHeading({
          boat:b,
          terrain:t,
          coastIndex:ci,
          fromPos:fromPos&&Number.isFinite(fromPos.lat)?fromPos:{lat:fromPos?.latitude,lon:fromPos?.longitude},
          headingDeg:b?.heading??0,
          destination:v?.destination??null,
          variation:v?.variation??0,
        });
        const mateWho=firstMate?.name||'The pilot';
        const steerLabel=`Steer ${advice.compassName} (${Math.round(advice.compassCourse)}°) & Make Sail`;
        return {
          type:'danger-offing',
          title:`${String(text||'Shoal water ahead').replace(/\.$/,'')} — Clear Sea Room`,
          text:`${text} ${mateWho} sights clear water bearing ${advice.compassWords} (${Math.round(advice.compassCourse)}° by compass). Stand out for sea room before shaping course.`,
          choices:[
            {id:'steer-offing',label:steerLabel},
            {id:'helm',label:'Take the helm myself'},
          ],
          onChoice:choiceId=>{
            if(choiceId==='steer-offing'){
              voyageCtl?.orderCompassCourse?.(advice.compassCourse,{beat:false,keepWaypoints:false});
              voyageCtl?.orderCanvas?.('full');
              const headErr=Math.abs((((advice.courseTrue-(b?.heading??0)+540)%360)-180));
              if(headErr<=24){
                voyageCtl?.setWarp?.('watch');
                voyageCtl?.showToast?.(`Coming round to ${advice.compassName} (${Math.round(advice.compassCourse)}°) for clear sea room.`,6);
              }else{
                voyageCtl?.showToast?.(`Helm over to ${advice.compassName} (${Math.round(advice.compassCourse)}°) under full sail — bringing her bow clear before warping.`,7);
              }
            }
          },
        };
      },
      onStandInCourse:({interrupt:it,voyage:v,coastIndex:ci})=>suggestLandfallApproachCourse({
        fromPos:v?.true&&Number.isFinite(v.true.lat)?v.true:null,
        sightingBearing:it?.bearing??boat.heading,
        destination:v?.destination??null,
        coastIndex:ci,
      }),
      getPilotablePort:()=>pilotablePort(),
      onWarpCarry:carrySailAstern,
      onInspectLand:()=>setSpyglassActive(true,null,{land:true}),
      onHandLostInGale:()=>{const lost=loseHandInGale(boat,crew?.state);if(lost)refreshCrewRosterDOM();return lost;},
      onInspectEncounter:enc=>{
        activateEncounterVessel(enc,{mode:'sight',keepPosition:true});
        setSpyglassActive(true,getEncounterVessel()?.boat??null);
        return undefined;
      },
      onBeginPursuit:(enc,pursuitMode)=>{
        if(spyglassActive)setSpyglassActive(false);
        if(boat.enabled&&boat.viewStation==='crows-nest')setBoatViewStation(boat,'deck');
        activateEncounterVessel(enc,{
          mode:pursuitMode==='hail'&&!enc?.actuallyHostile?'hail':'engage',
          keepPosition:true,
        });
        const encV=getEncounterVessel();
        if(cameraMode==='ship'&&encV?.boat){
          const orb=computeCombatBroadsideOrbit({playerBoat:boat,targetBoat:encV.boat});
          if(orb){shipOrbit.yaw=orb.yaw;shipOrbit.elevation=orb.elevation;shipOrbit.distance=orb.distance;}
        }
      },
      onEnterBattleRange:(enc,pursuitMode)=>{
        if(spyglassActive)setSpyglassActive(false);
        const target=getEncounterVessel();
        if(target?.boat&&(pursuitMode==='fight'||pursuitMode==='board'||enc?.actuallyHostile)){
          target.faction='enemy';
          target.boat.faction='enemy';
          if(target.follower){
            target.follower.faction='enemy';
            target.follower.encounterMode=null;
          }
          const sideSign=(enc?.relBearingDeg??25)<0?-1:1;
          const playerSide=sideSign<0?'port':'starboard';
          shipGuns.setAutoRange?.(true);
          shipGuns.readyAtQuarters?.(playerSide);
          shipGuns.trainOnTarget?.(playerSide);
          if(crew)manGunStationsImmediate(crew.state,boat);
          target.gunnery?.readyAtQuarters?.(sideSign<0?'starboard':'port');
          if(!captainPanel.hidden)setCaptainOpen(false);
          emoteTray?.close?.();
          document.body.classList.add('battle-quarters-open');
          // Elevate from quarterdeck to an unobstructed aft-quarter broadside camera so mainsails never blind combat.
          if(!ashore.on&&cameraMode==='boat'){
            setCameraMode('ship');
            const orb=computeCombatBroadsideOrbit({playerBoat:boat,targetBoat:target.boat,fallbackSide:playerSide});
            if(orb){
              shipOrbit.fleet=false;shipOrbit.wildlife=false;
              shipOrbit.yaw=orb.yaw;shipOrbit.elevation=orb.elevation;shipOrbit.distance=orb.distance;
              shipOrbit.panX=shipOrbit.panY=shipOrbit.panZ=0;
            }
          }
          voyageCtl?.setHudExpanded?.(false);
          try{storyteller?.setOpen?.(false);}catch{}
          combatHud?.pushFeedback?.(`⚔ Engaging ${target.boat.shipName||enc?.shipName||'Hostile Sail'} — ${playerSide} guns auto-ranged!`,'info',performance.now());
          gunControls?.update?.();
          helm?.update?.(performance.now(),true);
        }
      },
      onHailVessel:enc=>activateEncounterVessel(enc,{mode:'hail',keepPosition:true}),
      onHailIntel:(intelPacket,enc)=>{
        if(!intelPacket)return;
        const nowMs=gameDateMs();
        const res=mergeHailIntel(sessionIntelLedger,intelPacket,nowMs);
        if(careerPort?.ledger)careerPort.ledger.intelLedger=sessionIntelLedger;
        const seaOutcome=buildHailSeaRumorOutcome({
          intelPacket,
          encounter:enc,
          voyage:voyageCtl?.voyage??null,
          ports:HISTORICAL_COLONIAL_PORTS,
          era:NEW_WORLD_ERA,
          ledger:careerPort?.ledger??null,
        });
        if(seaOutcome.rumors.length&&careerPort){
          careerPort.recordTradeRumors(seaOutcome.rumors);
          portPanel?.refresh?.();
        }
        if(careerStore.owned())careerStore.write({career:{...(careerStore.read()?.career??{}),...(careerPort?.ledger??{}),intelLedger:sessionIntelLedger}});
        if(seaOutcome.rumors.length||seaOutcome.drTightened){
          voyageCtl?.logExternal?.(seaOutcome.summary,'encounter');
          voyageCtl?.showToast?.(seaOutcome.summary,8);
        }
        if(res.updated)storyteller?.refresh?.();
      },
      portIntelSource:(originPort,departedDateMs)=>{
        if(originPort?.id!=='lisbon'&&!/lisbo[an]?/i.test(originPort?.name??''))return null;
        let best=null;
        for(let i=boardHistoricalLog.length-1;i>=0;i--){
          if(boardHistoricalLog[i].dateMs<=departedDateMs+43200000){best=boardHistoricalLog[i];break;}
        }
        if(!best&&boardHistoricalLog.length)best=boardHistoricalLog[0];
        return best?{marketSnapshot:best.market,realmSnapshot:best.realm,townSnapshot:best.town,newsItems:best.news}:null;
      },
      getActiveCharters:()=>careerPort?.ledger?.charters??[],
      onEngageVessel:enc=>{
        activateEncounterVessel(enc,{mode:'engage',keepPosition:true});
        voyageCtl?.setHudExpanded?.(false);
        if(!captainPanel.hidden)setCaptainOpen(false);
        emoteTray?.close?.();
        document.body.classList.add('battle-quarters-open');
        try{storyteller?.setOpen?.(false);}catch{}
        const engageSide=shipGuns.selectedSide||BROADSIDE_SIDE;
        shipGuns.setAutoRange?.(true);
        shipGuns.readyAtQuarters?.(engageSide);
        shipGuns.trainOnTarget?.(engageSide);
        const encV=getEncounterVessel();
        if(!ashore.on&&cameraMode==='boat'&&encV?.boat){
          setCameraMode('ship');
          const orb=computeCombatBroadsideOrbit({playerBoat:boat,targetBoat:encV.boat,fallbackSide:engageSide});
          if(orb){
            shipOrbit.fleet=false;shipOrbit.wildlife=false;
            shipOrbit.yaw=orb.yaw;shipOrbit.elevation=orb.elevation;shipOrbit.distance=orb.distance;
            shipOrbit.panX=shipOrbit.panY=shipOrbit.panZ=0;
          }
        }
        gunControls?.update?.();
        helm?.update?.(performance.now(),true);
      },
      onBoardVessel:enc=>{
        activateEncounterVessel(enc,{mode:'engage',keepPosition:true});
        const encV=getEncounterVessel();
        if(encV)dockingBoarding.boardVessel(encV);
        updateCrewUI();
        helm?.update?.(performance.now(),true);
      },
      isBattleActive:()=>dockingBoarding.state.boardingPhase==='boarding-melee'||Boolean(portGunnery?.isHostileActive?.())||vessels.slice(1).some(v=>!v.dormantEncounter&&v.faction==='enemy'&&v.boat?.showProw&&!v.boat.damage?.sunk&&!v.boat.damage?.surrendered&&Math.hypot((v.boat.x??0)-boat.x,(v.boat.z??0)-boat.z)<3000),
      onAbandonShip:()=>{
        const v=voyageCtl.voyage;if(!v)return;
        const year=new Date(v.dateMs).getUTCFullYear();
        const port=nearestFoundedPort(HISTORICAL_COLONIAL_PORTS,v.true.lat,v.true.lon,year);
        if(!port)return;
        // A scene opened beside a saved career is not that career: its wreck costs the career nothing. It starts over.
        if(!careerStore.owned()&&careerStore.has()){location.reload();return;}
        careerStore.claim();
        careerStore.write(applyShipwreckRecovery(careerStore.read()??{},{voyage:JSON.parse(serializeVoyage(v)),damage:boat.damage,shipName:v.shipName,port}));
        // Nothing may be saved over the recovery while the page unloads, or she would come back sunk and be wrecked twice.
        careerStore.seal();
        const url=coastalRegionStageURL(new URL(location.pathname,location.href).href,port.id,'dock','clear',year);
        url.searchParams.set('continue','1');
        if(qs.has('ship'))url.searchParams.set('ship',qs.get('ship'));
        location.href=url.href;
      },
      purseLabel:()=>careerStore.owned()&&careerPort?careerMoney(NEW_WORLD_ERA.currency,careerPort.purse):'',
      getMateBonuses:()=>firstMateBonuses(firstMate),
      getUnpaidWageDays:()=>careerPort&&voyageCtl?.voyage?wagesQuote(NEW_WORLD_ERA,careerPort.ledger,boat.damage?.crewCasualties?.able??0,voyageCtl.voyage.dateMs).days:0,
      getAstronomySight:()=>astronomy?.state?.date?celestialNavigationSight(astronomy.state,{eyeHeight:boat.eye??1.7}):null,
      onMutinyPay:amount=>{
        if(!careerPort)return 0;
        const pay=Math.min(amount,Math.max(0,Math.floor(careerPort.purse)));
        if(pay>0){
          careerPort.ledger.purse-=pay;
          careerStore.write({career:careerPort.ledger});
        }
        return pay;
      },
      onPrizeDisposition:(disposition,targetVessel,plunder)=>{
        applyPrizeDisposition?.(disposition,targetVessel,plunder);
      },
      onCanvasOrder:id=>{
        const crewOrder=id==='full'?'full':id==='reduced'?'reduced':id==='storm'?'weather':id==='furl'?'furl':'watch';
        const savedTargets=SAIL_KEYS.map(k=>boat[k]);
        crew?.order(boat,crewOrder);
        if(id==='hove'){
          for(let i=0;i<SAIL_KEYS.length;i++)boat[SAIL_KEYS[i]]=savedTargets[i];
        }
        commandFriendlyFleet(vessels,{type:'crew',id:crewOrder},{anchorEnv:anchorEnvironment});
        if(typeof propulsionInput!=='undefined'&&propulsionInput)propulsionInput.value=boat.propulsion;
        if(typeof sailInputs!=='undefined'&&sailInputs.length){
          for(const [i,key] of SAIL_KEYS.entries()){
            if(sailInputs[i]){
              sailInputs[i].input.value=boat[key]*100;
              sailInputs[i].output.textContent=Math.round(boat[key]*100)+'%';
            }
          }
        }
        if(typeof showPropulsionControls==='function')showPropulsionControls();
        updateCrewUI();
        helm?.update?.(performance.now(),true);
      },
      regionLatLon:(t,x,z)=>islandCoordinates(x,z,t.region),
      onSpectrum:()=>{needSpectrum=true;},

      resolveLandfallRegion:(lat,lon)=>{
        const liveYear=Number.isFinite(voyageCtl?.voyage?.dateMs)
          ?new Date(voyageCtl.voyage.dateMs).getUTCFullYear()
          :(terrain?.region?.year??1550);
        // Keep curated port snapping well inside the ±20.5 km regional DEM envelope so approaching the far side
        // of a large island (e.g. SW Tenerife or W Gran Canaria) spawns real terrain on the actual approaching coast.
        const r=curatedNear(lat,lon,14,liveYear);
        return r
          ?{id:r.id,name:r.name,latitude:r.latitude,longitude:r.longitude,year:liveYear}
          :{latitude:lat,longitude:lon,name:'Uncharted coast',year:liveYear};
      },
      loadLandRings:()=>fetch('assets/world/land.json').then(r=>r.ok?r.json():null),
      spawnTerrain:typeof spawnTerrainLate==='function'?spawnTerrainLate:null,
      disposeTerrain:typeof disposeTerrainLate==='function'?disposeTerrainLate:null,
    });
    voyageCtl.subscribe((type,data)=>{
      if(type==='open-chart')chartDrawer?.open();
      else if(type==='land-ho')sceneAudio.event?.({type:'lookout-sighting',kind:'land'},boat);
      else if(type==='arrival'&&data)lastLandfallVerdict={rank:data.verdict?.rank??null,errorLeagues:data.errorLeagues??null};
      else if(type==='sight'&&data?.ok){
        const msg=formatSightCelebration({sightRes:data,firstMateName:firstMate?.name??null});
        if(msg)voyageCtl?.showToast?.(msg,7);
      }
    });
    const idleSnapshot=()=>{
      const g=geoOfBoat();
      return {drPos:{lat:g.latitude,lon:g.longitude},drTrack:[],revealTrue:false,courseTrue:boat.heading,warpTiers:[],warp:1,
        ship:{name:shipAsset?.model?.name??'Ship'},
        log:[{date:new Date().toISOString(),text:voyageCtl.hasSavedVoyage()?'A voyage is laid up in the log. Lay a course with the parallel rule to begin anew, or press Resume voyage.':'Lay a course with the parallel rule and press “Lay this course” to put to sea.'}]};
    };
    let plotCharterCourse=()=>{};
    chartDrawer=createChartDrawer({
      dock:cameraDock,
      onSetCourse:({courseTrue,target,setDestination})=>{
        const dest=setDestination&&target?{lat:target.lat,lon:target.lon,name:target.name??'Destination',kind:target.kind??null,charterId:target.charterId??null,radiusNm:target.radiusNm??0}:null;
        if(dest){
          const g=geoOfBoat();
          const fromPos=voyageCtl?.voyage?.dr&&Number.isFinite(voyageCtl.voyage.dr.lat)?voyageCtl.voyage.dr:{lat:g.latitude,lon:g.longitude};
          const nearPort=nearestFoundedPort(HISTORICAL_COLONIAL_PORTS,fromPos.lat,fromPos.lon,new Date(gameDateMs()).getUTCFullYear());
          const route=planPortDepartureRoute({
            fromPos,
            destination:dest,
            originPort:nearPort,
            coastIndex:voyageCtl?.getCoastIndex?.()??voyageCtl?._debug?.coastIndex??null,
            terrain,
            boat,
          });
          if(route?.needsOffing&&route.waypoints?.length>=2){
            voyageCtl.setDestination(dest);
            voyageCtl.setWaypoints(route.waypoints,{engage:true});
            voyageCtl.showToast?.(`Pilotage plotted: ${route.summary}.`,7);
            return;
          }
        }
        if(Number.isFinite(courseTrue)){
          voyageCtl.layCourse(courseTrue,dest);
        }else if(dest&&voyageCtl.active){
          voyageCtl.setDestination(dest);
        }
      },
      onSetDestination:target=>{
        if(voyageCtl.active)voyageCtl.setDestination(target);
      },
      onWaypointsChange:list=>{
        voyageCtl?.setWaypoints?.(list);
      },
      onSailWaypoints:()=>{
        voyageCtl?.sailWaypoints?.();
      },
      onOpen:()=>{
        voyageCtl?.surveyChart?.({maxCells:8});
        liveChatDock?.notifyScreenChange?.({chartOpen:true});
      },
      onClose:()=>{
        liveChatDock?.notifyScreenChange?.({chartOpen:false});
      },
      onTalkMate:()=>openMateLiveFromScreenRef?.(),
      canTalkMate:()=>Boolean(firstMate||liveChatDock?.active),
      onPutToSea:requestedTier=>{
        openingArc?.dismiss?.();
        arrivalDebrief?.dismiss?.();
        if(ashore.on){
          ashore.on=false;
          folkCard?.hide?.();
          buildingCard?.hide?.();
          releaseEngagedNpc?.({keepLive:true});
          resetDeckWalk(boat);
          resetPlayerDeckPhysics(playerDeckPhys);
          setCameraMode('boat');
          updateAshoreHud?.();
        }
        dockingBoarding?.castOff?.();
        if(!voyageCtl.active)voyageCtl.start();
        else voyageCtl.promoteActive?.();
        voyageCtl.pilotOut({drop:terrain?.port?.pilotDrop??null});
        if(requestedTier)voyageCtl.setWarp?.(requestedTier);
        updatePortCall?.();
        updateCrewUI?.();
        syncOpeningArc?.();
      },
      onPlotCharter:c=>plotCharterCourse(c,{openChart:false,focusOpen:true}),
      onTakeSight:()=>voyageCtl?.takeSight?.(),
      onWarp:id=>{if(!voyageCtl.active)voyageCtl.start();voyageCtl.setWarp(id);},
      getSnapshot:()=>{
        const baseSnap=voyageCtl.snapshot()??idleSnapshot();
        return {
          ...baseSnap,
          moored:Boolean(mooredAtPier()),
          ports:HISTORICAL_COLONIAL_PORTS,
          portsVisited:careerPort?.ledger?.portsVisited??[],
          intelLedger:sessionIntelLedger,
          charters:careerPort?.ledger?.charters??[],
        };
      },
    });
    if(!IS_STANDALONE_SCENARIO)careerStore.setSnapshotProvider(careerSnapshot);
    const savedCareer=IS_STANDALONE_SCENARIO?null:careerStore.read();
    const continuing=!IS_STANDALONE_SCENARIO&&careerStore.owned()&&Boolean(savedCareer?.voyage)&&qs.get('newVoyage')!=='1';
    const resumedCareer=continuing&&Boolean(voyageCtl.resume());
    if(resumedCareer){
      if(savedCareer.sovereignty)setActiveIndigenousSovereigntyState(restoreIndigenousSovereignty(savedCareer.sovereignty));
    }else if(qs.get('voyage')==='resume'||(qs.get('voyage')==='1'&&voyageCtl.hasSavedVoyage()&&qs.get('newVoyage')!=='1'))voyageCtl.resume()||voyageCtl.start();
    else if(qs.get('voyage')==='1')voyageCtl.start({difficulty:qs.get('voyageMode')==='easy'?'easy':'pilot'});
    else voyageCtl.start({passive:true,showHud:qs.get('ui')!=='0',difficulty:qs.get('voyageMode')==='easy'?'easy':'pilot'});
    // Restore URL-encoded position, ship colors, view station, voyage state, damage, and active encounter
    try{
      if(qs.has('colors')&&SHIP_COLORS[qs.get('colors')]){
        setVesselColors(boat,qs.get('colors'));
        if(colorsSelect)colorsSelect.value=boat.colors;
      }
      if(qs.has('station')){
        setBoatViewStation(boat,qs.get('station'));
      }
      if(voyageCtl.voyage){
        const v=voyageCtl.voyage;
        // A scene opened on another year starts in its spring. A career come into port keeps the day it has reached:
        // the year in its address only chooses which towns stand yet.
        const requestedSimYear = qs.has('year') && Number.isFinite(Number(qs.get('year')))
          ? Math.round(Number(qs.get('year')))
          : (Number.isFinite(terrain?.region?.year) ? terrain.region.year : null);
        if(!resumedCareer&&qs.has('astroDate')&&!urlGameState?.voyage?.dateMs){
          const qAstroMs=Date.parse(qs.get('astroDate'));
          if(Number.isFinite(qAstroMs))v.dateMs=qAstroMs;
        }else if(!resumedCareer&&requestedSimYear!==null&&requestedSimYear!==1550&&!qs.has('astroDate')&&!urlGameState?.voyage?.dateMs){
          v.dateMs=Date.UTC(requestedSimYear,2,24,12,0,0);
        }
        const qLat=Number(qs.get('lat')),qLon=Number(qs.get('lon'));
        if(Number.isFinite(qLat)&&Number.isFinite(qLon)&&qs.has('lat')&&qs.has('lon')){
          if(v.true){v.true.lat=qLat;v.true.lon=qLon;}
          if(v.dr){
            v.dr.lat=qs.has('drLat')&&Number.isFinite(Number(qs.get('drLat')))?Number(qs.get('drLat')):qLat;
            v.dr.lon=qs.has('drLon')&&Number.isFinite(Number(qs.get('drLon')))?Number(qs.get('drLon')):qLon;
          }
        }else if(terrain?.region&&Number.isFinite(terrain.region.latitude)&&Number.isFinite(terrain.region.longitude)){
          voyageCtl.syncToTerrainBoat();
        }
        if(!resumedCareer&&!qs.has('astroDate')&&!qs.has('sunElev')&&!urlGameState?.voyage?.dateMs){
          voyageCtl.alignDaylight?.();
        }
        if(freshBareCareerMoor&&!continuing&&!savedCareer?.voyage&&v.log?.length){
          v.log[0].text=`${formatJulianDate(v.dateMs)}. Made fast alongside ${v.departureName||'Lisboa · Ribeira das Naus'}. Stores stowed; awaiting orders.`;
        }
        if(!qs.has('astroDate')&&Number.isFinite(v.dateMs)&&v.true){
          try{
            astronomy.set({date:new Date(v.dateMs).toISOString(),latitude:v.true.lat,longitude:v.true.lon},boat);
            boat.astronomy=astronomy.state;
          }catch{/* ignore */}
        }else if(!terrain&&Number.isFinite(qLat)&&Number.isFinite(qLon)&&!qs.has('astroLat')&&!qs.has('astroLon')){
          try{
            astronomy.set({latitude:qLat,longitude:qLon},boat);
            boat.astronomy=astronomy.state;
          }catch{/* ignore */}
        }
        if(urlGameState?.voyage){
          const uv=urlGameState.voyage;
          if(Number.isFinite(uv.day))v.dayAtSea=uv.day;
          if(Number.isFinite(uv.dateMs)){v.dateMs=uv.dateMs;normaliseVoyageEra(v);}
          if(v.provisions){
            if(Number.isFinite(uv.waterDays))v.provisions.water=uv.waterDays;
            if(Number.isFinite(uv.foodDays))v.provisions.food=uv.foodDays;
          }
          if(Number.isFinite(uv.morale))v.morale=uv.morale;
        }
        // Older shared links carry the retired reefed/heave-to/working ids.
        const canvasId={reefed:'reduced','heave-to':'hove',working:'reduced'}[qs.get('canvas')]??qs.get('canvas');
        if(['full','reduced','storm','hove','furl'].includes(canvasId))voyageCtl.orderCanvas(canvasId);
        if(qs.has('course')&&Number.isFinite(Number(qs.get('course')))){
          const voyageExplicitlyActive=qs.get('voyage')==='1'||qs.get('voyage')==='resume'||urlGameState?.voyage?.active===true;
          if(voyageExplicitlyActive&&(qs.get('autopilot')==='1'||urlGameState?.voyage?.autopilot)){
            voyageCtl.orderCompassCourse(Number(qs.get('course')));
          }else{
            v.compassCourse=((Number(qs.get('course'))%360)+360)%360;
          }
        }
        if(qs.has('warp')&&['deck','watch','passage','crossing'].includes(qs.get('warp'))&&qs.get('warp')!=='deck'){
          voyageCtl.setWarp(qs.get('warp'));
        }
      }
      if(urlGameState?.ship?.set&&Array.isArray(urlGameState.ship.set)&&boat.sailState?.set){
        for(let i=0;i<Math.min(3,urlGameState.ship.set.length);i++){
          if(Number.isFinite(urlGameState.ship.set[i]))boat.sailState.set[i]=urlGameState.ship.set[i];
        }
      }
      if(urlGameState?.damage&&boat.damage){
        const ud=urlGameState.damage;
        if(Number.isFinite(ud.hullIntegrity))setVesselHullIntegrity(boat.damage,ud.hullIntegrity);
        if(ud.sunk)boat.damage.sunk=true;
        if(Number.isFinite(ud.battleMorale))boat.damage.battleMorale=ud.battleMorale;
        if(ud.surrendered)strikeVesselColors(boat,'Restored surrendered state');
        if(ud.casualties&&boat.damage.crewCasualties){
          Object.assign(boat.damage.crewCasualties,ud.casualties);
        }
      }
      const allowRestoredEncounter=qs.get('follower')!=='0'&&(!qs.has('fleet')||qs.get('fleet')!=='');
      const restoredEncV=getEncounterVessel();
      if(allowRestoredEncounter&&urlGameState?.encounter&&restoredEncV){
        const ue=urlGameState.encounter;
        activateEncounterVessel({
          shipName:ue.name,
          actuallyHostile:ue.faction==='enemy',
          apparentHostile:ue.faction==='enemy',
          colors:ue.colors,
          battleColors:ue.colors,
        },{mode:ue.faction==='enemy'?'engage':'hail'});
        if(Number.isFinite(ue.x))restoredEncV.boat.x=ue.x;
        if(Number.isFinite(ue.z))restoredEncV.boat.z=ue.z;
        if(Number.isFinite(ue.heading))restoredEncV.boat.heading=ue.heading;
        if(ue.surrendered)strikeVesselColors(restoredEncV.boat,'Surrendered');
      }
    }catch(restoreErr){
      console.warn('URL state restore warning:',restoreErr);
    }
    if(continuing)restoreCareerVessel(savedCareer.vessel);
    if(moorFastOnLoad){
      boat.sailFore=0;boat.sailMain=0;boat.sailMizzen=0;
      boat.rowingEffort=0;boat.rowingTurn=0;
      boat.surgeVelocity=0;boat.leewayVelocity=0;boat.speed=0;
      voyageCtl?.orderCanvas?.('furl');
      if(terrain&&dockingBoarding?.state?.mooringPhase==='clear'){
        dockingBoarding.dockAtPier({terrain,portLabel:terrain?.region?.name},{immediate:true});
      }
    }
    if(qs.get('continue')==='1'||pilotArrivedOnLoad){
      const cleaned=new URL(location.href);
      cleaned.searchParams.delete('continue');
      cleaned.searchParams.delete('pilotArrived');
      try{history.replaceState(null,'',cleaned);}catch{/* standalone file */}
    }
    // A fresh visit with a saved voyage chooses before anything can overwrite it.
    const continueSavedVoyage=(save=savedCareer)=>{
      careerStore.claim();
      const url=new URL(save?.url??location.pathname,location.href);
      url.searchParams.set('continue','1');
      location.href=url.href;
    };
    // The address as it was opened. The page writes its own state into the address bar as it runs, and the published
    // page writes boat=1 into a bare one before this module reads it (build.mjs), keeping word of what it found.
    const openedBare=window.oceanOpenedBare??![...qs.keys()].length;
    if(openedBare&&!careerStore.owned()&&savedCareer?.voyage){
      showCareerPrompt(document.body,{
        save:savedCareer,
        onContinue:continueSavedVoyage,
        onScenarios:()=>scenariosUI?.open?.(),
        onNewVoyage:()=>{
          eraseSavedCareer();careerStore.claim();careerPort?.reset();portDamage.clear();
          firstMate=null;boat.mateVacant=true;try{sessionStorage.removeItem('waterworld.mate');}catch{/* ignore */}
          sceneAudio?.onCaptainProfileChanged?.();
          storyteller?.refresh?.();
        },
      });
    }
    // An address that names its own scene, opened beside a saved voyage, is not that voyage. Say so and offer the way
    // back, or the voyage looks lost. Standalone Scenarios launched intentionally skip this modal because Scenarios
    // already guarantee career-save safety and offer "Continue Career" right in the Scenarios menu.
    const SCENE_NOTICE_KEY='waterworld.sceneNotice.stayed';
    const stayedInScene=()=>{try{return sessionStorage.getItem(SCENE_NOTICE_KEY)==='1';}catch{return false;}};
    if(!openedBare&&!IS_STANDALONE_SCENARIO&&!careerStore.owned()&&savedCareer?.voyage&&qs.get('newVoyage')!=='1'&&!stayedInScene()){
      showSceneNotice(document.body,{
        save:savedCareer,
        onContinue:continueSavedVoyage,
        onStay:()=>{try{sessionStorage.setItem(SCENE_NOTICE_KEY,'1');}catch{/* private browsing may refuse */}},
      });
    }
    updateCrewUI();
    window.oceanVoyage=voyageCtl;
    portDamage.setClock(gameDateMs);
    // A port call: at a port with buildings, with no fight on. Mooring and walking the town are offered in any tab;
    // the port's business, and a pilot hired from the career's purse, only where this tab keeps the save.
    const hullMassKg=id=>{const rt=getShipModel(id).runtime;return boatHydrodynamics(rt.length,rt.beam,getShipParts(id).loading.provisionDays,0,id).mass;};
    boat.cargoCapacityTonnes=Math.max(12,cargoCapacityTonnes(hullMassKg(boat.modelId))+(continuedCareer?.career?.refits?computeRefitBonuses(continuedCareer.career.refits).cargoBonusTonnes:0));
    careerPort=createCareerPort({
      era:NEW_WORLD_ERA,store:careerStore,boat,
      getVoyage:()=>voyageCtl?.voyage,
      getCompany:()=>vessels[0].crew?.state,
      getPort:()=>{
        const region=terrain?.region,v=voyageCtl?.voyage;
        if(!region||!v)return null;
        return findHistoricalColonialPort(region.latitude,region.longitude,region.id,new Date(v.dateMs).getUTCFullYear());
      },
      // The works the town in view stands, where its board is laid: its yard, taverns, stores and shops.
      getWorks:()=>terrain?.portWorks?.()??null,
      getMate:()=>firstMate,
      getPorts:()=>HISTORICAL_COLONIAL_PORTS,
      isLand:(lat,lon)=>voyageCtl?.isLand?.(lat,lon)??false,
      onCharterEvent:({kind,charter,payout})=>{
        if(!charter)return;
        if(kind==='accepted'){
          const obj=charterActiveObjective(charter,careerPort?.ledger,careerPort?.here?.id);
          const msg=obj?.isCorsairZone
            ?`Warrant signed: ${charter.title} — patrol zone marked at ${obj.name}.`
            :`Charter signed: ${charter.title}.`;
          voyageCtl?.logExternal?.(msg,'order');
          voyageCtl?.showToast?.(msg,7);
          if(obj&&!voyageCtl?.voyage?.destination){
            voyageCtl?.setDestination?.({lat:obj.lat,lon:obj.lon,name:obj.name,kind:obj.isCorsairZone?'corsair':'charter',charterId:charter.id,radiusNm:obj.radiusNm||0});
          }
          updateMissionWayfinding?.(true);
        }else if(kind==='completed'){
          const msg=`Charter fulfilled: ${charter.title} — received ${careerMoney(NEW_WORLD_ERA.currency,payout??charter.reward)}.`;
          voyageCtl?.logExternal?.(msg,'order');
          voyageCtl?.showToast?.(msg,8);
          updateMissionWayfinding?.(true);
        }else if(kind==='bounty-ready'){
          const obj=charterActiveObjective(charter,careerPort?.ledger,careerPort?.here?.id);
          const msg=`Warrant satisfied (${charter.title}) — report to ${charter.issuerPortName||'the Harbour Master'} to claim ${careerMoney(NEW_WORLD_ERA.currency,charter.reward)}.`;
          voyageCtl?.logExternal?.(msg,'order');
          voyageCtl?.showToast?.(msg,8);
          if(obj)voyageCtl?.setDestination?.({lat:obj.lat,lon:obj.lon,name:obj.name,kind:'charter',charterId:charter.id,radiusNm:0});
          updateMissionWayfinding?.(true);
        }else if(kind==='expired'){
          const msg=`Charter lapsed: ${charter.title}.`;
          voyageCtl?.logExternal?.(msg,'order');
          voyageCtl?.showToast?.(msg,6);
          updateMissionWayfinding?.(true);
        }else if(kind==='abandoned'){
          if(voyageCtl?.voyage?.destination?.charterId===charter.id)voyageCtl.voyage.destination=null;
          updateMissionWayfinding?.(true);
        }
      },
      capacityOf:id=>cargoCapacityTonnes(hullMassKg(id)),
      hullMassOf:hullMassKg,
      saveVoyage:()=>voyageCtl?.saveNow?.(),
      passDays:days=>voyageCtl?.passDays?.(days),
      onRepaired:whole=>{
        if(whole)vessels[0].pose?.restoreGeometry?.();
        vessels[0].pose?.updateDamage?.(boat);
            helm?.update?.(performance.now(),true);
      },
      onCrewRestored:company=>{reviveCompany(company);refreshCrewRosterDOM();updateCrewUI();},
      onPutToSea:port=>{
        captureLivePortIntel();
        if(simPaused)setSimPaused(false);
        if(ashore.on){setCameraMode('boat');updateAshoreHud?.();}
        portDeparting=true;updatePortCall();
        dockingBoarding.castOff();updateCrewUI();
        const whenClear=()=>{
          if(dockingBoarding.state.mooringPhase!=='clear'){setTimeout(whenClear,200);return;}
          portDeparting=false;
          voyageCtl.pilotOut({drop:port?.pilotDrop});
          voyageCtl.showToast?.('The pilot has dropped off in open water. Lay your course on the chart.',8);
          helm?.update?.(performance.now(),true);
          updatePortCall();
        };
        whenClear();
      },
      onShipBought:(modelId,port)=>{
        // The old hull's damage must not be saved over the new one on the way out.
        careerStore.setSnapshotProvider(()=>({}));
        voyageCtl.logExternal?.(`Took delivery of a new hull at ${port.name}.`,'order');
        reloadAtPort(port,modelId);
      },
      onRetired:ending=>showCareerEnding(document.body,ending,{onNewLife:()=>{location.href=location.pathname;}}),
      onCaptainProfileChanged:profile=>applyLiveCaptainProfile?.(profile,{persist:false,markCustom:true}),
      onHeirSucceeded:res=>{
        const heir=res?.heirProfile??res?.heir;
        if(!heir)return;
        const prevEpochYear=terrain?.region?.year??1550;
        const nextEpochYear=new Date(gameDateMs()).getUTCFullYear();
        applyLiveCaptainProfile?.(heir,{persist:false,markCustom:true});
        syncLivingAges?.(true);
        const hon=captainHonorifics(heir);
        const ageNow=Math.round(captainAgeAt(heir,gameDateMs()));
        const yrs=res.yearsPassed??res.yearsElapsed??20;
        const msg=`Generation ${res.dynasty.generation}: ${hon.title} ${heir.name} (age ${ageNow}) takes the helm ${yrs} years on.`;
        voyageCtl?.logExternal?.(msg,'order');
        voyageCtl?.showToast?.(msg,9);
        portDamage?.setClock?.(gameDateMs);
        updateCrewUI();
        updatePortCall();
        const regionId=res?.port?.id??terrain?.region?.id;
        if(regionId&&resolveBakedBoardYear(regionId,prevEpochYear)!==resolveBakedBoardYear(regionId,nextEpochYear)){
          reloadAtPort(res?.port??terrain?.region,boat.modelId);
        }
        helm?.update?.(performance.now(),true);
      },
      onStandingChanged:res=>{
        if(!res)return;
        const sign=res.delta>0?'+':'';
        const msg=res.delta!==0
          ?`${NEW_WORLD_ERA.powers[res.crown]??res.crown} standing ${sign}${res.delta} (${res.after}, ${res.tier.label})${res.reason?` — ${res.reason}`:''}.`
          :`${res.reason||'Crown standing updated.'}`;
        voyageCtl?.logExternal?.(msg,'order');
        voyageCtl?.showToast?.(msg,6);
      },
      onRefitBought:def=>{
        const msg=`Shipyard refit installed: ${def.name}.`;
        voyageCtl?.logExternal?.(msg,'order');
        voyageCtl?.showToast?.(msg,7);
        gunControls?.update?.();
        helm?.update?.(performance.now(),true);
      },
      onFleetChanged:ev=>{
        const msg=ev.kind==='added'
          ?`${ev.consort?.name||'Consort'} joined your squadron (sails in company on next voyage / departure).`
          :`Sold consort ${ev.consort?.name||'vessel'} for ${careerMoney(NEW_WORLD_ERA.currency,ev.resale??0)}.`;
        voyageCtl?.logExternal?.(msg,'order');
        voyageCtl?.showToast?.(msg,7);
      },
      onOrdnanceResupplied:()=>{
        voyageCtl?.showToast?.('Powder magazine and shot lockers restocked.',5);
        gunControls?.update?.();
        helm?.update?.(performance.now(),true);
      },
      onForaged:res=>{
        const parts=[];
        if(res.waterDays>0)parts.push(`+${res.waterDays}d water`);
        if(res.foodDays>0)parts.push(`+${res.foodDays}d fresh food`);
        if(res.timberGain>0)parts.push(`+${res.timberGain} t timber`);
        if(res.action==='careen')parts.push('hull & rig careened');
        const msg=`Shore party returned: ${parts.join(', ')}. ${res.label}`;
        voyageCtl?.logExternal?.(msg,'order');
        voyageCtl?.showToast?.(msg,8);
        updateCrewUI();
        helm?.update?.(performance.now(),true);
      },
      onBoardTrade:({port,good,act,tonnes,cost,income,boardGood,perTonne,qty})=>{
        if(boardLife?.state!=='alive')return;
        const place=resolveBoardPlaceIndex(port);
        if(place<0)return;
        boardLife.trade({place,act,good:boardGood,qty}).then(res=>{
          if(careerPort){
            careerPort.reconcileBoardTrade({good,act,tonnes,cost,income,perTonne,res});
            if(res?.market){
              if(terrain?.region?.id)careerPort.setBoardMarket(terrain.region.id,res.market);
              if(port?.id&&port.id!==terrain?.region?.id)careerPort.setBoardMarket(port.id,res.market);
            }
            portPanel?.refresh?.();
            refreshArrivalDebrief?.();
            updateCrewUI();
          }
        }).catch(()=>{});
      },
    });
    if(careerPort){
      const storedCap=careerPort.getCaptainProfile?.();
      if(!qs.has('cap')&&storedCap){
        applyLiveCaptainProfile?.(storedCap,{persist:false,markCustom:Boolean(continuedCareer?.career?.captainProfile)});
      }else if(captainProfile&&captainProfileCustomized){
        careerPort.setCaptainProfile?.(captainProfile);
      }
      captainCustomizer?.sync?.();
    }
    const missionHud=createMissionTracker(document.body,{
      onPlot:c=>plotCharterCourse(c,{openChart:false}),
      onOpenChart:c=>plotCharterCourse(c,{openChart:true}),
    });
    // Within reach of what any loaded port's board built at its water or as its works (world-offset compensated).
    const nearestPortBuildingDist=()=>{
      const ports=terrain?.ports?.length?terrain.ports:(terrain?.port?[terrain.port]:[]);
      const wo=terrain?.getWorldOffset?.()??{x:0,z:0};
      let best=Infinity;
      for(const port of ports){
        for(const built of [...(port?.waterfront??[]),...(port?.works??[])]){
          const d=Math.hypot((built.x??0)+wo.x-boat.x,(built.z??0)+wo.z-boat.z);
          if(d<best)best=d;
        }
      }
      return best;
    };
    const nearPortBuildings=()=>nearestPortBuildingDist()<=700;
    const mooredAtPier=()=>dockingBoarding.state.mooringPhase==='moored'&&dockingBoarding.state.mooringTargetKind==='pier';
    let lastMissionHudAt=-Infinity;
    const shipGeoPos=()=>{
      const dr=voyageCtl?.voyage?.dr;
      if(dr&&Number.isFinite(dr.lat)&&Number.isFinite(dr.lon))return {lat:dr.lat,lon:dr.lon};
      const g=geoOfBoat();
      return {lat:g.latitude,lon:g.longitude};
    };
    updateMissionWayfinding=(force=false)=>{
      const now=performance.now();
      if(!force&&now-lastMissionHudAt<250)return;
      lastMissionHudAt=now;
      const ledger=careerPort?.ledger;
      const charters=Array.isArray(ledger?.charters)?ledger.charters:[];
      // Only mark charters "Ready in port" when physically in harbour/moored — never leagues offshore in open sea.
      const inPortHarbour=Boolean(mooredAtPier?.()||nearPortBuildings?.());
      const hereId=inPortHarbour?(careerPort?.here?.id??null):null;
      const pos=shipGeoPos();
      const dest=voyageCtl?.voyage?.destination??null;
      const nowMs=voyageCtl?.voyage?.dateMs??gameDateMs();
      const rows=charters.map(c=>{
        const obj=charterActiveObjective(c,ledger,hereId);
        const distNm=obj?charterDistanceNm(pos.lat,pos.lon,obj.lat,obj.lon):NaN;
        const brgDeg=obj?charterBearingDeg(pos.lat,pos.lon,obj.lat,obj.lon):NaN;
        const leagues=Number.isFinite(distNm)?Math.max(0,Math.round(distNm/NM_PER_LEAGUE)):0;
        // Dates in 1550 have negative Unix ms timestamps: test !== 0 instead of > 0 so deadlines count down live!
        const hasDeadline=Number.isFinite(c.deadlineMs)&&c.deadlineMs!==0;
        const daysLeft=hasDeadline?Math.max(0,Math.ceil((c.deadlineMs-nowMs)/86400000)):(c.daysAllowed||14);
        const inZone=Boolean(obj?.isCorsairZone&&Number.isFinite(distNm)&&distNm<=(obj.radiusNm||18)*1.15);
        const tracked=Boolean(dest&&((dest.charterId&&dest.charterId===c.id)||(obj&&Math.abs(dest.lat-obj.lat)<0.05&&Math.abs(dest.lon-obj.lon)<0.05)));
        const glyph=obj?.ready?'✓':obj?.isCorsairZone?'⚔':'⚑';
        const held=c.goodId?(ledger?.cargo?.[c.goodId]??0):0;
        const need=c.tonnes?Math.max(0,c.tonnes-(c.deliveredTonnes??0)):0;
        const detail=obj?.isCorsairZone
          ?`Hunt ${c.warrantShipName||c.targetName||'corsair'} · ${obj.name}`
          :c.kind==='bounty'&&c.readyToClaim
          ?`Prize taken — claim ${careerMoney(NEW_WORLD_ERA.currency,c.reward)} at ${obj?.name||'port'}`
          :need>0
          ?`${Math.min(held,need)}/${need} t ${c.goodName||''} → ${obj?.name||'port'}`
          :`Deliver to ${obj?.name||'port'}`;
        const navLine=inZone
          ?`IN PATROL ZONE · keep watch · ${daysLeft}d`
          :obj?.ready
          ?`Ready in port · +${careerMoney(NEW_WORLD_ERA.currency,c.reward)}`
          :Number.isFinite(brgDeg)
          ?`${compassPointName(brgDeg)} (${Math.round(brgDeg)}°) · ${leagues} lg · ${daysLeft}d`
          :`${daysLeft}d left`;
        return {id:c.id,charter:c,badge:c.kind,glyph,title:c.title,detail,navLine,isCorsairZone:Boolean(obj?.isCorsairZone),inZone,ready:Boolean(obj?.ready),tracked,obj,distNm,brgDeg,leagues};
      });
      missionHud.update(rows);
      // Compute active compass bearing pip (from explicit plotted destination or primary active charter).
      let targetInfo=null;
      if(dest&&Number.isFinite(dest.lat)&&Number.isFinite(dest.lon)){
        const dNm=charterDistanceNm(pos.lat,pos.lon,dest.lat,dest.lon);
        const bDeg=charterBearingDeg(pos.lat,pos.lon,dest.lat,dest.lon);
        const isCorsair=dest.kind==='corsair';
        const inZ=Boolean(isCorsair&&dNm<=(dest.radiusNm||18)*1.15);
        const lg=Math.max(0,Math.round(dNm/NM_PER_LEAGUE));
        targetInfo={
          name:dest.name||'Destination',
          bearingDeg:bDeg,
          isCorsairZone:isCorsair,
          inZone:inZ,
          label:inZ
            ?`⚔ IN PATROL ZONE · ${dest.name} · Keep lookout`
            :`${isCorsair?'⚔':'⚑'} ${dest.name} · ${compassPointName(bDeg)} (${Math.round(bDeg)}°) · ${lg} lg`,
        };
      }else if(rows.length&&rows[0].obj&&Number.isFinite(rows[0].brgDeg)){
        const r0=rows[0];
        targetInfo={
          name:r0.obj.name,
          bearingDeg:r0.brgDeg,
          isCorsairZone:r0.isCorsairZone,
          inZone:r0.inZone,
          label:r0.inZone
            ?`⚔ IN PATROL ZONE · ${r0.obj.name} · Keep lookout`
            :`${r0.glyph} ${r0.obj.name} · ${compassPointName(r0.brgDeg)} (${Math.round(r0.brgDeg)}°) · ${r0.leagues} lg`,
        };
      }
      instruments.setTarget(targetInfo);
    };
    plotCharterCourse=(c,{openChart=false,focusOpen=false}={})=>{
      if(!c)return;
      const inPortHarbour=Boolean(mooredAtPier?.()||nearPortBuildings?.());
      const obj=charterActiveObjective(c,careerPort?.ledger,inPortHarbour?(careerPort?.here?.id??null):null);
      if(!obj)return;
      const pos=shipGeoPos();
      const courseTrue=charterBearingDeg(pos.lat,pos.lon,obj.lat,obj.lon);
      const distNm=charterDistanceNm(pos.lat,pos.lon,obj.lat,obj.lon);
      const dest={lat:obj.lat,lon:obj.lon,name:obj.name,kind:obj.isCorsairZone?'corsair':'charter',charterId:c.id,radiusNm:obj.radiusNm||0};
      const nearOrigin=nearestFoundedPort(HISTORICAL_COLONIAL_PORTS,pos.lat,pos.lon,new Date(gameDateMs()).getUTCFullYear());
      const route=planPortDepartureRoute({
        fromPos:pos,
        destination:dest,
        originPort:nearOrigin,
        coastIndex:voyageCtl?.getCoastIndex?.()??voyageCtl?._debug?.coastIndex??null,
        terrain,
        boat,
      });
      const leagues=Math.max(1,Math.round(distNm/NM_PER_LEAGUE));
      const mooredNote=mooredAtPier()?' (helmsman will steer it as soon as you cast off)':'';
      let msg;
      if(route?.needsOffing&&route.waypoints?.length>=2){
        voyageCtl?.setDestination?.(dest);
        voyageCtl?.setWaypoints?.(route.waypoints,{engage:true});
        msg=`Pilotage plotted: ${route.summary} (${leagues} lg total)${mooredNote}.`;
      }else{
        voyageCtl?.layCourse?.(courseTrue,dest);
        msg=obj.isCorsairZone
          ?`Course laid: ${compassPointName(courseTrue)} (${Math.round(courseTrue)}°) · ${leagues} lg to ${obj.name} (hunt ${c.warrantShipName||'corsair'})${mooredNote}.`
          :`Course laid: ${compassPointName(courseTrue)} (${Math.round(courseTrue)}°) · ${leagues} lg to ${obj.name}${mooredNote}.`;
      }
      voyageCtl?.showToast?.(msg,7);
      updateMissionWayfinding(true);
      syncOpeningArc?.();
      if(openChart){
        chartDrawer?.open?.();
        requestAnimationFrame(()=>chartDrawer?.focusRoute?.(pos,dest));
      }else if(focusOpen&&chartDrawer?.isOpen){
        chartDrawer?.focusRoute?.(pos,dest);
      }
    };
    window.oceanPlotCharter=plotCharterCourse;
    updateMissionWayfinding(true);
    window.oceanCareerPort=careerPort;
    // Saves where she now lies and comes back at that port's quay.
    function reloadAtPort(port,modelId=null,{pilotIn=false}={}){
      const v=voyageCtl.voyage;
      v.keepSaved=true;
      v.true={...v.true,lat:port.latitude,lon:port.longitude};
      v.dr={...v.dr,lat:port.latitude,lon:port.longitude};
      v.passive=true;v.canvas='furl';v.rate=1;v.targetRate=1;v.tier='deck';
      if(pilotIn&&Number.isFinite(v.dateMs)){
        const prevMs=v.dateMs;
        v.dateMs+=2*3600000;
        const lonH=(port.longitude??0)/15;
        const localHour=(((v.dateMs/3600000+lonH)%24)+24)%24;
        // Pilot brings the ship alongside in safe daylight (09:30 local morning if approaching after dark).
        if(localHour<7.5||localHour>17.5){
          const deltaH=localHour<7.5?(9.5-localHour):(24-localHour+9.5);
          v.dateMs+=deltaH*3600000;
        }
        const elapsedDays=Math.max(0,(v.dateMs-prevMs)/86400000);
        if(v.provisions&&elapsedDays>0){
          v.provisions.food=Math.max(0,(v.provisions.food??0)-elapsedDays);
          v.provisions.water=Math.max(0,(v.provisions.water??0)-elapsedDays);
        }
        try{
          const legDays=Math.max(0,(v.dayAtSea??0)-(v.legStartDay??0));
          const legLeagues=Math.max(0,((v.distanceLoggedNm??0)-(v.legStartLoggedNm??0))/NM_PER_LEAGUE);
          sessionStorage.setItem(ARRIVAL_META_KEY,JSON.stringify({
            portId:port.id,
            daysAtSea:legDays,
            leaguesLogged:Math.round(legLeagues),
            reckoningRank:lastLandfallVerdict?.rank??null,
            reckoningErrorLeagues:lastLandfallVerdict?.errorLeagues??null,
          }));
        }catch{/* storage blocked */}
      }
      careerStore.setSnapshotProvider(()=>({}));
      careerStore.write({voyage:JSON.parse(serializeVoyage(v))});
      careerStore.seal();
      const url=coastalRegionStageURL(new URL(location.pathname,location.href).href,port.id,'dock','clear',new Date(v.dateMs).getUTCFullYear());
      url.searchParams.set('continue','1');
      if(pilotIn){
        url.searchParams.set('pilotArrived','1');
        url.searchParams.set('canvas','furl');
        url.searchParams.set('boatSpeed','0');
        url.searchParams.set('sailFore','0');
        url.searchParams.set('sailMain','0');
        url.searchParams.set('sailMizzen','0');
        url.searchParams.set('astroDate',new Date(v.dateMs).toISOString());
        url.searchParams.set('astroRate','1');
      }
      if(modelId||qs.has('ship'))url.searchParams.set('ship',modelId??qs.get('ship'));
      if(qs.has('fleet'))url.searchParams.set('fleet',qs.get('fleet'));
      if(qs.has('follower'))url.searchParams.set('follower',qs.get('follower'));
      location.href=url.href;
    }
    const portCallButton=document.createElement('button');
    portCallButton.id='port-call';portCallButton.type='button';portCallButton.hidden=true;
    document.body.append(portCallButton);
    portPanel=null;let portDeparting=false;
    // With her alongside or her boat at the shore, the captain may walk the town: set down at the nearest door of
    // the port that stands on open ground, facing the town, and back aboard by the same button.
    const shoreWalkButton=document.createElement('button');
    shoreWalkButton.id='shore-walk';shoreWalkButton.type='button';shoreWalkButton.hidden=true;
    document.body.append(shoreWalkButton);
    const hailSailButton=document.createElement('button');
    hailSailButton.id='hail-sail';hailSailButton.type='button';hailSailButton.hidden=true;
    document.body.append(hailSailButton);
    const forageShoreButton=document.createElement('button');
    forageShoreButton.id='forage-shore';forageShoreButton.type='button';forageShoreButton.hidden=true;
    forageShoreButton.textContent='🌿 Send Boats Ashore (Forage / Careen)';
    document.body.append(forageShoreButton);
    forageShoreBtnRef=forageShoreButton;
    const ashoreHud=document.createElement('div');
    ashoreHud.id='ashore-hud';ashoreHud.hidden=true;
    document.body.append(ashoreHud);
    const ashoreInteractButton=document.createElement('button');
    ashoreInteractButton.id='ashore-interact';ashoreInteractButton.type='button';ashoreInteractButton.hidden=true;
    document.body.append(ashoreInteractButton);
    let currentAshoreTarget=null;
    const ashoreLineOfSight=(ax,az,bx,bz,{ignoreFurniture=false}={})=>{
      if(!terrain)return true;
      const dx=bx-ax,dz=bz-az,dist=Math.hypot(dx,dz);
      if(dist<=1.4)return true;
      const port=terrain.port,offset=terrain.getWorldOffset();
      const cityRef=port?.city??null;
      if(ashore.solidsOf!==port||ashore.solidsCity!==cityRef){ashore.solidsOf=port;ashore.solidsCity=cityRef;ashore.solids=townSolids(port,ASHORE_BODY_M,{includeFurniture:true,cityMargin:ASHORE_BODY_M});}
      const steps=Math.max(2,Math.ceil(dist/0.65));
      for(let s=1;s<steps;s++){
        const t=s/steps;
        const px=ax+dx*t,pz=az+dz*t;
        const lx=px-offset.x,lz=pz-offset.z;
        if(terrain.cityTargets?.inside(lx,lz,0.12))return false;
        if(!ignoreFurniture&&ashore.solids&&ashore.solids(lx,lz))return false;
      }
      return true;
    };
    const VENDOR_LEAD_RE=/merchant|vendor|baker|fisher|butcher|grocer|taverner|innkeeper|smith|apothecary|chandler|pedlar|hawker|master|pilot|bosun|quartermaster|factor|broker|harbour/i;
    const findNearestAshoreTarget=()=>{
      if(!ashore.on||!terrain)return null;
      const fx=Math.sin(cam.yaw),fz=-Math.cos(cam.yaw);
      const trackedLeadId=getActiveTrackedLead?.()?.id??null;
      let best=null,bestScore=Infinity;
      const consider=(entry,dist,wx,wz,maxDist)=>{
        if(!(dist<=maxDist))return;
        const dx=wx-ashore.x,dz=wz-ashore.z,inv=dist>1e-3?1/dist:0;
        const dot=dist>0.8?(dx*inv*fx+dz*inv*fz):1;
        // Allow speaking across market stalls & counters within 4.5 m; keep strict forward cone further away.
        const minDot=dist<=4.5?-0.35:0.25;
        if(dist>1.6&&dot<minDot)return;
        if(!ashoreLineOfSight(ashore.x,ashore.z,wx,wz,{ignoreFurniture:dist<=5.5}))return;
        const isPriorityPerson=entry.kind==='person'&&dist<=4.5&&(
          (trackedLeadId&&entry.soul?.id===trackedLeadId)
          ||VENDOR_LEAD_RE.test(`${entry.soul?.role||''} ${entry.doing||''}`)
        );
        const score=dist*(1.35-0.45*Math.max(-1,dot))+(entry.kind==='building'?2.5:0)-(isPriorityPerson?1.4:0);
        if(score<bestScore){bestScore=score;best={...entry,dist,wx,wz};}
      };
      const streets=folkSeen();
      const woFolk=terrain?.getWorldOffset?.()??{x:0,z:0};
      const count=streets?Math.min(streets.souls.length,townsfolk?.people??0):0;
      for(let i=0;i<count;i++){
        const soul=streets.souls[i];if(!soul)continue;
        const stride=folkWalker(streets,i);if(!stride)continue;
        const wx=stride.position.x+woFolk.x,wz=stride.position.z+woFolk.z;
        const d=Math.hypot(wx-ashore.x,wz-ashore.z);
        consider({kind:'person',index:i,soul,doing:folkAbout(streets,i,stride)},d,wx,wz,12.5);
      }
      for(const s of watchSeen()??[]){
        if(!s?.soul||s.visible===false||s.casualtyState==='fallen')continue;
        const d=Math.hypot(s.position[0]-ashore.x,s.position[2]-ashore.z);
        consider({kind:'person',post:s,soul:s.soul,doing:watchDoing(s)},d,s.position[0],s.position[2],12.5);
      }
      for(const a of armyFolkSeen()??[]){
        if(!a?.soul||a.visible===false)continue;
        const ax=a.position[0]+woFolk.x,az=a.position[2]+woFolk.z;
        const d=Math.hypot(ax-ashore.x,az-ashore.z);
        consider({kind:'person',army:a,soul:a.soul,doing:armyDoing(a)},d,ax,az,12.5);
      }
      if(mateAshore?.figure?.visible&&mateAshore.figure.soul){
        const mf=mateAshore.figure;
        const d=Math.hypot(mf.position[0]-ashore.x,mf.position[2]-ashore.z);
        consider({kind:'person',mate:true,soul:mf.soul,doing:mateDoing(mateAshore)},d,mf.position[0],mf.position[2],12.5);
      }
      // If no citizen is within easy speaking distance, offer to inspect the building directly ahead.
      if(!best){
        const rect=canvas.getBoundingClientRect();
        const bHit=buildingUnder(rect.left+rect.width*0.5,rect.top+rect.height*0.45)
          ||buildingUnder(rect.left+rect.width*0.5,rect.top+rect.height*0.36);
        if(bHit){
          const wo=terrain.getWorldOffset?.()??{x:0,z:0};
          const hp=bHit.hitPos;
          const bx=hp?hp[0]:((bHit.x??0)+wo.x),bz=hp?hp[2]:((bHit.z??0)+wo.z);
          const bd=hp||Number.isFinite(bHit.x)&&Number.isFinite(bHit.z)?Math.hypot(bx-ashore.x,bz-ashore.z):10;
          if(bd<=22)best={kind:'building',building:bHit,dist:bd};
        }
      }
      return best;
    };
    updateAshoreHud=()=>{
      document.body.classList.toggle('ashore-mode',Boolean(ashore.on));
      if(!ashore.on){
        ashoreHud.hidden=true;
        ashoreInteractButton.hidden=true;
        currentAshoreTarget=null;
        return;
      }
      const pName=rawPortName()||terrain?.region?.name?.split(' · ')?.[0]||'Town';
      const camLabel=ashore.thirdPerson?'3rd-Person':'1st-Person';
      const activeCharters=careerPort?.ledger?.charters??[];
      const cargoTonnes=Object.values(careerPort?.ledger?.cargo??{}).reduce((s,n)=>s+(Number(n)||0),0);
      const heardRumorsCount=careerPort?.ledger?.intelLedger?.tradeRumors?.length??0;
      const portHere=careerPort?.here??null;
      const pView=portHere?careerPort?.view?.():null;
      const deliverableChartersCount=(pView?.charters?.active??[]).filter(c=>c.canDeliver).length;
      const profitableCargoCount=(pView?.goods??[]).filter(g=>(g.held??0)>0&&Number.isFinite(g.unitProfit)&&g.unitProfit>0).length;
      const isTouchAshore = Boolean(matchMedia?.('(pointer:coarse)')?.matches || innerWidth <= 720);
      const mateHint=formatAshoreLeadCue({
        firstMate,
        activeCharters,
        cargoTonnes,
        trackedLead:getActiveTrackedLead?.()??null,
        heardRumorsCount,
        portId:portHere?.id??null,
        portName:pName,
        deliverableChartersCount,
        profitableCargoCount,
        isTouch:isTouchAshore,
      });
      ashoreHud.innerHTML = isTouchAshore
        ? `<span>Exploring ${pName} · Drag to look · Tap folk to speak</span><span class="ashore-goal">${mateHint}</span>`
        : `<span>Exploring ${pName} · <b>WASD</b> Move · <b>Shift</b> Run · <b>Space</b> Jump · <b>E / Click</b> Speak · <b>Scroll</b> Zoom · <b>V</b> ${camLabel} · <span class="ashore-key-pair"><b>B</b> Back Aboard</span></span><span class="ashore-goal">${mateHint}</span>`;
      ashoreHud.hidden=false;
      currentAshoreTarget=findNearestAshoreTarget();
      if(currentAshoreTarget?.kind==='person'){
        const s=currentAshoreTarget.soul;
        const roleTag=s.role?`, ${s.role}`:'';
        const txt=`[E] Speak with ${s.name}${roleTag} (${Math.round(currentAshoreTarget.dist)} m)`;
        if(ashoreInteractButton.textContent!==txt)ashoreInteractButton.textContent=txt;
        ashoreInteractButton.hidden=false;
      }else if(currentAshoreTarget?.kind==='building'){
        const b=currentAshoreTarget.building;
        const txt=`[E] Inspect ${b.name||b.kind||'Building'}${b.name&&b.kind?` (${b.kind})`:''}`;
        if(ashoreInteractButton.textContent!==txt)ashoreInteractButton.textContent=txt;
        ashoreInteractButton.hidden=false;
      }else{
        ashoreInteractButton.hidden=true;
      }
    };
    triggerAshoreInteract=()=>{
      if(!ashore.on)return false;
      const target=currentAshoreTarget??findNearestAshoreTarget();
      if(!target){voyageCtl?.showToast?.('Walk closer to a citizen or building to speak or inspect.',4);return false;}
      if(target.kind==='person'){
        if(Number.isFinite(target.wx)&&Number.isFinite(target.wz)){
          const dx=target.wx-ashore.x,dz=target.wz-ashore.z;
          if(Math.hypot(dx,dz)>0.35){
            cam.yaw=Math.atan2(dx,-dz);
            placeAshoreCamera(0,true);
          }
        }
        storyAsked={id:target.soul.id,name:target.soul.name};
        buildingCard.hide();
        lastFolkCardTarget=target;
        if(!liveSession)engageNpcFromTarget(target,{keepLive:true});
        if(document.body.classList.contains('diegetic-mode') && typeof startDiegeticLiveWithTarget==='function'){
          startDiegeticLiveWithTarget(target);
        }else{
          folkCard.show(target.soul,target.doing,{doing:target.doing,target});
        }
        return true;
      }
      if(target.kind==='building'){
        folkCard.hide();
        buildingCard.show(target.building);
        return true;
      }
      return false;
    };
    ashoreInteractButton.onclick=()=>triggerAshoreInteract();
    forageShoreButton.onclick=()=>{
      const v=voyageCtl?.voyage;
      const geo=terrain?.region?islandCoordinates(boat.x,boat.z,terrain.region):null;
      const lat=Number.isFinite(v?.true?.lat)?v.true.lat:(geo?.latitude??35);
      const lon=Number.isFinite(v?.true?.lon)?v.true.lon:(geo?.longitude??-10);
      const climate=landClimate()?.zone??terrain?.region?.climate??'temperate';
      const gate=careerPort?canForageAtSite(careerPort.ledger,lat,lon,gameDateMs()):{ok:true,waitDays:0};
      const mateB=firstMateBonuses(firstMate);
      const pYield=computeForageYield({climate,latitude:lat,mateBonuses:mateB,action:'provisions'});
      const cYield=computeForageYield({climate,latitude:lat,mateBonuses:mateB,action:'careen'});
      showForageCard(document.body,{
        coastName:terrain?.region?.name||'Uncharted Coast',
        climateLabel:`${String(climate).replace(/^\w/,c=>c.toUpperCase())} littoral (${lat.toFixed(1)}°${lat>=0?'N':'S'})`,
        cooldownDays:gate.ok?0:gate.waitDays,
        provisionsPreview:`Forage (+${pYield.waterDays}d water, +${pYield.foodDays}d food · 0.5d)`,
        careenPreview:`Careen (+${cYield.timberGain} t timber, hull 80% · 1d)`,
        onProvisions:()=>{
          if(careerPort){
            careerPort.forageCoast({lat,lon,climate,action:'provisions'});
          }else{
            if(v?.provisions){
              v.provisions.water=Math.min(90,(v.provisions.water??30)+pYield.waterDays);
              v.provisions.food=Math.min(120,(v.provisions.food??40)+pYield.foodDays);
            }
            boat.provisionDays=Math.min(120,(boat.provisionDays??60)+pYield.foodDays);
            voyageCtl?.showToast?.(`🌿 Boats returned with +${pYield.waterDays}d fresh water and +${pYield.foodDays}d provisions.`,7);
          }
          updatePortCall();
        },
        onCareen:()=>{
          if(careerPort){
            careerPort.forageCoast({lat,lon,climate,action:'careen'});
          }else{
            boat.rawMaterialsTonnes=(boat.rawMaterialsTonnes??0)+cYield.timberGain;
            if(boat.damage)boat.damage.hullIntegrity=Math.max(boat.damage.hullIntegrity??1,0.8);
            voyageCtl?.showToast?.(`🪵 Hull careened to ≥80% and +${cYield.timberGain} t timber stowed aboard.`,7);
          }
          updatePortCall();
        },
      });
    };
    triggerHailNearby=()=>{
      const res=hailNearbyShip(280);
      if(res?.ok){
        const rawNews=res.intelPacket?.newsItems?.[0]?.text||res.intelPacket?.rumor||`Spoke ${res.intelPacket?.shipName||'passing sail'} (${res.distanceM} m off).`;
        const newsLine=localizeBoardChronicle(rawNews);
        voyageCtl?.logExternal?.(newsLine,'encounter');
        voyageCtl?.showToast?.(`🎺 ${res.intelPacket?.shipName||'Passing sail'}: ${newsLine}`,8);
      }else{
        voyageCtl?.showToast?.(res?.reason||'No friendly vessel within speaking-trumpet hail.',5);
      }
      updatePortCall();
      return res;
    };
    hailSailButton.onclick=()=>triggerHailNearby();
    const waterfrontOf=port=>(port?.waterfront?.length?port.waterfront:(port?.country?.waterfront??[]));
    const wfLocalToWorld=(inst,lx,lz)=>{
      const c=Math.cos(inst.yaw??0),s=Math.sin(inst.yaw??0);
      return {x:inst.x+lx*c+lz*s,z:inst.z-lx*s+lz*c};
    };
    const onWoodenPier=(port,lx,lz,margin=2.2)=>{
      for(const inst of waterfrontOf(port)){
        if(inst?.kind!=='pier'||!Number.isFinite(inst.x)||!Number.isFinite(inst.z)||!(inst.width>0)||!(inst.length>0))continue;
        const c=Math.cos(inst.yaw??0),s=Math.sin(inst.yaw??0);
        const dx=lx-inst.x,dz=lz-inst.z;
        const plx=dx*c-dz*s,plz=dx*s+dz*c;
        if(Math.abs(plx)<=inst.width*0.5+margin&&Math.abs(plz)<=inst.length*0.5+margin)return true;
      }
      return false;
    };
    const ashoreClearFootprint=(x,z,towards,{allowPier=false,requireForward=true}={})=>{
      if(!ashoreOpen(x,z))return false;
      const port=terrain?.port,offset=terrain?.getWorldOffset?.()??{x:0,z:0};
      if(!allowPier&&onWoodenPier(port,x-offset.x,z-offset.z,2.2))return false;
      const tideH=liveTide?.heightM??0;
      const gy=terrain?.groundSample?.(x,z);
      if(!Number.isFinite(gy)||gy<tideH+0.72)return false;
      // Require breathing room on all sides so the captain never spawns wedged behind pier cranes, bollards, or crates.
      for(const rad of [0.85,1.55]){
        for(let k=0;k<8;k++){
          const a=(k*Math.PI)/4;
          const px=x+Math.cos(a)*rad,pz=z+Math.sin(a)*rad;
          if(!ashoreOpen(px,pz))return false;
          if(!allowPier&&onWoodenPier(port,px-offset.x,pz-offset.z,1.4))return false;
        }
      }
      // Verify the 3rd-person camera back-ray and forward walking runway are unobstructed and off wooden piers!
      if(towards){
        const dx=towards.x-x,dz=towards.z-z,len=Math.hypot(dx,dz)||1;
        const ux=dx/len,uz=dz/len;
        for(const back of [1.2,2.4,3.4]){
          const bx=x-ux*back,bz=z-uz*back;
          if(!ashoreOpen(bx,bz))return false;
          if(!allowPier&&onWoodenPier(port,bx-offset.x,bz-offset.z,1.0))return false;
        }
        if(requireForward){
          for(const fwd of [1.6,3.2,4.8]){
            const fx=x+ux*fwd,fz=z+uz*fwd;
            if(!ashoreOpen(fx,fz))return false;
            if(!allowPier&&onWoodenPier(port,fx-offset.x,fz-offset.z,1.0))return false;
          }
        }
      }
      return true;
    };
    const resolveTownFocus=(port,offset)=>{
      const p0=port?.country?.places?.[0];
      if(p0&&Number.isFinite(p0.x)&&Number.isFinite(p0.z)){
        return {x:p0.x+offset.x,z:p0.z+offset.z};
      }
      const tw=port?.country?.town;
      if(tw&&Number.isFinite(tw.x)&&Number.isFinite(tw.z)){
        return {x:tw.x+offset.x,z:tw.z+offset.z};
      }
      return {x:(Number.isFinite(port?.center?.x)?port.center.x:0)+offset.x,z:(Number.isFinite(port?.center?.z)?port.center.z:0)+offset.z};
    };
    const pickShoreSightlineTarget=(port,lx,lz,offset,doors)=>{
      const fallback=resolveTownFocus(port,offset);
      const gy=terrain?.groundSample?.(lx,lz);
      const tideH=liveTide?.heightM??0;
      const rayHitsWater=(ux,uz,maxDist)=>{
        if(!terrain?.groundSample)return false;
        const limit=Math.min(maxDist,80);
        for(let d=10;d<=limit;d+=10){
          const g=terrain.groundSample(lx+ux*d,lz+uz*d);
          if(Number.isFinite(g)&&g<tideH+0.15)return true;
        }
        return false;
      };
      const pois=[];
      try{
        for(const entry of gatherStreetEntries()){
          const px=entry?.position?.x,pz=entry?.position?.z;
          if(!Number.isFinite(px)||!Number.isFinite(pz))continue;
          const d=Math.hypot(px-lx,pz-lz);
          if(d>=6&&d<=78)pois.push({x:px,z:pz,w:3.2/(1+d*0.025)});
        }
      }catch{}
      for(const wk of port?.works??[]){
        if(!Number.isFinite(wk?.x)||!Number.isFinite(wk?.z))continue;
        const px=wk.x+offset.x,pz=wk.z+offset.z,d=Math.hypot(px-lx,pz-lz);
        if(d>=10&&d<=135){
          const k=String(wk.kind??wk.type??'').toLowerCase();
          const bw=/church|cathedral|tavern|market|plaza|customs|hall/.test(k)?3.4:2.4;
          pois.push({x:px,z:pz,w:bw/(1+d*0.015)});
        }
      }
      // Board-built cities (e.g. Havana, Hormuz, Lisbon, Santo Domingo) carry their architecture in port.city.blocks.
      const cityBlocks=port?.city?.blocks;
      if(cityBlocks&&cityBlocks.length>=12){
        const bCount=Math.floor(cityBlocks.length/12);
        const bStep=Math.max(1,Math.floor(bCount/140));
        for(let bi=0;bi<bCount;bi+=bStep){
          const bx=cityBlocks[bi*12],bz=cityBlocks[bi*12+2];
          if(!Number.isFinite(bx)||!Number.isFinite(bz))continue;
          const px=bx+offset.x,pz=bz+offset.z,d=Math.hypot(px-lx,pz-lz);
          if(d>=12&&d<=160){
            const h=cityBlocks[bi*12+6]||4;
            const bw=h>=9?2.8:1.85;
            pois.push({x:px,z:pz,w:bw/(1+d*0.014)});
          }
        }
      }
      const furn=port?.furniture??[];
      const fStep=Math.max(1,Math.floor(furn.length/60));
      for(let fi=0;fi<furn.length;fi+=fStep){
        const f=furn[fi];
        if(!Number.isFinite(f?.x)||!Number.isFinite(f?.z))continue;
        const px=f.x+offset.x,pz=f.z+offset.z,d=Math.hypot(px-lx,pz-lz);
        if(d>=7&&d<=78)pois.push({x:px,z:pz,w:1.35/(1+d*0.02)});
      }
      for(const dr of doors??[]){
        if(!dr||dr.kind==='pier'||!Number.isFinite(dr.x)||!Number.isFinite(dr.z))continue;
        const px=dr.x+offset.x,pz=dr.z+offset.z,d=Math.hypot(px-lx,pz-lz);
        if(d>=8&&d<=95)pois.push({x:px,z:pz,w:2.0/(1+d*0.018)});
      }
      if(Number.isFinite(fallback.x)&&Number.isFinite(fallback.z)){
        const cd=Math.hypot(fallback.x-lx,fallback.z-lz);
        if(cd>=8)pois.push({x:fallback.x,z:fallback.z,w:3.0});
      }
      let bestScore=-Infinity,bestTarget=fallback;
      for(let s=0;s<16;s++){
        const ang=s*(Math.PI/8),ux=Math.sin(ang),uz=-Math.cos(ang);
        let clear=1;
        for(const back of [1.2,2.4,3.2]){
          const bx=lx-ux*back,bz=lz-uz*back;
          if(!ashoreOpen(bx,bz)||onWoodenPier(port,bx-offset.x,bz-offset.z,1.0)){clear*=0.18;break;}
        }
        for(const fwd of [1.8,3.6,5.4]){
          const fx=lx+ux*fwd,fz=lz+uz*fwd;
          if(!ashoreOpen(fx,fz)||onWoodenPier(port,fx-offset.x,fz-offset.z,1.0)){clear*=0.22;break;}
        }
        // Strongly avoid pointing down a wooden pier sticking out from the quay apron.
        for(const pierDist of [8,15,24]){
          if(onWoodenPier(port,lx+ux*pierDist-offset.x,lz+uz*pierDist-offset.z,1.2)){clear*=0.10;break;}
        }
        let terrainMul=1;
        if(Number.isFinite(gy)&&terrain?.groundSample){
          // Sample past the 12 m stone quay apron (12..56 m) so standing on a quay never mistakes open bay water for town.
          let waterHits=0;
          for(const d of [12,24,38,56]){
            const gd=terrain.groundSample(lx+ux*d,lz+uz*d);
            if(Number.isFinite(gd)&&gd<tideH+0.15)waterHits++;
          }
          if(waterHits>=2){
            terrainMul*=0.04;
          }else if(waterHits===1){
            terrainMul*=0.22;
          }else{
            const g8=terrain.groundSample(lx+ux*8,lz+uz*8);
            const g16=terrain.groundSample(lx+ux*16,lz+uz*16);
            const rise8=Number.isFinite(g8)?(g8-gy)/8:0;
            const rise16=Number.isFinite(g16)?(g16-gy)/16:0;
            const maxRise=Math.max(rise8,rise16);
            if(maxRise>0.26)terrainMul*=Math.max(0.18,1-(maxRise-0.22)*2.2); // Avoid staring straight into steep uphill dirt.
          }
        }
        let poiSum=0;
        for(const p of pois){
          const dx=p.x-lx,dz=p.z-lz,d=Math.hypot(dx,dz)||1;
          const cos=(dx*ux+dz*uz)/d;
          if(cos>=0.76){
            const waterCut=rayHitsWater(dx/d,dz/d,d)?0.12:1.0;
            poiSum+=p.w*waterCut*((cos-0.70)/0.30);
          }
        }
        // Give dry inland land a modest baseline score even in sparse coves so we face shore rather than empty bay.
        const score=(poiSum+0.35)*clear*terrainMul;
        if(score>bestScore){bestScore=score;bestTarget={x:lx+ux*32,z:lz+uz*32};}
      }
      return bestScore>0.02?bestTarget:fallback;
    };
    const shoreLanding=()=>{
      const port=terrain?.port;
      if(!port)return null;
      const doors=(port?.streetsOwn??port?.streets)?.doors??[];
      const offset=terrain.getWorldOffset();
      const towards=resolveTownFocus(port,offset);
      let bestQuay=null,leastQuay=Infinity;
      let bestQuaySoft=null,leastQuaySoft=Infinity;
      let bestDoor=null,leastDoor=Infinity;
      let bestDoorSoft=null,leastDoorSoft=Infinity;
      let bestPierInland=null,leastPierInland=Infinity;
      let bestNonPierFallback=null,leastNonPierFallback=Infinity;
      let bestFallback=null,leastFallback=Infinity;
      // 1. Prefer the wide-open level stone quay promenade (clear of the landward sloped apron) or open waterfront plaza.
      for(const inst of waterfrontOf(port)){
        if((inst?.kind!=='quay'&&inst?.kind!=='quay-turn')||!Number.isFinite(inst.x)||!Number.isFinite(inst.z)||!(inst.width>0)||!(inst.length>0))continue;
        const halfL=inst.length*0.5;
        for(const lzOff of [-2.0,-0.8,0.4,6.8,9.2]){
          if(lzOff>halfL+4.5||lzOff<-halfL+1.6)continue;
          for(const lxFrac of [0,-0.22,0.22,-0.38,0.38]){
            const loc=wfLocalToWorld(inst,lxFrac*inst.width,lzOff);
            const x=loc.x+offset.x,z=loc.z+offset.z;
            const d=Math.hypot(x-boat.x,z-boat.z);
            if(d<leastQuay&&ashoreClearFootprint(x,z,towards,{allowPier:false,requireForward:true})){leastQuay=d;bestQuay={x,z};}
            else if(d<leastQuaySoft&&ashoreClearFootprint(x,z,towards,{allowPier:false,requireForward:false})){leastQuaySoft=d;bestQuaySoft={x,z};}
          }
        }
      }
      // 2. Also inspect non-pier town street doors (for native landings, beaches, or tight coves) and inland pier exits.
      for(const door of doors){
        const x0=door.x+offset.x,z0=door.z+offset.z;
        const dx=towards.x-x0,dz=towards.z-z0,len=Math.hypot(dx,dz)||1;
        const ux=dx/len,uz=dz/len,rx=-uz,rz=ux;
        if(door.kind!=='pier'){
          for(const [fwd,side] of [[0,0],[2.6,0],[5.2,0],[3.2,2.4],[3.2,-2.4],[7.5,0]]){
            const x=x0+ux*fwd+rx*side,z=z0+uz*fwd+rz*side;
            const d=Math.hypot(x-boat.x,z-boat.z);
            if(d<leastDoor&&ashoreClearFootprint(x,z,towards,{allowPier:false,requireForward:true})){leastDoor=d;bestDoor={x,z};}
            else if(d<leastDoorSoft&&ashoreClearFootprint(x,z,towards,{allowPier:false,requireForward:false})){leastDoorSoft=d;bestDoorSoft={x,z};}
          }
          const d0=Math.hypot(x0-boat.x,z0-boat.z);
          if(d0<leastNonPierFallback&&ashoreOpen(x0,z0)&&!onWoodenPier(port,door.x,door.z,1.4)){leastNonPierFallback=d0;bestNonPierFallback={x:x0,z:z0};}
        }else{
          // If only a pier door exists, step cleanly inland past the wooden pier root and crane onto open shore.
          for(const [fwd,side] of [[8,0],[12,0],[16,0],[22,0],[14,3.5],[14,-3.5],[28,0]]){
            const x=x0+ux*fwd+rx*side,z=z0+uz*fwd+rz*side;
            const d=Math.hypot(x-boat.x,z-boat.z);
            if(d<leastPierInland&&ashoreClearFootprint(x,z,towards,{allowPier:false,requireForward:false})){leastPierInland=d;bestPierInland={x,z};}
          }
        }
        const d0=Math.hypot(x0-boat.x,z0-boat.z);
        if(d0<leastFallback&&ashoreOpen(x0,z0)){leastFallback=d0;bestFallback={x:x0,z:z0};}
      }
      const bestClearRunway=bestQuay&&(!bestDoor||leastQuay<=leastDoor+25)?bestQuay:(bestDoor??bestQuay);
      const leastClearRunway=bestClearRunway===bestQuay?leastQuay:leastDoor;
      const bestSoft=bestQuaySoft&&(!bestDoorSoft||leastQuaySoft<=leastDoorSoft+25)?bestQuaySoft:(bestDoorSoft??bestQuaySoft);
      const leastSoft=bestSoft===bestQuaySoft?leastQuaySoft:leastDoorSoft;
      let picked=(bestClearRunway&&(!bestSoft||leastClearRunway<=leastSoft+45))
        ?bestClearRunway
        :(bestSoft??bestClearRunway??bestPierInland??bestNonPierFallback??bestFallback);
      // 3. Volcanic/island port fallback: if street doors haven't built yet or sit on steep quay steps,
      // spiral-search dry unblocked ground around port works, waterfront entries, and town center!
      if(!picked){
        const anchors=[
          ...waterfrontOf(port).filter(w=>Number.isFinite(w?.x)&&Number.isFinite(w?.z)).slice(0,10).map(w=>({x:w.x+offset.x,z:w.z+offset.z})),
          ...(port.works??[]).filter(w=>Number.isFinite(w?.x)&&Number.isFinite(w?.z)).slice(0,12).map(w=>({x:w.x+offset.x,z:w.z+offset.z})),
          towards,
        ];
        let bestSpiralDist=Infinity;
        for(const a of anchors){
          for(const rad of [0,4,9,15,24,36,52]){
            const steps=rad===0?1:12;
            for(let k=0;k<steps;k++){
              const ang=(k/steps)*Math.PI*2;
              const x=a.x+Math.cos(ang)*rad,z=a.z+Math.sin(ang)*rad;
              if(!ashoreOpen(x,z))continue;
              const d=Math.hypot(x-boat.x,z-boat.z);
              if(d<bestSpiralDist){bestSpiralDist=d;picked={x,z};}
            }
            if(picked)break;
          }
          if(picked)break;
        }
      }
      if(!picked&&terrain?.groundSample){
        // Last resort: place cleanly on dry ground nearest the town center so "Walk the town" never dead-ends.
        for(const rad of [0,12,24,40,60,90]){
          for(let k=0;k<12;k++){
            const ang=(k/12)*Math.PI*2;
            const x=towards.x+Math.cos(ang)*rad,z=towards.z+Math.sin(ang)*rad;
            const gy=terrain.groundSample(x,z);
            if(Number.isFinite(gy)&&gy>=ASHORE_DRY_M){picked={x,z};break;}
          }
          if(picked)break;
        }
      }
      if(!picked)return null;
      const sightTarget=pickShoreSightlineTarget(port,picked.x,picked.z,offset,doors);
      return {...picked,towards:sightTarget};
    };
    shoreWalkButton.onclick=()=>{
      arrivalDebrief?.dismiss?.();
      setPanelOpen?.(false);setBoatOpen?.(false);setCaptainOpen?.(false);setCameraOpen?.(false);setPerformanceOpen?.(false);setShareOpen?.(false);
      landfallUI?.close?.();warpUI?.close?.();scenariosUI?.close?.();
      if(cameraDock?.dataset?.toolsOpen==='1'){
        cameraDock.dataset.toolsOpen='0';
        document.getElementById('dock-tools-toggle')?.setAttribute('aria-expanded','false');
        layoutControls?.();
      }
      if(ashore.on){
        folkCard?.hide?.();
        buildingCard?.hide?.();
        releaseEngagedNpc({keepLive:true});
        resetDeckWalk(boat);
        resetPlayerDeckPhysics(playerDeckPhys);
        setCameraMode('boat');
        helm?.update?.(performance.now(),true);
        updateAshoreHud();
        updatePortCall();
        syncOpeningArc?.();
        return;
      }
      const landing=shoreLanding();
      if(!landing){voyageCtl?.showToast?.('There is no landing here to walk from.',5);return;}
      // Furl sails and steady way before the captain steps ashore so the unmanned ship does not drift onto rocks.
      voyageCtl?.orderCanvas?.('furl');
      boat.sailFore=0;boat.sailMain=0;boat.sailMizzen=0;
      boat.rowingEffort=0;boat.rowingTurn=0;
      boat.surgeVelocity=0;boat.leewayVelocity=0;
      setCameraMode('free');
      const landY=terrain?terrain.groundSample(landing.x,landing.z):0;
      ashore.x=landing.x;ashore.y=landY;ashore.z=landing.z;
      ashore.prevX=landing.x;ashore.prevZ=landing.z;
      ashore.camSmoothY=landY;
      ashore.jumpQueued=false;
      cam.yaw=Math.atan2(landing.towards.x-ashore.x,-(landing.towards.z-ashore.z));
      cam.pitch=ashore.thirdPerson?-0.14:0;
      const capInitYaw=Math.atan2(Math.sin(cam.yaw),-Math.cos(cam.yaw));
      resetAshoreLocomotion(ashore.loco,landing.x,landY,landing.z,capInitYaw);
      captainTorqueCtrl.passive=false;
      resetMusculoController(captainTorqueCtrl,{x:landing.x,z:landing.z,yaw:capInitYaw,groundY:landY});
      ashore.landMotion=null;
      ashore.on=true;
      placeAshoreCamera(0,true);
      refreshAshoreLeadsNow?.();
      updateHelp(true);updateAshoreHud();updatePortCall();syncOpeningArc?.();
    };
    toggleShoreWalkRef=()=>shoreWalkButton.onclick();
    pilotInRef=()=>{
      const port=pilotablePort();
      if(!port)return false;
      careerPort.hirePilot();
      voyageCtl.logExternal?.(`A pilot brought us in to ${port.name}.`,'order');
      reloadAtPort(port,null,{pilotIn:true});
      return true;
    };
    // Where the captain is: aboard or ashore, feet and camera eye, and 3rd/1st-person toggle.
    window.oceanCaptain={
      get ashore(){return ashore.on;},
      get thirdPerson(){return ashore.thirdPerson;},
      get camDist(){return ashore.camDist;},
      get camDistTarget(){return ashore.camDistTarget;},
      zoom:(deltaY)=>zoomAshoreCamera({deltaY}),
      toggleView:()=>{if(ashore.on){ashore.thirdPerson=!ashore.thirdPerson;if(ashore.thirdPerson){ashore.camDistTarget=Math.max(ASHORE_CAMERA_ZOOM.minDist,ashore.camDistTarget);ashore.camDist=ashore.camDistTarget;}cam.pitch=ashore.thirdPerson?-0.14:0;placeAshoreCamera(0,true);updateAshoreHud();}},
      get feet(){return {x:ashore.x,y:Number.isFinite(ashore.y)?ashore.y:(terrain?terrain.groundSample(ashore.x,ashore.z):0),z:ashore.z,yaw:ashore.loco.yaw,viewYaw:cam.yaw,grounded:ashore.loco.grounded};},
      get eye(){return {x:cam.x,y:cam.y,z:cam.z,yaw:cam.yaw,pitch:cam.pitch,roll:cam.roll||0};},
      get locomotion(){const l=ashore.loco,lm=ashore.landMotion;return {speed:l.speed,vy:l.vy,grounded:l.grounded,runBlend:l.runBlend,walkWeight:l.walkWeight,airborne:lm?.airborne??0,landSquash:l.landSquash,leanForward:l.leanForward,bankRoll:l.bankRoll,slopePitch:l.slopePitch,slopeRoll:l.slopeRoll};},
      get deckPhysics(){return {vx:playerDeckPhys.vx,vz:playerDeckPhys.vz,speed:playerDeckPhys.speed,camRollRad:playerDeckPhys.camRollRad,eyeOffsetHull:[...playerDeckPhys.eyeOffsetHull],comX:playerDeckPhys.comX,comZ:playerDeckPhys.comZ,comDropY:playerDeckPhys.comDropY,trunkRoll:playerDeckPhys.trunkRoll,trunkPitch:playerDeckPhys.trunkPitch,pelvisShiftY:playerDeckPhys.act?.[1]??0,neckRoll:playerDeckPhys.act?.[16]??0,gEffHull:playerDeckPhys.lastInertial?[...playerDeckPhys.lastInertial.gEffHull]:null};},
      get torque(){const c=ashore.on?captainTorqueCtrl:playerDeckPhys.torqueCtrl;const s=c.state;return {mode:ashore.on?'ashore':'deck',musculo:Boolean(c.isMusculo&&c.ready),slot:c.slot??-1,activeActors:musculoRuntime?.activeCount?.()??0,skill:c.activeSkill??'biped',skills:Object.keys(musculoRuntime?.skills??{}),passive:Boolean(c.passive),fallen:Boolean(s.fallen),pelvisX:s.pos[0],pelvisY:s.pos[1],pelvisZ:s.pos[2],groundY:c.lastGroundY,clearance:s.pos[1]-c.lastGroundY,headHeight:s.headHeight,speed:Math.hypot(s.comVelWorld[0],s.comVelWorld[2]),vx:s.comVelWorld[0],vy:s.comVelWorld[1],vz:s.comVelWorld[2],yaw:bipedPelvisHeading(s),upY:s.R_w[4],footContactL:s.footContactL,footContactR:s.footContactR,footForceL:s.footForceL,footForceR:s.footForceR,nonFootForce:s.nonFootContactForce,slopeRoll:c.lastSlopeRoll,slopePitch:c.lastSlopePitch,stage:c.isMusculo?c.riseStage:(c.rightingState?.stage??-1),cmdSpeed:c.cmdSpeed,energyUsedJ:s.energyUsedJ};},
      setMusculoMode:(mode='auto')=>setGlobalMusculoMode(mode),
      debugMusculoPose:(poseArr)=>{const c=ashore.on?captainTorqueCtrl:playerDeckPhys.torqueCtrl;return musculoRuntime?.setDebugPose?.(c.slot,poseArr)??false;},
      setAction:(opts=null)=>{captainTorqueCtrl._liveAction=opts&&typeof opts==='object'?{...opts}:null;return captainTorqueCtrl._liveAction;},
      setTorquePassive:(on)=>{const p=Boolean(on);captainTorqueCtrl.passive=p;if(playerDeckPhys.torqueCtrl)playerDeckPhys.torqueCtrl.passive=p;return p;},
      setHandPreset:(left=null,right=null)=>{captainTorqueCtrl.handPresetL=left;captainTorqueCtrl.handPresetR=right;if(playerDeckPhys.torqueCtrl){playerDeckPhys.torqueCtrl.handPresetL=left;playerDeckPhys.torqueCtrl.handPresetR=right;}return [left,right];},
      setPayload:(opts={})=>{if(captainTorqueCtrl?.state){captainTorqueCtrl.state.payloadMassL=Math.max(0,Math.min(45,Number(opts.leftKg)||0));captainTorqueCtrl.state.payloadMassR=Math.max(0,Math.min(45,Number(opts.rightKg)||0));captainTorqueCtrl.state.payloadMassThorax=Math.max(0,Math.min(60,Number(opts.thoraxKg)||0));}return opts;},
      pushCaptain:(fx=0,fy=0,fz=0,durationS=0.22)=>{if(ashore.on){captainTorquePush[0]=fx;captainTorquePush[1]=fy;captainTorquePush[2]=fz;captainTorquePushTimer=Math.max(0.02,durationS);}else if(playerDeckPhys._torqueBlastForce){playerDeckPhys._torqueBlastForce[0]=fx;playerDeckPhys._torqueBlastForce[1]=fy;playerDeckPhys._torqueBlastForce[2]=fz;playerDeckPhys._torqueBlastTimer=Math.max(0.02,durationS);}return true;},
      resetTorque:()=>{captainTorqueCtrl.passive=false;if(ashore.on){const gy=ashoreGround(ashore.x,ashore.z);resetMusculoController(captainTorqueCtrl,{x:ashore.x,z:ashore.z,yaw:bipedPelvisHeading(captainTorqueCtrl.state),groundY:Number.isFinite(gy)?gy:0});}else{resetPlayerDeckPhysics(playerDeckPhys);}return true;},
      open:(x,z,footY=NaN)=>ashoreOpen(x,z,footY),
      ground:(x,z,footY=NaN)=>ashoreGround(x,z,footY),
      jump:()=>{if(ashore.on)ashore.jumpQueued=true;},
      walk:()=>shoreWalkButton.onclick(),
      // Turn the eye ashore to a bearing (radians, 0 north, clockwise) and a pitch.
      look:(yaw,pitch=0)=>{if(ashore.on){cam.yaw=yaw;cam.pitch=pitch;placeAshoreCamera(0,true);}},
    };
    const PILOT_RANGE_KM=25;
    const ROW_ASHORE_SPEED=.8;
    const pilotablePort=()=>{
      const v=voyageCtl?.voyage;
      if(!v?.true)return null;
      const port=nearestFoundedPort(HISTORICAL_COLONIAL_PORTS,v.true.lat,v.true.lon,new Date(v.dateMs).getUTCFullYear());
      return port&&careerGreatCircleKm(v.true.lat,v.true.lon,port.latitude,port.longitude)<=PILOT_RANGE_KM?port:null;
    };
    let openPortPanelOnMoored=false;
    const openPortCallPanel=(scrollToId=null)=>{
      arrivalDebrief?.dismiss?.();
      folkCard?.hide?.();
      buildingCard?.hide?.();
      emoteTray?.close?.();
      if(portPanel){
        if(scrollToId)portPanel.element?.querySelector?.(`#${scrollToId}`)?.scrollIntoView({behavior:'smooth',block:'start'});
        return;
      }
      if(!careerStore.owned()){
        const save=careerStore.read(),here=careerPort.here;
        if(save?.voyage){
          if(here)showSceneNotice(document.body,{save,port:String(here.name).split(' · ')[0],onContinue:()=>continueSavedVoyage(save),onStay:()=>{},
            onNewCareer:()=>{const url=new URL(location.pathname,location.href);url.searchParams.set('reset','1');location.href=url.href;}});
          return;
        }
        careerStore.claim();careerPort.reset();
      }
      const port=careerPort.view()?.port;
      if(!port)return;
      careerPort.recordVisit(port);
      if(boardLife?.state==='alive'&&typeof boardLife.panel==='function'){
        Promise.all([
          boardLife.panel('advisor-state',{path:'petitions'}).catch(()=>null),
          boardLife.panel('advisor-state',{path:'camps'}).catch(()=>null),
          boardLife.panel('advisor-state',{path:'envoys'}).catch(()=>null),
        ]).then(([petitions,camps,envoys])=>{
          careerPort.setBoardState({
            petitions:Array.isArray(petitions)?petitions:(petitions?.petitions??[]),
            camps:Array.isArray(camps)?camps:(camps?.camps??[]),
            envoys:Array.isArray(envoys)?envoys:(envoys?.envoys??[]),
          });
          portPanel?.refresh?.();
        }).catch(()=>{});
      }
      portPanel=showPortPanel(document.body,careerPort,{
        getDateLabel:()=>formatJulianDate(voyageCtl.voyage.dateMs),
        onClose:()=>{portPanel=null;liveChatDock?.notifyScreenChange?.({portOpen:false});updatePortCall();syncOpeningArc?.();},
        onWalkTown:()=>shoreWalkButton.onclick(),
        onPlotCharter:c=>plotCharterCourse(c,{openChart:true}),
        onTalkMate:()=>openMateLiveFromScreenRef?.(),
      });
      liveChatDock?.notifyScreenChange?.({portOpen:true});
      updatePortCall();
      syncOpeningArc?.();
      if(scrollToId)requestAnimationFrame(()=>portPanel?.element?.querySelector?.(`#${scrollToId}`)?.scrollIntoView({behavior:'smooth',block:'start'}));
    };
    openPortCallPanelRef=openPortCallPanel;
    // The button keeps its place above the helm panel and the look hint, and rises with the panel when battle quarters
    // or a narrow screen make it taller than that place allows for.
    const PORT_CALL_BOTTOM=160,PORT_CALL_CLEARANCE=36;
    let portCallLifted=false;
    const liftPortCall=()=>{
      const helmBox=document.getElementById('helm-controls')?.getBoundingClientRect();
      const helmClear=helmBox?.height?Math.max(126,Math.round(innerHeight-helmBox.top+10)):128;
      const lift=helmBox?.height?Math.max(PORT_CALL_BOTTOM,Math.round(innerHeight-helmBox.top+PORT_CALL_CLEARANCE)):PORT_CALL_BOTTOM;
      document.documentElement.style.setProperty('--helm-top-clear',helmClear+'px');
      portCallButton.style.setProperty('--port-call-bottom',lift+'px');
      document.documentElement.style.setProperty('--port-call-bottom',lift+'px');
    };
    const SHORE_WAYS={'Take a pilot in':'pilot','Moor and go ashore':'moor','Making fast…':'making-fast','Go ashore':'alongside','Harbour Master & Market':'alongside','Row ashore':'boat','Stop her to row ashore':'under-way'};
    const updatePortCall=()=>{
      if(openPortPanelOnMoored){
        const ph=dockingBoarding.state.mooringPhase;
        if(mooredAtPier()){openPortPanelOnMoored=false;openPortCallPanel();}
        else if(ph==='clear'){openPortPanelOnMoored=false;}
      }
      if(!portCallLifted){
        const helmPanel=document.getElementById('helm-controls');
        if(helmPanel){portCallLifted=true;new ResizeObserver(liftPortCall).observe(helmPanel);addEventListener('resize',liftPortCall);liftPortCall();}
      }
      const free=!portPanel&&!portDeparting&&!voyageCtl?.isBattleActive?.()&&!boat.damage?.sunk&&!boat.damage?.surrendered,keeps=careerStore.owned();
      const atQuay=free&&nearPortBuildings()?careerPort.here:null,offPort=free&&keeps&&!atQuay?pilotablePort():null;
      const port=atQuay??offPort;
      portCallButton.hidden=!port;
      updateAshoreHud();
      const boatSpeedMps=Math.hypot(boat.surgeVelocity??0,boat.leewayVelocity??0);
      const stopped=boatSpeedMps<ROW_ASHORE_SPEED;
      const anchorDepthM=anchor?.eligibility?.depth;
      const inAnchorableWaters=Boolean(anchor?.active||(Number.isFinite(anchorDepthM)&&anchorDepthM<45));
      const canForage=free&&!ashore.on&&!atQuay&&Boolean(terrain)&&(anchor.active||(stopped&&inAnchorableWaters));
      forageShoreButton.hidden=!canForage;
      if(captainForageBtn)captainForageBtn.hidden=!canForage;
      // Suppress passing-ship hailing while fast alongside a stone quay so moored decks stay calm and focused.
      const hailable=free&&!ashore.on&&!mooredAtPier()&&!voyageCtl?.voyage?.interrupt?findHailableShip(280):null;
      hailSailButton.hidden=!hailable;
      if(hailable){
        const hailLabel=`🎺 Hail ${hailable.name} (${Math.round(hailable.distanceM)} m · Y)`;
        if(hailSailButton.textContent!==hailLabel)hailSailButton.textContent=hailLabel;
      }
      // Poll open-sea proximity lookout so live 3D passing sails (like San Nicolás) never glide past without "Sail ho!",
      // strictly gated to true open water (never firing for Lisbon harbour traffic or river ferries).
      if(free&&!ashore.on&&!mooredAtPier()&&voyageCtl?.voyage&&!voyageCtl.voyage.passive){
        const geoNow=geoOfBoat();
        const nearPortNow=nearestFoundedPort(HISTORICAL_COLONIAL_PORTS,geoNow.latitude,geoNow.longitude,new Date(gameDateMs()).getUTCFullYear());
        const nearPortKm=nearPortNow?careerGreatCircleKm(geoNow.latitude,geoNow.longitude,nearPortNow.latitude,nearPortNow.longitude):Infinity;
        const approachKm=Number.isFinite(voyageCtl?.approach?.coastKm)?voyageCtl.approach.coastKm:Infinity;
        const realCoastKm=Math.min(approachKm,nearPortKm,atQuay?0:Infinity);
        const lookoutCall=seaWatchTracker.pollNearbySail({
          boat,
          voyage:voyageCtl.voyage,
          vessels,
          tradeVessels:terrain?.tradeVessels?.locate?.()??[],
          coastKm:realCoastKm,
          harbourActive:Boolean(atQuay||nearPortKm<16),
          moored:mooredAtPier(),
          battleActive:Boolean(voyageCtl?.isBattleActive?.()),
          pursuitActive:Boolean(voyageCtl?.pursuit?.active),
        });
        if(lookoutCall){
          if(typeof voyageCtl?.raiseLookoutCallout==='function'){
            voyageCtl.raiseLookoutCallout(lookoutCall,'watch');
          }else{
            voyageCtl?.showToast?.(`${lookoutCall.title} — ${lookoutCall.encounter?.shipName??'Strange sail'} (${Math.round((lookoutCall.encounter?.distanceNm??0.3)*1852)} m).`,8);
          }
        }
      }
      if(!port)shoreWay=null;
      if(!port||ashore.on){
        shoreWalkButton.hidden=!ashore.on;
        if(ashore.on&&shoreWalkButton.textContent!=='Back aboard')shoreWalkButton.textContent='Back aboard';
        if(ashore.on&&port){
          const bizLabel='Harbour Master & Market';
          if(portCallButton.textContent!==bizLabel){portCallButton.textContent=bizLabel;portCallButton.setAttribute('aria-label',`${bizLabel}, ${port.name}`);}
          portCallButton.disabled=false;
          syncOpeningArc?.();
          return;
        }
        syncOpeningArc?.();
        if(!port)return;
      }
      const phase=dockingBoarding.state.mooringPhase;
      // With no pier in reach it is the ship's boat, once she has stopped.
      const mooredBizLabel=isCareerSession?'Harbour Master & Market':'Go ashore';
      const label=offPort?'Take a pilot in':mooredAtPier()?mooredBizLabel:phase!=='clear'?'Making fast…':dockingBoarding.lineTarget()==='pier'?'Moor and go ashore':stopped?'Row ashore':'Stop her to row ashore';
      // Suppress stale "Stop her to row ashore" when well out in the estuary or briskly underway past the mole.
      if(label==='Stop her to row ashore'&&(nearestPortBuildingDist()>220||boatSpeedMps>2.2)){
        portCallButton.hidden=true;
        shoreWalkButton.hidden=true;
        shoreWay=null;
        syncOpeningArc?.();
        return;
      }
      if(portCallButton.textContent!==label){portCallButton.textContent=label;portCallButton.setAttribute('aria-label',`${label}, ${port.name}`);}
      portCallButton.title=(label==='Go ashore'||label==='Harbour Master & Market')?'Open Harbour Master, Charters, Market & Shipyard':'';
      portCallButton.disabled=label==='Making fast…'||label==='Stop her to row ashore';
      // What the mate is asked of the way ashore (js/mate-counsel.js).
      shoreWay={way:SHORE_WAYS[label],port:String(port.name).split(' · ')[0],keeps};
      if(!ashore.on){
        shoreWalkButton.hidden=!(atQuay&&(label==='Go ashore'||label==='Harbour Master & Market'||label==='Row ashore'));
        if(shoreWalkButton.textContent!=='Walk the town')shoreWalkButton.textContent='Walk the town';
      }
      syncOpeningArc?.();
      if(liveChatDock?.active)liveChatDock.layout();
    };
    updatePortCallRef=updatePortCall;
    portCallButton.onclick=()=>{
      if(portCallButton.textContent==='Take a pilot in'){
        const port=pilotablePort();if(!port)return;
        careerPort.hirePilot();
        voyageCtl.logExternal?.(`A pilot brought us in to ${port.name}.`,'order');
        reloadAtPort(port,null,{pilotIn:true});
        return;
      }
      if(portCallButton.textContent==='Moor and go ashore'){
        voyageCtl?.orderCanvas?.('furl');
        boat.sailFore=0;boat.sailMain=0;boat.sailMizzen=0;
        boat.rowingEffort=0;boat.rowingTurn=0;
        openPortPanelOnMoored=true;
        dockingBoarding.dockAtPier({terrain,portLabel:terrain?.region?.name});
        updatePortCall();updateCrewUI();
        return;
      }
      if(portCallButton.textContent==='Row ashore'){
        voyageCtl?.orderCanvas?.('furl');
        boat.sailFore=0;boat.sailMain=0;boat.sailMizzen=0;
        boat.rowingEffort=0;boat.rowingTurn=0;
        boat.surgeVelocity=0;boat.leewayVelocity=0;
      }
      openPortCallPanel();
    };
    syncOpeningArc=()=>{
      if(!openingArc||openingArc.dismissed)return;
      const ledger=careerPort?.ledger;
      const cargoTonnes=Object.values(ledger?.cargo??{}).reduce((s,n)=>s+(Number(n)||0),0);
      const heardRumorsCount=ledger?.intelLedger?.tradeRumors?.length??0;
      const lead=getActiveTrackedLead?.()??null;
      const dateMs=voyageCtl?.voyage?.dateMs??DEFAULT_DEPARTURE.dateMs;
      const spd=Math.hypot(boat.surgeVelocity??0,boat.leewayVelocity??0);
      openingArc.update({
        portName:terrain?.region?.name?.split(' · ')?.[0]||'Lisboa',
        year:new Date(dateMs).getUTCFullYear(),
        purse:careerPort?.purse??NEW_WORLD_ERA.startingPurse,
        currency:NEW_WORLD_ERA.currency,
        firstMate,
        activeCharters:ledger?.charters??[],
        cargoTonnes,
        heardLeads:lead?[lead]:[],
        heardRumorsCount,
        moored:mooredAtPier(),
        ashore:Boolean(ashore.on),
        underway:!mooredAtPier()&&(spd>0.6||!nearPortBuildings()),
        modalOpen:Boolean(portPanel||chartDrawer?.isOpen),
        diegetic:document.body.classList.contains('diegetic-mode'),
      });
      const openingActions=document.querySelector('#career-opening-card .opening-log-actions');
      if(openingActions&&!openingActions.querySelector('[data-action="opening-customize"]')){
        const custBtn=document.createElement('button');
        custBtn.type='button';
        custBtn.className='port-button';
        custBtn.dataset.action='opening-customize';
        custBtn.textContent='Captain';
        custBtn.title='Customize your Captain appearance & attire';
        custBtn.onclick=()=>{setCaptainOpen(true);captainCustomizer?.open?.();};
        openingActions.append(custBtn);
      }
      if(openingActions&&!openingActions.querySelector('[data-action="opening-scenarios"]')){
        const scBtn=document.createElement('button');
        scBtn.type='button';
        scBtn.className='port-button';
        scBtn.dataset.action='opening-scenarios';
        scBtn.textContent='Scenarios';
        scBtn.title='Skip career mode and browse standalone scenarios';
        scBtn.onclick=()=>scenariosUI?.open?.();
        openingActions.append(scBtn);
      }
      placeMateBarRef?.();
    };
    setInterval(updatePortCall,500);
    updatePortCall();
    if(freshBareCareerMoor&&!continuing&&!savedCareer?.voyage&&qs.get('ui')!=='0'&&!careerPort.ledger.openingRead){
      openingArc=createOpeningArcController(document.body,{
        onWalkTown:()=>shoreWalkButton.onclick(),
        onOpenPort:()=>openPortCallPanel(),
        onCastOff:()=>{
          openingArc?.dismiss?.();
          arrivalDebrief?.dismiss?.();
          dockingBoarding.castOff();
          voyageCtl?.promoteActive?.();
          voyageCtl?.orderCanvas?.('full');
          updatePortCall();updateCrewUI();
        },
        onDismiss:()=>{
          careerPort.ledger.openingRead=true;
          if(careerStore.owned())careerStore.write({career:careerPort.ledger});
          updatePortCall();
          placeMateBarRef?.();
        },
        onLayoutChange:()=>placeMateBarRef?.(),
      });
      syncOpeningArc();
    }
    if(pilotArrivedOnLoad&&careerStore.owned()&&qs.get('ui')!=='0'){
      const arrivedPort=careerPort.here;
      if(arrivedPort){
        let arrivalMeta=null;
        try{
          const raw=sessionStorage.getItem(ARRIVAL_META_KEY);
          if(raw)arrivalMeta=JSON.parse(raw);
          sessionStorage.removeItem(ARRIVAL_META_KEY);
        }catch{/* storage blocked */}
        const visitRes=careerPort.recordVisit(arrivedPort);
        updateMissionWayfinding?.(true);
        const deliveredAtArrival=visitRes?.completed??[];
        const buildArrivalDebrief=()=>computeArrivalDebrief({
          view:careerPort.view(),
          arrivalMeta,
          deliveredCharters:deliveredAtArrival,
        });
        const debrief=buildArrivalDebrief();
        if(debrief){
          arrivalDebrief=createArrivalDebriefController(document.body,{
            onOpenMarket:()=>openPortCallPanel(),
            onWalkTown:()=>shoreWalkButton.onclick(),
            onDismiss:()=>{updatePortCall();placeMateBarRef?.();},
            onLayoutChange:()=>placeMateBarRef?.(),
          });
          refreshArrivalDebrief=()=>{
            if(!arrivalDebrief?.open)return;
            const live=buildArrivalDebrief();
            if(live)arrivalDebrief.show(live);
          };
          arrivalDebrief.show(debrief);
        }
      }
    }
  }
  performanceButton=document.createElement('button');performanceButton.id='performance-toggle';performanceButton.type='button';performanceButton.className='icon-button';
  performanceButton.title='Performance stats';performanceButton.setAttribute('aria-label','Performance stats');performanceButton.setAttribute('aria-controls','performance-panel');
  performanceButton.setAttribute('aria-pressed',String(!performancePanel.hidden));performanceButton.setAttribute('aria-expanded',String(!performancePanel.hidden));
  performanceButton.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 3v18h18M7 16v-4m5 4V7m5 9v-7"/></svg>';
  const performanceClose=controlIcon(document.createElement('button'),'close','Hide performance stats');
  performanceClose.onclick=()=>{setPerformanceOpen(false);performanceButton.focus();};
  (performancePanel.querySelector('.panel-header-actions')??performancePanel.querySelector('.panel-header')).append(performanceClose);
  performanceButton.onclick=()=>{
    const open=performancePanel.hidden;
    if(open){setPanelOpen(false);setCaptainOpen(false);setBoatOpen(false);setCameraOpen(false);setShareOpen(false);landfallUI.close();warpUI?.close?.();scenariosUI?.close?.();if(document.pointerLockElement)document.exitPointerLock();}
    setPerformanceOpen(open);
  };
  pauseButton=controlIcon(document.createElement('button'),simPaused?'play':'pause','Pause simulation');
  pauseButton.id='pause-toggle';pauseButton.title=simPaused?'Resume simulation (P)':'Pause simulation (P)';
  pauseButton.setAttribute('aria-pressed',String(simPaused));
  pauseButton.onclick=()=>setSimPaused(!simPaused);
  const cleanViewBtn=document.createElement('button');
  cleanViewBtn.id='clean-view-toggle';cleanViewBtn.type='button';cleanViewBtn.className='icon-button';
  cleanViewBtn.title='Hide buttons & grids — voice-first immersion (U)';
  cleanViewBtn.setAttribute('aria-label','Hide buttons and HUD for voice-first immersion');
  cleanViewBtn.setAttribute('aria-pressed','false');
  cleanViewBtn.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const diegeticRestorePill=document.createElement('button');
  diegeticRestorePill.id='diegetic-restore-pill';diegeticRestorePill.type='button';
  diegeticRestorePill.textContent='U · Show controls · C · Speak';
  diegeticRestorePill.title='Restore HUD buttons & dashboards (U)';
  document.body.append(diegeticRestorePill);
  liveChatDock=createLiveChatDock({
    storage:careerBrowserStorage('sessionStorage'),
    onToggleMic:()=>liveDockActions.toggleMic?.(),
    onSendText:txt=>liveDockActions.sendText?.(txt),
    onEnd:()=>liveDockActions.end?.(),
    onShowUI:()=>setDiegeticMode?.(false),
  });
  liveChatDock.mount(document.body);
  setDiegeticMode=on=>{
    const next=Boolean(on);
    document.body.classList.toggle('diegetic-mode',next);
    cleanViewBtn.setAttribute('aria-pressed',String(next));
    if(next){
      setPanelOpen(false);setCaptainOpen(false);setBoatOpen(false);setCameraOpen(false);setShareOpen(false);setPerformanceOpen(false);
      landfallUI?.close?.();warpUI?.close?.();scenariosUI?.close?.();
      if(folkCard?.open)folkCard.hide();
      buildingCard?.hide?.();
      openingArc?.dismiss?.();
      emoteTray?.close?.();
    }
    syncOpeningArc?.();
    liveChatDock?.setDiegeticMode?.(next);
    window.oceanDiegeticMode=next;
    return next;
  };
  cleanViewBtn.onclick=()=>setDiegeticMode(!document.body.classList.contains('diegetic-mode'));
  diegeticRestorePill.onclick=()=>setDiegeticMode(false);
  window.setDiegeticMode=setDiegeticMode;
  const photoModeBtn=document.createElement('button');
  photoModeBtn.id='photo-mode-toggle';photoModeBtn.type='button';photoModeBtn.className='icon-button';
  photoModeBtn.title='Photo & Movie Studio — clean zero-HUD stills & 60 FPS video (O)';
  photoModeBtn.setAttribute('aria-label','Open Photo and Movie Studio');
  photoModeBtn.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.2"/><path d="M12 3l2.6 5.8M19.8 7.5l-6.2.6M19.8 16.5l-3.6-5.2M12 21l-2.6-5.8M4.2 16.5l6.2-.6M4.2 7.5l3.6 5.2"/></svg>';
  photoMode=createPhotoMode({
    canvas,
    cam,
    params:P,
    getCameraMode:()=>cameraMode,
    setCameraMode:mode=>setCameraMode(mode),
    getSimPaused:()=>simPaused,
    setSimPaused:p=>setSimPaused(p),
    opticalDoF,
    getAstronomyMode:()=>astronomy.mode,
    setAstronomyManual:(elev,az)=>{
      if(astronomy.mode!=='manual')applyAstronomy({mode:'manual'});
      if(Number.isFinite(elev))P.sunElev=elev;
      if(Number.isFinite(az))P.sunAzim=az;
      if(typeof showSunSliders==='function')showSunSliders();
      envFull=true;
    },
    restoreAstronomy:(mode,elev,az)=>{
      if(Number.isFinite(elev))P.sunElev=elev;
      if(Number.isFinite(az))P.sunAzim=az;
      if(typeof showSunSliders==='function')showSunSliders();
      if(astronomy.mode!==mode)applyAstronomy({mode});
      envFull=true;
    },
    closePanels:()=>{
      setPanelOpen(false);setCaptainOpen(false);setBoatOpen(false);setCameraOpen(false);setShareOpen(false);setPerformanceOpen(false);
      try{landfallUI?.close?.();}catch{}
      try{warpUI?.close?.();}catch{}
      try{if(folkCard?.open)folkCard.hide();}catch{}
      try{buildingCard?.hide?.();}catch{}
      try{if(chartDrawer&&!chartDrawer.element?.hidden)chartDrawer.close?.();}catch{}
    },
    requestCanvasPNG:({letterbox=false}={})=>new Promise(resolve=>{
      photoSnapPending={resolve,letterbox:Boolean(letterbox)};
    }),
    groundHeightAt:(x,z)=>{
      const h=terrain?.height?.(x,z);
      return Number.isFinite(h)?h:null;
    },
    resolveCamera:(x,y,z,prevX,prevY,prevZ)=>resolveCameraBuildings(x,y,z,prevX,prevY,prevZ,terrain,0.75),
    discoverAnchors:()=>{
      const pack=window.oceanLand?.pack??null;
      const city=pack?.city??null;
      const region=window.oceanLand?.region??null;
      const heroes=[],housesByKey={},heroSet=new Set([
        'JERONIMOS','TORRE_BELEM','MOSQUE_MINARET','CARAVANSERAI','VENETIAN_PALAZZO',
        'INDO_PORTUGUESE_BASILICA','JAPANESE_MACHIYA_KEEP','GIZA_PYRAMID_KHUFU','GIZA_PYRAMID_KHAFRE','GIZA_PYRAMID_MENKAURE','GIZA_SPHINX','EGYPTIAN_VALLEY_TEMPLE','CHURCH_GREAT','KEEP',
      ]);
      if(city?.typedTypes&&city?.typed){
        for(let i=0;i<city.typedCount;i++){
          const key=cityFamilyOf(city.typedTypes[i]).key;
          const pt=[city.typed[i*5],city.typed[i*5+1],city.typed[i*5+2],city.typed[i*5+3]];
          if(heroSet.has(key)&&heroes.length<24)heroes.push({key,at:pt.slice(0,3),yaw:pt[3]});
          if(!housesByKey[key])housesByKey[key]=pt.slice(0,3);
        }
      }
      const wildlife=[];
      const h=pack?.herds;
      if(h){
        for(let i=0;i+7<h.length&&wildlife.length<32;i+=8){
          const sp=Math.round(h[i+6]);
          if(sp>=10){
            const gy=terrain?.height?.(h[i],h[i+1])??2;
            wildlife.push({species:sp,seedIdx:i/8,center:[h[i],gy,h[i+1]],orbitR:h[i+2]});
          }
        }
      }
      const tfPeople=window.oceanTownsfolk?.people;
      const folkList=Array.isArray(tfPeople)?tfPeople:(typeof tfPeople==='function'?(tfPeople()??[]):[]);
      const folk=Array.isArray(folkList)?folkList.slice(0,16).map(p=>({sex:p.sex,at:[p.x,p.y??2,p.z]})):[];
      const ships=vessels.filter(v=>v?.boat&&!v.dormantEncounter).map(v=>({id:v.id,modelId:v.modelId,colors:v.boat.colors,at:[v.boat.x,v.boat.y??0,v.boat.z],heading:v.boat.heading,length:v.boat.length}));
      return {
        regionId:region?.id??null,
        regionName:region?.name??null,
        portCenter:pack?.port?.center?[pack.port.center.x,terrain?.height?.(pack.port.center.x,pack.port.center.z)??2,pack.port.center.z]:null,
        heroes,
        housesByKey,
        wildlife,
        folk,
        ships,
      };
    },
  });
  photoModeBtn.onclick=()=>photoMode.toggle();
  window.oceanPhotoMode=photoMode;
  window.oceanDirector=photoMode;
  cameraDock.append(photoModeBtn,cleanViewBtn,pauseButton,performanceButton);
  // Keep core play controls crisp and labeled in the top-right dock; fold secondary sandbox/dev tools
  // behind a compact Tools toggle on bare career starts (expanded by default in URL-staged/test scenes).
  {
    const labelCore=(btn,label)=>{
      if(!btn)return;
      btn.classList.add('dock-core-btn');
      if(!btn.querySelector('.dock-label')){
        const sp=document.createElement('span');sp.className='dock-label';sp.textContent=label;
        btn.append(sp);
      }
    };
    const chartBtnEl=cameraDock.querySelector('#chart-button');
    const voyageBtnEl=cameraDock.querySelector('#voyage-button');
    const warpBtnEl=cameraDock.querySelector('#warp-button');
    const landfallBtnEl=cameraDock.querySelector('#landfall-button');
    labelCore(chartBtnEl,'Chart');
    labelCore(captainButton,'Captain');
    labelCore(cameraButton,'View');
    emoteToggleBtn=document.createElement('button');
    emoteToggleBtn.id='emote-toggle';emoteToggleBtn.type='button';emoteToggleBtn.className='icon-button dock-core-btn';
    emoteToggleBtn.title='Captain emotes & dances (G)';
    emoteToggleBtn.setAttribute('aria-label','Captain emotes');
    emoteToggleBtn.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M18 11V6a2 2 0 0 0-4 0v4M14 10V4a2 2 0 0 0-4 0v6M10 10V5a2 2 0 0 0-4 0v9"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-5.9-2.3L3.3 17a2 2 0 0 1 2.8-2.8L7 15"/></svg><span class="dock-label">Emote</span>';
    emoteToggleBtn.onclick=()=>{
      if(!emoteTray?.isOpen?.()&&!captainPanel.hidden)setCaptainOpen(false);
      emoteTray?.toggle?.();
    };
    const toolsToggle=document.createElement('button');
    toolsToggle.id='dock-tools-toggle';toolsToggle.type='button';toolsToggle.className='icon-button dock-core-btn';
    toolsToggle.title='Sandbox, camera & performance tools';
    toolsToggle.setAttribute('aria-label','Tools');
    toolsToggle.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg><span class="dock-label">Tools</span>';
    const toolsGroup=document.createElement('div');toolsGroup.className='dock-tools-group';
    const toolEntries=[
      [landfallBtnEl,'Landfall'],
      [warpBtnEl,'Warp'],
      [seaSettingsButton,'Sea & Sky'],
      [shipSettingsButton,'Ship'],
      [shareButton,'Share Link'],
      [photoModeBtn,'Photo Studio (O)'],
      [cleanViewBtn,'Clean View (U)'],
      [pauseButton,'Pause (P)'],
      [performanceButton,'Perf Stats'],
    ];
    for(const [sec,tip] of toolEntries){
      if(!sec)continue;
      sec.dataset.tip=tip;
      if(!sec.title)sec.title=tip;
      toolsGroup.append(sec);
    }
    const isCompactViewport=isMobile||window.innerWidth<960||(typeof matchMedia==='function'&&matchMedia('(pointer:coarse)').matches);
    const startToolsOpen=!isCareerSession&&!IS_STANDALONE_SCENARIO&&!isCompactViewport;
    const setToolsOpen=(open,skipLayout=false)=>{
      cameraDock.dataset.toolsOpen=open?'1':'0';
      toolsToggle.setAttribute('aria-expanded',String(Boolean(open)));
      if(!skipLayout)layoutControls();
    };
    toolsToggle.onclick=()=>setToolsOpen(cameraDock.dataset.toolsOpen!=='1');
    cameraDock.replaceChildren(...[chartBtnEl,scenariosUI?.button,captainButton,emoteToggleBtn,cameraButton,voyageBtnEl,toolsToggle,toolsGroup].filter(Boolean));
    setToolsOpen(startToolsOpen,true);
    // Floating Photo-Mode Emote shortcut so players can trigger jigs/salutes/waves while composing shots.
    const photoEmoteBtn=document.createElement('button');
    photoEmoteBtn.id='photo-emote-shortcut';photoEmoteBtn.type='button';
    photoEmoteBtn.textContent='Emotes';
    photoEmoteBtn.title='Trigger Captain emotes & dances during Photo Mode';
    photoEmoteBtn.onclick=()=>emoteTray?.toggle?.();
    document.body.append(photoEmoteBtn);
  }
  panel.before(cameraDock);
  addEventListener('keydown',e=>{
    if(e.defaultPrevented||e.key!=='Escape')return;
    keyList.hidden=true;
    document.querySelector('#scene-notice .scene-stay')?.click();
    if(!boatPanel.hidden)collapseBoat.click();
    if(!cameraPanel.hidden)cameraClose.click();
    if(!panel.classList.contains('hidden'))hideSea.click();
    if(!sharePanel.hidden)closeShare.click();
    if(!performancePanel.hidden)performanceClose.click();
    if(warpUI?.isOpen?.())warpUI.close();
    if(emoteTray?.isOpen?.())emoteTray.close();
  });
  // Keep controls in the visible viewport, including browser bars and keyboards.
  function layoutControls(){
    const viewport=window.visualViewport, top=viewport?.offsetTop || 0, height=viewport?.height || innerHeight;
    if(profileDetails?.open && height<420 && innerHeight-height>100)profileDetails.open=false;
    const css=document.documentElement.style;
    css.setProperty('--view-top',top+'px');css.setProperty('--view-height',height+'px');
    css.setProperty('--keyboard-inset',Math.max(0,innerHeight-top-height)+'px');
    const instrumentsBottom=instruments.root.hidden?top+8:instruments.root.getBoundingClientRect().bottom;
    css.setProperty('--instruments-bottom',instrumentsBottom+'px');
    const dockRect=cameraDock.getBoundingClientRect();
    css.setProperty('--controls-bottom',Math.max(dockRect.bottom,instrumentsBottom)+8+'px');
    css.setProperty('--dock-width',Math.ceil(Math.max(dockRect.width,innerWidth-dockRect.left))+'px');
    if(liveChatDock?.active)liveChatDock.layout();
  }
  const controlsObserver=new ResizeObserver(layoutControls);controlsObserver.observe(cameraDock);controlsObserver.observe(instruments.root);
  window.visualViewport?.addEventListener('resize',layoutControls);
  window.visualViewport?.addEventListener('scroll',layoutControls);
  addEventListener('resize',layoutControls);layoutControls();
  if(BROADSIDE_SCENARIO&&qs.get('panel')==='captain'){
    setCaptainOpen(true);
    requestAnimationFrame(()=>gunControls?.element?.scrollIntoView?.({block:'end'}));
  }
  const lookHint=document.createElement('div');lookHint.id='look-hint';
  // Every key, for the view she is in. The ? key shows and hides it; it starts shut.
  const keyList=document.createElement('section');keyList.id='key-list';keyList.hidden=true;keyList.setAttribute('aria-label','Keyboard controls');
  const keysTip=document.createElement('span');keysTip.className='keys-tip';keysTip.textContent=' · ? lists every key';
  const VIEW_KEYS={
    boat:[['Drag  ↑ ↓ ← →','Turn the view'],['W A S D  (or Q E)','Walk the deck (A/D steers underway at helm)'],['X','Centre the rudder'],['V','Deck or crow\u2019s nest'],['Z','Spyglass'],['B','Leave her for the free camera']],
    ship:[['Drag  ↑ ↓ ← →','Orbit the ship'],['Shift-drag','Pan'],['Wheel','Zoom'],['B','Go aboard']],
    ashore:[['Drag  ↑ ↓ ← →','Turn the view'],['W A S D','Walk'],['Shift / Alt','Run / Stroll'],['Space','Jump'],['E  (or Click)','Speak to townsfolk / Inspect building'],['V','3rd-person / 1st-person camera'],['Z','Spyglass'],['B','Return aboard ship']],
    free:[['Drag  ↑ ↓ ← →','Look about'],['W A S D','Fly'],['Space  E','Up'],['Q  C','Down'],['Wheel','Flying speed'],['Hold F','Fire the cannon'],['B','Go aboard']],
  };
  const SAIL_HELP_KEYS=[['[  ]','Alter course a point (with Shift, a degree)'],['K','Keep her so: the helmsman holds this heading'],['T','Tack'],['N','Take celestial sight (Polaris / noon Sun)'],['Y','Hail nearby passing ship']];
  const GLOBAL_HELP_KEYS=[[',  .','Slower, faster time'],['P','Pause'],['O','Photo & Movie Studio (clean stills & 60 FPS video)'],['U','Hide HUD buttons (voice-first immersion)'],['M','Chart'],['L','Warp to place or coordinates'],['H','Sea settings'],['Enter','Answer a hail with its first choice'],['Esc','Close a panel'],['?','This list']];
  const GUN_KEYS=[['F','Ready the battery, then fire it']];
  const REHEARSAL_KEYS=[['Shift+F','Fire at once, skipping the drill'],['G','The other ship fires back']];
  const updateHelp = (flashHint=false) => {
    document.body.classList.toggle('free-cannon',cameraMode==='free'&&!ashore.on);
    const view=boat.enabled?'boat':cameraMode==='ship'?'ship':ashore.on?'ashore':'free';
    const rows=[...VIEW_KEYS[view],...(view!=='free'&&view!=='ashore'&&shipGuns.state.guns.length?GUN_KEYS:[]),...(view!=='free'&&view!=='ashore'&&BROADSIDE_SCENARIO?REHEARSAL_KEYS:[]),...(view==='ashore'?GLOBAL_HELP_KEYS:[...SAIL_HELP_KEYS,...GLOBAL_HELP_KEYS])];
    const headRow=document.createElement('div');headRow.className='key-list-head';
    const heading=document.createElement('h2'),closeKeyBtn=document.createElement('button'),list=document.createElement('dl');
    heading.textContent=view==='boat'?'Keys aboard':view==='ship'?'Keys, ship view':view==='ashore'?'Keys ashore':'Keys, free camera';
    closeKeyBtn.type='button';closeKeyBtn.className='key-list-close';closeKeyBtn.setAttribute('aria-label','Close keyboard controls');closeKeyBtn.textContent='×';
    closeKeyBtn.onclick=()=>{keyList.hidden=true;};
    headRow.append(heading,closeKeyBtn);
    for(const [key,does] of rows){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=key;dd.textContent=does;list.append(dt,dd);}
    keyList.replaceChildren(headRow,list);
    const touchFree = freeCamMobile?.padVisible;
    const isCoarseTouch = isMobile || (typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches);
    const isMooredHint = dockingBoarding?.state?.mooringPhase === 'moored';
    lookHint.textContent = boat.enabled
      ? (isCoarseTouch ? (isMooredHint ? 'Drag to look · Tap Walk the town to explore ashore' : 'Drag to look · Steer with Rudder & Sails below') : 'Drag mouse or ↑↓←→ look · W A S D walk deck (A/D steer underway)')
      : cameraMode === 'ship'
      ? (isCoarseTouch ? 'Drag to orbit · Pinch to zoom' : 'Drag mouse or ↑↓←→ keys to orbit · Scroll zoom · Shift-drag pan')
      : ashore.on
      ? (touchFree ? 'Left stick to move · Run / Jump buttons · Drag or tap Motion to look · Tap someone to speak' : 'Drag mouse or ↑↓←→ look · W A S D move · Shift run · Space jump · Alt stroll · E speak · V 3rd/1st camera')
      : (touchFree ? 'Left stick to fly · ▲/▼ altitude · Drag or tap Motion to look · Pinch speed' : 'Drag mouse or ↑↓←→ keys to look · WASD fly · E/Q up/down · Hold F to fire the cannon');
    if (!isCoarseTouch) lookHint.append(keysTip);
    freeCamMobile?.sync();
    if(flashHint&&lookHint.isConnected){
      document.body.classList.remove('has-looked');
      lookHint.style.animation='none';
      void lookHint.offsetWidth;
      lookHint.style.animation='';
    }
    for(const [mode,button] of cameraButtons) {
      const isPressed = mode === 'crows-nest'
        ? (cameraMode === 'boat' && boat.viewStation === 'crows-nest')
        : mode === 'boat'
        ? (cameraMode === 'boat' && boat.viewStation !== 'crows-nest')
        : mode === cameraMode;
      button.setAttribute('aria-pressed', String(isPressed));
    }
  };
  function setCameraMode(mode) {
    if(mode!=='free'&&ashore.on){folkCard?.hide?.();buildingCard?.hide?.();releaseEngagedNpc({keepLive:true});}
    if(mode!=='free'){ashore.on=false;ashore.jumpQueued=false;ashore.landMotion=null;if(!spyglassActive)cam.fovY=BASE_FOV_Y;updateAshoreHud?.();syncOpeningArc?.();}
    if(mode===cameraMode) return;
    if(mode!=='boat'&&spyglassActive) {
      spyglassPrevCameraMode=null;
      spyglassPrevStation=null;
      setSpyglassActive(false);
    }
    if(boat.enabled) {
      const viewYaw=cam.yaw+boatViewYawOffset();
      boatRotate(boatForward,Math.cos(cam.pitch)*Math.sin(viewYaw),Math.sin(cam.pitch),-Math.cos(cam.pitch)*Math.cos(viewYaw),boat.heading*D2R,boat.pitch,boat.roll);
      cam.yaw=Math.atan2(boatForward[0],-boatForward[2]);
      cam.pitch=Math.asin(Math.max(-1,Math.min(1,boatForward[1])));
    }
    cameraMode=mode; boat.enabled=mode==='boat';
    if(boat.enabled) {cam.yaw=0;cam.pitch=(boat.viewStation==='crows-nest'?-3.5:-5.5)*D2R;boat.eyeSide=boat.sailState?.tack??1;boat.eyeSideVelocity=0;boat.showProw=true;prowToggle.checked=true;}
    if(mode==='ship') {shipOrbit.yaw=boat.heading*D2R+1.0;boat.showProw=true;prowToggle.checked=true;}
    if(document.pointerLockElement) document.exitPointerLock();
    for(const k in keys) keys[k]=false;
    updateHelp(true);
  }
  // What the castle duel borrows of the view and the sky, and the same given back when it stops.
  function saveDuelScene(){
    if(spyglassActive)setSpyglassActive(false);
    for(const k in keys)keys[k]=false;
    return {cameraMode,cam:{...cam},orbit:{...shipOrbit},showProw:boat.showProw,eyeSide:boat.eyeSide,eyeSideVelocity:boat.eyeSideVelocity,
      hasLooked:document.body.classList.contains('has-looked'),skyMode:astronomy.mode,sunElev:P.sunElev,sunAzim:P.sunAzim};
  }
  function restoreDuelScene(saved){
    if(!saved)return;
    setCameraMode(saved.cameraMode);
    Object.assign(cam,saved.cam);Object.assign(shipOrbit,saved.orbit);
    boat.showProw=saved.showProw;prowToggle.checked=saved.showProw;boat.eyeSide=saved.eyeSide;boat.eyeSideVelocity=saved.eyeSideVelocity;
    for(const k in keys)keys[k]=false;
    document.body.classList.toggle('has-looked',saved.hasLooked);
    if(P.sunElev!==saved.sunElev||P.sunAzim!==saved.sunAzim){P.sunElev=saved.sunElev;P.sunAzim=saved.sunAzim;showSunSliders();envFull=true;}
    if(astronomy.mode!==saved.skyMode)applyAstronomy({mode:saved.skyMode});
  }
  freeCamMobile = createFreeCamMobileControls({
    getCamera: () => cam,
    getCameraMode: () => cameraMode,
    isAshore: () => ashore.on,
    isDuelActive: () => castleDuel.active,
    onReturnAboard: () => {
      if (ashore.on) {
        ashore.on = false;
        folkCard?.hide?.();
        buildingCard?.hide?.();
        releaseEngagedNpc?.({ keepLive: true });
      }
      resetDeckWalk(boat);
      resetPlayerDeckPhysics(playerDeckPhys);
      setCameraMode('boat');
      helm?.update?.(performance.now(), true);
      updateAshoreHud?.();
      updatePortCall?.();
      syncOpeningArc?.();
    },
    onLookActivity: () => document.body.classList.add('has-looked'),
    onToast: (msg, sec) => voyageCtl?.showToast?.(msg, sec),
    forceVisible: qs.get('mobileControls') === '1',
  });
  freeCamMobile.onSync(({ gyroEnabled, manualPadEnabled }) => {
    mobilePadToggleBtn.setAttribute('aria-pressed', String(manualPadEnabled));
    gyroPanelToggleBtn.setAttribute('aria-pressed', String(gyroEnabled));
  });
  document.body.append(freeCamMobile.element);
  window.oceanFreeCamMobile = freeCamMobile;
  addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') freeCamMobile.noteTouch(); }, true);
  updateHelp();
  const propulsionRow=document.createElement('label');propulsionRow.textContent='Propulsion';
  const shipChoice=document.createElement('label');shipChoice.textContent='Vessel';
  const shipSelect=document.createElement('select');shipSelect.id='ship-model';shipSelect.setAttribute('aria-label','Vessel');
  for(const model of READY_SHIPS){const option=document.createElement('option');option.value=model.id;option.textContent=model.name;shipSelect.append(option);}
  shipSelect.value=SHIP_ID;shipSelect.onchange=()=>{const url=new URL(location.href);url.searchParams.set('ship',shipSelect.value);for(const key of ['boatLength','boatBeam','boatEye','cam','shipScale','state','orbitDistance','provisionDays','cargoTonnes'])url.searchParams.delete(key);location.assign(url.href);};
  shipChoice.append(shipSelect);boatBody.prepend(shipChoice);
  const scaleChoice=document.createElement('label');scaleChoice.textContent='Archetype scale / rate';
  const scaleSelect=document.createElement('select');scaleSelect.id='ship-scale-preset';scaleSelect.setAttribute('aria-label','Archetype scale / rate');
  for(const preset of ARCHETYPE_SCALE_PRESETS){const opt=document.createElement('option');opt.value=preset.id;opt.textContent=preset.label;scaleSelect.append(opt);}
  const customOpt=document.createElement('option');customOpt.value='custom';customOpt.textContent='Custom dimensions';scaleSelect.append(customOpt);
  scaleChoice.append(scaleSelect);shipChoice.after(scaleChoice);
  const scaleSummaryEl=document.createElement('p');scaleSummaryEl.id='ship-scale-summary';scaleChoice.after(scaleSummaryEl);
  const boatDimensionInputs={};
  const updateScaleSummary=()=>{
    const spec=computeArchetypeScaleSpec(boat);
    scaleSummaryEl.textContent=`${spec.summaryLabel} · ${boat.length.toFixed(1)} m × ${boat.beam.toFixed(1)} m`;
    const matchedPreset=ARCHETYPE_SCALE_PRESETS.find(p=>Math.abs(spec.lengthScale-p.lengthFactor)<0.02&&Math.abs(spec.beamScale-p.beamFactor)<0.03);
    scaleSelect.value=matchedPreset?matchedPreset.id:'custom';
    for(const [i,groupId] of ['fore','main','mizzen'].entries()){
      const sailRow=sailInputs?.[i]?.input?.closest('label');
      // Control groups are not masts: a yacht's "fore" headsails set from her mainmast.
      const {sails,masts}=shipAsset.model.rig;
      if(sailRow)sailRow.hidden=!sails.some(sail=>sail.controlGroup===groupId&&spec.activeMastSet.has(typeof sail.mast==='number'?masts[sail.mast]?.id:sail.mast));
    }
  };
  scaleSelect.onchange=()=>{
    const preset=ARCHETYPE_SCALE_PRESETS.find(p=>p.id===scaleSelect.value);
    if(!preset)return;
    const defL=shipAsset.model.runtime.length,defB=shipAsset.model.runtime.beam;
    boat.length=+(defL*preset.lengthFactor).toFixed(1);
    boat.beam=+(defB*preset.beamFactor).toFixed(1);
    if(boatDimensionInputs.length)boatDimensionInputs.length.value=String(boat.length);
    if(boatDimensionInputs.beam)boatDimensionInputs.beam.value=String(boat.beam);
    boat.revision++;
    shipGuns?.syncScaledGuns?.();
    gunControls?.update?.(true);
    anchor.reset(boat);boat.externalForce=anchor.force;updateAnchorUI();
    updateScaleSummary();
  };
  if(SHIP_ID==='victory'){const spec=document.createElement('p');spec.textContent='1805 reconstruction · 56.69 m gun deck · 15.85 m beam · 104 guns. Twelve visible hands represent a working watch; the loading model accounts for 820 aboard.';boatBody.append(spec);}
  else if(SHIP_ID!=='nina'){
    const model=getShipModel(SHIP_ID),parts=getShipParts(SHIP_ID),spec=document.createElement('p');
    spec.textContent=model.name+' · '+model.runtime.length.toFixed(2)+' m length · '+model.runtime.beam.toFixed(2)+' m beam · '+model.rig.sails.length+' sail surfaces. Authored reconstruction; '+parts.crew.representedCount+' visible hands'+(parts.crew.representedCount!==parts.loading.manifest.crew?' represent '+parts.loading.manifest.crew+' aboard.': ' aboard.');boatBody.append(spec);
  }
  propulsionInput=document.createElement('select');propulsionInput.id='boat-propulsion';
  const rowingModel=Object.hasOwn(ROWING_DESIGNS,SHIP_ID),activeSailGroups=new Set(shipAsset.model.rig.sails.map(s=>s.controlGroup));
  for(const [value,label] of [['sail',rowingModel?(activeSailGroups.size?'Wind and rowing':'Paddling'):'Sailing'],['manual','Set speed']]){
    const option=document.createElement('option');option.value=value;option.textContent=label;propulsionInput.append(option);
  }
  propulsionInput.value=boat.propulsion;propulsionRow.append(propulsionInput);boatBody.append(propulsionRow);
  const boatMotion = document.createElement('p'); boatMotion.id='boat-motion'; boatBody.append(boatMotion);
  sailControls=document.createElement('div');sailControls.id='sail-controls';boatBody.append(sailControls);
  sailInputs=[];
  for(const [i,key] of SAIL_KEYS.entries()){
    const row=document.createElement('label'),name=document.createElement('span');name.textContent=(SHIP_ID==='gipsy-moth-iv'?['Headsails','Mainsail','Mizzen']:SHIP_ID!=='nina'?['Foremast canvas','Mainmast canvas','Mizzen canvas']:['Fore course','Main course','Mizzen sail'])[i];
    row.hidden=!activeSailGroups.has(['fore','main','mizzen'][i]);
    const input=document.createElement('input');Object.assign(input,{type:'range',min:0,max:100,step:5,value:boat[key]*100,id:'boat-'+key});
    input.setAttribute('aria-label',name.textContent);
    const output=document.createElement('output');output.textContent=Math.round(boat[key]*100)+'%';
    input.addEventListener('input',()=>{boat[key]=Number(input.value)/100;});
    row.append(name,input,output);sailControls.append(row);sailInputs.push({input,output});
  }
  const sailStatus=document.createElement('p');sailStatus.id='sail-status';sailControls.append(sailStatus);
  if(rowingModel){
    const row=document.createElement('label'),name=document.createElement('span'),input=document.createElement('input');name.textContent='Stroke rate (per minute)';
    Object.assign(input,{type:'number',min:7.2,max:ROWING_DESIGNS[SHIP_ID].propulsion.maxCadence*60,step:.1,value:boat.rowingCadence*60,id:'boat-rowing-cadence'});input.setAttribute('aria-label',name.textContent);
    input.oninput=()=>{if(input.validity.valid&&input.value!=='')boat.rowingCadence=Number(input.value)/60;};row.append(name,input);boatBody.append(row);
  }
  for (const [key, label, min, max, step] of [
    ['length', 'Length (m)', 3, 100, 0.5], ['beam', 'Beam (m)', 1, 24, 0.1],
    ['heading', 'Heading (°)', 0, 360, 1], ['speed', 'Calm-water speed (kn)', 0, 40, 0.5],
    ['eye', 'Camera height (m)', 1, 15, 0.1],
  ]) {
    const row = document.createElement('label');
    const name = document.createElement('span'); name.textContent = label;
    const input = document.createElement('input');
    Object.assign(input, { type: 'number', min, max, step, value: boat[key], id: 'boat-' + key });
    if(key==='length'||key==='beam')boatDimensionInputs[key]=input;
    input.addEventListener('input', () => {
      if (!input.validity.valid || input.value === '') return;
      boat[key] = Number(input.value);
      if (key === 'length' || key === 'beam' || key === 'heading') {
        boat.revision++;
        if (key === 'length' || key === 'beam') {
          shipGuns?.syncScaledGuns?.();
          gunControls?.update?.(true);
          updateScaleSummary();
        }
        // Explicit hull edits rebuild its anchor attachment. Ordinary wave,
        // weather and sail revisions retain the deployed world-space anchor.
        anchor.reset(boat);boat.externalForce=anchor.force;updateAnchorUI();
      }
    });
    row.append(name, input); boatBody.append(row);
    if(key==='speed')speedRow=row;
  }
  updateScaleSummary();
  const loadingPanel=document.createElement('details');loadingPanel.id='boat-loading';
  const loadingTitle=document.createElement('summary');loadingTitle.textContent='Supplies and cargo';loadingPanel.append(loadingTitle);
  for(const [key,label,max,step] of [['provisionDays','Provisions for '+getShipParts(SHIP_ID).loading.manifest.crew+' (days)',120,5],['cargoTonnes','Additional cargo (t)',100,.5]]){
    const row=document.createElement('label'),name=document.createElement('span'),input=document.createElement('input');name.textContent=label;
    Object.assign(input,{type:'number',min:0,max,step,value:boat[key],id:'boat-'+key});input.setAttribute('aria-label',label);
    input.addEventListener('input',()=>{if(input.validity.valid&&input.value!==''){boat[key]=Number(input.value);boat.revision++;}});
    row.append(name,input);loadingPanel.append(row);
  }
  const loadingStatus=document.createElement('p');loadingStatus.id='boat-loading-status';loadingPanel.append(loadingStatus);boatBody.append(loadingPanel);
  function showPropulsionControls(){
    if(!speedRow||!sailControls||!note)return;
    speedRow.hidden=boat.propulsion==='sail';sailControls.hidden=boat.propulsion!=='sail'||activeSailGroups.size===0;
    note.textContent=boat.propulsion==='sail'
      ? rowingModel?'Choose Rest, Easy or Full effort at the helm. Blades act against the moving water; the steering oar and unequal strokes turn the hull.':getShipParts(SHIP_ID).rig.transferYards?'Sails trim automatically. In irons: wind can push the ship astern. The rudder steers that backward flow; centre it as the sails begin drawing again. Captain → Transfer yards is optional on the bad tack.':SHIP_ID==='gipsy-moth-iv'?'Headsails, main and mizzen trim independently to the apparent wind. The ketch has two physical masts and three sail controls.':'Square yards brace with the apparent wind. Furl, reef or set the three mast groups. Headway and heel follow forces on the actual canvas.'
      : 'Waves change speed and hull motion. Set the calm-water speed above.';
  }
  propulsionInput.addEventListener('change',()=>{boat.propulsion=propulsionInput.value;showPropulsionControls();});
  helm=createHelmControls(boat,value=>{
    const order=value===1?'full':value===0?'furl':'reduced';
    if(value>0&&dockingBoarding?.state?.mooringPhase==='moored'&&dockingBoarding.state.mooringTargetKind!=='ship'){
      dockingBoarding.castOff();
      voyageCtl?.showToast?.('Casting off lines from the quay — making sail.',4);
    }
    if(!crew?.order(boat,order)){boat.propulsion='sail';for(const key of SAIL_KEYS)boat[key]=value;}
    if(voyageCtl?.voyage){
      const vCanvas=value===1?'full':value===0?'furl':'reduced';
      voyageCtl.voyage.canvas=vCanvas;
      const vSel=voyageCtl.hud?.querySelector?.('select');
      if(vSel)vSel.value=vCanvas;
    }
    commandFriendlyFleet(vessels,{type:'crew',id:order},{anchorEnv:anchorEnvironment});
    sceneAudio.order(order,{boat});
    propulsionInput.value=boat.propulsion;
    for(const [i,key] of SAIL_KEYS.entries()){
      sailInputs[i].input.value=boat[key]*100;
      sailInputs[i].output.textContent=Math.round(boat[key]*100)+'%';
    }
    showPropulsionControls();updateCrewUI();
    syncBrowserUrlState(performance.now(),true);
  },()=>{propulsionInput.value=boat.propulsion;showPropulsionControls();},{
    gunnery:shipGuns,
    anchor,
    broadside:BROADSIDE_SCENARIO,
    broadsideSide:BROADSIDE_SIDE,
    getVessels:()=>vessels,
    getPortGunnery:()=>portGunnery,
    getDockingBoarding:()=>dockingBoarding,
    onGunneryChange:()=>gunControls?.update?.(),
    onDockToggle:()=>{
      const phase=dockingBoarding.state.mooringPhase;
      if(phase==='moored'||phase==='grappled'||phase==='making-fast'||phase==='throwing-lines'){
        dockingBoarding.castOff();
      }else{
        const thrown=dockingBoarding.throwLines();
        if(!thrown.ok)voyageCtl?.showToast?.(thrown.reason,5);
      }
      updateCrewUI();
    },
    onBoardVessel:()=>{
      const encV=getEncounterVessel();
      if(encV&&(!followerEnabled||!encV.boat?.showProw)){
        encV.dormantEncounter=false;
        followerEnabled=true;
        boat.followingShip=true;
        encV.boat.showProw=true;
        encV.faction=encV.faction||'enemy';
        encV.boat.faction=encV.faction;
        encV.boat.colors=encV.faction==='enemy'?'jolly-roger':'castile';
      }
      if(encV){
        const d=Math.round(Math.hypot((encV.boat.x??0)-boat.x,(encV.boat.z??0)-boat.z));
        if(encV.boat.damage?.surrendered&&d<=240&&typeof openPrizeTakenDisposition==='function'){
          openPrizeTakenDisposition(encV,{scuttleHullRepair:0.25,cargoTonnes:10});
        }else{
          dockingBoarding.boardVessel(encV);
        }
      }
      updateCrewUI();
    },
    onAnchorToggle:()=>{
      if(anchor.active){
        pendingWildAnchorDrop=false;
        if(anchor.weigh()){commandFriendlyFleet(vessels,{type:'crew',id:'weigh-anchor'},{anchorEnv:anchorEnvironment});sceneAudio.order('weigh-anchor',{boat});updateAnchorUI();}
      }else if(anchor.drop(boat,anchorEnvironment)){
        pendingWildAnchorDrop=false;
        commandFriendlyFleet(vessels,{type:'crew',id:'drop-anchor'},{anchorEnv:anchorEnvironment});sceneAudio.order('drop-anchor',{boat});updateAnchorUI();
      }else if(Number.isFinite(anchor.eligibility?.depth)&&anchor.eligibility.depth>=2.5&&anchor.eligibility.depth<40){
        for(const k of SAIL_KEYS)boat[k]=0;
        crew?.order?.(boat,'furl');
        voyageCtl?.manualSteering?.(true);
        pendingWildAnchorDrop=true;
        voyageCtl?.showToast?.('⚓ Furling canvas & checking headway to let go anchor…',5);
        updateAnchorUI();
      }
    },
    getCameraMode:()=>cameraMode,
    getShipOrbit:()=>shipOrbit,
    getSpyglassActive:()=>spyglassActive,
    onToggleSpyglass:()=>setSpyglassActive(!spyglassActive),
    onToggleView:()=>{
      shipOrbit.fleet=false;shipOrbit.wildlife=false;
      if(cameraMode==='boat'&&boat.viewStation!=='crows-nest'){
        setBoatViewStation(boat,'crows-nest');
        boatEyePosition(eyePosition,boat);
        cam.x=eyePosition[0];cam.y=eyePosition[1];cam.z=eyePosition[2];
        cam.yaw=0;cam.pitch=-3.5*D2R;
        updateHelp();
      }else if(cameraMode==='boat'){
        if(spyglassActive){
          spyglassPrevCameraMode=null;
          spyglassPrevStation=null;
          setSpyglassActive(false);
        }
        setBoatViewStation(boat,'deck');
        setCameraMode('ship');
      }else if(cameraMode==='ship'){
        setCameraMode('free');
      }else{
        if(spyglassActive){
          spyglassPrevCameraMode=null;
          spyglassPrevStation=null;
          setSpyglassActive(false);
        }
        setBoatViewStation(boat,'deck');
        setCameraMode('boat');
      }
    },
    onResetView:()=>{
      if(cameraMode==='boat'){
        setBoatViewStation(boat,'deck');
        resetDeckWalk(boat);
        resetPlayerDeckPhysics(playerDeckPhys);
        cam.yaw=0;cam.pitch=-5.5*D2R;
      }else{
        shipOrbit.panX=shipOrbit.panY=shipOrbit.panZ=0;
      }
    },
  },()=>voyageCtl?.manualSteering(true));
  // Wind-safe Bear auto-helm + Quarters auto-collapse + Wild-coast anchor surfacing.
  {
    let wasBattleQuartersOpen=false;
    syncBattleQuartersUi=()=>{
      const qOpen=Boolean(document.querySelector('#helm-controls .helm-battle-deck:not([hidden])')||voyageCtl?.isBattleActive?.());
      document.body.classList.toggle('battle-quarters-open',qOpen);
      if(qOpen&&!wasBattleQuartersOpen){
        if(!captainPanel.hidden)setCaptainOpen(false);
        emoteTray?.close?.();
      }
      wasBattleQuartersOpen=qOpen;
    };
    const quartersToggleEl=document.getElementById('helm-quarters-toggle');
    if(quartersToggleEl)quartersToggleEl.addEventListener('click',()=>requestAnimationFrame(()=>syncBattleQuartersUi?.()));
    const steerBearEl=document.getElementById('helm-steer-bear');
    if(steerBearEl){
      steerBearEl.title='Steer a wind-safe broadside reach (never luffs into irons) and range guns on the enemy';
      steerBearEl.onclick=()=>{
        const encV=getEncounterVessel();
        const targetBoat=encV&&!encV.dormantEncounter&&encV.boat?.showProw?encV.boat:null;
        if(!targetBoat){
          combatHud?.pushFeedback?.('No hostile vessel in range to bear upon.', 'info', performance.now());
          return;
        }
        const sol=computeWindSafeBroadsideHeading({
          playerBoat:boat,
          targetBoat,
          windDirDeg:P.windDir,
          preferredSide:shipGuns.selectedSide,
        });
        if(!sol)return;
        boat.rudderTarget=sol.rudderDeg;
        voyageCtl?.manualSteering?.(true);
        shipGuns.setAutoRange?.(true);
        shipGuns.prepare(sol.side);
        shipGuns.trainOnTarget?.(sol.side);
        combatHud?.pushFeedback?.(
          `🧭 Bearing ${sol.side} battery — heading ${sol.headingDeg}° (${sol.angleOffWindDeg}° off wind${sol.inIronsAvoided?', irons avoided':''})`,
          'info',
          performance.now(),
        );
        gunControls?.update?.();
        helm?.update?.(performance.now(),true);
      };
    }
    syncWildAnchorButton=(stepDt=0)=>{
      const anchorBtnEl=document.getElementById('helm-anchor-btn');
      if(!anchorBtnEl||!anchor?.installed)return;
      const depthM=anchor.eligibility?.depth;
      const inShallow=!ashore.on&&dockingBoarding.state.mooringPhase!=='moored'&&Number.isFinite(depthM)&&depthM>=2.5&&depthM<40;
      if(pendingWildAnchorDrop){
        const playerRaisedSails=SAIL_KEYS.some(k=>(boat[k]??0)>0.05);
        if(anchor.active||playerRaisedSails||!inShallow){
          pendingWildAnchorDrop=false;
        }else{
          // Actively douse canvas & back/check headway so wild-coast Furl & Drop completes in ~2.5-3.5 s
          // instead of stalling 15+ s waiting on sheet walkers or bare-hull coasting.
          const d=Math.max(0,Math.min(0.1,Number.isFinite(stepDt)?stepDt:0));
          for(const k of SAIL_KEYS)boat[k]=0;
          let avgSet=0;
          if(boat.sailState?.set&&boat.sailState.set.length){
            for(let i=0;i<boat.sailState.set.length;i++){
              boat.sailState.set[i]=Math.max(0,boat.sailState.set[i]-d*0.85);
              avgSet+=boat.sailState.set[i];
            }
            avgSet/=boat.sailState.set.length;
          }
          if(avgSet<0.35&&d>0){
            const brake=Math.exp(-d*1.35);
            boat.surgeVelocity=(boat.surgeVelocity??0)*brake;
            boat.leewayVelocity=(boat.leewayVelocity??0)*brake;
          }
          const spdKts=Math.hypot(boat.surgeVelocity??0,boat.leewayVelocity??0)/KNOT_TO_MPS;
          if((anchor.eligibility?.allowed||spdKts<=1.45)&&anchor.drop(boat,anchorEnvironment)){
            pendingWildAnchorDrop=false;
            commandFriendlyFleet(vessels,{type:'crew',id:'drop-anchor'},{anchorEnv:anchorEnvironment});
            sceneAudio.order('drop-anchor',{boat});
            updateAnchorUI();
            updatePortCallRef?.();
            helm?.update?.(performance.now(),true);
            voyageCtl?.showToast?.(`⚓ Anchored in ${Math.round(depthM)} m — ready to send boats ashore!`,6);
          }
        }
      }
      if(!anchor.active&&!anchor.eligibility?.allowed&&inShallow){
        const fm=anchor.eligibility?.depthFathoms??(depthM/1.8288);
        const fmTxt=Number.isFinite(fm)?` ${Math.round(fm)}fm`:'';
        anchorBtnEl.hidden=false;
        anchorBtnEl.disabled=false;
        anchorBtnEl.textContent=pendingWildAnchorDrop?`⚓ Furling…${fmTxt}`:`⚓ Furl & Drop${fmTxt}`;
        anchorBtnEl.title=pendingWildAnchorDrop
          ?'Furling canvas & checking headway — anchor will drop in moments'
          :`${depthM.toFixed(0)} m depth (${fm.toFixed(1)} fm) — click to furl sails & drop anchor`;
      }
    };
  }
  combatHud=createCombatHudController(document.body,{
    onToggleCombatView:()=>{
      const encV=getEncounterVessel();
      if(cameraMode==='ship'){
        setBoatViewStation(boat,'deck');
        setCameraMode('boat');
        if(encV?.boat){
          const dx=(encV.boat.x??0)-(boat.x??0),dz=(encV.boat.z??0)-(boat.z??0);
          if(Math.hypot(dx,dz)>2){
            cam.yaw=Math.atan2(dx,-dz)-(boat.heading||0)*D2R-boatViewYawOffset();
          }
        }
      }else{
        setCameraMode('ship');
        const orb=computeCombatBroadsideOrbit({playerBoat:boat,targetBoat:encV?.boat,fallbackSide:shipGuns.selectedSide||BROADSIDE_SIDE,aspect:(innerWidth>0&&innerHeight>0)?innerWidth/innerHeight:1.6});
        if(orb){
          shipOrbit.fleet=false;shipOrbit.wildlife=false;
          shipOrbit.yaw=orb.yaw;shipOrbit.elevation=orb.elevation;shipOrbit.distance=orb.distance;
          shipOrbit.panX=shipOrbit.panY=shipOrbit.panZ=0;
        }
      }
      helm?.update?.(performance.now(),true);
    },
    onToggleAutoRange:()=>{
      const next=!(shipGuns.autoRange!==false);
      shipGuns.setAutoRange?.(next);
      if(next&&shipGuns.selectedSide)shipGuns.trainOnTarget?.(shipGuns.selectedSide);
      gunControls?.update?.();
      helm?.update?.(performance.now(),true);
    },
    onBoardTarget:()=>{
      const encV=getEncounterVessel();
      if(!encV||encV.dormantEncounter||!encV.boat?.showProw)return;
      const d=Math.round(Math.hypot((encV.boat.x??0)-boat.x,(encV.boat.z??0)-boat.z));
      if(encV.boat.damage?.surrendered&&d<=240&&typeof openPrizeTakenDisposition==='function'){
        openPrizeTakenDisposition(encV,{scuttleHullRepair:0.25,cargoTonnes:10});
        return;
      }
      if(d>38){
        combatHud?.pushFeedback?.(encV.boat.damage?.surrendered?`Close within 240 m to send a boat & claim prize — currently ${d} m`:`Close within 35 m to grapple & board — currently ${d} m`,'info',performance.now());
        return;
      }
      dockingBoarding.boardVessel(encV);
      updateCrewUI();
      helm?.update?.(performance.now(),true);
    },
  });
  const helmReadout=document.createElement('p'); helmReadout.id='helm-readout'; boatBody.append(helmReadout);
  const centerView = document.createElement('button'); centerView.textContent = 'Look ahead';
  centerView.onclick = () => { resetDeckWalk(boat); resetPlayerDeckPhysics(playerDeckPhys); setCameraMode('boat'); cam.yaw = 0; cam.pitch = -5.5 * D2R; setCameraOpen(false); };
  cameraBody.append(centerView);
  const boatStatus = document.createElement('p'); boatStatus.setAttribute('aria-live', 'off'); boatBody.append(boatStatus);
  note = document.createElement('p'); boatBody.append(note);showPropulsionControls();
  if(LAND_STAGE)Object.assign(P,LANDFALL_WEATHER[LAND_WEATHER],coastalSeaForRegion(terrain?.region,LAND_STAGE));
  const presetParam=(qs.get('preset')||(!LAND_STAGE?qs.get('weather'):'')||'').toLowerCase();
  if(presetParam==='thunderstorm'||presetParam==='storm')Object.assign(P,STORM_WEATHER);
  else if(presetParam==='warm-front'||presetParam==='warm')Object.assign(P,WARM_FRONT_WEATHER);
  else if(presetParam==='squall'||presetParam==='cold-front'||presetParam==='squall-line')Object.assign(P,SQUALL_FRONT_WEATHER);
  else if(presetParam==='rainbow-sunset'||presetParam==='rainbow'){
    Object.assign(P,RAINBOW_SUNSET_WEATHER);
    if(!qs.has('sunElev'))P.sunElev=1.8;
  }else if(!LAND_STAGE&&qs.has('weather')&&Object.hasOwn(LANDFALL_WEATHER,qs.get('weather'))){
    Object.assign(P,LANDFALL_WEATHER[qs.get('weather')]);
  }
  const frontParam=(qs.get('front')||'').toLowerCase();
  if(frontParam==='warm')P.frontKind=1;
  else if(frontParam==='cold'||frontParam==='squall')P.frontKind=2;
  else if(frontParam==='clearing'||frontParam==='rainbow')P.frontKind=3;
  else if(frontParam==='none')P.frontKind=0;
  for (const k of Object.keys(P)) if (qs.has(k) && Number.isFinite(Number(qs.get(k)))) P[k] = Number(qs.get(k));
  if(qs.has('rainbow')&&Number.isFinite(Number(qs.get('rainbow'))))P.rainbowGain=Math.max(0,Math.min(2,Number(qs.get('rainbow'))));
  if(qs.has('clouds')&&Number(qs.get('clouds'))===0&&!qs.has('cirrus')&&!qs.has('altocumulus')&&!qs.has('front')&&!qs.has('frontKind')&&!presetParam){
    P.cirrus=0;P.altocumulus=0;P.frontKind=0;P.frontStrength=0;P.stormDist=0;
  }
  if (qs.has('neural') && Number.isFinite(Number(qs.get('neural')))) P.neuralLight = Math.max(0, Math.min(1.5, Number(qs.get('neural'))));
  if (qs.has('neuralPbr') && Number.isFinite(Number(qs.get('neuralPbr')))) P.neuralPbr = Math.max(0, Math.min(1.5, Number(qs.get('neuralPbr'))));
  if (P.neuralPbr > 0.001) neuralPbrSavedStrength = P.neuralPbr;
  syncNeuralPbrButton();
  if(LAND_STAGE&&terrain?.region&&terrain.region.id!=='saba'&&Number(qs.get('swellDir'))===22&&Number(qs.get('windDir'))===118){
    const naturalSea=coastalSeaForRegion(terrain.region,LAND_STAGE);
    P.swellDir=naturalSea.swellDir;P.windDir=naturalSea.windDir;
  }
  // Old signed-azimuth links retain their direction on the full-circle controls.
  for(const key of ['windDir','swellDir','sunAzim'])if(P[key]<0||P[key]>360)P[key]=((P[key]%360)+360)%360;
  P.sunElev=Math.max(-90,Math.min(90,P.sunElev));
  // Sailing starts under way, so bring her up to speed in the sea this scene actually
  // has: the stage preset and URL values above, never the defaults they replaced.
  if(!BROADSIDE_SCENARIO&&boat.propulsion==='sail'&&LAND_STAGE!=='dock'&&!boat.damage?.sunk&&!['heave-to','hove'].includes(qs.get('canvas'))){
    const totalCanvas=(boat.sailFore??0)+(boat.sailMain??0)+(boat.sailMizzen??0);
    if(totalCanvas>0.15&&P.windSpeed>0.5&&(!qs.has('boatSpeed')||Number(qs.get('boatSpeed'))>0)){
      const savedR=boat.roll,savedP=boat.pitch;
      for(let w=0;w<24;w++)stepBoatSurge(boat,0,1.0,P.windSpeed,P.windDir*D2R);
      // Head to wind she starts stopped in irons, not already adrift astern.
      boat.surgeVelocity=Math.max(0,boat.surgeVelocity);
      boat.roll=savedR;boat.pitch=savedP;boat.rollVelocity=0;boat.pitchVelocity=0;
      boat.leewayVelocity=0;boat.leewayDistance=0;
    }
    if(Number.isFinite(urlGameState?.pos?.speed)&&urlGameState.pos.speed*KNOT_TO_MPS>(boat.surgeVelocity??0)){
      boat.surgeVelocity=urlGameState.pos.speed*KNOT_TO_MPS;
    }
  }
  const seaTitle = document.createElement('strong'); seaTitle.textContent = 'Sea settings';
  seaTitle.id='sea-title';panel.setAttribute('aria-labelledby','sea-title');
  const seaHeader=document.createElement('div');seaHeader.className='panel-header';
  const hideSea=controlIcon(document.createElement('button'),'close','Hide sea settings');
  hideSea.onclick=()=>{setPanelOpen(false);seaSettingsButton.focus();};seaHeader.append(seaTitle,hideSea);
  const econSimDetails=document.getElementById('econ-sim-controls');
  const seaBody=document.createElement('div');seaBody.className='panel-body';panel.append(seaHeader,seaBody);
  if(econSimDetails){
    seaBody.append(econSimDetails);
    if(qs.get('econ')==='1')econSimDetails.open=true;
  }
  const astronomyControls=document.createElement('details');astronomyControls.id='astronomy-controls';astronomyControls.open=true;
  const astronomySummary=document.createElement('summary');astronomySummary.textContent='Sun, Moon & sky time';astronomyControls.append(astronomySummary);
  const skyMode=document.createElement('select');skyMode.id='sky-mode';skyMode.innerHTML='<option value="manual">Manual Sun</option><option value="astronomy">Astronomical sky</option>';skyMode.value=astronomy.mode;
  const skyDate=document.createElement('input');skyDate.id='astronomy-date';skyDate.type='datetime-local';skyDate.step='1';skyDate.value=astronomy.state.date.slice(0,19);
  const astroInputs={};
  const MONTH_NAMES=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const MONTH_DAYS=[31,28,31,30,31,30,31,31,30,31,30,31];
  function formatTimeOfDay(hours){
    const totalMin=((Math.round(hours*60)%1440)+1440)%1440;
    return `${String(Math.floor(totalMin/60)).padStart(2,'0')}:${String(totalMin%60).padStart(2,'0')}`;
  }
  function formatDayOfYear(doy){
    let rem=Math.max(1,Math.min(365,Math.round(doy)));
    for(let m=0;m<12;m++){
      if(rem<=MONTH_DAYS[m]||m===11)return `${MONTH_NAMES[m]} ${rem}`;
      rem-=MONTH_DAYS[m];
    }
    return 'Dec 31';
  }
  function getLocalAstroDecomp(){
    const utcMs=astronomy.epochMs+astronomy.elapsedSeconds*1000;
    const lon=Number(astronomy.state?.observer?.longitude??astronomy.anchor.longitude)||0;
    const tzMs=(lon/15)*3600000;
    const localDate=new Date(utcMs+tzMs);
    const year=localDate.getUTCFullYear();
    const startOfYearMs=Date.UTC(year,0,1,0,0,0);
    const dayOfYear=Math.max(1,Math.min(365,Math.floor((localDate.getTime()-startOfYearMs)/86400000)+1));
    const hours=localDate.getUTCHours()+localDate.getUTCMinutes()/60+localDate.getUTCSeconds()/3600;
    return {year,dayOfYear,hours,tzMs};
  }
  function buildUtcIsoFromLocal(year,dayOfYear,hours,tzMs){
    const localMs=Date.UTC(year,0,1,0,0,0)+(Math.max(1,Math.min(365,Math.round(dayOfYear)))-1)*86400000+Math.round(hours*3600000);
    return new Date(localMs-tzMs).toISOString();
  }
  const initDecomp=getLocalAstroDecomp();
  const timeOfDayRow=document.createElement('label');timeOfDayRow.className='astronomy-slider-row';
  const timeOfDaySpan=document.createElement('span');timeOfDaySpan.textContent='Time of day (local)';
  const timeOfDayInput=document.createElement('input');Object.assign(timeOfDayInput,{type:'range',min:0,max:24,step:0.05,value:initDecomp.hours.toFixed(2),id:'astronomy-time-of-day'});timeOfDayInput.setAttribute('aria-label','Time of day (local)');
  const timeOfDayOut=document.createElement('output');timeOfDayOut.textContent=formatTimeOfDay(initDecomp.hours);
  timeOfDayRow.append(timeOfDaySpan,timeOfDayInput,timeOfDayOut);
  const dayOfYearRow=document.createElement('label');dayOfYearRow.className='astronomy-slider-row';
  const dayOfYearSpan=document.createElement('span');dayOfYearSpan.textContent='Time of year';
  const dayOfYearInput=document.createElement('input');Object.assign(dayOfYearInput,{type:'range',min:1,max:365,step:1,value:String(initDecomp.dayOfYear),id:'astronomy-day-of-year'});dayOfYearInput.setAttribute('aria-label','Time of year');
  const dayOfYearOut=document.createElement('output');dayOfYearOut.textContent=formatDayOfYear(initDecomp.dayOfYear);
  dayOfYearRow.append(dayOfYearSpan,dayOfYearInput,dayOfYearOut);
  const sunSliderAnchor=document.createElement('div');
  astronomyControls.append(timeOfDayRow,dayOfYearRow,sunSliderAnchor);
  function astroControl(text,element){const label=document.createElement('label');label.textContent=text;if(element===skyDate)label.className='astronomy-date-control';label.append(element);astronomyControls.append(label);}
  astroControl('Sky mode',skyMode);astroControl('Date / time (UT-like, proleptic Gregorian)',skyDate);
  for(const [key,label,min,max,value] of [['latitude','Latitude (north +)',-90,90,astronomy.anchor.latitude],['longitude','Longitude (east +)',-180,180,astronomy.anchor.longitude],['rate','Sky clock rate',0,3600,astronomy.rate]]){const input=document.createElement('input');input.type='number';input.min=min;input.max=max;input.step=key==='rate'?'1':'.001';input.value=key==='rate'?value:(Number.isFinite(Number(value))?Number(value).toFixed(4):value);input.id='astronomy-'+key;astroInputs[key]=input;astroControl(label,input);}
  for(const [key,label] of [['stars','Stars'],['constellations','Constellation guide lines']]){const input=document.createElement('input');input.type='checkbox';input.checked=astronomy[key];input.id='astronomy-'+key;astroInputs[key]=input;astroControl(label,input);}
  const astroStatus=document.createElement('p');astroStatus.id='astronomy-status';astronomyControls.append(astroStatus);
  const tideBox=document.createElement('div');tideBox.id='tide-table-box';
  tideBox.innerHTML=`<div class="tide-head"><span class="tide-station" id="tide-station"></span><span class="tide-regime" id="tide-regime"></span></div>
    <div class="tide-live"><span class="tide-height" id="tide-height"></span><span class="tide-rate" id="tide-rate"></span></div>
    <svg class="tide-svg" id="tide-svg" viewBox="0 0 240 64" preserveAspectRatio="none" aria-label="24-hour harmonic tide curve"></svg>
    <div class="tide-events" id="tide-events"></div>
    <div class="tide-mode-bar" role="group" aria-label="Tide override">
      <button type="button" data-tide="auto">Auto</button>
      <button type="button" data-tide="low">Low</button>
      <button type="button" data-tide="mid">Mid</button>
      <button type="button" data-tide="high">High</button>
    </div>`;
  astronomyControls.append(tideBox);
  const tideStationEl=tideBox.querySelector('#tide-station');
  const tideRegimeEl=tideBox.querySelector('#tide-regime');
  const tideHeightEl=tideBox.querySelector('#tide-height');
  const tideRateEl=tideBox.querySelector('#tide-rate');
  const tideSvgEl=tideBox.querySelector('#tide-svg');
  const tideEventsEl=tideBox.querySelector('#tide-events');
  const tideModeButtons=Array.from(tideBox.querySelectorAll('button[data-tide]'));
  let lastTideUiKey='';
  let cachedTideTable=null;
  function getActiveTideGeo(){
    const lat=Number.isFinite(terrain?.region?.lat)?terrain.region.lat:(Number(astronomy.state?.observer?.latitude??astronomy.anchor.latitude)||0);
    const lon=Number.isFinite(terrain?.region?.lon)?terrain.region.lon:(Number(astronomy.state?.observer?.longitude??astronomy.anchor.longitude)||0);
    const ms=typeof gameDateMs==='function'?gameDateMs():Date.parse(astronomy.state?.date);
    return {lat,lon,dateMs:Number.isFinite(ms)?ms:Date.now()};
  }
  function formatTideLocalTime(ms,lon){
    const local=new Date(ms+(lon/15)*3600000);
    return `${String(local.getUTCHours()).padStart(2,'0')}:${String(local.getUTCMinutes()).padStart(2,'0')}`;
  }
  function renderTideTableUI(geo){
    if(!tideSvgEl)return;
    const key=`${geo.lat.toFixed(2)},${geo.lon.toFixed(2)},${Math.floor(geo.dateMs/120000)},${String(tideOverride)}`;
    if(key===lastTideUiKey)return;
    lastTideUiKey=key;
    const startMs=geo.dateMs-6*3600000;
    const table=computeTideTable(geo.lat,geo.lon,geo.dateMs,24);
    cachedTideTable=table;
    const regName=liveTide.regime==='semidiurnal'?'Semidiurnal':liveTide.regime==='diurnal'?'Diurnal':liveTide.regime==='microtidal'?'Microtidal':'Mixed';
    const phaseName=liveTide.springNeap==='spring'?'Spring':liveTide.springNeap==='neap'?'Neap':'Moderate';
    if(tideStationEl)tideStationEl.textContent=liveTide.stationName;
    if(tideRegimeEl)tideRegimeEl.textContent=`${regName} · ${phaseName} (${liveTide.springRangeM.toFixed(1)} m)`;
    const signH=liveTide.heightM>=0?'+':'';
    const arrowT=liveTide.state==='rising'?'▲':liveTide.state==='falling'?'▼':liveTide.state==='high-slack'?'▲':liveTide.state==='low-slack'?'▼':'●';
    const stateLabel=liveTide.state==='rising'?'Flood':liveTide.state==='falling'?'Ebb':liveTide.state==='high-slack'?'High':liveTide.state==='low-slack'?'Low':'Slack';
    if(tideHeightEl)tideHeightEl.textContent=`${signH}${liveTide.heightM.toFixed(2)} m ${arrowT} ${stateLabel}`;
    const signR=liveTide.rateMph>=0?'+':'';
    const activeMode=tideOverride?.mode??'auto';
    if(tideRateEl)tideRateEl.textContent=!tideOverride?`${signR}${liveTide.rateMph.toFixed(2)} m/h`:`Manual: ${activeMode.toUpperCase()}`;
    const spanMax=Math.max(0.5,liveTide.highWaterM*1.18,Math.abs(liveTide.lowWaterM)*1.18,Math.abs(liveTide.heightM)*1.12);
    const W=240,H=64,padY=7;
    const mapY=h=>H*0.5-(h/spanMax)*(H*0.5-padY);
    const mapX=ms=>((ms-startMs)/(24*3600000))*W;
    const pts=table.curve.map(pt=>`${mapX(pt.timeMs).toFixed(1)},${mapY(pt.heightM).toFixed(1)}`).join(' ');
    const areaPts=`0,${H} ${pts} ${W},${H}`;
    const nowX=mapX(geo.dateMs).toFixed(1);
    const nowY=mapY(liveTide.heightM).toFixed(1);
    const zeroY=mapY(0).toFixed(1);
    const dots=table.events.map(ev=>`<circle cx="${mapX(ev.timeMs).toFixed(1)}" cy="${mapY(ev.heightM).toFixed(1)}" r="2.6" fill="${ev.type==='HW'?'#9fe4f0':'#e6c48a'}"/>`).join('');
    tideSvgEl.innerHTML=`<line x1="0" y1="${zeroY}" x2="${W}" y2="${zeroY}" stroke="#ffffff33" stroke-dasharray="3,3" stroke-width="1"/>
      <polygon points="${areaPts}" fill="rgba(78,184,210,0.22)"/>
      <polyline points="${pts}" fill="none" stroke="#8fd8e8" stroke-width="1.8" stroke-linejoin="round"/>
      ${dots}
      <line x1="${nowX}" y1="2" x2="${nowX}" y2="${H-2}" stroke="#f6d48d" stroke-width="1.2" stroke-opacity="0.75"/>
      <circle cx="${nowX}" cy="${nowY}" r="3.6" fill="#f6d48d" stroke="#13222b" stroke-width="1.2"/>
      <text x="4" y="10" fill="#9fb5c2" font-size="8.5">+${spanMax.toFixed(1)}m</text>
      <text x="4" y="${H-3}" fill="#9fb5c2" font-size="8.5">-${spanMax.toFixed(1)}m</text>`;
    const upcoming=table.events.filter(ev=>ev.timeMs>=geo.dateMs-15*60000).slice(0,4);
    const shown=upcoming.length?upcoming:table.events.slice(0,4);
    if(tideEventsEl){
      tideEventsEl.innerHTML=shown.map(ev=>{
        const sgn=ev.heightM>=0?'+':'';
        return `<span class="${ev.type==='HW'?'tide-hw':'tide-lw'}">${ev.type} ${formatTideLocalTime(ev.timeMs,geo.lon)} (${sgn}${ev.heightM.toFixed(2)}m)</span>`;
      }).join('');
    }
    for(const btn of tideModeButtons){
      btn.setAttribute('aria-pressed',String(btn.dataset.tide===activeMode));
    }
  }
  function refreshTideState(forceUi=false){
    const geo=getActiveTideGeo();
    const prevY=liveTide?.heightM??0;
    liveTide=evaluateTide(geo.lat,geo.lon,geo.dateMs,{override:tideOverride});
    if(terrain)terrain.tideY=liveTide.heightM;
    boat.tide=liveTide;
    if(terrain?.height){
      const bedH=terrain.height(boat.x,boat.z);
      boat.liveDepthM=Number.isFinite(bedH)?(liveTide.heightM-bedH):undefined;
    }else{
      boat.liveDepthM=undefined;
    }
    const deltaY=liveTide.heightM-prevY;
    if(Math.abs(deltaY)>0.35){
      waterH=liveTide.heightM;
      for(const v of vessels){
        const b=v?.boat;
        if(b&&!b.damage?.settledWreck){
          if(Number.isFinite(b.target?.heave))b.target.heave+=deltaY;
          if(Number.isFinite(b.heave))b.heave+=deltaY;
        }
      }
      envFull=true;
    }
    if(forceUi)lastTideUiKey='';
    renderTideTableUI(geo);
  }
  for(const btn of tideModeButtons){
    btn.onclick=()=>{
      tideOverride=parseTideOverride(btn.dataset.tide);
      refreshTideState(true);
    };
  }
  window.oceanTides={
    get current(){return liveTide;},
    get override(){return tideOverride;},
    setOverride(value){tideOverride=parseTideOverride(value);refreshTideState(true);return liveTide;},
    table(hours=24){const g=getActiveTideGeo();return computeTideTable(g.lat,g.lon,g.dateMs,{hours});},
  };
  refreshTideState(true);
  const skyHelp=document.createElement('p');skyHelp.textContent='Use Time of day & Time of year for astronomical Sun, Moon & stars at this latitude/longitude, or Sun elevation & azimuth for direct manual angles.';astronomyControls.append(skyHelp);
  const landfallMirrorSliders={};
  function showSunSliders(){
    for(const k of ['sunElev','sunAzim']){
      const s=seaSliders?.get(k);
      if(s){s.input.value=String(P[k]);s.output.textContent=String(P[k]);}
      const m=landfallMirrorSliders[k];
      if(m){m.input.value=String(P[k]);m.output.textContent=String(P[k]);}
    }
  }
  // The Sun set by hand, as its two sliders set it: the sky leaves the almanac for manual angles.
  function setManualSun(elevation,azimuth){
    if(astronomy.mode!=='manual')applyAstronomy({mode:'manual'});
    P.sunElev=elevation;P.sunAzim=azimuth;showSunSliders();envFull=true;
  }
  function syncAstronomySliders(syncSunAngles=false){
    skyMode.value=astronomy.mode;
    if(astronomy.state?.date)skyDate.value=astronomy.state.date.slice(0,19);
    const dec=getLocalAstroDecomp();
    timeOfDayInput.value=dec.hours.toFixed(2);
    timeOfDayOut.textContent=formatTimeOfDay(dec.hours);
    dayOfYearInput.value=String(dec.dayOfYear);
    dayOfYearOut.textContent=formatDayOfYear(dec.dayOfYear);
    if(landfallMirrorSliders.timeOfDay){
      landfallMirrorSliders.timeOfDay.input.value=timeOfDayInput.value;
      landfallMirrorSliders.timeOfDay.output.textContent=timeOfDayOut.textContent;
    }
    if(landfallMirrorSliders.dayOfYear){
      landfallMirrorSliders.dayOfYear.input.value=dayOfYearInput.value;
      landfallMirrorSliders.dayOfYear.output.textContent=dayOfYearOut.textContent;
    }
    if(syncSunAngles&&astronomy.mode==='astronomy'&&astronomy.state?.sun){
      P.sunElev=Math.max(-90,Math.min(90,Number(astronomy.state.sun.altitude.toFixed(1))));
      P.sunAzim=Number((((astronomy.state.sun.azimuth%360)+360)%360).toFixed(1));
      showSunSliders();
    }
  }
  function applyAstronomy(values,syncSunAngles=false,{syncVoyageCalendar=true}={}){
    try{
      astronomy.set(values,boat);
      envFull=true;
      syncAstronomySliders(syncSunAngles);
      // Keep the game's calendar (snowpack, forest phenology, meadow curing, crew winter attire, and voyage clock)
      // synchronized globally whenever the user moves Time of year, Time of day, or skyDate at ANY location on Earth!
      if(syncVoyageCalendar&&values&&Object.hasOwn(values,'date')){
        const nextMs=Date.parse(astronomy.state?.date);
        if(Number.isFinite(nextMs)){
          if(voyageCtl?.voyage){
            const prevMs=voyageCtl.voyage.dateMs;
            voyageCtl.voyage.dateMs=nextMs;
            if(!Number.isFinite(prevMs)||Math.abs(nextMs-prevMs)>18*3600000){
              snowCover.dateMs=NaN;
            }
          }else{
            snowCover.dateMs=NaN;
          }
          if(typeof followSnow==='function')followSnow();
          terrain?.setCalendar?.(nextMs,typeof landClimate==='function'?landClimate():null);
        }
      }
      if(typeof refreshTideState==='function')refreshTideState(true);
      astroStatus.textContent=astronomy.mode==='astronomy'?'Real Sun/Moon directions; sky clock is separate from wave simulation.':'Manual Sun controls active.';
    }catch(error){astroStatus.textContent=error.message;}
  }
  astronomy.setDate=d=>applyAstronomy({mode:'astronomy',date:(d instanceof Date?d:new Date(d)).toISOString()},true,{syncVoyageCalendar:false});
  timeOfDayInput.addEventListener('input',()=>{
    const hrs=Number(timeOfDayInput.value);
    const dec=getLocalAstroDecomp();
    const yr=(voyageCtl?.voyage&&!voyageCtl.voyage.passive)?new Date(voyageCtl.voyage.dateMs).getUTCFullYear():dec.year;
    applyAstronomy({mode:'astronomy',date:buildUtcIsoFromLocal(yr,dec.dayOfYear,hrs,dec.tzMs)},true);
  });
  dayOfYearInput.addEventListener('input',()=>{
    const doy=Number(dayOfYearInput.value);
    const dec=getLocalAstroDecomp();
    const yr=(voyageCtl?.voyage&&!voyageCtl.voyage.passive)?new Date(voyageCtl.voyage.dateMs).getUTCFullYear():dec.year;
    const hrs=(astronomy.mode==='manual'&&(astronomy.state?.sun?.altitude??0)<=0&&P.sunElev>2)?14.5:dec.hours;
    applyAstronomy({mode:'astronomy',date:buildUtcIsoFromLocal(yr,doy,hrs,dec.tzMs)},true);
  });
  skyMode.onchange=()=>applyAstronomy({mode:skyMode.value},skyMode.value==='astronomy');
  skyDate.onchange=()=>applyAstronomy({mode:'astronomy',date:skyDate.value+'Z'},true);
  astroInputs.latitude.onchange=astroInputs.longitude.onchange=()=>applyAstronomy({latitude:astroInputs.latitude.value,longitude:astroInputs.longitude.value},astronomy.mode==='astronomy');
  astroInputs.rate.onchange=()=>applyAstronomy({rate:astroInputs.rate.value});for(const key of ['stars','constellations'])astroInputs[key].onchange=()=>applyAstronomy({[key]:astroInputs[key].checked});
  seaBody.append(astronomyControls);
  window.oceanAstronomy={clock:astronomy,get state(){return astronomy.state;},set(values){applyAstronomy(values);skyMode.value=astronomy.mode;skyDate.value=astronomy.state.date.slice(0,19);return astronomy.state;},update(elapsed=0){return astronomy.update(elapsed,boat);}};

  const soundButton=document.createElement('button');soundButton.textContent='Enable sound';soundButton.id='sound-toggle';
  soundButton.setAttribute('aria-pressed','false');
  const soundStatus=document.createElement('p');soundStatus.id='sound-status';soundStatus.setAttribute('aria-live','polite');
  soundStatus.textContent='Enable sound for wind, hull, weather and seabirds.';
  sceneAudio=createSceneAudio({onStatus:state=>{
    soundButton.textContent=state.enabled?'Mute sound':'Enable sound';soundButton.setAttribute('aria-pressed',String(state.enabled));
    captainSound.textContent=state.enabled?'Mute sound':'Enable sound';captainSound.setAttribute('aria-pressed',String(state.enabled));
    soundStatus.textContent=state.loading?'Loading sounds…':state.ready?(state.missing?`${state.missing} sounds unavailable; toggle sound to retry.`:'Sound follows the wind, ship motion and weather.'):'Enable sound for wind, hull, weather and seabirds.';
  }});
  sceneAudio.setVoiceContextProvider(()=>{
    const dateMs=gameDateMs();
    const capAge=captainProfile?Math.round(captainAgeAt(captainProfile,Number.isFinite(dateMs)?dateMs:undefined)):28;
    const hereName=careerPort?.here?.name??terrain?.port?.name??terrain?.region?.name??'Lisboa';
    const crown=careerPort?.here?.crown??terrain?.region?.crown??'';
    return {
      captain:captainProfile?{
        id:captainProfile.id??`captain-${captainProfile.name||'player'}`,
        name:captainProfile.name||'Captain',
        sex:captainProfile.sex||'male',
        age:capAge,
        ancestry:captainProfile.ancestry||'iberian',
        port:hereName,
      }:null,
      firstMate,
      crew:vessels[0]?.crew?.state?.crew??[],
      boat,
      windSpeed:P.windSpeed,
      weather,
      worldContext:{
        homePort:hereName,
        town:terrain?.port??null,
        now:{
          realm:crown?{crown}:undefined,
          voyage:{daysOut:voyageCtl?.voyage?.day??0,from:hereName},
        },
      },
    };
  });
  window.oceanAudio=sceneAudio;
  soundButton.onclick=()=>sceneAudio.toggle().catch(()=>{soundStatus.textContent='Could not start audio. Tap Enable sound to retry.';});
  seaBody.append(soundButton,soundStatus);
  const soundDefaultOn=qs.get('sound')==='1'||(qs.get('sound')!=='0'&&!navigator.webdriver);
  if(soundDefaultOn){
    sceneAudio.enable?.().catch(()=>{});
    const unlockDefaultAudio=e=>{
      if(e?.target===soundButton||e?.target===captainSound)return;
      if(sceneAudio.enabled)sceneAudio.resume?.();
    };
    for(const evt of ['pointerdown','keydown','touchstart','wheel'])addEventListener(evt,unlockDefaultAudio,{passive:true});
  }
  const voiceControls=document.createElement('details');voiceControls.id='voice-controls';voiceControls.innerHTML='<summary>Crew voices</summary><p>Live Gemini TTS voices follow your Captain’s appearance, age, and flag, plus your First Mate and crew.</p>';
  const voiceRow=document.createElement('label');voiceRow.textContent='Crew member';
  const voiceSelect=document.createElement('select');voiceSelect.setAttribute('aria-label','Crew voice');
  for(const person of CREW_VOICES){const o=document.createElement('option');o.value=person.id;o.textContent=person.name;voiceSelect.append(o);}
  const previewVoice=document.createElement('button');previewVoice.textContent='Hear crew voice';
  const previewStatus=document.createElement('p');previewStatus.setAttribute('role','status');
  previewVoice.onclick=()=>{const name=sceneAudio.previewCrew(voiceSelect.value,boat);previewStatus.textContent=name?`${name}: “Aye, aye, Captain!”`:sceneAudio.enabled?'Wait for the current line or sound loading to finish.':'Enable sound first.';};
  voiceRow.append(voiceSelect);voiceControls.append(voiceRow,previewVoice,previewStatus);seaBody.append(voiceControls);
  const typeLabel=document.createElement('label');typeLabel.className='resolution-control';typeLabel.textContent='Precipitation';
  const typeSelect=document.createElement('select');typeSelect.id='precipitation-type';typeSelect.setAttribute('aria-label','Precipitation type');
  WEATHER_TYPES.forEach((label,i)=>{const o=document.createElement('option');o.value=i;o.textContent=label;typeSelect.append(o);});
  typeSelect.value=String(P.precipitation);typeSelect.onchange=()=>{P.precipitation=Number(typeSelect.value);setSkyByHand(true);};
  typeLabel.append(typeSelect);seaBody.append(typeLabel);
  addEventListener('keydown',e=>{if(e.key==='Escape'&&!panel.classList.contains('hidden'))hideSea.click();});
  const resolutionLabel=document.createElement('label');resolutionLabel.className='resolution-control';resolutionLabel.textContent='Render resolution';
  const resolutionInput=document.createElement('select');resolutionInput.id='render-resolution';
  for(const [value,label] of [['auto','Auto · 60 FPS'],['native','Native (100%)'],['0.75','75%'],['0.5','50%'],...(fixedResolution?[['fixed','Fixed by URL']]:[])]) {
    const option=document.createElement('option');option.value=value;option.textContent=label;resolutionInput.append(option);
  }
  resolutionInput.value=resolution.mode;resolutionInput.disabled=fixedResolution;
  resolutionInput.addEventListener('change',()=>{resolution.setMode(resolutionInput.value);resize();updateResolutionStatus();});
  resolutionLabel.append(resolutionInput);
  const resolutionStatus=document.createElement('p');resolutionStatus.id='resolution-status';
  const updateResolutionStatus=()=>{resolutionStatus.textContent=`${W} × ${H} · ${resolution.mode==='fixed'?'fixed by URL':Math.round(resolution.scale*100)+'%'}${resolution.mode==='auto'?' · target '+resolution.targetFPS+' FPS':''}${resolution.mode==='auto'&&resolution.scale===resolution.minimum?' · minimum resolution':''}`;};
  seaBody.append(resolutionLabel,resolutionStatus);
  const polygonLabel=document.createElement('label');polygonLabel.className='resolution-control';polygonLabel.textContent='Polygon budget';
  const polygonInput=document.createElement('select');polygonInput.id='polygon-budget';
  for(const [value,label] of [['auto','Auto · 60 FPS'],['native','High (100%)'],['0.75','Medium (75%)'],['0.5','Low (50%)'],['0.25','Mobile (25%)'],['0.1','Ultra-low (10%)'],...(fixedPolygons?[['fixed','Fixed by URL']]:[])]) {
    const option=document.createElement('option');option.value=value;option.textContent=label;polygonInput.append(option);
  }
  polygonInput.value=polygons.mode;polygonInput.disabled=fixedPolygons;
  const polygonStatus=document.createElement('p');polygonStatus.id='polygon-status';
  const updatePolygonStatus=()=>{polygonStatus.textContent=`${polygons.mode==='fixed'?'fixed by URL':Math.round(polygons.grantedScale*100)+'% budget (time '+Math.round(polygons.scale*100)+'% · tris '+Math.round(polygons.budgetScale*100)+'%)'} · aim ${polygons.pixelError.toFixed(1)} px (live ${continuumPixelError().toFixed(1)} px)${polygons.mode==='auto'?' · target '+polygons.targetFPS+' FPS':''}`;};
  polygonInput.addEventListener('change',()=>{polygons.setMode(polygonInput.value);aimContinuumPixelError(polygons.pixelError);updatePolygonStatus();});
  polygonLabel.append(polygonInput);
  seaBody.append(polygonLabel,polygonStatus);
  const neuralModeLabel=document.createElement('label');neuralModeLabel.className='resolution-control';neuralModeLabel.textContent='Neural light mode';
  const neuralModeInput=document.createElement('select');neuralModeInput.id='neural-light-mode';
  for(const [value,label] of [['fast','Fast · Zero depth flush'],['depth','3D depth-guided']]){
    const option=document.createElement('option');option.value=value;option.textContent=label;neuralModeInput.append(option);
  }
  neuralModeInput.value=neuralPass.desiredMode;
  neuralModeInput.addEventListener('change',()=>{neuralPass.setMode(neuralModeInput.value).catch(()=>{});});
  neuralModeLabel.append(neuralModeInput);
  seaBody.append(neuralModeLabel);
  const roughButton = document.createElement('button'); roughButton.textContent = 'Hella rough';
  roughButton.title = '28 m/s wind, 8 m swell, and crossing waves';
  const stormButton=document.createElement('button');stormButton.textContent='Thunderstorm';
  const warmFrontButton=document.createElement('button');warmFrontButton.textContent='Warm front';
  warmFrontButton.title='High mare\'s-tail cirrus, 22° ice halo, mackerel altocumulus, and an approaching rain front';
  const squallButton=document.createElement('button');squallButton.textContent='Squall line';
  squallButton.title='Clear sky ahead of a cold-front squall wall with towering 12.5 km cumulonimbus, rain shafts, and lightning';
  const rainbowButton=document.createElement('button');rainbowButton.textContent='Rainbow sunset';
  rainbowButton.title='Post-frontal clearing at low sun: glowing crimson-magenta cirrus & altocumulus plus a sunset rainbow against receding rain';
  const dryButton=document.createElement('button');dryButton.textContent='Stop precipitation & lightning';
  const applyWeather=settings=>{Object.assign(P,settings);setSkyByHand(true);typeSelect.value=String(P.precipitation);for(const [key,{input,output}] of seaSliders){if(Number.isFinite(P[key])){input.value=P[key];output.textContent=String(P[key]);}}envFull=true;};
  stormButton.onclick=()=>applyWeather(STORM_WEATHER);
  warmFrontButton.onclick=()=>applyWeather(WARM_FRONT_WEATHER);
  squallButton.onclick=()=>applyWeather(SQUALL_FRONT_WEATHER);
  rainbowButton.onclick=()=>{
    if(astronomy.mode!=='manual')applyAstronomy({mode:'manual'});
    applyWeather({...RAINBOW_SUNSET_WEATHER,sunElev:1.8,frontAzim:NaN,stormAzim:NaN});
    for(const k of ['sunElev','sunAzim']){const m=landfallMirrorSliders[k];if(m&&P[k]!==undefined){m.input.value=String(P[k]);m.output.textContent=String(P[k]);}}
  };
  dryButton.onclick=()=>applyWeather({
    rain:0,thunder:0,
    clouds:Math.min(P.clouds,0.35),
    cloudBase:Math.max(P.cloudBase,1.5),
    cloudDepth:Math.min(P.cloudDepth,2.2),
    cloudDensity:Math.min(P.cloudDensity,1.0),
    cloudAnvil:Math.min(P.cloudAnvil,0.15),
    cirrus:0.24,altocumulus:0.12,frontKind:0,frontStrength:0,stormDist:0,
    haze:Math.min(P.haze,1.4),
  });
  // The career's own weather back, once the controls or the address have set the sky: it comes on as a front would.
  const worldWeatherButton=document.createElement('button');worldWeatherButton.textContent='Career weather';
  const syncWorldWeatherButton=()=>{
    worldWeatherButton.setAttribute('aria-pressed',String(!skyByHand&&careerStore.owned()));
    worldWeatherButton.title=!careerStore.owned()?'Only a career keeps the world\'s weather; this scene keeps the weather it was given'
      :skyByHand?'Let the weather follow the world again: the board\'s day in port, the ocean\'s climate at sea':'The weather follows the world';
  };
  worldWeatherButton.onclick=()=>{
    if(worldSkyKey===null)worldSkyKey='by hand';
    worldSkyFrontUntil=performance.now()/1000+WORLD_SKY_FRONT_S*3;
    setSkyByHand(false);syncWorldWeatherButton();
  };
  skyByHandWatchers.push(syncWorldWeatherButton);syncWorldWeatherButton();
  seaBody.append(stormButton,warmFrontButton,squallButton,rainbowButton,dryButton,worldWeatherButton);
  roughButton.onclick = () => {
    Object.assign(P, ROUGH_SEAS);
    for (const [key, { input, output }] of seaSliders) { input.value = P[key]; output.textContent = String(P[key]); }
    setSkyByHand(true);
    needSpectrum = true; envFull = true;
    terrain?.tradeVessels?.resetWaves?.();
  };
  seaBody.append(roughButton);
  const SLIDERS = [
    ['rain', 'Precipitation intensity', 0, 1, .01, ''],
    ['thunder', 'Lightning & thunder', 0, 1, .01, ''],
    ['soundVolume', 'Sound volume', 0, 1, .01, ''],
    ['seabirds', 'Seabird activity', 0, 1, .01, ''],
    ['windSpeed', 'Wind speed at 10 m (m/s)', 0, 32, 0.1, 'spec'],
    ['windDir', 'Wind direction (deg)', 0, 360, 1, 'spec'],
    ['fetchKm', 'Fetch (km)', 5, 800, 1, 'spec'],
    ['swellHs', 'Swell height (m)', 0, 10, 0.05, 'spec'],
    ['swellLength', 'Swell wavelength (m)', 30, 300, 1, 'spec'],
    ['swellDir', 'Swell direction (deg)', 0, 360, 1, 'spec'],
    ['choppy', 'Choppiness', 0, 1.6, 0.01, ''],
    ['turbidity', 'Water turbidity', 0.2, 3, 0.01, ''],
    ['foam', 'Foam', 0, 3, 0.01, ''],
    ['spindrift', 'Crest spray', 0, 2, 0.05, ''],
    ['sunElev', 'Sun elevation (deg)', -90, 90, 0.1, ''],
    ['sunAzim', 'Sun azimuth (deg)', 0, 360, 0.5, ''],
    ['haze', 'Haze', 0.5, 15, 0.1, ''],
    ['clouds', 'Cloud coverage', 0, 1, 0.01, ''],
    ['cirrus', 'High cirrus & halo', 0, 1, 0.01, ''],
    ['altocumulus', 'Mid altocumulus', 0, 1, 0.01, ''],
    ['frontStrength', 'Weather front strength', 0, 1, 0.01, ''],
    ['cloudBase', 'Cloud base (km)', 0.3, 5, 0.1, ''],
    ['cloudDepth', 'Cloud depth (km)', 0.5, 5, 0.1, ''],
    ['cloudDensity', 'Cloud density', 0.1, 3, 0.05, ''],
    ['cloudAnvil', 'Storm development', 0, 1, 0.01, ''],
    ['cloudQuality', 'Cloud quality', 0.25, 1, 0.05, ''],
    ['exposure', 'Exposure', 0.1, 4, 0.01, ''],
    ['bloom', 'Bloom', 0, 0.3, 0.001, ''],
    ['neuralLight', 'Neural light & detail', 0, 1.5, 0.01, ''],
    ['neuralPbr', 'Neural PBR materials', 0, 1.5, 0.01, ''],
  ];
  for (const [key, label, min, max, step, kind] of SLIDERS) {
    const row = document.createElement('label');
    if(key==='sunElev'||key==='sunAzim')row.className='astronomy-slider-row';
    const name = document.createElement('span'); name.textContent = label;
    const val = document.createElement('output'); val.textContent = String(P[key]);
    const inp = document.createElement('input');
    Object.assign(inp, { type: 'range', min, max, step, value: P[key], id: 'sea-' + key });
    inp.setAttribute('aria-label', label);
    seaSliders.set(key, { input: inp, output: val });
    if (key === 'neuralPbr') neuralPbrSliderSync = (v) => { inp.value = String(v); val.textContent = String(v); };
    inp.addEventListener('input', () => {
      P[key] = Number(inp.value); val.textContent = inp.value;
      if(WORLD_SKY_KEYS.includes(key))setSkyByHand(true);
      if(key==='neuralPbr'){if(P.neuralPbr>0.001)neuralPbrSavedStrength=P.neuralPbr;syncNeuralPbrButton();}
      if(key==='sunElev'||key==='sunAzim'){
        if(astronomy.mode!=='manual')applyAstronomy({mode:'manual'});
        skyMode.value='manual';
        const m=landfallMirrorSliders[key];
        if(m){m.input.value=inp.value;m.output.textContent=inp.value;}
      }
      if (kind === 'spec') needSpectrum = true;
      envFull = true;
    });
    row.append(name, inp, val);
    (key==='sunElev'||key==='sunAzim'?sunSliderAnchor:seaBody).appendChild(row);
  }
  const landfallSunBox=document.getElementById('landfall-sun-sliders');
  if(landfallSunBox){
    const addMirror=(key,labelText,srcInput,srcOut)=>{
      const row=document.createElement('label');
      const name=document.createElement('span');name.textContent=labelText;
      const out=document.createElement('output');out.textContent=srcOut.textContent;
      const inp=document.createElement('input');
      Object.assign(inp,{type:'range',min:srcInput.min,max:srcInput.max,step:srcInput.step,value:srcInput.value,id:'landfall-'+key});
      inp.setAttribute('aria-label',labelText);
      inp.addEventListener('input',()=>{
        srcInput.value=inp.value;
        srcInput.dispatchEvent(new Event('input',{bubbles:true}));
      });
      row.append(name,inp,out);
      landfallSunBox.append(row);
      landfallMirrorSliders[key]={input:inp,output:out};
    };
    addMirror('timeOfDay','Time of day (local)',timeOfDayInput,timeOfDayOut);
    addMirror('dayOfYear','Time of year',dayOfYearInput,dayOfYearOut);
    addMirror('sunElev','Sun elevation (°)',seaSliders.get('sunElev').input,seaSliders.get('sunElev').output);
    addMirror('sunAzim','Sun azimuth (°)',seaSliders.get('sunAzim').input,seaSliders.get('sunAzim').output);
  }
  syncAstronomySliders(astronomy.mode==='astronomy');
  const dolphinControls=createDolphinControls({parent:seaBody,encounter:dolphins.state,boat,getTerrain:()=>terrain,getVessels:()=>followerEnabled?dolphinVessels:dolphinPlayer,
    onCoastlineSwap:()=>{envFull=true;},
    onView:()=>{setCameraMode('ship');shipOrbit.fleet=false;shipOrbit.wildlife=true;shipOrbit.marine=false;shipOrbit.fleetZoom=1;shipOrbit.elevation=.28;setPanelOpen(false);}});
  {
    const buildInfo=getWaterworldBuild();
    window.oceanBuild=buildInfo;
    const chanUpper=buildInfo.channel.toUpperCase();
    const chanStyle=buildInfo.channel==='prod'
      ?'background:rgba(52,211,153,0.18);color:#6ee7b7;border:1px solid rgba(52,211,153,0.45);'
      :buildInfo.channel==='test'
        ?'background:rgba(251,191,36,0.20);color:#fcd34d;border:1px solid rgba(251,191,36,0.50);'
        :'background:rgba(148,163,184,0.18);color:#cbd5e1;border:1px solid rgba(148,163,184,0.40);';
    const builtStr=buildInfo.builtAt?buildInfo.builtAt.replace('T',' ').slice(0,16)+' UTC':'unbundled dev';
    const perfDebugBox=document.createElement('div');
    perfDebugBox.style.cssText='margin-bottom:10px;padding-bottom:10px;border-bottom:1px solid rgba(255,255,255,0.14);';
    perfDebugBox.innerHTML=`<div id="debug-build-banner" style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;padding:6px 8px;border-radius:7px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.12);font:11px/1.35 ui-monospace,monospace;"><div><div style="color:#f3eee3;font-weight:600;">${formatBuildLabel(buildInfo)}</div><div style="color:#a8b8c4;font-size:10px;">${builtStr}</div></div><span style="padding:2px 6px;border-radius:999px;font-size:10px;font-weight:700;letter-spacing:0.06em;${chanStyle}">${chanUpper}</span></div><div id="debug-cache-banner" style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:8px;padding:4px 8px;border-radius:6px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.09);font:10px/1.35 ui-monospace,monospace;color:#b8c7d4;"><span id="debug-cache-text">${formatAssetCacheStatus(window.__WATERWORLD_ASSET_CACHE__?.stats)}</span><button type="button" id="debug-cache-clear" style="padding:2px 6px;font:10px ui-monospace,monospace;border-radius:4px;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.06);color:#e5edf4;cursor:pointer;">Clear</button></div><strong style="display:block;font-size:12px;margin-bottom:6px;opacity:0.85;">Debug &amp; Side Modes</strong><div class="encounter-buttons" style="display:flex;gap:6px;flex-wrap:wrap;"><button type="button" id="perf-castle-duel-btn">🏰 Castle Duel</button><button type="button" id="perf-coastline-btn">Switch Coastline (1550 / 2026)</button></div>`;
    const cacheTextEl=perfDebugBox.querySelector('#debug-cache-text');
    const cacheClearBtn=perfDebugBox.querySelector('#debug-cache-clear');
    const syncCacheBanner=()=>{if(cacheTextEl)cacheTextEl.textContent=formatAssetCacheStatus(window.__WATERWORLD_ASSET_CACHE__?.stats);};
    if(cacheClearBtn){
      cacheClearBtn.onclick=async()=>{
        cacheClearBtn.disabled=true;cacheClearBtn.textContent='Clearing…';
        try{await window.__WATERWORLD_ASSET_CACHE__?.clear?.();}finally{cacheClearBtn.disabled=false;cacheClearBtn.textContent='Cleared';syncCacheBanner();}
      };
    }
    setInterval(()=>{if(!performancePanel.hidden)syncCacheBanner();},1000);
    const perfDuelBtn=perfDebugBox.querySelector('#perf-castle-duel-btn');
    const perfCoastBtn=perfDebugBox.querySelector('#perf-coastline-btn');
    perfDuelBtn.title=`La Punta against the Morro across the mouth of ${CASTLE_DUEL_PLACE.name} in ${CASTLE_DUEL_PLACE.year}, laid by eye. Raised at open sea; the ship and the voyage wait until it ends.`;
    castleDuel.bindLaunchButton(perfDuelBtn,()=>setPerformanceOpen(false));
    perfCoastBtn.onclick=()=>dolphinControls.swapCoastline();
    performancePanel.querySelector('.panel-body')?.prepend(perfDebugBox);
  }
  const worldDebugUI=createWorldDebugUI({
    performancePanel,
    getBoardLife:()=>boardLife,
    getCaravans:()=>caravanPlan.lastAnswer??(caravanPlan.lastList?.length?{day:caravanPlan.day,list:caravanPlan.lastList}:null),
    getTradeVessels:()=>terrain?.tradeVessels??null,
    getTerrain:()=>terrain,
    getVessels:()=>vessels,
    getProfiler:()=>profiler,
    getResolution:()=>resolution,
    getPolygons:()=>polygons,
  });
  window.oceanWorldDebug=worldDebugUI;
  const marineControls=createMarineControls({parent:dolphinControls.root,encounter:marineLife.state,boat,getTerrain:()=>terrain,getVessels:()=>followerEnabled?dolphinVessels:dolphinPlayer,notice:dolphinControls.notice,
    onView:()=>{setCameraMode('ship');shipOrbit.fleet=false;shipOrbit.wildlife=true;shipOrbit.marine=true;shipOrbit.fleetZoom=1;shipOrbit.elevation=.28;setPanelOpen(false);}});
  const marineDebug=qs.get('shark')==='1'?'shark':qs.has('whale')?(['breach','fluke','blow'].includes(qs.get('whale'))?qs.get('whale'):'breach'):null;
  if(marineDebug){
    window.oceanStartup?.stage('marine-encounter','Loading the requested marine encounter…');
    await marineLife.load();marineControls.trigger(marineDebug);
    if(qs.get('marineView')==='1'){shipOrbit.wildlife=true;shipOrbit.marine=true;}
  }
  if(qs.get('dolphins')==='1'){dolphins.state.trigger(boat,{terrain,vessels:followerEnabled?dolphinVessels:dolphinPlayer});dolphinControls.notice(dolphins.state.event);}
  document.body.append(lookHint,keyList);
  if (qs.get('ui') === '0') { document.getElementById('hud').style.display = 'none'; panel.classList.add('hidden'); boatPanel.hidden = true;performancePanel.hidden=true; cameraDock.hidden=true;helm.root.hidden=true;lookHint.hidden=true; }
  if(qs.get('ui')==='0')dolphinControls.toast.style.display='none';
  if(qs.get('profile')==='1')document.body.classList.add('show-performance');
  if(CASTLES_SCENARIO)await castleDuel.start();


  const hudFps = document.getElementById('fps');
  const scanForVisibleCrew = v => Boolean(
    v.crew && (
      !v.boat.damage?.sunk ||
      v.crew.state?.crew?.some(s => s.visible !== false && !s.overboard?.gone)
    )
  );
  // Asked about ten times a frame for each vessel, and for a sunk hull every answer scanned her whole crew.
  // The answer is worked out once per vessel per frame, the first time it is wanted, and kept on her until the next.
  const vesselHasVisibleCrew = v => {
    if (!v) return false;
    if (v.crewSeenFrame !== frameIndex) { v.crewSeenFrame = frameIndex; v.crewSeen = scanForVisibleCrew(v); }
    return v.crewSeen;
  };
  const vesselHasActiveSurvivorsOrDebris = v => Boolean(
    vesselHasVisibleCrew(v) ||
    (v?.boat?.damage?.fracture?.flying?.size ?? 0) > 0 ||
    (v?.boat?.damage?.fracture?.dirty?.size ?? 0) > 0
  );

  // --------------------------------------------------------------------------------------
  // Frame
  // --------------------------------------------------------------------------------------
  const submitList = [null];
  const allProjectiles = [];
  const activeFires = [], activeFireHulls = [];
  const townBurningScratch = Array.from({ length: 12 }, () => ({ position: [0, 0, 0], intensity: 0, seed: 1, age: 0, smokeOnly: false }));
  const townChimneyScratch = Array.from({ length: 18 }, () => ({ position: [0, 0, 0], intensity: 0, seed: 1, age: 0, smokeOnly: true, d2: 0 }));
  const vesselHullUBO=index=>vessels[index]?.hullUBO??null;
  const shotName = qs.get('shot');
  const shotFrames = Number(qs.get('frames')) || 240;
  const shotSeq = Number(qs.get('seq')) || 1;
  let shotIdx = 0;
  const fixedDt = shotName ? 1 / 60 : 0;
  let last = performance.now();
  let fpsN = 0, fpsT = 0;
  let frameWorkMs=0;const frameStages=createFrameStages();window.oceanFrameStages=frameStages.snapshot;
  let shooting = false;
  document.addEventListener('visibilitychange',()=>{last=performance.now();fpsN=0;fpsT=0;resolution.reset();polygons.reset();hullContactProbe?.reset();sceneAudio.visibility(document.hidden);});

  function encodeSim(cp, shipDt = 1) {
    cp.setPipeline(rowsPipe);
    cp.setBindGroup(0, bgRows);
    cp.dispatchWorkgroups(N, 1, C);
    cp.setPipeline(colsPipe);
    cp.setBindGroup(0, bgCols);
    cp.dispatchWorkgroups(N, 1, C);
    cp.setPipeline(simMipPipe);
    for (let m = 1; m < SIM_MIP_COUNT; m++) {
      const s = N >> m;
      cp.setBindGroup(0, bgSimMips[m - 1]);
      cp.dispatchWorkgroups(Math.ceil(s / 8), Math.ceil(s / 8), C);
    }
    surfaceWaves.encode(cp);
    for(const v of vessels)if(!v.bakedWreck&&!v.dormantEncounter)v.pose?.encode(cp,v.boat.showProw);
    // Each vessel's cut: what of her the scene, her shadow and the water's captures draw this frame.
    for(const v of vessels)v.continuum.encode(cp,v.boat.showProw);
    musculoRuntime?.encode(cp);
    for(const v of vessels)if(!v.bakedWreck&&!v.dormantEncounter&&vesselHasVisibleCrew(v))v.crew?.encodePose(cp);
    fortSoldiers?.encodePose(cp);mateSoldiers?.encodePose(cp);boardArmies?.encodePose(cp);
    boardLife?.tick(gameDateMs());caravanClock(gameDateMs());
    for(const v of vessels)if(!v.bakedWreck&&!v.dormantEncounter)v.interaction?.encode(cp,wakePool.next);
    wakePool.commit();
    hullContactProbe?.encode(cp);
    spindrift?.encode(cp);
    dolphins.encode(cp);marineLife.encode(cp);seaIce.encode(cp);
    for(const v of vessels)if(!v.bakedWreck&&!v.dormantEncounter){
      if(v.wetnessConnected&&shipDt>0)v.wetness.encode(cp,v.boat.showProw);
      if(v.bakingWreck){v.bakingWreck=false;v.bakedWreck=true;}
    }
    // foam clipmaps
    foamCur = 1 - foamCur;
    cp.setPipeline(foamUpdPipe);
    cp.setBindGroup(0, bgFoamUpd[foamCur][wakeIndex()]);
    cp.dispatchWorkgroups(FOAM_WORLD_RES / 8, FOAM_WORLD_RES / 8, 2);
    cp.setPipeline(arr16MipPipe);
    const fm = bgFoamMips[foamCur];
    for (let m = 1; m < FOAMW_MIPS; m++) {
      const s = Math.max(1, FOAM_WORLD_RES >> m);
      cp.setBindGroup(0, fm[m - 1]);
      cp.dispatchWorkgroups(Math.ceil(s / 8), Math.ceil(s / 8), 2);
    }
  }

  function writeFoamUniforms(dt) {
    for (let l = 0; l < 2; l++) {
      const ts = FOAM_LEVEL_SIZE[l] / FOAM_WORLD_RES;
      const cx = Math.floor(cam.x / ts), cz = Math.floor(cam.z / ts);
      foamUI[l * 4] = cx; foamUI[l * 4 + 1] = cz;
      // first frame: pretend the previous window was far away so everything is reset
      foamUI[l * 4 + 2] = foamFirst ? cx + 100000 : foamSnap[l * 2];
      foamUI[l * 4 + 3] = foamFirst ? cz + 100000 : foamSnap[l * 2 + 1];
      foamSnap[l * 2] = cx; foamSnap[l * 2 + 1] = cz;
      foamUF[8 + l] = ts;
    }
    foamUF[10] = dt; foamUF[11] = 0.85;          // decay 1/s
    foamUF[12] = 0.45; foamUF[13] = 1.0; foamUF[14] = P.foam; foamUF[15] = 0;
    for (let c = 0; c < C; c++) { foamUF[16 + c] = CASC_L[c]; foamUF[24 + c] = 1 / CASC_L[c]; }
    const drift = 0.03 * P.windSpeed;
    foamUF[32] = Math.cos(P.windDir * D2R) * drift; foamUF[33] = Math.sin(P.windDir * D2R) * drift;
    device.queue.writeBuffer(foamUBO, 0, foamUArr);
  }

  // This frame's wind as a velocity, written once and read by everything that flies or drifts.
  const frameWind=[0,0,0];
  const NO_AIM_ARCS=[];
  let governedSections=0;
  // The game's date: the voyage's calendar, or the sky's where no voyage keeps one. Repairs ashore, the fallen's
  // day on the ground and the townsfolk's all count by it.
  function gameDateMs(){return voyageCtl?.voyage?.dateMs??Date.parse(astronomy.state?.date);}
  // A port whose country Castle and Commons' model founded: the whole world it was founded as is taken up once the
  // game is on the screen (in a worker; the frame never waits on it) and lives a day for each day of the game's
  // calendar. window.oceanBoard is the door to all of it: its annals, people, great houses and every view and
  // command the model has. Its news is told as it happens, not more often than a reader can take in.
  let worldSkyKey=null,worldSkyOwned=null,worldSkyLaidAt=-Infinity,worldSkyFrontUntil=-Infinity;
  const worldSkyTarget={},worldSkyPick={key:null,sky:null};
  // The air and the snow it lets lie (js/weather-state.js): a pack for the land in sight, laid as its climate leaves
  // it on the date when the land comes or the date leaps, then lived from the sky as it stands, by the game's own clock.
  // Out at sea it is only what falls on the ship and has not yet melted. The career keeps it (snowCover, above).
  const snowClimate={key:null,climate:null};
  const SNOW_SETTLE_LEAP_MS=20*86400000;
  window.oceanSnow=snowCover;
  window.oceanSceneGrammar={
    BIOME_MANIFESTS,
    ERA_CULTURE_MANIFESTS,
    WEATHER_FRONT_MANIFESTS,
    composeSceneManifest,
    active:()=>composeSceneManifest({region:terrain?.region??null,port:terrain?.port??null,climate:landClimate(),year:new Date(gameDateMs()??Date.now()).getUTCFullYear()}),
  };
  function snowClimateAt(lat,lon){
    const key=Math.round(lat)+','+Math.round(lon);
    if(snowClimate.key!==key)Object.assign(snowClimate,{key,climate:estimateLocalClimateProfile(lat,lon)});
    return snowClimate.climate;
  }
  // The climate the land in sight grows in: its trees' and its litter's season (js/forest-phenology.js) follow it.
  function landClimate(){
    const region=terrain?.region??null;
    return region?(terrain?.discovery?.climate??snowClimateAt(region.latitude,region.longitude)):null;
  }
  function followSnow(){
    const dateMs=gameDateMs();if(!Number.isFinite(dateMs))return;
    const v=voyageCtl?.voyage,region=terrain?.region??null;
    const lat=Number.isFinite(v?.true?.lat)?v.true.lat:region?.latitude,lon=Number.isFinite(v?.true?.lon)?v.true.lon:region?.longitude;
    const climate=region?(terrain?.discovery?.climate??snowClimateAt(region.latitude,region.longitude)):Number.isFinite(lat)&&Number.isFinite(lon)?snowClimateAt(lat,lon):null;
    if(!climate)return;
    // People dress for the season where they are: the day's mean air sets how many put on their winter garments.
    setCrewContinuumAir(climateDayTempC(climate,dateMs,Number.isFinite(lat)?lat:climate.latitude));
    const place=region?'land:'+(region.id??`${region.latitude},${region.longitude}`):'sea';
    const airC=climateAirTempC(climate,dateMs,{longitude:Number.isFinite(lon)?lon:climate.longitude,latitude:Number.isFinite(lat)?lat:climate.latitude,clouds:P.clouds});
    const oro=sceneOrographicSnowProfile(region,climate);
    const leap=Number.isFinite(snowCover.dateMs)?dateMs-snowCover.dateMs:Infinity;
    if(place!==snowCover.place&&place!=='sea'||place!=='sea'&&(leap<0||leap>SNOW_SETTLE_LEAP_MS)){
      settleSnowpack(snowCover,climate,dateMs,{place,orographicChillC:oro.orographicChillC,lapseRateCPerM:oro.lapseRateCPerM});
      snowCover.airC=airC;
      return;
    }
    snowCover.place=place;snowCover.dateMs=dateMs;
    if(leap>0&&leap<=SNOW_SETTLE_LEAP_MS)stepSnowpack(snowCover,leap/1000,{airC,intensity:P.rain,type:P.precipitation,sun:frameF[33],clouds:P.clouds,orographicChillC:oro.orographicChillC,lapseRateCPerM:oro.lapseRateCPerM});
    else snowCover.airC=airC;
    // Gently sync lowland snowpack floor with the living Castle & Commons snowpack when air is near/below freezing.
    if(simWorldPulse.snowpack>0&&(snowCover.airC??10)<4&&distToActivePortM()<WORLD_SKY_BOARD_REACH_M){
      const targetLow=Math.min(0.32,(simWorldPulse.snowpack/100)*0.24);
      if(snowCover.bands?.[0]&&snowCover.bands[0].depth<targetLow){
        snowCover.bands[0].depth+=Math.min(0.02,(targetLow-snowCover.bands[0].depth)*0.15);
      }
    }
  }
  let boardLife=null,boardToldAt=-Infinity,missedQuayNews=[],wasInPortContact=true;
  let econTimeScale=1,econStepTargetDay=null,econLastFabricDay=-1,econFabricBusy=false,econDiagBusy=false,econLastDiagAt=-Infinity,econLastDiag=null;
  // Live 1x-pace simulation visual pulse fed by boardLife.caravans().worldPulse (zero full town rebuild needed).
  const initialVisualOverride=(()=>{
    const ov={};
    const num=(k)=>{const v=Number(qs.get(k));return qs.has(k)&&Number.isFinite(v)?v:null;};
    const e=num('eclipse'),cm=num('comet'),dr=num('drought'),fl=num('flood'),sw=num('seaWear'),pq=num('plagueQuiet');
    if(e!=null)ov.eclipse=e;
    if(cm!=null)ov.comet=cm;
    if(qs.get('cometTeeth')==='1')ov.cometTeeth=true;
    if(dr!=null)ov.drought=dr;
    if(fl!=null)ov.flood=fl;
    if(qs.get('quarantineFleet')==='1'||qs.get('quarantine')==='1')ov.quarantineFleet=true;
    if(sw!=null)ov.seaWear=sw;
    if(pq!=null)ov.plagueQuiet=pq;
    return Object.keys(ov).length?ov:null;
  })();
  const simWorldPulse={
    eclipse:0,comet:0,cometTeeth:false,drought:0,flood:0,snowpack:0,
    windRad:NaN,plagueShare:0,quarantined:false,unrest:0,famine:false,storeFill:0.55,
    fires:[],pyres:[],festivals:[],
    curEclipse:0,curComet:0,curDrought:0,curFlood:0,
    lastEclipseStarOn:false,lastDroughtPushed:-1,lastTerrainEnv:null,lastTradeVesselsOv:null,override:initialVisualOverride,
  };
  function updateSimWorldPulse(answer){
    const wp=answer?.worldPulse;
    if(Number.isFinite(answer?.weather?.wind))simWorldPulse.windRad=answer.weather.wind;
    if(!wp)return;
    simWorldPulse.eclipse=(wp.eclipse??0)>0?1:0;
    simWorldPulse.comet=wp.comet?.active?(wp.comet.teeth?1.5:1.0):0;
    simWorldPulse.cometTeeth=Boolean(wp.comet?.active&&wp.comet?.teeth);
    simWorldPulse.drought=wp.drought?1:0;
    simWorldPulse.flood=Math.max(0,Math.min(1,(wp.flooding??0)/5));
    simWorldPulse.snowpack=Number.isFinite(wp.snowpack)?wp.snowpack:0;
    simWorldPulse.plagueShare=Number.isFinite(wp.plagueShare)?wp.plagueShare:0;
    simWorldPulse.quarantined=Boolean(wp.quarantined);
    simWorldPulse.unrest=Number.isFinite(wp.unrest)?wp.unrest:0;
    simWorldPulse.famine=Boolean(wp.famine);
    if(Number.isFinite(wp.storeFill))simWorldPulse.storeFill=wp.storeFill;
    simWorldPulse.fires=Array.isArray(wp.fires)?wp.fires:[];
    simWorldPulse.pyres=Array.isArray(wp.pyres)?wp.pyres:[];
    simWorldPulse.festivals=Array.isArray(wp.festivals)?wp.festivals:[];
  }
  function stepSimWorldPulse(dt){
    const ov=simWorldPulse.override;
    const tEclipse=ov&&ov.eclipse!=null?Math.max(0,Math.min(1,+ov.eclipse)):simWorldPulse.eclipse;
    const tComet=ov&&ov.comet!=null?Math.max(0,Math.min(2,+ov.comet*(ov.cometTeeth?1.5:1))):simWorldPulse.comet;
    const tDrought=ov&&ov.drought!=null?Math.max(0,Math.min(1,+ov.drought)):simWorldPulse.drought;
    const tFlood=ov&&ov.flood!=null?Math.max(0,Math.min(1,+ov.flood)):simWorldPulse.flood;
    const k=ov?1:1-Math.exp(-Math.max(0,dt)/3.0);
    simWorldPulse.curEclipse+=(tEclipse-simWorldPulse.curEclipse)*k;
    simWorldPulse.curComet+=(tComet-simWorldPulse.curComet)*k;
    simWorldPulse.curDrought+=(tDrought-simWorldPulse.curDrought)*k;
    simWorldPulse.curFlood+=(tFlood-simWorldPulse.curFlood)*k;
    const starOn=simWorldPulse.curEclipse>0.08;
    if(starOn!==simWorldPulse.lastEclipseStarOn){
      simWorldPulse.lastEclipseStarOn=starOn;
      if(astronomy)astronomy.revision=(astronomy.revision??0)+1;
    }
    if(terrain&&(terrain!==simWorldPulse.lastTerrainEnv||Math.abs(simWorldPulse.curDrought-simWorldPulse.lastDroughtPushed)>=0.025)){
      simWorldPulse.lastTerrainEnv=terrain;
      simWorldPulse.lastDroughtPushed=simWorldPulse.curDrought;
      terrain.setSimEnvironment?.({drought:simWorldPulse.curDrought});
    }
    const tv=terrain?.tradeVessels??null;
    if(tv&&tv!==simWorldPulse.lastTradeVesselsOv){
      simWorldPulse.lastTradeVesselsOv=tv;
      if(ov)tv.setVisualOverride?.(ov);
    }
  }
  window.oceanSimVisuals={
    get:()=>({
      eclipse:simWorldPulse.curEclipse,comet:simWorldPulse.curComet,cometTeeth:simWorldPulse.curComet>1.05,
      drought:simWorldPulse.curDrought,flood:simWorldPulse.curFlood,
      snowpack:simWorldPulse.snowpack,plagueShare:simWorldPulse.plagueShare,quarantined:simWorldPulse.quarantined,
      unrest:simWorldPulse.unrest,famine:simWorldPulse.famine,storeFill:simWorldPulse.storeFill,
      fires:simWorldPulse.fires.length,pyres:simWorldPulse.pyres.length,festivals:simWorldPulse.festivals.length,
      airC:snowCover.airC??10,windDir:P.windDir,override:simWorldPulse.override?{...simWorldPulse.override}:null,
    }),
    setOverride(patch){
      simWorldPulse.override=patch?{...(simWorldPulse.override??{}),...patch}:null;
      stepSimWorldPulse(10);
      terrain?.tradeVessels?.setVisualOverride?.(simWorldPulse.override);
      return window.oceanSimVisuals.get();
    },
    clearOverride(){
      simWorldPulse.override=null;
      stepSimWorldPulse(10);
      terrain?.tradeVessels?.setVisualOverride?.(null);
      return window.oceanSimVisuals.get();
    },
  };

  const portDistOffScratch={x:0,z:0};
  function distToActivePortM(){
    const port=terrain?.port;
    if(!port)return Infinity;
    const off=terrain.getWorldOffset?.(portDistOffScratch)??portDistOffScratch;
    if(!terrain.getWorldOffset){off.x=0;off.z=0;}
    let best=Infinity;
    if(port.center&&Number.isFinite(port.center.x)&&Number.isFinite(port.center.z)){
      best=Math.hypot(port.center.x+off.x-boat.x,port.center.z+off.z-boat.z);
    }
    const wf=port.waterfront;
    if(wf)for(let i=0;i<wf.length;i++){
      const built=wf[i];
      if(!built)continue;
      const d=Math.hypot((built.x??0)+off.x-boat.x,(built.z??0)+off.z-boat.z);
      if(d<best)best=d;
    }
    const wk=port.works;
    if(wk)for(let i=0;i<wk.length;i++){
      const built=wk[i];
      if(!built)continue;
      const d=Math.hypot((built.x??0)+off.x-boat.x,(built.z??0)+off.z-boat.z);
      if(d<best)best=d;
    }
    return best;
  }
  // The sky follows the world in a career: where a living board keeps the land the ship lies off, the board's day (its
  // clear, overcast, rain, storm or snow); lying idle anywhere else, the ocean's climate there. Under way at sea the
  // passage drives it (js/voyage/passage.js createWeatherDriver). Not where the address set the weather, nor once the
  // weather controls are touched. The first weather of the page, and the board's first word while the land is still
  // coming, are laid at once with the ground as that weather leaves it; a later change of source comes on as a front.
  // The cloud field and the light follow in steps of their own (js/weather-state.js cloudFieldSky).
  function followWorldSky(dt,nowS){
    stepSimWorldPulse(dt);
    const owned=careerStore.owned();
    if(owned!==worldSkyOwned){worldSkyOwned=owned;syncWorldWeatherButton();} // a career begun or left: the button says so
    const world=worldSkyNow();
    worldSkyHeld=Boolean(world)&&world.key!=='sea';
    if(!world||!(dt>0))return;
    const fresh=world.key!==worldSkyKey,laying=fresh&&(worldSkyKey===null||nowS-worldSkyLaidAt<WORLD_SKY_LOADING_S);
    if(fresh){worldSkyKey=world.key;if(laying)worldSkyLaidAt=nowS;else worldSkyFrontUntil=nowS+WORLD_SKY_FRONT_S*3;}
    // the calendar runs at the voyage's rate, and the market's time-lapse on top of it in port
    const tau=nowS<worldSkyFrontUntil?WORLD_SKY_FRONT_S:weatherEaseSeconds((voyageCtl?.voyage?.rate??1)+Math.max(0,econTimeScale-1));
    easeSky(P,world.sky,laying?1:1-Math.exp(-dt/tau));
    // Smoothly align wind direction with the living simulation's meteorological wind azimuth when near port.
    if(!skyByHand&&world.key!=='sea'&&Number.isFinite(simWorldPulse.windRad)){
      const targetDeg=((simWorldPulse.windRad*180/Math.PI)%360+360)%360;
      const curDeg=((P.windDir%360)+360)%360;
      const diff=((targetDeg-curDeg+540)%360)-180;
      const alpha=laying?1:1-Math.exp(-dt/Math.max(tau,6));
      P.windDir=((curDeg+diff*alpha)%360+360)%360;
    }
    if(Number.isFinite(world.sky.frontKind)){
      P.frontKind=world.sky.frontKind;
      P.frontAzim=Number.isFinite(world.sky.frontBearing)?world.sky.frontBearing:NaN;
      P.frontDist=Number.isFinite(world.sky.frontDistanceKm)?world.sky.frontDistanceKm:NaN;
      P.stormDist=world.sky.frontKind>=2?Math.max(9,(world.sky.frontDistanceKm??12)+4):0;
    }
    const type=world.sky.precipitation??(Number.isFinite(snowCover.airC)?precipitationAt(snowCover.airC):P.precipitation??0); // the ocean's weather names no kind: the air's
    P.precipitation=type;
    if(laying)weather.settle(Math.min(1,Math.max(0,P.rain))*PRECIPITATION_WATER[type]);
  }
  function worldSkyNow(){
    const v=voyageCtl?.voyage;
    if(skyByHand||!v||!careerStore.owned())return null;
    const catchingUp=boardLife?.state==='alive'&&Number.isFinite(boardLife.wanted)&&boardLife.day<boardLife.wanted;
    const rawDay=boardLife?.state==='alive'&&distToActivePortM()<WORLD_SKY_BOARD_REACH_M?boardLife.status?.weather:null;
    // Never flash transient past days' weather onto today's sky while a fresh board is catching up to the opening day.
    const day=catchingUp&&!continuedCareer&&boardLife?.resumed==null?'clear':rawDay;
    const region=terrain?.region;
    if(day&&region){
      const sky=boardSky(day,snowCover.airC??10,worldSkyTarget);
      if(sky)return Object.assign(worldSkyPick,{key:'board:'+boardLife.port,sky});
    }
    return v.passive&&v.weather?Object.assign(worldSkyPick,{key:'sea',sky:v.weather}):null;
  }
  function hasLivePortContact(){
    return checkLivePortContact({
      moored:dockingBoarding.state.mooringPhase==='moored'&&dockingBoarding.state.mooringTargetKind!=='ship',
      ashore:Boolean(ashore.on),
      portCallOpen:Boolean(portPanel||document.getElementById('port-panel')),
      anchored:Boolean(anchor.active),
      distToPortM:distToActivePortM(),
    });
  }
  function isEconFastForward(){
    return econTimeScale>1||econStepTargetDay!==null;
  }
  function refreshBoardFabricIfReady(){
    if(!boardLife||boardLife.state!=='alive'||econFabricBusy||!terrain?.refreshBoardFabric)return Promise.resolve(false);
    econFabricBusy=true;
    return boardLife.board().then(nextBoard=>{
      econLastFabricDay=boardLife.day??econLastFabricDay;
      if(nextBoard)return terrain?.refreshBoardFabric?.(nextBoard);
      return false;
    }).catch(()=>false).finally(()=>{econFabricBusy=false;});
  }
  const econSimUI=bindEconSimControls(econSimDetails,{
    onRate:rate=>{setEconSimRate(rate);},
    onStep:days=>{stepEconSimDays(days);},
  });
  if(qs.get('econ')==='1')setPanelOpen(true);

  function setEconSimRate(rate){
    const next=Math.max(1,Number(rate)||1);
    econTimeScale=next;
    econSimUI?.syncRateUI(next);
    if(next>1){
      astronomy.setDate(new Date(gameDateMs()));
      caravanPlan.at=-Infinity;
      folkPlan.at=-Infinity;
    }
    return econTimeScale;
  }
  async function stepEconSimDays(days){
    const nDays=Number(days);
    if(!(nDays>0))return boardLife?.diagnostics?.(0)??null;
    const deltaMs=nDays*ECON_BOARD_DAY_MS;
    if(voyageCtl){
      voyageCtl.advanceCalendarOnly(deltaMs);
      if(careerStore.owned()&&voyageCtl.voyage){
        voyageCtl.voyage.keepSaved=true;
        voyageCtl.saveNow();
      }
    }else{
      astronomy.setDate(new Date(gameDateMs()+deltaMs));
    }
    astronomy.setDate(new Date(gameDateMs()));
    if(!boardLife||boardLife.state!=='alive')return null;
    boardLife.tick(gameDateMs());
    const targetDay=boardLife.wanted;
    econStepTargetDay=targetDay;
    econSimUI?.setCatchup(boardLife.day,targetDay,boardLife.busy);
    while(boardLife.state==='alive'&&(boardLife.day<targetDay||boardLife.busy)){
      boardLife.tick(gameDateMs());
      econSimUI?.setCatchup(boardLife.day,boardLife.wanted,boardLife.busy);
      await new Promise(r=>setTimeout(r,25));
    }
    econStepTargetDay=null;
    econSimUI?.setCatchup(boardLife.day,boardLife.wanted,false);
    syncBoardMarket();
    caravanPlan.at=-Infinity;
    folkPlan.at=-Infinity;
    armyPlan.at=-Infinity;armyPlan.day=-1;
    herdPlan.at=-Infinity;herdPlan.day=-1;
    tendCaravans(performance.now());
    tendFolk(performance.now());
    tendArmies(performance.now());
    tendHerds(performance.now());
    await refreshBoardFabricIfReady();
    const diag=await boardLife.diagnostics(0).catch(()=>null);
    if(diag){econLastDiag=diag;econSimUI?.setTelemetry(diag);}
    return diag;
  }
  function pollEconDiagnostics(now, force = false){
    if(!boardLife||boardLife.state!=='alive')return;
    econSimUI?.setCatchup(boardLife.day,boardLife.wanted,boardLife.busy);
    if(econTimeScale>1&&Number.isFinite(boardLife.day)){
      if(econLastFabricDay<0)econLastFabricDay=boardLife.day;
      else if(boardLife.day-econLastFabricDay>=7){
        econLastFabricDay=boardLife.day;
        syncBoardMarket();
        refreshBoardFabricIfReady();
      }
    }
    const panelVisible=!panel.classList.contains('hidden')&&Boolean(econSimDetails?.open);
    if((!force&&!panelVisible&&econTimeScale<=1)||econDiagBusy||(!force&&now-econLastDiagAt<650))return;
    econDiagBusy=true;
    econLastDiagAt=now;
    boardLife.diagnostics(0).then(diag=>{
      if(diag){econLastDiag=diag;econSimUI?.setTelemetry(diag);}
    }).catch(()=>{}).finally(()=>{econDiagBusy=false;});
  }
  window.oceanEconSim={
    get rate(){return econTimeScale;},
    setRate:setEconSimRate,
    stepDays:stepEconSimDays,
    getDiagnostics:(place=0)=>boardLife?.diagnostics?.(place)??Promise.resolve(econLastDiag),
  };

  let boardWakeDeferredFor=null;
  // Maps a port to its settlement index on the live Castle & Commons board (0 for the region's primary port).
  function resolveBoardPlaceIndex(port){
    const regionId=terrain?.region?.id;
    if(!regionId)return -1;
    if(!port||port.id===regionId)return 0;
    const places=terrain?.port?.country?.places;
    if(Array.isArray(places)){
      const targetName=String(port.name??'').split(' · ')[0].trim().toLowerCase();
      const found=places.find(pl=>String(pl?.name??'').trim().toLowerCase()===targetName);
      if(found&&Number.isInteger(found.si))return found.si;
    }
    return 0;
  }
  const CHRONICLE_THEATERS=Object.freeze({
    hormuz:         { ship:'dhow of Muscat',          origin:'Muscat',   craft:'damascened mail hauberk' },
    swahili:        { ship:'dhow of Muscat',          origin:'Aden',     craft:'carved ivory and mail' },
    maghreb:        { ship:'xebec of Tunis',          origin:'Tunis',    craft:'damascened mail hauberk' },
    ottoman:        { ship:'xebec of Tunis',          origin:'Izmir',    craft:'damascened mail hauberk' },
    indian:         { ship:'merchantman of Goa',      origin:'Muscat',   craft:'inlaid steel blade' },
    malay:          { ship:'merchantman of Malacca',  origin:'Calicut',  craft:'inlaid steel blade' },
    'east-asian':   { ship:'junk of Canton',          origin:'Canton',   craft:'fine silk brocade' },
    'west-african': { ship:'caravel of Santiago',     origin:'Santiago', craft:'cast brasswork' },
    brazil:         { ship:'nao of Lisbon',           origin:'Lisbon',   craft:null },
    'spanish-indies':{ ship:'galleon of Seville',     origin:'Seville',  craft:null },
  });
  function chronicleTheaterFor(region){
    if(!region)return null;
    const culture=regionalCultureForPort(region);
    if(CHRONICLE_THEATERS[culture])return culture;
    const lat=Number(region.latitude),lon=Number(region.longitude);
    if(Number.isFinite(lon)&&lon<-32){
      if(region.crown==='portugal'||(Number.isFinite(lat)&&lat<4&&lon>-55))return 'brazil';
      return 'spanish-indies';
    }
    return null;
  }
  function nearestRegionalPortNames(region,limit=6){
    const lat=Number(region?.latitude),lon=Number(region?.longitude);
    if(!Number.isFinite(lat)||!Number.isFinite(lon))return null;
    const selfId=String(region?.id||'').toLowerCase();
    const selfName=String(region?.name||'').split(' · ')[0].trim().toLowerCase();
    const scored=[];
    for(const p of HISTORICAL_1550_PORTS){
      if(!p||!Number.isFinite(p.latitude)||!Number.isFinite(p.longitude))continue;
      const pName=String(p.name||'').split(' · ')[0].trim();
      if(!pName||String(p.id||'').toLowerCase()===selfId||pName.toLowerCase()===selfName)continue;
      const km=careerGreatCircleKm(lat,lon,p.latitude,p.longitude);
      if(km>15&&km<3200)scored.push({name:pName,km});
    }
    scored.sort((a,b)=>a.km-b.km);
    const names=[];
    for(const s of scored){
      if(!names.includes(s.name))names.push(s.name);
      if(names.length>=limit)break;
    }
    return names.length?names:null;
  }
  function localizeBoardChronicle(rawText){
    let txt=String(rawText||'');
    const region=terrain?.region??null;
    const realPort=String(region?.name||'').split(' · ')[0].trim();
    const countryPlaces=Array.isArray(terrain?.port?.country?.places)
      ?terrain.port.country.places.map(pl=>String(pl?.name||'').trim()).filter(Boolean)
      :[];
    const bbPlaces=Array.isArray(terrain?.port?.city?.boardBuildings?.places)
      ?terrain.port.city.boardBuildings.places.map(p=>String(p||'').trim()).filter(Boolean)
      :[];
    const boardPlaces=countryPlaces.length?countryPlaces:bbPlaces;
    const seatAlias=String(boardPlaces[0]||boardLife?.town?.name||'').trim();
    if(realPort&&seatAlias&&seatAlias.toLowerCase()!==realPort.toLowerCase()&&seatAlias.length>=4){
      const esc=seatAlias.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
      txt=txt.replace(new RegExp(`\\b${esc}\\b`,'g'),realPort);
    }
    const theaterId=chronicleTheaterFor(region);
    const theater=theaterId?CHRONICLE_THEATERS[theaterId]:null;
    if(realPort){
      const regionalNeighbors=nearestRegionalPortNames(region,6);
      if(regionalNeighbors){
        for(let pi=1;pi<boardPlaces.length;pi++){
          const alias=boardPlaces[pi];
          if(!alias||alias.length<4||alias.toLowerCase()===realPort.toLowerCase())continue;
          const esc=alias.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
          txt=txt.replace(new RegExp(`\\b${esc}\\b`,'g'),regionalNeighbors[(pi-1)%regionalNeighbors.length]);
        }
        // Catch procedural Italian/Iberian compound placeholders ("Porto Pino", "Porto Cedro", "Vado de Nogal")
        txt=txt.replace(/\b(?:Porto|Vado de|Borgo)\s+(?:Pino|Cedro|Real|Urso|Nogal|Olmo|Rovere|Vento)\b/g,regionalNeighbors[0]);
      }
    }
    if(theater){
      txt=txt.replace(/\bcarrack (?:of|from) (?:Bruges|Antwerp|Lübeck|Hamburg|Bordeaux|La Rochelle|Genoa|Venice|Cádiz|Cadiz|Lisbon|Seville|London|Amsterdam|Setúbal|Setubal|Porto|Faro|Vigo|Marseille|Naples|Palermo|Bristol|Plymouth|Rotterdam)\b/gi,theater.ship);
      txt=txt.replace(/\bfrom (?:Genoa|Venice|Bruges|Antwerp|Lübeck|Hamburg|Bordeaux|La Rochelle|Cádiz|Cadiz|Lisbon|Seville|London|Amsterdam|Bristol|Setúbal|Setubal|Porto|Faro|Vigo|Marseille|Naples|Palermo|Bristol|Plymouth|Rotterdam)\b/gi,`from ${theater.origin}`);
    }
    // Clean C&C economic modifier ("completes a paid ...") and localize medieval plate armour outside Europe/Americas.
    txt=txt.replace(/\bcompletes a paid\b/gi,'completes a');
    if(theater?.craft){
      const craft=theaterId==='east-asian'&&Number(region?.longitude)>=126?'lacquered armour':theater.craft;
      txt=txt.replace(/\bplate armour\b/gi,craft);
    }
    return txt;
  }
  function wakeBoard(){
    if(boardLife||qs.get('boardLife')==='off')return;
    // On iOS Safari, thawing a 15 MB full-kingdom Castle & Commons .world consumes ~1.2-1.4 GB inside the shared
    // WebContent Jetsam ceiling; skip the background worker by default on iOS (opt-in via ?boardLife=on). All 3D
    // city buildings, townsfolk, trade ships, river barges, herds, vineyards, and port trading run from the baked pack.
    if(isIOS&&qs.get('boardLife')!=='on')return;
    const activeTerrain=terrain;
    if(isMobile&&activeTerrain?.sceneryReady&&boardWakeDeferredFor!==activeTerrain){
      boardWakeDeferredFor=activeTerrain;
      Promise.resolve(activeTerrain.sceneryReady).catch(()=>{}).then(()=>{
        setTimeout(()=>{
          if(terrain===activeTerrain&&!boardLife)wakeBoard();
        },300);
      });
      return;
    }
    const region=activeTerrain?.region,pack=window.oceanLand?.pack;
    let baked=region&&pack?.board?bakedBoardFor(region):null;
    let runtimeFounded=false;
    if(!baked?.world&&region&&pack?.heights&&pack?.port&&qs.get('board')!=='off'&&!castleDuel.active){
      baked=runtimeBoardFor({region,heights:pack.surveyHeights??pack.heights,port:pack.port});
      runtimeFounded=Boolean(baked);
    }
    if(!baked?.world&&!runtimeFounded)return;
    // The model is taken up from the kept world the land was laid from, or founded here when unbaked; it is kept as it lives.
    // On mobile / iOS Safari, run the board worker on CPU (`gpu: false`) so it never spawns a second WebGPU device
    // or 15 duplicate Metal compute pipelines inside WebKit's shared Jetsam memory ceiling.
    boardLife=createBoardLife({baked,gpu:!isMobile,
      kept:()=>BOARD_KEPT?(runtimeFounded?keptBoard(baked.port,baked.year,{clock:boardKeepClock()}):baked.lived?keptBoard(baked.port,baked.year,{clock:boardKeepClock()}).then(left=>left?.day===baked.lived.day?left:null):null):null,
      keep:record=>BOARD_KEPT?keepBoard({...record,clock:boardKeepClock()}):false,
      keepDirect:({port,year,program})=>BOARD_KEPT?boardKeepDescriptor({port,year,program,clock:boardKeepClock()}):null,
      // Fresh careers open on a sunny fair-weather morning; saved/continued careers keep their living world's weather.
      openingWeather:continuedCareer?null:'clear',
      // The port's climate, which the realm's rain, snow and snowpack follow (staged passage 'climate-weather-day').
      climate:()=>activeTerrain?.discovery?.climate??(Number.isFinite(baked.region?.latitude)?estimateLocalClimateProfile(baked.region.latitude,baked.region.longitude,baked.region):null),
      onFounded:async nextBoard=>{
        if(!nextBoard||terrain!==activeTerrain)return;
        if(!window.oceanLand?.pack?.board)await activeTerrain.refreshBoardFabric?.(nextBoard);
        if(activeTerrain?.port){activeTerrain.port.caravanPeople=null;activeTerrain.port.streetsTown=null;}
        activePortRef=null;
        folkPlan.at=-Infinity;folkPlan.day=-1;
        caravanPlan.at=-Infinity;
      },
      onNews:lines=>{
        recordBoardHistoricalLog();
        if(!hasLivePortContact()){
          for(const l of lines)missedQuayNews.push(l);
          if(missedQuayNews.length>16)missedQuayNews.splice(0,missedQuayNews.length-16);
          return;
        }
        captureLivePortIntel();
        const now=performance.now();if(now-boardToldAt<45000)return;
        const line=lines.findLast(entry=>entry.cat!=='trade')??lines[lines.length-1];
        if(line){
          // Suppress European C&C town chronicles at unfounded coves (e.g., Nagasaki before 1571).
          if(terrain?.port&&terrain.port.founded===false&&!terrain.port.indigenous)return;
          boardToldAt=now;
          voyageCtl?.showToast?.(line.date+'. '+localizeBoardChronicle(line.text),8);
        }
      },
      onNewsAll:lines=>{
        recordBoardHistoricalLog();
        if(!hasLivePortContact())return;
        captureLivePortIntel();
        storyteller?.tell({kind:'news',lines:lines.slice(-6).map(entry=>entry.date+': '+localizeBoardChronicle(entry.text))});
      },
      onState:state=>{
        if(state==='alive'){
          econLastFabricDay=boardLife.day??0;
          mateEmbark();
          syncBoardMarket();
          recordBoardHistoricalLog();
          if(hasLivePortContact())captureLivePortIntel();
          caravanPlan.frames=0;caravanPlan.at=-Infinity;tendCaravans(performance.now());
          armyPlan.frames=0;armyPlan.at=-Infinity;armyPlan.day=-1;tendArmies(performance.now());
          herdPlan.frames=0;herdPlan.at=-Infinity;herdPlan.day=-1;tendHerds(performance.now());
          pollEconDiagnostics(performance.now(),true);
        }
      }});
    window.oceanBoard=boardLife;boardLife.start();
  }
  function syncBoardMarket(){
    if(boardLife?.state!=='alive'||!careerPort)return;
    const regionId=terrain?.region?.id;
    if(!regionId)return;
    const activePort=careerPort.here;
    const place=resolveBoardPlaceIndex(activePort);
    boardLife.market(place>=0?place:0).then(market=>{
      if(market&&terrain?.region?.id===regionId){
        recordBoardHistoricalLog(market);
        if(hasLivePortContact()){
          careerPort.setBoardMarket(regionId,market);
          if(activePort?.id&&activePort.id!==regionId)careerPort.setBoardMarket(activePort.id,market);
          portPanel?.refresh?.();
          refreshArrivalDebrief?.();
          captureLivePortIntel();
        }
      }
    }).catch(()=>{});
  }
  // Whoever is about a founded port (across Lisboa, Cacilhas, and every settlement on the board) is one of its model's
  // people. The model allocates residents dynamically across all settlements prioritizing camera proximity so every town
  // stays alive and flying into any secondary settlement fills its streets immediately. js/board-folk.js makes that plan
  // the walkers the GPU already walks, laid asynchronously in bounded 2.5 ms slices and never by the frame, then merges
  // GPU-phase-locked road caravan drivers & riders cleanly ahead of town walkers.
  const FOLK_MOST=/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)?240:640,FOLK_EYE_MOVED_M=120,FOLK_SETTLEMENT_JUMP_M=450,FOLK_DAY_WAIT_MS=30000,FOLK_EYE_WAIT_MS=8000,FOLK_JUMP_WAIT_MS=1500,FOLK_CHECK_FRAMES=30;
  const folkPlan={asking:false,day:-1,x:NaN,z:NaN,at:-Infinity,frames:0,laidMs:0,laid:0,kept:new Map(),keptFor:null,solids:null,settlements:[]};
  let pendingStreetsRefreshPort=null;
  function applyPortStreets(port){
    if(!port)return;
    const townStreets=port.streetsTown??port.streetsOwn??port.streets;
    if(!townStreets)return;
    port.streets=port.caravanPeople?.people>0&&typeof mergeStreetPeople==='function'
      ?mergeStreetPeople(townStreets,port.caravanPeople,{prepend:true})
      :townStreets;
    // Never rebuild the GPU townsfolk fates buffer mid-conversation (that would wipe fate.clock
    // and snap an engaged speaker back onto their schedule!). Flush cleanly once dismissed.
    if(engagedNpc?.kind==='town'){
      pendingStreetsRefreshPort=port;
      return;
    }
    pendingStreetsRefreshPort=null;
    townsfolk?.refresh?.(port);
  }
  // During fast voyage warp (>10x) or far offshore (>7 km from the port's base region), defer heavy port-interior
  // board-worker snapshots (townsfolk routes, caravan detours, armies, pasture herds) so Worker.onmessage never
  // hitches ocean sailing or landfall streaming; stagger their catch-up cleanly once slowing/closing the coast.
  let boardDetailWasDeferred=false;
  function isBoardDetailDeferred(){
    if(isEconFastForward()){boardDetailWasDeferred=false;return false;}
    let deferred=(voyageCtl?.voyage?.rate??1)>10;
    if(!deferred){
      const reg=terrain?.baseRegion;
      if(reg){
        const off=terrain.getWorldOffset?.()??{x:0,z:0};
        const dx=frameF[16]-(reg.x+off.x),dz=frameF[18]-(reg.z+off.z);
        if(Math.hypot(dx,dz)>7000)deferred=true;
      }
    }
    if(deferred){
      boardDetailWasDeferred=true;
      return true;
    }
    if(boardDetailWasDeferred){
      boardDetailWasDeferred=false;
      const t=performance.now();
      // Stagger wake-up across separate seconds so caravans, folk, armies, and herds never collide on frame 0 of deck watch.
      folkPlan.at=t-FOLK_DAY_WAIT_MS+700;
      caravanPlan.at=t-CARAVAN_WAIT_MS+1600;
      armyPlan.at=t-ARMY_WAIT_MS+2600;
      herdPlan.at=t-5000+3400;
    }
    return false;
  }
  function tendFolk(now){
    const fastEcon=isEconFastForward();
    if(isBoardDetailDeferred()||engagedNpc?.kind==='town')return;
    const checkEvery=fastEcon?8:FOLK_CHECK_FRAMES;
    const dayWaitMs=fastEcon?350:FOLK_DAY_WAIT_MS;
    if(folkPlan.frames++%checkEvery||folkPlan.asking||boardLife?.state!=='alive')return;
    const port=townsfolk?.port;
    if(!port||port!==terrain?.port)return;
    const base=port.streetsOwn??=port.streets;
    if(!base?.window)return;
    const region=terrain.baseRegion,offset=terrain.getWorldOffset(),x=frameF[16]-offset.x-region.x,z=frameF[18]-offset.z-region.z,since=now-folkPlan.at;
    if(port.streetsTown?.folk||port.streets?.folk){
      const eyeDist=Math.hypot(x-folkPlan.x,z-folkPlan.z);
      const turned=boardLife.day!==folkPlan.day&&since>dayWaitMs;
      const moved=eyeDist>FOLK_SETTLEMENT_JUMP_M
        ?since>(fastEcon?350:FOLK_JUMP_WAIT_MS)
        :eyeDist>FOLK_EYE_MOVED_M&&since>(fastEcon?350:FOLK_EYE_WAIT_MS);
      if(!turned&&!moved)return;
    }else if(since<(fastEcon?350:FOLK_EYE_WAIT_MS))return;
    folkPlan.asking=true;
    boardLife.folk('all',{focus:{x,z},most:FOLK_MOST,others:base.people}).then(async plan=>{
      if(terrain?.port!==port||townsfolk.port!==port)return;
      const began=performance.now();
      const cityRef=port?.city??null;
      if(folkPlan.keptFor!==base||folkPlan.solidsCity!==cityRef){folkPlan.keptFor=base;folkPlan.solidsCity=cityRef;folkPlan.kept.clear();folkPlan.solids=townSolids(port,0.8,{cityMargin:0.35});}
      // Whoever stands a post of the port's forts today walks no street.
      const garrison=port.garrison,posted=garrison?.watch?garrison.posted??=new Set(garrison.soldiers.map(s=>s.soul?.id).filter(id=>id!=null)):null,away=firstMate?new Set([...(posted??[]),firstMate.id]):posted;
      const bridges=terrain.bridges??[];
      const nextStreets=await boardFolkStreetsAsync(
        {
          plan,origin:region,
          heightAt:(px,pz)=>terrain.groundSample(px+offset.x,pz+offset.z),
          onDeckAt:(px,pz)=>terrain.isOnDeckAt?.(px+offset.x,pz+offset.z)??false,
          bridgeAt:(px,pz)=>bridgeSurfaceAt(px,pz,bridges,{captureMargin:1.8}),
          inlandWaterAt:(px,pz)=>terrain.inlandWaterAt?.(px+offset.x,pz+offset.z)??null,
          furniture:port.furniture??null,
          base,kept:folkPlan.kept,blocked:folkPlan.solids,away,
        },
        {budgetMs:2.5,isCancelled:()=>terrain?.port!==port||townsfolk.port!==port},
      );
      if(!nextStreets||terrain?.port!==port||townsfolk.port!==port)return;
      port.streetsTown=nextStreets;
      applyPortStreets(port);
      Object.assign(folkPlan,{day:plan.day,x,z,at:performance.now(),laidMs:performance.now()-began,laid:folkPlan.laid+1,settlements:plan.settlements??[]});
    }).catch(error=>{console.warn('The board\'s townsfolk:',error);folkPlan.at=performance.now();}).finally(()=>{folkPlan.asking=false;});
  }
  // The model's caravans on its roads: carts behind their oxen, and droves of beasts, each where the model's own closed
  // form puts it (the share of its road its days have run). They are asked again when the model's day turns and laid as
  // seeds of the herds' GPU pass; the frame only tells that pass the day, with its fraction, and how fast days pass.
  const CARAVAN_CHECK_FRAMES=45,CARAVAN_WAIT_MS=4000;
  const caravanPlan={asking:false,day:-1,at:-Infinity,frames:0,count:0,seen:null,lastMs:NaN,lastDay:NaN,rate:0,lastList:[],origin:{x:0,z:0},roadFp:'',roadPort:null,solidsPort:null,solidsCity:null,solids:null,samplerTerrain:null,samplerBridges:null,samplerOffX:NaN,samplerOffZ:NaN,heightAt:null,inlandWaterAt:null,bridgeAt:null};
  function tendCaravans(now){
    const fastEcon=isEconFastForward();
    if(isBoardDetailDeferred())return;
    const urgentMaritime=Boolean(terrain?.tradeVessels?.consumeDirtySync?.());
    if(urgentMaritime&&boardLife?.state==='alive'&&terrain?.tradeVessels){
      boardLife.setMaritimeReport?.(terrain.tradeVessels.getMaritimeReport());
    }
    const checkEvery=fastEcon?8:CARAVAN_CHECK_FRAMES;
    const waitMs=fastEcon?350:CARAVAN_WAIT_MS;
    if((caravanPlan.frames++%checkEvery)||caravanPlan.asking||boardLife?.state!=='alive')return;
    const herds=terrain?.herds;
    if(!herds)return;
    const tv=terrain?.tradeVessels??null;
    // If tradeVessels finished initializing asynchronously AFTER herds already synced the current board day,
    // replay the cached board snapshot immediately instead of leaving synthetic traffic until the next day turn!
    if(tv&&caravanPlan.seenVessels!==tv&&caravanPlan.lastAnswer&&caravanPlan.origin){
      const region=terrain.baseRegion;
      tv.setTraffic(caravanPlan.lastAnswer,caravanPlan.origin,terrain?.port?.country?.riverReaches??[],terrain?.port?.country?.places??[],{heights:window.oceanLand?.pack?.heights,region,port:terrain?.port,terrain,bridges:terrain.bridges??[]});
      caravanPlan.seenVessels=tv;
    }
    if(boardLife.day===caravanPlan.day&&caravanPlan.seen===herds||now-caravanPlan.at<waitMs)return;
    caravanPlan.asking=true;
    boardLife.caravans().then(answer=>{
      updateSimWorldPulse(answer);
      if(terrain?.herds!==herds)return;
      const region=terrain.baseRegion;
      const offset=terrain.getWorldOffset?.()??{x:0,z:0};
      const bridges=terrain.bridges??[];
      const list=answer?.list??[];
      const riders=answer?.riders??[];
      const origin={x:region.x,z:region.z};
      const port=terrain?.port;
      const indigenous=port?portFolkCulture(port)!=null:false;
      if(caravanPlan.samplerTerrain!==terrain||caravanPlan.samplerBridges!==bridges){
        caravanPlan.samplerTerrain=terrain;
        caravanPlan.samplerBridges=bridges;
        caravanPlan.samplerOffX=0;
        caravanPlan.samplerOffZ=0;
        const tRef=terrain;
        caravanPlan.heightAt=(px,pz)=>{const w=tRef.getWorldOffset?.()??{x:0,z:0};return tRef.groundSample(px+w.x,pz+w.z);};
        caravanPlan.inlandWaterAt=(px,pz)=>{const w=tRef.getWorldOffset?.()??{x:0,z:0};return tRef.inlandWaterAt?.(px+w.x,pz+w.z)??null;};
        caravanPlan.bridgeAt=(px,pz)=>bridgeSurfaceAt(px,pz,bridges,{captureMargin:1.8});
      }
      const {heightAt,inlandWaterAt,bridgeAt}=caravanPlan;
      const plowTeams=port&&typeof buildOxPlowCaravans==='function'
        ?buildOxPlowCaravans(port,{origin,indigenous,heightAt,inlandWaterAt})
        :[];
      const combinedRoad=[...list,...riders,...plowTeams];
      const furniture=port?.furniture??null;
      const carCityRef=port?.city??null;
      if(caravanPlan.solidsPort!==port||caravanPlan.solidsCity!==carCityRef){
        caravanPlan.solidsPort=port??null;
        caravanPlan.solidsCity=carCityRef;
        caravanPlan.solids=port?townSolids(port,0.8,{cityMargin:0.55}):null;
      }
      const solids=caravanPlan.solids;
      // Caravans live in terrain-local coordinates (origin = baseRegion); keep roadCaravanFingerprint invariant to
      // GPU worldOffset so sliding land under warp never busts the caravan route cache.
      const roadFp=roadCaravanFingerprint(combinedRoad,origin,bridges,{indigenous,offsetX:0,offsetZ:0,furniture,solids});
      const roadChanged=caravanPlan.seen!==herds||caravanPlan.roadPort!==port||caravanPlan.roadFp!==roadFp;
      if(roadChanged){
        herds.setCaravans(combinedRoad,origin,bridges,{heightAt,inlandWaterAt,bridgeAt,furniture,solids});
        if(port){
          if(!port.streetsOwn&&port.streets)port.streetsOwn=port.streets;
          const caravanPeople=typeof caravanPeopleWaySeeds==='function'
            ?caravanPeopleWaySeeds(combinedRoad,origin,bridges,{heightAt,inlandWaterAt,bridgeAt,furniture,solids,indigenous})
            :null;
          const nextCaravanPeople=caravanPeople?.people>0?caravanPeople:null;
          const hadCaravanPeople=Boolean(port.caravanPeople?.people>0);
          port.caravanPeople=nextCaravanPeople;
          if(nextCaravanPeople||hadCaravanPeople)applyPortStreets(port);
        }
        caravanPlan.roadFp=roadFp;
        caravanPlan.roadPort=port;
      }
      const tvNow=terrain?.tradeVessels??null;
      tvNow?.setTraffic(answer,origin,terrain?.port?.country?.riverReaches??[],terrain?.port?.country?.places??[],{heights:window.oceanLand?.pack?.heights,region,port:terrain?.port,terrain,bridges});
      Object.assign(caravanPlan,{day:answer?.day??boardLife.day,count:combinedRoad.length,seen:herds,seenVessels:tvNow,at:performance.now(),lastList:combinedRoad,lastAnswer:answer,origin});
      syncBoardMarket();
    }).catch(error=>{console.warn('The board\'s caravans:',error);caravanPlan.at=performance.now();}).finally(()=>{caravanPlan.asking=false;});
  }
  // Real standing and field armies from the Castle & Commons simulation (js/board-armies.js).
  const ARMY_CHECK_FRAMES=45,ARMY_WAIT_MS=5000;
  const armyPlan={asking:false,day:-1,at:-Infinity,frames:0,seen:null,streetsRef:null,streetsWays:0};
  function tendArmies(now){
    const fastEcon=isEconFastForward();
    if(isBoardDetailDeferred())return;
    const checkEvery=fastEcon?10:ARMY_CHECK_FRAMES;
    const waitMs=fastEcon?350:ARMY_WAIT_MS;
    if(!boardArmies||!terrain?.baseRegion||boardLife?.state!=='alive'||armyPlan.asking)return;
    const curStreets=terrain?.port?.streets??null;
    const curWays=(curStreets?.allWays?.length??curStreets?.ways?.length??0);
    const streetsChanged=curStreets!==armyPlan.streetsRef||curWays!==armyPlan.streetsWays;
    if(armyPlan.seen===boardArmies&&boardLife.day===armyPlan.day&&!streetsChanged)return;
    if(!streetsChanged&&(armyPlan.frames++%checkEvery)&&armyPlan.day>=0)return;
    if(!streetsChanged&&now-armyPlan.at<waitMs&&armyPlan.day>=0)return;
    if(typeof boardLife.armies!=='function')return;
    armyPlan.asking=true;
    boardLife.armies().then(snap=>{
      if(!boardArmies||!terrain?.baseRegion)return;
      const region=terrain.baseRegion;
      const tRef=terrain;
      const bridges=tRef.bridges??[];
      const liveStreets=tRef?.port?.streets??null;
      boardArmies.setArmies(snap,{
        origin:{x:region.x,z:region.z},
        groundAt:(x,z)=>{const w=tRef.getWorldOffset?.()??{x:0,z:0};return tRef.groundSample(x+w.x,z+w.z);},
        inlandWaterAt:(x,z)=>{const w=tRef.getWorldOffset?.()??{x:0,z:0};return tRef.inlandWaterAt?.(x+w.x,z+w.z)??null;},
        bridgeAt:(x,z)=>bridgeSurfaceAt(x,z,bridges,{captureMargin:1.8}),
        places:tRef?.port?.country?.places??null,
        furniture:tRef?.port?.furniture??null,
        solids:tRef?.port?townSolids(tRef.port,0.8,{includeFurniture:true,cityMargin:0.45}):null,
        streets:liveStreets,
        // The dress of the land's own peoples, for the hosts of their earthen towns.
        indigenousCulture:tRef?.port?.indigenousSettlement?.cultureId??resolveIndigenousCultureRegion(region.latitude,region.longitude)?.id??null,
      });
      armyPlan.day=snap?.day??boardLife.day;
      armyPlan.seen=boardArmies;
      armyPlan.streetsRef=liveStreets;
      armyPlan.streetsWays=(liveStreets?.allWays?.length??liveStreets?.ways?.length??0);
      armyPlan.at=performance.now();
    }).catch(error=>{console.warn('The board\'s armies:',error);armyPlan.at=performance.now();}).finally(()=>{armyPlan.asking=false;});
  }
  // Real pasture livestock from Castle & Commons (`s.stores` / `s._owners`), synced without rebuilding the city.
  const herdPlan={asking:false,day:-1,at:-Infinity,frames:0,seen:null,count:0};
  function tendHerds(now){
    if(isBoardDetailDeferred())return;
    const herds=terrain?.herds;
    if(!herds||!terrain?.syncHerdsFromBoard||boardLife?.state!=='alive'||herdPlan.asking)return;
    if(herdPlan.seen===herds&&boardLife.day===herdPlan.day)return;
    if((herdPlan.frames++%45)&&herdPlan.day>=0)return;
    if(now-herdPlan.at<5000&&herdPlan.day>=0)return;
    if(typeof boardLife.herds!=='function')return;
    herdPlan.asking=true;
    boardLife.herds().then(snap=>{
      if(terrain?.herds!==herds)return;
      const placed=terrain.syncHerdsFromBoard(snap);
      herdPlan.day=snap?.day??boardLife.day;
      herdPlan.seen=herds;
      herdPlan.count=placed;
      herdPlan.at=performance.now();
    }).catch(error=>{console.warn('The board\'s herds:',error);herdPlan.at=performance.now();}).finally(()=>{herdPlan.asking=false;});
  }
  function caravanClock(dateMs){
    const herds=terrain?.herds,day=boardLife?.dayAt?.(dateMs);
    if(!herds||!Number.isFinite(day))return;
    const now=performance.now();
    if(Number.isFinite(caravanPlan.lastMs)&&now>caravanPlan.lastMs){
      // How many of the model's days pass in a second of play, smoothed over a few seconds so warp eases in and out.
      const seen=Math.max(0,(day-caravanPlan.lastDay)/((now-caravanPlan.lastMs)/1000)),k=Math.min(1,(now-caravanPlan.lastMs)/2500);
      caravanPlan.rate+=(seen-caravanPlan.rate)*k;
    }
    caravanPlan.lastMs=now;caravanPlan.lastDay=day;
    // While the model is still living the days it is behind the calendar, its caravans are where its own day puts them.
    const lived=boardLife.day,shown=day>=lived+1?lived+(day-Math.floor(day)):day;
    herds.setBoardClock(shown,caravanPlan.rate);
    terrain?.tradeVessels?.setBoardClock(shown,caravanPlan.rate,frameF[19]);
  }
  function locateActiveCaravans(){
    const origin=caravanPlan.origin||{x:0,z:0};
    const lived=boardLife?.day??caravanPlan.day;
    const curDay=Number.isFinite(caravanPlan.lastDay)?(caravanPlan.lastDay>=lived+1?lived+(caravanPlan.lastDay-Math.floor(caravanPlan.lastDay)):caravanPlan.lastDay):lived;
    const t=frameF[19]||0;
    const cHash=(a,b)=>{
      let h=Math.imul(a^0x9e3779b9,0x85ebca6b)^Math.imul(b+0x7f4a7c15,0xc2b2ae35);
      h=Math.imul(h^(h>>>15),0x2c1b3c6d);h^=h>>>12;
      return (h>>>0)/4294967296;
    };
    const coachGoods=new Set(['cloth','silk','spice','spices','silver','gold','jewels','luxury','tools','books','glass','merchants','passenger','passengers','envoys']);
    const oxCartGoods=new Set(['timber','wood','ore','iron','stone','wine','oil','pottery','char','hay']);
    const droveGoods=new Set(['sheep','cattle','swine','horses']);
    const out=[];
    for(const c of caravanPlan.lastList??[]){
      if(!c||!Array.isArray(c.points)||c.points.length<4||!(c.arrive>c.depart))continue;
      const pts=[];let totalLen=0;
      for(let i=0;i+1<c.points.length;i+=2){
        const wx=origin.x+c.points[i],wz=origin.z+c.points[i+1];
        if(pts.length){
          const step=Math.hypot(wx-pts[pts.length-1].x,wz-pts[pts.length-1].z);
          if(step<0.05)continue;
          totalLen+=step;
        }
        pts.push({x:wx,z:wz,acc:totalLen});
      }
      if(pts.length<2||totalLen<1)continue;
      const key=[...String(c.key)].reduce((h,ch)=>(Math.imul(h,31)+ch.charCodeAt(0))|0,7);
      const rawPhase=Number(c.phaseOffset);
      const phaseWrap=Number.isFinite(rawPhase)?(((rawPhase%1)+1)%1):0;
      const phaseOffset=Math.max(0,Math.min(0.9999,phaseWrap*0.9999));
      const days=Math.max(c.arrive-c.depart,1e-3);
      const share=Math.max(0,Math.min(1,(curDay-c.depart)/days));
      const phaseShare=((share+phaseOffset)%1+1)%1;
      const calSpeed=totalLen/days*(caravanPlan.rate||0);
      const paceFloor=Math.max(0,0.92-calSpeed);
      const cycle=Math.max(totalLen+48,1);
      const headDist=calSpeed<0.92&&totalLen>1?((phaseShare*totalLen+paceFloor*t)%cycle+cycle)%cycle:phaseShare*totalLen;
      const good=String(c.good??'');
      const isDrove=droveGoods.has(good)&&(c.drove===true||(c.drove!==false&&(c.qty??0)>=6&&!c.carts));
      const behind0=isDrove?1.2+cHash(key,1)*1.2:cHash(key,0)*3;
      const anchorRolled=headDist-behind0;
      const clamped=Math.max(0,Math.min(totalLen,anchorRolled));
      let px=pts[0].x,pz=pts[0].z,dx=0,dz=1;
      for(let i=1;i<pts.length;i++){
        if(pts[i].acc>=clamped||i===pts.length-1){
          const a=pts[i-1],b=pts[i],seg=Math.max(1e-4,b.acc-a.acc),u=Math.max(0,Math.min(1,(clamped-a.acc)/seg));
          px=a.x+(b.x-a.x)*u;pz=a.z+(b.z-a.z)*u;
          dx=(b.x-a.x)/seg;dz=(b.z-a.z)/seg;break;
        }
      }
      const roll=cHash(key,5);
      const vehicleKind=isDrove?'drove':((coachGoods.has(good)&&roll<0.88)||(!oxCartGoods.has(good)&&roll<0.16))?'coach':(oxCartGoods.has(good)?roll<0.52:roll<0.44)?'ox-cart':'wagon';
      const groundY=terrain?.groundSample?.(px,pz)??0;
      const visible=c.mode==='cart'&&anchorRolled>0.5&&anchorRolled+4.05<totalLen-0.5&&groundY>=0.32;
      out.push({key:c.key,mode:c.mode,good:c.good,qty:c.qty,carts:c.carts??1,vehicleKind,visible,dx,dz,x:px,y:groundY,z:pz,progress:clamped/totalLen});
    }
    out.sort((a,b)=>(a.mode==='cart'?0:1)-(b.mode==='cart'?0:1));
    return out;
  }
  window.oceanCaravans={get plan(){return {...caravanPlan,seen:undefined};},get travellers(){return terrain?.herds?.travellers??0;},ground:(x,z)=>terrain?.groundSample(x,z)??null,locate:locateActiveCaravans,vessels:()=>terrain?.tradeVessels?.locate?.()??[]};
  window.oceanTradeVessels={get count(){return terrain?.tradeVessels?.count??0;},get deckCrewCount(){return terrain?.tradeVessels?.deckCrewCount??0;},get deckCrew(){return terrain?.tradeVessels?.deckCrew??null;},get continuum(){return terrain?.tradeVessels?.continuum??null;},peopleDraws:()=>terrain?.tradeVessels?.peopleDraws?.()??[],locate:()=>terrain?.tradeVessels?.locate?.()??[],report:()=>terrain?.tradeVessels?.getMaritimeReport?.()??null};
  // Where walker `index` of the town in sight is now, as the GPU walks them (the same clock and sun), or null.
  const folkStride={position:{x:0,y:0,z:0},walked:0,stopped:false,cycle:0,back:false};
  let folkWords=null,folkWordsOf=null;
  function folkWalker(streets,index){
    if(folkWordsOf!==streets.walkers){folkWordsOf=streets.walkers;folkWords=new Uint32Array(streets.walkers.buffer,streets.walkers.byteOffset,streets.walkers.length);}
    return townWalkerStride(streets,index,frameF[19],frameF[33],folkStride,folkWords);
  }
  const folkSeen=()=>{const streets=townsfolk?.port?.streets;return streets?.souls?streets:null;};
  // Where they stand on the screen, in the canvas's own pixels, and how tall they stand there; null if out of sight.
  const FOLK_HEIGHT_M=1.75,FOLK_LEAST_PX=9,FOLK_REACH_PX=12;
  function folkStandsAt(px,py,pz,rect){
    const f=frameF,x=px-f[16],y=py+FOLK_HEIGHT_M*.5-f[17],z=pz-f[18],w=f[3]*x+f[7]*y+f[11]*z+f[15];
    if(!(w>.2))return null;
    const nx=(f[0]*x+f[4]*y+f[8]*z+f[12])/w,ny=(f[1]*x+f[5]*y+f[9]*z+f[13])/w;
    if(Math.abs(nx)>1||Math.abs(ny)>1)return null;
    return {x:(nx*.5+.5)*rect.width,y:(.5-ny*.5)*rect.height,tall:FOLK_HEIGHT_M*rect.height/(2*Math.hypot(f[24],f[25],f[26])*w),depth:w};
  }
  function folkOnScreen(streets,index,rect,off=terrain?.getWorldOffset?.()??{x:0,z:0}){
    const stride=folkWalker(streets,index);
    if(!stride)return null;
    const seen=folkStandsAt(stride.position.x+off.x,stride.position.y,stride.position.z+off.z,rect);
    if(seen)seen.stride=stride;
    return seen;
  }
  // Those at the port's posts are the model's people too: its forts are manned from the model's own roll of the
  // place (js/crew.js), each figure one of its soldiers or of its watch, named and asked after as the townsfolk are.
  const watchSeen=()=>{const garrison=fortSoldiers?.state;return garrison?.watch&&garrison.port===terrain?.port?garrison.soldiers:null;};
  const watchOnScreen=(s,rect)=>s.soul&&s.visible!==false&&s.casualtyState!=='fallen'?folkStandsAt(s.position[0],s.position[1],s.position[2],rect):null;
  const armyFolkSeen=()=>{const list=boardArmies?.locate?.();return list?.length?list:null;};
  const armyDoing=(a)=>a?.dutyLabel?`${a.dutyLabel} — ${a.hostName}`:`Serving in ${a.hostName}${a.state&&a.state!=='idle'?' ('+a.state+')':''}`;
  const armyFolkOnScreen=(s,rect,off)=>s.soul&&s.visible!==false?folkStandsAt(s.position[0]+off.x,s.position[1],s.position[2]+off.z,rect):null;
  const shipFolkSeen=()=>{const vs=terrain?.tradeVessels?.locate?.();if(!vs?.length)return null;const out=[];for(const v of vs)for(const d of v.deckPeople??[])out.push(d);return out.length?out:null;};
  const shipFolkOnScreen=(d,rect,off)=>d.soul?folkStandsAt(d.x+off.x,d.y,d.z+off.z,rect):null;
  const ownDeckCrewWorld=s=>{
    const hd=vessels[0]?.hullData;if(!hd||!s?.position)return null;
    const x=s.position[0],y=s.position[1],z=s.position[2];
    return [hd[16]+hd[0]*x+hd[4]*y-hd[8]*z,hd[17]+hd[1]*x+hd[5]*y-hd[9]*z,hd[18]+hd[2]*x+hd[6]*y-hd[10]*z];
  };
  const ownDeckCrewSeen=()=>ashore.on?null:(vessels[0]?.crew?.state?.crew??null);
  const anyFolkActive=()=>Boolean(folkSeen()||watchSeen()||armyFolkSeen()||mateAshore?.figure?.visible||ownDeckCrewSeen()?.length||(terrain?.tradeVessels?.count??0)>0||ashore.on);
  const folkAbout=(streets,index,stride)=>streets?.souls?.[index]?folkDoing(streets.souls[index],stride,streets.walkers[index*WALKER_WORDS+8]):'';
  // Whoever is under a point of the window, of those who stand tall enough there to be made out. Of several within
  // reach of it, the one nearer the eye is meant unless another is much nearer the point: whoever stands in front
  // hides those behind (a wall between is not known here).
  function folkUnder(clientX,clientY){
    const streets=folkSeen(),posts=watchSeen(),armies=armyFolkSeen(),decks=shipFolkSeen(),ownCrew=ownDeckCrewSeen();
    if(!streets&&!posts&&!armies&&!decks&&!ownCrew?.length&&!mateAshore?.figure?.visible)return null;
    const rect=canvas.getBoundingClientRect(),px=clientX-rect.left,py=clientY-rect.top,count=streets?Math.min(streets.souls.length,townsfolk.people):0;
    const off=terrain?.getWorldOffset?.()??{x:0,z:0};
    let best=-1,post=null,armyHit=null,shipHit=null,deckHit=null,deckIdx=-1,least=Infinity;
    const nearer=seen=>{
      if(!seen||seen.tall<FOLK_LEAST_PX)return false;
      const reach=Math.max(FOLK_REACH_PX,seen.tall*.6), d=Math.hypot(seen.x-px,seen.y-py)/reach,score=seen.depth*(.5+d);
      if(!(d<1&&score<least))return false;
      least=score;return true;
    };
    for(let i=0;i<count;i++)if(streets.souls[i]&&nearer(folkOnScreen(streets,i,rect,off))){best=i;post=null;armyHit=null;shipHit=null;deckHit=null;}
    for(const s of posts??[])if(nearer(watchOnScreen(s,rect))){post=s;armyHit=null;shipHit=null;deckHit=null;}
    for(const a of armies??[])if(nearer(armyFolkOnScreen(a,rect,off))){armyHit=a;post=null;shipHit=null;deckHit=null;}
    for(const d of decks??[])if(nearer(shipFolkOnScreen(d,rect,off))){shipHit=d;post=null;armyHit=null;deckHit=null;}
    for(let ci=0;ci<(ownCrew?.length??0);ci++){
      const s=ownCrew[ci];
      if(!s||s.visible===false||s.vacant||(s.role==='Mate'&&!firstMate)||s.casualtyState==='fallen'||s.role==='Captain'||s.roles?.includes('captain'))continue;
      const w=ownDeckCrewWorld(s);if(!w)continue;
      if(nearer(folkStandsAt(w[0],w[1],w[2],rect))){deckHit=s;deckIdx=ci;best=-1;post=null;armyHit=null;shipHit=null;}
    }
    const mate=mateAshore?.figure;
    if(mate?.visible&&nearer(folkStandsAt(mate.position[0],mate.position[1],mate.position[2],rect)))return {mate:true,soul:mate.soul,doing:mateDoing(mateAshore)};
    if(deckHit){
      const isMate=deckHit.role==='Mate';
      const soul=isMate&&firstMate
        ?{id:firstMate.id,name:firstMate.name,age:firstMate.age,sex:firstMate.sex,role:firstMate.role||'First mate'}
        :{id:-(deckIdx+1),name:deckHit.name||deckHit.role||'Sailor',age:deckHit.soul?.age??(isMate?36:28),sex:deckHit.sex==='female'?'f':'m',role:isMate?'First mate':(deckHit.role||'Deckhand')};
      const doing=isMate?'standing watch as your first mate aboard ship':`standing ${String(deckHit.role||'deck').toLowerCase()} watch aboard ${voyageCtl?.voyage?.shipName||'your vessel'}`;
      return {deck:deckHit,deckIndex:deckIdx,soul,doing};
    }
    if(shipHit)return {ship:shipHit,soul:shipHit.soul,doing:shipHit.doing};
    if(armyHit)return {army:armyHit,soul:armyHit.soul,doing:armyDoing(armyHit)};
    if(post)return {post,soul:post.soul,doing:watchDoing(post)};
    if(best<0||!streets.souls[best])return null;
    return {index:best,soul:streets.souls[best],doing:folkAbout(streets,best,folkWalker(streets,best))};
  }
  function folkWhereabouts(id){
    const streets=folkSeen(),index=streets?streets.souls.findIndex(soul=>soul?.id===id):-1;
    if(index>=0&&index<townsfolk.people)return folkAbout(streets,index,folkWalker(streets,index));
    const deck=shipFolkSeen()?.find(d=>d.soul?.id===id);
    if(deck)return deck.doing;
    const armyHit=armyFolkSeen()?.find(a=>a.soul?.id===id);
    if(armyHit)return armyDoing(armyHit);
    const post=watchSeen()?.find(s=>s.soul?.id===id);
    return post?watchDoing(post):firstMate?.id===id?mateDoing(mateAshore):'';
  }
  // Unified engagement controller: halts and turns any engaged human (townsperson on GPU, fort watch, ship deckhand,
  // or First Mate) to face the captain while conversing, and cleanly releases them when done or walking away.
  let engagedNpc=null;
  let liveSession=null; // { kind: 'mate' | 'npc', soulId, speakerName, role, isCrewOrMate, target, resumeFn }
  let folkLiveUi=null;
  let lastFolkCardTarget=null;
  const angeredNpcUntil=new Map(); // soul.id -> timestamp ms while they remember being angered
  const isNpcRecentlyAngered=(soulId)=>{
    if(soulId==null)return false;
    const until=angeredNpcUntil.get(soulId);
    if(!until)return false;
    if(Date.now()>until){angeredNpcUntil.delete(soulId);return false;}
    return true;
  };
  function releaseEngagedNpc({ keepLive = false } = {}){
    const prev=engagedNpc;
    engagedNpc=null;
    if(prev?.actor){
      prev.actor.engageYaw=NaN;
      prev.actor.faceSpeaking=false;
    }
    townsfolk?.setEngaged?.(-1);
    if(!keepLive && liveSession){
      endLiveConversation();
    }
    if(pendingStreetsRefreshPort&&pendingStreetsRefreshPort===terrain?.port){
      const portToRefresh=pendingStreetsRefreshPort;
      pendingStreetsRefreshPort=null;
      townsfolk?.refresh?.(portToRefresh);
    }
  }
  function engageNpcFromTarget(found, { keepLive = true } = {}){
    const sameTown=Boolean(found&&engagedNpc?.kind==='town'&&Number.isInteger(found.index)&&engagedNpc.soul?.id!=null&&found.soul?.id===engagedNpc.soul.id);
    const keepFrozen=sameTown?engagedNpc.frozenLocalPos:null;
    releaseEngagedNpc({ keepLive });
    if(!found)return null;
    const focusX=ashore.on?ashore.x:cam.x, focusZ=ashore.on?ashore.z:cam.z;
    if(Number.isInteger(found.index)&&found.index>=0){
      const streets=folkSeen();
      const stride=streets&&found.index<townsfolk.people?folkWalker(streets,found.index):null;
      const frozenLocalPos=keepFrozen??(stride?[stride.position.x,stride.position.y,stride.position.z]:null);
      const wo=terrain?.getWorldOffset?.()??{x:0,z:0};
      const startDist=frozenLocalPos?Math.hypot((frozenLocalPos[0]+wo.x)-focusX,(frozenLocalPos[2]+wo.z)-focusZ):0;
      engagedNpc={kind:'town',walkerIndex:found.index,soul:found.soul,doing:found.doing,speakerIdentity:found.index>>>0,frozenLocalPos,startDist};
      townsfolk?.setEngaged?.(found.index,focusX,focusZ);
      return engagedNpc;
    }
    if(found.post){
      const watchList=watchSeen()??[];
      const wIdx=Math.max(0,watchList.indexOf(found.post));
      if(!(Number.isInteger(found.post.faceIdentity)&&found.post.faceIdentity>=0)){
        found.post.faceIdentity=(0x3E0000+wIdx)>>>0;
      }
      found.post.faceSpeaking=true;
      const startDist=found.post.position?Math.hypot(found.post.position[0]-focusX,found.post.position[2]-focusZ):0;
      engagedNpc={kind:'watch',actor:found.post,soul:found.soul,doing:found.doing,speakerIdentity:found.post.faceIdentity>>>0,startDist};
      return engagedNpc;
    }
    if(found.deck){
      const crewIdx=Number.isInteger(found.deckIndex)&&found.deckIndex>=0?found.deckIndex:0;
      const isMate=found.deck.role==='Mate';
      const fid=isMate?CREW_FACE_SPEAKER_MATE_ID:((0x3D0000+crewIdx)>>>0);
      found.deck.faceIdentity=fid;
      found.deck.faceSpeaking=true;
      engagedNpc={kind:'deck',actor:found.deck,soul:found.soul,doing:found.doing,speakerIdentity:fid};
      return engagedNpc;
    }
    if(found.mate&&mateAshore?.figure){
      mateAshore.figure.faceIdentity=CREW_FACE_SPEAKER_MATE_ID;
      mateAshore.figure.faceSpeaking=true;
      engagedNpc={kind:'mate',actor:mateAshore.figure,soul:found.soul,doing:found.doing,speakerIdentity:CREW_FACE_SPEAKER_MATE_ID};
      return engagedNpc;
    }
    return null;
  }
  function engageActiveMate({ keepLive = true } = {}){
    if(ashore.on&&mateAshore?.figure?.visible){
      return engageNpcFromTarget({mate:true,soul:mateAshore.figure.soul??firstMate,doing:mateDoing(mateAshore)},{keepLive});
    }
    const dm=syncShipMateFaceId();
    if(dm){
      const crewList=vessels[0]?.crew?.state?.crew??[];
      return engageNpcFromTarget({deck:dm,deckIndex:crewList.indexOf(dm),soul:firstMate??{id:-1,name:dm.name,role:'First mate',sex:dm.sex==='female'?'f':'m',age:36},doing:'standing watch as first mate'},{keepLive});
    }
    return null;
  }
  function engagedNpcHeadWorld(){
    if(!engagedNpc)return null;
    if(engagedNpc.kind==='town'){
      if(engagedNpc.frozenLocalPos){
        const wo=terrain?.getWorldOffset?.()??{x:0,z:0};
        return [engagedNpc.frozenLocalPos[0]+wo.x,engagedNpc.frozenLocalPos[1]+1.52,engagedNpc.frozenLocalPos[2]+wo.z];
      }
      const streets=folkSeen();
      const stride=streets&&engagedNpc.walkerIndex<townsfolk.people?folkWalker(streets,engagedNpc.walkerIndex):null;
      const wo=terrain?.getWorldOffset?.()??{x:0,z:0};
      return stride?[stride.position.x+wo.x,stride.position.y+1.52,stride.position.z+wo.z]:null;
    }
    if((engagedNpc.kind==='watch'||engagedNpc.kind==='mate')&&engagedNpc.actor?.position){
      const p=engagedNpc.actor.position;
      return [p[0],p[1]+1.52,p[2]];
    }
    if(engagedNpc.kind==='deck'&&engagedNpc.actor){
      const w=ownDeckCrewWorld(engagedNpc.actor);
      return w?[w[0],w[1]+1.52,w[2]]:null;
    }
    return null;
  }
  function stepEngagedNpc(){
    // Keep First Mate live conversation physically anchored seamlessly across deck <-> ashore transitions!
    if(liveSession?.kind==='mate'){
      if(ashore.on&&mateAshore?.figure?.visible&&engagedNpc?.kind!=='mate'){
        engageActiveMate({keepLive:true});
      }else if(!ashore.on&&engagedNpc?.kind==='mate'){
        engageActiveMate({keepLive:true});
      }
    }
    // If the captain casts off and sails beyond port contact while talking to a shore-only townsperson, close politely.
    if(liveSession?.kind==='npc'&&!liveSession.isCrewOrMate&&!hasLivePortContact()){
      const who=liveSession.speakerName||'them';
      liveChatDock?.appendTurn?.({role:'system',text:`Sailed out of earshot of ${who}.`,final:true});
      endLiveConversation();
      return;
    }
    if(!engagedNpc)return;
    const liveWithEngaged=Boolean(liveSession&&(liveSession.kind==='mate'?(engagedNpc.kind==='mate'||(engagedNpc.kind==='deck'&&engagedNpc.actor?.role==='Mate')):(engagedNpc.soul?.id!=null&&liveSession.soulId===engagedNpc.soul.id)));
    const inOverlayScreen=Boolean(portPanel||chartDrawer?.isOpen);
    const focusX=ashore.on?ashore.x:cam.x, focusZ=ashore.on?ashore.z:cam.z;
    if(engagedNpc.kind==='town'){
      const streets=folkSeen();
      if(engagedNpc.soul?.id!=null&&streets?.souls&&streets.souls[engagedNpc.walkerIndex]?.id!==engagedNpc.soul.id){
        const nextIdx=streets.souls.findIndex(s=>s?.id===engagedNpc.soul.id);
        if(nextIdx>=0){
          const prevId=engagedNpc.speakerIdentity;
          engagedNpc.walkerIndex=nextIdx;
          engagedNpc.speakerIdentity=nextIdx>>>0;
          if(facialSpeech.active&&facialSpeech.active.identity===prevId)facialSpeech.setActiveIdentity(engagedNpc.speakerIdentity);
        }
      }
      // Measure distance against the citizen's FROZEN standing position (NEVER the unfrozen CPU
      // folkWalker schedule, which would otherwise walk >20 m away mid-conversation and kick them loose!).
      if(ashore.on&&engagedNpc.frozenLocalPos&&!inOverlayScreen){
        const wo=terrain?.getWorldOffset?.()??{x:0,z:0};
        const dx=(engagedNpc.frozenLocalPos[0]+wo.x)-ashore.x;
        const dz=(engagedNpc.frozenLocalPos[2]+wo.z)-ashore.z;
        const dist=Math.hypot(dx,dz);
        const dismissDist=Math.max(24,(engagedNpc.startDist??0)+14);
        if(!liveWithEngaged&&dist>dismissDist){
          folkCard.hide();
          releaseEngagedNpc({keepLive:true});
          return;
        }
        if(liveWithEngaged&&dist>Math.max(45,(engagedNpc.startDist??0)+24)){
          // Let the street walker resume their errands while keeping the running live dialogue open in port.
          releaseEngagedNpc({keepLive:true});
          return;
        }
      }
      townsfolk?.setEngaged?.(engagedNpc.walkerIndex,focusX,focusZ);
      return;
    }
    if(engagedNpc.kind==='watch'&&engagedNpc.actor){
      const p=engagedNpc.actor.position;
      if(ashore.on&&!inOverlayScreen){
        const dist=Math.hypot(p[0]-ashore.x,p[2]-ashore.z);
        const dismissDist=Math.max(22,(engagedNpc.startDist??0)+14);
        if(!liveWithEngaged&&dist>dismissDist){folkCard.hide();releaseEngagedNpc({keepLive:true});return;}
        if(liveWithEngaged&&dist>Math.max(45,(engagedNpc.startDist??0)+24)){releaseEngagedNpc({keepLive:true});return;}
      }
      engagedNpc.actor.engageYaw=Math.atan2(focusX-p[0],focusZ-p[2]);
      engagedNpc.actor.faceSpeaking=true;
      return;
    }
    if(engagedNpc.kind==='deck'&&engagedNpc.actor){
      const hd=vessels[0]?.hullData, w=ownDeckCrewWorld(engagedNpc.actor);
      if(hd&&w){
        const dx=focusX-w[0], dy=(ashore.on?ashore.y:cam.y)-w[1], dz=focusZ-w[2];
        // Project world delta onto hull local right (+X = hd[0..2]) and forward (+Z = -hd[8..10])
        const lx=dx*hd[0]+dy*hd[1]+dz*hd[2];
        const lz=-(dx*hd[8]+dy*hd[9]+dz*hd[10]);
        if(lx*lx+lz*lz>0.04)engagedNpc.actor.engageYaw=Math.atan2(lx,lz);
      }
      engagedNpc.actor.faceSpeaking=true;
      return;
    }
    if(engagedNpc.kind==='mate'&&engagedNpc.actor){
      engagedNpc.actor.faceSpeaking=true;
    }
  }

  let storyteller=null;
  // The model's card of someone. Of the mate it says they are on the road (they left its roll to go to sea, as one
  // of its travellers): here that line says where they truly are.
  const folkCardOf=async id=>{
    if(!boardLife)throw new Error('No board is alive');
    const answer=await boardLife.person(id);
    if(answer?.card&&mateOfThisBoard()&&firstMate.id===id)return {...answer,card:answer.card.replace(/^Now .*$/m,'Now at sea as first mate'+(voyageCtl?.voyage?.shipName?' of the '+voyageCtl.voyage.shipName:''))};
    return answer;
  };
  const folkCard=createFolkCard({
    person:folkCardOf,
    whereabouts:folkWhereabouts,
    onClose:()=>{
      folkLiveUi=null;
      // Closing the bio card NEVER disconnects an active live chat — it keeps running in #live-chat-dock!
      if(!liveSession)releaseEngagedNpc({keepLive:true});
    },
    extra:(soul,el,card,_raw,options)=>{
      storyteller?.card(soul,el);
      if(!soul)return;
      const isBoardSoul=Number.isFinite(soul.id)&&soul.id>=0;
      const isMyMate=Boolean(firstMate&&isBoardSoul&&firstMate.id===soul.id);
      const isDeckPerson=Boolean(options?.deckActor);
      const isAdult=!Number.isFinite(soul.age)||soul.age>=16;
      const canRecruitMate=Boolean(isBoardSoul&&!isMyMate&&isAdult&&boardLife?.state==='alive'&&hasLivePortContact());
      const portName=rawPortName()||terrain?.region?.name?.split(' · ')?.[0]||'Lisboa';
      const capCtx=captainDiscourseContext?.()??null;
      const evaluation=evaluateMateCandidate(soul,card,{era:NEW_WORLD_ERA,firstMate,portName,captain:capCtx});
      const actions=document.createElement('div');actions.className='folk-actions';
      const chatLog=document.createElement('ol');chatLog.className='folk-chat-log';
      const appendCardTurn=(who,text,isPlayer=false)=>{
        const clean=sanitizeCardProse(text);
        if(!clean)return;
        const li=document.createElement('li');
        li.className=isPlayer?'is-player':'is-npc';
        const b=document.createElement('b');b.textContent=`${who}: `;
        li.append(b,isPlayer?clean:`“${clean}”`);
        chatLog.append(li);
        while(chatLog.childElementCount>10)chatLog.firstElementChild.remove();
        chatLog.scrollTop=chatLog.scrollHeight;
      };
      const anchor=el.querySelector('.folk-said')??el.querySelector('.folk-what');
      const insertTop=(...nodes)=>{
        const valid=nodes.filter(Boolean);
        if(!valid.length)return;
        if(anchor&&anchor.parentNode===el)anchor.after(...valid);
        else el.append(...valid);
      };
      // Compact conversation box: offline/static Say responds immediately from the citizen's real Town Model
      // record & harbour rumours; Talk Live upgrades to real-time Gemini 4 voice when the live backend is up.
      const liveBox=document.createElement('div');liveBox.className='folk-live-box';
      const liveHead=document.createElement('div');liveHead.className='folk-live-head';
      const liveBtn=document.createElement('button');liveBtn.type='button';liveBtn.textContent='Talk Live';
      const micBtn=document.createElement('button');micBtn.type='button';micBtn.className='folk-live-mic';micBtn.textContent='Mic';micBtn.hidden=true;
      const endLiveBtn=document.createElement('button');endLiveBtn.type='button';endLiveBtn.textContent='End';endLiveBtn.hidden=true;
      const liveStatus=document.createElement('span');liveStatus.className='folk-live-status';liveStatus.textContent='';
      const liveForm=document.createElement('form');liveForm.className='folk-live-form';
      const liveInput=document.createElement('input');liveInput.type='text';liveInput.maxLength=280;
      liveInput.placeholder=`Ask ${String(soul.name||'them').split(' ')[0]} anything…`;
      const liveSend=document.createElement('button');liveSend.type='submit';liveSend.textContent='Say';
      liveForm.append(liveInput,liveSend);
      liveHead.append(liveBtn,micBtn,endLiveBtn,liveStatus);
      liveBox.append(liveHead,liveForm);
      const isSameSpeaker=()=>Boolean(liveSession&&(isMyMate?liveSession.kind==='mate':liveSession.soulId===soul.id));
      const uiHooks={
        soulId:soul.id,
        setState(st){
          if(!liveBox.isConnected)return;
          const mine=isSameSpeaker();
          const conn=mine&&st.state==='connecting';
          const on=mine&&st.state==='connected';
          liveBtn.textContent=conn?'Connecting…':(on?'Focus Live Chat':'Talk Live');
          liveBtn.classList.toggle('folk-live-on',conn||on);
          liveBtn.disabled=conn;
          micBtn.hidden=!on;
          micBtn.textContent=st.micActive?'Listening…':'Mic';
          micBtn.classList.toggle('listening',Boolean(on&&st.micActive));
          endLiveBtn.hidden=!(on||conn);
          if(on){
            liveStatus.textContent='Live voice active in chat dock';
          }else if(conn){
            liveStatus.textContent='Connecting live voice…';
          }else if(mine&&st.state==='error'){
            liveStatus.textContent='Live voice unavailable offline — type below to speak';
          }else{
            liveStatus.textContent='';
          }
        },
      };
      folkLiveUi=uiHooks;
      uiHooks.setState({state:geminiLive.state,micActive:geminiLive.micActive,speaking:false});
      const startFolkLive=async(initialText='', { withMic = true } = {})=>{
        const res=isMyMate
          ?await startMateLive({withMic,greetingText:initialText,expand:true})
          :await startNpcLive(
              options?.target??(lastFolkCardTarget?.soul?.id===soul.id?lastFolkCardTarget:null)??{soul,doing:options?.doing??'',deck:options?.deckActor??null},
              {card,withMic,greetingText:initialText,expand:true},
            );
        if(!res?.ok){
          // Cleanly dismiss any half-opened live dock so static/offline play never gets a stuck error box.
          endLiveConversation({silentDisconnect:true});
          liveStatus.textContent='Live voice unavailable offline — type below or use topics';
        }
        return res;
      };
      const answerLocally=async({question='',topicId=null,playerLabel=''}={})=>{
        if(playerLabel)appendCardTurn('You',playerLabel,true);
        const leads=await refreshAshoreLeadsNow?.()??[];
        const streetEntries=gatherStreetEntries();
        const marketRumors=getPortMarketRumors?.()??[];
        const playerPos=ashore.on?{x:ashore.x,z:ashore.z}:null;
        const reply=answerCitizenQuestion({
          question,
          topicId,
          soul,
          card,
          doing:options?.doing??'',
          portName,
          news:(boardLife?.news??[]).map(n=>({...n,text:localizeBoardChronicle(sanitizeCardProse(n.text))})),
          leads,
          streetEntries,
          playerPos,
          mateEval:evaluation,
          marketRumors,
          works:terrain?.portWorks?.()??null,
          era:NEW_WORLD_ERA,
          firstMate,
          captain:capCtx,
        });
        if(reply.discoveredLeads?.length){
          recordDiscoveredLeads?.(reply.discoveredLeads);
        }
        if(reply.discoveredRumors?.length&&careerPort){
          careerPort.recordTradeRumors(reply.discoveredRumors);
          portPanel?.refresh?.();
          updateAshoreHud?.();
          syncOpeningArc?.();
        }
        appendCardTurn(String(soul.name||'Citizen').split(' ')[0],reply.text,false);
        if(!geminiLive.active){
          speakStoryLine({kind:'say',person:isDeckPerson&&options?.deckActor?.role==='Mate'?null:soul.id,who:soul.name,text:reply.text,speakerIdentityOverride:engagedNpc?.speakerIdentity});
        }
        return reply;
      };
      liveBtn.onclick=async()=>{
        if(isSameSpeaker()&&geminiLive.active){
          liveChatDock?.focusInput?.();
          return;
        }
        await startFolkLive('',{withMic:true});
      };
      endLiveBtn.onclick=()=>{
        if(isSameSpeaker())endLiveConversation();
      };
      micBtn.onclick=async()=>{
        if(geminiLive.micActive)geminiLive.stopMic();
        else await geminiLive.startMic();
      };
      liveForm.addEventListener('submit',async ev=>{
        ev.preventDefault();
        const msg=liveInput.value.trim();if(!msg)return;
        liveInput.value='';
        if(isSameSpeaker()&&geminiLive.state==='connected'){
          liveChatDock?.expand?.();
          geminiLive.sendText(msg);
        }else if(isMyMate&&storyteller?.state!=='paired'){
          appendCardTurn('You',msg,true);
          const ans=mateReply(msg,mateKnows());
          appendCardTurn(String(soul.name||'Mate').split(' ')[0],ans,false);
          if(!geminiLive.active)speakStoryLine({kind:'say',person:soul.id,who:soul.name,text:ans,speakerIdentityOverride:engagedNpc?.speakerIdentity});
        }else{
          await answerLocally({question:msg,playerLabel:msg});
        }
      });

      let topBadge=null;
      if(isMyMate){
        topBadge=document.createElement('p');topBadge.className='folk-mate-preview';
        topBadge.textContent=`Serving as your First Mate ✓ · ${evaluation.summary}`;
      }else if(canRecruitMate&&evaluation.willing){
        const tierWord=evaluation.tier==='seasoned'?'Seasoned mariner':evaluation.tier==='able'?'Capable hand':'Willing hand';
        topBadge=document.createElement('p');topBadge.className='folk-mate-preview';
        topBadge.textContent=`${tierWord} · ${evaluation.summary}`;
        const advance=evaluation.advanceCost;
        const canAfford=!careerPort||careerPort.purse>=advance;
        const recruitBtn=document.createElement('button');
        recruitBtn.type='button';recruitBtn.className='folk-action-primary';
        recruitBtn.dataset.action='recruit-first-mate';
        const costTxt=advance>0?` (${careerMoney(NEW_WORLD_ERA.currency,advance)} advance)`:'';
        recruitBtn.textContent=firstMate?`Replace First Mate${costTxt}`:`Sign articles as First Mate${costTxt}`;
        recruitBtn.disabled=!canAfford;
        if(!canAfford)recruitBtn.title=`Need ${careerMoney(NEW_WORLD_ERA.currency,advance)} in the ship’s chest for their signing advance`;
        recruitBtn.onclick=async()=>{
          if(careerPort&&advance>0&&careerPort.purse<advance){
            voyageCtl?.showToast?.(`You need ${careerMoney(NEW_WORLD_ERA.currency,advance)} in the chest for their signing advance.`,5);
            return;
          }
          recruitBtn.disabled=true;
          recruitBtn.textContent='Signing articles…';
          try{
            await storyMateChoose(soul.id,soul);
            const paid=careerPort&&advance>0?careerPort.paySigningAdvance(advance):{ok:true,paid:0};
            if(!paid.ok){
              voyageCtl?.showToast?.(`Signed articles; advance of ${careerMoney(NEW_WORLD_ERA.currency,advance)} logged against the ship’s chest.`,5);
            }
            recruitBtn.textContent='Signed on as First Mate ✓';
            const line=advance>0
              ?`Aye, captain — ${soul.name}, at your word. I will leave the ${careerMoney(NEW_WORLD_ERA.currency,advance)} with my household, fetch my sea chest, and follow you aboard.`
              :`Aye, captain — ${soul.name}, at your command. I will fetch my sea chest and follow you aboard.`;
            appendCardTurn(String(soul.name||'Mate').split(' ')[0],line,false);
            if(!geminiLive.active)speakStoryLine({kind:'say',person:soul.id,who:soul.name,text:line,speakerIdentityOverride:engagedNpc?.speakerIdentity});
          }catch(err){
            recruitBtn.disabled=false;
            recruitBtn.textContent=`Sign articles as First Mate${costTxt}`;
            const rawMsg=String(err?.message||'').replace(/\s+at\s+\S+\s*\([^)]*\)/g,'').trim();
            const safeMsg=rawMsg&&!/blob:|https?:\/\/|Object\.|onmessage|knows no one/i.test(rawMsg)?rawMsg:'Could not sign them on just now — ask another mariner on the quay.';
            voyageCtl?.showToast?.(safeMsg,5);
          }
        };
        actions.append(recruitBtn);
      }else if(canRecruitMate&&evaluation.status==='declines'){
        topBadge=document.createElement('p');topBadge.className='folk-mate-preview is-declines';
        topBadge.textContent=`${evaluation.declineReason} — ask them who along the waterfront is looking for a berth`;
      }

      // Contextual quick-conversation chips (work offline and online!)
      for(const topic of citizenQuickTopics({soul,mateEval:evaluation,firstMate})){
        const btn=document.createElement('button');btn.type='button';btn.textContent=topic.label;
        btn.onclick=async()=>{
          btn.disabled=true;
          await answerLocally({topicId:topic.id,playerLabel:topic.label});
          btn.disabled=false;
        };
        actions.append(btn);
      }

      // Offer to hire a lost hand directly off the street when shorthanded!
      const cas=boat.damage?.crewCasualties;
      const missingHands=cas?((cas.killed??0)+(cas.wounded??0)):0;
      if(isBoardSoul&&!isMyMate&&isAdult&&missingHands>0&&careerPort){
        const bounty=NEW_WORLD_ERA.costs.handBounty;
        const deckBtn=document.createElement('button');deckBtn.type='button';
        deckBtn.textContent=`Sign on as deckhand (${careerMoney(NEW_WORLD_ERA.currency,bounty)})`;
        deckBtn.disabled=careerPort.purse<bounty;
        deckBtn.onclick=()=>{
          if(careerPort.purse<bounty)return;
          careerPort.ledger.purse-=bounty;
          if(cas.wounded>0)cas.wounded--;
          else if(cas.killed>0){cas.killed--;careerPort.ledger.handsLost=(careerPort.ledger.handsLost??0)+1;}
          cas.able=Math.min(cas.total,(cas.able??0)+1);
          careerStore.write({career:careerPort.ledger});
          reviveCompany(crew?.state);refreshCrewRosterDOM();updateCrewUI();
          deckBtn.disabled=true;deckBtn.textContent='Signed aboard ✓';
          const line=`For ${careerMoney(NEW_WORLD_ERA.currency,bounty)} I’ll pull an oar and haul a halyard, captain!`;
          appendCardTurn(String(soul.name||'Hand').split(' ')[0],line,false);
          if(!geminiLive.active)speakStoryLine({kind:'say',person:soul.id,who:soul.name,text:line,speakerIdentityOverride:engagedNpc?.speakerIdentity});
        };
        actions.append(deckBtn);
      }
      // Explicit dismissal button so the captain can also end live chat and send the citizen back to their way in one click.
      const dismissBtn=document.createElement('button');dismissBtn.type='button';dismissBtn.textContent='Farewell';
      dismissBtn.onclick=()=>{
        if(isSameSpeaker())endLiveConversation();
        folkCard.hide();
        if(!liveSession)releaseEngagedNpc({keepLive:true});
      };
      actions.append(dismissBtn);
      insertTop(liveBox,topBadge,actions.childElementCount?actions:null,chatLog);
    },
  });
  const folkName=document.createElement('div');folkName.id='folk-name';folkName.hidden=true;document.body.append(folkName);
  let folkPress=null,folkHoverAt=0,folkHoverLate=0;
  canvas.addEventListener('pointerdown',e=>{folkPress=e.button===0&&!e.shiftKey?{id:e.pointerId,x:e.clientX,y:e.clientY,at:performance.now()}:null;clearTimeout(folkHoverLate);folkName.hidden=true;},true);
  canvas.addEventListener('pointerup',e=>{
    const press=folkPress;folkPress=null;
    if(!press||press.id!==e.pointerId||Math.hypot(e.clientX-press.x,e.clientY-press.y)>6||performance.now()-press.at>600)return;
    const found=folkUnder(e.clientX,e.clientY);
    if(found?.soul){
      storyAsked={id:found.soul.id,name:found.soul.name};
      buildingCard.hide();
      lastFolkCardTarget=found;
      if(!liveSession)engageNpcFromTarget(found,{keepLive:true});
      if(document.body.classList.contains('diegetic-mode') && typeof startDiegeticLiveWithTarget==='function'){
        startDiegeticLiveWithTarget(found);
        return;
      }
      if(found.deck){
        const isMate=found.deck.role==='Mate'&&Boolean(firstMate);
        const localSpeech=isMate?null:`${found.soul.name}, ${found.soul.role.toLowerCase()} aboard ${voyageCtl?.voyage?.shipName||'your vessel'}. Standing ready for your word, captain.`;
        folkCard.show(found.soul,found.doing,{deckActor:found.deck,doing:found.doing,localSpeech,target:found});
      }else{
        folkCard.show(found.soul,found.doing,{doing:found.doing,target:found});
      }
      return;
    }
    const building=buildingUnder(e.clientX,e.clientY);
    if(building){folkCard.hide();buildingCard.show(building);}
  });
  // A building of the town under the pointer: the first the line from the eye through it meets, if the ground does
  // not rise across that line first. Its card is the model's own (js/building-card.js), asked of the living board.
  const BUILDING_PICK_M=900;
  const buildingCard=createBuildingCard({
    building:ref=>ref.place>=0&&boardLife?.state==='alive'?boardLife.building(ref.place,ref.x,ref.z,ref.arch):Promise.resolve(null),
    // Someone the building's card names: as they are seen about the town, else as the model's card of them says.
    person:async id=>{
      const seen=folkSeen()?.souls.find(one=>one?.id===id),answer=seen?null:await folkCardOf(id).catch(()=>null);
      const soul=seen??(answer?.card?folkSoulOfTitle(id,answer.card.split('\n')[0]):null);
      if(soul)folkCard.show(soul,folkWhereabouts(id));
    },
    extra:(ref,el,card)=>{
      const tag=`${ref.kind||''} ${ref.prefabId||''} ${ref.name||''} ${card?.what||''}`.toLowerCase();
      const saidEl=el.querySelector('.folk-said');
      const fallbackSaid=!card||!saidEl?.textContent||/no one here can say more/i.test(saidEl.textContent);
      let lore=null;
      if(fallbackSaid){
        const pName=rawPortName()||terrain?.region?.name?.split(' · ')?.[0]||'the harbour';
        lore=describePortLandmark({
          ref,
          portName:pName,
          works:terrain?.portWorks?.()??null,
          marketRumors:getPortMarketRumors?.()??[],
          news:(boardLife?.news??[]).map(n=>({...n,text:localizeBoardChronicle(sanitizeCardProse(n.text))})),
        });
        if(saidEl&&lore?.text)saidEl.textContent=lore.text;
        if(lore?.discoveredRumors?.length&&careerPort){
          careerPort.recordTradeRumors(lore.discoveredRumors);
          portPanel?.refresh?.();
          updateAshoreHud?.();
          syncOpeningArc?.();
        }
      }
      const actions=document.createElement('div');actions.className='folk-actions';
      const noteEl=document.createElement('p');noteEl.className='folk-reply-note';noteEl.hidden=true;
      const addedLabels=new Set();
      const addBtn=(label,primary,fn)=>{
        if(addedLabels.has(label))return null;
        addedLabels.add(label);
        const b=document.createElement('button');b.type='button';if(primary)b.className='folk-action-primary';b.textContent=label;
        b.onclick=()=>fn(b);actions.append(b);return b;
      };
      if(lore?.openMarket&&openPortCallPanelRef){
        addBtn('Open Port Market',true,()=>{buildingCard.hide();openPortCallPanelRef('port-sec-market');});
      }
      if(lore?.openYard&&openPortCallPanelRef){
        addBtn('Shipyard, Repairs & Refits',true,()=>{buildingCard.hide();openPortCallPanelRef('port-sec-yard');});
      }
      if(/tavern|inn|alehouse|posada|taberna/.test(tag)){
        if(careerPort){
          addBtn(`Buy round for crew (15 ${NEW_WORLD_ERA.currency.plural})`,true,b=>{
            if(careerPort.purse<15){voyageCtl?.showToast?.('Not enough coin for a round.',4);return;}
            careerPort.ledger.purse-=15;
            if(voyageCtl?.voyage)voyageCtl.voyage.morale=Math.min(1,(voyageCtl.voyage.morale??0.85)+0.12);
            careerStore.write({career:careerPort.ledger});voyageCtl?.saveNow?.();
            b.disabled=true;b.textContent='Round poured (+morale ✓)';
            noteEl.textContent='Tankards raised — crew morale rises and tavern tongues loosen.';noteEl.hidden=false;
          });
        }
        addBtn('Listen for harbour & trade rumours',false,()=>{
          const rumors=getPortMarketRumors?.()??[];
          const news=(boardLife?.news??[]).slice(-2);
          if(rumors.length&&careerPort){
            careerPort.recordTradeRumors(rumors.slice(0,2));
            portPanel?.refresh?.();
            syncOpeningArc?.();
          }
          const parts=[];
          if(rumors.length)parts.push(rumors[0].spokenLine);
          if(news.length)parts.push(news.map(n=>`${n.date}: ${localizeBoardChronicle(sanitizeCardProse(n.text))}`).join(' '));
          noteEl.textContent=parts.length?`Overheard at the taproom: ${parts.join(' ')}`:'Sailors talk of spice cargoes and corsairs off the cape.';
          noteEl.hidden=false;
        });
      }
      if(/shop|market|warehouse|store|chandler|exchange|bazaar|custom/.test(tag)&&openPortCallPanelRef){
        addBtn('Open Port Market',true,()=>{buildingCard.hide();openPortCallPanelRef('port-sec-market');});
      }
      if(/shipyard|arsenal|slipway|careen|dock|wharf|quay/.test(tag)&&openPortCallPanelRef){
        addBtn('Shipyard, Repairs & Refits',true,()=>{buildingCard.hide();openPortCallPanelRef('port-sec-yard');});
      }
      if(/harbour|custom|hall|guild|castle|fort|keep|palace|governor/.test(tag)&&openPortCallPanelRef){
        addBtn('Harbour Master & Charters',true,()=>{buildingCard.hide();openPortCallPanelRef('port-sec-charters');});
      }
      if(/church|chapel|cathedral|abbey|monastery|hermitage/.test(tag)&&careerPort){
        addBtn(`Alms & tend the sick (10 ${NEW_WORLD_ERA.currency.plural})`,false,b=>{
          if(careerPort.purse<10){voyageCtl?.showToast?.('Not enough coin for alms.',4);return;}
          careerPort.ledger.purse-=10;
          if(voyageCtl?.voyage){
            voyageCtl.voyage.crewHealth=Math.min(1,(voyageCtl.voyage.crewHealth??0.9)+0.18);
            voyageCtl.voyage.morale=Math.min(1,(voyageCtl.voyage.morale??0.85)+0.06);
          }
          careerStore.write({career:careerPort.ledger});voyageCtl?.saveNow?.();
          b.disabled=true;b.textContent='Alms given (+health ✓)';
          noteEl.textContent='The hospitallers tend your sick hands with fresh broth and herbs.';noteEl.hidden=false;
        });
      }
      if(/lodge|longhouse|council|plaza|indigenous|native/.test(tag)){
        addBtn('Open Indigenous Diplomacy',true,()=>{buildingCard.hide();landfallUI?.open?.();});
      }
      if(!actions.childElementCount&&openPortCallPanelRef&&careerPort?.here){
        addBtn('Open Port Business',false,()=>{buildingCard.hide();openPortCallPanelRef();});
      }
      if(actions.childElementCount){
        const bAnchor=el.querySelector('.folk-said')??el.querySelector('.folk-what');
        if(bAnchor&&bAnchor.parentNode===el)bAnchor.after(actions,noteEl);
        else el.append(actions,noteEl);
      }
    },
  });
  function buildingUnder(clientX,clientY){
    if(!terrain?.sweepCity||!terrain.cityTargets?.count)return null;
    const rect=canvas.getBoundingClientRect(),nx=(clientX-rect.left)/rect.width*2-1,ny=1-(clientY-rect.top)/rect.height*2,f=frameF;
    const dx=f[28]+nx*f[20]+ny*f[24],dy=f[29]+nx*f[21]+ny*f[25],dz=f[30]+nx*f[22]+ny*f[26],L=Math.hypot(dx,dy,dz)||1;
    const from=[f[16],f[17],f[18]],to=[f[16]+dx/L*BUILDING_PICK_M,f[17]+dy/L*BUILDING_PICK_M,f[18]+dz/L*BUILDING_PICK_M];
    const hit=terrain.sweepCity(from,to,0.05,{previewOnly:true,exact:true},sweepBuildingSegment),index=hit?.building?.city?.index;
    if(!(index>=0))return null;
    const reach=hit.fraction*BUILDING_PICK_M,step=Math.max(1.5,reach/240);
    for(let t=step;t<reach-1.5;t+=step)if(terrain.height(from[0]+dx/L*t,from[2]+dz/L*t)>from[1]+dy/L*t)return null;
    const ref=terrain.cityBuildingRef?.(index);
    const prefabId=hit.building?.prefabId??hit.building?.city?.prefabId??null;
    const hitPos=[from[0]+dx/L*reach,from[1]+dy/L*reach,from[2]+dz/L*reach];
    return ref?{...ref,prefabId,hitPos,kind:hit.building.kindLabel??''}:{place:-1,name:null,keeper:null,prefabId,hitPos,kind:hit.building.kindLabel??hit.buildingName??''};
  }
  canvas.addEventListener('pointermove',e=>{
    if(e.pointerType!=='mouse'||e.buttons||!anyFolkActive()){if(!folkName.hidden){folkName.hidden=true;canvas.style.cursor='';}return;}
    // Asked at most every 90 ms while the pointer moves, and once more where it comes to rest: else whoever it
    // passed over on the way stays named under it.
    clearTimeout(folkHoverLate);
    const wait=90-(performance.now()-folkHoverAt),x=e.clientX,y=e.clientY;
    if(wait>0)folkHoverLate=setTimeout(()=>folkHover(x,y),wait);else folkHover(x,y);
  });
  function folkHover(x,y){
    folkHoverAt=performance.now();
    const found=anyFolkActive()?folkUnder(x,y):null;
    if(found?.soul){
      const shipTag=found.ship?(found.ship.shipName?' · '+found.ship.shipName+(found.ship.homePort?' ('+found.ship.homePort+')':''):''):'';
      const armyTag=found.army?(' · '+found.army.hostName):'';
      const recruitCue=ashore.on&&!firstMate&&!found.mate
        ?(heardMateLeads.has(found.soul.id)?' · ⭐ Recommended for First Mate':' · Click to speak')
        :'';
      folkName.textContent=found.soul.name+(found.soul.role?', '+found.soul.role:'')+(found.ship?shipTag:found.army?armyTag:found.post?' · '+found.post.role:found.mate?' · first mate':'')+recruitCue;
      folkName.style.left=x+'px';folkName.style.top=y+'px';
      folkName.hidden=false;canvas.style.cursor='pointer';
      return;
    }
    if(ashore.on){
      const bHit=buildingUnder(x,y);
      if(bHit){
        folkName.textContent=(bHit.name||bHit.kind||'Building')+(bHit.name&&bHit.kind?` (${bHit.kind})`:'')+' · Click to inspect';
        folkName.style.left=x+'px';folkName.style.top=y+'px';
        folkName.hidden=false;canvas.style.cursor='pointer';
        return;
      }
    }
    folkName.hidden=true;canvas.style.cursor='';
  }
  canvas.addEventListener('pointerleave',()=>{clearTimeout(folkHoverLate);folkName.hidden=true;canvas.style.cursor='';});
  window.oceanFolk={
    card:folkCard,under:folkUnder,whereabouts:folkWhereabouts,
    // The plan in force: the model's day it is of, where the eye was, how often it has been laid and how long the last laying took.
    get plan(){const {kept,keptFor,solids,...plan}=folkPlan;return {...plan,...(folkSeen()?.folk??{})};},
    get souls(){return folkSeen()?.souls??[];},
    // Walker `index` as seen now: {x, y, tall} on the screen in CSS pixels of the window, its soul and what it is at; null out of sight.
    seen(index){
      const streets=folkSeen();if(!streets||!(index<townsfolk.people)||!streets.souls[index])return null;
      const rect=canvas.getBoundingClientRect(),seen=folkOnScreen(streets,index,rect);
      return seen&&{x:rect.left+seen.x,y:rect.top+seen.y,tall:seen.tall,depth:seen.depth,soul:streets.souls[index],doing:folkAbout(streets,index,seen.stride)};
    },
    // Where walker `index` stands in the world now, or null while they are indoors.
    where(index){const streets=folkSeen(),stride=streets&&index<townsfolk.people?folkWalker(streets,index):null;return stride&&{x:stride.position.x,y:stride.position.y,z:stride.position.z};},
    ask(id){const streets=folkSeen(),soul=streets?.souls.find(one=>one?.id===id)??shipFolkSeen()?.find(d=>d.soul?.id===id)?.soul??armyFolkSeen()?.find(a=>a.soul?.id===id)?.soul??watchSeen()?.find(s=>s.soul?.id===id)?.soul;return soul?folkCard.show(soul,folkWhereabouts(id)):boardLife.person(id);},
    // The port's posts and who stands each: the model's roll the forts were manned from, and every figure of them as
    // seen now ({x, y, tall} on the screen, null out of sight), with their soul, their post and what they are at.
    get watch(){return fortSoldiers?.state?.watch??null;},
    get posts(){
      const rect=canvas.getBoundingClientRect();
      return (watchSeen()??[]).map(s=>{const seen=watchOnScreen(s,rect);return {soul:s.soul,post:s.role,kind:s.stationKind,work:s.buildingPrefabId,doing:watchDoing(s),at:{x:s.position[0],y:s.position[1],z:s.position[2]},seen:seen&&{x:rect.left+seen.x,y:rect.top+seen.y,tall:seen.tall,depth:seen.depth}};});
    },
    get ships(){
      const rect=canvas.getBoundingClientRect(),off=terrain?.getWorldOffset?.()??{x:0,z:0};
      return (shipFolkSeen()??[]).map(d=>{const seen=shipFolkOnScreen(d,rect,off);return {soul:d.soul,station:d.station,vesselId:d.vesselId,shipName:d.shipName,homePort:d.homePort,doing:d.doing,at:{x:d.x+off.x,y:d.y,z:d.z+off.z},seen:seen&&{x:rect.left+seen.x,y:rect.top+seen.y,tall:seen.tall,depth:seen.depth}};});
    },
    get armies(){
      const rect=canvas.getBoundingClientRect(),off=terrain?.getWorldOffset?.()??{x:0,z:0};
      return (armyFolkSeen()??[]).map(a=>{const seen=armyFolkOnScreen(a,rect,off);return {soul:a.soul,hostName:a.hostName,houseName:a.houseName,state:a.state,at:{x:a.position[0]+off.x,y:a.position[1],z:a.position[2]+off.z},seen:seen&&{x:rect.left+seen.x,y:rect.top+seen.y,tall:seen.tall,depth:seen.depth}};});
    },
  };
  // The storyteller (js/storyteller.js): a dungeon master in the player's agent app, and in the story the captain's
  // first mate. What it asks of the game is answered here, from the model and the game's own state; what the player
  // does it is told. The mate is one of the model's people, chosen in the port the captain starts from: kept with
  // the career, walking a step behind the captain ashore (js/first-mate.js), and no longer about the streets.
  const MATE_KEPT='waterworld.mate';
  const mateOfRecord=()=>{const kept=careerStore.read()?.mate;if(kept)return kept;try{return JSON.parse(sessionStorage.getItem(MATE_KEPT)??'null');}catch{return null;}};
  firstMate=mateOfRecord();mateAshore=null;storyAsked=null;
  boat.mateVacant=!firstMate;
  let cachedMateLeads=[], cachedMateShortlist=[], cachedMateLeadsAt=-Infinity, cachedMateLeadsBoard='';
  const heardMateLeads=new Set();
  const heardMateLeadsMap=new Map();
  let trackedLeadId=null;
  let cachedMarketRumors=[], cachedMarketRumorsKey='';
  function gatherStreetEntries(){
    const streets=folkSeen();
    if(!streets?.souls?.length)return [];
    const wo=terrain?.getWorldOffset?.()??{x:0,z:0};
    const n=Math.min(streets.souls.length,townsfolk?.people??0);
    const entries=[];
    for(let i=0;i<n;i++){
      const soul=streets.souls[i];if(!soul)continue;
      const stride=folkWalker(streets,i);if(!stride)continue;
      // Clone stride.position per walker! folkWalker reuses a single shared folkStride scratch object.
      entries.push({
        index:i,
        soul,
        position:{x:stride.position.x+wo.x,y:stride.position.y,z:stride.position.z+wo.z},
        doing:folkAbout(streets,i,stride),
      });
    }
    return entries;
  }
  getPortMarketRumors=()=>{
    const port=careerPort?.here;
    if(!port)return [];
    const dateMs=voyageCtl?.voyage?.dateMs??DEFAULT_DEPARTURE.dateMs;
    const key=`${port.id}:${Math.floor(dateMs/86400000)}`;
    if(key!==cachedMarketRumorsKey||!cachedMarketRumors.length){
      cachedMarketRumors=buildMarketRumorIntel({
        port,
        ports:HISTORICAL_COLONIAL_PORTS,
        era:NEW_WORLD_ERA,
        ledger:careerPort?.ledger,
        dateMs,
        maxRumors:4,
      });
      cachedMarketRumorsKey=key;
    }
    return cachedMarketRumors;
  };
  recordDiscoveredLeads=leads=>{
    if(!Array.isArray(leads)||!leads.length)return;
    for(const l of leads){
      if(!l||!Number.isFinite(l.id))continue;
      heardMateLeads.add(l.id);
      heardMateLeadsMap.set(l.id,l);
    }
    const streetLead=leads.find(l=>l?.onStreet)??leads[0];
    if(streetLead&&Number.isFinite(streetLead.id))trackedLeadId=streetLead.id;
    updateAshoreHud?.();
    syncOpeningArc?.();
  };
  getActiveTrackedLead=()=>{
    if(firstMate||trackedLeadId==null)return null;
    const base=heardMateLeadsMap.get(trackedLeadId)??cachedMateLeads.find(l=>l.id===trackedLeadId);
    if(!base)return null;
    if(!ashore.on)return base;
    // Live-recompute bearing & paces from the captain's exact live shore position using the same math as spoken leads.
    const streets=folkSeen();
    const wo=terrain?.getWorldOffset?.()??{x:0,z:0};
    const playerPos={x:ashore.x,z:ashore.z};
    const n=streets?Math.min(streets.souls.length,townsfolk?.people??0):0;
    for(let i=0;i<n;i++){
      if(streets.souls[i]?.id!==base.id)continue;
      const stride=folkWalker(streets,i);
      if(!stride)break;
      const livePos={x:stride.position.x+wo.x,y:stride.position.y,z:stride.position.z+wo.z};
      return {
        ...base,
        onStreet:true,
        position:livePos,
        doing:sanitizeCardProse(folkAbout(streets,i,stride))||base.doing,
        nav:computeLeadNav(playerPos,livePos),
      };
    }
    return base.position?{...base,nav:computeLeadNav(playerPos,base.position)}:base;
  };
  async function refreshMateLeadsCache(){
    if(firstMate||!hasLivePortContact()||boardLife?.state!=='alive')return cachedMateLeads;
    const bKey=`${boardLife.port}:${boardLife.year}:${boardLife.day}`;
    if(cachedMateLeadsBoard!==bKey||performance.now()-cachedMateLeadsAt>=45000||!cachedMateShortlist.length){
      try{
        const list=await storyMateCandidates(6);
        if(Array.isArray(list))cachedMateShortlist=list;
      }catch{/* board busy */}
      cachedMateLeadsAt=performance.now();
      cachedMateLeadsBoard=bKey;
    }
    // Gather live street walker positions & player position AFTER any async board query so distances never lag.
    const streetEntries=gatherStreetEntries();
    const playerPos=ashore.on?{x:ashore.x,z:ashore.z}:null;
    cachedMateLeads=resolveWalkableMateLeads({
      streetEntries,
      shortlist:cachedMateShortlist,
      playerPos,
      maxLeads:6,
    });
    return cachedMateLeads;
  }
  refreshAshoreLeadsNow=refreshMateLeadsCache;
  // Whether the living model is the one the mate was born in: only there is their number theirs.
  function mateOfThisBoard(){return Boolean(firstMate&&boardLife?.state==='alive'&&firstMate.board===boardLife.port+':'+boardLife.year);}
  // The mate has gone to sea: the model is told so whenever it wakes with them still on its roll (a world taken up
  // from before they signed on). Asked of one already at sea it changes nothing.
  function mateEmbark(){if(mateOfThisBoard())boardLife.embark(firstMate.id).then(()=>{folkPlan.at=-Infinity;folkPlan.day=-1;},error=>console.warn('The mate and the model:',error));}
  mateEmbark();
  const storyLife=()=>{if(boardLife?.state==='alive')return boardLife;throw new Error(boardLife?`The country's model is ${boardLife.state} here`:'This place has no living model: only the sea, the ship and the captain are known here');};
  // The port in sight by the name its own people call it (the model's, where it has one), or null when beyond port contact.
  const rawPortName=()=>{if(!terrain?.port)return null;const garrison=fortSoldiers?.state;return (garrison?.watch&&garrison.port===terrain.port?garrison.watch.place:null)??terrain.region?.name??'a port';};
  const storyPort=()=>hasLivePortContact()?rawPortName():null;
  const buildLiveRealm=()=>{
    const s=boardLife?.status??null;
    if(!s)return null;
    const pName=rawPortName()??'';
    const isLisbon=(terrain?.region?.id??boardLife?.port)==='lisbon'||/lisbo[an]?/i.test(pName);
    return {
      name:window.oceanLand?.pack?.board?.realm??(isLisbon?'Portugal':undefined),
      monarch:s.monarch,
      treasury:s.treasury,
      people:s.people,
      places:s.places,
      war:Boolean(s.war),
      plague:Boolean(s.plague),
      feuds:s.feuds,
      legitimacy:s.legitimacy,
      weather:s.weather,
      priceLevel:s.priceLevel,
      ...(isLisbon?{palace:'Paço da Ribeira (Terreiro do Paço) & Alcáçova Keep'}:{}),
    };
  };
  const rawShipMateActor=()=>vessels[0]?.crew?.state?.crew?.find(s=>s.role==='Mate')??null;
  const shipMateObj=()=>firstMate?rawShipMateActor():null;
  const shipMate=()=>firstMate?.name??'';
  // Sync the player ship's Mate billet: completely vacant until a First Mate is recruited ashore;
  // once recruited, enlist that exact townsperson's identity, appearance, and speaker ID onto the deck Mate.
  function syncShipMateFaceId(){
    boat.mateVacant=!firstMate;
    const m=rawShipMateActor();
    if(!m)return null;
    if(!firstMate){
      m.vacant=true;
      m.visible=false;
      m.faceSpeaking=false;
      m._recruitedMateId=null;
      return null;
    }
    m.vacant=false;
    if(m._recruitedMateId!==firstMate.id){
      const people=firstMate.people??null;
      m.indigenous=people!=null;
      m.cultureId=people;
      garrisonEnlist(m,{...firstMate,of:'mate'});
      m.role='Mate';
      m.name=firstMate.name;
      m.sex=(firstMate.sex==='f'||firstMate.sex==='female')?'female':'male';
      m._recruitedMateId=firstMate.id;
    }
    if(m.faceIdentity!==CREW_FACE_SPEAKER_MATE_ID)m.faceIdentity=CREW_FACE_SPEAKER_MATE_ID;
    return m;
  }
  syncShipMateFaceId();
  const facialSpeech=createFacialSpeech({
    getAudioContext:()=>audio?.ctx??null,
    enabled:qs.get('voice')!=='off',
    onStatus:st=>{
      if(!storyteller?.setVoiceStatus)return;
      if(st?.live)return;
      if(!st?.speaking){storyteller.setVoiceStatus('');return;}
      const p=st.profile;
      const tag=p?`${p.voice} · ${p.tongue}${st.mode==='preparing'?' …':''}`:'';
      storyteller.setVoiceStatus(tag);
    },
  });
  sceneAudio?.setOnVoiceSpoken?.(ev=>{
    if(!ev||liveSession||engagedNpc)return;
    let speakerIdentity=null;
    if(ev.speakerRole==='captain'){
      speakerIdentity=PLAYER_CAPTAIN_FACE_IDENTITY;
    }else if(ev.isFirstMate||ev.slotId==='tomas'){
      speakerIdentity=CREW_FACE_SPEAKER_MATE_ID;
    }else if(ev.speakerRole==='crew'||ev.speakerRole==='lookout'){
      const deck=vessels[0]?.crew?.state?.crew??[];
      const match=deck.find(s=>s&&s.role!=='Captain'&&(
        s.id===ev.slotId||
        s.identityId===ev.slotId||
        (ev.speakerRole==='lookout'&&/lookout/i.test(String(s.role??'')))
      ));
      if(match&&Number.isInteger(match.faceIdentity))speakerIdentity=match.faceIdentity>>>0;
    }
    if(speakerIdentity!=null){
      facialSpeech.pulseDeckLipSync({
        speakerIdentity,
        text:ev.text,
        durationSec:ev.durationSec,
        character:ev.character,
        profile:ev.profile,
        nowSec:performance.now()*0.001,
      });
    }
  });
  function resolveSpeakerIdentityForSoul(personId){
    if(personId==null||personId===firstMate?.id)return CREW_FACE_SPEAKER_MATE_ID;
    const folkList=folkSeen()?.souls;
    const folkIdx=folkList?folkList.findIndex(one=>one?.id===personId):-1;
    if(folkIdx>=0)return folkIdx>>>0;
    const watchList=watchSeen();
    const watchIdx=watchList?watchList.findIndex(s=>s.soul?.id===personId):-1;
    if(watchIdx>=0){
      const wp=watchList[watchIdx];
      if(!(Number.isInteger(wp.faceIdentity)&&wp.faceIdentity>=0))wp.faceIdentity=(0x3E0000+watchIdx)>>>0;
      return wp.faceIdentity>>>0;
    }
    return Number(personId)>>>0;
  }
  function parseVoiceBearingDeg(raw){
    if(typeof raw==='number'&&Number.isFinite(raw))return ((raw%360)+360)%360;
    const s=String(raw??'').trim();
    if(!s)return NaN;
    const num=Number(s.replace(/°|deg|degrees/gi,'').trim());
    if(Number.isFinite(num))return ((num%360)+360)%360;
    const clean=s.toUpperCase().replace(/\./g,'').replace(/\s+/g,' ');
    const exactIdx=COMPASS_POINTS_32.findIndex(p=>p.toUpperCase()===clean);
    if(exactIdx>=0)return exactIdx*11.25;
    const wordMap={
      NORTH:0,NORTHEAST:45,'NORTH-EAST':45,EAST:90,SOUTHEAST:135,'SOUTH-EAST':135,
      SOUTH:180,SOUTHWEST:225,'SOUTH-WEST':225,WEST:270,NORTHWEST:315,'NORTH-WEST':315,
      'NORTH-NORTHEAST':22.5,'EAST-NORTHEAST':67.5,'EAST-SOUTHEAST':112.5,'SOUTH-SOUTHEAST':157.5,
      'SOUTH-SOUTHWEST':202.5,'WEST-SOUTHWEST':247.5,'WEST-NORTHWEST':292.5,'NORTH-NORTHWEST':337.5,
    };
    if(Object.hasOwn(wordMap,clean))return wordMap[clean];
    return NaN;
  }
  function resolveVoicePlace(targetName){
    const q=String(targetName??'').trim().toLowerCase();
    if(!q)return null;
    const ports=HISTORICAL_COLONIAL_PORTS??[];
    const matchPort=ports.find(p=>p.name?.toLowerCase()===q||p.id?.toLowerCase()===q)
      ??ports.find(p=>p.name?.toLowerCase().includes(q)||p.id?.toLowerCase().includes(q));
    if(matchPort)return {lat:matchPort.latitude,lon:matchPort.longitude,name:matchPort.name,kind:'port'};
    const region=(SPANISH_MAIN_1550_REGIONS??[]).find(r=>r.name?.toLowerCase().includes(q)||r.id?.toLowerCase().includes(q));
    if(region&&Number.isFinite(region.latitude)&&Number.isFinite(region.longitude)){
      return {lat:region.latitude,lon:region.longitude,name:region.name,kind:'landmark'};
    }
    const lv=(LANDFALL_VIEWS??[]).find(r=>r.name?.toLowerCase().includes(q)||r.id?.toLowerCase().includes(q));
    if(lv&&Number.isFinite(lv.latitude)&&Number.isFinite(lv.longitude)){
      return {lat:lv.latitude,lon:lv.longitude,name:lv.name,kind:'landmark'};
    }
    return null;
  }
  function matchVoiceGood(query, goodsList){
    const q=String(query??'').trim().toLowerCase();
    if(!q||!Array.isArray(goodsList))return null;
    return goodsList.find(g=>g.id?.toLowerCase()===q||g.name?.toLowerCase()===q)
      ??goodsList.find(g=>g.name?.toLowerCase().includes(q)||q.includes(g.id?.toLowerCase()||'___'));
  }
  const LIVE_TOOL_SYNC_NAMES=new Set([
    'cast_off_or_dock','set_sail_trim','steer_helm','navigate_to_place','set_time_warp',
    'gunnery_order','ship_maintenance','trade_cargo','buy_provisions','shipyard_service',
    'tavern_service','manage_charters','sign_on_as_first_mate','sign_on_as_deckhand',
  ]);
  function syncScreensAfterLiveTool(name, result){
    if(!result?.ok||!LIVE_TOOL_SYNC_NAMES.has(name))return;
    portPanel?.refresh?.();
    chartDrawer?.refresh?.();
    updatePortCallRef?.();
    updateCrewUI?.();
    const noteText=result.message
      ||(name==='trade_cargo'&&result.action==='buy'?`Bought ${result.tonnes}t ${result.good} (${result.cost} coin).`:'')
      ||(name==='trade_cargo'&&result.action==='sell'?(result.sold?`Sold ${result.sold.join(', ')}.`:`Sold ${result.tonnes}t ${result.good} (+${result.income} coin).`):'')
      ||(name==='manage_charters'&&result.title?`Charter updated: ${result.title}.`:'');
    if(noteText&&liveChatDock?.active){
      liveChatDock.appendTurn({role:'system',text:`✓ ${noteText}`,final:true});
    }
  }
  async function handleLiveTool(name,args,ctx={}){
    const result=await handleLiveToolInner(name,args,ctx);
    syncScreensAfterLiveTool(name,result);
    return result;
  }
  async function handleLiveToolInner(name,args,{soul=null,authority=null,canRecruitMate=false,isCrewOrMate=false}={}){
    const auth=authority??classifyNpcVoiceAuthority({role:soul?.role,isFirstMate:Boolean(firstMate&&soul?.id===firstMate.id),isCrew:Boolean(isCrewOrMate&&(!firstMate||soul?.id!==firstMate.id)),canRecruitMate,hasLivePort:hasLivePortContact(),isAshore:Boolean(ashore.on)});
    if(name==='get_world_status'){
      const k=mateKnows();
      const v=voyageCtl?.voyage;
      return {
        port:k.town?.name??terrain?.port?.name??'At sea',
        date:k.now?.date?.text??'AD 1550',
        ashore:Boolean(ashore.on),
        hasFirstMate:Boolean(firstMate),
        firstMateName:firstMate?.name??null,
        moored:dockingBoarding?.state?.mooringPhase==='moored',
        anchored:Boolean(boat.anchorDeployed),
        berthInReach:Boolean(dockingBoarding?.lineTarget?.()),
        headingDeg:Math.round(((boat.heading??0)%360+360)%360),
        compassCourse:v?Math.round(v.compassCourse):null,
        warpTier:v?.tier??'deck',
        warpRate:Math.round(v?.rate??1),
        canvas:v?.canvas??'full',
        waypoints:(v?.waypoints??[]).map((w,i)=>({leg:i+1,name:w.name||`Waypoint ${i+1}`,lat:+w.lat.toFixed(3),lon:+w.lon.toFixed(3)})),
        wind:k.now?.ship?{knots:k.now.ship.windKnots,fromDeg:k.now.ship.windFrom,desc:k.now.ship.windWords}:null,
        stores:k.now?.ship?{foodDays:Math.round(k.now.ship.foodDays??0),waterDays:Math.round(k.now.ship.waterDays??0)}:null,
        purse:careerPort?Math.round(careerPort.purse):null,
        cargo:k.now?.captain?.cargo??[],
        recentNews:(k.news??[]).slice(-4).map(n=>({date:n.date,text:n.text})),
        topMarket:(k.market??[]).slice(0,8).map(g=>({id:g.id,good:g.name||g.id,buy:g.buy,sell:g.sell,held:g.held??0})),
      };
    }
    if(name==='cast_off_or_dock'&&auth.canCastOffOrAnchor){
      const act=String(args?.action||'').toLowerCase();
      if(act==='cast_off'){
        if(ashore.on)toggleShoreWalkRef?.();
        dockingBoarding?.castOff?.();
        if(boat.anchorDeployed)anchor?.weigh?.();
        updateAnchorUI?.();updateCrewUI?.();
        return {ok:true,action:'cast_off',message:'Lines cast off; vessel is clear of the quay.'};
      }
      if(act==='moor'){
        voyageCtl?.orderCanvas?.('furl');
        const ok=Boolean(dockingBoarding?.dockAtPier?.({terrain,portLabel:terrain?.region?.name}));
        updateCrewUI?.();
        return ok?{ok:true,action:'moor',message:'Heaving lines across to make fast alongside the quay.'}:{ok:false,error:'No pier or berth is within reach right now.'};
      }
      if(act==='drop_anchor'){
        const ok=Boolean(anchor?.drop?.(boat,anchorEnvironment));
        if(ok){commandFriendlyFleet(vessels,{type:'crew',id:'drop-anchor'},{anchorEnv:anchorEnvironment});sceneAudio?.order?.('drop-anchor',{boat});updateAnchorUI?.();}
        return ok?{ok:true,action:'drop_anchor',message:'Let go the bower anchor!'}:{ok:false,error:'Cannot drop anchor here (already anchored or water too deep).'};
      }
      if(act==='weigh_anchor'){
        const ok=Boolean(anchor?.weigh?.());
        if(ok){commandFriendlyFleet(vessels,{type:'crew',id:'weigh-anchor'},{anchorEnv:anchorEnvironment});sceneAudio?.order?.('weigh-anchor',{boat});updateAnchorUI?.();}
        return ok?{ok:true,action:'weigh_anchor',message:'Weighing anchor; hook coming home.'}:{ok:false,error:'Anchor is not deployed.'};
      }
      if(act==='go_ashore'&&auth.canNavigate){
        if(!ashore.on)toggleShoreWalkRef?.();
        return {ok:Boolean(ashore.on),action:'go_ashore',message:ashore.on?'Stepping ashore into town.':'No shore landing is in reach yet.'};
      }
      if(act==='board_ship'&&auth.canNavigate){
        if(ashore.on)toggleShoreWalkRef?.();
        return {ok:!ashore.on,action:'board_ship',message:'Back aboard the quarterdeck.'};
      }
      if(act==='hire_pilot_out'&&auth.canNavigate&&careerPort){
        if(ashore.on)toggleShoreWalkRef?.();
        const ok=careerPort.putToSea();
        return ok?{ok:true,action:'hire_pilot_out',message:'Harbour pilot aboard to carry us out past the bar.'}:{ok:false,error:'Not at a port with a harbour pilot available.'};
      }
      if(act==='hire_pilot_in'&&auth.canNavigate){
        const ok=Boolean(pilotInRef?.());
        return ok?{ok:true,action:'hire_pilot_in',message:'Harbour pilot bringing us into port.'}:{ok:false,error:'No port is within pilot range.'};
      }
      return {ok:false,error:'Unknown deck/landing action.'};
    }
    if(name==='set_sail_trim'&&auth.canSails){
      const trim=String(args?.trim||'').toLowerCase();
      const map={full:'full',reduced:'reduced',reef:'reduced',storm:'storm',hove:'hove',furl:'furl',transfer:'transfer'};
      const orderId=map[trim];
      if(!orderId)return {ok:false,error:'Unknown sail trim'};
      if(orderId==='transfer'){
        crew?.order?.(boat,'transfer');
      }else{
        voyageCtl?.orderCanvas?.(orderId);
        crew?.order?.(boat,orderId==='storm'?'weather':orderId==='hove'?'reduced':orderId);
      }
      updateCrewUI?.();
      return {ok:true,order:orderId,message:`Sail order executed: ${orderId}.`};
    }
    if(name==='steer_helm'&&auth.canSteerHelm){
      const act=String(args?.action||'').toLowerCase();
      const v=voyageCtl?.voyage;
      if(act==='tack'){
        voyageCtl?.tack?.();
        return {ok:true,action:'tack',message:'Hard a-lee! Coming about onto the other tack.'};
      }
      if(act==='keep_her_so'){
        voyageCtl?.keepHerSo?.();
        return {ok:true,action:'keep_her_so',heading:Math.round(boat.heading??0),message:`Steady as she goes on ${compassPointName(boat.heading??0)}.`};
      }
      if(act==='manual_helm'){
        voyageCtl?.manualSteering?.(true);
        return {ok:true,action:'manual_helm',message:'Helm handed over to the captain.'};
      }
      if(act==='turn_relative'){
        const delta=Number(args?.deltaDegrees);
        if(!Number.isFinite(delta))return {ok:false,error:'Need deltaDegrees (+starboard / -port).'};
        if(v){
          voyageCtl.alterCourse(delta);
          return {ok:true,action:'turn_relative',delta,newCourse:compassPointName(voyageCtl.helmsman.compassCourse),message:`Altered helm ${Math.abs(Math.round(delta))}° to ${delta>=0?'starboard':'larboard'}, now steering ${compassPointName(voyageCtl.helmsman.compassCourse)}.`};
        }
        boat.rudderTarget=Math.max(-35,Math.min(35,delta));
        return {ok:true,action:'turn_relative',delta};
      }
      if(act==='set_course'){
        const deg=parseVoiceBearingDeg(args?.bearing);
        if(!Number.isFinite(deg))return {ok:false,error:'Could not read compass bearing.'};
        const varEst=v?.pilot?.variationEstimate??v?.variation??0;
        const compass=((deg-varEst)%360+360)%360;
        voyageCtl?.orderCompassCourse?.(compass,{beat:Boolean(args?.beat)});
        return {ok:true,action:'set_course',bearing:compassPointName(deg),degrees:Math.round(deg),message:`Course set to ${compassPointName(deg)} (${Math.round(deg)}°).`};
      }
      return {ok:false,error:'Unknown helm action.'};
    }
    if(name==='navigate_to_place'&&auth.canNavigate){
      const mode=String(args?.mode||'direct').toLowerCase();
      if(mode==='clear_waypoints'){
        voyageCtl?.clearWaypoints?.();
        return {ok:true,mode,message:'Cleared all charted waypoints.'};
      }
      if(mode==='sail_waypoints'){
        const ok=Boolean(voyageCtl?.sailWaypoints?.());
        const wps=voyageCtl?.voyage?.waypoints??[];
        return ok?{ok:true,mode,legs:wps.length,next:wps[0]?.name||'Waypoint 1',message:`Steering charted waypoint route (${wps.length} legs).`}:{ok:false,error:'No waypoints are charted yet.'};
      }
      let target=null;
      if(Number.isFinite(Number(args?.lat))&&Number.isFinite(Number(args?.lon))){
        target={lat:Number(args.lat),lon:Number(args.lon),name:args?.targetName||'Charted point',kind:'waypoint'};
      }else if(args?.targetName){
        target=resolveVoicePlace(args.targetName);
      }
      if(!target)return {ok:false,error:`Could not find "${args?.targetName||''}" on the chart.`};
      const v=voyageCtl?.voyage;
      const from=v?.dr??v?.true??{lat:38.7,lon:-9.14};
      const brg=rhumbBearing(from.lat,from.lon,target.lat,target.lon);
      const distNm=rhumbDistanceNm(from.lat,from.lon,target.lat,target.lon);
      if(mode==='add_waypoint'){
        voyageCtl?.addWaypoint?.(target,{engage:true});
        return {ok:true,mode,target:target.name,bearing:compassPointName(brg),distanceNm:+distNm.toFixed(1),message:`Added ${target.name} as a charted waypoint (${compassPointName(brg)}, ${distNm<10?distNm.toFixed(1):Math.round(distNm)} nm) and set the helmsman on the route.`};
      }
      voyageCtl?.layCourse?.(brg,target);
      return {ok:true,mode:'direct',target:target.name,bearing:compassPointName(brg),distanceNm:+distNm.toFixed(1),message:`Course laid for ${target.name}: ${compassPointName(brg)} (${Math.round(brg)}°), ${distNm<10?distNm.toFixed(1):Math.round(distNm)} nm.`};
    }
    if(name==='set_time_warp'&&auth.canWarp){
      const tier=String(args?.tier||'deck').toLowerCase();
      if(!['deck','watch','passage','crossing'].includes(tier))return {ok:false,error:'Unknown warp tier.'};
      if(ashore.on&&tier!=='deck')return {ok:false,error:'Cannot warp passage time while walking ashore; return aboard and cast off first.'};
      voyageCtl?.setWarp?.(tier);
      const actual=voyageCtl?.voyage;
      return {ok:true,requested:tier,activeTier:actual?.tier??tier,rate:Math.round(actual?.rate??1),message:`Time watch set to ${actual?.tier??tier} (${Math.round(actual?.rate??1)}×).`};
    }
    if(name==='take_celestial_sight'&&auth.canNavigate){
      const res=voyageCtl?.takeSight?.();
      return res??{ok:false,error:'No ephemeris available.'};
    }
    if(name==='gunnery_order'&&auth.canGunnery&&shipGuns){
      const act=String(args?.action||'').toLowerCase();
      const side=act.includes('starboard')?'starboard':'port';
      if(act==='fire_port'||act==='fire_starboard'){
        if(shipGuns.canFire(side))shipGuns.fire(side);
        else if(shipGuns.canFireLoaded?.(side))shipGuns.fireLoaded(side);
        else shipGuns.prepare(side);
        gunControls?.update?.();helm?.update?.(performance.now(),true);
        return {ok:true,action:act,side,message:`${side} battery ordered to fire / run out.`};
      }
      if(act==='load'){
        shipGuns.prepare(shipGuns.selectedSide||'port');
        gunControls?.update?.();
        return {ok:true,action:'load',message:'Run out and load the guns!'};
      }
      if(act==='secure'){
        shipGuns.secure?.();
        gunControls?.update?.();
        return {ok:true,action:'secure',message:'Battery secured.'};
      }
      return {ok:false,error:'Unknown gunnery order.'};
    }
    if(name==='ship_maintenance'&&auth.canJuryRepair){
      const act=String(args?.action||'damage_report').toLowerCase();
      const d=boat.damage;
      if(act==='jury_repair'&&careerPort){
        const ok=careerPort.juryRepairWithTimber();
        return ok?{ok:true,action:'jury_repair',hullPct:Math.round((d?.hullIntegrity??1)*100),rigPct:Math.round((d?.rigIntegrity??1)*100),message:'Jury-repairs carried out with spare timber.'}:{ok:false,error:'No timber aboard or no repairs needed.'};
      }
      return {
        ok:true,action:'damage_report',
        hullPct:Math.round((d?.hullIntegrity??1)*100),
        rigPct:Math.round((d?.rigIntegrity??1)*100),
        leaks:d?.holes?.length??0,
        floodingTonnes:+(d?.floodingTonnes??0).toFixed(1),
        timberTonnes:Math.floor(boat.rawMaterialsTonnes??0),
      };
    }
    if(name==='open_or_close_view'){
      const vw=String(args?.view||'').toLowerCase();
      const want=args?.open===undefined?true:Boolean(args.open);
      if(vw==='minimal_hud'){setDiegeticMode?.(true);return {ok:true,view:vw,message:'Buttons and HUD hidden for clean voice-first immersion.'};}
      if(vw==='full_hud'){setDiegeticMode?.(false);return {ok:true,view:vw,message:'HUD controls restored.'};}
      if(vw==='toggle_hud'){const on=setDiegeticMode?.(!document.body.classList.contains('diegetic-mode'));return {ok:true,minimal:on};}
      if(vw==='chart'&&(auth.canNavigate||!want)){if(want)chartDrawer?.open?.();else chartDrawer?.close?.();return {ok:true,view:'chart',open:want};}
      if(vw==='port_panel'&&(auth.canNavigate||auth.canTrade||auth.canShipyard||auth.canTavern||auth.canCharters||!want)){
        if(want)openPortCallPanelRef?.();
        else portPanel?.close?.();
        return {ok:true,view:'port_panel',open:want};
      }
      if(vw==='spyglass'&&(auth.canNavigate||auth.canLookout)){setSpyglassActive(want);return {ok:true,view:'spyglass',open:want};}
      if(vw==='crows_nest'&&(auth.canNavigate||auth.canLookout)){setBoatViewStation(boat,'crows-nest');setCameraMode('boat');return {ok:true,view:'crows_nest'};}
      if(vw==='deck'&&(auth.canNavigate||auth.canLookout)){if(ashore.on)toggleShoreWalkRef?.();setBoatViewStation(boat,'deck');setCameraMode('boat');return {ok:true,view:'deck'};}
      if(vw==='ship_orbit'&&auth.canNavigate){setCameraMode('ship');return {ok:true,view:'ship_orbit'};}
      return {ok:false,error:'View unavailable for this role.'};
    }
    if(name==='get_port_market'&&careerPort){
      const view=careerPort.view();
      if(!view)return {ok:false,error:'Not currently in a trading port.'};
      return {
        ok:true,
        port:view.port?.name,
        purse:Math.round(view.purse),
        currency:view.currency?.plural??'pesos',
        holdUsed:view.hold?.used??0,
        holdCapacity:view.hold?.capacity??0,
        marketClosed:Boolean(view.marketClosed),
        marketClosedReason:view.marketClosedReason??null,
        goods:(view.goods??[]).map(g=>({id:g.id,name:g.name,buy:g.buy,sell:g.sell,held:g.held??0,offered:Boolean(g.offered)})),
        provisions:{foodDays:Math.round(view.stores?.foodDays??0),waterDays:Math.round(view.stores?.waterDays??0),cost:view.stores?.pay??view.stores?.cost??0,affordable:Boolean(view.stores?.affordable)},
        repair:{needed:Boolean(view.repair?.needed),cost:view.repair?.pay??view.repair?.cost??0,affordable:Boolean(view.repair?.affordable)},
        charterOffers:(view.charters?.offers??[]).slice(0,4).map(c=>({id:c.id,title:c.title,reward:c.reward,destination:c.destinationPortName||c.patrolLabel})),
        activeCharters:(view.charters?.active??[]).map(c=>({id:c.id,title:c.title,canDeliver:Boolean(c.canDeliver),progress:c.progressLabel})),
      };
    }
    if(name==='trade_cargo'&&auth.canTrade&&careerPort){
      const view=careerPort.view();
      if(!view)return {ok:false,error:'Not at a trading port.'};
      if(view.marketClosed)return {ok:false,error:view.marketClosedReason||'Market is closed.'};
      const act=String(args?.action||'').toLowerCase();
      const goodQuery=String(args?.good||'').trim().toLowerCase();
      if(act==='sell'&&goodQuery==='all'){
        let totalT=0, totalIncome=0;
        const sold=[];
        for(const g of view.goods??[]){
          if((g.held??0)>0){
            const r=careerPort.sell(g.id,Infinity);
            if(r.tonnes>0){totalT+=r.tonnes;totalIncome+=r.income;sold.push(`${r.tonnes}t ${g.name} (+${r.income})`);}
          }
        }
        if(!totalT)return {ok:false,error:'Hold has no cargo to sell.'};
        voyageCtl?.showToast?.(`Sold ${sold.join(', ')} — purse now ${Math.round(careerPort.purse)} ${view.currency?.plural||'pesos'}.`,7);
        return {ok:true,action:'sell',sold,totalTonnes:totalT,income:totalIncome,purse:Math.round(careerPort.purse)};
      }
      const g=matchVoiceGood(goodQuery,view.goods);
      if(!g)return {ok:false,error:`No good matching "${args?.good}" in this market. Available: ${(view.goods??[]).map(x=>x.name).join(', ')}.`};
      const qty=Number(args?.tonnes);
      if(act==='buy'){
        const want=Number.isFinite(qty)&&qty>0?Math.round(qty):1;
        const res=careerPort.buy(g.id,want);
        if(!res.tonnes)return {ok:false,error:res.hostile?'Crown standing is hostile; trade barred.':'Could not buy (insufficient coin, hold space, or stock).',purse:Math.round(careerPort.purse),price:g.buy};
        voyageCtl?.showToast?.(`Bought ${res.tonnes}t ${g.name} for ${res.cost} ${view.currency?.plural||'pesos'}.`,6);
        return {ok:true,action:'buy',good:g.name,tonnes:res.tonnes,cost:res.cost,purse:Math.round(careerPort.purse)};
      }
      if(act==='sell'){
        const want=Number.isFinite(qty)&&qty>0?Math.round(qty):Infinity;
        const res=careerPort.sell(g.id,want);
        if(!res.tonnes)return {ok:false,error:`No ${g.name} in the hold to sell.`};
        voyageCtl?.showToast?.(`Sold ${res.tonnes}t ${g.name} for ${res.income} ${view.currency?.plural||'pesos'}.`,6);
        return {ok:true,action:'sell',good:g.name,tonnes:res.tonnes,income:res.income,purse:Math.round(careerPort.purse)};
      }
      return {ok:false,error:'Action must be buy or sell.'};
    }
    if(name==='buy_provisions'&&auth.canTrade&&careerPort){
      const kind=String(args?.kind||'provisions').toLowerCase();
      if(kind==='ordnance'){
        const ok=careerPort.resupplyOrdnance();
        return ok?{ok:true,kind:'ordnance',purse:Math.round(careerPort.purse),message:'Powder and shot stowed in the magazine.'}:{ok:false,error:'Magazine is full or purse too light.'};
      }
      const ok=careerPort.provision();
      return ok?{ok:true,kind:'provisions',purse:Math.round(careerPort.purse),foodDays:Math.round(voyageCtl?.voyage?.provisions?.food??0),waterDays:Math.round(voyageCtl?.voyage?.provisions?.water??0),message:'Fresh water casks, biscuit, and salt provisions loaded aboard.'}:{ok:false,error:'Stores are full or purse too light.'};
    }
    if(name==='shipyard_service'&&auth.canShipyard&&careerPort){
      const act=String(args?.action||'quote').toLowerCase();
      const view=careerPort.view();
      if(act==='quote')return {ok:true,repair:view?.repair??null,refits:(view?.refits??[]).filter(r=>!r.installed&&r.available).map(r=>({id:r.id,name:r.name,cost:r.cost}))};
      if(act==='repair_hull'){
        const ok=careerPort.repair();
        return ok?{ok:true,action:'repair_hull',purse:Math.round(careerPort.purse),message:'Shipwrights repaired hull and rigging.'}:{ok:false,error:'No repairs needed or insufficient coin.'};
      }
      if(act==='buy_refit'&&args?.refitId){
        const ok=careerPort.buyRefit(String(args.refitId));
        return ok?{ok:true,action:'buy_refit',refitId:args.refitId,purse:Math.round(careerPort.purse)}:{ok:false,error:'Refit unavailable or unaffordable.'};
      }
      return {ok:false,error:'Unknown shipyard action.'};
    }
    if(name==='tavern_service'&&auth.canTavern&&careerPort){
      const act=String(args?.action||'buy_round').toLowerCase();
      if(act==='buy_round'){
        if(careerPort.purse<15)return {ok:false,error:'Not enough coin (need 15) for a round.'};
        careerPort.ledger.purse-=15;
        if(voyageCtl?.voyage)voyageCtl.voyage.morale=Math.min(1,(voyageCtl.voyage.morale??0.85)+0.12);
        careerStore.write({career:careerPort.ledger});voyageCtl?.saveNow?.();
        return {ok:true,action:'buy_round',purse:Math.round(careerPort.purse),message:'Poured a round for the company; morale rises!'};
      }
      if(act==='hire_crew'){
        const ok=careerPort.hireCrew();
        return ok?{ok:true,action:'hire_crew',purse:Math.round(careerPort.purse),message:'Fresh hands signed from the taproom.'}:{ok:false,error:'Crew is already at full complement or coin is short.'};
      }
      return {ok:false,error:'Unknown tavern action.'};
    }
    if(name==='manage_charters'&&auth.canCharters&&careerPort){
      const act=String(args?.action||'list').toLowerCase();
      const view=careerPort.view();
      if(act==='list')return {ok:true,offers:view?.charters?.offers??[],active:view?.charters?.active??[]};
      if(act==='accept'){
        const id=args?.charterId||view?.charters?.offers?.[0]?.id;
        if(!id)return {ok:false,error:'No charter offers available.'};
        return careerPort.acceptCharter(id);
      }
      if(act==='deliver'){
        const ready=args?.charterId||(view?.charters?.active??[]).find(c=>c.canDeliver)?.id;
        if(!ready)return {ok:false,error:'No active charter is ready to deliver here.'};
        return careerPort.deliverCharter(ready);
      }
      if(act==='hire_pilot'){
        const paid=careerPort.hirePilot();
        return {ok:true,paid,purse:Math.round(careerPort.purse)};
      }
      if(act==='buy_pardon')return {ok:careerPort.buyPardon(),purse:Math.round(careerPort.purse)};
      if(act==='buy_marque')return {ok:careerPort.buyLetterOfMarque(),purse:Math.round(careerPort.purse)};
      return {ok:false,error:'Unknown charter action.'};
    }
    if(name==='get_first_mate_leads'&&auth.canShareMateLeads){
      const leads=await refreshMateLeadsCache();
      const filtered=leads.filter(l=>l.id!==soul?.id);
      for(const l of filtered.slice(0,3))heardMateLeads.add(l.id);
      return {ok:true,hasFirstMate:Boolean(firstMate),leads:filtered.slice(0,4)};
    }
    if(name==='sign_on_as_first_mate'&&auth.canRecruitMate&&soul&&Number.isFinite(soul.id)&&soul.id>=0){
      await storyMateChoose(soul.id);
      return {ok:true,signedOn:true,name:soul.name,message:`${soul.name} has signed articles as First Mate.`};
    }
    if(name==='sign_on_as_deckhand'&&auth.canRecruitDeckhand&&careerPort){
      const cas=boat.damage?.crewCasualties;
      const bounty=NEW_WORLD_ERA.costs.handBounty;
      if(!cas||((cas.killed??0)+(cas.wounded??0))<=0)return {ok:false,error:'Company is already at full complement.'};
      if(careerPort.purse<bounty)return {ok:false,error:`Need ${bounty} coin for hand bounty.`};
      careerPort.ledger.purse-=bounty;
      if(cas.wounded>0)cas.wounded--;else if(cas.killed>0){cas.killed--;careerPort.ledger.handsLost=(careerPort.ledger.handsLost??0)+1;}
      cas.able=Math.min(cas.total,(cas.able??0)+1);
      careerStore.write({career:careerPort.ledger});
      reviveCompany(crew?.state);refreshCrewRosterDOM?.();updateCrewUI?.();
      return {ok:true,signedDeckhand:true,cost:bounty,purse:Math.round(careerPort.purse)};
    }
    if(name==='perform_beat'){
      const gesture=String(args?.gesture||'beat').toLowerCase();
      const emotion=args?.emotion?String(args.emotion).toLowerCase():null;
      const tgt=args?.target?String(args.target).toLowerCase():null;
      let aimDir=null;
      const compassMap={north:[0,0,-1],south:[0,0,1],east:[1,0,0],west:[-1,0,0]};
      if(tgt&&compassMap[tgt]){
        aimDir=compassMap[tgt];
      }else if(tgt==='ship'||tgt==='harbor'||tgt==='sea'){
        const fromX=engagedNpc?.actor?.x??cam.x;
        const fromZ=engagedNpc?.actor?.z??cam.z;
        let toX=boat?.x??fromX,toZ=boat?.z??(fromZ+20);
        if(tgt==='harbor'&&terrain?.port){toX=terrain.port.x??toX;toZ=terrain.port.z??toZ;}
        else if(tgt==='sea'&&terrain?.port){
          const dx=(boat?.x??fromX)-(terrain.port.x??fromX);
          const dz=(boat?.z??fromZ)-(terrain.port.z??fromZ);
          if(Math.hypot(dx,dz)>2){toX=fromX+dx;toZ=fromZ+dz;}
          else{toX=fromX-100;toZ=fromZ+40;}
        }
        const dx=toX-fromX,dz=toZ-fromZ,len=Math.hypot(dx,dz);
        if(len>0.5)aimDir=[dx/len,0.06,dz/len];
      }
      facialSpeech?.triggerBeat?.({gesture,emotion,aimDir,intensity:0.94,holdSec:2.1});
      return {ok:true,performed:true,gesture,emotion,target:tgt};
    }
    if(name==='end_conversation'){
      const rawReason=String(args?.reason||'dismissed').toLowerCase();
      const reason=['dismissed','angered','pressed_for_time'].includes(rawReason)?rawReason:'dismissed';
      const farewellNote=String(args?.farewellNote||'').trim();
      const whoName=soul?.name||engagedNpc?.soul?.name||'They';
      if(reason==='angered'){
        if(soul?.id!=null)angeredNpcUntil.set(soul.id,Date.now()+90_000);
        facialSpeech?.updateLiveStream?.({
          emotion:{mood:'grave',smile:0,frown:0.92,browRaise:0,browFurrow:0.95,eyeSquint:0.25},
        });
        facialSpeech?.triggerBeat?.({gesture:'stop',emotion:'angry',intensity:0.95,holdSec:2.0});
      }
      const finishLeave=({reason:why,farewellNote:note})=>{
        endLiveConversation({silentDisconnect:true});
        if(folkCard?.open)folkCard.hide();
        if(why==='angered'){
          voyageCtl?.showToast?.(`${whoName} broke off the conversation and walked away in anger.`,5);
        }else if(why==='pressed_for_time'){
          voyageCtl?.showToast?.(`${whoName} excused themselves and hurried back to their duties${note?` (${note})`:''}.`,5);
        }
      };
      if(geminiLive.active){
        geminiLive.scheduleEndAfterTurn({reason,farewellNote,onEnded:finishLeave});
      }else{
        finishLeave({reason,farewellNote});
      }
      return {ok:true,ending:true,reason,message:`Conversation will conclude cleanly after you finish your closing words (${reason}).`};
    }
    return {ok:false,error:'Action unavailable for your role in this context.'};
  }
  function endLiveConversation({ silentDisconnect = false } = {}){
    const hadSession=Boolean(liveSession);
    liveSession=null;
    if(!silentDisconnect&&geminiLive?.active){
      geminiLive.disconnect({endedBy:'manual'});
    }
    liveChatDock?.closeSession?.({clearHistory:true});
    storyteller?.setLiveState?.({active:false,connecting:false,micActive:false,label:''});
    folkLiveUi?.setState?.({state:'idle',micActive:false,speaking:false});
    if(hadSession||engagedNpc)releaseEngagedNpc({keepLive:true});
  }
  liveDockActions.toggleMic=async()=>{
    if(geminiLive.state==='connected'){
      if(geminiLive.micActive)geminiLive.stopMic();
      else await geminiLive.startMic();
    }else if(liveSession?.resumeFn){
      await liveSession.resumeFn('',{withMic:true});
    }
  };
  liveDockActions.sendText=async(txt)=>{
    maybeTriggerSpokenEmote?.(txt);
    if(geminiLive.state==='connected'){
      geminiLive.sendText(txt);
    }else if(liveSession?.resumeFn){
      await liveSession.resumeFn(txt,{withMic:false});
    }
  };
  liveDockActions.end=()=>endLiveConversation();
  const geminiLive=createGeminiLiveController({
    tokenEndpoint:'./api/live-token',
    facialSpeech,
    onState:st=>{
      const on=st.state==='connected', conn=st.state==='connecting';
      if(liveSession){
        const whoName=st.character?.name||liveSession.speakerName||engagedNpc?.soul?.name||'Speaker';
        const roleTag=st.character?.role||liveSession.role||'';
        const voiceLbl=st.profile?`${st.profile.voice} · ${st.profile.tongue}`:undefined;
        const note=conn?'Connecting Gemini 4 Live…':(st.state==='error'?(st.error||'Live voice error'):'');
        liveChatDock?.setConnectionState?.({
          state:st.state==='idle'?'paused':st.state,
          micActive:Boolean(on&&st.micActive),
          speaking:Boolean(on&&st.speaking),
          speakerName:whoName,
          role:roleTag,
          voiceLabel:voiceLbl,
          statusNote:note,
        });
      }
      if(liveSession?.kind==='mate'){
        const label=conn?'Connecting Gemini 4 Live…':(on&&st.profile?`${st.profile.voice} · ${st.profile.tongue} · Live${st.micActive?' (Mic)':''}`:(st.state==='error'?(st.error||'Live error'):''));
        storyteller?.setLiveState?.({active:on,connecting:conn,micActive:st.micActive,label});
      }else{
        storyteller?.setLiveState?.({active:false,connecting:false,micActive:false,label:''});
      }
      folkLiveUi?.setState?.(st);
      if(st.state==='idle'&&liveSession){
        const explicitEnd=st.endedBy==='manual'||st.endedBy==='dismissed'||st.endedBy==='angered'||st.endedBy==='pressed_for_time';
        if(explicitEnd){
          endLiveConversation({silentDisconnect:true});
        }else{
          // Transient network/timeout drop: keep the conversation alive and resumable in the dock!
          const note=st.reason||'Connection paused — type below or click Mic to continue, or × to end.';
          liveChatDock?.setConnectionState?.({state:'paused',micActive:false,speaking:false,statusNote:note});
          liveChatDock?.appendTurn?.({role:'system',text:note,final:true});
        }
      }
    },
    onTranscript:ev=>{
      if(!ev?.text)return;
      if(ev.role==='user')maybeTriggerSpokenEmote?.(ev.text);
      if(liveChatDock?.active)liveChatDock.appendTurn(ev);
      if(liveSession?.kind==='mate')storyteller?.showLiveTurn?.(ev);
    },
    onError:msg=>{
      if(!msg)return;
      if(/404|not found|unavailable/i.test(String(msg))&&geminiLive.state!=='connected'){
        endLiveConversation({silentDisconnect:true});
        return;
      }
      if(liveChatDock?.active){
        liveChatDock.setConnectionState({state:'error',micActive:false,speaking:false,statusNote:msg});
        liveChatDock.appendTurn({role:'system',text:msg,final:true});
      }else{
        voyageCtl?.showToast?.(`Live voice: ${msg}`,5);
      }
    },
  });
  async function startMateLive({ withMic = true, greetingText = '', expand = false } = {}){
    if(!firstMate){
      voyageCtl?.showToast?.('You have no First Mate yet — go ashore and speak with townsfolk to recruit one.',6);
      return {ok:false,error:'No First Mate recruited yet'};
    }
    const knows=mateKnows();
    syncShipMateFaceId();
    engageActiveMate({keepLive:true});
    const sameSpeaker=liveSession?.kind==='mate'&&liveSession.soulId===firstMate.id;
    const character={id:firstMate.id,name:firstMate.name,sex:firstMate.sex,age:firstMate.age,role:firstMate.role||'first mate',port:firstMate.port,people:firstMate.people,skills:firstMate.skills,about:firstMate.about};
    const authority=classifyNpcVoiceAuthority({role:'first mate',isFirstMate:true,hasLivePort:hasLivePortContact(),isAshore:Boolean(ashore.on)});
    liveSession={
      kind:'mate',
      soulId:firstMate.id,
      speakerName:firstMate.name,
      role:firstMate.role||'First Mate',
      isCrewOrMate:true,
      target:null,
      resumeFn:(txt,opts)=>startMateLive({withMic:Boolean(opts?.withMic),greetingText:txt||'The captain continues speaking with you.'}),
    };
    liveChatDock?.openSession?.({
      speakerName:firstMate.name,
      role:firstMate.role||'First Mate',
      clearHistory:!sameSpeaker,
      expand,
    });
    liveChatDock?.setConnectionState?.({state:'connecting',micActive:false,speaking:false,statusNote:'Opening Gemini 4 Live…'});
    const tools=buildNpcLiveTools({authority});
    const res=await geminiLive.connect({
      speakerIdentity:CREW_FACE_SPEAKER_MATE_ID,
      character,
      doing:ashore.on?'walking beside the captain ashore':'standing watch on deck beside the captain',
      worldContext:{...knows,recentlyAngered:isNpcRecentlyAngered(firstMate?.id)},
      authority,
      tools,
      onTool:(name,args)=>handleLiveTool(name,args,{soul:firstMate,authority,canRecruitMate:false,isCrewOrMate:true}),
      greetingText:greetingText||`The captain (${knows.captain?.title??'Captain'} ${knows.captain?.name??''}, ${knows.captain?.sex==='female'?'she/her':'he/him'}, age ${knows.captain?.age??26}${knows.captain?.generation>1?`, generation ${knows.captain.generation}`:''}) has turned to speak with you. Address them naturally and await orders.`,
    });
    if(!res?.ok){
      endLiveConversation({silentDisconnect:true});
      storyteller?.setOpen?.(true);
      return res;
    }
    if(withMic)await geminiLive.startMic();
    return res;
  }
  async function startNpcLive(found,{card:knownCard=null,withMic=true,greetingText='',expand=false}={}){
    if(!found?.soul)return {ok:false,error:'No person selected'};
    if(!firstMate&&hasLivePortContact())await refreshMateLeadsCache();
    const soul=found.soul;
    const isBoardSoul=Number.isFinite(soul.id)&&soul.id>=0;
    const isMyMate=Boolean(firstMate&&isBoardSoul&&firstMate.id===soul.id);
    if(isMyMate)return startMateLive({withMic,greetingText,expand});
    engageNpcFromTarget(found,{keepLive:true});
    const isDeckPerson=Boolean(found.deck);
    let card=knownCard;
    if(!card&&isBoardSoul&&boardLife?.state==='alive'){
      try{const ans=await folkCardOf(soul.id);if(ans?.card)card=folkCardFacts(ans.card);}catch{/* ignore */}
    }
    const knows=mateKnows();
    const isAdult=!Number.isFinite(soul.age)||soul.age>=16;
    const canRecruitMate=Boolean(isBoardSoul&&!isMyMate&&isAdult&&boardLife?.state==='alive'&&hasLivePortContact());
    const casNow=boat.damage?.crewCasualties;
    const needHands=Boolean(isBoardSoul&&!isMyMate&&isAdult&&casNow&&((casNow.killed??0)+(casNow.wounded??0))>0&&careerPort);
    const character={
      id:soul.id,name:soul.name,sex:soul.sex,age:soul.age,
      role:soul.role||(isDeckPerson?'sailor':'citizen'),
      port:knows.town?.name??terrain?.port?.name??'Lisboa',
      people:portFolkCulture(terrain?.port),
      skills:card?.skills??[],
      about:{nature:card?.nature??'',learning:card?.learning??''},
    };
    const authority=classifyNpcVoiceAuthority({
      role:character.role,
      isFirstMate:false,
      isCrew:Boolean(isDeckPerson),
      canRecruitMate,
      canRecruitDeckhand:needHands,
      hasLivePort:hasLivePortContact(),
      isAshore:Boolean(ashore.on),
    });
    const sameSpeaker=liveSession?.kind==='npc'&&liveSession.soulId===soul.id;
    liveSession={
      kind:'npc',
      soulId:soul.id,
      speakerName:soul.name,
      role:character.role,
      isCrewOrMate:Boolean(isDeckPerson),
      target:found,
      resumeFn:(txt,opts)=>startNpcLive(found,{card,withMic:Boolean(opts?.withMic),greetingText:txt||'The captain continues speaking with you.'}),
    };
    liveChatDock?.openSession?.({
      speakerName:soul.name,
      role:character.role,
      clearHistory:!sameSpeaker,
      expand,
    });
    liveChatDock?.setConnectionState?.({state:'connecting',micActive:false,speaking:false,statusNote:'Opening Gemini 4 Live…'});
    const tools=buildNpcLiveTools({authority});
    const res=await geminiLive.connect({
      speakerIdentity:engagedNpc?.speakerIdentity??resolveSpeakerIdentityForSoul(soul.id),
      character,
      card,
      doing:found.doing??'',
      worldContext:{...knows,recentlyAngered:isNpcRecentlyAngered(soul?.id)},
      authority,
      tools,
      onTool:(name,args)=>handleLiveTool(name,args,{soul,authority,canRecruitMate,isCrewOrMate:Boolean(isDeckPerson)}),
      greetingText:greetingText||`The captain (${knows.captain?.title??'Captain'} ${knows.captain?.name??''}, ${knows.captain?.sex==='female'?'she/her':'he/him'}, age ${knows.captain?.age??26}) has just stepped up to speak with you. Greet them briefly in character using the right honorific.`,
    });
    if(!res?.ok){
      endLiveConversation({silentDisconnect:true});
      return res;
    }
    if(withMic)await geminiLive.startMic();
    return res;
  }
  startDiegeticLiveWithTarget=(found,opts={})=>startNpcLive(found,{...opts,expand:false});
  openMateLiveFromScreenRef=async()=>{
    if(liveSession&&liveChatDock?.active){
      liveChatDock.focusInput();
      return;
    }
    await startMateLive({withMic:true,expand:true});
  };
  converseLiveNearest=async()=>{
    if(geminiLive.active){
      if(geminiLive.micActive)geminiLive.stopMic();
      else await geminiLive.startMic();
      return;
    }
    if(liveSession?.resumeFn){
      await liveSession.resumeFn('',{withMic:true});
      return;
    }
    // Look for a person directly near the centre of view first (works both aboard deck & ashore)
    const rect=canvas.getBoundingClientRect();
    const centerHit=folkUnder(rect.left+rect.width*0.5,rect.top+rect.height*0.48);
    if(centerHit?.soul){
      storyAsked={id:centerHit.soul.id,name:centerHit.soul.name};
      await startNpcLive(centerHit,{withMic:true});
      return;
    }
    if(firstMate){
      await startMateLive({withMic:true});
      return;
    }
    voyageCtl?.showToast?.('No First Mate aboard yet — face a crew hand or walk ashore and look at any townsperson, then press C or click to talk.',6);
  };
  async function toggleMateLive(){
    if(liveSession?.kind==='mate'&&geminiLive.active){
      endLiveConversation();
      return;
    }
    await startMateLive({withMic:true,expand:true});
  }
  window.oceanLive={
    handleTool:handleLiveTool,
    converseNearest:converseLiveNearest,
    endConversation:endLiveConversation,
    refreshLeads:refreshMateLeadsCache,
    dock:liveChatDock,
    get leads(){return cachedMateLeads;},
    get heardLeads(){return [...heardMateLeads];},
    get firstMate(){return firstMate;},
    get engagedNpc(){return engagedNpc;},
    get session(){return liveSession?{kind:liveSession.kind,soulId:liveSession.soulId,speakerName:liveSession.speakerName,role:liveSession.role}:null;},
    get active(){return geminiLive.active;},
  };
  function speakStoryLine(line){
    if(!line||line.kind!=='say'||!line.text)return;
    if(geminiLive.active)return;
    const knows=mateKnows();
    const isMateLine=line.person==null||line.person===firstMate?.id;
    let speakerIdentity=CREW_FACE_SPEAKER_MATE_ID;
    let character;
    if(isMateLine){
      const deckMate=syncShipMateFaceId();
      if(firstMate){
        character={
          id:firstMate.id,name:firstMate.name,sex:firstMate.sex,age:firstMate.age,
          role:firstMate.role||'first mate',port:firstMate.port,people:firstMate.people,
          skills:firstMate.skills,about:firstMate.about,
        };
      }else{
        character={
          id:deckMate?.crewIndex??1,name:deckMate?.name??'Tomás',sex:deckMate?.sex??'male',
          age:deckMate?.soul?.age??36,role:'first mate',
          port:knows.now?.voyage?.from??knows.town?.name??terrain?.port?.name??'Lisboa',
          about:{nature:'steady, weathered'},
        };
      }
    }else{
      const folkList=folkSeen()?.souls;
      const folkIdx=folkList?folkList.findIndex(one=>one?.id===line.person):-1;
      const watchList=watchSeen();
      const watchIdx=folkIdx<0&&watchList?watchList.findIndex(s=>s.soul?.id===line.person):-1;
      const watchPerson=watchIdx>=0?watchList[watchIdx]:null;
      if(watchPerson&&!(Number.isInteger(watchPerson.faceIdentity)&&watchPerson.faceIdentity>=0)){
        watchPerson.faceIdentity=(0x3E0000+watchIdx)>>>0;
      }
      speakerIdentity=line.speakerIdentityOverride!=null?(line.speakerIdentityOverride>>>0):(folkIdx>=0?(folkIdx>>>0):(watchPerson?watchPerson.faceIdentity:(Number(line.person)>>>0)));
      const seen=folkIdx>=0?folkList[folkIdx]:watchPerson?.soul;
      character={
        id:line.person,name:seen?.name??line.who??'Townsperson',sex:seen?.sex??'m',
        age:seen?.age??32,role:seen?.role??'citizen',
        port:knows.town?.name??terrain?.port?.name??'Lisboa',
        people:portFolkCulture(terrain?.port),
      };
    }
    facialSpeech.speak({speakerIdentity,text:line.text,character,worldContext:knows,nowSec:performance.now()*0.001});
  }
  const mateTown={name:null,at:-Infinity,data:null,asking:false};
  function mateTownRecordLive(){
    const name=boardLife?.state==='alive'?rawPortName():null,now=performance.now();
    if(!name){mateTown.name=null;mateTown.data=null;return null;}
    if((name!==mateTown.name||now-mateTown.at>60000)&&!mateTown.asking){
      mateTown.asking=true;if(name!==mateTown.name)mateTown.data=null;mateTown.name=name;
      boardLife.panel('advisor-state',{path:'settlement:'+name}).then(data=>{
        if(mateTown.name===name&&data?.name){
          const isLisbon=/lisbo[an]?/i.test(name);
          mateTown.data=isLisbon?{...data,palace:'Paço da Ribeira (Terreiro do Paço) & Alcáçova Keep'}:data;
          if(hasLivePortContact()){captureLivePortIntel();storyteller?.refresh();}
        }
      },()=>{}).finally(()=>{mateTown.asking=false;mateTown.at=performance.now();});
    }
    return mateTown.data;
  }
  function mateMarketLive(boardMarketOverride=null){
    const v=voyageCtl?.voyage,region=terrain?.region,era=careerPort?.era;
    if(!v||!region||!era||!terrain?.port)return null;
    try{
      const ledger=careerPort.ledger,year=new Date(v.dateMs).getUTCFullYear(),port=ledger?.cargo?findHistoricalColonialPort(region.latitude,region.longitude,region.id,year):null;
      if(!port)return null;
      if(boardMarketOverride){
        const tempLedger={...ledger,boardMarkets:{...(ledger.boardMarkets??{}),[port.id]:boardMarketOverride}};
        return goodsInSeason(era,year).map(good=>({...marketQuote(era,tempLedger,port,good,v.dateMs),usual:good.price}));
      }
      return goodsInSeason(era,year).map(good=>({...marketQuote(era,ledger,port,good,v.dateMs),usual:good.price}));
    }catch{return null;}
  }
  function recordBoardHistoricalLog(boardMarketOverride=null){
    if(boardLife?.state!=='alive')return;
    const dateMs=gameDateMs();
    if(!Number.isFinite(dateMs))return;
    const dayBucket=Math.floor(dateMs/86400000);
    const snap={
      dayBucket,
      dateMs,
      boardDay:boardLife.day,
      realm:buildLiveRealm(),
      town:mateTown.data,
      market:mateMarketLive(boardMarketOverride),
      news:(boardLife.news??[]).slice(-8).map(n=>n?.text?{...n,text:localizeBoardChronicle(n.text)}:n),
    };
    if(boardHistoricalLog.length&&boardHistoricalLog[boardHistoricalLog.length-1].dayBucket===dayBucket){
      boardHistoricalLog[boardHistoricalLog.length-1]=snap;
    }else{
      boardHistoricalLog.push(snap);
      if(boardHistoricalLog.length>90)boardHistoricalLog.splice(0,boardHistoricalLog.length-90);
    }
  }
  function captureLivePortIntel(){
    if(!hasLivePortContact())return null;
    const portId=terrain?.region?.id||boardLife?.port||careerPort?.here?.id||'lisbon';
    const portName=rawPortName()||terrain?.region?.name||'Lisboa';
    const rec=snapshotPortIntel(sessionIntelLedger,{
      portId,
      portName,
      dateMs:gameDateMs(),
      boardDay:boardLife?.day??null,
      town:mateTownRecordLive(),
      market:mateMarketLive(),
      realm:buildLiveRealm(),
      news:boardLife?.state==='alive'?boardLife.news.slice(-8):[],
    });
    if(careerPort?.ledger)careerPort.ledger.intelLedger=sessionIntelLedger;
    return rec;
  }
  function hailShipKey(kind,target){
    if(!target)return '';
    if(kind==='trade'){
      const portId=terrain?.region?.id||'port';
      return `trade:${portId}:${target.id??target.shipName??''}`;
    }
    const id=target.id??target.encounterId??target.boat?.shipName??target.shipName??target.name??'';
    return `encounter:${id}`;
  }
  function isShipHailed(key,nowMs=gameDateMs()){
    if(!key)return false;
    const at=hailedShips.get(key);
    if(at==null)return false;
    if(Number.isFinite(nowMs)&&Number.isFinite(at)&&Math.abs(nowMs-at)>=HAIL_SHIP_COOLDOWN_MS){
      hailedShips.delete(key);
      return false;
    }
    return true;
  }
  function findHailableShip(maxRangeM=280){
    const nowMs=gameDateMs();
    const tvList=terrain?.tradeVessels?.locate?.()??[];
    const off=terrain?.getWorldOffset?.()??{x:0,z:0};
    let best=null,bestD=maxRangeM;
    for(const tv of tvList){
      if(!tv||tv.sunk)continue;
      const key=hailShipKey('trade',tv);
      if(isShipHailed(key,nowMs))continue;
      const d=Math.hypot((tv.x??0)+off.x-boat.x,(tv.z??0)+off.z-boat.z);
      if(d<=bestD){bestD=d;best={kind:'trade',key,tv,target:tv,name:tv.shipName||'Passing Barque',distanceM:d};}
    }
    const encV=getEncounterVessel();
    if(encV?.boat&&!encV.dormantEncounter&&encV.boat.showProw&&encV.faction!=='enemy'&&!encV.boat.damage?.sunk){
      const key=hailShipKey('encounter',encV);
      if(!isShipHailed(key,nowMs)){
        const d=Math.hypot((encV.boat.x??0)-boat.x,(encV.boat.z??0)-boat.z);
        if(d<=bestD){bestD=d;best={kind:'encounter',key,vessel:encV,target:encV.boat,name:encV.boat.shipName||encV.name||'Passing Sail',distanceM:d};}
      }
    }
    return best;
  }
  function hailNearbyShip(maxRangeM=280){
    const found=findHailableShip(maxRangeM);
    if(!found)return {ok:false,reason:`No un-hailed passing vessel within speaking-trumpet hail (<= ${maxRangeM} m).`};
    const best=found.target,bestD=found.distanceM,bestSource=found.kind;
    const nowMs=gameDateMs();
    hailedShips.set(found.key,nowMs);
    const transitDays=Math.max(0.25,Number(best.progress??0.25)*3);
    const departedDateMs=Math.round(nowMs-transitDays*86400000);
    const portId=terrain?.region?.id||'lisbon';
    const portName=rawPortName()||'Lisboa';
    let hist=null;
    for(let i=boardHistoricalLog.length-1;i>=0;i--){
      if(boardHistoricalLog[i].dateMs<=departedDateMs+43200000){hist=boardHistoricalLog[i];break;}
    }
    if(!hist&&boardHistoricalLog.length)hist=boardHistoricalLog[0];
    const packet={
      originPort:{id:portId,name:portName},
      destPort:{id:best.homePort?.toLowerCase?.()||'seville',name:best.homePort||'afar'},
      departedDateMs,
      transitDays,
      shipName:best.shipName||(bestSource==='encounter'?'Passing Sail':'Passing Barque'),
      shipKind:bestSource==='encounter'?'sailing vessel':(best.mode==='river'?'river barque':'caravel'),
      masterName:best.captain?.name||best.pilot?.name||'her master',
      marketSnapshot:hist?.market??null,
      realmSnapshot:hist?.realm??null,
      townSnapshot:hist?.town??null,
      newsItems:hist?.news??[],
      rumor:`Spoke ${best.shipName||'a passing vessel'} (${Math.round(bestD)} m off, outbound from ${portName}).`,
    };
    const merged=mergeHailIntel(sessionIntelLedger,packet,nowMs);
    if(careerPort?.ledger)careerPort.ledger.intelLedger=sessionIntelLedger;
    if(merged.updated)storyteller?.refresh?.();
    updatePortCallRef?.();
    return {ok:true,key:found.key,distanceM:Math.round(bestD),updated:merged.updated,intelPacket:packet};
  }

  const storyPlace=()=>{
    const inContact=hasLivePortContact();
    const frozen=!inContact?resolveMateIntel(sessionIntelLedger,{nowDateMs:gameDateMs()}):null;
    return {name:inContact?(rawPortName()??''):'',kind:inContact?'port':'sea',ruler:inContact?(boardLife?.status?.monarch??undefined):(frozen?.realm?.monarch??undefined)};
  };
  function storySituation(){
    const v=voyageCtl?.voyage??null,inContact=hasLivePortContact(),era=careerPort?.era??null,dateMs=gameDateMs(),alive=boardLife?.state==='alive';
    if(inContact)captureLivePortIntel();
    const frozen=!inContact?resolveMateIntel(sessionIntelLedger,{nowDateMs:dateMs}):null;
    const s=inContact?(boardLife?.status??null):null;
    let ledger=null;try{ledger=careerPort?.ledger??null;}catch{ledger=null;}
    const worth=ledger&&era?careerWorth(era,ledger,{}):undefined;
    // The wind and the heading as the helm's own panel gives them: by the compass, the wind by where it blows from.
    const weather=v?.weather??null,windFrom=Number.isFinite(weather?.windFrom)?weather.windFrom:compassFromRendererDir(P.windDir),turn=deg=>Math.round(((deg%360)+360)%360);
    const bound=v?.destination&&v?.dr&&Number.isFinite(v.destination.lat)?{leagues:greatCircleKm(v.dr.lat,v.dr.lon,v.destination.lat,v.destination.lon)/5.556,bearing:turn(initialBearing(v.dr.lat,v.dr.lon,v.destination.lat,v.destination.lon)-(v.variation??0))}:undefined;
    return {
      date:{text:s?.date??(Number.isFinite(dateMs)?formatJulianDate(dateMs):''),day:inContact&&alive?boardLife.day:(frozen?.asOfBoardDay??undefined),year:Number.isFinite(dateMs)?new Date(dateMs).getUTCFullYear():undefined,season:s?.season},
      realm:inContact?buildLiveRealm():(frozen?.realm??null),
      where:{name:inContact?(rawPortName()??'port'):(v?'at sea':'open sea'),kind:inContact?'port':'sea',ashore:ashore.on,living:inContact&&alive,lat:v?.true?.lat,lon:v?.true?.lon,reckoned:v?.dr?{lat:v.dr.lat,lon:v.dr.lon}:undefined},
      ship:{name:v?.shipName,class:boat.modelId,hands:v?.crew,headingDeg:Number.isFinite(boat.heading)?turn(boat.heading-(v?.variation??0)):undefined,compassCourse:v?.compassCourse,knots:Number.isFinite(boat.surgeVelocity)?Math.round(Math.abs(boat.surgeVelocity)/KNOT_TO_MPS*10)/10:undefined,windFrom:turn(windFrom),windWords:weather?.description??windDescription(P.windSpeed),windKnots:Math.round(P.windSpeed*19.44)/10,foodDays:v?.provisions?.food,waterDays:v?.provisions?.water},
      captain:{title:worth!==undefined?careerTitle(era,worth):undefined,worth,coin:ledger?.purse,currency:era?.currency?.plural,cargo:Object.entries(ledger?.cargo??{}).filter(([,tonnes])=>tonnes>0).map(([good,tonnes])=>({good,name:era?.goods?.find(one=>one.id===good)?.name??good,units:Math.round(tonnes*10)/10})),prizes:ledger?.prizesTaken,shipsLost:ledger?.shipsLost,portsVisited:ledger?.portsVisited?.length},
      voyage:v?{from:v.departure?.name??frozen?.portName,to:v.destination?.name??null,toGo:bound,daysOut:v.dayAtSea,leagues:Math.round((v.distanceLoggedNm??0)/3),log:(v.log??[]).slice(-6).map(line=>line.text)}:null,
      mate:firstMate,
    };
  }
  // Someone of the model as whoever plays them is to be told: their card, where they are, the day and the talk.
  async function storyPerson(id){
    if(!hasLivePortContact()){
      if(firstMate&&Number(id)===firstMate.id){
        const frozen=resolveMateIntel(sessionIntelLedger,{nowDateMs:gameDateMs()});
        const cardLines=[
          `${firstMate.name} — ${firstMate.age??30}, first mate · ${firstMate.role??'mariner'} · ${firstMate.port??'Lisboa'}`,
          `Now at sea as first mate${voyageCtl?.voyage?.shipName?' of the '+voyageCtl.voyage.shipName:''}`,
          ...(firstMate.about?.home?[`Home ${firstMate.about.home}`]:[]),
          ...(firstMate.about?.spouse?[`Spouse ${firstMate.about.spouse}`]:[]),
          ...(firstMate.about?.children?[`Children ${firstMate.about.children}`]:[]),
          ...(firstMate.about?.head?[`Household of ${firstMate.about.head}`]:[]),
          ...(firstMate.about?.nature?[`Nature ${firstMate.about.nature}`]:[]),
          ...(firstMate.about?.learning?[`Learning ${firstMate.about.learning}`]:[]),
          'Life',
          ...(firstMate.about?.born?[firstMate.about.born]:[]),
        ].join('\n');
        return storytellerScene({
          soul:{id:firstMate.id,name:firstMate.name,age:firstMate.age,sex:firstMate.sex,role:'first mate'},
          answer:{card:cardLines,links:[]},
          doing:'standing watch aboard ship',
          place:storyPlace(),
          status:frozen?.realm?{date:formatJulianDate(gameDateMs()),day:frozen.asOfBoardDay,year:new Date(gameDateMs()).getUTCFullYear()}:null,
          news:frozen?.news??[],
        });
      }
      throw new Error('Beyond port contact at sea: only the embarked first mate and last known port ledger can be consulted until speaking a passing sail or making port');
    }
    const life=storyLife(),answer=await folkCardOf(id);
    if(!answer?.card)throw new Error('The game knows no one of that number');
    const soul=folkSeen()?.souls.find(one=>one?.id===id)??shipFolkSeen()?.find(d=>d.soul?.id===id)?.soul??watchSeen()?.find(s=>s.soul?.id===id)?.soul??folkSoulOfTitle(id,answer.card.split('\n')[0]);
    return storytellerScene({soul:firstMate?.id===id?{...soul,name:firstMate.name,role:'first mate'+(firstMate.role?', once '+firstMate.role:'')}:soul,answer,doing:folkWhereabouts(id),place:storyPlace(),status:life.status,news:life.news});
  }
  // Who is about the captain now, nearest first.
  function storyNearby(){
    if(!hasLivePortContact()){
      const off=terrain?.getWorldOffset?.()??{x:0,z:0};
      const rect=canvas.getBoundingClientRect();
      const aboardShips=(shipFolkSeen()??[]).map(d=>({d,seen:shipFolkOnScreen(d,rect,off)})).filter(one=>one.seen&&one.seen.tall>=FOLK_LEAST_PX).map(({d,seen})=>({id:d.soul.id,name:d.soul.name,role:d.soul.role,shipName:d.shipName,homePort:d.homePort,doing:d.doing,metres:Math.round(seen.depth)}));
      return {place:null,ashore:false,living:false,inSight:[],atPosts:[],aboardShips:aboardShips.sort((a,b)=>a.metres-b.metres).slice(0,16),aboutTheTown:0,lastAskedAfter:null};
    }
    const streets=folkSeen(),rect=canvas.getBoundingClientRect(),off=terrain?.getWorldOffset?.()??{x:0,z:0},about=[];
    for(let i=0,n=streets?Math.min(streets.souls.length,townsfolk.people):0;i<n;i++){
      const soul=streets.souls[i],seen=soul?folkOnScreen(streets,i,rect):null;
      if(seen&&seen.tall>=FOLK_LEAST_PX)about.push({id:soul.id,name:soul.name,age:Math.floor(soul.age),sex:soul.sex,role:soul.role,doing:folkAbout(streets,i,seen.stride),metres:Math.round(seen.depth)});
    }
    const posts=(watchSeen()??[]).map(s=>({s,seen:watchOnScreen(s,rect)})).filter(one=>one.seen&&one.seen.tall>=FOLK_LEAST_PX).map(({s,seen})=>({id:s.soul.id,name:s.soul.name,role:s.soul.role,doing:watchDoing(s),metres:Math.round(seen.depth)}));
    const aboardShips=(shipFolkSeen()??[]).map(d=>({d,seen:shipFolkOnScreen(d,rect,off)})).filter(one=>one.seen&&one.seen.tall>=FOLK_LEAST_PX).map(({d,seen})=>({id:d.soul.id,name:d.soul.name,role:d.soul.role,shipName:d.shipName,homePort:d.homePort,doing:d.doing,metres:Math.round(seen.depth)}));
    const near=(a,b)=>a.metres-b.metres;
    return {place:storyPort(),ashore:ashore.on,living:boardLife?.state==='alive',inSight:about.sort(near).slice(0,24),atPosts:posts.sort(near).slice(0,12),aboardShips:aboardShips.sort(near).slice(0,16),aboutTheTown:streets?Math.min(streets.souls.length,townsfolk.people):0,lastAskedAfter:storyAsked};
  }
  // Who of the port's people might sign on as mate, each with what the model keeps of them.
  async function storyMateCandidates(n){
    if(!hasLivePortContact()||boardLife?.state!=='alive')return {none:'Out at sea or beyond port contact there is no one ashore to sign on; make fast at a living port first.'};
    const plan=await boardLife.folk(0,{most:1,others:900}),posted=fortSoldiers?.state?.watch?new Set(fortSoldiers.state.soldiers.map(s=>s.soul?.id)):null;
    return Promise.all(mateShortlist(plan.others,{n,away:posted}).map(async soul=>{
      const card=folkCardFacts((await boardLife.person(soul.id))?.card??''),kin=['Wife','Husband','Children','Widow of','Widower of','Father','Mother'].filter(key=>card.facts[key]).map(key=>key+': '+card.facts[key]);
      return {id:soul.id,name:soul.name,age:Math.floor(soul.age),sex:soul.sex,role:soul.role,home:card.facts.Home,kin,household:card.household.length,nature:card.nature,learning:card.learning,born:card.life[0]};
    }));
  }
  async function storyMateChoose(id,fallbackSoul=null){
    const life=(hasLivePortContact()&&boardLife?.state==='alive')?boardLife:null;
    const regionId=String(terrain?.region?.id||'lisbon');
    const year=terrain?.region?.year??1550;
    const board=life?(life.port+':'+life.year):`${regionId}:${year}`;
    const was=firstMate,same=was?.id===id&&was.board===board;
    const localSoul=fallbackSoul??folkSeen()?.souls?.find(one=>one?.id===id)??watchSeen()?.find(s=>s.soul?.id===id)?.soul??null;
    let embarkedInModel=false;
    if(life&&!same){
      try{
        await life.embark(id);
        embarkedInModel=true;
        if(was?.board===board)await life.disembark(was.id).catch(error=>console.warn('The old mate and the model:',error));
      }catch(err){
        if(!localSoul)throw err;
        console.warn('Signing local waterfront citizen as First Mate (not in live C&C board roll):',err?.message||err);
      }
    }
    let scene=null;
    if(life&&embarkedInModel){
      scene=await storyPerson(id).catch(()=>null);
    }
    if(!scene){
      if(!localSoul)throw new Error('That mariner is no longer within hail on the quay.');
      scene={
        person:{id:localSoul.id??id,name:localSoul.name||'Mariner',sex:localSoul.sex??'m',age:Number.isFinite(localSoul.age)?localSoul.age:32,role:localSoul.role||'sailor'},
        card:{skills:[],facts:{},life:[]},
        place:storyPort(),
        date:life?.status?.date??formatJulianDate(voyageCtl?.voyage?.dateMs??DEFAULT_DEPARTURE.dateMs),
      };
    }
    firstMate={id:scene.person.id??id,name:scene.person.name,sex:scene.person.sex,age:Math.floor(scene.person.age||30),role:same?was.role:scene.person.role,port:storyPort(),board,people:portFolkCulture(terrain?.port),since:same?was.since:(life?.status?.date??scene.date??''),skills:Array.isArray(scene.card?.skills)?scene.card.skills:[],about:mateAbout(scene.card)};
    if(!careerStore.write({mate:firstMate}))try{sessionStorage.setItem(MATE_KEPT,JSON.stringify(firstMate));}catch{/* a private window: the mate is kept while the page is */}
    const qualSummary=describeMateQualities(firstMate).summary;
    voyageCtl?.showToast?.(`${firstMate.name} signed on as First Mate — ${qualSummary}.`,7);
    // Their figure is made afresh on deck & ashore, and the streets are laid again without them.
    syncShipMateFaceId();
    sceneAudio?.onCaptainProfileChanged?.();
    mateAshore=null;folkPlan.at=-Infinity;folkPlan.day=-1;
    trackedLeadId=null;
    storyteller?.refresh?.();
    updateAshoreHud?.();
    updateCrewUI?.();
    syncOpeningArc?.();
    return {person:{...scene.person,role:firstMate.role},card:scene.card,place:scene.place,date:scene.date};
  }
  const storyName=async person=>{
    if(person==null||person===firstMate?.id)return firstMate?.name??'The mate';
    if(!hasLivePortContact())return 'Someone';
    const seen=folkSeen()?.souls.find(one=>one?.id===person)??watchSeen()?.find(s=>s.soul?.id===person)?.soul;
    if(seen)return seen.name;
    const answer=await boardLife?.person(person).catch(()=>null);
    return answer?.card?folkSoulOfTitle(person,answer.card.split('\n')[0]).name:'Someone';
  };
  function mateKnows(){
    const inContact=hasLivePortContact();
    const capCtx=captainDiscourseContext?.()??null;
    if(inContact){
      captureLivePortIntel();
      return {
        captain:capCtx,
        mate:firstMate?{...firstMate,model:true}:null,
        hasFirstMate:Boolean(firstMate),
        mateLeads:firstMate?[]:cachedMateLeads,
        now:storySituation(),
        near:ashore.on?storyNearby():null,
        news:boardLife?.state==='alive'?boardLife.news:[],
        town:mateTownRecordLive(),
        market:mateMarketLive(),
        intel:null,
        landing:shoreWay,
      };
    }
    const frozen=resolveMateIntel(sessionIntelLedger,{nowDateMs:gameDateMs()});
    return {
      captain:capCtx,
      mate:firstMate?{...firstMate,model:true}:null,
      hasFirstMate:Boolean(firstMate),
      mateLeads:[],
      now:storySituation(),
      near:null,
      news:frozen?.news??[],
      town:frozen?.town??null,
      market:frozen?.market??null,
      intel:frozen,
      landing:shoreWay,
    };
  }
  let mateOffered=[];
  async function mateAnswer(id){
    if(id==='sign'){
      const list=await storyMateCandidates(6);
      if(!Array.isArray(list)||!list.length)return {text:'No one here would come, captain.'};
      mateOffered=list;
      return {text:`These would come if you asked them, captain: ${list.map(mateCandidateLine).join('; ')}.`,topics:[...list.map(one=>({id:'sign:'+one.id,label:mateCandidateLine(one)})),{id:'back',label:'Not now'}]};
    }
    const [what,number]=String(id).split(':'),one=number?mateOffered.find(offered=>offered.id===Number(number)):null;
    if(what==='sign'&&one)return {text:mateCandidateAccount(one),topics:[{id:'take:'+one.id,label:`Sign ${one.name.split(' ')[0]} on`},{id:'sign',label:'Someone else'},{id:'back',label:'Not now'}]};
    if(what==='take'&&one){
      await storyMateChoose(one.id);
      storyteller.tell({kind:'mate',person:firstMate.id,name:firstMate.name});
      return {text:`Aye, captain. ${firstMate.name}, at your word. I will fetch my chest and come aboard.`};
    }
    return {text:mateCounsel(id,mateKnows())};
  }
  const frozenIntelForMcp=()=>resolveMateIntel(sessionIntelLedger,{nowDateMs:gameDateMs()});
  storyteller=createStoryteller({storage:careerBrowserStorage('sessionStorage'),onSay:speakStoryLine,voice:{enabled:()=>facialSpeech.enabled,toggle:()=>{facialSpeech.setEnabled(!facialSpeech.enabled);return facialSpeech.enabled;}},live:{toggle:toggleMateLive,toggleMic:async()=>{if(geminiLive.micActive)geminiLive.stopMic();else await geminiLive.startMic();},sendText:txt=>{maybeTriggerSpokenEmote?.(txt);geminiLive.sendText(txt);},isActive:()=>liveSession?.kind==='mate'&&geminiLive.state==='connected'},counsel:{visible:()=>Boolean(firstMate),who:()=>({name:firstMate?.name??''}),topics:()=>mateTopics(mateKnows(),8),answer:mateAnswer,reply:q=>{maybeTriggerSpokenEmote?.(q);return mateReply(q,mateKnows());}},game:{
    situation:storySituation,nearby:storyNearby,person:storyPerson,mateCandidates:storyMateCandidates,mateChoose:storyMateChoose,nameOf:storyName,mate:()=>firstMate,
    world:path=>{
      if(!hasLivePortContact()){
        const f=frozenIntelForMcp();
        return {stale:true,horizon:'at-sea',asOfDateMs:f?.asOfDateMs??null,ageDays:f?.ageDays??null,source:f?.source??null,town:f?.town??null,realm:f?.realm??null,market:f?.market??null,seaRumors:f?.seaRumors??[]};
      }
      return storyLife().panel('advisor-state',path?{path}:{});
    },
    find:(name,n=60)=>{
      if(!hasLivePortContact()){
        const q=String(name??'').toLowerCase(),f=frozenIntelForMcp(),out=[];
        if(firstMate&&(!q||firstMate.name.toLowerCase().includes(q)))out.push({code:'p'+firstMate.id,name:firstMate.name,kind:'person',note:'embarked first mate'});
        if(f?.realm?.monarch&&(!q||String(f.realm.monarch).toLowerCase().includes(q)))out.push({code:'monarch',name:f.realm.monarch,kind:'notable',stale:true,ageDays:f.ageDays});
        if(f?.portName&&(!q||f.portName.toLowerCase().includes(q)))out.push({code:'s0',name:f.portName,kind:'settlement',stale:true,ageDays:f.ageDays});
        return out.slice(0,n);
      }
      return storyLife().find(String(name??''),n);
    },
    inspect:(code,name)=>{
      if(!hasLivePortContact()){
        const f=frozenIntelForMcp();
        return {stale:true,horizon:'at-sea',code:code??null,name:name??null,intel:f,note:'Beyond physical port contact; only frozen port intelligence is known until speaking a passing sail or returning to port.'};
      }
      return code?storyLife().inspect(String(code),true):storyLife().panel('advisor-inspect',{name:String(name??''),full:true});
    },
    chronicle:args=>{
      if(!hasLivePortContact()){
        const f=frozenIntelForMcp();
        return (f?.news??[]).slice(-(args?.n??20));
      }
      return storyLife().annals({n:20,...args});
    },
    panel:({kind,town,house})=>{
      if(!hasLivePortContact()){
        const f=frozenIntelForMcp();
        return {stale:true,horizon:'at-sea',kind,town:f?.town??null,realm:f?.realm??null,market:f?.market??null,news:f?.news??[]};
      }
      return storyLife().panel('advisor-panel',{of:kind,town,house});
    },
  }});
  if(qs.get('storyteller')!=='off'){storyteller.mount(captainBody);storyteller.resume();}
  // The mate's bar keeps to the lower left with its foot just above the helm, wherever the helm then lies. Where a
  // window leaves no band clear between the controls above and the helm, a closed bar would cover one of them, and
  // there it gives way.
  const MATE_BAR_GAP=8,MATE_BAR_CLOSED=44;
  const placeMateBar=()=>{
    const bar=document.getElementById('storyteller-says');if(!bar)return;
    const helmBox=document.getElementById('helm-controls')?.getBoundingClientRect();
    let foot=helmBox?.height?helmBox.top-MATE_BAR_GAP:innerHeight-12;
    for(const cardId of ['career-opening-card','voyage-arrival-card']){
      const cardEl=document.getElementById(cardId);
      if(cardEl&&!cardEl.hidden){
        const cardBox=cardEl.getBoundingClientRect();
        if(cardBox.height>0&&cardBox.left<420)foot=Math.min(foot,cardBox.top-MATE_BAR_GAP);
      }
    }
    const above=parseFloat(document.documentElement.style.getPropertyValue('--controls-bottom'))||0;
    bar.style.setProperty('--mate-bottom',Math.round(innerHeight-foot)+'px');
    bar.dataset.crowded=foot-MATE_BAR_CLOSED<above?'1':'0';
  };
  placeMateBarRef=placeMateBar;
  {
    const watched=new ResizeObserver(placeMateBar);
    for(const id of ['helm-controls','camera-dock'])if(document.getElementById(id))watched.observe(document.getElementById(id));
    addEventListener('resize',placeMateBar);window.visualViewport?.addEventListener('resize',placeMateBar);placeMateBar();
  }
  // What the player does, as the storyteller hears of it: coming ashore and going back aboard, raising a port and leaving it.
  const storySeen={ashore:ashore.on,port:storyPort()};
  let mateMoment='';
  setInterval(()=>{
    // Snapshot live port intel while in physical contact, and surface quay arrival summary on returning from sea.
    const inContact=hasLivePortContact();
    if(inContact){
      captureLivePortIntel();
      if(!wasInPortContact){
        syncBoardMarket();
        if(missedQuayNews.length){
          const latest=missedQuayNews.findLast(e=>e.cat!=='trade')??missedQuayNews[missedQuayNews.length-1];
          missedQuayNews=[];
          if(latest)voyageCtl?.showToast?.(`Quay word on returning to ${rawPortName()??'port'}: ${latest.date}. ${latest.text}`,8);
        }
      }
    }
    wasInPortContact=inContact;
    // The mate's questions follow the moment: where the ship is, whether the captain is ashore, who was last pointed at.
    let someone=false;if(ashore.on){const near=storyNearby();someone=Boolean(near.inSight.length||near.atPosts.length);}
    const port=storyPort(),moment=[port,inContact,ashore.on,someone,firstMate?.id,storyAsked?.id,boardLife?.state,Boolean(mateTown.data),Boolean(voyageCtl?.voyage),shoreWay?.way].join('|');
    if(moment!==mateMoment){mateMoment=moment;storyteller.refresh();}
    if(storyteller.state!=='paired'){storySeen.ashore=ashore.on;storySeen.port=port;return;}
    if(ashore.on!==storySeen.ashore){storySeen.ashore=ashore.on;storyteller.tell({kind:ashore.on?'ashore':'aboard',place:port});}
    if(port!==storySeen.port){storyteller.tell(port?{kind:'landfall',place:port}:{kind:'sailed',from:storySeen.port});storySeen.port=port;}
  },1500);
  // The captain (and recruited first mate, if signed on) ashore: rendered through the GPU crew continuum whenever walking a town.
  function tendMate(dt){
    if(!mateSoldiers){if(mateAshore){disposeMateFigure(mateAshore);mateAshore=null;}return;}
    const on=ashore.on&&Boolean(terrain);
    if(!on&&!mateAshore)return;
    const wantedMateId=firstMate?.id??null;
    const currentMateId=mateAshore?.person?.id??null;
    if(!mateAshore||currentMateId!==wantedMateId){
      if(mateAshore){disposeMateFigure(mateAshore);mateAshore=null;}
      if(!on){mateSoldiers.setPort(null);return;}
      const shipCap=vessels[0]?.crew?.state?.crew?.find(s=>s.role==='Captain'||s.roles?.includes('captain'))??null;
      mateAshore=createMateFigure(firstMate??null,shipCap);
      if(captainProfile){
        const mRes=syncMateFigureAppearance(mateAshore,captainProfile,gameDateMs());
        const cSex=captainProfile.sex==='female'?'female':'male';
        if(captainTorqueCtrl)setMusculoBio(captainTorqueCtrl,{biometrics:mRes?.biometrics??mateAshore.captainFigure?.biometrics,outfitId:cSex==='female'?'captain-female':'captain',sex:cSex,ageYears:mRes?.age??captainAgeAt(captainProfile,gameDateMs())});
      }
      mateSoldiers.setPort(mateAshore.port);
    }
    if(stepMateFigure(mateAshore,dt,{ashore:on,captain:on?{x:ashore.x,y:ashore.y,z:ashore.z,yaw:ashore.loco.yaw,viewYaw:cam.yaw,landMotion:ashore.landMotion}:null,ground:ashoreGround,open:ashoreOpen,firstPerson:!ashore.thirdPerson,captainTorqueCtrl:on?captainTorqueCtrl:null}))mateSoldiers.setPort(mateAshore.port);
    mateSoldiers.update(mateAshore.port,dt,P.windSpeed,cam,false,gameDateMs());
  }
  window.oceanStoryteller={
    door:storyteller,get mate(){return firstMate;},
    // The mate's figure ashore: where it stands in the world and on the screen, or null while aboard or before signing a mate.
    get figure(){
      const s=mateAshore?.figure;if(!s?.visible)return null;
      const rect=canvas.getBoundingClientRect(),seen=folkStandsAt(s.position[0],s.position[1],s.position[2],rect);
      return {name:s.name,sex:s.sex,at:{x:s.position[0],y:s.position[1],z:s.position[2]},going:Boolean(s.going),fromCaptain:Math.hypot(s.position[0]-ashore.x,s.position[2]-ashore.z),drawn:Boolean(mateSoldiers?.state?.soldiers?.includes(s)),seen:seen&&{x:rect.left+seen.x,y:rect.top+seen.y,tall:seen.tall}};
    },
    // The player's own physical Captain figure ashore in 3rd-person view.
    get captainFigure(){
      const c=mateAshore?.captainFigure;if(!c?.visible)return null;
      const rect=canvas.getBoundingClientRect(),seen=folkStandsAt(c.position[0],c.position[1],c.position[2],rect);
      return {name:c.name,sex:c.sex,at:{x:c.position[0],y:c.position[1],z:c.position[2]},walk:c.walk,drawn:Boolean(mateSoldiers?.state?.soldiers?.includes(c)),seen:seen&&{x:rect.left+seen.x,y:rect.top+seen.y,tall:seen.tall}};
    },
    situation:storySituation,nearby:storyNearby,candidates:storyMateCandidates,choose:storyMateChoose,knows:mateKnows,
    hasLivePortContact,hailNearbyShip,get intelLedger(){return sessionIntelLedger;},
    reply:q=>mateReply(q,mateKnows()),
    speech:facialSpeech,
    live:geminiLive,
    startMateLive,
    get engaged(){return engagedNpc;},
    releaseEngaged:releaseEngagedNpc,
    engageTownWalker(idx){
      const streets=folkSeen();
      if(!streets||idx<0||idx>=Math.min(streets.souls.length,townsfolk?.people??0))return null;
      const soul=streets.souls[idx],stride=folkWalker(streets,idx);
      const doing=stride?folkAbout(streets,idx,stride):'';
      const eng=engageNpcFromTarget({index:idx,soul,doing});
      folkCard.show(soul,doing,{doing});
      return eng;
    },
    townWalkerAt(idx){
      const streets=folkSeen();
      if(!streets||idx<0||idx>=Math.min(streets.souls.length,townsfolk?.people??0))return null;
      const stride=folkWalker(streets,idx);
      if(!stride)return null;
      const wo=terrain?.getWorldOffset?.()??{x:0,z:0};
      return {x:stride.position.x+wo.x,y:stride.position.y,z:stride.position.z+wo.z,stopped:Boolean(stride.stopped),hidden:Boolean(stride.hidden),soul:streets.souls[idx]};
    },
    get deckMate(){
      const m=syncShipMateFaceId();if(!m)return null;
      const hd=vessels[0]?.hullData;if(!hd)return null;
      const p=m.position,T=m.transform;
      const toW=(x,y,z)=>[hd[16]+hd[0]*x+hd[4]*y-hd[8]*z,hd[17]+hd[1]*x+hd[5]*y-hd[9]*z,hd[18]+hd[2]*x+hd[6]*y-hd[10]*z];
      const f=[hd[0]*T[8]+hd[4]*T[9]-hd[8]*T[10],hd[1]*T[8]+hd[5]*T[9]-hd[9]*T[10],hd[2]*T[8]+hd[6]*T[9]-hd[10]*T[10]];
      const fl=Math.hypot(f[0],f[1],f[2])||1;
      const w=toW(p[0],p[1],p[2]);
      return {name:m.name,sex:m.sex,role:m.role,faceIdentity:m.faceIdentity,at:{x:w[0],y:w[1],z:w[2]},fwd:{x:f[0]/fl,y:f[1]/fl,z:f[2]/fl},local:{x:p[0],y:p[1],z:p[2]}};
    },
  };
  const fmtTris=n=>n>=1e5?(n/1e6).toFixed(2)+'M':n>=1e3?Math.round(n/1e3)+'k':String(n|0);
  async function measureStageBreakdown(){
    stageMeasuring=true;stageMeasureRequested=false;
    const out={width:W,height:H,pixelError:continuumPixelError(),stages:{}};
    try{
      if(!hasTS)throw new Error('GPU timestamps are unavailable on this browser');
      const camSnap=lastTerrainCamera??{x:cam.x,y:cam.y,z:cam.z,screenHeight:H,tanHalfFovY:Math.tan(cam.fovY*0.5),forward:[0,0,-1],playerX:cam.x,playerZ:cam.z,onFoot:ashore.on,hulls:[]};
      const hullsSnap=lastHulls;
      const runIsolated=async(label,passCount,encodeFn)=>{
        const res=await measureIsolatedGPUStage({device,encode:encodeFn,passCount,width:W,height:H,repetitions:2,sampleCount:3});
        out.stages[label]=+res.milliseconds.toFixed(3);
      };
      // 1. Continuum compute cuts
      await runIsolated('Continuum compute',1,(encoder,ts)=>{
        const p=encoder.beginComputePass({timestampWrites:ts(0)});
        terrain?.encode(p,false,frameF,null);
        townsfolk?.encode(p,gameDateMs());
        props?.encode(p,0,simTime);
        p.end();
      });
      // 2. Land shadows (solid + cloth + pack)
      if(terrain&&landShadows.data[19]){
        const clothFn=terrain.clothShadow();
        const nearPasses=landShadows.nearData?.[19]>0.5?(clothFn?3:1):0;
        const shadowPasses=nearPasses+(clothFn?3:1);
        await runIsolated('Land shadows',shadowPasses,(encoder,ts)=>{
          let idx=0;
          const stageProf={writes:()=>idx<shadowPasses?ts(idx++):undefined};
          landShadows.encode(encoder,stageProf,p=>{
            terrain.drawShadow(p,camSnap,frameF);props?.drawShadow?.(p);townsfolk?.drawShadow?.(p);
            fortSoldiers?.drawShadow?.(p);mateSoldiers?.drawShadow?.(p);boardArmies?.drawShadow?.(p);dolphins.drawShadow(p);marineLife.drawShadow(p);seaIce.drawShadow(p);
          },clothFn);
        });
      }
      // Helper to run an isolated MSAA Scene render pass with custom draw body
      const runSceneSubpass=async(label,drawBody)=>{
        await runIsolated(label,1,(encoder,ts)=>{
          mainPass.colorAttachments[0].resolveTarget=hdrView;
          mainPass.colorAttachments[0].storeOp='discard';
          mainPass.depthStencilAttachment.depthStoreOp='discard';
          mainPass.timestampWrites=ts(0);
          const rp=encoder.beginRenderPass(mainPass);
          drawBody(rp);
          rp.end();
          mainPass.timestampWrites=undefined;
        });
      };
      const drawOceanDepth=rp=>{
        if(OCEAN_DEPTH){
          const ocean=terrain?coastalOcean:openOcean;
          if(!ocean)return;
          rp.setVertexBuffer(0,instBuf);rp.setIndexBuffer(idxBuf,'uint16');
          rp.setPipeline(ocean.depthPipe);rp.setBindGroup(0,ocean.depthGroups[wakeIndex()]);
          if(coastalDepthGroup){rp.setBindGroup(1,opticsEmptyGroup);rp.setBindGroup(2,coastalDepthGroup);}
          rp.drawIndexedIndirect(oceanIndirectBuf,0);
        }
      };
      const drawOceanShade=rp=>{
        const ocean=terrain?coastalOcean:openOcean;
        if(!ocean)return;
        rp.setVertexBuffer(0,instBuf);rp.setIndexBuffer(idxBuf,'uint16');
        rp.setPipeline(ocean.pipe);rp.setBindGroup(0,ocean.groups[foamCur][wakeIndex()]);
        rp.setBindGroup(1,ocean.shadows);rp.setBindGroup(2,coastalGroup??opticsEmptyGroup);
        rp.setBindGroup(3,ocean.optics??=oceanOpticsGroup(ocean));
        rp.drawIndexedIndirect(oceanIndirectBuf,0);
      };
      const drawOceanAndSky=rp=>{
        drawOceanDepth(rp);
        drawOceanShade(rp);
        terrain?.drawWater?.(rp,camSnap,frameF);
        rp.setPipeline(skyPipe);rp.setBindGroup(0,bgSky);clouds.drawSky(rp);rp.draw(3);
      };
      await runSceneSubpass('Scene (all MSAA)',rp=>{
        for(const v of hullsSnap)v.continuum.draw(rp,(pipeline,far)=>vesselOwnGroups(v,pipeline,far));
        for(const v of hullsSnap)if(vesselHasVisibleCrew(v))v.crew?.drawOpaque(rp);
        fortSoldiers?.draw(rp);mateSoldiers?.draw(rp);boardArmies?.draw(rp);townsfolk?.draw(rp);props?.draw(rp);
        terrain?.drawOpaqueCity?.(rp,camSnap,frameF);
        drawOceanDepth(rp);
        terrain?.drawOpaqueLand?.(rp,camSnap,frameF);
        seaIce.draw(rp);
        drawOceanShade(rp);
        terrain?.drawFoliage?.(rp);
        terrain?.drawWater?.(rp,camSnap,frameF);
        rp.setPipeline(skyPipe);rp.setBindGroup(0,bgSky);clouds.drawSky(rp);rp.draw(3);
        dolphins.draw(rp);marineLife.draw(rp);gunEffects?.drawInPass(rp);spindrift?.draw(rp);terrain?.drawAtmosphere?.(rp);shallowWater.drawSpray(rp);weatherRenderer?.draw(rp);
      });
      await runSceneSubpass('Scene: Ships',rp=>{
        for(const v of hullsSnap)v.continuum.draw(rp,(pipeline,far)=>vesselOwnGroups(v,pipeline,far));
      });
      await runSceneSubpass('Scene: People+Props',rp=>{
        for(const v of hullsSnap)if(vesselHasVisibleCrew(v))v.crew?.drawOpaque(rp);
        fortSoldiers?.draw(rp);mateSoldiers?.draw(rp);boardArmies?.draw(rp);townsfolk?.draw(rp);props?.draw(rp);
      });
      if(terrain){
        await runSceneSubpass('Scene: Land',rp=>terrain.drawFamily(rp,'land',camSnap,frameF));
        await runSceneSubpass('Scene: City',rp=>terrain.drawFamily(rp,'city',camSnap,frameF));
        await runSceneSubpass('Scene: Meadow',rp=>terrain.drawFamily(rp,'meadow',camSnap,frameF));
        await runSceneSubpass('Scene: Forest',rp=>terrain.drawFamily(rp,'forest',camSnap,frameF));
        await runSceneSubpass('Scene: Herds+Rocks+Trade',rp=>terrain.drawFamily(rp,'other',camSnap,frameF));
      }
      await runSceneSubpass('Scene: Ocean+Sky',drawOceanAndSky);
      const lines=[`Isolated GPU stages (${W}×${H}, ${out.pixelError.toFixed(1)} px):`];
      for(const [k,ms] of Object.entries(out.stages))lines.push(`  ${k.padEnd(25)} ${ms.toFixed(2)} ms`);
      stageMeasureResult.textContent=lines.join('\n');
      stageMeasureResult.dataset.measurement=JSON.stringify(out);
      stageMeasurePendingResolve?.resolve(out);
    }catch(error){
      stageMeasureResult.textContent='Stage breakdown unavailable: '+(error.message||error);
      stageMeasurePendingResolve?.reject(error);
    }finally{
      stageMeasurePendingResolve=null;stageMeasuring=false;stageMeasureButton.disabled=!hasTS;
      last=performance.now();fpsN=0;fpsT=0;resolution.reset();polygons.reset();requestAnimationFrame(frame);
    }
  }
  window.oceanDiagnostics={
    snapshot(){
      return {
        width:W,height:H,dpr:window.devicePixelRatio||1,frame:frameIndex,
        cpuFrameWorkMs:frameWorkMs,cpuStages:frameStages.snapshot(),
        resolution:{mode:resolution.mode,scale:resolution.scale,fps:resolution.fps,trying:resolution.trying},
        polygons:{mode:polygons.mode,scale:polygons.scale,budgetScale:polygons.budgetScale,grantedScale:polygons.grantedScale,aimPixelError:polygons.pixelError,livePixelError:continuumPixelError(),fps:polygons.fps,trying:polygons.trying},
        ocean:{nodes:oceanNodesReported(),grid:GRID,depthPrepass:OCEAN_DEPTH,baseRange:liveOceanBaseRange,gpuIndirect:true,surfaceTris:oceanNodesReported()*GRID*GRID*2,submittedTris:oceanNodesReported()*GRID*GRID*2*(OCEAN_DEPTH?2:1)},
        profiles:continuumProfilesSnapshot(),
        census:continuumCensus?.latest??null,
        gpuProfiler:profiler.snapshot(),
      };
    },
    profiles:{
      get:()=>continuumProfilesSnapshot(),
      set:(family,patch)=>setContinuumProfile(family,patch),
      reset:(family=null)=>resetContinuumProfiles(family),
    },
    setProfilerOpen(open=true,deep=false){
      profiler.setDeepTrace(Boolean(deep));deepTraceCheck.checked=profiler.deepTrace;
      setPerformanceOpen(Boolean(open));
      return profiler.snapshot();
    },
    setNeuralPbr(enabled){
      return setNeuralPbrEnabled(enabled);
    },
    get neuralPbrEnabled(){
      return P.neuralPbr>0.001;
    },
    measureStageBreakdown(){
      if(!hasTS)return Promise.reject(new Error('timestamp-query unsupported'));
      return new Promise((resolve,reject)=>{
        stageMeasurePendingResolve={resolve,reject};
        stageMeasureRequested=true;
      });
    },
  };
  // Pre-allocated per-frame scratch containers (zero hot-path rAF heap churn).
  const frameWoScratch={x:0,z:0};
  const vesselWindScratch=[0,0,0];
  const avoidVesselsScratch=[];
  const tvWindScratch=[0,0];
  const tvStepOptsScratch={windVec:tvWindScratch,windSpeed:0,storm:false,avoidVessels:avoidVesselsScratch};
  const swellDirScratch=[0,0];
  const surfaceWavesOptsScratch={coastalWindow:null,swellDir:swellDirScratch,swellHs:0,swellLen:95,windSpeed:0};
  const terrainCameraScratch={x:0,y:0,z:0,screenHeight:0,tanHalfFovY:0,forward:null,playerX:0,playerZ:0,onFoot:false,hulls:null};
  const activeHullsScratch=[];
  const debugCamPosScratch=[0,0,0];
  const censusPeople=[],censusHair=[],censusGarments=[],censusSkeletons=[],censusShips=[],censusSources=[];
  const censusPeopleEntry={name:'people',draws:censusPeople};
  const censusHairEntry={name:'hair',draws:censusHair};
  const censusGarmentsEntry={name:'garments',draws:censusGarments};
  const censusSkeletonsEntry={name:'skeletons',draws:censusSkeletons};
  const censusShipsEntry={name:'ships',draws:censusShips};
  const censusDolphinsEntry={name:'dolphins',draws:null};
  const censusMarineEntry={name:'marine life',draws:null};
  const censusSeaIceEntry={name:'sea ice',draws:null};
  const censusAux={frameId:0,gpuMs:0,oceanSubmittedTris:0,oceanSurfaceTris:0,oceanNodes:0,direct:[]};
  const censusHistory=[];
  const pushCensusPeopleDraws=(list)=>{
    if(!list)return;
    for(let i=0;i<list.length;i++){
      const d=list[i];
      if(d.hair)censusHair.push(d);
      else if(d.garment)censusGarments.push(d);
      else if(d.skeleton)censusSkeletons.push(d);
      else censusPeople.push(d);
    }
  };
  let lastCensusFrame=-999;
  // Deterministic cinema frame-stepping clock for exact 1.0x real-time (and deliberate controlled time-lapse)
  // video capture: halts free-running rAF between frames so screenshot readback latency never turns sailing,
  // waves, or crew balancing on deck into an accidental time-lapse, and holds native resolution/continuum detail.
  const cinemaClock = { active: false, stepping: false, dt: 0, fps: 30, speed: 1.0, simNow: 0, savedResMode: null, savedPolyMode: null };
  window.oceanCinemaClock = {
    get active() { return cinemaClock.active; },
    get fps() { return cinemaClock.fps; },
    get speed() { return cinemaClock.speed; },
    begin({ fps = 30, speed = 1.0, lockFullQuality = true } = {}) {
      cinemaClock.fps = Math.max(1, Math.min(120, Number(fps) || 30));
      cinemaClock.speed = Math.max(0, Math.min(120, Number(speed) ?? 1.0));
      cinemaClock.simNow = Number.isFinite(last) ? last : performance.now();
      if (!cinemaClock.active) {
        cinemaClock.savedResMode = resolution.mode;
        cinemaClock.savedPolyMode = polygons.mode;
      }
      cinemaClock.active = true;
      cinemaClock.stepping = false;
      if (lockFullQuality) {
        resolution.setMode('native');
        polygons.setMode('native');
        aimContinuumPixelError(polygons.pixelError);
        resize();
      }
      return { fps: cinemaClock.fps, speed: cinemaClock.speed, width: W, height: H };
    },
    setSpeed(speed = 1.0) {
      cinemaClock.speed = Math.max(0, Math.min(120, Number(speed) ?? 1.0));
      return cinemaClock.speed;
    },
    setSun(elev, azim) {
      if (astronomy.mode !== 'manual') applyAstronomy({ mode: 'manual' });
      if (Number.isFinite(elev)) P.sunElev = Math.max(-90, Math.min(90, Number(elev)));
      if (Number.isFinite(azim)) P.sunAzim = ((Number(azim) % 360) + 360) % 360;
      envFull = true;
    },
    async step({ dt = null, speed = null, substeps = 2, waitGpu = true } = {}) {
      if (!cinemaClock.active) this.begin();
      const effSpeed = speed !== null && Number.isFinite(Number(speed)) ? Math.max(0, Number(speed)) : cinemaClock.speed;
      const totalDt = dt !== null && Number.isFinite(Number(dt)) ? Math.max(0, Number(dt)) : (1 / cinemaClock.fps) * effSpeed;
      const steps = Math.max(1, Math.min(24, Math.round(Number(substeps) || 1)));
      const stepDt = totalDt / steps;
      for (let s = 0; s < steps; s++) {
        cinemaClock.dt = stepDt;
        cinemaClock.simNow += stepDt * 1000;
        cinemaClock.stepping = true;
        try { frame(cinemaClock.simNow); } finally { cinemaClock.stepping = false; }
      }
      if (waitGpu && device?.queue?.onSubmittedWorkDone) {
        await device.queue.onSubmittedWorkDone();
      }
      return { simTime, simElapsed, totalDt, effSpeed };
    },
    end() {
      if (!cinemaClock.active) return;
      cinemaClock.active = false;
      cinemaClock.stepping = false;
      cinemaClock.dt = 0;
      if (cinemaClock.savedResMode) resolution.setMode(cinemaClock.savedResMode);
      if (cinemaClock.savedPolyMode) { polygons.setMode(cinemaClock.savedPolyMode); aimContinuumPixelError(polygons.pixelError); }
      cinemaClock.savedResMode = null;
      cinemaClock.savedPolyMode = null;
      last = performance.now();
      requestAnimationFrame(frame);
    },
  };
  function frame(now) {
    if (gpuDeviceLost) return;
    if (shooting) return;  // paused while a screenshot is read back
    if (cinemaClock.active && !cinemaClock.stepping) return;
    if(stageMeasureRequested&&bloomFrameReady&&!stageMeasuring){measureStageBreakdown();return;}
    if(bloomMeasureRequested&&bloomFrameReady){measureBloomAlone();return;}
    if(neuralMeasureRequested&&bloomFrameReady){measureNeuralAlone();return;}
    const cpuFrameStart=performance.now();frameStages.begin();
    if (!cinemaClock.active) requestAnimationFrame(frame);
    landfallUI.update(now);
    const elapsed = cinemaClock.stepping ? cinemaClock.dt : Math.max(0, (now - last) / 1000);
    // A coastal section landing stalls a frame for reasons no budget can cure, so the governors start their count
    // again each time one does. They are not held for as long as the stream is busy: a long stream, or a busy flag
    // left set by a section that failed, would switch them off. They judge the cadence delivered, the same whether
    // or not the performance panel is open to time the GPU.
    const sectionsStreamed=terrain?.streamedSectionCount??0;
    const sectionJustLanded=sectionsStreamed!==governedSections;
    if(sectionJustLanded)governedSections=sectionsStreamed;
    // A polygon budget down to half is hard to see, so it goes along with sharpness. Further cuts
    // wait until the image is at half size, and come back before any sharpness does.
    const governorActive=!document.hidden&&!sectionJustLanded&&!cinemaClock.active;
    const resChanged = resolution.sample(elapsed,governorActive,frameWorkMs,{mayRaise:polygons.mode!=='auto'||polygons.scale>=POLYGON_COMFORT,mayLower:!polygons.trying});
    if(resChanged&&resolution.trying)polygons.reset();
    if(polygons.sample(elapsed,governorActive,frameWorkMs,{mayLower:!resolution.trying,mayLowerFurther:resolution.mode!=='auto'||resolution.scale<=POLYGONS_YIELD_AT}))aimContinuumPixelError(polygons.pixelError);
    // Each new count of the scene's submitted triangles holds it to the one budget through the same scalar, judged
    // at the error the count was taken at; the scalar glides to wherever the governors aim it.
    const census=continuumCensus?.latest;
    if(census&&census!==censusSeen){
      censusSeen=census;
      window.__WATERWORLD_CENSUS__=census;
      censusHistory.push(census);
      if(censusHistory.length>12)censusHistory.shift();
      window.__WATERWORLD_CENSUS_HISTORY__=censusHistory;
      if(polygons.observeTriangles(census.budgeted,census.budget,census.pixels))aimContinuumPixelError(polygons.pixelError);
    }
    stepContinuumPixelError(elapsed);
    resize();
    let camDt = cinemaClock.stepping ? cinemaClock.dt : Math.min(0.1, elapsed);
    last = now;
    fpsN++; fpsT += elapsed;
    if (fpsT > 0.5) {
      const fps = fpsN / fpsT;
      hudFps.textContent = `${fps.toFixed(0)} fps  ${(1000 / fps).toFixed(2)} ms` +
        (profiler.detailed ? `  |  GPU window ${profiler.totalMs.toFixed(2)} ms` : '') + `  |  ${oceanNodesReported()} nodes  ${W}x${H}`;
      const cen=continuumCensus?.latest;
      const cenLines=cen?(()=>{
        const bd=cen.breakdown??{};
        const p=cen.passes??{visibility:0,color:0,shadow:0,capture:0};
        const rows=Object.entries(cen.families).filter(([k,n])=>n>0||(bd[k]?.submitted>0)||(bd[k]?.shadowSubmitted>0))
          .sort((a,b)=>(bd[b[0]]?.submitted??b[1])-(bd[a[0]]?.submitted??a[1]))
          .map(([name,dem])=>{
            const b=bd[name];
            if(!b)return `${name} ${fmtTris(dem)}`;
            const sh=b.shadowSubmitted>0?` sh:${fmtTris(b.shadowSubmitted)}`:'';
            const cl=b.clamped?.length?` [CLAMP:${b.clamped.join(',')}]`:'';
            return `${name} ${fmtTris(dem)}/${fmtTris(b.submitted)}${sh}${cl}`;
          });
        const fTag=cen.frameId!=null?` [frame #${cen.frameId}]`:'';
        const gpuTag=Number.isFinite(cen.gpuMs)&&cen.gpuMs>0?` · GPU ${cen.gpuMs.toFixed(1)} ms`:'';
        return `\nTriangles (demand${fTag}): ${(cen.demandTotal/1e6).toFixed(2)}M view + ${(cen.shadowDemandTotal/1e6).toFixed(2)}M shdw = ${(cen.budgeted/1e6).toFixed(2)}M of ${(cen.budget/1e6).toFixed(1)}M${gpuTag}`
          +`\nGPU submitted: ${(cen.submittedTotal/1e6).toFixed(2)}M (vis ${(p.visibility/1e6).toFixed(2)}M · col ${(p.color/1e6).toFixed(2)}M · shdw ${(p.shadow/1e6).toFixed(2)}M · cap ${(p.capture/1e6).toFixed(2)}M) · fixed ${(cen.fixedTotal/1e6).toFixed(2)}M`
          +(cen.clampedFamilies?.length?`\nList clamp: ${cen.clampedFamilies.join(' · ')}`:'')
          +(rows.length?`\nBy family (dem/sub): `+rows.join(' · '):'');
      })():'';
      profileSummary=`${fps.toFixed(1)} fps · ${(1000/fps).toFixed(1)} ms/frame\n${W} × ${H} pixels · DPR ${window.devicePixelRatio||1}\nResolution: ${resolution.mode} · ${Math.round(resolution.scale*100)}%${resolution.mode==='auto'?' · target '+resolution.targetFPS+' FPS':''}\nPolygons: ${polygons.mode} · ${Math.round(polygons.grantedScale*100)}% (time ${Math.round(polygons.scale*100)}% · tris ${Math.round(polygons.budgetScale*100)}%) · aim ${polygons.pixelError.toFixed(1)} px · live ${continuumPixelError().toFixed(1)} px${cenLines}\nMain thread: ${frameStages.text()}\nCPU frame work: ${frameWorkMs.toFixed(2)} ms\nOcean nodes (GPU): ${oceanNodesReported()} · Active vessels: ${1+(followerEnabled?vessels.length-1:0)}\nOcean visibility: ${OCEAN_DEPTH?'depth first':'inline'}`;
      if(!performancePanel.hidden){performanceSummary.textContent=profileSummary;profilePanel.textContent=profiler.text();}
      updateResolutionStatus();
      updatePolygonStatus();
      updateCrewUI();
      updateAnchorUI();gunControls.update();fleetViewButton.disabled=!followerEnabled;
      followerStatus.textContent=followerEnabled?vessels.slice(1).map(v=>{const dmg=v.boat.damage;const grdText=dmg?.wreckedOnRocks?` · Wrecked on ${v.boat.groundingContact?.substrateLabel??'rocks'}`:v.boat.aground?` · Aground (${v.boat.groundingContact?.substrateLabel??'shoal'})`:'';const dmgText=dmg&&dmg.hits?` · Hull ${Math.round(dmg.hullIntegrity*100)}%`:'';const tag=v.faction==='enemy'?'[Enemy] ':'[Friendly] ';return tag+v.asset.model.name+': '+v.follower.status+' · '+v.follower.separation.toFixed(0)+' m · '+(boatForwardSpeed(v.boat)/KNOT_TO_MPS).toFixed(1)+' kn'+dmgText+grdText;}).join(' / '):'No active followers';
      const playerGrdText=boat.damage?.wreckedOnRocks?` · Wrecked on ${boat.groundingContact?.substrateLabel??'rocks'}`:boat.aground?` · Aground on ${boat.groundingContact?.substrateLabel??'shoal'}`:boat.shoalScraping?` · Scraping ${boat.groundingContact?.substrateLabel??'shoal'}`:'';
      boatStatus.textContent = boat.enabled
        ? `Pitch ${(boat.pitch / D2R).toFixed(1)}° · Roll ${(boat.roll / D2R).toFixed(1)}° · Heave ${boat.heave.toFixed(2)} m${playerGrdText}`
        : 'Ship continues to float while the camera explores' + playerGrdText;
      const hydro=boat.hydrodynamics;
      boatMotion.textContent = `Speed ${(boatForwardSpeed(boat)/KNOT_TO_MPS).toFixed(2)} kn · Displacement ${(hydro.mass/1000).toFixed(1)} t · Draft ${hydro.draft.toFixed(2)} m`;
      loadingStatus.textContent=`Crew ${(hydro.crewMass/1000).toFixed(2)} t · Water ${(hydro.waterMass/1000).toFixed(2)} t · Food ${(hydro.foodMass/1000).toFixed(2)} t · Casks and spares ${(hydro.storesMass/1000).toFixed(2)} t · Cargo ${(hydro.cargoMass/1000).toFixed(1)} t. Main-deck freeboard ${hydro.freeboard.toFixed(2)} m.${hydro.overloadKg>0?' Overloaded: this loading exceeds the supported draft.':''}`;
      const sails=boat.sailState??sailingState(boat),angle=sails.apparentAngle/D2R;
      sailStatus.textContent=`${pointOfSail(sails.apparentAngle,sails.apparentSpeed)} · apparent wind ${sails.apparentSpeed.toFixed(1)} m/s, ${Math.abs(angle).toFixed(0)}° ${angle>=0?'starboard':'port'} · ${sails.area.toFixed(0)} m² set · wind torque ${Math.abs(sails.rollMoment/1000).toFixed(1)} kN·m`;
      for(let i=0;i<3;i++)sailInputs[i].output.textContent=Math.round(sails.rig[i].deployed*100)+'%';
      if(document.activeElement!==document.getElementById('boat-heading')) document.getElementById('boat-heading').value=boat.heading.toFixed(1);
      helmReadout.textContent=`Heading ${boat.heading.toFixed(1)} deg | Rudder ${boat.rudder.toFixed(1)} deg | Turn ${(boat.yawRate/D2R).toFixed(1)} deg/s`;
      fpsN = 0; fpsT = 0;
    }
    if (fixedDt && !cinemaClock.stepping) camDt = fixedDt;
    photoMode?.step(camDt);
    const dt = simPaused ? 0 : camDt * (photoMode ? photoMode.timeScale : 1);
    // While the castle duel runs the ships, their guns and crews, and the voyage wait as they were.
    const shipDt=castleDuel.active?0:dt;
    frameWind[0]=Math.cos(P.windDir*D2R)*P.windSpeed;frameWind[2]=Math.sin(P.windDir*D2R)*P.windSpeed;
    if(needSpectrum)for(const v of vessels){v.boat.revision++;v.probe.state.time=-1;}
    if(needSpectrum)surfaceWaves.reset();
    const rowingSurfaceTime=simTime+dt,rowingSurfaceWrapped=rowingSurfaceTime>LOOP;
    let flushedRowingEvents=null;
    if(dt>0||needSpectrum||frameIndex===0){
      // A waiting ship is still seated on a sea that has just been changed under her.
      if(shipDt>0||needSpectrum||frameIndex===0){
        for(const v of vessels){
          const env=v===vessels[0]?anchorEnvironment:{terrain,settings:P,waterHeight:()=>v.boat.target.heave};
          v.boat.externalForce=v.anchor.step(shipDt,v.boat,env);
          v.boat.anchorDeployed=Boolean(v.anchor.active);
          for(const event of v.anchor.events)sceneAudio.anchor(event,v.boat);
        }
        dockingBoarding.step(shipDt);
        updateBoat(shipDt,needSpectrum||elapsed>.5);
      }
      dolphins.update(dt,boat,P,terrain,followerEnabled?dolphinVessels:dolphinPlayer);dolphinControls.update(now);
      marineLife.update(dt,boat,P,terrain,followerEnabled?dolphinVessels:dolphinPlayer);marineControls.update(now);
      seaIce.update(dt,boat,terrain);
      const activeWhale=marineLife.state?.active&&marineLife.state.count>0?marineLife.state.animals[0]:null;
      const targetVessel=findSpyglassTargetVessel();
      const activeDolphin=dolphins.state?.active?dolphins.state.animals[0]:null;
      boat.lookoutSighting=simElapsed<8?null:activeWhale
        ?{kind:activeWhale.type||'whale',x:activeWhale.x,y:activeWhale.depth??0,z:activeWhale.z}
        :targetVessel?.boat
          ?{kind:targetVessel.faction==='enemy'?'enemy-ship':'ship',x:targetVessel.boat.x,y:(targetVessel.boat.heave??0)+3,z:targetVessel.boat.z}
          :activeDolphin
            ?{kind:'dolphin',x:activeDolphin.x,y:activeDolphin.depth,z:activeDolphin.z}
            :null;
      flushedRowingEvents=rowingSurfaceEvents.flush({time:rowingSurfaceWrapped?rowingSurfaceTime-LOOP:rowingSurfaceTime,dt,
        hidden:document.hidden,resetSea:needSpectrum||elapsed>.5||rowingSurfaceWrapped});
      for(let wi=pendingSplashWaves.length-1;wi>=0;wi--){
        const pw=pendingSplashWaves[wi];
        if(simTime+dt>=pw.dueTime||simTime<pw.dueTime-30){
          surfaceWaves.emit({source:'roundshot-plume',id:pw.id,kind:'entry',x:pw.x,z:pw.z,
            radiusMetres:pw.radiusMetres,closingSpeed:pw.closingSpeed,velocity:pw.velocity,massKg:pw.massKg,age:0});
          pendingSplashWaves.splice(wi,1);
        }
      }
    }
    if(voyageCtl?.active&&shipDt>0)voyageCtl.update(shipDt,now);
    if(econTimeScale>1&&dt>0){
      const econDeltaMs=dt*(econTimeScale-1)*1000;
      if(voyageCtl)voyageCtl.advanceCalendarOnly(econDeltaMs);
      else astronomy.setDate(new Date(gameDateMs()+econDeltaMs));
      astronomy.setDate(new Date(gameDateMs()));
    }
    pollEconDiagnostics(now);
    if(typeof updateMissionWayfinding==='function')updateMissionWayfinding(false);
    instruments.update(now);
    helm.update(now);
    syncBattleQuartersUi?.();
    syncWildAnchorButton?.(shipDt);
    if(combatHud){
      const enemyTarget=vessels.slice(1).find(v=>!v.dormantEncounter&&v.boat?.showProw&&(v.faction==='enemy'||v.boat?.faction==='enemy'||v.boat?.damage?.surrendered))??null;
      const hasCombatTarget=Boolean(!ashore.on&&enemyTarget);
      combatHud.sync({active:hasCombatTarget,playerBoat:boat,targetVessel:enemyTarget,gunnery:shipGuns,cameraMode,nowMs:now});
    }
    updateCamera(camDt);
    if(castleDuel.active)castleDuel.update(dt,frameWind);
    simTime += dt; simElapsed += dt;
    if (simTime > LOOP) simTime -= LOOP;
    frameIndex++;

    astronomy.update(simPaused||castleDuel.active ? 0 : elapsed,boat);
    if(astronomy.mode==='manual'&&voyageCtl?.voyage&&Number.isFinite(voyageCtl.voyage.dateMs)&&(frameIndex&31)===0){
      const astroMs=astronomy.state?.date?Date.parse(astronomy.state.date):NaN;
      if(!Number.isFinite(astroMs)||Math.abs(astroMs-voyageCtl.voyage.dateMs)>60000){
        try{astronomy.set({date:new Date(voyageCtl.voyage.dateMs).toISOString(),latitude:voyageCtl.voyage.true?.lat,longitude:voyageCtl.voyage.true?.lon},boat);}catch{/* ignore */}
      }
    }
    boat.astronomy=astronomy.state;
    refreshTideState((frameIndex&31)===0);
    if(voyageCtl?.active&&!voyageCtl.voyage?.passive&&(frameIndex&7)===0)syncAstronomySliders(true);
    followSnow();
    followWorldSky(dt,now/1000);
    weather.step(dt,P,cam,frameF[33],Math.max(1,(voyageCtl?.voyage?.rate??1)+Math.max(0,econTimeScale-1)),clouds.activeStormCell);
    frameStages.mark('Sailing and voyage');
    writeFrame(simTime);
    if(weatherRenderer)weatherRenderer.update(weather,P,dt);
    else if(isWebKit&&(weather.intensity>0||weather.flash>0.005||P.rain>0||P.thunder>0))ensureWeatherDeferred();
    sceneAudio.update(dt,P,boat,frameF,weather,activeFires,{
      terrain,
      vessels:followerEnabled?vessels:[vessels[0]],
      crew:vessels[0]?.crew?.state?.crew??null,
      fortSoldiers,
      ports:terrain?.ports??(terrain?.port?[terrain.port]:null),
      sunElev:P.sunElev,
      townShare:townsfolk?.share,
      rowingEvents:flushedRowingEvents,
    });
    cloudFieldSky(P,cloudFieldSettings);
    cloudFieldSettings.lightningFlash=weather.flash;
    cloudFieldSettings.lightningSlot=weather.strike?.slot??0;
    const orogRegion=terrain?.region;
    if(orogRegion&&(orogRegion.peakElevationMetres??0)>380&&Number.isFinite(orogRegion.x)&&Number.isFinite(orogRegion.z)){
      const wo=terrain.worldOffset?.()??frameWoScratch;
      cloudFieldSettings.orogPeakKm={
        x:(orogRegion.x-(wo.x??0))*0.001,
        z:(orogRegion.z-(wo.z??0))*0.001,
        radiusKm:Math.max(2.5,Math.min(12.0,(orogRegion.size??4096)*0.001*0.42)),
        strength:Math.min(1,((orogRegion.peakElevationMetres??0)-350)/1100)*0.75,
      };
    }else cloudFieldSettings.orogPeakKm=null;
    if (clouds.update(frameF,cloudFieldSettings,dt)) envFull = true;
    frameStages.mark('Weather and sound');
    for(let vi=1;vi<vessels.length;vi++){const v=vessels[vi];v.boat.showProw=!v.dormantEncounter&&followerEnabled;v.boat.crew=boat.crew;v.boat.effects=boat.effects;}
    // The ship her guns are trained on is cut as finely as her own (js/vessel-continuum.js).
    const aimedVessel=findSpyglassTargetVessel();
    for(const [index,v] of vessels.entries()){
      const ship=v.boat,data=v.hullData,dmg=ship.damage;
      if(v.bakedWreck&&(needSpectrum||(dmg?.pendingBakes?.length??0)>0||vesselHasActiveSurvivorsOrDebris(v)))v.bakedWreck=false;
      if(v.bakedWreck){
        if(shipDt>0&&v.gunnery.state.projectiles.length>0)v.gunnery.update(shipDt,frameWind);
        continue;
      }
      if(!index||followerEnabled){
        if(shipDt>0)v.gunnery.update(shipDt,frameWind);
      }
      const settlingBake=Boolean(dmg?.settledWreck&&(dmg?.pendingBakes?.length??0)===0&&v.gunnery.state.projectiles.length===0&&!vesselHasActiveSurvivorsOrDebris(v));
      if(settlingBake){
        while(dmg?.pendingBakes?.length)v.pose.updateDamage?.(ship);
        for(const g of v.gunnery.state.guns)g.offset=0;
        ship.sailFore=0;ship.sailMain=0;ship.sailMizzen=0;
        v.bakingWreck=true;
        v.entirelySubmerged=((ship.heave??0)+(ship.length??20)*0.95)<-1.5;
      }
      v.visible=ship.showProw;
      boatRotate(data.subarray(0,3),1,0,0,ship.heading*D2R,ship.pitch,ship.roll);
      data[3]=vesselVerticalScale(ship);
      boatRotate(data.subarray(4,7),0,1,0,ship.heading*D2R,ship.pitch,ship.roll);
      boatRotate(data.subarray(8,11),0,0,-1,ship.heading*D2R,ship.pitch,ship.roll);
      data[12]=ship.beam;data[13]=ship.length;data[14]=packRopeChainUniform(ship,dt);data[15]=ship.rudder;
      data[16]=ship.x;data[17]=ship.heave;data[18]=ship.z;data[19]=simTime;
      data[20]=P.windDir*D2R-ship.heading*D2R;data[21]=settlingBake?0:P.windSpeed;
      const deckSubmerged=Boolean(dmg?.sunk&&(dmg.sinkingDepth??0)>(ship.hydrodynamics?.freeboard??1.8));
      data[22]=ship.showProw&&!deckSubmerged?1:0;
      data[23]=fleetModelCode(v.asset.model);
      const flashExposure=Math.min(1.0,1.35/Math.max(frameF[68]||1,1e-3));
      const flash=settlingBake?null:v.gunnery.flash;data[7]=(flash?.energy??0)*flashExposure;data[11]=flash?.gunId??0;
      const sails=ship.sailState??sailingState(ship);
      data.set(sails.set,24);data[27]=ship.hatchesClosed??1;data[28]=sails.squareYaw;data[29]=sails.lateenYaw;
      data[30]=sails.squareFill;data[31]=sails.lateenFill;data[32]=sails.windSide;data[33]=-sails.windForward;data[34]=sails.apparentSpeed;data[35]=sails.canvasTack;
      writeLateenUniform(data,sails);
      // Light from her own fires: the GPU writes it here from its fire records (gunEffects.encodeLights).
      data[51]=0;
      device.queue.writeBuffer(v.hullUBO,0,data);
      if(!index||followerEnabled){
        // Update compact detail state BEFORE continuum.place so `reach` includes newly deployed anchors/mooring lines on frame 0.
        vesselWindScratch[0]=Math.cos(P.windDir*D2R);vesselWindScratch[1]=Math.sin(P.windDir*D2R);vesselWindScratch[2]=settlingBake?0:P.windSpeed;
        writeVesselDetailState(v.detailState??=new Float32Array(VESSEL_DETAIL_STATE_FLOATS),{boat:ship,
          code:getShipColorsInfo(ship.damage?.surrendered?'surrender':ship.colors??DEFAULT_SHIP_COLORS).code,surrendered:!!ship.damage?.surrendered,
          wind:vesselWindScratch,anchor:v.anchor,mooring:index?null:mooringLinesState(dockingBoarding)});
      }
      v.continuum.place(ship,{important:!index||v===aimedVessel,damaged:hullBelongsDamaged(v),reach:vesselDetailReach(v.detailState,ship)});
      if(v.flood)v.flood.update(ship);
      else if(isWebKit&&(dmg?.holes?.length||dmg?.craters?.length||dmg?.floodingTonnes>0))ensureHullFloodDeferred();
      updateHullHoleEffects(v,ship,dt);
      ship.crewEvents??=crewSeaEvents(v);
      fleetHullData.set(data.subarray(0,24),index*24);
      v.shadows.update(data,frameF.subarray(frameF[115]>.5?96:32,frameF[115]>.5?99:35),ship.showProw&&!v.entirelySubmerged&&qs.get('shadows')!=='0',liveTide.heightM);
      if(!index&&dmg?.sunk&&!playerWreckRaised){playerWreckRaised=true;voyageCtl?.presentShipwreck?.();}
      // Paused frames keep the last pose, but a ship opened paused must still show its crew.
      if((!index||followerEnabled)&&vesselHasVisibleCrew(v)){
        frameStages.mark('Ship state');
        if(shipDt>0||!v.crew?.posed){
          v.crew?.update(ship,shipDt,P.windSpeed,cam);
          if(!v.wetnessCrewSent||(frameIndex&1)===0){v.wetness.updateCrew(v.crew?.state,ship);v.wetnessCrewSent=true;}
        }
        else v.crew.refreshDraw(ship,cam);
        frameStages.mark('Crew');
      }
      if(!index||followerEnabled){
        v.pose.updateRecoil(v.gunnery.state.guns,ship);
        v.pose.updateDamage?.(ship);
      }
      if(!index||followerEnabled){
        v.pose.update(ship,simTime,settlingBake?0:P.windSpeed);
        if(v.detailState)v.pose.updateDetail(v.detailState);
      }
      if(ship.showProw&&!settlingBake){
        if(isWebKit&&v.anchor?.active&&v.anchorSplash===noAnchorSplash&&getShipParts(v.modelId).equipment.anchor!==null)ensureAnchorsDeferred();
        v.anchorSplash.update(v.anchor,ship);
      }
      if(settlingBake){
        const savedEffects=ship.effects;ship.effects=false;
        v.interaction?.update(ship,0,simTime,frameIndex,0,0,true,0);
        ship.effects=savedEffects;
      }else if(shipDt>0&&!v.dormantEncounter){
        v.interaction?.update(ship,shipDt,simTime,frameIndex,P.windSpeed,P.windDir*D2R,needSpectrum,weather.intensity*(weather.type===1?.1:1));
      }
    }
    frameStages.mark('Ship state');
    if(dt>0)rowingSurfaceEvents.collect(followerEnabled?vessels:[vessels[0]],{time:simTime,dt,
      hidden:document.hidden,resetSea:needSpectrum||elapsed>.5||rowingSurfaceWrapped});
    if(!castleDuel.active&&terrain?.port&&terrain.port!==activePortRef){
      activePortRef=terrain.port;
      portGunnery=createPortGunnery(activePortRef,{
        getVessels:()=>followerEnabled?vessels:[vessels[0]],
        getTerrain:()=>terrain,
        isHostileVessel:isPortHostileToVessel,
        onEvent:event=>showShoreShot('port-',event),
      });
    }
    const tWoFrame=terrain?.getWorldOffset?.(frameWoScratch)??frameWoScratch;
    if(!terrain?.getWorldOffset){tWoFrame.x=0;tWoFrame.z=0;}
    const windVec=frameWind;
    if(!castleDuel.active){
      portGunnery?.update(dt,windVec,gameDateMs());
      const freeFiring=!photoMode?.active&&cameraMode==='free'&&!ashore.on&&(keys.KeyF===true||Boolean(freeCamMobile?.state.firing));
      if(isWebKit&&freeFiring&&!gunEffects)ensureGunneryDeferred();
      freeCannon.update(dt,{firing:freeFiring,eye:[cam.x,cam.y,cam.z],
        forward:[Math.cos(cam.pitch)*Math.sin(cam.yaw),Math.sin(cam.pitch),-Math.cos(cam.pitch)*Math.cos(cam.yaw)],wind:windVec});
      fortSoldiers?.update(terrain?.port??null,dt,P.windSpeed,cam,!portGunnery,gameDateMs(),tWoFrame);
    }else{
      fortSoldiers?.update(castleDuel.port,dt,P.windSpeed,cam,false);
    }
    tendMate(dt);
    syncLivingAges?.(false);
    stepEngagedNpc();
    // Universal GPU facial & co-speech rig update: uses real monotonic wall clock so lip-sync & hand gestures
    // stay 1x real-time even when game time is paused or accelerated (Watch / Passage)!
    {
      const speechNowSec=now*0.001;
      const speechDtSec=Math.max(0.001,Math.min(0.08,elapsed||1/60));
      const spk=facialSpeech.sample(speechNowSec,speechDtSec);
      const mateSpeaking=Boolean(spk&&spk.identity===CREW_FACE_SPEAKER_MATE_ID);
      const deckMate=syncShipMateFaceId();
      if(deckMate)deckMate.faceSpeaking=mateSpeaking||(engagedNpc?.actor===deckMate);
      if(mateAshore?.figure){
        if(mateAshore.figure.faceIdentity!==CREW_FACE_SPEAKER_MATE_ID)mateAshore.figure.faceIdentity=CREW_FACE_SPEAKER_MATE_ID;
        mateAshore.figure.faceSpeaking=mateSpeaking||(engagedNpc?.actor===mateAshore.figure);
      }
      // Engaged non-speaking listener keeps attentive eye contact and subtle warm expression on speaker1!
      let listenerSpk=null;
      if(engagedNpc&&engagedNpc.speakerIdentity!=null&&(!spk||spk.identity!==engagedNpc.speakerIdentity)){
        listenerSpk={
          identity:engagedNpc.speakerIdentity>>>0,
          active:2,
          viseme:{jawOpen:0,lipRound:0,lipSpread:0,lipPress:0},
          expr:{smile:0.16,frown:0,browRaise:0.12,browFurrow:0},
          faceAsym:{browAsym:0.14*Math.sin(speechNowSec*0.45),smirkAsym:0,noseFlare:0,lidWiden:0.06},
          gesture:{torsoLean:0.045+0.015*Math.sin(speechNowSec*0.7),shrug:0},
          squint:0.08,nod:0.015*Math.sin(speechNowSec*1.3),tilt:0.025*Math.sin(speechNowSec*0.6),
          gazeWeight:1.0,gazeOffX:0,gazeOffY:0,
        };
      }
      const windSquint=Math.min(1,Math.max(0,(P.windSpeed-5)/14));
      const battleGrit=Math.min(1,Math.max(0,castleDuel.active?0.85:(gunEffects?.activeFlashCount?.()??0)>0?0.65:0));
      const moodBias=Math.max(-0.5,Math.min(0.4,(P.windSpeed<10&&!(weather?.intensity>0.4)?0.12:-0.15)-(battleGrit*0.35)));
      const activeEmotes=playerEmotes?playerEmotes.sample(speechNowSec):null;
      const musculoEmoteOn=Boolean(ashore.on&&captainTorqueCtrl?.ready&&captainTorqueCtrl.activeSkill==='emote');
      const faceEmotes=musculoEmoteOn&&activeEmotes?activeEmotes.slice(1):activeEmotes;
      setCrewFaceState(device,{cam:[cam.x,cam.y,cam.z],time:speechNowSec,moodBias,windSquint,battleGrit,speaker0:spk,speaker1:listenerSpk,emotes:faceEmotes});
    }
    townsfolk?.follow(terrain?.ports,cam,tWoFrame);tendFolk(now);tendCaravans(now);tendArmies(now);tendHerds(now);
    boardArmies?.update(dt,cam,tWoFrame);
    props?.follow(terrain?.ports,cam,tWoFrame);
    terrain?.updatePortDamage?.(simTime);
    const tvStorm=Boolean((weather?.intensity??0)>0.55||P.windSpeed>=15);
    avoidVesselsScratch.length=0;
    const tvAvoidLim=followerEnabled?vessels.length:1;
    for(let vi=0;vi<tvAvoidLim;vi++)if(vessels[vi]?.boat)avoidVesselsScratch.push(vessels[vi].boat);
    tvWindScratch[0]=windVec[0];tvWindScratch[1]=windVec[2];
    tvStepOptsScratch.windSpeed=P.windSpeed;
    tvStepOptsScratch.storm=tvStorm;
    tvStepOptsScratch.swellDir=P.swellDir*D2R;
    terrain?.tradeVessels?.stepSimulation?.(dt,simTime,tvStepOptsScratch,terrain);
    props?.updateVesselCargo?.({boat,tradeVessels:terrain?.tradeVessels,camera:cam,cargoLedger:careerPort?.ledger?.cargo??null});
    if(dt>0||needSpectrum||frameIndex===0){
      const waveCenter=ashore.on||cameraMode==='free'?cam:boat;
      const tBridges=terrain?.bridges??[];
      const tReaches=terrain?.port?.country?.riverReaches??[];
      const tWaterfront=terrain?.port?.country?.waterfront??terrain?.port?.waterfront??[];
      const tWo=tWoFrame;
      let collapsedMask=0;
      for(let bi=0;bi<tBridges.length&&bi<30;bi++)if(tBridges[bi]?.collapsed)collapsedMask|=(1<<bi);
      const hasSweGeom=tBridges.length>0||tReaches.length>0||tWaterfront.length>0;
      const sweWarping=(voyageCtl?.voyage?.rate??1)>1.05;
      const sweWoSnap=!hasSweGeom?0:(sweWarping?64:1);
      const sweWoX=sweWoSnap?Math.round(tWo.x/sweWoSnap)*sweWoSnap:0;
      const sweWoZ=sweWoSnap?Math.round(tWo.z/sweWoSnap)*sweWoSnap:0;
      const sweKey=`${terrain?.region?.id??''}|${tBridges.length}|${collapsedMask}|${tReaches.length}|${tWaterfront.length}|${sweWoX}|${sweWoZ}|${Boolean(terrain?.coastalField)}`;
      if(sweKey!==lastSweWorldKey){
        lastSweWorldKey=sweKey;
        shallowWater.setWorld({bridges:tBridges,riverReaches:tReaches,waterfront:tWaterfront,coastalField:terrain?.coastalField??null,worldOffset:{x:tWo.x,z:tWo.z}});
      }
      const wakeHulls=terrain?.tradeVessels?.getWakeSources?.(waveCenter)??[];
      surfaceWaves.setWakeHulls?.(wakeHulls);
      const swellAng=frameF[59],sdx=Math.abs(swellAng)>0.1?Math.cos(swellAng):frameF[56],sdz=Math.abs(swellAng)>0.1?Math.sin(swellAng):frameF[57];
      // F.cascL[1].zw live at frameF[46] (swellHs) and frameF[47] (swellLength).
      const swellHs=frameF[47]>1.0?frameF[46]:Math.max(0.25,0.14*P.windSpeed);
      const swellLen=frameF[47]>1.0?frameF[47]:95;
      swellDirScratch[0]=sdx;swellDirScratch[1]=sdz;
      surfaceWavesOptsScratch.coastalWindow=terrain?.coastalField?.window??null;
      surfaceWavesOptsScratch.swellHs=swellHs;surfaceWavesOptsScratch.swellLen=swellLen;surfaceWavesOptsScratch.windSpeed=P.windSpeed;
      surfaceWavesOptsScratch.tideY=liveTide.heightM;
      surfaceWaves.update(waveCenter,dt,false,undefined,surfaceWavesOptsScratch);
    }
    if(boardLife?.state==='alive'&&terrain?.tradeVessels&&(frameIndex%30)===0){
      boardLife.setMaritimeReport?.(terrain.tradeVessels.getMaritimeReport());
    }
    const activeVesselCount=followerEnabled?vessels.length:1;
    allProjectiles.length=0;
    for(let i=0;i<activeVesselCount;i++)for(const p of vessels[i].gunnery.state.projectiles)allProjectiles.push(p);
    if(castleDuel.active){
      for(const p of castleDuel.projectiles)allProjectiles.push(p);
    }else{
      if(portGunnery){const portProj=portGunnery.projectiles;for(let i=0;i<portProj.length;i++)allProjectiles.push(portProj[i]);}
      for(const p of freeCannon.state.projectiles)allProjectiles.push(p);
    }
    if(isWebKit&&allProjectiles.length>0&&(!gunEffects||!gunSea))ensureGunneryDeferred();
    gunEffects?.setProjectiles(allProjectiles);
    terrain?.setBallisticProjectiles?.(allProjectiles,simTime);
    if(!castleDuel.active&&boat.showProw&&boat.effects!==false){
      const hasLiveEnemy=vessels.slice(1).some(v=>!v.dormantEncounter&&v.faction==='enemy'&&v.boat?.showProw&&!v.boat.damage?.sunk);
      const suppressSunkArcs=(BROADSIDE_SCENARIO&&!hasLiveEnemy&&!terrain)||document.body.classList.contains('diegetic-mode');
      const aimFallback=(!suppressSunkArcs&&(helm.inBattle||!captainPanel.hidden))?(shipGuns.selectedSide??BROADSIDE_SIDE??'port'):null;
      if(isWebKit&&aimFallback&&!gunEffects)ensureGunneryDeferred();
      const aimArcs=suppressSunkArcs?NO_AIM_ARCS:(shipGuns.computeAimTrajectories?.({wind:windVec,fallbackSide:aimFallback})??[]);
      gunEffects?.setAimArcs?.(aimArcs);
      // What stands where the broadside would fall is cut finer (one continuum, rule 3 item 5).
      terrain?.setGunneryAim?.(shipGuns.aimSummary?.fall??null);
      if(!captainPanel.hidden&&(frameIndex&3)===0)gunControls.update();
    }else{
      gunEffects?.setAimArcs?.(NO_AIM_ARCS);
      terrain?.setGunneryAim?.(null);
    }
    hullContactProbe?.update(boat,dt,{enabled:sceneAudio.enabled&&sceneAudio.ready&&boat.effects!==false,hidden:document.hidden,resetSea:needSpectrum||elapsed>.5});
    // Every fire burning, and the hull each is aboard (-1 ashore) so the GPU can carry it with her.
    activeFires.length=activeFireHulls.length=0;
    for(let i=0;i<activeVesselCount;i++){const fires=vessels[i].boat.damage?.worldFires;if(fires)for(const f of fires){activeFires.push(f);activeFireHulls.push(i);}}
    if(castleDuel.active){
      for(const f of castleDuel.worldFires){activeFires.push(f);activeFireHulls.push(-1);}
    }else if(portGunnery){
      const portFires=portGunnery.worldFires;for(let i=0;i<portFires.length;i++){activeFires.push(portFires[i]);activeFireHulls.push(-1);}
    }
    const tradeFires=terrain?.tradeVessels?.getWorldFires?.();
    if(tradeFires?.length)for(let i=0;i<tradeFires.length;i++){activeFires.push(tradeFires[i]);activeFireHulls.push(-1);}
    // Living-world town chimneys (wind-drifted woodsmoke, smokeOnly=true) & active C&C burning buildings / plague pyres.
    const townCountry=terrain?.port?.country??terrain?.port?._resolvedCountry??null;
    if(townCountry&&!castleDuel.active){
      const tOff=terrain.getWorldOffset?.(frameWoScratch)??frameWoScratch;
      if(!terrain.getWorldOffset){tOff.x=0;tOff.z=0;}
      const burning=townCountry.burningSites;
      let bSlot=0;
      const sunYNow=frameF[33];
      if(burning?.length){
        for(let i=0;i<burning.length&&bSlot<12;i++){
          const b=burning[i];
          if(b.festivalBonfire&&sunYNow>0.18)continue;
          const wx=b.x+tOff.x,wz=b.z+tOff.z;
          const dx=wx-cam.x,dz=wz-cam.z;
          if(dx*dx+dz*dz>810000)continue;
          const entry=townBurningScratch[bSlot++];
          entry.position[0]=wx;entry.position[1]=b.y;entry.position[2]=wz;
          entry.intensity=b.intensity;entry.seed=b.seed;entry.age=simTime;entry.smokeOnly=false;
          activeFires.push(entry);activeFireHulls.push(-1);
        }
      }
      // Live 1x-pace simulation delta fires, plague pyres & evening festival bonfires (no full town mesh rebuild needed!).
      const bOrigin=terrain?.baseRegion;
      if(bOrigin&&bSlot<12&&(simWorldPulse.fires.length||simWorldPulse.pyres.length||(simWorldPulse.festivals.length&&sunYNow<=0.18))){
        const pushLiveBurn=(lx,lz,intensity,seed,yLift)=>{
          if(bSlot>=12)return;
          const wx=bOrigin.x+lx+tOff.x,wz=bOrigin.z+lz+tOff.z;
          const dx=wx-cam.x,dz=wz-cam.z;
          if(dx*dx+dz*dz>810000)return;
          for(let j=0;j<bSlot;j++){
            const prev=townBurningScratch[j];
            const pdx=prev.position[0]-wx,pdz=prev.position[2]-wz;
            if(pdx*pdx+pdz*pdz<144)return;
          }
          const gy=terrain.groundSample?.(wx,wz)??1;
          if(gy<0.2)return;
          const entry=townBurningScratch[bSlot++];
          entry.position[0]=wx;entry.position[1]=gy+yLift;entry.position[2]=wz;
          entry.intensity=intensity;entry.seed=seed;entry.age=simTime;entry.smokeOnly=false;
          activeFires.push(entry);activeFireHulls.push(-1);
        };
        for(let i=0;i<simWorldPulse.fires.length&&bSlot<12;i++){
          const fSite=simWorldPulse.fires[i];
          pushLiveBurn(fSite.x,fSite.z,1.35,41.1+i*1.7,2.0);
        }
        for(let i=0;i<simWorldPulse.pyres.length&&bSlot<12;i++){
          const pSite=simWorldPulse.pyres[i];
          pushLiveBurn(pSite.x,pSite.z,Math.min(1.65,0.98+(pSite.share??0.05)*2.2),53.3+i*2.3,0.75);
        }
        if(sunYNow<=0.18){
          for(let i=0;i<simWorldPulse.festivals.length&&bSlot<12;i++){
            const fest=simWorldPulse.festivals[i];
            pushLiveBurn(fest.x,fest.z,fest.tourney?1.15:0.95,67.9+i*2.9,0.65);
          }
        }
      }
      const chims=townCountry.chimneys;
      if(chims?.length&&activeFires.length<56){
        // Cold-weather domestic hearth demand + dawn/dusk cooking peak; active workshops (ch.workshop) draw steady smoke.
        const airC=snowCover.airC??12;
        const coldDemand=Math.max(0.18,Math.min(1.55,(18-airC)/15));
        const sunY=frameF[33];
        const mealPeak=sunY>-0.08&&sunY<0.32?1.25:sunY<=-0.08?0.45:0.85;
        const domesticScale=Math.max(0.14,Math.min(1.75,coldDemand*mealPeak));
        const workshopScale=sunY>-0.05?(0.95+0.25*coldDemand):0.30;
        let cPick=0;
        const maxChim=Math.min(18,56-activeFires.length);
        for(let i=0;i<chims.length;i++){
          const ch=chims[i];
          const wx=ch.x+tOff.x,wz=ch.z+tOff.z;
          const dx=wx-cam.x,dz=wz-cam.z,d2=dx*dx+dz*dz;
          if(d2>302500)continue; // 550 m visibility radius
          const effInt=ch.intensity*(ch.workshop?workshopScale:domesticScale);
          if(effInt<0.05)continue;
          if(cPick<maxChim){
            const entry=townChimneyScratch[cPick++];
            entry.position[0]=wx;entry.position[1]=ch.y;entry.position[2]=wz;
            entry.intensity=effInt;entry.seed=ch.seed;entry.age=simTime;entry.d2=d2;
          }else{
            let worstIdx=0,worstD2=townChimneyScratch[0].d2;
            for(let j=1;j<maxChim;j++){if(townChimneyScratch[j].d2>worstD2){worstD2=townChimneyScratch[j].d2;worstIdx=j;}}
            if(d2<worstD2){
              const entry=townChimneyScratch[worstIdx];
              entry.position[0]=wx;entry.position[1]=ch.y;entry.position[2]=wz;
              entry.intensity=effInt;entry.seed=ch.seed;entry.age=simTime;entry.d2=d2;
            }
          }
        }
        // Keep stable ascending seed order so gunneryFireLedger slot matching never thrashes between frames!
        if(cPick>1){
          for(let a=1;a<cPick;a++){
            const cur=townChimneyScratch[a];let b=a-1;
            while(b>=0&&townChimneyScratch[b].seed>cur.seed){townChimneyScratch[b+1]=townChimneyScratch[b];b--;}
            townChimneyScratch[b+1]=cur;
          }
        }
        for(let i=0;i<cPick;i++){activeFires.push(townChimneyScratch[i]);activeFireHulls.push(-1);}
      }
    }
    // The frame block went up whole in writeFrame, its fire lights dark. The GPU chooses them from the fire records
    // kept here (gunEffects.encodeLights), so nothing more is sent for them. The wind only says how long smoke lasts.
    gunEffects?.update(dt,{wind:windVec,time:simTime,fires:activeFires,fireHulls:activeFireHulls});
    if(vessels.every(v=>v.interaction))wakePool.update(vessels);
    device.queue.writeBuffer(fleetHullUBO,0,fleetHullData);sceneShadows.update(vessels);
    if(spindrift)spindrift.update(frameF, P.spindrift, dt, needSpectrum);
    else if(isWebKit&&P.spindrift>0&&frameF[58]>8)ensureSpindriftDeferred();
    terrain?.updateAtmosphere?.(frameF, dt);
    if (needSpectrum) { writeSimStatic(); terrain?.tradeVessels?.resetWaves?.(); }
    simF[48] = P.choppy;
    simF[52] = simTime; simF[53] = dt;
    device.queue.writeBuffer(simUBO, 0, simF);
    writeFoamUniforms(dt);
    oceanCDLOD.update({
      cam,
      viewProj,
      tideY: liveTide?.heightM ?? 0,
      swellHs: P.swellHs,
      windSpeed: P.windSpeed,
      choppy: P.choppy,
      baseRange: liveOceanBaseRange,
      maxNodes: polygons.maxNodes(MAX_NODES),
    });
    // A conservative band schedules the optional pass. Its shaders use the
    // current GPU eye-height probe, so crests switch the interface without a
    // CPU readback delay. High aerial and deck views pay no additional render pass.
    const maxWaveCrest=1.35*P.swellHs+0.018*P.windSpeed*P.windSpeed+0.85;
    // The same crest bounds what the water's captures draw: nothing wholly above it is under the sea.
    waterOptics?.setSeaCrest?.(maxWaveCrest,liveTide.heightM);
    const cameraMediumBand=cam.y<waterH+maxWaveCrest;

    frameStages.mark('Effects');
    const terrainCamera=terrainCameraScratch;
    terrainCamera.x=frameF[16];terrainCamera.y=frameF[17];terrainCamera.z=frameF[18];
    terrainCamera.screenHeight=H;
    terrainCamera.tanHalfFovY=Math.hypot(frameF[24],frameF[25],frameF[26]);
    terrainCamera.forward=frameF.subarray(28,31);
    terrainCamera.playerX=ashore.on?ashore.x:boat.x;terrainCamera.playerZ=ashore.on?ashore.z:boat.z;
    terrainCamera.onFoot=ashore.on;terrainCamera.hulls=treeHulls(frameF[16],frameF[18]);
    let camGroundY=0;
    if(terrain){
      camGroundY=terrain.groundSample(terrainCamera.x,terrainCamera.z);
      const camGroundDist=Math.max(0,terrainCamera.y-Math.max(0,Number.isFinite(camGroundY)?camGroundY:0));
      const landShadowRadius=Math.min(340,165+camGroundDist*0.9);
      const landShadowSun=frameF.subarray(frameF[115]>0.5?96:32,frameF[115]>0.5?99:35);
      landShadows.update(terrainCamera,camGroundY,landShadowSun,landShadowRadius,qs.get('shadows')!=='0',terrain.groundSample,liveTide.heightM);
    }
    terrain?.prepare(terrainCamera,frameF);
    window.perfGameFrameId=frameIndex;
    const enc = device.createCommandEncoder();
    if(celestial.update(frameF[33]))envFull=true;celestial.encode(enc);
    if(gunEffects){gunEffects.encodeLights(enc,{frame:frameUBO,hull:vesselHullUBO});gunEffects.encode(enc);}
    profiler.beginFrame(frameIndex);
    const prevFoamCur = foamCur, prevSkySun = skySun, prevSkyHaze = skyHaze, prevSkyHeight = skyHeight;
    const ranSpectrum = needSpectrum;
    if (continuumHiZ?.beginFrame) {
      hiZBeginFrameArgs.worldOffset = terrain?.getWorldOffset?.(hiZWorldOffsetScratch) ?? null;
      hiZBeginFrameArgs.projX = hiZCam.projX;
      hiZBeginFrameArgs.projY = hiZCam.projY;
      continuumHiZ.beginFrame(hiZBeginFrameArgs);
    }
    let cp = enc.beginComputePass({timestampWrites:profiler.writes('Waves + effects')});
    if (ranSpectrum) {
      cp.setPipeline(initPipe);
      cp.setBindGroup(0, bgInit);
      cp.dispatchWorkgroups(N / 16, N / 16, C);
    }
    const hazeChanged = frameF[72] !== skyHaze;
    const skyChanged = hazeChanged || frameF[33] !== skySun || frameF[73] !== skyHeight;
    if (hazeChanged) {
      atmoF[0] = P.haze;
      device.queue.writeBuffer(atmoUBO, 0, atmoF);
      cp.setPipeline(transPipe);
      cp.setBindGroup(0, bgTrans);
      cp.dispatchWorkgroups(256 / 8, 64 / 8);
      cp.setPipeline(msPipe);
      cp.setBindGroup(0, bgMS);
      cp.dispatchWorkgroups(32 / 8, 32 / 8);
    }
    encodeSim(cp, shipDt);
    oceanCDLOD.encode(cp);
    for(const v of vessels){
      const ship=v.boat,p=v.probe;
      p.requested=!p.pending&&!v.bakedWreck&&(v.id==='player'?(ship.showProw||ship.enabled||(frameIndex&7)===0):followerEnabled);
      if(!p.requested&&!(v.id==='player'&&cameraMediumBand))continue;
      if(p.requested){
        p.length=ship.length;p.beam=ship.beam;p.revision=ship.revision;p.time=simTime;
        p.values[0]=ship.heading*D2R;p.values[1]=ship.length;p.values[2]=ship.beam;
        p.values[4]=ship.x;p.values[5]=ship.heave;p.values[6]=ship.z;
        device.queue.writeBuffer(p.uniform,0,p.values);
      }
      if(coastalProbeGroup){
        cp.setPipeline(coastalProbePipe);cp.setBindGroup(0,p.coastalGroups[wakeIndex()]);cp.setBindGroup(1,coastalProbeGroup);
      }else{
        cp.setPipeline(probePipe);cp.setBindGroup(0,p.groups[wakeIndex()]);
      }
      cp.dispatchWorkgroups(1);
    }
    if(profiler.detailed){cp.end();cp=enc.beginComputePass({timestampWrites:profiler.writes('Sky + clouds')});}
    // This LUT depends only on sun elevation, haze and effective camera altitude.
    if (skyChanged) {
      cp.setPipeline(skyViewPipe);
      cp.setBindGroup(0, bgSkyView);
      cp.dispatchWorkgroups(Math.ceil(SKY_W / 8), Math.ceil(SKY_H / 8));
      skySun = frameF[33]; skyHaze = frameF[72]; skyHeight = frameF[73];
    }
    clouds.encode(cp);
    const splitComputePass=profiler.detailed?name=>{
      const writes=profiler.writes(name);
      if(!writes)return null;
      cp.end();
      cp=enc.beginComputePass({timestampWrites:writes});
      return cp;
    }:null;
    const worldBodies=worldBodiesForDevice(device);
    if(terrain){
      const wbOff=terrain.getWorldOffset?.(frameWoScratch)??frameWoScratch;
      if(!terrain.getWorldOffset){wbOff.x=0;wbOff.z=0;}
      worldBodies.setStaticObstacles(terrain.port?.furniture,wbOff);
      const capGroundY=ashore.on?terrain.groundSample(ashore.x,ashore.z):cam.y-ASHORE_EYE_M;
      const capSpd=ashore.on&&Number.isFinite(ashore.prevX)?Math.hypot(ashore.x-ashore.prevX,ashore.z-ashore.prevZ)/Math.max(dt,0.016):0;
      ashore.prevX=ashore.x;ashore.prevZ=ashore.z;
      worldBodies.setCaptain(ashore.on,ashore.x,capGroundY,ashore.z,cam.yaw,capSpd);
      // The meadow's crops and litter, and the trees' leaves, stand as the season of the game's date has them.
      terrain.setCalendar?.(gameDateMs(),landClimate());
      splitComputePass?.('Continuum land');
      cp=terrain.encode(cp,skyChanged,frameF,splitComputePass)??cp;
    }else{
      worldBodies.setCaptain(false);
    }
    if(!profiler.deepTrace)splitComputePass?.('Continuum people + props');
    if(townsfolk?.people){
      if(profiler.deepTrace)splitComputePass?.('Cut: people');
      const ovMood=simWorldPulse.override;
      const pq=ovMood&&ovMood.plagueQuiet!=null
        ?Math.max(0,Math.min(0.75,+ovMood.plagueQuiet))
        :Math.max(0,Math.min(0.75,simWorldPulse.plagueShare*3.5+(simWorldPulse.quarantined?0.35:0)));
      townsfolk.setSimMood?.({plagueQuiet:pq});
      // The townsfolk after the land, whose cut writes the ground they are drawn walking on (js/continuum-ground.js).
      townsfolk.encode(cp,gameDateMs());
    }
    if(profiler.deepTrace)splitComputePass?.('Cut: props');
    // The props after the land too: what of them stands on the ground stands on the ground it draws.
    props?.encode(cp,simF[53],simTime);
    cp.setPipeline(sunVisPipe);
    cp.setBindGroup(0, bgSunVis);
    cp.setBindGroup(1, bgSunClouds);
    cp.dispatchWorkgroups(1);
    if(profiler.detailed){cp.end();cp=enc.beginComputePass({timestampWrites:profiler.writes('Reflections')});}
    cp.setPipeline(envPipe);
    cp.setBindGroup(0, bgEnv);
    cp.setBindGroup(1, bgEnvClouds);
    // one cube face per frame (all six on start-up / after parameter changes)
    const ranEnvFull = envFull;
    const envFaces = ranEnvFull ? 6 : 1;
    cp.dispatchWorkgroups(ENV_SIZE / 8, ENV_SIZE / 8, envFaces);
    cp.setPipeline(cubeMipPipe);
    for (let m = 1; m < ENV_MIPS; m++) {
      const s = Math.max(1, ENV_SIZE >> m);
      cp.setBindGroup(0, bgCubeMips[m - 1]);
      cp.dispatchWorkgroups(Math.ceil(s / 8), Math.ceil(s / 8), envFaces);
    }
    cp.setPipeline(oceanLightingPipe);cp.setBindGroup(0,bgOceanLighting);cp.dispatchWorkgroups(1);
    cp.end();

    for(const v of vessels)v.rowingWater?.encode(enc);
    gunSea?.encode(enc,shipGuns.state.projectiles,simTime);
    gunportSafety?.encode(enc,boat,shipGuns.state.time);
    const drawProw=vessels.some(v=>v.boat.showProw);
    const gunVolumes=Boolean(gunEffects?.volumesActive);
    mainPass.colorAttachments[0].resolveTarget=hdrView;
    for(const [i,v] of vessels.entries())if((!v.bakedWreck||skyChanged)&&!v.dormantEncounter){
      const crewShadow=vesselHasVisibleCrew(v)?v.crew?.drawShadow:null;
      const extraSolid=i===0
        ? (pass=>{crewShadow?.(pass);props?.drawPlayerVesselCargoShadow?.(pass);})
        : crewShadow;
      v.shadows.encode(enc,profiler,extraSolid,i?v.id+' ':'');
    }
    seaShadows.encode(enc,i=>{const v=vessels[i];return (!v.bakedWreck||skyChanged)&&!v.dormantEncounter&&v.shadows.data[19]>0;});
    frameStages.mark('GPU commands');
    weatherRenderer?.encodeShelter?.(enc,{
      terrainCamera,
      groundY:camGroundY,
      worldOffset:tWoFrame,
      landShadows,
      terrain,
      active:(weather?.intensity??0)>0.005,
    });
    if(terrain){
      landShadows.encode(enc,profiler,pass=>{
        terrain.drawShadow(pass,terrainCamera,frameF);
        props?.drawShadow?.(pass);
        townsfolk?.drawShadow?.(pass);
        fortSoldiers?.drawShadow?.(pass);mateSoldiers?.drawShadow?.(pass);boardArmies?.drawShadow?.(pass);
        // A dolphin's leap or a whale's breach shades what it rises beside.
        dolphins.drawShadow(pass);marineLife.drawShadow(pass);seaIce.drawShadow(pass);
      },terrain.clothShadow());
      seaShadows.encodeLand(enc,Boolean(landShadows.data[19]));
    }
    frameStages.mark('Scenery');
    submergedPass.timestampWrites=profiler.writes('Submerged geometry');
    const underwater=enc.beginRenderPass(submergedPass);
    terrain?.drawSubmerged(underwater);
    for(const v of vessels){
      if(!v.boat.showProw)continue;
      if(v.bakedWreck&&v.entirelySubmerged&&Math.hypot((v.boat.x??0)-cam.x,(v.boat.z??0)-cam.z)>350)continue;
      v.continuum.drawCapture(underwater,false,()=>vesselCaptureEntries(v),v.ownGroups);
      if(vesselHasVisibleCrew(v))v.crew?.drawSubmerged(underwater);
    }
    fortSoldiers?.drawSubmerged(underwater);mateSoldiers?.drawSubmerged(underwater);boardArmies?.drawSubmerged(underwater);
    townsfolk?.drawSubmerged(underwater);
    props?.drawSubmerged(underwater);
    dolphins.drawSubmerged(underwater);marineLife.drawSubmerged(underwater);seaIce.drawSubmerged(underwater);underwater.end();
    if(cam.y<waterH+1.5){
      aboveWaterPass.timestampWrites=profiler.writes('Above-water capture');
      const aboveWater=enc.beginRenderPass(aboveWaterPass);
      terrain?.drawSubmerged(aboveWater,true);
      for(const v of vessels){
        if(!v.boat.showProw||(v.bakedWreck&&v.entirelySubmerged))continue;
        v.continuum.drawCapture(aboveWater,true,()=>vesselCaptureEntries(v),v.ownGroups);
        if(vesselHasVisibleCrew(v))v.crew?.drawSubmerged(aboveWater,true);
      }
      fortSoldiers?.drawSubmerged(aboveWater,true);mateSoldiers?.drawSubmerged(aboveWater,true);boardArmies?.drawSubmerged(aboveWater,true);
      townsfolk?.drawSubmerged(aboveWater,true);
      props?.drawSubmerged(aboveWater,true);
      dolphins.drawSubmerged(aboveWater,true);marineLife.drawSubmerged(aboveWater,true);seaIce.drawSubmerged(aboveWater,true);aboveWater.end();
    }
    const useNeuralLight = P.neuralLight > 0.001;
    neuralPbr.setStrength(P.neuralPbr);
    mainPass.timestampWrites=profiler.writes('Scene');
    mainPass.colorAttachments[0].storeOp = 'discard';
    const underwaterReady = Boolean(underwaterMedium && mediumCompPipe && bgCompUnderwater && bgCompUnderwaterNoBloom);
    if (isWebKit && cameraMediumBand && !underwaterReady) ensureUnderwaterDeferred();
    const activeMediumBand = cameraMediumBand && underwaterReady;
    const shaftsActive = Boolean(volumetricShafts) && !activeMediumBand && P.clouds > 0.001 && frameF[33] > 0.025 && frameF[115] < 0.5 && (weather?.intensity ?? 0) < 0.25;
    // The occlusion pyramid, screen-space GTAO/contact shadows, and tiled local lights read this pass's depth every frame they are on.
    const screenLightActive = Boolean(screenLighting?.enabled) && !activeMediumBand && qs.get('ao') !== '0';
    const localLightsCount = (!activeMediumBand && localLights?.enabled)
      ? localLights.update({
        cam,
        sunElev: frameF[33],
        exposure: frameF[68],
        waterY: waterH,
        dt,
        port: terrain?.port ?? null,
        ports: terrain?.ports ?? null,
        groundAt: terrain ? (x, z) => terrain.groundSample(x, z) : null,
        worldOffset: terrain?.getWorldOffset?.(frameWoScratch) ?? null,
        vessels,
        tradeVessels: terrain?.tradeVessels?.getTargetVessels?.() ?? null,
        tradeFires: activeFires,
      })
      : 0;
    const localLightsActive = localLightsCount > 0;
    const taaActive = Boolean(temporalAA?.enabled) && !activeMediumBand && qs.get('taa') !== '0';
    const dofWantsDepth = Boolean(opticalDoF?.enabled) && !activeMediumBand && (spyglassActive || Boolean(folkCard?.open) || opticalDoF.manualStrength !== null || opticalDoF.active);
    mainPass.depthStencilAttachment.depthStoreOp = gunVolumes||activeMediumBand||shaftsActive||screenLightActive||localLightsActive||taaActive||dofWantsDepth||(useNeuralLight&&neuralPass.wantsDepth)||Boolean(continuumHiZ?.enabled)||waterMipGroups.length>0 ? 'store' : 'discard';
    // One pass for the whole scene keeps its multisampled attachments in tile memory. Whole hulls
    // come first: they neither discard nor blend, so what they hide is never shaded, sea included.
    if(waterMipGroups.length){
      const filterPass=enc.beginComputePass({timestampWrites:profiler.writes('Water reflection filter')});
      filterPass.setPipeline(waterFilterMip0Pipe);
      filterPass.setBindGroup(0,waterMipGroups[0]);
      filterPass.dispatchWorkgroups(Math.ceil(waterSize[0]/8),Math.ceil(waterSize[1]/8));
      filterPass.setPipeline(waterFilterPipe);
      for(let m=1;m<waterMips;m++){
        filterPass.setBindGroup(0,waterMipGroups[m]);
        filterPass.dispatchWorkgroups(Math.ceil(Math.max(1,waterSize[0]>>m)/8),Math.ceil(Math.max(1,waterSize[1]>>m)/8));
      }
      filterPass.end();
    }
    const rp = enc.beginRenderPass(mainPass);
    activeHullsScratch.length=0;
    if(drawProw)for(let vi=0;vi<vessels.length;vi++){
      const v=vessels[vi];
      if(v.boat.showProw&&!(v.bakedWreck&&v.entirelySubmerged))activeHullsScratch.push(v);
    }
    const hulls=activeHullsScratch;
    lastTerrainCamera=terrainCamera;lastHulls=hulls;
    // Whole hulls through their cuts: clusters, far body and splat, each keeping its own samples of a pixel.
    for(const v of hulls)v.continuum.draw(rp,(pipeline,far)=>vesselOwnGroups(v,pipeline,far));
    for(const v of vessels)if(drawProw&&v.boat.showProw&&vesselHasVisibleCrew(v))v.crew?.drawOpaque(rp);
    fortSoldiers?.draw(rp);mateSoldiers?.draw(rp);boardArmies?.draw(rp);
    townsfolk?.draw(rp);
    props?.draw(rp);
    frameStages.mark('GPU commands');
    // Opaque city buildings & boulders first, then ocean depth prepass so hardware early-Z skips 100% of submerged
    // seabed in landContinuum, then opaque land/herds/trade vessels, then opaque ocean shading, then sample-mask foliage.
    terrain?.drawOpaqueCity?.(rp,terrainCamera,frameF);
    if (OCEAN_DEPTH) {
      const ocean=terrain?coastalOcean:openOcean;
      if (ocean) {
        rp.setVertexBuffer(0, instBuf);
        rp.setIndexBuffer(idxBuf, 'uint16');
        rp.setPipeline(ocean.depthPipe);
        rp.setBindGroup(0, ocean.depthGroups[wakeIndex()]);
        if (coastalDepthGroup) {
          rp.setBindGroup(1, opticsEmptyGroup);
          rp.setBindGroup(2, coastalDepthGroup);
        }
        rp.drawIndexedIndirect(oceanIndirectBuf, 0);
      }
    }
    terrain?.drawOpaqueLand?.(rp,terrainCamera,frameF);
    seaIce.draw(rp);
    {
      // Keep depth and colour in one render pass so tile attachments stay live.
      // The second draw shades only the surviving surface, with no discard.
      const ocean=terrain?coastalOcean:openOcean;
      if (ocean) {
        rp.setVertexBuffer(0, instBuf);
        rp.setIndexBuffer(idxBuf, 'uint16');
        rp.setPipeline(ocean.pipe);
        rp.setBindGroup(0, ocean.groups[foamCur][wakeIndex()]);
        rp.setBindGroup(1, ocean.shadows);
        rp.setBindGroup(2,coastalGroup??opticsEmptyGroup);
        rp.setBindGroup(3,cameraMediumBand?(ocean.opticsSub??=oceanOpticsGroup(ocean,true)):(ocean.optics??=oceanOpticsGroup(ocean,false)));
        rp.drawIndexedIndirect(oceanIndirectBuf, 0);
      }
    }
    terrain?.drawFoliage?.(rp);
    frameStages.mark('Scenery');
    terrain?.drawWater?.(rp,terrainCamera,frameF);
    rp.setPipeline(skyPipe);
    rp.setBindGroup(0, bgSky);
    clouds.drawSky(rp);
    rp.draw(3);
    celestial.drawLines(rp,clouds.output);
    // Anything that cuts fragments or blends follows the opaque scene.
    if(drawProw){
      for(const v of hulls){
        if(!v.bakedWreck)v.anchorSplash.draw(rp);
        if(!v.boat.damage?.sunk)v.flood?.draw(rp);
      }
    }
    if(drawProw)for(const v of vessels)if(!v.bakedWreck&&!v.dormantEncounter&&v.boat.showProw)v.interaction?.draw(rp);
    dolphins.draw(rp);marineLife.draw(rp);gunEffects?.drawInPass(rp);spindrift?.draw(rp);terrain?.drawAtmosphere?.(rp);shallowWater.drawSpray(rp);weatherRenderer?.draw(rp);
    rp.end();

    continuumHiZ?.encode(enc,{
      depthView:mainPass.depthStencilAttachment.view,width:W,height:H,
      camPos:hiZCam.pos,camRight:hiZCam.right,camUp:hiZCam.up,camFwd:hiZCam.fwd,
      projX:hiZCam.projX,projY:hiZCam.projY,near:hiZCam.near,
      timestampWrites:profiler.writes('Hi-Z pyramid'),
    });

    if(screenLightActive){
      const aboveWaterFade=Math.max(0,Math.min(1,(cam.y-(waterH+0.12))/0.45));
      if(aboveWaterFade>0.01){
        screenLighting.encode(enc,{
          active:true,
          aoStrength:aboveWaterFade,
          contactStrength:aboveWaterFade,
          skyVisStrength:aboveWaterFade,
          hdrView,
          profiler,
        });
      }
    }

    if(localLightsActive){
      localLights.encode(enc,{hdrTex,hdrView,profiler});
    }

    if(gunVolumes&&gunEffects){
      gunEffects.resolveDepth(enc,mainPass.depthStencilAttachment.view,W,H);
      const effects=enc.beginRenderPass({colorAttachments:[{view:hdrView,loadOp:'load',storeOp:'store'}],timestampWrites:profiler.writes('Cannon smoke')});
      gunEffects.drawVolumes(effects);effects.end();
    }

    volumetricShafts?.encode(enc,{
      active:shaftsActive,
      width:W,height:H,depthView:mainPass.depthStencilAttachment.view,hdrView,
      timestampWrites:profiler.writes('Sun shafts'),
    });

    temporalAA.encode(enc,{
      hdrTex,
      viewProj,
      camPos:cam,
      fovY:cam.fovY,
      active:taaActive,
      vessels:hulls,
      tradeVessels:terrain?.tradeVessels?.getTargetVessels?.() ?? null,
      profiler,
    });

    let dofDialogue=false, dofFocusDist=2.6;
    if(folkCard?.open || (engagedNpc && geminiLive?.active)){
      const head=engagedNpcHeadWorld();
      if(head){
        const fL=Math.hypot(frameF[28],frameF[29],frameF[30])||1;
        const fx=frameF[28]/fL, fy=frameF[29]/fL, fz=frameF[30]/fL;
        const dx=head[0]-frameF[16], dy=head[1]-frameF[17], dz=head[2]-frameF[18];
        const zDepth=dx*fx+dy*fy+dz*fz;
        const euclid=Math.hypot(dx,dy,dz);
        const cosAngle=euclid>1e-4?(zDepth/euclid):0;
        if(zDepth>=0.7 && zDepth<=16.0 && euclid<=18.0 && cosAngle>=0.65){
          dofDialogue=true;
          dofFocusDist=zDepth;
        }
      }
    }
    opticalDoF.encode(enc,{
      hdrTex,
      spyglass:spyglassActive,
      dialogue:cameraMode==='ship'?false:dofDialogue,
      focusDist:cameraMode==='ship'?Math.max(4,shipOrbit.radius||18):dofFocusDist,
      dt:photoMode?.active?Math.max(dt,camDt):dt,
      underwater:activeMediumBand,
      profiler,
    });

    underwaterMedium?.encode(enc,activeMediumBand,activeMediumBand?profiler.writes('Underwater medium'):undefined);
    // When submerged, underwaterMedium writes attenuated HDR to mediumView while neuralPass reads air hdrView;
    // fade neural light to 0 underwater so air radiance/edges never leak into underwater composite, and damp
    // neural detail sharpening during heavy precipitation so rain streaks stay free of post-process halos.
    const submergedNeuralScale=activeMediumBand?Math.max(0,Math.min(1,(cam.y-(waterH+0.05))/0.5)):1;
    const neuralStrength=P.neuralLight*submergedNeuralScale;
    const runNeuralLight=useNeuralLight&&neuralStrength>0.001;
    let neuralEncoded=false;
    if(runNeuralLight){
      const rainDamp=Math.max(0,Math.min(1,weather?.intensity??0));
      neuralPass.update({viewProj,camX:cam.x,camY:cam.y,camZ:cam.z,strength:neuralStrength,detailGain:1.0-0.8*rainDamp});
      neuralEncoded=neuralPass.encode(enc,profiler.writes('Neural light pass'));
    }else if(neuralPass.active){
      neuralPass.update({viewProj,camX:cam.x,camY:cam.y,camZ:cam.z,strength:0,resetHistory:true});
    }
    bloomCameraMediumBand=activeMediumBand;
    const bloomActive = P.bloom > 0.001 && bloomPasses.length > 0;
    if (bloomActive) {
      encodeBloom(enc, bloomProfileWrites, activeMediumBand);
      bloomZeroCleared = false;
    } else if (!bloomZeroCleared && bloomPasses.length > 0) {
      const clearBloom = enc.beginRenderPass({
        colorAttachments: [{ view: bloomPasses[0].descriptor.colorAttachments[0].view, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }],
      });
      clearBloom.end();
      bloomZeroCleared = true;
    }

    compData[0] = frameF[68]; compData[1] = bloomActive ? P.bloom : 0; compData[2] = frameIndex % 64; compData[3] = spyglassActive ? 0.16 : 0.10;
    // Filmic AgX look calibration: crisp neutral-warm Mediterranean daylight, soft golden-hour glow,
    // and cool moonlit indigo balance at night (making warm amber local lanterns pop against night shadows).
    const sunElevSin = frameF[33];
    const goldenBell = Math.max(0, Math.min(1, (sunElevSin + 0.04) / 0.10)) * Math.max(0, Math.min(1, (0.28 - sunElevSin) / 0.16));
    const nightChill = Math.max(0, Math.min(1, (-0.01 - sunElevSin) / 0.10));
    const rodDesat = 1 - 0.42 * (astronomy.mode === 'astronomy' ? astronomy.state.starVisibility : 0);
    compData[4] = (1.07 + 0.03 * goldenBell) * rodDesat;
    compData[5] = 1.07 + 0.015 * goldenBell - 0.025 * nightChill;
    compData[6] = 0.006 * Math.max(0, Math.min(1, sunElevSin * 4)) + 0.028 * goldenBell - 0.016 * nightChill;
    compData[7] = 1 / Math.max(1, bloomLevels);
    photoMode?.applyCompositeGrading(compData);
    device.queue.writeBuffer(compUBO, 0, compData);
    let swapTex = null;
    try {
      swapTex = ctx.getCurrentTexture();
    } catch (err) {
      foamCur = prevFoamCur; skySun = prevSkySun; skyHaze = prevSkyHaze; skyHeight = prevSkyHeight;
      frameStages.end();
      return;
    }
    if (!swapTex || swapTex.width === 0 || swapTex.height === 0) {
      foamCur = prevFoamCur; skySun = prevSkySun; skyHaze = prevSkyHaze; skyHeight = prevSkyHeight;
      frameStages.end();
      return;
    }
    compPass.colorAttachments[0].view = swapTex.createView();
    compPass.timestampWrites=profiler.writes('Composite');
    const pc = enc.beginRenderPass(compPass);
    if(!(neuralEncoded&&neuralPass.drawComposite(pc,activeMediumBand))){
      pc.setPipeline(activeMediumBand?mediumCompPipe:compPipe);
      pc.setBindGroup(0, activeMediumBand?(bloomActive?bgCompUnderwater:bgCompUnderwaterNoBloom):(bloomActive?bgComp:bgCompNoBloom));
      pc.draw(3);
    }
    pc.end();

    for(const {probe:p} of vessels)if(p.requested)enc.copyBufferToBuffer(p.output,0,p.read,0,64);
    const doAudio=Boolean(interaction)&&sceneAudio.enabled&&sceneAudio.ready&&!document.hidden&&!audioPending&&boat.showProw&&boat.effects!==false&&(frameIndex&7)===0;
    const audioRevision=boat.revision,audioEpoch=hullContactProbe?.epoch??0,audioRequestedAt=performance.now(),audioSimTime=simTime;
    if(doAudio){enc.copyBufferToBuffer(interaction.contacts,0,audioRead,0,72*64);hullContactProbe?.copy(enc,frameIndex);}
    if(continuumCensus?.idle&&(!continuumCensus.latest||window.perfCapture||(frameIndex-lastCensusFrame)>=12)){
      lastCensusFrame=frameIndex;
      // People, their strand hair and their winter garments across every company, the garrison, the mate, the town and the decks of passing vessels.
      censusPeople.length=0;censusHair.length=0;censusGarments.length=0;censusSkeletons.length=0;censusShips.length=0;censusSources.length=0;
      for(let vi=0;vi<vessels.length;vi++)pushCensusPeopleDraws(vessels[vi].crew?.continuumDraws?.());
      pushCensusPeopleDraws(fortSoldiers?.continuumDraws?.());
      pushCensusPeopleDraws(mateSoldiers?.continuumDraws?.());
      pushCensusPeopleDraws(boardArmies?.continuumDraws?.());
      pushCensusPeopleDraws(townsfolk?.continuumDraws?.());
      pushCensusPeopleDraws(terrain?.tradeVessels?.peopleDraws?.());
      for(let hi=0;hi<hulls.length;hi++){
        const draws=hulls[hi].continuum.continuumDraws();
        for(let di=0;di<draws.length;di++)censusShips.push(draws[di]);
      }
      const terrainSrcs=terrain?.continuumSources?.();
      if(terrainSrcs)for(let i=0;i<terrainSrcs.length;i++)censusSources.push(terrainSrcs[i]);
      const propSrcs=props.continuumSources();
      for(let i=0;i<propSrcs.length;i++)censusSources.push(propSrcs[i]);
      if(censusPeople.length)censusSources.push(censusPeopleEntry);
      if(censusHair.length)censusSources.push(censusHairEntry);
      if(censusGarments.length)censusSources.push(censusGarmentsEntry);
      if(censusSkeletons.length)censusSources.push(censusSkeletonsEntry);
      if(censusShips.length)censusSources.push(censusShipsEntry);
      const dolphinDraws=dolphins.continuumDraws();
      if(dolphinDraws.length){censusDolphinsEntry.draws=dolphinDraws;censusSources.push(censusDolphinsEntry);}
      const marineDraws=marineLife.continuumDraws();
      if(marineDraws.length){censusMarineEntry.draws=marineDraws;censusSources.push(censusMarineEntry);}
      const seaIceDraws=seaIce.continuumDraws();
      if(seaIceDraws?.length){censusSeaIceEntry.draws=seaIceDraws;censusSources.push(censusSeaIceEntry);}
      // GPU-indirect ocean draws (shared exact buffer across visibility + color) + fixed non-scalable water/sky/post effects.
      const oceanActive=Boolean(terrain?coastalOcean:openOcean);
      if(oceanActive){
        const oceanDraws=OCEAN_DEPTH
          ?[
            {buffer:oceanIndirectBuf,offset:0,records:1,stride:5,bucket:'visibility',uses:1,isDemand:false},
            {buffer:oceanIndirectBuf,offset:0,records:1,stride:5,bucket:'color',uses:1,isDemand:false},
          ]
          :[{buffer:oceanIndirectBuf,offset:0,records:1,stride:5,bucket:'color',uses:1,isDemand:false}];
        censusSources.push({name:'ocean',draws:oceanDraws});
      }
      const censusDirect=censusAux.direct;
      censusDirect.length=0;
      let waterEffectsTris=shallowWater?.drawnTriangles??0;
      if(drawProw){
        for(let vi=0;vi<vessels.length;vi++){
          const v=vessels[vi];
          if(!v.bakedWreck&&!v.dormantEncounter&&v.boat.showProw&&v.interaction?.drawnTriangles)waterEffectsTris+=v.interaction.drawnTriangles;
        }
      }
      if(waterEffectsTris>0)censusDirect.push({family:'water effects',bucket:'color',triangles:waterEffectsTris,fixed:true});
      let postTris=3; // sky + clouds + composite
      if(screenLightActive)postTris+=1;
      if(localLightsActive)postTris+=1;
      if(bloomActive)postTris+=bloomPasses.length;
      if(activeMediumBand)postTris+=1;
      if(neuralEncoded)postTris+=2;
      censusDirect.push({family:'sky & post',bucket:'color',triangles:postTris,fixed:true});
      censusAux.frameId=frameIndex;
      censusAux.gpuMs=profiler.totalMs;
      censusAux.oceanNodes=oceanNodesReported();
      continuumCensus.encode(enc,censusSources,censusAux);
    }
    const doTs=profiler.resolve(enc);
    let readBuf = null;
    if (shotName && shotIdx < shotSeq && frameIndex >= shotFrames + shotIdx) {
      shooting = true;
      const bpr = Math.ceil(W * 4 / 256) * 256;
      readBuf = device.createBuffer({ size: bpr * H, usage: GU.MAP_READ | GU.COPY_DST });
      enc.copyTextureToBuffer({ texture: swapTex }, { buffer: readBuf, bytesPerRow: bpr }, [W, H]);
    }
    let photoSnapReq = null, photoSnapBuf = null, photoSnapTex = null, photoSnapBpr = 0, photoSnapW = 0, photoSnapH = 0;
    if (photoSnapPending && !readBuf) {
      photoSnapReq = photoSnapPending;
      photoSnapPending = null;
      photoSnapW = W; photoSnapH = H;
      photoSnapBpr = Math.ceil(W * 4 / 256) * 256;
      photoSnapBuf = device.createBuffer({ size: photoSnapBpr * H, usage: GU.MAP_READ | GU.COPY_DST });
      // Render composite into a one-shot COPY_SRC texture so normal swapchain frames keep direct scanout/compression.
      photoSnapTex = device.createTexture({ label: 'photo snap offscreen', size: [W, H], format: swapFormat, usage: TU.RENDER_ATTACHMENT | TU.COPY_SRC });
      const snapPass = enc.beginRenderPass({
        label: 'Photo snap composite',
        colorAttachments: [{ view: photoSnapTex.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
      });
      if (!(neuralEncoded && neuralPass.drawComposite(snapPass, activeMediumBand))) {
        snapPass.setPipeline(activeMediumBand ? mediumCompPipe : compPipe);
        snapPass.setBindGroup(0, activeMediumBand ? (bloomActive ? bgCompUnderwater : bgCompUnderwaterNoBloom) : (bloomActive ? bgComp : bgCompNoBloom));
        snapPass.draw(3);
      }
      snapPass.end();
      enc.copyTextureToBuffer({ texture: photoSnapTex }, { buffer: photoSnapBuf, bytesPerRow: photoSnapBpr }, [W, H]);
    }
    musculoRuntime?.encodeTelemetryCopy(enc);
    submitList[0] = enc.finish();
    device.queue.submit(submitList);
    musculoRuntime?.flushTelemetryReadback();
    if (photoSnapBuf && photoSnapReq) {
      const req = photoSnapReq, buf = photoSnapBuf, tex = photoSnapTex, bpr = photoSnapBpr, sw = photoSnapW, sh = photoSnapH;
      buf.mapAsync(GPUMapMode.READ).then(async () => {
        try {
          const src = new Uint8Array(buf.getMappedRange());
          const bgra = swapFormat === 'bgra8unorm';
          let y0 = 0, outH = sh;
          if (req.letterbox && sw / sh < 2.38) {
            outH = Math.max(2, Math.round(sw / 2.39));
            y0 = Math.floor((sh - outH) * 0.5);
          }
          const img = new ImageData(sw, outH);
          const dst = img.data;
          for (let y = 0; y < outH; y++) {
            const sy = y + y0;
            for (let x = 0; x < sw; x++) {
              const s = sy * bpr + x * 4, d = (y * sw + x) * 4;
              dst[d] = src[s + (bgra ? 2 : 0)];
              dst[d + 1] = src[s + 1];
              dst[d + 2] = src[s + (bgra ? 0 : 2)];
              dst[d + 3] = 255;
            }
          }
          const oc = new OffscreenCanvas(sw, outH);
          oc.getContext('2d').putImageData(img, 0, 0);
          const blob = await oc.convertToBlob({ type: 'image/png' });
          req.resolve({ blob, width: sw, height: outH });
        } catch (err) {
          req.resolve({ blob: null, width: 0, height: 0, error: err });
        } finally {
          if (buf.mapState === 'mapped') buf.unmap();
          buf.destroy();
          tex?.destroy();
        }
      }, () => { try { buf.destroy(); tex?.destroy(); } catch {} req.resolve({ blob: null, width: 0, height: 0 }); });
    }
    continuumCensus?.afterSubmit();
    if (ranSpectrum) needSpectrum = false;
    foamFirst = false;
    if (ranEnvFull) envFull = false;
    firstFrameRendered = true;
    bloomFrameReady = true;
    for(const v of vessels)v.rowingWater?.readback();
    if(!oceanStartupFirstFrameSubmitted){
      oceanStartupFirstFrameSubmitted=true;
      // Setup uploads submit earlier too. Only this submission contains the
      // first canvas composite, and its completion must precede revealing it.
      device.queue.onSubmittedWorkDone().then(()=>{
        if(!firstGpuError&&!oceanStartupDeviceLost){
          window.oceanSceneryReady=Promise.all([shoreFolkReadyPromise,terrain?.sceneryReady??Promise.resolve()]).then(()=>true);
          window.oceanStartup?.ready();wakeBoard();
          if(isWebKit)requestAnimationFrame(()=>requestAnimationFrame(()=>scheduleWebKitDeferredWaves()));
        }
      },error=>window.oceanStartup?.fail(error));
    }
    gunSea?.read(contact=>{
      if(terrain&&contact?.position){
        const landY=terrain.height(contact.position[0],contact.position[2]);
        if(landY>(contact.surfacePosition?.[1]??0)+0.05)return;
      }
      shipGuns.impact(contact);
    });
    gunportSafety?.read();
    if(doAudio){
      audioPending=true;
      const bottomEvents=[],bottomReady=hullContactProbe?hullContactProbe.read(event=>bottomEvents.push(event)):false;
      audioRead.mapAsync(GPUMapMode.READ).then(async()=>{
        try{
          // Resolve true underside returns before selecting a waterline accent.
          // Neither RAF nor the GPU waits for these two small asynchronous maps.
          await bottomReady;
          if(audioRevision!==boat.revision||(hullContactProbe&&audioEpoch!==hullContactProbe.epoch)||!sceneAudio.enabled||document.hidden||performance.now()-audioRequestedAt>350)return;
          const event=impactDetector.sample(new Float32Array(audioRead.getMappedRange()),audioRevision,{now:audioSimTime});
          sceneAudio.hullContact(impactDetector.contact);
          for(const bottom of bottomEvents){const fresh=hullContactProbe?.refreshEvent(bottom);if(fresh)sceneAudio.hullUnderside(fresh);}
          sceneAudio.impact(event);
        }finally{if(audioRead.mapState==='mapped')audioRead.unmap();audioPending=false;}
      }).catch(()=>{audioPending=false;});
    }
    for(const v of vessels){const p=v.probe;if(p.requested){p.pending=true;p.read.mapAsync(GPUMapMode.READ).then(()=>{
      const heights = (p.heightsScratch ??= new Float32Array(16));
      let mappedOk = false;
      try {
        heights.set(new Float32Array(p.read.getMappedRange(0,64)));
        mappedOk = true;
      } finally {
        if (p.read.mapState === 'mapped') p.read.unmap();
        p.pending = false;
      }
      if (!mappedOk) return;
      for (let i = 0; i < 16; i++) {
        const val = heights[i];
        if (!Number.isFinite(val) || Math.abs(val) >= 1e4) return;
      }
      // coastalProbePipe already evaluates coastalWaveState (breakwater shelter, shoaling & surf) on the GPU;
      // only fall back to CPU terrain.waveShelter if coastalProbeGroup is unavailable.
      if (!coastalProbeGroup && terrain?.waveShelter) {
        const swellRad = P.swellDir * D2R;
        const bx = v.boat.x, bz = v.boat.z;
        if (
          p._shelterTerrain !== terrain ||
          !Number.isFinite(p._shelterVal) ||
          (bx - p._shelterX) * (bx - p._shelterX) + (bz - p._shelterZ) * (bz - p._shelterZ) >= 16 ||
          Math.abs(swellRad - p._shelterDir) > 0.02
        ) {
          p._shelterVal = terrain.waveShelter(bx, bz, swellRad);
          p._shelterX = bx;
          p._shelterZ = bz;
          p._shelterDir = swellRad;
          p._shelterTerrain = terrain;
        }
        const shelter = p._shelterVal;
        if(shelter<0.999&&Number.isFinite(shelter)){
          for(let i=0;i<12;i++)heights[i]*=shelter;
        }
      }
      if(v.id==='player')waterH=heights[9];
      acceptVesselProbe(v.boat,p.state,heights,p.time,p.revision,p.length,p.beam);
    },()=>{p.pending=false;});}}
    if (doTs) profiler.read();
    if (readBuf) saveShot(readBuf, Math.ceil(W * 4 / 256) * 256);
    syncBrowserUrlState(now);
    frameStages.mark('GPU commands');
    debugCamPosScratch[0]=cam.x;debugCamPosScratch[1]=cam.y;debugCamPosScratch[2]=cam.z;
    worldDebugUI.update({
      dt:elapsed,
      frameMs:elapsed*1000,
      viewProj:frameF,
      camPos:debugCamPosScratch,
      boardDay:caravanPlan.lastDay,
      daysPerSecond:caravanPlan.rate,
      screenWidth:canvas.clientWidth,
      screenHeight:canvas.clientHeight,
    });
    frameStages.mark('UI');frameStages.end();
    frameWorkMs=performance.now()-cpuFrameStart;
  }

  async function saveShot(buf, bpr) {
    await buf.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buf.getMappedRange());
    const img = new ImageData(W, H);
    const bgra = swapFormat === 'bgra8unorm';
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const s = y * bpr + x * 4, d = (y * W + x) * 4;
        img.data[d] = src[s + (bgra ? 2 : 0)];
        img.data[d + 1] = src[s + 1];
        img.data[d + 2] = src[s + (bgra ? 0 : 2)];
        img.data[d + 3] = 255;
      }
    }
    buf.unmap();
    buf.destroy();
    const oc = new OffscreenCanvas(W, H);
    oc.getContext('2d').putImageData(img, 0, 0);
    const blob = await oc.convertToBlob({ type: 'image/png' });
    const nm = shotSeq > 1 ? shotName.replace('.png', `_${shotIdx}.png`) : shotName;
    await fetch('/__shot?name=' + encodeURIComponent(nm), { method: 'POST', body: blob });
    if(qs.get('profile')==='1'||!performancePanel.hidden){
      await profiler.settled();performanceSummary.textContent=profileSummary;profilePanel.textContent=profiler.text();
      await fetch('/__shot?name='+encodeURIComponent(nm.replace(/\.png$/i,'')+'.json'),{method:'POST',body:JSON.stringify({width:W,height:H,frame:frameIndex,oceanDepth:OCEAN_DEPTH,resolution:{mode:resolution.mode,scale:resolution.scale,targetFPS:resolution.targetFPS},polygons:{mode:polygons.mode,scale:polygons.scale,pixelError:polygons.pixelError,targetFPS:polygons.targetFPS},parameters:P,boat:{targetKnots:boat.speed,speedKnots:boatForwardSpeed(boat)/KNOT_TO_MPS,acceleration:boat.surgeAcceleration,massKg:boat.hydrodynamics?.mass},profile:profiler.snapshot()},null,2)});
    }
    log('shot saved ' + nm + ' gpu ' + profiler.totalMs.toFixed(2) + 'ms nodes ' + oceanNodesReported());
    shotIdx++;
    shooting = false;
    if (shotIdx < shotSeq) { requestAnimationFrame(frame); return; }
    if (shotSeq > 1) await fetch('/__shot?name=' + encodeURIComponent(shotName), { method: 'POST', body: blob });
    document.title = 'SHOT DONE';
    if (qs.get('keep') === '1') requestAnimationFrame(frame);
  }

  resize();
  updateResolutionStatus();
  updatePolygonStatus();
  addEventListener('resize', resize);
  if(qs.get('hud')==='0'||qs.get('clean')==='1')photoMode.setCleanMode(true);
  if(qs.get('skeleton'))window.oceanSkeletonMode?.set(qs.get('skeleton'));
  if(qs.get('photo')==='1')photoMode.enter();
  window.oceanStartup?.stage('first-frame','Rendering the first view…');
  requestAnimationFrame(frame);
}

main().catch((e) => {
  log('init failed: ' + (e && e.stack || e));window.oceanStartup?.fail(e);
  const oceanStartupErrorPanel=document.getElementById('err');oceanStartupErrorPanel.style.display='block';oceanStartupErrorPanel.textContent=e?.message||String(e);
});
