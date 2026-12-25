import { footingUnder, restingHeightUnder } from './building-fracture.js';
import { CIRCUIT_PREFAB_IDS, WORK_GUNNER_BACK_M, WORK_GUNNER_BESIDE_M, deckCenterPoint, deckClampPoint, deckContainsPoint, deckFromLocal, depthInOutline, insetOutline, nearestWorkDeck, portPostBuildings, portWorkBuildings, traceWalls, workDeckAt, workPieceUnder } from './fort-plan.js';
import { DRESS_MASK_SCALE, DRESS_PIECES, indigenousDress } from './indigenous-dress.js';
import { gltfTRS, readGLB, gltfAccessor } from './gltf.js';
import { hullDeck, vesselDeck, HULL_VERTICAL_SCALE, modelDeck, modelHullDeck, modelDeckWidth, vesselHull, vesselVerticalScale } from './hull.js';
import { SAIL_KEYS, sailingState } from './sailing.js';
import { requestYardTransfer } from './lateen.js';
import { assignCrewWork, stepCrewWork, updateCrewGunneryAttendance, updateCrewRowingAttendance, hasExtendedCrewModel, crewSeatedPose, crewDeckHeight, crewHelmStand } from './crew-work.js';
import { poseCrewWork, crewAfloatSeconds } from './crew-pose.js';
import { stepCrewPhysicsState, applyCrewRealism } from './crew-physics.js';
import { applyCrewWounds, clearCrewWounds, recordCrewWound } from './crew-wounds.js';
import { crewClearsRail, crewOpenEdgeInset, crewFeetAwash, sendCrewOverboard, stepCrewOverboard, stepGaleKnockdowns, clearCrewOverboard } from './crew-overboard.js';
import { crewLoseHandsAloft, stepCrewAloftFall } from './crew-aloft.js';
import { createGunneryTools, requestGunneryToolPrograms, GUNNERY_TOOL_ARROWS } from './gunnery-tools.js';
import { requestOnce } from './gpu-program-cache.js';
import { CREW_POSE_BLEND } from './wgsl/crew.js';
import { NINA_DESIGN } from './models/nina.js';
import { VICTORY_DESIGN } from './models/victory.js';
import { requirePlayableShipModel } from './ship-models.js';
import {ADDITIONAL_DESIGNS,additionalStairFlights} from './models/additional.js';
import {ROWING_DESIGNS} from './models/rowing.js';
import {proceduralDesign} from './models/procedural.js';
import { crewDeckHazard, crewMotionPolicy, crewTurnTowards, crewAdvanceWalk } from './crew-motion.js';
import { crewNavigationStation, crewNavigationRoute, crewRoutineSegmentClear } from './crew-navigation.js';
import { crewTrafficStep, crewTrafficAfterStep, crewTrafficCameraAnchor, CREW_CAMERA_HARD_M, CREW_CAMERA_KEEP_OUT_M, CREW_CAMERA_CONE_FWD_M, CREW_CAMERA_CONE_LAT_M } from './crew-traffic.js';
import { crewDeckField, crewDeckRoom } from './crew-deck.js';
import { crewCompanyDistance, crewPoseInterval, fortPoseStride, crewApparentDistance, crewLensZoom, crewClipOnly, crewBakedPose, crewPoseDue, crewPoseSolved, fortPoseDue } from './crew-pose-cadence.js';
import { createCrewClipPipeline, createCrewClipBatch, createCrewTurnPipeline, createCrewTurnBatch } from './crew-clip-pose.js';
import { createCrewSolver, createCrewSolveBatch, createCrewArrowPipeline, createCrewArrowBatch, resolveCrewWoundsOnSkeleton } from './crew-solve.js';
import { crewComponentMaskForActor, packCrewFaceW } from './crew-components.js';
import { CREW_JOINT_COUNT, CREW_SLOT } from './crew-skeleton.js';
import { CREW_CONTINUUM_AGE_SHIFT, CREW_CONTINUUM_IDENTITY_SHIFT, CREW_CONTINUUM_ORDER_IMPORTANT, createCrewContinuumBatch, loadCrewContinuumBodies, requestCrewContinuumPipelines } from './crew-continuum-draw.js';
import { CREW_CONTINUUM_BODIES } from './crew-continuum.js';
import { HUMAN_GENOME_WORDS, HUMAN_LOCUS_INDEX, expressHumanPhenotype, packHumanGenome, sampleFounderHumanGenome } from './human-genome.js';
import { CAPTAIN_DEFAULT_EPOCH_MS, PLAYER_CAPTAIN_FACE_IDENTITY, ageFromBirthDate, applyCaptainProfileToActor, birthDateForAge } from './captain-profile.js';
import { computeShipInertialAcceleration, WORLD_GRAVITY_MPS2 } from './world-physics-core.js';
import { createDeckTorqueSamplers } from './biped-torque-controller.js';
import { createMusculoController, resetMusculoController, stepMusculoController, releaseMusculoController, getGlobalMusculoRuntime, setMusculoBio } from './human-musculo-controller.js';
import { bipedPelvisHeading } from './biped-torque-policy.js';
import { VICTORY_MASTS } from './models/victory.js';
import { PROCEDURAL_DESIGNS } from './models/procedural.js';
import { RIG_MASTS } from './rigging.js';

// Authored, disjoint stations keep a full company clear of stairs and masts.
// Policies choose intent. The executor alone changes position and animation.
const CREW_IDENTITIES = [
  {id:'ines',name:'Inês',sex:'female',role:'Captain'},
  {id:'tomas',name:'Tomás',sex:'male',role:'Mate'},
  {id:'beatriz',name:'Beatriz',sex:'female',role:'Boatswain'},
  {id:'duarte',name:'Duarte',sex:'male',role:'Foremast hand'},
  {id:'joao',name:'João',sex:'male',role:'Mainmast hand'},
  {id:'catarina',name:'Catarina',sex:'female',role:'Mainmast hand'},
  {id:'leonor',name:'Leonor',sex:'female',role:'Sailmaker'},
  {id:'rui',name:'Rui',sex:'male',role:'Carpenter'},
  {id:'maria',name:'Maria',sex:'female',role:'Lookout'},
  {id:'afonso',name:'Afonso',sex:'male',role:'Foredeck hand'},
  {id:'isabel',name:'Isabel',sex:'female',role:'Mizzen hand'},
  {id:'pedro',name:'Pedro',sex:'male',role:'Helmsman'},
];
// Identity and costume are reusable; home stations belong to the ship layout.
export const CREW_ROSTER = CREW_IDENTITIES.map(person=>({...person,...NINA_DESIGN.crewStations[person.id]}));
export const CAPTAIN_ORDERS = [
  {id:'full',label:'Make full sail',detail:'Set all canvas. Speed follows the wind.',sails:[1,1,1]},
  {id:'reduced',label:'Reduce sail',detail:'Bring each sail group to half canvas.',sails:[.5,.5,.5]},
  {id:'furl',label:'Furl all sails',detail:'Take in the canvas and coast.',sails:[0,0,0]},
  {id:'weather',label:'Prepare for heavy weather',detail:'Shorten sail and secure the main hatch.',sails:[.2,.2,0]},
  {id:'watch',label:'Resume sea watch',detail:'Return to routine duties; retain the current sail setting.'},
  {id:'transfer',label:'Transfer yards',detail:'Move yards to leeward for this leg. Gathers canvas; takes about a minute.'},
];
const CREW_SHIRTS=[[.55,.47,.31],[.23,.31,.36],[.38,.15,.10],[.30,.32,.18],[.48,.36,.22],[.38,.38,.35]];
// Pirate / Sea-Rover brown and black attire (soot black, dark espresso leather, saddle brown, charcoal black, umber, walnut brown).
export const PIRATE_SHIRTS=Object.freeze([
  [.045,.042,.040],
  [.19,.11,.058],
  [.075,.070,.068],
  [.27,.15,.078],
  [.055,.052,.050],
  [.23,.13,.068],
]);
export const PIRATE_TROUSERS=Object.freeze([
  [.038,.036,.035],
  [.13,.078,.044],
  [.062,.058,.055],
  [.17,.10,.056],
]);
// Native American / Indigenous attire palettes (smoked buckskin tan, annatto/bija red-ochre,
// unbleached woven cotton, cedar-bark russet, wampum indigo-slate, soft deerskin buff).
export const INDIGENOUS_SHIRTS=Object.freeze([
  [.46,.32,.18],
  [.48,.14,.08],
  [.62,.54,.42],
  [.36,.20,.11],
  [.16,.24,.32],
  [.52,.39,.24],
]);
export const INDIGENOUS_TROUSERS=Object.freeze([
  [.24,.15,.09],
  [.18,.16,.14],
  [.34,.14,.09],
  [.28,.19,.11],
]);
export const INDIGENOUS_APPEARANCES=Object.freeze([
  {skin:[168,104,68], hair:[18,14,12], face:[1.04,1.02,.004,.94]},
  {skin:[156,94,60],  hair:[15,12,11], face:[1.05,1.01,.003,.92]},
  {skin:[178,114,76], hair:[20,16,14], face:[1.03,1.00,.005,.95]},
  {skin:[145,86,54],  hair:[16,13,12], face:[1.06,1.03,.002,.91]},
  {skin:[184,122,82], hair:[22,17,14], face:[1.02,.99,.004,.96]},
  {skin:[162,98,64],  hair:[19,15,13], face:[1.04,1.01,.003,.93]},
]);
const INDIGENOUS_NAMES=Object.freeze({
  female:['Anacaona','Higuanamá','Atabey','Guanina','Wawaloam','Awashonks','Weetamoo','Jacaranda','Bartira','Paraguaçu','Cacicazgo','Nita'],
  male:['Agüeybaná','Hatuey','Caonabo','Guarionex','Caguax','Samoset','Tisquantum','Madockawando','Passaconaway','Massasoit','Cunhambebe','Arariboia'],
});
// Old Kingdom Ancient Egyptian (2550 BCE) Nile crew & townsfolk heritage, white/flax linen schenti & kalasiris palettes,
// and authentic clean-shaven / cropped / bobbed grooming masks.
export const ANCIENT_EGYPT_SHIRTS=Object.freeze([
  [.84,.81,.74],
  [.80,.76,.67],
  [.76,.71,.60],
  [.87,.84,.78],
  [.73,.67,.56],
  [.82,.78,.70],
]);
export const ANCIENT_EGYPT_KILTS=Object.freeze([
  [.85,.82,.75],
  [.81,.77,.68],
  [.77,.72,.61],
  [.88,.85,.79],
  [.74,.68,.57],
  [.83,.79,.71],
]);
export const ANCIENT_EGYPT_APPEARANCES=Object.freeze([
  {skin:[176,118,82], hair:[14,12,11], face:[1.02,1.00,.003,.98]},
  {skin:[162,106,72], hair:[12,11,10], face:[1.03,1.01,.004,.97]},
  {skin:[186,128,90], hair:[15,13,12], face:[1.01,1.00,.002,.99]},
  {skin:[144,92,62],  hair:[12,11,10], face:[1.04,1.01,.003,.96]},
  {skin:[112,70,48],  hair:[12,11,10], face:[1.05,1.02,.002,.96]},
  {skin:[168,112,78], hair:[14,12,11], face:[1.02,1.01,.003,.98]},
]);
const ANCIENT_EGYPT_NAMES=Object.freeze({
  male:['Khaefra','Hemiunu','Ptahhotep','Merer','Djedi','Sneferu','Ankhhaf','Khufukhaf','Nefermaat','Rahotep','Ti','Idu','Khafra-ankh','Kagemni','Khentika','Weni','Harkhuf','Senedjem','Imhotep','Djoser','Menkaure','Meryra','Niankhkhnum','Khnumhotep'],
  female:['Hetepheres','Meritites','Khamerernebty','Nofret','Henutsen','Khentkaus','Nebet','Peseshet','Merit','Baket','Iput','Neferhetepes','Rekhetre','Meresankh','Seshseshet','Khenut','Nebt','Ankhesenpepi'],
});
// Packs a crew-continuum hair & beard mask for Old Kingdom Ancient Egyptians:
//   - Men: always clean-shaven (explicitBeard bit 256, beardCode = 0), wearing cropped dark curls (hairCode 2),
//     cleanly shaven Nile priest/oarsman scalp (hairCode 5), or straight shoulder-length Egyptian bob (hairCode 4).
//   - Women: sleek jet-black straight Egyptian locks (hairCode 4), braided crown (hairCode 3), or nape bun (hairCode 1).
export function egyptianGroomCompMask(sex, index = 0) {
  const female = sex === 'female';
  const r = Math.abs((Math.imul((index | 0) + 1, 0x9e3779b1) ^ 0x45d9f3b) >>> 0) % 100;
  if (female) {
    const hairCode = r < 58 ? 4 : r < 86 ? 3 : 1;
    return hairCode & 7;
  }
  const hairCode = r < 48 ? 2 : r < 80 ? 5 : 4;
  return (hairCode & 7) | 256;
}
export function isPirateVessel(boat){
  if(!boat)return false;
  if(boat.isPirate===true)return true;
  if(boat.colors==='jolly-roger'||boat.colors==='blood-flag')return true;
  if(boat.battleColors==='jolly-roger'||boat.battleColors==='blood-flag')return true;
  if(boat.faction==='enemy'&&!boat.captured)return true;
  return false;
}
// Every hull is drawn twelve design units long, so no deck reaches past this along her length.
const CREW_DECK_END_Z=5.9;
function releaseDeckhandMusculo(s){
  if(!s)return;
  if(s.torqueCtrl?.isMusculo){releaseMusculoController(s.torqueCtrl);s.torqueCtrl=null;}
  if(s._savedTorqueCtrl?.isMusculo){releaseMusculoController(s._savedTorqueCtrl);s._savedTorqueCtrl=null;}
}
function releaseCompanyMusculo(company){
  if(!company?.crew)return;
  for(const s of company.crew)if(!isCaptainActor(s))releaseDeckhandMusculo(s);
}
// Every actor back on their feet at their post, for a new ship in a pooled hull.
export function reviveCompany(company){
  if(!company?.crew)return;
  releaseCompanyMusculo(company);
  for(const s of company.crew){
    s.casualtyState='able';s.wounded=null;s.health=1;s.strength=1;s.woundSeverity=0;s.scorchAmount=0;s.knockdownTimer=0;
    s.job=null;s.aloftFall=null;s.seatedPose=null;s.climbPitch=0;s.navigationPath=null;s.navigationKey=null;s.phys=undefined;
    clearCrewWounds(s);
    clearCrewOverboard(s);
    // A man who went over the side, fell from aloft or was thrown along the deck is put back at his post.
    const post=s.homePost;
    if(post){
      s.x=post.x;s.z=post.z;s.route=[...post.route];s.target=post.target;s.patrolX=post.patrolX;s.yaw=post.yaw;
      s.navigationCursor=0;s.patrolClearPath=null;s.trafficLane=null;s.knockbackVx=0;s.knockbackVz=0;s.knockbackVy=0;s.walk=0;
      if(s.ragdoll)s.ragdoll.active=false;
      const model=requirePlayableShipModel(company.modelId),stationBoat={modelId:model.id,model,length:model.runtime.length,beam:model.runtime.beam};
      const y=crewDeckHeight(stationBoat,s.z,s.x);s.navigationY=y;s._cachedDeckY=y;
      if(s.position){s.position[0]=s.x*stationBoat.beam/3.6;s.position[1]=y*vesselVerticalScale(stationBoat)+.028;s.position[2]=s.z*stationBoat.length/12;}
    }
  }
  company.gunneryActive=false;company.pending=false;company.morale=1;
  company.gunAbstractCrew?.clear();company.gunRouteFailSince?.clear();company.revision=(company.revision??0)+1;
}

