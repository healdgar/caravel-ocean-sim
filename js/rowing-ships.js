// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import {createMeshWriter,shipOakGrain} from './mesh-writer.js';
import {rowingDesign,rowingDeck,rowingHullWidth,rowingHullDeck,rowingRigContext,rowingBenchDescriptors} from './models/rowing.js';
import {hullLoftPoint,hullLoftBottom,hullLoftSheer} from './hull-loft.js';
import {rowingStationPose,rowingSteeringPose} from './rowing.js';
import {rowingAnchorFitting,rowingSurfaceSpar,proceduralRigContext} from './additional-rig.js';
import {surfaceRestPoint,rigSurfacePose,surfaceClothPoint,surfaceYardPoint,surfaceRopePoint} from './rig-surface.js';
import {resolveVesselRopeChain} from './rope-wave.js';

const rowingMeshAdd=(a,b)=>a.map((v,i)=>v+b[i]),rowingMeshSub=(a,b)=>a.map((v,i)=>v-b[i]),rowingMeshMul=(a,s)=>a.map(v=>v*s);
const rowingMeshDot=(a,b)=>a.reduce((sum,v,i)=>sum+v*b[i],0);
const rowingMeshCross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const rowingMeshUnit=p=>{const n=Math.hypot(...p);return n>1e-12?rowingMeshMul(p,1/n):[0,1,0];};
function rowingMeshBasis(axis,preferred){
  const direction=rowingMeshUnit(axis),across=preferred?rowingMeshUnit(rowingMeshSub(preferred,rowingMeshMul(direction,rowingMeshDot(preferred,direction)))):
    rowingMeshUnit(rowingMeshCross(direction,Math.abs(direction[1])<.9?[0,1,0]:[1,0,0]));
  return {across,up:rowingMeshCross(direction,across)};
}
function rowingMeshRestBoat(d){return {modelId:d.id,...d.runtime,rowingState:{phase:0,rate:0,effortPort:0,effortStarboard:0},rudder:0};}

