// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import {isArrowAmmo} from './gunnery-state.js';
export function createGunneryControls(parent,gunnery){
  const section=document.createElement('section');section.className='gunnery-controls';
  const bows=gunnery.weapon?.id==='bow';
  const title=document.createElement('h3');title.textContent=bows?'Archers':'Gunnery';section.append(title);
  const note=document.createElement('p');note.textContent=bows?'Nock on one side, then order a flight of arrows. They reach about 170 m.':'Prepare a side. Wait for the gun crews, then order a single broadside.';section.append(note);
  const rows=[];
  for(const side of ['port','starboard']){
    const row=document.createElement('div');row.className='gunnery-battery';
    const label=document.createElement('strong');label.textContent=`${side==='port'?'Port':'Starboard'} ${bows?'archers':'battery'}`;
    const status=document.createElement('span');status.setAttribute('role','status');status.id='guns-'+side+'-status';
    const actions=document.createElement('div');actions.className='gunnery-actions';
    const prepare=document.createElement('button');prepare.textContent=(bows?'Nock ':'Prepare ')+side;prepare.id='guns-prepare-'+side;
    prepare.onclick=()=>{gunnery.prepare(side);update();};
    const fire=document.createElement('button');fire.textContent=(bows?'Loose ':'Fire ')+side;fire.id='guns-fire-'+side;fire.className='gun-fire';
    fire.onclick=()=>{if(!gunnery.fire(side))gunnery.fireLoaded?.(side);update();};
    const fireLoaded=document.createElement('button');fireLoaded.textContent=bows?'Loose ready':'Fire loaded';fireLoaded.id='guns-fire-loaded-'+side;fireLoaded.className='gun-fire-loaded';
    fireLoaded.title=bows?'Loose every nocked arrow on this side without waiting for the rest':'Fire all currently loaded guns on this side without waiting for the remaining guns to finish loading';
    fireLoaded.onclick=()=>{gunnery.fireLoaded?.(side);update();};
    actions.append(prepare,fire,fireLoaded);row.append(label,status,actions);section.append(row);rows.push({side,status,prepare,fire,fireLoaded});
  }
  const fireAtWill=document.createElement('button');fireAtWill.id='guns-fire-at-will';fireAtWill.textContent=`${bows?'Loose':'Fire'} at will: Off`;
  fireAtWill.setAttribute('aria-pressed','false');
  fireAtWill.title=bows?'Keep nocking and loosing as soon as arrows are ready':'Automatically reload and fire guns as soon as each battery bears and finishes loading';
  fireAtWill.onclick=()=>{gunnery.setFireAtWill?.(!gunnery.fireAtWill);update();};
  section.append(fireAtWill);
  const cease=document.createElement('button');cease.textContent=bows?'Hold arrows':'Cease fire';cease.onclick=()=>{gunnery.cease();update();};section.append(cease);
  const standDown=document.createElement('button');standDown.textContent=bows?'Stand down archers':'Stand down gun crews';standDown.onclick=()=>{gunnery.standDown();update();};section.append(standDown);
  const ammoRow=document.createElement('label');ammoRow.className='gunnery-ammo';
  const ammoName=document.createElement('span');ammoName.textContent=bows?'Arrows':'Shot type';
  const ammoSelect=document.createElement('select');ammoSelect.id='guns-ammo';ammoSelect.setAttribute('aria-label',bows?'Arrows':'Shot type');
  for(const [val,txt] of bows?[
    ['arrow','Arrows (wound exposed crew)'],
    ['fire-arrow','Fire arrows (slower · can catch sails and rigging)'],
  ]:[
    ['round','Round shot (solid iron · hull penetration)'],
    ['hot','Hot shot (glowing red-hot · starts fires)'],
    ['chain','Chain shot (whirling · rips sails & rigging)'],
    ['grape','Grape shot (clustered · shreds canvas & decks)'],
  ]){
    const opt=document.createElement('option');opt.value=val;opt.textContent=txt;ammoSelect.append(opt);
  }
  ammoSelect.value=gunnery.ammo??(bows?'arrow':'round');
  ammoSelect.onchange=()=>{gunnery.setAmmo?.(ammoSelect.value);update();};
  ammoRow.append(ammoName,ammoSelect);section.append(ammoRow);
  const range=gunnery.elevationRange??{min:-4,max:10};
  const elevationRow=document.createElement('label');elevationRow.className='gunnery-elevation';
  const elevationName=document.createElement('span');elevationName.textContent=bows?'Elevation':'Quoin elevation';
  const elevationInput=document.createElement('input');
  Object.assign(elevationInput,{type:'range',min:range.min,max:range.max,step:.5,value:gunnery.elevation??0,id:'guns-elevation'});
  elevationInput.setAttribute('aria-label',bows?'Elevation':'Quoin elevation');
  const elevationOutput=document.createElement('output');elevationOutput.id='guns-elevation-value';
  const formatElevation=v=>`${v>0?'+':''}${Number(v).toFixed(1)}°`;
  elevationOutput.textContent=formatElevation(gunnery.elevation??0);
  elevationInput.oninput=()=>{const v=gunnery.setElevation?.(Number(elevationInput.value))??Number(elevationInput.value);elevationOutput.textContent=formatElevation(v);update();};
  elevationRow.append(elevationName,elevationInput,elevationOutput);section.append(elevationRow);
  const tRange=gunnery.traverseRange??(gunnery.isSwivelBattery?{min:-45,max:45}:{min:-8,max:8});
  const traverseRow=document.createElement('label');traverseRow.className='gunnery-traverse';
  const traverseName=document.createElement('span');
  const traverseLabel=bows?'Aim along the rail':gunnery.isSwivelBattery?'Swivel traverse':'Gunport train';
  traverseName.textContent=traverseLabel;
  const traverseInput=document.createElement('input');
  Object.assign(traverseInput,{type:'range',min:tRange.min,max:tRange.max,step:gunnery.isSwivelBattery?1:.5,value:gunnery.traverse??0,id:'guns-traverse'});
  traverseInput.setAttribute('aria-label',traverseLabel);
  const traverseOutput=document.createElement('output');traverseOutput.id='guns-traverse-value';
  const formatTraverse=v=>{
    const n=Number(v);
    if(Math.abs(n)<0.05)return '0.0° beam';
    return `${n>0?'+':''}${n.toFixed(1)}° ${n>0?'fore':'aft'}`;
  };
  traverseOutput.textContent=formatTraverse(gunnery.traverse??0);
  traverseInput.oninput=()=>{const v=gunnery.setTraverse?.(Number(traverseInput.value))??Number(traverseInput.value);traverseOutput.textContent=formatTraverse(v);update();};
  traverseRow.append(traverseName,traverseInput,traverseOutput);section.append(traverseRow);
  const trainTargetBtn=document.createElement('button');trainTargetBtn.id='guns-train-target';
  trainTargetBtn.textContent=bows?'Aim at target':gunnery.isSwivelBattery?'Swivel onto target':'Train onto target';
  trainTargetBtn.title='Automatically swivel/train and elevate the battery toward the nearest target on the active side';
  trainTargetBtn.onclick=()=>{
    const res=gunnery.trainOnTarget?.(gunnery.selectedSide);
    if(res){
      elevationInput.value=res.elevation;
      elevationOutput.textContent=formatElevation(res.elevation);
      traverseInput.value=res.traverse;
      traverseOutput.textContent=formatTraverse(res.traverse);
    }
    update();
  };
  section.append(trainTargetBtn);
  const autoRangeBtn=document.createElement('button');autoRangeBtn.id='guns-auto-range';
  autoRangeBtn.title='Gunner’s Mate automatically adjusts elevation and train for the enemy’s live range';
  autoRangeBtn.onclick=()=>{gunnery.setAutoRange?.(!(gunnery.autoRange??true));update();};
  section.append(autoRangeBtn);
  const aimArcsBtn=document.createElement('button');aimArcsBtn.id='guns-aim-arcs';
  aimArcsBtn.title='Toggle 3D aerial ballistic trajectory ribbons and impact rings';
  aimArcsBtn.onclick=()=>{gunnery.setShowTrajectory?.(!(gunnery.showTrajectory??true));update();};
  section.append(aimArcsBtn);
  const aimStatus=document.createElement('p');aimStatus.id='guns-aim-status';aimStatus.className='gunnery-aim-status';
  aimStatus.hidden=true;section.append(aimStatus);
  const magazineStatus=document.createElement('p');magazineStatus.id='guns-magazine-status';magazineStatus.className='gunnery-magazine';
  magazineStatus.hidden=true;section.append(magazineStatus);
  const damageStatus=document.createElement('p');damageStatus.id='guns-damage-status';damageStatus.setAttribute('role','status');
  damageStatus.hidden=true;section.append(damageStatus);
  parent.append(section);
  function formatDamage(r){
    if(!r)return '';
    if(r.kind==='ship'){
      const partLabel=r.hitPartId?` [${r.hitPartId}]`:'';
      const extras=[];
      if(r.magazineExploded)extras.push(`MAGAZINE EXPLOSION (${r.magazineExplosionYieldMj} MJ)`);
      else if(r.magazineDeflagrated)extras.push(`magazine deflagration (${r.magazineExplosionYieldMj} MJ)`);
      if(r.hullCracked)extras.push('HULL CRACKED UNDER STRAIN');
      if(r.hitZone==='rigging'&&r.sailRips)extras.push('sail ripped');
      if(r.enteredThroughWindow)extras.push('window entry');
      if(r.hitBackWall)extras.push('struck back wall');
      if(r.fires)extras.push(`${r.fires} fire${r.fires>1?'s':''} burning`);
      if(r.casualtiesKilled||r.casualtiesWounded){
        extras.push(`${r.casualtiesKilled||0} killed, ${r.casualtiesWounded||0} wounded (${r.crewAble}/${r.crewTotal} able, morale ${Math.round((r.battleMorale??1)*100)}% ${r.moraleState||'steady'})`);
      }
      if(r.surrendered)extras.push('🏳️ STRUCK COLORS (SURRENDERED)');
      if(r.sunk)extras.push('Foundering');
      const extraText=extras.length?` · ${extras.join(', ')}`:'';
      if(isArrowAmmo(r.ammo)){
        const hurt=r.casualtiesKilled||r.casualtiesWounded?` · ${r.casualtiesKilled||0} killed, ${r.casualtiesWounded||0} wounded (${r.crewAble}/${r.crewTotal} able)`:'';
        return `${r.ammo==='fire-arrow'?'Fire arrow':'Arrow'} struck ${r.hitZone==='crew'?`a hand aboard ${r.targetName}`:`${r.targetName} ${r.hitZone==='rigging'?'rigging':'hull'}`}${hurt}${r.fires?` · ${r.fires} fire${r.fires>1?'s':''} burning`:''}${r.surrendered?' · 🏳️ STRUCK COLORS (SURRENDERED)':''}`;
      }
      const zone=r.hitZone==='rigging'?`${r.mastGroup||'main'} rigging${partLabel} (${Math.round(r.rigIntegrity*100)}% rig)`:`hull${partLabel} (${Math.round(r.hullIntegrity*100)}% hull${r.breaches?`, ${r.breaches} breach${r.breaches>1?'es':''}`:''})`;
      return `Struck ${r.targetName} ${zone} · ${r.energyKj} kJ${extraText}`;
    }
    if(r.kind==='building'){
      const extras=[];
      if(r.magazineExploded)extras.push(`💥 POLVORÍN MAGAZINE DETONATED (${r.magazineExplosionYieldMj} MJ)`);
      if(r.silenced)extras.push('BATTERY SILENCED');
      else if(r.totalGuns>0)extras.push(`${r.activeGuns}/${r.totalGuns} guns active (${r.dismountedGuns} dismounted)`);
      if(r.breaches)extras.push(`${r.breaches} breach${r.breaches>1?'es':''}`);
      if(r.fires)extras.push(`${r.fires} fire${r.fires>1?'s':''} burning`);
      const extraText=extras.length?` · ${extras.join(' · ')}`:'';
      return `Struck ${r.buildingName} · ${Math.round(r.integrity*100)}% integrity (${r.state})${extraText} · ${r.energyKj} kJ`;
    }
    if(r.kind==='terrain'){
      return `Shore strike (${r.elevation} m elev) · ${r.craterRadius} m crater · ${r.energyKj} kJ`;
    }
    return '';
  }
  let shownElevation=gunnery.elevation??0,shownTraverse=gunnery.traverse??0;
  function update(){
    standDown.disabled=!gunnery.selectedSide;
    // The helm sets shot, elevation and traverse as well. A control here that is not being worked shows what the
    // guns now have, or touching it would put the old order back.
    const working=document.activeElement;
    const ammo=gunnery.ammo??(bows?'arrow':'round');
    if(working!==ammoSelect&&ammoSelect.value!==ammo)ammoSelect.value=ammo;
    const elevation=gunnery.elevation??0;
    if(working!==elevationInput&&elevation!==shownElevation){shownElevation=elevation;elevationInput.value=elevation;elevationOutput.textContent=formatElevation(elevation);}
    const traverse=gunnery.traverse??0;
    if(working!==traverseInput&&traverse!==shownTraverse){shownTraverse=traverse;traverseInput.value=traverse;traverseOutput.textContent=formatTraverse(traverse);}
    const mag=gunnery.magazine;
    if(mag){
      magazineStatus.hidden=false;
      const ammoKey=gunnery.ammo??'round';
      const roundsLeft=mag.rounds?.[ammoKey]??0;
      const pct=Math.round((mag.powderFraction??1)*100);
      const magText=mag.exploded
        ?`Powder magazine: DETONATED (${mag.explosionYieldMj} MJ)`
        :`Powder magazine: ${mag.barrelsRemaining}/${mag.barrelsTotal} bbl (${Math.round(mag.powderKg)} kg · ${pct}%) · ${roundsLeft} ${ammoKey} shot`;
      if(magazineStatus.textContent!==magText)magazineStatus.textContent=magText;
    }else{
      magazineStatus.hidden=true;
    }
    const latest=formatDamage(gunnery.lastDamageReport);
    damageStatus.hidden=!latest;
    if(latest&&damageStatus.textContent!==latest)damageStatus.textContent=latest;
    for(const r of rows){
      const s=gunnery.summary(r.side),ordered=gunnery.ordered===r.side;
      const rs=ordered?gunnery.rollStatus?.(r.side):null;
      const fmtDeg=v=>`${v>0?'+':''}${Number(v).toFixed(1)}°`;
      const orderText=rs?.stage==='firing'?(bows?`Loose! (${fmtDeg(rs.worldElevation)})`:`As she bears · give fire! (${fmtDeg(rs.worldElevation)})`)
        :rs?.stage==='steady'?`Steady on the roll · ${fmtDeg(rs.worldElevation)} → ${fmtDeg(rs.targetElevation)}`
        :rs?(bows?`Drawing (${fmtDeg(rs.targetElevation)})`:`Laying quoins (${fmtDeg(rs.targetElevation)}) · ready & steady`)
        :bows?'Draw!':'Captain’s order · stand clear';
      const held=s.ready===s.total?gunnery.blockedReason(r.side):null;
      const stall=gunnery.stallReason?.(r.side)??null;
      const lost=s.dismounted?` · ${s.dismounted} ${bows?'down':'dismounted'}`:'';
      const text=ordered?orderText:s.queued?`${s.queued} ${bows?'arrows loosing':'guns firing'}`:(s.total===0&&stall)?stall:s.loading?`${s.ready}/${s.total} ready · ${s.loading} loading${stall?' · '+stall:''}${lost}`:s.ready?`${s.ready}/${s.total} ready${held?' · '+held:stall?' · '+stall:''}${lost}`:s.spent?`${s.spent} ${bows?'loosed':'discharged'} · ${stall??(bows?'nock again':'prepare to reload')}${lost}`:`${s.total} ${bows?'archers at ease':'guns secured'}${lost}`;
      if(r.status.textContent!==text)r.status.textContent=text;
      const canFull=gunnery.canFire(r.side);
      const canPartial=gunnery.canFireLoaded?.(r.side)??canFull;
      r.fire.disabled=!(canFull||canPartial);
      r.fireLoaded.disabled=!canPartial;
      const loadedName=bows?'Loose ready':'Fire loaded',loadedLabel=s.ready>0&&s.ready<s.total?`${loadedName} (${s.ready})`:loadedName;
      if(r.fireLoaded.textContent!==loadedLabel)r.fireLoaded.textContent=loadedLabel;
      r.prepare.disabled=gunnery.ordered===r.side||!!s.queued||(s.ready+s.loading===s.total&&s.spent===0&&gunnery.selectedSide===r.side);
    }
    const faw=Boolean(gunnery.fireAtWill);
    fireAtWill.setAttribute('aria-pressed',String(faw));
    const fawName=bows?'Loose at will':'Fire at will',fawText=faw?`${fawName}: On (${gunnery.selectedSide||'port'})`:`${fawName}: Off`;
    if(fireAtWill.textContent!==fawText)fireAtWill.textContent=fawText;
    const autoOn=Boolean(gunnery.autoRange);
    autoRangeBtn.setAttribute('aria-pressed',String(autoOn));
    const autoText=`Gunner’s Mate Auto-Range: ${autoOn?'On':'Off'}`;
    if(autoRangeBtn.textContent!==autoText)autoRangeBtn.textContent=autoText;
    const showArcs=gunnery.showTrajectory??true;
    aimArcsBtn.setAttribute('aria-pressed',String(showArcs));
    const arcsBtnText=showArcs?'Aiming arcs: On':'Aiming arcs: Off';
    if(aimArcsBtn.textContent!==arcsBtnText)aimArcsBtn.textContent=arcsBtnText;
    const aim=gunnery.aimSummary;
    if(showArcs&&aim){
      aimStatus.hidden=false;
      const onShip=aim.hitKind==='ship';
      aimStatus.classList.toggle('is-on-target',onShip);
      const zoneLabel=onShip
        ?(aim.hitZone==='rigging'?'🎯 ON TARGET — Rigging':'🎯 ON TARGET — Enemy hull')
        :(aim.hitKind==='building'||aim.hitKind==='terrain')
          ?'Shore / fort impact'
          :'Sea splash';
      const travTxt=Math.abs(aim.targetTraverse??0)>=0.5?` · ${formatTraverse(aim.targetTraverse)}`:'';
      const aimText=`${bows?'Arrow arc':'Ballistic aim'} (${aim.side}${travTxt}): ~${aim.rangeMeters} m · ${aim.flightSeconds}s flight · ${zoneLabel}`;
      if(aimStatus.textContent!==aimText)aimStatus.textContent=aimText;
    }else{
      aimStatus.hidden=true;
    }
  }
  update();return {update,element:section};
}