export function applyPirateCrewAttire(company,pirate=true){
  if(!company?.crew)return company;
  company.pirateAttire=Boolean(pirate);
  for(let i=0;i<company.crew.length;i++){
    const s=company.crew[i];
    if(pirate){
      s.shirt=PIRATE_SHIRTS[i%PIRATE_SHIRTS.length];
      s.trousers=PIRATE_TROUSERS[i%PIRATE_TROUSERS.length];
      s.attireTheme='pirate-brown-black';
    }else{
      s.shirt=CREW_SHIRTS[i%6];
      s.trousers=i%3?[.095,.12,.15]:[.16,.10,.065];
      s.attireTheme='standard';
    }
    if(!s.indigenous){
      const fullComp=crewComponentMaskForActor(s,i,{pirate});
      const isCap=isCaptainActor(s);
      const {dress,compMask}=reconcileColonialGroomAndComp(
        colonialGroomMask(s.sex,i,{isCaptain:isCap}),
        fullComp,
        s.sex,
        {isCaptain:isCap,explicitBald:!pirate&&!s.soul&&(s.id==='duarte'||s.id==='afonso'),seed:i},
      );
      s.compMask=compMask;
      s.dress=dress;
    }
  }
  return company;
}
// Individual art direction, independent of role and policy. Colours are sRGB bytes;
// face = head width, jaw width, nose projection (metres), eye opening.
// The stylized company intentionally includes Black, white and East Asian
// appearances, including two redheads; it is not a historical demographic claim.
const CREW_APPEARANCES={
  ines:    {skin:[94,58,40],  hair:[22,17,15], face:[1.04,1.02,-.002,.96]},
  tomas:   {skin:[227,180,151],hair:[67,43,29], face:[.97,1.03,.003,1.02]},
  beatriz: {skin:[218,166,120],hair:[22,20,19], face:[1.06,.96,-.010,.80]},
  duarte:  {skin:[56,34,24],  hair:[16,14,13], face:[1.05,1.04,-.003,1.00]},
  joao:    {skin:[185,133,94],hair:[29,24,21], face:[1.07,.98,-.012,.78]},
  catarina:{skin:[237,191,163],hair:[164,70,26],face:[.99,.95,.002,1.02]},
  leonor:  {skin:[72,44,31],  hair:[20,16,14], face:[1.02,.97,-.004,.94]},
  rui:     {skin:[220,166,132],hair:[143,54,20],face:[1.02,1.03,.005,.98]},
  maria:   {skin:[230,181,137],hair:[39,29,24],face:[1.04,.98,-.008,.84]},
  afonso:  {skin:[153,96,64], hair:[30,23,18], face:[1.03,1.01,-.001,.96]},
  isabel:  {skin:[213,158,129],hair:[186,148,81],face:[.96,.98,.001,1.00]},
  pedro:   {skin:[205,153,111],hair:[24,22,21],face:[1.06,1.00,-.009,.82]},
};
const crewLinearColour=rgb=>rgb.map(byte=>{const v=byte/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});
export const CREW_ACTOR_FLOATS=36;
const crewAdditionalNames={
  female:['Inês','Beatriz','Catarina','Leonor','Maria','Isabel','Ama','Lin','Freydís','Lucía','Runa','Mei','Amina','Elena','Nia','Astrid','Clara','Sofia','Teresa','Margarida','Guiomar','Constança','Violante','Branca','Harriet','Charlotte','Eleanor','Frances','Hannah','Abigail','Matilda','Susannah','Lydia','Phoebe','Rosamund','Dorothea','Cordelia','Georgiana','Lavinia','Penelope'],
  male:['Tomás','Duarte','João','Rui','Afonso','Pedro','Kofi','Li','Eirik','Mateo','Soren','Jin','Kwame','Diego','Tariq','Leif','Gonçalo','Fernão','Vasco','Diogo','Nuno','Álvaro','Cristóvão','Bartolomeu','William','Jack','Samuel','Edward','Henry','George','Richard','Robert','Charles','Arthur','Benjamin','Nathaniel','Horatio','Cuthbert','Barnaby','Tobias'],
};
function crewStationIdentity(key,index){
  const named=CREW_IDENTITIES.find(s=>s.id===key);if(named)return {...named,identityId:named.id};
  const sex=index%2?'male':'female',n=Math.floor(index/2),pool=CREW_IDENTITIES.filter(s=>s.sex===sex),identity=pool[n%pool.length];
  return {...identity,id:key,identityId:identity.id,name:crewAdditionalNames[sex][n%crewAdditionalNames[sex].length]};
}
export function createCompany(policy=deckhandDecision,modelId='nina',options={}) {
  const model=requirePlayableShipModel(modelId);
  // Twelve rendered workers are a representative watch on larger ships unless
  // fullWatch is enabled (default in WebGPU createCrew), which populates a
  // vessel's full weather-deck and gun-deck watch stations across all ships.
  const extended=hasExtendedCrewModel(model.id);
  const baseStations=extended?Object.entries(model.crewStations):CREW_ROSTER.map(identity=>[identity.id,model.crewStations[identity.id]]);
  const extraStations=(options?.fullWatch&&model.supplementalCrewStations)
    ?Object.entries(model.supplementalCrewStations):[];
  const stations=[...baseStations,...extraStations];
  const activeControls=extended?['fore','main','mizzen'].map((name,index)=>model.rig.sails.some(s=>s.controlGroup===name)?index:-1).filter(i=>i>=0):[0,1,2];
  const stationBoat={modelId:model.id,model,length:model.runtime.length,beam:model.runtime.beam};
  const manifestCrew=model.id==='victory'?820:extended?proceduralDesign(model.id).loading.crew:(ADDITIONAL_DESIGNS[model.id]?.loading?.crew??12);
  const initialPirate=Boolean(options?.pirate||isPirateVessel(options?.boat));
  const crewCulture=options?.crewCulture??null;
  const initialEgyptian=crewCulture==='ancient-egypt';
  const initialIndigenous=Boolean(!initialEgyptian&&(options?.indigenous||model.id==='taino-canoe'));
  return {modelId:model.id,activeControls,representativeWatch:options?.fullWatch?false:stations.length<manifestCrew,order:'watch',revision:0,pending:false,pirateAttire:initialPirate,indigenousAttire:initialIndigenous,crewCulture,crew:stations.map(([key,station],i)=>{
    const identity=(extended||i>=CREW_ROSTER.length)?crewStationIdentity(key,i):CREW_ROSTER[i],person={...identity,...station,stationKey:key};
    if(initialEgyptian){
      // Old Kingdom Nile rowing benches were manned primarily by bare-chested male oarsmen in pleated white linen schenti,
      // while officers/passengers/sailing hands include both Egyptian men and women in pleated white linen kalasiris.
      if(Object.hasOwn(ROWING_DESIGNS,model.id)&&person.stationId){
        person.sex='male';
      }
      const sexPool=ANCIENT_EGYPT_NAMES[person.sex]??ANCIENT_EGYPT_NAMES.male;
      person.name=sexPool[i%sexPool.length];
    }else if(initialIndigenous){
      const sexPool=INDIGENOUS_NAMES[person.sex]??INDIGENOUS_NAMES.male;
      person.name=sexPool[i%sexPool.length];
    }
    person.route??=[person.z,person.z];person.roles??=[person.role.toLowerCase()];
    if(extended&&Object.hasOwn(ROWING_DESIGNS,model.id)&&person.role==='Passenger'&&!stations.slice(0,i).some(([,p])=>p.role==='Passenger')){person.role='Captain';person.roles=['captain'];}
    // Keep short routine rounds on their current deck. Longer work trips use
    // the model's stair paths, including the exact ramp elevations.
    if(ADDITIONAL_DESIGNS[model.id]&&person.route[0]!==person.route[1]){
      const flights=additionalStairFlights(model.id),end=person.route[1],direction=Math.sign(end-person.z);
      const obstacle=flights.filter(f=>f.side===(Math.sign(person.x)||1)&&(direction>0?f.z0>person.z&&f.z0<=end:f.z1<person.z&&f.z1>=end)).sort((a,b)=>direction*(a.z0-b.z0))[0];
      if(obstacle)person.route=[person.z,direction>0?Math.max(person.z,obstacle.z0-.08):Math.min(person.z,obstacle.z1+.08)];
    }
    // Resolve a clear post before the first visible pose. Never project an
    // existing actor to a new location when a gun moves or an order changes.
    if(person.role!=='Helmsman'){
      const post=crewNavigationStation([person.x,crewDeckHeight(stationBoat,person.z,person.x),person.z],stationBoat);
      if(!post)throw Error('No clear initial crew post: '+model.id+'/'+person.id);
      const shift=post[2]-person.z;person.x=post[0];person.z=post[2];person.route=person.route.map(z=>z+shift);
    }
    const s=createDeckhand(policy);Object.assign(s,person,{crewIndex:i,route:[...person.route],target:person.route[1],wait:i*.37,
      time:i*.43,walkTime:i*.27,patrolX:person.x,yaw:person.yaw??(i%2?Math.PI:0),decisionIn:i/24,company:true,strength:1.0,indigenous:initialIndigenous});
    const sx0=stationBoat.beam/3.6,sy0=vesselVerticalScale(stationBoat),sz0=stationBoat.length/12,y0=crewDeckHeight(stationBoat,s.z,s.x);
    s.navigationY=y0;s.position[0]=s.x*sx0;s.position[1]=y0*sy0+.028;s.position[2]=s.z*sz0;
    // Where reviveCompany stands him again, whatever has become of him since.
    s.homePost={x:s.x,z:s.z,route:[...s.route],target:s.target,patrolX:s.patrolX,yaw:s.yaw};
    s.scale.fill((person.sex==='female'?.99:.96)*(1+(i%3-1)*.025));
    Object.assign(s.observation,{sailorId:s.id,role:s.role,captainOrder:'watch',orderRevision:0});
    const indigDress=initialIndigenous?indigenousDress(options?.cultureId??'taino-greater-antilles',person.sex,i,{role:person.role}):null;
    const look=initialEgyptian
      ?ANCIENT_EGYPT_APPEARANCES[i%ANCIENT_EGYPT_APPEARANCES.length]
      :initialIndigenous
        ?INDIGENOUS_APPEARANCES[i%INDIGENOUS_APPEARANCES.length]
        :CREW_APPEARANCES[s.identityId??s.id];
    const pirate=initialPirate&&!initialIndigenous&&!initialEgyptian;
    s.shirt=initialEgyptian
      ?ANCIENT_EGYPT_SHIRTS[i%ANCIENT_EGYPT_SHIRTS.length]
      :initialIndigenous?INDIGENOUS_SHIRTS[i%INDIGENOUS_SHIRTS.length]:pirate?PIRATE_SHIRTS[i%PIRATE_SHIRTS.length]:CREW_SHIRTS[i%6];
    s.skin=crewLinearColour(look.skin);
    s.trousers=initialEgyptian
      ?ANCIENT_EGYPT_KILTS[i%ANCIENT_EGYPT_KILTS.length]
      :initialIndigenous?INDIGENOUS_TROUSERS[i%INDIGENOUS_TROUSERS.length]:pirate?PIRATE_TROUSERS[i%PIRATE_TROUSERS.length]:(i%3?[.095,.12,.15]:[.16,.10,.065]);
    s.attireTheme=initialEgyptian?'ancient-egypt':initialIndigenous?'indigenous':pirate?'pirate-brown-black':'standard';
    s.hair=crewLinearColour(look.hair);
    s.face=initialIndigenous?indigDress.face:[look.face[0],look.face[1],look.face[2],look.face[3]];
    const fullComp=(initialIndigenous||initialEgyptian)?0:crewComponentMaskForActor(s,i,{pirate});
    const isCap=isCaptainActor(s);
    const reconciled=initialEgyptian
      ?{dress:0,compMask:egyptianGroomCompMask(person.sex,i)}
      :initialIndigenous
        ?{dress:indigDress.mask,compMask:0}
        :reconcileColonialGroomAndComp(
            colonialGroomMask(person.sex,i,{isCaptain:isCap}),
            fullComp,
            person.sex,
            {isCaptain:isCap,explicitBald:!pirate&&!s.soul&&(s.id==='duarte'||s.id==='afonso'),seed:i},
          );
    s.compMask=reconciled.compMask;
    s.dress=reconciled.dress;
    const defaultAge=isCap?26:(20+((i*7)%24));
    s.birthDateMs=birthDateForAge(defaultAge,CAPTAIN_DEFAULT_EPOCH_MS);
    s.soul={...(s.soul??{}),id:isCap?PLAYER_CAPTAIN_FACE_IDENTITY:((0x3F0010+(i&0xfff))>>>0),name:s.name,sex:s.sex==='female'?'f':'m',age:defaultAge};
    s.faceIdentity=isCap?PLAYER_CAPTAIN_FACE_IDENTITY:((0x3F0010+(i&0xfff))>>>0);
    return s;
  })};
}
export function issueCaptainOrder(company,boat,id) {
  const order=CAPTAIN_ORDERS.find(o=>o.id===id);if(!order)return false;
  if(id==='transfer')return hasExtendedCrewModel(boat.modelId)||boat.modelId==='victory'||(ADDITIONAL_DESIGNS[boat.modelId]&&!ADDITIONAL_DESIGNS[boat.modelId].surfaces.some(s=>s.kind==='lateen'))?false:requestYardTransfer(sailingState(boat));
  if(order.sails&&hasExtendedCrewModel(boat.modelId)&&!company.activeControls.length&&id!=='weather')return false;
  company.order=id;company.revision++;company.pending=!!order.sails;
  boat.crewSailRate=new Float64Array(3);
  if(order.sails){if(company.activeControls.length)boat.propulsion='sail';for(const i of company.activeControls)boat[SAIL_KEYS[i]]=order.sails[i];}
  for(const s of company.crew)s.decisionIn=0;
  return true;
}
export function stepCompany(company,boat,dt,wind,camera=null,allowMusculo=true) {
  company.boat=boat;if(boat)boat.crewCompany=company;
  const shouldBePirate=isPirateVessel(boat)&&!company.indigenousAttire;
  if(Boolean(company.pirateAttire)!==shouldBePirate)applyPirateCrewAttire(company,shouldBePirate);
  const order=CAPTAIN_ORDERS.find(o=>o.id===company.order),sails=sailingState(boat);
  // Manual sail settings supersede an outstanding broad order without stale reapplication.
  if(order.sails&&company.activeControls.some(i=>Math.abs(order.sails[i]-boat[SAIL_KEYS[i]])>.001)){
    company.order='watch';company.pending=false;company.revision++;
  } else company.pending=!!order.sails&&company.activeControls.some(i=>Math.abs(order.sails[i]-sails.set[i])>.01);
  dt=Math.max(0,Math.min(.1,Number.isFinite(dt)?dt:0));
  company.rigManeuver=sails.maneuver?.stage??null;
  company.workTime=(company.workTime??0)+dt;crewLoseHandsAloft(company,boat);assignCrewWork(company,boat);
  for(const s of company.crew)s._cachedDeckY=s.job?.position?.[1]??s.navigationY??crewDeckHeight(boat,s.z,s.x);
  stepGaleKnockdowns(boat,company,wind,dt);
  for(const s of company.crew){
    if(s.overboard){
      if(!s.overboard.gone){
        s.time=(s.time??0)+dt*1.35;
        stepCrewOverboard(boat,s,dt);
        if(s.overboard)stepCrewPhysicsState(s,boat,dt,company);
      }
      continue;
    }
    if(s.aloftFall){
      stepCrewAloftFall(boat,s,dt);
      stepCrewPhysicsState(s,boat,dt,company);
      continue;
    }
    if(boat?.damage?.sunk||(boat?.damage?.floodingSinkage??0)>0.45){
      // The sea takes a hand when it stands over his feet where he is, not where her middle is.
      if(s.visible!==false&&crewFeetAwash(boat,s)){
        const side=Math.sign(s.x||s.position[0]||(((s.crewIndex??0)%2)?1:-1))||1;
        const wasDead=s.casualtyState==='fallen';
        if(sendCrewOverboard(boat,s,{side,outward:0.45,cause:'sinking',dead:wasDead,hurt:s.casualtyState==='wounded',awash:true})){
          stepCrewOverboard(boat,s,dt);
          if(s.overboard)stepCrewPhysicsState(s,boat,dt,company);
          continue;
        }
      }
    }
    // Apply blast knockback velocity (from cannon impacts, magazine explosions or a sea) within deck bounds
    if(dt>0&&((Math.abs(s.knockbackVx??0)>1e-3)||(Math.abs(s.knockbackVz??0)>1e-3))){
      const damp=Math.exp(-dt*5.5);
      const nextX=s.x+(s.knockbackVx??0)*dt;
      // Along her length he is carried only as far as her own deck has room for a body, and never pulled
      // in from where he already stands: each hull's deck ends where its width does, not at one ship's bounds.
      const keep=0.34/Math.max(0.5,boat.beam/3.6),tryZ=s.z+(s.knockbackVz??0)*dt;
      const nextZ=Math.abs(tryZ)<=Math.abs(s.z)||(Math.abs(tryZ)<CREW_DECK_END_Z&&modelDeckWidth(boat,tryZ)>keep+0.18)?tryZ:s.z;
      const halfW=Math.max(0.18,modelDeckWidth(boat,nextZ)-keep);
      // At the rail a body either goes over or stops against it.
      if(Math.abs(nextX)>halfW&&s.position){
        const side=Math.sign(nextX),outward=Math.abs(s.knockbackVx??0)*(boat.beam/3.6);
        if(Math.sign(s.knockbackVx??0)===side&&crewClearsRail(boat,nextZ,side,outward)&&sendCrewOverboard(boat,s,{side,outward,cause:s.knockbackCause??'blast'}))continue;
      }
      s.x=Math.max(-halfW,Math.min(halfW,nextX));
      if(nextZ!==s.z){
        // A hand standing on the weather deck keeps his feet on it where he now is.
        if(s.navigationY!=null&&Math.abs(s.navigationY-crewDeckHeight(boat,s.z,s.x))<0.02){const y=crewDeckHeight(boat,nextZ,s.x);s.navigationY=y;s._cachedDeckY=y;}
        s.z=nextZ;
      }else if(tryZ!==s.z)s.knockbackVz=0;
      s.knockbackVx=(s.knockbackVx??0)*damp;
      s.knockbackVz=(s.knockbackVz??0)*damp;
    }
    // Check proximity to active shipboard fires for heat panic & soot/scorch accumulation
    const fires=boat?.damage?.fires;
    let nearFire=0;
    if(Array.isArray(fires)&&fires.length>0){
      const sx=boat.beam/3.6,sz=boat.length/12;
      for(const f of fires){
        const fx=f.localPosition?.[0]??0,fz=f.localPosition?.[2]??0;
        const d=Math.hypot(s.x*sx-fx,s.z*sz-fz);
        if(d<3.2){
          const heat=Math.max(0,1-d/3.2)*(f.intensity??0.6);
          if(heat>nearFire)nearFire=heat;
        }
      }
    }
    s.firePanic=nearFire>0.18?Math.min(1,nearFire):Math.max(0,(s.firePanic??0)-dt*1.5);
    if(nearFire>0.25&&dt>0){
      s.scorchAmount=Math.min(1,(s.scorchAmount??0)+nearFire*dt*0.22);
    }
    if(s.casualtyState==='fallen'){
      s.job=null;s.observation.job=null;s.seatedPose=null;s.walk=0;s.brace=0;
      s.climbPitch=(s.fallDir??1)*Math.PI*0.47;s.yaw=s.collapseYaw??s.yaw??0;
      stepDeckhand(s,boat,0,wind,company);
      stepCrewPhysicsState(s,boat,dt,company);
      continue;
    }
    if((s.knockdownTimer??0)>0){
      s.knockdownTimer=Math.max(0,s.knockdownTimer-dt);
      const recover=s.knockdownTimer<0.45?s.knockdownTimer/0.45:1;
      s.job=null;s.observation.job=null;s.seatedPose=null;s.walk=0;
      s.climbPitch=(s.fallDir??1)*Math.PI*0.44*recover;
      stepDeckhand(s,boat,0,wind,company);
      stepCrewPhysicsState(s,boat,dt,company);
      continue;
    }
    const sailorDt=s.casualtyState==='wounded'?dt*0.55:dt;
    s.observation.wind=wind;s.observation.roll=boat.roll??0;s.observation.rollRate=boat.rollVelocity??0;s.observation.captainOrder=company.order;s.observation.orderRevision=company.revision;
    s.order=company.gunneryActive||company.pending||company.order==='weather'?'standby':'patrol';
    if(boat?.playerCaptain&&isCaptainActor(s)){
      s.job=null;s.observation.job=null;s.seatedPose=null;s.navigationPath=null;s.navigationKey=null;
      stepPlayerCaptainOnDeck(s,boat,sailorDt);
      stepCrewPhysicsState(s,boat,sailorDt,company);
      continue;
    }
    if(s.job){s.seatedPose=null;s.moisturePoints=null;s.navigationPath=null;s.navigationKey=null;s.navigationY=null;}
    const hadJob=!!s.job;
    if(!stepCrewWork(s,company,boat,sailorDt)){
      s.observation.job=null;
      stepDeckhand(s,boat,hadJob?0:sailorDt,wind,company,true);
    }
    // Single post-step smooth camera clearance AFTER station/patrol/work update (zero double-step, zero live teleportation).
    if(crewKeepClearOfCamera(s,boat,sailorDt,company)){
      const sxJ=Math.max(0.25,(boat.beam||3.6)/3.6),syJ=vesselVerticalScale(boat),szJ=Math.max(0.5,(boat.length||12)/12);
      const nyJ=s.navigationY??crewDeckHeight(boat,s.z,s.x);
      s.position.set([s.x*sxJ,nyJ*syJ+.028,s.z*szJ]);
      const hy=Math.sin((s.yaw??0)/2),cy=Math.cos((s.yaw??0)/2);
      const sp=Math.sin((s.climbPitch??0)/2),cp=Math.cos((s.climbPitch??0)/2);
      s.rotation.set([cy*sp,hy*cp,-hy*sp,cy*cp]);
      gltfTRS(s.transform,s.position,s.rotation,s.scale);
    }
    s._cameraSpawnSettled=true;
    stepDeckhandTorque(s,boat,sailorDt,company,camera,allowMusculo);
    stepCrewPhysicsState(s,boat,sailorDt,company);
  }
  crewTrafficAfterStep(company,boat,dt);
  updateCrewGunneryAttendance(company,boat);
  updateCrewRowingAttendance(company,boat);
  // Hazard/policy changes above can alter attendance during this step. Resolve
  // every seated target from the final Set used by blades and physical forces.
  if(Object.hasOwn(ROWING_DESIGNS,boat.modelId))for(const s of company.crew)if(!s.job&&s.casualtyState!=='fallen')s.seatedPose=crewSeatedPose(s,boat);
  return company;
}
function boatHatchPending(company){return company.crew.some(s=>s.job?.kind==='hatch'&&s.job.stage!=='return');}
export function companyStatus(company,boat=company?.boat) {
  const dmg=boat?.damage;
  if(dmg?.surrendered)return 'Struck colors (Surrendered 🏳️) · hands standing down';
  const cas=dmg?.crewCasualties;
  const casSuffix=cas&&(cas.killed>0||cas.wounded>0)
    ?` · ${cas.able}/${cas.total} able (${cas.wounded} wounded, ${cas.killed} fallen) · Morale ${Math.round((dmg.battleMorale??1)*100)}% (${dmg.moraleState??'steady'})`
    :'';
  const bracing=company.crew.filter(s=>s.casualtyState!=='fallen'&&s.intent==='brace').length;
  if(bracing)return `${bracing} hands bracing · ${CAPTAIN_ORDERS.find(o=>o.id===company.order).label}${casSuffix}`;
  if(company.rigManeuver)return `Transferring yards · gathering canvas and handling spars${casSuffix}`;
  if(company.order==='weather'&&(boatHatchPending(company)))return `Prepare for heavy weather · securing canvas and hatch${casSuffix}`;
  if(company.pending)return `${CAPTAIN_ORDERS.find(o=>o.id===company.order).label} · handling sails${casSuffix}`;
  return (company.order==='watch'?`Sea watch · ${company.crew.length} ${company.representativeWatch?'hands representing the watch':'aboard'}${company.crew.some(s=>s.job?.kind==='lookout'&&s.job.stage==='working')?' · lookout aloft':''}`:`${CAPTAIN_ORDERS.find(o=>o.id===company.order).label} · sail setting reached`)+casSuffix;
}
export function deckhandDecision(observation) {
  if(observation.hazard)return 'brace';
  if(observation.job)return 'work';
  return observation.order==='patrol'?'patrol':'standby';
}
export function createDeckhand(policy=deckhandDecision) {
  return {x:-.95,z:-1.9,yaw:0,target:.1,wait:1,time:0,walkTime:0,walkDistance:0,walk:0,brace:0,
    decisionIn:0,intent:'standby',order:'patrol',policy,visible:true,
    observation:{order:'patrol',hazard:false,roll:0,rollRate:0,wind:0},
    transform:new Float32Array(16),position:new Float32Array(3),rotation:new Float32Array(4),scale:new Float32Array([.95,.95,.95])};
}
// A hand left standing at an edge with no rail moves in from it, wherever the order had him.
function crewStepInboard(s,boat,dt){
  if(!boat.damage?.fracture?.brokenCount||s.role==='Helmsman'||s.roles?.includes('helmsman')||s.seatedPose||s.visible===false)return false;
  const side=Math.sign(s.x);if(!side)return false;
  const inset=crewOpenEdgeInset(boat,s.z,side);if(!inset)return false;
  const sx=boat.beam/3.6,keep=Math.max(0,modelDeckWidth(boat,s.z)-inset-.34/sx);
  if(Math.abs(s.x)<=keep)return false;
  const motion=crewMotionPolicy(boat,{hazard:s.observation.hazard}),step=motion.speedMetresPerSecond*dt/sx;
  s.x=side*Math.max(keep,Math.abs(s.x)-step);
  s.yaw=crewTurnTowards(s.yaw,-side*Math.PI/2,dt,motion.turnRadiansPerSecond);
  crewAdvanceWalk(s,step*sx,{strideMetres:motion.strideMetres});
  return true;
}
// How long a sailor on his rounds will stand stopped, in seconds.
const CREW_PATROL_PATIENCE=2.5,CREW_ROUND_ROOM_M=.44,CREW_PATROL_TURN_BACK_M=1.3;
function crewPatrolTrafficClear(s,boat,x0,z0,x1,z1){
  const sx=boat.beam/3.6,sz=boat.length/12;
  return crewRoutineSegmentClear(s,boat,[x0/sx,crewDeckHeight(boat,z0/sz,x0/sx),z0/sz],[x1/sx,crewDeckHeight(boat,z1/sz,x1/sx),z1/sz]);
}
// Back onto his round from wherever passing someone has left him. Failing that, the round is over.
function crewPatrolRejoin(s,boat,x,z){
  const sx=boat.beam/3.6,sz=boat.length/12,here=[x/sx,crewDeckHeight(boat,z/sz,x/sx),z/sz],to=s.navigationPath?.[s.navigationCursor];
  // A man on his rounds can always get back to them: straight to his next point, or by ending the leg where he is.
  if(!(to&&crewRoutineSegmentClear(s,boat,here,to)))crewFinishPatrol(s);
  return true;
}
// What a man on his rounds asks of the traffic, written again for each of them rather than made each time.
const crewPatrolStepAsked={x:0,z:0,toX:0,toZ:0,speed:0,dt:0,segmentClear:crewPatrolTrafficClear,rejoin:crewPatrolRejoin};
function crewFinishPatrol(s){
  s.target=s.route?(s.target===s.route[1]?s.route[0]:s.route[1]):s.target>0?-2.2:.1;s.wait=2.5;s.navigationPath=null;
}
function crewPatrolMotion(s,boat,dt,company){
  if(s.intent!=='patrol'||s.visible===false||s.route&&s.route[0]===s.route[1])return false;
  if(s.wait>0){s.wait=Math.max(0,s.wait-dt);return false;}
  const sx=boat.beam/3.6,sz=boat.length/12,sy=vesselVerticalScale(boat),x=s.home?.[0]??s.patrolX??s.x;
  // A shot can close a route that was open, so each break asks again.
  const key=[boat.modelId??'nina',boat.length,boat.beam,s.target,x,boat.damage?.fracture?.revision??0].join('/');
  const from=[s.x,crewDeckHeight(boat,s.z,s.x),s.z];
  if(s.navigationKey!==key){
    // Relocate an unsafe destination, never an actor already on deck. Static
    // no-route results share the same cache key instead of rebuilding each frame.
    const to=crewNavigationStation([x,crewDeckHeight(boat,s.target,x),s.target],boat);
    s.navigationPath=to?crewNavigationRoute([from,to],boat):null;s.navigationKey=key;s.navigationCursor=0;
  }
  const path=s.navigationPath;if(!path?.length)return false;
  // A hand at a tight post stays at it: a round goes only where the mesh leaves room for a body, arms and all.
  const field=company?crewDeckField(boat):null;
  if(field&&crewDeckRoom(field,boat,from[0]*sx,from[2]*sz)<CREW_ROUND_ROOM_M){s.navigationPath=null;return false;}
  while(s.navigationCursor<path.length&&Math.hypot((path[s.navigationCursor][0]-from[0])*sx,(path[s.navigationCursor][1]-from[1])*sy,(path[s.navigationCursor][2]-from[2])*sz)<1e-7)s.navigationCursor++;
  const target=path[s.navigationCursor];
  if(!target){crewFinishPatrol(s);return false;}
  const dx=(target[0]-from[0])*sx,dy=(target[1]-from[1])*sy,dz=(target[2]-from[2])*sz,horizontal=Math.hypot(dx,dz),distance=Math.hypot(horizontal,dy);
  const motion=crewMotionPolicy(boat,{grade:horizontal>1e-8?dy/horizontal:0,hazard:s.observation.hazard});
  const asked=crewPatrolStepAsked;asked.x=from[0]*sx;asked.z=from[2]*sz;asked.toX=target[0]*sx;asked.toZ=target[2]*sz;asked.speed=motion.speedMetresPerSecond;asked.dt=dt;
  const passing=company?crewTrafficStep(s,company,boat,asked):null;
  if(passing){
    const walked=Math.hypot(passing.x-from[0]*sx,passing.z-from[2]*sz);
    // A round is nothing to wait for, or to go out of the way for: he turns back from someone standing in it.
    if(passing.stander&&Math.hypot(passing.stander.position[0]-from[0]*sx,passing.stander.position[2]-from[2]*sz)<CREW_PATROL_TURN_BACK_M){s.patrolStopped=0;s.trafficOffRoute=false;crewFinishPatrol(s);return false;}
    s.patrolStopped=walked<1e-4?(s.patrolStopped??0)+dt:0;
    if(s.patrolStopped>CREW_PATROL_PATIENCE){s.patrolStopped=0;crewFinishPatrol(s);return false;}
    if(walked<1e-5)return false;
    const X=passing.x/sx,Z=passing.z/sz,Y=crewDeckHeight(boat,Z,X);
    s.x=X;s.z=Z;s.navigationY=Y;s._cachedDeckY=Y;s.patrolClearPath=null;crewAdvanceWalk(s,walked,{strideMetres:motion.strideMetres});
    const goal=path[s.navigationCursor];
    if(goal&&Math.hypot((goal[0]-X)*sx,(goal[2]-Z)*sz)<.2&&++s.navigationCursor>=path.length)crewFinishPatrol(s);
    return true;
  }
  const desired=horizontal>1e-8?Math.atan2(dx,dz):s.yaw;s.yaw=crewTurnTowards(s.yaw,desired,dt,motion.turnRadiansPerSecond);
  const angle=Math.atan2(Math.sin(desired-s.yaw),Math.cos(desired-s.yaw));
  const travel=Math.min(distance,motion.speedMetresPerSecond*Math.max(0,Math.cos(angle))*dt),q=distance>1e-8?travel/distance:0;
  const next=from.map((v,i)=>v+(target[i]-v)*q);
  // Routine rounds remain on one weather deck. Its curved sheer is not the
  // endpoint chord; actual stair/ramp travel belongs to the job executor.
  next[1]=crewDeckHeight(boat,next[2],next[0]);
  if(!travel)return false;
  // A round does not go where the mesh has no room for a body, whatever was asked of it. He turns back, or stands if he has nowhere.
  if(field&&crewDeckRoom(field,boat,next[0]*sx,next[2]*sz)<CREW_ROUND_ROOM_M){
    s.patrolStopped=0;crewFinishPatrol(s);
    return false;
  }
  // The way to the next point of his round need only be asked about once, until something is shot away.
  const revision=boat.damage?.fracture?.revision??0;
  if(s.patrolClearPath!==path||s.patrolClearCursor!==s.navigationCursor||s.patrolClearRevision!==revision){
    if(crewRoutineSegmentClear(s,boat,from,target)){s.patrolClearPath=path;s.patrolClearCursor=s.navigationCursor;s.patrolClearRevision=revision;}
    else if(!crewRoutineSegmentClear(s,boat,from,next))return false;
  }
  s.patrolStopped=0;
  const acceptedDistance=Math.hypot((next[0]-from[0])*sx,(next[1]-from[1])*sy,(next[2]-from[2])*sz);
  s.x=next[0];s.z=next[2];s.navigationY=next[1];s._cachedDeckY=next[1];crewAdvanceWalk(s,acceptedDistance,{strideMetres:motion.strideMetres});
  if(distance<=travel+1e-7&&++s.navigationCursor>=path.length)crewFinishPatrol(s);
  return true;
}
// Evaluate whether a deck position (wx, wy, wz) in ship metres violates the captain's hard cylinder
// (>= 1.25 m) or forward sight-cone (<= 2.25 m ahead, +/-0.72 m lateral on the same deck tier).
function crewCameraClearanceState(wx, wy, wz, anchor, hardM = CREW_CAMERA_HARD_M, useCone = Boolean(anchor?.atHelmWatch)) {
  if (!anchor || Math.abs(wy - anchor.y) > 1.25) {
    return { violated: false, dist: Infinity, fwd: 0, lat: 0, inCylinder: false, inCone: false };
  }
  const dx = wx - anchor.x, dz = wz - anchor.z;
  const dist = Math.hypot(dx, dz);
  const fwd = dx * anchor.fx + dz * anchor.fz;
  const lat = dx * anchor.rx + dz * anchor.rz;
  const inCylinder = dist < hardM;
  const inViewCone = useCone && fwd > -0.10 && fwd < CREW_CAMERA_CONE_FWD_M && Math.abs(lat) < CREW_CAMERA_CONE_LAT_M;
  const inCone = inViewCone;
  return { violated: inCylinder || inCone, dist, fwd, lat, inCylinder, inCone };
}

// Keep non-captain deckhands from clipping directly inside the captain's physical body/lens cylinder
// (0.62 m) — and clear the narrow forward helm cone ONLY on initial spawn / standing helm watch.
// During live walking or camera turns, sailors NEVER teleport away: they step smoothly at normal
// human walking speed (<= 1.35 m/s) with real turning and footstep strides, and engaged conversational
// partners hold their ground down to 0.45 m lens-clip distance!
function crewKeepClearOfCamera(s, boat, dt, company = null) {
  if (!boat?.enabled || boat.viewStation === 'crows-nest' || boat.playerCaptain?.ashore) return false;
  if (isCaptainActor(s) || s.role === 'Helmsman' || s.roles?.includes?.('helmsman') || s.seatedPose || s.visible === false || s.overboard || s.aloftFall || (s.job?.rung ?? 0) > 0 || s.casualtyState === 'fallen') return false;
  const anchor = crewTrafficCameraAnchor(boat);
  if (!anchor) return false;
  const engaged = Number.isFinite(s.engageYaw);
  const hardM = engaged ? 0.45 : CREW_CAMERA_HARD_M;
  const useCone = !engaged && Boolean(anchor.atHelmWatch);
  const sx = Math.max(0.25, (boat.beam || 3.6) / 3.6);
  const sy = vesselVerticalScale(boat);
  const sz = Math.max(0.5, (boat.length || 12) / 12);
  const curDeckY = crewDeckHeight(boat, s.z, s.x);
  const wx = s.x * sx, wy = curDeckY * sy + 0.028, wz = s.z * sz;
  const cur = crewCameraClearanceState(wx, wy, wz, anchor, hardM, useCone);
  if (!cur.violated) return false;

  const field = crewDeckField(boat);
  const curRoom = field ? crewDeckRoom(field, boat, wx, wz) : 0.6;
  const minRoom = Math.min(0.24, Math.max(0, curRoom - 0.02));
  const [zMin, zMax] = vesselHull(boat).bounds;
  const peers = (company?.crew ?? []).filter((o) =>
    o && o !== s && !isCaptainActor(o) && o.visible !== false && o.casualtyState !== 'fallen' && !o.overboard && o.position && Math.abs(o.position[1] - wy) < 1.15);

  const candidates = [];
  // Prefer stepping gently laterally aside on the same deck tier (short, natural courtesy sidestep).
  const inboardSign = anchor.x > 0.05 ? -1 : anchor.x < -0.05 ? 1 : (wx >= anchor.x ? 1 : -1);
  for (const latOff of [inboardSign * 0.78, inboardSign * 1.05, inboardSign * 1.40, -inboardSign * 0.85, -inboardSign * 1.25]) {
    for (const zOff of [0.25, 0.70, -0.25, -0.70, 1.15, -1.15]) {
      candidates.push([anchor.x + latOff, anchor.z + zOff]);
    }
  }
  for (const r of [0.35, 0.65, 0.95, 1.30]) {
    for (let k = 0; k < 12; k++) {
      const ang = (k / 12) * Math.PI * 2;
      candidates.push([wx + Math.cos(ang) * r, wz + Math.sin(ang) * r]);
    }
  }

  let best = null, bestScore = -Infinity;
  for (const [nx, nz] of candidates) {
    const designX = nx / sx, designZ = nz / sz;
    if (designZ < zMin + 0.55 || designZ > zMax - 0.42) continue;
    const maxW = Math.max(0.2, modelDeckWidth(boat, designZ) - 0.34 / sx);
    if (Math.abs(designX) > maxW) continue;
    const candDeckY = crewDeckHeight(boat, designZ, designX);
    if (Math.abs(candDeckY - curDeckY) > 0.18) continue;
    const candRoom = field ? crewDeckRoom(field, boat, nx, nz) : 0.6;
    if (field && candRoom < minRoom) continue;

    const candWy = candDeckY * sy + 0.028;
    const st = crewCameraClearanceState(nx, candWy, nz, anchor, hardM, useCone);
    const moveDist = Math.hypot(nx - wx, nz - wz);
    let score = st.violated ? 0 : 120;
    if (st.inCylinder) score -= (hardM - st.dist) * 55;
    if (st.inCone) score -= (CREW_CAMERA_CONE_LAT_M - Math.min(CREW_CAMERA_CONE_LAT_M, Math.abs(st.lat))) * 50;
    // Favor the closest natural step aside on open deck so sailors never flee across the ship.
    score += Math.min(candRoom, 0.8) * 8 - moveDist * 6.5;
    if (Math.sign(nx - anchor.x) === inboardSign) score += 1.5;
    for (const o of peers) {
      const pd = Math.hypot(nx - o.position[0], nz - o.position[2]);
      if (pd < 0.52) score -= (0.52 - pd) * 28;
    }
    if (score > bestScore) {
      bestScore = score;
      best = { nx, nz, designX, designZ, candDeckY, clear: !st.violated, moveDist };
    }
  }
  if (!best || best.moveDist <= 1e-4) return false;

  // Immediate placement is permitted ONLY on Frame 0 initial spawn at the helm (before first live step)
  // so no static watchman spawns inside the helm eyeball. Every live step is strictly bounded to natural
  // human walking speed (<= 1.35 m/s) — ZERO teleporting when walking up or turning the camera!
  const initialSpawnPlace = dt <= 0 || (!s._cameraSpawnSettled && anchor.atHelmWatch);
  const maxStepM = initialSpawnPlace ? best.moveDist : Math.min(best.moveDist, 1.35 * Math.max(dt, 1 / 60));
  const stepFrac = Math.min(1, maxStepM / best.moveDist);
  const finalX = wx + (best.nx - wx) * stepFrac;
  const finalZ = wz + (best.nz - wz) * stepFrac;
  const finalDesignX = finalX / sx, finalDesignZ = finalZ / sz;
  const ny = crewDeckHeight(boat, finalDesignZ, finalDesignX);
  if (Math.abs(ny - curDeckY) > 0.18) {
    if (!initialSpawnPlace) return false;
    s.x = best.designX;
    s.z = best.designZ;
    s.navigationY = best.candDeckY;
    s._cachedDeckY = best.candDeckY;
  } else {
    s.x = finalDesignX;
    s.z = finalDesignZ;
    s.navigationY = ny;
    s._cachedDeckY = ny;
  }
  if (s.job && !(s.job.rung > 0)) {
    s.job.position = [s.x, s.navigationY, s.z];
    const j = s.job;
    if (['approach', 'reposition', 'return'].includes(j.stage)) {
      j.cameraDeflectTime = (j.cameraDeflectTime ?? 0) + Math.max(dt, 1 / 60);
      if (Array.isArray(j.path)) {
        while (j.cursor < j.path.length - 1) {
          const wp = j.path[j.cursor];
          const wpSt = crewCameraClearanceState(wp[0] * sx, wp[1] * sy + 0.028, wp[2] * sz, anchor, hardM, useCone);
          if (!wpSt.violated) break;
          j.cursor++;
        }
      }
      if (j.kind === 'haul' && (j.stage === 'approach' || j.stage === 'reposition')) {
        const end = Array.isArray(j.path) && j.path.length ? j.path[j.path.length - 1] : null;
        const endDist = end ? Math.hypot((end[0] - s.x) * sx, (end[2] - s.z) * sz) : Infinity;
        if (endDist <= 2.4 || j.cameraDeflectTime >= 1.0) {
          j.stage = 'working';
          j.elapsed = 0;
          j.cameraDeflectTime = 0;
        }
      } else if (j.stage === 'return' && j.cameraDeflectTime >= 1.2) {
        s.job = null;
        s.home = [s.x, s.z];
        s.wait = 2;
      }
    }
  }
  const stepped = Math.hypot(s.x * sx - wx, s.z * sz - wz);
  if (!initialSpawnPlace && stepped > 0.004) {
    s.yaw = crewTurnTowards(s.yaw, Math.atan2(s.x * sx - wx, s.z * sz - wz), dt, 5.5);
    crewAdvanceWalk(s, stepped);
    s.walk = Math.max(s.walk ?? 0, Math.min(1, stepped / Math.max(0.012, dt * 1.0)));
  }
  return true;
}

function stepProceduralDeckhand(s,boat,dt,wind,company,skipCameraKeepOut=false){
  const isDown=s.casualtyState==='fallen'||(s.knockdownTimer??0)>0;
  s.time+=dt;if(!isDown)s.climbPitch=0;
  const o=s.observation;o.wind=wind;o.order=s.order;o.roll=boat.roll??0;o.rollRate=boat.rollVelocity??0;
  o.hazard=crewDeckHazard(boat,wind,s.intent==='brace');s.decisionIn-=dt;
  if(o.hazard||s.decisionIn<=0){let intent;try{intent=s.policy(o);}catch{intent=deckhandDecision(o);}s.intent=o.hazard?'brace':['patrol','standby','brace'].includes(intent)?intent:deckhandDecision(o);s.decisionIn=.5;}
  s.brace+=(Number(o.hazard)-s.brace)*(1-Math.exp(-dt*8));
  const seated=isDown?null:crewSeatedPose(s,boat);s.seatedPose=seated;
  if(seated){
    s.yaw=seated.body.yaw;s.walk=0;
    s.position.set([s.x*boat.beam/3.6,crewDeckHeight(boat,s.z,s.x)*vesselVerticalScale(boat)+.028,s.z*boat.length/12]);
    const seat=seated.seat,feet=seated.feet;s.moisturePoints=[feet[0].map((v,i)=>(v+feet[1][i])*.5),seat.map((v,i)=>v+(i===1?.10:0)),seat.map((v,i)=>v+(i===1?.50:0)),seat.map((v,i)=>v+(i===1?.95:0))];
  }else{
    const engaged=!isDown&&Number.isFinite(s.engageYaw)&&!s.roles?.includes('helmsman');
    let moving=isDown?false:crewStepInboard(s,boat,dt)||(engaged?false:crewPatrolMotion(s,boat,dt,company));
    if(!isDown&&!skipCameraKeepOut){
      if(crewKeepClearOfCamera(s,boat,dt,company))moving=true;
      s._cameraSpawnSettled=true;
    }
    if(engaged&&!moving)s.yaw=crewTurnTowards(s.yaw,s.engageYaw,dt,4.5);
    s.walk+=(Number(moving)-s.walk)*(1-Math.exp(-dt*8));s.moisturePoints=null;
    const proneLift=isDown?0.11*Math.abs(Math.sin(s.climbPitch??0)):0;
    s.position.set([s.x*boat.beam/3.6,(s.navigationY??crewDeckHeight(boat,s.z,s.x))*vesselVerticalScale(boat)+.028+proneLift,s.z*boat.length/12]);
    if(!isDown&&s.roles?.includes('helmsman'))s.yaw=proceduralDesign(boat.modelId).crewStations[s.stationKey??s.id]?.yaw??s.yaw;
  }
  const sy=Math.sin(s.yaw/2),cy=Math.cos(s.yaw/2),sx=Math.sin((s.climbPitch??0)/2),cx=Math.cos((s.climbPitch??0)/2);
  s.rotation.set([cy*sx,sy*cx,-sy*sx,cy*cx]);gltfTRS(s.transform,s.position,s.rotation,s.scale);return s;
}
export function stepDeckhand(s,boat,dt,wind=0,company=null,skipCameraKeepOut=false) {
  dt=Math.max(0,Math.min(.1,Number.isFinite(dt)?dt:0));
  if(hasExtendedCrewModel(boat.modelId))return stepProceduralDeckhand(s,boat,dt,wind,company,skipCameraKeepOut);
  const isDown=s.casualtyState==='fallen'||(s.knockdownTimer??0)>0;
  s.time+=dt;if(!isDown)s.climbPitch=0;
  const o=s.observation;o.order=s.order;o.roll=boat.roll??0;o.rollRate=boat.rollVelocity??0;o.wind=wind;
  // Hysteresis avoids oscillating between walking and bracing near the threshold.
  o.hazard=crewDeckHazard(boat,wind,s.intent==='brace');
  s.decisionIn-=dt;
  if(o.hazard||s.decisionIn<=0){
    let decision;try{decision=s.policy(o);}catch{decision=deckhandDecision(o);}
    s.intent=['patrol','standby','brace'].includes(decision)?decision:deckhandDecision(o);s.decisionIn=.5;
    if(o.hazard)s.intent='brace';
  }
  // Preserve human proportions when resizing the hull; do not squeeze a person
  // through a walkway narrower than their shoulders. A vacant First Mate billet stays empty until recruited ashore.
  const mateVacant=Boolean(boat.mateVacant&&s.role==='Mate');
  s.visible=!s.obliterated&&!s.vacant&&!mateVacant&&boat.beam>=(s.company?3.2:2.8)&&boat.length>=(s.company?10.5:8);
  if(mateVacant||s.vacant){s.job=null;s.walk=0;}
  const engaged=!isDown&&Number.isFinite(s.engageYaw)&&s.role!=='Helmsman';
  let moving=isDown?false:crewStepInboard(s,boat,dt)||(engaged?false:crewPatrolMotion(s,boat,dt,company)),lengthScale=boat.length/12;
  if(!isDown&&!skipCameraKeepOut){
    if(crewKeepClearOfCamera(s,boat,dt,company))moving=true;
    s._cameraSpawnSettled=true;
  }
  if(engaged&&!moving)s.yaw=crewTurnTowards(s.yaw,s.engageYaw,dt,4.5);
  const blend=1-Math.exp(-dt*8);s.walk+=(Number(moving)-s.walk)*blend;s.brace+=(Number(s.intent==='brace')-s.brace)*blend;
  if((boat.modelId==='victory'||ADDITIONAL_DESIGNS[boat.modelId])&&s.role!=='Helmsman'){
    const width=Math.max(0,modelDeckWidth(boat,s.z)-.34/(boat.beam/3.6));s.x=Math.max(-width,Math.min(width,s.x));
  }
  const proneLift=isDown?0.11*Math.abs(Math.sin(s.climbPitch??0)):0;
  if(!isDown&&s.role==='Helmsman'&&boat.modelId==='victory'){
    const station=boat.model?.crewStations?.[s.id]??requirePlayableShipModel('victory').crewStations[s.id];
    s.x=station.x;s.z=station.z;s.yaw=station.yaw??Math.PI;s.climbPitch=0;
    s.position.set([s.x*boat.beam/3.6,modelDeck(boat,s.z)*vesselVerticalScale(boat)+.028,s.z*lengthScale]);
  }else if(!isDown&&s.role==='Helmsman'&&ADDITIONAL_DESIGNS[boat.modelId]){
    const design=ADDITIONAL_DESIGNS[boat.modelId],stand=crewHelmStand(boat);
    // Stand beside the real handle. The boat's own weather deck sets feet;
    // neither the Niña's 2.3-high quarterdeck nor its tiller distance is reused.
    s.x=stand.x/(boat.beam/3.6);s.z=stand.z/lengthScale;s.yaw=stand.yaw;s.climbPitch=0;
    const station=design.crewStations[s.id];
    if(Math.abs(modelDeck(boat,s.z)-modelDeck(boat,station.z))>.15){s.x=station.x;s.z=station.z;s.yaw=station.yaw??0;}
    s.position.set([s.x*boat.beam/3.6,modelDeck(boat,s.z)*vesselVerticalScale(boat)+.028,s.z*lengthScale]);
  }else if(!isDown&&s.role==='Helmsman'){
    const stand=crewHelmStand(boat);s.x=stand.x/(boat.beam/3.6);s.z=stand.z/lengthScale;s.yaw=stand.yaw;
    s.position.set([stand.x,hullDeck(s.z)*HULL_VERTICAL_SCALE+.028,stand.z]);
  }else s.position.set([s.x*boat.beam/3.6,(s.navigationY??(s.company?modelDeck(boat,s.z):modelHullDeck(boat,s.z)))*vesselVerticalScale(boat)+.028+proneLift,s.z*lengthScale]);
  const sy=Math.sin(s.yaw/2),cy=Math.cos(s.yaw/2),sx=Math.sin((s.climbPitch??0)/2),cx=Math.cos((s.climbPitch??0)/2);
  s.rotation.set([cy*sx,sy*cx,-sy*sx,cy*cx]);gltfTRS(s.transform,s.position,s.rotation,s.scale);
  return s;
}

