import { HELM_EYE_X, HELM_EYE_Z, HULL_DRAFT, HULL_VERTICAL_SCALE, hullDeck, hullHalfWidth, hullScale, vesselVerticalScale, vesselDraft, vesselHull, modelDeck, modelDeckWidth } from './hull.js';
import {VICTORY_DESIGN,VICTORY_MASTS,victoryMastPoint,victoryHullHalfWidth,victoryHullDeck} from './models/victory.js';
import {RIG_MASTS,mastPoint} from './rigging.js';
import {PROCEDURAL_DESIGNS,proceduralHullWidth,proceduralHullDeck,proceduralDeck,proceduralKeelHalfWidth,proceduralProvisionDays} from './models/procedural.js';
import {ROWING_DESIGNS} from './models/rowing.js';
import {advanceRowing,rowingForces} from './rowing.js';
import {hullLoftSheer,hullLoftPoint} from './hull-loft.js';
import { advanceSails, sailForces } from './sailing.js';
import {createHullLateralDescriptor,evaluateHullLateral} from './hull-lateral.js';
import {computeArchetypeScaleSpec} from './ship-part-taxonomy.js';
import {stepVesselRopeChain} from './rope-wave.js';

export const KNOT_TO_MPS = 0.514444;
export const DEFAULT_PROVISION_DAYS = 60;
export const SEAWATER_DENSITY = 1025;
const boatNoRowingWater=()=>null;
// Authored departure manifest for the twelve-person company. The existing
// design waterline calibrates vessel + permanent ballast mass, not empty wood.
// Quantities are gameplay assumptions, not a recovered historical inventory.
export const BOAT_MANIFEST = Object.freeze({crew:12,personKg:80,waterKgPerDay:5,foodKgPerDay:1.5,casksKg:800,sparesKg:1500});
// Integrate the canonical hull once. At runtime loading only interpolates this
// table; it never adds ocean samples, meshes or GPU work. y is in design units.
const HYDRO_STEP = .005;
const HYDRO_DECK = hullDeck(0);
const HULL_HYDRO = (()=>{
  const rows=[];let volume=0,moment=0,previousArea=0,previousMoment=0;
  for(let j=0;j<=Math.round((HULL_DRAFT+HYDRO_DECK)/HYDRO_STEP);j++){
    const y=-HULL_DRAFT+j*HYDRO_STEP;let area=0,waterplaneMoment=0,longitudinalMoment=0,areaZ=0;
    for(let i=0;i<192;i++){
      const z=-6.4+(i+.5)*12/192,width=hullHalfWidth(z,y);
      area+=2*width*12/192;waterplaneMoment+=2/3*width**3*12/192;
      longitudinalMoment+=2*width*z*z*12/192;areaZ+=2*width*z*12/192;
    }
    if(j){volume+=(previousArea+area)*.5*HYDRO_STEP;moment+=(previousMoment+area*y)*.5*HYDRO_STEP;}
    rows.push({volume,moment,area,waterplaneMoment,longitudinalMoment:longitudinalMoment-areaZ*areaZ/Math.max(area,1e-9)});previousArea=area;previousMoment=area*y;
  }
  return rows;
})();
const VICTORY_HYDRO=(()=>{
  const rows=[];let volume=0,moment=0,previousArea=0,previousMoment=0;
  const draft=VICTORY_DESIGN.hull.draft;
  for(let j=0;j<=Math.ceil((draft+VICTORY_DESIGN.decks.main)/HYDRO_STEP);j++){
    const y=-draft+j*HYDRO_STEP;let area=0,waterplaneMoment=0,longitudinalMoment=0,areaZ=0;
    for(let i=0;i<192;i++){
      const z=-6+(i+.5)*12/192,w=victoryHullHalfWidth(z,y);
      area+=2*w*12/192;waterplaneMoment+=2/3*w**3*12/192;longitudinalMoment+=2*w*z*z*12/192;areaZ+=2*w*z*12/192;
    }
    if(j){volume+=(previousArea+area)*.5*HYDRO_STEP;moment+=(previousMoment+area*y)*.5*HYDRO_STEP;}
    rows.push({volume,moment,area,waterplaneMoment,longitudinalMoment:longitudinalMoment-areaZ*areaZ/Math.max(area,1e-9)});
    previousArea=area;previousMoment=area*y;
  }return rows;
})();
// Additional authored profiles have their own lazy table and manifest. Geometry
// queries are permitted before the separate playable-registry clearance gate.
const ADDITIONAL_HYDRO=new Map();
const additionalHydroDesign=id=>Object.hasOwn(PROCEDURAL_DESIGNS,id)?PROCEDURAL_DESIGNS[id]:null;
function hydroModelCode(id){
  if(id==='nina')return 0;if(id==='victory')return 1;
  const d=additionalHydroDesign(id);if(!d)throw Error('No hydrostatic hull geometry for '+id);
  if(!Number.isInteger(d.modelCode)||d.modelCode<2)throw Error('Invalid hydrostatic model code for '+id);
  return d.modelCode;
}
function additionalSheerMinimum(profile,bounds){
  const a=profile.sheerFore??0,b=profile.sheerAft??0,start=profile.stations[0],span=profile.stations.at(-1)-start;
  let minimum=Math.min(hullLoftSheer(profile,bounds[0]),hullLoftSheer(profile,bounds[1]));
  const A=Math.cbrt(a),B=Math.cbrt(b),t=A+B?A/(A+B):.5,z=start+span*t;
  if(z>bounds[0]&&z<bounds[1])minimum=Math.min(minimum,hullLoftSheer(profile,z));
  return minimum;
}
function additionalHydroTable(id){
  let table=ADDITIONAL_HYDRO.get(id);if(table)return table;
  const design=additionalHydroDesign(id);if(!design)throw Error('No hydrostatic hull geometry for '+id);
  const p=design.profile,k=design.keel,bounds=[p.stations[0],p.stations.at(-1)],bottom=p.levels[0];
  const minimumBody=bottom+additionalSheerMinimum(p,bounds);
  const minimumKeel=k?.kind==='profiled-ballast-fin'?k.sections[0].y:k?bottom+additionalSheerMinimum(p,k.bounds)-k.depth:minimumBody;
  const lower=k?.kind==='profiled-ballast-fin'?Math.min(minimumBody,minimumKeel):Math.min(bottom-(k?.depth??0),minimumBody,minimumKeel),deck=p.deck+additionalSheerMinimum(p,bounds);
  const rows=[],n=192,dz=(bounds[1]-bounds[0])/n;let volume=0,moment=0,previousArea=0,previousMoment=0;
  for(let j=0;j<=Math.ceil((deck-lower)/HYDRO_STEP);j++){
    const y=lower+j*HYDRO_STEP;let area=0,waterplaneMoment=0,longitudinalMoment=0,areaZ=0;
    for(let i=0;i<n;i++){
      const z=bounds[0]+(i+.5)*dz,bodyBottom=bottom+hullLoftSheer(p,z);
      const keel=k?.kind==='profiled-ballast-fin'?proceduralKeelHalfWidth(id,z,y):k&&z>=k.bounds[0]&&z<=k.bounds[1]&&y>=bodyBottom-k.depth&&y<bodyBottom?k.width*.5:0;
      const w=Math.max(keel,proceduralHullWidth(id,z,y));
      area+=2*w*dz;waterplaneMoment+=2/3*w**3*dz;longitudinalMoment+=2*w*z*z*dz;areaZ+=2*w*z*dz;
    }
    if(j){volume+=(previousArea+area)*.5*HYDRO_STEP;moment+=(previousMoment+area*y)*.5*HYDRO_STEP;}
    rows.push({volume,moment,area,waterplaneMoment,longitudinalMoment:longitudinalMoment-areaZ*areaZ/Math.max(area,1e-9)});
    previousArea=area;previousMoment=area*y;
  }
  table={design,rows,lower,deck,datumDraft:-bottom,physicalDraft:-Math.min(minimumBody,minimumKeel)};
  ADDITIONAL_HYDRO.set(id,table);return table;
}
function additionalHydrostatics(length,beam,waterline,id){
  if(!Number.isFinite(length)||!(length>0)||!Number.isFinite(beam)||!(beam>0)||!Number.isFinite(waterline))throw Error('Invalid additional hull dimensions or waterline');
  const table=additionalHydroTable(id),f=table.design.frame,sx=beam/f.beam,sy=f.verticalScale,sz=length/f.length;
  const at=Math.max(0,Math.min(table.rows.length-1,(waterline/sy-table.lower)/HYDRO_STEP));
  const i=Math.min(table.rows.length-2,Math.floor(at)),t=at-i,a=table.rows[i],b=table.rows[i+1];
  const mix=key=>a[key]+(b[key]-a[key])*t,volume=mix('volume')*sx*sy*sz;
  return {volume,mass:volume*SEAWATER_DENSITY,waterplaneArea:mix('area')*sx*sz,
    centreOfBuoyancy:volume>0?table.datumDraft*sy+mix('moment')*sx*sy*sy*sz/volume:0,
    waterplaneMoment:mix('waterplaneMoment')*sx**3*sz,longitudinalMoment:mix('longitudinalMoment')*sx*sz**3};
}
export function hullHydrostatics(length,beam,waterline=0,modelId='nina'){
  if(additionalHydroDesign(modelId))return additionalHydrostatics(length,beam,waterline,modelId);
  if(modelId!=='nina'&&modelId!=='victory')throw Error('No hydrostatic hull geometry for '+modelId);
  const victory=modelId==='victory',rows=victory?VICTORY_HYDRO:HULL_HYDRO,draft=victory?VICTORY_DESIGN.hull.draft:HULL_DRAFT;
  const [sx,,sz]=hullScale(length,beam),sy=victory?VICTORY_DESIGN.frame.verticalScale:HULL_VERTICAL_SCALE,at=Math.max(0,Math.min(rows.length-1,(waterline/sy+draft)/HYDRO_STEP));
  const i=Math.min(rows.length-2,Math.floor(at)),t=at-i,a=rows[i],b=rows[i+1];
  const mix=key=>a[key]+(b[key]-a[key])*t,volume=mix('volume')*sx*sy*sz;
  return {volume,mass:volume*SEAWATER_DENSITY,waterplaneArea:mix('area')*sx*sz,
    centreOfBuoyancy:volume>0?draft*sy+mix('moment')*sx*sy*sy*sz/volume:0,
    waterplaneMoment:mix('waterplaneMoment')*sx**3*sz,longitudinalMoment:mix('longitudinalMoment')*sx*sz**3};
}
const provisionSetting=value=>Number.isFinite(value)?Math.max(0,Math.min(120,value)):DEFAULT_PROVISION_DAYS;
const cargoSetting=value=>Number.isFinite(value)?Math.max(0,Math.min(100,value)):0;

