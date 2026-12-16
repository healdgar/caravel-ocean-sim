import { VESSEL_RIG, CANVAS_OPTICS } from './vessel.js';

// The bake is this many times coarser than the shadow maps it reads.
export const SEA_SHADOW_REDUCTION = 4;
export const SEA_SHADOW_LEVELS = 7;
const SEA_SHADOW_HEIGHT_RANGE_M = 64;
export const SHADOW_FRAME = /* wgsl */ `
// texel.xy is one texel's size in metres. texel.z is 1 for the land's map, whose texels are too coarse
// for a penumbra's blocker search.
struct ShadowFrame { lightView:mat4x4f, origin:vec4f, sun:vec4f, texel:vec4f };
`;

// What the land's canvas map lets through to a receiver of the land's map in its group 0 (js/shadows.js
// createLandShadows: the square canvas map packed row by row in a storage buffer, each texel what its canvas lets
// through and that canvas's depth, so it takes none of a receiver's sampled textures): white where no canvas stands
// between the receiver and the light, else what the canvas lets through, as a vessel's own map gives it
// (vesselShadow), its four texels weighed as a bilinear comparison weighs them. `uv` and `depth` are the receiver's
// place in the map.
export const LAND_CLOTH_SHADOW = /* wgsl */ `
@group(0) @binding(24) var<storage,read> landCanvasShadow:array<vec2u>;
fn landClothSample2x2(uv:vec2f,depth:f32,side:i32,base:i32)->vec3f {
  let texel=uv*f32(side)-0.5;let cell=vec2i(floor(texel));let phase=fract(texel);
  var light=vec3f(0.0);
  for(var corner=0;corner<4;corner++){
    let step=vec2i(corner&1,corner>>1u);
    let weight=select(1.0-phase.x,phase.x,step.x==1)*select(1.0-phase.y,phase.y,step.y==1);
    let at=clamp(cell+step,vec2i(0),vec2i(side-1));
    let cloth=landCanvasShadow[base+at.y*side+at.x];
    light+=select(vec3f(1.0),unpack4x8unorm(cloth.x).rgb,bitcast<f32>(cloth.y)<depth)*weight;
  }
  return light;
}
fn landClothShadow(uv:vec2f,depth:f32)->vec3f {
  let count=arrayLength(&landCanvasShadow);
  if(count<=1u){return vec3f(1.0);}
  let side=i32(landCanvasShadow[0].x);
  if(side<=0||count<u32(1+side*side)){return vec3f(1.0);}
  return landClothSample2x2(uv,depth,side,1);
}
// High-resolution near-cascade cloth shadow (C1-smooth 3x3 quadratic B-spline PCF over 9 L1-cached
// storage reads, zero extra sampled textures) for crisp, stair-step-free flag and sail shadows on
// nearby trade vessels, decks, and harbor masonry.
fn landNearClothShadow(uv:vec2f,depth:f32)->vec3f {
  let count=arrayLength(&landCanvasShadow);
  if(count<=1u){return vec3f(1.0);}
  let hdr=landCanvasShadow[0];
  let side=i32(hdr.x);
  if(hdr.y==0u||side<=0||count<u32(1+side*side*2)){return vec3f(1.0);}
  let base=1+side*side;
  let p=uv*f32(side);
  let c=vec2i(floor(p));
  let t=fract(p)-0.5;
  let wx=vec3f(0.5*(0.5-t.x)*(0.5-t.x),0.75-t.x*t.x,0.5*(0.5+t.x)*(0.5+t.x));
  let wy=vec3f(0.5*(0.5-t.y)*(0.5-t.y),0.75-t.y*t.y,0.5*(0.5+t.y)*(0.5+t.y));
  let hi=vec2i(side-1);
  var light=vec3f(0.0);
  for(var oy=-1;oy<=1;oy++){
    let row=clamp(c.y+oy,0,hi.y)*side+base;
    let wyi=wy[oy+1];
    for(var ox=-1;ox<=1;ox++){
      let cloth=landCanvasShadow[row+clamp(c.x+ox,0,hi.x)];
      light+=select(vec3f(1.0),unpack4x8unorm(cloth.x).rgb,bitcast<f32>(cloth.y)<depth)*(wx[ox+1]*wyi);
    }
  }
  return light;
}
`;

