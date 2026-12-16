import { HULL_DRAFT, HULL_VERTICAL_SCALE, vesselDeck, vesselDraft } from './hull.js';
import { SQUARE_RIG_MASTS } from './rigging.js';
import { SAIL_PLAN, createLateenPoses, advanceLateenRig } from './lateen.js';
import { createSailGeometry, createVictorySailGeometry, createSurfaceSailGeometry, updateSailGeometry, sailPanelForce } from './sail-aerodynamics.js';
import {PROCEDURAL_DESIGNS} from './models/procedural.js';
import {proceduralRigContext} from './additional-rig.js';
import {surfaceControlIndex} from './rig-surface.js';
export { SAIL_PLAN, runningRiggingLines } from './lateen.js';

// Authored caravel sail plan and aerodynamic response; not a calibrated polar.
// World wind is a velocity toward (cos(direction), sin(direction)) in X/Z.
// Active caravela latina; retain the converted square rig as a separate model plan.
function squareRigPoint(mast,y){
  const m=SQUARE_RIG_MASTS[mast],base=vesselDeck(m.z);
  return [0,y,m.z+m.rake*(y-base)/(m.height-base)];
}
export const SQUARE_RIG_PLAN = [
  {id:1,mast:0,kind:'square',z:squareRigPoint(0,6.4)[2]-.16,top:6.4,width:4.6,height:3.8,belly:.65},
  {id:2,mast:1,kind:'square',z:squareRigPoint(1,8)[2]-.20,top:8,width:6.3,height:5.4,belly:.9},
  {id:3,mast:2,kind:'lateen',corners:[[0,6.7,5.5],[0,2.5,1.35],[.7,3.7,6.2]],pivot:squareRigPoint(2,4.3),belly:.8},
];
export const SAIL_KEYS = ['sailFore', 'sailMain', 'sailMizzen'];
const SAIL_MAST_GROUPS = Object.freeze(['fore', 'main', 'mizzen']);
export const SAIL_AREAS = SAIL_PLAN.map(s=>{
  if(s.kind==='square')return s.width*s.height*.95;
  const a=s.corners[1].map((x,i)=>x-s.corners[0][i]),b=s.corners[2].map((x,i)=>x-s.corners[0][i]);
  return .5*Math.hypot(a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]);
});
// Neutral marine surface-layer profile, referenced to the weather control at 10 m.
// Fixed roughness is an approximation; atmospheric stability and directional shear are omitted.
const WIND_ROUGHNESS = 0.0002;
export function windAtHeight(speed, height) {
  return speed * Math.log(Math.max(height, WIND_ROUGHNESS) / WIND_ROUGHNESS) / Math.log(10 / WIND_ROUGHNESS);
}
const sailClamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const sailSmooth = (lo, hi, x) => { const t = sailClamp((x - lo) / (hi - lo), 0, 1); return t * t * (3 - 2 * t); };

export function sailingState(boat) {
  const id=boat.modelId??'nina',design=Object.hasOwn(PROCEDURAL_DESIGNS,id)?PROCEDURAL_DESIGNS[id]:null;
  if(!design&&id!=='nina'&&id!=='victory')throw Error('No sailing model for '+id);
  if (!boat.sailState) boat.sailState = {
    set: new Float64Array(SAIL_KEYS.map(key => sailClamp(boat[key] ?? 1, 0, 1))),
    squareYaw: 0, lateenYaw: 0, tack: 1, canvasTack: 1, forward: 0, side: 0, area: 0,
    apparentSpeed: 0, apparentAngle: 0, squareFill: 0, lateenFill: 0,
    squareTarget: 0, lateenTarget: 0, windSide: 0, windForward: 0, rollMoment: 0,
    pitchMoment:0, yawMoment:0, heaveForce:0, panelSide:new Float64Array(3), panelMoment:new Float64Array(3),
  };
  boat.sailState.rig??=createLateenPoses(boat.sailState.set);
  if(!boat.sailState.geometry){
    if(design){
      const active=new Set(design.surfaces.map(surfaceControlIndex));
      for(let i=0;i<3;i++)if(!active.has(i))boat.sailState.set[i]=boat.sailState.rig[i].deployed=0;
      boat.sailState.geometry=createSurfaceSailGeometry(design,proceduralRigContext(id));
    }else boat.sailState.geometry=id==='victory'?createVictorySailGeometry():createSailGeometry();
  }
  return boat.sailState;
}