export function boatHydrodynamics(length, beam, provisionDays, cargoTonnes=0,modelId='nina') {
  if(additionalHydroDesign(modelId))return additionalBoatHydrodynamics(length,beam,provisionDays,cargoTonnes,modelId);
  provisionDays??=DEFAULT_PROVISION_DAYS;
  provisionDays=provisionSetting(provisionDays);cargoTonnes=cargoSetting(cargoTonnes);
  const victory=modelId==='victory',base=hullHydrostatics(length,beam,0,modelId),sy=victory?VICTORY_DESIGN.frame.verticalScale:HULL_VERTICAL_SCALE;
  const M=victory?{...BOAT_MANIFEST,crew:820,casksKg:40000,sparesKg:60000}:BOAT_MANIFEST;
  const designDraft=victory?VICTORY_DESIGN.hull.draft:HULL_DRAFT,deck=victory?victoryHullDeck(0):HYDRO_DECK;
  const crewMass=M.crew*M.personKg,waterMass=M.crew*M.waterKgPerDay*provisionDays;
  const foodMass=M.crew*M.foodKgPerDay*provisionDays,storesMass=M.casksKg+M.sparesKg,cargoMass=cargoTonnes*1000;
  const loadMass=crewMass+waterMass+foodMass+storesMass+cargoMass;
  // Victory's authored service waterline includes the standard service manifest.
  // Integrate its own offsets; builders' tonnage never becomes kilograms.
  const standardLoad=M.crew*(M.personKg+(M.waterKgPerDay+M.foodKgPerDay)*DEFAULT_PROVISION_DAYS)+M.casksKg+M.sparesKg;
  const fixedMass=Math.max(base.mass*.3,base.mass-(victory?standardLoad:0)),mass=fixedMass+loadMass;
  // Preserve at least 15 cm to the lowest deck. Unsupported configurations are
  // explicitly reported as overloaded; this remains a non-flooding model.
  let low=victory?-designDraft*sy*.25:0,high=deck*sy-.15;
  const maximumMass=hullHydrostatics(length,beam,high,modelId).mass;
  for(let i=0;i<28;i++){
    const mid=(low+high)*.5;
    if(hullHydrostatics(length,beam,mid,modelId).mass<mass)low=mid;else high=mid;
  }
  const sinkage=(low+high)*.5,loaded=hullHydrostatics(length,beam,sinkage,modelId);
  const {volume,waterplaneArea}=loaded,draft=designDraft*sy+sinkage,freeboard=deck*sy-sinkage;
  // Authored effective coefficients, not a calibrated resistance curve.
  const wettedArea = 0.85 * length * (beam + 2 * draft);
  // Calibrate fixed vessel KG to the previous stability estimate, then add crew
  // on deck and secured stores/cargo low amidships. No free-surface tank slosh.
  const fixedKG=base.centreOfBuoyancy+base.waterplaneMoment/base.volume-beam*(victory?.08:.22);
  const crewKG=designDraft*sy+(victory?VICTORY_DESIGN.decks.quarter.height:1.5)*sy,storesKG=designDraft*sy-.45*sy;
  const centreOfGravity=(fixedMass*fixedKG+crewMass*crewKG+(loadMass-crewMass)*storesKG)/mass;
  const metacentricHeight=Math.max(.1,loaded.centreOfBuoyancy+loaded.waterplaneMoment/volume-centreOfGravity);
  const rollInertia=1.2*(fixedMass*((beam*.38)**2+(1.6*sy)**2+(fixedKG-centreOfGravity)**2)
    +crewMass*((beam*.3)**2+(crewKG-centreOfGravity)**2)
    +(loadMass-crewMass)*((beam*.18)**2+(storesKG-centreOfGravity)**2));
  const rollStiffness=mass*9.81*metacentricHeight;
  // Effective added-water inertia and damping are authored, not replica measurements.
  const rollDamping=2*.50*Math.sqrt(rollInertia*rollStiffness);
  const pitchInertia=1.5*(fixedMass*((length*.26)**2+(1.6*sy)**2+(fixedKG-centreOfGravity)**2)
    +crewMass*((length*.25)**2+(crewKG-centreOfGravity)**2)
    +(loadMass-crewMass)*((length*.18)**2+(storesKG-centreOfGravity)**2));
  const pitchStiffness=mass*9.81*Math.max(.1,loaded.centreOfBuoyancy+loaded.longitudinalMoment/volume-centreOfGravity);
  const pitchDamping=2*.70*Math.sqrt(pitchInertia*pitchStiffness);
  const addedMass=mass*.08,heaveOmega=Math.sqrt(SEAWATER_DENSITY*9.81*waterplaneArea/(mass+addedMass));
  return { modelCode:victory?1:0,length,beam,provisionDays,cargoTonnes,draft,sinkage,freeboard,volume,mass,addedMass,
    fixedMass,loadMass,crewMass,waterMass,foodMass,storesMass,cargoMass,overloadKg:Math.max(0,mass-maximumMass),
    waterplaneArea,centreOfGravity,heaveOmega,drag:0.5*SEAWATER_DENSITY*0.012*wettedArea,
    metacentricHeight,rollInertia,rollStiffness,rollDamping,pitchInertia,pitchStiffness,pitchDamping };
}

