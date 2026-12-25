import { SAIL_KEYS, sailingState, sailCanvasTarget } from './sailing.js';
import {getShipModel} from './ship-models.js';
import {ROWING_DESIGNS} from './models/rowing.js';
import {deckStationLabel} from './boat.js';

const CONTROL_ICONS = {
  camera:'<rect x="3" y="6" width="18" height="14" rx="3"/><circle cx="12" cy="13" r="4"/><path d="m8 6 1-3h6l1 3"/>',
  captain:'<path d="M4 9c0-6 16-6 16 0l-2 5H6Z"/><path d="M6 14v3c3 3 9 3 12 0v-3M9 10h6"/>',
  map:'<path d="m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16M15 5v16"/>',
  warp:'<path d="M12 21s-6-5.2-6-10a6 6 0 1 1 12 0c0 4.8-6 10-6 10Z"/><circle cx="12" cy="11" r="2.2"/>',
  chart:'<path d="M12 3.5V6M12 6 6.5 20.5M12 6l5.5 14.5M8.6 15h6.8"/><circle cx="12" cy="6" r="1.5"/>',
  voyage:'<path d="M6.5 3h11M6.5 21h11M8 3v3.5c0 2.5 8 3 8 5.5s-8 3-8 5.5V21M16 3v3.5c0 2.5-8 3-8 5.5s8 3 8 5.5V21"/>',
  weather:'<path d="M7 16a4 4 0 1 1 1-8 5 5 0 0 1 9 1 3.5 3.5 0 1 1 1 7ZM8 19l-1 2M13 19l-1 2M18 19l-1 2"/>',
  ship:'<path d="M12 2v14M10 4 4 13h6M14 6l5 7h-5M3 17h18l-3 4H6Z"/>',
  share:'<path d="M12 16V3m-4 4 4-4 4 4M6 11H4v10h16V11h-2"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  fold:'<path d="m6 15 6-6 6 6"/>',
  unfold:'<path d="m6 9 6 6 6-6"/>',
  port:'<path d="m14 5-7 7 7 7"/>',
  starboard:'<path d="m10 5 7 7-7 7"/>',
  centre:'<circle cx="12" cy="12" r="6"/><path d="M12 3v4m0 10v4M3 12h4m10 0h4"/>',
  pause:'<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
  play:'<path d="M7 5v14l11-7Z"/>',
};

export function controlIcon(button,icon,label){
  button.type='button';button.classList.add('icon-button');button.title=label;button.setAttribute('aria-label',label);
  button.innerHTML=`<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${CONTROL_ICONS[icon]}</svg>`;
  return button;
}

function formatHelmElevation(v){
  const n=Number(v)||0;
  return `${n>0?'+':''}${n.toFixed(1)}°`;
}

function formatHelmTraverse(v){
  const n=Number(v)||0;
  if(Math.abs(n)<0.05)return '0.0°';
  return `${n>0?'+':''}${n.toFixed(1)}°${n>0?'F':'A'}`;
}