function advanceSurfaceRig(s,boat,dt){
  const surfaces=s.geometry.design.surfaces,lateenMasts=[...new Set(surfaces.filter(p=>p.kind==='lateen').map(surfaceControlIndex))].sort((a,b)=>a-b);
  if(lateenMasts.length){
    const m=s.maneuver;
    // Reuse the working transfer lifecycle, but never raise/pass/lower a square
    // mast slot. Gathering all canvas during a lateen transfer remains allowed.
    if(m&&['raise','pass','lower'].includes(m.stage)&&!lateenMasts.includes(m.mast)){
      const next=lateenMasts.find(i=>i>=m.mast);if(next===undefined)m.stage='sheet';else m.mast=next;
    }
    // Crew assigned to a square mast must not gate the separate lateen yard
    // transfer. This proxy only supplies the controls consumed by the legacy
    // lifecycle; it never aliases or advances another vessel's state.
    const transferBoat=s.surfaceTransferBoat??={crewRigRate:new Float64Array(3)};
    for(let i=0;i<3;i++){
      transferBoat[SAIL_KEYS[i]]=boat[SAIL_KEYS[i]];
      transferBoat.crewRigRate[i]=lateenMasts.includes(i)?boat.crewRigRate?.[i]??1:1;
    }
    advanceLateenRig(s,transferBoat,dt);
    if(m)for(let i=0;i<3;i++)s.set[i]=s.rig[i].deployed;
    s.canvasTack=-lateenMasts.reduce((sum,i)=>sum+s.rig[i].side,0)/lateenMasts.length;
  }else{s.maneuver=null;s.canvasTack=s.tack;}
  const active=new Set(surfaces.map(surfaceControlIndex));
  for(let i=0;i<3;i++){
    if(!active.has(i))s.set[i]=s.rig[i].deployed=0;
    if(!lateenMasts.includes(i)){s.rig[i].dip=0;s.rig[i].deployed=s.set[i];s.rig[i].side=-s.tack;}
  }
}

export function apparentWind(out, heading, speed, sideways, windSpeed, windDirection) {
  const h = (heading ?? 0) * Math.PI / 180, wx = Math.cos(windDirection) * windSpeed, wz = Math.sin(windDirection) * windSpeed;
  out.windForward = wx * Math.sin(h) - wz * Math.cos(h) - speed;
  out.windSide = wx * Math.cos(h) + wz * Math.sin(h) - sideways;
  out.apparentSpeed = Math.hypot(out.windForward, out.windSide);
  out.apparentAngle = out.apparentSpeed > 1e-6 ? Math.atan2(-out.windSide, -out.windForward) : 0;
  // Retain the last tack near a dead run or calm to avoid chattering across the stern.
  const deadRun = out.windForward > 0 && Math.abs(out.apparentAngle) > 158 * Math.PI / 180;
  if (!deadRun && Math.abs(out.windSide) > 0.12) out.tack = out.windSide < 0 ? 1 : -1;
  const angle = Math.abs(out.apparentAngle), degrees = angle * 180 / Math.PI;
  out.squareTarget = out.tack * sailClamp((Math.PI / 2 - angle + 0.23) * (1 - sailSmooth(110, 165, degrees)), 0, Math.PI / 3);
  out.lateenTarget = -out.tack * sailClamp(angle * 0.5 - 0.12, 0.08, 1.2);
  return out;
}

// Canvas a mast can carry: integrity, reduced to 42% when sprung and nil once shot away.
export function sailMastCap(boat, i) {
  const group = SAIL_MAST_GROUPS[i];
  const integrity = boat.damage?.sunk ? 0 : sailClamp(boat.damage?.mastIntegrity?.[group] ?? 1, 0, 1);
  const state = boat.damage?.mastState?.[group] ?? 0;
  return integrity * (state >= 2 ? 0 : state === 1 ? 0.42 : 1);
}
// Setting the canvas settles at for a requested order; a damaged spar also spreads it poorly.
export function sailCanvasTarget(boat, i, requested = boat[SAIL_KEYS[i]] ?? 1) {
  const cap = sailMastCap(boat, i);
  return Math.min(sailClamp(requested, 0, 1), cap) * (0.25 + 0.75 * cap);
}
// Canvas above a damaged mast's limit carries away at once, without any hand on a line.
export function sailLosingCanvas(boat, i, set) {
  return (Boolean(boat.damage?.sunk) || sailMastCap(boat, i) < 1 - 1e-4) && set > sailCanvasTarget(boat, i) + 1e-4;
}