// Explicit authored loading placements for these new reconstructions, in metres
// above the main deck / design-unit height above the inner bottom. Not a Niña
// manifest fallback or a historical inventory inferred from reported tonnage.
export const ADDITIONAL_LOAD_PLACEMENT=Object.freeze({personCGAboveDeck:.9,storesAboveBottom:.35});
const boatRowingStructureCache=new Map();
function boatRowingStructure(id,length,beam){
  const key=id+'/'+length+'/'+beam;if(boatRowingStructureCache.has(key))return boatRowingStructureCache.get(key);
  const d=ROWING_DESIGNS[id],p=d.profile,sx=beam/d.frame.beam,sy=d.frame.verticalScale,sz=length/d.frame.length;
  const point=(z,y,side)=>hullLoftPoint(p,z,y,side).map((v,i)=>v*[sx,sy,sz][i]);
  let shellArea=0,shellMoment=0,woodVolume=0,woodMoment=0,benchVolume=0,mastVolume=0;
  const triangle=(a,b,c)=>{
    const u=b.map((v,i)=>v-a[i]),v=c.map((v,i)=>v-a[i]);
    const area=.5*Math.hypot(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]);
    shellArea+=area;shellMoment+=area*(a[1]+b[1]+c[1])/3;
  };
  const wood=(volume,y)=>{if(volume>0){woodVolume+=volume;woodMoment+=volume*y;}};
  const nz=96,ny=24,z0=p.stations[0],span=p.stations.at(-1)-z0,dz=span/nz,dy=(p.deck-p.levels[0])/ny;
  // Thin, uniform shell approximation on the actual outer loft, including a
  // flat keel floor where present. Its CG cannot escape the geometry's height.
  for(let i=0;i<nz;i++){
    const z=z0+i*dz,Z=z+dz;
    for(const side of [-1,1])for(let j=0;j<ny;j++){
      const y=p.levels[0]+j*dy,Y=y+dy,a=point(z,y,side),b=point(Z,y,side),c=point(Z,Y,side),e=point(z,Y,side);
      triangle(a,b,c);triangle(a,c,e);
    }
    const a=point(z,p.levels[0],-1),b=point(Z,p.levels[0],-1),c=point(Z,p.levels[0],1),e=point(z,p.levels[0],1);
    triangle(a,b,c);triangle(a,c,e);
  }
  const shellCentroidY=shellMoment/shellArea;wood(shellArea*d.shellThicknessMetres,shellCentroidY);
  // Floorboard thickness is an explicit authored loading approximation. Bench
  // and leg dimensions below match the visible rowing-ships geometry.
  for(let i=0;i<nz;i++){
    const z=z0+(i+.5)*dz,y=proceduralDeck(id,z),w=Math.max(0,proceduralHullWidth(id,z,y)*sx-d.shellThicknessMetres);
    const t=d.loading.structureFloorThicknessMetres;wood(2*w*dz*sz*t,y*sy-t*.5);
  }
  const benchZs=[...new Set([...d.stations.map(s=>s.seat[2]),...Object.values(d.crewStations).map(s=>s.z)])];
  for(const z of benchZs){
    const y=d.seatHeight+hullLoftSheer(p,z),w=Math.max(0,proceduralHullWidth(id,z,y)-d.shellThicknessMetres/sx);
    if(w<.1)continue;
    const volume=2*w*sx*(.032*sy)*(.13*sz);benchVolume+=volume;wood(volume,(y-.016)*sy);
    const floor=proceduralDeck(id,z),height=Math.max(0,y-.02-floor)*sy;
    wood(2*Math.PI*.022**2*sx*sz*height,(floor+y-.02)*sy*.5);
  }
  if(d.keel){const k=d.keel,n=48,step=(k.bounds[1]-k.bounds[0])/n;
    for(let i=0;i<n;i++){const z=k.bounds[0]+(i+.5)*step;wood(k.width*sx*k.depth*sy*step*sz,(p.levels[0]+hullLoftSheer(p,z)-k.depth*.5)*sy);}
  }
  for(const m of d.masts){
    const y=proceduralDeck(id,m.z),height=(m.height-y)*sy,a=m.radius,b=.018;
    const volume=Math.PI*sx*sz*height*(a*a+a*b+b*b)/3;
    const t=(a*a+2*a*b+3*b*b)/(4*(a*a+a*b+b*b));mastVolume+=volume;wood(volume,y*sy+height*t);
  }
  const cargo=d.equipment.cargo??[],cargoWeight=cargo.reduce((sum,c)=>sum+c.extent.reduce((v,x)=>v*x,1),0);
  const storesFloorY=cargoWeight?cargo.reduce((sum,c)=>sum+proceduralDeck(id,c.z)*sy*c.extent.reduce((v,x)=>v*x,1),0)/cargoWeight:proceduralDeck(id,0)*sy;
  // Only relative wood volumes place fixed mass. They do not claim a measured
  // hull weight or turn reported tonnage into displacement. Rig cloth/oar mass
  // and moving crew redistribution remain outside this static loading proxy.
  const result=Object.freeze({hullLocalY:woodMoment/woodVolume,storesHullLocalY:storesFloorY+.05,shellArea,shellCentroidY,woodVolume,benchVolume,mastVolume});
  boatRowingStructureCache.set(key,result);return result;
}
function additionalBoatHydrodynamics(length,beam,provisionDays,cargoTonnes,id){
  provisionDays=provisionSetting(provisionDays??proceduralProvisionDays(id));cargoTonnes=cargoSetting(cargoTonnes);
  const table=additionalHydroTable(id),d=table.design,M=d.loading,sy=d.frame.verticalScale;
  if(!M||!['crew','personKg','waterKgPerDay','foodKgPerDay','casksKg','sparesKg','gmBeamFraction'].every(key=>Number.isFinite(M[key])&&M[key]>=0)
    ||!(M.personKg>0)||!(M.gmBeamFraction>0)||!Number.isInteger(M.crew)||typeof M.designIncludesManifest!=='boolean')
    throw Error('No explicit loading manifest for '+id);
  if(Object.hasOwn(ROWING_DESIGNS,id)&&!(Number.isFinite(M.structureFloorThicknessMetres)&&M.structureFloorThicknessMetres>0))throw Error('No authored rowing floor structure for '+id);
  const base=additionalHydrostatics(length,beam,0,id),datumDraft=table.datumDraft*sy;
  const crewMass=M.crew*M.personKg,waterMass=M.crew*M.waterKgPerDay*provisionDays,foodMass=M.crew*M.foodKgPerDay*provisionDays;
  const storesMass=M.casksKg+M.sparesKg,cargoMass=cargoTonnes*1000,loadMass=crewMass+waterMass+foodMass+storesMass+cargoMass;
  const standardLoad=M.crew*(M.personKg+(M.waterKgPerDay+M.foodKgPerDay)*proceduralProvisionDays(id))+storesMass;
  const ballast=d.keel?.ballast,ballastMass=Number.isFinite(ballast?.massKg)?ballast.massKg:0;
  const fixedMass=Math.max(base.mass*.3,base.mass-(M.designIncludesManifest?standardLoad:0),ballastMass),mass=fixedMass+loadMass;
  const seated=Object.hasOwn(ROWING_DESIGNS,id),seats=seated?Object.values(d.crewStations):null;
  const structure=seated?boatRowingStructure(id,length,beam):null;
  const crewKG=seated?datumDraft+seats.reduce((sum,p)=>sum+p.y*sy,0)/seats.length+(M.personCGAboveSeat??.35):
    datumDraft+proceduralHullDeck(id,0)*sy+ADDITIONAL_LOAD_PLACEMENT.personCGAboveDeck;
  const storesKG=seated?datumDraft+structure.storesHullLocalY:ADDITIONAL_LOAD_PLACEMENT.storesAboveBottom*sy;
  // Legacy additional sailing hulls retain their authored GM calibration.
  // Open rowing craft instead place structure on their actual shell/equipment.
  const targetKG=base.centreOfBuoyancy+base.waterplaneMoment/base.volume-beam*M.gmBeamFraction;
  const structureMass=fixedMass-ballastMass,ballastKG=ballastMass?datumDraft+ballast.centre[1]*sy:0;
  // An explicit lead ballast is a real mass at its authored depth. Do not
  // silently cancel its righting lever by solving the hull KG back to a GM.
  const structureKG=seated?datumDraft+structure.hullLocalY:datumDraft+(d.profile.deck*.55)*sy;
  const fixedKG=seated?structureKG:ballastMass?(structureMass*structureKG+ballastMass*ballastKG)/fixedMass:
    ((fixedMass+standardLoad)*targetKG-crewMass*crewKG-(standardLoad-crewMass)*storesKG)/fixedMass;
  let low=-table.physicalDraft*sy,high=table.deck*sy-.15;
  const maximumMass=additionalHydrostatics(length,beam,high,id).mass;
  for(let i=0;i<28;i++){
    const mid=(low+high)*.5;if(additionalHydrostatics(length,beam,mid,id).mass<mass)low=mid;else high=mid;
  }
  const sinkage=(low+high)*.5,loaded=additionalHydrostatics(length,beam,sinkage,id),{volume,waterplaneArea}=loaded;
  const draft=table.physicalDraft*sy+sinkage,freeboard=table.deck*sy-sinkage;
  const centreOfGravity=(fixedMass*fixedKG+crewMass*crewKG+(loadMass-crewMass)*storesKG)/mass;
  const rawGM=loaded.centreOfBuoyancy+loaded.waterplaneMoment/volume-centreOfGravity,metacentricHeight=Math.max(.1,rawGM);
  const verticalRadius=(table.physicalDraft+table.deck)*sy*.35;
  const fixedRoll=ballastMass?structureMass*((beam*.38)**2+verticalRadius**2+(structureKG-centreOfGravity)**2)+ballastMass*((d.keel.width*beam/d.frame.beam*.25)**2+(ballastKG-centreOfGravity)**2):fixedMass*((beam*.38)**2+verticalRadius**2+(fixedKG-centreOfGravity)**2);
  const rollInertia=1.2*(fixedRoll
    +crewMass*((beam*.3)**2+(crewKG-centreOfGravity)**2)+(loadMass-crewMass)*((beam*.18)**2+(storesKG-centreOfGravity)**2));
  const rollStiffness=mass*9.81*metacentricHeight,rollDamping=2*.50*Math.sqrt(rollInertia*rollStiffness);
  const fixedPitch=ballastMass?structureMass*((length*.26)**2+verticalRadius**2+(structureKG-centreOfGravity)**2)+ballastMass*((ballast.centre[2]*length/d.frame.length)**2+(ballastKG-centreOfGravity)**2):fixedMass*((length*.26)**2+verticalRadius**2+(fixedKG-centreOfGravity)**2);
  const pitchInertia=1.5*(fixedPitch
    +crewMass*((length*.25)**2+(crewKG-centreOfGravity)**2)+(loadMass-crewMass)*((length*.18)**2+(storesKG-centreOfGravity)**2));
  const pitchStiffness=mass*9.81*Math.max(.1,loaded.centreOfBuoyancy+loaded.longitudinalMoment/volume-centreOfGravity);
  const pitchDamping=2*.70*Math.sqrt(pitchInertia*pitchStiffness),addedMass=mass*.08;
  const slenderness=length/Math.max(0.5,beam);
  const hullDragCoeff=seated?Math.max(0.0042,Math.min(0.0082,0.028/Math.max(3,slenderness))):0.012;
  const result={modelCode:hydroModelCode(id),length,beam,provisionDays,cargoTonnes,datumDraft,draft,sinkage,freeboard,volume,mass,addedMass,
    fixedMass,loadMass,crewMass,waterMass,foodMass,storesMass,cargoMass,overloadKg:Math.max(0,mass-maximumMass),waterplaneArea,centreOfGravity,
    heaveOmega:Math.sqrt(SEAWATER_DENSITY*9.81*waterplaneArea/(mass+addedMass)),drag:.5*SEAWATER_DENSITY*hullDragCoeff*.85*length*(beam+2*draft),
    metacentricHeight,rollInertia,rollStiffness,rollDamping,pitchInertia,pitchStiffness,pitchDamping};
  // Preserve the original four models' (and additional-family hulls') exact scalar object contract. Rich
  // provenance/placement diagnostics belong to rowing (4..6) and later-sail (7..8) vessels.
  if(d.modelCode>=4&&d.modelCode<=8)Object.assign(result,{ballastMass,ballastKG,
    referenceDisplacementKg:M.referenceDisplacementKg??null,referenceMassDifferenceKg:Number.isFinite(M.referenceDisplacementKg)?mass-M.referenceDisplacementKg:null,
    fixedKG,structureKG,crewKG,storesKG,rawGM,stabilityClamped:rawGM<.1,
    structureCGBasis:seated?'authored uniform wood shell/floor/bench/keel/mast volume':ballastMass?'authored hull and explicit lead ballast':'authored target GM',
    structureShellCentroidY:structure?.shellCentroidY??null,structureGeometricWoodVolume:structure?.woodVolume??null});
  return result;
}