function resolveDeckhandMusculoAction(s, boat, rt) {
  if (!rt?.ready || !rt.hasSkill('walk')) return null;
  if (s.seatedPose || s.activeCommand || s.overboard?.inWater) return null;
  if (s.casualtyState === 'fallen' || s.casualtyState === 'wounded' || (s.knockdownTimer ?? 0) > 0) return null;
  if (Object.hasOwn(ROWING_DESIGNS, boat.modelId)) return null;
  // Aloft climbing stays on IK until a trained `climb` musculo policy lands.
  if (s.job?.rung > 0 || s.job?.kind === 'climb' || s.job?.kind === 'aloft') return null;

  const extra = {};
  if (s.role === 'Helmsman') {
    // Keep under-poop-deck helmsmen on exact tiller IK unless the helm actually sits on the open top deck.
    const helmY = s.position?.[1];
    const topY = modelDeck(boat, s.z ?? 0, s.x ?? 0) * vesselVerticalScale(boat);
    if (!rt.hasSkill('tiller') || (Number.isFinite(helmY) && Math.abs(topY - helmY) > 0.45)) return null;
    extra.tillerHelm = Math.max(-1, Math.min(1, Number(boat.rudder) || 0));
  } else if (s.job) {
    const jk = String(s.job.kind ?? s.job.type ?? '').toLowerCase();
    if (jk === 'board' || jk === 'boarding' || s.boardingAction) {
      if (!rt.hasSkill('sword')) return null;
      extra.swordPose = Math.floor(((s.time ?? 0) * 1.4) % 6);
    } else if (jk === 'haul' || jk === 'sheet' || jk === 'halyard' || jk === 'brace' || jk === 'mooring') {
      if (!rt.hasSkill('haul')) return null;
      extra.haulTension = Math.max(0.35, Math.min(1.0, Number(s.job.effort) || 0.65));
    } else if (jk === 'carry' || jk === 'cargo') {
      if (!rt.hasSkill('carry')) return null;
      extra.carryMassKg = 18;
    } else {
      // Other specialized jobs (gunnery loading/ramming, aloft, etc.) remain on crew-solve IK until trained.
      return null;
    }
  }
  if (!extra.tillerHelm && !extra.haulTension && !extra.swordPose && !extra.carryMassKg) {
    const heavyRoll = Math.abs(boat.roll ?? 0) > 0.065 || Math.abs(boat.rollVelocity ?? 0) > 0.10 || (s.brace ?? 0) > 0.30 || (s.firePanic ?? 0) > 0.25;
    if (heavyRoll && rt.hasSkill('brace')) extra.braceMode = 1;
    else if ((s.firePanic ?? 0) > 0.25) return null;
  }
  if (s.activeEmote?.emoteId > 0 && rt.hasSkill('emote')) {
    extra.activeEmote = s.activeEmote;
  }
  return extra;
}

function stepDeckhandTorque(s,boat,dt,company,camera=null,allowMusculo=true){
  if(!s||!boat)return;
  const rt=allowMusculo?getGlobalMusculoRuntime():null;
  const actionExtra=dt>1e-5?resolveDeckhandMusculoAction(s,boat,rt):null;
  const eligible=Boolean(actionExtra);
  const appDist=(eligible&&camera&&s.position)?crewApparentDistance(s.position,boat,camera):0;
  const inRange=eligible&&(s.torqueCtrl?appDist<=54:appDist<=46);
  if(!inRange){
    releaseDeckhandMusculo(s);
    if(s.torqueCtrl&&!s.torqueCtrl.isMusculo)s.torqueCtrl=null;
    return;
  }
  const sx=Math.max(0.25,(boat.beam||3.6)/3.6);
  const sz=Math.max(0.5,(boat.length||12)/12);
  const [hullZMin,hullZMax]=vesselHull(boat).bounds;
  const minSafeZ=(hullZMin+0.48)*sz+0.16;
  const maxSafeZ=(hullZMax-0.24)*sz-0.16;
  let wantHz=Math.max(minSafeZ,Math.min(maxSafeZ,s.z*sz));
  const maxSafeHalfX=Math.max(0.28,modelDeckWidth(boat,wantHz/sz)*sx-0.56);
  let wantHx=Math.max(-maxSafeHalfX,Math.min(maxSafeHalfX,s.x*sx));
  const masts=boat.modelId==='victory'?VICTORY_MASTS:Object.hasOwn(PROCEDURAL_DESIGNS,boat.modelId)?(PROCEDURAL_DESIGNS[boat.modelId]?.masts??[]):RIG_MASTS;
  // Keep standing watch stations cleanly clear of every mast spar so no sailor spawns or brakes against a mast cylinder.
  for(let mi=0;mi<masts.length;mi++){
    const m=masts[mi],mzM=m.z*sz,clearM=((m.radius??m.r??0.14)*sx)+0.52;
    const mdx=wantHx,mdz=wantHz-mzM,md=Math.hypot(mdx,mdz);
    if(md<clearM){
      const signX=mdx!==0?Math.sign(mdx):(s.x<0?-1:1);
      wantHx=Math.max(-maxSafeHalfX,Math.min(maxSafeHalfX,signX*Math.max(Math.abs(wantHx),clearM)));
    }
  }
  const samplers=createDeckTorqueSamplers(boat,{modelDeck,modelDeckWidth,vesselHull,vesselVerticalScale,masts,wetDeck:0.15});
  let deckSurf=samplers.sampleSurface(wantHx,wantHz);
  // Step standing watch posts gently inboard off steep extreme bow/stern sheer (>0.11 grade) onto flatter planking.
  if(deckSurf&&Math.abs((deckSurf.nz??0)/Math.max(0.2,deckSurf.ny??1))>0.11){
    const easedZ=Math.max(minSafeZ,Math.min(maxSafeZ,wantHz-Math.sign(wantHz)*0.65));
    const easedSurf=samplers.sampleSurface(wantHx,easedZ);
    if(Number.isFinite(easedSurf?.y)&&Math.abs(easedSurf.y-deckSurf.y)<=0.35){
      wantHz=easedZ;
      const easedHalfX=Math.max(0.28,modelDeckWidth(boat,wantHz/sz)*sx-0.56);
      wantHx=Math.max(-easedHalfX,Math.min(easedHalfX,wantHx));
      deckSurf=samplers.sampleSurface(wantHx,wantHz);
    }
  }
  let wantDeckY=Number.isFinite(deckSurf?.y)?deckSurf.y:0;
  // Never lift a crewmember standing under a covered lower deck/poop overhang onto the upper deck roof!
  if(Number.isFinite(s.position?.[1])&&Math.abs(wantDeckY-s.position[1])>0.55){
    releaseDeckhandMusculo(s);
    if(s.torqueCtrl&&!s.torqueCtrl.isMusculo)s.torqueCtrl=null;
    return;
  }
  // Keep standing watch stations cleanly back from BOTH downward cliffs AND upward >0.40 m vertical deck bulkheads!
  const stepFore = Math.abs(samplers.sampleSurface(wantHx, wantHz - 0.72).y - wantDeckY) > 0.40;
  const stepAft = Math.abs(samplers.sampleSurface(wantHx, wantHz + 0.72).y - wantDeckY) > 0.40;
  if(stepFore && !stepAft){
    const candZ = Math.min(maxSafeZ, wantHz + 0.75);
    const candSurf = samplers.sampleSurface(wantHx, candZ);
    if(Number.isFinite(candSurf?.y) && Math.abs(candSurf.y - wantDeckY) <= 0.35){
      wantHz = candZ; deckSurf = candSurf; wantDeckY = candSurf.y;
    }
  }else if(stepAft && !stepFore){
    const candZ = Math.max(minSafeZ, wantHz - 0.75);
    const candSurf = samplers.sampleSurface(wantHx, candZ);
    if(Number.isFinite(candSurf?.y) && Math.abs(candSurf.y - wantDeckY) <= 0.35){
      wantHz = candZ; deckSurf = candSurf; wantDeckY = candSurf.y;
    }
  }
  if(!s.torqueCtrl?.isMusculo){
    s._torquePrevRates={
      rollRate:boat.rollVelocity??0,pitchRate:boat.pitchVelocity??0,
      heaveVel:boat.heaveVelocity??0,leewayVel:boat.leewayVelocity??0,
      rollAccel:0,pitchAccel:0,heaveAccel:0,swayAccel:0,surgeAccel:0,
    };
    const tc=createMusculoController({
      actor:s,
      sex:s.sex==='female'?'female':'male',
      x:wantHx,z:wantHz,yaw:s.yaw??0,groundY:wantDeckY,
      allowDeck:true,noFallback:true,reserveSlots:4,
    });
    resetMusculoController(tc,{actor:s,x:wantHx,z:wantHz,yaw:s.yaw??0,groundY:wantDeckY,surface:deckSurf});
    if(tc.slot<0){s.torqueCtrl=null;return;}
    s.torqueCtrl=tc;
  }
  const tc=s.torqueCtrl;
  const tst=tc.state;
  const curDeckSurf=samplers.sampleSurface(tst.pos[0],tst.pos[2]);
  const curDeckY=Number.isFinite(curDeckSurf?.y)?curDeckSurf.y:wantDeckY;
  // Mutate s._torquePrevRates in-place inside computeShipInertialAcceleration so the 0.14s wooden-hull inertia filter persists!
  if(!s._torquePrevRates){
    s._torquePrevRates={
      rollRate:boat.rollVelocity??0,pitchRate:boat.pitchVelocity??0,
      heaveVel:boat.heaveVelocity??0,leewayVel:boat.leewayVelocity??0,
      rollAccel:0,pitchAccel:0,heaveAccel:0,swayAccel:0,surgeAccel:0,
    };
  }
  const inertial=computeShipInertialAcceleration(boat,[tst.pos[0],curDeckY,tst.pos[2]],s._torquePrevRates,dt);
  const dx=wantHx-tst.pos[0], dz=wantHz-tst.pos[2], dist=Math.hypot(dx,dz);
  const camAnchor=crewTrafficCameraAnchor(boat);
  const engagedCam=Number.isFinite(s.engageYaw);
  const camHardM=engagedCam?0.45:Math.max(CREW_CAMERA_HARD_M,0.78);
  const camUseCone=!engagedCam&&Boolean(camAnchor?.atHelmWatch);
  const liveCamClear=camAnchor
    ?crewCameraClearanceState(tst.pos[0],curDeckY+0.028,tst.pos[2],camAnchor,camHardM,camUseCone)
    :null;
  if(s._snapMusculo||Math.abs(wantDeckY-curDeckY)>0.45||(dist>3.8&&!tst.fallen)||(liveCamClear?.violated&&!s._musculoCameraSettled&&camAnchor?.atHelmWatch)){
    s._snapMusculo=false;
    resetMusculoController(tc,{x:wantHx,z:wantHz,yaw:s.yaw??0,groundY:wantDeckY,surface:deckSurf});
  }else if(liveCamClear?.inCylinder&&!engagedCam&&!tst.fallen){
    // Never allow a live musculo body's head/shoulder to clip inside the 1st-person lens cylinder:
    // guide pelvis smoothly toward the cleared deck station, or radially away from the lens if station is close.
    const pull=Math.min(1,dt*6.5);
    if(dist>0.12){
      tst.pos[0]+=dx*pull;
      tst.pos[2]+=dz*pull;
    }else if(camAnchor){
      const odx=tst.pos[0]-camAnchor.x,odz=tst.pos[2]-camAnchor.z,od=Math.hypot(odx,odz)||1;
      const push=Math.max(0,camHardM+0.08-od)*pull;
      tst.pos[0]+=(odx/od)*push;
      tst.pos[2]+=(odz/od)*push;
    }
  }
  s._musculoCameraSettled=true;
  const stationYaw=s.yaw??0;
  // Hold braced sea-legs cleanly at station on rolling waves; only trigger walking transitions with clean
  // distance hysteresis so watch crew never twitch-step 30 cm sideways mid-stride into a bulwark rail!
  const clearCamWalk=Boolean(liveCamClear?.violated&&dist>0.14);
  const wasWalking=tc.activeSkill==='walk'||tc.activeSkill==='run';
  const startWalkDist=clearCamWalk?0.14:((s.walk??0)>0.35?1.05:1.65);
  const stopWalkDist=clearCamWalk?0.08:0.45;
  const shouldWalk=wasWalking?(dist>stopWalkDist&&((s.walk??0)>0.15||dist>0.90||clearCamWalk)):(dist>startWalkDist||clearCamWalk);
  const cmdSpeed=shouldWalk?Math.min(1.25,Math.max(clearCamWalk?0.85:0.65,dist*0.95)):0;
  const desiredHeading=shouldWalk&&dist>0.35?Math.atan2(dx,dz):stationYaw;
  if(rt?.setActorSensors&&tc.slot>=0){
    const rollVib=Math.min(1,Math.abs(boat.rollVelocity??0)*0.8+Math.abs(boat.heaveVelocity??0)*0.35);
    const fireHeat=Math.max(0,Math.min(1,s.firePanic??0));
    const pain=Math.max(0,Math.min(1,1-(s.health??1)));
    rt.setActorSensors(tc.slot,{
      visHazard:Math.max(fireHeat,actionExtra?.swordPose!=null?0.8:0),
      deckVib:rollVib,
      tempSkin:fireHeat,
      painLevel:pain,
    });
  }
  stepMusculoController(tc,{
    actor:s,
    cmdSpeed,
    desiredHeading,
    gazeHeading:desiredHeading,
    gravity:inertial.gEffHull,
    seaSwell:0.20,
    sampleSurface:samplers.sampleSurface,
    sampleObstacle:samplers.sampleObstacle,
    ...(actionExtra||{}),
  },dt);
  void company;
}

function stepPlayerCaptainOnDeck(s,boat,dt){
  const pc=boat.playerCaptain;
  s.time=(s.time??0)+dt;
  s.climbPitch=0;
  s.brace+=(Number(crewDeckHazard(boat,s.observation.wind??0,s.intent==='brace'))-s.brace)*(1-Math.exp(-dt*8));
  if(pc.ashore){
    s.visible=false;
    s.walk=0;
    s.torqueCtrl=null;
    return s;
  }
  const sx=Math.max(0.25,(boat.beam||3.6)/3.6);
  const sz=Math.max(0.5,(boat.length||12)/12);
  if(pc.torqueCtrl?.state&&!pc.portraitStudio){
    s.torqueCtrl=pc.torqueCtrl;
    if(pc.torqueCtrl.isMusculo&&s.biometrics)setMusculoBio(pc.torqueCtrl,{actor:s});
    const tst=pc.torqueCtrl.state;
    const vScale=vesselVerticalScale(boat);
    s.x=tst.pos[0]/sx;
    s.z=tst.pos[2]/sz;
    const deckY=Number.isFinite(pc.y)?pc.y:crewDeckHeight(boat,s.z,s.x);
    const groundYm=(pc.torqueCtrl.isMusculo&&Number.isFinite(pc.torqueCtrl.lastGroundY))?pc.torqueCtrl.lastGroundY:deckY*vScale;
    s.navigationY=deckY;
    s._cachedDeckY=deckY;
    s.yaw=bipedPelvisHeading(tst);
    s.walk=Math.min(1,Math.hypot(tst.comVelWorld[0],tst.comVelWorld[2])/1.4);
    s.visible=!s.obliterated&&!pc.firstPerson;
    s.position.set([tst.pos[0],groundYm+.028,tst.pos[2]]);
    const sy=Math.sin(s.yaw/2),cy=Math.cos(s.yaw/2);
    s.rotation.set([0,sy,0,cy]);
    gltfTRS(s.transform,s.position,s.rotation,s.scale);
    return s;
  }
  s.torqueCtrl=null;
  const prevX=Number.isFinite(s.x)?s.x:pc.x;
  const prevZ=Number.isFinite(s.z)?s.z:pc.z;
  const dxM=(pc.x-prevX)*sx;
  const dzM=(pc.z-prevZ)*sz;
  const stepDist=Math.hypot(dxM,dzM);
  s.x=pc.x;
  s.z=pc.z;
  const deckY=Number.isFinite(pc.y)?pc.y:crewDeckHeight(boat,s.z,s.x);
  s.navigationY=deckY;
  s._cachedDeckY=deckY;
  const moving=stepDist>1e-4&&stepDist<4.0;
  if(moving)crewAdvanceWalk(s,stepDist);
  const lookYaw=pc.portraitStudio?(pc.viewYaw||0):Math.atan2(Math.sin(pc.viewYaw||0),-Math.cos(pc.viewYaw||0));
  const goalYaw=pc.portraitStudio?lookYaw:(moving?Math.atan2(dxM,dzM):lookYaw);
  s.yaw=pc.portraitStudio?lookYaw:crewTurnTowards(s.yaw??lookYaw,goalYaw,dt,moving?9.5:6.5);
  s.walk=pc.portraitStudio?0:(s.walk+(Number(moving)-s.walk)*(1-Math.exp(-dt*10)));
  s.visible=!s.obliterated&&!pc.firstPerson;
  s.position.set([s.x*sx,deckY*vesselVerticalScale(boat)+.028,s.z*sz]);
  const sy=Math.sin(s.yaw/2),cy=Math.cos(s.yaw/2);
  s.rotation.set([0,sy,0,cy]);
  gltfTRS(s.transform,s.position,s.rotation,s.scale);
  return s;
}

export function isCaptainActor(s){
  if(!s||s.indigenous)return false;
  return s.role==='Captain'||Boolean(s.roles?.includes('captain'))||s.role==='Capitán de Presidio'||s.role==='Captain of the Guard';
}
// The whole part of an actor's skin.w, which tells the shader whose body it is drawing: a man's, a woman's, or the
// captain's worn by a woman, whose painted beard is then painted out. `own` is a body of its batch's own sex.
export const crewBodyKind=(s,own)=>own?Number(s.sex==='female'):s.sex==='female'?2:0;
// The picture a company's group 0 names at bindings 13 and 14. The continuum binds it and never reads it: a texel.
function placeholderCaptainTexture(device){
  const texture=device.createTexture({label:'captain pigment (unread)',size:[1,1],format:'rgba8unorm-srgb',usage:(globalThis.GPUTextureUsage?.TEXTURE_BINDING??4)|(globalThis.GPUTextureUsage?.COPY_DST??2)});
  device.queue.writeTexture?.({texture},new Uint8Array([180,140,110,255]),{bytesPerRow:4},[1,1]);
  return texture;
}
// Every program a company is posed with, asked for once a device. Startup asks before it waits on anything, so they
// compile beside the ocean's; the first company to be made finds them compiling or done. People are drawn through the
// one continuum (js/crew-continuum-draw.js), whose programs are its own; their tools through the props' (js/gunnery-tools.js).
export function requestCrewPipelines({device,shader,format='rgba16float',samples=4,waterOptics=null}){
  return requestOnce(device,`crew ${format} ${samples}`,async()=>{
    const tools=requestGunneryToolPrograms({device,shader,format,samples});tools.catch(()=>{});
    const [poseBlendPipeline,clipPipeline,solver,arrowPipeline,turnPipeline]=await Promise.all([
      shader(CREW_POSE_BLEND,'crew pose blend').then(module=>device.createComputePipelineAsync({label:'crew pose blend',layout:'auto',compute:{module,entryPoint:'main'}})),
      createCrewClipPipeline(device,shader),
      // One solver for the device: every company and garrison on it is solved together.
      createCrewSolver(device,shader),
      createCrewArrowPipeline(device,shader),
      createCrewTurnPipeline(device,shader),
    ]);
    return {poseBlendPipeline,clipPipeline,solver,arrowPipeline,turnPipeline};
  });
}

// How far off, allowing for the lens, a company is still drawn. By then a person is a fifth of a pixel and thinned
// nearly to nothing; the GPU culls and thins everyone nearer.
export const CREW_CONTINUUM_SIGHT=6000;
// The youngest anyone who stands a post or works a ship is drawn: a roll that lists someone younger still mans the
// post with them, drawn as the youngest who would, and never with a child's proportions.
const CREW_POST_LEAST_AGE=16;
const hasFemaleCaptainBody=()=>CREW_CONTINUUM_BODIES.some(b=>b.id==='captain-female');
const femaleCaptainBodyId=()=>hasFemaleCaptainBody()?'captain-female':'villager-female';
// A person's age in years as the model knows it (the roll a port's posts are manned from gives each soul's), for the
// order's age bits; 0 where no model says, and the stand then draws a hand, soldier or mate of working age.
const crewContinuumAge=(s,dateMs=null)=>{
  if(Number.isFinite(s?.birthDateMs)&&Number.isFinite(dateMs)){
    const liveAge=ageFromBirthDate(s.birthDateMs,dateMs,s.soul?.age??28);
    return Math.min(127,Math.max(CREW_POST_LEAST_AGE,liveAge));
  }
  const age=s.soul?.age;
  return Number.isFinite(age)&&age>0?Math.min(127,Math.max(CREW_POST_LEAST_AGE,Math.round(age))):0;
};
// What the cut is told of a person: cut finer while hurt, falling or speaking, their own age where the model knows it,
// and an optional stable 23-bit face/speaker identity (so CrewFaceUniform targets the exact speaking individual).
const crewContinuumOrder=(s,dateMs=null)=>{
  const important=s.casualtyState==='wounded'||s.casualtyState==='fallen'||s.pendingWounds?.length||s.stuckArrows?.length||(s.knockdownTimer??0)>0||Boolean(s.faceSpeaking);
  const idWord=Number.isInteger(s.faceIdentity)&&s.faceIdentity>=0?(((s.faceIdentity+1)&0x7fffff)<<CREW_CONTINUUM_IDENTITY_SHIFT):0;
  return ((important?CREW_CONTINUUM_ORDER_IMPORTANT:0)|(crewContinuumAge(s,dateMs)<<CREW_CONTINUUM_AGE_SHIFT)|idWord)>>>0;
};
// The bodies a company or garrison wears, and the programs that cut and draw them. People are drawn through nothing
// else: a body that is not baked fails the load, naming its missing files and how to bake them.
function loadCrewContinuum({device,shader,format,samples,waterOptics},ids){
  return Promise.all([loadCrewContinuumBodies(device,ids),requestCrewContinuumPipelines({device,shader,format,samples,waterOptics})])
    .then(([bodies,pipelines])=>{
      if(bodies.some(body=>body.standIn.animator.joints.length!==CREW_JOINT_COUNT))throw Error(`Crew expects the prepared ${CREW_JOINT_COUNT}-joint rigs`);
      return {bodies,pipelines};
    });
}

