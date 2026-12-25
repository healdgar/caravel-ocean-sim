// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Independent mixed-rig reconstructions. Every hull join follows this model's
// loft; only the nine-float construction primitives are shared with other ships.
import {createMeshWriter,OAK_ACROSS_PER_METRE,OAK_ALONG_PER_METRE,shipOakGrain} from './mesh-writer.js';
import {additionalDesign,additionalHullWidth,additionalDeck,additionalDeckWidth,additionalStairFlights} from './models/additional.js';
import {hullLoftPoint,hullLoftBottom,hullLoftSheer,hullLoftStem} from './hull-loft.js';
import {additionalRigContext,additionalGunAttachments} from './additional-rig.js';
import {surfaceRestPoint,rigSurfacePose,surfaceClothPoint,surfaceYardPoint,surfaceRopePoint,withRigPoseContext} from './rig-surface.js';
import {resolveVesselRopeChain} from './rope-wave.js';
import {ANCHOR_IRON} from './anchor-iron.js';

// The hull's own oak repeats and plank width in metres, taken from the Niña's hull.
const DECK_BOARD=.145,OAK_HULL_ALONG_PER_METRE=.36,PLANK_METRES=.26;

const additionalMeshAdd=(a,b)=>a.map((v,i)=>v+b[i]);
const additionalMeshSub=(a,b)=>a.map((v,i)=>v-b[i]);
const additionalMeshMul=(a,s)=>a.map(v=>v*s);
const additionalMeshDot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const additionalMeshCross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
function additionalMeshUnit(p,fallback=[0,1,0]){const n=Math.hypot(...p);return n>1e-12?additionalMeshMul(p,1/n):[...fallback];}
function additionalMeshClip(polygon,distance){
  const result=[];
  for(let i=0;i<polygon.length;i++){
    const a=polygon[i],b=polygon[(i+1)%polygon.length],da=distance(a),db=distance(b);
    if(da>=-1e-10)result.push(a);
    if((da<0)!==(db<0)){const t=da/(da-db);result.push(a.map((v,j)=>v+(b[j]-v)*t));}
  }
  return result;
}
function additionalMeshFrame(axis,preferred){
  const direction=additionalMeshUnit(axis),reference=preferred??(Math.abs(direction[1])<.9?[0,1,0]:[1,0,0]);
  const across=preferred?additionalMeshUnit(additionalMeshSub(reference,additionalMeshMul(direction,additionalMeshDot(reference,direction))),additionalMeshUnit(additionalMeshCross(direction,[0,0,1]))):additionalMeshUnit(additionalMeshCross(direction,reference));
  return {direction,across,up:additionalMeshCross(direction,across)};
}