// One angular momentum state per axis. Wave righting, sail torque and hull
// damping act on the same body; no wave-velocity tracking or added heel angle.
export function stepBoatRotation(boat, axis, waveAngle, moment, dt, addedDamping=0) {
  boat[axis] ??= 0;boat[axis+'Velocity'] ??= 0;
  if(!(dt>0)||!Number.isFinite(dt))return;
  const hydro=boat.hydrodynamics,I=hydro[axis+'Inertia'],K=hydro[axis+'Stiffness'];
  const speed=Math.abs(boatForwardSpeed(boat));
  const froude=speed/Math.sqrt(9.81*boat.length);
  // boatHydrodynamics preserves historical scalar damping (zeta=0.50 roll, 0.70 pitch);
  // dynamic seakeeping uses physical underdamped wooden-hull damping (zeta~0.41 roll, 0.35 pitch)
  // alongside hydrodynamic strip crossflow damping passed in via addedDamping.
  const axisDampScale=axis==='roll'?0.82:axis==='pitch'?0.50:1.0;
  const B=hydro[axis+'Damping']*axisDampScale*(1+Math.min(.25,froude*.8))+Math.max(0,addedDamping);
  const steps=Math.ceil(dt*120),h=dt/steps,key=axis+'Velocity';
  for(let i=0;i<steps;i++){
    const torque=moment+K*Math.sin(waveAngle-boat[axis]);
    boat[key]=(boat[key]+torque/I*h)/(1+B/I*h);
    boat[axis]+=boat[key]*h;
    // No capsize/flooding solver: bound out-of-model attitudes, retaining inertia inside it.
    const limit=Math.PI*0.42;
    if(Math.abs(boat[axis])>limit){boat[axis]=Math.sign(boat[axis])*limit;if(boat[axis]*boat[key]>0)boat[key]=0;}
  }
}

// Incident pressure gradients are already filtered over the hull footprint by
// the GPU probe. Fine visible chop must not tilt a twenty-metre rigid body.
export function boatWaveAttitude(slopeX,slopeZ,heading){
  const h=heading*Math.PI/180;
  return {roll:Math.atan(slopeX*Math.cos(h)+slopeZ*Math.sin(h)),
    pitch:Math.atan(slopeX*Math.sin(h)-slopeZ*Math.cos(h))};
}

export function boatForwardSpeed(boat) {
  return boat.surgeVelocity ?? (boat.propulsion === 'sail' ? 0 : boat.speed * KNOT_TO_MPS);
}

// How old a sea reading may be and still be steered by. A reading takes about three frames to come back, so this
// is reached near five frames a second: a hull must go on riding the waves however slowly the game is drawn.
export const WAVE_READING_LIFE_S = 0.6;

// World-space, incident-wave slopes arrive in the existing asynchronous probe.
// Never hold an old force indefinitely after a stalled readback or a scene edit.
export function boatWaveSlope(boat, time) {
  const age = time - boat.waveSampleTime;
  if (boat.waveRevision !== boat.revision || !(age >= 0)) return 0;
  const freshness = Math.exp(-Math.max(0, age - WAVE_READING_LIFE_S) / 0.15);
  const heading = boat.heading * Math.PI / 180;
  return (boat.waveSlopeX * Math.sin(heading) - boat.waveSlopeZ * Math.cos(heading)) * freshness;
}