export async function createCrew({device,frameUBO,hullUBO,transView,skyView,sampClamp,envCubeView,sunVisBuf,shadows,wetness,shader,format='rgba16float',samples=4,shared=null,modelId='nina',waterOptics=null,crewCulture=null}) {
  const B=GPUBufferUsage,state=createCompany(undefined,modelId,{fullWatch:true,crewCulture});
  // Built now, at loading, rather than the first time anyone has to step aside.
  crewDeckField({modelId,...requirePlayableShipModel(modelId).runtime});
  const buffer=(label,data,usage)=>{const b=device.createBuffer({label,size:data.byteLength,usage:usage|B.COPY_DST});device.queue.writeBuffer(b,0,data);return b;};
  // Authentic 1550 mariner attire for all European ship hands (never medieval village skirts aboard caravels);
  // Old Kingdom Ancient Nile vessels wear sculpted Egyptian schenti & kalasiris bodies;
  // load BOTH male and female captain meshes so toggling captain gender switches physical 3D body live at 60 FPS!
  const isEgyptian=state.crewCulture==='ancient-egypt';
  const capMaleId=isEgyptian?'egyptian-male':state.indigenousAttire?'caribbean-male':'captain';
  const capFemaleId=isEgyptian?'egyptian-female':state.indigenousAttire?'caribbean-female':femaleCaptainBodyId();
  const continuumIds=[...(isEgyptian?['egyptian-male','egyptian-female']:state.indigenousAttire?['caribbean-male','caribbean-female']:['sailor-male','sailor-male']),capMaleId,capFemaleId];
  const [requested,{bodies,pipelines}]=await Promise.all([requestCrewPipelines({device,shader,format,samples,waterOptics}),loadCrewContinuum({device,shader,format,samples,waterOptics},continuumIds)]);
  const captainTexture=shared?.captainTexture??placeholderCaptainTexture(device);
  // The crew's group 0 names the captain's picture (bindings 13 and 14); the continuum binds it and never reads it.
  const captainTexView=shared?.captainTexView??captainTexture.createView();
  const captainSampler=shared?.captainSampler??device.createSampler({label:'captain pigment',magFilter:'linear',minFilter:'linear',mipmapFilter:'linear',addressModeU:'repeat',addressModeV:'repeat',maxAnisotropy:8});
  const poseBlendPipeline=shared?.poseBlendPipeline??requested.poseBlendPipeline;
  const clipPipeline=shared?.clipPipeline??requested.clipPipeline;
  const solver=requested.solver;
  const arrowPipeline=shared?.arrowPipeline??requested.arrowPipeline;
  const turnPipeline=shared?.turnPipeline??requested.turnPipeline;
  // Each body is posed on its own rig, with its own bind pose, and cut and drawn from its own streams, held once a
  // device and shared by the fleet.
  const pairModels=[bodies[0].standIn,bodies[1].standIn];
  const captainBodies=[bodies[2],bodies[3]];
  const captainModels=[bodies[2].standIn,bodies[3].standIn];
  const moistureProbeAlignOffset=Math.max(0,Math.min(wetness.crewOffset,Math.max(0,(wetness.probeCount??1)-1))&~31);
  const moistureByteOffset=moistureProbeAlignOffset*8;
  const captainCapacity=Math.max(1,state.crew.filter(isCaptainActor).length);
  // A vessel has two batches of bodies, by sex. Both batches reserve captain capacity at the end so
  // live Female <-> Male customization swaps the captain's sculpted 3D body seamlessly without rebuilding buffers.
  const batches=pairModels.map((model,i)=>{
    const capBody=captainBodies[i],capModel=captainModels[i];
    const ofSex=state.crew.filter(s=>s.sex===(i?'female':'male')),hands=ofSex.filter(s=>!isCaptainActor(s)),captains=ofSex.filter(isCaptainActor);
    const people=[...hands,...captains];
    const slotCapacity=Math.max(1,hands.length+captainCapacity);
    for(const s of hands)s.walkClipDuration=model.animator.clips.get('Walk').duration;
    for(const s of captains)s.walkClipDuration=capModel.animator.clips.get('Walk').duration;
    // A one-person company legitimately has no actors in one sex batch.
    // Bind valid storage buffers, but submit no phantom instance for that batch.
    const poses=new Float32Array(slotCapacity*CREW_JOINT_COUNT*16),actors=new Float32Array(slotCapacity*CREW_ACTOR_FLOATS),actorsU32=new Uint32Array(actors.buffer);
    const genomesData=new Uint32Array(slotCapacity*HUMAN_GENOME_WORDS);
    for(let k=0;k<people.length;k++){
      const s=people[k];
      let g=s.soul?.genome??s.genome??null;
      if(!g){
        const idKey=String(s.identityId??s.id??k);
        const pool=isEgyptian
          ?(((s.crewIndex??k)%6===4)?'west_central_african':'nile_egyptian')
          :state.indigenousAttire?'caribbean_taino'
          :(idKey==='duarte'||idKey==='ines'||idKey==='leonor')?'west_central_african'
          :(idKey==='catarina'||idKey==='rui'||idKey==='isabel')?'northern_european'
          :'iberian_atlantic';
        const pid=(s.soul&&Number.isInteger(s.soul.id))?s.soul.id:((s.crewIndex??k)+101);
        g=sampleFounderHumanGenome(pool,(isEgyptian?2550:1550)+(i*977),{sexXY:s.sex!=='female',personId:pid});
      }
      s.genome=g;
      s.biometrics=expressHumanPhenotype(g,{ageYears:s.soul?.age??28,activity:0.75});
      packHumanGenome(g,genomesData,k*HUMAN_GENOME_WORDS);
    }
    const genomesBuf=buffer('crew genomes',genomesData,B.STORAGE);
    const bones=buffer('crew joints',poses,B.STORAGE),actor=buffer('crew transforms',actors,B.STORAGE);
    // Two solved poses per sailor, and how far along the way from one to the other each is.
    const blends=new Float32Array(slotCapacity*2);
    const solved=device.createBuffer({label:'crew solved poses',size:poses.byteLength*2,usage:B.STORAGE|B.COPY_DST}),blend=buffer('crew pose blends',blends,B.STORAGE);
    const poseBlendGroup=device.createBindGroup({label:'crew pose blend',layout:poseBlendPipeline.getBindGroupLayout(0),entries:[solved,blend,bones].map((resource,binding)=>({binding,resource:{buffer:resource}}))});
    const clip=createCrewClipBatch(device,clipPipeline,model,bones,slotCapacity);
    // The captain's body is built on its own rig, so far off its joints come from its own baked clips.
    const captainClip=createCrewClipBatch(device,clipPipeline,capModel,bones,slotCapacity);
    const turn=createCrewTurnBatch(device,turnPipeline,model,bones,slotCapacity);
    // Anyone near enough to see what their hands are at is solved on the GPU, into the two poses they are shown between.
    const solve=createCrewSolveBatch(device,solver,model,solved,slotCapacity),captainSolve=createCrewSolveBatch(device,solver,capModel,solved,slotCapacity);
    const mainResources=[{buffer:frameUBO},{buffer:hullUBO},{buffer:bones},{buffer:actor},transView,sampClamp,envCubeView,{buffer:sunVisBuf},{buffer:wetness.state,offset:moistureByteOffset},skyView,{binding:13,resource:captainTexView},{binding:14,resource:captainSampler}];
    // What is drawn from this batch's storage: its own people, then the captain, each a run of its slots and one
    // batch of the cut, reading the same joints and actors.
    const batchSex=i?'female':'male';
    const handPart={model,first:0,people:hands,body:bodies[i]};
    const captainPart={model:capModel,first:hands.length,people:captains,body:capBody};
    if(handPart.people.length)handPart.continuum=createCrewContinuumBatch({device,pipelines,body:handPart.body,capacity:handPart.people.length,first:0,samples,frame:frameUBO,hull:hullUBO,bones,actor,main:mainResources,shadows,genomes:genomesBuf,sex:batchSex});
    captainPart.continuum=createCrewContinuumBatch({device,pipelines,body:captainPart.body,capacity:captainCapacity,first:hands.length,samples,frame:frameUBO,hull:hullUBO,bones,actor,main:mainResources,shadows,genomes:genomesBuf,sex:batchSex});
    const parts=[handPart,captainPart];
    return {model,captainModel:capModel,body:bodies[i],captainBody:capBody,handPeople:[...hands],people,hands:hands.length,parts,captainPart,poses,actors,actorsU32,genomesData,bones,actor,genomesBuf,mainResources,solved,blend,blends,poseBlendGroup,clip,captainClip,turn,solve,captainSolve};
  });
  const everyPart=batches.flatMap(b=>b.parts);
  // What their hands hold, and the arrows in them: pieces of the props' atlas, cut and lit as this vessel's people are.
  const gunTools=await createGunneryTools({device,frameUBO,hullUBO,transView,skyView,sampClamp,envCubeView,sunVisBuf,shadows,shader,format,samples,waterOptics});
  // An arrow in a body is placed on the GPU from the joints that body is drawn with.
  const placeOf=new Map();
  for(const b of batches){
    b.arrows=createCrewArrowBatch(device,arrowPipeline,b.bones,b.actor,gunTools.tubes,GUNNERY_TOOL_ARROWS);
    b.people.forEach((s,i)=>placeOf.set(s,{b,i,animator:(i<b.hands?b.model:b.captainModel).animator}));
  }
  let enabled=true,drawEnabled=false,posed=false,poseFrame=0,liveDateMs=CAPTAIN_DEFAULT_EPOCH_MS;
  // Whether the company is drawn at all from where the camera is.
  const inSight=(boat,camera)=>!(crewCompanyDistance(boat,camera)/crewLensZoom(camera)>CREW_CONTINUUM_SIGHT);
  // Each part's cut is told who is drawn and how, at the scene's pixel error, every frame the company is shown.
  const orderAt=s=>crewContinuumOrder(s,liveDateMs);
  const orderCut=()=>{for(const part of everyPart)part.continuum?.update(part.people,orderAt,true);};
  function syncCaptainAppearance(profile,{dateMs=liveDateMs}={}){
    if(Number.isFinite(dateMs))liveDateMs=dateMs;
    const cap=state.crew.find(isCaptainActor);
    if(!cap||!profile)return null;
    const prevSex=cap.sex;
    const res=applyCaptainProfileToActor(cap,profile,liveDateMs);
    if(cap.sex!==prevSex)posed=false;
    for(let bi=0;bi<batches.length;bi++){
      const b=batches[bi];
      const wantsHere=cap.sex===(bi?'female':'male');
      b.people=wantsHere?[...b.handPeople,cap]:[...b.handPeople];
      b.captainPart.people=wantsHere?[cap]:[];
      if(wantsHere){
        cap.walkClipDuration=b.captainModel.animator.clips.get('Walk').duration;
        cap.posedOnce=false;
        placeOf.set(cap,{b,i:b.hands,animator:b.captainModel.animator});
        if(cap.genome&&b.genomesData&&b.genomesBuf){
          packHumanGenome(cap.genome,b.genomesData,b.hands*HUMAN_GENOME_WORDS);
          device.queue.writeBuffer(b.genomesBuf,b.hands*HUMAN_GENOME_WORDS*4,b.genomesData,b.hands*HUMAN_GENOME_WORDS,HUMAN_GENOME_WORDS);
        }
        const offset=b.hands*CREW_ACTOR_FLOATS;
        b.actors.set(cap.transform,offset);
        b.actors.set(cap.shirt,offset+16);
        b.actors.set(cap.trousers,offset+20);
        b.actors.set(cap.skin,offset+24);
        b.actors.set(cap.hair,offset+28);
        b.actors.set(cap.face,offset+32);
        b.actors[offset+35]=packCrewFaceW(cap.face[3],cap.compMask??0,Boolean(cap.indigenous));
        b.actors[offset+27]=crewBodyKind(cap,b.captainBody?.manifest?.sex===cap.sex);
        b.actors[offset+19]=!cap.visible?1.0:0;
        b.actors[offset+31]=(cap.dress??0)/DRESS_MASK_SCALE;
        device.queue.writeBuffer(b.actor,offset*4,b.actors,offset,CREW_ACTOR_FLOATS);
      }
      b.captainPart.continuum?.update(b.captainPart.people,orderAt,true);
    }
    return res;
  }
  function syncAges(dateMs){
    if(!Number.isFinite(dateMs))return;
    liveDateMs=dateMs;
    for(const s of state.crew){
      if(!Number.isFinite(s.birthDateMs))continue;
      const age=ageFromBirthDate(s.birthDateMs,dateMs,s.soul?.age??28);
      if(s.soul)s.soul.age=age;
    }
  }
  return {state,assets:{poseBlendPipeline,clipPipeline,turnPipeline,arrowPipeline,captainTexture,captainTexView,captainSampler},
    // The finest cut is each body whole; what is drawn of it is the GPU's to choose.
    triangles:everyPart.reduce((n,part)=>n+part.body.triangles*part.people.length,0),
    get posed(){return posed;},
    joints:CREW_JOINT_COUNT,
    order(boat,id){return issueCaptainOrder(state,boat,id);},
    syncCaptainAppearance,
    syncAges,
    // A paused frame moves nobody, but the camera and the crew and ship toggles still apply.
    refreshDraw(boat,camera=null){
      drawEnabled=boat.crew!==false&&boat.showProw&&inSight(boat,camera)&&state.crew.some(s=>s.visible);
      if(drawEnabled&&posed)orderCut();
    },
    update(boat,dt,wind,camera=null){
      enabled=boat.crew!==false;drawEnabled=enabled&&boat.showProw&&inSight(boat,camera)&&state.crew.some(s=>s.visible);
      if(!drawEnabled)releaseCompanyMusculo(state);
      stepCompany(state,boat,dt,wind,camera,drawEnabled);
      drawEnabled=enabled&&boat.showProw&&inSight(boat,camera)&&state.crew.some(s=>s.visible);
      if(!drawEnabled){
        releaseCompanyMusculo(state);
        gunTools.update(state,boat,false);
        for(const b of batches){b.arrows.begin();b.arrows.upload();}
        // Hidden rendering does not turn a seated body's moisture samples back
        // into standing-height probes or change its physical rowing attendance.
        if(Object.hasOwn(ROWING_DESIGNS,modelId))for(const b of batches){b.solve.begin();b.captainSolve?.begin();for(const part of b.parts)for(const s of part.people)if(s.seatedPose)poseCrewWork((part.model===b.captainModel?b.captainSolve:b.solve).recorder,s,boat);}
        return;
      }
      posed=true;poseFrame++;
      const fpCamAnchor=crewTrafficCameraAnchor(boat);
      for(const b of batches){
        b.clip.begin(b.people.length);b.captainClip?.begin(b.people.length);b.solve.begin();b.captainSolve?.begin();
        for(let i=0;i<b.people.length;i++){
          // The captain's slots follow the hands', and are solved on the captain's own rig.
          const s=b.people[i],own=i<b.hands,a=own?b.model.animator:b.captainModel.animator,clips=own?b.clip:b.captainClip,solve=own?b.solve:b.captainSolve;
          s.poseElapsed=(s.poseElapsed??0)+dt;
          // A wound or a fall shows at once. Anyone not on show keeps their slot until they are.
          const apparent=crewApparentDistance(s.position,boat,camera);
          // A man in the water, or anyone far off, is posed on the GPU from a baked clip and solved for no further.
          let baked=crewBakedPose(apparent,s);
          if(baked==='walk')clips.set(i,s.time,s.walkTime,s.walk);
          else if(!baked||!clips.loop(i,baked,crewAfloatSeconds(s))){baked=null;clips.off(i);}
          const clipOnly=Boolean(baked);
          // Coming back within reach of their own pose, they take it at once.
          // Actively rowing oarsmen solve every frame so torso lean & hand-loom IK stay silky-smooth in lockstep with the blades.
          const activeRowing=Boolean(s.seatedPose&&(s.seatedPose.effort??0)>0);
          const snap=!s.posedOnce||s.pendingWounds?.length||(s.knockdownTimer??0)>0||(s.clipOnly&&!clipOnly);
          s.clipOnly=clipOnly;
          if(clipOnly)s.posedOnce=true;
          const interval=(snap||activeRowing)?1:crewPoseInterval(apparent);
          s.poseAge=(s.poseAge??i)+1;
          const due=crewPoseDue(s,clipOnly,snap,interval);
          if(due){
            s.posedOnce=true;s.poseAge=0;crewPoseSolved(s);
            // The older of the two solved poses is the one to replace.
            s.poseSlot=1-(s.poseSlot??0);
            // A shot that has just struck him is matched to a bone on a skeleton posed here, this once.
            if(s.pendingWounds?.length)resolveCrewWoundsOnSkeleton(a,s,boat);
            // His pose is written down for the GPU to solve. Only if there were no room to write it is it solved here.
            if(!solve.add(i,s,boat,s.poseElapsed,i*2+s.poseSlot,{snap})){
              a.sample('Idle',s.time,'Walk',s.walkTime,s.walk);
              if(s.brace>.001 && !(s.job?.rung>0))a.blend('Brace',s.time,s.brace);
              poseCrewWork(a,s,boat);
              applyCrewRealism(a,s,boat,s.poseElapsed);
              applyCrewWounds(a,s);
              device.queue.writeBuffer(b.solved,(i*2+s.poseSlot)*CREW_JOINT_COUNT*64,a.palette);
              if(snap)device.queue.writeBuffer(b.solved,(i*2+1-s.poseSlot)*CREW_JOINT_COUNT*64,a.palette);
            }
            s.poseElapsed=0;
          }
          b.blends[i*2]=Math.min(1,(s.poseAge+1)/interval);b.blends[i*2+1]=s.poseSlot??0;
          const offset=i*CREW_ACTOR_FLOATS;
          b.actors.set(s.transform,offset);
          const isLivingSwimmer=Boolean(s.overboard?.inWater&&s.overboard?.alive);
          const woundAmt=isLivingSwimmer
            ?(s.overboard.wounded?0.45:0)
            :s.casualtyState==='fallen'?1.0:s.casualtyState==='wounded'?Math.max(0.45,Math.min(0.95,s.woundSeverity??(1-(s.health??0.5)))):0;
          const scorchAmt=Math.max(0,Math.min(0.95,s.scorchAmount??(!isLivingSwimmer&&s.casualtyState==='fallen'?0.35:s.casualtyState==='wounded'?0.18:0)));
          const bandageSeed=(!isLivingSwimmer&&(s.casualtyState==='wounded'||s.casualtyState==='fallen'))?(0.06+(((s.crewIndex??i)*0.37)%0.32)):0;
          const shirt=(!isLivingSwimmer&&s.casualtyState==='fallen')
            ?[s.shirt[0]*0.55+0.20,s.shirt[1]*0.32,s.shirt[2]*0.32]
            :(s.casualtyState==='wounded'||(isLivingSwimmer&&s.overboard.wounded))
              ?[s.shirt[0]*0.78+0.12,s.shirt[1]*0.62,s.shirt[2]*0.62]
              :s.shirt;
          b.actors.set(shirt,offset+16);b.actors.set(s.trousers,offset+20);b.actors.set(s.skin,offset+24);b.actors.set(s.hair,offset+28);
          const bodyMatchesSex=own?(b.body?.manifest?.sex===s.sex||Boolean(state.indigenousAttire)):(b.captainBody?.manifest?.sex===s.sex);
          b.actors.set(s.face,offset+32);b.actors[offset+35]=packCrewFaceW(s.face[3],s.compMask??0,Boolean(s.indigenous));b.actors[offset+27]=crewBodyKind(s,bodyMatchesSex)+bandageSeed;
          // Fractional part of shirt.w (< 0.5) carries wound severity to the crew shader.
          // Hide any non-captain deckhand whose live rendered torso is inside the 1st-person lens near-plane (< 0.88 m;
          // 0.40 m when directly engaged in dialogue so an interlocutor stays visible up close), OR crowding the
          // Captain Identity & Appearance portrait studio preview (< 2.8 m from the captain's live deck position).
          let hideLensClip=false;
          if(s.visible&&!isCaptainActor(s)){
            const px=s.torqueCtrl?.state?.pos?.[0]??s.position[0];
            const py=s.torqueCtrl?.state?.pos?.[1]??s.position[1];
            const pz=s.torqueCtrl?.state?.pos?.[2]??s.position[2];
            if(fpCamAnchor&&Math.abs(py-fpCamAnchor.y)<=1.25){
              const minR=Number.isFinite(s.engageYaw)?0.40:0.88;
              if(Math.hypot(px-fpCamAnchor.x,pz-fpCamAnchor.z)<minR)hideLensClip=true;
            }
            if(!hideLensClip&&boat.playerCaptain?.portraitStudio){
              const capRef=state.crew.find(isCaptainActor);
              const cx=capRef?.position?.[0],cz=capRef?.position?.[2];
              if(Number.isFinite(cx)&&Number.isFinite(cz)&&Math.hypot(px-cx,pz-cz)<2.8)hideLensClip=true;
            }
          }
          b.actors[offset+19]=(!s.visible||hideLensClip)?1.0:(woundAmt*0.45);
          // trousers.w carries soot/scorch (< 0.45).
          b.actors[offset+23]=scorchAmt*0.42;
          const localMoistureBase=(wetness.crewOffset-moistureProbeAlignOffset)+(s.crewIndex??state.crew.indexOf(s))*4;
          b.actorsU32[offset+31]=packCrewMoistureAndDressU32(localMoistureBase,s.dress??0);
        }
        device.queue.writeBuffer(b.blend,0,b.blends);device.queue.writeBuffer(b.actor,0,b.actors);b.clip.upload();b.captainClip?.upload();b.solve.upload();b.captainSolve?.upload();b.turn.update(b.people);
      }
      orderCut();
      // After posing, so an arrow's bone is this frame's.
      gunTools.update(state,boat,true);
      for(const b of batches)b.arrows.begin();
      for(const {sailor,arrow,record} of gunTools.placed){const at=placeOf.get(sailor);if(at)at.b.arrows.add(record,at.i,at.animator,arrow);}
      for(const b of batches)b.arrows.upload();
    },
    // Before anything draws them: every joint of every sailor, on the way to their newest pose.
    encodePose(pass){
      if(!drawEnabled)return;
      for(const b of batches)if(b.people.length){b.solve.encode(pass);b.captainSolve?.encode(pass);}
      pass.setPipeline(poseBlendPipeline);
      for(const b of batches)if(b.people.length){pass.setBindGroup(0,b.poseBlendGroup);pass.dispatchWorkgroups(Math.ceil(b.people.length*CREW_JOINT_COUNT/64));}
      for(const b of batches)if(b.people.length){b.clip.encode(pass);b.captainClip?.encode(pass);}
      for(const b of batches)if(b.people.length)b.turn.encode(pass);
      // Last, from the joints everybody will be drawn with; then the tools stood from those arrows and their hands' work.
      for(const b of batches)b.arrows.encode(pass);
      gunTools.encode(pass);
      for(const part of everyPart)part.continuum?.encodeSelect(pass);
    },
    // Under water, through the water's own capture: the far bodies the shadow list already holds, and the tools' coarse cut.
    drawSubmerged(pass,above=false){
      if(!drawEnabled)return;
      for(const part of everyPart)part.continuum?.drawSubmerged(pass,above);
      gunTools.drawSubmerged(pass,above);
    },
    // Sailors are opaque, with the opaque scene.
    drawOpaque(pass){
      if(!drawEnabled)return;
      for(const part of everyPart)part.continuum?.drawOpaque(pass);
      gunTools.draw(pass);
    },
    drawShadow(pass){
      if(!drawEnabled)return;
      for(const part of everyPart)part.continuum?.drawShadow(pass);
      gunTools.drawShadow(pass);
    },
    // For the continuum census: each part's indirect draws.
    continuumDraws(){return drawEnabled?[...everyPart.flatMap(part=>part.continuum?.continuumDraws()??[]),...gunTools.continuumDraws()]:[];},
    status(){return state.crew.length&&!state.crew.some(s=>s.visible)?hasExtendedCrewModel(modelId)?'Crew hidden':'Crew needs a larger deck':companyStatus(state);},
    destroy(){
      releaseCompanyMusculo(state);
      gunTools.destroy();
      if(!shared)captainTexture?.destroy?.();
      for(const part of everyPart)part.continuum?.destroy();
      for(const b of batches){for(const resource of [b.bones,b.actor,b.genomesBuf,b.solved,b.blend])resource?.destroy();b.clip.destroy();b.captainClip?.destroy();b.turn.destroy();b.solve.destroy();b.captainSolve?.destroy();b.arrows.destroy();}
    },
  };
}

// The works a board stands and the walls it rings its seat with (js/fort-plan.js portPostBuildings): the only posts a
// port mans. Whoever else is ashore is a person of its board's model (js/board-folk.js).
export const FORTIFICATION_PREFAB_IDS = Object.freeze(['city_fort', 'city_battery', 'city_watchtower', ...CIRCUIT_PREFAB_IDS]);

let cachedIndigenousModels = new WeakMap();

export const INDIGENOUS_ARCHETYPE_IDS = Object.freeze(['algonquian', 'caribbean', 'maya', 'andean']);

export function indigenousArchetypeForCulture(cultureId) {
  if (cultureId === 'abenaki-algonquian' || cultureId === 'mid-atlantic-algonquian') return 'algonquian';
  if (cultureId === 'maya-mesoamerica-coast') return 'maya';
  if (cultureId === 'pacific-indigenous-coast') return 'andean';
  return 'caribbean';
}

// Colonial 1550 optional groom piece masks (bits 5..10 -> pieces 6..11, exact in float32 when divided by DRESS_MASK_SCALE).
export const COLONIAL_HAIR_CROPPED = 1 << 5;
export const COLONIAL_HAIR_WAVY = 1 << 6;
export const COLONIAL_BEARD_POINTED = 1 << 7;
export const COLONIAL_BEARD_MARINER = 1 << 8;
export const COLONIAL_BEARD_TERCIO = 1 << 9;
export const COLONIAL_CAPTAIN_BUN = 1 << 10;

export const COLONIAL_FEMALE_BUN = 1 << 5;
export const COLONIAL_FEMALE_COIF = 1 << 6;
export const COLONIAL_FEMALE_WAVY = 1 << 7;

const COLONIAL_MALE_LOOKS = Object.freeze([
  COLONIAL_HAIR_CROPPED | COLONIAL_BEARD_MARINER,
  COLONIAL_HAIR_WAVY | COLONIAL_BEARD_POINTED,
  COLONIAL_HAIR_CROPPED,
  COLONIAL_HAIR_CROPPED | COLONIAL_BEARD_TERCIO,
  COLONIAL_BEARD_MARINER,
  COLONIAL_HAIR_WAVY,
  COLONIAL_HAIR_WAVY | COLONIAL_BEARD_TERCIO,
  COLONIAL_BEARD_POINTED,
  COLONIAL_HAIR_CROPPED | COLONIAL_BEARD_POINTED,
  0,
]);

const COLONIAL_SOLDIER_LOOKS = Object.freeze([
  COLONIAL_HAIR_CROPPED | COLONIAL_BEARD_TERCIO,
  COLONIAL_HAIR_CROPPED | COLONIAL_BEARD_POINTED,
  COLONIAL_BEARD_TERCIO,
  COLONIAL_HAIR_WAVY | COLONIAL_BEARD_POINTED,
  COLONIAL_HAIR_CROPPED,
  COLONIAL_HAIR_CROPPED | COLONIAL_BEARD_MARINER,
  COLONIAL_BEARD_POINTED,
  COLONIAL_HAIR_WAVY | COLONIAL_BEARD_TERCIO,
]);

const COLONIAL_FEMALE_LOOKS = Object.freeze([
  COLONIAL_FEMALE_COIF,
  COLONIAL_FEMALE_BUN,
  COLONIAL_FEMALE_WAVY,
  COLONIAL_FEMALE_COIF,
  COLONIAL_FEMALE_BUN,
]);

const COLONIAL_CAPTAIN_MALE_LOOKS = Object.freeze([
  COLONIAL_HAIR_WAVY | COLONIAL_BEARD_POINTED,
  COLONIAL_HAIR_CROPPED | COLONIAL_BEARD_TERCIO,
  COLONIAL_HAIR_WAVY | COLONIAL_BEARD_MARINER,
  COLONIAL_BEARD_POINTED,
]);

function groomHashPick(list, index, salt = 0) {
  let v = Math.imul((index | 0) + 1, 0x9e3779b1) ^ Math.imul((salt | 0) + 1, 0x85ebca6b);
  v = Math.imul(v ^ (v >>> 15), 0x2c1b3c6d);
  const u = (v ^ (v >>> 13)) >>> 0;
  return list[u % list.length];
}

export function colonialGroomMask(sex, index = 0, { isCaptain = false, isSoldier = false } = {}) {
  if (isCaptain) {
    return sex === 'female' ? COLONIAL_CAPTAIN_BUN : groomHashPick(COLONIAL_CAPTAIN_MALE_LOOKS, index, 11);
  }
  if (sex === 'female') {
    return groomHashPick(COLONIAL_FEMALE_LOOKS, index, isSoldier ? 7 : 3);
  }
  return groomHashPick(isSoldier ? COLONIAL_SOLDIER_LOOKS : COLONIAL_MALE_LOOKS, index, isSoldier ? 5 : 1);
}

export function loadGroomPackGLB(bytes) {
  const asset = readGLB(bytes), g = asset.json, pieces = {};
  for (const mesh of g.meshes ?? []) {
    const p = mesh?.primitives?.[0];
    if (!mesh?.name || !p) continue;
    const a = p.attributes;
    const positions = gltfAccessor(asset, a.POSITION);
    const normals = gltfAccessor(asset, a.NORMAL);
    const colors = gltfAccessor(asset, a.COLOR_0);
    // Each piece at its full detail; any levels its file still carries (extras.crewLevels) served the retired ladder.
    const nearIndices = Uint32Array.from(gltfAccessor(asset, p.indices));
    pieces[mesh.name] = Object.freeze({
      name: mesh.name,
      vertexCount: positions.length / 3,
      positions,
      normals,
      colors,
      nearIndices,
    });
  }
  return Object.freeze({ pieces: Object.freeze(pieces) });
}

const REF_GROOM_HEAD = Object.freeze({
  topY: 1.7693,
  chinY: 1.5241,
  headH: 1.7693 - 1.5241,
  cranRx: 0.095,
  cranCz: -0.010,
  cranRz: 0.114,
  noseY: 1.6035,
  noseZ: 0.1145,
  jawRx: 0.0527,
  lipZ: 0.0937,
});

function clampRange(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function concatIndexArrays(a, b) {
  const out = new Uint32Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export function measureCrewHeadLandmarks(baseModel) {
  const a = baseModel.animator;
  a.sample(null, 0);
  const slotMap = Object.fromEntries(a.joints.map((nodeIdx, slotIdx) => [a.names[nodeIdx], slotIdx]));
  const headSlot = slotMap.head ?? CREW_SLOT.head;
  // The body's neck is skinned to neck_01 alone; neck_02 above it carries no skin. Beards and hair that hang to
  // the neck take the same joints as the skin under them, so they keep to it however the neck is posed.
  const neckSlot = slotMap.neck_01 ?? CREW_SLOT.neck_01;
  const spine3Slot = slotMap.spine_03 ?? CREW_SLOT.spine_03;
  const hpY = a.world[a.joints[headSlot]]?.[13] ?? 1.58;
  const neckY = a.world[a.joints[neckSlot]]?.[13] ?? 1.45;
  const spine3Y = a.world[a.joints[spine3Slot]]?.[13] ?? 1.28;

  const count = baseModel.vertices.byteLength / 60;
  const vf = new Float32Array(baseModel.vertices.buffer, baseModel.vertices.byteOffset, count * 15);
  const vu = new Uint16Array(baseModel.vertices.buffer, baseModel.vertices.byteOffset, count * 30);
  const pal = a.palette;

  const hd = [];
  const chestPts = [];
  const rawJawSamples = [];
  for (let i = 0; i < count; i++) {
    const fOff = i * 15, uOff = i * 30;
    const vx = vf[fOff], vy = vf[fOff + 1], vz = vf[fOff + 2];
    let px = 0, py = 0, pz = 0, headW = 0, neckW = 0, spine3W = 0;
    for (let k = 0; k < 4; k++) {
      const slot = vu[uOff + 18 + k];
      const w = vf[fOff + 11 + k];
      if (w <= 0) continue;
      const m = slot * 16;
      px += w * (pal[m] * vx + pal[m + 4] * vy + pal[m + 8] * vz + pal[m + 12]);
      py += w * (pal[m + 1] * vx + pal[m + 5] * vy + pal[m + 9] * vz + pal[m + 13]);
      pz += w * (pal[m + 2] * vx + pal[m + 6] * vy + pal[m + 10] * vz + pal[m + 14]);
      if (slot === headSlot) headW += w;
      else if (slot === neckSlot) neckW += w;
      else if (slot === spine3Slot) spine3W += w;
    }
    if (headW > 0.45) hd.push([px, py, pz]);
    if (spine3W > 0.25 && py > neckY - 0.13 && py < neckY - 0.03) chestPts.push([px, py, pz]);
    if ((headW + neckW) > 0.35 && py > neckY - 0.05 && py < hpY + 0.06) {
      rawJawSamples.push([px, py, pz, headW, neckW, spine3W]);
    }
  }

  if (!hd.length) {
    return {
      headSlot, neckSlot, spine3Slot, hpY, neckY, spine3Y,
      topY: REF_GROOM_HEAD.topY, chinY: REF_GROOM_HEAD.chinY,
      cranCx: 0, cranRx: REF_GROOM_HEAD.cranRx, cranCz: REF_GROOM_HEAD.cranCz, cranRz: REF_GROOM_HEAD.cranRz,
      noseY: REF_GROOM_HEAD.noseY, noseZ: REF_GROOM_HEAD.noseZ, jawRx: REF_GROOM_HEAD.jawRx,
      lipZ: REF_GROOM_HEAD.lipZ, chestY: neckY - 0.055, chestZ: 0.118, jawSkinSamples: [],
    };
  }

  let topY = -Infinity, noseY = hpY, noseZ = -Infinity, minAllY = Infinity;
  for (const [, py, pz] of hd) {
    if (py > topY) topY = py;
    if (py < minAllY) minAllY = py;
    if (pz > noseZ) { noseZ = pz; noseY = py; }
  }
  const upper = hd.filter(([, py]) => py > hpY + 0.04);
  const cranSrc = upper.length >= 8 ? upper : hd;
  let uxMin = Infinity, uxMax = -Infinity, uzMin = Infinity, uzMax = -Infinity;
  for (const [px, , pz] of cranSrc) {
    if (px < uxMin) uxMin = px;
    if (px > uxMax) uxMax = px;
    if (pz < uzMin) uzMin = pz;
    if (pz > uzMax) uzMax = pz;
  }
  const cranCx = 0.5 * (uxMin + uxMax);
  const cranRx = Math.max(0.06, 0.5 * (uxMax - uxMin));
  const cranCz = 0.5 * (uzMin + uzMax);
  const cranRz = Math.max(0.07, 0.5 * (uzMax - uzMin));

  let chinY = Infinity;
  for (const [px, py, pz] of hd) {
    if (Math.abs(px - cranCx) < 0.035 && pz > cranCz + 0.04 && py < chinY) chinY = py;
  }
  if (!Number.isFinite(chinY)) chinY = minAllY;

  const jawAbsX = [];
  for (const [px, py, pz] of hd) {
    if (py > hpY - 0.03 && py < hpY + 0.02 && pz > cranCz + 0.01) jawAbsX.push(Math.abs(px - cranCx));
  }
  jawAbsX.sort((x, y) => x - y);
  const jawRx = jawAbsX.length
    ? Math.max(0.046, jawAbsX[Math.min(jawAbsX.length - 1, Math.floor((jawAbsX.length - 1) * 0.95))])
    : REF_GROOM_HEAD.jawRx;

  const lipTargetY = chinY + (noseY - chinY) * 0.58;
  let maxLipZ = -Infinity;
  for (const [px, py, pz] of hd) {
    if (Math.abs(px - cranCx) < 0.018 && Math.abs(py - lipTargetY) < 0.009 && pz > maxLipZ) maxLipZ = pz;
  }
  const lipZ = Number.isFinite(maxLipZ) ? maxLipZ : noseZ - 0.020;

  let maxChestZ = -Infinity;
  for (const [px, , pz] of chestPts) {
    if (Math.abs(px - cranCx) < 0.085 && pz > maxChestZ) maxChestZ = pz;
  }
  const chestY = neckY - 0.055;
  const chestZ = Number.isFinite(maxChestZ) ? clampRange(maxChestZ + 0.004, 0.085, 0.165) : 0.118;

  const jawSkinSamples = rawJawSamples.filter(([, py, pz]) => py < noseY + 0.025 && pz > cranCz - 0.02);
  if (jawSkinSamples.length > 360) {
    const stride = Math.ceil(jawSkinSamples.length / 360);
    const decimated = [];
    for (let i = 0; i < jawSkinSamples.length; i += stride) decimated.push(jawSkinSamples[i]);
    jawSkinSamples.length = 0;
    jawSkinSamples.push(...decimated);
  }

  return {
    headSlot, neckSlot, spine3Slot, hpY, neckY, spine3Y,
    topY, chinY, cranCx, cranRx, cranCz, cranRz, noseY, noseZ, jawRx, lipZ, chestY, chestZ,
    jawSkinSamples,
  };
}

function sampleBeardSkinWeights(px, py, pz, lm) {
  const samples = lm.jawSkinSamples;
  if (!samples || !samples.length) return { bones: [lm.headSlot, 0, 0, 0], weights: [1, 0, 0, 0] };
  let b0 = 1e9, b1 = 1e9, b2 = 1e9, b3 = 1e9, b4 = 1e9, b5 = 1e9;
  let s0 = null, s1 = null, s2 = null, s3 = null, s4 = null, s5 = null;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const dx = px - s[0], dy = py - s[1], dz = (pz - s[2]) * 0.65;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < b0) { b5 = b4; s5 = s4; b4 = b3; s4 = s3; b3 = b2; s3 = s2; b2 = b1; s2 = s1; b1 = b0; s1 = s0; b0 = d2; s0 = s; }
    else if (d2 < b1) { b5 = b4; s5 = s4; b4 = b3; s4 = s3; b3 = b2; s3 = s2; b2 = b1; s2 = s1; b1 = d2; s1 = s; }
    else if (d2 < b2) { b5 = b4; s5 = s4; b4 = b3; s4 = s3; b3 = b2; s3 = s2; b2 = d2; s2 = s; }
    else if (d2 < b3) { b5 = b4; s5 = s4; b4 = b3; s4 = s3; b3 = d2; s3 = s; }
    else if (d2 < b4) { b5 = b4; s5 = s4; b4 = d2; s4 = s; }
    else if (d2 < b5) { b5 = d2; s5 = s; }
  }
  const near = [[s0, b0], [s1, b1], [s2, b2], [s3, b3], [s4, b4], [s5, b5]];
  let wHead = 0, wNeck = 0, wSpine = 0;
  for (const [s, d2] of near) {
    if (!s) continue;
    const inv = 1 / (d2 + 1.5e-5);
    wHead += s[3] * inv;
    wNeck += s[4] * inv;
    wSpine += s[5] * inv;
  }
  const sum = wHead + wNeck + wSpine;
  if (!(sum > 1e-6)) return { bones: [lm.headSlot, 0, 0, 0], weights: [1, 0, 0, 0] };
  return {
    bones: [lm.headSlot, lm.neckSlot, lm.spine3Slot, 0],
    weights: [wHead / sum, wNeck / sum, wSpine / sum, 0],
  };
}