export const SHADOW_CAST = SHADOW_FRAME + VESSEL_RIG + CANVAS_OPTICS + /* wgsl */ `
@group(0) @binding(0) var<uniform> hull:Hull;
@group(0) @binding(1) var<uniform> SH:ShadowFrame;
@group(0) @binding(2) var<storage,read> moisture:array<vec2f>;
@group(0) @binding(3) var<storage,read> wetLookup:array<u32>;
struct ShadowVertex {
  @builtin(position) position:vec4f,
  @location(0) normal:vec3f,
  @location(1) uv:vec2f,
  @location(2) @interpolate(flat) material:u32,
  @location(3) wet:f32,
};
@vertex fn vs(@location(0) position:vec3f,@location(1) normal:vec3f,@location(2) material:f32,@location(3) uv:vec2f,@builtin(vertex_index) index:u32)->ShadowVertex {
  let rig=rigVertex(position,normal,material,uv);
  var out:ShadowVertex;
  out.position=SH.lightView*vec4f(rotateHull(rig.position*rig.scale),1.0);
  out.normal=normalize(rotateHull(rig.normal/rig.scale));out.uv=uv;out.material=u32(material);out.wet=moisture[wetLookup[index]].x;
  return out;
}
@fragment fn solidFS(){}
@fragment fn canvasFS(in:ShadowVertex)->@location(0) vec4f {
  return vec4f(canvasTransmission(canvasThickness(in.uv,in.material)*canvasWetDepth(in.wet),abs(dot(normalize(in.normal),SH.sun.xyz))),1.0);
}
`;