// Small presentation surface; all commands use the existing helm, crew and gunnery models.
// A key belongs to the field it was pressed in, not to the ship: anything typed into a text box or a list, and the
// keys that move a slider. A slider or tick box the player has just used does not keep the rest of the keyboard.
export const keyIsForField=e=>{
  const field=e.target,tag=field?.tagName??'';
  if(tag==='SELECT'||tag==='TEXTAREA'||field?.isContentEditable)return true;
  if(tag!=='INPUT')return false;
  if(/^(checkbox|radio|button|submit|reset)$/.test(field.type))return false;
  if(field.type==='range')return /^(Arrow|Home|End|Page)/.test(e.key??'');
  return true;
};
export function createHelmControls(boat,onSails,onPropulsionChange=()=>{},battleContext=null,onHelm=()=>{}){
  const model=getShipModel(boat.modelId??'nina'),active=[...new Set(model.rig.sails.map(s=>['fore','main','mizzen'].indexOf(s.controlGroup)))].filter(i=>i>=0);
  const rowing=Object.hasOwn(ROWING_DESIGNS,model.id);
  const gunnery=battleContext?.gunnery??boat.gunnery??null;
  const hasGuns=Boolean(gunnery&&gunnery.state?.guns?.length>0);
  const bowBattery=gunnery?.weapon?.id==='bow';
  const root=document.createElement('section');root.id='helm-controls';root.setAttribute('aria-label','Helm controls');
  root.dataset.battle='false';
  root.dataset.ordnanceOpen='false';
  root.innerHTML=`<div class="helm-rudder"><div class="helm-label"><label for="boat-rudder"><span class="helm-kicker" id="helm-rudder-kicker">HELM</span>Rudder</label><span class="helm-meta"><output id="rudder-angle" aria-live="off">Centred</output></span></div>
    <div class="rudder-controls"><button id="rudder-port"></button><input type="range" id="boat-rudder" min="-35" max="35" step="0.5" value="${boat.rudderTarget}" aria-label="Rudder"><button id="rudder-centre"></button><button id="rudder-starboard"></button></div></div>
    <div class="helm-sails"><div class="helm-label"><span><span class="helm-kicker" id="helm-sails-kicker">RIG</span>Sails</span><span class="helm-meta" id="helm-sails-meta"><output id="helm-canvas" aria-live="off">Full canvas</output></span></div>
    <div class="sail-buttons" role="group" aria-label="Sail amount"><button data-sail="0" aria-label="Furl sails">Furl</button><button data-sail="0.5" aria-label="Reef sails">Reef</button><button data-sail="1" aria-label="Full sails">Full</button></div></div>`;
  const slider=root.querySelector('#boat-rudder'),angle=root.querySelector('#rudder-angle'),canvas=root.querySelector('#helm-canvas');
  const rudderKicker=root.querySelector('#helm-rudder-kicker'),sailsKicker=root.querySelector('#helm-sails-kicker');
  const helmMeta=root.querySelector('.helm-meta');
  const sailsMeta=root.querySelector('#helm-sails-meta');
  root.querySelector('.helm-sails').hidden=active.length===0;
  let rowingOutput,rowButtons=[];
  if(rowing){
    const section=document.createElement('div');section.className='helm-rowing';section.style.gridColumn=active.length?'1 / -1':'auto';
    section.innerHTML='<div class="helm-label"><span><span class="helm-kicker">CREW</span>'+(model.id==='taino-canoe'?'Paddles':'Oars')+'</span><output id="helm-rowing-effort"></output></div><div class="sail-buttons" role="group" aria-label="Rowing effort"><button data-rowing="0">Rest</button><button data-rowing="0.5">Easy</button><button data-rowing="1">Full</button></div>';
    root.append(section);rowingOutput=section.querySelector('output');rowButtons=[...section.querySelectorAll('[data-rowing]')];
    for(const button of rowButtons)button.onclick=()=>{boat.propulsion='sail';boat.rowingEffort=Number(button.dataset.rowing);onPropulsionChange();update(performance.now(),true);};
  }
  const buttons=[...root.querySelectorAll('[data-sail]')];
  // Putting the rudder over by hand takes the helm from the helmsman, who would otherwise put it straight back.
  const setRudder=value=>{onHelm();boat.rudderTarget=Math.max(-35,Math.min(35,value));slider.value=boat.rudderTarget;update(performance.now(),true);};
  slider.oninput=()=>setRudder(Number(slider.value));
  for(const [id,icon,label,action] of [
    ['port','port','Rudder to port',()=>setRudder(boat.rudderTarget-5)],
    ['centre','centre','Centre rudder',()=>setRudder(0)],
    ['starboard','starboard','Rudder to starboard',()=>setRudder(boat.rudderTarget+5)],
  ]) controlIcon(root.querySelector('#rudder-'+id),icon,label).onclick=action;
  for(const button of buttons)button.onclick=()=>{onSails(Number(button.dataset.sail));update(performance.now(),true);};

  const anchorBtn=document.createElement('button');
  anchorBtn.type='button';anchorBtn.id='helm-anchor-btn';anchorBtn.className='helm-quarters-pill helm-anchor-pill';
  anchorBtn.hidden=true;
  anchorBtn.setAttribute('aria-pressed','false');
  anchorBtn.onclick=()=>{battleContext?.onAnchorToggle?.();update(performance.now(),true);};
  helmMeta.append(anchorBtn);

  const dockBtn=document.createElement('button');
  dockBtn.type='button';dockBtn.id='helm-dock-btn';dockBtn.className='helm-quarters-pill helm-dock-pill';
  dockBtn.hidden=false;
  dockBtn.textContent='🪢 Throw lines';
  dockBtn.title='Throw mooring lines onto pier or adjacent ship, or cast off lines';
  dockBtn.setAttribute('aria-pressed','false');
  dockBtn.onclick=()=>{battleContext?.onDockToggle?.();update(performance.now(),true);};
  helmMeta.append(dockBtn);

  const boardBtn=document.createElement('button');
  boardBtn.type='button';boardBtn.id='helm-board-btn';boardBtn.className='helm-quarters-pill helm-board-pill';
  boardBtn.hidden=true;
  boardBtn.textContent='⚔️ Board';
  boardBtn.title='Grapple and board nearby vessel';
  boardBtn.setAttribute('aria-pressed','false');
  boardBtn.onclick=()=>{battleContext?.onBoardVessel?.();update(performance.now(),true);};
  helmMeta.append(boardBtn);

  const viewHost=active.length?sailsMeta:helmMeta;
  const viewToggleBtn=document.createElement('button');
  viewToggleBtn.type='button';viewToggleBtn.id='helm-view-toggle';viewToggleBtn.className='helm-quarters-pill helm-view-pill';
  viewToggleBtn.textContent='View: Deck';
  viewToggleBtn.title="Switch camera view (Deck / Crow's Nest / Ship orbit · V or B key) · Drag mouse or press ↑↓←→ keys to turn view · W/A/S/D to walk deck";
  viewToggleBtn.onclick=()=>{battleContext?.onToggleView?.();update(performance.now(),true);};

  const viewResetBtn=document.createElement('button');
  viewResetBtn.type='button';viewResetBtn.id='helm-view-reset';viewResetBtn.className='helm-quarters-pill';
  viewResetBtn.hidden=true;
  viewResetBtn.onclick=()=>{battleContext?.onResetView?.();update(performance.now(),true);};

  const spyglassBtn=document.createElement('button');
  spyglassBtn.type='button';spyglassBtn.id='helm-spyglass-btn';spyglassBtn.className='helm-quarters-pill helm-spyglass-pill';
  spyglassBtn.textContent='🔭 Spyglass';
  spyglassBtn.title="Climb to the Crow's Nest and look through the 4.5× brass spyglass at distant sails or horizons (Z key)";
  spyglassBtn.setAttribute('aria-pressed','false');
  spyglassBtn.onclick=()=>{battleContext?.onToggleSpyglass?.();update(performance.now(),true);};
  viewHost.append(viewResetBtn,spyglassBtn,viewToggleBtn);

  let battleDeck=null,quartersBtn=null,battleBadge=null,battleTelemetry=null,vitalityPill=null,magazinePill=null;
  let mobileSummary=null,ordnanceToggleBtn=null;
  let trainTargetBtn=null,steerBearBtn=null,boardBattleBtn=null,aimArcsBtn=null,fireAtWillBtn=null,standDownBtn=null;
  let elevationInput=null,elevationOutput=null,traverseInput=null,traverseOutput=null;
  const batteryCards=[];
  const ammoButtons=[];
  let battleOverride=null,inBattleState=false,lastSelectedSide=null,lastOrderedSide=null;

  function findNearestCombatTarget(){
    const vessels=battleContext?.getVessels?.()??[];
    let best=null,bestDist=Infinity;
    for(const v of vessels){
      if(!v?.boat||v.boat===boat||v.boat.damage?.sunk)continue;
      const isEnemy=v.faction==='enemy';
      const d=Math.hypot((v.boat.x??0)-(boat.x??0),(v.boat.z??0)-(boat.z??0));
      const score=isEnemy?d:d+5000;
      if(score<bestDist){bestDist=score;best={x:v.boat.x??0,z:v.boat.z??0,name:v.asset?.model?.name??v.modelId??'Vessel',faction:v.faction,dist:d,hull:v.boat.damage?.hullIntegrity??1};}
    }
    if(!best){
      const port=battleContext?.getPortGunnery?.();
      if(port?.batteries?.length){
        for(const b of port.batteries){
          const f=b.building;
          if(!f||f.damageState?.state==='destroyed')continue;
          const d=Math.hypot((f.x??0)-(boat.x??0),(f.z??0)-(boat.z??0));
          if(d<bestDist){bestDist=d;best={x:f.x??0,z:f.z??0,name:f.label??f.prefabId??'Shore battery',faction:'enemy',dist:d,hull:f.damageState?.integrity??1};}
        }
      }
    }
    return best;
  }

  function preferredTargetBroadside(){
    const target=findNearestCombatTarget();
    if(!target)return battleContext?.broadsideSide??'starboard';
    const dx=target.x-(boat.x??0),dz=target.z-(boat.z??0);
    const bearingDeg=(Math.atan2(dx,-dz)*180/Math.PI+360)%360;
    const heading=((boat.heading??0)%360+360)%360;
    const rel=((bearingDeg-heading+540)%360)-180;
    return rel<0?'port':'starboard';
  }

  function steerBroadsideToBear(){
    const target=findNearestCombatTarget();
    if(!target)return;
    const dx=target.x-(boat.x??0),dz=target.z-(boat.z??0);
    const bearingDeg=(Math.atan2(dx,-dz)*180/Math.PI+360)%360;
    const heading=((boat.heading??0)%360+360)%360;
    const normDiff=deg=>((deg-heading+540)%360)-180;
    const stbdHeading=(bearingDeg-90+360)%360;
    const portHeading=(bearingDeg+90)%360;
    const diffStbd=normDiff(stbdHeading),diffPort=normDiff(portHeading);
    const side=gunnery?.selectedSide||(Math.abs(diffStbd)<=Math.abs(diffPort)?'starboard':'port');
    const diff=side==='starboard'?diffStbd:diffPort;
    const rudderCmd=Math.max(-30,Math.min(30,Math.round(diff*0.85*2)/2));
    setRudder(rudderCmd);
  }

  function isBattleActive(){
    if(!hasGuns)return false;
    if(gunnery.selectedSide!==lastSelectedSide||gunnery.ordered!==lastOrderedSide){
      if(gunnery.selectedSide||gunnery.ordered)battleOverride=null;
      lastSelectedSide=gunnery.selectedSide;
      lastOrderedSide=gunnery.ordered;
    }
    if(battleOverride==='open')return true;
    if(battleOverride==='closed')return false;
    if(battleContext?.broadside)return true;
    const vessels=battleContext?.getVessels?.()??[];
    if(vessels.slice(1).some(v=>v.faction==='enemy'&&!v.boat?.damage?.sunk))return true;
    if(gunnery.selectedSide||gunnery.ordered||gunnery.fireAtWill)return true;
    if((gunnery.state?.projectiles?.length??0)>0)return true;
    if(gunnery.state?.guns?.some(g=>g.stage!=='secured'))return true;
    const portProj=battleContext?.getPortGunnery?.()?.projectiles;
    if(portProj&&portProj.length>0)return true;
    // Only real enemy combat damage (cannon/arrow hits), never grounding or dock/hull crashes,
    // should auto-open Battle Quarters and trigger broadside cannon aiming arcs.
    if((boat.damage?.combatHits??0)>0)return true;
    return false;
  }

  const DRILL_STAGES=['swab','load','ram','runout','prime'];
  function computeBatteryProgress(side){
    const guns=gunnery?.state?.guns;
    if(!Array.isArray(guns)||!guns.length)return null;
    let activeCount=0,loadingCount=0,loadingSum=0,totalSum=0;
    for(const g of guns){
      if(g.disabledByScale||g.dismounted||(g.side&&g.side!==side))continue;
      activeCount++;
      if(g.stage==='ready'){
        totalSum+=1;
      }else if(g.loading){
        loadingCount++;
        let frac=0;
        const idx=DRILL_STAGES.indexOf(g.stage);
        if(idx>=0&&g.durations){
          let totalDur=0,doneDur=0;
          for(let i=0;i<DRILL_STAGES.length;i++){
            const d=Number(g.durations[DRILL_STAGES[i]])||0;
            totalDur+=d;
            if(i<idx)doneDur+=d;
            else if(i===idx)doneDur+=Math.min(d,Number.isFinite(g.elapsed)?g.elapsed:(Number(g.progress)||0)*d);
          }
          frac=totalDur>0?Math.max(0,Math.min(1,doneDur/totalDur)):0;
        }else if(Number.isFinite(g.progress)){
          frac=Math.max(0,Math.min(1,g.progress));
        }
        loadingSum+=frac;
        totalSum+=frac;
      }
    }
    if(!activeCount)return null;
    return {
      activeCount,
      loadingCount,
      loadingPct:loadingCount>0?Math.round((loadingSum/loadingCount)*100):0,
      overallPct:Math.round((totalSum/activeCount)*100),
      anyAdvancing:loadingSum>0.01,
    };
  }

  function buildBatteryCard(side){
    const card=document.createElement('div');card.className='helm-battery-card';card.dataset.side=side;card.dataset.state='secured';
    const head=document.createElement('div');head.className='helm-battery-head';
    const title=document.createElement('strong');title.textContent=side==='port'?'Port':'Starboard';
    const status=document.createElement('span');status.className='helm-battery-status';status.id=`helm-guns-${side}-status`;
    const initSummary=gunnery.summary(side);
    status.textContent=initSummary.ready>0?`${initSummary.ready} ready`:initSummary.loading>0?(bowBattery?'Nocking…':'Loading…'):`${initSummary.total} secured`;
    head.append(title,status);

    const meter=document.createElement('div');meter.className='helm-battery-meter';
    const readyFill=document.createElement('span');readyFill.className='helm-meter-ready';
    const loadingFill=document.createElement('span');loadingFill.className='helm-meter-loading';
    meter.append(readyFill,loadingFill);

    const actions=document.createElement('div');actions.className='helm-battery-actions';
    const notifyGunnery=()=>{battleContext?.onGunneryChange?.();update(performance.now(),true);};
    const prepBtn=document.createElement('button');prepBtn.type='button';prepBtn.id=`helm-prepare-${side}`;
    prepBtn.textContent=bowBattery?'Nock':'Prep';
    prepBtn.title=bowBattery?`Nock arrows on ${side}`:`Man and load ${side} battery`;
    prepBtn.onclick=()=>{gunnery.prepare(side);notifyGunnery();};

    const fireBtn=document.createElement('button');fireBtn.type='button';fireBtn.id=`helm-fire-${side}`;
    fireBtn.className='helm-fire-btn';fireBtn.textContent=bowBattery?'Loose':'Fire';
    fireBtn.title=bowBattery?`Loose arrows to ${side}`:`Fire ${side} broadside`;
    fireBtn.setAttribute('aria-label',`${bowBattery?'Loose':'Fire'} ${side}`);
    fireBtn.onclick=()=>{if(!gunnery.fire(side))gunnery.fireLoaded?.(side);notifyGunnery();};

    const fireLoadedBtn=document.createElement('button');fireLoadedBtn.type='button';fireLoadedBtn.id=`helm-fire-loaded-${side}`;
    fireLoadedBtn.className='helm-fire-loaded-btn';fireLoadedBtn.textContent=bowBattery?'Ready':'Loaded';
    fireLoadedBtn.title=bowBattery?'Loose every nocked arrow on this side immediately':'Fire all currently loaded guns on this side immediately';
    fireLoadedBtn.onclick=()=>{gunnery.fireLoaded?.(side);notifyGunnery();};

    actions.append(prepBtn,fireBtn,fireLoadedBtn);
    card.append(head,meter,actions);
    batteryCards.push({side,card,status,readyFill,loadingFill,prepBtn,fireBtn,fireLoadedBtn});
    return card;
  }

  if(hasGuns){
    if(typeof document!=='undefined'&&document.head&&!document.getElementById('helm-quarters-layout-fix')){
      const st=document.createElement('style');
      st.id='helm-quarters-layout-fix';
      st.textContent=
        '.helm-battle-bar{flex-wrap:wrap;align-items:center;gap:6px 10px;}'+
        '.helm-battle-status-group{flex:1 1 260px;flex-wrap:wrap;overflow:visible;gap:4px 8px;min-width:0;}'+
        '.helm-vitality-pill{flex:0 1 auto;max-width:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}'+
        '.helm-battle-telemetry{flex:1 1 150px;min-width:110px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}'+
        '.helm-battle-toggles{flex:0 1 auto;flex-wrap:wrap;gap:4px;}'+
        '.helm-battle-center{min-width:0;overflow:hidden;}'+
        '.helm-ordnance-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 8px;min-width:0;max-width:100%;}'+
        '.helm-ammo-pills{flex:0 1 auto;min-width:0;}'+
        '.helm-aim-sliders{display:flex;flex:1 1 200px;min-width:0;max-width:100%;gap:6px;align-items:center;justify-content:flex-end;flex-wrap:nowrap;}'+
        '.helm-aim-control{display:flex;align-items:center;gap:4px;flex:1 1 0;min-width:0;}'+
        '.helm-aim-control input[type=range]{flex:1 1 44px;min-width:40px;max-width:72px;width:auto;}'+
        '.helm-aim-control output{flex:0 0 auto;min-width:34px;text-align:right;font-size:10px;white-space:nowrap;}'+
        '.helm-battery-card{min-width:0;overflow:hidden;}'+
        '.helm-battery-head{display:flex;align-items:baseline;justify-content:space-between;gap:6px;min-width:0;width:100%;}'+
        '.helm-battery-head strong{flex:0 0 auto;}'+
        '.helm-battery-status{min-width:0;flex:1 1 auto;color:#e6d6bc;font-weight:500;}'+
        '.helm-battery-card[data-state=loading] .helm-battery-status{color:#f6cf84;}'+
        '.helm-battery-card[data-state=ready] .helm-battery-status{color:#7ae8a6;font-weight:600;}'+
        '.helm-battery-card[data-state=firing] .helm-battery-status{color:#ff9b82;font-weight:600;}'+
        '.helm-battery-card[data-state=stalled] .helm-battery-status{color:#f0ae74;}'+
        '.helm-battery-meter{height:4px;}'+
        '.helm-meter-loading{background:linear-gradient(90deg,#c99442,#f4cf86);transition:width .18s linear;}'+
        '.helm-meter-ready{transition:width .18s linear;}'+
        '#helm-sails-meta{display:flex;align-items:center;gap:3px;min-width:0;max-width:100%;overflow:hidden;}'+
        '#helm-sails-meta .helm-quarters-pill{flex:0 0 auto;}'+
        '#helm-canvas{flex:0 1 auto;min-width:0;max-width:165px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}'+
        '#helm-controls[data-battle=true] #helm-canvas{max-width:108px;}';
      document.head.append(st);
    }
    const notifyGunnery=()=>{battleContext?.onGunneryChange?.();update(performance.now(),true);};
    quartersBtn=document.createElement('button');
    quartersBtn.type='button';quartersBtn.id='helm-quarters-toggle';quartersBtn.className='helm-quarters-pill';
    quartersBtn.setAttribute('aria-pressed','false');
    quartersBtn.title='Call hands to battle quarters and man the guns (click again to fold)';
    quartersBtn.textContent='Quarters';
    quartersBtn.onclick=()=>{
      battleOverride=inBattleState?'closed':'open';
      if(battleOverride==='open'){
        let activeSide=gunnery.selectedSide||preferredTargetBroadside()||battleContext?.broadsideSide||'starboard';
        let s=gunnery.summary(activeSide);
        if(s.total===0){
          const other=activeSide==='starboard'?'port':'starboard';
          if(gunnery.summary(other).total>0){activeSide=other;s=gunnery.summary(other);}
        }
        if(!gunnery.selectedSide||(s.ready===0&&s.loading===0&&!gunnery.ordered)){
          gunnery.prepare(activeSide);
        }
      }
      notifyGunnery();
    };
    helmMeta.append(quartersBtn);

    battleDeck=document.createElement('div');
    battleDeck.className='helm-battle-deck';
    battleDeck.hidden=true;

    const portCard=buildBatteryCard('port');
    const stbdCard=buildBatteryCard('starboard');

    const centerCol=document.createElement('div');centerCol.className='helm-battle-center';
    const topBar=document.createElement('div');topBar.className='helm-battle-bar';
    const statusGroup=document.createElement('div');statusGroup.className='helm-battle-status-group';
    battleBadge=document.createElement('span');battleBadge.className='helm-battle-badge';
    battleBadge.innerHTML='<span class="helm-battle-dot"></span><span>QUARTERS</span>';
    battleTelemetry=document.createElement('span');battleTelemetry.id='helm-battle-telemetry';battleTelemetry.className='helm-battle-telemetry';
    battleTelemetry.textContent='Batteries at quarters';
    vitalityPill=document.createElement('span');vitalityPill.id='helm-ship-vitality';vitalityPill.className='helm-vitality-pill';
    vitalityPill.textContent='Hull 100%';
    magazinePill=document.createElement('span');magazinePill.id='helm-magazine-pill';magazinePill.className='helm-magazine-pill';
    statusGroup.append(battleBadge,battleTelemetry,vitalityPill,magazinePill);

    const toggles=document.createElement('div');toggles.className='helm-battle-toggles';
    trainTargetBtn=document.createElement('button');trainTargetBtn.type='button';trainTargetBtn.id='helm-train-target';
    trainTargetBtn.className='helm-chip-btn helm-chip-gold';
    trainTargetBtn.textContent=gunnery.isSwivelBattery&&!bowBattery?'Swivel':'Aim';
    trainTargetBtn.title='Automatically lay horizontal traverse and ballistic elevation onto the nearest target';
    trainTargetBtn.onclick=()=>{
      const side=gunnery.selectedSide||battleContext?.broadsideSide||'starboard';
      const res=gunnery.trainOnTarget?.(side);
      if(res){
        elevationInput.value=res.elevation;
        elevationOutput.textContent=formatHelmElevation(res.elevation);
        traverseInput.value=res.traverse;
        traverseOutput.textContent=formatHelmTraverse(res.traverse);
      }
      notifyGunnery();
    };

    steerBearBtn=document.createElement('button');steerBearBtn.type='button';steerBearBtn.id='helm-steer-bear';
    steerBearBtn.className='helm-chip-btn';
    steerBearBtn.textContent='Bear';
    steerBearBtn.title='Turn the helm to bring your broadside perpendicular to the nearest target';
    steerBearBtn.onclick=()=>steerBroadsideToBear();

    boardBattleBtn=document.createElement('button');boardBattleBtn.type='button';boardBattleBtn.id='helm-battle-board';
    boardBattleBtn.className='helm-chip-btn helm-chip-gold';
    boardBattleBtn.textContent='Board';
    boardBattleBtn.title='Throw grappling lines and board nearby vessel (take surrendered prize or fight crew-to-crew)';
    boardBattleBtn.onclick=()=>{battleContext?.onBoardVessel?.();notifyGunnery();};

    aimArcsBtn=document.createElement('button');aimArcsBtn.type='button';aimArcsBtn.id='helm-aim-arcs';
    aimArcsBtn.className='helm-chip-btn';
    aimArcsBtn.textContent='Arcs';
    aimArcsBtn.title='Toggle 3D aerial ballistic trajectory ribbons';
    aimArcsBtn.onclick=()=>{gunnery.setShowTrajectory?.(!(gunnery.showTrajectory??true));notifyGunnery();};

    fireAtWillBtn=document.createElement('button');fireAtWillBtn.type='button';fireAtWillBtn.id='helm-fire-at-will';
    fireAtWillBtn.className='helm-chip-btn';
    fireAtWillBtn.textContent='Auto';
    fireAtWillBtn.title=bowBattery?'Loose at will: keep nocking and loosing as arrows are ready':'Fire at will: automatically reload and fire guns as soon as each battery bears';
    fireAtWillBtn.onclick=()=>{
      if(!gunnery.fireAtWill&&!gunnery.selectedSide)gunnery.prepare(battleContext?.broadsideSide??'starboard');
      gunnery.setFireAtWill?.(!gunnery.fireAtWill);
      notifyGunnery();
    };

    standDownBtn=document.createElement('button');standDownBtn.type='button';standDownBtn.id='helm-stand-down';
    standDownBtn.className='helm-chip-btn';
    standDownBtn.textContent='Stand down';
    standDownBtn.title='Cease fire and stand down gun crews';
    standDownBtn.onclick=()=>{
      gunnery.standDown();
      if(battleOverride==='open')battleOverride=null;
      notifyGunnery();
    };

    toggles.append(trainTargetBtn,steerBearBtn,boardBattleBtn,aimArcsBtn,fireAtWillBtn,standDownBtn);
    topBar.append(statusGroup,toggles);

    const ordnanceBar=document.createElement('div');ordnanceBar.className='helm-ordnance-bar';
    const ammoGroup=document.createElement('div');ammoGroup.className='helm-ammo-pills';
    ammoGroup.setAttribute('role','group');ammoGroup.setAttribute('aria-label',bowBattery?'Arrows':'Battle shot type');
    for(const [val,label,tip] of bowBattery?[
      ['arrow','Arrows','Arrows · wound exposed crew'],
      ['fire-arrow','Fire','Fire arrows · slower to loose, can catch sails and rigging'],
    ]:[
      ['round','Round','Round shot · solid iron for hull penetration'],
      ['chain','Chain','Chain shot · whirling shot that rips sails & rigging'],
      ['grape','Grape','Grape shot · anti-personnel & canvas cluster'],
      ['hot','Hot','Hot shot · heated iron that ignites ship fires'],
    ]){
      const btn=document.createElement('button');btn.type='button';btn.dataset.helmAmmo=val;
      btn.textContent=label;btn.title=tip;
      btn.setAttribute('aria-pressed',String(gunnery.ammo===val));
      btn.onclick=()=>{gunnery.setAmmo?.(val);notifyGunnery();};
      ammoGroup.append(btn);ammoButtons.push(btn);
    }

    const slidersWrap=document.createElement('div');slidersWrap.className='helm-aim-sliders';
    const eRange=gunnery.elevationRange??{min:-4,max:10};
    const elevLabel=document.createElement('label');elevLabel.className='helm-aim-control';
    const elevSpan=document.createElement('span');elevSpan.textContent='Elev';
    elevationInput=document.createElement('input');
    Object.assign(elevationInput,{type:'range',min:eRange.min,max:eRange.max,step:.5,value:gunnery.elevation??0,id:'helm-elevation'});
    elevationInput.setAttribute('aria-label','Battle quoin elevation');
    elevationOutput=document.createElement('output');elevationOutput.id='helm-elevation-value';
    elevationOutput.textContent=formatHelmElevation(gunnery.elevation??0);
    elevationInput.oninput=()=>{
      const v=gunnery.setElevation?.(Number(elevationInput.value))??Number(elevationInput.value);
      elevationOutput.textContent=formatHelmElevation(v);
      notifyGunnery();
    };
    elevLabel.append(elevSpan,elevationInput,elevationOutput);

    const tRange=gunnery.traverseRange??(gunnery.isSwivelBattery?{min:-45,max:45}:{min:-8,max:8});
    const travLabel=document.createElement('label');travLabel.className='helm-aim-control';
    const travSpan=document.createElement('span');travSpan.textContent=bowBattery?'Rail':gunnery.isSwivelBattery?'Swivel':'Train';
    traverseInput=document.createElement('input');
    Object.assign(traverseInput,{type:'range',min:tRange.min,max:tRange.max,step:gunnery.isSwivelBattery?1:.5,value:gunnery.traverse??0,id:'helm-traverse'});
    traverseInput.setAttribute('aria-label',gunnery.isSwivelBattery?'Battle swivel traverse':'Battle gunport train');
    traverseOutput=document.createElement('output');traverseOutput.id='helm-traverse-value';
    traverseOutput.textContent=formatHelmTraverse(gunnery.traverse??0);
    traverseInput.oninput=()=>{
      const v=gunnery.setTraverse?.(Number(traverseInput.value))??Number(traverseInput.value);
      traverseOutput.textContent=formatHelmTraverse(v);
      notifyGunnery();
    };
    travLabel.append(travSpan,traverseInput,traverseOutput);

    slidersWrap.append(elevLabel,travLabel);
    ordnanceBar.append(ammoGroup,slidersWrap);

    const mobileBar=document.createElement('div');mobileBar.className='helm-mobile-quarters-bar';
    mobileSummary=document.createElement('span');mobileSummary.id='helm-mobile-summary';mobileSummary.className='helm-mobile-summary';
    mobileSummary.textContent='Hull 100%';
    ordnanceToggleBtn=document.createElement('button');ordnanceToggleBtn.type='button';ordnanceToggleBtn.id='helm-ordnance-toggle';
    ordnanceToggleBtn.className='helm-chip-btn helm-chip-gold helm-ordnance-toggle';
    ordnanceToggleBtn.setAttribute('aria-expanded','false');
    ordnanceToggleBtn.textContent='Ordnance & Aim ▾';
    ordnanceToggleBtn.title='Show or hide shot types, auto-aim, and elevation/train controls';
    ordnanceToggleBtn.onclick=()=>{
      const next=root.dataset.ordnanceOpen!=='true';
      root.dataset.ordnanceOpen=String(next);
      ordnanceToggleBtn.setAttribute('aria-expanded',String(next));
      ordnanceToggleBtn.textContent=next?'Hide ▴':'Ordnance & Aim ▾';
      update(performance.now(),true);
    };
    mobileBar.append(mobileSummary,ordnanceToggleBtn);

    const centerBody=document.createElement('div');centerBody.className='helm-battle-center-body';
    centerBody.append(topBar,ordnanceBar);
    centerCol.append(mobileBar,centerBody);

    battleDeck.append(portCard,centerCol,stbdCard);
    root.prepend(battleDeck);
  }

  let last=-Infinity;
  function update(now,force=false){
    if(!force&&now-last<100)return;last=now;
    const activeBattle=isBattleActive();
    if(activeBattle!==inBattleState){
      inBattleState=activeBattle;
      root.dataset.battle=String(activeBattle);
      if(!activeBattle){
        root.dataset.ordnanceOpen='false';
        if(ordnanceToggleBtn){
          ordnanceToggleBtn.setAttribute('aria-expanded','false');
          ordnanceToggleBtn.textContent='Ordnance & Aim ▾';
        }
      }
      if(battleDeck)battleDeck.hidden=!activeBattle;
      document.body.classList.toggle('battle-ui-open',activeBattle);
      if(rudderKicker)rudderKicker.textContent=activeBattle?'BATTLE HELM':'HELM';
      if(sailsKicker)sailsKicker.textContent=activeBattle?'FIGHTING RIG':'RIG';
      // Auto-prep the broadside facing the threat when Quarters opens so guns never sit idle & disabled.
      if(activeBattle&&hasGuns&&!gunnery.selectedSide&&!gunnery.ordered){
        const pSum=gunnery.summary('port'),sSum=gunnery.summary('starboard');
        if(pSum.ready+pSum.loading+sSum.ready+sSum.loading===0){
          gunnery.prepare(preferredTargetBroadside());
        }
      }
    }
    if(quartersBtn)quartersBtn.setAttribute('aria-pressed',String(inBattleState));
    if(document.activeElement!==slider)slider.value=boat.rudderTarget;
    const target=boat.rudderTarget,actual=boat.rudder??0,side=target<0?'port':'starboard';
    angle.textContent=Math.abs(target)<.25?'Centred':`${Math.abs(target).toFixed(0)}° ${side}`;
    angle.title=`Actual rudder: ${actual.toFixed(1)}°`;
    slider.setAttribute('aria-valuetext',angle.textContent);
    const rig=sailingState(boat).rig,deployed=active.length?active.reduce((sum,i)=>sum+rig[i].deployed,0)/active.length:0;
    const targetSail=boat[SAIL_KEYS[active[0]]]??0,uniform=active.every(i=>Math.abs(boat[SAIL_KEYS[i]]-targetSail)<.001);
    // Compare against the canvas the rig can actually carry: a damaged or sprung
    // mast caps the setting, so "Setting…" must not spin forever in that case.
    const working=active.some(i=>Math.abs(sailCanvasTarget(boat,i)-rig[i].deployed)>.015);
    const canvasText=boat.propulsion!=='sail'?'Set-speed mode':working?`Setting · ${Math.round(deployed*100)}%`:uniform&&targetSail===1?'Full canvas':uniform&&targetSail===0?'Furled':inBattleState&&deployed>=0.45&&deployed<=0.6?`Battle · ${Math.round(deployed*100)}%`:`${Math.round(deployed*100)}% canvas`;
    // Explain why canvas is not answering an order (crew busy/bracing, damaged masts).
    const holdNotes=[];
    if(boat.propulsion==='sail'){
      const dmg=boat.damage,names=['Fore','Main','Mizzen'];
      for(const i of active){
        const g=['fore','main','mizzen'][i],state=dmg?.mastState?.[g]??0,integ=dmg?.mastIntegrity?.[g]??1,most=Math.round(sailCanvasTarget(boat,i,1)*100);
        if(dmg?.sunk)break;
        if(state>=2||most===0)holdNotes.push(`${names[i]}mast shot away`);
        else if(state===1)holdNotes.push(`${names[i]}mast sprung · max ${most}%`);
        else if(integ<.98)holdNotes.push(`${names[i]}mast damaged · max ${most}%`);
      }
      if(working&&boat.sailHoldReason)holdNotes.unshift(boat.sailHoldReason);
    }
    const canvasLine=holdNotes.length?`${canvasText} · ${holdNotes[0]}`:canvasText,holdText=holdNotes.join(' · ');
    const pct=Math.round(deployed*100);
    const battleCanvasLine=boat.propulsion!=='sail'?'Set-speed'
      :working?`Setting ${pct}%`
      :uniform&&targetSail===1?'Full'
      :uniform&&targetSail===0?'Furled'
      :(deployed>=0.45&&deployed<=0.6)?`Battle · ${pct}%`
      :`${pct}%`;
    const shownCanvasLine=inBattleState?battleCanvasLine:canvasLine;
    const shownCanvasTitle=inBattleState
      ?[canvasLine,holdText].filter((v,i,a)=>v&&a.indexOf(v)===i).join(' · ')
      :holdText;
    if(canvas.textContent!==shownCanvasLine)canvas.textContent=shownCanvasLine;
    if(canvas.title!==shownCanvasTitle)canvas.title=shownCanvasTitle;
    for(const b of buttons)b.setAttribute('aria-pressed',String(boat.propulsion==='sail'&&uniform&&Math.abs(Number(b.dataset.sail)-targetSail)<.001));
    if(rowingOutput){const effort=boat.rowingEffort??0;rowingOutput.textContent=effort===0?'Rest':Math.round(effort*100)+'% effort';for(const b of rowButtons)b.setAttribute('aria-pressed',String(boat.propulsion==='sail'&&Math.abs(Number(b.dataset.rowing)-effort)<.001));}

    const anchor=battleContext?.anchor??null;
    if(anchorBtn){
      const canDrop=Boolean(anchor?.installed&&!anchor.active&&anchor.eligibility?.allowed);
      const isActive=Boolean(anchor?.installed&&anchor.active);
      const showAnchor=canDrop||isActive;
      anchorBtn.hidden=!showAnchor;
      if(showAnchor){
        const fm=anchor.depthFathoms??anchor.eligibility?.depthFathoms;
        const fmTxt=Number.isFinite(fm)?` ${Math.round(fm)}fm`:'';
        if(anchor.phase==='weighing'){
          anchorBtn.textContent='⚓ Hauling…';
          anchorBtn.disabled=true;
          anchorBtn.setAttribute('aria-pressed','true');
          anchorBtn.title=anchor.status;
        }else if(isActive){
          anchorBtn.textContent=`⚓ Haul${fmTxt}`;
          anchorBtn.disabled=false;
          anchorBtn.setAttribute('aria-pressed','true');
          anchorBtn.title=`${anchor.status} · Click to haul (weigh) anchor`;
        }else{
          anchorBtn.textContent=`⚓ Drop${fmTxt}`;
          anchorBtn.disabled=false;
          anchorBtn.setAttribute('aria-pressed','false');
          anchorBtn.title=`${anchor.eligibility.reason}${fmTxt?` (${fm.toFixed(1)} fathoms)`:''} · Click to let go anchor`;
        }
      }
    }

    const db=battleContext?.getDockingBoarding?.()?.state??null;
    const vessels=battleContext?.getVessels?.()??[];
    const BOARD_UI_RANGE_M=280;
    const bx=boat.x??0,bz=boat.z??0;
    const nearbyShip=vessels.slice(1).find(v=>{
      if(!v||v.dormantEncounter||!v.boat?.showProw||v.boat.damage?.sunk)return false;
      if(db?.targetVessel===v&&db?.boardingPhase&&db.boardingPhase!=='none')return true;
      const dist=Math.hypot((v.boat.x??0)-bx,(v.boat.z??0)-bz);
      return Number.isFinite(dist)&&dist<=BOARD_UI_RANGE_M;
    });
    if(dockBtn){
      const phase=db?.mooringPhase??'clear';
      const isMoored=phase==='moored'||phase==='grappled'||phase==='making-fast'||phase==='throwing-lines';
      const lineTarget=battleContext?.getDockingBoarding?.()?.lineTarget?.()??null;
      dockBtn.hidden=!isMoored&&!lineTarget;
      dockBtn.disabled=!isMoored&&!lineTarget;
      if(isMoored){
        dockBtn.textContent='🪢 Cast off';
        dockBtn.setAttribute('aria-pressed','true');
        dockBtn.title=`${db?.statusText??'Hauling / moored'} · Click to cast off all lines immediately`;
      }else{
        dockBtn.textContent=lineTarget==='vessel'?'🪢 Throw lines':'🪢 Dock';
        dockBtn.setAttribute('aria-pressed','false');
        dockBtn.title=lineTarget==='vessel'?'Throw mooring & grappling lines onto the ship alongside':lineTarget==='pier'?'Throw bow & stern mooring lines onto the pier':'Nothing within reach of a line. Bring her close to a pier or a ship';
      }
    }
    if(boardBtn||boardBattleBtn){
      const tb=nearbyShip?.boat;
      const tbName=tb?.shipName||tb?.name||nearbyShip?.asset?.model?.name||'target vessel';
      const distM=tb?Math.hypot((tb.x??0)-bx,(tb.z??0)-bz):Infinity;
      const grappleRangeM=tb?Math.round(30+((boat.beam??4.8)+(tb.beam??4.8))*0.5):35;
      const inGrappleRange=Boolean(tb)&&Number.isFinite(distM)&&distM<=grappleRangeM;
      const surrendered=Boolean(tb?.damage?.surrendered||tb?.colors==='surrender');
      const captured=Boolean(tb?.captured);
      const bPhase=db?.boardingPhase??'none';
      const fighting=bPhase==='boarding-melee'||bPhase==='grappling'||bPhase==='capturing-surrendered';
      const canAttemptBoard=Boolean(nearbyShip)&&(inGrappleRange||fighting)&&!captured;
      const label=captured?'🏴 Prize Taken':fighting?'⚔️ Boarding…':surrendered?'⚔️ Take Prize':'⚔️ Board & Fight';
      const outOfRangeTip=nearbyShip
        ?`Close within ${grappleRangeM} m to board ${tbName} (currently ${Math.round(distM)} m)`
        :'No enemy vessel within boarding range';
      const tip=captured
        ?`${tbName} captured and under our colors`
        :fighting
          ?(db?.statusText??'Boarding action in progress')
          :!inGrappleRange
            ?outOfRangeTip
            :surrendered
              ?'Board surrendered vessel and take her as a prize'
              :'Throw grappling hooks, board, and fight crew-to-crew';
      if(boardBtn){
        // Deduplicate: when Battle Quarters is open, keep a single Board button in Quarters.
        boardBtn.hidden=!nearbyShip||inBattleState;
        if(nearbyShip&&!inBattleState){
          if(boardBtn.textContent!==label)boardBtn.textContent=label;
          boardBtn.disabled=!canAttemptBoard||fighting;
          boardBtn.setAttribute('aria-pressed',String(fighting||captured));
          boardBtn.title=tip;
        }
      }
      if(boardBattleBtn){
        const bLabel=captured?'Prize Taken':fighting?'Boarding…':surrendered?'Take Prize':'Board';
        if(boardBattleBtn.textContent!==bLabel)boardBattleBtn.textContent=bLabel;
        boardBattleBtn.disabled=!canAttemptBoard||fighting;
        boardBattleBtn.setAttribute('aria-pressed',String(fighting||captured));
        boardBattleBtn.title=tip;
        boardBattleBtn.setAttribute('aria-label',`${bLabel} — ${tip}`);
      }
    }

    if(viewToggleBtn){
      const camMode=battleContext?.getCameraMode?.()??(boat.enabled?'boat':'ship');
      const station=deckStationLabel(boat);
      const viewTxt=camMode==='boat'?`View: ${station}`:camMode==='ship'?'View: Ship':'View: Free';
      if(viewToggleBtn.textContent!==viewTxt)viewToggleBtn.textContent=viewTxt;
      viewToggleBtn.setAttribute('aria-pressed',String(camMode!=='boat'));
      if(spyglassBtn){
        const spyOn=Boolean(battleContext?.getSpyglassActive?.());
        spyglassBtn.setAttribute('aria-pressed',String(spyOn));
        const spyTxt=spyOn?'🔭 Lower Glass':'🔭 Spyglass';
        if(spyglassBtn.textContent!==spyTxt)spyglassBtn.textContent=spyTxt;
      }
      const walked=camMode==='boat'&&Math.hypot(boat.deckWalkX||0,boat.deckWalkZ||0)>0.25;
      const orbit=battleContext?.getShipOrbit?.();
      const panned=camMode==='ship'&&orbit&&Math.hypot(orbit.panX||0,orbit.panY||0,orbit.panZ||0)>0.5;
      if(viewResetBtn){
        viewResetBtn.hidden=!(walked||panned);
        if(walked){
          viewResetBtn.textContent='To Helm';
          viewResetBtn.title='Walk back to the helm station and look ahead';
        }else if(panned){
          viewResetBtn.textContent='Centre';
          viewResetBtn.title='Centre inspection view pivot back on your ship';
        }
      }
    }

    if(hasGuns&&inBattleState){
      let anyReady=false,anyFiring=false,activeSideState=null;
      for(const b of batteryCards){
        const s=gunnery.summary(b.side),ordered=gunnery.ordered===b.side;
        const rs=ordered?gunnery.rollStatus?.(b.side):null;
        const held=s.ready===s.total?gunnery.blockedReason(b.side):null;
        const stall=gunnery.stallReason?.(b.side)??null;
        const prog=computeBatteryProgress(b.side);
        const lostTxt=s.dismounted?` · ${s.dismounted} lost`:'';
        const shortStall=stall
          ?(/short-handed/i.test(stall)?'short crew':/bracing/i.test(stall)?'bracing':/awaiting crew|hands at|wait for crew/i.test(stall)?'manning':/powder/i.test(stall)?'no powder':/shot/i.test(stall)?'no shot':/stood down/i.test(stall)?'stood down':/reload/i.test(stall)?'reload':/surrender|struck/i.test(stall)?'struck':/dismount/i.test(stall)?'dismounted':stall)
          :null;
        const loadVerb=bowBattery?'Nocking':'Loading';
        let statusTxt='';
        if(ordered){
          statusTxt=rs?.stage==='firing'?`Give fire!`:rs?.stage==='steady'?`Steady (${formatHelmElevation(rs.worldElevation)})`:`Laying (${formatHelmElevation(rs?.targetElevation??0)})`;
        }else if(s.queued){
          statusTxt=`${s.queued} firing`;
        }else if(s.total===0){
          statusTxt=shortStall||stall||(s.dismounted?`${s.dismounted} lost`:'No guns');
        }else if(s.loading){
          if(s.ready>0){
            statusTxt=`${s.ready}/${s.total} ready · ${prog?`${prog.loadingPct}%`:`${s.loading} load`}${lostTxt}`;
          }else if(prog?.anyAdvancing){
            statusTxt=shortStall
              ?`Load ${prog.overallPct}% · ${shortStall}${lostTxt}`
              :`${loadVerb} ${prog.overallPct}%…${lostTxt}`;
          }else if(shortStall){
            statusTxt=`${s.ready}/${s.total} · ${shortStall}${shortStall==='manning'?'…':''}${lostTxt}`;
          }else{
            statusTxt=`${loadVerb} ${prog?.overallPct??0}%…${lostTxt}`;
          }
        }else if(s.ready){
          statusTxt=(s.ready===s.total&&!held&&!shortStall&&!lostTxt)
            ?`${s.ready} ready`
            :`${s.ready}/${s.total} ready${held?' · held':shortStall?` · ${shortStall}`:''}${lostTxt}`;
        }else if(s.spent){
          statusTxt=`${s.spent} spent${shortStall?` · ${shortStall}`:''}${lostTxt}`;
        }else{
          statusTxt=`${s.total} secured${lostTxt}`;
        }
        if(!statusTxt)statusTxt=`${s.total} secured`;
        if(b.status.textContent!==statusTxt)b.status.textContent=statusTxt;
        const statusTitle=[held,stall,s.dismounted?`${s.dismounted} gun${s.dismounted>1?'s':''} dismounted by enemy fire`:null].filter(Boolean).join(' · ')||statusTxt;
        if(b.status.title!==statusTitle)b.status.title=statusTitle;
        const total=Math.max(1,s.total);
        const readyPct=Math.round((s.ready/total)*100);
        let loadFillPct=0;
        if(s.loading>0){
          if(prog&&prog.activeCount>0){
            const rawLoadPct=Math.max(0,prog.overallPct-readyPct);
            loadFillPct=Math.max(prog.anyAdvancing?8:5,Math.min(100-readyPct,rawLoadPct));
          }else{
            loadFillPct=Math.min(100-readyPct,Math.round((s.loading/total)*100));
          }
        }
        b.readyFill.style.width=`${readyPct}%`;
        b.loadingFill.style.width=`${loadFillPct}%`;
        const canFull=gunnery.canFire(b.side);
        const canPart=gunnery.canFireLoaded?.(b.side)??canFull;
        b.fireBtn.disabled=!(canFull||canPart);
        b.fireLoadedBtn.disabled=!canPart;
        const sideCap=b.side==='port'?'Port':'Starboard';
        const fireWord=bowBattery?'Loose':'Fire';
        const prepWord=bowBattery?'Nock':'Prep';
        const fireBtnLbl=(ordered||s.queued>0)
          ?(bowBattery?'Loosing…':(rs?.stage==='firing'||s.queued>0?'Firing…':(rs?.stage==='steady'?'Steady…':'Laying…')))
          :fireWord;
        if(b.fireBtn.textContent!==fireBtnLbl)b.fireBtn.textContent=fireBtnLbl;
        const fireTip=(canFull||canPart)
          ?(bowBattery?`Loose ${s.ready} ready arrow${s.ready===1?'':'s'} to ${b.side}`:`Fire ${b.side} broadside (${s.ready}/${s.total} ready)`)
          :(ordered||s.queued>0)
            ?(bowBattery?`Loosing ${b.side} arrows…`:`${sideCap} broadside firing…`)
            :s.loading
              ?(stall?`${stall} — ${fireWord} unlocks once loaded`:`${loadVerb} ${b.side} (${prog?.overallPct??0}%) — ${fireWord} unlocks when ready`)
              :s.spent
                ?`${sideCap} battery spent — press ${bowBattery?'Nock':'Reload'} to load again`
                :`${sideCap} battery secured — press ${prepWord} to man and load before firing`;
        if(b.fireBtn.title!==fireTip)b.fireBtn.title=fireTip;
        const loadedTip=canPart
          ?(bowBattery?`Loose ${s.ready} nocked arrow${s.ready===1?'':'s'} immediately`:`Fire ${s.ready} loaded gun${s.ready===1?'':'s'} on ${b.side} immediately`)
          :(s.loading?`Waiting for ${b.side} battery to finish loading`:`No ${b.side} guns loaded yet — press ${prepWord} to load`);
        if(b.fireLoadedBtn.title!==loadedTip)b.fireLoadedBtn.title=loadedTip;
        const loadedWord=bowBattery?'Ready':'Loaded',partialLabel=s.ready>0&&s.ready<s.total?`${loadedWord} (${s.ready})`:loadedWord;
        if(b.fireLoadedBtn.textContent!==partialLabel)b.fireLoadedBtn.textContent=partialLabel;
        b.prepBtn.disabled=gunnery.ordered===b.side||!!s.queued||(s.ready+s.loading===s.total&&s.spent===0&&gunnery.selectedSide===b.side);
        const prepLabel=bowBattery?'Nock':s.spent>0&&s.loading===0?'Reload':'Prep';
        if(b.prepBtn.textContent!==prepLabel)b.prepBtn.textContent=prepLabel;
        const prepTip=(s.loading>0&&gunnery.selectedSide===b.side)
          ?(stall||`${loadVerb} ${b.side} battery (${prog?.overallPct??0}%)`)
          :(s.ready===s.total&&gunnery.selectedSide===b.side)
            ?`${sideCap} battery loaded and ready to ${fireWord.toLowerCase()}`
            :(bowBattery?`Nock arrows on ${b.side}`:`Man and load ${b.side} battery`);
        if(b.prepBtn.title!==prepTip)b.prepBtn.title=prepTip;
        const cardState=(ordered||s.queued>0)?'firing':canPart?'ready':s.loading?(shortStall&&shortStall!=='manning'?'stalled':'loading'):(s.spent>0||(s.total===0&&stall))?'stalled':'secured';
        b.card.dataset.active=String(gunnery.selectedSide===b.side||ordered);
        b.card.dataset.ready=String(canPart);
        b.card.dataset.state=cardState;
        if(gunnery.selectedSide===b.side||ordered){
          activeSideState={side:b.side,label:b.side,labelCap:sideCap,s,prog,stall,shortStall};
        }
        if(canPart)anyReady=true;
        if(ordered||s.queued>0)anyFiring=true;
      }
      battleBadge.dataset.state=anyFiring?'firing':anyReady?'ready':'loading';

      const curAmmo=gunnery.ammo??'round';
      for(const btn of ammoButtons)btn.setAttribute('aria-pressed',String(btn.dataset.helmAmmo===curAmmo));
      if(document.activeElement!==elevationInput){
        const ev=gunnery.elevation??0;
        elevationInput.value=ev;
        elevationOutput.textContent=formatHelmElevation(ev);
      }
      if(document.activeElement!==traverseInput){
        const tv=gunnery.traverse??0;
        traverseInput.value=tv;
        traverseOutput.textContent=formatHelmTraverse(tv);
      }
      const showArcs=gunnery.showTrajectory??true;
      aimArcsBtn.setAttribute('aria-pressed',String(showArcs));
      const faw=Boolean(gunnery.fireAtWill);
      fireAtWillBtn.setAttribute('aria-pressed',String(faw));
      standDownBtn.disabled=!gunnery.selectedSide&&!gunnery.ordered&&!faw;

      const dmg=boat.damage;
      const hullPct=Math.round((dmg?.hullIntegrity??1)*100);
      const rigPct=Math.round((dmg?.rigIntegrity??1)*100);
      const fires=dmg?.worldFires?.length??0;
      const cas=dmg?.crewCasualties;
      const voyageMorale=Number.isFinite(boat.voyageMorale)?boat.voyageMorale:null;
      const battleMorale=Number.isFinite(dmg?.battleMorale)?dmg.battleMorale:null;
      const effMorale=voyageMorale!==null&&battleMorale!==null?Math.min(voyageMorale,battleMorale):(voyageMorale??battleMorale??1);
      const moralePct=Math.round(Math.max(0,Math.min(1,effMorale))*100);
      const crewTxt=cas?` · Crew ${cas.able}/${cas.total} · Morale ${moralePct}%`:'';
      const vitTxt=dmg?.surrendered
        ?`🏳️ Colors struck · Hull ${hullPct}%${crewTxt}`
        :`Hull ${hullPct}% · Rig ${rigPct}%${crewTxt}${fires?` · ${fires}🔥`:''}`;
      if(vitalityPill.textContent!==vitTxt)vitalityPill.textContent=vitTxt;

      const mag=gunnery.magazine;
      if(mag){
        const rounds=mag.rounds?.[curAmmo]??0;
        const magTxt=mag.exploded?'DETONATED':`${mag.barrelsRemaining} bbl · ${rounds}`;
        if(magazinePill.textContent!==magTxt)magazinePill.textContent=magTxt;
      }

      const aim=gunnery.aimSummary;
      const tgt=findNearestCombatTarget();
      if(mobileSummary){
        const crewShort=cas?` · Crew ${cas.able}`:'';
        const distBit=tgt?` · ${Math.round(tgt.dist)} m`:(aim&&(gunnery.showTrajectory??true)?` · ~${aim.rangeMeters} m`:'');
        const fireBit=fires?` · ${fires}🔥`:'';
        const sumTxt=dmg?.surrendered
          ?`🏳️ Struck · Hull ${hullPct}%${crewShort}`
          :`Hull ${hullPct}%${crewShort}${distBit}${fireBit}`;
        if(mobileSummary.textContent!==sumTxt)mobileSummary.textContent=sumTxt;
      }
      const loadingCue=activeSideState&&activeSideState.s.ready===0&&activeSideState.s.loading>0&&!gunnery.ordered
        ?(activeSideState.prog?.anyAdvancing
          ?`${bowBattery?'Nocking':'Loading'} ${activeSideState.label} ${activeSideState.prog.overallPct}%`
          :`Manning ${activeSideState.label} guns…`)
        :null;
      let telemTxt='Press Prep on Port or Starboard to man the guns';
      if(aim&&(gunnery.showTrajectory??true)){
        const zone=aim.hitKind==='ship'?(aim.hitZone==='rigging'?'Rigging':'Hull'):(aim.hitKind==='building'||aim.hitKind==='terrain')?'Shore':'Splash';
        const trav=Math.abs(aim.targetTraverse??0)>=0.5?` ${formatHelmTraverse(aim.targetTraverse)}`:'';
        telemTxt=loadingCue&&!gunnery.lastDamageReport
          ?`${loadingCue} · ~${aim.rangeMeters}m (${zone})`
          :`~${aim.rangeMeters}m (${aim.flightSeconds}s · ${zone}${trav})`;
      }else if(tgt){
        telemTxt=`${tgt.name} · ${Math.round(tgt.dist)}m · ${Math.round(tgt.hull*100)}%${loadingCue&&!gunnery.lastDamageReport?` · ${loadingCue}`:''}`;
      }else if(activeSideState){
        if(activeSideState.s.ready>0){
          telemTxt=`${activeSideState.labelCap} battery ready (${activeSideState.s.ready}/${activeSideState.s.total}) — give fire`;
        }else if(loadingCue){
          telemTxt=`${loadingCue} — ${bowBattery?'Loose':'Fire'} unlocks when loaded`;
        }else if(activeSideState.s.spent>0){
          telemTxt=`${activeSideState.labelCap} battery spent — press ${bowBattery?'Nock':'Reload'}`;
        }
      }
      if(gunnery.lastDamageReport?.targetName&&bowBattery){
        const r=gunnery.lastDamageReport,hurt=(r.casualtiesKilled||0)+(r.casualtiesWounded||0);
        telemTxt+=r.surrendered?` · 🏳️ ${r.targetName} SURRENDERED!`:` · Arrow struck${hurt?` (-${hurt} crew)`:''}${r.fires?` · ${r.fires} afire`:''}`;
      }else if(gunnery.lastDamageReport?.targetName&&gunnery.lastDamageReport?.energyKj){
        const r=gunnery.lastDamageReport;
        if(r.kind==='building'){
          const gunTxt=r.totalGuns>0?` · ${r.activeGuns}/${r.totalGuns} guns`:'';
          const bState=r.magazineExploded?' · 💥 MAGAZINE DETONATED!':r.silenced?' · SILENCED!':` · Fort ${Math.round((r.integrity??1)*100)}%${gunTxt}`;
          telemTxt+=` · Hit ${r.energyKj}kJ${bState}`;
        }else{
          const casHit=(r.casualtiesKilled||r.casualtiesWounded)?` (-${(r.casualtiesKilled||0)+(r.casualtiesWounded||0)} crew · ${Math.round((r.battleMorale??1)*100)}% morale)`:'';
          telemTxt+=r.surrendered?` · 🏳️ ${r.targetName} SURRENDERED!`:` · Hit ${r.energyKj}kJ${casHit}`;
        }
      }
      if(battleTelemetry.textContent!==telemTxt)battleTelemetry.textContent=telemTxt;
    }
  }
  document.body.append(root);update(0,true);
  return {root,update,get inBattle(){return inBattleState;}};
}