function appendGroomPieceMesh(pieceMesh, pieceNumber, lm, baseVertCount, extraVerts, extraTris) {
  if (!pieceMesh || !(pieceNumber > 0)) return;
  const isBeard = pieceMesh.name.startsWith('beard_');
  const isDraped = pieceMesh.name === 'hair_1550_wavy'
    || pieceMesh.name === 'hair_indigenous_long'
    || pieceMesh.name === 'hair_indigenous_plaits';

  const capInflate = pieceMesh.name === 'hair_1550_coif_cap'
    ? 1.075
    : isBeard
      ? 1.005
      : (pieceMesh.name === 'hair_1550_female_bun' || pieceMesh.name === 'hair_1550_cropped' || pieceMesh.name === 'hair_1550_wavy')
        ? 1.044
        : (pieceMesh.name === 'hair_indigenous_plaits' || pieceMesh.name === 'hair_indigenous_long')
          ? 1.035
          : 1.0;
  const yBias = pieceMesh.name === 'hair_1550_coif_cap'
    ? 0.006
    : (pieceMesh.name === 'hair_1550_female_bun' || pieceMesh.name === 'hair_1550_cropped' || pieceMesh.name === 'hair_1550_wavy')
      ? 0.007
      : pieceMesh.name === 'hair_indigenous_long'
        ? 0.008
        : 0.0;
  const zBias = pieceMesh.name === 'hair_indigenous_long'
    ? -0.011
    : isBeard
      ? 0.001
      : (pieceMesh.name === 'hair_indigenous_plaits' || pieceMesh.name === 'hair_1550_cropped' || pieceMesh.name === 'hair_1550_female_bun')
        ? 0.004
        : pieceMesh.name === 'hair_1550_coif_cap'
          ? 0.003
          : 0.0;

  const sx = (isBeard
    ? clampRange(lm.jawRx / REF_GROOM_HEAD.jawRx, 0.84, 1.18)
    : clampRange(lm.cranRx / REF_GROOM_HEAD.cranRx, 0.80, 1.18)) * capInflate;
  const sy = (isBeard
    ? clampRange((lm.noseY - lm.chinY) / (REF_GROOM_HEAD.noseY - REF_GROOM_HEAD.chinY), 0.84, 1.18)
    : clampRange((lm.topY - lm.chinY) / REF_GROOM_HEAD.headH, 0.84, 1.16)) * (pieceMesh.name === 'hair_1550_coif_cap' ? 1.03 : 1.0);
  const sz = (isBeard
    ? clampRange((lm.lipZ - lm.cranCz) / (REF_GROOM_HEAD.lipZ - REF_GROOM_HEAD.cranCz), 0.84, 1.18)
    : clampRange(lm.cranRz / REF_GROOM_HEAD.cranRz, 0.82, 1.16)) * capInflate;

  const drapeTopY = lm.neckY + 0.025;
  const drapeSpan = Math.max(0.14, drapeTopY - (lm.spine3Y + 0.02));
  const vertOffset = baseVertCount + extraVerts.length;
  const { positions, normals, colors, vertexCount } = pieceMesh;

  for (let i = 0; i < vertexCount; i++) {
    const i3 = i * 3;
    const vx = positions[i3], vy = positions[i3 + 1], vz = positions[i3 + 2];
    const px = lm.cranCx + vx * sx;
    const py = (isBeard
      ? lm.noseY + (vy - REF_GROOM_HEAD.noseY) * sy
      : lm.topY + (vy - REF_GROOM_HEAD.topY) * sy) + yBias;
    const pz = (isBeard
      ? lm.lipZ + (vz - REF_GROOM_HEAD.lipZ) * sz
      : lm.cranCz + (vz - REF_GROOM_HEAD.cranCz) * sz) + zBias;

    const nx = normals[i3] / sx, ny = normals[i3 + 1] / sy, nz = normals[i3 + 2] / sz;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    let bones = [lm.headSlot, 0, 0, 0];
    let weights = [1, 0, 0, 0];
    if (isBeard) {
      ({ bones, weights } = sampleBeardSkinWeights(px, py, pz, lm));
    } else if (isDraped && py < drapeTopY) {
      const t = Math.min(1, (drapeTopY - py) / drapeSpan);
      const wHead = Math.max(0, 1 - t * 1.45);
      const wSpine = Math.max(0, (t - 0.30) / 0.70);
      const wNeck = Math.max(0, 1 - wHead - wSpine);
      const wSum = wHead + wNeck + wSpine || 1;
      bones = [lm.headSlot, lm.neckSlot, lm.spine3Slot, 0];
      weights = [wHead / wSum, wNeck / wSum, wSpine / wSum, 0];
    }
    extraVerts.push({
      pos: [px, py, pz],
      norm: [nx / nLen, ny / nLen, nz / nLen],
      col: [colors[i3] + 2 * pieceNumber, colors[i3 + 1], colors[i3 + 2]],
      bones,
      weights,
    });
  }
  for (let i = 0; i < pieceMesh.nearIndices.length; i++) extraTris.push(pieceMesh.nearIndices[i] + vertOffset);
}

const COLONIAL_GROOM_SPECS = Object.freeze({
  male: Object.freeze([
    [6, 'hair_1550_cropped'],
    [7, 'hair_1550_wavy'],
    [8, 'beard_1550_pointed'],
    [9, 'beard_1550_full_mariner'],
    [10, 'beard_1550_tercio_strap'],
  ]),
  soldier: Object.freeze([
    [6, 'hair_1550_cropped'],
    [7, 'hair_1550_wavy'],
    [8, 'beard_1550_pointed'],
    [9, 'beard_1550_full_mariner'],
    [10, 'beard_1550_tercio_strap'],
  ]),
  captain: Object.freeze([
    [6, 'hair_1550_cropped'],
    [7, 'hair_1550_wavy'],
    [8, 'beard_1550_pointed'],
    [9, 'beard_1550_full_mariner'],
    [10, 'beard_1550_tercio_strap'],
    [11, 'hair_1550_female_bun'],
  ]),
  female: Object.freeze([
    [6, 'hair_1550_female_bun'],
    [7, 'hair_1550_coif_cap'],
    [8, 'hair_1550_wavy'],
  ]),
});

export function attachColonialGroomModel(baseModel, groomPack, variant = 'male') {
  if (!baseModel?.vertices || !baseModel?.indices || !baseModel?.animator || !groomPack?.pieces) {
    return baseModel;
  }
  const specs = COLONIAL_GROOM_SPECS[variant] ?? COLONIAL_GROOM_SPECS.male;
  const lm = measureCrewHeadLandmarks(baseModel);
  const baseVertCount = baseModel.vertices.byteLength / 60;
  const extraVerts = [], extraTris = [];
  for (const [pieceNumber, meshName] of specs) {
    appendGroomPieceMesh(groomPack.pieces[meshName], pieceNumber, lm, baseVertCount, extraVerts, extraTris);
  }
  if (!extraVerts.length) return baseModel;

  const totalVertCount = baseVertCount + extraVerts.length;
  const vertices = new Uint8Array(totalVertCount * 60);
  vertices.set(baseModel.vertices, 0);
  const vf = new Float32Array(vertices.buffer, vertices.byteOffset, vertices.byteLength / 4);
  const vu = new Uint16Array(vertices.buffer, vertices.byteOffset, vertices.byteLength / 2);
  for (let i = 0; i < extraVerts.length; i++) {
    const v = extraVerts[i];
    const vIdx = baseVertCount + i, fOff = vIdx * 15, uOff = vIdx * 30;
    vf[fOff] = v.pos[0]; vf[fOff + 1] = v.pos[1]; vf[fOff + 2] = v.pos[2];
    vf[fOff + 3] = v.norm[0]; vf[fOff + 4] = v.norm[1]; vf[fOff + 5] = v.norm[2];
    vf[fOff + 6] = v.col[0]; vf[fOff + 7] = v.col[1]; vf[fOff + 8] = v.col[2];
    vu[uOff + 18] = v.bones[0]; vu[uOff + 19] = v.bones[1]; vu[uOff + 20] = v.bones[2]; vu[uOff + 21] = v.bones[3];
    vf[fOff + 11] = v.weights[0]; vf[fOff + 12] = v.weights[1]; vf[fOff + 13] = v.weights[2]; vf[fOff + 14] = v.weights[3];
  }
  return {
    ...baseModel,
    modelVariant: `colonial-${variant}`,
    vertices,
    indices: concatIndexArrays(baseModel.indices, extraTris),
    vertexCount: totalVertCount,
    groomVertexCount: extraVerts.length,
    groomTriangleCount: extraTris.length / 3,
  };
}

export function buildIndigenousCrewModel(baseModel, female = false, groomPack = baseModel?.groomPack ?? null) {
  if (!baseModel?.vertices || !baseModel?.indices || !baseModel?.animator) {
    throw Error('buildIndigenousCrewModel requires a loaded crew GLB model');
  }
  const lm = measureCrewHeadLandmarks(baseModel);
  const { headSlot, neckSlot, spine3Slot } = lm;
  const a = baseModel.animator;
  const slotMap = Object.fromEntries(a.joints.map((nodeIdx, slotIdx) => [a.names[nodeIdx], slotIdx]));
  const armSlots = new Set(['upperarm_l', 'lowerarm_l', 'upperarm_r', 'lowerarm_r'].map((name) => slotMap[name] ?? CREW_SLOT[name]));
  const calfSlots = new Set(['calf_l', 'calf_r'].map((name) => slotMap[name] ?? CREW_SLOT[name]));

  const baseVertCount = baseModel.vertices.byteLength / 60;
  const baseBytes = new Uint8Array(baseModel.vertices.byteLength);
  baseBytes.set(baseModel.vertices);
  const bf = new Float32Array(baseBytes.buffer, baseBytes.byteOffset, baseBytes.byteLength / 4);
  const bu = new Uint16Array(baseBytes.buffer, baseBytes.byteOffset, baseBytes.byteLength / 2);

  // Classic flat-colour fallback bodies re-sculpt puffed European sleeves and slops into bare limbs.
  // Dedicated cultural Native American bodies carry garment-tagged buckskin, cotton and wool directly.
  let hasClassicSentinels = false;
  for (let i = 0; i < baseVertCount; i++) {
    const fOff = i * 15;
    if (bf[fOff + 8] >= 0 && bf[fOff + 8] < 1.5 && Math.hypot(bf[fOff + 6] - 0.55, bf[fOff + 7] - 0.47, bf[fOff + 8] - 0.31) < 0.008) {
      hasClassicSentinels = true;
      break;
    }
  }
  if (hasClassicSentinels) {
    for (let i = 0; i < baseVertCount; i++) {
      const fOff = i * 15;
      const uOff = i * 30;
      const x = bf[fOff + 0], y = bf[fOff + 1], z = bf[fOff + 2];
      const nx = bf[fOff + 3], ny = bf[fOff + 4], nz = bf[fOff + 5];
      const r = bf[fOff + 6], g = bf[fOff + 7], b = bf[fOff + 8];
      let armW = 0, calfW = 0;
      for (let k = 0; k < 4; k++) {
        const slot = bu[uOff + 18 + k];
        const w = bf[fOff + 11 + k];
        if (armSlots.has(slot)) armW += w;
        if (calfSlots.has(slot)) calfW += w;
      }
      const isShirt = Math.hypot(r - 0.55, g - 0.47, b - 0.31) < 0.008;
      const isTrousers = Math.hypot(r - 0.095, g - 0.12, b - 0.15) < 0.008;

      if (isShirt && (armW > 0.36 || Math.abs(x) > 0.185)) {
        bf[fOff + 0] = x - nx * 0.013;
        bf[fOff + 1] = y - ny * 0.006;
        bf[fOff + 2] = z - nz * 0.013;
        bf[fOff + 6] = 0.36;
        bf[fOff + 7] = 0.18;
        bf[fOff + 8] = 0.10;
      } else if (isShirt && !female && y > 1.24 && (x * 0.85 + (y - 1.31)) > 0.04) {
        bf[fOff + 6] = 0.36;
        bf[fOff + 7] = 0.18;
        bf[fOff + 8] = 0.10;
      }

      if (Math.hypot(r - 0.22, g - 0.195, b - 0.165) < 0.008) {
        bf[fOff + 6] = 0.36;
        bf[fOff + 7] = 0.18;
        bf[fOff + 8] = 0.10;
      }

      if (isTrousers && (calfW > 0.42 || (y >= 0.215 && y <= (female ? 0.56 : 0.66)))) {
        bf[fOff + 0] = x - nx * 0.014;
        bf[fOff + 2] = z - nz * 0.014;
        bf[fOff + 6] = 0.36;
        bf[fOff + 7] = 0.18;
        bf[fOff + 8] = 0.10;
      }
    }

    const skullY = female ? 1.676 : 1.718;
    for (let i = 0; i < baseVertCount; i++) {
      const fOff = i * 15;
      if (Math.hypot(bf[fOff + 6] - 0.045, bf[fOff + 7] - 0.019, bf[fOff + 8] - 0.009) >= 0.008) continue;
      const dx = bf[fOff], dy = bf[fOff + 1] - skullY, dz = bf[fOff + 2] + 0.006, away = Math.hypot(dx, dy, dz);
      if (away > 0.112) {
        const pull = 0.112 / away;
        bf[fOff] = dx * pull; bf[fOff + 1] = skullY + dy * pull; bf[fOff + 2] = dz * pull - 0.006;
      }
    }
  }

  // Build 3D skinned indigenous regalia & hair meshes (headband, crown feathers,
  // braided plaits / loose hair / roach from Tripo groomPack when present, and collars).
  const extraVerts = [];
  const extraTris = [];
  let piece = 0;
  const asPiece = (name, build) => {
    piece = DRESS_PIECES.indexOf(name) + 1;
    build();
    piece = 0;
  };
  const pushTri = (aIdx, bIdx, cIdx) => {
    extraTris.push(aIdx, bIdx, cIdx);
  };
  const pushVertex = (pos, norm, col, bones, weights) => {
    const idx = baseVertCount + extraVerts.length;
    const len = Math.hypot(norm[0], norm[1], norm[2]) || 1;
    extraVerts.push({
      pos: [pos[0], pos[1], pos[2]],
      norm: [norm[0] / len, norm[1] / len, norm[2] / len],
      col: [col[0] + 2 * piece, col[1], col[2]],
      bones: [bones[0] ?? 0, bones[1] ?? 0, bones[2] ?? 0, bones[3] ?? 0],
      weights: [weights[0] ?? 1, weights[1] ?? 0, weights[2] ?? 0, weights[3] ?? 0],
    });
    return idx;
  };
  const pushQuad = (i0, i1, i2, i3) => {
    pushTri(i0, i1, i2);
    pushTri(i0, i2, i3);
  };

  const headH = lm.topY - lm.chinY;
  const browY = hasClassicSentinels ? (female ? 1.688 : 1.734) : (lm.topY - headH * 0.28);
  const bandCx = hasClassicSentinels ? 0 : lm.cranCx;
  const bandRx = hasClassicSentinels ? (female ? 0.086 : 0.085) : lm.cranRx * 1.015;
  const bandRz = hasClassicSentinels ? (female ? 0.097 : 0.099) : lm.cranRz * 1.015;
  const bandCenterZ = hasClassicSentinels ? -0.002 : lm.cranCz;
  const bandH = 0.024;
  const bandSegs = 16;

  // 1. Woven Wampum / Dyed Quillwork Headband around brow (head bone)
  asPiece('HEADBAND', () => { for (let s = 0; s < bandSegs; s++) {
    const a0 = (s / bandSegs) * Math.PI * 2;
    const a1 = ((s + 1) / bandSegs) * Math.PI * 2;
    const beadCol = (s % 3 === 0)
      ? [0.84, 0.80, 0.72]
      : (s % 3 === 1)
        ? [0.58, 0.15, 0.08]
        : [0.16, 0.36, 0.42];
    const dx0 = Math.sin(a0) * bandRx, dz0 = Math.cos(a0) * bandRz;
    const dx1 = Math.sin(a1) * bandRx, dz1 = Math.cos(a1) * bandRz;
    const n0 = [Math.sin(a0), 0.08, Math.cos(a0)];
    const n1 = [Math.sin(a1), 0.08, Math.cos(a1)];
    const v0 = pushVertex([bandCx + dx0, browY, bandCenterZ + dz0], n0, beadCol, [headSlot, 0, 0, 0], [1, 0, 0, 0]);
    const v1 = pushVertex([bandCx + dx1, browY, bandCenterZ + dz1], n1, beadCol, [headSlot, 0, 0, 0], [1, 0, 0, 0]);
    const v2 = pushVertex([bandCx + dx1 * 0.99, browY + bandH, bandCenterZ + dz1 * 0.99], n1, beadCol, [headSlot, 0, 0, 0], [1, 0, 0, 0]);
    const v3 = pushVertex([bandCx + dx0 * 0.99, browY + bandH, bandCenterZ + dz0 * 0.99], n0, beadCol, [headSlot, 0, 0, 0], [1, 0, 0, 0]);
    pushQuad(v0, v1, v2, v3);
  } });

  // 2. Crown Eagle / Hawk / Macaw Feathers rising from the back/sides of the headband (head bone)
  const featherSpecs = female
    ? [
        { x: bandCx, z: bandCenterZ - bandRz * 0.96, h: 0.145, w: 0.017, tiltX: 0.0, tiltZ: -0.22 },
        { x: bandCx - 0.026, z: bandCenterZ - bandRz * 0.92, h: 0.120, w: 0.015, tiltX: -0.18, tiltZ: -0.26 },
        { x: bandCx + 0.026, z: bandCenterZ - bandRz * 0.92, h: 0.120, w: 0.015, tiltX: 0.18, tiltZ: -0.26 },
      ]
    : [
        { x: bandCx, z: bandCenterZ - bandRz * 0.96, h: 0.175, w: 0.019, tiltX: 0.0, tiltZ: -0.20 },
        { x: bandCx - 0.032, z: bandCenterZ - bandRz * 0.90, h: 0.148, w: 0.016, tiltX: -0.22, tiltZ: -0.25 },
        { x: bandCx + 0.032, z: bandCenterZ - bandRz * 0.90, h: 0.148, w: 0.016, tiltX: 0.22, tiltZ: -0.25 },
      ];
  featherSpecs.forEach((fSpec, featherIndex) => asPiece(featherIndex ? 'MORE_FEATHERS' : 'ONE_FEATHER', () => {
    const baseCol = [0.88, 0.85, 0.78];
    const midCol = [0.76, 0.70, 0.58];
    const tipCol = [0.11, 0.08, 0.06];
    const y0 = browY + bandH * 0.5;
    const yMid = y0 + fSpec.h * 0.58;
    const yTip = y0 + fSpec.h;
    const xMid = fSpec.x + fSpec.tiltX * fSpec.h * 0.55;
    const zMid = fSpec.z + fSpec.tiltZ * fSpec.h * 0.55;
    const xTip = fSpec.x + fSpec.tiltX * fSpec.h;
    const zTip = fSpec.z + fSpec.tiltZ * fSpec.h;
    for (const side of [-1, 1]) {
      const fn = [0, 0.15, side * -0.98];
      const bL = pushVertex([fSpec.x - fSpec.w * 0.45, y0, fSpec.z], fn, baseCol, [headSlot, 0, 0, 0], [1, 0, 0, 0]);
      const bR = pushVertex([fSpec.x + fSpec.w * 0.45, y0, fSpec.z], fn, baseCol, [headSlot, 0, 0, 0], [1, 0, 0, 0]);
      const mR = pushVertex([xMid + fSpec.w, yMid, zMid], fn, midCol, [headSlot, 0, 0, 0], [1, 0, 0, 0]);
      const mL = pushVertex([xMid - fSpec.w, yMid, zMid], fn, midCol, [headSlot, 0, 0, 0], [1, 0, 0, 0]);
      const tV = pushVertex([xTip, yTip, zTip], fn, tipCol, [headSlot, 0, 0, 0], [1, 0, 0, 0]);
      if (side > 0) {
        pushQuad(bL, bR, mR, mL);
        pushTri(mL, mR, tV);
      } else {
        pushQuad(bR, bL, mL, mR);
        pushTri(mR, mL, tV);
      }
    }
  }));

  // 3. Long Braided Hair Plaits hanging over shoulders (3D Tripo asset when groomPack present, procedural fallback)
  const hairSentinel = [0.045, 0.019, 0.009];
  const tieCol = [0.58, 0.14, 0.08];
  asPiece('PLAITS', () => {
    if (groomPack?.pieces?.hair_indigenous_plaits) {
      appendGroomPieceMesh(groomPack.pieces.hair_indigenous_plaits, piece, lm, baseVertCount, extraVerts, extraTris);
      return;
    }
    const braidLen = female ? 0.36 : 0.31, braidSegs = 6;
    for (const sideX of [-1, 1]) {
      const rings = [];
      for (let k = 0; k <= braidSegs; k++) {
        const t = k / braidSegs;
        const y = (browY - 0.03) - t * braidLen;
        const x = bandCx + sideX * (0.074 + Math.sin(t * Math.PI) * 0.018);
        const z = bandCenterZ - 0.046 - Math.sin(t * Math.PI * 0.85) * 0.025;
        const r = (1 - t * 0.52) * (female ? 0.017 : 0.015);
        const wHead = Math.max(0, 1 - t * 1.45);
        const wSpine = Math.max(0, (t - 0.30) / 0.70);
        const wNeck = Math.max(0, 1 - wHead - wSpine);
        const wSum = wHead + wNeck + wSpine || 1;
        const weights = [wHead / wSum, wNeck / wSum, wSpine / wSum, 0];
        const bones = [headSlot, neckSlot, spine3Slot, 0];
        const col = (k === braidSegs - 1) ? tieCol : hairSentinel;
        const ring = [];
        for (let c = 0; c < 5; c++) {
          const ang = (c / 5) * Math.PI * 2;
          ring.push(pushVertex([x + Math.cos(ang) * r, y, z + Math.sin(ang) * r], [Math.cos(ang), -0.1, Math.sin(ang)], col, bones, weights));
        }
        rings.push(ring);
      }
      for (let k = 0; k < braidSegs; k++) {
        for (let c = 0; c < 5; c++) {
          const c1 = (c + 1) % 5;
          pushQuad(rings[k][c], rings[k][c1], rings[k + 1][c1], rings[k + 1][c]);
        }
      }
    }
  });

  // 4. Collars across the upper chest (spine_03 bone): gold, shell or jade, each its own piece.
  const chestY = hasClassicSentinels ? (female ? 1.335 : 1.375) : lm.chestY;
  const chestZ = hasClassicSentinels ? (female ? 0.112 : 0.118) : lm.chestZ;
  const collarSegs = 8;
  const collar = (name, colourAt) => asPiece(name, () => { for (let s = 0; s < collarSegs; s++) {
    const collarCol = colourAt(s);
    const t0 = (s / collarSegs) * 2 - 1;
    const t1 = ((s + 1) / collarSegs) * 2 - 1;
    const x0 = bandCx + t0 * 0.072, x1 = bandCx + t1 * 0.072;
    const dip0 = (1 - t0 * t0) * 0.028, dip1 = (1 - t1 * t1) * 0.028;
    const z0 = chestZ + (1 - t0 * t0) * 0.016, z1 = chestZ + (1 - t1 * t1) * 0.016;
    const n0 = [t0 * 0.25, 0.22, 0.94], n1 = [t1 * 0.25, 0.22, 0.94];
    const v0 = pushVertex([x0, chestY - dip0 - 0.016, z0], n0, collarCol, [spine3Slot, 0, 0, 0], [1, 0, 0, 0]);
    const v1 = pushVertex([x1, chestY - dip1 - 0.016, z1], n1, collarCol, [spine3Slot, 0, 0, 0], [1, 0, 0, 0]);
    const v2 = pushVertex([x1, chestY - dip1, z1 - 0.004], n1, collarCol, [spine3Slot, 0, 0, 0], [1, 0, 0, 0]);
    const v3 = pushVertex([x0, chestY - dip0, z0 - 0.004], n0, collarCol, [spine3Slot, 0, 0, 0], [1, 0, 0, 0]);
    pushQuad(v0, v1, v2, v3);
  } });
  collar('GOLD_COLLAR', () => [0.76, 0.58, 0.26]);
  collar('SHELL_COLLAR', (s) => (s % 2 ? [0.84, 0.80, 0.72] : [0.30, 0.16, 0.34]));
  collar('JADE_COLLAR', (s) => (s % 2 ? [0.12, 0.36, 0.26] : [0.20, 0.46, 0.34]));

  const eyeY = hasClassicSentinels ? (female ? 1.656 : 1.699) : (lm.chinY + headH * 0.54);
  const headBones = [headSlot, 0, 0, 0], headWeights = [1, 0, 0, 0];

  // 5. Long hair, falling loose down the back (3D Tripo asset when groomPack present)
  asPiece('LOOSE_HAIR', () => {
    if (groomPack?.pieces?.hair_indigenous_long) {
      appendGroomPieceMesh(groomPack.pieces.hair_indigenous_long, piece, lm, baseVertCount, extraVerts, extraTris);
      return;
    }
    const rows = 7, columns = 7, length = female ? 0.46 : 0.38, grid = [];
    for (let k = 0; k <= rows; k++) {
      const t = k / rows;
      const y = browY + 0.05 - t * length;
      const rx = 0.098 - t * 0.022, rz = 0.104 - t * 0.05, zc = bandCenterZ - 0.002 - t * 0.058;
      const wHead = Math.max(0, 1 - t * 1.7), wSpine = Math.max(0, (t - 0.35) / 0.65), wNeck = Math.max(0, 1 - wHead - wSpine);
      const row = [];
      for (let c = 0; c <= columns; c++) {
        const angle = (c / columns - 0.5) * Math.PI * 1.15;
        row.push(pushVertex([bandCx + Math.sin(angle) * rx, y, zc - Math.cos(angle) * rz], [Math.sin(angle), 0.1, -Math.cos(angle)], hairSentinel, [headSlot, neckSlot, spine3Slot, 0], [wHead, wNeck, wSpine, 0]));
      }
      grid.push(row);
    }
    for (let k = 0; k < rows; k++) for (let c = 0; c < columns; c++) pushQuad(grid[k][c], grid[k][c + 1], grid[k + 1][c + 1], grid[k + 1][c]);
  });

  // 6. Crest of hair and dyed deer hair along the middle of the skull (3D Tripo roach when groomPack present)
  asPiece('ROACH', () => {
    if (groomPack?.pieces?.hair_algonquian_roach) {
      appendGroomPieceMesh(groomPack.pieces.hair_algonquian_roach, piece, lm, baseVertCount, extraVerts, extraTris);
      return;
    }
    const steps = 9, tip = [0.34, 0.07, 0.04];
    let previous = null;
    for (let k = 0; k <= steps; k++) {
      const angle = -0.55 + (k / steps) * 3.1, rise = Math.sin((k / steps) * Math.PI);
      const inner = 0.098, outer = inner + 0.022 + rise * 0.032;
      const cy = eyeY + 0.002, cz = bandCenterZ, ny = Math.cos(angle), nz = Math.sin(-angle);
      const left = pushVertex([bandCx - 0.016, cy + ny * inner, cz + nz * inner], [-0.9, ny * 0.4, nz * 0.4], hairSentinel, headBones, headWeights);
      const right = pushVertex([bandCx + 0.016, cy + ny * inner, cz + nz * inner], [0.9, ny * 0.4, nz * 0.4], hairSentinel, headBones, headWeights);
      const crest = pushVertex([bandCx, cy + ny * outer, cz + nz * outer], [0, ny, nz], tip, headBones, headWeights);
      if (previous) { pushQuad(previous[0], left, crest, previous[2]); pushQuad(right, previous[1], previous[2], crest); }
      previous = [left, right, crest];
    }
  });

  // 7. Long quetzal plumes rising from the back of the head and arching behind.
  asPiece('QUETZAL_PLUMES', () => {
    for (const lean of [-0.11, 0, 0.11]) {
      let previous = null;
      const segments = 6, height = 0.42, width = 0.018;
      for (let k = 0; k <= segments; k++) {
        const t = k / segments;
        const x = bandCx + lean * t, y = browY + 0.02 + Math.sin(t * Math.PI * 0.62) * height, z = bandCenterZ - bandRz * 0.78 - t * t * 0.3;
        const colour = t > 0.72 ? [0.02, 0.2, 0.17] : [0.012, 0.13, 0.07];
        const half = width * (1 - t * 0.55);
        const aV = pushVertex([x - half, y, z], [0, 0.25, -0.97], colour, headBones, headWeights);
        const bV = pushVertex([x + half, y, z], [0, 0.25, -0.97], colour, headBones, headWeights);
        if (previous) pushQuad(previous[0], previous[1], bV, aV);
        previous = [aV, bV];
      }
    }
  });

  // 8. A crown of short red and yellow feathers set upright round the head.
  asPiece('FEATHER_CROWN', () => {
    const count = 16;
    for (let f = 0; f < count; f++) {
      const angle = (f / count) * Math.PI * 2, sx = Math.sin(angle), cz = Math.cos(angle);
      const rx = bandRx + 0.004, rz = bandRz + 0.004, y0 = browY + 0.004, h = 0.078 + (f % 2) * 0.016;
      const tangentX = cz * 0.016, tangentZ = -sx * 0.016;
      const px = bandCx + sx * rx, pz = bandCenterZ + cz * rz;
      const n = [sx, 0.15, cz];
      const aV = pushVertex([px - tangentX, y0, pz - tangentZ], n, [0.72, 0.50, 0.08], headBones, headWeights);
      const bV = pushVertex([px + tangentX, y0, pz + tangentZ], n, [0.72, 0.50, 0.08], headBones, headWeights);
      const cV = pushVertex([bandCx + sx * rx * 1.2, y0 + h, bandCenterZ + cz * rz * 1.2], n, [0.62, 0.07, 0.04], headBones, headWeights);
      pushTri(aV, bV, cV);
    }
  });

  // 9. A stone plug set in the lower lip.
  asPiece('LIP_PLUG', () => {
    const y = hasClassicSentinels ? (eyeY - 0.098) : (lm.chinY + (lm.noseY - lm.chinY) * 0.32);
    const z = hasClassicSentinels ? 0.1 : lm.lipZ;
    const r = 0.007, n = [0, 0, 1], stone = [0.28, 0.42, 0.36];
    const aV = pushVertex([bandCx - r, y - r, z], n, stone, headBones, headWeights);
    const bV = pushVertex([bandCx + r, y - r, z], n, stone, headBones, headWeights);
    const cV = pushVertex([bandCx + r, y + r, z], n, stone, headBones, headWeights);
    const dV = pushVertex([bandCx - r, y + r, z], n, stone, headBones, headWeights);
    pushQuad(aV, bV, cV, dV);
  });

  const totalVertCount = baseVertCount + extraVerts.length;
  const vertices = new Uint8Array(totalVertCount * 60);
  vertices.set(baseBytes, 0);
  const vf = new Float32Array(vertices.buffer, vertices.byteOffset, vertices.byteLength / 4);
  const vu = new Uint16Array(vertices.buffer, vertices.byteOffset, vertices.byteLength / 2);
  for (let i = 0; i < extraVerts.length; i++) {
    const v = extraVerts[i];
    const vIdx = baseVertCount + i;
    const fOff = vIdx * 15;
    const uOff = vIdx * 30;
    vf[fOff + 0] = v.pos[0];
    vf[fOff + 1] = v.pos[1];
    vf[fOff + 2] = v.pos[2];
    vf[fOff + 3] = v.norm[0];
    vf[fOff + 4] = v.norm[1];
    vf[fOff + 5] = v.norm[2];
    vf[fOff + 6] = v.col[0];
    vf[fOff + 7] = v.col[1];
    vf[fOff + 8] = v.col[2];
    vu[uOff + 18] = v.bones[0];
    vu[uOff + 19] = v.bones[1];
    vu[uOff + 20] = v.bones[2];
    vu[uOff + 21] = v.bones[3];
    vf[fOff + 11] = v.weights[0];
    vf[fOff + 12] = v.weights[1];
    vf[fOff + 13] = v.weights[2];
    vf[fOff + 14] = v.weights[3];
  }

  return {
    ...baseModel,
    sex: female ? 'female' : 'male',
    indigenous: true,
    modelVariant: female ? 'indigenous-female' : 'indigenous-male',
    vertices,
    indices: concatIndexArrays(baseModel.indices, extraTris),
    vertexCount: totalVertCount,
    accessoryVertexCount: extraVerts.length,
    accessoryTriangleCount: extraTris.length / 3,
  };
}

export function createIndigenousCrewModels(models, cultureId = null) {
  if (!Array.isArray(models) || models.length < 2) {
    throw Error('createIndigenousCrewModels requires [maleModel, femaleModel]');
  }
  const archetypes = models[0].indigenousArchetypes ?? null;
  const key = archetypes ? indigenousArchetypeForCulture(cultureId) : 'default';
  let byCulture = cachedIndigenousModels.get(models[0]);
  if (!byCulture) {
    byCulture = new Map();
    cachedIndigenousModels.set(models[0], byCulture);
  }
  if (byCulture.has(key)) return byCulture.get(key);
  const [maleBase, femaleBase] = archetypes?.[key] ?? [
    models[0].indigenousBase ?? models[0],
    models[1].indigenousBase ?? models[1],
  ];
  const groomPack = maleBase.groomPack ?? models[0].groomPack ?? null;
  const pair = [
    buildIndigenousCrewModel(maleBase, false, groomPack),
    buildIndigenousCrewModel(femaleBase, true, groomPack),
  ];
  pair[0].cultureArchetype = key;
  pair[1].cultureArchetype = key;
  byCulture.set(key, pair);
  return pair;
}