// Separate solid and cloth depths prevent translucent sails becoming opaque
// blockers. Only direct solar light is shadowed; sky and reflections remain.
const SHADOW_SAMPLE_BASE = SHADOW_FRAME + /* wgsl */ `
@group(1) @binding(0) var<uniform> SH:ShadowFrame;
@group(1) @binding(1) var solidShadow:texture_depth_2d;
@group(1) @binding(2) var shadowCompare:sampler_comparison;
@group(1) @binding(3) var canvasShadow:texture_depth_2d;
@group(1) @binding(4) var canvasFilter:texture_2d<f32>;
@group(1) @binding(5) var shadowLinear:sampler;
// The widest tent that still needs only two taps along each axis.
const LAND_SHADOW_TENT_TEXELS=1.5;
struct ShadowTentAxis {position:vec2f,weight:vec2f};
fn shadowTentIntegral(x:f32,radius:f32)->f32 {
  let q=clamp(x,-radius,radius);
  if(q<=0.0){return .5*(q+radius)*(q+radius);}
  return radius*radius-.5*(radius-q)*(radius-q);
}
// Integrate a tent (radius <= 1.5 texels) over each depth texel, pairing adjacent texel weights
// into two bilinear comparison fetches per axis (2x2 = 4 taps total; pair 2 is identically zero
// since floor(pixel - radius) + 4 - pixel > 1.5 >= radius).
fn shadowTentAxis(uv:f32,size:f32,radius:f32)->ShadowTentAxis {
  let pixel=uv*size;let base=floor(pixel-radius);
  let invR2=1.0/(radius*radius);
  let a0=shadowTentIntegral(base+1.0-pixel,radius)-shadowTentIntegral(base-pixel,radius);
  let b0=shadowTentIntegral(base+2.0-pixel,radius)-shadowTentIntegral(base+1.0-pixel,radius);
  let s0=max(a0+b0,0.0);
  let a1=shadowTentIntegral(base+3.0-pixel,radius)-shadowTentIntegral(base+2.0-pixel,radius);
  let b1=shadowTentIntegral(base+4.0-pixel,radius)-shadowTentIntegral(base+3.0-pixel,radius);
  let s1=max(a1+b1,0.0);
  return ShadowTentAxis(
    vec2f((base+0.5+b0/max(s0,.000001))/size,(base+2.5+b1/max(s1,.000001))/size),
    vec2f(s0,s1)*invR2
  );
}
fn shadowCanvasTransmission(sample:vec4f)->vec3f {
  // RGB is coverage-premultiplied by rasterization/filtering. White clear plus
  // a second visibility blend would attenuate the edge's coverage twice.
  return select(vec3f(1),clamp(sample.rgb/max(sample.a,.000001),vec3f(0),vec3f(1)),sample.a>.000001);
}
fn vesselShadow(world:vec3f,normal:vec3f)->vec3f {
  if(SH.origin.w<0.5){return vec3f(1);}
  // People and goods ashore read the land's map with this. Its texels are too coarse to resolve a
  // penumbra, so they skip the blocker search and take the four taps a tent of fixed width needs, of
  // the solid map and the canvas's, as a ship's own map does. A ship's own map keeps the full filter.
  let isLand=SH.texel.z>0.5;
  let nl=dot(normal,SH.sun.xyz);
  // Keep normal-offset bias outward past the grazing terminator (nl >= -0.12) so curved surfaces never flip
  // discontinuously into self-shadow striping right at dot(n, sun) == 0.
  let facing=select(-1.0,1.0,nl>=-0.12);
  let landTex=max(SH.texel.x,0.08);
  let offset=normal*facing*select(0.008,landTex*0.35,isLand)+SH.sun.xyz*select(0.006,landTex*0.25,isLand);
  let p=SH.lightView*vec4f(world-SH.origin.xyz+offset,1.0);
  let uv=p.xy*vec2f(0.5,-0.5)+0.5;
  if(any(uv<vec2f(0)) || any(uv>vec2f(1)) || p.z<0.0){return vec3f(1);}
  let dim=vec2i(textureDimensions(solidShadow));
  let texel=uv*vec2f(dim)-.5;let cell=vec2i(floor(texel));let phase=fract(texel);
  var blockerSum=0.0;var blockerWeight=0.0;
  for(var corner=0u;corner<4u&&!isLand;corner++){
    let step=vec2i(i32(corner&1u),i32(corner>>1u));let at=clamp(cell+step,vec2i(0),dim-1);
    let weight=select(1.0-phase.x,phase.x,step.x==1)*select(1.0-phase.y,phase.y,step.y==1);
    let depth=min(textureLoad(solidShadow,at,0),textureLoad(canvasShadow,at,0));
    // Smooth cutoff avoids binary penumbra-radius jumps on grazing mast/deck contacts.
    let bW=weight*smoothstep(0.00001,0.00012,p.z-depth);
    blockerSum+=depth*bW;blockerWeight+=bW;
  }
  let blocker=select(p.z,blockerSum/max(blockerWeight,.000001),blockerWeight>.000001);
  // Solar angular radius grows the penumbra with receiver distance. The cap
  // bounds the nine-tap filter cost and prevents thin rigging washing out.
  let distance=max(p.z-blocker,0.0)*SH.sun.w;
  let radius=select(clamp(distance*0.004675/SH.texel.xy,vec2f(1.5),vec2f(6.0)),vec2f(LAND_SHADOW_TENT_TEXELS),isLand);
  let tentRadius=min(radius,vec2f(1.5));let spread=max(radius/1.5,vec2f(1));
  let horizontal=shadowTentAxis(uv.x,f32(dim.x),tentRadius.x);
  let vertical=shadowTentAxis(uv.y,f32(dim.y),tentRadius.y);
  let reference=min(p.z-select(0.00002,max(0.08,landTex*0.85)/max(SH.sun.w,1.0),isLand),0.99999);
  let span=SH.texel.xy*vec2f(dim);
  let right=vec3f(SH.lightView[0].x,SH.lightView[1].x,SH.lightView[2].x)*span.x*0.5;
  let up=vec3f(SH.lightView[0].y,SH.lightView[1].y,SH.lightView[2].y)*span.y*0.5;
  let denominator=facing*max(abs(nl),0.14)*SH.sun.w;
  let slope=vec2f(dot(normal,right),-dot(normal,up))*span/denominator;
  var result=vec3f(0);
  let invDim=1.0/vec2f(dim);
  for(var y=0u;y<2u;y++){
    let wy=vertical.weight[y];
    if(wy<=.000001){continue;}
    for(var x=0u;x<2u;x++){
      let weight=horizontal.weight[x]*wy;
      if(weight<=.000001){continue;}
      let delta=(vec2f(horizontal.position[x],vertical.position[y])-uv)*spread;let q=uv+delta;
      let samplePhase=fract(q*vec2f(dim)-.5);
      let footprintBias=dot(max(slope,vec2f(0)),samplePhase*invDim)
        +dot(max(-slope,vec2f(0)),(vec2f(1)-samplePhase)*invDim);
      let depth=min(reference+dot(slope,delta)-footprintBias,0.99999);
      let solid=textureSampleCompareLevel(solidShadow,shadowCompare,q,depth);
      if(solid<=0.001){continue;}
      let cloth=textureSampleCompareLevel(canvasShadow,shadowCompare,q,depth);
      var transmission=vec3f(1);
      if(cloth<0.999){transmission=shadowCanvasTransmission(textureSampleLevel(canvasFilter,shadowLinear,q,0.0));}
      result+=solid*mix(transmission,vec3f(1),cloth)*weight;
    }
  }
  return result;
}

`;
// Water colour comes from a volume, not an opaque receiving sheet. Integrate
// sunlight entering around a refracted view ray. The optical length and diffuse
// spread are authored approximations; this is not a full underwater ray march.
// It costs 96 texture reads, so the sea reads a baked version instead, below.
// This is the exact form, kept as the reference tests hold the behaviour to.
export const SHADOW_SAMPLE = SHADOW_SAMPLE_BASE + /* wgsl */ `
fn waterVesselShadow(world:vec3f,normal:vec3f,view:vec3f,variance:f32)->vec3f {
  if(SH.origin.w<0.5){return vec3f(1);}
  let n=normalize(mix(vec3f(0,1,0),normal,0.8));
  let eyeRay=refract(-view,n,0.75);
  let sunRay=refract(-SH.sun.xyz,n,0.75);
  // Backtrack from points along the underwater view ray to the local surface.
  let entry=eyeRay-sunRay*(dot(eyeRay,n)/min(dot(sunRay,n),-0.1));
  let tangent=normalize(vec3f(n.y,-n.x,0));
  let bitangent=cross(n,tangent);
  let spread=0.22+0.7*sqrt(clamp(variance,0.0,0.25));
  let p=SH.lightView*vec4f(world-SH.origin.xyz+n*0.008+SH.sun.xyz*0.006,1);
  let shift=SH.lightView*vec4f(entry,0);
  let tx=SH.lightView*vec4f(tangent,0);
  let ty=SH.lightView*vec4f(bitangent,0);
  // Conservative bound around all sample footprints: no extra texture reads
  // across the rest of the ocean, including just outside the shadow-map border.
  let reach=abs(shift.xyz)*5.0+(abs(tx.xyz)+abs(ty.xyz))*(0.16+5.0*spread);
  if(any(abs(p.xy)>vec2f(1)+reach.xy) || p.z+reach.z<0.0){return vec3f(1);}
  var result=vec3f(0);
  for(var i=0u;i<32u;i++){
    // Equal-probability strata of an exponential optical path (mean 1.2 m).
    let path=-log(1.0-(f32(i)+0.5)/32.0)*1.2;
    let angle=f32(i)*2.399963;
    let radius=(0.16+path*spread)*sqrt((f32(i%4u)+0.5)/4.0);
    let q=p+shift*path+(tx*cos(angle)+ty*sin(angle))*radius;
    let uv=q.xy*vec2f(0.5,-0.5)+0.5;
    if(any(uv<vec2f(0)) || any(uv>vec2f(1)) || q.z<0.0){result+=vec3f(1);continue;}
    let depth=min(q.z-0.00002,0.99999);
    let solid=textureSampleCompareLevel(solidShadow,shadowCompare,uv,depth);
    let cloth=textureSampleCompareLevel(canvasShadow,shadowCompare,uv,depth);
    let transmission=shadowCanvasTransmission(textureSampleLevel(canvasFilter,shadowLinear,uv,0.0));
    result+=solid*mix(transmission,vec3f(1),cloth);
  }
  return result/32.0;
}
// Thin waving cloth (sails and bunting) is cut coarser in the shadow map than in the view and
// bends across waves and camber. Keep solid blockers (masts, yards, shrouds, flagstaff) at full
// contact precision while weighing the canvas depth map clothSlack metres nearer the sun so a
// waving flag or billowing sail never self-shadows its own folds yet still receives translucent
// shadows cast by other sails metres away (matching tradeShadowVis in js/trade-vessels.js).
fn vesselClothShadow(world:vec3f,normal:vec3f,clothSlack:f32)->vec3f {
  if(SH.origin.w<0.5){return vec3f(1);}
  let isLand=SH.texel.z>0.5;
  let nl=dot(normal,SH.sun.xyz);
  let facing=select(-1.0,1.0,nl>=-0.12);
  let landTex=max(SH.texel.x,0.08);
  let offset=normal*facing*select(0.012,landTex*0.35,isLand)+SH.sun.xyz*select(0.008,landTex*0.25,isLand);
  let p=SH.lightView*vec4f(world-SH.origin.xyz+offset,1.0);
  let uv=p.xy*vec2f(0.5,-0.5)+0.5;
  if(any(uv<vec2f(0)) || any(uv>vec2f(1)) || p.z<0.0){return vec3f(1);}
  let dim=vec2i(textureDimensions(solidShadow));
  let texel=uv*vec2f(dim)-.5;let cell=vec2i(floor(texel));let phase=fract(texel);
  let clothDepthBias=clothSlack/max(SH.sun.w,1.0);
  var blockerSum=0.0;var blockerWeight=0.0;
  for(var corner=0u;corner<4u&&!isLand;corner++){
    let step=vec2i(i32(corner&1u),i32(corner>>1u));let at=clamp(cell+step,vec2i(0),dim-1);
    let weight=select(1.0-phase.x,phase.x,step.x==1)*select(1.0-phase.y,phase.y,step.y==1);
    let solidD=textureLoad(solidShadow,at,0);
    let canvasD=textureLoad(canvasShadow,at,0);
    let effCanvasD=select(1.0,canvasD,canvasD<p.z-clothDepthBias);
    let depth=min(solidD,effCanvasD);
    let bW=weight*smoothstep(0.00001,0.00012,p.z-depth);
    blockerSum+=depth*bW;blockerWeight+=bW;
  }
  let blocker=select(p.z,blockerSum/max(blockerWeight,.000001),blockerWeight>.000001);
  let distance=max(p.z-blocker,0.0)*SH.sun.w;
  let radius=select(clamp(distance*0.004675/SH.texel.xy,vec2f(1.5),vec2f(6.0)),vec2f(LAND_SHADOW_TENT_TEXELS),isLand);
  let tentRadius=min(radius,vec2f(1.5));let spread=max(radius/1.5,vec2f(1));
  let horizontal=shadowTentAxis(uv.x,f32(dim.x),tentRadius.x);
  let vertical=shadowTentAxis(uv.y,f32(dim.y),tentRadius.y);
  let reference=min(p.z-select(0.00002,max(0.08,landTex*0.85)/max(SH.sun.w,1.0),isLand),0.99999);
  let clothRef=min(p.z-max(clothDepthBias,select(0.08,max(0.12,landTex*4.0),isLand)/max(SH.sun.w,1.0)),0.99999);
  let span=SH.texel.xy*vec2f(dim);
  let right=vec3f(SH.lightView[0].x,SH.lightView[1].x,SH.lightView[2].x)*span.x*0.5;
  let up=vec3f(SH.lightView[0].y,SH.lightView[1].y,SH.lightView[2].y)*span.y*0.5;
  let denominator=facing*max(abs(nl),0.14)*SH.sun.w;
  let slope=vec2f(dot(normal,right),-dot(normal,up))*span/denominator;
  var result=vec3f(0);
  let invDim=1.0/vec2f(dim);
  for(var y=0u;y<2u;y++){
    let wy=vertical.weight[y];
    if(wy<=.000001){continue;}
    for(var x=0u;x<2u;x++){
      let weight=horizontal.weight[x]*wy;
      if(weight<=.000001){continue;}
      let delta=(vec2f(horizontal.position[x],vertical.position[y])-uv)*spread;let q=uv+delta;
      let samplePhase=fract(q*vec2f(dim)-.5);
      let footprintBias=dot(max(slope,vec2f(0)),samplePhase*invDim)
        +dot(max(-slope,vec2f(0)),(vec2f(1)-samplePhase)*invDim);
      let depth=min(reference+dot(slope,delta)-footprintBias,0.99999);
      let solid=textureSampleCompareLevel(solidShadow,shadowCompare,q,depth);
      if(solid<=0.001){continue;}
      let cloth=textureSampleCompareLevel(canvasShadow,shadowCompare,q,clothRef);
      var transmission=vec3f(1);
      if(cloth<0.999){transmission=shadowCanvasTransmission(textureSampleLevel(canvasFilter,shadowLinear,q,0.0));}
      result+=solid*mix(transmission,vec3f(1),cloth)*weight;
    }
  }
  return result;
}
`;

