// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Independent clipper/yacht construction. Published dimensions are retained in
// the design ledger; loft offsets, structures and working rope leads are authored.
import {createMeshWriter,OAK_ACROSS_PER_METRE,OAK_ALONG_PER_METRE,shipOakGrain} from './mesh-writer.js';
import {hullLoftPoint,hullLoftBottom,hullLoftSheer} from './hull-loft.js';
import {laterSailDesign,laterSailHullWidth,laterSailDeck,laterSailDeckWidth,laterSailKeelHalfWidth,laterSailStairFlights} from './models/later-sail.js';
import {laterSailRigContext,laterSailSteeringPose} from './additional-rig.js';
import {surfaceRestPoint,rigSurfacePose,surfaceRopePoint,withRigPoseContext} from './rig-surface.js';
import {createAdditionalAssetPose} from './additional-ships.js';
import {ANCHOR_IRON} from './anchor-iron.js';

const laterMeshAdd=(a,b)=>a.map((v,i)=>v+b[i]);
const laterMeshSub=(a,b)=>a.map((v,i)=>v-b[i]);
const laterMeshMul=(a,s)=>a.map(v=>v*s);
const laterMeshCross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const laterMeshUnit=p=>{const n=Math.hypot(...p);return n>1e-12?laterMeshMul(p,1/n):[0,1,0];};
function laterMeshClip(polygon,distance){
  const result=[];
  for(let i=0;i<polygon.length;i++){
    const a=polygon[i],b=polygon[(i+1)%polygon.length],da=distance(a),db=distance(b);
    if(da>=-1e-10)result.push(a);
    if((da<0)!==(db<0)){const t=da/(da-db);result.push(a.map((v,j)=>v+(b[j]-v)*t));}
  }
  return result;
}
function laterMeshInside(rect,x,z){return x>rect.x0+1e-10&&x<rect.x1-1e-10&&z>rect.z0+1e-10&&z<rect.z1-1e-10;}