export function suppressCrownHairUnderHat(dress, hat = 0, sex = "male") {
  if (!hat) return dress >>> 0;
  const clearMask = sex === "female"
    ? (COLONIAL_FEMALE_COIF | COLONIAL_FEMALE_WAVY | (hat === 3 ? COLONIAL_FEMALE_BUN : 0))
    : (COLONIAL_HAIR_CROPPED | COLONIAL_HAIR_WAVY);
  return (dress & ~clearMask) >>> 0;
}

// Packs local moisture probe slot (11 bits, 0..2047) and 18-bit dress mask (0..262143) into a
// normal finite negative IEEE-754 float32 word (exponent 128..159; never NaN, Inf, or denormal)
// so large hull wetness probe counts (e.g. nina=9722, victory=15347) never round away hair/dress bits.
export function packCrewMoistureAndDressU32(localMoistureBase, dress = 0) {
  return (0xC0000000 | (((localMoistureBase | 0) & 0x7ff) << 18) | ((dress | 0) & 0x3ffff)) >>> 0;
}

export function unpackCrewMoistureAndDressU32(word) {
  const u = (word | 0) >>> 0;
  return {
    localMoistureBase: (u >>> 18) & 0x7ff,
    dress: u & 0x3ffff,
  };
}

// Reconciles 3D groom-pack.glb hair/beard masks (`dress`) with non-clipping 1550 hats/builds (`compMask`).
// Keeps sculpted 3D Tripo groom-pack hair, buns, coifs, and beards while avoiding legacy sailor-classic
// torso vests/aprons/blob-hair that would intersect the sculpted 1550 shirts, puffed sleeves, and bodices.
export function reconcileColonialGroomAndComp(baseGroomMask, fullComp = 0, sex = "male", { isCaptain = false, explicitBald = false, seed = 0 } = {}) {
  const female = sex === "female";
  if (isCaptain) {
    return {
      dress: suppressCrownHairUnderHat(baseGroomMask >>> 0, 0, sex),
      compMask: 0,
    };
  }
  const rawHat = (fullComp >>> 3) & 7;
  // Keep only high-crown wide-brim chapéu (2) and steel morion (4); linen coifs come from groom-pack.glb.
  const hat = (rawHat === 2 || rawHat === 4) ? rawHat : 0;
  let dress = suppressCrownHairUnderHat(baseGroomMask >>> 0, hat, sex);
  const groomHairBits = female
    ? (COLONIAL_FEMALE_BUN | COLONIAL_FEMALE_COIF | COLONIAL_FEMALE_WAVY)
    : (COLONIAL_HAIR_CROPPED | COLONIAL_HAIR_WAVY | COLONIAL_CAPTAIN_BUN);
  if (explicitBald) {
    dress = (dress & ~groomHairBits) >>> 0;
  } else if (!female && hat === 0 && (dress & groomHairBits) === 0 && ((seed | 0) % 7 !== 3)) {
    // Ensure nearly all unhatted mariners wear sculpted 3D groom-pack hair unless intentionally bald.
    dress = (dress | (((seed | 0) & 1) ? COLONIAL_HAIR_WAVY : COLONIAL_HAIR_CROPPED)) >>> 0;
  }
  // Retain only non-clipping hat (2 or 4), body build (bits 11..12), and hat accent palette (bits 13..14).
  const buildAndAccent = fullComp & ((3 << 11) | (3 << 13));
  const compMask = (((hat & 7) << 3) | buildAndAccent) >>> 0;
  return { dress: dress >>> 0, compMask };
}
// 16th-century Spanish Garrison (*Soldados de Presidio*) uniform colours (linear RGB):
// Tercio crimson, buff leather jerkin, steel breastplate, artillery slate, officer gold-ochre, garrison russet.
const GARRISON_SHIRTS = Object.freeze([
  [.42,.06,.05],
  [.50,.36,.17],
  [.28,.30,.33],
  [.14,.20,.28],
  [.56,.38,.10],
  [.34,.16,.10],
]);
const GARRISON_TROUSERS = Object.freeze([
  [.12,.09,.08],
  [.09,.11,.14],
  [.18,.08,.07],
  [.15,.13,.10],
]);

// The posts of a circuit (js/old-world-board.js): each where its stone has it, in the order its watch keeps them.
const CIRCUIT_POST_ROLES = Object.freeze({ crown: 'Vigía de Torreón', bastion: 'Vigía de Baluarte', 'gate-roof': 'Vigía de Puerta', 'gate-portal': 'Guardia de Puerta' });

// Minimum horizontal clearance from any fort gun carriage origin and between adjacent garrison posts.
const FORT_GUN_CLEARANCE_M = 1.65;
const FORT_SOLDIER_CLEARANCE_M = 1.6;
const FORT_SEARCH_ANGLES = Object.freeze(Array.from({ length: 12 }, (_, k) => (k / 12) * Math.PI * 2));

export function createFortificationSoldiersForInstance(inst, startIndex = 0) {
  if (!(inst?.trace || inst?.work?.posts) || !FORTIFICATION_PREFAB_IDS.includes(inst.prefabId)) return [];
  const yGround = inst.y ?? 0;
  const yTop = yGround + (inst.height ?? 8);
  const cosY = Math.cos(inst.yaw ?? 0);
  const sinY = Math.sin(inst.yaw ?? 0);
  const specs = [];

  if (!inst.trace) {
    // A circuit stands in the world's frame about its middle (js/fort-plan.js portCircuitBuildings).
    for (const post of inst.work.posts) {
      const lx = post.x - inst.x, lz = post.z - inst.z;
      const run = Number.isFinite(post.run) ? post.run : 0;
      let routeSeg = null;
      if (run > 0.45 && Number.isFinite(post.ux) && Number.isFinite(post.uz)) {
        const uLen = Math.hypot(post.ux, post.uz) || 1;
        const wx = post.ux / uLen, wz = post.uz / uLen;
        const ux = wx * cosY - wz * sinY, uz = wx * sinY + wz * cosY;
        routeSeg = [[lx - ux * run, lz - uz * run], [lx + ux * run, lz + uz * run]];
      }
      specs.push({
        lx, ly: post.y, lz,
        routeZ: [lz, lz],
        routeSeg,
        localYaw: Math.atan2(post.nx, post.nz),
        role: CIRCUIT_POST_ROLES[post.kind] ?? 'Centinela de Muralla',
        stationKind: post.kind,
      });
    }
  } else {
    // A work's garrison (js/fort-plan.js portWorkBuildings): a gunner beside each gun, sentries on its salients, on its
    // curtain walks or battery flanks, and at its gate — every post flush on its local terreplein deck and clear of every
    // gun carriage footprint and trail.
    const trace = inst.trace;
    const decks = trace.decks?.length ? trace.decks : null;
    const isWalkingDeck = Boolean(trace.deckIsHeight || decks || Number.isFinite(inst.deckY) || Number.isFinite(inst.deckHeight) || inst.work);
    const inward = insetOutline(trace.outline, 2.6);

    const specDist = (spec, lx, lz) => {
      const seg = spec.routeSeg ?? spec.idleSeg;
      if (seg) {
        const ax = seg[0][0], az = seg[0][1], bx = seg[1][0], bz = seg[1][1];
        const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
        const t = l2 > 1e-6 ? Math.max(0, Math.min(1, ((lx - ax) * dx + (lz - az) * dz) / l2)) : 0;
        return Math.hypot(ax + dx * t - lx, az + dz * t - lz);
      }
      const z0 = Math.min(spec.routeZ[0], spec.routeZ[1]), z1 = Math.max(spec.routeZ[0], spec.routeZ[1]);
      const cz = Math.max(z0, Math.min(z1, lz));
      return Math.hypot(spec.lx - lx, cz - lz);
    };
    const clearOfGuns = (lx, lz, ly = null) => (trace.guns ?? []).every((gun) => {
      const dx = lx - gun.x, dz = lz - gun.z;
      if (Math.hypot(dx, dz) < FORT_GUN_CLEARANCE_M) return false;
      if (ly !== null && Math.abs((gun.y + yGround) - ly) >= 2.2) return true;
      const nx = gun.nx ?? 0, nz = gun.nz ?? 0;
      if (Math.hypot(nx, nz) < 1e-4) return true;
      const back = -(dx * nx + dz * nz);
      const side = Math.abs(dx * nz - dz * nx);
      const trailBack = gun.trail ?? ((gun.bore?.breech ?? 1.2) > 1.05 ? 3.2 : 1.6);
      return !(back > -1.35 && back < trailBack + 0.25 && side < 0.95);
    });
    const free = (lx, lz, ly = null, minSpecDist = FORT_SOLDIER_CLEARANCE_M) =>
      clearOfGuns(lx, lz, ly) && specs.every((spec) => specDist(spec, lx, lz) > minSpecDist);
    const surfaceMatches = (deck, lx, lz) => {
      const top = workDeckAt(trace, lx, lz, { includePortal: deck.kind === 'gate-portal' });
      return top.deck === deck || (top.y !== null && Math.abs(top.y - deck.y) < 0.08);
    };
    const localDeckY = (lx, lz, roleKind) => {
      if (Number.isFinite(inst.deckY)) return inst.deckY;
      if (isWalkingDeck) {
        const { y } = workDeckAt(trace, lx, lz);
        if (y !== null) return yGround + y;
        return yGround + (inst.deckHeight ?? inst.height ?? 8);
      }
      return roleKind === 'rampart' ? yTop - 0.16 : yTop - 0.85;
    };
    const findClearOnDeck = (deck, tx, tz) => {
      const ly = deck.y + yGround;
      const [bx, bz] = deckClampPoint(deck, tx, tz, 0);
      if (deckContainsPoint(deck, bx, bz, 0) && surfaceMatches(deck, bx, bz) && free(bx, bz, ly)) return [bx, bz];
      const [cx, cz] = deckCenterPoint(deck);
      let best = null, bestD = Infinity;
      const consider = (px, pz) => {
        if (!deckContainsPoint(deck, px, pz, 0) || !surfaceMatches(deck, px, pz) || !free(px, pz, ly)) return;
        const d = Math.hypot(px - bx, pz - bz);
        if (d < bestD) { bestD = d; best = [px, pz]; }
      };
      for (const r of [1.2, 1.8, 2.5, 3.2, 4.0, 4.8, 5.6, 6.4]) {
        for (const ang of FORT_SEARCH_ANGLES) consider(bx + Math.cos(ang) * r, bz + Math.sin(ang) * r);
        if (best) return best;
      }
      for (const t of [0.2, 0.4, 0.6, 0.8, 1.0]) consider(bx + (cx - bx) * t, bz + (cz - bz) * t);
      return best;
    };
    const findClearInOutline = (tx, tz, roleKind) => {
      const ly0 = localDeckY(tx, tz, roleKind);
      if (depthInOutline(trace.outline, tx, tz) >= 1.0 && free(tx, tz, ly0)) return [tx, tz, ly0];
      let best = null, bestD = Infinity;
      const consider = (px, pz) => {
        if (depthInOutline(trace.outline, px, pz) < 1.2) return;
        const ly = localDeckY(px, pz, roleKind);
        if (!free(px, pz, ly)) return;
        const d = Math.hypot(px - tx, pz - tz);
        if (d < bestD) { bestD = d; best = [px, pz, ly]; }
      };
      for (const r of [1.2, 1.8, 2.5, 3.2, 4.2, 5.2]) {
        for (const ang of FORT_SEARCH_ANGLES) consider(tx + Math.cos(ang) * r, tz + Math.sin(ang) * r);
        if (best) return best;
      }
      for (const t of [0.25, 0.5, 0.75, 1.0]) consider(tx * (1 - t), tz * (1 - t));
      return best;
    };
    const safePatrolSegment = (lx, lz, uxIn, uzIn, desiredRun, deck, ly) => {
      const uLen = Math.hypot(uxIn, uzIn);
      if (!(desiredRun > 0.2) || !(uLen > 1e-4)) return null;
      const ux = uxIn / uLen, uz = uzIn / uLen;
      const ok = (px, pz) => {
        if (deck) {
          if (!deckContainsPoint(deck, px, pz, 0) || !surfaceMatches(deck, px, pz)) return false;
        } else {
          if (depthInOutline(trace.outline, px, pz) < 1.2) return false;
          if (isWalkingDeck && Math.abs(localDeckY(px, pz, 'rampart') - ly) > 0.05) return false;
        }
        return clearOfGuns(px, pz, ly) && specs.every((spec) => specDist(spec, px, pz) > 1.35);
      };
      const step = 0.25;
      let neg = 0, pos = 0;
      for (let d = step; d <= desiredRun + 1e-6; d += step) {
        const s = Math.min(d, desiredRun);
        if (!ok(lx - ux * s, lz - uz * s)) break;
        neg = s;
      }
      for (let d = step; d <= desiredRun + 1e-6; d += step) {
        const s = Math.min(d, desiredRun);
        if (!ok(lx + ux * s, lz + uz * s)) break;
        pos = s;
      }
      if (neg + pos < 0.55) return null;
      return [[lx - ux * neg, lz - uz * neg], [lx + ux * pos, lz + uz * pos]];
    };
    const bestPatrolSegment = (lx, lz, axes, desiredRun, deck, ly) => {
      let best = null, bestLen = 0;
      for (const [ux, uz] of axes) {
        const seg = safePatrolSegment(lx, lz, ux, uz, desiredRun, deck, ly);
        if (!seg) continue;
        const len = Math.hypot(seg[1][0] - seg[0][0], seg[1][1] - seg[0][1]);
        if (len > bestLen) { bestLen = len; best = seg; }
      }
      return best;
    };
    const routeZOfSegment = (seg, lz) => (
      seg && Math.abs(seg[1][0] - seg[0][0]) < 1e-3
        ? [Math.min(seg[0][1], seg[1][1]), Math.max(seg[0][1], seg[1][1])]
        : [lz, lz]
    );
    const segmentLen = (spec) => {
      const seg = spec.routeSeg;
      if (seg) return Math.hypot(seg[1][0] - seg[0][0], seg[1][1] - seg[0][1]);
      return Math.abs(spec.routeZ[1] - spec.routeZ[0]);
    };

    // 1. Gunners beside each embrasure cannon, clear of every carriage footprint and trail.
    // While idle (at peace, not loading or under fire), gunners walk a short battery-watch inspection beat along
    // their clear gun bay and snap briskly back to their piece the instant combat or loading begins.
    const gunnerSpecs = [], salientSpecs = [], rampartSpecs = [], gateSpecs = [];
    const pushSpec = (bucket, spec) => { specs.push(spec); bucket.push(spec); };
    (trace.guns ?? []).forEach((gun, gunIndex) => {
      const ly = gun.y + yGround;
      const gunDeck = decks ? (decks.find((d) => d.piece === gun.on) ?? nearestWorkDeck(trace, gun.x, gun.z)?.deck ?? null) : null;
      const trailClearBack = Math.max(1.85, (gun.trail ?? 1.6) + 0.35);
      const offsets = [
        [WORK_GUNNER_BACK_M, WORK_GUNNER_BESIDE_M],
        [WORK_GUNNER_BACK_M, -WORK_GUNNER_BESIDE_M],
        [1.65, WORK_GUNNER_BESIDE_M],
        [1.65, -WORK_GUNNER_BESIDE_M],
        [1.0, 1.4],
        [1.0, -1.4],
        [trailClearBack, 0],
      ];
      for (const [back, beside] of offsets) {
        const lx = gun.x - gun.nx * back + gun.nz * beside;
        const lz = gun.z - gun.nz * back - gun.nx * beside;
        if (!free(lx, lz, ly)) continue;
        if (gunDeck && (!deckContainsPoint(gunDeck, lx, lz, 0) || !surfaceMatches(gunDeck, lx, lz))) continue;
        const idleSeg = safePatrolSegment(lx, lz, gun.nz, -gun.nx, 1.85, gunDeck, ly);
        pushSpec(gunnerSpecs, {
          lx, ly, lz,
          routeZ: [lz, lz],
          idleSeg,
          localYaw: Math.atan2(gun.nx, gun.nz),
          role: 'Artillero',
          stationKind: 'embrasure',
          gunIndex,
        });
        break;
      }
    });

    // 2. Salient / corner lookouts on their own local bastion, tower, or platform deck.
    const uniqueSalients = [...new Set(trace.salients ?? [])].slice(0, 5);
    if (decks) {
      for (const at of uniqueSalients) {
        const corner = trace.outline[at], target = inward[at];
        if (!corner || !target) continue;
        const near = nearestWorkDeck(trace, corner[0], corner[1], ['platform', 'bastion', 'tower']);
        if (!near) continue;
        const spot = findClearOnDeck(near.deck, target[0], target[1]);
        if (!spot) continue;
        const ly = near.deck.y + yGround;
        const cLen = Math.hypot(corner[0], corner[1]) || 1;
        const routeSeg = bestPatrolSegment(spot[0], spot[1], [[-corner[1] / cLen, corner[0] / cLen], [0, 1], [1, 0]], 2.8, near.deck, ly);
        pushSpec(salientSpecs, {
          lx: spot[0], ly, lz: spot[1],
          routeZ: routeZOfSegment(routeSeg, spot[1]),
          routeSeg,
          localYaw: Math.atan2(corner[0], corner[1]),
          role: 'Vigía de Garita',
          stationKind: 'bastion',
        });
      }
    } else {
      for (const at of uniqueSalients) {
        const target = inward[at];
        if (!target) continue;
        const spot = findClearInOutline(target[0], target[1], 'bastion');
        if (!spot) continue;
        const [lx, lz, ly] = spot;
        const cLen = Math.hypot(lx, lz) || 1;
        const routeSeg = bestPatrolSegment(lx, lz, [[-lz / cLen, lx / cLen], [0, 1], [1, 0]], 2.4, null, ly);
        pushSpec(salientSpecs, {
          lx, ly, lz,
          routeZ: routeZOfSegment(routeSeg, lz),
          routeSeg,
          localYaw: Math.atan2(lx, lz),
          role: 'Vigía de Garita',
          stationKind: 'bastion',
        });
      }
    }

    // 3. Rampart sentries on stone curtain walks (EVERY compass orientation!), or along the clear flanks of a platform battery.
    if (decks) {
      const curtains = decks.filter((d) => d.kind === 'curtain');
      if (curtains.length) {
        const remaining = [...curtains];
        const chosen = [];
        while (remaining.length && chosen.length < 8) {
          let bestIdx = 0, bestScore = -1;
          for (let i = 0; i < remaining.length; i++) {
            const d = remaining[i], [cx, cz] = deckCenterPoint(d);
            const spread = chosen.length ? chosen.reduce((m, q) => Math.min(m, Math.hypot(cx - q.cx, cz - q.cz)), Infinity) : (d.z1 - d.z0);
            if (spread > bestScore) { bestScore = spread; bestIdx = i; }
          }
          const d = remaining.splice(bestIdx, 1)[0];
          const [cx, cz] = deckCenterPoint(d);
          chosen.push({ deck: d, cx, cz });
        }
        chosen.forEach(({ deck, cx, cz }, beat) => {
          const ly = deck.y + yGround;
          if (!surfaceMatches(deck, cx, cz) || !free(cx, cz, ly)) return;
          const dyaw = deck.yaw ?? 0;
          const ux = Math.sin(dyaw), uz = Math.cos(dyaw);
          const run = Math.min(7.0, (deck.z1 - deck.z0) * 0.42);
          const routeSeg = safePatrolSegment(cx, cz, ux, uz, run, deck, ly);
          const routeZ = routeZOfSegment(routeSeg, cz);
          const localYaw = routeSeg
            ? Math.atan2((beat % 2 ? -1 : 1) * ux, (beat % 2 ? -1 : 1) * uz)
            : Math.atan2(-Math.cos(dyaw), Math.sin(dyaw));
          pushSpec(rampartSpecs, {
            lx: cx, ly, lz: cz, routeZ, routeSeg, localYaw,
            role: beat % 2 ? 'Alabardero' : 'Centinela de Muralla',
            stationKind: 'rampart',
          });
        });
      } else {
        const platforms = decks.filter((d) => d.kind === 'platform');
        let beat = 0;
        for (const deck of platforms) {
          const zMid = (deck.z0 + deck.z1) * 0.5, zSpan = deck.z1 - deck.z0;
          if (zSpan < 4) continue;
          const ly = deck.y + yGround;
          const dyaw = deck.yaw ?? 0;
          const axes = [[Math.sin(dyaw), Math.cos(dyaw)], [Math.cos(dyaw), -Math.sin(dyaw)]];
          for (const px of [deck.x1 - 1.2, deck.x0 + 1.2]) {
            const [tx, tz] = deckFromLocal(deck, px, zMid);
            const spot = findClearOnDeck(deck, tx, tz);
            if (!spot) continue;
            const routeSeg = bestPatrolSegment(spot[0], spot[1], axes, Math.min(6.0, zSpan * 0.38), deck, ly);
            pushSpec(rampartSpecs, {
              lx: spot[0], ly, lz: spot[1],
              routeZ: routeZOfSegment(routeSeg, spot[1]),
              routeSeg,
              localYaw: beat % 2 ? Math.PI : 0,
              role: beat % 2 ? 'Alabardero' : 'Centinela de Muralla',
              stationKind: 'rampart',
            });
            beat++;
          }
        }
      }
    } else {
      // Synthetic / legacy trace without explicit piece decks: walk the longest non-gun walls along their true tangent.
      const gunWalls = new Set((trace.guns ?? []).map((gun) => gun.wall));
      const beats = traceWalls(trace).filter((wall) => wall.index !== trace.gate.wall && wall.length >= 8).sort((a, b) => Number(gunWalls.has(a.index)) - Number(gunWalls.has(b.index)) || b.length - a.length).slice(0, 8);
      beats.forEach((wall, beat) => {
        const tx = (wall.ax + wall.bx) * 0.5 - wall.nx * 3.2, tz = (wall.az + wall.bz) * 0.5 - wall.nz * 3.2;
        const spot = findClearInOutline(tx, tz, 'rampart');
        if (!spot) return;
        const [lx, lz, ly] = spot;
        const run = Math.min(6.0, wall.length * 0.3);
        const routeSeg = safePatrolSegment(lx, lz, wall.ux, wall.uz, run, null, ly);
        pushSpec(rampartSpecs, {
          lx, ly, lz,
          routeZ: routeZOfSegment(routeSeg, lz),
          routeSeg,
          localYaw: Math.atan2((beat % 2 ? -1 : 1) * wall.ux, (beat % 2 ? -1 : 1) * wall.uz),
          role: beat % 2 ? 'Alabardero' : 'Centinela de Muralla',
          stationKind: 'rampart',
        });
      });
    }

    // 4. Gate guards on the gatehouse roof (patrolling the parapet), timber gate portal ground, or rear gorge.
    const gate = trace.gate;
    if (gate) {
      if (decks) {
        const gateRoof = decks.find((d) => d.kind === 'gate-roof');
        const gatePortal = decks.find((d) => d.kind === 'gate-portal');
        if (gateRoof) {
          const halfSpan = Math.min(2.0, (gateRoof.x1 - gateRoof.x0) * 0.35), zMid = (gateRoof.z0 + gateRoof.z1) * 0.5;
          for (const hand of [-1, 1]) {
            const [tx, tz] = deckFromLocal(gateRoof, halfSpan * hand, zMid);
            const spot = findClearOnDeck(gateRoof, tx, tz);
            if (spot) {
              const ly = gateRoof.y + yGround;
              const routeSeg = safePatrolSegment(spot[0], spot[1], gate.ux, gate.uz, Math.min(2.2, halfSpan), gateRoof, ly);
              pushSpec(gateSpecs, { lx: spot[0], ly, lz: spot[1], routeZ: routeZOfSegment(routeSeg, spot[1]), routeSeg, localYaw: Math.atan2(gate.nx, gate.nz), role: 'Guardia de Puerta', stationKind: 'gate-roof' });
            }
          }
        } else if (gatePortal) {
          for (const hand of [-1, 1]) {
            const [tx, tz] = deckFromLocal(gatePortal, 2.4 * hand, 0);
            const spot = findClearOnDeck(gatePortal, tx, tz);
            if (spot) pushSpec(gateSpecs, { lx: spot[0], ly: gatePortal.y + yGround, lz: spot[1], routeZ: [spot[1], spot[1]], localYaw: Math.atan2(gate.nx, gate.nz), role: 'Guardia de Puerta', stationKind: 'gate-portal' });
          }
        } else {
          for (const hand of [-1, 1]) {
            const gateX = gate.x - gate.nx * 3.2 + gate.ux * 2.6 * hand, gateZ = gate.z - gate.nz * 3.2 + gate.uz * 2.6 * hand;
            const near = nearestWorkDeck(trace, gateX, gateZ, ['platform', 'tower', 'bastion']);
            if (!near || near.dist > 3.5) continue;
            const spot = findClearOnDeck(near.deck, gateX, gateZ);
            if (spot) {
              const ly = near.deck.y + yGround;
              const routeSeg = safePatrolSegment(spot[0], spot[1], gate.ux, gate.uz, 2.0, near.deck, ly);
              pushSpec(gateSpecs, { lx: spot[0], ly, lz: spot[1], routeZ: routeZOfSegment(routeSeg, spot[1]), routeSeg, localYaw: Math.atan2(gate.nx, gate.nz), role: 'Guardia de Puerta', stationKind: 'rampart' });
            }
          }
        }
      } else {
        for (const hand of [-1, 1]) {
          const gateX = gate.x - gate.nx * 3.2 + gate.ux * 2.6 * hand, gateZ = gate.z - gate.nz * 3.2 + gate.uz * 2.6 * hand;
          const spot = findClearInOutline(gateX, gateZ, 'gate');
          if (!spot) continue;
          const [lx, lz, ly] = spot;
          const routeSeg = safePatrolSegment(lx, lz, gate.ux, gate.uz, 1.8, null, ly);
          pushSpec(gateSpecs, { lx, ly, lz, routeZ: routeZOfSegment(routeSeg, lz), routeSeg, localYaw: Math.atan2(gate.nx, gate.nz), role: 'Guardia de Puerta', stationKind: 'rampart' });
        }
      }
    }

    // Order watch posts in balanced rounds (2 gunners, 1 patrolling rampart sentry, 1 salient lookout, 1 gate guard)
    // so a finite garrison watch roll staffs every function of a castle rather than spending every man on guns alone.
    const patrolFirst = (list) => [...list].sort((a, b) => segmentLen(b) - segmentLen(a));
    const qGun = [...gunnerSpecs], qRamp = patrolFirst(rampartSpecs), qSal = patrolFirst(salientSpecs), qGate = [...gateSpecs];
    specs.length = 0;
    while (qGun.length || qRamp.length || qSal.length || qGate.length) {
      if (qGun.length) specs.push(qGun.shift());
      if (qGun.length) specs.push(qGun.shift());
      if (qRamp.length) specs.push(qRamp.shift());
      if (qSal.length) specs.push(qSal.shift());
      if (qGate.length) specs.push(qGate.shift());
    }
  }

  return specs.map((spec, idx) => {
    const globalIdx = startIndex + idx;
    const isIndigenousFort = Boolean(inst.indigenous);
    const identity = crewStationIdentity(`fort_${inst.id ?? inst.prefabId}_${idx}`, globalIdx);
    const sex = isIndigenousFort ? (globalIdx % 2 === 0 ? 'female' : 'male') : identity.sex;
    const name = isIndigenousFort
      ? INDIGENOUS_NAMES[sex][Math.floor(globalIdx / 2) % INDIGENOUS_NAMES[sex].length]
      : identity.name;
    const look = isIndigenousFort ? null : CREW_APPEARANCES[identity.identityId ?? identity.id];
    const role = isIndigenousFort
      ? spec.stationKind === 'embrasure'
        ? 'Sovereign Artillerist'
        : spec.stationKind === 'citadel'
          ? 'Wampum War Captain'
          : 'Rampart Guardian'
      : spec.role;
    const dress = isIndigenousFort ? indigenousDress(inst.cultureId, sex, globalIdx, { role }) : null;
    const s = createDeckhand();
    const baseLy = spec.ly;
    const effLy = baseLy + spec.lx * (inst.slopeX ?? 0) + spec.lz * (inst.slopeZ ?? 0);
    const wx = (inst.x ?? 0) + spec.lx * cosY + spec.lz * sinY;
    const wy = effLy + 0.028;
    const wz = (inst.z ?? 0) - spec.lx * sinY + spec.lz * cosY;
    const worldYaw = (spec.localYaw ?? 0) + (inst.yaw ?? 0);
    Object.assign(s, {
      id: `${inst.id ?? inst.prefabId}_soldier_${idx + 1}`,
      name,
      sex,
      identityId: identity.identityId,
      role,
      stationKind: spec.stationKind,
      gunIndex: spec.gunIndex ?? null,
      buildingId: inst.id ?? inst.prefabId,
      buildingPrefabId: inst.prefabId,
      building: inst,
      lx: spec.lx,
      baseLy,
      ly: effLy,
      lz: spec.lz,
      routeZ: [...spec.routeZ],
      targetZ: spec.routeZ[1],
      routeSeg: spec.routeSeg ? [[...spec.routeSeg[0]], [...spec.routeSeg[1]]] : null,
      idleSeg: spec.idleSeg ? [[...spec.idleSeg[0]], [...spec.idleSeg[1]]] : null,
      targetEnd: (globalIdx & 1) ? 0 : 1,
      homeGunLxz: spec.stationKind === 'embrasure' ? [spec.lx, spec.lz] : null,
      homeGunYaw: spec.localYaw ?? 0,
      watchYaw: spec.localYaw ?? 0,
      localYaw: spec.localYaw ?? 0,
      yaw: worldYaw,
      drillCode: 4,
      wait: (globalIdx % 7) * 0.45,
      time: globalIdx * 0.41,
      walkTime: globalIdx * 0.29,
      crewIndex: globalIdx,
      garrison: true,
      indigenous: isIndigenousFort,
      cultureId: inst.cultureId ?? null,
      modelVariant: isIndigenousFort ? (sex === 'female' ? 'indigenous-female' : 'indigenous-male') : 'colonial',
      shirt: isIndigenousFort
        ? dress.shirt
        : GARRISON_SHIRTS[globalIdx % GARRISON_SHIRTS.length],
      trousers: isIndigenousFort
        ? dress.trousers
        : GARRISON_TROUSERS[globalIdx % GARRISON_TROUSERS.length],
      skin: isIndigenousFort ? dress.skin : crewLinearColour(look.skin),
      hair: isIndigenousFort ? dress.hair : crewLinearColour(look.hair),
      face: isIndigenousFort ? dress.face : [...look.face],
      dress: isIndigenousFort ? dress.mask : 0,
    });
    const fullComp = isIndigenousFort ? 0 : crewComponentMaskForActor(s, globalIdx, { garrison: true });
    if (isIndigenousFort) {
      s.compMask = 0;
    } else {
      const isCap = isCaptainActor(s);
      const reconciled = reconcileColonialGroomAndComp(
        colonialGroomMask(sex, globalIdx, { isCaptain: isCap, isSoldier: true }),
        fullComp,
        sex,
        { isCaptain: isCap, seed: globalIdx },
      );
      s.compMask = reconciled.compMask;
      s.dress = reconciled.dress;
    }
    s.scale.fill((s.sex === 'female' ? 1.04 : 1.02) * (1 + ((globalIdx % 3) - 1) * 0.02));
    s.position.set([wx, wy, wz]);
    const half = s.yaw * 0.5;
    s.rotation.set([0, Math.sin(half), 0, Math.cos(half)]);
    gltfTRS(s.transform, s.position, s.rotation, s.scale);
    return s;
  });
}

