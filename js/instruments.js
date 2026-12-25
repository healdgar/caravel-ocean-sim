import { boatForwardSpeed, KNOT_TO_MPS } from './boat.js';
import { sailingState, pointOfSail } from './sailing.js';
import {ROWING_DESIGNS} from './models/rowing.js';
import {celestialNavigationSight} from './astronomy.js';
import {openOceanBasinName} from './tides.js';

export function instrumentReadout(boat,astronomyState=boat?.astronomy??null){
  const s=sailingState(boat),speed=boatForwardSpeed(boat)/KNOT_TO_MPS;
  const degrees=s.apparentAngle*180/Math.PI,angle=Math.abs(degrees);
  const direction=angle<3?'Ahead':angle>177?'Astern':`${Math.round(angle)}° ${degrees<0?'port':'starboard'}`;
  let cue=pointOfSail(s.apparentAngle,s.apparentSpeed);
  if(boat.propulsion==='manual')cue='Set-speed mode';
  else if(Object.hasOwn(ROWING_DESIGNS,boat.modelId??'')&&((boat.rowingEffort??0)>0||s.area<.01))cue=(boat.modelId==='taino-canoe'?'Paddles':'Oars')+((boat.rowingEffort??0)>0?' · '+Math.round((boat.rowingEffort??0)*100)+'% effort':' at rest');
  else if(s.maneuver)cue='Transferring yards · crew handling rig';
  else if(s.forward<0&&angle>=55&&s.rig.some(p=>p.pressure<-.5))cue='Canvas backed · transfer yards';
  else if(speed<-.05)cue=s.forward>0&&Math.abs(boat.rudderTarget??0)>3?'Wind filling sails · centre rudder':'Drifting astern · steering is reversed';
  else if(angle<42&&s.apparentSpeed>=.5)cue='In irons · rudder needs water flow';
  else if(s.rig.some(p=>p.pressure<-.5))cue+=' · bad tack';
  const heading=Math.round(((boat.heading??0)%360+360)%360)%360;
  const navigation=astronomyState?.date?celestialNavigationSight(astronomyState,{eyeHeight:boat.eye??1.7}):null;
  return {heading:String(heading).padStart(3,'0')+'°',speed:(Math.abs(speed)<.05?0:speed).toFixed(1),motion:speed<-.05?'ASTERN':'AHEAD',
    wind:(s.apparentSpeed/KNOT_TO_MPS).toFixed(1),degrees,direction,calm:s.apparentSpeed<.5,cue,navigation};
}