// Identical filtering, with one independently fitted footprint per ship. Array
// layers retain the same three sampled textures even in a coastal scene.
export function createSceneShadowSample(count=2){
  if(!Number.isSafeInteger(count)||count<1||count>9)throw new RangeError('Invalid fleet shadow count');
  const layers=Array.from({length:count},(_,i)=>i);
  return SHADOW_SAMPLE_BASE
  .replace(/var<uniform>\s*SH:ShadowFrame;/,'var<uniform> shadowFrames:array<ShadowFrame,'+count+'>;')
  .replaceAll('texture_depth_2d;','texture_depth_2d_array;')
  .replace(/var\s+canvasFilter:texture_2d<f32>;/,'var canvasFilter:texture_2d_array<f32>;')
  .replace(/fn vesselShadow\(world:vec3f,normal:vec3f\)->vec3f\s*\{/,'fn vesselLayerShadow(world:vec3f,normal:vec3f,layer:i32)->vec3f {\n  let SH=shadowFrames[layer];')
  .replaceAll('textureLoad(solidShadow,at,0)','textureLoad(solidShadow,at,layer,0)')
  .replaceAll('textureLoad(canvasShadow,at,0)','textureLoad(canvasShadow,at,layer,0)')
  .replaceAll('shadowCompare,q,depth','shadowCompare,q,layer,depth')
  .replaceAll('canvasFilter,shadowLinear,q,0.0','canvasFilter,shadowLinear,q,layer,0.0')
  + /* wgsl */ `
// The sea reads what sea-shadows.js baked: each ship's shadow on the sea, blurred level by level, plus an optional
// trailing layer baked from the land shadow map (trade vessels, bridges, quays, boulders, and shoreline trees).
@group(1) @binding(6) var seaShadow:texture_2d_array<f32>;
@group(1) @binding(7) var<uniform> landSeaSH:ShadowFrame;
// Metres across one texel of the baked shadow.
fn seaShadowTexelMetres(SH:ShadowFrame)->f32 {return SH.texel.x*${SEA_SHADOW_REDUCTION}.0;}
fn seaShadowUV(clip:vec2f)->vec2f {return clip*vec2f(0.5,-0.5)+0.5;}
fn seaShadowOutside(uv:vec2f)->bool {return any(uv<vec2f(0))||any(uv>vec2f(1));}
fn seaSurfaceShadowFrom(SH:ShadowFrame,world:vec3f,layer:i32,borderFade:bool)->vec3f {
  if(SH.origin.w<0.5){return vec3f(1);}
  let uv=seaShadowUV((SH.lightView*vec4f(world-SH.origin.xyz,1.0)).xy);
  if(seaShadowOutside(uv)){return vec3f(1);}
  let around=textureSampleLevel(seaShadow,shadowLinear,uv,layer,3.0);
  let blocked=1.0-dot(around.rgb,vec3f(0.33333));
  if(blocked<=0.002){return vec3f(1);}
  let height=around.a/max(blocked,0.02)*${SEA_SHADOW_HEIGHT_RANGE_M}.0;
  let mip=max(log2(max(height*0.00935/seaShadowTexelMetres(SH),1.0)),select(0.0,0.75,borderFade));
  let shd=textureSampleLevel(seaShadow,shadowLinear,uv,layer,mip).rgb;
  if(!borderFade){return shd;}
  let edge=min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  return mix(vec3f(1.0),shd,smoothstep(0.0,0.06,edge));
}
// Sun glitter on the surface. The sun is a disc, so a shadow softens with height above the water:
// a blurred level gives the height of whatever is overhead, and that picks the blur to read.
fn seaSurfaceLayerShadow(world:vec3f,layer:i32)->vec3f {
  return seaSurfaceShadowFrom(shadowFrames[layer],world,layer,false);
}
fn seaBodyShadowFrom(SH:ShadowFrame,world:vec3f,normal:vec3f,view:vec3f,variance:f32,layer:i32,borderFade:bool)->vec3f {
  if(SH.origin.w<0.5){return vec3f(1);}
  let n=normalize(mix(vec3f(0,1,0),normal,0.8));
  let eyeRay=refract(-view,n,0.75);
  let sunRay=refract(-SH.sun.xyz,n,0.75);
  let entry=eyeRay-sunRay*(dot(eyeRay,n)/min(dot(sunRay,n),-0.1));
  let spread=0.22+0.7*sqrt(clamp(variance,0.0,0.25));
  let p=(SH.lightView*vec4f(world-SH.origin.xyz,1.0)).xy;
  let shift=(SH.lightView*vec4f(entry,0.0)).xy;
  let texel=seaShadowTexelMetres(SH);
  // Equal-probability depths along an exponential optical path of mean 1.2 m.
  let paths=array<f32,4>(0.16,0.56,1.18,2.5);
  var result=vec3f(0);
  for(var i=0;i<4;i++){
    let uv=seaShadowUV(p+shift*paths[i]);
    if(seaShadowOutside(uv)){result+=vec3f(1);continue;}
    let s=textureSampleLevel(seaShadow,shadowLinear,uv,layer,log2(max(1.5*(0.16+paths[i]*spread)/texel,1.0))).rgb;
    if(borderFade){
      let edge=min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
      result+=mix(vec3f(1.0),s,smoothstep(0.0,0.06,edge));
    }else{
      result+=s;
    }
  }
  return result*0.25;
}
// Sunlight inside the water, around a refracted view ray. Each sample lies further along that ray
// and reads a blurrier level, which is the widening cone the exact integral above adds up point by point.
fn seaBodyLayerShadow(world:vec3f,normal:vec3f,view:vec3f,variance:f32,layer:i32)->vec3f {
  return seaBodyShadowFrom(shadowFrames[layer],world,normal,view,variance,layer,false);
}
fn seaSurfaceLandShadow(world:vec3f)->vec3f {
  if(textureNumLayers(seaShadow)<=${count}u){return vec3f(1.0);}
  return seaSurfaceShadowFrom(landSeaSH,world,${count},true);
}
fn seaBodyLandShadow(world:vec3f,normal:vec3f,view:vec3f,variance:f32)->vec3f {
  if(textureNumLayers(seaShadow)<=${count}u){return vec3f(1.0);}
  return seaBodyShadowFrom(landSeaSH,world,normal,view,variance,${count},true);
}
fn vesselShadow(world:vec3f,normal:vec3f)->vec3f {
  return ${layers.map(i=>'vesselLayerShadow(world,normal,'+i+')').join('*')};
}
fn waterSurfaceShadow(world:vec3f)->vec3f {
  return ${layers.map(i=>'seaSurfaceLayerShadow(world,'+i+')').join('*')}*seaSurfaceLandShadow(world);
}
fn waterVesselShadow(world:vec3f,normal:vec3f,view:vec3f,variance:f32)->vec3f {
  return ${layers.map(i=>'seaBodyLayerShadow(world,normal,view,variance,'+i+')').join('*')}*seaBodyLandShadow(world,normal,view,variance);
}
`;
}
export const SCENE_SHADOW_SAMPLE=createSceneShadowSample();
export function withSceneShadowCount(source,count){
  if(!source.includes(SCENE_SHADOW_SAMPLE))return source;
  if(source.split(SCENE_SHADOW_SAMPLE).length!==2)throw new Error('Ambiguous scene shadow sampler');
  return source.replace(SCENE_SHADOW_SAMPLE,createSceneShadowSample(count));
}

// The land shadow map (trade vessels, bridges, quays, trees) baked onto the sea plane with 2x2 sub-texel filtering
// and smooth border fade so trade ships and coastal structures cast soft, translucent-canvas shadows onto harbor water.
export const LAND_SEA_SHADOW_BAKE = SHADOW_FRAME + /* wgsl */ `
@group(0) @binding(0) var<uniform> SH:ShadowFrame;
@group(0) @binding(1) var solidShadow:texture_depth_2d;
@group(0) @binding(2) var shadowCompare:sampler_comparison;
@group(0) @binding(3) var canvasShadow:texture_depth_2d;
@group(0) @binding(4) var canvasFilter:texture_2d<f32>;
@group(0) @binding(5) var shadowLinear:sampler;
@group(0) @binding(6) var seaOut:texture_storage_2d<rgba8unorm,write>;
const SEA_LEVEL=-0.05;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
  let size=textureDimensions(seaOut);
  if(any(id.xy>=size)){return;}
  if(SH.origin.w<0.5){textureStore(seaOut,id.xy,vec4f(1.0,1.0,1.0,0.0));return;}
  let L=SH.lightView;
  let uv=(vec2f(id.xy)+0.5)/vec2f(size);
  let edge=min(min(uv.x,1.0-uv.x),min(uv.y,1.0-uv.y));
  let fade=smoothstep(0.0,0.06,edge);
  if(fade<=0.0){textureStore(seaOut,id.xy,vec4f(1.0,1.0,1.0,0.0));return;}
  let clip=(uv-0.5)*vec2f(2.0,-2.0);
  let dy=(SH.texel.w+SEA_LEVEL)-SH.origin.y;
  let rhs=clip-vec2f(L[1].x,L[1].y)*dy-vec2f(L[3].x,L[3].y);
  let det=L[0].x*L[2].y-L[2].x*L[0].y;
  var z=0.99999;
  if(abs(det)>0.000000001){
    let dx=(L[2].y*rhs.x-L[2].x*rhs.y)/det;let dz=(L[0].x*rhs.y-L[0].y*rhs.x)/det;
    z=L[0].z*dx+L[1].z*dy+L[2].z*dz+L[3].z;
  }
  // Slightly larger bias than per-vessel maps so underwater keel/bed triangles never self-shadow at sea level.
  let reference=clamp(z-0.12/max(SH.sun.w,1.0),0.0,0.99999);
  let sub=0.25/vec2f(size);
  var accum=vec3f(0.0);
  for(var oy=-1;oy<=1;oy+=2){
    for(var ox=-1;ox<=1;ox+=2){
      let q=clamp(uv+vec2f(f32(ox),f32(oy))*sub,vec2f(0.001),vec2f(0.999));
      let solid=textureSampleCompareLevel(solidShadow,shadowCompare,q,reference);
      let cloth=textureSampleCompareLevel(canvasShadow,shadowCompare,q,reference);
      let through=textureSampleLevel(canvasFilter,shadowLinear,q,0.0);
      let transmission=select(vec3f(1.0),clamp(through.rgb/max(through.a,0.000001),vec3f(0.0),vec3f(1.0)),through.a>0.000001);
      accum+=solid*mix(transmission,vec3f(1.0),cloth);
    }
  }
  let rgb=mix(vec3f(1.0),accum*0.25,fade);
  let solidDim=vec2i(textureDimensions(solidShadow));
  let clothDim=vec2i(textureDimensions(canvasShadow));
  let atS=clamp(vec2i(uv*vec2f(solidDim)),vec2i(0),solidDim-1);
  let atC=clamp(vec2i(uv*vec2f(clothDim)),vec2i(0),clothDim-1);
  let nearest=min(textureLoad(solidShadow,atS,0),textureLoad(canvasShadow,atC,0));
  let height=max(reference-nearest,0.0)*SH.sun.w*fade;
  textureStore(seaOut,id.xy,vec4f(rgb,clamp(height/${SEA_SHADOW_HEIGHT_RANGE_M}.0,0.0,1.0)));
}
`;

// One ship's shadow on the sea: colour through her canvas, and the height of whatever casts it.
export const SEA_SHADOW_BAKE = (count)=>SHADOW_FRAME + /* wgsl */ `
@group(0) @binding(0) var<uniform> frames:array<ShadowFrame,${count}>;
@group(0) @binding(1) var<uniform> layerIndex:vec4u;
@group(0) @binding(2) var solidShadow:texture_depth_2d_array;
@group(0) @binding(3) var shadowCompare:sampler_comparison;
@group(0) @binding(4) var canvasShadow:texture_depth_2d_array;
@group(0) @binding(5) var canvasFilter:texture_2d_array<f32>;
@group(0) @binding(6) var shadowLinear:sampler;
@group(0) @binding(7) var seaOut:texture_storage_2d<rgba8unorm,write>;
const SEA_LEVEL=-0.05;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
  let size=textureDimensions(seaOut);
  if(any(id.xy>=size)){return;}
  let layer=i32(layerIndex.x);let SH=frames[layer];let L=SH.lightView;
  let uv=(vec2f(id.xy)+0.5)/vec2f(size);
  // Where this texel's ray to the sun crosses the sea, for its depth along that ray.
  let clip=(uv-0.5)*vec2f(2.0,-2.0);
  let dy=(SH.texel.w+SEA_LEVEL)-SH.origin.y;
  let rhs=clip-vec2f(L[1].x,L[1].y)*dy-vec2f(L[3].x,L[3].y);
  let det=L[0].x*L[2].y-L[2].x*L[0].y;
  var z=0.99999;
  if(abs(det)>0.000000001){
    let dx=(L[2].y*rhs.x-L[2].x*rhs.y)/det;let dz=(L[0].x*rhs.y-L[0].y*rhs.x)/det;
    z=L[0].z*dx+L[1].z*dy+L[2].z*dz+L[3].z;
  }
  let reference=clamp(z-0.00002,0.0,0.99999);
  let solidDim=vec2f(textureDimensions(solidShadow));
  let du=0.45/max(solidDim,vec2f(1.0));
  let solid=(textureSampleCompareLevel(solidShadow,shadowCompare,uv+vec2f(-du.x,-du.y),layer,reference)
    +textureSampleCompareLevel(solidShadow,shadowCompare,uv+vec2f(du.x,-du.y),layer,reference)
    +textureSampleCompareLevel(solidShadow,shadowCompare,uv+vec2f(-du.x,du.y),layer,reference)
    +textureSampleCompareLevel(solidShadow,shadowCompare,uv+vec2f(du.x,du.y),layer,reference))*0.25;
  let cloth=(textureSampleCompareLevel(canvasShadow,shadowCompare,uv+vec2f(-du.x,-du.y),layer,reference)
    +textureSampleCompareLevel(canvasShadow,shadowCompare,uv+vec2f(du.x,-du.y),layer,reference)
    +textureSampleCompareLevel(canvasShadow,shadowCompare,uv+vec2f(-du.x,du.y),layer,reference)
    +textureSampleCompareLevel(canvasShadow,shadowCompare,uv+vec2f(du.x,du.y),layer,reference))*0.25;
  let through=textureSampleLevel(canvasFilter,shadowLinear,uv,layer,0.0);
  let transmission=select(vec3f(1),clamp(through.rgb/max(through.a,0.000001),vec3f(0),vec3f(1)),through.a>0.000001);
  let at=vec2i(uv*solidDim);
  let nearest=min(textureLoad(solidShadow,at,layer,0),textureLoad(canvasShadow,at,layer,0));
  let height=max(reference-nearest,0.0)*SH.sun.w;
  textureStore(seaOut,id.xy,vec4f(solid*mix(transmission,vec3f(1),cloth),clamp(height/${SEA_SHADOW_HEIGHT_RANGE_M}.0,0.0,1.0)));
}
`;
export const SEA_SHADOW_LEVEL = /* wgsl */ `
@group(0) @binding(0) var source:texture_2d<f32>;
@group(0) @binding(1) var blurred:texture_storage_2d<rgba8unorm,write>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
  if(any(id.xy>=textureDimensions(blurred))){return;}
  let at=vec2i(id.xy)*2;
  textureStore(blurred,id.xy,(textureLoad(source,at,0)+textureLoad(source,at+vec2i(1,0),0)+textureLoad(source,at+vec2i(0,1),0)+textureLoad(source,at+vec2i(1,1),0))*0.25);
}
`;
