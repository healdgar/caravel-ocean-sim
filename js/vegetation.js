// Copyright (c) 2026 Six Cailloux, LLC. MIT.
// Seeded vegetation and authored ground cover. Trees are the forest's (js/forest-scenery.js).
const random = initial => {
  let seed=initial>>>0;
  return ()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
};
export function vegetationProbability(mask,size,u,v){
  if(!mask)return 1;
  const x=Math.max(0,Math.min(size-1,Math.floor(u*size))),y=Math.max(0,Math.min(size-1,Math.floor(v*size)));
  return mask[y*size+x]/255;
}
export function seedVegetation(region,sampleHeight,mask){
  const rand=random(region.vegetationSeed??47231),out=[];
  // Candidate identities and dimensions never depend on a camera or detail tier.
  for(let id=0;id<(region.vegetationCandidates??36000);id++){
    const u=rand(),v=rand(),density=rand(),shape=rand(),radius=3.2+rand()*4.4,height=8+rand()*10;
    const x=region.x+(u-.5)*region.span,z=region.z+(v-.5)*region.span,h=sampleHeight(x,z);
    const sx=(sampleHeight(x+12,z)-sampleHeight(x-12,z))/24,sz=(sampleHeight(x,z+12)-sampleHeight(x,z-12))/24;
    const probability=vegetationProbability(mask,region.biomeSize??512,u,v);
    if(h<15||h>855||Math.hypot(sx,sz)>1.15||density>probability*.92)continue;
    out.push(x,h,z,radius,height,shape,sx,sz);
  }
  return new Float32Array(out);
}
// Authored local ground cover: the rocks lying about the land, drawn by the boulder continuum
// (js/boulder-continuum.js); its grass is the meadow's (js/meadow-grass.js). Region-resident patch bounds are
// cheap; a patch's rocks are worked out when it comes into range.
export const GROUND_COVER=Object.freeze({patchSpan:64,rocksPerPatch:56,maxExtent:5.2});
export const ROCK_ARCHETYPES=6;
export function createGroundCoverPatches(region,sampleHeight,extraHeightBounds=null){
  const span=GROUND_COVER.patchSpan,count=Math.ceil(region.span/span),patches=[];
  for(let j=0;j<count;j++)for(let i=0;i<count;i++){
    const x=region.x-region.span*.5+i*span,z=region.z-region.span*.5+j*span;let low=Infinity,high=-Infinity;
    // Patches align with the elevation lattice. Include every height vertex;
    // triangle interiors cannot leave their vertex height range.
    const divisions=Math.max(1,Math.ceil(span/(region.span/(region.size-1))));
    for(let v=0;v<=divisions;v++)for(let u=0;u<=divisions;u++){
      const h=sampleHeight(x+span*u/divisions,z+span*v/divisions);low=Math.min(low,h);high=Math.max(high,h);
    }
    const extra=extraHeightBounds?.(x,z,span);if(extra){low=Math.min(low,extra.low);high=Math.max(high,extra.high);}
    if(high<-0.6||low>855)continue;
    const id=patches.length,r=GROUND_COVER.maxExtent;
    patches.push({id,seed:(region.vegetationSeed??47231)^Math.imul(i+1,73856093)^Math.imul(j+1,19349663),x,z,ids:[id],
      centre:[x+span*.5,(low+high)*.5,z+span*.5],radius:Math.hypot(span*.5+r,(high-low)*.5+r,span*.5+r),instances:null});
  }
  return patches;
}
export function rockArchetypeFromSeed(seed,group=seed>.5?1:0){
  const f=seed*17.31+(group&1)*.5;
  return Math.max(0,Math.min(ROCK_ARCHETYPES-1,Math.floor((f-Math.floor(f))*ROCK_ARCHETYPES)));
}
// A patch's rocks, in two groups by their seed: root x, y, z, radius, height, seed and the ground's slope x, z.
export function groundCoverInstances(patch,sampleHeight,mayLieAt=null,rockinessAt=null,arid=false){
  if(patch.instances)return patch.instances;
  const rand=random(patch.seed),groups=[[],[]],span=GROUND_COVER.patchSpan;
  // Quick corner/center check: only spend waterline retries on patches that actually cross the coastal rim (-4..+14 m)
  const hC=sampleHeight(patch.x+span*.5,patch.z+span*.5);
  const h00=sampleHeight(patch.x,patch.z),h10=sampleHeight(patch.x+span,patch.z);
  const h01=sampleHeight(patch.x,patch.z+span),h11=sampleHeight(patch.x+span,patch.z+span);
  const patchHasCoast=Math.min(hC,h00,h10,h01,h11)<7.5&&Math.max(hC,h00,h10,h01,h11)>-2.0;
  for(let i=0;i<GROUND_COVER.rocksPerPatch;i++){
    let u=rand(),v=rand();
    const density=rand(),seed=rand(),size=rand(),tall=rand();
    let x=patch.x+u*span,z=patch.z+v*span,h=sampleHeight(x,z);
    const coastalSlot=i>=23;
    if(coastalSlot){
      if(!patchHasCoast)continue;
      // Physical 3D coastal bedrock slabs & glacial erratic boulders along rocky headlands (-0.85 m .. +5.6 m).
      // Retry up to 6 deterministic samples inside a coastal patch so rocky headlands armor densely with real 3D rock!
      const isSlab=i>=39;
      const maxH=isSlab?5.6:3.8;
      let placed=false;
      for(let attempt=0;attempt<6;attempt++){
        if(attempt>0){u=rand();v=rand();x=patch.x+u*span;z=patch.z+v*span;h=sampleHeight(x,z);}
        if(h<-0.85||h>maxH||(mayLieAt&&!mayLieAt(x,z)))continue;
        const rocky=rockinessAt?rockinessAt(x,z):-1;
        if(rocky>=0&&rocky<(isSlab?0.26:0.18))continue;
        placed=true;break;
      }
      if(!placed)continue;
      const sx=(sampleHeight(x+.5,z)-sampleHeight(x-.5,z)),sz=(sampleHeight(x,z+.5)-sampleHeight(x,z-.5)),slope=Math.hypot(sx,sz);
      const rocky=rockinessAt?rockinessAt(x,z):-1;
      const maxCoastalSlope=isSlab?0.78:0.90;
      if(rocky>=0){
        if(rocky<0.18||slope>maxCoastalSlope)continue;
        const prob=Math.min(0.98,0.42+rocky*0.56+slope*0.22);
        if(density>prob)continue;
      }else{
        if(slope<0.18||slope>maxCoastalSlope||density>0.55+slope*0.35)continue;
      }
      const whaleback=isSlab?1.82:1.08;
      const radius=Math.min(4.85,(0.95+size*2.25)*whaleback);
      const height=Math.min(2.45,Math.max(0.44,radius*(isSlab?(0.20+tall*0.18):(0.40+tall*0.28))));
      groups[seed>.5?1:0].push(x,h-(isSlab?0.28:0.16),z,radius,height,seed,sx,sz);
      continue;
    }
    if(h<4.5||h>855||(mayLieAt&&!mayLieAt(x,z)))continue;
    const sx=(sampleHeight(x+.5,z)-sampleHeight(x-.5,z)),sz=(sampleHeight(x,z+.5)-sampleHeight(x,z-.5)),slope=Math.hypot(sx,sz);
    if(slope>1.75)continue;
    if(i<5){
      // Habitat 1: Scattered woodland/pasture fieldstones, or desert wind-scoured rock slabs protruding through sand
      const prob=arid?(0.48+slope*0.42):(0.38+slope*0.34);
      if(h<5||density>prob)continue;
      const radius=arid?(0.85+size*2.35):(0.58+size*1.65);
      const height=Math.min(2.25,Math.max(0.34,radius*(arid?(0.30+tall*0.24):(0.38+tall*0.28))));
      groups[seed>.5?1:0].push(x,h-(arid?0.18:0),z,radius,height,seed,sx,sz);
    }else if(i<13){
      // Habitat 2: Highland crags & bedrock tor outcrops on steep hillsides, dune crests & desert rocky ridges
      const minSlope=arid?0.13:0.24;
      if(h<(arid?8:12)||slope<minSlope||slope>1.65)continue;
      const prob=Math.min(0.92,(arid?0.36:0.22)+(slope-minSlope)*(arid?0.95:0.82));
      if(density>prob)continue;
      const radius=Math.min(4.8,1.65+size*(arid?3.05:2.75)),height=Math.min(2.85,Math.max(0.75,radius*(0.32+tall*0.28)));
      groups[seed>.5?1:0].push(x,h-(arid?0.22:0),z,radius,height,seed,sx,sz);
    }else{
      // Habitat 3: Cliff-toe talus & scree boulder aprons below escarpments and rocky slopes
      if(slope<0.34||slope>1.72)continue;
      const prob=Math.min(0.92,0.18+(slope-0.34)*0.90);
      if(density>prob)continue;
      const radius=0.68+size*1.85,height=Math.min(2.10,Math.max(0.38,radius*(0.42+tall*0.28)));
      groups[seed>.5?1:0].push(x,h,z,radius,height,seed,sx,sz);
    }
  }
  patch.instances=groups.map(data=>new Float32Array(data));return patch.instances;
}