// A port whose country Castle and Commons' model founded mans its posts from that model's own roll of the place
// (`port.watch`, from the board its land was laid from: js/old-world-board.js): whoever holds the place for its lord
// has a captain's post, and the men of the hosts within it and of its watch take the others in the roll's order.
// Each figure is then that person: their name, their sex, and one face of their own wherever they stand. A post the
// roll has no one for stands empty. A port with no such roll keeps the company this game gives it.
function garrisonMuster(watch) {
  if (!watch || !Array.isArray(watch.men)) return null;
  const men = [...watch.men];
  let holder = watch.captain ?? null;
  return (s) => {
    if (holder && isCaptainActor(s)) { const person = holder; holder = null; return person; }
    return men.shift() ?? null;
  };
}
// Match a Town Model person's bio hair/complexion traits (`dark-haired`, `fair-haired`, `red-haired`, etc.)
// so enlisted First Mates and garrison watchmen visually match their own bio across both CPU and GPU 48-locus shaders.
const CREW_BIO_HAIR_SPECS = Object.freeze({
  black: { rgb: [20, 17, 16], eumelanin: 14, red: 1, graying: 1 },
  dark: { rgb: [34, 24, 19], eumelanin: 12, red: 2, graying: 1 },
  brown: { rgb: [72, 46, 29], eumelanin: 9, red: 3, graying: 2 },
  red: { rgb: [152, 62, 22], eumelanin: 3, red: 14, graying: 2 },
  fair: { rgb: [184, 146, 82], eumelanin: 2, red: 3, graying: 2 },
  grey: { rgb: [158, 154, 148], eumelanin: 7, red: 1, graying: 15 },
});

export function parseBioHairSpec(natureText) {
  const text = String(natureText ?? '').toLowerCase();
  if (!text) return null;
  if (/\b(grey|gray|white|silver|hoary)[\s-]*(haired|locks|beard)?\b/.test(text)) return { key: 'grey', ...CREW_BIO_HAIR_SPECS.grey };
  if (/\b(black|raven|jet|coal)[\s-]*(haired|locks)\b/.test(text)) return { key: 'black', ...CREW_BIO_HAIR_SPECS.black };
  if (/\b(dark)[\s-]*(haired|brown|locks)\b/.test(text)) return { key: 'dark', ...CREW_BIO_HAIR_SPECS.dark };
  if (/\b(red|ginger|auburn|flame|copper|sandy-red)[\s-]*(haired|locks)?\b/.test(text)) return { key: 'red', ...CREW_BIO_HAIR_SPECS.red };
  if (/\b(fair|blonde?|flaxen|golden|yellow)[\s-]*(haired|locks)\b/.test(text)) return { key: 'fair', ...CREW_BIO_HAIR_SPECS.fair };
  if (/\b(brown|chestnut|russet|nut-brown)[\s-]*(haired|locks)\b/.test(text)) return { key: 'brown', ...CREW_BIO_HAIR_SPECS.brown };
  return null;
}

export function applyBioTraitsToGenome(genome, natureText, age = 30) {
  if (!genome?.maternal || !genome?.paternal) return genome;
  const hair = parseBioHairSpec(natureText);
  if (hair) {
    const iEu = HUMAN_LOCUS_INDEX.hair_eumelanin;
    const iRed = HUMAN_LOCUS_INDEX.hair_pheomelanin_red;
    const iGray = HUMAN_LOCUS_INDEX.canities_graying_onset;
    genome.maternal[iEu] = hair.eumelanin;
    genome.paternal[iEu] = hair.eumelanin;
    genome.maternal[iRed] = hair.red;
    genome.paternal[iRed] = hair.red;
    if (hair.key === 'grey') {
      genome.maternal[iGray] = 15;
      genome.paternal[iGray] = 15;
    } else if (Number.isFinite(age) && age < 52) {
      genome.maternal[iGray] = Math.min(genome.maternal[iGray], 3);
      genome.paternal[iGray] = Math.min(genome.paternal[iGray], 3);
    }
  }
  const text = String(natureText ?? '').toLowerCase();
  if (/\b(fair of face|pale|fair-skinned)\b/.test(text)) {
    const iA = HUMAN_LOCUS_INDEX.skin_eumelanin_a, iB = HUMAN_LOCUS_INDEX.skin_eumelanin_b;
    genome.maternal[iA] = Math.min(genome.maternal[iA], 3);
    genome.paternal[iA] = Math.min(genome.paternal[iA], 3);
    genome.maternal[iB] = Math.min(genome.maternal[iB], 4);
    genome.paternal[iB] = Math.min(genome.paternal[iB], 4);
  } else if (/\b(swarthy|olive|dark of face|sun-browned)\b/.test(text)) {
    const iA = HUMAN_LOCUS_INDEX.skin_eumelanin_a;
    genome.maternal[iA] = Math.max(genome.maternal[iA], 7);
    genome.paternal[iA] = Math.max(genome.paternal[iA], 7);
  }
  return genome;
}

function buildEnlistedGenome(person, sex, seedOffset = 0) {
  const pid = Math.abs(Number(person?.id) | 0) || (101 + seedOffset);
  const src = person?.genome;
  const g = src?.maternal && src?.paternal
    ? { ...src, maternal: new Uint8Array(src.maternal), paternal: new Uint8Array(src.paternal) }
    : sampleFounderHumanGenome('iberian_atlantic', 1550 + pid * 31 + seedOffset, { sexXY: sex !== 'female', personId: pid });
  const natureText = person?.about?.nature ?? person?.nature ?? '';
  applyBioTraitsToGenome(g, natureText, person?.age ?? 30);
  return g;
}

export function garrisonEnlist(s, person) {
  const sex = person.sex === 'f' ? 'female' : 'male', faces = CREW_IDENTITIES.filter((one) => one.sex === sex);
  // One of a native people (a native fort's post, or a mate chosen in their town) is drawn as their people are, in
  // their culture's dress and their own of its looks; anyone else wears one of the company's faces.
  if (s.indigenous) {
    const look = indigenousDress(s.cultureId, sex, Math.abs(person.id | 0), { role: s.role ?? '' });
    Object.assign(s, { soul: person, name: person.name, sex, modelVariant: `indigenous-${sex}`, shirt: look.shirt, trousers: look.trousers, skin: look.skin, hair: look.hair, face: look.face, dress: look.mask, compMask: 0 });
    s.scale.fill((sex === 'female' ? 1.04 : 1.02) * (1 + (((s.crewIndex ?? 0) % 3) - 1) * 0.02));
    return s;
  }
  const natureText = person.about?.nature ?? person.nature ?? '';
  const hairSpec = parseBioHairSpec(natureText);
  const redFaceIds = new Set(['rui', 'catarina']);
  const candidateFaces = hairSpec && hairSpec.key !== 'red'
    ? faces.filter((f) => !redFaceIds.has(f.id))
    : faces;
  const facePool = candidateFaces.length ? candidateFaces : faces;
  const identity = facePool[Math.abs(person.id | 0) % facePool.length], look = CREW_APPEARANCES[identity.id];
  const genome = buildEnlistedGenome(person, sex, s.crewIndex ?? 0);
  const biometrics = expressHumanPhenotype(genome, { ageYears: person.age ?? 30, activity: 0.72 });
  const hairLinear = hairSpec ? crewLinearColour(hairSpec.rgb) : crewLinearColour(look.hair);
  Object.assign(s, { soul: person, name: person.name, sex, identityId: identity.id, skin: crewLinearColour(look.skin), hair: hairLinear, face: [...look.face], genome, biometrics });
  const idx = s.crewIndex ?? 0;
  const isGarrison = Boolean(s.garrison);
  const fullComp = crewComponentMaskForActor(s, idx, { garrison: isGarrison });
  const isCap = isCaptainActor(s);
  const reconciled = reconcileColonialGroomAndComp(
    colonialGroomMask(sex, idx, { isCaptain: isCap, isSoldier: isGarrison }),
    fullComp,
    sex,
    { isCaptain: isCap, seed: idx },
  );
  s.compMask = reconciled.compMask;
  s.dress = reconciled.dress;
  s.scale.fill((sex === 'female' ? 1.04 : 1.02) * (1 + ((idx % 3) - 1) * 0.02));
  return s;
}

export function createFortGarrison(port) {
  // The works its board stands, then the walls of its seat (js/fort-plan.js portPostBuildings). Its walls are kept by
  // the model's watch alone: a port with no roll of its own mans only its works.
  const muster = garrisonMuster(port?.watch);
  const instances = muster ? portPostBuildings(port) : portWorkBuildings(port);
  const origin = [port?.center?.x ?? 0, 0, port?.center?.z ?? 0];
  const soldiers = [];
  // `units` is every building's men. `byBuilding` is by name, and two buildings of one plan may share a name.
  const byBuilding = new Map(), units = [];
  const rawUnits = [];
  let cursor = 0;
  for (const inst of instances) {
    const unit = createFortificationSoldiersForInstance(inst, cursor) ?? [];
    cursor += unit.length;
    rawUnits.push({ inst, unit });
  }
  // Who stands which post, in the order they were posted: the roll's, where the port has one.
  let posted = null;
  if (muster) {
    posted = [];
    // Deal the place's roll across all its non-indigenous works and walls in turn, so that a second castle across the
    // channel (as the Morro opposite La Punta at Havana) is manned alongside the first instead of standing empty, and
    // the town's wall alongside both.
    const managed = rawUnits.filter(({ inst, unit }) => !inst.indigenous && unit.length > 0).map((entry) => ({ ...entry, kept: [], next: 0 }));
    if (port?.watch?.captain) {
      for (const m of managed) {
        const idx = m.unit.findIndex(isCaptainActor);
        if (idx >= 0) {
          const person = muster(m.unit[idx]);
          if (person) { m.kept[idx] = garrisonEnlist(m.unit[idx], person); posted.push(m.kept[idx]); break; }
        }
      }
    }
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const m of managed) {
        while (m.next < m.unit.length && m.kept[m.next]) m.next++;
        if (m.next >= m.unit.length) continue;
        const person = muster(m.unit[m.next]);
        if (!person) { progressed = false; break; }
        m.kept[m.next] = garrisonEnlist(m.unit[m.next], person);
        posted.push(m.kept[m.next]);
        m.next++;
        progressed = true;
      }
    }
    for (const m of managed) m.entryUnit = m.kept.filter(Boolean);
    const byInst = new Map(managed.map((m) => [m.inst, m.entryUnit]));
    for (const r of rawUnits) if (!r.inst.indigenous) r.unit = byInst.get(r.inst) ?? [];
    // A port's own people of its indigenous works stand after the roll's.
    for (const r of rawUnits) if (r.inst.indigenous) posted.push(...r.unit);
  }
  for (const { inst, unit } of rawUnits) {
    if (!unit?.length) continue;
    for (const s of unit) {
      const relPos = [s.position[0] - origin[0], s.position[1] - origin[1], s.position[2] - origin[2]];
      gltfTRS(s.transform, relPos, s.rotation, s.scale);
      s._poseReady = true;
      if (!posted) soldiers.push(s);
    }
    inst.garrisonSoldiers = unit;
    units.push(unit);
    byBuilding.set(inst.id ?? inst.prefabId, unit);
  }
  if (posted) soldiers.push(...posted);
  // `watch` is the model's roll the posts were manned from, or null where the company is this game's own.
  const garrison = { port, origin, soldiers, byBuilding, units, time: 0, dateMs: null, watch: muster ? port.watch : null };
  if (port && typeof port === 'object') port.garrison = garrison;
  return garrison;
}

// Whoever had the stretch under him shot away comes down with it, to whatever is beneath. One walking a rampart
// keeps to what is left of his beat. Runs only when a building or a piece of a work has lost something since the last look.
function settleUnitOnFracture(unit, inst, host, state, garrison, mapPoint = null, holds = null) {
  const damage = host?.damageState;
  if (!state || state.brokenCount === (damage?.garrisonSawBroken ?? 0)) return;
  if (damage) damage.garrisonSawBroken = state.brokenCount;
  // Nothing in the air means this is a saved ruin coming back: he is already where he fell.
  const settled = state.flying.size === 0;
  let low = Infinity, high = -Infinity;
  for (const s of unit) { if (s.ly < low) low = s.ly; if (s.ly > high) high = s.ly; }
  const near = state.fracture.shards.filter((shard) => shard && shard.localMin[1] <= high + 0.2 && shard.localMax[1] >= low - 1.1);
  for (const s of unit) {
    if (holds && !holds(s.lx, s.lz)) continue;
    const [px, pz] = mapPoint ? mapPoint(s.lx, s.lz) : [s.lx, s.lz];
    const footing = footingUnder(state, px, s.ly, pz, near);
    // A body already lying there comes down with the stretch too, and has nothing more to say.
    if (footing.stood && !footing.stands) {
      garrisonSoldierFalls(state, s, inst, settled, garrison);
      continue;
    }
    if (s.casualtyState === 'fallen') continue;
    if (footing.floor !== null && footing.floor < s.ly - 0.05) {
      // What he stood on has gone, and the floor is a step below.
      s.homeBaseLy ??= s.baseLy;
      s.baseLy -= s.ly - footing.floor;
      s._poseReady = false;
    }
    if (s.routeSeg) {
      s.homeRouteSeg ??= [[...s.routeSeg[0]], [...s.routeSeg[1]]];
      const [a0, b0] = s.homeRouteSeg;
      const dx = b0[0] - a0[0], dz = b0[1] - a0[1], len = Math.hypot(dx, dz);
      if (len > 0.05) {
        const ux = dx / len, uz = dz / len;
        const proj = (s.lx - a0[0]) * ux + (s.lz - a0[1]) * uz;
        const steps = Math.max(1, Math.ceil(len / 0.5));
        let loD = proj, hiD = proj;
        for (let i = 1; i <= steps; i++) {
          const d = proj + (len * i) / steps;
          if (d > len + 1e-6) break;
          const x = a0[0] + ux * d, z = a0[1] + uz * d;
          if (holds && !holds(x, z)) { hiD = d; continue; }
          const [rx, rz] = mapPoint ? mapPoint(x, z) : [x, z];
          const there = footingUnder(state, rx, s.ly, rz, near);
          if (there.stood && !there.stands) break;
          hiD = d;
        }
        for (let i = 1; i <= steps; i++) {
          const d = proj - (len * i) / steps;
          if (d < -1e-6) break;
          const x = a0[0] + ux * d, z = a0[1] + uz * d;
          if (holds && !holds(x, z)) { loD = d; continue; }
          const [rx, rz] = mapPoint ? mapPoint(x, z) : [x, z];
          const there = footingUnder(state, rx, s.ly, rz, near);
          if (there.stood && !there.stands) break;
          loD = d;
        }
        s.routeSeg = [[a0[0] + ux * loD, a0[1] + uz * loD], [a0[0] + ux * hiD, a0[1] + uz * hiD]];
      }
    }
    if (!s.routeZ || Math.abs(s.routeZ[1] - s.routeZ[0]) <= 0.05) continue;
    s.homeRouteZ ??= [...s.routeZ];
    const [from, to] = s.homeRouteZ, length = Math.abs(to - from), steps = Math.max(1, Math.ceil(length / 0.5));
    let lo = s.lz, hi = s.lz;
    const dir = Math.sign(to - from) || 1;
    // Out each way from where he stands, as far as there is anything to stand on.
    for (let i = 1; i <= steps; i++) {
      const z = s.lz + (dir * length * i) / steps;
      if ((z - from) * dir > length + 1e-6) break;
      if (holds && !holds(s.lx, z)) { hi = z; continue; }
      const [rx, rz] = mapPoint ? mapPoint(s.lx, z) : [s.lx, z];
      const there = footingUnder(state, rx, s.ly, rz, near);
      if (there.stood && !there.stands) break;
      hi = z;
    }
    for (let i = 1; i <= steps; i++) {
      const z = s.lz - (dir * length * i) / steps;
      if ((z - from) * dir < -1e-6) break;
      if (holds && !holds(s.lx, z)) { lo = z; continue; }
      const [rx, rz] = mapPoint ? mapPoint(s.lx, z) : [s.lx, z];
      const there = footingUnder(state, rx, s.ly, rz, near);
      if (there.stood && !there.stands) break;
      lo = z;
    }
    s.routeZ = dir > 0 ? [lo, hi] : [hi, lo];
    s.targetZ = Math.abs(s.targetZ - hi) < Math.abs(s.targetZ - lo) ? hi : lo;
  }
}

function settleGarrisonOnWhatIsLeft(garrison) {
  for (const unit of garrison.units ?? garrison.byBuilding.values()) {
    const inst = unit[0]?.building, damage = inst?.damageState;
    // Each struck piece of a work carries its own shard state: check footing, step-down floor and rampart beat on it.
    for (const piece of damage?.struckPieces ?? []) {
      const pState = piece?.damageState?.fracture;
      if (!pState) continue;
      const cw = Math.cos(inst.yaw ?? 0), sw = Math.sin(inst.yaw ?? 0), cp = Math.cos(piece.yaw ?? 0), sp = Math.sin(piece.yaw ?? 0);
      const toPiece = (lx, lz) => {
        const dx = (inst.x ?? 0) + lx * cw + lz * sw - (piece.x ?? 0), dz = (inst.z ?? 0) - lx * sw + lz * cw - (piece.z ?? 0);
        return [dx * cp - dz * sp, dx * sp + dz * cp];
      };
      settleUnitOnFracture(unit, inst, piece, pState, garrison, toPiece, (lx, lz) => workPieceUnder(piece, inst, lx, lz));
    }
    // A work piece broken past its threshold brings down anyone left standing on it, even before its shards are cut.
    for (const entry of damage?.brokenPieces ?? []) {
      if (entry.seen) continue;
      entry.seen = true;
      const pState = entry.piece?.damageState?.fracture ?? null;
      for (const s of unit) if (workPieceUnder(entry.piece, inst, s.lx, s.lz)) garrisonSoldierFalls(pState, s, inst, entry.settled, garrison);
    }
    settleUnitOnFracture(unit, inst, inst, damage?.fracture, garrison);
  }
}

export function garrisonSoldierFalls(state, s, inst = {}, settled = false, garrison = state) {
  const cosY = Math.cos(inst.yaw ?? 0), sinY = Math.sin(inst.yaw ?? 0);
  const wx = (inst.x ?? 0) + (s.lx ?? 0) * cosY + (s.lz ?? 0) * sinY, wz = (inst.z ?? 0) - (s.lx ?? 0) * sinY + (s.lz ?? 0) * cosY;
  const slope = (s.lx ?? 0) * (inst.slopeX ?? 0) + (s.lz ?? 0) * (inst.slopeZ ?? 0);
  // `s.ly` is a height in the world, so a building whose pieces are not yet known leaves him on its own ground.
  const to = (state?.fracture ? restingHeightUnder(state, wx, wz, s.ly) : (inst.baseY ?? inst.y ?? 0)) - slope;
  const wasDown = s.casualtyState === 'fallen';
  s.homeBaseLy ??= s.baseLy;
  if (!wasDown) {
    s.casualtyState = 'fallen';
    s.fallenAtMs = Number.isFinite(garrison?.dateMs) ? garrison.dateMs : null;
    s.woundSeverity = Math.max(s.woundSeverity ?? 0, 0.72);
    const roll = (((s.crewIndex ?? 0) * 0.6180339887 + 0.23) % 1 + 1) % 1;
    recordCrewWound(s, 'fall', [wx, (s.ly ?? 2) + 0.45, wz], [0, -1, 0], roll);
  }
  s.walk = 0;
  s._poseReady = false;
  if (settled) s.baseLy = to;
  else {
    if (s.garrisonFall) s.garrisonFall.to = Math.min(s.garrisonFall.to, to);
    else s.garrisonFall = { to, speed: 0 };
    if (!wasDown && garrison && typeof garrison === 'object') {
      (garrison.audioEvents ??= []).push({
        type: 'casualty-scream',
        sex: s.sex ?? 'male',
        cause: 'aloft',
        position: [wx, s.ly ?? 4, wz],
      });
    }
  }
}

// A rebuilt building has its men back on its walls, as they were posted: all of them, or those `only` names.
export function reviveGarrisonSoldiers(building, only = null) {
  for (const s of building?.garrisonSoldiers ?? []) {
    if (only && !only(s)) continue;
    if (s.homeBaseLy !== undefined) s.baseLy = s.homeBaseLy;
    if (s.homeLxz) { s.lx = s.homeLxz[0]; s.lz = s.homeLxz[1]; }
    if (s.homeRouteZ) s.routeZ = s.homeRouteZ;
    if (s.homeRouteSeg) s.routeSeg = [[...s.homeRouteSeg[0]], [...s.homeRouteSeg[1]]];
    s.homeBaseLy = undefined;
    s.homeLxz = undefined;
    s.homeRouteZ = undefined;
    s.homeRouteSeg = undefined;
    s.garrisonFall = null;
    s.fallenElapsedS = 0;
    s.fallenAtMs = null;
    s.visible = true;
    s.casualtyState = 'able';
    s.health = 1;
    s.woundSeverity = 0;
    s.scorchAmount = 0;
    s.knockbackVx = 0;
    s.knockbackVz = 0;
    s.knockbackVy = 0;
    s.knockdownTimer = 0;
    s.phys = undefined;
    s.ragdoll = null;
    clearCrewWounds(s);
    s._poseReady = false;
  }
}

// A day, on the game's calendar when the caller gives its date, and otherwise in seconds stepped at this port.
export const GARRISON_CASUALTY_STAY_S = 86400;
const GARRISON_BODY_HEIGHT_M = 1.7;

// The craters a building has taken since its garrison last looked. Its list is capped and drops the oldest, so the
// place kept in it is the last crater seen and not a count. A rebuilt building has a new record, and a new list.
function garrisonFreshCraters(damage) {
  const craters = damage?.craters;
  if (!craters?.length) return null;
  const last = craters[craters.length - 1];
  if (damage.garrisonSawCrater === last) return null;
  const from = craters.lastIndexOf(damage.garrisonSawCrater) + 1;
  damage.garrisonSawCrater = last;
  damage.garrisonCraterSerial = (damage.garrisonCraterSerial ?? 0) + craters.length - from;
  return from ? craters.slice(from) : craters;
}

export function stepFortGarrison(garrison, dt = 0, wind = 0, dateMs = null) {
  if (!garrison?.soldiers?.length) return garrison;
  dt = Math.max(0, Math.min(0.1, Number.isFinite(dt) ? dt : 0));
  garrison.time = (garrison.time ?? 0) + dt;
  garrison.dateMs = Number.isFinite(dateMs) ? dateMs : null;
  settleGarrisonOnWhatIsLeft(garrison);
  for (const unit of garrison.units ?? garrison.byBuilding?.values() ?? []) unit.freshCraters = garrisonFreshCraters(unit[0]?.building?.damageState);
  const ox = garrison.origin[0], oy = garrison.origin[1], oz = garrison.origin[2];
  const blend = 1 - Math.exp(-dt * 8);
  for (const s of garrison.soldiers) {
    s.time += dt * 0.68;
    const inst = s.building;
    const dmg = inst?.damageState;
    // Men who come into being on a ruin fell with it while nobody was there: they lie where it left them, unheard.
    const firstLook = !s.garrisonSeen;
    s.garrisonSeen = true;
    if (dmg?.state === 'ruined' && s.casualtyState !== 'fallen') {
      garrisonSoldierFalls(dmg?.fracture, s, inst, firstLook, garrison);
      if (firstLook && Number.isFinite(dmg.lastHitDateMs)) s.fallenAtMs = dmg.lastHitDateMs;
    }
    if (s.casualtyState === 'fallen') {
      s.fallenElapsedS = (s.fallenElapsedS ?? 0) + dt;
      if (garrison.dateMs !== null) s.fallenAtMs ??= garrison.dateMs;
      const lain = garrison.dateMs !== null && Number.isFinite(s.fallenAtMs) ? (garrison.dateMs - s.fallenAtMs) / 1000 : s.fallenElapsedS;
      if (lain >= GARRISON_CASUALTY_STAY_S) {
        s.visible = false;
        continue;
      }
    } else {
      s.fallenElapsedS = 0;
      s.fallenAtMs = null;
    }
    // Shot that has taken a body to pieces leaves nothing to draw until the building is manned again.
    s.visible = !s.obliterated;
    const impacts = inst?.garrisonSoldiers?.freshCraters;
    if (impacts) {
      const serial = (dmg.garrisonCraterSerial ?? impacts.length) - impacts.length;
      const baseY = inst?.baseY ?? inst?.y ?? 0;
      for (let i = 0; i < impacts.length; i++) {
        const imp = impacts[i], k = serial + i;
        const lp = imp.localPosition;
        if (!lp) continue;
        const dx = s.lx - lp[0];
        const dz = s.lz - lp[2];
        // A body stands from his feet to his head, and a crater is where the shot struck, at whatever height.
        const craterY = imp.position?.[1] ?? baseY + lp[1], feet = s.ly ?? baseY;
        const dy = Math.max(0, feet - craterY, craterY - (feet + GARRISON_BODY_HEIGHT_M));
        const d = Math.hypot(dx, dy, dz);
        const flat = Math.hypot(dx, dz);
        // A magazine's crater is as wide as its blast. A shot's is the stone it broke, and its splinters go a few
        // times that far and no farther.
        const blastR = imp.isExplosion ? Math.max(6.0, (imp.radius ?? 2.0) * 3.2) : (imp.radius ?? 1.0) * 3.2;
        const killR = imp.isExplosion ? 5.5 : Math.min(2.6, (imp.radius ?? 1.0) * 1.6);
        if (d < blastR) {
          const prox = Math.max(0.15, 1 - d / blastR);
          const strength = imp.strength ?? imp.severity ?? 0.75;
          const dirX = flat > 1e-3 ? dx / flat : (((s.crewIndex ?? 0) % 2 === 0) ? 1 : -1);
          const dirZ = flat > 1e-3 ? dz / flat : 0.5;
          const cosB = Math.cos(inst?.yaw ?? 0), sinB = Math.sin(inst?.yaw ?? 0);
          const wDirX = dirX * cosB + dirZ * sinB;
          const wDirZ = -dirX * sinB + dirZ * cosB;
          const impulse = prox * (imp.isExplosion ? 8.5 : 4.8);
          s.homeLxz ??= [s.lx, s.lz];
          s.homeBaseLy ??= s.baseLy;
          s.knockbackVx = (s.knockbackVx ?? 0) + dirX * impulse;
          s.knockbackVz = (s.knockbackVz ?? 0) + dirZ * impulse;
          s.knockbackVy = Math.max(s.knockbackVy ?? 0, prox * (imp.isExplosion ? 4.4 : 2.6));
          s.collapseYaw = Math.atan2(wDirX, wDirZ);
          s.fallDir = ((s.crewIndex ?? 0) % 2 === 0) ? 1 : -1;
          s.scorchAmount = Math.min(1, (s.scorchAmount ?? 0) + prox * (imp.isExplosion ? 0.85 : 0.45));
          const roll = (((k + 1) * 0.6180339887 + (s.crewIndex ?? 0) * 0.7548776662) % 1 + 1) % 1;
          const hitY = (s.position?.[1] ?? s.ly ?? 0) + 0.35 + ((roll * 1.732) % 1) * 1.1;
          const sideSign = (((k + (s.crewIndex ?? 0)) % 2) === 0 ? 1 : -1) * 0.22;
          const worldHitOnBody = [
            (s.position?.[0] ?? inst?.x ?? 0) - wDirX * 0.18 + wDirZ * sideSign,
            hitY,
            (s.position?.[2] ?? inst?.z ?? 0) - wDirZ * 0.18 - wDirX * sideSign,
          ];
          recordCrewWound(s, imp.isExplosion || d < Math.min(2.2, killR) ? 'ball' : 'splinter', worldHitOnBody, [wDirX, 0.25, wDirZ], roll);
          const wasAble = s.casualtyState !== 'fallen';
          if (d < killR && strength > 0.45) {
            s.casualtyState = 'fallen';
            s.health = 0;
            s.woundSeverity = 1.0;
            if (wasAble) {
              s.fallenAtMs = garrison.dateMs;
              (garrison.audioEvents ??= []).push({
                type: 'casualty-scream',
                sex: s.sex ?? 'male',
                cause: 'blast',
                position: [s.position?.[0] ?? inst?.x ?? 0, s.position?.[1] ?? 2, s.position?.[2] ?? inst?.z ?? 0],
              });
            }
          } else {
            if (s.casualtyState !== 'fallen') {
              s.casualtyState = 'wounded';
              s.health = Math.max(0.25, (s.health ?? 1) - 0.45 * prox);
              s.woundSeverity = Math.min(1, Math.max(s.woundSeverity ?? 0, 0.45 + 0.45 * prox));
            }
            s.knockdownTimer = Math.max(s.knockdownTimer ?? 0, 1.4 + prox * 1.4);
          }
          s._poseReady = false;
        }
      }
    }
    if (dt > 0 && (Math.abs(s.knockbackVx ?? 0) > 1e-3 || Math.abs(s.knockbackVz ?? 0) > 1e-3 || (s.knockbackVy ?? 0) > 1e-3)) {
      s.homeLxz ??= [s.lx, s.lz];
      s.homeBaseLy ??= s.baseLy;
      s.lx += (s.knockbackVx ?? 0) * dt;
      s.lz += (s.knockbackVz ?? 0) * dt;
      const damp = Math.exp(-dt * 3.8);
      s.knockbackVx = (s.knockbackVx ?? 0) * damp;
      s.knockbackVz = (s.knockbackVz ?? 0) * damp;
      if ((s.knockbackVy ?? 0) > 1e-3) {
        const state = dmg?.fracture;
        const cosY0 = Math.cos(inst?.yaw ?? 0), sinY0 = Math.sin(inst?.yaw ?? 0);
        const wx0 = (inst?.x ?? 0) + s.lx * cosY0 + s.lz * sinY0;
        const wz0 = (inst?.z ?? 0) - s.lx * sinY0 + s.lz * cosY0;
        const hw = (inst?.width ?? 10) * 0.5 + 1.1, hl = (inst?.length ?? inst?.depth ?? 12) * 0.5 + 1.1;
        const offEdge = Math.abs(s.lx) > hw || Math.abs(s.lz) > hl;
        const slope = s.lx * (inst?.slopeX ?? 0) + s.lz * (inst?.slopeZ ?? 0);
        const footing = !offEdge && state?.fracture ? footingUnder(state, s.lx, s.ly, s.lz) : null;
        const floorTo = offEdge
          ? Math.max(0, inst?.baseY ?? inst?.y ?? 0) - slope
          : footing && footing.stood && !footing.stands
            ? Math.max(0, inst?.baseY ?? inst?.y ?? 0, restingHeightUnder(state, wx0, wz0, s.ly + 0.5)) - slope
            : footing?.floor !== null && footing?.floor !== undefined
              ? footing.floor - slope
              : (s.baseLy ?? 0);
        s.garrisonFall = { to: Math.min(s.baseLy ?? 0, floorTo), speed: -s.knockbackVy };
        s.knockbackVy = 0;
      } else {
        const hw = (inst?.width ?? 10) * 0.5 + 1.1, hl = (inst?.length ?? inst?.depth ?? 12) * 0.5 + 1.1;
        const baseGroundY = Math.max(0, inst?.baseY ?? inst?.y ?? 0);
        if ((Math.abs(s.lx) > hw || Math.abs(s.lz) > hl) && (s.baseLy ?? 0) > baseGroundY + 0.35) {
          const slope = s.lx * (inst?.slopeX ?? 0) + (s.lz ?? 0) * (inst?.slopeZ ?? 0);
          const groundTo = baseGroundY - slope;
          if (s.garrisonFall) s.garrisonFall.to = Math.min(s.garrisonFall.to, groundTo);
          else s.garrisonFall = { to: groundTo, speed: 0 };
        }
      }
      s._poseReady = false;
    }
    if (s.garrisonFall) {
      const fall = s.garrisonFall;
      fall.speed += 9.80665 * dt;
      s.baseLy = Math.max(fall.to, s.baseLy - fall.speed * dt);
      if (s.baseLy <= fall.to && fall.speed >= 0) s.garrisonFall = null;
      s._poseReady = false;
    }
    if ((s.knockdownTimer ?? 0) > 0) {
      s.knockdownTimer = Math.max(0, s.knockdownTimer - dt);
      s._poseReady = false;
    }
    let isDown = s.casualtyState === 'fallen' || (s.knockdownTimer ?? 0) > 0;
    // A body is posed afresh until it has come to rest, and then left as it lies.
    if (isDown && !s.ragdoll?.settled) {
      s._poseReady = false;
    }
    const underFire = (dmg?.fires?.length ?? 0) > 0 || (dmg?.state === 'burning');
    let moving = false;
    let working = false;

    if (!isDown && s.gunIndex !== null && inst?.gunnery?.guns?.[s.gunIndex]) {
      const gun = inst.gunnery.guns[s.gunIndex];
      if (gun.dismounted) {
        s.casualtyState = 'fallen';
        s.health = 0;
        s.woundSeverity = Math.max(s.woundSeverity ?? 0, 0.85);
        s._poseReady = false;
        isDown = true;
      } else {
        working = gun.loading || ['swab', 'load', 'ram', 'runout', 'prime', 'recoil'].includes(gun.stage);
      }
    }

    const engagedWatch = !isDown && Number.isFinite(s.engageYaw);
    // Gunners on an idle battery inspection beat hurry back to their exact cannon station the instant combat or loading begins.
    if (!isDown && (underFire || working) && s.homeGunLxz) {
      const gx = s.homeGunLxz[0] - s.lx, gz = s.homeGunLxz[1] - s.lz;
      const gDist = Math.hypot(gx, gz);
      if (gDist > 0.04) {
        const step = Math.min(gDist, 1.55 * dt);
        s.lx += (gx / gDist) * step;
        s.lz += (gz / gDist) * step;
        s.localYaw = Math.atan2(gx, gz);
        moving = step > 0;
        crewAdvanceWalk(s, step);
        s._poseReady = false;
      } else {
        s.lx = s.homeGunLxz[0];
        s.lz = s.homeGunLxz[1];
        s.localYaw = s.homeGunYaw ?? s.localYaw;
      }
    } else if (!isDown && !underFire && !working && !engagedWatch) {
      const seg = s.routeSeg ?? s.idleSeg;
      const segLen = seg ? Math.hypot(seg[1][0] - seg[0][0], seg[1][1] - seg[0][1]) : 0;
      if (seg && segLen > 0.08) {
        const isIdleGunner = !s.routeSeg && Boolean(s.idleSeg);
        if (s.wait > 0) {
          s.wait = Math.max(0, s.wait - dt);
          if (isIdleGunner && Number.isFinite(s.homeGunYaw)) s.localYaw = s.homeGunYaw;
        } else {
          const endIdx = s.targetEnd ? 1 : 0;
          const tx = seg[endIdx][0], tz = seg[endIdx][1];
          const dx = tx - s.lx, dz = tz - s.lz;
          const dist = Math.hypot(dx, dz);
          const speed = isIdleGunner ? 0.88 : 1.05;
          const step = Math.min(dist, speed * dt);
          if (dist > 1e-4) {
            s.lx += (dx / dist) * step;
            s.lz += (dz / dist) * step;
            s.localYaw = Math.atan2(dx, dz);
            moving = step > 0;
            crewAdvanceWalk(s, step);
            s._poseReady = false;
          }
          if (dist - step <= 1e-4) {
            s.targetEnd = endIdx ? 0 : 1;
            s.wait = (isIdleGunner ? 4.2 : 2.3) + ((s.crewIndex ?? 0) % 5) * 0.45;
            if (Number.isFinite(s.watchYaw)) s.localYaw = s.watchYaw;
            s._poseReady = false;
          }
        }
      } else if (s.routeZ && Math.abs(s.routeZ[1] - s.routeZ[0]) > 0.05) {
        if (s.wait > 0) {
          s.wait = Math.max(0, s.wait - dt);
        } else {
          const dz = s.targetZ - s.lz;
          const dist = Math.abs(dz);
          const speed = 1.02;
          const step = Math.min(dist, speed * dt);
          if (dist > 1e-4) {
            s.lz += Math.sign(dz) * step;
            s.localYaw = dz >= 0 ? 0 : Math.PI;
            moving = step > 0;
            crewAdvanceWalk(s, step);
            s._poseReady = false;
          }
          if (dist - step <= 1e-4) {
            s.targetZ = Math.abs(s.targetZ - s.routeZ[1]) < 1e-3 ? s.routeZ[0] : s.routeZ[1];
            s.wait = 2.4 + ((s.crewIndex ?? 0) % 5) * 0.45;
            s._poseReady = false;
          }
        }
      }
    }
    s.drillCode = (!isDown && !underFire && !working && !engagedWatch && s.casualtyState !== 'fallen' && s.casualtyState !== 'wounded') ? 4 : 1;

    const desiredYaw = engagedWatch ? s.engageYaw : ((s.localYaw ?? 0) + (inst?.yaw ?? 0));
    const yawDiff = Math.abs(Math.atan2(Math.sin(desiredYaw - s.yaw), Math.cos(desiredYaw - s.yaw)));

    if (!moving && !underFire && !working && s.walk < 1e-4 && s.brace < 1e-4 && s.work < 1e-4 && yawDiff < 1e-3 && s._poseReady) {
      s.walk = 0;
      s.brace = 0;
      s.work = 0;
      stepCrewPhysicsState(s, null, dt, garrison);
      continue;
    }

    if (!moving && s.walk > 0.02) {
      crewAdvanceWalk(s, s.walk * 0.45 * dt);
    }
    s.walk += (Number(moving) - s.walk) * blend;
    s.brace += (Number(underFire) - s.brace) * blend;
    s.work += (Number(working) - s.work) * blend;
    s.yaw = crewTurnTowards(s.yaw, desiredYaw, dt, 4.2);

    const cosY = Math.cos(inst?.yaw ?? 0);
    const sinY = Math.sin(inst?.yaw ?? 0);
    s.ly = (s.baseLy ?? s.ly) + s.lx * (inst?.slopeX ?? 0) + s.lz * (inst?.slopeZ ?? 0);
    const wx = (inst?.x ?? 0) + s.lx * cosY + s.lz * sinY;
    const wy = s.ly + 0.028;
    const wz = (inst?.z ?? 0) - s.lx * sinY + s.lz * cosY;
    s.x = wx;
    s.y = wy;
    s.z = wz;
    s.position.set([wx, wy, wz]);
    const half = s.yaw * 0.5;
    s.rotation.set([0, Math.sin(half), 0, Math.cos(half)]);
    gltfTRS(s.transform, [wx - ox, wy - oy, wz - oz], s.rotation, s.scale);
    stepCrewPhysicsState(s, null, dt, garrison);
    s._poseReady = !moving && s.walk < 1e-3 && yawDiff < 1e-3 && !(isDown && !s.ragdoll?.settled) && !s.garrisonFall;
  }
  return garrison;
}