// Presentation only: the instruments never change the physics or resolution.
export function createSailingInstruments(boat,search,controls){
  let saved={};try{saved=JSON.parse(localStorage.getItem('sailing-instruments')||'{}')||{};}catch{/* unavailable storage */}
  const root=document.createElement('aside');root.id='sailing-instruments';root.setAttribute('aria-label','Sailing instruments');
  root.innerHTML=`<div class="instrument-heading"><span class="instrument-label">HEADING</span><strong id="sailing-heading">000°</strong><span class="instrument-caption">HULL</span></div>
    <div class="instrument-speed"><span class="instrument-label">SPEED</span><div><strong id="sailing-knots">0.0</strong> <span>kn</span></div><span id="sailing-motion">AHEAD</span></div>
    <div class="instrument-wind"><svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="27"/><path class="wind-bow" d="M29 9 L32 3 L35 9"/><text x="32" y="36">BOW</text><g id="sailing-wind-arrow"><path d="M32 10 V23 M27 18 L32 23 L37 18"/></g><g id="sailing-target-pip" hidden><path d="M32 0.5 L37 8 L32 6 L27 8 Z"/></g></svg><div><span class="instrument-label">APPARENT WIND · FROM</span><div><strong id="sailing-wind-knots">0.0</strong> kn</div><span id="sailing-wind-direction">Ahead</span></div></div>
    <div id="sailing-cue"></div><div id="sailing-target" hidden></div><div id="sailing-sight" hidden></div><div id="sailing-tide" hidden></div>`;
  const headingCard=root.querySelector('.instrument-heading'),speedCard=root.querySelector('.instrument-speed'),windCard=root.querySelector('.instrument-wind');
  for(const [key,label,card]of [['headingHud','Show heading indicator',headingCard],['speedHud','Show speed indicator',speedCard],['windHud','Show wind indicator',windCard]]){
    boat[key]=search.has(key)?search.get(key)!=='0':saved[key]!==false;
    const row=document.createElement('label'),input=document.createElement('input');row.textContent=label;
    input.type='checkbox';input.id='boat-'+key;input.checked=boat[key];card.hidden=!boat[key];
    input.onchange=()=>{boat[key]=input.checked;card.hidden=!input.checked;try{localStorage.setItem('sailing-instruments',JSON.stringify({headingHud:boat.headingHud,speedHud:boat.speedHud,windHud:boat.windHud}));}catch{/* unavailable storage */}update(performance.now(),true);};
    row.append(input);controls.append(row);
  }
  const fields=Object.fromEntries(['heading','knots','motion','wind-knots','wind-direction','cue'].map(key=>[key,root.querySelector('#sailing-'+key)]));
  const sightEl=root.querySelector('#sailing-sight');
  const tideEl=root.querySelector('#sailing-tide');
  const targetEl=root.querySelector('#sailing-target');
  const targetPip=root.querySelector('#sailing-target-pip');
  const arrow=root.querySelector('#sailing-wind-arrow');let last=-Infinity;let missionTarget=null;
  function syncInstrumentsBottom(){
    const rect=root.getBoundingClientRect();
    const bottom=!root.hidden&&rect.height>0?Math.round(rect.bottom):0;
    document.documentElement.style.setProperty('--instruments-bottom',bottom?`${bottom}px`:'0px');
  }
  function setTarget(target){missionTarget=target||null;}
  function update(now,force=false,nextTarget=undefined){
    if(nextTarget!==undefined)missionTarget=nextTarget||null;
    root.hidden=search.get('ui')==='0'||(!boat.speedHud&&!boat.windHud&&!boat.headingHud);
    if(root.hidden||(!force&&now-last<100)){if(root.hidden)syncInstrumentsBottom();return;}last=now;
    const r=instrumentReadout(boat);
    for(const [key,value]of Object.entries({heading:r.heading,knots:r.speed,motion:r.motion,'wind-knots':r.wind,'wind-direction':r.calm?'Calm':r.direction,cue:r.cue}))if(fields[key].textContent!==value)fields[key].textContent=value;
    if(targetPip&&targetEl){
      const t=missionTarget;
      if(t&&Number.isFinite(t.bearingDeg)){
        const rel=((t.bearingDeg-(boat.heading??0)+540)%360)-180;
        targetPip.hidden=false;
        targetPip.setAttribute('transform',`rotate(${rel.toFixed(1)} 32 32)`);
        const kind=t.inZone?'zone':t.isCorsairZone?'corsair':'charter';
        targetPip.dataset.kind=kind;
        targetEl.dataset.kind=kind;
        targetEl.hidden=false;
        const label=t.label||`${t.isCorsairZone?'⚔':'⚑'} ${t.name}`;
        if(targetEl.textContent!==label)targetEl.textContent=label;
      }else{
        targetPip.hidden=true;
        targetEl.hidden=true;
      }
    }
    if(sightEl){
      const nav=r.navigation;
      const polarisReady=Boolean(!boat.manualDaylightSky&&nav?.polaris?.visible&&(!nav?.solar?.visible||(nav.solar.altitude??0)<-4));
      const noonReady=Boolean(nav?.solar?.visible&&Math.abs((nav.solar.localSolarHours??0)-12)<=1.5);
      const label=polarisReady?`✶ Polaris ${nav.polaris.sextantAltitude.toFixed(1)}° · Sight ready (N)`:noonReady?`☉ Sun ${nav.solar.sextantAltitude.toFixed(1)}° · Noon sight (N)`:'';
      sightEl.hidden=!label;
      if(label&&sightEl.textContent!==label)sightEl.textContent=label;
    }
    if(tideEl){
      const td=boat.tide;
      if(td&&Number.isFinite(td.heightM)){
        const arrowT=td.state==='rising'?'▲':td.state==='falling'?'▼':td.state==='high-slack'?'▲':td.state==='low-slack'?'▼':'●';
        const signH=td.heightM>=0?'+':'';
        const stateTxt=td.state==='rising'?'Flood':td.state==='falling'?'Ebb':td.state==='high-slack'?'High':td.state==='low-slack'?'Low':'Slack';
        const distKm=td.stationKm??td.profile?.stationKm??Infinity;
        const openSea=distKm>55||!td.stationName||td.stationName==='Open Ocean Equilibrium';
        const stationLabel=openSea?openOceanBasinName(td.profile?.lat,td.profile?.lon):td.stationName;
        const ukcTxt=Number.isFinite(boat.liveDepthM)?` · Depth ${Math.max(0,boat.liveDepthM).toFixed(1)} m`:(openSea?' · Deep water':'');
        const label=`≈ Tide ${signH}${td.heightM.toFixed(2)} m ${arrowT} ${stateTxt} · ${stationLabel}${ukcTxt}`;
        tideEl.hidden=false;
        if(tideEl.textContent!==label)tideEl.textContent=label;
      }else{
        tideEl.hidden=true;
      }
    }
    arrow.setAttribute('transform',`rotate(${r.degrees} 32 32)`);arrow.style.opacity=r.calm?'0':'1';
    speedCard.dataset.astern=String(r.motion==='ASTERN');
    syncInstrumentsBottom();
  }
  document.body.append(root);update(0,true);return {root,update,setTarget};
}