// Long-wave Froude–Krylov approximation: F = -rho*g*volume*mean(wave slope).
// Sailing uses apparent-wind forces; manual mode retains the calm-water thrust.
// Both integrate through vessel inertia, resistance and incident-wave pressure.
// Share of the long-wave Froude-Krylov pressure force passed to surge. A game
// tuning (3dcbb60), not a derived coefficient: full coupling swung a caravel
// about 2.8 m/s through an ordinary 0.06-slope swell.
export const WAVE_SURGE_COUPLING = 0.68;
export function stepBoatSurge(boat, slope, dt, windSpeed = 0, windDirection = 0) {
  boat.leewayDistance = 0;
  boat.waterYawMoment=boat.sailYawMoment=boat.rowingYawMoment=boat.waterYawDamping=0;
  boat.leewayVelocity ??= 0;
  boat.roll ??= 0;boat.rollVelocity ??= 0;
  boat.pitch ??= 0;boat.pitchVelocity ??= 0;
  if (!(dt > 0) || !Number.isFinite(dt)) return 0;
  const modelId=boat.modelId??'nina';
  const modelCode=hydroModelCode(modelId);
  let hydro = boat.hydrodynamics;
  if (!hydro || hydro.length !== boat.length || hydro.beam !== boat.beam
      || hydro.modelCode!==modelCode || hydro.provisionDays!==provisionSetting(boat.provisionDays??(additionalHydroDesign(modelId)?proceduralProvisionDays(modelId):DEFAULT_PROVISION_DAYS)) || hydro.cargoTonnes!==cargoSetting(boat.cargoTonnes)) {
    hydro = boat.hydrodynamics = boatHydrodynamics(boat.length, boat.beam,boat.provisionDays,boat.cargoTonnes,boat.modelId);
  }
  // Sample the loaded underwater silhouette only when geometry/loading changes.
  // The descriptor is separate so the existing hydrostatic scalar API remains
  // inspectable; future hulls register geometry explicitly instead of becoming Niña.
  let lateral=boat.lateralHydrodynamics;
  if(!lateral||lateral.hydro!==hydro){
    lateral=boat.lateralHydrodynamics={hydro,
      descriptor:createHullLateralDescriptor({modelId,length:boat.length,beam:boat.beam,waterline:hydro.sinkage}),
      force:{},state:{cgY:hydro.centreOfGravity-(hydro.datumDraft??vesselDraft(boat))}};
  }
  const lateralState=lateral.state,lateralInertia=hydro.mass*(1+lateral.descriptor.addedMassRatio);
  const floodMass = Math.max(0, (boat.damage?.floodingTonnes ?? 0) * 1000);
  const inertia = hydro.mass + hydro.addedMass + floodMass * 0.45;
  const isSunk = Boolean(boat.damage?.sunk);
  const sinkRatio = (boat.damage?.floodingSinkage ?? 0) / Math.max(0.8, hydro.draft);
  const effFreeboard = Math.max(1.2, Math.min(2.6, hydro.freeboard ?? 1.8));
  const sinkProgress = isSunk ? Math.min(1, (boat.damage?.sinkingDepth ?? 0) / (effFreeboard * 1.5)) : 0;
  const rigInt = Math.max(0, Math.min(1, boat.damage?.rigIntegrity ?? 1));
  const hullInt = Math.max(0, Math.min(1, boat.damage?.hullIntegrity ?? 1));
  const mState = boat.damage?.mastState;
  const brokenSpars = mState ? (mState.fore || 0) + (mState.main || 0) + (mState.mizzen || 0) : 0;
  const rigWreckageDrag = 1 + (1 - rigInt) * 6.5 + brokenSpars * 2.8 + (1 - hullInt) * 3.2;
  const floodDragMul = isSunk ? (14 + sinkProgress * 55) : (1 + Math.min(5.5, sinkRatio * 2.6)) * rigWreckageDrag;
  const rigDrive = rigInt * rigInt * Math.max(0.08, 1 - brokenSpars * 0.18);
  const hullDrive = 0.65 + 0.35 * hullInt;
  const driveFactor = isSunk
    ? Math.max(0, 1 - sinkProgress * 1.8) * 0.08
    : Math.max(0.04, (1 - Math.min(0.75, sinkRatio * 0.45)) * rigDrive * hullDrive);
  const baseSailDragCoeff = 0.36 + 0.64 * (1 - rigInt);
  const sailing = boat.propulsion === 'sail';
  const rowing=Object.hasOwn(ROWING_DESIGNS,modelId),rowLoads=rowing?(boat.rowingLoads??={}):null;
  const external=boat.externalForce,heading=(boat.heading??0)*Math.PI/180;
  const upwind=sailing&&windSpeed>0?Math.min(1,Math.max(0,(Math.sin(windDirection-heading)+.70)/.45)):0;
  const savedSurge=boat.surgeVelocity,savedLeeway=boat.leewayVelocity;
  if((savedSurge??0)>0&&upwind>0){
    boat.surgeVelocity=savedSurge*(1-.90*upwind);
    boat.leewayVelocity=(savedLeeway??0)*(1-.90*upwind);
  }
  advanceSails(boat, dt, windSpeed, windDirection);
  boat.surgeVelocity=savedSurge;boat.leewayVelocity=savedLeeway;
  const target = boat.speed * KNOT_TO_MPS;
  const thrust = hydro.drag * target * Math.abs(target) * driveFactor;
  const waveForce = -1025 * 9.81 * hydro.volume * slope * WAVE_SURGE_COUPLING * (1 - sinkProgress * 0.85);
  // Pure sea-surface wave tilt (excluding flooding/grounding static list) drives lateral
  // Froude-Krylov wave sway and quartering-sea broaching yaw torque; zero on calm water.
  const waveSurfRoll = Number.isFinite(boat.waveSurfaceRoll) ? boat.waveSurfaceRoll : 0;
  const waveSurfPitch = Number.isFinite(boat.waveSurfacePitch) ? boat.waveSurfacePitch : 0;
  const waveSwayForce = -1025 * 9.81 * hydro.volume * Math.sin(waveSurfRoll) * WAVE_SURGE_COUPLING * 0.65 * (1 - sinkProgress * 0.85);
  const waveBroachYaw = -1025 * 9.81 * hydro.volume * boat.length * Math.sin(waveSurfPitch) * Math.sin(waveSurfRoll) * 0.14 * (1 - sinkProgress * 0.85);
  const orbX = Number.isFinite(boat.waveOrbitalX) ? boat.waveOrbitalX : 0;
  const orbZ = Number.isFinite(boat.waveOrbitalZ) ? boat.waveOrbitalZ : 0;
  const waveSurgeOrb = (orbX * Math.sin(heading) - orbZ * Math.cos(heading)) * (1 - sinkProgress * 0.85);
  const waveSwayOrb = (orbX * Math.cos(heading) + orbZ * Math.sin(heading)) * (1 - sinkProgress * 0.85);
  // Optional world-space loads (e.g. an anchor rode) pass through the same
  // inertial integrator as wind and wave pressure. Units: N, clockwise N m.
  const externalX=Number.isFinite(external?.x)?external.x:0,externalZ=Number.isFinite(external?.z)?external.z:0;
  const externalForward=externalX*Math.sin(heading)-externalZ*Math.cos(heading);
  const externalSide=externalX*Math.cos(heading)+externalZ*Math.sin(heading);
  const initial = boatForwardSpeed(boat);
  const attitude=boat.waveAttitude ?? boat.target ?? {roll:0,pitch:0};
  const scaleSpec=computeArchetypeScaleSpec(boat);
  const archetypeSailScale=scaleSpec.isDefaultScale?1:scaleSpec.sailAreaFactor;
  const refitSailMul = Number.isFinite(boat.refitSailDriveMultiplier) ? boat.refitSailDriveMultiplier : 1;
  const sailDriveScale=(modelId==='victory'?5.5:3.4*Math.sqrt(Math.max(1,boat.length/20)))*driveFactor*archetypeSailScale*refitSailMul;
  let velocity = initial, distance = 0, sideways = boat.leewayVelocity ?? 0, sidewaysDistance = 0;
  const steps = Math.ceil(dt * 120), h = dt / steps;
  for (let i = 0; i < steps; i++) {
    const aeroFactor=velocity>0&&upwind>0?1-.90*upwind:1;
    const loads = sailing ? sailForces(boat, windSpeed, windDirection, velocity*aeroFactor, sideways*aeroFactor, boat.roll ?? 0, boat.rollVelocity ?? 0, i > 0) : null;
    let blades=null;
    if(rowing){
      advanceRowing(boat,h,sailing?undefined:{effort:0,port:0,starboard:0});
      // Runtime requires an accepted actual-water field. The pure evaluator's
      // explicit flat-water default is never used implicitly by the game.
      blades=rowingForces(rowLoads,boat,{surge:velocity,sway:sideways,sampleWater:boat.rowingWater?.sample??boatNoRowingWater});
    }
    lateralState.surge=velocity-waveSurgeOrb;lateralState.sway=sideways-waveSwayOrb;lateralState.yawRate=boat.yawRate??0;
    lateralState.rollRate=boat.rollVelocity;lateralState.pitchRate=boat.pitchVelocity;lateralState.heaveRate=isSunk?0:(boat.heaveVelocity??0);
    lateralState.roll=boat.roll;lateralState.pitch=boat.pitch;
    const water=evaluateHullLateral(lateral.force,lateral.descriptor,lateralState);
    const waterRollMom=isSunk?water.rollMoment*(1-sinkProgress*0.9):water.rollMoment;
    // Put each local force at its actual depth/longitudinal station. Its
    // diagonal resistance is implicit; this avoids explicit drag overshoot.
    stepBoatRotation(boat,'roll',attitude.roll??0,(loads?.rollMoment??0)+(blades?.rollMoment??0)+waterRollMom+water.rollDamping*0.35*boat.rollVelocity,h,water.rollDamping*0.35);
    stepBoatRotation(boat,'pitch',attitude.pitch??0,(loads?.pitchMoment??0)+(blades?.pitchMoment??0),h);
    const lowSpeedDriveBoost=1+0.85*Math.max(0,1-Math.abs(velocity)/(3.0*KNOT_TO_MPS));
    const sailForward=loads?(loads.forward>0?loads.forward*sailDriveScale*lowSpeedDriveBoost:velocity>0?loads.forward*.15:loads.forward):thrust;
    const force = sailForward + (blades?.forward??0)+waveForce + externalForward+water.forward;
    const free = velocity + force / inertia * h;
    const froude = Math.abs(velocity) / Math.sqrt(9.81 * boat.length);
    const refitDragMul = Number.isFinite(boat.refitDragMultiplier) ? boat.refitDragMultiplier : 1;
    const drag = hydro.drag * floodDragMul * refitDragMul * (sailing && loads?.area > 0 ? baseSailDragCoeff + 120 * Math.max(0, froude - 0.28) ** 2 : 1);
    // Implicit signed quadratic drag: stable through zero and during reversals.
    const next = 2 * free / (1 + Math.sqrt(1 + 4 * drag / inertia * h * Math.abs(free)));
    distance += (velocity + next) * 0.5 * h;
    velocity = next;
    const lateralFree=sideways+((loads?.side??0)+(blades?.side??0)+waveSwayForce+externalSide+water.side+water.sideDamping*sideways)/lateralInertia*h;
    const nextSide=lateralFree/(1+water.sideDamping/lateralInertia*h);
    sidewaysDistance += (sideways + nextSide) * 0.5 * h; sideways = nextSide;
    boat.waterYawMoment+=(water.yawMoment+waveBroachYaw)/steps;boat.sailYawMoment+=(loads?.yawMoment??0)/steps;boat.waterYawDamping+=water.yawDamping/steps;
    boat.rowingYawMoment+=(blades?.yawMoment??0)/steps;
  }
  boat.yawLoadRevision=boat.revision;
  boat.surgeVelocity = velocity;
  boat.surgeAcceleration = (velocity - initial) / dt;
  boat.leewayVelocity = sideways; boat.leewayDistance = sidewaysDistance;
  sailForces(boat, windSpeed, windDirection, velocity, sideways, boat.roll ?? 0, boat.rollVelocity ?? 0, sailing && steps > 0);
  stepVesselRopeChain(boat, dt);
  return distance;
}