export function advanceSails(boat, dt, windSpeed, windDirection) {
  const s = sailingState(boat);
  apparentWind(s, boat.heading, boat.surgeVelocity ?? 0, boat.leewayVelocity ?? 0, windSpeed, windDirection);
  // This reconstruction's yard/shroud envelope permits 23 degrees of brace.
  // Forces use that physical stop too; do not draw one trim and simulate another.
  if(boat.modelId==='victory')s.squareTarget=sailClamp(s.squareTarget,-.4,.4);
  if(s.geometry.surfaceRig){
    const squares=s.geometry.design.surfaces.filter(p=>p.kind==='square'),limit=squares.length?Math.max(...squares.map(p=>p.braceLimit??Math.PI/3)):0;
    s.squareTarget=sailClamp(s.squareTarget,-limit,limit);
  }
  for (let i = 0; i < 3; i++) {
    const mastCap = sailMastCap(boat, i);
    const key = SAIL_KEYS[i];
    if (mastCap < 1 && typeof boat[key] === 'number' && boat[key] > mastCap) boat[key] = mastCap;
    const targetSet = sailCanvasTarget(boat, i);
    const rate = sailLosingCanvas(boat, i, s.set[i]) ? (boat.damage?.sunk ? 0.85 : 1.8) : 0.18 * (boat.crewSailRate?.[i] ?? 1);
    s.set[i] += sailClamp(targetSet - s.set[i], -dt * rate, dt * rate);
  }
  // Yards and lateen take time to brace/tack; forces use this actual trim.
  s.squareYaw += sailClamp(s.squareTarget - s.squareYaw, -dt * 0.55, dt * 0.55);
  s.lateenYaw += sailClamp(s.lateenTarget - s.lateenYaw, -dt * 0.65, dt * 0.65);
  if(boat.modelId==='victory'){
    for(let i=0;i<3;i++){s.rig[i].deployed=s.set[i];s.rig[i].side=-s.tack;}
    s.canvasTack=s.tack;
  }else if(s.geometry.surfaceRig)advanceSurfaceRig(s,boat,dt);
  else advanceLateenRig(s,boat,dt);
  // Pressure loads fill the canvas with a short response time. This state only
  // advances with time; querying forces never changes the geometry underneath it.
  for(const p of s.rig)p.fill+=((p.targetFill??0)-p.fill)*(1-Math.exp(-dt*4));
}