export function createRowingShipMesh(modelId,{groups,parts}={}){
  const d=rowingDesign(modelId),p=d.profile,context=proceduralRigContext(modelId),rest=rowingMeshRestBoat(d),sx=d.runtime.beam/d.frame.beam,sy=d.frame.verticalScale,sz=d.runtime.length/d.frame.length;
  const {out,quad,tri,box,tube,rope,group,tag,unit}=createMeshWriter({groups,parts,grain:shipOakGrain(sy,sz,sx)});
  const physicalGeometry=build=>{
    const writer=createMeshWriter({grain:shipOakGrain()});build(writer);
    for(let i=0;i<writer.out.length;i+=9){
      const normal=unit([writer.out[i+3]*sx,writer.out[i+4]*sy,writer.out[i+5]*sz]);
      out.push(writer.out[i]/sx,writer.out[i+1]/sy,writer.out[i+2]/sz,...normal,writer.out[i+6],writer.out[i+7],writer.out[i+8]);
    }
  };
  const ports=d.stations.filter(s=>s.oarlock==='hull-port'),portRY=.055/sy,portRZ=.055/sz,portY=p.deck-.12/sy;
  // A rail that sweeps up needs closer stations near the ends to stay fair.
  const endStations=p.railRise?Array.from({length:8},(_,i)=>4.59375+.1875*i).flatMap(z=>[-z,z]):[];
  const zs=[...new Set([...p.stations,...Array.from({length:65},(_,i)=>-6+12*i/64),...endStations,...d.stations.map(s=>s.z),...ports.flatMap(s=>[s.z-portRZ,s.z+portRZ])])].sort((a,b)=>a-b);
  const levels=[...new Set([...Array.from({length:25},(_,i)=>p.levels[0]+(p.deck-p.levels[0])*i/24),...(ports.length?[portY-portRY,portY+portRY]:[])])].sort((a,b)=>a-b);
  const fractions=levels.map(y=>(y-p.levels[0])/(p.deck-p.levels[0]));
  const outer=(z,y,side)=>hullLoftPoint(p,z,y,side),inner=(z,t,side)=>{
    const y=p.levels[0]+d.shellThickness+(p.deck-p.levels[0]-d.shellThickness)*t,q=hullLoftPoint(p,z,y,side);
    q[0]=side*Math.max(0,Math.abs(q[0])-d.shellThicknessMetres/sx);return q;
  };
  const inPort=(z,y,side)=>ports.some(s=>s.side===side&&Math.abs(z-s.z)<portRZ-1e-8&&Math.abs(y-portY)<portRY-1e-8);
  const normals=(q,side,inside=false)=>{
    const e=.0001,dy=(rowingHullWidth(modelId,q[2],q[1]+e)-rowingHullWidth(modelId,q[2],q[1]-e))/(2*e),dz=(rowingHullWidth(modelId,q[2]+e,q[1])-rowingHullWidth(modelId,q[2]-e,q[1]))/(2*e);
    return unit([side*(inside?-1:1),-dy*(inside?-1:1),-dz*(inside?-1:1)]);
  };
  const hullStart=out.length;
  for(const side of [-1,1])for(let i=0;i<zs.length-1;i++)for(let j=0;j<levels.length-1;j++){
    const z=zs[i],Z=zs[i+1],y=levels[j],Y=levels[j+1],q=[outer(z,y,side),outer(Z,y,side),outer(Z,Y,side),outer(z,Y,side)];
    if(inPort((z+Z)*.5,(y+Y)*.5,side))continue;
    quad(...q,15,q.map(v=>normals(v,side)),[[y/(18*.12),z*.6],[y/(18*.12),Z*.6],[Y/(18*.12),Z*.6],[Y/(18*.12),z*.6]]);
  }
  group('hull.outer','hull',hullStart);
  const insideStart=out.length;
  for(const side of [-1,1])for(let i=0;i<zs.length-1;i++)for(let j=0;j<levels.length-1;j++){
    const z=zs[i],Z=zs[i+1],a=fractions[j],b=fractions[j+1],q=[inner(z,a,side),inner(z,b,side),inner(Z,b,side),inner(Z,a,side)];
    if(inPort((z+Z)*.5,(levels[j]+levels[j+1])*.5,side))continue;
    quad(...q,1,q.map(v=>normals(v,side,true)));
  }
  group('hull.inner','hull',insideStart);
  const closureStart=out.length;
  for(let i=0;i<zs.length-1;i++){
    const z=zs[i],Z=zs[i+1];
    quad(outer(z,levels[0],-1),outer(Z,levels[0],-1),outer(Z,levels[0],1),outer(z,levels[0],1),15);
    quad(inner(z,0,-1),inner(z,0,1),inner(Z,0,1),inner(Z,0,-1),1);
    for(const side of [-1,1])quad(outer(z,p.deck,side),outer(Z,p.deck,side),inner(Z,1,side),inner(z,1,side),1);
  }
  for(const z of [-6,6])for(const side of [-1,1])for(let j=0;j<levels.length-1;j++)quad(outer(z,levels[j],side),inner(z,fractions[j],side),inner(z,fractions[j+1],side),outer(z,levels[j+1],side),1);
  group('hull.closed-shell','hull',closureStart);
  for(const station of ports){
    const start=out.length,point=(angle,square,inside)=>{
      const a=Math.sin(angle),b=Math.cos(angle),factor=square?1/Math.max(Math.abs(a),Math.abs(b)):1;
      const y=portY+portRY*a*factor,z=station.z+portRZ*b*factor;
      return inside?inner(z,(y-p.levels[0])/(p.deck-p.levels[0]),station.side):outer(z,y,station.side);
    };
    for(let i=0;i<16;i++){
      const a=i*Math.PI/8,b=(i+1)*Math.PI/8;
      for(const inside of [false,true])quad(point(a,true,inside),point(b,true,inside),point(b,false,inside),point(a,false,inside),1);
      quad(point(a,false,false),point(b,false,false),point(b,false,true),point(a,false,true),1);
    }
    group('rowing.port.'+station.id,'hull',start);
  }
  if(d.keel){
    const start=out.length,k=d.keel,cuts=[k.bounds[0],...zs.filter(z=>z>k.bounds[0]&&z<k.bounds[1]),k.bounds[1]],point=(z,side,lo)=>[side*k.width/2,hullLoftBottom(p,z)-(lo?k.depth:0),z];
    for(let i=0;i<cuts.length-1;i++){
      const z=cuts[i],Z=cuts[i+1];for(const side of [-1,1])quad(point(z,side,false),point(z,side,true),point(Z,side,true),point(Z,side,false),1);
      for(const lo of [false,true])quad(point(z,-1,lo),point(Z,-1,lo),point(Z,1,lo),point(z,1,lo),1);
    }
    for(const z of [cuts[0],cuts.at(-1)])quad(point(z,-1,false),point(z,1,false),point(z,1,true),point(z,-1,true),1);
    group('hull.keel','hull',start);
  }
  if(d.construction==='clinker-oak'){
    const start=out.length;
    for(const side of [-1,1])for(let j=2;j<levels.length-1;j+=2)for(let i=0;i<zs.length-1;i++){
      const z=zs[i],Z=zs[i+1],base=levels[j],A=outer(z,base,side),B=outer(Z,base,side),a=outer(z,base+.010,side),b=outer(Z,base+.010,side);
      if(inPort((z+Z)*.5,base,side)||inPort((z+Z)*.5,base+.010,side))continue;
      a[0]+=side*.004/sx;b[0]+=side*.004/sx;quad(A,B,b,a,1);
    }
    group('hull.clinker-laps','hull',start);
  }
  const floorStart=out.length;
  for(let i=1;i<zs.length-2;i++){
    const z=zs[i],Z=zs[i+1],y=rowingDeck(modelId,z),Y=rowingDeck(modelId,Z),w=Math.max(0,rowingHullWidth(modelId,z,y)-d.shellThicknessMetres/sx),W=Math.max(0,rowingHullWidth(modelId,Z,Y)-d.shellThicknessMetres/sx);
    for(let j=0;j<18;j++){
      const a=-1+2*j/18,b=-1+2*(j+1)/18;quad([a*w,y,z],[a*W,Y,Z],[b*W,Y,Z],[b*w,y,z],0);
    }
  }
  group('deck.floorboards','deck.main',floorStart);
  const benchesStart=out.length;
  for(const bench of rowingBenchDescriptors(modelId)){
    box(bench.min,bench.max,1);
    for(const leg of bench.supports)tube(leg.a,leg.b,leg.radius,1,leg.radius,leg.sides);
  }
  group('rowing.benches','deck.main',benchesStart);
  const framesStart=out.length;
  for(let i=4;i<zs.length-4;i+=5){
    if(ports.some(s=>Math.abs(zs[i]-s.z)<portRZ+.04))continue;
    for(const side of [-1,1])for(let j=2;j<levels.length-2;j+=2)tube(inner(zs[i],fractions[j],side),inner(zs[i],fractions[Math.min(fractions.length-1,j+2)],side),.012,1,.012,5,undefined,true);
  }
  group('hull.frames','hull',framesStart);
  const railStart=out.length;
  for(const side of [-1,1])for(let i=0;i<zs.length-1;i++){
    tube(outer(zs[i],p.deck,side),outer(zs[i+1],p.deck,side),.020,15,.020,6,undefined,true);
    // Exterior sheer rub-strake wale giving open vessels the heavy planked lip of the Niña.
    const w0=outer(zs[i],p.deck-.05/sy,side),w1=outer(zs[i+1],p.deck-.05/sy,side);
    tube([w0[0]+side*.008/sx,w0[1],w0[2]],[w1[0]+side*.008/sx,w1[1],w1[2]],.013,15,.013,5,undefined,true);
  }
  group('hull.gunwales','hull',railStart);
  if(d.id==='oseberg'){
    const start=out.length;
    const smooth=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);},mix=(a,b,t)=>a+(b-a)*t;
    // Sweep an oval section along a path in the y-z plane. Path widths are metres.
    const sweep=path=>{
      const sides=8,ring=i=>{
        const a=path[Math.max(0,i-1)],b=path[Math.min(path.length-1,i+1)],T=unit([0,b.y-a.y,b.z-a.z]),{y,z,across,chord}=path[i],wx=across/sx,wc=chord/sy;
        return Array.from({length:sides},(_,k)=>{
          const u=Math.cos(k*2*Math.PI/sides),v=Math.sin(k*2*Math.PI/sides);
          return {p:[wx*u,y-T[2]*wc*v,z+T[1]*wc*v],n:unit([u/wx,-T[2]*v/wc,T[1]*v/wc])};
        });
      };
      for(let i=0;i<path.length-1;i++){
        const A=ring(i),B=ring(i+1);
        for(let k=0;k<sides;k++){const K=(k+1)%sides;quad(A[k].p,B[k].p,B[K].p,A[K].p,1,[A[k].n,B[k].n,B[K].n,A[K].n]);}
      }
      for(const [i,c]of [[0,path[0]],[path.length-1,path.at(-1)]].map(e=>[e[0],[0,e[1].y,e[1].z]])){
        const R=ring(i);for(let k=0;k<sides;k++)tri(c,R[k].p,R[(k+1)%sides].p,1);
      }
    };
    for(const sign of [-1,1]){
      const path=[],keel=d.keel.depth*.5,keelChord=keel*sy,keelAcross=d.keel.width*sx*.5;
      // Below the rail the timber follows the hull's own stem line, growing out of the keel.
      for(let i=0;i<=16;i++){
        const t=i/16,q=hullLoftPoint(p,sign*6,p.levels[0]+(p.deck-p.levels[0])*t,1),blend=smooth(t/.35);
        path.push({y:q[1]-keel*(1-blend),z:q[2],across:mix(keelAcross,.07,t),chord:mix(keelChord,.09,t)});
      }
      // Above the rail it carries on as one broad post and ends in an inward coil.
      const y0=rowingHullDeck(modelId,sign*6),z0=sign*6,curve=[[0,0],[.02,.36],[.30,.78],[.15,1.12]];
      for(let i=1;i<=20;i++){
        const t=i/20,m=1-t,w=[m*m*m,3*m*m*t,3*m*t*t,t*t*t],reach=w.reduce((sum,k,j)=>sum+k*curve[j][0],0),up=w.reduce((sum,k,j)=>sum+k*curve[j][1],0);
        path.push({y:y0+up,z:z0+sign*reach,across:mix(.07,.05,t),chord:t<.25?mix(.09,.135,smooth(t/.25)):mix(.135,.075,(t-.25)/.75)});
      }
      let heading=Math.atan2(curve[3][1]-curve[2][1],curve[3][0]-curve[2][0]),reach=curve[3][0],up=curve[3][1];
      for(let i=1;i<=32;i++){
        const t=i/32,radius=mix(.16,.035,t),step=.21;
        heading+=step;reach+=Math.cos(heading)*radius*step;up+=Math.sin(heading)*radius*step;
        path.push({y:y0+up,z:z0+sign*reach,across:mix(.05,.026,t),chord:mix(.075,.022,t)});
      }
      sweep(path);
    }
    group('hull.carved-stems','hull',start);
  }
  for(const station of d.stations){
    const start=out.length,pose=rowingStationPose(rest,station.id),material=16+station.index/64;
    if(station.oarlock==='tholepins'){
      const pivot=station.pivot;for(const sign of [-1,1])tube([pivot[0],pivot[1]-.18/sy,pivot[2]+sign*.055/sz],[pivot[0],pivot[1]+.085/sy,pivot[2]+sign*.055/sz],.012/sy,1,.012/sy,6);
    }
    const dynamicStart=out.length;
    physicalGeometry(({tube,quad})=>{
      tube(pose.shaftA,pose.shaftB,d.propulsion.shaftRadius,material,d.propulsion.shaftRadius*.72,8);
      const n=pose.bladeNormal,offset=rowingMeshMul(n,d.propulsion.bladeThickness*.5),front=pose.bladeCorners.map(q=>rowingMeshAdd(q,offset)),back=pose.bladeCorners.map(q=>rowingMeshSub(q,offset));
      quad(...front,material,front.map(()=>n));quad(...back.slice().reverse(),material,back.map(()=>rowingMeshMul(n,-1)));
      for(let i=0;i<4;i++)quad(front[i],front[(i+1)%4],back[(i+1)%4],back[i],material);
    });
    group('rowing.propulsor.'+station.id,'rowing.'+station.id,dynamicStart,{type:'rowing-blade',stationId:station.id});
    group('rowing.station.'+station.id,'rowing.'+station.id,start);
  }
  const steeringStart=out.length,steering=rowingSteeringPose(rest);
  physicalGeometry(({tube,quad})=>{
    if(d.steering.hangsFromPivot){
      // A tiller bar inboard, then the shaft hanging clear of the hull from the pivot.
      const pivot=d.steering.pivot.map((v,i)=>v*[sx,sy,sz][i]);
      tube(steering.shaftA,pivot,.022,17,.026,8);tube(pivot,steering.shaftB,.026,17,.018,8);
    }else tube(steering.shaftA,steering.shaftB,.026,17,.018,8);
    const n=steering.bladeNormal,offset=rowingMeshMul(n,d.propulsion.bladeThickness*.5),front=steering.bladeCorners.map(q=>rowingMeshAdd(q,offset)),back=steering.bladeCorners.map(q=>rowingMeshSub(q,offset));
    quad(...front,17,front.map(()=>n));quad(...back.slice().reverse(),17,back.map(()=>rowingMeshMul(n,-1)));
    for(let j=0;j<4;j++)quad(front[j],front[(j+1)%4],back[(j+1)%4],back[j],17);
  });
  group('helm.steering-oar','helm.rudder',steeringStart,{type:'steering-oar'});
  const cargoStart=out.length;
  for(const c of d.equipment.cargo){
    const y=rowingDeck(modelId,c.z),[w,h,L]=c.extent,base=p.railRise?Math.min(y,rowingDeck(modelId,c.z-L),rowingDeck(modelId,c.z+L)):y;
    box([-w,base,c.z-L],[w,y+h,c.z+L],1);
    // Slatted cargo hatch frame & wrought-iron binding straps.
    for(const zStrap of [c.z-L*.6,c.z+L*.6])box([-w-.008/sx,base,zStrap-.018/sz],[w+.008/sx,y+h+.008/sy,zStrap+.018/sz],3);
  }
  const bailerY=rowingDeck(modelId,2.8);box([.22,bailerY,2.7],[.35,bailerY+.09,2.9],1);
  // Twin fore-and-aft mooring bitts & coiled painter hawser on anchored European hulls (not dugout canoes).
  if(d.equipment.anchor)for(const bz of [-4.65,4.65]){
    const bDeck=rowingDeck(modelId,bz),bw=Math.min(.22,rowingHullWidth(modelId,bz,bDeck+p.deck*.4)*.55);
    if(bw>.08){
      for(const bx of [-bw,bw])tube([bx,bDeck,bz],[bx,bDeck+.24/sy,bz],.028/sx,1,.025/sx,8);
      tube([-bw*1.35,bDeck+.16/sy,bz],[bw*1.35,bDeck+.16/sy,bz],.024/sx,1,.024/sx,6);
      if(bz<0)for(let t=0;t<3;t++){
        const cr=(.07+t*.018)/sx,ry=bDeck+.016/sy+t*.012/sy;
        for(let k=0;k<12;k++){
          const a0=k*Math.PI/6,a1=(k+1)*Math.PI/6;
          tube([cr*Math.cos(a0),ry,bz+.25/sz+cr*Math.sin(a0)],[cr*Math.cos(a1),ry,bz+.25/sz+cr*Math.sin(a1)],.009/sx,2,.009/sx,4,undefined,true);
        }
      }
    }
  }
  group('deck.stores','deck.main',cargoStart);
  if(d.equipment.anchor)for(const side of [-1,1]){
    const start=out.length,a=rowingAnchorFitting(modelId,side);tube(a.root,a.tip,.035/sy,1,.028/sy,6);
    tube([a.tip[0],a.tip[1],a.tip[2]],[a.tip[0],a.tip[1]-.05/sy,a.tip[2]],.016/sx,3,.016/sx,6);
    group('anchor.'+(side<0?'port':'starboard'),'anchor.'+(side<0?'port':'starboard')+'.root',start);
  }
  for(const m of context.masts){
    const start=out.length;tube(m.foot,m.head,m.radius,10,.018,12);
    group('mast.'+m.id,'mast.'+m.id,start);
    // Centerline oak mast-partner block (kjerringa) on the floorboards, clear of seated rowers.
    const partnerStart=out.length,pw=m.radius*1.9;
    box([-pw,m.foot[1],m.foot[2]-pw],[pw,m.foot[1]+.12/sy,m.foot[2]+pw],1);
    group('hull.mast-partner.'+m.id,'hull',partnerStart);
    // Iron mast collars / hound bands in their own rigging group so mast.<id> stays pure spar timber.
    const bandStart=out.length;
    for(const yf of [.38,.72,.92]){
      const y=m.foot[1]+(m.head[1]-m.foot[1])*yf,mr=m.radius*(1-yf*.6)+.006/sx;
      for(let k=0;k<12;k++){
        const a0=k*Math.PI/6,a1=(k+1)*Math.PI/6,zOff=m.foot[2]+(m.head[2]-m.foot[2])*yf;
        tube([mr*Math.cos(a0),y,zOff+mr*Math.sin(a0)],[mr*Math.cos(a1),y,zOff+mr*Math.sin(a1)],.008/sx,3,.008/sx,4,undefined,true);
      }
    }
    group('rig.mast-bands.'+m.id,'mast.'+m.id,bandStart);
  }
  for(const s of context.surfaces){
    const start=out.length,n=20;
    for(let i=0;i<n;i++)for(let j=0;j<n;j++){
      const uv=[[i/n,j/n],[(i+1)/n,j/n],[(i+1)/n,(j+1)/n],[i/n,(j+1)/n]],q=uv.map(p=>surfaceRestPoint(s,...p));quad(...q,tag(9,s.id),null,uv);
    }
    group('sail.'+s.name,'sail.'+s.name,start,{type:'surface-cloth',surface:s.id});
    const yardStart=out.length,spar=rowingSurfaceSpar(s);tube(spar.a,spar.b,spar.radius,tag(10,s.id),spar.radiusEnd,10);
    group('yard.'+s.name,'yard.'+s.name,yardStart,{type:'surface-yard',surface:s.id});
    // Perimeter stitched bolt-ropes (tag 19) on square/lateen canvas matching Niña.
    const edgeStart=out.length,edgeMat=tag(19,s.id);
    const emitEdge=(uvA,uvB)=>tube(surfaceRestPoint(s,...uvA),surfaceRestPoint(s,...uvB),.009/sx,edgeMat,.009/sx,5,[uvA,uvB],true);
    for(let j=0;j<n;j++){emitEdge([0,j/n],[0,(j+1)/n]);emitEdge([1,j/n],[1,(j+1)/n]);}
    for(let i=0;i<n;i++){emitEdge([i/n,1],[(i+1)/n,1]);}
    group('sail.'+s.name+'.edge','sail.'+s.name,edgeStart,{type:'surface-bolt-rope',surface:s.id});
  }
  const rigStart=out.length;for(const line of context.supports)rope(line.a,line.b,line.r,2,1,0);group('rig.standing','hull',rigStart);
  const runtime={...context,state:{},poses:new Map(context.surfaces.map(s=>[s.id,rigSurfacePose(s,{})]))},runningStart=out.length;
  for(const [index,line] of context.lines.entries())for(let j=0;j<8;j++){
    const t=j/8,T=(j+1)/8;tube(surfaceRopePoint(line,t,runtime),surfaceRopePoint(line,T,runtime),line.r??.007,12,line.r??.007,4,[[100+index,t],[100+index,T]],true);
  }
  group('rig.running','hull',runningStart,{type:'surface-running-rigging'});
  return new Float32Array(out);
}