// Approximate rigid hull response to a 3 x 3 grid of actual ocean heights.
export function boatTargets(heights, length, beam) {
  const mean = (a, b, c) => (heights[a] + heights[b] + heights[c]) / 3;
  return {
    heave: heights.reduce((a, b) => a + b, 0) / 9,
    pitch: Math.atan2(mean(6, 7, 8) - mean(0, 1, 2), length),
    roll: Math.atan2(mean(2, 5, 8) - mean(0, 3, 6), beam),
  };
}

// Exact critically damped spring step: stable even when frame rate varies.
export function boatSpring(state, key, target, omega, dt, targetVelocity = 0) {
  const velocity = key + 'Velocity';
  const offset = state[key] - target;
  const relativeVelocity = (state[velocity] || 0) - targetVelocity;
  const c = relativeVelocity + omega * offset;
  const decay = Math.exp(-omega * dt);
  state[key] = target + targetVelocity * dt + (offset + c * dt) * decay;
  state[velocity] = targetVelocity + (relativeVelocity - omega * c * dt) * decay;
}

// Exact analytical underdamped spring step (0 < zeta < 1) for realistic buoyant heave overshoot,
// 100% frame-rate independent and unconditionally stable at any dt.
export function boatUnderdampedSpring(state, key, target, omega, zeta, dt, targetVelocity = 0) {
  if (!(dt > 0) || !Number.isFinite(dt)) return;
  if (zeta >= 0.999) { boatSpring(state, key, target, omega, dt, targetVelocity); return; }
  const velocity = key + 'Velocity';
  const w = Math.max(omega, 1e-4);
  const wd = w * Math.sqrt(1 - zeta * zeta);
  const offset = (state[key] || 0) - target;
  const relVel = (state[velocity] || 0) - targetVelocity;
  const decay = Math.exp(-zeta * w * dt);
  const cos = Math.cos(wd * dt), sin = Math.sin(wd * dt);
  const b = (relVel + zeta * w * offset) / wd;
  state[key] = target + targetVelocity * dt + decay * (offset * cos + b * sin);
  state[velocity] = targetVelocity + decay * ((b * wd - zeta * w * offset) * cos - (offset * wd + zeta * w * b) * sin);
}

// Transform a local look vector by hull roll, pitch, then compass heading.
export function boatRotate(out, x, y, z, heading, pitch, roll) {
  const cr = Math.cos(roll), sr = Math.sin(roll);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const ch = Math.cos(heading), sh = Math.sin(heading);
  const xx = cr * x - sr * y, yy = sr * x + cr * y;
  const yp = cp * yy - sp * z, zp = sp * yy + cp * z;
  out[0] = ch * xx - sh * zp; out[1] = yp; out[2] = sh * xx + ch * zp;
}
// Rudder lag and yaw inertia; a simple speed-dependent displacement-hull model.
export function stepBoatSteering(boat, command, dt) {
  if(!(dt>0)||!Number.isFinite(dt)){boat.waterYawMoment=boat.sailYawMoment=boat.rowingYawMoment=boat.waterYawDamping=0;return;}
  boat.rudderTarget = Math.max(-35, Math.min(35, boat.rudderTarget + command * 28 * dt));
  boatSpring(boat, 'rudder', boat.rudderTarget, 9, dt);
  const speed = boatForwardSpeed(boat);
  const current=boat.yawLoadRevision===boat.revision;
  const activeCanvas=current&&(boat.sailState?.area??0)>0;
  const helmScale=activeCanvas?0.65+0.95*(Math.abs(boat.rudder)/35)**2:0.65;
  const desired = Object.hasOwn(ROWING_DESIGNS,boat.modelId)?0:speed / Math.max(boat.length, 3) * Math.tan(boat.rudder * Math.PI / 180) * helmScale;
  const previous = boat.yawRate || 0;
  const response=0.9+boat.length*.06,decay=Math.exp(-dt/response);
  const waterDamping=current&&Number.isFinite(boat.waterYawDamping)?Math.max(0,boat.waterYawDamping):0;
  const steerage=activeCanvas?.015+.985/(1+(Math.abs(speed)/.20)**2):1;
  const sailWaterMoment=((current&&Number.isFinite(boat.sailYawMoment)?boat.sailYawMoment:0)+(current&&Number.isFinite(boat.waterYawMoment)?boat.waterYawMoment:0))*steerage;
  const yawMoment=(Number.isFinite(boat.externalForce?.yaw)?boat.externalForce.yaw:0)
    +sailWaterMoment+(current&&Number.isFinite(boat.rowingYawMoment)?boat.rowingYawMoment:0);
  const yawInertia=(boat.hydrodynamics?.mass??60000)*(boat.length**2+(boat.beam??boat.length*.3)**2)/12*1.5;
  // Measured load diagnostics for a helmsman's feed-forward. These report the
  // ordinary integration interval; they have no authority to alter motion.
  boat.steeringLoadAcceleration=yawMoment/yawInertia;
  boat.steeringResponse=response;
  // Retain the authored speed/reversed-flow rudder response, then balance actual
  // sail and underwater moments. The shared hull supplies passive yaw damping;
  // rudder deflection never creates surge force or a zero-flow turning assist.
  const damping=yawInertia/response+waterDamping;
  const equilibrium=((activeCanvas?damping:yawInertia/response)*desired+yawMoment+waterDamping*previous)/damping;
  const flowDecay=waterDamping?Math.exp(-dt*damping/yawInertia):decay;
  boat.yawRate=equilibrium+(previous-equilibrium)*flowDecay;
  boat.heading = ((boat.heading + (previous + boat.yawRate) * 0.5 * dt * 180 / Math.PI) % 360 + 360) % 360;
  // One surge interval feeds one steering interval; a paused/stale query cannot
  // keep applying an old sail or wave-related underwater moment indefinitely.
  boat.waterYawMoment=boat.sailYawMoment=boat.rowingYawMoment=boat.waterYawDamping=0;
}