export function createAdditionalShipMesh(modelId,{groups,parts}={}){
  const design=additionalDesign(modelId),profile=design.profile,context=additionalRigContext(modelId);
  const sx=design.runtime.beam/design.frame.beam,sy=design.frame.verticalScale,sz=design.runtime.length/design.frame.length;
  const {out,add,sub,mul,unit,tag,group,tri,quad,box,tube,rope,ring}=createMeshWriter({groups,parts,grain:shipOakGrain(sy,sz,sx)});
  const begin=profile.stations[0],end=profile.stations.at(-1),zones=design.deckZones,flights=additionalStairFlights(modelId);
  // The entry turns quickly, so the first stations sit closer together.
  const zSet=new Set([...profile.stations,...Array.from({length:61},(_,i)=>begin+(end-begin)*i/60),...Array.from({length:11},(_,i)=>begin+.1*i+.05)]);
  const hatchLeft=design.hatch.centre[0]-design.hatch.size[0]/2,hatchRight=design.hatch.centre[0]+design.hatch.size[0]/2;
  const hatchFore=design.hatch.centre[2]-design.hatch.size[2]/2,hatchAft=design.hatch.centre[2]+design.hatch.size[2]/2;
  zSet.add(hatchFore);zSet.add(hatchAft);
  for(const flight of flights){zSet.add(flight.z0);zSet.add(flight.z1);}
  const gunSlots=additionalGunAttachments(modelId);
  for(const g of gunSlots){zSet.add(g.centre[2]-.135);zSet.add(g.centre[2]+.135);}
  for(const d of zones)for(const z of d.bounds)zSet.add(z);
  for(const z of design.keel.bounds){
    zSet.add(z);
    zSet.add(z<0?z*begin/(begin+(profile.bowRake??0)):z*end/(end-(profile.sternRake??0)));
  }
  const zs=[...zSet].sort((a,b)=>a-b);
  const levels=[...new Set([...profile.levels,...zones.flatMap(d=>[d.height,d.height+design.barrier]),...design.wales.flatMap(w=>[w.y-w.half,w.y+w.half]),
    ...Array.from({length:17},(_,i)=>profile.levels[0]+(profile.deck-profile.levels[0])*i/16)])].sort((a,b)=>a-b);
  const point=(station,base,side)=>hullLoftPoint(profile,station,base,side);
  // A point at a real length along the hull, for parts that must line up with
  // deck edges. The skin grid follows the raked sections instead.
  const onSide=(z,base,side)=>{const y=base+hullLoftSheer(profile,z);return [side*additionalHullWidth(modelId,z,y),y,z];};
  const top=z=>additionalDeck(modelId,z)-hullLoftSheer(profile,z)+design.barrier;
  const normal=(p,side)=>{
    const e=.0001,dy=(additionalHullWidth(modelId,p[2],p[1]+e)-additionalHullWidth(modelId,p[2],p[1]-e))/(2*e),dz=(additionalHullWidth(modelId,p[2]+e,p[1])-additionalHullWidth(modelId,p[2]-e,p[1]))/(2*e);
    return unit([side,-dy,-dz]);
  };
  // Material 15 reads uv.x*18 as a plank course. Courses count along the girth of
  // each section and every strake runs the full length, so strakes narrow into
  // the stem and sweep up to it the way the Niña's do, not as parallel bands.
  const girths=new Map(zs.map(station=>{
    const rows=new Map([[levels[0],0]]);let run=0;
    for(let j=0;j<levels.length-1;j++){
      const p=point(station,levels[j],1),q=point(station,levels[j+1],1);
      run+=Math.hypot((q[0]-p[0])*sx,(q[1]-p[1])*sy,(q[2]-p[2])*sz);rows.set(levels[j+1],run);
    }
    return [station,rows];
  }));
  const railLevel=profile.deck+design.barrier,courses=Math.round(girths.get(0).get(railLevel)/PLANK_METRES);
  const course=(station,base)=>{
    const rows=girths.get(station),here=rows.get(base),rail=rows.get(railLevel);
    return here<=rail?courses*here/rail:courses+(here-rail)/PLANK_METRES;
  };
  const hullUV=(station,base,p)=>[course(station,base)/18,p[2]*sz*OAK_HULL_ALONG_PER_METRE];
  const hullStart=out.length;
  for(const side of [-1,1])for(let j=0;j<levels.length-1;j++)for(let i=0;i<zs.length-1;i++){
    const a=levels[j],b=levels[j+1],z=zs[i],Z=zs[i+1];
    if(a<profile.levels[0]-1e-8||(a+b)/2>top((z+Z)*.5)+1e-8)continue;
    const p=[point(z,a,side),point(Z,a,side),point(Z,b,side),point(z,b,side)];
    quad(...p,15,p.map(q=>normal(q,side)),[hullUV(z,a,p[0]),hullUV(Z,a,p[1]),hullUV(Z,b,p[2]),hullUV(z,b,p[3])]);
  }
  group('hull.planking','hull',hullStart);
  for(const [name,z] of [['bow',begin],['stern',end]]){
    const start=out.length;
    for(let i=0;i<levels.length-1;i++){
      const a=levels[i],b=levels[i+1];if(a<profile.levels[0]-1e-8||(a+b)/2>top(z)+1e-8)continue;
      const p=[point(z,a,-1),point(z,a,1),point(z,b,1),point(z,b,-1)];
      quad(...p,15,null,p.map((q,i)=>[course(z,i<2?a:b)/18,q[0]*sx*OAK_HULL_ALONG_PER_METRE]));
    }
    group('hull.closure.'+name,'hull',start);
  }
  // The full timber rectangle shares the loft's curved bottom at every ring.
  // Its width/depth/bounds are the same exposed solid used by hydrostatics.
  const keelStart=out.length,k=design.keel,keelZs=[...new Set([k.bounds[0],...zs.map(z=>point(z,profile.levels[0],0)[2]).filter(z=>z>k.bounds[0]+1e-8&&z<k.bounds[1]-1e-8),k.bounds[1]])].sort((a,b)=>a-b);
  const kp=(z,side,lower)=>[side*k.width*.5,hullLoftBottom(profile,z)-(lower?k.depth:0),z];
  for(let i=0;i<keelZs.length-1;i++){
    const z=keelZs[i],Z=keelZs[i+1];
    for(const side of [-1,1])quad(kp(z,side,false),kp(Z,side,false),kp(Z,side,true),kp(z,side,true),1);
    for(const lower of [false,true])quad(kp(z,-1,lower),kp(z,1,lower),kp(Z,1,lower),kp(Z,-1,lower),1);
  }
  for(const z of [keelZs[0],keelZs.at(-1)])quad(kp(z,-1,false),kp(z,-1,true),kp(z,1,true),kp(z,1,false),1);
  group('hull.keel','hull',keelStart);
  // The stem post is one tarred timber from the keel to the rail. It covers the
  // joint of the two sides and gives the raked profile its hard edge.
  const stemStart=out.length,stemHalf=.052,stemOut=.05,stemIn=.08,stemTopBase=profile.stemTop+.012;
  const stemLevels=[profile.levels[0]-k.depth,...levels.filter(y=>y>=profile.levels[0]&&y<stemTopBase),stemTopBase];
  const stemUV=(across,y)=>[across*OAK_ACROSS_PER_METRE*sx,y*OAK_ALONG_PER_METRE*sy];
  const stemCorner=(p,x,dz)=>[x*stemHalf,p[1],p[2]+dz];
  for(let j=0;j<stemLevels.length-1;j++){
    const a=hullLoftStem(profile,stemLevels[j]),b=hullLoftStem(profile,stemLevels[j+1]);
    quad(stemCorner(a,-1,-stemOut),stemCorner(a,1,-stemOut),stemCorner(b,1,-stemOut),stemCorner(b,-1,-stemOut),16,null,[stemUV(-stemHalf,a[1]),stemUV(stemHalf,a[1]),stemUV(stemHalf,b[1]),stemUV(-stemHalf,b[1])]);
    for(const side of [-1,1])quad(stemCorner(a,side,-stemOut),stemCorner(a,side,stemIn),stemCorner(b,side,stemIn),stemCorner(b,side,-stemOut),16,null,[stemUV(a[2]-stemOut,a[1]),stemUV(a[2]+stemIn,a[1]),stemUV(b[2]+stemIn,b[1]),stemUV(b[2]-stemOut,b[1])]);
  }
  for(const end of [hullLoftStem(profile,stemLevels[0]),hullLoftStem(profile,stemTopBase)])quad(stemCorner(end,-1,-stemOut),stemCorner(end,1,-stemOut),stemCorner(end,1,stemIn),stemCorner(end,-1,stemIn),16);
  group('hull.stem','hull',stemStart);
  // Proud tarred wales share their return edges with the triangulated skin grid, and wrap across the stern transom.
  for(const side of [-1,1]){
    const start=out.length;
    const waleUV=p=>[p[1]*sy*OAK_ACROSS_PER_METRE,p[2]*sz*OAK_HULL_ALONG_PER_METRE];
    for(const {y:h,half}of design.wales){
      for(let i=0;i<zs.length-1;i++){
        const skin=[point(zs[i],h-half,side),point(zs[i+1],h-half,side),point(zs[i+1],h+half,side),point(zs[i],h+half,side)];
        const outer=skin.map(p=>[p[0]+side*.026,p[1],p[2]]);
        quad(...outer,16,outer.map(p=>normal(p,side)),outer.map(waleUV));quad(skin[0],skin[1],outer[1],outer[0],16);quad(outer[3],outer[2],skin[2],skin[3],16);
        if(i===0)quad(skin[0],outer[0],outer[3],skin[3],16);
      }
      // Wrap each wale half cleanly around the stern corner and across the transom to x = 0.
      const sLo=point(end,h-half,side),sHi=point(end,h+half,side);
      const cLo=[0,sLo[1],sLo[2]],cHi=[0,sHi[1],sHi[2]];
      const oSLo=[sLo[0]+side*.026,sLo[1],sLo[2]+.026],oSHi=[sHi[0]+side*.026,sHi[1],sHi[2]+.026];
      const oCLo=[0,cLo[1],cLo[2]+.026],oCHi=[0,cHi[1],cHi[2]+.026];
      const wA=side<0?oSLo:oCLo,wB=side<0?oCLo:oSLo,wC=side<0?oCHi:oSHi,wD=side<0?oSHi:oCHi;
      quad(wA,wB,wC,wD,16,null,[wA,wB,wC,wD].map(p=>[p[1]*sy*OAK_ACROSS_PER_METRE,p[0]*sx*OAK_HULL_ALONG_PER_METRE]));
      quad(side<0?sLo:cLo,side<0?cLo:sLo,wB,wA,16);
      quad(wD,wC,side<0?cHi:sHi,side<0?sHi:cHi,16);
      // Corner chamfer connecting side wale face to transom wale face.
      const sideOuterLo=[sLo[0]+side*.026,sLo[1],sLo[2]],sideOuterHi=[sHi[0]+side*.026,sHi[1],sHi[2]];
      if(side>0)quad(sideOuterLo,oSLo,oSHi,sideOuterHi,16); else quad(oSLo,sideOuterLo,sideOuterHi,oSHi,16);
    }
    group('hull.wales.'+(side<0?'port':'starboard'),'hull',start);
  }
  function deck(zone){
    // Cross-cuts land on the skin's own vertices at this deck's height, plus the
    // fixed edges of the zone, hatch and stairs, so the deck welds to the hull.
    const start=out.length,structural=[...zone.bounds,hatchFore,hatchAft,...flights.flatMap(f=>[f.z0,f.z1])];
    const cuts=[...new Set([...zs.map(s=>point(s,zone.height,0)[2]),...structural])].filter(z=>z>=zone.bounds[0]&&z<=zone.bounds[1]).sort((a,b)=>a-b);
    // One column per board, with the seams where the shader draws them.
    const xs=[...new Set([...Array.from({length:26},(_,i)=>-1.8+i*DECK_BOARD),hatchLeft,hatchRight,...flights.flatMap(f=>[f.x-f.width*.5,f.x+f.width*.5])])].sort((a,b)=>a-b);
    for(let i=0;i<cuts.length-1;i++){
      const z=cuts[i],Z=cuts[i+1],y=zone.height+hullLoftSheer(profile,z),Y=zone.height+hullLoftSheer(profile,Z),w=additionalHullWidth(modelId,z,y),W=additionalHullWidth(modelId,Z,Y);
      const width=p=>w+(W-w)*(p[2]-z)/(Z-z);
      for(let k=0;k<xs.length-1;k++){
        const x=xs[k],X=xs[k+1];
        if(zone.id==='main'&&z>=hatchFore-1e-8&&Z<=hatchAft+1e-8&&x>=hatchLeft-1e-8&&X<=hatchRight+1e-8)continue;
        const middle=(z+Z)*.5;
        if(flights.some(f=>middle>=f.z0&&middle<=f.z1&&x>=f.x-f.width*.5-1e-8&&X<=f.x+f.width*.5+1e-8&&
          zone.height+hullLoftSheer(profile,middle)>f.y0+(f.y1-f.y0)*(middle-f.z0)/(f.z1-f.z0)+.001))continue;
        let polygon=[[x,y,z],[x,Y,Z],[X,Y,Z],[X,y,z]];
        polygon=additionalMeshClip(additionalMeshClip(polygon,p=>p[0]+width(p)),p=>width(p)-p[0]);
        // Edge clipping introduces intermediate Z coordinates. Project those
        // intersections back to the actual sheer/width, not its segment chord.
        polygon=polygon.map(p=>{
          const y=zone.height+hullLoftSheer(profile,p[2]),w=additionalHullWidth(modelId,p[2],y);
          return [Math.max(-w,Math.min(w,p[0])),y,p[2]];
        });
        const offset=Math.sin(Math.floor(((x+X)*.5+1.8)/DECK_BOARD)*17.1)*.43;
        const deckNormal=p=>unit([0,1,-(hullLoftSheer(profile,p[2]+.0001)-hullLoftSheer(profile,p[2]-.0001))/.0002]);
        for(let j=1;j<polygon.length-1;j++){const p=[polygon[0],polygon[j],polygon[j+1]];tri(...p,0,p.map(deckNormal),p.map(q=>[q[0]*sx*OAK_ACROSS_PER_METRE+offset,q[2]*sz*OAK_ALONG_PER_METRE]));}
      }
    }
    group('deck.'+zone.id+'.planks','deck.'+zone.id,start);
  }
  for(const zone of zones)deck(zone);
  // Close raised deck fronts against the same width samples as the outer skin.
  for(const zone of zones.filter(d=>d.id!=='main')){
    const fore=zone.bounds[0]>begin,join=fore?zone.bounds[0]:zone.bounds[1],other=zones.filter(d=>d!==zone&&join>=d.bounds[0]&&join<=d.bounds[1]&&d.height<zone.height).sort((a,b)=>b.height-a.height)[0];
    const low=other?.height??profile.deck,start=out.length,sheer=hullLoftSheer(profile,join);
    const corridors=flights.filter(f=>f.zoneId===zone.id).map(f=>({...f,foot:f.y0+(f.y1-f.y0)*(join-f.z0)/(f.z1-f.z0)-sheer-.025}));
    const tillerY=design.steering.handle[1]-sheer,tillerPort=zone.id==='poop'&&tillerY>low+.05&&tillerY<zone.height-.05?[tillerY-.05,tillerY+.05]:[];
    const ys=[...new Set([low,...levels.filter(y=>y>low&&y<zone.height),...corridors.map(f=>f.foot).filter(y=>y>low&&y<zone.height),...tillerPort,zone.height])].sort((a,b)=>a-b);
    const xs=[...new Set([-1.8,1.8,...corridors.flatMap(f=>[f.x-f.width*.5,f.x+f.width*.5]),...(tillerPort.length?[-.09,.09]:[])])].sort((a,b)=>a-b);
    for(let j=0;j<ys.length-1;j++){
      const a=ys[j],b=ys[j+1],y=a+sheer,Y=b+sheer,w=additionalHullWidth(modelId,join,y),W=additionalHullWidth(modelId,join,Y);
      for(let i=0;i<xs.length-1;i++){
        const x=xs[i],X=xs[i+1],mx=(x+X)*.5,my=(a+b)*.5;
        if(corridors.some(f=>mx>f.x-f.width*.5&&mx<f.x+f.width*.5&&my>f.foot))continue;
        if(tillerPort.length&&Math.abs(mx)<.09&&my>tillerPort[0]&&my<tillerPort[1])continue;
        const width=p=>w+(W-w)*(p[1]-y)/(Y-y);
        let polygon=[[x,y,join],[X,y,join],[X,Y,join],[x,Y,join]];
        polygon=additionalMeshClip(additionalMeshClip(polygon,p=>p[0]+width(p)),p=>width(p)-p[0]);
        for(let k=1;k<polygon.length-1;k++)tri(polygon[0],polygon[k],polygon[k+1],1);
      }
    }
    // Athwartship balustrade across raised-deck breaks, leaving stair lanes open.
    const breakRailY=zone.height+hullLoftSheer(profile,join),railH=.30;
    const stairExcl=flights.filter(f=>f.zoneId===zone.id).map(f=>[f.x-f.width*.56,f.x+f.width*.56]);
    const breakMaxW=additionalDeckWidth(modelId,join)-.06;
    const railSpans=[[-breakMaxW,breakMaxW]];
    for(const [lo,hi] of stairExcl){
      for(let r=railSpans.length-1;r>=0;r--){
        const [a,b]=railSpans[r];
        if(hi<=a+.04||lo>=b-.04)continue;
        railSpans.splice(r,1);
        if(lo-a>.14)railSpans.push([a,lo]);
        if(b-hi>.14)railSpans.push([hi,b]);
      }
    }
    const zRail=join+(zone.bounds[0]>begin?.03:-.03);
    for(const [a,b] of railSpans){
      tube([a,breakRailY+railH,zRail],[b,breakRailY+railH,zRail],.022,17,.022,6);
      const count=Math.max(2,Math.round((b-a)/.22)+1);
      for(let s=0;s<count;s++){
        const rx=a+(b-a)*s/(count-1);
        tube([rx,breakRailY,zRail],[rx,breakRailY+railH,zRail],.014,1,.014,5);
      }
    }
    group('deck.bulkhead.'+zone.id,'hull',start);
  }
  // These same flight endpoints, widths and lanes drive crew navigation.
  for(const {id,x,width,z0,z1,y0,y1} of flights){
    const start=out.length,steps=Math.max(3,Math.ceil(Math.abs(y1-y0)*design.frame.verticalScale/.19));
    for(let j=0;j<steps;j++){
      const z=z0+(z1-z0)*(j+.5)/steps,y=y0+(y1-y0)*(j+1)/steps;
      box([x-width*.5,y-.025,z-(z1-z0)/steps*.5],[x+width*.5,y,z+(z1-z0)/steps*.5],0);
    }
    for(const X of [x-width*.55,x+width*.55]){
      tube([X,y0,z0],[X,y1,z1],.014,1,.014,5);
      tube([X,y0+.38,z0],[X,y1+.38,z1],.010,1,.010,5);
      for(const t of [0,.5,1])tube([X,y0+(y1-y0)*t,z0+(z1-z0)*t],[X,y0+(y1-y0)*t+.38,z0+(z1-z0)*t],.010,1,.010,5);
    }
    group('deck.stairs.'+id,'hull',start);
  }
  for(const side of [-1,1]){
    const start=out.length;
    const sideGuns=gunSlots.filter(g=>g.sideSign===side);
    const inGunPort=z=>sideGuns.some(g=>Math.abs(z-g.centre[2])<.13);
    for(let i=0;i<zs.length-1;i++){
      const z=zs[i],Z=zs[i+1],midZ=(z+Z)*.5,base=additionalDeck(modelId,midZ)-hullLoftSheer(profile,midZ);
      const isPort=inGunPort(midZ),portDrop=isPort?.11:0;
      const a=onSide(z,base,side),b=onSide(Z,base,side),c=onSide(Z,base+design.barrier-portDrop,side),d=onSide(z,base+design.barrier-portDrop,side);
      const inset=p=>[p[0]-side*Math.min(.045,Math.abs(p[0])),p[1],p[2]],A=inset(a),B=inset(b),C=inset(c),D=inset(d);
      quad(A,D,C,B,1);quad(d,c,C,D,isPort?16:1);
      // A broad cap rail, as on the Niña: it overhangs the planking and laps inboard, stepping down cleanly at swivel embrasures.
      if(!isPort){
        const cap=(p,offset,y)=>[side*Math.max(0,Math.abs(p[0])+offset),p[1]+y,p[2]];
        quad(cap(d,.024,.05),cap(c,.024,.05),cap(c,-.09,.05),cap(d,-.09,.05),17,[[0,1,0],[0,1,0],[0,1,0],[0,1,0]]);
        quad(cap(d,.024,-.03),cap(c,.024,-.03),cap(c,.024,.05),cap(d,.024,.05),17);
        quad(cap(d,-.09,-.03),cap(c,-.09,-.03),cap(c,-.09,.05),cap(d,-.09,.05),17);
        const previous=i?additionalDeck(modelId,(zs[i-1]+z)*.5)-hullLoftSheer(profile,(zs[i-1]+z)*.5):NaN;
        const next=i<zs.length-2?additionalDeck(modelId,(Z+zs[i+2])*.5)-hullLoftSheer(profile,(Z+zs[i+2])*.5):NaN;
        if(i===0||Math.abs(previous-base)>1e-8||inGunPort((zs[Math.max(0,i-1)]+z)*.5)){quad(a,d,D,A,1);quad(cap(d,.024,-.03),cap(d,-.09,-.03),cap(d,-.09,.05),cap(d,.024,.05),17);}
        if(i===zs.length-2||Math.abs(next-base)>1e-8||inGunPort((Z+zs[Math.min(zs.length-1,i+2)])*.5)){quad(b,B,C,c,1);quad(cap(c,.024,-.03),cap(c,-.09,-.03),cap(c,-.09,.05),cap(c,.024,.05),17);}
      }
      if(i%4===0&&!isPort){
        const postA=inset(a),postD=inset(d);
        tube(postA,postD,.016,1,.016,5,undefined,true);
        // Lodging knee & wrought-iron strap tying bulwark stanchion to deck beam, as on Niña.
        const kneeTop=[postA[0],postA[1]+Math.min(.22,design.barrier*.52),postA[2]];
        const kneeFoot=[postA[0]-side*.10,postA[1]+.01,postA[2]];
        tube(postA,kneeTop,.018,3,.014,5,undefined,true);
        tube(postA,kneeFoot,.017,1,.014,5,undefined,true);
        if(i%8===0)tube([postA[0]-side*.03,postD[1]-.06,postA[2]-.10],[postA[0]-side*.03,postD[1]-.06,postA[2]+.10],.016,17,.016,5);
      }
    }
    // Framed oak embrasure cheeks & recessed sill around every swivel gun station.
    for(const g of sideGuns){
      const gz=g.centre[2],base=additionalDeck(modelId,gz)-hullLoftSheer(profile,gz);
      const sillLo=base+design.barrier-.12,sillHi=base+design.barrier+.05;
      for(const ez of [gz-.135,gz+.135]){
        const p0=onSide(ez,sillLo,side),p1=onSide(ez,sillHi,side);
        tube([p0[0]-side*.02,p0[1],ez],[p1[0]-side*.02,p1[1],ez],.024,16,.024,6);
      }
    }
    const sternBase=additionalDeck(modelId,end)-hullLoftSheer(profile,end),sternSheer=hullLoftSheer(profile,end),notch=design.steering.handle[1]>sternBase+sternSheer-.05&&design.steering.handle[1]<sternBase+sternSheer+design.barrier+.05,innerX=side*(notch?.09:0);
    const sA=[innerX,sternBase+sternSheer,end],sB=point(end,sternBase,side),sC=point(end,sternBase+design.barrier,side),sD=[innerX,sternBase+sternSheer+design.barrier,end],sIn=p=>[p[0],p[1],p[2]-.045];
    quad(sA,sB,sC,sD,1);quad(sIn(sA),sIn(sD),sIn(sC),sIn(sB),1);quad(sD,sC,sIn(sC),sIn(sD),1);
    if(notch)quad(sA,sD,sIn(sD),sIn(sA),1);
    // Arched carved oak taffrail cornice crowning the stern rail with corner timberhead posts.
    const taffSegs=6;
    for(let k=0;k<taffSegs;k++){
      const f0=k/taffSegs,f1=(k+1)/taffSegs;
      const arch=f=>.075*(1-f*f);
      const x0=innerX+(sC[0]-innerX)*f0,x1=innerX+(sC[0]-innerX)*f1;
      const y0=sD[1]+arch(f0),y1=sD[1]+arch(f1);
      tube([x0,y0,end-.015],[x1,y1,end-.015],.034,17,.034,6,undefined,true);
      quad([x0,sD[1]-.01,end-.006],[x1,sD[1]-.01,end-.006],[x1,y1,end-.006],[x0,y0,end-.006],1);
    }
    // Carved corner fashion piece framing the stern transom edge smoothly from lower tuck to taffrail.
    const fashLevels=levels.filter(y=>y>=profile.levels[1]&&y<=sternBase+design.barrier);
    for(let j=0;j<fashLevels.length-1;j++){
      const p0=point(end,fashLevels[j],side),p1=point(end,fashLevels[j+1],side);
      tube([p0[0]+side*.012,p0[1],p0[2]+.012],[p1[0]+side*.012,p1[1],p1[2]+.012],.032,17,.030,6,undefined,true);
    }
    // Turned stern quarter timberhead finial at each taffrail corner.
    tube([sC[0],sC[1]-.02,sC[2]-.01],[sC[0],sC[1]+.11,sC[2]-.01],.036,17,.024,8);
    group('bulwark.'+(side<0?'port':'starboard'),'hull',start);
  }
  // A continuous transom supports the windows; even counts flank x = 0 so hull.sternpost never impales glass.
  const sternStart=out.length,sternDeck=additionalDeck(modelId,end)-hullLoftSheer(profile,end),windowLow=Math.max(profile.deck+.07,sternDeck-.48),windowHigh=Math.min(sternDeck-.10,windowLow+.25);
  if(windowHigh>windowLow){
    const widthAt=y=>additionalHullWidth(modelId,end,y+hullLoftSheer(profile,end));
    const midBase=(windowLow+windowHigh)*.5,sheerEnd=hullLoftSheer(profile,end);
    const transZ=point(end,midBase,0)[2];
    const transW=widthAt(midBase)*.88;
    // Heavy carved transom cornice & sill mouldings + dark wing transom beam across the stern (flush within +0.023 of transom).
    box([-transW,windowLow+sheerEnd-.048,transZ-.014],[transW,windowLow+sheerEnd-.014,transZ+.022],17);
    box([-transW,windowHigh+sheerEnd+.014,transZ-.014],[transW,windowHigh+sheerEnd+.052,transZ+.023],17);
    const wingY=windowLow+sheerEnd-.22,wingW=widthAt(windowLow-.22)*.94,wingZ=point(end,windowLow-.22,0)[2];
    box([-wingW,wingY-.045,wingZ-.014],[wingW,wingY+.045,wingZ+.023],16);
    // Stern transom openings flanking the central sternpost: leaded European crown-glass windows (mat 11) on
    // Santa María / Pinta / Ottoman Xebec; historically authentic recessed dark cabin vents (mat 14) with carved
    // cedar/teak mashrabiya or louvered shutters (mat 17/16) — zero anachronistic European glass — on Dhow & Ming Junk.
    const halfCount=(modelId==='santa-maria'||design.family==='dhow'||design.family==='junk')?2:1;
    const isTimberLattice=design.family==='dhow'||design.family==='junk';
    const w=widthAt(midBase),half=.082,y=windowLow+sheerEnd,Y=windowHigh+sheerEnd;
    for(const side of [-1,1])for(let j=0;j<halfCount;j++){
      const frac=halfCount===2?(.28+j*.38):.42;
      const x=side*frac*w;
      box([x-half-.024,y-.024,transZ-.012],[x+half+.024,Y+.024,transZ+.008],16);
      if(isTimberLattice){
        // Deep shadowed wooden transom shutter recess + closely spaced carved teak lattice/louver slats (flush <= +0.024).
        quad([x-half,y,transZ+.010],[x+half,y,transZ+.010],[x+half,Y,transZ+.010],[x-half,Y,transZ+.010],14);
        for(const X of [x-half,x-half*.34,x+half*.34,x+half])tube([X,y,transZ+.014],[X,Y,transZ+.014],.0055,17,.0055,4);
        for(let s=1;s<=3;s++){
          const sy=y+(Y-y)*(s/4);
          tube([x-half,sy,transZ+.016],[x+half,sy,transZ+.016],.0045,16,.0045,4);
        }
      }else{
        quad([x-half,y,transZ+.012],[x+half,y,transZ+.012],[x+half,Y,transZ+.012],[x-half,Y,transZ+.012],11);
        for(const X of [x-half,x,x+half])tube([X,y,transZ+.017],[X,Y,transZ+.017],.006,17,.006,4);
        tube([x-half,(y+Y)*.5,transZ+.019],[x+half,(y+Y)*.5,transZ+.019],.005,17,.005,4);
      }
    }
  }
  group('stern.windows','hull',sternStart);
  if(windowHigh>windowLow){
    const lanternStart=out.length,taffY=additionalDeck(modelId,end)+design.barrier+.06;
    const baseZ=end-.02,lZ=end+.17,lBot=taffY+.14,lTop=taffY+.34,rBot=.052,rTop=.068;
    if(design.family==='dhow'){
      // Traditional carved cedar/teak sternpost finial & low hammered-bronze oil brazier bowl (zero European glass lantern).
      tube([0,taffY-.18,baseZ],[0,taffY+.08,baseZ+.02],.028,17,.020,8);
      tube([0,taffY+.08,baseZ+.02],[0,taffY+.22,baseZ+.05],.022,16,.014,8);
      tube([0,taffY+.22,baseZ+.05],[0,taffY+.30,baseZ+.07],.034,25,.046,8);
      ring([0,taffY+.295,baseZ+.07],.045,.009,25,'y',8);
      tube([0,taffY+.29,baseZ+.07],[0,taffY+.325,baseZ+.07],.028,14,.012,6);
    }else{
      // Framed hexagonal brass & crown-glass poop stern lantern on a scrolled wrought-iron crane bracket.
      // Heavy wrought-iron mounting bracket + lower diagonal knee bolted squarely into the center taffrail.
      tube([0,taffY-.18,baseZ],[0,taffY+.02,baseZ],[.018][0],3,.016,6);
      tube([0,taffY-.02,baseZ],[0,lBot,lZ],.016,3,.014,6);
      tube([0,taffY-.16,baseZ],[0,taffY+.08,end+.11],.013,3,.011,6);
      // Brass base finial, glowing glass core, 6 brass corner ribs, stepped cupola roof & chimney cap.
      tube([0,lBot-.04,lZ],[0,lBot+.01,lZ],.016,25,rBot+.008,6);
      tube([0,lBot+.005,lZ],[0,lTop-.005,lZ],rBot*.86,11,rTop*.86,6);
      for(let k=0;k<6;k++){
        const a=k*Math.PI/3,ca=Math.cos(a),sa=Math.sin(a);
        tube([ca*rBot,lBot,lZ+sa*rBot],[ca*rTop,lTop,lZ+sa*rTop],.009,25,.009,4);
      }
      ring([0,lBot+.005,lZ],rBot+.004,.010,25,'y',6);
      ring([0,lTop-.005,lZ],rTop+.004,.011,25,'y',6);
      tube([0,lTop,lZ],[0,lTop+.085,lZ],rTop+.008,25,.024,6);
      tube([0,lTop+.085,lZ],[0,lTop+.135,lZ],.020,25,.006,6);
    }
    group('stern.lantern','hull',lanternStart);
  }
  const frameStart=out.length;
  for(let i=3;i<zs.length-3;i+=5)for(const side of [-1,1]){
    const station=zs[i],base=additionalDeck(modelId,station)-hullLoftSheer(profile,station),samples=[profile.levels[0]+.025,...profile.levels.filter(y=>y>profile.levels[0]+.025&&y<base),base];
    for(let j=0;j<samples.length-1;j++){
      const a=point(station,samples[j],side),b=point(station,samples[j+1],side);
      // A rib would break through the planking where the section is this narrow.
      if(Math.min(Math.abs(a[0]),Math.abs(b[0]))<.075)continue;
      a[0]-=side*.025;b[0]-=side*.025;tube(a,b,.022,1,.022,5,undefined,true);
    }
  }
  group('hull.frames','hull',frameStart);
  // Real planked lower cargo hold sole, keelson, under-deck beams, hatch stanchions & companionway ladder.
  const holdStart=out.length,holdY=profile.levels[1]+.18;
  const holdZs=Array.from({length:15},(_,i)=>-4.1+i*(6.3/14));
  const holdHalfW=z=>Math.max(.14,additionalHullWidth(modelId,z,holdY)-.16);
  for(let i=0;i<holdZs.length-1;i++){
    const za=holdZs[i],zb=holdZs[i+1],wa=holdHalfW(za),wb=holdHalfW(zb);
    quad([-wa,holdY,za],[wa,holdY,za],[wb,holdY,zb],[-wb,holdY,zb],0,null,[[-wa*sx*OAK_ACROSS_PER_METRE,za*sz*OAK_ALONG_PER_METRE],[wa*sx*OAK_ACROSS_PER_METRE,za*sz*OAK_ALONG_PER_METRE],[wb*sx*OAK_ACROSS_PER_METRE,zb*sz*OAK_ALONG_PER_METRE],[-wb*sx*OAK_ACROSS_PER_METRE,zb*sz*OAK_ALONG_PER_METRE]]);
    quad([-wa,holdY-.028,za],[-wb,holdY-.028,zb],[wb,holdY-.028,zb],[wa,holdY-.028,za],1);
  }
  box([-.055,holdY,holdZs[0]+.08],[.055,holdY+.045,holdZs.at(-1)-.08],1);
  for(const bz of [-3.6,-2.7,hatchFore-.04,hatchAft+.04,-.6,.5,1.6]){
    if(bz>hatchFore+.02&&bz<hatchAft-.02)continue;
    const by=additionalDeck(modelId,bz)-.065,bw=Math.max(.18,additionalHullWidth(modelId,bz,by)-.14);
    box([-bw,by-.045,bz-.032],[bw,by+.015,bz+.032],1);
  }
  for(const hx of [hatchLeft-.02,hatchRight+.02])for(const hz of [hatchFore-.02,hatchAft+.02]){
    const hyTop=additionalDeck(modelId,hz)-.03;
    box([hx-.032,holdY,hz-.032],[hx+.032,hyTop,hz+.032],1);
  }
  const ladZ=hatchAft-.06,ladTop=additionalDeck(modelId,ladZ)-.03;
  for(const lx of [-.17,.17])box([lx-.02,holdY,ladZ-.02],[lx+.02,ladTop,ladZ+.02],17);
  for(let r=0;r<6;r++){const ry=holdY+.12+(ladTop-holdY-.20)*r/5;box([-.17,ry-.016,ladZ-.022],[.17,ry+.016,ladZ+.022],1);}
  group('deck.hold.internal','deck.main',holdStart);
  const stock=design.steering.pivot,postStart=out.length,postLevels=levels.filter(y=>y>=profile.levels[0]&&y<=sternDeck);
  for(let j=0;j<postLevels.length-1;j++){
    const lo=postLevels[j],hi=postLevels[j+1],a=point(end,lo,0),b=point(end,hi,0),A=[0,a[1],Math.max(a[2]+.04,stock[2]-.035)],B=[0,b[1],Math.max(b[2]+.04,stock[2]-.035)];
    for(const side of [-1,1])quad([side*.045,a[1],a[2]],[side*.045,A[1],A[2]],[side*.045,B[1],B[2]],[side*.045,b[1],b[2]],1);
    quad([-.045,A[1],A[2]],[.045,A[1],A[2]],[.045,B[1],B[2]],[-.045,B[1],B[2]],1);
    if(j===0)quad([-.045,a[1],a[2]],[-.045,A[1],A[2]],[.045,A[1],A[2]],[.045,a[1],a[2]],1);
    if(j===postLevels.length-2)quad([-.045,b[1],b[2]],[.045,b[1],b[2]],[.045,B[1],B[2]],[-.045,B[1],B[2]],1);
  }
  // Carved helm port hood & wrought-iron gudgeon straps anchoring the rudder to the sternpost and transom.
  const helmHoodY=design.steering.handle[1];
  box([-.11,helmHoodY-.08,end-.02],[.11,helmHoodY+.09,stock[2]+.06],16);
  for(const strapY of [profile.levels[0]-design.keel.depth+.18,(profile.levels[0]-design.keel.depth+.38)*.5,.32,helmHoodY-.18]){
    box([-.16,strapY-.016,end-.015],[.16,strapY+.016,stock[2]-.01],3);
  }
  group('hull.sternpost','hull',postStart);
  const rudderStart=out.length,rudderBottom=profile.levels[0]-design.keel.depth,rudderTop=design.steering.handle[1],blade=[[rudderBottom,stock[2]], [rudderBottom+.07,stock[2]+.57],[.12,stock[2]+.54],[.38,stock[2]]];
  box([-.035,rudderBottom,stock[2]-.035],[.035,rudderTop,stock[2]+.055],14);
  for(const side of [-1,1])quad(...blade.map(([y,z])=>[side*.035,y,z]),14);
  for(let i=0;i<blade.length;i++){const a=blade[i],b=blade[(i+1)%blade.length];quad([-.035,...a],[.035,...a],[.035,...b],[-.035,...b],14);}
  // Pintle/gudgeon straps across rudder cheeks (material 14 so they turn with the rudder on CPU & GPU).
  for(const strapY of [rudderBottom+.18,(rudderBottom+.38)*.5,.32]){
    box([-.040,strapY-.016,stock[2]-.040],[.040,strapY+.016,stock[2]+.28],14);
  }
  group('helm.rudder','helm.rudder',rudderStart,{type:'rudder'});
  const tillerStart=out.length,handle=design.steering.handle;
  tube([0,handle[1],stock[2]],handle,.032,7,.022,8);
  tube(add(handle,[-.10,0,0]),add(handle,[.10,0,0]),.021,7,.021,6);
  group('helm.tiller','helm.tiller',tillerStart,{type:'tiller'});
  for(const side of [-1,1]){
    const start=out.length,cat=context.anchorCathead(side);
    tube(cat.root,cat.tip,.058,17,.05,8);
    // A knee carries the timber down onto the planking below the rail.
    const kneeZ=(cat.root[2]+cat.tip[2])*.5,kneeBase=cat.root[1]-.26-hullLoftSheer(profile,kneeZ);
    tube(onSide(kneeZ,kneeBase,side),add(cat.root,mul(sub(cat.tip,cat.root),.62)),.034,17,.04,6);
    // The working anchor to port belongs to the shared anchor renderer. The spare
    // to starboard is built in, as on the Niña, so that timber does not stand empty.
    if(side>0){
      const scale=design.equipment.anchorScale,eye=[cat.fairlead[0],cat.fairlead[1]-.65*scale/sy,cat.fairlead[2]];
      const corner=(i,k)=>add(eye,[ANCHOR_IRON[i+k*6]*scale/sx,ANCHOR_IRON[i+k*6+1]*scale/sy,ANCHOR_IRON[i+k*6+2]*scale/sz]);
      const facing=(i,k)=>unit([ANCHOR_IRON[i+k*6+3]*sx,ANCHOR_IRON[i+k*6+4]*sy,ANCHOR_IRON[i+k*6+5]*sz]);
      for(let i=0;i<ANCHOR_IRON.length;i+=18)tri(corner(i,0),corner(i,1),corner(i,2),3,[facing(i,0),facing(i,1),facing(i,2)]);
      tube(cat.fairlead,eye,.012,2,.012,5,undefined,true);
    }
    group('anchor.'+(side<0?'port':'starboard'),'anchor.'+(side<0?'port':'starboard')+'.root',start);
  }
  // The bowsprit heel stands on bitts on the forecastle deck, and the spar is
  // lashed down over the stem head with a gammoning, as on the Niña (omitted on bowspritless dhows and junks).
  const sprit=design.bowsprit;
  if(sprit){
    const bowStart=out.length,spritAxis=sub(sprit.b,sprit.a),spritAt=t=>add(sprit.a,mul(spritAxis,t));
    tube(sprit.a,sprit.b,sprit.radius,10,sprit.radius*.5,16);
    const bittZ=sprit.a[2]+.02,bittDeck=additionalDeck(modelId,bittZ);
    for(const x of [-.13,.13])tube([x,bittDeck,bittZ],[x,sprit.a[1]+.05,bittZ],.042,17,.036,8);
    tube([-.20,sprit.a[1]-.075,bittZ],[.20,sprit.a[1]-.075,bittZ],.04,17,.04,8);
    const gammon=additionalMeshFrame(spritAxis),gammonT=(begin-sprit.a[2])/spritAxis[2];
    for(let turn=0;turn<7;turn++){
      const t=gammonT+(turn-2)*.012,centre=spritAt(t),r=sprit.radius*(1-.5*t)+.006;
      const around=q=>add(centre,add(mul(gammon.across,r*Math.cos(q*Math.PI/7)),mul(gammon.up,r*Math.sin(q*Math.PI/7))));
      for(let j=0;j<14;j++)tube(around(j),around(j+1),.012,2,.012,4,undefined,true);
    }
    const hawserC=[-.68,bittDeck+.015,bittZ+.38];
    for(let turn=0;turn<4;turn++)ring([hawserC[0],hawserC[1]+turn*.016,hawserC[2]],.10+turn*.026,.011,2,'y',18);
    group('bow.bowsprit','hull',bowStart);
  }else{
    const bowStart=out.length,bittZ=-4.55,bittDeck=additionalDeck(modelId,bittZ);
    for(const x of [-.15,.15])tube([x,bittDeck,bittZ],[x,bittDeck+.36,bittZ],.042,17,.036,8);
    tube([-.24,bittDeck+.26,bittZ],[.24,bittDeck+.26,bittZ],.038,17,.038,8);
    const hawserC=[-.58,bittDeck+.015,bittZ+.42];
    for(let turn=0;turn<4;turn++)ring([hawserC[0],hawserC[1]+turn*.016,hawserC[2]],.10+turn*.026,.011,2,'y',18);
    if(design.family==='dhow'){
      // Sweeping carved teak dhow stemhead ornament & sheer rail finials rising proud of the long raked stem.
      const stTop=hullLoftStem(profile,profile.stemTop+.012);
      tube(stTop,[0,stTop[1]+.62,stTop[2]-.72],.075,17,.048,8);
      box([-.085,stTop[1]+.52,stTop[2]-.86],[.085,stTop[1]+.76,stTop[2]-.60],16);
    }else if(design.family==='junk'){
      // Heavy bluff-bow crossbeam & side cheek bulwark knees of a Ming Fu-Chuan / Nanyang jong.
      const bowY=additionalDeck(modelId,begin)+design.barrier,bowW=additionalHullWidth(modelId,begin,bowY)+.08;
      box([-bowW,bowY-.10,begin-.10],[bowW,bowY+.08,begin+.08],17);
      for(const sgn of [-1,1])box([sgn*bowW-.05,bowY-.28,begin-.08],[sgn*bowW+.05,bowY+.22,begin+.22],16);
    }
    group('bow.structure','hull',bowStart);
  }
  if(design.family==='dhow'){
    // Carved baghlah overhanging stern quarter galleries & elevated poop rail balusters.
    const qStart=out.length,pY=additionalDeck(modelId,5.35);
    for(const sgn of [-1,1]){
      const qw=additionalHullWidth(modelId,5.35,pY);
      box([sgn*(qw-.02),pY-.45,4.75],[sgn*(qw+.18),pY+.08,5.88],17);
      tube([sgn*(qw+.10),pY+.08,4.78],[sgn*(qw+.10),pY+.42,5.84],.032,16,.028,6);
    }
    group('stern.galleries','hull',qStart);
  }else if(design.family==='xebec'){
    // Mediterranean xebec quarterdeck slatted pergola canopy (material 15 so it never brails) & stowed waist sweeps.
    const xStart=out.length,qY=additionalDeck(modelId,4.95)+design.barrier,qw=additionalDeckWidth(modelId,4.95)-.08;
    for(const sgn of [-1,1]){
      tube([sgn*qw,qY-.05,4.15],[sgn*qw,qY+.76,4.15],.028,16,.024,6);
      tube([sgn*qw,qY-.05,5.72],[sgn*qw,qY+.78,5.72],.028,16,.024,6);
      tube([sgn*qw,qY+.75,4.12],[sgn*qw,qY+.77,5.75],.024,16,.024,6);
    }
    quad([-qw,qY+.76,4.14],[qw,qY+.76,4.14],[qw,qY+.78,5.73],[-qw,qY+.78,5.73],15);
    quad([-qw,qY+.78,5.73],[qw,qY+.78,5.73],[qw,qY+.76,4.14],[-qw,qY+.76,4.14],15);
    group('stern.canopy','hull',xStart);
    const swStart=out.length;
    for(const sgn of [-1,1])for(let k=0;k<6;k++){
      const zP=-2.25+k*.78,yP=additionalDeck(modelId,zP)+design.barrier-.05,wP=additionalHullWidth(modelId,zP,yP);
      tube([sgn*(wP-.02),yP+.04,zP-.12],[sgn*(wP+.22),yP-.04,zP+1.15],.022,16,.018,5);
    }
    group('rowing.sweeps','hull',swStart);
  }else if(design.family==='junk'){
    // Stepped Chinese stern gallery turret cabin & raised pagoda-eave overhang over the poop.
    const jStart=out.length,pY=additionalDeck(modelId,5.15),pw=additionalDeckWidth(modelId,5.15)-.05;
    box([-pw*.86,pY,4.55],[pw*.86,pY+.76,5.88],1);
    box([-pw*.98,pY+.74,4.42],[pw*.98,pY+.88,6.04],17);
    for(let wi=-2;wi<=2;wi++){
      const wx=wi*(pw*.34);
      box([wx-.11,pY+.22,5.87],[wx+.11,pY+.58,5.93],11);
    }
    group('stern.galleries','hull',jStart);
  }
  const coamingStart=out.length,hatchFloor=additionalDeck(modelId,design.hatch.centre[2]),coamingTop=design.hatch.centre[1]+.015;
  for(const x of [hatchLeft,hatchRight]){
    box([x-.025,hatchFloor-.25,hatchFore-.025],[x+.025,coamingTop,hatchAft+.025],1);
  }
  for(const z of [hatchFore,hatchAft])box([hatchLeft-.025,hatchFloor-.25,z-.025],[hatchRight+.025,coamingTop,z+.025],1);
  // Recessed oak grating lattice inside the open hatch coaming, looking directly down into the framed hold.
  for(let gx=hatchLeft+.07;gx<hatchRight-.05;gx+=.11)box([gx-.014,coamingTop-.036,hatchFore+.02],[gx+.014,coamingTop-.014,hatchAft-.02],1);
  for(let gz=hatchFore+.07;gz<hatchAft-.05;gz+=.12)box([hatchLeft+.02,coamingTop-.024,gz-.013],[hatchRight-.02,coamingTop-.008,gz+.013],6);
  group('hatch.coaming','hatch.main',coamingStart);
  const hatchStart=out.length,h=design.hatch,hinge=[h.centre[0],h.centre[1],h.centre[2]-h.size[2]/2];
  box([h.centre[0]-h.size[0]/2,h.centre[1],hinge[2]],[h.centre[0]+h.size[0]/2,h.centre[1]+h.size[1],hinge[2]+h.size[2]],18);
  // Carved border battens, cross-cleats and hinges/lifting rings on hatch leaf (material 18 so the leaf pivots whole).
  for(const z of [hinge[2]+.10,hinge[2]+h.size[2]-.10]){
    box([h.centre[0]-h.size[0]/2,h.centre[1]+h.size[1],z-.025],[h.centre[0]+h.size[0]/2,h.centre[1]+h.size[1]+.022,z+.025],18);
  }
  for(const x of [h.centre[0]-h.size[0]*.34,h.centre[0]+h.size[0]*.34]){
    box([x-.018,h.centre[1]+h.size[1]-.002,hinge[2]+.02],[x+.018,h.centre[1]+h.size[1]+.016,hinge[2]+.30],18);
    ring([x,h.centre[1]+h.size[1]+.016,hinge[2]+h.size[2]-.14],.032,.006,18,'y',10);
  }
  group('hatch.main','hatch.main',hatchStart,{type:'hatch',pivot:hinge});
  // Working deck furniture clear of crew lanes: windlass, main capstan, fife rail, bilge pump & helmsman's binnacle.
  const fitStart=out.length;
  const wZ=modelId==='santa-maria'?-3.35:hatchFore-.34,wY=additionalDeck(modelId,wZ),wHalf=modelId==='santa-maria'?.40:.46;
  for(const wx of [-wHalf,wHalf])box([wx-.04,wY,wZ-.045],[wx+.04,wY+.30,wZ+.045],17);
  tube([-wHalf-.04,wY+.21,wZ],[wHalf+.04,wY+.21,wZ],.085,1,.085,12);
  for(const rx of [-.24,0,.24])ring([rx,wY+.21,wZ],.090,.012,3,'z',12);
  const cZ=modelId==='santa-maria'?2.95:1.38,cY=additionalDeck(modelId,cZ);
  tube([0,cY,cZ],[0,cY+.44,cZ],.15,1,.12,12);
  tube([0,cY+.42,cZ],[0,cY+.54,cZ],.17,17,.17,12);
  ring([0,cY+.48,cZ],.176,.012,3,'y',14);
  for(let k=0;k<4;k++){const a=k*Math.PI/2+.4;tube([0,cY+.48,cZ],[.24*Math.cos(a),cY+.48,cZ+.24*Math.sin(a)],.016,17,.014,6);}
  // Mainmast fife belaying rail & wooden bilge pump beside the mainmast partner.
  const mZ=design.masts[1].z,mY=additionalDeck(modelId,mZ);
  for(const sx of [-.24,.24])tube([sx,mY,mZ-.24],[sx,mY+.32,mZ-.24],.020,17,.018,6);
  tube([-.27,mY+.30,mZ-.24],[.27,mY+.30,mZ-.24],.022,17,.022,6);
  for(let px=-.18;px<=.181;px+=.09)tube([px,mY+.26,mZ-.24],[px,mY+.38,mZ-.24],.008,1,.006,5);
  tube([.22,mY,mZ+.18],[.22,mY+.38,mZ+.18],.045,1,.040,8);
  tube([.22,mY+.34,mZ+.18],[.34,mY+.28,mZ+.18],.014,3,.012,6);
  const binZ=modelId==='santa-maria'?3.55:4.35,binY=additionalDeck(modelId,binZ);
  box([-.18,binY,binZ-.12],[.18,binY+.48,binZ+.12],1);
  box([-.20,binY+.48,binZ-.14],[.20,binY+.52,binZ+.14],17);
  tube([-.08,binY+.52,binZ],[ -.08,binY+.62,binZ],.042,25,.028,8);
  tube([.08,binY+.52,binZ],[.08,binY+.62,binZ],.042,25,.028,8);
  group('deck.fittings','hull',fitStart);
  // Stowed ship's boat (chalupa / batel) on carved oak waist chocks aft of the mainmast on Santa María / Trade Carracks.
  if(modelId==='santa-maria'){
    const boatStart=out.length,bz0=.35,bz1=1.82,bLen=bz1-bz0,bHalf=.36;
    const deckMid=additionalDeck(modelId,(bz0+bz1)*.5);
    const chockTop=deckMid+.12,gunY=chockTop+.22;
    // Two oak cradle chocks seated directly onto the main deck planks.
    for(const cz of [bz0+bLen*.24,bz0+bLen*.76]){
      const cy=additionalDeck(modelId,cz);
      box([-bHalf*.85,cy-.01,cz-.05],[bHalf*.85,chockTop+.05,cz+.05],1);
    }
    // Clinker boat hull shell, keel timber, beveled gunwale rails, thwarts & stowed oars.
    const nU=14,nV=6;
    const bPt=(t,k)=>{
      const z=bz0+bLen*t,w=bHalf*Math.sin(Math.PI*t)**.58,th=k/nV*Math.PI;
      return [Math.cos(th)*w,gunY-Math.sin(th)*.22,z];
    };
    for(let i=0;i<nU;i++)for(let j=0;j<nV;j++){
      quad(bPt(i/nU,j),bPt((i+1)/nU,j),bPt((i+1)/nU,j+1),bPt(i/nU,j+1),1);
    }
    for(const sgn of [-1,1])for(let i=0;i<nU;i++){
      const gPt=t=>[sgn*bHalf*Math.sin(Math.PI*t)**.58,gunY,bz0+bLen*t];
      tube(gPt(i/nU),gPt((i+1)/nU),.016,17,.016,6,undefined,true);
    }
    for(const ft of [.28,.50,.72]){
      const z=bz0+bLen*ft,w=bHalf*Math.sin(Math.PI*ft)**.58-.02;
      box([-w,gunY-.07,z-.05],[w,gunY-.045,z+.05],0);
    }
    for(const ox of [-.10,.10])tube([ox,gunY-.03,bz0+.20],[ox,gunY-.03,bz1-.20],.012,17,.010,6);
    group('boat.chalupa','deck.main',boatStart);
  }
  // Ming Fu-Chuan stern gallery cornice, carved rail brackets & bow oculus bosses on East Asian junks.
  if(modelId==='asian-junk'){
    const junkStart=out.length;
    const poopY=additionalDeck(modelId,5.88);
    const sternW=additionalHullWidth(modelId,5.88,poopY)+.04;
    // Projecting Ming stern transom eaves & sculpted gallery posts above the high poop deck
    box([-sternW-.10,poopY+.38,5.84],[sternW+.10,poopY+.48,6.18],17);
    box([-sternW-.06,poopY+.48,5.90],[sternW+.06,poopY+.56,6.14],16);
    for(const gx of [-sternW*.82,-sternW*.42,0,sternW*.42,sternW*.82]){
      tube([gx,poopY,5.96],[gx,poopY+.42,5.96],.024,17,.022,6);
    }
    // Twin carved raised bow oculus ("dragon eyes") mounted on the bluff forward bow cheeks
    const eyeZ=-4.95,eyeY=additionalDeck(modelId,eyeZ)+.06;
    for(const side of [-1,1]){
      const ex=side*(additionalHullWidth(modelId,eyeZ,eyeY)+.012);
      tube([ex-side*.01,eyeY,eyeZ],[ex+side*.032,eyeY,eyeZ],.13,17,.12,12);
      tube([ex+side*.012,eyeY,eyeZ],[ex+side*.044,eyeY,eyeZ],.065,16,.060,10);
    }
    group('hull.junk-trim','hull',junkStart);
  }
  for(const gun of gunSlots){
    const start=out.length,[x,y,z]=gun.centre,side=gun.sideSign;
    // Heavy oak swivel timberhead post bolted to the deck & rail sill, carrying the forged iron swivel yoke.
    box([x-.045,gun.floorDesign,z-.048],[x+.045,y-.065,z+.048],17);
    tube([x,y-.075,z],[x,y-.025,z],.024,3,.024,8);
    tube([x,y-.015,z-.062],[x,y-.015,z+.062],.018,3,.018,6);
    const recoilStart=out.length,breech=gun.breechDesign,muzzle=gun.muzzleDesign,axis=unit(gun.directionDesign),across=unit([-axis[1],axis[0],0]),inside=add(muzzle,mul(axis,-.08));
    tube(breech,muzzle,.033,3,gun.barrelRadius,10,undefined,true);
    // Cascabel, breech/chase reinforcing astragal bands and muzzle swell like Niña's falconets.
    tube(add(breech,mul(axis,-.045)),breech,.014,3,.024,8);
    for(const t of [.12,.45,.92]){
      const ringA=add(breech,mul(sub(muzzle,breech),t)),ringB=add(breech,mul(sub(muzzle,breech),t+.032));
      const rr=.036*(1-t*.22)+(t>.85?.008:0);
      tube(ringA,ringB,rr,3,rr,10);
    }
    const edge=(p,r,j)=>add(p,add(mul(across,r*Math.cos(j*Math.PI/5)),[0,0,r*Math.sin(j*Math.PI/5)]));
    for(let j=0;j<10;j++){
      quad(edge(muzzle,gun.barrelRadius,j),edge(muzzle,.018,j),edge(muzzle,.018,j+1),edge(muzzle,gun.barrelRadius,j+1),3);
      quad(edge(muzzle,.018,j),edge(inside,.018,j),edge(inside,.018,j+1),edge(muzzle,.018,j+1),4);
      tri(inside,edge(inside,.018,j+1),edge(inside,.018,j),4);tri(breech,edge(breech,.033,j),edge(breech,.033,j+1),3);
    }
    tube(add(breech,[-side*.03,0,0]),add(breech,[-side*.16,-.025,0]),.012,1,.010,6);
    group('gunnery.recoil.'+gun.id,'hull',recoilStart,{type:'gun-recoil',gunId:gun.id,axis:[...gun.directionDesign]});
    group('gun.'+gun.id,'hull',start);
  }
  for(const [index,m] of context.masts.entries()){
    const start=out.length;tube(m.foot,m.head,m.radius,10,m.radius*.4,16);
    for(let y=m.foot[1]+.45;y<m.head[1]*.84;y+=1.0){
      const rm=m.radius*(1-.6*(y-m.foot[1])/(m.head[1]-m.foot[1]))+.005;
      ring(context.mastPoint(index,y),rm,.009,3,'y',14);
      if(y<m.head[1]*.55)ring(context.mastPoint(index,y+.18),rm,.008,2,'y',10);
    }
    // Mast hound collar & oak trestletrees/crosstrees supporting shroud heads.
    const houndY=m.height*.72,hp=context.mastPoint(index,houndY),hr=m.radius*(1-.6*(houndY-m.foot[1])/(m.head[1]-m.foot[1]))+.012;
    ring(hp,hr,.018,3,'y',14);
    for(const tx of [-hr-.04,hr+.04])box([tx-.02,hp[1]-.04,hp[2]-.22],[tx+.02,hp[1]+.02,hp[2]+.22],17);
    for(const tz of [-.14,.14])tube([-hr-.26,hp[1]+.02,hp[2]+tz],[hr+.26,hp[1]+.02,hp[2]+tz],.018,17,.014,6);
    ring(context.mastPoint(index,m.height*.92),m.radius*.46,.016,3,'y',12);
    // Cesto da gávea (round fighting top) on Santa María's tall mainmast under topsail.
    if(modelId==='santa-maria'&&index===1){
      const rTop=.38,rimH=.28;
      for(let i=0;i<16;i++){
        const a=i*Math.PI/8,b=(i+1)*Math.PI/8,A=add(hp,[rTop*Math.cos(a),.02,rTop*Math.sin(a)]),B=add(hp,[rTop*Math.cos(b),.02,rTop*Math.sin(b)]);
        tri(add(hp,[0,.02,0]),A,B,0);
        tube(A,B,.022,17,.022,6,undefined,true);
        tube(add(A,[0,rimH,0]),add(B,[0,rimH,0]),.020,17,.020,6,undefined,true);
        tube(add(A,[0,rimH*.55,0]),add(B,[0,rimH*.55,0]),.012,1,.012,5,undefined,true);
        if(i%2===0)tube(A,add(A,[0,rimH,0]),.014,1,.014,5);
        if(i%4===0)tube(context.mastPoint(index,houndY-.38),A,.020,2,.016,5);
      }
      ring(add(hp,[0,rimH,0]),rTop+.012,.010,3,'y',16);
    }
    group('mast.'+m.id,'mast.'+m.id,start);
  }
  if(design.lookout){
    const start=out.length,p=context.mastPoint(design.lookout.mast,design.lookout.height),r=.34;
    for(let i=0;i<16;i++){
      const a=i*Math.PI/8,b=(i+1)*Math.PI/8,A=add(p,[r*Math.cos(a),0,r*Math.sin(a)]),B=add(p,[r*Math.cos(b),0,r*Math.sin(b)]);
      tri(p,A,B,0);tube(A,B,.020,1,.020,6,undefined,true);tube(add(A,[0,.30,0]),add(B,[0,.30,0]),.017,1,.017,6,undefined,true);
      if(i%2===0)tube(A,add(A,[0,.30,0]),.015,1,.015,6);
      if(i%4===0)tube(context.mastPoint(design.lookout.mast,design.lookout.height-.3),A,.028,1,.022,6);
    }
    group('lookout.fore','lookout.fore',start);
  }
  for(const s of context.surfaces){
    const start=out.length,n=s.kind==='square'?20:22,material=tag(s.corners.length===3?13:9,s.id);
    const emit=uv=>{
      const points=uv.map(p=>surfaceRestPoint(s,...p)),norm=unit(additionalMeshCross(sub(s.corners[1],s.corners[0]),sub(s.corners.at(-1),s.corners[0])));
      if(uv.length===3)tri(...points,material,points.map(()=>norm),uv);else quad(...points,material,points.map(()=>norm),uv);
    };
    if(s.corners.length===3){
      for(let i=0;i<n;i++)for(let j=0;j<n-i;j++){
        emit([[i/n,j/n],[(i+1)/n,j/n],[i/n,(j+1)/n]]);
        if(j<n-i-1)emit([[(i+1)/n,j/n],[(i+1)/n,(j+1)/n],[i/n,(j+1)/n]]);
      }
    }else for(let i=0;i<n;i++)for(let j=0;j<n;j++)emit([[i/n,j/n],[(i+1)/n,j/n],[(i+1)/n,(j+1)/n],[i/n,(j+1)/n]]);
    group('sail.'+s.name,'sail.'+s.name,start,{type:'surface-cloth',surface:s.id});
    const yardStart=out.length,a=s.corners[0],b=s.corners[1],axis=unit(sub(b,a)),A=add(a,mul(axis,-.12)),B=add(b,mul(axis,.12)),middle=mul(add(a,b),.5);
    if(s.battens>0){
      // Curved arched bamboo top yard following the junk lugsail's peaked head curve.
      const ySegs=12;
      const yPts=[A];
      for(let i=0;i<=ySegs;i++)yPts.push(surfaceRestPoint(s,i/ySegs,0));
      yPts.push(B);
      for(let i=0;i<yPts.length-1;i++){
        const t0=i/(yPts.length-1),t1=(i+1)/(yPts.length-1);
        const r0=.028+.028*Math.sin(Math.PI*t0),r1=.028+.028*Math.sin(Math.PI*t1);
        tube(yPts[i],yPts[i+1],r0,tag(10,s.id),r1,10,undefined,true);
      }
    }else{
      tube(A,middle,.03,tag(10,s.id),.058,12);tube(middle,B,.058,tag(10,s.id),.03,12);
    }
    group('yard.'+s.name,'yard.'+s.name,yardStart,{type:'surface-yard',surface:s.id});
    // Perimeter stitched bolt-ropes (kind 19) following Niña's sail edging.
    const edgeStart=out.length,edgeMat=tag(19,s.id);
    const emitEdge=(uvA,uvB)=>tube(surfaceRestPoint(s,...uvA),surfaceRestPoint(s,...uvB),.011,edgeMat,.011,6,[uvA,uvB],true);
    if(s.corners.length===3){
      for(let i=0;i<n;i++){
        emitEdge([i/n,0],[(i+1)/n,0]);
        emitEdge([0,i/n],[0,(i+1)/n]);
        emitEdge([(n-i)/n,i/n],[(n-i-1)/n,(i+1)/n]);
      }
    }else{
      for(let j=0;j<n;j++){emitEdge([0,j/n],[0,(j+1)/n]);emitEdge([1,j/n],[1,(j+1)/n]);}
      for(let i=0;i<n;i++){emitEdge([i/n,1],[(i+1)/n,1]);}
      // Authentic curved fanning bamboo battens & lower foot boom on East Asian Ming junk lugsails
      // (move, curve with aerodynamic belly, and brail in lockstep with cloth on GPU & CPU).
      if(s.battens>0){
        const bSegs=14;
        for(let b=1;b<=s.battens;b++){
          const bv=b/(s.battens+1);
          for(let i=0;i<bSegs;i++){
            const u0=i/bSegs,u1=(i+1)/bSegs;
            const r0=.020+.008*Math.sin(Math.PI*u0),r1=.020+.008*Math.sin(Math.PI*u1);
            tube(surfaceRestPoint(s,u0,bv),surfaceRestPoint(s,u1,bv),r0,edgeMat,r1,7,[[u0,bv],[u1,bv]],true);
          }
        }
        // Heavier bamboo foot boom along v = 1 swinging and furling with the sail.
        for(let i=0;i<bSegs;i++){
          const u0=i/bSegs,u1=(i+1)/bSegs;
          const r0=.028+.010*Math.sin(Math.PI*u0),r1=.028+.010*Math.sin(Math.PI*u1);
          tube(surfaceRestPoint(s,u0,1),surfaceRestPoint(s,u1,1),r0,edgeMat,r1,8,[[u0,1],[u1,1]],true);
        }
      }
    }
    group('sail.'+s.name+'.edge','sail.'+s.name,edgeStart,{type:'surface-bolt-rope',surface:s.id});
  }
  const standingStart=out.length;
  for(const line of context.lines.filter(l=>l.static))rope(line.a,line.b,line.r??.008,2,1,0);
  for(const st of context.lines.filter(l=>l.static&&l.kind==='stay')){
    tube([st.a[0]-.028,st.a[1],st.a[2]],[st.a[0]+.028,st.a[1],st.a[2]],.032,16,.032,8);
    tube([st.a[0],st.a[1]-.06,st.a[2]],[st.a[0],st.a[1]+.01,st.a[2]],.016,3,.014,5);
  }
  group('rig.standing','hull',standingStart);
  // Segmented hull-following oak shroud channels, support knees, chamfered deadeyes & hull-hugging wrought-iron chainplates.
  const chanStart=out.length;
  for(let mIdx=0;mIdx<context.masts.length;mIdx++)for(const side of [-1,1]){
    const shrouds=context.lines.filter(l=>l.static&&l.kind==='shroud'&&l.mast===mIdx&&l.side===side).sort((a,b)=>a.a[2]-b.a[2]);
    if(!shrouds.length)continue;
    const zMin=shrouds[0].a[2]-.08,zMax=shrouds.at(-1).a[2]+.08;
    const segs=4;
    for(let k=0;k<segs;k++){
      const za=zMin+(zMax-zMin)*k/segs,zb=zMin+(zMax-zMin)*(k+1)/segs;
      const ya=additionalDeck(modelId,za)+.02,yb=additionalDeck(modelId,zb)+.02;
      const inA=side*(additionalHullWidth(modelId,za,ya)-.025),outA=side*(additionalHullWidth(modelId,za,ya)+.048);
      const inB=side*(additionalHullWidth(modelId,zb,yb)-.025),outB=side*(additionalHullWidth(modelId,zb,yb)+.048);
      const t=.038;
      // Top, bottom & outer edge of each hull-conforming channel plank segment.
      quad([inA,ya,za],[outA,ya,za],[outB,yb,zb],[inB,yb,zb],17);
      quad([inA,ya-t,za],[inB,yb-t,zb],[outB,yb-t,zb],[outA,ya-t,za],17);
      quad([outA,ya-t,za],[outA,ya,za],[outB,yb,zb],[outB,yb-t,zb],17);
      if(k===0)quad([inA,ya-t,za],[outA,ya-t,za],[outA,ya,za],[inA,ya,za],17);
      if(k===segs-1)quad([inB,yb,zb],[outB,yb,zb],[outB,yb-t,zb],[inB,yb-t,zb],17);
    }
    for(const sh of shrouds){
      const f=sh.a,chY=additionalDeck(modelId,f[2])+.02;
      // Deadeye strapped to channel edge + triangular underside support knee + hull-hugging iron chainplate to main wale.
      tube([f[0]-side*.016,f[1],f[2]],[f[0]+side*.016,f[1],f[2]],.036,16,.036,8);
      const kneeY=chY-.16,kneeX=side*(additionalHullWidth(modelId,f[2],kneeY)-.01);
      tube([kneeX,kneeY,f[2]],[f[0]-side*.01,chY-.02,f[2]],.018,17,.014,5,undefined,true);
      const plateBotY=Math.max(profile.levels[2],chY-.42),plateBotX=side*(additionalHullWidth(modelId,f[2],plateBotY)+.008);
      tube([f[0],f[1]-.02,f[2]],[plateBotX,plateBotY,f[2]],.014,3,.011,5,undefined,true);
    }
  }
  group('rig.channels','hull',chanStart);
  const runningStart=out.length;
  const restContext={...withRigPoseContext(context,{}),time:0,wind:0};
  for(const [index,line] of context.lines.entries())if(!line.static){
    // Twelve straight tubes hold a line within half its width of the curve of its three wave modes in a fresh
    // breeze (a lazy sheet within 1 cm); five left a halyard 2 cm off it, turning 8 degrees at each joint.
    const segments=12;
    for(let j=0;j<segments;j++){
      const t=j/segments,T=(j+1)/segments;
      tube(surfaceRopePoint(line,t,restContext),surfaceRopePoint(line,T,restContext),line.r??.007,12,line.r??.007,4,[[100+index,t],[100+index,T]],true);
    }
  }
  group('rig.running','hull',runningStart,{type:'surface-running-rigging'});
  return new Float32Array(out);
}