export const ECON_SIM_RATES = Object.freeze([1, 10, 60, 360, 3600, 14400]);
export const ECON_SIM_STEPS = Object.freeze([1, 7, 30]);
export const ECON_BOARD_DAY_MS = (365.2425 / 360) * 86_400_000;

export function formatEconDiagnostics(diag) {
  if (!diag) return 'Waiting for board simulation…';
  const mon = diag.monarch?.title ? ` · ${diag.monarch.title}` : '';
  const riders = (diag.traffic?.envoys ?? 0) + (diag.traffic?.mountedTravellers ?? 0);
  const lines = [
    `Day ${Math.floor(diag.day ?? 0)} · ${diag.dateLabel ?? ''} (${diag.season ?? ''}, AD ${diag.year ?? 1550})${mon}`,
    `Pop ${(diag.pop ?? 0).toLocaleString('en-US')} (Realm ${(diag.realmPop ?? 0).toLocaleString('en-US')}) · ${(diag.households ?? 0).toLocaleString('en-US')} households`,
    `Crown ${Math.round(diag.crownTreasury ?? 0).toLocaleString('en-US')} cr · Town Chest ${Math.round(diag.townChest ?? 0).toLocaleString('en-US')} cr · Purses ${Math.round(diag.householdCoin ?? 0).toLocaleString('en-US')} cr`,
    `Grain ${Math.round(diag.stores?.grain ?? 0)} (${Number(diag.prices?.grain ?? 0).toFixed(2)}) · Fish ${Math.round(diag.stores?.fish ?? 0)} (${Number(diag.prices?.fish ?? 0).toFixed(2)})`,
    `Wine ${Math.round(diag.stores?.wine ?? 0)} (${Number(diag.prices?.wine ?? 0).toFixed(2)}) · Spice ${Math.round(diag.stores?.spice ?? 0)} (${Number(diag.prices?.spice ?? 0).toFixed(2)})`,
    `Ships ${diag.traffic?.ships ?? 0} · Wagons ${diag.traffic?.cartCaravans ?? 0} · Barges ${diag.traffic?.riverCaravans ?? 0} · Mounted Riders ${riders}`,
    `Buildings ${(diag.fabric?.buildings ?? 0).toLocaleString('en-US')} · Active Scaffolds ${diag.fabric?.projects ?? 0} · Roads ${diag.fabric?.roads ?? 0}`,
  ];
  if (diag.military || diag.governance) {
    const mil = diag.military ?? {};
    const gov = diag.governance ?? {};
    const warLabel = mil.atWar ? 'AT WAR' : (mil.activeFeuds > 0 ? `${mil.activeFeuds} feud${mil.activeFeuds === 1 ? '' : 's'}` : 'Peace');
    lines.push(`Armies ${mil.armiesCount ?? 0} (${(mil.totalMenInArms ?? 0).toLocaleString('en-US')} in arms) · Garrison ${mil.garrison ?? 0} · ${warLabel}`);
    const herds = mil.herdsTotal ?? gov.herdsTotal ?? null;
    const herdsStr = herds != null ? ` · Herds ${Math.round(herds).toLocaleString('en-US')} head` : '';
    const unrestPct = Math.round((diag.unrest ?? 0) * 100);
    lines.push(`Houses ${gov.housesCount ?? 0} · Unrest ${unrestPct}% · Prosperity ${Math.round(diag.prosperity ?? 0)}${herdsStr}`);
  }
  return lines.join('\n');
}