export function helmDesignStation(boat){
  const side=boat.eyeSide??boat.sailState?.tack??1;
  const additional=additionalHydroDesign(boat.modelId),victory=boat.modelId==='victory',helm=additional?.helm??(victory?VICTORY_DESIGN.helm:null);
  const baseX=side*(helm?.x??HELM_EYE_X);
  const baseZ=victory?helm.z-.65*(1-Math.min(1,side*side)):helm?.z??HELM_EYE_Z;
  const baseEye=additional?Math.max(Number.isFinite(boat.eye)?boat.eye:-Infinity,proceduralDeck(additional.id,helm.z,helm.x)*additional.frame.verticalScale+helm.eyeAboveDeck):boat.eye;
  return {side,baseX,baseZ,baseEye,helmX:helm?.x??HELM_EYE_X,helmZ:helm?.z??HELM_EYE_Z};
}

export function crowsNestDesignStation(boat = {}) {
  const modelId = boat.modelId ?? 'nina';
  const scaleSpec = computeArchetypeScaleSpec(boat);
  const rigHeightScale = scaleSpec.isDefaultScale ? 1 : scaleSpec.rigHeightScale;
  if (modelId === 'victory') {
    const mainMast = VICTORY_MASTS[1];
    const y = 10.25;
    const [, , z] = victoryMastPoint(1, y);
    const [, headY, headZ] = victoryMastPoint(1, mainMast.height);
    const sy = vesselVerticalScale(boat);
    const eyeY = 12.62;
    const [, , eyeMastZ] = victoryMastPoint(1, eyeY);
    return {
      x: 0,
      y,
      z,
      headY,
      headZ,
      eyeX: 0,
      eyeZ: eyeMastZ - 0.32,
      eyeHeight: eyeY * sy * rigHeightScale,
      pennantLift: headY - y,
      showBasket: 0,
      showPennant: 1,
    };
  }
  const additional = additionalHydroDesign(modelId);
  if (additional && !additional.masts?.length) {
    const sy = additional.frame?.verticalScale ?? 1;
    const deckY = proceduralDeck(modelId, 0);
    return {
      x: 0,
      y: deckY + 1.0,
      z: 0,
      headY: deckY + 1.0,
      headZ: 0,
      eyeX: 0,
      eyeZ: -0.35,
      eyeHeight: (deckY + 1.5) * sy,
      pennantLift: 0,
      showBasket: 0,
      showPennant: 0,
    };
  }
  if (additional?.masts?.length) {
    let tallest = additional.masts[0];
    let tallestIdx = 0;
    for (let i = 0; i < additional.masts.length; i++) {
      const m = additional.masts[i];
      if ((m.height ?? 0) > (tallest.height ?? 0)) {
        tallest = m;
        tallestIdx = i;
      }
    }
    const deckY = proceduralDeck(modelId, tallest.z ?? 0);
    const headY = tallest.height ?? 7.5;
    const mastSurfaces = (additional.surfaces ?? []).filter(
      (s) => s.mast === tallestIdx && s.kind === 'square'
    );
    let y = modelId === 'pinta' ? headY * 0.90 : headY * 0.86;
    if (modelId === 'flying-cloud') {
      y = 8.48;
    } else if (mastSurfaces.length >= 2) {
      const sorted = [...mastSurfaces].sort((a, b) => a.corners[0][1] - b.corners[0][1]);
      const lowerHeadY = sorted[0].corners[0][1];
      const upperFootY = sorted[1].corners[2][1];
      y = (lowerHeadY + upperFootY) * 0.5 - 0.28;
    }
    const t = Math.max(0, Math.min(1, (y - deckY) / Math.max(0.5, headY - deckY)));
    const z = (tallest.z ?? 0) + (tallest.rake ?? 0) * t;
    const headZ = (tallest.z ?? 0) + (tallest.rake ?? 0);
    const sy = additional.frame?.verticalScale ?? 0.8;
    const showBasket = modelId === 'pinta' || modelId === 'santa-maria' ? 1 : 0;
    let eyeY = y + 0.88;
    if (modelId === 'santa-maria') {
      eyeY = 10.46;
    } else if (modelId === 'flying-cloud') {
      eyeY = 8.68;
    } else if (modelId === 'gipsy-moth-iv') {
      eyeY = 10.48;
    }
    const eyeT = Math.max(0, Math.min(1, (eyeY - deckY) / Math.max(0.5, headY - deckY)));
    const eyeMastZ = (tallest.z ?? 0) + (tallest.rake ?? 0) * eyeT;
    return {
      x: 0,
      y,
      z,
      headY,
      headZ,
      eyeX: 0,
      eyeZ: eyeMastZ - 0.34,
      eyeHeight: eyeY * sy * rigHeightScale,
      pennantLift: Math.max(0.45, headY - y),
      showBasket,
      showPennant: 1,
    };
  }
  const sy = vesselVerticalScale(boat);
  const lengthScale = Math.max(0.85, Math.min(1.45, (boat.length || 20) / 20));
  const mastIdx = !scaleSpec.isDefaultScale && !scaleSpec.activeMasts.includes('fore') ? 1 : 0;
  const y = mastIdx === 1 ? 6.8 : 8.48;
  const [, , z] = mastPoint(mastIdx, y);
  const [, headY, headZ] = mastPoint(mastIdx, RIG_MASTS[mastIdx].height);
  const eyeY = y + 0.88;
  const [, , eyeMastZ] = mastPoint(mastIdx, eyeY);
  return {
    x: 0,
    y,
    z,
    headY,
    headZ,
    eyeX: 0,
    eyeZ: eyeMastZ - 0.34,
    eyeHeight: eyeY * sy * lengthScale,
    pennantLift: headY - y,
    showBasket: mastIdx === 0 ? 1 : 0,
    showPennant: 1,
  };
}

export function sternEnsignDesignStation(boat = {}) {
  const modelId = boat.modelId ?? 'nina';
  const hull = vesselHull(boat);
  const hullEndZ = hull.bounds?.[1] ?? 5.6;
  const additional = additionalHydroDesign(modelId);
  let aftSailZ = hullEndZ;
  if (additional?.surfaces?.length) {
    for (const s of additional.surfaces) {
      for (const c of s.corners ?? []) {
        if ((c[1] ?? 0) <= 6.5 && c[2] > aftSailZ) aftSailZ = c[2];
      }
    }
  } else if (modelId === 'nina') {
    aftSailZ = 6.24;
  } else if (modelId === 'victory') {
    aftSailZ = 6.45;
  }
  const z = Math.max(hullEndZ + 0.08, aftSailZ + 0.22);
  const sternDeckZ = hullEndZ - 0.05;
  const railLift = modelId === 'gipsy-moth-iv' ? 0.14 : (modelId === 'santa-maria' || modelId === 'pinta' || modelId === 'arab-dhow' || modelId === 'ottoman-xebec' || modelId === 'asian-junk' ? 0.38 : 0.45);
  const y = modelDeck(boat, sternDeckZ) + railLift;
  const outlickerSpan = Math.max(0.42, z - hullEndZ + 0.32);
  const showEnsign = modelId === 'taino-canoe' ? 0 : 1;
  return { x: 0, y, z, aftSailZ, hullEndZ, outlickerSpan, showEnsign };
}

export function setBoatViewStation(boat, station = 'deck') {
  if (!boat) return 'deck';
  boat.viewStation = station === 'crows-nest' ? 'crows-nest' : 'deck';
  return boat.viewStation;
}