export function createLaterSailShipMesh(id,{groups,parts}={}){
  const d=laterSailDesign(id),p=d.profile,context=laterSailRigContext(id),cloud=id==='flying-cloud',flights=laterSailStairFlights(id);
  const sx=d.runtime.beam/d.frame.beam,sy=d.frame.verticalScale,sz=d.runtime.length/d.frame.length;
  const {out,tri,quad,box,tube,rope,ring,group,tag}=createMeshWriter({groups,parts,grain:shipOakGrain(sy,sz,sx)});
  const begin=p.stations[0],end=p.stations.at(-1),h=d.hatch,c=d.cockpit;
  const hatch={x0:h.centre[0]-h.size[0]/2,x1:h.centre[0]+h.size[0]/2,z0:h.centre[2]-h.size[2]/2,z1:h.centre[2]+h.size[2]/2};
  const structures=d.structures.map(s=>({...s,x0:s.centre[0]-s.size[0]/2,x1:s.centre[0]+s.size[0]/2,z0:s.centre[2]-s.size[2]/2,z1:s.centre[2]+s.size[2]/2}));
  const cuts=new Set([...p.stations,...Array.from({length:81},(_,i)=>begin+(end-begin)*i/80),hatch.z0,hatch.z1,
    ...structures.flatMap(s=>[s.z0,s.z1]),...d.deckZones.flatMap(z=>z.bounds),...flights.flatMap(f=>[f.z0,f.z1]),...(c?c.bounds:[])]);
  const zs=[...cuts].filter(z=>z>=begin&&z<=end).sort((a,b)=>a-b),wale=cloud?[.30,.53]:[];
  const opaqueRail=cloud?d.barrier:0;
  const levels=[...new Set([...p.levels,...d.deckZones.flatMap(z=>[z.height,z.height+opaqueRail]),...wale.flatMap(y=>[y-.018,y+.018]),
    ...Array.from({length:22},(_,i)=>p.levels[0]+(p.deck-p.levels[0])*i/21)])].sort((a,b)=>a-b);
  const deckBase=z=>Math.max(...d.deckZones.filter(zone=>z>=zone.bounds[0]-1e-10&&z<=zone.bounds[1]+1e-10).map(zone=>zone.height),p.deck);
  const point=(z,y,side)=>hullLoftPoint(p,z,y,side);
  const hullNormal=(q,side)=>{
    const e=.0001,dy=(laterSailHullWidth(id,q[2],q[1]+e)-laterSailHullWidth(id,q[2],q[1]-e))/(2*e),dz=(laterSailHullWidth(id,q[2]+e,q[1])-laterSailHullWidth(id,q[2]-e,q[1]))/(2*e);
    return laterMeshUnit([side,-dy,-dz]);
  };
  const hullMaterial=cloud?20:23,hullStart=out.length;
  for(const side of [-1,1])for(let j=0;j<levels.length-1;j++)for(let i=0;i<zs.length-1;i++){
    const a=levels[j],b=levels[j+1],z=zs[i],Z=zs[i+1];
    if((a+b)/2>deckBase((z+Z)/2)+opaqueRail+1e-10)continue;
    const q=[point(z,a,side),point(Z,a,side),point(Z,b,side),point(z,b,side)];
    quad(...q,hullMaterial,q.map(v=>hullNormal(v,side)),q.map(v=>[v[1]/(.22/sy*18),v[2]*.6]));
  }
  group('hull.planking','hull',hullStart);
  for(const [name,z]of [['bow',begin],['stern',end]]){
    const start=out.length;
    for(let j=0;j<levels.length-1;j++){
      const a=levels[j],b=levels[j+1];if((a+b)/2>deckBase(z)+opaqueRail+1e-10)continue;
      quad(point(z,a,-1),point(z,a,1),point(z,b,1),point(z,b,-1),hullMaterial);
    }
    group('hull.closure.'+name,'hull',start);
  }
  const bottomStart=out.length;
  for(let i=0;i<zs.length-1;i++)quad(point(zs[i],p.levels[0],-1),point(zs[i+1],p.levels[0],-1),point(zs[i+1],p.levels[0],1),point(zs[i],p.levels[0],1),hullMaterial);
  group('hull.bottom','hull',bottomStart);

  const keelStart=out.length,k=d.keel;
  if(k?.kind==='profiled-ballast-fin'){
    // The same exact NACA thickness/fore-aft section evaluator feeds hydro and
    // lateral resistance. This is a finite faired appendage, not a long timber.
    const finPoint=(section,u,side)=>{
      const z=section.zFore+(section.zAft-section.zFore)*u;
      return [side*laterSailKeelHalfWidth(id,z,section.y),section.y,z];
    };
    for(let j=0;j<k.sections.length-1;j++)for(let i=0;i<32;i++)for(const side of [-1,1]){
      const u=(1-Math.cos(i*Math.PI/32))*.5,U=(1-Math.cos((i+1)*Math.PI/32))*.5;
      quad(finPoint(k.sections[j],u,side),finPoint(k.sections[j+1],u,side),finPoint(k.sections[j+1],U,side),finPoint(k.sections[j],U,side),23);
    }
    for(const section of [k.sections[0],k.sections.at(-1)])for(let i=0;i<32;i++){
      const u=i/32,U=(i+1)/32;quad(finPoint(section,u,-1),finPoint(section,U,-1),finPoint(section,U,1),finPoint(section,u,1),23);
    }
  }else if(k){
    const kz=[k.bounds[0],...zs.filter(z=>z>k.bounds[0]&&z<k.bounds[1]),k.bounds[1]],at=(z,side,lower)=>[side*k.width/2,hullLoftBottom(p,z)-(lower?k.depth:0),z];
    for(let i=0;i<kz.length-1;i++){
      for(const side of [-1,1])quad(at(kz[i],side,false),at(kz[i],side,true),at(kz[i+1],side,true),at(kz[i+1],side,false),1);
      for(const lower of [false,true])quad(at(kz[i],-1,lower),at(kz[i+1],-1,lower),at(kz[i+1],1,lower),at(kz[i],1,lower),1);
    }
    for(const z of [kz[0],kz.at(-1)])quad(at(z,-1,false),at(z,1,false),at(z,1,true),at(z,-1,true),1);
  }
  group('hull.keel','hull',keelStart);

  for(const side of [-1,1]){
    const start=out.length;
    for(const y of wale)for(let i=0;i<zs.length-1;i++){
      const skin=[point(zs[i],y-.018,side),point(zs[i+1],y-.018,side),point(zs[i+1],y+.018,side),point(zs[i],y+.018,side)],outer=skin.map(q=>laterMeshAdd(q,[side*.012,0,0]));
      quad(...outer,20,outer.map(q=>hullNormal(q,side)));quad(skin[0],skin[1],outer[1],outer[0],20);quad(outer[3],outer[2],skin[2],skin[3],20);
      if(i===0)quad(skin[0],outer[0],outer[3],skin[3],20);if(i===zs.length-2)quad(outer[1],skin[1],skin[2],outer[2],20);
    }
    group('hull.wales.'+(side<0?'port':'starboard'),'hull',start);
  }
  const xs=[...new Set([...Array.from({length:45},(_,i)=>-1.8+i*3.6/44),hatch.x0,hatch.x1,
    ...structures.flatMap(s=>[s.x0,s.x1]),...flights.flatMap(f=>[f.x-f.width/2,f.x+f.width/2]),...(c?[-c.halfWidth,c.halfWidth]:[])])].sort((a,b)=>a-b);
  const deckNormal=z=>laterMeshUnit([0,1,-(hullLoftSheer(p,z+.0001)-hullLoftSheer(p,z-.0001))/.0002]);
  for(const zone of d.deckZones){
    const start=out.length;
    for(let i=0;i<zs.length-1;i++)for(let j=0;j<xs.length-1;j++){
      const z=zs[i],Z=zs[i+1],x=xs[j],X=xs[j+1],mid=(z+Z)/2,mx=(x+X)/2;
      if(mid<zone.bounds[0]||mid>zone.bounds[1])continue;
      if(d.deckZones.some(other=>other.height>zone.height&&mid>other.bounds[0]&&mid<other.bounds[1]))continue;
      if(structures.some(s=>laterMeshInside(s,mx,mid)))continue;
      if(Math.abs(zone.height-h.centre[1])<.12/sy&&laterMeshInside(hatch,mx,mid))continue;
      if(c&&mid>c.bounds[0]&&mid<c.bounds[1]&&Math.abs(mx)<c.halfWidth)continue;
      if(flights.some(f=>mid>f.z0&&mid<f.z1&&Math.abs(mx-f.x)<f.width/2&&zone.height+hullLoftSheer(p,mid)>f.y0+(f.y1-f.y0)*(mid-f.z0)/(f.z1-f.z0)+.025/sy))continue;
      const width=Z=>laterSailHullWidth(id,Z,zone.height+hullLoftSheer(p,Z));
      let polygon=[[x,0,z],[x,0,Z],[X,0,Z],[X,0,z]];
      polygon=laterMeshClip(laterMeshClip(polygon,q=>q[0]+width(q[2])),q=>width(q[2])-q[0]);
      polygon=polygon.map(q=>[Math.max(-width(q[2]),Math.min(width(q[2]),q[0])),zone.height+hullLoftSheer(p,q[2]),q[2]]);
      for(let n=1;n<polygon.length-1;n++){const q=[polygon[0],polygon[n],polygon[n+1]];tri(...q,0,q.map(v=>deckNormal(v[2])),q.map(v=>[v[0]*sx*OAK_ACROSS_PER_METRE,v[2]*sz*OAK_ALONG_PER_METRE]));}
    }
    group('deck.'+zone.id+'.planks','deck.'+zone.id,start);
  }
  // Raised weather-deck fronts have real openings at the same stair corridors
  // crew routing consumes; no vertical wall is silently traversed.
  for(const zone of d.deckZones.filter(z=>z.id!=='main')){
    const start=out.length,join=zone.bounds[0]<=begin?zone.bounds[1]:zone.bounds[0],corridors=flights.filter(f=>f.zoneId===zone.id);
    const y=p.deck+hullLoftSheer(p,join),Y=zone.height+hullLoftSheer(p,join),w0=laterSailHullWidth(id,join,y),w1=laterSailHullWidth(id,join,Y),maxW=Math.max(w0,w1);
    const split=[-maxW,...corridors.flatMap(f=>[f.x-f.width/2,f.x+f.width/2]),maxW].sort((a,b)=>a-b);
    for(let i=0;i<split.length-1;i++){
      const x=split[i],X=split[i+1],mx=(x+X)/2;if(Math.abs(mx)>maxW||corridors.some(f=>Math.abs(mx-f.x)<f.width/2))continue;
      const wAt=q=>w0+(w1-w0)*(q[1]-y)/(Y-y);
      let poly=[[x,y,join],[X,y,join],[X,Y,join],[x,Y,join]];
      poly=laterMeshClip(laterMeshClip(poly,q=>q[0]+wAt(q)),q=>wAt(q)-q[0]);
      for(let k=1;k<poly.length-1;k++)tri(poly[0],poly[k],poly[k+1],23);
    }
    group('deck.bulkhead.'+zone.id,'hull',start);
  }
  if(c){
    const start=out.length,zsCockpit=zs.filter(z=>z>=c.bounds[0]&&z<=c.bounds[1]);
    for(let i=0;i<zsCockpit.length-1;i++){
      const z=zsCockpit[i],Z=zsCockpit[i+1],y=c.floorHeight+hullLoftSheer(p,z),Y=c.floorHeight+hullLoftSheer(p,Z);
      quad([-c.halfWidth,y,z],[-c.halfWidth,Y,Z],[c.halfWidth,Y,Z],[c.halfWidth,y,z],0);
      for(const side of [-1,1]){
        const c0=[side*c.halfWidth,c.coamingHeight+hullLoftSheer(p,z),z],c1=[side*c.halfWidth,c.coamingHeight+hullLoftSheer(p,Z),Z];
        quad([side*c.halfWidth,y,z],[side*c.halfWidth,Y,Z],c1,c0,1);
        tube(c0,c1,.016/sx,1,.016/sx,6,undefined,true);
      }
    }
    for(const z of c.bounds){
      const flight=flights.find(f=>f.zoneId==='cockpit'&&z>=f.z0&&z<=f.z1),gap=flight?flight.width/2:0,ys=hullLoftSheer(p,z);
      for(const [x,X]of gap?[[-c.halfWidth,-gap],[gap,c.halfWidth]]:[[-c.halfWidth,c.halfWidth]]){
        quad([x,c.floorHeight+ys,z],[X,c.floorHeight+ys,z],[X,c.coamingHeight+ys,z],[x,c.coamingHeight+ys,z],1);
        tube([x,c.coamingHeight+ys,z],[X,c.coamingHeight+ys,z],.016/sx,1,.016/sx,6,undefined,true);
      }
      if(flight&&Math.abs(z-c.bounds[0])<1e-6){
        const z0=flight.z0,ys0=hullLoftSheer(p,z0),yLow0=flight.y0-.10/sy,yLow1=flight.y0+(flight.y1-flight.y0)*(z-z0)/(flight.z1-z0)-.10/sy;
        for(const side of [-1,1])quad([side*gap,yLow0,z0],[side*gap,yLow1,z],[side*gap,p.deck+ys,z],[side*gap,p.deck+ys0,z0],1);
      }
    }
    // Separate side benches leave the central standing/helm well open.
    for(const side of [-1,1])box([side<0?-c.halfWidth:.37,c.floorHeight+.28/sy,c.bounds[0]+.25/sz],[side<0?-.37:c.halfWidth,c.floorHeight+.36/sy,c.bounds[1]-.18/sz],0);
    group('deck.cockpit','deck.cockpit',start);
  }
  for(const f of flights){
    const start=out.length,steps=Math.max(3,Math.ceil(Math.abs(f.y1-f.y0)*sy/.18));
    for(let j=0;j<steps;j++){
      const a=j/steps,b=(j+1)/steps,z=f.z0+(f.z1-f.z0)*a,Z=f.z0+(f.z1-f.z0)*b,y=f.y0+(f.y1-f.y0)*(f.y1>f.y0?b:a);
      box([f.x-f.width/2,y-.10/sy,z],[f.x+f.width/2,y,Z],0);
    }
    for(const side of [-1,1]){
      const sxEdge=f.x+side*(f.width/2);
      // Structural side stringer beams tying every stair tread solidly to both lower and upper decks.
      tube([sxEdge,f.y0-.05/sy,f.z0],[sxEdge,f.y1-.05/sy,f.z1],.045/sx,1,.045/sx,6);
      const x=f.x+side*(f.width/2+.035/sx);
      tube([x,f.y0+.80/sy,f.z0],[x,f.y1+.80/sy,f.z1],.024/sx,cloud?25:3,.024/sx,6);
      for(const t of [0,1]){const z=f.z0+(f.z1-f.z0)*t,y=f.y0+(f.y1-f.y0)*t;tube([x,y,z],[x,y+.80/sy,z],.020/sx,cloud?25:3,.020/sx,6);}
    }
    group('deck.stairs.'+f.id,'hull',start);
  }
  for(const s of structures){
    const start=out.length,low=s.centre[1]-s.size[1]/2,top=s.centre[1]+s.size[1]/2;
    const floor=z=>laterSailDeck(id,z,s.x0);
    for(const side of [-1,1]){
      const x=side<0?s.x0:s.x1;
      for(let j=0;j<4;j++){
        const zA=s.z0+(s.z1-s.z0)*(j/4),zB=s.z0+(s.z1-s.z0)*((j+1)/4);
        quad([x,floor(zA),zA],[x,floor(zB),zB],[x,top,zB],[x,top,zA],23);
        const z=s.z0+(s.z1-s.z0)*(j+.5)/4,w=Math.min(.18/sz,(s.z1-s.z0)/12),y=low+(top-low)*.58,Y=y+.17/sy;
        quad([x+side*.003,y,z-w],[x+side*.003,y,z+w],[x+side*.003,Y,z+w],[x+side*.003,Y,z-w],11);
        // Brass/teak window muntins & molding frame around cabin lights.
        const fm=cloud?1:25,off=x+side*.006;
        for(const wx of [z-w,z,z+w])tube([off,y,wx],[off,Y,wx],.006/sx,fm,.006/sx,4);
        for(const wy of [y,Y])tube([off,wy,z-w],[off,wy,z+w],.007/sy,fm,.007/sy,4);
      }
    }
    for(const z of [s.z0,s.z1]){
      for(let k=0;k<4;k++){
        const xA=s.x0+(s.x1-s.x0)*(k/4),xB=s.x0+(s.x1-s.x0)*((k+1)/4);
        quad([xA,floor(z),z],[xB,floor(z),z],[xB,top,z],[xA,top,z],23);
      }
    }
    const roofZ=[...new Set([s.z0,s.z0+(s.z1-s.z0)*.25,s.z0+(s.z1-s.z0)*.5,s.z0+(s.z1-s.z0)*.75,...[hatch.z0,hatch.z1].filter(z=>z>s.z0&&z<s.z1),s.z1])].sort((a,b)=>a-b);
    const roofX=[...new Set([s.x0,s.x0+(s.x1-s.x0)*.25,0,s.x0+(s.x1-s.x0)*.75,...[hatch.x0,hatch.x1].filter(x=>x>s.x0&&x<s.x1),s.x1])].sort((a,b)=>a-b);
    for(let i=0;i<roofZ.length-1;i++)for(let j=0;j<roofX.length-1;j++){
      const z=roofZ[i],Z=roofZ[i+1],x=roofX[j],X=roofX[j+1];if(laterMeshInside(hatch,(x+X)/2,(z+Z)/2)&&Math.abs(top-h.centre[1])<.15/sy)continue;
      quad([x,top,z],[x,top,Z],[X,top,Z],[X,top,z],cloud?0:23);
    }
    group('structure.'+s.id,'hull',start);
  }
  // Bulwark inner returns / yacht open lifelines. Hull skin and rail share
  // section samples; no detached boards fill a silhouette gap.
  for(const side of [-1,1]){
    const start=out.length;
    for(let i=0;i<zs.length-1;i++){
      const z=zs[i],Z=zs[i+1],base=deckBase((z+Z)/2),a=point(z,base,side),b=point(Z,base,side),A=point(z,base+(cloud?d.barrier:0),side),B=point(Z,base+(cloud?d.barrier:0),side);
      if(cloud){
        const inset=q=>laterMeshAdd(q,[-side*.045/sx,0,0]);quad(inset(a),inset(A),inset(B),inset(b),23);quad(A,B,inset(B),inset(A),1);tube(A,B,.05/sx,1,.05/sx,6,undefined,true);
        const prev=i?deckBase((zs[i-1]+z)/2):NaN,next=i<zs.length-2?deckBase((Z+zs[i+2])/2):NaN;
        if(i===0||Math.abs(prev-base)>1e-8)quad(a,A,inset(A),inset(a),23);
        if(i===zs.length-2||Math.abs(next-base)>1e-8)quad(b,inset(b),inset(B),B,23);
      }else{
        for(const height of [d.barrier*.52,d.barrier])tube(laterMeshAdd(a,[0,height,0]),laterMeshAdd(b,[0,height,0]),.0035/sx,3,.0035/sx,4,undefined,true);
        if(i%7===0)tube(a,laterMeshAdd(a,[0,d.barrier,0]),.018/sx,3,.018/sx,6);
      }
    }
    if(cloud){
      const sternBase=deckBase(end),sternSheer=hullLoftSheer(p,end),s0=[0,sternBase+sternSheer,end],s1=point(end,sternBase,side),s2=point(end,sternBase+d.barrier,side),s3=[0,sternBase+d.barrier+sternSheer,end],sIn=q=>[q[0],q[1],q[2]-.045/sz];
      quad(s0,s1,s2,s3,20);quad(sIn(s0),sIn(s3),sIn(s2),sIn(s1),23);quad(s3,s2,sIn(s2),sIn(s3),1);tube(s3,s2,.05/sx,1,.05/sx,6,undefined,true);
    }
    group('rail.'+(side<0?'port':'starboard'),'hull',start);
  }
  const rudderStart=out.length,r=d.steering.rudder,stock=d.steering.pivot;
  // Actual model-owned blade outline, thickness and stock; it is not a
  // re-scaled caravel rectangle or Victory's first-rate rudder.
  for(const side of [-1,1])for(let i=1;i<r.outline.length-1;i++)tri([side*r.thickness/2,...r.outline[0]],[side*r.thickness/2,...r.outline[i]],[side*r.thickness/2,...r.outline[i+1]],14);
  for(let i=0;i<r.outline.length;i++){const a=r.outline[i],b=r.outline[(i+1)%r.outline.length];quad([-r.thickness/2,...a],[r.thickness/2,...a],[r.thickness/2,...b],[-r.thickness/2,...b],14);}
  const stockTop=d.steering.wheel?laterSailDeck(id,stock[2])+.04/sy:d.steering.handle[1];
  tube(stock,[stock[0],stockTop,stock[2]],.035/sx,14,.035/sx,8);
  // Rudder pintle straps / heel fitting (material 14 so they turn with the rudder on CPU & GPU).
  for(const yP of [stock[1]-.45/sy,stock[1]+.15/sy])box([-r.thickness*.6,yP-.015/sy,stock[2]-.03/sz],[r.thickness*.6,yP+.015/sy,stock[2]+.16/sz],14);
  group('helm.rudder','helm.rudder',rudderStart,{type:'rudder'});
  if(d.steering.wheel){
    const start=out.length,w=d.steering.wheel,material=tag(8,1);
    ring(w.centre,w.radius,.035/sx,material,'z',32);
    for(let i=0;i<8;i++){const a=i*Math.PI/4;tube(w.centre,laterMeshAdd(w.centre,[Math.cos(a)*w.radius*1.14,Math.sin(a)*w.radius*1.14,0]),.025/sx,material,.025/sx,6);}
    tube(laterMeshAdd(w.centre,[0,0,-.08]),laterMeshAdd(w.centre,[0,0,.08]),.065/sx,material,.065/sx,8);
    group('helm.wheel','helm.tiller',start,{type:'wheel'});
    const pedestalStart=out.length,base=laterSailDeck(id,w.centre[2]);box([-.06,base,w.centre[2]+.03],[.06,w.centre[1]+.02/sy,w.centre[2]+.14],1);
    // Brass compass binnacle pedestal forward of the steering wheel, clear of the helmsman.
    const bz=w.centre[2]-.42/sz,bFloor=laterSailDeck(id,bz);
    tube([0,bFloor,bz],[0,w.centre[1]+.02/sy,bz],.055/sx,1,.045/sx,10);
    tube([0,w.centre[1]+.02/sy,bz],[0,w.centre[1]+.13/sy,bz],.065/sx,25,.050/sx,10);
    tube([0,w.centre[1]+.04/sy,bz],[0,w.centre[1]+.10/sy,bz],.067/sx,11,.067/sx,10);
    if(!cloud&&c){
      for(const side of [-1,1])for(const wz of [c.bounds[0]+.45/sz,c.bounds[1]-.45/sz]){
        const cy=c.coamingHeight+hullLoftSheer(p,wz);
        tube([side*(c.halfWidth+.02/sx),cy,wz],[side*(c.halfWidth+.02/sx),cy+.08/sy,wz],.045/sx,25,.040/sx,10);
      }
    }
    group('helm.pedestal','hull',pedestalStart);
  }else{
    const start=out.length,handle=d.steering.handle;tube([stock[0],handle[1],stock[2]],handle,.035/sx,7,.022/sx,8);
    group('helm.tiller','helm.tiller',start,{type:'tiller'});
  }
  if(d.bowsprit){
    const start=out.length; tube(d.bowsprit.a,d.bowsprit.b,d.bowsprit.radius,1,d.bowsprit.radius*.30,12);
    for(const side of [-1,1]){const gy=laterSailDeck(id,-5)+d.barrier;rope(d.bowsprit.b,[side*laterSailHullWidth(id,-5,gy),gy,-5],.020/sx,2);}
    group('bow.bowsprit','hull',start);
  }
  if(d.equipment.anchors)for(const side of [-1,1]){
    const start=out.length,a=context.anchorCathead(side);tube(a.root,a.tip,(cloud?.20:.025)/sx,cloud?1:3,(cloud?.16:.025)/sx,8);
    if(cloud&&side>0){
      const sc=1.35,eye=[a.fairlead[0],a.fairlead[1]-.55/sy,a.fairlead[2]];
      const corner=(i,k)=>laterMeshAdd(eye,[ANCHOR_IRON[i+k*6]*sc/sx,ANCHOR_IRON[i+k*6+1]*sc/sy,ANCHOR_IRON[i+k*6+2]*sc/sz]);
      const facing=(i,k)=>laterMeshUnit([ANCHOR_IRON[i+k*6+3]*sx,ANCHOR_IRON[i+k*6+4]*sy,ANCHOR_IRON[i+k*6+5]*sz]);
      for(let i=0;i<ANCHOR_IRON.length;i+=18)tri(corner(i,0),corner(i,1),corner(i,2),3,[facing(i,0),facing(i,1),facing(i,2)]);
      tube(a.fairlead,eye,.014/sx,2,.014/sx,5,undefined,true);
    }
    group('anchor.'+(side<0?'port':'starboard'),'anchor.'+(side<0?'port':'starboard')+'.root',start);
  }
  const coamingStart=out.length;
  const coamingFloor=Math.min(h.centre[1]-.06/sy,laterSailDeck(id,h.centre[2])-.04/sy);
  for(const x of [hatch.x0,hatch.x1])box([x-.035/sx,coamingFloor,hatch.z0-.025/sz],[x+.035/sx,h.centre[1]+.02/sy,hatch.z1+.025/sz],1);
  for(const z of [hatch.z0,hatch.z1])box([hatch.x0,coamingFloor,z-.025/sz],[hatch.x1,h.centre[1]+.02/sy,z+.025/sz],1);
  for(let gx=hatch.x0+.07/sx;gx<hatch.x1-.04/sx;gx+=.11/sx)box([gx-.014/sx,h.centre[1]-.035/sy,hatch.z0+.01],[gx+.014/sx,h.centre[1]-.01/sy,hatch.z1-.01],1);
  for(let gz=hatch.z0+.07/sz;gz<hatch.z1-.04/sz;gz+=.12/sz)box([hatch.x0+.01,h.centre[1]-.022/sy,gz-.013/sz],[hatch.x1-.01,h.centre[1]-.005/sy,gz+.013/sz],6);
  group('hatch.coaming','hull',coamingStart);
  if(cloud){
    // Real planked cargo tween-deck sole, keelson, under-deck beams, hatch stanchions & hold ladder beneath the clipper main hatch.
    const holdStart=out.length,holdBase=Math.max(p.levels[0]+.18,p.deck-.44);
    const holdZs=Array.from({length:15},(_,i)=>-3.8+i*(6.4/14));
    const holdHalfW=z=>Math.max(.14,laterSailHullWidth(id,z,holdBase+hullLoftSheer(p,z))-.16);
    for(let i=0;i<holdZs.length-1;i++){
      const za=holdZs[i],zb=holdZs[i+1],ya=holdBase+hullLoftSheer(p,za),yb=holdBase+hullLoftSheer(p,zb),wa=holdHalfW(za),wb=holdHalfW(zb);
      quad([-wa,ya,za],[wa,ya,za],[wb,yb,zb],[-wb,yb,zb],0,null,[[-wa*sx*OAK_ACROSS_PER_METRE,za*sz*OAK_ALONG_PER_METRE],[wa*sx*OAK_ACROSS_PER_METRE,za*sz*OAK_ALONG_PER_METRE],[wb*sx*OAK_ACROSS_PER_METRE,zb*sz*OAK_ALONG_PER_METRE],[-wb*sx*OAK_ACROSS_PER_METRE,zb*sz*OAK_ALONG_PER_METRE]]);
      quad([-wa,ya-.022,za],[-wb,yb-.022,zb],[wb,yb-.022,zb],[wa,ya-.022,za],1);
    }
    const yMidK=holdBase+hullLoftSheer(p,h.centre[2]);
    box([-.04,holdBase+hullLoftSheer(p,-3.7),-3.7],[.04,holdBase+hullLoftSheer(p,-3.7)+.03,2.5],1);
    for(const bz of [-3.2,-2.2,hatch.z0-.04,hatch.z1+.04,.8,1.8]){
      if(bz>hatch.z0+.02&&bz<hatch.z1-.02)continue;
      const by=laterSailDeck(id,bz)-.05/sy,bw=Math.max(.16,laterSailHullWidth(id,bz,by)-.14);
      box([-bw,by-.035/sy,bz-.025/sz],[bw,by+.01/sy,bz+.025/sz],1);
    }
    for(const hx of [hatch.x0,hatch.x1])for(const hz of [hatch.z0,hatch.z1]){
      box([hx-.025/sx,holdBase+hullLoftSheer(p,hz),hz-.025/sz],[hx+.025/sx,laterSailDeck(id,hz)-.02/sy,hz+.025/sz],1);
    }
    const ladZ=hatch.z1-.05/sz,ladTop=laterSailDeck(id,ladZ)-.02/sy,ladBot=holdBase+hullLoftSheer(p,ladZ);
    for(const lx of [-.14/sx,.14/sx])box([lx-.015/sx,ladBot,ladZ-.015/sz],[lx+.015/sx,ladTop,ladZ+.015/sz],17);
    for(let r=0;r<7;r++){const ry=ladBot+.06/sy+(ladTop-ladBot-.12/sy)*r/6;box([-.14/sx,ry-.012/sy,ladZ-.015/sz],[.14/sx,ry+.012/sy,ladZ+.015/sz],1);}
    group('deck.hold.internal','deck.main',holdStart);
  }
  const hatchStart=out.length;
  box([hatch.x0,h.centre[1],hatch.z0],[hatch.x1,h.centre[1]+h.size[1],hatch.z1],18);
  for(const bz of [hatch.z0+.06/sz,hatch.z1-.06/sz])box([hatch.x0,h.centre[1]+h.size[1],bz-.022/sz],[hatch.x1,h.centre[1]+h.size[1]+.02/sy,bz+.022/sz],18);
  for(const bx of [hatch.x0+(hatch.x1-hatch.x0)*.22,hatch.x1-(hatch.x1-hatch.x0)*.22]){
    box([bx-.018/sx,h.centre[1]+h.size[1]-.002/sy,hatch.z0+.02/sz],[bx+.018/sx,h.centre[1]+h.size[1]+.016/sy,hatch.z0+.22/sz],18);
    ring([bx,h.centre[1]+h.size[1]+.016/sy,hatch.z1-.08/sz],.028/sx,.006/sx,18,'y',10);
  }
  group('hatch.main','hatch.main',hatchStart,{type:'hatch',pivot:[h.centre[0],h.centre[1],hatch.z0]});
  if(cloud){
    const fitStart=out.length,wZ=-4.05,wY=laterSailDeck(id,wZ),cZ=1.65,cY=laterSailDeck(id,cZ);
    for(const wx of [-.24,.24])box([wx-.03/sx,wY,wZ-.03/sz],[wx+.03/sx,wY+.26/sy,wZ+.03/sz],17);
    tube([-.28,wY+.18/sy,wZ],[.28,wY+.18/sy,wZ],.07/sx,1,.07/sx,12);
    for(const rx of [-.14,0,.14])ring([rx,wY+.18/sy,wZ],.075/sx,.010/sx,3,'z',12);
    tube([0,cY,cZ],[0,cY+.42/sy,cZ],.12/sx,1,.095/sx,12);
    tube([0,cY+.40/sy,cZ],[0,cY+.50/sy,cZ],.14/sx,17,.14/sx,12);
    ring([0,cY+.45/sy,cZ],.145/sx,.010/sx,3,'y',12);
    group('deck.fittings','hull',fitStart);
  }
  for(const [index,m]of context.masts.entries()){
    const start=out.length;tube(m.foot,m.head,m.radius,cloud?1:3,m.tipRadius,16);
    if(cloud){
      for(let y=m.foot[1]+.5/sy;y<m.head[1]*.85;y+=1.2/sy){
        const mr=m.radius*(1-.6*(y-m.foot[1])/(m.head[1]-m.foot[1]))+.005/sx;
        ring(context.mastPoint(index,y),mr,.009/sx,3,'y',12);
      }
      for(const hf of [.47,.80]){
        const platform=context.mastPoint(index,m.foot[1]+(m.height-m.foot[1])*hf),radius=hf>.6?.24:.38,rimH=hf>.6?.16:.24;
        for(let j=0;j<16;j++){
          const a=j*Math.PI/8,b=(j+1)*Math.PI/8,A=laterMeshAdd(platform,[radius*Math.cos(a),0,radius*Math.sin(a)]),B=laterMeshAdd(platform,[radius*Math.cos(b),0,radius*Math.sin(b)]);
          tri(platform,A,B,1);tube(A,B,.024/sx,1,.024/sx,6,undefined,true);
          tube(laterMeshAdd(A,[0,rimH/sy,0]),laterMeshAdd(B,[0,rimH/sy,0]),.018/sx,1,.018/sx,6,undefined,true);
          if(j%2===0)tube(A,laterMeshAdd(A,[0,rimH/sy,0]),.014/sx,1,.014/sx,5);
          if(j%4===0)tube(context.mastPoint(index,platform[1]-.35/sy),A,.018/sx,2,.014/sx,5);
        }
        ring(laterMeshAdd(platform,[0,rimH/sy,0]),radius+.01/sx,.009/sx,3,'y',14);
      }
    }
    group('mast.'+m.id,'mast.'+m.id,start);
  }
  for(const s of context.surfaces){
    const start=out.length,n=s.kind==='square'?20:22,material=tag(s.corners.length===3?13:9,s.id),normal=laterMeshUnit(laterMeshCross(laterMeshSub(s.corners[1],s.corners[0]),laterMeshSub(s.corners.at(-1),s.corners[0])));
    const emit=uv=>{const points=uv.map(q=>surfaceRestPoint(s,...q));if(uv.length===3)tri(...points,material,points.map(()=>normal),uv);else quad(...points,material,points.map(()=>normal),uv);};
    if(s.corners.length===3)for(let i=0;i<n;i++)for(let j=0;j<n-i;j++){
      emit([[i/n,j/n],[(i+1)/n,j/n],[i/n,(j+1)/n]]);if(j<n-i-1)emit([[(i+1)/n,j/n],[(i+1)/n,(j+1)/n],[i/n,(j+1)/n]]);
    }else for(let i=0;i<n;i++)for(let j=0;j<n;j++)emit([[i/n,j/n],[(i+1)/n,j/n],[(i+1)/n,(j+1)/n],[i/n,(j+1)/n]]);
    group('sail.'+s.name,'sail.'+s.name,start,{type:'surface-cloth',surface:s.id});
    for(const spar of s.spars??[]){
      const begin=out.length;tube(spar.a,spar.b,spar.radius,tag(10,s.id),spar.radius*.70,12);
      group('spar.'+spar.id,'spar.'+spar.id,begin,{type:'surface-yard',surface:s.id});
      if(spar.kind==='yard')group('yard.'+s.name,'yard.'+s.name,begin,{type:'surface-yard',surface:s.id});
    }
  }
  const standingStart=out.length;for(const line of context.lines.filter(line=>line.static))rope(line.a,line.b,line.r??.008,2);
  // Outboard shroud channels, deadeyes & iron chainplates on clipper / stainless tangs on yacht.
  for(let mIdx=0;mIdx<context.masts.length;mIdx++)for(const side of [-1,1]){
    const shrouds=context.lines.filter(l=>l.static&&l.kind==='shroud'&&l.mast===mIdx&&l.side===side);
    if(!shrouds.length)continue;
    if(cloud){
      const zMin=Math.min(...shrouds.map(l=>l.a[2]))-.08,zMax=Math.max(...shrouds.map(l=>l.a[2]))+.08;
      const chY=shrouds.reduce((acc,l)=>acc+l.a[1],0)/shrouds.length-.04/sy;
      const chX0=side*(laterSailDeckWidth(id,(zMin+zMax)*.5)-.02/sx),chX1=side*(laterSailDeckWidth(id,(zMin+zMax)*.5)+.06/sx);
      box([Math.min(chX0,chX1),chY-.02/sy,zMin],[Math.max(chX0,chX1),chY+.02/sy,zMax],17);
    }
    for(const sh of shrouds){
      const f=sh.a;
      tube([f[0]-side*.016/sx,f[1],f[2]],[f[0]+side*.016/sx,f[1],f[2]],.032/sx,cloud?16:3,.032/sx,8);
      tube([f[0]+side*.008/sx,f[1]-.02/sy,f[2]],[f[0]+side*.008/sx,f[1]-.30/sy,f[2]],.014/sx,3,.011/sx,5);
    }
  }
  group('rig.standing','hull',standingStart);
  for(const surface of d.surfaces)if(surface.stay)for(const fitting of [surface.stay.lowerFitting,surface.stay.upperFitting]){
    const start=out.length;tube(fitting.body,fitting.position,surface.stay.r*1.25,3,surface.stay.r*1.25,6);
    group('fitting.'+fitting.id,'stay.'+surface.name+'.'+(fitting===surface.stay.lowerFitting?'lower':'upper'),start);
  }
  const rest={...withRigPoseContext(context,{}),time:0,wind:0},runningStart=out.length;
  for(const [index,line]of context.lines.entries())if(!line.static){
    const segments=line.kind==='bolt-rope'?22:line.kind==='sheet'?10:6;
    for(let j=0;j<segments;j++){
      const t=j/segments,T=(j+1)/segments;tube(surfaceRopePoint(line,t,rest),surfaceRopePoint(line,T,rest),line.r??.007,12,line.r??.007,4,[[100+index,t],[100+index,T]],true);
    }
  }
  group('rig.running','hull',runningStart,{type:'surface-running-rigging'});
  return new Float32Array(out);
}

export function createLaterSailAssetPose(asset){
  const id=asset.model?.id??asset.modelId;
  return createAdditionalAssetPose(asset,{design:laterSailDesign(id),context:laterSailRigContext(id),steeringPose:laterSailSteeringPose});
}