export function sailForces(boat, windSpeed, windDirection, velocity, sideways = 0,
  roll = boat.roll ?? 0, rollRate = boat.rollVelocity ?? 0, reuseGeometry = false) {
  const s = sailingState(boat);
  apparentWind(s, boat.heading, velocity, sideways, windSpeed, windDirection);
  s.forward=0;s.side=0;s.area=0;s.rollMoment=0;s.pitchMoment=0;s.yawMoment=0;s.heaveForce=0;s.squareFill=0;s.lateenFill=0;
  s.panelSide.fill(0);s.panelMoment.fill(0);
  const geometry=s.geometry,panels=reuseGeometry?geometry.panels:updateSailGeometry(geometry,boat,s.rig),force=geometry.force;
  const pitch=boat.pitch??0,pitchRate=boat.pitchVelocity??0,yawRate=boat.yawRate??0,heaveRate=boat.heaveVelocity??0;
  const cr=Math.cos(roll),sr=Math.sin(roll),cp=Math.cos(pitch),sp=Math.sin(pitch);
  const datum=boat.hydrodynamics?.datumDraft??vesselDraft(boat),cg=(boat.hydrodynamics?.centreOfGravity??datum)-datum;
  const relativeDirection=windDirection-(boat.heading??0)*Math.PI/180;
  const windX=Math.cos(relativeDirection),windZ=Math.sin(relativeDirection);
  // Heading is rotation about -worldY. In the heading-aligned load frame,
  // omega includes yaw and the pitch-rotated roll axis. Relative airflow must
  // subtract all rigid motion, including heave; otherwise rising/turning sails
  // see the air as if those components of their motion did not exist.
  const ox=pitchRate,oy=-yawRate-rollRate*sp,oz=rollRate*cp;
  const ripPenalty=(boat.damage?.sailRips??0)>0?Math.max(0.20,1-(boat.damage.sailRips)*0.045):1;
  for(let m=0;m<3;m++){
    let fill=0,area=0;
    const mGroup=SAIL_MAST_GROUPS[m];
    const mastInt=boat.damage?.sunk?0:sailClamp(boat.damage?.mastIntegrity?.[mGroup]??1,0,1);
    const mState=boat.damage?.mastState?.[mGroup]??0;
    const stateEff=mState>=2?0:mState===1?0.38:1;
    const mastEff=mastInt*mastInt*stateEff*ripPenalty;
    const group=geometry.groups?geometry.groups[m]:panels,start=geometry.groups?0:m*geometry.indices.length,count=geometry.groups?group.length:geometry.indices.length;
    for(let j=0;j<count;j++){
      const panel=group[start+j];
      const pt=panel.point,pn=panel.normal;
      const x=pt[0],y=pt[1],z=pt[2],nx=pn[0],ny=pn[1],nz=pn[2];
      const rx=cr*x-sr*(y-cg),ry=cp*(sr*x+cr*(y-cg))-sp*z,rz=sp*(sr*x+cr*(y-cg))+cp*z;
      const normalX=cr*nx-sr*ny,normalY=cp*(sr*nx+cr*ny)-sp*nz,normalZ=sp*(sr*nx+cr*ny)+cp*nz;
      const height=cp*(sr*x+cr*y)-sp*z-(boat.hydrodynamics?.sinkage??0);
      const localWind=windAtHeight(windSpeed,height);
      const wx=windX*localWind-sideways-(oy*rz-oz*ry);
      const wy=-heaveRate-(oz*rx-ox*rz),wz=windZ*localWind+velocity-(ox*ry-oy*rx);
      fill+=sailPanelForce(force,geometry.coefficients,normalX,normalY,normalZ,wx,wy,wz,panel.area,panel.aspect)*panel.area;
      const fx=force[0],fy=force[1],fz=force[2];
      const mx=ry*fz-rz*fy,my=rz*fx-rx*fz,mz=rx*fy-ry*fx;
      const rollMoment=-sp*my+cp*mz;
      const driveFz=fz<0?fz*mastEff:fz;
      s.forward-=driveFz;s.side+=fx*mastEff;s.heaveForce+=fy;s.rollMoment+=rollMoment*mastEff;s.pitchMoment+=mx*mastEff;s.yawMoment-=my;
      s.panelSide[m]+=fx*mastEff;s.panelMoment[m]+=rollMoment*mastEff;area+=panel.area;
    }
    s.rig[m].targetFill=area>0?(fill/area)*(0.25+0.75*mastEff):0;
    s.lateenFill+=s.rig[m].fill*area;s.area+=area;
  }
  s.lateenFill=s.area>0?s.lateenFill/s.area:0;
  if(geometry.victory)s.squareFill=s.lateenFill;
  if(geometry.surfaceRig){
    let squareArea=0,squareFill=0,otherArea=0,otherFill=0;
    for(const surface of geometry.surfaces){
      const fill=s.rig[surface.group].fill,area=surface.totalArea;
      if(surface.sail.kind==='square'){squareArea+=area;squareFill+=fill*area;}else{otherArea+=area;otherFill+=fill*area;}
    }
    s.squareFill=squareArea?squareFill/squareArea:0;s.lateenFill=otherArea?otherFill/otherArea:0;
  }
  return s;
}

export function pointOfSail(angle, speed) {
  if (speed < 0.5) return 'Calm';
  const a = Math.abs(angle) * 180 / Math.PI;
  return a < 42 ? 'In irons' : a < 60 ? 'Close-hauled · weak drive' : a < 80 ? 'Close reach'
    : a < 110 ? 'Beam reach' : a < 165 ? 'Broad reach' : 'Running';
}