export function bindEconSimControls(detailsEl, { onRate = null, onStep = null } = {}) {
  if (!detailsEl) return null;
  const rateButtons = Array.from(detailsEl.querySelectorAll('[data-econ-rate]'));
  const stepButtons = Array.from(detailsEl.querySelectorAll('[data-econ-step]'));
  const catchupEl = detailsEl.querySelector('#econ-sim-catchup');
  const telemetryEl = detailsEl.querySelector('#econ-sim-telemetry');

  const syncRateUI = (rate) => {
    for (const btn of rateButtons) {
      btn.setAttribute('aria-pressed', String(Number(btn.dataset.econRate) === rate));
    }
  };
  for (const btn of rateButtons) {
    btn.addEventListener('click', () => {
      const r = Number(btn.dataset.econRate) || 1;
      syncRateUI(r);
      onRate?.(r);
    });
  }
  for (const btn of stepButtons) {
    btn.addEventListener('click', () => {
      const days = Number(btn.dataset.econStep) || 1;
      onStep?.(days);
    });
  }
  let lastCatchupKey = catchupEl?.hidden ? '0' : '';
  return {
    element: detailsEl,
    syncRateUI,
    setCatchup(curDay, wantedDay, busy = false) {
      if (!catchupEl) return;
      const catchingUp = Number.isFinite(curDay) && Number.isFinite(wantedDay) && (wantedDay > curDay || busy);
      const d0 = catchingUp ? Math.floor(curDay) : 0;
      const d1 = catchingUp ? Math.max(d0, Math.floor(wantedDay)) : 0;
      const lag = d1 - d0;
      const key = catchingUp ? `1:${d0}:${d1}:${lag}` : '0';
      if (key === lastCatchupKey) return;
      lastCatchupKey = key;
      catchupEl.hidden = !catchingUp;
      if (catchingUp) {
        catchupEl.textContent = `Advancing day ${d0} → ${d1}…`;
      }
    },
    setTelemetry(diag) {
      if (!telemetryEl) return;
      const txt = formatEconDiagnostics(diag);
      if (telemetryEl.textContent !== txt) telemetryEl.textContent = txt;
    },
  };
}
