import { WAVE_READING_LIFE_S, boatHydrodynamics, boatTargets, boatWaveAttitude, boatWaveSlope, stepBoatSurge, stepBoatSteering, boatSpring, boatUnderdampedSpring } from './boat.js';
import { requirePlayableShipModel } from './ship-models.js';
import {getShipParts} from './ship-parts.js';

const AXES=['heave','pitch','roll'];

// Model definitions are shared and immutable; all live state remains on a boat.
// Reject unfinished variants before attaching an identity that their renderer
// and physical model cannot yet satisfy.
export function bindVesselModel(boat,modelId=boat.modelId??'nina'){
  const model=requirePlayableShipModel(modelId);
  boat.modelId=model.id;boat.model=model;
  return boat;
}

// Mutable simulation state never aliases the source ship's rig, crew or probe.
export function copyVessel(source,{id='companion',modelId=source.modelId??'nina',distance=source.length*2.8,side=source.length*1.5}={}){
  const model=requirePlayableShipModel(modelId),sameModel=model.id===(source.modelId??'nina');
  const h=source.heading*Math.PI/180;
  const boat={id,enabled:false,showProw:true,effects:source.effects,crew:source.crew!==false,
    length:sameModel?source.length:model.runtime.length,beam:sameModel?source.beam:model.runtime.beam,
    eye:sameModel?source.eye:(model.nodes['helm.camera']?.position[1]??2.4)*model.designFrame.verticalScale,heading:source.heading,propulsion:'sail',
    sailFore:source.sailFore,sailMain:source.sailMain,sailMizzen:source.sailMizzen,
    provisionDays:sameModel?source.provisionDays:getShipParts(model.id).loading.provisionDays,cargoTonnes:sameModel?source.cargoTonnes:0,speed:source.speed,
    rowingEffort:0,rowingTurn:0,
    x:source.x-Math.sin(h)*distance+Math.cos(h)*side,z:source.z+Math.cos(h)*distance+Math.sin(h)*side,
    rudder:0,rudderTarget:0,yawRate:0,heave:0,pitch:0,roll:0,revision:0,
    target:{heave:0,pitch:0,roll:0},waveSlopeX:0,waveSlopeZ:0,waveSampleTime:-1,waveRevision:-1};
  bindVesselModel(boat,model.id);
  boat.hydrodynamics=boatHydrodynamics(boat.length,boat.beam,boat.provisionDays,boat.cargoTonnes,boat.modelId);
  boat.heave=-boat.hydrodynamics.sinkage;
  return boat;
}

export function createVesselProbeState(){return {time:-1,revision:-1,rate:{heave:0,pitch:0,roll:0}};}

function sanitizeVesselState(boat,fallbackX=0,fallbackZ=0,fallbackHeading=0){
  if(!boat)return;
  const sinkage=Number.isFinite(boat.hydrodynamics?.sinkage)?boat.hydrodynamics.sinkage:0;
  if(!Number.isFinite(boat.x))boat.x=Number.isFinite(fallbackX)?fallbackX:0;
  if(!Number.isFinite(boat.z))boat.z=Number.isFinite(fallbackZ)?fallbackZ:0;
  if(!Number.isFinite(boat.heading))boat.heading=Number.isFinite(fallbackHeading)?fallbackHeading:0;
  if(!Number.isFinite(boat.heave))boat.heave=-sinkage;
  if(!Number.isFinite(boat.pitch))boat.pitch=0;
  if(!Number.isFinite(boat.roll))boat.roll=0;
  for(const k of ['yawRate','surgeVelocity','surgeAcceleration','leewayVelocity','leewayDistance','heaveVelocity','pitchVelocity','rollVelocity','waveSlopeX','waveSlopeZ']){
    if(k in boat&&!Number.isFinite(boat[k]))boat[k]=0;
  }
  if(boat.target){
    for(const key of AXES){
      if(!Number.isFinite(boat.target[key]))boat.target[key]=0;
    }
  }
}

