// Copyright (c) 2026 Six Cailloux, LLC. MIT.
// Original procedural marine-animal approximations, in physical metres; the shark's is the source
// scripts/prepare-animal-continuum.mjs bakes into the animal continuum (the page draws only the bake). Whale:
// humpback-like long pectorals, broad head, ventral pleats and horizontal flukes.
// Shark: fusiform trunk, five gill slits, swept dorsal and vertical caudal fin.
export function createMarineMesh(type='whale'){
  if(type!=='whale'&&type!=='shark')throw new Error(`Unknown marine mesh: ${type}`);
  const whale=type==='whale',vertices=[],uvs=[],indices=[];
  const clamp01=x=>x<0?0:x>1?1:x;
  const add=(p,n,c,uv)=>{const id=vertices.length/9;vertices.push(...p,...n,...c);uvs.push(uv[0],uv[1]);return id;};
  const unit=n=>{const l=Math.hypot(...n)||1;return n.map(v=>v/l);};
  const tri=(a,b,c,colour,uva,uvb,uvc)=>{
    const u=b.map((v,i)=>v-a[i]),v=c.map((q,i)=>q-a[i]),n=unit([u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]]);
    const id=add(a,n,colour,uva);add(b,n,colour,uvb);add(c,n,colour,uvc);indices.push(id,id+1,id+2);
  };
  // z, transverse radius, vertical radius, vertical centre.
  const profile=whale?[[-6.65,.025,.035,-.16],[-6.57,.50,.19,-.12],[-6.35,.95,.36,-.06],[-5.85,1.30,.64,.04],[-4.8,1.65,1.00,.12],[-3.8,1.90,1.38,.10],[-1.5,2.02,1.65,0],
    [.4,1.86,1.53,-.04],[1.7,1.55,1.30,-.13],[3.4,.96,.86,-.2],[4.8,.45,.44,-.24],[5.8,.16,.18,-.22],[6.4,.08,.10,-.22]]:
    [[-2.45,.015,.025,-.04],[-2.15,.24,.17,-.02],[-1.7,.43,.36,.02],[-1,.56,.52,0],[-.1,.57,.56,-.02],
      [.7,.44,.43,-.07],[1.4,.22,.25,-.12],[1.95,.07,.12,-.12],[2.2,.035,.08,-.10]];
  const zMin=profile[0][0],zMax=profile.at(-1)[0],zSpan=zMax-zMin;
  // Shape-preserving C1 Hermite profiles share one derivative on both sides of
  // every station. Using those same derivatives for normals removes the hard
  // circumferential bands from independent piecewise-linear body sections.
  const tangents=profile.map((point,index)=>[1,2,3].map(component=>{
    if(index===0)return (profile[1][component]-point[component])/(profile[1][0]-point[0]);
    if(index===profile.length-1)return (point[component]-profile[index-1][component])/(point[0]-profile[index-1][0]);
    const before=profile[index-1],after=profile[index+1],h0=point[0]-before[0],h1=after[0]-point[0];
    const a=(point[component]-before[component])/h0,b=(after[component]-point[component])/h1;
    if(a*b<=0)return 0;
    const w0=2*h1+h0,w1=h1+2*h0;return (w0+w1)/(w0/a+w1/b);
  }));
  const sample=z=>{
    let k=0;while(k<profile.length-2&&profile[k+1][0]<z)k++;
    const a=profile[k],b=profile[k+1],d=b[0]-a[0],t=Math.max(0,Math.min(1,(z-a[0])/d)),t2=t*t,t3=t2*t;
    const values=[],derivatives=[];
    for(let component=1;component<=3;component++){
      const m0=tangents[k][component-1],m1=tangents[k+1][component-1];
      values.push((2*t3-3*t2+1)*a[component]+(t3-2*t2+t)*d*m0+(-2*t3+3*t2)*b[component]+(t3-t2)*d*m1);
      derivatives.push(((6*t2-6*t)*a[component]+(3*t2-4*t+1)*d*m0+(-6*t2+6*t)*b[component]+(3*t2-2*t)*d*m1)/d);
    }
    return [...values,...derivatives];
  };
  // Upper atlas band (u in [0.04, 0.96], v in [0.05, 0.46]): arc-length unwrapped bilateral body pelt
  // (snout left -> tail peduncle right; dorsal ridge v=0.05, lateral flank v=0.255, pale belly v=0.46).
  const bodyUV=(z,sinTheta)=>{
    const phi=Math.asin(Math.max(-1,Math.min(1,sinTheta)))/(Math.PI*.5);
    return [.04+clamp01((z-zMin)/zSpan)*.92,.255-phi*.205];
  };
  const pointBodyUV=p=>{
    const [,h,yc]=sample(p[2]);
    return bodyUV(p[2],(p[1]-yc)/Math.max(h,1e-4));
  };
  const rings=whale?76:56,sectors=whale?32:24;
  for(let r=0;r<=rings;r++){
    const along=.5-.5*Math.cos(Math.PI*r/rings);
    const z=zMin+along*zSpan,[w,h,y,dw,dh,dy]=sample(z);
    for(let sector=0;sector<=sectors;sector++){
      const theta=sector/sectors*Math.PI*2,c=Math.cos(theta),s=Math.sin(theta),n=unit([c/w,s/h,-c*c*dw/w-s*s*dh/h-s*dy/h]);
      const belly=Math.max(0,Math.min(1,(-s-.08)/.75));
      const pleat=whale?Math.max(0,-s)*Math.max(0,1-Math.abs(z+3)/3)*Math.sin(theta*28)*.012:0;
      const colour=whale?[.033+belly*.16+pleat,.049+belly*.17+pleat,.061+belly*.17+pleat]:[.075+belly*.17,.105+belly*.18,.12+belly*.18];
      add([c*w,y+s*h,z],n,colour,bodyUV(z,s));
    }
  }
  for(let r=0;r<rings;r++)for(let s=0;s<sectors;s++){const a=r*(sectors+1)+s,b=a+sectors+1;indices.push(a,a+1,b,a+1,b+1,b);}
  function fin(outline,axis,thickness,colour,uvBox){
    const contour=[];
    for(let i=0;i<outline.length;i++)for(let subdivision=0;subdivision<2;subdivision++){
      const t=subdivision/2,t2=t*t,t3=t2*t,p0=outline[(i+outline.length-1)%outline.length],p1=outline[i],p2=outline[(i+1)%outline.length],p3=outline[(i+2)%outline.length];
      contour.push(p1.map((p,a)=>.5*((2*p)+(-p0[a]+p2[a])*t+(2*p0[a]-5*p+4*p2[a]-p3[a])*t2+(-p0[a]+3*p-3*p2[a]+p3[a])*t3)));
    }
    const centre=[0,0,0];for(const p of contour)for(let i=0;i<3;i++)centre[i]+=p[i]/contour.length;
    const {u0,u1,v0,v1,coord}=uvBox;
    const pts=[centre,...contour].map(coord);
    const loU=Math.min(...pts.map(q=>q[0])),hiU=Math.max(...pts.map(q=>q[0]));
    const loV=Math.min(...pts.map(q=>q[1])),hiV=Math.max(...pts.map(q=>q[1]));
    const spanU=Math.max(hiU-loU,1e-5),spanV=Math.max(hiV-loV,1e-5);
    const finUV=p=>{const [cu,cv]=coord(p);return [u0+clamp01((cu-loU)/spanU)*(u1-u0),v0+clamp01((cv-loV)/spanV)*(v1-v0)];};
    const firstVertex=vertices.length/9,firstIndex=indices.length,n=contour.length;
    const edge=contour.map(p=>add(p,[0,0,0],colour,finUV(p)));
    for(const side of [-1,1]){
      const bodyColour=whale&&axis===1&&Math.max(...outline.map(p=>Math.abs(p[0])))>4&&side>0?[.052,.076,.086]:colour;
      const c=[...centre];c[axis]+=side*thickness;const centreId=add(c,[0,0,0],bodyColour,finUV(c));
      const mid=contour.map(p=>{const q=p.map((v,a)=>centre[a]+(v-centre[a])*.66);q[axis]+=side*thickness*.75;return add(q,[0,0,0],bodyColour,finUV(q));});
      for(let i=0;i<n;i++){
        const j=(i+1)%n;
        if(side>0)indices.push(centreId,mid[i],mid[j],mid[i],edge[i],edge[j],mid[i],edge[j],mid[j]);
        else indices.push(centreId,mid[j],mid[i],mid[i],edge[j],edge[i],mid[i],mid[j],edge[j]);
      }
    }
    // Area-weighted shared normals round both the domed foil and its closed rim.
    // Flip the whole component if its winding points toward the centre.
    const sums=Array.from({length:vertices.length/9-firstVertex},()=>[0,0,0]);
    for(let i=firstIndex;i<indices.length;i+=3){
      const ids=indices.slice(i,i+3),p=ids.map(id=>vertices.slice(id*9,id*9+3)),u=p[1].map((v,a)=>v-p[0][a]),v=p[2].map((q,a)=>q-p[0][a]);
      const normal=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
      for(const id of ids)for(let a=0;a<3;a++)sums[id-firstVertex][a]+=normal[a];
    }
    let orientation=1;
    for(let id=firstVertex;id<vertices.length/9;id++){
      const normal=unit(sums[id-firstVertex]),p=vertices.slice(id*9,id*9+3),dot=normal.reduce((s,v,a)=>s+v*(p[a]-centre[a]),0);
      if(Math.abs(dot)>.001){orientation=Math.sign(dot);break;}
    }
    for(let id=firstVertex;id<vertices.length/9;id++){
      const normal=unit(sums[id-firstVertex]).map(v=>v*orientation);vertices.splice(id*9+3,3,...normal);
    }
    if(orientation<0)for(let i=firstIndex;i<indices.length;i+=3)[indices[i+1],indices[i+2]]=[indices[i+2],indices[i+1]];
  }
  function whaleFluke(){
    // Head is -Z. The peduncle joins the leading centre of one continuous
    // horizontal foil; both pointed tips sweep aft of the V-shaped notch.
    // The former pair of rounded lobes swept toward the head instead.
    const span=3.45,stations=28,sections=12,colour=[.045,.065,.077];
    const point=(s,theta)=>{
      const u=Math.abs(s),leading=5.72+1.73*Math.pow(u,1.1);
      const serration=.025*Math.sin(u*Math.PI*18)*Math.sin(u*Math.PI);
      const trailing=7.45-.85*Math.pow(1-u,4)+serration;
      const chord=(trailing-leading)*.5,thickness=.15*Math.sqrt(Math.max(0,1-u*u));
      return [s*span,-.22+.025*u*u+thickness*Math.sin(theta),(leading+trailing)*.5+chord*Math.cos(theta)];
    };
    const flukeUV=p=>[.59+clamp01((p[2]-5.72)/1.8)*.37,.52+clamp01(Math.abs(p[0])/span)*.42];
    const first=vertices.length/9,pL=point(-1,0),left=add(pL,[-1,0,0],colour,flukeUV(pL));
    for(let station=1;station<stations;station++){
      const s=station/stations*2-1;
      for(let section=0;section<sections;section++){
        const theta=section/sections*Math.PI*2,p=point(s,theta),eps=.0001;
        const before=point(s-eps,theta),after=point(s+eps,theta),a=point(s,theta-eps),b=point(s,theta+eps);
        const u=after.map((v,i)=>v-before[i]),v=b.map((q,i)=>q-a[i]);
        add(p,unit([u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]]),colour,flukeUV(p));
      }
    }
    const pR=point(1,0),right=add(pR,[1,0,0],colour,flukeUV(pR)),ring=first+1;
    for(let section=0;section<sections;section++){
      const next=(section+1)%sections;indices.push(left,ring+section,ring+next);
      for(let station=0;station<stations-2;station++){
        const a=ring+station*sections+section,b=a+sections,c=ring+station*sections+next,d=c+sections;
        indices.push(a,b,c,c,b,d);
      }
      const end=ring+(stations-2)*sections;indices.push(end+section,right,end+next);
    }
  }
  if(whale){
    fin([[0,1.04,1.4],[0,1.74,1.85],[0,1.95,2.35],[0,1.46,2.55],[0,.9,2.9]],0,.14,[.04,.055,.063],{u0:.04,u1:.28,v0:.52,v1:.94,coord:p=>[p[2],-p[1]]});
    for(const side of [-1,1]){
      fin([[side*1.35,-.25,-2.5],[side*2.1,-.32,-2.05],[side*3.6,-.58,-.4],[side*4.9,-.78,.95],[side*5.05,-.88,1.4],
        [side*4.65,-.9,1.6],[side*3.5,-.68,.98],[side*1.35,-.47,-.75]],1,.12,[.13,.16,.17],{u0:.31,u1:.56,v0:.52,v1:.94,coord:p=>[p[2],Math.abs(p[0])]});
    }
    whaleFluke();
  }else{
    // Lower atlas row (v in [0.52, 0.95]): non-overlapping islands for 1st dorsal, pectoral, caudal, 2nd dorsal, pelvic fins.
    fin([[0,.45,-.55],[0,1.25,-.15],[0,1.45,.20],[0,.66,.33],[0,.40,.74]],0,.055,[.075,.105,.12],{u0:.04,u1:.28,v0:.52,v1:.94,coord:p=>[p[2],-p[1]]});
    fin([[0,.21,1.25],[0,.53,1.40],[0,.62,1.57],[0,.22,1.72]],0,.025,[.075,.105,.12],{u0:.85,u1:.96,v0:.52,v1:.72,coord:p=>[p[2],-p[1]]});
    fin([[0,-.10,1.98],[0,.62,2.33],[0,1.28,2.85],[0,1.20,3.02],[0,.20,2.61],[0,-.09,2.42],
      [0,-.76,2.82],[0,-.91,2.73],[0,-.55,2.19]],0,.045,[.075,.105,.12],{u0:.59,u1:.82,v0:.52,v1:.95,coord:p=>[p[2],-p[1]]});
    for(const side of [-1,1]){
      fin([[side*.46,-.18,-.75],[side*1.05,-.28,-.15],[side*1.75,-.38,.6],[side*1.52,-.40,.73],[side*.49,-.29,.22]],1,.045,[.085,.115,.125],{u0:.31,u1:.56,v0:.52,v1:.94,coord:p=>[p[2],Math.abs(p[0])]});
      fin([[side*.28,-.33,.95],[side*.65,-.46,1.40],[side*.3,-.4,1.43]],1,.03,[.085,.115,.125],{u0:.85,u1:.96,v0:.76,v1:.94,coord:p=>[p[2],Math.abs(p[0])]});
      for(let gill=0;gill<5;gill++){
        const z=-1.25+gill*.12,[w,h,y]=sample(z),x=side*(w+.005),dark=[.028,.043,.048];
        const g0=[x,y+h*.35,z],g1=[x,y-h*.45,z+.04],g2=[x,y-h*.45,z+.065],g3=[x,y+h*.35,z+.025];
        const u0=pointBodyUV(g0),u1=pointBodyUV(g1),u2=pointBodyUV(g2),u3=pointBodyUV(g3);
        tri(g0,g1,g2,dark,u0,u1,u2);
        tri(g0,g2,g3,dark,u0,u2,u3);
      }
    }
  }
  // Eyes remain animal-scale; no cartoon smile or human expression.
  for(const side of [-1,1]){
    const z=whale?-4.8:-1.8,[w,h,y]=sample(z),eye=[side*w*.97,y+h*.12,z],radius=whale?.065:.033,eyeUV=pointBodyUV(eye);
    for(let i=0;i<10;i++){const a=i*Math.PI/5,b=(i+1)*Math.PI/5;
      const pa=[eye[0]+side*.013,eye[1]+Math.sin(a)*radius,eye[2]+Math.cos(a)*radius];
      const pb=[eye[0]+side*.013,eye[1]+Math.sin(b)*radius,eye[2]+Math.cos(b)*radius];
      tri(eye,pa,pb,[.006,.009,.01],eyeUV,pointBodyUV(pa),pointBodyUV(pb));}
    const start=whale?-6.63:-2.1,end=whale?-3.1:-1.1,segments=whale?28:14;
    for(let i=0;i<segments;i++){
      const za=start+(end-start)*i/segments,zb=start+(end-start)*(i+1)/segments;
      const point=(z,dy)=>{const[w,h,y]=sample(z),level=whale?-.22:-.50;return [side*(w*Math.sqrt(1-level*level)+.008),y+h*level+dy,z];};
      const half=whale?.018:.009;
      const p0=point(za,-half),p1=point(zb,-half),p2=point(zb,half),p3=point(za,half);
      const u0=pointBodyUV(p0),u1=pointBodyUV(p1),u2=pointBodyUV(p2),u3=pointBodyUV(p3);
      tri(p0,p1,p2,[.013,.021,.025],u0,u1,u2);tri(p0,p2,p3,[.013,.021,.025],u0,u2,u3);
    }
  }
  if(whale)for(const side of [-1,1]){
    // Paired baleen-whale blowholes sit on the head where the exhalation begins.
    const z=-3.6,[w,h,y]=sample(z),x=side*.15,top=y+h*Math.sqrt(1-x*x/(w*w));
    const centre=[x,top+.022,z],lip=[.047,.065,.073],dark=[.005,.009,.011],cUV=pointBodyUV(centre);
    for(let i=0;i<12;i++){
      const a=i*Math.PI/6,b=(i+1)*Math.PI/6;
      const point=(angle,scale,lift)=>{const px=x+Math.cos(angle)*.072*scale,pz=z+Math.sin(angle)*.18*scale,[pw,ph,py]=sample(pz);
        return [px,py+ph*Math.sqrt(1-px*px/(pw*pw))+lift,pz];};
      const a1=point(a,1,.023),b1=point(b,1,.023),a2=point(a,1.35,.012),b2=point(b,1.35,.012);
      const ua1=pointBodyUV(a1),ub1=pointBodyUV(b1),ua2=pointBodyUV(a2),ub2=pointBodyUV(b2);
      tri(centre,a1,b1,dark,cUV,ua1,ub1);
      tri(a1,a2,b2,lip,ua1,ua2,ub2);
      tri(a1,b2,b1,lip,ua1,ub2,ub1);
    }
  }
  return {vertices:new Float32Array(vertices),uvs:new Float32Array(uvs),indices:new Uint32Array(indices)};
}