export function resetDeckWalk(boat){
  boat.deckWalkX=0;
  boat.deckWalkZ=0;
  boat.deckWalkY=0;
  boat.deckWalkYVelocity=0;
}

export function deckStationLabel(boat){
  if(boat?.viewStation==='crows-nest')return "Crow's Nest";
  const walkX=boat.deckWalkX||0,walkZ=boat.deckWalkZ||0;
  if(Math.hypot(walkX,walkZ)<=0.25)return 'Deck';
  const {baseZ}=helmDesignStation(boat),z=baseZ+walkZ;
  if(z<-2.0)return 'Bow';
  if(z<1.6)return 'Waist';
  if(z>4.1)return 'Stern';
  return 'Quarter';
}

export function stepDeckWalk(boat,forwardInput,strafeInput,viewYaw,dt){
  if(!(dt>0)||!Number.isFinite(dt))return;
  if(boat.viewStation==='crows-nest')return;
  hydroModelCode(boat.modelId??'nina');
  const {side,baseX,baseZ,helmX,helmZ}=helmDesignStation(boat);
  let walkX=boat.deckWalkX||0,walkZ=boat.deckWalkZ||0;
  const mag=Math.hypot(forwardInput,strafeInput);
  if(mag>1e-5){
    const fwd=mag>1?forwardInput/mag:forwardInput;
    const str=mag>1?strafeInput/mag:strafeInput;
    const speedMps=Math.max(2.2,Math.min(5.2,(boat.length||20)*0.11));
    const cy=Math.cos(viewYaw||0),sy=Math.sin(viewYaw||0);
    const dxMeters=(fwd*sy+str*cy)*speedMps*dt;
    const dzMeters=(-fwd*cy+str*sy)*speedMps*dt;
    const scaleX=Math.max(0.25,(boat.beam||3.6)/3.6);
    const scaleZ=Math.max(0.5,(boat.length||12)/12);
    let curX=baseX+walkX+dxMeters/scaleX;
    let curZ=baseZ+walkZ+dzMeters/scaleZ;
    const [zMin,zMax]=vesselHull(boat).bounds;
    curZ=Math.max(zMin+0.55,Math.min(zMax-0.38,curZ));
    // Step round the vessel's own masts (its rig's stations and spar radii, plus a body's clearance), not another's.
    const modelId=boat.modelId??'nina',additional=additionalHydroDesign(modelId);
    const masts=modelId==='victory'?VICTORY_MASTS:additional?(additional.masts??[]):RIG_MASTS;
    for(const mast of masts){
      const mz=mast.z,clear=(mast.radius??mast.r??.14)+.14;
      const mdx=curX,mdz=curZ-mz,md=Math.hypot(mdx,mdz);
      if(md<clear){
        const nx=md>1e-4?mdx/md:(side||1),nz=md>1e-4?mdz/md:0;
        curX=nx*clear;curZ=mz+nz*clear;
      }
    }
    const maxHalfX=Math.max(0.18,modelDeckWidth(boat,curZ)-0.12);
    curX=Math.max(-maxHalfX,Math.min(maxHalfX,curX));
    walkX=boat.deckWalkX=curX-baseX;
    walkZ=boat.deckWalkZ=curZ-baseZ;
  }
  if(walkX!==0||walkZ!==0||Math.abs(boat.deckWalkY||0)>1e-5){
    const curX=baseX+walkX,curZ=baseZ+walkZ;
    const targetY=(modelDeck(boat,curZ,curX)-modelDeck(boat,helmZ,helmX))*vesselVerticalScale(boat);
    boat.deckWalkY??=targetY;
    boatSpring(boat,'deckWalkY',targetY,10,dt);
  }
}

// Stand to windward of the billowing canvas (or on the pier side when moored fast).
// The sailing model retains its tack near a dead run/calm; a critically damped crossing avoids a camera teleport.
export function stepBoatView(boat,dt){
  const moored = (boat.mooringRestraint ?? 0) > 0.08;
  // Stand opposite where the physical canvas actually hangs (canvasTack), even when a lateen yard
  // has not yet been transferred across the mast on a bad tack or in irons.
  const sailClearSide = Math.abs(boat.sailState?.canvasTack ?? 0) > 0.25
    ? Math.sign(boat.sailState.canvasTack)
    : (boat.sailState?.tack ?? 1);
  const side = moored && boat.mooringSide ? (boat.mooringSide === 'port' ? -1 : 1) : sailClearSide;
  if (boat.eyeSide === undefined || (!boat._eyeSideSynced && (boat.sailState || moored))) {
    boat.eyeSide = side;
    boat.eyeSideVelocity = 0;
    if (boat.sailState || moored) boat._eyeSideSynced = true;
  }
  const targetMoorBlend = moored ? 1 : 0;
  if (boat.mooringCameraBlend === undefined) boat.mooringCameraBlend = targetMoorBlend;
  else if (dt > 0) boat.mooringCameraBlend += (targetMoorBlend - boat.mooringCameraBlend) * (1 - Math.exp(-dt * 2.4));
  if(boat.viewStation==='crows-nest'||Math.hypot(boat.deckWalkX||0,boat.deckWalkZ||0)>0.05){
    boat.eyeSideVelocity=0;
    return;
  }
  boatSpring(boat,'eyeSide',side,4,dt);
}
// Exact deck camera design coordinates (including moored pier-side quarterdeck offset and deck-walk),
// shared by boatEyePosition and crew camera keep-out so both always reference the exact same eye anchor.
export function deckCameraDesignPosition(boat) {
  const { side, baseX, baseZ, baseEye, helmX, helmZ } = helmDesignStation(boat);
  const walkX = boat.deckWalkX || 0, walkZ = boat.deckWalkZ || 0;
  let designX = baseX, designZ = baseZ, eye = baseEye;
  const isMooredDeck = (boat.mooringRestraint ?? 0) > 0.08;
  const moorBlend = isMooredDeck ? (boat.mooringCameraBlend ?? 1) : (boat.mooringCameraBlend ?? 0);
  if (moorBlend > 1e-4 && walkX === 0 && walkZ === 0 && (boat.modelId ?? 'nina') === 'nina') {
    // When moored alongside a quay on the Niña caravel, step forward to the quarterdeck break rail
    // (clear of mainmast shrouds at x=0.65, z=2.36) for an unobstructed opening view of pier & port.
    const pierSide = boat.mooringSide === 'port' ? -1 : boat.mooringSide === 'starboard' ? 1 : (Math.sign(side) || 1);
    const clearX = pierSide * 1.06;
    const clearZ = 2.86;
    designX = baseX + (clearX - baseX) * moorBlend;
    designZ = baseZ + (clearZ - baseZ) * moorBlend;
  }
  if (walkX !== 0 || walkZ !== 0 || Math.abs(boat.deckWalkY || 0) > 1e-6) {
    designX = baseX + walkX;
    designZ = baseZ + walkZ;
    const deckDelta = Number.isFinite(boat.deckWalkY)
      ? boat.deckWalkY
      : (modelDeck(boat, designZ, designX) - modelDeck(boat, helmZ, helmX)) * vesselVerticalScale(boat);
    eye = baseEye + deckDelta;
  }
  return { x: designX, z: designZ, eye, side, moorBlend };
}

// World-space eye anchor; keeping it separate from the vessel allows inspection.
export function boatEyePosition(out, boat) {
  hydroModelCode(boat.modelId??'nina');
  if (boat.viewStation === 'crows-nest') {
    const cn = crowsNestDesignStation(boat);
    boatRotate(
      out,
      (cn.eyeX ?? cn.x) * (boat.beam || 3.6) / 3.6,
      cn.eyeHeight,
      (cn.eyeZ ?? cn.z) * (boat.length || 12) / 12,
      (boat.heading || 0) * Math.PI / 180,
      boat.pitch || 0,
      boat.roll || 0,
    );
    out[0] += boat.x || 0;
    out[1] += boat.heave || 0;
    out[2] += boat.z || 0;
    return out;
  }
  const { x: designX, z: designZ, eye } = deckCameraDesignPosition(boat);
  boatRotate(out, designX * boat.beam / 3.6, eye, designZ * boat.length / 12,
    boat.heading * Math.PI / 180, boat.pitch, boat.roll);
  out[0] += boat.x; out[1] += boat.heave; out[2] += boat.z;
  return out;
}