export function acceptVesselProbe(boat,state,heights,time,revision,length,beam){
  if(!heights||heights.length<12)return false;
  for(let i=0;i<heights.length;i++){
    if(!Number.isFinite(heights[i])||Math.abs(heights[i])>=1e4)return false;
  }
  if(!Number.isFinite(time)||!Number.isFinite(length)||!Number.isFinite(beam))return false;
  if(revision!==boat.revision)return false;
  const probeSlice=typeof heights.subarray==='function'?heights.subarray(0,9):heights.slice(0,9);
  // Drive heave, pitch, and roll directly from the 3x3 Gerstner-inverted actual sea surface heights
  // so hull attitude stays locked in phase with real crests/troughs, coastal shoaling, and wakes.
  const next=boatTargets(probeSlice,length,beam);
  if(!AXES.every((key)=>Number.isFinite(next[key])))return false;
  const elapsed=time-state.time,placed=state.time<0,valid=state.revision===revision&&elapsed>0&&elapsed<WAVE_READING_LIFE_S;
  for(const key of AXES){
    const limit=key==='heave'?12:2.4;
    const rate=valid?Math.max(-limit,Math.min(limit,(next[key]-boat.target[key])/elapsed)):0;
    state.rate[key]=valid?state.rate[key]+(rate-state.rate[key])*(1-Math.exp(-elapsed*8)):0;
    if(!Number.isFinite(state.rate[key]))state.rate[key]=0;
    if(placed){boat[key]=next[key]-(key==='heave'?boat.hydrodynamics.sinkage:0);boat[key+'Velocity']=0;}
  }
  const dispX=heights.length>=14&&Number.isFinite(heights[12])?heights[12]:0;
  const dispZ=heights.length>=14&&Number.isFinite(heights[13])?heights[13]:0;
  const rawOrbX=valid&&Number.isFinite(state.dispX)?Math.max(-5,Math.min(5,(dispX-state.dispX)/elapsed)):0;
  const rawOrbZ=valid&&Number.isFinite(state.dispZ)?Math.max(-5,Math.min(5,(dispZ-state.dispZ)/elapsed)):0;
  state.dispX=dispX;state.dispZ=dispZ;
  boat.waveOrbitalX=valid?(boat.waveOrbitalX||0)+(rawOrbX-(boat.waveOrbitalX||0))*(1-Math.exp(-elapsed*8)):0;
  boat.waveOrbitalZ=valid?(boat.waveOrbitalZ||0)+(rawOrbZ-(boat.waveOrbitalZ||0))*(1-Math.exp(-elapsed*8)):0;
  if(placed)boat.revision++;
  Object.assign(boat.target,next);state.time=time;state.revision=boat.revision;
  boat.waveSlopeX=heights[10];boat.waveSlopeZ=heights[11];boat.waveSampleTime=time;boat.waveRevision=boat.revision;
  return true;
}