const MAX_FORT_SOLDIERS_PER_BATCH = 96;
// Of a batch's slots, how many its captains may take from its soldiers.
const MAX_FORT_CAPTAINS_PER_BATCH = 8;

// From how far a garrison is drawn at all.
export const GARRISON_SIGHT_M = 1250;
// How far from its origin, the middle of the port, a garrison's people stand. A fort may guard the river mouth
// kilometres from the town.
export function garrisonReach(garrison) {
  let reach = 0;
  for (const s of garrison?.soldiers ?? []) reach = Math.max(reach, Math.hypot(s.position[0] - garrison.origin[0], s.position[2] - garrison.origin[2]));
  return reach;
}
// Whether a camera is near enough to any ground the garrison holds for it to be worth stepping and drawing.
export function garrisonWithinSight(garrison, camera, reach = garrisonReach(garrison)) {
  return Math.hypot(camera.x - garrison.origin[0], camera.z - garrison.origin[2]) <= reach + GARRISON_SIGHT_M;
}

export async function createFortSoldiers({
  device,
  frameUBO,
  transView,
  skyView,
  sampClamp,
  envCubeView,
  sunVisBuf,
  shadows,
  shader,
  format = 'rgba16float',
  samples = 4,
  shared = null,
  port = null,
  waterOptics = null,
  // How many bodies each of its batches has room for: a fort's many by default, or one for a lone figure.
  most = MAX_FORT_SOLDIERS_PER_BATCH,
}) {
  const B = GPUBufferUsage;
  const buffer = (label, data, usage) => {
    const b = device.createBuffer({ label, size: data.byteLength, usage: usage | B.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  };
  // Soldiers, the women of the post and its captains (male 'captain' + 'captain-female' when registered,
  // falling back cleanly to 'villager-female' before bake).
  const hasFemaleCap = hasFemaleCaptainBody();
  const { bodies, pipelines } = await loadCrewContinuum(
    { device, shader, format, samples, waterOptics },
    ['soldier', 'villager-female', 'captain', ...(hasFemaleCap ? ['captain-female'] : [])],
  );
  // The crew's group 0 names the captain's picture (bindings 13 and 14). The continuum binds it and never reads it, so
  // a garrison of its own holds a single texel.
  const captainTexture = shared?.captainTexture ?? placeholderCaptainTexture(device);
  const captainTexView = shared?.captainTexView ?? captainTexture.createView();
  const captainSampler = shared?.captainSampler ?? device.createSampler({ label: 'captain pigment', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 8 });
  const hullData = new Float32Array(52);
  hullData.set([1, 0, 0, 1], 0);
  hullData.set([0, 1, 0, 0], 4);
  hullData.set([0, 0, -1, 0], 0 + 8);
  hullData.set([3.6, 12, 1, 1], 12);
  const fortHullUBO = buffer('fort garrison hull ubo', hullData, B.UNIFORM);
  const dryMoistureBuf = buffer('fort garrison dry moisture', new Float32Array(16), B.STORAGE);
  // Each body is posed on its own rig. The indigenous pair waits for its port.
  const allModels = [bodies[0].standIn, bodies[1].standIn, null, null];
  const clipPipeline = shared?.clipPipeline ?? await createCrewClipPipeline(device, shader);
  const solver = await createCrewSolver(device, shader);
  // One run of a batch's slots cut and drawn through the continuum: its soldiers, or its captains after them.
  // They stand on the land, drawn on the ground the land draws there (js/continuum-ground.js).
  const fortCut = (b, body, capacity) => createCrewContinuumBatch({ device, pipelines, body, capacity, samples, frame: frameUBO, hull: fortHullUBO, bones: b.bones, actor: b.actor, main: b.mainResources, shadows, ground: true, genomes: b.genomesBuf });
  const indigenousBatchCache = new Map();
  // An indigenous batch wearing one culture's continuum body, kept for the next port of that culture.
  const continuumVariant = (b, body) => {
    if (indigenousBatchCache.has(body)) return indigenousBatchCache.get(body);
    const model = body.standIn;
    const entry = { model, body, clip: createCrewClipBatch(device, clipPipeline, model, b.bones, most, false, true), solve: createCrewSolveBatch(device, solver, model, b.bones, most, true), soldierCut: fortCut(b, body, most) };
    indigenousBatchCache.set(body, entry);
    return entry;
  };
  // Each culture's pair, fetched once; `cultureReady` holds those that have come. A pair that is not baked is an error
  // that names its files, and its people are not drawn.
  const cultureFetches = new Map(), cultureReady = new Map();
  const fetchCulture = (archetype) => {
    if (!cultureFetches.has(archetype)) {
      cultureFetches.set(archetype, loadCrewContinuumBodies(device, ['male', 'female'].map(sex => `${archetype}-${sex}`))
        .then(pair => { cultureReady.set(archetype, pair); return pair; })
        .catch(error => { console.error(`Crew continuum: the ${archetype} garrison cannot be drawn.`, error); return null; }));
    }
    return cultureFetches.get(archetype);
  };
  // A fort's captains are few. Each is one more body in the batch of his or her own sex, after its soldiers, cut from
  // that batch's storage as the captain's own sculpted body ('captain' for male, 'captain-female' or fallback for female).
  const captainBodies = [bodies[2], hasFemaleCap ? bodies[3] : bodies[1]];
  const captainModels = [captainBodies[0].standIn, captainBodies[1].standIn];
  const batches = allModels.map((model, i) => {
    const isIndigenousBatch = i === 2 || i === 3;
    const poses = new Float32Array(most * CREW_JOINT_COUNT * 16);
    const actors = new Float32Array(most * CREW_ACTOR_FLOATS);
    const genomesData = new Uint32Array(Math.max(1, most) * HUMAN_GENOME_WORDS);
    const bones = buffer('fort crew joints', poses, B.STORAGE);
    const actor = buffer('fort crew transforms', actors, B.STORAGE);
    const genomesBuf = buffer('fort crew genomes', genomesData, B.STORAGE);
    const mainResources = [{ buffer: frameUBO }, { buffer: fortHullUBO }, { buffer: bones }, { buffer: actor }, transView, sampClamp, envCubeView, { buffer: sunVisBuf }, { buffer: dryMoistureBuf }, skyView, { binding: 13, resource: captainTexView }, { binding: 14, resource: captainSampler }];
    if (isIndigenousBatch) return { model: null, captainModel: null, body: null, isIndigenousBatch, people: [], soldiers: 0, actors, bones, actor, genomesData, genomesBuf, mainResources, clip: null, solve: null, soldierCut: null, captainClip: null, captainSolve: null };
    const capBody = captainBodies[i];
    const capModel = captainModels[i];
    const clip = createCrewClipBatch(device, clipPipeline, model, bones, most, true, true);
    const captainClip = createCrewClipBatch(device, clipPipeline, capModel, bones, most, true, true);
    // A soldier near enough to see his hands is solved on the GPU, straight into the joints he is drawn from.
    const solve = createCrewSolveBatch(device, solver, model, bones, most, true);
    const captainSolve = createCrewSolveBatch(device, solver, capModel, bones, most, true);
    const b = { model, captainModel: capModel, isIndigenousBatch, people: [], soldiers: 0, actors, bones, actor, genomesData, genomesBuf, mainResources, clip, captainClip, solve, captainSolve, body: bodies[i], captainBody: capBody };
    return Object.assign(b, { soldierCut: fortCut(b, bodies[i], most), captainCut: fortCut(b, capBody, Math.min(MAX_FORT_CAPTAINS_PER_BATCH, most)) });
  });

  let activePort = null;
  let garrison = null;
  let reach = 0;
  let drawEnabled = false;
  let sampleTick = 0;
  let posesDirty = true;
  let worldOffsetX = 0, worldOffsetZ = 0;
  const localCamScratch = { x: 0, y: 0, z: 0, zoom: 1, fov: 55 };

  function releaseFortMusculo() {
    if (garrison?.soldiers) {
      for (const s of garrison.soldiers) {
        if (s?.torqueCtrl?.isMusculo && s._fortOwnedTorque) {
          releaseMusculoController(s.torqueCtrl);
          s.torqueCtrl = null;
          s._fortOwnedTorque = false;
        }
      }
    }
    for (const b of batches) {
      for (const s of b.people) {
        if (s?.torqueCtrl?.isMusculo && s._fortOwnedTorque) {
          releaseMusculoController(s.torqueCtrl);
          s.torqueCtrl = null;
          s._fortOwnedTorque = false;
        }
      }
    }
  }

  function syncPort(nextPort) {
    if (garrison && (!nextPort || nextPort.garrison !== garrison)) releaseFortMusculo();
    activePort = nextPort;
    posesDirty = true;
    // A port's posts are its works and walls; a party that brings its own garrison (the mate and captain ashore,
    // js/first-mate.js) stands wherever it is.
    if (!nextPort?.garrison?.soldiers?.length && !portPostBuildings(nextPort).length) {
      garrison = null;
      for (const b of batches) b.people = [];
      return;
    }
    garrison = nextPort.garrison ?? createFortGarrison(nextPort);
    const portCultureId = nextPort?.indigenousSettlement?.cultureId
      ?? garrison.soldiers.find(s => s.indigenous && s.cultureId)?.cultureId
      ?? null;
    const hasIndigenous = Boolean(portCultureId || garrison.soldiers.some(s => s.indigenous));
    if (hasIndigenous) {
      // The culture's pair, if it has come. Until it does that batch stands empty, and is filled when it comes.
      const archetype = indigenousArchetypeForCulture(portCultureId), pair = cultureReady.get(archetype);
      if (pair) pair.forEach((body, k) => { if (batches[2 + k].body !== body) Object.assign(batches[2 + k], continuumVariant(batches[2 + k], body)); });
      else {
        for (const b of batches.slice(2)) Object.assign(b, { model: null, body: null, clip: null, solve: null, soldierCut: null });
        fetchCulture(archetype).then(came => { if (came && activePort === nextPort && garrison) { came.forEach((body, k) => Object.assign(batches[2 + k], continuumVariant(batches[2 + k], body))); posesDirty = true; assignSlots(); } });
      }
    } else {
      for (const b of batches.slice(2)) Object.assign(b, { model: null, body: null, clip: null, solve: null, soldierCut: null });
    }
    reach = garrisonReach(garrison);
    hullData[16] = garrison.origin[0] + worldOffsetX;
    hullData[17] = garrison.origin[1];
    hullData[18] = garrison.origin[2] + worldOffsetZ;
    device.queue.writeBuffer(fortHullUBO, 0, hullData);
    assignSlots();
  }
  // Who of the garrison is in which batch's slots, and what each wears.
  function assignSlots() {
    batches.forEach((b, index) => {
      const sex = index % 2 ? 'female' : 'male';
      // A batch whose body has not come draws nobody yet.
      const ofSex = b.model ? garrison.soldiers.filter(s => Boolean(s.indigenous) === b.isIndigenousBatch && s.sex === sex) : [];
      // An indigenous batch has no captain's run: a captain there is drawn as any other of its people.
      const captains = b.captainCut ? ofSex.filter(isCaptainActor) : [];
      const soldiers = ofSex.filter(s => !captains.includes(s)).slice(0, most - Math.min(captains.length, MAX_FORT_CAPTAINS_PER_BATCH, most));
      b.people = [...soldiers, ...captains.slice(0, Math.min(MAX_FORT_CAPTAINS_PER_BATCH, most))];
      b.soldiers = soldiers.length;
      b.soldierPeople = soldiers;
      b.captainPeople = b.people.slice(soldiers.length);
    });
    for (const b of batches) {
      const canUseExplicitGenomes = Boolean(b.genomesData && b.people.length > 0 && b.people.every((p) => {
        const idVal = Number.isInteger(p.faceIdentity) ? p.faceIdentity : (Number.isInteger(p.soul?.id) ? p.soul.id : null);
        return idVal === null || idVal >= most;
      }));
      if (b.genomesData) b.genomesData.fill(0);
      for (let i = 0; i < b.people.length; i++) {
        const s = b.people[i], own = i < b.soldiers;
        s.walkClipDuration = (own ? b.model : b.captainModel).animator.clips.get('Walk').duration;
        const offset = i * CREW_ACTOR_FLOATS;
        b.actors.set(s.transform, offset);
        b.actors.set(s.shirt, offset + 16);
        b.actors.set(s.trousers, offset + 20);
        b.actors.set(s.skin, offset + 24);
        b.actors.set(s.hair, offset + 28);
        b.actors.set(s.face, offset + 32);
        b.actors[offset + 35] = packCrewFaceW(s.face[3], s.compMask ?? 0, Boolean(s.indigenous));
        b.actors[offset + 19] = Number(!s.visible);
        b.actors[offset + 23] = 1;
        b.actors[offset + 27] = crewBodyKind(s, own || (b.captainBody?.manifest?.sex === s.sex));
        // A fort's moisture lookup is always the first entry, so the whole of this slot's fraction is free.
        b.actors[offset + 31] = (s.dress ?? 0) / DRESS_MASK_SCALE;
        if (canUseExplicitGenomes) {
          let g = s.genome ?? s.soul?.genome ?? null;
          if (!g) {
            const pool = s.indigenous ? 'caribbean_taino' : 'iberian_atlantic';
            const pid = Math.abs(Number(s.soul?.id) | 0) || (200 + i);
            g = sampleFounderHumanGenome(pool, 1550 + pid * 31 + i, { sexXY: s.sex !== 'female', personId: pid });
            applyBioTraitsToGenome(g, s.soul?.about?.nature ?? s.soul?.nature ?? '', s.soul?.age ?? 30);
            s.genome = g;
          }
          packHumanGenome(g, b.genomesData, i * HUMAN_GENOME_WORDS);
        }
      }
      if (b.genomesBuf && b.genomesData && b.people.length > 0) {
        device.queue.writeBuffer(b.genomesBuf, 0, b.genomesData, 0, Math.min(b.genomesData.length, Math.max(b.people.length, 2) * HUMAN_GENOME_WORDS));
      }
    }
  }
  if (port) syncPort(port);

  return {
    get state() { return garrison; },
    setPort(nextPort) { syncPort(nextPort); },
    refreshAppearance() {
      if (!garrison) return;
      posesDirty = true;
      assignSlots();
    },
    // `dateMs` is the game's date, by which a fallen soldier's day on the ground is counted.
    update(nextPort, dt, wind = 0, camera = null, stepSimulation = true, dateMs = null, worldOffset = null) {
      const nextOx = Number.isFinite(worldOffset?.x) ? worldOffset.x : 0;
      const nextOz = Number.isFinite(worldOffset?.z) ? worldOffset.z : 0;
      const offsetChanged = nextOx !== worldOffsetX || nextOz !== worldOffsetZ;
      if (offsetChanged) {
        worldOffsetX = nextOx;
        worldOffsetZ = nextOz;
      }
      if (nextPort !== activePort || (nextPort && nextPort.garrison && nextPort.garrison !== garrison)) {
        syncPort(nextPort);
      } else if (offsetChanged && garrison) {
        hullData[16] = garrison.origin[0] + worldOffsetX;
        hullData[18] = garrison.origin[2] + worldOffsetZ;
        device.queue.writeBuffer(fortHullUBO, 64, hullData, 16, 4);
      }
      if (!garrison || !garrison.soldiers.length) {
        drawEnabled = false;
        return;
      }
      let localCam = camera;
      if (camera && Number.isFinite(camera.x) && Number.isFinite(camera.z) && (worldOffsetX !== 0 || worldOffsetZ !== 0)) {
        localCamScratch.x = camera.x - worldOffsetX;
        localCamScratch.y = camera.y ?? 0;
        localCamScratch.z = camera.z - worldOffsetZ;
        localCamScratch.zoom = camera.zoom;
        localCamScratch.fov = camera.fov;
        localCam = localCamScratch;
      }
      if (localCam && Number.isFinite(localCam.x) && Number.isFinite(localCam.z) && !garrisonWithinSight(garrison, localCam, reach)) {
        drawEnabled = false;
        return;
      }
      if (stepSimulation && dt > 0) stepFortGarrison(garrison, dt, wind, dateMs);
      let minDist = Infinity;
      let anyVisible = false;
      if (localCam && Number.isFinite(localCam.x) && Number.isFinite(localCam.z)) {
        for (const s of garrison.soldiers) {
          if (!s.visible) continue;
          anyVisible = true;
          const d = Math.hypot(s.position[0] - localCam.x, (s.position[1] ?? 0) - (localCam.y ?? 0), s.position[2] - localCam.z);
          if (d < minDist) minDist = d;
        }
      } else {
        minDist = 0;
        anyVisible = garrison.soldiers.some(s => s.visible);
      }
      drawEnabled = minDist <= GARRISON_SIGHT_M && anyVisible;
      if (!drawEnabled) return;

      const stride = fortPoseStride(minDist);
      const everyone = posesDirty, shouldSamplePoses = posesDirty || (sampleTick++ % stride) === 0;
      posesDirty = false;
      for (const b of batches) {
        if (!b.people.length) continue;
        b.clip.begin(b.people.length);
        b.captainClip?.begin(b.people.length);
        b.solve.begin();
        b.captainSolve?.begin();
        for (let i = 0; i < b.people.length; i++) {
          // A captain's slot follows the soldiers', and is solved on the captain's own rig.
          const s = b.people[i], own = i < b.soldiers;
          const a = (own ? b.model : b.captainModel).animator, clips = own ? b.clip : b.captainClip, solve = own ? b.solve : b.captainSolve;
          const offset = i * CREW_ACTOR_FLOATS;
          const woundAmt = s.casualtyState === 'fallen'
            ? 1.0
            : s.casualtyState === 'wounded'
              ? Math.max(0.45, Math.min(0.95, s.woundSeverity ?? (1 - (s.health ?? 0.5))))
              : 0;
          const scorchAmt = Math.max(0, Math.min(0.95, s.scorchAmount ?? (s.casualtyState === 'fallen' ? 0.35 : s.casualtyState === 'wounded' ? 0.18 : 0)));
          const bandageSeed = (s.casualtyState === 'wounded' || s.casualtyState === 'fallen')
            ? (0.06 + (((s.crewIndex ?? i) * 0.37) % 0.32))
            : 0;
          const shirt = s.casualtyState === 'fallen'
            ? [s.shirt[0] * 0.55 + 0.20, s.shirt[1] * 0.32, s.shirt[2] * 0.32]
            : s.casualtyState === 'wounded'
              ? [s.shirt[0] * 0.78 + 0.12, s.shirt[1] * 0.62, s.shirt[2] * 0.62]
              : s.shirt;
          b.actors.set(s.transform, offset);
          b.actors.set(shirt, offset + 16);
          b.actors.set(s.trousers, offset + 20);
          b.actors.set(s.skin, offset + 24);
          b.actors.set(s.hair, offset + 28);
          b.actors.set(s.face, offset + 32);
          b.actors[offset + 35] = packCrewFaceW(s.face[3], s.compMask ?? 0, Boolean(s.indigenous));
          b.actors[offset + 31] = (s.dress ?? 0) / DRESS_MASK_SCALE;
          b.actors[offset + 19] = !s.visible ? 1.0 : (woundAmt * 0.45);
          b.actors[offset + 23] = (s.drillCode || 1) + scorchAmt * 0.42;
          b.actors[offset + 27] = crewBodyKind(s, own || (b.captainBody?.manifest?.sex === s.sex)) + bandageSeed;
          // Only someone close enough to see their hands needs a skeleton solved for them.
          const away = localCam ? Math.hypot(s.position[0] - localCam.x, (s.position[1] ?? 0) - (localCam.y ?? 0), s.position[2] - localCam.z) / crewLensZoom(localCam) : 0;
          // Lease live 807-muscle slots for the nearest healthy fort soldiers (reserving 24 slots for Captain/Mate/deck crew).
          // Externally driven actors (player Captain ashore, First Mate following ashore) own and step their own
          // musculoskeletal controllers with full player/navigation/obstacle inputs — never overwrite or release them here!
          const externallyDrivenTorque = s.stationKind === 'captain' || s.stationKind === 'mate'
            || Boolean(s.torqueCtrl?.isMusculo && !s._fortOwnedTorque);
          if (!externallyDrivenTorque) {
            const fortMuscRt = getGlobalMusculoRuntime();
            const fortMuscEligible = Boolean(fortMuscRt?.ready && fortMuscRt.hasSkill('walk'))
              && s.visible && s.casualtyState !== 'fallen' && s.casualtyState !== 'wounded'
              && !((s.knockdownTimer ?? 0) > 0) && dt > 1e-5
              && (s.torqueCtrl ? away <= 36 : away <= 28);
            if (fortMuscEligible) {
              const gx = s.position[0], gy = s.position[1] ?? 0, gz = s.position[2];
              const fortSurf = { y: gy, slopeX: 0, slopeZ: 0, mu: 0.85 };
              if (!s.torqueCtrl?.isMusculo) {
                const tc = createMusculoController({
                  actor: s,
                  sex: s.sex === 'female' ? 'female' : 'male',
                  x: gx, z: gz, yaw: s.yaw ?? 0, groundY: gy,
                  allowDeck: false, noFallback: true, reserveSlots: 24,
                });
                if (tc.slot >= 0) {
                  resetMusculoController(tc, { actor: s, x: gx, z: gz, yaw: s.yaw ?? 0, groundY: gy, surface: fortSurf });
                  s.torqueCtrl = tc;
                  s._fortOwnedTorque = true;
                }
              }
              if (s.torqueCtrl?.isMusculo && s.torqueCtrl.slot >= 0) {
                const tc = s.torqueCtrl;
                const dxF = gx - tc.state.pos[0], dzF = gz - tc.state.pos[2];
                const dF = Math.hypot(dxF, dzF);
                if (dF > 3.5 && !tc.state.fallen) {
                  resetMusculoController(tc, { actor: s, x: gx, z: gz, yaw: s.yaw ?? 0, groundY: gy, surface: fortSurf });
                }
                const walkOn = ((s.walk ?? 0) > 0.25 && dF > 0.25) || dF > 1.25;
                const spdF = walkOn ? Math.min(1.35, Math.max(0.55, dF * 0.95)) : 0;
                const headF = walkOn && dF > 0.3 ? Math.atan2(dxF, dzF) : (s.yaw ?? 0);
                stepMusculoController(tc, {
                  actor: s,
                  cmdSpeed: spdF,
                  desiredHeading: headF,
                  gazeHeading: headF,
                  sampleSurface: () => fortSurf,
                }, dt);
              }
            } else if (s.torqueCtrl?.isMusculo && s._fortOwnedTorque) {
              releaseMusculoController(s.torqueCtrl);
              s.torqueCtrl = null;
              s._fortOwnedTorque = false;
            }
          }
          const fortMuscActive = Boolean(s.torqueCtrl?.isMusculo && s.torqueCtrl.ready);
          const stirred = !s._poseReady && s.poseWasReady !== false;
          s.poseWasReady = s._poseReady;
          if (!fortMuscActive && crewClipOnly(away, s)) {
            clips.set(i, s.time, s.walkTime, s.walk);
            continue;
          }
          clips.off(i);
          if (fortMuscActive || fortPoseDue(s, shouldSamplePoses, everyone, stirred)) {
            // A shot that has just struck him is matched to a bone on a skeleton posed here, this once.
            if (s.pendingWounds?.length) resolveCrewWoundsOnSkeleton(a, s, null, false);
            if (!solve.add(i, s, null, dt, i, { work: false })) {
              a.sample('Idle', s.time, 'Walk', s.walkTime, s.walk);
              if (s.brace > 0.001) a.blend('Brace', s.time, s.brace);
              applyCrewRealism(a, s, null, dt);
              applyCrewWounds(a, s);
              device.queue.writeBuffer(b.bones, i * CREW_JOINT_COUNT * 64, a.palette);
            }
            crewPoseSolved(s);
          }
        }
        b.clip.upload();
        b.captainClip?.upload();
        b.solve.upload();
        b.captainSolve?.upload();
        device.queue.writeBuffer(b.actor, 0, b.actors, 0, b.people.length * CREW_ACTOR_FLOATS);
      }
      // Each run's cut is told who is in it, every frame the garrison is shown.
      const orderAt = (s) => crewContinuumOrder(s, dateMs);
      for (const b of batches) {
        b.soldierCut?.update(b.people.length ? b.soldierPeople : [], orderAt, true);
        b.captainCut?.update(b.people.length ? b.captainPeople : [], orderAt, true, b.soldiers);
      }
    },
    encodePose(pass) {
      if (!drawEnabled) return;
      for (const b of batches) if (b.people.length) { b.solve.encode(pass); b.captainSolve?.encode(pass); b.clip.encode(pass); b.captainClip?.encode(pass); }
      // Last, from the joints the garrison will be drawn with.
      for (const b of batches) { b.soldierCut?.encodeSelect(pass); b.captainCut?.encodeSelect(pass); }
    },
    draw(pass) {
      if (!drawEnabled) return;
      for (const b of batches) { b.soldierCut?.drawOpaque(pass); b.captainCut?.drawOpaque(pass); }
    },
    drawShadow(pass) {
      if (!drawEnabled) return;
      for (const b of batches) { b.soldierCut?.drawShadow(pass); b.captainCut?.drawShadow(pass); }
    },
    drawSubmerged(pass, above = false) {
      if (!drawEnabled) return;
      for (const b of batches) { b.soldierCut?.drawSubmerged?.(pass, above); b.captainCut?.drawSubmerged?.(pass, above); }
    },
    // For the continuum census: each run's indirect draws.
    continuumDraws() { return drawEnabled ? batches.flatMap(b => [...(b.soldierCut?.continuumDraws() ?? []), ...(b.captainCut?.continuumDraws() ?? [])]) : []; },
    destroy() {
      releaseFortMusculo();
      fortHullUBO.destroy();
      dryMoistureBuf.destroy();
      if (!shared?.captainTexture) captainTexture?.destroy?.();
      for (const entry of indigenousBatchCache.values()) {
        entry.clip.destroy();
        entry.solve.destroy();
        entry.soldierCut.destroy();
      }
      for (const b of batches) {
        if (!b.isIndigenousBatch) {
          b.clip.destroy();
          b.captainClip?.destroy();
          b.solve.destroy();
          b.captainSolve?.destroy();
          b.soldierCut?.destroy();
          b.captainCut?.destroy();
        }
        b.bones.destroy();
        b.actor.destroy();
      }
    },
  };
}