export function createRowingAssetPose(asset,options={}){
  const id=asset.model?.id??asset.modelId,d=rowingDesign(id),source=asset.vertices,restBoat=rowingMeshRestBoat(d),context=options.context??proceduralRigContext(id),surfaces=new Map(d.surfaces.map(s=>[s.id,s]));
  if(!(source instanceof Float32Array)||source.length%9)throw Error('Rowing pose requires nine-float asset vertices');
  const scale=[d.runtime.beam/d.frame.beam,d.frame.verticalScale,d.runtime.length/d.frame.length],physical=p=>p.map((v,i)=>v*scale[i]);
  const restPoses=d.stations.map(s=>rowingStationPose(restBoat,s.id));restPoses.push(rowingSteeringPose(restBoat));
  const restContext={...context,state:{},poses:new Map(d.surfaces.map(s=>[s.id,rigSurfacePose(s,{})]))},blades=[],yards=[],cloth=new Map(),bolts=[],ropes=new Map(),ropeVertices=[];
  const clothBasis=(evalPt,u,v)=>{
    const e=.0005,du=rowingMeshSub(evalPt(u+e,v),evalPt(u-e,v)),dv=rowingMeshSub(evalPt(u,v+e),evalPt(u,v-e));
    const n=rowingMeshUnit(rowingMeshCross(du,dv)),t=rowingMeshUnit(du),b=rowingMeshUnit(rowingMeshCross(n,t));
    return {t,b,n};
  };
  for(let at=0;at<source.length;at+=9){
    const kind=Math.floor(source[at+6]),code=Math.round((source[at+6]-kind)*64),position=Array.from(source.subarray(at,at+3)),normal=Array.from(source.subarray(at+3,at+6));
    if(kind===16||kind===17){
      const index=kind===17?d.stations.length:code,pose=restPoses[index];if(!pose)throw Error('Invalid rowing blade material tag');
      const q=rowingMeshSub(physical(position),pose.bladeCentre),N=rowingMeshUnit(normal.map((v,i)=>v/scale[i]));
      blades.push({at,index,p:[rowingMeshDot(q,pose.bladeAlong),rowingMeshDot(q,pose.bladeAcross),rowingMeshDot(q,pose.bladeNormal)],
        n:[rowingMeshDot(N,pose.bladeAlong),rowingMeshDot(N,pose.bladeAcross),rowingMeshDot(N,pose.bladeNormal)]});
    }else if((kind===9||kind===19)&&surfaces.has(code)){
      const u=source[at+7],v=source[at+8],key=code+'/'+u+'/'+v;let sample=cloth.get(key);
      if(!sample){sample={surface:surfaces.get(code),u,v,indices:[]};cloth.set(key,sample);}
      if(kind===19){
        const r0=surfaceRestPoint(sample.surface,u,v),rf=clothBasis((uu,vv)=>surfaceRestPoint(sample.surface,uu,vv),u,v),off=rowingMeshSub(position,r0);
        bolts.push({at,sample,ct:rowingMeshDot(off,rf.t),cb:rowingMeshDot(off,rf.b),cn:rowingMeshDot(off,rf.n),nt:rowingMeshDot(normal,rf.t),nb:rowingMeshDot(normal,rf.b),nn:rowingMeshDot(normal,rf.n)});
      }else sample.indices.push(at);
    }else if(kind===10&&surfaces.has(code))yards.push({at,surface:surfaces.get(code),position,normal});
    else if(kind===12&&source[at+7]>=100){
      const index=Math.round(source[at+7]-100),line=context.lines[index],t=source[at+8],key=index+'/'+t;if(!line)throw Error('Invalid rowing rig line');let sample=ropes.get(key);
      if(!sample){const point=surfaceRopePoint(line,t,restContext),a=surfaceRopePoint(line,Math.max(0,t-.001),restContext),b=surfaceRopePoint(line,Math.min(1,t+.001),restContext),basis=rowingMeshBasis(rowingMeshSub(b,a));sample={line,t,point,basis,across:basis.across};ropes.set(key,sample);}
      const q=rowingMeshSub(position,sample.point);ropeVertices.push({at,sample,p:[rowingMeshDot(q,sample.basis.across),rowingMeshDot(q,sample.basis.up)],n:[rowingMeshDot(normal,sample.basis.across),rowingMeshDot(normal,sample.basis.up)]});
    }
  }
  const samples=[...cloth.values()],ropeSamples=[...ropes.values()],poses=new Map(),runtime={...context,poses,state:null,time:0,wind:0};
  const write=(target,at,p,n)=>{for(let k=0;k<3;k++){target[at+k]=p[k];target[at+3+k]=n[k];}};
  return (boat,time,wind,target)=>{
    if(!(target instanceof Float32Array)||target.length!==source.length)throw Error('Rowing posed vertex buffer has wrong shape');
    const liveScale=[(boat.beam??d.runtime.beam)/d.frame.beam,d.frame.verticalScale,(boat.length??d.runtime.length)/d.frame.length];
    const live=d.stations.map(s=>rowingStationPose(boat,s.id,{time}));live.push(rowingSteeringPose(boat,{time}));
    for(const entry of blades){
      const p=live[entry.index],axes=[p.bladeAlong,p.bladeAcross,p.bladeNormal],point=rowingMeshAdd(p.bladeCentre,[0,1,2].map(i=>axes.reduce((sum,a,j)=>sum+a[i]*entry.p[j],0)));
      const normal=rowingMeshUnit([0,1,2].map(i=>axes.reduce((sum,a,j)=>sum+a[i]*entry.n[j],0)*liveScale[i]));
      write(target,entry.at,point.map((v,i)=>v/liveScale[i]),normal);
    }
    runtime.state=boat.sailState??{};runtime.time=time;runtime.wind=wind;runtime.ropeChain=resolveVesselRopeChain(boat);for(const s of d.surfaces)poses.set(s.id,rigSurfacePose(s,runtime.state));
    for(const sample of samples){
      const {surface:s,u,v}=sample,pose=poses.get(s.id),point=surfaceClothPoint(s,u,v,pose,runtime,time,wind),{t,b,n}=clothBasis((uu,vv)=>surfaceClothPoint(s,uu,vv,pose,runtime,time,wind),u,v);
      sample.point=point;sample.frame={t,b,n};
      for(const at of sample.indices)write(target,at,point,n);
    }
    for(const e of bolts){
      const q=e.sample.point,fr=e.sample.frame;
      write(target,e.at,rowingMeshAdd(q,rowingMeshAdd(rowingMeshMul(fr.t,e.ct),rowingMeshAdd(rowingMeshMul(fr.b,e.cb),rowingMeshMul(fr.n,e.cn)))),
        rowingMeshUnit(rowingMeshAdd(rowingMeshMul(fr.t,e.nt),rowingMeshAdd(rowingMeshMul(fr.b,e.nb),rowingMeshMul(fr.n,e.nn)))));
    }
    for(const entry of yards){const pose=poses.get(entry.surface.id),point=surfaceYardPoint(entry.surface,entry.position,pose),N=surfaceYardPoint(entry.surface,rowingMeshAdd(entry.position,entry.normal),pose);write(target,entry.at,point,rowingMeshUnit(rowingMeshSub(N,point)));}
    for(const sample of ropeSamples){const {line,t}=sample,a=surfaceRopePoint(line,Math.max(0,t-.001),runtime),b=surfaceRopePoint(line,Math.min(1,t+.001),runtime);sample.point=surfaceRopePoint(line,t,runtime);sample.basis=rowingMeshBasis(rowingMeshSub(b,a),sample.across);}
    for(const e of ropeVertices){const {point,basis}=e.sample;write(target,e.at,rowingMeshAdd(point,rowingMeshAdd(rowingMeshMul(basis.across,e.p[0]),rowingMeshMul(basis.up,e.p[1]))),rowingMeshUnit(rowingMeshAdd(rowingMeshMul(basis.across,e.n[0]),rowingMeshMul(basis.up,e.n[1]))));}
    return true;
  };
}