export function stepVessel(boat,probe,dt,time,windSpeed,windDirection,steering=0,terrain=null){
  const safeX=Number.isFinite(boat.x)?boat.x:0,safeZ=Number.isFinite(boat.z)?boat.z:0,safeHeading=Number.isFinite(boat.heading)?boat.heading:0;
  sanitizeVesselState(boat,safeX,safeZ,safeHeading);
  if(!Number.isFinite(dt)||dt<0)dt=0;
  if(!Number.isFinite(time))time=0;
  if(!Number.isFinite(windSpeed))windSpeed=0;
  if(!Number.isFinite(windDirection))windDirection=0;
  if(!Number.isFinite(steering))steering=0;
  const dmg=boat.damage;
  const extraSink=dmg?Math.max(0,(dmg.floodingSinkage??0)-Math.max(0,boat.hydrodynamics.sinkage)):0;
  if(dmg?.settledWreck){
    boat.surgeVelocity=0;boat.surgeAcceleration=0;boat.leewayVelocity=0;boat.leewayDistance=0;
    boat.yawRate=0;boat.rollVelocity=0;boat.pitchVelocity=0;boat.heaveVelocity=0;
    boat.waterYawMoment=boat.sailYawMoment=boat.rowingYawMoment=boat.waterYawDamping=0;
    boat.heave=-boat.hydrodynamics.sinkage-extraSink;
    boat.roll=(dmg?.floodingRoll??0)+(boat.groundingRoll??0);
    boat.pitch=(dmg?.floodingPitch??0)+(boat.groundingPitch??0);
    sanitizeVesselState(boat,safeX,safeZ,safeHeading);
    return;
  }
  const previousX=boat.x,previousZ=boat.z,age=Math.max(0,time-(Number.isFinite(probe?.time)?probe.time:time));
  const tideY=Number.isFinite(terrain?.tideY)?terrain.tideY:0;
  const predicted=boat.waveAttitude??={heave:tideY,pitch:0,roll:0};
  const fresh=age<WAVE_READING_LIFE_S&&probe?.revision===boat.revision;
  const waveDecay=dmg?.sunk?Math.exp(-(dmg.sinkingDepth??0)/5):1;
  for(const key of AXES){
    const rateVal=fresh&&Number.isFinite(probe?.rate?.[key])?probe.rate[key]:0;
    predicted[key]=key==='heave'
      ? tideY+(boat.target[key]-tideY+rateVal*age)*waveDecay
      : (boat.target[key]+rateVal*age)*waveDecay;
    if(!Number.isFinite(predicted[key]))predicted[key]=key==='heave'?tideY:0;
  }
  boat.waveSurfacePitch=fresh?predicted.pitch:0;
  boat.waveSurfaceRoll=fresh?predicted.roll:0;
  if(!fresh){boat.waveOrbitalX=0;boat.waveOrbitalZ=0;}
  if(dmg){
    predicted.roll+=(dmg.floodingRoll??0);
    predicted.pitch+=(dmg.floodingPitch??0);
  }
  if(boat.groundingRoll)predicted.roll+=boat.groundingRoll;
  if(boat.groundingPitch)predicted.pitch+=boat.groundingPitch;
  const distance=dmg?.restingOnBottom?0:stepBoatSurge(boat,boatWaveSlope(boat,time)*waveDecay,dt,windSpeed,windDirection);
  if(dmg?.restingOnBottom){
    const damp=Math.exp(-Math.max(0,dt)*8);
    boat.surgeVelocity=(boat.surgeVelocity??0)*damp;
    boat.leewayVelocity=(boat.leewayVelocity??0)*damp;
    boat.yawRate=(boat.yawRate??0)*damp;
    boatSpring(boat,'roll',predicted.roll,6,dt,0);
    boatSpring(boat,'pitch',predicted.pitch,6,dt,0);
  }else{
    const freeFactor=Math.max(0,1-(boat.mooringRestraint??0));
    const previousHeading=boat.heading*Math.PI/180,previousYaw=boat.yawRate;
    if(freeFactor>0.02){
      stepBoatSteering(boat,steering,dt);
      if(freeFactor<1){
        // Scale heading rotation by line restraint so moored/hauling hulls do not yaw into the quay.
        const nextHeading=boat.heading;
        const deltaH=((nextHeading-(previousHeading*180/Math.PI)+540)%360)-180;
        boat.heading=((previousHeading*180/Math.PI)+deltaH*freeFactor+360)%360;
      }
      const heading=previousHeading+(previousYaw+boat.yawRate)*dt*.25;
      boat.x+=(Math.sin(heading)*distance+Math.cos(heading)*boat.leewayDistance)*freeFactor;
      boat.z-=(Math.cos(heading)*distance-Math.sin(heading)*boat.leewayDistance)*freeFactor;
    }
    if(freeFactor<1){
      boat.surgeVelocity=(boat.surgeVelocity??0)*(freeFactor<=0.02?0:0.15+0.85*freeFactor);
      boat.leewayVelocity=(boat.leewayVelocity??0)*freeFactor;
      boat.yawRate=(boat.yawRate??0)*freeFactor;
    }
    if(terrain)boat.coastBlocked=terrain.constrain(boat,previousX,previousZ);
  }
  const heaveRate=fresh&&Number.isFinite(probe?.rate?.heave)?probe.rate.heave*waveDecay:0;
  boatUnderdampedSpring(boat,'heave',predicted.heave-boat.hydrodynamics.sinkage-extraSink,boat.hydrodynamics.heaveOmega,0.90,dt,heaveRate);
  sanitizeVesselState(boat,previousX,previousZ,safeHeading);
}
