// Procedural bottlenose proportions, metres. Returns stride-9 vertices [p3, n3, rgb3],
// separate stride-2 non-overlapping bilateral UV atlas coordinates [u, v], and triangle indices.
export function createDolphinMesh(){
  const vertices=[],uvs=[],indices=[];
  const clamp01=x=>x<0?0:x>1?1:x;
  const add=(p,n,color,uv)=>{const k=vertices.length/9;vertices.push(...p,...n,...color);uvs.push(uv[0],uv[1]);return k;};
  const normal=(a,b,c)=>{const u=b.map((v,i)=>v-a[i]),v=c.map((q,i)=>q-a[i]),n=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]],l=Math.hypot(...n)||1;return n.map(q=>q/l);};
  const tri=(a,b,c,color,uva,uvb,uvc)=>{const n=normal(a,b,c),k=add(a,n,color,uva);add(b,n,color,uvb);add(c,n,color,uvc);indices.push(k,k+1,k+2);};
  const profile=[[-1.58,.012,-.045],[-1.48,.065,-.035],[-1.19,.095,-.02],[-1.08,.19,.045],[-.9,.30,.065],[-.6,.36,.025],[-.15,.365,0],[.3,.29,-.035],[.75,.15,-.075],[1.12,.065,-.10],[1.4,.025,-.10]];
  const zMin=profile[0][0],zMax=profile.at(-1)[0],zSpan=zMax-zMin;
  const sample=z=>{let k=0;while(k<profile.length-2&&profile[k+1][0]<z)k++;const a=profile[k],b=profile[k+1],t=(z-a[0])/(b[0]-a[0]);return [a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t,(b[1]-a[1])/(b[0]-a[0]),(b[2]-a[2])/(b[0]-a[0])];};
  // Upper atlas band (u in [0.04, 0.96], v in [0.06, 0.52]): arc-length unwrapped bilateral body profile
  // (snout left -> tail stock right; dorsal ridge v=0.06, flank midline v=0.29, pale belly v=0.52).
  const bodyUV=(z,sinTheta)=>{
    const phi=Math.asin(Math.max(-1,Math.min(1,sinTheta)))/(Math.PI*.5);
    return [.04+clamp01((z-zMin)/zSpan)*.92,.29-phi*.23];
  };
  const pointBodyUV=p=>{
    const [radius,yc]=sample(p[2]);
    return bodyUV(p[2],(p[1]-yc)/Math.max(radius*.9,1e-4));
  };
  const rings=44,sectors=24;
  for(let r=0;r<=rings;r++){
    const z=zMin+r/rings*zSpan,[radius,y,dr,dy]=sample(z);
    for(let s=0;s<=sectors;s++){
      const theta=s/sectors*Math.PI*2,x=Math.cos(theta),v=Math.sin(theta),n=[x,v,-dr-v*dy],length=Math.hypot(...n);
      const belly=Math.max(0,Math.min(1,(-v-.05)/.8)),side=Math.max(0,1-Math.abs(v))*.025;
      add([x*radius,y+v*radius*.9,z],n.map(q=>q/length),[.095+belly*.25+side,.13+belly*.27+side,.155+belly*.27+side],bodyUV(z,v));
    }
  }
  for(let r=0;r<rings;r++)for(let s=0;s<sectors;s++){const a=r*(sectors+1)+s,b=a+sectors+1;indices.push(a,a+1,b,a+1,b+1,b);}
  // Close the narrow tail stock inside the fluke root; an uncapped tube leaves
  // a visible hole when the flukes are viewed from astern during an upstroke.
  const [tailZ,tailRadius,tailY]=profile.at(-1);
  for(let s=0;s<sectors;s++){
    const a=s/sectors*Math.PI*2,b=(s+1)/sectors*Math.PI*2;
    const pa=[Math.cos(a)*tailRadius,tailY+Math.sin(a)*tailRadius*.9,tailZ];
    const pb=[Math.cos(b)*tailRadius,tailY+Math.sin(b)*tailRadius*.9,tailZ];
    tri([0,tailY,tailZ],pa,pb,[.095,.13,.155],bodyUV(tailZ,0),bodyUV(tailZ,Math.sin(a)),bodyUV(tailZ,Math.sin(b)));
  }
  function fin(outline,axis,thickness,color,uvBox){
    // Mirroring a fin also reverses its winding. Keep both skins outward so
    // lighting agrees across the port/starboard flukes and pectoral fins.
    const centre=[0,0,0];for(const p of outline)for(let j=0;j<3;j++)centre[j]+=p[j]/outline.length;
    if(normal(centre,outline[0],outline[1])[axis]<0)outline=[...outline].reverse();
    const {u0,u1,v0,v1,coord}=uvBox;
    const pts=[centre,...outline].map(coord);
    const loU=Math.min(...pts.map(q=>q[0])),hiU=Math.max(...pts.map(q=>q[0]));
    const loV=Math.min(...pts.map(q=>q[1])),hiV=Math.max(...pts.map(q=>q[1]));
    const spanU=Math.max(hiU-loU,1e-5),spanV=Math.max(hiV-loV,1e-5);
    const finUV=p=>{const [cu,cv]=coord(p);return [u0+clamp01((cu-loU)/spanU)*(u1-u0),v0+clamp01((cv-loV)/spanV)*(v1-v0)];};
    for(const side of [-1,1])for(let i=0;i<outline.length;i++){
      const c=[...centre],a=[...outline[i]],b=[...outline[(i+1)%outline.length]];
      c[axis]+=side*thickness;a[axis]+=side*thickness*.12;b[axis]+=side*thickness*.12;
      if(side<0)tri(c,b,a,color,finUV(c),finUV(b),finUV(a));else tri(c,a,b,color,finUV(c),finUV(a),finUV(b));
    }
    for(let i=0;i<outline.length;i++){
      const j=(i+1)%outline.length,a=[...outline[i]],b=[...outline[j]],c=[...b],d=[...a];
      a[axis]-=thickness*.12;b[axis]-=thickness*.12;c[axis]+=thickness*.12;d[axis]+=thickness*.12;
      const ua=finUV(a),ub=finUV(b),uc=finUV(c),ud=finUV(d);
      tri(a,b,c,color,ua,ub,uc);tri(a,c,d,color,ua,uc,ud);
    }
  }
  // Lower atlas row (v in [0.60, 0.94]): dedicated non-overlapping islands for dorsal, pectoral, and tail fluke.
  fin([[0,.27,-.2],[0,.6,-.015],[0,.83,.17],[0,.82,.25],[0,.46,.32],[0,.24,.55]],0,.055,[.10,.14,.16],{u0:.05,u1:.34,v0:.60,v1:.94,coord:p=>[p[2],-p[1]]});
  for(const side of [-1,1]){
    fin([[side*.25,-.035,-.55],[side*.47,-.08,-.39],[side*.87,-.26,.04],[side*.96,-.29,.19],[side*.68,-.17,.17],[side*.29,-.06,-.15]],1,.025,[.105,.14,.16],{u0:.38,u1:.66,v0:.60,v1:.94,coord:p=>[p[2],Math.abs(p[0])]});
    // The nose points toward -Z: fluke tips sweep aft (+Z), with the notch
    // opening aft between the lobes. Embed the leading root in the peduncle.
    // Span .75 m / body 3.11 m, sweep ~36 degrees: T. truncatus measurements
    // average .61 m / 2.59 m and 35 degrees (PLOS ONE, Table 4):
    // https://doi.org/10.1371/journal.pone.0255464
    fin([[0,-.10,1.20],[side*.075,-.10,1.20],[side*.195,-.10,1.25],[side*.307,-.10,1.36],[side*.375,-.10,1.47],[side*.315,-.10,1.53],[side*.167,-.10,1.50],[side*.035,-.10,1.43],[0,-.10,1.40]],1,.018,[.115,.15,.17],{u0:.70,u1:.96,v0:.60,v1:.94,coord:p=>[p[2],Math.abs(p[0])]});
    // Small eyes and a restrained mouth seam; do not sculpt a human smile.
    const eye=[side*.286,.105,-.91],eyeRadius=.028,eyeUV=pointBodyUV(eye);
    for(let i=0;i<8;i++){
      const a=i*Math.PI/4,b=(i+1)*Math.PI/4;
      const pa=[eye[0]+side*.008,eye[1]+Math.sin(a)*eyeRadius,eye[2]+Math.cos(a)*eyeRadius];
      const pb=[eye[0]+side*.008,eye[1]+Math.sin(b)*eyeRadius,eye[2]+Math.cos(b)*eyeRadius];
      tri(eye,pa,pb,[.008,.012,.013],eyeUV,pointBodyUV(pa),pointBodyUV(pb));
    }
    for(let i=0;i<10;i++){
      const za=-1.48+i*.048,zb=za+.048,ra=sample(za)[0]*.97,rb=sample(zb)[0]*.97;
      const p0=[side*ra,-.054,za],p1=[side*rb,-.054,zb],p2=[side*rb,-.06,zb],p3=[side*ra,-.06,za];
      const u0=pointBodyUV(p0),u1=pointBodyUV(p1),u2=pointBodyUV(p2),u3=pointBodyUV(p3);
      tri(p0,p1,p2,[.035,.045,.05],u0,u1,u2);
      tri(p0,p2,p3,[.035,.045,.05],u0,u2,u3);
    }
  }
  return {vertices:new Float32Array(vertices),uvs:new Float32Array(uvs),indices:new Uint32Array(indices)};
}