// Build the compact animation map once for each indexed immutable asset. Only
// these vertices change: fixed hull and gun recoil buffers retain their bytes.
export function createAdditionalAssetPose(asset,options={}){
  // Optional descriptor injection reuses the exact pose algorithm for later
  // ships. Existing Pinta/Santa calls and construction output are unchanged.
  const id=asset.model?.id??asset.modelId,design=options.design??additionalDesign(id),context=options.context??additionalRigContext(id),source=asset.vertices;
  if(!(source instanceof Float32Array)||source.length%9)throw Error('Additional asset pose requires nine-float vertices');
  const surfaces=new Map(context.surfaces.map(s=>[s.id,s])),entries=[],cloth=new Map(),ropes=new Map();
  const restContext={...withRigPoseContext(context,{}),time:0,wind:0};
  const hatch=design.hatch,hinge=[hatch.centre[0],hatch.centre[1],hatch.centre[2]-hatch.size[2]/2];
  const clothBasis=(evalPt,u,v)=>{
    const e=.0005,du=additionalMeshSub(evalPt(u+e,v),evalPt(u-e,v)),dv=additionalMeshSub(evalPt(u,v+e),evalPt(u,v-e));
    const n=additionalMeshUnit(additionalMeshCross(du,dv)),t=additionalMeshUnit(du),b=additionalMeshUnit(additionalMeshCross(n,t));
    return {t,b,n};
  };
  for(let i=0;i<source.length;i+=9){
    const material=source[i+6],kind=Math.floor(material),surfaceId=Math.round((material-kind)*64),p=Array.from(source.subarray(i,i+3)),normal=Array.from(source.subarray(i+3,i+6));
    if((kind===9||kind===13||kind===19)&&surfaces.has(surfaceId)){
      const u=source[i+7],v=source[i+8],key=surfaceId+'/'+u+'/'+v;
      let sample=cloth.get(key);if(!sample){sample={surface:surfaces.get(surfaceId),u,v,indices:[]};cloth.set(key,sample);}
      if(kind===19){
        const sObj=sample.surface,r0=surfaceRestPoint(sObj,u,v);
        const rf=clothBasis((uu,vv)=>surfaceRestPoint(sObj,uu,vv),u,v),off=additionalMeshSub(p,r0);
        entries.push({kind,at:i,sample,ct:additionalMeshDot(off,rf.t),cb:additionalMeshDot(off,rf.b),cn:additionalMeshDot(off,rf.n),
          nt:additionalMeshDot(normal,rf.t),nb:additionalMeshDot(normal,rf.b),nn:additionalMeshDot(normal,rf.n)});
      }else{sample.indices.push(i);}
      continue;
    }
    if(kind===10&&surfaces.has(surfaceId)){entries.push({kind,at:i,surface:surfaces.get(surfaceId),p,normal});continue;}
    if(kind===12&&source[i+7]>=100){
      const lineIndex=Math.round(source[i+7]-100),line=context.lines[lineIndex],t=source[i+8];if(!line||line.static)throw Error('Invalid additional running-rig vertex');
      const key=lineIndex+'/'+t;let sample=ropes.get(key);
      if(!sample){
        const point=surfaceRopePoint(line,t,restContext),a=surfaceRopePoint(line,Math.max(0,t-.001),restContext),b=surfaceRopePoint(line,Math.min(1,t+.001),restContext),frame=additionalMeshFrame(additionalMeshSub(b,a));
        sample={line,lineIndex,t,point,across:frame.across,frame};ropes.set(key,sample);
      }
      const offset=additionalMeshSub(p,sample.point),frame=sample.frame;
      entries.push({kind,at:i,sample,c:additionalMeshDot(offset,frame.across),s:additionalMeshDot(offset,frame.up),
        nc:additionalMeshDot(normal,frame.across),ns:additionalMeshDot(normal,frame.up)});continue;
    }
    if(kind===7||kind===14||kind===18||(kind===8&&surfaceId===1&&design.steering.wheel))entries.push({kind,at:i,p,normal});
  }
  const samples=[...cloth.values()],ropeSamples=[...ropes.values()],poses=new Map(),yardTransforms=new Map(),runtime={...context,poses,state:null,time:0,wind:0};
  function write(target,at,p,n){for(let k=0;k<3;k++){target[at+k]=p[k];target[at+3+k]=n[k];}}
  return (boat,time,wind,target)=>{
    if(!(target instanceof Float32Array)||target.length!==source.length)throw Error('Additional posed vertex buffer has wrong shape');
    runtime.state=boat.sailState??{};runtime.time=time;runtime.wind=wind;
    runtime.ropeChain=resolveVesselRopeChain(boat);
    for(const s of context.surfaces){
      const pose=rigSurfacePose(s,runtime.state);poses.set(s.id,pose);
      const origin=surfaceYardPoint(s,[0,0,0],pose),axes=[[1,0,0],[0,1,0],[0,0,1]].map(axis=>additionalMeshSub(surfaceYardPoint(s,axis,pose),origin));
      yardTransforms.set(s.id,{origin,axes});
    }
    runtime._surfaceActiveSupports=withRigPoseContext(context,runtime.state,poses)._surfaceActiveSupports;
    for(const sample of samples){
      const {surface:s,u,v}=sample,pose=poses.get(s.id),e=.0005,p=surfaceClothPoint(s,u,v,pose,runtime,time,wind);
      const {t,b,n}=clothBasis((uu,vv)=>surfaceClothPoint(s,uu,vv,pose,runtime,time,wind),u,v);
      sample.p=p;sample.frame={t,b,n};
      for(const at of sample.indices)write(target,at,p,n);
    }
    for(const sample of ropeSamples){
      const {line,lineIndex,t}=sample;runtime.lineIndex=lineIndex;
      const a=surfaceRopePoint(line,Math.max(0,t-.001),runtime),b=surfaceRopePoint(line,Math.min(1,t+.001),runtime);
      sample.point=surfaceRopePoint(line,t,runtime);sample.frame=additionalMeshFrame(additionalMeshSub(b,a),sample.across);
    }
    const angle=(boat.rudder??0)*Math.PI/180,c=Math.cos(angle),s=Math.sin(angle),opening=(1-Math.max(0,Math.min(1,boat.hatchesClosed??0)))*Math.PI/2,hc=Math.cos(opening),hs=Math.sin(opening);
    const steeringPose=options.steeringPose?.(boat);
    for(const entry of entries){
      const {kind,at,p,normal:n}=entry;
      if(kind===19){
        const q=entry.sample.p,fr=entry.sample.frame;
        write(target,at,additionalMeshAdd(q,additionalMeshAdd(additionalMeshMul(fr.t,entry.ct),additionalMeshAdd(additionalMeshMul(fr.b,entry.cb),additionalMeshMul(fr.n,entry.cn)))),
          additionalMeshUnit(additionalMeshAdd(additionalMeshMul(fr.t,entry.nt),additionalMeshAdd(additionalMeshMul(fr.b,entry.nb),additionalMeshMul(fr.n,entry.nn)))));
      }else if(kind===10){
        const {origin,axes}=yardTransforms.get(entry.surface.id),transform=v=>[0,1,2].map(i=>axes[0][i]*v[0]+axes[1][i]*v[1]+axes[2][i]*v[2]);
        write(target,at,additionalMeshAdd(origin,transform(p)),additionalMeshUnit(transform(n)));
      }else if(kind===12){
        const q=entry.sample.point,frame=entry.sample.frame;
        write(target,at,additionalMeshAdd(q,additionalMeshAdd(additionalMeshMul(frame.across,entry.c),additionalMeshMul(frame.up,entry.s))),additionalMeshUnit(additionalMeshAdd(additionalMeshMul(frame.across,entry.nc),additionalMeshMul(frame.up,entry.ns))));
      }else if(kind===8){
        const wheel=design.steering.wheel,a=additionalMeshUnit(wheel.axis??[0,0,1]),turn=angle*(wheel.turnRatio??12),wc=Math.cos(turn),ws=Math.sin(turn);
        const rotate=v=>steeringPose?[0,1,2].map(i=>steeringPose.basis.reduce((sum,axis,j)=>sum+axis[i]*v[j],0)):additionalMeshAdd(additionalMeshAdd(additionalMeshMul(v,wc),additionalMeshMul(additionalMeshCross(a,v),ws)),additionalMeshMul(a,additionalMeshDot(a,v)*(1-wc)));
        write(target,at,additionalMeshAdd(wheel.centre,rotate(additionalMeshSub(p,wheel.centre))),additionalMeshUnit(rotate(n)));
      }else if(kind===18){
        const q=additionalMeshSub(p,hinge);write(target,at,[p[0],hinge[1]+hc*q[1]+hs*q[2],hinge[2]-hs*q[1]+hc*q[2]],[n[0],hc*n[1]+hs*n[2],-hs*n[1]+hc*n[2]]);
      }else{
        const pivot=design.steering.pivot,q=additionalMeshSub(p,pivot);
        write(target,at,[pivot[0]+c*q[0]+s*q[2],p[1],pivot[2]-s*q[0]+c*q[2]],[c*n[0]+s*n[2],n[1],-s*n[0]+c*n[2]]);
      }
    }
    return true;
  };
}
